import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { KNOWN_AGENT_ADAPTERS } from '@shall/shall-providers/discovery';

function home() {
  const h = mkdtempSync(join(tmpdir(), 'shall-app-agents-'));
  mkdirSync(join(h, '.local', 'bin'), { recursive: true });
  writeFileSync(join(h, '.local', 'bin', 'claude'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(h, '.local', 'bin', 'claude'), 0o755);
  const contents = join(h, 'Applications', 'DeepSeek Harness.app', 'Contents');
  mkdirSync(contents, { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), 'placeholder');
  return h;
}

function fakeRun(cmd, args) {
  if (cmd.endsWith('/claude')) return args[0] === '--version'
    ? { ok: true, stdout: '2.1.0 (Claude Code)', stderr: '' }
    : { ok: true, stdout: '{"loggedIn":true}', stderr: '' };
  if (cmd === 'plutil') return { ok: true, stdout: '0.3.0-rc.3', stderr: '' };
  return { ok: false, stdout: '', stderr: 'not found' };
}

const adapters = KNOWN_AGENT_ADAPTERS.filter((a) => ['deepseek', 'claude'].includes(a.key));
const discoveryOptions = { adapters, home: home(), env: { PATH: '' }, run: fakeRun };

function boot(opts = {}) {
  return createApp({
    dbPath: ':memory:', discoveryOptions, openProvider: async () => ({ opened: true, provider: 'deepseek' }),
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15 }, ...opts,
  });
}

async function json(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method, headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { res, data: await res.json().catch(() => null) };
}

test('agent onboarding: read-only discovery, checkbox save, immediate verification, restart persistence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-restart-agents-'));
  const dbPath = join(dir, 'app.sqlite');
  const opts = { dbPath, dataDir: dir, discoveryOptions };
  const a = boot(opts);
  const discovered = await json(a.app, '/api/v1/agent-integrations/discover');
  assert.equal(discovered.res.status, 200);
  assert.equal(discovered.data.readOnly, true);
  assert.equal(discovered.data.agents.length, 2);
  assert.ok(discovered.data.agents.every((x) => x.selected === false && x.enabled === false));
  assert.equal(a.db.prepare('SELECT COUNT(*) c FROM agent_integrations').get().c, 0, 'GET discover must not persist or enable');
  const saved = await json(a.app, '/api/v1/agent-integrations/save', { method: 'POST', body: { selected: ['deepseek'] } });
  assert.equal(saved.res.status, 200);
  assert.equal(saved.data.summary.selected, 1);
  assert.equal(saved.data.summary.enabled, 1);
  assert.equal(saved.data.agents.find((x) => x.key === 'deepseek').enabled, true);
  assert.equal(saved.data.agents.find((x) => x.key === 'claude').selected, false);
  assert.equal(saved.data.agents.find((x) => x.key === 'deepseek').healthStatus, 'handoff_ready');
  await a.scheduler.stop({ timeoutMs: 100 });
  a.db.close();

  const b = boot(opts);
  const persisted = await json(b.app, '/api/v1/agent-integrations');
  assert.equal(persisted.data.agents.find((x) => x.key === 'deepseek').selected, true);
  assert.equal(persisted.data.agents.find((x) => x.key === 'deepseek').enabled, true);
  const testClaude = await json(b.app, '/api/v1/agent-integrations/claude/test', { method: 'POST', body: {} });
  assert.equal(testClaude.res.status, 200);
  assert.equal(testClaude.data.agent.authStatus, 'authenticated');
  const enableUnselected = await json(b.app, '/api/v1/agent-integrations/claude/enable', { method: 'POST', body: {} });
  assert.equal(enableUnselected.res.status, 409);
  const disabled = await json(b.app, '/api/v1/agent-integrations/deepseek/disable', { method: 'POST', body: {} });
  assert.equal(disabled.data.agent.enabled, false);
  const removed = await json(b.app, '/api/v1/agent-integrations/claude', { method: 'DELETE' });
  assert.equal(removed.data.removed, true);
  await b.scheduler.stop({ timeoutMs: 100 });
});

test('DeepSeek handoff API: structured package, explicit open action, scoped listing/import/cancel', async () => {
  const { app, scheduler, bootstrap } = boot();
  const a = (await json(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Handoff A' } })).data.project;
  const b = (await json(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Handoff B' } })).data.project;
  const created = await json(app, '/api/v1/handoffs', {
    method: 'POST', body: { projectId: a.id, promptText: 'Assess the proposed module boundaries and list risks.' },
  });
  assert.equal(created.res.status, 201);
  assert.equal(created.data.status, 'ready');
  assert.equal(created.data.agentKey, 'deepseek');
  assert.equal(created.data.package.format, 'shall-handoff-v1');
  assert.equal(created.data.package.project.id, a.id);
  assert.match(created.data.package.instructions.join(' '), /Automated execution is not claimed/);
  // Scoped listing: B never sees A's handoff.
  assert.equal((await json(app, `/api/v1/handoffs?projectId=${b.id}`)).data.handoffs.length, 0);
  assert.equal((await json(app, `/api/v1/handoffs/${created.data.id}?projectId=${b.id}`)).res.status, 404);
  const opened = await json(app, `/api/v1/handoffs/${created.data.id}/open`, { method: 'POST', body: { projectId: a.id } });
  assert.equal(opened.data.opened, true);
  const wrongImport = await json(app, `/api/v1/handoffs/${created.data.id}/import`, {
    method: 'POST', body: { projectId: b.id, resultText: 'should fail' },
  });
  assert.equal(wrongImport.res.status, 404);
  const imported = await json(app, `/api/v1/handoffs/${created.data.id}/import`, {
    method: 'POST', body: { projectId: a.id, resultText: 'Boundaries are coherent. Risks: shared migrations, ownership gaps.' },
  });
  assert.equal(imported.res.status, 200);
  assert.equal(imported.data.status, 'imported');
  assert.match(imported.data.resultText, /shared migrations/);
  const second = await json(app, '/api/v1/handoffs', { method: 'POST', body: { projectId: b.id, promptText: 'Cancel me' } });
  const cancelled = await json(app, `/api/v1/handoffs/${second.data.id}/cancel`, { method: 'POST', body: { projectId: b.id } });
  assert.equal(cancelled.data.status, 'cancelled');
  await scheduler.stop({ timeoutMs: 100 });
});
