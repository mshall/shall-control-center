import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function request(app, path, method = 'GET', body = undefined) {
  const res = await app.request(`http://localhost${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ } return { res, json, text };
}
async function waitFor(runtime, id, statuses, timeout = 5000) {
  const end = Date.now() + timeout; let row;
  while (Date.now() < end) { row = runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id); if (row && statuses.includes(row.status)) return row; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error(`prompt ${id} did not reach ${statuses.join('/')}: ${row?.status}: ${row?.error ?? ''}`);
}
function setup(codingModelCall) {
  return createApp({ dbPath: ':memory:', autoStartScheduler: true, scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 5000, monitorMs: 20 }, codingModelCall });
}
function models(runtime) {
  runtime.db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_good','ollama','b-good-model','qualified')").run();
  runtime.db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_bad','ollama','a-bad-model','qualified')").run();
  runtime.db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_discovered','ollama','z-discovered-model','discovered')").run();
}

test('V6 explicit local model is invoked with the selected model id and succeeds', async () => {
  const calls = []; const runtime = setup(async (args) => { calls.push(args); return `answer from ${args.model}`; }); try {
    const project = (await request(runtime.app, '/api/v1/projects', 'POST', { name: 'V6 Explicit Model Project', kind: 'greenfield' })).json.project; models(runtime);
    const created = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Explicit model question', mode: 'ask', modelId: 'm_good' });
    assert.equal(created.res.status, 201); assert.equal(created.json.requestedModelId, 'm_good');
    const row = await waitFor(runtime, created.json.id, ['completed']); assert.match(row.output_text, /answer from b-good-model/); assert.equal(calls.length, 1); assert.equal(calls[0].model, 'b-good-model'); assert.equal(calls[0].chat, true); assert.ok(Array.isArray(calls[0].messages));
  } finally { await runtime.scheduler.stop?.(); runtime.db.close(); }
});

test('V6 explicit model failure is reported and never silently substitutes another model', async () => {
  const calls = []; const runtime = setup(async (args) => { calls.push(args.model); throw new Error('daily quota exhausted'); }); try {
    const project = (await request(runtime.app, '/api/v1/projects', 'POST', { name: 'V6 Strict Model Project', kind: 'greenfield' })).json.project; models(runtime);
    const created = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Strict model question', mode: 'ask', modelId: 'm_bad' });
    assert.equal(created.res.status, 201);
    const row = await waitFor(runtime, created.json.id, ['failed']); assert.match(row.error ?? '', /Automatic fallback is disabled for explicit model selection/); assert.deepEqual(calls, ['a-bad-model']); assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'completed'").get().c, 0);
  } finally { await runtime.scheduler.stop?.(); runtime.db.close(); }
});

test('V6 AUTO tries the next eligible local model after exhaustion but never uses a discovered external model', async () => {
  const calls = []; const runtime = setup(async (args) => { calls.push(args.model); if (args.model === 'a-bad-model') throw new Error('daily quota exhausted'); return 'automatic fallback answer'; }); try {
    const project = (await request(runtime.app, '/api/v1/projects', 'POST', { name: 'V6 Auto Fallback Project', kind: 'greenfield' })).json.project; models(runtime);
    const created = await request(runtime.app, '/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Auto model question', mode: 'ask' });
    assert.equal(created.res.status, 201); assert.equal(created.json.requestedModelId, null);
    const row = await waitFor(runtime, created.json.id, ['completed']); assert.match(row.output_text, /automatic fallback answer/); assert.deepEqual(calls, ['a-bad-model', 'b-good-model']); assert.ok(!calls.includes('z-discovered-model'));
    const steps = JSON.parse(runtime.db.prepare('SELECT steps_json FROM prompt_runs WHERE id = ?').get(created.json.id).steps_json).map((s) => `${s.label}: ${s.detail}`).join('\n');
    assert.match(steps, /Automatic routing fallback.*b-good-model/); assert.match(steps, /Model attempt failed.*a-bad-model.*daily quota exhausted/); assert.doesNotMatch(steps, /z-discovered-model/);
  } finally { await runtime.scheduler.stop?.(); runtime.db.close(); }
});
