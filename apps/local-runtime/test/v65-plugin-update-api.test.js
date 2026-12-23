// V6.5 plugin catalog / adapter status / local action API + V6.4 safe updates
// HTTP wiring. All HTTP through Hono app.request; real filesystem only in temp
// directories removed in t.after. No server/port/network is started or used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import {
  toPluginManifest, CATALOG_ENTRIES, getCatalogSnapshot,
} from '../../../packages/shall-plugins/src/catalog.js';
import { createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';
import { initializeInstall } from '../../../scripts/shall-updates.mjs';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const LOCAL_IDS = ['git', 'playwright', 'sqlite', 'docker', 'kubernetes', 'blender', 'ollama'];
const OWNER_DATA = 'owner data must survive every update action\n';
// SW-484 / W378-G2: owner update routes need a verified detached signature.
const UPDATE_SIGNING_KIT = createUpdateSigningTestKit();

function runtime(options = {}) {
  return createApp({ dbPath: ':memory:', autoStartScheduler: false, updateSigningTrust: UPDATE_SIGNING_KIT.updateSigningTrust, ...options });
}

async function requestJson(app, path, { method = 'GET', body, headers = {} } = {}) {
  const hasBody = body !== undefined;
  const res = await app.request(path, {
    method,
    headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { res, status: res.status, body: data, text, headers: res.headers };
}

async function withEnv(vars, run) {
  const saved = new Map();
  for (const [name, value] of Object.entries(vars)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try { return await run(); }
  finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function stubOverrides(overrides) {
  return createCatalogAdapters().map((adapter) => (
    overrides[adapter.id] ? { ...adapter, ...overrides[adapter.id] } : adapter
  ));
}

function buildUpdateFixture(t) {
  const base = tempDir(t, 'shall-v65-update-api-');
  const root = join(base, 'install');
  const source = join(base, 'candidate');
  const initialized = initializeInstall({
    root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
    files: { 'main.js': 'export const version = "1.0.0";\n' },
  });
  assert.equal(initialized.ok, true, JSON.stringify(initialized));
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'owner.txt'), OWNER_DATA);
  const feature = 'export const feature = "plugin-update";\n';
  const bytes = Buffer.from(feature, 'utf8');
  mkdirSync(join(source, 'payload', 'lib'), { recursive: true });
  writeFileSync(join(source, 'payload', 'lib', 'feature.js'), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
    releasedAt: '2026-12-21T12:00:00.000Z', notes: 'Synthetic v65 update API candidate',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{
      path: 'payload/lib/feature.js', target: 'lib/feature.js',
      sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length,
    }],
  };
  writeFileSync(join(source, 'manifest.json'), JSON.stringify(manifest));
  // SW-484: sign the synthetic fixture; the route gate requires it.
  UPDATE_SIGNING_KIT.signCandidate(source);
  return { base, root, source, feature, manifest };
}

test('V65 HTTP: /v3 pluginDiscover.js, updateCenter.js and logoMotion.js static modules are served as no-cache ESM', async () => {
  const rt = runtime();
  try {
    for (const [route, file, marker] of [
      ['/v3/pluginDiscover.js', '../src/pluginDiscover.js', 'PLUGIN_DISCOVER_VERSION'],
      ['/v3/updateCenter.js', '../src/updateCenter.js', 'createUpdateCenterController'],
      ['/v3/logoMotion.js', '../src/logoMotion.js', 'SHALL_LOGO_MOTION_VERSION'],
    ]) {
      const res = await rt.app.request(route);
      assert.equal(res.status, 200, route);
      assert.match(res.headers.get('content-type') ?? '', /^text\/javascript; charset=utf-8$/);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
      const text = await res.text();
      assert.equal(text, readFileSync(new URL(file, import.meta.url), 'utf8'));
      assert.ok(text.includes(marker), `${route} exposes ${marker}`);
    }
    // Static module routes are not data APIs: they remain available with the
    // optional API token fence enabled (the browser must be able to import them).
    await withEnv({ SHALL_API_TOKEN: 'v65-static-only-token' }, async () => {
      assert.equal((await rt.app.request('/v3/pluginDiscover.js')).status, 200);
      assert.equal((await rt.app.request('/v3/updateCenter.js')).status, 200);
      assert.equal((await rt.app.request('/v3/logoMotion.js')).status, 200);
    });
  } finally { rt.db.close(); }
});

test('V65 HTTP: GET /api/v1/plugins/catalog returns the merged 40-entry catalog with grouped hints', async () => {
  const rt = runtime();
  try {
    const { status, body, headers } = await requestJson(rt.app, '/api/v1/plugins/catalog');
    assert.equal(status, 200);
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(body).sort(), ['asOf', 'count', 'entries', 'version']);
    assert.equal(body.version, '6.5.0');
    assert.equal(body.asOf, '2026-12-21');
    assert.equal(body.count, 40);
    assert.equal(body.entries.length, 40);
    assert.deepEqual(body.entries.map((entry) => entry.id), CATALOG_ENTRIES.map((entry) => entry.id));
    assert.deepEqual(body.entries, getCatalogSnapshot().entries);
    const groupHints = new Set(body.entries.map((entry) => `${entry.group}:${entry.groupLabel}`));
    assert.equal(new Set(body.entries.map((entry) => entry.group)).size, 8);
    assert.ok(groupHints.has('cloud:Cloud'));
    assert.ok(groupHints.has('local-tools:Local tools'));
    assert.ok(body.entries.every((entry) => entry.verification && entry.verification.state && Array.isArray(entry.actions)));
    assert.equal(LOCAL_IDS.filter((id) => body.entries.some((entry) => entry.id === id)).length, 7);
    // The catalog path must not be captured by the older /plugins/:id route.
    const single = await requestJson(rt.app, '/api/v1/plugins/catalog');
    assert.equal(single.body.count, 40);
    assert.equal(single.body.entries[0].id, 'aws');
  } finally { rt.db.close(); }
});

test('V65 HTTP: adapter status probes only the seven real local adapters and never calls a vendor network', async () => {
  const rt = runtime();
  const originalFetch = globalThis.fetch;
  const fetchUrls = [];
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input?.url ?? String(input);
    let url;
    try { url = new URL(raw); } catch { throw new Error(`unexpected non-URL fetch in adapter status: ${raw}`); }
    fetchUrls.push(url);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error(`vendor/non-loopback network call in adapter status: ${url.href}`);
    return originalFetch(input, init);
  };
  try {
    const first = await requestJson(rt.app, '/api/v1/plugins/adapters/status');
    assert.equal(first.status, 200, first.text);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(first.body).sort(), ['records', 'tools']);
    assert.deepEqual(Object.keys(first.body.records).sort(), [...LOCAL_IDS].sort());
    assert.deepEqual(first.body.tools, []);
    for (const id of LOCAL_IDS) {
      const record = first.body.records[id];
      const entry = CATALOG_ENTRIES.find((candidate) => candidate.id === id);
      assert.equal(typeof record.enabled, 'boolean');
      assert.equal(typeof record.installed, 'boolean');
      assert.equal(record.enabled, false, `${id} is not enabled without a plugin install`);
      assert.equal(record.installed, false);
      assert.ok(record.health && typeof record.health.ok === 'boolean', `${id} has a real health envelope`);
      if (record.health.ok) assert.ok(record.health.data && typeof record.health.data === 'object');
      else assert.ok(record.health.error && typeof record.health.error.code === 'string');
      assert.ok(!Number.isNaN(Date.parse(record.checkedAt)));
      assert.equal(record.checkedAt, new Date(record.checkedAt).toISOString());
      assert.equal(record.credential, null);
      assert.equal(record.connectedAs, null);
      assert.deepEqual(record.limitations, []);
      assert.deepEqual(record.blockedActionIds, entry.actions.filter((a) => a.access === 'read').map((a) => a.id));
      assert.equal(record.canDisconnect, false);
      assert.equal(record.lastOperation, null);
      assert.equal(typeof record.state, 'string');
      // State must never claim availability beyond the health envelope.
      if (record.health.ok) assert.ok(['ready', 'connected', 'limited'].includes(record.state), `${id} health-ok state ${record.state}`);
      else assert.ok(!['ready', 'connected', 'limited'].includes(record.state), `${id} health-failed state ${record.state}`);
      assert.equal(record.liveVerified, record.health.ok === true);
    }
    // The only possible live fetch is loopback Ollama; no SaaS host is contacted.
    assert.ok(fetchUrls.every((url) => ['127.0.0.1', 'localhost', '::1'].includes(url.hostname.replace(/^\[|\]$/g, '').toLowerCase())));
    // Short cache: a second request reuses the same probe timestamps.
    const second = await requestJson(rt.app, '/api/v1/plugins/adapters/status');
    assert.equal(second.status, 200);
    for (const id of LOCAL_IDS) assert.equal(second.body.records[id].checkedAt, first.body.records[id].checkedAt);
  } finally {
    globalThis.fetch = originalFetch;
    rt.db.close();
  }
});

test('V65 HTTP: injected local health timeouts are bounded, mapped honestly, cached, and expire', async () => {
  let gitCalls = 0;
  let dockerCalls = 0;
  let sqliteCalls = 0;
  const adapters = stubOverrides({
    git: { healthCheck: async () => { gitCalls += 1; return { ok: true, data: { available: true, version: 'git-stub 1.0' } }; } },
    docker: { healthCheck: () => { dockerCalls += 1; return new Promise(() => {}); } },
    sqlite: { healthCheck: async () => { sqliteCalls += 1; return { ok: false, error: { code: 'missing_tool', message: 'sqlite stub is absent', remedy: 'install sqlite' } }; } },
    playwright: { healthCheck: async () => ({ ok: true, data: { available: true } }) },
    kubernetes: { healthCheck: async () => ({ ok: false, error: { code: 'configuration_required', message: 'no context selected', remedy: 'select a context' } }) },
    blender: { healthCheck: async () => ({ ok: false, error: { code: 'missing_tool', message: 'blender stub is absent', remedy: 'install blender' } }) },
    ollama: { healthCheck: async () => ({ ok: true, data: { available: true } }) },
  });
  const rt = runtime({ pluginAdapters: adapters, pluginHealthTimeoutMs: 60, pluginHealthCacheTtlMs: 60_000 });
  try {
    const started = Date.now();
    const first = await requestJson(rt.app, '/api/v1/plugins/adapters/status');
    const elapsed = Date.now() - started;
    assert.equal(first.status, 200, first.text);
    assert.ok(elapsed < 2000, `bounded status took ${elapsed}ms`);
    assert.equal(first.body.records.git.health.ok, true);
    assert.equal(first.body.records.git.state, 'ready');
    assert.equal(first.body.records.sqlite.health.ok, false);
    assert.equal(first.body.records.sqlite.health.error.code, 'missing_tool');
    assert.equal(first.body.records.sqlite.state, 'missing-dependency');
    assert.equal(first.body.records.kubernetes.state, 'configuration-required');
    assert.equal(first.body.records.blender.state, 'missing-dependency');
    assert.equal(first.body.records.docker.health.ok, false);
    assert.equal(first.body.records.docker.health.error.code, 'timeout');
    assert.match(first.body.records.docker.health.error.message, /did not answer within 60 ms/);
    assert.equal(first.body.records.docker.state, 'error');
    assert.ok(elapsed >= 45, 'the hanging adapter was actually bounded by the timeout');
    assert.equal(gitCalls, 1); assert.equal(dockerCalls, 1); assert.equal(sqliteCalls, 1);
    const second = await requestJson(rt.app, '/api/v1/plugins/adapters/status');
    assert.equal(second.body.records.git.checkedAt, first.body.records.git.checkedAt);
    assert.equal(second.body.records.docker.checkedAt, first.body.records.docker.checkedAt);
    assert.equal(gitCalls, 1); assert.equal(dockerCalls, 1); assert.equal(sqliteCalls, 1);
  } finally { rt.db.close(); }

  let freshGitCalls = 0;
  const expiringAdapters = stubOverrides({
    git: { healthCheck: async () => { freshGitCalls += 1; return { ok: true, data: { available: true, version: 'git-stub 1.0' } }; } },
    docker: { healthCheck: async () => ({ ok: true, data: { available: true } }) },
    sqlite: { healthCheck: async () => ({ ok: false, error: { code: 'missing_tool', message: 'missing', remedy: 'install' } }) },
    playwright: { healthCheck: async () => ({ ok: false, error: { code: 'missing_tool', message: 'missing', remedy: 'install' } }) },
    kubernetes: { healthCheck: async () => ({ ok: false, error: { code: 'configuration_required', message: 'missing', remedy: 'configure' } }) },
    blender: { healthCheck: async () => ({ ok: false, error: { code: 'missing_tool', message: 'missing', remedy: 'install' } }) },
    ollama: { healthCheck: async () => ({ ok: true, data: { available: true } }) },
  });
  const ttlRt = runtime({ pluginAdapters: expiringAdapters, pluginHealthTimeoutMs: 1000, pluginHealthCacheTtlMs: 5000 });
  // Use a controlled wall clock so a slow/parallel event loop cannot expire
  // the cache between the two "inside TTL" requests.
  const realDateNow = Date.now;
  let healthClock = realDateNow();
  Date.now = () => healthClock;
  try {
    await requestJson(ttlRt.app, '/api/v1/plugins/adapters/status');
    await requestJson(ttlRt.app, '/api/v1/plugins/adapters/status');
    assert.equal(freshGitCalls, 1, 'a hit inside the short TTL is served from cache');
    healthClock += 10_000;
    await requestJson(ttlRt.app, '/api/v1/plugins/adapters/status');
    assert.equal(freshGitCalls, 2, 'a probe runs again after the TTL expires');
  } finally { Date.now = realDateNow; ttlRt.db.close(); }
});

test('V65 HTTP: local action requires an installed+enabled plugin, respects the manifest permission gate and uses server-side approvals', async (t) => {
  const calls = [];
  const realGit = createCatalogAdapters().find((adapter) => adapter.id === 'git');
  const gitStub = {
    ...realGit,
    healthCheck: async () => ({ ok: true, data: { available: true, version: 'git-stub 1.0' } }),
    execute: async (actionId, params, ctx) => {
      calls.push({ actionId, params, roots: ctx.approvedRoots, contexts: ctx.approvedContexts, origins: ctx.approvedOrigins, projectId: ctx.projectId });
      return { ok: true, data: { stub: true, actionId }, meta: {} };
    },
  };
  const adapters = createCatalogAdapters().map((adapter) => (adapter.id === 'git' ? gitStub : adapter));
  const rt = runtime({ pluginAdapters: adapters, pluginHealthTimeoutMs: 800, pluginHealthCacheTtlMs: 0 });
  try {
    const unknown = await requestJson(rt.app, '/api/v1/plugins/not-real/action', { method: 'POST', body: { actionId: 'status' } });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, 'plugin_not_found');
    assert.equal(unknown.headers.get('cache-control'), 'no-store');

    const nonLocal = await requestJson(rt.app, '/api/v1/plugins/github/action', { method: 'POST', body: { actionId: 'repos.list' } });
    assert.equal(nonLocal.status, 403);
    assert.equal(nonLocal.body.code, 'adapter_not_local');

    const beforeInstall = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: {} } });
    assert.equal(beforeInstall.status, 403);
    assert.equal(beforeInstall.body.code, 'plugin_not_installed');
    assert.equal(calls.length, 0);

    const manifest = toPluginManifest('git');
    const installed = await requestJson(rt.app, '/api/v1/plugins/install', { method: 'POST', body: { manifest } });
    assert.equal(installed.status, 201, installed.text);
    const beforeEnable = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: {} } });
    assert.equal(beforeEnable.status, 403);
    assert.equal(beforeEnable.body.code, 'plugin_not_enabled');
    assert.equal(calls.length, 0);

    const enabled = await requestJson(rt.app, '/api/v1/plugins/git/enable', { method: 'POST', body: { acknowledgePermissions: true } });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.enabled, true);

    const badBody = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: [] } });
    assert.equal(badBody.status, 400);
    assert.equal(badBody.body.code, 'invalid_params');
    const missingAction = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'not.an.action' } });
    assert.equal(missingAction.status, 404);
    assert.equal(missingAction.body.code, 'action_not_found');
    assert.equal(calls.length, 0);

    const rootsDir = tempDir(t, 'shall-v65-approved-roots-');
    await withEnv({ SHALL_PLUGIN_APPROVED_ROOTS: rootsDir, SHALL_PLUGIN_APPROVED_ORIGINS: 'https://approved.example', SHALL_PLUGIN_APPROVED_CONTEXTS: 'ctx-one' }, async () => {
      const ok = await requestJson(rt.app, '/api/v1/plugins/git/action', {
        method: 'POST',
        // A request cannot widen its own approvals: body approvedRoots is ignored.
        body: { actionId: 'status', params: { repoPath: rootsDir }, approvedRoots: ['/'], approvedContexts: ['evil'], approvedOrigins: ['https://evil.example'] },
      });
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.body.ok, true);
      assert.equal(ok.body.result.ok, true);
      assert.equal(ok.body.result.data.stub, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].actionId, 'status');
      assert.equal(calls[0].params.repoPath, rootsDir);
      assert.equal(calls[0].params.limit, 200, 'the adapter contract applied its schema default');
      assert.deepEqual(calls[0].roots, [rootsDir]);
      assert.deepEqual(calls[0].contexts, ['ctx-one']);
      assert.deepEqual(calls[0].origins, ['https://approved.example']);
      assert.equal(calls[0].projectId, 'catalog');
    });

    const status = await requestJson(rt.app, '/api/v1/plugins/adapters/status');
    assert.equal(status.body.records.git.enabled, true);
    assert.equal(status.body.records.git.installed, true);
    assert.deepEqual(status.body.records.git.blockedActionIds, []);
    assert.equal(status.body.records.git.state, 'ready');
    assert.deepEqual(status.body.tools.map((tool) => tool.name), ['git.status', 'git.diff']);
    assert.ok(status.body.tools.every((tool) => tool.access === 'read' && tool.adapterId === 'git'));

    const disabled = await requestJson(rt.app, '/api/v1/plugins/git/disable', { method: 'POST', body: {} });
    assert.equal(disabled.status, 200);
    const afterDisable = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: {} } });
    assert.equal(afterDisable.status, 403);
    assert.equal(afterDisable.body.code, 'plugin_not_enabled');
    assert.equal(calls.length, 1, 'a disabled plugin never reaches execute');
  } finally { rt.db.close(); }
});

test('V65 HTTP: the installed manifest tool/permission gate and read-only check refuse invocation', async () => {
  const calls = [];
  const realGit = createCatalogAdapters().find((adapter) => adapter.id === 'git');
  const gitStub = {
    ...realGit,
    healthCheck: async () => ({ ok: true, data: { available: true } }),
    execute: async () => { calls.push('called'); return { ok: true, data: {}, meta: {} }; },
  };
  const adapters = createCatalogAdapters().map((adapter) => (adapter.id === 'git' ? gitStub : adapter));
  const rt = runtime({ pluginAdapters: adapters, pluginHealthTimeoutMs: 500, pluginHealthCacheTtlMs: 0 });
  try {
    const noTools = { ...toPluginManifest('git'), tools: [] };
    const installed = await requestJson(rt.app, '/api/v1/plugins/install', { method: 'POST', body: { manifest: noTools } });
    assert.equal(installed.status, 201, installed.text);
    assert.equal((await requestJson(rt.app, '/api/v1/plugins/git/enable', { method: 'POST', body: { acknowledgePermissions: true } })).status, 200);
    const undeclared = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: {} } });
    assert.equal(undeclared.status, 200);
    assert.equal(undeclared.body.ok, false);
    assert.equal(undeclared.body.code, 'policy_denied');
    assert.equal(undeclared.body.result.ok, false);
    assert.equal(calls.length, 0);

    const narrow = { ...toPluginManifest('git'), permissions: ['project:read'] };
    const updated = await requestJson(rt.app, '/api/v1/plugins/git/update', { method: 'POST', body: { manifest: narrow } });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.enabled, false, 'a permissions change requires re-acknowledgement');
    assert.equal((await requestJson(rt.app, '/api/v1/plugins/git/enable', { method: 'POST', body: { acknowledgePermissions: true } })).status, 200);
    const missingCapability = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: {} } });
    assert.equal(missingCapability.status, 200);
    assert.equal(missingCapability.body.ok, false);
    assert.equal(missingCapability.body.code, 'policy_denied');
    assert.equal(calls.length, 0);
  } finally { rt.db.close(); }

  // An adapter action declared as write is refused before the registry runs it.
  const writeCalls = [];
  const writeGit = {
    ...createCatalogAdapters().find((adapter) => adapter.id === 'git'),
    healthCheck: async () => ({ ok: true, data: { available: true } }),
    execute: async () => { writeCalls.push('called'); return { ok: true, data: {}, meta: {} }; },
  };
  const writeAdapters = createCatalogAdapters().map((adapter) => {
    if (adapter.id !== 'git') return adapter;
    return { ...writeGit, actions: writeGit.actions.map((action, index) => (index === 0 ? { ...action, access: 'write' } : action)) };
  });
  const writeRt = runtime({ pluginAdapters: writeAdapters, pluginHealthTimeoutMs: 500, pluginHealthCacheTtlMs: 0 });
  try {
    await requestJson(writeRt.app, '/api/v1/plugins/install', { method: 'POST', body: { manifest: toPluginManifest('git') } });
    await requestJson(writeRt.app, '/api/v1/plugins/git/enable', { method: 'POST', body: { acknowledgePermissions: true } });
    const refused = await requestJson(writeRt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status', params: {} } });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'action_not_read_only');
    assert.equal(writeCalls.length, 0);
  } finally { writeRt.db.close(); }
});

test('V64 HTTP updates: configuration errors and existing auth/self-asserted fences are preserved', async (t) => {
  const rt = runtime();
  try {
    await withEnv({ SHALL_UPDATE_ROOT: undefined, SHALL_UPDATE_SOURCE_DIR: undefined, SHALL_API_TOKEN: undefined }, async () => {
      for (const [path, method, body] of [
        ['/api/v1/updates/status', 'GET', undefined],
        ['/api/v1/updates/check', 'POST', {}],
        ['/api/v1/updates/preview', 'POST', {}],
        ['/api/v1/updates/apply', 'POST', { consentToken: 'a'.repeat(64) }],
        ['/api/v1/updates/rollback', 'POST', { confirm: true }],
        ['/api/v1/updates/channel', 'POST', { channel: 'stable' }],
      ]) {
        const r = await requestJson(rt.app, path, { method, body });
        assert.equal(r.status, 503, `${method} ${path}`);
        assert.equal(r.body.code, 'update_root_not_configured');
        assert.equal(typeof r.body.error, 'string');
        assert.ok(r.body.error.length > 0);
        assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.notEqual(r.body.ok, true);
      }
    });
    const fx = buildUpdateFixture(t);
    await withEnv({ SHALL_UPDATE_ROOT: fx.root, SHALL_UPDATE_SOURCE_DIR: undefined }, async () => {
      const check = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: {} });
      assert.equal(check.status, 503);
      assert.equal(check.body.code, 'update_source_not_configured');
      // A root that exists but is not initialized is a raw engine result, never a fake success.
      const raw = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(raw.status, 200);
      assert.equal(raw.body.ok, true);
    });
    await withEnv({ SHALL_UPDATE_ROOT: join(fx.base, 'does-not-exist') }, async () => {
      const missingRoot = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(missingRoot.status, 200);
      assert.equal(missingRoot.body.ok, false);
      assert.equal(missingRoot.body.code, 'not_initialized');
    });
    await withEnv({ SHALL_UPDATE_ROOT: fx.root, SHALL_UPDATE_SOURCE_DIR: fx.source, SHALL_API_TOKEN: 'v65-updates-token' }, async () => {
      const noToken = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(noToken.status, 401);
      const status = await requestJson(rt.app, '/api/v1/updates/status', { headers: { authorization: 'Bearer v65-updates-token' } });
      assert.equal(status.status, 200);
      assert.equal(typeof status.body.activeTasks, 'number');
      const noTokenPlugin = await requestJson(rt.app, '/api/v1/plugins/catalog');
      assert.equal(noTokenPlugin.status, 401);
      const tokenPlugin = await requestJson(rt.app, '/api/v1/plugins/catalog', { headers: { 'x-shall-token': 'v65-updates-token' } });
      assert.equal(tokenPlugin.status, 200);
      const noTokenAction = await requestJson(rt.app, '/api/v1/plugins/git/action', { method: 'POST', body: { actionId: 'status' } });
      assert.equal(noTokenAction.status, 401);
      const selfAsserted = await requestJson(rt.app, '/api/v1/plugins/catalog', {
        headers: { authorization: 'Bearer v65-updates-token', 'x-shall-owner-id': 'self-asserted-owner' },
      });
      assert.equal(selfAsserted.status, 400);
      assert.equal(selfAsserted.body.code, 'principal/self-asserted-identity');
    });
    const evilHost = await rt.app.request('/api/v1/plugins/catalog', { headers: { host: 'evil.example' } });
    assert.equal(evilHost.status, 403);
    const crossSite = await rt.app.request('/api/v1/updates/preview', {
      method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: '{}',
    });
    assert.equal(crossSite.status, 403);
  } finally { rt.db.close(); }
});

test('V64 HTTP updates: check -> preview -> apply -> rollback -> channel use the real engine, a real activeTasks probe and server-only root/source configuration', async (t) => {
  const rt = runtime();
  const fx = buildUpdateFixture(t);
  const logs = [];
  const originalConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  const capture = (...args) => { logs.push(args.map((value) => { try { return typeof value === 'string' ? value : JSON.stringify(value); } catch { return String(value); } }).join(' ')); };
  console.log = capture; console.warn = capture; console.error = capture; console.info = capture; console.debug = capture;
  try {
    await withEnv({ SHALL_UPDATE_ROOT: fx.root, SHALL_UPDATE_SOURCE_DIR: fx.source, SHALL_PLUGIN_APPROVED_ROOTS: undefined }, async () => {
      const initial = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(initial.status, 200, initial.text);
      assert.equal(initial.headers.get('cache-control'), 'no-store');
      assert.equal(initial.body.ok, true);
      assert.equal(initial.body.version, '1.0.0');
      assert.equal(initial.body.channel, 'stable');
      assert.equal(initial.body.autoInstall, false);
      assert.equal(initial.body.activeTasks, 0);
      assert.ok(initial.body.stagedCandidates && initial.body.audit);

      // A candidate source outside the configured SHALL_UPDATE_SOURCE_DIR is refused.
      const outside = tempDir(t, 'shall-v65-outside-source-');
      const deniedSource = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: { sourceDir: outside } });
      assert.equal(deniedSource.status, 400);
      assert.equal(deniedSource.body.code, 'update_source_not_allowed');
      // Body root/source cannot retarget the engine; root stays configured.
      const requestedRoot = await requestJson(rt.app, '/api/v1/updates/status?root=' + encodeURIComponent(outside));
      assert.equal(requestedRoot.status, 200);
      assert.equal(requestedRoot.body.version, '1.0.0');

      const checked = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: {} });
      assert.equal(checked.status, 200, checked.text);
      assert.equal(checked.headers.get('cache-control'), 'no-store');
      assert.equal(checked.body.ok, true);
      assert.equal(checked.body.available, true);
      assert.equal(checked.body.candidateId.startsWith('1.1.0-'), true);
      assert.equal(checked.body.channel, 'stable');
      assert.equal(checked.body.autoInstall, false);
      assert.equal(checked.body.activeTasks, 0);
      const candidateId = checked.body.candidateId;
      // The configured source may also be passed explicitly (still only local).
      const checkedAgain = await requestJson(rt.app, '/api/v1/updates/check', { method: 'POST', body: { sourceDir: fx.source } });
      assert.equal(checkedAgain.status, 200, checkedAgain.text);
      assert.equal(checkedAgain.body.available, true);
      assert.equal(checkedAgain.body.candidateId, candidateId);

      const preview1 = await requestJson(rt.app, '/api/v1/updates/preview', { method: 'POST', body: { candidateId, activeTasks: 999 } });
      assert.equal(preview1.status, 200, preview1.text);
      assert.equal(preview1.body.ok, true, JSON.stringify(preview1.body));
      assert.equal(preview1.body.candidateId, candidateId);
      assert.equal(preview1.body.toVersion, '1.1.0');
      assert.equal(preview1.body.activeTasks, 0, 'the server-derived count is returned; the client count is ignored');
      assert.match(preview1.body.consent.token, /^[0-9a-f]{64}$/);
      assert.equal(preview1.body.consent.required, true);
      const token1 = preview1.body.consent.token;

      // Create three real active prompt_runs rows (running, queued, waiting)
      // plus two finished rows that must not count. Use the real HTTP project
      // route, then direct prompt rows so no scheduler/external work runs.
      const project = await requestJson(rt.app, '/api/v1/projects', { method: 'POST', body: { workspaceId: rt.bootstrap.workspaceId, name: 'V65 updates probe' } });
      assert.equal(project.status, 201, project.text);
      const projectId = project.body.project.id;
      const insertRun = rt.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status) VALUES (?, ?, ?, ?)');
      insertRun.run('pr-v65-queued', projectId, 'probe queued', 'queued');
      insertRun.run('pr-v65-running', projectId, 'probe running', 'running');
      insertRun.run('pr-v65-waiting', projectId, 'probe waiting', 'waiting');
      insertRun.run('pr-v65-completed', projectId, 'probe completed', 'completed');
      insertRun.run('pr-v65-failed', projectId, 'probe failed', 'failed');

      const busy = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(busy.status, 200);
      assert.equal(busy.body.activeTasks, 3);

      // A client-supplied activeTasks: 0 cannot bypass the real gate.
      const blockedPreview = await requestJson(rt.app, '/api/v1/updates/preview', { method: 'POST', body: { candidateId, activeTasks: 0 } });
      assert.equal(blockedPreview.status, 200, blockedPreview.text);
      assert.equal(blockedPreview.body.ok, false);
      assert.equal(blockedPreview.body.code, 'active_tasks_running');
      assert.equal(blockedPreview.body.activeTasks, 3);

      // apply with a stale consent token (token1 was invalidated by the new preview).
      const staleApply = await requestJson(rt.app, '/api/v1/updates/apply', { method: 'POST', body: { consentToken: token1, activeTasks: 0 } });
      assert.equal(staleApply.status, 200, staleApply.text);
      assert.equal(staleApply.body.ok, false);
      assert.ok(['consent_invalid', 'consent_required', 'active_tasks_running'].includes(staleApply.body.code), staleApply.body.code);
      assert.equal(existsSync(join(fx.root, 'app', 'lib', 'feature.js')), false);

      // Make the probe count 0 again, preview again and attempt apply with the
      // correct token while three runs are active: the real gate must block.
      rt.db.prepare("UPDATE prompt_runs SET status = 'completed' WHERE id IN ('pr-v65-queued','pr-v65-running','pr-v65-waiting')").run();
      const idle = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(idle.body.activeTasks, 0);
      const preview2 = await requestJson(rt.app, '/api/v1/updates/preview', { method: 'POST', body: { candidateId } });
      assert.equal(preview2.status, 200, preview2.text);
      assert.equal(preview2.body.ok, true, JSON.stringify(preview2.body));
      const token2 = preview2.body.consent.token;
      assert.notEqual(token2, token1);
      insertRun.run('pr-v65-run2-a', projectId, 'probe run 2', 'running');
      insertRun.run('pr-v65-run2-b', projectId, 'probe run 2', 'waiting');
      const applyBlocked = await requestJson(rt.app, '/api/v1/updates/apply', { method: 'POST', body: { consentToken: token2, activeTasks: 0 } });
      assert.equal(applyBlocked.status, 200, applyBlocked.text);
      assert.equal(applyBlocked.body.ok, false);
      assert.equal(applyBlocked.body.code, 'active_tasks_running');
      assert.equal(existsSync(join(fx.root, 'app', 'lib', 'feature.js')), false, 'blocked apply changed nothing');
      assert.equal(readFileSync(join(fx.root, 'data', 'owner.txt'), 'utf8'), OWNER_DATA);
      // The engine consumed the consent before that gate; prove the token is gone.
      const replay = await requestJson(rt.app, '/api/v1/updates/apply', { method: 'POST', body: { consentToken: token2 } });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.ok, false);
      assert.ok(['consent_required', 'consent_invalid'].includes(replay.body.code), replay.body.code);

      rt.db.prepare("UPDATE prompt_runs SET status = 'completed' WHERE id IN ('pr-v65-run2-a','pr-v65-run2-b')").run();
      const preview3 = await requestJson(rt.app, '/api/v1/updates/preview', { method: 'POST', body: { candidateId } });
      assert.equal(preview3.status, 200, preview3.text);
      assert.equal(preview3.body.ok, true, JSON.stringify(preview3.body));
      const token3 = preview3.body.consent.token;

      const wrongToken = 'b'.repeat(64);
      const wrong = await requestJson(rt.app, '/api/v1/updates/apply', { method: 'POST', body: { consentToken: wrongToken } });
      assert.equal(wrong.status, 200);
      assert.equal(wrong.body.ok, false);
      assert.equal(wrong.body.code, 'consent_invalid');
      assert.ok(!wrong.text.includes(token3), 'the real pending token is never echoed');

      const applied = await requestJson(rt.app, '/api/v1/updates/apply', { method: 'POST', body: { consentToken: token3, activeTasks: 0 } });
      assert.equal(applied.status, 200, applied.text);
      assert.equal(applied.headers.get('cache-control'), 'no-store');
      assert.equal(applied.body.ok, true, JSON.stringify(applied.body));
      assert.equal(applied.body.fromVersion, '1.0.0');
      assert.equal(applied.body.toVersion, '1.1.0');
      assert.equal(applied.body.dataPreserved, true);
      assert.equal(applied.body.autoInstall, false);
      assert.ok(!applied.text.includes(token3), 'apply response never echoes the consent token');
      assert.equal(readFileSync(join(fx.root, 'app', 'lib', 'feature.js'), 'utf8'), fx.feature);
      assert.equal(readFileSync(join(fx.root, 'data', 'owner.txt'), 'utf8'), OWNER_DATA);
      const afterApply = await requestJson(rt.app, '/api/v1/updates/status');
      assert.equal(afterApply.body.version, '1.1.0');
      assert.equal(afterApply.body.autoInstall, false);
      assert.ok(afterApply.body.backupId);

      const noConfirm = await requestJson(rt.app, '/api/v1/updates/rollback', { method: 'POST', body: {} });
      assert.equal(noConfirm.status, 200, noConfirm.text);
      assert.equal(noConfirm.body.ok, false);
      assert.equal(noConfirm.body.code, 'rollback_confirmation_required');
      assert.equal(readFileSync(join(fx.root, 'app', 'lib', 'feature.js'), 'utf8'), fx.feature, 'unconfirmed rollback changed nothing');

      const rolled = await requestJson(rt.app, '/api/v1/updates/rollback', { method: 'POST', body: { confirm: true } });
      assert.equal(rolled.status, 200, rolled.text);
      assert.equal(rolled.body.ok, true, JSON.stringify(rolled.body));
      assert.equal(rolled.body.autoInstall, false);
      assert.equal(readFileSync(join(fx.root, 'data', 'owner.txt'), 'utf8'), OWNER_DATA);
      assert.equal((await requestJson(rt.app, '/api/v1/updates/status')).body.version, '1.0.0');

      const badChannel = await requestJson(rt.app, '/api/v1/updates/channel', { method: 'POST', body: { channel: 'nightly' } });
      assert.equal(badChannel.status, 400);
      assert.equal(badChannel.body.code, 'invalid_channel');
      assert.equal((await requestJson(rt.app, '/api/v1/updates/status')).body.channel, 'stable');
      const channel = await requestJson(rt.app, '/api/v1/updates/channel', { method: 'POST', body: { channel: 'beta' } });
      assert.equal(channel.status, 200, channel.text);
      assert.equal(channel.body.ok, true);
      assert.equal(channel.body.changed, true);
      assert.equal(channel.body.channel, 'beta');
      assert.equal((await requestJson(rt.app, '/api/v1/updates/status')).body.channel, 'beta');

      // Malformed JSON is a 400 {error,code}, never a stack trace or token echo.
      const malformed = await rt.app.request('/api/v1/updates/apply', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad json',
      });
      assert.equal(malformed.status, 400);
      const malformedBody = await malformed.json();
      assert.equal(malformedBody.code, 'invalid_body');
      assert.equal(typeof malformedBody.error, 'string');

      const logsText = logs.join('\n');
      for (const secret of [token1, token2, token3, wrongToken, 'v65-updates-token']) {
        assert.ok(!logsText.includes(secret), 'no sensitive value was logged');
      }
    });
  } finally {
    Object.assign(console, originalConsole);
    rt.db.close();
  }
});
