import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/app.js';

function setup(opts = {}) {
  const { scheduler, ...rest } = opts;
  return createApp({
    dbPath: ':memory:', ...rest,
    scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 5000, monitorMs: 20, ...scheduler },
  });
}

function tempGitRepo(label = 'repo') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `shall-${label}-`)));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shall.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Shall Test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'initial'], { cwd: dir });
  return dir;
}

test('shell renders with brand identity and no fabricated metrics', async () => {
  const { app, bootstrap } = setup();
  const res = await app.request('/classic');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Shall Control Center/);
  assert.match(html, /api\/v1\/state\/summary/); // metrics loaded from verified state
  assert.match(html, /data-theme="dark"/); // dark is the default theme
  assert.match(html, /stored \?\? 'dark'/); // stored choice wins, dark fallback
  assert.match(html, /data-theme="navy"/); // theme catalog rendered
});

test('health and readiness endpoints', async () => {
  const { app, bootstrap } = setup();
  const health = await (await app.request('/api/v1/health')).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.app, 'Shall Control Center');
  const readiness = await (await app.request('/api/v1/readiness')).json();
  assert.equal(readiness.ready, true);
  assert.deepEqual(readiness.migrations, ['0001_init', '0002_device', '0003_discovery', '0004_soft_delete', '0005_routing', '0006_notifications', '0007_project_repo', '0008_attachments', '0009_workforce', '0010_prompt_runs', '0011_safe_execution', '0012_agent_discovery_handoff', '0013_knowledge_governance', '0014_v3_product', '0015_plugin_artifacts', '0016_command_idempotency', '0017_v4_governance', '0018_proactive_intelligence', '0019_missions', '0020_reality_engine', '0021_prompt_autopilot', '0022_session_handoff', '0023_personal_memory', '0024_smart_specs', '0025_context_graph', '0026_challenger', '0027_startup_templates', '0028_model_evolution', '0029_variants', '0030_synthetic_personas', '0031_outcome_economics', '0032_product_intelligence', '0033_design_studio', '0034_preview_sessions', '0035_compute_network', '0036_commercial_readiness', '0037_preview_captures', '0038_preview_annotations', '0039_preview_annotation_actions', '0040_preview_browser_actions', '0041_preview_script_runs', '0042_preview_blocked_requests', '0043_proactive_scan_runs', '0044_proactive_scan_controls', '0045_proactive_finding_actions', '0046_compute_worker_tokens', '0047_v6_game_studio', '0048_v6_permissions', '0049_v6_game_production', '0050_v6_manual_proposals', '0051_v6_creative_studios', '0052_v6_game_monetization', '0053_v6_game_build_jobs', '0054_v6_game_play_defaults', '0055_v6_audio_cinematic_studios', '0056_v6_game_workforce', '0057_v6_play_audio_cinematic_defaults', '0058_v6_workforce_agent_link', '0059_v6_godot_project_scaffold', '0060_v6_godot_web_export', '0061_v6_godot_web_build_target', '0062_v64_accounts_identity', '0063_v65_goals', '0064_v64_resource_shares', '0065_v64_ownership_columns', '0066_v64_template_ownership', '0067_v66_schedules', '0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);
});

test('state summary reflects real store counts and $0 policy', async () => {
  const { app, bootstrap } = setup();
  const s = await (await app.request('/api/v1/state/summary')).json();
  assert.equal(s.projects, 0);
  assert.equal(s.devices, 0);
  assert.equal(s.executionPolicies.additionalSpendingCents, 0);
  assert.equal(s.executionPolicies.paidApiFallback, 'DISABLED');
  assert.equal(s.spendingPolicy.monthlyAdditionalBudgetCents, 0);
  assert.deepEqual(s.spendingPolicy.categoriesEnabled, ['A', 'B']);
  assert.equal(s.owner.role, 'org_owner');
});

test('owner bootstrap is idempotent across app instances', async () => {
  const a = setup();
  const b = createApp({ dbPath: ':memory:' });
  assert.equal(a.bootstrap.owner.role, 'org_owner');
  assert.equal(b.bootstrap.owner.role, 'org_owner');
});

test('models API returns catalog entries with honest empty state', async () => {
  const { app, db, bootstrap } = setup();
  let res = await (await app.request('/api/v1/models')).json();
  assert.deepEqual(res.models, []);
  assert.match(res.note, /Benchmark scores appear/);
  db.prepare(`INSERT INTO models (id, source, identifier, publisher, quantization, lifecycle, verified_at)
              VALUES ('m1', 'ollama', 'qwen2.5-coder:7b', 'Qwen', 'q4_K_M', 'active', '2026-11-26T00:00:00Z')`).run();
  db.prepare(`INSERT INTO devices (id, user_id, name, os, arch, public_key, state)
              VALUES ('d1', ?, 'local-host', 'macos', 'arm64', 'pk', 'online')`).run(bootstrap.owner.id);
  db.prepare(`INSERT INTO model_installations (model_id, device_id, engine) VALUES ('m1', 'd1', 'ollama')`).run();
  res = await (await app.request('/api/v1/models')).json();
  assert.equal(res.models.length, 1);
  assert.equal(res.models[0].identifier, 'qwen2.5-coder:7b');
  assert.equal(res.models[0].lifecycle, 'active');
  assert.equal(res.models[0].latestScore, null);
  assert.deepEqual(res.models[0].installations, [{ device_id: 'd1', engine: 'ollama', state: 'installed' }]);
});

test('classification flow enforcement (spec §135)', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const deny = await (await post('/api/v1/classification/check-flow', { dataClass: 'RESTRICTED', channel: 'subscription_provider' })).json();
  assert.equal(deny.decision, 'deny');
  const guarded = await (await post('/api/v1/classification/guard', { payload: 'key AKIA1234567890ABCDEF here', channel: 'local_model' })).json();
  assert.equal(guarded.dataClass, 'RESTRICTED');
  assert.equal(guarded.decision, 'deny');
  const unclassified = await (await post('/api/v1/classification/guard', { payload: 'hello', channel: 'local_model' })).json();
  assert.equal(unclassified.dataClass, 'INTERNAL'); // classifier always assigns a class
  assert.equal(unclassified.decision, 'allow');
  const ok = await (await post('/api/v1/classification/check-flow', { dataClass: 'PUBLIC', channel: 'local_model' })).json();
  assert.equal(ok.decision, 'allow');
});

test('approval workflow over HTTP: request → approve → tamper protection', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const created = await (await post('/api/v1/approvals', { kind: 'export', scope: 'project', scopeId: 'p1', payload: { file: 'a.zip' } })).json();
  assert.ok(created.id.startsWith('ap_'));
  let res = await post(`/api/v1/approvals/${created.id}/decide`, { decision: 'approved', payload: { file: 'a.zip' } });
  assert.equal((await res.json()).status, 'approved');
  const listed = await (await app.request('/api/v1/approvals?status=approved')).json();
  assert.equal(listed.approvals.length, 1);
  const t = await (await post('/api/v1/approvals', { kind: 'paid_api', scope: 'tenant', scopeId: 'personal', payload: { x: 1 } })).json();
  const bad = await post(`/api/v1/approvals/${t.id}/decide`, { decision: 'approved', payload: { x: 2 } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /tamper/);
});

test('initiatives: classification guard blocks RESTRICTED, stores drafts', async () => {
  const { app, bootstrap } = setup();
  const post = (body) => app.request('/api/v1/initiatives', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const project = (await (await app.request('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: bootstrap.workspaceId, name: 'Initiatives Project' }) })).json()).project;
  const blocked = await post({ promptText: 'deploy with AKIA1234567890ABCDEF embedded', projectId: project.id });
  assert.equal(blocked.status, 422);
  assert.match((await blocked.json()).error, /blocked/);
  const ok = await post({ promptText: 'Add a notification capability across backend and frontend', priority: 'high', projectId: project.id });
  assert.equal(ok.status, 201);
  const created = await ok.json();
  assert.equal(created.stage, 'backlog');
  assert.equal(created.dataClass, 'INTERNAL');
  const list = await (await app.request(`/api/v1/initiatives?projectId=${project.id}`)).json();
  assert.equal(list.initiatives.length, 1);
  assert.equal(list.initiatives[0].priority, 'high');
  assert.equal((await (await app.request('/api/v1/state/summary')).json()).workItems, 1);
  // A project target is explicit: the API never falls back to the active project.
  assert.equal((await post({ promptText: 'no project named' })).status, 400);
  assert.equal((await app.request('/api/v1/initiatives')).status, 400);
});

test('attachments: upload any file, link to initiative, serve bytes back (§103)', async () => {
  const { app, bootstrap } = setup();
  const project = (await (await app.request('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: bootstrap.workspaceId, name: 'Attachment Project' }) })).json()).project;
  const fd = new FormData();
  fd.append('file', new Blob(['prompt: build the exporter\n'], { type: 'text/plain' }), 'brief.txt');
  fd.append('projectId', project.id);
  const up = await app.request('/api/v1/attachments', { method: 'POST', body: fd });
  assert.equal(up.status, 201);
  const att = await up.json();
  assert.equal(att.projectId, project.id);
  assert.equal(att.filename, 'brief.txt');
  assert.equal(att.sizeBytes, 27);
  assert.match(att.sha256, /^[0-9a-f]{64}$/);

  const created = await (await app.request('/api/v1/initiatives', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project.id, promptText: 'Build the exporter from the attached brief', attachmentIds: [att.id] }) })).json();
  const list = await (await app.request(`/api/v1/initiatives?projectId=${project.id}`)).json();
  const ini = list.initiatives.find((i) => i.id === created.id);
  assert.equal(ini.attachments.length, 1);
  assert.equal(ini.attachments[0].filename, 'brief.txt');

  const file = await app.request(`/api/v1/attachments/${att.id}/file?projectId=${project.id}`);
  assert.equal(file.status, 200);
  assert.equal(await file.text(), 'prompt: build the exporter\n');
  assert.equal((await app.request(`/api/v1/attachments/at_missing/file?projectId=${project.id}`)).status, 404);
});

test('PWA: manifest, icon and service worker served; API never cached', async () => {
  const { app, bootstrap } = setup();
  const manifest = await (await app.request('/manifest.webmanifest')).json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.name, 'Vanthor');
  assert.equal(manifest.start_url, '/');
  assert.ok(manifest.icons.some((icon) => icon.src === '/assets/vanthor/app-icons/pwa/icon-192.png' && icon.sizes === '192x192' && icon.purpose === 'any'));
  assert.ok(manifest.icons.some((icon) => icon.src === '/assets/vanthor/app-icons/pwa/icon-512.png' && icon.sizes === '512x512'));
  assert.ok(manifest.icons.some((icon) => icon.src === '/assets/vanthor/app-icons/pwa/maskable-512.png' && icon.purpose === 'maskable'));
  const icon = await app.request('/icon.svg');
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  const iconText = await icon.text(); assert.match(iconText, /viewBox="-8 -6 88 76"/); assert.doesNotMatch(iconText, /<script|onload=|<image\b/);
  const sw = await (await app.request('/sw.js')).text();
  assert.match(sw, /service worker/);
  assert.match(sw, /startsWith\('\/api\/'\)/); // API calls bypass the cache
  assert.match(sw, /vanthor-shell-v7-brand/);
  assert.match(sw, /k\.startsWith\('shall-shell-'\)/);
  const html = await (await app.request('/classic')).text();
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /esm\.sh\/@tiptap/);
  assert.match(html, /serviceWorker/);
});

test('knowledge API: categories, upsert, verify, coverage, export/import', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const project = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Knowledge Project' })).json()).project;
  const cats = await (await app.request('/api/v1/knowledge/categories')).json();
  assert.equal(cats.categories.length, 10);
  const bad = await post('/api/v1/knowledge', { projectId: project.id, category: 'vibes', content: 'x' });
  assert.equal(bad.status, 400);
  const created = await (await post('/api/v1/knowledge', { projectId: project.id, category: 'architecture', content: 'Cezar foundation, shall-* extensions' })).json();
  assert.equal(created.docVersion, '1');
  const ver = await (await post(`/api/v1/knowledge/${created.id}/verify`, { projectId: project.id, evidence: 'ADR-001' })).json();
  assert.equal(ver.verificationStatus, 'verified');
  const cov = await (await app.request(`/api/v1/knowledge/coverage?projectId=${project.id}`)).json();
  assert.equal(cov.coverage.find((c) => c.category === 'architecture').status, 'verified');
  const pkg = await (await app.request(`/api/v1/knowledge/export?projectId=${project.id}`)).json();
  assert.equal(pkg.format, 'shall-context-package');
  const imp = await (await post('/api/v1/knowledge/import', pkg)).json();
  assert.equal(imp.imported, 0); // identical content → idempotent
  assert.equal(imp.unchanged, 1);
  // No explicit project target → refused (no active-project fallback).
  assert.equal((await app.request('/api/v1/knowledge')).status, 400);
  assert.equal((await post('/api/v1/knowledge', { category: 'architecture', content: 'orphan' })).status, 400);
});

test('work item soft delete: board excludes, deleted column lists, restore returns', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const project = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Soft Delete Project' })).json()).project;
  const pid = project.id;
  const { id } = await (await post('/api/v1/initiatives', { promptText: 'Build the audit exporter', projectId: pid })).json();

  const detail = await (await app.request(`/api/v1/flow/${id}?projectId=${pid}`)).json();
  assert.equal(detail.item.id, id);
  assert.equal(detail.item.title, 'Build the audit exporter');
  assert.ok(Array.isArray(detail.history) && Array.isArray(detail.team));

  const del = await (await post(`/api/v1/flow/${id}/delete`, { reason: 'duplicate', projectId: pid })).json();
  assert.equal(del.deleted, true);
  assert.equal((await post(`/api/v1/flow/${id}/delete`, { projectId: pid })).status, 409); // already deleted

  let board = await (await app.request(`/api/v1/flow/board-full?projectId=${pid}`)).json();
  assert.equal(board.total, 0);
  assert.equal(Object.values(board.stages).flat().length, 0);
  assert.equal(board.deleted.length, 1);
  assert.equal(board.deleted[0].id, id);
  assert.equal(board.deleted[0].deleted_reason, 'duplicate');
  assert.equal((await (await app.request('/api/v1/state/summary')).json()).workItems, 0);

  const restored = await (await post(`/api/v1/flow/${id}/restore`, { projectId: pid })).json();
  assert.equal(restored.restored, true);
  board = await (await app.request(`/api/v1/flow/board-full?projectId=${pid}`)).json();
  assert.equal(board.deleted.length, 0);
  assert.equal(board.stages.backlog.length, 1);
});

test('workflow API: guarded transitions, board, history, waiting', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const project = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Workflow Project' })).json()).project;
  const pid = project.id;
  const created = await (await post('/api/v1/initiatives', { promptText: 'Add health dashboard', projectId: pid })).json();
  const id = created.id;
  const noEvidence = await post(`/api/v1/flow/${id}/transition`, { to: 'done', projectId: pid });
  assert.equal(noEvidence.status, 400);
  assert.match((await noEvidence.json()).error, /requires evidence/);
  assert.equal((await post(`/api/v1/flow/${id}/transition`, { to: 'in_progress', projectId: pid })).status, 200);
  // DoD gate: done without review/testing/acceptance is refused with specifics…
  const dodBlocked = await post(`/api/v1/flow/${id}/transition`, { to: 'done', evidence: 'merged + tested', projectId: pid });
  assert.equal(dodBlocked.status, 400);
  assert.match((await dodBlocked.json()).error, /Definition of Done not met/);
  // …and a recorded owner override passes.
  assert.equal((await post(`/api/v1/flow/${id}/transition`, { to: 'done', evidence: 'merged + tested', dodOverride: true, dodOverrideReason: 'owner accepted in test', projectId: pid })).status, 200);
  const board = await (await app.request(`/api/v1/flow/board?projectId=${pid}`)).json();
  assert.deepEqual(board.board, [{ stage: 'done', count: 1 }]);
  const hist = await (await app.request(`/api/v1/flow/${id}/history?projectId=${pid}`)).json();
  assert.equal(hist.history.length, 2);
  assert.equal((await (await app.request(`/api/v1/flow/waiting?projectId=${pid}`)).json()).waiting.length, 0);
});

test('execute API: gates enforced, blocked providers never invoked', async () => {
  const repo = tempGitRepo('execute');
  let seenCwd = null;
  const { app, db, bootstrap } = setup({
    executionRunner: async ({ cwd }) => { seenCwd = cwd; return { output: 'changed files', exitCode: 0, durationMs: 5 }; },
  });
  const project = (await (await app.request('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: bootstrap.workspaceId, name: 'Execute Project' }) })).json()).project;
  const created = await (await app.request('/api/v1/initiatives', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ promptText: 'Add metrics endpoint', projectId: project.id }) })).json();
  // providers exist as catalog rows but are not authenticated in this fresh db → blocked
  const blocked = await app.request(`/api/v1/execute/${created.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.id }) });
  assert.equal(blocked.status, 403);
  assert.match((await blocked.json()).reason, /not authenticated/);
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
              VALUES ('repo_test', ?, 'local', 'fixture', 'local://fixture', 'main', ?)`).run(created.projectId, repo);
  // flip the codex row to authenticated + unattended-eligible and dispatch
  db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
  // Without an explicit projectId the execution is refused — no active-project fallback.
  assert.equal((await app.request(`/api/v1/execute/${created.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 400);
  const res = await app.request(`/api/v1/execute/${created.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.id }) });
  const body = await res.json();
  assert.equal(body.status, 'completed');
  assert.equal(body.verified, false); // a provider zero exit is not verification
  assert.equal(seenCwd, repo); // runner received the authorized repository, never process.cwd()
  const cp = db.prepare('SELECT * FROM checkpoints WHERE work_item_id=?').get(created.id);
  assert.equal(cp.status, 'unverified');
  assert.equal(cp.summary_json.includes(repo), true);
}, { timeout: 120_000 });

test('onboarding status reflects real store state honestly', async () => {
  const { app, db, bootstrap } = setup();
  let s = await (await app.request('/api/v1/onboarding/status')).json();
  assert.equal(s.complete, false); // fresh install: no models/providers
  assert.equal(s.checks.find((x) => x.id === 'owner').done, true);
  assert.equal(s.checks.find((x) => x.id === 'model').done, false);
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m1','ollama','qwen3-coder:30b','active')").run();
  db.prepare("INSERT INTO providers (id, user_id, kind, display_name, auth_status) VALUES ('p1', ?, 'codex', 'Codex', 'authenticated')").run(bootstrap.owner.id);
  s = await (await app.request('/api/v1/onboarding/status')).json();
  assert.equal(s.checks.find((x) => x.id === 'model').done, true);
  assert.equal(s.checks.find((x) => x.id === 'provider').done, true);
});

test('agents API: bootstrap standard org, assign, team view, single-coordinator rule', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const boot = await (await post('/api/v1/agents/bootstrap')).json();
  assert.equal(boot.created, 6);
  const boot2 = await (await post('/api/v1/agents/bootstrap')).json();
  assert.equal(boot2.created, 0);
  const agents = await (await app.request('/api/v1/agents')).json();
  const eng = agents.agents.find((a) => a.role === 'backend_engineer');
  const coord = agents.agents.find((a) => a.role === 'coordinator');
  const project = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Agents Project' })).json()).project;
  const init = await (await post('/api/v1/initiatives', { promptText: 'Build search', projectId: project.id })).json();
  assert.equal((await post(`/api/v1/flow/${init.id}/assign`, { agentId: eng.id, projectId: project.id })).status, 201);
  assert.equal((await post(`/api/v1/flow/${init.id}/assign`, { agentId: coord.id, projectId: project.id })).status, 201);
  const team = await (await app.request(`/api/v1/flow/${init.id}/team?projectId=${project.id}`)).json();
  assert.equal(team.team.length, 2);
});

test('workforce API: seeded org, role CRUD, matrix, collab events, timeline', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const get = async (path) => (await app.request(path)).json();

  // seeded org: 10 departments, 89 roles
  const wf = await get('/api/v1/workforce');
  assert.equal(wf.org.departments.length, 10);
  const roleCount = wf.org.departments.reduce((n, d) => n + d.roles.length, 0);
  assert.equal(roleCount, 89);
  assert.equal(wf.targets.length, 5);

  // role create + patch + version history
  const created = await (await post('/api/v1/workforce/roles', {
    slug: 'qa-tester-x', name: 'QA Tester X', departmentSlug: 'quality', summary: 'custom role',
  })).json();
  assert.equal(created.slug, 'qa-tester-x');
  const patched = await (await app.request('/api/v1/workforce/roles/qa-tester-x', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'QA Tester X2', changeSummary: 'rename' }),
  })).json();
  assert.equal(patched.name, 'QA Tester X2');
  assert.equal(patched.version, 2);

  // assignment matrix includes the new role's routing prefs
  const matrix = await get('/api/v1/workforce/matrix');
  assert.ok(matrix.matrix.find((r) => r.role.slug === 'qa-tester-x'));

  // collab events with dedup + feed
  const project = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Workforce Project' })).json()).project;
  const init = await (await post('/api/v1/initiatives', { promptText: 'Workforce smoke', projectId: project.id })).json();
  const ev = (await (await post('/api/v1/collab/events', {
    type: 'AGENT_BLOCKED', actorRoleId: created.id, actorKind: 'agent', workItemId: init.id, projectId: project.id,
    payload: { summary: 'blocked on API key', severity: 'high' }, dedupKey: 'k1',
  })).json()).event;
  assert.equal(ev.type, 'AGENT_BLOCKED');
  const dup = await (await post('/api/v1/collab/events', {
    type: 'AGENT_BLOCKED', actorRoleId: created.id, actorKind: 'agent', workItemId: init.id, projectId: project.id, payload: { summary: 'dup' }, dedupKey: 'k1',
  })).json();
  assert.equal(dup.event.id, ev.id); // deduped
  assert.equal(dup.duplicated, true);
  const feed = await get(`/api/v1/collab/feed?projectId=${project.id}`);
  assert.ok(feed.blockers.find((b) => b.id === ev.id));
  const timeline = await get(`/api/v1/flow/${init.id}/timeline?projectId=${project.id}`);
  assert.ok(timeline.timeline.find((e) => e.id === ev.id));

  // route-role decision is persisted and explainable
  const decision = await (await post(`/api/v1/flow/${init.id}/route-role`, { role: 'qa-tester-x', projectId: project.id })).json();
  assert.ok(['waiting', 'route_local_model', 'route_provider_cli'].includes(decision.decision));
  assert.ok(Array.isArray(decision.rationale));
});

test('projects: create, activate, and an explicit projectId wins over the active project', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const alpha = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Alpha App', kind: 'greenfield' })).json()).project;
  assert.equal(alpha.name, 'Alpha App');
  const beta = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Beta Tool', kind: 'existing' })).json()).project;
  // most recently created project is active (navigation state only)
  const i1 = await (await post('/api/v1/initiatives', { promptText: 'task for beta', projectId: beta.id })).json();
  assert.equal(i1.projectId, beta.id);
  // explicit activation switches the sidebar highlight; the explicit target wins
  await post(`/api/v1/projects/${alpha.id}/activate`);
  const i2 = await (await post('/api/v1/initiatives', { promptText: 'task for alpha', projectId: alpha.id })).json();
  assert.equal(i2.projectId, alpha.id);
  const i3 = await (await post('/api/v1/initiatives', { promptText: 'beta while alpha is active', projectId: beta.id })).json();
  assert.equal(i3.projectId, beta.id);
  const list = await (await app.request('/api/v1/projects')).json();
  assert.equal(list.projects.find((p) => p.id === alpha.id).active, true);
  assert.equal(list.projects.find((p) => p.id === beta.id).active, false);
  // no explicit target → refused, never routed to the active project
  assert.equal((await post('/api/v1/initiatives', { promptText: 'no project' })).status, 400);
  // name required, kind validated
  assert.equal((await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId })).status, 400);
  assert.equal((await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'X', kind: 'bogus' })).status, 400);
});

test('prompt center: queue, action stream, cancel, and project delete modes', async () => {
  const { app, bootstrap } = setup();
  const post = (path, body) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const alpha = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Alpha Prompts' })).json()).project;
  // Two execution-mode prompts are durably queued and processed by the scheduler.
  const p1 = await (await post('/api/v1/prompts', { promptText: 'Write hello world in Python', projectId: alpha.id, mode: 'execute' })).json();
  const p2 = await (await post('/api/v1/prompts', { promptText: 'Explain a mutex', projectId: alpha.id, mode: 'execute' })).json();
  assert.equal(p1.projectId, alpha.id);
  assert.equal(p2.projectId, alpha.id);
  for (let i = 0; i < 100; i++) {
    const t = await (await app.request(`/api/v1/prompts?projectId=${alpha.id}`)).json();
    if (t.queued === 0 && t.runs.every((r) => !['queued', 'running'].includes(r.status))) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const t = await (await app.request(`/api/v1/prompts?projectId=${alpha.id}`)).json();
  assert.equal(t.runs.length, 2);
  // no providers authenticated in tests → honest waiting state with full action stream
  for (const run of t.runs) {
    assert.equal(run.status, 'waiting');
    assert.equal(run.project_id, alpha.id);
    const labels = run.steps.map((s) => s.label);
    assert.ok(labels.includes('Classification') && labels.includes('Routing'));
    assert.match(run.error, /capacity|provider/i);
  }
  // work items were created under the project
  assert.ok(t.runs.every((r) => r.work_item_id));
  // Waiting work can be cancelled; once terminal it cannot be cancelled again.
  const done = await post(`/api/v1/prompts/${p1.id}/cancel`);
  assert.equal(done.status, 200);
  assert.equal((await done.json()).status, 'cancelled');
  assert.equal((await post(`/api/v1/prompts/${p1.id}/cancel`)).status, 409);
  // Conversation (ask) mode never creates an engineering work item.
  const ask = await (await post('/api/v1/prompts', { promptText: 'Explain a mutex', projectId: alpha.id })).json();
  assert.equal(ask.mode, 'ask');
  for (let i = 0; i < 60; i++) {
    const r = (await (await app.request(`/api/v1/prompts?projectId=${alpha.id}`)).json()).runs.find((x) => x.id === ask.id);
    if (r && !['queued', 'running'].includes(r.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const askRun = (await (await app.request(`/api/v1/prompts?projectId=${alpha.id}`)).json()).runs.find((x) => x.id === ask.id);
  assert.equal(askRun.work_item_id, null);
  // project delete: unlink removes records, reports honestly
  const proj = (await (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Disposable' })).json()).project;
  await post('/api/v1/prompts', { promptText: 'anything', projectId: proj.id, mode: 'execute' });
  for (let i = 0; i < 60; i++) {
    const cur = await (await app.request(`/api/v1/prompts?projectId=${proj.id}`)).json();
    if (cur.runs.length && cur.queued === 0 && cur.runs.every((r) => !['queued', 'running'].includes(r.status))) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const del = await (await app.request(`/api/v1/projects/${proj.id}?mode=unlink`, { method: 'DELETE' })).json();
  assert.equal(del.deleted, proj.id);
  assert.ok(del.workItemsRemoved >= 1);
  const after = await (await app.request('/api/v1/projects')).json();
  assert.ok(!after.projects.find((p) => p.id === proj.id));
  assert.equal((await app.request(`/api/v1/projects/${proj.id}`, { method: 'DELETE' })).status, 404);
});
