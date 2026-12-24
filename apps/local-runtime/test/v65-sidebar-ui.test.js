// V6.5 §7 unified sidebar UI (w74) — static wiring + a VM of the REAL
// v3-client.js source with the REAL sidebarModel.js / experienceRoute.js
// exports injected (only the import statements are stripped) and a mocked
// fetch boundary. No external browser / Playwright dependency.
//
// It proves: grouped sidebar rendered from the one model (exact IA, one
// aria-current), grouped actions routed through navigateAction, preference
// persistence + legacy collapse migration, drawer / keyboard / focus helpers,
// new view renderers + empty states, and the preserved w35/w47/w52/w61 chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

function count(haystack, needle) { return haystack.split(needle).length - 1; }
function sliceBetween(start, end) {
  const a = SOURCE.indexOf(start);
  assert.ok(a >= 0, `missing start: ${start}`);
  const b = SOURCE.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end after ${start}: ${end}`);
  return SOURCE.slice(a, b);
}

// ---------------------------------------------------------------------------
// Static wiring / integration contract
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI: client imports sidebarModel, registers every new view id and renders the grouped IA', () => {
  assert.ok(SOURCE.includes("from './sidebarModel.js'"), 'imports the merged pure sidebar model');
  for (const symbol of [
    'createSidebarModel', 'readSidebarPreferences', 'writeSidebarPreferences', 'toggleSidebarGroup',
    'setSidebarRailCollapsed', 'SIDEBAR_PREFERENCES_KEY', 'resolveSidebarKey', 'sidebarDrawerReducer',
    'createSidebarDrawerState', 'resolveSidebarDrawerFocus',
  ]) assert.ok(SOURCE.includes(symbol), `sidebarModel symbol wired: ${symbol}`);

  for (const view of sidebarModel.SIDEBAR_NEW_VIEW_IDS) {
    assert.ok(SOURCE.includes(`'${view}':`) || SOURCE.includes(`${view}:`), `VIEW_META registers ${view}`);
  }
  const loadCurrent = sliceBetween('async function loadCurrentView()', 'async function refreshBadges()');
  for (const loader of ['loadGoalsView()', 'loadQueueView()', 'loadKnowledgeView()', 'loadCodeFilesView()', 'loadCodeChangesView()', 'loadCodeTestsView()', 'loadGameSubView(state.view)']) {
    assert.ok(loadCurrent.includes(loader), `loadCurrentView renders the new view through ${loader}`);
  }
  assert.ok(SOURCE.includes('function loadGameSubView(view)'), 'Game Studio tabs have a renderer');
  for (const view of ['game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce']) {
    assert.ok(SOURCE.includes(`'${view}'`), `Game view branch/renderer for ${view}`);
  }
  assert.ok(SOURCE.includes("state.view === 'game' || (typeof state.view === 'string' && state.view.startsWith('game-'))"), 'Game tab actions reuse the existing w47/w68 game handlers');

  // One sidebar source: legacy strips are superseded and guarded, not extended.
  assert.ok(SOURCE.includes('function sidebarModelAvailable()'), 'module-absence guard for legacy VM tests');
  assert.ok(SOURCE.includes('if (sidebarModelAvailable()) ensureSidebarUi();'), 'ensureShellNavigation boots the grouped sidebar');
  assert.ok(SOURCE.includes('function renderSidebarGroupsHtml(model)'), 'group renderer is driven by the model groups');
  for (const legacy of ['renderPrimaryTabs', 'renderHeaderExperienceTabs', 'renderWorkspacePicker', 'renderProjectLists', 'renderConversationList', 'renderNav']) {
    assert.ok(SOURCE.includes(`function ${legacy}()`), `${legacy} remains for the legacy path`);
  }
  assert.ok(SOURCE.includes('if (!sidebarModelAvailable()) bindLegacySidebarStatic();'), 'legacy strip listeners only bind when the model is absent');
  assert.ok(SOURCE.includes('if (sidebarModelAvailable()) { renderSidebarModel(); return; }'), 'renderNav/renderConversationList render the one model');
  assert.ok(SOURCE.includes('function toggleSidebarRail()') && SOURCE.includes('function toggleSidebarSection(groupId)'), 'rail/section preference helpers are wired');
  assert.ok(SOURCE.includes('function handleSidebarKeydown(e)') && SOURCE.includes('function applySidebarFocusRequest()'), 'keyboard/focus helpers are wired');
  assert.ok(SOURCE.includes('function handleSidebarChange(e)') && SOURCE.includes('data-sidebar-select='), 'workspace/project selects dispatch option actions');
  assert.equal(count(SOURCE, "localStorage.setItem('shall.v3.collapsed'"), 1, 'the old collapse flag is only written by the legacy fallback branch');
  assert.ok(SOURCE.includes('else if (sidebarModelAvailable()) toggleSidebarRail();'), 'the new rail preference replaces the legacy collapse flag');
  assert.ok(SOURCE.includes("localStorage.removeItem('shall.v3.collapsed')"), 'legacy collapse flag is migrated once then removed');

  // CSS hooks for the grouped sidebar; no external assets, only v3 tokens.
  for (const sel of ['#v3-sidebar-groups', '.sidebar-entry', '.sidebar-group-toggle', '.sidebar-modes', '.sidebar-account', '#v3-app.auth-blocked #v3-sidebar-groups']) {
    assert.ok(CSS.includes(sel), `sidebar CSS ships ${sel}`);
  }
  const cssTail = CSS.slice(CSS.indexOf('V6.5 unified sidebar IA'));
  assert.ok(cssTail.includes('var(--') && !/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(cssTail), 'sidebar CSS uses theme tokens, no fixed colours');
  assert.ok(!cssTail.includes('url(') && !cssTail.includes('@import'), 'no external assets in sidebar CSS');
});

// ---------------------------------------------------------------------------
// VM harness — real client source, imports stripped, real modules injected
// ---------------------------------------------------------------------------
const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 500) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  let document;

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0, parentNode: null, firstChild: null,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value); this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() { if (id) { elements.delete(`#${id}`); } },
      focus() { if (document) document.activeElement = el; },
      blur() {},
      click() { this.dispatch('click', { target: this }); },
      scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) elements.set(`#${value}`, el); },
    });
    return el;
  }

  for (const id of ['v3-modal', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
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
    setAttribute(name, value) { this._attrs[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
    getAttribute(name) { if (name.startsWith('data-')) { const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()); if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel]; } return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null,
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
  setUrl(options.url || '/v3');

  const storage = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  // --- fixture data (explicit, project-scoped, deterministic) --------------
  const empty = Boolean(options.empty);
  const data = {
    workspaces: options.workspaces ?? [
      { id: 'w1', name: 'Alpha', isDefault: true, status: 'active' },
      { id: 'w2', name: 'Beta', isDefault: false, status: 'active' },
    ],
    projects: options.projects ?? {
      w1: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }, { id: 'p2', workspaceId: 'w1', name: 'Alpha Two' }],
      w2: [{ id: 'p3', workspaceId: 'w2', name: 'Beta One' }],
    },
    conversations: options.conversations ?? {
      p1: [
        { id: 'c1', projectId: 'p1', title: 'Pinned chat', pinned: true, updatedAt: '2026-12-20T10:00:00.000Z' },
        { id: 'c2', projectId: 'p1', title: 'Recent research', pinned: false, updatedAt: '2026-12-21T10:00:00.000Z' },
      ],
      p2: [],
    },
    goals: empty ? [] : [{ id: 'g1', title: 'Ship unified sidebar', state: 'active', objective: 'One sidebar from one route.', priority: 'high', progress: { percent: 40 }, acceptanceCriteria: [{ text: 'Grouped IA' }, { text: 'One active' }] }],
    runs: empty ? [] : [{ id: 'pr1', title: 'Fix sidebar overflow', status: 'running', prompt_text: 'Fix the sidebar overflow.', created_at: '2026-12-21T09:00:00.000Z' }],
    knowledge: empty ? [] : [{ id: 'k1', category: 'constraints', content: 'No production data in fixtures.', verification_status: 'unverified', updated_at: '2026-12-21T09:00:00.000Z', source_uri: 'docs/constraints.md' }],
    repositories: empty ? [] : [{ id: 'r1', project_id: 'p1', provider: 'github', name: 'shall-control-center', default_branch: 'main', local_path: '/tmp/shall-control-center' }],
    worktrees: empty ? [] : [{ id: 'wt1', repository_id: 'r1', branch: 'swarm/v65-sidebar-ui', path: '/tmp/wt-sidebar', state: 'active' }],
    readiness: empty ? { ready: false, reasons: [], metrics: { runsCompleted: 0, runsTotal: 0, acceptanceCriteria: { verified: 0, pending: 0, failed: 0, blocked: 0 } } }
      : { ready: false, reasons: ['One criterion is still pending.'], metrics: { runsCompleted: 1, runsTotal: 2, findingsVerified: 2, findingsOpen: 1, findingsAwaitingVerification: 1, acceptanceCriteria: { verified: 3, pending: 1, failed: 0, blocked: 0 } } },
    games: empty ? [] : [{ id: 'gm1', name: 'Lantern Meadow', status: 'draft', concept: 'An original lantern-lit meadow.', platforms: ['ios', 'android'], engine: 'godot', latestGdd: { version: 2, status: 'draft' }, gddVersionCount: 2 }],
  };

  function jsonResponse(payload, status = 200) {
    const text = JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  const fetchCalls = [];
  async function fetchMock(path) {
    const raw = String(path); fetchCalls.push(raw);
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: data.workspaces });
    if (pathname === '/api/v1/projects') return jsonResponse({ projects: data.projects[u.searchParams.get('workspaceId')] || [] });
    if (pathname === '/api/v1/conversations') return jsonResponse({ conversations: data.conversations[u.searchParams.get('projectId')] || [] });
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) return jsonResponse({ messages: [], conversation: { id: decodeURIComponent(pathname.split('/')[5]) } });
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 2 }, items: [] });
    if (pathname === '/api/v1/prompts') return jsonResponse({ runs: data.runs });
    if (pathname === '/api/v1/goals') {
      const scopedProject = u.searchParams.get('projectId');
      return jsonResponse({ items: (!scopedProject || scopedProject === 'p1') ? data.goals : [] });
    }
    if (pathname === '/api/v1/backlogs') return jsonResponse({ backlogs: [] });
    if (pathname === '/api/v1/backlog/items') return jsonResponse({ items: [] });
    if (pathname === '/api/v1/progress') return jsonResponse({ prompts: [], counts: { all: 0, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 } });
    if (pathname === '/api/v1/knowledge') return jsonResponse({ projectId: 'p1', records: data.knowledge });
    if (pathname === '/api/v1/projects/p1/repositories') return jsonResponse({ projectId: 'p1', repositories: data.repositories });
    if (pathname === '/api/v1/projects/p1/worktrees') return jsonResponse({ projectId: 'p1', worktrees: data.worktrees });
    if (pathname === '/api/v1/verification/readiness') return jsonResponse(data.readiness);
    if (pathname === '/api/v1/verification/runs') return jsonResponse({ runs: [] });
    if (pathname === '/api/v1/game-studio/games') return jsonResponse({ games: data.games });
    if (pathname === '/api/v1/game-studio/engines') return jsonResponse({ engines: [] });
    if (pathname === '/api/v1/game-studio/creative-providers') return jsonResponse({ providers: [] });
    if (pathname === '/api/v1/plugins') return jsonResponse({ plugins: [] });
    if (pathname === '/api/v1/plugins/catalog') return jsonResponse({ version: 1, asOf: '', count: 0, entries: [] });
    if (pathname === '/api/v1/plugins/adapters/status') return jsonResponse({ records: {}, tools: [] });
    if (pathname === '/api/v1/memory') return jsonResponse({ memories: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: options.width || 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: options.width || 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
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
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__sidebar = { ${exportNames.join(', ')},
  getNav: () => nav, getNavContext: () => navContext, getSidebarModel: () => sidebarModel,
  getSidebarPreferences: () => sidebarPreferences, getSidebarDrawer: () => sidebarDrawerState,
  getSidebarFocusId: () => sidebarFocusId, getSidebarOffsets: () => sidebarOffsets,
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__sidebar;
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  api.ensureShellNavigation();
  api.ensureAccountUi();
  api.ensureQueueUi();
  api.ensureComposerGoalButton();
  api.bindStatic();

  return {
    context, api, document, documentElement, localStorage, storage, fetchCalls, elements, window, windowListeners,
    getElement: (selector) => elements.get(selector),
    setWidth(width) { context.innerWidth = width; window.innerWidth = width; },
    setUrl,
  };
}

function control(dataset) {
  const el = {
    tagName: 'BUTTON', dataset,
    closest(selector) {
      if (selector === '[data-sidebar-conversation-menu]' && dataset.sidebarConversationMenu !== undefined) return el;
      if (selector === '[data-sidebar-more]' && dataset.sidebarMore !== undefined) return el;
      if (selector === '[data-sidebar-less]' && dataset.sidebarLess !== undefined) return el;
      if (selector === '[data-sidebar-toggle]' && dataset.sidebarToggle !== undefined) return el;
      if (selector === '[data-sidebar-id]' && dataset.sidebarId !== undefined) return el;
      return null;
    },
  };
  return el;
}
function clickSidebar(h, dataset) { h.api.handleSidebarClick({ target: control(dataset) }); }
function keyEvent(key, target) {
  return { key, target, prevented: 0, preventDefault() { this.prevented += 1; }, stopPropagation() {} };
}

const CODE_BOOT = '/v3?workspaceId=w1&experience=code&view=code&projectId=p1';

async function boot(h) {
  const ok = await h.api.bootNavigation();
  assert.equal(ok, true, 'route booted');
  await tick();
  return h.api.getSidebarModel();
}

// ---------------------------------------------------------------------------
// Grouped rendering from one model
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI VM: grouped sidebar renders the exact IA from sidebarModel with exactly one aria-current', async () => {
  const h = createHarness({ url: CODE_BOOT });
  const model = await boot(h);
  const host = h.getElement('#v3-sidebar-groups');
  assert.ok(host, 'grouped host exists');
  const html = host.innerHTML;

  // Group order: context → modes → quickActions → work → pinned → projects → recents → modeViews → tools.
  const order = ['context', 'modes', 'quickActions', 'work', 'pinned', 'projects', 'recents', 'modeViews', 'tools'];
  let last = -1;
  for (const id of order) {
    const at = html.indexOf(`data-sidebar-group="${id}"`);
    assert.ok(at > last, `group ${id} present in model order`);
    last = at;
  }
  // Brand + account are rendered by the existing shell chrome (side-head) and
  // the account footer, driven by the model (checked in the next assertions).
  assert.ok(!html.includes('data-sidebar-group="brand"'), 'brand stays in the existing side-head, not a duplicate link');
  assert.ok(!html.includes('data-sidebar-group="account"'), 'account footer is the separate #v3-sidebar-footer');

  for (const id of ['mode:chat', 'mode:code', 'mode:game', 'mode:marketplace']) assert.ok(html.includes(`data-sidebar-id="${id}"`), `mode ${id}`);
  assert.equal(count(html, 'data-sidebar-id="mode:'), 4, 'exactly Chat / Code / Game Studio / Marketplace');
  assert.ok(html.includes('>Chat<') && html.includes('>Code<') && html.includes('>Game Studio<') && html.includes('>Marketplace<'));
  assert.ok(html.includes('data-sidebar-command="newCodeTask"') && html.includes('Search code'), 'contextual Code quick actions');
  for (const id of ['work:goals', 'work:queue', 'work:backlog', 'work:progress', 'work:needsAction']) assert.ok(html.includes(`data-sidebar-id="${id}"`), `work ${id}`);
  assert.ok(html.includes('Needs action'), 'Needs action label is exact');
  for (const id of ['modeView:code-files', 'modeView:code-changes', 'modeView:code-tests']) assert.ok(html.includes(`data-sidebar-id="${id}"`), `code mode view ${id}`);
  assert.ok(!html.includes('modeView:game-gdd'), 'Game tabs are hidden while in Code');
  for (const id of ['tool:agents', 'tool:plugins', 'tool:automations', 'tool:knowledge', 'tool:artifacts']) assert.ok(html.includes(`data-sidebar-id="${id}"`), `tool ${id}`);
  for (const label of ['Agents &amp; Models', 'Plugins', 'Automations', 'Knowledge', 'Artifacts']) assert.ok(html.includes(label), `tool label ${label}`);

  // Scoped workspace/project pickers + options come from the model.
  assert.ok(html.includes('data-sidebar-select="context:workspace"') && html.includes('data-sidebar-select="context:project"'));
  assert.ok(html.includes('value="w1" selected') && html.includes('value="p1" selected'), 'current workspace/project are selected');
  assert.ok(html.includes('value="p2"'), 'project options are scoped to the workspace');
  assert.ok(!html.includes('value="p3"'), 'a foreign workspace project never leaks into the project options');
  const topProject = h.getElement('#v3-project-select');
  assert.ok(topProject && topProject.value === 'p1' && topProject.innerHTML.includes('value="p2"'), 'the existing topbar project select is still populated in model mode');

  // Pinned is excluded from recents; project entries are current.
  assert.equal(count(html, 'data-sidebar-id="conversation:c1"'), 1, 'pinned conversation appears once (not duplicated in recents)');
  assert.equal(count(html, 'data-sidebar-id="conversation:c2"'), 1, 'recent conversation appears once');
  assert.ok(html.includes('data-sidebar-id="project:p1"') && html.includes('data-sidebar-id="project:p2"'));
  assert.ok(html.includes('data-sidebar-id="project:p1"'), 'current project row present');
  assert.ok(!/data-sidebar-id="project:p1"[^>]*aria-current/.test(html), 'current project uses current, never aria-current');
  assert.ok(html.includes('data-sidebar-id="work:backlog"'), 'work entries present');

  // One route-derived active destination only.
  assert.equal(model.activeCount, 1, 'model has one active destination');
  assert.deepEqual(JSON.parse(JSON.stringify(model.activeIds)), ['mode:code']);
  assert.equal(model.activeId, 'mode:code');
  assert.equal(count(html, 'aria-current="page"'), 1, 'one aria-current in the entire sidebar host');
  assert.ok(/data-sidebar-id="mode:code"[^>]*aria-current="page"/.test(html), 'active is the Code mode entry');
  assert.equal(count(html, 'aria-current="page"'), 1);
  assert.ok(!/data-sidebar-id="mode:chat"[^>]*aria-current/.test(html), 'current (not active) mode chat has no aria-current');

  // Quiet counts: goals=1, queue=1 (running fixture), needsAction=0 at boot.
  assert.equal(model.counts.goals, 1);
  assert.equal(model.counts.queue, 1);
  assert.ok(/data-sidebar-id="work:goals"[^>]*>.*?sidebar-count[^>]*>1</.test(html), 'Goals shows its quiet count');
  h.api.state.actionCounts = 2; h.api.renderNav();
  assert.equal(h.api.getSidebarModel().counts.needsAction, 2);
  assert.ok(/data-sidebar-id="work:needsAction"[^>]*>.*?sidebar-count[^>]*>2</.test(h.getElement('#v3-sidebar-groups').innerHTML), 'Needs action badge follows the same model');

  // No legacy strip was rendered: the superseded containers stay empty.
  for (const legacy of ['#v3-primary-tabs', '#v3-nav', '#v3-projects', '#v3-conversations']) {
    const el = h.getElement(legacy);
    assert.ok(!el || !el.innerHTML.includes('aria-current'), `legacy strip ${legacy} is not rendered in model mode`);
  }
  assert.equal(h.getElement('#v3-bottom').hidden, true, 'mobile bottom duplicate is hidden');
  assert.ok(!h.elements.has('#v3-header-tabs'), 'no compact header duplicate strip is created');
  assert.ok(!h.elements.has('#v3-workspace-picker'), 'no second workspace picker is created');

  // Brand anchor + account button are driven from the model (existing chrome).
  const brandAnchor = h.document.querySelector('#v3-sidebar .brand');
  assert.equal(brandAnchor.getAttribute('data-sidebar-id'), 'brand');
  assert.equal(brandAnchor.getAttribute('href'), '/v3');
  assert.equal(brandAnchor.getAttribute('aria-label'), 'Shall Control Center');
  const account = model.entries.find((e) => e.id === 'account');
  assert.ok(account && account.kind === 'account' && account.action.type === 'openAccountMenu');
  const accountButton = h.getElement('#v3-account-button');
  assert.ok(accountButton, 'w47 account button is preserved');
  assert.equal(accountButton.getAttribute('data-sidebar-id'), 'account');
  assert.equal(accountButton.getAttribute('tabindex'), String(account.tabIndex));

  // Roving tab stop: exactly one tabindex=0 across the model-driven host.
  assert.equal(count(html, 'tabindex="0"'), 1, 'exactly one roving tab stop');
  assert.ok(/data-sidebar-id="mode:code"[^>]*tabindex="0"/.test(html));
});

// ---------------------------------------------------------------------------
// Navigation via the existing reducer, action and quick-action paths
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI VM: mode/work/conversation/project actions navigate via navigateAction and re-derive the model', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);

  // Mode click dispatches the model switchExperience action through navigateAction.
  clickSidebar(h, { sidebarId: 'mode:chat' });
  await waitFor(() => h.api.getNav().route.experience === 'chat', 'mode switch');
  await tick();
  assert.equal(h.api.getNav().route.view, 'chat');
  let model = h.api.getSidebarModel();
  assert.deepEqual(JSON.parse(JSON.stringify(model.activeIds)), ['mode:chat']);
  let html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(html, 'aria-current="page"'), 1, 'still one active after the mode switch');
  assert.ok(/data-sidebar-id="mode:chat"[^>]*aria-current="page"/.test(html));

  // Work row → view backlog; active moves to work:backlog (no duplicate active).
  await h.api.activateSidebarEntry('work:backlog');
  await tick();
  assert.equal(h.api.state.view, 'backlog');
  model = h.api.getSidebarModel();
  assert.deepEqual(JSON.parse(JSON.stringify(model.activeIds)), ['work:backlog']);
  html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(html, 'aria-current="page"'), 1);
  assert.ok(/data-sidebar-id="work:backlog"[^>]*aria-current="page"/.test(html));

  // Quick action: newChat uses the existing newChat() path (resets the conversation, focuses composer).
  await h.api.activateSidebarEntry('quick:new');
  await tick();
  assert.equal(h.api.state.view, 'chat');
  assert.equal(h.api.getNav().route.conversationId, null);

  // Tool view → knowledge, rendered by the new renderer (real fetch path).
  await h.api.activateSidebarEntry('tool:knowledge');
  await tick();
  assert.equal(h.api.state.view, 'knowledge');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('No production data in fixtures.'), 'knowledge view uses the new renderer');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.getSidebarModel().activeIds)), ['tool:knowledge']);

  // Conversation row → chat conversation; that row is the single active entry.
  await h.api.activateSidebarEntry('conversation:c2');
  await tick();
  assert.equal(h.api.getNav().route.conversationId, 'c2');
  assert.equal(h.api.getNav().route.experience, 'chat');
  model = h.api.getSidebarModel();
  assert.deepEqual(JSON.parse(JSON.stringify(model.activeIds)), ['conversation:c2']);
  html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(html, 'aria-current="page"'), 1);
  assert.ok(/data-sidebar-id="conversation:c2"[^>]*aria-current="page"/.test(html));
  assert.ok(!/data-sidebar-id="mode:chat"[^>]*aria-current/.test(html), 'current mode chat is not also aria-current');

  // Project select option → switchProject action, re-render selects the new project.
  const projectEntry = h.api.getSidebarModel().entries.find((e) => e.id === 'context:project');
  await h.api.handleSidebarChange({ target: { dataset: { sidebarSelect: 'context:project' }, value: 'p2' } });
  await tick();
  assert.equal(h.api.getNav().route.projectId, 'p2');
  assert.ok(h.getElement('#v3-sidebar-groups').innerHTML.includes('value="p2" selected'));
  assert.equal(h.getElement('#v3-project-select').value, 'p2', 'topbar project select follows the sidebar switch');
  assert.equal(h.api.getSidebarModel().counts.goals, 0, 'counts are re-read for the new project scope');
  assert.ok(projectEntry && projectEntry.options.some((o) => o.value === 'p2' && o.action.type === 'switchProject'));

  // Workspace select option → switchWorkspace action; projects reload for the new workspace.
  await h.api.handleSidebarChange({ target: { dataset: { sidebarSelect: 'context:workspace' }, value: 'w2' } });
  await tick();
  assert.equal(h.api.getNav().route.workspaceId, 'w2');
  html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.ok(html.includes('value="w2" selected'));
  assert.ok(html.includes('data-sidebar-id="project:p3"'), 'workspace switch reloads its explicit projects');
  assert.ok(!html.includes('data-sidebar-id="project:p1"'), 'old workspace projects are not kept');
  assert.equal(count(html, 'aria-current="page"'), 1, 'workspace switch leaves exactly one active destination');
});

// ---------------------------------------------------------------------------
// Preferences: collapse / rail persistence + legacy migration
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI VM: collapse preferences persist, drive roving focus, and migrate shall.v3.collapsed once', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  assert.equal(h.api.getSidebarPreferences().groups.work, true, 'default expanded');
  assert.equal(h.api.getSidebarPreferences().railCollapsed, false);

  clickSidebar(h, { sidebarToggle: 'work' });
  let prefs = h.api.getSidebarPreferences();
  assert.equal(prefs.groups.work, false, 'clicking the heading toggles the work group');
  assert.equal(h.api.getSidebarFocusId(), 'toggle:work', 'focus stays on the section heading');
  let stored = JSON.parse(h.storage.get('shall.v3.sidebar.preferences'));
  assert.equal(stored.version, 1); assert.equal(stored.groups.work, false);
  let html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.ok(/data-sidebar-toggle="work"[^>]*aria-expanded="false"/.test(html), 'heading reflects collapsed state');
  assert.ok(/id="sidebar-section-work"[^>]*hidden/.test(html), 'collapsed items stay in the model but hidden');
  assert.ok(/data-sidebar-id="work:backlog"[^>]*tabindex="-1"/.test(html), 'collapsed entries leave the tab order');
  assert.ok(!h.api.getSidebarModel().focusOrder.includes('work:backlog'), 'collapsed entries leave focusOrder');

  clickSidebar(h, { sidebarToggle: 'work' });
  assert.equal(h.api.getSidebarPreferences().groups.work, true);
  assert.ok(h.api.getSidebarModel().focusOrder.includes('work:backlog'));

  h.api.toggleSidebarRail();
  prefs = h.api.getSidebarPreferences();
  assert.equal(prefs.railCollapsed, true, 'rail preference persisted in the v1 JSON key');
  assert.equal(h.getElement('#v3-app').classList.contains('collapsed'), true, 'desktop .collapsed class follows model.rail');
  assert.equal(h.api.getSidebarModel().rail.collapsed, true);
  assert.equal(h.api.getSidebarModel().rail.showLabels, false);
  assert.ok(h.api.getSidebarModel().entries.every((entry) => entry.showLabel === false), 'model drives label visibility');
  assert.ok(h.storage.has('shall.v3.sidebar.preferences'));
  assert.ok(!h.storage.has('shall.v3.collapsed'), 'legacy flag is gone after migration');
  assert.ok((JSON.parse(h.storage.get('shall.v3.sidebar.preferences'))).railCollapsed === true);
  h.api.toggleSidebarRail();
  assert.equal(h.api.getSidebarPreferences().railCollapsed, false);

  // Migration: old key '1', new key absent → rail collapsed, then old key removed.
  const legacy = createHarness({ url: CODE_BOOT, storage: { 'shall.v3.collapsed': '1' } });
  assert.equal(legacy.api.getSidebarPreferences().railCollapsed, true, 'legacy collapse migrates to railCollapsed');
  assert.equal(legacy.storage.has('shall.v3.collapsed'), false, 'old key removed after migration');
  assert.equal(JSON.parse(legacy.storage.get('shall.v3.sidebar.preferences')).railCollapsed, true);
  await boot(legacy);
  assert.equal(legacy.getElement('#v3-app').classList.contains('collapsed'), true);
});

test('V6.5 sidebar UI VM: long recents window pages through the model list metadata (Show more)', async () => {
  const conversations = { p1: Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, projectId: 'p1', title: `Conversation ${i}`, updatedAt: `2026-12-${String(20 - (i % 20)).padStart(2, '0')}T10:00:${String(i).padStart(2, '0')}.000Z` })) };
  const h = createHarness({ url: CODE_BOOT, conversations });
  await boot(h);
  let html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(html, 'data-sidebar-id="conversation:'), 20, 'recents are windowed to the model default limit');
  assert.ok(html.includes('data-sidebar-more="recents"'), 'a Show more control is rendered from group.list.nextOffset');
  assert.equal(h.api.getSidebarOffsets().recents, 0);
  clickSidebar(h, { sidebarMore: 'recents' });
  await tick();
  assert.equal(h.api.getSidebarOffsets().recents, 20, 'Show more advances to the model nextOffset');
  html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(html, 'data-sidebar-id="conversation:'), 5, 'the second page renders the remaining rows');
  assert.ok(html.includes('data-sidebar-less="recents"'), 'a Show earlier control appears on a later page');
  assert.ok(!html.includes('data-sidebar-more="recents"'), 'no Show more past the end');
  clickSidebar(h, { sidebarLess: 'recents' });
  await tick();
  assert.equal(h.api.getSidebarOffsets().recents, 0);
  assert.equal(count(h.getElement('#v3-sidebar-groups').innerHTML, 'data-sidebar-id="conversation:'), 20);
});

test('V6.5 sidebar UI VM: clicking the current mode in a shared panel returns to its home view (w68 activatePrimaryTab behaviour)', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h.api.state.view, 'settings');
  assert.equal(h.api.state.primaryTab, 'code');
  assert.equal(h.api.getSidebarModel().activeCount, 0, 'settings is outside the sidebar IA: no invented active entry');
  assert.equal(count(h.getElement('#v3-sidebar-groups').innerHTML, 'aria-current="page"'), 0);

  await h.api.activateSidebarEntry('mode:code');
  await tick();
  assert.equal(h.api.state.view, 'code', 'the current-mode click leaves the shared panel');
  assert.equal(h.api.state.primaryTab, 'code');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.getSidebarModel().activeIds)), ['mode:code']);
});

// ---------------------------------------------------------------------------
// Mobile drawer + keyboard roving + focus return
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI VM: mobile drawer state machine, Escape handling and focus return work through the model helpers', async () => {
  const h = createHarness({ url: CODE_BOOT, width: 390 });
  await boot(h);
  assert.equal(h.api.getSidebarModel().drawer.viewport, 'mobile');
  assert.equal(h.api.getSidebarModel().drawer.open, false);
  assert.equal(h.api.getSidebarModel().rail.collapsed, false, 'mobile ignores the rail preference');
  assert.equal(h.api.getSidebarModel().drawer.trigger.ariaExpanded, 'false');

  h.api.openSidebar();
  let drawer = h.api.getSidebarDrawer();
  assert.equal(drawer.open, true);
  let model = h.api.getSidebarModel();
  assert.equal(model.drawer.open, true);
  assert.equal(model.drawer.modal, true);
  assert.equal(model.drawer.trapFocus, true);
  assert.equal(model.drawer.mainInert, true);
  assert.equal(h.getElement('#v3-app').classList.contains('sidebar-open'), true);
  assert.equal(h.getElement('#v3-scrim').hidden, false);
  assert.ok(h.getElement('#v3-main').hasAttribute('inert'), 'main is inert while the modal drawer is open');
  assert.equal(h.api.getSidebarModel().drawer.trigger.ariaExpanded, 'true');
  assert.equal(h.api.getSidebarModel().drawer.trigger.ariaLabel, 'Close navigation');
  assert.equal(h.document.body.style.overflow, 'hidden');

  h.api.closeSidebar('dismiss');
  drawer = h.api.getSidebarDrawer();
  assert.equal(drawer.open, false);
  assert.equal(drawer.focusRequest, null, 'focus request is consumed once');
  assert.equal(h.getElement('#v3-app').classList.contains('sidebar-open'), false);
  assert.equal(h.getElement('#v3-scrim').hidden, true);
  assert.ok(!h.getElement('#v3-main').hasAttribute('inert'));
  assert.equal(h.document.activeElement && h.document.activeElement.id, 'v3-menu', 'dismiss returns focus to the drawer trigger');

  // Escape inside an open drawer dismisses it (keyboard helper).
  h.api.openSidebar();
  assert.equal(h.api.getSidebarDrawer().open, true);
  h.api.handleSidebarKeydown(keyEvent('Escape', { tagName: 'BUTTON', dataset: { sidebarId: 'mode:code' } }));
  assert.equal(h.api.getSidebarDrawer().open, false, 'Escape closes the mobile drawer');
  assert.equal(h.document.activeElement && h.document.activeElement.id, 'v3-menu');
});

test('V6.5 sidebar UI VM: roving Arrow/Home/End navigation follows focusOrder and only one tab stop is set', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  const model = h.api.getSidebarModel();
  assert.ok(model.focusOrder.indexOf('mode:code') < model.focusOrder.indexOf('mode:game'));

  const down = keyEvent('ArrowDown', { tagName: 'BUTTON', dataset: { sidebarId: 'mode:code' } });
  h.api.handleSidebarKeydown(down);
  assert.equal(down.prevented, 1);
  assert.equal(h.api.getSidebarFocusId(), model.focusOrder[model.focusOrder.indexOf('mode:code') + 1] || model.focusOrder[0], 'ArrowDown moves to the next focus target');

  const up = keyEvent('ArrowUp', { tagName: 'BUTTON', dataset: { sidebarId: 'mode:code' } });
  h.api.handleSidebarKeydown(up);
  assert.equal(h.api.getSidebarFocusId(), model.focusOrder[model.focusOrder.indexOf('mode:code') - 1], 'ArrowUp moves to the previous target');

  const home = keyEvent('Home', { tagName: 'BUTTON', dataset: { sidebarId: 'mode:code' } });
  h.api.handleSidebarKeydown(home);
  assert.equal(h.api.getSidebarFocusId(), model.focusOrder[0], 'Home jumps to the first target');
  const end = keyEvent('End', { tagName: 'BUTTON', dataset: { sidebarId: 'mode:code' } });
  h.api.handleSidebarKeydown(end);
  assert.equal(h.api.getSidebarFocusId(), model.focusOrder[model.focusOrder.length - 1], 'End jumps to the last target');

  // ArrowLeft/Right collapse/expand the group and keep focus on its heading.
  const left = keyEvent('ArrowLeft', { tagName: 'BUTTON', dataset: { sidebarToggle: 'work' } });
  h.api.handleSidebarKeydown(left);
  assert.equal(h.api.getSidebarPreferences().groups.work, false, 'ArrowLeft on an expanded heading collapses it');
  assert.equal(h.api.getSidebarFocusId(), 'toggle:work');
  const right = keyEvent('ArrowRight', { tagName: 'BUTTON', dataset: { sidebarToggle: 'work' } });
  h.api.handleSidebarKeydown(right);
  assert.equal(h.api.getSidebarPreferences().groups.work, true, 'ArrowRight on a collapsed heading expands it');
  const into = keyEvent('ArrowRight', { tagName: 'BUTTON', dataset: { sidebarToggle: 'work' } });
  h.api.handleSidebarKeydown(into);
  assert.equal(h.api.getSidebarFocusId(), 'work:goals', 'ArrowRight on an expanded heading moves to its first child');

  // Selects keep their native keyboard handling.
  const selectEvent = keyEvent('ArrowDown', { tagName: 'SELECT', dataset: { sidebarSelect: 'context:project' } });
  h.api.handleSidebarKeydown(selectEvent);
  assert.equal(selectEvent.prevented, 0, 'native select keys are not hijacked');

  // Desktop has no dismiss behaviour from Escape.
  const esc = keyEvent('Escape', { tagName: 'BUTTON', dataset: { sidebarId: 'mode:code' } });
  h.api.handleSidebarKeydown(esc);
  assert.equal(esc.prevented, 0, 'Escape is only consumed when a mobile drawer is open');
  assert.equal(h.api.getSidebarDrawer().open, false);

  const html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(html, 'tabindex="0"'), 1, 'roving tab index still has exactly one stop after keyboard navigation');
});

// ---------------------------------------------------------------------------
// New view renderers + honest empty states
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI VM: Goals, Queue, Knowledge, Code views and Game tabs render real data and empty states', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);

  await h.api.activateSidebarEntry('work:goals'); await tick();
  let view = h.getElement('#v3-view').innerHTML;
  assert.equal(h.api.state.view, 'goals');
  assert.ok(view.includes('Ship unified sidebar') && view.includes('data-goal-new') && view.includes('data-goal-open="g1"'), 'Goals renders the goal + create/open actions');
  assert.ok(view.includes('acceptance criteria'));

  await h.api.activateSidebarEntry('work:queue'); await tick();
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('Fix sidebar overflow') && view.includes('data-open-progress="pr1"'), 'Queue renders the active prompt with a progress link');
  assert.ok(view.includes('1 running'), 'queue counts are shown');

  await h.api.activateSidebarEntry('modeView:code-files'); await tick();
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('shall-control-center') && view.includes('/tmp/shall-control-center') && view.includes('swarm/v65-sidebar-ui'), 'Files shows linked repositories + worktrees');
  assert.ok(h.fetchCalls.some((u) => u.includes('/api/v1/projects/p1/repositories')), 'repository route called');

  await h.api.activateSidebarEntry('modeView:code-changes'); await tick();
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('Fix sidebar overflow') && view.includes('data-open-progress="pr1"'), 'Changes lists prompt-linked evidence');
  assert.ok(view.includes('Prompt-linked change evidence for this project'));

  await h.api.activateSidebarEntry('modeView:code-tests'); await tick();
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('Tests') && view.includes('Acceptance criteria') && view.includes('3 verified'), 'Tests shows recorded verification readiness');
  assert.ok(view.includes('data-view="verify"'));

  // Game Studio tabs only exist in the Game Studio mode.
  await h.api.activateSidebarEntry('mode:game'); await tick();
  assert.equal(h.api.getNav().route.experience, 'game');
  let html = h.getElement('#v3-sidebar-groups').innerHTML;
  for (const id of ['game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce']) {
    assert.ok(html.includes(`data-sidebar-id="modeView:${id}"`), `Game tab ${id} exists in Game Studio mode`);
  }
  assert.ok(!html.includes('modeView:code-files'), 'Code views are hidden while in Game Studio');

  await h.api.activateSidebarEntry('modeView:game-gdd'); await tick();
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('Lantern Meadow') && view.includes('data-game-gdd="gm1"') && view.includes('New GDD draft'), 'GDD tab reuses the existing game modal actions');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.getSidebarModel().activeIds)), ['modeView:game-gdd']);
  assert.equal(count(h.getElement('#v3-sidebar-groups').innerHTML, 'aria-current="page"'), 1);

  await h.api.activateSidebarEntry('modeView:game-play'); await tick();
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('data-game-play="gm1"') && view.includes('Open reference slice'), 'Play tab offers the play action + reference slice link');
  await h.api.activateSidebarEntry('modeView:game-builds'); await tick();
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-game-builds="gm1"'));
  await h.api.activateSidebarEntry('modeView:game-assets'); await tick();
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-game-studios="gm1"'));
  await h.api.activateSidebarEntry('modeView:game-workforce'); await tick();
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-game-workforce="gm1"'));
  await h.api.activateSidebarEntry('modeView:game-overview'); await tick();
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-game-open="gm1"'));

  // Empty states — same IA views with empty runtime data.
  const e = createHarness({ url: CODE_BOOT, empty: true });
  await boot(e);
  await e.api.activateSidebarEntry('work:goals'); await tick();
  assert.ok(e.getElement('#v3-view').innerHTML.includes('No goals yet'), 'Goals empty state');
  await e.api.activateSidebarEntry('work:queue'); await tick();
  assert.ok(e.getElement('#v3-view').innerHTML.includes('Nothing in the queue'), 'Queue empty state');
  await e.api.activateSidebarEntry('tool:knowledge'); await tick();
  assert.ok(e.getElement('#v3-view').innerHTML.includes('No knowledge records yet'), 'Knowledge empty state');
  await e.api.activateSidebarEntry('modeView:code-files'); await tick();
  assert.ok(e.getElement('#v3-view').innerHTML.includes('No linked repositories'), 'Files empty state');
  await e.api.activateSidebarEntry('modeView:code-tests'); await tick();
  assert.ok(e.getElement('#v3-view').innerHTML.includes('No verification runs yet'), 'Tests empty state');
  await e.api.activateSidebarEntry('mode:game'); await tick();
  await e.api.activateSidebarEntry('modeView:game-gdd'); await tick();
  assert.ok(e.getElement('#v3-view').innerHTML.includes('No game projects yet'), 'Game tab empty state');
});

// ---------------------------------------------------------------------------
// Preserved chrome: w47 account menu/lock, w52 queue/goals tray, w61 quick controls
// ---------------------------------------------------------------------------
test('V6.5 sidebar UI VM: w47 account footer/menu and w52/w61 surfaces are preserved around the new sidebar', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);

  // The unified sidebar never removed the existing brand-row quick controls or queue UI.
  assert.ok(SOURCE.includes('id="v3-quick-controls"') || SOURCE.includes("querySelector('#v3-quick-controls')"), 'w61 quick controls survive in the shell');
  assert.ok(h.elements.has('#v3-queue-ui'), 'w52 queue UI host is still ensured');
  assert.ok(h.elements.has('#v3-goal-button'), 'w52 goal button host is still ensured');

  // w47 account state drives the footer; the account model entry opens its menu.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { name: 'Ada Lovelace', email: 'ada@example.com', method: 'google' };
  h.api.state.auth.blocked = false; h.api.state.auth.locked = false;
  h.api.renderAccountFooter();
  const accountButton = h.getElement('#v3-account-button');
  assert.ok(accountButton.innerHTML.includes('Ada Lovelace'), 'w47 footer still renders the verified account name');
  assert.equal(h.api.getSidebarModel().entries.find((e) => e.id === 'account').kind, 'account');
  h.api.renderSidebarModel();
  assert.equal(accountButton.getAttribute('data-sidebar-id'), 'account');

  await h.api.activateSidebarEntry('account');
  assert.equal(h.api.state.auth.menuOpen, true, 'account model entry opens the existing w47 menu');
  const menu = h.getElement('#v3-account-menu');
  assert.ok(menu && menu.innerHTML.includes('Lock Vanthor') && menu.innerHTML.includes('Sign out'), 'w47 menu content is intact');
  h.api.closeAccountMenu();
  assert.equal(h.api.state.auth.menuOpen, false);

  // Locking still replaces the workspace with the lock screen (app inert/aria-hidden).
  h.api.state.auth.locked = true; h.api.state.auth.lockMode = 'local';
  h.api.renderAccountFooter();
  assert.ok(h.elements.has('#v3-account-button'));
  assert.ok(accountButton.innerHTML.includes('Locked') || accountButton.getAttribute('aria-label').includes('locked'), 'locked footer is neutral and honest');
  h.api.state.auth.locked = false;
});

// ---------------------------------------------------------------------------
// w701 — Marketplace quick actions and the two independent sidebar composites
// ---------------------------------------------------------------------------
test('w701 sidebar UI VM: marketplace quick actions open the existing favorites, providers and register surfaces', async () => {
  const MARKETPLACE_BOOT = '/v3?workspaceId=w1&experience=marketplace&view=marketplace&projectId=p1';
  const h = createHarness({ url: MARKETPLACE_BOOT });
  await boot(h);

  let html = h.getElement('#v3-sidebar-groups').innerHTML;
  for (const id of ['quick:register', 'quick:favorites', 'quick:providers']) assert.ok(html.includes(`data-sidebar-id="${id}"`), `renders ${id}`);
  for (const label of ['Register asset', 'Favorites', 'Providers']) {
    assert.ok(html.includes(`aria-label="${label}"`) && html.includes(`title="${label}"`), `${label} labels its aria/tooltip`);
  }
  assert.ok(html.includes('data-sidebar-command="openMarketplaceRegister"'));
  assert.ok(html.includes('data-sidebar-command="openMarketplaceFavorites"'));
  assert.ok(html.includes('data-sidebar-command="openMarketplaceProviders"'));
  assert.ok(!html.includes('data-sidebar-id="quick:new"') && !html.includes('data-sidebar-id="quick:search"'), 'Chat quick actions do not leak into Marketplace');
  assert.ok(!html.includes('New chat') && !html.includes('Search chats'));
  assert.equal(count(html, 'class="sidebar-shortcut"'), 0, 'Marketplace advertises no colliding keycap shortcuts');

  // Existing in-view states: favorites (marketplaceFavOnly), providers
  // (marketplaceProvidersView) and the existing register form on the main view.
  h.api.state.marketplaceCollectionsView = true;
  h.api.state.marketplaceCollectionId = 'col1';
  const callsBeforeFavorites = h.fetchCalls.length;
  await h.api.activateSidebarEntry('quick:favorites');
  await tick();
  assert.equal(h.api.state.view, 'marketplace');
  assert.equal(h.api.state.marketplaceFavOnly, true);
  assert.equal(h.api.state.marketplaceProvidersView, false);
  assert.equal(h.api.state.marketplaceCollectionsView, false, 'deep collection state is cleared');
  assert.equal(h.api.state.marketplaceCollectionId, null);
  assert.ok(h.fetchCalls.slice(callsBeforeFavorites).some((call) => call.startsWith('/api/v1/marketplace/favorites')), 'loads the real favorites endpoint');
  let view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('data-marketplace-fav-view="all"') && view.includes('>All assets<'), 'renders the existing favorites view state');

  const callsBeforeProviders = h.fetchCalls.length;
  await h.api.activateSidebarEntry('quick:providers');
  await tick();
  assert.equal(h.api.state.view, 'marketplace');
  assert.equal(h.api.state.marketplaceProvidersView, true);
  assert.equal(h.api.state.marketplaceFavOnly, false);
  assert.equal(h.api.state.marketplaceCollectionsView, false);
  assert.equal(h.api.state.marketplaceCollectionId, null);
  assert.ok(h.fetchCalls.slice(callsBeforeProviders).some((call) => call.startsWith('/api/v1/marketplace/providers')), 'loads the real providers endpoint');
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('<h2>Providers</h2>') && view.includes('data-marketplace-providers-view="0"'), 'renders the existing providers view');

  await h.api.activateSidebarEntry('quick:register');
  await tick();
  assert.equal(h.api.state.view, 'marketplace');
  assert.equal(h.api.state.marketplaceProvidersView, false, 'register lands on the main Marketplace view');
  assert.equal(h.api.state.marketplaceFavOnly, false);
  view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('id="v3-marketplace-register-form"'), 'the existing register form stays the destination');
  assert.ok(view.includes('id="v3-marketplace-register-name"'), 'register focuses the existing name field');
  assert.equal(h.document.activeElement && h.document.activeElement.id, 'v3-marketplace-register-name', 'register quick action focuses the real field');

  // Leaving Marketplace restores Chat's own quick actions (no marketplace residue).
  await h.api.activateSidebarEntry('mode:chat');
  await waitFor(() => h.api.state.view === 'chat', 'Chat route after Marketplace');
  await tick();
  html = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.ok(html.includes('data-sidebar-id="quick:new"') && html.includes('data-sidebar-id="quick:search"'));
  assert.ok(!html.includes('data-sidebar-id="quick:register"'));
});

test('w701 sidebar UI VM: mobile marketplace quick actions close the modal drawer before focusing the existing register field', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=marketplace&view=marketplace&projectId=p1', width: 390 });
  await boot(h);
  assert.equal(h.api.getSidebarModel().drawer.open, false);
  h.api.openSidebar();
  assert.equal(h.api.getSidebarDrawer().open, true);
  assert.ok(h.getElement('#v3-main').hasAttribute('inert'), 'main is inert while the mobile drawer is open');

  await h.api.activateSidebarEntry('quick:providers');
  await tick();
  assert.equal(h.api.getSidebarDrawer().open, false, 'a same-route marketplace quick action closes the drawer');
  assert.equal(h.getElement('#v3-app').classList.contains('sidebar-open'), false);
  assert.ok(!h.getElement('#v3-main').hasAttribute('inert'), 'main is interactive for the chosen marketplace view');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('<h2>Providers</h2>'));

  h.api.openSidebar();
  await tick();
  await h.api.activateSidebarEntry('quick:register');
  await tick();
  assert.equal(h.api.getSidebarDrawer().open, false, 'register closes the drawer first');
  assert.ok(!h.getElement('#v3-main').hasAttribute('inert'));
  assert.equal(h.document.activeElement && h.document.activeElement.id, 'v3-marketplace-register-name', 'the register field can receive focus after the drawer closes');
});

test('w701 sidebar roving wiring: model controls carry one scope marker; the workspace tree is never swept by applySidebarRoving', () => {
  const renderEntry = sliceBetween('function renderSidebarEntryHtml(entry) {', 'function renderSidebarContextHtml(group) {');
  assert.ok(renderEntry.includes('data-sidebar-roving="1"'), 'model entry buttons are in the sidebar roving scope');
  const renderContext = sliceBetween('function renderSidebarContextHtml(group) {', 'function renderSidebarModesHtml(group) {');
  assert.ok(renderContext.includes('data-sidebar-roving="1"'), 'context selects are in the sidebar roving scope');
  const renderSection = sliceBetween('function renderSidebarSectionHtml(group) {', 'function renderSidebarGroupsHtml(model) {');
  assert.ok(renderSection.includes('data-sidebar-roving="1"'), 'group toggles are in the sidebar roving scope');
  const syncChrome = sliceBetween('function syncSidebarChrome(model) {', 'function workspaceTreeAdaptSidebarModel(model) {');
  assert.equal(count(syncChrome, "setAttribute('data-sidebar-roving', '1')"), 2, 'brand and account carry the scope marker');
  const applyRoving = sliceBetween('function applySidebarRoving(focusId) {', 'function sidebarAvailableFocusIds() {');
  assert.ok(applyRoving.includes("$$('#v3-sidebar [data-sidebar-roving]')"), 'roving only updates the sidebar-model controls');
  assert.ok(!/querySelectorAll\([^)]*data-tree/.test(applyRoving) && !/\$\$\('[^']*data-tree/.test(applyRoving), 'roving never selects the workspace tree rows');
  assert.ok(!applyRoving.includes('[data-sidebar-id],') && !applyRoving.includes('[data-sidebar-toggle],'), 'roving does not use the broad sidebar selector');

  const matrix = readFileSync(new URL('./v65-a11y-matrix.test.js', import.meta.url), 'utf8');
  assert.ok(matrix.includes("'#v3-sidebar [data-sidebar-roving][tabindex=\"0\"]'"), 'matrix counts the sidebar roving scope explicitly');
  assert.ok(matrix.includes("'#v3-sidebar [data-tree-pane] [data-tree-row-target][tabindex=\"0\"]'"), 'matrix counts the workspace tree composite separately');
  assert.ok(!matrix.includes("querySelectorAll('#v3-sidebar [tabindex=\"0\"]')"), 'matrix no longer mixes the two roving composites');
});
