// V10 R02 / SW-575 — Settings isolated restore UI (Node VM against the real
// v3-client.js source; no browser, no network, no Keychain/SecureStore test).
//
// The harness below is the focused VM harness pattern used by
// v7-context-backup-ui.test.js. It boots the real client shell with mocked
// fetch responses: no request is sent by rendered HTML or page load; readiness,
// preview and apply are explicit button/action calls only.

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
    'V7_RESTORE', 'V7_RESTORE_UI_IDS', 'settingsV7RestoreUi', 'v7RestoreSectionHtml',
    'v7RestoreFormHtml', 'v7RestoreReadinessHtml', 'v7RestorePreviewHtml', 'v7RestoreApplyHtml',
    'v7RestoreFormError', 'v7RestoreRequestFields', 'v7RestoreReadPassphrase', 'v7RestoreClearPassphrase',
    'v7RestoreConfirmChecked', 'checkV7RestoreReadiness', 'previewV7Restore', 'applyV7Restore',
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



// ---------------------------------------------------------------------------
// Synthetic wire fixtures mirroring the route shapes of v7RestoreWiring.js
// ---------------------------------------------------------------------------
const UI_PASSPHRASE = 'synthetic-w575-ui-passphrase-2026';
const PREVIEW_DIGEST = 'b'.repeat(64);
const ARCHIVE_SHA = 'a'.repeat(64);
const TIP_HASH = 'c'.repeat(64);
const iso = (ms) => new Date(ms).toISOString();

function readinessPayload(overrides = {}) {
  return {
    schema: 'shall.v7IsolatedRestore.v1', version: 1, operation: 'readiness', ok: true, ready: true,
    actor: { source: 'verified_session', userId: 'u_test', accountId: 'acct_test' },
    autoRun: false, ownerOnly: true, restoredRuntimeStarted: false,
    requirements: { explicitConfirmField: 'confirm', previewDigestRequired: true },
    blockers: [], lastOutcome: null, generatedAt: iso(Date.now()),
    limitations: ['Owner-only; nothing is started after the restore.'],
    ...overrides,
  };
}
function previewPayload(overrides = {}) {
  return {
    schema: 'shall.v7IsolatedRestore.v1', version: 1, operation: 'preview', ok: true,
    autoRun: false, ownerOnly: true, readOnly: true, restoredRuntimeStarted: false,
    archive: { backupId: 'full_ui_backup_1', archiveSha256: ARCHIVE_SHA, bytes: 2048, createdAt: iso(Date.now()), schemaVersion: 68 },
    archiveSummary: { schemaVersion: 68, tableCount: 175, rowCount: 12, byteCount: 1024, profileFileCount: 1, profileFileBytes: 20, excludedFileCount: 2, excludedTableRowCount: 3, excludedTableByteCount: 100 },
    target: { isolated: true, isNew: true, exists: false },
    dataLoss: { status: 'expected_policy_exclusions_only', intentionalRows: 3, intentionalBytes: 100, unintended: 'measured_only_by_apply' },
    recoveryTime: { status: 'not_measured', measuredBy: 'apply-only' },
    accountEvidence: { status: 'not_evaluated', verified: false },
    blockers: [], warnings: [{ code: 'restore/source-checkpoint-at-apply', message: 'apply will checkpoint at apply time' }],
    previewDigest: PREVIEW_DIGEST, previewExpiresAt: iso(Date.now() + 600000),
    confirmRequired: true, confirmField: 'confirm', previewDidNotCreateTarget: true,
    limitations: ['Owner-only.'],
    ...overrides,
  };
}
function applyPayload(overrides = {}) {
  return {
    schema: 'shall.v7IsolatedRestore.v1', version: 1, operation: 'apply', ok: false, verdict: 'blocked',
    restored: true, autoRun: false, ownerOnly: true, restoredRuntimeStarted: false,
    archive: { backupId: 'full_ui_backup_1', archiveSha256: ARCHIVE_SHA, bytes: 2048, createdAt: iso(Date.now()), schemaVersion: 68 },
    target: { isolated: true, createdNew: true, databaseFile: 'shall-control-center.db' },
    recoveryTime: { status: 'measured', startedAt: iso(Date.now() - 250), finishedAt: iso(Date.now()), elapsedMs: 123, clock: 'performance.now (monotonic)', scope: 'synthetic-ui' },
    dataLoss: { status: 'measured', rows: 3, bytes: 100, intentionalRows: 3, intentionalBytes: 100, unintendedRows: 0, unintendedBytes: 0, includesIntentionalPolicyExclusions: true },
    report: { restoreComplete: true, outcome: 'restored_and_schema_verified' },
    receipts: { ok: true, count: 2, tipEpoch: 2, tipHash: TIP_HASH, receipts: [] },
    accountEvidence: { status: 'missing', verified: false, schema: null, accountId: null },
    verification: { verdict: 'blocked', ok: false, checks: { isolation: true, data: true, security: false, runtime: true }, blockers: [] },
    blockers: [
      { code: 'restoreDrill/account_manifest_missing', message: 'sourceBefore account evidence is required' },
      { code: 'restoreDrill/account_manifest_missing', message: 'targetAfter account evidence is required' },
    ],
    sourceCheckpoint: { performed: true, busy: 0 },
    generatedAt: iso(Date.now()),
    ...overrides,
  };
}

function ensureElement(h, id, tag = 'div') {
  let el = h.document.getElementById(id);
  if (!el) { el = h.document.createElement(tag); el.id = id; }
  return el;
}
function restoreRequests(h) { return h.fetchCalls.filter((path) => path.includes('/api/v1/v7/restore/')); }
function clickDataset(h, dataset) {
  const el = {
    dataset,
    hasAttribute: () => false,
    closest(selector) { return selector === 'button, [data-suggestion]' ? el : null; },
  };
  h.api.handleViewClick({ target: el, preventDefault() {} });
}

test('W575 Settings UI renders the isolated restore area with accessible labels/password input/confirm and sends nothing on load/render', async () => {
  const requests = [];
  const h = createHarness({
    onV7: ({ pathname, method, jsonResponse }) => {
      requests.push({ pathname, method });
      if (pathname === '/api/v1/v7/restore/readiness') return jsonResponse(readinessPayload());
      return jsonResponse({ error: 'not configured', code: 'test/not-configured' }, 404);
    },
  });
  // Render the settings card without booting navigation/loading data.
  const cardHtml = h.api.settingsV7DataHtml();
  const bodyHtml = h.api.settingsV7DataBodyHtml();
  for (const html of [cardHtml, bodyHtml]) {
    assert.ok(html.includes('data-v7data-section="isolated-restore"'), 'restore section is inside the V7 Data & Memory settings card');
    assert.ok(html.includes('id="v3-v7restore-form"'));
    assert.ok(html.includes('for="v3-v7restore-archive"'), 'archive input has a label');
    assert.ok(html.includes('for="v3-v7restore-target"'), 'target input has a label');
    assert.ok(html.includes('for="v3-v7restore-account"'), 'account input has a label');
    assert.ok(html.includes('for="v3-v7restore-passphrase"'), 'passphrase input has a label');
    assert.ok(html.includes('for="v3-v7restore-confirm"'), 'explicit confirmation checkbox has a label');
    assert.ok(html.includes('aria-describedby="v3-v7restore-passphrase-help"'), 'passphrase has help text');
    assert.ok(html.includes('type="checkbox" id="v3-v7restore-confirm"'), 'explicit confirmation is a checkbox');
    assert.ok(/id="v3-v7restore-passphrase" type="password"/.test(html), 'passphrase is a password input');
    assert.ok(!/id="v3-v7restore-passphrase"[^>]*value=/.test(html), 'passphrase value is never rendered');
    assert.ok(html.includes('data-v7restore-readiness="1"'));
    assert.ok(html.includes('data-v7restore-preview="1"'));
    assert.ok(html.includes('data-v7restore-apply="1"'));
    assert.ok(html.includes('No live') || html.includes('never touches live data'), 'scope/help text mentions live data safety');
    assert.ok(html.includes('Never sent in a URL') || html.includes('never in a URL'), 'archive path is body-only help text');
  }
  assert.deepEqual(requests, [], 'rendering Settings sent no restore request');
  assert.deepEqual(restoreRequests(h), [], 'no restore auto-run on load/render');
  assert.equal(h.api.settingsV7RestoreUi.readiness, null);
  assert.equal(h.api.settingsV7RestoreUi.preview, null);
  assert.equal(h.api.settingsV7RestoreUi.result, null);

  // Open Settings through the real shell navigation. Existing settings-open
  // loaders may fetch other V7 data routes (the fixture answers 404), but NO
  // restore endpoint may be requested by opening the page.
  h.setUrl('/v3?workspaceId=w1&experience=code&view=code&projectId=p1');
  assert.equal(await h.api.bootNavigation(), true, 'route booted');
  await tick();
  await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(h.api.state.view, 'settings');
  assert.deepEqual(restoreRequests(h), [], 'opening Settings never calls readiness/preview/apply');
  assert.equal(h.api.settingsV7RestoreUi.readiness, null);
  assert.equal(h.api.settingsV7RestoreUi.preview, null);

  // Clicking the readiness button dispatches the explicit event only.
  const readyButton = { dataset: { v7restoreReadiness: '1' }, hasAttribute: () => false, closest() { return readyButton; } };
  h.api.handleViewClick({ target: readyButton, preventDefault() {} });
  await waitFor(() => restoreRequests(h).length === 1, 'readiness request after explicit click');
  assert.equal(restoreRequests(h)[0], '/api/v1/v7/restore/readiness');
  assert.equal(h.fetchDetails.filter((item) => item.raw.includes('/restore/readiness')).length, 1);
  assert.equal(h.fetchDetails.find((item) => item.raw.includes('/restore/readiness')).method, 'GET');
});

test('W575 UI readiness → explicit fields → preview clears passphrase → unticked confirm sends nothing → ticked confirm applies and shows recovery time/data loss/blockers', async () => {
  const restore = [];
  const server = {
    readiness: readinessPayload(),
    preview: previewPayload(),
    apply: applyPayload(),
  };
  const h = createHarness({
    onV7: ({ pathname, method, body, jsonResponse }) => {
      const parsed = body ? JSON.parse(body) : undefined;
      restore.push({ pathname, method, body: parsed });
      if (pathname === '/api/v1/v7/restore/readiness' && method === 'GET') return jsonResponse(server.readiness);
      if (pathname === '/api/v1/v7/restore/preview' && method === 'POST') return jsonResponse(server.preview);
      if (pathname === '/api/v1/v7/restore/apply' && method === 'POST') return jsonResponse(server.apply);
      return jsonResponse({ error: 'not configured', code: 'test/not-configured' }, 404);
    },
  });
  const body = ensureElement(h, 'v3-settings-v7-data-body');
  h.api.settingsV7DataUi.loaded = true;
  h.api.settingsV7DataUi.loading = false;
  h.api.settingsV7DataUi.blocked = false;
  h.api.paintSettingsV7DataPanel();

  assert.equal(typeof h.api.checkV7RestoreReadiness, 'function');
  assert.equal(await h.api.checkV7RestoreReadiness(), true);
  assert.equal(h.api.settingsV7RestoreUi.readiness.ready, true);
  assert.ok(body.innerHTML.includes('Isolated restore readiness'));
  assert.ok(body.innerHTML.includes('readiness'));
  assert.equal(restore.length, 1);
  assert.equal(restore[0].pathname, '/api/v1/v7/restore/readiness');

  // Fields are stored in explicit form state only via the input handler.
  h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: 'restore.archivePath' }, value: '/synthetic/w575/archive.shallenc' });
  h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: 'restore.targetDir' }, value: '/synthetic/w575/new-target' });
  h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: 'restore.accountId' }, value: 'acc_ui' });
  assert.equal(h.api.settingsV7RestoreUi.form.archivePath, '/synthetic/w575/archive.shallenc');
  assert.equal(h.api.settingsV7RestoreUi.form.targetDir, '/synthetic/w575/new-target');
  assert.equal(h.api.settingsV7RestoreUi.form.accountId, 'acc_ui');
  const passphrase = ensureElement(h, 'v3-v7restore-passphrase', 'input');
  passphrase.value = UI_PASSPHRASE;

  assert.equal(await h.api.previewV7Restore(), true);
  const previewReq = restore[restore.length - 1];
  assert.equal(previewReq.pathname, '/api/v1/v7/restore/preview');
  assert.deepEqual(previewReq.body, {
    archivePath: '/synthetic/w575/archive.shallenc', targetDir: '/synthetic/w575/new-target',
    accountId: 'acc_ui', passphrase: UI_PASSPHRASE,
  });
  assert.equal(passphrase.value, '', 'passphrase is cleared after preview');
  assert.equal(JSON.stringify(h.api.settingsV7RestoreUi).includes(UI_PASSPHRASE), false, 'passphrase never stored in state');
  assert.equal(body.innerHTML.includes(UI_PASSPHRASE), false, 'passphrase never rendered');
  assert.equal([...h.storage.values()].join('\n').includes(UI_PASSPHRASE), false, 'passphrase never persisted');
  assert.ok(body.innerHTML.includes('Isolated restore preview'));
  assert.ok(body.innerHTML.includes('Recovery time: not_measured'));
  assert.ok(body.innerHTML.includes('Account evidence: not_evaluated'));
  assert.ok(body.innerHTML.includes('Expected policy exclusions only'));
  assert.ok(body.innerHTML.includes('restore/source-checkpoint-at-apply'), 'preview warning is shown');
  assert.equal(h.api.settingsV7RestoreUi.preview.previewDigest, PREVIEW_DIGEST);

  // Applying without ticking the explicit confirmation must send nothing new.
  const beforeApplyCount = restore.length;
  passphrase.value = UI_PASSPHRASE;
  assert.equal(await h.api.applyV7Restore(), false);
  assert.equal(restore.length, beforeApplyCount, 'unticked confirmation sends no apply request');
  assert.ok(h.api.settingsV7RestoreUi.actionError.includes('explicit confirmation'));
  assert.equal(passphrase.value, '', 'refused confirmation clears the passphrase');
  assert.equal(h.api.settingsV7RestoreUi.preview.previewDigest, PREVIEW_DIGEST, 'refused confirmation keeps the preview');

  // Tick confirmation and apply with confirm:true + the single-use previewDigest.
  const confirm = ensureElement(h, 'v3-v7restore-confirm', 'input');
  confirm.checked = true;
  passphrase.value = UI_PASSPHRASE;
  assert.equal(await h.api.applyV7Restore(), true);
  const applyReq = restore[restore.length - 1];
  assert.equal(applyReq.pathname, '/api/v1/v7/restore/apply');
  assert.deepEqual(applyReq.body, {
    archivePath: '/synthetic/w575/archive.shallenc', targetDir: '/synthetic/w575/new-target',
    accountId: 'acc_ui', passphrase: UI_PASSPHRASE, confirm: true, previewDigest: PREVIEW_DIGEST,
  });
  assert.equal(passphrase.value, '', 'passphrase cleared after apply');
  assert.equal(JSON.stringify(h.api.settingsV7RestoreUi).includes(UI_PASSPHRASE), false);
  assert.equal(body.innerHTML.includes(UI_PASSPHRASE), false);
  assert.equal(h.api.settingsV7RestoreUi.preview, null, 'preview is single-use client-side after an apply attempt');
  assert.equal(h.api.settingsV7RestoreUi.result.verdict, 'blocked');
  assert.ok(body.innerHTML.includes('data-v7restore-verdict="blocked"'));
  assert.ok(body.innerHTML.includes('Isolated restore result'));
  assert.ok(body.innerHTML.includes('123 ms'), 'recovery time is displayed');
  assert.ok(body.innerHTML.includes('intentional') && body.innerHTML.includes('unintended'), 'data loss is displayed');
  assert.ok(body.innerHTML.includes('restoreDrill/account_manifest_missing'), 'honest blocker code is displayed');
  assert.ok(body.innerHTML.includes('sourceBefore account evidence is required'), 'honest blocker message is displayed');
  assert.ok(body.innerHTML.includes('Account evidence: <strong>missing</strong>'));
  assert.ok(body.innerHTML.includes('restored runtime started'));
  assert.equal(body.innerHTML.includes('<script'), false);
  assert.equal(restore.filter((item) => item.pathname === '/api/v1/v7/restore/apply').length, 1, 'one explicit apply only');
  assert.equal(restore.filter((item) => item.pathname === '/api/v1/v7/restore/readiness').length, 1);
  assert.equal(restore.filter((item) => item.pathname === '/api/v1/v7/restore/preview').length, 1);
});

test('W575 UI refuses a failed preview without echo, sends nothing for a non-owner, and invalidates a preview when fields change', async () => {
  let mode = 'auth-failed';
  const serverCalls = [];
  const h = createHarness({
    onV7: ({ pathname, method, body, jsonResponse }) => {
      serverCalls.push({ pathname, method });
      if (pathname === '/api/v1/v7/restore/readiness') return jsonResponse({ error: 'server exploded with path /synthetic/secret', code: 'restore/internal-error' }, 500);
      if (pathname === '/api/v1/v7/restore/preview' && mode === 'auth-failed') {
        return jsonResponse({ error: 'the archive could not be authenticated with the supplied passphrase', code: 'ERR_BACKUP_AUTH_FAILED', blockers: [{ code: 'ERR_BACKUP_AUTH_FAILED', message: 'the archive could not be authenticated with the supplied passphrase' }] }, 400);
      }
      if (pathname === '/api/v1/v7/restore/preview' && mode === 'ok') return jsonResponse(previewPayload());
      return jsonResponse({ error: 'not configured', code: 'test/not-configured' }, 404);
    },
  });
  ensureElement(h, 'v3-settings-v7-data-body');
  h.api.settingsV7DataUi.loaded = true; h.api.settingsV7DataUi.loading = false; h.api.settingsV7DataUi.blocked = false;
  h.api.paintSettingsV7DataPanel();

  // A failed preview is shown as an error and never leaves a stale preview.
  h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: 'restore.archivePath' }, value: '/synthetic/a.shallenc' });
  h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: 'restore.targetDir' }, value: '/synthetic/t' });
  const pass = ensureElement(h, 'v3-v7restore-passphrase', 'input');
  pass.value = UI_PASSPHRASE;
  assert.equal(await h.api.previewV7Restore(), false);
  assert.ok(h.api.settingsV7RestoreUi.previewError.includes('could not be authenticated'));
  assert.equal(h.api.settingsV7RestoreUi.preview, null);
  assert.equal(pass.value, '', 'failed preview clears the passphrase');
  assert.equal(JSON.stringify(h.api.settingsV7RestoreUi).includes(UI_PASSPHRASE), false);
  assert.equal(JSON.stringify(h.api.settingsV7RestoreUi).includes('/synthetic/a.shallenc'), true, 'path is non-secret form state');
  // A failed readiness check is shown as an owner-safe error with no stale ready state.
  await h.api.checkV7RestoreReadiness();
  assert.equal(h.api.settingsV7RestoreUi.readiness, null);
  assert.ok(h.api.settingsV7RestoreUi.readinessError.includes('failed'));

  // Successful preview then editing archive path invalidates the client preview.
  mode = 'ok';
  pass.value = UI_PASSPHRASE;
  assert.equal(await h.api.previewV7Restore(), true);
  assert.ok(h.api.settingsV7RestoreUi.preview);
  h.api.handleSettingsV7DataFieldInput({ dataset: { v7dataField: 'restore.archivePath' }, value: '/synthetic/other.shallenc' });
  assert.equal(h.api.settingsV7RestoreUi.preview, null, 'editing the archive invalidates the preview digest');
  const confirm = ensureElement(h, 'v3-v7restore-confirm', 'input'); confirm.checked = true;
  pass.value = UI_PASSPHRASE;
  assert.equal(await h.api.applyV7Restore(), false, 'no preview → no apply request');
  assert.ok(h.api.settingsV7RestoreUi.actionError.includes('Preview the archive before applying'));
  assert.equal(pass.value, '');

  // A positively identified non-owner sends no request at all.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { isInstanceOwner: false };
  const callsBefore = serverCalls.length;
  assert.equal(await h.api.checkV7RestoreReadiness(), false);
  assert.equal(serverCalls.length, callsBefore, 'non-owner readiness sends nothing');
  assert.ok(h.api.settingsV7RestoreUi.actionError.toLowerCase().includes('owner'));
  assert.equal(await h.api.previewV7Restore(), false);
  assert.equal(serverCalls.length, callsBefore, 'non-owner preview sends nothing');
});

test('W575 UI static: destructive restore has no auto-submit form action and help/accessibility hooks exist; no restore fetch in load list', () => {
  assert.ok(SOURCE.includes('novalidate autocomplete="off" aria-label="Isolated restore from an encrypted full-database archive"'));
  assert.ok(SOURCE.includes('id="${V7_RESTORE_UI_IDS.form}"'));
  // No <form action> on the restore form and no automatic call from the V7 data loader.
  assert.equal(/<form[^>]*id="v3-v7restore-form"[^>]*action=/.test(SOURCE), false);
  const loader = SOURCE.slice(SOURCE.indexOf('async function loadSettingsV7Data'), SOURCE.indexOf('function refreshSettingsV7Data'));
  assert.equal(loader.includes('V7_RESTORE.'), false, 'loadSettingsV7Data never calls restore endpoints');
  assert.equal(loader.includes('checkV7RestoreReadiness'), false);
  assert.equal(loader.includes('previewV7Restore'), false);
  assert.equal(loader.includes('applyV7Restore'), false);
  // Never stores the passphrase in state.
  const stateSource = SOURCE.slice(SOURCE.indexOf('const settingsV7RestoreUi'), SOURCE.indexOf('function v7RestoreBusy'));
  assert.equal(stateSource.includes('passphrase'), false);
});
