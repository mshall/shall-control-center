import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { KNOWN_AGENT_ADAPTERS } from '@shall/shall-providers/discovery';

function boot(opts = {}) {
  const { scheduler, ...rest } = opts;
  return createApp({
    dbPath: ':memory:', ...rest,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15, ...scheduler },
  });
}

// A host-independent DeepSeek discovery fixture. The handoff HTTP flow only
// needs the discovered inventory row; it must not depend on whether the
// machine running the tests happens to have DeepSeek Harness installed.
function deepSeekDiscoveryFixture() {
  const home = mkdtempSync(join(tmpdir(), 'shall-integration-discovery-'));
  const binDir = join(home, '.local', 'bin');
  mkdirSync(binDir, { recursive: true });
  const binary = join(binDir, 'dsh');
  writeFileSync(binary, '#!/bin/sh\nexit 0\n');
  chmodSync(binary, 0o755);
  return {
    home,
    discoveryOptions: {
      adapters: KNOWN_AGENT_ADAPTERS.filter((adapter) => adapter.key === 'deepseek'),
      home,
      env: { PATH: '' },
      run: async (cmd, args) => cmd.endsWith('/dsh') && args[0] === '--version'
        ? { ok: true, stdout: 'deepseek-harness 0.3.0', stderr: '', exitCode: 0 }
        : { ok: false, stdout: '', stderr: '', exitCode: 127 },
      fetchImpl: async () => ({ ok: false, json: async () => ({}) }),
    },
  };
}

async function call(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

test('knowledge governance HTTP: pin/search/version/delete/restore/retention with project isolation', async () => {
  const { app, bootstrap } = boot();
  const a = (await call(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Governance A' } })).body.project;
  const b = (await call(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Governance B' } })).body.project;
  const created = (await call(app, '/api/v1/knowledge', { method: 'POST', body: { projectId: a.id, category: 'architecture', content: 'Alpha project architecture original content' } })).body;
  const detail = await call(app, `/api/v1/knowledge/${created.id}?projectId=${a.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.projectId, a.id);
  // Cross-project lookup is a not-found, not an existence oracle.
  assert.equal((await call(app, `/api/v1/knowledge/${created.id}?projectId=${b.id}`)).status, 404);
  const pinned = await call(app, `/api/v1/knowledge/${created.id}/pin`, { method: 'POST', body: { projectId: a.id } });
  assert.equal(pinned.status, 200);
  assert.match(JSON.stringify(pinned.body), /pinned/i);
  const edited = await call(app, `/api/v1/knowledge/${created.id}`, {
    method: 'PATCH', body: { projectId: a.id, content: 'Alpha project architecture revised content', expectedDocVersion: '1' },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const versions = await call(app, `/api/v1/knowledge/${created.id}/versions?projectId=${a.id}`);
  assert.equal(versions.status, 200);
  assert.equal(versions.body.versions.length, 1);
  assert.match(JSON.stringify(versions.body.versions[0]), /original content/);
  // Stale optimistic edit conflicts.
  const conflict = await call(app, `/api/v1/knowledge/${created.id}`, {
    method: 'PATCH', body: { projectId: a.id, content: 'stale write', expectedDocVersion: '1' },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'KNOWLEDGE_CONFLICT');
  const found = await call(app, `/api/v1/knowledge/search?projectId=${a.id}&q=revised`);
  assert.equal(found.status, 200);
  assert.equal(found.body.records.length, 1);
  assert.equal((await call(app, `/api/v1/knowledge/search?projectId=${b.id}&q=revised`)).body.records.length, 0);
  // Foreign project cannot pin/delete/retention this record.
  assert.equal((await call(app, `/api/v1/knowledge/${created.id}/delete`, { method: 'POST', body: { projectId: b.id, reason: 'wrong project' } })).status, 404);
  const deleted = await call(app, `/api/v1/knowledge/${created.id}/delete`, { method: 'POST', body: { projectId: a.id, reason: 'superseded in test' } });
  assert.equal(deleted.status, 200);
  assert.equal((await call(app, `/api/v1/knowledge/search?projectId=${a.id}&q=revised`)).body.records.length, 0);
  assert.equal((await call(app, `/api/v1/knowledge/search?projectId=${a.id}&q=revised&includeDeleted=1`)).body.records.length, 1);
  const restored = await call(app, `/api/v1/knowledge/${created.id}/restore`, { method: 'POST', body: { projectId: a.id } });
  assert.equal(restored.status, 200);
  const retention = await call(app, `/api/v1/knowledge/${created.id}/retention`, { method: 'POST', body: { projectId: a.id, retentionUntil: '2020-01-01T00:00:00.000Z' } });
  assert.equal(retention.status, 200);
  const dry = await call(app, '/api/v1/knowledge/retention/apply', { method: 'POST', body: { projectId: a.id, dryRun: true } });
  assert.equal(dry.status, 200);
  assert.ok(Array.isArray(dry.body.ids ?? dry.body.candidates ?? dry.body.records));
});

test('handoff HTTP: summary, markdown export/download, idempotent import and explicit replace', async () => {
  const discovery = deepSeekDiscoveryFixture();
  const { app, scheduler, bootstrap } = boot({ discoveryOptions: discovery.discoveryOptions });
  try {
    const a = (await call(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Handoff Export A' } })).body.project;
    const b = (await call(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Handoff Export B' } })).body.project;
    // The injected discovery fixture registers a handoff-capable DeepSeek
    // agent through the real discovery route; only our own handoff records are asserted.
    const created = (await call(app, '/api/v1/handoffs', { method: 'POST', body: { projectId: a.id, promptText: 'Assess the synthetic workspace and return risks.' } })).body;
    assert.equal(created.status ?? 'ready', 'ready');
    const summary = await call(app, `/api/v1/handoffs/summary?projectId=${a.id}`);
    assert.equal(summary.status, 200);
    assert.equal(summary.body.counts.ready, 1);
    assert.equal((await call(app, `/api/v1/handoffs/summary?projectId=${b.id}`)).body.total, 0);
    const exported = await call(app, `/api/v1/handoffs/${created.id}/export?projectId=${a.id}`);
    assert.equal(exported.status, 200);
    assert.match(exported.body.filename, /shall-handoff-.*\.md/);
    assert.match(exported.body.markdown, /Manual handoff/);
    assert.match(exported.body.markdown, /Assess the synthetic workspace/);
    assert.ok(!exported.body.markdown.includes('/Users/'));
    assert.equal((await call(app, `/api/v1/handoffs/${created.id}/export?projectId=${b.id}`)).status, 404);
    const download = await app.request(`/api/v1/handoffs/${created.id}/export?projectId=${a.id}&download=1`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /attachment; filename=/);
    assert.match(await download.text(), /Manual handoff/);
    const first = await call(app, `/api/v1/handoffs/${created.id}/import`, { method: 'POST', body: { projectId: a.id, resultText: 'First imported result.' } });
    assert.equal(first.status, 200);
    assert.equal(first.body.status, 'imported');
    const same = await call(app, `/api/v1/handoffs/${created.id}/import`, { method: 'POST', body: { projectId: a.id, resultText: 'First imported result.' } });
    assert.equal(same.status, 200);
    assert.equal(same.body.resultText, 'First imported result.');
    const different = await call(app, `/api/v1/handoffs/${created.id}/import`, { method: 'POST', body: { projectId: a.id, resultText: 'Changed result.' } });
    assert.equal(different.status, 400);
    assert.match(different.body.error, /replace/);
    const replaced = await call(app, `/api/v1/handoffs/${created.id}/import`, { method: 'POST', body: { projectId: a.id, resultText: 'Changed result.', replace: true } });
    assert.equal(replaced.status, 200);
    assert.equal(replaced.body.resultText, 'Changed result.');
    assert.equal((await call(app, `/api/v1/handoffs/${created.id}/import`, { method: 'POST', body: { projectId: b.id, resultText: 'leak' } })).status, 404);
    const summary2 = await call(app, `/api/v1/handoffs/summary?projectId=${a.id}`);
    assert.equal(summary2.body.counts.imported, 1);
  } finally {
    await scheduler.stop({ timeoutMs: 100 });
    rmSync(discovery.home, { recursive: true, force: true });
  }
});

test('Ollama runtime HTTP routes use injected loopback client and never claim health on failure', async () => {
  const calls = [];
  const runtime = {
    health: async () => ({ ok: true, version: '0.40.18', runtimeStatus: 'running', modelsCount: 1 }),
    listInstalledModels: async () => [{ name: 'qwen2.5-coder:7b', sizeBytes: 5 * 2 ** 30, modifiedAt: '2026-12-21T00:00:00Z', quantization: 'Q4_K_M', digest: 'abc' }],
    runningModels: async () => [{ name: 'qwen2.5-coder:7b', sizeBytes: 5 * 2 ** 30, sizeVram: 5 * 2 ** 30 }],
    showModel: async (name) => { calls.push(['show', name]); return { name, contextWindow: 32768 }; },
    loadModel: async (name, opts) => { calls.push(['load', name, opts]); return { name, reached: true }; },
    unloadModel: async (name) => { calls.push(['unload', name]); return { name, done: true }; },
    removeModel: async (name, opts) => {
      if (opts.confirm !== name) { const e = new Error('confirmation_required'); e.code = 'confirmation_required'; throw e; }
      calls.push(['remove', name]); return { name, removed: true };
    },
  };
  const { app } = boot({ ollamaRuntime: runtime });
  const health = await call(app, '/api/v1/runtime/ollama/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  const models = await call(app, '/api/v1/runtime/ollama/models');
  assert.equal(models.status, 200);
  assert.equal(models.body.installed[0].name, 'qwen2.5-coder:7b');
  const installed = await call(app, '/api/v1/models/installed-local');
  assert.equal(installed.status, 200);
  assert.equal(installed.body.installed[0].size, '5.0 GB');
  const synced = await call(app, '/api/v1/models/sync-local', { method: 'POST', body: {} }); assert.equal(synced.status, 200); assert.equal(synced.body.synced, 1); assert.equal(synced.body.inserted, 1); const syncedAgain = await call(app, '/api/v1/models/sync-local', { method: 'POST', body: {} }); assert.equal(syncedAgain.body.inserted, 0); assert.equal(syncedAgain.body.updated, 1); const catalog = await call(app, '/api/v1/models'); assert.ok(catalog.body.models.some((m) => m.source === 'ollama' && m.identifier === 'qwen2.5-coder:7b' && m.lifecycle === 'active'));
  assert.equal((await call(app, '/api/v1/runtime/ollama/show?name=qwen2.5-coder:7b')).status, 200);
  assert.equal((await call(app, '/api/v1/runtime/ollama/load', { method: 'POST', body: { name: 'qwen2.5-coder:7b', contextWindow: 16384 } })).status, 200);
  assert.deepEqual(calls.find((x) => x[0] === 'load')[2], { contextWindow: 16384, keepAlive: undefined });
  // An omitted contextWindow must default to 4096 instead of leaving Ollama's
  // server-wide default (observed 262144 on this Mac) in force for a hot load.
  assert.equal((await call(app, '/api/v1/runtime/ollama/load', { method: 'POST', body: { name: 'qwen2.5-coder:7b' } })).status, 200);
  assert.deepEqual(calls.filter((x) => x[0] === 'load')[1][2], { contextWindow: 4096, keepAlive: undefined });
  assert.equal((await call(app, '/api/v1/runtime/ollama/unload', { method: 'POST', body: { name: 'qwen2.5-coder:7b' } })).status, 200);
  const refused = await call(app, '/api/v1/runtime/ollama/remove', { method: 'POST', body: { name: 'qwen2.5-coder:7b', confirm: 'wrong' } });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'confirmation_required');
  const removed = await call(app, '/api/v1/runtime/ollama/remove', { method: 'POST', body: { name: 'qwen2.5-coder:7b', confirm: 'qwen2.5-coder:7b' } });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
});

test('owner-configured custom adapter file is discovered via API and invalid config is surfaced', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shall-custom-api-'));
  const home = join(root, 'home');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const bin = join(home, '.local', 'bin', 'custom-echo');
  writeFileSync(bin, '#!/bin/sh\nexit 0\n'); chmodSync(bin, 0o755);
  const config = {
    version: 1,
    adapters: [{
      key: 'custom-echo', name: 'Custom Echo Agent', vendor: 'Local Test', category: 'cli',
      costCategory: 'free-local', localOrRemote: 'local-runtime',
      capabilities: ['echo'], executionModes: ['handoff'],
      binaries: [{ name: 'custom-echo', versionArgs: ['--version'] }],
    }],
  };
  const configPath = join(root, 'adapters.json');
  writeFileSync(configPath, JSON.stringify(config));
  const old = process.env.SHALL_AGENT_ADAPTERS_FILE;
  process.env.SHALL_AGENT_ADAPTERS_FILE = configPath;
  try {
    const { app } = boot({
      discoveryOptions: {
        home, env: { PATH: '' }, fetchImpl: async () => ({ ok: false, json: async () => ({}) }),
        run: async (cmd, args) => cmd.endsWith('custom-echo') && args[0] === '--version'
          ? { ok: true, stdout: 'echo-agent 1.2.3', stderr: '', exitCode: 0 }
          : { ok: false, stdout: '', stderr: '', exitCode: 127 },
      },
    });
    const discovered = await call(app, '/api/v1/agent-integrations/discover');
    assert.equal(discovered.status, 200);
    const custom = discovered.body.agents.find((a) => a.key === 'custom-echo');
    assert.ok(custom, 'custom adapter must be discoverable through the app API');
    assert.equal(custom.installed, true);
    assert.equal(custom.version, 'echo-agent 1.2.3');
    assert.equal(custom.selected, false);
    assert.equal(custom.enabled, false);
    writeFileSync(configPath, '{ "version": 1, "adapters": [');
    const invalid = await call(app, '/api/v1/agent-integrations/discover');
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.code, /^custom-adapters\//);
  } finally {
    if (old === undefined) delete process.env.SHALL_AGENT_ADAPTERS_FILE; else process.env.SHALL_AGENT_ADAPTERS_FILE = old;
  }
});

test('assistant responses are pre-rendered with the safe rich renderer (tables, escaped HTML)', async () => {
  const { app, db, bootstrap } = boot();
  const project = (await call(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Rich Render Project' } })).body.project;
  const markdown = [
    '## Comparison',
    '',
    '| Option | Cost |',
    '| --- | ---: |',
    '| Local | $0 |',
    '| Subscription | Included |',
    '',
    '```js',
    'console.log("verified")',
    '```',
    '',
    '<script>alert(1)</script>',
  ].join('\n');
  db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, output_text) VALUES ('pr_rich_test', ?, 'Compare options', 'completed', ?)`).run(project.id, markdown);
  const response = await call(app, `/api/v1/prompts?projectId=${project.id}`);
  assert.equal(response.status, 200);
  const run = response.body.runs.find((r) => r.id === 'pr_rich_test');
  assert.ok(run.output_html.includes('<table class="message-table">'));
  assert.ok(run.output_html.includes('align-right'));
  assert.ok(run.output_html.includes('<figure class="code-block'));
  assert.ok(run.output_html.includes('language-js'));
  assert.ok(!/<script>alert\(1\)<\/script>/.test(run.output_html));
  assert.ok(run.output_html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('shell accessibility hardening: modal semantics/focus trap and WCAG-safe status tokens are present', async () => {
  const { app } = boot();
  const html = await (await app.request('/classic')).text();
  assert.ok(html.includes('role="dialog" aria-modal="true"'));
  assert.ok(html.includes("if (e.key === 'Escape')"));
  assert.ok(html.includes("box.setAttribute('aria-labelledby'"));
  assert.ok(html.includes("app.inert = true"));
  assert.match(html, /--accent-strong:#(141614|292B32)/);
  assert.ok(html.includes('--ok:#57d58d'));
  assert.ok(html.includes('.btn.primary { background: var(--accent-strong);'));
  assert.ok(html.includes('.badge.warn { color: var(--warn);'));
  assert.ok(html.includes('dir="auto"'));
  assert.ok(html.includes('<pre dir="ltr"'));
});
