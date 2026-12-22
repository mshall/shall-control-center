// V7 Controls UI (C1 budget ledger · C2 hardware intelligence · B4 run watchdog)
//
// Node VM tests run the REAL v3-client.js / v3-style.css source with the real
// pure modules injected and a mocked fetch boundary. No network and no browser
// needed. The opt-in Chromium proof lives in v7-controls-live-e2e.test.js.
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
// ---------------------------------------------------------------------------
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function makeV7Server() {
  const dayFact = (limit, used, outstanding, ratio, warning) => ({
    limit, headroom: 0, effectiveLimit: limit, used, outstanding,
    committed: used + outstanding, remaining: limit - used - outstanding,
    ratio, warning, exhausted: used + outstanding >= limit, overrun: used + outstanding > limit,
  });
  const server = {
    requests: [], lastLimitBody: null, lastProfileBody: null, lastDeleteId: null,
    limitSeq: 1, override: null,
    status: {
      ok: true,
      budget: { revision: 7, currency: 'USD', timezone: 'UTC', limitCount: 1, outstandingCount: 1, outstandingMinor: 500, complete: true },
      watchdog: { runCount: 1, retryBudget: { limit: 4, used: 1, remaining: 3 }, eventCount: 1, lastError: null, lastPromptObservationProblem: null },
      hardware: { profile: 'balanced', hasState: true, evaluatedAt: iso(T0), lastError: null },
    },
    budget: {
      revision: 7, currency: 'USD', timezone: 'UTC', reservationTtlMs: 86400000, at: T0, atIso: iso(T0),
      snapshot: {
        schema: 'shall.budgetLedger.snapshot.v1', at: T0, atIso: iso(T0), revision: 7,
        currency: 'USD', timezone: 'UTC', complete: true,
        totals: {
          entryCount: 1, tokens: 1200, timeMs: 5000, amountMinor: 400, measuredMinor: 400,
          estimatedMinor: 0, includedMinor: 0, unknownCount: 0, unknownResolvedCount: 0, complete: true,
        },
        outstanding: { count: 1, amountMinor: 500, tokens: 100, timeMs: 1000 },
        scopes: [{
          scope: 'workspace', scopeId: 'w1', state: 'warning', unknownBlocked: false, unknownUsageIds: [],
          limits: [{
            id: 'limit-1', scope: 'workspace', scopeId: 'w1', currency: 'USD', resetTimezone: 'UTC',
            day: '2026-12-22', month: '2026-12', softWarnRatio: 0.8, maxChargeMinor: null, state: 'warning',
            daily: { amountMinor: dayFact(1000, 400, 500, 0.9, true) },
            monthly: { amountMinor: dayFact(5000, 400, 500, 0.18, false) },
          }],
        }],
      },
      limits: [{
        id: 'limit-1', scope: 'workspace', scopeId: 'w1', currency: 'USD', resetTimezone: 'UTC',
        softWarnRatio: 0.8, label: 'Workspace daily cap', dailyMinor: 1000, monthlyMinor: 5000,
      }],
      outstanding: [{
        id: 'res-1', status: 'reserved', scope: { workspaceId: 'w1' }, category: 'prompt', currency: 'USD',
        pricing: 'fixed', reserved: { amountMinor: 500, tokens: 100, timeMs: 1000 },
        createdAt: iso(T0 - 600000), expiresAt: iso(T0 + 86400000), ageMs: 600000, expired: false,
      }],
      profiles: [], billingPermissions: [], recentScopeSnapshots: [],
    },
    hardware: {
      evaluatedAt: iso(T0),
      profile: {
        requested: 'balanced', effective: 'balanced', label: 'Balanced',
        description: 'Default; protect foreground responsiveness and adapt to measured pressure.',
        autoAdjusted: false,
        preset: { maxConcurrency: 2, cpuShare: 0.5, maxLoadedModels: 2, modelIdleMs: 1800000, defaultJobMemoryBytes: 2147483648, lightOnlyOnBattery: false },
      },
      policy: { advisoryOnly: true, note: 'Advisory limits only. The evaluator never kills processes or changes power settings.' },
      pressureLevel: 'nominal',
      failSafe: { active: false, reasonCodes: [], message: 'Required host facts are available.' },
      availability: {
        cpu: 'available', load: 'available', memory: 'available', memoryPressure: 'available', swap: 'available',
        thermal: 'available', disk: 'available', power: 'available', battery: 'available', gpu: 'unavailable',
        modelResidency: 'available', activeBuilds: 'available',
      },
      unavailableMetrics: ['gpu'], unknownMetrics: [], missingRequiredMetrics: [], factsComplete: true,
      host: {
        identity: { cpuModel: 'Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
        cpu: { cores: 8, loadAverage1m: 1.2, loadPerCore: 0.15 },
        memory: { totalBytes: 32 * 1024 ** 3, freeBytes: 20 * 1024 ** 3, freePercent: 62.5, pressure: 'normal' },
        swap: { usedBytes: 0, totalBytes: 2 * 1024 ** 3, usedPercent: 0 },
        thermal: 'nominal',
        disk: { freeBytes: 200 * 1024 ** 3, totalBytes: 500 * 1024 ** 3, freePercent: 40 },
        power: { onAc: true, lowPowerMode: false },
        battery: { present: false, percent: null, charging: null },
        gpu: null,
        modelResidency: { loaded: 1, managed: 1, idleManaged: 1, loadedBytes: 1024 ** 3 },
        activeBuilds: { active: 0, queued: 1, activeJobIds: [], queuedJobIds: ['job-1'] },
      },
      limits: { maxConcurrency: 2, cpuShare: 0.5, maxLoadedModels: 2, profileMaxConcurrency: 2, profileCpuShare: 0.5, profileMaxLoadedModels: 2 },
      concurrency: { max: 2, active: 0, queued: 1, availableSlots: 2 },
      explanations: [{ code: 'memory-headroom-low', kind: 'throttle', severity: 'caution', message: 'Memory headroom is low; concurrency is held at 2.' }],
      context: { source: 'hostResourceFacts+scheduler+models', jobs: 1, loadedModelsProvided: true, lastError: null },
    },
    watchdog: {
      runCount: 1, eventCount: 1,
      retryBudget: { limit: 4, used: 1, remaining: 3 },
      policy: { maxRetriesPerRun: 2, globalRetryBudget: 4, noProgressTimeoutMs: 300000, maxReassignments: 1 },
      providerCircuits: { 'provider-a': { failures: 0, openedAt: null } },
      runs: [{
        runId: 'run-1', provider: 'provider-a', createdAt: iso(T0 - 5000), lastSeq: 2, lastAt: iso(T0),
        lastHeartbeatAt: iso(T0), lastProgressAt: iso(T0 - 4000), lastProgressTokens: 5,
        lastCondition: 'stalled', lastAction: 'retry', sideEffectState: 'none', retriesUsed: 1,
        reassignmentsUsed: 0, ownershipEpoch: 1, reassignAllowed: false, checkpoint: null,
      }],
      events: [{
        schema: 'shall.runWatchdog.event.v1', type: 'watchdog.retry_scheduled', at: T0, seq: 2,
        runId: 'run-1', provider: 'provider-a', data: { action: 'retry', reason: 'no_progress', budget: { used: 1, remaining: 3 } },
      }],
      lastError: null, lastPromptObservationProblem: null,
    },
  };
  server.respond = async ({ pathname, method, body, jsonResponse }) => {
    server.requests.push(`${method} ${pathname}`);
    if (typeof server.override === 'function') {
      const overridden = server.override({ pathname, method, body, jsonResponse });
      if (overridden !== undefined) return overridden;
    }
    if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse(server.status);
    if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ budget: server.budget });
    if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ hardware: server.hardware });
    if (method === 'GET' && pathname === '/api/v1/v7/watchdog') return jsonResponse({ watchdog: server.watchdog });
    if (method === 'POST' && pathname === '/api/v1/v7/budget/limits') {
      const parsed = JSON.parse(body || '{}');
      server.lastLimitBody = parsed;
      server.limitSeq += 1;
      const limit = { id: `limit-${server.limitSeq}`, ...parsed };
      server.budget.limits.push(limit);
      server.status.budget.limitCount = server.budget.limits.length;
      return jsonResponse({ limit }, 201);
    }
    if (method === 'DELETE' && pathname.startsWith('/api/v1/v7/budget/limits/')) {
      const id = decodeURIComponent(pathname.split('/').pop());
      server.lastDeleteId = id;
      const index = server.budget.limits.findIndex((limit) => limit.id === id);
      if (index < 0) return jsonResponse({ error: 'budget limit not found', code: 'v7/not-found' }, 404);
      server.budget.limits.splice(index, 1);
      const scope = server.budget.snapshot.scopes.find((entry) => entry.scope === 'workspace' && entry.scopeId === 'w1');
      if (scope) scope.limits = scope.limits.filter((entry) => entry.id !== id);
      server.status.budget.limitCount = server.budget.limits.length;
      return jsonResponse({ removed: true, id });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/hardware/profile') {
      const parsed = JSON.parse(body || '{}');
      server.lastProfileBody = parsed;
      if (!['eco', 'balanced', 'performance'].includes(parsed.profile)) return jsonResponse({ error: 'invalid profile', code: 'v7/invalid-profile' }, 400);
      server.hardware.profile.requested = parsed.profile;
      server.hardware.profile.effective = parsed.profile;
      server.status.hardware.profile = parsed.profile;
      return jsonResponse({ hardware: server.hardware });
    }
    return jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
  };
  return server;
}

function countOf(text, needle) { return text.split(needle).length - 1; }
function v7FormField(api, field, value) {
  return api.handleSettingsV7FieldInput({ dataset: { v7Field: field }, value: String(value) });
}
async function openV7(h, server) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false, 'owner fixture is not blocked');
  assert.ok(server.requests.includes('GET /api/v1/v7/status'));
}
function paintV7Body(h) {
  let body = h.document.getElementById('v3-settings-v7-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-body'; }
  assert.equal(h.api.paintSettingsV7ControlsPanel(), true);
  return body;
}

// ---------------------------------------------------------------------------
// 1. Static contracts + additive w202 compatibility
// ---------------------------------------------------------------------------
test('V7 controls static: real w215 routes, additive Settings card/nav, token-only responsive CSS', () => {
  const h = createHarness({});
  const api = h.api;
  for (const needle of [
    'data-settings-card="v7-controls"', 'data-v7-settings-nav="v7-controls"',
    'id="v3-settings-v7-controls"', 'id="v3-settings-v7-body"', 'data-v7-owner-note="1"',
    'id="v3-v7-limit-form"', 'data-v7-hardware-profile="${id}"', 'data-v7-refresh',
    'data-v7-hardware-metric="${esc(metric.key)}"', 'data-v7-owner-only-blocked="1"',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);
  for (const route of ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog', '/api/v1/v7/hardware/profile', '/api/v1/v7/budget/limits']) {
    assert.ok(SOURCE.includes(route), `source calls the real route ${route}`);
  }
  assert.equal(SOURCE.includes('data-settings-section="v7-controls"'), false, 'v7 card stays outside the canonical 15-section namespace');
  assert.equal(SOURCE.includes('/api/v1/v7/enforcement'), false, 'no invented enforcement endpoint');
  assert.equal(SOURCE.includes('fetch(\'https://'), false, 'no external API host');
  assert.equal(api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical 15-section index untouched');
  assert.equal(api.SETTINGS_NAV_IDS.length, 20, 'w202 20-entry sidebar contract untouched');
  assert.equal(api.SETTINGS_PANEL_IDS.length, 3, 'w202 supplemental panel list untouched');
  assert.ok(!api.SETTINGS_NAV_IDS.includes('v7-controls'), 'V7 is additive, not injected into the pinned w202 array');
  assert.equal(api.SETTINGS_V7_CONTROLS_SEARCH.id, 'v7-controls');
  assert.ok(api.SETTINGS_V7_CONTROLS_SEARCH.titleEn.includes('V7 Controls'));
  assert.ok(api.SETTINGS_V7_CONTROLS_SEARCH.titleAr.includes('V7'));

  assert.ok(CSS.includes('.settings-v7-card'), 'V7 card CSS exists');
  assert.ok(CSS.includes('.v7-limit-form'), 'V7 budget form CSS exists');
  assert.ok(CSS.includes('.v7-kpi-grid'), 'V7 KPI grid CSS exists');
  assert.ok(CSS.includes('@media (max-width: 620px)'), 'V7 mobile breakpoint exists');
  assert.ok(CSS.includes('minmax(0, 1fr)'), 'mobile grids collapse to one column');
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'all Settings CSS stays free of fixed hex colours');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets in Settings CSS');
});

// ---------------------------------------------------------------------------
// 2. Search + grouped sidebar nav without touching the w202 counts/IDs
// ---------------------------------------------------------------------------
test('V7 controls nav/search: visible grouped entry, queryable by v7 terms, legacy counts and current state preserved', async () => {
  const server = makeV7Server();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await openV7(h, server);
  h.api.renderSettings();
  let html = h.getElement('#v3-view').innerHTML;

  assert.equal(countOf(html, 'data-settings-nav="'), 20, 'legacy 20 nav entries still exactly 20');
  assert.equal(countOf(html, 'data-v7-settings-nav="'), 1, 'one additive V7 nav entry');
  assert.ok(html.includes('data-v7-settings-nav-group="v7-controls"'), 'V7 entry is grouped in its own labelled group');
  assert.ok(html.includes('data-settings-card="v7-controls"'), 'V7 card exists');
  assert.ok(html.includes('id="v3-settings-v7-body"'), 'V7 live body exists');
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(html), 'default Account current entry still preserved');
  assert.ok(!/data-v7-settings-nav="v7-controls"[^>]*aria-current="true"/.test(html), 'V7 is not current by default');
  assert.equal(countOf(html, 'data-settings-section='), 15, 'canonical 15 cards still rendered once');

  const f = h.api.filterSettingsSections('v7 controls');
  assert.equal(f.v7ControlsMatch, true, 'V7 has its own searchable descriptor match');
  assert.equal(f.panelMatches.length, 0, 'V7 does not leak into the pinned three-panel list');
  assert.equal(h.api.SETTINGS_PANEL_IDS.length, 3, 'supplemental panel count still three');
  h.api.setSettingsSearchQuery('v7 controls');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="v7-controls"(?![^>]*\bhidden\b)/.test(html), 'V7 card visible for its search query');
  assert.ok(/data-v7-settings-nav="v7-controls"(?![^>]*\bhidden\b)/.test(html), 'V7 nav visible for its search query');
  assert.ok(/data-v7-settings-nav="v7-controls"[^>]*aria-current="true"/.test(html), 'first/only visible V7 match becomes current');
  assert.ok(h.api.settingsSearchStatusText(f).includes('matching settings panel'), 'search status is truthful for V7-only query');
  assert.ok(!html.includes('data-settings-nav-empty="1"'), 'V7-only match does not show a false empty state');

  h.api.setSettingsSearchQuery('plugins');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="v7-controls"[^>]* hidden/.test(html), 'unrelated query hides V7 card');
  assert.ok(/data-v7-settings-nav="v7-controls"[^>]* hidden/.test(html), 'unrelated query hides V7 nav');
  assert.equal(countOf(html, 'data-settings-nav="'), 20, 'w202 nav entries are hidden, never removed');
  assert.ok(h.api.settingsSearchStatusText(h.api.filterSettingsSections('plugins')).includes('matching'), 'existing plugin query still reports a truthful match');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections', 'pinned canonical query text unchanged');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”', 'unmatched query text unchanged');
  h.api.clearSettingsSearch({ focus: false });

  // Selecting the additive nav entry scrolls/focuses the card and survives a re-render.
  h.api.handleViewClick({ target: control({ v7SettingsNav: 'v7-controls' }), preventDefault() {} });
  assert.equal(h.api.getSettingsActiveSectionId(), 'v7-controls', 'V7 is a selectable nav destination');
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-v7-settings-nav="v7-controls"[^>]*aria-current="true"/.test(html), 'V7 active state survives re-render');
  assert.ok(!/data-settings-nav="account"[^>]*aria-current/.test(html), 'legacy Account is no longer current when V7 is selected');
});

// ---------------------------------------------------------------------------
// 3. Real-shape load/render: loading, status, budget, hardware, watchdog,
//    unknown metrics, enforcement honesty
// ---------------------------------------------------------------------------
test('V7 controls render: loading state then real status/budget/hardware/watchdog values, honest unavailable metrics and enforcement', async () => {
  const server = makeV7Server();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  assert.equal(h.api.settingsV7Ui.loaded, false, 'fresh settings state starts unloaded');
  assert.equal(h.api.settingsV7Ui.loading, true, 'loading flag set synchronously');
  const loadingBody = h.api.settingsV7ControlsBodyHtml();
  assert.ok(loadingBody.includes('data-v7-loading="status"'), 'honest status loading placeholder');
  assert.ok(loadingBody.includes('data-v7-loading="budget"'), 'honest budget loading placeholder');
  assert.ok(loadingBody.includes('data-v7-loading="hardware"'), 'honest hardware loading placeholder');
  assert.ok(loadingBody.includes('data-v7-loading="watchdog"'), 'honest watchdog loading placeholder');
  assert.ok(!loadingBody.includes('data-v7-limit-form'), 'no editable form while data is not loaded');
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'initial V7 load completes');
  assert.equal(h.api.settingsV7Ui.loading, false);
  assert.equal(h.api.settingsV7Ui.loaded, true);
  assert.equal(Object.keys(h.api.settingsV7Ui.sectionErrors).length, 0, 'all four real routes loaded without section errors');
  assert.ok(h.api.settingsV7Ui.loadedAt > 0);

  const card = h.api.settingsV7ControlsHtml(h.api.filterSettingsSections(''));
  assert.ok(card.includes('data-v7-owner-note="1"'), 'owner-only note always rendered');
  assert.ok(card.includes('Only the instance owner can read or change these controls'));
  assert.ok(card.includes('id="v3-settings-v7-body"'));
  const body = paintV7Body(h);
  const html = body.innerHTML;

  // status overview (GET /status values)
  assert.ok(html.includes('Budget limits'));
  assert.ok(html.includes('rev 7 · USD · UTC'), 'status counts and ledger currency/timezone shown');
  assert.ok(html.includes('Outstanding reservations'));
  assert.ok(html.includes('retry budget 3 of 4 remaining'));
  assert.ok(html.includes('evaluated '), 'hardware evaluatedAt from status shown');

  // budget ledger: limits, warning/exhausted facts, outstanding reservations
  assert.ok(html.includes('data-v7-limit="limit-1"'), 'real limit row rendered');
  assert.ok(html.includes('Workspace daily cap'));
  assert.ok(html.includes('data-v7-limit-state="warning"'), 'soft-limit warning state shown');
  assert.ok(html.includes('used 400 USD minor units + outstanding 500 USD minor units of effective cap 1,000 USD minor units'));
  assert.ok(html.includes('currency USD') && html.includes('timezone UTC'));
  assert.ok(html.includes('data-v7-reservation="res-1"'), 'outstanding reservation row rendered');
  assert.ok(html.includes('expires '));
  assert.ok(html.includes('id="v3-v7-limit-form"'), 'hard-limit form rendered only after budget data loaded');
  assert.ok(html.includes('data-v7-limit-remove="limit-1"'));
  assert.ok(html.includes('1,000') && html.includes('warning'), 'limits and warnings visible');
  assert.ok(html.includes('data-v7-no-budget-warnings="1"') === false, 'warning exists so no empty warning claim');

  // hardware: profile selector, effective caps, real metrics, unavailable GPU
  assert.ok(html.includes('requested profile balanced'));
  assert.ok(html.includes('data-v7-hardware-profile="eco"'));
  assert.ok(html.includes('data-v7-hardware-profile="balanced"'));
  assert.ok(html.includes('data-v7-hardware-profile="performance"'));
  assert.ok(html.includes('data-v7-hardware-profile="balanced" aria-pressed="true"'));
  assert.ok(html.includes('Effective concurrency cap') && html.includes('Effective CPU share') && html.includes('Effective loaded-model budget'));
  assert.ok(html.includes('data-v7-hardware-metric="memory" data-v7-availability="available"'));
  assert.ok(html.includes('free 20.0 GiB of 32.0 GiB'), 'real memory metric rendered');
  assert.ok(html.includes('data-v7-hardware-metric="gpu" data-v7-availability="unavailable"'), 'GPU unavailable is honest');
  assert.ok(html.includes('Unavailable — this host or probe did not expose the metric. Nothing is assumed or fabricated.'));
  assert.ok(html.includes('data-v7-hardware-metric="modelResidency" data-v7-availability="available"'));
  assert.ok(html.includes('data-v7-explanation="memory-headroom-low"'), 'throttle explanation rendered');
  assert.ok(html.includes('Memory headroom is low; concurrency is held at 2.'));
  assert.ok(html.includes('data-v7-failsafe="1"') === false, 'no fail-safe alert in healthy fixture');

  // watchdog: active/tracked runs, recent events, retry budget, policy
  assert.ok(html.includes('data-v7-run="run-1"'));
  assert.ok(html.includes('data-v7-run-condition="stalled"'));
  assert.ok(html.includes('data-v7-event="watchdog.retry_scheduled"'));
  assert.ok(html.includes('retry budget 1 used / 4 limit / 3 remaining'));
  assert.ok(html.includes('data-v7-watchdog-policy'));
  assert.ok(html.includes('side effects none'));

  // enforcement: only explicit runtime fields; absent fields stay not reported
  assert.ok(html.includes('data-v7-enforcement="budget"') && html.includes('data-v7-enforcement="watchdog"'));
  assert.ok(/data-v7-enforcement="hardware"[\s\S]*?Advisory only \(runtime field\)/.test(html), 'hardware advisoryOnly is surfaced from its report');
  assert.ok(/data-v7-enforcement="budget"[\s\S]*?Not reported by the runtime API/.test(html), 'budget has no invented enforcement field');
  assert.ok(/data-v7-enforcement="watchdog"[\s\S]*?Not reported by the runtime API/.test(html), 'watchdog has no invented enforcement field');
  assert.ok(html.includes('data-v7-enforcement-note="1"'));

  // Unknown/missing metrics + fail-safe are grounded in the report fields.
  server.hardware.availability.gpu = 'unknown';
  server.hardware.unavailableMetrics = [];
  server.hardware.unknownMetrics = ['gpu'];
  server.hardware.missingRequiredMetrics = ['gpu'];
  server.hardware.factsComplete = false;
  server.hardware.failSafe = { active: true, reasonCodes: ['facts-incomplete'], message: 'Required host facts are unavailable or unknown; no new job is admitted and no model is released.' };
  assert.equal(await h.api.refreshSettingsV7(), true, 'an unsafe but valid report still loads and its fail-safe is shown');
  const body2 = paintV7Body(h);
  assert.ok(body2.innerHTML.includes('data-v7-hardware-metric="gpu" data-v7-availability="unknown"'));
  assert.ok(body2.innerHTML.includes('Unknown — the probe supplied an invalid or incomplete value.'));
  assert.ok(body2.innerHTML.includes('data-v7-failsafe="1"'));
  assert.ok(body2.innerHTML.includes('Missing required: gpu.'));
});

// ---------------------------------------------------------------------------
// 4. Budget limit create/remove: exact body, refresh real state, no optimistic
//    state on failed/missing responses, confirm/cancel
// ---------------------------------------------------------------------------
test('V7 controls budget mutations: exact POST body, real refresh, remove confirm, failures stay fail-closed', async () => {
  const server = makeV7Server();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await openV7(h, server);
  const body = paintV7Body(h);
  const api = h.api;

  // Client validation sends nothing.
  v7FormField(api, 'scope', 'workspace'); v7FormField(api, 'scopeId', 'w1');
  v7FormField(api, 'metric', 'amount'); v7FormField(api, 'window', 'daily');
  v7FormField(api, 'currency', 'USD'); v7FormField(api, 'value', '1.5'); v7FormField(api, 'label', 'Invalid');
  server.requests.length = 0;
  assert.equal(await api.saveSettingsV7Limit(), false);
  assert.ok(api.settingsV7Ui.actionError.includes('whole non-negative'));
  assert.equal(server.requests.length, 0, 'invalid client form sends no request');

  // Exact shape of the simple hard-limit form body (no identity/spoof fields).
  v7FormField(api, 'value', '2500'); v7FormField(api, 'label', 'Daily UI cap');
  const before = server.budget.limits.length;
  assert.equal(await api.saveSettingsV7Limit(), true);
  assert.deepEqual(server.lastLimitBody, {
    scope: 'workspace', scopeId: 'w1', dailyMinor: 2500, currency: 'USD', label: 'Daily UI cap',
  });
  assert.equal(server.budget.limits.length, before + 1);
  assert.equal(server.requests[0], 'POST /api/v1/v7/budget/limits');
  assert.equal(server.requests.slice(1).filter((line) => line.startsWith('GET ')).length, 4, 'success re-reads all four real GET routes');
  const newId = `limit-${server.limitSeq}`;
  assert.equal(api.settingsV7Ui.budget.limits.some((limit) => limit.id === newId), true, 'real server state re-read, not optimistic');
  assert.ok(body.innerHTML.includes('Daily UI cap'), 'created limit rendered from refreshed state');
  assert.equal(api.settingsV7Ui.form.value, '', 'value field cleared only after successful save');

  // A failed POST must not mutate server or UI and must re-read real state.
  server.override = ({ pathname, method, jsonResponse }) => (
    method === 'POST' && pathname === '/api/v1/v7/budget/limits'
      ? jsonResponse({ error: 'budget/invalid-limit: rejected by fixture', code: 'budget/invalid-limit' }, 400)
      : undefined
  );
  v7FormField(api, 'value', '999'); v7FormField(api, 'label', 'Rejected limit');
  const countBeforeFailure = server.budget.limits.length;
  server.requests.length = 0;
  assert.equal(await api.saveSettingsV7Limit(), false);
  assert.ok(api.settingsV7Ui.actionError.includes('400') && api.settingsV7Ui.actionError.includes('budget/invalid-limit'));
  assert.equal(server.budget.limits.length, countBeforeFailure, 'failed create mutates nothing');
  assert.equal(server.requests[0], 'POST /api/v1/v7/budget/limits');
  assert.ok(server.requests.includes('GET /api/v1/v7/budget'), 'failed create still re-reads live state');
  assert.ok(!paintV7Body(h).innerHTML.includes('>Rejected limit</strong>'), 'no optimistic rejected limit row');
  server.override = null;

  // Remove requires explicit confirm and then refreshes from the real budget.
  h.context.confirm = () => false;
  server.requests.length = 0;
  assert.equal(await api.removeSettingsV7Limit(newId), false);
  assert.equal(server.requests.length, 0, 'cancelled remove sends nothing');
  h.context.confirm = () => true;
  assert.equal(await api.removeSettingsV7Limit(newId), true);
  assert.equal(server.lastDeleteId, newId);
  assert.equal(server.requests[0], `DELETE /api/v1/v7/budget/limits/${newId}`);
  assert.equal(server.requests.slice(1).filter((line) => line.startsWith('GET ')).length, 4, 'remove re-reads all four real GET routes');
  assert.equal(server.budget.limits.some((limit) => limit.id === newId), false);
  assert.equal(api.settingsV7Ui.budget.limits.some((limit) => limit.id === newId), false);
  assert.ok(!paintV7Body(h).innerHTML.includes('Daily UI cap'), 'removed limit disappears only after refresh');

  // POST success payload inconsistency is not treated as success.
  server.override = ({ pathname, method, jsonResponse }) => (
    method === 'POST' && pathname === '/api/v1/v7/budget/limits' ? jsonResponse({ ok: true }) : undefined
  );
  v7FormField(api, 'value', '300');
  assert.equal(await api.saveSettingsV7Limit(), false, 'unexpected 200 payload is rejected (fail closed)');
  assert.ok(api.settingsV7Ui.actionError.includes('unexpected'));
  server.override = null;

  // Metric/window mapping is exact for tokens/time/monthly.
  v7FormField(api, 'metric', 'tokens'); v7FormField(api, 'window', 'monthly'); v7FormField(api, 'value', '12345'); v7FormField(api, 'currency', 'USD'); v7FormField(api, 'label', '');
  const tokenPayload = api.v7LimitPayloadFromForm(api.settingsV7Ui.form);
  assert.equal(tokenPayload.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(tokenPayload.body)), { scope: 'workspace', scopeId: 'w1', monthlyTokens: 12345, currency: 'USD' });
  v7FormField(api, 'metric', 'time'); v7FormField(api, 'window', 'daily'); v7FormField(api, 'value', '9000');
  assert.deepEqual(JSON.parse(JSON.stringify(api.v7LimitPayloadFromForm(api.settingsV7Ui.form).body)), { scope: 'workspace', scopeId: 'w1', dailyTimeMs: 9000, currency: 'USD' });
});

// ---------------------------------------------------------------------------
// 5. Hardware profile selector: exact POST, refresh, no optimistic switch
// ---------------------------------------------------------------------------
test('V7 controls hardware profile: POST {profile}, real re-evaluation refresh, no optimistic switch on error', async () => {
  const server = makeV7Server();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await openV7(h, server);
  paintV7Body(h);
  const api = h.api;
  server.requests.length = 0;
  assert.equal(await api.setSettingsV7HardwareProfile('eco'), true);
  assert.deepEqual(server.lastProfileBody, { profile: 'eco' });
  assert.equal(server.requests[0], 'POST /api/v1/v7/hardware/profile');
  assert.equal(server.requests.slice(1).filter((line) => line.startsWith('GET ')).length, 4, 'profile change re-reads all four real GET routes');
  assert.equal(api.settingsV7Ui.hardware.profile.requested, 'eco');
  let html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('requested profile eco'));
  assert.ok(html.includes('data-v7-hardware-profile="eco" aria-pressed="true"'), 'eco is pressed only after refresh');
  assert.ok(html.includes('data-v7-hardware-profile="performance" aria-pressed="false"'));

  // Same profile: no request.
  server.requests.length = 0;
  assert.equal(await api.setSettingsV7HardwareProfile('eco'), false);
  assert.equal(server.requests.length, 0, 'reselecting the current profile sends nothing');

  // Failed POST leaves the prior server state and UI state untouched.
  server.override = ({ pathname, method, jsonResponse }) => (
    method === 'POST' && pathname === '/api/v1/v7/hardware/profile'
      ? jsonResponse({ error: 'profile must be a known profile', code: 'v7/invalid-profile' }, 400)
      : undefined
  );
  assert.equal(await api.setSettingsV7HardwareProfile('performance'), false);
  assert.ok(api.settingsV7Ui.actionError.includes('400') && api.settingsV7Ui.actionError.includes('v7/invalid-profile'));
  assert.equal(api.settingsV7Ui.hardware.profile.requested, 'eco', 'runtime state unchanged after failed switch');
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7-hardware-profile="eco" aria-pressed="true"'));
  assert.ok(html.includes('data-v7-hardware-profile="performance" aria-pressed="false"'));
  server.override = null;

  // Invalid selection never calls the API.
  server.requests.length = 0;
  assert.equal(await api.setSettingsV7HardwareProfile('turbo'), false);
  assert.equal(server.requests.length, 0);
});

// ---------------------------------------------------------------------------
// 6. Fail closed: 401/403/404/503/unexpected payload; non-owner skip; recovery
// ---------------------------------------------------------------------------
test('V7 controls fail closed: 401/403 owner-only, 404 unsupported, 503 unavailable, unexpected payload, no-request non-owner', async () => {
  // (a) 403 on the four routes blocks everything, shows owner note, no forms.
  const server = makeV7Server();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  server.override = ({ jsonResponse }) => jsonResponse({ error: 'forbidden', code: 'authz/route-not-wired' }, 403);
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, '403 load completes');
  assert.equal(h.api.settingsV7Ui.blocked, true, '403 blocks owner-only controls');
  assert.equal(h.api.settingsV7Ui.budget, null);
  assert.equal(h.api.settingsV7Ui.hardware, null);
  assert.equal(h.pendingTimers(15000).length, 0, 'blocked state does not poll');
  let bodyHtml = h.api.settingsV7ControlsBodyHtml();
  assert.ok(bodyHtml.includes('data-v7-blocked="1"') && bodyHtml.includes('Owner-only'));
  assert.ok(!bodyHtml.includes('data-v7-limit-form'), 'no budget form after 403');
  assert.ok(!bodyHtml.includes('data-v7-hardware-profile='), 'no profile buttons after 403');
  const card = h.api.settingsV7ControlsHtml(h.api.filterSettingsSections(''));
  assert.ok(card.includes('data-v7-owner-note="1"'), 'owner-only note stays visible');
  assert.ok(card.includes('data-settings-card="v7-controls"'));

  // Recovery: a fresh 200 response unblocks and repopulates controls.
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7(), true);
  assert.equal(h.api.settingsV7Ui.blocked, false);
  assert.ok(h.api.settingsV7Ui.budget && h.api.settingsV7Ui.hardware && h.api.settingsV7Ui.watchdog && h.api.settingsV7Ui.status);
  assert.ok(paintV7Body(h).innerHTML.includes('data-v7-limit-form'), 'controls return after owner recovery');

  // (b) Per-route 404 / 503 / malformed 200 fail closed only for that section;
  // other sections keep real data and polling can recover.
  server.override = ({ pathname, method, jsonResponse }) => {
    if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ error: 'not found', code: 'v7/not-found' }, 404);
    if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ error: 'state unreadable', code: 'v7/state-unreadable' }, 503);
    if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse({ ok: true }, 200); // unexpected shape
    return undefined;
  };
  assert.equal(await h.api.refreshSettingsV7(), false);
  assert.equal(h.api.settingsV7Ui.blocked, false, 'section-level failures do not trigger owner block');
  assert.equal(h.api.settingsV7Ui.sectionErrors.status.kind, 'invalid');
  assert.equal(h.api.settingsV7Ui.sectionErrors.budget.kind, 'unsupported');
  assert.equal(h.api.settingsV7Ui.sectionErrors.hardware.kind, 'unavailable');
  assert.equal(h.api.settingsV7Ui.budget, null, 'stale budget data cleared on 404');
  assert.equal(h.api.settingsV7Ui.hardware, null, 'stale hardware data cleared on 503');
  assert.ok(h.api.settingsV7Ui.watchdog, 'healthy section data remains');
  bodyHtml = paintV7Body(h).innerHTML;
  assert.ok(bodyHtml.includes('data-v7-error="budget" data-v7-error-kind="unsupported" data-v7-error-status="404"'));
  assert.ok(bodyHtml.includes('data-v7-error="hardware" data-v7-error-kind="unavailable" data-v7-error-status="503"'));
  assert.ok(bodyHtml.includes('data-v7-error="status" data-v7-error-kind="invalid"'));
  assert.ok(!bodyHtml.includes('data-v7-limit-form'), 'no budget controls while budget section failed');
  assert.ok(!bodyHtml.includes('data-v7-hardware-profile='), 'no profile buttons while hardware section failed');
  assert.ok(bodyHtml.includes('data-v7-run="run-1"'), 'healthy watchdog section still rendered');
  assert.ok(h.pendingTimers(15000).length >= 1, 'partial failure keeps polling so it can recover');

  // Full recovery after failures clears the section errors.
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7(), true);
  assert.equal(Object.keys(h.api.settingsV7Ui.sectionErrors).length, 0, 'section errors clear after recovery');
  bodyHtml = paintV7Body(h).innerHTML;
  assert.ok(bodyHtml.includes('data-v7-limit-form'));
  assert.ok(!bodyHtml.includes('data-v7-error="budget"'));

  // (c) 401 also maps to owner-only and blocks (e.g. cookie expired mid-view).
  server.override = ({ jsonResponse }) => jsonResponse({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
  assert.equal(await h.api.refreshSettingsV7(), false);
  assert.equal(h.api.settingsV7Ui.blocked, true);
  assert.ok(h.api.settingsV7Ui.blockedMessage.includes('sign in'), '401 says sign in as owner');
  assert.equal(h.api.settingsV7Ui.status, null);
  server.override = null;

  // (d) A positively identified non-owner sends no V7 request at all.
  const server2 = makeV7Server();
  const h2 = createHarness({ url: CODE_BOOT, onV7: server2.respond });
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h2.fetchCalls.filter((line) => String(line).includes('/api/v1/v7/')).length, 0, 'non-owner V7 reads are skipped');
  assert.equal(h2.api.settingsV7Ui.blocked, true);
  assert.ok(h2.api.settingsV7ControlsBodyHtml().includes('data-v7-blocked="1"'));
});

// ---------------------------------------------------------------------------
// 7. Polling / manual refresh re-read the four real routes and stop cleanly
// ---------------------------------------------------------------------------
test('V7 controls polling + refresh: 15s timer re-reads all four routes, updates from real state, stop clears it', async () => {
  const server = makeV7Server();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await openV7(h, server);
  const body = paintV7Body(h);
  assert.equal(h.pendingTimers(15000).length, 1, 'one 15s poll timer scheduled after a load');
  assert.ok(body.innerHTML.includes('watchdog.retry_scheduled'));

  // Change the fixture and let the scheduled poll bring the new real state in.
  server.watchdog.events.push({
    schema: 'shall.runWatchdog.event.v1', type: 'watchdog.escalated', at: T0 + 1100, seq: 3,
    runId: 'run-1', provider: 'provider-a', data: { action: 'escalate', reason: 'retry_budget_low' },
  });
  server.watchdog.eventCount = server.watchdog.events.length;
  server.budget.limits[0].label = 'Renamed by poll';
  server.requests.length = 0;
  const timer = h.pendingTimers(15000)[0];
  await h.runTimer(timer);
  await waitFor(() => !h.api.settingsV7Ui.loading, 'poll completes');
  assert.deepEqual(server.requests.slice().sort(), [
    'GET /api/v1/v7/budget', 'GET /api/v1/v7/hardware', 'GET /api/v1/v7/status', 'GET /api/v1/v7/watchdog',
  ], 'poll calls exactly the four real GET routes');
  assert.equal(h.pendingTimers(15000).length, 1, 'poll reschedules exactly one next timer');
  assert.ok(body.innerHTML.includes('watchdog.escalated'), 'poll result painted from real state');
  assert.ok(body.innerHTML.includes('Renamed by poll'));

  // Manual Refresh button handler uses the same four-route load.
  server.requests.length = 0;
  v7FormField(h.api, 'scope', 'project'); v7FormField(h.api, 'scopeId', 'p1');
  // simulate a click on the toolbar Refresh button via the delegated handler
  h.api.handleViewClick({ target: control({ v7Refresh: '' }), preventDefault() {} });
  await waitFor(() => server.requests.length === 4 && !h.api.settingsV7Ui.loading, 'manual refresh completes');
  assert.equal(h.api.settingsV7Ui.actionError, null);
  assert.equal(h.api.settingsV7Ui.form.scope, 'project', 'refresh keeps in-progress form draft');
  assert.equal(h.api.settingsV7Ui.form.scopeId, 'p1');
  assert.equal(h.pendingTimers(15000).length, 1, 'manual refresh leaves one next poll');

  // Leaving Settings stops the timer (loadCurrentView guard called with a non-settings view).
  assert.equal(h.api.stopSettingsV7Polling(), undefined);
  assert.equal(h.pendingTimers(15000).length, 0, 'stop clears the pending poll');
});
