import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path

async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('approved scoped memory is injected into local conversation context without leaking personal/other-project memory or changing the original prompt', async () => {
  const calls = [];
  const runtime = createApp({
    dbPath: ':memory:', autoStartScheduler: false,
    ...localAIAdmissionTestOptions(['qwen2.5-coder:7b']), // W876: allowed local-model path fixture
    codingModelCall: async ({ messages, task, chat }) => { calls.push({ messages, task, chat }); return chat ? 'Synthetic answer grounded in approved memory.' : '{}'; },
  });
  const { app, db, scheduler } = runtime;
  try {
    db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_memory_test','ollama','qwen2.5-coder:7b','Qwen','active')").run();
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Memory Context Project' } })).body.project;
    const other = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Other Memory Project' } })).body.project;
    const addMemory = (body) => req(app, '/api/v1/memory', { method: 'POST', body });
    assert.equal((await addMemory({ projectId: project.id, scope: 'project', title: 'Project verification preference', content: 'Always require independent verification for synthetic-project work.', kind: 'explicit_owner_instruction' })).status, 201);
    assert.equal((await addMemory({ projectId: null, scope: 'global_engineering', title: 'Global accessibility standard', content: 'Accessibility contrast must meet approved standards.', kind: 'explicit_owner_instruction' })).status, 201);
    assert.equal((await addMemory({ projectId: null, scope: 'personal', title: 'Private personal preference', content: 'Never expose this private preference to projects.', kind: 'approved_preference' })).status, 201);
    assert.equal((await addMemory({ projectId: other.id, scope: 'project', title: 'Other project secret', content: 'Never expose other-project memory here.', kind: 'explicit_owner_instruction' })).status, 201);
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'What memory applies to this question?', mode: 'ask', title: 'Memory context question' } });
    assert.equal(prompt.status, 201, JSON.stringify(prompt.body));
    scheduler.start();
    let row;
    for (let i = 0; i < 100; i++) { row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompt.body.id); if (row.status !== 'queued' && row.status !== 'running' && row.status !== 'waiting') break; await sleep(50); }
    await scheduler.stop({ timeoutMs: 1000 });
    assert.equal(row.status, 'completed', row.error ?? 'prompt did not complete');
    assert.equal(calls.length, 1); assert.equal(calls[0].chat, true);
    const system = calls[0].messages.find((m) => m.role === 'system')?.content ?? '';
    const user = calls[0].messages.find((m) => m.role === 'user')?.content ?? '';
    assert.match(system, /Project verification preference/);
    assert.match(system, /Global accessibility standard/);
    assert.doesNotMatch(system, /Never expose this private preference to projects/);
    assert.doesNotMatch(system, /Never expose other-project memory here/);
    assert.match(user, /What memory applies to this question\?/);
    assert.equal(row.prompt_text, 'What memory applies to this question?', 'original prompt text must remain unchanged for traceability');
    assert.match(row.output_text, /Synthetic answer grounded in approved memory/);
    const steps = JSON.parse(row.steps_json || '[]');
    assert.ok(steps.some((s) => s.label === 'Memory' && /2 approved scoped memory item/.test(s.detail)), JSON.stringify(steps));
  } finally { try { await scheduler.stop({ timeoutMs: 100 }); } catch {} runtime.db.close(); }
});
