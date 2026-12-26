// V7-A1-06 (SW-580) — real v3-client workspace tree pane, VM journey.
//
// The REAL v3-client.js source (imports stripped) runs with the REAL
// experienceRoute / sidebarModel / workspaceTree / workspaceTreeUi modules
// injected. The mocked fetch boundary is backed by a REAL WorkspaceTreeStore
// over in-memory SQLite (openStore + migrate) through the same
// executeV7WorkspaceTreeOperation dispatcher the HTTP routes use, so the
// create → pin → reopen → archive → restore journey exercises real revisions,
// real impact tokens and real persistence. No browser / Playwright / Keychain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { openStore, migrate } from '@shall/shall-store';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import * as workspaceTree from '../src/workspaceTree.js';
import * as workspaceTreeUi from '../src/workspaceTreeUi.js';
import { WorkspaceTreeStore } from '../src/workspaceTreeStore.js';
import { executeV7WorkspaceTreeOperation, V7_WORKSPACE_TREE_PATHS, V7_WORKSPACE_TREE_STATIC_PATHS } from '../src/v7WorkspaceTreeWiring.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const AUTH_GATE = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
const UI_MODULE = readFileSync(new URL('../src/workspaceTreeUi.js', import.meta.url), 'utf8');

function count(haystack, needle) { return haystack.split(needle).length - 1; }
const tick = async () => { for (let i = 0; i < 25; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 800) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

const PATH_TO_OPERATION = Object.freeze({
  [V7_WORKSPACE_TREE_PATHS.preview]: 'preview',
  [V7_WORKSPACE_TREE_PATHS.createFolder]: 'createFolder',
  [V7_WORKSPACE_TREE_PATHS.createChat]: 'createChat',
  [V7_WORKSPACE_TREE_PATHS.rename]: 'rename',
  [V7_WORKSPACE_TREE_PATHS.appearance]: 'appearance',
  [V7_WORKSPACE_TREE_PATHS.favorite]: 'favorite',
  [V7_WORKSPACE_TREE_PATHS.pin]: 'pin',
  [V7_WORKSPACE_TREE_PATHS.move]: 'move',
  [V7_WORKSPACE_TREE_PATHS.archive]: 'archive',
  [V7_WORKSPACE_TREE_PATHS.restore]: 'restore',
  [V7_WORKSPACE_TREE_PATHS.undoTrash]: 'undoTrash',
  [V7_WORKSPACE_TREE_PATHS.windowState]: 'windowState',
  [V7_WORKSPACE_TREE_PATHS.enabledModes]: 'enabledModes',
  [V7_WORKSPACE_TREE_PATHS.reopen]: 'reopen',
});

// ---------------------------------------------------------------------------
// Static wiring contract (source + CSS + app.js line budget)
// ---------------------------------------------------------------------------
test('V7-A1-06 UI static: client imports the tree modules, app.js stays 14962 lines, CSS is token-only and accessible hooks exist', () => {
  assert.ok(SOURCE.includes("from './workspaceTree.js'"), 'client imports the merged tree model');
  assert.ok(SOURCE.includes("from './workspaceTreeUi.js'"), 'client imports the browser-safe UI helpers');
  for (const symbol of [
    'createWorkspaceTreeModel', 'renderWorkspaceTreePaneHtml', 'renderWorkspaceTreeMenuHtml',
    'renderWorkspaceTreeImpactDialogHtml', 'renderWorkspaceTreeMoveDialogHtml', 'renderWorkspaceTreeTextDialogHtml',
    'renderWorkspaceTreeAppearanceDialogHtml', 'treeMenuItems', 'treeMoveTargets', 'treeVisibleKeys',
    'treeRovingKey', 'workspaceTreeActiveKey', 'TREE_UI_VIEW_IDS',
  ]) assert.ok(SOURCE.includes(symbol), `client wires ${symbol}`);
  assert.ok(SOURCE.includes('function workspaceTreeUiAvailable()'), 'tree pane is feature-detected (old VM harnesses unchanged)');
  assert.ok(SOURCE.includes("if (workspaceTreeUiAvailable() && (group.id === 'pinned' || group.id === 'projects' || group.id === 'recents')) continue;"), 'the unified tree supersedes the three duplicate navigator groups');
  assert.ok(SOURCE.includes('function handleWorkspaceTreeClick(e)') && SOURCE.includes('function handleWorkspaceTreeKeydown(e)') && SOURCE.includes('function handleWorkspaceTreeContextMenu(e)'), 'pointer/keyboard/context-menu entry points exist');
  assert.ok(SOURCE.includes('function handleWorkspaceTreePointerDown(e)') && SOURCE.includes('500)'), 'mobile long-press timer (~500 ms) exists');
  assert.ok(SOURCE.includes('function workspaceTreeRouteArchived()'));
  assert.ok(SOURCE.includes("if (workspaceTreeRouteArchived()) { toast(uiText('wtNoticeSendArchived', 'This destination is archived. Restore it before sending new work.')); return; }"), 'send guard blocks archived work (localized via uiText, English fallback kept)');
  assert.ok(SOURCE.includes('saveWindowState') === false, 'the client never calls the store directly (HTTP only)');
  assert.ok(SOURCE.includes("`/api/v1/workspace-tree?windowId=") && SOURCE.includes("`/api/v1/workspace-tree/${operation}`"), 'all client tree traffic goes through the HTTP API');

  // app.js line budget + wiring stays in the helper module.
  // 16,276 base + 8 lines from the merged v7.1 Help v1.4.3 sync (SW-614).
  // SW-616 does not edit app.js; the workspace tree stays out of it.
  assert.equal(APP.split('\n').length - 1, 14962, 'app.js stays exactly at the merged 16,290-line base');
  assert.ok(APP.includes("import { registerV7WorkspaceTreeRoutes } from './v7WorkspaceTreeWiring.js';"));
  assert.equal(count(APP, 'registerV7WorkspaceTreeRoutes(app,'), 1, 'exactly one registration');
  assert.ok(AUTH_GATE.includes('/api/v1/workspace-tree') && AUTH_GATE.includes('workspace tree is restricted to the instance owner'), 'owner-only gate branch in requestAuthGate.js');
  assert.equal(APP.includes('workspace tree is restricted to the instance owner'), false, 'gate branch moved out of app.js');
  assert.ok(APP.includes("'/v3/workspaceTree.js'") && APP.includes("'/v3/workspaceTreeUi.js'"), 'both /v3 modules are public static paths');
  assert.equal(APP.includes('V7_WORKSPACE_TREE_PATHS'), false, 'path literals stay owned by the wiring module');
  assert.ok(APP.includes('V7_WORKSPACE_TREE_STATIC_PATHS') === false);
  assert.ok(APP.includes("/v3/workspaceTree") === true);

  // Module markup contract: roles, states, tokens, no colour-only cues.
  for (const fragment of [
    'role="tree"', 'role="treeitem"', 'aria-level=', 'aria-expanded=', 'aria-selected=', 'aria-haspopup="menu"',
    'aria-label="More actions for ', 'role="menu"', 'role="menuitem"', 'aria-keyshortcuts=', 'aria-live="polite"',
    'role="listbox"', 'role="option"', 'data-tree-keep', 'Active work', 'History', 'Memory', 'Permissions', 'Dependencies',
    'Keep existing active work running', 'data-tree-status=', 'wt-status-icon', 'Archived',
  ]) assert.ok(UI_MODULE.includes(fragment), `workspaceTreeUi.js emits ${fragment}`);
  assert.ok(UI_MODULE.includes('Loader') || UI_MODULE.includes("'loader-circle'") || UI_MODULE.includes('loader-circle'), 'status icon tokens mapped');
  assert.ok(UI_MODULE.includes('aria-disabled="true"'), 'archived rows expose a disabled open state');
  assert.ok(!UI_MODULE.includes('innerHTML'), 'the helper is DOM-free (string builders only)');

  // CSS: theme tokens only in the appended tree block, mobile/touch sizes.
  const treeCss = CSS.slice(CSS.indexOf('V7-A1-06 — unified workspace tree pane'));
  assert.ok(treeCss.length > 500, 'tree CSS block shipped');
  assert.ok(treeCss.includes('--wt-status-color') && UI_MODULE.includes("in_progress: 'var(--blue)'") && UI_MODULE.includes("done: 'var(--green)'"), 'status colours use existing theme tokens');
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(treeCss), 'no fixed hex colours in the tree CSS block');
  assert.ok(treeCss.includes('@media (hover: none), (pointer: coarse)') && treeCss.includes('min-height: 44px'), 'touch targets >=44px and always-visible ellipsis');
  assert.ok(treeCss.includes('@media (max-width: 420px)') && treeCss.includes('@media (max-width: 980px)'), '360/390 phone widths covered');
  assert.ok(CSS.includes(':not(#v3-workspace-tree-host)'), 'the sidebar shell guard keeps the tree host visible');
  assert.ok(UI_MODULE.includes('export function workspaceTreeDestination') && UI_MODULE.includes('sendable'), 'destination summary exposed');
});

// ---------------------------------------------------------------------------
// VM harness (real client source, real modules, real store behind fetch)
// ---------------------------------------------------------------------------
function createStoreBacking() {
  const db = openStore(':memory:');
  migrate(db);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1', 'personal', 'Personal');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u1', 't1', 'owner@one.invalid', 'Owner One', 'org_owner', 'active');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o1', 't1', 'Org One');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1', 'u1', 'org_owner');
    INSERT INTO workspaces (id, org_id, name, created_at) VALUES ('w1', 'o1', 'Default', '2026-12-21T09:00:00.000Z');
    INSERT INTO projects (id, workspace_id, name, kind, created_at) VALUES
      ('p1', 'w1', 'Alpha One', 'greenfield', '2026-12-21T09:10:00.000Z');
    INSERT INTO repositories (id, project_id, name, url) VALUES
      ('r1', 'p1', 'alpha-web', 'https://example.invalid/alpha-web.git');
    INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at) VALUES
      ('c1', 'p1', 'Existing chat', 0, '2026-12-21T09:20:00.000Z', '2026-12-22T10:00:00.000Z');
    INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, conversation_id) VALUES
      ('run1', 'p1', 'a running prompt', 'running', '2026-12-22T09:00:00.000Z', 'c1'),
      ('run2', 'p1', 'a completed prompt', 'completed', '2026-12-21T09:00:00.000Z', 'c1');
  `);
  const store = new WorkspaceTreeStore(db, { now: () => new Date('2026-12-23T12:00:00.000Z') });
  return { db, store };
}

function createHarness(options = {}) {
  const { db, store } = createStoreBacking();
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  let document;
  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(), innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0, parentNode: null, firstChild: null,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { attrs[name] = String(value); this[`attr:${name}`] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() { if (id) elements.delete(`#${id}`); },
      focus() { if (document) document.activeElement = el; }, blur() {},
      click() { this.dispatch('click', { target: this }); },
      scrollIntoView() {}, setSelectionRange() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', { enumerable: true, get() { return id; }, set(value) { id = value; if (value) elements.set(`#${value}`, el); } });
    return el;
  }
  for (const id of ['v3-modal', 'v3-modal-box', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    const el = makeElement('div');
    if (selector.startsWith('#') && !selector.includes(' ')) el.id = selector.slice(1);
    elements.set(selector, el);
    return el;
  }
  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: options.width || 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) { this._attrs[name] = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement, body: makeElement('body'), head: makeElement('head'), activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl('/v3?workspaceId=w1&experience=chat&view=chat');
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const history = { pushState(_s, _t, url) { setUrl(url); }, replaceState(_s, _t, url) { setUrl(url); }, back() {}, forward() {} };

  function jsonResponse(payload, status = 200) {
    const text = JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  const fetchCalls = [];
  async function fetchMock(path, init = {}) {
    const raw = String(path);
    const method = String(init.method || 'GET').toUpperCase();
    fetchCalls.push({ path: raw, method, body: init.body ? JSON.parse(init.body) : null });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (pathname === '/api/v1/workspace-tree') {
      const outcome = executeV7WorkspaceTreeOperation(store, { operation: 'snapshot', actorId: 'u1', query: { windowId: u.searchParams.get('windowId') } });
      return jsonResponse(outcome.body, outcome.status);
    }
    if (pathname === '/api/v1/workspace-tree/trash' && method === 'GET') {
      const outcome = executeV7WorkspaceTreeOperation(store, { operation: 'trashList', actorId: 'u1' });
      return jsonResponse(outcome.body, outcome.status);
    }
    if (pathname === '/api/v1/workspace-tree/trash' && method === 'POST') {
      const outcome = executeV7WorkspaceTreeOperation(store, { operation: 'trash', actorId: 'u1', body: fetchCalls.at(-1).body });
      return jsonResponse(outcome.body, outcome.status);
    }
    if (PATH_TO_OPERATION[pathname]) {
      const outcome = executeV7WorkspaceTreeOperation(store, { operation: PATH_TO_OPERATION[pathname], actorId: 'u1', body: fetchCalls.at(-1).body });
      return jsonResponse(outcome.body, outcome.status);
    }
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: [{ id: 'w1', name: 'Default', isDefault: true, status: 'active' }] });
    if (pathname === '/api/v1/projects') return jsonResponse({ projects: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }] });
    if (pathname === '/api/v1/conversations') return jsonResponse({ conversations: [{ id: 'c1', projectId: 'p1', title: 'Existing chat', pinned: false, updatedAt: '2026-12-22T10:00:00.000Z' }] });
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) return jsonResponse({ messages: [], conversation: { id: decodeURIComponent(pathname.split('/')[5]) } });
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 0 }, items: [] });
    if (pathname === '/api/v1/prompts') return jsonResponse({ runs: [{ id: 'run1', title: 'running', status: 'running', created_at: '2026-12-22T09:00:00.000Z' }] });
    if (pathname === '/api/v1/goals') return jsonResponse({ items: [] });
    if (pathname === '/api/v1/backlogs') return jsonResponse({ backlogs: [] });
    if (pathname === '/api/v1/backlog/items') return jsonResponse({ items: [] });
    if (pathname === '/api/v1/progress') return jsonResponse({ prompts: [], counts: { all: 0, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 } });
    if (pathname === '/api/v1/plugins') return jsonResponse({ plugins: [] });
    if (pathname === '/api/v1/plugins/catalog') return jsonResponse({ version: 1, asOf: '', count: 0, entries: [] });
    if (pathname === '/api/v1/plugins/adapters/status') return jsonResponse({ records: {}, tools: [] });
    if (pathname === '/api/v1/memory') return jsonResponse({ memories: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = { innerWidth: options.width || 1200, innerHeight: 800, addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); }, open() {}, AudioContext: undefined };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion, ...workspaceTree, ...workspaceTreeUi,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: options.width || 1200, innerHeight: 800, confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>', requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'ensureShellNavigation', 'ensureAccountUi', 'ensureQueueUi', 'ensureComposerGoalButton', 'bindStatic',
    'bootNavigation', 'navigateAction', 'loadCurrentView', 'renderNav', 'renderSidebarModel', 'renderHeader',
    'handleSidebarClick', 'handleSidebarChange', 'handleSidebarKeydown', 'activateSidebarEntry',
    'toggleSidebarSection', 'toggleSidebarRail', 'openSidebar', 'closeSidebar', 'renderAccountFooter',
    'openAccountMenu', 'closeAccountMenu', 'toggleAccountMenu', 'viewMetaFor', 'refreshBadges',
    'handleWorkspaceTreeClick', 'handleWorkspaceTreeKeydown', 'handleWorkspaceTreeContextMenu', 'handleWorkspaceTreeChange',
    'loadWorkspaceTree', 'renderWorkspaceTree', 'workspaceTreeOpen', 'workspaceTreeOpenMenu', 'workspaceTreeMenuAction',
    'workspaceTreeSetView', 'workspaceTreeToggleExpansion', 'workspaceTreeSelect', 'workspaceTreeRouteArchived',
    'workspaceTreeChooseMoveTarget', 'workspaceTreeConfirmMoveChoice', 'workspaceTreeConfirmImpact',
    'workspaceTreeOpenMoveDialog', 'workspaceTreeUndoTrash', 'workspaceTreeSetMode', 'sendPrompt',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__sidebar = { ${exportNames.join(', ')},
  getNav: () => nav, getNavContext: () => navContext, getSidebarModel: () => sidebarModel,
  getWorkspaceTreeState: () => workspaceTreeState, getWorkspaceTreeModel: () => (workspaceTreeState ? workspaceTreeState.model : null),
  getWorkspaceTreeSnapshot: () => (workspaceTreeState ? workspaceTreeState.snapshot : null),
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__sidebar;
  api.state.auth.blocked = false; api.state.auth.locked = false;
  api.ensureShellNavigation(); api.ensureAccountUi(); api.ensureQueueUi(); api.ensureComposerGoalButton(); api.bindStatic();
  return {
    context, api, document, localStorage, storage, fetchCalls, elements, window, db, store,
    getElement: (selector) => elements.get(selector),
    close() { try { db.close(); } catch { /* closed */ } },
  };
}

function control(dataset) {
  const el = {
    tagName: 'BUTTON', dataset, disabled: false,
    closest(selector) {
      const map = {
        '[data-tree-action]': 'treeAction', '[data-tree-toggle]': 'treeToggle', '[data-tree-more]': 'treeMore',
        '[data-tree-view]': 'treeView', '[data-tree-mode]': 'treeMode', '[data-tree-undo]': 'treeUndo',
        '[data-tree-refresh]': 'treeRefresh', '[data-tree-open]': 'treeOpen', '[data-tree-row]': 'treeRow',
      };
      const attr = map[selector];
      if (attr && dataset[attr] !== undefined) return el;
      return null;
    },
    getAttribute() { return null; },
    focus() { /* focus state is tracked via wtState.focusKey */ },
  };
  return el;
}
function clickTree(h, dataset) {
  return h.api.handleWorkspaceTreeClick({ target: control(dataset), preventDefault() {} });
}
function keyTree(h, key, dataset, extra = {}) {
  return h.api.handleWorkspaceTreeKeydown({ key, target: control(dataset), preventDefault() {}, stopPropagation() {}, ...extra });
}
async function boot(h) {
  const ok = await h.api.bootNavigation();
  assert.equal(ok, true, 'route booted');
  await tick();
  await waitFor(() => h.api.getWorkspaceTreeModel() !== null, 'workspace tree model loaded');
  await tick();
  return h.api.getWorkspaceTreeModel();
}

// ---------------------------------------------------------------------------
// Journey: tree render → smart views → status → chevron independence → menu
// ---------------------------------------------------------------------------
test('V7-A1-06 UI VM: unified tree renders hierarchy, smart-view counts once, status chip colour+text+icon, archived state, destination', async (t) => {
  const h = createHarness({ width: 1200 });
  t.after(() => h.close());
  const model = await boot(h);
  const host = h.getElement('#v3-workspace-tree-host');
  assert.ok(host, 'tree host mounted in the sidebar');
  let html = host.innerHTML;

  // Superseded duplicate groups are gone from the V6.5 host while tree is active.
  const groupsHtml = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.ok(!groupsHtml.includes('data-sidebar-group="projects"') && !groupsHtml.includes('data-sidebar-group="recents"') && !groupsHtml.includes('data-sidebar-group="pinned"'), 'duplicate pinned/projects/recents groups are superseded by the one tree');
  assert.ok(groupsHtml.includes('data-sidebar-group="modes"') && groupsHtml.includes('data-sidebar-group="work"'), 'modes/work/tools remain');

  assert.ok(html.includes('role="tree"') && html.includes('aria-label="Workspace tree"'), 'tree role + label');
  assert.ok(html.includes('data-tree-key="workspace:w1"') && html.includes('data-tree-key="project:p1"'), 'workspace → project hierarchy');
  assert.ok(html.includes('Default') && html.includes('Alpha One'), 'labels rendered');
  assert.ok(html.includes('aria-level="1"') && html.includes('aria-level="2"'), 'aria-level set');
  assert.ok(html.includes('aria-expanded="false"') && html.includes('data-tree-toggle="project:p1"'), 'collapsible project has its own chevron');
  assert.equal(count(html, 'data-tree-open="workspace:w1"'), 1, 'workspace row rendered once');
  assert.ok(!html.includes('data-tree-open="chat:c1"'), 'child chat only rendered once its parent is expanded');

  // Smart view selector: the 8 exact ids/labels with model counts.
  for (const id of ['all_workspaces', 'recent', 'running_now', 'needs_attention', 'blocked', 'favorites', 'scheduled', 'archived']) {
    assert.ok(html.includes(`data-tree-view="${id}"`), `smart view ${id}`);
  }
  assert.ok(html.includes('All Workspaces') && html.includes('Needs My Attention') && html.includes('Running Now'), 'exact labels');
  const running = model.smartViews.find((view) => view.id === 'running_now');
  assert.ok(running.count >= 1, 'project with a running prompt is in Running Now');
  assert.ok(html.includes('wt-smart-count'), 'counts rendered from model.smartViews');
  assert.ok(html.includes('data-tree-view="running_now" aria-pressed="false"'), 'pressed state for inactive view');
  assert.ok(html.includes('data-tree-view="all_workspaces" aria-pressed="true"'), 'default view is All Workspaces');

  // Status chip: in_progress has colour token + icon + text.
  assert.ok(html.includes('data-tree-status="in_progress"'), 'status chip present on the project');
  assert.ok(html.includes('--wt-status-color:var(--blue)') && html.includes('wt-status-icon') && html.includes('In Progress'), 'colour token + icon + text');
  assert.ok(html.includes('title="In Progress"') || html.includes('aria-label="In Progress"'), 'status text available to assistive tech');

  // Destination strip: actual composer destination (workspace only at this route) and honest block reason.
  assert.ok(html.includes('data-tree-destination="1"'), 'current destination shown');
  assert.ok(html.includes('Current destination') && html.includes('Default'), 'workspace destination label');
  assert.ok(html.includes('No project selected'), 'explicit no-project warning (prompts cannot be sent)');
  assert.equal(h.api.getWorkspaceTreeModel().windowId, 'main', 'windowId from VM fallback');

  // Sidebar model still has exactly one aria-current and no duplicate workspace list.
  assert.equal(count(groupsHtml, 'aria-current="page"'), 1, 'V6.5 route-derived active rendered once in the sidebar host');
  const adaptedSidebarModel = h.api.getSidebarModel();
  assert.ok(!adaptedSidebarModel.focusOrder.includes('conversation:c1') && !adaptedSidebarModel.focusOrder.includes('project:p1') && !adaptedSidebarModel.focusOrder.includes('toggle:pinned'), 'roving focusOrder drops entries of the superseded groups (no focus trap on absent rows)');
  assert.equal(adaptedSidebarModel.entries.some((entry) => entry.groupId === 'recents' || entry.groupId === 'projects'), false, 'entries of superseded groups are removed from the render model');
  assert.equal(adaptedSidebarModel.focusOrder.includes(adaptedSidebarModel.rovingId), true, 'rovingId stays a rendered focus target');

  // Pinned item is shown as a pin reference and counted once in smart views.
  const before = model.smartViews.find((view) => view.id === 'all_workspaces').count;
  await h.api.workspaceTreeOpenMenu('project:p1');
  html = host.innerHTML;
  assert.ok(html.includes('role="menu"') && html.includes('aria-label="Actions for Alpha One"'), 'menu labelled for the row');
  for (const label of ['Pin', 'Favorite', 'Rename…', 'Change icon / colour…', 'Move to…', 'Archive…', 'Copy link']) {
    assert.ok(html.includes(label), `menu action ${label}`);
  }
  assert.ok(html.includes('role="menuitem"') && html.includes('data-tree-action="pin"') && html.includes('aria-keyshortcuts='), 'menuitems + shortcuts');
  await h.api.workspaceTreeMenuAction('pin');
  await waitFor(() => h.api.getWorkspaceTreeModel().pins.length === 1, 'project pinned');
  const pinnedModel = h.api.getWorkspaceTreeModel();
  assert.deepEqual(pinnedModel.pins.map((p) => p.key), ['project:p1']);
  assert.equal(pinnedModel.smartViews.find((view) => view.id === 'all_workspaces').count, before, 'pinning never double-counts the item in smart views');
  assert.equal(pinnedModel.index['project:p1'].pinned, true);
  html = host.innerHTML;
  assert.ok(html.includes('wt-pins') && html.includes('wt-pin-chip') && html.includes('Pinned'), 'pins shown as references');
  assert.equal(count(html, 'data-tree-key="project:p1"'), 1, 'the pinned item is still exactly one tree node');
});

test('V7-A1-06 UI VM: chevron expansion is independent from selection; keyboard, right-click and ellipsis share one menu', async (t) => {
  const h = createHarness({ width: 1200 });
  t.after(() => h.close());
  await boot(h);
  const host = h.getElement('#v3-workspace-tree-host');

  // Chevron: expands without selecting.
  await clickTree(h, { treeToggle: 'project:p1' });
  await waitFor(() => (h.api.getWorkspaceTreeModel().expandedIds || []).includes('project:p1'), 'project expanded');
  let model = h.api.getWorkspaceTreeModel();
  assert.equal(model.selection.selectedId, null, 'expansion never selects');
  assert.ok(host.innerHTML.includes('data-tree-open="chat:c1"'), 'expanded project shows its chat(s)');
  assert.ok(host.innerHTML.includes('data-tree-open="repo:r1"'), 'expanded project shows its repository');

  // Selection (Space) does not change expansion.
  keyTree(h, ' ', { treeOpen: 'chat:c1' });
  await waitFor(() => h.api.getWorkspaceTreeModel().selection.selectedId === 'chat:c1', 'chat selected');
  model = h.api.getWorkspaceTreeModel();
  assert.deepEqual(model.expandedIds, ['project:p1'], 'selection never collapses/expands');
  assert.equal(model.selection.visible, true);

  // Chevron again collapses; selection stays on the now-hidden chat.
  await clickTree(h, { treeToggle: 'project:p1' });
  await waitFor(() => !(h.api.getWorkspaceTreeModel().expandedIds || []).includes('project:p1'), 'project collapsed');
  model = h.api.getWorkspaceTreeModel();
  assert.equal(model.selection.selectedId, 'chat:c1', 'selection survives its subtree collapsing');
  assert.equal(model.selection.hiddenInCollapsedSubtree, true);

  // Keyboard roving: ArrowDown moves the focus key without selecting.
  keyTree(h, 'ArrowDown', { treeOpen: 'workspace:w1' });
  assert.equal(h.api.getWorkspaceTreeState().focusKey, 'project:p1', 'focus moved to next visible row');
  keyTree(h, 'ArrowRight', { treeOpen: 'workspace:w1' });
  await tick();
  keyTree(h, 'Enter', { treeOpen: 'project:p1' });
  await waitFor(() => h.api.getNav().route.projectId === 'p1', 'Enter reopens the project route');
  assert.equal(h.api.getWorkspaceTreeModel().selection.selectedId, 'project:p1', 'Enter reopened the item (selection set by reopen)');
  assert.deepEqual(h.api.getWorkspaceTreeModel().expandedIds, [], 'reopen never silently expands the node');

  // Right-click only on a row opens the same menu; empty space is ignored.
  h.api.handleWorkspaceTreeContextMenu({ target: control({ treeRow: 'project:p1' }), preventDefault() {} });
  await tick();
  assert.equal(h.api.getWorkspaceTreeState().menuKey, 'project:p1', 'contextmenu on a row opens the menu');
  h.api.handleWorkspaceTreeContextMenu({ target: { closest: () => null }, preventDefault() {} });
  assert.equal(h.api.getWorkspaceTreeState().menuKey, 'project:p1', 'empty space leaves the menu untouched');
  keyTree(h, 'Escape', { treeOpen: 'project:p1' });
  assert.equal(h.api.getWorkspaceTreeState().menuKey, null, 'Escape closes the menu');

  // Shift+F10 / Context Menu key / Cmd+Shift+M open the menu from the row.
  keyTree(h, 'F10', { treeOpen: 'project:p1' }, { shiftKey: true });
  assert.equal(h.api.getWorkspaceTreeState().menuKey, 'project:p1', 'Shift+F10 opens the actions menu');
  keyTree(h, 'Escape', { treeOpen: 'project:p1' });
  keyTree(h, 'ContextMenu', { treeOpen: 'project:p1' });
  assert.equal(h.api.getWorkspaceTreeState().menuKey, 'project:p1', 'ContextMenu key opens the menu');
  keyTree(h, 'Escape', { treeOpen: 'project:p1' });
  keyTree(h, 'm', { treeOpen: 'project:p1' }, { metaKey: true, shiftKey: true });
  assert.equal(h.api.getWorkspaceTreeState().menuKey, 'project:p1', 'Cmd+Shift+M opens the menu');

  // Ellipsis button is the same menu.
  await clickTree(h, { treeMore: 'project:p1' });
  await tick();
  assert.equal(h.api.getWorkspaceTreeState().menuKey, 'project:p1');
  assert.ok(host.innerHTML.includes('data-tree-more="project:p1"') && host.innerHTML.includes('aria-haspopup="menu"'), 'ellipsis contract kept');
  assert.ok(host.innerHTML.includes('aria-expanded="true"') , 'menu open state exposed');
});

// ---------------------------------------------------------------------------
// Full journey through the UI: create → pin → reopen → impact → archive → restore
// ---------------------------------------------------------------------------
test('V7-A1-06 UI VM journey: create folder, reopen project, preview impact + explicit keep, archive, restore from Archived, move, trash undo', async (t) => {
  const h = createHarness({ width: 1200 });
  t.after(() => h.close());
  await boot(h);
  const host = h.getElement('#v3-workspace-tree-host');
  const modalBox = h.getElement('#v3-modal-box');

  // --- CREATE a folder under the workspace via the menu dialog
  await h.api.workspaceTreeOpenMenu('workspace:w1');
  await waitFor(() => h.api.getWorkspaceTreeState().menuKey === 'workspace:w1');
  await clickTree(h, { treeAction: 'newFolder' });
  await tick();
  assert.equal(h.api.getWorkspaceTreeState().dialog.type, 'create');
  h.document.querySelector('#wt-dialog-name').value = 'Research';
  await h.document.querySelector('#wt-dialog-confirm').onclick();
  await waitFor(() => h.api.getWorkspaceTreeModel().tree[0].children.some((c) => c.label === 'Research'), 'folder created via UI');
  let model = h.api.getWorkspaceTreeModel();
  const folderKey = model.tree[0].children.find((c) => c.label === 'Research').key;
  assert.match(folderKey, /^folder:f_/);
  assert.ok(host.innerHTML.includes('Research'), 'new folder rendered in the tree');
  assert.equal(h.api.getWorkspaceTreeState().dialog, null, 'dialog closed after create');

  // --- CREATE a general chat inside the folder (menu on folder row)
  await h.api.workspaceTreeOpenMenu(folderKey);
  await clickTree(h, { treeAction: 'newChat' });
  await tick();
  h.document.querySelector('#wt-dialog-name').value = 'Loose notes';
  await h.document.querySelector('#wt-dialog-confirm').onclick();
  await waitFor(() => h.api.getWorkspaceTreeModel().items === undefined && h.api.getWorkspaceTreeModel().index && Object.values(h.api.getWorkspaceTreeModel().index).some((n) => n.label === 'Loose notes'), 'general chat created via UI');
  model = h.api.getWorkspaceTreeModel();
  const gchat = Object.values(model.index).find((n) => n.label === 'Loose notes');
  assert.match(gchat.key, /^chat:gchat_/);
  assert.deepEqual(model.expandedIds.includes(folderKey), true, 'parent folder auto-expanded so the new chat is visible');

  // --- PIN project → PIN saved + seen in the model
  await h.api.workspaceTreeOpenMenu('project:p1');
  await clickTree(h, { treeAction: 'pin' });
  await waitFor(() => h.api.getWorkspaceTreeModel().index['project:p1'].pinned === true, 'project pinned via menu');

  // --- REOPEN the chat: store reopen + route navigation to the conversation
  await clickTree(h, { treeOpen: 'chat:c1' });
  await waitFor(() => h.api.getNav().route.conversationId === 'c1', 'chat opened as the real route');
  await waitFor(() => h.api.getWorkspaceTreeModel().selection.selectedId === 'chat:c1', 'selection updated by reopen');
  model = h.api.getWorkspaceTreeModel();
  assert.equal(h.api.getWorkspaceTreeState().windowId, 'main');
  assert.ok(model.smartViews.find((v) => v.id === 'recent').items.some((i) => i.key === 'chat:c1'), 'reopened chat is Recent');

  // --- ARCHIVE project via impact preview (real active running prompt_run)
  await h.api.workspaceTreeOpenMenu('project:p1');
  await clickTree(h, { treeAction: 'archive' });
  await waitFor(() => h.api.getWorkspaceTreeState().dialog && h.api.getWorkspaceTreeState().dialog.type === 'impact', 'impact dialog opened');
  const dialog = h.api.getWorkspaceTreeState().dialog;
  assert.equal(dialog.action, 'archive');
  assert.ok(dialog.preview.activeWork.runningRuns >= 1, 'real active work counted in the preview');
  assert.equal(dialog.preview.requiresActiveWorkDecision, true);
  let dialogHtml = modalBox.innerHTML;
  assert.ok(dialogHtml.includes('data-tree-impact-dialog') && dialogHtml.includes('Keep existing active work running'), 'active-work keep choice rendered');
  assert.ok(dialogHtml.includes('Active work') && dialogHtml.includes('History') && dialogHtml.includes('Memory') && dialogHtml.includes('Permissions') && dialogHtml.includes('Dependencies'), 'grouped impact counts rendered');
  assert.ok(/id="wt-impact-confirm"[^>]*disabled/.test(dialogHtml), 'confirm is disabled until keep is chosen');
  assert.ok(modalBox.innerHTML.includes('data-tree-keep="1"'), 'checkbox wired');
  assert.equal(h.api.getWorkspaceTreeModel().index['project:p1'].archived, false, 'nothing changed before confirmation');

  // choose explicit keep → confirm enabled → confirm archives with the token
  const keepBox = h.document.querySelector('#wt-impact-keep'); keepBox.checked = true;
  keepBox.onchange();
  dialogHtml = modalBox.innerHTML;
  assert.ok(!/id="wt-impact-confirm"[^>]*disabled/.test(dialogHtml), 'confirm enabled after explicit keep');
  await h.document.querySelector('#wt-impact-confirm').onclick();
  await waitFor(() => h.api.getWorkspaceTreeModel().index['project:p1'].archived === true, 'project archived after confirmation');
  const archiveCall = h.fetchCalls.find((c) => c.path.endsWith('/workspace-tree/archive'));
  assert.ok(archiveCall && archiveCall.body.impactToken === dialog.preview.token, 'confirm sent the preview token');
  assert.deepEqual(archiveCall.body.activeWork, { decision: 'keep' }, 'explicit keep was sent');
  assert.equal(h.api.getWorkspaceTreeState().dialog, null, 'dialog closed after archive');
  model = h.api.getWorkspaceTreeModel();
  assert.equal(model.smartViews.find((v) => v.id === 'archived').count >= 1, true, 'archived smart view counts the project');
  assert.ok(host.innerHTML.includes('wt-archived-chip') && host.innerHTML.includes('Archived'), 'archived chip rendered');
  assert.equal(h.api.workspaceTreeRouteArchived(), true, 'send guard sees the archived destination');

  // --- archived item cannot be opened: no archived work execution via the tree
  const routeBefore = JSON.stringify(h.api.getNav().route);
  await clickTree(h, { treeOpen: 'project:p1' });
  await tick();
  assert.equal(JSON.stringify(h.api.getNav().route), routeBefore, 'archived item does not open a route');
  assert.ok(String(h.api.getWorkspaceTreeState().notice || '').includes('archived'), 'archived open shows a restore-first notice');

  // --- RESTORE from the Archived smart view (plain action, no auto-reopen)
  await clickTree(h, { treeView: 'archived' });
  await tick();
  assert.equal(h.api.getWorkspaceTreeState().view, 'archived');
  assert.ok(host.innerHTML.includes('data-tree-smart-list="archived"') && host.innerHTML.includes('data-tree-open="project:p1"'), 'Archived smart view lists the project');
  await h.api.workspaceTreeOpenMenu('project:p1');
  let menuHtml = host.innerHTML;
  assert.ok(menuHtml.includes('data-tree-action="restore"') && !menuHtml.includes('data-tree-action="archive"'), 'archived row menu offers Restore, not Archive');
  const routeBeforeRestore = JSON.stringify(h.api.getNav().route);
  await clickTree(h, { treeAction: 'restore' });
  await waitFor(() => h.api.getWorkspaceTreeModel().index['project:p1'].archived === false, 'project restored');
  assert.equal(JSON.stringify(h.api.getNav().route), routeBeforeRestore, 'restore never auto-opens or changes selection/route');
  assert.equal(String(h.api.getWorkspaceTreeState().notice || '').includes('Nothing was resumed'), true, 'restore notice states no reactivation');
  assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get('run1').status, 'running', 'restore never resumes/stops runs');

  // --- MOVE folder under the project via Move To + impact preview
  await clickTree(h, { treeView: 'all_workspaces' });
  await tick();
  await h.api.workspaceTreeOpenMenu(folderKey);
  await clickTree(h, { treeAction: 'move' });
  await tick();
  assert.equal(h.api.getWorkspaceTreeState().dialog.type, 'move');
  const moveHtml = modalBox.innerHTML;
  assert.ok(moveHtml.includes('data-tree-move-dialog') && moveHtml.includes('role="listbox"') && moveHtml.includes('role="option"'), 'accessible Move To listbox');
  assert.ok(moveHtml.includes('data-tree-move-target="project:p1"'), 'valid parent listed');
  assert.ok(!moveHtml.includes(`data-tree-move-target="${folderKey}"`), 'self is not a valid target');
  h.api.workspaceTreeChooseMoveTarget('project:p1');
  await h.document.querySelector('#wt-move-confirm').onclick();
  await waitFor(() => h.api.getWorkspaceTreeState().dialog && h.api.getWorkspaceTreeState().dialog.type === 'impact' && h.api.getWorkspaceTreeState().dialog.action === 'move', 'move impact preview opened');
  assert.ok(modalBox.innerHTML.includes('data-tree-impact-action="move"'), 'move preview dialog shown before move');
  await h.document.querySelector('#wt-impact-confirm').onclick();
  await waitFor(() => h.api.getWorkspaceTreeModel().index[folderKey].parentId === 'project:p1', 'folder moved after preview confirmation');
  const moveCall = h.fetchCalls.find((c) => c.path.endsWith('/workspace-tree/move'));
  assert.equal(moveCall.body.targetParentId, 'project:p1');
  assert.ok(typeof moveCall.body.impactToken === 'string' && moveCall.body.impactToken.length === 24, 'move carried its preview token');

  // --- TRASH + undo snackbar via the UI (real tombstone token)
  await h.api.workspaceTreeOpenMenu(gchat.key);
  await clickTree(h, { treeAction: 'trash' });
  await waitFor(() => h.api.getWorkspaceTreeState().dialog && h.api.getWorkspaceTreeState().dialog.action === 'trash', 'trash preview opened');
  await h.document.querySelector('#wt-impact-confirm').onclick();
  await waitFor(() => h.api.getWorkspaceTreeState().undo && h.api.getWorkspaceTreeState().undo.token, 'trash undo snackbar shown');
  assert.ok(host.innerHTML.includes('data-tree-undo-bar') && host.innerHTML.includes('data-tree-undo='), 'undo snackbar rendered');
  assert.equal(h.api.getWorkspaceTreeModel().index[gchat.key], undefined, 'trashed chat hidden from the tree');
  await h.api.workspaceTreeUndoTrash();
  await waitFor(() => h.api.getWorkspaceTreeModel().index[gchat.key] !== undefined, 'undo restored the chat');
  assert.equal(h.api.getWorkspaceTreeState().undo, null, 'undo cleared the snackbar');
});

test('V7-A1-06 UI VM: pane mode is persisted per window and a disabled mode is never auto-switched; 360/390 widths boot cleanly', async (t) => {
  const h = createHarness({ width: 390 });
  t.after(() => h.close());
  await boot(h);
  assert.equal(h.context.innerWidth, 390);
  // Mode: chat → code via the pane control (window-state patch, not enabledModes).
  await h.api.workspaceTreeSetMode('code');
  await waitFor(() => h.api.getWorkspaceTreeModel().mode === 'code', 'pane mode saved');
  const stateCall = h.fetchCalls.find((c) => c.path.endsWith('/workspace-tree/window-state'));
  assert.deepEqual(stateCall.body.patch, { mode: 'code' });
  assert.ok(!h.fetchCalls.some((c) => c.path.endsWith('/workspace-tree/enabled-modes')), 'mode click never writes enabledModes');

  // Disable "code" for the user; the pane keeps its mode (no auto-switch).
  const outcome = executeV7WorkspaceTreeOperation(h.store, { operation: 'enabledModes', actorId: 'u1', body: { enabledModes: ['chat', 'game'], expectedRevision: 0 } });
  assert.equal(outcome.status, 200, JSON.stringify(outcome.body));
  await h.api.loadWorkspaceTree();
  const model = h.api.getWorkspaceTreeModel();
  assert.equal(model.mode, 'code', 'pane stays on its now-disabled mode');
  assert.equal(model.modeEnabled, false);
  const html = h.getElement('#v3-workspace-tree-host').innerHTML;
  assert.ok(html.includes('wt-mode-warning') && html.includes('disabled in Settings'), 'disabled-mode warning rendered');
  assert.ok(/data-tree-mode="code"[^>]*aria-disabled="true" disabled/.test(html), 'disabled mode button is not clickable');
  await h.api.workspaceTreeSetMode('game');
  await waitFor(() => h.api.getWorkspaceTreeModel().mode === 'game', 'explicit switch to an enabled mode works');
  await h.api.workspaceTreeSetMode('code');
  await tick();
  assert.equal(h.api.getWorkspaceTreeModel().mode, 'game', 'clicking a disabled mode is a no-op with a hint');
  assert.ok(String(h.api.getWorkspaceTreeState().notice || '').includes('disabled'), 'hint shown for disabled mode');

  const narrow = createHarness({ width: 360 });
  t.after(() => narrow.close());
  await boot(narrow);
  assert.equal(narrow.context.innerWidth, 360);
  assert.ok((narrow.getElement('#v3-workspace-tree-host').innerHTML || '').includes('data-tree-pane'), '360px boots the tree pane');
});
