// V7-A1-06 / SW-580 — unified workspace tree HTTP wiring.
//
// Two layers, both keychain-free:
//   1. real createApp (in-memory SQLite, auth unconfigured = legacy local owner)
//      proving the full create → pin → reopen → move → archive → restore →
//      trash → undo journey through /api/v1/workspace-tree, plus revision,
//      id/scope, cycle, impact-token and query/body-spoof guards;
//   2. a real temp runtime with the gated loopback test IdP proving the routes
//      are instance-owner-only (401 anonymous / 403 signed-in non-owner / 200
//      owner) and the two /v3 browser modules are served.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createWorkspaceTreeModel } from '../src/workspaceTree.js';
import { V7_WORKSPACE_TREE_PATHS, V7_WORKSPACE_TREE_STATIC_PATHS } from '../src/v7WorkspaceTreeWiring.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

async function req(app, path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  const init = { method, headers };
  if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data, text, headers: res.headers };
}

const TREE = '/api/v1/workspace-tree';
const snapshot = async (app, windowId = 'pane-a') => {
  const res = await req(app, `${TREE}?windowId=${encodeURIComponent(windowId)}`);
  assert.equal(res.status, 200, res.text);
  return res.body.snapshot;
};
const rev = async (app) => (await snapshot(app)).revision;

function setupApp() {
  return createApp({ dbPath: ':memory:', autoStartScheduler: false });
}

async function seedOwnerFixtures(rt) {
  const { app, db, bootstrap } = rt;
  const listed = await req(app, '/api/v1/workspaces');
  assert.equal(listed.status, 200);
  const workspaces = listed.body.workspaces.map((w) => ({ id: w.id, name: w.name }));
  const second = await req(app, '/api/v1/workspaces', {
    method: 'POST', body: { organizationId: bootstrap.orgId, name: 'Beta Studio' },
  });
  assert.equal(second.status, 201, second.text);
  const secondId = second.body.workspace.id;
  workspaces.push({ id: secondId, name: second.body.workspace.name });

  const p1 = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Alpha One', workspaceId: bootstrap.workspaceId } });
  assert.equal(p1.status, 201, p1.text);
  const p2 = await req(app, '/api/v1/projects', { method: 'POST', body: { name: 'Beta Project', workspaceId: secondId } });
  assert.equal(p2.status, 201, p2.text);
  const c1 = await req(app, '/api/v1/conversations', { method: 'POST', body: { projectId: p1.body.project.id, title: 'Existing chat' } });
  assert.equal(c1.status, 201, c1.text);

  // A real running prompt run = real active work for the impact preview.
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
    .run('run_wt_1', p1.body.project.id, 'a still-running prompt', 'running', '2026-12-23T09:00:00.000Z', c1.body.id);
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES (?,?,?,?,?,?)')
    .run('run_wt_2', p1.body.project.id, 'a completed prompt', 'completed', '2026-12-22T09:00:00.000Z', c1.body.id);

  return {
    workspaces, ws1: bootstrap.workspaceId, ws2: secondId,
    p1: p1.body.project.id, p2: p2.body.project.id, c1: c1.body.id,
  };
}

test('V7-A1-06 wiring: create folder/chat + pin + reopen + window state + enabled modes over real createApp HTTP', async (t) => {
  const rt = setupApp();
  t.after(() => { try { rt.db.close(); } catch { /* already closed */ } });
  const { app } = rt;
  const fx = await seedOwnerFixtures(rt);

  const first = await snapshot(app, 'pane-a');
  assert.equal(first.windowId, 'pane-a');
  assert.equal(first.revision, 0);
  assert.ok(first.workspaces.some((w) => w.id === fx.ws1));
  assert.ok(first.items.some((item) => item.key === `project:${fx.p1}`), 'canonical project is in the unified snapshot');
  assert.ok(first.items.some((item) => item.key === `chat:${fx.c1}`), 'canonical conversation is in the unified snapshot');
  const model0 = createWorkspaceTreeModel(first, { windowId: 'pane-a' });
  assert.ok(model0.smartViews.every((view) => typeof view.count === 'number'));

  // --- create: folder under the workspace root
  let revision = 0;
  const folderRes = await req(app, `${TREE}/create-folder`, {
    method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, name: 'Research', parentId: `workspace:${fx.ws1}`, expectedRevision: revision },
  });
  assert.equal(folderRes.status, 200, folderRes.text);
  assert.equal(folderRes.body.ok, true);
  const folderKey = folderRes.body.result.folder.key;
  assert.match(folderKey, /^folder:f_[0-9a-f]+$/);
  assert.equal(folderRes.body.snapshot.revision, 1);
  revision = folderRes.body.snapshot.revision;
  assert.ok(folderRes.body.snapshot.items.some((item) => item.key === folderKey && item.parentId === `workspace:${fx.ws1}`));

  // --- create: general chat under that folder (overlay node, no project)
  const gchat = await req(app, `${TREE}/create-chat`, {
    method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, title: 'Loose notes', parentId: folderKey, expectedRevision: revision },
  });
  assert.equal(gchat.status, 200, gchat.text);
  const gchatKey = gchat.body.result.chat.key;
  assert.match(gchatKey, /^chat:gchat_[0-9a-f]+$/);
  assert.equal(gchat.body.result.chat.source, 'general_chat');
  revision = gchat.body.snapshot.revision;

  // --- create: project chat (canonical conversations row)
  const pchat = await req(app, `${TREE}/create-chat`, {
    method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, title: 'Project alpha chat', projectId: fx.p1, expectedRevision: revision },
  });
  assert.equal(pchat.status, 200, pchat.text);
  const pchatKey = pchat.body.result.chat.key;
  assert.equal(pchat.body.result.chat.source, 'conversation');
  assert.match(pchatKey, /^chat:conv_/);
  revision = pchat.body.snapshot.revision;

  // --- pin / unpin (idempotent flags persisted in the overlay)
  const pin1 = await req(app, `${TREE}/pin`, { method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, key: folderKey, pinned: true, expectedRevision: revision } });
  assert.equal(pin1.status, 200, pin1.text);
  assert.equal(pin1.body.result.pin, true);
  revision = pin1.body.snapshot.revision;
  const pin2 = await req(app, `${TREE}/pin`, { method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, key: pchatKey, pinned: true, expectedRevision: revision } });
  assert.equal(pin2.status, 200, pin2.text);
  revision = pin2.body.snapshot.revision;
  const pinnedModel = createWorkspaceTreeModel(pin2.body.snapshot, { windowId: 'pane-a' });
  assert.deepEqual(pinnedModel.pins.map((p) => p.key).sort(), [folderKey, pchatKey].sort());
  assert.equal(pinnedModel.index[folderKey].pinned, true);
  const unpin = await req(app, `${TREE}/pin`, { method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, key: pchatKey, pinned: false, expectedRevision: revision } });
  assert.equal(unpin.status, 200, unpin.text);
  assert.equal(unpin.body.result.pin, false);
  revision = unpin.body.snapshot.revision;

  // --- favorite / appearance / rename
  const fav = await req(app, `${TREE}/favorite`, { method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, key: folderKey, favorite: true, expectedRevision: revision } });
  assert.equal(fav.status, 200, fav.text);
  assert.equal(fav.body.result.favorite, true);
  revision = fav.body.snapshot.revision;
  const appearance = await req(app, `${TREE}/appearance`, { method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, key: folderKey, icon: 'folder', accent: '#336699', expectedRevision: revision } });
  assert.equal(appearance.status, 200, appearance.text);
  revision = appearance.body.snapshot.revision;
  const renamed = await req(app, `${TREE}/rename`, { method: 'POST', body: { windowId: 'pane-a', workspaceId: fx.ws1, key: folderKey, name: 'Research notes', expectedRevision: revision } });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.body.result.label, 'Research notes');
  revision = renamed.body.snapshot.revision;

  // --- reopen: window selection + recency stamped, expansion untouched
  const beforeReopen = await snapshot(app, 'pane-a');
  const reopen = await req(app, `${TREE}/reopen`, { method: 'POST', body: { windowId: 'pane-a', key: pchatKey, expectedRevision: revision } });
  assert.equal(reopen.status, 200, reopen.text);
  assert.equal(reopen.body.result.selectedId, pchatKey);
  assert.equal(reopen.body.result.workspaceId, fx.ws1);
  revision = reopen.body.snapshot.revision;
  assert.equal(reopen.body.snapshot.windows['pane-a'].selection.selectedId, pchatKey);
  assert.deepEqual(reopen.body.snapshot.windows['pane-a'].expandedIds, beforeReopen.windows['pane-a']?.expandedIds ?? [], 'reopen never touches expansion');
  const reopenedModel = createWorkspaceTreeModel(reopen.body.snapshot, { windowId: 'pane-a' });
  assert.equal(reopenedModel.selection.selectedId, pchatKey);
  assert.ok(reopenedModel.smartViews.find((v) => v.id === 'recent').items.some((i) => i.key === pchatKey), 'reopened chat is now in Recent');

  // --- expansion is independent of selection and saves only its window
  const expanded = await req(app, `${TREE}/window-state`, {
    method: 'POST', body: { windowId: 'pane-a', expectedRevision: reopen.body.snapshot.windowRevisions['pane-a'], patch: { expandedIds: [folderKey] } },
  });
  assert.equal(expanded.status, 200, expanded.text);
  assert.deepEqual(expanded.body.result.window.expandedIds, [folderKey]);
  assert.equal(expanded.body.result.window.selection.selectedId, pchatKey, 'expansion change keeps selection');
  assert.equal(expanded.body.snapshot.revision, revision, 'window state never bumps the content revision');

  // --- selection change keeps expansion
  const selected = await req(app, `${TREE}/window-state`, {
    method: 'POST', body: { windowId: 'pane-a', expectedRevision: expanded.body.result.windowRevision, patch: { selection: { selectedId: `project:${fx.p1}` } } },
  });
  assert.equal(selected.status, 200, selected.text);
  assert.deepEqual(selected.body.result.window.expandedIds, [folderKey], 'selection change keeps expansion');
  assert.equal(selected.body.result.window.selection.selectedId, `project:${fx.p1}`);

  // --- second window is untouched by pane-a's state
  const paneB = await snapshot(app, 'pane-b');
  assert.equal(paneB.windows['pane-b'], undefined, 'pane-b was never written by pane-a');
  assert.equal(paneB.windows['pane-a'].mode, 'chat');

  // --- enabled modes: own revision, never re-writes any window's mode
  const modes = await req(app, `${TREE}/enabled-modes`, {
    method: 'POST', body: { windowId: 'pane-a', enabledModes: ['chat', 'code'], expectedRevision: 0 },
  });
  assert.equal(modes.status, 200, modes.text);
  assert.equal(modes.body.result.windowsModeUnchanged, true);
  assert.deepEqual(modes.body.result.enabledModes, ['chat', 'code']);
  assert.equal(modes.body.snapshot.windows['pane-a'].mode, 'chat');
  const disabledMode = await req(app, `${TREE}/window-state`, {
    method: 'POST', body: { windowId: 'pane-a', expectedRevision: modes.body.snapshot.windowRevisions['pane-a'], patch: { mode: 'game' } },
  });
  assert.equal(disabledMode.status, 409, disabledMode.text);
  assert.equal(disabledMode.body.code, 'workspace-tree/mode-not-enabled');
  const enabledMode = await req(app, `${TREE}/window-state`, {
    method: 'POST', body: { windowId: 'pane-a', expectedRevision: modes.body.snapshot.windowRevisions['pane-a'], patch: { mode: 'code' } },
  });
  assert.equal(enabledMode.status, 200, enabledMode.text);
  assert.equal(enabledMode.body.result.window.mode, 'code');
  assert.equal(enabledMode.body.snapshot.windows['pane-b'], undefined, 'mode change on pane-a never writes pane-b');
  const staleModes = await req(app, `${TREE}/enabled-modes`, { method: 'POST', body: { enabledModes: ['chat'], expectedRevision: 0 } });
  assert.equal(staleModes.status, 409, staleModes.text);
  assert.equal(staleModes.body.code, 'workspace-tree/revision-conflict');
});

test('V7-A1-06 wiring: revision conflicts, cycle/self/invalid-parent, impact ack, active-work keep, archive blocks new work, restore never reactivates', async (t) => {
  const rt = setupApp();
  t.after(() => { try { rt.db.close(); } catch { /* already closed */ } });
  const { app, db } = rt;
  const fx = await seedOwnerFixtures(rt);

  let revision = (await snapshot(app)).revision;
  const mk = async (name, parentId) => {
    const res = await req(app, `${TREE}/create-folder`, { method: 'POST', body: { workspaceId: fx.ws1, name, parentId, expectedRevision: revision } });
    assert.equal(res.status, 200, res.text);
    revision = res.body.snapshot.revision;
    return res.body.result.folder.key;
  };
  const parent = `workspace:${fx.ws1}`;
  const folderA = await mk('Parent A', parent);
  const folderB = await mk('Child B', folderA);

  // --- stale expectedRevision is rejected and nothing changes
  const stale = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, pinned: true, expectedRevision: revision - 1 } });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.body.code, 'workspace-tree/revision-conflict');
  assert.ok(Array.isArray(stale.body.details) === false && typeof stale.body.details.revision === 'number');
  assert.equal(await rev(app), revision, 'rejected write did not move the revision');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM repositories').get().c, 0);

  // --- cycle / self / invalid parent kind
  const cycle = await req(app, `${TREE}/move`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, targetParentId: folderB, expectedRevision: revision } });
  assert.equal(cycle.status, 409, cycle.text);
  assert.equal(cycle.body.code, 'workspace-tree/move-cycle');
  const self = await req(app, `${TREE}/move`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, targetParentId: folderA, expectedRevision: revision } });
  assert.equal(self.status, 409, self.text);
  assert.equal(self.body.code, 'workspace-tree/move-into-self');
  const general = await req(app, `${TREE}/create-chat`, { method: 'POST', body: { workspaceId: fx.ws1, title: 'General chat', parentId: parent, expectedRevision: revision } });
  assert.equal(general.status, 200, general.text);
  revision = general.body.snapshot.revision;
  const badParent = await req(app, `${TREE}/move`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, targetParentId: general.body.result.chat.key, expectedRevision: revision } });
  assert.equal(badParent.status, 409, badParent.text);
  assert.equal(badParent.body.code, 'workspace-tree/invalid-parent-kind');

  // --- id / scope validation: unknown workspace, unknown item, missing revision, bad revision type
  const unknownWs = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: 'w_does_not_exist', key: folderA, pinned: true, expectedRevision: revision } });
  assert.equal(unknownWs.status, 404, unknownWs.text);
  assert.equal(unknownWs.body.code, 'workspace-tree/workspace-not-found');
  const unknownItem = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: fx.ws1, key: 'folder:f_missing', pinned: true, expectedRevision: revision } });
  assert.equal(unknownItem.status, 404, unknownItem.text);
  assert.equal(unknownItem.body.code, 'workspace-tree/item-not-found');
  const missingRev = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, pinned: true } });
  assert.equal(missingRev.status, 400, missingRev.text);
  const badRev = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, pinned: true, expectedRevision: '1' } });
  assert.equal(badRev.status, 400, badRev.text);
  const wrongItemScope = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: fx.ws2, key: folderA, pinned: true, expectedRevision: revision } });
  assert.equal(wrongItemScope.status, 404, 'an item is only addressable inside its own workspace');

  // --- archive requires a preview token for the CURRENT revision
  const noToken = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision } });
  assert.equal(noToken.status, 409, noToken.text);
  assert.equal(noToken.body.code, 'workspace-tree/impact-acknowledgement-required');
  const preview = await req(app, `${TREE}/preview`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, action: 'archive', expectedRevision: revision } });
  assert.equal(preview.status, 200, preview.text);
  const impact = preview.body.preview;
  assert.equal(impact.action, 'archive');
  assert.match(impact.token, /^[0-9a-f]{24}$/);
  assert.ok(impact.activeWork.runningRuns >= 1, 'real running prompt_run counted');
  assert.ok(impact.history >= 2, 'real prompt run history counted');
  assert.equal(impact.requiresActiveWorkDecision, true);
  assert.deepEqual(impact.choices, ['keep']);
  assert.equal(impact.dependencies, 0);
  assert.equal(impact.memory, 0);

  // token + no decision → 409 active-work-decision-required; unsupported decision → 400
  const noDecision = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision, impactToken: impact.token } });
  assert.equal(noDecision.status, 409, noDecision.text);
  assert.equal(noDecision.body.code, 'workspace-tree/active-work-decision-required');
  const unsupported = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision, impactToken: impact.token, activeWork: { decision: 'pause' } } });
  assert.equal(unsupported.status, 400, unsupported.text);
  assert.equal(unsupported.body.code, 'workspace-tree/active-work-decision-unsupported');
  const wrongToken = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision, impactToken: 'deadbeef'.repeat(3), activeWork: { decision: 'keep' } } });
  assert.equal(wrongToken.status, 409, wrongToken.text);
  assert.equal(wrongToken.body.code, 'workspace-tree/impact-acknowledgement-required');

  // --- explicit keep → archived; new work under it is refused
  const archivedRes = await req(app, `${TREE}/archive`, {
    method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision, impactToken: impact.token, activeWork: { decision: 'keep' } },
  });
  assert.equal(archivedRes.status, 200, archivedRes.text);
  assert.equal(archivedRes.body.result.archived, true);
  assert.equal(archivedRes.body.result.activeWork, 'keep');
  revision = archivedRes.body.snapshot.revision;
  assert.equal(archivedRes.body.snapshot.items.find((i) => i.key === `project:${fx.p1}`).archived, true);
  assert.equal(archivedRes.body.snapshot.items.find((i) => i.key === `chat:${fx.c1}`).archived, true, 'descendant chat inherits the archive in the model');
  const archivedModel = createWorkspaceTreeModel(archivedRes.body.snapshot, { windowId: 'main' });
  assert.equal(archivedModel.smartViews.find((v) => v.id === 'archived').items.some((i) => i.key === `project:${fx.p1}`), true);
  assert.equal(db.prepare('SELECT status FROM projects WHERE id = ?').get(fx.p1).status, 'archived');

  const newUnderArchived = await req(app, `${TREE}/create-chat`, { method: 'POST', body: { workspaceId: fx.ws1, title: 'Should fail', projectId: fx.p1, expectedRevision: revision } });
  assert.equal(newUnderArchived.status, 409, newUnderArchived.text);
  assert.equal(newUnderArchived.body.code, 'workspace-tree/archived-parent');
  const moveIntoArchived = await req(app, `${TREE}/move`, { method: 'POST', body: { workspaceId: fx.ws1, key: folderA, targetParentId: `project:${fx.p1}`, expectedRevision: revision } });
  assert.equal(moveIntoArchived.status, 409, moveIntoArchived.text);
  assert.equal(moveIntoArchived.body.code, 'workspace-tree/archived-parent');
  // idempotent archive: no revision bump once already archived
  const archiveAgain = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision } });
  assert.equal(archiveAgain.status, 200, archiveAgain.text);
  assert.equal(archiveAgain.body.result.alreadyArchived, true);
  assert.equal(archiveAgain.body.snapshot.revision, revision);

  // --- restore only clears the marker: no reactivation, no selection change
  const beforeRestore = await snapshot(app);
  const restored = await req(app, `${TREE}/restore`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision } });
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.body.result.reactivated, false);
  assert.equal(restored.body.result.resumedSchedules, 0);
  assert.equal(restored.body.result.resumedRuns, 0);
  assert.equal(restored.body.result.selectionChanged, false);
  assert.deepEqual(restored.body.snapshot.windows, beforeRestore.windows, 'restore never rewrites window state or selection');
  assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run_wt_1').status, 'running', 'restore never stops/resumes a run');
  assert.equal(db.prepare('SELECT status FROM projects WHERE id = ?').get(fx.p1).status, 'active');
  revision = restored.body.snapshot.revision;
  const restoreAgain = await req(app, `${TREE}/restore`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, expectedRevision: revision } });
  assert.equal(restoreAgain.status, 200, restoreAgain.text);
  assert.equal(restoreAgain.body.result.alreadyActive, true);
});

test('V7-A1-06 wiring: cross-workspace move impact ack, trash/undo, query and body spoof fields ignored', async (t) => {
  const rt = setupApp();
  t.after(() => { try { rt.db.close(); } catch { /* already closed */ } });
  const { app, db } = rt;
  const fx = await seedOwnerFixtures(rt);
  let revision = (await snapshot(app)).revision;

  // --- cross-workspace move: token bound to target + revision
  const move = (body) => req(app, `${TREE}/move`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p2 === undefined ? fx.p1 : fx.p1}`, ...body } });
  const noAck = await move({ targetParentId: `workspace:${fx.ws2}`, targetWorkspaceId: fx.ws2, expectedRevision: revision });
  assert.equal(noAck.status, 409, noAck.text);
  assert.equal(noAck.body.code, 'workspace-tree/impact-acknowledgement-required');
  const movePreview = await req(app, `${TREE}/preview`, { method: 'POST', body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, action: 'move', targetWorkspaceId: fx.ws2 } });
  assert.equal(movePreview.status, 200, movePreview.text);
  assert.equal(movePreview.body.preview.action, 'move');
  assert.ok(movePreview.body.preview.activeWork.runningRuns >= 1);
  const moved = await req(app, `${TREE}/move`, {
    method: 'POST',
    body: { workspaceId: fx.ws1, key: `project:${fx.p1}`, targetParentId: `workspace:${fx.ws2}`, targetWorkspaceId: fx.ws2, expectedRevision: revision, impactToken: movePreview.body.preview.token, activeWork: { decision: 'keep' } },
  });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.result.crossScope, true);
  assert.equal(moved.body.result.moved.workspaceId, fx.ws2);
  assert.equal(db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(fx.p1).workspace_id, fx.ws2, 'canonical project row moved workspace');
  revision = moved.body.snapshot.revision;

  // --- trash needs a preview token; undo restores the exact closure, no rows deleted
  const runCount = db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c;
  const chatCount = db.prepare('SELECT COUNT(*) c FROM conversations').get().c;
  const trashPreview = await req(app, `${TREE}/preview`, { method: 'POST', body: { workspaceId: fx.ws2, key: `project:${fx.p1}`, action: 'trash' } });
  assert.equal(trashPreview.status, 200, trashPreview.text);
  const trashed = await req(app, `${TREE}/trash`, { method: 'POST', body: { workspaceId: fx.ws2, key: `project:${fx.p1}`, expectedRevision: revision, impactToken: trashPreview.body.preview.token, activeWork: { decision: 'keep' } } });
  assert.equal(trashed.status, 200, trashed.text);
  const trashToken = trashed.body.result.token;
  assert.match(trashToken, /^trash_[0-9a-f]+$/);
  assert.equal(trashed.body.result.reversible, true);
  revision = trashed.body.snapshot.revision;
  assert.equal(trashed.body.snapshot.items.some((i) => i.key === `project:${fx.p1}`), false, 'trashed closure is hidden from the snapshot');
  const trashList = await req(app, `${TREE}/trash`);
  assert.equal(trashList.status, 200, trashList.text);
  assert.ok(trashList.body.trash.some((entry) => entry.token === trashToken));
  const undo = await req(app, `${TREE}/undo-trash`, { method: 'POST', body: { token: trashToken, expectedRevision: revision } });
  assert.equal(undo.status, 200, undo.text);
  assert.equal(undo.body.result.restored, true);
  revision = undo.body.snapshot.revision;
  assert.ok(undo.body.snapshot.items.some((i) => i.key === `project:${fx.p1}`), 'undo brings the closure back');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, runCount, 'trash/undo never deletes prompt runs');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM conversations').get().c, chatCount, 'trash/undo never deletes conversations');
  const undoTwice = await req(app, `${TREE}/undo-trash`, { method: 'POST', body: { token: trashToken, expectedRevision: revision } });
  assert.equal(undoTwice.status, 404, undoTwice.text);
  assert.equal(undoTwice.body.code, 'workspace-tree/trash-not-found');

  // --- workspace rows cannot be trashed; unknown operations/methods fail closed
  const workspaceTrash = await req(app, `${TREE}/preview`, { method: 'POST', body: { workspaceId: fx.ws1, key: `workspace:${fx.ws1}`, action: 'trash' } });
  assert.equal(workspaceTrash.status, 200);
  const wsTrash = await req(app, `${TREE}/trash`, { method: 'POST', body: { workspaceId: fx.ws1, key: `workspace:${fx.ws1}`, expectedRevision: revision, impactToken: workspaceTrash.body.preview.token } });
  assert.equal(wsTrash.status, 409, wsTrash.text);
  assert.equal(wsTrash.body.code, 'workspace-tree/trash-unsupported');
  const badMethod = await req(app, `${TREE}/pin`);
  assert.equal(badMethod.status, 405, badMethod.text);
  assert.equal(badMethod.body.code, 'workspace-tree/method-not-allowed');
  const unknownAction = await req(app, `${TREE}/definitely-not-a-route`, { method: 'POST', body: {} });
  assert.ok([404, 405].includes(unknownAction.status), unknownAction.text);
  const notJson = await req(app, `${TREE}/pin`, { method: 'POST', body: 'not-an-object' });
  assert.equal(notJson.status, 400, notJson.text);
  assert.equal(notJson.body.code, 'workspace-tree/invalid-body');

  // --- query and body spoof fields never select an actor / workspace / item
  const spoofPin = await req(app, `${TREE}/pin?actorId=u_spoof&workspaceId=w_foreign&key=workspace:x&ownerId=u_spoof`, {
    method: 'POST',
    body: { workspaceId: fx.ws2, key: `project:${fx.p1}`, pinned: true, expectedRevision: revision, actorId: 'u_spoof', ownerId: 'u_spoof', userId: 'u_spoof', windowId: 'pane-spoof' },
  });
  assert.equal(spoofPin.status, 200, spoofPin.text);
  assert.equal(spoofPin.body.result.pin, true, 'the spoof actorId is dropped; the session actor performs the pin');
  assert.equal(spoofPin.body.snapshot.windowId, 'pane-spoof', 'only the explicitly validated windowId is used');
  revision = spoofPin.body.snapshot.revision;
  const spoofSnapshot = await req(app, `${TREE}?windowId=pane-a&actorId=u_spoof&workspaceId=w_foreign`);
  assert.equal(spoofSnapshot.status, 200, spoofSnapshot.text);
  assert.ok(spoofSnapshot.body.snapshot.workspaces.every((w) => w.id !== 'w_foreign'), 'query workspaceId never selects data');
  const badWindow = await req(app, `${TREE}?windowId=${encodeURIComponent('../etc/passwd')}`);
  assert.equal(badWindow.status, 400, badWindow.text);
  assert.equal(badWindow.body.code, 'workspace-tree/invalid-window');

  // --- static browser modules are served (VM + real browser consume them)
  for (const path of Object.values(V7_WORKSPACE_TREE_STATIC_PATHS)) {
    const res = await req(app, path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') || '', /text\/javascript/);
    assert.ok(res.text.length > 1000, `${path} has module source`);
  }
  assert.equal(V7_WORKSPACE_TREE_PATHS.snapshot, TREE);
});

test('V7-A1-06 wiring: workspace-level pin/archive/restore uses the lifecycle with the same impact-token contract', async (t) => {
  const rt = setupApp();
  t.after(() => { try { rt.db.close(); } catch { /* already closed */ } });
  const { app } = rt;
  const fx = await seedOwnerFixtures(rt);
  let revision = (await snapshot(app)).revision;
  const key = `workspace:${fx.ws2}`;

  const pin = await req(app, `${TREE}/pin`, { method: 'POST', body: { workspaceId: fx.ws2, key, pinned: true, expectedRevision: revision } });
  assert.equal(pin.status, 200, pin.text);
  revision = pin.body.snapshot.revision;
  assert.equal(pin.body.result.pin, true);

  const preview = await req(app, `${TREE}/preview`, { method: 'POST', body: { workspaceId: fx.ws2, key, action: 'archive' } });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.preview.action, 'archive');
  const noToken = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws2, key, expectedRevision: revision } });
  assert.equal(noToken.status, 409, noToken.text);
  assert.equal(noToken.body.code, 'workspace-tree/impact-acknowledgement-required');
  const archived = await req(app, `${TREE}/archive`, { method: 'POST', body: { workspaceId: fx.ws2, key, expectedRevision: revision, impactToken: preview.body.preview.token, activeWork: { decision: 'keep' } } });
  assert.equal(archived.status, 200, archived.text);
  revision = archived.body.snapshot.revision;
  assert.equal(archived.body.snapshot.workspaces.find((w) => w.id === fx.ws2).status, 'archived', 'workspace archive goes through WorkspaceLifecycleService');
  const archivedModel = createWorkspaceTreeModel(archived.body.snapshot, { windowId: 'main' });
  assert.equal(archivedModel.index[key].archived, true);
  assert.equal(archivedModel.index[`project:${fx.p2}`].archived, true, 'children inherit the workspace archive in the model');
  const newInArchived = await req(app, `${TREE}/create-folder`, { method: 'POST', body: { workspaceId: fx.ws2, name: 'Should fail', expectedRevision: revision } });
  assert.equal(newInArchived.status, 409, newInArchived.text);
  assert.equal(newInArchived.body.code, 'workspace-tree/archived-parent');

  const restored = await req(app, `${TREE}/restore`, { method: 'POST', body: { workspaceId: fx.ws2, key, expectedRevision: revision } });
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.body.result.reactivated, false);
  assert.equal(restored.body.snapshot.workspaces.find((w) => w.id === fx.ws2).status, 'active');
  assert.equal(createWorkspaceTreeModel(restored.body.snapshot, { windowId: 'main' }).index[key].archived, false);

  const workspaceTrashPreview = await req(app, `${TREE}/preview`, { method: 'POST', body: { workspaceId: fx.ws2, key, action: 'trash' } });
  assert.equal(workspaceTrashPreview.status, 200, workspaceTrashPreview.text);
  const workspaceTrash = await req(app, `${TREE}/trash`, { method: 'POST', body: { workspaceId: fx.ws2, key, expectedRevision: restored.body.snapshot.revision, impactToken: workspaceTrashPreview.body.preview.token } });
  assert.equal(workspaceTrash.status, 409, workspaceTrash.text);
  assert.equal(workspaceTrash.body.code, 'workspace-tree/trash-unsupported', 'workspaces cannot be trashed through the tree');
});

// ---------------------------------------------------------------------------
// Real temp runtime + gated loopback test IdP: instance-owner-only routes.
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w580tree.apps.googleusercontent.com';
const CLIENT_SECRET = ['w580', 'tree', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43181/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-w580-owner', email: 'w580-owner@example.invalid', email_verified: true, name: 'W580 Owner', picture: 'https://example.invalid/w580-owner.png' });
const OTHER_USER = Object.freeze({ sub: 'google-sub-w580-other', email: 'w580-other@example.invalid', email_verified: true, name: 'W580 Other', picture: 'https://example.invalid/w580-other.png' });
const OTHER_USER_ID = 'u_w580_other_member';

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function linkIdentity(runtime, { subject, ownerUserId }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w580-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w580-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w580-synthetic-test-identity' } });
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, await start.clone().text());
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const authorized = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorized.status, 302, `loopback IdP authorize returned ${authorized.status}`);
  const callback = new URL(authorized.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callback.pathname}${callback.search}`, { headers: { cookie: `shall_auth_binding=${binding}` } });
  assert.equal(callbackRes.status, 302, await callbackRes.clone().text());
  const session = setCookieValue(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return `shall_web_session=${session}`;
}

test('V7-A1-06 wiring auth: real temp createApp + loopback IdP — anonymous 401, signed-in non-owner 403, owner 200', async (t) => {
  const savedEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  let provider; let runtime; let dir;
  t.after(async () => {
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
    try { runtime?.db?.close?.(); } catch { /* already closed */ }
    try { if (dir) rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    try { await provider?.close?.(); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  });

  process.env.SHALL_TEST_ONLY_IDP = '1';
  provider = await startLoopbackTestIdentityProvider({
    clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
    users: [OWNER_USER, OTHER_USER], issuer: ISSUER,
  });
  delete process.env.SHALL_TEST_ONLY_IDP;
  Object.assign(process.env, {
    SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  });
  dir = mkdtempSync(join(tmpdir(), 'shall-w580-tree-auth-'));
  runtime = createApp({ dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, authTestIdp: provider, v7WatchdogTickMs: 0 });
  const { app, db, bootstrap } = runtime;
  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: bootstrap.owner.id });

  const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
  const orgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;
  db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(OTHER_USER_ID, tenantId, OTHER_USER.email, 'W580 Other Member', 'org_owner', 'active');
  db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, OTHER_USER_ID, 'org_owner');
  await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: OTHER_USER_ID });
  // Identity linking requires a legacy org_owner; the signed-in non-owner is a
  // plain member afterwards (still no instance-owner session).
  db.prepare("UPDATE users SET role = 'engineer' WHERE id = ?").run(OTHER_USER_ID);
  db.prepare("UPDATE org_members SET org_role = 'member' WHERE user_id = ?").run(OTHER_USER_ID);

  const ownerCookie = await signIn(app);
  const otherCookie = await signIn(app, { params: { test_user: '1' } });

  // The gate is on (auth configured) for every /api/v1/workspace-tree route.
  const anonGet = await req(app, TREE);
  assert.equal(anonGet.status, 401, anonGet.text);
  assert.equal(anonGet.body.code, 'auth/not-signed-in');
  const anonPin = await req(app, `${TREE}/pin`, { method: 'POST', body: {} });
  assert.equal(anonPin.status, 401, anonPin.text);

  const otherGet = await req(app, TREE, { cookie: otherCookie });
  assert.equal(otherGet.status, 403, otherGet.text);
  assert.equal(otherGet.body.code, 'authz/route-not-wired');
  const otherPin = await req(app, `${TREE}/pin`, { method: 'POST', cookie: otherCookie, body: { workspaceId: bootstrap.workspaceId, key: `workspace:${bootstrap.workspaceId}`, pinned: true, expectedRevision: 0 } });
  assert.equal(otherPin.status, 403, otherPin.text);
  const otherTrash = await req(app, `${TREE}/trash`, { cookie: otherCookie });
  assert.equal(otherTrash.status, 403, otherTrash.text);

  // Owner sees the real snapshot through the authenticated session.
  const ownerGet = await req(app, `${TREE}?windowId=pane-auth`, { cookie: ownerCookie });
  assert.equal(ownerGet.status, 200, ownerGet.text);
  assert.equal(ownerGet.headers.get('cache-control'), 'no-store');
  assert.ok(ownerGet.body.snapshot.workspaces.some((w) => w.id === bootstrap.workspaceId));
  assert.equal(ownerGet.body.snapshot.windowId, 'pane-auth');

  const pin = await req(app, `${TREE}/pin`, { method: 'POST', cookie: ownerCookie, body: { workspaceId: bootstrap.workspaceId, key: `workspace:${bootstrap.workspaceId}`, pinned: true, expectedRevision: 0 } });
  assert.equal(pin.status, 200, pin.text);
  assert.equal(pin.body.result.pin, true);

  // Non-owner sees nothing of the owner's authenticated tree, not even a
  // filtered 200 or an existence oracle: always the gate's 403.
  const otherAfter = await req(app, `${TREE}/reopen`, { method: 'POST', cookie: otherCookie, body: { key: `workspace:${bootstrap.workspaceId}`, expectedRevision: 1 } });
  assert.equal(otherAfter.status, 403, otherAfter.text);

  // The two /v3 modules remain public static assets (needed before sign-in to boot).
  const staticRes = await req(app, V7_WORKSPACE_TREE_STATIC_PATHS.ui);
  assert.equal(staticRes.status, 200);
  assert.match(staticRes.text, /export function renderWorkspaceTreePaneHtml/);
});
