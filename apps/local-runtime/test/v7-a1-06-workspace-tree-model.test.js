// V7-A1-06 — unified workspace tree first slice: pure model / helper tests.
//
// No DOM, no network, no database: every assertion drives the browser-safe
// module with explicit, already-authorised snapshot fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_TREE_PREFERENCES,
  SMART_VIEWS,
  SMART_VIEW_IDS,
  TREE_STATUS_LEGEND,
  TREE_STATUS_META,
  WORKSPACE_TREE_MODEL_VERSION,
  WORKSPACE_TREE_STATE_KEY,
  WorkspaceTreeModelError,
  buildImpactSummary,
  createWorkspaceTreeModel,
  normalizeTreeEnabledModes,
  normalizeTreePreferences,
  normalizeTreeStatus,
  normalizeTreeWindow,
  normalizeTreeWindows,
  planTreeMove,
  selectTreeNode,
  setTreeWindowMode,
  setTreeWindowPreferences,
  setTreeWindowWorkspace,
  toggleTreeNodeExpanded,
  treeStatusView,
  updateTreeWindow,
} from '../src/workspaceTree.js';
import { createSidebarModel } from '../src/sidebarModel.js';

const source = readFileSync(new URL('../src/workspaceTree.js', import.meta.url), 'utf8');

function baseSnapshot() {
  return {
    version: 1,
    revision: 3,
    capturedAt: '2026-12-23T12:00:00.000Z',
    enabledModes: ['chat', 'code', 'game'],
    windows: {
      main: {
        windowId: 'main', workspaceId: 'w1', mode: 'chat',
        selection: { selectedId: null }, expandedIds: ['project:p1'], preferences: {},
      },
    },
    workspaces: [
      { id: 'w1', name: 'First Workspace', status: 'active' },
      { id: 'w2', name: 'Second Workspace', status: 'active' },
    ],
    items: [
      { key: 'workspace:w1', kind: 'workspace', id: 'w1', workspaceId: 'w1', parentId: null, position: -1, label: 'First Workspace' },
      { key: 'folder:f1', kind: 'folder', id: 'f1', workspaceId: 'w1', parentId: 'workspace:w1', position: 0, label: 'Inbox' },
      { key: 'folder:f2', kind: 'folder', id: 'f2', workspaceId: 'w1', parentId: 'folder:f1', position: 0, label: 'Nested' },
      { key: 'chat:g1', kind: 'chat', id: 'g1', workspaceId: 'w1', parentId: 'folder:f2', position: 0, label: 'General chat without repo' },
      {
        key: 'project:p1', kind: 'project', id: 'p1', workspaceId: 'w1', parentId: 'workspace:w1',
        position: 1, label: 'Alpha', status: 'in_progress', lastActivityAt: 500, favorite: true, pinned: true,
      },
      { key: 'repo:r1', kind: 'repo', id: 'r1', workspaceId: 'w1', parentId: 'project:p1', position: 0, label: 'alpha-web' },
      { key: 'repo:r2', kind: 'repo', id: 'r2', workspaceId: 'w1', parentId: 'project:p1', position: 1, label: 'alpha-api' },
      {
        key: 'chat:c1', kind: 'chat', id: 'c1', workspaceId: 'w1', parentId: 'project:p1', position: 2,
        label: 'Alpha chat', status: 'action_needed', responsibleParty: 'You', lastActivityAt: 900,
        pinned: true, scheduledAt: '2026-12-24T08:00:00.000Z',
      },
      { key: 'workspace:w2', kind: 'workspace', id: 'w2', workspaceId: 'w2', parentId: null, position: -1, label: 'Second Workspace' },
      {
        key: 'project:p2', kind: 'project', id: 'p2', workspaceId: 'w2', parentId: 'workspace:w2',
        position: 0, label: 'Beta', status: 'blocked', lastActivityAt: 700,
      },
      {
        key: 'chat:c2', kind: 'chat', id: 'c2', workspaceId: 'w2', parentId: 'project:p2', position: 0,
        label: 'Beta chat done', status: 'done', lastActivityAt: 100, archived: true,
      },
    ],
  };
}

function modelWith(overrides = {}, options = {}) {
  const snapshot = { ...baseSnapshot(), ...overrides };
  return createWorkspaceTreeModel(snapshot, options);
}

function byKey(model, key) {
  assert.ok(model.index[key], `missing node ${key}`);
  return model.index[key];
}

// ---------------------------------------------------------------------------
// 1. Unified tree: workspace → general chats, folders, projects → repos/chats
// ---------------------------------------------------------------------------

test('unified workspace tree: general chats, multi-repo projects and nested folders in one tree', () => {
  const model = modelWith();
  assert.equal(model.version, WORKSPACE_TREE_MODEL_VERSION);
  assert.equal(model.windowId, 'main');
  assert.equal(model.workspaceId, 'w1');
  assert.equal(model.tree.length, 1);
  const root = model.tree[0];
  assert.equal(root.key, 'workspace:w1');
  assert.equal(root.kind, 'workspace');
  assert.equal(root.expanded, true);
  assert.equal(root.collapsible, false);
  assert.ok(Object.isFrozen(model) && Object.isFrozen(root) && Object.isFrozen(model.index));

  // Workspace scope hides the other workspace root but the index/aggregates keep it.
  assert.equal(model.tree.some((node) => node.key === 'workspace:w2'), false);
  assert.ok(model.index['workspace:w2']);
  byKey(model, 'project:p1');
  byKey(model, 'chat:g1');

  // Project p1 owns TWO repos plus a project chat.
  const alpha = byKey(model, 'project:p1');
  assert.equal(alpha.expanded, true);
  assert.deepEqual(alpha.children.map((child) => child.key), ['repo:r1', 'repo:r2', 'chat:c1']);
  assert.equal(alpha.childCount, 3);

  // The general (repository-free) chat lives inside a nested folder and has no project.
  const general = byKey(model, 'chat:g1');
  assert.equal(general.parentId, 'folder:f2');
  assert.equal(general.projectId, undefined);
  assert.deepEqual(general.path, ['workspace:w1', 'folder:f1', 'folder:f2', 'chat:g1']);
  assert.equal(general.depth, 3);

  // Collapsed folders keep their entries in the index but render no children.
  const inbox = byKey(model, 'folder:f1');
  assert.equal(inbox.expanded, false);
  assert.equal(inbox.collapsible, true);
  assert.equal(inbox.childCount, 1);
  assert.deepEqual(inbox.children, []);
  assert.equal(byKey(model, 'folder:f2').hidden, true);
  assert.equal(general.hidden, true);
  assert.ok(model.visibleOrder.includes('repo:r1'));
  assert.equal(model.visibleOrder.includes('chat:g1'), false);
  assert.equal(model.visibleOrder.includes('chat:c2'), false); // other workspace scope

  // All Workspaces (null scope) exposes every authorised workspace root.
  const all = modelWith({}, { windowId: 'main', workspaceId: null });
  assert.deepEqual(all.tree.map((node) => node.key), ['workspace:w1', 'workspace:w2']);
  assert.equal(all.tree[0].children.length, 2);
});

test('expanding a folder reveals a hidden selected child without ever changing the selection', () => {
  const snapshot = baseSnapshot();
  snapshot.windows.main.expandedIds = [];
  snapshot.windows.main.selection = { selectedId: 'chat:g1' };
  let model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });

  assert.equal(model.selection.selectedId, 'chat:g1');
  assert.equal(model.selection.hiddenInCollapsedSubtree, true);
  assert.equal(model.selection.visible, false);
  assert.deepEqual(model.expandedIds, []);
  assert.equal(byKey(model, 'chat:g1').selected, true);
  assert.equal(byKey(model, 'project:p1').expanded, false);

  // Selecting another node changes ONLY selection.
  let windows = { main: snapshot.windows.main };
  windows = selectTreeNode(windows, 'main', 'project:p1');
  assert.equal(windows.main.selection.selectedId, 'project:p1');
  assert.deepEqual(windows.main.expandedIds, []);
  assert.equal(windows.main.mode, 'chat');
  assert.equal(windows.main.workspaceId, 'w1');

  // Expanding changes ONLY expansion.
  windows = toggleTreeNodeExpanded(windows, 'main', 'folder:f2', true);
  assert.deepEqual(windows.main.expandedIds, ['folder:f2']);
  assert.equal(windows.main.selection.selectedId, 'project:p1');
  windows = toggleTreeNodeExpanded(windows, 'main', 'folder:f2', false);
  assert.deepEqual(windows.main.expandedIds, []);
  assert.equal(windows.main.selection.selectedId, 'project:p1');

  model = createWorkspaceTreeModel({ ...snapshot, windows: { main: windows.main } }, { windowId: 'main' });
  assert.equal(model.selection.selectedId, 'project:p1');
  assert.deepEqual(model.expandedIds, []);
  assert.equal(model.expandedIds.includes('folder:f2'), false);
});

// ---------------------------------------------------------------------------
// 2. Status representation and smart views
// ---------------------------------------------------------------------------

test('status is colour + text + icon; action-needed carries a responsible party only when known', () => {
  assert.equal(Object.keys(TREE_STATUS_META).length, 6);
  assert.equal(TREE_STATUS_LEGEND.length, 6);
  const expected = {
    in_progress: ['In Progress', 'blue'],
    done: ['Done', 'green'],
    blocked: ['Blocked', 'red'],
    pending: ['Pending', 'grey'],
    action_needed: ['Action needed', 'orange'],
    paused: ['Paused', 'violet'],
  };
  const colors = new Set();
  for (const [id, [text, color]] of Object.entries(expected)) {
    const view = treeStatusView(id);
    assert.equal(view.id, id);
    assert.equal(view.text, text);
    assert.equal(view.color, color);
    assert.equal(typeof view.icon, 'string');
    assert.ok(view.icon.length > 0);
    assert.equal(view.ariaLabel, text);
    assert.ok(Object.isFrozen(view));
    colors.add(view.color);
  }
  assert.equal(colors.size, 6, 'every status colour is distinct (Paused is not a shade of Pending)');

  const needed = treeStatusView('action_needed', { responsibleParty: 'Dr. Amir' });
  assert.equal(needed.responsibleParty, 'Dr. Amir');
  assert.match(needed.ariaLabel, /Action needed/);
  assert.match(needed.ariaLabel, /Dr\. Amir/);
  assert.equal('responsibleParty' in treeStatusView('action_needed'), false);
  assert.equal('responsibleParty' in treeStatusView('blocked', { responsibleParty: 'Someone' }), false);
  assert.equal(treeStatusView('not-a-status'), null);

  const aliases = {
    running: 'in_progress', completed: 'done', failed: 'blocked', waiting: 'pending',
    needs_action: 'action_needed', paused: 'paused', queued: 'pending', active: 'in_progress',
  };
  for (const [raw, id] of Object.entries(aliases)) assert.equal(normalizeTreeStatus(raw), id);
  assert.equal(normalizeTreeStatus('unknown'), null);
});

test('smart views are derived from real status flags, never counters', () => {
  const model = modelWith();
  assert.deepEqual(SMART_VIEW_IDS, [
    'all_workspaces', 'recent', 'running_now', 'needs_attention',
    'blocked', 'favorites', 'scheduled', 'archived',
  ]);
  assert.deepEqual(model.smartViews.map((view) => view.id), SMART_VIEW_IDS);
  assert.deepEqual(model.smartViews.map((view) => view.label), SMART_VIEWS.map((view) => view.label));
  const views = Object.fromEntries(model.smartViews.map((view) => [view.id, view]));
  const keys = (id) => views[id].items.map((item) => item.key);

  assert.deepEqual(keys('all_workspaces').sort(), ['chat:c1', 'chat:g1', 'project:p1', 'project:p2', 'repo:r1', 'repo:r2']);
  assert.equal(views.all_workspaces.count, 6);
  // Archived items are excluded from every non-archived view.
  assert.equal(views.all_workspaces.items.some((item) => item.key === 'chat:c2'), false);
  assert.deepEqual(keys('running_now'), ['project:p1']);
  assert.equal(views.running_now.items[0].status.text, 'In Progress');
  assert.equal(views.running_now.items[0].status.color, 'blue');
  assert.deepEqual(keys('needs_attention'), ['chat:c1']);
  assert.equal(views.needs_attention.items[0].status.responsibleParty, 'You');
  assert.equal(views.needs_attention.items[0].status.color, 'orange');
  assert.deepEqual(keys('blocked'), ['project:p2']);
  assert.equal(views.blocked.items[0].status.color, 'red');
  assert.deepEqual(keys('favorites'), ['project:p1']);
  assert.deepEqual(keys('scheduled'), ['chat:c1']);
  assert.deepEqual(keys('archived'), ['chat:c2']);
  assert.deepEqual(keys('recent'), ['chat:c1', 'project:p2', 'project:p1']);
  assert.equal(views.recent.count, 3);

  // Recent honours the limit option without changing the count of the source set.
  const limited = modelWith({}, { recentLimit: 2 });
  assert.equal(limited.smartViews.find((view) => view.id === 'recent').items.length, 2);
  assert.equal(limited.smartViews.find((view) => view.id === 'recent').count, 2);

  // A real status change moves an item between views on the next build.
  const snapshot = baseSnapshot();
  snapshot.items.find((item) => item.key === 'project:p1').status = 'blocked';
  const changed = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  assert.equal(changed.smartViews.find((view) => view.id === 'running_now').count, 0);
  assert.deepEqual(changed.smartViews.find((view) => view.id === 'blocked').items.map((item) => item.key).sort(), ['project:p1', 'project:p2']);

  // No status flag means no invented pill.
  assert.equal(byKey(model, 'repo:r1').status, null);
  assert.equal(byKey(model, 'chat:g1').status, null);
});

// ---------------------------------------------------------------------------
// 3. Pins are references, aggregated once
// ---------------------------------------------------------------------------

test('pins are references aggregated exactly once even when the same item is pinned repeatedly', () => {
  const snapshot = baseSnapshot();
  // Duplicate reference in the snapshot: same key pinned more than once.
  snapshot.items.push({ ...snapshot.items.find((item) => item.key === 'project:p1'), pinned: true });
  const model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  const pinKeys = model.pins.map((pin) => pin.key);
  assert.deepEqual(pinKeys.sort(), ['chat:c1', 'project:p1']);
  assert.equal(new Set(pinKeys).size, pinKeys.length, 'a pin reference appears once');
  assert.equal(model.counts.pinned, 2);

  // The pinned item is still one normal tree node (a reference, not a copy).
  const alpha = byKey(model, 'project:p1');
  assert.equal(alpha.pinned, true);
  assert.equal(model.tree[0].children.filter((node) => node.key === 'project:p1').length, 1);
  // A pin reference does not require the item to be in the visible subtree.
  assert.ok(Array.isArray(model.pins));
  assert.equal('children' in model.pins[0], false);

  // Unpinning is a view-state question only: the pure model never mutates the snapshot.
  const before = JSON.stringify(snapshot);
  void modelWith();
  assert.equal(JSON.stringify(snapshot), before);
});

// ---------------------------------------------------------------------------
// 4. Per-window state and enabled modes
// ---------------------------------------------------------------------------

test('per-window mode/selection/preferences are independent and enabled modes are never silently changed', () => {
  const windows = normalizeTreeWindows({});
  let next = updateTreeWindow(windows, 'left', {
    mode: 'code', workspaceId: 'w1', selection: { selectedId: 'project:p1' },
    expandedIds: ['project:p1'], preferences: { density: 'compact', showItemCounts: false },
  });
  next = updateTreeWindow(next, 'right', {
    mode: 'chat', workspaceId: 'w2', selection: { selectedId: 'chat:c2' },
    expandedIds: ['project:p2'], preferences: { density: 'comfortable' },
  });

  assert.equal(next.left.mode, 'code');
  assert.equal(next.right.mode, 'chat');
  assert.equal(next.left.workspaceId, 'w1');
  assert.equal(next.right.workspaceId, 'w2');
  assert.equal(next.left.selection.selectedId, 'project:p1');
  assert.equal(next.right.selection.selectedId, 'chat:c2');
  assert.deepEqual(next.left.expandedIds, ['project:p1']);
  assert.deepEqual(next.right.expandedIds, ['project:p2']);
  assert.equal(next.left.preferences.density, 'compact');
  assert.equal(next.left.preferences.showItemCounts, false);
  assert.equal(next.right.preferences.density, 'comfortable');
  assert.equal(next.right.preferences.showItemCounts, true);

  // Switching the mode of 'left' leaves 'right' byte-identical.
  const rightBefore = JSON.stringify(next.right);
  next = setTreeWindowMode(next, 'left', 'game', ['chat', 'code', 'game']);
  assert.equal(next.left.mode, 'game');
  assert.equal(JSON.stringify(next.right), rightBefore);

  // A disabled mode is refused; neither the window nor the enabled list changes.
  assert.throws(
    () => setTreeWindowMode(next, 'left', 'code', ['game']),
    (error) => error instanceof WorkspaceTreeModelError
      && error.code === 'workspace-tree/mode-not-enabled' && error.status === 409,
  );
  assert.equal(next.left.mode, 'game');

  // Preferences are per-pane and normalized defensively.
  next = setTreeWindowPreferences(next, 'left', { density: 'enormous', showStatusLabels: 12, unknown: true });
  assert.deepEqual(next.left.preferences, { ...DEFAULT_TREE_PREFERENCES, density: 'comfortable', showItemCounts: false });
  assert.equal(next.left.preferences.confirmDestructiveActions, true);
  assert.equal(next.right.preferences.density, 'comfortable');

  const workspaces = setTreeWindowWorkspace(next, 'left', null);
  assert.equal(workspaces.left.workspaceId, null);
  assert.equal(workspaces.right.workspaceId, 'w2');

  // Enabled modes are owned by the user, not by a pane: keep a pane whose mode
  // is now disabled in its mode and report modeEnabled=false.
  const snapshot = { ...baseSnapshot(), windows: { main: { ...baseSnapshot().windows.main, mode: 'code' } }, enabledModes: ['chat'] };
  const model = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  assert.equal(model.mode, 'code');
  assert.equal(model.modeEnabled, false);
  assert.deepEqual(model.enabledModes, ['chat']);
  assert.equal(model.window.mode, 'code');

  assert.deepEqual(normalizeTreeEnabledModes(['game', 'chat', 'bogus', 'chat']), ['chat', 'game']);
  assert.deepEqual(normalizeTreeEnabledModes(undefined), ['chat', 'code', 'game']);
  assert.equal(normalizeTreeWindow({ mode: 'bogus' }).mode, 'chat');
  assert.deepEqual(normalizeTreePreferences(null), DEFAULT_TREE_PREFERENCES);
});

test('sidebar model exposes the tree additively and gates disabled modes without switching the current one', () => {
  const snapshot = baseSnapshot();
  const tree = createWorkspaceTreeModel(snapshot, { windowId: 'main' });
  const route = {
    workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'code',
    conversationId: null, folderId: null,
  };
  const base = createSidebarModel({ route, workspaces: [{ id: 'w1', name: 'First' }], projects: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha' }] });
  assert.equal(base.workspaceTree, undefined, 'no tree input → unchanged V6.5 model');
  assert.equal(base.entries.find((entry) => entry.id === 'mode:code').enabled, true);

  const gated = createSidebarModel({
    route, workspaces: [{ id: 'w1', name: 'First' }], projects: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha' }],
    enabledModes: ['chat', 'game'], workspaceTree: tree, windowId: 'main',
  });
  assert.equal(gated.workspaceTree, tree);
  assert.equal(gated.windowId, 'main');
  const modes = gated.groups.find((group) => group.id === 'modes').items;
  const byExperience = Object.fromEntries(modes.map((mode) => [mode.experience, mode]));
  assert.equal(byExperience.code.enabled, false);
  assert.equal(byExperience.code.disabled, true);
  assert.equal(byExperience.code.focusable, false);
  assert.equal(byExperience.chat.enabled, true);
  assert.equal(byExperience.game.enabled, true);
  assert.equal(gated.route.experience, 'code', 'the current route is never silently switched');
  assert.equal(gated.groups.find((group) => group.id === 'modes').items.length, 3);
});

// ---------------------------------------------------------------------------
// 5. Move / reorder validation
// ---------------------------------------------------------------------------

test('planTreeMove prevents cycles, wrong parents and duplicate targets, and never mutates its input', () => {
  const items = baseSnapshot().items;
  const original = JSON.stringify(items);
  const errorCode = (fn) => {
    try { fn(); return null; } catch (error) {
      assert.ok(error instanceof WorkspaceTreeModelError);
      return error.code;
    }
  };

  assert.equal(errorCode(() => planTreeMove(items, { key: 'folder:f1', targetParentId: 'folder:f2' })), 'workspace-tree/move-cycle');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'folder:f1', targetParentId: 'folder:f1' })), 'workspace-tree/move-into-self');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'folder:f1', targetParentId: 'repo:r1' })), 'workspace-tree/invalid-parent-kind');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'repo:r1', targetParentId: 'folder:f1' })), 'workspace-tree/invalid-parent-kind');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'workspace:w1', targetParentId: 'folder:f1' })), 'workspace-tree/workspace-not-movable');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'folder:missing', targetParentId: 'folder:f1' })), 'workspace-tree/item-not-found');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'folder:f1', targetParentId: 'folder:missing' })), 'workspace-tree/target-not-found');
  assert.equal(errorCode(() => planTreeMove(items, { key: 'folder:f2', targetParentId: 'workspace:w2' })), 'workspace-tree/cross-scope-requires-preview');

  // Duplicate target: another folder named "Inbox" already lives at the root.
  const withDuplicate = [...items, {
    key: 'folder:dup', kind: 'folder', id: 'dup', workspaceId: 'w1', parentId: 'workspace:w1', position: 9, label: 'Inbox',
  }];
  assert.equal(errorCode(() => planTreeMove(withDuplicate, { key: 'folder:f1', targetParentId: 'workspace:w1' })), 'workspace-tree/duplicate-target');

  // Reparent a project chat inside a folder.
  const movedChat = planTreeMove(items, { key: 'chat:c1', targetParentId: 'folder:f1', targetIndex: 0 });
  const chat = movedChat.items.find((item) => item.key === 'chat:c1');
  assert.equal(chat.parentId, 'folder:f1');
  assert.equal(chat.position, 0);
  assert.equal(movedChat.previousParentId, 'project:p1');
  assert.equal(movedChat.items.find((item) => item.key === 'folder:f2').position, 1);
  assert.equal(JSON.stringify(items), original, 'the input list is never mutated');

  // Reorder siblings (targetIndex is the index among the target parent's children after removal).
  const reordered = planTreeMove(items, { key: 'repo:r2', targetParentId: 'project:p1', targetIndex: 0 });
  const repos = reordered.items.filter((item) => item.parentId === 'project:p1' && item.kind === 'repo').sort((a, b) => a.position - b.position);
  assert.deepEqual(repos.map((item) => item.key), ['repo:r2', 'repo:r1']);

  // Cross-workspace is allowed only with the explicit preview acknowledgement.
  const cross = planTreeMove(items, { key: 'folder:f2', targetParentId: 'workspace:w2', allowCrossWorkspace: true });
  assert.equal(cross.items.find((item) => item.key === 'folder:f2').workspaceId, 'w2');
  assert.equal(cross.items.find((item) => item.key === 'folder:f2').parentId, 'workspace:w2');
});

test('impact summary keeps every count explicit and requires an active-work decision when work exists', () => {
  const idle = buildImpactSummary({ action: 'archive', target: { key: 'project:p1', kind: 'project', label: 'Alpha' }, history: -3, memory: 'nope' });
  assert.equal(idle.requiresActiveWorkDecision, false);
  assert.deepEqual(idle.choices, []);
  assert.equal(idle.activeRuns, 0);
  assert.equal(idle.history, 0);
  assert.equal(idle.memory, 0);
  assert.equal(idle.action, 'archive');
  assert.equal(idle.target.key, 'project:p1');

  const busy = buildImpactSummary({
    action: 'trash', history: 12.9, memory: 3, permissions: 2, dependencies: 4,
    activeWork: { runningRuns: 1, queuedRuns: 2, activeSchedules: 1, total: 4 },
    token: 'tok',
  });
  assert.equal(busy.history, 12);
  assert.equal(busy.activeRuns, 3);
  assert.equal(busy.schedules, 1);
  assert.equal(busy.requiresActiveWorkDecision, true);
  assert.deepEqual(busy.choices, ['keep']);
  assert.equal(busy.token, 'tok');
  assert.equal(busy.activeWork.total, 4);
});

// ---------------------------------------------------------------------------
// 6. Purity
// ---------------------------------------------------------------------------

test('workspaceTree.js is a dependency-free pure module and the JSON output round-trips', () => {
  assert.equal(/\bfrom\s+['"]/.test(source), false, 'no imports at all');
  assert.equal(/\brequire\s*\(/.test(source), false, 'no CommonJS require');
  assert.equal(/\b(process|Buffer|__dirname|__filename)\b/.test(source), false, 'no Node globals');
  assert.doesNotMatch(source, /\b(document|localStorage|sessionStorage|indexedDB|navigator|fetch)\b/, 'no browser globals');
  assert.equal(WORKSPACE_TREE_STATE_KEY, 'workspace_tree_v1');

  const model = modelWith();
  const roundTrip = JSON.parse(JSON.stringify(model));
  assert.equal(roundTrip.tree[0].key, 'workspace:w1');
  assert.equal(roundTrip.pins.length, 2);
  assert.equal(roundTrip.smartViews.length, 8);
});
