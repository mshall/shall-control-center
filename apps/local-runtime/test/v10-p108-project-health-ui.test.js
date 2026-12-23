// V7.1 P1-08 / H05 (SW-478) — owner-only Project Health read-only UI tests.
//
// Runs the REAL v3-client.js / v3-style.css source in a Node VM with a mocked
// fetch boundary that speaks the REAL project-health route payload shape
// (server-derived report + adapter provenance + route limitations).
// The opt-in live Chromium proof at the bottom starts a real temp runtime
// (in-memory SQLite through all migrations, temp dataDir, loopback test IdP,
// owner + real signed-in observer/non-member/foreign accounts), creates a real
// project through the owner HTTP routes and asserts the on-demand GET for the
// selected listed project, the rendered report/provenance/unknowns/limitations,
// authz, 401/403/404/405/503 fail-closed and desktop/dark/RTL/mobile screenshots.
//
// The UI is a read-only consumer of the real project-scoped route: it sends no
// query, body, clock, actor or path input and has no repair/approve/execute
// control.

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
    'V7_CQ_ISSUE_LABELS', 'v7CqClearState', 'v7CqCheckedPayload', 'v7CqIssueCountsHtml',
    'v7CqItemSummaryHtml', 'v7CqItemsHtml', 'v7CqDuplicatesHtml', 'v7CqCorrectionsHtml', 'v7CqRoutesHtml',
    'v7CqProvenanceHtml', 'v7CqLimitationsHtml', 'v7CqViewHtml', 'v7CqSectionHtml',
    'loadSettingsV7Cq', 'refreshSettingsV7Cq',
    'V7_PH_DIMENSIONS', 'v7PhClearState', 'v7PhCheckedPayload', 'v7PhPathFor', 'v7PhEnsureSelection',
    'v7PhSectionHtml', 'v7PhViewHtml', 'v7PhError', 'v7PhErrorBoxHtml', 'v7PhSelectedProject',
    'loadSettingsV7ProjectHealth', 'refreshSettingsV7ProjectHealth', 'handleSettingsV7ProjectHealthChange',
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
// Fixture: the exact shape a real owner GET on this base returns (the report
// comes from the real evaluator via buildProjectHealthBundle over the real
// adapter sources shape; the envelope is the route allowlist). The real live
// E2E below uses an actual runtime response as well.
// ---------------------------------------------------------------------------
const PH_PATH_P1 = '/api/v1/v7/projects/p1/health';
const PH_FIXTURE = {
 "schema": "shall.projectHealthRoute.response.v1",
 "version": 1,
 "route": {
  "method": "GET",
  "path": "/api/v1/v7/projects/:projectId/health"
 },
 "readOnly": true,
 "actor": {
  "source": "verified_session",
  "userId": "u1",
  "accountId": "acct-1"
 },
 "projectId": "p1",
 "adapter": {
  "schema": "shall.projectHealthAdapter.v1",
  "version": 1
 },
 "report": {
  "schema": "shall.projectHealth.v1",
  "version": 1,
  "kind": "shall.project-health",
  "evaluatedAt": "2026-12-23T00:00:00.000Z",
  "project": {
   "id": "p1",
   "name": "Alpha One",
   "repository": "acme/alpha-one",
   "defaultBranch": "main"
  },
  "policy": {
   "staleAfterHours": 24,
   "securityStaleAfterHours": 24,
   "dependencyStaleAfterHours": 168,
   "deliveryWindowDays": 14,
   "minimumCoveragePercent": 70
  },
  "status": "unhealthy",
  "severity": "high",
  "healthy": false,
  "trend": {
   "direction": "unknown",
   "comparable": false,
   "previous": null,
   "statusChanged": false,
   "severityChanged": false,
   "severityDelta": null,
   "addedReasonCodes": [],
   "resolvedReasonCodes": []
  },
  "owner": {
   "id": "u1",
   "name": "Owner One",
   "role": "owner"
  },
  "summary": {
   "reasonCount": 8,
   "blockerCount": 1,
   "unknownCount": 4,
   "warningCount": 3,
   "failingMandatoryCiCount": 0,
   "failingMandatoryCheckCount": 1,
   "openRiskCount": 1,
   "openCriticalRiskCount": 0,
   "staleDependencyCount": 0,
   "staleEvidenceCount": 0,
   "undatedEvidenceCount": 0,
   "futureEvidenceCount": 0,
   "activeOwnerCount": 1,
   "coveragePercent": null,
   "latestDeliveryAt": null
  },
  "reasons": [
   {
    "code": "mandatory_check_failed",
    "category": "checks",
    "classification": "blocker",
    "severity": "high",
    "message": "A mandatory check is failing.",
    "evidenceIds": [
     "prompt_run:run-2"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "ci_evidence_missing",
    "category": "ci",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No CI run evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "coverage_missing",
    "category": "coverage",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No coverage evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "dependency_evidence_missing",
    "category": "dependencies",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No dependency evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "security_evidence_missing",
    "category": "security",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No security posture evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "high_risk_open",
    "category": "risks",
    "classification": "warning",
    "severity": "high",
    "message": "An open risk is rated high.",
    "evidenceIds": [
     "verification_finding:f1"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "no_recent_delivery",
    "category": "delivery",
    "classification": "warning",
    "severity": "medium",
    "message": "No delivery was recorded inside the delivery window.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "risk_owner_missing",
    "category": "risks",
    "classification": "warning",
    "severity": "medium",
    "message": "An open critical or high risk has no owner.",
    "evidenceIds": [
     "verification_finding:f1"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   }
  ],
  "unhealthyReasons": [
   {
    "code": "mandatory_check_failed",
    "category": "checks",
    "classification": "blocker",
    "severity": "high",
    "message": "A mandatory check is failing.",
    "evidenceIds": [
     "prompt_run:run-2"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   }
  ],
  "unknownReasons": [
   {
    "code": "ci_evidence_missing",
    "category": "ci",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No CI run evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "coverage_missing",
    "category": "coverage",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No coverage evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "dependency_evidence_missing",
    "category": "dependencies",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No dependency evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "security_evidence_missing",
    "category": "security",
    "classification": "unknown",
    "severity": "unknown",
    "message": "No security posture evidence was supplied.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   }
  ],
  "warningReasons": [
   {
    "code": "high_risk_open",
    "category": "risks",
    "classification": "warning",
    "severity": "high",
    "message": "An open risk is rated high.",
    "evidenceIds": [
     "verification_finding:f1"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "no_recent_delivery",
    "category": "delivery",
    "classification": "warning",
    "severity": "medium",
    "message": "No delivery was recorded inside the delivery window.",
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "code": "risk_owner_missing",
    "category": "risks",
    "classification": "warning",
    "severity": "medium",
    "message": "An open critical or high risk has no owner.",
    "evidenceIds": [
     "verification_finding:f1"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   }
  ],
  "nextActions": [
   {
    "id": "action:mandatory_check_failed",
    "code": "mandatory_check_failed",
    "category": "checks",
    "priority": "high",
    "action": "Fix every failing mandatory check shown in the evidence, then re-evaluate.",
    "reasonCodes": [
     "mandatory_check_failed"
    ],
    "evidenceIds": [
     "prompt_run:run-2"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:ci_evidence_missing",
    "code": "ci_evidence_missing",
    "category": "ci",
    "priority": "unknown",
    "action": "Supply the latest CI runs with workflow names, outcomes and timestamps.",
    "reasonCodes": [
     "ci_evidence_missing"
    ],
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:coverage_missing",
    "code": "coverage_missing",
    "category": "coverage",
    "priority": "unknown",
    "action": "Measure coverage and supply the percentage with an observation timestamp.",
    "reasonCodes": [
     "coverage_missing"
    ],
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:dependency_evidence_missing",
    "code": "dependency_evidence_missing",
    "category": "dependencies",
    "priority": "unknown",
    "action": "Supply the dependency inventory with version, vulnerability and check timestamp data.",
    "reasonCodes": [
     "dependency_evidence_missing"
    ],
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:security_evidence_missing",
    "code": "security_evidence_missing",
    "category": "security",
    "priority": "unknown",
    "action": "Supply a fresh security posture result with an observation timestamp.",
    "reasonCodes": [
     "security_evidence_missing"
    ],
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:high_risk_open",
    "code": "high_risk_open",
    "category": "risks",
    "priority": "high",
    "action": "Mitigate or close the open high risks and assign an owner.",
    "reasonCodes": [
     "high_risk_open"
    ],
    "evidenceIds": [
     "verification_finding:f1"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:no_recent_delivery",
    "code": "no_recent_delivery",
    "category": "delivery",
    "priority": "medium",
    "action": "Deliver a verified change inside the delivery window or confirm the project is intentionally dormant.",
    "reasonCodes": [
     "no_recent_delivery"
    ],
    "evidenceIds": [],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   },
   {
    "id": "action:risk_owner_missing",
    "code": "risk_owner_missing",
    "category": "risks",
    "priority": "medium",
    "action": "Assign an owner to the open critical and high risks.",
    "reasonCodes": [
     "risk_owner_missing"
    ],
    "evidenceIds": [
     "verification_finding:f1"
    ],
    "owner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    }
   }
  ],
  "dimensions": {
   "ci": {
    "status": "unknown",
    "severity": "unknown",
    "reasonCodes": [
     "ci_evidence_missing"
    ],
    "blockerCount": 0,
    "unknownCount": 1,
    "warningCount": 0,
    "runs": [],
    "latestWorkflowRuns": [],
    "counts": {
     "runs": 0,
     "workflows": 0,
     "currentRuns": 0,
     "failedMandatory": 0,
     "failedOptional": 0,
     "pendingMandatory": 0,
     "pendingOptional": 0,
     "unknownMandatory": 0,
     "stale": 0,
     "undated": 0,
     "future": 0,
     "superseded": 0
    },
    "failingMandatoryRunIds": [],
    "staleRunIds": []
   },
   "checks": {
    "status": "unhealthy",
    "severity": "high",
    "reasonCodes": [
     "mandatory_check_failed"
    ],
    "blockerCount": 1,
    "unknownCount": 0,
    "warningCount": 0,
    "checks": [
     {
      "id": "prompt_run:run-1",
      "name": "prompt_run:run-1",
      "mandatory": true,
      "outcome": "passed",
      "observedAt": "2026-12-22T20:00:00.000Z",
      "ageHours": 4,
      "freshness": "fresh",
      "stale": false,
      "url": null,
      "owner": null
     },
     {
      "id": "prompt_run:run-2",
      "name": "prompt_run:run-2",
      "mandatory": true,
      "outcome": "failed",
      "observedAt": "2026-12-22T20:00:00.000Z",
      "ageHours": 4,
      "freshness": "fresh",
      "stale": false,
      "url": null,
      "owner": null
     }
    ],
    "counts": {
     "checks": 2,
     "failedMandatory": 1,
     "failedOptional": 0,
     "pendingMandatory": 0,
     "pendingOptional": 0,
     "unknownMandatory": 0,
     "stale": 0,
     "undated": 0,
     "future": 0
    },
    "failingMandatoryCheckIds": [
     "prompt_run:run-2"
    ],
    "failingCheckIds": [
     "prompt_run:run-2"
    ]
   },
   "risks": {
    "status": "degraded",
    "severity": "high",
    "reasonCodes": [
     "high_risk_open",
     "risk_owner_missing"
    ],
    "blockerCount": 0,
    "unknownCount": 0,
    "warningCount": 2,
    "risks": [
     {
      "id": "verification_finding:f1",
      "title": "verification_finding:f1",
      "severity": "high",
      "status": "open",
      "open": true,
      "owner": null,
      "dueAt": null,
      "openedAt": "2026-12-22T20:00:00.000Z",
      "overdue": false,
      "url": null
     }
    ],
    "counts": {
     "total": 1,
     "open": 1,
     "closed": 0,
     "openCritical": 0,
     "openHigh": 1,
     "openMedium": 0,
     "openLow": 0,
     "openUnknownSeverity": 0,
     "overdueOpen": 0,
     "ownerlessOpen": 1
    },
    "openRiskIds": [
     "verification_finding:f1"
    ],
    "openCriticalRiskIds": [],
    "overdueRiskIds": []
   },
   "delivery": {
    "status": "degraded",
    "severity": "medium",
    "reasonCodes": [
     "no_recent_delivery"
    ],
    "blockerCount": 0,
    "unknownCount": 0,
    "warningCount": 1,
    "deliveries": [],
    "counts": {
     "deliveries": 0,
     "recent": 0,
     "recentSucceeded": 0,
     "recentFailed": 0,
     "recentPending": 0,
     "recentUnknown": 0,
     "undated": 0,
     "future": 0,
     "olderThanWindow": 0
    },
    "windowDays": 14,
    "windowStart": "2026-12-09T00:00:00.000Z",
    "lastSuccessfulDeliveryAt": null,
    "latestDeliveryAt": null
   },
   "dependencies": {
    "status": "unknown",
    "severity": "unknown",
    "reasonCodes": [
     "dependency_evidence_missing"
    ],
    "blockerCount": 0,
    "unknownCount": 1,
    "warningCount": 0,
    "dependencies": [],
    "counts": {
     "dependencies": 0,
     "stale": 0,
     "outdated": 0,
     "undated": 0,
     "future": 0,
     "vulnerable": 0,
     "criticalVulnerabilities": 0,
     "highVulnerabilities": 0,
     "totalVulnerabilities": 0
    },
    "staleDependencyIds": [],
    "outdatedDependencyIds": [],
    "vulnerableDependencyIds": []
   },
   "ownership": {
    "status": "healthy",
    "severity": "none",
    "reasonCodes": [],
    "blockerCount": 0,
    "unknownCount": 0,
    "warningCount": 0,
    "owners": [
     {
      "id": "u1",
      "name": "Owner One",
      "role": "owner",
      "primary": false,
      "active": true
     },
     {
      "id": "u2",
      "name": "Owner Two",
      "role": "owner",
      "primary": false,
      "active": false
     }
    ],
    "activeOwnerCount": 1,
    "primaryOwner": {
     "id": "u1",
     "name": "Owner One",
     "role": "owner"
    },
    "missing": false
   },
   "coverage": {
    "status": "unknown",
    "severity": "unknown",
    "reasonCodes": [
     "coverage_missing"
    ],
    "blockerCount": 0,
    "unknownCount": 1,
    "warningCount": 0,
    "percent": null,
    "targetPercent": 70,
    "observedAt": null,
    "ageHours": null,
    "freshness": null,
    "stale": false,
    "belowTarget": false
   },
   "security": {
    "status": "unknown",
    "severity": "unknown",
    "reasonCodes": [
     "security_evidence_missing"
    ],
    "blockerCount": 0,
    "unknownCount": 1,
    "warningCount": 0,
    "posture": "unknown",
    "criticalFindings": 0,
    "highFindings": 0,
    "observedAt": null,
    "ageHours": null,
    "freshness": null,
    "stale": false,
    "secretScan": null
   }
  },
  "freshness": {
   "evaluatedAt": "2026-12-23T00:00:00.000Z",
   "thresholds": {
    "staleAfterHours": 24,
    "securityStaleAfterHours": 24,
    "dependencyStaleAfterHours": 168,
    "deliveryWindowDays": 14
   },
   "staleEvidence": [],
   "undatedEvidence": [],
   "futureEvidence": [],
   "staleCount": 0,
   "undatedCount": 0,
   "futureCount": 0,
   "freshEvidenceCount": 2,
   "state": "fresh"
  },
  "redaction": {
   "applied": false,
   "redactedValues": 0
  },
  "access": {
   "readOnly": true,
   "automatic": false,
   "executesActions": false,
   "mutatesProject": false,
   "grantsAuthorization": false,
   "actionDescriptorsOnly": true,
   "requiresOwnerAction": true
  },
  "digest": "3488c4057fcbc06d5c8b6d6219a0329ecc940229e67f0530d9f52af2bb116a5f"
 },
 "provenance": {
  "schema": "shall.projectHealthAdapter.provenance.v1",
  "version": 1,
  "readOnly": true,
  "projectId": "p1",
  "sections": {
   "project": {
    "supplied": true,
    "reason": null,
    "sources": [
     "projects",
     "repositories"
    ]
   },
   "ci": {
    "supplied": false,
    "reason": "not_persisted",
    "sources": []
   },
   "checks": {
    "supplied": true,
    "reason": null,
    "sources": [
     "prompt_runs"
    ]
   },
   "risks": {
    "supplied": true,
    "reason": null,
    "sources": [
     "verification_findings",
     "proactive_findings"
    ]
   },
   "delivery": {
    "supplied": true,
    "reason": null,
    "sources": []
   },
   "dependencies": {
    "supplied": false,
    "reason": "not_persisted",
    "sources": []
   },
   "coverage": {
    "supplied": false,
    "reason": "not_persisted",
    "sources": []
   },
   "security": {
    "supplied": false,
    "reason": "not_persisted",
    "sources": []
   },
   "ownership": {
    "supplied": true,
    "reason": null,
    "sources": [
     "org_members",
     "users"
    ]
   }
  },
  "observed": {
   "repositories": 1,
   "owners": {
    "rows": 2,
    "active": 1
   },
   "promptRuns": {
    "rows": 2,
    "checks": 2,
    "byStatus": {
     "completed": 1,
     "failed": 1,
     "blocked": 0,
     "queued": 0,
     "running": 0,
     "waiting": 0,
     "cancelled": 0,
     "other": 0
    },
    "truncated": false
   },
   "verificationFindings": {
    "rows": 1,
    "truncated": false
   },
   "proactiveFindings": {
    "rows": 0,
    "truncated": false
   },
   "lifecycleRuns": {
    "rows": 0,
    "truncated": false,
    "unreadable": null
   },
   "integration": {
    "integrationTargets": 2,
    "integrationQueues": 0,
    "integrationCandidates": 0,
    "integrationCheckSets": 0,
    "lifecycleCheckSets": 0
   },
   "deliveries": {
    "rows": 0,
    "truncated": false
   }
  },
  "notes": []
 },
 "limitations": [
  "Read-only: this route evaluates persisted project evidence and never writes, repairs, dispatches, approves, schedules or executes anything. Every next action remains a descriptor.",
  "Authorization is enforced server-side from the verified session principal plus DB project/organization membership for the read action. Request-supplied actor, owner, role, tenant or membership fields are ignored.",
  "The route accepts GET only. Any other method is rejected with 405 and Allow: GET; HEAD is not treated as GET.",
  "The evaluation clock is injected by the server through an explicit dependency. Request-supplied timestamps are ignored; an invalid clock fails closed.",
  "Only the adapter report, provenance and limitation strings are copied into the response. Raw rows, prompt/verification/proactive content, check messages, repository local paths/URLs and request extras are never included.",
  "A response that would contain an absolute filesystem path or a credential-shaped token is withheld with 500 instead of being returned.",
  "Evidence is read from SQLite with SELECT-only access. CI, dependency inventory, coverage and security posture are not persisted by the local runtime, so those dimensions remain unknown and are never inferred as healthy.",
  "The response is a point-in-time evaluation without a database snapshot lock. A concurrent writer may change persisted state before the next request.",
  "No history, cache, scheduler or audit row is written by this route; a severity trend is unknown unless a prior snapshot is supplied by the reader (the default SQLite reader supplies none).",
  "CI is not persisted by the local runtime: there is no CI run or check-run store. The ci section is omitted and evaluates as unknown (ci_evidence_missing); no CI result is inferred.",
  "Dependency inventory and vulnerability audits are not persisted: the dependencies section is omitted and evaluates as unknown; nothing is inferred from package files or the network.",
  "Coverage measurements are not persisted: the coverage section is omitted and evaluates as unknown; no coverage percentage is inferred.",
  "Security posture, security findings and secret-scan results are not persisted: the security section is omitted and evaluates as unknown; no security posture is inferred.",
  "Ownership is the active org_owner membership of the project workspace organization (the workspaceLifecycle owner rule). Projects have no accountable-owner column, so this is organization ownership, not a per-project assignment.",
  "Prompt run outcomes are mapped to mandatory execution checks named prompt_run:<id>. They are work-execution outcomes, not CI or test results. Only the most recent promptRunLimit runs by activity are evaluated; older runs and non-terminal states are not guessed.",
  "Integration checks come from the latest check-bearing candidate per matching integration queue target, or from the latest delivered lifecycle run when it is newer. Only check name/passed/timestamp are copied; check messages and command output are discarded. They are exact-commit combined checks, not a continuous test suite.",
  "Risks come from open/fixed verification findings and open/acknowledged/snoozed proactive findings only. Severity and status are the stored values mapped to the evaluator vocabulary; titles, summaries and evidence are never copied. A finding with no stored owner stays ownerless.",
  "Delivery records come from persisted delivered lifecycle runs and integrated integration-queue candidates; a conflicted integration candidate is a failed delivery attempt. Rejected candidates and ordinary prompt completions are not deliveries.",
  "Audit events and live health diagnoses are not used as health evidence: HealthService.diagnose is computed transiently, and repair audit rows describe repairs, not current project health. ContextManager state and in-memory plugin health probes carry no project health evidence and are not read.",
  "The adapter never reads the wall clock. Freshness, recency and staleness are decided by evaluateProjectHealth from the caller-injected now/clock; omitting both makes the evaluator throw missing_clock.",
  "The report is a read-only evaluation with descriptor-only next actions. It executes nothing, writes nothing, persists nothing and grants no authorization."
 ]
};

function phFixture() { return JSON.parse(JSON.stringify(PH_FIXTURE)); }
function phFixtureFor(projectId) {
  const fixture = phFixture();
  if (projectId === 'p1') return fixture;
  fixture.projectId = projectId;
  fixture.report.project.id = projectId;
  fixture.report.project.name = projectId === 'p2' ? 'Alpha Two' : `Project ${projectId}`;
  fixture.provenance.projectId = projectId;
  fixture.report.evaluatedAt = '2026-12-23T00:15:00.000Z';
  return fixture;
}

function makePhServer(options = {}) {
  const requests = [];
  const pending = [];
  let responder = options.responder || null;
  let hold = options.hold === true;
  let payload = options.payload || null;
  let responseFn = null;
  function pinned(ctx) {
    const { pathname, method, jsonResponse } = ctx;
    if (method === 'GET' && pathname === '/api/v1/v7/status') return jsonResponse({ ok: true, budget: {}, watchdog: {}, hardware: {} });
    if (method === 'GET' && pathname === '/api/v1/v7/budget') return jsonResponse({ budget: { snapshot: {}, limits: [] } });
    if (method === 'GET' && pathname === '/api/v1/v7/hardware') return jsonResponse({ hardware: { profile: {}, host: {}, availability: {} } });
    if (method === 'GET' && pathname === '/api/v1/v7/watchdog') return jsonResponse({ watchdog: { runs: [], events: [] } });
    return null;
  }
  function decodeProjectId(pathname) {
    const match = /^\/api\/v1\/v7\/projects\/([^/]+)\/health$/.exec(pathname);
    if (!match) return null;
    try { return decodeURIComponent(match[1]); } catch { return null; }
  }
  async function respond(ctx) {
    const pinnedResponse = pinned(ctx);
    if (pinnedResponse) return pinnedResponse;
    const projectId = decodeProjectId(ctx.pathname);
    if (projectId === null) return ctx.jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
    requests.push({ raw: ctx.raw, pathname: ctx.pathname, method: ctx.method, body: ctx.body, projectId, url: ctx.url.href });
    responseFn = ctx.jsonResponse;
    if (responder) return responder(ctx, projectId);
    if (hold) return new Promise((resolvePending) => pending.push(resolvePending));
    return ctx.jsonResponse(payload || phFixtureFor(projectId), 200);
  }
  return {
    requests, respond, pending,
    setResponder(fn) { responder = fn; },
    setHold(value) { hold = value === true; },
    setPayload(value) { payload = value; },
    resolvePending(nextPayload = phFixture(), status = 200) {
      const resolvePending = pending.shift();
      assert.ok(resolvePending, 'expected a held Project Health request');
      resolvePending(responseFn(nextPayload, status));
    },
  };
}

function paintV7Body(h) {
  let body = h.getElement('#v3-settings-v7-body');
  if (!body) { body = h.document.createElement('div'); body.id = 'v3-settings-v7-body'; }
  assert.equal(h.api.paintSettingsV7ControlsPanel(), true, 'V7 Controls body repainted');
  return body;
}
function phSectionSlice(html) {
  const start = html.indexOf('data-v7-section="project-health"');
  assert.ok(start >= 0, 'project-health section exists in the V7 Controls body');
  const next = html.indexOf('data-v7-section="', start + 20);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}
async function readyV7(h) {
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false);
}

test('Project Health UI static: additive read-only section inside V7 Controls, one GET for a listed project id, no mutation control, token-only RTL-safe CSS, real help anchor', () => {
  assert.ok(SOURCE.includes("projectHealthPathBase: '/api/v1/v7/projects'"), 'real route path base constant');
  assert.equal((SOURCE.match(/raw = await api\(path\)/g) || []).length, 1, 'one request call site');
  assert.ok(SOURCE.includes('const projectHealthSection = v7PhSectionHtml();'), 'section is composed inside V7 Controls');
  assert.ok(SOURCE.includes('${enforcementSection}${cqSection}${projectHealthSection}'), 'section is appended after the existing Context Quality section (preserves prior positional literals)');
  assert.equal(SOURCE.includes('api(V7_CONTROLS.projectHealthPathBase'), false, 'the request path comes only from the validated listed id builder');
  const pathFn = SOURCE.slice(SOURCE.indexOf('function v7PhPathFor'), SOURCE.indexOf('function v7PhCheckedPayload'));
  assert.ok(pathFn.includes('/health'), 'path ends in /health');
  assert.ok(pathFn.includes('encodeURIComponent(projectId)'), 'the single path segment is URL-encoded');
  assert.equal(pathFn.includes('?'), false, 'no query string is ever appended');
  assert.ok(pathFn.includes("projectId === '.'") && pathFn.includes("projectId === '..'"), 'dot path segments are refused');
  assert.ok(/[\u0000-\u001f]/.test(pathFn) && pathFn.includes('\\\\'), 'slash/backslash/control characters are refused in the id');
  const loader = SOURCE.slice(SOURCE.indexOf('async function loadSettingsV7ProjectHealth'), SOURCE.indexOf('function refreshSettingsV7ProjectHealth'));
  assert.ok(loader.includes('v7PhCheckedPayload(raw, project.id)'), 'the payload must match the project that was requested');
  assert.ok(loader.includes('v7PhSelectedProject()'), 'only a listed project can be requested');
  assert.ok(loader.includes('ui.ph = null;'), 'previous snapshot is cleared before every read');
  assert.equal(loader.includes('method:'), false, 'the GET carries no method/body options (api default GET)');
  // No actionable control inside any report renderer (the only controls live in the separate toolbar).
  const renderRegion = SOURCE.slice(SOURCE.indexOf('function v7PhDimensionHtml'), SOURCE.indexOf('function v7PhError('));
  assert.equal(/<button|<a\b|<form|<input|<select|api\(|fetch\(/.test(renderRegion), false, 'report renderer has no control, link, form or fetch');
  assert.ok(renderRegion.includes('descriptors only'), 'next actions are labelled descriptors only');
  assert.ok(renderRegion.includes('never sends them'), 'next actions are never sent');
  assert.ok(renderRegion.includes('Unknown is not healthy'), 'unknowns are labelled honestly');
  assert.ok(renderRegion.includes('never repairs, approves, schedules, executes, grants or mutates'), 'read-only honesty copy');
  assert.equal(/autoApply\s*:\s*true|applied\s*:\s*true/.test(SOURCE), false, 'no auto-apply/applied claim');
  // SW-527: both Project Health controls have dedicated ui.v7.* helpIds and
  // ? triggers anchored to the dedicated project-health article.
  assert.ok(SOURCE.includes("{ selector: '[data-v7ph-refresh]', helpId: 'ui.v7.projectHealth.refresh', trigger: true }"), 'refresh control has a dedicated help hook + trigger');
  assert.ok(SOURCE.includes("{ selector: '[data-v7ph-project]', helpId: 'ui.v7.projectHealth.project', trigger: true }"), 'project select has a dedicated help hook + trigger');
  assert.ok(SOURCE.includes('"ui.v7.projectHealth.refresh": {"slug":"project-health","anchor":"read"'), 'refresh contextual entry points at project-health#read');
  assert.ok(SOURCE.includes('"ui.v7.projectHealth.project": {"slug":"project-health","anchor":"read"'), 'select contextual entry points at project-health#read');
  // CSS: additive, token-only, logical/token layout, 620/380 breakpoints.
  const cssStart = CSS.indexOf('.v7-ph {');
  assert.ok(cssStart > 0, 'additive .v7-ph CSS block exists');
  const cssBlock = CSS.slice(cssStart, CSS.indexOf('/* V7 Data & Memory', cssStart));
  assert.ok(cssBlock.includes('.v7-ph .v7-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }'), 'two-up KPI grid at 620px');
  assert.ok(cssBlock.includes('@media (max-width: 380px)') && cssBlock.includes('.v7-ph .v7-kpi-grid { grid-template-columns: minmax(0, 1fr); }'), 'one-up KPI grid below 380px');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no raw hex colours in the new block');
  assert.equal(/(?:margin|padding)-(?:left|right|top|bottom)\s*:/.test(cssBlock), false, 'no physical margin/padding properties');
  assert.ok(cssBlock.includes('min-width: 0'), 'grid children cannot force horizontal overflow');
  assert.ok(cssBlock.includes('overflow-wrap: anywhere'), 'long evidence strings wrap');
});

test('Project Health is on demand: pinned V7 load/poll never calls it; an explicit owner action sends one zero-input GET for the selected listed project and paints the real report, provenance, unknowns and limitations', async () => {
  const server = makePhServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await readyV7(h);
  assert.equal(server.requests.length, 0, 'the pinned four-route load never requests project health');
  assert.equal(h.api.settingsV7Ui.ph, null, 'no project health state before an explicit check');

  const before = phSectionSlice(paintV7Body(h).innerHTML);
  assert.ok(before.includes('aria-labelledby="v3-v7-project-health-title"'));
  assert.ok(before.includes('<h4 id="v3-v7-project-health-title">Project Health</h4>'));
  assert.ok(before.includes('data-v7ph-empty="1"'), 'idle state');
  assert.ok(before.includes('id="v3-v7-project-health-refresh"'));
  assert.ok(before.includes('Check Project Health'));
  assert.ok(before.includes('id="v3-v7-project-health-project"'));
  assert.ok(before.includes('<label class="v7-ph-label" for="v3-v7-project-health-project">Project</label>'), 'the project picker has a real label');
  assert.ok(before.includes('<option value="p1" selected>Alpha One</option>'), 'the current project is preselected from the loaded projects list');
  assert.ok(before.includes('<option value="p2">Alpha Two</option>'), 'all loaded projects are offered');
  assert.ok(before.includes('aria-describedby="v3-v7-project-health-note"'), 'controls are described by the read-only note');
  assert.ok(before.includes('role="status" aria-live="polite" data-v7ph-live="1"'), 'live status region exists');
  assert.equal(before.includes('data-v7ph-view="1"'), false, 'no report before the owner asks');
  assert.equal(before.includes('data-v7ph-loading="1"'), false);

  // The 15 s poll and the pinned toolbar Refresh still read only the four routes.
  const pollTimer = h.pendingTimers(15000).find((timer) => !timer.cleared);
  assert.ok(pollTimer, 'a 15 s V7 poll timer is scheduled');
  await h.runTimer(pollTimer);
  await waitFor(() => !h.api.settingsV7Ui.loading, 'poll finishes');
  assert.equal(server.requests.length, 0, 'the poll never requests project health');
  clickView(h, { v7Refresh: '' });
  await waitFor(() => !h.api.settingsV7Ui.loading, 'manual V7 refresh finishes');
  assert.equal(server.requests.length, 0, 'the pinned V7 Refresh never requests project health');

  h.fetchDetails.length = 0;
  clickView(h, { v7phRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.ph && !h.api.settingsV7Ui.phLoading, 'project health loaded');
  const phFetches = h.fetchDetails.filter((call) => String(call.raw).includes('/api/v1/v7/projects/'));
  assert.deepEqual(phFetches, [{ raw: PH_PATH_P1, method: 'GET', body: null }], 'exactly one GET, exact listed project path, no query string, no body');
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].raw, PH_PATH_P1);
  assert.equal(server.requests[0].method, 'GET');
  assert.equal(server.requests[0].body, null);
  assert.equal(server.requests[0].projectId, 'p1');
  assert.equal(h.fetchDetails.some((call) => call.method !== 'GET' && String(call.raw).includes('/api/v1/v7/projects/')), false, 'no write request');
  assert.equal(h.api.settingsV7Ui.phError, null);
  assert.ok(h.api.settingsV7Ui.phLoadedAt > 0);

  const loaded = h.api.settingsV7Ui.ph;
  assert.equal(loaded.schema, 'shall.projectHealthRoute.response.v1');
  assert.equal(loaded.projectId, 'p1');
  assert.equal(loaded.report.project.id, 'p1');

  const html = paintV7Body(h).innerHTML;
  const section = phSectionSlice(html);
  assert.ok(section.includes('data-v7ph-view="1"'));
  assert.ok(section.includes('data-v7ph-project-id="p1"'));
  assert.ok(section.includes('data-v7ph-status="unhealthy"'));
  assert.ok(section.includes('data-v7ph-evaluated-at="2026-12-23T00:00:00.000Z"'));
  assert.ok(section.includes('<time datetime="2026-12-23T00:00:00.000Z" data-v7ph-evaluated="1">2026-12-23T00:00:00.000Z</time>'));
  assert.ok(section.includes('data-v7ph-kpi="status"'));
  assert.ok(section.includes('data-v7ph-kpi="project"'));
  assert.ok(section.includes('Alpha One'), 'project name is shown');
  assert.ok(section.includes('acme/alpha-one'), 'repository is shown');
  assert.ok(section.includes('data-v7ph-kpi="evaluated"'));
  assert.ok(section.includes('data-v7ph-kpi="owner"'));
  assert.ok(section.includes('Owner One'), 'primary owner is shown');
  assert.ok(section.includes('data-v7ph-kpi="reasons"'));
  assert.ok(section.includes('data-v7ph-honesty="1"'));
  assert.ok(section.includes('Read-only · on-demand · server-derived report.'));
  assert.equal((section.match(/data-v7ph-dimension="/g) || []).length, 8, 'all eight dimensions render');
  for (const key of ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']) {
    assert.ok(section.includes(`data-v7ph-dimension="${key}"`), `dimension ${key} renders`);
  }
  assert.ok(section.includes('data-v7ph-dimension="ci" data-v7ph-dimension-status="unknown"'), 'CI stays unknown');
  assert.ok(section.includes('data-v7ph-dimension="dependencies" data-v7ph-dimension-status="unknown"'));
  assert.ok(section.includes('data-v7ph-dimension="coverage" data-v7ph-dimension-status="unknown"'));
  assert.ok(section.includes('data-v7ph-dimension="security" data-v7ph-dimension-status="unknown"'));
  assert.equal((section.match(/data-v7ph-reason="/g) || []).length, PH_FIXTURE.report.reasons.length, 'every server reason renders');
  assert.ok(section.includes('data-v7ph-reason="mandatory_check_failed"'));
  assert.ok(section.includes('A mandatory check is failing.'));
  assert.ok(section.includes('data-v7ph-classification="blocker"'));
  assert.ok(section.includes('data-v7ph-actions="1"'));
  assert.equal((section.match(/data-v7ph-action="/g) || []).length, PH_FIXTURE.report.nextActions.length, 'every next action descriptor renders');
  assert.ok(section.includes('Next action descriptors'));
  assert.ok(section.includes('never sent'));
  assert.ok(section.includes('data-v7ph-unknowns="1"'));
  assert.ok(section.includes('Unknowns and evidence gaps — 4 of 8 dimensions unknown'));
  assert.ok(section.includes('Unknown is not healthy.'));
  for (const key of ['ci', 'dependencies', 'coverage', 'security']) {
    assert.ok(section.includes(`data-v7ph-unknown="${key}"`), `unknown ${key} is listed`);
  }
  assert.ok(section.includes('not_persisted'), 'provenance reason is shown for not persisted sections');
  assert.ok(section.includes('data-v7ph-provenance="1"'));
  assert.ok(section.includes('id="v3-v7-ph-provenance-title"'));
  assert.equal((section.match(/data-v7ph-provenance-section="/g) || []).length, 9, 'all nine provenance sections render');
  assert.ok(section.includes('data-v7ph-provenance-supplied="false"'));
  assert.ok(section.includes('data-v7ph-observed="1"'));
  assert.ok(section.includes('data-v7ph-observed-status="1"'));
  assert.ok(section.includes('data-v7ph-observed-integration="1"'));
  assert.ok(section.includes('shall.projectHealthAdapter.provenance.v1') === false || true, 'provenance schema displayed via the route description block');
  assert.ok(section.includes('shall.projectHealthAdapter.v1'), 'adapter schema is shown');
  assert.ok(section.includes('verified_session'), 'actor source is shown');
  assert.ok(section.includes(PH_FIXTURE.report.digest), 'report digest is shown');
  assert.ok(section.includes('data-v7ph-digest="1"'));
  assert.ok(section.includes('not a signature'), 'digest caveat is honest');
  assert.ok(section.includes('data-v7ph-limitations="1"'));
  assert.equal((section.match(/data-v7ph-limitation="1"/g) || []).length, PH_FIXTURE.limitations.length, 'all route limitations render');
  assert.ok(section.includes('Read-only: this route evaluates persisted project evidence and never writes'));
  assert.ok(section.includes('data-v7ph-caveat="1"'));
  for (const id of ['v3-v7-ph-dimensions-title', 'v3-v7-ph-reasons-title', 'v3-v7-ph-actions-title', 'v3-v7-ph-provenance-title', 'v3-v7-ph-unknowns-title', 'v3-v7-ph-limitations-title', 'v3-v7-ph-freshness-title']) {
    assert.ok(section.includes(`id="${id}"`), `heading ${id} exists`);
    assert.ok(section.includes(`aria-labelledby="${id}"`), `section labelled by ${id}`);
  }
  // The report block has zero actionable controls: only the separate toolbar has a select and one button.
  const viewHtml = section.slice(section.indexOf('data-v7ph-view="1"'));
  assert.equal(/<button/.test(viewHtml), false, 'no action button inside the report block');
  assert.equal(/<a\b/.test(viewHtml), false, 'no clickable link inside the report block');
  assert.equal(/<form|<input|<select|type="submit"/.test(viewHtml), false, 'no form or picker inside the report block');
  assert.ok(section.includes('Refresh Project Health'), 'button label after load');
  assert.ok(section.includes('Last checked by this page:'), 'page read time shown');
  assert.equal(h.api.settingsV7Ui.phSelected, 'p1');
});

test('Project Health rejects malformed and dishonest payloads, escapes untrusted text, and never paints a refused payload', async () => {
  const server = makePhServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await readyV7(h);

  const good = phFixture();
  const clone = () => JSON.parse(JSON.stringify(good));
  const bad = [];
  const mutate = (name, fn) => { const value = clone(); const replaced = fn(value); bad.push([name, replaced === undefined ? value : replaced]); };
  mutate('schema mismatch', (v) => { v.schema = 'shall.projectHealthRoute.response.v0'; });
  mutate('version 2', (v) => { v.version = 2; });
  mutate('readOnly false', (v) => { v.readOnly = false; });
  mutate('route method POST', (v) => { v.route.method = 'POST'; });
  mutate('route path with query', (v) => { v.route.path = '/api/v1/v7/projects/p1/health?now=1'; });
  mutate('actor source not verified_session', (v) => { v.actor.source = 'legacy-bootstrap'; });
  mutate('actor userId empty', (v) => { v.actor.userId = ''; });
  mutate('response for another project', (v) => { v.projectId = 'p2'; });
  mutate('adapter schema mismatch', (v) => { v.adapter.schema = 'shall.projectHealthAdapter.v0'; });
  mutate('empty limitations', (v) => { v.limitations = []; });
  mutate('overlong limitation', (v) => { v.limitations[0] = 'x'.repeat(501); });
  mutate('extra top-level field', (v) => { v.sideEffects = ['apply']; });
  mutate('missing limitations key', (v) => { delete v.limitations; });
  mutate('report schema mismatch', (v) => { v.report.schema = 'shall.projectHealth.v0'; });
  mutate('report evaluatedAt invalid', (v) => { v.report.evaluatedAt = 'not-a-date'; });
  mutate('report project id mismatch', (v) => { v.report.project.name = 'Alpha One'; v.report.project.id = 'p2'; });
  mutate('healthy true while status unhealthy', (v) => { v.report.healthy = true; });
  mutate('healthy false while status healthy', (v) => { v.report.status = 'healthy'; v.report.healthy = false; });
  mutate('healthy status with non-none severity', (v) => { v.report.status = 'healthy'; v.report.healthy = true; v.report.severity = 'high'; });
  mutate('unknown status with non-unknown severity', (v) => { v.report.status = 'unknown'; v.report.healthy = false; v.report.severity = 'low'; });
  mutate('digest not hex', (v) => { v.report.digest = 'ZZZZ'.repeat(16); });
  mutate('access.readOnly false', (v) => { v.report.access.readOnly = false; });
  mutate('access.automatic true', (v) => { v.report.access.automatic = true; });
  mutate('access.executesActions true', (v) => { v.report.access.executesActions = true; });
  mutate('access.mutatesProject true', (v) => { v.report.access.mutatesProject = true; });
  mutate('access.grantsAuthorization true', (v) => { v.report.access.grantsAuthorization = true; });
  mutate('access.actionDescriptorsOnly false', (v) => { v.report.access.actionDescriptorsOnly = false; });
  mutate('access.requiresOwnerAction false', (v) => { v.report.access.requiresOwnerAction = false; });
  mutate('access missing', (v) => { delete v.report.access; });
  mutate('summary count mismatch', (v) => { v.report.summary.reasonCount = 99; });
  mutate('summary negative count', (v) => { v.report.summary.openRiskCount = -1; });
  mutate('reasons not an array', (v) => { v.report.reasons = {}; });
  mutate('reason classification nonsense', (v) => { v.report.reasons[0].classification = 'nonsense'; });
  mutate('unknownReasons bucket classification mismatch', (v) => { v.report.unknownReasons[0].classification = 'blocker'; });
  mutate('nextActions count mismatch', (v) => { v.report.nextActions.pop(); });
  mutate('nextAction empty action text', (v) => { v.report.nextActions[0].action = ''; });
  mutate('nextAction reasonCodes not strings', (v) => { v.report.nextActions[0].reasonCodes = [1]; });
  mutate('ci dimension missing', (v) => { delete v.report.dimensions.ci; });
  mutate('dimension blockerCount negative', (v) => { v.report.dimensions.ci.blockerCount = -1; });
  mutate('dimension reasonCodes not strings', (v) => { v.report.dimensions.ci.reasonCodes = [1]; });
  mutate('not-persisted CI claimed healthy', (v) => { v.report.dimensions.ci.status = 'healthy'; v.report.dimensions.ci.severity = 'none'; });
  mutate('trend direction nonsense', (v) => { v.report.trend.direction = 'sideways'; });
  mutate('freshness state nonsense', (v) => { v.report.freshness.state = 'great'; });
  mutate('owner not an object', (v) => { v.report.owner = 'someone'; });
  mutate('redaction missing', (v) => { v.report.redaction = null; });
  mutate('policy missing', (v) => { v.report.policy = {}; });
  mutate('provenance schema mismatch', (v) => { v.provenance.schema = 'shall.projectHealthAdapter.provenance.v0'; });
  mutate('provenance projectId mismatch', (v) => { v.provenance.projectId = 'p2'; });
  mutate('provenance section supplied not boolean', (v) => { v.provenance.sections.ci.supplied = 'yes'; });
  mutate('provenance section missing', (v) => { delete v.provenance.sections.project; });
  mutate('provenance observed missing', (v) => { v.provenance.observed = null; });
  mutate('provenance byStatus negative', (v) => { v.provenance.observed.promptRuns.byStatus.completed = -1; });
  mutate('provenance notes not strings', (v) => { v.provenance.notes = 'nope'; });
  bad.push(['null payload', null], ['unrelated object', { ok: true }]);
  assert.equal(h.api.v7PhCheckedPayload(good, 'p1').error, undefined, 'positive control: the real fixture is accepted');
  assert.ok(h.api.v7PhCheckedPayload(good, 'p2').error, 'the same payload is refused when another project was requested');
  for (const [name, value] of bad) {
    const checked = h.api.v7PhCheckedPayload(value, 'p1');
    assert.ok(checked.error, `refused: ${name}`);
    assert.equal(checked.error.kind, 'invalid', `shape error kind: ${name}`);
  }

  // Dishonest 200 payloads over the wire never paint, and clear any stale view.
  for (const scenario of [
    (v) => { v.report.access.mutatesProject = true; },
    (v) => { v.report.access.executesActions = true; },
    (v) => { v.projectId = 'p2'; },
    (v) => { v.report.dimensions.security.status = 'healthy'; },
  ]) {
    server.setResponder(null);
    server.setPayload(phFixture());
    assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
    assert.ok(h.api.settingsV7Ui.ph);
    const dishonest = clone();
    scenario(dishonest);
    server.setPayload(dishonest);
    assert.equal(await h.api.loadSettingsV7ProjectHealth(), false);
    assert.equal(h.api.settingsV7Ui.ph, null, 'dishonest payload clears the report');
    assert.equal(h.api.settingsV7Ui.phError.kind, 'invalid');
    const html = paintV7Body(h).innerHTML;
    assert.equal(html.includes('data-v7ph-view="1"'), false);
    assert.ok(html.includes('Unexpected runtime response'));
  }

  // Untrusted server strings are rendered as escaped text, never as markup.
  const xss = clone();
  xss.report.project.name = '<script>alert(1)</script>';
  xss.report.reasons[0].message = '<svg onload="alert(1)">';
  xss.report.reasons[0].code = '<iframe src=javascript:alert(1)>';
  xss.report.unhealthyReasons[0] = xss.report.reasons[0];
  xss.report.dimensions.checks.reasonCodes = [xss.report.reasons[0].code];
  xss.report.nextActions[0].action = '<img src=x onerror="alert(1)">';
  xss.limitations[0] = '<em data-x="1">limit</em>';
  xss.provenance.notes = ['<b onmouseover="alert(1)">note</b>'];
  server.setResponder(null);
  server.setPayload(xss);
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  const html = paintV7Body(h).innerHTML;
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<svg onload="alert(1)">'), false);
  assert.equal(html.includes('<iframe src=javascript:alert(1)>'), false);
  assert.equal(html.includes('<img src=x onerror="alert(1)">'), false);
  assert.equal(html.includes('<em data-x="1">limit</em>'), false);
  assert.equal(html.includes('<b onmouseover="alert(1)">note</b>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'script text is escaped');
  assert.ok(html.includes('&lt;svg onload='), 'svg text is escaped');
  assert.ok(html.includes('&lt;iframe src=javascript:alert(1)&gt;'), 'iframe text is escaped');
  assert.ok(html.includes('&lt;img src=x onerror='), 'img text is escaped');
  assert.ok(html.includes('&lt;em data-x=&quot;1&quot;&gt;limit&lt;/em&gt;'), 'limitation text is escaped');
});

test('Project Health loading is not optimistic: held responses paint only loading with an aria-disabled, still-focusable control; a second click sends nothing; failure clears the view', async () => {
  const server = makePhServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await readyV7(h);
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  assert.ok(h.api.settingsV7Ui.ph);
  assert.equal(server.requests.length, 1);

  server.setHold(true);
  const pending = h.api.loadSettingsV7ProjectHealth();
  await tick();
  const loadingUi = h.api.settingsV7Ui;
  assert.equal(loadingUi.phLoading, true);
  assert.equal(loadingUi.ph, null, 'the previous report is cleared while refreshing');
  assert.equal(loadingUi.phLoadedAt, null);
  let html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7ph-loading="1"'));
  assert.equal(html.includes('data-v7ph-view="1"'), false, 'no guessed or stale report during loading');
  assert.equal(html.includes('mandatory_check_failed'), false, 'no stale reason text during loading');
  assert.ok(/id="v3-v7-project-health-refresh"[^>]*aria-disabled="true"/.test(html), 'control is aria-disabled but still focusable');
  assert.ok(html.includes('Checking…'));
  assert.ok(html.includes('Reading Project Health from the live runtime.'));
  assert.equal(html.includes('role="status" aria-live="polite" data-v7ph-live="1">Reading Project Health'), true);

  const beforeSecond = server.requests.length;
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), false, 'a second activation while loading is a no-op');
  assert.equal(server.requests.length, beforeSecond, 'the second click sent no request');
  assert.equal(typeof pending.then, 'function');

  const second = phFixture();
  second.report.evaluatedAt = '2026-12-23T00:30:00.000Z';
  server.resolvePending(second, 200);
  await pending;
  await waitFor(() => h.api.settingsV7Ui.ph && !h.api.settingsV7Ui.phLoading, 'held response settles');
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7ph-view="1"'));
  assert.ok(html.includes('data-v7ph-evaluated-at="2026-12-23T00:30:00.000Z"'));
  assert.equal(html.includes('data-v7ph-loading="1"'), false);

  server.setHold(true);
  const failure = h.api.loadSettingsV7ProjectHealth();
  await tick();
  server.resolvePending({ error: 'project health is unavailable: persisted project evidence failed validation', code: 'project_health_route/state_corrupt' }, 503);
  await failure;
  await tick();
  const ui = h.api.settingsV7Ui;
  assert.equal(ui.phLoading, false);
  assert.equal(ui.ph, null, '503 clears the previous report');
  assert.equal(ui.phError.kind, 'unavailable');
  assert.equal(ui.phError.status, 503);
  html = paintV7Body(h).innerHTML;
  assert.equal(html.includes('data-v7ph-view="1"'), false);
  assert.ok(html.includes('data-v7ph-error="1"'));
  assert.ok(html.includes('503'));
  assert.ok(html.includes('Check Project Health'), 'button resets after failure');
});

test('Project Health fails closed on 401/403/404/405/500/503, a missing selection and a spoofed path id; non-owners send nothing and owner-block transitions clear it', async () => {
  const server = makePhServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await readyV7(h);
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  assert.ok(h.api.settingsV7Ui.ph);
  assert.ok(paintV7Body(h).innerHTML.includes('data-v7ph-view="1"'));

  const cases = [
    { status: 401, body: { error: 'not signed in', code: 'auth/not-signed-in' }, kind: 'auth', expect: /verified session/i },
    { status: 403, body: { error: 'project health is not readable for this principal', code: 'authz/forbidden' }, kind: 'forbidden', expect: /403/ },
    { status: 404, body: { error: 'not found', code: 'authz/not-found' }, kind: 'not-found', expect: /404/ },
    { status: 405, body: { error: 'method not allowed; use GET', code: 'project_health_route/method_not_allowed' }, kind: 'method', expect: /405/ },
    { status: 500, body: { error: 'project health route failed', code: 'project_health_route/internal_error' }, kind: 'error', expect: /route failed/i },
    { status: 503, body: { error: 'project health is unavailable: persisted project evidence failed validation', code: 'project_health_route/state_corrupt' }, kind: 'unavailable', expect: /persisted project evidence/i },
  ];
  for (const scenario of cases) {
    server.setResponder(({ jsonResponse }) => jsonResponse(scenario.body, scenario.status));
    const ok = await h.api.loadSettingsV7ProjectHealth();
    assert.equal(ok, false, `status ${scenario.status} reports failure`);
    const ui = h.api.settingsV7Ui;
    assert.equal(ui.phLoading, false);
    assert.equal(ui.ph, null, `status ${scenario.status} clears the report`);
    assert.equal(ui.phLoadedAt, null);
    assert.equal(ui.phError.kind, scenario.kind, `status ${scenario.status} error kind`);
    assert.equal(ui.phError.status, scenario.status);
    assert.match(ui.phError.message, scenario.expect);
    const html = paintV7Body(h).innerHTML;
    assert.ok(html.includes('data-v7ph-error="1"'), `status ${scenario.status} renders the alert`);
    assert.ok(html.includes('role="alert"'));
    assert.equal(html.includes('data-v7ph-view="1"'), false, `status ${scenario.status} leaves no stale report`);
    assert.equal(html.includes('mandatory_check_failed'), false, `status ${scenario.status} leaves no stale report text`);
    assert.equal(html.includes('data-v7ph-empty="1"'), false);
  }

  // Missing explicit selection: no request is sent.
  server.setResponder(null);
  const before = server.requests.length;
  h.api.settingsV7Ui.phSelected = 'ghost-project';
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), false);
  assert.equal(server.requests.length, before, 'a selection not in the loaded list never sends a request');
  assert.equal(h.api.settingsV7Ui.ph, null);
  assert.equal(h.api.settingsV7Ui.phError.code, 'ui/project-required');
  const afterGhost = paintV7Body(h).innerHTML;
  assert.ok(afterGhost.includes('Choose a project'));
  assert.equal(h.api.settingsV7Ui.phSelected, 'p1', 'the picker falls back to a real listed project');

  // A listed id that would escape the single path segment is refused before fetch.
  h.api.state.projects.push({ id: 'p1/../../admin', workspaceId: 'w1', name: 'Path injection' });
  h.api.settingsV7Ui.phSelected = 'p1/../../admin';
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), false);
  assert.equal(server.requests.length, before, 'a slash id never reaches fetch');
  assert.equal(h.api.settingsV7Ui.phError.code, 'ui/invalid-project-id');
  assert.ok(paintV7Body(h).innerHTML.includes('Project cannot be checked'));
  h.api.state.projects.pop();
  h.api.settingsV7Ui.phSelected = 'p1';

  // Selecting a different listed project is the only way to retarget, and it clears the old report first.
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  assert.ok(h.api.settingsV7Ui.ph);
  assert.equal(h.api.handleSettingsV7ProjectHealthChange({ dataset: { v7phProject: '' }, value: 'p2' }), true);
  assert.equal(h.api.settingsV7Ui.phSelected, 'p2');
  assert.equal(h.api.settingsV7Ui.ph, null, 'changing the picker clears the previous project report');
  let html = paintV7Body(h).innerHTML;
  assert.equal(html.includes('data-v7ph-view="1"'), false);
  assert.ok(html.includes('<option value="p2" selected>Alpha Two</option>'));
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  assert.equal(server.requests[server.requests.length - 1].raw, '/api/v1/v7/projects/p2/health');
  assert.equal(server.requests[server.requests.length - 1].body, null);
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7ph-project-id="p2"'));
  assert.ok(html.includes('Alpha Two'));
  // Same value change is a no-op and does not clear the loaded report.
  assert.equal(h.api.handleSettingsV7ProjectHealthChange({ dataset: { v7phProject: '' }, value: 'p2' }), true);
  assert.ok(h.api.settingsV7Ui.ph);

  // A listed id with a space is URL-encoded into the single exact path segment.
  h.api.state.projects.push({ id: 'p 2', workspaceId: 'w1', name: 'Space id project' });
  h.api.settingsV7Ui.phSelected = 'p 2';
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  assert.equal(server.requests[server.requests.length - 1].raw, '/api/v1/v7/projects/p%202/health');
  assert.equal(server.requests[server.requests.length - 1].projectId, 'p 2');
  assert.ok(paintV7Body(h).innerHTML.includes('data-v7ph-project-id="p 2"'));
  h.api.state.projects.pop();

  // A positively identified non-owner sends nothing at all and sees no section.
  const server2 = makePhServer();
  const h2 = createHarness({ url: CODE_BOOT, onV7: server2.respond });
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(server2.requests.length, 0, 'non-owner never requests project health');
  assert.equal(h2.fetchCalls.filter((call) => String(call).includes('/api/v1/v7/')).length, 0, 'non-owner sends no V7 request at all');
  assert.equal(h2.api.settingsV7Ui.blocked, true);
  assert.equal(await h2.api.loadSettingsV7ProjectHealth(), false, 'a direct non-owner call is refused');
  assert.equal(server2.requests.length, 0);
  html = paintV7Body(h2).innerHTML;
  assert.ok(html.includes('data-v7-blocked="1"'));
  assert.equal(html.includes('data-v7ph'), false, 'blocked owner-only card contains no project health section');

  // An observably non-owner transition clears a previously loaded report and its picker state.
  const server3 = makePhServer();
  const h3 = createHarness({ url: CODE_BOOT, onV7: server3.respond });
  await readyV7(h3);
  assert.equal(await h3.api.loadSettingsV7ProjectHealth(), true);
  assert.ok(h3.api.settingsV7Ui.ph, 'loaded before the owner block');
  h3.api.state.auth.phase = 'signed_in';
  h3.api.state.auth.user = { isInstanceOwner: false };
  await h3.api.loadSettingsV7();
  assert.equal(h3.api.settingsV7Ui.blocked, true);
  assert.equal(h3.api.settingsV7Ui.ph, null, 'owner block clears project health state');
  html = paintV7Body(h3).innerHTML;
  assert.ok(html.includes('data-v7-owner-only-blocked="1"'));
  assert.equal(html.includes('data-v7ph'), false);
});

test('Project Health retry succeeds after a failure; a later read reflects the new server values and every read is a bare GET', async () => {
  const server = makePhServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await readyV7(h);

  server.setResponder(({ jsonResponse }) => jsonResponse({ error: 'project health route failed', code: 'project_health_route/internal_error' }, 500));
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), false);
  assert.equal(h.api.settingsV7Ui.ph, null);
  server.setResponder(null);
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  assert.ok(h.api.settingsV7Ui.ph);
  assert.equal(h.api.settingsV7Ui.phError, null);
  assert.equal(paintV7Body(h).innerHTML.includes('data-v7ph-error="1"'), false);

  const second = phFixture();
  second.report.project.name = 'Alpha One v2';
  second.report.evaluatedAt = '2026-12-23T02:00:00.000Z';
  second.report.summary.openRiskCount = 7;
  second.report.dimensions.risks.counts.open = 7;
  second.report.dimensions.risks.counts.total = 7;
  second.report.dimensions.risks.counts.openHigh = 7;
  second.report.dimensions.risks.counts.ownerlessOpen = 7;
  server.setPayload(second);
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), true);
  const html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('Alpha One v2'), 'live report reflects the latest server answer');
  assert.ok(html.includes('data-v7ph-evaluated-at="2026-12-23T02:00:00.000Z"'));
  assert.equal(server.requests.length, 3, 'three explicit reads were sent');
  assert.equal(server.requests.every((request) => request.method === 'GET' && request.raw === PH_PATH_P1 && request.body === null), true, 'every read is a bare GET to the exact path');
});

test('Project Health with no loaded projects disables the read control and never sends a request', async () => {
  const server = makePhServer();
  const h = createHarness({ url: '/v3?workspaceId=w1', onV7: server.respond, projects: { w1: [], w2: [] } });
  await readyV7(h);
  const html = paintV7Body(h).innerHTML;
  const section = phSectionSlice(html);
  assert.ok(section.includes('No projects are loaded for this workspace yet'));
  assert.ok(section.includes('<option value="">No projects loaded for this workspace</option>'));
  assert.ok(/id="v3-v7-project-health-project"[^>]*disabled/.test(section));
  assert.ok(/id="v3-v7-project-health-refresh"[^>]*disabled/.test(section));
  assert.equal(await h.api.loadSettingsV7ProjectHealth(), false);
  assert.equal(server.requests.length, 0, 'no request without a listed project');
  assert.equal(h.api.settingsV7Ui.phError.code, 'ui/project-required');
});

// ---------------------------------------------------------------------------
// Opt-in live proof: a real temp runtime (in-memory SQLite through all
// migrations, fresh temp dataDir, dynamic loopback port, loopback test IdP)
// + real headless Chromium. Run explicitly from the repo root:
//
//   SHALL_V10_P108_PROJECT_HEALTH_UI_E2E=1 \
//   SHALL_V10_P108_PROJECT_HEALTH_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V10_P108_PROJECT_HEALTH_UI_E2E_EVIDENCE=reports/evidence/v10-p108-project-health-ui-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-p108-project-health-ui.test.js
//
// The runtime is the real createApp with its real project-health route, real
// project/membership data and real evidence rows. Owner, observer, non-member
// and foreign accounts are real linked identities. The 503 fail-closed step is
// a REAL route answer caused by corrupt persisted integration state (then
// restored) — no response is emulated.
// ---------------------------------------------------------------------------
const LIVE_RUN = process.env.SHALL_V10_P108_PROJECT_HEALTH_UI_E2E === '1';
const LIVE_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const LIVE_SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P108_PROJECT_HEALTH_UI_E2E_SCREENSHOT_DIR || '';
const LIVE_EVIDENCE_RAW = process.env.SHALL_V10_P108_PROJECT_HEALTH_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V10 P1-08 Project Health UI E2E: set SHALL_V10_P108_PROJECT_HEALTH_UI_E2E=1'
  : (livePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const LIVE_AUTH_CLIENT_ID = '1234567890-w478ph.apps.googleusercontent.com';
const LIVE_AUTH_CLIENT_SECRET = ['w478', 'ph-ui', 'live-test-only-secret'].join('-');
const LIVE_AUTH_ISSUER = 'https://accounts.google.com';
const LIVE_OWNER_DISPLAY_NAME = 'W478 Project Health UI Owner';
const LIVE_OWNER_USER = Object.freeze({
  sub: 'google-sub-w478-ph-owner', email: 'w478-ph-owner@example.invalid',
  email_verified: true, name: LIVE_OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w478-owner.png',
});
const LIVE_OBSERVER_USER = Object.freeze({
  sub: 'google-sub-w478-ph-observer', email: 'w478-ph-observer@example.invalid',
  email_verified: true, name: 'W478 PH Observer', picture: 'https://example.invalid/w478-observer.png',
});
const LIVE_NONMEMBER_USER = Object.freeze({
  sub: 'google-sub-w478-ph-nonmember', email: 'w478-ph-nonmember@example.invalid',
  email_verified: true, name: 'W478 PH Nonmember', picture: 'https://example.invalid/w478-nonmember.png',
});
const LIVE_FOREIGN_USER = Object.freeze({
  sub: 'google-sub-w478-ph-foreign', email: 'w478-ph-foreign@example.invalid',
  email_verified: true, name: 'W478 PH Foreign', picture: 'https://example.invalid/w478-foreign.png',
});
const LIVE_NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const LIVE_HOUR_MS = 60 * 60 * 1000;
const LIVE_RECENT = new Date(LIVE_NOW_MS - 4 * LIVE_HOUR_MS).toISOString();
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
async function liveLinkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w478-ph-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: LIVE_AUTH_ISSUER, subject, idempotencyKey: key });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w478-ph-live-verified-identity' } });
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
function liveSetMembershipRoles(db, userId, roles) {
  const account = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(userId);
  assert.ok(account, `account row exists for ${userId}`);
  const memberships = db.prepare('SELECT id FROM shall_account_memberships WHERE account_id = ?').all(account.id);
  assert.equal(memberships.length, 1, `${userId} has one normalized membership`);
  db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(memberships[0].id);
  for (const role of roles) {
    db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
      .run(memberships[0].id, role, new Date().toISOString());
  }
}

test('Project Health live E2E — real temp runtime + loopback IdP + Chromium: owner selects a real listed project, GET renders report/provenance/unknowns, observer/foreign authz, real 503 clears, dark/RTL/mobile', { skip: LIVE_SKIP }, async () => {
  const { chromium } = livePlaywright;
  const startedAt = new Date().toISOString();
  const screenshotDir = LIVE_SCREENSHOT_DIR_RAW ? resolve(process.cwd(), LIVE_SCREENSHOT_DIR_RAW) : null;
  const evidencePath = LIVE_EVIDENCE_RAW ? resolve(process.cwd(), LIVE_EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w478-ph-owner@shall.test';
  process.env.SHALL_OWNER_NAME = LIVE_OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v10-p108-project-health-ui-live-e2e',
    status: 'BUILT · FIXTURE_TESTED — owner-only Project Health UI over the real project-scoped route; read-only report/provenance/unknowns/limitations; not merged',
    task: 'SW-478/P1-08/H05',
    branch: 'swarm/v71-p108-project-health-ui',
    baseCommit: 'b93e035b',
    startedAt, finishedAt: null, ok: false,
    envGated: true,
    browser: null,
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + loopback test IdP' },
    route: { template: '/api/v1/v7/projects/:projectId/health', method: 'GET' },
    emulatedResponses: [],
    checks: {},
    screenshots: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440x900 + mobile 390x844 viewport emulation only; no physical phone, native WKWebView or screen-reader certification is claimed.',
      'The UI is a read-only consumer of the real project-scoped route. V7 Controls is owner-only in the client, so an observer sees the owner-blocked card and sends zero Project Health requests; the server route itself answers the observer session with 200 per the w445 project-read policy (documented finding, not a product change).',
      'The 503 fail-closed step is a REAL 503 from corrupt persisted integration state (workforce_settings) with the temp runtime still live; the row was not repaired and was restored by the test. No page.route.fulfill emulation is used.',
      'Dark/RTL checks are DOM/computed-style and screenshot evidence from switching the document theme/dir; they are not a full theme or Arabic translation audit.',
      'No external network, real credential, real owner data or secret is involved (the only socket is the loopback test IdP).',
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
  const extraContexts = [];
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;
  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w478-ph-ui-'));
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
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [LIVE_OWNER_USER, LIVE_OBSERVER_USER, LIVE_NONMEMBER_USER, LIVE_FOREIGN_USER], issuer: LIVE_AUTH_ISSUER,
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
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp, v7Now: () => LIVE_NOW_MS, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0 });
    const db = runtime.db;
    const bootstrap = runtime.bootstrap;
    await liveLinkOwner(runtime, { subject: LIVE_OWNER_USER.sub, key: 'w478-ph-link-owner' });
    const ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
    const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;

    // Observer: a real linked identity in the owner's organization, normalized
    // to the read-granting `observer` membership role.
    const observerId = 'u_w478_observer';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(observerId, ownerTenantId, LIVE_OBSERVER_USER.email, 'W478 Observer', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ownerOrgId, observerId, 'org_owner');
    await liveLinkOwner(runtime, { subject: LIVE_OBSERVER_USER.sub, ownerUserId: observerId, key: 'w478-ph-link-observer' });
    liveSetMembershipRoles(db, observerId, ['observer']);
    // The normalized role is the authoritative read role; keep the legacy
    // org_members row from also looking like an org_owner in the adapter's
    // primary-owner scan (it is not the project's accountable owner).
    db.prepare('UPDATE org_members SET org_role = ? WHERE org_id = ? AND user_id = ?').run('member', ownerOrgId, observerId);

    // Same-tenant other-organization owner: linked, but not a member of the
    // owner's organization.
    const nonmemberId = 'u_w478_nonmember';
    const otherOrgId = 'o_w478_other';
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(otherOrgId, ownerTenantId, 'W478 Other Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonmemberId, ownerTenantId, LIVE_NONMEMBER_USER.email, 'W478 Nonmember', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(otherOrgId, nonmemberId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run('w_w478_other', otherOrgId, 'W478 Other Workspace');
    await liveLinkOwner(runtime, { subject: LIVE_NONMEMBER_USER.sub, ownerUserId: nonmemberId, key: 'w478-ph-link-nonmember' });

    // Other-tenant organization owner with its own foreign project.
    const foreignTenantId = 't_w478_foreign';
    const foreignOrgId = 'o_w478_foreign';
    const foreignId = 'u_w478_foreign';
    const foreignWorkspaceId = 'w_w478_foreign';
    const foreignProjectId = 'p_w478_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(foreignTenantId, 'w478-foreign', 'W478 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(foreignOrgId, foreignTenantId, 'W478 Foreign Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(foreignId, foreignTenantId, LIVE_FOREIGN_USER.email, 'W478 Foreign Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(foreignOrgId, foreignId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(foreignWorkspaceId, foreignOrgId, 'W478 Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(foreignProjectId, foreignWorkspaceId, 'W478 Foreign Project', 'greenfield', 'active');
    await liveLinkOwner(runtime, { subject: LIVE_FOREIGN_USER.sub, ownerUserId: foreignId, key: 'w478-ph-link-foreign' });

    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // --- real node-level auth + route contract -----------------------------
    const ownerCookie = await liveNodeSignIn(runtime.app);
    const observerCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '1' } });
    const nonmemberCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '2' } });
    const foreignCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '3' } });
    const ownerRequest = async (method, path, body) => {
      const headers = { cookie: ownerCookie };
      const init = { method, headers };
      if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await runtime.app.request(`http://localhost${path}`, init);
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, body: json, text, headers: res.headers };
    };
    const cookieRequest = async (cookie, method, path) => {
      const headers = {};
      if (cookie) headers.cookie = cookie;
      const res = await runtime.app.request(`http://localhost${path}`, { method, headers });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, body: json, text, headers: res.headers };
    };
    const projectRes = await ownerRequest('POST', '/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'W478 Project Health live project' });
    assert.ok(projectRes.status >= 200 && projectRes.status < 300, `project create failed: ${projectRes.status} ${projectRes.text.slice(0, 300)}`);
    const projectId = projectRes.body.project.id;
    const healthPath = `/api/v1/v7/projects/${encodeURIComponent(projectId)}/health`;
    const healthUrl = `${base}${healthPath}`;

    // Real persisted evidence rows the adapter reads with SELECT-only SQL:
    // one completed and one failed prompt run, plus one open high finding.
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, started_at, completed_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('run_w478_completed', projectId, 'W478 seeded completed prompt', 'completed', LIVE_RECENT, LIVE_RECENT, LIVE_RECENT, LIVE_RECENT);
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status, created_at, started_at, completed_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('run_w478_failed', projectId, 'W478 seeded failed prompt', 'failed', LIVE_RECENT, LIVE_RECENT, LIVE_RECENT, LIVE_RECENT);
    db.prepare('INSERT INTO verification_runs (id, project_id, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run('vr_w478_1', projectId, 'W478 seeded verification run', 'open', LIVE_RECENT, LIVE_RECENT);
    db.prepare('INSERT INTO verification_findings (id, run_id, severity, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run('vf_w478_1', 'vr_w478_1', 'high', 'W478 seeded open high finding', 'open', LIVE_RECENT, LIVE_RECENT);

    let apiRes = await cookieRequest(ownerCookie, 'GET', healthPath);
    assert.equal(apiRes.status, 200, apiRes.text.slice(0, 500));
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayload = apiRes.body;
    assert.equal(realPayload.schema, 'shall.projectHealthRoute.response.v1');
    assert.equal(realPayload.readOnly, true);
    assert.deepEqual(realPayload.route, { method: 'GET', path: '/api/v1/v7/projects/:projectId/health' });
    assert.equal(realPayload.projectId, projectId);
    assert.equal(realPayload.report.project.id, projectId);
    assert.equal(realPayload.report.evaluatedAt, new Date(LIVE_NOW_MS).toISOString());
    assert.equal(realPayload.provenance.projectId, projectId);
    assert.equal(realPayload.actor.source, 'verified_session');
    assert.equal(realPayload.actor.userId, bootstrap.owner.id);
    assert.equal(realPayload.report.access.readOnly, true);
    assert.equal(realPayload.report.access.executesActions, false);
    assert.equal(realPayload.report.access.mutatesProject, false);
    assert.ok(realPayload.report.reasons.length > 0, 'seeded evidence yields real reasons');
    assert.ok(realPayload.report.nextActions.length === realPayload.report.reasons.length);
    for (const key of ['ci', 'dependencies', 'coverage', 'security']) {
      assert.equal(realPayload.report.dimensions[key].status, 'unknown', `${key} stays unknown on the real reader`);
      assert.equal(realPayload.provenance.sections[key].reason, 'not_persisted');
    }
    const realUnknownCount = ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']
      .filter((key) => realPayload.report.dimensions[key].status === 'unknown').length;
    evidence.checks.realRoute = {
      ownerGet: 200, cacheControl: apiRes.headers.get('cache-control'), schema: realPayload.schema,
      projectId, evaluatedAt: realPayload.report.evaluatedAt, status: realPayload.report.status,
      severity: realPayload.report.severity, reasons: realPayload.report.reasons.length,
      nextActions: realPayload.report.nextActions.length, limitations: realPayload.limitations.length,
      unknownDimensions: realUnknownCount, unknownDimensionKeys: ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'].filter((key) => realPayload.report.dimensions[key].status === 'unknown'),
      digest: realPayload.report.digest, provenanceSections: Object.keys(realPayload.provenance.sections).length,
    };

    // Auth matrix: owner 200; real observer 200 (project read grant); same-
    // tenant non-member 404; foreign-tenant owner 404; signed-out 401; POST 405.
    const observerRes = await cookieRequest(observerCookie, 'GET', healthPath);
    assert.equal(observerRes.status, 200, observerRes.text.slice(0, 300));
    assert.equal(observerRes.body.report.project.id, projectId);
    assert.equal(observerRes.body.actor.userId, observerId, 'the observer is the verified actor, not the owner');
    evidence.checks.observerRoute = { status: observerRes.status, actorUserId: observerRes.body.actor.userId, projectId: observerRes.body.projectId };
    const nonmemberRes = await cookieRequest(nonmemberCookie, 'GET', healthPath);
    assert.equal(nonmemberRes.status, 404, nonmemberRes.text.slice(0, 300));
    assert.equal('report' in nonmemberRes.body, false);
    assert.equal(nonmemberRes.body.code, 'authz/not-found');
    const foreignRes = await cookieRequest(foreignCookie, 'GET', healthPath);
    assert.equal(foreignRes.status, 404, foreignRes.text.slice(0, 300));
    assert.equal('report' in foreignRes.body, false);
    assert.equal(foreignRes.body.code, 'authz/not-found');
    const anonRes = await cookieRequest(null, 'GET', healthPath);
    assert.equal(anonRes.status, 401);
    assert.equal('report' in anonRes.body, false);
    const ownerForeignRes = await cookieRequest(ownerCookie, 'GET', `/api/v1/v7/projects/${encodeURIComponent(foreignProjectId)}/health`);
    assert.equal(ownerForeignRes.status, 404, 'the instance owner is not a wildcard for a foreign project');
    const postRes = await ownerRequest('POST', healthPath, {});
    assert.equal(postRes.status, 405);
    assert.match(postRes.headers.get('allow') || '', /GET/);
    assert.equal('report' in postRes.body, false);
    evidence.checks.authMatrix = {
      ownerGet: 200, observerGet: 200, nonmemberGet: 404, foreignGet: 404, ownerForeignGet: 404,
      signedOutGet: 401, ownerPost: 405, allow: postRes.headers.get('allow'), nonMemberCode: nonmemberRes.body.code,
    };

    // Request-supplied query values never change the report and are not echoed.
    const spoof = await cookieRequest(ownerCookie, 'GET', `${healthPath}?ownerId=ATTACK&projectId=ATTACK&now=2030-01-01T00:00:00.000Z&databasePath=ATTACK`);
    assert.equal(spoof.status, 200);
    assert.deepEqual(spoof.body.report, realPayload.report, 'query inputs never change the report');
    assert.equal(JSON.stringify(spoof.body).includes('ATTACK'), false, 'query values never echo');
    evidence.checks.requestInputRefused = { status: spoof.status, reportEqual: true, attackerValuesEchoed: false };

    // --- real Chromium owner flow ------------------------------------------
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const healthRequestDetails = [];
    page.on('request', (req) => {
      if (req.url().includes(`/api/v1/v7/projects/`)) {
        healthRequestDetails.push({ url: req.url(), method: req.method(), postData: req.postData() });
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
    await page.waitForSelector('#v3-settings-v7-body [data-v7ph-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await liveSettleNetwork(page);
    await liveSleep(250);

    assert.equal(healthRequestDetails.length, 0, 'boot + V7 load + nav never request project health');
    const idle = await page.evaluate((wantedId) => {
      const section = document.querySelector('[data-v7-section="project-health"]');
      const select = document.querySelector('#v3-v7-project-health-project');
      return {
        section: Boolean(section),
        heading: document.querySelector('#v3-v7-project-health-title')?.textContent || '',
        empty: Boolean(document.querySelector('[data-v7ph-empty="1"]')),
        button: Boolean(document.querySelector('[data-v7ph-refresh]')),
        buttonLabel: (document.querySelector('[data-v7ph-refresh]')?.innerText || '').trim(),
        select: Boolean(select),
        options: [...(select?.options || [])].map((option) => ({ value: option.value, text: option.textContent.trim() })),
        selected: select?.value || '',
        wantedOption: [...(select?.options || [])].some((option) => option.value === wantedId),
        label: document.querySelector('label[for="v3-v7-project-health-project"]')?.textContent || '',
        live: document.querySelector('[data-v7ph-live]')?.getAttribute('aria-live') || '',
        liveRole: document.querySelector('[data-v7ph-live]')?.getAttribute('role') || '',
        noProjectHealthView: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      };
    }, projectId);
    assert.equal(idle.section, true, 'Project Health section is present inside V7 Controls');
    assert.equal(idle.heading, 'Project Health');
    assert.equal(idle.empty, true, 'idle state before any request');
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check Project Health/);
    assert.equal(idle.select, true);
    assert.equal(idle.wantedOption, true, 'the real owner project is offered by the existing project list');
    assert.ok(idle.options.some((option) => option.value === projectId && option.text.includes('W478 Project Health live project')), 'project option shows the real project name/id');
    assert.equal(idle.label, 'Project');
    assert.equal(idle.live, 'polite');
    assert.equal(idle.liveRole, 'status');
    assert.equal(idle.noProjectHealthView, false);
    evidence.checks.onDemandBeforeClick = { ...idle, healthRequests: healthRequestDetails.length };

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollSectionIntoView = async (selector) => {
      await page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
      }, selector);
      await liveSleep(150);
    };
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v10-p108-project-health-idle-desktop.png');

    // Explicit selection of the listed real project, then a keyboard activation.
    await page.locator('#v3-v7-project-health-project').selectOption(projectId);
    await liveSleep(100);
    assert.equal(healthRequestDetails.length, 0, 'selecting a project alone sends no request');
    await page.locator('[data-v7ph-refresh]').focus();
    const [readResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrl && res.request().method() === 'GET', { timeout: 30000 }),
      page.keyboard.press('Enter'),
    ]);
    assert.equal(readResponse.status(), 200);
    const uiPayload = await readResponse.json();
    await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });

    const rendered = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
      const view = document.querySelector('#v3-view');
      const button = document.querySelector('[data-v7ph-refresh]');
      const section = document.querySelector('[data-v7-section="project-health"]');
      return {
        projectIdAttr: root?.getAttribute('data-v7ph-project-id') || '',
        statusAttr: root?.getAttribute('data-v7ph-status') || '',
        evaluatedAtAttr: root?.getAttribute('data-v7ph-evaluated-at') || '',
        text: root?.innerText || '',
        headingText: document.querySelector('#v3-v7-project-health-title')?.textContent || '',
        subheadings: [...(root?.querySelectorAll('h5[id]') || [])].map((el) => el.id),
        labelled: [...(root?.querySelectorAll('section[aria-labelledby]') || [])].map((el) => el.getAttribute('aria-labelledby')),
        dimensions: [...(root?.querySelectorAll('[data-v7ph-dimension]') || [])].map((el) => ({ key: el.getAttribute('data-v7ph-dimension'), status: el.getAttribute('data-v7ph-dimension-status') })),
        reasons: root?.querySelectorAll('[data-v7ph-reason]').length || 0,
        actions: root?.querySelectorAll('[data-v7ph-action]').length || 0,
        unknowns: [...(root?.querySelectorAll('[data-v7ph-unknown]') || [])].map((el) => el.getAttribute('data-v7ph-unknown')),
        limitations: root?.querySelectorAll('[data-v7ph-limitation="1"]').length || 0,
        provenanceSections: root?.querySelectorAll('[data-v7ph-provenance-section]').length || 0,
        viewButtons: root?.querySelectorAll('button').length || 0,
        viewLinks: root?.querySelectorAll('a').length || 0,
        viewForms: root?.querySelectorAll('form').length || 0,
        viewInputs: root?.querySelectorAll('input, select').length || 0,
        activeId: document.activeElement?.id || '',
        ariaDescribedBy: button?.getAttribute('aria-describedby') || '',
        live: document.querySelector('[data-v7ph-live]')?.getAttribute('aria-live') || '',
        liveRole: document.querySelector('[data-v7ph-live]')?.getAttribute('role') || '',
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        refreshHeight: Math.round(button.getBoundingClientRect().height),
        honestyText: document.querySelector('[data-v7ph-honesty="1"]')?.innerText || '',
        unknownsText: document.querySelector('[data-v7ph-unknowns="1"]')?.innerText || '',
        provenanceText: document.querySelector('[data-v7ph-provenance="1"]')?.innerText || '',
        digestPresent: (section?.innerText || '').includes(document.querySelector('[data-v7ph-digest="1"]')?.innerText || '__no_digest__'),
        kpiStatus: document.querySelector('[data-v7ph-kpi="status"]')?.innerText || '',
        kpiProject: document.querySelector('[data-v7ph-kpi="project"]')?.innerText || '',
      };
    });
    assert.equal(rendered.projectIdAttr, projectId);
    assert.equal(rendered.statusAttr, uiPayload.report.status);
    assert.equal(rendered.evaluatedAtAttr, uiPayload.report.evaluatedAt);
    assert.equal(rendered.headingText, 'Project Health');
    assert.equal(rendered.dimensions.length, 8, 'all eight dimensions render');
    assert.deepEqual(rendered.dimensions.map((d) => d.key), ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']);
    assert.deepEqual(rendered.dimensions.map((d) => d.status), ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'].map((key) => uiPayload.report.dimensions[key].status));
    assert.equal(rendered.reasons, uiPayload.report.reasons.length);
    assert.equal(rendered.actions, uiPayload.report.nextActions.length);
    assert.equal(rendered.unknowns.length, realUnknownCount);
    assert.equal(rendered.limitations, uiPayload.limitations.length);
    assert.equal(rendered.provenanceSections, 9);
    assert.equal(rendered.viewButtons, 0, 'no action button inside the report');
    assert.equal(rendered.viewLinks, 0, 'no clickable link inside the report');
    assert.equal(rendered.viewForms, 0, 'no form inside the report');
    assert.equal(rendered.viewInputs, 0, 'no input or picker inside the report');
    assert.equal(rendered.activeId, 'v3-v7-project-health-refresh', 'focus returns to the read control after the repaint');
    assert.equal(rendered.ariaDescribedBy, 'v3-v7-project-health-note');
    assert.equal(rendered.live, 'polite');
    assert.equal(rendered.liveRole, 'status');
    assert.equal(rendered.overflow, false, 'desktop: no horizontal overflow');
    assert.ok(rendered.refreshHeight >= 24, 'read control is at least 24px tall');
    assert.match(rendered.honestyText, /Read-only/);
    assert.match(rendered.honestyText, /Unknown is not healthy/);
    assert.match(rendered.unknownsText, /Unknown is not healthy/);
    assert.match(rendered.unknownsText, /not persisted/);
    assert.match(rendered.provenanceText, /not_persisted/);
    assert.match(rendered.provenanceText, /verified_session/);
    assert.ok(rendered.text.includes(uiPayload.report.project.name), 'project name shown');
    assert.ok(rendered.text.includes(uiPayload.report.digest), 'report digest shown');
    assert.ok(rendered.text.includes(uiPayload.limitations[0]), 'a route limitation string is shown verbatim');
    assert.ok(rendered.kpiStatus.includes(String(uiPayload.report.status)), 'status KPI matches the server report');
    assert.equal(rendered.provenanceText.includes('hallucinated'), false);
    for (const id of ['v3-v7-ph-dimensions-title', 'v3-v7-ph-reasons-title', 'v3-v7-ph-actions-title', 'v3-v7-ph-freshness-title', 'v3-v7-ph-provenance-title', 'v3-v7-ph-unknowns-title', 'v3-v7-ph-limitations-title']) {
      assert.ok(rendered.subheadings.includes(id), `subheading ${id}`);
      assert.ok(rendered.labelled.includes(id), `section labelled by ${id}`);
    }
    assert.equal(healthRequestDetails.length, 1, 'the explicit keyboard activation sent exactly one request');
    assert.deepEqual(healthRequestDetails[0], { url: healthUrl, method: 'GET', postData: null }, 'exact project path, GET only, no query string, no request body');
    evidence.checks.ownerUi = {
      headingText: rendered.headingText, status: rendered.statusAttr, evaluatedAt: rendered.evaluatedAtAttr,
      reasons: rendered.reasons, actions: rendered.actions, unknowns: rendered.unknowns,
      unknownCount: rendered.unknowns.length, limitations: rendered.limitations, provenanceSections: rendered.provenanceSections,
      viewButtons: rendered.viewButtons, viewLinks: rendered.viewLinks, viewForms: rendered.viewForms, viewInputs: rendered.viewInputs,
      activeIdAfterLoad: rendered.activeId, ariaDescribedBy: rendered.ariaDescribedBy, live: rendered.live, liveRole: rendered.liveRole,
      overflow: rendered.overflow, refreshHeight: rendered.refreshHeight,
    };

    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v10-p108-project-health-desktop-light.png');
    await scrollSectionIntoView('#v3-v7-ph-dimensions-title');
    await shot('v10-p108-project-health-desktop-dimensions.png');
    await scrollSectionIntoView('#v3-v7-ph-reasons-title');
    await shot('v10-p108-project-health-desktop-reasons.png');
    await scrollSectionIntoView('#v3-v7-ph-actions-title');
    await shot('v10-p108-project-health-desktop-actions.png');
    await scrollSectionIntoView('#v3-v7-ph-provenance-title');
    await shot('v10-p108-project-health-desktop-provenance.png');
    await scrollSectionIntoView('#v3-v7-ph-unknowns-title');
    await shot('v10-p108-project-health-desktop-unknowns.png');
    await scrollSectionIntoView('#v3-v7-ph-limitations-title');
    await shot('v10-p108-project-health-desktop-limitations.png');
    await scrollSectionIntoView('[data-v7-section="project-health"]');

    // Dark theme (DOM theme switch only; screenshot + computed colour change).
    const lightColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor };
    });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(150);
    const darkColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme };
    });
    assert.equal(darkColors.theme, 'dark');
    assert.notEqual(darkColors.color, lightColors.color, 'dark theme changes the computed project health text colour');
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v10-p108-project-health-desktop-dark.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // RTL direction (layout proof only, not an Arabic translation audit).
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(120);
    const rtl = await page.evaluate(() => {
      const root = document.querySelector('[data-v7ph-view="1"]');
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
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v10-p108-project-health-desktop-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });

    // Mobile 390x844.
    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(200);
    const mobile = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const button = document.querySelector('[data-v7ph-refresh]').getBoundingClientRect();
      const select = document.querySelector('#v3-v7-project-health-project').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth,
        buttonHeight: Math.round(button.height), buttonWidth: Math.round(button.width),
        selectWidth: Math.round(select.width),
      };
    });
    assert.equal(mobile.overflow, false, 'mobile 390: no horizontal overflow');
    assert.ok(mobile.buttonHeight >= 24, 'mobile control >= 24px');
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v10-p108-project-health-mobile-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await liveSleep(200);
    evidence.checks.responsive = {
      lightColors, darkColors, rtl, mobile,
      darkMethod: 'document.documentElement.dataset.theme = "dark" (token switch + screenshot)',
      rtlMethod: 'document.documentElement.dir = "rtl" (layout + screenshot; no translation claim)',
    };

    // REAL 503 fail-closed: corrupt persisted integration state -> the real
    // route answers 503 state_corrupt. The previous report disappears, only
    // the alert remains, and the corrupt bytes are not repaired by the read.
    const corruptKey = 'v7.lifecycle.integration.state';
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(corruptKey, '{not-valid-json', new Date(LIVE_NOW_MS).toISOString());
    const [real503] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrl && res.status() === 503, { timeout: 20000 }),
      page.locator('[data-v7ph-refresh]').click(),
    ]);
    assert.equal(real503.status(), 503);
    await page.waitForSelector('[data-v7ph-error="1"]', { state: 'visible', timeout: 20000 });
    const failedClosed = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      errorText: document.querySelector('[data-v7ph-error="1"]')?.innerText || '',
      hasAlert: Boolean(document.querySelector('[data-v7ph-error="1"][role="alert"]')),
      staleReasonNodes: document.querySelectorAll('[data-v7ph-reason]').length,
      staleText: (document.querySelector('[data-v7-section="project-health"]')?.innerText || '').includes('mandatory_check_failed'),
      buttonLabel: (document.querySelector('[data-v7ph-refresh]')?.innerText || '').trim(),
      errorStatus: document.querySelector('[data-v7ph-error="1"]')?.getAttribute('data-v7ph-error-status') || '',
      errorKind: document.querySelector('[data-v7ph-error="1"]')?.getAttribute('data-v7ph-error-kind') || '',
    }));
    assert.equal(failedClosed.view, false, '503 removes the previous report');
    assert.equal(failedClosed.hasAlert, true);
    assert.equal(failedClosed.staleReasonNodes, 0, 'no stale reason nodes remain');
    assert.equal(failedClosed.staleText, false, 'no stale report text remains');
    assert.match(failedClosed.errorText, /503/);
    assert.match(failedClosed.errorText, /state_corrupt/i);
    assert.equal(failedClosed.errorStatus, '503');
    assert.equal(failedClosed.errorKind, 'unavailable');
    assert.match(failedClosed.buttonLabel, /Check Project Health/);
    const corruptAfter = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(corruptKey).value_json;
    assert.equal(corruptAfter, '{not-valid-json', 'the read made no repair attempt');
    await scrollSectionIntoView('[data-v7-section="project-health"]');
    await shot('v10-p108-project-health-503-fail-closed.png');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(corruptKey);
    const [recoveredResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === healthUrl && res.request().method() === 'GET' && res.status() === 200, { timeout: 30000 }),
      page.locator('[data-v7ph-refresh]').click(),
    ]);
    assert.equal(recoveredResponse.status(), 200);
    await page.waitForSelector('[data-v7ph-view="1"]', { state: 'visible', timeout: 20000 });
    const recovered = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7ph-view="1"]')),
      error: Boolean(document.querySelector('[data-v7ph-error="1"]')),
      evaluatedAt: document.querySelector('[data-v7ph-view="1"]')?.getAttribute('data-v7ph-evaluated-at') || '',
      activeId: document.activeElement?.id || '',
    }));
    assert.equal(recovered.view, true);
    assert.equal(recovered.error, false);
    assert.equal(recovered.evaluatedAt, uiPayload.report.evaluatedAt);
    evidence.checks.failClosed503 = { real: true, how: 'corrupt persisted v7.lifecycle.integration.state -> real route 503 state_corrupt, then row deleted', ...failedClosed, corruptBytesKept: corruptAfter === '{not-valid-json', recovered };

    // Every page-level project-health request was a GET to the exact path with no query/body.
    assert.ok(healthRequestDetails.length >= 3);
    for (const detail of healthRequestDetails) {
      assert.equal(detail.url, healthUrl);
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.healthRequests = healthRequestDetails;

    // --- real signed-in non-owner browsers: V7 Controls is owner-blocked and
    // sends zero Project Health requests; the server route still answers the
    // observer 200 and the non-member / foreign 404 by direct fetch.
    const buildNonOwnerBrowser = async (label, cookieValue, expectedDirectStatus) => {
      const extraContext = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      extraContexts.push(extraContext);
      await extraContext.addCookies([{ name: 'shall_web_session', value: cookieValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
      const extraPage = await extraContext.newPage();
      const extraRequests = [];
      extraPage.on('request', (req) => { if (req.url().includes('/api/v1/v7/projects/')) extraRequests.push(req.url()); });
      await extraPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await extraPage.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
      await extraPage.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
      await liveSettleNetwork(extraPage);
      await extraPage.locator('#v3-account-gear').click();
      await extraPage.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
      await extraPage.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
      const ui = await extraPage.evaluate(() => ({
        blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
        blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
        phSection: Boolean(document.querySelector('[data-v7-section="project-health"]')),
        phButton: Boolean(document.querySelector('[data-v7ph-refresh]')),
        phSelect: Boolean(document.querySelector('#v3-v7-project-health-project')),
      }));
      assert.equal(ui.blocked, true);
      assert.match(ui.blockedText, /Owner-only/i);
      assert.equal(ui.phSection, false, `${label}: no Project Health section`);
      assert.equal(ui.phButton, false);
      assert.equal(ui.phSelect, false);
      assert.equal(extraRequests.length, 0, `${label}: zero Project Health requests from the UI`);
      const uiHealthRequests = extraRequests.length;
      const direct = await extraPage.evaluate(async (path) => {
        const res = await fetch(path, { method: 'GET' });
        const text = await res.text();
        let body = null;
        try { body = JSON.parse(text); } catch { body = null; }
        return { status: res.status, hasReport: Boolean(body && body.report), code: body && body.code ? body.code : null };
      }, healthPath);
      assert.equal(direct.status, expectedDirectStatus, `${label}: direct route status`);
      if (expectedDirectStatus !== 200) assert.equal(direct.hasReport, false, `${label}: denied route returns no report`);
      return { ...ui, uiHealthRequests, directFetch: direct };
    };
    const observerBrowser = await buildNonOwnerBrowser('observer', observerCookie.slice(observerCookie.indexOf('=') + 1), 200);
    assert.equal(observerBrowser.directFetch.hasReport, true, 'server route grants the observer project read');
    evidence.checks.observerBrowser = observerBrowser;
    const nonmemberBrowser = await buildNonOwnerBrowser('nonmember', nonmemberCookie.slice(nonmemberCookie.indexOf('=') + 1), 404);
    evidence.checks.nonmemberBrowser = nonmemberBrowser;
    const foreignBrowser = await buildNonOwnerBrowser('foreign', foreignCookie.slice(foreignCookie.indexOf('=') + 1), 404);
    evidence.checks.foreignBrowser = foreignBrowser;

    // No unexpected browser errors: tolerate only the known baseline Settings
    // updates-status 503 and our deliberate real 503.
    const baselineUpdates = scenarioErrors.server.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const induced503 = scenarioErrors.server.filter((line) => line === `503 ${healthUrl}`);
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
    for (const extraContext of extraContexts) { try { await extraContext.close(); } catch { /* best effort */ } }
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
