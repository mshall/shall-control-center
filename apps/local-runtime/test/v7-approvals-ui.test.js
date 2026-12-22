// V7 C1 follow-up — Mission pending-approval decision controls (VM UI test).
// Harness is reused verbatim from v7-mission-ui.test.js (real v3-client.js /
// v3-style.css in a Node VM with a mocked fetch). Focus: fail-closed actions,
// confirm text, digest/revision body, request_changes prompt, refresh.
//
// Node VM tests run the REAL v3-client.js / v3-style.css source with the real
// pure modules injected and a mocked fetch boundary. No network and no browser
// is needed. The opt-in Chromium proof lives in v7-mission-ui-live-e2e.test.js.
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
    if (pathname.startsWith('/api/v1/approvals')) {
      if (typeof options.onApprovalRoute === 'function') return options.onApprovalRoute({ pathname, method, body: reqBody, raw, url: u, jsonResponse });
      return jsonResponse({});
    }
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
    'decideV7MissionApproval', 'decideV7MissionPendingApproval', 'reconcileV7MissionNightShift', 'resumeV7MissionNightShift',
    'v7MissionUiError', 'v7MissionSpendShort', 'v7MissionRowHtml', 'v7MissionReportHtml',
    'v7MissionRuntimeHtml', 'v7MissionNightShiftHtml', 'v7MissionNightPreviewHtml',
    'v7MissionApprovalImpactText', 'v7MissionNightShiftValid', 'v7MissionMissionValid',
    'v7MissionReportValid', 'v7MissionReconciliationEntries',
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
// Deterministic w223-shaped fixtures. These mirror the fields the real owner
// routes return (Mission Control rows/summary/runtime, morning report,
// Night Shift status/preview/controller results) — no invented response fields
// are required by the client.
// ---------------------------------------------------------------------------
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const DIGEST = 'd'.repeat(64);
const clone = (value) => JSON.parse(JSON.stringify(value));

function missionFixture() {
  const usdSpend = (measuredMinor, recordCount) => ({
    complete: true, unknownCount: 0, recordCount,
    currencies: [{ currency: 'USD', measuredMinor, estimatedMinor: 0, includedMinor: 0, unknownCount: 0, unknownAmountMinor: null, knownTotalMinor: measuredMinor, recordCount, complete: true }],
  });
  const emptySpend = () => ({ complete: true, unknownCount: 0, recordCount: 0, currencies: [] });
  const rowA = {
    id: 'goal-a', kind: 'goal', workspaceId: 'w1', workspaceName: 'Alpha', projectId: 'p1', projectName: 'Alpha One',
    goalId: 'goal-a', goalTitle: 'Ship Mission Control UI',
    goal: { id: 'goal-a', title: 'Ship Mission Control UI', state: 'needs_action', stateLabel: 'Needs action', priority: 'high', ownerId: 'owner-1' },
    state: 'needs_action', status: 'needs_action', stateLabel: 'Needs action', priority: 'high',
    runningAgents: [{ id: 'run-1', agentId: 'agent-a', name: 'Verifier', status: 'running', currentTaskId: 'crit_a', currentTask: 'Check acceptance tests', startedAt: iso(T0 - 300000), lastActivityAt: iso(T0 - 1000), offline: false }],
    runningAgentCount: 1, verifiedPercent: 66.67,
    progress: { measuring: true, percent: 66.67, verifiedWeight: 2, totalWeight: 3, verifiedCriteria: 2, criteriaTotal: 3, inScopeCriteria: 3, excludedCriteria: 0, failedCriteria: 1, skippedCriteria: 0, scopeChanged: false },
    criteria: [], steps: [], currentTask: 'Check acceptance tests', currentTaskId: 'crit_a',
    lastActivityAt: iso(T0 - 1000), spend: usdSpend(1300, 2),
    blocker: 'Awaiting owner approval for production publish', blockerStepId: 'crit_a',
    nextAction: 'Approve the production publish step', nextActionStepId: 'crit_a',
    eta: null, etaReason: 'no_measurement', needsAction: true, needsActionReasons: ['state', 'owner_decision'],
    pendingDecisionCount: 1, offline: false, offlineSource: null, stale: false, staleReason: null, dataAgeMs: 1000,
    timeline: [], evidence: [], link: '#/mission-control/goals/goal-a',
  };
  const rowB = {
    id: 'goal-b', kind: 'goal', workspaceId: 'w1', workspaceName: 'Alpha', projectId: 'p1', projectName: 'Alpha One',
    goalId: 'goal-b', goalTitle: 'Archive nightly evidence',
    goal: { id: 'goal-b', title: 'Archive nightly evidence', state: 'completed', stateLabel: 'Completed', priority: 'normal', ownerId: 'owner-1' },
    state: 'completed', status: 'completed', stateLabel: 'Completed', priority: 'normal',
    runningAgents: [], runningAgentCount: 0, verifiedPercent: 100,
    progress: { measuring: true, percent: 100, verifiedWeight: 2, totalWeight: 2, verifiedCriteria: 2, criteriaTotal: 2, inScopeCriteria: 2, excludedCriteria: 0, failedCriteria: 0, skippedCriteria: 0, scopeChanged: false },
    criteria: [], steps: [], currentTask: null, currentTaskId: null,
    lastActivityAt: iso(T0 - 60000), spend: emptySpend(),
    blocker: null, blockerStepId: null, nextAction: null, nextActionStepId: null,
    eta: null, etaReason: 'goal_terminal', needsAction: false, needsActionReasons: [],
    pendingDecisionCount: 0, offline: false, offlineSource: null, stale: false, staleReason: null, dataAgeMs: 60000,
    timeline: [], evidence: [], link: '#/mission-control/goals/goal-b',
  };
  const rowC = {
    id: 'goal-c', kind: 'goal', workspaceId: 'w1', workspaceName: 'Alpha', projectId: 'p1', projectName: 'Alpha One',
    goalId: 'goal-c', goalTitle: 'Draft budget notes',
    goal: { id: 'goal-c', title: 'Draft budget notes', state: 'active', stateLabel: 'Active', priority: 'low', ownerId: 'owner-1' },
    state: 'active', status: 'active', stateLabel: 'Active', priority: 'low',
    runningAgents: [], runningAgentCount: 0, verifiedPercent: null,
    progress: { measuring: false, percent: null, verifiedWeight: 0, totalWeight: 0, verifiedCriteria: 0, criteriaTotal: 0, inScopeCriteria: 0, excludedCriteria: 0, failedCriteria: 0, skippedCriteria: 0, scopeChanged: false },
    criteria: [], steps: [], currentTask: null, currentTaskId: null,
    lastActivityAt: iso(T0 - 120000), spend: emptySpend(),
    blocker: null, blockerStepId: null, nextAction: 'Add acceptance criteria', nextActionStepId: null,
    eta: null, etaReason: 'no_measurement', needsAction: false, needsActionReasons: [],
    pendingDecisionCount: 0, offline: false, offlineSource: null, stale: false, staleReason: null, dataAgeMs: 120000,
    timeline: [], evidence: [], link: '#/mission-control/goals/goal-c',
  };
  return {
    schema: 'shall.missionControl.v1', id: 'mc-test', generatedAt: iso(T0), timezone: 'UTC', viewerId: 'owner-1',
    filters: {}, connectivity: { online: null },
    rows: [rowA, rowB, rowC],
    summary: {
      rowCount: 3,
      byState: { draft: 0, active: 1, pausing: 0, paused: 0, waiting: 0, blocked: 0, needs_action: 1, verifying: 0, completed: 1, cancelled: 0, archived: 0, failed: 0 },
      byPriority: { critical: 0, high: 1, normal: 1, low: 1 },
      runningAgentCount: 1, rowsNeedingAction: 1, pendingOwnerDecisions: 1, staleRows: 0, offlineRows: 0,
      measuringRows: 2, unmeasuredRows: 1, completedGoals: 1, fullyVerifiedGoals: 1,
      criteriaTotal: 5, criteriaVerified: 4, inScopeCriteria: 5, excludedCriteria: 0, failedCriteria: 1, skippedCriteria: 0,
      verifiedWeight: 4, totalWeight: 5, verifiedPercent: 80, spend: usdSpend(1300, 2), lastActivityAt: iso(T0 - 1000),
    },
    runtime: {
      schema: 'shall.v7Orchestration.runtime.v1', generatedAt: iso(T0), owner: { userId: 'owner-1', accountId: 'acct-1' },
      budget: { available: true, currency: 'USD', timezone: 'UTC', revision: 7, complete: true, totals: { measuredMinor: 1275, amountMinor: 1275, unknownCount: 0, complete: true }, outstanding: { count: 1, amountMinor: 500 }, limitCount: 1, scopeCount: 1 },
      watchdog: { available: true, runCount: 1, eventCount: 2, lastError: null },
      emergency: { available: true, activeCount: 0 },
      nightShift: { available: true, started: false, status: 'idle', at: iso(T0), pendingApprovals: 0, dispatchOpen: false },
      approvals: {
        pendingCount: 2, expiredCount: 0, linkedCount: 1, unlinkedCount: 1,
        items: [
          { id: 'appr-1', kind: 'production_publish', scope: 'step', scopeId: 'crit_a', status: 'pending', requestedBy: 'owner-1', expiresAt: iso(T0 + 3600000), expired: false, goalId: 'goal-a', stepId: 'crit_a', linked: true, operation: 'production_publish', payloadHash: 'a'.repeat(64) },
          { id: 'appr-2', kind: 'project_export', scope: 'project', scopeId: 'p1', status: 'pending', requestedBy: 'user-2', expiresAt: null, expired: false, goalId: null, stepId: null, linked: false, operation: 'project_export', payloadHash: 'b'.repeat(64) },
        ],
      },
      sources: { workspaceCount: 1, projectCount: 1, goalCount: 3, runningPromptRuns: 1, evidenceCount: 2, eventCount: 3, goalUsageCount: 2, budgetUsageEntries: 1, linkedBudgetUsageEntries: 1, approvalRows: 2 },
    },
  };
}

function reportFixture() {
  return {
    schema: 'shall.missionControl.morningReport.v1', id: 'mcr-test', generatedAt: iso(T0), timezone: 'UTC', viewerId: 'owner-1',
    window: { since: iso(T0 - 86400000), until: iso(T0) },
    counts: { finished: 2, evidence: 1, changed: 1, failed: 1, skipped: 1, costRecords: 2, inFlight: 1, ownerDecisions: 1 },
    finished: [
      { id: 'finished:criterion:crit_a', type: 'criterion', goalId: 'goal-a', stepId: 'crit_a', title: 'Automated tests pass', at: iso(T0 - 600000), status: 'verified', verified: true, evidenceIds: ['ev-1'], evidenceStatus: 'recorded', reason: null, link: '#/mission-control/goals/goal-a/steps/crit_a' },
      { id: 'finished:goal:goal-b', type: 'goal', goalId: 'goal-b', stepId: null, title: 'Archive nightly evidence', at: iso(T0 - 700000), status: 'completed', verified: true, evidenceIds: [], evidenceStatus: 'not_recorded', reason: 'delivered', link: '#/mission-control/goals/goal-b' },
    ],
    evidence: [{ id: 'ev-1', goalId: 'goal-a', stepId: null, criterionId: 'crit_a', kind: 'test', title: 'test-results.txt', href: '/tmp/evidence/test-results.txt', at: iso(T0 - 900000), verified: true }],
    changed: [{ id: 'ev-chg-1', at: iso(T0 - 1200000), kind: 'criterion_changed', goalId: 'goal-a', stepId: 'crit_a', title: 'Automated tests pass', summary: 'criterion weight changed', link: '#/mission-control/goals/goal-a/steps/crit_a' }],
    failed: [{ id: 'failed:criterion:crit_b', type: 'criterion', goalId: 'goal-a', stepId: 'crit_b', title: 'Documentation complete', at: iso(T0 - 500000), status: 'failed', reason: 'documentation missing', link: '#/mission-control/goals/goal-a/steps/crit_b' }],
    skipped: [{ id: 'skipped:step:s1', type: 'step', goalId: 'goal-b', stepId: 's1', title: 'Optional cleanup', at: iso(T0 - 400000), status: 'skipped', reason: 'dependency failed', link: '#/mission-control/goals/goal-b/steps/s1' }],
    cost: { complete: true, unknownCount: 0, recordCount: 2, currencies: [{ currency: 'USD', measuredMinor: 1275, estimatedMinor: 0, includedMinor: 0, unknownCount: 0, unknownAmountMinor: null, knownTotalMinor: 1275, recordCount: 2, complete: true }] },
    inFlight: [{ id: 'prompt-run:pr1', goalId: 'goal-a', stepId: 'crit_a', title: 'Nightly verification run', status: 'in_flight', operationId: 'pr1', submittedAt: iso(T0 - 300000), lastCheckedAt: iso(T0 - 2000), reconciliationRequired: false, link: '#/mission-control/goals/goal-a/steps/crit_a' }],
    ownerDecisions: {
      total: 1, expiredCount: 0, counts: { critical: 1, high: 0, normal: 0, low: 0 },
      byUrgency: {
        critical: [{
          id: 'appr-1', urgency: 'critical', urgencySource: 'explicit', title: 'Production publish', operation: 'production_publish',
          detail: 'Approval request (production_publish) for exact step crit_a; payload sha256 aaaaaaaaaaaaaaaa',
          requestedBy: 'owner-1', createdAt: iso(T0 - 3600000), expiresAt: iso(T0 + 3600000),
          goalId: 'goal-a', goalTitle: 'Ship Mission Control UI', stepId: 'crit_a', stepTitle: 'Automated tests pass',
          stepHref: '#/mission-control/goals/goal-a/steps/crit_a',
          links: { goal: '#/mission-control/goals/goal-a', step: '#/mission-control/goals/goal-a/steps/crit_a' },
          cost: null,
        }],
        high: [], normal: [], low: [],
      },
    },
    summary: { rowCount: 3, verifiedPercent: 80, verifiedWeight: 4, totalWeight: 5 },
  };
}

function idleNight() {
  return { started: false, at: iso(T0), status: 'idle', stateKey: 'v7.nightshift.state.v1', signals: [], auditTail: [] };
}
function taskBase(id, title, category, extra = {}) {
  return {
    id, title, projectId: 'p1', category, tools: ['read_file'], dependencies: [], writeScopes: [],
    estimatedMaxMinor: 50, requiresApproval: false, priority: 100, status: 'pending',
    blockedReasons: [], attempts: 0, digest: String(id).padEnd(64, '0'), approval: null,
    currentReservationMinor: null, dispatchedAt: null, completedAt: null, failedAt: null,
    checkpointRequestedAt: null, checkpointReason: null, skipReason: null, lastDispatchId: null, lastError: null,
    ...extra,
  };
}
function startedNight(extra = {}) {
  return {
    started: true, at: iso(T0), sessionId: 'ns-test-1', status: 'active', stateKey: 'v7.nightshift.state.v1',
    window: { timezone: 'UTC', startLocal: '11:00', endLocal: '13:00', startAt: iso(T0 - 3600000), endAt: iso(T0 + 3600000), expiryAt: iso(T0 + 3600000), expiryReason: 'window_end', phase: 'open' },
    dispatchOpen: false, dispatchBlockedReason: 'parallelism_limit',
    budget: { currency: 'USD', maxSpendMinor: 1000, spentMinor: 0, reservedMinor: 50, committedMinor: 50, remainingMinor: 950, overBudget: false, unknownCosts: [] },
    failureStats: { consecutiveFailures: 0, totalFailures: 0 },
    counts: { pending: 1, waitingApproval: 1, blocked: 1, inFlight: 1, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 },
    tasks: [
      taskBase('t1', 'Read-only review', 'read_only', { dependencies: [], digest: '1'.repeat(64) }),
      taskBase('t2', 'Documents patch', 'documentation', {
        tools: ['run_tests'], dependencies: ['t1'], estimatedMaxMinor: 100, requiresApproval: true,
        status: 'waiting_approval', digest: '2'.repeat(64),
        approval: { required: true, status: 'pending', digest: '2'.repeat(64), requestedAt: iso(T0 - 1000) },
      }),
      taskBase('t3', 'Production publication', 'publication', { status: 'blocked', blockedReasons: ['forbidden_category:publication'], digest: '3'.repeat(64) }),
      taskBase('t4', 'Nightly verification attempt', 'tests', { status: 'in_flight', digest: '4'.repeat(64), currentReservationMinor: 50, dispatchedAt: iso(T0 - 2000) }),
    ],
    pendingApprovals: [{ taskId: 't2', title: 'Documents patch', projectId: 'p1', category: 'documentation', tools: ['run_tests'], estimatedMaxMinor: 100, digest: '2'.repeat(64), requestedAt: iso(T0 - 1000), status: 'pending' }],
    stop: null, expiry: null, pendingReconciliation: null,
    notificationCounts: { delivered: 0, digestQueued: 0 }, revision: 3,
    signals: [], auditTail: [{ action: 'session_started', at: iso(T0 - 1000), actor: 'owner' }],
    ...extra,
  };
}
function stoppedNight(extra = {}) {
  return startedNight({
    status: 'stopped', dispatchBlockedReason: 'stopped',
    stop: { active: true, source: 'owner', rule: null, reason: 'owner_requested', actor: 'owner', at: iso(T0 - 500), epoch: 1, signaledAt: iso(T0 - 500) },
    ...extra,
  });
}
function reconcileNight(extra = {}) {
  return startedNight({
    pendingReconciliation: { reason: 'restart', taskIds: ['t4'], at: iso(T0 - 1000) },
    dispatchBlockedReason: 'reconciliation_required',
    ...extra,
  });
}
function previewFixture(ready = true) {
  return {
    schema: 'shall.nightShift.preview.v1', at: iso(T0), ready,
    blockers: ready ? [] : ['expiry_before_window_start'],
    warnings: ready ? ['approvals_required', 'tasks_blocked'] : [],
    previewDigest: DIGEST,
    window: { timezone: 'UTC', startLocal: '22:00', endLocal: '06:00', startAt: iso(T0 - 3600000), endAt: iso(T0 + 3600000), expiryAt: iso(T0 + 3600000), expiryReason: 'window_end', phase: 'open' },
    hostReadiness: {
      provided: true, ready: true, checkedAt: iso(T0), hostId: 'host-1',
      checks: [{ name: 'awake', ok: true, detail: 'ok' }, { name: 'power', ok: true, detail: 'ok' }], blockers: [],
    },
    plan: {
      counts: { selected: 3, pending: 1, waitingApproval: 1, blocked: 1, excluded: 0 },
      tasks: [
        { id: 't1', title: 'Read-only review', status: 'pending', category: 'read_only', estimatedMaxMinor: 50, requiresApproval: false, digest: '1'.repeat(64), blockedReasons: [] },
        { id: 't2', title: 'Documents patch', status: 'waiting_approval', category: 'documentation', estimatedMaxMinor: 100, requiresApproval: true, digest: '2'.repeat(64), blockedReasons: [] },
        { id: 't3', title: 'Production publication', status: 'blocked', category: 'publication', estimatedMaxMinor: 0, requiresApproval: false, digest: '3'.repeat(64), blockedReasons: ['forbidden_category:publication'] },
      ],
      maxSpendMinor: 1000, currency: 'USD', estimatedMaxSpendMinor: 150, withinBudget: true, excluded: [],
    },
    config: {},
  };
}

function makeMissionServer() {
  const server = {
    requests: [], posts: [], override: null,
    mission: missionFixture(), report: reportFixture(), night: idleNight(),
    preview: previewFixture(true), previewDigest: DIGEST,
    startBodies: [],
  };
  server.handle = ({ pathname, method, body: reqBody, jsonResponse }) => {
    server.requests.push(`${method} ${pathname}`);
    let parsed = null;
    if (reqBody != null) { try { parsed = JSON.parse(reqBody); } catch { parsed = reqBody; } }
    if (method === 'POST') server.posts.push({ pathname, body: parsed });
    if (typeof server.override === 'function') {
      const overridden = server.override({ pathname, method, body: parsed, jsonResponse });
      if (overridden !== undefined) return overridden;
    }
    if (method === 'GET') {
      if (pathname === '/api/v1/v7/mission-control') return jsonResponse(server.mission);
      if (pathname === '/api/v1/v7/morning-report') return jsonResponse(server.report);
      if (pathname === '/api/v1/v7/night-shift/status') return jsonResponse(server.night);
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/preview') {
      const out = clone(server.preview);
      out.previewDigest = server.previewDigest;
      return jsonResponse(out);
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/start') {
      const body = parsed || {};
      server.startBodies.push(body);
      if (typeof body.previewDigest !== 'string' || !body.previewDigest) return jsonResponse({ error: 'preview digest required', code: 'nightshift/preview-digest-required' }, 400);
      if (body.explicitStart !== true) return jsonResponse({ error: 'explicit start required', code: 'nightshift/explicit-start-required' }, 400);
      if (body.previewDigest !== server.previewDigest) return jsonResponse({ error: 'preview mismatch', code: 'nightshift/preview-mismatch' }, 409);
      if (server.night.started === true && !['expired', 'completed'].includes(server.night.status)) return jsonResponse({ error: 'already started', code: 'nightshift/already-started' }, 409);
      server.night = startedNight();
      return jsonResponse(server.night);
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/tick') {
      const ns = server.night;
      return jsonResponse({
        status: ns.status || 'idle', windowOpen: Boolean(ns.window && ns.window.phase === 'open'),
        expired: ns.status === 'expired', statusChangedToExpired: false, signals: [],
        counts: ns.counts || {}, budget: ns.budget || {}, revision: (ns.revision || 0) + 1,
      });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/stop') {
      const changed = server.night.status === 'active';
      if (changed) {
        server.night.status = 'stopped';
        server.night.dispatchOpen = false;
        server.night.dispatchBlockedReason = 'stopped';
        server.night.stop = { active: true, source: 'owner', rule: null, reason: 'owner_requested', actor: 'owner', at: iso(T0), epoch: 1, signaledAt: iso(T0) };
        server.night.revision = (server.night.revision || 0) + 1;
      }
      return jsonResponse({ changed, status: server.night.status, stop: server.night.stop, signals: [], at: iso(T0) });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/decide') {
      const body = parsed || {};
      const pending = Array.isArray(server.night.pendingApprovals) ? server.night.pendingApprovals.find((entry) => entry.taskId === body.taskId) : null;
      if (!pending) return jsonResponse({ error: 'approval not pending', code: 'nightshift/approval-not-pending' }, 409);
      if (body.digest !== pending.digest) return jsonResponse({ error: 'approval digest mismatch', code: 'nightshift/approval-digest-mismatch' }, 409);
      if (body.decision !== 'approved' && body.decision !== 'rejected') return jsonResponse({ error: 'invalid decision', code: 'nightshift/invalid-argument' }, 400);
      server.night.pendingApprovals = server.night.pendingApprovals.filter((entry) => entry.taskId !== body.taskId);
      const task = (server.night.tasks || []).find((entry) => entry.id === body.taskId);
      if (task) {
        task.approval = { ...(task.approval || {}), status: body.decision, decidedAt: iso(T0) };
        if (body.decision === 'approved') task.status = 'pending';
        else task.status = 'blocked';
      }
      return jsonResponse({ task, at: iso(T0) });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/reconcile') {
      if (!server.night.pendingReconciliation) return jsonResponse({ error: 'no reconciliation pending', code: 'nightshift/reconciliation-not-required' }, 409);
      const outcomes = parsed && parsed.outcomes;
      if (!Array.isArray(outcomes)) return jsonResponse({ error: 'outcomes required', code: 'nightshift/reconciliation-required' }, 400);
      for (const entry of outcomes) {
        const task = (server.night.tasks || []).find((item) => item.id === entry.taskId);
        if (!task) return jsonResponse({ error: 'unknown in-flight task', code: 'nightshift/invalid-reconciliation' }, 400);
        task.status = entry.outcome === 'succeeded' ? 'succeeded' : entry.outcome === 'failed' ? 'failed' : entry.outcome === 'requeue' ? 'pending' : 'cancelled';
      }
      server.night.pendingReconciliation = null;
      server.night.dispatchOpen = server.night.status === 'active';
      server.night.dispatchBlockedReason = server.night.status === 'active' ? 'parallelism_limit' : server.night.status;
      server.night.counts.inFlight = 0;
      server.night.revision = (server.night.revision || 0) + 1;
      return jsonResponse({ reconciled: true, at: iso(T0), count: outcomes.length, status: server.night.status, stopTriggered: false, stopRule: null, signals: [], budget: server.night.budget, counts: server.night.counts });
    }
    if (method === 'POST' && pathname === '/api/v1/v7/night-shift/resume') {
      if (server.night.status !== 'stopped') return jsonResponse({ error: 'not stopped', code: 'nightshift/not-stopped' }, 409);
      if (!parsed || parsed.explicitReauthorize !== true) return jsonResponse({ error: 'explicit reauthorize required', code: 'nightshift/reauthorization-required' }, 400);
      if (!Array.isArray(parsed.reconciliation)) return jsonResponse({ error: 'reconciliation required', code: 'nightshift/reconciliation-required' }, 400);
      for (const entry of parsed.reconciliation) {
        const task = (server.night.tasks || []).find((item) => item.id === entry.taskId);
        if (!task) return jsonResponse({ error: 'invalid reconciliation', code: 'nightshift/invalid-reconciliation' }, 400);
        task.status = entry.outcome === 'succeeded' ? 'succeeded' : entry.outcome === 'failed' ? 'failed' : entry.outcome === 'requeue' ? 'pending' : 'cancelled';
      }
      server.night.status = 'active';
      server.night.dispatchOpen = true;
      server.night.dispatchBlockedReason = 'parallelism_limit';
      server.night.stop = { ...(server.night.stop || {}), active: false, liftedAt: iso(T0), reauthorized: true };
      server.night.counts.inFlight = 0;
      return jsonResponse({ resumed: true, status: 'active', at: iso(T0), stop: server.night.stop, stopTriggered: false, stopRule: null, signals: [], budget: server.night.budget, counts: server.night.counts });
    }
    return jsonResponse({ error: `mission fixture route not found: ${method} ${pathname}`, code: 'test/not-found' }, 404);
  };
  return server;
}

function missionRequests(server) {
  return server.requests.filter((line) => /\/api\/v1\/v7\/(mission-control|morning-report|night-shift)/.test(line));
}
async function openMission(h, server) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7MissionUi.loaded && !h.api.settingsV7MissionUi.loading, 'V7 mission load');
  assert.equal(h.api.settingsV7MissionUi.blocked, false, 'owner fixture is not blocked');
  assert.ok(server.requests.includes('GET /api/v1/v7/mission-control'));
}
function missionBody(h) { return h.api.settingsV7MissionBodyHtml(); }
function missionCard(h) { return h.api.settingsV7MissionHtml(h.api.filterSettingsSections('')); }
function setField(h, field, value) {
  return h.api.handleSettingsV7MissionInput({ dataset: { v7mField: field }, value: String(value) });
}
function setFilter(h, field, value) {
  const target = field === 'needsAction'
    ? { dataset: { v7mFilter: field }, checked: Boolean(value) }
    : { dataset: { v7mFilter: field }, value: String(value) };
  return h.api.handleSettingsV7MissionInput(target);
}
function setRec(h, taskId, field, value) {
  return h.api.handleSettingsV7MissionInput({ dataset: { v7mRecTask: taskId, v7mRecField: field }, value: String(value) });
}
function startConfirmBox(h, checked = true) {
  let el = h.document.getElementById('v3-v7m-start-explicit');
  if (!el) { el = h.document.createElement('input'); el.id = 'v3-v7m-start-explicit'; }
  el.checked = checked;
  return el;
}
function tasksJson() {
  return JSON.stringify([
    { id: 't1', projectId: 'p1', title: 'Read-only review', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
    { id: 't2', projectId: 'p1', title: 'Documents patch', category: 'documentation', tools: ['run_tests'], estimatedMaxMinor: 100, requiresApproval: true, dependencies: ['t1'] },
  ]);
}


// ---------------------------------------------------------------------------
// W228 UI tests — owner-confirmed pending-approval decisions
// ---------------------------------------------------------------------------
function decorateApprovalUiFixture(server) {
  const item = server.mission.runtime.approvals.items.find((entry) => entry.id === 'appr-1');
  assert.ok(item, 'fixture has the linked step approval');
  Object.assign(item, {
    impact: 'Publishes build 42 to production hosting; reversible by unpublishing',
    cost: 'USD 1250 minor units (estimated)',
    alternatives: 'stage only • request changes',
    rollback: 'Restore the previous build from the artifact store',
    environment: 'production',
    operationDetail: 'Publish build 42',
    revision: 2,
    criterionHash: 'c'.repeat(64),
    highImpact: true,
    canDecide: true,
    decisionBlockedReason: null,
    contextRecorded: true,
  });
  const decision = server.report.ownerDecisions.byUrgency.critical.find((entry) => entry.id === 'appr-1');
  assert.ok(decision, 'fixture has the morning-report owner decision');
  Object.assign(decision, {
    impact: item.impact, costDetail: item.cost, alternatives: item.alternatives, rollback: item.rollback,
    highImpact: true, revision: 2, criterionHash: item.criterionHash,
    payloadHash: item.payloadHash, scope: 'step', scopeId: 'crit_a', canDecide: true,
  });
  return server;
}


function runtimeApprovalHtmlSlice(html, id) {
  const marker = `data-v7m-runtime-approval="${id}"`;
  const start = html.indexOf(marker);
  if (start < 0) return '';
  const end = html.indexOf('</article>', start);
  return html.slice(start, end < 0 ? html.length : end);
}

function removeApprovalFixture(server, id) {
  server.mission.runtime.approvals.items = server.mission.runtime.approvals.items.filter((item) => item.id !== id);
  server.mission.runtime.approvals.pendingCount = server.mission.runtime.approvals.items.length;
  server.mission.runtime.approvals.linkedCount = server.mission.runtime.approvals.items.filter((item) => item.linked === true).length;
  server.mission.runtime.approvals.unlinkedCount = server.mission.runtime.approvals.items.filter((item) => item.linked !== true).length;
  const byUrgency = server.report.ownerDecisions.byUrgency;
  for (const key of Object.keys(byUrgency)) {
    if (Array.isArray(byUrgency[key])) byUrgency[key] = byUrgency[key].filter((item) => item.id !== id);
  }
  server.report.ownerDecisions.total = Object.values(byUrgency).reduce((sum, bucket) => sum + (Array.isArray(bucket) ? bucket.length : 0), 0);
}

test('V7 approvals UI: exact operation/impact/cost/expiry/alternatives + actions only when runtime says decidable; confirm names HIGH IMPACT/digest/revision; approve sends exact digest+revision then refreshes real state', async () => {
  const server = decorateApprovalUiFixture(makeMissionServer());
  const approvalCalls = [];
  const h = createHarness({
    url: CODE_BOOT, onV7: server.handle,
    onApprovalRoute: (req) => {
      const parsed = JSON.parse(req.body);
      approvalCalls.push({ pathname: req.pathname, method: req.method, body: parsed });
      removeApprovalFixture(server, 'appr-1');
      return req.jsonResponse({ id: 'appr-1', status: 'approved', decision: 'approved' });
    },
  });
  await boot(h);
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7MissionUi.loaded && !h.api.settingsV7MissionUi.loading, 'V7 mission load');
  const html = missionBody(h);
  assert.ok(html.includes('data-v7m-approval-operation-detail="1">Publish build 42<'), 'operation detail shown');
  assert.ok(html.includes('data-v7m-approval-cost="1">USD 1250 minor units (estimated)<'), 'estimated cost shown');
  assert.ok(html.includes('data-v7m-approval-alternatives="1">stage only • request changes<'), 'alternatives shown');
  assert.ok(html.includes('data-v7m-approval-rollback="1">Restore the previous build from the artifact store<'), 'rollback shown');
  assert.ok(html.includes('data-v7m-approval-environment="1">production<'), 'environment shown');
  assert.ok(html.includes('data-v7m-approval-high-impact="1">high impact<'), 'high-impact badge shown');
  assert.ok(html.includes('data-v7m-approval-revision="1">2 · criterion hash'), 'bound revision shown');
  assert.ok(/data-v7m-approval-impact="1">scope step:crit_a · linked to goal goal-a · step crit_a · impact Publishes build 42/.test(html), 'impact text carries recorded context');
  for (const decision of ['approved', 'request_changes', 'rejected']) {
    assert.ok(html.includes(`data-v7m-approval-decide="appr-1" data-v7m-approval-decision="${decision}"`), `row offers the ${decision} action`);
  }
  assert.equal(html.includes('data-v7m-approval-decide="appr-2"'), false, 'unlinked fixture row without canDecide gets no decision button');
  assert.ok(html.includes('data-v7m-approval-nondecidable="1"'), 'non-decidable row explains no action is offered');
  assert.ok(html.includes('data-v7m-report-decision="appr-1"'));
  assert.ok(html.includes('data-v7m-decision-high-impact="1">high impact<'));
  assert.ok(html.includes('data-v7m-approval-binding="1">'), 'digest binding text shown');

  const confirms = [];
  h.context.confirm = (message) => { confirms.push(String(message)); return true; };
  const readsBefore = missionRequests(server).length;
  const ok = await h.api.decideV7MissionPendingApproval('appr-1', 'approved');
  assert.equal(ok, true, 'decision recorded');
  assert.equal(approvalCalls.length, 1);
  assert.equal(approvalCalls[0].pathname, '/api/v1/approvals/appr-1/decide');
  assert.equal(approvalCalls[0].method, 'POST');
  assert.deepEqual(approvalCalls[0].body, { decision: 'approved', digest: 'a'.repeat(64), revision: 2 },
    'decision body is exactly decision + digest + bound revision (no actor/approver from the browser)');
  assert.equal(confirms.length, 1, 'a confirm was required');
  const message = confirms[0];
  for (const needle of [
    'Approve once', 'production_publish', 'HIGH IMPACT',
    'Publishes build 42 to production hosting; reversible by unpublishing',
    'USD 1250 minor units (estimated)', 'stage only • request changes',
    `Bound payload sha256: ${'a'.repeat(64)}`, 'goal revision 2', 'single-use',
  ]) assert.ok(message.includes(needle), `confirm names ${needle}`);
  assert.equal(missionRequests(server).length, readsBefore + 3, 'after approving the card re-reads the three real GET routes');
  const after = missionBody(h);
  assert.equal(after.includes('data-v7m-runtime-approval="appr-1"'), false, 'decided row is gone after the real refresh');
  assert.equal(after.includes('data-v7m-report-decision="appr-1"'), false, 'morning-report owner decision refreshes too');
  assert.ok(after.includes('Approval appr-1 decision recorded (approved → approved)'), 'honest success notice');
});

test('V7 approvals UI: missing canDecide / digest / expired rows, cancelled confirm and empty request_changes reason send nothing; backend refusal is honest and re-read state (no fake approval)', async () => {
  const server = decorateApprovalUiFixture(makeMissionServer());
  const approvalCalls = [];
  let mode = 'success';
  const h = createHarness({
    url: CODE_BOOT, onV7: server.handle,
    onApprovalRoute: (req) => {
      const parsed = JSON.parse(req.body);
      approvalCalls.push({ pathname: req.pathname, method: req.method, body: parsed });
      if (mode === 'conflict') {
        return req.jsonResponse({ error: 'the goal revision changed since the request', code: 'approval/target-changed' }, 409);
      }
      removeApprovalFixture(server, 'appr-1');
      return req.jsonResponse({
        id: 'appr-1', status: parsed.decision === 'request_changes' ? 'rejected' : 'approved', decision: parsed.decision,
      });
    },
  });
  await boot(h);
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7MissionUi.loaded && !h.api.settingsV7MissionUi.loading, 'V7 mission load');
  const item = server.mission.runtime.approvals.items.find((entry) => entry.id === 'appr-1');
  const savedItem = JSON.parse(JSON.stringify(item));
  h.context.confirm = () => true;
  h.context.prompt = () => '';

  // canDecide false → no buttons, no request.
  item.canDecide = false;
  await h.api.refreshSettingsV7Mission();
  assert.equal(runtimeApprovalHtmlSlice(missionBody(h), 'appr-1').includes('data-v7m-approval-decide="appr-1"'), false, 'canDecide=false renders no button');
  assert.ok(missionBody(h).includes('did not report this row as decidable'));
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-1', 'approved'), false);
  assert.equal(approvalCalls.length, 0, 'canDecide=false sends nothing');

  // missing digest → no button, no request.
  item.canDecide = true; item.payloadHash = '';
  await h.api.refreshSettingsV7Mission();
  assert.equal(runtimeApprovalHtmlSlice(missionBody(h), 'appr-1').includes('data-v7m-approval-decide="appr-1"'), false, 'missing digest renders no button');
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-1', 'approved'), false);
  assert.equal(approvalCalls.length, 0, 'missing digest sends nothing');
  item.payloadHash = savedItem.payloadHash;

  // expired → no button, no request.
  item.expired = true;
  await h.api.refreshSettingsV7Mission();
  assert.equal(runtimeApprovalHtmlSlice(missionBody(h), 'appr-1').includes('data-v7m-approval-decide="appr-1"'), false, 'expired renders no button');
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-1', 'approved'), false);
  assert.equal(approvalCalls.length, 0, 'expired sends nothing');
  item.expired = false;
  await h.api.refreshSettingsV7Mission();

  // an unknown / no-longer-loaded id sends nothing.
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-not-loaded', 'approved'), false);
  assert.equal(approvalCalls.length, 0);

  // confirm cancelled → nothing sent, row stays pending.
  h.context.confirm = () => false;
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-1', 'approved'), false);
  assert.equal(approvalCalls.length, 0, 'cancelled confirm sends nothing');
  assert.ok(missionBody(h).includes('data-v7m-runtime-approval="appr-1"'), 'cancelled confirm keeps the row');

  // request_changes prompt cancelled/blank → nothing sent, honest error.
  h.context.confirm = () => true;
  h.context.prompt = () => '   ';
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-1', 'request_changes'), false);
  assert.equal(approvalCalls.length, 0, 'blank request_changes reason sends nothing');
  assert.ok(missionBody(h).includes('Request changes needs a non-empty reason. Nothing was sent.'));

  // valid request_changes: trimmed reason + digest + revision; real refresh removes the row.
  h.context.prompt = () => '  Attach the rollback rehearsal log  ';
  assert.equal(await h.api.decideV7MissionPendingApproval('appr-1', 'request_changes'), true);
  assert.equal(approvalCalls.length, 1);
  assert.deepEqual(approvalCalls[0].body, {
    decision: 'request_changes', digest: 'a'.repeat(64), revision: 2, reason: 'Attach the rollback rehearsal log',
  });
  const afterChanges = missionBody(h);
  assert.equal(afterChanges.includes('data-v7m-runtime-approval="appr-1"'), false, 'row removed after the refreshed read');
  assert.ok(afterChanges.includes('request_changes → rejected'), 'notice reports the runtime status honestly');

  // backend conflict: honest error, no optimistic state change; re-read keeps the pending row.
  server.mission.runtime.approvals.items.unshift(savedItem);
  server.mission.runtime.approvals.pendingCount = server.mission.runtime.approvals.items.length;
  server.report.ownerDecisions.byUrgency.critical.unshift({
    id: 'appr-1', urgency: 'critical', urgencySource: 'explicit', title: 'Production publish',
    operation: 'production_publish', detail: 'Approval request (production_publish) for exact step crit_a',
    requestedBy: 'owner-1', createdAt: iso(T0 - 3600000), expiresAt: iso(T0 + 3600000),
    goalId: 'goal-a', goalTitle: 'Ship Mission Control UI', stepId: 'crit_a', stepTitle: 'Automated tests pass',
    stepHref: '#/mission-control/goals/goal-a/steps/crit_a',
    links: { goal: '#/mission-control/goals/goal-a', step: '#/mission-control/goals/goal-a/steps/crit_a' },
    cost: null, impact: savedItem.impact, costDetail: savedItem.cost, alternatives: savedItem.alternatives,
    rollback: savedItem.rollback, highImpact: true, revision: 2, criterionHash: savedItem.criterionHash,
    payloadHash: savedItem.payloadHash, scope: 'step', scopeId: 'crit_a', canDecide: true,
  });
  server.report.ownerDecisions.total = 1;
  await h.api.refreshSettingsV7Mission();
  assert.ok(missionBody(h).includes('data-v7m-runtime-approval="appr-1"'));
  mode = 'conflict';
  const callsBeforeConflict = approvalCalls.length;
  h.context.confirm = () => true;
  const conflict = await h.api.decideV7MissionPendingApproval('appr-1', 'approved');
  assert.equal(conflict, false, '409 is reported as a failed decision');
  assert.equal(approvalCalls.length, callsBeforeConflict + 1);
  const conflictHtml = missionBody(h);
  assert.ok(conflictHtml.includes('data-v7m-action-error="1"'));
  assert.ok(conflictHtml.includes('409 · approval/target-changed'));
  assert.ok(conflictHtml.includes('data-v7m-runtime-approval="appr-1"'), 'no fake approval is painted: the row is re-read still pending');
  assert.equal(conflictHtml.includes('data-v7m-action-notice="1"'), false, 'no success notice on a failed decision');

  // Static contracts: the new action attributes exist and the new CSS stays token-only.
  for (const needle of [
    'data-v7m-approval-decide="${esc(item.id || \'\')}"',
    'data-v7m-approval-decision="request_changes"',
    'data-v7m-approval-nondecidable="1"',
    'decideV7MissionPendingApproval',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);
  assert.ok(CSS.includes('.v7m-approval-actions'), 'approval action CSS exists');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(CSS.slice(CSS.indexOf('V7 C1 follow-up'))), false, 'new CSS uses theme tokens only');
  assert.equal(CSS.includes('url(') || CSS.includes('@import'), false, 'no external assets added to CSS');
});
