import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCESSIBILITY_LABELS, EXPERIENCES, EXPERIENCE_HOME_VIEW, EXPERIENCE_META, RouteError, SNAPSHOT_VERSION,
  canGoBack, canGoForward, createAuthorizationContext, createNavigationState, describeRoute, navigationReducer,
  normalizeRouteShape, parseRoute, restoreNavigationState, serializeNavigationState, serializeRoute,
  selectAccessibleLabels, selectActiveExperience, selectExperienceLocal, selectExperienceTabs, selectHistory,
  snapshotNavigationState, validateRoute,
} from '../src/experienceRoute.js';

const BASE_WORKSPACES = [{ id: 'w1', name: 'Alpha Workspace' }, { id: 'w2', name: 'Beta Workspace' }];
const BASE_PROJECTS = [
  { id: 'p1', workspaceId: 'w1', name: 'Alpha Project' },
  { id: 'p2', workspaceId: 'w1', name: 'Second Project' },
  { id: 'p3', workspaceId: 'w2', name: 'Beta Project' },
];
const BASE_FOLDERS = [{ id: 'f1', projectId: 'p1' }, { id: 'f2', projectId: 'p1' }];
const BASE_CONVERSATIONS = [
  { id: 'c1', projectId: 'p1', folderId: 'f1' },
  { id: 'c2', projectId: 'p1', folderId: null },
  { id: 'c3', projectId: 'p2', folderId: null },
  { id: 'c4', projectId: 'p3', folderId: null },
];
const BASE_VIEWS = ['backlog', 'progress', 'settings', 'agents', 'design'];

function makeAuth(overrides = {}) {
  return createAuthorizationContext({
    workspaces: BASE_WORKSPACES,
    projects: BASE_PROJECTS,
    folders: BASE_FOLDERS,
    conversations: BASE_CONVERSATIONS,
    views: BASE_VIEWS,
    ...overrides,
  });
}

const INITIAL_URL = '/?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1&folderId=f1';

function initialState(auth = makeAuth()) {
  return createNavigationState(parseRoute(INITIAL_URL), { context: auth });
}

function step(state, action, auth = makeAuth()) {
  return navigationReducer(state, action, auth);
}

function expectRouteError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof RouteError, `expected RouteError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0);
    return true;
  });
}

test('V6.2 route: one authoritative experience, exactly one active tab and accessible labels', () => {
  assert.deepEqual(EXPERIENCES, ['chat', 'code', 'game', 'marketplace']);
  assert.deepEqual(EXPERIENCE_HOME_VIEW, { chat: 'chat', code: 'code', game: 'game', marketplace: 'marketplace' });
  assert.equal(EXPERIENCE_META.game.label, 'Game Studio');
  assert.equal(EXPERIENCE_META.game.accessibleLabel, 'Game Studio experience');
  assert.equal(EXPERIENCE_META.marketplace.label, 'Marketplace');
  assert.equal(EXPERIENCE_META.marketplace.accessibleLabel, 'Marketplace experience', 'canonical Vanthor label; no legacy brand word');
  assert.doesNotMatch(EXPERIENCE_META.marketplace.accessibleLabel, /Shall/i);
  assert.equal(SNAPSHOT_VERSION, 1);

  const auth = makeAuth();
  const inferred = normalizeRouteShape({ workspaceId: 'w1', view: 'game' });
  assert.equal(inferred.experience, 'game');
  assert.equal(inferred.view, 'game');
  assert.equal(inferred.projectId, null);

  const defaults = validateRoute({ workspaceId: 'w1', experience: 'code' }, auth);
  assert.deepEqual(defaults, {
    workspaceId: 'w1', experience: 'code', projectId: null, view: 'code', conversationId: null, folderId: null,
  });

  const state = initialState(auth);
  assert.equal(selectActiveExperience(state), 'chat');
  const tabs = selectExperienceTabs(state);
  assert.equal(tabs.length, EXPERIENCES.length);
  assert.equal(tabs.filter((tab) => tab.active).length, 1);
  assert.deepEqual(tabs.filter((tab) => tab.ariaCurrent === 'page').map((tab) => tab.id), ['chat']);
  assert.equal(tabs.find((tab) => tab.active).accessibleLabel, 'Chat experience');
  assert.equal(tabs.find((tab) => tab.id === 'game').label, 'Game Studio');
  assert.equal(tabs.find((tab) => tab.id === 'game').accessibleLabel, 'Game Studio experience');
  assert.equal(tabs.find((tab) => tab.id === 'marketplace').accessibleLabel, 'Marketplace experience');
  assert.equal(tabs.find((tab) => tab.id === 'game').ariaCurrent, null);
  assert.equal(tabs.find((tab) => tab.id === 'code').view, 'code');

  const code = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  const codeTabs = selectExperienceTabs(code);
  assert.equal(codeTabs.filter((tab) => tab.active).length, 1);
  assert.equal(codeTabs.find((tab) => tab.active).id, 'code');
  assert.deepEqual(codeTabs.filter((tab) => tab.ariaCurrent === 'page').map((tab) => tab.id), ['code']);
  assert.equal(selectActiveExperience(code), code.route.experience);

  assert.equal(ACCESSIBILITY_LABELS.experienceLandmark, 'Primary experiences');
  assert.equal(ACCESSIBILITY_LABELS.historyBack, 'Go back');
  const labels = selectAccessibleLabels(state, auth);
  for (const [key, value] of Object.entries(ACCESSIBILITY_LABELS)) assert.equal(labels[key], value);
  assert.equal(labels.experienceTabs.length, EXPERIENCES.length);
  assert.equal(labels.currentLocation, 'Chat experience, panel chat, project Alpha Project, workspace Alpha Workspace, conversation c1, folder f1');
  assert.match(describeRoute(state.route), /project p1/);
  assert.match(describeRoute(state.route), /workspace w1/);
  assert.equal(describeRoute(validateRoute({ workspaceId: 'w2' }, auth), auth), 'Chat experience, panel chat, all projects, workspace Beta Workspace');

  expectRouteError(() => selectExperienceLocal(state, 'settings'), 'experience/invalid');
  assert.ok(Object.isFrozen(state));
  assert.ok(Object.isFrozen(state.route));
  assert.ok(Object.isFrozen(state.experiences.chat));
  assert.ok(Object.isFrozen(state.history.entries));
});

test('V6.2 deep links: canonical query/hash round-trip, aliases, legacy hash and conflicts', () => {
  const auth = makeAuth({ folders: [...BASE_FOLDERS, { id: 'Research Notes', projectId: 'p1' }] });
  const route = validateRoute({
    workspaceId: 'w1', experience: 'chat', projectId: 'p1', view: 'backlog', folderId: 'Research Notes',
  }, auth);

  const queryLink = serializeRoute(route, { pathname: '/classic' });
  assert.equal(queryLink, '/classic?workspaceId=w1&experience=chat&view=backlog&projectId=p1&folderId=Research+Notes');
  assert.deepEqual(parseRoute(queryLink, { context: auth }), route);
  assert.deepEqual(parseRoute(queryLink), route);

  const hashLink = serializeRoute(route, { pathname: '/', style: 'hash' });
  assert.equal(hashLink, '/#/chat/backlog?workspaceId=w1&projectId=p1&folderId=Research+Notes');
  assert.deepEqual(parseRoute(hashLink, { context: auth }), route);
  assert.deepEqual(parseRoute(`https://shall.local${queryLink}`), route);

  const full = validateRoute({
    workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'progress', conversationId: 'c2',
  }, auth);
  assert.deepEqual(parseRoute({
    workspace: 'w1', experience: 'code', panel: 'progress', project: 'p1', conversation: 'c2',
  }), full);
  assert.deepEqual(parseRoute(new URLSearchParams({
    workspaceId: 'w1', experience: 'code', view: 'progress', projectId: 'p1', conversationId: 'c2',
  })), full);
  assert.deepEqual(parseRoute('workspaceId=w1&experience=code&view=progress&projectId=p1&conversationId=c2'), full);
  assert.deepEqual(parseRoute('/#/w1/code/progress?projectId=p1&conversationId=c2'), full);
  assert.deepEqual(parseRoute(serializeRoute(full, { style: 'hash' })), full);

  const legacyView = parseRoute('/?workspaceId=w1&projectId=p1#backlog', { context: auth });
  assert.equal(legacyView.experience, 'chat');
  assert.equal(legacyView.view, 'backlog');
  assert.equal(legacyView.projectId, 'p1');
  const legacyCode = parseRoute('/?workspaceId=w1#code', { context: auth });
  assert.equal(legacyCode.experience, 'code');
  assert.equal(legacyCode.view, 'code');
  assert.equal(parseRoute('/?workspaceId=w1').view, 'chat');
  assert.equal(parseRoute('/?workspaceId=w1&view=backlog').experience, 'chat');
  assert.equal(parseRoute('/?workspaceId=w1&view=code').experience, 'code');
  const sameValueAliases = parseRoute('/?workspaceId=w1&workspace=w1&experience=code&view=progress&panel=progress');
  assert.equal(sameValueAliases.view, 'progress');
  assert.equal(sameValueAliases.workspaceId, 'w1');

  expectRouteError(() => parseRoute('/#backlog'), 'workspace/required');
  expectRouteError(() => parseRoute('/?experience=chat&view=chat'), 'workspace/required');
  expectRouteError(() => parseRoute('/?workspaceId=w1&workspace=w2'), 'route/conflict');
  expectRouteError(() => parseRoute('/?workspaceId=w1&view=backlog#settings'), 'route/conflict');
  expectRouteError(() => parseRoute('/?workspaceId=w1&experience=chat&view=code'), 'view/experience-mismatch');
  expectRouteError(() => parseRoute('/?workspaceId=w1&experience=unknown'), 'experience/invalid');
  expectRouteError(() => parseRoute('/?workspaceId=w1&view=Not%20A%20View'), 'view/invalid');
  expectRouteError(() => parseRoute('/?workspaceId=w1#bad/hash/too/long'), 'route/invalid');
});

test('V6.2 validation: missing, mismatched and unauthorized targets reject without any fallback', () => {
  const auth = makeAuth();
  const base = { workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'progress' };

  expectRouteError(() => validateRoute({ experience: 'chat', view: 'chat' }, auth), 'workspace/required');
  expectRouteError(() => parseRoute('/?experience=chat&view=chat', { context: auth }), 'workspace/required');
  expectRouteError(() => validateRoute({ ...base, workspaceId: 'w9' }, auth), 'workspace/unauthorized');
  expectRouteError(() => validateRoute(base), 'context/required');
  assert.equal(validateRoute(base, { workspaces: ['w1'], projects: [{ id: 'p1', workspaceId: 'w1' }] }).workspaceId, 'w1');

  expectRouteError(() => validateRoute({ ...base, projectId: 'p9' }, auth), 'project/unauthorized');
  expectRouteError(() => validateRoute({ ...base, workspaceId: 'w1', projectId: 'p3' }, auth), 'project/workspace-mismatch');
  expectRouteError(() => parseRoute('/?workspaceId=w2&experience=code&projectId=p1&view=progress', { context: auth }), 'project/workspace-mismatch');

  expectRouteError(() => validateRoute({ ...base, conversationId: 'c9' }, auth), 'conversation/unauthorized');
  expectRouteError(() => validateRoute({ ...base, conversationId: 'c4' }, auth), 'conversation/project-mismatch');
  expectRouteError(() => validateRoute({ ...base, conversationId: 'c3' }, auth), 'conversation/project-mismatch');
  expectRouteError(() => validateRoute({ ...base, folderId: 'f9' }, auth), 'folder/unauthorized');
  expectRouteError(() => validateRoute({ ...base, conversationId: 'c2', folderId: 'f1' }, auth), 'conversation/folder-mismatch');
  expectRouteError(() => validateRoute({ ...base, conversationId: 'c1', folderId: 'f2' }, auth), 'conversation/folder-mismatch');
  assert.equal(validateRoute({ ...base, conversationId: 'c1' }, auth).folderId, null);
  assert.equal(validateRoute({ ...base, conversationId: 'c1', folderId: 'f1' }, auth).folderId, 'f1');
  assert.equal(validateRoute({ ...base, folderId: 'f1' }, auth).folderId, 'f1');

  expectRouteError(() => validateRoute({ ...base, projectId: null, conversationId: 'c1' }, auth), 'conversation/project-required');
  expectRouteError(() => validateRoute({ ...base, projectId: null, folderId: 'f1' }, auth), 'folder/project-required');
  expectRouteError(() => validateRoute({ ...base, experience: 'code', view: 'game' }, auth), 'view/experience-mismatch');
  expectRouteError(() => validateRoute({ ...base, view: 'Not A View' }, auth), 'view/invalid');
  expectRouteError(() => validateRoute({ ...base, workspaceId: 'w1\u0000bad' }, auth), 'route/invalid');

  const scoped = makeAuth({ views: { chat: ['backlog'], code: ['progress'], game: [] } });
  assert.equal(validateRoute({ workspaceId: 'w1', experience: 'chat', view: 'chat' }, scoped).view, 'chat');
  assert.equal(validateRoute({ workspaceId: 'w1', experience: 'code', view: 'progress' }, scoped).view, 'progress');
  expectRouteError(() => validateRoute({ workspaceId: 'w1', experience: 'chat', view: 'agents' }, scoped), 'view/unauthorized');
  expectRouteError(() => validateRoute({ workspaceId: 'w1', experience: 'chat', view: 'progress' }, scoped), 'view/unauthorized');

  expectRouteError(() => createAuthorizationContext({ projects: [{ id: 'p1' }] }), 'context/invalid');
  expectRouteError(() => createAuthorizationContext({ workspaces: 'w1' }), 'context/invalid');
});

test('V6.2 context: conversation folders are derived from the actual folder field', () => {
  const auth = createAuthorizationContext({
    workspaces: [{ id: 'w1', name: 'One' }],
    projects: [{ id: 'p1', workspaceId: 'w1', name: 'Project' }],
    conversations: [{ id: 'c1', projectId: 'p1', folder: 'Research' }, { id: 'c2', projectId: 'p1', folder: null }],
  });
  const route = validateRoute({ workspaceId: 'w1', projectId: 'p1', conversationId: 'c1', folderId: 'Research' }, auth);
  assert.equal(route.folderId, 'Research');
  assert.equal(validateRoute({ workspaceId: 'w1', projectId: 'p1', folderId: 'Research' }, auth).folderId, 'Research');
  expectRouteError(() => validateRoute({ workspaceId: 'w1', projectId: 'p1', conversationId: 'c1', folderId: 'Other' }, auth), 'folder/unauthorized');
  expectRouteError(() => validateRoute({ workspaceId: 'w1', projectId: 'p1', conversationId: 'c2', folderId: 'Research' }, auth), 'conversation/folder-mismatch');
});

test('V6.2 reducer: sidebar/header/search/keyboard share one path and switches retain per-experience state', () => {
  const auth = makeAuth();
  const initial = initialState(auth);
  for (const source of ['sidebar', 'header', 'search', 'palette', 'keyboard']) {
    const next = step(initial, { type: 'navigate', source, view: 'agents' }, auth);
    assert.equal(next.route.view, 'agents');
    assert.equal(next.route.experience, 'chat');
    assert.equal(next.lastError, null);
    assert.equal(next.history.index, 1);
    assert.equal(next.history.entries.length, 2);
  }

  let state = step(initial, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  assert.equal(state.route.view, 'backlog');
  assert.equal(state.route.conversationId, 'c1');
  assert.equal(state.route.folderId, 'f1');

  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  assert.deepEqual(state.route, {
    workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'code', conversationId: null, folderId: null,
  });
  assert.deepEqual(state.experiences.chat, { view: 'backlog', conversationId: 'c1', folderId: 'f1' });
  assert.equal(state.experiences.code.view, 'code');

  state = step(state, { type: 'navigate', source: 'sidebar', view: 'progress' }, auth);
  assert.equal(state.route.view, 'progress');
  state = step(state, { type: 'switchExperience', experience: 'game' }, auth);
  assert.deepEqual(state.route, {
    workspaceId: 'w1', experience: 'game', projectId: 'p1', view: 'game', conversationId: null, folderId: null,
  });
  assert.equal(state.experiences.code.view, 'progress');
  assert.equal(selectExperienceTabs(state).filter((tab) => tab.active).length, 1);

  state = step(state, { type: 'switchExperience', experience: 'chat' }, auth);
  assert.deepEqual(state.route, {
    workspaceId: 'w1', experience: 'chat', projectId: 'p1', view: 'backlog', conversationId: 'c1', folderId: 'f1',
  });
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  assert.equal(state.route.view, 'progress');
  assert.equal(state.route.conversationId, null);

  const sameExperience = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  assert.equal(sameExperience, state);
  assert.equal(selectExperienceTabs(state).filter((tab) => tab.active).length, 1);
  assert.equal(selectExperienceTabs(state).find((tab) => tab.active).id, 'code');

  const beforeJson = JSON.stringify(initial);
  step(initial, { type: 'switchExperience', experience: 'game' }, auth);
  assert.equal(JSON.stringify(initial), beforeJson);
});

test('V6.2 reducer: an explicit Chat sidebar view keeps Chat conversation while restoring its local view', () => {
  const auth = makeAuth();
  let state = initialState(auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'chat' }, auth);
  assert.equal(state.route.experience, 'chat');
  assert.equal(state.route.view, 'chat');
  assert.equal(state.route.conversationId, 'c1');
  assert.equal(state.route.folderId, 'f1');
});

test('V6.2 reducer: project/workspace switches clear project-bound state only and never auto-select a project', () => {
  const auth = makeAuth();
  let state = initialState(auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'progress' }, auth);

  state = step(state, { type: 'switchProject', projectId: 'p2' }, auth);
  assert.equal(state.route.projectId, 'p2');
  assert.equal(state.route.view, 'progress');
  assert.equal(state.route.conversationId, null);
  assert.deepEqual(state.experiences.chat, { view: 'backlog', conversationId: null, folderId: null });
  assert.equal(state.experiences.code.view, 'progress');
  assert.equal(state.lastError, null);

  const before = state;
  const rejected = step(state, { type: 'switchProject', projectId: 'p3' }, auth);
  assert.equal(rejected.lastError.code, 'project/workspace-mismatch');
  assert.equal(rejected.route, before.route);
  assert.equal(rejected.history, before.history);
  assert.equal(rejected.experiences, before.experiences);

  const searched = step(rejected, {
    type: 'navigate', source: 'search', projectId: 'p2', experience: 'chat', view: 'chat', conversationId: 'c3',
  }, auth);
  assert.equal(searched.route.experience, 'chat');
  assert.equal(searched.route.view, 'chat');
  assert.equal(searched.route.conversationId, 'c3');
  assert.equal(searched.route.folderId, null);
  assert.equal(searched.route.projectId, 'p2');
  assert.equal(searched.lastError, null);

  const workspace = step(searched, { type: 'switchWorkspace', workspaceId: 'w2' }, auth);
  assert.equal(workspace.route.workspaceId, 'w2');
  assert.equal(workspace.route.projectId, null, 'must not fall back to the first project in the new workspace');
  assert.equal(workspace.route.experience, 'chat');
  assert.equal(workspace.route.conversationId, null);
  assert.equal(workspace.route.folderId, null);
  assert.deepEqual(workspace.experiences.chat, { view: 'chat', conversationId: null, folderId: null });
  assert.equal(workspace.experiences.code.view, 'progress');
  assert.equal(workspace.experiences.game.view, 'game');

  const code = step(workspace, { type: 'switchExperience', experience: 'code' }, auth);
  assert.equal(code.route.workspaceId, 'w2');
  assert.equal(code.route.projectId, null);
  assert.equal(code.route.view, 'progress');

  const explicit = step(code, { type: 'switchWorkspace', workspaceId: 'w2', projectId: 'p3' }, auth);
  assert.equal(explicit.route.projectId, 'p3');
  assert.equal(explicit.route.workspaceId, 'w2');

  const mismatch = step(explicit, { type: 'switchWorkspace', workspaceId: 'w1', projectId: 'p3' }, auth);
  assert.equal(mismatch.lastError.code, 'project/workspace-mismatch');
  assert.equal(mismatch.route, explicit.route);

  const clearedProject = step(explicit, { type: 'switchWorkspace', workspaceId: 'w1', projectId: null }, auth);
  assert.equal(clearedProject.route.workspaceId, 'w1');
  assert.equal(clearedProject.route.projectId, null);

  expectRouteError(() => validateRoute({ ...clearedProject.route, projectId: 'p3' }, auth), 'project/workspace-mismatch');
  const unknownWorkspace = step(clearedProject, { type: 'switchWorkspace', workspaceId: 'w9' }, auth);
  assert.equal(unknownWorkspace.lastError.code, 'workspace/unauthorized');
  assert.equal(unknownWorkspace.route, clearedProject.route);
  const missingWorkspace = step(clearedProject, { type: 'switchWorkspace' }, auth);
  assert.equal(missingWorkspace.lastError.code, 'workspace/required');
  assert.equal(missingWorkspace.route, clearedProject.route);
  const missingProject = step(clearedProject, { type: 'switchProject' }, auth);
  assert.equal(missingProject.lastError.code, 'action/invalid');
});

test('V6.2 history: back/forward restore routes and locals, new navigation truncates forward, bounds are no-ops', () => {
  const auth = makeAuth();
  let state = initialState(auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'progress' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'game' }, auth);
  assert.equal(state.history.index, 4);
  assert.equal(state.history.entries.length, 5);

  state = step(state, { type: 'history', direction: 'back' }, auth);
  assert.deepEqual(state.route, {
    workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'progress', conversationId: null, folderId: null,
  });
  assert.equal(state.history.index, 3);
  state = step(state, { type: 'history', direction: 'back' }, auth);
  assert.equal(state.route.experience, 'code');
  assert.equal(state.route.view, 'code');
  assert.equal(state.history.index, 2);
  state = step(state, { type: 'history', direction: 'back' }, auth);
  assert.equal(state.route.experience, 'chat');
  assert.equal(state.route.view, 'backlog');
  assert.equal(state.route.conversationId, 'c1');
  assert.equal(state.route.folderId, 'f1');
  assert.deepEqual(state.experiences.chat, { view: 'backlog', conversationId: 'c1', folderId: 'f1' });
  assert.equal(state.experiences.code.view, 'code');
  assert.equal(state.history.index, 1);
  assert.equal(canGoBack(state), true);
  assert.equal(canGoForward(state), true);

  state = step(state, { type: 'history', direction: 'forward' }, auth);
  assert.equal(state.route.experience, 'code');
  assert.equal(state.route.view, 'code');
  assert.equal(state.history.index, 2);
  state = step(state, { type: 'history', direction: 'back' }, auth);
  assert.equal(state.history.index, 1);

  state = step(state, { type: 'navigate', source: 'search', view: 'settings' }, auth);
  assert.equal(state.route.view, 'settings');
  assert.equal(state.history.index, 2);
  assert.equal(state.history.entries.length, 3);
  assert.equal(canGoForward(state), false);
  assert.equal(state.history.entries[2].view, 'settings');

  const atStart = step(state, { type: 'history', index: 0 }, auth);
  assert.equal(atStart.history.index, 0);
  assert.equal(atStart.route.experience, 'chat');
  assert.equal(atStart.route.view, 'chat');
  assert.equal(canGoBack(atStart), false);
  const atBoundary = step(atStart, { type: 'history', direction: 'back' }, auth);
  assert.equal(atBoundary, atStart);
  const atEnd = step(state, { type: 'history', direction: 'forward' }, auth);
  assert.equal(atEnd, state);

  let limited = createNavigationState(initialState(auth).route, { context: auth, historyLimit: 3 });
  limited = step(limited, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  limited = step(limited, { type: 'switchExperience', experience: 'code' }, auth);
  limited = step(limited, { type: 'navigate', source: 'sidebar', view: 'progress' }, auth);
  assert.equal(limited.history.entries.length, 3);
  assert.equal(limited.history.index, 2);
  assert.equal(limited.history.entries[0].view, 'backlog');
  assert.equal(limited.history.entries[1].experience, 'code');
  assert.equal(limited.history.entries[2].view, 'progress');
  assert.equal(canGoBack(step(limited, { type: 'history', index: 0 }, auth)), false);
  assert.equal(selectHistory(limited).index, 2);
});

test('V6.2 stale history and retained local state: reject explicit stale targets, prune only non-explicit retained state', () => {
  const auth = makeAuth();
  let state = initialState(auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'progress' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'game' }, auth);
  const stale = makeAuth({ conversations: BASE_CONVERSATIONS.filter((item) => item.id !== 'c1'), folders: [] });

  let moved = step(state, { type: 'history', direction: 'back' }, stale);
  assert.equal(moved.route.view, 'progress');
  assert.equal(moved.history.index, 3);
  moved = step(moved, { type: 'history', direction: 'back' }, stale);
  assert.equal(moved.route.view, 'code');
  assert.equal(moved.history.index, 2);
  const blocked = step(moved, { type: 'history', direction: 'back' }, stale);
  assert.equal(blocked.lastError.code, 'conversation/unauthorized');
  assert.equal(blocked.route, moved.route);
  assert.equal(blocked.history.index, 2, 'a blocked history target is never skipped');

  const repaired = step(moved, { type: 'switchExperience', experience: 'chat' }, stale);
  assert.equal(repaired.lastError, null);
  assert.equal(repaired.route.experience, 'chat');
  assert.equal(repaired.route.view, 'backlog');
  assert.equal(repaired.route.conversationId, null);
  assert.equal(repaired.route.folderId, null);
  assert.deepEqual(repaired.experiences.chat, { view: 'backlog', conversationId: null, folderId: null });

  const explicitStale = step(moved, { type: 'navigate', source: 'search', view: 'agents', conversationId: 'c1' }, stale);
  assert.equal(explicitStale.lastError.code, 'conversation/unauthorized');
  assert.equal(explicitStale.route, moved.route);
  assert.equal(explicitStale.history, moved.history);
  const afterValid = step(explicitStale, { type: 'navigate', source: 'header', view: 'agents' }, stale);
  assert.equal(afterValid.lastError, null);
  assert.equal(afterValid.route.view, 'agents');
  assert.equal(afterValid.history.index, moved.history.index + 1);
});

test('V6.2 restore: snapshot round-trip, strict active route, stale history/local pruning, invalid snapshots', () => {
  const auth = makeAuth();
  let state = initialState(auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'progress' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'game' }, auth);

  const snapshot = snapshotNavigationState(state);
  assert.deepEqual(Object.keys(snapshot).sort(), ['experiences', 'history', 'historyLimit', 'route', 'version']);
  assert.equal(JSON.parse(serializeNavigationState(state)).version, 1);
  const restored = restoreNavigationState(serializeNavigationState(state), { context: auth });
  assert.deepEqual(restored.route, state.route);
  assert.deepEqual(restored.experiences, state.experiences);
  assert.deepEqual(restored.history, state.history);
  assert.equal(restored.lastError, null);
  assert.equal(restored.historyLimit, state.historyLimit);
  assert.equal(step(restored, { type: 'history', direction: 'back' }, auth).route.view, 'progress');

  const activeChat = initialState(auth);
  expectRouteError(() => restoreNavigationState(serializeNavigationState(activeChat), {
    context: makeAuth({ conversations: BASE_CONVERSATIONS.filter((item) => item.id !== 'c1'), folders: [] }),
  }), 'conversation/unauthorized');
  expectRouteError(() => restoreNavigationState(serializeNavigationState(activeChat), {
    context: makeAuth({ workspaces: [{ id: 'w2' }] }),
  }), 'workspace/unauthorized');

  const staleAuth = makeAuth({ conversations: BASE_CONVERSATIONS.filter((item) => item.id !== 'c1'), folders: [] });
  const pruned = restoreNavigationState(serializeNavigationState(state), { context: staleAuth });
  assert.deepEqual(pruned.route, state.route);
  assert.deepEqual(pruned.experiences.chat, { view: 'backlog', conversationId: null, folderId: null });
  assert.equal(pruned.experiences.code.view, 'progress');
  assert.deepEqual(pruned.history.entries.map((entry) => [entry.experience, entry.view]), [
    ['code', 'code'], ['code', 'progress'], ['game', 'game'],
  ]);
  assert.equal(pruned.history.index, 2);
  assert.equal(step(pruned, { type: 'history', direction: 'back' }, staleAuth).route.view, 'progress');
  assert.equal(step(pruned, { type: 'switchExperience', experience: 'chat' }, staleAuth).route.view, 'backlog');

  const noBacklog = makeAuth({ views: { chat: ['agents'], code: ['progress'], game: [] } });
  const viewPruned = restoreNavigationState(serializeNavigationState(state), { context: noBacklog });
  assert.equal(viewPruned.experiences.chat.view, 'chat');
  assert.deepEqual(viewPruned.experiences.chat, { view: 'chat', conversationId: 'c1', folderId: 'f1' });
  assert.equal(viewPruned.history.entries.some((entry) => entry.view === 'backlog'), false);

  const capped = restoreNavigationState(serializeNavigationState(state), { context: auth, historyLimit: 2 });
  assert.equal(capped.history.entries.length, 2);
  assert.equal(capped.history.index, 1);
  assert.deepEqual(capped.history.entries[1], state.route);
  assert.deepEqual(capped.history.entries.map((entry) => entry.experience), ['code', 'game']);

  expectRouteError(() => restoreNavigationState('{not json', { context: auth }), 'state/invalid');
  expectRouteError(() => restoreNavigationState({ ...snapshot, version: 2 }, { context: auth }), 'state/version-unsupported');
  expectRouteError(() => restoreNavigationState({ ...snapshot, route: null }, { context: auth }), 'state/invalid');
  expectRouteError(() => restoreNavigationState({
    ...snapshot, history: { entries: snapshot.history.entries, index: 9 },
  }, { context: auth }), 'state/invalid');
  expectRouteError(() => restoreNavigationState({
    ...snapshot, history: { entries: snapshot.history.entries, index: 0 },
  }, { context: auth }), 'state/invalid');
  expectRouteError(() => restoreNavigationState(snapshot, { context: auth, historyLimit: 0 }), 'state/invalid');
  expectRouteError(() => restoreNavigationState(snapshot), 'context/required');
});

test('V6.2 sync: external URL adoption matches history when possible and never falls back', () => {
  const auth = makeAuth();
  let state = initialState(auth);
  state = step(state, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);
  state = step(state, { type: 'switchExperience', experience: 'code' }, auth);
  assert.equal(state.history.index, 2);

  const backUrl = serializeRoute(state.history.entries[1]);
  const synced = step(state, { type: 'sync', route: parseRoute(backUrl) }, auth);
  assert.equal(synced.route.view, 'backlog');
  assert.equal(synced.route.experience, 'chat');
  assert.equal(synced.history.index, 1);
  assert.equal(synced.history.entries, state.history.entries);
  assert.equal(synced.lastError, null);

  const unseen = validateRoute({
    workspaceId: 'w1', experience: 'chat', projectId: 'p1', view: 'agents', conversationId: 'c1', folderId: 'f1',
  }, auth);
  const replaced = step(synced, { type: 'sync', route: serializeRoute(unseen) }, auth);
  assert.deepEqual(replaced.route, unseen);
  assert.equal(replaced.history.index, 1);
  assert.equal(replaced.history.entries.length, state.history.entries.length);
  assert.deepEqual(replaced.history.entries[1], unseen);
  assert.equal(selectExperienceTabs(replaced).filter((tab) => tab.active).length, 1);

  const invalid = step(replaced, { type: 'sync', route: `${serializeRoute(unseen)}`.replace('workspaceId=w1', 'workspaceId=w9') }, auth);
  assert.equal(invalid.lastError.code, 'workspace/unauthorized');
  assert.equal(invalid.route, replaced.route);
  assert.equal(invalid.history, replaced.history);
});

test('V6.2 reducer: replace/none history modes, invalid modes and unknown actions are explicit', () => {
  const auth = makeAuth();
  const initial = initialState(auth);
  let state = step(initial, { type: 'navigate', source: 'sidebar', view: 'backlog' }, auth);

  const replaced = step(state, { type: 'navigate', view: 'settings', history: 'replace' }, auth);
  assert.equal(replaced.history.entries.length, 2);
  assert.equal(replaced.history.index, 1);
  assert.equal(replaced.history.entries[1].view, 'settings');
  assert.equal(replaced.route.view, 'settings');

  const notRecorded = step(replaced, { type: 'navigate', view: 'agents', history: 'none' }, auth);
  assert.equal(notRecorded.route.view, 'agents');
  assert.equal(notRecorded.history, replaced.history);
  assert.equal(step(notRecorded, { type: 'history', direction: 'back' }, auth).route.view, 'chat');

  const invalid = step(state, { type: 'navigate', view: 'progress', history: 'jump' }, auth);
  assert.equal(invalid.lastError.code, 'action/invalid');
  assert.equal(invalid.route, state.route);
  assert.equal(invalid.history, state.history);
  assert.equal(step(state, { type: 'unknown-action' }, auth), state);
  assert.equal(step(state, { type: 'clearError' }, auth), state);
  expectRouteError(() => navigationReducer({ version: 1 }, { type: 'navigate' }, auth), 'state/invalid');
});
