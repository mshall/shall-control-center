// V6.5 §7 unified sidebar IA model — pure helper tests.
//
// No DOM, network, runtime server or database: every test drives the pure
// browser-safe model with explicit route/data fixtures. The final test runs
// its navigation actions through the existing experienceRoute reducer, the
// one authoritative route state the model must preserve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createAuthorizationContext,
  createNavigationState,
  navigationReducer,
  normalizeRouteShape,
  parseRoute,
  routesEqual,
  serializeRoute,
  validateRoute,
} from '../src/experienceRoute.js';
import * as sidebar from '../src/sidebarModel.js';
import {
  DEFAULT_SIDEBAR_LIST_LIMITS,
  DEFAULT_SIDEBAR_PREFERENCES,
  SIDEBAR_COLLAPSIBLE_GROUP_IDS,
  SIDEBAR_EMPTY_MESSAGES,
  SIDEBAR_GROUP_ORDER,
  SIDEBAR_MODE_VIEWS,
  SIDEBAR_MODES,
  SIDEBAR_NEW_VIEW_IDS,
  SIDEBAR_TOOL_ITEMS,
  SIDEBAR_VIEW_IDS,
  SIDEBAR_WORK_ITEMS,
  collectSidebarDestinations,
  createSidebarDrawerState,
  createSidebarFocusToken,
  createSidebarModel,
  findDuplicateDestinations,
  findSidebarFocusTarget,
  normalizeSidebarCount,
  normalizeSidebarCounts,
  normalizeSidebarPreferences,
  parseSidebarPreferences,
  readSidebarPreferences,
  resolveSidebarDrawerFocus,
  resolveSidebarFocusReturn,
  resolveSidebarKey,
  serializeSidebarPreferences,
  setSidebarGroupExpanded,
  setSidebarRailCollapsed,
  sidebarCountBadge,
  sidebarDestinationKey,
  sidebarDrawerReducer,
  sidebarViewport,
  toggleSidebarGroup,
  windowSidebarList,
  writeSidebarPreferences,
} from '../src/sidebarModel.js';

const ROUTE = Object.freeze({
  workspaceId: 'w1', experience: 'chat', projectId: 'p1', view: 'chat',
  conversationId: null, folderId: null,
});
const WORKSPACES = [
  { id: 'w1', name: 'Alpha workspace' },
  { id: 'w2', name: 'Beta workspace' },
];
const PROJECTS = [
  { id: 'p1', workspaceId: 'w1', name: 'Alpha App' },
  { id: 'p2', workspaceId: 'w1', name: 'Alpha API' },
  { id: 'p3', workspaceId: 'w2', name: 'Beta Game' },
];
const CONVERSATIONS = [
  { id: 'c1', projectId: 'p1', title: 'Pinned launch notes', pinned: true, updatedAt: '2026-12-21T10:00:00Z' },
  { id: 'c2', projectId: 'p1', title: 'Newest open chat', updatedAt: '2026-12-21T11:00:00Z' },
  { id: 'c3', projectId: 'p1', title: 'Folder chat', updatedAt: '2026-12-21T09:00:00Z', folderId: 'f1' },
  { id: 'c4', projectId: 'p2', title: 'API project chat', updatedAt: '2026-12-21T12:00:00Z' },
  { id: 'c5', projectId: 'p3', title: 'Beta workspace chat', updatedAt: '2026-12-21T13:00:00Z' },
];
const COUNTS = { goals: 3, queue: 1, backlog: 120, progress: 0, needsAction: 2 };
const ACCOUNT = { signedIn: true, name: 'Shall Owner', email: 'owner@example.test' };

function build(overrides = {}) {
  return createSidebarModel({
    route: ROUTE,
    workspaces: WORKSPACES,
    projects: PROJECTS,
    conversations: CONVERSATIONS,
    counts: COUNTS,
    account: ACCOUNT,
    brand: { name: 'Vanthor Dev', href: '/v3' },
    ...overrides,
  });
}
function group(model, id) {
  const found = model.groups.find((candidate) => candidate.id === id);
  assert.ok(found, `missing group ${id}`);
  return found;
}
function entry(model, id) {
  const found = model.entries.find((candidate) => candidate.id === id);
  assert.ok(found, `missing entry ${id}`);
  return found;
}
function ids(items) { return items.map((item) => item.id); }
function labels(items) { return items.map((item) => item.label); }
function activeEntries(model) { return model.entries.filter((candidate) => candidate.active); }
function allFocusTargets(model) { return [...model.entries, ...model.toggles]; }

const source = readFileSync(new URL('../src/sidebarModel.js', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// 1. Purity and output shape
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: browser-safe pure module with a JSON-safe deeply frozen model', () => {
  assert.doesNotMatch(source, /from\s+['"]node:/, 'no Node builtin imports');
  assert.doesNotMatch(source, /require\s*\(/, 'no CommonJS require');
  assert.doesNotMatch(source, /\b(process|Buffer|__dirname|__filename)\b/, 'no Node globals');
  assert.doesNotMatch(source, /\b(window|document|localStorage|sessionStorage|indexedDB|navigator|fetch)\b/, 'no browser globals');
  const importLine = source.split('\n').find((line) => line.includes("from './experienceRoute.js'"));
  assert.ok(importLine, 'imports only the pure existing route module');
  assert.equal((source.match(/from\s+['"][^'"]+['"]/g) || []).length, 1, 'exactly one import');

  const model = build();
  assert.equal(model.version, sidebar.SIDEBAR_MODEL_VERSION);
  assert.equal(model.version, 1);
  assert.ok(Object.isFrozen(model));
  assert.ok(Object.isFrozen(model.route));
  assert.ok(Object.isFrozen(model.groups));
  assert.ok(Object.isFrozen(model.groups[0]));
  assert.ok(Object.isFrozen(model.groups[0].items[0]));
  assert.ok(Object.isFrozen(group(model, 'context').items[1].options));
  assert.ok(Object.isFrozen(group(model, 'context').items[1].options[0].action));
  assert.ok(Object.isFrozen(entry(model, 'work:goals').badge));
  assert.deepEqual(model.route, normalizeRouteShape(ROUTE));
  assert.ok(routesEqual(model.route, ROUTE));
  assert.equal(typeof model.activeId, 'string');
  assert.equal(model.activeCount, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(model)), model, 'the complete model survives JSON round trip');
  assert.equal(model.viewport, 'desktop');

  assert.throws(() => createSidebarModel(), /route|object/i);
  assert.throws(() => createSidebarModel({ route: { ...ROUTE, workspaceId: null } }), /workspace/i);
});

// ---------------------------------------------------------------------------
// 2. Fixed group order and exact labels
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: groups render in the exact IA order and modes/work/tools are exact', () => {
  assert.deepEqual(SIDEBAR_GROUP_ORDER, ['brand', 'context', 'modes', 'quickActions', 'work', 'pinned', 'projects', 'recents', 'modeViews', 'tools', 'account']);
  const model = build();
  assert.deepEqual(model.groups.map((g) => g.id), [...SIDEBAR_GROUP_ORDER]);
  assert.equal(model.groups[0].id, 'brand');
  assert.equal(model.groups.at(-1).id, 'account');
  assert.deepEqual(model.groups.map((g) => g.role), ['banner', 'region', 'navigation', 'group', 'navigation', 'navigation', 'navigation', 'navigation', 'navigation', 'navigation', 'contentinfo']);

  assert.equal(group(model, 'brand').label, 'Vanthor Dev');
  assert.equal(group(model, 'context').label, 'Workspace');
  assert.equal(group(model, 'context').ariaLabel, 'Current workspace and project');
  assert.equal(group(model, 'modes').label, 'Modes');
  assert.equal(group(model, 'quickActions').label, 'Quick actions');
  assert.equal(group(model, 'work').label, 'Work');
  assert.equal(group(model, 'pinned').label, 'Pinned');
  assert.equal(group(model, 'projects').label, 'Projects');
  assert.equal(group(model, 'recents').label, 'Recent conversations');
  assert.equal(group(model, 'tools').label, 'Tools');
  assert.equal(group(model, 'account').label, 'Account');

  assert.deepEqual(SIDEBAR_MODES.map((mode) => mode.label), ['Chat', 'Code', 'Game Studio', 'Marketplace']);
  assert.equal(SIDEBAR_MODES.length, 4);
  assert.deepEqual(labels(group(model, 'modes').items), ['Chat', 'Code', 'Game Studio', 'Marketplace']);
  assert.deepEqual(ids(group(model, 'modes').items), ['mode:chat', 'mode:code', 'mode:game', 'mode:marketplace']);
  assert.equal(entry(model, 'mode:game').label, 'Game Studio');
  assert.equal(entry(model, 'mode:chat').view, 'chat');

  assert.deepEqual(labels(group(model, 'work').items), ['Goals', 'Queue', 'Backlog', 'Progress', 'Needs action']);
  assert.deepEqual(ids(group(model, 'work').items), ['work:goals', 'work:queue', 'work:backlog', 'work:progress', 'work:needsAction']);
  assert.deepEqual(SIDEBAR_WORK_ITEMS.map((item) => item.view), ['goals', 'queue', 'backlog', 'progress', 'actions']);

  assert.deepEqual(labels(group(model, 'tools').items), ['Agents & Models', 'Plugins', 'Automations', 'Knowledge', 'Artifacts']);
  assert.deepEqual(ids(group(model, 'tools').items), ['tool:agents', 'tool:plugins', 'tool:automations', 'tool:knowledge', 'tool:artifacts']);
  assert.deepEqual(SIDEBAR_TOOL_ITEMS.map((item) => item.view), ['agents', 'plugins', 'automations', 'knowledge', 'artifacts']);
  assert.deepEqual(SIDEBAR_NEW_VIEW_IDS, [
    'goals', 'queue', 'knowledge', 'code-files', 'code-changes', 'code-tests',
    'game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce',
  ]);
  assert.equal(new Set(SIDEBAR_VIEW_IDS).size, SIDEBAR_VIEW_IDS.length);
  for (const view of [...SIDEBAR_MODES.map((mode) => mode.view), ...SIDEBAR_WORK_ITEMS.map((item) => item.view), ...SIDEBAR_TOOL_ITEMS.map((item) => item.view)]) {
    assert.ok(SIDEBAR_VIEW_IDS.includes(view), `view id catalogue contains ${view}`);
  }
  for (const model of [build(), build({ route: { ...ROUTE, experience: 'code', view: 'code' } }), build({ route: { ...ROUTE, experience: 'game', view: 'game' } })]) {
    for (const destination of collectSidebarDestinations(model)) {
      const target = model.entries.find((item) => item.id === destination.id);
      assert.ok(SIDEBAR_VIEW_IDS.includes(target.route.view), `emitted view ${target.route.view} is catalogued`);
    }
  }

  assert.equal(group(model, 'modeViews').hidden, true, 'Chat has no mode-specific views');
  assert.deepEqual(group(model, 'modeViews').items, []);

  const code = build({ route: { ...ROUTE, experience: 'code', view: 'code' } });
  assert.equal(group(code, 'modeViews').hidden, false);
  assert.equal(group(code, 'modeViews').label, 'Code views');
  assert.deepEqual(labels(group(code, 'modeViews').items), ['Files', 'Changes', 'Tests']);
  assert.deepEqual(ids(group(code, 'modeViews').items), ['modeView:code-files', 'modeView:code-changes', 'modeView:code-tests']);
  assert.deepEqual(SIDEBAR_MODE_VIEWS.code.map((item) => item.view), ['code-files', 'code-changes', 'code-tests']);

  const game = build({ route: { ...ROUTE, experience: 'game', view: 'game' } });
  assert.equal(group(game, 'modeViews').label, 'Game Studio views');
  assert.deepEqual(labels(group(game, 'modeViews').items), ['Overview', 'GDD', 'Assets', 'Builds', 'Play', 'Workforce']);
  assert.deepEqual(SIDEBAR_MODE_VIEWS.game.map((item) => item.id), ['game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce']);

  // Every group's items point back at their group and every id is unique.
  for (const section of model.groups) for (const item of section.items) assert.equal(item.groupId, section.id);
  const allIds = allFocusTargets(model).map((item) => item.id);
  assert.equal(new Set(allIds).size, allIds.length, 'entry/toggle ids are unique');
});

// ---------------------------------------------------------------------------
// 3. Workspace/project context and strict data scope
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: workspace/project switchers and every list are strictly scoped', () => {
  const model = build();
  const context = group(model, 'context');
  assert.deepEqual(ids(context.items), ['context:workspace', 'context:project']);
  const workspace = entry(model, 'context:workspace');
  assert.equal(workspace.kind, 'workspaceSelect');
  assert.equal(workspace.value, 'w1');
  assert.equal(workspace.currentLabel, 'Alpha workspace');
  assert.deepEqual(workspace.options.map((option) => option.value), ['w1', 'w2']);
  assert.deepEqual(workspace.options.map((option) => option.current), [true, false]);
  assert.deepEqual(workspace.options.find((option) => option.value === 'w2').action, {
    type: 'switchWorkspace', workspaceId: 'w2', source: 'sidebar-workspace',
  });

  const project = entry(model, 'context:project');
  assert.equal(project.kind, 'projectSelect');
  assert.equal(project.value, 'p1');
  assert.equal(project.currentLabel, 'Alpha App');
  assert.deepEqual(project.options.map((option) => option.value), ['', 'p1', 'p2']);
  assert.deepEqual(project.options.map((option) => option.label), ['All projects', 'Alpha App', 'Alpha API']);
  assert.deepEqual(project.options.map((option) => option.current), [false, true, false]);
  assert.ok(project.options.every((option) => option.projectId !== 'p3'), 'foreign-workspace projects are not offered');
  assert.deepEqual(project.options.find((option) => option.value === 'p2').action, {
    type: 'switchProject', projectId: 'p2', source: 'sidebar-project',
  });
  assert.deepEqual(project.options[0].action, { type: 'switchProject', projectId: null, source: 'sidebar-project' });

  assert.deepEqual(ids(group(model, 'projects').items), ['project:p1', 'project:p2']);
  assert.equal(entry(model, 'project:p1').current, true);
  assert.equal(entry(model, 'project:p2').current, false);
  assert.ok(!model.entries.some((item) => item.projectId === 'p3'), 'no Beta project in Alpha scope');

  assert.deepEqual(ids(group(model, 'pinned').items), ['conversation:c1']);
  assert.deepEqual(ids(group(model, 'recents').items), ['conversation:c2', 'conversation:c3']);
  assert.ok(!model.entries.some((item) => ['conversation:c4', 'conversation:c5'].includes(item.id)), 'other project/workspace conversations excluded');
  assert.equal(entry(model, 'conversation:c3').route.folderId, 'f1', 'conversation folder survives into the target route');
  assert.equal(entry(model, 'conversation:c1').route.conversationId, 'c1');
  assert.equal(entry(model, 'conversation:c1').projectId, 'p1');
  assert.equal(group(model, 'pinned').list.total, 1);
  assert.equal(group(model, 'recents').list.total, 2);
  assert.equal(group(model, 'recents').hasMore, false);

  // Switching workspace changes which project/conversation rows can exist.
  const beta = build({
    route: { workspaceId: 'w2', experience: 'code', projectId: 'p3', view: 'code', conversationId: null, folderId: null },
  });
  assert.equal(entry(beta, 'context:workspace').value, 'w2');
  assert.equal(entry(beta, 'context:workspace').currentLabel, 'Beta workspace');
  assert.deepEqual(entry(beta, 'context:project').options.map((option) => option.label), ['All projects', 'Beta Game']);
  assert.deepEqual(ids(group(beta, 'projects').items), ['project:p3']);
  assert.deepEqual(ids(group(beta, 'pinned').items), []);
  assert.equal(group(beta, 'pinned').hidden, true);
  assert.deepEqual(ids(group(beta, 'recents').items), ['conversation:c5']);

  // "All projects": no conversation list may leak, the empty copy explains why.
  const allProjects = build({ route: { ...ROUTE, projectId: null, conversationId: null } });
  assert.equal(entry(allProjects, 'context:project').value, '');
  assert.equal(entry(allProjects, 'context:project').currentLabel, 'All projects');
  assert.equal(group(allProjects, 'pinned').hidden, true);
  assert.deepEqual(group(allProjects, 'recents').items, []);
  assert.equal(group(allProjects, 'recents').emptyMessage, SIDEBAR_EMPTY_MESSAGES.recentsNoProject);

  // A projectId that belongs to another workspace is never trusted as scope.
  const foreignProject = build({ route: { ...ROUTE, workspaceId: 'w2', projectId: 'p1' } });
  assert.deepEqual(ids(group(foreignProject, 'projects').items), ['project:p3']);
  assert.deepEqual(group(foreignProject, 'pinned').items, []);
  assert.deepEqual(group(foreignProject, 'recents').items, []);
  assert.ok(!foreignProject.entries.some((item) => item.kind === 'conversation'));

  // Explicit conversation.workspaceId that disagrees with the route is dropped.
  const mismatch = build({ conversations: [...CONVERSATIONS, { id: 'c-bad', projectId: 'p1', workspaceId: 'w2', title: 'Should not leak' }] });
  assert.ok(!mismatch.entries.some((item) => item.conversationId === 'c-bad'));

  // Duplicate conversation input rows and missing ids are ignored, never rendered twice.
  const duplicateInput = build({ conversations: [...CONVERSATIONS, CONVERSATIONS[0], { projectId: 'p1', title: 'No id' }] });
  assert.equal(duplicateInput.entries.filter((item) => item.id === 'conversation:c1').length, 1);
  assert.equal(findDuplicateDestinations(duplicateInput).length, 0);
});

// ---------------------------------------------------------------------------
// 4. One active destination, no duplicates
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: active is derived only from the route; exactly one destination lights up', () => {
  const cases = [
    [{ ...ROUTE }, 'mode:chat'],
    [{ ...ROUTE, conversationId: 'c1' }, 'conversation:c1'],
    [{ ...ROUTE, conversationId: 'c2' }, 'conversation:c2'],
    [{ ...ROUTE, view: 'backlog' }, 'work:backlog'],
    [{ ...ROUTE, view: 'actions' }, 'work:needsAction'],
    [{ ...ROUTE, experience: 'code', view: 'code' }, 'mode:code'],
    [{ ...ROUTE, experience: 'code', view: 'code-files' }, 'modeView:code-files'],
    [{ ...ROUTE, experience: 'game', view: 'game-builds' }, 'modeView:game-builds'],
    [{ ...ROUTE, view: 'agents' }, 'tool:agents'],
    [{ ...ROUTE, view: 'knowledge' }, 'tool:knowledge'],
    [{ ...ROUTE, experience: 'code', view: 'backlog' }, 'work:backlog'],
  ];
  for (const [route, expectedId] of cases) {
    const model = build({ route });
    assert.deepEqual(model.activeIds, [expectedId], JSON.stringify(route));
    assert.equal(model.activeId, expectedId);
    assert.equal(model.activeCount, 1);
    const active = activeEntries(model);
    assert.equal(active.length, 1);
    assert.equal(active[0].id, expectedId);
    assert.equal(active[0].active, true);
    assert.equal(active[0].ariaCurrent, 'page');
    for (const item of model.entries) {
      assert.equal(item.ariaCurrent === 'page', item.id === expectedId, `${item.id} aria-current`);
      assert.equal(item.active, item.id === expectedId, `${item.id} active`);
    }
    assert.deepEqual(findDuplicateDestinations(model), []);
    const destinationKeys = collectSidebarDestinations(model).map((destination) => destination.key);
    assert.equal(new Set(destinationKeys).size, destinationKeys.length, 'no two entries point at the same route');
  }

  // Current experience is styling metadata; it never creates a second active entry.
  const backlogChat = build({ route: { ...ROUTE, view: 'backlog' } });
  assert.equal(entry(backlogChat, 'mode:chat').current, true);
  assert.equal(entry(backlogChat, 'mode:chat').active, false);
  assert.equal(entry(backlogChat, 'mode:chat').ariaCurrent, null);
  const filesCode = build({ route: { ...ROUTE, experience: 'code', view: 'code-files' } });
  assert.equal(entry(filesCode, 'mode:code').current, true);
  assert.equal(entry(filesCode, 'mode:code').active, false);
  assert.equal(entry(filesCode, 'mode:code').ariaCurrent, null);

  // Opening a conversation promotes its row, not the Chat mode row.
  const withConversation = build({ route: { ...ROUTE, conversationId: 'c1' } });
  assert.equal(entry(withConversation, 'mode:chat').active, false);
  assert.equal(entry(withConversation, 'conversation:c1').active, true);
  assert.equal(entry(withConversation, 'mode:chat').current, true);

  // A view outside the represented IA has no active entry (not a made-up fallback).
  const settings = build({ route: { ...ROUTE, view: 'settings' } });
  assert.deepEqual(settings.activeIds, []);
  assert.equal(settings.activeId, null);
  assert.equal(settings.activeCount, 0);
  assert.ok(settings.entries.every((item) => item.ariaCurrent === null));

  // Pinned conversations are never repeated under Recent conversations.
  const pinned = build({ route: { ...ROUTE, conversationId: 'c1' } });
  assert.equal(pinned.entries.filter((item) => item.id === 'conversation:c1').length, 1);
  assert.equal(group(pinned, 'pinned').items.some((item) => item.id === 'conversation:c1'), true);
  assert.equal(group(pinned, 'recents').items.some((item) => item.id === 'conversation:c1'), false);
  assert.deepEqual(group(pinned, 'recents').items.map((item) => item.id), ['conversation:c2', 'conversation:c3']);

  // The destination key is canonical and recognizes equivalent route shapes.
  assert.equal(sidebarDestinationKey(ROUTE), sidebarDestinationKey({ ...ROUTE }));
  assert.equal(new Set(constructedKeys(backlogChat)).size, constructedKeys(backlogChat).length);
});

function constructedKeys(model) {
  return collectSidebarDestinations(model).map((destination) => destination.key);
}

// ---------------------------------------------------------------------------
// 5. Quiet counts
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: quiet Work counts hide zero and invalid values', () => {
  const model = build();
  const work = group(model, 'work').items;
  assert.deepEqual(work.map((item) => item.count), [3, 1, 120, 0, 2]);
  assert.deepEqual(work.map((item) => item.badge), [
    { count: 3, text: '3', tone: 'quiet', ariaLabel: 'Goals: 3' },
    { count: 1, text: '1', tone: 'quiet', ariaLabel: 'Queue: 1' },
    { count: 120, text: '99+', tone: 'quiet', ariaLabel: 'Backlog: 120' },
    null,
    { count: 2, text: '2', tone: 'quiet', ariaLabel: 'Needs action: 2' },
  ]);
  assert.ok(work.every((item) => item.badge === null || item.badge.tone === 'quiet'));

  // Only Work rows carry a badge/count; nothing else leaks a count.
  assert.ok(model.entries.filter((item) => item.kind !== 'work').every((item) => item.badge === null));
  assert.ok(model.entries.filter((item) => item.kind !== 'work').every((item) => item.count === undefined));

  const zero = build({ counts: {} });
  assert.deepEqual(zero.counts, { goals: 0, queue: 0, backlog: 0, progress: 0, needsAction: 0 });
  assert.ok(group(zero, 'work').items.every((item) => item.count === 0 && item.badge === null));
  assert.ok(zero.entries.every((item) => item.badge === null), 'no zero pills anywhere');

  assert.equal(normalizeSidebarCount(-4), 0);
  assert.equal(normalizeSidebarCount(2.9), 2);
  assert.equal(normalizeSidebarCount('7'), 7);
  assert.equal(normalizeSidebarCount('nope'), 0);
  assert.equal(normalizeSidebarCount(Infinity), 0);
  assert.equal(normalizeSidebarCount(undefined), 0);
  assert.equal(normalizeSidebarCount(1e20), 999999999);
  assert.equal(sidebarCountBadge(0, 'Goals'), null);
  assert.equal(sidebarCountBadge(-2, 'Goals'), null);
  assert.equal(sidebarCountBadge(100, 'Backlog').text, '99+');
  assert.equal(sidebarCountBadge(100, 'Backlog').ariaLabel, 'Backlog: 100');
  assert.deepEqual(normalizeSidebarCounts({ goals: '4', queue: -1, backlog: null, progress: NaN, needsAction: 1.9, extra: 99 }), {
    goals: 4, queue: 0, backlog: 0, progress: 0, needsAction: 1,
  });
  assert.deepEqual(normalizeSidebarCounts(undefined), { goals: 0, queue: 0, backlog: 0, progress: 0, needsAction: 0 });

  const invalid = build({ counts: { goals: -1, queue: 'abc', backlog: 2.9, progress: Infinity, needsAction: '7' } });
  assert.deepEqual(invalid.counts, { goals: 0, queue: 0, backlog: 2, progress: 0, needsAction: 7 });
  assert.equal(entry(invalid, 'work:backlog').badge.text, '2');
  assert.equal(entry(invalid, 'work:goals').badge, null);
  assert.equal(entry(invalid, 'work:needsAction').badge.text, '7');
});

// ---------------------------------------------------------------------------
// 6. Empty states
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: empty lists, hidden groups, disabled switchers and signed-out account', () => {
  const empty = createSidebarModel({ route: ROUTE, workspaces: [], projects: [], conversations: [], counts: {}, account: null });
  assert.equal(group(empty, 'pinned').hidden, true);
  assert.equal(group(empty, 'pinned').empty, true);
  assert.equal(group(empty, 'pinned').toggle, null);
  assert.deepEqual(group(empty, 'pinned').items, []);
  assert.equal(group(empty, 'projects').hidden, false);
  assert.equal(group(empty, 'projects').empty, true);
  assert.equal(group(empty, 'projects').emptyMessage, SIDEBAR_EMPTY_MESSAGES.projects);
  assert.equal(group(empty, 'recents').empty, true);
  assert.equal(group(empty, 'recents').emptyMessage, SIDEBAR_EMPTY_MESSAGES.recents);
  assert.equal(group(empty, 'modeViews').hidden, true);

  const workspaceSelect = entry(empty, 'context:workspace');
  assert.equal(workspaceSelect.disabled, true);
  assert.equal(workspaceSelect.focusable, false);
  assert.deepEqual(workspaceSelect.options, []);
  const projectSelect = entry(empty, 'context:project');
  assert.equal(projectSelect.disabled, true);
  assert.equal(projectSelect.focusable, false);
  assert.deepEqual(projectSelect.options.map((option) => option.label), ['All projects']);

  assert.ok(!empty.focusOrder.includes('context:workspace'));
  assert.ok(!empty.focusOrder.includes('context:project'));
  assert.ok(!empty.focusOrder.some((id) => id.startsWith('conversation:')));
  assert.ok(!empty.focusOrder.includes('toggle:pinned'));

  const account = entry(empty, 'account');
  assert.equal(account.label, 'Sign in');
  assert.equal(account.description, 'Local workspace');
  assert.equal(account.signedIn, false);
  assert.equal(account.initials, '');
  assert.equal(account.action.type, 'openAccountMenu');

  const signedIn = build();
  assert.equal(entry(signedIn, 'account').label, 'Shall Owner');
  assert.equal(entry(signedIn, 'account').description, 'owner@example.test');
  assert.equal(entry(signedIn, 'account').initials, 'SO');
  assert.equal(entry(signedIn, 'account').signedIn, true);
  assert.equal(group(signedIn, 'account').items.length, 1);

  // A project with no conversations: not "choose a project", honest empty copy.
  const noConversations = build({ conversations: [] });
  assert.equal(group(noConversations, 'recents').empty, true);
  assert.equal(group(noConversations, 'recents').emptyMessage, SIDEBAR_EMPTY_MESSAGES.recents);
  assert.equal(group(noConversations, 'pinned').hidden, true);

  // Every conversation pinned -> recents explain that rather than repeating them.
  const allPinned = build({ conversations: [{ id: 'only', projectId: 'p1', title: 'Only chat', pinned: true }] });
  assert.deepEqual(ids(group(allPinned, 'pinned').items), ['conversation:only']);
  assert.deepEqual(group(allPinned, 'recents').items, []);
  assert.equal(group(allPinned, 'recents').empty, true);
  assert.equal(group(allPinned, 'recents').emptyMessage, SIDEBAR_EMPTY_MESSAGES.recentsAllPinned);
  assert.equal(allPinned.entries.filter((item) => item.id === 'conversation:only').length, 1);
  assert.deepEqual(findDuplicateDestinations(allPinned), []);
});

// ---------------------------------------------------------------------------
// 7. Preferences: collapsed rail, per-group expanded persistence
// ---------------------------------------------------------------------------

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
  };
}

test('V6.5 sidebar model: preferences normalize, round-trip and survive bad storage', () => {
  assert.deepEqual(normalizeSidebarPreferences(null), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(DEFAULT_SIDEBAR_PREFERENCES, {
    version: 1,
    railCollapsed: false,
    groups: { work: true, pinned: true, projects: true, recents: true, modeViews: true, tools: true },
  });
  assert.deepEqual(SIDEBAR_COLLAPSIBLE_GROUP_IDS, ['work', 'pinned', 'projects', 'recents', 'modeViews', 'tools']);

  for (const raw of ['', 'not json', 'null', '[]', '"text"', '{}', '{"version":99,"railCollapsed":true}']) {
    assert.deepEqual(parseSidebarPreferences(raw), DEFAULT_SIDEBAR_PREFERENCES, `bad raw: ${raw}`);
  }
  const parsed = parseSidebarPreferences(JSON.stringify({
    version: 1, railCollapsed: true, junk: 'ignored', groups: { work: false, pinned: 'yes', tools: false, unknown: false },
  }));
  assert.deepEqual(parsed, {
    version: 1, railCollapsed: true,
    groups: { work: false, pinned: true, projects: true, recents: true, modeViews: true, tools: false },
  });

  const prefs = setSidebarRailCollapsed(toggleSidebarGroup(DEFAULT_SIDEBAR_PREFERENCES, 'work'), true);
  assert.equal(prefs.railCollapsed, true);
  assert.equal(prefs.groups.work, false);
  assert.equal(DEFAULT_SIDEBAR_PREFERENCES.groups.work, true, 'normalization never mutates the default');
  assert.deepEqual(parseSidebarPreferences(serializeSidebarPreferences(prefs)), prefs);
  assert.equal(serializeSidebarPreferences(prefs), JSON.stringify(normalizeSidebarPreferences(prefs)));

  assert.deepEqual(toggleSidebarGroup(prefs, 'not-a-group'), prefs);
  assert.equal(toggleSidebarGroup(prefs, 'work').groups.work, true);
  assert.equal(toggleSidebarGroup(prefs, 'work').groups.pinned, true, 'other groups keep their value');
  assert.deepEqual(setSidebarGroupExpanded(prefs, 'work', false), prefs, 'same value returns the same state');
  assert.equal(setSidebarGroupExpanded(prefs, 'work', true).groups.work, true);
  assert.deepEqual(setSidebarGroupExpanded(prefs, 'bogus', false), prefs);
  assert.deepEqual(setSidebarRailCollapsed(prefs, true), prefs, 'same rail value returns the same state');
  assert.equal(setSidebarRailCollapsed(prefs, false).railCollapsed, false);

  const storage = memoryStorage();
  assert.equal(writeSidebarPreferences(storage, prefs), true);
  assert.equal(storage.data.has(sidebar.SIDEBAR_PREFERENCES_KEY), true);
  assert.deepEqual(readSidebarPreferences(storage), prefs);
  assert.ok(source.includes("shall.v3.sidebar.preferences"));
  assert.deepEqual(readSidebarPreferences(memoryStorage()), DEFAULT_SIDEBAR_PREFERENCES);
  assert.deepEqual(readSidebarPreferences({ getItem() { throw new Error('denied'); } }), DEFAULT_SIDEBAR_PREFERENCES);
  assert.equal(writeSidebarPreferences({ setItem() { throw new Error('quota'); } }, prefs), false);
  assert.equal(writeSidebarPreferences(null, prefs), false);
  assert.deepEqual(readSidebarPreferences(null), DEFAULT_SIDEBAR_PREFERENCES);
});

test('V6.5 sidebar model: collapsing groups and the rail changes focus/labels without losing the route', () => {
  const collapsed = build({ preferences: { version: 1, railCollapsed: false, groups: { work: false } }, route: { ...ROUTE, view: 'backlog' } });
  const work = group(collapsed, 'work');
  assert.equal(work.collapsed, true);
  assert.equal(work.expanded, false);
  assert.equal(work.toggle.expanded, false);
  assert.equal(work.toggle.ariaExpanded, 'false');
  assert.equal(work.toggle.accessibleLabel, 'Expand Work');
  assert.deepEqual(work.toggle.action, { type: 'toggleSidebarGroup', groupId: 'work', source: 'sidebar' });
  assert.equal(work.items.length, 5, 'entries stay in the model while collapsed');
  assert.ok(work.items.every((item) => item.focusable === false && item.tabIndex === -1));
  assert.ok(work.items.every((item) => item.showLabel === true));
  assert.equal(entry(collapsed, 'work:backlog').active, true, 'the route still owns the active entry');
  assert.equal(entry(collapsed, 'work:backlog').ariaCurrent, 'page');
  assert.ok(!collapsed.focusOrder.some((id) => id.startsWith('work:')));
  assert.ok(collapsed.focusOrder.includes('toggle:work'));
  assert.equal(collapsed.rovingId, 'brand', 'an unfocusable active entry falls back to the first focus stop');
  assert.notEqual(collapsed.rovingId, 'work:backlog');

  const expanded = build({ route: { ...ROUTE, view: 'backlog' } });
  assert.equal(group(expanded, 'work').collapsed, false);
  assert.equal(group(expanded, 'work').toggle.ariaExpanded, 'true');
  assert.equal(entry(expanded, 'work:backlog').focusable, true);
  assert.equal(expanded.rovingId, 'work:backlog');
  assert.equal(entry(expanded, 'work:backlog').tabIndex, 0);

  const focused = build({ focusId: 'work:queue' });
  assert.equal(focused.rovingId, 'work:queue');
  assert.equal(entry(focused, 'work:queue').tabIndex, 0);
  assert.equal(entry(focused, 'mode:chat').tabIndex, -1, 'only one roving tab stop exists');
  const ignoredFocus = build({ focusId: 'work:queue', preferences: { groups: { work: false } } });
  assert.equal(ignoredFocus.rovingId, 'mode:chat', 'focus on a collapsed entry is ignored');
  assert.equal(entry(ignoredFocus, 'work:queue').tabIndex, -1);

  // Desktop rail: label visibility changes, data/accessibility labels do not.
  const rail = build({ preferences: { version: 1, railCollapsed: true } });
  assert.equal(rail.rail.collapsed, true);
  assert.equal(rail.rail.applied, true);
  assert.equal(rail.rail.showLabels, false);
  assert.equal(rail.rail.label, 'Expand sidebar');
  assert.equal(rail.rail.ariaExpanded, 'false');
  assert.ok(rail.entries.every((item) => item.showLabel === false));
  assert.ok(rail.toggles.every((item) => item.showLabel === false));
  assert.equal(entry(rail, 'mode:chat').label, 'Chat', 'labels remain available for aria/tooltip text');
  assert.equal(entry(rail, 'mode:chat').accessibleLabel, 'Chat experience');
  assert.equal(rail.rail.preference, true);
  const expandedRail = build();
  assert.equal(expandedRail.rail.showLabels, true);
  assert.equal(expandedRail.rail.label, 'Collapse sidebar');
  assert.equal(expandedRail.rail.ariaExpanded, 'true');

  // Tab stop count never exceeds one.
  for (const model of [collapsed, expanded, focused, ignoredFocus, rail]) {
    const tabStops = allFocusTargets(model).filter((target) => target.tabIndex === 0);
    assert.equal(tabStops.length, 1, 'exactly one roving tab stop');
    assert.equal(tabStops[0].id, model.rovingId);
  }
});

// ---------------------------------------------------------------------------
// 8. Keyboard navigation
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: focus order follows the visual IA and keyboard resolution is deterministic', () => {
  const model = build();
  const order = model.focusOrder;
  assert.equal(order[0], 'brand');
  assert.equal(order.at(-1), 'account');
  assert.deepEqual(order.slice(order.indexOf('mode:chat'), order.indexOf('mode:chat') + 4), ['mode:chat', 'mode:code', 'mode:game', 'mode:marketplace']);
  assert.equal(order.indexOf('quick:new'), order.indexOf('mode:marketplace') + 1);
  assert.equal(order[order.indexOf('toggle:work') + 1], 'work:goals');
  assert.equal(order[order.indexOf('toggle:pinned') + 1], 'conversation:c1');
  assert.equal(order[order.indexOf('toggle:projects') + 1], 'project:p1');
  assert.equal(order[order.indexOf('toggle:recents') + 1], 'conversation:c2');
  assert.equal(order.includes('toggle:modeViews'), false, 'hidden Chat mode views are not focusable');
  assert.equal(order[order.indexOf('toggle:tools') + 1], 'tool:agents');
  // Every focus-order id resolves to a real target and is marked focusable.
  for (const id of order) {
    const target = findSidebarFocusTarget(model, id);
    assert.ok(target, `focus target ${id}`);
    assert.equal(target.tabIndex, id === model.rovingId ? 0 : -1);
  }
  assert.equal(findSidebarFocusTarget(model, 'missing'), null);

  const down = resolveSidebarKey(model, 'mode:chat', 'ArrowDown');
  assert.equal(down.handled, true);
  assert.equal(down.focusId, 'mode:code');
  const up = resolveSidebarKey(model, 'mode:chat', 'ArrowUp');
  assert.equal(up.focusId, order[order.indexOf('mode:chat') - 1]);
  assert.equal(resolveSidebarKey(model, order.at(-1), 'ArrowDown').focusId, order[0], 'ArrowDown wraps');
  assert.equal(resolveSidebarKey(model, order[0], 'ArrowUp').focusId, order.at(-1), 'ArrowUp wraps');
  assert.equal(resolveSidebarKey(model, 'mode:chat', 'End').focusId, order.at(-1));
  assert.equal(resolveSidebarKey(model, 'mode:chat', 'Home').focusId, order[0]);
  assert.equal(resolveSidebarKey(model, 'not-in-order', 'ArrowDown').focusId, order[0]);
  assert.equal(resolveSidebarKey(model, 'not-in-order', 'ArrowUp').focusId, order.at(-1));
  assert.equal(resolveSidebarKey(model, 'mode:code', 'Down').focusId, 'mode:game', 'arrow aliases normalize');

  const enter = resolveSidebarKey(model, 'work:goals', 'Enter');
  assert.deepEqual(enter, { handled: true, focusId: 'work:goals', activate: true, toggleGroup: null, dismiss: false });
  assert.equal(resolveSidebarKey(model, 'quick:new', ' ').activate, true);
  assert.equal(resolveSidebarKey(model, 'mode:chat', 'Tab').handled, false, 'Tab stays with the browser');
  assert.equal(resolveSidebarKey(model, 'mode:chat', 'x').handled, false);

  const onToggle = resolveSidebarKey(model, 'toggle:work', 'Enter');
  assert.deepEqual(onToggle, { handled: true, focusId: 'toggle:work', activate: false, toggleGroup: 'work', dismiss: false });
  assert.equal(resolveSidebarKey(model, 'toggle:work', ' ').toggleGroup, 'work');
  assert.equal(resolveSidebarKey(model, 'toggle:work', 'ArrowRight').focusId, 'work:goals', 'expanded group: right enters first child');
  assert.equal(resolveSidebarKey(model, 'toggle:work', 'ArrowLeft').toggleGroup, 'work', 'expanded group: left collapses');
  assert.equal(resolveSidebarKey(model, 'work:goals', 'ArrowLeft').focusId, 'toggle:work', 'child: left returns to heading');
  const collapsed = build({ preferences: { groups: { work: false } } });
  const rightCollapsed = resolveSidebarKey(collapsed, 'toggle:work', 'ArrowRight');
  assert.equal(rightCollapsed.handled, true);
  assert.equal(rightCollapsed.toggleGroup, 'work');
  assert.equal(rightCollapsed.focusId, 'toggle:work');
  assert.equal(resolveSidebarKey(collapsed, 'toggle:work', 'ArrowLeft').handled, true);

  // RTL swaps the horizontal expand/collapse keys only.
  const rtlExpand = resolveSidebarKey(model, 'toggle:work', 'ArrowLeft', { rtl: true });
  assert.equal(rtlExpand.focusId, 'work:goals');
  const rtlCollapse = resolveSidebarKey(model, 'toggle:work', 'ArrowRight', { rtl: true });
  assert.equal(rtlCollapse.toggleGroup, 'work');

  const escape = resolveSidebarKey(model, 'work:goals', 'Escape');
  assert.deepEqual(escape, { handled: true, focusId: null, activate: false, toggleGroup: null, dismiss: true });

  // Collapsed work rows disappear from nav steps: previous stop jumps to the next group heading.
  const collapsedOrder = collapsed.focusOrder;
  const workToggleIndex = collapsedOrder.indexOf('toggle:work');
  assert.equal(collapsedOrder.includes('work:goals'), false);
  assert.equal(resolveSidebarKey(collapsed, 'toggle:work', 'ArrowDown').focusId, collapsedOrder[workToggleIndex + 1]);
  assert.equal(collapsedOrder[workToggleIndex + 1], 'toggle:pinned');

  // Code route exposes current-mode views after recents and before tools.
  const code = build({ route: { ...ROUTE, experience: 'code', view: 'code' } });
  const codeOrder = code.focusOrder;
  assert.ok(codeOrder.indexOf('toggle:modeViews') > codeOrder.indexOf('toggle:recents'));
  assert.ok(codeOrder.indexOf('modeView:code-files') > codeOrder.indexOf('toggle:modeViews'));
  assert.ok(codeOrder.indexOf('modeView:code-tests') < codeOrder.indexOf('toggle:tools'));
  assert.equal(resolveSidebarKey(code, 'modeView:code-files', 'Enter').activate, true);
});

// ---------------------------------------------------------------------------
// 9. Focus restore and the mobile drawer state machine
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: focus-return token prefers trigger on dismiss, heading after navigation, entry on restore', () => {
  const token = createSidebarFocusToken({ entryId: 'conversation:c2', triggerId: 'v3-menu', fallbackId: 'v3-view-title', scrollTop: 140 });
  const all = ['v3-menu', 'v3-view-title', 'conversation:c2'];

  assert.deepEqual(resolveSidebarFocusReturn(token, { reason: 'dismiss', availableIds: all }), {
    focusId: 'v3-menu', restoreScroll: true, scrollTop: 140,
  });
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'navigate', availableIds: all }).focusId, 'v3-view-title');
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'restore', availableIds: all }).focusId, 'conversation:c2');
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'dismiss', availableIds: ['v3-view-title', 'conversation:c2'] }).focusId, 'conversation:c2');
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'dismiss', availableIds: ['v3-view-title'] }).focusId, 'v3-view-title');
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'dismiss', availableIds: [] }).focusId, null);
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'navigate', availableIds: ['v3-menu'] }).focusId, 'v3-menu');
  assert.equal(resolveSidebarFocusReturn(token, { reason: 'restore', availableIds: ['v3-menu'] }).focusId, 'v3-menu');

  const bare = resolveSidebarFocusReturn(createSidebarFocusToken({ scrollTop: -5 }), { reason: 'dismiss', availableIds: all });
  assert.deepEqual(bare, { focusId: 'v3-menu', restoreScroll: false, scrollTop: 0 });
  assert.deepEqual(createSidebarFocusToken(), { entryId: null, triggerId: 'v3-menu', fallbackId: 'v3-view-title', scrollTop: 0 });
  assert.deepEqual(resolveSidebarFocusReturn(createSidebarFocusToken({ scrollTop: '80' }), { availableIds: all }).scrollTop, 80);
  assert.equal(resolveSidebarFocusReturn(null, { availableIds: all }).focusId, 'v3-menu', 'a missing token still falls back to the trigger');
});

test('V6.5 sidebar model: mobile drawer transitions close on navigate/escape/scrim and restore the right focus', () => {
  assert.equal(sidebarViewport(390), 'mobile');
  assert.equal(sidebarViewport(980), 'mobile');
  assert.equal(sidebarViewport(981), 'desktop');
  assert.equal(sidebarViewport(1280), 'desktop');
  assert.equal(sidebarViewport(Number.NaN), 'desktop');

  const base = createSidebarDrawerState({ width: 390 });
  assert.deepEqual(base, { viewport: 'mobile', open: false, token: null, focusRequest: null, revision: 0 });
  assert.equal(sidebarDrawerReducer(createSidebarDrawerState({ width: 1280 }), { type: 'open' }).open, false, 'desktop has no drawer');

  const opened = sidebarDrawerReducer(base, { type: 'open', entryId: 'conversation:c2', scrollTop: 64 });
  assert.equal(opened.open, true);
  assert.equal(opened.viewport, 'mobile');
  assert.equal(opened.revision, 1);
  assert.deepEqual(opened.token, { entryId: 'conversation:c2', triggerId: 'v3-menu', fallbackId: 'v3-view-title', scrollTop: 64 });
  assert.equal(sidebarDrawerReducer(opened, { type: 'open' }), opened, 'opening an open drawer is a no-op');

  const dismissed = sidebarDrawerReducer(opened, { type: 'escape' });
  assert.equal(dismissed.open, false);
  assert.equal(dismissed.focusRequest.reason, 'dismiss');
  assert.equal(dismissed.focusRequest.revision, dismissed.revision);
  const dismissFocus = resolveSidebarDrawerFocus(dismissed, ['v3-menu', 'v3-view-title', 'conversation:c2']);
  assert.deepEqual(dismissFocus, { focusId: 'v3-menu', restoreScroll: true, scrollTop: 64, revision: dismissed.revision });
  assert.equal(resolveSidebarDrawerFocus(opened, ['v3-menu']), null, 'no focus request while open');

  const consumed = sidebarDrawerReducer(dismissed, { type: 'focusConsumed', revision: dismissed.focusRequest.revision });
  assert.equal(consumed.focusRequest, null);
  assert.equal(resolveSidebarDrawerFocus(consumed, ['v3-menu']), null);
  assert.equal(sidebarDrawerReducer(dismissed, { type: 'focusConsumed', revision: 0 }), dismissed, 'stale consume is ignored');

  const reopened = sidebarDrawerReducer(consumed, { type: 'open', entryId: 'conversation:c2' });
  const navigated = sidebarDrawerReducer(reopened, { type: 'navigate' });
  assert.equal(navigated.open, false);
  assert.equal(navigated.focusRequest.reason, 'navigate');
  assert.equal(resolveSidebarDrawerFocus(navigated, ['v3-menu', 'v3-view-title', 'conversation:c2']).focusId, 'v3-view-title');

  const scrim = sidebarDrawerReducer(reopened, { type: 'scrim' });
  assert.equal(scrim.open, false);
  assert.equal(scrim.focusRequest.reason, 'dismiss');
  assert.equal(sidebarDrawerReducer(base, { type: 'escape' }), base, 'closing a closed drawer is a no-op');

  const toggled = sidebarDrawerReducer(base, { type: 'toggle' });
  assert.equal(toggled.open, true);
  assert.equal(sidebarDrawerReducer(toggled, { type: 'toggle' }).open, false);

  const resized = sidebarDrawerReducer(toggled, { type: 'setViewport', width: 1280 });
  assert.equal(resized.viewport, 'desktop');
  assert.equal(resized.open, false);
  assert.equal(resized.focusRequest.reason, 'dismiss');
  assert.equal(resolveSidebarDrawerFocus(resized, ['v3-view-title']).focusId, 'v3-view-title', 'hidden trigger falls through to the main heading');
  assert.equal(sidebarDrawerReducer(resized, { type: 'open' }).open, false);
  assert.equal(sidebarDrawerReducer(resized, { type: 'setViewport', width: 390 }).viewport, 'mobile');
  assert.equal(sidebarDrawerReducer(toggled, { type: 'setViewport', width: 900 }), toggled, 'same viewport is a no-op');
  assert.equal(sidebarDrawerReducer(toggled, { type: 'unknown' }), toggled);
  assert.equal(sidebarDrawerReducer(undefined, { type: 'open' }).open, false);
});

test('V6.5 sidebar model: mobile drawer view fields ignore desktop rail collapse and stay in the same focus order', () => {
  const railPrefs = { version: 1, railCollapsed: true };
  const mobileClosed = build({ width: 390, preferences: railPrefs });
  assert.equal(mobileClosed.viewport, 'mobile');
  assert.equal(mobileClosed.drawer.mobile, true);
  assert.equal(mobileClosed.drawer.open, false);
  assert.equal(mobileClosed.drawer.hidden, true);
  assert.equal(mobileClosed.drawer.modal, false);
  assert.equal(mobileClosed.drawer.scrimHidden, true);
  assert.equal(mobileClosed.drawer.trapFocus, false);
  assert.equal(mobileClosed.drawer.mainInert, false);
  assert.equal(mobileClosed.drawer.trigger.ariaExpanded, 'false');
  assert.equal(mobileClosed.drawer.trigger.ariaLabel, 'Open navigation');
  assert.equal(mobileClosed.rail.collapsed, false, 'the desktop rail collapse preference does not apply on mobile');
  assert.equal(mobileClosed.rail.applied, false);
  assert.equal(mobileClosed.rail.showLabels, true);
  assert.ok(mobileClosed.entries.every((item) => item.showLabel === true), 'mobile drawer always shows full labels');

  const openState = sidebarDrawerReducer(createSidebarDrawerState({ width: 390 }), { type: 'open', entryId: 'conversation:c2' });
  const mobileOpen = build({ drawer: openState, preferences: railPrefs });
  assert.equal(mobileOpen.viewport, 'mobile');
  assert.equal(mobileOpen.drawer.open, true);
  assert.equal(mobileOpen.drawer.hidden, false);
  assert.equal(mobileOpen.drawer.modal, true);
  assert.equal(mobileOpen.drawer.scrimHidden, false);
  assert.equal(mobileOpen.drawer.trapFocus, true);
  assert.equal(mobileOpen.drawer.mainInert, true);
  assert.equal(mobileOpen.drawer.bodyScrollLocked, true);
  assert.equal(mobileOpen.drawer.closeOnEscape, true);
  assert.equal(mobileOpen.drawer.closeOnScrim, true);
  assert.equal(mobileOpen.drawer.closeOnNavigate, true);
  assert.equal(mobileOpen.drawer.trigger.ariaExpanded, 'true');
  assert.equal(mobileOpen.drawer.trigger.ariaLabel, 'Close navigation');
  assert.equal(mobileOpen.drawer.trigger.id, 'v3-menu');
  assert.deepEqual(mobileOpen.focusOrder, mobileClosed.focusOrder, 'drawer open/closed never reorders focus targets');

  const desktopOpenFlag = build({ width: 1280, drawerOpen: true, preferences: railPrefs });
  assert.equal(desktopOpenFlag.viewport, 'desktop');
  assert.equal(desktopOpenFlag.drawer.open, false);
  assert.equal(desktopOpenFlag.drawer.hidden, true);
  assert.equal(desktopOpenFlag.drawer.modal, false);
  assert.equal(desktopOpenFlag.rail.collapsed, true);
  assert.equal(desktopOpenFlag.rail.showLabels, false);

  // Drawer Escape intent from the keyboard helper matches the reducer's escape action.
  const keyIntent = resolveSidebarKey(mobileOpen, 'mode:chat', 'Escape');
  assert.equal(keyIntent.dismiss, true);
  assert.equal(sidebarDrawerReducer(openState, { type: 'escape' }).open, false);
});

// ---------------------------------------------------------------------------
// 10. Scroll / long list windows
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: windowSidebarList pages long lists and keeps the ensured row visible', () => {
  const items = Array.from({ length: 100 }, (_, index) => index);
  const first = windowSidebarList(items, { offset: 0, limit: 20 });
  assert.deepEqual(first.items, items.slice(0, 20));
  assert.equal(first.total, 100);
  assert.equal(first.start, 0);
  assert.equal(first.end, 20);
  assert.equal(first.offset, 0);
  assert.equal(first.limit, 20);
  assert.equal(first.hasMore, true);
  assert.equal(first.hasPrevious, false);
  assert.equal(first.nextOffset, 20);
  assert.equal(first.previousOffset, null);

  const second = windowSidebarList(items, { offset: 20, limit: 20 });
  assert.deepEqual(second.items, items.slice(20, 40));
  assert.equal(second.hasPrevious, true);
  assert.equal(second.previousOffset, 0);
  assert.equal(second.nextOffset, 40);

  const tail = windowSidebarList(items, { offset: 95, limit: 20 });
  assert.equal(tail.start, 95);
  assert.equal(tail.end, 100);
  assert.deepEqual(tail.items, items.slice(95, 100));
  assert.equal(tail.hasMore, false);
  assert.equal(tail.nextOffset, null);
  assert.equal(tail.previousOffset, 75);
  assert.deepEqual(windowSidebarList(items, { offset: -50, limit: 20 }).items, items.slice(0, 20));

  const ensured = windowSidebarList(items, { offset: 0, limit: 20, ensureIndex: 75 });
  assert.equal(ensured.start, 75);
  assert.equal(ensured.end, 95);
  assert.ok(ensured.items.includes(75));
  assert.equal(ensured.hasPrevious, true);
  assert.equal(ensured.hasMore, true);
  const ensuredTail = windowSidebarList(items, { offset: 0, limit: 20, ensureIndex: 99 });
  assert.equal(ensuredTail.start, 80);
  assert.equal(ensuredTail.end, 100);
  assert.equal(ensuredTail.hasMore, false);
  assert.equal(windowSidebarList(items, { offset: 0, limit: 20, ensureIndex: 5 }).start, 0, 'ensured row already visible: no shift');

  const empty = windowSidebarList([], { offset: 40, limit: 10 });
  assert.deepEqual(empty, { items: [], total: 0, start: 0, end: 0, offset: 0, limit: 10, hasMore: false, hasPrevious: false, nextOffset: null, previousOffset: null });
  assert.equal(windowSidebarList(items, { limit: Number.NaN, offset: Number.NaN }).limit, 25, 'invalid numbers use safe defaults');
  assert.equal(windowSidebarList(items, { limit: 0 }).limit, 1);
  assert.deepEqual(items.slice(0, 3), [0, 1, 2], 'input list is not mutated');
  assert.deepEqual(DEFAULT_SIDEBAR_LIST_LIMITS, { pinned: 20, projects: 30, recents: 20 });
});

test('V6.5 sidebar model: long recent/project/pinned lists bound rendering yet keep the active row reachable', () => {
  const longConversations = Array.from({ length: 45 }, (_, index) => ({
    id: `r${String(index).padStart(2, '0')}`,
    projectId: 'p1',
    title: `Recent ${index}`,
    updatedAt: new Date(Date.UTC(2026, 11, 21, 12, 0, 0) - index * 60000).toISOString(),
  }));
  const page1 = build({ conversations: longConversations, limits: { recents: 10, projects: 2 }, counts: {} });
  const recents = group(page1, 'recents');
  assert.equal(recents.items.length, 10);
  assert.equal(recents.total, 45);
  assert.equal(recents.list.total, 45);
  assert.equal(recents.list.start, 0);
  assert.equal(recents.list.end, 10);
  assert.equal(recents.list.hasMore, true);
  assert.equal(recents.list.hasPrevious, false);
  assert.equal(recents.list.nextOffset, 10);
  assert.equal(recents.hasMore, true);
  assert.deepEqual(labels(recents.items), longConversations.slice(0, 10).map((conversation) => conversation.title), 'newest conversations first');
  assert.equal(group(page1, 'projects').items.length, 2, 'projects list windows too');
  assert.equal(group(page1, 'projects').total, 2);
  assert.equal(group(page1, 'projects').list.hasMore, false);

  const page2 = build({ conversations: longConversations, limits: { recents: 10 }, offsets: { recents: 10 } });
  assert.deepEqual(labels(group(page2, 'recents').items), longConversations.slice(10, 20).map((conversation) => conversation.title));
  assert.equal(group(page2, 'recents').list.hasPrevious, true);
  assert.equal(group(page2, 'recents').list.previousOffset, 0);
  assert.equal(group(page2, 'recents').list.nextOffset, 20);

  // The active conversation is at sorted position 30: force it into the window.
  const activeId = longConversations[30].id;
  const activeRoute = { ...ROUTE, conversationId: activeId };
  const activeWindow = build({ route: activeRoute, conversations: longConversations, limits: { recents: 10 } });
  const activeRecents = group(activeWindow, 'recents');
  assert.ok(activeRecents.items.some((item) => item.id === `conversation:${activeId}`), 'active row is inside the rendered window');
  assert.equal(activeWindow.activeIds.length, 1);
  assert.equal(activeWindow.activeId, `conversation:${activeId}`);
  assert.equal(entry(activeWindow, `conversation:${activeId}`).tabIndex, 0);
  assert.ok(activeRecents.list.start <= 30 && 30 < activeRecents.list.end);
  assert.equal(activeRecents.list.hasPrevious, true);
  assert.equal(activeRecents.items.length, 10);
  assert.equal(activeWindow.activeCount, 1);

  // Pinned windows are bounded separately and still include the active pinned row.
  const pinnedConversations = Array.from({ length: 30 }, (_, index) => ({
    id: `p${String(index).padStart(2, '0')}`,
    projectId: 'p1',
    title: `Pinned ${index}`,
    pinned: true,
    updatedAt: new Date(Date.UTC(2026, 11, 21, 12, 0, 0) - index * 60000).toISOString(),
  }));
  const pinnedRoute = { ...ROUTE, conversationId: pinnedConversations[27].id };
  const pinnedModel = build({ route: pinnedRoute, conversations: pinnedConversations, limits: { pinned: 5 } });
  assert.equal(group(pinnedModel, 'pinned').items.length, 5);
  assert.equal(group(pinnedModel, 'pinned').total, 30);
  assert.ok(group(pinnedModel, 'pinned').items.some((item) => item.id === `conversation:${pinnedConversations[27].id}`));
  assert.equal(group(pinnedModel, 'pinned').list.hasPrevious, true);
  assert.equal(pinnedModel.activeId, `conversation:${pinnedConversations[27].id}`);
  assert.equal(group(pinnedModel, 'recents').emptyMessage, SIDEBAR_EMPTY_MESSAGES.recentsAllPinned);
  assert.equal(pinnedModel.entries.filter((item) => item.id === `conversation:${pinnedConversations[27].id}`).length, 1);
  assert.deepEqual(findDuplicateDestinations(pinnedModel), []);

  // Projects window includes the current project and reports pagination metadata.
  const longProjects = Array.from({ length: 40 }, (_, index) => ({ id: `pr${index}`, workspaceId: 'w1', name: `Project ${index}` }));
  const currentRoute = { ...ROUTE, projectId: 'pr25', conversationId: null };
  const projectModel = build({ route: currentRoute, projects: longProjects, conversations: [], limits: { projects: 5 } });
  const projectGroup = group(projectModel, 'projects');
  assert.equal(projectGroup.items.length, 5);
  assert.equal(projectGroup.total, 40);
  assert.ok(projectGroup.items.some((item) => item.id === 'project:pr25'));
  assert.equal(entry(projectModel, 'project:pr25').current, true);
  assert.ok(projectGroup.list.start <= 25 && 25 < projectGroup.list.end);
  assert.equal(projectGroup.list.hasPrevious, true);
  assert.equal(projectGroup.hasMore, true);
  assert.equal(entry(projectModel, 'context:project').value, 'pr25');
});

// ---------------------------------------------------------------------------
// 11. Integration with the existing single route reducer
// ---------------------------------------------------------------------------

test('V6.5 sidebar model: every destination is a valid experienceRoute route and actions drive the existing reducer', () => {
  const views = [
    'chat', 'code', 'game', 'backlog', 'progress', 'actions', 'goals', 'queue',
    'agents', 'plugins', 'automations', 'knowledge', 'artifacts', 'settings',
    'code-files', 'code-changes', 'code-tests', 'game-overview', 'game-gdd', 'game-assets',
    'game-builds', 'game-play', 'game-workforce',
  ];
  const context = createAuthorizationContext({
    workspaces: WORKSPACES.map((workspace) => workspace.id),
    projects: PROJECTS,
    conversations: CONVERSATIONS.map((conversation) => ({
      id: conversation.id, projectId: conversation.projectId, folder: conversation.folderId ?? null,
    })),
    views,
  });
  const snapshot = JSON.stringify({ ROUTE, WORKSPACES, PROJECTS, CONVERSATIONS, COUNTS, ACCOUNT });
  let nav = createNavigationState(ROUTE, { context });
  let model = build({ route: nav.route });
  assert.deepEqual(JSON.stringify({ ROUTE, WORKSPACES, PROJECTS, CONVERSATIONS, COUNTS, ACCOUNT }), snapshot, 'createSidebarModel never mutates its inputs');
  assert.deepEqual(model.activeIds, ['mode:chat']);
  assert.equal(routesEqual(nav.route, ROUTE), true);
  assert.deepEqual(parseRoute(serializeRoute(nav.route, { pathname: '/v3' })), nav.route, 'existing route serialization round-trips');

  // Every target route the model exposes is valid in the explicit auth context.
  for (const item of model.entries) {
    if (!item.route) continue;
    assert.deepEqual(validateRoute(item.route, context), item.route, `valid target for ${item.id}`);
  }
  for (const item of collectSidebarDestinations(model)) {
    const target = model.entries.find((entryItem) => entryItem.id === item.id);
    assert.deepEqual(validateRoute(target.route, context), target.route);
  }

  // Work action navigates the single reducer; the recomputed model promotes one row.
  nav = navigationReducer(nav, entry(model, 'work:backlog').action, context);
  assert.equal(nav.lastError, null);
  assert.equal(nav.route.view, 'backlog');
  assert.equal(nav.route.experience, 'chat');
  model = build({ route: nav.route });
  assert.deepEqual(model.activeIds, ['work:backlog']);

  // Mode switch uses the existing switchExperience action and its retained view.
  nav = navigationReducer(nav, entry(model, 'mode:code').action, context);
  assert.equal(nav.lastError, null);
  assert.equal(nav.route.experience, 'code');
  assert.equal(nav.route.view, 'code');
  model = build({ route: nav.route });
  assert.deepEqual(model.activeIds, ['mode:code']);

  // Current-mode view stays in the same experience and becomes the one active entry.
  nav = navigationReducer(nav, entry(model, 'modeView:code-files').action, context);
  assert.equal(nav.lastError, null);
  assert.equal(nav.route.experience, 'code');
  assert.equal(nav.route.view, 'code-files');
  model = build({ route: nav.route });
  assert.deepEqual(model.activeIds, ['modeView:code-files']);

  // Opening a conversation from Code lands in Chat's single conversation route.
  nav = navigationReducer(nav, entry(model, 'conversation:c2').action, context);
  assert.equal(nav.lastError, null);
  assert.equal(nav.route.experience, 'chat');
  assert.equal(nav.route.view, 'chat');
  assert.equal(nav.route.conversationId, 'c2');
  model = build({ route: nav.route });
  assert.deepEqual(model.activeIds, ['conversation:c2']);
  assert.equal(model.activeId, 'conversation:c2');

  // Project switch clears the project-bound conversation and rescopes all data.
  nav = navigationReducer(nav, entry(model, 'project:p2').action, context);
  assert.equal(nav.lastError, null);
  assert.equal(nav.route.projectId, 'p2');
  assert.equal(nav.route.conversationId, null);
  model = build({ route: nav.route });
  assert.deepEqual(ids(group(model, 'projects').items), ['project:p1', 'project:p2']);
  assert.equal(entry(model, 'project:p2').current, true);
  assert.deepEqual(ids(group(model, 'recents').items), ['conversation:c4']);
  assert.ok(!model.entries.some((item) => item.id === 'conversation:c1'), 'previous-project conversations are gone');

  // Workspace switch action from the context select is accepted by the existing reducer.
  const workspaceAction = entry(model, 'context:workspace').options.find((option) => option.value === 'w2').action;
  nav = navigationReducer(nav, workspaceAction, context);
  assert.equal(nav.lastError, null);
  assert.equal(nav.route.workspaceId, 'w2');
  assert.equal(nav.route.projectId, null, 'p1 does not belong to w2 and is not carried across');
  model = build({ route: nav.route });
  assert.deepEqual(group(model, 'recents').items, []);
  assert.equal(group(model, 'recents').emptyMessage, SIDEBAR_EMPTY_MESSAGES.recentsNoProject);
  assert.deepEqual(ids(group(model, 'projects').items), ['project:p3']);
  assert.equal(entry(model, 'context:workspace').currentLabel, 'Beta workspace');
});

test('V6.5 sidebar model: absent ids never crash, and the model has no side table of remembered active state', () => {
  const odd = createSidebarModel({
    route: ROUTE,
    workspaces: 'nope',
    projects: [null, 'bad', { id: 'p1' }, { id: 'p1', workspaceId: 'w1', name: '  ' }, { id: 'x', workspaceId: 'w1' }],
    conversations: [null, { id: 'x' }, { id: 'c', projectId: 'p1', title: '  ' }],
    counts: null,
    account: null,
    brand: {},
    limits: { recents: 'bad', projects: null },
    offsets: { recents: -5 },
  });
  assert.equal(odd.route.workspaceId, 'w1');
  assert.equal(entry(odd, 'context:workspace').disabled, true);
  assert.deepEqual(ids(group(odd, 'projects').items), ['project:p1', 'project:x']);
  assert.equal(entry(odd, 'project:p1').label, 'p1');
  assert.deepEqual(ids(group(odd, 'recents').items), ['conversation:c']);
  assert.equal(entry(odd, 'conversation:c').label, 'Untitled conversation');
  assert.equal(group(odd, 'brand').label, 'Vanthor');
  assert.equal(entry(odd, 'brand').href, '/v3');

  const a = build();
  const b = build({ route: { ...ROUTE, view: 'progress' } });
  assert.deepEqual(a.activeIds, ['mode:chat']);
  assert.deepEqual(b.activeIds, ['work:progress']);
  const c = build();
  assert.deepEqual(c.activeIds, ['mode:chat'], 'a fresh model derives active solely from its route argument');
});

// ---------------------------------------------------------------------------
// w701 — Marketplace quick actions (never Chat's fallback)
// ---------------------------------------------------------------------------

test('w701 sidebar model: marketplace quick actions are marketplace-specific, localized and shortcut-safe', () => {
  assert.deepEqual(Object.keys(sidebar.SIDEBAR_QUICK_ACTIONS).sort(), ['chat', 'code', 'game', 'marketplace']);
  const marketplaceRoute = { ...ROUTE, experience: 'marketplace', view: 'marketplace' };
  const model = build({ route: marketplaceRoute });
  const items = group(model, 'quickActions').items;
  assert.deepEqual(ids(items), ['quick:register', 'quick:favorites', 'quick:providers']);
  assert.deepEqual(labels(items), ['Register asset', 'Favorites', 'Providers']);
  assert.deepEqual(items.map((item) => item.command), ['openMarketplaceRegister', 'openMarketplaceFavorites', 'openMarketplaceProviders']);
  assert.ok(items.every((item) => item.context === 'marketplace' && item.kind === 'quickAction' && item.focusable && item.tabIndex === -1));
  assert.ok(items.every((item) => item.accessibleLabel === item.label), 'aria/tooltip strings mirror the visible label');
  assert.ok(items.every((item) => item.shortcut === null), 'no misleading keycap: Mod+N/Mod+K remain global Chat/palette shortcuts');
  assert.equal(entry(model, 'quick:register').view, undefined, 'a quick action is a command, not an invented route');
  assert.ok(!model.entries.some((item) => ['quick:new', 'quick:search'].includes(item.id)), 'Chat actions never leak into Marketplace');
  assert.ok(!labels(group(model, 'quickActions').items).some((label) => ['New chat', 'Search chats'].includes(label)));
  assert.deepEqual([...model.activeIds], ['mode:marketplace']);

  // Every known experience owns a distinct action catalog; only fallback is Chat.
  for (const [context, actions] of Object.entries(sidebar.SIDEBAR_QUICK_ACTIONS)) {
    assert.ok(Object.keys(actions).length >= 2, `${context} has quick actions`);
    for (const action of Object.values(actions)) {
      assert.equal(typeof action.label, 'string');
      assert.equal(typeof action.command, 'string');
      if (context === 'marketplace') assert.equal(action.shortcut, null);
      else assert.ok(action.shortcut && action.shortcut.key, `${context} keeps its existing shortcut object`);
    }
  }
  const chat = build();
  assert.deepEqual(ids(group(chat, 'quickActions').items), ['quick:new', 'quick:search'], 'Chat keeps its exact action ids');
  assert.deepEqual(entry(chat, 'quick:new').shortcut, { mod: true, key: 'n' });
  assert.deepEqual(entry(chat, 'quick:search').shortcut, { mod: true, key: 'k' });

  // Arabic labels/aria/tooltips are display-only: ids, commands, routes and
  // the single active destination stay byte-identical.
  const ar = build({ route: marketplaceRoute, locale: 'ar' });
  assert.equal(group(ar, 'brand').label, 'فانثور');
  assert.equal(entry(ar, 'brand').label, 'فانثور');
  assert.equal(entry(ar, 'brand').accessibleLabel, 'فانثور');
  const arItems = group(ar, 'quickActions').items;
  assert.deepEqual(labels(arItems), ['تسجيل أصل', 'الأصول المفضّلة', 'المزوّدون']);
  assert.deepEqual(ids(arItems), ids(items));
  assert.deepEqual(arItems.map((item) => item.command), items.map((item) => item.command));
  assert.ok(arItems.every((item) => item.accessibleLabel === item.label && /\p{Script=Arabic}/u.test(item.label)));
  assert.ok(arItems.every((item) => item.shortcut === null));
  assert.equal(ar.dir, 'rtl');
  assert.deepEqual([...ar.activeIds], ['mode:marketplace']);
});
