// IMM-02 — HTTP-level proof that the governed default rejects same-actor
// goal verification through the real app routes (no env compat override).
// Synthetic temp SQLite only; no network, credentials or spend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

function openTempRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-imm02-goal-http-'));
  const runtime = createApp({ dbPath: join(dir, 'shall-control-center.db'), dataDir: dir, autoStartScheduler: false });
  const cleanup = () => {
    try { runtime.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { runtime, cleanup };
}

async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('IMM-02 HTTP: governed default refuses owner self-verification with a fixed code and blocks completion', async () => {
  assert.equal(process.env.SHALL_GOAL_EVIDENCE_GATE_MODE, undefined, 'this test exercises the governed default');
  const { runtime, cleanup } = openTempRuntime();
  const { app } = runtime;
  try {
    const listed = await req(app, '/api/v1/workspaces');
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const workspaceId = listed.body.workspaces[0].id;
    const createdProject = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'IMM-02 HTTP', workspaceId } });
    assert.equal(createdProject.status, 201, JSON.stringify(createdProject.body));
    const project = createdProject.body.project;

    const created = await req(app, '/api/v1/goals', {
      method: 'POST',
      body: {
        projectId: project.id, title: 'HTTP governed goal', objective: 'Prove same-actor verification is refused over HTTP',
        acceptanceCriteria: [{ id: 'crit_http', text: 'The evidence is independently verified', weight: 1 }],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const goal = created.body.goal;
    assert.equal((await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST', body: {} })).status, 200);
    const verifying = await req(app, `/api/v1/goals/${goal.id}/transition`, { method: 'POST', body: { to: 'verifying' } });
    assert.equal(verifying.status, 200, JSON.stringify(verifying.body));

    const evidence = await req(app, `/api/v1/goals/${goal.id}/evidence`, {
      method: 'POST', body: { criterionId: 'crit_http', kind: 'test', title: 'owner-authored evidence' },
    });
    assert.equal(evidence.status, 201, JSON.stringify(evidence.body));

    const selfVerify = await req(app, `/api/v1/goals/${goal.id}/verify`, {
      method: 'POST', body: { criterionId: 'crit_http', evidenceId: evidence.body.evidence.id },
    });
    assert.equal(selfVerify.status, 409, JSON.stringify(selfVerify.body));
    assert.equal(selfVerify.body.code, 'goals/self-verification-rejected');

    const afterVerify = await req(app, `/api/v1/goals/${goal.id}`);
    assert.equal(afterVerify.body.goal.state, 'verifying');
    assert.equal(afterVerify.body.goal.progress.percent, 0);

    // Incomplete criteria are still refused before the gate is reached.
    const complete = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note: 'not verified' } });
    assert.equal(complete.status, 409);
    assert.equal(complete.body.code, 'goals/incomplete');
    assert.equal((await req(app, `/api/v1/goals/${goal.id}`)).body.goal.state, 'verifying');
  } finally { cleanup(); }
});
