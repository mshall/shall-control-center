// V6.4 U06 / V6.2 — canonical settingsRegistry wired into the Settings UI/search.
// Real-source VM: the REAL settingsRegistry.js / sidebarModel.js / experienceRoute.js /
// pluginDiscover / updateCenter / logoMotion exports are injected (only imports
// stripped) with a mocked fetch boundary. Proves: registry parity (15 sections /
// 59 definitions en+ar labels, descriptions, keywords), registry+legacy search
// results, canonical index/directory, large-text zoom persistence, theme safety
// and the preserved Account & Login / repair / sharing / updates surfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import * as settingsRegistry from '../src/settingsRegistry.js';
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
    style: { _props: {}, setProperty(name, value) { this._props[name] = String(value); }, getPropertyValue(name) { return this._props[name] || ''; } },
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
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion, ...settingsRegistry,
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
    'settingsSearchStatusText', 'settingsSearchHiddenAttr', 'sharingSettingsHiddenAttr', 'handleViewChange',
    'settingsRegistrySearch', 'settingsRegistrySearchHtml', 'settingsRegistryIndexHtml', 'settingsRegistryDirectoryHtml',
    'settingsRegistryAvailable', 'settingsRegistryLocalizedResult', 'settingsRegistryResultCount', 'settingsRegistryQueryCards',
    'settingsRegistryRevealsCard', 'settingsRegistryCardIdsFor', 'settingsRegistryArabicResults', 'settingsRegistryResultHash',
    'openSettingsRegistryResult', 'applyFontScale', 'initFontScale', 'currentFontScale', 'normalizeFontScale', 'fontScaleSettingsHtml',
    'applyTheme',
    'SETTINGS_REGISTRY_SECTION_AR', 'SETTINGS_REGISTRY_SETTING_AR', 'SETTINGS_REGISTRY_CARD_MAP', 'SETTINGS_FONT_SCALE_KEY',
    'SETTINGS_SEARCH_SECTIONS', 'SETTINGS_SHARING_SEARCH', 'SETTINGS_FONT_SCALE_DEFAULT', 'SETTINGS_FONT_SCALE_MIN', 'SETTINGS_FONT_SCALE_MAX',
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
// V6.4 U06 / V6.2 — canonical settingsRegistry wired into Settings
// ---------------------------------------------------------------------------
const AR = /[\u0600-\u06FF]/;

test('V6.4 U06 static: settingsRegistry is wired into Settings search/index/directory + font-scale CSS, with preserved surfaces', () => {
  assert.ok(SOURCE.includes("from './settingsRegistry.js'"), 'v3-client imports the canonical registry module');
  for (const symbol of ['SETTINGS_SECTIONS', 'SETTINGS_DEFINITIONS', 'searchSettings(', 'buildSettingsHash({']) assert.ok(SOURCE.includes(symbol), `registry symbol used: ${symbol}`);
  for (const sel of ['id="v3-settings-registry-index"', 'id="v3-settings-registry"', 'id="v3-settings-results"', 'data-settings-registry-result="', 'data-settings-registry-index-section="', 'data-registry-section="', 'data-registry-setting="', 'id="v3-font-scale"', 'data-font-scale-setting']) assert.ok(SOURCE.includes(sel), `Settings source ships ${sel}`);
  assert.ok(SOURCE.includes('function settingsRegistryDirectoryHtml('));
  assert.ok(SOURCE.includes('function settingsRegistrySearchHtml('));
  assert.ok(SOURCE.includes('function fontScaleSettingsHtml('));
  assert.ok(SOURCE.includes("const SETTINGS_FONT_SCALE_KEY = 'shall.v3.fontScale';"));

  // The registry now marks text size as wired, with the same device storage source.
  const fontScale = settingsRegistry.SETTINGS_DEFINITIONS.find((d) => d.id === 'appearance.fontScale');
  assert.equal(fontScale.status, 'current');
  assert.ok(Array.isArray(fontScale.sources) && fontScale.sources.some((s) => s.type === 'localStorage' && s.key === 'shall.v3.fontScale'));
  assert.deepEqual(settingsRegistry.validateSettingsRegistry(), { valid: true, errors: [] });
  assert.equal(settingsRegistry.SETTINGS_SECTIONS.length, 15);
  assert.equal(settingsRegistry.SETTINGS_DEFINITIONS.length, 59);

  // Theme-safe CSS: token-only, no external assets; zoom only off the 100% default.
  assert.ok(CSS.includes('html[data-font-scale]:not([data-font-scale="100"])'));
  assert.ok(CSS.includes('zoom: var(--v3-font-scale, 1)'));
  assert.ok(CSS.includes('height: calc(100dvh / var(--v3-font-scale, 1))'));
  for (const sel of ['.settings-results', '.settings-registry-index', '.settings-registry-directory', '.font-scale-setting']) assert.ok(CSS.includes(sel));
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.ok(tail.length > 1000, 'new CSS section exists');
  assert.ok(tail.includes('var(--') && !/#[0-9a-fA-F]{3,8}\b/.test(tail), 'registry/zoom CSS uses theme tokens only');
  assert.ok(!tail.includes('url(') && !tail.includes('@import'), 'no external assets in the new CSS');

  // Preserved surfaces: repairs, updates, sharing, migration, account, sidebar quick controls,
  // profile menu, gear and Cmd+,.
  for (const needle of [
    'id="v3-runtime-repairs"', 'id="v3-updates-mount"', 'id="v3-share-section"', 'data-share-action="create"',
    'id="v3-account-settings"', 'data-migration-confirm', 'data-quick-theme', "gear.id = 'v3-account-gear'",
    "if (meta && (e.key === ',' || e.code === 'Comma'))", 'function focusAccountSettingsSection(',
    "gear.addEventListener('click'", "accountMenuItem('settings', 'Settings', { primary: true, kbd: '⌘,' })",
  ]) assert.ok(SOURCE.includes(needle), `preserved surface: ${needle}`);
});

test('V6.4 U06 registry parity: 15 canonical sections + 59 definitions carry ar labels/descriptions/keywords, card mapping and live search', () => {
  const h = createHarness();
  const api = h.api;
  const sectionIds = [...settingsRegistry.CANONICAL_SECTION_IDS];
  assert.equal(sectionIds.length, 15);
  assert.deepEqual(Object.keys(api.SETTINGS_REGISTRY_SECTION_AR).sort(), [...sectionIds].sort());
  for (const id of sectionIds) {
    const ar = api.SETTINGS_REGISTRY_SECTION_AR[id];
    assert.ok(ar && AR.test(ar.title) && AR.test(ar.description) && AR.test(ar.keywords), `${id} has Arabic title/description/keywords`);
    const section = settingsRegistry.SETTINGS_SECTIONS.find((s) => s.id === id);
    assert.ok(section.title && section.description && section.keywords.length > 0, `${id} has English title/description/keywords`);
  }

  const defs = [...settingsRegistry.SETTINGS_DEFINITIONS];
  assert.equal(defs.length, 59);
  assert.deepEqual(Object.keys(api.SETTINGS_REGISTRY_SETTING_AR).sort(), defs.map((d) => d.id).sort());
  for (const d of defs) {
    assert.ok(!AR.test(d.label), `${d.id} registry label stays English`);
    assert.ok(d.description && d.keywords.length > 0);
    const ar = api.SETTINGS_REGISTRY_SETTING_AR[d.id];
    assert.ok(Array.isArray(ar) && ar.length === 3, `${d.id} has 3 Arabic fields`);
    assert.ok(AR.test(ar[0]) && AR.test(ar[1]) && AR.test(ar[2]), `${d.id} Arabic label/description/keywords are Arabic`);
  }

  // Card map covers every canonical section and points only at existing cards.
  assert.deepEqual(Object.keys(api.SETTINGS_REGISTRY_CARD_MAP).sort(), [...sectionIds].sort());
  const knownCards = new Set([...api.getSettingsSearchSectionIds(), 'sharing']);
  for (const id of sectionIds) {
    const cards = api.SETTINGS_REGISTRY_CARD_MAP[id];
    assert.ok(Array.isArray(cards), `${id} maps to an array of cards`);
    assert.ok(cards.every((card) => knownCards.has(card)), `${id} only maps to existing cards`);
  }

  // Every registry section is searchable by its own title; every definition by its own label.
  for (const s of settingsRegistry.SETTINGS_SECTIONS) {
    const results = api.settingsRegistrySearch(s.title);
    assert.ok(results.some((r) => r.kind === 'section' && r.id === s.id), `English section title finds ${s.id}`);
  }
  for (const d of defs) {
    const results = api.settingsRegistrySearch(d.label);
    assert.ok(results.some((r) => r.kind === 'setting' && r.id === d.id), `English label finds ${d.id}`);
  }

  // Arabic queries reach sections and definitions via the localized search layer.
  for (const s of settingsRegistry.SETTINGS_SECTIONS) {
    const ar = api.SETTINGS_REGISTRY_SECTION_AR[s.id];
    const results = api.settingsRegistrySearch(ar.title);
    assert.ok(results.some((r) => r.sectionId === s.id), `Arabic section title finds ${s.id}`);
  }
  const fontAr = api.settingsRegistrySearch('حجم النص');
  assert.ok(fontAr.some((r) => r.kind === 'setting' && r.id === 'appearance.fontScale' && r.sectionId === 'appearance-accessibility'));
  assert.ok(api.settingsRegistrySearch('السمة').some((r) => r.id === 'appearance.theme'));
  assert.ok(api.settingsRegistrySearch('النسخ الاحتياطي').some((r) => r.sectionId === 'storage-backup-recovery'));

  // The localized result accessor gives title + description + keywords in both languages.
  const fontResult = fontAr.find((r) => r.id === 'appearance.fontScale');
  const en = api.settingsRegistryLocalizedResult(fontResult);
  assert.equal(en.title, 'Text size (%)');
  assert.ok(en.description.includes('Text size scale'));
  assert.ok(en.keywords.includes('font') && en.keywords.includes('zoom'));
  h.documentElement.lang = 'ar';
  h.documentElement.dir = 'rtl';
  const ar = api.settingsRegistryLocalizedResult(fontResult);
  assert.equal(ar.title, 'حجم النص (%)');
  assert.ok(ar.description.includes('مقياس حجم النص'));
  assert.ok(ar.keywords.includes('تكبير'));
  h.documentElement.lang = 'en';
  h.documentElement.dir = 'ltr';

  // Existing 15-card + sharing search contract stays balanced (the legacy ids are not widened).
  assert.equal(api.SETTINGS_SEARCH_SECTIONS.length, 15);
  const logo = api.filterSettingsSections('logo motion');
  assert.equal(logo.matchedIds.length, 1);
  assert.ok(logo.matchedIds.includes('appearance'));
  const sharing = api.filterSettingsSections('sharing');
  assert.equal(sharing.matchedIds.length, 0, 'sharing is still a supplemental, not a canonical id');
  assert.equal(sharing.sharingMatch, true);
  assert.ok(api.filterSettingsSections('font size').matchedIds.includes('appearance'), 'font-size keyword reaches the Appearance card');
  assert.ok(api.filterSettingsSections('حركة الشعار').matchedIds.includes('appearance'));
  assert.equal(api.filterSettingsSections('zzz-no-such-setting').matchedCount, 0);
  assert.equal(api.settingsRegistrySearch('zzz-no-such-setting').length, 0);
});

test('V6.4 U06 VM: Settings renders the 15 canonical sections (59 definitions) + 15 cards and shows en/ar results with description and keywords', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h.api.state.view, 'settings');
  const view = h.getElement('#v3-view');
  const html0 = view.innerHTML;
  assert.equal((html0.match(/data-settings-section="/g) || []).length, 15, 'all 15 existing cards remain');
  assert.equal((html0.match(/data-registry-section="/g) || []).length, 15, 'all 15 canonical registry sections are rendered as real entries');
  assert.equal((html0.match(/data-registry-setting="/g) || []).length, 59, 'all 59 definitions appear in the directory');
  assert.equal((html0.match(/data-settings-registry-index-section="/g) || []).length, 15);
  for (const id of settingsRegistry.CANONICAL_SECTION_IDS) assert.ok(html0.includes(`data-registry-section="${id}"`), `canonical section ${id}`);
  for (const d of settingsRegistry.SETTINGS_DEFINITIONS) assert.ok(html0.includes(`data-registry-setting="${d.id}"`), `definition ${d.id}`);
  assert.ok(html0.includes('id="v3-settings-registry-index"'));
  assert.ok(!html0.includes('id="v3-settings-results"'), 'no results list before a query');

  // "font size" is a registry definition wired into the editable Appearance card.
  h.api.setSettingsSearchQuery('font size');
  let html = view.innerHTML;
  assert.ok(h.api.filterSettingsSections('font size').matchedIds.includes('appearance'));
  assert.ok(html.includes('data-settings-registry-result="setting:appearance.fontScale"'), 'registry definition appears as a search result');
  assert.ok(html.includes('data-settings-hash="#settings/appearance-accessibility/appearance.fontScale"'), 'result carries the canonical hash');
  assert.ok(html.includes('data-settings-card-target="appearance"'), 'result maps to the editable Appearance card');
  assert.ok(html.includes('Text size scale'), 'result shows the registry description');
  assert.ok(html.includes('font, text size, zoom'), 'result shows registry keywords');
  assert.ok(/data-settings-section="appearance">/.test(html) || /data-settings-section="appearance" >/.test(html));
  assert.ok(/data-settings-section="account"[^>]* hidden/.test(html));
  assert.ok(html.includes('1 of 15 sections'));
  assert.equal((html.match(/data-settings-section="/g) || []).length, 15, 'all 15 cards remain in the DOM while filtering');

  // A definition with no editable card yet (queue.maxConcurrency) is still found.
  h.api.setSettingsSearchQuery('concurrency');
  html = view.innerHTML;
  assert.equal(h.api.filterSettingsSections('concurrency').matchedCount, 0, 'no legacy card claims this keyword');
  assert.ok(html.includes('data-settings-registry-result="setting:queue.maxConcurrency"'));
  assert.ok(html.includes('data-settings-card-target=""'));
  assert.ok(h.api.settingsSearchStatusText(h.api.filterSettingsSections('concurrency')).includes('matching settings definition'));
  assert.deepEqual([...h.api.settingsRegistryQueryCards('concurrency')], []);
  assert.ok(/data-settings-section="updates"[^>]* hidden/.test(html));
  assert.ok(!html.includes('data-settings-section="queue-execution"'), 'no duplicate visible card is created for a card-less section');

  // Arabic search chrome + localized result title/description/keywords.
  h.api.applyLocale('ar', { persist: true });
  h.api.setSettingsSearchQuery('حجم النص');
  html = view.innerHTML;
  assert.ok(h.api.filterSettingsSections('حجم النص').matchedIds.includes('appearance'), 'Arabic keyword reaches the Appearance card');
  assert.ok(html.includes('data-settings-registry-result="setting:appearance.fontScale"'));
  assert.ok(html.includes('حجم النص (%)'), 'Arabic result label');
  assert.ok(html.includes('مقياس حجم النص للواجهة كنسبة مئوية من 75 إلى 150.'), 'Arabic result description');
  assert.ok(html.includes('تكبير'), 'Arabic result keywords');
  assert.ok(html.includes('نتائج البحث في الإعدادات'));
  assert.ok(html.includes('أقسام الإعدادات الأساسية'), 'Arabic canonical index title');
  assert.ok(/data-settings-section="appearance">/.test(html) || /data-settings-section="appearance" >/.test(html));
  assert.ok(html.includes('1 من 15'));

  // Account & Login is the first result for its own query (legacy card results precede registry hits).
  h.api.applyLocale('en', { persist: true });
  h.api.setSettingsSearchQuery('account google');
  html = view.innerHTML;
  const firstLegacy = html.indexOf('data-settings-registry-card="account"');
  const firstRegistry = html.indexOf('data-settings-registry-result=');
  assert.ok(firstLegacy >= 0, 'Account & Login is an explicit search result');
  assert.ok(firstRegistry === -1 || firstLegacy < firstRegistry, 'Account & Login is listed first');
  assert.ok(html.includes('Account &amp; Login'));
  assert.ok(html.includes('Sign-in, Google identity, sessions, auto-lock and legacy owner migration.'), 'result shows description');
  assert.ok(/data-settings-section="account"[^>]* hidden/.test(html) === false);

  // Unmatched queries keep the original no-results message and render no results region.
  h.api.setSettingsSearchQuery('zzz-no-such-setting');
  html = view.innerHTML;
  assert.ok(!html.includes('id="v3-settings-results"'));
  assert.ok(html.includes('No settings match'));
  h.api.clearSettingsSearch({ focus: false });
  assert.equal((view.innerHTML.match(/data-settings-section="/g) || []).length, 15);
});

test('V6.4 U06 VM: large text / zoom control applies and persists 75–150 in the appearance storage, without touching the theme', async () => {
  const h = createHarness({ url: CODE_BOOT });
  const api = h.api;
  const out = h.document.createElement('output'); out.id = 'v3-font-scale-value'; out.textContent = '';
  const input = h.document.createElement('input'); input.id = 'v3-font-scale'; input.value = '100';
  assert.equal(api.currentFontScale(), 100);
  assert.equal(api.normalizeFontScale(20), 75);
  assert.equal(api.normalizeFontScale(999), 150);
  assert.equal(api.normalizeFontScale('nonsense'), 100);
  assert.equal(api.initFontScale(), 100);
  assert.equal(h.documentElement.dataset.fontScale, '100');
  assert.equal(h.documentElement.style.getPropertyValue('--v3-font-scale'), '1');

  assert.equal(api.applyFontScale(125), 125);
  assert.equal(h.documentElement.dataset.fontScale, '125');
  assert.equal(h.documentElement.style.getPropertyValue('--v3-font-scale'), '1.25');
  assert.equal(h.storage.get('shall.v3.fontScale'), '125');
  assert.equal(out.textContent, '125%');
  assert.equal(input.value, '125');
  assert.equal(input.getAttribute('aria-valuenow'), '125');
  assert.equal(input.getAttribute('aria-valuetext'), '125%');

  // Theme choices never reset or overwrite the text scale (and vice versa).
  api.applyTheme('dark');
  assert.equal(h.documentElement.dataset.themePreference, 'dark');
  assert.equal(h.documentElement.dataset.fontScale, '125');
  assert.equal(h.storage.get('shall.v3.fontScale'), '125');
  assert.equal(h.storage.get('shall.v3.theme'), 'dark');
  api.applyTheme('high-contrast');
  assert.equal(h.documentElement.dataset.fontScale, '125');

  // Out-of-range / invalid values are clamped and persisted as canonical numbers.
  assert.equal(api.applyFontScale('999'), 150);
  assert.equal(h.storage.get('shall.v3.fontScale'), '150');
  assert.equal(api.applyFontScale('junk'), 100);
  assert.equal(api.applyFontScale(10), 75);
  h.storage.set('shall.v3.fontScale', '130');
  assert.equal(api.initFontScale(), 130);
  assert.equal(h.documentElement.style.getPropertyValue('--v3-font-scale'), '1.3');

  // The Settings control reflects the stored value; its change handler persists.
  await boot(h);
  await api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  let html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('id="v3-font-scale"') && html.includes('type="range"'));
  assert.ok(/id="v3-font-scale"[^>]*min="75"/.test(html));
  assert.ok(/id="v3-font-scale"[^>]*max="150"/.test(html));
  assert.ok(/id="v3-font-scale"[^>]*value="130"/.test(html));
  assert.ok(html.includes('id="v3-font-scale-value"') && html.includes('>130%<'));
  assert.ok(html.includes('data-font-scale-setting'));
  assert.ok(html.includes('id="v3-font-scale-reset"'));
  assert.ok(html.includes('Text size &amp; zoom'));
  api.handleViewChange({ target: { id: 'v3-font-scale', value: '140' } });
  assert.equal(h.storage.get('shall.v3.fontScale'), '140');
  assert.equal(h.documentElement.dataset.fontScale, '140');
  assert.equal(h.documentElement.style.getPropertyValue('--v3-font-scale'), '1.4');

  // Reset returns to the registry default 100 and re-renders.
  const resetTarget = { id: 'v3-font-scale-reset', dataset: { fontScaleReset: '' }, hasAttribute: () => false, closest() { return this; } };
  api.handleViewClick({ target: resetTarget, preventDefault() {} });
  await tick();
  assert.equal(h.storage.get('shall.v3.fontScale'), '100');
  assert.equal(h.documentElement.dataset.fontScale, '100');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('value="100"'));

  // Arabic control labels localize too.
  api.applyLocale('ar', { persist: true });
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('حجم النص والتكبير'));
  assert.ok(html.includes('إعادة التعيين'));
  // Default 100% leaves the baseline layout completely untouched (CSS applies zoom only off-default).
  assert.ok(CSS.includes('html[data-font-scale]:not([data-font-scale="100"])'));
});

test('V6.4 U06 VM: Cmd+, opens Settings at Account & Login first; registry results jump to their card or canonical section', async () => {
  const h = createHarness({ url: CODE_BOOT });
  await boot(h);
  assert.equal(h.api.state.view, 'code');
  let prevented = 0;
  h.document.dispatch('keydown', { key: ',', code: 'Comma', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: h.document.body, preventDefault() { prevented += 1; }, stopPropagation() {} });
  await waitFor(() => h.api.state.view === 'settings' && h.document.activeElement && h.document.activeElement.id === 'v3-account-settings');
  assert.equal(h.api.state.view, 'settings', 'Cmd+, opens Settings');
  assert.equal(h.document.activeElement.id, 'v3-account-settings', 'Cmd+, focuses Account & Login first');
  assert.equal(h.api.state.auth.settingsOpen, true);
  assert.ok(h.getElement('#v3-view').innerHTML.includes('Account &amp; Login'));
  assert.equal(h.api.getSettingsSearchQuery(), '', 'no stale filter hides Account & Login on arrival');
  assert.ok(SOURCE.includes("gear.id = 'v3-account-gear'"));
  assert.ok(SOURCE.includes("gear.addEventListener('click'"));

  // A registry result that maps to an editable card focuses that card (and sets tabindex=-1 for focus).
  const card = h.document.querySelector('[data-settings-section="appearance"]');
  assert.equal(h.api.openSettingsRegistryResult({ dataset: { settingsCardTarget: 'appearance' } }), true);
  assert.equal(h.document.activeElement, card);
  assert.equal(card.getAttribute('tabindex'), '-1');

  // A section without an editable card opens the canonical directory at that section.
  const details = h.document.createElement('details'); details.id = 'v3-settings-registry'; details.open = false;
  const article = h.document.createElement('article'); article.id = 'v3-registry-section-queue-execution';
  assert.equal(h.api.openSettingsRegistryResult({ dataset: { settingsCardTarget: '', settingsSectionTarget: 'queue-execution' } }), true);
  assert.equal(details.open, true, 'directory opens for a section without a card');
  assert.equal(h.document.activeElement, article);

  // The delegated Settings click path routes an index entry through the same handler.
  const languageCard = h.document.querySelector('[data-settings-section="language"]');
  const indexTarget = { id: '', dataset: { settingsRegistryIndexSection: 'general-desktop', settingsCardTarget: 'language' }, hasAttribute: () => false, closest() { return this; } };
  h.api.handleViewClick({ target: indexTarget, preventDefault() {} });
  assert.equal(h.document.activeElement, languageCard);

  // The supplemental Sharing & access card is reachable through its own result
  // (it uses data-settings-card rather than the canonical section namespace).
  const shareCard = h.document.querySelector('[data-settings-card="sharing"]');
  assert.equal(h.api.openSettingsRegistryResult({ dataset: { settingsCardTarget: 'sharing' } }), true);
  assert.equal(h.document.activeElement, shareCard);

  // An index entry clicked while a filter hid its card clears that filter first
  // so the card is visible again when focused (the VM DOM keeps attributes as stubs).
  h.api.setSettingsSearchQuery('concurrency');
  assert.ok(/data-settings-section="appearance"[^>]* hidden/.test(h.getElement('#v3-view').innerHTML));
  card.setAttribute('hidden', '');
  assert.equal(h.api.openSettingsRegistryResult({ dataset: { settingsCardTarget: 'appearance' } }), true);
  assert.equal(h.api.getSettingsSearchQuery(), '', 'a card hidden by the old filter reveals it again');
  card.removeAttribute('hidden');
});
