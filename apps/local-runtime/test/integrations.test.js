// Integrations Center — provider status from live checks (stubbed), store
// persistence, cloud/remote/storage payloads, API surface.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { IntegrationsService, LLM_PROVIDERS } from '../src/integrations.js';
import { createApp } from '../src/app.js';

const stubRunner = (script) => async (cmd, args) => {
  const key = `${cmd} ${args.join(' ')}`;
  for (const [pattern, out] of Object.entries(script)) {
    if (key.startsWith(pattern)) {
      if (out instanceof Error) throw out;
      return { stdout: out, stderr: '' };
    }
  }
  return { stdout: '', stderr: '' };
};

const ALL_CONNECTED = {
  'claude auth status': '{"loggedIn":true}',
  'codex login status': 'Logged in using ChatGPT',
  'cursor-agent status': 'Logged in as owner',
  'kimi -p': 'READY',
  'gh auth status': 'Logged in to github.com account mshall',
};

function setupDb() {
  const db = openStore(':memory:');
  migrate(db);
  return db;
}

function seedProviders(db) {
  // minimal org/user so providers.user_id FK holds
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t_x','x','x')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_x','t_x','x')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u_x','t_x','o@x','o','org_owner')").run();
  for (const d of LLM_PROVIDERS) {
    db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status, eligibility_json) VALUES (?,?,?,?,?,?)")
      .run(`prv_${d.kind.replace(/-/g, '_')}`, 'u_x', d.kind, d.name, 'not_authenticated', '{}');
  }
}

test('catalog covers claude, codex, cursor, copilot and kimi with login UX', () => {
  const kinds = LLM_PROVIDERS.map((d) => d.kind);
  for (const k of ['claude', 'codex', 'cursor-agent', 'copilot', 'kimi-cli']) assert.ok(kinds.includes(k), k);
  for (const d of LLM_PROVIDERS) {
    assert.ok(d.loginSteps.length >= 2, `${d.kind} needs login steps`);
    assert.ok(d.blurb.length > 10);
  }
});

test('live checks flip providers to connected and persist evidence', async () => {
  const db = setupDb(); seedProviders(db);
  const svc = new IntegrationsService(db, { runner: stubRunner(ALL_CONNECTED) });
  const all = await svc.llmProviders();
  assert.equal(all.length, 5);
  for (const p of all) assert.equal(p.status, 'connected', `${p.kind}: ${p.liveEvidence}`);
  const row = db.prepare("SELECT * FROM providers WHERE kind='codex'").get();
  assert.equal(row.auth_status, 'authenticated');
  assert.match(row.eligibility_json, /liveCheckedAt/);
});

test('failed/absent CLI checks report action_required and never throw', async () => {
  const db = setupDb(); seedProviders(db);
  const svc = new IntegrationsService(db, { runner: stubRunner({ 'cursor-agent status': 'Not logged in' }) });
  const all = await svc.llmProviders();
  const cursor = all.find((p) => p.kind === 'cursor-agent');
  assert.equal(cursor.status, 'action_required');
  const codex = all.find((p) => p.kind === 'codex');
  assert.equal(codex.status, 'action_required');
  assert.equal(db.prepare("SELECT auth_status FROM providers WHERE kind='codex'").get().auth_status, 'not_authenticated');
});

test('cloud providers: AWS read-only + five adapter-ready, $0 policy stated', () => {
  const db = setupDb();
  const svc = new IntegrationsService(db, { runner: stubRunner({}) });
  const cloud = svc.cloudProviders();
  assert.equal(cloud.providers.length, 6);
  assert.equal(cloud.providers[0].kind, 'aws');
  assert.equal(cloud.providers[0].status, 'connected_read_only');
  assert.match(cloud.policy, /read-only/i);
  assert.match(cloud.budgetAlarm, /shall-control-center-zero-spend/);
});

test('remote access payload carries the Tailscale activation guide', () => {
  const svc = new IntegrationsService(openStore(':memory:'), { runner: stubRunner({}) });
  const r = svc.remoteAccess();
  assert.ok(r.steps.length >= 5);
  assert.match(r.steps.join(' '), /tailscale/i);
  assert.equal(r.relay.port, 3100);
});

test('storage payload: Google Drive connected + backups repo', () => {
  const svc = new IntegrationsService(openStore(':memory:'), { runner: stubRunner({}) });
  const s = svc.storage();
  assert.equal(s.googleDrive.status, 'connected');
  assert.match(s.googleDrive.folder.url, /drive\.google\.com/);
  assert.match(s.backupsRepo.url, /shall-control-center-backups/);
});

test('API: /api/v1/integrations returns the full payload; refresh endpoint works', async () => {
  const { app } = createApp({ dbPath: ':memory:', integrationsRunner: stubRunner(ALL_CONNECTED) });
  const res = await app.request('/api/v1/integrations');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.llm.length, 5);
  assert.ok(body.llm.every((p) => p.status === 'connected'));
  assert.equal(body.cloud.providers.length, 6);
  assert.ok(body.remote.steps.length >= 5);
  assert.equal(body.storage.googleDrive.status, 'connected');

  const rf = await app.request('/api/v1/integrations/providers/codex/refresh', { method: 'POST' });
  assert.equal(rf.status, 200);
  assert.equal((await rf.json()).status, 'connected');
  const bad = await app.request('/api/v1/integrations/providers/nope/refresh', { method: 'POST' });
  assert.equal(bad.status, 404);
});

test('shell HTML contains the Integrations Center sections', async () => {
  const { app } = createApp({ dbPath: ':memory:', integrationsRunner: stubRunner({}) });
  const html = await (await app.request('/classic')).text();
  assert.match(html, /Integrations — AI Providers/);
  assert.match(html, /Integrations — Cloud Providers/);
  assert.match(html, /Remote Access/);
  assert.match(html, /Storage Integrations/);
  assert.match(html, /api\/v1\/integrations/);
});

// --- Browser sign-in orchestration ------------------------------------------
import { LoginSessions, extractAuthUrl, extractDeviceCode } from '../src/integrations.js';
import { EventEmitter } from 'node:events';

const fakeChild = () => {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 1234;
  return c;
};

test('extractAuthUrl / extractDeviceCode parse provider CLI output', () => {
  assert.equal(extractAuthUrl('Open https://cursor.com/login?code=abc to continue'), 'https://cursor.com/login?code=abc');
  assert.equal(extractAuthUrl('no url here'), null);
  assert.equal(extractDeviceCode('Go to https://kimi.ai/device and enter code: ABCD-1234'), 'ABCD-1234');
  assert.equal(extractDeviceCode('nothing'), null);
});

test('LoginSessions: start captures URL/code, close settles, re-probe fires', async () => {
  const child = fakeChild();
  let settled = null;
  const sessions = new LoginSessions({ spawner: () => child, onSettled: async (k) => { settled = k; } });
  const s0 = sessions.start('cursor-agent');
  assert.equal(s0.status, 'waiting');
  child.stdout.emit('data', 'Please visit https://cursor.com/auth?session=xyz and sign in\n');
  const s1 = sessions.snapshot('cursor-agent');
  assert.equal(s1.authUrl, 'https://cursor.com/auth?session=xyz');
  // starting again while waiting returns the same session (no double spawn)
  assert.equal(sessions.start('cursor-agent').pid, 1234);
  child.emit('close', 0);
  await new Promise((r) => setImmediate(r));
  assert.equal(sessions.snapshot('cursor-agent').status, 'done');
  assert.equal(settled, 'cursor-agent');
});

test('LoginSessions: unknown kind and failed flows are honest', () => {
  const child = fakeChild();
  const sessions = new LoginSessions({ spawner: () => child });
  assert.throws(() => sessions.start('nope'), /no login flow/);
  sessions.start('kimi-cli');
  child.emit('close', 1);
  assert.equal(sessions.snapshot('kimi-cli').status, 'failed');
});

test('API: connect endpoints start and report a login session', async () => {
  const child = fakeChild();
  const { app } = createApp({ dbPath: ':memory:', integrationsRunner: stubRunner({}) , loginSpawner: () => child });
  const started = await (await app.request('/api/v1/integrations/providers/kimi-cli/connect', { method: 'POST' })).json();
  assert.equal(started.status, 'waiting');
  child.stdout.emit('data', 'Open https://kimi.ai/device and enter code: WXYZ-9876');
  const snap = await (await app.request('/api/v1/integrations/providers/kimi-cli/connect')).json();
  assert.equal(snap.authUrl, 'https://kimi.ai/device');
  assert.equal(snap.deviceCode, 'WXYZ-9876');
  const bad = await app.request('/api/v1/integrations/providers/nope/connect', { method: 'POST' });
  assert.equal(bad.status, 404);
});

// --- Tabs/themes shell + new feature endpoints -------------------------------
test('shell renders as tabbed SPA with theme switcher', async () => {
  const { app } = createApp({ dbPath: ':memory:', integrationsRunner: stubRunner({}) });
  const html = await (await app.request('/classic')).text();
  for (const tab of ['Overview', 'Cockpit', 'Command Center', 'Kanban', 'Models', 'Agents & Devices', 'Integrations'])
    assert.ok(html.includes(`data-tab="${tab.toLowerCase().replace(/ & .*/, '') === 'agents' ? 'fleet' : tab.toLowerCase()}"`) || html.includes(`>${tab}<`), tab);
  assert.match(html, /Dark Navy/);
  assert.match(html, /localStorage\.setItem\('shall-theme'/);
  assert.match(html, /data-theme="navy"/);
});

test('cockpit status endpoint responds honestly when cockpit is down', async () => {
  const { app } = createApp({ dbPath: ':memory:', integrationsRunner: stubRunner({}) });
  const s = await (await app.request('/api/v1/cockpit/status')).json();
  assert.equal(typeof s.running, 'boolean');
  assert.match(s.url, /5467/);
});

test('kanban board-full returns stage-grouped work items for the explicit project', async () => {
  const { app, bootstrap } = createApp({ dbPath: ':memory:', integrationsRunner: stubRunner({}) });
  const project = (await (await app.request('/api/v1/projects', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: bootstrap.workspaceId, name: 'Kanban Project' }),
  })).json()).project;
  await app.request('/api/v1/initiatives', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ promptText: 'Kanban test item', projectId: project.id }),
  });
  const b = await (await app.request(`/api/v1/flow/board-full?projectId=${project.id}`)).json();
  assert.ok(b.stages.backlog.length >= 1);
  assert.equal(b.stages.backlog[0].title, 'Kanban test item');
});
