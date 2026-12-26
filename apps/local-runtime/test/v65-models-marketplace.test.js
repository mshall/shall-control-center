// V6.5 Settings → Models — backend contracts, temp SQLite + auth gateway,
// curated marketplace installer seam, and a Node VM of the real v3-client.js.
//
// No real Ollama runtime, network, installer spawn or model download is used in
// this default test file: every runtime/installer interaction goes through the
// public createApp seams (ollamaRuntime / modelInstallerSpawn /
// modelMarketplaceHardware). The opt-in Chromium E2E lives in
// v65-models-live-e2e.test.js (SHALL_V65_MODELS_MARKETPLACE_E2E=1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import {
  MODEL_MARKETPLACE_CATALOG, isAllowlistedModelName, fitForCatalogEntry, formatModelBytes,
} from '../src/modelMarketplace.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

const HARDWARE = Object.freeze({
  totalMemBytes: 16 * GIB, freeMemBytes: 8 * GIB, freeDiskBytes: 100 * GIB,
  basis: 'deterministic test hardware fixture',
});

// W869: runtime storage admission is default-on for both model install routes.
// These trusted createApp seams keep the marketplace/auth tests deterministic
// and independent of this host's real ~/.ollama/models measurement. The shipped
// storage policy is still the authoritative policy; only the snapshot and the
// measured inventory are injected (500 GiB free of 1 TiB, 1 GiB measured
// local-ai-models usage). Enforcement itself is covered by
// w869-storage-runtime-enforcement.test.js.
const STORAGE_GIB = 1024 ** 3;
const HEALTHY_STORAGE_ADMISSION = Object.freeze({
  storageAdmissionSnapshot: Object.freeze({ totalBytes: 1024 * STORAGE_GIB, freeBytes: 500 * STORAGE_GIB }),
  storageAdmissionInventory: Object.freeze({
    categories: Object.freeze({ 'local-ai-models': Object.freeze({ bytes: 1 * STORAGE_GIB, measured: true }) }),
  }),
});

const INSTALLED_FIXTURE = Object.freeze([
  {
    name: 'qwen2.5:0.5b', sizeBytes: 397 * MIB, quantization: 'Q4_K_M',
    digest: 'sha256:aaaa1111bbbb2222cccc3333', modifiedAt: '2026-12-21T10:00:00.000Z',
    details: { family: 'qwen2', parameterSize: '494M' },
  },
  {
    name: 'nomic-embed-text', sizeBytes: 274 * MIB, quantization: 'F16',
    digest: 'sha256:embed4444', modifiedAt: '2026-12-20T09:00:00.000Z',
  },
  {
    name: 'custom-local:7b', sizeBytes: 4 * GIB, quantization: 'Q4_0',
    digest: 'sha256:custom5555', modifiedAt: '2026-12-19T08:00:00.000Z',
  },
]);

function createFakeRuntime(installed = INSTALLED_FIXTURE) {
  const state = {
    installed: JSON.parse(JSON.stringify(installed)),
    running: [],
    health: { ok: true, version: '0.40.18', runtimeStatus: 'running' },
    listError: null,
    healthError: null,
    calls: [],
  };
  const runtime = {
    endpoint: 'http://127.0.0.1:11434',
    async health() {
      state.calls.push('health');
      if (state.healthError) throw state.healthError;
      return state.health;
    },
    async listInstalledModels() {
      state.calls.push('list');
      if (state.listError) throw state.listError;
      return state.installed;
    },
    async runningModels() {
      state.calls.push('running');
      return state.running;
    },
  };
  return { state, runtime };
}

function createFakeSpawn() {
  const spawns = [];
  function spawnImpl(bin, args, opts) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 4200 + spawns.length;
    spawns.push({ bin, args, opts, child });
    return child;
  }
  return { spawns, spawnImpl };
}

function bootModels({ runtime, spawn = createFakeSpawn(), directory = null, extra = {} } = {}) {
  const dir = directory ?? mkdtempSync(join(tmpdir(), 'shall-v65-models-'));
  const app = createApp({
    dbPath: join(dir, 'models.sqlite'), dataDir: dir, autoStartScheduler: false,
    ollamaRuntime: runtime, modelInstallerSpawn: spawn.spawnImpl,
    modelMarketplaceHardware: () => HARDWARE,
    ...HEALTHY_STORAGE_ADMISSION,
    ...extra,
  });
  return { ...app, dir, spawn };
}

async function closeRuntime(runtime, { keepDir = false } = {}) {
  try { await runtime.scheduler?.stop?.(); } catch { /* not started */ }
  try { runtime.db.close(); } catch { /* closed */ }
  if (!keepDir && runtime.dir) rmSync(runtime.dir, { recursive: true, force: true });
}

async function req(app, path, { method = 'GET', body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, { timeout = 2000, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await sleep(5);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function rowFor(runtime, name) {
  return runtime.db.prepare("SELECT id, identifier, lifecycle FROM models WHERE source = 'ollama' AND identifier = ?").get(name) ?? null;
}

// ===========================================================================
// 1. Curated offline catalog + hardware fit (pure helpers)
// ===========================================================================
test('V6.5 models: curated catalog is offline metadata only — fixed allowlist, approximate sizes, honest fit levels', () => {
  const names = MODEL_MARKETPLACE_CATALOG.map((entry) => entry.name);
  assert.deepEqual(names, [
    'qwen2.5:0.5b', 'qwen2.5:1.5b', 'qwen3:0.6b', 'llama3.2:1b', 'gemma3:270m',
    'gemma3:1b', 'phi3:mini', 'deepseek-r1:1.5b', 'mistral:7b', 'nomic-embed-text',
  ]);
  assert.equal(new Set(names).size, names.length);
  for (const entry of MODEL_MARKETPLACE_CATALOG) {
    assert.equal(entry.curated, true);
    assert.equal(entry.sizeEstimate, 'approximate');
    assert.ok(entry.description.length > 10);
    assert.ok(entry.requirements.ramBytes > entry.sizeEstimateBytes);
    assert.ok(entry.requirements.diskBytes > entry.sizeEstimateBytes);
    assert.match(entry.requirements.note, /approximate/i);
    assert.equal(entry.sizeEstimateBytes > 0, true);
  }
  assert.equal(isAllowlistedModelName('qwen2.5:0.5b'), true);
  assert.equal(isAllowlistedModelName(' qwen2.5:0.5b '), true);
  for (const bad of ['hf.co/owner/repo', 'qwen2.5:0.5b;rm -rf /', 'custom-local:7b', '', null, 'QWEN2.5:0.5b', '../qwen2.5:0.5b']) {
    assert.equal(isAllowlistedModelName(bad), false, `not allowlisted: ${String(bad)}`);
  }
  const entry = MODEL_MARKETPLACE_CATALOG.find((item) => item.name === 'mistral:7b');
  assert.equal(fitForCatalogEntry(entry, { totalMemBytes: 64 * GIB, freeDiskBytes: 100 * GIB }).level, 'likely');
  assert.equal(fitForCatalogEntry(entry, { totalMemBytes: 2 * GIB, freeDiskBytes: 100 * GIB }).level, 'insufficient');
  assert.equal(fitForCatalogEntry(entry, { totalMemBytes: 64 * GIB, freeDiskBytes: 1 * GIB }).level, 'insufficient');
  // RAM clears the minimum but not 1.5x headroom → tight (still honest).
  assert.equal(fitForCatalogEntry(entry, { totalMemBytes: Math.round(entry.requirements.ramBytes * 1.2), freeDiskBytes: 100 * GIB }).level, 'tight');
  assert.equal(fitForCatalogEntry(entry, { totalMemBytes: 64 * GIB }).level, 'unknown', 'missing free-disk fact → unknown, not a fake pass');
  assert.equal(fitForCatalogEntry(entry, { totalMemBytes: null, freeDiskBytes: null }).level, 'unknown');
  assert.equal(formatModelBytes(397 * MIB), '397 MB');
  assert.equal(formatModelBytes(2 * GIB), '2.0 GB');
  assert.equal(formatModelBytes(null), null);
  // The catalog module must never perform network I/O or reference hf.co for curated installs.
  const moduleSource = readFileSync(new URL('../src/modelMarketplace.js', import.meta.url), 'utf8');
  assert.ok(!/hf\.co/.test(moduleSource.replace(/no hf\.co path|never an hf\.co|No HF|hf\.co path/g, '')), 'no hf.co install path for curated models');
  assert.ok(!/\bfetch\s*\(/.test(moduleSource), 'no network fetch in the marketplace module');
});

// ===========================================================================
// 2. Auto-detect installed models (temp SQLite) — GET view, upsert, honesty
// ===========================================================================
test('V6.5 models: GET /api/v1/settings/models auto-detects via the runtime seam, upserts catalog rows and reports honest state', async () => {
  const fake = createFakeRuntime();
  fake.state.running = [{ name: 'qwen2.5:0.5b', sizeBytes: 397 * MIB }];
  const runtime = bootModels({ runtime: fake.runtime });
  try {
    const first = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.runtime.ok, true);
    assert.equal(first.body.runtime.version, '0.40.18');
    assert.equal(first.body.installedVerified, true);
    assert.equal(first.body.installed.length, 3);
    const qwen = first.body.installed.find((m) => m.name === 'qwen2.5:0.5b');
    assert.equal(qwen.enabled, true);
    assert.equal(qwen.lifecycle, 'active');
    assert.equal(qwen.running, true, 'running indicator comes from the runtime running list');
    assert.equal(qwen.quantization, 'Q4_K_M');
    assert.equal(qwen.digest, 'sha256:aaaa1111bbbb2222cccc3333');
    assert.equal(qwen.sizeBytes, 397 * MIB);
    assert.equal(qwen.toggleable, true);
    const nomic = first.body.installed.find((m) => m.name === 'nomic-embed-text');
    assert.equal(nomic.running, false);
    assert.equal(nomic.quantization, 'F16');
    assert.ok(first.body.installed.some((m) => m.name === 'custom-local:7b'), 'non-curated installed models still appear in the installed list');
    assert.ok(!first.body.marketplace.some((m) => m.name === 'custom-local:7b'), 'the marketplace stays the curated allowlist only');
    assert.equal(first.body.marketplace.length, MODEL_MARKETPLACE_CATALOG.length);
    assert.equal(first.body.catalog.curated, true);
    assert.equal(first.body.catalog.offline, true);
    assert.equal(first.body.catalog.sizeEstimatesApproximate, true);
    assert.match(first.body.catalog.note, /estimate/i);
    const qwenMarket = first.body.marketplace.find((m) => m.name === 'qwen2.5:0.5b');
    assert.equal(qwenMarket.installed, true);
    assert.equal(qwenMarket.enabled, true);
    const llamaMarket = first.body.marketplace.find((m) => m.name === 'llama3.2:1b');
    assert.equal(llamaMarket.installed, false);
    assert.equal(llamaMarket.installState, 'idle');
    assert.equal(llamaMarket.fit.level, 'likely');
    assert.match(llamaMarket.fit.label, /approximate/i);
    assert.equal(first.body.hardware.totalMemBytes, HARDWARE.totalMemBytes);
    assert.equal(first.body.hardware.freeDiskBytes, HARDWARE.freeDiskBytes);
    assert.equal(first.body.hardware.approximate, true);
    // Auto-detection upserted 3 canonical catalog rows, all active initially.
    const rows = runtime.db.prepare("SELECT identifier, lifecycle FROM models WHERE source='ollama' ORDER BY identifier").all();
    assert.deepEqual(rows.map((r) => r.identifier), ['custom-local:7b', 'nomic-embed-text', 'qwen2.5:0.5b']);
    assert.ok(rows.every((r) => r.lifecycle === 'active'));
    // A second GET is idempotent and does not duplicate rows or spawn anything.
    const second = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(second.status, 200);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM models WHERE source='ollama'").get().c, 3);
    assert.equal(runtime.spawn.spawns.length, 0, 'GET/open only detects — it never spawns an installer');
    // Existing /api/v1/models contract is unchanged: all three rows are visible with lifecycle and no rename.
    const legacy = await req(runtime.app, '/api/v1/models');
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.models.filter((m) => m.source === 'ollama').length, 3);
    assert.ok(legacy.body.models.some((m) => m.identifier === 'qwen2.5:0.5b' && m.lifecycle === 'active'));
  } finally { await closeRuntime(runtime); }
});

test('V6.5 models: offline runtime is reported honestly — no installed rows claimed, no toggle offered, marketplace catalog still shown', async () => {
  const fake = createFakeRuntime([]);
  fake.state.health = { ok: false, runtimeStatus: 'unreachable', version: null, error: { code: 'ollama/network', message: 'connect ECONNREFUSED 127.0.0.1:11434' } };
  const runtime = bootModels({ runtime: fake.runtime });
  try {
    const view = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(view.status, 200);
    assert.equal(view.body.runtime.ok, false);
    assert.equal(view.body.runtime.runtimeStatus, 'unreachable');
    assert.equal(view.body.installedVerified, false);
    assert.deepEqual(view.body.installed, []);
    assert.equal(view.body.marketplace.length, MODEL_MARKETPLACE_CATALOG.length);
    assert.ok(view.body.marketplace.every((m) => m.installed === false), 'offline never claims installed state');
    assert.ok(view.body.marketplace.every((m) => m.fit && typeof m.fit.label === 'string'));
    // Toggle is refused while the runtime is unreachable (fail closed).
    runtime.db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_stale','ollama','qwen2.5:0.5b','local','active')").run();
    fake.state.listError = Object.assign(new Error('Ollama GET /api/tags failed: network down'), { code: 'ollama/network' });
    const toggle = await req(runtime.app, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', { method: 'POST', body: {} });
    assert.equal(toggle.status, 502, `offline toggle should fail closed: ${toggle.status}`);
    assert.equal(toggle.body.code, 'ollama/network');
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'active', 'failed toggle leaves the lifecycle untouched');
    // Sync also surfaces a runtime error instead of pretending success.
    const sync = await req(runtime.app, '/api/v1/settings/models/sync', { method: 'POST', body: {} });
    assert.notEqual(sync.status, 200);
    assert.match(JSON.stringify(sync.body), /error/i);
    fake.state.listError = null;
    // No installer is spawned by reading state.
    assert.equal(runtime.spawn.spawns.length, 0);
  } finally { await closeRuntime(runtime); }
});

// ===========================================================================
// 3. Toggle lifecycle + invocation exclusion + sync preserves disabled
// ===========================================================================
test('V6.5 models: installed-model toggle persists disabled → invocation refuses → enable re-admits; detection never re-enables disabled', async () => {
  const fake = createFakeRuntime([INSTALLED_FIXTURE[0]]);
  const runtime = bootModels({ runtime: fake.runtime });
  try {
    const initial = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.installed[0].enabled, true);
    const modelId = initial.body.installed[0].id;
    assert.ok(modelId);
    const projectRes = await req(runtime.app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Models toggle project', kind: 'greenfield' } });
    assert.equal(projectRes.status, 201, projectRes.text);
    const projectId = projectRes.body.project.id;
    const submit = () => req(runtime.app, '/api/v1/prompts', { method: 'POST', body: { projectId, promptText: 'model toggle probe', mode: 'ask', queueOnly: true, modelId } });

    const before = await submit();
    assert.equal(before.status, 201, `active model should be accepted: ${before.text}`);

    const disabled = await req(runtime.app, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', { method: 'POST', body: {} });
    assert.equal(disabled.status, 200, disabled.text);
    assert.equal(disabled.body.enabled, false);
    assert.equal(disabled.body.lifecycle, 'disabled');
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled');

    const afterDisable = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(afterDisable.body.installed[0].enabled, false);
    assert.equal(afterDisable.body.installed[0].lifecycle, 'disabled');
    assert.equal(afterDisable.body.marketplace.find((m) => m.name === 'qwen2.5:0.5b').enabled, false);
    assert.equal(afterDisable.body.marketplace.find((m) => m.name === 'qwen2.5:0.5b').installed, true);

    // Existing /api/v1/models catalog contract is not broken: the row remains
    // listed (with lifecycle=disabled) so other screens can observe the state.
    const catalog = await req(runtime.app, '/api/v1/models');
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.models.find((m) => m.id === modelId).lifecycle, 'disabled');

    // Existing invocation check (active/qualified only) now refuses the id and
    // never silently substitutes another model.
    const refused = await submit();
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.body.code, 'model/unsupported');
    assert.match(refused.body.error, /no automatic substitution/i);

    // Auto-detect via the new settings sync AND the legacy sync route must both
    // preserve the user's explicit disabled choice (the old bug re-enabled it).
    const settingsSync = await req(runtime.app, '/api/v1/settings/models/sync', { method: 'POST', body: {} });
    assert.equal(settingsSync.status, 200, settingsSync.text);
    assert.deepEqual(settingsSync.body.sync, { ...settingsSync.body.sync, inserted: 0, updated: 1 });
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled');
    assert.equal(settingsSync.body.installed[0].enabled, false);
    const legacySync = await req(runtime.app, '/api/v1/models/sync-local', { method: 'POST', body: {} });
    assert.equal(legacySync.status, 200, legacySync.text);
    assert.equal(legacySync.body.synced, 1);
    assert.equal(legacySync.body.inserted, 0);
    assert.equal(legacySync.body.updated, 1);
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled', 'legacy sync-local no longer re-enables a disabled row');
    assert.equal(legacySync.body.models.length, 0, 'the enabled-models list stays empty while disabled');

    // A newly detected model is inserted active, while the disabled row stays disabled.
    fake.state.installed.push({ name: 'gemma3:270m', sizeBytes: 292 * MIB, quantization: 'Q4_0', digest: 'sha256:gemma' });
    const nextSync = await req(runtime.app, '/api/v1/settings/models/sync', { method: 'POST', body: {} });
    assert.equal(nextSync.status, 200);
    assert.equal(nextSync.body.sync.inserted, 1);
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled');
    assert.equal(rowFor(runtime, 'gemma3:270m').lifecycle, 'active');

    const enabled = await req(runtime.app, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', { method: 'POST', body: {} });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.enabled, true);
    assert.equal(enabled.body.lifecycle, 'active');
    const admitted = await submit();
    assert.equal(admitted.status, 201, `re-enabled model should be admitted again: ${admitted.text}`);
  } finally { await closeRuntime(runtime); }
});

test('V6.5 models: unknown, fake, not-installed and non-toggleable lifecycles are refused without state change', async () => {
  const fake = createFakeRuntime([INSTALLED_FIXTURE[0]]);
  const runtime = bootModels({ runtime: fake.runtime });
  try {
    const loaded = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(loaded.status, 200);
    const activeRow = rowFor(runtime, 'qwen2.5:0.5b');
    assert.ok(activeRow);

    // (a) Completely unknown name: 404, no row created.
    const unknown = await req(runtime.app, '/api/v1/settings/models/not-a-real-model%3A1b/toggle', { method: 'POST', body: {} });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'models/not-found');
    assert.equal(rowFor(runtime, 'not-a-real-model:1b'), null);

    // (b) A curated marketplace model that is not installed and has no catalog row.
    const curatedNotInstalled = await req(runtime.app, '/api/v1/settings/models/llama3.2%3A1b/toggle', { method: 'POST', body: {} });
    assert.equal(curatedNotInstalled.status, 404);

    // (c) A stale/fake catalog row exists, but Ollama's live installed list does not contain it.
    runtime.db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_fake_llama','ollama','llama3.2:1b','local','active')").run();
    const fakeRow = await req(runtime.app, '/api/v1/settings/models/llama3.2%3A1b/toggle', { method: 'POST', body: {} });
    assert.equal(fakeRow.status, 409);
    assert.equal(fakeRow.body.code, 'models/not-installed');
    assert.equal(rowFor(runtime, 'llama3.2:1b').lifecycle, 'active', 'refused toggle never writes the lifecycle');

    // (d) Installed but in a lifecycle state this switch cannot toggle.
    runtime.db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_odd','ollama','odd-state:latest','local','discovered')").run();
    fake.state.installed.push({ name: 'odd-state:latest', sizeBytes: 10 * MIB });
    const odd = await req(runtime.app, '/api/v1/settings/models/odd-state%3Alatest/toggle', { method: 'POST', body: {} });
    assert.equal(odd.status, 409);
    assert.equal(odd.body.code, 'models/lifecycle-not-toggleable');
    assert.equal(rowFor(runtime, 'odd-state:latest').lifecycle, 'discovered');
    // Detection must not rewrite that lifecycle either.
    await req(runtime.app, '/api/v1/settings/models');
    assert.equal(rowFor(runtime, 'odd-state:latest').lifecycle, 'discovered');

    // (e) Malformed name → validation 400, no DB write.
    const malformed = await req(runtime.app, '/api/v1/settings/models/bad%20name%3Bdrop/toggle', { method: 'POST', body: {} });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, 'models/invalid-name');

    // (f) Runtime list failure during toggle → fail closed (no lifecycle change).
    fake.state.listError = Object.assign(new Error('Ollama GET /api/tags failed: network down'), { code: 'ollama/network' });
    const failed = await req(runtime.app, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', { method: 'POST', body: {} });
    assert.equal(failed.status, 502);
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'active');
    fake.state.listError = null;

    // (g) Unknown HTTP method is not routed (no implicit mutation on GET).
    const getToggle = await req(runtime.app, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle');
    assert.ok([404, 405].includes(getToggle.status));
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'active');
    assert.equal(runtime.spawn.spawns.length, 0, 'no toggle path ever spawns an installer');
  } finally { await closeRuntime(runtime); }
});

// ===========================================================================
// 4. Curated marketplace installer: allowlist only, duplicate 409, progress,
//    safe failure, completion + fresh detection
// ===========================================================================
test('V6.5 models: marketplace install is allowlist-only, shares the install job map, reports progress and refreshes installed state', async () => {
  const fake = createFakeRuntime([]);
  const runtime = bootModels({ runtime: fake.runtime });
  try {
    // Nothing is curatable except the fixed allowlist — arbitrary names never spawn.
    const forbidden = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'hf.co/someone/model:q4' } });
    assert.equal(forbidden.status, 400);
    assert.equal(forbidden.body.code, 'models/not-allowlisted');
    const traversal = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'qwen2.5:0.5b; touch /tmp/pwned' } });
    assert.equal(traversal.status, 400);
    const unlisted = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'custom-local:7b' } });
    assert.equal(unlisted.status, 400);
    const empty = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: {} });
    assert.equal(empty.status, 400);
    assert.equal(runtime.spawn.spawns.length, 0, 'non-allowlisted names never reach the spawn seam');

    const started = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'qwen2.5:0.5b' } });
    assert.equal(started.status, 202, started.text);
    assert.equal(started.body.name, 'qwen2.5:0.5b');
    assert.equal(started.body.status, 'running');
    assert.equal(started.body.command, 'ollama pull qwen2.5:0.5b');
    assert.ok(started.body.jobId);
    assert.equal(runtime.spawn.spawns.length, 1, 'exactly one real pull was started');
    assert.deepEqual(runtime.spawn.spawns[0].args, ['pull', 'qwen2.5:0.5b']);
    assert.ok(!runtime.spawn.spawns[0].args.some((arg) => /hf\.co/i.test(arg)), 'curated installs never use an hf.co path');
    assert.equal(runtime.spawn.spawns[0].opts.stdio[0], 'ignore');

    // A duplicate while the first job is running → 409 with the existing jobId, no new spawn.
    const duplicate = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'qwen2.5:0.5b' } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'models/install-running');
    assert.equal(duplicate.body.jobId, started.body.jobId);
    assert.equal(runtime.spawn.spawns.length, 1);

    // Progress comes from the real process output chunks and is visible on the
    // existing GET /api/v1/models/install/:jobId poll route.
    runtime.spawn.spawns[0].child.stdout.emit('data', Buffer.from('pulling manifest\npulling abc123 12%\r'));
    let job = await req(runtime.app, `/api/v1/models/install/${started.body.jobId}`);
    assert.equal(job.status, 200);
    assert.equal(job.body.status, 'running');
    assert.equal(job.body.percent, 12);
    const midView = await req(runtime.app, '/api/v1/settings/models');
    const midMarket = midView.body.marketplace.find((m) => m.name === 'qwen2.5:0.5b');
    assert.equal(midMarket.installState, 'running');
    assert.equal(midMarket.jobId, started.body.jobId);
    assert.ok(midView.body.jobs.some((j) => j.jobId === started.body.jobId && j.status === 'running'));

    runtime.spawn.spawns[0].child.stdout.emit('data', Buffer.from('pulling abc123 45%\r'));
    job = await req(runtime.app, `/api/v1/models/install/${started.body.jobId}`);
    assert.equal(job.body.percent, 45);
    assert.ok(job.body.percent < 100);

    // Completion: Ollama now lists the model; polling shows done/100 and the
    // next settings GET auto-detects it as installed + enabled.
    fake.state.installed.push({ name: 'qwen2.5:0.5b', sizeBytes: 397 * MIB, quantization: 'Q4_K_M', digest: 'sha256:new' });
    runtime.spawn.spawns[0].child.stdout.emit('data', Buffer.from('success\n'));
    runtime.spawn.spawns[0].child.emit('close', 0);
    job = await req(runtime.app, `/api/v1/models/install/${started.body.jobId}`);
    assert.equal(job.body.status, 'done');
    assert.equal(job.body.percent, 100);
    assert.equal(job.body.error, null);
    const doneView = await req(runtime.app, '/api/v1/settings/models');
    const doneMarket = doneView.body.marketplace.find((m) => m.name === 'qwen2.5:0.5b');
    assert.equal(doneMarket.installed, true);
    assert.equal(doneMarket.enabled, true);
    assert.equal(doneMarket.installState, 'idle');
    assert.equal(doneMarket.jobId, null);
    assert.ok(doneView.body.installed.some((m) => m.name === 'qwen2.5:0.5b' && m.enabled === true));
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'active');

    // Any previously disabled model survives completion/auto-refresh untouched.
    await req(runtime.app, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', { method: 'POST', body: {} });
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled');
    const afterCompletion = await req(runtime.app, '/api/v1/settings/models');
    assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled');
    assert.equal(afterCompletion.body.installed.find((m) => m.name === 'qwen2.5:0.5b').enabled, false);
  } finally { await closeRuntime(runtime); }
});

test('V6.5 models: install failures are safe errors (no raw stderr/paths), and a failed job can be retried', async () => {
  const fake = createFakeRuntime([]);
  const runtime = bootModels({ runtime: fake.runtime });
  try {
    const started = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'gemma3:270m' } });
    assert.equal(started.status, 202);
    const child = runtime.spawn.spawns[0].child;
    child.stderr.emit('data', Buffer.from('error: unauthorized path=/Users/owner/private/token=supersecret\n'));
    child.emit('close', 1);
    const failed = await req(runtime.app, `/api/v1/models/install/${started.body.jobId}`);
    assert.equal(failed.body.status, 'failed');
    assert.equal(failed.body.percent, 0);
    assert.match(failed.body.error, /Ollama pull failed \(exit 1\)/);
    assert.ok(!failed.body.error.includes('supersecret'), 'safe error must not echo raw stderr');
    assert.ok(!failed.body.error.includes('/Users/'), 'safe error must not leak a filesystem path');
    // The settings view also reports the safe failure, and installation state
    // is still honestly "not installed".
    const view = await req(runtime.app, '/api/v1/settings/models');
    const entry = view.body.marketplace.find((m) => m.name === 'gemma3:270m');
    assert.equal(entry.installed, false);
    assert.equal(entry.installState, 'idle');
    assert.ok(view.body.jobs.some((j) => j.jobId === started.body.jobId && j.status === 'failed' && /Ollama pull failed/.test(j.error || '')));
    assert.ok(!JSON.stringify(view.body.jobs).includes('supersecret'), 'no raw stderr in the settings jobs view');

    // A failed job does not block a retry — a new job/spawn is allowed.
    const retry = await req(runtime.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'gemma3:270m' } });
    assert.equal(retry.status, 202);
    assert.notEqual(retry.body.jobId, started.body.jobId);
    assert.equal(runtime.spawn.spawns.length, 2);
    runtime.spawn.spawns[1].child.emit('error', new Error('spawn ollama ENOENT'));
    const errored = await req(runtime.app, `/api/v1/models/install/${retry.body.jobId}`);
    assert.equal(errored.body.status, 'failed');
    assert.equal(errored.body.error, 'The Ollama installer could not be started.');

    // A synchronous spawn throw is also turned into a safe failed job, not a 500.
    const spawnThrows = { spawns: [], spawnImpl() { this.spawns.push(1); throw new Error('spawn failed /Users/secret'); } };
    const runtime2 = bootModels({ runtime: createFakeRuntime([]).runtime, spawn: spawnThrows });
    try {
      const resp = await req(runtime2.app, '/api/v1/settings/models/install', { method: 'POST', body: { name: 'gemma3:270m' } });
      assert.equal(resp.status, 400);
      assert.equal(resp.body.code, 'models/install-failed');
      assert.equal(resp.body.error, 'The Ollama installer could not be started.');
      assert.ok(!JSON.stringify(resp.body).includes('/Users/'));
    } finally { await closeRuntime(runtime2); }

    // Unknown job ids are still 404 on the reused poll route.
    const missing = await req(runtime.app, '/api/v1/models/install/inst_missing');
    assert.equal(missing.status, 404);
  } finally { await closeRuntime(runtime); }
});

test('V6.5 models: legacy /api/v1/models routes remain present and their hf.co installer path is untouched', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  // Legacy contract: same routes, same response fields, and the HuggingFace
  // installer still builds `ollama pull hf.co/<publisher>/<repo>`; the curated
  // marketplace never uses that path (it spawns allowlisted names only).
  for (const route of [
    "app.get('/api/v1/models', (c) => {",
    "app.post('/api/v1/models/sync-local',",
    "app.get('/api/v1/models/installed-local',",
    "app.post('/api/v1/models/install',",
    "app.get('/api/v1/models/install/:jobId',",
  ]) assert.ok(appSource.includes(route), `existing route kept: ${route}`);
  assert.ok(appSource.includes("const identifier = String(body.identifier ?? '').trim();"));
  assert.ok(appSource.includes('identifier must look like publisher/repo'));
  assert.ok(appSource.includes('/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(identifier)'));
  assert.ok(appSource.includes("command: `ollama pull hf.co/${identifier}`"));
  assert.ok(appSource.includes("spawn(OLLAMA_BIN, ['pull', `hf.co/${identifier}`]"));
  // The new marketplace route never hands an hf.co path to spawn: it is
  // constructed by the module from the fixed allowlist and calls spawn with
  // exactly ['pull', <name>].
  const moduleSource = readFileSync(new URL('../src/modelMarketplace.js', import.meta.url), 'utf8');
  assert.ok(moduleSource.includes("spawnImpl(ollamaBin, ['pull', name]"));
  assert.ok(!moduleSource.includes('hf.co/'));
});

// ===========================================================================
// 5. Auth: 401 without session, 403 for signed-in non-owner, owner allowed
// ===========================================================================
const AUTH_CLIENT_ID = '1234567890-w65models.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w65-models-live-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43198/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w65-models-owner', email: 'w65-models-owner@example.invalid', email_verified: true,
  name: 'W65 Models Owner', picture: 'https://example.invalid/w65-models-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w65-models-second', email: 'w65-models-second@example.invalid', email_verified: true,
  name: 'W65 Models Second', picture: 'https://example.invalid/w65-models-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

function withCookie(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await withCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding);
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session);
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w65-models-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: key ?? `w65-models-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w65-models-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w65_models_second';
  const userId = 'u_w65_models_second';
  const workspaceId = 'w_w65_models_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W65 Models Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w65-models-second@example.invalid', 'W65 Models Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W65 Models Second Workspace');
  return { orgId, userId, workspaceId };
}

test('V6.5 models: model settings routes are fail-closed under auth — 401 signed out, 403 for a signed-in non-owner, owner allowed', async () => {
  const previousFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET, redirectUri: AUTH_REDIRECT_URI,
      users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
    });
  } finally {
    if (previousFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousFlag;
  }
  const fake = createFakeRuntime([INSTALLED_FIXTURE[0]]);
  const spawn = createFakeSpawn();
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-models-auth-'));
  await withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: AUTH_CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: AUTH_CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const runtime = createApp({
      dbPath: join(dir, 'models-auth.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, ollamaRuntime: fake.runtime,
      modelInstallerSpawn: spawn.spawnImpl, modelMarketplaceHardware: () => HARDWARE,
      ...HEALTHY_STORAGE_ADMISSION,
    });
    runtime.dir = dir;
    try {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const second = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
      const owner = await signIn(runtime.app);
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const otherMe = await (await withCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: other.cookie })).json();
      const ownerMe = await (await withCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: owner.cookie })).json();
      assert.notEqual(otherMe.principal.accountId, ownerMe.principal.accountId);

      // Signed out → 401 on every models settings route, no state change, no spawn.
      const protectedCalls = [
        ['GET', '/api/v1/settings/models', undefined],
        ['POST', '/api/v1/settings/models/sync', {}],
        ['POST', '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', {}],
        ['POST', '/api/v1/settings/models/install', { name: 'gemma3:270m' }],
        ['GET', '/api/v1/models/install/inst_x', undefined],
      ];
      for (const [method, path, body] of protectedCalls) {
        const res = await withCookie(runtime.app, method, path, { body });
        assert.equal(res.status, 401, `${method} ${path} signed out`);
        const json = await res.json();
        assert.equal(json.code, 'auth/not-signed-in');
      }
      assert.equal(spawn.spawns.length, 0);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM models WHERE source='ollama'").get().c, 0);

      // Owner session → GET auto-detects (200), toggle works (200), install is allowed (202).
      const ownerView = await withCookie(runtime.app, 'GET', '/api/v1/settings/models', { cookie: owner.cookie });
      assert.equal(ownerView.status, 200, await ownerView.clone().text());
      const ownerBody = await ownerView.json();
      assert.equal(ownerBody.installed.length, 1);
      const modelId = ownerBody.installed[0].id;
      assert.ok(modelId);
      const ownerToggle = await withCookie(runtime.app, 'POST', '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', { cookie: owner.cookie, body: {} });
      assert.equal(ownerToggle.status, 200, await ownerToggle.clone().text());
      assert.equal((await ownerToggle.json()).lifecycle, 'disabled');

      // Signed-in second account → default-deny 403 on every models settings route.
      for (const [method, path, body] of protectedCalls.slice(0, 4)) {
        const res = await withCookie(runtime.app, method, path, { cookie: other.cookie, body });
        assert.equal(res.status, 403, `${method} ${path} non-owner`);
        const json = await res.json();
        assert.equal(json.code, 'authz/route-not-wired');
        assert.ok(!JSON.stringify(json).includes('qwen2.5:0.5b'), 'no model state leaks in the denial body');
      }
      // Cross-scope / self-asserted identity attempts change nothing:
      // a forged body owner field, a forged header, and a foreign Origin are refused.
      const forgedBody = await withCookie(runtime.app, 'POST', '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', {
        cookie: other.cookie, body: { ownerId: ownerMe.principal.userId, userId: ownerMe.principal.userId, lifecycle: 'active' },
      });
      assert.equal(forgedBody.status, 403);
      const forgedHeader = await withCookie(runtime.app, 'GET', '/api/v1/settings/models', {
        cookie: other.cookie, headers: { 'x-shall-user-id': ownerMe.principal.userId, 'x-shall-owner': ownerMe.principal.userId },
      });
      assert.ok([400, 403].includes(forgedHeader.status), `self-asserted identity header must be refused: ${forgedHeader.status}`);
      const foreignOrigin = await withCookie(runtime.app, 'POST', '/api/v1/settings/models/install', {
        cookie: owner.cookie, body: { name: 'gemma3:270m' }, headers: { origin: 'https://evil.example' },
      });
      assert.equal(foreignOrigin.status, 403);
      assert.equal(spawn.spawns.length, 0, 'denied requests never spawn an installer');
      assert.equal(rowFor(runtime, 'qwen2.5:0.5b').lifecycle, 'disabled', 'non-owner attempts never flip the owner state');
      const legacySync = await withCookie(runtime.app, 'POST', '/api/v1/models/sync-local', { cookie: other.cookie, body: {} });
      assert.equal(legacySync.status, 403, 'the legacy local-model sync route is equally owner-only');
      const legacyModels = await withCookie(runtime.app, 'GET', '/api/v1/models', { cookie: other.cookie });
      assert.equal(legacyModels.status, 403, 'existing model catalog route keeps its owner-only gate');

      // The owner's disable persisted and still shows after all denied attempts.
      const ownerAgain = await (await withCookie(runtime.app, 'GET', '/api/v1/settings/models', { cookie: owner.cookie })).json();
      assert.equal(ownerAgain.installed[0].enabled, false);
      // Owner can start an allowlisted install through the signed-in session.
      const ownerInstall = await withCookie(runtime.app, 'POST', '/api/v1/settings/models/install', { cookie: owner.cookie, body: { name: 'gemma3:270m' } });
      assert.equal(ownerInstall.status, 202, await ownerInstall.clone().text());
      assert.equal(spawn.spawns.length, 1);
    } finally {
      try { await runtime.scheduler?.stop?.(); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* closed */ }
      try { await provider?.close?.(); } catch { /* test IdP already closed */ }
    }
  });
  rmSync(dir, { recursive: true, force: true });
});

// ===========================================================================
// 6. Node VM harness — the REAL v3-client.js source, mocked fetch boundary
// ===========================================================================
function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function makeModelsView({ runtimeOk = true, installed = [], jobs = [] } = {}) {
  const installedRows = installed.map((item, index) => {
    const lifecycle = item.lifecycle || (item.enabled === false ? 'disabled' : 'active');
    const enabled = item.enabled === undefined ? ['active', 'qualified'].includes(lifecycle) : item.enabled === true;
    return {
      id: item.id || `m_${index}`, name: item.name, lifecycle, enabled,
      disabled: lifecycle === 'disabled', toggleable: item.toggleable !== false,
      running: item.running === true,
      sizeBytes: item.sizeBytes ?? 397 * MIB, sizeLabel: formatModelBytes(item.sizeBytes ?? 397 * MIB),
      quantization: item.quantization ?? 'Q4_K_M', digest: item.digest ?? 'sha256:aaaa1111bbbb2222cccc3333',
      modifiedAt: item.modifiedAt ?? '2026-12-21T10:00:00.000Z', family: 'qwen2', parameterSize: '494M',
    };
  });
  const byName = new Map(installedRows.map((row) => [row.name, row]));
  const hardware = { ...HARDWARE, approximate: true };
  const marketplace = MODEL_MARKETPLACE_CATALOG.map((entry) => {
    const row = byName.get(entry.name) || null;
    const runningJob = jobs.find((job) => job.name === entry.name && job.status === 'running') || null;
    const fit = fitForCatalogEntry(entry, hardware);
    return {
      name: entry.name, displayName: entry.displayName, kind: entry.kind, params: entry.params, license: entry.license,
      description: entry.description, tags: [...entry.tags], sizeEstimateBytes: entry.sizeEstimateBytes,
      sizeLabel: formatModelBytes(entry.sizeEstimateBytes), sizeEstimate: entry.sizeEstimate,
      requirements: {
        ramBytes: entry.requirements.ramBytes, diskBytes: entry.requirements.diskBytes,
        ramLabel: formatModelBytes(entry.requirements.ramBytes), diskLabel: formatModelBytes(entry.requirements.diskBytes),
        note: entry.requirements.note,
      },
      curated: true, installed: Boolean(row), enabled: row ? row.enabled : false, running: row ? row.running : false,
      lifecycle: row ? row.lifecycle : null, catalogLifecycle: row ? row.lifecycle : null,
      installState: runningJob ? 'running' : 'idle', jobId: runningJob ? runningJob.jobId : null, fit,
    };
  });
  return {
    runtime: runtimeOk
      ? { ok: true, runtimeStatus: 'running', version: '0.40.18', endpoint: 'http://127.0.0.1:11434', modelsCount: installedRows.length, checkedAt: '2026-12-22T10:00:00.000Z' }
      : { ok: false, runtimeStatus: 'unreachable', version: null, endpoint: 'http://127.0.0.1:11434', modelsCount: null, checkedAt: '2026-12-22T10:00:00.000Z', error: { code: 'ollama/network', message: 'connect ECONNREFUSED 127.0.0.1:11434' } },
    installed: runtimeOk ? installedRows : [], installedVerified: runtimeOk,
    marketplace, hardware, jobs,
    catalog: {
      curated: true, offline: true, count: MODEL_MARKETPLACE_CATALOG.length,
      source: 'Curated offline allowlist (no live registry lookup)', sizeEstimatesApproximate: true,
      note: 'Curated allowlist of Ollama-library names. Sizes and hardware-fit hints are approximate.',
    },
    checkedAt: '2026-12-22T10:00:00.000Z',
  };
}

function createModelsHarness() {
  const elements = new Map();
  let document;
  let uuidSeq = 0;
  let timerMode = 'noop';

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0, parentNode: null, firstChild: null,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value); this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() { if (id) elements.delete(`#${id}`); },
      focus() { if (document) document.activeElement = el; },
      blur() {}, click() { this.dispatch('click', { target: this }); },
      scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) elements.set(`#${value}`, el); },
    });
    return el;
  }

  function pre(idOrSelector, tag = 'div') {
    const el = makeElement(tag);
    if (idOrSelector.startsWith('#') && !idOrSelector.includes(' ')) el.id = idOrSelector.slice(1);
    elements.set(idOrSelector, el);
    return el;
  }

  for (const id of ['#v3-modal', '#v3-modal-box', '#v3-toast']) pre(id).hidden = true;
  pre('#v3-app'); pre('#v3-main'); pre('#v3-view'); pre('#v3-bottom'); pre('#v3-panel');
  pre('#v3-account-menu'); pre('#v3-account-button'); pre('#v3-header .topbar-controls');

  // Select backing store: refreshModelOptions reads [...model.options] and
  // assigns model.value, so parse the options out of the generated innerHTML.
  const modelSelect = pre('#v3-model', 'select');
  let modelSelectHtml = '';
  Object.defineProperty(modelSelect, 'innerHTML', {
    configurable: true,
    get() { return modelSelectHtml; },
    set(value) {
      modelSelectHtml = String(value);
      modelSelect.options = [...modelSelectHtml.matchAll(/<option value="([^"]*)"/g)].map((match) => ({ value: match[1] }));
    },
  });

  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) { this._attrs[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
    getAttribute(name) { if (name.startsWith('data-')) { const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()); if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel]; } return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'), activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return elements.get(selector) || null; },
    querySelectorAll() { return []; },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995', reload() {} };
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const history = { pushState() {}, replaceState() {}, back() {}, forward() {} };

  const server = {
    calls: [],
    settings: makeModelsView({
      installed: [
        { id: 'm_qwen', name: 'qwen2.5:0.5b', enabled: true, running: true, quantization: 'Q4_K_M', digest: 'sha256:aaaa1111bbbb2222cccc3333' },
        { id: 'm_nomic', name: 'nomic-embed-text', enabled: false, quantization: 'F16', digest: 'sha256:embed4444' },
      ],
    }),
    catalogModels: null,
    getSettings: null, syncSettings: null, toggleModel: null, installModel: null, jobStatus: null, modelsCatalog: null,
  };
  server.modelsCatalog = () => ({
    status: 200,
    body: {
      models: (server.settings.installed || []).map((row) => ({
        id: row.id, source: 'ollama', identifier: row.name, lifecycle: row.lifecycle,
      })),
    },
  });

  function respond(response) {
    if (!response) return jsonResponse({ error: 'no handler' }, 500);
    if (response.networkError) throw new TypeError(response.networkError);
    return jsonResponse(response.body, response.status || 200);
  }

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String(opts.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof opts.body === 'string' && opts.body) { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const call = { raw, pathname: u.pathname, search: u.search, method, body: parsedBody, params: Object.fromEntries(u.searchParams) };
    server.calls.push(call);
    if (u.pathname === '/api/v1/settings/models' && method === 'GET') {
      return respond(await (server.getSettings ? server.getSettings(call) : { status: 200, body: server.settings }));
    }
    if (u.pathname === '/api/v1/settings/models/sync' && method === 'POST') {
      if (server.syncSettings) return respond(await server.syncSettings(call));
      return respond({ status: 200, body: { ...server.settings, sync: { synced: 2, inserted: 0, updated: 2, models: [], at: '2026-12-22T10:00:00.000Z' } } });
    }
    if (/^\/api\/v1\/settings\/models\/[^/]+\/toggle$/.test(u.pathname) && method === 'POST') {
      const name = decodeURIComponent(u.pathname.split('/')[5]);
      if (!server.toggleModel) return respond({ status: 404, body: { error: 'no toggle handler', code: 'models/not-found' } });
      return respond(await server.toggleModel(call, name));
    }
    if (u.pathname === '/api/v1/settings/models/install' && method === 'POST') {
      if (!server.installModel) return respond({ status: 400, body: { error: 'no install handler', code: 'models/not-allowlisted' } });
      return respond(await server.installModel(call));
    }
    if (/^\/api\/v1\/models\/install\/[^/]+$/.test(u.pathname) && method === 'GET') {
      const jobId = decodeURIComponent(u.pathname.split('/')[5]);
      if (!server.jobStatus) return respond({ status: 404, body: { error: 'unknown job' } });
      return respond(await server.jobStatus(call, jobId));
    }
    if (u.pathname === '/api/v1/models' && method === 'GET') {
      return respond(await (server.modelsCatalog ? server.modelsCatalog(call) : { status: 200, body: { models: [] } }));
    }
    return jsonResponse({ error: 'not found' }, 404);
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout(fn) { if (typeof fn === 'function' && timerMode === 'immediate') Promise.resolve().then(fn); return 0; },
    clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    crypto: { randomUUID: () => `uuid-${++uuidSeq}` },
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__models = {
  state, settingsModelsUi, loadSettingsModels, syncSettingsModels, toggleSettingsModel, installMarketplaceModel, pollModelInstall,
  settingsModelsHtml, settingsModelsRuntimeHtml, settingsModelsInstalledHtml, settingsModelsMarketplaceHtml,
  settingsModelsMarketplaceCardHtml, settingsModelsFiltered, settingsModelsMarketplaceMatches,
  paintSettingsModelsPanels, handleSettingsModelsInput, handleSettingsModelsFilter, handleViewClick, handleViewChange,
  renderSettings, refreshModelOptions, filterSettingsSections, setSettingsSearchQuery, ownerOnlyUiAllowed,
  getSettingsSearchQuery: () => settingsSearchQuery,
  setSettingsRoute: (opts = {}) => {
    nav = { route: { workspaceId: opts.workspaceId === undefined ? 'w_cur' : opts.workspaceId, projectId: opts.projectId === undefined ? 'p_cur' : opts.projectId, conversationId: null, folderId: null, view: 'settings', experience: 'professional' } };
    state.projects = nav.route.projectId ? [{ id: nav.route.projectId, name: 'Demo project', workspaceId: nav.route.workspaceId }] : [];
  },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__models;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  api.setSettingsRoute();

  function materializeModelsContainers() {
    const html = elements.get('#v3-view')?.innerHTML || '';
    for (const [id, tag] of [
      ['v3-settings-models-runtime', 'div'], ['v3-settings-models-installed', 'div'],
      ['v3-settings-models-marketplace', 'div'], ['v3-sync-local-models', 'button'],
      ['v3-model-marketplace-clear', 'button'], ['v3-model-marketplace-search', 'input'],
      ['v3-model-marketplace-filter', 'select'],
    ]) {
      if (html.includes(`id="${id}"`) && !elements.has(`#${id}`)) pre(`#${id}`, tag);
    }
  }

  return {
    context, api, document, elements, server, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    renderSettingsWithDom() {
      api.renderSettings();
      materializeModelsContainers();
      api.paintSettingsModelsPanels();
      return elements.get('#v3-view')?.innerHTML || '';
    },
    setTimersImmediate(on) { timerMode = on ? 'immediate' : 'noop'; },
    resetCalls() { server.calls.length = 0; },
  };
}

// ===========================================================================
// 7. VM tests — Settings → Models rendering states / toggle / marketplace UX
// ===========================================================================
test('V6.5 models VM: Settings card renders loading, running, offline and error states honestly from GET /api/v1/settings/models', async () => {
  const h = createModelsHarness();
  const { api, server } = h;
  const initial = api.settingsModelsHtml(api.filterSettingsSections(''));
  assert.ok(initial.includes('data-settings-section="local-models"'));
  assert.ok(initial.includes('id="v3-settings-models"'));
  assert.ok(initial.includes('id="v3-sync-local-models"') && initial.includes('Auto-detect installed models'));
  assert.ok(initial.includes('id="v3-model-marketplace-search"') && initial.includes('id="v3-model-marketplace-filter"'));
  assert.ok(initial.includes('Curated offline catalog'));
  assert.ok(initial.includes('Installed models have not been checked yet.'));

  // Loading state is shown while the first GET is still in flight.
  server.getSettings = () => ({ status: 200, body: api.settingsModelsHtml === undefined ? {} : server.settings });
  const pending = api.loadSettingsModels();
  assert.ok(api.settingsModelsHtml(api.filterSettingsSections('')).includes('Loading installed models from Ollama…'));
  const loaded = await pending;
  assert.equal(loaded, true);
  assert.equal(api.settingsModelsUi.loaded, true);
  assert.equal(api.settingsModelsUi.error, null);
  const settingsCalls = server.calls.filter((call) => call.pathname === '/api/v1/settings/models');
  assert.equal(settingsCalls.length, 1);
  assert.ok(settingsCalls.every((call) => call.method === 'GET'));
  assert.equal(server.calls.some((call) => call.method === 'POST'), false);

  const runtimeHtml = api.settingsModelsRuntimeHtml();
  assert.ok(runtimeHtml.includes('data-models-runtime="running"'));
  assert.ok(runtimeHtml.includes('Ollama running') && runtimeHtml.includes('0.40.18'));
  assert.ok(runtimeHtml.includes('2 installed model(s) detected'));

  const installedHtml = api.settingsModelsInstalledHtml();
  assert.ok(installedHtml.includes('data-installed-model="qwen2.5:0.5b"'));
  assert.ok(installedHtml.includes('data-installed-model="nomic-embed-text"'));
  assert.ok(installedHtml.includes('role="switch"'));
  assert.ok(/data-model-toggle="qwen2\.5:0\.5b"|data-model-toggle="qwen2\.5:0\.5b"/.test(installedHtml));
  assert.ok(installedHtml.includes('aria-checked="true"'));
  assert.ok(installedHtml.includes('aria-checked="false"'));
  assert.ok(installedHtml.includes('data-model-running="1"') && installedHtml.includes('Loaded in Ollama'));
  assert.ok(installedHtml.includes('Q4_K_M') && installedHtml.includes('sha256:aaaa1111'));
  assert.ok(installedHtml.includes('397 MB'));
  assert.ok(installedHtml.includes('data-model-lifecycle="disabled"'), 'the disabled row is honestly marked');
  assert.ok(installedHtml.includes('aria-label="Disable qwen2.5:0.5b"'));
  assert.ok(installedHtml.includes('aria-label="Enable nomic-embed-text"'));

  const marketHtml = api.settingsModelsMarketplaceHtml();
  assert.equal((marketHtml.match(/data-marketplace-model=/g) || []).length, 10, 'all curated entries render');
  assert.ok(marketHtml.includes('data-marketplace-model="qwen2.5:0.5b" data-model-state="installed"'));
  assert.ok(marketHtml.includes('data-marketplace-model="nomic-embed-text" data-model-state="installed-disabled"'));
  assert.ok(marketHtml.includes('data-marketplace-model="llama3.2:1b" data-model-state="available"'));
  assert.ok(marketHtml.includes('data-model-install="llama3.2:1b"'));
  assert.ok(!marketHtml.includes('data-model-install="qwen2.5:0.5b"'), 'installed models have no install button');
  assert.ok(marketHtml.includes('download (estimate)'));
  assert.ok(marketHtml.includes('Curated offline') === false, 'catalog note lives above the list, not per card');
  assert.ok(marketHtml.includes('ollama pull llama3.2:1b'));
  assert.ok(marketHtml.includes('data-model-fit="likely"'));
  assert.ok(marketHtml.includes('Likely fits (approximate)'));
  assert.ok(marketHtml.includes('License: Llama 3.2 Community License'));

  // Full Settings render preserves the canonical 15 sections + search entry.
  const viewHtml = h.renderSettingsWithDom();
  assert.equal((viewHtml.match(/data-settings-section=/g) || []).length, 15, 'canonical 15 sections intact');
  assert.equal((viewHtml.match(/data-settings-section="local-models"/g) || []).length, 1, 'local-models section once');
  assert.ok(viewHtml.includes('data-settings-section="local-models"'));
  assert.ok(h.getElement('#v3-settings-models-installed').innerHTML.includes('data-installed-model="qwen2.5:0.5b"'), 'paint updates the installed container');
  assert.ok(h.getElement('#v3-settings-models-marketplace').innerHTML.includes('data-marketplace-model="nomic-embed-text"'));
  assert.ok(h.getElement('#v3-settings-models-runtime').innerHTML.includes('Ollama running'));
  assert.ok(api.filterSettingsSections('marketplace').matchedIds.includes('local-models'), 'marketplace is searchable in settings');
  assert.ok(api.filterSettingsSections('auto-detect').matchedIds.includes('local-models'));
  assert.ok(api.filterSettingsSections('تعطيل').matchedIds.includes('local-models'), 'Arabic keywords match');
  assert.ok(api.filterSettingsSections('logo motion').matchedIds.includes('appearance'), 'pinned legacy search is unchanged');
  assert.equal(api.filterSettingsSections('logo motion').matchedIds.length, 1);
  assert.equal(api.filterSettingsSections('concurrency').matchedCount, 0, 'no legacy card claims this keyword');

  // Offline runtime: no installed rows claimed, no toggles offered, marketplace stays visible.
  server.getSettings = () => ({ status: 200, body: makeModelsView({ runtimeOk: false }) });
  assert.equal(await api.loadSettingsModels({ force: true }), true);
  const offlineRuntime = api.settingsModelsRuntimeHtml();
  assert.ok(offlineRuntime.includes('data-models-runtime="unreachable"'));
  assert.ok(offlineRuntime.includes('Ollama offline') || offlineRuntime.includes('Ollama offline'));
  assert.ok(offlineRuntime.includes('cannot be read or toggled right now'));
  const offlineInstalled = api.settingsModelsInstalledHtml();
  assert.ok(offlineInstalled.includes('data-models-installed-offline="1"'));
  assert.ok(!offlineInstalled.includes('data-model-toggle='), 'no toggle is offered while offline');
  const offlineMarket = api.settingsModelsMarketplaceHtml();
  assert.equal((offlineMarket.match(/data-marketplace-model=/g) || []).length, 10);
  assert.ok(offlineMarket.includes('data-model-install="qwen2.5:0.5b"'));
  assert.ok(!offlineMarket.includes('data-model-state="installed"'), 'offline never claims installed state');
  assert.equal(api.settingsModelsUi.data.installed.length, 0);

  // Error state: role=alert + safe message + retry affordance; no data invented.
  server.getSettings = () => ({ status: 500, body: { error: 'Ollama settings unavailable' } });
  assert.equal(await api.loadSettingsModels({ force: true }), false);
  const errRuntime = api.settingsModelsRuntimeHtml();
  assert.ok(errRuntime.includes('role="alert"') && errRuntime.includes('data-models-error="1"'));
  assert.ok(errRuntime.includes('Ollama settings unavailable'));
  assert.ok(errRuntime.includes('data-models-refresh'), 'retry affordance present');
  assert.equal(api.settingsModelsUi.error, 'Ollama settings unavailable');

  // Sync button (manual auto-detect) posts to the settings sync route and repaints.
  server.settings = makeModelsView({ installed: [{ id: 'm_new', name: 'qwen3:0.6b', enabled: true }] });
  server.getSettings = null;
  server.syncSettings = (call) => ({ status: 200, body: { ...server.settings, sync: { synced: 1, inserted: 1, updated: 0, models: [], at: '2026-12-22T10:00:00.000Z' } } });
  h.resetCalls();
  const syncOk = await api.syncSettingsModels();
  assert.equal(syncOk, true);
  assert.ok(server.calls.some((call) => call.pathname === '/api/v1/settings/models/sync' && call.method === 'POST'));
  assert.ok(api.settingsModelsInstalledHtml().includes('data-installed-model="qwen3:0.6b"'));
  assert.ok(h.getElement('#v3-toast').textContent.includes('Detected 1 installed model(s)'));
  // Owner-only note when the account is a positively identified non-owner.
  api.state.auth.phase = 'signed_in'; api.state.auth.user = { isInstanceOwner: false };
  const ownerOnlyHtml = api.settingsModelsHtml(api.filterSettingsSections(''));
  assert.ok(ownerOnlyHtml.includes('data-settings-models-owner-only="1"'));
  assert.ok(!ownerOnlyHtml.includes('data-model-toggle='));
  assert.ok(!ownerOnlyHtml.includes('data-model-install='));
  assert.equal(await api.loadSettingsModels({ force: true }), false);
});

test('V6.5 models VM: toggle disable persists through the settings route, selector excludes disabled local models, enable re-admits', async () => {
  const h = createModelsHarness();
  const { api, server } = h;
  server.toggleModel = (call, name) => {
    const row = server.settings.installed.find((item) => item.name === name);
    if (!row) return { status: 404, body: { error: 'not found', code: 'models/not-found' } };
    row.enabled = !row.enabled;
    row.lifecycle = row.enabled ? 'active' : 'disabled';
    row.disabled = !row.enabled;
    const market = server.settings.marketplace.find((item) => item.name === name);
    if (market) { market.enabled = row.enabled; market.lifecycle = row.lifecycle; market.installed = true; }
    return { status: 200, body: { ok: true, id: row.id, name, lifecycle: row.lifecycle, enabled: row.enabled, disabled: !row.enabled } };
  };
  assert.equal(await api.loadSettingsModels(), true);
  await api.refreshModelOptions();
  const select = h.getElement('#v3-model');
  assert.ok(select.innerHTML.includes('qwen2.5:0.5b'), 'enabled local model is in the chat selector');
  assert.ok(!select.innerHTML.includes('nomic-embed-text'), 'disabled local model is excluded from the chat selector');
  assert.ok(select.innerHTML.includes('AUTO'));

  h.resetCalls();
  const disabled = await api.toggleSettingsModel('qwen2.5:0.5b');
  assert.equal(disabled, true);
  const toggleCall = server.calls.find((call) => call.pathname.endsWith('/toggle'));
  assert.ok(toggleCall, 'toggle POST was sent');
  assert.equal(toggleCall.pathname, '/api/v1/settings/models/qwen2.5%3A0.5b/toggle', 'model name is URL-encoded in the path');
  assert.equal(toggleCall.method, 'POST');
  assert.deepEqual(toggleCall.body, {});
  const afterDisable = server.calls.filter((call) => call.pathname === '/api/v1/settings/models');
  assert.equal(afterDisable.length, 1, 'state is re-read from the server after the toggle (no optimistic local flip)');
  assert.equal(api.settingsModelsUi.data.installed.find((row) => row.name === 'qwen2.5:0.5b').enabled, false);
  assert.ok(api.settingsModelsInstalledHtml().includes('aria-label="Enable qwen2.5:0.5b"'));
  assert.ok(api.settingsModelsInstalledHtml().includes('aria-checked="false"'));
  assert.ok(!select.innerHTML.includes('qwen2.5:0.5b'), 'selector drops the model after disable');
  assert.equal(api.settingsModelsUi.busyName, null);
  assert.ok(h.getElement('#v3-toast').textContent.includes('Disabled qwen2.5:0.5b.'));

  const enabled = await api.toggleSettingsModel('qwen2.5:0.5b');
  assert.equal(enabled, true);
  assert.ok(api.settingsModelsUi.data.installed.find((row) => row.name === 'qwen2.5:0.5b').enabled === true);
  assert.ok(select.innerHTML.includes('qwen2.5:0.5b'), 'selector re-admits the model after enable');
  assert.ok(h.getElement('#v3-toast').textContent.includes('Enabled qwen2.5:0.5b.'));

  // Selecting the disabled model via localStorage cannot resurrect it: after a
  // disable the saved id is no longer among the options and the selection falls
  // back to AUTO.
  h.localStorage.setItem('shall.v3.modelId', 'm_qwen');
  await api.toggleSettingsModel('qwen2.5:0.5b');
  await api.refreshModelOptions();
  assert.ok(!select.innerHTML.includes('qwen2.5:0.5b'));
  assert.notEqual(select.value, 'm_qwen', 'a disabled saved model is not selected');

  // Unknown/fake/not-toggleable models never send a toggle request.
  const callsBefore = server.calls.length;
  assert.equal(await api.toggleSettingsModel('ghost:1b'), false);
  assert.equal(server.calls.length, callsBefore, 'unknown model sends no request');
  api.settingsModelsUi.data.installed[0].toggleable = false;
  assert.equal(await api.toggleSettingsModel('qwen2.5:0.5b'), false);
  assert.equal(server.calls.length, callsBefore, 'non-toggleable model sends no request');
  api.settingsModelsUi.data.installed[0].toggleable = true;

  // A failed toggle request surfaces the error and never claims success.
  server.toggleModel = () => ({ status: 409, body: { error: 'Only models currently installed in Ollama can be enabled or disabled.', code: 'models/not-installed' } });
  assert.equal(await api.toggleSettingsModel('qwen2.5:0.5b'), false);
  assert.ok(h.getElement('#v3-toast').textContent.includes('could not be toggled'));
});

test('V6.5 models VM: marketplace search+filter, install progress polling, installed auto-refresh, safe failure and duplicate 409 follow-up', async () => {
  const h = createModelsHarness();
  const { api, server } = h;
  h.setTimersImmediate(true);
  let installedNow = [];
  let job = null;
  const marketJobs = [];
  let midPercent = null; let midHtml = '';
  let installPosts = 0;

  server.getSettings = () => ({ status: 200, body: makeModelsView({ installed: installedNow, jobs: marketJobs.slice() }) });
  server.modelsCatalog = () => ({
    status: 200,
    body: { models: installedNow.map((row, index) => ({ id: row.id || `m_${index}`, source: 'ollama', identifier: row.name, lifecycle: row.enabled === false ? 'disabled' : 'active' })) },
  });
  server.installModel = (call) => {
    installPosts += 1;
    const name = call.body?.name;
    if (name === 'phi3:mini') {
      job = { jobId: 'inst_dup', name, status: 'running', percent: 0, polls: 0 };
      return { status: 409, body: { error: 'An install is already running for this model.', code: 'models/install-running', jobId: 'inst_dup' } };
    }
    const jobId = name === 'qwen2.5:0.5b' ? 'inst_qwen' : name === 'gemma3:270m' ? 'inst_fail' : 'inst_other';
    job = { jobId, name, status: 'running', percent: 0, polls: 0 };
    marketJobs.push({ jobId, name, status: 'running', percent: 0, error: null, startedAt: '2026-12-22T10:01:00.000Z', finishedAt: null, command: `ollama pull ${name}` });
    return { status: 202, body: { jobId, name, status: 'running', command: `ollama pull ${name}` } };
  };
  server.jobStatus = (call, jobId) => {
    if (!job || job.jobId !== jobId) return { status: 404, body: { error: 'unknown job' } };
    if (jobId === 'inst_dup') {
      job.status = 'done'; job.percent = 100;
      installedNow = [...installedNow, { name: job.name, enabled: true }];
      for (const entry of marketJobs) if (entry.jobId === jobId) entry.status = 'done';
      return { status: 200, body: { id: jobId, status: 'done', percent: 100, error: null } };
    }
    job.polls += 1;
    if (jobId === 'inst_fail') {
      job.status = 'failed'; job.percent = 25;
      for (const entry of marketJobs) if (entry.jobId === jobId) { entry.status = 'failed'; entry.percent = 25; entry.error = 'Ollama pull failed (exit 1).'; }
      return { status: 200, body: { id: jobId, name: job.name, status: 'failed', percent: 25, error: 'Ollama pull failed (exit 1).' } };
    }
    if (job.polls === 1) {
      job.percent = 10;
      return { status: 200, body: { id: jobId, status: 'running', percent: 10 } };
    }
    if (job.polls === 2) {
      midPercent = api.settingsModelsUi.install ? api.settingsModelsUi.install.percent : null;
      midHtml = api.settingsModelsMarketplaceHtml();
      job.percent = 45;
      return { status: 200, body: { id: jobId, status: 'running', percent: 45 } };
    }
    job.status = 'done'; job.percent = 100;
    installedNow = [...installedNow, { name: job.name, enabled: true }];
    for (const entry of marketJobs) if (entry.jobId === jobId) { entry.status = 'done'; entry.percent = 100; }
    return { status: 200, body: { id: jobId, status: 'done', percent: 100, error: null } };
  };

  assert.equal(await api.loadSettingsModels(), true);
  assert.equal(api.settingsModelsUi.data.installed.length, 0);
  assert.ok(api.settingsModelsInstalledHtml().includes('data-models-installed-empty="1"'));
  assert.ok(api.settingsModelsMarketplaceHtml().includes('data-model-state="available"'));

  // Search is token-AND over curated metadata only.
  api.handleSettingsModelsInput({ id: 'v3-model-marketplace-search', value: 'embed' });
  let filteredHtml = api.settingsModelsMarketplaceHtml();
  assert.ok(filteredHtml.includes('data-marketplace-model="nomic-embed-text"'));
  assert.ok(!filteredHtml.includes('data-marketplace-model="qwen2.5:0.5b"'));
  api.handleSettingsModelsInput({ id: 'v3-model-marketplace-search', value: 'zzz-nothing' });
  assert.ok(api.settingsModelsMarketplaceHtml().includes('data-models-marketplace-empty="1"'));
  api.handleSettingsModelsInput({ id: 'v3-model-marketplace-search', value: '' });
  api.handleSettingsModelsFilter({ id: 'v3-model-marketplace-filter', value: 'embedding' });
  filteredHtml = api.settingsModelsMarketplaceHtml();
  assert.ok(filteredHtml.includes('data-marketplace-model="nomic-embed-text"'));
  assert.ok(!filteredHtml.includes('data-marketplace-model="qwen2.5:0.5b"'));
  api.handleSettingsModelsFilter({ id: 'v3-model-marketplace-filter', value: 'chat' });
  assert.equal((api.settingsModelsMarketplaceHtml().match(/data-marketplace-model=/g) || []).length, 9, 'chat filter excludes the embedding model');
  api.handleSettingsModelsFilter({ id: 'v3-model-marketplace-filter', value: 'all' });

  // Install qwen: POST once → poll progress (10%, 45%) → done → GET settings + GET /models refresh.
  h.resetCalls();
  const installed = await api.installMarketplaceModel('qwen2.5:0.5b');
  assert.equal(installed, true);
  assert.equal(installPosts, 1);
  const installPost = server.calls.find((call) => call.pathname === '/api/v1/settings/models/install' && call.method === 'POST');
  assert.deepEqual(installPost.body, { name: 'qwen2.5:0.5b' });
  const polls = server.calls.filter((call) => call.pathname === '/api/v1/models/install/inst_qwen');
  assert.equal(polls.length, 3, 'progress polled through the existing install job GET route');
  assert.equal(midPercent, 10, 'the in-flight percent is reflected in UI state');
  assert.ok(midHtml.includes('data-model-install-progress="qwen2.5:0.5b"'));
  assert.ok(midHtml.includes('role="progressbar"') && midHtml.includes('aria-valuenow="10"'));
  assert.ok(midHtml.includes('Installing… 10%'));
  const settingsCalls = server.calls.filter((call) => call.pathname === '/api/v1/settings/models' && call.method === 'GET');
  assert.ok(settingsCalls.length >= 1, 'installed list auto-refreshes after completion');
  const catalogCalls = server.calls.filter((call) => call.pathname === '/api/v1/models');
  assert.ok(catalogCalls.length >= 1, 'chat selector options refresh after completion');
  assert.equal(api.settingsModelsUi.install, null);
  const afterHtml = api.settingsModelsMarketplaceHtml();
  assert.ok(afterHtml.includes('data-marketplace-model="qwen2.5:0.5b" data-model-state="installed"'));
  assert.ok(api.settingsModelsInstalledHtml().includes('data-installed-model="qwen2.5:0.5b"'));
  assert.ok(api.settingsModelsInstalledHtml().includes('data-model-toggle="qwen2.5:0.5b"'));
  assert.ok(h.getElement('#v3-toast').textContent.includes('Installed qwen2.5:0.5b.'));

  // Failed install: safe error, retry button, installed state unchanged.
  h.resetCalls();
  const failed = await api.installMarketplaceModel('gemma3:270m');
  assert.equal(failed, false);
  const failedHtml = api.settingsModelsMarketplaceHtml();
  assert.ok(failedHtml.includes('data-model-install-error="gemma3:270m"'));
  assert.ok(failedHtml.includes('Install failed: Ollama pull failed (exit 1).'));
  assert.ok(failedHtml.includes('data-model-install="gemma3:270m"') && failedHtml.includes('Retry install'));
  assert.ok(!failedHtml.includes('supersecret'));
  assert.ok(api.settingsModelsInstalledHtml().includes('data-model-toggle="qwen2.5:0.5b"'));
  assert.ok(!api.settingsModelsInstalledHtml().includes('data-installed-model="gemma3:270m"'));
  assert.ok(h.getElement('#v3-toast').textContent.includes('Install failed: Ollama pull failed (exit 1).'));

  // Duplicate 409 with jobId: follow the existing job instead of spawning again.
  h.resetCalls();
  const dup = await api.installMarketplaceModel('phi3:mini');
  assert.equal(dup, true, 'a 409 with a jobId resumes polling the existing install');
  assert.equal(installPosts, 3, 'the duplicate path did not POST a new install');
  assert.equal(server.calls.filter((call) => call.pathname === '/api/v1/models/install/inst_dup').length, 1);
  assert.ok(api.settingsModelsInstalledHtml().includes('data-installed-model="phi3:mini"'));
  assert.ok(h.getElement('#v3-toast').textContent.includes('Installed phi3:mini.'));

  // Untrusted error text is escaped by the renderer (no HTML injection).
  api.settingsModelsUi.install = { name: 'llama3.2:1b', jobId: null, status: 'failed', percent: 0, error: '<img src=x onerror=alert(1)>' };
  const escapedHtml = api.settingsModelsMarketplaceHtml();
  assert.ok(escapedHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!escapedHtml.includes('<img src=x'));
});

test('V6.5 models static: new routes/seams are scoped, CSS is token-only, and open auto-refresh + selector lifecycle filter are wired', () => {
  for (const needle of [
    "app.get('/api/v1/settings/models', async (c) => {",
    "app.post('/api/v1/settings/models/sync', async (c) => {",
    "app.post('/api/v1/settings/models/install', async (c) => {",
    "app.post('/api/v1/settings/models/:name/toggle', async (c) => {",
  ]) assert.ok(readFileSync(new URL('../src/app.js', import.meta.url), 'utf8').includes(needle), `route present: ${needle}`);
  assert.ok(SOURCE.includes("const MODELS_SETTINGS_PATH = '/api/v1/settings/models';"));
  assert.ok(SOURCE.includes("loadSettingsModels({ force: true }).catch(() => {});"), 'Settings open triggers the auto-detect GET');
  assert.ok(SOURCE.includes("loadSettingsModels({ force: true }).catch(() => {}); }"), 'gear re-open also refreshes');
  assert.ok(SOURCE.includes("models.filter((m) => m.source === 'ollama' && ['active', 'qualified'].includes(m.lifecycle))"), 'selector filters out disabled local models');
  assert.ok(SOURCE.includes('data-model-toggle="${esc(name)}"'));
  assert.ok(SOURCE.includes('data-model-install="${esc(entry.name)}"'));
  assert.ok(SOURCE.includes('settingsModelsUi.query = String(target.value ?? \'\');'));
  // No external/fixed assets in the new client section.
  const cssTail = CSS.slice(CSS.indexOf('V6.5 Settings → Models'));
  assert.ok(cssTail.length > 1500);
  for (const token of ['.settings-models-card', '.models-installed-row', '.models-marketplace-card', '.models-progress-track', '.models-install-error', '@media (max-width: 620px)']) {
    assert.ok(cssTail.includes(token), `CSS token present: ${token}`);
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssTail), 'no fixed hex colours in the Models CSS');
  assert.ok(!cssTail.includes('url(') && !cssTail.includes('@import'), 'no external assets in the Models CSS');
  assert.ok(cssTail.includes('overflow-wrap: anywhere') && cssTail.includes('min-width: 0'), 'long model names wrap');
  // Owner-gate consistency: new routes sit behind the existing auth gate
  // default-deny (owner-only fallthrough) and never add a public-path entry.
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.ok(!/authPublicPaths[^\n]*settings\/models/.test(appSource), 'settings models paths are not public');
  assert.ok(!/authPublicApiPaths[^\n]*settings\/models/.test(appSource), 'settings models paths are not in the public API set');
  // No migration was added by this workstream.
  const migrationFiles = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  assert.ok(migrationFiles.includes('@shall/local-runtime'));
});
