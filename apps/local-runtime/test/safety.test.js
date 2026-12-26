import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path

function boot(opts = {}) {
  const { scheduler, ...rest } = opts;
  return createApp({
    dbPath: ':memory:', ...rest,
    // W876: governed local-AI admission is on by default; these tests exercise the ALLOWED local path.
    ...localAIAdmissionTestOptions(['qwen3-coder:30b']),
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15, ...scheduler },
  });
}

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

function fixtureRepo(label = 'safety') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `shall-${label}-`)));
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'node --test' } }, null, 2));
  writeFileSync(join(dir, 'calc.js'), 'export function add(a, b) {\n  return a - b;\n}\n');
  writeFileSync(join(dir, 'test', 'calc.test.js'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../calc.js';",
    "test('adds', () => assert.equal(add(2, 3), 5));",
    '',
  ].join('\n'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@shall.local']);
  git(dir, ['config', 'user.name', 'Shall Test']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'fixture baseline']);
  return dir;
}

function seedLocalModel(db) {
  db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_test','ollama','qwen3-coder:30b','Qwen','active')").run();
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES ('m_test','verified','balanced_engineering',92,1,1)").run();
}

async function requestJson(app, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await app.request(path, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

async function waitForRun(app, projectId, runId, predicate = (r) => !['queued', 'running'].includes(r.status), timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { data } = await requestJson(app, `/api/v1/prompts?projectId=${projectId}`);
    const run = data?.runs?.find((r) => r.id === runId);
    if (run && predicate(run)) return run;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`run ${runId} did not reach expected state within ${timeoutMs}ms`);
}

test('P0-001/003/005: explicit project wins over active project, local agent changes code, tests verify, task is not self-completed', async (t) => {
  const repo = fixtureRepo('positive');
  let turn = 0;
  const replies = [
    { tool: 'read_file', args: { path: 'calc.js' } },
    { tool: 'write_file', args: { path: 'calc.js', content: 'export function add(a, b) {\n  return a + b;\n}\n' } },
    { tool: 'finish', args: { summary: 'Fixed add() to return the sum. Verification: npm test.' } },
  ];
  const ctx = boot({
    codingModelCall: async ({ signal }) => {
      if (signal?.aborted) throw new Error('aborted');
      return JSON.stringify(replies[Math.min(turn++, replies.length - 1)]);
    },
  });
  const { app, db, scheduler } = ctx;
  t.after(() => scheduler.stop({ timeoutMs: 100 }));
  seedLocalModel(db);
  const a = (await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: ctx.bootstrap.workspaceId, name: 'Project A', repoPath: repo } })).data;
  const b = (await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: ctx.bootstrap.workspaceId, name: 'Project B' } })).data;
  // B is explicitly active; A is the explicit execution target.
  await requestJson(app, `/api/v1/projects/${b.project.id}/activate`, { method: 'POST', body: {} });
  const created = await requestJson(app, '/api/v1/prompts', {
    method: 'POST',
    body: { projectId: a.project.id, mode: 'execute', role: 'backend-engineer', promptText: 'Fix add() so the failing test passes.' },
  });
  assert.equal(created.res.status, 201);
  assert.equal(created.data.projectId, a.project.id);
  const run = await waitForRun(app, a.project.id, created.data.id);
  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.project_id, a.project.id);
  const wi = db.prepare('SELECT * FROM work_items WHERE id = ?').get(run.work_item_id);
  assert.equal(wi.project_id, a.project.id);
  assert.equal(wi.stage, 'testing'); // tested, but NOT done / verified by review
  const cp = db.prepare('SELECT * FROM checkpoints WHERE work_item_id = ?').get(wi.id);
  assert.equal(cp.status, 'verified');
  assert.match(cp.changed_files_json, /calc\.js/);
  assert.equal(JSON.parse(cp.summary_json).verification.exitCode, 0);
  assert.match(readFileSync(join(repo, 'calc.js'), 'utf8'), /return a \+ b/);
  assert.match(git(repo, ['diff', '--', 'calc.js']), /return a \+ b/);
  // The other project sees none of A's runs or work items.
  assert.equal((await requestJson(app, `/api/v1/prompts?projectId=${b.project.id}`)).data.runs.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items WHERE project_id = ?').get(b.project.id).c, 0);
  // Navigation preference is unchanged and did not override the target.
  const projects = (await requestJson(app, '/api/v1/projects')).data.projects;
  assert.equal(projects.find((p) => p.id === b.project.id).active, true);
  assert.equal(projects.find((p) => p.id === a.project.id).active, false);
});

test('P0-005: a successful model answer without a code change cannot pass verification', async (t) => {
  const repo = fixtureRepo('false-completion');
  const ctx = boot({ codingModelCall: async () => JSON.stringify({ tool: 'finish', args: { summary: 'Done! Everything works.' } }) });
  const { app, db, scheduler } = ctx;
  t.after(() => scheduler.stop({ timeoutMs: 100 }));
  seedLocalModel(db);
  const project = (await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: ctx.bootstrap.workspaceId, name: 'False Completion', repoPath: repo } })).data.project;
  const created = await requestJson(app, '/api/v1/prompts', {
    method: 'POST', body: { projectId: project.id, mode: 'execute', promptText: 'Fix add()', executionPolicy: { maxIterations: 2 } },
  });
  const run = await waitForRun(app, project.id, created.data.id);
  assert.equal(run.status, 'failed');
  assert.equal(run.work_item_id != null, true);
  const wi = db.prepare('SELECT stage FROM work_items WHERE id = ?').get(run.work_item_id);
  assert.equal(wi.stage, 'failed');
  const cp = db.prepare('SELECT status, changed_files_json FROM checkpoints WHERE work_item_id = ?').get(run.work_item_id);
  assert.equal(cp.status, 'failed');
  assert.deepEqual(JSON.parse(cp.changed_files_json), []);
  assert.equal(git(repo, ['status', '--porcelain']), '');
  const labels = run.steps.map((s) => s.label);
  assert.ok(labels.includes('Finish refused'));
  assert.ok(!labels.includes('Verified implementation'));
});

test('P0-007: cancelling a running task aborts the active worker and records cancelled state', async (t) => {
  const repo = fixtureRepo('cancel');
  let abortSeen = false;
  const fakeAgent = {
    async run({ signal, onEvent }) {
      onEvent({ type: 'model_turn', iteration: 1 });
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          abortSeen = true;
          resolve({ status: 'cancelled', reason: 'cancelled', iterations: 1, toolCalls: 0, events: [] });
        }, { once: true });
      });
    },
  };
  const ctx = boot({ codingAgent: fakeAgent });
  const { app, db, scheduler } = ctx;
  t.after(() => scheduler.stop({ timeoutMs: 100 }));
  seedLocalModel(db);
  const project = (await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: ctx.bootstrap.workspaceId, name: 'Cancel Project', repoPath: repo } })).data.project;
  const created = await requestJson(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, mode: 'execute', promptText: 'Long task' } });
  const running = await waitForRun(app, project.id, created.data.id, (r) => r.status === 'running', 3000);
  const cancel = await requestJson(app, `/api/v1/prompts/${running.id}/cancel`, { method: 'POST', body: { projectId: project.id } });
  assert.equal(cancel.res.status, 202);
  assert.equal(cancel.data.status, 'cancelling');
  const done = await waitForRun(app, project.id, created.data.id);
  assert.equal(done.status, 'cancelled');
  assert.equal(abortSeen, true);
  assert.equal(db.prepare('SELECT stage FROM work_items WHERE id = ?').get(done.work_item_id).stage, 'cancelled');
});

test('durable recovery: a queued retry with committed evidence resumes without duplicate edits or checkpoints', async (t) => {
  const repo = fixtureRepo('crash-recovery');
  let calls = 0;
  const replies = [
    { tool: 'write_file', args: { path: 'calc.js', content: 'export function add(a, b) {\n  return a + b;\n}\n' } },
    { tool: 'finish', args: { summary: 'Fixed add().' } },
  ];
  const ctx = boot({ codingModelCall: async () => { calls++; return JSON.stringify(replies[Math.min(calls - 1, replies.length - 1)]); } });
  const { app, db, scheduler } = ctx;
  t.after(() => scheduler.stop({ timeoutMs: 100 }));
  seedLocalModel(db);
  const project = (await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: ctx.bootstrap.workspaceId, name: 'Recovery Project', repoPath: repo } })).data.project;
  const created = await requestJson(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, mode: 'execute', promptText: 'Fix add()' } });
  const first = await waitForRun(app, project.id, created.data.id);
  assert.equal(first.status, 'completed');
  assert.equal(calls, 2);
  const callsAfterFirst = calls;
  const workItemId = first.work_item_id;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM checkpoints WHERE work_item_id = ?').get(workItemId).c, 1);
  // Simulate the process dying after the checkpoint committed but before the
  // prompt row was finalized: the durable row is queued again with its evidence.
  await scheduler.stop({ timeoutMs: 200 });
  db.prepare("UPDATE prompt_runs SET status='queued', completed_at=NULL, lease_owner=NULL, lease_expires_at=NULL WHERE id=?").run(first.id);
  scheduler.start();
  const resumed = await waitForRun(app, project.id, created.data.id);
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.work_item_id, workItemId);
  assert.equal(calls, callsAfterFirst, 'agent/model must not be invoked again when evidence is already committed');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items WHERE project_id = ?').get(project.id).c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM checkpoints WHERE work_item_id = ?').get(workItemId).c, 1);
  assert.ok(resumed.steps.some((step) => step.label === 'Checkpoint resumed'));
});

test('P0-002: a missing execution directory fails closed and no provider or agent runs', async (t) => {
  const repo = fixtureRepo('missing-dir');
  let modelCalls = 0;
  const ctx = boot({ codingModelCall: async () => { modelCalls++; return '{}'; } });
  const { app, db, scheduler } = ctx;
  t.after(() => scheduler.stop({ timeoutMs: 100 }));
  seedLocalModel(db);
  const project = (await requestJson(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: ctx.bootstrap.workspaceId, name: 'Missing Dir', repoPath: repo } })).data.project;
  rmSync(repo, { recursive: true, force: true });
  const created = await requestJson(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, mode: 'execute', promptText: 'Change code' } });
  const run = await waitForRun(app, project.id, created.data.id);
  assert.equal(run.status, 'blocked');
  assert.match(run.error, /local_path is missing|inaccessible|not a directory|repository local_path/i);
  assert.equal(modelCalls, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM checkpoints WHERE work_item_id = ?').get(run.work_item_id).c, 0);
  assert.equal(db.prepare('SELECT stage FROM work_items WHERE id = ?').get(run.work_item_id).stage, 'blocked');
  assert.equal(existsSync(repo), false);
});

test('P0-009: attachment, prompt and work-item lookups cannot cross project boundaries', async () => {
  const { app, bootstrap } = boot({ codingModelCall: async () => 'not used' });
  const post = (path, body) => requestJson(app, path, { method: 'POST', body });
  const a = (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Isolation A' })).data.project;
  const b = (await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'Isolation B' })).data.project;
  await post(`/api/v1/projects/${b.id}/activate`, {});
  const fd = new FormData();
  fd.append('projectId', a.id);
  fd.append('file', new Blob(['secret for A'], { type: 'text/plain' }), 'a.txt');
  const up = await app.request('/api/v1/attachments', { method: 'POST', body: fd });
  assert.equal(up.status, 201);
  const att = await up.json();
  // Missing ownership scope is refused; B cannot read A's bytes.
  assert.equal((await app.request(`/api/v1/attachments/${att.id}/file`)).status, 400);
  assert.equal((await app.request(`/api/v1/attachments/${att.id}/file?projectId=${b.id}`)).status, 404);
  assert.equal((await app.request(`/api/v1/attachments/${att.id}/file?projectId=${a.id}`)).status, 200);
  // A prompt in B cannot claim an attachment owned by A.
  const crossPrompt = await post('/api/v1/prompts', { projectId: b.id, mode: 'ask', promptText: 'Use A attachment', attachmentIds: [att.id] });
  assert.equal(crossPrompt.res.status, 400);
  assert.match(crossPrompt.data.error, /does not belong/);
  // Linking A's attachment while creating an initiative under B must not succeed.
  const initB = (await post('/api/v1/initiatives', { projectId: b.id, promptText: 'B task', attachmentIds: [att.id] })).data;
  const listB = (await requestJson(app, `/api/v1/initiatives?projectId=${b.id}`)).data.initiatives;
  assert.equal(listB.find((i) => i.id === initB.id).attachments.length, 0);
  const listA = (await requestJson(app, `/api/v1/initiatives?projectId=${a.id}`)).data.initiatives;
  assert.ok(!listA.find((i) => i.id === initB.id));
  // Prompt listing is explicit and isolated.
  const runA = (await post('/api/v1/prompts', { projectId: a.id, mode: 'ask', promptText: 'Conversation for A' })).data;
  assert.equal(runA.projectId, a.id);
  assert.equal((await requestJson(app, '/api/v1/prompts')).res.status, 400);
  assert.ok(!(await requestJson(app, `/api/v1/prompts?projectId=${b.id}`)).data.runs.some((r) => r.id === runA.id));
  // Cancellation with the wrong project scope hides the run.
  assert.equal((await post(`/api/v1/prompts/${runA.id}/cancel`, { projectId: b.id })).res.status, 404);
});

test('P0-008: untrusted hosts/origins are refused; optional bearer token protects data APIs', async () => {
  const { app, bootstrap } = boot();
  assert.equal((await app.request('/api/v1/state/summary', { headers: { host: 'evil.example' } })).status, 403);
  const evil = await app.request('/api/v1/projects', {
    method: 'POST', headers: { host: 'localhost:3985', origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(evil.status, 403);
  assert.match(await evil.text(), /origin not allowed/);
  const same = await app.request('/api/v1/projects', {
    method: 'POST', headers: { host: 'localhost:3985', origin: 'http://localhost:3985', 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: bootstrap.workspaceId, name: 'Trusted' }),
  });
  assert.equal(same.status, 201);
  assert.equal(same.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(same.headers.get('x-frame-options'), 'SAMEORIGIN');

  const old = process.env.SHALL_API_TOKEN;
  process.env.SHALL_API_TOKEN = 'test-only-token';
  try {
    assert.equal((await app.request('/api/v1/health')).status, 200);
    assert.equal((await app.request('/api/v1/state/summary')).status, 401);
    assert.equal((await app.request('/api/v1/state/summary', { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await app.request('/api/v1/state/summary', { headers: { authorization: 'Bearer test-only-token' } })).status, 200);
    assert.equal((await app.request('/api/v1/state/summary', { headers: { 'x-shall-token': 'test-only-token' } })).status, 200);
  } finally {
    if (old === undefined) delete process.env.SHALL_API_TOKEN; else process.env.SHALL_API_TOKEN = old;
  }
});
