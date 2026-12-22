// V6.5 settings UX — sidebar navigation groups, live nav+content filtering,
// Plugins enable/disable toggles on the real lifecycle routes, honest System
// permission helper rows and the per-device custom theme (primary/secondary
// pickers, presets, contrast-derived ink, persistence, reset).
//
// Node VM tests run the REAL v3-client.js source with the real pure modules
// injected and a mocked fetch boundary. No network and no browser needed.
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
    plugins: (options.plugins || []).map((p) => ({ ...p })),
  };

  function jsonResponse(payload, status = 200) {
    const text = JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  const fetchCalls = [];
  const fetchDetails = [];
  async function fetchMock(path, opts = {}) {
    const raw = String(path); fetchCalls.push(raw);
    const method = String(opts && opts.method || 'GET').toUpperCase();
    const reqBody = opts && typeof opts.body === 'string' ? opts.body : null;
    fetchDetails.push({ raw, method, body: reqBody });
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
    if (pathname === '/api/v1/plugins' && method === 'GET') return jsonResponse({ plugins: data.plugins });
    if (method === 'POST' && /^\/api\/v1\/plugins\/[^/]+\/(enable|disable)$/.test(pathname)) {
      if (typeof options.onPluginAction === 'function') return options.onPluginAction({ pathname, body: reqBody, data, jsonResponse });
      const action = pathname.slice(pathname.lastIndexOf('/') + 1);
      const id = decodeURIComponent(pathname.split('/')[4]);
      const plugin = data.plugins.find((p) => p.id === id);
      if (!plugin) return jsonResponse({ error: 'plugin not found' }, 404);
      plugin.enabled = action === 'enable'; plugin.state = plugin.enabled ? 'enabled' : 'disabled';
      return jsonResponse({ plugin });
    }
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
    'SETTINGS_NAV_GROUPS', 'SETTINGS_NAV_IDS', 'SETTINGS_PANEL_SEARCH', 'SETTINGS_PANEL_IDS', 'CUSTOM_THEME_PRESETS', 'CUSTOM_THEME_KEY', 'SYSTEM_PERMISSION_ROWS', 'PLUGIN_PERMISSION_HELP',
    'settingsNavHtml', 'settingsNavDescriptor', 'settingsNavEntryVisible', 'settingsNavStatusText', 'settingsPanelVisible', 'settingsPanelHiddenAttr',
    'selectSettingsNav', 'setSettingsActiveNav', 'updateSettingsNavActiveDom', 'toggleSettingsNavCompact', 'settingsAnchorForId',
    'normalizeThemeHexColor', 'themeHexToRgb', 'themeContrastRatio', 'themeRelativeLuminance', 'themeContrastGrade', 'readableThemeInk', 'mixThemeHex',
    'normalizeCustomTheme', 'readCustomTheme', 'buildCustomThemeVars', 'applyCustomTheme', 'currentThemeSelection', 'currentThemeBaseColors',
    'themeContrastSummaryText', 'syncThemeCustomUi', 'setCustomThemeColor', 'applyCustomThemePreset', 'resetCustomTheme', 'themeSettingsCardHtml',
    'pluginPermissionDescription', 'pluginEnableConfirmText', 'settingsPluginRowHtml', 'settingsAvailablePluginsHtml', 'settingsPluginsBodyHtml',
    'settingsPluginsHtml', 'loadSettingsPlugins', 'toggleSettingsPlugin', 'settingsPluginCapabilityUsage', 'settingsPluginCapabilitiesHtml',
    'settingsSystemPermissionsHtml', 'systemPermissionRowHtml', 'settingsPluginsList', 'paintSettingsPluginPanels', 'clearCustomThemeVars',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__sidebar = { ${exportNames.join(', ')},
  getNav: () => nav, getNavContext: () => navContext, getSidebarModel: () => sidebarModel,
  getSidebarPreferences: () => sidebarPreferences, getSidebarDrawer: () => sidebarDrawerState,
  getSidebarFocusId: () => sidebarFocusId, getSidebarOffsets: () => sidebarOffsets,
  getSettingsSearchQuery: () => settingsSearchQuery,
  getSettingsSearchSectionIds: () => SETTINGS_SEARCH_SECTIONS.map((section) => section.id),
  getSettingsActiveSectionId: () => settingsActiveSectionId,
  getSettingsPluginsMeta: () => settingsPluginsMeta,
  getSettingsNavCompactOpen: () => settingsNavCompactOpen,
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
    context, api, document, documentElement, localStorage, storage, fetchCalls, fetchDetails, elements, window, windowListeners, data,
    getElement: (selector) => elements.get(selector),
    setWidth(width) { context.innerWidth = width; window.innerWidth = width; },
    setUrl,
  };
}


function control(dataset) {
  const el = {
    tagName: 'BUTTON', dataset,
    hasAttribute: () => false,
    closest(selector) { return selector === 'button, [data-suggestion]' ? el : null; },
  };
  return el;
}
function clickView(h, dataset, extra = {}) {
  const target = control(dataset);
  Object.assign(target, extra);
  h.api.handleViewClick({ target, preventDefault() {} });
}
const CODE_BOOT = '/v3?workspaceId=w1&experience=code&view=code&projectId=p1';
async function boot(h) {
  const ok = await h.api.bootNavigation();
  assert.equal(ok, true, 'route booted');
  await tick();
  return h.api.getSidebarModel();
}
async function enterSettings(h) {
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h.api.state.view, 'settings');
  return h.getElement('#v3-view').innerHTML;
}

// ---------------------------------------------------------------------------
// Static contracts
// ---------------------------------------------------------------------------
test('V6.5 settings UX static: sidebar, themes, plugins toggle and permission-helper surfaces exist; CSS stays token-only', () => {
  for (const needle of [
    'class="settings-layout"', 'class="settings-sidebar"', 'class="settings-nav-shell"', 'id="v3-settings-nav-toggle"',
    'id="v3-settings-nav-groups"', 'data-settings-nav-group="', 'aria-current="true"',
    'data-settings-card="themes"', 'data-settings-card="plugins"', 'data-settings-card="system-permissions"',
    'id="v3-theme-primary"', 'id="v3-theme-secondary"', 'data-theme-preset="', 'id="v3-theme-reset"', 'shall.v3.customTheme',
    'data-settings-plugin-toggle="', 'data-permission-helper="', 'acknowledgePermissions: true',
    '/api/v1/plugins/${encodeURIComponent(id)}/enable', '/api/v1/plugins/${encodeURIComponent(id)}/disable',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);

  // The canonical 15-section attribute namespace is untouched and no new
  // canonical search index entry was added for the supplemental panels.
  assert.equal(count(SOURCE, 'data-settings-section="themes"'), 0);
  assert.equal(count(SOURCE, 'data-settings-section="plugins"'), 0);
  assert.equal(count(SOURCE, 'data-settings-section="system-permissions"'), 0);
  assert.equal(SOURCE.includes("from './settingsUx.js'"), false);
  assert.equal(SOURCE.includes('/api/v1/system-permissions'), false, 'no invented permission-state endpoint');
  assert.equal(SOURCE.includes('/api/v1/system/permissions'), false, 'no invented permission-state endpoint');
  // The static permission rows never call an API.
  const permissionBlock = sliceBetween('const SYSTEM_PERMISSION_ROWS', 'function systemPermissionRowHtml');
  assert.equal(/\b(api|fetch|post|patch)\(/.test(permissionBlock), false, 'permission rows are static guidance, not live state reads');

  for (const sel of ['.settings-layout', '.settings-sidebar', '.settings-nav-item', '.settings-nav-body[hidden]', '.settings-switch',
    '.permission-helper', '.settings-theme-preview', '.settings-theme-preset', '@media (max-width: 900px)', '@media (max-width: 620px)']) {
    assert.ok(CSS.includes(sel), `settings UX CSS ships ${sel}`);
  }
  assert.ok(CSS.includes('grid-template-columns: 236px minmax(0, 1fr)'), 'desktop sidebar + content grid');
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.ok(tail.includes('.settings-layout') && tail.includes('.settings-switch') && tail.includes('.permission-helper'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'settings UX CSS uses theme tokens only (no fixed hex colours)');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets in settings UX CSS');
});

// ---------------------------------------------------------------------------
// Navigation model + search consistency
// ---------------------------------------------------------------------------
test('V6.5 settings UX nav model: every canonical card plus the 5 supplemental panels maps to exactly one grouped entry', () => {
  const h = createHarness({});
  const api = h.api;
  const ids = [...api.SETTINGS_NAV_IDS];
  const canonical = [...api.getSettingsSearchSectionIds()];
  assert.equal(ids.length, 20, '15 canonical + sharing + capture + themes + plugins + system-permissions');
  assert.equal(new Set(ids).size, 20, 'no duplicate nav entry');
  assert.deepEqual(ids.slice().sort(), [...canonical, 'sharing', 'capture', 'themes', 'plugins', 'system-permissions'].sort());
  const seen = new Set();
  for (const group of api.SETTINGS_NAV_GROUPS) {
    assert.ok(group.id && group.label && Array.isArray(group.entries) && group.entries.length, 'group has id/label/entries');
    for (const entry of group.entries) {
      assert.equal(seen.has(entry), false, `${entry} appears in exactly one group`);
      seen.add(entry);
      const desc = api.settingsNavDescriptor(entry);
      assert.ok(desc && desc.titleEn, `${entry} has a nav label`);
    }
  }
  assert.equal(seen.size, 20);
  const groupIds = api.SETTINGS_NAV_GROUPS.map((g) => g.id);
  for (const id of ['account', 'general', 'appearance', 'extensions', 'data', 'system']) assert.ok(groupIds.includes(id));
  const extension = api.SETTINGS_NAV_GROUPS.find((g) => g.id === 'extensions');
  for (const id of ['plugins', 'system-permissions', 'permissions', 'sharing', 'capture']) assert.ok(extension.entries.includes(id));

  // Panel descriptors are independently searchable and cannot collide with the
  // canonical/supplemental matches pinned by the existing suites.
  for (const query of ['logo motion', 'sharing', 'capture', 'concurrency', 'font size', 'account google', 'exact account', 'Updates']) {
    const f = api.filterSettingsSections(query);
    assert.equal(f.panelMatches.length, 0, `${query} does not match a new panel`);
  }
  const themes = api.filterSettingsSections('secondary colour picker');
  assert.ok(themes.panelMatches.includes('themes'));
  const plugin = api.filterSettingsSections('plugin');
  assert.ok(plugin.panelMatches.includes('plugins'));
  const perms = api.filterSettingsSections('tcc');
  assert.ok(perms.panelMatches.includes('system-permissions'));
  assert.equal(api.filterSettingsSections('zzz-no-such-setting').panelMatches.length, 0);
  assert.equal(api.SETTINGS_PANEL_IDS.length, 3);
});

test('V6.5 settings UX VM: Settings renders the grouped sidebar with aria-current, keeps all 15 cards and filters nav + content together', async () => {
  const plugins = [{
    id: 'demo-plugin', name: 'Demo Plugin', description: 'A fixture plugin.', type: 'tool', publisher: 'fixture',
    source: 'owner-created', installedVersion: '1.0.0', enabled: false, state: 'disabled',
    permissions: ['project:read', 'files:project-read'],
  }];
  const h = createHarness({ url: CODE_BOOT, plugins });
  let html = await enterSettings(h);
  await tick();
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;

  assert.ok(html.includes('class="settings-layout"'));
  assert.ok(html.includes('class="settings-sidebar"'));
  assert.equal(count(html, 'data-settings-nav="'), 20, 'one sidebar entry per destination');
  assert.equal(count(html, 'data-settings-section='), 15, 'canonical cards still rendered once');
  assert.equal(count(html, 'data-settings-card="themes"'), 1);
  assert.equal(count(html, 'data-settings-card="plugins"'), 1);
  assert.equal(count(html, 'data-settings-card="system-permissions"'), 1);
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(html), 'first entry is current by default');
  for (const label of ['Account &amp; Login', 'Appearance &amp; themes', 'Plugins &amp; permissions', 'Diagnostics &amp; updates']) assert.ok(html.includes(label), `group label ${label}`);
  for (const id of ['plugins', 'system-permissions', 'themes', 'sharing', 'capture']) assert.ok(new RegExp(`data-settings-nav="${id}"[^>]*`).test(html), `${id} nav entry exists`);

  // Search lives inside the sidebar, above the nav entries, with its status.
  const sidebarStart = html.indexOf('class="settings-sidebar"');
  const sidebarEnd = html.indexOf('</aside>', sidebarStart);
  const sidebar = html.slice(sidebarStart, sidebarEnd);
  assert.ok(sidebar.includes('id="v3-settings-search"') && sidebar.includes('type="search"'));
  assert.ok(sidebar.includes('id="v3-settings-search-status"'));
  assert.ok(sidebar.includes('id="v3-settings-search-clear"'));
  assert.ok(sidebar.includes('id="v3-settings-nav-status"'));
  assert.ok(sidebar.includes('data-settings-nav="plugins"'));
  assert.ok(html.indexOf('id="v3-settings-search"') < html.indexOf('id="v3-settings-sections"'), 'search is still part of the Settings panel');

  // Plugin rows show declared permissions and a real switch.
  assert.ok(html.includes('Demo Plugin'));
  assert.ok(html.includes('data-settings-plugin-toggle="demo-plugin"'));
  assert.ok(/aria-checked="false"[^>]*data-settings-plugin-toggle="demo-plugin"/.test(html));
  assert.ok(html.includes('project:read') && html.includes('files:project-read'));
  assert.ok(html.includes('What these permissions allow'));

  // Existing query totals/text remain byte-for-byte compatible.
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('sharing')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('capture')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”');

  // Typing filters content + nav together (hidden attributes, nothing removed).
  h.api.setSettingsSearchQuery('plugins');
  let filtered = h.getElement('#v3-view').innerHTML;
  assert.equal(count(filtered, 'data-settings-section='), 15);
  assert.ok(/data-settings-card="plugins"(?![^>]*hidden)/.test(filtered), 'plugins panel visible');
  assert.ok(/data-settings-card="themes"[^>]* hidden/.test(filtered), 'themes panel hidden');
  assert.ok(/data-settings-card="system-permissions"[^>]* hidden/.test(filtered));
  assert.ok(/data-settings-nav="plugins"(?![^>]*hidden)/.test(filtered), 'matching nav entry visible');
  assert.ok(/data-settings-nav="account"[^>]* hidden/.test(filtered), 'unmatched nav entry hidden');
  assert.ok(/data-settings-nav-group="account"[^>]* hidden/.test(filtered), 'empty group hidden');
  assert.ok(filtered.includes('value="plugins"'), 'query stays in the sidebar field');
  assert.ok(filtered.includes('id="v3-settings-nav-status"'));
  assert.ok(/data-settings-nav="plugins"[^>]*aria-current="true"/.test(filtered), 'first visible match becomes current while filtering');

  // A panel-only query reports a truthful count and visible panel.
  h.api.setSettingsSearchQuery('tcc');
  filtered = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="system-permissions"(?![^>]*hidden)/.test(filtered));
  assert.ok(h.api.settingsSearchStatusText(h.api.filterSettingsSections('tcc')).includes('matching settings panel'));
  assert.ok(/data-settings-nav="system-permissions"(?![^>]*hidden)/.test(filtered));

  // Empty state is explicit in nav and content; clearing restores everything.
  h.api.setSettingsSearchQuery('zzz-no-such-setting');
  filtered = h.getElement('#v3-view').innerHTML;
  assert.ok(filtered.includes('data-settings-nav-empty="1"'));
  assert.ok(filtered.includes('No sections match'));
  assert.ok(filtered.includes('No settings match'));
  assert.equal(count(filtered, 'data-settings-nav="'), 20, 'nav entries are hidden, never removed');
  assert.ok(!/data-settings-nav="account"(?![^>]*hidden)/.test(filtered));

  h.api.clearSettingsSearch({ focus: false });
  filtered = h.getElement('#v3-view').innerHTML;
  assert.equal(filtered.includes('data-settings-nav-empty="1"'), false);
  assert.ok(!/data-settings-nav="account"[^>]* hidden/.test(filtered));
  assert.ok(!/data-settings-card="themes"[^>]* hidden/.test(filtered));
  assert.equal(count(filtered, 'data-settings-nav="'), 20);
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(filtered), 'default entry is current again');

  // Sidebar click scrolls/focuses the mapped card and sets the active state.
  assert.equal(h.api.selectSettingsNav('plugins'), true);
  assert.equal(h.api.getSettingsActiveSectionId(), 'plugins');
  assert.equal(h.document.activeElement, h.getElement('[data-settings-card="plugins"]'), 'the plugins card receives focus');
  assert.ok(h.getElement('[data-settings-card="plugins"]').getAttribute('tabindex') === '-1');
  h.api.renderSettings();
  assert.ok(/data-settings-nav="plugins"[^>]*aria-current="true"/.test(h.getElement('#v3-view').innerHTML), 'active nav state survives a re-render');
  assert.ok(!/data-settings-nav="account"[^>]*aria-current/.test(h.getElement('#v3-view').innerHTML));

  // A registry result maps to the new themes panel and marks its nav current.
  h.api.setSettingsSearchQuery('');
  assert.equal(h.api.openSettingsRegistryResult({ dataset: { settingsCardTarget: 'themes' } }), true);
  assert.equal(h.api.getSettingsActiveSectionId(), 'themes');

  // Mobile: nav body starts collapsed, the toggle opens it; desktop stays open.
  h.context.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  h.api.setSettingsSearchQuery('');
  let mobile = h.getElement('#v3-view').innerHTML;
  assert.ok(/id="v3-settings-nav-body" hidden/.test(mobile), 'narrow viewport collapses the sidebar body');
  assert.ok(/id="v3-settings-nav-toggle"[^>]*aria-expanded="false"/.test(mobile));
  h.api.toggleSettingsNavCompact();
  mobile = h.getElement('#v3-view').innerHTML;
  assert.ok(!/id="v3-settings-nav-body" hidden/.test(mobile));
  assert.ok(/id="v3-settings-nav-toggle"[^>]*aria-expanded="true"/.test(mobile));
  h.context.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  h.api.setSettingsSearchQuery('');
  assert.ok(!/id="v3-settings-nav-body" hidden/.test(h.getElement('#v3-view').innerHTML), 'desktop always shows the sidebar body');
});

// ---------------------------------------------------------------------------
// Custom theme helpers
// ---------------------------------------------------------------------------
test('V6.5 settings UX theme helpers: hex validation, WCAG contrast ink, derived CSS variables and presets', () => {
  const h = createHarness({});
  const api = h.api;
  assert.equal(api.normalizeThemeHexColor('#ABC'), '#aabbcc');
  assert.equal(api.normalizeThemeHexColor('1f4f78'), '#1f4f78');
  assert.ok(api.normalizeThemeHexColor('  #1F4F78  ') === '#1f4f78');
  for (const bad of ['', '#12', '#12345g', 'red', null, undefined, 'rgb(1,2,3)']) assert.equal(api.normalizeThemeHexColor(bad), null, `rejects ${String(bad)}`);
  assert.equal(api.themeContrastRatio('#ffffff', '#000000'), 21);
  assert.ok(Math.abs(api.themeContrastRatio('#777777', '#ffffff') - 4.478089453577214) < 0.001);
  assert.equal(api.themeContrastRatio('nope', '#ffffff'), 1);
  assert.equal(api.themeContrastGrade(7.1), 'AAA');
  assert.equal(api.themeContrastGrade(4.5), 'AA');
  assert.equal(api.themeContrastGrade(3), 'AA large');
  assert.equal(api.themeContrastGrade(2.9), 'Below AA');

  // Auto ink always reaches AA normal-text contrast, whichever background.
  for (const bg of ['#ffffff', '#000000', '#fef08a', '#1d4ed8', '#777777', '#ff00ff', '#22c55e', '#963d1e', '#0b1020']) {
    const ink = api.readableThemeInk(bg);
    assert.ok(ink === '#ffffff' || ink === '#000000');
    assert.ok(api.themeContrastRatio(bg, ink) >= 4.5, `${bg} ink ${ink} must be ≥ 4.5:1`);
  }

  for (const preset of api.CUSTOM_THEME_PRESETS) {
    assert.ok(preset.id && preset.label, 'preset has id/label');
    assert.ok(api.normalizeThemeHexColor(preset.primary) && api.normalizeThemeHexColor(preset.secondary), `${preset.id} colours valid`);
    assert.ok(api.themeContrastRatio(preset.primary, api.readableThemeInk(preset.primary)) >= 4.5);
  }
  assert.equal(api.CUSTOM_THEME_PRESETS.length, 6);

  const vars = api.buildCustomThemeVars('#1f4f78', '#e0a458', 'dark');
  assert.equal(vars['--accent'], '#1f4f78');
  assert.equal(vars['--warm'], '#e0a458');
  assert.equal(vars['--accent-ink'], api.readableThemeInk('#1f4f78'));
  assert.equal(vars['--v3-custom-primary-ink'], api.readableThemeInk('#1f4f78'));
  assert.equal(vars['--v3-custom-secondary-ink'], api.readableThemeInk('#e0a458'));
  assert.ok(vars['--accent-hover'] !== vars['--accent']);
  assert.ok(api.themeContrastRatio(vars['--accent'], vars['--accent-ink']) >= 4.5);
  assert.equal(api.buildCustomThemeVars('zzz', '#e0a458', 'light'), null);
  // Soft tint is derived from the resolved theme surface.
  const lightVars = api.buildCustomThemeVars('#1f4f78', '#e0a458', 'light');
  assert.notEqual(lightVars['--accent-soft'], vars['--accent-soft']);
  assert.equal(api.normalizeCustomTheme('{"primary":"#ABC","secondary":"#d7a25c"}').primary, '#aabbcc');
  assert.equal(api.normalizeCustomTheme({ primary: 'zzz', secondary: '#d7a25c' }), null);
  assert.equal(api.normalizeCustomTheme('not json'), null);
});

test('V6.5 settings UX theme VM: pickers + presets apply derived CSS vars live, persist per device, survive reload and reset', async () => {
  const h = createHarness({ url: CODE_BOOT });
  const api = h.api;
  const html = await enterSettings(h);
  assert.ok(/type="color"[^>]*id="v3-theme-primary"/.test(html), 'primary colour picker');
  assert.ok(/type="color"[^>]*id="v3-theme-secondary"/.test(html), 'secondary colour picker');
  assert.equal(count(html, 'data-theme-preset="'), 6, 'six quick presets');
  assert.ok(html.includes('id="v3-theme-reset"'));
  assert.ok(html.includes('id="v3-theme-preview"'));
  assert.ok(html.includes('id="v3-theme-contrast"'));
  assert.ok(html.includes('Primary ink') && html.includes('AA'));

  // Live colour picker input: vars apply immediately, ink is readable, stored.
  assert.equal(api.setCustomThemeColor('primary', '#1f4f78'), true);
  assert.equal(h.documentElement.style.getPropertyValue('--accent'), '#1f4f78');
  assert.equal(h.documentElement.style.getPropertyValue('--accent-ink'), api.readableThemeInk('#1f4f78'));
  assert.ok(api.themeContrastRatio(h.documentElement.style.getPropertyValue('--accent'), h.documentElement.style.getPropertyValue('--accent-ink')) >= 4.5);
  assert.equal(h.documentElement.dataset.customTheme, 'on');
  assert.deepEqual(JSON.parse(h.storage.get('shall.v3.customTheme')), { primary: '#1f4f78', secondary: api.currentThemeSelection().secondary });
  assert.equal(api.setCustomThemeColor('secondary', '#e0a458'), true);
  assert.equal(h.documentElement.style.getPropertyValue('--warm'), '#e0a458');
  assert.deepEqual(JSON.parse(h.storage.get('shall.v3.customTheme')), { primary: '#1f4f78', secondary: '#e0a458' });
  assert.equal(api.setCustomThemeColor('primary', 'not-a-colour'), false, 'invalid colour is ignored');
  assert.deepEqual(JSON.parse(h.storage.get('shall.v3.customTheme')), { primary: '#1f4f78', secondary: '#e0a458' });

  // Theme switches keep the custom accent; derived soft tint follows the
  // resolved theme surface and the theme preference still changes normally.
  api.applyTheme('dark');
  assert.equal(h.documentElement.dataset.theme, 'dark');
  assert.equal(h.documentElement.style.getPropertyValue('--accent'), '#1f4f78');
  const darkSoft = h.documentElement.style.getPropertyValue('--accent-soft');
  api.applyTheme('light');
  assert.equal(h.documentElement.dataset.theme, 'light');
  assert.equal(h.documentElement.style.getPropertyValue('--accent'), '#1f4f78');
  assert.notEqual(h.documentElement.style.getPropertyValue('--accent-soft'), darkSoft);
  assert.equal(h.storage.get('shall.v3.theme'), 'light', 'existing theme preference storage still works');

  // Preset click persists the paired palette and re-renders.
  api.applyCustomThemePreset('meadow');
  assert.deepEqual(JSON.parse(h.storage.get('shall.v3.customTheme')), { primary: '#21624a', secondary: '#c9953c' });
  assert.equal(h.documentElement.style.getPropertyValue('--accent'), '#21624a');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('aria-pressed="true"'), 'active preset is reflected in markup');

  // Reload simulation: a fresh harness with the stored device palette applies
  // the same derived variables as soon as the theme initialises.
  const reloaded = createHarness({ storage: { 'shall.v3.customTheme': h.storage.get('shall.v3.customTheme') } });
  reloaded.api.applyTheme('light');
  assert.equal(reloaded.documentElement.style.getPropertyValue('--accent'), '#21624a');
  assert.equal(reloaded.documentElement.style.getPropertyValue('--accent-ink'), api.readableThemeInk('#21624a'));
  assert.equal(reloaded.documentElement.dataset.customTheme, 'on');

  // Reset removes every inline property and the stored palette → theme defaults.
  api.resetCustomTheme();
  assert.equal(h.storage.has('shall.v3.customTheme'), false);
  assert.equal(h.documentElement.style.getPropertyValue('--accent'), '');
  assert.equal(h.documentElement.style.getPropertyValue('--warm'), '');
  assert.equal(h.documentElement.dataset.customTheme, undefined);
  assert.ok(/id="v3-theme-reset"/.test(h.getElement('#v3-view').innerHTML));
  // The delegated input/click handlers route colour + preset + reset controls.
  api.handleViewChange({ target: { dataset: { customThemeColor: 'primary' }, value: '#5b2f6b' } });
  assert.equal(h.documentElement.style.getPropertyValue('--accent'), '#5b2f6b');
  clickView(h, { themeReset: '1' }, { id: 'v3-theme-reset' });
  assert.equal(h.storage.has('shall.v3.customTheme'), false);
});

// ---------------------------------------------------------------------------
// Plugins toggle ⇄ real lifecycle routes
// ---------------------------------------------------------------------------
function fixturePlugin(over = {}) {
  return {
    id: 'demo-plugin', name: 'Demo Plugin', description: 'A fixture plugin.', type: 'tool', publisher: 'fixture',
    source: 'owner-created', installedVersion: '1.0.0', enabled: false, state: 'disabled',
    permissions: ['project:read', 'files:project-read'], ...over,
  };
}

test('V6.5 settings UX VM: Plugins switches call the real enable/disable routes with acknowledgement, cancel sends nothing and failures fail closed', async () => {
  const h = createHarness({ url: CODE_BOOT, plugins: [fixturePlugin()] });
  await enterSettings(h);
  await tick();
  h.api.renderSettings();
  let html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('Demo Plugin'));
  assert.ok(html.includes('v1.0.0'));
  assert.ok(html.includes('data-settings-plugin-toggle="demo-plugin"'));

  // Cancel the explicit permission review → no request, plugin stays disabled.
  h.context.confirm = () => false;
  const beforeCalls = h.fetchCalls.length;
  assert.equal(await h.api.toggleSettingsPlugin('demo-plugin'), false);
  assert.equal(h.fetchCalls.length, beforeCalls, 'cancelled review sends nothing');
  assert.equal(h.data.plugins[0].enabled, false);
  assert.equal(h.api.state.plugins[0].enabled, false);

  // Confirm → POST /enable with the explicit permission acknowledgement true.
  h.context.confirm = () => true;
  assert.equal(await h.api.toggleSettingsPlugin('demo-plugin'), true);
  const enableCall = h.fetchDetails.find((d) => d.method === 'POST' && /\/api\/v1\/plugins\/demo-plugin\/enable$/.test(d.raw));
  assert.ok(enableCall, 'enable endpoint called');
  assert.deepEqual(JSON.parse(enableCall.body), { acknowledgePermissions: true });
  assert.equal(h.data.plugins[0].enabled, true);
  assert.equal(h.api.state.plugins[0].enabled, true, 'state comes from the runtime response');
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/aria-checked="true"[^>]*data-settings-plugin-toggle="demo-plugin"/.test(html), 'switch shows the runtime enabled state');
  assert.ok(html.includes('Disable Demo Plugin'), 'switch aria-label reflects the next action');

  // Disable → the real POST /disable route; state is flipped only by the response.
  assert.equal(await h.api.toggleSettingsPlugin('demo-plugin'), true);
  const disableCall = h.fetchDetails.find((d) => d.method === 'POST' && /\/api\/v1\/plugins\/demo-plugin\/disable$/.test(d.raw));
  assert.ok(disableCall, 'disable endpoint called');
  assert.deepEqual(JSON.parse(disableCall.body), {});
  assert.equal(h.data.plugins[0].enabled, false);
  assert.equal(h.api.state.plugins[0].enabled, false);

  // Unknown plugin ids never call the API.
  const known = h.fetchCalls.length;
  assert.equal(await h.api.toggleSettingsPlugin('no-such-plugin'), false);
  assert.equal(h.fetchCalls.length, known);

  // A 403 enable response fails closed: the plugin stays disabled and the
  // panel reports the runtime error instead of inventing an enabled state.
  const failing = createHarness({
    url: CODE_BOOT, plugins: [fixturePlugin({ id: 'denied-plugin', name: 'Denied Plugin' })],
    onPluginAction: ({ pathname, jsonResponse }) => pathname.endsWith('/enable')
      ? jsonResponse({ error: 'owner approval required' }, 403)
      : jsonResponse({ error: 'unexpected' }, 500),
  });
  await enterSettings(failing);
  await tick();
  failing.api.renderSettings();
  assert.equal(await failing.api.toggleSettingsPlugin('denied-plugin'), false);
  assert.equal(failing.data.plugins[0].enabled, false, 'failed enable left the runtime state disabled');
  assert.equal(failing.api.state.plugins.find((p) => p.id === 'denied-plugin').enabled, false, 'no optimistic enabled state');
  assert.ok(/owner approval required/.test(failing.api.getSettingsPluginsMeta().error || ''), 'runtime error is surfaced');
  assert.ok(failing.getElement('#v3-view').innerHTML.includes('data-settings-plugin-toggle="denied-plugin"'));
});

// ---------------------------------------------------------------------------
// System permissions: honest helper rows + plugin capability summary
// ---------------------------------------------------------------------------
test('V6.5 settings UX VM: System permissions are honest disabled helpers; capabilities derive only from real installed plugin manifests', async () => {
  const plugins = [
    fixturePlugin(),
    fixturePlugin({ id: 'other-plugin', name: 'Other Plugin', enabled: true, state: 'enabled', permissions: ['project:read', 'network:loopback', 'weird:cap'] }),
  ];
  const h = createHarness({ url: CODE_BOOT, plugins });
  await enterSettings(h);
  await tick();
  h.api.renderSettings();
  const html = h.getElement('#v3-view').innerHTML;
  const api = h.api;

  for (const row of ['accessibility', 'screen-recording', 'notifications', 'local-network', 'project-files']) {
    assert.ok(html.includes(`data-system-permission="${row}"`), `${row} row rendered`);
    assert.ok(html.includes(`disabled data-system-permission-toggle="${row}"`), `${row} toggle is disabled`);
    assert.ok(html.includes(`data-permission-helper="${row}"`), `${row} has an info/helper disclosure`);
  }
  assert.equal(count(html, 'data-system-permission="'), 5);
  assert.equal(count(html, 'data-permission-helper="'), 5);
  assert.ok(html.includes('Info &amp; helper — what this is and how to grant it'));
  assert.ok(html.includes('What it is for') && html.includes('What the toggle enables') && html.includes('Risk &amp; privacy') && html.includes('How to grant it'));
  assert.ok(html.includes('Unsupported by this runtime'), 'accessibility honestly unsupported');
  assert.ok(html.includes('Unknown — not verified'), 'screen recording state unknown, never claimed live');
  assert.ok(html.includes('Unknown — in-app only'));
  assert.ok(html.includes('Policy-managed (plugin capability)'));
  assert.ok(html.includes('reveals') || html.includes('honest defaults'));

  for (const row of api.SYSTEM_PERMISSION_ROWS) {
    assert.ok(row.id && row.title && row.status && row.summary && row.whatItIsFor && row.toggleEnables && row.risk);
    assert.ok(Array.isArray(row.howToGrant) && row.howToGrant.length >= 2, `${row.id} has helper steps`);
    assert.ok(row.note && row.note.length > 10);
    if (row.goto) assert.ok(api.SETTINGS_NAV_IDS.includes(row.goto.id), `${row.id} goto points at a real settings nav entry`);
  }

  // Capability rows come from the installed manifests, not invented state.
  assert.ok(html.includes('data-plugin-capability="project:read"'));
  assert.ok(html.includes('data-plugin-capability="network:loopback"'));
  assert.ok(html.includes('data-plugin-capability="weird:cap"'));
  assert.ok(html.includes('No description is registered in this build.'), 'unknown capability has an honest fallback description');
  assert.ok(html.includes('Make local loopback network requests only'), 'capability helpers explain what it is for');
  assert.ok(html.includes('Requested by:'), 'capability rows name the requesting plugins');
  const usage = api.settingsPluginCapabilityUsage(api.state.plugins);
  assert.equal(usage.find((u) => u.permission === 'project:read').requestedBy.length, 2);
  assert.deepEqual(Array.from(usage, (u) => u.permission), ['files:project-read', 'network:loopback', 'project:read', 'weird:cap']);
  assert.ok(usage.find((u) => u.permission === 'weird:cap').requestedBy[0].enabled === true);
  assert.equal(api.settingsPluginCapabilityUsage([]).length, 0);

  // Every documented plugin permission has a helper description.
  for (const permission of ['project:read', 'prompt:write', 'backlog:write', 'progress:write', 'artifact:write', 'notification:send', 'network:loopback', 'files:project-read', 'config:read', 'ui:panel']) {
    assert.ok(api.PLUGIN_PERMISSION_HELP[permission], `${permission} described`);
    assert.notEqual(api.pluginPermissionDescription(permission), api.pluginPermissionDescription('weird:cap'));
  }

  // No permission-state guesses in the fetch log (existing routes only).
  for (const call of h.fetchDetails) {
    const pathname = new URL(call.raw, 'http://x').pathname;
    assert.ok(!/system[-_]?permissions/i.test(pathname), `no invented route ${pathname}`);
    assert.ok(!/\/api\/v1\/permissions\/state/.test(pathname), `no invented route ${pathname}`);
  }
  // The shared permission workspace card is still present (real execution mode).
  assert.ok(html.includes('data-settings-section="permissions"'));
});
