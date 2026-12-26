// V7.1 P0-03 SW-355 follow-up — W353-D1 curated Settings → Models install
// bypass + unwrapped knowledge write family.
//
// W353-D1: POST /api/v1/settings/models/install (curated marketplace route)
// started its own `ollama pull` with the SAME outbound effect as the wrapped
// POST /api/v1/models/install but never called the boundary sink gate or the
// remote egress gate. This file asserts the route now goes through the SAME
// v7SinkGate + remote egress classification before the spawn:
//   * deny rule -> 403 policy_denied (no jobId, no spawn, one deny audit row);
//   * quarantine unknown classification -> deny_local_only_policy ->
//     deny_approval_required -> exact egress approval -> 202 + one spawn.
//
// Sibling curated settings mutations are gated too (settings/models/sync,
// settings/models/:name/toggle and the legacy models/sync-local):
//   * a deny rule blocks the sync/toggle before the model row changes and
//     before Ollama is called;
//   * after revoke the sync + toggle work again and write allow audit rows.
//
// Knowledge write family (POST /knowledge, /import, PATCH /:id, pin/unpin/
// restore, /delete, /retention, /retention/apply) is gated through the same
// sink gate: a deny rule blocks every one before the record changes; the
// record's own classification is the gate classification; after revoke the
// same calls succeed and write allow audit rows.
//
// Harness: temp SQLite through all 70 migrations + temp dataDir, fixed v7Now,
// legacy local-instance owner, injected fake spawn seam and a stub Ollama
// runtime. No network, no real ollama process, no owner data, no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { createApp } from '../src/app.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const MODEL_NAME = 'qwen2.5:0.5b';
// W869: model installs now also pass through mandatory runtime storage
// admission. This trusted snapshot/inventory fixture (shipped policy remains
// authoritative: 500 GiB free of 1 TiB, 1 GiB measured local-ai-models usage)
// keeps the boundary assertions below deterministic and independent of the
// host's real ~/.ollama/models measurement.
const STORAGE_GIB = 1024 ** 3;
const HEALTHY_STORAGE_ADMISSION = Object.freeze({
  storageAdmissionSnapshot: Object.freeze({ totalBytes: 1024 * STORAGE_GIB, freeBytes: 500 * STORAGE_GIB }),
  storageAdmissionInventory: Object.freeze({
    categories: Object.freeze({ 'local-ai-models': Object.freeze({ bytes: 1 * STORAGE_GIB, measured: true }) }),
  }),
});

function makeInstallerSpawn() {
  const spawns = [];
  function spawnImpl(bin, args, opts) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 4900 + spawns.length;
    spawns.push({ bin, args, opts });
    setImmediate(() => {
      try { child.stdout.emit('data', Buffer.from('100%\n')); } catch { /* ignore */ }
      try { child.emit('close', 0); } catch { /* ignore */ }
    });
    return child;
  }
  return { spawns, spawnImpl };
}

function makeOllamaRuntime(installed) {
  const calls = [];
  return {
    calls,
    endpoint: 'http://127.0.0.1:11434',
    health: async () => { calls.push('health'); return { ok: true, runtimeStatus: 'running', version: '0.0-w355-stub', modelsCount: installed.length }; },
    listInstalledModels: async () => { calls.push('list'); return installed.map((name) => ({ name })); },
    runningModels: async () => { calls.push('running'); return []; },
  };
}

async function withHarness(run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w355-curated-'));
  const clock = { now: BASE };
  const spawn = makeInstallerSpawn();
  const ollamaRuntime = makeOllamaRuntime(['llama3.2:1b']);
  const runtime = createApp({
    dbPath: join(dir, 'w355-curated.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now,
    v7BoundaryFacade: true,
    v7PromptCostEstimator: () => ({
      pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
      category: 'prompt', source: 'w355-test',
    }),
    v7EgressRegion: 'test-region',
    modelInstallerSpawn: spawn.spawnImpl,
    ollamaRuntime,
    ...HEALTHY_STORAGE_ADMISSION,
  });
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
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
    const patch = (path, body) => api('PATCH', path, body ?? {});
    const del = (path, body) => api('DELETE', path, body);
    const createProject = async (name = 'W355 curated sink project') => {
      const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project.id;
    };
    const createKnowledge = async (projectId, content, classification = 'internal') => {
      const res = await post('/api/v1/knowledge', { projectId, category: 'architecture', content, classification });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.id;
    };
    const addRule = async (effect, policyId, extra = {}) => {
      const res = await post('/api/v1/v7/policy/rules', { effect, policyId, workspaceId: bootstrap.workspaceId, action: 'execute', ...extra });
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
    const knowledgeRow = (id) => db.prepare('SELECT content, classification, pinned_at, deleted_at FROM knowledge_records WHERE id = ?').get(id);
    const waitJob = async (jobId) => {
      let job = null;
      for (let i = 0; i < 100; i += 1) {
        job = (await get(`/api/v1/models/install/${jobId}`)).body;
        if (job && (job.status === 'done' || job.status === 'failed')) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return job;
    };
    try {
      return await run({
        runtime, app, db, bootstrap, clock, dir, spawn, ollamaRuntime,
        get, post, patch, del, createProject, createKnowledge, addRule, revokeRule,
        auditRows, auditCount, knowledgeRow, waitJob,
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
// 1. W353-D1: curated settings/models/install is denied by the execute deny
//    rule before the spawn (same gate/kind as the legacy models/install).
// ===========================================================================
test('V7.1 curated settings boundary: a deny rule blocks POST /api/v1/settings/models/install before any spawn or job, exactly like legacy models/install', async () => {
  await withHarness(async (h) => {
    await h.createProject();
    await h.addRule('deny', 'w355-curated-deny');
    const before = h.auditCount();
    const jobsBefore = h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink' AND payload_json LIKE '%\"kind\":\"model_install\"%'").get().c;

    const denied = await h.post('/api/v1/settings/models/install', { name: MODEL_NAME });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(denied.body.jobId, undefined, 'a denied curated install starts no job');
    const gate = denied.body.executionBoundary;
    assert.equal(gate.schema, 'shall.executionBoundary.sink.v1');
    assert.equal(gate.kind, 'model_install');
    assert.equal(gate.decision, 'deny');
    assert.equal(gate.allowed, false);
    assert.equal(gate.classification, 'internal');
    assert.equal(gate.destination.locality, 'remote', 'the curated install is a remote egress operation');
    assert.equal(gate.destination.providerId, 'model_registry:ollama');
    assert.equal(typeof gate.destination.region, 'string');
    assert.match(String(gate.operationId), /^prompt-run:sink_model_install_/);
    assert.match(String(gate.operationDigest), /^sha256:[0-9a-f]{64}$/);
    assert.equal(h.spawn.spawns.length, 0, 'the denied curated install never reached the spawn seam');
    assert.equal(h.auditCount(), before + 1, 'the denied curated install wrote one boundary audit row');
    const row = h.auditRows().at(-1);
    assert.equal(row.payload.kind, 'model_install');
    assert.equal(row.payload.allowed, false);
    assert.equal(row.payload.code, 'policy_denied');
    assert.equal(row.payload.destination.locality, 'remote');

    // Control: the legacy route with the same deny rule is denied too.
    const legacy = await h.post('/api/v1/models/install', { identifier: 'w355/model-fixture' });
    assert.equal(legacy.status, 403, JSON.stringify(legacy.body));
    assert.equal(legacy.body.code, 'policy_denied');
    assert.equal(legacy.body.executionBoundary.kind, 'model_install');
    assert.equal(h.spawn.spawns.length, 0);
    assert.equal(h.auditCount(), before + 2);
    assert.equal(jobsBefore >= 0, true);
  });
});

// ===========================================================================
// 2. Curated settings/models/install passes the SAME remote egress gate as
//    legacy models/install: quarantine → localOnly → allowlist → approval.
// ===========================================================================
test('V7.1 curated settings boundary: curated settings/models/install is fail-closed via the shared remote egress gate until its exact destination is declared, allowlisted and approved', async () => {
  await withHarness(async (h) => {
    await h.createProject();
    const body = { name: MODEL_NAME };

    const first = await h.post('/api/v1/settings/models/install', body);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'quarantine_unknown_classification');
    assert.equal(first.body.jobId, undefined, 'a quarantined curated install starts no job');
    assert.equal(first.body.executionBoundary.kind, 'model_install');
    assert.equal(first.body.executionBoundary.destination.locality, 'remote');
    assert.equal(first.body.executionBoundary.destination.providerId, 'model_registry:ollama');
    assert.match(String(first.body.executionBoundary.operationId), /^prompt-run:sink_model_install_/);
    const operationId = first.body.executionBoundary.operationId;
    assert.equal(h.spawn.spawns.length, 0);

    const declared = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId });
    assert.equal(declared.status, 201, JSON.stringify(declared.body));
    const second = await h.post('/api/v1/settings/models/install', body);
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'deny_local_only_policy');
    assert.equal(second.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, 0);

    const destination = second.body.executionBoundary.destination;
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: destination.providerId, region: destination.region,
        maxClassification: 'internal', channels: ['tool_call'],
      }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    const third = await h.post('/api/v1/settings/models/install', body);
    assert.equal(third.status, 403, JSON.stringify(third.body));
    assert.equal(third.body.code, 'deny_approval_required');
    assert.equal(third.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, 0);

    const approved = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: third.body.executionBoundary.egress.operationDigest,
      classification: 'internal', destination, channels: ['tool_call'],
      basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(approved.status, 201, JSON.stringify(approved.body));
    const fourth = await h.post('/api/v1/settings/models/install', body);
    assert.equal(fourth.status, 202, JSON.stringify(fourth.body));
    assert.ok(fourth.body.jobId, 'the allowed curated install starts exactly one job');
    assert.equal(fourth.body.command, `ollama pull ${MODEL_NAME}`);
    assert.equal(h.spawn.spawns.length, 1, 'the allowed curated install reached the spawn seam once');
    assert.deepEqual(h.spawn.spawns[0].args, ['pull', MODEL_NAME]);

    const job = await h.waitJob(fourth.body.jobId);
    assert.equal(job.status, 'done', JSON.stringify(job));

    const ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    assert.ok(ledger.entries.some((entry) => entry.code === 'quarantine_unknown_classification'));
    assert.ok(ledger.entries.some((entry) => entry.code === 'deny_local_only_policy'));
    assert.ok(ledger.entries.some((entry) => entry.code === 'deny_approval_required'));
    assert.ok(ledger.entries.some((entry) => entry.decision === 'allow' && entry.operationId === operationId));

    const allowRow = h.auditRows().find((row) => row.payload.kind === 'model_install' && row.payload.allowed === true);
    assert.ok(allowRow, 'the allowed curated install has an allow audit row');
    assert.equal(allowRow.payload.egress.allowed, true);
    assert.equal(allowRow.payload.destination.locality, 'remote');
    assert.equal(allowRow.payload.classification, 'internal');
  });
});

// ===========================================================================
// 3. Sibling curated settings mutations: sync + toggle + legacy sync-local
//    are gated too; deny blocks with zero model-row change, revoke allows.
// ===========================================================================
test('V7.1 curated settings boundary: settings/models sync and toggle (and legacy models/sync-local) are gated, denied before side effect, and allowed after revoke', async () => {
  await withHarness(async (h) => {
    await h.createProject();
    const modelsBefore = h.db.prepare('SELECT COUNT(*) AS c FROM models').get().c;
    await h.addRule('deny', 'w355-curated-sibling-deny');

    const deniedSync = await h.post('/api/v1/settings/models/sync', {});
    assert.equal(deniedSync.status, 403, JSON.stringify(deniedSync.body));
    assert.equal(deniedSync.body.code, 'policy_denied');
    assert.equal(deniedSync.body.executionBoundary.kind, 'model_sync_local');
    assert.equal(deniedSync.body.executionBoundary.destination.id, 'local:model-runtime');
    assert.equal(deniedSync.body.executionBoundary.destination.locality, 'local');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM models').get().c, modelsBefore, 'denied sync inserted no model row');

    const deniedLegacySync = await h.post('/api/v1/models/sync-local', {});
    assert.equal(deniedLegacySync.status, 403, JSON.stringify(deniedLegacySync.body));
    assert.equal(deniedLegacySync.body.code, 'policy_denied');
    assert.equal(deniedLegacySync.body.executionBoundary.kind, 'model_sync_local');

    const toggleName = encodeURIComponent('llama3.2:1b');
    const deniedToggle = await h.post(`/api/v1/settings/models/${toggleName}/toggle`, {});
    assert.equal(deniedToggle.status, 403, JSON.stringify(deniedToggle.body));
    assert.equal(deniedToggle.body.code, 'policy_denied');
    assert.equal(deniedToggle.body.executionBoundary.kind, 'model_toggle');
    assert.equal(deniedToggle.body.executionBoundary.destination.id, 'local:model-runtime');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM models').get().c, modelsBefore, 'denied toggle changed no model row');
    assert.equal(h.ollamaRuntime.calls.length, 0, 'denied sync/toggle never called the Ollama runtime');

    // Revoke the rule: sync inserts the installed model, then toggle changes
    // its lifecycle; both write allow audit rows.
    await h.revokeRule('w355-curated-sibling-deny');
    const sync = await h.post('/api/v1/settings/models/sync', {});
    assert.equal(sync.status, 200, JSON.stringify(sync.body));
    assert.ok(h.db.prepare('SELECT COUNT(*) AS c FROM models').get().c > modelsBefore, 'allowed sync upserted the installed model');
    const toggle = await h.post(`/api/v1/settings/models/${toggleName}/toggle`, {});
    assert.equal(toggle.status, 200, JSON.stringify(toggle.body));
    assert.equal(toggle.body.lifecycle, 'disabled');
    assert.equal(toggle.body.disabled, true);

    const rows = h.auditRows();
    assert.ok(rows.some((row) => row.payload.kind === 'model_sync_local' && row.payload.allowed === false));
    assert.ok(rows.some((row) => row.payload.kind === 'model_sync_local' && row.payload.allowed === true));
    assert.ok(rows.some((row) => row.payload.kind === 'model_toggle' && row.payload.allowed === false));
    assert.ok(rows.some((row) => row.payload.kind === 'model_toggle' && row.payload.allowed === true));

    const syncRow = rows.find((row) => row.payload.kind === 'model_sync_local' && row.payload.allowed === true);
    assert.equal(syncRow.payload.destination.locality, 'local');
    assert.equal(syncRow.payload.classification, 'internal');
    assert.match(String(syncRow.payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
  });
});

// ===========================================================================
// 4. Knowledge write family is gated: deny blocks create/import/PATCH/
//    pin/unpin/restore/delete/retention/retention-apply before any record
//    change; the record classification is the gate classification.
// ===========================================================================
test('V7.1 knowledge boundary: a deny rule blocks the knowledge create/import/PATCH/pin/restore/delete/retention family before any record change', async () => {
  await withHarness(async (h) => {
    const projectId = await h.createProject();
    const knowledgeId = await h.createKnowledge(projectId, 'W355 knowledge before deny', 'internal');
    assert.equal(h.knowledgeRow(knowledgeId).content, 'W355 knowledge before deny');
    await h.addRule('deny', 'w355-knowledge-write-deny');
    const countBefore = h.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records').get().c;

    const deniedCreate = await h.post('/api/v1/knowledge', {
      projectId, category: 'architecture', content: 'W355 denied knowledge create', classification: 'internal',
    });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'policy_denied');
    assert.equal(deniedCreate.body.executionBoundary.kind, 'knowledge_create');
    assert.equal(deniedCreate.body.executionBoundary.destination.id, 'local:knowledge');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records').get().c, countBefore, 'denied knowledge create wrote no record');

    const deniedImport = await h.post('/api/v1/knowledge/import', { projectId });
    assert.equal(deniedImport.status, 403, JSON.stringify(deniedImport.body));
    assert.equal(deniedImport.body.code, 'policy_denied');
    assert.equal(deniedImport.body.executionBoundary.kind, 'knowledge_import');

    const deniedVerify = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId, evidence: 'must not verify' });
    assert.equal(deniedVerify.status, 403, JSON.stringify(deniedVerify.body));
    assert.equal(deniedVerify.body.code, 'policy_denied');
    assert.equal(deniedVerify.body.executionBoundary.kind, 'knowledge_verify');

    const deniedPatch = await h.patch(`/api/v1/knowledge/${knowledgeId}`, {
      projectId, content: 'W355 knowledge modified under deny', classification: 'confidential',
    });
    assert.equal(deniedPatch.status, 403, JSON.stringify(deniedPatch.body));
    assert.equal(deniedPatch.body.code, 'policy_denied');
    assert.equal(deniedPatch.body.executionBoundary.kind, 'knowledge_update');
    assert.equal(deniedPatch.body.executionBoundary.classification, 'internal', 'gate classification is the live record classification');
    assert.equal(deniedPatch.body.executionBoundary.destination.id, 'local:knowledge');
    const afterPatch = h.knowledgeRow(knowledgeId);
    assert.equal(afterPatch.content, 'W355 knowledge before deny', 'denied PATCH left content unchanged');
    assert.equal(afterPatch.classification, 'internal', 'denied PATCH left classification unchanged');

    const deniedPin = await h.post(`/api/v1/knowledge/${knowledgeId}/pin`, { projectId });
    assert.equal(deniedPin.status, 403, JSON.stringify(deniedPin.body));
    assert.equal(deniedPin.body.executionBoundary.kind, 'knowledge_pin');
    assert.equal(h.knowledgeRow(knowledgeId).pinned_at, null, 'denied pin left the record unpinned');

    const deniedUnpin = await h.post(`/api/v1/knowledge/${knowledgeId}/unpin`, { projectId });
    assert.equal(deniedUnpin.status, 403, JSON.stringify(deniedUnpin.body));
    assert.equal(deniedUnpin.body.executionBoundary.kind, 'knowledge_unpin');

    const deniedRestore = await h.post(`/api/v1/knowledge/${knowledgeId}/restore`, { projectId });
    assert.equal(deniedRestore.status, 403, JSON.stringify(deniedRestore.body));
    assert.equal(deniedRestore.body.executionBoundary.kind, 'knowledge_restore');

    const deniedDelete = await h.post(`/api/v1/knowledge/${knowledgeId}/delete`, { projectId, reason: 'W355 denied delete' });
    assert.equal(deniedDelete.status, 403, JSON.stringify(deniedDelete.body));
    assert.equal(deniedDelete.body.code, 'policy_denied');
    assert.equal(deniedDelete.body.executionBoundary.kind, 'knowledge_delete');
    assert.equal(h.knowledgeRow(knowledgeId).deleted_at, null, 'denied soft delete left the record present');

    const deniedRetention = await h.post(`/api/v1/knowledge/${knowledgeId}/retention`, {
      projectId, retentionUntil: iso(h.clock.now + 7 * 24 * 60 * 60 * 1000),
    });
    assert.equal(deniedRetention.status, 403, JSON.stringify(deniedRetention.body));
    assert.equal(deniedRetention.body.executionBoundary.kind, 'knowledge_retention_set');
    assert.equal(h.knowledgeRow(knowledgeId).deleted_at, null);

    const deniedApply = await h.post('/api/v1/knowledge/retention/apply', { projectId, dryRun: true });
    assert.equal(deniedApply.status, 403, JSON.stringify(deniedApply.body));
    assert.equal(deniedApply.body.code, 'policy_denied');
    assert.equal(deniedApply.body.executionBoundary.kind, 'knowledge_retention_apply');
    assert.equal(h.knowledgeRow(knowledgeId).deleted_at, null, 'denied retention apply left the record present');

    assert.equal(h.knowledgeRow(knowledgeId).content, 'W355 knowledge before deny');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records').get().c, countBefore);

    const rows = h.auditRows();
    for (const kind of ['knowledge_create', 'knowledge_import', 'knowledge_verify', 'knowledge_update',
      'knowledge_pin', 'knowledge_unpin', 'knowledge_restore', 'knowledge_delete',
      'knowledge_retention_set', 'knowledge_retention_apply']) {
      const deniedRow = rows.find((row) => row.payload.kind === kind && row.payload.allowed === false);
      assert.ok(deniedRow, `expected a denied boundary audit row for ${kind}`);
      assert.equal(deniedRow.payload.code, 'policy_denied');
      assert.equal(deniedRow.payload.destination.id, 'local:knowledge');
    }
  });
});

// ===========================================================================
// 5. Knowledge write family after revoke: the same calls succeed, the gate
//    classification follows the record classification (confidential).
// ===========================================================================
test('V7.1 knowledge boundary: after the deny rule is revoked the knowledge write family succeeds and a confidential record is classified at its gate', async () => {
  await withHarness(async (h) => {
    const projectId = await h.createProject();
    const knowledgeId = await h.createKnowledge(projectId, 'W355 knowledge to edit', 'internal');

    await h.addRule('deny', 'w355-knowledge-revoke-deny');
    const denied = await h.patch(`/api/v1/knowledge/${knowledgeId}`, { projectId, content: 'W355 knowledge after revoke', classification: 'confidential' });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.executionBoundary.kind, 'knowledge_update');
    assert.equal(h.knowledgeRow(knowledgeId).content, 'W355 knowledge to edit');

    await h.revokeRule('w355-knowledge-revoke-deny');
    const patched = await h.patch(`/api/v1/knowledge/${knowledgeId}`, { projectId, content: 'W355 knowledge after revoke', classification: 'confidential' });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(h.knowledgeRow(knowledgeId).content, 'W355 knowledge after revoke');
    assert.equal(h.knowledgeRow(knowledgeId).classification, 'confidential');

    const pinned = await h.post(`/api/v1/knowledge/${knowledgeId}/pin`, { projectId });
    assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
    assert.notEqual(h.knowledgeRow(knowledgeId).pinned_at, null);
    const unpinned = await h.post(`/api/v1/knowledge/${knowledgeId}/unpin`, { projectId });
    assert.equal(unpinned.status, 200, JSON.stringify(unpinned.body));
    assert.equal(h.knowledgeRow(knowledgeId).pinned_at, null);

    // The record now carries 'confidential': the gate classification follows it.
    await h.addRule('deny', 'w355-knowledge-confidential-deny');
    const deniedDelete = await h.post(`/api/v1/knowledge/${knowledgeId}/delete`, { projectId, reason: 'W355 confidential delete denied' });
    assert.equal(deniedDelete.status, 403, JSON.stringify(deniedDelete.body));
    assert.equal(deniedDelete.body.executionBoundary.kind, 'knowledge_delete');
    assert.equal(deniedDelete.body.executionBoundary.classification, 'confidential');
    assert.equal(h.knowledgeRow(knowledgeId).deleted_at, null);
    await h.revokeRule('w355-knowledge-confidential-deny');

    const deleted = await h.post(`/api/v1/knowledge/${knowledgeId}/delete`, { projectId, reason: 'W355 allowed delete' });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.notEqual(h.knowledgeRow(knowledgeId).deleted_at, null, 'allowed soft delete soft-deleted the record');

    // A fresh create goes through the same gate and writes its allow audit row.
    const created = await h.post('/api/v1/knowledge', {
      projectId, category: 'architecture', content: 'W355 allowed knowledge create', classification: 'internal',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const rows = h.auditRows();
    assert.ok(rows.some((row) => row.payload.kind === 'knowledge_update' && row.payload.allowed === true));
    assert.ok(rows.some((row) => row.payload.kind === 'knowledge_create' && row.payload.allowed === true));
    assert.ok(rows.some((row) => row.payload.kind === 'knowledge_delete' && row.payload.allowed === true));
    const allowRow = rows.find((row) => row.payload.kind === 'knowledge_create' && row.payload.allowed === true);
    assert.equal(allowRow.payload.destination.id, 'local:knowledge');
    assert.match(String(allowRow.payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
  });
});
