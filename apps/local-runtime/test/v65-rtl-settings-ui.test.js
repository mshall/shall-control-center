// V6.5 §7/§8 RTL sidebar + Settings search (w80) — a VM of the REAL
// v3-client.js source with the REAL sidebarModel.js / experienceRoute.js /
// pluginDiscover / updateCenter / logoMotion exports injected (only the import
// statements are stripped) and a mocked fetch boundary. No browser dependency.
//
// It proves: Arabic sidebar labels/groups/quick actions/Work/Tools/mode views
// and aria/title/direction (en default unchanged), ids/actions/routes/one
// active preserved, Arabic <-> English quick locale switching, the new thin
// view headings in both locales, and Settings search/filter over all existing
// section cards with English/Arabic keywords, Clear and Escape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
const sidebar = sidebarModel;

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
    'applyLocale', 'currentLocale', 'renderSettings', 'handleViewClick', 'loadCurrentView',
    'setSettingsSearchQuery', 'clearSettingsSearch', 'handleSettingsSearchKeydown', 'filterSettingsSections',
    'settingsSearchHtml', 'settingsSearchTokens', 'normalizeSettingsSearchText', 'localizeRenderedView',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__sidebar = { ${exportNames.join(', ')},
  getNav: () => nav, getNavContext: () => navContext, getSidebarModel: () => sidebarModel,
  getSidebarPreferences: () => sidebarPreferences, getSidebarDrawer: () => sidebarDrawerState,
  getSidebarFocusId: () => sidebarFocusId, getSidebarOffsets: () => sidebarOffsets,
  getSettingsSearchQuery: () => settingsSearchQuery,
  getSettingsSearchSectionIds: () => SETTINGS_SEARCH_SECTIONS.map((section) => section.id),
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
// w80 — V6.5 §7/§8 Arabic unified sidebar, RTL direction, new view headings
// and Settings search/filter. Real-source VM (only imports stripped, real
// experienceRoute / sidebarModel / pluginDiscover / updateCenter / logoMotion).
// ---------------------------------------------------------------------------
const AR = /[\u0600-\u06FF]/;

test('V6.5 RTL static contract: locale-aware sidebar, RTL CSS and Settings search wiring exist', () => {
  assert.ok(SOURCE.includes("locale: currentLocale(),"), 'renderSidebarModel passes the live locale into the pure model');
  assert.ok(SOURCE.includes("sidebar.setAttribute('dir', model.dir || 'ltr')"), 'the sidebar gets a locale direction attribute');
  assert.ok(SOURCE.includes("host.setAttribute('dir', viewModel.dir || 'ltr')"), 'the grouped sidebar host gets the locale direction');
  for (const key of ['sidebarShowMore', 'sidebarShowEarlier', 'sidebarLeft', 'conversationActions', 'settingsSearchLabel', 'settingsSearchPlaceholder', 'settingsSearchClear', 'settingsSearchNoResults']) {
    assert.ok(SOURCE.includes(`${key}:`), `UI_TEXT_AR has ${key}`);
  }
  assert.ok(SOURCE.includes('function filterSettingsSections('), 'pure settings filter exists');
  assert.ok(SOURCE.includes('function handleSettingsSearchKeydown('), 'Escape handler exists');
  assert.ok(SOURCE.includes('function setSettingsSearchQuery('), 'search setter exists');
  assert.ok(SOURCE.includes("e.target.id === 'v3-settings-search') { setSettingsSearchQuery(e.target.value, { focus: true }); return; }"), 'the delegated input handler routes the search box into the filter');
  assert.ok(SOURCE.includes("if (state.view === 'settings' && handleSettingsSearchKeydown(e)) return;"), 'the view keydown handler wires Escape to the search');
  assert.ok(SOURCE.includes("t.id === 'v3-settings-search-clear' || t.dataset.settingsSearchClear !== undefined"), 'the delegated click handler wires the Clear button');
  assert.ok(SOURCE.includes("if (next.view !== 'settings' || !previous || previous.view !== 'settings') settingsSearchQuery = '';"), 'leaving Settings clears the filter');
  assert.ok(SOURCE.includes('id="v3-settings-search"') || SOURCE.includes("id=\"v3-settings-search\""), 'settings search input is rendered');
  assert.ok(SOURCE.includes('id="v3-settings-search-clear"'), 'settings clear control is rendered');
  assert.ok(SOURCE.includes('id="v3-settings-search-status"'), 'settings result status is rendered');
  for (const id of ['account', 'appearance', 'updates', 'language', 'mode-guide']) assert.ok(SOURCE.includes(`data-settings-section="${id}"`) || SOURCE.includes(`data-settings-section=\"${id}\"`) || SOURCE.includes(`'${id}'`), `settings section ${id} is indexed`);
  for (const sel of ['.settings-search', '[data-settings-section][hidden]']) {
    assert.ok(CSS.includes(sel), `RTL/search CSS ships ${sel}`);
  }
  // SW-406 (W387-F4): the sidebar now mirrors with logical properties instead of the
  // html[dir="rtl"] .sidebar-entry / .sidebar-chevron overrides that used to be pinned here.
  assert.ok(CSS.includes('.sidebar-entry {') && CSS.includes('text-align: start'), 'sidebar entry alignment is logical (mirrors in RTL)');
  assert.ok(CSS.includes('.sidebar-chevron {') && CSS.includes('margin-inline-start: auto'), 'sidebar chevron uses logical margin');
  const cssTail = CSS.slice(CSS.indexOf('V6.5 unified sidebar IA'));
  assert.ok(cssTail.includes('var(--') && !/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(cssTail), 'appended RTL/search CSS uses theme tokens only');
  assert.ok(!cssTail.includes('url(') && !cssTail.includes('@import'), 'no external assets in appended CSS');
});

test('V6.5 RTL sidebar model: Arabic labels/aria/direction without touching ids, actions, routes or the one active entry', () => {
  const route = { workspaceId: 'w1', experience: 'code', projectId: 'p1', view: 'code', conversationId: null, folderId: null };
  const input = {
    workspaces: [{ id: 'w1', name: 'Alpha' }, { id: 'w2', name: 'Beta' }],
    projects: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }, { id: 'p2', workspaceId: 'w1', name: 'Alpha Two' }],
    conversations: [
      { id: 'c1', projectId: 'p1', title: 'Pinned chat', pinned: true, updatedAt: '2026-12-20T10:00:00Z' },
      { id: 'c2', projectId: 'p1', title: 'Recent chat', updatedAt: '2026-12-21T10:00:00Z' },
    ],
    counts: { goals: 3, queue: 2, backlog: 1, progress: 4, needsAction: 0 },
  };
  const en = sidebar.createSidebarModel({ ...input, route });
  const ar = sidebar.createSidebarModel({ ...input, route, locale: 'ar' });
  assert.equal(en.locale, 'en'); assert.equal(en.dir, 'ltr');
  assert.equal(ar.locale, 'ar'); assert.equal(ar.dir, 'rtl');
  assert.deepEqual([...sidebar.SIDEBAR_LOCALES], ['en', 'ar']);
  assert.equal(sidebar.normalizeSidebarLocale('ar'), 'ar');
  assert.equal(sidebar.normalizeSidebarLocale('AR'), 'en');

  // English default is untouched (existing w69 expectations stay valid).
  assert.equal(en.groups.find((g) => g.id === 'modes').label, 'Modes');
  assert.equal(en.entries.find((e) => e.id === 'mode:code').label, 'Code');

  assert.equal(ar.groups.find((g) => g.id === 'context').label, 'مساحة العمل');
  assert.equal(ar.groups.find((g) => g.id === 'context').ariaLabel, 'مساحة العمل والمشروع الحالية');
  assert.equal(ar.groups.find((g) => g.id === 'modes').label, 'الأوضاع');
  assert.equal(ar.groups.find((g) => g.id === 'quickActions').label, 'إجراءات سريعة');
  assert.equal(ar.groups.find((g) => g.id === 'work').label, 'العمل');
  assert.equal(ar.groups.find((g) => g.id === 'pinned').label, 'المثبّتة');
  assert.equal(ar.groups.find((g) => g.id === 'projects').label, 'المشاريع');
  assert.equal(ar.groups.find((g) => g.id === 'recents').label, 'المحادثات الأخيرة');
  assert.equal(ar.groups.find((g) => g.id === 'modeViews').label, 'عروض الكود');
  assert.equal(ar.groups.find((g) => g.id === 'tools').label, 'الأدوات');
  assert.equal(ar.groups.find((g) => g.id === 'account').label, 'الحساب');

  const labels = (model, groupId) => model.groups.find((g) => g.id === groupId).items.map((item) => item.label);
  assert.deepEqual(labels(ar, 'modes'), ['الدردشة', 'الكود', 'استوديو الألعاب', 'المتجر']);
  assert.deepEqual(labels(ar, 'quickActions'), ['مهمة كود جديدة', 'البحث في الكود']);
  assert.deepEqual(labels(ar, 'work'), ['الأهداف', 'قائمة الانتظار', 'قائمة العمل', 'التقدّم', 'يتطلب إجراءً']);
  assert.deepEqual(labels(ar, 'tools'), ['الوكلاء والنماذج', 'الإضافات', 'الأتمتة', 'المعرفة', 'المخرجات']);
  assert.deepEqual(labels(ar, 'modeViews'), ['الملفات', 'التغييرات', 'الاختبارات']);
  for (const label of labels(ar, 'modes').concat(labels(ar, 'work'), labels(ar, 'tools'), labels(ar, 'modeViews'))) assert.ok(AR.test(label), `Arabic label: ${label}`);

  // Titles / aria labels match the visible strings (renderer consumes accessibleLabel for both).
  const byId = (model, id) => model.entries.find((e) => e.id === id);
  assert.equal(byId(ar, 'mode:code').accessibleLabel, 'تجربة الكود');
  assert.ok(AR.test(byId(ar, 'mode:code').description), 'mode description is Arabic');
  assert.equal(byId(ar, 'mode:marketplace').accessibleLabel, 'تجربة المتجر');
  assert.ok(AR.test(byId(ar, 'mode:marketplace').description), 'marketplace description is Arabic');
  assert.equal(byId(ar, 'quick:new').accessibleLabel, 'مهمة كود جديدة');
  assert.equal(byId(ar, 'work:goals').accessibleLabel, 'الأهداف');
  assert.equal(byId(ar, 'context:workspace').label, 'مساحة العمل');
  assert.equal(byId(ar, 'context:workspace').accessibleLabel, 'مساحة العمل الحالية');
  assert.equal(byId(ar, 'context:project').accessibleLabel, 'المشروع الحالي');
  assert.equal(byId(ar, 'context:project').options[0].label, 'كل المشاريع');
  assert.equal(byId(ar, 'context:project').options[1].label, 'Alpha One', 'user data is never translated');

  // Quiet count badge aria follows the localized label.
  assert.deepEqual(JSON.parse(JSON.stringify(byId(ar, 'work:goals').badge)), { count: 3, text: '3', tone: 'quiet', ariaLabel: 'الأهداف: 3' });
  // Toggle + rail + drawer aria strings follow locale and expansion state.
  assert.equal(ar.groups.find((g) => g.id === 'work').toggle.accessibleLabel, 'طيّ العمل');
  assert.equal(ar.rail.label, 'طيّ الشريط الجانبي');
  assert.equal(ar.drawer.ariaLabel, 'تنقّل مساحة العمل');
  assert.equal(ar.drawer.trigger.ariaLabel, 'فتح التنقّل');
  const arCollapsed = sidebar.createSidebarModel({ ...input, route, locale: 'ar', preferences: { railCollapsed: true, groups: { work: false } } });
  assert.equal(arCollapsed.rail.label, 'توسيع الشريط الجانبي');
  assert.equal(arCollapsed.groups.find((g) => g.id === 'work').toggle.accessibleLabel, 'توسيع العمل');
  const arDrawer = sidebar.createSidebarModel({ ...input, route, locale: 'ar', viewport: 'mobile', drawerOpen: true });
  assert.equal(arDrawer.drawer.trigger.ariaLabel, 'إغلاق التنقّل');

  // Game Studio quick actions + game mode views + dynamic group label.
  const gameRoute = { ...route, experience: 'game', view: 'game' };
  const game = sidebar.createSidebarModel({ ...input, route: gameRoute, locale: 'ar' });
  assert.deepEqual(labels(game, 'quickActions'), ['لعبة جديدة', 'البحث في استوديو الألعاب']);
  assert.equal(game.groups.find((g) => g.id === 'modeViews').label, 'عروض استوديو الألعاب');
  assert.deepEqual(labels(game, 'modeViews'), ['نظرة عامة', 'مستند التصميم', 'الأصول', 'البنيات', 'اللعب', 'فريق العمل']);
  const chat = sidebar.createSidebarModel({ ...input, route: { ...route, experience: 'chat', view: 'chat' }, conversations: [], locale: 'ar' });
  assert.deepEqual(labels(chat, 'quickActions'), ['محادثة جديدة', 'البحث في المحادثات']);
  const marketplaceRoute = { ...route, experience: 'marketplace', view: 'marketplace' };
  const marketplaceEn = sidebar.createSidebarModel({ ...input, route: marketplaceRoute });
  const marketplaceAr = sidebar.createSidebarModel({ ...input, route: marketplaceRoute, locale: 'ar' });
  assert.deepEqual(labels(marketplaceEn, 'quickActions'), ['Register asset', 'Favorites', 'Providers'], 'Marketplace never falls back to Chat actions');
  assert.deepEqual(labels(marketplaceAr, 'quickActions'), ['تسجيل أصل', 'الأصول المفضّلة', 'المزوّدون']);
  assert.deepEqual(marketplaceAr.groups.find((g) => g.id === 'quickActions').items.map((item) => item.id), ['quick:register', 'quick:favorites', 'quick:providers']);
  assert.deepEqual(marketplaceAr.groups.find((g) => g.id === 'quickActions').items.map((item) => item.command), ['openMarketplaceRegister', 'openMarketplaceFavorites', 'openMarketplaceProviders']);
  for (const label of labels(marketplaceAr, 'quickActions')) assert.ok(AR.test(label), `Arabic marketplace quick action: ${label}`);
  const marketplaceQuick = (model, id) => model.entries.find((e) => e.id === id);
  assert.equal(marketplaceQuick(marketplaceAr, 'quick:register').accessibleLabel, 'تسجيل أصل');
  assert.equal(marketplaceQuick(marketplaceAr, 'quick:favorites').accessibleLabel, 'الأصول المفضّلة');
  assert.equal(marketplaceQuick(marketplaceAr, 'quick:providers').accessibleLabel, 'المزوّدون');
  assert.ok(marketplaceAr.groups.find((g) => g.id === 'quickActions').items.every((item) => item.accessibleLabel === item.label));
  assert.ok(marketplaceAr.groups.find((g) => g.id === 'quickActions').items.every((item) => item.shortcut === null), 'no colliding Arabic keycap hints');
  assert.equal(marketplaceAr.dir, 'rtl');
  assert.equal(marketplaceAr.locale, 'ar');

  // Empty-state copy is Arabic and still keyed by the same state.
  assert.equal(chat.groups.find((g) => g.id === 'recents').emptyMessage, 'لا توجد محادثات بعد');
  const allPinned = sidebar.createSidebarModel({ ...input, route, locale: 'ar', conversations: [{ id: 'c1', projectId: 'p1', title: 'P', pinned: true }] });
  assert.equal(allPinned.groups.find((g) => g.id === 'recents').emptyMessage, 'لا توجد محادثات حديثة');
  const noProjects = sidebar.createSidebarModel({ route, workspaces: [{ id: 'w1', name: 'Alpha' }], projects: [], locale: 'ar' });
  assert.equal(noProjects.groups.find((g) => g.id === 'projects').emptyMessage, 'لا توجد مشاريع في مساحة العمل هذه');
  const noProject = sidebar.createSidebarModel({ ...input, route: { ...route, projectId: null, view: 'chat', experience: 'chat' }, locale: 'ar' });
  assert.equal(noProject.groups.find((g) => g.id === 'recents').emptyMessage, 'اختر مشروعًا لعرض المحادثات');

  // The localization is display-only: every id, action, route, focus/tab order
  // and the single route-derived active destination are byte-identical.
  assert.deepEqual(ar.entries.map((e) => e.id), en.entries.map((e) => e.id));
  assert.deepEqual(ar.groups.map((g) => g.id), en.groups.map((g) => g.id));
  assert.deepEqual(JSON.parse(JSON.stringify(ar.entries.map((e) => e.action ?? null))), JSON.parse(JSON.stringify(en.entries.map((e) => e.action ?? null))));
  assert.deepEqual(JSON.parse(JSON.stringify(ar.entries.map((e) => e.route ?? null))), JSON.parse(JSON.stringify(en.entries.map((e) => e.route ?? null))));
  assert.deepEqual([...ar.focusOrder], [...en.focusOrder]);
  assert.deepEqual([...ar.activeIds], ['mode:code']);
  assert.equal(ar.activeCount, 1);
  assert.equal(ar.activeId, 'mode:code');
  assert.deepEqual([...ar.toggles.map((t) => t.id)], [...en.toggles.map((t) => t.id)]);
  assert.deepEqual([...ar.toggles.map((t) => t.ariaControls)], [...en.toggles.map((t) => t.ariaControls)]);
  assert.deepEqual([...ar.entries.map((e) => e.tabIndex)], [...en.entries.map((e) => e.tabIndex)]);
  assert.deepEqual([...ar.entries.map((e) => e.ariaCurrent)], [...en.entries.map((e) => e.ariaCurrent)]);
  assert.deepEqual(JSON.parse(JSON.stringify(ar.preferences)), JSON.parse(JSON.stringify(en.preferences)));
  assert.ok(Object.isFrozen(ar) && Object.isFrozen(ar.groups[0].items[0]) && Object.isFrozen(ar.entries[0].badge));
  assert.deepEqual(JSON.parse(JSON.stringify(ar)), ar, 'Arabic model is JSON-serializable and deeply frozen');
  assert.deepEqual(JSON.parse(JSON.stringify(sidebar.localizeSidebarModel(en, 'ar'))), JSON.parse(JSON.stringify(ar)), 'localizeSidebarModel(en) === createSidebarModel(locale ar)');
});

test('V6.5 RTL VM: quick locale switch re-renders sidebar labels/aria, dir=rtl, and preserves ids + one active', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  const host = h.getElement('#v3-sidebar-groups');
  const sidebarEl = h.getElement('#v3-sidebar');
  const enHtml = host.innerHTML;
  assert.ok(enHtml.includes('>Chat<') && enHtml.includes('>Code<') && enHtml.includes('>Game Studio<'));
  assert.ok(enHtml.includes('>Work<') && enHtml.includes('Agents &amp; Models'));
  assert.equal(count(enHtml, 'aria-current="page"'), 1);
  assert.equal(sidebarEl.getAttribute('dir'), 'ltr');
  assert.equal(host.getAttribute('dir'), 'ltr');
  const idsBefore = [...enHtml.matchAll(/data-sidebar-id="([^"]+)"/g)].map((m) => m[1]);
  const routeBefore = JSON.stringify(h.api.getNav().route);
  assert.equal(h.api.getSidebarModel().activeIds.length, 1);

  h.api.applyLocale('ar', { persist: true });
  assert.equal(h.api.currentLocale(), 'ar');
  assert.equal(h.documentElement.lang, 'ar');
  assert.equal(h.documentElement.dir, 'rtl');
  assert.equal(h.localStorage.getItem('shall.v3.locale'), 'ar');
  const arHtml = host.innerHTML;
  const arModel = h.api.getSidebarModel();
  assert.equal(arModel.locale, 'ar'); assert.equal(arModel.dir, 'rtl');
  assert.equal(sidebarEl.getAttribute('dir'), 'rtl', '#v3-sidebar is explicitly RTL');
  assert.equal(sidebarEl.getAttribute('lang'), 'ar');
  assert.equal(host.getAttribute('dir'), 'rtl', 'the grouped host is explicitly RTL');
  assert.equal(sidebarEl.getAttribute('aria-label'), 'تنقّل مساحة العمل');

  for (const label of ['الدردشة', 'الكود', 'استوديو الألعاب', 'المتجر', 'الأهداف', 'قائمة الانتظار', 'قائمة العمل', 'التقدّم', 'يتطلب إجراءً', 'الوكلاء والنماذج', 'الإضافات', 'الأتمتة', 'المعرفة', 'المخرجات', 'الملفات', 'التغييرات', 'الاختبارات']) {
    assert.ok(arHtml.includes(`>${label}<`), `Arabic sidebar label rendered: ${label}`);
  }
  assert.ok(!arHtml.includes('>Chat<') && !arHtml.includes('>Work<') && !arHtml.includes('Agents &amp; Models'), 'old English labels are replaced');
  assert.ok(arHtml.includes('aria-label="مهمة كود جديدة"') && arHtml.includes('title="مهمة كود جديدة"'), 'quick action aria/title are Arabic');
  assert.ok(arHtml.includes('data-sidebar-command="newCodeTask"'), 'quick action command id is unchanged');
  assert.ok(/data-sidebar-id="mode:code"[^>]*aria-label="تجربة الكود"[^>]*title="تجربة الكود"/.test(arHtml), 'mode aria/title are Arabic');
  assert.ok(/data-sidebar-id="mode:code"[^>]*aria-current="page"/.test(arHtml), 'the same single destination stays active');
  assert.equal(count(arHtml, 'aria-current="page"'), 1, 'exactly one aria-current after the locale switch');
  assert.deepEqual([...arHtml.matchAll(/data-sidebar-id="([^"]+)"/g)].map((m) => m[1]), idsBefore, 'every data-sidebar-id is unchanged');
  assert.equal(JSON.stringify(h.api.getNav().route), routeBefore, 'the route is unchanged');
  assert.deepEqual([...arModel.activeIds], ['mode:code']);
  assert.equal(arHtml.includes('id="sidebar-section-work"'), true);
  assert.ok(/data-sidebar-toggle="work"[^>]*aria-label="طيّ العمل"/.test(arHtml), 'collapsible heading aria-label is Arabic');
  assert.ok(arHtml.includes('data-settings-section') === false, 'the sidebar host contains no settings markup');

  // Switch back: English labels return, direction resets and the single active remains.
  h.api.applyLocale('en', { persist: true });
  const enAgain = host.innerHTML;
  assert.ok(enAgain.includes('>Chat<') && enAgain.includes('>Code<') && enAgain.includes('>Game Studio<'));
  assert.ok(!enAgain.includes('>الدردشة<'));
  assert.equal(sidebarEl.getAttribute('dir'), 'ltr');
  assert.equal(host.getAttribute('dir'), 'ltr');
  assert.equal(count(enAgain, 'aria-current="page"'), 1);
  assert.ok(/data-sidebar-id="mode:code"[^>]*aria-current="page"/.test(enAgain));
  assert.equal(h.api.getSidebarModel().locale, 'en');
});

test('V6.5 RTL VM: new thin view headings are localized (en/ar), restore on switch, and keep the one-active state', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  h.api.applyLocale('ar', { persist: false });
  await h.api.activateSidebarEntry('work:goals');
  await tick();
  assert.equal(h.api.state.view, 'goals');
  assert.deepEqual([...h.api.getSidebarModel().activeIds], ['work:goals']);
  const view = h.getElement('#v3-view');
  assert.ok(view.innerHTML.includes('<h2>الأهداف</h2>'), 'the Goals view renders its Arabic heading from VIEW_META_AR');
  assert.equal(count(h.getElement('#v3-sidebar-groups').innerHTML, 'aria-current="page"'), 1);
  assert.ok(/data-sidebar-id="work:goals"[^>]*aria-current="page"/.test(h.getElement('#v3-sidebar-groups').innerHTML));

  for (const id of ['goals', 'queue', 'knowledge', 'code-files', 'code-changes', 'code-tests', 'game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce']) {
    const meta = h.api.viewMetaFor(id);
    assert.ok(AR.test(meta[0]), `${id} has an Arabic heading`);
    assert.ok(AR.test(meta[1]), `${id} has an Arabic description`);
  }
  h.api.applyLocale('en', { persist: false });
  for (const id of ['goals', 'queue', 'knowledge', 'code-files', 'code-changes', 'code-tests', 'game-overview', 'game-gdd', 'game-assets', 'game-builds', 'game-play', 'game-workforce']) {
    const meta = h.api.viewMetaFor(id);
    assert.ok(!AR.test(meta[0]), `${id} heading returns to English`);
  }

  // Browser textContent path: localizeRenderedView() swaps an already-rendered
  // heading to Arabic and restores the English heading when switching back.
  const h2 = { textContent: '' }; const p = { textContent: '' };
  view.querySelector = (sel) => (String(sel).includes('h2') ? h2 : String(sel).includes('p') ? p : null);
  h.api.applyLocale('ar');
  assert.equal(h2.textContent, 'الأهداف', 'Arabic switch localizes the rendered h2 textContent');
  assert.ok(AR.test(p.textContent));
  h.api.applyLocale('en');
  assert.equal(h2.textContent, 'Goals', 'English switch restores the replaced heading textContent');
  assert.equal(p.textContent, h.api.viewMetaFor('goals')[1]);

  // Re-render in English uses VIEW_META directly (no stale Arabic heading).
  await h.api.loadCurrentView();
  assert.ok(view.innerHTML.includes('<h2>Goals</h2>'));
  // And a full Arabic re-render uses the Arabic heading from the renderer itself.
  h.api.applyLocale('ar');
  view.querySelector = () => null;
  await h.api.loadCurrentView();
  assert.ok(view.innerHTML.includes('<h2>الأهداف</h2>'));
});

test('V6.5 RTL VM: Settings search filters existing section cards in English and Arabic, clears via button and Escape, and loses no sections', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h.api.state.view, 'settings');
  const view = h.getElement('#v3-view');
  const ids = [...h.api.getSettingsSearchSectionIds()];
  assert.equal(ids.length, 15, 'the index covers all 15 existing settings sections');
  assert.deepEqual(ids, ['updates', 'account', 'appearance', 'language', 'trust', 'diagnostics', 'experience-mode', 'workspace', 'privacy', 'permissions', 'local-models', 'install', 'owner-report', 'build', 'mode-guide']);

  const base = view.innerHTML;
  assert.ok(base.includes('id="v3-settings-search"') && base.includes('type="search"'), 'search input is in the Settings panel');
  assert.ok(base.includes('placeholder="Search settings…"') && base.includes('aria-label="Search settings"'), 'search input has visible + accessible text');
  assert.ok(base.includes('id="v3-settings-search-clear"') && /data-settings-search-clear hidden>/.test(base), 'Clear starts hidden when the query is empty');
  assert.equal(base.includes('id="v3-settings-search-status"'), true);
  for (const id of ids) assert.equal(count(base, `data-settings-section="${id}"`), 1, `section ${id} is present once`);
  assert.equal(count(base, 'data-settings-section='), 15, 'all 15 sections are rendered by default');
  assert.ok(!/data-settings-section="account"[^>]* hidden/.test(base), 'no section is filtered out without a query');
  assert.ok(base.includes('id="v3-account-settings"') && base.includes('id="v3-updates-mount"') && base.includes('data-logo-motion-setting'), 'existing account / updates / logo motion surfaces are untouched');

  // En + ar title/keyword matching over the same sections.
  assert.ok(h.api.filterSettingsSections('logo motion').matchedIds.includes('appearance'), 'English Logo motion query finds the Appearance card');
  assert.ok(h.api.filterSettingsSections('حركة الشعار').matchedIds.includes('appearance'), 'Arabic Logo motion query finds the Appearance card');
  assert.ok(h.api.filterSettingsSections('Updates').matchedIds.includes('updates'));
  assert.ok(h.api.filterSettingsSections('التحديثات').matchedIds.includes('updates'));
  assert.ok(h.api.filterSettingsSections('Account & Login').matchedIds.includes('account'));
  assert.ok(h.api.filterSettingsSections('تسجيل الدخول').matchedIds.includes('account'));
  assert.ok(h.api.filterSettingsSections('account google').matchedIds.includes('account'), 'multi-token AND works');
  assert.equal(h.api.filterSettingsSections('account google').matchedIds.length, 1, 'AND does not match unrelated sections');
  assert.equal(h.api.filterSettingsSections('zzz-no-such-setting').matchedCount, 0);
  assert.equal(h.api.filterSettingsSections('   ').active, false, 'whitespace is an inactive query');
  assert.equal(h.api.filterSettingsSections('').matchedCount, 0);

  h.api.setSettingsSearchQuery('logo motion');
  let html = view.innerHTML;
  assert.equal(count(html, 'data-settings-section='), 15, 'filtered render still contains every section (hidden, never removed)');
  assert.ok(/data-settings-section="appearance">/.test(html) || /data-settings-section="appearance" >/.test(html), 'the matching Appearance card is not hidden');
  assert.ok(/data-settings-section="appearance"[^>]*hidden/.test(html) === false);
  assert.ok(/data-settings-section="account"[^>]* hidden/.test(html), 'non-matching cards are hidden');
  assert.ok(/data-settings-section="updates"[^>]* hidden/.test(html));
  assert.ok(html.includes('value="logo motion"'), 'the query stays in the re-rendered input');
  assert.ok(/data-settings-search-clear>/.test(html), 'Clear is visible when a query is active');
  assert.ok(html.includes('1 of 15 sections'), 'status reports the match count');
  assert.equal(h.api.getSettingsSearchQuery(), 'logo motion');

  // Escape clears the query and restores every section.
  let prevented = 0;
  const esc = { key: 'Escape', target: { id: 'v3-settings-search' }, preventDefault() { prevented += 1; } };
  assert.equal(h.api.handleSettingsSearchKeydown(esc), true);
  assert.equal(prevented, 1);
  assert.equal(h.api.getSettingsSearchQuery(), '');
  html = view.innerHTML;
  assert.ok(!/data-settings-section="account"[^>]* hidden/.test(html), 'Escape restores previously hidden cards');
  assert.ok(/data-settings-section="appearance">/.test(html));
  assert.ok(html.includes('value=""'));
  assert.ok(/data-settings-search-clear hidden>/.test(html), 'Clear hides again after Escape');
  assert.equal(html.includes('v3-settings-search-status" class="muted small settings-search-status" role="status" aria-live="polite"></span>'), true, 'status is empty when the query is cleared');
  assert.equal(count(html, 'data-settings-section='), 15);

  // Clear button (delegated handleViewClick) also clears a query.
  h.api.setSettingsSearchQuery('account google');
  assert.ok(/data-settings-section="account"[^>]* hidden/.test(view.innerHTML) === false);
  const clearTarget = { id: 'v3-settings-search-clear', dataset: { settingsSearchClear: '' }, hasAttribute: () => false, closest() { return this; } };
  h.api.handleViewClick({ target: clearTarget });
  assert.equal(h.api.getSettingsSearchQuery(), '');
  assert.ok(!/data-settings-section="account"[^>]* hidden/.test(view.innerHTML));
  assert.equal(count(view.innerHTML, 'data-settings-section='), 15);

  // Arabic UI: search chrome + result status localize, and Arabic queries match.
  h.api.applyLocale('ar', { persist: true });
  let arHtml = view.innerHTML;
  assert.ok(arHtml.includes('placeholder="ابحث في الإعدادات…"') && arHtml.includes('aria-label="ابحث في الإعدادات"'));
  assert.ok(arHtml.includes('>مسح<'));
  h.api.setSettingsSearchQuery('حركة الشعار');
  arHtml = view.innerHTML;
  assert.ok(/data-settings-section="appearance">/.test(arHtml) || /data-settings-section="appearance" >/.test(arHtml), 'Arabic query keeps Appearance visible');
  assert.ok(/data-settings-section="account"[^>]* hidden/.test(arHtml), 'other sections are hidden in Arabic search');
  assert.ok(arHtml.includes('أقسام'), 'Arabic result status text is present');
  assert.ok(/مسح/.test(arHtml));
  assert.ok(/data-settings-search-clear>/.test(arHtml));
  assert.ok(arHtml.includes('1 من 15'), 'Arabic status reports the match count');
  assert.equal(count(arHtml, 'data-settings-section='), 15, 'no section is lost in Arabic search');
  // Locale switch with an active query keeps it and its result.
  h.api.applyLocale('en', { persist: true });
  assert.equal(h.api.getSettingsSearchQuery(), 'حركة الشعار');
  assert.ok(/data-settings-section="appearance">/.test(view.innerHTML) || /data-settings-section="appearance" >/.test(view.innerHTML));
  h.api.clearSettingsSearch({ focus: false });
  assert.equal(count(view.innerHTML, 'data-settings-section='), 15);
  assert.equal(h.api.getSettingsSearchQuery(), '');

  // Leaving Settings clears the filter: re-entering shows every section again.
  h.api.setSettingsSearchQuery('account google');
  await h.api.navigateAction({ type: 'navigate', view: 'chat', source: 'test' });
  await tick();
  assert.equal(h.api.state.view, 'chat');
  assert.equal(h.api.getSettingsSearchQuery(), '', 'leaving Settings resets the filter');
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(count(view.innerHTML, 'data-settings-section='), 15);
  assert.ok(!/data-settings-section="account"[^>]* hidden/.test(view.innerHTML));
});
