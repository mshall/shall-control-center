// V7 Mission Control UI (D1 Mission Control rows + morning report, C1 Night Shift)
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
// 1. Static contracts + additive w202 / w220 / w224 compatibility
// ---------------------------------------------------------------------------
test('V7 mission static: real w223 routes, additive Settings card/nav, pinned 15/20/3 counts and token-only responsive CSS', () => {
  const h = createHarness({});
  const api = h.api;
  for (const needle of [
    'data-settings-card="v7-mission"', 'data-v7-mission-nav="v7-mission"', 'data-v7-mission-nav-group="v7-mission"',
    'id="v3-settings-v7-mission"', 'id="v3-settings-v7-mission-body"', 'data-v7m-owner-note="1"',
    'data-v7m-row="${esc(row.id)}"', 'data-v7m-filter="query"', 'data-v7m-filter="state"', 'data-v7m-filter="needsAction"',
    'data-v7m-night-start="1"', 'data-v7m-night-stop="1"', 'data-v7m-night-tick="1"',
    'data-v7m-night-reconcile="1"', 'data-v7m-night-resume="1"', 'data-v7m-night-decide="${esc(approval.taskId || \'\')}"',
    'data-v7m-runtime-approval="${esc(item.id || \'\')}"', 'data-v7m-approval-account="1"', 'data-v7m-approval-operation="1"', 'data-v7m-approval-impact="1"',
    'data-v7m-decision-account="1"', 'data-v7m-decision-operation="1"', 'data-v7m-decision-impact="1"',
  ]) assert.ok(SOURCE.includes(needle), `source ships ${needle}`);
  assert.ok(SOURCE.includes("V7_MISSION_START_CONFIRM_ID = 'v3-v7m-start-explicit'"), 'explicit start checkbox id constant exists');
  for (const route of [
    '/api/v1/v7/mission-control', '/api/v1/v7/morning-report', '/api/v1/v7/night-shift/status',
    '/api/v1/v7/night-shift/preview', '/api/v1/v7/night-shift/start', '/api/v1/v7/night-shift/tick',
    '/api/v1/v7/night-shift/stop', '/api/v1/v7/night-shift/resume', '/api/v1/v7/night-shift/reconcile', '/api/v1/v7/night-shift/decide',
  ]) assert.ok(SOURCE.includes(route), `source calls the real route ${route}`);
  const block = sliceBetween('// V7 Mission Control (D1 rows/morning report', '// V6.5 — Settings → Models');
  assert.equal(block.includes('setTimeout'), false, 'mission card adds no timer');
  assert.equal(block.includes('setInterval'), false, 'mission card adds no interval');
  assert.equal(block.includes('/api/v1/approvals'), false, 'mission card does not call a legacy approval mutation route');
  assert.equal(block.includes('fetch(\'https://'), false, 'no external API host');
  assert.equal(SOURCE.includes('data-settings-section="v7-mission"'), false, 'v7 mission card stays outside the canonical 15-section namespace');

  assert.equal(api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical 15-section index untouched');
  assert.equal(api.SETTINGS_NAV_IDS.length, 20, 'w202 20-entry sidebar contract untouched');
  assert.equal(api.SETTINGS_PANEL_IDS.length, 3, 'w202 supplemental panel list untouched');
  assert.ok(!api.SETTINGS_NAV_IDS.includes('v7-mission'), 'V7 Mission is additive, not injected into the pinned w202 array');
  assert.equal(api.SETTINGS_V7_MISSION_SEARCH.id, 'v7-mission');
  assert.ok(api.SETTINGS_V7_MISSION_SEARCH.titleEn.includes('V7 Mission Control'));
  assert.ok(api.SETTINGS_V7_MISSION_SEARCH.titleAr.includes('V7'));
  assert.equal(api.V7_MISSION.missionControl, '/api/v1/v7/mission-control');
  assert.equal(api.V7_MISSION.nightShiftDecide, '/api/v1/v7/night-shift/decide');
  assert.equal(api.V7_MISSION_LOAD_REQUESTS.length, 3, 'three read routes per load');

  assert.ok(CSS.includes('.v7m-night-form'), 'mission CSS exists');
  assert.ok(CSS.includes('.v7m-check'), 'mission checkbox CSS exists');
  assert.ok(CSS.includes('@media (max-width: 620px)'), 'mission mobile breakpoint exists');
  const tail = CSS.slice(CSS.indexOf('V6.4 U06 / V6.2 — canonical settingsRegistry'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false, 'all Settings CSS stays free of fixed hex colours');
  assert.equal(tail.includes('url(') || tail.includes('@import'), false, 'no external assets in Settings CSS');
});

// ---------------------------------------------------------------------------
// 2. Search + grouped sidebar nav without touching pinned counts/texts
// ---------------------------------------------------------------------------
test('V7 mission nav/search: visible grouped entry, own search flag, legacy pinned search text and counts preserved', async () => {
  const server = makeMissionServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openMission(h, server);
  h.api.renderSettings();
  let html = h.getElement('#v3-view').innerHTML;
  assert.equal(countOf(html, 'data-settings-nav="'), 20, 'legacy 20 nav entries still exactly 20');
  assert.equal(countOf(html, 'data-v7-settings-nav="'), 1, 'w220 V7 Controls entry preserved');
  assert.equal(countOf(html, 'data-v7-data-nav="'), 1, 'w224 V7 Data entry preserved');
  assert.equal(countOf(html, 'data-v7-mission-nav="'), 1, 'one additive V7 Mission entry');
  assert.ok(html.includes('data-v7-mission-nav-group="v7-mission"'), 'mission entry is in its own labelled group');
  assert.ok(html.includes('data-settings-card="v7-mission"'), 'mission card exists');
  assert.ok(html.includes('id="v3-settings-v7-mission-body"'), 'mission live body exists');
  assert.ok(/data-settings-nav="account"[^>]*aria-current="true"/.test(html), 'default Account current entry preserved');
  assert.ok(!/data-v7-mission-nav="v7-mission"[^>]*aria-current="true"/.test(html), 'mission is not current by default');
  assert.equal(countOf(html, 'data-settings-section='), 15, 'canonical 15 cards still rendered once');

  for (const query of ['v7 mission', 'morning report', 'night shift', 'mission control']) {
    const f = h.api.filterSettingsSections(query);
    assert.equal(f.v7MissionMatch, true, `${query} matches the mission descriptor`);
    assert.equal(f.panelMatches.length, 0, 'mission does not leak into the pinned three-panel list');
  }
  const f = h.api.filterSettingsSections('v7 mission');
  assert.equal(f.v7ControlsMatch, false);
  assert.equal(f.v7DataMatch, false);
  h.api.setSettingsSearchQuery('v7 mission');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-settings-card="v7-mission"(?![^>]*\bhidden\b)/.test(html), 'mission card visible for its query');
  assert.ok(/data-v7-mission-nav="v7-mission"(?![^>]*\bhidden\b)/.test(html), 'mission nav visible for its query');
  assert.ok(/data-v7-mission-nav="v7-mission"[^>]*aria-current="true"/.test(html), 'visible mission match becomes current');
  assert.ok(/data-settings-card="v7-controls"[^>]* hidden/.test(html), 'V7 Controls hidden for a mission query');
  assert.ok(/data-settings-card="v7-data"[^>]* hidden/.test(html), 'V7 Data hidden for a mission query');
  assert.ok(h.api.settingsSearchStatusText(f).includes('matching settings panel'), 'mission-only query status is truthful');
  assert.ok(html.includes('1 of 21 matching'), 'nav count includes the one matching additive entry');
  assert.ok(!html.includes('data-settings-nav-empty="1"'), 'mission-only match does not show a false empty state');

  // Existing pinned query strings and totals are unchanged.
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 controls')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('v7 data')), '1 matching settings panel');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('sharing')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('capture')), '1 of 16 sections');
  assert.equal(h.api.filterSettingsSections('v7 data').v7MissionMatch, false, 'v7 data query does not match mission');
  assert.equal(h.api.filterSettingsSections('v7 controls').v7MissionMatch, false, 'v7 controls query does not match mission');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”');
  h.api.setSettingsSearchQuery('v7 data');
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('1 of 21 matching'), 'v7 data query keeps its pinned 1 of 21 nav count');
  h.api.clearSettingsSearch({ focus: false });

  // Selecting the additive nav entry scrolls/focuses the card and survives a re-render.
  h.api.handleViewClick({ target: control({ v7MissionNav: 'v7-mission' }), preventDefault() {} });
  assert.equal(h.api.getSettingsActiveSectionId(), 'v7-mission', 'mission is a selectable nav destination');
  h.api.renderSettings();
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(/data-v7-mission-nav="v7-mission"[^>]*aria-current="true"/.test(html), 'mission active state survives re-render');
  assert.ok(!/data-settings-nav="account"[^>]*aria-current/.test(html), 'legacy Account is no longer current when mission is selected');
  assert.ok(!/data-v7-data-nav="v7-data"[^>]*aria-current/.test(html), 'V7 Data is not current while mission is selected');
});

// ---------------------------------------------------------------------------
// 3. Load/render: three real GETs, rows with verified %, blockers, spend,
//    next action/needs action, runtime + morning report fields, client filters
// ---------------------------------------------------------------------------
test('V7 mission render: loading placeholders then real rows, verified %, blockers, spend, runtime approvals and morning report', async () => {
  const server = makeMissionServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await boot(h);
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  assert.equal(h.api.settingsV7MissionUi.loaded, false, 'fresh settings state starts unloaded');
  assert.equal(h.api.settingsV7MissionUi.loading, true, 'loading flag set synchronously');
  const loadingBody = missionBody(h);
  for (const key of ['mission', 'report', 'nightShift']) assert.ok(loadingBody.includes(`data-v7m-loading="${key}"`), `honest ${key} loading placeholder`);
  assert.ok(!loadingBody.includes('data-v7m-row="'), 'no rows before the real GET succeeds');
  assert.ok(!loadingBody.includes('data-v7m-night-form="1"'), 'no Night Shift form while status is not loaded');
  await waitFor(() => h.api.settingsV7MissionUi.loaded && !h.api.settingsV7MissionUi.loading, 'initial V7 mission load completes');
  assert.equal(h.api.settingsV7MissionUi.blocked, false);
  assert.equal(Object.keys(h.api.settingsV7MissionUi.sectionErrors).length, 0, 'all three real GETs loaded without section errors');
  assert.ok(h.api.settingsV7MissionUi.loadedAt > 0);
  assert.deepEqual(missionRequests(server).slice().sort(), [
    'GET /api/v1/v7/mission-control', 'GET /api/v1/v7/morning-report', 'GET /api/v1/v7/night-shift/status',
  ], 'initial load reads exactly the three real GET routes');

  const card = missionCard(h);
  assert.ok(card.includes('data-v7m-owner-note="1"'), 'owner-only note always rendered');
  assert.ok(card.includes('Only the instance owner can read or change these controls'));
  assert.ok(card.includes('id="v3-settings-v7-mission-body"'));
  const html = missionBody(h);
  assert.equal(html.includes('function v7Mission'), false, 'no function source leaks into the rendered body');
  assert.equal(html.includes('${'), false, 'no unexpanded template placeholders leak into the rendered body');

  // Mission Control rows and summary
  assert.ok(html.includes('data-v7m-row="goal-a"'), 'goal-a row rendered');
  assert.ok(html.includes('Ship Mission Control UI'));
  assert.ok(html.includes('66.67%'), 'row weighted verified percent rendered from the runtime value');
  assert.ok(html.includes('weighted 2 / 3'));
  assert.ok(html.includes('criteria: 2 verified of 3 in scope'));
  assert.ok(html.includes('Awaiting owner approval for production publish'), 'blocker rendered');
  assert.ok(html.includes('Approve the production publish step'), 'next action rendered');
  assert.ok(html.includes('data-v7m-needs-action="1"'), 'needs action badge rendered');
  assert.ok(html.includes('state, owner_decision'), 'needs-action reasons rendered');
  assert.ok(html.includes('USD 1,300 minor units (measured 1,300'), 'row spend rendered from the real ledger currency bucket');
  assert.ok(html.includes('Verifier') && html.includes('Check acceptance tests'), 'running agent + current task rendered');
  assert.ok(html.includes('priority high'));
  assert.ok(/data-v7m-row="goal-c"[^>]*data-v7m-row-percent=""/.test(html), 'unmeasured row carries no invented percent');
  assert.ok(/data-v7m-row="goal-c"[\s\S]*?not measured/.test(html), 'unmeasured row says not measured');
  assert.ok(html.includes('<strong data-v7m-kpi="rows">3</strong>'));
  assert.ok(html.includes('<strong data-v7m-kpi="needs-action">1</strong>'));
  assert.ok(html.includes('<strong data-v7m-kpi="decisions">1</strong>'));
  assert.ok(/data-v7m-summary-verified="1"><span class="muted small">Verified \(weighted\)<\/span><strong>80%<\/strong>/, 'summary weighted percent rendered');
  assert.ok(html.includes('data-v7m-summary-state="completed"'));
  assert.ok(html.includes('#/mission-control/goals/goal-a'), 'runtime deep link value shown as text (not a fake route)');

  // Runtime approvals: account/operation/impact fields present, unlinked never widened.
  assert.ok(html.includes('data-v7m-runtime-approval="appr-1"'));
  assert.ok(html.includes('data-v7m-runtime-approval="appr-2"'));
  assert.ok(html.includes('data-v7m-approval-account="1">owner-1<'), 'approval account field present');
  assert.ok(html.includes('data-v7m-approval-account="1">user-2<'));
  assert.ok(html.includes('data-v7m-approval-operation="1">production_publish<'), 'approval operation field present');
  assert.ok(/data-v7m-approval-impact="1">scope step:crit_a · linked to goal goal-a · step crit_a/.test(html), 'linked approval impact field present');
  assert.ok(/data-v7m-approval-impact="1">scope project:p1 · not linked to a goal step — never widened/.test(html), 'unlinked approval is never widened');
  assert.ok(html.includes('impact detail/cost: not recorded'));
  assert.ok(html.includes('data-v7m-approvals-pending="1">2<'));

  // Morning report sections
  assert.ok(html.includes('data-v7m-report-window="1"'));
  assert.ok(html.includes('Window ') && html.includes('until '));
  assert.ok(html.includes('data-v7m-report-counts="1"'));
  assert.ok(html.includes('data-v7m-finished-item="finished:criterion:crit_a"'));
  assert.ok(html.includes('Automated tests pass'));
  assert.ok(html.includes('data-v7m-evidence-item="ev-1"'));
  assert.ok(html.includes('test-results.txt'));
  assert.ok(html.includes('data-v7m-failed-item="failed:criterion:crit_b"'));
  assert.ok(html.includes('documentation missing'));
  assert.ok(html.includes('data-v7m-skipped-item="skipped:step:s1"'));
  assert.ok(html.includes('data-v7m-changed-item="ev-chg-1"'));
  assert.ok(html.includes('data-v7m-inflight-item="prompt-run:pr1"'));
  assert.ok(html.includes('1275') || html.includes('1,275'), 'report cost from the real spend bucket');
  assert.ok(html.includes('data-v7m-report-decision="appr-1"'), 'pending owner decision rendered');
  assert.ok(html.includes('data-v7m-decision-account="1">owner-1<'));
  assert.ok(html.includes('data-v7m-decision-operation="1">production_publish<'));
  assert.ok(/data-v7m-decision-impact="1">Approval request \(production_publish\) for exact step crit_a; payload sha256 aaaaaaaaaaaaaaaa · cost not recorded/.test(html), 'owner decision impact text present and cost stays honest');
  assert.ok(html.includes('data-v7m-decision-link="1">#/mission-control/goals/goal-a/steps/crit_a<'), 'exact step link rendered');
  assert.ok(html.includes('data-v7m-decision-group="critical"'));

  // Night Shift idle + preview form + preview placeholder.
  assert.ok(html.includes('data-v7m-night-status="idle"'), 'idle Night Shift status rendered');
  assert.ok(html.includes('data-v7m-night-form="1"'), 'Night Shift preview form rendered once status is loaded');
  assert.ok(html.includes('id="v3-v7m-workspace"'));
  assert.ok(html.includes('id="v3-v7m-tasks-json"'));
  assert.ok(!html.includes('data-v7m-preview="1"'), 'no preview before the read-only preview POST');
  assert.equal(h.api.settingsV7MissionUi.nightForm.workspaceId, 'w1', 'workspace id prefilled from the booted route');
  assert.equal(h.api.settingsV7MissionUi.nightForm.selectedProjects, 'p1', 'project id prefilled from the current project');

  // Client-side filters over the loaded authorized rows (no extra requests).
  const requestsBefore = missionRequests(server).length;
  assert.ok(html.includes('Showing 3 of 3 authorized rows'));
  assert.equal(setFilter(h, 'query', 'owner approval'), true);
  assert.ok(missionBody(h).includes('Showing 1 of 3 authorized rows'));
  assert.ok(missionBody(h).includes('data-v7m-row="goal-a"'));
  assert.equal(missionBody(h).includes('data-v7m-row="goal-b"'), false, 'non-matching row hidden by query filter');
  setFilter(h, 'query', '');
  setFilter(h, 'state', 'completed');
  assert.ok(missionBody(h).includes('data-v7m-row="goal-b"'));
  assert.equal(missionBody(h).includes('data-v7m-row="goal-a"'), false);
  setFilter(h, 'state', 'all');
  setFilter(h, 'needsAction', true);
  assert.ok(missionBody(h).includes('data-v7m-row="goal-a"'));
  assert.equal(missionBody(h).includes('data-v7m-row="goal-c"'), false);
  setFilter(h, 'state', 'active');
  assert.ok(missionBody(h).includes('data-v7m-rows-empty="1"'), 'empty filter result is honest');
  assert.equal(h.api.settingsV7MissionUi.filters.state, 'active');
  h.api.handleViewClick({ target: control({ v7mFilterClear: '1' }), preventDefault() {} });
  assert.ok(missionBody(h).includes('Showing 3 of 3 authorized rows'), 'clear filters restores all rows');
  assert.equal(missionRequests(server).length, requestsBefore, 'client-side filters send no extra requests');
});

// ---------------------------------------------------------------------------
// 4. Fail-closed: 401/403 owner-only, non-owner zero requests, 404/503/invalid
// ---------------------------------------------------------------------------
test('V7 mission fail closed: 401/403 owner-only, non-owner sends zero requests, 404/503/invalid clear only their section', async () => {
  const server = makeMissionServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openMission(h, server);
  assert.ok(missionBody(h).includes('data-v7m-row="goal-a"'));

  // (a) 403 blocks the whole card, clears every section, no forms.
  server.override = ({ jsonResponse }) => jsonResponse({ error: 'not owner', code: 'authz/route-not-wired' }, 403);
  assert.equal(await h.api.refreshSettingsV7Mission(), false);
  assert.equal(h.api.settingsV7MissionUi.blocked, true);
  assert.equal(h.api.settingsV7MissionUi.mission, null);
  assert.equal(h.api.settingsV7MissionUi.report, null);
  assert.equal(h.api.settingsV7MissionUi.nightShift, null);
  const blockedHtml = missionBody(h);
  assert.ok(blockedHtml.includes('data-v7m-blocked="1"'));
  assert.ok(blockedHtml.includes('data-v7m-owner-only-blocked="1"'));
  assert.equal(blockedHtml.includes('data-v7m-row="goal-a"'), false, 'no stale rows while blocked');
  assert.equal(blockedHtml.includes('data-v7m-night-form="1"'), false, 'no Night Shift form while blocked');

  // Recovery: a fresh 200 clears the block.
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Mission(), true);
  assert.equal(h.api.settingsV7MissionUi.blocked, false);
  assert.ok(missionBody(h).includes('data-v7m-row="goal-a"'));

  // (b) 401 -> owner-only sign-in message.
  server.override = ({ jsonResponse }) => jsonResponse({ error: 'not signed in', code: 'auth/not-signed-in' }, 401);
  assert.equal(await h.api.refreshSettingsV7Mission(), false);
  assert.equal(h.api.settingsV7MissionUi.blocked, true);
  assert.ok(h.api.settingsV7MissionUi.blockedMessage.includes('sign in'), '401 says sign in as owner');
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Mission(), true);

  // (c) per-section 404 keeps the healthy sections.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/mission-control'
    ? jsonResponse({ error: 'not found', code: 'route/not-wired' }, 404) : undefined);
  assert.equal(await h.api.refreshSettingsV7Mission(), false);
  assert.equal(h.api.settingsV7MissionUi.blocked, false);
  assert.equal(h.api.settingsV7MissionUi.sectionErrors.mission.kind, 'unsupported');
  assert.equal(h.api.settingsV7MissionUi.mission, null, 'failing mission section is cleared');
  assert.ok(h.api.settingsV7MissionUi.report && h.api.settingsV7MissionUi.nightShift, 'healthy report and Night Shift stay loaded');
  let html = missionBody(h);
  assert.ok(html.includes('data-v7m-error="mission"') && html.includes('data-v7m-error-kind="unsupported"'));
  assert.ok(html.includes('data-v7m-report-window="1"'), 'healthy morning report remains visible');
  assert.equal(html.includes('data-v7m-row="goal-a"'), false, 'no stale mission rows');

  // Per-section 503 + malformed 200 keep their own section clear only.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/morning-report'
    ? jsonResponse({ error: 'state unreadable', code: 'missionControl/state-unreadable' }, 503) : undefined);
  assert.equal(await h.api.refreshSettingsV7Mission(), false);
  assert.equal(h.api.settingsV7MissionUi.sectionErrors.mission, undefined, 'mission recovered from the previous 404 with its healthy 200');
  assert.equal(h.api.settingsV7MissionUi.sectionErrors.report.kind, 'unavailable');
  assert.equal(h.api.settingsV7MissionUi.report, null, '503 report is cleared');
  assert.ok(h.api.settingsV7MissionUi.nightShift, 'Night Shift still healthy');
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-error-kind="unavailable"'));
  assert.equal(html.includes('data-v7m-report-window="1"'), false, 'no stale report rendered');

  server.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/night-shift/status'
    ? jsonResponse({ started: true }, 200) : undefined);
  assert.equal(await h.api.refreshSettingsV7Mission(), false);
  assert.equal(h.api.settingsV7MissionUi.sectionErrors.nightShift.kind, 'invalid');
  assert.equal(h.api.settingsV7MissionUi.nightShift, null);
  assert.ok(missionBody(h).includes('data-v7m-error-kind="invalid"'));
  assert.equal(missionBody(h).includes('data-v7m-night-form="1"'), false, 'invalid Night Shift status shows no form');

  // Recovery clears every error and restores the real data.
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Mission(), true);
  assert.equal(Object.keys(h.api.settingsV7MissionUi.sectionErrors).length, 0, 'recovery clears every section error');
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-row="goal-a"') && html.includes('data-v7m-report-window="1"') && html.includes('data-v7m-night-form="1"'));

  // (d) A positively identified non-owner sends zero V7 mission requests.
  const server2 = makeMissionServer();
  const h2 = createHarness({ url: CODE_BOOT, onV7: server2.handle });
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h2.fetchCalls.filter((line) => /\/api\/v1\/v7\/(mission-control|morning-report|night-shift)/.test(String(line))).length, 0, 'non-owner V7 mission reads are skipped');
  assert.equal(h2.api.settingsV7MissionUi.blocked, true);
  assert.ok(h2.api.settingsV7MissionBodyHtml().includes('data-v7m-owner-only-blocked="1"'));
  assert.equal(h2.api.settingsV7MissionUi.mission, null);
});

// ---------------------------------------------------------------------------
// 5. Night Shift preview -> explicit confirm + digest start, validation,
//    stale digest 409 and not-ready preview
// ---------------------------------------------------------------------------
test('V7 mission Night Shift preview/start: invalid form sends nothing, digest + explicit checkbox + confirm gate, stale 409 stays honest', async () => {
  const server = makeMissionServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openMission(h, server);
  assert.equal(h.api.settingsV7MissionUi.nightShift.started, false);
  assert.equal(await h.api.tickV7MissionNightShift(), false, 'tick on idle is not sent');
  assert.equal(missionRequests(server).filter((line) => line.includes('/tick')).length, 0);

  // Invalid inputs never reach the runtime.
  server.requests.length = 0; server.posts.length = 0;
  setField(h, 'workspaceId', '');
  assert.equal(await h.api.previewV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'missing workspace sends nothing');
  setField(h, 'workspaceId', 'w1');
  setField(h, 'startLocal', '25:00');
  assert.equal(await h.api.previewV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'invalid local time sends nothing');
  setField(h, 'startLocal', '22:00');
  setField(h, 'tasksJson', '{not json');
  assert.equal(await h.api.previewV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'invalid tasks JSON sends nothing');
  setField(h, 'tasksJson', '[]');
  assert.equal(await h.api.previewV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'empty tasks array sends nothing');
  setField(h, 'maxParallelism', '0');
  setField(h, 'tasksJson', tasksJson());
  assert.equal(await h.api.previewV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'out-of-range integer sends nothing');
  setField(h, 'maxParallelism', '1');
  assert.ok(h.api.settingsV7MissionUi.actionError.includes('maxParallelism'), 'a real client validation message is shown');

  // Not-ready preview leads to no start control and no start request.
  server.preview = previewFixture(false);
  assert.equal(await h.api.previewV7MissionNightShift(), true, 'a valid but not-ready preview is still a real 200 result');
  assert.equal(h.api.settingsV7MissionUi.preview.ready, false);
  let html = missionBody(h);
  assert.ok(html.includes('expiry_before_window_start'), 'preview blockers rendered');
  assert.equal(html.includes('data-v7m-night-start="1"'), false, 'start is not offered for a not-ready preview');
  assert.ok(html.includes('data-v7m-start-unavailable="1"'));
  server.requests.length = 0; server.posts.length = 0;
  startConfirmBox(h, true);
  assert.equal(await h.api.startV7MissionNightShift(), false, 'not-ready start sends nothing');
  assert.equal(server.posts.length, 0);

  // Ready preview: exact preview body + rendered digest/window/plan.
  server.preview = previewFixture(true);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.previewV7MissionNightShift(), true);
  const previewPost = server.posts.find((entry) => entry.pathname === '/api/v1/v7/night-shift/preview');
  assert.ok(previewPost, 'preview POST recorded');
  assert.deepEqual(previewPost.body, {
    config: {
      ownerId: 'owner', workspaceId: 'w1', selectedProjects: ['p1'], allowedTools: ['read_file'],
      window: { timezone: 'UTC', startLocal: '22:00', endLocal: '06:00' },
      maxSpendMinor: 0, currency: 'USD', maxRetries: 1, maxParallelism: 1,
      notificationExceptions: [], stopRules: { maxConsecutiveFailures: 2 },
    },
    tasks: JSON.parse(tasksJson()),
  }, 'preview sends exactly the documented config + parsed tasks (owner sentinel, no actor)');
  assert.deepEqual(missionRequests(server).slice(1).sort(), [
    'GET /api/v1/v7/mission-control', 'GET /api/v1/v7/morning-report', 'GET /api/v1/v7/night-shift/status',
  ], 'preview re-reads the three real GET routes before painting');
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-preview="1"'));
  assert.ok(html.includes('data-v7m-preview-digest="1"'));
  assert.ok(html.includes(DIGEST), 'preview digest rendered');
  assert.ok(html.includes('approvals_required'), 'preview warnings rendered');
  assert.ok(html.includes('data-v7m-preview-task="t2"') && html.includes('waiting_approval'));
  assert.ok(html.includes('data-v7m-preview-task="t3"') && html.includes('forbidden_category:publication'));
  assert.ok(html.includes('data-v7m-night-start="1"'), 'start is offered for a ready preview');
  assert.ok(html.includes('id="v3-v7m-start-explicit"'));

  // Start without the explicit checkbox sends nothing.
  startConfirmBox(h, false);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.startV7MissionNightShift(), false);
  assert.ok(h.api.settingsV7MissionUi.actionError.includes('explicit start confirmation'));
  assert.equal(server.posts.length, 0, 'unchecked explicit start sends nothing');

  // Declining the confirm dialog sends nothing.
  startConfirmBox(h, true);
  const confirmBefore = h.context.confirm;
  h.context.confirm = () => false;
  assert.equal(await h.api.startV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'cancelled confirm sends nothing');
  h.context.confirm = confirmBefore;

  // Editing the form after preview invalidates it: no start with a stale digest.
  setField(h, 'maxRetries', '2');
  assert.equal(h.api.settingsV7MissionUi.preview, null, 'editing the form invalidates the preview');
  assert.equal(await h.api.startV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'start without a current preview sends nothing');
  assert.ok(h.api.settingsV7MissionUi.actionError.includes('Preview Night Shift first'));

  // Preview again with the edited config, then confirm -> exact start body.
  assert.equal(await h.api.previewV7MissionNightShift(), true);
  assert.equal(h.api.settingsV7MissionUi.previewInput.config.maxRetries, 2, 'preview snapshot carries the edited config');
  startConfirmBox(h, true);
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.startV7MissionNightShift(), true);
  const startPost = server.posts.find((entry) => entry.pathname === '/api/v1/v7/night-shift/start');
  assert.ok(startPost, 'start POST recorded');
  assert.equal(startPost.body.explicitStart, true);
  assert.equal(startPost.body.previewDigest, DIGEST);
  assert.equal(startPost.body.config.maxRetries, 2);
  assert.deepEqual(startPost.body.tasks, JSON.parse(tasksJson()));
  assert.deepEqual(startPost.body.hostReadiness, previewFixture(true).hostReadiness, 'start reuses the previewed host readiness observation');
  assert.equal(Object.prototype.hasOwnProperty.call(startPost.body, 'actor'), false, 'no actor field is ever sent');
  assert.deepEqual(missionRequests(server).slice(1).sort(), [
    'GET /api/v1/v7/mission-control', 'GET /api/v1/v7/morning-report', 'GET /api/v1/v7/night-shift/status',
  ], 'start re-reads the three real GET routes');
  assert.equal(h.api.settingsV7MissionUi.preview, null, 'preview is cleared after a confirmed start');
  assert.equal(h.api.settingsV7MissionUi.nightShift.started, true);
  assert.equal(h.api.settingsV7MissionUi.nightShift.status, 'active');
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-night-status="active"'), 'started status from the refreshed GET rendered');
  assert.ok(html.includes('data-v7m-night-session="1">ns-test-1<'));
  assert.ok(html.includes('window_end') && html.includes('parallelism_limit'));
  assert.ok(html.includes('data-v7m-pending-approval="t2"'), 'pending Night Shift approval visible');
  assert.ok(html.includes('data-v7m-night-stop="1"'), 'stop is offered for an active session');
  assert.ok(h.api.settingsV7MissionUi.actionNotice.includes('Night Shift started (active)'));

  // Stale digest: the server answers 409 preview-mismatch, no optimistic state is painted.
  assert.equal(await h.api.previewV7MissionNightShift(), true);
  server.previewDigest = 'e'.repeat(64);
  startConfirmBox(h, true);
  server.requests.length = 0; server.posts.length = 0;
  const statusBefore = h.api.settingsV7MissionUi.nightShift.status;
  assert.equal(await h.api.startV7MissionNightShift(), false);
  assert.ok(h.api.settingsV7MissionUi.actionError.includes('preview-mismatch'), 'real 409 code is surfaced');
  assert.equal(h.api.settingsV7MissionUi.nightShift.status, statusBefore, 'no optimistic status change after a rejected start');
  assert.ok(server.requests.some((line) => line === 'POST /api/v1/v7/night-shift/start'));
  assert.deepEqual(missionRequests(server).filter((line) => line.startsWith('GET ')).sort(), [
    'GET /api/v1/v7/mission-control', 'GET /api/v1/v7/morning-report', 'GET /api/v1/v7/night-shift/status',
  ], 'failed start still re-reads the three real GET routes');
});

// ---------------------------------------------------------------------------
// 6. Night Shift actions: tick, stop, decide, reconcile, resume + refresh
// ---------------------------------------------------------------------------
test('V7 mission Night Shift actions: exact tick/stop/decide/reconcile/resume bodies, confirms, refreshed state', async () => {
  const server = makeMissionServer();
  server.night = startedNight();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openMission(h, server);
  let html = missionBody(h);
  assert.ok(html.includes('data-v7m-night-status="active"'));
  assert.ok(html.includes('data-v7m-pending-approval="t2"'));
  assert.ok(html.includes('data-v7m-night-tasks="1"'));
  assert.ok(html.includes('data-v7m-task="t4"') && html.includes('in_flight'));

  // Tick: exact {} body, refresh, no dispatch claimed.
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.tickV7MissionNightShift(), true);
  assert.deepEqual(server.posts[0], { pathname: '/api/v1/v7/night-shift/tick', body: {} });
  assert.ok(missionRequests(server).slice(1).filter((line) => line.startsWith('GET ')).length === 3);
  assert.ok(h.api.settingsV7MissionUi.actionNotice.includes('Tick applied'));

  // Decision: cancel sends nothing; invalid decision sends nothing.
  const confirmBefore = h.context.confirm;
  h.context.confirm = () => false;
  server.posts.length = 0;
  assert.equal(await h.api.decideV7MissionApproval('t2', 'approved'), false);
  assert.equal(server.posts.length, 0, 'cancelled approval decision sends nothing');
  h.context.confirm = confirmBefore;
  assert.equal(await h.api.decideV7MissionApproval('t2', 'maybe'), false);
  assert.equal(server.posts.length, 0, 'invalid decision sends nothing');
  assert.equal(await h.api.decideV7MissionApproval('no-such-task', 'approved'), false);
  assert.equal(server.posts.length, 0);

  // Approve with exact taskId/decision/digest.
  assert.equal(await h.api.decideV7MissionApproval('t2', 'approved'), true);
  assert.deepEqual(server.posts[0], {
    pathname: '/api/v1/v7/night-shift/decide',
    body: { taskId: 't2', decision: 'approved', digest: '2'.repeat(64) },
  });
  html = missionBody(h);
  assert.equal(html.includes('data-v7m-pending-approval="t2"'), false, 'decided approval is gone after refresh');
  assert.ok(html.includes('data-v7m-pending-approvals-empty="1"'));
  assert.ok(/data-v7m-task="t2"[^>]*data-v7m-task-status="pending"/.test(html), 'task status comes from the refreshed GET');

  // Stop: cancel sends nothing, confirm sends {} and refreshes; stopped -> resume form.
  h.context.confirm = () => false;
  server.posts.length = 0;
  assert.equal(await h.api.stopV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'cancelled stop sends nothing');
  h.context.confirm = confirmBefore;
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.stopV7MissionNightShift(), true);
  assert.deepEqual(server.posts[0], { pathname: '/api/v1/v7/night-shift/stop', body: {} });
  assert.equal(missionRequests(server).filter((line) => line.startsWith('GET ')).length, 3, 'stop re-reads the three GETs');
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-night-status="stopped"'));
  assert.equal(html.includes('data-v7m-night-stop="1"'), false, 'stop disappears for a stopped session');
  assert.ok(html.includes('data-v7m-night-resume="1"'), 'resume is offered for a stopped session');
  assert.ok(html.includes('data-v7m-night-stop-record="1"'));

  // Resume validation: missing/invalid actualCostMinor sends nothing.
  server.posts.length = 0;
  assert.equal(await h.api.resumeV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'resume without reconciliation cost sends nothing');
  setRec(h, 't4', 'actualCostMinor', 'abc');
  assert.equal(await h.api.resumeV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'non-numeric reconciliation cost sends nothing');
  setRec(h, 't4', 'outcome', 'succeeded');
  setRec(h, 't4', 'actualCostMinor', '25');
  // Cancel confirm sends nothing.
  h.context.confirm = () => false;
  assert.equal(await h.api.resumeV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0);
  h.context.confirm = confirmBefore;
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.resumeV7MissionNightShift(), true);
  assert.deepEqual(server.posts[0], {
    pathname: '/api/v1/v7/night-shift/resume',
    body: { explicitReauthorize: true, reconciliation: [{ taskId: 't4', outcome: 'succeeded', actualCostMinor: 25 }] },
  }, 'resume sends explicit reauthorization + reconciliation only');
  assert.equal(Object.prototype.hasOwnProperty.call(server.posts[0].body, 'actor'), false);
  assert.equal(missionRequests(server).filter((line) => line.startsWith('GET ')).length, 3);
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-night-status="active"'));
  assert.ok(/data-v7m-task="t4"[^>]*data-v7m-task-status="succeeded"/.test(html));

  // Restart reconciliation gate: pending reconciliation renders and gates reconcile.
  server.night = reconcileNight();
  assert.equal(await h.api.refreshSettingsV7Mission(), true);
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-pending-reconciliation="1"'));
  assert.ok(html.includes('data-v7m-night-reconcile="1"'));
  assert.ok(html.includes('data-v7m-reconcile-row="t4"'));
  h.api.settingsV7MissionUi.reconcile = {};
  server.posts.length = 0;
  assert.equal(await h.api.reconcileV7MissionNightShift(), false, 'empty reconciliation sends nothing');
  assert.equal(server.posts.length, 0);
  setRec(h, 't4', 'outcome', 'succeeded');
  setRec(h, 't4', 'actualCostMinor', '40');
  h.context.confirm = () => false;
  assert.equal(await h.api.reconcileV7MissionNightShift(), false);
  assert.equal(server.posts.length, 0, 'cancelled reconcile sends nothing');
  h.context.confirm = confirmBefore;
  server.requests.length = 0; server.posts.length = 0;
  assert.equal(await h.api.reconcileV7MissionNightShift(), true);
  assert.deepEqual(server.posts[0], {
    pathname: '/api/v1/v7/night-shift/reconcile',
    body: { outcomes: [{ taskId: 't4', outcome: 'succeeded', actualCostMinor: 40 }] },
  });
  assert.equal(missionRequests(server).filter((line) => line.startsWith('GET ')).length, 3);
  html = missionBody(h);
  assert.equal(html.includes('data-v7m-pending-reconciliation="1"'), false, 'gate cleared after the refreshed GET');
  assert.ok(/data-v7m-task="t4"[^>]*data-v7m-task-status="succeeded"/.test(html));
  assert.equal(await h.api.reconcileV7MissionNightShift(), false, 'reconcile with no pending gate sends nothing');
});

// ---------------------------------------------------------------------------
// 7. Refresh + no timers + failed mutation shows the real error and refreshes
// ---------------------------------------------------------------------------
test('V7 mission refresh: three GETs only, drafts and filters preserved, no timer added, failed mutation is honest', async () => {
  const server = makeMissionServer();
  server.night = startedNight();
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await openMission(h, server);
  const timersBefore = h.pendingTimers().length;
  setFilter(h, 'query', 'ship');
  setField(h, 'maxRetries', '3');
  setField(h, 'tasksJson', tasksJson());
  assert.ok(missionBody(h).includes('Showing 1 of 3 authorized rows'));
  assert.equal(h.api.settingsV7MissionUi.nightForm.maxRetries, '3');

  // Change the real server state and refresh: only the three GET routes are called.
  server.mission.rows[0].goalTitle = 'Ship Mission Control UI — refreshed';
  server.report.finished = [];
  server.requests.length = 0;
  const loadedAtBefore = h.api.settingsV7MissionUi.loadedAt;
  assert.equal(await h.api.refreshSettingsV7Mission(), true);
  assert.deepEqual(missionRequests(server).slice().sort(), [
    'GET /api/v1/v7/mission-control', 'GET /api/v1/v7/morning-report', 'GET /api/v1/v7/night-shift/status',
  ], 'refresh reads only the three real GET routes');
  assert.equal(server.posts.length, 0, 'refresh never posts');
  assert.equal(h.api.settingsV7MissionUi.actionError, null);
  assert.equal(h.api.settingsV7MissionUi.actionNotice, null);
  assert.ok(h.api.settingsV7MissionUi.loadedAt >= loadedAtBefore);
  assert.equal(h.api.settingsV7MissionUi.filters.query, 'ship', 'filter draft preserved across refresh');
  assert.equal(h.api.settingsV7MissionUi.nightForm.maxRetries, '3', 'Night Shift form draft preserved across refresh');
  let html = missionBody(h);
  assert.ok(html.includes('Ship Mission Control UI — refreshed'), 'changed real state painted after refresh');
  assert.ok(html.includes('data-v7m-report-empty="finished"'), 'empty morning report section is honest after refresh');
  assert.equal(h.pendingTimers().length, timersBefore, 'refresh adds no timer');
  assert.equal(h.pendingTimers(15000).length, 1, 'only the pre-existing w220 Controls 15s poll timer exists');

  // A failed mutation shows the real error, still re-reads the three GETs, and never paints an optimistic status.
  server.override = ({ method, pathname, jsonResponse }) => (method === 'POST' && pathname === '/api/v1/v7/night-shift/tick'
    ? jsonResponse({ error: 'tick refused by test', code: 'nightshift/test-refused' }, 500) : undefined);
  server.requests.length = 0; server.posts.length = 0;
  const statusBefore = h.api.settingsV7MissionUi.nightShift.status;
  assert.equal(await h.api.tickV7MissionNightShift(), false);
  assert.ok(h.api.settingsV7MissionUi.actionError.includes('Night Shift tick failed (500'));
  assert.equal(h.api.settingsV7MissionUi.nightShift.status, statusBefore, 'failed tick leaves the refreshed status as-is');
  assert.equal(missionRequests(server).filter((line) => line.startsWith('GET ')).length, 3, 'failed mutation still re-reads the live GETs');
  assert.ok(missionBody(h).includes('data-v7m-action-error="1"'));
  server.override = null;

  // Error mapping helpers stay honest.
  const map = (status, code) => h.api.v7MissionUiError({ status, data: { error: 'x', code } }, 'Label');
  assert.equal(map(401, 'auth/not-signed-in').kind, 'owner');
  assert.equal(map(403, 'authz/route-not-wired').kind, 'owner');
  assert.equal(map(404, 'route/not-wired').kind, 'unsupported');
  assert.equal(map(503, 'nightshift/invalid-state').kind, 'unavailable');
  assert.equal(h.api.v7MissionUiError({ message: 'offline' }, 'Label').kind, 'network');
});

// ---------------------------------------------------------------------------
// W827 — read-only merge-train Mission view inside the existing Mission
// Control card. The renderer/static details live in the dedicated
// w827-merge-train-mission-ui.test.js file; this flow exercises the REAL
// v3-client loader/gate/render wiring through the VM harness.
// ---------------------------------------------------------------------------
const MT_VIEW_PATH = '/api/v1/v7/local-ci/merge-train/mission-view';
function mergeTrainMissionViewFixture(overrides = {}) {
  const base = {
    schema: 'shall.missionControl.mergeTrainView.v1',
    version: 1,
    sourceSchema: 'shall.v7Lifecycle.mergeTrain.status.v1',
    readOnly: true,
    actionsAvailable: false,
    state: 'ready',
    reasonCodes: [],
    now: '2026-12-26T05:30:00.000Z',
    mode: {
      providerConfigured: true, missingProducers: [], mergeTrainGate: 'w781-governed-always',
      w781GovernedAlways: true, localCIGateMode: 'governed', lifecycleEvidencePolicy: 'governed',
      lifecycleEvidenceCompat: false, lifecycleEvidenceRequired: true,
    },
    queue: {
      digest: `sha256:${'a'.repeat(64)}`,
      countsByStatus: { queued: 1, integrating: 0, integrated: 0, conflict: 0, rejected: 0, unknown: 0 },
      totalQueues: 1, returnedQueues: 1, queuesTruncated: false,
      totalCandidates: 1, returnedCandidates: 1, truncated: false, queues: [],
      candidates: [{
        queueKey: 'repo#main', candidateId: 'cand_a', branch: null, targetBranch: 'main',
        commitShortSha: '123456789abc', status: 'queued', reason: null, stage: null,
        findingCodes: [], disposition: null, runId: null, position: 0,
      }],
    },
    composedReview: { required: true, exists: true, state: 'valid', invalidReasons: [], latest: null },
    deliveryEvidence: { requiredForGovernedDelivery: true, state: 'valid', invalidReasons: [], latest: null },
    pendingSeals: { exposed: false, source: null, state: 'unavailable', count: null, validCount: null, invalidCount: null, returned: 0, truncated: false, validationScope: 'structural_only', seals: [], reasonCodes: ['pending_seals_not_exposed'] },
    lastRun: null,
    alerts: [], blockers: [], ownerRoutes: [], diagnostics: { codes: [], redactions: 0, truncated: false },
  };
  return JSON.parse(JSON.stringify({ ...base, ...overrides }));
}
function mergeTrainRequests(server) {
  return server.requests.filter((line) => line.includes('/api/v1/v7/local-ci/merge-train/mission-view'));
}

test('W827 merge-train Mission view flow: agent/local sessions send nothing; signed-in owner loads, renders read-only and can Refresh', async () => {
  const view = mergeTrainMissionViewFixture();
  let response = { status: 200, body: { ok: true, schema: view.schema, view } };
  const server = makeMissionServer();
  server.override = ({ pathname, method, jsonResponse }) => (
    method === 'GET' && pathname === MT_VIEW_PATH ? jsonResponse(response.body, response.status) : undefined
  );
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await boot(h);
  // Legacy local (not signed in) is not a verified owner session: no request.
  h.api.state.auth.phase = 'local';
  h.api.state.auth.user = null;
  h.api.state.auth.blocked = false;
  h.api.state.auth.locked = false;
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await waitFor(() => h.api.settingsV7MissionUi.loaded && !h.api.settingsV7MissionUi.loading, 'initial settings load');
  await tick();
  assert.equal(mergeTrainRequests(server).length, 0, 'local/legacy session sends no merge-train request');
  let html = missionBody(h);
  assert.ok(html.includes('data-v7mt-blocked="1"'), 'owner-session blocked note is rendered');
  assert.ok(html.includes('needs a signed-in instance owner session'), 'blocked note names the owner-session requirement');
  assert.ok(html.includes('data-v7m-row="goal-a"'), 'the existing Mission Control section still loads');

  // Verified owner session: the same card Refresh reads the new owner route.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: true };
  server.requests.length = 0;
  assert.equal(await h.api.refreshSettingsV7Mission(), true);
  assert.deepEqual(mergeTrainRequests(server), [`GET ${MT_VIEW_PATH}`], 'one GET to the fixed owner route');
  html = missionBody(h);
  for (const needle of [
    'data-v7m-section="mergeTrainMission"', 'data-v7mt-view="1"', 'data-v7mt-readonly="true"',
    'Read-only', 'w781-governed-always', 'data-v7mt-candidate="cand_a"', 'data-v7mt-count="queued"',
  ]) assert.ok(html.includes(needle), `owner render includes ${needle}`);
  const sectionStart = html.indexOf('data-v7m-section="mergeTrainMission"');
  const sectionEnd = html.indexOf('data-v7m-section="report"', sectionStart);
  assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, 'merge-train section sits in the existing V7 Mission body');
  const section = html.slice(sectionStart, sectionEnd);
  assert.equal(countOf(section, '<button'), 1, 'only the safe Refresh control exists in this section');
  assert.ok(section.includes('data-v7mt-refresh="1"'));
  assert.equal(section.includes('data-v7m-night'), false, 'no Night Shift mutating control leaks into the read-only section');
  assert.equal(section.includes('data-v7m-approval'), false, 'no approval mutating control leaks into the read-only section');

  // The section Refresh button re-reads only the merge-train route and paints the new state.
  server.requests.length = 0;
  response = { status: 200, body: { ok: true, schema: view.schema, view: mergeTrainMissionViewFixture({ queue: { ...view.queue, countsByStatus: { ...view.queue.countsByStatus, queued: 3 } } }) } };
  h.api.handleViewClick({ target: control({ v7mtRefresh: '1' }), preventDefault() {} });
  await waitFor(() => missionBody(h).includes('data-v7mt-count="queued"><span class="muted small">queued</span><strong>3</strong>'), 'merge-train refresh paint');
  assert.deepEqual(mergeTrainRequests(server), [`GET ${MT_VIEW_PATH}`], 'Refresh button reads only the merge-train view');
  assert.equal(server.posts.length, 0, 'Refresh button never posts');

  // A positively identified non-owner sends no merge-train request either.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: false };
  server.requests.length = 0;
  assert.equal(await h.api.refreshSettingsV7Mission(), false, 'non-owner stays blocked');
  assert.equal(mergeTrainRequests(server).length, 0, 'non-owner sends no merge-train request');
  assert.ok(missionBody(h).includes('data-v7m-owner-only-blocked="1"'));
});

test('W827 merge-train Mission view flow: 404 / missing schema degrade only this section; valid response recovers', async () => {
  const view = mergeTrainMissionViewFixture();
  let response = { status: 404, body: { error: 'not found', code: 'route/not-wired' } };
  const server = makeMissionServer();
  server.override = ({ pathname, method, jsonResponse }) => (
    method === 'GET' && pathname === MT_VIEW_PATH ? jsonResponse(response.body, response.status) : undefined
  );
  const h = createHarness({ url: CODE_BOOT, onV7: server.handle });
  await boot(h);
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: true };
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await waitFor(() => h.api.settingsV7MissionUi.loaded && !h.api.settingsV7MissionUi.loading, 'initial settings load');
  await waitFor(() => missionBody(h).includes('data-v7m-error="mergeTrainMission"'), 'merge-train 404 section error');
  let html = missionBody(h);
  assert.ok(html.includes('data-v7m-error-kind="unsupported"'), '404 is an unsupported section, not a crash');
  assert.equal(html.includes('data-v7mt-view="1"'), false, 'no view is rendered on 404');
  assert.equal(h.api.settingsV7MissionUi.sectionErrors && Object.keys(h.api.settingsV7MissionUi.sectionErrors).length, 0, 'the existing three-section state is untouched');
  assert.ok(html.includes('data-v7m-row="goal-a"') && html.includes('data-v7m-report-window="1"') && html.includes('data-v7m-night-form="1"'), 'existing mission sections remain rendered');

  // 200 with a missing view schema must be shown as unavailable, never crash.
  response = { status: 200, body: { ok: true, schema: view.schema, view: {} } };
  assert.equal(await h.api.refreshSettingsV7Mission(), true, 'the three existing GETs are still healthy');
  html = missionBody(h);
  assert.ok(html.includes('data-v7m-error="mergeTrainMission"'));
  assert.ok(html.includes('data-v7m-error-kind="unavailable"'), 'missing schema becomes an unavailable section');
  assert.equal(html.includes('data-v7mt-view="1"'), false);

  // A later valid response recovers the section and paints the view.
  response = { status: 200, body: { ok: true, schema: view.schema, view } };
  assert.equal(await h.api.refreshSettingsV7Mission(), true);
  html = missionBody(h);
  assert.ok(html.includes('data-v7mt-view="1"'));
  assert.ok(html.includes('data-v7mt-candidate="cand_a"'));
  assert.equal(html.includes('data-v7m-error="mergeTrainMission"'), false, 'recovery clears the merge-train error');
});
