// W876 — P0 Wave A G1: local-AI runtime admission injected into the
// authoritative app.js (createApp → goalPromptWorker claim gate + runPromptRun
// per-call fence). Deterministic, offline, inference-free.
//
// Only synthetic in-process fixtures: temp/in-memory SQLite, an in-process
// globalThis.fetch stub answering http://127.0.0.1:11434/api/chat, a synthetic
// trusted qualification envelope and a synthetic host-facts/telemetry fixture.
// No real model call, no network, no Kiorly access, no credentials, no spend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
  LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES,
  normalizeLocalAIQualityEvidence,
  loadLocalAIQualityEvidence,
  createLocalAIRunClassifier,
  buildLocalAITelemetryFromHostFacts,
  createLocalAITelemetrySource,
  createLocalAIRuntimeInjection,
  createLocalAIRunCallFence,
} from '../src/localAIAppInjection.js';
import { createLocalAIRuntimeAdmission } from '../src/localAIRuntimeAdmission.js';

const GIB = 1024 ** 3;
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const ALL_CLASSES = ['repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving'];
const ALL_TIERS = ['low', 'standard', 'high'];

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

function trustedModel(id, overrides = {}) {
  return {
    id,
    digest: overrides.digest ?? DIGEST_A,
    weightsBytes: overrides.weightsBytes ?? 5 * GIB,
    contextTokensPerSlot: overrides.contextTokensPerSlot ?? 4096,
    qualifiedTaskClasses: overrides.qualifiedTaskClasses ?? ALL_CLASSES.slice(),
    qualifiedQualityTiers: overrides.qualifiedQualityTiers ?? ALL_TIERS.slice(),
    ...(overrides.measuredParallelism !== undefined ? { measuredParallelism: overrides.measuredParallelism } : {}),
  };
}

function evidenceFor(ids, overrides = {}) {
  return {
    schema: LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
    trusted: true,
    issuer: 'w876-test-fixture',
    models: ids.map((id) => trustedModel(id, overrides)),
  };
}

function deviceA(now, overrides = {}) {
  return {
    id: 'device-a', architecture: 'arm64', totalMemoryBytes: 64 * GIB, availableMemoryBytes: 24 * GIB,
    cpuCount: 18, loadAverage1m: 0.5, thermal: 'nominal', power: { onAc: true, source: 'ac' },
    kiorly: { active: false, priority: 'normal', loadPerCore: 0.1 }, observedAt: now, ...overrides,
  };
}

function deviceB(now, overrides = {}) {
  return {
    id: 'device-b', architecture: 'x64', totalMemoryBytes: 16 * GIB, availableMemoryBytes: 6 * GIB,
    cpuCount: 12, loadAverage1m: 2.4, ci: { running: 0, pending: 0 }, thermal: 'nominal',
    power: { onAc: true, source: 'ac' }, observedAt: now, ...overrides,
  };
}

function boot(options = {}) {
  const { scheduler = {}, ...rest } = options;
  return createApp({
    dbPath: ':memory:', autoStartScheduler: true,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15, ...scheduler },
    ...rest,
  });
}

function stopRuntime(t, runtime) {
  t.after(async () => {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
  });
}

async function requestJson(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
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
    await sleep(15);
  }
  throw new Error(`prompt ${id} did not reach ${statuses.join('/')} (status=${row?.status}; error=${row?.error})`);
}

async function waitFor(predicate, timeoutMs = 4000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(15);
  }
  throw new Error(`waitFor(${label}) timed out`);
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

function seedChatModel(db, { id = 'm_chat', identifier = 'qwen2.5-test:latest' } = {}) {
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES (?, 'ollama', ?, 'active')").run(id, identifier);
}

function seedRoutedModel(db, { id = 'm_code', identifier = 'qwen3-coder:test' } = {}) {
  db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES (?, 'ollama', ?, 'Qwen', 'active')").run(id, identifier);
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES (?, 'verified', 'balanced_engineering', 92, 1, 1)").run(id);
}

function ollamaBody(content, input, output) {
  return {
    model: 'stub-local-model', created_at: new Date().toISOString(),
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

// ---------------------------------------------------------------------------
// Unit: strict trusted qualification evidence
// ---------------------------------------------------------------------------

test('W876-U1 trusted quality evidence is strictly validated (object + bounded path); untrusted/invalid qualifies nothing', () => {
  const normalized = normalizeLocalAIQualityEvidence(evidenceFor(['gpt-oss:20b']));
  assert.deepEqual([...normalized.keys()], ['gpt-oss:20b']);
  const entry = normalized.get('gpt-oss:20b');
  assert.equal(entry.model.digest, DIGEST_A);
  assert.equal(entry.report.trusted, true);
  assert.deepEqual(entry.report.qualifiedTaskClasses, ALL_CLASSES);
  assert.deepEqual(entry.report.qualifiedQualityTiers, ALL_TIERS);

  const reject = (mutate, pattern) => {
    const bad = evidenceFor(['m1']);
    mutate(bad);
    assert.throws(() => normalizeLocalAIQualityEvidence(bad), pattern);
  };
  reject((b) => { delete b.trusted; }, /trusted must be exactly true/);
  reject((b) => { b.trusted = 'true'; }, /trusted must be exactly true/);
  reject((b) => { b.schema = 'other'; }, /schema must be/);
  reject((b) => { b.extra = 1; }, /unknown top-level field/);
  reject((b) => { b.models = []; }, /models must be a non-empty array/);
  reject((b) => { b.models[0].digest = 'not-a-digest'; }, /digest must be/);
  reject((b) => { b.models[0].weightsBytes = 0; }, /weightsBytes must be/);
  reject((b) => { b.models[0].contextTokensPerSlot = -1; }, /contextTokensPerSlot must be/);
  reject((b) => { b.models[0].qualifiedTaskClasses = ['chat']; }, /unknown value "chat"/);
  reject((b) => { b.models[0].qualifiedTaskClasses = []; }, /non-empty array/);
  reject((b) => { b.models[0].qualifiedTaskClasses = ['codegen', 'codegen']; }, /duplicate value/);
  reject((b) => { b.models[0].qualifiedQualityTiers = ['ultra']; }, /unknown value "ultra"/);
  reject((b) => { b.models[0].unknownField = 1; }, /unknown field unknownField/);
  reject((b) => { b.models[0].measuredParallelism = 9; }, /measuredParallelism/);
  reject((b) => { b.models.push(trustedModel('m1')); }, /duplicates m1/);

  // The coordinator strips caller-supplied qualification from raw model config:
  // evidence can only come from the validated entry above.
  assert.equal(loadLocalAIQualityEvidence(null).configured, false);
  assert.equal(loadLocalAIQualityEvidence(undefined).trusted, false);

  const dir = mkdtempSync(join(tmpdir(), 'w876-evidence-'));
  try {
    const goodPath = join(dir, 'quality.json');
    writeFileSync(goodPath, JSON.stringify(evidenceFor(['local-a', 'local-b'])));
    const loaded = loadLocalAIQualityEvidence(goodPath);
    assert.equal(loaded.trusted, true);
    assert.deepEqual([...loaded.modelIds], ['local-a', 'local-b']);

    const badPath = join(dir, 'untrusted.json');
    writeFileSync(badPath, JSON.stringify({ ...evidenceFor(['local-a']), trusted: false }));
    const untrusted = loadLocalAIQualityEvidence(badPath);
    assert.equal(untrusted.configured, true);
    assert.equal(untrusted.trusted, false);
    assert.equal(untrusted.error.code, 'local_ai_quality/invalid');
    assert.equal(untrusted.models.size, 0, 'untrusted evidence qualifies nothing');

    const badJson = join(dir, 'broken.json');
    writeFileSync(badJson, '{not json');
    assert.equal(loadLocalAIQualityEvidence(badJson).error.code, 'local_ai_quality/invalid_json');
    assert.equal(loadLocalAIQualityEvidence(join(dir, 'missing.json')).error.code, 'local_ai_quality/path_unreadable');
    assert.equal(loadLocalAIQualityEvidence(dir).error.code, 'local_ai_quality/invalid_path');

    const tooLarge = loadLocalAIQualityEvidence(goodPath, { stat: () => ({ isFile: () => true, size: LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES + 1 }) });
    assert.equal(tooLarge.error.code, 'local_ai_quality/too_large');
    assert.equal(tooLarge.trusted, false);
    assert.equal(tooLarge.models.size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Unit: server-owned classifier (real run fields only)
// ---------------------------------------------------------------------------

function classifierDb(models) {
  return {
    prepare(sql) {
      return {
        get(arg) {
          if (sql.includes('FROM models WHERE identifier')) {
            return models.some((m) => m.identifier === arg && m.source === 'ollama') ? { present: 1 } : undefined;
          }
          if (sql.includes('FROM models WHERE id')) return models.find((m) => m.id === arg);
          return undefined;
        },
      };
    },
  };
}

test('W876-U2 classifyRun uses persisted run/capacity fields only; provider -> null; unknown local mode fails closed', () => {
  const db = classifierDb([
    { id: 'm_local', identifier: 'qwen3-coder:test', source: 'ollama' },
    { id: 'm_remote', identifier: 'cloud-model', source: 'provider_cli' },
  ]);
  const classify = createLocalAIRunClassifier({ db, deterministicReview: (run) => run.deterministic_review === true });

  // Conversational modes -> read-only local chat classes (model from capacity).
  assert.deepEqual(classify({ mode: 'ask', capacity_json: JSON.stringify({ type: 'local_model', modelIdentifier: 'qwen2.5-test:latest', modelId: 'm_chat' }) }),
    { taskClass: 'repo_summary', modelId: 'qwen2.5-test:latest' });
  assert.deepEqual(classify({ mode: 'plan', capacity_json: JSON.stringify({ type: 'local_model', identifier: 'plan-model:7b' }) }),
    { taskClass: 'docs_prep', modelId: 'plan-model:7b' });
  assert.deepEqual(classify({ mode: 'review', capacity_json: JSON.stringify({ type: 'local_model', modelIdentifier: 'review-model:7b' }) }),
    { taskClass: 'review_prep', modelId: 'review-model:7b' });
  // Deterministic lifecycle review (evidence hashing, no model call) -> null.
  assert.equal(classify({ mode: 'review', deterministic_review: true, capacity_json: 'null' }), null);
  // Prompt text / title / requested_role never influence the task class.
  assert.deepEqual(classify({ mode: 'ask', prompt_text: 'write codegen tool_driving json extraction', title: 'codegen', requested_role: 'backend-engineer', capacity_json: JSON.stringify({ type: 'local_model', modelIdentifier: 'm:1' }) }),
    { taskClass: 'repo_summary', modelId: 'm:1' });
  // Unknown conversational mode -> local with an empty (invalid) task class: blocked by the coordinator.
  assert.deepEqual(classify({ mode: 'turbo-chat', capacity_json: JSON.stringify({ type: 'local_model', modelIdentifier: 'm:1' }) }),
    { taskClass: '', modelId: 'm:1' });
  // Model identifier from the explicit ollama model row when capacity is absent.
  assert.deepEqual(classify({ mode: 'ask', requested_model_id: 'm_local', capacity_json: 'null' }),
    { taskClass: 'repo_summary', modelId: 'qwen3-coder:test' });
  // Missing model id stays a local request (the coordinator blocks model_not_configured).
  assert.deepEqual(classify({ mode: 'ask', capacity_json: 'null' }), { taskClass: 'repo_summary' });

  // Execute / autonomous: only provable local routes are classified.
  assert.equal(classify({ mode: 'execute', capacity_json: null }), null, 'first attempt route decided at call time -> per-call fence');
  assert.equal(classify({ mode: 'autonomous', capacity_json: JSON.stringify({ type: 'provider_cli', kind: 'codex' }) }), null);
  assert.deepEqual(classify({ mode: 'execute', capacity_json: JSON.stringify({ type: 'local_model', identifier: 'qwen3-coder:test' }) }),
    { taskClass: 'codegen', modelId: 'qwen3-coder:test' });
  assert.deepEqual(classify({ mode: 'execute', capacity_json: JSON.stringify({ modelIdentifier: 'qwen3-coder:test' }) }),
    { taskClass: 'codegen', modelId: 'qwen3-coder:test' });
  assert.deepEqual(classify({ mode: 'autonomous', requested_model_id: 'm_local', capacity_json: 'null' }),
    { taskClass: 'codegen', modelId: 'qwen3-coder:test' });
  // Explicit non-local requested model is not proof of local inference.
  assert.equal(classify({ mode: 'execute', requested_model_id: 'm_remote', capacity_json: 'null' }), null);
  // Provider CLI capacity wins over a stray identifier in the same payload.
  assert.equal(classify({ mode: 'execute', capacity_json: JSON.stringify({ type: 'provider_cli', identifier: 'qwen3-coder:test' }) }), null);
  // Non-object / missing run never classified.
  assert.equal(classify(null), null);
});

// ---------------------------------------------------------------------------
// Unit: real host-facts telemetry mapping (no Kiorly, no network, no fakes)
// ---------------------------------------------------------------------------

test('W876-U3 telemetry builder maps real host facts; Kiorly is never derived (device-a defers); missing facts stay omitted', () => {
  const now = 1_800_000_000_000;
  const factsA = {
    host: { os: 'darwin arm64', architecture: 'arm64' },
    totalMemoryBytes: 64 * GIB, availableMemoryBytes: 24 * GIB, cpuCount: 18, loadAverage1m: 0.75,
    thermal: 'nominal', power: { onAc: true, source: 'ac', lowPowerMode: false }, battery: { present: true, percent: 91 },
  };
  const snapA = buildLocalAITelemetryFromHostFacts({ now, facts: factsA });
  assert.equal(snapA.observedAt, now);
  assert.equal(snapA.id, 'device-a');
  assert.equal(snapA.architecture, 'arm64');
  assert.equal(snapA.totalMemoryBytes, 64 * GIB);
  assert.equal(snapA.availableMemoryBytes, 24 * GIB);
  assert.equal(snapA.cpuCount, 18);
  assert.equal(snapA.loadAverage1m, 0.75);
  assert.equal(snapA.thermal, 'nominal');
  assert.deepEqual(snapA.power, { onAc: true, source: 'ac' });
  assert.equal(snapA.batteryPercent, 91);
  assert.equal(Object.prototype.hasOwnProperty.call(snapA, 'kiorly'), false, 'builder never derives Kiorly state');
  assert.equal(Object.prototype.hasOwnProperty.call(snapA, 'ci'), false, 'device-a host facts carry no CI queue');

  // Even if a stray kiorly object is present in host facts it is NOT forwarded:
  // only a trusted localAITelemetry override may supply a real observation.
  const withStray = buildLocalAITelemetryFromHostFacts({ now, facts: { ...factsA, kiorly: { active: false, priority: 'normal' } } });
  assert.equal(Object.prototype.hasOwnProperty.call(withStray, 'kiorly'), false);

  const snapB = buildLocalAITelemetryFromHostFacts({ now, facts: {
    host: { os: 'darwin x64' }, totalMemoryBytes: 16 * GIB, availableMemoryBytes: 6 * GIB, cpuCount: 12,
    loadAverage1m: 1.2, thermal: 'fair', power: { onAc: true }, ci: { running: 0, pending: 2 },
  } });
  assert.equal(snapB.id, 'device-b');
  assert.equal(snapB.architecture, 'x64');
  assert.deepEqual(snapB.ci, { running: 0, pending: 2 });
  const snapBNoCi = buildLocalAITelemetryFromHostFacts({ now, facts: { host: { os: 'darwin x64' }, thermal: 'nominal', power: { onAc: true } } });
  assert.equal(Object.prototype.hasOwnProperty.call(snapBNoCi, 'ci'), false, 'device-b without a real CI source stays unknown (defers)');

  // Missing/invalid facts stay omitted; nothing is defaulted to a healthy value.
  const battery = buildLocalAITelemetryFromHostFacts({ now, facts: { host: { architecture: 'arm64' }, power: { onAc: false, source: 'battery' }, thermal: 'serious' } });
  assert.equal(battery.thermal, 'serious');
  assert.deepEqual(battery.power, { onAc: false, source: 'battery' });
  assert.equal(Object.prototype.hasOwnProperty.call(battery, 'totalMemoryBytes'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(battery, 'cpuCount'), false);
  const invalidThermal = buildLocalAITelemetryFromHostFacts({ now, facts: { host: { architecture: 'arm64' }, thermal: 'unknown', power: { onAc: null }, freeMemoryBytes: 4 * GIB, availableMemoryBytes: 'lots' } });
  assert.equal(Object.prototype.hasOwnProperty.call(invalidThermal, 'thermal'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(invalidThermal, 'power'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(invalidThermal, 'availableMemoryBytes'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(invalidThermal, 'freeMemoryBytes'), false);

  const empty = buildLocalAITelemetryFromHostFacts({ now, facts: null, nodeArch: 'mips' });
  assert.deepEqual(empty, { observedAt: now, id: 'local-unknown' });
  const noClock = buildLocalAITelemetryFromHostFacts({ facts: factsA });
  assert.equal(Object.prototype.hasOwnProperty.call(noClock, 'observedAt'), false, 'no invented timestamp');

  // Telemetry source: observedAt comes from the injected clock on every read;
  // the trusted override is passed through verbatim.
  const clock = { now: now };
  const source = createLocalAITelemetrySource({ now: () => clock.now, hostFacts: () => ({ ...factsA, availableMemoryBytes: 22 * GIB }) });
  const s1 = source({ now: clock.now });
  assert.equal(s1.observedAt, now);
  assert.equal(s1.availableMemoryBytes, 22 * GIB);
  clock.now += 5000;
  const s2 = source({ now: clock.now });
  assert.equal(s2.observedAt, now + 5000, 'observedAt is fresh on each read');
  const overrideObj = { id: 'device-b', observedAt: 42, marker: 'override' };
  assert.equal(createLocalAITelemetrySource({ override: overrideObj })({ now: 99 }), overrideObj, 'override object is verbatim');
  let seenNow = null;
  const fnOverride = createLocalAITelemetrySource({ now: () => 123, override: ({ now: n }) => { seenNow = n; return { id: 'device-b', observedAt: n }; } })({ now: 321 });
  assert.equal(seenNow, 321);
  assert.equal(fnOverride.observedAt, 321);
  const throwingHostFacts = createLocalAITelemetrySource({ now: () => now, hostFacts: () => { throw new Error('probe failed'); } })({ now });
  assert.deepEqual(throwingHostFacts, { observedAt: now, architecture: 'arm64', id: 'device-a' }, 'probe failure -> unknown telemetry fields (only process architecture), not fake healthy values');
});

// ---------------------------------------------------------------------------
// Unit: per-call fence against the real coordinator (claim reuse, renewal, stale completion)
// ---------------------------------------------------------------------------

test('W876-U4 call fence replays the claim lease, renews on clock advance, settles owned leases and refuses stale completion', () => {
  const T0 = 1_800_000_000_000;
  const clock = { now: T0 };
  const telemetry = { device: deviceA(T0) };
  const admission = createLocalAIRuntimeAdmission({
    now: () => clock.now,
    telemetrySnapshot: ({ now }) => ({ ...telemetry.device, observedAt: now }),
    modelResolver: (request) => (request?.modelId === 'qwen2.5-test:latest'
      ? { id: 'qwen2.5-test:latest', digest: DIGEST_A, weightsBytes: 5 * GIB, contextTokensPerSlot: 4096 }
      : (request?.modelId === 'other-model:7b'
        ? { id: 'other-model:7b', digest: DIGEST_B, weightsBytes: 4 * GIB, contextTokensPerSlot: 4096 }
        : (request?.modelId === 'third-model:8b'
          ? { id: 'third-model:8b', digest: DIGEST_A, weightsBytes: 4 * GIB, contextTokensPerSlot: 4096 }
          : null))),
    qualitySource: ({ model }) => ({ trusted: true, modelId: model.id, modelDigest: model.digest, qualifiedTaskClasses: ALL_CLASSES, qualifiedQualityTiers: ALL_TIERS }),
    leaseTtlMs: 1000, maxLeaseTtlMs: 10000,
  });
  const classify = createLocalAIRunClassifier({ db: null });
  const run = { id: 'pr_fence', attempts: 1, mode: 'ask', capacity_json: JSON.stringify({ type: 'local_model', modelIdentifier: 'qwen2.5-test:latest' }) };
  // Claim-time gate acquires the attempt-scoped lease first.
  const claimRequest = classify(run);
  const claim = admission.acquire({ runId: 'local-ai-prompt:pr_fence:attempt-1', taskClass: claimRequest.taskClass, modelId: claimRequest.modelId });
  assert.equal(claim.decision, 'allowed');

  const fence = createLocalAIRunCallFence({ admission, run, classifyRun: classify, now: () => clock.now });
  assert.deepEqual(fence.claimRequest, claimRequest);
  const reopened = fence.open({ taskClass: claimRequest.taskClass, modelId: 'qwen2.5-test:latest' });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.handle.reused, true);
  assert.equal(reopened.handle.owned, false);
  assert.equal(reopened.handle.runId, 'local-ai-prompt:pr_fence:attempt-1', 'same attempt-scoped request id as the claim gate');
  assert.equal(reopened.handle.lease.leaseId, claim.lease.leaseId, 'idempotent replay of the claim lease');
  assert.equal(reopened.handle.lease.fencingToken, claim.lease.fencingToken);
  assert.equal(admission.snapshot().counts.active, 1, 'no second slot/request was consumed');
  assert.equal(admission.snapshot().counts.waiting, 0);

  // Same-instant guard must not attempt a non-extending renewal; advancing clock renews.
  const sameInstant = fence.guard(reopened.handle);
  assert.equal(sameInstant.ok, true);
  assert.equal(sameInstant.decision.idempotentReplay, true);
  const firstExpiry = reopened.handle.lease.expiresAt;
  clock.now += 400;
  const advanced = fence.guard(reopened.handle);
  assert.equal(advanced.ok, true);
  assert.equal(advanced.decision.reasonCode, 'local_ai_lease_renewed');
  assert.ok(advanced.handle.lease.expiresAt > firstExpiry, 'renewal extends the lease expiry');

  // Claim-owned lease: settle is a no-op (goalPromptWorker.finally releases it).
  assert.equal(fence.settle(reopened.handle, 'succeeded'), null);
  assert.equal(admission.snapshot().counts.active, 1);

  // Fallback candidate opens a call-scoped owned lease; its completion frees the slot.
  const fallback = fence.open({ taskClass: claimRequest.taskClass, modelId: 'other-model:7b' });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.handle.owned, true);
  assert.equal(fallback.handle.reused, false);
  assert.match(fallback.handle.runId, /^local-ai-call:pr_fence:attempt-1:/);
  // Slot cap for device-a is 1, so the second model queue... unless its own pool is used:
  assert.equal(fallback.decision.decision, 'allowed', 'distinct model pool on device-a has its own single slot');
  const settled = fence.settle(fallback.handle, 'succeeded');
  assert.equal(settled.decision, 'allowed');
  assert.equal(settled.reasonCode, 'local_ai_lease_completed');
  assert.equal(admission.snapshot().counts.completed, 1);

  // Stale completion after lease loss: a call-scoped lease that expired is refused.
  const owned = fence.open({ taskClass: claimRequest.taskClass, modelId: 'other-model:7b' });
  assert.equal(owned.ok, true);
  clock.now += 5000; // beyond leaseTtlMs (1000)
  const stale = fence.settle(owned.handle, 'succeeded');
  assert.equal(stale.decision, 'blocked');
  assert.ok(['lease_expired', 'stale_fencing_token', 'attempt_mismatch'].includes(stale.reasonCode), `stale completion refused, got ${stale.reasonCode}`);
  assert.notEqual(stale.released, true);

  // Claim lease released as failed by fallback abandonment -> terminal; cannot be reused.
  // (Fresh run/attempt on its own third model pool.)
  const run2 = { id: 'pr_fence2', attempts: 1, mode: 'ask', capacity_json: JSON.stringify({ type: 'local_model', modelIdentifier: 'third-model:8b' }) };
  const claim2 = admission.acquire({ runId: 'local-ai-prompt:pr_fence2:attempt-1', taskClass: 'repo_summary', modelId: 'third-model:8b' });
  assert.equal(claim2.decision, 'allowed', JSON.stringify(claim2));
  const fence2 = createLocalAIRunCallFence({ admission, run: run2, classifyRun: classify, now: () => clock.now });
  const opened2 = fence2.open({ taskClass: 'repo_summary', modelId: 'third-model:8b' });
  assert.equal(opened2.ok, true);
  assert.equal(opened2.handle.reused, true);
  const abandoned = fence2.abandonReused(opened2.handle, 'chat-candidate-fallback');
  assert.equal(abandoned.decision, 'allowed', JSON.stringify(abandoned));
  assert.equal(abandoned.released, true);
  assert.equal(admission.snapshot().counts.failed, 1);
  // The abandoned run id is terminal: no later reuse/re-acquire.
  const afterAbandon = admission.acquire({ runId: 'local-ai-prompt:pr_fence2:attempt-1', taskClass: 'repo_summary', modelId: 'third-model:8b' });
  assert.equal(afterAbandon.decision, 'blocked');
  assert.equal(afterAbandon.reasonCode, 'local_ai_request_terminal');

  // Gate closes mid-run: guard refuses with the gate reason; it does not extend.
  telemetry.device = deviceA(T0, { thermal: 'serious' });
  clock.now += 50;
  const refused = fence.guard(reopened.handle);
  assert.equal(refused.ok, false);
  assert.equal(refused.decision.reasonCode, 'defer_thermal');
  assert.notEqual(refused.decision.decision, 'allowed');
});

// ---------------------------------------------------------------------------
// App integration (real createApp → scheduler → goalPromptWorker → runPromptRun)
// ---------------------------------------------------------------------------

test('W876-A1 governed default without trusted quality blocks local runs: no model call, no token usage, visible reason', async (t) => {
  const runtime = boot();
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  assert.equal(runtime.v7LocalAIAdmissionMode, 'governed');
  assert.equal(runtime.v7LocalAIQuality.configured, false);
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W876 No Quality');

  let fetchCalls = 0;
  await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('should not happen', 10, 2)); }, async () => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Unqualified local question', mode: 'ask', modelId: 'm_chat' });
    const run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled']);
    assert.equal(run.status, 'blocked', 'unqualified local run must fail closed');
    assert.match(run.error, /model_qualification_unknown/);
    const steps = JSON.parse(run.steps_json);
    assert.ok(steps.some((s) => s.label === 'Local AI admission' && /blocked: model_qualification_unknown/.test(s.detail)), JSON.stringify(steps));
    assert.ok(!steps.some((s) => s.label === 'Dispatch' && /local conversational model/.test(s.detail)), 'no model dispatch step');
  });
  assert.equal(fetchCalls, 0, 'no Ollama HTTP call was attempted');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0, 'no token usage row was written');
  const snap = runtime.v7LocalAIAdmission.snapshot();
  assert.deepEqual(snap.counts, { waiting: 0, active: 0, completed: 0, cancelled: 0, failed: 0, deadletter: 0 }, 'no pool/lease state created for a blocked run');
});

test('W876-A2 trusted quality + telemetry allows the real app path; claim lease held/released; W872 token capture unaffected', async (t) => {
  const runtime = boot({
    localAIQualityEvidence: evidenceFor(['qwen2.5-test:latest']),
    localAITelemetry: ({ now }) => deviceA(now),
  });
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  assert.equal(runtime.v7LocalAIQuality.trusted, true);
  assert.deepEqual([...runtime.v7LocalAIQuality.modelIds], ['qwen2.5-test:latest']);
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W876 Allowed Chat');
  let run;
  await withFetch(async (url, init, callNo) => {
    assert.equal(callNo, 1, 'exactly one local model HTTP call');
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'qwen2.5-test:latest');
    assert.equal(body.stream, false);
    return jsonResponse(ollamaBody('Trusted local answer.', 321, 87));
  }, async (calls) => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Trusted local question', mode: 'ask', modelId: 'm_chat' });
    run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled']);
    assert.equal(calls.length, 1);
  });
  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.output_text, 'Trusted local answer.');
  const steps = JSON.parse(run.steps_json);
  const admit = steps.find((s) => s.label === 'Local AI admission' && /admitted: slot/.test(s.detail));
  assert.ok(admit, `claim-time admission step expected: ${JSON.stringify(steps.filter((s) => s.label === 'Local AI admission'))}`);
  assert.ok(!steps.some((s) => s.label === 'Local AI admission' && /refused|blocked|deferred/.test(s.detail)), JSON.stringify(steps.filter((s) => s.label === 'Local AI admission')));
  // W872 G3 capture unchanged on the allowed path: real provider counts recorded once.
  const rows = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ?').all(run.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].provider, 'ollama');
  assert.equal(rows[0].model, 'qwen2.5-test:latest');
  assert.equal(rows[0].agent, 'local-conversation');
  assert.equal(rows[0].tokens_input, 321);
  assert.equal(rows[0].tokens_output, 87);
  assert.equal(rows[0].cost_class, 'existing_subscription');
  assert.equal(rows[0].created_by, 'runtime:local-ollama');
  // Lease was acquired, held across innerWorker and completed by the worker release.
  const snap = runtime.v7LocalAIAdmission.snapshot();
  assert.equal(snap.counts.completed, 1);
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.pools.length, 1);
  assert.deepEqual(snap.pools[0].activeLeases, []);
  assert.equal(snap.pools[0].fencingWatermarks[`local-ai-prompt:${run.id}:attempt-1`], 1);
});

test('W876-A3 unknown telemetry fails closed as defer_unknown_telemetry queued via scheduled_for (override and real host-facts builder)', async (t) => {
  // (a) real host-facts builder on a device-a fixture: kiorly is never derived
  //     (never inspected), so the policy defers with missing_telemetry:kiorly.
  //     v7HostResourceFacts is the existing trusted server-owned host facts seam.
  const runtime = boot({
    localAIQualityEvidence: evidenceFor(['qwen2.5-test:latest']),
    v7HostResourceFacts: () => ({
      cpuCount: 18, loadAverage1m: 0.4, totalMemoryBytes: 64 * GIB, availableMemoryBytes: 24 * GIB,
      thermal: 'nominal', power: { onAc: true, source: 'ac' },
      host: { os: 'darwin arm64', architecture: 'arm64' },
    }),
    v7WatchdogTickMs: 0,
  });
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W876 Unknown Telemetry');
  let fetchCalls = 0;
  await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('never', 1, 1)); }, async () => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Telemetry unknown', mode: 'ask', modelId: 'm_chat' });
    await waitFor(() => {
      const row = db.prepare('SELECT status, scheduled_for, steps_json FROM prompt_runs WHERE id = ?').get(created.id);
      return row?.status === 'queued' && typeof row.scheduled_for === 'string' && row.scheduled_for.length > 0;
    }, 5000, 'deferred+rescheduled');
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(created.id);
    const steps = JSON.parse(row.steps_json);
    assert.ok(steps.some((s) => s.label === 'Local AI admission' && /deferred: defer_unknown_telemetry/.test(s.detail) && /missing_telemetry:kiorly/.test(s.detail)), JSON.stringify(steps.filter((s) => s.label === 'Local AI admission')));
    assert.ok(Date.parse(row.scheduled_for) > Date.now() - 1000, 'scheduled_for is a real future retry timestamp');
    assert.equal(row.completed_at, null, 'a deferred prompt stays queued, not terminal');
  });
  assert.equal(fetchCalls, 0, 'no model call while telemetry is unknown');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
  const snap = runtime.v7LocalAIAdmission.snapshot();
  assert.equal(snap.counts.waiting, 1, 'the waiter stays queued in the coordinator pool');
  assert.equal(snap.counts.active, 0);

  // (b) an override snapshot without observedAt is rejected by the coordinator
  //     (missing_telemetry:observedAt) and the prompt is queued via scheduled_for.
  const runtime2 = boot({
    localAIQualityEvidence: evidenceFor(['qwen2.5-test:latest']),
    localAITelemetry: () => ({ ...deviceA(0), observedAt: undefined }),
  });
  stopRuntime(t, runtime2);
  seedChatModel(runtime2.db, { id: 'm_chat2', identifier: 'qwen2.5-test:latest' });
  const project2 = await createProject(runtime2.app, runtime2.bootstrap, 'W876 No Timestamp');
  const created2 = await createPrompt(runtime2.app, { projectId: project2.id, promptText: 'Timestamp unknown', mode: 'ask', modelId: 'm_chat2' });
  await waitFor(() => {
    const row = runtime2.db.prepare('SELECT status, scheduled_for, steps_json FROM prompt_runs WHERE id = ?').get(created2.id);
    return row?.status === 'queued' && typeof row.scheduled_for === 'string' && row.scheduled_for.length > 0;
  }, 5000, 'no-timestamp deferral');
  const row2 = runtime2.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(created2.id);
  const steps2 = JSON.parse(row2.steps_json);
  assert.ok(steps2.some((s) => s.label === 'Local AI admission' && /deferred: defer_unknown_telemetry/.test(s.detail) && /observedAt/.test(s.detail)), JSON.stringify(steps2.filter((s) => s.label === 'Local AI admission')));
  assert.equal(runtime2.db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
});

test('W876-A4 policy capacity blocks local runs: CI running (device-b), Kiorly active (device-a), thermal/battery defer via scheduled_for', async (t) => {
  const cases = [
    { label: 'ci', device: (now) => deviceB(now, { ci: { running: 1, pending: 2 } }), expected: 'defer_ci_priority', detail: /ci_running=1;ci_pending=2/ },
    { label: 'kiorly', device: (now) => deviceA(now, { kiorly: { active: true, priority: 'normal', loadPerCore: 0.2 } }), expected: 'defer_kiorly_priority', detail: /kiorly_active/ },
    { label: 'thermal', device: (now) => deviceA(now, { thermal: 'serious' }), expected: 'defer_thermal', detail: /thermal_serious/ },
    { label: 'battery', device: (now) => deviceA(now, { power: { onAc: false, source: 'battery' }, batteryPercent: 80 }), expected: 'defer_power', detail: /on_battery_not_allowed/ },
  ];
  for (const testCase of cases) {
    const runtime = boot({
      localAIQualityEvidence: evidenceFor(['qwen2.5-test:latest']),
      localAITelemetry: ({ now }) => testCase.device(now),
    });
    try {
      const { app, db, bootstrap } = runtime;
      seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
      const project = await createProject(app, bootstrap, `W876 Policy ${testCase.label}`);
      let fetchCalls = 0;
      await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('never', 1, 1)); }, async () => {
        const created = await createPrompt(app, { projectId: project.id, promptText: `Policy ${testCase.label}`, mode: 'ask', modelId: 'm_chat' });
        await waitFor(() => {
          const row = db.prepare('SELECT status, scheduled_for, steps_json FROM prompt_runs WHERE id = ?').get(created.id);
          return row?.status === 'queued' && typeof row.scheduled_for === 'string' && row.scheduled_for.length > 0;
        }, 5000, `policy ${testCase.label} deferral`);
        const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(created.id);
        const steps = JSON.parse(row.steps_json);
        const admitSteps = steps.filter((s) => s.label === 'Local AI admission');
        assert.ok(admitSteps.some((s) => s.detail.includes(`deferred: ${testCase.expected}`) && testCase.detail.test(s.detail)), `${testCase.label}: ${JSON.stringify(admitSteps)}`);
        assert.ok(Date.parse(row.scheduled_for) > Date.now() - 1000);
      });
      assert.equal(fetchCalls, 0, `${testCase.label}: no model call while the policy gate is closed`);
      assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
      const snap = runtime.v7LocalAIAdmission.snapshot();
      assert.equal(snap.counts.active, 0);
      assert.equal(snap.counts.completed, 0);
    } finally {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
  }
});

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

function fixtureRepo(label = 'w876') {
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

test('W876-A5 execute/autonomous local coding is admitted per-call (first attempt, route decided at run time): fence around the real LocalCodingAgent, W872 turns captured, lease completed', async (t) => {
  const repo = fixtureRepo('w876-coding');
  t.after(() => { try { rmSync(repo, { recursive: true, force: true }); } catch { /* best effort temp cleanup */ } });
  const runtime = boot({
    localAIQualityEvidence: evidenceFor(['qwen3-coder:test']),
    localAITelemetry: ({ now }) => deviceA(now),
  });
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedRoutedModel(db, { id: 'm_code', identifier: 'qwen3-coder:test' });
  const project = await createProject(app, bootstrap, 'W876 Coding Allowed', { repoPath: repo });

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
    const reply = turns[Math.min(turn, turns.length - 1)];
    turn += 1;
    return jsonResponse(ollamaBody(reply.content, reply.input, reply.output));
  }, async (calls) => {
    const created = await createPrompt(app, {
      projectId: project.id, mode: 'execute', role: 'backend-engineer', promptText: 'Fix add() so the failing test passes.',
      executionPolicy: { maxIterations: 5 },
    });
    run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled'], 20000);
    assert.equal(calls.length, 3, `three actual local model turns: status=${run?.status} error=${run?.error}`);
  });
  assert.equal(run.status, 'completed', run.error ?? '');
  const steps = JSON.parse(run.steps_json);
  const localSteps = steps.filter((s) => s.label === 'Local AI admission');
  assert.ok(localSteps.some((s) => /per-call lease acquired: slot local-slot-1 · attempt 1/.test(s.detail)), JSON.stringify(localSteps));
  assert.ok(localSteps.some((s) => /lease completed|replayed/.test(s.detail)) || !localSteps.some((s) => /refused|blocked|deferred/.test(s.detail)), JSON.stringify(localSteps));
  assert.ok(!localSteps.some((s) => /blocked|deferred|refused/.test(s.detail)), JSON.stringify(localSteps));
  assert.ok(!steps.some((s) => s.label === 'Token usage unavailable' || s.label === 'Token usage capture failed'));
  assert.match(readFileSync(join(repo, 'calc.js'), 'utf8'), /return a \+ b/, 'the real LocalCodingAgent loop ran and verified the change under the per-call fence');
  const rows = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ? ORDER BY rowid ASC').all(run.id);
  assert.equal(rows.length, 3, 'one measured usage row per actual model turn (W872 unaffected)');
  assert.deepEqual(rows.map((r) => [r.tokens_input, r.tokens_output]), [[50, 10], [60, 12], [70, 14]]);
  const snap = runtime.v7LocalAIAdmission.snapshot();
  assert.equal(snap.counts.completed, 1, 'the per-call owned coding lease was completed from the real agent outcome');
  assert.equal(snap.counts.active, 0);
  assert.equal(snap.counts.failed, 0);
  assert.equal(snap.pools[0].modelId, 'qwen3-coder:test');
  assert.deepEqual(snap.pools[0].activeLeases, []);
});

test('W876-A6 per-call coding fence fails closed without trusted quality (no agent, no model call, no tokens); claim-classified local route reuses the same lease', async (t) => {
  const repo = fixtureRepo('w876-coding-blocked');
  t.after(() => { try { rmSync(repo, { recursive: true, force: true }); } catch { /* best effort temp cleanup */ } });
  const runtime = boot();
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  seedRoutedModel(db, { id: 'm_code', identifier: 'qwen3-coder:test' });
  const project = await createProject(app, bootstrap, 'W876 Coding Blocked', { repoPath: repo });
  let fetchCalls = 0;
  await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('{}', 1, 1)); }, async () => {
    const created = await createPrompt(app, {
      projectId: project.id, mode: 'execute', role: 'backend-engineer', promptText: 'Fix add() so the failing test passes.',
      executionPolicy: { maxIterations: 5 },
    });
    const run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled'], 12000);
    assert.equal(run.status, 'blocked', 'unqualified local coding run must fail closed before the agent starts');
    assert.match(run.error, /model_qualification_unknown/);
    const steps = JSON.parse(run.steps_json);
    assert.ok(steps.some((s) => s.label === 'Local AI admission' && /blocked: model_qualification_unknown/.test(s.detail) && /per-call coding dispatch/.test(s.detail)), JSON.stringify(steps.filter((s) => s.label === 'Local AI admission')));
    assert.ok(!steps.some((s) => s.label === 'Agent turn'), 'the coding agent never started a model turn');
  });
  assert.equal(fetchCalls, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
  const snap = runtime.v7LocalAIAdmission.snapshot();
  assert.deepEqual(snap.counts, { waiting: 0, active: 0, completed: 0, cancelled: 0, failed: 0, deadletter: 0 }, 'blocked quality check creates no pool/lease state');
});

test('W876-A7 non-local provider-classified run is not gated by local admission; explicit mode off restores the legacy path unchanged', async (t) => {
  // (a) An execute run already routed/classified as provider_cli is left to the
  //     existing provider path: classifyRun returns null, the gate does not
  //     acquire or block, and the injected innerWorker still runs.
  const runtime = createApp({
    dbPath: ':memory:', autoStartScheduler: false, v7WatchdogTickMs: 0,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 50,
      worker: async (run) => ({ status: 'completed', output: `provider fixture for ${run.id}` }),
    },
  });
  try {
    const { app, db, bootstrap } = runtime;
    const project = await createProject(app, bootstrap, 'W876 Provider Unaffected');
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Provider CLI work', mode: 'execute', role: 'backend-engineer' });
    db.prepare('UPDATE prompt_runs SET capacity_json = ? WHERE id = ?').run(JSON.stringify({ type: 'provider_cli', kind: 'codex', identifier: 'codex' }), created.id);
    runtime.scheduler.start();
    const run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled'], 8000);
    assert.equal(run.status, 'completed', run.error ?? '');
    assert.equal(run.output_text, `provider fixture for ${run.id}`);
    const steps = JSON.parse(run.steps_json);
    assert.ok(!steps.some((s) => s.label === 'Local AI admission'), 'no local admission attempt for a provider-classified run');
    const snap = runtime.v7LocalAIAdmission.snapshot();
    assert.equal(snap.counts.completed, 0);
    assert.equal(snap.counts.active, 0);
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
  }

  // (b) Explicit localAIAdmissionMode:'off' (compat opt-out): the same
  //     unqualified local prompt that is blocked in governed mode executes.
  const off = boot({ localAIAdmissionMode: 'off' });
  stopRuntime(t, off);
  assert.equal(off.v7LocalAIAdmissionMode, 'off');
  assert.equal(off.v7LocalAIAdmissionGate, null);
  seedChatModel(off.db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const projectOff = await createProject(off.app, off.bootstrap, 'W876 Mode Off');
  let runOff;
  await withFetch(async (url, init, callNo) => {
    assert.equal(callNo, 1);
    return jsonResponse(ollamaBody('Legacy path answer.', 12, 3));
  }, async (calls) => {
    const created = await createPrompt(off.app, { projectId: projectOff.id, promptText: 'Off mode question', mode: 'ask', modelId: 'm_chat' });
    runOff = await waitForRun(off.db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled']);
    assert.equal(calls.length, 1);
  });
  assert.equal(runOff.status, 'completed', runOff.error ?? '');
  assert.equal(runOff.output_text, 'Legacy path answer.');
  assert.ok(!JSON.parse(runOff.steps_json).some((s) => s.label === 'Local AI admission'), 'gate/fence inert when mode off');
  assert.equal(off.db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 1, 'W872 capture still works in off mode');
  assert.deepEqual(off.v7LocalAIAdmission.snapshot().counts, { waiting: 0, active: 0, completed: 0, cancelled: 0, failed: 0, deadletter: 0 });
});

test('W876-A8 invalid/untrusted localAIQualityEvidence never qualifies a local run (fails closed, no model call)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'w876-bad-quality-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  const file = join(dir, 'evidence.json');
  writeFileSync(file, JSON.stringify({ ...evidenceFor(['qwen2.5-test:latest']), trusted: false }));
  const runtime = boot({
    localAIQualityEvidence: file,
    localAITelemetry: ({ now }) => deviceA(now),
  });
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  assert.equal(runtime.v7LocalAIQuality.configured, true);
  assert.equal(runtime.v7LocalAIQuality.trusted, false);
  assert.equal(runtime.v7LocalAIQuality.error.code, 'local_ai_quality/invalid');
  seedChatModel(db, { id: 'm_chat', identifier: 'qwen2.5-test:latest' });
  const project = await createProject(app, bootstrap, 'W876 Untrusted File');
  let fetchCalls = 0;
  await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('never', 1, 1)); }, async () => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Untrusted evidence question', mode: 'ask', modelId: 'm_chat' });
    const run = await waitForRun(db, created.id, ['completed', 'failed', 'blocked', 'waiting', 'cancelled']);
    assert.equal(run.status, 'blocked');
    assert.match(run.error, /model_qualification_unknown/);
  });
  assert.equal(fetchCalls, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0);
});
