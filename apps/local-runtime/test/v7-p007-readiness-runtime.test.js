// V7.1 P0-07 Execution Readiness — runtime wiring + UI tests.
//
// Runs the REAL createApp routes against a temp SQLite DB, injected complete
// hardware facts and a fixed v7 clock; the UI tests run the REAL v3-client.js
// / v3-style.css source in a Node VM with a mocked fetch boundary. The opt-in
// live Chromium/loopback-IdP proof lives in v7-p007-readiness-live-e2e.test.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import * as settingsRegistry from '../src/settingsRegistry.js';
import { createApp } from '../src/app.js';
import {
  createExecutionReadinessRuntime, buildReadinessEffectiveConfig, readinessClockMs,
} from '../src/readinessRuntime.js';
import {
  evaluateExecutionReadiness, READINESS_FLAG_IDS, READINESS_CHECK_IDS,
} from '../../../packages/shall-product/src/executionReadiness.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

// Deterministic flags for this test file only: remove any ambient SHALL_* switches
// that would otherwise change the env-default option values (restored on exit).
const READINESS_ENV_KEYS = [
  'SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_UNIFIED_SPENDING', 'SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS', 'SHALL_V7_HARDWARE_PROFILE',
  'SHALL_SCHEDULE_EXECUTOR', 'SHALL_V7_WATCHDOG_TICK_MS', 'SHALL_V7_BUDGET_CURRENCY', 'SHALL_V7_BUDGET_TIMEZONE',
];
const savedReadinessEnv = new Map(READINESS_ENV_KEYS.map((key) => [key, process.env[key]]));
for (const key of READINESS_ENV_KEYS) delete process.env[key];
after(() => {
  for (const key of READINESS_ENV_KEYS) {
    if (savedReadinessEnv.get(key) === undefined) delete process.env[key];
    else process.env[key] = savedReadinessEnv.get(key);
  }
});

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
    'v7CheckedReadinessPayload', 'loadSettingsV7Readiness', 'refreshSettingsV7Readiness',
    'recheckSettingsV7Readiness', 'v7ReadinessSectionHtml', 'v7ReadinessHtml', 'v7ReadinessToolbarHtml',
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
// Deterministic w215-shaped fixtures. These mirror the fields the real owner
// routes return (status counts, budget snapshot, hardware report, watchdog
// status) — no invented response fields are used by the client.

// ===========================================================================
// Runtime wiring — real createApp routes, temp SQLite, fixed v7 clock
// ===========================================================================

const BASE = Date.parse('2026-12-23T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const isRec = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const HW_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});

function bootRuntime(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w274-readiness-'));
  const clock = { now: BASE };
  const runtime = createApp({
    dbPath: join(dir, 'v7-readiness.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7WatchdogTickMs: 0,
    v7HostResourceFacts: () => ({ ...HW_FACTS }),
    v7HardwareJobs: [], v7HardwareLoadedModels: [],
    v7HardwareProfile: 'balanced',
    ...extra,
  });
  return { runtime, dir, clock };
}
function closeRuntime(ctx) {
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}
function checksById(readiness) { return new Map((readiness.checks || []).map((check) => [check.id, check])); }
async function request(app, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}

// ---------------------------------------------------------------------------
// 0. Pure adapter contract (no app, no clock/env access inside the adapter)
// ---------------------------------------------------------------------------
test('V7 readiness adapter: buildReadinessEffectiveConfig records value/source/timestamps and rejects non-flag or non-boolean entries', () => {
  const built = buildReadinessEffectiveConfig({
    observedAt: iso(BASE), capturedAt: iso(BASE - 1000),
    flags: [
      { id: 'SHALL_V7_HARDWARE_ENFORCEMENT', value: true, source: 'createApp', detail: 'createApp option v7HardwareEnforcement', envVar: 'SHALL_V7_HARDWARE_ENFORCEMENT', option: 'v7HardwareEnforcement' },
      { id: 'SHALL_V7_BUDGET_ENFORCEMENT', value: false, source: 'env', detail: 'environment SHALL_V7_BUDGET_ENFORCEMENT="0"' },
      { id: 'SHALL_V7_HARDWARE_UNLOAD', value: 'yes', source: 'createApp' }, // not boolean -> omitted (=> Unknown in the evaluator)
      { id: 'NOT_A_READINESS_FLAG', value: true, source: 'createApp' }, // ignored
    ],
  });
  assert.deepEqual(Object.keys(built.effectiveConfig.values).sort(), ['SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_HARDWARE_ENFORCEMENT']);
  assert.equal(built.effectiveConfig.observedAt, iso(BASE));
  assert.deepEqual(built.effectiveConfig.values.SHALL_V7_HARDWARE_ENFORCEMENT, { value: true, source: 'createApp', observedAt: iso(BASE) });
  assert.deepEqual(built.effectiveConfig.values.SHALL_V7_BUDGET_ENFORCEMENT, { value: false, source: 'env', observedAt: iso(BASE) });
  assert.equal(built.provenance.length, 2);
  const p = built.provenance.find((entry) => entry.id === 'SHALL_V7_HARDWARE_ENFORCEMENT');
  assert.equal(p.observedAt, iso(BASE));
  assert.equal(p.capturedAt, iso(BASE - 1000));
  assert.equal(p.effectiveValue, true);
  assert.equal(p.flagValue, true);
  assert.equal(readinessClockMs('2026-12-23T10:00:00.000Z'), BASE);
  assert.equal(readinessClockMs('2026-12-23T10:00:00'), null, 'zone-less timestamps are rejected');
  // The pure evaluator turns the omitted (non-boolean) flag into Unknown.
  const snapshot = evaluateExecutionReadiness({ now: iso(BASE), effectiveConfig: built.effectiveConfig, observations: {} });
  assert.equal(checksById(snapshot).get('SHALL_V7_HARDWARE_UNLOAD').status, 'Unknown');
});

test('V7 readiness adapter: evaluate → recheck diff → clock-driven invalidation is the pure evaluator, not an adapter reimplementation', () => {
  let now = BASE;
  let backupFresh = true;
  let evidenceAt = iso(BASE);
  const flags = READINESS_FLAG_IDS.map((id) => ({ id, value: true, source: 'createApp', detail: 'createApp option' }));
  const runtime = createExecutionReadinessRuntime({
    now: () => now,
    collect: ({ nowIso }) => {
      const { effectiveConfig, provenance } = buildReadinessEffectiveConfig({ observedAt: evidenceAt, capturedAt: iso(BASE), flags });
      const observations = {
        host: {
          observedAt: evidenceAt, available: true, factsComplete: true, failSafeActive: false, thermal: 'nominal',
          memoryFreePercent: 60, memoryPressure: 'normal', diskFreeBytes: 200 * 1024 ** 3,
          diskTotalBytes: 500 * 1024 ** 3, maxConcurrency: 2, pressure: 'nominal', missingMetrics: [],
        },
        backup: backupFresh
          ? { observedAt: evidenceAt, lastBackupAt: evidenceAt, lastVerifiedRestoreAt: evidenceAt, verifiedRestoreOk: true }
          : { observedAt: evidenceAt, lastBackupAt: evidenceAt, lastVerifiedRestoreAt: null },
        identity: {
          observedAt: evidenceAt, configured: true, authenticated: true, signedIn: true, ownerBound: true,
          sessionValid: true, expiresAt: iso(now + 3600000),
        },
        leases: { observedAt: evidenceAt, observable: true, active: [] },
        permissions: { observedAt: evidenceAt, mode: 'auto', activeGrants: [] },
        stopPath: { observedAt: evidenceAt, available: true, dispatchFrozen: false, pendingAcknowledgements: 0 },
      };
      return { effectiveConfig, observations, provenance };
    },
  });
  const first = runtime.check();
  assert.equal(first.schema, 'shall.executionReadiness.snapshot.v1');
  assert.equal(first.unattendedAllowed, true);
  assert.equal(first.supervisedReady, true);
  assert.equal(first.needsRecheck, false);
  assert.equal(first.provenance.length, READINESS_FLAG_IDS.length);
  assert.equal(first.recheck, null, 'a first evaluation has no previous snapshot to diff against');

  backupFresh = false;
  const second = runtime.check({ recheck: true });
  assert.equal(second.unattendedAllowed, false);
  assert.deepEqual(second.recheck.changed.map((c) => c.id), ['backup']);
  assert.equal(second.recheck.changed[0].from, 'Enabled');
  assert.equal(second.recheck.changed[0].to, 'Degraded');
  assert.equal(second.recheck.lostUnattendedAllowed, true);
  assert.equal(second.recheck.unchanged, 11);

  backupFresh = true;
  const restored = runtime.check({ recheck: true });
  assert.equal(restored.unattendedAllowed, true);
  assert.equal(restored.recheck.becameUnattendedAllowed, true);

  // Advance past the 5-minute observation validity without refreshing evidence:
  // the pure evaluator invalidates every stale observation (never Enabled).
  now = BASE + 5 * 60_000 + 1;
  const stale = runtime.check();
  assert.equal(stale.unattendedAllowed, false);
  assert.equal(stale.needsRecheck, true);
  const staleIds = stale.checks.filter((check) => check.evidence?.stale === true).map((check) => check.id);
  assert.ok(staleIds.includes('hostPressure') && staleIds.includes('leases') && staleIds.includes('stopPath'), 'stale observations are invalidated');
  assert.equal(Object.values(stale.statusByFlag).every((status) => status !== 'Enabled'), true, 'stale config is never Enabled');
});

// ---------------------------------------------------------------------------
// 1. Default (all opt-in flags OFF) runtime
// ---------------------------------------------------------------------------
test('V7 readiness runtime: default createApp → real host report, Disabled effective OFF flags, honest missing evidence, not ready', async () => {
  const ctx = bootRuntime();
  try {
    const first = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const readiness = first.body.readiness;
    assert.equal(readiness.schema, 'shall.executionReadiness.snapshot.v1');
    assert.equal(readiness.viewSchema, 'shall.v7ExecutionReadiness.view.v1');
    assert.equal(readiness.adapterSchema, 'shall.v7ExecutionReadiness.runtime.v1');
    assert.equal(readiness.checks.length, 12);
    assert.deepEqual(readiness.checks.map((check) => check.id), [...READINESS_CHECK_IDS]);
    const byId = checksById(readiness);

    // The six effective flags are the REAL default-off createApp values (never a
    // hardcoded truthy constant); the provenance says they are runtime defaults.
    for (const id of READINESS_FLAG_IDS) {
      const check = byId.get(id);
      assert.equal(check.status, 'Disabled', id);
      assert.equal(check.effectiveValue, false, id);
      assert.equal(check.effectiveSource, 'runtime', id);
      assert.equal(check.evidence.trustedSource, true, id);
      assert.ok(check.remedy && typeof check.remedy.action === 'string', `${id} has a remedy`);
      assert.equal(Object.prototype.hasOwnProperty.call(readiness.inputs.effectiveConfig.values, id), true, id);
    }
    assert.equal(byId.get('SHALL_V7_HARDWARE_ENFORCEMENT').requiredForUnattended, true);
    assert.equal(byId.get('SHALL_V7_BUDGET_ENFORCEMENT').requiredForUnattended, true);
    assert.equal(byId.get('SHALL_V7_WATCHDOG_ADMISSION_BLOCK').requiredForUnattended, true);
    assert.equal(byId.get('SHALL_NIGHT_SHIFT_EXECUTOR').requiredForUnattended, false);
    assert.equal(byId.get('SHALL_V7_HARDWARE_UNLOAD').requiredForUnattended, false);
    assert.equal(byId.get('SHALL_V7_EGRESS_ENFORCEMENT').requiredForUnattended, true,
      'SW-401 F3: this runtime can egress, so egress enforcement is required for unattended readiness');

    // Host readiness is evaluated from the REAL v7Runtime hardware report.
    const host = byId.get('hostPressure');
    assert.equal(host.status, 'Enabled');
    assert.equal(host.evidence.thermal, 'nominal');
    assert.equal(host.evidence.memoryFreePercent, 62.5);
    assert.equal(host.evidence.diskFreeBytes, 200 * 1024 ** 3);
    assert.equal(host.evidence.maxConcurrency, 2);

    // No backup / restore evidence => Degraded + remedy (never fabricated Enabled).
    const backup = byId.get('backup');
    assert.equal(backup.status, 'Degraded');
    assert.equal(backup.reasonCode, 'backup_missing');
    assert.equal(backup.evidence.lastVerifiedRestoreAt, null);
    assert.equal(backup.evidence.lastBackupAt, null);
    assert.match(backup.remedy.action, /backup/i);

    // Legacy auth-unconfigured runtime: honestly Blocked (not "authenticated").
    assert.equal(byId.get('identity').status, 'Blocked');
    assert.equal(byId.get('identity').reasonCode, 'identity_not_configured');
    assert.ok(byId.get('identity').remedy && byId.get('identity').remedy.action);
    // 0 active leases, auto permission default, and the emergency service is reachable.
    assert.equal(byId.get('leases').status, 'Enabled');
    assert.equal(readiness.activeLeases.length, 0);
    assert.equal(byId.get('permissions').status, 'Enabled');
    assert.equal(byId.get('permissions').evidence.mode, 'auto');
    assert.equal(byId.get('stopPath').status, 'Enabled');
    assert.equal(byId.get('stopPath').evidence.control, 'emergencyControl.listStops');

    assert.equal(readiness.unattendedAllowed, false);
    assert.equal(readiness.supervisedReady, false);
    assert.equal(readiness.unattendedReasonCode, 'required_controls_blocked');
    assert.equal(readiness.needsRecheck, false);
    assert.equal(readiness.overall.unattended.allowed, false);
    assert.equal(readiness.overall.status, 'Blocked');

    // Provenance: captured at boot + observed at this read, all six flags.
    assert.equal(readiness.provenance.length, 6);
    for (const entry of readiness.provenance) {
      assert.equal(entry.observedAt, iso(BASE));
      assert.equal(entry.capturedAt, iso(BASE));
      assert.equal(entry.source, 'runtime');
      assert.match(entry.detail, /default false/);
    }
    for (const value of Object.values(readiness.inputs.effectiveConfig.values)) assert.equal(value.observedAt, iso(BASE));
    assert.equal(readiness.inputs.effectiveConfig.observedAt, iso(BASE));

    // POST /recheck returns the pure evaluator's diff against the previous snapshot.
    const second = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(second.status, 200);
    assert.ok(isRec(second.body.readiness.recheck));
    assert.equal(second.body.readiness.recheck.changed.length, 0);
    assert.equal(second.body.readiness.recheck.unchanged, 12);
    assert.equal(second.body.readiness.recheck.previousEvaluatedAt, iso(BASE));
    // Owner-only payload contains no cookies/tokens/credentials.
    const text = JSON.stringify(second.body);
    assert.equal(text.includes('shall_web_session'), false);
    assert.equal(/authorization\s*[:=]/i.test(text), false);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Backup freshness + verified restore evidence via the real DB tables
// ---------------------------------------------------------------------------
test('V7 readiness recheck: fresh completed backup + real verified-restore row → backup Enabled; synthetic rows are ignored; failed restore Blocked', async () => {
  const ctx = bootRuntime();
  try {
    const initial = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(checksById(initial.body.readiness).get('backup').status, 'Degraded');
    ctx.runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
      .run('bk_w274_real', iso(BASE), 'fixture://w274-backup', '{"fixture":true}', 'sha256:w274', 'completed');
    ctx.runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
      .run('rt_w274_real', 'bk_w274_real', iso(BASE - 5000), iso(BASE), JSON.stringify({ ok: true, method: 'w274-fixture-restore' }));
    const second = await request(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck');
    assert.equal(second.status, 200);
    const readiness = second.body.readiness;
    const byId = checksById(readiness);
    assert.equal(byId.get('backup').status, 'Enabled');
    assert.equal(byId.get('backup').evidence.lastBackupAt, iso(BASE));
    assert.equal(byId.get('backup').evidence.lastVerifiedRestoreAt, iso(BASE));
    assert.equal(byId.get('backup').evidence.verifiedRestoreOk, true);
    assert.equal(readiness.backups.lastBackupAt, iso(BASE));
    assert.equal(readiness.backups.lastVerifiedRestoreAt, iso(BASE));
    assert.ok(readiness.recheck.changed.some((change) => change.id === 'backup' && change.from === 'Degraded' && change.to === 'Enabled'));
    assert.equal(readiness.recheck.unchanged, 11);

    // Synthetic recovery-test fixture rows are NOT verified restore evidence.
    ctx.runtime.db.prepare('DELETE FROM recovery_tests WHERE id = ?').run('rt_w274_real');
    ctx.runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
      .run('rt_w274_synthetic', 'bk_w274_real', iso(BASE - 1000), iso(BASE), JSON.stringify({ ok: true, synthetic: true }));
    const third = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    const synthetic = checksById(third.body.readiness).get('backup');
    assert.equal(synthetic.status, 'Degraded');
    assert.equal(synthetic.reasonCode, 'restore_never_verified');
    assert.equal(third.body.readiness.backups.lastVerifiedRestoreAt, null);

    // A real failed restore is Blocked, never Enabled.
    ctx.runtime.db.prepare('UPDATE recovery_tests SET result_json = ? WHERE id = ?').run(JSON.stringify({ ok: false }), 'rt_w274_synthetic');
    const fourth = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    const failed = checksById(fourth.body.readiness).get('backup');
    assert.equal(failed.status, 'Blocked');
    assert.equal(failed.reasonCode, 'restore_verification_failed');

    // A backup older than 7 days is Degraded backup_stale (with a current OK restore).
    ctx.runtime.db.prepare('UPDATE recovery_tests SET result_json = ? WHERE id = ?').run(JSON.stringify({ ok: true }), 'rt_w274_synthetic');
    ctx.runtime.db.prepare('UPDATE backups SET ts = ? WHERE id = ?').run(iso(BASE - 8 * 24 * 60 * 60 * 1000), 'bk_w274_real');
    const stale = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(checksById(stale.body.readiness).get('backup').status, 'Degraded');
    assert.equal(checksById(stale.body.readiness).get('backup').reasonCode, 'backup_stale');
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. createApp options are the effective values; unified spending replaces budget gate
// ---------------------------------------------------------------------------
test('V7 readiness runtime: createApp-enabled flags → Enabled with createApp provenance; unified spending truth; still no fabricated unattended', async () => {
  const ctx = bootRuntime({
    v7HardwareEnforcement: true, v7UnifiedSpending: true, v7WatchdogAdmissionBlock: true, autoRunNightShift: true,
    v7HardwareUnload: true, v7EgressEnforcement: true,
    ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
  });
  try {
    const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const readiness = res.body.readiness;
    const byId = checksById(readiness);
    for (const id of READINESS_FLAG_IDS) {
      if (id === 'SHALL_V7_BUDGET_ENFORCEMENT') continue; // F2 fixed: gate on + zero limits is not Enabled
      const check = byId.get(id);
      assert.equal(check.status, 'Enabled', id);
      assert.equal(check.effectiveValue, true, id);
      assert.equal(check.effectiveSource, 'createApp', id);
      assert.equal(check.remedy, null, id);
    }
    // SW-401 F2: unified spending gate on but zero configured budgets => the
    // budget check is a Disabled blocker with configured-limit evidence.
    const budgetCheck = byId.get('SHALL_V7_BUDGET_ENFORCEMENT');
    assert.equal(budgetCheck.status, 'Disabled');
    assert.equal(budgetCheck.reasonCode, 'budget_limit_missing');
    assert.equal(budgetCheck.effectiveValue, false);
    assert.equal(budgetCheck.effectiveSource, 'createApp');
    assert.equal(budgetCheck.evidence.limitCount, 0);
    assert.equal(budgetCheck.evidence.limitSource, 'unified');
    assert.equal(budgetCheck.evidence.gateEnabled, true);
    assert.ok(budgetCheck.remedy && /budget limit/i.test(budgetCheck.remedy.action));
    const provenance = new Map(readiness.provenance.map((entry) => [entry.id, entry]));
    const budget = provenance.get('SHALL_V7_BUDGET_ENFORCEMENT');
    assert.equal(budget.source, 'createApp');
    assert.match(budget.detail, /unified SpendingAuthority/);
    assert.equal(budget.envVar, 'SHALL_V7_UNIFIED_SPENDING');
    assert.equal(budget.option, 'v7UnifiedSpending');
    assert.equal(budget.flagValue, false, 'the legacy v7BudgetEnforcement option was NOT set');
    assert.match(provenance.get('SHALL_V7_HARDWARE_UNLOAD').detail, /armed/);
    assert.match(provenance.get('SHALL_V7_EGRESS_ENFORCEMENT').detail, /egress enforcement active/);
    for (const value of Object.values(readiness.inputs.effectiveConfig.values)) {
      assert.equal(typeof value.value, 'boolean');
      assert.equal(value.source, 'createApp');
    }
    assert.equal(readiness.inputs.effectiveConfig.values.SHALL_V7_BUDGET_ENFORCEMENT.value, false,
      'the effective budget value requires a configured limit as well as the gate');
    // The runtime's legacy budget gate is still OFF; readiness truthfully
    // reports the unified SpendingAuthority gate that actually protects budget.
    const enforcement = ctx.runtime.v7Runtime.enforcementStatus().enabled;
    assert.equal(enforcement.budget, false);
    assert.equal(enforcement.hardware, true);
    assert.equal(enforcement.watchdogAdmissionBlock, true);
    // All six flags Enabled is NOT enough for unattended: missing backup /
    // unconfigured auth still block it, so no ready result is fabricated.
    assert.equal(readiness.unattendedAllowed, false);
    assert.equal(readiness.supervisedReady, false);
    assert.equal(byId.get('identity').status, 'Blocked');
    assert.equal(byId.get('backup').status, 'Degraded');
  } finally { closeRuntime(ctx); }
});

test('V7 readiness runtime: a requested hardware unload without an armed unload runtime is Disabled with a truthful provenance note', async () => {
  // ollamaRuntime without unloadModel => v7Runtime.hardwareUnloadStatus().armed === false
  const ctx = bootRuntime({ v7HardwareUnload: true, ollamaRuntime: {} });
  try {
    const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const readiness = res.body.readiness;
    const check = checksById(readiness).get('SHALL_V7_HARDWARE_UNLOAD');
    assert.equal(check.status, 'Disabled');
    assert.equal(check.effectiveValue, false);
    assert.equal(check.effectiveSource, 'createApp');
    const prov = readiness.provenance.find((entry) => entry.id === 'SHALL_V7_HARDWARE_UNLOAD');
    assert.equal(prov.flagValue, true);
    assert.equal(prov.effectiveValue, false);
    assert.match(prov.detail, /NOT armed/);
    assert.match(prov.note, /no armed unload runtime/);
    assert.equal(readiness.inputs.effectiveConfig.values.SHALL_V7_HARDWARE_UNLOAD.value, false);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Env-default provenance (no createApp option passed)
// ---------------------------------------------------------------------------
test('V7 readiness runtime: an env-enabled flag reports env provenance (not hardcoded, not createApp)', async () => {
  const saved = process.env.SHALL_V7_HARDWARE_ENFORCEMENT;
  process.env.SHALL_V7_HARDWARE_ENFORCEMENT = '1';
  let ctx = null;
  try {
    ctx = bootRuntime(); // no v7HardwareEnforcement option -> env default is 1
    const res = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const readiness = res.body.readiness;
    const check = checksById(readiness).get('SHALL_V7_HARDWARE_ENFORCEMENT');
    assert.equal(check.status, 'Enabled');
    assert.equal(check.effectiveValue, true);
    assert.equal(check.effectiveSource, 'env');
    const prov = readiness.provenance.find((entry) => entry.id === 'SHALL_V7_HARDWARE_ENFORCEMENT');
    assert.equal(prov.source, 'env');
    assert.equal(prov.envVar, 'SHALL_V7_HARDWARE_ENFORCEMENT');
    assert.equal(prov.detail, 'environment SHALL_V7_HARDWARE_ENFORCEMENT="1"');
    // Other flags without env/options remain runtime-default OFF.
    assert.equal(checksById(readiness).get('SHALL_V7_BUDGET_ENFORCEMENT').status, 'Disabled');
  } finally {
    if (saved === undefined) delete process.env.SHALL_V7_HARDWARE_ENFORCEMENT;
    else process.env.SHALL_V7_HARDWARE_ENFORCEMENT = saved;
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 5. Leases/reservations from real runtime state
// ---------------------------------------------------------------------------
test('V7 readiness runtime: leases come from a real running prompt lease (active shows in activeLeases, expired lease Blocks)', async () => {
  const ctx = bootRuntime();
  try {
    const project = await request(ctx.runtime.app, 'POST', '/api/v1/projects', { name: 'W274 Readiness', workspaceId: ctx.runtime.bootstrap.workspaceId });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const prompt = await request(ctx.runtime.app, 'POST', '/api/v1/prompts', { projectId: project.body.project.id, promptText: 'readiness lease fixture', queueOnly: true });
    assert.equal(prompt.status, 201, JSON.stringify(prompt.body));
    const promptId = prompt.body.id;
    ctx.runtime.db.prepare("UPDATE prompt_runs SET status = 'running', lease_owner = ?, lease_expires_at = ?, started_at = ? WHERE id = ?")
      .run('w274-worker', iso(BASE + 3600000), iso(BASE), promptId);
    const active = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(active.status, 200, JSON.stringify(active.body));
    const activeCheck = checksById(active.body.readiness).get('leases');
    assert.equal(activeCheck.status, 'Enabled');
    assert.equal(activeCheck.evidence.activeCount, 1);
    const lease = active.body.readiness.activeLeases.find((entry) => entry.id === `prompt:${promptId}`);
    assert.ok(lease, 'the running prompt lease is displayed');
    assert.equal(lease.kind, 'prompt');
    assert.equal(lease.owner, 'w274-worker');
    assert.equal(lease.expiresAt, iso(BASE + 3600000));

    ctx.runtime.db.prepare('UPDATE prompt_runs SET lease_expires_at = ? WHERE id = ?').run(iso(BASE - 1000), promptId);
    const expired = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    const expiredCheck = checksById(expired.body.readiness).get('leases');
    assert.equal(expiredCheck.status, 'Blocked');
    assert.equal(expiredCheck.reasonCode, 'lease_expired');
    assert.equal(expired.body.readiness.supervisedReady, false);
    assert.ok(expired.body.readiness.activeLeases.some((entry) => entry.id === `prompt:${promptId}`), 'expired active leases stay visible');
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. Stop path = actual EmergencyControlService state
// ---------------------------------------------------------------------------
test('V7 readiness runtime: an active emergency stop freezes stopPath (Blocked); explicit resume restores Enabled', async () => {
  const ctx = bootRuntime();
  try {
    const stop = await request(ctx.runtime.app, 'POST', '/api/v1/emergency/stops', { control: 'pause_all_authorized_jobs', reason: 'w274 readiness test' });
    assert.equal(stop.status, 201, JSON.stringify(stop.body));
    const frozen = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    const frozenCheck = checksById(frozen.body.readiness).get('stopPath');
    assert.equal(frozenCheck.status, 'Blocked');
    assert.equal(frozenCheck.reasonCode, 'stop_freeze_engaged');
    assert.equal(frozenCheck.evidence.dispatchFrozen, true);
    assert.equal(frozenCheck.evidence.control, 'emergencyControl.listStops');
    assert.equal(frozen.body.readiness.supervisedReady, false);

    const resume = await request(ctx.runtime.app, 'POST', `/api/v1/emergency/stops/${stop.body.stopId}/resume`, { reason: 'w274 readiness resume' });
    assert.equal(resume.status, 200, JSON.stringify(resume.body));
    const restored = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    const restoredCheck = checksById(restored.body.readiness).get('stopPath');
    assert.equal(restoredCheck.status, 'Enabled');
    assert.equal(restoredCheck.evidence.dispatchFrozen, false);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 7. Owner-only via loopback IdP: 401 signed-out, 403 non-owner, owner 200
// ---------------------------------------------------------------------------
const W274_CLIENT_ID = '1234567890-w274test.apps.googleusercontent.com';
const W274_CLIENT_SECRET = 'w274-test-only-client-secret';
const W274_REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const W274_ISSUER = 'https://accounts.google.com';
const W274_OWNER = Object.freeze({
  sub: 'google-sub-w274-owner', email: 'w274-owner@example.invalid', email_verified: true,
  name: 'W274 Owner', picture: 'https://example.invalid/w274-owner.png',
});
const W274_SECOND = Object.freeze({
  sub: 'google-sub-w274-second', email: 'w274-second@example.invalid', email_verified: true,
  name: 'W274 Second', picture: 'https://example.invalid/w274-second.png',
});
const W274_AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
});
async function w274WithAuthEnv(overrides, run) {
  const merged = { ...W274_AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
function w274SetCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
function w274RequestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  return app.request(`http://localhost${path}`, init);
}
async function w274SignIn(app, { params = {} } = {}) {
  const startRes = await w274RequestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = w274SetCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, { headers: { cookie: `shall_auth_binding=${binding.value}` } });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = w274SetCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}
async function w274LinkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w274-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: W274_ISSUER, subject, idempotencyKey: key ?? `w274-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w274-test-verified-identity' } });
}
function w274CreateSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w274_second';
  const userId = 'u_w274_second_owner';
  const workspaceId = 'w_w274_second';
  const projectId = 'p_w274_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W274 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w274-second@example.invalid', 'W274 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W274 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W274 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('V7 readiness endpoint is owner-only via loopback IdP (401 signed-out, 403 non-owner, owner 200 with identity Enabled)', async () => {
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: W274_CLIENT_ID, redirectUri: W274_REDIRECT_URI, clientSecret: W274_CLIENT_SECRET,
      users: [W274_OWNER, W274_SECOND], issuer: W274_ISSUER,
    });
  } finally {
    if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
  }
  try {
    await w274WithAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: W274_CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: W274_REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = bootRuntime({
        authTestIdp: provider,
        v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
        v7HostResourceFacts: () => ({ ...HW_FACTS }),
      });
      try {
        // Real-time clock for this test: the gate mints sessions with the real
        // clock (30m idle TTL), so a fixed future clock would honestly expire it.
        ctx.clock.now = Date.now();
        await w274LinkIdentity(ctx.runtime, { subject: W274_OWNER.sub });
        const second = w274CreateSecondAccount(ctx.runtime);
        await w274LinkIdentity(ctx.runtime, { subject: W274_SECOND.sub, ownerUserId: second.userId });
        const owner = await w274SignIn(ctx.runtime.app);
        const other = await w274SignIn(ctx.runtime.app, { params: { test_user: '1' } });

        // Signed-out → 401 for both GET and POST.
        let res = await ctx.runtime.app.request('http://localhost/api/v1/v7/readiness');
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
        res = await ctx.runtime.app.request('http://localhost/api/v1/v7/readiness/recheck', { method: 'POST' });
        assert.equal(res.status, 401);

        // Owner → 200; the gate-verified owner session makes identity Enabled.
        res = await w274RequestWithCookie(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', { cookie: owner.cookie });
        assert.equal(res.status, 200, await res.clone().text());
        const body = await res.json();
        const byId = checksById(body.readiness);
        const identity = byId.get('identity');
        assert.equal(identity.status, 'Enabled');
        assert.equal(identity.evidence.configured, true);
        assert.equal(identity.evidence.authenticated, true);
        assert.equal(identity.evidence.ownerBound, true);
        assert.equal(identity.evidence.sessionValid, true);
        assert.ok(isRec(identity.evidence) && typeof identity.evidence.expiresAt === 'string');
        assert.equal(byId.get('SHALL_V7_HARDWARE_ENFORCEMENT').status, 'Enabled');
        // SW-401 F2: the budget gate is on but no limit is configured, so the
        // check is a Disabled blocker (never Enabled without a real limit).
        assert.equal(byId.get('SHALL_V7_BUDGET_ENFORCEMENT').status, 'Disabled');
        assert.equal(byId.get('SHALL_V7_BUDGET_ENFORCEMENT').reasonCode, 'budget_limit_missing');
        assert.equal(byId.get('SHALL_V7_WATCHDOG_ADMISSION_BLOCK').status, 'Enabled');
        // Even an authenticated owner is not shown unattended-ready without
        // fresh backup/restore evidence (unattendedAllowed false, remedy shown).
        assert.equal(body.readiness.unattendedAllowed, false);
        assert.equal(byId.get('backup').status, 'Degraded');
        assert.ok(byId.get('backup').remedy && byId.get('backup').remedy.action);
        assert.equal(JSON.stringify(body).includes('shall_web_session'), false, 'session cookie is never echoed');
        res = await w274RequestWithCookie(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', { cookie: owner.cookie });
        assert.equal(res.status, 200);

        // Valid non-owner session → 403 authz/route-not-wired on GET and POST.
        res = await w274RequestWithCookie(ctx.runtime.app, 'GET', '/api/v1/v7/readiness', { cookie: other.cookie });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'authz/route-not-wired');
        res = await w274RequestWithCookie(ctx.runtime.app, 'POST', '/api/v1/v7/readiness/recheck', {
          cookie: other.cookie, body: { ownerId: ctx.runtime.bootstrap.owner.id, isOwner: true },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'authz/route-not-wired');
      } finally { closeRuntime(ctx); }
    });
  } finally {
    try { await provider?.close(); } catch { /* best effort */ }
  }
});

// ===========================================================================
// UI (Node VM over the REAL v3-client.js) — on-demand Execution Readiness
// ===========================================================================
const countOf = (text, needle) => text.split(needle).length - 1;

function makeReadinessUiSnapshot() {
  const at = iso(BASE);
  const snapshot = evaluateExecutionReadiness({
    now: at,
    effectiveConfig: {
      observedAt: at, source: 'runtime',
      values: {
        SHALL_V7_HARDWARE_ENFORCEMENT: { value: false, source: 'runtime' },
        SHALL_V7_BUDGET_ENFORCEMENT: { value: false, source: 'runtime' },
        SHALL_V7_WATCHDOG_ADMISSION_BLOCK: { value: false, source: 'runtime' },
        SHALL_NIGHT_SHIFT_EXECUTOR: { value: true, source: 'createApp' },
        SHALL_V7_HARDWARE_UNLOAD: { value: false, source: 'runtime' },
        SHALL_V7_EGRESS_ENFORCEMENT: { value: true, source: 'createApp' },
      },
    },
    observations: {
      host: {
        observedAt: at, available: true, factsComplete: true, failSafeActive: false, thermal: 'nominal',
        memoryFreePercent: 15, memoryPressure: 'normal', diskFreeBytes: 200 * 1024 ** 3,
        diskTotalBytes: 500 * 1024 ** 3, maxConcurrency: 2, pressure: 'nominal', missingMetrics: [],
      },
      backup: { observedAt: at, lastBackupAt: null, lastVerifiedRestoreAt: null },
      identity: { observedAt: at, configured: false, authenticated: false, signedIn: false },
      permissions: { observedAt: at, mode: 'manual', activeGrants: [] },
      stopPath: { observedAt: at, available: true, dispatchFrozen: false, pendingAcknowledgements: 1, unresolved: true },
      // leases omitted → Unknown
    },
  });
  const view = JSON.parse(JSON.stringify(snapshot));
  view.viewSchema = 'shall.v7ExecutionReadiness.view.v1';
  view.provenance = READINESS_FLAG_IDS.map((id) => ({
    id, effectiveValue: Boolean(view.statusByFlag[id] === 'Enabled'),
    source: id === 'SHALL_NIGHT_SHIFT_EXECUTOR' || id === 'SHALL_V7_EGRESS_ENFORCEMENT' ? 'createApp' : 'runtime',
    detail: id === 'SHALL_V7_HARDWARE_ENFORCEMENT' ? 'v7HardwareEnforcement default false (env SHALL_V7_HARDWARE_ENFORCEMENT not set)' : 'fixture provenance',
    flagValue: id === 'SHALL_NIGHT_SHIFT_EXECUTOR' || id === 'SHALL_V7_EGRESS_ENFORCEMENT',
    note: null, observedAt: at, capturedAt: at,
  }));
  view.sources = [{ id: 'host', basis: 'v7Runtime.evaluateHardware() hardware report', observedAt: at }];
  view.collectionErrors = [];
  view.needsRecheck = true;
  view.recheck = null;
  return view;
}

function makeV7UiServer() {
  const server = { requests: [], readiness: makeReadinessUiSnapshot(), override: null };
  server.recheckReadiness = () => {
    const next = JSON.parse(JSON.stringify(server.readiness));
    next.recheck = {
      previousEvaluatedAt: iso(BASE - 60_000), previousEvaluatedAtMs: BASE - 60_000, checkedAt: iso(BASE), checkedAtMs: BASE,
      changed: [{ id: 'identity', from: 'Blocked', to: 'Enabled', fromReasonCode: 'identity_not_configured', toReasonCode: null }],
      unchanged: 11, invalidated: [],
      previousUnattendedAllowed: false, becameUnattendedAllowed: false, lostUnattendedAllowed: false,
      previousSupervisedReady: false, becameSupervisedReady: true, lostSupervisedReady: false,
    };
    return next;
  };
  server.respond = async ({ pathname, method, jsonResponse }) => {
    server.requests.push(`${method} ${pathname}`);
    if (typeof server.override === 'function') {
      const overridden = server.override({ pathname, method, jsonResponse });
      if (overridden !== undefined) return overridden;
    }
    if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse({ ok: true, budget: {}, watchdog: {}, hardware: {} });
    if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ budget: { snapshot: {}, limits: [] } });
    if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ hardware: { profile: {}, host: {}, availability: {} } });
    if (method === 'GET' && pathname === '/api/v1/v7/watchdog') return jsonResponse({ watchdog: { runs: [], events: [] } });
    if (method === 'GET' && pathname === '/api/v1/v7/readiness') return jsonResponse({ readiness: server.readiness });
    if (method === 'POST' && pathname === '/api/v1/v7/readiness/recheck') return jsonResponse({ readiness: server.recheckReadiness() });
    return jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
  };
  return server;
}
function paintV7BodyForReadiness(h) {
  let body = h.document.getElementById('v3-settings-v7-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-body'; }
  assert.equal(h.api.paintSettingsV7ControlsPanel(), true);
  return body;
}

test('V7 readiness UI static: real readiness routes are referenced, the pinned four-route load doc stays, CSS is token-only responsive', () => {
  for (const needle of [
    '/api/v1/v7/readiness', '/api/v1/v7/readiness/recheck',
    'data-v7-readiness-refresh', 'data-v7-readiness-recheck', 'data-v7-readiness-check=',
    'data-v7-readiness-status=', 'data-v7-readiness-remedy=', 'data-v7-readiness-evidence=',
    'Execution Readiness', 'Unattended execution', 'Supervised execution', 'Remedy:',
  ]) assert.ok(SOURCE.includes(needle), `v3-client ships ${needle}`);
  assert.ok(CSS.includes('.v7-readiness'), 'readiness CSS exists');
  assert.ok(CSS.includes('.v7-readiness-remedy'), 'remedy styling exists');
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'no fixed hex colours were added');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets were added');
  const media = CSS.slice(CSS.indexOf('.v7-readiness {'), CSS.indexOf('.v7-readiness {') + 1400);
  assert.ok(media.includes('@media (max-width: 620px)') && media.includes('minmax(0, 1fr)'), 'mobile grid collapses to one column at the narrow breakpoint');
});

test('V7 readiness UI: not auto-loaded with the pinned four routes; on-demand Check renders all 12 checks / statuses / evidence / remedies; recheck shows the pure diff', async () => {
  const server = makeV7UiServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false);
  // The pre-existing pinned contract is untouched: the four real routes are
  // still loaded (other additive V7 panels also have their own routes), and
  // readiness is NOT one of the automatically requested routes.
  for (const route of ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog']) {
    assert.ok(server.requests.includes(`GET ${route}`), `pinned route still loaded: ${route}`);
  }
  assert.equal(server.requests.some((line) => line.includes('/api/v1/v7/readiness')), false, 'four-route load never calls readiness');
  assert.equal(h.api.settingsV7Ui.readiness, null, 'readiness is not loaded by the four-route load');
  let body = paintV7BodyForReadiness(h);
  assert.ok(body.innerHTML.includes('data-v7-empty="readiness"'));
  assert.ok(body.innerHTML.includes('data-v7-readiness-refresh'));
  assert.equal(body.innerHTML.includes('data-v7-readiness-check='), false, 'no live checks before an on-demand read');

  // Owner click: Check readiness → GET, then render the pure snapshot.
  h.api.handleViewClick({ target: control({ v7ReadinessRefresh: '' }), preventDefault() {} });
  await waitFor(() => h.api.settingsV7Ui.readiness && !h.api.settingsV7Ui.readinessLoading, 'readiness loads');
  assert.ok(server.requests.includes('GET /api/v1/v7/readiness'));
  assert.ok(server.requests.includes('POST /api/v1/v7/readiness/recheck') === false, 'Check readiness uses GET only');
  body = paintV7BodyForReadiness(h);
  const html = body.innerHTML;
  assert.ok(html.includes('data-v7-readiness-view="1"'));
  assert.ok(html.includes('data-v7-readiness-mode="unattended" data-v7-readiness-allowed="false"'));
  assert.ok(/data-v7-readiness-mode="unattended"[\s\S]*?Not allowed/.test(html));
  assert.ok(/data-v7-readiness-mode="supervised" data-v7-readiness-supervised="false"[\s\S]*?Not ready/.test(html));
  assert.equal(countOf(html, 'data-v7-readiness-check="'), 12, 'all 12 checks are rendered');
  for (const status of ['Enabled', 'Disabled', 'Unknown', 'Degraded', 'Blocked']) {
    assert.ok(html.includes(`data-v7-readiness-status="${status}"`), `renders status ${status}`);
  }
  assert.ok(/data-v7-readiness-check="hostPressure" data-v7-readiness-status="Degraded"/.test(html));
  assert.ok(/data-v7-readiness-check="identity" data-v7-readiness-status="Blocked"/.test(html));
  assert.ok(/data-v7-readiness-check="leases" data-v7-readiness-status="Unknown"/.test(html));
  assert.ok(html.includes('data-v7-readiness-remedy="backup"'), 'backup remedy is rendered');
  assert.ok(html.includes('Remedy:'), 'remedy label is readable');
  assert.ok(html.includes('No completed backup is recorded.'), 'the evaluator evidence summary is shown');
  assert.ok(html.includes('data-v7-readiness-evidence="hostPressure"'));
  assert.ok(html.includes('Effective:'), 'flag effective value/source is readable');
  assert.ok(html.includes('source runtime'));
  assert.ok(html.includes('v7HardwareEnforcement default false'), 'provenance detail is shown, not raw JSON');
  assert.ok(html.includes('data-v7-readiness-active-leases="1"'));
  assert.ok(html.includes('data-v7-readiness-backups="1"'));
  assert.ok(html.includes('Last verified restore'));
  assert.ok(html.includes('Required for unattended') && html.includes('Optional'));
  assert.equal(html.includes('"schema":'), false, 'no raw developer JSON dump in the DOM');
  assert.ok(html.includes('data-v7-readiness-basis="1"'), 'evidence basis is in a readable disclosure');

  // Owner click: Re-run checks → POST .../readiness/recheck, pure diff is rendered.
  server.requests.length = 0;
  h.api.handleViewClick({ target: control({ v7ReadinessRecheck: '' }), preventDefault() {} });
  await waitFor(() => server.requests.includes('POST /api/v1/v7/readiness/recheck') && !h.api.settingsV7Ui.readinessLoading, 'recheck completes');
  body = paintV7BodyForReadiness(h);
  assert.ok(body.innerHTML.includes('data-v7-readiness-recheck="1"'));
  assert.ok(body.innerHTML.includes('identity</code> Blocked → Enabled'));
  assert.ok(body.innerHTML.includes('11 unchanged') && body.innerHTML.includes('1 changed'));

  // The existing main Refresh is still exactly the four pinned GETs.
  server.requests.length = 0;
  await h.api.refreshSettingsV7();
  assert.deepEqual(server.requests.slice().sort(), ['GET /api/v1/v7/budget', 'GET /api/v1/v7/hardware', 'GET /api/v1/v7/status', 'GET /api/v1/v7/watchdog']);
  assert.ok(h.api.settingsV7Ui.readiness, 'main refresh does not clear the already-loaded readiness view');
});

test('V7 readiness UI fails closed: 403/404/503/unexpected payload blanks readiness and shows an error; non-owner sends no request', async () => {
  const server = makeV7UiServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(await h.api.loadSettingsV7Readiness(), true);

  const setError = async (status, body) => {
    server.override = ({ pathname, jsonResponse }) => (pathname === '/api/v1/v7/readiness' ? jsonResponse(body, status) : undefined);
    assert.equal(await h.api.refreshSettingsV7Readiness(), false);
    assert.equal(h.api.settingsV7Ui.readiness, null, 'no stale readiness snapshot after an error');
    assert.ok(h.api.settingsV7Ui.readinessError, 'error is set');
    const bodyHtml = paintV7BodyForReadiness(h).innerHTML;
    assert.ok(bodyHtml.includes('data-v7-error="readiness"'), 'readiness error box is rendered');
    assert.equal(bodyHtml.includes('data-v7-readiness-check='), false, 'no checks are rendered from stale data');
  };
  await setError(403, { error: 'instance owner required', code: 'authz/route-not-wired' });
  assert.equal(h.api.settingsV7Ui.readinessError.kind, 'owner');
  await setError(404, { error: 'not found', code: 'v7/not-found' });
  assert.equal(h.api.settingsV7Ui.readinessError.kind, 'unsupported');
  await setError(503, { error: 'readiness is unavailable', code: 'v7/readiness-unavailable' });
  assert.equal(h.api.settingsV7Ui.readinessError.kind, 'unavailable');
  await setError(200, { readiness: {} });
  assert.equal(h.api.settingsV7Ui.readinessError.kind, 'invalid');

  // Recovery: a real payload loads again.
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Readiness(), true);
  assert.ok(h.api.settingsV7Ui.readiness && h.api.settingsV7Ui.readinessError === null);

  // Signed-in non-owner: no readiness request is made at all.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: false };
  server.requests.length = 0;
  assert.equal(await h.api.loadSettingsV7Readiness(), false);
  assert.equal(server.requests.includes('GET /api/v1/v7/readiness'), false, 'non-owner never sends the readiness request');
  assert.equal(h.api.settingsV7Ui.readiness, null);
});
