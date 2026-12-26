// W872 — unit tests for real local Ollama token-usage extraction, record
// mapping, idempotent capture ledger and the capture-aware loopback adapters.
// No real network: every adapter uses an injected fetch fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OllamaClient,
  extractOllamaUsage,
  buildLocalUsageCapture,
  createLocalUsageLedger,
  ollamaChatModelWithUsage,
  ollamaCodingModelWithUsage,
  LOCAL_MODEL_USAGE_SCHEMA,
  LOCAL_USAGE_RECORDED_BY,
  LOCAL_USAGE_PROVIDER,
  LOCAL_USAGE_CHAT_AGENT,
  LOCAL_USAGE_CODING_AGENT,
} from '../src/index.js';

const OLLAMA_CHAT_BODY = Object.freeze({
  model: 'qwen2.5-coder:7b',
  created_at: '2026-12-26T12:00:00.000Z',
  message: { role: 'assistant', content: 'Measured answer.' },
  done: true,
  done_reason: 'stop',
  total_duration: 2_500_000_000,
  load_duration: 500_000_000,
  prompt_eval_count: 123,
  prompt_eval_duration: 400_000_000,
  eval_count: 45,
  eval_duration: 1_500_000_000,
});

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

test('W872-U1 extractOllamaUsage keeps the real prompt_eval_count/eval_count and Ollama timings', () => {
  const usage = extractOllamaUsage(OLLAMA_CHAT_BODY, { startedAtMs: 1000, finishedAtMs: 1350 });
  assert.equal(usage.available, true);
  assert.equal(usage.reason, 'ok');
  assert.equal(usage.tokensInput, 123);
  assert.equal(usage.tokensOutput, 45);
  assert.equal(usage.promptEvalCount, 123);
  assert.equal(usage.evalCount, 45);
  assert.deepEqual(usage.timingsMs, { total: 2500, load: 500, promptEval: 400, eval: 1500 });
  assert.equal(usage.startedAtMs, 1000);
  assert.equal(usage.finishedAtMs, 1350);
  assert.equal(usage.durationMs, 350);
});

test('W872-U2 usage bag fallback is accepted; native fields win; zero and partial counts stay honest', () => {
  const fallback = extractOllamaUsage({ message: { content: 'x' }, done: true, usage: { prompt_tokens: 10, completion_tokens: 4 } });
  assert.equal(fallback.available, true);
  assert.equal(fallback.tokensInput, 10);
  assert.equal(fallback.tokensOutput, 4);
  assert.equal(fallback.timingsMs, null);

  const nativeWins = extractOllamaUsage({ prompt_eval_count: 7, eval_count: 3, usage: { prompt_tokens: 999, completion_tokens: 999 } });
  assert.equal(nativeWins.tokensInput, 7);
  assert.equal(nativeWins.tokensOutput, 3);

  const realZeros = extractOllamaUsage({ prompt_eval_count: 0, eval_count: 0, done: true });
  assert.equal(realZeros.available, true);
  assert.equal(realZeros.tokensInput, 0);
  assert.equal(realZeros.tokensOutput, 0);

  const partial = extractOllamaUsage({ prompt_eval_count: 20, done: true });
  assert.equal(partial.available, true);
  assert.equal(partial.tokensInput, 20);
  assert.equal(partial.tokensOutput, null, 'missing output count stays null, never zero-filled');

  const onlyOutput = extractOllamaUsage({ eval_count: 9, done: true });
  assert.equal(onlyOutput.available, true);
  assert.equal(onlyOutput.tokensInput, null);
  assert.equal(onlyOutput.tokensOutput, 9);
});

test('W872-U3 missing, malformed, incomplete or unsafe counts are unavailable — never fabricated zeros', () => {
  for (const body of [
    { message: { content: 'no counts' }, done: true },
    { prompt_eval_count: '12' },
    { prompt_eval_count: 12.5, eval_count: Number.NaN },
    { prompt_eval_count: -1, eval_count: Number.POSITIVE_INFINITY },
    { prompt_eval_count: 2 ** 53, eval_count: 1.5 },
    { usage: { prompt_tokens: '5', completion_tokens: null } },
  ]) {
    const usage = extractOllamaUsage(body);
    assert.equal(usage.available, false, JSON.stringify(body));
    assert.equal(usage.tokensInput, null);
    assert.equal(usage.tokensOutput, null);
  }
  // A malformed side is dropped, not coerced; a valid real count on the other side survives.
  const mixed = extractOllamaUsage({ prompt_eval_count: '12', eval_count: 5 });
  assert.equal(mixed.available, true);
  assert.equal(mixed.tokensInput, null);
  assert.equal(mixed.tokensOutput, 5);
  const mixedFloat = extractOllamaUsage({ prompt_eval_count: 12.5, eval_count: 5 });
  assert.equal(mixedFloat.available, true);
  assert.equal(mixedFloat.tokensInput, null);
  assert.equal(mixedFloat.tokensOutput, 5);
  assert.equal(extractOllamaUsage({ message: { content: 'x' }, done: true }).reason, 'no_token_counts');
  const incomplete = extractOllamaUsage({ prompt_eval_count: 10, eval_count: 2, done: false });
  assert.equal(incomplete.available, false);
  assert.equal(incomplete.reason, 'incomplete_response');
  assert.equal(extractOllamaUsage(null).reason, 'response_not_object');
  assert.equal(extractOllamaUsage([]).reason, 'response_not_object');
});

test('W872-U4 buildLocalUsageCapture maps real counts to the resource_usage record with honest provenance and a stable key', () => {
  const usage = extractOllamaUsage(OLLAMA_CHAT_BODY, { startedAtMs: Date.parse('2026-12-26T12:00:00.000Z'), finishedAtMs: Date.parse('2026-12-26T12:00:01.250Z') });
  const built = buildLocalUsageCapture({
    runId: 'pr_w872', projectId: 'p_w872', attempt: 2, branch: 'coding', model: 'qwen2.5-coder:7b',
    agent: LOCAL_USAGE_CODING_AGENT, role: 'backend-engineer', taskType: 'coding', callOrdinal: 3, usage,
    extra: { callOrdinal: 3 },
  });
  assert.equal(built.idempotencyKey, 'local-ollama:pr_w872:attempt-2:coding:qwen2.5-coder:7b:call-3');
  const r = built.record;
  assert.equal(r.projectId, 'p_w872');
  assert.equal(r.promptId, 'pr_w872');
  assert.equal(r.agent, 'local-coding-agent');
  assert.equal(r.provider, LOCAL_USAGE_PROVIDER);
  assert.equal(r.model, 'qwen2.5-coder:7b');
  assert.equal(r.role, 'backend-engineer');
  assert.equal(r.taskType, 'coding');
  assert.equal(r.costClass, 'existing_subscription');
  assert.equal(r.amountUsd, 0);
  assert.equal(r.allocationMethod, 'local_ollama_unmetered');
  assert.equal(r.tokensInput, 123);
  assert.equal(r.tokensOutput, 45);
  assert.equal(r.durationMs, 1250);
  assert.equal(r.retryCount, 0);
  assert.equal(r.recordedAt, '2026-12-26T12:00:01.250Z');
  assert.equal(r.createdBy, LOCAL_USAGE_RECORDED_BY);
  assert.equal(r.createdBy, 'runtime:local-ollama');
  const evidence = JSON.parse(r.evidence);
  assert.equal(evidence.schema, LOCAL_MODEL_USAGE_SCHEMA);
  assert.equal(evidence.source, 'ollama_local_http_api:/api/chat');
  assert.equal(evidence.capture, 'app_recorded_provider_returned_counts');
  assert.equal(evidence.branch, 'coding');
  assert.equal(evidence.runId, 'pr_w872');
  assert.equal(evidence.attempt, 2);
  assert.equal(evidence.model, 'qwen2.5-coder:7b');
  assert.equal(evidence.callOrdinal, 3);
  assert.deepEqual(evidence.providerFields, { prompt_eval_count: 123, eval_count: 45 });
  assert.equal(evidence.tokensInput, 123);
  assert.equal(evidence.tokensOutput, 45);
  assert.equal(evidence.durationMs, 1250);
  assert.deepEqual(evidence.ollamaTimingsMs, { total: 2500, load: 500, promptEval: 400, eval: 1500 });
  assert.deepEqual(evidence.extra, { callOrdinal: 3 });
  assert.match(evidence.note, /not estimated/);
  assert.match(evidence.note, /no metered per-token price/);

  // A different actual inference (attempt / call ordinal / branch / model) gets a distinct key.
  const base = { runId: 'pr_w872', projectId: 'p_w872', attempt: 2, branch: 'coding', model: 'qwen2.5-coder:7b', agent: LOCAL_USAGE_CODING_AGENT, callOrdinal: 3, usage };
  const keyOf = (overrides) => buildLocalUsageCapture({ ...base, ...overrides }).idempotencyKey;
  assert.notEqual(keyOf({ attempt: 3 }), built.idempotencyKey);
  assert.notEqual(keyOf({ callOrdinal: 4 }), built.idempotencyKey);
  assert.notEqual(keyOf({ branch: 'chat', agent: LOCAL_USAGE_CHAT_AGENT }), built.idempotencyKey);
  assert.notEqual(keyOf({ model: 'qwen2.5-coder:14b' }), built.idempotencyKey);
  assert.equal(keyOf({}), built.idempotencyKey, 'same facts produce the same key');
});

test('W872-U5 buildLocalUsageCapture records nothing without real counts and rejects invalid identity input', () => {
  const base = { projectId: 'p', attempt: 1, branch: 'chat', model: 'm', agent: LOCAL_USAGE_CHAT_AGENT, callOrdinal: 1 };
  assert.equal(buildLocalUsageCapture({ ...base, runId: 'r', usage: extractOllamaUsage({ message: { content: 'x' }, done: true }) }), null);
  assert.equal(buildLocalUsageCapture({ ...base, runId: 'r', usage: null }), null);
  assert.equal(buildLocalUsageCapture({ ...base, runId: 'r', usage: { available: true, tokensInput: null, tokensOutput: null, finishedAtMs: 1 } }), null);
  const noFinish = { available: true, tokensInput: 1, tokensOutput: 2, durationMs: 0 };
  assert.throws(() => buildLocalUsageCapture({ ...base, runId: 'r', usage: noFinish }), /finishedAtMs is required/);
  assert.throws(() => buildLocalUsageCapture({ ...base, runId: '', usage: noFinish }), /runId is required/);
  assert.throws(() => buildLocalUsageCapture({ ...base, runId: 'r', branch: 'cloud', usage: noFinish }), /branch must be chat or coding/);
  assert.throws(() => buildLocalUsageCapture({ ...base, runId: 'r', agent: '', usage: noFinish }), /agent is required/);
  assert.throws(() => buildLocalUsageCapture({ ...base, runId: 'r', callOrdinal: 0, usage: noFinish }), /callOrdinal/);
});

test('W872-U6 createLocalUsageLedger records through recordUsage(idempotencyKey) and never throws', () => {
  const usage = extractOllamaUsage(OLLAMA_CHAT_BODY, { startedAtMs: 100, finishedAtMs: 250 });
  const calls = [];
  const ledger = createLocalUsageLedger({ recordUsage: (input) => { calls.push(input); return { id: 'ru_stub', tokensInput: input.tokensInput, tokensOutput: input.tokensOutput }; } });
  const ok = ledger.capture({ runId: 'r1', projectId: 'p1', attempt: 1, branch: 'chat', model: 'm', agent: LOCAL_USAGE_CHAT_AGENT, callOrdinal: 1, usage });
  assert.equal(ok.recorded, true);
  assert.equal(ok.row.id, 'ru_stub');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].idempotencyKey, 'local-ollama:r1:attempt-1:chat:m:call-1');
  assert.equal(calls[0].projectId, 'p1');
  assert.equal(calls[0].tokensInput, 123);
  assert.equal(calls[0].tokensOutput, 45);

  const unavailable = ledger.capture({ runId: 'r1', projectId: 'p1', attempt: 1, branch: 'chat', model: 'm', agent: LOCAL_USAGE_CHAT_AGENT, callOrdinal: 2, usage: { available: false, reason: 'no_token_counts' } });
  assert.deepEqual(unavailable, { recorded: false, reason: 'no_token_counts' });
  assert.equal(calls.length, 1, 'no recordUsage call without real counts');

  const invalid = ledger.capture({ runId: '', projectId: 'p1', branch: 'chat', model: 'm', agent: 'a', callOrdinal: 1, usage });
  assert.equal(invalid.recorded, false);
  assert.equal(invalid.reason, 'invalid_capture_input');

  const failing = createLocalUsageLedger({ recordUsage: () => { throw new Error('resource_usage write blocked'); } });
  const failed = failing.capture({ runId: 'r1', projectId: 'p1', attempt: 1, branch: 'chat', model: 'm', agent: LOCAL_USAGE_CHAT_AGENT, callOrdinal: 1, usage });
  assert.equal(failed.recorded, false);
  assert.equal(failed.reason, 'record_failed');
  assert.match(failed.error, /write blocked/);
  assert.throws(() => createLocalUsageLedger({}), /recordUsage must be a function/);
});

test('W872-U7 capture-aware chat adapter preserves Ollama counts and request shape; loopback only', async () => {
  const seen = [];
  let tick = 0;
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init, body: JSON.parse(init.body) });
    return jsonResponse({ ...OLLAMA_CHAT_BODY, message: { role: 'assistant', content: 'chat answer' } });
  };
  const result = await ollamaChatModelWithUsage({
    model: 'qwen2.5-coder:7b', messages: [{ role: 'user', content: 'hi' }], contextWindow: 4096, fetchImpl, now: () => [1000, 1090][tick++],
  });
  assert.equal(result.content, 'chat answer');
  assert.equal(result.usage.available, true);
  assert.equal(result.usage.tokensInput, 123);
  assert.equal(result.usage.tokensOutput, 45);
  assert.equal(result.usage.startedAtMs, 1000);
  assert.equal(result.usage.finishedAtMs, 1090);
  assert.equal(result.usage.durationMs, 90);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['content-type'], 'application/json');
  assert.ok(seen[0].init.signal instanceof AbortSignal, 'chat adapter keeps its timeout signal');
  assert.deepEqual(seen[0].body, {
    model: 'qwen2.5-coder:7b', messages: [{ role: 'user', content: 'hi' }], stream: false,
    options: { num_ctx: 4096, temperature: 0.2 },
  });

  let fetched = false;
  const forbidden = async () => { fetched = true; return jsonResponse(OLLAMA_CHAT_BODY); };
  await assert.rejects(() => ollamaChatModelWithUsage({ model: 'm', messages: [], endpoint: 'http://192.168.1.20:11434', fetchImpl: forbidden }), /loopback-only/);
  await assert.rejects(() => ollamaChatModelWithUsage({ model: 'm', messages: [], endpoint: 'https://ollama.example.com', fetchImpl: forbidden }), /loopback-only/);
  await assert.rejects(() => ollamaChatModelWithUsage({ model: 'm', messages: [], endpoint: 'not a url', fetchImpl: forbidden }), /invalid Ollama endpoint/);
  assert.equal(fetched, false, 'non-loopback endpoints are rejected before any fetch');

  await assert.rejects(() => ollamaChatModelWithUsage({ model: 'm', messages: [], fetchImpl: async () => new Response('down', { status: 503 }) }), /local chat HTTP 503/);
  const noCounts = await ollamaChatModelWithUsage({ model: 'm', messages: [], fetchImpl: async () => jsonResponse({ message: { content: 'plain' }, done: true }) });
  assert.equal(noCounts.content, 'plain', 'content is preserved even when usage is unavailable');
  assert.equal(noCounts.usage.available, false);
  assert.equal(noCounts.usage.tokensInput, null);
});

test('W872-U8 chat adapter timeout/abort rejects without returning fabricated usage', async () => {
  const hangingFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted', 'AbortError')), { once: true });
  });
  await assert.rejects(() => ollamaChatModelWithUsage({ model: 'm', messages: [], fetchImpl: hangingFetch, timeoutMs: 15 }), /aborted/i);

  const controller = new AbortController();
  const abortingFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted by owner', 'AbortError')), { once: true });
    controller.abort();
  });
  await assert.rejects(() => ollamaChatModelWithUsage({ model: 'm', messages: [], signal: controller.signal, fetchImpl: abortingFetch, timeoutMs: 5000 }), /aborted/);
});

test('W872-U9 capture-aware coding adapter preserves counts and the exact ollamaCodingModel request shape', async () => {
  const seen = [];
  let tick = 0;
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init, body: JSON.parse(init.body) });
    return jsonResponse({ ...OLLAMA_CHAT_BODY, message: { role: 'assistant', content: '{"tool":"finish","args":{"summary":"done"}}' } });
  };
  const signal = new AbortController().signal;
  const result = await ollamaCodingModelWithUsage({
    model: 'qwen3-coder:30b', messages: [{ role: 'user', content: 'task' }], format: 'json', contextWindow: 8192, signal,
    endpoint: 'http://localhost:11434', fetchImpl, now: () => [500, 640][tick++],
  });
  assert.equal(result.content, '{"tool":"finish","args":{"summary":"done"}}');
  assert.equal(result.usage.available, true);
  assert.equal(result.usage.tokensInput, 123);
  assert.equal(result.usage.tokensOutput, 45);
  assert.equal(result.usage.durationMs, 140);
  assert.equal(seen[0].url, 'http://localhost:11434/api/chat');
  assert.equal(seen[0].init.signal, signal);
  assert.deepEqual(seen[0].body, {
    model: 'qwen3-coder:30b', messages: [{ role: 'user', content: 'task' }], stream: false, format: 'json',
    options: { num_ctx: 8192, temperature: 0.1, num_predict: 2048 },
  });
  await assert.rejects(() => ollamaCodingModelWithUsage({ model: 'm', messages: [], endpoint: 'http://10.0.0.8:11434', fetchImpl: async () => jsonResponse({}) }), /loopback-only/);
  await assert.rejects(() => ollamaCodingModelWithUsage({ model: 'm', messages: [], fetchImpl: async () => new Response('bad', { status: 500 }) }), /Ollama chat HTTP 500/);
  const noCounts = await ollamaCodingModelWithUsage({ model: 'm', messages: [], endpoint: 'http://localhost:11434', fetchImpl: async () => jsonResponse({ message: { content: '{}' }, done: true }) });
  assert.equal(noCounts.content, '{}');
  assert.equal(noCounts.usage.available, false);
});

test('W872-U10 existing OllamaClient.generate already preserves provider counts (no discard there)', async () => {
  const client = new OllamaClient({ fetchImpl: async (url, opts) => {
    const body = JSON.parse(opts.body);
    return jsonResponse({ response: 'ok', model: body.model, prompt_eval_count: 11, eval_count: 4, done: true });
  } });
  const out = await client.generate({ model: 'qwen2.5:0.5b', prompt: 'hi' });
  assert.equal(out.prompt_eval_count, 11);
  assert.equal(out.eval_count, 4);
});
