// V6.2 navigation UI (w35) — static wiring checks + a DOM-shim VM of v3-client.js.
//
// The VM loads the real browser client source with only its import statements
// stripped (the pure experienceRoute module is injected into the VM context),
// so these tests exercise the actual reducer wiring, workspace/project data
// loading, route serialization, popstate adoption and draft preservation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';

const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Static wiring assertions
// ---------------------------------------------------------------------------
function sliceBetween(start, end) {
  const a = source.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return source.slice(a, b);
}
function count(haystack, needle) { return haystack.split(needle).length - 1; }

test('V6.2 nav UI: v3-client imports and drives the merged experienceRoute reducer', () => {
  const importBlock = sliceBetween("import {\n  createAuthorizationContext", "from './experienceRoute.js';");
  for (const name of [
    'createAuthorizationContext', 'createNavigationState', 'navigationReducer', 'parseRoute',
    'RouteError', 'routesEqual', 'selectAccessibleLabels', 'selectExperienceTabs', 'serializeRoute',
  ]) assert.ok(importBlock.includes(name), `missing experienceRoute import: ${name}`);

  assert.ok(source.includes('navigationReducer('), 'uses navigationReducer');
  assert.ok(source.includes('createNavigationState('), 'uses createNavigationState');
  assert.ok(source.includes('createAuthorizationContext('), 'builds an explicit authorization context');
  assert.ok(source.includes("type: 'switchExperience'"), 'experience tabs dispatch switchExperience');
  assert.ok(source.includes("type: 'switchWorkspace'"), 'workspace picker dispatches switchWorkspace');
  assert.ok(source.includes("type: 'switchProject'"), 'project picker dispatches switchProject');
  assert.ok(source.includes("type: 'sync', route"), 'popstate adopts the URL via sync');
  assert.ok(source.includes('serializeRoute(route, { pathname: location.pathname })'), 'URLs use the route serializer');
  assert.ok(source.includes("window.addEventListener('popstate'"), 'browser history is wired');
  assert.ok(source.includes('history.pushState(null, \'\', url)'), 'accepted navigation pushes history');
  assert.ok(source.includes('history.replaceState(null, \'\', url)'), 'boot/replace writes history');

  // The legacy sources of truth are gone: no direct writes to the derived
  // route getters and no first-project fallback.
  assert.ok(!/state\.(view|primaryTab|projectId|conversationId|folderId|workspaceId)\s*=(?!=)/.test(source), 'route getters are never assigned');
  assert.ok(!source.includes('state.projects[0]'), 'no first-project fallback');
  assert.ok(!source.includes("api('/api/v1/projects')"), 'project list is always workspace-scoped');
  assert.ok(source.includes('`/api/v1/projects?workspaceId=${encodeURIComponent(workspaceId)}`'), 'explicit workspaceId project filter');
  assert.ok(source.includes("api('/api/v1/workspaces')"), 'workspace list comes from GET /api/v1/workspaces');
  assert.ok(source.includes("'shall.v3.workspaceId'"), 'last explicit workspace is only a reload mirror');
  assert.ok(!source.includes('lastViewForBack'), 'legacy view-back flag removed');

  // w39: template project creation must carry the explicit current workspace
  // and refuse to create anything when no workspace is selected.
  assert.ok(source.includes("if (!state.workspaceId) { toast('Choose an explicit workspace before creating a project.'); return; }"), 'template instantiate refuses without a workspace');
  assert.ok(source.includes("instantiate`, { name: name.trim(), kind: 'greenfield', workspaceId: state.workspaceId })"), 'template instantiate sends the explicit workspaceId');
  assert.ok(!source.includes('api/v1/projects\', { method'), 'client has no implicit project creation POST');
});

test('V6.2 nav UI: sidebar and compact header experience tabs render from the same selector', () => {
  const sidebar = sliceBetween('function renderPrimaryTabs()', 'function renderHeaderExperienceTabs()');
  const header = sliceBetween('function renderHeaderExperienceTabs()', 'async function switchPrimaryTab(');
  for (const fn of [sidebar, header]) {
    assert.ok(fn.includes('selectExperienceTabs(nav)'), 'tabs derive from the route state selector');
    assert.ok(fn.includes('tab.active'), 'active is the selector active field');
    assert.ok(fn.includes('tab.ariaCurrent'), 'aria-current is the selector ariaCurrent field');
    assert.ok(fn.includes('data-primary-tab="${esc(tab.id)}"'), 'both strips dispatch by the same tab id');
  }
  assert.ok(source.includes("if (!EXPERIENCE_IDS.includes(id) || !nav || state.primaryTab === id) return;"), 'same switch handler for both strips');
  assert.ok(source.includes("$('#v3-primary-tabs').addEventListener('click'"), 'sidebar strip click handler');
  assert.ok(source.includes("headerTabs.addEventListener('click'"), 'compact header strip click handler');
  assert.ok(source.includes("el.setAttribute('aria-label', labels.experienceLandmark)"), 'uses the shared accessible landmark label');

  // Compact header switcher is CSS-gated to collapsed/narrow layouts only.
  assert.ok(source.includes("'.v3-app.collapsed #v3-header-tabs { display: inline-flex; }'"));
  assert.ok(source.includes('@media (max-width: 980px) { #v3-header-tabs { display: inline-flex; }'));
  assert.ok(source.includes("'#v3-header-tabs { display: none; align-items: center; gap: 3px; }'"));
  assert.ok(source.includes('.header-experience-label { display: none; }'));

  // The duplicate legacy Chat sidebar row is filtered so only one sidebar
  // destination is highlighted for the active experience.
  assert.ok(source.includes('visible.has(item.id) && !EXPERIENCE_IDS.includes(item.id)'));
});

test('V6.2 nav UI: workspace picker, recovery and explicit-data authorization contracts', () => {
  assert.ok(source.includes('id="v3-workspace-select"'), 'workspace picker is injected into the sidebar');
  assert.ok(source.includes("box.id = 'v3-workspace-picker'"));
  assert.ok(source.includes('function renderWorkspacePicker()'));
  assert.ok(source.includes('function renderNavigationRecovery(error)'), 'renderable recovery state');
  assert.ok(source.includes('Vanthor never substitutes another workspace or project.'));
  assert.ok(source.includes("state.workspaces.find((w) => w.isDefault === true)?.id"), 'boot default is the API-recorded isDefault, never array order');
  assert.ok(source.includes('async function chooseWorkspaceExplicitly(workspaceId)'), 'explicit workspace choice path');
  assert.ok(source.includes("type: 'switchWorkspace', workspaceId, source: 'workspace-picker'"));
  assert.ok(source.includes('if (!isWorkspaceAuthorized(parsed.workspaceId))'), 'explicit unauthorized workspace is rejected, never redirected');
  assert.ok(source.includes('function authorizationContextFor(workspaceId, projectId, projects, conversations)'));
  assert.ok(source.includes("typeof p.workspaceId === 'string' && p.workspaceId === workspaceId"), 'project ownership must be explicit');
  assert.ok(source.includes("c.projectId === projectId"), 'conversations are authorized inside the explicit project');
  assert.ok(source.includes('renderWorkspacePicker()'), 'picker renders the current route workspace');
});

test('V6.2 nav UI: route switch saves the draft under the old route and restores per experience', () => {
  const action = sliceBetween('async function navigateAction(action)', '// Browser Back/Forward');
  assert.ok(action.includes("writeDraftNow($('#v3-input')?.value ?? '', before.route.experience, before.route.projectId, before.route.conversationId)"), 'draft saved under the pre-switch route');
  assert.ok(action.includes('if (routesEqual(before.route, next.route))'), 'no history entry for an identical route');
  assert.ok(action.includes('if (next.lastError) { showNavigationError(next.lastError); return null; }'), 'rejection is surfaced without changing the route');
  const apply = sliceBetween('async function applyRouteChange(previous, next)', 'async function navigateAction(action)');
  assert.ok(apply.includes('restoreDraft(next.experience)'), 'per-experience draft restored after load');
  assert.ok(!apply.includes('state.conversationId ='), 'conversation is never reset outside the reducer');
  assert.ok(source.includes('function draftKey(tab = state.primaryTab || \'chat\', projectId = state.projectId, conversationId = state.conversationId)'), 'draft key is scope-explicit');
});

// ---------------------------------------------------------------------------
// VM harness: the real client source with import statements removed
// ---------------------------------------------------------------------------
function fakeElement(tag, register) {
  const listeners = new Map();
  let id = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
    style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
    firstChild: null, parentNode: null, checked: false,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute(name, value) { this[`attr:${name}`] = String(value); },
    getAttribute(name) { return this[`attr:${name}`] ?? null; },
    removeAttribute(name) { delete this[`attr:${name}`]; },
    addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
    removeEventListener() {},
    dispatch(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
    appendChild() {}, insertBefore() {}, focus() {}, blur() {}, click() {}, remove() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; },
  };
  Object.defineProperty(el, 'id', {
    enumerable: true,
    get() { return id; },
    set(value) { id = value; if (value) register(`#${value}`, el); },
  });
  return el;
}

function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const register = (selector, el) => elements.set(selector, el);
  const document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {} },
    body: fakeElement('body', register),
    head: fakeElement('head', register),
    title: '',
    activeElement: null,
    createElement(tag) { return fakeElement(tag, register); },
    querySelector(selector) {
      if (elements.has(selector)) return elements.get(selector);
      if (missingSelectors.has(selector)) return null;
      const el = fakeElement('div', register);
      elements.set(selector, el);
      return el;
    },
    querySelectorAll() { return []; },
    getElementById(id) { return this.querySelector(`#${id}`); },
    addEventListener() {},
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://localhost/v3' };
  function setUrl(value) {
    const u = new URL(value, 'http://localhost');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href;
  }
  setUrl(options.url || '/v3');

  const storage = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };

  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() { historyCalls.push(['back']); },
    forward() { historyCalls.push(['forward']); },
  };

  const fetchCalls = [];
  const data = {
    workspaces: options.workspaces ?? [
      { id: 'w1', name: 'Alpha', isDefault: true, status: 'active' },
      { id: 'w2', name: 'Beta', isDefault: false, status: 'active' },
    ],
    projects: options.projects ?? {
      w1: [
        { id: 'p1', workspaceId: 'w1', name: 'Alpha One' },
        { id: 'p2', workspaceId: 'w1', name: 'Alpha Two' },
      ],
      w2: [{ id: 'p3', workspaceId: 'w2', name: 'Beta One' }],
    },
    conversations: options.conversations ?? {
      p1: [
        { id: 'c1', projectId: 'p1', title: 'First chat', folder: null },
        { id: 'c2', projectId: 'p1', title: 'Research chat', folder: 'Research' },
      ],
    },
  };

  function jsonResponse(payload, status = 200) {
    return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } };
  }
  async function fetchMock(path) {
    const raw = String(path);
    fetchCalls.push(raw);
    if (options.failWorkspaces && raw.startsWith('/api/v1/workspaces')) {
      return jsonResponse({ error: 'workspace service unavailable', code: 'workspace/state-corrupt' }, 500);
    }
    const u = new URL(raw, 'http://localhost');
    const pathname = u.pathname;
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: data.workspaces });
    if (pathname === '/api/v1/projects') {
      const workspaceId = u.searchParams.get('workspaceId');
      if (!workspaceId) return jsonResponse({ error: 'workspaceId required in this test' }, 400);
      return jsonResponse({ projects: data.projects[workspaceId] || [] });
    }
    if (pathname === '/api/v1/conversations') {
      const projectId = u.searchParams.get('projectId');
      return jsonResponse({ projectId, conversations: data.conversations[projectId] || [] });
    }
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) {
      return jsonResponse({ messages: [], conversation: { id: decodeURIComponent(pathname.split('/')[5]) } });
    }
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 0 }, items: [] });
    if (pathname === '/api/v1/prompts') return jsonResponse({ runs: [] });
    if (pathname === '/api/v1/workforce/roles') return jsonResponse({ roles: [] });
    if (pathname === '/api/v1/backlogs') return jsonResponse({ backlogs: [] });
    if (pathname === '/api/v1/backlog/items') return jsonResponse({ items: [] });
    if (pathname === '/api/v1/models') return jsonResponse({ models: [] });
    if (pathname === '/api/v1/game-studio/games') return jsonResponse({ games: [] });
    if (pathname === '/api/v1/game-studio/engines') return jsonResponse({ engines: [] });
    if (pathname === '/api/v1/game-studio/creative-providers') return jsonResponse({ providers: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined, __studioAudioPreviewCount: 0,
  };

  const timers = new Map();
  let timerId = 0;
  const context = vm.createContext({
    ...routeModel,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout(fn, ms) { timerId += 1; timers.set(timerId, { fn, ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; },
    clearInterval() {},
    innerWidth: 1200,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = source.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = source.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${source.slice(start, stop)}\n;globalThis.__navTest = { state, getNav: () => nav, getNavContext: () => navContext, bootNavigation, handlePopState, navigateAction, chooseWorkspaceExplicitly, switchPrimaryTab, setView, selectProject, openConversation, newChat, ensureShellNavigation, bindStatic, renderHeader, renderNav, renderPrimaryTabs, renderHeaderExperienceTabs, renderWorkspacePicker, writeDraftNow, restoreDraft, draftKey, loadWorkspaces, loadConversations };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__navTest;
  api.ensureShellNavigation();
  api.bindStatic();
  return { context, api, elements, loc, setUrl, storage, localStorage, historyCalls, fetchCalls, windowListeners, data };
}

// ---------------------------------------------------------------------------
// VM behaviour tests
// ---------------------------------------------------------------------------

test('V6.2 nav UI VM: deep link boots the exact authorized route and one active tab in both strips', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=code&view=backlog&projectId=p1&conversationId=c1' });
  const booted = await h.api.bootNavigation();
  assert.equal(booted, true);
  const nav = h.api.getNav();
  assert.deepEqual(JSON.parse(JSON.stringify(nav.route)), {
    workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'backlog', conversationId: 'c1', folderId: null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.state.view)), 'backlog');
  assert.equal(h.api.state.primaryTab, 'code');
  assert.equal(h.api.state.projectId, 'p1');
  assert.equal(h.api.state.conversationId, 'c1');
  assert.equal(h.api.state.workspaceId, 'w1');

  // Browser URL canonicalized through the route serializer on boot.
  const last = h.historyCalls[h.historyCalls.length - 1];
  assert.equal(last[0], 'replace');
  assert.equal(last[1], '/v3?workspaceId=w1&experience=code&view=backlog&projectId=p1&conversationId=c1');

  const tabs = h.elements.get('#v3-primary-tabs').innerHTML;
  assert.equal(count(tabs, 'data-primary-tab='), 4);
  assert.equal(count(tabs, 'aria-current="page"'), 1);
  assert.ok(tabs.includes('data-primary-tab="code" data-experience="code" aria-current="page"'));
  const headerTabs = h.elements.get('#v3-header-tabs').innerHTML;
  assert.equal(count(headerTabs, 'data-primary-tab='), 4);
  assert.equal(count(headerTabs, 'aria-current="page"'), 1);
  assert.ok(headerTabs.includes('aria-current="page"'));
  assert.ok(tabs.includes('aria-label="Code experience"'));
  // workspace picker reflects the route workspace from GET /api/v1/workspaces.
  assert.equal(h.elements.get('#v3-workspace-select').value, 'w1');
  assert.ok(h.elements.get('#v3-workspace-select').innerHTML.includes('value="w2"'));
  // Project loading used the explicit workspaceId filter.
  assert.ok(h.fetchCalls.includes('/api/v1/projects?workspaceId=w1'));
  assert.ok(!h.fetchCalls.some((u) => u === '/api/v1/projects'));
});

test('V6.2 nav UI VM: missing workspaceId uses only an explicit saved/default workspace and keeps legacy view', async () => {
  const h = createHarness({ url: '/v3#backlog', storage: { 'shall.v3.project': 'p2', 'shall.v3.primaryTab': 'code' } });
  const booted = await h.api.bootNavigation();
  assert.equal(booted, true);
  const route = h.api.getNav().route;
  assert.equal(route.workspaceId, 'w1'); // isDefault from the API, not array order
  assert.equal(route.experience, 'code');
  assert.equal(route.view, 'backlog');
  assert.equal(route.projectId, 'p2'); // saved project exists in the workspace-scoped list
  assert.equal(route.conversationId, null);
});

test('V6.2 nav UI VM: unauthorized workspace deep link renders recovery and never falls back', async () => {
  const h = createHarness({ url: '/v3?workspaceId=missing&experience=chat&view=chat' });
  const booted = await h.api.bootNavigation();
  assert.equal(booted, false);
  assert.equal(h.api.getNav(), null);
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('Route unavailable'), 'recovery view rendered');
  assert.ok(view.includes('missing'), 'names the requested workspace');
  assert.ok(!h.fetchCalls.some((u) => u.startsWith('/api/v1/projects?workspaceId=w1')), 'no silent fallback project load');
  assert.equal(h.elements.get('#v3-composer-wrap').hidden, true);
  assert.equal(h.elements.get('#v3-primary-tabs').innerHTML, '');
});

test('V6.2 nav UI VM: unauthorized project or conversation is rejected with no redirect', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=not-a-project' });
  assert.equal(await h.api.bootNavigation(), false);
  assert.equal(h.api.getNav(), null);
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('Route unavailable'));

  const h2 = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=not-a-chat' });
  assert.equal(await h2.api.bootNavigation(), false);
  assert.equal(h2.api.getNav(), null);
  assert.ok(h2.elements.get('#v3-view').innerHTML.includes('Route unavailable'));
});

test('V6.2 nav UI VM: empty workspace list is handled gracefully', async () => {
  const h = createHarness({ url: '/v3', workspaces: [] });
  assert.equal(await h.api.bootNavigation(), false);
  assert.equal(h.api.getNav(), null);
  const html = h.elements.get('#v3-view').innerHTML;
  assert.ok(html.includes('Route unavailable') || html.includes('Choose a workspace'));
  assert.ok(html.includes('No workspace is available yet'));
  assert.ok(!h.fetchCalls.some((u) => u.startsWith('/api/v1/projects')));
  assert.equal(h.elements.get('#v3-workspace-select').disabled, true);
});

test('V6.2 nav UI VM: workspace switch uses explicit workspaceId, rescopes projects and clears project-bound state', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1' });
  assert.equal(await h.api.bootNavigation(), true);
  await h.api.chooseWorkspaceExplicitly('w2');
  const route = h.api.getNav().route;
  assert.equal(route.workspaceId, 'w2');
  assert.equal(route.projectId, null, 'no project is auto-selected in the new workspace');
  assert.equal(route.conversationId, null);
  assert.equal(h.api.state.projects.length, 1);
  assert.equal(h.api.state.projects[0].id, 'p3');
  assert.ok(h.fetchCalls.includes('/api/v1/projects?workspaceId=w2'));
  const pushed = h.historyCalls[h.historyCalls.length - 1];
  assert.equal(pushed[0], 'push');
  assert.ok(pushed[1].includes('workspaceId=w2'));
  assert.ok(!pushed[1].includes('projectId='));
  assert.equal(h.elements.get('#v3-workspace-select').value, 'w2');
});

test('V6.2 nav UI VM: experience switch retains per-experience view/conversation and preserves drafts', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1' });
  assert.equal(await h.api.bootNavigation(), true);
  const input = h.elements.get('#v3-input');
  input.value = 'draft for chat';
  // Move to a Code workspace view, then through another Chat panel.
  await h.api.switchPrimaryTab('code');
  assert.equal(h.api.getNav().route.experience, 'code');
  assert.equal(h.api.getNav().route.view, 'code');
  assert.equal(h.api.getNav().route.conversationId, null, 'code keeps its own retained conversation');
  assert.ok(h.storage.has('shall.v3.draft.p1.c1.chat'), 'chat draft saved under the pre-switch route');
  assert.equal(input.value, '');

  await h.api.setView('backlog');
  assert.equal(h.api.getNav().route.experience, 'code', 'shared panel stays in the active experience');
  assert.equal(h.api.getNav().route.view, 'backlog');

  await h.api.switchPrimaryTab('chat');
  assert.equal(h.api.getNav().route.experience, 'chat');
  assert.equal(h.api.getNav().route.view, 'chat');
  assert.equal(h.api.getNav().route.conversationId, 'c1', 'chat conversation restored from its retained local');
  assert.equal(input.value, 'draft for chat', 'chat draft restored');

  await h.api.switchPrimaryTab('code');
  assert.equal(h.api.getNav().route.view, 'backlog', 'code retained its last view');
  await h.api.setView('code');
  assert.equal(h.api.getNav().route.experience, 'code');
  assert.equal(h.api.getNav().route.view, 'code');
});

test('V6.2 nav UI VM: popstate adopts a valid URL and rejects a stale/unauthorized one without changing route', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1' });
  assert.equal(await h.api.bootNavigation(), true);
  h.setUrl('/v3?workspaceId=w1&experience=code&view=backlog&projectId=p1');
  await h.api.handlePopState();
  assert.equal(h.api.getNav().route.experience, 'code');
  assert.equal(h.api.getNav().route.view, 'backlog');
  assert.equal(h.api.getNav().route.projectId, 'p1');

  const before = JSON.stringify(h.api.getNav().route);
  const pushes = h.historyCalls.filter((c) => c[0] === 'push').length;
  h.setUrl('/v3?workspaceId=w1&experience=chat&view=chat&projectId=not-here');
  await h.api.handlePopState();
  assert.equal(JSON.stringify(h.api.getNav().route), before, 'rejected popstate leaves the route unchanged');
  assert.equal(h.historyCalls.filter((c) => c[0] === 'push').length, pushes, 'rejected popstate pushes nothing');
  const restored = h.historyCalls[h.historyCalls.length - 1];
  assert.equal(restored[0], 'replace');
  assert.ok(restored[1].includes('experience=code'));
  const alert = h.elements.get('#v3-nav-alert');
  assert.equal(alert.hidden, false);
  assert.ok(String(alert.textContent).length > 0);
});

test('V6.2 nav UI VM: project switch clears conversation and URL reflects route through the serializer', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1' });
  assert.equal(await h.api.bootNavigation(), true);
  await h.api.selectProject('p2');
  assert.equal(h.api.getNav().route.projectId, 'p2');
  assert.equal(h.api.getNav().route.conversationId, null);
  const pushed = h.historyCalls[h.historyCalls.length - 1];
  assert.equal(pushed[0], 'push');
  assert.equal(pushed[1], '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p2');

  await h.api.selectProject('');
  assert.equal(h.api.getNav().route.projectId, null);
  assert.ok(h.historyCalls[h.historyCalls.length - 1][1].includes('workspaceId=w1'));
  assert.ok(!h.historyCalls[h.historyCalls.length - 1][1].includes('projectId='));
});

test('V6.2 nav UI VM: a newly created conversation becomes adoptable after the list refresh', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1' });
  assert.equal(await h.api.bootNavigation(), true);
  assert.equal(h.api.getNav().route.conversationId, null);
  h.data.conversations.p1.push({ id: 'c9', projectId: 'p1', title: 'Brand new', folder: null });
  await h.api.loadConversations('p1');
  const accepted = await h.api.navigateAction({ type: 'navigate', conversationId: 'c9', source: 'composer' });
  assert.ok(accepted);
  assert.equal(h.api.getNav().route.conversationId, 'c9');
  assert.ok(h.historyCalls[h.historyCalls.length - 1][1].includes('conversationId=c9'));

  const before = JSON.stringify(h.api.getNav().route);
  const rejected = await h.api.navigateAction({ type: 'navigate', conversationId: 'not-a-conversation', source: 'composer' });
  assert.equal(rejected, null);
  assert.equal(JSON.stringify(h.api.getNav().route), before, 'explicit stale conversation is rejected, not cleared');
  assert.equal(h.elements.get('#v3-nav-alert').hidden, false);
  assert.ok(String(h.elements.get('#v3-nav-alert').textContent).includes('not authorized'));
});

test('V6.2 nav UI VM: workspace service failure is surfaced and never burned down to "unauthorized" fallback', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat', failWorkspaces: true });
  assert.equal(await h.api.bootNavigation(), false);
  assert.equal(h.api.getNav(), null);
  const html = h.elements.get('#v3-view').innerHTML;
  assert.ok(html.includes('Could not load workspaces'));
  assert.ok(!h.fetchCalls.some((u) => u.startsWith('/api/v1/projects')));
});
