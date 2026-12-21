// V6.2 regression tests for the durable prompt queue read API:
// newest-anchored stable pagination, accurate queue positions and a
// required explicit workspace on project creation (no implicit fallback).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() {
  // The scheduler is intentionally stopped: these tests exercise durable
  // queued/waiting rows and deterministic read-side ordering only.
  return createApp({ dbPath: ':memory:', autoStartScheduler: false });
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

async function createProject(app, name) {
  // V6.2: project creation names its workspace explicitly. The fixture uses
  // the bootstrap owner's first listed (active) workspace by id.
  const listed = await req(app, '/api/v1/workspaces');
  const workspaceId = listed.body.workspaces[0].id;
  const res = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project;
}

function seedRun(db, { id, projectId, status = 'completed', priority = 'medium', position = 1, createdAt, text = id }) {
  const at = createdAt ?? '2026-01-01T00:00:00.000Z';
  db.prepare(`INSERT INTO prompt_runs
      (id, project_id, prompt_text, title, status, priority, position, created_at, updated_at, mode)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, text, text, status, priority, position, at, at, 'ask');
}

test('V6.2 prompt list: pagination is anchored at the newest runs, never at the oldest history window', async () => {
  const runtime = setup();
  const { app, db } = runtime;
  try {
    const project = await createProject(app, 'Prompt History Project');
    const base = Date.UTC(2026, 0, 1, 0, 0, 0);
    // 205 old completed runs, more than the legacy fixed 200-row window.
    for (let i = 0; i < 205; i++) {
      seedRun(db, {
        id: `pr_old_${String(i).padStart(3, '0')}`, projectId: project.id,
        position: i + 1, createdAt: new Date(base + i * 1000).toISOString(),
      });
    }
    // Recent work that the legacy `ORDER BY created_at ASC LIMIT 200` hid.
    seedRun(db, { id: 'pr_recent_queued', projectId: project.id, status: 'queued', priority: 'high', position: 206, createdAt: new Date(base + 206_000).toISOString() });
    seedRun(db, { id: 'pr_recent_running', projectId: project.id, status: 'running', priority: 'high', position: 207, createdAt: new Date(base + 207_000).toISOString() });

    const first = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.projectId, project.id);
    assert.equal(first.body.total, 207);
    assert.equal(first.body.limit, 200);
    assert.equal(first.body.offset, 0);
    assert.equal(first.body.order, 'asc');
    assert.equal(first.body.hasMore, true);
    assert.equal(first.body.nextOffset, 200);
    assert.equal(first.body.queued, 1);
    assert.equal(first.body.running, 1);
    assert.equal(first.body.runs.length, 200);
    const firstIds = first.body.runs.map((r) => r.id);
    assert.ok(firstIds.includes('pr_recent_queued'), 'recent queued run must be in the default window');
    assert.ok(firstIds.includes('pr_recent_running'), 'recent running run must be in the default window');
    assert.equal(firstIds[firstIds.length - 1], 'pr_recent_running', 'default asc order keeps the newest run last (legacy shell reverses for display)');
    for (let i = 1; i < first.body.runs.length; i++) {
      assert.ok(first.body.runs[i - 1].created_at <= first.body.runs[i].created_at, 'ascending page must be chronological');
    }

    const second = await req(app, `/api/v1/prompts?projectId=${project.id}&offset=200`);
    assert.equal(second.status, 200);
    assert.equal(second.body.runs.length, 7);
    assert.equal(second.body.hasMore, false);
    assert.equal(second.body.nextOffset, null);
    const allIds = [...firstIds, ...second.body.runs.map((r) => r.id)];
    assert.equal(allIds.length, 207);
    assert.equal(new Set(allIds).size, 207, 'offset pages must not overlap or skip runs');

    const descending = await req(app, `/api/v1/prompts?projectId=${project.id}&order=desc&limit=2`);
    assert.equal(descending.status, 200);
    assert.equal(descending.body.order, 'desc');
    assert.deepEqual(descending.body.runs.map((r) => r.id), ['pr_recent_running', 'pr_recent_queued']);
    assert.equal(descending.body.hasMore, true);
    assert.equal(descending.body.nextOffset, 2);

    // Legacy response fields used by the shell and landing UI are preserved.
    const sample = descending.body.runs[0];
    assert.ok(Array.isArray(sample.steps));
    assert.ok(Array.isArray(sample.attachments));
    assert.equal(sample.output_html, null);
    assert.equal(typeof sample.prompt_text, 'string');
    assert.equal(typeof sample.position, 'number');

    // An offset past the end is an honest empty page, not an error.
    const beyond = await req(app, `/api/v1/prompts?projectId=${project.id}&offset=999`);
    assert.equal(beyond.status, 200);
    assert.equal(beyond.body.runs.length, 0);
    assert.equal(beyond.body.hasMore, false);
    assert.equal(beyond.body.nextOffset, null);
  } finally { db.close(); }
});

test('V6.2 prompt list: equal created_at values have a stable rowid tie-break', async () => {
  const runtime = setup();
  const { app, db } = runtime;
  try {
    const project = await createProject(app, 'Tie Break Project');
    const at = '2026-02-01T00:00:00.000Z';
    for (const [index, suffix] of ['a', 'b', 'c'].entries()) {
      seedRun(db, { id: `pr_tie_${suffix}`, projectId: project.id, position: index + 1, createdAt: at });
    }
    const asc = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.deepEqual(asc.body.runs.map((r) => r.id), ['pr_tie_a', 'pr_tie_b', 'pr_tie_c']);
    const ascAgain = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.deepEqual(ascAgain.body.runs.map((r) => r.id), asc.body.runs.map((r) => r.id));

    const desc = await req(app, `/api/v1/prompts?projectId=${project.id}&order=desc`);
    assert.deepEqual(desc.body.runs.map((r) => r.id), ['pr_tie_c', 'pr_tie_b', 'pr_tie_a']);

    // Offset is counted from the newest edge: page 1 = b,c (asc), next = a.
    const firstPage = await req(app, `/api/v1/prompts?projectId=${project.id}&limit=2`);
    assert.deepEqual(firstPage.body.runs.map((r) => r.id), ['pr_tie_b', 'pr_tie_c']);
    assert.equal(firstPage.body.hasMore, true);
    const nextPage = await req(app, `/api/v1/prompts?projectId=${project.id}&limit=2&offset=2`);
    assert.deepEqual(nextPage.body.runs.map((r) => r.id), ['pr_tie_a']);
    assert.equal(nextPage.body.hasMore, false);
  } finally { db.close(); }
});

test('V6.2 prompt list: pagination inputs are validated and explicit-project scope is unchanged', async () => {
  const runtime = setup();
  const { app, db } = runtime;
  try {
    const project = await createProject(app, 'Validation Project');
    for (const query of ['limit=0', 'limit=501', 'limit=abc', 'limit=1.5', 'offset=-1', 'offset=abc', 'offset=1.5', 'offset=1e20', 'order=sideways']) {
      const res = await req(app, `/api/v1/prompts?projectId=${project.id}&${query}`);
      assert.equal(res.status, 400, query);
      assert.match(res.body.error, /limit|offset|order/, query);
    }
    assert.equal((await req(app, '/api/v1/prompts')).status, 400);
    assert.equal((await req(app, '/api/v1/prompts?projectId=p_missing')).status, 404);
    const maxPage = await req(app, `/api/v1/prompts?projectId=${project.id}&limit=500`);
    assert.equal(maxPage.status, 200);
    assert.equal(maxPage.body.runs.length, 0);
    assert.equal(maxPage.body.total, 0);
    assert.equal(maxPage.body.hasMore, false);
    assert.equal(maxPage.body.nextOffset, null);
  } finally { db.close(); }
});

test('V6.2 prompt queue: position is a monotonic per-project ordinal and queuePosition follows scheduler priority order', async () => {
  const runtime = setup();
  const { app, db } = runtime;
  try {
    const project = await createProject(app, 'Queue Positions Project');
    const other = await createProject(app, 'Other Queue Positions Project');
    const post = (body) => req(app, '/api/v1/prompts', { method: 'POST', body: { mode: 'plan', ...body } });

    const first = await post({ projectId: project.id, promptText: 'low first', priority: 'low' });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.position, 1);
    assert.equal(first.body.queuePosition, 1);
    assert.equal(typeof first.body.conversationId, 'string');
    assert.equal(first.body.projectId, project.id);

    const second = await post({ projectId: project.id, promptText: 'critical second', priority: 'critical' });
    assert.equal(second.status, 201);
    assert.equal(second.body.position, 2);
    assert.equal(second.body.queuePosition, 1, 'a critical prompt jumps ahead of older low-priority work');
    const third = await post({ projectId: project.id, promptText: 'low third', priority: 'low' });
    assert.equal(third.status, 201);
    assert.equal(third.body.position, 3);
    assert.equal(third.body.queuePosition, 3);

    const listed = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    const byId = Object.fromEntries(listed.body.runs.map((r) => [r.id, r]));
    assert.deepEqual(listed.body.runs.map((r) => r.position), [1, 2, 3], 'stored positions are distinct insertion ordinals');
    assert.equal(byId[first.body.id].queuePosition, 2);
    assert.equal(byId[second.body.id].queuePosition, 1);
    assert.equal(byId[third.body.id].queuePosition, 3);

    // Queue ranks are per project: another project's queued run starts at 1 and
    // does not consume a rank in this project.
    const otherFirst = await post({ projectId: other.id, promptText: 'other critical', priority: 'critical' });
    assert.equal(otherFirst.status, 201);
    assert.equal(otherFirst.body.position, 1);
    assert.equal(otherFirst.body.queuePosition, 1);
    const listedOther = await req(app, `/api/v1/prompts?projectId=${other.id}`);
    assert.equal(listedOther.body.runs.length, 1);
    assert.equal(listedOther.body.runs[0].queuePosition, 1);

    // Finishing a run frees its rank; non-queued rows report queuePosition null.
    db.prepare("UPDATE prompt_runs SET status = 'completed' WHERE id = ?").run(first.body.id);
    const afterFinish = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    const afterFinishById = Object.fromEntries(afterFinish.body.runs.map((r) => [r.id, r]));
    assert.equal(afterFinish.body.queued, 2);
    assert.equal(afterFinishById[first.body.id].queuePosition, null);
    assert.equal(afterFinishById[second.body.id].queuePosition, 1);
    assert.equal(afterFinishById[third.body.id].queuePosition, 2);

    // After a drained mixed-status history the next `position` continues from
    // MAX(position)+1 instead of colliding with the old queued-count formula.
    const fourth = await post({ projectId: project.id, promptText: 'medium fourth', priority: 'medium' });
    assert.equal(fourth.status, 201);
    assert.equal(fourth.body.position, 4, 'position must not restart at 2 after the queue drained');
    assert.equal(fourth.body.queuePosition, 2, 'critical=1, medium=2, low=3');
    const afterFourth = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    const afterFourthById = Object.fromEntries(afterFourth.body.runs.map((r) => [r.id, r]));
    assert.equal(afterFourthById[third.body.id].queuePosition, 3);

    // queueOnly / waiting rows are not claimable and have no queue rank.
    const waiting = await post({ projectId: project.id, promptText: 'backlog only', priority: 'low', queueOnly: true });
    assert.equal(waiting.status, 201);
    assert.equal(waiting.body.position, 5);
    assert.equal(waiting.body.queuePosition, null);

    // A queued row flagged cancel_requested is skipped by the scheduler, so it
    // must not occupy a visible queue rank either.
    db.prepare('UPDATE prompt_runs SET cancel_requested = 1 WHERE id = ?').run(third.body.id);
    const afterCancelFlag = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    const afterCancelFlagById = Object.fromEntries(afterCancelFlag.body.runs.map((r) => [r.id, r]));
    assert.equal(afterCancelFlagById[third.body.id].queuePosition, null);
    assert.equal(afterCancelFlagById[second.body.id].queuePosition, 1);
    assert.equal(afterCancelFlagById[fourth.body.id].queuePosition, 2);

    // Idempotent replay still returns the original durable position plus the
    // freshly computed live queue rank.
    const replayBody = { projectId: project.id, promptText: 'idempotent critical', priority: 'critical', mode: 'plan', commandId: 'cmd-v62-idem' };
    const created = await post(replayBody);
    assert.equal(created.status, 201);
    assert.equal(created.body.position, 6);
    assert.equal(created.body.queuePosition, 2, 'the older critical run stays first; equal priority keeps created_at order');
    const replay = await post(replayBody);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, created.body.id);
    assert.equal(replay.body.position, 6);
    assert.equal(replay.body.queuePosition, 2, 'the replay reports the same live rank the created row now has');
    const listedAfterReplay = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.equal(listedAfterReplay.body.runs.find((r) => r.id === created.body.id).queuePosition, 2);
  } finally { db.close(); }
});

test('V6.2 project creation: workspaceId is required and explicit; omitted/empty never falls back', async () => {
  const runtime = setup();
  const { app, db } = runtime;
  try {
    const ownerId = runtime.bootstrap.owner.id;
    const ownerWorkspace = db.prepare(`SELECT w.id, w.org_id FROM workspaces w
      JOIN organizations o ON o.id = w.org_id JOIN users u ON u.tenant_id = o.tenant_id
      WHERE u.id = ? ORDER BY w.created_at ASC, w.rowid ASC LIMIT 1`).get(ownerId);
    assert.ok(ownerWorkspace?.id);

    // Two extra workspaces in the owner's org: neither the oldest row, the
    // newest row nor the previously active project may be chosen implicitly.
    db.prepare("INSERT INTO workspaces (id, org_id, name, created_at) VALUES ('w_v62_older', ?, 'Older', '2000-01-01T00:00:00.000Z')").run(ownerWorkspace.org_id);
    db.prepare("INSERT INTO workspaces (id, org_id, name, created_at) VALUES ('w_v62_newer', ?, 'Newer', '2099-01-01T00:00:00.000Z')").run(ownerWorkspace.org_id);
    const activeProject = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Active workspace fixture', workspaceId: 'w_v62_newer' } });
    assert.equal(activeProject.status, 201, JSON.stringify(activeProject.body));
    await req(app, `/api/v1/projects/${activeProject.body.project.id}/activate`, { method: 'POST', body: {} });

    for (const body of [
      { name: 'Omitted workspace project' },
      { name: 'Empty workspaceId project', workspaceId: '' },
      { name: 'Blank workspaceId project', workspaceId: '   ' },
      { name: 'Null workspaceId project', workspaceId: null },
    ]) {
      const refused = await req(app, '/api/v1/projects', { method: 'POST', body });
      assert.equal(refused.status, 400, JSON.stringify(refused.body));
      assert.equal(refused.body.code, 'workspace/required');
    }
    assert.equal(db.prepare("SELECT COUNT(*) c FROM projects WHERE name LIKE '% workspace project' OR name LIKE '% workspaceId project'").get().c, 0,
      'omitted/empty workspaceId must never create a project in a fallback workspace');
    // The previously active project is untouched navigation state only.
    const listedAfter = await req(app, '/api/v1/projects');
    assert.deepEqual(listedAfter.body.projects.filter((p) => p.active).map((p) => p.id), [activeProject.body.project.id]);

    // Explicit workspaceId is honored exactly, including the oldest workspace
    // and the workspace that is not active and not the lifecycle default.
    for (const workspaceId of ['w_v62_older', 'w_v62_newer', ownerWorkspace.id]) {
      const explicit = await req(app, '/api/v1/projects', { method: 'POST', body: { name: `Explicit ${workspaceId}`, workspaceId } });
      assert.equal(explicit.status, 201, JSON.stringify(explicit.body));
      assert.equal(explicit.body.project.workspace_id, workspaceId);
    }

    const missing = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Rejected explicit workspace project', workspaceId: 'w_v62_missing' } });
    assert.equal(missing.status, 404);
    assert.match(missing.body.error, /workspace not found/);
    const nonString = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Rejected explicit workspace project', workspaceId: { id: 'w_v62_older' } } });
    assert.equal(nonString.status, 400);
    assert.equal(nonString.body.code, 'workspace/invalid-input');
    const rejectedCount = db.prepare("SELECT COUNT(*) c FROM projects WHERE name = 'Rejected explicit workspace project'").get().c;
    assert.equal(rejectedCount, 0, 'invalid explicit workspaceId must not create a project in the default workspace');

    // A workspace in another tenant is never accepted.
    db.exec(`
      INSERT INTO tenants (id, slug, name) VALUES ('t_v62_foreign', 'v62-foreign', 'Foreign');
      INSERT INTO organizations (id, tenant_id, name) VALUES ('o_v62_foreign', 't_v62_foreign', 'Foreign Org');
      INSERT INTO workspaces (id, org_id, name) VALUES ('w_v62_foreign', 'o_v62_foreign', 'Foreign Workspace');
    `);
    const foreign = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Foreign workspace project', workspaceId: 'w_v62_foreign' } });
    assert.equal(foreign.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM projects WHERE name = 'Foreign workspace project'").get().c, 0);

    // Prompt list scope guards (projectId) are unchanged by these fixes.
    assert.equal((await req(app, '/api/v1/prompts')).status, 400);
    assert.equal((await req(app, '/api/v1/prompts?projectId=p_missing')).status, 404);
  } finally { db.close(); }
});
