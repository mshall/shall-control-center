// V7.1 P0-03/P0-11 SW-375 — W353-R1 model-runtime gate, Hugging Face discovery
// egress, and the model-evolution write family.
//
// W353-R1 (reproduced by w365 S11, fixed here): with the boundary facade ON and
// an active execute deny rule, POST /api/v1/runtime/ollama/load and /unload
// reached the injected Ollama runtime with zero boundary audit rows. Both now
// go through the SAME v7SinkGate as the adjacent model_remove route:
//   * kind model_load / model_unload, classification internal, destination
//     local:model-runtime;
//   * deny -> 403 policy_denied BEFORE loadModel / unloadModel (zero stub calls);
//   * requires_approval -> exact operation-digest approval unlocks ONE call and
//     is consumed once; wrong-digest / changed-body approvals do not authorize;
//   * the boundary audit payload stays content-free (details/key sha256 only);
//   * facade OFF is unchanged.
//
// POST /api/v1/models/discover used to call searchHuggingFace (a direct fetch
// to https://huggingface.co/api/models) and DiscoveryService.ingest with no
// sink/egress gate. It is now gated as model_discover BEFORE the fetch:
//   * classification internal; destination model_registry:huggingface, remote,
//     origin-hash region; channel tool_call;
//   * execute deny -> 403 policy_denied, zero fetch, zero models row;
//   * egress chain: quarantine_unknown_classification -> declare internal ->
//     deny_local_only_policy -> exact destination allowlist -> 
//     deny_approval_required -> exact egress approval -> 200 + one stub fetch +
//     DiscoveryService.ingest writes the catalog rows;
//   * a changed query (new operationId) is not covered by the earlier approval;
//   * the audit payload / ledger stay content-free (query sha256 only).
//
// The five model-evolution writes (review create, measurement, evaluate,
// promote, rollback) were unwrapped in w365's static inventory; all five are
// now gated (classification internal, destination local:model-evolution) and
// write zero state under a deny rule; after revoke the full promote -> rollback
// flow succeeds and writes allow audit rows.
//
// Harness: temp SQLite file through all 68 migrations + temp dataDir, fixed
// v7Now clock, legacy local-instance owner (auth off), injected Ollama runtime
// stub and a stubbed globalThis.fetch (never a real network call). No network,
// no real ollama process, no real model, no owner data, no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const MODEL_NAME = 'w375-runtime-boundary-model:latest';
const QUERY_MARKER = 'w375 discovery query marker';
const EVIDENCE_MARKER = 'w375 synthetic model evolution evidence';

// Same content-free key whitelist w353/w365 assert for every boundary audit row.
const AUDIT_KEYS = [
  'action', 'allowed', 'at', 'boundary', 'category', 'classification', 'code', 'cost',
  'decision', 'destination', 'detailsSha256', 'egress', 'kind', 'operationDigest',
  'operationId', 'operationKeySha256', 'operationRevision', 'reasons', 'schema', 'scope',
].sort();

const DISCOVERY_ROWS = Object.freeze([
  {
    id: 'w375-org/w375-alpha-gguf', tags: ['gguf', 'license:apache-2.0'],
    createdAt: '2026-01-01T00:00:00.000Z', lastModified: '2026-01-02T00:00:00.000Z',
  },
  {
    id: 'w375-org/w375-beta-gguf', tags: ['gguf', 'license:mit'],
    createdAt: '2026-01-03T00:00:00.000Z', lastModified: '2026-01-04T00:00:00.000Z',
  },
]);

function assertSinkBlocked(res, { kind, code, classification, destinationId, decision = 'deny' }) {
  assert.equal(res.status, 403, `${kind}: ${JSON.stringify(res.body).slice(0, 1000)}`);
  if (code) assert.equal(res.body.code, code, `${kind}: ${JSON.stringify(res.body).slice(0, 600)}`);
  const b = res.body.executionBoundary;
  assert.ok(b && typeof b === 'object', `${kind}: denial must expose a structured executionBoundary`);
  assert.equal(b.schema, 'shall.executionBoundary.sink.v1');
  assert.equal(b.kind, kind);
  assert.equal(b.decision, decision);
  assert.equal(b.allowed, false);
  assert.match(String(b.operationDigest), /^sha256:[0-9a-f]{64}$/);
  assert.match(String(b.operationId), /^prompt-run:sink_/);
  if (classification) assert.equal(b.classification, classification);
  if (destinationId) assert.equal(b.destination?.id, destinationId);
  assert.ok(Array.isArray(b.reasons) && b.reasons.length > 0, `${kind}: denial carries reason codes`);
  return b;
}

function assertBoundaryAuditContentFree(h, marker) {
  const auditHits = h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE instr(COALESCE(payload_json, ''), ?) > 0").get(marker).c;
  assert.equal(auditHits, 0, `raw marker must not appear in any audit_events payload: ${marker}`);
  const settings = JSON.stringify(h.db.prepare('SELECT key, value_json FROM workforce_settings').all());
  assert.equal(settings.includes(marker), false, `raw marker must not appear in any persisted boundary state row: ${marker}`);
}

async function withFetchStub(run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    calls.push({ url: href, init });
    if (!href.startsWith('https://huggingface.co/api/models?')) throw new Error(`unexpected fetch in w375 stub: ${href}`);
    return { ok: true, status: 200, json: async () => DISCOVERY_ROWS };
  };
  try { return await run(calls); }
  finally { globalThis.fetch = original; }
}

async function withHarness(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w375-model-boundary-'));
  const clock = { now: BASE };
  const calls = [];
  const ollamaRuntime = {
    endpoint: 'http://127.0.0.1:11434',
    health: async () => ({ ok: true, runtimeStatus: 'running', version: '0.0-w375-stub', modelsCount: 0 }),
    listInstalledModels: async () => [],
    runningModels: async () => [],
    showModel: async (name) => ({ name }),
    loadModel: async (name, opts) => { calls.push({ op: 'load', name, opts }); return { loaded: name }; },
    unloadModel: async (name) => { calls.push({ op: 'unload', name }); return { unloaded: name }; },
    removeModel: async (name) => { calls.push({ op: 'remove', name }); return { removed: name }; },
  };
  const runtime = createApp({
    dbPath: join(dir, 'w375-model-boundary.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now,
    ...(options.facade === true ? {
      v7BoundaryFacade: true,
      v7PromptCostEstimator: () => ({
        pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
        category: 'prompt', source: 'w375-test',
      }),
      v7EgressRegion: 'test-region',
    } : {}),
    ollamaRuntime,
  });
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);
    const api = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const get = (path) => api('GET', path);
    const post = (path, body) => api('POST', path, body ?? {});
    const createProject = async (name = 'W375 model runtime boundary project') => {
      const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project.id;
    };
    const addRule = async (effect, policyId) => {
      const res = await post('/api/v1/v7/policy/rules', { effect, policyId, workspaceId: bootstrap.workspaceId, action: 'execute' });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.rule;
    };
    const revokeRule = async (policyId) => {
      const res = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: policyId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    const auditRows = () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
    const auditCount = () => db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c;
    const modelCount = () => db.prepare('SELECT COUNT(*) AS c FROM models').get().c;
    try {
      return await run({
        runtime, app, db, bootstrap, clock, calls, get, post, createProject, addRule, revokeRule,
        auditRows, auditCount, modelCount,
      });
    } finally {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch (error) {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

// ===========================================================================
// 1. Facade OFF — load/unload and discovery are exactly the old behaviour and
//    write zero boundary audit rows.
// ===========================================================================
test('V7.1 model runtime boundary (SW-375): facade OFF leaves ollama load/unload unchanged with zero boundary audit rows', async () => {
  await withHarness({ facade: false }, async (h) => {
    const load = await h.post('/api/v1/runtime/ollama/load', { name: MODEL_NAME, contextWindow: 4096, keepAlive: '5m' });
    assert.equal(load.status, 200, JSON.stringify(load.body));
    assert.equal(load.body.loaded, MODEL_NAME);
    const unload = await h.post('/api/v1/runtime/ollama/unload', { name: MODEL_NAME });
    assert.equal(unload.status, 200, JSON.stringify(unload.body));
    assert.equal(unload.body.unloaded, MODEL_NAME);
    assert.deepEqual(h.calls.map((entry) => entry.op), ['load', 'unload']);
    assert.equal(h.calls[0].opts.contextWindow, 4096);
    assert.equal(h.calls[0].opts.keepAlive, '5m');
    assert.equal(h.auditCount(), 0, 'facade OFF writes no v7.boundary.sink audit row');
  });
});

test('V7.1 model runtime boundary (SW-375): facade OFF leaves models/discover on the existing huggingface fetch + ingest path with no boundary audit', async () => {
  await withFetchStub(async (fetchCalls) => {
    await withHarness({ facade: false }, async (h) => {
      const before = h.modelCount();
      const res = await h.post('/api/v1/models/discover', { query: QUERY_MARKER, limit: 5 });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.ingested.inserted, 2);
      assert.equal(res.body.ingested.total, 2);
      assert.equal(fetchCalls.length, 1);
      assert.match(fetchCalls[0].url, /^https:\/\/huggingface\.co\/api\/models\?/);
      assert.ok(decodeURIComponent(fetchCalls[0].url).includes('w375 discovery query marker gguf'));
      assert.equal(h.modelCount(), before + 2, 'facade OFF still ingests the discovered candidates');
      assert.equal(h.auditCount(), 0, 'facade OFF writes no v7.boundary.sink audit row');
    });
  });
});

// ===========================================================================
// 2. W353-R1 FIXED — execute deny blocks load/unload BEFORE the runtime.
//    Negative controls: model_remove + settings model sync stay gated; audit
//    rows are content-free.
// ===========================================================================
test('V7.1 model runtime boundary (SW-375): execute deny blocks runtime/ollama/load and unload before the runtime as model_load/model_unload while remove and settings sync remain gated', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    await h.addRule('deny', 'w375-deny-model-runtime');
    const auditBefore = h.auditCount();

    const load = await h.post('/api/v1/runtime/ollama/load', { name: MODEL_NAME, contextWindow: 4096, keepAlive: '5m' });
    assertSinkBlocked(load, { kind: 'model_load', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.match(String(load.body.executionBoundary.operationId), /^prompt-run:sink_model_load_/);
    const unload = await h.post('/api/v1/runtime/ollama/unload', { name: MODEL_NAME });
    assertSinkBlocked(unload, { kind: 'model_unload', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.match(String(unload.body.executionBoundary.operationId), /^prompt-run:sink_model_unload_/);
    assert.equal(h.calls.length, 0, 'denied load/unload never reached the injected Ollama runtime');

    // Negative controls: the adjacent model-remove route and the w355-gated
    // curated settings model sync are still gated and blocked by the same rule.
    const remove = await h.post('/api/v1/runtime/ollama/remove', { name: MODEL_NAME, confirm: true });
    assertSinkBlocked(remove, { kind: 'model_remove', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    const sync = await h.post('/api/v1/settings/models/sync', {});
    assertSinkBlocked(sync, { kind: 'model_sync_local', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.equal(h.calls.length, 0, 'no denied model-runtime route reached the runtime');

    const rows = h.auditRows().slice(-4);
    assert.equal(h.auditCount(), auditBefore + 4, 'one boundary audit row per denied route: load, unload, remove, sync');
    assert.deepEqual(rows.map((row) => row.payload.kind).sort(), ['model_load', 'model_remove', 'model_sync_local', 'model_unload']);
    for (const row of rows) {
      assert.equal(row.payload.allowed, false);
      assert.equal(row.payload.code, 'policy_denied');
      assert.deepEqual(Object.keys(row.payload).sort(), AUDIT_KEYS, 'boundary audit payload is the content-free whitelist');
      assert.equal(JSON.stringify(row.payload).includes(MODEL_NAME), false, 'raw model name must not reach the boundary audit payload');
    }
    assertBoundaryAuditContentFree(h, MODEL_NAME);
  });
});

// ===========================================================================
// 3. requires_approval — exact operation digest, wrong digest / changed body
//    fail closed, one exact approval unlocks exactly one real runtime call.
// ===========================================================================
test('V7.1 model runtime boundary (SW-375): load/unload requires_approval binds the exact digest, allows one runtime call and is consumed once', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    await h.addRule('requires_approval', 'w375-approve-model-runtime');
    const loadBody = { name: MODEL_NAME, contextWindow: 4096, keepAlive: '5m' };

    const loadDenied = await h.post('/api/v1/runtime/ollama/load', loadBody);
    assertSinkBlocked(loadDenied, {
      kind: 'model_load', code: 'policy_requires_approval', classification: 'internal',
      destinationId: 'local:model-runtime', decision: 'requires_approval',
    });
    const op = loadDenied.body.executionBoundary.operation;
    assert.ok(op && op.operationId && op.details, 'the approval denial exposes exact operation facts');
    assert.equal(op.action, 'execute');
    assert.equal(op.revision, 1);
    assert.equal(typeof op.details.promptSha256, 'string');
    assert.equal(h.calls.length, 0, 'a requires_approval denial does not call loadModel');

    // Wrong digest: same operation identity but a mutated details hash.
    const wrong = await h.post('/api/v1/v7/policy/approvals', {
      operation: { ...op, details: { ...op.details, promptSha256: '0'.repeat(64) } },
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
    assert.notEqual(wrong.body.approval.operationDigest, loadDenied.body.executionBoundary.operationDigest);
    const wrongAttempt = await h.post('/api/v1/runtime/ollama/load', loadBody);
    assertSinkBlocked(wrongAttempt, {
      kind: 'model_load', code: 'policy_requires_approval', classification: 'internal',
      destinationId: 'local:model-runtime', decision: 'requires_approval',
    });
    assert.equal(h.calls.length, 0, 'a wrong-digest approval never reached the runtime');

    // Changed body -> different operation digest -> the original approval is stale.
    const changedAttempt = await h.post('/api/v1/runtime/ollama/load', { ...loadBody, contextWindow: 2048 });
    assertSinkBlocked(changedAttempt, {
      kind: 'model_load', code: 'policy_requires_approval', classification: 'internal',
      destinationId: 'local:model-runtime', decision: 'requires_approval',
    });
    assert.notEqual(changedAttempt.body.executionBoundary.operationDigest, loadDenied.body.executionBoundary.operationDigest,
      'changing contextWindow changes the operation digest');
    assert.equal(h.calls.length, 0);

    // Exact approval for the original body; digest matches the denial exactly.
    const exact = await h.post('/api/v1/v7/policy/approvals', { operation: op, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(exact.status, 201, JSON.stringify(exact.body));
    assert.equal(exact.body.approval.operationDigest, loadDenied.body.executionBoundary.operationDigest);
    const allowed = await h.post('/api/v1/runtime/ollama/load', loadBody);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.loaded, MODEL_NAME);
    assert.equal(h.calls.length, 1, 'the exact approval unlocked exactly one loadModel call');
    assert.equal(h.calls[0].op, 'load');
    assert.equal(h.calls[0].name, MODEL_NAME);
    assert.equal(h.calls[0].opts.contextWindow, 4096);
    assert.equal(h.calls[0].opts.keepAlive, '5m');

    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    const consumed = approvals.consumed.filter((entry) => entry.approvalId === exact.body.approval.approvalId);
    assert.equal(consumed.length, 1, 'the exact approval is consumed exactly once');
    const replay = await h.post('/api/v1/runtime/ollama/load', loadBody);
    assertSinkBlocked(replay, { kind: 'model_load', code: 'approval_consumed', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.equal(h.calls.length, 1, 'replaying the consumed approval did not call loadModel again');

    // Same flow for unload.
    const unloadDenied = await h.post('/api/v1/runtime/ollama/unload', { name: MODEL_NAME });
    assertSinkBlocked(unloadDenied, {
      kind: 'model_unload', code: 'policy_requires_approval', classification: 'internal',
      destinationId: 'local:model-runtime', decision: 'requires_approval',
    });
    const unloadApproval = await h.post('/api/v1/v7/policy/approvals', {
      operation: unloadDenied.body.executionBoundary.operation, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(unloadApproval.status, 201, JSON.stringify(unloadApproval.body));
    const unloaded = await h.post('/api/v1/runtime/ollama/unload', { name: MODEL_NAME });
    assert.equal(unloaded.status, 200, JSON.stringify(unloaded.body));
    assert.equal(unloaded.body.unloaded, MODEL_NAME);
    assert.deepEqual(h.calls.map((entry) => entry.op), ['load', 'unload']);
    assert.equal(h.calls[1].name, MODEL_NAME);
    const unloadReplay = await h.post('/api/v1/runtime/ollama/unload', { name: MODEL_NAME });
    assertSinkBlocked(unloadReplay, { kind: 'model_unload', code: 'approval_consumed', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.deepEqual(h.calls.map((entry) => entry.op), ['load', 'unload']);
    assertBoundaryAuditContentFree(h, MODEL_NAME);
  });
});

// ===========================================================================
// 4. models/discover is gated BEFORE the direct Hugging Face fetch. Deny:
//    zero fetch, zero ingest, one content-free audit row.
// ===========================================================================
test('V7.1 model runtime boundary (SW-375): execute deny blocks models/discover before the huggingface fetch and ingest as model_discover', async () => {
  await withFetchStub(async (fetchCalls) => {
    await withHarness({ facade: true }, async (h) => {
      await h.createProject();
      await h.addRule('deny', 'w375-deny-model-discover');
      const before = h.modelCount();
      const auditBefore = h.auditCount();
      const denied = await h.post('/api/v1/models/discover', { query: QUERY_MARKER, limit: 5 });
      const b = assertSinkBlocked(denied, {
        kind: 'model_discover', code: 'policy_denied', classification: 'internal',
      });
      assert.equal(b.destination.locality, 'remote', 'discovery is a remote egress operation');
      assert.equal(b.destination.providerId, 'model_registry:huggingface');
      assert.match(String(b.destination.id), /^model_registry:huggingface:origin-[0-9a-f]{16}$/);
      assert.equal(b.egress, null, 'the policy deny happens before the egress evaluation');
      assert.equal(fetchCalls.length, 0, 'a denied discover never called fetch');
      assert.equal(h.modelCount(), before, 'a denied discover never ran DiscoveryService.ingest');

      const rows = h.auditRows().slice(auditBefore);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].payload.kind, 'model_discover');
      assert.equal(rows[0].payload.allowed, false);
      assert.equal(rows[0].payload.code, 'policy_denied');
      assert.equal(rows[0].payload.destination.locality, 'remote');
      assert.deepEqual(Object.keys(rows[0].payload).sort(), AUDIT_KEYS);
      assert.equal(JSON.stringify(rows[0].payload).includes(QUERY_MARKER), false, 'raw query must not reach the boundary audit payload');
      assertBoundaryAuditContentFree(h, QUERY_MARKER);
    });
  });
});

// ===========================================================================
// 5. models/discover remote egress chain: quarantine -> localOnly -> exact
//    destination allowlist -> approval -> one fetch + ingest.
// ===========================================================================
test('V7.1 model runtime boundary (SW-375): models/discover is fail-closed via the shared egress gate until its exact huggingface destination is declared, allowlisted and approved', async () => {
  await withFetchStub(async (fetchCalls) => {
    await withHarness({ facade: true }, async (h) => {
      await h.createProject();
      const body = { query: QUERY_MARKER, limit: 5 };
      const before = h.modelCount();

      const first = await h.post('/api/v1/models/discover', body);
      assert.equal(first.status, 403, JSON.stringify(first.body));
      assert.equal(first.body.code, 'quarantine_unknown_classification');
      assert.equal(first.body.executionBoundary.kind, 'model_discover');
      assert.equal(first.body.executionBoundary.destination.locality, 'remote');
      assert.equal(first.body.executionBoundary.destination.providerId, 'model_registry:huggingface');
      assert.match(String(first.body.executionBoundary.operationId), /^prompt-run:sink_model_discover_/);
      const operationId = first.body.executionBoundary.operationId;
      assert.equal(fetchCalls.length, 0, 'an unclassified source never reaches the fetch');
      assert.equal(h.modelCount(), before);

      const declared = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId });
      assert.equal(declared.status, 201, JSON.stringify(declared.body));
      const second = await h.post('/api/v1/models/discover', body);
      assert.equal(second.status, 403, JSON.stringify(second.body));
      assert.equal(second.body.code, 'deny_local_only_policy');
      assert.equal(fetchCalls.length, 0, 'local-only policy never reaches the fetch');
      assert.equal(h.modelCount(), before);

      const destination = second.body.executionBoundary.destination;
      const policy = await h.post('/api/v1/v7/egress/policy', {
        localOnly: false,
        allowedDestinations: [{
          providerId: destination.providerId, region: destination.region,
          maxClassification: 'internal', channels: ['tool_call'],
        }],
      });
      assert.equal(policy.status, 200, JSON.stringify(policy.body));
      const third = await h.post('/api/v1/models/discover', body);
      assert.equal(third.status, 403, JSON.stringify(third.body));
      assert.equal(third.body.code, 'deny_approval_required');
      assert.equal(fetchCalls.length, 0, 'an allowlisted destination still needs the egress approval');
      assert.equal(h.modelCount(), before);

      const approved = await h.post('/api/v1/v7/egress/approvals', {
        operationDigest: third.body.executionBoundary.egress.operationDigest,
        classification: 'internal', destination, channels: ['tool_call'],
        basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
      });
      assert.equal(approved.status, 201, JSON.stringify(approved.body));

      // A different query is a different operationId/digest: the approval for
      // the original query must not authorize it (zero fetch, zero ingest).
      const changed = await h.post('/api/v1/models/discover', { ...body, query: 'w375 other query' });
      assert.equal(changed.status, 403, JSON.stringify(changed.body));
      assert.notEqual(changed.body.executionBoundary.operationDigest, third.body.executionBoundary.operationDigest);
      assert.equal(fetchCalls.length, 0, 'the exact approval does not authorize a changed query');
      assert.equal(h.modelCount(), before);

      const allowed = await h.post('/api/v1/models/discover', body);
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      assert.equal(allowed.body.ingested.inserted, 2);
      assert.equal(allowed.body.ingested.total, 2);
      assert.equal(allowed.body.comparison.length, 2);
      assert.equal(fetchCalls.length, 1, 'the allowed discover made exactly one stubbed fetch');
      assert.match(fetchCalls[0].url, /^https:\/\/huggingface\.co\/api\/models\?/);
      assert.ok(decodeURIComponent(fetchCalls[0].url).includes('w375 discovery query marker gguf'));
      assert.equal(h.modelCount(), before + 2, 'DiscoveryService.ingest wrote the two catalog rows');

      const ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
      assert.ok(ledger.entries.some((entry) => entry.code === 'quarantine_unknown_classification'));
      assert.ok(ledger.entries.some((entry) => entry.code === 'deny_local_only_policy'));
      assert.ok(ledger.entries.some((entry) => entry.code === 'deny_approval_required'));
      assert.ok(ledger.entries.some((entry) => entry.decision === 'allow' && entry.operationId === operationId));
      assert.equal(JSON.stringify(ledger).includes(QUERY_MARKER), false, 'the egress ledger stays content-free');

      const allowRow = h.auditRows().find((row) => row.payload.kind === 'model_discover' && row.payload.allowed === true);
      assert.ok(allowRow, 'the allowed discover has an allow audit row');
      assert.equal(allowRow.payload.egress.allowed, true);
      assert.equal(allowRow.payload.destination.locality, 'remote');
      assert.match(String(allowRow.payload.destination.id), /^model_registry:huggingface:origin-[0-9a-f]{16}$/);
      assert.equal(allowRow.payload.classification, 'internal');
      assert.equal(JSON.stringify(allowRow.payload).includes(QUERY_MARKER), false, 'the allow audit payload stays content-free');
      assertBoundaryAuditContentFree(h, QUERY_MARKER);
    });
  });
});

// ===========================================================================
// 6. Model-evolution write family: all five writes are gated; deny blocks
//    before any state change; revoke lets the complete promote -> rollback
//    flow through and writes allow audit rows.
// ===========================================================================
test('V7.1 model runtime boundary (SW-375): the five model-evolution writes are gated (local:model-evolution), denied before any state change, and allowed after revoke', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    await h.addRule('deny', 'w375-deny-model-evolution');
    const reviewBody = {
      taskCategory: 'code_generation',
      championIdentifier: 'w375/champion', championVersion: '1',
      candidateIdentifier: 'w375/candidate', candidateVersion: '1',
      licenseName: 'Apache-2.0', licenseSuitable: true,
      sourceVerified: true, compatibility: 'compatible', storageVerified: true,
    };
    const counts = () => ({
      reviews: h.db.prepare('SELECT COUNT(*) AS c FROM model_evolution_reviews').get().c,
      measurements: h.db.prepare('SELECT COUNT(*) AS c FROM model_evolution_measurements').get().c,
      champions: h.db.prepare('SELECT COUNT(*) AS c FROM model_champions').get().c,
      events: h.db.prepare('SELECT COUNT(*) AS c FROM model_promotion_events').get().c,
    });
    const zero = { reviews: 0, measurements: 0, champions: 0, events: 0 };
    assert.deepEqual(counts(), zero);
    const auditBefore = h.auditCount();

    const denied = [
      await h.post('/api/v1/model-evolution/reviews', reviewBody),
      await h.post('/api/v1/model-evolution/reviews/w375-missing-review/measurements', {
        metric: 'functional_quality', championValue: 0.8, candidateValue: 0.9, evidence: EVIDENCE_MARKER,
      }),
      await h.post('/api/v1/model-evolution/reviews/w375-missing-review/evaluate', {}),
      await h.post('/api/v1/model-evolution/reviews/w375-missing-review/promote', {}),
      await h.post('/api/v1/model-evolution/champions/code_generation/rollback', { reason: EVIDENCE_MARKER }),
    ];
    const kinds = [
      'model_evolution_review_create', 'model_evolution_measurement_record', 'model_evolution_evaluate',
      'model_evolution_promote', 'model_evolution_rollback',
    ];
    denied.forEach((res, index) => assertSinkBlocked(res, {
      kind: kinds[index], code: 'policy_denied', classification: 'internal', destinationId: 'local:model-evolution',
    }));
    assert.deepEqual(counts(), zero, 'all five denied model-evolution writes changed zero state');
    const denyRows = h.auditRows().slice(auditBefore);
    assert.equal(denyRows.length, 5);
    assert.deepEqual(denyRows.map((row) => row.payload.kind), kinds);
    for (const row of denyRows) {
      assert.equal(row.payload.allowed, false);
      assert.deepEqual(Object.keys(row.payload).sort(), AUDIT_KEYS);
    }
    assertBoundaryAuditContentFree(h, EVIDENCE_MARKER);

    await h.revokeRule('w375-deny-model-evolution');

    const created = await h.post('/api/v1/model-evolution/reviews', reviewBody);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const reviewId = created.body.id;
    assert.ok(reviewId);
    for (const [metric, championValue, candidateValue, higherIsBetter] of [
      ['functional_quality', 0.8, 0.9, true], ['tool_reliability', 0.8, 0.9, true],
      ['task_quality', 0.8, 0.9, true], ['latency_ms', 100, 80, false], ['memory_gb', 8, 8, false],
    ]) {
      const measured = await h.post(`/api/v1/model-evolution/reviews/${reviewId}/measurements`, {
        metric, championValue, candidateValue, higherIsBetter, evidence: EVIDENCE_MARKER, sampleSize: 20,
      });
      assert.equal(measured.status, 201, `${metric}: ${JSON.stringify(measured.body)}`);
    }
    const evaluated = await h.post(`/api/v1/model-evolution/reviews/${reviewId}/evaluate`, {});
    assert.equal(evaluated.status, 200, JSON.stringify(evaluated.body));
    assert.equal(evaluated.body.recommendation, 'promote');
    assert.equal(evaluated.body.status, 'evaluated');
    const promoted = await h.post(`/api/v1/model-evolution/reviews/${reviewId}/promote`, { actor: 'owner' });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.equal(promoted.body.champion.model_identifier, 'w375/candidate');
    const rolled = await h.post('/api/v1/model-evolution/champions/code_generation/rollback', { reason: EVIDENCE_MARKER });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
    assert.equal(rolled.body.champion.model_identifier, 'w375/champion');

    const allRows = h.auditRows().slice(auditBefore);
    assert.equal(allRows.length, 14, 'five deny rows + nine allow rows (review, five measurements, evaluate, promote, rollback)');
    const allowRows = allRows.filter((row) => row.payload.allowed === true);
    assert.equal(allowRows.length, 9, 'one allow row per model-evolution write HTTP call');
    assert.deepEqual(allowRows.map((row) => row.payload.kind), [
      'model_evolution_review_create',
      'model_evolution_measurement_record', 'model_evolution_measurement_record',
      'model_evolution_measurement_record', 'model_evolution_measurement_record',
      'model_evolution_measurement_record', 'model_evolution_evaluate',
      'model_evolution_promote', 'model_evolution_rollback',
    ]);
    assert.ok(allowRows.every((row) => row.payload.classification === 'internal'
      && row.payload.destination.id === 'local:model-evolution'));
    assertBoundaryAuditContentFree(h, EVIDENCE_MARKER);
  });
});
