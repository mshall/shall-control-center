// V7 Schedules UI — Settings → Schedules card (real /api/v1/schedules routes)
//
// Node VM tests run the REAL v3-client.js / v3-style.css source with the real
// pure modules injected and a mocked fetch boundary. No network and no browser
// is needed. The opt-in Chromium proof lives in v7-schedules-ui-live-e2e.test.js.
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

const countOf = (text, needle) => text.split(needle).length - 1;



// ---------------------------------------------------------------------------
// Shared fixture helpers for the real /api/v1/schedules route contract.
// Shapes mirror packages/shall-product/src/schedules.js view/occurrence/run/event.
// ---------------------------------------------------------------------------
function jsonResponse(payload, status = 200) {
  const text = JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}
const clone = (value) => JSON.parse(JSON.stringify(value));
const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse('2026-12-22T10:00:00.000Z');

function occurrence(occurrenceId, ms, extra = {}) {
  const n = iso(ms);
  return {
    occurrenceId, nominalAt: n, scheduledFor: n,
    localNominal: n.slice(0, 19), localScheduledFor: n.slice(0, 19),
    timezone: 'UTC', utcOffsetMinutes: 0, quietDeferred: false,
    persistedStatus: null, catchUp: false, ...extra,
  };
}
function scheduleFixture(extra = {}) {
  const id = extra.id || 'sched_1';
  const next = extra.nextOccurrences || [
    occurrence('occ_1a', T0 + 3600000),
    occurrence('occ_1b', T0 + 90000000),
    occurrence('occ_1c', T0 + 176400000),
  ];
  return {
    id, ownerUserId: 'owner-1', tenantId: 't1', workspaceId: 'w1', projectId: 'p1',
    title: 'Nightly evidence archive', instructions: 'Archive last night evidence.',
    timezone: 'UTC', recurrence: { freq: 'daily', interval: 1, hour: 9, minute: 0 },
    startsAt: iso(T0), expiresAt: null, quietHours: null,
    actionSafety: 'safe', overlapPolicy: 'skip', failurePolicy: 'retry', failureMaxRetries: 2,
    missedRunPolicy: 'catch_up_once', state: 'active', status: 'active',
    pausedAt: null, pausedBy: null, pauseReason: null, revision: 3,
    createdAt: iso(T0), updatedAt: iso(T0), deletedAt: null, deletedBy: null,
    nextOccurrences: next, ...extra,
  };
}
function historyFixture(id, extra = {}) {
  return {
    scheduleId: id, status: 'active', revision: 3,
    events: [
      { id: 'sevt_1', scheduleId: id, occurrenceId: null, runId: null, type: 'created', actorUserId: 'owner-1', detail: { revision: 1, title: 'Nightly evidence archive' }, createdAt: iso(T0 - 20000) },
      { id: 'sevt_2', scheduleId: id, occurrenceId: null, runId: null, type: 'paused', actorUserId: 'owner-1', detail: { revision: 2 }, createdAt: iso(T0 - 10000) },
      { id: 'sevt_3', scheduleId: id, occurrenceId: null, runId: null, type: 'resumed', actorUserId: 'owner-1', detail: { revision: 3 }, createdAt: iso(T0 - 5000) },
    ],
    occurrences: [
      { id: 'occ_1a', scheduleId: id, nominalAt: iso(T0 + 3600000), scheduledFor: iso(T0 + 3600000), status: 'skipped', catchUp: false, createdAt: iso(T0), updatedAt: iso(T0), completedAt: iso(T0) },
      { id: 'occ_1b', scheduleId: id, nominalAt: iso(T0 + 90000000), scheduledFor: iso(T0 + 90000000), status: 'pending', catchUp: false, createdAt: iso(T0), updatedAt: iso(T0), completedAt: null },
    ],
    runs: [
      { id: 'srun_1', scheduleId: id, occurrenceId: 'occ_1a', attempt: 1, status: 'queued', idempotencyKey: 'occ_1a:attempt:1', catchUp: false, requiresApproval: false, queuedAt: iso(T0), startedAt: null, finishedAt: null, error: null },
    ],
    ...extra,
  };
}
function previewFixture() {
  return {
    timezone: 'UTC', from: iso(T0), count: 3,
    occurrences: [
      { nominalAt: iso(T0 + 3600000), scheduledFor: iso(T0 + 3600000), localNominal: '2026-12-22T11:00:00', localScheduledFor: '2026-12-22T11:00:00', timezone: 'UTC', utcOffsetMinutes: 0, quietDeferred: false },
      { nominalAt: iso(T0 + 90000000), scheduledFor: iso(T0 + 93600000), localNominal: '2026-12-23T11:00:00', localScheduledFor: '2026-12-23T12:00:00', timezone: 'UTC', utcOffsetMinutes: 0, quietDeferred: true },
      { nominalAt: iso(T0 + 176400000), scheduledFor: iso(T0 + 176400000), localNominal: '2026-12-24T11:00:00', localScheduledFor: '2026-12-24T11:00:00', timezone: 'UTC', utcOffsetMinutes: 0, quietDeferred: false },
    ],
    truncated: false,
  };
}

function makeScheduleServer(initialItems) {
  const server = {
    requests: [], writes: [],
    items: initialItems || [scheduleFixture()],
    history: {}, seq: 0,
    previewResult: previewFixture(),
    override: null, reject: null,
  };
  for (const item of server.items) if (!server.history[item.id]) server.history[item.id] = historyFixture(item.id);
  server.find = (id) => server.items.find((item) => item.id === id) || null;
  server.nextOccurrencesFor = (id) => [1, 2, 3].map((n) => occurrence(`occ_${id}_${n}`, T0 + n * 3600000));
  server.handle = ({ method, pathname, search = '', body = null }) => {
    let parsed = null;
    if (body != null) { try { parsed = JSON.parse(body); } catch { parsed = body; } }
    const record = { method, pathname, search, body: parsed };
    server.requests.push(record);
    if (method !== 'GET') server.writes.push(record);
    if (typeof server.override === 'function') {
      const overridden = server.override({ method, pathname, search, body: parsed });
      if (overridden !== undefined) return overridden;
    }
    if (pathname === '/api/v1/schedules' && method === 'GET') {
      const includeDeleted = new URLSearchParams(search.replace(/^\?/, '')).get('includeDeleted') === '1';
      const items = server.items.filter((item) => includeDeleted || item.status !== 'deleted').map(clone);
      return jsonResponse({ items, total: items.length });
    }
    if (pathname === '/api/v1/schedules' && method === 'POST') {
      if (!parsed || typeof parsed !== 'object' || !parsed.workspaceId || !parsed.title || !parsed.timezone || !parsed.recurrence) {
        return jsonResponse({ error: 'workspaceId, title, timezone and recurrence are required', code: 'schedules/invalid-input', details: { field: 'title' } }, 400);
      }
      server.seq += 1;
      const id = `sched_new_${server.seq}`;
      const item = scheduleFixture({
        id, title: parsed.title, timezone: parsed.timezone, recurrence: parsed.recurrence,
        startsAt: parsed.startsAt, expiresAt: parsed.expiresAt ?? null, quietHours: parsed.quietHours ?? null,
        actionSafety: parsed.actionSafety, overlapPolicy: parsed.overlapPolicy, failurePolicy: parsed.failurePolicy,
        failureMaxRetries: parsed.failureMaxRetries, missedRunPolicy: parsed.missedRunPolicy,
        instructions: parsed.instructions ?? null, revision: 1,
        nextOccurrences: server.nextOccurrencesFor(id),
      });
      server.items.push(item);
      server.history[id] = historyFixture(id, { revision: 1, events: [
        { id: 'sevt_new_1', scheduleId: id, occurrenceId: null, runId: null, type: 'created', actorUserId: 'owner-1', detail: { revision: 1 }, createdAt: iso(T0) },
      ], occurrences: [], runs: [] });
      return jsonResponse({ schedule: clone(item) }, 201);
    }
    if (pathname === '/api/v1/schedules/preview' && method === 'POST') {
      return jsonResponse({ preview: clone(server.previewResult) });
    }
    const historyMatch = /^\/api\/v1\/schedules\/([^/]+)\/history$/.exec(pathname);
    if (historyMatch && method === 'GET') {
      const id = decodeURIComponent(historyMatch[1]);
      if (!server.history[id]) return jsonResponse({ error: 'schedule not found', code: 'schedules/not-found' }, 404);
      return jsonResponse(clone(server.history[id]));
    }
    const actionMatch = /^\/api\/v1\/schedules\/([^/]+)\/(pause|resume|skip)$/.exec(pathname);
    if (actionMatch && method === 'POST') {
      const id = decodeURIComponent(actionMatch[1]);
      const action = actionMatch[2];
      const item = server.find(id);
      if (!item) return jsonResponse({ error: 'schedule not found', code: 'schedules/not-found' }, 404);
      if (parsed && parsed.expectedRevision !== undefined && parsed.expectedRevision !== item.revision) {
        return jsonResponse({ error: 'the schedule changed since it was read', code: 'schedules/stale-revision', details: { expectedRevision: parsed.expectedRevision, revision: item.revision } }, 409);
      }
      if (action === 'pause') { item.status = 'paused'; item.state = 'paused'; item.pauseReason = 'owner_requested'; item.revision += 1; return jsonResponse({ schedule: clone(item) }); }
      if (action === 'resume') { item.status = 'active'; item.state = 'active'; item.revision += 1; return jsonResponse({ schedule: clone(item) }); }
      const index = (item.nextOccurrences || []).findIndex((entry) => entry.occurrenceId === parsed.occurrenceId);
      if (index < 0) return jsonResponse({ error: 'occurrence not found for this schedule', code: 'schedules/occurrence-not-found' }, 404);
      const skipped = item.nextOccurrences.splice(index, 1)[0];
      skipped.persistedStatus = 'skipped';
      // Real ScheduleService.skip() does not bump the schedule revision.
      item.nextOccurrences.push(occurrence(`occ_${id}_${server.seq}_next`, T0 + 200000000));
      if (server.history[id]) {
        server.history[id].events.push({ id: `sevt_skip_${server.seq}`, scheduleId: id, occurrenceId: parsed.occurrenceId, runId: null, type: 'skipped', actorUserId: 'owner-1', detail: { occurrenceId: parsed.occurrenceId }, createdAt: iso(T0) });
      }
      const result = { id: skipped.occurrenceId, scheduleId: id, nominalAt: skipped.nominalAt, scheduledFor: skipped.scheduledFor, status: 'skipped', catchUp: false, createdAt: iso(T0), updatedAt: iso(T0), completedAt: iso(T0) };
      return jsonResponse({ schedule: clone(item), occurrence: result });
    }
    const byId = /^\/api\/v1\/schedules\/([^/]+)$/.exec(pathname);
    if (byId && method === 'PATCH') {
      const id = decodeURIComponent(byId[1]);
      const item = server.find(id);
      if (!item) return jsonResponse({ error: 'schedule not found', code: 'schedules/not-found' }, 404);
      if (parsed && parsed.expectedRevision !== undefined && parsed.expectedRevision !== item.revision) {
        return jsonResponse({ error: 'the schedule changed since it was read', code: 'schedules/stale-revision', details: { expectedRevision: parsed.expectedRevision, revision: item.revision } }, 409);
      }
      const updatable = ['title', 'instructions', 'timezone', 'recurrence', 'startsAt', 'expiresAt', 'quietHours', 'actionSafety', 'overlapPolicy', 'failurePolicy', 'failureMaxRetries', 'missedRunPolicy'];
      for (const key of updatable) if (Object.prototype.hasOwnProperty.call(parsed, key)) item[key] = parsed[key];
      item.revision += 1;
      return jsonResponse({ schedule: clone(item) });
    }
    if (byId && method === 'DELETE') {
      const id = decodeURIComponent(byId[1]);
      const item = server.find(id);
      if (!item) return jsonResponse({ error: 'schedule not found', code: 'schedules/not-found' }, 404);
      if (parsed && parsed.expectedRevision !== undefined && parsed.expectedRevision !== item.revision) {
        return jsonResponse({ error: 'the schedule changed since it was read', code: 'schedules/stale-revision', details: { expectedRevision: parsed.expectedRevision, revision: item.revision } }, 409);
      }
      item.status = 'deleted'; item.state = 'paused'; item.deletedAt = iso(T0); item.revision += 1;
      item.nextOccurrences = [];
      if (server.history[id]) {
        server.history[id].status = 'deleted';
        server.history[id].events.push({ id: 'sevt_delete', scheduleId: id, occurrenceId: null, runId: null, type: 'deleted', actorUserId: 'owner-1', detail: { revision: item.revision }, createdAt: iso(T0) });
      }
      return jsonResponse({ deleted: true, schedule: clone(item) });
    }
    return jsonResponse({ error: `schedule fixture route not found: ${method} ${pathname}`, code: 'test/not-found' }, 404);
  };
  return server;
}

function attachSchedules(h, server) {
  const baseFetch = h.context.fetch;
  h.context.fetch = async (path, opts = {}) => {
    const raw = String(path);
    const u = new URL(raw, 'http://127.0.0.1:3995');
    if (u.pathname === '/api/v1/schedules' || u.pathname.startsWith('/api/v1/schedules/')) {
      h.fetchCalls.push(raw);
      const method = String((opts && opts.method) || 'GET').toUpperCase();
      const reqBody = opts && typeof opts.body === 'string' ? opts.body : null;
      h.fetchDetails.push({ raw, method, body: reqBody });
      if (server.reject) throw server.reject;
      return server.handle({ method, pathname: u.pathname, search: u.search, body: reqBody });
    }
    return baseFetch(path, opts);
  };
  return h;
}

function scheduleRequests(server, method, pathname) {
  return server.requests.filter((entry) => entry.method === method && entry.pathname === pathname);
}
async function openSchedules(h) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsSchedulesUi.loaded && !h.api.settingsSchedulesUi.loading, 'schedules load');
  assert.equal(h.api.settingsSchedulesUi.blocked, false, 'owner fixture is not blocked');
  assert.ok(h.fetchCalls.some((line) => String(line).startsWith('/api/v1/schedules')));
}
function schedulesBody(h) { return h.api.settingsSchedulesBodyHtml(); }
function setScheduleField(h, field, value) { return h.api.handleSettingsSchedulesInput({ dataset: { schedulesField: field }, value: String(value) }); }
function setScheduleDay(h, day, checked) { return h.api.handleSettingsSchedulesInput({ dataset: { schedulesDay: String(day) }, checked: Boolean(checked) }); }
function setIncludeDeleted(h, checked) { return h.api.handleSettingsSchedulesChange({ dataset: { schedulesField: 'includeDeleted' }, checked: Boolean(checked) }); }
function fillScheduleForm(h, overrides = {}) {
  const values = {
    workspaceId: 'w1', title: 'Daily digest', timezone: 'UTC', freq: 'daily', timeOfDay: '09:30',
    interval: '1', startsAtLocal: '2026-12-23T09:00', quietStart: '22:00', quietEnd: '06:00',
    expiresAtLocal: '2026-12-31T23:59', actionSafety: 'safe', overlapPolicy: 'queue',
    failurePolicy: 'retry', failureMaxRetries: '2', missedRunPolicy: 'catch_up_once',
    instructions: 'W231 synthetic test instructions', ...overrides,
  };
  for (const [key, value] of Object.entries(values)) setScheduleField(h, key, value);
  h.api.settingsSchedulesUi.form.daysOfWeek = [];
  return values;
}

// ---------------------------------------------------------------------------
// 1. Static contract: real routes, additive card/nav, pinned counts, CSS
// ---------------------------------------------------------------------------
test('Schedules static: real /api/v1/schedules routes, additive Settings card/nav, pinned 15/20/3 counts, token-only CSS', () => {
  const h = createHarness({});
  const api = h.api;
  for (const needle of [
    'data-settings-card="schedules"', 'data-schedules-nav="schedules"', 'data-schedules-nav-group="schedules"',
    'id="v3-settings-schedules"', 'id="v3-settings-schedules-body"', 'data-schedules-owner-note="1"',
    'data-schedules-preview-result="1"', 'data-schedules-preview-occurrences="1"', 'data-schedules-form="1"',
    'data-schedules-history-panel="${esc(id)}"', 'data-schedules-pause="${esc(id)}"', 'data-schedules-resume="${esc(id)}"',
    'data-schedules-skip="${esc(id)}"', 'data-schedules-edit="${esc(id)}"', 'data-schedules-delete="${esc(id)}"',
    'data-schedules-history="${esc(id)}"', 'data-schedules-field="includeDeleted"',
    'data-schedules-history-events="1"', 'data-schedules-history-occurrences="1"', 'data-schedules-history-runs="1"',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);
  for (const route of ['/api/v1/schedules', '/api/v1/schedules/preview', '/pause', '/resume', '/skip', '/history', '/update']) {
    if (route === '/update') continue; // PATCH by id is used; the POST …/update alias is not needed
    assert.ok(SOURCE.includes(route), `source calls the real route ${route}`);
  }
  const block = sliceBetween('// V6.6 B1 — Settings → Schedules', '// V6.5 — Settings → Models');
  assert.equal(block.includes('setTimeout'), false, 'schedules card adds no timer');
  assert.equal(block.includes('setInterval'), false, 'schedules card adds no interval');
  assert.equal(block.includes('fetch(\'https://'), false, 'no external API host');
  assert.equal(block.includes('data-schedules-field="webhook"'), false, 'no invented webhook field');
  assert.equal(block.includes('/webhook'), false, 'no invented webhook route');
  assert.equal(/\bactorId\b/.test(block), false, 'no actor spoof field is sent');
  assert.ok(block.includes('no webhook field'), 'the UI is explicit that the API has no webhook field');
  assert.ok(SOURCE.includes("method: 'DELETE'"), 'soft delete goes through DELETE');
  assert.ok(SOURCE.includes('method: \'PATCH\'') || SOURCE.includes('await patch('), 'update goes through PATCH');
  assert.equal(SOURCE.includes('data-settings-section="schedules"'), false, 'schedules stays outside the canonical 15-section namespace');

  assert.equal(api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical 15-section index untouched');
  assert.equal(api.SETTINGS_NAV_IDS.length, 20, 'w202 20-entry sidebar contract untouched');
  assert.equal(api.SETTINGS_PANEL_IDS.length, 3, 'w202 supplemental panel list untouched');
  assert.ok(!api.SETTINGS_NAV_IDS.includes('schedules'), 'Schedules is additive, not injected into the pinned w202 array');
  assert.equal(api.SETTINGS_SCHEDULES_SEARCH.id, 'schedules');
  assert.ok(api.SETTINGS_SCHEDULES_SEARCH.titleEn.includes('Schedules'));
  assert.equal(api.V7_SCHEDULES.list, '/api/v1/schedules');
  assert.equal(api.V7_SCHEDULES.preview, '/api/v1/schedules/preview');
  assert.deepEqual([...api.V7_SCHEDULES_FREQUENCIES], ['daily', 'weekly']);
  assert.deepEqual([...api.V7_SCHEDULES_WEEKDAYS].map((d) => d.value), [0, 1, 2, 3, 4, 5, 6]);

  assert.ok(CSS.includes('.v7s-actions'), 'schedules CSS exists');
  assert.ok(CSS.includes('.v7s-occ-list'), 'schedules occurrence CSS exists');
  assert.ok(CSS.includes('@media (max-width: 620px)'), 'schedules mobile breakpoint exists');
  const tail = CSS.slice(CSS.indexOf('/* Schedules — additive Settings card'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'schedules CSS stays free of fixed hex colours');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets in schedules CSS');
});

// ---------------------------------------------------------------------------
// 2. Nav/search: additive grouped entry, own flag, pinned counts preserved
// ---------------------------------------------------------------------------
test('Schedules nav/search: own grouped entry and flag; legacy pinned search text, counts and current state preserved', async () => {
  const server = makeScheduleServer();
  const h = attachSchedules(createHarness({ url: CODE_BOOT }), server);
  await openSchedules(h);
  h.api.renderSettings();
  let html = h.getElement('#v3-view').innerHTML;
  assert.equal(countOf(html, 'data-settings-nav="'), 20, 'legacy 20 nav entries still exactly 20');
  assert.equal(countOf(html, 'data-v7-settings-nav="'), 1, 'w220 V7 Controls entry preserved');
  assert.equal(countOf(html, 'data-v7-data-nav="'), 1, 'w224 V7 Data entry preserved');
  assert.equal(countOf(html, 'data-v7-mission-nav="'), 1, 'w227 V7 Mission entry preserved');
  assert.equal(countOf(html, 'data-schedules-nav="'), 1, 'one additive Schedules entry');
  assert.ok(html.includes('data-schedules-nav-group="schedules"'), 'Schedules entry is in its own labelled group');
  assert.ok(html.includes('data-settings-card="schedules"'), 'Schedules card exists');
  assert.ok(html.includes('id="v3-settings-schedules-body"'), 'Schedules live body exists');
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(html), 'default Account current entry preserved');
  assert.ok(!/data-schedules-nav="schedules"[^>]*aria-current="true"/.test(html), 'Schedules is not current by default');
  assert.equal(countOf(html, 'data-settings-section='), 15, 'canonical 15 cards still rendered once');

  for (const query of ['schedules', 'schedule', 'recurring', 'quiet hours', 'overlap policy', 'soft delete', 'weekly schedule']) {
    const f = h.api.filterSettingsSections(query);
    assert.equal(f.schedulesMatch, true, `${query} matches the schedules descriptor`);
    assert.equal(f.panelMatches.length, 0, 'schedules does not leak into the pinned three-panel list');
    assert.equal(f.v7MissionMatch, false, `${query} does not match the mission descriptor`);
  }
  const f = h.api.filterSettingsSections('schedules');
  assert.equal(f.v7ControlsMatch, false);
  assert.equal(f.v7DataMatch, false);
  assert.equal(f.v7MissionMatch, false);
  h.api.setSettingsSearchQuery('schedules');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="schedules"(?![^>]*\bhidden\b)/.test(html), 'schedules card visible for its query');
  assert.ok(/data-schedules-nav="schedules"(?![^>]*\bhidden\b)/.test(html), 'schedules nav visible for its query');
  assert.ok(/data-schedules-nav="schedules"[^>]*aria-current="true"/.test(html), 'visible schedules match becomes current');
  assert.ok(/data-settings-card="v7-controls"[^>]* hidden/.test(html), 'V7 Controls hidden for a schedules query');
  assert.ok(/data-settings-card="v7-data"[^>]* hidden/.test(html), 'V7 Data hidden for a schedules query');
  assert.ok(/data-settings-card="v7-mission"[^>]* hidden/.test(html), 'V7 Mission hidden for a schedules query');
  assert.ok(h.api.settingsSearchStatusText(f).includes('matching settings panel'), 'schedules-only query status is truthful');
  assert.ok(html.includes('1 of 21 matching'), 'nav count includes the one matching additive entry');
  assert.ok(!html.includes('data-settings-nav-empty="1"'), 'schedules-only match does not show a false empty state');

  // Existing pinned query strings and totals are unchanged by the schedules descriptor.
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 controls')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 data')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 mission')), '1 matching settings panel');
  assert.equal(h.api.filterSettingsSections('v7 mission').schedulesMatch, false, 'v7 mission query does not match schedules');
  assert.equal(h.api.filterSettingsSections('v7 data').schedulesMatch, false, 'v7 data query does not match schedules');
  assert.equal(h.api.filterSettingsSections('v7 controls').schedulesMatch, false, 'v7 controls query does not match schedules');
  assert.equal(h.api.filterSettingsSections('logo motion').schedulesMatch, false, 'legacy logo motion query untouched');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('sharing')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('capture')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”');
  h.api.setSettingsSearchQuery('v7 data');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('1 of 21 matching'), 'v7 data query keeps its pinned 1 of 21 nav count');
  h.api.clearSettingsSearch({ focus: false });

  // Selecting the additive nav entry scrolls/focuses the card and survives a re-render.
  h.api.handleViewClick({ target: control({ schedulesNav: 'schedules' }), preventDefault() {} });
  assert.equal(h.api.getSettingsActiveSectionId(), 'schedules', 'schedules is a selectable nav destination');
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-schedules-nav="schedules"[^>]*aria-current="true"/.test(html), 'schedules active state survives re-render');
  assert.ok(!/data-settings-nav="account"[^>]*aria-current/.test(html), 'legacy Account is no longer current when schedules is selected');
  assert.ok(!/data-v7-data-nav="v7-data"[^>]*aria-current/.test(html), 'V7 Data is not current while schedules is selected');
  assert.ok(!/data-v7-mission-nav="v7-mission"[^>]*aria-current/.test(html), 'V7 Mission is not current while schedules is selected');
});

// ---------------------------------------------------------------------------
// 3. Load/render: real list fields, next occurrences, empty, includeDeleted,
//    malformed payload and network failure (then recovery)
// ---------------------------------------------------------------------------
test('Schedules render: GET list fields and next occurrences, empty state, includeDeleted round-trip, malformed/network fail closed and recover', async () => {
  const h0 = createHarness({ url: CODE_BOOT });
  h0.api.settingsSchedulesUi.loading = true;
  h0.api.settingsSchedulesUi.items = null;
  assert.ok(h0.api.settingsSchedulesBodyHtml().includes('data-schedules-loading="1"'), 'loading placeholder exists');
  assert.equal(h0.api.settingsSchedulesBodyHtml().includes('data-schedules-form="1"'), false, 'no form before the real list read succeeds');

  const server = makeScheduleServer([scheduleFixture()]);
  const h = attachSchedules(createHarness({ url: CODE_BOOT }), server);
  await openSchedules(h);
  const ui = h.api.settingsSchedulesUi;
  assert.equal(ui.items.length, 1);
  assert.equal(ui.total, 1);
  assert.ok(ui.loadedAt > 0);
  assert.ok(scheduleRequests(server, 'GET', '/api/v1/schedules').length >= 1);
  assert.equal(ui.form.workspaceId, 'w1', 'form defaults workspace from the route');
  assert.ok(ui.form.startsAtLocal.length > 0, 'form has a default local start');

  let html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-item="sched_1"'));
  assert.ok(html.includes('data-schedules-item-status="active"'));
  assert.ok(html.includes('data-schedules-item-title="1">Nightly evidence archive<'));
  assert.ok(html.includes('data-schedules-timezone="1">UTC<'));
  assert.ok(html.includes('every 1 day(s) at 09:00 (schedule-local)'));
  assert.ok(html.includes('Archive last night evidence.'));
  assert.ok(html.includes('max retries 2'));
  assert.ok(html.includes('catch_up_once'));
  assert.ok(html.includes('no expiry'));
  assert.ok(html.includes('data-schedules-webhook-unsupported="1"'));
  const nextStart = html.indexOf('data-schedules-next-list="1"');
  const nextEnd = html.indexOf('data-schedules-actions="1"', nextStart);
  assert.ok(nextStart > 0 && nextEnd > nextStart);
  assert.equal(countOf(html.slice(nextStart, nextEnd), 'data-schedules-occurrence='), 3, 'three next occurrences rendered');
  assert.ok(html.includes('2026-12-22 11:00:00'));
  assert.ok(html.includes('occ_1a'));
  assert.ok(html.includes('data-schedules-pause="sched_1"'));
  assert.equal(html.includes('data-schedules-resume="sched_1"'), false, 'no resume button for an active schedule');
  assert.ok(html.includes('data-schedules-skip="sched_1"'));
  assert.ok(html.includes('data-schedules-edit="sched_1"'));
  assert.ok(html.includes('data-schedules-delete="sched_1"'));
  assert.ok(html.includes('data-schedules-form="1"'));
  assert.ok(html.includes('data-schedules-refresh'));

  // empty state
  server.items = [];
  assert.equal(await h.api.refreshSettingsSchedules(), true);
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-empty="1"'));
  assert.equal(html.includes('data-schedules-item="sched_1"'), false);

  // includeDeleted round-trip
  server.items = [scheduleFixture(), scheduleFixture({ id: 'sched_del', title: 'Deleted digest', status: 'deleted', state: 'paused', deletedAt: iso(T0), nextOccurrences: [] })];
  await h.api.refreshSettingsSchedules();
  assert.equal(schedulesBody(h).includes('data-schedules-item="sched_del"'), false, 'default list excludes deleted');
  setIncludeDeleted(h, true);
  await waitFor(() => server.requests.some((r) => r.method === 'GET' && r.pathname === '/api/v1/schedules' && r.search === '?includeDeleted=1'), 'includeDeleted request');
  await waitFor(() => !h.api.settingsSchedulesUi.loading && h.api.settingsSchedulesUi.includeDeleted === true, 'includeDeleted load');
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-item="sched_del"'));
  assert.ok(html.includes('data-schedules-item-status="deleted"'));
  assert.equal(html.includes('data-schedules-delete="sched_del"'), false, 'deleted row has no delete button');
  assert.equal(html.includes('data-schedules-pause="sched_del"'), false, 'deleted row has no pause button');
  assert.equal(html.includes('data-schedules-resume="sched_del"'), false, 'deleted row has no resume button');
  setIncludeDeleted(h, false);
  await waitFor(() => h.api.settingsSchedulesUi.includeDeleted === false && !h.api.settingsSchedulesUi.loading, 'includeDeleted off');
  await h.api.refreshSettingsSchedules();

  // malformed 200 → invalid, data cleared, controls gone; recovery
  server.override = ({ method, pathname }) => (method === 'GET' && pathname === '/api/v1/schedules' ? jsonResponse({ items: 'nope', total: 1 }) : undefined);
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.listError.kind, 'invalid');
  assert.equal(ui.items, null);
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-error="list"'));
  assert.ok(html.includes('data-schedules-error-kind="invalid"'));
  assert.equal(html.includes('data-schedules-form="1"'), false, 'invalid list hides the create form');
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);

  // network failure → network kind
  server.reject = new Error('offline');
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.listError.kind, 'network');
  assert.equal(ui.items, null);
  assert.ok(schedulesBody(h).includes('data-schedules-error-kind="network"'));
  server.reject = null;

  // recovery
  assert.equal(await h.api.refreshSettingsSchedules(), true);
  assert.equal(ui.listError, null);
  assert.ok(schedulesBody(h).includes('data-schedules-item="sched_1"'));
});

// ---------------------------------------------------------------------------
// 4. Fail closed: server 401/403/404/503/malformed + zero-request non-owner
// ---------------------------------------------------------------------------
test('Schedules fail closed: 401/403 owner-only block, 404 unsupported, 503 unavailable, malformed invalid, non-owner zero requests', async () => {
  const server = makeScheduleServer();
  const h = attachSchedules(createHarness({ url: CODE_BOOT }), server);
  await openSchedules(h);
  const ui = h.api.settingsSchedulesUi;
  assert.ok(schedulesBody(h).includes('data-schedules-item="sched_1"'));

  // 403 blocks the whole card and clears state + forms
  server.override = () => jsonResponse({ error: 'not owner', code: 'authz/forbidden' }, 403);
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.blocked, true);
  assert.equal(ui.items, null);
  assert.equal(ui.historyId, null);
  let html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-blocked="1"'));
  assert.ok(html.includes('data-schedules-owner-only-blocked="1"'));
  assert.equal(html.includes('data-schedules-item="sched_1"'), false, 'no stale rows while blocked');
  assert.equal(html.includes('data-schedules-form="1"'), false, 'no create form while blocked');
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);
  assert.equal(ui.blocked, false);
  assert.ok(schedulesBody(h).includes('data-schedules-item="sched_1"'));

  // 401 -> owner sign-in message
  server.override = () => jsonResponse({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.blocked, true);
  assert.ok(ui.blockedMessage.includes('sign in'), '401 says sign in as owner');
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);

  // 404 -> unsupported section, data cleared, no form
  server.override = ({ method, pathname }) => (method === 'GET' && pathname === '/api/v1/schedules'
    ? jsonResponse({ error: 'not found', code: 'route/not-wired' }, 404) : undefined);
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.blocked, false);
  assert.equal(ui.listError.kind, 'unsupported');
  assert.equal(ui.items, null);
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-error-kind="unsupported"'));
  assert.equal(html.includes('data-schedules-form="1"'), false, '404 leaves no form');
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);

  // 503 -> unavailable
  server.override = () => jsonResponse({ error: 'state unreadable', code: 'schedules/state-unreadable' }, 503);
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.listError.kind, 'unavailable');
  assert.equal(ui.items, null);
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-error-kind="unavailable"'));
  assert.equal(html.includes('data-schedules-item="sched_1"'), false, '503 clears stale rows');
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);

  // 200 with the wrong shape -> invalid
  server.override = ({ method, pathname }) => (method === 'GET' && pathname === '/api/v1/schedules'
    ? jsonResponse({ items: null, total: 0 }) : undefined);
  assert.equal(await h.api.refreshSettingsSchedules(), false);
  assert.equal(ui.listError.kind, 'invalid');
  assert.equal(ui.items, null);
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);
  assert.ok(schedulesBody(h).includes('data-schedules-item="sched_1"'));

  // A positively identified non-owner sends zero schedule requests.
  const server2 = makeScheduleServer();
  const h2 = attachSchedules(createHarness({ url: CODE_BOOT }), server2);
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h2.fetchCalls.filter((line) => String(line).includes('/api/v1/schedules')).length, 0, 'non-owner schedule reads are skipped');
  assert.equal(h2.api.settingsSchedulesUi.blocked, true);
  assert.ok(h2.api.settingsSchedulesBodyHtml().includes('data-schedules-owner-only-blocked="1"'));
  assert.equal(h2.api.settingsSchedulesUi.items, null);
  const ownerNote = h2.api.settingsSchedulesHtml(h2.api.filterSettingsSections(''));
  assert.ok(ownerNote.includes('data-schedules-owner-note="1"'), 'owner-only note is always shown');
});

// ---------------------------------------------------------------------------
// 5. Preview / create / edit: validation sends nothing, exact bodies,
//    server errors, unexpected 2xx and list re-read after every mutation
// ---------------------------------------------------------------------------
test('Schedules preview/create/edit: client validation sends nothing, exact preview/create/PATCH bodies, 400/409/unexpected 2xx stay honest and re-read the list', async () => {
  const server = makeScheduleServer([]);
  const h = attachSchedules(createHarness({ url: CODE_BOOT }), server);
  await openSchedules(h);
  const ui = h.api.settingsSchedulesUi;

  // --- client validation: no request may leave ---------------------------------
  fillScheduleForm(h, { workspaceId: '' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('workspace id'));
  assert.equal(server.writes.length, 0, 'missing workspace sends nothing');

  fillScheduleForm(h, { interval: '0' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('between 1 and 10000'));
  assert.equal(server.writes.length, 0);

  fillScheduleForm(h, { quietEnd: '' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('need both a start and an end'));
  assert.equal(server.writes.length, 0);

  fillScheduleForm(h, { timeOfDay: '25:00' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('Time of day must be HH:MM'));
  assert.equal(server.writes.length, 0);

  fillScheduleForm(h, { expiresAtLocal: '2026-12-22T08:00' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('Expiry must be after the start'));
  assert.equal(server.writes.length, 0);

  fillScheduleForm(h, { actionSafety: 'external_write', overlapPolicy: 'replace' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('schedules/unsafe-policy'));
  assert.equal(server.writes.length, 0);

  fillScheduleForm(h, { freq: 'monthly' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('Choose daily or weekly'));
  assert.equal(server.writes.length, 0);

  fillScheduleForm(h, { failureMaxRetries: '11' });
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.ok(ui.actionError.includes('between 0 and 10'));
  assert.equal(server.writes.length, 0);

  // --- weekly preview: exact stateless body, count 3, no title/policies ------
  fillScheduleForm(h, { freq: 'weekly' });
  setScheduleDay(h, 5, true); setScheduleDay(h, 1, true); setScheduleDay(h, 3, true);
  assert.equal(await h.api.previewScheduleRule(), true);
  assert.equal(server.writes.length, 1, 'one preview POST only');
  const previewReq = server.writes[server.writes.length - 1];
  assert.equal(previewReq.method, 'POST');
  assert.equal(previewReq.pathname, '/api/v1/schedules/preview');
  assert.deepEqual(previewReq.body, {
    workspaceId: 'w1', timezone: 'UTC',
    recurrence: { freq: 'weekly', interval: 1, hour: 9, minute: 30, daysOfWeek: [1, 3, 5] },
    startsAt: new Date('2026-12-23T09:00').toISOString(),
    expiresAt: new Date('2026-12-31T23:59').toISOString(),
    quietHours: { start: '22:00', end: '06:00' }, count: 3,
  });
  assert.equal(previewReq.body.title, undefined, 'preview sends no title');
  assert.equal(previewReq.body.actionSafety, undefined, 'preview sends no policy fields');
  assert.equal(Object.prototype.hasOwnProperty.call(previewReq.body, 'actorId'), false, 'preview never sends an actor');
  assert.equal(ui.preview.count, 3);
  assert.equal(ui.preview.occurrences.length, 3);
  let html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-preview-result="1"'));
  assert.ok(html.includes('data-schedules-preview-count="3"'));
  const previewHtml = html.slice(html.indexOf('data-schedules-preview-occurrences="1"'));
  assert.equal(countOf(previewHtml, 'data-schedules-occurrence='), 3, 'three preview dates rendered');
  assert.ok(previewHtml.includes('quiet-deferred'), 'quietDeferred flag rendered from the preview');
  assert.ok(previewHtml.includes('2026-12-23 12:00:00'), 'localScheduledFor rendered');
  assert.ok(html.includes('no schedule was created or changed'), 'stateless preview is labelled');
  assert.equal(api_items(ui).length, 0, 'preview writes nothing');
  assert.ok(ui.actionNotice.includes('Preview computed 3 occurrence(s)'));

  // --- 400 from the server surfaces code + field, keeps no preview -----------
  server.override = ({ method, pathname }) => (method === 'POST' && pathname === '/api/v1/schedules/preview'
    ? jsonResponse({ error: 'timezone "Mars/Olympus" is not a valid IANA zone', code: 'schedules/invalid-timezone', details: { field: 'timezone' } }, 400)
    : undefined);
  assert.equal(await h.api.previewScheduleRule(), false);
  assert.equal(ui.preview, null);
  assert.ok(ui.actionError.includes('400'));
  assert.ok(ui.actionError.includes('schedules/invalid-timezone'));
  assert.ok(ui.actionError.includes('field timezone'));
  assert.ok(ui.actionError.includes('is not a valid IANA zone'));
  assert.equal(schedulesBody(h).includes('data-schedules-preview-result="1"'), false);
  assert.equal(api_items(ui).length, 0, 'failed preview writes nothing');
  server.override = null;

  // --- create: exact body, no spoofed identity, list re-read ---------------
  fillScheduleForm(h);
  const writesBeforeCreate = server.writes.length;
  assert.equal(await h.api.submitScheduleForm(), true);
  const createReq = server.writes.slice(writesBeforeCreate).find((entry) => entry.method === 'POST' && entry.pathname === '/api/v1/schedules');
  assert.ok(createReq, 'create POST was sent');
  assert.deepEqual(createReq.body, {
    workspaceId: 'w1', title: 'Daily digest', timezone: 'UTC',
    recurrence: { freq: 'daily', interval: 1, hour: 9, minute: 30 },
    startsAt: new Date('2026-12-23T09:00').toISOString(),
    expiresAt: new Date('2026-12-31T23:59').toISOString(),
    quietHours: { start: '22:00', end: '06:00' },
    actionSafety: 'safe', overlapPolicy: 'queue', failurePolicy: 'retry', failureMaxRetries: 2,
    missedRunPolicy: 'catch_up_once', instructions: 'W231 synthetic test instructions',
  });
  for (const key of ['actorId', 'ownerUserId', 'tenantId']) assert.equal(Object.prototype.hasOwnProperty.call(createReq.body, key), false, `create never sends ${key}`);
  const createIndex = server.requests.indexOf(createReq);
  assert.ok(server.requests.slice(createIndex + 1).some((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/schedules'), 'list is re-read after create');
  assert.equal(ui.items.length, 1);
  const newId = ui.items[0].id;
  assert.equal(newId, 'sched_new_1');
  assert.ok(schedulesBody(h).includes('Daily digest'));
  assert.equal(ui.form.title, '', 'title cleared after a successful create');
  assert.equal(ui.form.instructions, '', 'instructions cleared after a successful create');
  assert.equal(ui.preview, null, 'preview cleared after create');

  // --- edit: prefilled form, PATCH with expectedRevision, updated row --------
  assert.equal(h.api.beginScheduleEdit(newId), true);
  assert.equal(ui.editingId, newId);
  assert.equal(ui.editingRevision, 1);
  assert.equal(ui.form.title, 'Daily digest');
  assert.equal(ui.form.timeOfDay, '09:30');
  assert.equal(ui.form.quietStart, '22:00');
  assert.equal(ui.form.quietEnd, '06:00');
  assert.ok(ui.form.startsAtLocal.startsWith('2026-12-23T09:00'));
  assert.ok(schedulesBody(h).includes('data-schedules-editing="1"'));
  setScheduleField(h, 'title', 'Daily digest — edited');
  const writesBeforeEdit = server.writes.length;
  assert.equal(await h.api.submitScheduleForm(), true);
  const patchReq = server.writes.slice(writesBeforeEdit).find((entry) => entry.method === 'PATCH');
  assert.ok(patchReq, 'PATCH was sent');
  assert.equal(patchReq.pathname, `/api/v1/schedules/${newId}`);
  assert.equal(patchReq.body.expectedRevision, 1);
  assert.equal(patchReq.body.title, 'Daily digest — edited');
  assert.equal(Object.prototype.hasOwnProperty.call(patchReq.body, 'workspaceId'), false, 'workspace is immutable on update');
  assert.deepEqual(patchReq.body.recurrence, { freq: 'daily', interval: 1, hour: 9, minute: 30 });
  assert.equal(patchReq.body.quietHours.start, '22:00');
  assert.equal(patchReq.body.failureMaxRetries, 2);
  assert.equal(ui.editingId, null);
  assert.equal(ui.items.find((item) => item.id === newId).title, 'Daily digest — edited');
  assert.equal(ui.items.find((item) => item.id === newId).revision, 2);
  assert.ok(schedulesBody(h).includes('Daily digest — edited'));

  // --- stale expectedRevision (409) is surfaced, refreshed, never optimistic -
  assert.equal(h.api.beginScheduleEdit(newId), true);
  server.find(newId).revision += 1; // someone else changed the real row
  setScheduleField(h, 'title', 'Stale optimistic edit');
  assert.equal(await h.api.submitScheduleForm(), false);
  assert.ok(ui.actionError.includes('409'));
  assert.ok(ui.actionError.includes('schedules/stale-revision'));
  assert.equal(ui.editingId, newId, 'failed update keeps edit mode');
  assert.equal(ui.items.find((item) => item.id === newId).revision, 3, 'list re-read shows the newer real revision');
  assert.equal(ui.items.find((item) => item.id === newId).title, 'Daily digest — edited', 'no optimistic title painted');
  h.api.cancelScheduleEdit();
  assert.equal(ui.editingId, null);

  // --- 400 on create surfaces the real error and paints no new row -----------
  fillScheduleForm(h);
  server.override = ({ method, pathname }) => (method === 'POST' && pathname === '/api/v1/schedules'
    ? jsonResponse({ error: 'timezone "Nowhere/Nope" is not a valid IANA zone', code: 'schedules/invalid-timezone', details: { field: 'timezone' } }, 400) : undefined);
  const writesBeforeBadCreate = server.writes.length;
  assert.equal(await h.api.submitScheduleForm(), false);
  assert.ok(ui.actionError.includes('400'));
  assert.ok(ui.actionError.includes('schedules/invalid-timezone'));
  assert.ok(ui.actionError.includes('field timezone'));
  assert.ok(server.requests.slice(server.requests.indexOf(server.writes[writesBeforeBadCreate]) + 1).some((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/schedules'), 'list re-read after failed create');
  assert.equal(ui.items.length, 1, 'no optimistic row from a 400');
  server.override = null;

  // --- unexpected 2xx shape is rejected as a failed action --------------------
  server.override = ({ method, pathname }) => (method === 'POST' && pathname === '/api/v1/schedules'
    ? jsonResponse({ schedule: { id: 42 } }, 201) : undefined);
  assert.equal(await h.api.submitScheduleForm(), false);
  assert.ok(ui.actionError.includes('unexpected'));
  assert.equal(ui.items.length, 1, 'no optimistic row from an invalid 2xx');
  assert.equal(schedulesBody(h).includes('data-schedules-action-error="1"'), true);
  server.override = null;
});

function api_items(ui) { return Array.isArray(ui.items) ? ui.items : []; }

// ---------------------------------------------------------------------------
// 6. Actions: confirm gate, exact pause/resume/skip/DELETE bodies, stale
//    revision, list+history re-read, includeDeleted after soft delete
// ---------------------------------------------------------------------------
test('Schedules actions: confirm gate, exact pause/resume/skip/DELETE bodies, stale 409, re-read list+history, soft delete keeps history', async () => {
  const server = makeScheduleServer();
  const h = attachSchedules(createHarness({ url: CODE_BOOT }), server);
  await openSchedules(h);
  const ui = h.api.settingsSchedulesUi;
  let dialogs = [];
  h.context.confirm = (message) => { dialogs.push(String(message)); return true; };
  const item = () => ui.items.find((entry) => entry.id === 'sched_1');
  assert.equal(item().revision, 3);
  assert.equal(item().status, 'active');

  // Cancel sends nothing for pause.
  h.context.confirm = () => false;
  const writesBeforeCancel = server.writes.length;
  assert.equal(await h.api.pauseSchedule('sched_1'), false);
  assert.equal(server.writes.length, writesBeforeCancel, 'cancelled pause sends nothing');
  h.context.confirm = (message) => { dialogs.push(String(message)); return true; };

  // --- pause: POST pause {expectedRevision}, re-read list ---------------------
  assert.equal(await h.api.pauseSchedule('sched_1'), true);
  const pauseReq = server.writes[server.writes.length - 1];
  assert.equal(pauseReq.method, 'POST');
  assert.equal(pauseReq.pathname, '/api/v1/schedules/sched_1/pause');
  assert.deepEqual(pauseReq.body, { expectedRevision: 3 });
  const pauseIndex = server.requests.indexOf(pauseReq);
  assert.ok(server.requests.slice(pauseIndex + 1).some((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/schedules'), 'list re-read after pause');
  assert.equal(item().status, 'paused');
  assert.equal(item().revision, 4);
  let html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-item-status="paused"'));
  assert.ok(html.includes('data-schedules-resume="sched_1"'));
  assert.equal(html.includes('data-schedules-pause="sched_1"'), false, 'no pause button while paused');
  assert.ok(dialogs.some((message) => /Pause schedule/.test(message) && message.includes('sched_1')));

  // --- resume: POST resume {expectedRevision} --------------------------------
  assert.equal(await h.api.resumeSchedule('sched_1'), true);
  const resumeReq = server.writes[server.writes.length - 1];
  assert.equal(resumeReq.pathname, '/api/v1/schedules/sched_1/resume');
  assert.deepEqual(resumeReq.body, { expectedRevision: 4 });
  assert.equal(item().status, 'active');
  assert.equal(item().revision, 5);

  // --- history open, then skip next: exact occurrenceId + expectedRevision ---
  assert.equal(await h.api.toggleScheduleHistory('sched_1'), true);
  assert.equal(ui.historyId, 'sched_1');
  const historyGetsBefore = server.requests.filter((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/schedules/sched_1/history').length;
  assert.equal(item().nextOccurrences[0].occurrenceId, 'occ_1a');
  assert.equal(await h.api.skipNextScheduleOccurrence('sched_1'), true);
  const skipReq = server.writes[server.writes.length - 1];
  assert.equal(skipReq.pathname, '/api/v1/schedules/sched_1/skip');
  assert.deepEqual(skipReq.body, { occurrenceId: 'occ_1a', expectedRevision: 5 });
  assert.equal(item().revision, 5, 'skip leaves the schedule revision unchanged (real service contract)');
  assert.equal(item().nextOccurrences.some((entry) => entry.occurrenceId === 'occ_1a'), false, 'skipped occurrence leaves the next list');
  assert.ok(dialogs.some((message) => /Skip the next occurrence/.test(message) && message.includes('occ_1a')), 'confirm names the occurrenceId');
  const historyGetsAfter = server.requests.filter((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/schedules/sched_1/history').length;
  assert.ok(historyGetsAfter > historyGetsBefore, 'open history is re-read after the mutation');
  assert.ok(ui.history['sched_1'].data.events.some((event) => event.type === 'skipped'), 'history reflects the skipped event');

  // --- skip with no next occurrence sends nothing ----------------------------
  const savedNext = item().nextOccurrences;
  item().nextOccurrences = [];
  const writesBeforeNoNext = server.writes.length;
  assert.equal(await h.api.skipNextScheduleOccurrence('sched_1'), false);
  assert.ok(ui.actionError.includes('No next occurrence'));
  assert.equal(server.writes.length, writesBeforeNoNext, 'skip without an occurrenceId sends nothing');
  item().nextOccurrences = savedNext;

  // --- stale expectedRevision on pause: 409 surfaces, list re-read -----------
  server.find('sched_1').revision += 1; // real row moved to 6 without the UI reading it
  assert.equal(await h.api.pauseSchedule('sched_1'), false);
  assert.ok(ui.actionError.includes('409'));
  assert.ok(ui.actionError.includes('schedules/stale-revision'));
  assert.equal(item().revision, 6, 'list re-read shows the newer real revision');
  assert.equal(item().status, 'active', 'no optimistic pause after 409');

  // --- delete: cancel sends nothing; confirm sends DELETE + body -------------
  h.context.confirm = () => false;
  const writesBeforeDeleteCancel = server.writes.length;
  assert.equal(await h.api.deleteSchedule('sched_1'), false);
  assert.equal(server.writes.length, writesBeforeDeleteCancel, 'cancelled delete sends nothing');
  h.context.confirm = (message) => { dialogs.push(String(message)); return true; };
  assert.equal(await h.api.deleteSchedule('sched_1'), true);
  const deleteReq = server.writes[server.writes.length - 1];
  assert.equal(deleteReq.method, 'DELETE');
  assert.equal(deleteReq.pathname, '/api/v1/schedules/sched_1');
  assert.deepEqual(deleteReq.body, { expectedRevision: 6 });
  assert.ok(dialogs.some((message) => /Soft-delete schedule/.test(message) && message.includes('sched_1')));
  assert.equal(api_items(ui).length, 0, 'deleted schedule leaves the default list');
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-empty="1"'));
  assert.ok(html.includes('data-schedules-history-panel="sched_1"'), 'history panel stays readable after delete');
  assert.ok(html.includes('data-schedules-history-event="deleted"'), 'history reflects the deleted event');
  assert.ok(ui.actionNotice.includes('soft-deleted'));

  // --- includeDeleted shows the deleted row again, without action buttons ----
  setIncludeDeleted(h, true);
  await waitFor(() => !ui.loading && ui.includeDeleted === true, 'includeDeleted after delete');
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-item="sched_1"'));
  assert.ok(html.includes('data-schedules-item-status="deleted"'));
  assert.equal(html.includes('data-schedules-delete="sched_1"'), false);
  assert.equal(html.includes('data-schedules-pause="sched_1"'), false);
  assert.equal(html.includes('data-schedules-resume="sched_1"'), false);
  assert.equal(html.includes('data-schedules-edit="sched_1"'), false, 'deleted rows cannot be edited');
  setIncludeDeleted(h, false);
  await waitFor(() => !ui.loading && ui.includeDeleted === false, 'includeDeleted off after delete');
  assert.equal(schedulesBody(h).includes('data-schedules-item="sched_1"'), false);
});

// ---------------------------------------------------------------------------
// 7. History read: real GET, newest-first events/occurrences/runs, errors,
//    toggle/close, click wiring and no timers added
// ---------------------------------------------------------------------------
test('Schedules history: GET read renders events/occurrences/runs newest first, errors fail closed, click/toggle wiring works and adds no timer', async () => {
  const server = makeScheduleServer();
  const h = attachSchedules(createHarness({ url: CODE_BOOT }), server);
  await openSchedules(h);
  const ui = h.api.settingsSchedulesUi;
  const timersBefore = h.pendingTimers().length;

  // click wiring: data-schedules-history → toggle → GET history
  h.api.handleViewClick({ target: control({ schedulesHistory: 'sched_1' }), preventDefault() {} });
  await waitFor(() => ui.historyId === 'sched_1' && ui.history['sched_1'] && ui.history['sched_1'].loaded && !ui.history['sched_1'].loading, 'history click load');
  assert.equal(ui.history['sched_1'].error, null);
  assert.ok(server.requests.some((entry) => entry.method === 'GET' && entry.pathname === '/api/v1/schedules/sched_1/history'));
  let html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-history-panel="sched_1"'));
  assert.ok(html.includes('data-schedules-history-events="1"'));
  assert.ok(html.includes('data-schedules-history-event="created"'));
  assert.ok(html.includes('data-schedules-history-event="paused"'));
  assert.ok(html.includes('data-schedules-history-event="resumed"'));
  assert.ok(html.includes('data-schedules-history-occurrence-status="skipped"'));
  assert.ok(html.includes('data-schedules-history-run="srun_1"'));
  assert.ok(html.includes('data-schedules-history-run-status="queued"'));
  assert.ok(html.includes('occ_1a:attempt:1'), 'run idempotency key rendered');
  assert.ok(html.includes('data-schedules-history-counts="1"'));
  assert.ok(html.includes('events 3'));
  assert.ok(html.includes('occurrences 2'));
  assert.ok(html.includes('runs 1'));
  assert.ok(html.indexOf('data-schedules-history-event="resumed"') < html.indexOf('data-schedules-history-event="created"'), 'events are newest first');
  assert.equal(h.pendingTimers().length, timersBefore, 'reading history adds no timer');

  // 503 history fails closed
  server.override = ({ method, pathname }) => (method === 'GET' && /\/history$/.test(pathname)
    ? jsonResponse({ error: 'state unreadable', code: 'schedules/state-unreadable' }, 503) : undefined);
  assert.equal(await h.api.loadSchedulesHistory('sched_1'), false);
  assert.equal(ui.history['sched_1'].error.kind, 'unavailable');
  assert.equal(ui.history['sched_1'].data, null);
  html = schedulesBody(h);
  assert.ok(html.includes('data-schedules-error="history:sched_1"'));
  assert.ok(html.includes('data-schedules-error-kind="unavailable"'));
  assert.equal(html.includes('data-schedules-history-runs="1"'), false, 'stale history cleared on a failed read');

  // malformed 200 → invalid
  server.override = ({ method, pathname }) => (method === 'GET' && /\/history$/.test(pathname)
    ? jsonResponse({ scheduleId: 'sched_1', status: 'active' }) : undefined);
  assert.equal(await h.api.loadSchedulesHistory('sched_1'), false);
  assert.equal(ui.history['sched_1'].error.kind, 'invalid');
  assert.equal(ui.history['sched_1'].data, null);

  // 403 on history → whole-card owner block, clear everything
  server.override = ({ method, pathname }) => (method === 'GET' && /\/history$/.test(pathname)
    ? jsonResponse({ error: 'not owner', code: 'authz/forbidden' }, 403) : undefined);
  assert.equal(await h.api.loadSchedulesHistory('sched_1'), false);
  assert.equal(ui.blocked, true);
  assert.equal(ui.items, null);
  assert.equal(ui.historyId, null);
  assert.ok(schedulesBody(h).includes('data-schedules-owner-only-blocked="1"'));
  assert.equal(schedulesBody(h).includes('data-schedules-history-panel'), false);

  // recover list + history, then toggle off via click
  server.override = null;
  assert.equal(await h.api.refreshSettingsSchedules(), true);
  assert.equal(await h.api.toggleScheduleHistory('sched_1'), true);
  assert.equal(ui.historyId, 'sched_1');
  assert.ok(schedulesBody(h).includes('data-schedules-history-panel="sched_1"'));
  h.api.handleViewClick({ target: control({ schedulesHistory: 'sched_1' }), preventDefault() {} });
  await waitFor(() => ui.historyId === null, 'history toggled off by click');
  assert.equal(schedulesBody(h).includes('data-schedules-history-panel'), false);
  assert.equal(h.pendingTimers().length, timersBefore, 'history reads leave no pending timer behind');
});
