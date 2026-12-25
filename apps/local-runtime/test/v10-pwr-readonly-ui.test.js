// V10 POWER-RECOVERY — owner-only READ-ONLY Device Power & Recovery panel UI.
//
// 1) Node VM (always runs, keychain-free, no network/browser): runs the REAL
//    v3-client.js source with the shared mocked-fetch harness; proves the
//    My Devices (Remote Control) view renders the panel, on-open GET only,
//    honest untested defaults, no fake ready, no action buttons, owner-only
//    (non-owner UI sends no request), Arabic RTL labels and 390px-safe markup.
//
// 2) Opt-in Chromium E2E (default skipped): real temp createApp runtime +
//    loopback test IdP, signed-in owner in headless Chromium at 1440x900 and
//    390x844, then Arabic RTL after reload. The plugin credential vault
//    factory is a throwing sentinel: no Keychain/SecureStore path is possible.
//
// Run the opt-in proof:
//   SHALL_V10_PWR_UI_E2E=1 \
//   SHALL_V10_PWR_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V10_PWR_UI_E2E_EVIDENCE=reports/evidence/v10-pwr-readonly-ui-e2e.json \
//   node --test apps/local-runtime/test/v10-pwr-readonly-ui.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { once } from 'node:events';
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
import { buildPowerRecoveryReport, POWER_RECOVERY_ROUTE_PATH } from '../src/v7PowerRecoveryWiring.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-23T10:00:00.000Z');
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
    'SETTINGS_V7_MISSION_SEARCH', 'V7_MISSION', 'V7_MISSION_LOAD_REQUESTS', 'V7_MISSION_STATES',
    'V7_MISSION_RECONCILE_OUTCOMES', 'settingsV7MissionUi', 'settingsV7MissionHtml',
    'settingsV7MissionBodyHtml', 'paintSettingsV7MissionPanel', 'loadSettingsV7Mission',
    'refreshSettingsV7Mission', 'v7MissionFilteredRows', 'handleSettingsV7MissionInput',
    'handleSettingsV7MissionChange', 'v7MissionNightConfigFromForm', 'previewV7MissionNightShift',
    'startV7MissionNightShift', 'tickV7MissionNightShift', 'stopV7MissionNightShift',
    'decideV7MissionApproval', 'reconcileV7MissionNightShift', 'resumeV7MissionNightShift',
    'v7MissionUiError', 'v7MissionSpendShort', 'v7MissionRowHtml', 'v7MissionReportHtml',
    'v7MissionRuntimeHtml', 'v7MissionNightShiftHtml', 'v7MissionNightPreviewHtml',
    'v7MissionApprovalImpactText', 'v7MissionNightShiftValid', 'v7MissionMissionValid',
    'v7MissionReportValid', 'v7MissionReconciliationEntries',
    'SETTINGS_SCHEDULES_SEARCH', 'V7_SCHEDULES', 'V7_SCHEDULES_FREQUENCIES', 'V7_SCHEDULES_WEEKDAYS',
    'settingsSchedulesUi', 'settingsSchedulesHtml', 'settingsSchedulesBodyHtml', 'paintSettingsSchedulesPanel',
    'loadSettingsSchedules', 'refreshSettingsSchedules', 'loadSchedulesHistory', 'toggleScheduleHistory',
    'handleSettingsSchedulesInput', 'handleSettingsSchedulesChange', 'v7SchedulesUiError',
    'v7SchedulesFormBuild', 'v7SchedulesRecurrenceText', 'v7SchedulesItemHtml', 'v7SchedulesListHtml',
    'v7SchedulesHistoryPanelHtml', 'v7SchedulesPreviewHtml', 'v7SchedulesFormSectionHtml',
    'v7SchedulesOccurrenceHtml', 'v7SchedulesListValid', 'v7SchedulesPreviewValid', 'v7SchedulesHistoryValid',
    'previewScheduleRule', 'submitScheduleForm', 'beginScheduleEdit', 'cancelScheduleEdit',
    'pauseSchedule', 'resumeSchedule', 'skipNextScheduleOccurrence', 'deleteSchedule',
    'v7SchedulesLocalInputValue', 'v7SchedulesFindItem',
    'SETTINGS_REMOTE_SEARCH', 'V7_REMOTE', 'settingsRemoteUi', 'settingsRemoteHtml',
    'settingsRemoteBodyHtml', 'paintSettingsRemotePanel', 'loadSettingsRemote',
    'refreshSettingsRemote', 'v7RemoteUiError', 'v7RemoteShapeError',
    'v7RemotePairingValid', 'v7RemoteStatusValid', 'v7RemoteScopesValid',
    'v7RemotePairingsValid', 'v7RemoteDevicesValid', 'v7RemoteCommandsValid',
    'v7RemoteAuditValid', 'v7RemoteTravelValid', 'v7RemoteShortJson',
    'v7RemoteBadgeClass', 'v7RemoteScopesText',
    'handleSettingsRemoteInput', 'handleSettingsRemoteChange', 'createRemotePairing',
    'cancelRemotePairing', 'loadRemotePairingDetail', 'toggleRemotePairingDetail',
    'prefillRemoteClaim', 'claimRemotePairing', 'confirmRemotePairing',
    'revokeRemoteDevice', 'revokeRemoteCredential', 'sweepRemote',
    'copyRemoteChallenge', 'v7RemoteAfterMutation',
    'powerRecoveryUi', 'loadPowerRecovery', 'refreshPowerRecovery', 'renderRemote', 'loadRemote',
    'powerRecoveryView', 'powerRecoveryPanelHtml', 'powerRecoveryBodyHtml', 'paintPowerRecoveryPanel',
    'powerRecoveryText', 'powerRecoveryStatusLabel', 'powerRecoveryBadgeClass', 'powerRecoveryLocalizedLabel',
    'powerRecoveryChecksHtml', 'powerRecoveryCapabilitiesHtml', 'powerRecoveryStateHtml', 'powerRecoveryModelsHtml',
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
  setNavViewForTest: (view) => { nav = nav ? { ...nav, route: { ...nav.route, view } } : { route: { workspaceId: 'w1', experience: 'chat', view, projectId: null, conversationId: null, folderId: null } }; },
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


// Build a realistic owner-route payload (real evaluator output + route/actor
// fields just like v7PowerRecoveryWiring.js adds in the HTTP response).
function routePayload(over = {}) {
  const report = buildPowerRecoveryReport({ now: NOW, ...(over.reportInput ? { powerRecoveryInput: over.reportInput } : {}) });
  return {
    ...report,
    route: { method: 'GET', path: POWER_RECOVERY_ROUTE_PATH },
    actor: { source: 'verified_session', userId: 'u_w620', accountId: 'a_w620' },
  };
}

function powerRecoveryHandler(h, payload) {
  return ({ pathname, method, jsonResponse }) => {
    assert.equal(method, 'GET', 'the UI must only ever GET the power-recovery route');
    if (pathname === POWER_RECOVERY_ROUTE_PATH) return jsonResponse(payload(), 200);
    return jsonResponse({ error: 'unexpected v7 route in this test', code: 'test/unexpected' }, 404);
  };
}

function readinessCalls(h) {
  return h.fetchDetails.filter((call) => call.raw.split('?')[0].endsWith(POWER_RECOVERY_ROUTE_PATH));
}

function panelSlice(html) {
  const start = html.indexOf('data-power-recovery-panel="1"');
  assert.ok(start > 0, 'the Device Power & Recovery panel is present');
  const from = html.lastIndexOf('<section', start);
  const end = html.indexOf('</section>', start);
  assert.ok(from > 0 && end > from, 'the panel has a complete section element');
  return html.slice(from, end + '</section>'.length);
}

async function loadPanel(h) {
  // Mirrors the real view-open dispatch: loadRemote() renders the My Devices
  // view, then loadCurrentView() starts the single power-recovery GET.
  await h.api.loadRemote();
  h.api.loadPowerRecovery().catch(() => {});
  await waitFor(() => h.api.powerRecoveryUi.loaded && (h.api.powerRecoveryUi.data || h.api.powerRecoveryUi.error || h.api.powerRecoveryUi.blocked), 'power recovery load');
  await tick();
  // In the VM the innerHTML string is not parsed into child elements, so
  // explicitly redraw the view from the loaded state (as paint would in the browser).
  h.api.renderRemote();
  return h.getElement('#v3-view').innerHTML;
}

// ===========================================================================
// VM 1 — English default: honest untested, on-open GET only, no action buttons
// ===========================================================================
test('W620 UI VM: My Devices panel shows honest defaults (verdict/checks/caps/matrix untested, Intel MacBookPro16,1 untested), one GET on open, no action buttons, no fake ready', async () => {
  let payloadCalls = 0;
  const h2 = createHarness({ width: 390, onV7: powerRecoveryHandler(null, () => { payloadCalls += 1; return routePayload(); }) });
  const html = await loadPanel(h2);
  const panel = panelSlice(html);

  assert.match(panel, /id="v3-power-recovery"/);
  assert.match(panel, /data-power-recovery-read-only="1"/);
  assert.match(panel, /Device Power &amp; Recovery/);
  assert.match(panel, /data-power-recovery-owner-note="1"/);
  assert.match(panel, /Owner-only\./);
  assert.match(panel, /data-power-recovery-verdict="untested"[^>]*>Untested</);
  assert.equal(panel.includes('data-power-recovery-verdict="ready"'), false, 'default UI must not claim ready');
  assert.equal((panel.match(/data-power-recovery-check="/g) || []).length, 12);
  assert.equal((panel.match(/data-power-recovery-check-status="untested"/g) || []).length, 12);
  assert.equal((panel.match(/data-power-recovery-capability="/g) || []).length, 9);
  assert.equal((panel.match(/data-power-recovery-capability-status="untested"/g) || []).length, 9);
  assert.equal((panel.match(/data-power-recovery-model="/g) || []).length, 5);
  assert.equal((panel.match(/data-power-recovery-model-status="untested"/g) || []).length, 5);
  assert.match(panel, /data-power-recovery-model="macbook-pro-16-2019-intel"/);
  assert.match(panel, /MacBookPro16,1/);
  assert.match(panel, /data-power-recovery-state="unreachable"[^>]*>Unreachable</);
  assert.match(panel, /data-power-recovery-relay-status="untested"/);
  assert.match(panel, /data-power-recovery-provenance="absent_default"/);
  assert.match(panel, /no polling timer/i);
  assert.match(panel, /No action buttons/i);

  // No wake / AC / lock / sleep / restart / shutdown buttons: the only button
  // in the loaded panel is the read-only Refresh (an explicit GET).
  const buttons = panel.match(/<button\b[^>]*>/g) || [];
  assert.equal(buttons.length, 1, 'only one button (Refresh) is rendered');
  assert.match(buttons[0], /data-power-recovery-refresh="1"/);
  assert.equal(/data-power-recovery-action/i.test(panel), false);

  // One GET to the real readiness path on open; no other route/method touched.
  const calls = readinessCalls(h2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].body, null);
  assert.equal(new URL(calls[0].raw, 'http://127.0.0.1:3995').search, '', 'the UI appends no query facts');
  assert.equal(payloadCalls, 1);

  // Re-render does not fetch again, and stepping every pending timer does not
  // trigger polling. (The harness setInterval is inert, and source scan below
  // also asserts no setInterval was introduced for this panel.)
  h2.api.renderRemote();
  assert.equal(readinessCalls(h2).length, 1);
  for (const timer of h2.pendingTimers()) {
    try { await h2.runTimer(timer); } catch { /* unrelated timer */ }
  }
  await tick();
  assert.equal(readinessCalls(h2).length, 1, 'no timer-driven polling');
  assert.equal(h2.api.powerRecoveryUi.data.verdict, 'untested');
});

test('W620 UI VM: an explicit Refresh click is a single GET; no POST or action call is ever made', async () => {
  const h = createHarness({ width: 390, onV7: powerRecoveryHandler(null, () => routePayload()) });
  h.api.setNavViewForTest('remote');
  await loadPanel(h);
  assert.equal(readinessCalls(h).length, 1);
  const target = { dataset: { powerRecoveryRefresh: '1' }, closest(selector) { return selector === 'button, [data-suggestion]' ? target : null; } };
  h.api.handleViewClick({ target, preventDefault() {} });
  await waitFor(() => readinessCalls(h).length === 2, 'refresh GET');
  await tick();
  assert.equal(readinessCalls(h).length, 2);
  assert.ok(readinessCalls(h).every((call) => call.method === 'GET' && call.body === null));
  assert.equal(h.fetchDetails.some((call) => call.raw.includes('/api/v1/v7/power-recovery/') && call.method !== 'GET'), false);
});

test('W620 UI VM: signed-in non-owner sends NO power-recovery request and sees an owner-only note; a server 403 fails closed and clears data', async () => {
  const h = createHarness({ width: 390, onV7: powerRecoveryHandler(null, () => routePayload()) });
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: false };
  await h.api.loadRemote();
  await h.api.loadPowerRecovery();
  await tick();
  h.api.renderRemote();
  assert.equal(readinessCalls(h).length, 0, 'no request is sent for a positively identified non-owner');
  assert.equal(h.api.powerRecoveryUi.blocked, 'owner');
  let html = h.getElement('#v3-view').innerHTML;
  assert.match(panelSlice(html), /data-power-recovery-blocked="owner-only"/);
  assert.match(panelSlice(html), /Owner-only/);
  assert.equal(h.api.powerRecoveryUi.data, null);

  const h403 = createHarness({ width: 390, onV7: ({ pathname, method, jsonResponse }) => jsonResponse({ error: 'forbidden', code: 'authz/route-not-wired' }, 403) });
  await h403.api.loadRemote();
  await h403.api.loadPowerRecovery();
  await waitFor(() => h403.api.powerRecoveryUi.blocked === 'owner', 'server 403 blocked state');
  await tick();
  h403.api.renderRemote();
  html = h403.getElement('#v3-view').innerHTML;
  assert.match(panelSlice(html), /data-power-recovery-blocked="owner-only"/);
  assert.equal(h403.api.powerRecoveryUi.data, null);
  assert.equal(readinessCalls(h403).length, 1, 'the request was sent on the owner hint, then refused');
});

test('W620 UI VM: an invalid / falsely-ready response fails closed to a generic error (no partial Ready paint)', async () => {
  const h = createHarness({ width: 390, onV7: powerRecoveryHandler(null, () => ({
    ...routePayload(), readOnly: false, actionsAvailable: true, verdict: 'ready',
  })) });
  await h.api.loadRemote();
  await h.api.loadPowerRecovery();
  await waitFor(() => h.api.powerRecoveryUi.error === 'invalid', 'invalid response error');
  await tick();
  h.api.renderRemote();
  const panel = panelSlice(h.getElement('#v3-view').innerHTML);
  assert.match(panel, /data-power-recovery-error="invalid"/);
  assert.match(panel, /unexpected power-recovery response/i);
  assert.equal(panel.includes('data-power-recovery-verdict="ready"'), false);
  assert.equal(h.api.powerRecoveryUi.data, null);
  assert.equal(readinessCalls(h).length, 1);
});

// ===========================================================================
// VM 2 — Arabic labels / RTL and 390px markup
// ===========================================================================
test('W620 UI VM: Arabic locale renders RTL titles/labels/statuses with the untested default at 390px and no fixed-width inline layout', async () => {
  const h = createHarness({ width: 390, onV7: powerRecoveryHandler(null, () => routePayload()) });
  h.documentElement.lang = 'ar';
  h.documentElement.dir = 'rtl';
  const html = await loadPanel(h);
  const panel = panelSlice(html);
  assert.equal(h.documentElement.dir, 'rtl');
  assert.equal(h.context.document.documentElement.lang, 'ar');
  assert.match(panel, /طاقة الجهاز والاستعادة/);
  assert.match(panel, /للقراءة فقط/);
  assert.match(panel, /Owner-only|للمالك فقط/);
  assert.match(panel, /data-power-recovery-verdict="untested"[^>]*>غير مُختبر</);
  assert.match(panel, /فحوصات الجاهزية/);
  assert.match(panel, /توفر القدرات/);
  assert.match(panel, /حالة الطاقة/);
  assert.match(panel, /حالة المرحّل/);
  assert.match(panel, /مصفوفة الاستعادة لكل طراز/);
  assert.match(panel, /MacBookPro16,1/);
  assert.equal((panel.match(/data-power-recovery-check="/g) || []).length, 12);
  assert.equal((panel.match(/data-power-recovery-capability="/g) || []).length, 9);
  assert.equal(/data-power-recovery-verdict="ready"/.test(panel), false);
  // 390px-safe markup: the panel adds no inline fixed pixel width/min-width.
  assert.equal(/style="[^"]*(?:min-)?width\s*:/i.test(panel), false, 'no inline fixed width in the panel');
  assert.match(panel, /class="table-wrap"/, 'the matrix table is wrapped in the scroll container');
  assert.match(panel, /class="message-table"/);
  // Arabic failure state is translated too.
  const hErr = createHarness({ width: 390, onV7: ({ jsonResponse }) => jsonResponse({ error: 'x' }, 500) });
  hErr.documentElement.lang = 'ar'; hErr.documentElement.dir = 'rtl';
  await hErr.api.loadRemote();
  await hErr.api.loadPowerRecovery();
  await waitFor(() => hErr.api.powerRecoveryUi.error === 'error', 'arabic error state');
  await tick(); hErr.api.renderRemote();
  assert.match(panelSlice(hErr.getElement('#v3-view').innerHTML), /تعذّر قراءة طاقة الجهاز والاستعادة/);
});

test('W620 UI VM: rendered data comes only from the response; user/device/query fields are not sent and no raw response secrets are echoed', async () => {
  const h = createHarness({ width: 390, onV7: powerRecoveryHandler(null, () => routePayload()) });
  const html = await loadPanel(h);
  const panel = panelSlice(html);
  // Every request in this flow is a GET; the only power-recovery request has
  // no body and no query string (no facts, clock, owner or verdict in the URL).
  assert.ok(h.fetchDetails.every((call) => call.method === 'GET'));
  const calls = readinessCalls(h);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].raw, POWER_RECOVERY_ROUTE_PATH);
  // The panel never echoes secret-looking fields or internal paths.
  assert.equal(/password|passphrase|api[_-]?key|secret\s*[:=]|bearer\s+[a-z0-9]/i.test(panel), false);
});

test('W620 UI source scope: the power-recovery UI block adds no setInterval/setTimeout polling, no HTTP write helper, no action endpoint', () => {
  const start = SOURCE.indexOf('const POWER_RECOVERY_ROUTE =');
  const end = SOURCE.indexOf('async function createPairingCode()', start);
  assert.ok(start > 0 && end > start, 'power-recovery UI block located');
  const block = SOURCE.slice(start, end);
  assert.equal(/\bsetInterval\s*\(/.test(block), false);
  assert.equal(/\bsetTimeout\s*\(/.test(block), false);
  assert.equal(/\bpost\s*\(/.test(block), false);
  assert.equal(/\bpatch\s*\(/.test(block), false);
  assert.equal(/\bfetch\s*\(/.test(block), false);
  assert.equal(/method\s*:\s*['"]POST['"]/i.test(block), false);
  assert.match(block, /\/api\/v1\/v7\/power-recovery\/readiness/);
  assert.ok(SOURCE.includes("else if (state.view === 'remote') { await loadRemote(); loadPowerRecovery().catch(() => {}); }"), 'view-open dispatch triggers exactly one read-only load');
  assert.equal(/\/api\/v1\/v7\/power-recovery\/(?!readiness)/.test(block), false, 'no other power-recovery endpoint is referenced');
});


// ===========================================================================
// Opt-in Chromium E2E — real temp runtime, loopback IdP, Arabic + 390px
// ===========================================================================
const RUN_LIVE = process.env.SHALL_V10_PWR_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_PWR_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V10_PWR_UI_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(HERE, '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W620 Power Recovery UI E2E: set SHALL_V10_PWR_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w620ui.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = ['w620', 'ui-live', 'test-only-secret'].join('-');
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W620 Power Recovery UI Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w620-ui-owner', email: 'w620-ui-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w620-ui.png',
});
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w620-ui-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w620-ui-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w620-ui-live-verified-identity' },
  });
}

test('W620 Power Recovery UI live E2E — real Chromium, temp createApp, owner sign-in, EN 1440/390 + Arabic RTL, one GET on open, no polling, no action controls', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'v10-pwr-readonly-ui-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true, browser: null,
    viewportProof: {}, requests: [], consoleErrors: [], pageErrors: [], serverErrors: [], screenshots: [],
    limits: [
      'Headless Chromium desktop 1440x900 and mobile 390x844 viewport emulation only; no physical device, screen reader or real hardware/power probe.',
      'Temp in-memory SQLite + fresh temp dataDir + loopback test IdP. No owner data, provider, device or Keychain/SecureStore is touched.',
      'All facts/evidence are absent (default): verdict untested, state unreachable, relay untested, matrix 70/70 untested. No ready/power action claim.',
      'A throwing pluginConnectionVaultFactory sentinel makes any Keychain vault creation fail the test; no plugin connection route is called.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };
  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = '';
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w620-ui-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w620-pwr-ui-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE; delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const clock = { now: NOW };
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => ({}), v7HardwareJobs: () => [], v7HardwareLoadedModels: () => [],
      v7WatchdogTickMs: 0,
      // Keychain-free sentinel: any Keychain/SecureStore vault creation throws.
      pluginConnectionVaultFactory: () => { throw new Error('W620 UI E2E is keychain-free: credential vault must never be created'); },
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const readinessRequests = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/v1/v7/power-recovery')) {
        readinessRequests.push({ method: request.method(), url: request.url(), postData: request.postData() });
      }
    });
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });

    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);
    ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.ok(ws, 'signed-in route carries the workspace');

    // Open the owner-visible view: try the URL route first; if the runtime
    // does not carry view=remote in the URL, click the sidebar's Remote
    // Control entry instead.
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&view=remote`, { waitUntil: 'domcontentloaded' });
    await settleNetwork(page);
    if (await page.locator('[data-power-recovery-panel="1"]').count() === 0) {
      const navEntry = page.locator('#v3-sidebar-groups [data-view="remote"], #v3-nav [data-view="remote"]').first();
      await navEntry.click();
    }
    await page.waitForSelector('[data-power-recovery-panel="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-power-recovery-verdict="untested"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    assert.equal(readinessRequests.length, 1, 'exactly one power-recovery GET on open');
    assert.equal(readinessRequests[0].method, 'GET');
    assert.equal(new URL(readinessRequests[0].url).pathname, POWER_RECOVERY_ROUTE_PATH);
    assert.equal(new URL(readinessRequests[0].url).search, '');
    assert.equal(readinessRequests[0].postData, null);

    const readView = async () => page.evaluate(() => {
      const panel = document.querySelector('[data-power-recovery-panel="1"]');
      const all = (sel) => [...document.querySelectorAll(sel)];
      const buttons = panel ? [...panel.querySelectorAll('button')] : [];
      // H04/H08 contextual-help hook map (SW-596/SW-627) injects a read-only
      // `.help-q[data-help-trigger]` sibling beside every control in this panel.
      // They are help triggers, not actions, so the "only Refresh" assertion
      // counts real action buttons and records the help triggers separately.
      const helpTriggerButtons = buttons.filter((b) => b.hasAttribute('data-help-trigger'));
      const actionButtons = buttons.filter((b) => !b.hasAttribute('data-help-trigger'));
      return {
        title: panel?.querySelector('#v3-power-recovery-title')?.textContent || '',
        verdict: panel?.querySelector('[data-power-recovery-verdict]')?.getAttribute('data-power-recovery-verdict') || '',
        verdictText: panel?.querySelector('[data-power-recovery-verdict]')?.textContent || '',
        checks: all('[data-power-recovery-check]').length,
        checksUntested: all('[data-power-recovery-check-status="untested"]').length,
        capabilities: all('[data-power-recovery-capability]').length,
        capabilitiesUntested: all('[data-power-recovery-capability-status="untested"]').length,
        models: all('[data-power-recovery-model]').length,
        modelsUntested: all('[data-power-recovery-model-status="untested"]').length,
        intelText: panel?.querySelector('[data-power-recovery-model="macbook-pro-16-2019-intel"]')?.textContent || '',
        intelStatus: panel?.querySelector('[data-power-recovery-model="macbook-pro-16-2019-intel"]')?.getAttribute('data-power-recovery-model-status') || '',
        stateText: panel?.querySelector('[data-power-recovery-state]')?.textContent || '',
        relayText: panel?.querySelector('[data-power-recovery-relay-status]')?.textContent || '',
        ownerNote: panel?.querySelector('[data-power-recovery-owner-note]')?.textContent || '',
        toolbarText: panel?.querySelector('[data-power-recovery-toolbar]')?.textContent || '',
        noActions: panel?.querySelector('[data-power-recovery-no-actions]')?.textContent || '',
        buttonCount: actionButtons.length,
        helpTriggerButtonCount: helpTriggerButtons.length,
        helpTriggerButtonsAllReadOnly: helpTriggerButtons.every((b) => b.classList.contains('help-q')),
        nonRefreshButtons: actionButtons.filter((b) => !b.hasAttribute('data-power-recovery-refresh')).map((b) => b.textContent),
        actionAttrCount: panel?.querySelectorAll('[data-power-recovery-action]').length || 0,
        html: panel?.outerHTML || '',
        docDir: document.documentElement.dir,
        docLang: document.documentElement.lang,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        panelScrollWidth: panel?.scrollWidth || 0,
        panelClientWidth: panel?.clientWidth || 0,
        viewportWidth: window.innerWidth,
      };
    });

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.evaluate(() => document.querySelector('[data-power-recovery-panel="1"]')?.scrollIntoView({ block: 'start' }));
      await sleep(150);
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };

    const en1440 = await readView();
    assert.match(en1440.title, /Device Power & Recovery/);
    assert.equal(en1440.verdict, 'untested');
    assert.match(en1440.verdictText, /Untested/);
    assert.equal(en1440.checks, 12);
    assert.equal(en1440.checksUntested, 12);
    assert.equal(en1440.capabilities, 9);
    assert.equal(en1440.capabilitiesUntested, 9);
    assert.equal(en1440.models, 5);
    assert.equal(en1440.modelsUntested, 5);
    assert.match(en1440.intelText, /MacBookPro16,1/);
    assert.equal(en1440.intelStatus, 'untested');
    assert.match(en1440.ownerNote, /Owner-only/);
    assert.match(en1440.stateText, /Unreachable/);
    assert.match(en1440.relayText, /Untested/);
    assert.match(en1440.noActions, /No action buttons/);
    assert.equal(en1440.buttonCount, 1);
    assert.deepEqual(en1440.nonRefreshButtons, []);
    assert.equal(en1440.actionAttrCount, 0);
    assert.equal(en1440.docScrollWidth <= en1440.docClientWidth + 1, true, `no document horizontal overflow at 1440: ${en1440.docScrollWidth}/${en1440.docClientWidth}`);
    assert.equal(en1440.panelScrollWidth <= en1440.panelClientWidth + 1, true, `panel fits at 1440: ${en1440.panelScrollWidth}/${en1440.panelClientWidth}`);
    await shot('v10-pwr-recovery-1440-en.png');
    evidence.viewportProof.en1440 = { ...en1440, html: undefined };

    // No polling: idle > 1s and no additional request appears.
    await sleep(1300);
    assert.equal(readinessRequests.length, 1, 'no polling after initial GET');

    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    const en390 = await readView();
    assert.equal(en390.verdict, 'untested');
    assert.equal(en390.checks, 12);
    assert.equal(en390.models, 5);
    assert.equal(en390.docScrollWidth <= en390.docClientWidth + 1, true, `no document horizontal overflow at 390: ${en390.docScrollWidth}/${en390.docClientWidth}`);
    assert.equal(en390.bodyScrollWidth <= en390.viewportWidth + 1, true, `no body horizontal overflow at 390: ${en390.bodyScrollWidth}/${en390.viewportWidth}`);
    assert.equal(en390.panelScrollWidth <= en390.panelClientWidth + 1, true, `panel fits at 390: ${en390.panelScrollWidth}/${en390.panelClientWidth}`);
    await shot('v10-pwr-recovery-390-en.png');
    evidence.viewportProof.en390 = { ...en390, html: undefined };

    // Arabic: persist the locale, reload the same view, assert RTL + Arabic labels.
    await page.evaluate(() => { localStorage.setItem('shall.v3.locale', 'ar'); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-power-recovery-panel="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 30000 });
    await page.waitForSelector('[data-power-recovery-verdict="untested"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    const ar390 = await readView();
    assert.equal(ar390.docDir, 'rtl');
    assert.equal(ar390.docLang, 'ar');
    assert.match(ar390.title, /طاقة الجهاز والاستعادة/);
    assert.match(ar390.verdictText, /غير مُختبر/);
    assert.match(ar390.intelText, /MacBookPro16,1/);
    assert.equal(ar390.verdict, 'untested');
    assert.equal(ar390.checks, 12);
    assert.equal(ar390.capabilities, 9);
    assert.equal(ar390.models, 5);
    assert.equal(ar390.intelStatus, 'untested');
    assert.match(ar390.stateText, /غير قابل للوصول/);
    assert.match(ar390.relayText, /غير مُختبر/);
    assert.match(ar390.noActions, /لا أزرار إجراء/);
    assert.equal(ar390.buttonCount, 1);
    assert.deepEqual(ar390.nonRefreshButtons, []);
    assert.equal(ar390.docScrollWidth <= ar390.docClientWidth + 1, true, `no document horizontal overflow (ar, 390): ${ar390.docScrollWidth}/${ar390.docClientWidth}`);
    assert.equal(ar390.panelScrollWidth <= ar390.panelClientWidth + 1, true, `panel fits (ar, 390): ${ar390.panelScrollWidth}/${ar390.panelClientWidth}`);
    await shot('v10-pwr-recovery-390-ar.png');
    evidence.viewportProof.ar390 = { ...ar390, html: undefined };

    // All recorded power-recovery requests are plain GETs with no body.
    assert.ok(readinessRequests.every((r) => r.method === 'GET' && r.postData === null && new URL(r.url).search === ''));
    assert.ok(readinessRequests.length >= 2, 'one GET on first open + one after the reload');
    evidence.requests = readinessRequests;
    // No Keychain route / no plugin connection route was involved and no
    // unexpected server/paging error appeared for the power-recovery flow.
    evidence.pageErrors = [...evidence.pageErrors];
    assert.deepEqual(evidence.pageErrors, []);
    assert.equal(evidence.serverErrors.some((line) => line.includes('/power-recovery')), false);
    assert.equal(evidence.serverErrors.some((line) => line.includes('/plugins/connections')), false);
    assert.equal(evidence.consoleErrors.length, 0, `console errors: ${evidence.consoleErrors.join(' | ')}`);
    evidence.ok = true;
    assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE lower(key) LIKE '%power%'").get().c, 0);
    writeEvidence();
  } finally {
    writeEvidence();
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
    if (server) { try { await new Promise((res) => server.close(res)); } catch { /* best effort */ } }
    if (runtime) { try { runtime.db.close(); } catch { /* already closed */ } }
    if (idp) { try { await idp.close(); } catch { /* best effort */ } }
    if (tempBase) { try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ } }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    void REPO_ROOT; void HERE;
  }
});
