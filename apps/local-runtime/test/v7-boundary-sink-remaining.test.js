// V7.1 P0-03 + P0-11 — remaining owner boundary sinks (SW-339).
//
// Extends the w331 boundarySinks coverage to the branches left unwrapped:
//   * POST /api/v1/health/repairs/:planId/apply | rollback
//   * POST /api/v1/v7/backups/security | backup create | :id/stage | staging/:id/discard
//   * POST /api/v1/plugins/install | :id/enable | :id/disable | :id/suspend |
//     :id/update | :id/rollback | :id/config | DELETE /api/v1/plugins/:id
//   * POST /api/v1/knowledge/:id/verify
//   * POST /api/v1/models/install (remote egress) + POST /api/v1/runtime/ollama/remove
//   * POST /api/v1/updates/apply | rollback | channel
//
// SHALL_V7_BOUNDARY_FACADE / createApp v7BoundaryFacade is the switch.
// OFF (default) = the routes behave exactly as before and no boundary state or
// v7.boundary.sink audit row is created. ON = the SAME facade final policy gate
// as w331 (exact-digest approval consumed once, one classification snapshot,
// claims) runs immediately before the effect and, for the remote model pull,
// egress's shared final gate runs before the process is spawned.
//
// Everything is a temp SQLite file through all 70 migrations + a temp dataDir.
// The model installer binary is /usr/bin/true (set before app.js is imported),
// so an allowed pull exits 0 without touching any network or model store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import { toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import { createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';
import { initializeInstall } from '../../../scripts/shall-updates.mjs';

// OLLAMA_BIN is read at app.js module evaluation time. Stub it before the
// dynamic import so the allowed model-install path never spawns a real pull.
process.env.SHALL_OLLAMA_BIN = existsSync('/usr/bin/true') ? '/usr/bin/true' : process.execPath;
const { createApp } = await import('../src/app.js');

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const STRONG_BACKUP_PASSPHRASE = 'synthetic-correct-horse-battery-staple-339';
// W869: the legacy /api/v1/models/install route now also passes through
// mandatory runtime storage admission. Trusted snapshot/inventory fixture
// (shipped policy stays authoritative) keeps boundary assertions deterministic
// and away from the host's real ~/.ollama/models measurement.
const STORAGE_GIB = 1024 ** 3;
const HEALTHY_STORAGE_ADMISSION = Object.freeze({
  storageAdmissionSnapshot: Object.freeze({ totalBytes: 1024 * STORAGE_GIB, freeBytes: 500 * STORAGE_GIB }),
  storageAdmissionInventory: Object.freeze({
    categories: Object.freeze({ 'local-ai-models': Object.freeze({ bytes: 1 * STORAGE_GIB, measured: true }) }),
  }),
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function manifest(version = '1.0.0') {
  return { ...toPluginManifest('git'), version };
}

async function withHarness(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w339-sinks-'));
  const clock = { now: BASE };
  const ollamaRemoveCalls = [];
  const ollamaRuntime = options.ollamaRuntimeStub
    ? { removeModel: async (name, opts) => { ollamaRemoveCalls.push({ name, opts }); return { ok: true, removed: true }; } }
    : undefined;
  const runtime = createApp({
    dbPath: join(dir, 'w339.db'), dataDir: dir, autoStartScheduler: false,
    allowHealthRepairs: true,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    v7BoundaryFacade: options.facade === true,
    ...(options.facade === true ? {
      v7PromptCostEstimator: () => ({
        pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
        category: 'prompt', source: 'w339-test',
      }),
      v7EgressRegion: 'test-region',
    } : {}),
    v7BackupPassphrase: STRONG_BACKUP_PASSPHRASE,
    pluginAdapters: createCatalogAdapters(),
    ...(ollamaRuntime ? { ollamaRuntime } : {}),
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
    const put = (path, body) => api('PUT', path, body ?? {});
    const patch = (path, body) => api('PATCH', path, body ?? {});
    const del = (path) => api('DELETE', path);
    const createProject = async (name = 'W339 sink project') => {
      const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project.id;
    };
    const addRule = async (effect, policyId) => {
      const res = await post('/api/v1/v7/policy/rules', {
        effect, policyId, workspaceId: bootstrap.workspaceId, action: 'execute',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return policyId;
    };
    const revokeRule = async (policyId) => {
      const res = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: policyId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    const auditRows = () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
    const boundaryAuditCount = () => db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c;
    const stateRowCount = (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c;
    const insertStaleRun = (projectId, id = 'stale-w339') => db.prepare(
      "INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode,lease_owner,lease_expires_at,heartbeat_at,attempts,cancel_requested,updated_at,started_at) VALUES (? ,?,'stale repair fixture','running','execute','worker-1','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z',1,0,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')",
    ).run(id, projectId);
    const runStatus = (id) => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id).status;
    const createHealthPlan = async (projectId, staleId = 'stale-w339') => {
      insertStaleRun(projectId, staleId);
      const res = await post('/api/v1/health/repairs/plans', {
        projectId, actions: ['requeue_stale_leases'], reason: 'w339 owner repair plan',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.persisted, true);
      return res.body.planId;
    };
    const makeKnowledge = async (projectId, content = 'W339 synthetic knowledge record') => {
      const res = await post('/api/v1/knowledge', {
        projectId, category: 'architecture', content, classification: 'internal',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.id;
    };
    const knowledgeStatus = (id) => db.prepare('SELECT verification_status FROM knowledge_records WHERE id = ?').get(id).verification_status;
    try {
      return await run({
        runtime, app, db, bootstrap, clock, dir, ollamaRemoveCalls,
        api, get, post, put, patch, del, createProject, addRule, revokeRule,
        auditRows, boundaryAuditCount, stateRowCount,
        insertStaleRun, runStatus, createHealthPlan, makeKnowledge, knowledgeStatus, sleep,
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

async function makeBackup(h) {
  writeFileSync(join(h.dir, 'brand.json'), JSON.stringify({ brand: 'w339-v1-backup' }));
  const created = await h.post('/api/v1/v7/backups', { sources: ['settings'] });
  assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 1000));
  return created.body.backup.id;
}

async function stageBackup(h, backupId) {
  writeFileSync(join(h.dir, 'brand.json'), JSON.stringify({ brand: 'w339-v2-current' }));
  const future = new Date(h.clock.now + 60_000);
  utimesSync(join(h.dir, 'brand.json'), future, future);
  return h.post(`/api/v1/v7/backups/${backupId}/stage`, {
    selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
  });
}

// ===========================================================================
// 1. Flag OFF: all newly touched routes behave as before; no boundary state or
//    v7.boundary.sink audit row is created.
// ===========================================================================
test('V7.1 remaining boundary sinks: flag OFF leaves health repair, backup, plugin, knowledge and model routes unchanged with no boundary rows', async () => {
  await withHarness({ facade: false, ollamaRuntimeStub: true }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'facade is inactive by default');
    const projectId = await h.createProject();
    const planId = await h.createHealthPlan(projectId);

    const applied = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'off apply' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.status, 'completed');
    assert.equal(h.runStatus('stale-w339'), 'queued');
    const rolled = await h.post(`/api/v1/health/repairs/${planId}/rollback`, { confirm: true, reason: 'off rollback' });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
    assert.equal(h.runStatus('stale-w339'), 'running');

    const sec = await h.post('/api/v1/v7/backups/security', { epochs: { access: 1 } });
    assert.equal(sec.status, 200, JSON.stringify(sec.body));
    const backupId = await makeBackup(h);
    const staged = await stageBackup(h, backupId);
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;
    const discarded = await h.post(`/api/v1/v7/backups/staging/${stagingId}/discard`, {});
    assert.equal(discarded.status, 200, JSON.stringify(discarded.body));

    const installed = await h.post('/api/v1/plugins/install', { manifest: manifest() });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));
    const configured = await h.patch('/api/v1/plugins/git/config', { config: { path: '/w339' } });
    assert.equal(configured.status, 200, JSON.stringify(configured.body));
    const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    const updated = await h.post('/api/v1/plugins/git/update', { manifest: manifest('9.9.9') });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.installedVersion, '9.9.9');
    const rolledBack = await h.post('/api/v1/plugins/git/rollback', { version: '1.0.0' });
    assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.body));
    assert.equal(rolledBack.body.installedVersion, '1.0.0');
    const disabled = await h.post('/api/v1/plugins/git/disable', {});
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    const removedOff = await h.post('/api/v1/runtime/ollama/remove', { name: 'missing-model', confirm: true });
    assert.equal(removedOff.status, 200, JSON.stringify(removedOff.body));
    assert.equal(h.ollamaRemoveCalls.length, 1, 'flag OFF reaches the Ollama runtime once');

    const knowledgeId = await h.makeKnowledge(projectId);
    assert.equal(h.knowledgeStatus(knowledgeId), 'unverified');
    const verified = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId, evidence: 'off evidence' });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(h.knowledgeStatus(knowledgeId), 'verified');

    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.stateRowCount(key), 0, `${key} must not be created when the facade is OFF`);
    }
    assert.equal(h.boundaryAuditCount(), 0, 'no boundary sink audit row when OFF');
  });
});

// ===========================================================================
// 2. Flag ON: every newly wired route is allowed by the default owner policy,
//    the effect happens, and one content-free allow audit row records it.
// ===========================================================================
test('V7.1 remaining boundary sinks: facade ON allows health repair, backup, plugin lifecycle, knowledge verify and model install with allow audits', async () => {
  await withHarness({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'facade is active');
    const projectId = await h.createProject();
    const planId = await h.createHealthPlan(projectId);

    const applied = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'on apply' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(h.runStatus('stale-w339'), 'queued');
    const rolled = await h.post(`/api/v1/health/repairs/${planId}/rollback`, { confirm: true, reason: 'on rollback' });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
    assert.equal(h.runStatus('stale-w339'), 'running');

    const sec = await h.post('/api/v1/v7/backups/security', { epochs: { access: 2 } });
    assert.equal(sec.status, 200, JSON.stringify(sec.body));
    const backupId = await makeBackup(h);
    const staged = await stageBackup(h, backupId);
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 1);
    const discarded = await h.post(`/api/v1/v7/backups/staging/${stagingId}/discard`, {});
    assert.equal(discarded.status, 200, JSON.stringify(discarded.body));
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 0);

    const installed = await h.post('/api/v1/plugins/install', { manifest: manifest() });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));
    assert.equal(installed.body.plugin.enabled, false);
    const configured = await h.patch('/api/v1/plugins/git/config', { config: { path: '/w339' } });
    assert.equal(configured.status, 200, JSON.stringify(configured.body));
    assert.equal(configured.body.config.path, '/w339');
    const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(enabled.body.enabled, true);
    const updated = await h.post('/api/v1/plugins/git/update', { manifest: manifest('9.9.9') });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.installedVersion, '9.9.9');
    const rolledBack = await h.post('/api/v1/plugins/git/rollback', { version: '1.0.0' });
    assert.equal(rolledBack.status, 200, JSON.stringify(rolledBack.body));
    assert.equal(rolledBack.body.installedVersion, '1.0.0');
    const suse = await h.post('/api/v1/plugins/git/suspend', {});
    assert.equal(suse.status, 200, JSON.stringify(suse.body));
    assert.equal(suse.body.state, 'suspended');
    const disabled = await h.post('/api/v1/plugins/git/disable', {});
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    const removed = await h.del('/api/v1/plugins/git');
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.removed, true);

    const knowledgeId = await h.makeKnowledge(projectId);
    const verified = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId, evidence: 'on evidence' });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(h.knowledgeStatus(knowledgeId), 'verified');

    const rows = h.auditRows();
    for (const kind of [
      'health_repair_apply', 'health_repair_rollback', 'backup_security_set', 'backup_create',
      'backup_stage', 'backup_discard_staging', 'plugin_install', 'plugin_config', 'plugin_enable',
      'plugin_update', 'plugin_rollback', 'plugin_suspend', 'plugin_disable', 'plugin_remove', 'knowledge_verify',
    ]) {
      const row = rows.find((entry) => entry.payload.kind === kind && entry.payload.allowed === true);
      assert.ok(row, `expected an allow audit row for ${kind}`);
      assert.equal(row.payload.schema, 'shall.executionBoundary.sink.v1');
      assert.equal(row.payload.decision, 'allow');
      assert.equal(row.payload.action, 'execute');
      assert.equal(row.payload.category, 'execute');
      assert.match(String(row.payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
      assert.match(String(row.payload.operationId), /^prompt-run:sink_/);
      assert.ok(row.payload.destination && row.payload.destination.locality === 'local');
    }
    const pluginRow = rows.find((entry) => entry.payload.kind === 'plugin_enable' && entry.payload.allowed === true);
    assert.equal(pluginRow.payload.destination.id, 'local:plugin');
    assert.equal(pluginRow.payload.classification, 'confidential');
    const healthRow = rows.find((entry) => entry.payload.kind === 'health_repair_apply' && entry.payload.allowed === true);
    assert.equal(healthRow.payload.destination.id, 'local:repair');
    const securityRow = rows.find((entry) => entry.payload.kind === 'backup_security_set' && entry.payload.allowed === true);
    assert.equal(securityRow.payload.classification, 'confidential');
    // The audit payload never carries raw body/details text.
    assert.equal(JSON.stringify(securityRow.payload).includes('epochs'), false);
    assert.equal(JSON.stringify(pluginRow.payload).includes('/w339'), false);
  });
});

// ===========================================================================
// 3. Health repair plan apply/rollback denied before the effect, then allowed.
// ===========================================================================
test('V7.1 remaining boundary sinks: a deny rule blocks health repair plan apply and rollback before any prompt_run change', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await h.createProject();
    const planId = await h.createHealthPlan(projectId);
    await h.addRule('deny', 'w339-deny-health');

    const deniedApply = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'must not apply' });
    assert.equal(deniedApply.status, 403, JSON.stringify(deniedApply.body));
    assert.equal(deniedApply.body.code, 'policy_denied');
    assert.equal(deniedApply.body.executionBoundary.kind, 'health_repair_apply');
    assert.equal(deniedApply.body.executionBoundary.classification, 'internal');
    assert.equal(deniedApply.body.executionBoundary.destination.id, 'local:repair');
    assert.match(String(deniedApply.body.executionBoundary.operationDigest), /^sha256:[0-9a-f]{64}$/);
    assert.equal(h.runStatus('stale-w339'), 'running', 'denied apply did not requeue the stale run');
    assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.health.repair_apply'").get().c, 0,
      'denied apply wrote no health repair audit event');

    const deniedRollback = await h.post(`/api/v1/health/repairs/${planId}/rollback`, { confirm: true });
    assert.equal(deniedRollback.status, 403, JSON.stringify(deniedRollback.body));
    assert.equal(deniedRollback.body.code, 'policy_denied');
    assert.equal(deniedRollback.body.executionBoundary.kind, 'health_repair_rollback');
    assert.equal(h.runStatus('stale-w339'), 'running');

    await h.revokeRule('w339-deny-health');
    const applied = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'allowed apply' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(h.runStatus('stale-w339'), 'queued');

    await h.addRule('deny', 'w339-deny-health-rollback');
    const deniedAgain = await h.post(`/api/v1/health/repairs/${planId}/rollback`, { confirm: true });
    assert.equal(deniedAgain.status, 403, JSON.stringify(deniedAgain.body));
    assert.equal(deniedAgain.body.executionBoundary.kind, 'health_repair_rollback');
    assert.equal(h.runStatus('stale-w339'), 'queued', 'denied rollback left the run queued');

    await h.revokeRule('w339-deny-health-rollback');
    const rolled = await h.post(`/api/v1/health/repairs/${planId}/rollback`, { confirm: true, reason: 'allowed rollback' });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
    assert.equal(h.runStatus('stale-w339'), 'running');

    const deniedKinds = new Set(h.auditRows().filter((row) => row.payload.allowed === false).map((row) => row.payload.kind));
    assert.ok(deniedKinds.has('health_repair_apply'));
    assert.ok(deniedKinds.has('health_repair_rollback'));
  });
});

// ===========================================================================
// 4. Backup security / create / stage / discard: deny blocks the write and
//    leaves the previous state intact; allow performs it.
// ===========================================================================
test('V7.1 remaining boundary sinks: a deny rule blocks backup security, create, stage and discard before effect', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    const beforeSecurity = (await h.get('/api/v1/v7/backups/security')).body;
    const backupId = await makeBackup(h);
    const backupsBefore = (await h.get('/api/v1/v7/backups')).body.backups.length;

    writeFileSync(join(h.dir, 'brand.json'), JSON.stringify({ brand: 'w339-v2-current' }));
    const future = new Date(h.clock.now + 60_000);
    utimesSync(join(h.dir, 'brand.json'), future, future);

    await h.addRule('deny', 'w339-deny-backup');

    const deniedSecurity = await h.post('/api/v1/v7/backups/security', { epochs: { access: 9 } });
    assert.equal(deniedSecurity.status, 403, JSON.stringify(deniedSecurity.body));
    assert.equal(deniedSecurity.body.code, 'policy_denied');
    assert.equal(deniedSecurity.body.executionBoundary.kind, 'backup_security_set');
    assert.deepEqual((await h.get('/api/v1/v7/backups/security')).body, beforeSecurity,
      'denied security set left the persisted metadata unchanged');

    const deniedCreate = await h.post('/api/v1/v7/backups', { sources: ['settings'] });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.executionBoundary.kind, 'backup_create');
    assert.equal((await h.get('/api/v1/v7/backups')).body.backups.length, backupsBefore,
      'denied create wrote no backup record');

    const deniedStage = await h.post(`/api/v1/v7/backups/${backupId}/stage`, {
      selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
    });
    assert.equal(deniedStage.status, 403, JSON.stringify(deniedStage.body));
    assert.equal(deniedStage.body.executionBoundary.kind, 'backup_stage');
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 0,
      'denied stage wrote no staging directory record');

    await h.revokeRule('w339-deny-backup');
    const staged = await stageBackup(h, backupId);
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 1);

    await h.addRule('deny', 'w339-deny-backup-discard');
    const deniedDiscard = await h.post(`/api/v1/v7/backups/staging/${stagingId}/discard`, {});
    assert.equal(deniedDiscard.status, 403, JSON.stringify(deniedDiscard.body));
    assert.equal(deniedDiscard.body.executionBoundary.kind, 'backup_discard_staging');
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 1,
      'denied discard left the staging record in place');

    await h.revokeRule('w339-deny-backup-discard');
    const discarded = await h.post(`/api/v1/v7/backups/staging/${stagingId}/discard`, {});
    assert.equal(discarded.status, 200, JSON.stringify(discarded.body));
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 0);

    const deniedKinds = new Set(h.auditRows().filter((row) => row.payload.allowed === false).map((row) => row.payload.kind));
    for (const kind of ['backup_security_set', 'backup_create', 'backup_stage', 'backup_discard_staging']) {
      assert.ok(deniedKinds.has(kind), `expected a deny audit row for ${kind}`);
    }
  });
});

// ===========================================================================
// 5. Plugin lifecycle: deny blocks install/enable/config/update/disable/
//    suspend/rollback/remove before the registry mutates; revoke restores them.
// ===========================================================================
test('V7.1 remaining boundary sinks: a deny rule blocks plugin install, enable, config, update, disable, suspend, rollback and remove before effect', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    const pluginCount = () => h.db.prepare('SELECT COUNT(*) AS c FROM plugins').get().c;
    const plugin = () => h.db.prepare('SELECT * FROM plugins WHERE id = ?').get('git') ?? null;
    const startCount = pluginCount();

    await h.addRule('deny', 'w339-deny-plugin-a');

    const deniedInstall = await h.post('/api/v1/plugins/install', { manifest: manifest() });
    assert.equal(deniedInstall.status, 403, JSON.stringify(deniedInstall.body));
    assert.equal(deniedInstall.body.code, 'policy_denied');
    assert.equal(deniedInstall.body.executionBoundary.kind, 'plugin_install');
    assert.equal(deniedInstall.body.executionBoundary.destination.id, 'local:plugin');
    assert.equal(deniedInstall.body.executionBoundary.classification, 'confidential');
    assert.equal(pluginCount(), startCount, 'denied install created no plugin row');
    assert.equal(plugin(), null, 'denied install left no plugin row');
    assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM plugin_events WHERE plugin_id = 'git'").get().c, 0,
      'denied install wrote no plugin event');

    await h.revokeRule('w339-deny-plugin-a');
    const installed = await h.post('/api/v1/plugins/install', { manifest: manifest() });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));

    await h.addRule('deny', 'w339-deny-plugin-enable');
    const deniedEnable = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(deniedEnable.status, 403, JSON.stringify(deniedEnable.body));
    assert.equal(deniedEnable.body.executionBoundary.kind, 'plugin_enable');
    assert.equal(plugin().enabled, 0, 'denied enable left the plugin disabled');
    await h.revokeRule('w339-deny-plugin-enable');

    const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(plugin().enabled, 1);

    await h.addRule('deny', 'w339-deny-plugin-b');
    const deniedConfig = await h.patch('/api/v1/plugins/git/config', { config: { path: '/w339' } });
    assert.equal(deniedConfig.status, 403, JSON.stringify(deniedConfig.body));
    assert.equal(deniedConfig.body.executionBoundary.kind, 'plugin_config');
    assert.equal(plugin().config_json, '{}', 'denied config patch did not change plugin config');

    const deniedUpdate = await h.post('/api/v1/plugins/git/update', { manifest: manifest('9.9.9') });
    assert.equal(deniedUpdate.status, 403, JSON.stringify(deniedUpdate.body));
    assert.equal(deniedUpdate.body.executionBoundary.kind, 'plugin_update');
    assert.equal(plugin().installed_version, '1.0.0', 'denied update did not change the installed version');

    const deniedDisable = await h.post('/api/v1/plugins/git/disable', {});
    assert.equal(deniedDisable.status, 403, JSON.stringify(deniedDisable.body));
    assert.equal(deniedDisable.body.executionBoundary.kind, 'plugin_disable');
    assert.equal(plugin().enabled, 1, 'denied disable left the plugin enabled');

    const deniedSuspend = await h.post('/api/v1/plugins/git/suspend', {});
    assert.equal(deniedSuspend.status, 403, JSON.stringify(deniedSuspend.body));
    assert.equal(deniedSuspend.body.executionBoundary.kind, 'plugin_suspend');
    assert.equal(plugin().state, 'enabled', 'denied suspend left the plugin enabled');

    const deniedRollback = await h.post('/api/v1/plugins/git/rollback', { version: '1.0.0' });
    assert.equal(deniedRollback.status, 403, JSON.stringify(deniedRollback.body));
    assert.equal(deniedRollback.body.executionBoundary.kind, 'plugin_rollback');
    assert.equal(plugin().installed_version, '1.0.0');

    const deniedRemove = await h.del('/api/v1/plugins/git');
    assert.equal(deniedRemove.status, 403, JSON.stringify(deniedRemove.body));
    assert.equal(deniedRemove.body.executionBoundary.kind, 'plugin_remove');
    assert.ok(plugin(), 'denied remove left the plugin row');

    await h.revokeRule('w339-deny-plugin-b');
    const updated = await h.post('/api/v1/plugins/git/update', { manifest: manifest('9.9.9') });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(plugin().installed_version, '9.9.9');

    await h.addRule('deny', 'w339-deny-plugin-c');
    const deniedRollback2 = await h.post('/api/v1/plugins/git/rollback', { version: '1.0.0' });
    assert.equal(deniedRollback2.status, 403, JSON.stringify(deniedRollback2.body));
    assert.equal(deniedRollback2.body.executionBoundary.kind, 'plugin_rollback');
    assert.equal(plugin().installed_version, '9.9.9', 'denied rollback left the newer version installed');

    await h.revokeRule('w339-deny-plugin-c');
    const rolled = await h.post('/api/v1/plugins/git/rollback', { version: '1.0.0' });
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
    assert.equal(plugin().installed_version, '1.0.0');
    assert.equal((await h.post('/api/v1/plugins/git/disable', {})).status, 200);
    assert.equal(plugin().enabled, 0);
    assert.equal((await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true })).status, 200);
    assert.equal((await h.post('/api/v1/plugins/git/suspend', {})).status, 200);
    assert.equal(plugin().state, 'suspended');
    const removed = await h.del('/api/v1/plugins/git');
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(plugin(), null);

    const deniedKinds = new Set(h.auditRows().filter((row) => row.payload.allowed === false).map((row) => row.payload.kind));
    for (const kind of [
      'plugin_install', 'plugin_config', 'plugin_enable', 'plugin_update', 'plugin_rollback',
      'plugin_disable', 'plugin_suspend', 'plugin_remove',
    ]) {
      assert.ok(deniedKinds.has(kind), `expected a deny audit row for ${kind}`);
    }
  });
});

// ===========================================================================
// 6. Knowledge verification: deny leaves the record unverified; allow verifies.
// ===========================================================================
test('V7.1 remaining boundary sinks: a deny rule blocks knowledge verification before the status change', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await h.createProject();
    const knowledgeId = await h.makeKnowledge(projectId);
    assert.equal(h.knowledgeStatus(knowledgeId), 'unverified');

    await h.addRule('deny', 'w339-deny-knowledge');
    const denied = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId, evidence: 'must not verify' });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(denied.body.executionBoundary.kind, 'knowledge_verify');
    assert.equal(denied.body.executionBoundary.classification, 'internal');
    assert.equal(denied.body.executionBoundary.destination.id, 'local:knowledge');
    assert.equal(h.knowledgeStatus(knowledgeId), 'unverified', 'denied verify left the record unverified');
    assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'knowledge.verified'").get().c, 0,
      'denied verify wrote no knowledge.verified audit row');

    await h.revokeRule('w339-deny-knowledge');
    const verified = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId, evidence: 'owner evidence' });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.verificationStatus, 'verified');
    assert.equal(h.knowledgeStatus(knowledgeId), 'verified');
    assert.ok(h.auditRows().some((row) => row.payload.kind === 'knowledge_verify' && row.payload.allowed === true));
  });
});

// ===========================================================================
// 7. requires_approval binds the exact operation digest for a remaining sink:
//    the approval unlocks one health apply and is consumed once; a wrong-digest
//    approval does not authorize.
// ===========================================================================
test('V7.1 remaining boundary sinks: requires_approval binds the exact health-repair digest and is consumed exactly once', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await h.createProject();
    const planId = await h.createHealthPlan(projectId);
    await h.addRule('requires_approval', 'w339-approval-health');

    const first = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'approval-gated repair' });
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'policy_requires_approval');
    assert.equal(first.body.executionBoundary.decision, 'requires_approval');
    const op = first.body.executionBoundary.operation;
    assert.ok(op && op.operationId && op.details, 'the denial exposes exact operation facts');
    assert.equal(op.action, 'execute');
    assert.equal(op.revision, 1);
    assert.equal(typeof op.details.promptSha256, 'string');
    assert.equal(h.runStatus('stale-w339'), 'running', 'requires_approval did not apply the repair');

    const issued = await h.post('/api/v1/v7/policy/approvals', { operation: op, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.approval.operationDigest, first.body.executionBoundary.operationDigest);

    const approved = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'approval-gated repair' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(h.runStatus('stale-w339'), 'queued');

    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.equal(approvals.consumed.filter((entry) => entry.approvalId === issued.body.approval.approvalId).length, 1,
      'the exact approval is consumed exactly once');
    assert.equal(approvals.approvals.find((entry) => entry.approvalId === issued.body.approval.approvalId).consumedAt != null, true);

    const replay = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'approval-gated repair' });
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
    assert.equal(replay.body.code, 'approval_consumed');
    assert.equal(h.runStatus('stale-w339'), 'queued');

    const plan2 = await h.createHealthPlan(projectId, 'stale-w339-b');
    const second = await h.post(`/api/v1/health/repairs/${plan2}/apply`, { confirm: true, reason: 'wrong-digest repair' });
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'policy_requires_approval');
    const op2 = second.body.executionBoundary.operation;
    const wrong = await h.post('/api/v1/v7/policy/approvals', {
      operation: { ...op2, details: { ...op2.details, promptSha256: '0'.repeat(64) } },
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
    assert.notEqual(wrong.body.approval.operationDigest, second.body.executionBoundary.operationDigest);
    const stale = await h.post(`/api/v1/health/repairs/${plan2}/apply`, { confirm: true, reason: 'wrong-digest repair' });
    assert.equal(stale.status, 403, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'policy_requires_approval', 'an approval for another digest does not authorize this operation');
    assert.equal(h.runStatus('stale-w339-b'), 'running');
  });
});

// ===========================================================================
// 8. Model download is remote egress: undeclared source quarantine →
//    local-only deny → exact destination allowlist → exact egress approval.
//    Only after all of them does the installer run (stubbed /usr/bin/true).
// ===========================================================================
test('V7.1 remaining boundary sinks: model install is fail-closed via the shared remote egress gate until the exact destination is declared, allowlisted and approved', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    const body = { identifier: 'w339/model-fixture' };

    const first = await h.post('/api/v1/models/install', body);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'quarantine_unknown_classification');
    assert.equal(first.body.executionBoundary.kind, 'model_install');
    assert.equal(first.body.executionBoundary.destination.locality, 'remote');
    assert.equal(first.body.executionBoundary.destination.providerId, 'model_registry:ollama');
    assert.match(String(first.body.executionBoundary.operationId), /^prompt-run:sink_model_install_/);
    assert.equal(first.body.jobId, undefined, 'a quarantined install starts no job');
    const operationId = first.body.executionBoundary.operationId;

    const declared = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId });
    assert.equal(declared.status, 201, JSON.stringify(declared.body));
    const second = await h.post('/api/v1/models/install', body);
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'deny_local_only_policy');
    assert.equal(second.body.jobId, undefined);

    const destination = second.body.executionBoundary.destination;
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: destination.providerId, region: destination.region,
        maxClassification: 'internal', channels: ['tool_call'],
      }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    const third = await h.post('/api/v1/models/install', body);
    assert.equal(third.status, 403, JSON.stringify(third.body));
    assert.equal(third.body.code, 'deny_approval_required');
    assert.equal(third.body.jobId, undefined);

    const approved = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: third.body.executionBoundary.egress.operationDigest,
      classification: 'internal', destination, channels: ['tool_call'],
      basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(approved.status, 201, JSON.stringify(approved.body));
    const fourth = await h.post('/api/v1/models/install', body);
    assert.equal(fourth.status, 202, JSON.stringify(fourth.body));
    assert.ok(fourth.body.jobId, 'the allowed install starts exactly one job');
    assert.match(fourth.body.command, /^ollama pull hf\.co\/w339\/model-fixture$/);

    let job = null;
    for (let i = 0; i < 100; i += 1) {
      job = (await h.get(`/api/v1/models/install/${fourth.body.jobId}`)).body;
      if (job && (job.status === 'done' || job.status === 'failed')) break;
      await h.sleep(10);
    }
    assert.equal(job.status, 'done', JSON.stringify(job));

    const ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    assert.ok(ledger.entries.some((entry) => entry.code === 'quarantine_unknown_classification'));
    assert.ok(ledger.entries.some((entry) => entry.code === 'deny_local_only_policy'));
    assert.ok(ledger.entries.some((entry) => entry.code === 'deny_approval_required'));
    assert.ok(ledger.entries.some((entry) => entry.decision === 'allow' && entry.operationId === operationId));
    const allowRow = h.auditRows().find((row) => row.payload.kind === 'model_install' && row.payload.allowed === true);
    assert.ok(allowRow, 'the allowed model install has an allow audit row');
    assert.equal(allowRow.payload.egress.allowed, true);
    assert.equal(allowRow.payload.destination.locality, 'remote');
  });
});

// ===========================================================================
// 9. Model removal: deny blocks the destructive runtime call; allow calls it once.
// ===========================================================================
test('V7.1 remaining boundary sinks: a deny rule blocks model removal before the Ollama runtime call', async () => {
  await withHarness({ facade: true, ollamaRuntimeStub: true }, async (h) => {
    await h.createProject();
    await h.addRule('deny', 'w339-deny-model-remove');
    const denied = await h.post('/api/v1/runtime/ollama/remove', { name: 'w339-model', confirm: true });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(denied.body.executionBoundary.kind, 'model_remove');
    assert.equal(h.ollamaRemoveCalls.length, 0, 'the denied remove reached no Ollama runtime call');

    await h.revokeRule('w339-deny-model-remove');
    const allowed = await h.post('/api/v1/runtime/ollama/remove', { name: 'w339-model', confirm: true });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.removed, true);
    assert.equal(h.ollamaRemoveCalls.length, 1);
    assert.equal(h.ollamaRemoveCalls[0].name, 'w339-model');
  });
});

// ===========================================================================
// 10. Managed app update channel: deny blocks the channel write before the
//     update engine runs; allow changes it. apply/rollback are deny-tested.
// ===========================================================================
test('V7.1 remaining boundary sinks: a deny rule blocks app update channel, apply and rollback before the update engine', async () => {
  await withHarness({ facade: true }, async (h) => {
    await h.createProject();
    const root = join(h.dir, 'update-install');
    const initialized = initializeInstall({
      root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
      files: { 'main.js': 'export const version = "1.0.0";\n' },
    });
    assert.equal(initialized.ok, true, JSON.stringify(initialized));
    const savedRoot = process.env.SHALL_UPDATE_ROOT;
    process.env.SHALL_UPDATE_ROOT = root;
    try {
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'stable');
      await h.addRule('deny', 'w339-deny-updates');
      const deniedChannel = await h.post('/api/v1/updates/channel', { channel: 'beta' });
      assert.equal(deniedChannel.status, 403, JSON.stringify(deniedChannel.body));
      assert.equal(deniedChannel.body.code, 'policy_denied');
      assert.equal(deniedChannel.body.executionBoundary.kind, 'app_update_channel');
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'stable', 'denied channel write changed nothing');

      const deniedApply = await h.post('/api/v1/updates/apply', { consentToken: 'a'.repeat(64) });
      assert.equal(deniedApply.status, 403, JSON.stringify(deniedApply.body));
      assert.equal(deniedApply.body.executionBoundary.kind, 'app_update_apply');
      const deniedRollback = await h.post('/api/v1/updates/rollback', { confirm: true });
      assert.equal(deniedRollback.status, 403, JSON.stringify(deniedRollback.body));
      assert.equal(deniedRollback.body.executionBoundary.kind, 'app_update_rollback');
      assert.equal((await h.get('/api/v1/updates/status')).body.version, '1.0.0');

      await h.revokeRule('w339-deny-updates');
      const changed = await h.post('/api/v1/updates/channel', { channel: 'beta' });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(changed.body.channel, 'beta');
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'beta');
    } finally {
      if (savedRoot === undefined) delete process.env.SHALL_UPDATE_ROOT;
      else process.env.SHALL_UPDATE_ROOT = savedRoot;
    }
  });
});
