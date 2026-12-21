// V6.2 explicit workspace contract.
//
// POST /api/v1/projects and PATCH /api/v1/projects/:id/workspace must name an
// explicit, active, owner-tenant workspace. Omitted, empty, mismatched, unknown,
// cross-tenant, cross-organization and archived targets are rejected without
// any fallback to the first/oldest workspace or the previously active project.
// The classic shell project modal loads workspaces from the API and requires an
// explicit owner selection before it POSTs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { renderShell } from '../src/shell.js';

function setup() {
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

async function createWorkspace(app, organizationId, name) {
  const res = await req(app, '/api/v1/workspaces', { method: 'POST', body: { organizationId, name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.workspace;
}

async function createProject(app, workspaceId, name, extra = {}) {
  assert.ok(workspaceId, 'createProject fixture requires an explicit workspaceId');
  const res = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId, ...extra } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project;
}

function seedForeignTenant(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t_v62_foreign', 'v62-foreign', 'Foreign');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o_v62_foreign', 't_v62_foreign', 'Foreign Org');
    INSERT INTO workspaces (id, org_id, name) VALUES ('w_v62_foreign', 'o_v62_foreign', 'Foreign Workspace');
  `);
}

function seedSecondOwnerOrg(db, bootstrap) {
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, (SELECT tenant_id FROM organizations WHERE id = ?), ?)')
    .run('o_v62_second', bootstrap.orgId, 'Second Org');
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES (?, ?, 'org_owner')")
    .run('o_v62_second', bootstrap.owner.id);
}

test('V6.2 explicit workspace: POST /projects requires an explicit active owner workspace and never falls back', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    seedForeignTenant(db);
    seedSecondOwnerOrg(db, bootstrap);
    const boot = (await req(app, '/api/v1/workspaces')).body.workspaces[0];
    const alpha = await createWorkspace(app, bootstrap.orgId, 'Alpha');
    const beta = await createWorkspace(app, bootstrap.orgId, 'Beta');
    // An older row exists: the removed oldest-workspace fallback would have
    // chosen it for an omitted/empty workspaceId.
    db.prepare("INSERT INTO workspaces (id, org_id, name, created_at) VALUES ('w_v62_oldest', ?, 'Oldest', '2000-01-01T00:00:00.000Z')").run(bootstrap.orgId);
    const prior = await createProject(app, beta.id, 'Previously active project');
    await req(app, `/api/v1/projects/${prior.id}/activate`, { method: 'POST', body: {} });

    const before = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
    const missing = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'No workspace' } });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'workspace/required');
    assert.match(missing.body.error, /workspaceId is required/);
    for (const body of [
      { name: 'Empty workspace', workspaceId: '' },
      { name: 'Blank workspace', workspaceId: '  ' },
      { name: 'Null workspace', workspaceId: null },
    ]) {
      const res = await req(app, '/api/v1/projects', { method: 'POST', body });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, 'workspace/required');
    }
    for (const workspaceId of [42, { id: alpha.id }, ['w']]) {
      const res = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Bad type', workspaceId } });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, 'workspace/invalid-input');
    }
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, before, 'refused creations must not write a project');
    const activeAfter = (await req(app, '/api/v1/projects')).body.projects.find((p) => p.active);
    assert.equal(activeAfter.id, prior.id, 'the previously active project is neither consulted nor changed');

    for (const workspaceId of ['w_v62_missing', 'w_v62_foreign']) {
      const res = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Unknown workspace', workspaceId } });
      assert.equal(res.status, 404, JSON.stringify(res.body));
      assert.equal(res.body.code, 'workspace/not-found');
    }
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, before);

    // Body + query workspace ids must agree; conflicting ids never reach INSERT.
    const mismatch = await req(app, `/api/v1/projects?workspaceId=${alpha.id}`, { method: 'POST', body: { name: 'Conflicting ids', workspaceId: beta.id } });
    assert.equal(mismatch.status, 400, JSON.stringify(mismatch.body));
    assert.equal(mismatch.body.code, 'workspace/id-mismatch');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, before);

    // organizationId, when asserted, must be the selected workspace's own org.
    const orgMismatch = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Wrong org', workspaceId: alpha.id, organizationId: 'o_v62_second' } });
    assert.equal(orgMismatch.status, 409, JSON.stringify(orgMismatch.body));
    assert.equal(orgMismatch.body.code, 'workspace/organization-mismatch');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, before);

    // Explicit active workspaces work in body, in query, or in both when equal.
    const viaBody = await createProject(app, alpha.id, 'Via body');
    assert.equal(viaBody.workspaceId, alpha.id);
    const viaQuery = await req(app, `/api/v1/projects?workspaceId=${beta.id}`, { method: 'POST', body: { name: 'Via query' } });
    assert.equal(viaQuery.status, 201, JSON.stringify(viaQuery.body));
    assert.equal(viaQuery.body.project.workspaceId, beta.id);
    const viaBoth = await req(app, `/api/v1/projects?workspaceId=${boot.id}`, {
      method: 'POST', body: { name: 'Via both', workspaceId: boot.id, organizationId: bootstrap.orgId },
    });
    assert.equal(viaBoth.status, 201, JSON.stringify(viaBoth.body));
    assert.equal(viaBoth.body.project.workspaceId, boot.id);
    assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(viaBody.id).workspace_id, alpha.id,
      'the DB row carries the explicitly selected workspace');
  } finally { await rt.scheduler?.stop?.(); db.close(); }
});

test('V6.2 explicit workspace: archived targets reject creation and moves; authorized move updates only the project workspace', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    seedForeignTenant(db);
    seedSecondOwnerOrg(db, bootstrap);
    const boot = (await req(app, '/api/v1/workspaces')).body.workspaces[0];
    const alpha = await createWorkspace(app, bootstrap.orgId, 'Alpha');
    const beta = await createWorkspace(app, bootstrap.orgId, 'Beta');
    const p = await createProject(app, alpha.id, 'Movable Project', { description: 'Synthetic description', kind: 'existing' });
    const otherProject = await createProject(app, alpha.id, 'Other Alpha Project');
    await req(app, `/api/v1/projects/${otherProject.id}/activate`, { method: 'POST', body: {} });
    const activeBefore = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get().value_json;

    // Archive a non-default workspace: no new projects may land in it.
    const archived = await req(app, `/api/v1/workspaces/${alpha.id}/archive`, { method: 'POST', body: {} });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    const countBefore = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
    const createRefused = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Into archived', workspaceId: alpha.id } });
    assert.equal(createRefused.status, 409, JSON.stringify(createRefused.body));
    assert.equal(createRefused.body.code, 'workspace/archived');
    assert.equal(createRefused.body.details.workspaceId, alpha.id);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, countBefore);

    // Moving OUT of an archived source is allowed (target is active): the
    // already-existing project is not trapped in the archived workspace.
    const out = await req(app, `/api/v1/projects/${otherProject.id}/workspace`, { method: 'PATCH', body: { workspaceId: beta.id, expectedWorkspaceId: alpha.id } });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.moved, true);
    assert.equal(out.body.previousWorkspaceId, alpha.id);
    assert.equal(out.body.project.workspaceId, beta.id);

    // Moving INTO an archived target is refused and changes nothing.
    const intoArchived = await req(app, `/api/v1/projects/${p.id}/workspace`, { method: 'PATCH', body: { workspaceId: alpha.id } });
    assert.equal(intoArchived.status, 409, JSON.stringify(intoArchived.body));
    assert.equal(intoArchived.body.code, 'workspace/archived');
    assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(p.id).workspace_id, alpha.id);

    // Restore → the same target becomes valid.
    assert.equal((await req(app, `/api/v1/workspaces/${alpha.id}/restore`, { method: 'POST', body: {} })).status, 200);
    const moved = await req(app, `/api/v1/projects/${p.id}/workspace`, { method: 'PATCH', body: { workspaceId: beta.id } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.moved, true);
    assert.equal(moved.body.previousWorkspaceId, alpha.id);
    assert.equal(moved.body.project.id, p.id);
    assert.equal(moved.body.project.workspaceId, beta.id);
    assert.equal(moved.body.project.name, 'Movable Project');
    assert.equal(moved.body.project.description, 'Synthetic description');
    assert.equal(moved.body.project.kind, 'existing');
    assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(p.id).workspace_id, beta.id);

    // List/context views reflect the move; filtered lists follow the DB.
    const betaList = await req(app, `/api/v1/projects?workspaceId=${beta.id}`);
    assert.ok(betaList.body.projects.some((x) => x.id === p.id && x.workspaceId === beta.id));
    const alphaList = await req(app, `/api/v1/projects?workspaceId=${alpha.id}`);
    assert.ok(!alphaList.body.projects.some((x) => x.id === p.id));
    const context = await req(app, `/api/v1/projects/${p.id}/context`);
    assert.equal(context.body.project.workspaceId, beta.id);
    const betaWorkspace = (await req(app, `/api/v1/workspaces/${beta.id}`)).body.workspace;
    assert.equal(betaWorkspace.projectCount, 2, 'workspace projectCount reflects the reassignment');
    const alphaWorkspace = (await req(app, `/api/v1/workspaces/${alpha.id}`)).body.workspace;
    assert.equal(alphaWorkspace.projectCount, 0);

    // Moving to the current workspace is an idempotent no-op success.
    const noop = await req(app, `/api/v1/projects/${p.id}/workspace`, { method: 'PATCH', body: { workspaceId: beta.id } });
    assert.equal(noop.status, 200, JSON.stringify(noop.body));
    assert.equal(noop.body.moved, false);
    assert.equal(noop.body.project.workspaceId, beta.id);

    // Optional expectedWorkspaceId precondition: a stale value is 409 (no write)
    // and the matching value authorizes the move.
    const stale = await req(app, `/api/v1/projects/${p.id}/workspace`, { method: 'PATCH', body: { workspaceId: alpha.id, expectedWorkspaceId: alpha.id } });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'project/workspace-conflict');
    assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(p.id).workspace_id, beta.id);
    const guardedMove = await req(app, `/api/v1/projects/${p.id}/workspace`, { method: 'PATCH', body: { workspaceId: alpha.id, expectedWorkspaceId: beta.id } });
    assert.equal(guardedMove.status, 200, JSON.stringify(guardedMove.body));
    assert.equal(guardedMove.body.project.workspaceId, alpha.id);

    // Identifier agreement / validation guards on the move route.
    const movePath = `/api/v1/projects/${p.id}/workspace`;
    const cases = [
      [{ body: {} }, 400, 'workspace/required'],
      [{ body: { workspaceId: '' } }, 400, 'workspace/required'],
      [{ body: { workspaceId: '   ' } }, 400, 'workspace/required'],
      [{ body: { workspaceId: 7 } }, 400, 'workspace/invalid-input'],
      [{ body: { workspaceId: 'w_v62_missing' } }, 404, 'workspace/not-found'],
      [{ body: { workspaceId: 'w_v62_foreign' } }, 404, 'workspace/not-found'],
      [{ body: { workspaceId: beta.id, projectId: otherProject.id } }, 400, undefined],
      [{ path: `${movePath}?projectId=${otherProject.id}`, body: { workspaceId: beta.id } }, 400, undefined],
      [{ path: `${movePath}?workspaceId=${alpha.id}`, body: { workspaceId: beta.id } }, 400, 'workspace/id-mismatch'],
    ];
    for (const [opts, status, code] of cases) {
      const res = await req(app, opts.path ?? movePath, { method: 'PATCH', body: opts.body });
      assert.equal(res.status, status, JSON.stringify({ opts, res: res.body }));
      if (code) assert.equal(res.body.code, code, JSON.stringify(res.body));
      assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(p.id).workspace_id, alpha.id, 'failed moves never change the project');
    }
    const unknownProject = await req(app, '/api/v1/projects/p_v62_missing/workspace', { method: 'PATCH', body: { workspaceId: beta.id } });
    assert.equal(unknownProject.status, 404);

    // A target in another (owner-owned) organization is not a valid move target.
    const otherOrgWorkspace = await createWorkspace(app, 'o_v62_second', 'Other Org Workspace');
    const crossOrg = await req(app, movePath, { method: 'PATCH', body: { workspaceId: otherOrgWorkspace.id } });
    assert.equal(crossOrg.status, 409, JSON.stringify(crossOrg.body));
    assert.equal(crossOrg.body.code, 'workspace/organization-mismatch');
    assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(p.id).workspace_id, alpha.id);

    // Body projectId may repeat the path id; a matching query workspaceId may
    // repeat the body target without ambiguity.
    const agreed = await req(app, `${movePath}?projectId=${p.id}&workspaceId=${beta.id}`, { method: 'PATCH', body: { workspaceId: beta.id, projectId: p.id } });
    assert.equal(agreed.status, 200, JSON.stringify(agreed.body));
    assert.equal(agreed.body.project.workspaceId, beta.id);

    // Archive alpha again: moving out to beta still works, moving into alpha fails.
    assert.equal((await req(app, `/api/v1/workspaces/${alpha.id}/archive`, { method: 'POST', body: {} })).status, 200);
    const intoArchivedAgain = await req(app, movePath, { method: 'PATCH', body: { workspaceId: alpha.id } });
    assert.equal(intoArchivedAgain.status, 409);
    assert.equal(intoArchivedAgain.body.code, 'workspace/archived');
    const outAgain = await req(app, movePath, { method: 'PATCH', body: { workspaceId: boot.id } });
    assert.equal(outAgain.status, 200, JSON.stringify(outAgain.body));
    assert.equal(outAgain.body.project.workspaceId, boot.id);

    // Moving never rewrites the navigation-only active_project setting.
    assert.equal(db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get().value_json, activeBefore);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    // Explicit projectId execution guards are unchanged by the workspace change:
    // a missing projectId is refused; an explicit one still targets that project.
    assert.equal((await req(app, '/api/v1/knowledge')).status, 400);
    assert.equal((await req(app, '/api/v1/knowledge?projectId=p_v62_missing')).status, 404);
    assert.equal((await req(app, '/api/v1/knowledge?projectId=' + p.id)).status, 200);
    assert.equal((await req(app, `/api/v1/projects/${p.id}/context?projectId=${otherProject.id}`)).status, 400);
    assert.equal((await req(app, '/api/v1/prompts', { method: 'POST', body: { promptText: 'no explicit project', mode: 'ask' } })).status, 400);
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: p.id, promptText: 'explicit project after move', mode: 'ask', queueOnly: true } });
    assert.equal(prompt.status, 201, JSON.stringify(prompt.body));
    assert.equal(prompt.body.projectId, p.id);
  } finally { await rt.scheduler?.stop?.(); db.close(); }
});

test('V6.2 explicit workspace: template instantiation also names an active workspace (no implicit pick)', async () => {
  const rt = setup();
  const { app, db, bootstrap } = rt;
  try {
    const listed = await req(app, '/api/v1/templates');
    const template = listed.body.templates.find((t) => t.builtin);
    assert.ok(template?.id, 'fixture requires a built-in template');
    const countBefore = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
    const missing = await req(app, `/api/v1/templates/${template.id}/instantiate`, { method: 'POST', body: { name: 'No workspace template project' } });
    assert.equal(missing.status, 400, JSON.stringify(missing.body));
    assert.equal(missing.body.code, 'workspace/required');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, countBefore);

    const alpha = await createWorkspace(app, bootstrap.orgId, 'Template Alpha');
    const created = await req(app, `/api/v1/templates/${template.id}/instantiate`, { method: 'POST', body: { name: 'Explicit template project', workspaceId: alpha.id } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.project.workspace_id, alpha.id);

    // An archived target is refused here as well.
    assert.equal((await req(app, `/api/v1/workspaces/${alpha.id}/archive`, { method: 'POST', body: {} })).status, 200);
    const archived = await req(app, `/api/v1/templates/${template.id}/instantiate`, { method: 'POST', body: { name: 'Archived template project', workspaceId: alpha.id } });
    assert.equal(archived.status, 409, JSON.stringify(archived.body));
    assert.equal(archived.body.code, 'workspace/archived');
    assert.equal(db.prepare("SELECT COUNT(*) c FROM projects WHERE name IN ('No workspace template project', 'Archived template project')").get().c, 0);
  } finally { await rt.scheduler?.stop?.(); db.close(); }
});

test('V6.2 classic project modal: loads active workspaces from the API and requires an explicit selection', () => {
  const html = renderShell({ brand: { appName: 'Shall', tagline: 'Explicit workspace QA', typography: { fontFamily: 'sans-serif' } } });
  for (const needle of [
    'id="np-workspace"',
    'aria-label="Workspace"',
    "fetch('/api/v1/workspaces')",
    "const workspaceId = wsSel.value;",
    "if (!workspaceId) { showError('Select a workspace before creating the project.'); return; }",
    'Select a workspace before creating the project.',
    'No active workspace is available.',
    "w.status === 'active'",
    'body: JSON.stringify({ name, description: document.getElementById(\'np-desc\').value, kind: document.getElementById(\'np-kind\').value, workspaceId })',
  ]) {
    assert.ok(html.includes(needle), `shell must contain: ${needle}`);
  }
  // Existing modal controls remain.
  for (const id of ['np-name', 'np-desc', 'np-kind', 'np-create', 'modal-cancel', 'np-err']) {
    assert.ok(html.includes(`id="${id}"`), `existing modal control ${id} must remain`);
  }
  // No implicit default: the placeholder option is selected and checked before POST.
  assert.ok(html.includes("'<option value=\"\">Select a workspace…</option>'"));
  assert.ok(html.includes('wsSel.innerHTML = \'<option value="">Select a workspace…</option>\''));
  assert.equal(html.includes('selectedWorkspaceId ='), false);
});

test('V6.2 classic project modal (VM): refuses an unchosen workspace, shows clear errors, and POSTs the selected workspaceId', async () => {
  const html = renderShell({ brand: { appName: 'Shall', tagline: 'Modal QA', typography: { fontFamily: 'sans-serif' } } });
  const start = html.indexOf('function newProjectModal() {');
  const end = html.indexOf("\ndocument.getElementById('new-project-btn')", start);
  assert.ok(start >= 0 && end > start, 'newProjectModal source must be extractable');
  const src = html.slice(start, end);

  class El {
    constructor() {
      this.handlers = {};
      this.value = '';
      this.disabled = false;
      this.textContent = '';
      this.style = {};
      this._html = '';
    }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    focus() {}
    set innerHTML(value) { this._html = value; this.value = ''; }
    get innerHTML() { return this._html; }
    async click() { if (this.handlers.click) await this.handlers.click(); }
  }
  const elements = new Map();
  for (const id of ['np-name', 'np-desc', 'np-kind', 'np-workspace', 'np-err', 'np-create', 'modal-cancel']) elements.set(id, new El());
  const document = {
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, new El());
      return elements.get(id);
    },
    querySelector: () => null,
  };
  const calls = [];
  let workspacePayload = {
    workspaces: [
      { id: 'w_alpha', name: 'Alpha', status: 'active' },
      { id: 'w_beta', name: 'Beta', status: 'active' },
      { id: 'w_old', name: 'Old', status: 'archived' },
    ],
  };
  const fetch = async (path, options) => {
    calls.push({ path, options });
    if (path === '/api/v1/workspaces') {
      return { ok: true, status: 200, json: async () => workspacePayload };
    }
    return { ok: true, status: 201, json: async () => ({ project: { id: 'p_new' } }) };
  };
  // Build the function with isolated module-scope dependencies.
  const factory = new Function(
    'openModal', 'closeModal', 'esc', 'loaded', 'loadProjects', 'loadInitiatives', 'showTab', 'document', 'fetch',
    src + '\nreturn newProjectModal;',
  );
  const closeCalls = [];
  const newProjectModal = factory(
    () => {}, () => { closeCalls.push(1); }, (value) => String(value ?? ''), {},
    async () => {}, () => {}, () => {}, document, fetch,
  );
  const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); await new Promise((resolve) => setTimeout(resolve, 0)); };

  newProjectModal();
  await settle();
  const wsSel = elements.get('np-workspace');
  const createBtn = elements.get('np-create');
  const err = elements.get('np-err');
  assert.match(wsSel.innerHTML, /value="w_alpha"/);
  assert.match(wsSel.innerHTML, /value="w_beta"/);
  assert.equal(wsSel.innerHTML.includes('w_old'), false, 'archived workspaces are not offered');
  assert.match(wsSel.innerHTML, /<option value="">Select a workspace…<\/option>/);
  assert.equal(wsSel.value, '', 'the placeholder is selected by default — no implicit workspace');
  assert.equal(wsSel.disabled, false);
  assert.equal(createBtn.disabled, false);

  // No name: clear error, no POST.
  await createBtn.click();
  assert.match(err.textContent, /project name is required/);
  assert.equal(calls.filter((c) => c.path === '/api/v1/projects').length, 0);

  // Name but no workspace selection: clear error, no POST.
  elements.get('np-name').value = 'New Project';
  await createBtn.click();
  assert.match(err.textContent, /Select a workspace before creating the project/);
  assert.equal(calls.filter((c) => c.path === '/api/v1/projects').length, 0);

  // Explicit selection → one POST carrying exactly the selected workspaceId.
  wsSel.value = 'w_beta';
  await createBtn.click();
  await settle();
  const posts = calls.filter((c) => c.path === '/api/v1/projects');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].options.method, 'POST');
  const sent = JSON.parse(posts[0].options.body);
  assert.equal(sent.workspaceId, 'w_beta');
  assert.equal(sent.name, 'New Project');
  assert.equal(closeCalls.length, 1, 'successful creation closes the modal');

  // No active workspaces → clear error and the create button is disabled.
  workspacePayload = { workspaces: [] };
  elements.get('np-name').value = 'Another Project';
  newProjectModal();
  await settle();
  assert.match(err.textContent, /No active workspace is available/);
  assert.equal(elements.get('np-workspace').disabled, true);
  assert.equal(elements.get('np-create').disabled, true);
  assert.equal(calls.filter((c) => c.path === '/api/v1/projects').length, 1, 'no POST happens without a workspace');
});
