// V10 UX workspace hierarchy — focused, keychain-free slice tests.
//
// Covers the owned workspace-tree model/UI/store/wiring only:
//   1. persisted per-window view + search query;
//   2. view/scope-aware, hierarchy-aware search (model + accessible UI);
//   3. safe cross-workspace moves for canonical project chats vs general chats;
//   4. the current destination's full workspace › folder(s) › project › chat path.
//
// Synthetic in-memory SQLite + plain object fixtures only. No network, no
// browser suite, no Keychain, no real repository path, no spend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  normalizeTreeWindow, normalizeTreeWindows, updateTreeWindow,
  createWorkspaceTreeModel, searchWorkspaceTree, normalizeTreeSearchQuery,
  normalizeTreeView,
} from '../src/workspaceTree.js';
import {
  treeVisibleKeys, treeRovingKey, treeMoveTargets, planTreeDrop,
  renderWorkspaceTreePaneHtml, renderWorkspaceTreeBodyHtml,
  renderWorkspaceTreeDestinationHtml, renderWorkspaceTreeSmartViewsHtml,
  workspaceTreeContext, workspaceTreeDestination,
} from '../src/workspaceTreeUi.js';
import { WorkspaceTreeStore } from '../src/workspaceTreeStore.js';
import {
  executeV7WorkspaceTreeOperation, normalizeWorkspaceTreeWindowId,
} from '../src/v7WorkspaceTreeWiring.js';

const NOW = '2026-12-24T09:00:00.000Z';
const FIXED_NOW = new Date(NOW);

function mainWindow(extra = {}) {
  return {
    windowId: 'main', workspaceId: null, mode: 'chat', view: 'all_workspaces', searchQuery: '',
    selection: { selectedId: null }, expandedIds: [], preferences: {},
    ...extra,
  };
}

/**
 * w1 Engineering
 *   Clients (folder)
 *     Core API (project)
 *       Release notes (folder)
 *         Alpha launch chat (project chat: action_needed, scheduled, selected)
 *       Alpha shipped chat (project chat: done)
 *       Blocked alpha review (project chat: blocked)
 *   General (folder)
 *     Alpha scratchpad (general chat, no project)
 *   Old plans (folder)
 *     Alpha archived note (archived general chat)
 * w2 Operations
 *   Alpha ops (project)
 *     Ops chat
 */
function baseSnapshot(overrides = {}) {
  return {
    version: 1,
    revision: 11,
    capturedAt: NOW,
    windowId: 'main',
    enabledModes: ['chat', 'code', 'game'],
    windows: { main: mainWindow() },
    workspaces: [
      { id: 'w1', name: 'Engineering', status: 'active' },
      { id: 'w2', name: 'Operations', status: 'active' },
    ],
    items: [
      { key: 'folder:clients', kind: 'folder', id: 'clients', workspaceId: 'w1', parentId: 'workspace:w1', position: 0, label: 'Clients' },
      { key: 'project:pCore', kind: 'project', id: 'pCore', workspaceId: 'w1', parentId: 'folder:clients', position: 0, label: 'Core API', status: 'in_progress', projectId: 'pCore', lastActivityAt: 5500 },
      { key: 'folder:release', kind: 'folder', id: 'release', workspaceId: 'w1', parentId: 'project:pCore', position: 0, label: 'Release notes' },
      {
        key: 'chat:cAlpha', kind: 'chat', id: 'cAlpha', workspaceId: 'w1', parentId: 'folder:release', position: 0,
        label: 'Alpha launch chat', projectId: 'pCore', status: 'action_needed', responsibleParty: 'You',
        scheduledAt: '2026-12-25T09:00:00.000Z', lastActivityAt: 5000,
      },
      { key: 'chat:cDone', kind: 'chat', id: 'cDone', workspaceId: 'w1', parentId: 'project:pCore', position: 1, label: 'Alpha shipped chat', projectId: 'pCore', status: 'done', lastActivityAt: 4000 },
      { key: 'chat:cBlocked', kind: 'chat', id: 'cBlocked', workspaceId: 'w1', parentId: 'project:pCore', position: 2, label: 'Blocked alpha review', projectId: 'pCore', status: 'blocked', lastActivityAt: 3000 },
      { key: 'folder:general', kind: 'folder', id: 'general', workspaceId: 'w1', parentId: 'workspace:w1', position: 1, label: 'General' },
      { key: 'chat:gAlpha', kind: 'chat', id: 'gAlpha', workspaceId: 'w1', parentId: 'folder:general', position: 0, label: 'Alpha scratchpad', lastActivityAt: 2000 },
      { key: 'folder:old', kind: 'folder', id: 'old', workspaceId: 'w1', parentId: 'workspace:w1', position: 2, label: 'Old plans' },
      { key: 'chat:gArchived', kind: 'chat', id: 'gArchived', workspaceId: 'w1', parentId: 'folder:old', position: 0, label: 'Alpha archived note', archived: true, lastActivityAt: 1000 },
      { key: 'project:pOps', kind: 'project', id: 'pOps', workspaceId: 'w2', parentId: 'workspace:w2', position: 0, label: 'Alpha ops', status: 'done' },
      { key: 'chat:cOps', kind: 'chat', id: 'cOps', workspaceId: 'w2', parentId: 'project:pOps', position: 0, label: 'Ops chat', projectId: 'pOps', status: 'done' },
    ],
    ...overrides,
  };
}

function modelFor(snapshot, options = {}) { return createWorkspaceTreeModel(snapshot, { windowId: 'main', ...options }); }

function setupStore() {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1', 'personal', 'Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u1', 't1', 'owner@ux.invalid', 'Owner One', 'org_owner', 'active');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o1', 't1', 'Org One');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1', 'u1', 'org_owner');
    INSERT INTO workspaces (id, org_id, name, created_at) VALUES
      ('w1', 'o1', 'Engineering', '2026-12-21T09:00:00.000Z'),
      ('w2', 'o1', 'Operations', '2026-12-21T09:01:00.000Z');
    INSERT INTO projects (id, workspace_id, name, kind, created_at) VALUES
      ('p1', 'w1', 'Core API', 'greenfield', '2026-12-21T09:10:00.000Z'),
      ('p2', 'w1', 'Platform', 'greenfield', '2026-12-21T09:11:00.000Z'),
      ('p9', 'w2', 'Ops', 'greenfield', '2026-12-21T09:12:00.000Z');
    INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES
      ('c1', 'p1', 'Alpha project chat', 0, '2026-12-21T09:20:00.000Z', '2026-12-22T10:00:00.000Z');
  `);
  const store = new WorkspaceTreeStore(db, { now: () => FIXED_NOW });
  return { db, store };
}

function storeModel(store, windowId = 'main') {
  const snapshot = store.readTree({ actorId: 'u1', windowId });
  return { snapshot, model: createWorkspaceTreeModel(snapshot, { windowId }) };
}

// ---------------------------------------------------------------------------
// 1. Persisted view + search query are window state, not global state
// ---------------------------------------------------------------------------

test('UX hierarchy: view + searchQuery normalize, persist per window, and never touch selection/expansion', () => {
  assert.equal(normalizeTreeView('tree'), 'all_workspaces');
  assert.equal(normalizeTreeView('nonsense'), 'all_workspaces');
  assert.equal(normalizeTreeView('blocked'), 'blocked');
  assert.equal(normalizeTreeSearchQuery('  alpha \t launch  '), 'alpha launch');
  assert.equal(normalizeTreeSearchQuery(42), '');
  assert.equal(normalizeTreeSearchQuery('x'.repeat(300)).length, 120);
  // The 120 bound is Unicode code points: a 119a+emoji query stays whole and a
  // longer emoji is dropped, never a lone high surrogate.
  const emojiQuery = `${'a'.repeat(119)}😀`;
  assert.equal(normalizeTreeSearchQuery(emojiQuery), emojiQuery);
  assert.equal(Array.from(normalizeTreeSearchQuery(emojiQuery)).length, 120);
  assert.equal(normalizeTreeSearchQuery(emojiQuery).isWellFormed(), true);
  const emojiOverflow = normalizeTreeSearchQuery(`${emojiQuery}b`);
  assert.equal(emojiOverflow, emojiQuery);
  assert.equal(emojiOverflow.isWellFormed(), true);
  assert.equal(Array.from(normalizeTreeSearchQuery(`${'b'.repeat(119)}😀z`)).at(-1), '😀');

  const legacy = normalizeTreeWindow({ windowId: 'legacy' });
  assert.equal(legacy.view, 'all_workspaces');
  assert.equal(legacy.searchQuery, '');
  assert.equal(normalizeTreeWindow({ view: 'tree', searchQuery: '  a  b ' }).view, 'all_workspaces');
  assert.equal(normalizeTreeWindow({ view: 'tree', searchQuery: '  a  b ' }).searchQuery, 'a b');

  const windows = normalizeTreeWindows({
    left: mainWindow({ workspaceId: 'w1', selection: { selectedId: 'chat:cAlpha' }, expandedIds: ['project:pCore'] }),
    right: mainWindow({ windowId: 'right', mode: 'code' }),
  });
  const next = updateTreeWindow(windows, 'left', { view: 'archived', searchQuery: '  alpha   launch ' });
  assert.equal(next.left.view, 'archived');
  assert.equal(next.left.searchQuery, 'alpha launch');
  // Selection, expansion, scope and mode are untouched by a view/search edit.
  assert.equal(next.left.workspaceId, 'w1');
  assert.equal(next.left.mode, 'chat');
  assert.equal(next.left.selection.selectedId, 'chat:cAlpha');
  assert.deepEqual(next.left.expandedIds, ['project:pCore']);
  // The other window is byte-identical.
  assert.deepEqual(next.right, windows.right);
  // Clearing works with null, and view 'tree' canonicalizes to all_workspaces.
  const cleared = updateTreeWindow(next, 'left', { view: 'tree', searchQuery: null });
  assert.equal(cleared.left.view, 'all_workspaces');
  assert.equal(cleared.left.searchQuery, '');

  assert.throws(() => updateTreeWindow(windows, 'left', { view: 'bogus' }),
    (error) => error.code === 'workspace-tree/invalid-view' && error.status === 400);
  assert.throws(() => updateTreeWindow(windows, 'left', { searchQuery: 42 }),
    (error) => error.code === 'workspace-tree/invalid-input' && error.status === 400);
  // The original window map is not mutated by any of the above.
  assert.equal(windows.left.view, 'all_workspaces');
  assert.equal(windows.left.searchQuery, '');
});

// ---------------------------------------------------------------------------
// 2. Pure search: view + scope aware, token AND, no counters, hierarchy kept
// ---------------------------------------------------------------------------

test('UX hierarchy: search is derived from the current view/scope, excludes archived unless archived, and keeps breadcrumbs', () => {
  const queried = baseSnapshot({
    windows: {
      main: mainWindow({
        view: 'all_workspaces', searchQuery: 'ALPHA ',
        selection: { selectedId: 'chat:cDone' }, expandedIds: ['project:pCore'],
      }),
    },
  });
  // Same selection/expansion as the searched window, only the query differs.
  const base = modelFor(baseSnapshot({
    windows: { main: mainWindow({ selection: { selectedId: 'chat:cDone' }, expandedIds: ['project:pCore'] }) },
  }));
  const model = modelFor(queried);
  assert.equal(model.view, 'all_workspaces');
  assert.equal(model.searchQuery, 'ALPHA', 'query is normalized, case kept for display');
  assert.equal(model.search.active, true);
  assert.equal(model.search.view, 'all_workspaces');
  assert.equal(model.search.count, 5);
  assert.deepEqual(model.search.results.map((entry) => entry.key),
    ['chat:cAlpha', 'chat:cDone', 'chat:cBlocked', 'chat:gAlpha', 'project:pOps']);
  // All Workspaces searches every non-archived node, including folders and
  // workspace roots, not only the project/repo/chat smart-view kinds.
  const folderHit = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'release notes' }) } }));
  assert.deepEqual(folderHit.search.results.map((entry) => entry.key), ['folder:release']);
  assert.deepEqual(folderHit.search.results[0].breadcrumb.map((entry) => entry.key),
    ['workspace:w1', 'folder:clients', 'project:pCore', 'folder:release']);
  const rootHit = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'engineering' }) } }));
  assert.deepEqual(rootHit.search.results.map((entry) => entry.key), ['workspace:w1']);
  // Archived nodes are excluded from All Workspaces unless the Archived view is active.
  const archivedOnly = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'archived' }) } }));
  assert.deepEqual(archivedOnly.search.results, []);
  assert.equal(model.search.results.some((entry) => entry.key === 'chat:gArchived'), false);
  // The breadcrumb is the full ancestor chain, including the nested folders.
  const alpha = model.search.results.find((entry) => entry.key === 'chat:cAlpha');
  assert.deepEqual(alpha.breadcrumb.map((entry) => entry.key),
    ['workspace:w1', 'folder:clients', 'project:pCore', 'folder:release', 'chat:cAlpha']);
  assert.deepEqual(alpha.breadcrumb.map((entry) => entry.label),
    ['Engineering', 'Clients', 'Core API', 'Release notes', 'Alpha launch chat']);
  assert.equal(alpha.statusId, 'action_needed');
  assert.equal(alpha.responsibleParty, 'You');
  assert.equal(alpha.projectId, 'pCore');

  // Search never changes derived counts, expansion, selection or the visible tree order.
  assert.deepEqual(model.smartViews, base.smartViews);
  assert.deepEqual(model.expandedIds, base.expandedIds);
  assert.equal(model.selection.selectedId, 'chat:cDone');
  assert.deepEqual(model.visibleOrder, base.visibleOrder);
  assert.deepEqual(model.counts, base.counts);

  // Whitespace is collapsed and every token must match the label.
  assert.equal(modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'SHIPPED   alpha' }) } })).search.count, 1);
  assert.deepEqual(modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'alpha launch' }) } })).search.results.map((entry) => entry.key), ['chat:cAlpha']);

  // Other smart views narrow the candidate set.
  const blocked = modelFor(baseSnapshot({ windows: { main: mainWindow({ view: 'blocked', searchQuery: 'alpha' }) } }));
  assert.deepEqual(blocked.search.results.map((entry) => entry.key), ['chat:cBlocked']);
  assert.equal(blocked.search.count, 1);
  const archived = modelFor(baseSnapshot({ windows: { main: mainWindow({ view: 'archived', searchQuery: 'alpha' }) } }));
  assert.deepEqual(archived.search.results.map((entry) => entry.key), ['chat:gArchived']);
  assert.equal(archived.search.results[0].archived, true);
  const scheduled = modelFor(baseSnapshot({ windows: { main: mainWindow({ view: 'scheduled', searchQuery: 'alpha' }) } }));
  assert.deepEqual(scheduled.search.results.map((entry) => entry.key), ['chat:cAlpha']);
  const recent = modelFor(baseSnapshot({ windows: { main: mainWindow({ view: 'recent', searchQuery: 'alpha' }) } }));
  // Recent is recency-ordered and only contains items with activity.
  assert.ok(recent.search.results.length >= 1);
  assert.ok(recent.search.results.some((entry) => entry.key === 'chat:cAlpha'));
  assert.ok(recent.search.results.every((entry) => entry.lastActivityAt > 0));
  // A Done item is not surfaced by a Blocked search.
  assert.equal(blocked.search.results.some((entry) => entry.key === 'chat:cDone'), false);

  // The tree scope filters candidates; All Workspaces still means all authorized roots.
  const scoped = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'alpha' }) } }), { workspaceId: 'w2' });
  assert.deepEqual(scoped.search.results.map((entry) => entry.key), ['project:pOps']);
  assert.equal(scoped.search.scope, 'w2');
  assert.deepEqual(modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'alpha' }) } })).search.results.map((entry) => entry.key).includes('project:pOps'), true);

  // Inactive / empty / no-match / truncated results are explicit.
  const emptyQuery = modelFor(baseSnapshot());
  assert.equal(emptyQuery.search.active, false);
  assert.equal(emptyQuery.search.count, 0);
  assert.equal(emptyQuery.search.empty, true);
  const noMatch = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'zzz' }) } }));
  assert.equal(noMatch.search.active, true);
  assert.equal(noMatch.search.count, 0);
  assert.equal(noMatch.search.empty, true);
  const limited = searchWorkspaceTree(model, 'alpha', { limit: 2 });
  assert.equal(limited.count, 5);
  assert.equal(limited.results.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.empty, false);
  // Pure: search does not mutate the frozen model.
  assert.equal(model.search.count, 5);
});

test('UX hierarchy: roving visibility follows the persisted search results, not the collapsed tree', () => {
  const model = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'alpha' }) } }));
  const keys = treeVisibleKeys(model, 'all_workspaces');
  assert.deepEqual(keys, model.search.results.map((entry) => entry.key));
  assert.equal(keys.includes('chat:cAlpha'), true);
  // A node hidden by collapsed ancestors is focusable through its search hit.
  assert.equal(model.selection.visible, false);
  assert.equal(treeRovingKey(model, { view: 'all_workspaces', focusKey: 'chat:cBlocked' }), 'chat:cBlocked');
  // A different view does not leak the search results.
  const noQuery = modelFor(baseSnapshot());
  assert.equal(treeVisibleKeys(noQuery, 'blocked').join(','), 'chat:cBlocked');
  assert.equal(treeRovingKey(model, { view: 'blocked' }), 'chat:cBlocked');
});

test('UX hierarchy: roving and the single tab stop follow the effective ui.view/searchQuery overrides, not an unfiltered list', () => {
  const snapshot = baseSnapshot({
    windows: {
      main: mainWindow({
        view: 'recent', searchQuery: '',
        selection: { selectedId: 'chat:cAlpha' },
        expandedIds: ['folder:clients', 'project:pCore', 'folder:release'],
      }),
    },
  });
  const model = modelFor(snapshot);
  assert.equal(model.search.active, false);
  const selectedId = model.selection.selectedId;
  // No override: the recent smart list includes the selected chat and roving picks it.
  assert.ok(treeVisibleKeys(model, 'recent').includes('chat:cAlpha'));
  assert.equal(treeRovingKey(model, { view: 'recent', selectedId }), 'chat:cAlpha');
  const smart = renderWorkspaceTreeBodyHtml(model, { view: 'recent', selectedId });
  assert.ok(smart.includes('data-tree-open="chat:cAlpha" data-tree-row-target="chat:cAlpha" tabindex="0"'), 'smart-list rows carry the real tab stop');

  // A caller override (view stays recent, query becomes blocked) changes the rendered
  // hits; visibleKeys, roving and the hit's tabindex must all use that same pair.
  assert.deepEqual(treeVisibleKeys(model, 'recent', { searchQuery: 'blocked' }), ['chat:cBlocked']);
  assert.deepEqual(treeVisibleKeys(model, 'recent', 'blocked'), ['chat:cBlocked']);
  assert.equal(treeRovingKey(model, { view: 'recent', searchQuery: 'blocked', selectedId }), 'chat:cBlocked');
  const overridden = renderWorkspaceTreeBodyHtml(model, { view: 'recent', searchQuery: 'blocked', selectedId });
  assert.ok(overridden.includes('data-tree-open="chat:cBlocked" data-tree-row-target="chat:cBlocked" tabindex="0"'));
  assert.equal(overridden.includes('data-tree-open="chat:cAlpha"'), false);
  assert.equal(overridden.split('tabindex="0"').length - 1, 1, 'exactly one roving tab stop in the overridden view');

  // All Workspaces override from an unfiltered model whose selection is in the
  // unfiltered visibleOrder (the w672 F2 reproduction).
  const allOverride = renderWorkspaceTreePaneHtml(model, { view: 'all_workspaces', searchQuery: 'blocked', selectedId });
  assert.deepEqual(treeVisibleKeys(model, 'all_workspaces', { searchQuery: 'blocked' }), ['chat:cBlocked']);
  assert.equal(treeRovingKey(model, { view: 'all_workspaces', searchQuery: 'blocked', selectedId }), 'chat:cBlocked');
  assert.ok(allOverride.includes('data-tree-search-results="1" data-tree-search-count="1"'));
  assert.ok(allOverride.includes('data-tree-open="chat:cBlocked" data-tree-row-target="chat:cBlocked" tabindex="0"'));
  assert.equal(allOverride.includes('data-tree-open="chat:cAlpha"'), false);
  assert.equal(allOverride.split('data-tree-row-target="chat:cBlocked" tabindex="0"').length - 1, 1);

  // An explicit empty override clears an otherwise-active persisted query.
  const persisted = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'alpha', selection: { selectedId: 'chat:cAlpha' } }) } }));
  assert.deepEqual(treeVisibleKeys(persisted, 'all_workspaces'), persisted.search.results.map((entry) => entry.key));
  const cleared = treeVisibleKeys(persisted, 'all_workspaces', { searchQuery: '' });
  assert.deepEqual(cleared, persisted.visibleOrder);
  assert.equal(treeRovingKey(persisted, { view: 'all_workspaces', searchQuery: '', selectedId: persisted.selection.selectedId }), cleared[0]);
  const clearedBody = renderWorkspaceTreeBodyHtml(persisted, {
    view: 'all_workspaces', searchQuery: '', selectedId: persisted.selection.selectedId,
  });
  assert.ok(clearedBody.includes('role="tree"'));
  assert.equal(clearedBody.includes('data-tree-search-results="1"'), false);
  assert.ok(clearedBody.includes('data-tree-open="workspace:w1" data-tree-row-target="workspace:w1" tabindex="0"'));
});

// ---------------------------------------------------------------------------
// 3. Wiring + store: window view/searchQuery survive readback; patch is allow-listed
// ---------------------------------------------------------------------------

test('UX hierarchy wiring: window-state persists view/searchQuery for one pane only, validates them and drops spoofed fields', () => {
  const { store } = setupStore();
  const saved = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u1',
    body: {
      windowId: 'pane-a', expectedRevision: 0,
      actorId: 'somebody-else', ownerId: 'somebody-else',
      patch: {
        view: 'recent', searchQuery: '  alpha   project ', workspaceId: 'w1',
        selection: { selectedId: 'chat:c1' }, expandedIds: ['project:p1'],
        enabledModes: ['chat'], mode: 'chat',
      },
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(saved.body.result.window.view, 'recent');
  assert.equal(saved.body.result.window.searchQuery, 'alpha project');
  assert.equal(saved.body.result.windowRevision, 1);
  assert.equal(saved.body.snapshot.revision, 0, 'window view/search never bump the content revision');
  assert.equal(saved.body.snapshot.windows['pane-a'].view, 'recent');
  assert.equal(saved.body.snapshot.windows['pane-a'].searchQuery, 'alpha project');
  assert.equal(saved.body.snapshot.windows['pane-b'], undefined);
  assert.deepEqual(saved.body.snapshot.enabledModes, ['chat', 'code', 'game'], 'window-state cannot change enabled modes');
  const model = createWorkspaceTreeModel(saved.body.snapshot, { windowId: 'pane-a' });
  assert.equal(model.view, 'recent');
  assert.equal(model.searchQuery, 'alpha project');
  assert.deepEqual(model.search.results.map((entry) => entry.key), ['chat:c1']);
  assert.equal(model.window.view, 'recent');
  assert.equal(model.window.searchQuery, 'alpha project');

  // A second pane gets its own view/query; the first is untouched.
  const second = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u1',
    body: { windowId: 'pane-b', expectedRevision: 0, patch: { view: 'archived', searchQuery: 'ops' } },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.snapshot.windows['pane-a'].view, 'recent');
  assert.equal(second.body.snapshot.windows['pane-a'].searchQuery, 'alpha project');
  assert.equal(second.body.snapshot.windows['pane-b'].view, 'archived');
  assert.equal(second.body.snapshot.windows['pane-b'].searchQuery, 'ops');
  assert.deepEqual(second.body.snapshot.windowRevisions, { 'pane-a': 1, 'pane-b': 1 });

  // Stale window revision rejected without changing anything.
  const stale = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u1',
    body: { windowId: 'pane-a', expectedRevision: 0, patch: { view: 'blocked' } },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'workspace-tree/window-revision-conflict');
  assert.equal(store.readTree({ actorId: 'u1' }).windows['pane-a'].view, 'recent');

  const badView = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u1',
    body: { windowId: 'pane-a', expectedRevision: 1, patch: { view: 'bogus' } },
  });
  assert.equal(badView.status, 400);
  assert.equal(badView.body.code, 'workspace-tree/invalid-view');
  const badQuery = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u1',
    body: { windowId: 'pane-a', expectedRevision: 1, patch: { searchQuery: { evil: true } } },
  });
  assert.equal(badQuery.status, 400);
  assert.equal(badQuery.body.code, 'workspace-tree/invalid-input');
  assert.equal(store.readTree({ actorId: 'u1' }).windowRevisions['pane-a'], 1);

  // Legacy 'tree' canonicalizes to all_workspaces, and unknown query text stays bounded.
  const legacy = executeV7WorkspaceTreeOperation(store, {
    operation: 'windowState', actorId: 'u1',
    body: { windowId: 'pane-b', expectedRevision: 1, patch: { view: 'tree', searchQuery: 'q'.repeat(300) } },
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.snapshot.windows['pane-b'].view, 'all_workspaces');
  assert.equal(legacy.body.snapshot.windows['pane-b'].searchQuery.length, 120);
  assert.equal(normalizeWorkspaceTreeWindowId(' pane-a '), 'pane-a');
  assert.equal(normalizeWorkspaceTreeWindowId('bad window', 'main') === null, true);
});

// ---------------------------------------------------------------------------
// 4. Safe scope moves: canonical project chats cannot cross workspaces alone
// ---------------------------------------------------------------------------

test('UX hierarchy move safety: a canonical project chat is refused cross-workspace before any token/write; general chats are offered and move', () => {
  const { db, store } = setupStore();
  let snap = store.readTree({ actorId: 'u1' });
  let model = createWorkspaceTreeModel(snap, { windowId: 'main' });
  assert.equal(model.index['chat:c1'].projectId, 'p1', 'model index now exposes canonical chat ownership');
  const sameScope = treeMoveTargets(model, 'chat:c1');
  assert.ok(sameScope.some((target) => target.key === 'project:p1' && target.crossWorkspace === false));
  assert.deepEqual(sameScope.filter((target) => target.crossWorkspace), [], 'canonical chat never offered another workspace');
  assert.deepEqual(planTreeDrop(model, 'chat:c1', 'workspace:w2', 0.5), { ok: false, reason: 'cross-scope-unsupported' });
  assert.deepEqual(planTreeDrop(model, 'chat:c1', 'project:p9', 0.5), { ok: false, reason: 'cross-scope-unsupported' });

  const rejected = executeV7WorkspaceTreeOperation(store, {
    operation: 'move', actorId: 'u1',
    body: {
      workspaceId: 'w1', key: 'chat:c1', targetParentId: 'workspace:w2', targetWorkspaceId: 'w2',
      expectedRevision: snap.revision, activeWork: { decision: 'keep' },
    },
  });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.ok, false);
  assert.equal(rejected.body.code, 'workspace-tree/cross-scope-unsupported');
  const afterReject = store.readTree({ actorId: 'u1' });
  assert.equal(afterReject.revision, snap.revision, 'refused move bumps no content revision');
  assert.deepEqual(afterReject.windows, snap.windows);
  const conv = db.prepare('SELECT project_id FROM conversations WHERE id = ?').get('c1');
  assert.equal(conv.project_id, 'p1', 'canonical project ownership is unchanged');
  const afterRejectModel = createWorkspaceTreeModel(afterReject, { windowId: 'main' });
  assert.equal(afterRejectModel.index['chat:c1'].workspaceId, 'w1');
  assert.equal(afterRejectModel.index['chat:c1'].parentId, 'project:p1');

  // Same-workspace move of the canonical chat is still a valid target (only the cross is refused).
  const folder = store.createFolder({
    actorId: 'u1', workspaceId: 'w1', name: 'Review', parentId: 'workspace:w1', expectedRevision: afterReject.revision,
  });
  const withFolder = storeModel(store);
  const targets = treeMoveTargets(withFolder.model, 'chat:c1');
  assert.ok(targets.some((target) => target.key === folder.folder.key && target.crossWorkspace === false));

  // A repository-free general chat is overlay state: offered across workspaces and actually moves.
  const general = store.createChat({
    actorId: 'u1', workspaceId: 'w1', title: 'Loose alpha', parentId: 'workspace:w1', expectedRevision: withFolder.snapshot.revision,
  });
  const key = general.chat.key;
  assert.ok(key.startsWith('chat:gchat_'));
  const before = storeModel(store);
  assert.equal(before.model.index[key].projectId, undefined);
  const generalTargets = treeMoveTargets(before.model, key);
  assert.ok(generalTargets.some((target) => target.key === 'workspace:w2' && target.crossWorkspace === true), 'general chat offered cross-workspace root');
  assert.ok(generalTargets.some((target) => target.key === 'project:p9' && target.crossWorkspace === true), 'general chat offered cross-workspace project');
  const drop = planTreeDrop(before.model, key, 'workspace:w2', 0.5);
  assert.equal(drop.ok, true);
  assert.equal(drop.needsPreview, true);
  assert.equal(drop.targetParentId, 'workspace:w2');
  assert.equal(drop.targetWorkspaceId, 'w2');

  const preview = store.previewImpact({
    actorId: 'u1', workspaceId: 'w1', key, action: 'move', targetWorkspaceId: 'w2',
  });
  assert.equal(preview.requiresActiveWorkDecision, false);
  const moved = store.move({
    actorId: 'u1', workspaceId: 'w1', key, targetParentId: 'workspace:w2', targetWorkspaceId: 'w2',
    expectedRevision: before.snapshot.revision, impactToken: preview.token,
  });
  assert.equal(moved.crossScope, true);
  assert.equal(moved.moved.workspaceId, 'w2');
  const after = storeModel(store);
  assert.equal(after.model.index[key].workspaceId, 'w2');
  assert.equal(after.model.index[key].parentId, 'workspace:w2');
  assert.equal(after.model.index[key].archived, false);
  assert.equal(after.model.index['chat:c1'].workspaceId, 'w1', 'canonical chat stayed in its project workspace');
  assert.equal(after.model.visibleOrder.includes(key), true);
  assert.equal(after.model.search.results.length, 0);
  const afterSearch = createWorkspaceTreeModel({ ...after.snapshot, windows: { main: mainWindow({ searchQuery: 'loose' }) } }, { windowId: 'main' });
  assert.deepEqual(afterSearch.search.results.map((entry) => entry.key), [key]);
  assert.deepEqual(afterSearch.search.results[0].breadcrumb.map((entry) => entry.key), ['workspace:w2', key]);
});

// ---------------------------------------------------------------------------
// 5. Current destination shows the real tree nesting across Chat/Code/Game Studio
// ---------------------------------------------------------------------------

test('UX hierarchy destination: workspace › folders › project › chat path is derived from the tree for every experience', () => {
  const model = modelFor(baseSnapshot());
  const route = { workspaceId: 'w1', projectId: 'pCore', conversationId: 'cAlpha', view: 'chat', experience: 'chat' };
  const context = workspaceTreeContext(model, route);
  assert.deepEqual(context.path.map((entry) => entry.key),
    ['workspace:w1', 'folder:clients', 'project:pCore', 'folder:release', 'chat:cAlpha']);
  assert.equal(context.key, 'chat:cAlpha');

  const dest = workspaceTreeDestination(model, route);
  assert.equal(dest.label, 'Engineering › Clients › Core API › Release notes › Alpha launch chat');
  assert.equal(dest.sendable, true);
  assert.equal(dest.reason, null);
  assert.deepEqual(dest.path.map((entry) => entry.kind), ['workspace', 'folder', 'project', 'folder', 'chat']);
  // The same destination for Chat / Code / Game Studio routes (no mode drift).
  const labels = ['chat', 'code', 'game'].map((experience) => workspaceTreeDestination(model, { ...route, experience }).label);
  assert.deepEqual([...new Set(labels)], [dest.label]);
  const html = renderWorkspaceTreeDestinationHtml(model, route);
  assert.ok(html.includes('data-tree-destination="1"') && html.includes('data-tree-sendable="true"'));
  assert.ok(html.includes('Engineering › Clients › Core API › Release notes › Alpha launch chat'));
  assert.equal(html.includes('Archived'), false);

  // Project-only destination stops at the project path; workspace-only keeps the honest block reason.
  const projectOnly = workspaceTreeDestination(model, { workspaceId: 'w1', projectId: 'pCore', view: 'code', experience: 'code' });
  assert.equal(projectOnly.label, 'Engineering › Clients › Core API');
  const workspaceOnly = workspaceTreeDestination(model, { workspaceId: 'w1', view: 'chat', experience: 'chat' });
  assert.equal(workspaceOnly.label, 'Engineering › New chat');
  assert.equal(workspaceOnly.sendable, false);
  assert.ok(workspaceOnly.reason && workspaceOnly.reason.length > 0);
  // Game Studio route does not append "New chat".
  assert.equal(workspaceTreeDestination(model, { workspaceId: 'w1', view: 'game', experience: 'game' }).label, 'Engineering');

  // An inconsistent route (project of another workspace) never relabels the route's workspace.
  const mismatched = workspaceTreeDestination(model, { workspaceId: 'w2', projectId: 'pCore', conversationId: 'cAlpha', view: 'chat', experience: 'chat' });
  assert.equal(mismatched.path.length, 0);
  assert.ok(mismatched.label.startsWith('Operations ›'));
  assert.equal(mismatched.label.includes('Clients'), false);
});

// ---------------------------------------------------------------------------
// 6. Accessible UI: search chrome, results with breadcrumbs, statuses, persisted view
// ---------------------------------------------------------------------------

test('UX hierarchy UI: search form is labelled/bounded, results carry hierarchy + existing status chips, and empty/escaped/truncated states are explicit', () => {
  const plain = modelFor(baseSnapshot());
  const idle = renderWorkspaceTreePaneHtml(plain, { view: 'all_workspaces' });
  assert.ok(idle.includes('role="search"') && idle.includes('data-tree-search="1"'));
  assert.ok(idle.includes('data-tree-search-input="1"'));
  assert.ok(idle.includes('type="search"') && idle.includes('maxlength="120"'));
  assert.ok(idle.includes('aria-label="Search — All Workspaces"'));
  assert.ok(idle.includes('role="tree"'), 'an empty query leaves the hierarchy untouched');
  assert.ok(idle.includes('data-tree-search-summary="1"'));
  assert.equal(idle.includes('data-tree-search-results="1"'), false);
  assert.equal(idle.includes('data-tree-search-clear="1"'), false);

  const searched = modelFor(baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'alpha', selection: { selectedId: 'chat:cAlpha' } }) } }));
  const html = renderWorkspaceTreePaneHtml(searched, { view: 'all_workspaces' });
  assert.ok(html.includes('data-tree-search-results="1" data-tree-search-count="5"'));
  assert.equal(html.split('data-tree-search-hit="1"').length - 1, 5, 'five search hit rows, one marker each');
  assert.ok(html.includes('value="alpha"'));
  assert.ok(html.includes('data-tree-search-clear="1" aria-label="Clear"'));
  assert.ok(html.includes('data-tree-search-summary="1">All Workspaces: 5 items · “alpha”</div>'));
  // Result order follows the tree's pre-order and only non-archived items appear.
  const order = [...html.matchAll(/data-tree-open="(chat:[^"]+|project:[^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(order, ['chat:cAlpha', 'chat:cDone', 'chat:cBlocked', 'chat:gAlpha', 'project:pOps']);
  assert.equal(order.includes('chat:gArchived'), false);
  // The row keeps the hierarchy breadcrumb and the existing status/colour chip contract.
  assert.ok(html.includes('data-tree-search-path="1" dir="auto">Engineering › Clients › Core API › Release notes</span>'));
  assert.ok(html.includes('data-tree-search-path="1" dir="auto">Engineering › Clients › Core API</span>'));
  assert.ok(html.includes('data-tree-status="action_needed"') && html.includes('data-tree-status="done"') && html.includes('data-tree-status="blocked"'));
  assert.ok(html.includes('style="--wt-status-color:var(--orange)"'));
  assert.ok(html.includes('style="--wt-status-color:var(--green)"'));
  assert.ok(html.includes('style="--wt-status-color:var(--red)"'));
  assert.ok(html.includes('aria-label="Action needed — responsible: You"'), 'responsible party stays on the status chip');
  assert.ok(html.includes('class="wt-flat-item wt-selected"'), 'persisted selection wraps the flat row so the existing selected CSS applies');
  assert.ok(html.includes('<div class="wt-row wt-flat-row" data-tree-row="chat:cAlpha" data-tree-search-hit="1">'), 'flat row keeps its data-tree-row hook');
  assert.equal(html.includes('data-tree-draggable="true"'), false, 'flat search hits are not drag sources');

  // The roving tab stop in the results is focusKey, not the first row.
  const focused = renderWorkspaceTreeBodyHtml(searched, { view: 'all_workspaces', focusKey: 'chat:cDone' });
  assert.ok(focused.includes('data-tree-open="chat:cDone" data-tree-row-target="chat:cDone" tabindex="0"'));
  assert.ok(focused.includes('data-tree-open="chat:cAlpha" data-tree-row-target="chat:cAlpha" tabindex="-1"'));
  assert.equal(treeRovingKey(searched, { view: 'all_workspaces', focusKey: 'chat:cDone' }), 'chat:cDone');

  const none = renderWorkspaceTreePaneHtml(plain, { view: 'all_workspaces', searchQuery: 'zzz' });
  assert.ok(none.includes('data-tree-search-empty="1"'));
  assert.ok(none.includes('All Workspaces · “zzz”: no items'));
  assert.equal(none.includes('data-tree-search-results="1"'), false);

  // The query is text, never markup; the input value is escaped too.
  const evil = renderWorkspaceTreePaneHtml(plain, { view: 'all_workspaces', searchQuery: '<img src=x onerror=alert(1)>' });
  assert.equal(evil.includes('<img src=x'), false);
  assert.ok(evil.includes('value="&lt;img src=x onerror=alert(1)&gt;"'));
  assert.ok(evil.includes('data-tree-search-empty="1"'));
});

test('UX hierarchy UI: a persisted view renders by default, smart views narrow search, and >50 matches state is explicit', () => {
  const persisted = modelFor(baseSnapshot({ windows: { main: mainWindow({ view: 'blocked' }) } }));
  const smart = renderWorkspaceTreePaneHtml(persisted);
  assert.ok(smart.includes('data-tree-smart-list="blocked"'));
  assert.ok(smart.includes('data-tree-view="blocked" aria-pressed="true"'));
  assert.equal(smart.includes('role="tree"'), false, 'persisted smart view is not silently reset to the tree');
  assert.ok(smart.includes('data-tree-open="chat:cBlocked"'));
  assert.equal(smart.includes('data-tree-open="chat:cDone"'), false);

  const scopedSearch = modelFor(baseSnapshot({ windows: { main: mainWindow({ view: 'blocked', searchQuery: 'alpha' }) } }));
  const scopedHtml = renderWorkspaceTreePaneHtml(scopedSearch);
  assert.ok(scopedHtml.includes('data-tree-search-results="1" data-tree-search-count="1"'));
  assert.ok(scopedHtml.includes('data-tree-open="chat:cBlocked"'));
  assert.equal(scopedHtml.includes('data-tree-open="chat:cDone"'), false);
  assert.ok(scopedHtml.includes('Blocked: 1 items · “alpha”'));

  // Device-level smart-view count markup alone does not filter: Arabic translator reuse stays intact.
  const translated = renderWorkspaceTreeSmartViewsHtml(persisted, {
    t: (key, fallback) => (key === 'wtViewBlocked' ? 'محجوب' : key === 'wtSmartTitle' ? '{label}: {count}' : fallback),
  });
  assert.ok(translated.includes('محجوب') && translated.includes('aria-pressed="true"'));

  // >50 matches: count is the truthful total, only the limit is rendered, and the note is explicit.
  const bulk = baseSnapshot({ windows: { main: mainWindow({ searchQuery: 'bulk' }) } });
  for (let i = 1; i <= 55; i += 1) {
    bulk.items.push({
      key: `chat:bulk${i}`, kind: 'chat', id: `bulk${i}`, workspaceId: 'w1',
      parentId: 'project:pCore', position: 100 + i, label: `Bulk chat ${String(i).padStart(2, '0')}`,
      projectId: 'pCore', status: 'pending',
    });
  }
  const bulkModel = modelFor(bulk);
  assert.equal(bulkModel.search.count, 55);
  assert.equal(bulkModel.search.results.length, 50);
  assert.equal(bulkModel.search.truncated, true);
  assert.equal(bulkModel.smartViews.find((view) => view.id === 'all_workspaces').count, 62, 'smart-view derived counts stay independent of search');
  const bulkHtml = renderWorkspaceTreePaneHtml(bulkModel);
  assert.ok(bulkHtml.includes('data-tree-search-results="1" data-tree-search-count="55"'));
  assert.ok(bulkHtml.includes('data-tree-search-truncated="1" data-tree-search-shown="50" data-tree-search-total="55"'));
  assert.ok(bulkHtml.includes('>50 / 55</div>'));
  assert.equal(bulkHtml.split('data-tree-search-hit="1"').length - 1, 50);
});
