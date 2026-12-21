import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import {
  KNOWN_AGENT_ADAPTERS, discoverInstalledAgents, mergeSelections, saveAgentSelections,
  listAgentInventory, setAgentEnabled, removeAgentRegistration, HandoffService,
} from '../src/discovery.js';

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'shall-discovery-'));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'claude'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  const toolDir = join(home, 'Library', 'Application Support', 'shall-control-center', 'tools', 'ollama');
  mkdirSync(toolDir, { recursive: true });
  writeFileSync(join(toolDir, 'ollama'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(toolDir, 'ollama'), 0o755);
  const app = join(home, 'Applications', 'DeepSeek Harness.app', 'Contents');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'Info.plist'), 'placeholder');
  return home;
}

function fakeRun(cmd, args) {
  if (cmd.endsWith('/claude')) {
    if (args[0] === '--version') return { ok: true, stdout: '2.1.0 (Claude Code)', stderr: '', exitCode: 0 };
    if (args[0] === 'auth') return { ok: true, stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 };
  }
  if (cmd.endsWith('/ollama')) return { ok: true, stdout: 'ollama version is 0.1.0', stderr: '', exitCode: 0 };
  if (cmd === 'plutil') return { ok: true, stdout: '0.3.0-rc.3', stderr: '', exitCode: 0 };
  return { ok: false, stdout: '', stderr: 'not found', exitCode: 127 };
}

async function discover() {
  const adapters = KNOWN_AGENT_ADAPTERS.filter((a) => ['deepseek', 'claude', 'ollama'].includes(a.key));
  const fetchImpl = async (url) => url.endsWith('/api/tags')
    ? { ok: true, json: async () => ({ models: [{ name: 'qwen3-coder:30b' }] }) }
    : { ok: false, json: async () => ({}) };
  return discoverInstalledAgents({ adapters, home: fakeHome(), env: { PATH: '' }, run: fakeRun, fetchImpl });
}

test('read-only discovery finds installed agents, rejects missing ones, and empty PATH tools still resolve from configured dirs', async () => {
  const items = await discover();
  const by = Object.fromEntries(items.map((a) => [a.key, a]));
  assert.equal(by.deepseek.installed, true);
  assert.equal(by.deepseek.version, '0.3.0-rc.3');
  assert.equal(by.deepseek.healthStatus, 'handoff_ready');
  assert.deepEqual(by.deepseek.executionModes, ['handoff']);
  assert.equal(by.deepseek.selected, false);
  assert.equal(by.deepseek.enabled, false);
  assert.equal(by.claude.installed, true);
  assert.equal(by.claude.authStatus, 'authenticated');
  assert.equal(by.claude.healthStatus, 'available');
  assert.equal(by.ollama.installed, true);
  assert.equal(by.ollama.runtimeStatus, 'running');
  assert.deepEqual(by.ollama.availableModels, ['qwen3-coder:30b']);
  assert.equal(by.ollama.authStatus, 'not_required');
});

test('checkbox selections persist across reads; unselected agents are never auto-enabled', async () => {
  const db = openStore(':memory:'); migrate(db);
  const items = await discover();
  const saved = saveAgentSelections(db, ['deepseek', 'claude'], items);
  const by = Object.fromEntries(saved.map((a) => [a.key, a]));
  assert.equal(by.deepseek.selected, true); assert.equal(by.deepseek.enabled, true);
  assert.equal(by.claude.selected, true); assert.equal(by.claude.enabled, true);
  assert.equal(by.ollama.selected, false); assert.equal(by.ollama.enabled, false);
  const liveAgain = await discover();
  const merged = Object.fromEntries(mergeSelections(db, liveAgain).map((a) => [a.key, a]));
  assert.equal(merged.deepseek.selected, true);
  assert.equal(merged.ollama.enabled, false);
  assert.equal(listAgentInventory(db).length, 3);
  assert.throws(() => saveAgentSelections(db, ['not-installed'], liveAgain), /unknown discovered agent/);
  assert.throws(() => setAgentEnabled(db, 'ollama', true), /not ready|select and save/);
  const saved2 = saveAgentSelections(db, ['claude'], liveAgain);
  assert.equal(saved2.find((a) => a.key === 'deepseek').enabled, false);
  const disabled = setAgentEnabled(db, 'claude', false);
  assert.equal(disabled.enabled, false);
  assert.equal(removeAgentRegistration(db, 'claude').removed, true);
  assert.equal(listAgentInventory(db).length, 2);
});

test('DeepSeek handoff is explicit, project-scoped, supports result import, and never claims automation', async () => {
  const db = openStore(':memory:'); migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','p','P')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Alpha','greenfield')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Beta','greenfield')").run();
  const items = await discover();
  saveAgentSelections(db, ['deepseek'], items);
  const svc = new HandoffService(db);
  assert.throws(() => svc.create({ projectId: 'missing', promptText: 'x' }), /not found/);
  assert.throws(() => svc.create({ projectId: 'p1', promptText: ' ' }), /promptText is required/);
  const h = svc.create({ projectId: 'p1', promptText: 'Review the architecture and propose next steps.' });
  assert.equal(h.status, 'ready');
  assert.equal(h.projectId, 'p1');
  assert.equal(h.package.project.id, 'p1');
  assert.match(h.package.instructions.join(' '), /Automated execution is not claimed/);
  assert.equal(svc.list('p2').length, 0);
  assert.equal(svc.get(h.id, 'p2'), null);
  assert.throws(() => svc.importResult(h.id, { projectId: 'p2', resultText: 'leak' }), /not found in the explicit project/);
  const imported = svc.importResult(h.id, { projectId: 'p1', resultText: 'Architecture review result.' });
  assert.equal(imported.status, 'imported');
  assert.equal(imported.resultText, 'Architecture review result.');
  assert.throws(() => svc.cancel(h.id, 'p1'), /cannot cancel/);
  const h2 = svc.create({ projectId: 'p2', promptText: 'Other task' });
  assert.equal(svc.cancel(h2.id, 'p2').status, 'cancelled');
  assert.throws(() => svc.importResult(h2.id, { projectId: 'p2', resultText: 'late result' }), /cancelled/);
});
