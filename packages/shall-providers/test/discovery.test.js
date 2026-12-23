import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import {
  KNOWN_AGENT_ADAPTERS, discoverInstalledAgents, mergeSelections, saveAgentSelections,
  listAgentInventory, setAgentEnabled, removeAgentRegistration, HandoffService,
  HANDOFF_EXPORT_MAX_BYTES,
} from '../src/discovery.js';

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'shall-discovery-'));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'claude'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  // DeepSeek is detected from its documented `dsh` binary on every platform.
  // The .app bundle fixture remains for macOS plutil coverage, but the binary
  // keeps discovery deterministic on hosts without macOS tools.
  writeFileSync(join(home, '.local', 'bin', 'dsh'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(home, '.local', 'bin', 'dsh'), 0o755);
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
  if (cmd.endsWith('/dsh')) return { ok: true, stdout: '0.3.0-rc.3', stderr: '', exitCode: 0 };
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

function seedHandoffDb(projectName = 'Alpha') {
  const db = openStore(':memory:'); migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','p','P')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Workspace One')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind, repo_path) VALUES ('p1','w1',?, 'greenfield', '/Users/example/private/alpha-repo')").run(projectName);
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind, repo_path) VALUES ('p2','w1',?, 'greenfield', '/Users/example/private/beta-repo')").run('Beta');
  db.prepare("INSERT INTO agent_integrations (agent_key, display_name, vendor, installed) VALUES ('deepseek','DeepSeek Harness','DeepSeek',1)").run();
  return db;
}

// Returns the bodies of the generated top-level fenced code blocks. The
// exporter picks a fence longer than every backtick run in the body, so the
// first line equal to the opening fence always closes it.
function fencedBlocks(markdown) {
  const blocks = [];
  let open = null;
  let body = [];
  for (const line of markdown.split('\n')) {
    if (open === null) {
      const match = /^(`{3,})$/.exec(line);
      if (match) { open = match[1]; body = []; }
    } else if (line === open) {
      blocks.push(body.join('\n'));
      open = null;
    } else {
      body.push(line);
    }
  }
  assert.equal(open, null, 'every generated fenced block must be closed');
  return blocks;
}

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

test('handoff Markdown export is project-scoped, complete, path-free, fence-safe and hash-addressed', () => {
  const db = seedHandoffDb('Alpha `ops`\n## injected');
  const svc = new HandoffService(db);
  const task = [
    'Review the architecture.',
    '```js',
    'const fence = "```";',
    '```',
    'Also include a ```` four-backtick run and <script>alert(1)</script> & a | pipe.',
    'Unicode: café — 漢字.',
  ].join('\n');
  const h = svc.create({ projectId: 'p1', promptText: task, mode: 'execute' });

  assert.throws(() => svc.exportMarkdown(h.id), /projectId is required to export a handoff/);
  assert.throws(() => svc.exportMarkdown(h.id, { projectId: 'p2' }), /not found in the explicit project/);
  assert.throws(() => svc.exportMarkdown('ho_missing', { projectId: 'p1' }), /not found in the explicit project/);

  const auditBefore = db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n;
  const ready = svc.exportMarkdown(h.id, { projectId: 'p1' });
  assert.equal(ready.filename, `shall-handoff-${h.id}.md`);
  assert.equal(ready.mime, 'text/markdown; charset=utf-8');
  assert.equal(ready.bytes, Buffer.byteLength(ready.markdown, 'utf8'));
  assert.ok(ready.bytes > ready.markdown.length, 'bytes must count UTF-8 output, not characters');
  assert.equal(ready.sha256, sha256(ready.markdown));
  assert.match(ready.sha256, /^[0-9a-f]{64}$/);

  const md = ready.markdown;
  assert.ok(md.startsWith(`# Manual handoff — \`${h.id}\``));
  assert.match(md, /Manual handoff — no automation/);
  assert.match(md, /does not claim automated access/);
  assert.match(md, /Automated execution is not claimed for this handoff/);
  assert.ok(md.includes('- **Format:** `shall-handoff-v1`'));
  assert.ok(md.includes('- **Status:** `ready`'));
  assert.ok(md.includes('- **Provider:** `deepseek`'));
  assert.ok(md.includes('- **Mode:** `execute`'));
  assert.ok(md.includes('- **Project id:** `p1`'));
  assert.ok(md.includes('- **Project name:** ``Alpha `ops` ## injected``'));
  assert.ok(md.split('\n').every((line) => line !== '## injected'), 'stored project name must not open a new heading');
  assert.ok(md.includes(`- **Created at:** \`${h.createdAt}\``));
  assert.ok(md.includes(`- **Updated at:** \`${h.updatedAt}\``));
  assert.ok(md.includes('- **Imported at:** not imported'));
  assert.ok(md.includes('No result has been imported for this handoff.'));
  for (const instruction of h.package.instructions) assert.ok(md.includes(instruction));
  assert.ok(md.includes('Include only information the provider is authorized to receive.'));
  assert.ok(!md.includes('/Users/'), 'export must not leak filesystem or user paths');
  assert.ok(!md.includes('alpha-repo'));
  assert.ok(!md.includes('repo_path'));
  assert.deepEqual(fencedBlocks(md), [task, h.package.scopeWarning]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n, auditBefore, 'export is read-only');
  assert.deepEqual(svc.exportMarkdown(h.id, { projectId: 'p1' }), ready, 'unchanged record exports deterministically');

  const resultText = 'Architecture review.\n```\nconst ok = true;\n```\nEnding with ```` four backticks and <script>alert(1)</script>.';
  const imported = svc.importResult(h.id, { projectId: 'p1', resultText });
  const after = svc.exportMarkdown(h.id, { projectId: 'p1' });
  assert.notEqual(after.sha256, ready.sha256);
  assert.equal(after.sha256, sha256(after.markdown));
  assert.equal(after.bytes, Buffer.byteLength(after.markdown, 'utf8'));
  assert.ok(after.markdown.includes('- **Status:** `imported`'));
  assert.ok(after.markdown.includes(`- **Imported at:** \`${imported.importedAt}\``));
  assert.ok(after.markdown.includes('owner-imported result'));
  assert.ok(!after.markdown.includes('/Users/'));
  assert.deepEqual(fencedBlocks(after.markdown), [task, h.package.scopeWarning, resultText]);

  const cancelled = svc.create({ projectId: 'p1', promptText: 'Cancelled task' });
  svc.cancel(cancelled.id, 'p1');
  const cancelledExport = svc.exportMarkdown(cancelled.id, { projectId: 'p1' });
  assert.ok(cancelledExport.markdown.includes('- **Status:** `cancelled`'));
  assert.ok(cancelledExport.markdown.includes('No result has been imported for this handoff.'));
  assert.deepEqual(fencedBlocks(cancelledExport.markdown), ['Cancelled task', h.package.scopeWarning]);
});

test('handoff summary is project-scoped, counts every status and reports only stored timestamps', () => {
  const db = seedHandoffDb();
  const svc = new HandoffService(db);
  const empty = { projectId: 'p1', total: 0, counts: { ready: 0, imported: 0, cancelled: 0 }, latest: { createdAt: null, updatedAt: null, importedAt: null } };
  assert.deepEqual(svc.summary('p1'), empty);
  assert.throws(() => svc.summary(), /projectId is required for a handoff summary/);

  const ready = svc.create({ projectId: 'p1', promptText: 'Ready task' });
  const imported = svc.create({ projectId: 'p1', promptText: 'Imported task' });
  svc.importResult(imported.id, { projectId: 'p1', resultText: 'Done' });
  const cancelled = svc.create({ projectId: 'p1', promptText: 'Cancelled task' });
  svc.cancel(cancelled.id, 'p1');
  const other = svc.create({ projectId: 'p2', promptText: 'Other project task' });
  svc.importResult(other.id, { projectId: 'p2', resultText: 'Other done' });

  // Pin timestamps so "latest" is deterministic and project boundaries are visible.
  db.prepare('UPDATE agent_handoffs SET created_at = ?, updated_at = ? WHERE id = ?')
    .run('2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z', ready.id);
  db.prepare('UPDATE agent_handoffs SET created_at = ?, updated_at = ?, imported_at = ? WHERE id = ?')
    .run('2026-01-02T00:00:00.000Z', '2026-01-05T00:00:00.000Z', '2026-01-04T00:00:00.000Z', imported.id);
  db.prepare('UPDATE agent_handoffs SET created_at = ?, updated_at = ? WHERE id = ?')
    .run('2026-01-01T12:00:00.000Z', '2026-01-06T00:00:00.000Z', cancelled.id);
  db.prepare('UPDATE agent_handoffs SET created_at = ?, updated_at = ?, imported_at = ? WHERE id = ?')
    .run('2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z', '2026-02-03T00:00:00.000Z', other.id);

  const auditBefore = db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n;
  assert.deepEqual(svc.summary('p1'), {
    projectId: 'p1', total: 3,
    counts: { ready: 1, imported: 1, cancelled: 1 },
    latest: {
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-06T00:00:00.000Z',
      importedAt: '2026-01-04T00:00:00.000Z',
    },
  });
  assert.deepEqual(svc.summary('p2'), {
    projectId: 'p2', total: 1,
    counts: { ready: 0, imported: 1, cancelled: 0 },
    latest: {
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
      importedAt: '2026-02-03T00:00:00.000Z',
    },
  });
  assert.deepEqual(svc.summary('missing'), {
    projectId: 'missing', total: 0,
    counts: { ready: 0, imported: 0, cancelled: 0 },
    latest: { createdAt: null, updatedAt: null, importedAt: null },
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n, auditBefore, 'summary is read-only');

  // Summary aggregates all rows; list() intentionally stops at 100.
  for (let i = 0; i < 101; i += 1) svc.create({ projectId: 'p1', promptText: `Bulk task ${i}` });
  assert.equal(svc.list('p1').length, 100);
  const bulk = svc.summary('p1');
  assert.equal(bulk.total, 104);
  assert.deepEqual(bulk.counts, { ready: 102, imported: 1, cancelled: 1 });
  assert.ok(bulk.latest.createdAt > '2026-01-02T00:00:00.000Z');
  assert.ok(bulk.latest.updatedAt > '2026-01-06T00:00:00.000Z');
});

test('handoff result import is idempotent for identical text and requires explicit replace for changed text', async () => {
  const db = seedHandoffDb();
  const svc = new HandoffService(db);
  const h = svc.create({ projectId: 'p1', promptText: 'Review' });
  const importCount = () => db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'handoff.result_imported'").get().n;
  const events = () => db.prepare("SELECT payload_json FROM audit_events WHERE action = 'handoff.result_imported' ORDER BY rowid")
    .all().map((row) => JSON.parse(row.payload_json));

  const first = svc.importResult(h.id, { projectId: 'p1', resultText: 'Result A' });
  assert.equal(first.status, 'imported');
  assert.equal(importCount(), 1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const again = svc.importResult(h.id, { projectId: 'p1', resultText: 'Result A' });
  assert.equal(again.resultText, 'Result A');
  assert.equal(again.importedAt, first.importedAt);
  assert.equal(again.updatedAt, first.updatedAt);
  assert.equal(importCount(), 1, 'identical re-import must not write another audit event');

  assert.throws(() => svc.importResult(h.id, { projectId: 'p1', resultText: 'Result B' }),
    /already has an imported result; pass replace: true/);
  assert.equal(svc.get(h.id, 'p1').resultText, 'Result A');
  assert.equal(importCount(), 1);
  assert.throws(() => svc.importResult(h.id, { projectId: 'p2', resultText: 'Result B', replace: true }),
    /not found in the explicit project/);

  const replaced = svc.importResult(h.id, { projectId: 'p1', resultText: 'Result B', replace: true });
  assert.equal(replaced.resultText, 'Result B');
  assert.equal(replaced.status, 'imported');
  assert.equal(importCount(), 2);
  const [firstEvent, replacedEvent] = events();
  assert.equal(firstEvent.sha256, sha256('Result A'));
  assert.equal(firstEvent.replaced, false);
  assert.equal(firstEvent.previousSha256, undefined);
  assert.equal(replacedEvent.sha256, sha256('Result B'));
  assert.equal(replacedEvent.replaced, true);
  assert.equal(replacedEvent.previousSha256, sha256('Result A'));
  assert.equal(replacedEvent.chars, 'Result B'.length);

  svc.importResult(h.id, { projectId: 'p1', resultText: 'Result B' });
  assert.equal(importCount(), 2, 'identical re-import after replace is also a no-op');

  const cancelled = svc.create({ projectId: 'p1', promptText: 'Cancel me' });
  svc.cancel(cancelled.id, 'p1');
  assert.throws(() => svc.importResult(cancelled.id, { projectId: 'p1', resultText: 'late', replace: true }),
    /cannot import a cancelled handoff/);
  assert.equal(svc.get(cancelled.id, 'p1').status, 'cancelled');
});

test('handoff Markdown export rejects an oversized document instead of truncating it', () => {
  const db = seedHandoffDb();
  const svc = new HandoffService(db);
  const h = svc.create({ projectId: 'p1', promptText: 'x'.repeat(HANDOFF_EXPORT_MAX_BYTES) });
  assert.throws(() => svc.exportMarkdown(h.id, { projectId: 'p1' }),
    new RegExp(`handoff export exceeds the ${HANDOFF_EXPORT_MAX_BYTES} byte limit`));
  assert.equal(svc.get(h.id, 'p1').package.task.length, HANDOFF_EXPORT_MAX_BYTES, 'the stored record is untouched');
});
