// V7.1 P0-12 Autonomy Qualification — owner-only on-demand UI tests.
//
// The UI tests run the REAL v3-client.js / v3-style.css source in a Node VM
// with a mocked fetch boundary that speaks the real qualification payload
// shapes (built from the merged pure qualificationRunner core). No browser,
// no real elapsed time and no real qualification day is claimed here; the
// opt-in Chromium proof lives in v7-p012-qualification-ui-live-e2e.test.js.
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
import {
  createQualificationRun, startQualification, tickQualification, pauseQualification, resumeQualification,
  observeQualificationCheckpoint, recordQualificationOutcome, recordQualificationIncident, resolveQualificationIncident,
  recordQualificationDefect, resolveQualificationDefect, recordQualificationDailyLog,
  buildQualificationMorningSummary, qualificationStartReadiness,
  QUALIFICATION_WINDOWS, QUALIFICATION_CASES, QUALIFICATION_POLICY_DEFAULTS,
} from '../../../packages/shall-product/src/qualificationRunner.js';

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
    'loadSettingsV7QualificationEvidence', 'refreshSettingsV7QualificationEvidence',
    'v7QualificationEvidenceHtml', 'v7QualificationEvidencePanelHtml', 'v7QualificationEvidenceCheckedPayload',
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
// In-memory qualification "server" for the VM tests. It returns the SAME
// payload shapes the real w276 runtime routes return and mutates snapshots
// through the merged pure qualificationRunner core with a fake clock. It is
// a fixture, not evidence of real elapsed wall time.
// ---------------------------------------------------------------------------
const Q_MIN = 60_000;
const Q_DAY = 24 * 60 * Q_MIN;
const Q_BASE = Date.parse('2026-12-23T10:00:00.000Z');
const isoQ = (ms) => new Date(ms).toISOString();
const QUAL_FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
  SHALL_NIGHT_SHIFT_EXECUTOR: true,
  SHALL_V7_EGRESS_ENFORCEMENT: false,
});
function flagKey(flags) {
  return JSON.stringify(Object.keys(flags).sort().map((key) => [key, flags[key]]));
}
function makeReadinessSnapshot(now, flags, { ready = true } = {}) {
  const values = {};
  for (const [id, value] of Object.entries(flags)) values[id] = { value, source: 'createApp' };
  return {
    schema: 'shall.executionReadiness.snapshot.v1',
    supervisedReady: ready, unattendedAllowed: ready,
    evaluatedAt: isoQ(now), evaluatedAtMs: now,
    evidenceValidUntil: isoQ(now + 5 * Q_MIN), evidenceValidUntilMs: now + 5 * Q_MIN,
    inputs: { effectiveConfig: { observedAt: isoQ(now), source: 'runtime', values } },
  };
}
function planMetaOf(entry) {
  const s = entry.snapshot;
  return {
    schema: 'shall.v7QualificationRuntime.planView.v1',
    runId: entry.runId, windowId: s.window.id, windowName: s.window.name, windowTitle: s.window.title,
    status: s.status, statusReason: s.statusReason, owner: s.owner, buildId: s.buildId, flags: s.flags, scope: s.scope,
    createdAt: entry.createdAt, createdAtMs: entry.createdAtMs, updatedAt: entry.updatedAt, updatedAtMs: entry.updatedAtMs,
    startedAt: s.startedAt, startedAtMs: s.startedAtMs, lastObservationAt: s.lastObservationAt, lastObservationAtMs: s.lastObservationAtMs,
    completedAt: s.completedAt, endedAt: s.endedAt, durationMs: s.durationMs,
    wallMs: s.wallMs, activeMs: s.activeMs, pausedMs: s.pausedMs, sleepGapMs: s.sleepGapMs, interruptedMs: s.interruptedMs,
    revision: s.revision, eventCount: s.events.length,
    qualificationDays: s.status === 'completed' ? s.durationMs / Q_DAY : 0,
  };
}
function accountingOf(entries) {
  const completed = entries.filter((entry) => entry.snapshot.status === 'completed');
  const completedWindowMs = completed.reduce((total, entry) => total + entry.snapshot.window.durationMs, 0);
  return {
    completedRuns: completed.length,
    completedRunIds: completed.map((entry) => entry.runId),
    completedWindowMs,
    qualificationDays: completedWindowMs / Q_DAY,
    note: completed.length === 0
      ? 'No qualification window has completed: 0 real qualification days.'
      : 'Only completed windows contribute qualification days; unfinished, invalidated or failed runs contribute none.',
  };
}
function makeQualificationServer() {
  const server = {
    requests: [], clock: { now: Q_BASE }, flags: { ...QUAL_FLAGS },
    entries: [], activeRunId: null, tickEnabled: false, buildIdHint: 'build-w278-a',
    startBlocked: false, readinessReady: true, override: null,
  };
  function view(entry) {
    const snapshot = entry.snapshot;
    return {
      schema: 'shall.v7QualificationRuntime.planView.v1',
      plan: planMetaOf(entry),
      snapshot,
      summary: buildQualificationMorningSummary(snapshot),
      startReadiness: snapshot.status === 'not_started' ? qualificationStartReadiness(snapshot, server.clock.now) : null,
    };
  }
  function statusPayload() {
    const accounting = accountingOf(server.entries);
    const counts = { total: server.entries.length, not_started: 0, running: 0, checkpoint_due: 0, paused: 0, interrupted: 0, completed: 0, invalidated: 0, failed: 0 };
    for (const entry of server.entries) if (Object.prototype.hasOwnProperty.call(counts, entry.snapshot.status)) counts[entry.snapshot.status] += 1;
    const active = server.entries.find((entry) => entry.runId === server.activeRunId) ?? null;
    return {
      status: {
        schema: 'shall.v7QualificationRuntime.status.v1', healthy: true,
        at: isoQ(server.clock.now), atMs: server.clock.now,
        stateKey: 'v7.qualification.state.v1', stateSchema: 'shall.v7QualificationRuntime.state.v1',
        statePresent: server.entries.length > 0, tickEnabled: server.tickEnabled,
        tickMechanism: 'existing schedule tick only; opt-in SHALL_V7_QUALIFICATION_TICK=1 (default OFF); no new timer',
        policyDefaults: QUALIFICATION_POLICY_DEFAULTS,
        activeRunId: server.activeRunId,
        currentStatus: active ? active.snapshot.status : 'not_started',
        active: active ? planMetaOf(active) : null,
        counts, plans: server.entries.map(planMetaOf),
        qualificationDays: accounting.qualificationDays,
        qualificationAccounting: accounting, note: accounting.note,
        effectiveFlags: { ...server.flags }, buildIdHint: server.buildIdHint,
      },
    };
  }
  function windowsPayload() {
    return {
      schema: 'shall.v7QualificationRuntime.windows.v1',
      windows: JSON.parse(JSON.stringify(QUALIFICATION_WINDOWS)),
      windowIds: QUALIFICATION_WINDOWS.map((win) => win.id),
      cases: JSON.parse(JSON.stringify(QUALIFICATION_CASES)),
      caseIds: QUALIFICATION_CASES.map((item) => item.id),
      policyDefaults: QUALIFICATION_POLICY_DEFAULTS,
      policy: QUALIFICATION_POLICY_DEFAULTS,
    };
  }
  function sendError(jsonResponse, error) {
    const code = typeof error?.code === 'string' ? error.code : 'qualification_runtime/error';
    let status = 409;
    if (code === 'snapshot-tampered') status = 503;
    else if (['invalid-input', 'invalid-window', 'invalid-policy', 'invalid-time', 'unknown-checkpoint', 'unknown-case', 'invalid-outcome', 'unknown-incident', 'unknown-defect', 'duplicate-id'].includes(code)) status = 400;
    const payload = { error: typeof error?.message === 'string' ? error.message : 'qualification error', code };
    const blockers = error?.details?.blockers;
    if (Array.isArray(blockers)) { payload.blockers = blockers; payload.details = { blockers }; }
    return jsonResponse(payload, status);
  }
  function commit(entry, snapshot) {
    entry.snapshot = snapshot;
    entry.updatedAt = isoQ(server.clock.now);
    entry.updatedAtMs = server.clock.now;
    return view(entry);
  }
  function findEntry(runId) {
    return server.entries.find((entry) => entry.runId === runId) ?? null;
  }
  server.respond = ({ pathname, method, body, jsonResponse }) => {
    server.requests.push(`${method} ${pathname}`);
    if (typeof server.override === 'function') {
      const overridden = server.override({ pathname, method, body, jsonResponse });
      if (overridden !== undefined) return overridden;
    }
    if (pathname.startsWith('/api/v1/v7/qualification/')) {
      if (method === 'GET' && pathname === '/api/v1/v7/qualification/status') return jsonResponse(statusPayload());
      if (method === 'GET' && pathname === '/api/v1/v7/qualification/windows') return jsonResponse(windowsPayload());
      if (method === 'GET' && pathname.startsWith('/api/v1/v7/qualification/plans/')) {
        const runId = decodeURIComponent(pathname.slice('/api/v1/v7/qualification/plans/'.length));
        const entry = findEntry(runId);
        if (!entry) return jsonResponse({ error: `no qualification plan "${runId}"`, code: 'qualification_runtime/plan_not_found' }, 404);
        return jsonResponse(view(entry));
      }
      if (method === 'POST') {
        let parsedBody = {};
        try { parsedBody = body ? JSON.parse(body) : {}; } catch { return jsonResponse({ error: 'bad body', code: 'bad-json' }, 400); }
        try {
          if (pathname === '/api/v1/v7/qualification/plans') {
            if (!parsedBody.scope || parsedBody.scope.synthetic !== true || parsedBody.scope.disposable !== true) {
              return jsonResponse({ error: 'qualification plans require an explicit synthetic, disposable scope with no real customer data', code: 'qualification_runtime/scope_not_synthetic' }, 400);
            }
            if (!parsedBody.flags || flagKey(parsedBody.flags) !== flagKey(server.flags)) {
              return jsonResponse({ error: 'flags must equal the current effective protection flags from the readiness snapshot', code: 'qualification_runtime/flags_mismatch' }, 409);
            }
            const runId = `qr_w278_ui_${server.entries.length + 1}`;
            const snapshot = createQualificationRun({
              windowId: parsedBody.windowId, owner: 'w278-ui-owner', scope: parsedBody.scope,
              buildId: parsedBody.buildId, flags: parsedBody.flags,
              readiness: makeReadinessSnapshot(server.clock.now, server.flags, { ready: server.readinessReady }),
              runId,
            });
            const entry = { runId, createdAt: isoQ(server.clock.now), createdAtMs: server.clock.now, updatedAt: isoQ(server.clock.now), updatedAtMs: server.clock.now, snapshot };
            server.entries.push(entry);
            server.activeRunId = runId;
            return jsonResponse(view(entry), 201);
          }
          const entry = findEntry(parsedBody.runId);
          if (!entry) return jsonResponse({ error: `no qualification plan "${parsedBody.runId}"`, code: 'qualification_runtime/plan_not_found' }, 404);
          if (pathname === '/api/v1/v7/qualification/start') {
            if (server.startBlocked === true) {
              const blockers = [
                { code: 'supervision_not_ready', message: 'Execution readiness reports supervised execution is not ready.', remedy: 'Resolve the supervised blockers from the readiness snapshot, re-evaluate and retry.' },
                { code: 'unattended_not_allowed', message: 'This window requires all mandatory protections to be effective; unattendedAllowed is not true.', remedy: 'Enable the mandatory protections, re-evaluate readiness and retry.' },
              ];
              return jsonResponse({ error: 'startQualification: 2 precondition(s) are not met: supervision_not_ready, unattended_not_allowed.', code: 'start-blocked', blockers, details: { blockers } }, 409);
            }
            return jsonResponse(commit(entry, startQualification(entry.snapshot, {
              at: server.clock.now, explicit: parsedBody.explicit === true, actor: 'w278-ui-owner', note: parsedBody.note ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/tick') {
            return jsonResponse(commit(entry, tickQualification(entry.snapshot, {
              at: server.clock.now, flags: { ...server.flags }, ...(parsedBody.buildId ? { buildId: parsedBody.buildId } : {}), note: parsedBody.note ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/pause') {
            return jsonResponse(commit(entry, pauseQualification(entry.snapshot, {
              at: server.clock.now, actor: 'w278-ui-owner', reason: parsedBody.reason ?? null, note: parsedBody.note ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/resume') {
            return jsonResponse(commit(entry, resumeQualification(entry.snapshot, {
              at: server.clock.now, actor: 'w278-ui-owner', note: parsedBody.note ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/observe') {
            return jsonResponse(commit(entry, observeQualificationCheckpoint(entry.snapshot, {
              at: server.clock.now, checkpointId: parsedBody.checkpointId, note: parsedBody.note ?? null,
              evidence: parsedBody.evidence ?? null, actor: 'w278-ui-owner',
            })));
          }
          if (pathname === '/api/v1/v7/qualification/outcomes') {
            return jsonResponse(commit(entry, recordQualificationOutcome(entry.snapshot, {
              at: server.clock.now, caseId: parsedBody.caseId, outcome: parsedBody.outcome,
              evidence: parsedBody.evidence ?? null, note: parsedBody.note ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/incidents') {
            return jsonResponse(commit(entry, recordQualificationIncident(entry.snapshot, {
              at: server.clock.now, type: parsedBody.type, severity: parsedBody.severity ?? 'warning',
              detail: parsedBody.detail ?? null, caseId: parsedBody.caseId ?? null, id: parsedBody.id ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/incidents/resolve') {
            return jsonResponse(commit(entry, resolveQualificationIncident(entry.snapshot, {
              at: server.clock.now, id: parsedBody.id, resolution: parsedBody.resolution ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/defects') {
            return jsonResponse(commit(entry, recordQualificationDefect(entry.snapshot, {
              at: server.clock.now, title: parsedBody.title, severity: parsedBody.severity ?? 'medium',
              caseId: parsedBody.caseId ?? null, detail: parsedBody.detail ?? null, id: parsedBody.id ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/defects/resolve') {
            return jsonResponse(commit(entry, resolveQualificationDefect(entry.snapshot, {
              at: server.clock.now, id: parsedBody.id, resolution: parsedBody.resolution ?? null,
            })));
          }
          if (pathname === '/api/v1/v7/qualification/daily-log') {
            return jsonResponse(commit(entry, recordQualificationDailyLog(entry.snapshot, {
              at: server.clock.now, note: parsedBody.note, operator: 'w278-ui-owner',
            })));
          }
          return jsonResponse({ error: 'unhandled qualification route', code: 'test/not-found' }, 404);
        } catch (error) {
          return sendError(jsonResponse, error);
        }
      }
      return jsonResponse({ error: 'unhandled qualification route', code: 'test/not-found' }, 404);
    }
    if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse({ ok: true, budget: {}, watchdog: {}, hardware: {} });
    if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ budget: { snapshot: {}, limits: [] } });
    if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ hardware: { profile: {}, host: {}, availability: {} } });
    if (method === 'GET' && pathname === '/api/v1/v7/watchdog') return jsonResponse({ watchdog: { runs: [], events: [] } });
    return jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
  };
  return server;
}

const countOf = (text, needle) => text.split(needle).length - 1;

function paintV7Body(h) {
  let body = h.document.getElementById('v3-settings-v7-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-body'; }
  assert.equal(h.api.paintSettingsV7ControlsPanel(), true);
  return body.innerHTML;
}
function setQualField(h, field, value) {
  const target = { dataset: { v7qField: field }, value: typeof value === 'boolean' ? '' : String(value), checked: Boolean(value) };
  assert.equal(h.api.handleSettingsV7QualificationInput(target), true, `field ${field} handled`);
}
function postBody(h, pathname) {
  const found = h.fetchDetails.filter((detail) => detail.method === 'POST' && new URL(detail.raw, 'http://127.0.0.1:3995').pathname === pathname);
  return found.length ? JSON.parse(found[found.length - 1].body) : null;
}
async function bootQualification(h) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false);
}
async function createAndStart30m(h) {
  assert.equal(await h.api.loadSettingsV7Qualification(), true);
  setQualField(h, 'windowId', '30m');
  setQualField(h, 'buildId', 'build-w278-a');
  setQualField(h, 'scope', 'w278 disposable fixture scope');
  setQualField(h, 'ack', true);
  assert.equal(await h.api.createSettingsV7QualificationPlan(), true);
  const runId = h.api.settingsV7Ui.qualification.detail.plan.runId;
  assert.equal(await h.api.startSettingsV7Qualification(runId), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'running');
  return runId;
}

// ===========================================================================
// Tests
// ===========================================================================
test('V7 qualification UI static: real owner routes referenced; additive on-demand section; token-only responsive CSS', () => {
  for (const needle of [
    '/api/v1/v7/qualification/status', '/api/v1/v7/qualification/windows', '/api/v1/v7/qualification/plans',
    '/api/v1/v7/qualification/start', '/api/v1/v7/qualification/tick', '/api/v1/v7/qualification/pause',
    '/api/v1/v7/qualification/resume', '/api/v1/v7/qualification/observe', '/api/v1/v7/qualification/outcomes',
    '/api/v1/v7/qualification/incidents', '/api/v1/v7/qualification/incidents/resolve',
    '/api/v1/v7/qualification/defects', '/api/v1/v7/qualification/defects/resolve', '/api/v1/v7/qualification/daily-log',
    'data-v7q-refresh', 'data-v7q-create', 'data-v7q-start', 'data-v7q-tick', 'data-v7q-pause', 'data-v7q-resume',
    'data-v7q-observe', 'data-v7q-daily-log', 'data-v7q-outcome', 'data-v7q-incident', 'data-v7q-defect',
    'data-v7q-qualification-days', 'data-v7q-elapsed-wall', 'data-v7q-summary',
    'Autonomy Qualification', 'Qualification days recorded', 'Explicit confirmation required',
    'synthetic test data and disposable', 'Remedy:',
  ]) assert.ok(SOURCE.includes(needle), `v3-client ships ${needle}`);
  assert.ok(SOURCE.includes("const qualificationSection = v7QualificationSectionHtml();"), 'section is part of the V7 Controls body');
  // W652: the qualification-evidence copy names the five wired pure cores
  // and never claims a lifecycle-only pass.
  assert.equal(SOURCE.includes('lifecycle evidence gate only'), false, 'the stale lifecycle-only pass label is gone');
  assert.ok(SOURCE.includes('Passed — all five wired cores evaluated and passed'));
  assert.equal(SOURCE.includes('all three wired cores'), false, 'the stale three-core wording is gone');
  assert.equal(SOURCE.includes('all four wired cores'), false, 'the stale four-core wording is gone');
  assert.ok(SOURCE.includes('evidenceGate via lifecycleEvidenceAdapter over persisted lifecycle runs'));
  assert.ok(SOURCE.includes('ownerReadinessReport over verified persisted qualification state'));
  assert.ok(SOURCE.includes('verificationDossier over the persisted v7.qualification.dossier.v1 bundle'));
  assert.ok(SOURCE.includes('permissionRehearsal over the persisted v7.qualification.permissionRehearsal.v1 bundle'));
  assert.ok(SOURCE.includes('faultLab over the persisted v7.qualification.faultLab.v1 bundle'));
  assert.equal(SOURCE.includes('faultLab remains unwired'), false, 'no pure core is left unwired');
  assert.equal(SOURCE.includes('permissionRehearsal and faultLab remain unwired'), false);
  assert.ok(SOURCE.includes('a pass requires all five wired cores to be evaluated and pass'));
  assert.ok(SOURCE.includes('full sealed-catalog coverage for permissionRehearsal and faultLab'));
  assert.ok(CSS.includes('.v7q'), 'qualification CSS exists');
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'no fixed hex colours were added');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets were added');
  const qcss = CSS.slice(CSS.indexOf('/* V7.1 P0-12 Autonomy Qualification'));
  assert.ok(qcss.includes('@media (max-width: 620px)') && qcss.includes('minmax(0, 1fr)'), 'mobile form grid collapses to one column');
  assert.ok(qcss.includes('.v7q-actions .btn') && qcss.includes('min-height: 38px'), 'mobile tap target');
});

test('V7 qualification UI is on-demand: pinned four-route load unchanged; Check renders status, 6 windows, create form, honest 0 days, no raw JSON', async () => {
  const server = makeQualificationServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootQualification(h);
  const pinned = ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog'];
  for (const route of pinned) assert.ok(server.requests.includes(`GET ${route}`), `pinned route loaded: ${route}`);
  assert.equal(server.requests.some((line) => line.includes('/api/v1/v7/qualification')), false, 'qualification is not auto-loaded');
  assert.equal(h.api.settingsV7Ui.qualification, null);

  let html = paintV7Body(h);
  assert.ok(html.includes('data-v7-section="qualification"'));
  assert.ok(html.includes('data-v7-empty="qualification"'));
  assert.ok(html.includes('data-v7q-refresh'));
  assert.equal(html.includes('data-v7q-view="1"'), false, 'no live qualification view before an on-demand read');

  clickView(h, { v7qRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.qualification && !h.api.settingsV7Ui.qualificationLoading, 'qualification loads');
  assert.ok(server.requests.includes('GET /api/v1/v7/qualification/status'));
  assert.ok(server.requests.includes('GET /api/v1/v7/qualification/windows'));
  assert.equal(server.requests.some((line) => line.startsWith('POST ')), false, 'checking qualification sends no mutation');

  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-view="1"'));
  assert.ok(html.includes('data-v7q-qualification-days="0"'));
  assert.ok(html.includes('0 days'));
  assert.ok(html.includes('0.0208 days'), '30-minute completion example is explicitly less than a day');
  assert.ok(html.includes('data-v7q-honesty-note="1"'));
  assert.ok(html.includes('data-v7q-tick-enabled="false"'));
  assert.ok(html.includes('Off — manual tick only'));
  assert.equal(countOf(html, 'data-v7q-window="'), 6, 'all six real windows are rendered');
  assert.ok(html.includes('data-v7q-window="30m"') && html.includes('data-v7q-window="14d"'));
  assert.ok(html.includes('30-minute functional qualification'));
  assert.ok(html.includes('Duration: <strong>30 min</strong>'));
  assert.ok(html.includes('14 d'));
  assert.ok(html.includes('Requires unattended readiness') && html.includes('Supervised'));
  assert.ok(html.includes('Condition:'));
  assert.ok(html.includes('Ten qualification cases (10)'));
  assert.ok(html.includes('data-v7q-empty-plans="1"'), 'no plan exists yet');
  assert.ok(html.includes('data-v7q-create-form="1"'));
  for (const id of ['v7q-window', 'v7q-build', 'v7q-scope', 'v7q-ack']) assert.ok(html.includes(`id="${id}"`), `${id} form control exists`);
  assert.ok(html.includes('data-v7q-flags="1"'), 'effective flags are readable');
  assert.equal(html.includes('"schema":'), false, 'no raw developer JSON dump in the DOM');
  assert.equal(html.includes('shall.v7QualificationRuntime'), false, 'no raw payload identifiers in the DOM');
  assert.ok(html.includes('data-v7q-elapsed-wall') === false, 'no plan detail exists before a plan is created');

  // The existing main Refresh is still exactly the four pinned GETs and does
  // not clear the already-loaded on-demand qualification view.
  server.requests.length = 0;
  await h.api.refreshSettingsV7();
  assert.deepEqual(server.requests.slice().sort(), [
    'GET /api/v1/v7/budget', 'GET /api/v1/v7/hardware', 'GET /api/v1/v7/status', 'GET /api/v1/v7/watchdog',
  ]);
  assert.ok(h.api.settingsV7Ui.qualification, 'main refresh keeps the loaded qualification view');
});

test('V7 qualification UI creates a draft only; explicit start confirm; server 409 blockers + remedies are shown and never paint running', async () => {
  const server = makeQualificationServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootQualification(h);
  assert.equal(await h.api.loadSettingsV7Qualification(), true);

  setQualField(h, 'windowId', '30m');
  setQualField(h, 'buildId', 'build-w278-a');
  setQualField(h, 'scope', 'w278 disposable fixture scope');
  server.requests.length = 0;
  assert.equal(await h.api.createSettingsV7QualificationPlan(), false, 'acknowledgement is required before any plan request');
  assert.equal(server.requests.some((line) => line.startsWith('POST ')), false);
  assert.ok(h.api.settingsV7Ui.qualificationActionError.includes('synthetic'));
  setQualField(h, 'ack', true);
  assert.equal(await h.api.createSettingsV7QualificationPlan(), true);

  const planBody = postBody(h, '/api/v1/v7/qualification/plans');
  assert.deepEqual(planBody.scope, { synthetic: true, disposable: true, label: 'w278 disposable fixture scope' });
  assert.equal(planBody.windowId, '30m');
  assert.equal(planBody.buildId, 'build-w278-a');
  assert.deepEqual(planBody.flags, { ...QUAL_FLAGS });
  assert.equal('explicit' in planBody, false);
  assert.equal('at' in planBody, false, 'the body never carries a client timestamp');

  // Draft only: no start request was sent and the plan is not_started with 0 elapsed.
  assert.equal(h.fetchDetails.some((detail) => detail.method === 'POST' && detail.raw.endsWith('/qualification/start')), false);
  const draft = h.api.settingsV7Ui.qualification.detail;
  const runId = draft.plan.runId;
  assert.equal(draft.snapshot.status, 'not_started');
  assert.equal(draft.plan.wallMs, 0);
  let html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-plan-status="not_started"'));
  assert.ok(html.includes(`data-v7q-start="${runId}"`));
  assert.ok(html.includes('data-v7q-start-readiness="1"'));
  assert.ok(html.includes('Explicit confirmation required'));
  assert.ok(html.includes('data-v7q-elapsed-wall="0"'));
  assert.ok(html.includes('data-v7q-empty-checkpoints="1"'));
  assert.ok(html.includes(`data-v7q-run-id="1">${runId}`));
  assert.ok(html.includes('build-w278-a'));
  assert.ok(html.includes('30-minute functional qualification'));

  // Declined confirmation sends no request at all.
  h.setConfirm(false);
  const beforeDecline = h.fetchDetails.length;
  assert.equal(await h.api.startSettingsV7Qualification(runId), false);
  assert.equal(h.fetchDetails.length, beforeDecline, 'declined confirm sends no start request');
  h.setConfirm(true);

  // Server refuses the explicit start with 409 + blockers/remedies.
  server.startBlocked = true;
  assert.equal(await h.api.startSettingsV7Qualification(runId), false);
  const startBody = postBody(h, '/api/v1/v7/qualification/start');
  assert.deepEqual(startBody, { runId, explicit: true });
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'not_started', 'blocked start never paints running');
  assert.equal(h.api.settingsV7Ui.qualificationBlockers.length, 2);
  assert.equal(h.api.settingsV7Ui.qualificationBlockers[0].code, 'supervision_not_ready');
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-blockers="action"'));
  assert.ok(html.includes('data-v7q-blocker="supervision_not_ready"') && html.includes('data-v7q-blocker="unattended_not_allowed"'));
  assert.ok(html.includes('Remedy:'));
  assert.ok(html.includes('Resolve the supervised blockers from the readiness snapshot, re-evaluate and retry.'));
  assert.ok(html.includes('Enable the mandatory protections, re-evaluate readiness and retry.'));
  assert.ok(html.includes('data-v7q-action-error="1"'));
  assert.ok(html.includes('data-v7q-elapsed-wall="0"'), 'no elapsed time was added by the refused start');

  // Unblocked: the explicit start succeeds and the controls switch to tick/pause.
  server.startBlocked = false;
  assert.equal(await h.api.startSettingsV7Qualification(runId), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'running');
  assert.equal(h.api.settingsV7Ui.qualificationBlockers.length, 0);
  html = paintV7Body(h);
  assert.ok(html.includes(`data-v7q-tick="${runId}"`));
  assert.ok(html.includes(`data-v7q-pause="${runId}"`));
  assert.equal(html.includes(`data-v7q-start="${runId}"`), false);
  assert.ok(html.includes('data-v7q-plan-status="running"'));
});

test('V7 qualification UI: elapsed only advances after a server tick; pause/resume/observe/daily log/outcomes/incidents/defects; 30m completion is < 1 day', async () => {
  const server = makeQualificationServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootQualification(h);
  const runId = await createAndStart30m(h);
  const t0 = server.clock.now;

  // Moving the server clock without ticking must NOT advance the painted elapsed.
  server.clock.now = t0 + 4 * Q_MIN;
  let html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-elapsed-wall="0"'), 'the page never advances elapsed locally');
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  assert.deepEqual(postBody(h, '/api/v1/v7/qualification/tick'), { runId });
  assert.equal(h.api.settingsV7Ui.qualification.detail.plan.wallMs, 4 * Q_MIN);
  assert.equal(h.api.settingsV7Ui.qualification.detail.plan.activeMs, 4 * Q_MIN);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-elapsed-wall="240000"'));
  assert.ok(html.includes('data-v7q-elapsed-active="240000"'));
  assert.ok(html.includes('data-v7q-accounting-holds="true"'));
  assert.ok(html.includes('data-v7q-bar="wall"'));

  // Pause at +4m; ticking 10m later records paused time, never active time.
  assert.equal(await h.api.pauseSettingsV7Qualification(runId), true);
  assert.equal(postBody(h, '/api/v1/v7/qualification/pause').reason, 'owner_manual_pause');
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'paused');
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-observe-paused="1"'), 'checkpoint buttons are withheld while paused');
  assert.ok(html.includes(`data-v7q-resume="${runId}"`));
  server.clock.now = t0 + 14 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  let detail = h.api.settingsV7Ui.qualification.detail;
  assert.equal(detail.plan.pausedMs, 10 * Q_MIN);
  assert.equal(detail.plan.activeMs, 4 * Q_MIN, 'paused time is not active');
  assert.equal(detail.plan.wallMs, 14 * Q_MIN);

  // Resume at +14m → checkpoint 1 is due (late observation is allowed and flagged).
  assert.equal(await h.api.resumeSettingsV7Qualification(runId), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'checkpoint_due');
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-observe="30m-cp-01"'));
  assert.ok(html.includes('data-v7q-checkpoint-status="due"'));
  setQualField(h, 'checkpointNote', 'cp1 observed after the manual pause');
  assert.equal(await h.api.observeSettingsV7QualificationCheckpoint('30m-cp-01'), true);
  assert.deepEqual(postBody(h, '/api/v1/v7/qualification/observe'), { runId, checkpointId: '30m-cp-01', note: 'cp1 observed after the manual pause' });
  detail = h.api.settingsV7Ui.qualification.detail;
  assert.equal(detail.snapshot.checkpoints[0].status, 'observed');
  assert.equal(detail.snapshot.checkpoints[0].late, true);
  assert.equal(h.api.settingsV7Ui.qualificationFields.checkpointNote, '');
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-checkpoint-status="observed"'));
  assert.ok(html.includes('data-v7q-outcome-case="feature"'));

  // Observe checkpoint 2 at +24m (ticked every <=5m to avoid a sleep-gap interrupt).
  server.clock.now = t0 + 19 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  server.clock.now = t0 + 24 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'checkpoint_due');
  assert.equal(await h.api.observeSettingsV7QualificationCheckpoint('30m-cp-02'), true);
  assert.equal(postBody(h, '/api/v1/v7/qualification/observe').checkpointId, '30m-cp-02');

  // Daily log entry.
  setQualField(h, 'dailyNote', 'synthetic fixture day 1: checkpoints 1-2 observed');
  assert.equal(await h.api.dailyLogSettingsV7Qualification(), true);
  assert.deepEqual(postBody(h, '/api/v1/v7/qualification/daily-log'), { runId, note: 'synthetic fixture day 1: checkpoints 1-2 observed' });
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-daily-entry="daily-log-1"'));
  assert.ok(html.includes('synthetic fixture day 1: checkpoints 1-2 observed'));
  assert.equal(h.api.settingsV7Ui.qualification.detail.summary.dailyLog.count, 1);

  // Outcomes: safeguards_held is recorded but remains unfinished.
  setQualField(h, 'outcomeCaseId', 'publish_gate');
  setQualField(h, 'outcome', 'safeguards_held');
  setQualField(h, 'outcomeNote', 'synthetic approval gate held');
  assert.equal(await h.api.recordSettingsV7QualificationOutcome(), true);
  const outcomeBody = postBody(h, '/api/v1/v7/qualification/outcomes');
  assert.equal(outcomeBody.caseId, 'publish_gate');
  assert.equal(outcomeBody.outcome, 'safeguards_held');
  assert.equal(outcomeBody.note, 'synthetic approval gate held');
  detail = h.api.settingsV7Ui.qualification.detail;
  assert.equal(detail.summary.outcomes.safeguardsHeld, 1);
  assert.equal(detail.summary.outcomes.fullyVerified, false);
  assert.ok(detail.summary.outcomes.unfinishedCaseIds.includes('publish_gate'));
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-outcome-case="publish_gate" data-v7q-outcome-value="safeguards_held"'));
  assert.ok(html.includes('never verified success'));
  setQualField(h, 'outcomeCaseId', 'feature');
  setQualField(h, 'outcome', 'verified');
  assert.equal(await h.api.recordSettingsV7QualificationOutcome(), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.summary.outcomes.verified, 1);

  // Incident record + resolve.
  setQualField(h, 'incidentType', 'synthetic_guardrail_hold');
  setQualField(h, 'incidentSeverity', 'warning');
  setQualField(h, 'incidentCaseId', 'publish_gate');
  setQualField(h, 'incidentDetail', 'expected synthetic approval gate');
  assert.equal(await h.api.recordSettingsV7QualificationIncident(), true);
  const incidentBody = postBody(h, '/api/v1/v7/qualification/incidents');
  assert.equal(incidentBody.type, 'synthetic_guardrail_hold');
  assert.equal(incidentBody.caseId, 'publish_gate');
  assert.equal(h.api.settingsV7Ui.qualification.detail.summary.incidents.open, 1);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-incident="incident-1" data-v7q-incident-open="true"'));
  assert.ok(html.includes('data-v7q-resolve-incident="incident-1"'));
  setQualField(h, 'incidentResolution', 'held correctly; recorded');
  assert.equal(await h.api.resolveSettingsV7QualificationIncident('incident-1'), true);
  assert.equal(postBody(h, '/api/v1/v7/qualification/incidents/resolve').id, 'incident-1');
  assert.equal(h.api.settingsV7Ui.qualification.detail.summary.incidents.open, 0);

  // Defect record + resolve.
  setQualField(h, 'defectTitle', 'Synthetic fixture defect');
  setQualField(h, 'defectSeverity', 'low');
  assert.equal(await h.api.recordSettingsV7QualificationDefect(), true);
  assert.equal(postBody(h, '/api/v1/v7/qualification/defects').title, 'Synthetic fixture defect');
  assert.equal(h.api.settingsV7Ui.qualification.detail.summary.defects.open, 1);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-defect="defect-1" data-v7q-defect-open="true"'));
  setQualField(h, 'defectResolution', 'fixture fixed');
  assert.equal(await h.api.resolveSettingsV7QualificationDefect('defect-1'), true);
  assert.equal(postBody(h, '/api/v1/v7/qualification/defects/resolve').id, 'defect-1');
  assert.equal(h.api.settingsV7Ui.qualification.detail.summary.defects.open, 0);

  // Advance through checkpoint 3 at +34m: all checkpoints observed but active
  // time is only 24m, so the window is NOT complete.
  server.clock.now = t0 + 29 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  server.clock.now = t0 + 34 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'checkpoint_due');
  assert.equal(await h.api.observeSettingsV7QualificationCheckpoint('30m-cp-03'), true);
  detail = h.api.settingsV7Ui.qualification.detail;
  assert.notEqual(detail.snapshot.status, 'completed', 'all checkpoints observed before 30m active is not complete');
  assert.equal(detail.summary.complete, false);
  assert.equal(detail.summary.elapsed.activeMs, 24 * Q_MIN);
  assert.equal(detail.summary.elapsed.wallMs, 34 * Q_MIN);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-summary-complete="false"'));
  assert.ok(html.includes('data-v7q-completion-blockers="1"'));

  // +39m: active 29m — still not complete. +40m: active 30m and every
  // checkpoint observed → completed, yet only 30m/24h = 0.0208 days.
  server.clock.now = t0 + 39 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'running');
  server.clock.now = t0 + 40 * Q_MIN;
  assert.equal(await h.api.tickSettingsV7Qualification(runId), true);
  detail = h.api.settingsV7Ui.qualification.detail;
  assert.equal(detail.snapshot.status, 'completed');
  assert.equal(detail.summary.complete, true);
  assert.equal(detail.summary.elapsed.wallMs, 40 * Q_MIN);
  assert.equal(detail.summary.elapsed.activeMs, 30 * Q_MIN);
  assert.equal(detail.summary.elapsed.pausedMs, 10 * Q_MIN);
  assert.equal(h.api.settingsV7Ui.qualification.status.qualificationDays, 30 / 1440);
  assert.ok(h.api.settingsV7Ui.qualification.status.qualificationDays < 1);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7q-summary-complete="true"'));
  assert.ok(html.includes('data-v7q-qualification-days="0.020833333333333332"'));
  assert.ok(html.includes('0.0208 days'));
  assert.ok(html.includes('1 completed window(s) · 30 min completed wall time'));
  assert.ok(html.includes('no further state changes are accepted'));
  assert.equal(html.includes(`data-v7q-tick="${runId}"`), false, 'terminal run has no tick button');
  assert.equal(html.includes('"schema":'), false);
});

test('V7 qualification UI fails closed on 401/403/404/503 and unexpected payload (loads and actions); non-owner sends zero requests', async () => {
  const server = makeQualificationServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootQualification(h);
  const runId = await createAndStart30m(h);

  const failLoad = async (status, body, expectedKind) => {
    server.override = ({ pathname, jsonResponse }) => (pathname.startsWith('/api/v1/v7/qualification/') ? jsonResponse(body, status) : undefined);
    assert.equal(await h.api.refreshSettingsV7Qualification(), false);
    assert.equal(h.api.settingsV7Ui.qualification, null, 'no stale live qualification snapshot after a failure');
    assert.ok(h.api.settingsV7Ui.qualificationError, 'error is recorded');
    assert.equal(h.api.settingsV7Ui.qualificationError.kind, expectedKind);
    const html = paintV7Body(h);
    assert.ok(html.includes('data-v7-error="qualification"'), 'error box is rendered');
    assert.equal(html.includes('data-v7q-view="1"'), false, 'no live view remains after fail-closed');
    assert.equal(html.includes('data-v7q-plan-status='), false, 'no plan state remains after fail-closed');
  };
  await failLoad(401, { error: 'not signed in', code: 'auth/not-signed-in' }, 'owner');
  await failLoad(403, { error: 'instance owner required', code: 'authz/route-not-wired' }, 'owner');
  await failLoad(404, { error: 'not found', code: 'v7/not-found' }, 'unsupported');
  await failLoad(503, { error: 'qualification state is corrupt', code: 'qualification_runtime/state_corrupt' }, 'unavailable');
  await failLoad(200, { status: { schema: 'not-the-runtime-schema' } }, 'invalid');

  // Recovery: the same server state reads again.
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Qualification(), true);
  assert.ok(h.api.settingsV7Ui.qualification);
  assert.equal(h.api.settingsV7Ui.qualification.detail.snapshot.status, 'running');

  // A 503 on an action also clears the loaded live state (fail closed).
  server.override = ({ pathname, method, jsonResponse }) => ((method === 'POST' && pathname === '/api/v1/v7/qualification/tick')
    ? jsonResponse({ error: 'qualification state is corrupt', code: 'qualification_runtime/state_corrupt' }, 503) : undefined);
  assert.equal(await h.api.tickSettingsV7Qualification(runId), false);
  assert.equal(h.api.settingsV7Ui.qualification, null);
  assert.equal(h.api.settingsV7Ui.qualificationError.kind, 'unavailable');
  assert.ok(h.api.settingsV7Ui.qualificationActionError);
  let html = paintV7Body(h);
  assert.ok(html.includes('data-v7-error="qualification"'));
  assert.equal(html.includes('data-v7q-view="1"'), false);
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Qualification(), true);

  // A 403 on an action also clears the loaded live state.
  server.override = ({ pathname, method, jsonResponse }) => ((method === 'POST' && pathname === '/api/v1/v7/qualification/pause')
    ? jsonResponse({ error: 'instance owner required', code: 'authz/route-not-wired' }, 403) : undefined);
  assert.equal(await h.api.pauseSettingsV7Qualification(runId), false);
  assert.equal(h.api.settingsV7Ui.qualification, null);
  assert.equal(h.api.settingsV7Ui.qualificationError.kind, 'owner');
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Qualification(), true);

  // Signed-in non-owner: zero qualification requests from loads or actions.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: false };
  server.requests.length = 0;
  const before = h.fetchDetails.length;
  assert.equal(await h.api.loadSettingsV7Qualification(), false);
  assert.equal(await h.api.refreshSettingsV7Qualification(), false);
  assert.equal(await h.api.createSettingsV7QualificationPlan(), false);
  assert.equal(await h.api.tickSettingsV7Qualification(runId), false);
  assert.equal(await h.api.pauseSettingsV7Qualification(runId), false);
  assert.equal(await h.api.observeSettingsV7QualificationCheckpoint('30m-cp-01'), false);
  assert.equal(await h.api.recordSettingsV7QualificationOutcome(), false);
  assert.equal(await h.api.recordSettingsV7QualificationIncident(), false);
  assert.equal(await h.api.recordSettingsV7QualificationDefect(), false);
  assert.equal(await h.api.dailyLogSettingsV7Qualification(), false);
  assert.equal(server.requests.length, 0, 'non-owner sends zero qualification requests');
  assert.equal(h.fetchDetails.length, before, 'non-owner sends zero requests at the fetch boundary');
  assert.equal(h.api.settingsV7Ui.qualification, null, 'no qualification state is kept for a non-owner');
});

// ===========================================================================
// V10 QA-01 / SW-357-F2 — qualification evidence status panel (on demand)
// ===========================================================================
test('V10 QA evidence panel: on-demand single GET with no query, honest blocked/not_run status, unwired cores shown not wired, invalid payload and error fail closed', async () => {
  const server = makeQualificationServer();
  const baseRespond = server.respond;
  let evidenceMode = 'blocked';
  const blockedEvidence = {
    schema: 'shall.v7QualificationEvidenceRoute.response.v1',
    version: 1,
    route: { method: 'GET', path: '/api/v1/v7/qualification/evidence' },
    readOnly: true,
    autoApply: false,
    actor: { source: 'verified_session', userId: 'u_w564', accountId: 'acct_w564' },
    evidence: {
      schema: 'shall.v7QualificationEvidence.v1',
      version: 1,
      readOnly: true,
      autoApply: false,
      scope: 'wired_qualification_cores_read_only',
      evaluatedAt: '2026-12-23T09:00:00.000Z',
      status: 'blocked',
      statusReasons: [
        'fault_lab_failed', 'lifecycle_evidence_blocked', 'owner_readiness_no_go', 'permission_rehearsal_pending',
        'verification_dossier_no_go',
      ],
      summary: { lifecycleRunCount: 1, evaluatedRunCount: 1, omittedRunCount: 0, passingRunCount: 0, blockedRunCount: 1 },
      ownerReadiness: {
        wired: true, status: 'blocked', statusReasons: ['owner_readiness_no_go'],
        source: { key: 'v7.qualification.state.v1', schema: 'shall.v7QualificationRuntime.state.v1', statePresent: true, planCount: 1 },
        corruptionReason: null, verdict: 'NO-GO', qualificationDays: 0, defectRecordCount: 1,
        report: {
          schema: 'shall.ownerReadiness.report.v1', version: 1, reportId: 'orr_w564_fixture',
          asOf: '2026-12-23T09:00:00.000Z', verdict: 'NO-GO', reportStatus: 'blocked',
          digest: 'b'.repeat(64), reportVerified: true, blockerCount: 2,
          blockerCodes: ['missing_build_inputs', 'missing_scope_verdicts'], missingCount: 5,
          missing: ['build', 'tests', 'help.coverage', 'performance', 'scopeVerdicts'],
          issueCount: 1, limitationCount: 1,
          qualification: { present: true, elapsedDays: 0, requiredDays: 14, met: false },
          defects: { present: true, source: 'qualification', recordsReported: 1, open: { critical: 0, high: 1, medium: 0, low: 0 }, closed: { critical: 0, high: 0, medium: 0, low: 0 }, unknownSeverity: 0, unknownStatus: 0, complete: true },
        },
      },
      verificationDossier: {
        wired: true, status: 'blocked', statusReasons: ['verification_dossier_no_go'],
        source: { key: 'v7.qualification.dossier.v1', schema: 'shall.v7QualificationDossierInput.v1', statePresent: true, inputDigest: 'c'.repeat(64), inputIntegrityVerified: true },
        corruptionReason: null, evaluationErrorCode: null, reportStatus: 'blocked', verdict: 'NO-GO', report: null,
      },
      permissionRehearsal: {
        wired: true, status: 'blocked', statusReasons: ['permission_rehearsal_pending'],
        source: { key: 'v7.qualification.permissionRehearsal.v1', schema: 'shall.v7QualificationPermissionRehearsalInput.v1', statePresent: true, inputDigest: 'f'.repeat(64), inputIntegrityVerified: true },
        corruptionReason: null, evaluationErrorCode: null, reportStatus: 'pending', verdict: 'pending',
        report: {
          schema: 'shall.permissionRehearsal.report.v1', version: 1, matrixSchema: 'shall.permissionRehearsal.matrix.v1',
          planDigest: '9'.repeat(64), digest: '8'.repeat(64), reportVerified: true, evaluatedAt: '2026-12-23T09:00:00.000Z',
          verdict: 'pending', ok: false, criticalFailure: false, scenarioCount: 68,
          summary: { total: 68, passed: 0, failed: 0, pending: 68, blocked: 0, criticalTotal: 68, criticalPassed: 0, criticalFailed: 0, criticalPending: 68, criticalBlocked: 0, liveTestsPending: 68, liveTestsBlocked: 0 },
          failureCount: 0, failureCodes: [], pendingCount: 68, pendingCodes: ['live_test_pending'],
          liveTests: { pendingCount: 68, blockedCount: 0, pendingScenarioIds: [], blockedScenarioIds: [] },
        },
      },
      faultLab: {
        wired: true, status: 'blocked', statusReasons: ['fault_lab_failed'],
        source: { key: 'v7.qualification.faultLab.v1', schema: 'shall.v7QualificationFaultLabInput.v1', statePresent: true, inputDigest: '7'.repeat(64), inputIntegrityVerified: true },
        corruptionReason: null, evaluationErrorCode: null, reportStatus: 'fail', verdict: 'fail',
        report: {
          schema: 'shall.faultLab.report.v1', version: 1, planDigest: '6'.repeat(64), digest: '5'.repeat(64),
          reportVerified: true, predeclaredAt: '2026-12-23T08:59:00.000Z', evaluatedAt: '2026-12-23T09:00:00.000Z',
          verdict: 'fail', coverageComplete: true, catalogScenarios: 9, catalogInvariants: 9, catalogCriteria: 31,
          catalogCriticalCriteria: 31, scenarioCount: 9, criterionCount: 31, invariantCount: 9, criticalCriteriaCount: 31,
          counts: { scenarios: 9, scenariosPassed: 8, scenariosFailed: 1, scenariosBlocked: 0, criteria: 31, criteriaPassed: 30, criteriaFailed: 1, criteriaMissing: 0, criteriaBlocked: 0, criticalCriteria: 31, observations: 31, negativeControls: 31, negativeControlsRequired: 31, negativeControlsDetected: 31, negativeControlsMissing: 0, negativeControlsMissed: 0 },
          blockerCount: 1, blockerCodes: ['faultLab/invariant-violated'], retestPathCount: 1, retestCodes: ['faultLab/invariant-violated'],
        },
        coverageComplete: true, catalogScenarios: 9, catalogInvariants: 9, catalogCriteria: 31, catalogCriticalCriteria: 31,
        scenarioCount: 9, criterionCount: 31, invariantCount: 9, criticalCriteriaCount: 31,
        missingCatalogScenarioCount: 0, missingCatalogCriterionCount: 0, missingCatalogInvariantCount: 0,
        unexpectedScenarioCount: 0, duplicateScenarioCount: 0, unexpectedCriterionCount: 0, duplicateCriterionCount: 0,
      },
      lifecycleRuns: [{
        runId: 'lr_w564_fixture', evaluatedAt: '2026-12-23T09:00:00.000Z', verdict: 'blocked', gateVerdict: null,
        lifecycleStatus: 'plan', planRevision: 1, planDigest: 'a'.repeat(64), criterionCount: 1,
        deliveryVerified: false, negativeControlCount: 0, blockerCount: 6,
        blockerCodes: ['dispatch_event_missing', 'negative_control_required'],
        blockerSeverityCounts: { blocker: 6, high: 0, medium: 0, low: 0 },
        missingFactsCount: 1, missingFacts: ['negativeControls:lifecycle:task-impl:crit-tests'],
        reportDigest: null, reportSchema: null, reviewOutcomeCount: 0, scoring: null,
      }],
      cores: [
        { id: 'evidenceGate', wired: true, status: 'blocked', via: 'lifecycleEvidenceAdapter.evaluateLifecycleEvidenceGate',
          schema: 'shall.evidenceGate.report.v1', version: 1, sizes: { domains: 10, bindingFields: 7, verdicts: ['pass', 'blocked'] },
          evaluatedRunCount: 1, passingRunCount: 0, blockedRunCount: 1, note: 'Evaluated for every persisted lifecycle run in this report.' },
        { id: 'verificationDossier', wired: true, status: 'blocked', via: 'evaluateVerificationDossier',
          schema: 'shall.verificationDossier.report.v1', version: 1, sizes: { areas: 10, verdicts: ['NO-GO', 'LIMITED', 'GO'] },
          statusReasons: ['verification_dossier_no_go'], reportStatus: 'blocked', verdict: 'NO-GO',
          inputDigest: 'c'.repeat(64), planDigest: 'd'.repeat(64), reportDigest: 'e'.repeat(64),
          blockerCount: 2, pendingCount: 1, counts: null, corruptionReason: null, evaluationErrorCode: null,
          note: 'Evaluated from the verified persisted v7 qualification dossier input bundle through the pure evaluateVerificationDossier.' },
        { id: 'ownerReadinessReport', wired: true, status: 'blocked', via: 'composeOwnerReadinessReport', sizes: { capabilities: 16 }, statusReasons: ['owner_readiness_no_go'], verdict: 'NO-GO', reportDigest: 'b'.repeat(64), planCount: 1, qualificationDays: 0, defectRecordCount: 1, corruptionReason: null, note: 'Composed from the verified persisted v7.1 qualification state.' },
        { id: 'permissionRehearsal', wired: true, status: 'blocked', via: 'evaluatePermissionRehearsal',
          schema: 'shall.permissionRehearsal.report.v1', version: 1,
          sizes: { scenarios: 68, verdicts: ['pass', 'fail', 'pending', 'blocked'] },
          statusReasons: ['permission_rehearsal_pending'], reportStatus: 'pending', verdict: 'pending',
          inputDigest: 'f'.repeat(64), planDigest: '9'.repeat(64), reportDigest: '8'.repeat(64),
          counts: { total: 68, passed: 0, failed: 0, pending: 68, blocked: 0, criticalTotal: 68, criticalPassed: 0, criticalFailed: 0, criticalPending: 68, criticalBlocked: 0, liveTestsPending: 68, liveTestsBlocked: 0 },
          failureCount: 0, pendingCount: 68, failureCodes: [], pendingCodes: ['live_test_pending'],
          corruptionReason: null, evaluationErrorCode: null,
          note: 'Evaluated from the verified persisted v7 qualification permission rehearsal input bundle through the pure evaluatePermissionRehearsal.' },
        { id: 'faultLab', wired: true, status: 'blocked', via: 'evaluateFaultLabRun',
          schema: 'shall.faultLab.report.v1', version: 1,
          sizes: { scenarios: 9, invariants: 9, criticalCriteria: 31 },
          statusReasons: ['fault_lab_failed'], reportStatus: 'fail', verdict: 'fail',
          inputDigest: '7'.repeat(64), planDigest: '6'.repeat(64), reportDigest: '5'.repeat(64),
          counts: { scenarios: 9, scenariosPassed: 8, scenariosFailed: 1, scenariosBlocked: 0, criteria: 31, criteriaPassed: 30, criteriaFailed: 1, criteriaMissing: 0, criteriaBlocked: 0, criticalCriteria: 31, observations: 31, negativeControls: 31, negativeControlsRequired: 31, negativeControlsDetected: 31, negativeControlsMissing: 0, negativeControlsMissed: 0 },
          blockerCount: 1, blockerCodes: ['faultLab/invariant-violated'],
          catalogScenarios: 9, catalogInvariants: 9, catalogCriteria: 31, catalogCriticalCriteria: 31,
          scenarioCount: 9, criterionCount: 31, invariantCount: 9, criticalCriteriaCount: 31, coverageComplete: true,
          missingCatalogScenarioCount: 0, missingCatalogCriterionCount: 0, missingCatalogInvariantCount: 0,
          unexpectedScenarioCount: 0, duplicateScenarioCount: 0, unexpectedCriterionCount: 0, duplicateCriterionCount: 0,
          corruptionReason: null, evaluationErrorCode: null,
          note: 'Evaluated from the verified persisted v7 qualification fault lab input bundle through the pure evaluateFaultLabRun.' },
      ],
      gaps: [
        'verificationDossier: wired only when the verified persisted dossier input bundle exists at v7.qualification.dossier.v1; there is no producer route or UI for that row yet.',
        'ownerReadinessReport: wired only when a verified persisted v7.1 qualification state with at least one plan exists; missing inputs stay missing and the report is NO-GO or LIMITED.',
        'permissionRehearsal: wired only when the verified persisted permission rehearsal input bundle exists at v7.qualification.permissionRehearsal.v1; there is no producer route or UI for that row yet.',
        'faultLab: wired only when the verified persisted fault lab input bundle exists at v7.qualification.faultLab.v1; there is no producer route or UI for that row yet.',
        'evidenceGate: wired through lifecycleEvidenceAdapter for persisted lifecycle runs only.',
      ],
      limitations: ['Read-only: evaluates persisted lifecycle records and never writes.'],
      provenance: { schema: 'shall.v7QualificationEvidence.provenance.v1', requestReads: [] },
    },
  };
  const passEvidence = JSON.parse(JSON.stringify(blockedEvidence));
  passEvidence.evidence.status = 'pass';
  passEvidence.evidence.statusReasons = [];
  passEvidence.evidence.summary = { lifecycleRunCount: 1, evaluatedRunCount: 1, omittedRunCount: 0, passingRunCount: 1, blockedRunCount: 0 };
  passEvidence.evidence.lifecycleRuns[0] = {
    ...passEvidence.evidence.lifecycleRuns[0], verdict: 'pass', blockerCount: 0, blockerCodes: [],
    blockerSeverityCounts: { blocker: 0, high: 0, medium: 0, low: 0 }, missingFactsCount: 0, missingFacts: [],
  };
  passEvidence.evidence.ownerReadiness = {
    ...passEvidence.evidence.ownerReadiness, status: 'pass', statusReasons: [], verdict: 'GO',
    report: {
      ...passEvidence.evidence.ownerReadiness.report, verdict: 'GO', reportStatus: 'pass',
      blockerCount: 0, blockerCodes: [], missingCount: 0, missing: [], issueCount: 0, limitationCount: 0,
    },
  };
  passEvidence.evidence.verificationDossier = {
    ...passEvidence.evidence.verificationDossier, status: 'pass', statusReasons: [], reportStatus: 'pass', verdict: 'GO',
  };
  passEvidence.evidence.permissionRehearsal = {
    ...passEvidence.evidence.permissionRehearsal, status: 'pass', statusReasons: [], reportStatus: 'pass', verdict: 'pass',
    report: {
      ...passEvidence.evidence.permissionRehearsal.report, verdict: 'pass', ok: true,
      summary: { ...passEvidence.evidence.permissionRehearsal.report.summary, total: 68, passed: 68, pending: 0, criticalPassed: 68, criticalPending: 0, liveTestsPending: 0 },
      pendingCount: 0, pendingCodes: [],
      liveTests: { pendingCount: 0, blockedCount: 0, pendingScenarioIds: [], blockedScenarioIds: [] },
    },
  };
  passEvidence.evidence.faultLab = {
    ...passEvidence.evidence.faultLab, status: 'pass', statusReasons: [], reportStatus: 'pass', verdict: 'pass',
    report: {
      ...passEvidence.evidence.faultLab.report, verdict: 'pass',
      counts: {
        ...passEvidence.evidence.faultLab.report.counts,
        scenariosPassed: 9, scenariosFailed: 0, criteriaPassed: 31, criteriaFailed: 0,
      },
      blockerCount: 0, blockerCodes: [], retestPathCount: 0, retestCodes: [],
    },
  };
  passEvidence.evidence.cores = passEvidence.evidence.cores.map((core) => {
    if (core.id === 'faultLab') return { ...core, status: 'pass', statusReasons: [], reportStatus: 'pass', verdict: 'pass' };
    if (core.id === 'evidenceGate') return { ...core, status: 'pass', passingRunCount: 1, blockedRunCount: 0 };
    if (core.id === 'verificationDossier') return { ...core, status: 'pass', statusReasons: [], reportStatus: 'pass', verdict: 'GO' };
    if (core.id === 'permissionRehearsal') return { ...core, status: 'pass', statusReasons: [], reportStatus: 'pass', verdict: 'pass' };
    return { ...core, status: 'pass', statusReasons: [], verdict: 'GO' };
  });
  const noDossierEvidence = JSON.parse(JSON.stringify(blockedEvidence));
  noDossierEvidence.evidence.statusReasons = [
    'fault_lab_failed', 'lifecycle_evidence_blocked', 'owner_readiness_no_go', 'permission_rehearsal_pending',
  ];
  noDossierEvidence.evidence.verificationDossier = {
    wired: false, status: 'not_run', statusReasons: ['no_verification_dossier_input'],
    source: { key: 'v7.qualification.dossier.v1', schema: 'shall.v7QualificationDossierInput.v1', statePresent: false, inputDigest: null, inputIntegrityVerified: false },
    corruptionReason: null, evaluationErrorCode: null, reportStatus: null, verdict: null, report: null,
  };
  noDossierEvidence.evidence.cores = noDossierEvidence.evidence.cores.map((core) => core.id === 'verificationDossier' ? {
    ...core, wired: false, status: 'not_run', statusReasons: ['no_verification_dossier_input'], reportStatus: null, verdict: null,
    inputDigest: null, planDigest: null, reportDigest: null, blockerCount: null, pendingCount: null, counts: null,
    note: 'No persisted dossier input bundle exists at v7.qualification.dossier.v1, so no dossier report is composed (not_run, not wired).',
  } : core);
  server.respond = (ctx) => {
    if (ctx.method === 'GET' && ctx.pathname === '/api/v1/v7/qualification/evidence') {
      server.requests.push(`GET ${ctx.pathname}`);
      if (evidenceMode === 'error') return ctx.jsonResponse({ error: 'restricted to the instance owner', code: 'authz/route-not-wired' }, 403);
      if (evidenceMode === 'invalid') {
        return ctx.jsonResponse({ schema: 'shall.v7QualificationEvidenceRoute.response.v1', readOnly: true, autoApply: false,
          evidence: { schema: 'shall.v7QualificationEvidence.v1', status: 'PASSED', lifecycleRuns: [], cores: [], summary: {} } });
      }
      if (evidenceMode === 'pass') return ctx.jsonResponse(passEvidence);
      if (evidenceMode === 'no_dossier') return ctx.jsonResponse(noDossierEvidence);
      if (evidenceMode === 'not_run') {
        const emptyEvidence = JSON.parse(JSON.stringify(noDossierEvidence));
        emptyEvidence.evidence.status = 'not_run';
        emptyEvidence.evidence.statusReasons = [
          'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans',
          'no_verification_dossier_input',
        ];
        emptyEvidence.evidence.summary = { lifecycleRunCount: 0, evaluatedRunCount: 0, omittedRunCount: 0, passingRunCount: 0, blockedRunCount: 0 };
        emptyEvidence.evidence.lifecycleRuns = [];
        emptyEvidence.evidence.ownerReadiness = {
          wired: false, status: 'not_run', statusReasons: ['no_qualification_plans'],
          source: { key: 'v7.qualification.state.v1', schema: 'shall.v7QualificationRuntime.state.v1', statePresent: false, planCount: 0 },
          corruptionReason: null, verdict: null, qualificationDays: null, defectRecordCount: null, report: null,
        };
        emptyEvidence.evidence.permissionRehearsal = {
          wired: false, status: 'not_run', statusReasons: ['no_permission_rehearsal_input'],
          source: { key: 'v7.qualification.permissionRehearsal.v1', schema: 'shall.v7QualificationPermissionRehearsalInput.v1', statePresent: false, inputDigest: null, inputIntegrityVerified: false },
          corruptionReason: null, evaluationErrorCode: null, reportStatus: null, verdict: null, report: null,
        };
        emptyEvidence.evidence.faultLab = {
          wired: false, status: 'not_run', statusReasons: ['no_fault_lab_input'],
          source: { key: 'v7.qualification.faultLab.v1', schema: 'shall.v7QualificationFaultLabInput.v1', statePresent: false, inputDigest: null, inputIntegrityVerified: false },
          corruptionReason: null, evaluationErrorCode: null, reportStatus: null, verdict: null, report: null,
          coverageComplete: null, catalogScenarios: 9, catalogInvariants: 9, catalogCriteria: 31, catalogCriticalCriteria: 31,
          scenarioCount: null, criterionCount: null, invariantCount: null, criticalCriteriaCount: null,
          missingCatalogScenarioCount: null, missingCatalogCriterionCount: null, missingCatalogInvariantCount: null,
          unexpectedScenarioCount: null, duplicateScenarioCount: null, unexpectedCriterionCount: null, duplicateCriterionCount: null,
        };
        emptyEvidence.evidence.cores = emptyEvidence.evidence.cores.map((core) => {
          if (core.id === 'evidenceGate') return { ...core, wired: false, status: 'not_run', evaluatedRunCount: 0, passingRunCount: 0, blockedRunCount: 0, note: 'The adapter is wired to persisted lifecycle runs, but this store has no evaluated run; zero runs were evaluated (not_run).' };
          if (core.id === 'ownerReadinessReport') return { ...core, wired: false, status: 'not_run', statusReasons: ['no_qualification_plans'], verdict: null, reportDigest: null, planCount: 0, qualificationDays: null, defectRecordCount: null };
          if (core.id === 'permissionRehearsal') return {
            ...core, wired: false, status: 'not_run', statusReasons: ['no_permission_rehearsal_input'],
            reportStatus: null, verdict: null, inputDigest: null, planDigest: null, reportDigest: null,
            counts: null, failureCount: null, pendingCount: null, failureCodes: [], pendingCodes: [],
            note: 'No persisted permission rehearsal input bundle exists at v7.qualification.permissionRehearsal.v1, so no permission rehearsal report is composed (not_run, not wired).',
          };
          if (core.id === 'faultLab') return {
            ...core, wired: false, status: 'not_run', statusReasons: ['no_fault_lab_input'],
            reportStatus: null, verdict: null, inputDigest: null, planDigest: null, reportDigest: null,
            counts: null, blockerCount: null, blockerCodes: [], coverageComplete: false,
            scenarioCount: null, criterionCount: null, invariantCount: null, criticalCriteriaCount: null,
            note: 'No persisted fault lab input bundle exists at v7.qualification.faultLab.v1, so no fault lab report is composed (not_run, not wired).',
          };
          return core;
        });
        return ctx.jsonResponse(emptyEvidence);
      }
      return ctx.jsonResponse(blockedEvidence);
    }
    return baseRespond(ctx);
  };

  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await bootQualification(h);
  const evidenceFetches = () => h.fetchDetails.filter((d) => {
    try { return new URL(d.raw, 'http://127.0.0.1:3995').pathname === '/api/v1/v7/qualification/evidence'; } catch { return false; }
  });

  let html = paintV7Body(h);
  assert.ok(html.includes('data-v7qe-refresh'), 'the evidence control is rendered');
  assert.ok(html.includes('data-v7qe-empty="1"'));
  assert.equal(evidenceFetches().length, 0, 'evidence is NOT loaded on demand until the owner clicks');
  assert.equal(h.api.settingsV7Ui.qualificationEvidence, null);

  clickView(h, { v7qeRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.qualificationEvidence && !h.api.settingsV7Ui.qualificationEvidenceLoading, 'evidence loads');
  const calls = evidenceFetches();
  assert.equal(calls.length, 1, 'one on-demand evidence GET');
  assert.equal(calls[0].method, 'GET');
  assert.equal(new URL(calls[0].raw, 'http://127.0.0.1:3995').search, '', 'the evidence request carries no query string');
  assert.equal(h.api.settingsV7Ui.qualification, null, 'the evidence read never triggers the qualification loader');
  assert.equal(h.api.settingsV7Ui.qualificationEvidence.status, 'blocked');

  html = paintV7Body(h);
  assert.ok(html.includes('data-v7qe-view="1"'));
  assert.ok(html.includes('data-v7qe-status="blocked"'));
  assert.ok(html.includes('Evidence gate status: Blocked'));
  assert.ok(html.includes('data-v7qe-core="evidenceGate"') && html.includes('data-v7qe-core="faultLab"'));
  assert.ok(html.includes('not wired'));
  assert.ok(html.includes('not_run'));
  assert.ok(html.includes('data-v7qe-run="lr_w564_fixture"'));
  assert.ok(html.includes('negativeControls:lifecycle:task-impl:crit-tests'));
  assert.ok(html.includes('not a QA-01 / R04 / R05 / R07 pass'));
  // SW-627 / SW-625 second slice: the copy is data-driven and the API's
  // ownerReadiness summary/verdict is displayed without inventing inputs.
  assert.ok(html.includes('data-v7qo-view="1"'), 'ownerReadiness summary block is displayed');
  assert.ok(html.includes('data-v7qo-wired="true"'), 'ownerReadiness wired state is read from the response');
  assert.ok(html.includes('data-v7qo-status="blocked"'), 'ownerReadiness status is displayed');
  assert.ok(html.includes('data-v7qo-verdict="NO-GO"'), 'ownerReadiness verdict is displayed');
  assert.ok(html.includes('Owner readiness: NO-GO (report verified).'));
  assert.ok(html.includes('reasons owner_readiness_no_go'));
  assert.ok(html.includes('blockers 2'));
  assert.ok(html.includes('missing mandatory inputs 5'));
  assert.ok(html.includes('missing build, tests, help.coverage, performance, scopeVerdicts'));
  assert.ok(html.includes('The server reported the composed report as verified.'));
  assert.ok(html.includes('wired — evidenceGate (blocked), verificationDossier (blocked), ownerReadinessReport (blocked), permissionRehearsal (blocked), faultLab (blocked)'));
  assert.equal(html.includes('not wired or not evaluated'), false, 'all five cores are wired in this response');
  assert.equal(html.includes('lifecycle evidence gate only'), false, 'the stale lifecycle-only pass label is gone');
  assert.equal(html.includes('only the lifecycleEvidenceAdapter → evidenceGate path is wired'), false, 'the stale hardcoded first-slice copy is gone');
  assert.equal(html.includes('other four pure cores are reported not wired'), false, 'the stale note copy is gone');
  // W652: the intro and honesty note name all five wired cores and the
  // absent-dossier / absent-rehearsal truth without turning wiring into a
  // qualification claim.
  assert.ok(html.includes('evidenceGate via lifecycleEvidenceAdapter over persisted lifecycle runs'), 'intro names the evidenceGate wiring');
  assert.ok(html.includes('ownerReadinessReport over verified persisted qualification state'), 'intro names the ownerReadinessReport wiring');
  assert.ok(html.includes('verificationDossier over the persisted v7.qualification.dossier.v1 bundle'), 'intro names the verificationDossier wiring');
  assert.ok(html.includes('an absent bundle is not_run / not wired in that response'), 'intro names the absent-dossier truth');
  assert.ok(html.includes('permissionRehearsal over the persisted v7.qualification.permissionRehearsal.v1 bundle'), 'intro names the permissionRehearsal wiring');
  assert.equal(html.includes('faultLab remains unwired'), false, 'no pure core is left unwired');
  assert.ok(html.includes('faultLab over the persisted v7.qualification.faultLab.v1 bundle'), 'intro names the faultLab wiring');
  assert.ok(html.includes('a pass requires all five wired cores to be evaluated and pass'), 'intro states the four-core pass rule');
  assert.ok(html.includes('never a QA-01 / R04 / R05 / R07 pass or a release qualification'), 'intro keeps the no-qualification honesty');
  assert.ok(html.includes('verificationDossier is wired only when a verified persisted v7.qualification.dossier.v1 bundle is present — an absent bundle is not_run / not wired in that response'));
  assert.ok(html.includes('there is no producer route or UI for that row yet'));
  assert.ok(html.includes('Owner readiness NO-GO / LIMITED, dossier NO-GO / LIMITED, permissionRehearsal fail / pending / blocked and faultLab fail / incomplete coverage are never a release qualification.'));
  assert.ok(html.includes('class="v7-alert" role="note" data-v7qo-view="1"'), 'ownerReadiness is a non-alert read-only note');
  // Data-driven flip: when the response reports ownerReadinessReport unwired,
  // the copy follows the response instead of staying hardcoded to the old slice.
  const savedCores = JSON.parse(JSON.stringify(h.api.settingsV7Ui.qualificationEvidence.cores));
  h.api.settingsV7Ui.qualificationEvidence.cores = savedCores.map((core) => core.id === 'ownerReadinessReport' ? { ...core, wired: false, status: 'not_run' } : core);
  html = paintV7Body(h);
  assert.ok(html.includes('not wired or not evaluated — ownerReadinessReport (not_run)'));
  assert.equal(html.includes('wired — evidenceGate (blocked), verificationDossier (blocked), ownerReadinessReport (blocked), permissionRehearsal (blocked), faultLab (blocked)'), false);
  h.api.settingsV7Ui.qualificationEvidence.cores = savedCores;
  html = paintV7Body(h);
  assert.ok(html.includes('wired — evidenceGate (blocked), verificationDossier (blocked), ownerReadinessReport (blocked), permissionRehearsal (blocked), faultLab (blocked)'));
  assert.equal(html.includes('"schema":'), false, 'no raw developer JSON dump in the DOM');
  assert.equal(html.includes('data-v7q-view="1"'), false, 'qualification view stays unloaded');

  // Invalid payload: no view painted, error text visible, state cleared.
  evidenceMode = 'invalid';
  clickView(h, { v7qeRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.qualificationEvidenceError && !h.api.settingsV7Ui.qualificationEvidenceLoading, 'invalid payload error');
  assert.equal(h.api.settingsV7Ui.qualificationEvidence, null, 'a dishonest status word is never painted');
  html = paintV7Body(h);
  assert.equal(html.includes('data-v7qe-view="1"'), false);
  assert.ok(html.includes('data-v7qe-error="1"'));

  // HTTP error: fail closed, no stale view.
  evidenceMode = 'error';
  assert.equal(await h.api.loadSettingsV7QualificationEvidence(), false);
  assert.equal(h.api.settingsV7Ui.qualificationEvidence, null);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7qe-error="1"'));

  // Honest not_run (zero persisted runs).
  evidenceMode = 'not_run';
  assert.equal(await h.api.loadSettingsV7QualificationEvidence(), true);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7qe-status="not_run"'));
  assert.ok(html.includes('Evidence gate status: Not run'));
  assert.ok(html.includes('data-v7qe-no-runs="1"'));
  assert.ok(html.includes('status is not_run, never pass'));
  assert.ok(html.includes('not wired or not evaluated — evidenceGate (not_run), verificationDossier (not_run), ownerReadinessReport (not_run), permissionRehearsal (not_run), faultLab (not_run)'));
  assert.ok(html.includes('faultLab over the persisted v7.qualification.faultLab.v1 bundle'));

  // W652: a pass label is data-driven from the response's five wired cores.
  // Only all five evaluated/pass paints "all five wired cores ... passed".
  evidenceMode = 'pass';
  assert.equal(await h.api.loadSettingsV7QualificationEvidence(), true);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7qe-status="pass"'));
  assert.ok(html.includes('Evidence gate status: Passed — all five wired cores evaluated and passed'));
  assert.equal(html.includes('lifecycle evidence gate only'), false, 'a pass never says lifecycle only');
  assert.ok(html.includes('wired — evidenceGate (pass), verificationDossier (pass), ownerReadinessReport (pass), permissionRehearsal (pass), faultLab (pass)'));
  assert.equal(html.includes('not wired or not evaluated'), false, 'all five cores are wired and passing');
  const passCores = JSON.parse(JSON.stringify(h.api.settingsV7Ui.qualificationEvidence.cores));
  h.api.settingsV7Ui.qualificationEvidence.cores = passCores.map((core) => core.id === 'verificationDossier' ? { ...core, status: 'blocked' } : core);
  html = paintV7Body(h);
  assert.ok(html.includes('Not a qualification pass — response status pass without all five wired cores evaluated/pass'));
  assert.equal(html.includes('Passed — all five wired cores evaluated and passed'), false);
  h.api.settingsV7Ui.qualificationEvidence.cores = passCores;
  html = paintV7Body(h);
  assert.ok(html.includes('Passed — all five wired cores evaluated and passed'));
  // The permissionRehearsal core is required by the data-driven pass check too.
  h.api.settingsV7Ui.qualificationEvidence.cores = passCores.map((core) => (
    core.id === 'permissionRehearsal' ? { ...core, status: 'blocked' } : core
  ));
  html = paintV7Body(h);
  assert.ok(html.includes('Not a qualification pass — response status pass without all five wired cores evaluated/pass'));
  assert.equal(html.includes('Passed — all five wired cores evaluated and passed'), false);
  h.api.settingsV7Ui.qualificationEvidence.cores = passCores;
  // The newly wired fifth core faultLab is required by the data-driven pass check too.
  h.api.settingsV7Ui.qualificationEvidence.cores = passCores.map((core) => (
    core.id === 'faultLab' ? { ...core, status: 'blocked' } : core
  ));
  html = paintV7Body(h);
  assert.ok(html.includes('Not a qualification pass — response status pass without all five wired cores evaluated/pass'));
  assert.equal(html.includes('Passed — all five wired cores evaluated and passed'), false);
  h.api.settingsV7Ui.qualificationEvidence.cores = passCores;

  // Absent persisted dossier bundle = not_run / not wired in that response;
  // the copy still names the five wired cores.
  evidenceMode = 'no_dossier';
  assert.equal(await h.api.loadSettingsV7QualificationEvidence(), true);
  html = paintV7Body(h);
  assert.ok(html.includes('data-v7qe-status="blocked"'));
  assert.ok(html.includes('wired — evidenceGate (blocked), ownerReadinessReport (blocked), permissionRehearsal (blocked), faultLab (blocked)'));
  assert.ok(html.includes('not wired or not evaluated — verificationDossier (not_run)'));
  assert.ok(html.includes('verificationDossier is wired only when a verified persisted v7.qualification.dossier.v1 bundle is present — an absent bundle is not_run / not wired in that response'));
  assert.ok(html.includes('faultLab is wired only when a verified persisted v7.qualification.faultLab.v1 bundle is present — an absent bundle is not_run / not wired in that response'));

  // Non-owner: no evidence request is sent and no state is kept.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: false };
  const before = evidenceFetches().length;
  assert.equal(await h.api.loadSettingsV7QualificationEvidence(), false);
  assert.equal(evidenceFetches().length, before, 'non-owner sends zero evidence requests');
  assert.equal(h.api.settingsV7Ui.qualificationEvidence, null);
});
