// V7 Remote Control UI — Settings → Remote Control card
// (real /api/v1/remote-control routes wired by w230)
//
// Node VM tests run the REAL v3-client.js / v3-style.css source with the real
// pure modules injected and a mocked fetch boundary. No network and no browser
// is needed. The opt-in Chromium proof lives in v7-remote-ui-live-e2e.test.js.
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
import { evaluateTravelReadiness, REMOTE_SCOPE_DESCRIPTIONS, REMOTE_SCOPE_LIST } from '../../../packages/shall-remote/src/remoteControl.js';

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
// Fixtures mirroring the real w230 /api/v1/remote-control response shapes.
// ---------------------------------------------------------------------------
const clone = (value) => JSON.parse(JSON.stringify(value));
const iso = (ms) => new Date(ms).toISOString();
function jsonResponse(payload, status = 200) {
  const text = JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function remoteTravelFixture() {
  const report = evaluateTravelReadiness({}, { now: Date.now() });
  return {
    report,
    snapshot: { safe: true, keys: ['safe', 'runtime', 'pairedDevices'] },
    honesty: {
      remoteWakeSupported: false, offlineEmergencyStopGuaranteed: false, offLanVerified: false,
      transport: 'owner_managed_desktop_api_only',
      statement: 'A stop requires a reachable, awake desktop host; remote wake is not supported and offline delivery is not guaranteed.',
    },
  };
}
function remotePendingFixture(over = {}) {
  const now = Date.now();
  return {
    pairingId: 'pair_seed', hostId: 'host-w233', status: 'pending',
    createdAt: iso(now - 60000), expiresAt: iso(now + 240000),
    desktopUserId: 'owner-1', desktopActorId: 'acct:acct-1',
    requestedScopes: ['view', 'emergency_stop'], device: null, identity: null, deviceFingerprint: null,
    claimedAt: null, confirmedAt: null, expiredAt: null, cancelledAt: null,
    credentialId: null, deviceId: null, manualAttemptsRemaining: 5,
    _secret: { manualCode: 'SEED-CODE', qrPayload: 'shall-remote://pair?host=host-w233&pairing=pair_seed&token=seedtoken' },
    ...over,
  };
}
function remoteClaimedFixture(over = {}) {
  const now = Date.now();
  return {
    pairingId: 'pair_claimed', hostId: 'host-w233', status: 'claimed',
    createdAt: iso(now - 120000), expiresAt: iso(now + 180000),
    desktopUserId: 'owner-1', desktopActorId: 'acct:acct-1',
    requestedScopes: ['view', 'approve_scoped'],
    device: { name: 'Seed claimed phone', platform: 'android', appVersion: '0.9' },
    identity: { subject: 'acct:owner-1', provider: null },
    deviceFingerprint: 'c'.repeat(64), claimedAt: iso(now - 30000),
    confirmedAt: null, expiredAt: null, cancelledAt: null,
    credentialId: null, deviceId: null, manualAttemptsRemaining: 5,
    ...over,
  };
}
function remoteCredentialFixture(over = {}) {
  const now = Date.now();
  return {
    credentialId: 'cred_seed_1', deviceId: 'device_seed_1', label: 'Seed iPhone',
    device: { name: 'Seed iPhone', platform: 'ios', appVersion: '1.0' },
    identity: { subject: 'acct:owner-1', provider: null },
    deviceFingerprint: 'a'.repeat(64), scopes: ['view', 'emergency_stop'], approvalScopeIds: [],
    pairedAt: iso(now - 86400000), issuedAt: iso(now - 86400000), expiresAt: iso(now + 2592000000),
    lastSeenAt: null, state: 'active', revokedAt: null, revokedBy: null, revokeReason: null,
    fullAdminGranted: false, ...over,
  };
}
function remoteCommandFixture(over = {}) {
  const now = Date.now();
  return {
    clientCommandId: 'cmd_pending', deviceId: 'device_seed_1', credentialId: 'cred_seed_1',
    kind: 'submit_prompt', scope: 'submit_prompts', payload: { prompt: 'Seeded pending prompt' },
    status: 'pending', executed: false, accepted: true, acceptedAt: iso(now - 10000), updatedAt: iso(now - 10000),
    settledAt: null, receipt: null, confirmation: null, emergency: null, duplicate: false, ...over,
  };
}
function remoteAuditFixture() {
  const now = Date.now();
  return [
    { seq: 1, at: iso(now - 40000), action: 'pairing_created', detail: { pairingId: 'pair_seed' } },
    { seq: 2, at: iso(now - 20000), action: 'command_accepted', detail: { clientCommandId: 'cmd_pending', kind: 'submit_prompt' } },
    { seq: 3, at: iso(now - 5000), action: 'command_settled', detail: { outcome: 'executed' } },
  ];
}
function remoteStatusFixture(server) {
  const activeCredentials = server.credentials.filter((c) => c.state === 'active').length;
  const pendingPairings = [...server.pairings.values()].filter((p) => p.status === 'pending' || p.status === 'claimed').length;
  return {
    hostId: 'host-w233', schema: 'v7.remoteControl.state.v1', version: 1,
    stats: {
      credentialCount: server.credentials.length, activeCredentials, pendingPairings,
      connectionCount: 0, connectedConnections: 0, commandCount: server.commands.length,
      eventBufferCount: 0, latestSeq: 0, snapshotRevision: 0, auditCount: server.audit.length,
    },
    journal: { entries: 4, limit: 5000 },
    persistence: { storage: 'workforce_settings', key: 'v7.remoteControl.state.v1', updatedAt: iso(Date.now()) },
    transport: {
      ownerDesktopApi: 'wired', mobileNetworkTransport: 'not_wired_in_this_slice',
      relay: 'not_wired_in_this_slice', pushProvider: 'not_configured', pairedMobileUsesOwnerCookie: false,
    },
    mobileTransport: {
      state: 'wired_local_loopback_lan_http',
      phonePage: '/remote/',
      apiBase: '/api/v1/remote-mobile',
      transport: 'same-origin HTTP over loopback or a host-allowed LAN address',
      relay: 'not_configured',
      pushProvider: 'not_configured',
      tls: false,
      offLanVerified: false,
      publicInternetExposure: 'not_supported_by_this_slice',
      ownerCookieAccepted: false,
      credentialHeader: 'Authorization: Bearer <device-credential>',
    },
    scopes: { grantable: [...REMOTE_SCOPE_LIST], descriptions: REMOTE_SCOPE_DESCRIPTIONS, fullAdminGrantable: false },
    commands: { kinds: ['submit_prompt', 'approve_scoped', 'emergency_stop'], acceptedStatus: 'pending', executedRequiresHostReceipt: true },
    travel: { offLanVerified: false, remoteWakeSupported: false, offlineEmergencyStopGuaranteed: false },
  };
}

function makeRemoteServer() {
  const server = {
    requests: [], writes: [],
    pairings: new Map(), credentials: [], commands: [], audit: [], seq: 0,
    override: null, reject: null, sweepResult: null, rawCredentials: [],
    seedManualCode: 'SEED-CODE',
    seedQrPayload: 'shall-remote://pair?host=host-w233&pairing=pair_seed&token=seedtoken',
  };
  server.pairings.set('pair_seed', remotePendingFixture());
  server.pairings.set('pair_claimed', remoteClaimedFixture());
  server.credentials = [
    remoteCredentialFixture(),
    remoteCredentialFixture({
      credentialId: 'cred_revoked_1', deviceId: 'device_revoked_1', label: 'Old tablet', device: { name: 'Old tablet', platform: 'android' },
      deviceFingerprint: 'd'.repeat(64), scopes: ['view'], state: 'revoked', revokedAt: iso(Date.now() - 86400000), revokeReason: 'owner revoked',
    }),
    remoteCredentialFixture({
      credentialId: 'cred_other_1', deviceId: 'device_other_1', label: 'Work Android', device: { name: 'Work Android', platform: 'android' },
      deviceFingerprint: 'e'.repeat(64), scopes: ['view', 'submit_prompts'], approvalScopeIds: [],
    }),
  ];
  server.commands = [
    remoteCommandFixture(),
    remoteCommandFixture({
      clientCommandId: 'cmd_executed', kind: 'approve_scoped', scope: 'approve_scoped', payload: { approvalId: 'ap1', scopeId: 's1' },
      status: 'executed', executed: true, settledAt: iso(Date.now() - 1000), receipt: { receiptId: 'rcpt_1', ok: true },
    }),
    remoteCommandFixture({
      clientCommandId: 'cmd_emergency', kind: 'emergency_stop', scope: 'emergency_stop', payload: { scope: { type: 'task', id: 't1' } },
      emergency: { scope: { type: 'task', id: 't1' }, receivedByHost: true, pendingHostReceipt: true, executed: false, remoteWakeSupported: false, offlineEmergencyStopGuaranteed: false, statement: 'Requires a reachable awake host.' },
    }),
  ];
  server.audit = remoteAuditFixture();

  const pairingView = (entry) => {
    const view = { ...entry };
    delete view._secret;
    return clone(view);
  };
  const pendingList = () => [...server.pairings.values()].filter((p) => p.status === 'pending' || p.status === 'claimed').map(pairingView);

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
    if (pathname === '/api/v1/remote-control/status' && method === 'GET') {
      return jsonResponse(remoteStatusFixture(server));
    }
    if (pathname === '/api/v1/remote-control/scopes' && method === 'GET') {
      return jsonResponse({
        scopes: [...REMOTE_SCOPE_LIST], descriptions: REMOTE_SCOPE_DESCRIPTIONS, fullAdminGrantable: false,
        emergencyStopMapsTo: { task: 'stop_current_task', project: 'stop_all_managed_execution', workspace: 'pause_workspace', account: 'pause_all_authorized_jobs' },
      });
    }
    if (pathname === '/api/v1/remote-control/pairings' && method === 'GET') {
      const pairings = pendingList();
      return jsonResponse({ pairings, count: pairings.length });
    }
    if (pathname === '/api/v1/remote-control/pairings' && method === 'POST') {
      const scopes = Array.isArray(parsed && parsed.scopes) ? parsed.scopes.filter((s) => REMOTE_SCOPE_LIST.includes(s)) : [];
      if (!scopes.length) return jsonResponse({ error: 'scopes are required', code: 'invalid_input' }, 400);
      server.seq += 1;
      const now = Date.now();
      const id = `pair_new_${server.seq}`;
      const manualCode = `NEW${server.seq}-CODE`;
      const qrPayload = `shall-remote://pair?host=host-w233&pairing=${id}&token=token_${server.seq}`;
      const entry = remotePendingFixture({
        pairingId: id, createdAt: iso(now), expiresAt: iso(now + 300000),
        requestedScopes: scopes, _secret: { manualCode, qrPayload },
      });
      server.pairings.set(id, entry);
      return jsonResponse({
        pairing: {
          pairingId: id, hostId: 'host-w233', status: 'pending', requestedScopes: scopes,
          createdAt: entry.createdAt, expiresAt: entry.expiresAt, ttlMs: 300000,
          qrPayload, manualCode, manualCodeExpiresAt: entry.expiresAt, desktopConfirmationRequired: true,
          ephemeral: { singleUse: true, expiresAt: entry.expiresAt, containsPermanentSecret: false },
        },
        delivery: 'show-once: the QR payload and manual code are ephemeral single-use challenges and cannot be retrieved again',
      }, 201);
    }
    const byId = /^\/api\/v1\/remote-control\/pairings\/([^/]+)(?:\/(cancel|claim|confirm))?$/.exec(pathname);
    if (byId) {
      const id = decodeURIComponent(byId[1]); const action = byId[2] || null;
      const entry = server.pairings.get(id);
      if (method === 'GET' && !action) {
        if (!entry) return jsonResponse({ error: 'Unknown pairing challenge.', code: 'pairing_not_found' }, 404);
        return jsonResponse({ pairing: pairingView(entry) });
      }
      if (!entry) return jsonResponse({ error: 'Unknown pairing challenge.', code: 'pairing_not_found' }, 404);
      if (method === 'POST' && action === 'cancel') {
        if (entry.status === 'pending' || entry.status === 'claimed') {
          entry.status = 'cancelled'; entry.cancelledAt = iso(Date.now());
          return jsonResponse({ pairing: pairingView(entry) });
        }
        return jsonResponse({ error: 'pairing cannot be cancelled', code: 'pairing_not_cancellable' }, 409);
      }
      if (method === 'POST' && action === 'claim') {
        if (entry.status !== 'pending') return jsonResponse({ error: 'already claimed', code: 'pairing_already_claimed' }, 409);
        const bodyObj = parsed && typeof parsed === 'object' ? parsed : {};
        let proofOk = false;
        if (typeof bodyObj.manualCode === 'string' && typeof bodyObj.qrPayload !== 'string') {
          const norm = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
          proofOk = norm(bodyObj.manualCode) === norm(entry._secret.manualCode);
        } else if (typeof bodyObj.qrPayload === 'string' && typeof bodyObj.manualCode !== 'string') {
          proofOk = bodyObj.qrPayload === entry._secret.qrPayload;
        }
        if (!proofOk) return jsonResponse({ error: 'The pairing proof is invalid.', code: 'pairing_code_invalid' }, 400);
        const device = bodyObj.device && typeof bodyObj.device === 'object' ? bodyObj.device : null;
        if (!device || typeof device.name !== 'string' || !device.name.trim() || typeof device.platform !== 'string' || !device.platform.trim()) {
          return jsonResponse({ error: 'Matching device details are required.', code: 'invalid_device' }, 400);
        }
        const normalized = { name: device.name.trim(), platform: device.platform.trim() };
        if (device.appVersion !== undefined) normalized.appVersion = String(device.appVersion);
        entry.status = 'claimed'; entry.claimedAt = iso(Date.now()); entry.device = normalized;
        entry.identity = { subject: 'acct:owner-1', provider: null };
        entry.deviceFingerprint = `${id}000000000000000000000000000000000000000000000000000000000000`.slice(0, 64);
        return jsonResponse({ claim: {
          pairingId: id, hostId: 'host-w233', status: 'claimed', requestedScopes: [...entry.requestedScopes],
          device: normalized, identity: entry.identity, deviceFingerprint: entry.deviceFingerprint,
          claimedAt: entry.claimedAt, expiresAt: entry.expiresAt, desktopConfirmationRequired: true,
        } });
      }
      if (method === 'POST' && action === 'confirm') {
        if (entry.status === 'pending') return jsonResponse({ error: 'not claimed yet', code: 'pairing_not_claimed' }, 409);
        if (entry.status !== 'claimed') return jsonResponse({ error: 'pairing is not claimable', code: 'pairing_already_confirmed' }, 409);
        const bodyObj = parsed && typeof parsed === 'object' ? parsed : {};
        if (bodyObj.deviceFingerprint !== entry.deviceFingerprint) return jsonResponse({ error: 'device mismatch', code: 'device_mismatch' }, 403);
        if (bodyObj.identitySubject !== entry.identity.subject) return jsonResponse({ error: 'identity mismatch', code: 'identity_mismatch' }, 403);
        const scopes = bodyObj.scopes === undefined ? [...entry.requestedScopes] : bodyObj.scopes;
        if (!Array.isArray(scopes) || scopes.some((s) => !entry.requestedScopes.includes(s)) || scopes.includes('full_admin')) {
          return jsonResponse({ error: 'scope not requested', code: 'scope_not_requested' }, 403);
        }
        let approvalScopeIds = [];
        if (scopes.includes('approve_scoped')) {
          if (!Array.isArray(bodyObj.approvalScopeIds) || !bodyObj.approvalScopeIds.length) {
            return jsonResponse({ error: 'approval scopes required', code: 'approval_scope_required' }, 403);
          }
          approvalScopeIds = [...bodyObj.approvalScopeIds];
        } else if (Array.isArray(bodyObj.approvalScopeIds) && bodyObj.approvalScopeIds.length) {
          return jsonResponse({ error: 'approval scopes without permission', code: 'approval_scope_without_permission' }, 403);
        }
        server.seq += 1;
        const now = Date.now();
        const n = server.seq;
        const credential = {
          credentialId: `cred_new_${n}`, deviceId: `device_new_${n}`,
          label: typeof bodyObj.label === 'string' && bodyObj.label.trim() ? bodyObj.label.trim() : entry.device.name,
          device: clone(entry.device), identity: clone(entry.identity), deviceFingerprint: entry.deviceFingerprint,
          scopes: [...scopes], approvalScopeIds: [...approvalScopeIds],
          pairedAt: iso(now), issuedAt: iso(now), expiresAt: iso(now + 2592000000),
          lastSeenAt: null, state: 'active', revokedAt: null, revokedBy: null, revokeReason: null, fullAdminGranted: false,
        };
        server.credentials.push(credential);
        const raw = `RAW_DEVICE_CREDENTIAL_SECRET_${n}`;
        server.rawCredentials.push(raw);
        entry.status = 'confirmed'; entry.confirmedAt = iso(now); entry.credentialId = credential.credentialId; entry.deviceId = credential.deviceId;
        return jsonResponse({
          pairing: {
            pairingId: id, hostId: 'host-w233', deviceId: credential.deviceId, credentialId: credential.credentialId,
            credential: raw, credentialType: 'device', label: credential.label, device: clone(credential.device),
            identity: clone(credential.identity), deviceFingerprint: credential.deviceFingerprint,
            scopes: [...scopes], approvalScopeIds: [...approvalScopeIds], issuedAt: credential.issuedAt,
            expiresAt: credential.expiresAt, fullAdminGranted: false, credentialShownOnce: true,
          },
          delivery: 'show-once: the device credential is returned once and never stored raw',
        });
      }
      return jsonResponse({ error: 'method not allowed', code: 'test/not-allowed' }, 405);
    }
    if (pathname === '/api/v1/remote-control/devices' && method === 'GET') {
      const devices = server.credentials.map(clone);
      return jsonResponse({ devices, count: devices.length, includeRevoked: true });
    }
    const deviceAction = /^\/api\/v1\/remote-control\/devices\/([^/]+)\/revoke$/.exec(pathname);
    if (deviceAction && method === 'POST') {
      const deviceId = decodeURIComponent(deviceAction[1]);
      const rows = server.credentials.filter((c) => c.deviceId === deviceId);
      if (!rows.length) return jsonResponse({ error: 'Unknown paired device.', code: 'device_not_found' }, 404);
      const revokedCredentialIds = [];
      for (const row of rows) if (row.state !== 'revoked') { row.state = 'revoked'; row.revokedAt = iso(Date.now()); row.revokedBy = 'acct:acct-1'; revokedCredentialIds.push(row.credentialId); }
      return jsonResponse({ revocation: { revoked: true, deviceId, revokedCredentialIds, connectionsClosed: [] } });
    }
    const credentialAction = /^\/api\/v1\/remote-control\/credentials\/([^/]+)\/revoke$/.exec(pathname);
    if (credentialAction && method === 'POST') {
      const credentialId = decodeURIComponent(credentialAction[1]);
      const row = server.credentials.find((c) => c.credentialId === credentialId);
      if (!row) return jsonResponse({ error: 'Unknown device credential.', code: 'credential_not_found' }, 404);
      const alreadyRevoked = row.state === 'revoked';
      if (!alreadyRevoked) { row.state = 'revoked'; row.revokedAt = iso(Date.now()); row.revokedBy = 'acct:acct-1'; }
      return jsonResponse({ revocation: { revoked: true, alreadyRevoked, credentialId, deviceId: row.deviceId, revokedAt: row.revokedAt, connectionsClosed: [] } });
    }
    if (pathname === '/api/v1/remote-control/commands' && method === 'GET') {
      const commands = clone(server.commands);
      return jsonResponse({ commands, count: commands.length, total: commands.length });
    }
    if (pathname === '/api/v1/remote-control/audit' && method === 'GET') {
      const entries = clone(server.audit);
      return jsonResponse({ entries, count: entries.length });
    }
    if (pathname === '/api/v1/remote-control/travel-readiness' && method === 'GET') {
      return jsonResponse(remoteTravelFixture());
    }
    if (pathname === '/api/v1/remote-control/sweep' && method === 'POST') {
      return jsonResponse({ sweep: server.sweepResult || { expiredPairings: 0, expiredCredentials: 0, at: iso(Date.now()) } });
    }
    return jsonResponse({ error: `remote fixture route not found: ${method} ${pathname}`, code: 'test/not-found' }, 404);
  };
  return server;
}

function attachRemote(h, server) {
  const baseFetch = h.context.fetch;
  h.context.fetch = async (path, opts = {}) => {
    const raw = String(path);
    const u = new URL(raw, 'http://127.0.0.1:3995');
    if (u.pathname === '/api/v1/remote-control' || u.pathname.startsWith('/api/v1/remote-control/')) {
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

function remoteRequests(server, method, pathname) {
  return server.requests.filter((entry) => entry.method === method && entry.pathname === pathname);
}
function remoteReads(server) {
  return server.requests.filter((entry) => entry.method === 'GET' && entry.pathname.startsWith('/api/v1/remote-control')).length;
}
function remoteWrite(server) {
  return server.writes[server.writes.length - 1] || null;
}
async function openRemote(h) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsRemoteUi.loaded && !h.api.settingsRemoteUi.loading, 'remote control load');
  assert.equal(h.api.settingsRemoteUi.blocked, false, 'owner fixture is not blocked');
  assert.equal(h.api.settingsRemoteUi.error, null, 'owner fixture has no error');
  assert.ok(h.fetchCalls.some((line) => String(line).startsWith('/api/v1/remote-control')));
}
function remoteBody(h) { return h.api.settingsRemoteBodyHtml(); }
function setRemoteField(h, field, value) { return h.api.handleSettingsRemoteInput({ dataset: { remoteField: field }, value: String(value) }); }
function setRemotePairScope(h, scope, checked) { return h.api.handleSettingsRemoteInput({ dataset: { remotePairingScope: scope }, checked: Boolean(checked) }); }
function setRemoteConfirmScope(h, scope, checked) { return h.api.handleSettingsRemoteInput({ dataset: { remoteConfirmScope: scope }, checked: Boolean(checked) }); }
function clickRemote(h, dataset) { h.api.handleViewClick({ target: control(dataset), preventDefault() {} }); }

// ---------------------------------------------------------------------------
// 1. Static contract: real routes, additive card/nav, pinned counts, CSS
// ---------------------------------------------------------------------------
test('Remote Control static: real /api/v1/remote-control routes, additive Settings card/nav, pinned 15/20/3 counts, token-only CSS', () => {
  const h = createHarness({});
  const api = h.api;
  for (const needle of [
    'data-settings-card="remote-control"', 'data-remote-nav="remote-control"', 'data-remote-nav-group="remote-control"',
    'id="v3-settings-remote-control"', 'id="v3-settings-remote-body"', 'data-remote-owner-note="1"',
    'data-remote-refresh', 'data-remote-pairing-create="1"', 'data-remote-pairing-cancel="${esc(id)}"',
    'data-remote-pairing-view="${esc(id)}"', 'data-remote-claim="1"', 'data-remote-confirm="1"',
    'data-remote-confirm-scope="${esc(scope)}"', 'data-remote-device-revoke="${esc(String(d.deviceId || \'\'))}"',
    'data-remote-credential-revoke="${esc(String(d.credentialId || \'\'))}"', 'data-remote-sweep="1"',
    'data-remote-travel-status="${esc(status)}"', 'data-remote-audit-list="1"',
    'data-remote-challenge-code="1"', 'data-remote-challenge-qr="1"', 'data-remote-copy="manual"',
    'data-remote-copy="qr"', 'data-remote-claim-form="1"', 'data-remote-confirm-form="1"',
    'data-remote-mobile-transport="1"', 'data-remote-phone-link="1"',
    'data-remote-mobile-limitations="1"', 'data-remote-mobile-transport-state=',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);
  for (const route of ['/api/v1/remote-control/status', '/api/v1/remote-control/scopes', '/api/v1/remote-control/pairings',
    '/api/v1/remote-control/devices', '/api/v1/remote-control/commands', '/api/v1/remote-control/audit',
    '/api/v1/remote-control/travel-readiness', '/api/v1/remote-control/sweep',
    '/${encodeURIComponent(id)}/cancel', '/${encodeURIComponent(pairingId)}/claim',
    '/${encodeURIComponent(p.pairingId)}/confirm', '/${encodeURIComponent(deviceId)}/revoke',
    '/${encodeURIComponent(credentialId)}/revoke']) {
    assert.ok(SOURCE.includes(route), `source calls the real route ${route}`);
  }
  const block = sliceBetween('// V7 D3 — Settings → Remote Control', '// V6.5 — Settings → Models: auto-detected');
  assert.equal(block.includes('setTimeout'), false, 'remote card adds no timer');
  assert.equal(block.includes('setInterval'), false, 'remote card adds no interval');
  assert.equal(block.includes("fetch('https://"), false, 'no external API host');
  assert.equal(block.includes('/ack'), false, 'no command acknowledgement route in the UI block');
  assert.equal(block.includes('strong-confirmations'), false, 'no strong-confirmation proof request in the UI');
  assert.equal(block.includes('snapshot/refresh'), false, 'no snapshot refresh control offered');
  assert.equal(block.includes('/events'), false, 'no event publish control offered');
  assert.equal(block.includes('localStorage'), false, 'no credential/token storage in localStorage');
  assert.equal(block.includes('sessionStorage'), false, 'no credential/token storage in sessionStorage');
  assert.ok(block.includes('never displayed or stored'), 'the UI states the one-time credential is never displayed/stored');
  assert.equal(block.includes('Mobile transport not included'), false, 'stale "no mobile transport" copy is gone');
  assert.equal(block.includes('No mobile network transport'), false, 'stale "no mobile network transport" copy is gone');
  assert.ok(block.includes('mobileTransport'), 'the card reads the additive mobileTransport truth');
  assert.ok(block.includes('HTTPS is required for the service worker and an installable PWA'), 'limitations state the PWA HTTPS requirement');
  assert.ok(block.includes('Local loopback/LAN HTTP only — not off-LAN verified'), 'limitations stay local-http only');
  assert.ok(block.includes('target="_blank" rel="noopener"'), 'the phone page link opens a new tab without opener');
  assert.equal(SOURCE.includes('data-settings-section="remote-control"'), false, 'remote control stays outside the canonical 15-section namespace');

  assert.equal(api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical 15-section index untouched');
  assert.equal(api.SETTINGS_NAV_IDS.length, 20, 'w202 20-entry sidebar contract untouched');
  assert.equal(api.SETTINGS_PANEL_IDS.length, 3, 'w202 supplemental panel list untouched');
  assert.ok(!api.SETTINGS_NAV_IDS.includes('remote-control'), 'Remote Control is additive, not injected into the pinned w202 array');
  assert.equal(api.SETTINGS_REMOTE_SEARCH.id, 'remote-control');
  assert.ok(api.SETTINGS_REMOTE_SEARCH.titleEn.includes('Remote Control'));
  assert.equal(api.V7_REMOTE.status, '/api/v1/remote-control/status');
  assert.equal(api.V7_REMOTE.travel, '/api/v1/remote-control/travel-readiness');
  assert.equal(api.V7_REMOTE.sweep, '/api/v1/remote-control/sweep');

  const tail = CSS.slice(CSS.indexOf('/* Remote Control — additive Settings card'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'remote CSS stays free of fixed hex colours');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets in remote CSS');
  assert.ok(CSS.includes('.v7r-code'), 'remote code CSS exists');
  assert.ok(CSS.includes('@media (max-width: 620px)'), 'remote mobile breakpoint exists');
  assert.ok(CSS.includes('.v7r-phone-link'), 'phone page link CSS exists');
});

// ---------------------------------------------------------------------------
// 2. Nav/search: additive grouped entry, own flag, pinned counts preserved
// ---------------------------------------------------------------------------
test('Remote Control nav/search: own grouped entry and flag; legacy pinned search text, counts and current state preserved', async () => {
  const server = makeRemoteServer();
  const h = attachRemote(createHarness({ url: CODE_BOOT }), server);
  await openRemote(h);
  h.api.renderSettings();
  let html = h.getElement('#v3-view').innerHTML;
  assert.equal(countOf(html, 'data-settings-nav="'), 20, 'legacy 20 nav entries still exactly 20');
  assert.equal(countOf(html, 'data-v7-settings-nav="'), 1, 'w220 V7 Controls entry preserved');
  assert.equal(countOf(html, 'data-v7-data-nav="'), 1, 'w224 V7 Data entry preserved');
  assert.equal(countOf(html, 'data-v7-mission-nav="'), 1, 'w227 V7 Mission entry preserved');
  assert.equal(countOf(html, 'data-schedules-nav="'), 1, 'Schedules entry preserved');
  assert.equal(countOf(html, 'data-remote-nav="'), 1, 'one additive Remote Control entry');
  assert.ok(html.includes('data-remote-nav-group="remote-control"'), 'Remote Control entry is in its own labelled group');
  assert.ok(html.includes('data-settings-card="remote-control"'), 'Remote Control card exists');
  assert.ok(html.includes('id="v3-settings-remote-body"'), 'Remote Control live body exists');
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(html), 'default Account current entry preserved');
  assert.ok(!/data-remote-nav="remote-control"[^>]*aria-current="true"/.test(html), 'Remote Control is not current by default');
  assert.equal(countOf(html, 'data-settings-section='), 15, 'canonical 15 cards still rendered once');

  // A query only the remote descriptor claims: truthful panel status and nav count.
  for (const query of ['handshake', 'pairing challenge', 'travel readiness', 'revoke paired device']) {
    const f = h.api.filterSettingsSections(query);
    assert.equal(f.remoteMatch, true, `${query} matches the remote descriptor`);
    assert.equal(f.panelMatches.length, 0, 'remote does not leak into the pinned three-panel list');
    assert.equal(f.v7MissionMatch, false, `${query} does not match mission`);
    assert.equal(f.schedulesMatch, false, `${query} does not match schedules`);
  }
  const f = h.api.filterSettingsSections('handshake');
  assert.equal(f.matchedCount, 0, 'handshake query matches no canonical section');
  h.api.setSettingsSearchQuery('handshake');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="remote-control"(?![^>]*\bhidden\b)/.test(html), 'remote card visible for its query');
  assert.ok(/data-remote-nav="remote-control"(?![^>]*\bhidden\b)/.test(html), 'remote nav visible for its query');
  assert.ok(/data-remote-nav="remote-control"[^>]*aria-current="true"/.test(html), 'visible remote match becomes current');
  assert.ok(/data-settings-card="v7-controls"[^>]* hidden/.test(html), 'V7 Controls hidden for a remote query');
  assert.ok(/data-settings-card="v7-data"[^>]* hidden/.test(html), 'V7 Data hidden for a remote query');
  assert.ok(/data-settings-card="v7-mission"[^>]* hidden/.test(html), 'V7 Mission hidden for a remote query');
  assert.ok(/data-settings-card="schedules"[^>]* hidden/.test(html), 'Schedules hidden for a remote query');
  assert.ok(h.api.settingsSearchStatusText(f).includes('matching settings panel'), 'remote-only query status is truthful');
  assert.ok(html.includes('1 of 21 matching'), 'nav count includes the one matching additive entry');
  assert.ok(!html.includes('data-settings-nav-empty="1"'), 'remote-only match does not show a false empty state');

  // Existing pinned query strings and totals are unchanged by the remote descriptor.
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 controls')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 data')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 mission')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('schedules')), '1 matching settings panel');
  assert.equal(h.api.filterSettingsSections('v7 mission').remoteMatch, false, 'v7 mission query does not match remote');
  assert.equal(h.api.filterSettingsSections('v7 data').remoteMatch, false, 'v7 data query does not match remote');
  assert.equal(h.api.filterSettingsSections('v7 controls').remoteMatch, false, 'v7 controls query does not match remote');
  assert.equal(h.api.filterSettingsSections('schedules').remoteMatch, false, 'schedules query does not match remote');
  assert.equal(h.api.filterSettingsSections('logo motion').remoteMatch, false);
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('sharing')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('capture')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”');
  h.api.setSettingsSearchQuery('v7 data');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('1 of 21 matching'), 'v7 data query keeps its pinned 1 of 21 nav count');
  h.api.clearSettingsSearch({ focus: false });

  // Selecting the additive nav entry scrolls/focuses the card and survives a re-render.
  h.api.handleViewClick({ target: control({ remoteNav: 'remote-control' }), preventDefault() {} });
  assert.equal(h.api.getSettingsActiveSectionId(), 'remote-control', 'remote-control is a selectable nav destination');
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-remote-nav="remote-control"[^>]*aria-current="true"/.test(html), 'remote active state survives re-render');
  assert.ok(!/data-settings-nav="account"[^>]*aria-current/.test(html), 'legacy Account is no longer current when remote is selected');
  assert.ok(!/data-schedules-nav="schedules"[^>]*aria-current/.test(html), 'Schedules is not current while remote is selected');
});

// ---------------------------------------------------------------------------
// 3. Load/render: real status/scopes/pairings/devices/commands/audit/travel
// ---------------------------------------------------------------------------
test('Remote Control render: loading/idle placeholders, real status/scopes/pairings/devices/commands/audit/travel data, empty states, malformed/network fail closed and recover', async () => {
  const h0 = createHarness({ url: CODE_BOOT });
  h0.api.settingsRemoteUi.loading = true;
  assert.ok(h0.api.settingsRemoteBodyHtml().includes('data-remote-loading="1"'), 'loading placeholder exists');
  h0.api.settingsRemoteUi.loading = false;
  assert.ok(h0.api.settingsRemoteBodyHtml().includes('data-remote-idle="1"'), 'idle placeholder exists');
  assert.equal(h0.api.settingsRemoteBodyHtml().includes('data-remote-section="status"'), false, 'no sections before a real read');

  const server = makeRemoteServer();
  const h = attachRemote(createHarness({ url: CODE_BOOT }), server);
  await openRemote(h);
  const ui = h.api.settingsRemoteUi;
  assert.equal(ui.blocked, false);
  assert.equal(ui.error, null);
  assert.ok(ui.loadedAt > 0);
  assert.equal(ui.status.hostId, 'host-w233');
  assert.equal(ui.scopes.scopes.length, 4);
  assert.equal(ui.pairings.pairings.length, 2);
  assert.equal(ui.devices.devices.length, 3);
  assert.equal(ui.commands.commands.length, 3);
  assert.equal(ui.audit.entries.length, 3);
  assert.equal(ui.travel.report.overall.status, 'Untested');
  assert.equal(remoteReads(server), 7, 'initial load reads all seven real GET routes exactly once');
  for (const pathname of ['/api/v1/remote-control/status', '/api/v1/remote-control/scopes', '/api/v1/remote-control/pairings',
    '/api/v1/remote-control/devices', '/api/v1/remote-control/commands', '/api/v1/remote-control/audit',
    '/api/v1/remote-control/travel-readiness']) {
    assert.equal(remoteRequests(server, 'GET', pathname).length, 1, `initial load GET ${pathname}`);
  }

  let html = remoteBody(h);
  assert.ok(html.includes('host-w233'));
  assert.ok(html.includes('data-remote-transport-note="1"'));
  assert.ok(html.includes('data-remote-section="phone-transport"'));
  assert.ok(html.includes('data-remote-mobile-transport-state="wired_local_loopback_lan_http"'));
  assert.ok(html.includes('<dt>Owner desktop API</dt><dd>wired'));
  assert.equal(html.includes('not_wired_in_this_slice'), false, 'legacy slice value is not rendered as current transport truth');
  assert.equal(html.includes('Mobile transport not included'), false, 'stale transport copy is not rendered');
  assert.equal(countOf(html, 'data-remote-scope="'), 4, 'four real scopes rendered');
  assert.ok(html.includes('Full Admin is never grantable (confirmed false)'));
  assert.ok(html.includes('stop_current_task'));
  assert.ok(html.includes('data-remote-pairing="pair_seed"'));
  assert.ok(html.includes('data-remote-pairing="pair_claimed"'));
  assert.ok(html.includes('data-remote-pairing-status="claimed"'));
  assert.ok(html.includes('Seed claimed phone'));
  assert.ok(html.includes('data-remote-pairing-cancel="pair_seed"'));
  assert.ok(html.includes('data-remote-pairing-cancel="pair_claimed"'));
  assert.ok(html.includes('data-remote-pairing-create="1"'));
  assert.ok(html.includes('data-remote-claim="1"'));
  assert.equal(countOf(html, 'data-remote-device="'), 3, 'all credential views rendered including revoked');
  assert.ok(html.includes('data-remote-device-state="revoked"'));
  assert.ok(html.includes('data-remote-device-revoke="device_seed_1"'));
  assert.ok(html.includes('data-remote-credential-revoke="cred_seed_1"'));
  assert.ok(html.includes('data-remote-command="cmd_pending"'));
  assert.ok(html.includes('data-remote-command-executed="false"'));
  assert.ok(html.includes('data-remote-command="cmd_executed"'));
  assert.ok(html.includes('data-remote-command-executed="true"'));
  assert.ok(html.includes('host receipt: executed'));
  assert.ok(html.includes('Seeded pending prompt'));
  assert.ok(html.includes('rcpt_1'));
  assert.ok(html.includes('read only'));
  assert.equal(html.includes('data-remote-command-ack'), false, 'no command acknowledgement control');
  assert.ok(html.includes('data-remote-travel-status="Untested"'));
  assert.ok(html.includes('Remote wake: not supported'));
  assert.ok(html.includes('Offline emergency-stop delivery: not guaranteed'));
  assert.ok(html.includes('Off-LAN verification: not verified'));
  assert.ok(html.includes('data-remote-travel-check="connectivity"'));
  assert.ok(html.includes('data-remote-travel-limitations="1"'));
  assert.ok(html.includes('data-remote-audit="pairing_created"'));
  assert.ok(html.includes('data-remote-audit="command_accepted"'));
  assert.ok(html.includes('data-remote-sweep="1"'));
  assert.equal(html.includes('SEED-CODE'), false, 'the seed manual code is never returned by any read or rendered');
  assert.equal(html.includes('seedtoken'), false, 'the seed QR token is never returned by any read or rendered');
  const ownerNote = h.api.settingsRemoteHtml(h.api.filterSettingsSections(''));
  assert.ok(ownerNote.includes('data-remote-owner-note="1"'), 'owner-only note is always shown');

  // Empty states (no pairings, devices, commands or audit rows).
  server.pairings.clear();
  server.credentials.length = 0;
  server.commands.length = 0;
  server.audit.length = 0;
  assert.equal(await h.api.refreshSettingsRemote(), true);
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-pairings-empty="1"'));
  assert.ok(html.includes('data-remote-devices-empty="1"'));
  assert.ok(html.includes('data-remote-commands-empty="1"'));
  assert.ok(html.includes('data-remote-audit-empty="1"'));
  assert.equal(html.includes('data-remote-pairing="pair_seed"'), false, 'stale rows cleared on real re-read');

  // Malformed 200 status → invalid, all data cleared (no partial mixed state).
  server.override = ({ method, pathname }) => (method === 'GET' && pathname === '/api/v1/remote-control/status' ? jsonResponse({ hostId: 5 }) : undefined);
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.error.kind, 'invalid');
  assert.equal(ui.status, null);
  assert.equal(ui.devices, null);
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-error="1"'));
  assert.ok(html.includes('data-remote-error-kind="invalid"'));
  assert.equal(html.includes('data-remote-section="status"'), false, 'no stale sections on malformed response');
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);

  // Travel honesty claiming remote wake → rejected as malformed; never rendered as supported.
  server.override = ({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/v1/remote-control/travel-readiness') {
      const bad = remoteTravelFixture(); bad.report.guarantees.remoteWakeSupported = true;
      return jsonResponse(bad);
    }
    return undefined;
  };
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.error.kind, 'invalid');
  assert.equal(ui.travel, null);
  assert.equal(remoteBody(h).includes('Remote wake: not supported'), false, 'dishonest travel report is not shown');
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);

  // Network failure → network kind; recovery.
  server.reject = new Error('offline');
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.error.kind, 'network');
  assert.ok(remoteBody(h).includes('data-remote-error-kind="network"'));
  server.reject = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);
  assert.equal(ui.error, null);
});

// ---------------------------------------------------------------------------
// 4. Fail closed: 401/403/404/503/malformed + zero-request non-owner
// ---------------------------------------------------------------------------
test('Remote Control fail closed: 401/403 owner-only block, 404 unsupported, 503 unavailable, malformed invalid, non-owner zero requests, recovery', async () => {
  const server = makeRemoteServer();
  const h = attachRemote(createHarness({ url: CODE_BOOT }), server);
  await openRemote(h);
  const ui = h.api.settingsRemoteUi;
  assert.ok(remoteBody(h).includes('data-remote-section="status"'));

  // 403 blocks the whole card and clears every section + form.
  server.override = () => jsonResponse({ error: 'not owner', code: 'authz/forbidden' }, 403);
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.blocked, true);
  assert.equal(ui.status, null);
  assert.equal(ui.devices, null);
  assert.equal(ui.challenge, null);
  let html = remoteBody(h);
  assert.ok(html.includes('data-remote-blocked="1"'));
  assert.ok(html.includes('data-remote-owner-only-blocked="1"'));
  assert.equal(html.includes('data-remote-section="status"'), false, 'no stale sections while blocked');
  assert.equal(html.includes('data-remote-pairing-create="1"'), false, 'no pairing form while blocked');
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);
  assert.equal(ui.blocked, false);
  assert.ok(remoteBody(h).includes('data-remote-section="status"'));

  // 401 -> owner sign-in message.
  server.override = () => jsonResponse({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.blocked, true);
  assert.ok(ui.blockedMessage.includes('sign in'), '401 says sign in as owner');
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);

  // 404 -> unsupported, data cleared, no form.
  server.override = () => jsonResponse({ error: 'not found', code: 'route/not-wired' }, 404);
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.blocked, false);
  assert.equal(ui.error.kind, 'unsupported');
  assert.equal(ui.status, null);
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-error-kind="unsupported"'));
  assert.equal(html.includes('data-remote-pairing-create="1"'), false, '404 leaves no form');
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);

  // 503 -> unavailable.
  server.override = () => jsonResponse({ error: 'state unreadable', code: 'remote_state_unreadable' }, 503);
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.error.kind, 'unavailable');
  assert.equal(ui.status, null);
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-error-kind="unavailable"'));
  assert.equal(html.includes('data-remote-section="status"'), false, '503 clears stale sections');
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);

  // Malformed 200 -> invalid.
  server.override = ({ method, pathname }) => (method === 'GET' && pathname === '/api/v1/remote-control/devices' ? jsonResponse({ devices: null, count: 0 }) : undefined);
  assert.equal(await h.api.refreshSettingsRemote(), false);
  assert.equal(ui.error.kind, 'invalid');
  assert.equal(ui.devices, null);
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);
  assert.ok(remoteBody(h).includes('data-remote-section="devices"'));

  // A positively identified non-owner sends zero remote-control requests.
  const server2 = makeRemoteServer();
  const h2 = attachRemote(createHarness({ url: CODE_BOOT }), server2);
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h2.fetchCalls.filter((line) => String(line).includes('/api/v1/remote-control')).length, 0, 'non-owner remote reads are skipped');
  assert.equal(server2.requests.length, 0, 'non-owner sends zero remote-control requests');
  assert.equal(h2.api.settingsRemoteUi.blocked, true);
  assert.ok(h2.api.settingsRemoteBodyHtml().includes('data-remote-owner-only-blocked="1"'));
  assert.equal(h2.api.settingsRemoteUi.status, null);
  const ownerNote = h2.api.settingsRemoteHtml(h2.api.filterSettingsSections(''));
  assert.ok(ownerNote.includes('data-remote-owner-note="1"'), 'owner-only note is always shown');
  // Even a retry stays request-free for the identified non-owner.
  assert.equal(await h2.api.refreshSettingsRemote(), false);
  assert.equal(server2.requests.length, 0, 'retry by non-owner still sends nothing');
});

// ---------------------------------------------------------------------------
// 5. Pairing create / claim / detail / confirm / cancel
// ---------------------------------------------------------------------------
test('Remote Control pairing flows: validation sends nothing, exact create/claim/confirm/cancel bodies, ephemeral code copy, one-time credential never displayed or stored, full state re-read', async () => {
  const server = makeRemoteServer();
  const h = attachRemote(createHarness({ url: CODE_BOOT }), server);
  await openRemote(h);
  const ui = h.api.settingsRemoteUi;

  // --- create validation --------------------------------------------------
  ui.pairingForm.scopes = [];
  assert.equal(await h.api.createRemotePairing(), false);
  assert.ok(ui.actionError.includes('at least one scope'));
  assert.equal(server.writes.length, 0, 'empty scopes sends nothing');
  ui.pairingForm.scopes = ['full_admin'];
  assert.equal(await h.api.createRemotePairing(), false);
  assert.ok(ui.actionError.includes('Full Admin is never grantable'));
  assert.equal(server.writes.length, 0, 'full_admin sends nothing');
  ui.pairingForm.scopes = ['view'];
  ui.pairingForm.label = 'x'.repeat(81);
  assert.equal(await h.api.createRemotePairing(), false);
  assert.ok(ui.actionError.includes('at most 80 characters'));
  assert.equal(server.writes.length, 0, 'over-long label sends nothing');

  // --- create: exact body, ephemeral challenge shown, seven GETs re-read ----
  const readsBeforeCreate = remoteReads(server);
  ui.pairingForm = { label: '  Pocket test phone  ', scopes: ['view', 'emergency_stop'] };
  assert.equal(await h.api.createRemotePairing(), true);
  const createWrite = server.writes.find((w) => w.method === 'POST' && w.pathname === '/api/v1/remote-control/pairings');
  assert.ok(createWrite, 'create posted to the real pairings route');
  assert.deepEqual(createWrite.body, { scopes: ['view', 'emergency_stop'], label: 'Pocket test phone' }, 'create sends only scopes + trimmed label');
  const createdId = ui.challenge.pairingId;
  assert.match(createdId, /^pair_new_/);
  assert.ok(ui.challenge.manualCode.includes('-'), 'ephemeral manual code present in memory');
  assert.ok(ui.challenge.qrPayload.startsWith('shall-remote://pair?'));
  assert.equal(remoteReads(server) - readsBeforeCreate, 7, 'create re-reads all seven real GET routes');
  let html = remoteBody(h);
  assert.ok(html.includes('data-remote-challenge="1"'));
  assert.ok(html.includes('data-remote-challenge-status="active"'));
  assert.ok(html.includes('data-remote-challenge-code="1"'));
  assert.ok(html.includes('data-remote-challenge-qr="1"'));
  assert.ok(html.includes(ui.challenge.manualCode), 'created manual code is shown once');
  assert.ok(html.includes(ui.challenge.qrPayload.replace(/&/g, '&amp;')), 'created QR payload is shown once (HTML-escaped)');
  assert.ok(html.includes('shown once'));
  assert.ok(html.includes(ui.challenge.expiresAt), 'expiry is shown');
  assert.equal(html.includes('data-remote-challenge-code="1">SEED-CODE'), false, 'an older seed code is never shown');

  // copy manual code + QR payload via clipboard; no network.
  const copied = [];
  h.context.navigator.clipboard = { writeText: async (text) => { copied.push(text); } };
  assert.equal(h.api.copyRemoteChallenge('manual'), true);
  await tick();
  assert.equal(copied[0], ui.challenge.manualCode);
  assert.ok(ui.actionNotice.includes('manual code copied'));
  assert.equal(h.api.copyRemoteChallenge('qr'), true);
  await tick();
  assert.equal(copied[1], ui.challenge.qrPayload);
  const writesBeforeDismiss = server.writes.length;
  clickRemote(h, { remoteChallengeDismiss: '1' });
  assert.equal(ui.challenge, null, 'dismiss clears the ephemeral challenge from memory');
  assert.equal(server.writes.length, writesBeforeDismiss, 'dismiss sends nothing');

  // --- claim validation ----------------------------------------------------
  assert.equal(await h.api.claimRemotePairing(), false);
  assert.ok(ui.actionError.includes('pairing id'));
  assert.equal(server.writes.filter((w) => /\/claim$/.test(w.pathname)).length, 0, 'missing pairing id sends nothing');
  h.api.prefillRemoteClaim('pair_seed');
  assert.equal(ui.claim.pairingId, 'pair_seed');
  setRemoteField(h, 'claimDeviceName', 'Pocket test phone');
  setRemoteField(h, 'claimPlatform', 'ios');
  setRemoteField(h, 'claimProof', server.seedManualCode);
  ui.claim.proof = '';
  assert.equal(await h.api.claimRemotePairing(), false);
  assert.ok(ui.actionError.includes('manual code'));
  assert.equal(server.writes.filter((w) => /\/claim$/.test(w.pathname)).length, 0, 'missing proof sends nothing');

  // --- claim (manual): exact body, 7 GETs + 1 detail GET, confirm form shown
  const readsBeforeClaim = remoteReads(server);
  setRemoteField(h, 'claimProof', server.seedManualCode);
  setRemoteField(h, 'claimAppVersion', '1.2.3');
  assert.equal(await h.api.claimRemotePairing(), true);
  const claimWrite = server.writes.filter((w) => /\/claim$/.test(w.pathname)).pop();
  assert.equal(claimWrite.pathname, '/api/v1/remote-control/pairings/pair_seed/claim');
  assert.deepEqual(claimWrite.body, {
    manualCode: server.seedManualCode,
    device: { name: 'Pocket test phone', platform: 'ios', appVersion: '1.2.3' },
  }, 'claim sends only the proof + device fields, no identity/actor/credential fields');
  assert.equal(Object.prototype.hasOwnProperty.call(claimWrite.body, 'identity'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(claimWrite.body, 'qrPayload'), false);
  assert.equal(remoteReads(server) - readsBeforeClaim, 8, 'claim re-reads all seven routes then GET pairing detail');
  assert.equal(ui.pairingDetail.pairingId, 'pair_seed');
  assert.equal(ui.pairingDetail.pairing.status, 'claimed');
  assert.equal(ui.claim.proof, '', 'the single-use proof is cleared from UI state after claim');
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-pairing-detail="pair_seed"'));
  assert.ok(html.includes('acct:owner-1'), 'detail shows the server-derived identity subject for confirmation');
  assert.ok(html.includes(ui.pairingDetail.pairing.deviceFingerprint), 'detail shows the claimed fingerprint for confirmation');
  assert.ok(html.includes('data-remote-confirm="1"'));
  assert.ok(html.includes('data-remote-confirm-scope="view"'));
  assert.ok(html.includes('data-remote-confirm-scope="emergency_stop"'));

  // --- confirm validation ---------------------------------------------------
  ui.confirm.scopes = [];
  assert.equal(await h.api.confirmRemotePairing(), false);
  assert.ok(ui.actionError.includes('at least one granted scope'));
  ui.confirm.scopes = ['view', 'approve_scoped'];
  assert.equal(await h.api.confirmRemotePairing(), false);
  assert.ok(ui.actionError.includes('only shrink'));
  ui.confirm.scopes = ['full_admin'];
  assert.equal(await h.api.confirmRemotePairing(), false);
  assert.ok(ui.actionError.includes('Full Admin') || ui.actionError.includes('only shrink'));
  assert.equal(server.writes.filter((w) => /\/confirm$/.test(w.pathname)).length, 0, 'invalid confirm sends nothing');

  // --- confirm (shrink to view + label): exact body, credential never shown -
  const readsBeforeConfirm = remoteReads(server);
  ui.confirm.scopes = ['view'];
  setRemoteField(h, 'confirmLabel', 'Pocket phone');
  assert.equal(await h.api.confirmRemotePairing(), true);
  const confirmWrite = server.writes.filter((w) => /\/confirm$/.test(w.pathname)).pop();
  assert.equal(confirmWrite.pathname, '/api/v1/remote-control/pairings/pair_seed/confirm');
  assert.deepEqual(confirmWrite.body, {
    deviceFingerprint: server.pairings.get('pair_seed').deviceFingerprint,
    identitySubject: 'acct:owner-1',
    scopes: ['view'],
    label: 'Pocket phone',
  }, 'confirm echoes the claimed fingerprint/subject, relies on shrink-only scopes and never sends a credential/proof');
  assert.equal(Object.prototype.hasOwnProperty.call(confirmWrite.body, 'credential'), false);
  assert.equal(remoteReads(server) - readsBeforeConfirm, 7, 'confirm re-reads all seven GET routes');
  assert.ok(ui.actionNotice.includes('intentionally not displayed or stored'), 'notice states the credential is never displayed');
  assert.equal(ui.pairingDetail, null, 'confirmed pairing detail is closed');
  assert.equal(ui.challenge, null, 'any created challenge is cleared after confirm');
  html = remoteBody(h);
  for (const raw of server.rawCredentials) {
    assert.equal(html.includes(raw), false, `raw one-time credential ${raw} never appears in rendered HTML`);
    assert.equal(JSON.stringify(ui).includes(raw), false, `raw one-time credential ${raw} never stored in UI state`);
  }
  assert.ok(html.includes('data-remote-credential="cred_new_'), 'the new credential view appears from the real GET after confirm');
  assert.ok(html.includes('data-remote-device-state="active"'));

  // --- approval-scoped confirm path (seed claimed pairing; full requested set, approval scopes)
  const readsBeforeDetail = remoteReads(server);
  assert.equal(await h.api.toggleRemotePairingDetail('pair_claimed'), true);
  assert.equal(remoteReads(server) - readsBeforeDetail, 1, 'detail GET is the only request');
  assert.deepEqual([...ui.confirm.scopes].sort(), ['approve_scoped', 'view'], 'confirm defaults to the requested scopes');
  assert.equal(await h.api.confirmRemotePairing(), false);
  assert.ok(ui.actionError.includes('approvalScopeId'), 'approve_scoped requires explicit approval scopes client-side');
  setRemoteField(h, 'confirmApprovalScopes', ' scope-a, scope-b ,scope-a');
  assert.equal(await h.api.confirmRemotePairing(), true);
  const approvalConfirm = server.writes.filter((w) => /\/confirm$/.test(w.pathname)).pop();
  assert.equal(approvalConfirm.pathname, '/api/v1/remote-control/pairings/pair_claimed/confirm');
  assert.deepEqual(approvalConfirm.body, {
    deviceFingerprint: 'c'.repeat(64),
    identitySubject: 'acct:owner-1',
    approvalScopeIds: ['scope-a', 'scope-b'],
  }, 'unchanged requested scopes are omitted; explicit approval scopes are deduped and sent');
  assert.equal(Object.prototype.hasOwnProperty.call(approvalConfirm.body, 'scopes'), false);

  // --- QR proof claim path --------------------------------------------------
  ui.pairingForm = { label: '', scopes: ['view'] };
  assert.equal(await h.api.createRemotePairing(), true);
  const qrId = ui.challenge.pairingId;
  const qrPayload = ui.challenge.qrPayload;
  ui.claim = { pairingId: qrId, method: 'qr', proof: qrPayload, deviceName: 'QR phone', platform: 'android', appVersion: '' };
  assert.equal(await h.api.claimRemotePairing(), true);
  const qrClaim = server.writes.filter((w) => /\/claim$/.test(w.pathname)).pop();
  assert.deepEqual(qrClaim.body, { qrPayload, device: { name: 'QR phone', platform: 'android' } }, 'QR claim sends the qrPayload proof, no manualCode/appVersion when blank');

  // --- cancel challenge: confirm gate, exact body, challenge cleared --------
  ui.pairingForm = { label: '', scopes: ['view'] };
  assert.equal(await h.api.createRemotePairing(), true);
  const cancelId = ui.challenge.pairingId;
  const writesBeforeCancel = server.writes.length;
  h.context.confirm = () => false;
  assert.equal(await h.api.cancelRemotePairing(cancelId), false);
  assert.equal(server.writes.length, writesBeforeCancel, 'cancelled dialog sends nothing');
  h.context.confirm = () => true;
  const readsBeforeCancel = remoteReads(server);
  assert.equal(await h.api.cancelRemotePairing(cancelId), true);
  const cancelWrite = server.writes.filter((w) => /\/cancel$/.test(w.pathname)).pop();
  assert.equal(cancelWrite.pathname, `/api/v1/remote-control/pairings/${cancelId}/cancel`);
  assert.deepEqual(cancelWrite.body, {}, 'cancel sends only the required empty body');
  assert.equal(remoteReads(server) - readsBeforeCancel, 7, 'cancel re-reads all seven GET routes');
  assert.equal(ui.challenge, null, 'cancelled challenge is cleared from memory');
  assert.equal(remoteBody(h).includes(`data-remote-pairing="${cancelId}"`), false, 'cancelled challenge leaves the pending list');
  assert.equal(await h.api.cancelRemotePairing('pair_nope'), false);
  assert.ok(ui.actionError.includes('not in the last real read'), 'unknown pairing never sends');
  assert.equal(server.writes.filter((w) => w.pathname.includes('pair_nope')).length, 0);
});

// ---------------------------------------------------------------------------
// 6. Devices / credentials revoke, sweep, failure honesty
// ---------------------------------------------------------------------------
test('Remote Control revoke/sweep: confirm gate, exact empty bodies, real re-read, honest failure and recovery', async () => {
  const server = makeRemoteServer();
  const h = attachRemote(createHarness({ url: CODE_BOOT }), server);
  await openRemote(h);
  const ui = h.api.settingsRemoteUi;

  // Confirm gate: cancel sends nothing.
  h.context.confirm = () => false;
  assert.equal(await h.api.revokeRemoteDevice('device_seed_1'), false);
  assert.equal(await h.api.revokeRemoteCredential('cred_other_1'), false);
  assert.equal(server.writes.length, 0, 'cancelled revoke dialogs send nothing');

  // Unknown ids never send.
  h.context.confirm = () => true;
  ui.actionError = null;
  assert.equal(await h.api.revokeRemoteDevice('device_nope'), false);
  assert.ok(ui.actionError.includes('not in the last real read'));
  assert.equal(await h.api.revokeRemoteCredential('cred_nope'), false);
  assert.equal(server.writes.length, 0, 'unknown ids send nothing');

  // Device revoke: exact empty body, state refreshed from the real GET.
  const readsBeforeDevice = remoteReads(server);
  assert.equal(await h.api.revokeRemoteDevice('device_seed_1'), true);
  const deviceWrite = remoteWrite(server);
  assert.equal(deviceWrite.pathname, '/api/v1/remote-control/devices/device_seed_1/revoke');
  assert.deepEqual(deviceWrite.body, {}, 'device revoke sends only the required empty body');
  assert.equal(remoteReads(server) - readsBeforeDevice, 7, 'device revoke re-reads all seven GET routes');
  assert.equal(ui.devices.devices.find((d) => d.credentialId === 'cred_seed_1').state, 'revoked');
  let html = remoteBody(h);
  assert.ok(html.includes('data-remote-credential="cred_seed_1"'));
  assert.ok(/data-remote-device="device_seed_1" data-remote-credential="cred_seed_1" data-remote-device-state="revoked"/.test(html.replace(/\s+/g, ' ')));
  assert.equal(html.includes('data-remote-device-revoke="device_seed_1"'), false, 'revoked device has no revoke button');
  assert.equal(html.includes('data-remote-credential-revoke="cred_seed_1"'), false, 'revoked credential has no revoke button');
  assert.ok(ui.actionNotice.includes('revoked'));

  // Credential revoke: exact empty body, re-read.
  const readsBeforeCred = remoteReads(server);
  assert.equal(await h.api.revokeRemoteCredential('cred_other_1'), true);
  const credentialWrite = remoteWrite(server);
  assert.equal(credentialWrite.pathname, '/api/v1/remote-control/credentials/cred_other_1/revoke');
  assert.deepEqual(credentialWrite.body, {}, 'credential revoke sends only the required empty body');
  assert.equal(remoteReads(server) - readsBeforeCred, 7, 'credential revoke re-reads all seven GET routes');
  assert.equal(ui.devices.devices.find((d) => d.credentialId === 'cred_other_1').state, 'revoked');
  html = remoteBody(h);
  assert.equal(html.includes('data-remote-credential-revoke="cred_other_1"'), false);

  // Sweep: POST {}, success notice, all seven re-read.
  server.sweepResult = { expiredPairings: 2, expiredCredentials: 1, at: iso(Date.now()) };
  const readsBeforeSweep = remoteReads(server);
  assert.equal(await h.api.sweepRemote(), true);
  const sweepWrite = remoteWrite(server);
  assert.equal(sweepWrite.pathname, '/api/v1/remote-control/sweep');
  assert.deepEqual(sweepWrite.body, {}, 'sweep sends only the required empty body');
  assert.equal(remoteReads(server) - readsBeforeSweep, 7, 'sweep re-reads all seven GET routes');
  assert.ok(ui.actionNotice.includes('2 expired pairing(s)'));
  assert.ok(ui.actionNotice.includes('1 expired credential(s)'));

  // Sweep malformed 200 → honest action error; the subsequent full re-read still succeeds.
  server.override = ({ method, pathname }) => (method === 'POST' && pathname === '/api/v1/remote-control/sweep' ? jsonResponse({ sweep: { expiredPairings: 'two' } }) : undefined);
  assert.equal(await h.api.sweepRemote(), false);
  assert.ok(ui.actionError.includes('unexpected sweep payload'));
  assert.ok(ui.status !== null, 'state remains from the successful re-read after the failed mutation');
  assert.ok(remoteBody(h).includes('data-remote-action-error="1"'));
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);

  // A 403 on a revoke blocks and clears everything (fail closed).
  server.override = ({ method, pathname }) => (method === 'POST' && /\/revoke$/.test(pathname) ? jsonResponse({ error: 'not owner' }, 403) : undefined);
  assert.equal(await h.api.revokeRemoteDevice('device_other_1'), false);
  assert.equal(ui.blocked, true);
  assert.equal(ui.devices, null);
  assert.ok(remoteBody(h).includes('data-remote-owner-only-blocked="1"'));
  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);
  assert.ok(remoteBody(h).includes('data-remote-section="devices"'));
});

// ---------------------------------------------------------------------------
// 7. Additive mobileTransport truth, /remote/ link, limitations, fallbacks
// ---------------------------------------------------------------------------
test('Remote Control phone transport: real additive mobileTransport truth, /remote/ link with noopener, honest limitations, and absent/unknown/malformed fallback', async () => {
  const server = makeRemoteServer();
  const h = attachRemote(createHarness({ url: CODE_BOOT }), server);
  await openRemote(h);
  const ui = h.api.settingsRemoteUi;
  assert.equal(ui.status.transport.mobileNetworkTransport, 'not_wired_in_this_slice', 'legacy w230 field stays in the API shape');
  assert.equal(ui.status.mobileTransport.state, 'wired_local_loopback_lan_http', 'UI reads the additive mobileTransport block');
  assert.equal(ui.status.mobileTransport.phonePage, '/remote/');

  let html = remoteBody(h);
  assert.ok(html.includes('data-remote-mobile-transport="1"'));
  assert.ok(html.includes('data-remote-mobile-transport-reported="true"'));
  assert.ok(html.includes('data-remote-mobile-transport-available="true"'));
  assert.ok(html.includes('data-remote-mobile-transport-state="wired_local_loopback_lan_http"'));
  assert.ok(html.includes('<code>wired_local_loopback_lan_http</code>'), 'the reported state is shown from the real API field');
  assert.ok(html.includes('Transport</dt><dd>same-origin HTTP over loopback or a host-allowed LAN address'), 'transport facts come from the additive block');
  assert.ok(html.includes('Off-LAN verified</dt><dd>not verified'), 'off-LAN is not claimed');
  assert.ok(html.includes('TLS</dt><dd>not provided — plain HTTP'), 'TLS absence is shown honestly');
  assert.ok(html.includes('data-remote-phone-link-row="1"'));
  assert.equal(countOf(html, 'data-remote-phone-link="1"'), 1, 'exactly one phone page link');
  const link = html.match(/<a[^>]*data-remote-phone-link="1"[^>]*>/);
  assert.ok(link, 'phone page link anchor exists');
  assert.match(link[0], /href="\/remote\/"/);
  assert.match(link[0], /target="_blank"/);
  assert.match(link[0], /rel="noopener"/);
  assert.equal(/href="(?:https?:)?\/\//.test(link[0]), false, 'the phone link stays same-origin');
  assert.ok(html.includes('data-remote-mobile-limitations="1"'));
  assert.ok(html.includes('HTTPS is required for the service worker and an installable PWA'));
  assert.ok(html.includes('Local loopback/LAN HTTP only — not off-LAN verified'));
  assert.ok(html.includes('plain HTTP on a LAN address the page still loads, but it is not installable'));
  assert.ok(html.includes('a real phone or off-LAN access has not been verified'));
  assert.equal(html.includes('Mobile transport not included'), false);
  assert.equal(html.includes('No mobile network transport'), false);
  assert.equal(html.includes('not_wired_in_this_slice'), false, 'the legacy slice value is not presented as the current truth');

  const statusOverride = (mutate) => ({ method, pathname }) => {
    if (method === 'GET' && pathname === '/api/v1/remote-control/status') {
      const payload = remoteStatusFixture(server);
      mutate(payload);
      return jsonResponse(payload);
    }
    return undefined;
  };

  // Absent additive block (older runtime): still a valid status, rest of the card renders,
  // availability is not claimed and no /remote/ link is shown.
  server.override = statusOverride((payload) => { delete payload.mobileTransport; });
  assert.equal(await h.api.refreshSettingsRemote(), true, 'missing mobileTransport is a valid older status shape');
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-mobile-transport-reported="false"'));
  assert.ok(html.includes('data-remote-mobile-transport-available="false"'));
  assert.ok(html.includes('data-remote-mobile-transport-fallback="1"'));
  assert.ok(html.includes('does not report the additive'));
  assert.equal(html.includes('data-remote-mobile-transport-state='), false);
  assert.equal(html.includes('data-remote-phone-link="1"'), false, 'no phone link without reported transport');
  assert.ok(html.includes('data-remote-section="status"'), 'host status still renders on fallback');
  assert.ok(html.includes('host-w233'));
  assert.equal(ui.status.transport.mobileNetworkTransport, 'not_wired_in_this_slice', 'legacy field still present but ignored for availability');

  // Malformed, state-less, non-record and unsafe-phonePage variants all stay fail-closed:
  // the response is accepted (no stale-data wipe) and availability/link are not claimed.
  const badShapes = [
    null,
    'not-a-record',
    {},
    { state: 7, phonePage: '/remote/' },
    { state: 'wired_local_loopback_lan_http' },
    { state: 'wired_local_loopback_lan_http', phonePage: 'https://evil.example/remote/' },
    { state: 'wired_local_loopback_lan_http', phonePage: '//evil.example/remote/' },
    { state: 'wired_local_loopback_lan_http', phonePage: 'javascript:alert(1)' },
    { state: 'wired_local_loopback_lan_http', phonePage: '/remote/\\evil' },
  ];
  for (const bad of badShapes) {
    server.override = statusOverride((payload) => { payload.mobileTransport = bad; });
    assert.equal(await h.api.refreshSettingsRemote(), true, `bad mobileTransport ${JSON.stringify(bad)} is treated as a reported fallback, not a failed load`);
    html = remoteBody(h);
    assert.equal(html.includes('data-remote-phone-link="1"'), false, 'no phone link for missing/unsafe phonePage');
    assert.equal(html.includes('data-remote-mobile-transport-available="true"'), false, 'no availability claim without a safe reported page');
    assert.ok(html.includes('data-remote-section="phone-transport"'));
    assert.ok(html.includes('data-remote-section="status"'), 'rest of the live card remains visible');
  }

  // A reported but unrecognised state is shown verbatim without an availability claim.
  server.override = statusOverride((payload) => {
    payload.mobileTransport = { ...payload.mobileTransport, state: 'wired_fixture_unknown_state', phonePage: '/remote/?fixture=1' };
  });
  assert.equal(await h.api.refreshSettingsRemote(), true);
  html = remoteBody(h);
  assert.ok(html.includes('data-remote-mobile-transport-state="wired_fixture_unknown_state"'));
  assert.ok(html.includes('does not recognise as an available phone transport'));
  assert.ok(html.includes('data-remote-mobile-transport-available="false"'));
  assert.equal(html.includes('data-remote-phone-link="1"'), false, 'unrecognised state is not rendered as an available link');

  // The link href is the runtime-reported phonePage (not a hard-coded URL) when it is a safe same-origin path.
  server.override = statusOverride((payload) => {
    payload.mobileTransport = { ...payload.mobileTransport, phonePage: '/remote/?via=status' };
  });
  assert.equal(await h.api.refreshSettingsRemote(), true);
  html = remoteBody(h);
  assert.match(html, /<a[^>]*href="\/remote\/\?via=status"[^>]*data-remote-phone-link="1"/, 'href comes from the real mobileTransport.phonePage');
  assert.ok(html.includes('target="_blank" rel="noopener"'));

  server.override = null;
  assert.equal(await h.api.refreshSettingsRemote(), true);
  html = remoteBody(h);
  assert.match(html, /<a[^>]*href="\/remote\/"[^>]*data-remote-phone-link="1"/, 'baseline link points at /remote/');
});
