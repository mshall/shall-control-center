// P0-009 cross-project regression tests for the legacy project-scoped APIs.
// Every test creates two projects (A and B), makes B the active project, and
// proves that A's knowledge, workflow, collaboration, notification and
// outcome data cannot be read or mutated through B (or through no project).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup(opts = {}) {
  const { scheduler, ...rest } = opts;
  return createApp({
    dbPath: ':memory:', ...rest,
    scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 5000, monitorMs: 20, ...scheduler },
  });
}

function client(app) {
  const decode = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
  return {
    get: (path) => app.request(path).then(decode),
    post: (path, body) => app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }).then(decode),
  };
}

async function newProject(c, name) {
  // V6.2: project creation must name its workspace explicitly. The fixture
  // reads the owner's listed workspaces and passes the first active id.
  const listed = await c.get('/api/v1/workspaces');
  assert.equal(listed.status, 200, 'workspace list must be available to the fixture');
  const workspaceId = listed.body.workspaces[0].id;
  const res = await c.post('/api/v1/projects', { name, workspaceId });
  assert.equal(res.status, 201, `project "${name}" should be created`);
  return res.body.project;
}

test('project scope: project-scoped routes refuse a missing or unknown explicit projectId (no active-project fallback)', async () => {
  const { app } = setup();
  const c = client(app);
  const a = await newProject(c, 'Scope A');
  const b = await newProject(c, 'Scope B');
  await c.post(`/api/v1/projects/${b.id}/activate`, {});

  const scopedGets = [
    '/api/v1/knowledge', '/api/v1/knowledge/coverage', '/api/v1/knowledge/export',
    '/api/v1/flow/board', '/api/v1/flow/waiting', '/api/v1/flow/board-full',
    '/api/v1/outcomes', '/api/v1/notifications', '/api/v1/collab/feed', '/api/v1/initiatives',
  ];
  for (const path of scopedGets) {
    const res = await c.get(path);
    assert.equal(res.status, 400, `${path} without projectId must be refused`);
    assert.match(res.body.error, /projectId/);
    const unknown = await c.get(`${path}?projectId=p_missing`);
    assert.equal(unknown.status, 404, `${path} with an unknown project must be 404`);
  }

  // The old outcomes/collab query parameter name is not accepted as a scope.
  assert.equal((await c.get(`/api/v1/outcomes?project=${a.id}`)).status, 400);
  assert.equal((await c.get(`/api/v1/collab/feed?project=${a.id}`)).status, 400);

  for (const [path, body] of [
    ['/api/v1/knowledge', { category: 'architecture', content: 'no target' }],
    ['/api/v1/initiatives', { promptText: 'no target' }],
    ['/api/v1/collab/events', { type: 'TASK_CREATED' }],
  ]) {
    const res = await c.post(path, body);
    assert.equal(res.status, 400, `${path} without projectId must be refused`);
  }

  // Query and body scopes must agree — an ambiguous request is refused.
  const conflict = await c.post(`/api/v1/knowledge?projectId=${b.id}`, {
    projectId: a.id, category: 'architecture', content: 'conflicting scope',
  });
  assert.equal(conflict.status, 400);
  assert.match(conflict.body.error, /must match/);

  // Refused calls wrote nothing to either project.
  assert.equal((await c.get(`/api/v1/knowledge?projectId=${a.id}`)).body.records.length, 0);
  assert.equal((await c.get(`/api/v1/knowledge?projectId=${b.id}`)).body.records.length, 0);
  assert.equal((await c.get(`/api/v1/initiatives?projectId=${a.id}`)).body.initiatives.length, 0);
  assert.equal((await c.get(`/api/v1/initiatives?projectId=${b.id}`)).body.initiatives.length, 0);
});

test('project scope: knowledge list, verify, coverage, export and import stay inside the explicit project', async () => {
  const { app } = setup();
  const c = client(app);
  const a = await newProject(c, 'Knowledge A');
  const b = await newProject(c, 'Knowledge B');
  await c.post(`/api/v1/projects/${b.id}/activate`, {});

  const createdA = await c.post('/api/v1/knowledge', {
    projectId: a.id, category: 'architecture', content: 'A-only architecture secret', classification: 'confidential',
  });
  assert.equal(createdA.status, 201);
  const createdB = await c.post('/api/v1/knowledge', {
    projectId: b.id, category: 'architecture', content: 'B-only architecture secret',
  });
  assert.equal(createdB.status, 201);

  const listA = await c.get(`/api/v1/knowledge?projectId=${a.id}`);
  assert.equal(listA.status, 200);
  assert.equal(listA.body.records.length, 1);
  assert.equal(listA.body.records[0].project_id, a.id);
  assert.match(listA.body.records[0].content, /A-only/);
  assert.ok(!JSON.stringify(listA.body).includes('B-only'));
  const listB = await c.get(`/api/v1/knowledge?projectId=${b.id}`);
  assert.equal(listB.body.records.length, 1);
  assert.equal(listB.body.records[0].project_id, b.id);
  assert.ok(!JSON.stringify(listB.body).includes('A-only'));

  // Category filter is applied inside the explicit project only.
  const byCategory = await c.get(`/api/v1/knowledge?projectId=${a.id}&category=architecture`);
  assert.equal(byCategory.body.records.length, 1);
  assert.equal((await c.get(`/api/v1/knowledge?projectId=${a.id}&category=delivery`)).body.records.length, 0);

  const covA = await c.get(`/api/v1/knowledge/coverage?projectId=${a.id}`);
  assert.equal(covA.body.projectId, a.id);
  assert.equal(covA.body.coverage.find((x) => x.category === 'architecture').records, 1);
  const covB = await c.get(`/api/v1/knowledge/coverage?projectId=${b.id}`);
  assert.equal(covB.body.coverage.find((x) => x.category === 'architecture').records, 1);

  // B cannot verify A's record; the record stays unverified.
  const crossVerify = await c.post(`/api/v1/knowledge/${createdA.body.id}/verify`, { projectId: b.id, evidence: 'forged scope' });
  assert.equal(crossVerify.status, 404);
  assert.equal((await c.get(`/api/v1/knowledge?projectId=${a.id}`)).body.records[0].verification_status, 'unverified');
  // Missing projectId on a resource-by-id verification is refused outright.
  assert.equal((await c.post(`/api/v1/knowledge/${createdA.body.id}/verify`, { evidence: 'no scope' })).status, 400);
  // The evidence gate is preserved: A + verified project but no evidence → 400.
  assert.equal((await c.post(`/api/v1/knowledge/${createdA.body.id}/verify`, { projectId: a.id })).status, 400);
  const verified = await c.post(`/api/v1/knowledge/${createdA.body.id}/verify`, { projectId: a.id, evidence: 'ADR-001' });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.verificationStatus, 'verified');

  const pkgA = await c.get(`/api/v1/knowledge/export?projectId=${a.id}`);
  assert.equal(pkgA.status, 200);
  assert.equal(pkgA.body.projectId, a.id);
  assert.equal(pkgA.body.records.length, 1);
  assert.match(pkgA.body.records[0].content, /A-only/);
  assert.ok(!JSON.stringify(pkgA.body).includes('B-only'));
  const pkgB = await c.get(`/api/v1/knowledge/export?projectId=${b.id}`);
  assert.equal(pkgB.body.projectId, b.id);
  assert.ok(!JSON.stringify(pkgB.body).includes('A-only'));

  // Importing A's package under B's scope is refused and writes nothing.
  const crossImport = await c.post(`/api/v1/knowledge/import?projectId=${b.id}`, pkgA.body);
  assert.equal(crossImport.status, 400);
  assert.equal((await c.get(`/api/v1/knowledge?projectId=${b.id}`)).body.records.length, 1);
  // A package without a project target is refused.
  const { projectId: _ignored, ...unscopedPkg } = pkgA.body;
  assert.equal((await c.post('/api/v1/knowledge/import', unscopedPkg)).status, 400);
  // Re-importing the same package into its own project remains idempotent.
  const sameImport = await c.post('/api/v1/knowledge/import', pkgA.body);
  assert.equal(sameImport.status, 200);
  assert.equal(sameImport.body.projectId, a.id);
  assert.equal(sameImport.body.imported, 0);
  assert.equal(sameImport.body.unchanged, 1);

  // Project context + export are addressed by the project path and only ever
  // return that project's records.
  const ctxA = await c.get(`/api/v1/projects/${a.id}/context`);
  assert.equal(ctxA.status, 200);
  assert.equal(ctxA.body.project.id, a.id);
  assert.equal(ctxA.body.records.length, 1);
  assert.match(ctxA.body.records[0].preview, /A-only/);
  assert.ok(!JSON.stringify(ctxA.body).includes('B-only'));
  const ctxB = await c.get(`/api/v1/projects/${b.id}/context`);
  assert.equal(ctxB.body.records.length, 1);
  assert.ok(!JSON.stringify(ctxB.body).includes('A-only'));
  const ctxExportA = await c.get(`/api/v1/projects/${a.id}/context/export`);
  assert.equal(ctxExportA.status, 200);
  assert.equal(ctxExportA.body.projectId, a.id);
  assert.match(ctxExportA.body.records[0].content, /A-only/);
  assert.ok(!JSON.stringify(ctxExportA.body).includes('B-only'));
  assert.equal((await c.get(`/api/v1/projects/${a.id}/context?projectId=${b.id}`)).status, 400);
  assert.equal((await c.get(`/api/v1/projects/${a.id}/context/export?projectId=${b.id}`)).status, 400);

  // The category catalogue is static and global by design.
  assert.equal((await c.get('/api/v1/knowledge/categories')).status, 200);
});

test('project scope: flow detail, transitions, routing, DoD, teams, timeline, delete/restore and decompose are bound to the explicit project', async () => {
  const { app, db } = setup();
  const c = client(app);
  const a = await newProject(c, 'Flow A');
  const b = await newProject(c, 'Flow B');
  await c.post(`/api/v1/projects/${b.id}/activate`, {});
  assert.equal((await c.post('/api/v1/agents/bootstrap')).status, 201);
  const agents = (await c.get('/api/v1/agents')).body.agents;
  const engineer = agents.find((x) => x.role === 'backend_engineer');
  const coordinator = agents.find((x) => x.role === 'coordinator');

  const itemA = (await c.post('/api/v1/initiatives', { projectId: a.id, promptText: 'A confidential flow item' })).body;
  const itemB = (await c.post('/api/v1/initiatives', { projectId: b.id, promptText: 'B confidential flow item' })).body;
  assert.equal(itemA.projectId, a.id);
  assert.equal(itemB.projectId, b.id);

  // Initiatives listing is explicit and isolated.
  const listA = await c.get(`/api/v1/initiatives?projectId=${a.id}`);
  assert.deepEqual(listA.body.initiatives.map((i) => i.id), [itemA.id]);
  assert.ok(!JSON.stringify(listA.body).includes('B confidential'));
  const listB = await c.get(`/api/v1/initiatives?projectId=${b.id}`);
  assert.deepEqual(listB.body.initiatives.map((i) => i.id), [itemB.id]);
  assert.ok(!JSON.stringify(listB.body).includes('A confidential'));

  // Work item detail / history / DoD: wrong project hides the item.
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}?projectId=${b.id}`)).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}`)).status, 400);
  const detailA = await c.get(`/api/v1/flow/${itemA.id}?projectId=${a.id}`);
  assert.equal(detailA.status, 200);
  assert.equal(detailA.body.item.id, itemA.id);
  assert.equal(detailA.body.item.project_id, a.id);
  assert.ok(Array.isArray(detailA.body.history) && Array.isArray(detailA.body.team));
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/history?projectId=${b.id}`)).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/history?projectId=${a.id}`)).status, 200);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/dod?projectId=${b.id}`)).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/dod?projectId=${a.id}`)).status, 200);

  // Team view and assignment cannot be reached through the other project.
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/team?projectId=${b.id}`)).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/team`)).status, 400);
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/assign`, { agentId: engineer.id, projectId: b.id })).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/team?projectId=${a.id}`)).body.team.length, 0);
  const assigned = await c.post(`/api/v1/flow/${itemA.id}/assign`, { agentId: engineer.id, projectId: a.id });
  assert.equal(assigned.status, 201);
  const teamA = await c.get(`/api/v1/flow/${itemA.id}/team?projectId=${a.id}`);
  assert.equal(teamA.body.team.length, 1);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/team?projectId=${b.id}`)).status, 404);
  // Single-owner rule preserved: a second coordinator is still refused.
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/assign`, { agentId: engineer.id, projectId: a.id })).status, 201);
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/assign`, { agentId: coordinator.id, projectId: a.id })).status, 201);
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/assign`, { agentId: coordinator.id, projectId: a.id })).status, 400);

  // Timeline: publish an A event, then read the A timeline; B cannot see it.
  const eventA = await c.post('/api/v1/collab/events', {
    projectId: a.id, workItemId: itemA.id, type: 'AGENT_BLOCKED', actorKind: 'agent', payload: { summary: 'A blocker' },
  });
  assert.equal(eventA.status, 201);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/timeline?projectId=${b.id}`)).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/timeline`)).status, 400);
  const timelineA = await c.get(`/api/v1/flow/${itemA.id}/timeline?projectId=${a.id}`);
  assert.equal(timelineA.status, 200);
  assert.ok(timelineA.body.timeline.some((e) => e.id === eventA.body.event.id));
  assert.ok(!JSON.stringify(timelineA.body).includes('B confidential'));

  // Transitions: wrong project or missing project is refused and the item is
  // untouched; the guarded stage machine still applies in the right project.
  const crossTransition = await c.post(`/api/v1/flow/${itemA.id}/transition`, { to: 'in_progress', projectId: b.id });
  assert.equal(crossTransition.status, 404);
  const missingTransition = await c.post(`/api/v1/flow/${itemA.id}/transition`, { to: 'in_progress' });
  assert.equal(missingTransition.status, 400);
  const conflictingTransition = await c.post(`/api/v1/flow/${itemA.id}/transition?projectId=${b.id}`, { to: 'in_progress', projectId: a.id });
  assert.equal(conflictingTransition.status, 400);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}?projectId=${a.id}`)).body.item.stage, 'backlog');
  const moved = await c.post(`/api/v1/flow/${itemA.id}/transition`, { to: 'in_progress', projectId: a.id });
  assert.equal(moved.status, 200);
  // Query-string scope is accepted for mutations too.
  const movedAgain = await c.post(`/api/v1/flow/${itemA.id}/transition?projectId=${a.id}`, { to: 'to_do' });
  assert.equal(movedAgain.status, 200);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}?projectId=${a.id}`)).body.item.stage, 'to_do');

  // Routing: a cross-project call creates no decision and cannot read one.
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/route`, { projectId: b.id })).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/routing?projectId=${a.id}`)).status, 404);
  const routed = await c.post(`/api/v1/flow/${itemA.id}/route`, { projectId: a.id });
  assert.equal(routed.status, 201);
  const routingA = await c.get(`/api/v1/flow/${itemA.id}/routing?projectId=${a.id}`);
  assert.equal(routingA.status, 200);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/routing?projectId=${b.id}`)).status, 404);
  // Role-based routing is equally scoped.
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/route-role`, { role: 'backend-engineer', projectId: b.id })).status, 404);
  const routedRole = await c.post(`/api/v1/flow/${itemA.id}/route-role`, { role: 'backend-engineer', projectId: a.id });
  assert.equal(routedRole.status, 200);
  assert.ok(Array.isArray(routedRole.body.rationale));

  // Decomposition: wrong project creates no children; own project works.
  const crossDecompose = await c.post(`/api/v1/flow/${itemA.id}/decompose`, { projectId: b.id, assist: false });
  assert.equal(crossDecompose.status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items WHERE parent_id = ?').get(itemA.id).c, 0);
  const decomposed = await c.post(`/api/v1/flow/${itemA.id}/decompose`, { projectId: a.id, assist: false });
  assert.equal(decomposed.status, 201);
  assert.ok(decomposed.body.children.length > 0);
  assert.ok(decomposed.body.children.every((ch) => ch.project_id === a.id));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items WHERE parent_id = ? AND project_id <> ?').get(itemA.id, a.id).c, 0);
  // Decomposition does not leak into B's board.
  const fullB = await c.get(`/api/v1/flow/board-full?projectId=${b.id}`);
  assert.equal(fullB.body.total, 1);

  // Soft delete / restore are project-bound.
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/delete`, { projectId: b.id, reason: 'cross' })).status, 404);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}?projectId=${a.id}`)).body.item.deleted_at, null);
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/delete`, { projectId: a.id, reason: 'scope test' })).status, 200);
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/restore`, { projectId: b.id })).status, 404);
  const restored = await c.post(`/api/v1/flow/${itemA.id}/restore`, { projectId: a.id });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.restored, true);

  // Definition of Done gate preserved: done without evidence is refused, then
  // without a completed DoD is refused, and a recorded owner override passes.
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/transition`, { to: 'done', projectId: a.id })).status, 400);
  const dodBlocked = await c.post(`/api/v1/flow/${itemA.id}/transition`, { to: 'done', evidence: 'tests pass', projectId: a.id });
  assert.equal(dodBlocked.status, 400);
  assert.match(dodBlocked.body.error, /Definition of Done not met/);
  const done = await c.post(`/api/v1/flow/${itemA.id}/transition`, {
    to: 'done', evidence: 'tests pass', projectId: a.id, dodOverride: true, dodOverrideReason: 'owner accepted in scope test',
  });
  assert.equal(done.status, 200);

  // Execution dispatch is bound to the explicit project as well.
  assert.equal((await c.post(`/api/v1/execute/${itemA.id}`, { projectId: b.id })).status, 404);
  assert.equal((await c.post(`/api/v1/execute/${itemA.id}`, {})).status, 400);
});

test('project scope: board, waiting, board-full and outcomes only count the explicit project', async () => {
  const { app } = setup();
  const c = client(app);
  const a = await newProject(c, 'Lists A');
  const b = await newProject(c, 'Lists B');
  await c.post(`/api/v1/projects/${b.id}/activate`, {});

  const itemA = (await c.post('/api/v1/initiatives', { projectId: a.id, promptText: 'A list task' })).body;
  const itemB = (await c.post('/api/v1/initiatives', { projectId: b.id, promptText: 'B list task' })).body;

  const boardA = await c.get(`/api/v1/flow/board?projectId=${a.id}`);
  assert.equal(boardA.status, 200);
  assert.equal(boardA.body.projectId, a.id);
  assert.deepEqual(boardA.body.board, [{ stage: 'backlog', count: 1 }]);
  const boardB = await c.get(`/api/v1/flow/board?projectId=${b.id}`);
  assert.deepEqual(boardB.body.board, [{ stage: 'backlog', count: 1 }]);
  assert.equal((await c.get('/api/v1/flow/board')).status, 400);

  const fullA = await c.get(`/api/v1/flow/board-full?projectId=${a.id}`);
  assert.equal(fullA.status, 200);
  assert.equal(fullA.body.projectId, a.id);
  assert.equal(fullA.body.total, 1);
  assert.equal(fullA.body.stages.backlog[0].id, itemA.id);
  assert.ok(!JSON.stringify(fullA.body).includes('B list task'));
  const fullB = await c.get(`/api/v1/flow/board-full?projectId=${b.id}`);
  assert.equal(fullB.body.stages.backlog[0].id, itemB.id);
  assert.ok(!JSON.stringify(fullB.body).includes('A list task'));
  assert.equal((await c.get('/api/v1/flow/board-full')).status, 400);

  // Waiting list only shows the explicit project's waiting items.
  assert.equal((await c.post(`/api/v1/flow/${itemA.id}/transition`, { to: 'waiting_for_agent', projectId: a.id })).status, 200);
  const waitingA = await c.get(`/api/v1/flow/waiting?projectId=${a.id}`);
  assert.equal(waitingA.status, 200);
  assert.equal(waitingA.body.projectId, a.id);
  assert.deepEqual(waitingA.body.waiting.map((w) => w.id), [itemA.id]);
  const waitingB = await c.get(`/api/v1/flow/waiting?projectId=${b.id}`);
  assert.equal(waitingB.body.waiting.length, 0);
  assert.equal((await c.get('/api/v1/flow/waiting')).status, 400);

  // Soft-deleted rows stay in their own project's deleted column.
  assert.equal((await c.post(`/api/v1/flow/${itemB.id}/delete`, { projectId: b.id, reason: 'scope test' })).status, 200);
  assert.equal((await c.get(`/api/v1/flow/board-full?projectId=${a.id}`)).body.deleted.length, 0);
  const deletedB = await c.get(`/api/v1/flow/board-full?projectId=${b.id}`);
  assert.equal(deletedB.body.deleted.length, 1);
  assert.equal(deletedB.body.deleted[0].id, itemB.id);
  assert.equal((await c.post(`/api/v1/flow/${itemB.id}/restore`, { projectId: b.id })).status, 200);

  // Complete A only, then outcomes must not include B's work.
  const doneA = await c.post(`/api/v1/flow/${itemA.id}/transition`, {
    to: 'done', evidence: 'scope test evidence', dodOverride: true, dodOverrideReason: 'scope test override', projectId: a.id,
  });
  assert.equal(doneA.status, 200);
  const outA = await c.get(`/api/v1/outcomes?projectId=${a.id}`);
  assert.equal(outA.status, 200);
  assert.equal(outA.body.scope, a.id);
  assert.equal(outA.body.dora.completedInWindow, 1);
  assert.deepEqual(outA.body.report.doneItems.map((d) => d.id), [itemA.id]);
  assert.ok(!JSON.stringify(outA.body).includes('B list task'));
  const outB = await c.get(`/api/v1/outcomes?projectId=${b.id}`);
  assert.equal(outB.status, 200);
  assert.equal(outB.body.scope, b.id);
  assert.equal(outB.body.dora.completedInWindow, 0);
  assert.equal(outB.body.report.doneItems.length, 0);
  assert.ok(!JSON.stringify(outB.body).includes('A list task'));
  assert.deepEqual(outB.body.report.stageDistribution.map((s) => [s.stage, s.c]), [['backlog', 1]]);
  // There is no implicit all-projects view anymore.
  assert.equal((await c.get('/api/v1/outcomes')).status, 400);
  assert.equal((await c.get(`/api/v1/outcomes?project=${a.id}`)).status, 400);
});

test('project scope: collaboration events, feed and timeline cannot cross projects', async () => {
  const { app, db } = setup();
  const c = client(app);
  const a = await newProject(c, 'Collab A');
  const b = await newProject(c, 'Collab B');
  await c.post(`/api/v1/projects/${b.id}/activate`, {});
  const itemA = (await c.post('/api/v1/initiatives', { projectId: a.id, promptText: 'Collab A item' })).body;
  const itemB = (await c.post('/api/v1/initiatives', { projectId: b.id, promptText: 'Collab B item' })).body;

  const eventA = await c.post('/api/v1/collab/events', {
    projectId: a.id, workItemId: itemA.id, type: 'AGENT_BLOCKED', actorKind: 'agent',
    payload: { summary: 'A blocker' }, dedupKey: 'scope-dedup-key',
  });
  assert.equal(eventA.status, 201);
  assert.equal(eventA.body.event.project_id, a.id);
  const eventB = await c.post('/api/v1/collab/events', {
    projectId: b.id, workItemId: itemB.id, type: 'TEST_FAILED', actorKind: 'agent', payload: { summary: 'B failure' },
  });
  assert.equal(eventB.status, 201);
  assert.equal(eventB.body.event.project_id, b.id);

  const feedA = await c.get(`/api/v1/collab/feed?projectId=${a.id}`);
  assert.equal(feedA.status, 200);
  assert.equal(feedA.body.projectId, a.id);
  assert.deepEqual(feedA.body.events.map((e) => e.id), [eventA.body.event.id]);
  assert.ok(!JSON.stringify(feedA.body).includes('B failure'));
  const feedB = await c.get(`/api/v1/collab/feed?projectId=${b.id}`);
  assert.deepEqual(feedB.body.events.map((e) => e.id), [eventB.body.event.id]);
  assert.ok(!JSON.stringify(feedB.body).includes('A blocker'));

  // Feed and timeline demand an explicit target; the old `project` alias is gone.
  assert.equal((await c.get('/api/v1/collab/feed')).status, 400);
  assert.equal((await c.get(`/api/v1/collab/feed?project=${a.id}`)).status, 400);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/timeline`)).status, 400);
  assert.equal((await c.get(`/api/v1/flow/${itemA.id}/timeline?projectId=${b.id}`)).status, 404);
  const timelineA = await c.get(`/api/v1/flow/${itemA.id}/timeline?projectId=${a.id}`);
  assert.deepEqual(timelineA.body.timeline.map((e) => e.id), [eventA.body.event.id]);

  // An event cannot be filed under B while pointing at A's work item.
  const crossWorkItem = await c.post('/api/v1/collab/events', {
    projectId: b.id, workItemId: itemA.id, type: 'AGENT_BLOCKED', actorKind: 'agent',
  });
  assert.equal(crossWorkItem.status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_events WHERE project_id = ?').get(b.id).c, 1);

  // A dedupKey owned by another project must not echo that project's event back.
  const crossDedup = await c.post('/api/v1/collab/events', {
    projectId: b.id, workItemId: itemB.id, type: 'AGENT_BLOCKED', actorKind: 'agent', dedupKey: 'scope-dedup-key',
  });
  assert.equal(crossDedup.status, 409);
  assert.match(crossDedup.body.error, /another project/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_events WHERE project_id = ?').get(b.id).c, 1);
  // Same-project dedup still returns the original event (existing behavior).
  const sameDedup = await c.post('/api/v1/collab/events', {
    projectId: a.id, workItemId: itemA.id, type: 'AGENT_BLOCKED', actorKind: 'agent', dedupKey: 'scope-dedup-key',
  });
  assert.equal(sameDedup.status, 201);
  assert.equal(sameDedup.body.duplicated, true);
  assert.equal(sameDedup.body.event.id, eventA.body.event.id);

  // A causation link into another project is refused.
  const crossCause = await c.post('/api/v1/collab/events', {
    projectId: b.id, workItemId: itemB.id, type: 'TASK_CREATED', actorKind: 'system', causationId: eventA.body.event.id,
  });
  assert.equal(crossCause.status, 400);
  // And an event with no explicit project is refused.
  assert.equal((await c.post('/api/v1/collab/events', { type: 'TASK_CREATED', workItemId: itemA.id })).status, 400);
  // The refused calls left B's feed untouched.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM agent_events WHERE project_id = ?').get(b.id).c, 1);
});

test('project scope: notifications list, unread counts and read state are isolated per explicit project', async () => {
  const { app, db } = setup();
  const c = client(app);
  const a = await newProject(c, 'Notify A');
  const b = await newProject(c, 'Notify B');
  await c.post(`/api/v1/projects/${b.id}/activate`, {});
  const itemA = (await c.post('/api/v1/initiatives', { projectId: a.id, promptText: 'Notify A item' })).body;
  const itemB = (await c.post('/api/v1/initiatives', { projectId: b.id, promptText: 'Notify B item' })).body;

  // notifications has no project column: ownership is derived from ref_id only.
  const insert = db.prepare('INSERT INTO notifications (id, type, severity, title, body, ref_id) VALUES (?,?,?,?,?,?)');
  insert.run('nt_a1', 'work.item', 'info', 'A notification one', 'for A', itemA.id);
  insert.run('nt_a2', 'work.item', 'warning', 'A notification two', 'for A too', itemA.id);
  insert.run('nt_b1', 'work.item', 'critical', 'B notification', 'for B', itemB.id);
  insert.run('nt_global', 'budget.warning', 'warning', 'Platform-wide notification', 'no project ref', null);
  insert.run('nt_foreign_ref', 'work.item', 'info', 'Unattributed notification', 'unknown ref', 'wi_does_not_exist');
  insert.run('nt_direct_a', 'project.updated', 'info', 'A project notification', 'direct project ref', a.id);

  const listA = await c.get(`/api/v1/notifications?projectId=${a.id}`);
  assert.equal(listA.status, 200);
  assert.equal(listA.body.projectId, a.id);
  assert.deepEqual(listA.body.notifications.map((n) => n.id).sort(), ['nt_a1', 'nt_a2', 'nt_direct_a']);
  assert.equal(listA.body.unread, 3);
  assert.ok(!JSON.stringify(listA.body).includes('B notification'));
  assert.ok(!JSON.stringify(listA.body).includes('Platform-wide'));
  assert.ok(!JSON.stringify(listA.body).includes('Unattributed'));

  const unreadA = await c.get(`/api/v1/notifications?projectId=${a.id}&unread=1`);
  assert.equal(unreadA.body.notifications.length, 3);
  assert.equal((await c.get(`/api/v1/notifications?projectId=${a.id}&unread=1`)).body.unread, 3);

  const listB = await c.get(`/api/v1/notifications?projectId=${b.id}`);
  assert.deepEqual(listB.body.notifications.map((n) => n.id), ['nt_b1']);
  assert.equal(listB.body.unread, 1);

  // Missing scope is refused; B cannot mark A's notification read.
  assert.equal((await c.get('/api/v1/notifications')).status, 400);
  assert.equal((await c.post('/api/v1/notifications/nt_a1/read', { projectId: b.id })).status, 404);
  assert.equal((await c.post('/api/v1/notifications/nt_a1/read', {})).status, 400);
  assert.equal(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_a1'").get().read_at, null);
  assert.equal(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_global'").get().read_at, null);

  // read-all with B marks only B's notification.
  const readAllB = await c.post('/api/v1/notifications/read-all', { projectId: b.id });
  assert.equal(readAllB.status, 200);
  assert.equal(readAllB.body.marked, 1);
  assert.notEqual(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_b1'").get().read_at, null);
  assert.equal(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_a1'").get().read_at, null);
  assert.equal(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_global'").get().read_at, null);

  // Single read accepts a query-string scope and is bound to the project.
  const readA = await c.post(`/api/v1/notifications/nt_a1/read?projectId=${a.id}`);
  assert.equal(readA.status, 200);
  assert.equal(readA.body.read, true);
  // read-all with A marks only the remaining A notifications.
  const readAllA = await c.post('/api/v1/notifications/read-all', { projectId: a.id });
  assert.equal(readAllA.status, 200);
  assert.equal(readAllA.body.marked, 2);
  assert.notEqual(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_a2'").get().read_at, null);
  assert.notEqual(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_direct_a'").get().read_at, null);
  assert.equal(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_global'").get().read_at, null);
  assert.equal(db.prepare("SELECT read_at FROM notifications WHERE id = 'nt_foreign_ref'").get().read_at, null);
  // Platform-wide and unattributed notifications never appear in a project list.
  assert.equal((await c.get(`/api/v1/notifications?projectId=${a.id}`)).body.unread, 0);
  assert.equal((await c.get(`/api/v1/notifications?projectId=${b.id}`)).body.unread, 0);
});

test('project scope: path-addressed project endpoints reject a mismatched projectId assertion', async () => {
  const { app } = setup();
  const c = client(app);
  const a = await newProject(c, 'Path A');
  const b = await newProject(c, 'Path B');
  assert.equal((await c.get(`/api/v1/projects/${a.id}/context?projectId=${b.id}`)).status, 400);
  assert.equal((await c.get(`/api/v1/projects/${a.id}/context/export?projectId=${b.id}`)).status, 400);
  assert.equal((await c.get(`/api/v1/projects/${a.id}/team?projectId=${b.id}`)).status, 400);
  assert.equal((await c.post(`/api/v1/projects/${a.id}/team?projectId=${b.id}`, { template: 'standard' })).status, 400);
  assert.equal((await c.get(`/api/v1/projects/${a.id}/team`)).status, 200);
  // Unknown projects are 404 — no implicit creation of a personal project.
  assert.equal((await c.get('/api/v1/projects/p_missing/context')).status, 404);
  assert.equal((await c.get('/api/v1/projects/p_missing/context/export')).status, 404);
  assert.equal((await c.get('/api/v1/projects/p_missing/team')).status, 404);
});
