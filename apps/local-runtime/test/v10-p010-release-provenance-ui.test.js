// V7.1 P0-10 / G1 (SW-439 / H04 / H05) — owner-only Release Provenance UI tests.
//
// Runs the REAL v3-client.js / v3-style.css source in a Node VM with a mocked
// fetch boundary that speaks the REAL release-provenance route payload shape
// (a source checkout: status Unknown, verified:false). The opt-in live
// Chromium proof at the bottom starts a real temp runtime (temp SQLite through
// all migrations, temp dataDir, loopback test IdP) and asserts owner/non-owner,
// on-demand GET, fail-closed 503 and the rendered source-checkout verdict.
//
// Nothing here claims a release is qualified: the UI is a read-only consumer of
// the owner route and never supplies a runtime path, clock or evaluator option.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import * as settingsRegistry from '../src/settingsRegistry.js';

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
    'V7_RELEASE_RUNTIME_KINDS', 'V7_RELEASE_STATUSES', 'v7ReleaseClearState', 'v7CheckedReleasePayload',
    'v7ReleaseStatusBadge', 'v7ReleaseHonestyText', 'v7ReleaseMissingHtml', 'v7ReleaseCheckHtml',
    'v7ReleaseViewHtml', 'v7ReleaseSectionHtml', 'loadSettingsV7Release', 'refreshSettingsV7Release',
    'openSettingsV7ReleaseFromAbout',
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

const RELEASE_PATH = '/api/v1/v7/release/provenance';
const T_CAPTURED = '2026-12-23T09:00:00.000Z';
const T_EVALUATED = '2026-12-23T09:00:00.120Z';

function fixtureCheck(id, label, status, ok, reasonCode, reason, remedyCode, remedyMessage, findings = []) {
  return {
    id, label, status, ok, reasonCode, reason,
    remedy: remedyCode ? { code: remedyCode, message: remedyMessage } : null,
    findings,
  };
}
// The exact shape the real route returns for a source checkout (observed on
// this base through the real createApp): status Unknown / verified:false,
// one Verified check (database migration consistency only), no contradictions.
function sourceCheckoutRelease() {
  const checks = [
    fixtureCheck('observations', 'Fresh installed, running, available and tested records', 'Unknown', false,
      'observation_missing', 'No installed record was supplied.',
      'observation_missing', 'Capture the installed candidate identity, channel placement, source state and observedAt; do not infer it from another record.',
      [
        { code: 'observation_missing', status: 'Unknown', message: 'No installed record was supplied.', role: 'installed' },
        { code: 'observation_missing', status: 'Unknown', message: 'No available record was supplied.', role: 'available' },
        { code: 'observation_missing', status: 'Unknown', message: 'No tested record was supplied.', role: 'tested' },
      ]),
    fixtureCheck('identity', 'Exact candidate identity (installed, running, tested, receipt)', 'Unknown', false,
      'candidate_incomplete', 'running candidate is missing or has invalid identity field(s): build, commit, channel, artifactSha256, packageManifest.sha256, effectiveFlags, signing.',
      'candidate_incomplete', 'Supply complete attested running identity fields (full commit SHA, artifact and manifest SHA-256, database migration, effective flags, signing state).',
      [{
        code: 'candidate_incomplete', status: 'Unknown', role: 'running',
        message: 'running candidate is missing or has invalid identity field(s): build, commit, channel, artifactSha256, packageManifest.sha256, effectiveFlags, signing.',
        fields: ['build', 'commit', 'channel', 'artifactSha256', 'packageManifest.sha256', 'effectiveFlags', 'signing'],
      }]),
    fixtureCheck('testReceipt', 'Fresh passed test receipt for the exact candidate', 'Unknown', false,
      'test_receipt_missing', 'No test receipt was supplied.',
      'test_receipt_missing', 'Run the exact installed candidate through its qualified tests and supply the passed receipt (id, testedAt, outcome, candidate).',
      [{ code: 'test_receipt_missing', status: 'Unknown', message: 'No test receipt was supplied.' }]),
    fixtureCheck('channelIsolation', 'Stable/Development bundle, profile, port and executable isolation', 'Unknown', false,
      'placement_incomplete', 'running channel placement is incomplete: bundleId, profileName, port, executablePath.',
      'placement_incomplete', 'Attest running bundleId, profileName, port, executablePath so its channel bundle, profile and port can be checked.',
      [{ code: 'placement_incomplete', status: 'Unknown', role: 'running', message: 'running channel placement is incomplete: bundleId, profileName, port, executablePath.', fields: ['bundleId', 'profileName', 'port', 'executablePath'] }]),
    fixtureCheck('database', 'Database migration matches the installed and tested candidate', 'Verified', true,
      null, 'Installed, running and tested candidates use the same database migration version.', null, '', []),
    fixtureCheck('source', 'Clean committed source (no dirty tree or patches)', 'Unknown', false,
      'source_state_unknown', 'running source cleanliness is unknown.',
      'source_state_unknown', 'Attest running.source.dirty (false for a clean build) before treating this candidate as verified.',
      [{ code: 'source_state_unknown', status: 'Unknown', role: 'running', message: 'running source cleanliness is unknown.' }]),
    fixtureCheck('signing', 'Developer ID signature verified and notarized', 'Unknown', false,
      'signing_state_unknown', 'installed signing state is not attested.',
      'signing_state_unknown', 'Attest installed signature kind, signature verification, Developer ID and notarization before claiming release provenance.',
      [{ code: 'signing_state_unknown', status: 'Unknown', role: 'installed', message: 'installed signing state is not attested.' }]),
    fixtureCheck('update', 'Safe update / migration / downgrade compatibility', 'Unknown', false,
      'available_missing', 'No available candidate record was supplied.',
      'available_missing', 'Read the available release candidate from the update channel; do not infer availability from the installed build.',
      [{ code: 'available_missing', status: 'Unknown', message: 'No available candidate record was supplied.' }]),
  ];
  const remedies = checks.filter((check) => check.status !== 'Verified' && check.remedy)
    .map((check) => ({ checkId: check.id, code: check.remedy.code, message: check.remedy.message }));
  return {
    schema: 'shall.releaseProvenanceRoute.v1',
    version: 1,
    readOnly: true,
    runtimeKind: 'source-checkout',
    capturedAt: T_CAPTURED,
    evaluatedAt: T_EVALUATED,
    status: 'Unknown',
    verified: false,
    contradictions: [],
    missing: {
      records: ['installed', 'available', 'tested', 'testReceipt'],
      fields: { running: ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'effectiveFlags', 'signing'] },
    },
    report: {
      schema: 'shall.releaseProvenance.report.v1',
      version: 1,
      evaluatedAt: T_EVALUATED,
      status: 'Unknown',
      verified: false,
      exactCandidateMatch: false,
      testReceiptVerified: false,
      checks,
      remedies,
    },
    limitations: [
      'A source checkout has no installed packaged candidate: it is reported as runtimeKind source-checkout. Missing build/commit/channel/artifact/manifest/signing values stay missing and the evaluator reports Unknown or Blocked, never Verified.',
      'Read-only collector: no writes, network requests, process inspection, git/codesign/notarytool/Gatekeeper calls, migrations or updates.',
    ],
  };
}
// Synthetic badge-logic fixture only (never used as evidence that a real
// package is qualified). A packaged payload is the only kind that may carry a
// Verified status, and only when verified:true accompanies it.
function packagedVerifiedFixture() {
  const base = sourceCheckoutRelease();
  return {
    ...base,
    runtimeKind: 'packaged', status: 'Verified', verified: true,
    missing: { records: [], fields: {} },
    report: {
      ...base.report, status: 'Verified', verified: true, exactCandidateMatch: true, testReceiptVerified: true,
      remedies: [],
      checks: base.report.checks.map((check) => ({
        ...check, status: 'Verified', ok: true, reasonCode: null, remedy: null, findings: [],
      })),
    },
  };
}

function makeReleaseServer(options = {}) {
  const requests = [];
  const pending = [];
  let responseFn = null;
  let responder = options.responder || null;
  let hold = options.hold === true;
  let payload = options.payload || null;
  function pinned(ctx) {
    const { pathname, method, jsonResponse } = ctx;
    if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse({ ok: true, budget: {}, watchdog: {}, hardware: {} });
    if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ budget: { snapshot: {}, limits: [] } });
    if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ hardware: { profile: {}, host: {}, availability: {} } });
    if (method === 'GET' && pathname === '/api/v1/v7/watchdog') return jsonResponse({ watchdog: { runs: [], events: [] } });
    return null;
  }
  async function respond(ctx) {
    const pinnedResponse = pinned(ctx);
    if (pinnedResponse) return pinnedResponse;
    if (ctx.pathname !== RELEASE_PATH) return ctx.jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
    requests.push({ raw: ctx.raw, method: ctx.method, body: ctx.body });
    responseFn = ctx.jsonResponse;
    if (responder) return responder(ctx);
    if (hold) return new Promise((resolve) => pending.push(resolve));
    return ctx.jsonResponse(payload || sourceCheckoutRelease(), 200);
  }
  return {
    requests, respond, pending,
    setResponder(fn) { responder = fn; },
    setHold(value) { hold = value === true; },
    setPayload(value) { payload = value; },
    resolvePending(nextPayload = sourceCheckoutRelease(), status = 200) {
      const resolve = pending.shift();
      assert.ok(resolve, 'expected a held release-provenance request');
      resolve(responseFn(nextPayload, status));
    },
  };
}

function paintV7Body(h) {
  let body = h.getElement('#v3-settings-v7-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-body'; }
  assert.equal(h.api.paintSettingsV7ControlsPanel(), true, 'V7 Controls body repainted');
  return body;
}
function releaseSectionSlice(html) {
  const start = html.indexOf('data-v7-section="release"');
  assert.ok(start >= 0, 'release section exists in the V7 Controls body');
  const next = html.indexOf('data-v7-section="', start + 20);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

test('Release provenance UI static: additive read-only section, one GET with no request input, no signing/release action, token-only RTL-safe CSS, real help anchor', () => {
  assert.ok(SOURCE.includes("releaseProvenancePath: '/api/v1/v7/release/provenance'"), 'real route path constant');
  assert.equal((SOURCE.match(/api\(V7_CONTROLS\.releaseProvenancePath\)/g) || []).length, 1, 'one request call site');
  assert.equal(/api\(V7_CONTROLS\.releaseProvenancePath,/.test(SOURCE), false, 'no request options supplied');
  assert.equal(/release\/provenance\?/.test(SOURCE), false, 'never appends a query string');
  assert.equal(/post\(V7_CONTROLS\.releaseProvenancePath|patch\(V7_CONTROLS\.releaseProvenancePath/.test(SOURCE), false, 'no write for release provenance');
  assert.ok(SOURCE.includes('const releaseSection = v7ReleaseSectionHtml();'), 'section is composed inside V7 Controls');
  assert.ok(SOURCE.includes('return `${toolbar}${action}${releaseSection}${readinessSection}'), 'section sits directly under the V7 Controls toolbar (About area)');
  assert.ok(SOURCE.includes('data-v7release-open="1"'), 'About & Advanced "This build" links to the section');
  assert.ok(SOURCE.includes('aria-describedby="v3-v7-release-note"'), 'the action is described by the read-only note');
  assert.ok(SOURCE.includes("openSettingsV7ReleaseFromAbout"), 'About link handler exists');

  const blockStart = SOURCE.indexOf('function v7ReleaseViewHtml(');
  const sectionStart = SOURCE.indexOf('function v7ReleaseSectionHtml(');
  const blockEnd = SOURCE.indexOf('async function loadSettingsV7Release(');
  assert.ok(blockStart > 0 && sectionStart > blockStart && blockEnd > sectionStart, 'release UI source block found');
  const block = SOURCE.slice(blockStart, blockEnd);
  const viewBlock = SOURCE.slice(blockStart, sectionStart);
  assert.equal(/<button/.test(viewBlock), false, 'the verdict block offers no action button (only the separate refresh toolbar has one)');
  assert.equal(/<form|type="submit"|method:\s*['"]POST/.test(viewBlock), false, 'no form or write call in the verdict block');
  assert.equal(/api\(|fetch\(|post\(|patch\(/.test(viewBlock), false, 'the verdict block makes no request at all');
  for (const phrase of ['Sign release', 'Verify release', 'Install release', 'Publish release', 'Approve release']) {
    assert.equal(SOURCE.includes(phrase), false, `no claim/action phrase: ${phrase}`);
  }
  for (const forbidden of ['runtimeRoot', 'packageManifestPath', 'packageInfoPath', 'attestations', 'artifactSha256=', 'channel=']) {
    assert.equal(block.includes(forbidden), false, `verdict block never supplies request option ${forbidden}`);
  }

  // SW-527: dedicated ui.v7.* helpIds with ? triggers, anchored to the
  // dedicated release-provenance article (v1.4.0), not the generic diagnostics id.
  assert.ok(SOURCE.includes("{ selector: '[data-v7release-open]', helpId: 'ui.v7.releaseProvenance.open', trigger: true }"), 'open control has a dedicated help hook + trigger');
  assert.ok(SOURCE.includes("{ selector: '[data-v7release-refresh]', helpId: 'ui.v7.releaseProvenance.refresh', trigger: true }"), 'read control has a dedicated help hook + trigger');
  assert.ok(SOURCE.includes('"ui.v7.releaseProvenance.open": {"slug":"release-provenance","anchor":"what"'), 'open contextual entry points at release-provenance#what');
  assert.ok(SOURCE.includes('"ui.v7.releaseProvenance.refresh": {"slug":"release-provenance","anchor":"read"'), 'read contextual entry points at release-provenance#read');
  const helpDoc = JSON.parse(readFileSync(new URL('../../../docs/help/shall-help.v1.json', import.meta.url), 'utf8'));
  const releaseArticle = helpDoc.articles.find((article) => article.id === 'release-provenance');
  assert.ok(releaseArticle, 'dedicated release-provenance article exists in the shipped help source');
  assert.ok(releaseArticle.anchors.includes('what') && releaseArticle.anchors.includes('read'), 'release-provenance has the what + read anchors');
  assert.equal(releaseArticle.verifiedAt, null, 'the article stays unreviewed');

  const cssStart = CSS.indexOf('V7.1 P0-10 Release Provenance');
  const cssEnd = CSS.indexOf('V7 Data & Memory', cssStart);
  assert.ok(cssStart > 0 && cssEnd > cssStart, 'release CSS block exists');
  const cssBlock = CSS.slice(cssStart, cssEnd);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no hard-coded hex colours (dark/light token driven)');
  assert.equal(cssBlock.includes('url(') || cssBlock.includes('@import'), false, 'no external assets');
  assert.ok(cssBlock.includes('border-inline-start') && cssBlock.includes('padding-inline:'), 'RTL-safe logical properties');
  assert.ok(cssBlock.includes('minmax(0, 1fr)'), 'mobile grid collapses without overflow');
  assert.ok(cssBlock.includes('@media (max-width: 620px)'), 'phone breakpoint present');
});

test('Release provenance is on demand: pinned V7 load/poll never calls it; explicit owner check paints the real source-checkout Unknown verdict, checks, remedies, missing facts and times', async () => {
  const server = makeReleaseServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false);
  assert.equal(server.requests.length, 0, 'the pinned four-route load never requests release provenance');
  assert.equal(h.api.settingsV7Ui.release, null, 'no release state before an explicit check');

  const before = releaseSectionSlice(paintV7Body(h).innerHTML);
  assert.ok(before.includes('data-v7-section="release"'), 'release section exists');
  assert.ok(before.includes('id="v3-v7-release-title"'));
  assert.ok(before.includes('data-v7release-empty="1"'), 'idle state');
  assert.ok(before.includes('data-v7release-refresh'));
  assert.ok(before.includes('Check release provenance'));
  assert.ok(before.includes('Owner-only and read-only'));
  assert.equal(before.includes('data-v7release-view="1"'), false, 'no verdict before the owner asks');
  assert.equal(before.includes('data-v7release-loading="1"'), false);

  // The 15 s poll and the pinned toolbar Refresh still read only the four routes.
  server.requests.length = 0;
  const pollTimer = h.pendingTimers(15000).find((timer) => !timer.cleared);
  assert.ok(pollTimer, 'a 15 s V7 poll timer is scheduled');
  await h.runTimer(pollTimer);
  await waitFor(() => !h.api.settingsV7Ui.loading, 'poll finishes');
  assert.equal(server.requests.length, 0, 'the poll never requests release provenance');
  clickView(h, { v7Refresh: '' });
  await waitFor(() => !h.api.settingsV7Ui.loading, 'manual V7 refresh finishes');
  assert.equal(server.requests.length, 0, 'the pinned V7 Refresh never requests release provenance');

  clickView(h, { v7releaseRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.release && !h.api.settingsV7Ui.releaseLoading, 'release provenance loaded');
  const releaseFetches = h.fetchDetails.filter((call) => String(call.raw).includes('/release/provenance'));
  assert.deepEqual(releaseFetches, [{ raw: RELEASE_PATH, method: 'GET', body: null }], 'exactly one GET with no query string and no body');
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].raw, RELEASE_PATH);
  assert.equal(server.requests[0].method, 'GET');
  assert.equal(server.requests[0].body, null);
  assert.equal(h.fetchDetails.some((call) => call.method !== 'GET' && String(call.raw).includes('/release/provenance')), false, 'no write request');

  const ui = h.api.settingsV7Ui.release;
  assert.equal(ui.runtimeKind, 'source-checkout');
  assert.equal(ui.status, 'Unknown');
  assert.equal(ui.verified, false);
  assert.equal(ui.report.status, 'Unknown');
  assert.equal(h.api.settingsV7Ui.releaseError, null);
  assert.ok(h.api.settingsV7Ui.releaseLoadedAt > 0);

  const html = paintV7Body(h).innerHTML;
  const section = releaseSectionSlice(html);
  assert.ok(html.includes('data-v7release-view="1"'));
  assert.ok(html.includes('data-v7release-status="Unknown"'));
  assert.ok(html.includes('data-v7release-verified="false"'));
  assert.ok(html.includes('data-v7release-runtime-kind="source-checkout"'));
  assert.ok(section.includes('<strong><code>source-checkout</code></strong>'), 'runtime kind shown plainly');
  assert.ok(section.includes('A source checkout can never be Verified.'), 'honest source-checkout copy');
  const statusKpi = html.slice(html.indexOf('data-v7release-kpi="status"'), html.indexOf('data-v7release-kpi="runtime"'));
  assert.ok(statusKpi.includes('>Unknown<'), 'authoritative status displayed as Unknown');
  assert.equal(statusKpi.includes('Verified'), false, 'source-checkout status KPI never says Verified');
  assert.ok(section.includes('Checks Verified</span><strong>1 of 8</strong>'), 'one Verified check of eight');
  assert.equal((html.match(/data-v7release-check="/g) || []).length, 8, 'all 8 checks rendered');
  for (const id of ['observations', 'identity', 'testReceipt', 'channelIsolation', 'database', 'source', 'signing', 'update']) {
    assert.ok(html.includes(`data-v7release-check="${id}"`), `check ${id}`);
  }
  const dbArticle = html.slice(html.indexOf('data-v7release-check="database"'), html.indexOf('data-v7release-check="source"'));
  assert.ok(dbArticle.includes('data-v7release-check-status="Verified"'));
  assert.ok(dbArticle.includes('data-v7release-check-ok="true"'));
  const signingArticle = html.slice(html.indexOf('data-v7release-check="signing"'), html.indexOf('data-v7release-check="update"'));
  assert.ok(signingArticle.includes('data-v7release-check-status="Unknown"'));
  assert.ok(signingArticle.includes('signing_state_unknown'));
  assert.ok(signingArticle.includes('data-v7release-check-remedy="signing"'));
  assert.ok(signingArticle.includes('data-v7release-findings="signing"'));
  assert.equal((html.match(/data-v7release-remedy="/g) || []).length, 7, '7 remedies');
  for (const id of ['observations', 'identity', 'testReceipt', 'channelIsolation', 'source', 'signing', 'update']) {
    assert.ok(html.includes(`data-v7release-remedy="${id}"`), `remedy ${id}`);
  }
  assert.ok(html.includes('data-v7release-missing-records="1"'));
  for (const record of ['installed', 'available', 'tested', 'testReceipt']) {
    assert.ok(html.includes(`<li><code>${record}</code></li>`), `missing record ${record}`);
  }
  assert.ok(section.includes('data-v7release-missing-fields="running"'));
  for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'effectiveFlags', 'signing']) {
    assert.ok(html.includes(`<code>${field}</code>`), `missing field ${field}`);
  }
  assert.ok(html.includes('data-v7release-contradictions="1"'));
  assert.ok(section.includes('No contradictions reported by the server.'));
  assert.ok(html.includes(`<time datetime="${T_CAPTURED}" data-v7release-captured="1">${T_CAPTURED}</time>`));
  assert.ok(html.includes(`<time datetime="${T_EVALUATED}" data-v7release-evaluated="1">${T_EVALUATED}</time>`));
  assert.ok(section.includes('data-v7release-limitations="1"'));
  assert.ok(section.includes('data-v7release-honesty="1"'));
  assert.ok(section.includes('Ad-hoc and unsigned builds are not verified releases.'));
  assert.ok(html.includes('data-v7-section="release" aria-labelledby="v3-v7-release-title"'));
  assert.ok(html.includes('<h4 id="v3-v7-release-title">Release Provenance</h4>'));
  assert.ok(html.includes('<h5 class="v7-subhead" id="v3-v7-release-checks-title">Checks — 8</h5>'));
  assert.ok(html.includes('<h5 class="v7-subhead" id="v3-v7-release-remedies-title">Remedies — 7</h5>'));
  assert.ok(html.includes('aria-labelledby="v3-v7-release-checks-title"'));
  const view = section.slice(section.indexOf('data-v7release-view="1"'));
  assert.equal(/<button/.test(view), false, 'no action button inside the verdict');
  assert.ok(section.includes('Not verified'));
  assert.equal(section.includes('Verified by server'), false, 'not verified never reads as verified');
  assert.ok(section.includes('Raw evaluator report · the top-level status above is authoritative'));
  assert.ok(section.includes('exactCandidateMatch: false'));
  assert.ok(section.includes('testReceiptVerified: false'));
  assert.ok(section.includes('Last checked by this page:'), 'page read time shown');
  assert.ok(section.includes('Refresh release provenance'), 'button label after load');

  // Synthetic positive control for the badge branch only: Verified can be
  // painted solely from a payload that says status Verified AND verified:true.
  const verified = packagedVerifiedFixture();
  assert.equal(h.api.v7CheckedReleasePayload(verified).error, undefined, 'honest packaged payload shape accepted');
  const verifiedHtml = h.api.v7ReleaseViewHtml(verified);
  assert.ok(verifiedHtml.includes('data-v7release-status="Verified"'));
  assert.ok(verifiedHtml.includes('data-v7release-verified="true"'));
  assert.ok(verifiedHtml.includes('Verified by server'));
  // W468 (W454-F1 fix): the top-level verdict must agree with the report, so a
  // disharmonious status-Verified/verified:false claim is now refused.
  assert.ok(h.api.v7CheckedReleasePayload({ ...verified, verified: false }).error, 'top-level verified must agree with the report');
  const neutralVerified = h.api.v7ReleaseStatusBadge('Verified', false);
  assert.ok(neutralVerified.includes('badge neutral'), 'unconfirmed Verified is never green');
  // A source checkout claiming Verified is refused outright.
  const dishonest = { ...sourceCheckoutRelease(), status: 'Verified', verified: true };
  assert.ok(h.api.v7CheckedReleasePayload(dishonest).error, 'source checkout can never become Verified');
  // W499 low cleanup: the packaged positive control above stays accepted, but
  // an unverified package cannot claim an all-Verified result without the
  // packaging contradiction the real adapter always records.
  const unverified = { ...verified, runtimeKind: 'unverified-package' };
  assert.ok(h.api.v7CheckedReleasePayload(unverified).error, 'unverified-package Verified/true without help_packaging_unverified is refused');
  const unverifiedOther = {
    ...unverified,
    contradictions: [{ code: 'signing_claim_conflict' }],
    status: 'Mismatched',
    verified: false,
  };
  assert.ok(h.api.v7CheckedReleasePayload(unverifiedOther).error,
    'an unrelated contradiction does not substitute for help_packaging_unverified');
  const unverifiedCapped = {
    ...unverified,
    contradictions: [{ code: 'help_packaging_unverified', reason: null }],
    status: 'Mismatched',
    verified: false,
  };
  assert.equal(h.api.v7CheckedReleasePayload(unverifiedCapped).error, undefined,
    'the real adapter-shaped capped unverified package stays accepted');
  // W499 low cleanup: a verified report needs at least one check and unique ids.
  assert.ok(h.api.v7CheckedReleasePayload({
    ...verified, report: { ...verified.report, checks: [], remedies: [] },
  }).error, 'zero checks cannot be accepted as a Verified report');
  const duplicateCheckIds = {
    ...verified,
    report: {
      ...verified.report,
      checks: verified.report.checks.map((check, index) => (index === 1
        ? { ...check, id: verified.report.checks[0].id }
        : check)),
    },
  };
  assert.ok(h.api.v7CheckedReleasePayload(duplicateCheckIds).error, 'duplicate check ids are refused');
  assert.equal(h.api.v7CheckedReleasePayload({
    ...verified, report: { ...verified.report, checks: [verified.report.checks[0]], remedies: [] },
  }).error, undefined, 'one unique check is the accepted lower bound');
});

test('Release provenance loading is not optimistic: a held response shows loading + disabled control and no verdict; a second click sends nothing; failure clears any previous view', async () => {
  const server = makeReleaseServer({ hold: true });
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(server.requests.length, 0);

  clickView(h, { v7releaseRefresh: '' });
  await tick();
  assert.equal(server.pending.length, 1, 'one request is in flight');
  assert.equal(h.api.settingsV7Ui.releaseLoading, true);
  assert.equal(h.api.settingsV7Ui.release, null);
  let html = paintV7Body(h).innerHTML;
  let section = releaseSectionSlice(html);
  assert.ok(html.includes('data-v7release-loading="1"'));
  assert.ok(section.includes('role="status"'));
  assert.ok(section.includes('Checking…'));
  assert.ok(/id="v3-v7-release-refresh"[^>]*aria-disabled="true"/.test(section), 'the only control is announced disabled while reading, yet stays focusable');
  assert.equal(section.includes('data-v7release-view="1"'), false, 'no verdict painted before the server answers');
  assert.equal(section.includes('data-v7release-empty="1"'), false, 'idle placeholder replaced by honest loading');
  assert.equal(section.includes('Unknown'), false, 'no guessed status while loading');
  assert.equal(section.includes('source-checkout'), false, 'no guessed runtime kind while loading');

  // A second click while loading is a no-op (the button is disabled too).
  clickView(h, { v7releaseRefresh: '' });
  h.api.refreshSettingsV7Release();
  await tick();
  assert.equal(server.requests.length, 1, 'still exactly one in-flight request');
  assert.equal(server.pending.length, 1);

  server.resolvePending();
  await waitFor(() => !h.api.settingsV7Ui.releaseLoading && h.api.settingsV7Ui.release, 'held response resolves');
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7release-view="1"'));
  assert.ok(html.includes('data-v7release-status="Unknown"'));
  assert.ok(html.includes('signing_state_unknown'));

  // Next refresh holds again: the previous verdict is cleared, not shown stale.
  server.setHold(true);
  clickView(h, { v7releaseRefresh: '' });
  await tick();
  assert.equal(server.pending.length, 1);
  html = paintV7Body(h).innerHTML;
  assert.equal(html.includes('data-v7release-view="1"'), false, 'stale verdict removed while re-reading');
  assert.equal(html.includes('signing_state_unknown'), false, 'no stale check text remains');
  assert.ok(html.includes('data-v7release-loading="1"'));

  // 503 resolves the held request: fail closed, only the alert remains.
  server.resolvePending({ error: 'release provenance is unavailable', code: 'release_provenance_route/unavailable', readOnly: true }, 503);
  await waitFor(() => !h.api.settingsV7Ui.releaseLoading, '503 settles');
  assert.equal(h.api.settingsV7Ui.release, null);
  assert.equal(h.api.settingsV7Ui.releaseError.kind, 'unavailable');
  assert.equal(h.api.settingsV7Ui.releaseError.status, 503);
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7release-error="1"'));
  assert.ok(html.includes('data-v7-error="release"'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('503'));
  assert.equal(html.includes('data-v7release-view="1"'), false);
  assert.equal(html.includes('signing_state_unknown'), false, '503 clears the previous live view');
  assert.ok(html.includes('Check release provenance'), 'control becomes usable again after the error');
  assert.equal(html.includes('data-v7release-empty="1"'), false, 'error is not disguised as idle');
});

test('Release provenance fails closed on 401/403/404/500 and invalid or dishonest payloads; it sends no owner-only request for a non-owner and owner-block transitions clear it', async () => {
  const server = makeReleaseServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');

  // First a real success to prove every failure below removes stale data.
  await h.api.loadSettingsV7Release();
  assert.ok(h.api.settingsV7Ui.release);
  assert.ok(paintV7Body(h).innerHTML.includes('data-v7release-view="1"'));

  const cases = [
    { status: 401, body: { error: 'Owner-only', readOnly: true }, kind: 'owner', expect: /sign in with the instance owner/i },
    { status: 403, body: { error: 'Forbidden', code: 'authz/route-not-wired', readOnly: true }, kind: 'owner', expect: /not the instance owner/i },
    { status: 404, body: { error: 'not found' }, kind: 'unsupported', expect: /not supported by this runtime \(404\)/i },
    { status: 500, body: { error: 'boom' }, kind: 'error', expect: /500/ },
    { status: 503, body: { error: 'release provenance is unavailable', code: 'release_provenance_route/unavailable', readOnly: true }, kind: 'unavailable', expect: /503/ },
  ];
  for (const scenario of cases) {
    server.setResponder(({ jsonResponse }) => jsonResponse(scenario.body, scenario.status));
    const ok = await h.api.loadSettingsV7Release();
    assert.equal(ok, false, `status ${scenario.status} reports failure`);
    const ui = h.api.settingsV7Ui;
    assert.equal(ui.releaseLoading, false);
    assert.equal(ui.release, null, `status ${scenario.status} clears the verdict`);
    assert.equal(ui.releaseLoadedAt, null);
    assert.equal(ui.releaseError.kind, scenario.kind, `status ${scenario.status} error kind`);
    assert.match(ui.releaseError.message, scenario.expect);
    const html = paintV7Body(h).innerHTML;
    assert.ok(html.includes('data-v7release-error="1"'), `status ${scenario.status} renders an alert`);
    assert.ok(html.includes('role="alert"'));
    assert.equal(html.includes('data-v7release-view="1"'), false, `status ${scenario.status} leaves no stale verdict`);
    assert.equal(html.includes('signing_state_unknown'), false, `status ${scenario.status} leaves no stale check text`);
    assert.equal(html.includes('data-v7release-empty="1"'), false);
  }

  // 200 with unexpected or dishonest shapes is refused, never painted.
  const good = sourceCheckoutRelease();
  const invalidShapes = [
    null,
    { ok: true },
    { ...good, readOnly: false },
    { ...good, schema: 'something.else' },
    { ...good, runtimeKind: 'mystery-kind' },
    { ...good, status: 'Probably fine' },
    { ...good, status: 'Verified', verified: true },
    { ...good, status: 'Verified', verified: false },
    { ...good, verified: true },
    { ...good, report: { ...good.report, checks: 'not-an-array' } },
    { ...good, report: { ...good.report, schema: 'wrong' } },
    { ...good, report: { ...good.report, status: 'Unknown', checks: [{ id: 'signing', status: 'Nope' }] } },
    { ...good, missing: { records: 'installed', fields: {} } },
    { ...good, capturedAt: 'not-a-time' },
    { ...good, limitations: 'none' },
  ];
  for (const invalid of invalidShapes) {
    assert.ok(h.api.v7CheckedReleasePayload(invalid).error, `invalid shape refused: ${JSON.stringify(invalid)?.slice(0, 120)}`);
  }
  server.setResponder(({ jsonResponse }) => jsonResponse({ ...good, runtimeKind: 'source-checkout', status: 'Verified', verified: true }, 200));
  assert.equal(await h.api.loadSettingsV7Release(), false);
  assert.equal(h.api.settingsV7Ui.release, null);
  assert.equal(h.api.settingsV7Ui.releaseError.kind, 'invalid');
  let html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('Unexpected runtime response'));
  assert.equal(html.includes('data-v7release-view="1"'), false);
  assert.equal(html.includes('data-v7release-status="Verified"'), false, 'never paints a dishonest Verified');

  // A 403 on refresh keeps the section failed closed (no stale live view).
  server.setResponder(({ jsonResponse }) => jsonResponse(good, 200));
  await h.api.loadSettingsV7Release();
  assert.ok(h.api.settingsV7Ui.release);
  server.setResponder(({ jsonResponse }) => jsonResponse({ error: 'Forbidden', code: 'authz/route-not-wired' }, 403));
  assert.equal(await h.api.loadSettingsV7Release(), false);
  assert.equal(h.api.settingsV7Ui.release, null);
  assert.equal(h.api.settingsV7Ui.releaseError.kind, 'owner');
  assert.equal(paintV7Body(h).innerHTML.includes('data-v7release-view="1"'), false);

  // A positively identified non-owner sends nothing at all.
  const server2 = makeReleaseServer();
  const h2 = createHarness({ url: CODE_BOOT, onV7: server2.respond });
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(server2.requests.length, 0, 'non-owner never requests release provenance');
  assert.equal(h2.fetchCalls.filter((call) => String(call).includes('/api/v1/v7/')).length, 0, 'non-owner sends no V7 request at all');
  assert.equal(h2.api.settingsV7Ui.blocked, true);
  assert.equal(await h2.api.loadSettingsV7Release(), false, 'direct non-owner call is refused');
  assert.equal(server2.requests.length, 0);
  html = paintV7Body(h2).innerHTML;
  assert.ok(html.includes('data-v7-blocked="1"'));
  assert.equal(html.includes('data-v7release'), false, 'blocked owner-only card contains no release section');

  // An owner-block transition clears a previously loaded release snapshot.
  const server3 = makeReleaseServer();
  const h3 = createHarness({ url: CODE_BOOT, onV7: server3.respond });
  await enterSettings(h3);
  await waitFor(() => h3.api.settingsV7Ui.loaded && !h3.api.settingsV7Ui.loading, 'V7 controls load');
  await h3.api.loadSettingsV7Release();
  assert.ok(h3.api.settingsV7Ui.release, 'loaded before the owner block');
  h3.api.state.auth.phase = 'signed_in';
  h3.api.state.auth.user = { isInstanceOwner: false };
  await h3.api.loadSettingsV7();
  assert.equal(h3.api.settingsV7Ui.blocked, true);
  assert.equal(h3.api.settingsV7Ui.release, null, 'owner block clears release state');
  html = paintV7Body(h3).innerHTML;
  assert.ok(html.includes('data-v7-owner-only-blocked="1"'));
  assert.equal(html.includes('data-v7release'), false);
});

test('Release provenance About link opens V7 Controls and focuses the release heading without fetching', async () => {
  const server = makeReleaseServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-v7release-open="1"'), 'About "This build" exposes the link');
  const heading = h.document.createElement('h4');
  heading.id = 'v3-v7-release-title';
  // The settings card the About link scrolls to is looked up via querySelector.
  h.document.querySelector('[data-settings-card="v7-controls"]');
  clickView(h, { v7releaseOpen: '' });
  assert.equal(h.api.getSettingsActiveSectionId(), 'v7-controls');
  assert.equal(h.document.activeElement, heading, 'heading receives focus');
  assert.equal(heading.getAttribute('tabindex'), '-1');
  assert.equal(server.requests.length, 0, 'navigation alone never fetches provenance');
});

// ---------------------------------------------------------------------------
// Opt-in live proof: a real temp runtime (in-memory SQLite through all
// migrations, fresh temp dataDir, dynamic loopback port, loopback test IdP)
// + real headless Chromium. Run explicitly:
//
//   SHALL_V10_P010_RELEASE_UI_E2E=1 \
//   SHALL_V10_P010_RELEASE_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V10_P010_RELEASE_UI_E2E_EVIDENCE=reports/evidence/v10-p010-release-provenance-ui-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui.test.js
//
// The runtime is the real createApp with its real release-provenance route.
// No package, signature, candidate or receipt is fabricated: the owner reads
// the honest source-checkout Unknown verdict. The only emulated response is
// the 503 fail-closed step (Playwright route.fulfill with the route's exact
// content-free 503 envelope), recorded as `emulatedResponses: true`.
// ---------------------------------------------------------------------------
const LIVE_RUN = process.env.SHALL_V10_P010_RELEASE_UI_E2E === '1';
const LIVE_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const LIVE_SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P010_RELEASE_UI_E2E_SCREENSHOT_DIR || '';
const LIVE_EVIDENCE_RAW = process.env.SHALL_V10_P010_RELEASE_UI_E2E_EVIDENCE || '';
const LIVE_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
function liveLoadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [LIVE_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const livePlaywright = LIVE_RUN ? liveLoadPlaywright() : null;
const LIVE_SKIP = !LIVE_RUN
  ? 'opt-in live V10 P0-10 release provenance UI E2E: set SHALL_V10_P010_RELEASE_UI_E2E=1'
  : (livePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const LIVE_AUTH_CLIENT_ID = '1234567890-w439p010.apps.googleusercontent.com';
const LIVE_AUTH_CLIENT_SECRET = 'w439-p010-release-ui-live-test-only-client-secret';
const LIVE_AUTH_ISSUER = 'https://accounts.google.com';
const LIVE_OWNER_DISPLAY_NAME = 'V10 P010 Release UI Owner';
const LIVE_OWNER_USER = Object.freeze({
  sub: 'google-sub-w439-p010-owner', email: 'w439-p010-owner@example.invalid',
  email_verified: true, name: LIVE_OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w439-owner.png',
});
const LIVE_SECOND_USER = Object.freeze({
  sub: 'google-sub-w439-p010-second', email: 'w439-p010-second@example.invalid',
  email_verified: true, name: 'V10 P010 Release UI Second', picture: 'https://example.invalid/w439-second.png',
});
const liveSleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function liveReserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function liveSettleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
async function liveLinkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w439-p010-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: LIVE_AUTH_ISSUER, subject, idempotencyKey: `w439-p010-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w439-p010-live-verified-identity' } });
}
function liveCreateSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run('o_w439_p010_second', owner.tenant_id, 'W439 P010 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w439_p010_second', owner.tenant_id, 'w439-p010-second@example.invalid', 'W439 P010 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run('o_w439_p010_second', 'u_w439_p010_second', 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run('w_w439_p010_second', 'o_w439_p010_second', 'W439 P010 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run('p_w439_p010_second', 'w_w439_p010_second', 'W439 P010 Second Project', 'greenfield', 'active');
  return 'u_w439_p010_second';
}
function liveSetCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function liveNodeSignIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = liveSetCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = liveSetCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

test('Release provenance live E2E — real temp runtime + loopback IdP + Chromium: owner source-checkout Unknown, on-demand GET only, non-owner 403/no UI, 503 fails closed, desktop/dark/RTL/mobile', { skip: LIVE_SKIP }, async () => {
  const { chromium } = livePlaywright;
  const startedAt = new Date().toISOString();
  const screenshotDir = LIVE_SCREENSHOT_DIR_RAW ? resolve(process.cwd(), LIVE_SCREENSHOT_DIR_RAW) : null;
  const evidencePath = LIVE_EVIDENCE_RAW ? resolve(process.cwd(), LIVE_EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w439-p010-owner@shall.test';
  process.env.SHALL_OWNER_NAME = LIVE_OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v10-p010-release-provenance-ui-live-e2e',
    status: 'BUILT · FIXTURE_TESTED — owner-only release provenance UI over the real route; source-checkout stays Unknown/verified:false; not a release qualification',
    task: 'SW-439/P0-10/H04/H05',
    branch: 'swarm/v7-p010-release-provenance-ui',
    baseCommit: '49b63672',
    startedAt, finishedAt: null, ok: false,
    envGated: true,
    browser: null,
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + loopback test IdP' },
    route: { path: '/api/v1/v7/release/provenance', method: 'GET' },
    emulatedResponses: [{ kind: 'emulated-503', how: 'Playwright route.fulfill with the route content-free 503 envelope', why: 'prove the UI fail-closed reaction without corrupting the real runtime' }],
    checks: {},
    screenshots: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440x900 + mobile 390x844 viewport emulation only; no physical phone, native WKWebView or screen-reader certification is claimed.',
      'The UI is a read-only consumer of the real owner route. No signing, install, update, release or candidate evidence exists or is implied; source checkout stays Unknown/verified:false.',
      'The 503 fail-closed step is an emulated response (Playwright route.fulfill with the real route 503 envelope), labelled in the evidence. 401/403 are real node-level auth answers; non-owner UI is a real signed-in second account.',
      'Dark/RTL checks are DOM/computed-style and screenshot evidence from switching the document theme/dir; they are not a full theme or Arabic translation audit.',
      'No external network, real credential, real installer, codesign/notarytool or release GO is involved.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  let context = null;
  let context2 = null;
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;
  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w439-p010-ui-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const port = await liveReserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: LIVE_AUTH_CLIENT_ID, clientSecret: LIVE_AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [LIVE_OWNER_USER, LIVE_SECOND_USER], issuer: LIVE_AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = LIVE_AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = LIVE_AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
    await liveLinkOwner(runtime, { subject: LIVE_OWNER_USER.sub });
    const secondUserId = liveCreateSecondAccount(runtime);
    await liveLinkOwner(runtime, { subject: LIVE_SECOND_USER.sub, ownerUserId: secondUserId });
    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // --- real node-level auth + route contract -----------------------------
    const ownerCookie = await liveNodeSignIn(runtime.app);
    const otherCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '1' } });
    let apiRes = await runtime.app.request('http://localhost/api/v1/v7/release/provenance', { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200, await apiRes.clone().text());
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayload = await apiRes.json();
    assert.equal(realPayload.schema, 'shall.releaseProvenanceRoute.v1');
    assert.equal(realPayload.readOnly, true);
    assert.equal(realPayload.runtimeKind, 'source-checkout');
    assert.equal(realPayload.status, 'Unknown');
    assert.equal(realPayload.verified, false);
    assert.equal(realPayload.report.status, 'Unknown');
    assert.equal(realPayload.report.verified, false);
    assert.equal(realPayload.report.checks.length, 8);
    assert.equal(realPayload.report.remedies.length, 7);
    for (const record of ['installed', 'available', 'tested', 'testReceipt']) {
      assert.ok(realPayload.missing.records.includes(record), `real payload missing record ${record}`);
    }
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'effectiveFlags', 'signing']) {
      assert.ok(realPayload.missing.fields.running.includes(field), `real payload missing running field ${field}`);
    }
    evidence.checks.realRoute = {
      ownerGet: 200,
      schema: realPayload.schema,
      runtimeKind: realPayload.runtimeKind,
      status: realPayload.status,
      verified: realPayload.verified,
      reportStatus: realPayload.report.status,
      reportVerified: realPayload.report.verified,
      checks: realPayload.report.checks.map((check) => ({ id: check.id, status: check.status, ok: check.ok })),
      remedyCount: realPayload.report.remedies.length,
      missingRecords: realPayload.missing.records,
      missingRunningFields: realPayload.missing.fields.running,
    };

    apiRes = await runtime.app.request('http://localhost/api/v1/v7/release/provenance', { headers: { cookie: otherCookie } });
    assert.equal(apiRes.status, 403, await apiRes.clone().text());
    const forbidden = await apiRes.json();
    assert.equal(forbidden.code, 'authz/route-not-wired');
    assert.equal('report' in forbidden, false, '403 returns no verdict');
    apiRes = await runtime.app.request('http://localhost/api/v1/v7/release/provenance');
    assert.equal(apiRes.status, 401);
    apiRes = await runtime.app.request('http://localhost/api/v1/v7/release/provenance', {
      method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(apiRes.status, 405);
    assert.match(apiRes.headers.get('allow') || '', /GET, HEAD/);
    assert.equal('report' in (await apiRes.json()), false, 'refused write returns no verdict');
    evidence.checks.authMatrix = { ownerGet: 200, nonOwnerGet: 403, signedOutGet: 401, ownerPost: 405, allow: apiRes.headers.get('allow') };

    const sentinel = 'W439_P010_SENTINEL_MUST_NOT_BE_ECHOED';
    apiRes = await runtime.app.request(
      `http://localhost/api/v1/v7/release/provenance?runtimeRoot=/tmp/${sentinel}&now=2030-01-01T00:00:00.000Z&attestations=${sentinel}&channel=stable`,
      { headers: { cookie: ownerCookie } },
    );
    assert.equal(apiRes.status, 200);
    const queryPayload = await apiRes.json();
    assert.equal(queryPayload.runtimeKind, 'source-checkout');
    assert.equal(queryPayload.status, 'Unknown');
    assert.equal(queryPayload.verified, false);
    assert.equal(JSON.stringify(queryPayload).includes(sentinel), false, 'request-supplied path/attestations never echoed');
    assert.equal(queryPayload.evaluatedAt.startsWith('2030'), false, 'request-supplied clock ignored');
    evidence.checks.requestInputRefused = { sentinelEchoed: false, suppliedClockIgnored: true, stillSourceCheckoutUnknown: true };

    // --- real Chromium owner flow ------------------------------------------
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const releaseRequestDetails = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/v7/release/provenance')) {
        releaseRequestDetails.push({ url: req.url(), method: req.method(), postData: req.postData() });
      }
    });
    const scenarioErrors = { console: [], page: [], server: [], failed: [] };
    page.on('console', (msg) => { if (msg.type() === 'error') { evidence.consoleErrors.push(msg.text()); scenarioErrors.console.push(msg.text()); } });
    page.on('pageerror', (err) => { evidence.pageErrors.push(err.message); scenarioErrors.page.push(err.message); });
    page.on('response', (res) => { if (res.status() >= 400) { evidence.serverErrors.push(`${res.status()} ${res.url()}`); scenarioErrors.server.push(`${res.status()} ${res.url()}`); } });
    page.on('requestfailed', (req) => { evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`); scenarioErrors.failed.push(req.url()); });

    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), LIVE_OWNER_DISPLAY_NAME, { timeout: 30000 });
    await liveSettleNetwork(page);

    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('#v3-settings-search').fill('v7 controls');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-controls"]');
      return card && !card.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await liveSettleNetwork(page);

    assert.equal(releaseRequestDetails.length, 0, 'boot + V7 load + search + nav never request release provenance');
    const idle = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7release-empty="1"]')),
      button: Boolean(document.querySelector('[data-v7release-refresh]')),
      buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
      text: document.querySelector('[data-v7-section="release"]')?.innerText || '',
    }));
    assert.equal(idle.view, false);
    assert.equal(idle.empty, true);
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check release provenance/);
    evidence.checks.onDemandBeforeClick = { ...idle, releaseRequests: releaseRequestDetails.length };

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollReleaseIntoView = async () => {
      await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector('[data-v7-section="release"]');
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
        window.scrollTo(0, 0);
      });
      await liveSleep(150);
    };
    await scrollReleaseIntoView();
    await shot('v10-p010-release-provenance-idle-desktop.png');

    // About & Advanced "This build" link opens V7 Controls and focuses the
    // release heading, without making a request.
    await page.locator('[data-v7release-open]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-v7-release-title', null, { timeout: 10000 });
    await liveSleep(200); // allow one layout after the instant scroll
    const aboutJump = await page.evaluate(() => {
      const heading = document.getElementById('v3-v7-release-title');
      const rect = heading.getBoundingClientRect();
      const view = document.querySelector('#v3-view');
      const card = document.querySelector('[data-settings-card="v7-controls"]');
      return {
        activeId: document.activeElement?.id || '',
        inViewport: rect.top >= -8 && rect.top < window.innerHeight && rect.bottom > 0,
        activeNav: document.querySelector('[data-v7-settings-nav="v7-controls"]')?.getAttribute('aria-current') || '',
        rectTop: Math.round(rect.top), rectBottom: Math.round(rect.bottom), innerHeight: window.innerHeight,
        scrollTop: Math.round(view.scrollTop), viewTop: Math.round(view.getBoundingClientRect().top),
        cardTop: Math.round(card.getBoundingClientRect().top), scrollBehavior: getComputedStyle(view).scrollBehavior,
      };
    });
    evidence.checks.aboutLink = { ...aboutJump, releaseRequests: releaseRequestDetails.length };
    assert.equal(aboutJump.activeId, 'v3-v7-release-title');
    assert.equal(aboutJump.inViewport, true);
    assert.equal(aboutJump.activeNav, 'true');
    assert.equal(releaseRequestDetails.length, 0, 'About navigation alone never fetches provenance');

    const [readResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 30000 }),
      page.locator('[data-v7release-refresh]').click(),
    ]);
    assert.equal(readResponse.status(), 200);
    const uiPayload = await readResponse.json();
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    const rendered = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const checks = [...document.querySelectorAll('[data-v7release-check]')].map((el) => ({
        id: el.getAttribute('data-v7release-check'),
        status: el.getAttribute('data-v7release-check-status'),
        ok: el.getAttribute('data-v7release-check-ok'),
      }));
      const missingRecords = [...document.querySelectorAll('[data-v7release-missing-records="1"] li')].map((el) => el.textContent.trim());
      const missingRunning = document.querySelector('[data-v7release-missing-fields="running"]')?.textContent || '';
      const statusKpi = document.querySelector('[data-v7release-kpi="status"]')?.innerText || '';
      const view = document.querySelector('#v3-view');
      return {
        status: root.getAttribute('data-v7release-status'),
        verified: root.getAttribute('data-v7release-verified'),
        runtimeKind: root.getAttribute('data-v7release-runtime-kind'),
        statusKpiText: statusKpi,
        checks,
        remedyCount: document.querySelectorAll('[data-v7release-remedy]').length,
        missingRecords,
        missingRunning,
        captured: document.querySelector('[data-v7release-captured]')?.getAttribute('datetime') || '',
        evaluated: document.querySelector('[data-v7release-evaluated]')?.getAttribute('datetime') || '',
        text: root.innerText,
        verdictButtons: root.querySelectorAll('button').length,
        headingText: document.querySelector('#v3-v7-release-title')?.textContent || '',
        checksHeading: document.querySelector('#v3-v7-release-checks-title')?.textContent || '',
        landmarks: [...root.querySelectorAll('section[aria-labelledby]')].map((el) => el.getAttribute('aria-labelledby')),
        activeId: document.activeElement?.id || '',
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        refreshHeight: Math.round(document.querySelector('[data-v7release-refresh]').getBoundingClientRect().height),
      };
    });
    assert.equal(rendered.status, 'Unknown');
    assert.equal(rendered.verified, 'false');
    assert.equal(rendered.runtimeKind, 'source-checkout');
    assert.equal(rendered.status, uiPayload.status);
    assert.equal(rendered.verified, String(uiPayload.verified));
    assert.equal(rendered.runtimeKind, uiPayload.runtimeKind);
    assert.equal(rendered.statusKpiText.includes('Verified'), false, 'source-checkout status KPI never says Verified');
    assert.match(rendered.statusKpiText, /Unknown/);
    assert.equal(rendered.checks.length, uiPayload.report.checks.length);
    for (const check of uiPayload.report.checks) {
      const shown = rendered.checks.find((entry) => entry.id === check.id);
      assert.ok(shown, `check ${check.id} rendered`);
      assert.equal(shown.status, check.status, `check ${check.id} status matches the server`);
      assert.equal(shown.ok, String(check.ok === true), `check ${check.id} ok matches the server`);
    }
    assert.equal(rendered.remedyCount, uiPayload.report.remedies.length);
    assert.deepEqual(rendered.missingRecords, uiPayload.missing.records);
    for (const field of uiPayload.missing.fields.running) assert.ok(rendered.missingRunning.includes(field), `missing field ${field} shown`);
    assert.equal(rendered.captured, uiPayload.capturedAt);
    assert.equal(rendered.evaluated, uiPayload.evaluatedAt);
    assert.match(rendered.text, /source-checkout/);
    assert.match(rendered.text, /can never be Verified/);
    assert.match(rendered.text, /signing_state_unknown/);
    assert.match(rendered.text, /Ad-hoc and unsigned builds are not verified releases/);
    assert.match(rendered.text, /No contradictions reported by the server/);
    assert.equal(rendered.verdictButtons, 0, 'no action button inside the verdict');
    assert.equal(rendered.headingText, 'Release Provenance');
    assert.equal(rendered.checksHeading, 'Checks — 8');
    assert.ok(rendered.landmarks.includes('v3-v7-release-checks-title'));
    assert.ok(rendered.landmarks.includes('v3-v7-release-remedies-title'));
    assert.equal(rendered.overflow, false, 'desktop: no horizontal overflow');
    assert.equal(rendered.activeId, 'v3-v7-release-refresh', 'focus returns to the read control after the repaint');
    assert.ok(rendered.refreshHeight >= 24, 'read control is at least 24px tall');
    assert.equal(releaseRequestDetails.length, 1, 'the explicit click sent exactly one request');
    assert.deepEqual(releaseRequestDetails[0], { url: `${base}${RELEASE_PATH}`, method: 'GET', postData: null }, 'no query string / no request body');
    evidence.checks.ownerUi = {
      status: rendered.status, verified: rendered.verified, runtimeKind: rendered.runtimeKind,
      checkStatuses: Object.fromEntries(rendered.checks.map((check) => [check.id, check.status])),
      remedyCount: rendered.remedyCount, missingRecords: rendered.missingRecords,
      captured: rendered.captured, evaluated: rendered.evaluated, verdictButtons: rendered.verdictButtons,
      headingText: rendered.headingText, checksHeading: rendered.checksHeading,
      activeIdAfterLoad: rendered.activeId, overflow: rendered.overflow, refreshHeight: rendered.refreshHeight,
    };
    await scrollReleaseIntoView();
    await shot('v10-p010-release-provenance-desktop-light.png');

    // Dark theme (DOM theme switch only; screenshot + computed colour change).
    const lightColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const style = getComputedStyle(root);
      return { color: style.color, pageBg: getComputedStyle(document.body).backgroundColor };
    });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(150);
    const darkColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const style = getComputedStyle(root);
      return { color: style.color, pageBg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme };
    });
    assert.equal(darkColors.theme, 'dark');
    assert.notEqual(darkColors.color, lightColors.color, 'dark theme changes the computed release text colour');
    await scrollReleaseIntoView();
    await shot('v10-p010-release-provenance-desktop-dark.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // RTL direction (layout proof only, not an Arabic translation audit).
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(120);
    const rtl = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const view = document.querySelector('#v3-view');
      return {
        dir: document.documentElement.dir,
        rootDirection: getComputedStyle(root).direction,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
      };
    });
    assert.equal(rtl.dir, 'rtl');
    assert.equal(rtl.rootDirection, 'rtl');
    assert.equal(rtl.overflow, false, 'RTL: no horizontal overflow');
    await scrollReleaseIntoView();
    await shot('v10-p010-release-provenance-desktop-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });

    // Mobile 390x844.
    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(200);
    const mobile = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const button = document.querySelector('[data-v7release-refresh]').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth,
        buttonHeight: Math.round(button.height), buttonWidth: Math.round(button.width),
      };
    });
    assert.equal(mobile.overflow, false, 'mobile 390: no horizontal overflow');
    assert.ok(mobile.buttonHeight >= 24, 'mobile control >= 24px');
    await scrollReleaseIntoView();
    await shot('v10-p010-release-provenance-mobile-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await liveSleep(200);
    evidence.checks.responsive = {
      lightColors, darkColors, rtl, mobile,
      darkMethod: 'document.documentElement.dataset.theme = "dark" (token switch + screenshot)',
      rtlMethod: 'document.documentElement.dir = "rtl" (layout + screenshot; no translation claim)',
    };

    // 503 fails closed: the previous verdict disappears and only the content-free
    // error alert remains; a later successful re-read restores the verdict.
    await page.route('**/api/v1/v7/release/provenance', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 503, contentType: 'application/json',
          body: JSON.stringify({ error: 'release provenance is unavailable', code: 'release_provenance_route/unavailable', readOnly: true }),
        });
      } else await route.continue();
    });
    const [emulated503] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/v1/v7/release/provenance') && res.status() === 503, { timeout: 20000 }),
      page.locator('[data-v7release-refresh]').click(),
    ]);
    assert.equal(emulated503.status(), 503);
    await page.waitForSelector('[data-v7release-error="1"]', { state: 'visible', timeout: 20000 });
    const failedClosed = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      errorText: document.querySelector('[data-v7release-error="1"]')?.innerText || '',
      hasAlert: Boolean(document.querySelector('[data-v7release-error="1"] [role="alert"]')),
      staleCheckText: (document.querySelector('[data-v7-section="release"]')?.innerText || '').includes('signing_state_unknown'),
      buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
    }));
    assert.equal(failedClosed.view, false, '503 removes the previous verdict');
    assert.equal(failedClosed.hasAlert, true);
    assert.match(failedClosed.errorText, /503/);
    assert.match(failedClosed.errorText, /unavailable/i);
    assert.equal(failedClosed.staleCheckText, false, '503 leaves no stale check text');
    assert.match(failedClosed.buttonLabel, /Check release provenance/);
    await scrollReleaseIntoView();
    await shot('v10-p010-release-provenance-503-fail-closed.png');
    await page.unroute('**/api/v1/v7/release/provenance');
    const [recoveredResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 30000 }),
      page.locator('[data-v7release-refresh]').click(),
    ]);
    assert.equal(recoveredResponse.status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    const recovered = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      error: Boolean(document.querySelector('[data-v7release-error="1"]')),
      status: document.querySelector('[data-v7release-view="1"]')?.getAttribute('data-v7release-status') || '',
    }));
    assert.equal(recovered.view, true);
    assert.equal(recovered.error, false);
    assert.equal(recovered.status, 'Unknown');
    evidence.checks.failClosed503 = { emulated: true, ...failedClosed, recovered };

    // Every release-provenance request was a GET to the exact path with no query.
    assert.ok(releaseRequestDetails.length >= 3);
    for (const detail of releaseRequestDetails) {
      assert.equal(detail.url, `${base}${RELEASE_PATH}`);
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.releaseRequests = releaseRequestDetails;

    // --- real signed-in non-owner browser: no release request, no section ----
    const otherValue = otherCookie.slice(otherCookie.indexOf('=') + 1);
    context2 = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await context2.addCookies([{ name: 'shall_web_session', value: otherValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
    const page2 = await context2.newPage();
    const nonOwnerReleaseRequests = [];
    page2.on('request', (req) => { if (req.url().includes('/api/v1/v7/release/provenance')) nonOwnerReleaseRequests.push(req.url()); });
    await page2.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    // Let the signed-in boot finish before using the gear (same readiness
    // gate as the owner flow: rendered account identity + settled network).
    await page2.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
    await liveSettleNetwork(page2);
    const nonOwnerUrl = page2.url();
    await page2.locator('#v3-account-gear').click();
    await liveSleep(1200);
    evidence.checks.nonOwnerBrowserDiag = await page2.evaluate(() => ({
      url: location.href,
      bodyText: (document.body.innerText || '').slice(0, 800),
      hasSettingsSearch: Boolean(document.querySelector('#v3-settings-search')),
      hasV7Card: Boolean(document.querySelector('[data-settings-card="v7-controls"]')),
      hasAuthScreen: Boolean(document.querySelector('[data-auth-action]')),
      accountName: (document.querySelector('#v3-account-button')?.innerText || '').trim().slice(0, 80),
    }));
    await page2.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
    await page2.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
    const nonOwnerUi = await page2.evaluate(() => ({
      blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
      blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
      releaseSection: Boolean(document.querySelector('[data-v7-section="release"]')),
      releaseButton: Boolean(document.querySelector('[data-v7release-refresh]')),
    }));
    assert.equal(nonOwnerUi.blocked, true);
    assert.match(nonOwnerUi.blockedText, /Owner-only/i);
    assert.equal(nonOwnerUi.releaseSection, false, 'non-owner sees no release provenance section');
    assert.equal(nonOwnerUi.releaseButton, false);
    assert.equal(nonOwnerReleaseRequests.length, 0, 'non-owner browser sends no release-provenance request');
    evidence.checks.nonOwnerBrowser = { ...nonOwnerUi, releaseRequests: nonOwnerReleaseRequests.length, landingUrlAfterGear: page2.url(), landingUrlBeforeGear: nonOwnerUrl };

    // No unexpected browser errors: the only tolerated ones are the known
    // baseline Settings updates-status 503 and our deliberate emulated 503.
    const baselineUpdates = scenarioErrors.server.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const induced503 = scenarioErrors.server.filter((line) => line === `503 ${base}${RELEASE_PATH}`);
    const unexpectedServer = scenarioErrors.server.filter((line) => !baselineUpdates.includes(line) && !induced503.includes(line));
    assert.deepEqual(unexpectedServer, [], `no unexpected server errors (${JSON.stringify(unexpectedServer)})`);
    assert.deepEqual(scenarioErrors.page, [], 'no page errors');
    assert.deepEqual(scenarioErrors.failed, [], 'no failed requests');
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = scenarioErrors.console.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors (${JSON.stringify(unexpectedConsole)})`);
    evidence.serverErrors = scenarioErrors.server;
    evidence.consoleErrors = scenarioErrors.console;
    evidence.pageErrors = scenarioErrors.page;
    evidence.requestFailures = scenarioErrors.failed;

    evidence.ok = true;
  } catch (error) {
    evidence.error = String(error && error.message ? error.message : error);
    throw error;
  } finally {
    try { if (context2) await context2.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    writeEvidence();
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
