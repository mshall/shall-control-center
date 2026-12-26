// W872 — real local Ollama token-usage capture (provider-returned counts).
//
// The conversational (`defaultChatModel` in app.js) and coding
// (`ollamaCodingModel` in shall-execute) adapters used to return only the
// message text and throw away the Ollama response's integer
// `prompt_eval_count` / `eval_count` fields. The adapters here are the same
// loopback-only `/api/chat` calls, but they return `{ content, usage }` where
// `usage` preserves exactly what the local Ollama response reported.
//
// Hard boundaries:
//  - loopback endpoints only (127.0.0.1 / localhost / ::1); no remote inference;
//  - never fabricate a count: missing, non-integer, negative, unsafe or
//    non-finite values are reported as unavailable (null), never zero-coerced;
//  - a response explicitly marked `done: false` is not a completed inference;
//  - `summarizeLocalUsageForRecord` maps real counts to the existing
//    `resource_usage` ledger shape (`recordUsage` fields); no schema migration;
//  - recording failures are returned as data (`record_failed`), never thrown:
//    usage capture must not break prompt completion;
//  - the ledger row is an app-recorded *measured* row: `cost_class`
//    `existing_subscription` with `amount_usd` 0 because local Ollama has no
//    metered per-token price. No invoice, currency conversion or cost estimate
//    is invented.
//
// This module performs no I/O of its own except the explicit fetch inside the
// two adapters (injectable for tests).

export const LOCAL_MODEL_USAGE_SCHEMA = 'shall.localModelUsage.v1';
export const LOCAL_USAGE_RECORDED_BY = 'runtime:local-ollama';
export const LOCAL_USAGE_PROVIDER = 'ollama';
export const LOCAL_USAGE_BRANCHES = Object.freeze(['chat', 'coding']);
export const LOCAL_USAGE_CHAT_AGENT = 'local-conversation';
export const LOCAL_USAGE_CODING_AGENT = 'local-coding-agent';
export const LOCAL_USAGE_COST_CLASS = 'existing_subscription';
export const LOCAL_USAGE_ALLOCATION_METHOD = 'local_ollama_unmetered';

const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SAFE_EVIDENCE_MAX = 8000;

function isCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function millisecondsFromNanoseconds(value) {
  if (!isCount(value)) return null;
  const ms = Math.round(value / 1e6);
  return Number.isSafeInteger(ms) ? ms : null;
}

function loopbackChatUrl(endpoint) {
  let url;
  try { url = new URL('/api/chat', endpoint); } catch { throw new Error('invalid Ollama endpoint'); }
  if (!LOOPBACK_HOSTS.includes(url.hostname)) throw new Error('Ollama endpoint must be loopback-only');
  return url;
}

function timingFields(startedAtMs, finishedAtMs) {
  if (!isFiniteNumber(startedAtMs) || !isFiniteNumber(finishedAtMs)) return {};
  const durationMs = Math.max(0, Math.round(finishedAtMs - startedAtMs));
  if (!Number.isSafeInteger(durationMs)) return {};
  return { startedAtMs, finishedAtMs, durationMs };
}

/**
 * Extract the real token counts returned by a completed local Ollama
 * `/api/chat` (or `/api/generate`) response body.
 *
 * Returns `{ available, reason, tokensInput, tokensOutput, promptEvalCount,
 * evalCount, timingsMs, startedAtMs?, finishedAtMs?, durationMs? }`.
 * `available` is true only when at least one provider-returned integer count
 * exists. A single missing side stays null (never 0 / never estimated).
 */
export function extractOllamaUsage(body, { startedAtMs = null, finishedAtMs = null } = {}) {
  const timing = timingFields(startedAtMs, finishedAtMs);
  const unavailable = (reason) => ({
    available: false, reason,
    tokensInput: null, tokensOutput: null, promptEvalCount: null, evalCount: null, timingsMs: null,
    ...timing,
  });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return unavailable('response_not_object');
  if (body.done === false) return unavailable('incomplete_response');

  // Ollama native fields are authoritative; an OpenAI-style `usage` bag is
  // accepted only as a fallback when the native field is absent/invalid.
  const bag = body.usage && typeof body.usage === 'object' && !Array.isArray(body.usage) ? body.usage : null;
  const pick = (...candidates) => {
    for (const candidate of candidates) if (isCount(candidate)) return candidate;
    return null;
  };
  const promptEvalCount = pick(body.prompt_eval_count, bag?.prompt_tokens, bag?.prompt_eval_count);
  const evalCount = pick(body.eval_count, bag?.completion_tokens, bag?.eval_count);
  if (promptEvalCount === null && evalCount === null) return unavailable('no_token_counts');

  const timingsMs = {
    total: millisecondsFromNanoseconds(body.total_duration),
    load: millisecondsFromNanoseconds(body.load_duration),
    promptEval: millisecondsFromNanoseconds(body.prompt_eval_duration),
    eval: millisecondsFromNanoseconds(body.eval_duration),
  };
  return {
    available: true, reason: 'ok',
    tokensInput: promptEvalCount, tokensOutput: evalCount,
    promptEvalCount, evalCount,
    timingsMs: Object.values(timingsMs).some((value) => value !== null) ? timingsMs : null,
    ...timing,
  };
}

/**
 * Build the deterministic idempotency key + validated `recordUsage` payload for
 * one completed local inference of a prompt-run attempt. Returns null when the
 * response had no real integer counts (nothing is recorded).
 */
export function buildLocalUsageCapture({
  runId, projectId, attempt = 0, branch, model, agent, role = null, taskType = null,
  callOrdinal, usage, extra = null,
} = {}) {
  if (typeof runId !== 'string' || !runId) throw new TypeError('buildLocalUsageCapture: runId is required');
  if (typeof projectId !== 'string' || !projectId) throw new TypeError('buildLocalUsageCapture: projectId is required');
  if (!LOCAL_USAGE_BRANCHES.includes(branch)) throw new TypeError('buildLocalUsageCapture: branch must be chat or coding');
  if (typeof model !== 'string' || !model) throw new TypeError('buildLocalUsageCapture: model is required');
  if (typeof agent !== 'string' || !agent) throw new TypeError('buildLocalUsageCapture: agent is required');
  if (!Number.isSafeInteger(callOrdinal) || callOrdinal < 1) throw new TypeError('buildLocalUsageCapture: callOrdinal must be a positive integer');
  if (!usage || typeof usage !== 'object' || usage.available !== true) return null;
  const tokensInput = isCount(usage.tokensInput) ? usage.tokensInput : null;
  const tokensOutput = isCount(usage.tokensOutput) ? usage.tokensOutput : null;
  if (tokensInput === null && tokensOutput === null) return null;
  if (!isFiniteNumber(usage.finishedAtMs)) throw new TypeError('buildLocalUsageCapture: usage.finishedAtMs is required');
  const finishedAtMs = usage.finishedAtMs;
  const recordedAt = new Date(finishedAtMs).toISOString();
  const durationMs = isFiniteNumber(usage.durationMs) && usage.durationMs >= 0 && Number.isSafeInteger(Math.round(usage.durationMs))
    ? Math.round(usage.durationMs) : null;
  const attemptNumber = Number.isSafeInteger(attempt) && attempt >= 0 ? attempt : 0;
  const idempotencyKey = `local-ollama:${runId}:attempt-${attemptNumber}:${branch}:${model}:call-${callOrdinal}`;
  const extraFields = extra && typeof extra === 'object' && !Array.isArray(extra) ? extra : null;
  const evidence = JSON.stringify({
    schema: LOCAL_MODEL_USAGE_SCHEMA,
    source: 'ollama_local_http_api:/api/chat',
    capture: 'app_recorded_provider_returned_counts',
    branch, runId, attempt: attemptNumber, model, callOrdinal,
    providerFields: {
      prompt_eval_count: isCount(usage.promptEvalCount) ? usage.promptEvalCount : null,
      eval_count: isCount(usage.evalCount) ? usage.evalCount : null,
    },
    tokensInput, tokensOutput, durationMs,
    ollamaTimingsMs: usage.timingsMs && typeof usage.timingsMs === 'object' ? usage.timingsMs : null,
    ...(extraFields ? { extra: extraFields } : {}),
    note: 'Integer token counts returned in the local Ollama /api/chat response body and recorded by the app; not estimated, not a cloud or provider-verified billing record. durationMs is application wall-clock around the HTTP call. cost_class existing_subscription with amount_usd 0: local Ollama inference has no metered per-token price and is not billed; no invoice or currency conversion is claimed.',
  });
  if (evidence.length > SAFE_EVIDENCE_MAX) throw new RangeError('buildLocalUsageCapture: evidence exceeds 8000 characters');
  return {
    idempotencyKey,
    usage: { tokensInput, tokensOutput, durationMs, recordedAt },
    record: {
      projectId, promptId: runId, agent,
      provider: LOCAL_USAGE_PROVIDER, model,
      role: typeof role === 'string' && role ? role : null,
      taskType: typeof taskType === 'string' && taskType ? taskType : null,
      costClass: LOCAL_USAGE_COST_CLASS,
      amountUsd: 0,
      allocationMethod: LOCAL_USAGE_ALLOCATION_METHOD,
      tokensInput, tokensOutput, durationMs,
      retryCount: 0,
      evidence, recordedAt,
      createdBy: LOCAL_USAGE_RECORDED_BY,
    },
  };
}

/**
 * Bind the pure capture builder to a `recordUsage` function (the
 * OutcomeEconomicsService method in the runtime). Never throws: a failed or
 * unavailable capture is returned as data so prompt execution is unaffected.
 */
export function createLocalUsageLedger({ recordUsage } = {}) {
  if (typeof recordUsage !== 'function') throw new TypeError('createLocalUsageLedger: recordUsage must be a function');
  return {
    capture(input) {
      let built;
      try { built = buildLocalUsageCapture(input); }
      catch (error) { return { recorded: false, reason: 'invalid_capture_input', error: String(error?.message ?? error) }; }
      if (!built) return { recorded: false, reason: input?.usage?.reason ?? 'usage_unavailable' };
      try {
        const row = recordUsage({ ...built.record, idempotencyKey: built.idempotencyKey });
        return { recorded: true, idempotencyKey: built.idempotencyKey, row };
      } catch (error) {
        return { recorded: false, reason: 'record_failed', error: String(error?.message ?? error), idempotencyKey: built.idempotencyKey };
      }
    },
  };
}

/**
 * Conversational local Ollama `/api/chat` adapter that preserves the real
 * token counts. Request shape is identical to the former inline
 * `defaultChatModel` call in app.js (stream:false, num_ctx 16_384,
 * temperature 0.2, 180 s timeout).
 */
export async function ollamaChatModelWithUsage({
  model, messages, signal, contextWindow = 16_384, temperature = 0.2,
  endpoint = 'http://127.0.0.1:11434', fetchImpl = fetch, now = Date.now, timeoutMs = 180_000,
} = {}) {
  const url = loopbackChatUrl(endpoint);
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const startedAtMs = now();
  const res = await fetchImpl(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: combined,
    body: JSON.stringify({ model, messages, stream: false, options: { num_ctx: contextWindow, temperature } }),
  });
  if (!res.ok) throw new Error(`local chat HTTP ${res.status}`);
  const body = await res.json();
  const finishedAtMs = now();
  const content = body?.message?.content ?? body?.response ?? '';
  return { content, usage: extractOllamaUsage(body, { startedAtMs, finishedAtMs }) };
}

/**
 * Coding-agent local Ollama `/api/chat` adapter that preserves the real token
 * counts. Request shape is identical to `ollamaCodingModel` in
 * packages/shall-execute/src/codingAgent.js (stream:false, format json,
 * num_ctx contextWindow, temperature 0.1, num_predict 2048). Returns
 * `{ content, usage }`; LocalCodingAgent already reads `raw.content`.
 */
export async function ollamaCodingModelWithUsage({
  model, messages, signal, format = 'json', contextWindow = 16_384,
  endpoint = process.env.SHALL_OLLAMA_URL || 'http://127.0.0.1:11434',
  fetchImpl = fetch, now = Date.now,
} = {}) {
  const url = loopbackChatUrl(endpoint);
  const startedAtMs = now();
  const res = await fetchImpl(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal,
    body: JSON.stringify({
      model, messages, stream: false, format,
      options: { num_ctx: contextWindow, temperature: 0.1, num_predict: 2048 },
    }),
  });
  if (!res.ok) throw new Error(`Ollama chat HTTP ${res.status}`);
  const body = await res.json();
  const finishedAtMs = now();
  const content = body?.message?.content ?? body?.response ?? '';
  return { content, usage: extractOllamaUsage(body, { startedAtMs, finishedAtMs }) };
}
