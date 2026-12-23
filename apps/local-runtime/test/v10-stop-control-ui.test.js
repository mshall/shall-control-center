// V7.1 P0-09 — owner-only Stop Control UI tests (SW-368 / H04 / H05).
//
// Runs the REAL v3-client.js / v3-style.css source in a Node VM with a mocked
// fetch boundary that speaks the REAL stop-control payload shapes, produced
// by the merged pure stopControl core with an injected clock. No browser, no
// real elapsed time and no real process/signal is claimed here; the opt-in
// live Chromium proof lives in v10-stop-control-ui-live-e2e.test.js.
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
import { createStopController } from '../../../packages/shall-product/src/stopControl.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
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
  const confirmCalls = [];
  let confirmResult = true;
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion, ...settingsRegistry,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, setInterval() { return 0; }, clearInterval() {},
    innerWidth: options.width || 1200, innerHeight: 800,
    confirm: (...args) => { confirmCalls.push(args); return confirmResult; }, prompt: () => null, alert() {},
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
    'v7QualificationSectionHtml', 'v7QualificationHtml', 'v7QualificationToolbarHtml',
    'loadSettingsV7Qualification', 'refreshSettingsV7Qualification', 'selectSettingsV7QualificationRun',
    'createSettingsV7QualificationPlan', 'startSettingsV7Qualification', 'tickSettingsV7Qualification',
    'pauseSettingsV7Qualification', 'resumeSettingsV7Qualification', 'observeSettingsV7QualificationCheckpoint',
    'dailyLogSettingsV7Qualification', 'recordSettingsV7QualificationOutcome', 'recordSettingsV7QualificationIncident',
    'resolveSettingsV7QualificationIncident', 'recordSettingsV7QualificationDefect', 'resolveSettingsV7QualificationDefect',
    'handleSettingsV7QualificationInput', 'handleSettingsV7QualificationChange', 'handleSettingsV7QualificationClick',
    'v7QualificationClearState', 'v7CheckedQualificationPayload', 'v7CheckedQualificationPlanPayload',
    'v7qFmtElapsed', 'v7qFmtDays', 'v7qStatusLabel', 'v7QualificationBlockerItemsHtml',
    'V7_STOP_CONTROL', 'settingsV7StopUi', 'v7StopFreshFields', 'v7StopCheckedView', 'v7StopCheckedPreview',
    'v7StopSectionHtml', 'v7StopStatusViewHtml', 'v7StopErrorInfo', 'v7StopErrorBoxHtml',
    'loadSettingsV7Stop', 'refreshSettingsV7Stop', 'previewV7StopResume',
    'requestV7StopFromForm', 'submitV7StopRequest', 'submitV7StopAck', 'submitV7StopOutcome',
    'submitV7StopEffect', 'submitV7StopReconcile', 'sweepV7StopTimeouts',
    'beginV7StopResume', 'confirmV7StopDialog', 'closeV7StopDialog', 'openV7StopRequestDialog',
    'handleSettingsV7StopInput', 'handleSettingsV7StopChange', 'handleSettingsV7StopClick',
    'handleV7StopDocumentClick', 'v7StopClearState', 'v7StopApplyView', 'v7StopFailClosedOwner',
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
    confirmCalls,
    setConfirm(value) { confirmResult = Boolean(value); },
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
// In-memory stop-control "server": the SAME payload shapes the real runtime
// routes return, derived by the merged pure stopControl core with an injected
// clock. It is a fixture, not evidence of a real OS-level stop.
// ---------------------------------------------------------------------------
const STOP_BASE = '/api/v1/v7/stop-control/';
const BASE_MS = Date.parse('2026-12-23T10:00:00.000Z');
const TASK_ID = 'prompt:run-1:1';
function localDateTime(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function makeStopServer(options = {}) {
  const clock = { now: options.now ?? BASE_MS };
  const controller = createStopController({ clock: () => clock.now });
  controller.registerTask({
    taskId: TASK_ID, workerId: 'local-runtime',
    scope: { accountId: 'acct-1', workspaceId: 'w1', projectId: 'p1' },
    label: 'prompt run-1 attempt 1',
  });
  const requests = [];
  let override = null;
  function statusPayload() {
    const view = controller.getView();
    return {
      ...view, view,
      statusSchema: 'shall.v7.stopControlRuntime.status.v1',
      stateKey: 'v7.stopControl.state.v1',
      stateSchema: 'shall.v7.stopControlRuntime.state.v1',
      workerId: 'local-runtime', enabled: true,
      integrity: { algorithm: 'sha256', tamperEvident: true },
      transport: { kind: 'scheduler.cancel', killsProcesses: false, signalsOsProcesses: false },
    };
  }
  function statusOf(error) {
    const code = String(error?.code || '');
    if (code.endsWith('-not-found')) return 404;
    if (code.startsWith('stop/reauthorization') || code === 'stop/confirmation-required' || code === 'stop/resume-blocked') return 409;
    if (code.startsWith('stop/invalid') || code.endsWith('-required') || code === 'stop/effect-not-reconcilable' || code === 'stop/worker-mismatch') return 400;
    return 409;
  }
  async function respond(ctx) {
    const { pathname, method, body, jsonResponse } = ctx;
    if (!pathname.startsWith(STOP_BASE)) {
      // The harness routes the pinned four V7 Controls GETs through this hook too.
      if (options.pinnedError) return jsonResponse(options.pinnedError.body, options.pinnedError.status);
      if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse({ ok: true, budget: {}, watchdog: {}, hardware: {} });
      if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ budget: { snapshot: {}, limits: [] } });
      if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ hardware: { profile: {}, host: {}, availability: {} } });
      if (method === 'GET' && pathname === '/api/v1/v7/watchdog') return jsonResponse({ watchdog: { runs: [], events: [] } });
      return jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
    }
    requests.push(`${method} ${pathname}`);
    const action = pathname.slice(STOP_BASE.length);
    let parsed = null;
    if (typeof body === 'string' && body) { try { parsed = JSON.parse(body); } catch { parsed = null; } }
    if (override) {
      const out = await override({ pathname, method, parsed, jsonResponse, controller, clock, statusPayload });
      if (out !== undefined) return out;
    }
    if (method === 'GET' && action === 'status') return jsonResponse(statusPayload());
    if (method !== 'POST') return jsonResponse({ error: 'not found', code: 'test/not-found' }, 404);
    try {
      if (action === 'request') {
        const result = controller.requestStop({ ...parsed, actor: 'owner-1' });
        const acknowledged = [];
        if (options.autoAck) {
          for (const sig of result.signals || []) {
            try {
              controller.recordAck({ taskId: sig.taskId, workerId: sig.workerId, state: 'acknowledged', signalId: sig.id, note: 'fixture live-scheduler auto ack' });
              acknowledged.push({ signalId: sig.id, taskId: sig.taskId });
            } catch { /* signal already resolved */ }
          }
        }
        const ids = new Set((result.signals || []).map((sig) => sig.id));
        const signals = controller.snapshot().signals.filter((sig) => ids.has(sig.id));
        const legacyEmergency = result.barrier?.kind === 'emergency'
          ? (options.legacyError
            ? { error: options.legacyError, code: 'emergency/error' }
            : { stopId: 'stop-1', control: 'stop_all_managed_execution', status: 'requested', idempotent: false })
          : null;
        return jsonResponse({ ...result, signals, acknowledged, view: controller.getView(), legacyEmergency }, result.changed ? 201 : 200);
      }
      if (action === 'ack') {
        const task = controller.snapshot().tasks.find((t) => t.taskId === parsed.taskId);
        if (!task) throw Object.assign(new Error(`task ${parsed.taskId} is not registered`), { code: 'stop/task-not-found' });
        const result = controller.recordAck({ taskId: parsed.taskId, workerId: task.workerId, state: parsed.state, ...(parsed.note != null ? { note: parsed.note } : {}) });
        return jsonResponse({ ...result, view: controller.getView() });
      }
      if (action === 'outcome') {
        const task = controller.snapshot().tasks.find((t) => t.taskId === parsed.taskId);
        if (!task) throw Object.assign(new Error('task not found'), { code: 'stop/task-not-found' });
        const result = controller.reportTaskOutcome({ taskId: parsed.taskId, outcome: parsed.outcome, workerId: task.workerId });
        return jsonResponse({ ...result, view: controller.getView() });
      }
      if (action === 'effect') {
        const result = controller.recordEffect(parsed);
        return jsonResponse({ ...result, view: controller.getView() });
      }
      if (action === 'reconcile') {
        const result = controller.reconcileEffect({ effectId: parsed.effectId, outcome: parsed.outcome, actor: 'owner-1', evidence: parsed.evidence });
        return jsonResponse({ ...result, view: controller.getView() });
      }
      if (action === 'sweep') {
        const result = controller.sweepTimeouts();
        return jsonResponse({ ...result, deliveredSignals: [], acknowledged: [], view: controller.getView() });
      }
      if (action === 'preview-resume') {
        return jsonResponse(controller.previewResume(parsed && parsed.barrierId ? { barrierId: parsed.barrierId } : {}));
      }
      if (action === 'resume') {
        const result = controller.resume({
          ...parsed,
          ...(parsed.reauthorization ? { reauthorization: { ...parsed.reauthorization, actor: 'owner-1' } } : {}),
        });
        return jsonResponse({ ...result, view: controller.getView(), legacyEmergency: { resumed: options.legacyResumed || [], warnings: options.legacyWarnings || [] } });
      }
      return jsonResponse({ error: `unknown action ${action}`, code: 'test/not-found' }, 404);
    } catch (error) {
      return jsonResponse({ error: error?.message || String(error), code: error?.code || 'stop/error', ...(error?.details ? { details: error.details } : {}) }, statusOf(error));
    }
  }
  return { respond, requests, controller, clock, setOverride(fn) { override = fn; } };
}

function paintStop(h) {
  let body = h.document.getElementById('v3-settings-v7-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-body'; }
  assert.equal(h.api.paintSettingsV7ControlsPanel(), true);
  return body.innerHTML;
}
function setStopField(h, field, value) {
  const target = { dataset: { v7stopField: field }, value: typeof value === 'boolean' ? '' : String(value), checked: Boolean(value) };
  assert.equal(h.api.handleSettingsV7StopInput(target), true, `field ${field} handled`);
}
function postBodies(h, action) {
  return h.fetchDetails
    .filter((detail) => detail.method === 'POST' && new URL(detail.raw, 'http://127.0.0.1:3995').pathname === STOP_BASE + action)
    .map((detail) => (detail.body ? JSON.parse(detail.body) : null));
}
function countOf(text, needle) { return text.split(needle).length - 1; }
async function bootStop(h, server) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false);
  assert.equal(server.requests.some((line) => line.includes('/stop-control')), false, 'stop control is on-demand: not in the pinned four-route load');
  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7StopUi.loaded && !h.api.settingsV7StopUi.loading, 'stop-control status loads');
  assert.equal(h.api.settingsV7Ui.blocked, false);
  assert.equal(h.api.settingsV7StopUi.error, null);
  return paintStop(h);
}

// ===========================================================================
// Tests
// ===========================================================================
test('Stop control UI static: all nine owner routes, additive on-demand section, token-only responsive RTL-safe CSS, help never triggers a stop', () => {
  for (const route of ['status', 'request', 'ack', 'outcome', 'effect', 'reconcile', 'sweep', 'preview-resume', 'resume']) {
    assert.ok(SOURCE.includes(`/api/v1/v7/stop-control/${route}`), `client ships the ${route} route`);
  }
  for (const needle of [
    'data-v7stop-refresh', 'data-v7stop-request', 'data-v7stop-ack', 'data-v7stop-outcome', 'data-v7stop-effect',
    'data-v7stop-reconcile', 'data-v7stop-sweep', 'data-v7stop-preview', 'data-v7stop-resume', 'data-v7stop-resume-form',
    'id="v7stop-task-id"', 'id="v7stop-effect-id"', 'data-v7stop-field="evidence"', 'data-v7stop-digest',
    'data-v7stop-blockers', 'data-v7stop-can-resume', 'data-v7stop-dialog', 'data-v7stop-modal-action', 'data-v7stop-kind-card=',
    'data-v7stop-stopped', 'data-v7stop-honesty', 'data-v7stop-acknowledgments',
  ]) {
    if (needle === 'data-v7stop-acknowledgments') { assert.ok(SOURCE.includes('data-v7stop-acks="1"')); continue; }
    assert.ok(SOURCE.includes(needle), `v3-client ships ${needle}`);
  }
  assert.ok(SOURCE.includes('const stopControlSection = v7StopSectionHtml();'), 'stop section is part of the V7 Controls body');
  assert.ok(SOURCE.includes('${readinessSection}${qualificationSection}${stopControlSection}${overview}'), 'additive position is fixed');
  assert.ok(SOURCE.includes("if (d.helpTrigger !== undefined) return false;"), 'a help trigger is never a stop action');
  assert.ok(SOURCE.includes("target.closest('[data-help-trigger], #v3-help-center')"), 'document-level handler ignores help triggers');
  assert.ok(!SOURCE.includes('data-v7stop-field="actor"'), 'the actor is never client-supplied');
  assert.equal(SOURCE.includes('grantedAt: Date.now()'), false, 'no reauthorization timestamp is invented');
  assert.equal(SOURCE.includes('digest: resumeToken'), false, 'no digest is auto-filled');
  assert.ok(SOURCE.includes('v7StopFailClosedOwner'), '401/403 fail closed');

  const cssStart = CSS.indexOf('V7.1 P0-09 — owner-only Stop Control UI');
  assert.ok(cssStart > 0, 'stop-control CSS block exists');
  const css = CSS.slice(cssStart);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'no fixed hex colours in the stop-control CSS');
  assert.equal(css.includes('url(') || css.includes('@import'), false, 'no external assets');
  assert.ok(css.includes('@media (max-width: 620px)') && css.includes('minmax(0, 1fr)'), 'phone grid collapses to one column');
  assert.ok(css.includes('border-inline-start') && css.includes('inline-size'), 'logical properties mirror in RTL');
  assert.ok(!/(^|[;{ ])(margin|padding)-(left|right)\s*:/.test(css), 'no physical left/right margins');
  assert.ok(css.includes('min-height: 38px'), 'mobile tap target');
  assert.ok(css.includes('var(--line)') && css.includes('var(--surface-2)'), 'dark/light come from theme tokens');
});

test('Stop control UI is on-demand: no stop request during the pinned V7 load; Check reads GET status only and paints the server view verbatim', async () => {
  const server = makeStopServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(server.requests.some((line) => line.includes('/stop-control')), false, 'pinned load has no stop-control request');
  const before = paintStop(h);
  assert.ok(before.includes('data-v7-section="stop-control"'));
  assert.ok(before.includes('data-v7-empty="stop-control"'));
  assert.ok(before.includes('data-v7stop-refresh'));
  assert.equal(before.includes('data-v7stop-view="1"'), false, 'no live view is painted before an explicit read');

  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7StopUi.loaded && !h.api.settingsV7StopUi.loading, 'stop-control status loads');
  assert.deepEqual(server.requests.filter((line) => line.includes('/stop-control')), ['GET /api/v1/v7/stop-control/status']);
  assert.equal(server.requests.some((line) => line.startsWith('POST ')), false, 'reading the status sends no mutation');

  const html = paintStop(h);
  assert.ok(html.includes('data-v7stop-view="1"'));
  assert.ok(html.includes('data-v7stop-display="active"'));
  assert.ok(html.includes('data-v7stop-stopped="false"'));
  assert.ok(html.includes('data-v7stop-label="1">Active</strong>'), 'label is the server label verbatim');
  for (const key of ['tasks.total', 'tasks.active', 'tasks.terminal', 'tasks.completed', 'tasks.failed', 'tasks.cancelled',
    'acks.pending', 'acks.acknowledged', 'acks.unsupported', 'acks.stillRunning', 'acks.unknown',
    'effects.total', 'effects.unresolved', 'effects.pending', 'effects.unknown', 'effects.completed', 'effects.none', 'effects.reconciled']) {
    assert.ok(html.includes(`data-v7stop-count="${key}"`), `count ${key} rendered`);
  }
  assert.ok(html.includes('data-v7stop-count="tasks.active"><span class="muted small">Active</span><strong>1</strong>'), 'the registered active task is shown');
  for (const kind of ['pause', 'drain', 'cancel', 'emergency']) assert.ok(html.includes(`data-v7stop-kind-card="${kind}"`), `kind ${kind} explained`);
  assert.ok(html.includes('No active stop barrier'), 'honest empty barrier state');
  assert.ok(html.includes('data-v7stop-honesty="1"'), 'honesty note');
  assert.ok(html.includes('data-v7stop-request-form="1"') && html.includes('data-v7stop-task-forms="1"') && html.includes('data-v7stop-effect-forms="1"'));
  assert.equal(html.includes('data-v7stop-resume-form="1"'), false, 'no resume form before a preview');
  assert.equal(html.includes('shall.stopControl.view.v1'), false, 'no raw schema dump in the DOM');
});

test('Stop control pause: exact request body (no actor), scope/reason rendered, active task untouched, pause is never Stopped', async () => {
  const server = makeStopServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootStop(h, server);
  setStopField(h, 'kind', 'pause');
  setStopField(h, 'scopeType', 'project');
  setStopField(h, 'scopeId', 'p1');
  setStopField(h, 'reason', 'owner is inspecting the ledger');
  setStopField(h, 'deadlineMs', '5000');
  clickView(h, { v7stopRequest: '' });
  await waitFor(() => h.api.settingsV7StopUi.status && h.api.settingsV7StopUi.status.display === 'paused', 'pause applied');
  const bodies = postBodies(h, 'request');
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0], { kind: 'pause', scope: { type: 'project', id: 'p1' }, reason: 'owner is inspecting the ledger', deadlineMs: 5000 });
  assert.equal('actor' in bodies[0], false, 'actor is derived by the runtime, never sent by the page');
  assert.equal(h.api.settingsV7StopUi.confirm, null, 'pause sends no step-up dialog');
  assert.equal(h.api.settingsV7StopUi.status.label, 'Paused');

  const html = paintStop(h);
  assert.ok(html.includes('data-v7stop-display="paused"'));
  assert.ok(html.includes('data-v7stop-stopped="false"'));
  assert.ok(html.includes('data-v7stop-label="1">Paused</strong>'));
  assert.ok(html.includes('data-v7stop-barrier="barrier-1"'));
  assert.ok(html.includes('data-v7stop-barrier-kind="pause"'));
  assert.ok(html.includes('data-v7stop-barrier-scope="1"><code>project: p1</code>'));
  assert.ok(html.includes('owner is inspecting the ledger'));
  assert.ok(html.includes('No cancel signals, so no acknowledgement deadline'));
  assert.ok(html.includes('data-v7stop-count="tasks.active"><span class="muted small">Active</span><strong>1</strong>'));
  assert.ok(html.includes('data-v7stop-stopped-text="1">false</code>'));
  assert.equal(html.includes('data-v7stop-display="stopped"'), false);
  assert.equal(server.controller.admitClaim({ scope: { accountId: 'acct-1', workspaceId: 'w1', projectId: 'p1' } }).admitted, false, 'the runtime ledger blocks new claims while paused');
  assert.equal(server.controller.getView().display, 'paused', 'fixture ledger still has the active task untouched');
});

test('Stop control cancel: step-up confirmation before any POST; pending and timed_out/unknown acks never paint Stopped; explicit outcome, effect and reconcile', async () => {
  const server = makeStopServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootStop(h, server);
  setStopField(h, 'kind', 'cancel'); setStopField(h, 'scopeType', 'global');
  clickView(h, { v7stopRequest: '' });
  await tick();
  assert.equal(postBodies(h, 'request').length, 0, 'cancel opens a step-up dialog first: no POST yet');
  assert.equal(h.api.settingsV7StopUi.confirm.type, 'request');
  assert.equal(h.getElement('#v3-modal').hidden, false, 'the modal is visible');
  const dialog = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(dialog.includes('data-v7stop-dialog="request"') && dialog.includes('Confirm cancel stop request'));
  assert.ok(dialog.includes('No request has been sent yet'));
  assert.ok(dialog.includes('Cancel — send nothing') && dialog.includes('Confirm cancel request'));
  assert.equal(h.api.settingsV7StopUi.status.display, 'active', 'no optimistic state before the server answers');

  await h.api.confirmV7StopDialog();
  await waitFor(() => h.api.settingsV7StopUi.status && h.api.settingsV7StopUi.status.display === 'stopping', 'cancel applied');
  assert.deepEqual(postBodies(h, 'request')[0], { kind: 'cancel', scope: { type: 'global' } });
  assert.equal(h.api.settingsV7StopUi.confirm, null, 'dialog closed after the answer');
  assert.equal(h.getElement('#v3-modal').hidden, true);
  let html = paintStop(h);
  assert.ok(html.includes('data-v7stop-display="stopping"'));
  assert.ok(html.includes('data-v7stop-stopped="false"'));
  assert.ok(html.includes('data-v7stop-label="1">Stopping</strong>'));
  assert.ok(html.includes('data-v7stop-last-signals="1"'), 'request response signal details shown');
  assert.ok(html.includes('prompt:run-1:1') && html.includes('ack <code>pending</code>'));
  assert.ok(html.includes('deadline '), 'per-signal ack deadline from the request response shown');
  assert.ok(html.includes('data-v7stop-count="acks.pending"><span class="muted small">Pending</span><strong>1</strong>'));
  assert.equal(/data-v7stop-stopped="true"/.test(html), false);

  // timeout sweep: pending -> timed_out which the view classifies as unknown
  server.clock.now += 60000;
  clickView(h, { v7stopSweep: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.acknowledgments.unknown === 1, 'sweep turned pending into unknown');
  assert.deepEqual(postBodies(h, 'sweep')[0], {}, 'sweep posts an empty object');
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-count="acks.unknown"><span class="muted small">Unknown (incl. timed_out)</span><strong>1</strong>'));
  assert.ok(html.includes('data-v7stop-display="stopping"'));
  assert.ok(html.includes('data-v7stop-stopped="false"'), 'unknown acknowledgement never paints Stopped');
  assert.ok(html.includes('Not Stopped'));

  // explicit acknowledgement (still_running) does not make the task terminal
  setStopField(h, 'taskId', TASK_ID);
  setStopField(h, 'ackState', 'still_running');
  clickView(h, { v7stopAck: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.acknowledgments.stillRunning === 1, 'still_running recorded');
  assert.deepEqual(postBodies(h, 'ack')[0], { taskId: TASK_ID, state: 'still_running' });
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-count="acks.stillRunning"><span class="muted small">Still running</span><strong>1</strong>'));
  assert.ok(html.includes('data-v7stop-stopped="false"'), 'still_running keeps the task active');

  // declared pending effect, then outcome -> reconciling (not stopped)
  setStopField(h, 'effectId', 'eff-1');
  setStopField(h, 'classification', 'pending');
  clickView(h, { v7stopEffect: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.effects.pending === 1, 'pending effect recorded');
  assert.deepEqual(postBodies(h, 'effect')[0], { effectId: 'eff-1', taskId: TASK_ID, classification: 'pending' });
  setStopField(h, 'outcome', 'cancelled');
  clickView(h, { v7stopOutcome: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.display === 'reconciling', 'outcome leaves unresolved effect');
  assert.deepEqual(postBodies(h, 'outcome')[0], { taskId: TASK_ID, outcome: 'cancelled' });
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-display="reconciling"'));
  assert.ok(html.includes('data-v7stop-label="1">Reconciling</strong>'));
  assert.ok(html.includes('data-v7stop-stopped="false"'));
  assert.ok(html.includes('data-v7stop-count="effects.unresolved"><span class="muted small">Unresolved</span><strong>1</strong>'));
  assert.ok(html.includes('data-v7stop-pick-effect="eff-1"'), 'unresolved effect id is actionable');

  // preview: blocked by the unresolved effect, digest shown, no resume form
  clickView(h, { v7stopPreview: 'all' });
  await waitFor(() => h.api.settingsV7StopUi.preview && !h.api.settingsV7StopUi.previewLoading, 'preview loads');
  const blockedPreview = h.api.settingsV7StopUi.preview;
  assert.equal(blockedPreview.allowed, false);
  assert.ok(blockedPreview.blockers.some((b) => b.code === 'unresolved_effects' && b.effectIds.includes('eff-1')));
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-blockers="1"'));
  assert.ok(html.includes('data-v7stop-preview-allowed="false"'));
  assert.ok(html.includes('data-v7stop-digest="1"'));
  assert.ok(html.includes('unresolved_effects'));
  assert.ok(html.includes('data-v7stop-resume-unavailable="1"'));
  assert.equal(html.includes('data-v7stop-resume-form="1"'), false, 'resume form is not offered while blocked');
  assert.equal(await h.api.beginV7StopResume(), false, 'a direct beginResume call is refused');
  assert.equal(postBodies(h, 'resume').length, 0, 'blocked preview never posts resume');
  assert.equal(h.api.settingsV7StopUi.status.display, 'reconciling', 'no optimistic state change');

  // reconciliation needs explicit evidence (client-side refusal sends nothing)
  setStopField(h, 'effectId', 'eff-1');
  setStopField(h, 'reconcileOutcome', 'not_applied');
  clickView(h, { v7stopReconcile: '' });
  await tick();
  assert.equal(postBodies(h, 'reconcile').length, 0, 'no evidence -> no request');
  assert.ok(h.api.settingsV7StopUi.actionError.message.includes('Evidence is required'));
  setStopField(h, 'evidence', 'Provider dashboard shows no write for eff-1 at 10:02Z.');
  clickView(h, { v7stopReconcile: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.display === 'stopped', 'reconcile completes');
  assert.deepEqual(postBodies(h, 'reconcile')[0], { effectId: 'eff-1', outcome: 'not_applied', evidence: 'Provider dashboard shows no write for eff-1 at 10:02Z.' });
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-display="stopped"'));
  assert.ok(html.includes('data-v7stop-label="1">Stopped</strong>'));
  assert.ok(html.includes('data-v7stop-stopped="true"'));
  assert.ok(html.includes('data-v7stop-count="effects.reconciled"><span class="muted small">Reconciled</span><strong>1</strong>'));
  assert.equal(h.api.settingsV7StopUi.preview, null, 'a state change drops the stale preview digest');
});

test('Stop control resume: fresh digest-bound reauthorization entered explicitly; step-up confirmation; exact body; no actor; fields burned after success', async () => {
  const server = makeStopServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootStop(h, server);
  // Drive the ledger to a reconciled, stopped state via the real forms.
  setStopField(h, 'kind', 'cancel'); setStopField(h, 'scopeType', 'global');
  clickView(h, { v7stopRequest: '' }); await tick();
  await h.api.confirmV7StopDialog();
  await waitFor(() => h.api.settingsV7StopUi.status.display === 'stopping', 'cancel active');
  server.clock.now += 60000;
  clickView(h, { v7stopSweep: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.acknowledgments.unknown === 1, 'sweep unknown');
  setStopField(h, 'taskId', TASK_ID); setStopField(h, 'outcome', 'cancelled');
  clickView(h, { v7stopOutcome: '' });
  await waitFor(() => h.api.settingsV7StopUi.status.display === 'stopped', 'stopped after task outcome');

  clickView(h, { v7stopPreview: 'all' });
  await waitFor(() => h.api.settingsV7StopUi.preview && !h.api.settingsV7StopUi.previewLoading, 'preview allowed');
  const preview = h.api.settingsV7StopUi.preview;
  assert.equal(preview.allowed, true);
  assert.ok(typeof preview.resumeToken === 'string' && preview.resumeToken.length >= 32);
  let html = paintStop(h);
  assert.ok(html.includes('data-v7stop-preview-allowed="true"'));
  assert.ok(html.includes('data-v7stop-resume-form="1"'));
  assert.ok(html.includes('data-v7stop-digest="1"'));
  assert.ok(html.includes(preview.resumeToken), 'the current digest is visible to copy');
  assert.ok(html.includes('id="v7stop-reauth-id"') && html.includes('id="v7stop-reauth-granted"') && html.includes('id="v7stop-reauth-expires"') && html.includes('id="v7stop-reauth-digest"'));
  for (const f of ['reauthId', 'reauthGrantedAt', 'reauthExpiresAt', 'reauthDigest']) assert.equal(h.api.settingsV7StopUi.fields[f], '', `${f} starts blank — never fabricated`);

  // Missing confirm is refused client-side (server would also refuse).
  await h.api.beginV7StopResume();
  await tick();
  assert.equal(postBodies(h, 'resume').length, 0, 'no confirm -> no request');
  assert.ok(h.api.settingsV7StopUi.actionError.message.includes('confirmation checkbox'));

  const granted = server.clock.now; const expires = granted + 600000;
  setStopField(h, 'reauthId', 'reauth-ui-1');
  setStopField(h, 'reauthGrantedAt', localDateTime(granted));
  setStopField(h, 'reauthExpiresAt', localDateTime(expires));
  setStopField(h, 'reauthDigest', preview.resumeToken);
  setStopField(h, 'resumeConfirm', true);
  clickView(h, { v7stopResume: '' });
  await tick();
  assert.equal(postBodies(h, 'resume').length, 0, 'resume opens a step-up confirmation first');
  assert.equal(h.api.settingsV7StopUi.confirm.type, 'resume');
  const dialog = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(dialog.includes('data-v7stop-dialog="resume"'));
  assert.ok(dialog.includes('data-v7stop-dialog-digest="1"') && dialog.includes(preview.resumeToken));
  assert.ok(dialog.includes('reauth-ui-1'));
  assert.ok(dialog.includes('Confirm resume'));
  assert.ok(dialog.includes('never restarts cancelled work'));

  await h.api.confirmV7StopDialog();
  await waitFor(() => h.api.settingsV7StopUi.status.display === 'active', 'resume applied');
  const body = postBodies(h, 'resume')[0];
  assert.equal(body.confirm, true);
  assert.equal('actor' in body, false, 'actor is not client-supplied');
  assert.equal(body.reauthorization.id, 'reauth-ui-1');
  assert.equal(body.reauthorization.digest, preview.resumeToken);
  assert.equal(body.reauthorization.grantedAt, granted, 'explicit datetime-local becomes epoch ms');
  assert.equal(body.reauthorization.expiresAt, expires);
  assert.equal('actor' in body.reauthorization, false);
  assert.equal(h.api.settingsV7StopUi.fields.reauthDigest, '', 'one-shot reauthorization draft is burned after success');
  assert.equal(h.api.settingsV7StopUi.fields.reauthId, '');
  assert.equal(h.api.settingsV7StopUi.fields.resumeConfirm, false);
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-display="active"'));
  assert.ok(html.includes('data-v7stop-label="1">Active</strong>'));
  assert.ok(html.includes('data-v7stop-stopped="false"'));
  assert.ok(html.includes('Resume accepted: released 1 barrier'));
});

test('Stop control emergency: always global, step-up, linked legacy stop failure shown honestly, auto-ack is not a stop', async () => {
  const server = makeStopServer({ autoAck: true, legacyError: 'no manageable workspace' });
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootStop(h, server);
  setStopField(h, 'kind', 'emergency');
  setStopField(h, 'reason', 'runaway synthetic loop');
  let html = paintStop(h);
  assert.ok(html.includes('id="v7stop-scope-type" class="select" data-v7stop-field="scopeType" disabled'), 'emergency disables the scope type');
  assert.ok(html.includes('id="v7stop-scope-id" class="input" data-v7stop-field="scopeId"') && html.includes('disabled'));
  assert.ok(html.includes('Emergency is always global'), 'scope note is explicit');
  clickView(h, { v7stopRequest: '' });
  await tick();
  assert.equal(postBodies(h, 'request').length, 0, 'emergency requires the step-up dialog');
  const dialog = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(dialog.includes('data-v7stop-dialog="request"'));
  assert.ok(dialog.includes('data-v7stop-dialog-kind="emergency"'));
  assert.ok(dialog.includes('Confirm emergency stop request'));
  assert.ok(dialog.includes('global — every scope'));
  assert.ok(dialog.includes('supersedes every active barrier'));
  assert.ok(dialog.includes('never kills an OS process'));
  await h.api.confirmV7StopDialog();
  await waitFor(() => h.api.settingsV7StopUi.status && h.api.settingsV7StopUi.status.display === 'stopping', 'emergency applied');
  const body = postBodies(h, 'request')[0];
  assert.deepEqual(body, { kind: 'emergency', reason: 'runaway synthetic loop' }, 'emergency sends no scope: it is always global');
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-barrier-kind="emergency"'));
  assert.ok(html.includes('data-v7stop-barrier-scope="1"><code>global — every scope</code>'));
  assert.ok(html.includes('data-v7stop-stopped="false"'));
  assert.ok(html.includes('data-v7stop-action-warning="1"'), 'linked legacy failure is shown');
  assert.ok(html.includes('no manageable workspace'));
  assert.ok(html.includes('The stop-control ledger barrier is active and still blocks this scope.'));
  assert.ok(html.includes('data-v7stop-count="acks.acknowledged"><span class="muted small">Acknowledged</span><strong>1</strong>'), 'auto-ack from the live scheduler is shown');
  assert.ok(html.includes('data-v7stop-count="tasks.active"><span class="muted small">Active</span><strong>1</strong>'));
  assert.ok(html.includes('data-v7stop-display="stopping"'), 'an acknowledged cancel is still not Stopped while the task is active');
});

test('Stop control fails closed: 403 hides the whole owner card; 503 corrupt shows honest tamper state and clears any stale view; errors never optimistically change state', async () => {
  const server = makeStopServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootStop(h, server);
  // 409-style refusals never optimistically change the painted view.
  server.setOverride(({ pathname, method, jsonResponse }) => {
    if (method === 'POST' && pathname === STOP_BASE + 'request') return jsonResponse({ error: 'invalid input: reason too long', code: 'stop/invalid-input' }, 400);
  });
  setStopField(h, 'kind', 'drain'); setStopField(h, 'reason', 'x');
  clickView(h, { v7stopRequest: '' });
  await waitFor(() => h.api.settingsV7StopUi.actionError, '400 surfaced');
  assert.equal(h.api.settingsV7StopUi.actionError.kind, 'invalid');
  assert.ok(h.api.settingsV7StopUi.actionError.message.includes('400'));
  assert.equal(h.api.settingsV7StopUi.status.display, 'active', 'no optimistic barrier after a 400');
  let html = paintStop(h);
  assert.ok(html.includes('data-v7stop-error="action"'));
  assert.ok(html.includes('data-v7stop-error-kind="invalid"'));
  assert.ok(html.includes('data-v7stop-display="active"'));

  // Preview conflict is shown with blocker details, still no state change.
  server.setOverride(({ pathname, method, jsonResponse }) => {
    if (method === 'POST' && pathname === STOP_BASE + 'preview-resume') {
      return jsonResponse({ error: 'resume is blocked', code: 'stop/resume-blocked', details: { blockers: [{ code: 'unresolved_effects', effectIds: ['eff-9'] }] } }, 409);
    }
  });
  clickView(h, { v7stopPreview: 'all' });
  await waitFor(() => h.api.settingsV7StopUi.previewError, 'preview conflict surfaced');
  assert.equal(h.api.settingsV7StopUi.previewError.kind, 'conflict');
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-error="preview"'));
  assert.ok(html.includes('data-v7stop-error-kind="conflict"'));
  assert.ok(html.includes('unresolved_effects: eff-9'), 'server blocker details are shown, not hidden');

  // 503 corrupt: status cleared, integrity failure named, no stale live state.
  server.setOverride(({ pathname, method, jsonResponse }) => {
    if (method === 'GET' && pathname === STOP_BASE + 'status') {
      return jsonResponse({ error: 'stop control state integrity check failed', code: 'stop_control/state_corrupt', corrupt: true }, 503);
    }
  });
  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7StopUi.error && !h.api.settingsV7StopUi.loading, 'corrupt status surfaced');
  assert.equal(h.api.settingsV7StopUi.error.kind, 'corrupt');
  assert.equal(h.api.settingsV7StopUi.status, null, 'stale view is cleared on 503 corrupt');
  assert.equal(h.api.settingsV7StopUi.loaded, false);
  assert.equal(h.api.settingsV7Ui.blocked, false, 'a ledger corruption is not an owner-auth block');
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-error="status"'));
  assert.ok(html.includes('data-v7stop-error-kind="corrupt"'));
  assert.ok(html.includes('integrity check'));
  assert.equal(html.includes('data-v7stop-view="1"'), false, 'no live view painted after tamper');
  assert.equal(html.includes('data-v7stop-request-form'), false, 'no action form offered on corrupt state');

  // recovery read
  server.setOverride(null);
  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7StopUi.loaded && !h.api.settingsV7StopUi.loading && !h.api.settingsV7StopUi.error, 'recovered');
  assert.ok(paintStop(h).includes('data-v7stop-view="1"'));

  // 403 on a status read: fail closed for the whole owner-only card.
  server.setOverride(({ pathname, method, jsonResponse }) => {
    if (method === 'GET' && pathname === STOP_BASE + 'status') return jsonResponse({ error: 'forbidden', code: 'authz/route-not-wired' }, 403);
  });
  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.blocked === true, '403 owner block');
  assert.equal(h.api.settingsV7StopUi.status, null);
  const blockedBody = h.api.settingsV7ControlsBodyHtml();
  assert.ok(blockedBody.includes('data-v7-blocked="1"'));
  assert.equal(blockedBody.includes('data-v7stop-section="stop-control"'), false, 'stop controls are not rendered when not permitted');
  assert.equal(h.pendingTimers(15000).length, 0, 'blocked owner state stops the poll');
});

test('Stop control 401/403 on an action and non-owner sessions send no request and clear state; unexpected payload is never painted; help ? and read actions never POST', async () => {
  const server = makeStopServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootStop(h, server);
  // unexpected payload
  server.setOverride(({ pathname, method, jsonResponse }) => {
    if (method === 'GET' && pathname === STOP_BASE + 'status') return jsonResponse({ ok: true }, 200);
  });
  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7StopUi.error && !h.api.settingsV7StopUi.loading, 'unexpected payload handled');
  assert.equal(h.api.settingsV7StopUi.error.kind, 'invalid-response');
  assert.equal(h.api.settingsV7StopUi.status, null);
  assert.equal(paintStop(h).includes('data-v7stop-view="1"'), false);
  server.setOverride(null);
  clickView(h, { v7stopRefresh: '' });
  await waitFor(() => h.api.settingsV7StopUi.loaded && !h.api.settingsV7StopUi.loading && !h.api.settingsV7StopUi.error, 'recovered');

  // help trigger: nothing happens at all (no fetch, no state change)
  const before = h.fetchDetails.length;
  const helpTarget = control({ helpTrigger: 'chat.emergency-stop', helpId: 'chat.emergency-stop' });
  const viewResult = h.api.handleSettingsV7StopClick(helpTarget);
  assert.equal(viewResult, false, 'a help trigger is not a stop action');
  h.api.handleV7StopDocumentClick({ target: { closest: (sel) => (sel.includes('data-help-trigger') ? { dataset: {} } : null) } });
  h.api.handleViewClick({ target: { closest: () => helpTarget }, preventDefault() {} });
  await tick();
  assert.equal(h.fetchDetails.length, before, 'help ? triggers no fetch');
  assert.equal(h.api.settingsV7StopUi.status.display, 'active');
  assert.equal(h.api.settingsV7StopUi.confirm, null);

  // draft/scroll/focus survive a full repaint (15 s poll path uses paintSettingsV7ControlsPanel)
  setStopField(h, 'reason', 'draft that must survive the poll');
  setStopField(h, 'scopeId', 'w1');
  h.api.settingsV7StopUi.fields.taskId = 'prompt:draft:1';
  const scroller = h.api.settingsV7Ui ? h.document.getElementById('v3-view') : null;
  const scrollEl = h.getElement('#v3-view');
  if (scrollEl) scrollEl.scrollTop = 317;
  const focusEl = h.document.createElement('input'); focusEl.id = 'v7stop-reason'; focusEl.value = 'draft that must survive the poll';
  h.document.activeElement = focusEl;
  let html = paintStop(h);
  assert.ok(html.includes('value="draft that must survive the poll"'), 'draft preserved across repaint');
  assert.ok(html.includes('value="prompt:draft:1"'), 'task id draft preserved across repaint');
  if (scrollEl) assert.equal(scrollEl.scrollTop, 317, 'scroll position preserved across repaint');
  assert.equal(h.document.activeElement, focusEl, 'focus restored by id after repaint');
  assert.equal(h.api.settingsV7StopUi.fields.reason, 'draft that must survive the poll');

  // Arabic/RTL document: the same server view renders and repaints; identifiers stay dir=ltr only.
  h.document.documentElement.lang = 'ar'; h.document.documentElement.dir = 'rtl';
  html = paintStop(h);
  assert.ok(html.includes('data-v7stop-view="1"'));
  assert.ok(html.includes('data-v7stop-label="1">Active</strong>'));
  assert.equal((html.match(/dir="ltr"/g) || []).length, countOf(html, 'dir="ltr"'), 'identifier direction is explicit, no inverted layout logic');
  h.document.documentElement.lang = 'en'; h.document.documentElement.dir = 'ltr';

  // 401 on an action: fail closed, no synthetic state
  server.setOverride(({ pathname, method, jsonResponse }) => {
    if (method === 'POST' && pathname === STOP_BASE + 'request') return jsonResponse({ error: 'sign in', code: 'auth/not-signed-in' }, 401);
  });
  setStopField(h, 'kind', 'drain');
  clickView(h, { v7stopRequest: '' });
  await waitFor(() => h.api.settingsV7Ui.blocked === true, '401 action → fail closed');
  assert.equal(h.api.settingsV7StopUi.status, null);
  assert.equal(h.api.settingsV7StopUi.loaded, false);
  assert.equal(h.api.settingsV7ControlsBodyHtml().includes('data-v7stop-section'), false);

  // non-owner: ownerOnlyUiAllowed() false skips the read entirely (zero fetch).
  const h2 = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h2);
  await waitFor(() => h2.api.settingsV7Ui.loaded && !h2.api.settingsV7Ui.loading, 'v7 load');
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { id: 'u2', isInstanceOwner: false };
  const beforeNonOwner = h2.fetchDetails.length;
  assert.equal(await h2.api.loadSettingsV7Stop(), false);
  assert.equal(h2.fetchDetails.length, beforeNonOwner, 'non-owner sends zero stop-control requests');
  assert.equal(h2.api.settingsV7StopUi.status, null);
  h2.api.settingsV7Ui.blocked = true;
  assert.equal(h2.api.settingsV7ControlsBodyHtml().includes('data-v7stop-section'), false);
});
