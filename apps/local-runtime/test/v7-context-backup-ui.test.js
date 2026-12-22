// V7 Data & Memory UI (C3 Context Manager · C4 encrypted backup / staged restore)
//
// Node VM tests run the REAL v3-client.js / v3-style.css source with the real
// pure modules injected and a mocked fetch boundary. No network and no browser
// needed. The opt-in Chromium proof lives in
// v7-context-backup-ui-live-e2e.test.js.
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
    if (pathname.startsWith('/api/v1/v7/')) {
      if (typeof options.onV7 === 'function') return options.onV7({ pathname, method, body: reqBody, raw, url: u, jsonResponse });
      return jsonResponse({ error: 'v7 fixture not configured', code: 'test/not-configured' }, 404);
    }
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: options.width || 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  // Controllable timers: the V7 poll scheduling test steps the 15 s callback
  // explicitly instead of sleeping. Other timers are inert like the w202 harness.
  let timerSeq = 0;
  const timers = [];
  function fakeSetTimeout(fn, ms) { timerSeq += 1; timers.push({ id: timerSeq, fn, ms, cleared: false }); return timerSeq; }
  function fakeClearTimeout(id) { const entry = timers.find((timer) => timer.id === id); if (entry) entry.cleared = true; }
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion, ...settingsRegistry,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, setInterval() { return 0; }, clearInterval() {},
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
    'SETTINGS_V7_CONTROLS_SEARCH', 'V7_CONTROLS', 'settingsV7Ui', 'settingsV7ControlsHtml', 'settingsV7ControlsBodyHtml',
    'paintSettingsV7ControlsPanel', 'loadSettingsV7', 'refreshSettingsV7', 'scheduleSettingsV7Polling',
    'stopSettingsV7Polling', 'v7LimitPayloadFromForm', 'handleSettingsV7FieldInput', 'saveSettingsV7Limit',
    'removeSettingsV7Limit', 'setSettingsV7HardwareProfile', 'v7CheckedPayload', 'v7UiError',
    'SETTINGS_V7_DATA_SEARCH', 'V7_DATA', 'V7_DATA_LOAD_REQUESTS', 'V7_DATA_LAYERS', 'V7_DATA_CATEGORIES',
    'V7_DATA_STATUSES', 'V7_DATA_ENTRY_ACTIONS', 'V7_DATA_PASSPHRASE_ID', 'settingsV7DataUi',
    'settingsV7DataHtml', 'settingsV7DataBodyHtml', 'paintSettingsV7DataPanel', 'loadSettingsV7Data',
    'refreshSettingsV7Data', 'v7DataUiError', 'v7DataSectionContentHtml', 'v7DataStatusBadge',
    'handleSettingsV7DataFieldInput', 'handleSettingsV7DataChange', 'createV7DataEntry',
    'v7DataEntryAction', 'rebuildV7DataContext', 'retrieveV7DataContext', 'summarizeV7DataContext',
    'saveV7DataPolicy', 'createV7DataBackup', 'verifyV7DataBackup', 'previewV7DataBackup',
    'stageV7DataBackup', 'commitV7DataStaging', 'discardV7DataStaging', 'planV7DataRetention',
    'applyV7DataRetention', 'v7DataFilteredEntries', 'v7DataRetentionPolicyFromForm',
    'v7DataValidateRestoreLists', 'v7DataRestoreBody', 'v7DataSplitList', 'v7DataReadPassphrase',
    'v7DataClearPassphrase', 'v7DataPassphraseForCall',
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
    timers,
    pendingTimers: (ms) => timers.filter((timer) => !timer.cleared && (ms === undefined || timer.ms === ms)),
    runTimer(timer) { timer.cleared = true; return timer.fn(); },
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
// Deterministic w221-shaped fixtures. They mirror the fields the real owner
// routes return (context status/list/policies/audit, backup status/list/
// sources/security/staging, preview/verify/stage/commit results) — no invented
// response fields are required by the client.
// ---------------------------------------------------------------------------
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const STRONG = 'synthetic-v7data-ui-passphrase-2026';
const OTHER = 'another-synthetic-v7data-passphrase-2026';
const sha = (ch) => ch.repeat(64);

function makeV7DataServer() {
  const server = {
    requests: [], posts: [], override: null, forcedStatus: null,
    seq: 100, revision: 5, indexGeneration: 2,
    entries: [
      { id: 'entry-1', layer: 'project_knowledge', category: 'decision', title: 'Project uses local models',
        content: 'Runtime policy: contact [REDACTED:email] before sharing.', excerpt: 'Runtime policy: contact [REDACTED:email] before sharing.',
        topic: 'runtime', tags: ['policy'], scope: { projectId: 'p1' }, source: { type: 'owner', ref: null, capturedAt: iso(T0) },
        owner: 'owner', trustLevel: 'trusted', status: 'approved', pinned: true, providerDestination: 'local',
        createdAt: iso(T0 - 1000), updatedAt: iso(T0), approvedBy: 'owner', approvedAt: iso(T0 - 500),
        reviewAt: iso(T0 + 90 * 86400000), lastReviewedAt: null, reviewIntervalDays: 90, expiresAt: null,
        excludedAt: null, revokedAt: null, expiredAt: null, deletedAt: null, transferredFrom: null,
        redaction: { count: 1, kinds: ['email'] }, stale: false, instructionalAuthority: true },
      { id: 'entry-2', layer: 'personal_preference', category: 'preference', title: 'Email digest preference',
        content: 'Prefer short bullets in status updates.', excerpt: 'Prefer short bullets in status updates.',
        topic: null, tags: [], scope: { ownerId: 'owner' }, source: { type: 'email', ref: 'mail-1', capturedAt: iso(T0) },
        owner: 'owner', trustLevel: 'untrusted', status: 'proposed', pinned: false, providerDestination: 'local',
        createdAt: iso(T0 - 800), updatedAt: iso(T0 - 800), approvedBy: null, approvedAt: null,
        reviewAt: iso(T0 + 90 * 86400000), lastReviewedAt: null, reviewIntervalDays: 90, expiresAt: null,
        excludedAt: null, revokedAt: null, expiredAt: null, deletedAt: null, transferredFrom: null,
        redaction: { count: 0, kinds: [] }, stale: false, instructionalAuthority: false },
    ],
    policies: [],
    audit: [
      { id: 'aud-1', seq: 1, action: 'create', at: iso(T0 - 1000), entryId: 'entry-1', actor: 'owner', layer: 'project_knowledge', category: 'decision', status: 'approved', trustLevel: 'trusted', sourceType: 'owner' },
      { id: 'aud-2', seq: 2, action: 'approve', at: iso(T0 - 500), entryId: 'entry-1', actor: 'owner', layer: 'project_knowledge', status: 'approved', trustLevel: 'trusted' },
    ],
    backups: [{
      id: 'v7b_fixture-1', createdAt: iso(T0), bytes: 2048, archiveSha256: sha('a'), archiveFile: 'v7b_fixture-1.shallenc',
      sources: ['settings', 'attachments'],
      manifest: {
        format: 'shall.encryptedBackup.v1', version: 1, backupId: 'v7b_fixture-1', createdAt: iso(T0), app: 'shall-local-runtime-v7',
        accountId: 'owner', schema: { version: 67 },
        files: [
          { path: 'profile/attachments/welcome.txt', size: 42, sha256: sha('b'), mode: 420, mtimeMs: T0 },
          { path: 'profile/settings/brand.json', size: 100, sha256: sha('c'), mode: 420, mtimeMs: T0 },
        ],
        excluded: [{ path: 'profile/attachments/.env', rule: 'dotfile-secret' }],
        runtimeExcludedFields: [], runtimeCounts: { schedules: 0, devices: 0, approvals: 0, inFlightWrites: 0 },
        counts: { files: 2, bytes: 142, excludedFiles: 1, excludedRuntimeFields: 0 },
        security: { epochs: { access: 1, device: 2, publication: 0 }, revoked: [], published: [] },
      },
    }],
    staging: [{
      stagingId: 'stg_' + 'a'.repeat(20), archiveId: 'v7b_fixture-1', createdAt: iso(T0 - 100),
      baseFingerprint: 'fp-fixture-1', selection: null, replacePaths: [], overwriteExisting: false,
      stagedFileCount: 1, preservedFileCount: 0, committedAt: null,
    }],
    sources: {
      sources: [
        { id: 'settings', label: 'Profile settings', kind: 'files', available: true, fileCount: 1, bytes: 100 },
        { id: 'attachments', label: 'Attachments', kind: 'directory', available: true, fileCount: 1, bytes: 42 },
        { id: 'previews', label: 'Previews', kind: 'directory', available: false, fileCount: 0, bytes: 0 },
        { id: 'game-projects', label: 'Game projects', kind: 'directory', available: false, fileCount: 0, bytes: 0 },
        { id: 'safe-snapshot', label: 'Safe profile snapshot', kind: 'snapshot', available: true, fileCount: 1 },
      ],
      defaultExclusions: 'encryptedBackup default secret path denylist + caller excludeGlobs',
    },
    security: {
      ok: true, stateKey: 'v7.backup.state.v1', source: 'persisted-ledger',
      security: {
        epochs: { access: 1, device: 2, publication: 0 },
        revoked: [{ id: 'device:dev-fixture', subject: 'dev-fixture', revokedAt: iso(T0 - 50) }],
        published: [{ key: 'pub-fixture', at: iso(T0 - 40) }],
      },
    },
    retention: null,
    passphraseSeamConfigured: false,
  };

  server.contextStatus = () => {
    const statuses = ['proposed', 'approved', 'excluded', 'expired', 'revoked', 'deleted'];
    const layers = ['personal_preference', 'workspace_rule', 'project_knowledge', 'run_state', 'shared_knowledge'];
    const byStatus = {}; for (const s of statuses) byStatus[s] = server.entries.filter((e) => e.status === s).length;
    const byLayer = {}; for (const l of layers) byLayer[l] = server.entries.filter((e) => e.layer === l).length;
    return {
      ok: true, stateKey: 'v7.context.state.v1', schema: 'shall.v7Context.state.v1', version: 1, savedAt: iso(T0),
      revision: server.revision, indexGeneration: server.indexGeneration,
      counts: { entries: server.entries.length, audit: server.audit.length, policies: server.policies.length, byStatus, byLayer },
      cache: { revision: server.revision, indexGeneration: server.indexGeneration, summaries: 0, retrievals: 0 },
      policyCount: server.policies.length,
    };
  };
  server.backupStatus = () => ({
    ok: true, stateKey: 'v7.backup.state.v1', schema: 'shall.v7Backup.state.v1', version: 1, savedAt: iso(T0),
    backupCount: server.backups.length, stagingCount: server.staging.filter((s) => !s.committedAt).length,
    sourceIds: ['settings', 'attachments', 'previews', 'game-projects', 'safe-snapshot'], retention: server.retention,
    securitySource: 'persisted-ledger', archiveDir: 'v7-backups/archives', stagingDir: 'v7-backup-staging',
    restoreDir: 'v7-backup-restore', profileDirConfigured: true, passphraseSeamConfigured: server.passphraseSeamConfigured,
    requiresReconciliation: true, runtimeInactive: true,
  });
  server.auditPush = (action, fields = {}) => {
    const seq = server.audit.length + 1;
    server.audit.push({ id: `aud-${seq}`, seq, action, at: iso(T0 + seq * 10), actor: 'owner', ...fields });
  };
  server.allowedDestinations = (scope) => {
    const projectId = scope && scope.projectId;
    const policy = projectId ? server.policies.find((p) => p.projectId === projectId) : null;
    return policy ? policy.approvedProviderDestinations : ['local'];
  };
  server.previewFor = (backup, body = {}) => {
    const files = backup.manifest.files;
    const selected = Array.isArray(body.selection) ? body.selection : files.map((f) => f.path);
    const replace = new Set(Array.isArray(body.replacePaths) ? body.replacePaths : []);
    const actions = files.filter((f) => selected.includes(f.path)).map((f) => ({
      path: f.path,
      action: f.path === 'profile/settings/brand.json'
        ? (replace.has(f.path) ? 'replace' : 'keep-current')
        : 'add',
      ...(f.path === 'profile/settings/brand.json' ? { reason: replace.has(f.path) ? 'current-newer-explicitly-overwritten' : 'current-newer', requiresConfirmation: true } : {}),
      size: f.size, mode: f.mode, sha256: f.sha256, mtimeMs: f.mtimeMs,
    }));
    return {
      ok: true, issues: [], checks: { integrity: 'verified', account: 'ok', schema: 'ok', space: 'ok', security: 'ok' },
      backup: { id: backup.id, createdAt: backup.createdAt, files: files.length, bytes: backup.manifest.counts.bytes, excludedFiles: 1 },
      selection: { requested: Array.isArray(body.selection) ? body.selection : null, selected, notSelected: files.map((f) => f.path).filter((p) => !selected.includes(p)) },
      actions,
      summary: {
        add: actions.filter((a) => a.action === 'add').length, replace: actions.filter((a) => a.action === 'replace').length,
        unchanged: actions.filter((a) => a.action === 'unchanged').length, keepCurrent: actions.filter((a) => a.action === 'keep-current').length,
        notSelected: files.length - selected.length, bytesToWrite: actions.filter((a) => a.action === 'add' || a.action === 'replace').reduce((sum, a) => sum + a.size, 0),
      },
      runtime: { counts: { schedules: 0, devices: 0, approvals: 0, inFlightWrites: 0 }, suppressed: [], allInactive: true, requiresReconciliation: true },
      security: {
        ok: true, revokedSubjects: [], publishedKeyCount: 0,
        backupEpochs: backup.manifest.security.epochs, currentEpochs: { access: 1, device: 2, publication: 0 },
      },
    };
  };

  server.handle = ({ pathname, method, body: reqBody, url, jsonResponse }) => {
    const search = url && url.search ? url.search : '';
    server.requests.push(`${method} ${pathname}${search}`);
    let parsed = null;
    if (reqBody != null) { try { parsed = JSON.parse(reqBody); } catch { parsed = reqBody; } }
    server.posts.push({ method, pathname, search, body: parsed });
    if (typeof server.override === 'function') {
      const overridden = server.override({ pathname, method, search, body: parsed, url, jsonResponse });
      if (overridden !== undefined) return overridden;
    }
    if (server.forcedStatus) {
      const status = server.forcedStatus;
      return jsonResponse({ error: status === 401 ? 'not signed in' : 'forbidden', code: status === 401 ? 'auth/not-signed-in' : 'authz/route-not-wired' }, status);
    }
    const json = parsed && typeof parsed === 'object' ? parsed : {};

    // ---- context routes ---------------------------------------------------
    if (method === 'GET' && pathname === '/api/v1/v7/context/status') return jsonResponse(server.contextStatus());
    if (method === 'GET' && pathname === '/api/v1/v7/context/entries') {
      return jsonResponse({ entries: server.entries, count: server.entries.length, revision: server.revision, indexGeneration: server.indexGeneration });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/context/entries') {
      server.seq += 1;
      const id = `entry-${server.seq}`;
      const external = ['file', 'email', 'webpage', 'plugin', 'model'].includes(json.source && json.source.type);
      const entry = {
        id, layer: json.layer, category: json.category, title: json.title, content: json.content,
        excerpt: String(json.content || '').slice(0, 160), topic: json.topic ?? null, tags: json.tags || [],
        scope: json.scope, source: json.source || { type: 'owner', ref: null, capturedAt: iso(T0) }, owner: 'owner',
        trustLevel: external ? 'untrusted' : 'trusted', status: 'proposed', pinned: false, providerDestination: 'local',
        createdAt: iso(T0 + 5), updatedAt: iso(T0 + 5), approvedBy: null, approvedAt: null,
        reviewAt: iso(T0 + 5 + 90 * 86400000), lastReviewedAt: null, reviewIntervalDays: 90, expiresAt: null,
        excludedAt: null, revokedAt: null, expiredAt: null, deletedAt: null, transferredFrom: null,
        redaction: { count: 0, kinds: [] }, stale: false, instructionalAuthority: false,
      };
      server.entries.push(entry);
      server.revision += 1;
      server.auditPush('create', { entryId: id, layer: entry.layer, category: entry.category, status: entry.status, trustLevel: entry.trustLevel, sourceType: 'owner' });
      return jsonResponse({ entry }, 201);
    }
    let match = pathname.match(/^\/api\/v1\/v7\/context\/entries\/([^/]+)\/(approve|pin|exclude|revoke|review|delete)$/);
    if (method === 'POST' && match) {
      const id = decodeURIComponent(match[1]); const action = match[2];
      const entry = server.entries.find((e) => e.id === id);
      if (!entry) return jsonResponse({ error: `context entry not found: ${id}`, code: 'context/not-found' }, 404);
      if (action === 'approve') {
        if (entry.status !== 'proposed') return jsonResponse({ error: 'context/invalid-transition: cannot approve', code: 'context/invalid-transition' }, 409);
        const external = ['file', 'email', 'webpage', 'plugin', 'model'].includes(entry.source && entry.source.type);
        entry.status = 'approved'; if (external && entry.trustLevel === 'untrusted') entry.trustLevel = 'reviewed';
        entry.approvedBy = 'owner'; entry.approvedAt = iso(T0 + 6); entry.instructionalAuthority = !external;
      } else if (action === 'pin') {
        entry.pinned = json.pinned !== false;
      } else if (action === 'exclude') {
        entry.status = 'excluded'; entry.excludedAt = iso(T0 + 6); entry.pinned = false;
      } else if (action === 'revoke') {
        entry.status = 'revoked'; entry.revokedAt = iso(T0 + 6); entry.pinned = false; entry.instructionalAuthority = false;
      } else if (action === 'review') {
        entry.lastReviewedAt = iso(T0 + 6); entry.reviewAt = iso(T0 + 6 + 90 * 86400000);
      } else if (action === 'delete') {
        entry.status = 'deleted'; entry.deletedAt = iso(T0 + 6); entry.title = null; entry.content = null; entry.excerpt = null;
        entry.scope = null; entry.source = null; entry.trustLevel = null; entry.pinned = false; entry.instructionalAuthority = false;
      }
      entry.updatedAt = iso(T0 + 6);
      server.revision += 1;
      server.auditPush(action === 'delete' ? 'delete' : action, { entryId: id, layer: entry.layer });
      return jsonResponse({ entry });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/context/rebuild') {
      server.indexGeneration += 1; server.revision += 1;
      const indexed = server.entries.filter((e) => e.status === 'approved').length;
      server.auditPush('rebuild', { layer: 'project_knowledge', indexed: indexed, indexGeneration: server.indexGeneration });
      return jsonResponse({ rebuild: { rebuilt: true, at: iso(T0 + 7), revision: server.revision, indexGeneration: server.indexGeneration, indexed } });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/context/retrieve') {
      const destination = json.providerDestination || 'local';
      const allowed = server.allowedDestinations(json.scope).includes(destination);
      const base = {
        revision: server.revision, indexGeneration: server.indexGeneration, at: iso(T0 + 8), query: json.query || '',
        scope: json.scope, providerDestination: destination, maxContentChars: null,
      };
      if (!allowed) {
        return jsonResponse({ allowed: false, code: 'provider_destination_not_approved', message: `provider destination ${destination} is not approved for project ${json.scope && json.scope.projectId}`, projectId: json.scope && json.scope.projectId, providerDestination: destination, approvedProviderDestinations: server.allowedDestinations(json.scope), sensitivity: 'sensitive', revision: server.revision, indexGeneration: server.indexGeneration, at: iso(T0 + 8), query: json.query || '', scope: json.scope, maxContentChars: null, requirements: [], items: [], contradictions: [], total: 0, returned: 0, counts: { requirements: 0, memoriesTotal: 0, memoriesReturned: 0, contradictions: 0 } });
      }
      const terms = String(json.query || '').toLowerCase().split(/\s+/).filter(Boolean);
      const items = server.entries.filter((entry) => entry.status === 'approved' && entry.providerDestination === destination
        && ((entry.scope && entry.scope.projectId === json.scope.projectId) || (entry.scope && entry.scope.ownerId === json.scope.ownerId))
        && terms.every((term) => `${entry.title} ${entry.content} ${entry.topic || ''}`.toLowerCase().includes(term)))
        .map((entry, index) => ({ ...entry, itemType: 'memory', score: 3, truncated: false, overridden: false, overriddenBy: null, rank: index + 1 }));
      return jsonResponse({ ...base, allowed: true, requirements: [], items, contradictions: [], total: items.length, returned: items.length, counts: { requirements: 0, memoriesTotal: items.length, memoriesReturned: items.length, contradictions: 0 } });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/context/summarize') {
      const destination = json.providerDestination || 'local';
      const allowed = server.allowedDestinations(json.scope).includes(destination);
      if (!allowed) return jsonResponse({ allowed: false, code: 'provider_destination_not_approved', message: 'provider destination is not approved for this scope', projectId: json.scope && json.scope.projectId, providerDestination: destination, approvedProviderDestinations: server.allowedDestinations(json.scope), sensitivity: 'sensitive', revision: server.revision, indexGeneration: server.indexGeneration, at: iso(T0 + 8), scope: json.scope, total: 0, stale: 0, pinned: 0, byLayer: {}, byTrust: {}, entries: [] });
      const entries = server.entries.filter((entry) => entry.status === 'approved' && entry.providerDestination === destination && (entry.scope && (entry.scope.projectId === json.scope.projectId || entry.scope.ownerId === json.scope.ownerId)));
      const byLayer = {}; const byTrust = {};
      for (const entry of entries) { byLayer[entry.layer] = (byLayer[entry.layer] || 0) + 1; byTrust[entry.trustLevel] = (byTrust[entry.trustLevel] || 0) + 1; }
      const listed = entries.map((entry) => ({ id: entry.id, title: entry.title, layer: entry.layer, category: entry.category, trustLevel: entry.trustLevel, providerDestination: entry.providerDestination, source: entry.source, owner: entry.owner, reviewAt: entry.reviewAt, updatedAt: entry.updatedAt, stale: false, pinned: entry.pinned, sizeBytes: entry.content.length }));
      return jsonResponse({ allowed: true, revision: server.revision, indexGeneration: server.indexGeneration, at: iso(T0 + 8), scope: json.scope, providerDestination: destination, total: listed.length, stale: 0, pinned: listed.filter((e) => e.pinned).length, byLayer, byTrust, entries: listed });
    }
    if (pathname === '/api/v1/v7/context/policies' && method === 'GET') return jsonResponse({ policies: server.policies });
    if (pathname === '/api/v1/v7/context/policies' && method === 'POST') {
      const policy = { projectId: json.projectId, approvedProviderDestinations: json.approvedProviderDestinations || [], sensitivity: json.sensitivity || 'sensitive', updatedAt: iso(T0 + 9) };
      const index = server.policies.findIndex((p) => p.projectId === policy.projectId);
      if (index >= 0) server.policies[index] = policy; else server.policies.push(policy);
      server.revision += 1; server.auditPush('policy_update', { projectId: policy.projectId, sensitivity: policy.sensitivity });
      return jsonResponse({ policy });
    }
    if (method === 'GET' && pathname === '/api/v1/v7/context/audit') {
      const limit = Number(url.searchParams.get('limit') || 30) || 30;
      return jsonResponse({ audit: server.audit.slice(-limit) });
    }

    // ---- backup routes ----------------------------------------------------
    if (method === 'GET' && pathname === '/api/v1/v7/backups/status') return jsonResponse(server.backupStatus());
    if (method === 'GET' && pathname === '/api/v1/v7/backups') return jsonResponse({ backups: server.backups, count: server.backups.length, revisionSavedAt: iso(T0) });
    if (method === 'GET' && pathname === '/api/v1/v7/backups/sources') return jsonResponse(server.sources);
    if (method === 'GET' && pathname === '/api/v1/v7/backups/security') return jsonResponse(server.security);
    if (method === 'GET' && pathname === '/api/v1/v7/backups/staging') return jsonResponse({ staging: server.staging });
    if (method === 'POST' && pathname === '/api/v1/v7/backups') {
      if (typeof json.passphrase === 'string' && json.passphrase.length > 0 && json.passphrase.length < 12) return jsonResponse({ error: 'passphrase is weak', code: 'ERR_BACKUP_WEAK_KEY' }, 400);
      const id = `v7b_created-${server.seq}`;
      server.seq += 1;
      const files = [{ path: 'profile/settings/brand.json', size: 100, sha256: sha('c'), mode: 420, mtimeMs: T0 }];
      if ((json.sources || []).includes('attachments')) files.push({ path: 'profile/attachments/welcome.txt', size: 42, sha256: sha('b'), mode: 420, mtimeMs: T0 });
      if ((json.sources || []).includes('safe-snapshot')) files.push({ path: 'snapshot/safe-profile.json', size: 512, sha256: sha('d'), mode: 420, mtimeMs: T0 });
      const backup = {
        id, createdAt: iso(T0 + 20), bytes: 2048, archiveSha256: sha('e'), archiveFile: `${id}.shallenc`,
        sources: json.sources || [], manifest: {
          format: 'shall.encryptedBackup.v1', version: 1, backupId: id, createdAt: iso(T0 + 20), app: 'shall-local-runtime-v7', accountId: 'owner', schema: { version: 67 },
          files, excluded: [], runtimeExcludedFields: [], runtimeCounts: { schedules: 0, devices: 0, approvals: 0, inFlightWrites: 0 },
          counts: { files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0), excludedFiles: 0, excludedRuntimeFields: 0 },
          security: server.security.security,
        },
      };
      server.backups.push(backup);
      server.auditPush('create', { layer: 'project_knowledge' });
      return jsonResponse({ backup }, 201);
    }
    match = pathname.match(/^\/api\/v1\/v7\/backups\/([^/]+)\/(verify|preview|stage)$/);
    if (method === 'POST' && match) {
      const id = decodeURIComponent(match[1]); const action = match[2];
      const backup = server.backups.find((b) => b.id === id);
      if (!backup) return jsonResponse({ error: 'backup not found', code: 'v7/backup/not-found' }, 404);
      const supplied = typeof json.passphrase === 'string' ? json.passphrase : '';
      if (supplied !== STRONG) return jsonResponse({ error: `ERR_BACKUP_AUTH_FAILED: wrong passphrase for backup ${id}`, code: 'ERR_BACKUP_AUTH_FAILED' }, 400);
      if (action === 'verify') {
        return jsonResponse({ verified: { ok: true, id, createdAt: backup.createdAt, archiveBytes: backup.bytes, fileCount: backup.manifest.files.length, totalBytes: backup.manifest.counts.bytes, excludedCount: backup.manifest.excluded.length, runtimeCounts: backup.manifest.runtimeCounts, manifest: backup.manifest } });
      }
      const preview = server.previewFor(backup, json);
      if (action === 'preview') return jsonResponse({ preview });
      if (server.stageError) return jsonResponse({ error: server.stageError.message, code: server.stageError.code }, server.stageError.status || 409);
      const stagingId = 'stg_' + (server.staging.length + 1).toString(16).padStart(20, '0');
      const selectedFiles = backup.manifest.files.filter((f) => !Array.isArray(json.selection) || json.selection.includes(f.path));
      const meta = { stagingId, archiveId: id, createdAt: iso(T0 + 30), baseFingerprint: 'fp-new', selection: json.selection ?? null, replacePaths: json.replacePaths ?? [], overwriteExisting: false, stagedFileCount: selectedFiles.length, preservedFileCount: 0, committedAt: null };
      server.staging.push(meta);
      return jsonResponse({ staging: { ...meta, runtimeInactive: true, requiresReconciliation: true, preview, files: selectedFiles.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256, mode: f.mode, mtimeMs: f.mtimeMs })) } });
    }
    match = pathname.match(/^\/api\/v1\/v7\/backups\/staging\/([^/]+)\/(commit|discard)$/);
    if (method === 'POST' && match) {
      const stagingId = decodeURIComponent(match[1]); const action = match[2];
      const meta = server.staging.find((s) => s.stagingId === stagingId);
      if (!meta) return jsonResponse({ error: 'restore staging not found', code: 'v7/backup/staging-not-found' }, 404);
      if (action === 'discard') {
        server.staging = server.staging.filter((s) => s.stagingId !== stagingId);
        return jsonResponse({ discarded: true, stagingId });
      }
      if (meta.committedAt) return jsonResponse({ error: 'restore staging was already committed', code: 'v7/backup/staging-already-committed' }, 409);
      const target = json.target === undefined ? 'restore-dir' : json.target;
      if (target !== 'restore-dir' && target !== 'live') return jsonResponse({ error: 'invalid target', code: 'v7/backup/invalid-target' }, 400);
      if (target === 'live' && json.confirm !== true) return jsonResponse({ error: "writing restore files to the live profile requires target:'live' and confirm:true", code: 'v7/backup/confirm-required' }, 409);
      if (server.commitError) return jsonResponse({ error: server.commitError.message, code: server.commitError.code }, server.commitError.status || 409);
      meta.committedAt = iso(T0 + 40); meta.commitTarget = target;
      const restoredPaths = ['profile/attachments/welcome.txt'];
      return jsonResponse({
        committed: true, stagingId, archiveId: meta.archiveId, target, committedAt: meta.committedAt,
        restoreDir: `v7-backup-restore/${stagingId}`, restoredPaths,
        unchangedPaths: target === 'live' ? restoredPaths : [], keptCurrentPaths: target === 'restore-dir' ? restoredPaths : [],
        preservedFiles: target === 'live' ? [{ path: 'profile/attachments/welcome.txt', size: 10, sha256: sha('f') }] : [],
        liveAppliedPaths: target === 'live' ? restoredPaths : [], runtimeInactive: true, requiresReconciliation: true,
        runtime: null, preview: { ok: true, checks: null, summary: null },
      });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/backups/retention/plan') {
      if (json.keepLast === undefined && json.keepDays === undefined) return jsonResponse({ error: 'ERR_BACKUP_INVALID_INPUT: keepLast and/or keepDays is required', code: 'ERR_BACKUP_INVALID_INPUT' }, 400);
      const sorted = [...server.backups].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const keepLast = json.keepLast;
      const kept = keepLast !== undefined ? sorted.slice(0, keepLast) : sorted;
      const removed = sorted.filter((b) => !kept.includes(b));
      return jsonResponse({ plan: { keptIds: kept.map((b) => b.id), removedIds: removed.map((b) => b.id), nowMs: T0, kept, removed } });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/backups/retention/apply') {
      if (json.confirm !== true) return jsonResponse({ error: 'applying retention deletes archived backups; explicit confirm:true is required', code: 'v7/backup/confirm-required' }, 409);
      const sorted = [...server.backups].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const kept = json.keepLast !== undefined ? sorted.slice(0, json.keepLast) : sorted;
      const removed = sorted.filter((b) => !kept.includes(b));
      const removedIds = removed.map((b) => b.id);
      server.backups = server.backups.filter((b) => !removedIds.includes(b.id));
      server.staging = server.staging.filter((s) => !removedIds.includes(s.archiveId) || s.committedAt);
      server.retention = { keepLast: json.keepLast ?? null, keepDays: json.keepDays ?? null, appliedAt: iso(T0 + 50), removedCount: removedIds.length };
      return jsonResponse({ applied: true, removedIds, keptIds: kept.map((b) => b.id), retention: server.retention });
    }
    return jsonResponse({ error: `v7 data fixture route not found: ${method} ${pathname}`, code: 'test/not-found' }, 404);
  };
  return server;
}

function dataRequests(server) {
  return server.requests.filter((line) => /\/api\/v1\/v7\/(context|backups)/.test(line));
}
function dataGets(server) {
  return dataRequests(server).filter((line) => line.startsWith('GET '));
}
async function openData(h, server) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7DataUi.loaded && !h.api.settingsV7DataUi.loading, 'V7 data load');
  assert.equal(h.api.settingsV7DataUi.blocked, false, 'owner fixture is not blocked');
  assert.ok(dataGets(server).length >= 9, 'nine real data GET routes were requested');
}
function dataBody(h) { return h.api.settingsV7DataBodyHtml(); }
function setDataField(h, field, value) {
  return h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: field }, value: String(value) });
}
function setSource(h, id, checked) {
  return h.api.handleSettingsV7DataChange({ dataset: { v7dataSource: id }, checked });
}
function passphraseInput(h) {
  let el = h.document.getElementById('v3-v7data-passphrase');
  if (!el) { el = h.document.createElement('input'); el.id = 'v3-v7data-passphrase'; }
  return el;
}
function setPassphrase(h, value) { passphraseInput(h).value = value; }
function paintDataBody(h) {
  let body = h.document.getElementById('v3-settings-v7-data-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-data-body'; }
  assert.equal(h.api.paintSettingsV7DataPanel(), true);
  return body;
}

function countOf(text, needle) { return text.split(needle).length - 1; }

// ---------------------------------------------------------------------------
// 1. Static contracts + additive w202/w220 compatibility
// ---------------------------------------------------------------------------
test('V7 data static: real w221 routes, additive Settings card/nav, token-only responsive CSS', () => {
  const h = createHarness({});
  const api = h.api;
  for (const needle of [
    'data-settings-card="v7-data"', 'data-v7-data-nav="v7-data"', 'id="v3-settings-v7-data"',
    'id="v3-settings-v7-data-body"', 'data-v7data-owner-note="1"', 'data-v7data-refresh',
    'data-v7data-entry-action=', 'id="v3-v7data-backup-form"', 'type="password"',
    'data-v7data-staging-commit=', 'data-v7data-retention-apply', 'data-v7data-epoch=',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);
  for (const route of [
    '/api/v1/v7/context/status', '/api/v1/v7/context/entries', '/api/v1/v7/context/policies',
    '/api/v1/v7/context/audit', '/api/v1/v7/context/retrieve', '/api/v1/v7/context/summarize',
    '/api/v1/v7/context/rebuild', '/api/v1/v7/backups/status', '/api/v1/v7/backups/sources',
    '/api/v1/v7/backups/security', '/api/v1/v7/backups/staging', '/api/v1/v7/backups/retention/plan',
    '/api/v1/v7/backups/retention/apply', '/api/v1/v7/backups',
  ]) assert.ok(SOURCE.includes(route), `source calls the real route ${route}`);
  assert.equal(SOURCE.includes('data-settings-section="v7-data"'), false, 'v7 data card stays outside the canonical 15-section namespace');
  assert.equal(SOURCE.includes('includeSecretPaths:'), false, 'no includeSecretPaths option is ever sent');
  assert.equal(SOURCE.includes('fetch(\'https://'), false, 'no external API host');
  assert.equal(api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical 15-section index untouched');
  assert.equal(api.SETTINGS_NAV_IDS.length, 20, 'w202 20-entry sidebar contract untouched');
  assert.equal(api.SETTINGS_PANEL_IDS.length, 3, 'w202 supplemental panel list untouched');
  assert.ok(!api.SETTINGS_NAV_IDS.includes('v7-data'), 'V7 Data is additive, not injected into the pinned w202 array');
  assert.ok(!api.SETTINGS_NAV_IDS.includes('v7-controls'), 'V7 Controls stays additive too');
  assert.equal(api.SETTINGS_V7_DATA_SEARCH.id, 'v7-data');
  assert.ok(api.SETTINGS_V7_DATA_SEARCH.titleEn.includes('V7 Data & Memory'));
  assert.ok(api.SETTINGS_V7_DATA_SEARCH.titleAr.includes('V7'));
  assert.equal(api.V7_DATA.contextStatus, '/api/v1/v7/context/status');
  assert.equal(api.V7_DATA.backupRetentionApply, '/api/v1/v7/backups/retention/apply');
  assert.equal(api.V7_DATA_LOAD_REQUESTS.length, 9, 'nine read routes per load');
  assert.equal(api.V7_DATA_ENTRY_ACTIONS.join(','), 'approve,pin,exclude,revoke,review,delete');

  assert.ok(CSS.includes('.v7d-table-wrap'), 'entries table wrapper CSS exists');
  assert.ok(CSS.includes('.v7d-table'), 'entries table CSS exists');
  assert.ok(CSS.includes('.v7d-result'), 'action result CSS exists');
  assert.ok(CSS.includes('@media (max-width: 620px)'), 'V7 data mobile breakpoint exists');
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'all Settings CSS stays free of fixed hex colours');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets in Settings CSS');
});

// ---------------------------------------------------------------------------
// 2. Grouped sidebar nav + search flags without touching pinned counts/texts
// ---------------------------------------------------------------------------
test('V7 data nav/search: grouped entry, own flag, queryable, legacy pinned search text and counts preserved', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openData(h, server);
  h.api.renderSettings();
  let html = h.getElement('#v3-view').innerHTML;
  assert.equal(countOf(html, 'data-settings-nav="'), 20, 'legacy 20 nav entries still exactly 20');
  assert.equal(countOf(html, 'data-v7-settings-nav="'), 1, 'w220 one additive V7 Controls entry preserved');
  assert.equal(countOf(html, 'data-v7-data-nav="'), 1, 'one additive V7 Data entry');
  assert.ok(html.includes('data-v7-data-nav-group="v7-data"'), 'V7 Data entry is in its own labelled group');
  assert.ok(html.includes('data-v7-settings-nav-group="v7-controls"'), 'w220 controls group untouched');
  assert.ok(html.includes('data-settings-card="v7-data"'), 'V7 Data card exists');
  assert.ok(html.includes('id="v3-settings-v7-data-body"'), 'live V7 Data body exists');
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(html), 'default Account current entry preserved');
  assert.ok(!/data-v7-data-nav="v7-data"[^>]*aria-current="true"/.test(html), 'V7 Data is not current by default');
  assert.equal(countOf(html, 'data-settings-section='), 15, 'canonical 15 cards still rendered once');

  const f = h.api.filterSettingsSections('v7 data');
  assert.equal(f.v7DataMatch, true, 'V7 Data has its own searchable descriptor match');
  assert.equal(f.v7ControlsMatch, false, 'V7 data query does not hit V7 Controls');
  assert.equal(f.panelMatches.length, 0, 'V7 Data does not leak into the pinned three-panel list');
  assert.equal(h.api.SETTINGS_PANEL_IDS.length, 3, 'supplemental panel count still three');
  h.api.setSettingsSearchQuery('v7 data');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="v7-data"(?![^>]*\bhidden\b)/.test(html), 'V7 Data card visible for its query');
  assert.ok(/data-v7-data-nav="v7-data"(?![^>]*\bhidden\b)/.test(html), 'V7 Data nav visible for its query');
  assert.ok(/data-v7-data-nav="v7-data"[^>]*aria-current="true"/.test(html), 'only visible V7 Data match becomes current');
  assert.ok(/data-settings-card="v7-controls"[^>]* hidden/.test(html), 'V7 Controls hidden for a V7 Data query');
  assert.ok(h.api.settingsSearchStatusText(f).includes('matching settings panel'), 'search status is truthful for V7-data-only query');
  assert.ok(html.includes('1 of 21 matching'), 'nav count includes both additive entries when one matches');

  // Existing pinned query strings and totals are unchanged.
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 controls')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('sharing')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('capture')), '1 of 16 sections');
  assert.ok(h.api.settingsSearchStatusText(h.api.filterSettingsSections('tcc')).includes('matching settings panel'));
  assert.equal(h.api.filterSettingsSections('concurrency').matchedCount, 0, 'no data descriptor accidentally claims concurrency');
  assert.equal(h.api.filterSettingsSections('logo motion').v7DataMatch, false);
  assert.equal(h.api.filterSettingsSections('sharing').v7DataMatch, false);
  assert.equal(h.api.filterSettingsSections('plugins').v7DataMatch, false);
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”');
  h.api.clearSettingsSearch({ focus: false });

  // Selecting the additive nav entry scrolls/focuses the card and survives a re-render.
  h.api.handleViewClick({ target: control({ v7DataNav: 'v7-data' }), preventDefault() {} });
  assert.equal(h.api.getSettingsActiveSectionId(), 'v7-data', 'V7 Data is a selectable nav destination');
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-v7-data-nav="v7-data"[^>]*aria-current="true"/.test(html), 'V7 Data active state survives re-render');
  assert.ok(!/data-settings-nav="account"[^>]*aria-current/.test(html), 'legacy Account is no longer current when V7 Data is selected');
  assert.ok(!/data-v7-settings-nav="v7-controls"[^>]*aria-current/.test(html), 'V7 Controls is not current while V7 Data is selected');
});

// ---------------------------------------------------------------------------
// 3. Real-shape load/render: all nine routes, status, entries, policies,
//    audit, backups, sources, security, staging — and passphrase never echoed
// ---------------------------------------------------------------------------
test('V7 data render: loading placeholders then real status/entries/policies/audit/backups/security/staging values', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  assert.equal(h.api.settingsV7DataUi.loaded, false, 'fresh settings state starts unloaded');
  assert.equal(h.api.settingsV7DataUi.loading, true, 'loading flag set synchronously');
  const loadingBody = dataBody(h);
  for (const key of ['context', 'entries', 'backups', 'sources', 'staging', 'security']) {
    assert.ok(loadingBody.includes(`data-v7data-loading="${key}"`), `honest ${key} loading placeholder`);
  }
  assert.ok(!loadingBody.includes('id="v3-v7data-backup-form"'), 'no backup form while data is not loaded');
  await waitFor(() => h.api.settingsV7DataUi.loaded && !h.api.settingsV7DataUi.loading, 'initial V7 data load completes');
  assert.equal(h.api.settingsV7DataUi.blocked, false);
  assert.equal(Object.keys(h.api.settingsV7DataUi.sectionErrors).length, 0, 'all nine real routes loaded without section errors');
  assert.ok(h.api.settingsV7DataUi.loadedAt > 0);
  assert.deepEqual(dataRequests(server).sort(), [
    'GET /api/v1/v7/backups', 'GET /api/v1/v7/backups/security', 'GET /api/v1/v7/backups/sources',
    'GET /api/v1/v7/backups/staging', 'GET /api/v1/v7/backups/status', 'GET /api/v1/v7/context/audit?limit=30',
    'GET /api/v1/v7/context/entries?limit=500&includeDeleted=1', 'GET /api/v1/v7/context/policies', 'GET /api/v1/v7/context/status',
  ], 'initial load reads exactly the nine real routes with their query strings');

  const html = dataBody(h);
  assert.equal(html.includes('function v7Data'), false, 'no function source leaks into the rendered body');
  assert.equal(html.includes('${'), false, 'no unexpanded template placeholders leak into the rendered body');
  // context status
  assert.ok(html.includes('data-v7data-context-status="1"'));
  assert.ok(html.includes('data-v7data-context-revision="1">5<'), 'status revision shown');
  assert.ok(html.includes('data-v7data-context-index="1">2<'), 'status index generation shown');
  assert.ok(html.includes('data-v7data-status-count="approved"'), 'status byStatus shown');
  // entries table: layer/scope/status/trust/pinned + actions
  assert.ok(html.includes('data-v7data-entry="entry-1"'), 'entry-1 row');
  assert.ok(html.includes('data-v7data-entry="entry-2"'), 'entry-2 row');
  assert.ok(/data-v7data-entry="entry-1" data-v7data-entry-status="approved"/.test(html));
  assert.ok(/data-v7data-entry="entry-2" data-v7data-entry-status="proposed"/.test(html));
  assert.ok(html.includes('Project uses local models'));
  assert.ok(html.includes('projectId: p1'), 'entry scope shown');
  assert.ok(html.includes('data-v7data-entry-trust="1">trusted<'), 'entry trust shown');
  assert.ok(html.includes('data-v7data-entry-pinned="true"'), 'pinned flag shown');
  assert.ok(html.includes('data-v7data-entry-action="approve" data-v7data-entry-id="entry-2"'), 'proposed entry has Approve');
  assert.ok(!html.includes('data-v7data-entry-action="approve" data-v7data-entry-id="entry-1"'), 'approved entry has no Approve');
  assert.ok(html.includes('data-v7data-entry-action="pin" data-v7data-entry-id="entry-1"'));
  assert.ok(html.includes('data-v7data-entry-redaction="1"'), 'redaction summary shown');
  assert.ok(html.includes('redacted 1 · email'), 'runtime redaction summary shown');
  assert.ok(html.includes('id="v3-v7data-entry-form"'), 'create entry form');
  assert.ok(html.includes('data-v7data-field="entry.layer"'));
  assert.ok(html.includes('data-v7data-rebuild="1"'));
  assert.ok(html.includes('id="v3-v7data-entry-search"'), 'entry filter search present');
  // policies empty → local only honesty
  assert.ok(html.includes('data-v7data-policies-empty="1"'));
  assert.ok(html.includes('local only'));
  assert.ok(html.includes('id="v3-v7data-policy-form"'));
  // audit (newest first)
  assert.ok(html.includes('data-v7data-audit-record="approve"'));
  assert.ok(html.includes('data-v7data-audit-record="create"'));
  assert.ok(html.indexOf('data-v7data-audit-record="approve"') < html.indexOf('data-v7data-audit-record="create"'), 'newest audit record rendered first');
  // backup status + honesty
  assert.ok(html.includes('data-v7data-count="backups">1<'));
  assert.ok(html.includes('data-v7data-count="staging">1<'));
  assert.ok(html.includes('not a lossless SQL restore'), 'backup limits honesty shown');
  assert.ok(html.includes('requiresReconciliation true'));
  // sources + selection defaults
  assert.ok(html.includes('data-v7data-source="settings"'));
  assert.ok(html.includes('data-v7data-source="attachments"'));
  assert.ok(html.includes('data-v7data-source="safe-snapshot"'));
  assert.ok(/data-v7data-source="settings"[^>]* checked/.test(html), 'available source selected by default');
  assert.ok(/data-v7data-source="previews"[^>]* disabled/.test(html), 'unavailable source disabled');
  assert.ok(html.includes('Server-owned source ids only'));
  // backups list + manifest
  assert.ok(html.includes('data-v7data-backup="v7b_fixture-1"'));
  assert.ok(html.includes('profile/attachments/welcome.txt'));
  assert.ok(html.includes('profile/attachments/.env'), 'exclusion report path is shown');
  assert.ok(html.includes('data-v7data-backup-verify="v7b_fixture-1"'));
  assert.ok(html.includes('data-v7data-backup-preview="v7b_fixture-1"'));
  assert.ok(html.includes('data-v7data-backup-stage="v7b_fixture-1"'));
  assert.ok(html.includes('data-v7data-field="backup.selection"'));
  assert.ok(html.includes('data-v7data-field="backup.replacePaths"'));
  // staging
  assert.ok(html.includes('data-v7data-staging="stg_' + 'a'.repeat(20) + '"'));
  assert.ok(html.includes('data-v7data-staging-commit="stg_' + 'a'.repeat(20) + '" data-v7data-commit-target="restore-dir"'));
  assert.ok(html.includes('data-v7data-commit-target="live"'));
  assert.ok(html.includes('data-v7data-staging-discard="stg_' + 'a'.repeat(20) + '"'));
  // security read-only
  assert.ok(/data-v7data-epoch="access"><span[^>]*>[^<]*<\/span><strong>1<\/strong>/.test(html), 'access epoch shown');
  assert.ok(/data-v7data-epoch="device"><span[^>]*>[^<]*<\/span><strong>2<\/strong>/.test(html), 'device epoch shown');
  assert.ok(html.includes('device:dev-fixture') && html.includes('dev-fixture'), 'revoked subject shown');
  assert.ok(html.includes('pub-fixture'), 'published key shown');
  assert.ok(!html.includes('data-v7data-security-save'), 'security is read-only in this simple UI');
  // retention form
  assert.ok(html.includes('id="v3-v7data-retention-form"'));
  assert.ok(html.includes('data-v7data-field="retention.keepLast"'));
  // forms prefilled from state where sensible
  assert.equal(h.api.settingsV7DataUi.entryForm.scopeId, 'p1');
  assert.equal(h.api.settingsV7DataUi.policyForm.projectId, 'p1');
  assert.equal(h.api.settingsV7DataUi.retrieveForm.scopeId, 'p1');

  // The backup passphrase field is a real password input with no value attribute.
  assert.ok(/<input[^>]*id="v3-v7data-passphrase"[^>]*type="password"/.test(html), 'create form ships a password input');
  assert.ok(!/id="v3-v7data-passphrase"[^>]*value=/.test(html), 'passphrase value is never rendered');
  assert.equal(JSON.stringify(h.api.settingsV7DataUi).includes(STRONG), false, 'passphrase is never stored in client state');
  assert.equal(html.includes(STRONG), false, 'passphrase never appears in rendered HTML');
  assert.equal([...h.storage.values()].join('\n').includes(STRONG), false, 'no passphrase is persisted to localStorage');
  assert.equal([...h.storage.values()].join('\n').includes('[REDACTED:email]'), false, 'no context content is persisted to localStorage');
});

// ---------------------------------------------------------------------------
// 4. Context entry create + lifecycle actions: exact routes/bodies, confirm,
//    real refresh, no optimistic state, unexpected payloads fail closed
// ---------------------------------------------------------------------------
test('V7 data context mutations: create, approve/pin/review/exclude/revoke/delete, rebuild; exact bodies and real refresh', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openData(h, server);
  const api = h.api;
  server.requests.length = 0; server.posts.length = 0;

  // Client validation sends nothing.
  setDataField(h, 'entry.title', '');
  setDataField(h, 'entry.content', 'Content without a title');
  assert.equal(await api.createV7DataEntry(), false);
  assert.equal(dataRequests(server).length, 0, 'invalid entry sends no request');
  assert.ok(api.settingsV7DataUi.actionError.includes('title'));

  // Create a project_knowledge entry: exact body, server-derived identity not sent.
  setDataField(h, 'entry.title', 'Sprint context rule');
  setDataField(h, 'entry.content', 'Always run the focused test first.');
  setDataField(h, 'entry.topic', 'delivery');
  const before = server.entries.length;
  assert.equal(await api.createV7DataEntry(), true);
  const createPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/context/entries');
  assert.deepEqual(createPost.body, {
    layer: 'project_knowledge', category: 'decision', title: 'Sprint context rule',
    content: 'Always run the focused test first.', topic: 'delivery', scope: { projectId: 'p1' },
  });
  assert.equal('actor' in createPost.body, false, 'no actor is sent');
  assert.equal('owner' in createPost.body, false, 'no owner is sent');
  assert.equal('trustLevel' in createPost.body, false, 'no trustLevel claim is sent');
  assert.equal(server.entries.length, before + 1);
  assert.equal(dataRequests(server)[0], 'POST /api/v1/v7/context/entries');
  assert.equal(dataGets(server).length, 9, 'success re-reads all nine real GET routes');
  const createdId = server.entries[server.entries.length - 1].id;
  assert.equal(api.settingsV7DataUi.context.entries.some((entry) => entry.id === createdId), true, 'created entry comes from refreshed state');
  assert.equal(api.settingsV7DataUi.entryForm.title, '', 'title cleared only after success');
  assert.ok(api.settingsV7DataUi.actionNotice.includes(createdId));
  assert.ok(dataBody(h).includes(`data-v7data-entry="${createdId}"`));

  // run_state scope requires runId; the form renders the run id field for it.
  setDataField(h, 'entry.layer', 'run_state');
  assert.ok(dataBody(h).includes('data-v7data-field="entry.runId"'), 'run_state exposes the run id field');
  setDataField(h, 'entry.title', 'Run note'); setDataField(h, 'entry.content', 'Run scoped content');
  setDataField(h, 'entry.runId', '');
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.createV7DataEntry(), false, 'run_state without run id sends nothing');
  assert.equal(dataRequests(server).length, 0);
  assert.ok(api.settingsV7DataUi.actionError.includes('run_state'));
  setDataField(h, 'entry.runId', 'run-9');
  assert.equal(await api.createV7DataEntry(), true);
  const runPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/context/entries');
  assert.deepEqual(runPost.body.scope, { projectId: 'p1', runId: 'run-9' });
  setDataField(h, 'entry.layer', 'project_knowledge');

  // Every action requires confirm; a cancelled confirm sends nothing.
  h.context.confirm = () => false;
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.v7DataEntryAction('approve', 'entry-2'), false);
  assert.equal(dataRequests(server).length, 0, 'cancelled approve sends nothing');
  h.context.confirm = () => true;

  const lastPost = () => server.posts.filter((p) => p.method === 'POST').pop();
  const actionCalls = [
    ['approve', 'entry-2', 'approve', {}, 'approved'],
    ['pin', 'entry-2', 'pin', { pinned: true }, 'approved'],
    ['review', 'entry-2', 'review', {}, 'approved'],
    ['exclude', 'entry-2', 'exclude', {}, 'excluded'],
    ['revoke', 'entry-2', 'revoke', {}, 'revoked'],
    ['delete', 'entry-2', 'delete', {}, 'deleted'],
  ];
  for (const [action, id, slug, body, expectedStatus] of actionCalls) {
    server.requests.length = 0; server.posts.length = 0;
    assert.equal(await api.v7DataEntryAction(action, id), true, `${action} succeeds`);
    const posted = lastPost();
    assert.equal(posted.pathname, `/api/v1/v7/context/entries/${id}/${slug}`, `${action} hits the real route`);
    assert.deepEqual(posted.body, body, `${action} sends the exact body`);
    assert.equal(dataRequests(server)[0], `POST /api/v1/v7/context/entries/${id}/${slug}`);
    assert.equal(dataGets(server).length, 9, `${action} re-reads all nine GET routes`);
    const live = server.entries.find((entry) => entry.id === id);
    assert.equal(live.status, expectedStatus);
    const mirror = api.settingsV7DataUi.context.entries.find((entry) => entry.id === id);
    assert.equal(mirror.status, expectedStatus, 'state is the refreshed runtime state');
    if (action === 'approve') {
      // External-source entry: approve moved untrusted → reviewed (server response, not optimistic).
      assert.equal(server.entries.find((entry) => entry.id === id).trustLevel, 'reviewed');
    }
  }
  // Deleted entry is a content-free tombstone with no content cell.
  let html = dataBody(h);
  assert.ok(html.includes('(deleted tombstone — content purged)'));
  assert.ok(!html.includes('data-v7data-entry-action="delete" data-v7data-entry-id="entry-2"'), 'deleted entry has no Delete action');
  assert.ok(!html.includes('Email digest preference'), 'tombstone shows no title content');

  // Failed action: no optimistic state; the refreshed runtime state is repainted with the real error.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && pathname === `/api/v1/v7/context/entries/${createdId}/approve`
    ? jsonResponse({ error: 'context/invalid-transition: rejected by fixture', code: 'context/invalid-transition' }, 409)
    : undefined);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.v7DataEntryAction('approve', createdId), false);
  assert.ok(api.settingsV7DataUi.actionError.includes('409') && api.settingsV7DataUi.actionError.includes('context/invalid-transition'));
  assert.equal(api.settingsV7DataUi.context.entries.find((entry) => entry.id === createdId).status, 'proposed', 'not optimistically approved');
  assert.equal(dataGets(server).length, 9, 'failed action still re-reads the live state');
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-action-error="1"'));
  assert.ok(html.includes(`data-v7data-entry="${createdId}" data-v7data-entry-status="proposed"`));
  server.override = null;

  // Unexpected 2xx payload is rejected as invalid, never treated as success.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && /\/entries\/[^/]+\/pin$/.test(pathname) ? jsonResponse({ ok: true }) : undefined);
  assert.equal(await api.v7DataEntryAction('pin', createdId), false, 'unexpected payload rejects the action');
  assert.ok(api.settingsV7DataUi.actionError.includes('unexpected'));
  server.override = null;
  await api.refreshSettingsV7Data();

  // Rebuild: confirm, exact empty body, index generation from refreshed state, result rendered.
  let dialogText = '';
  h.context.confirm = (message) => { dialogText = message; return false; };
  server.requests.length = 0;
  assert.equal(await api.rebuildV7DataContext(), false);
  assert.equal(dataRequests(server).length, 0, 'cancelled rebuild sends nothing');
  h.context.confirm = () => true;
  const genBefore = server.indexGeneration;
  assert.equal(await api.rebuildV7DataContext(), true);
  assert.ok(dialogText.includes('Rebuild the context index'));
  const rebuildPost = lastPost();
  assert.equal(rebuildPost.pathname, '/api/v1/v7/context/rebuild');
  assert.deepEqual(rebuildPost.body, {});
  assert.equal(server.indexGeneration, genBefore + 1);
  assert.equal(api.settingsV7DataUi.context.status.indexGeneration, genBefore + 1);
  assert.ok(dataBody(h).includes('data-v7data-rebuild-result="1"'));
  assert.ok(dataBody(h).includes(`index generation ${genBefore + 1}`));

  // No auth/identity/requirement field was ever posted by this client.
  for (const posted of server.posts.filter((p) => p.method === 'POST')) {
    const body = posted.body || {};
    assert.equal('actor' in body, false, 'no actor field posted');
    assert.equal('owner' in body, false, 'no owner field posted');
    assert.equal('currentRequirements' in body, false, 'no currentRequirements posted');
  }
});

// ---------------------------------------------------------------------------
// 5. Retrieve / summarize / provider policy: exact POST bodies, redacted
//    excerpts, policy denial and local-only default
// ---------------------------------------------------------------------------
test('V7 data retrieve/summarize/policy: exact bodies, redacted excerpts, denial, policy change reflected after refresh', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openData(h, server);
  const api = h.api;
  server.requests.length = 0; server.posts.length = 0;

  // Invalid scope sends nothing.
  setDataField(h, 'retrieve.scopeId', '');
  assert.equal(await api.retrieveV7DataContext(), false);
  assert.equal(dataRequests(server).length, 0);
  assert.ok(api.settingsV7DataUi.actionError.includes('scope id'));

  // Allowed retrieve: exact body, no currentRequirements, redacted excerpt rendered.
  setDataField(h, 'retrieve.scopeId', 'p1');
  setDataField(h, 'retrieve.scopeType', 'projectId');
  setDataField(h, 'retrieve.query', 'runtime policy');
  setDataField(h, 'retrieve.providerDestination', 'local');
  assert.equal(await api.retrieveV7DataContext(), true);
  const retrievePost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/context/retrieve');
  assert.deepEqual(retrievePost.body, { scope: { projectId: 'p1' }, providerDestination: 'local', query: 'runtime policy' });
  assert.equal('currentRequirements' in retrievePost.body, false, 'body can never mint currentRequirements');
  assert.equal(dataGets(server).length, 9, 'retrieve re-reads the live state');
  let html = dataBody(h);
  assert.ok(html.includes('data-v7data-retrieve-result="allowed"'), 'allowed retrieve result rendered');
  assert.ok(html.includes('data-v7data-retrieve-item="entry-1"'), 'eligible item rendered');
  assert.ok(html.includes('data-v7data-excerpt="1"'));
  assert.ok(html.includes('[REDACTED:email]'), 'server-redacted excerpt is displayed');
  assert.ok(html.includes('data-v7data-retrieve-summary="1"'));
  assert.equal(html.includes('raw-mail-address'), false);
  assert.equal(api.settingsV7DataUi.results.retrieve.result.allowed, true);
  assert.equal(api.settingsV7DataUi.results.retrieve.result.items.length, 1);
  assert.equal(api.settingsV7DataUi.results.retrieve.result.items[0].overridden, false);

  // Denied retrieve (unapproved destination) shows the policy denial and zero items.
  setDataField(h, 'retrieve.providerDestination', 'cloud-x');
  assert.equal(await api.retrieveV7DataContext(), true, 'a policy denial is a valid 200 retrieve result');
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-retrieve-result="denied"'));
  assert.ok(html.includes('data-v7data-policy-denied="1"'));
  assert.ok(html.includes('provider destination cloud-x is not approved for project p1'));
  assert.ok(!html.includes('data-v7data-retrieve-item='), 'denied retrieve returns no items');
  assert.equal(api.settingsV7DataUi.results.retrieve.result.allowed, false);

  // Summarize allowed: exact body, titles/metadata only.
  setDataField(h, 'retrieve.providerDestination', 'local');
  setDataField(h, 'summarize.scopeId', 'p1');
  setDataField(h, 'summarize.providerDestination', 'local');
  assert.equal(await api.summarizeV7DataContext(), true);
  const summarizePost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/context/summarize');
  assert.deepEqual(summarizePost.body, { scope: { projectId: 'p1' }, providerDestination: 'local' });
  assert.equal('currentRequirements' in summarizePost.body, false);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-summarize-result="allowed"'));
  assert.ok(html.includes('data-v7data-summarize-entry="entry-1"'));
  assert.ok(html.includes('Summaries expose titles and metadata only'));
  assert.equal(html.includes('data-v7data-excerpt="1"'), false, 'summarize renders no excerpt');

  // Summarize denied with the same unapproved destination.
  setDataField(h, 'summarize.providerDestination', 'cloud-x');
  assert.equal(await api.summarizeV7DataContext(), true);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-summarize-result="denied"'));
  assert.ok(html.includes('data-v7data-policy-denied="1"'));

  // Policy validation sends nothing.
  setDataField(h, 'policy.projectId', 'p1');
  setDataField(h, 'policy.destinations', ' , ');
  setDataField(h, 'policy.sensitivity', 'sensitive');
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.saveV7DataPolicy(), false);
  assert.equal(dataRequests(server).length, 0, 'empty destination list sends nothing');
  assert.ok(api.settingsV7DataUi.actionError.includes('at least one'));

  // Save a wider provider policy; it appears only after the reload.
  setDataField(h, 'policy.destinations', 'local, cloud-x, local');
  assert.equal(await api.saveV7DataPolicy(), true);
  const policyPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/context/policies');
  assert.deepEqual(policyPost.body, { projectId: 'p1', approvedProviderDestinations: ['local', 'cloud-x'], sensitivity: 'sensitive' });
  assert.equal('actor' in policyPost.body, false);
  assert.equal(dataGets(server).length, 9, 'policy save re-reads all nine GET routes');
  assert.equal(api.settingsV7DataUi.context.policies.length, 1);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-policy="p1"'));
  assert.ok(html.includes('<code>cloud-x</code>'), 'approved destination rendered from refreshed policy');
  assert.ok(!html.includes('data-v7data-policies-empty="1"'));

  // After the policy change, the previously denied cloud-x destination is allowed.
  setDataField(h, 'retrieve.providerDestination', 'cloud-x');
  assert.equal(await api.retrieveV7DataContext(), true);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-retrieve-result="allowed"'), 'new policy allows the cloud-x destination after refresh');
  assert.ok(html.includes('data-v7data-retrieve-empty="1"'), 'entries pinned to local are not returned for the cloud-x destination');
  assert.equal(api.settingsV7DataUi.results.retrieve.result.allowed, true);
  assert.equal(api.settingsV7DataUi.results.retrieve.result.providerDestination, 'cloud-x');

  // Claimed identity fields are never posted.
  for (const posted of server.posts.filter((p) => p.method === 'POST')) {
    const body = posted.body || {};
    for (const forbidden of ['actor', 'owner', 'currentRequirements', 'approvedBy']) {
      assert.equal(forbidden in body, false, `no ${forbidden} field was posted`);
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Encrypted backup create/verify/preview/stage: password input is the only
//    home of the passphrase; exact bodies; errors stay fail-closed
// ---------------------------------------------------------------------------
test('V7 data backups: passphrase never stored/echoed, create/verify/preview/stage exact bodies and refreshed results', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openData(h, server);
  const api = h.api;
  const ui = api.settingsV7DataUi;
  server.requests.length = 0; server.posts.length = 0;

  // Default source selection: every available source; unavailable ones stay unchecked.
  assert.deepEqual(Object.keys(ui.backupForm.selectedSources).filter((id) => ui.backupForm.selectedSources[id]).sort(), ['attachments', 'safe-snapshot', 'settings']);
  assert.equal(ui.backupForm.selectedSources.previews, false);

  // Missing passphrase (no seam configured) sends nothing.
  assert.equal(await api.createV7DataBackup(), false);
  assert.equal(dataRequests(server).length, 0);
  assert.ok(ui.actionError.includes('passphrase'));
  // Weak passphrase is rejected and cleared; the error never echoes its value.
  setPassphrase(h, 'short-one');
  assert.equal(await api.createV7DataBackup(), false);
  assert.equal(dataRequests(server).length, 0);
  assert.ok(ui.actionError.includes('12 characters'));
  assert.equal(passphraseInput(h).value, '', 'weak passphrase cleared');
  assert.equal(ui.actionError.includes('short-one'), false, 'error never echoes the passphrase');

  // Create: exact body, passphrase cleared, never in state/HTML/storage/URL.
  setSource(h, 'safe-snapshot', false);
  setDataField(h, 'backup.excludeGlobs', '*.log, secrets/*.txt');
  setPassphrase(h, STRONG);
  assert.equal(await api.createV7DataBackup(), true);
  const createPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups');
  assert.deepEqual(createPost.body, { sources: ['settings', 'attachments'], excludeGlobs: ['*.log', 'secrets/*.txt'], passphrase: STRONG });
  assert.equal(passphraseInput(h).value, '', 'passphrase cleared after create');
  assert.equal(JSON.stringify(ui).includes(STRONG), false, 'passphrase never stored in client state');
  assert.equal('passphrase' in ui.backupForm, false, 'backup form state has no passphrase field');
  assert.equal(dataGets(server).length, 9, 'create re-reads all nine live GET routes');
  const createdId = server.backups[server.backups.length - 1].id;
  assert.equal(ui.backups.list.some((backup) => backup.id === createdId), true, 'created backup comes from reloaded state');
  let html = dataBody(h);
  assert.ok(html.includes(`data-v7data-backup="${createdId}"`));
  assert.equal(html.includes(STRONG), false, 'passphrase not rendered anywhere');
  assert.ok(ui.actionNotice.includes(createdId));
  assert.equal(ui.actionNotice.includes(STRONG), false);
  assert.equal([...h.storage.values()].join('\n').includes(STRONG), false, 'passphrase not persisted to localStorage');
  assert.equal(server.requests.some((line) => line.includes(STRONG)), false, 'passphrase never placed in a URL');

  // Verify with the wrong passphrase: real 400 typed error, result stays empty, field cleared.
  setPassphrase(h, OTHER);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.verifyV7DataBackup('v7b_fixture-1'), false);
  const badVerify = server.posts.find((p) => p.method === 'POST' && p.pathname.endsWith('/verify'));
  assert.deepEqual(badVerify.body, { passphrase: OTHER });
  assert.ok(ui.actionError.includes('400') && ui.actionError.includes('ERR_BACKUP_AUTH_FAILED'));
  assert.equal(ui.results.verify, null);
  assert.equal(dataGets(server).length, 9, 'failed verify still re-reads the real state');
  assert.equal(passphraseInput(h).value, '', 'wrong passphrase cleared too');
  assert.equal(ui.actionError.includes(OTHER), false, 'server/client errors do not echo the passphrase');

  // Verify with the right passphrase.
  setPassphrase(h, STRONG);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.verifyV7DataBackup('v7b_fixture-1'), true);
  const okVerify = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/v7b_fixture-1/verify');
  assert.deepEqual(okVerify.body, { passphrase: STRONG });
  assert.equal(passphraseInput(h).value, '');
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-verify-result="v7b_fixture-1"'));
  assert.ok(html.includes('data-v7data-verify-summary="1"'));
  assert.ok(html.includes('2 file(s)'));
  assert.equal(html.includes(STRONG), false);

  // Invalid selection / replace path: client validation sends nothing.
  setDataField(h, 'backup.selection', 'not/in/backup');
  setDataField(h, 'backup.replacePaths', '');
  setPassphrase(h, STRONG);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.previewV7DataBackup('v7b_fixture-1'), false);
  assert.equal(dataRequests(server).length, 0, 'invalid selection sends nothing');
  assert.ok(ui.actionError.includes('not in the backup manifest'));
  setDataField(h, 'backup.selection', 'profile/attachments/welcome.txt');
  setDataField(h, 'backup.replacePaths', 'profile/settings/brand.json');
  setPassphrase(h, STRONG);
  assert.equal(await api.previewV7DataBackup('v7b_fixture-1'), false);
  assert.equal(dataRequests(server).length, 0, 'replace path outside selection sends nothing');
  assert.ok(ui.actionError.includes('Replace path must be part of the restore selection'));

  // Selective preview: exact body, summary/actions rendered from the real preview shape.
  setDataField(h, 'backup.replacePaths', '');
  setPassphrase(h, STRONG);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.previewV7DataBackup('v7b_fixture-1'), true);
  const previewPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/v7b_fixture-1/preview');
  assert.deepEqual(previewPost.body, { passphrase: STRONG, selection: ['profile/attachments/welcome.txt'] });
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-preview-result="v7b_fixture-1" data-v7data-preview-ok="true"'));
  assert.ok(html.includes('data-v7data-preview-summary="1"'));
  assert.ok(html.includes('add 1 · replace 0'));
  assert.ok(html.includes('not selected 1'));
  assert.ok(html.includes('data-v7data-preview-action="add"'));
  assert.ok(html.includes('profile/attachments/welcome.txt'));
  assert.equal(passphraseInput(h).value, '');
  assert.equal(dataGets(server).length, 9, 'preview re-reads all nine live GET routes');

  // Explicit replacePaths without selection: whole backup selected, brand.json replace action.
  setDataField(h, 'backup.selection', '');
  setDataField(h, 'backup.replacePaths', 'profile/settings/brand.json');
  setPassphrase(h, STRONG);
  assert.equal(await api.previewV7DataBackup('v7b_fixture-1'), true);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-preview-action="replace"'));
  assert.ok(html.includes('current-newer-explicitly-overwritten'));
  assert.ok(html.includes('data-v7data-preview-action="add"'), 'welcome.txt is still an add');

  // A blocking preview is still a valid 200 preview: issues rendered, nothing staged.
  setPassphrase(h, STRONG);
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && pathname.endsWith('/preview')
    ? jsonResponse({ preview: { ok: false, issues: [{ code: 'ERR_BACKUP_EPOCH_STALE', message: 'backup access epoch 1 is older than current epoch 2' }], checks: { integrity: 'verified', account: 'ok', schema: 'ok', space: 'ok', security: 'blocked' }, actions: [], summary: { add: 0, replace: 0, unchanged: 0, keepCurrent: 0, notSelected: 0, bytesToWrite: 0 }, security: { ok: false, revokedSubjects: [], publishedKeyCount: 0, backupEpochs: { access: 1, device: 2, publication: 0 }, currentEpochs: { access: 2, device: 2, publication: 0 } } } }, 200)
    : undefined);
  setDataField(h, 'backup.replacePaths', '');
  assert.equal(await api.previewV7DataBackup('v7b_fixture-1'), true, 'blocking issues are a valid 200 preview result');
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-preview-ok="false"'));
  assert.ok(html.includes('data-v7data-preview-issues="1"'));
  assert.ok(html.includes('ERR_BACKUP_EPOCH_STALE'));
  assert.ok(html.includes('backup access epoch 1 is older than current epoch 2'));
  server.override = null;

  // Stage: confirm required, exact body, staged result + refreshed staging list.
  setDataField(h, 'backup.selection', 'profile/attachments/welcome.txt');
  setDataField(h, 'backup.replacePaths', '');
  h.context.confirm = () => false;
  setPassphrase(h, STRONG);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.stageV7DataBackup('v7b_fixture-1'), false);
  assert.equal(dataRequests(server).length, 0, 'cancelled stage sends nothing');
  h.context.confirm = () => true;
  assert.equal(await api.stageV7DataBackup('v7b_fixture-1'), true);
  const stagePost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/v7b_fixture-1/stage');
  assert.deepEqual(stagePost.body, { passphrase: STRONG, selection: ['profile/attachments/welcome.txt'] });
  assert.equal(passphraseInput(h).value, '', 'passphrase cleared after stage');
  assert.equal(dataGets(server).length, 9, 'stage re-reads all nine live GET routes');
  const staged = server.staging[server.staging.length - 1];
  assert.equal(ui.backups.staging.some((item) => item.stagingId === staged.stagingId), true, 'new staging comes from reloaded state');
  html = dataBody(h);
  assert.ok(html.includes(`data-v7data-stage-result="${staged.stagingId}"`));
  assert.ok(html.includes(`data-v7data-staging="${staged.stagingId}"`));
  assert.ok(html.includes('not committed'));

  // Unexpected 2xx payloads are rejected, never treated as success.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && pathname.endsWith('/stage') ? jsonResponse({ ok: true }) : undefined);
  setPassphrase(h, STRONG);
  assert.equal(await api.stageV7DataBackup('v7b_fixture-1'), false);
  assert.ok(ui.actionError.includes('unexpected'));
  server.override = null;

  // A typed 409 stage error leaves the staging list unchanged and re-reads the live state.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && pathname.endsWith('/stage')
    ? jsonResponse({ error: 'backup access epoch is stale', code: 'ERR_BACKUP_EPOCH_STALE' }, 409) : undefined);
  setPassphrase(h, STRONG);
  const beforeStageCount = server.staging.length;
  assert.equal(await api.stageV7DataBackup('v7b_fixture-1'), false);
  assert.ok(ui.actionError.includes('409') && ui.actionError.includes('ERR_BACKUP_EPOCH_STALE'));
  assert.equal(server.staging.length, beforeStageCount, 'failed stage adds no staging');
  assert.equal(ui.backups.staging.length, beforeStageCount, 'UI staging reflects refreshed server state');
  assert.equal(dataGets(server).length > 0, true, 'failed stage still reloads');
  server.override = null;
});

// ---------------------------------------------------------------------------
// 7. Staging commit/discard, retention plan/apply (confirmed) and read-only
//    security epochs/revocations
// ---------------------------------------------------------------------------
test('V7 data staging/retention/security: restore-dir and double-confirmed live commit, discard, plan/apply, read-only security', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openData(h, server);
  const api = h.api;
  const ui = api.settingsV7DataUi;
  const sidA = 'stg_' + 'a'.repeat(20);
  server.requests.length = 0; server.posts.length = 0;

  // Security is read-only: the page never POSTs the security ledger.
  assert.equal(server.posts.some((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/security'), false);
  assert.equal(/post\(\s*V7_DATA\.backupSecurity/.test(SOURCE), false, 'no client POST to the security ledger');
  let html = dataBody(h);
  assert.ok(html.includes('data-v7data-security-source="1"'));
  assert.ok(html.includes('Read-only here'));

  // Restore-dir commit: cancel sends nothing.
  let dialogs = [];
  h.context.confirm = (message) => { dialogs.push(message); return false; };
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.commitV7DataStaging(sidA, 'restore-dir'), false);
  assert.equal(dataRequests(server).length, 0, 'cancelled commit sends nothing');
  // Confirm → exact body, result rendered, staging row shows committed and loses commit actions.
  dialogs = [];
  h.context.confirm = (message) => { dialogs.push(message); return true; };
  assert.equal(await api.commitV7DataStaging(sidA, 'restore-dir'), true);
  assert.equal(dialogs.length, 1);
  const commitPost = server.posts.find((p) => p.method === 'POST' && p.pathname === `/api/v1/v7/backups/staging/${sidA}/commit`);
  assert.deepEqual(commitPost.body, { target: 'restore-dir' });
  assert.equal(dataGets(server).length, 9, 'commit re-reads all nine live GET routes');
  html = dataBody(h);
  assert.ok(html.includes(`data-v7data-commit-result="${sidA}" data-v7data-commit-target="restore-dir"`));
  assert.ok(html.includes('restored 1'));
  assert.ok(html.includes('data-v7data-staging-committed="true"'));
  assert.ok(!html.includes(`data-v7data-staging-commit="${sidA}"`), 'committed staging has no commit buttons');
  assert.equal(ui.backups.staging.find((item) => item.stagingId === sidA).committedAt !== null, true);
  // Already-committed staging cannot be committed again from stale UI state.
  server.requests.length = 0;
  assert.equal(await api.commitV7DataStaging(sidA, 'restore-dir'), false);
  assert.equal(dataRequests(server).length, 0, 'already committed staging sends nothing');

  // Add another uncommitted staging row through the fixture + refresh.
  const addStaging = (suffix) => {
    const sid = 'stg_' + suffix.repeat(20);
    server.staging.push({ stagingId: sid, archiveId: 'v7b_fixture-1', createdAt: iso(T0), baseFingerprint: `fp-${suffix}`, selection: null, replacePaths: [], overwriteExisting: false, stagedFileCount: 1, preservedFileCount: 0, committedAt: null });
    return sid;
  };
  const sidB = addStaging('b');
  await api.refreshSettingsV7Data();

  // Live commit requires two confirmations; declining either sends nothing.
  dialogs = [];
  h.context.confirm = (message) => { dialogs.push(message); return false; };
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.commitV7DataStaging(sidB, 'live'), false);
  assert.equal(dataRequests(server).length, 0, 'cancelled live commit sends nothing');
  let confirmSeq = 0; dialogs = [];
  h.context.confirm = (message) => { dialogs.push(message); confirmSeq += 1; return confirmSeq === 1; };
  assert.equal(await api.commitV7DataStaging(sidB, 'live'), false);
  assert.equal(dialogs.length, 2, 'live commit asks twice; declining the final confirm sends nothing');
  assert.equal(dataRequests(server).length, 0, 'second confirmation declined sends nothing');
  dialogs = [];
  h.context.confirm = (message) => { dialogs.push(message); return true; };
  assert.equal(await api.commitV7DataStaging(sidB, 'live'), true);
  assert.equal(dialogs.length, 2, 'live commit asks two confirmations');
  assert.ok(dialogs[0].includes('LIVE profile files') && dialogs[1].includes('Final confirmation'));
  const livePost = server.posts.find((p) => p.method === 'POST' && p.pathname === `/api/v1/v7/backups/staging/${sidB}/commit`);
  assert.deepEqual(livePost.body, { target: 'live', confirm: true });
  html = dataBody(h);
  assert.ok(html.includes(`data-v7data-commit-result="${sidB}" data-v7data-commit-target="live"`));
  assert.ok(html.includes('Live applied'));
  assert.ok(html.includes('Restore committed to live profile'), 'notice reflects the live target');

  // Failed live commit: typed 409, no optimistic commit, staging stays uncommitted after refresh.
  const sidC = addStaging('c');
  await api.refreshSettingsV7Data();
  h.context.confirm = () => true; dialogs = [];
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && pathname.endsWith('/commit')
    ? jsonResponse({ error: 'backup device epoch is older than current epoch; refusing to restore stale security state', code: 'ERR_BACKUP_EPOCH_STALE' }, 409) : undefined);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.commitV7DataStaging(sidC, 'live'), false);
  assert.ok(ui.actionError.includes('409') && ui.actionError.includes('ERR_BACKUP_EPOCH_STALE'));
  assert.equal(dataGets(server).length, 9, 'failed commit still re-reads the live state');
  assert.equal(ui.backups.staging.find((item) => item.stagingId === sidC).committedAt, null, 'failed commit leaves staging uncommitted');
  assert.equal(ui.results.commit, null, 'no commit result is painted for a failed commit');
  server.override = null;

  // Discard: confirm required, exact body {}, staging disappears after refresh.
  h.context.confirm = () => false;
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.discardV7DataStaging(sidC), false);
  assert.equal(dataRequests(server).length, 0, 'cancelled discard sends nothing');
  h.context.confirm = () => true;
  assert.equal(await api.discardV7DataStaging(sidC), true);
  const discardPost = server.posts.find((p) => p.method === 'POST' && p.pathname === `/api/v1/v7/backups/staging/${sidC}/discard`);
  assert.deepEqual(discardPost.body, {});
  assert.equal(dataGets(server).length, 9, 'discard re-reads all nine live GET routes');
  assert.equal(ui.backups.staging.some((item) => item.stagingId === sidC), false);
  assert.ok(!dataBody(h).includes(`data-v7data-staging="${sidC}"`));

  // Add an older backup for retention planning; planning never deletes.
  const older = JSON.parse(JSON.stringify(server.backups[0]));
  older.id = 'v7b_fixture-0'; older.createdAt = iso(T0 - 86400000); older.archiveFile = 'v7b_fixture-0.shallenc';
  server.backups.unshift(older);
  await api.refreshSettingsV7Data();
  setDataField(h, 'retention.keepLast', ''); setDataField(h, 'retention.keepDays', '');
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await api.planV7DataRetention(), false);
  assert.equal(dataRequests(server).length, 0, 'retention with no policy sends nothing');
  assert.ok(ui.actionError.includes('keepLast and/or keepDays'));
  setDataField(h, 'retention.keepLast', '0');
  assert.equal(await api.planV7DataRetention(), false, 'keepLast 0 rejected client side');
  assert.equal(dataRequests(server).length, 0);
  assert.ok(ui.actionError.includes('positive integer'));
  setDataField(h, 'retention.keepLast', '1'); setDataField(h, 'retention.keepDays', '');
  assert.equal(await api.planV7DataRetention(), true);
  const planPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/retention/plan');
  assert.deepEqual(planPost.body, { keepLast: 1 });
  assert.equal(server.backups.length, 2, 'planning deletes nothing');
  assert.equal(ui.results.retentionPlan.plan.removedIds.includes('v7b_fixture-0'), true);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-retention-plan-result="1"'));
  assert.ok(html.includes('data-v7data-retention-apply="1"'));
  assert.ok(html.includes('v7b_fixture-0'));
  assert.ok(html.includes('data-v7data-retention-plan-summary="1">Kept 1: <code>v7b_fixture-1</code> · Removed 1: <code>v7b_fixture-0</code>.'));
  assert.equal(html.includes('${'), false, 'retention plan template is evaluated, not leaked as source');

  // Apply: cancel sends nothing; confirm sends the planned policy + confirm:true and deletes archives.
  h.context.confirm = () => false;
  server.posts.length = 0;
  assert.equal(await api.applyV7DataRetention(), false);
  assert.equal(server.posts.filter((p) => p.method === 'POST' && p.pathname.endsWith('/retention/apply')).length, 0, 'cancelled apply sends nothing');
  assert.equal(server.backups.length, 2);
  let retentionDialog = '';
  h.context.confirm = (message) => { retentionDialog = message; return true; };
  assert.equal(await api.applyV7DataRetention(), true);
  assert.ok(retentionDialog.includes('permanently deletes 1 archive'));
  assert.ok(retentionDialog.includes('v7b_fixture-0'));
  const applyPost = server.posts.find((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/retention/apply');
  assert.deepEqual(applyPost.body, { keepLast: 1, confirm: true });
  assert.equal(server.backups.length, 1);
  assert.equal(ui.backups.list.length, 1, 'archive list came from the post-apply reload');
  assert.equal(ui.backups.list[0].id, 'v7b_fixture-1');
  html = dataBody(h);
  assert.ok(!html.includes('data-v7data-backup="v7b_fixture-0"'));
  assert.ok(html.includes('data-v7data-backup="v7b_fixture-1"'));
  assert.ok(ui.actionNotice.includes('Retention applied'));

  // Apply without planning first: no request. A refresh clears the old plan.
  await api.refreshSettingsV7Data();
  server.posts.length = 0;
  assert.equal(await api.applyV7DataRetention(), false);
  assert.equal(server.posts.filter((p) => p.method === 'POST' && p.pathname.endsWith('/retention/apply')).length, 0, 'apply without a plan sends nothing');
  assert.ok(ui.actionError.includes('Plan retention first'));

  // Security is still read-only here; no POST to the security ledger ever happened.
  assert.equal(server.posts.some((p) => p.method === 'POST' && p.pathname === '/api/v1/v7/backups/security'), false);
  html = dataBody(h);
  assert.ok(html.includes('data-v7data-epoch="device"'));
  assert.ok(html.includes('device:dev-fixture'));
});

// ---------------------------------------------------------------------------
// 8. Fail closed: 401/403 owner-only block, non-owner sends nothing, per-section
//    404/503/malformed clear only that data, status ok:false fails its family
// ---------------------------------------------------------------------------
test('V7 data fail closed: 401/403 owner-only, non-owner sends nothing, 404/503/invalid clear only failing sections, ok:false fails family, recovery', async () => {
  // (a) 403 blocks the whole card; no forms or passphrase field are shown.
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  server.forcedStatus = 403;
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7DataUi.loaded && !h.api.settingsV7DataUi.loading, '403 load completes');
  const api = h.api; const ui = api.settingsV7DataUi;
  assert.equal(ui.blocked, true, '403 blocks owner-only data controls');
  assert.equal(ui.context.status, null); assert.equal(ui.context.entries.length, 0);
  assert.equal(ui.backups.status, null); assert.equal(ui.backups.list.length, 0);
  let html = dataBody(h);
  assert.ok(html.includes('data-v7data-blocked="1"') && html.includes('data-v7data-owner-only-blocked="1"'));
  assert.ok(html.includes('Owner-only'));
  assert.ok(!html.includes('id="v3-v7data-entry-form"'), 'no entry form after 403');
  assert.ok(!html.includes('id="v3-v7data-backup-form"'), 'no backup form after 403');
  assert.ok(!html.includes('v3-v7data-passphrase'), 'no passphrase field after 403');
  assert.ok(!html.includes('data-v7data-entry="entry-1"'), 'no live state after 403');

  // Recovery: a fresh 200 response unblocks and repopulates.
  server.forcedStatus = null; server.requests.length = 0;
  assert.equal(await api.refreshSettingsV7Data(), true);
  assert.equal(ui.blocked, false);
  assert.equal(dataGets(server).length, 9, 'retry re-reads all nine routes');
  html = dataBody(h);
  assert.ok(html.includes('id="v3-v7data-entry-form"'));
  assert.ok(html.includes('id="v3-v7data-backup-form"'));
  assert.ok(html.includes('data-v7data-entry="entry-1"'));

  // (b) 401 also blocks with a sign-in message; all state is cleared.
  server.forcedStatus = 401;
  assert.equal(await api.refreshSettingsV7Data(), false);
  assert.equal(ui.blocked, true);
  assert.ok(ui.blockedMessage.includes('sign in'), '401 says sign in as owner');
  assert.equal(ui.context.entries.length, 0);
  assert.equal(ui.backups.list.length, 0);
  assert.ok(dataBody(h).includes('data-v7data-blocked="1"'));
  server.forcedStatus = null;
  assert.equal(await api.refreshSettingsV7Data(), true);

  // (c) A positively identified non-owner sends no V7 data request at all.
  const server2 = makeV7DataServer();
  const h2 = createHarness({ url: CODE_BOOT, onV7: server2.handle });
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h2.fetchCalls.filter((line) => /\/(context|backups)\b/.test(String(line))).length, 0, 'non-owner V7 data reads are skipped');
  assert.equal(h2.api.settingsV7DataUi.blocked, true);
  assert.ok(h2.api.settingsV7DataBodyHtml().includes('data-v7data-blocked="1"'));

  // (d) Per-section failures clear only their own data; healthy sections stay.
  const server3 = makeV7DataServer();
  const h3 = createHarness({ url: CODE_BOOT, onV7: server3.handle });
  await openData(h3, server3);
  const ui3 = h3.api.settingsV7DataUi;
  server3.override = ({ pathname, method, jsonResponse }) => {
    if (method === 'GET' && pathname === '/api/v1/v7/context/entries') return jsonResponse({ error: 'not found', code: 'v7/not-found' }, 404);
    if (method === 'GET' && pathname === '/api/v1/v7/context/policies') return jsonResponse({ error: 'state unreadable', code: 'v7/context-state-unreadable' }, 503);
    if (method === 'GET' && pathname === '/api/v1/v7/context/status') return jsonResponse({ ok: true }, 200); // unexpected shape
    return undefined;
  };
  assert.equal(await h3.api.refreshSettingsV7Data(), false);
  assert.equal(ui3.blocked, false, 'section-level failures do not trigger the owner block');
  assert.equal(ui3.sectionErrors.entries.kind, 'unsupported');
  assert.equal(ui3.sectionErrors.policies.kind, 'unavailable');
  assert.equal(ui3.sectionErrors.context.kind, 'invalid');
  assert.equal(ui3.context.entries.length, 0, 'stale entries cleared on 404');
  assert.equal(ui3.context.policies.length, 0, 'stale policies cleared on 503');
  assert.equal(ui3.context.status, null, 'stale status cleared on malformed 200');
  assert.ok(Array.isArray(ui3.context.audit) && ui3.context.audit.length > 0, 'healthy audit keeps its real data');
  let html3 = dataBody(h3);
  assert.ok(html3.includes('data-v7data-error="entries" data-v7data-error-kind="unsupported" data-v7data-error-status="404"'));
  assert.ok(html3.includes('data-v7data-error="policies" data-v7data-error-kind="unavailable" data-v7data-error-status="503"'));
  assert.ok(html3.includes('data-v7data-error="context" data-v7data-error-kind="invalid"'));
  assert.ok(!html3.includes('id="v3-v7data-entry-form"'), 'no entry form/table while entries failed');
  assert.ok(!html3.includes('id="v3-v7data-policy-form"'), 'no policy form while policies failed');
  assert.ok(html3.includes('data-v7data-audit-record="approve"'), 'healthy audit still rendered');
  assert.ok(html3.includes('id="v3-v7data-retrieve-form"'), 'query section stays usable when only entries/policies failed');
  server3.override = null;
  assert.equal(await h3.api.refreshSettingsV7Data(), true);
  assert.equal(Object.keys(ui3.sectionErrors).length, 0, 'section errors clear after a healthy refresh');
  assert.ok(dataBody(h3).includes('id="v3-v7data-entry-form"'));

  // (e) context status ok:false fails the whole context family closed.
  server3.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/context/status'
    ? jsonResponse({ ok: false, code: 'v7/context-state-unreadable', error: 'persisted state digest mismatch' }, 200) : undefined);
  assert.equal(await h3.api.refreshSettingsV7Data(), false);
  for (const key of ['context', 'entries', 'policies', 'audit', 'query']) assert.equal(ui3.sectionErrors[key].kind, 'unavailable', `${key} fails closed for unreadable context state`);
  assert.equal(ui3.context.entries.length, 0, 'entries cleared when context state is unreadable even if GET entries returned 200');
  assert.equal(ui3.context.audit.length, 0);
  assert.equal(ui3.context.status, null);
  html3 = dataBody(h3);
  assert.ok(html3.includes('data-v7data-error="entries" data-v7data-error-kind="unavailable"'));
  assert.ok(!html3.includes('id="v3-v7data-entry-form"'));
  assert.ok(!html3.includes('id="v3-v7data-retrieve-form"'));
  assert.ok(html3.includes('data-v7data-backup="v7b_fixture-1"'), 'backup section still shows real data');
  server3.override = null;
  assert.equal(await h3.api.refreshSettingsV7Data(), true);

  // (f) backup status ok:false fails the whole backup family closed.
  server3.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/backups/status'
    ? jsonResponse({ ok: false, code: 'v7/backup-state-unreadable', error: 'state digest mismatch' }, 200) : undefined);
  assert.equal(await h3.api.refreshSettingsV7Data(), false);
  for (const key of ['backups', 'sources', 'security', 'staging']) assert.equal(ui3.sectionErrors[key].kind, 'unavailable', `${key} fails closed for unreadable backup state`);
  assert.equal(ui3.backups.list.length, 0);
  assert.equal(ui3.backups.sources.length, 0);
  assert.equal(ui3.backups.security, null);
  assert.equal(ui3.backups.staging.length, 0);
  html3 = dataBody(h3);
  assert.ok(!html3.includes('id="v3-v7data-backup-form"'));
  assert.ok(!html3.includes('v3-v7data-passphrase'));
  assert.ok(html3.includes('data-v7data-error="backups" data-v7data-error-kind="unavailable"'));
  assert.ok(html3.includes('data-v7data-error="staging" data-v7data-error-kind="unavailable"'));
  assert.ok(html3.includes('data-v7data-entry="entry-1"'), 'context entries stay rendered when only backup state is unreadable');
  server3.override = null;
  assert.equal(await h3.api.refreshSettingsV7Data(), true);

  // (g) malformed 200 backup list is invalid and clears only the list/status; other families stay.
  server3.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/backups' ? jsonResponse({}, 200) : undefined);
  assert.equal(await h3.api.refreshSettingsV7Data(), false);
  assert.equal(ui3.sectionErrors.backups.kind, 'invalid');
  assert.equal(ui3.backups.list.length, 0);
  assert.equal(ui3.backups.status, null);
  html3 = dataBody(h3);
  assert.ok(html3.includes('data-v7data-error="backups" data-v7data-error-kind="invalid"'));
  assert.ok(html3.includes('data-v7data-source="settings"'), 'sources stay independently rendered');
  assert.ok(html3.includes('data-v7data-epoch="device"'), 'security stays independently rendered');
  server3.override = null;
  assert.equal(await h3.api.refreshSettingsV7Data(), true);

  // (h) 503 backup list maps to unavailable with the typed code; state is cleared and recovers.
  server3.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/backups'
    ? jsonResponse({ error: 'backup state unreadable', code: 'v7/backup-state-unreadable' }, 503) : undefined);
  assert.equal(await h3.api.refreshSettingsV7Data(), false);
  assert.equal(ui3.sectionErrors.backups.kind, 'unavailable');
  assert.ok(ui3.sectionErrors.backups.message.includes('503'));
  assert.ok(ui3.sectionErrors.backups.message.includes('v7/backup-state-unreadable'));
  assert.equal(ui3.backups.list.length, 0);
  server3.override = null;
  assert.equal(await h3.api.refreshSettingsV7Data(), true);

  // (i) A mid-view 403 blocks again and clears everything (no stale data stays visible).
  server3.forcedStatus = 403;
  assert.equal(await h3.api.refreshSettingsV7Data(), false);
  assert.equal(ui3.blocked, true);
  assert.equal(ui3.context.status, null);
  assert.equal(ui3.context.entries.length, 0);
  assert.equal(ui3.backups.list.length, 0);
  html3 = dataBody(h3);
  assert.ok(html3.includes('data-v7data-blocked="1"'));
  assert.ok(!html3.includes('id="v3-v7data-entry-form"'));
  assert.ok(!html3.includes('data-v7data-entry="entry-1"'));
  server3.forcedStatus = null;
  assert.equal(await h3.api.refreshSettingsV7Data(), true);
});

// ---------------------------------------------------------------------------
// 9. Manual refresh re-reads the nine real routes, keeps drafts, clears
//    transient results, clears the passphrase field and adds no timers
// ---------------------------------------------------------------------------
test('V7 data refresh: re-reads nine real GETs, keeps form drafts, clears transient results/passphrase, adds no timers', async () => {
  const server = makeV7DataServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openData(h, server);
  const api = h.api; const ui = api.settingsV7DataUi;

  // Produce a transient retrieve result, then start a draft edit before refreshing.
  setDataField(h, 'retrieve.scopeId', 'p1');
  setDataField(h, 'retrieve.query', 'runtime policy');
  setDataField(h, 'retrieve.providerDestination', 'local');
  assert.equal(await api.retrieveV7DataContext(), true);
  assert.ok(ui.results.retrieve, 'retrieve result exists before refresh');
  setDataField(h, 'retrieve.query', 'draft query');
  setDataField(h, 'entry.title', 'Draft entry title');
  setPassphrase(h, STRONG);
  const timersBefore = h.timers.length;
  const loadedAtBefore = ui.loadedAt;
  server.requests.length = 0; server.posts.length = 0;

  assert.equal(await api.refreshSettingsV7Data(), true);
  assert.equal(dataGets(server).length, 9, 'refresh re-reads exactly the nine data GETs');
  assert.deepEqual(dataGets(server).slice().sort(), [
    'GET /api/v1/v7/backups', 'GET /api/v1/v7/backups/security', 'GET /api/v1/v7/backups/sources',
    'GET /api/v1/v7/backups/staging', 'GET /api/v1/v7/backups/status', 'GET /api/v1/v7/context/audit?limit=30',
    'GET /api/v1/v7/context/entries?limit=500&includeDeleted=1', 'GET /api/v1/v7/context/policies', 'GET /api/v1/v7/context/status',
  ]);
  assert.equal(server.posts.filter((p) => p.method === 'POST').length, 0, 'refresh is read-only');
  assert.equal(ui.entryForm.title, 'Draft entry title', 'entry draft preserved across refresh');
  assert.equal(ui.retrieveForm.query, 'draft query', 'retrieve draft preserved across refresh');
  assert.equal(passphraseInput(h).value, '', 'refresh clears the passphrase field (never re-rendered)');
  assert.equal(ui.results.retrieve, null, 'transient results are cleared by refresh');
  assert.equal(ui.results.preview, null);
  assert.ok(ui.loadedAt >= loadedAtBefore);
  assert.equal(h.timers.length, timersBefore, 'V7 data loader adds no timers of its own');

  // Manual Refresh click uses the same nine-route loader and preserves drafts.
  server.requests.length = 0;
  api.handleViewClick({ target: control({ v7dataRefresh: '' }), preventDefault() {} });
  await waitFor(() => dataGets(server).length === 9 && !ui.loading, 'manual refresh completes');
  assert.equal(ui.actionError, null);
  assert.equal(ui.entryForm.title, 'Draft entry title');
  assert.equal(server.posts.filter((p) => p.method === 'POST').length, 0);
  assert.equal(h.timers.length, timersBefore, 'manual refresh adds no timers');

  // Changed real state is painted after refresh.
  server.entries[0].title = 'Retitled by the real runtime';
  assert.equal(await api.refreshSettingsV7Data(), true);
  assert.ok(dataBody(h).includes('Retitled by the real runtime'));
  assert.equal(h.timers.length, timersBefore, 'repeated refresh still schedules no timers');
});
