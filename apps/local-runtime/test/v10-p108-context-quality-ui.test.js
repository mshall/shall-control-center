// V7.1 P1-08 / H05 (SW-457) — owner-only Context Quality UI tests.
//
// Runs the REAL v3-client.js / v3-style.css source in a Node VM with a mocked
// fetch boundary that speaks the REAL context-quality route payload shape
// (persisted ContextManager state plus an observed-zero prompt-requirement
// read: provenance.requirements.observed=true/source=prompt_requirements;
// retrieval metadata and coverage expectations are still not observed).
// The opt-in live Chromium proof at the bottom starts a real temp runtime
// (in-memory SQLite through all migrations, temp dataDir, loopback test IdP,
// owner + real signed-in non-owner), creates real context entries through the
// owner HTTP routes and asserts on-demand GET, the rendered report/provenance/
// correction route hints/limitations, authz, 401/403/405/503 fail-closed and
// desktop/dark/RTL/mobile screenshots.
//
// The UI is a read-only consumer of the owner route: it never supplies a
// query, body, path, workspace, requirement, coverage or clock input and has
// no apply/approve/edit/pin/revoke/rebuild control.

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
// Fixture: the exact shape a real owner GET on this base returned (trimmed
// lists only; every schema key the UI validates is present). It is persisted-
// state-only: report.currentRequirements is [] and provenance.requirements.total
// is 0 because the wired reader passes no observations.
// ---------------------------------------------------------------------------
const CQ_PATH = '/api/v1/v7/context/quality';
const CQ_FIXTURE = {
  "schema": "shall.contextQualityRoute.response.v1",
  "version": 1,
  "route": {
    "method": "GET",
    "path": "/api/v1/v7/context/quality"
  },
  "readOnly": true,
  "autoApply": false,
  "actor": {
    "source": "verified_session",
    "userId": "u_10d71c67ebef6bb9",
    "accountId": "acc_u_10d71c67ebef6bb9"
  },
  "adapter": {
    "schema": "shall.contextQualityAdapter.v1",
    "version": 1
  },
  "report": {
    "schema": "shall.contextQuality.report.v1",
    "version": 1,
    "assessedAt": "2026-12-23T00:00:00.000Z",
    "readOnly": true,
    "autoApply": false,
    "policy": {
      "reviewIntervalDays": 90,
      "staleAfterDays": 90,
      "lowTrustLevels": [
        "untrusted",
        "low"
      ]
    },
    "summary": {
      "entries": 3,
      "assessedEntries": 3,
      "excludedEntries": {
        "deleted": 0,
        "revoked": 0,
        "proposed": 0,
        "excluded": 0
      },
      "issueCounts": {
        "outdated": 1,
        "expired": 0,
        "missingEvidence": 0,
        "superseded": 0,
        "lowTrust": 0,
        "missingTrust": 0,
        "stale": 1,
        "unknownDates": 0,
        "contradictoryEntries": 0,
        "contradictionGroups": 0,
        "exactDuplicateGroups": 0,
        "nearDuplicateGroups": 0,
        "crossScopeDuplicateGroups": 0,
        "coverageGaps": 1,
        "corrections": 2
      },
      "tokenImpact": {
        "tokens": 0,
        "activeTokens": 0,
        "flaggedTokens": 0,
        "recoverableTokens": 0,
        "cleanTokens": 0
      },
      "retrieval": {
        "retrievals": 0,
        "returnedRefs": 0,
        "ignoredRefs": 0,
        "tokens": 0,
        "flaggedTokens": 0,
        "recoverableTokens": 0
      },
      "rebuildIndexRecommended": false
    },
    "outdated": [
      {
        "id": "ctx-outdated",
        "topic": "outdated-topic",
        "scope": {
          "projectId": "p_7a9afe22"
        },
        "scopeKey": "o:{\"projectId\":\"p_7a9afe22\"}",
        "trust": "trusted",
        "source": {
          "type": "owner",
          "ref": null,
          "status": "available"
        },
        "updatedAt": "2026-12-23T00:00:00.000Z",
        "reviewedAt": null,
        "reviewAt": "2026-12-21T00:00:00.000Z",
        "reviewIntervalDays": 30,
        "reviewBasis": "reviewAt",
        "dueAt": "2026-12-21T00:00:00.000Z",
        "ageDays": 0,
        "overdueDays": 2,
        "pinned": false,
        "authority": null,
        "tokenEstimate": 0,
        "contentHash": "sha256:e2322de8d753c4a70e839257a6964eff4d0e9e0f5d9033b2f13e3a4e563542ac"
      }
    ],
    "expired": [],
    "missingEvidence": [],
    "superseded": [],
    "staleLowTrust": [
      {
        "id": "ctx-outdated",
        "topic": "outdated-topic",
        "scope": {
          "projectId": "p_7a9afe22"
        },
        "scopeKey": "o:{\"projectId\":\"p_7a9afe22\"}",
        "trust": "trusted",
        "reasons": [
          "outdated"
        ],
        "ageDays": 0,
        "outdated": true,
        "stale": true,
        "pinned": false,
        "authority": null,
        "tokenEstimate": 0
      }
    ],
    "unknownDates": [],
    "contradictions": [],
    "duplicates": {
      "exact": [],
      "near": [],
      "crossScope": []
    },
    "tokenImpact": {
      "byScope": [
        {
          "scopeKey": "o:{\"projectId\":\"p_7a9afe22\"}",
          "scope": {
            "projectId": "p_7a9afe22"
          },
          "entryCount": 3,
          "tokens": 0,
          "activeEntryCount": 3,
          "activeTokens": 0,
          "expiredTokens": 0,
          "flaggedTokens": 0,
          "cleanTokens": 0,
          "recoverableTokens": 0,
          "tokensByIssue": {
            "expired": 0,
            "superseded": 0,
            "outdated": 0,
            "stale": 0,
            "low_trust": 0,
            "missing_evidence": 0,
            "contradictory": 0,
            "duplicate": 0,
            "near_duplicate": 0,
            "unknown_dates": 0,
            "missing_topic": 0
          },
          "issueCounts": {
            "expired": 0,
            "superseded": 0,
            "outdated": 1,
            "stale": 0,
            "low_trust": 0,
            "missing_evidence": 0,
            "contradictory": 0,
            "duplicate": 0,
            "near_duplicate": 0,
            "unknown_dates": 0,
            "missing_topic": 1
          },
          "recoverableEntryIds": []
        }
      ],
      "totals": {
        "scopeCount": 1,
        "entryCount": 3,
        "tokens": 0,
        "activeEntryCount": 3,
        "activeTokens": 0,
        "expiredTokens": 0,
        "flaggedTokens": 0,
        "cleanTokens": 0,
        "recoverableTokens": 0,
        "tokensByIssue": {
          "expired": 0,
          "superseded": 0,
          "outdated": 0,
          "stale": 0,
          "low_trust": 0,
          "missing_evidence": 0,
          "contradictory": 0,
          "duplicate": 0,
          "near_duplicate": 0,
          "unknown_dates": 0,
          "missing_topic": 0
        },
        "issueCounts": {
          "expired": 0,
          "superseded": 0,
          "outdated": 1,
          "stale": 0,
          "low_trust": 0,
          "missing_evidence": 0,
          "contradictory": 0,
          "duplicate": 0,
          "near_duplicate": 0,
          "unknown_dates": 0,
          "missing_topic": 1
        },
        "recoverableEntryIds": []
      }
    },
    "retrievedScopeSummary": {
      "byScope": [],
      "totals": {
        "retrievals": 0,
        "returnedRefs": 0,
        "ignoredRefs": 0,
        "uniqueEntryCount": 0,
        "tokens": 0,
        "flaggedTokens": 0,
        "cleanTokens": 0,
        "recoverableTokens": 0,
        "tokensByIssue": {
          "expired": 0,
          "superseded": 0,
          "outdated": 0,
          "stale": 0,
          "low_trust": 0,
          "missing_evidence": 0,
          "contradictory": 0,
          "duplicate": 0,
          "near_duplicate": 0,
          "unknown_dates": 0,
          "missing_topic": 0
        },
        "issueCounts": {
          "expired": 0,
          "superseded": 0,
          "outdated": 0,
          "stale": 0,
          "low_trust": 0,
          "missing_evidence": 0,
          "contradictory": 0,
          "duplicate": 0,
          "near_duplicate": 0,
          "unknown_dates": 0,
          "missing_topic": 0
        }
      },
      "ignored": [],
      "ineligibleEntryIds": [],
      "emptyRetrievalIds": [],
      "retrievalScopes": []
    },
    "coverageGaps": [
      {
        "kind": "entry_missing_topic",
        "entryId": "ctx-missing-topic",
        "recommendedAction": "edit"
      }
    ],
    "currentRequirements": [],
    "ignoredRequirements": [],
    "corrections": [
      {
        "schema": "shall.contextQuality.ownerAction.v1",
        "correctionId": "corr-000001",
        "action": "edit",
        "entryId": "ctx-missing-topic",
        "reason": "missing_topic",
        "payload": {
          "suggestedFields": [
            "topic"
          ]
        },
        "requiresOwnerAction": true,
        "autoApply": false,
        "applied": false
      },
      {
        "schema": "shall.contextQuality.ownerAction.v1",
        "correctionId": "corr-000002",
        "action": "review",
        "entryId": "ctx-outdated",
        "reason": "review_overdue",
        "payload": {
          "reviewedAt": "2026-12-23T00:00:00.000Z",
          "reviewIntervalDays": 30
        },
        "requiresOwnerAction": true,
        "autoApply": false,
        "applied": false
      }
    ],
    "excluded": [],
    "audit": [
      {
        "seq": 1,
        "action": "assess_context_quality",
        "at": "2026-12-23T00:00:00.000Z",
        "entriesRead": 3,
        "entriesAssessed": 3,
        "entriesExcluded": 0,
        "correctionsRecommended": 2,
        "autoApply": false
      },
      {
        "seq": 2,
        "action": "recommend_correction",
        "entryId": "ctx-missing-topic",
        "recommendation": "edit",
        "reason": "missing_topic"
      }
    ],
    "digest": "sha256:9cc540afe36d5285f3ad99efd1d355b0cfaaed7247d06b0078a221224b15f974"
  },
  "provenance": {
    "schema": "shall.contextQualityAdapter.provenance.v1",
    "state": {
      "schema": "shall.contextManager.state.v1",
      "revision": 3,
      "indexGeneration": 0,
      "savedAt": "2026-12-23T00:00:00.000Z",
      "digest": "4bd631f84947924381b039d299cbb4c7324466a9906a5f87ddfcccb7560df9fb",
      "digestVerified": true
    },
    "entries": {
      "total": 3,
      "mapped": 3,
      "excluded": {
        "deleted": 0,
        "revoked": 0,
        "proposed": 0,
        "excluded": 0
      },
      "contentHash": {
        "stored": 0,
        "derived": 3,
        "unknown": 0
      },
      "tokenEstimate": {
        "mode": "unknown",
        "stored": 0,
        "estimate": 0,
        "unknown": 3
      },
      "byId": [
        {
          "id": "ctx-missing-topic",
          "contentHashSource": "derived",
          "tokenEstimateSource": "unknown",
          "tokenEstimate": null
        },
        {
          "id": "ctx-outdated",
          "contentHashSource": "derived",
          "tokenEstimateSource": "unknown",
          "tokenEstimate": null
        }
      ]
    },
    "requirements": {
      "total": 0,
      "observed": true,
      "source": "prompt_requirements",
      "contentHash": {
        "stored": 0,
        "derived": 0,
        "unknown": 0
      },
      "byId": []
    },
    "retrievals": {
      "total": 0,
      "native": 0,
      "promptContextMetadataAdapted": 0
    },
    "notes": [
      "contentHash is adapter-derived SHA-256 of persisted context text (or requirement text) when not stored; ContextManager does not persist contentHash. Deleted/revoked/proposed/excluded entries are never hashed or included as metadata.",
      "Persisted ContextManager entries have no tokenEstimate field. In tokenEstimateMode \"unknown\" no token values are supplied (the core reports 0); \"estimate\" supplies ceil(UTF-8 bytes / 4), an explicitly labelled estimate, never a provider token count."
    ]
  },
  "limitations": [
    "Read-only: this route assesses persisted ContextManager state and never applies corrections, approves, edits, pins, revokes, expires, deletes or rebuilds anything.",
    "Correction routes are pure descriptors (requiresOwnerAction true, autoApply false). The owner must explicitly call the existing context API routes; this route performs no HTTP request.",
    "Only observations supplied by the injected server-side reader are assessed. Request-supplied current requirements, retrieval metadata, coverage, workspace, owner, actor and path fields are ignored.",
    "The report uses metadata and adapter-derived SHA-256 content hashes; raw context title, content, excerpt and tag text is never copied into the response."
  ],
  "correctionRoutes": [
    {
      "schema": "shall.contextQualityAdapter.routeHint.v1",
      "correctionId": "corr-000001",
      "action": "edit",
      "entryId": "ctx-missing-topic",
      "reason": "missing_topic",
      "supported": true,
      "complete": false,
      "needsOwnerValues": true,
      "method": "POST",
      "path": "/api/v1/v7/context/entries/ctx-missing-topic/edit",
      "body": null,
      "unmappedFields": [],
      "precondition": null,
      "unsupportedReason": null,
      "mappedFields": null,
      "requiresOwnerAction": true,
      "autoApply": false,
      "notes": [
        "The report only suggests metadata fields; the owner must supply values in the edit request body.",
        "Only topic, reviewAt, reviewIntervalDays and expiresAt are accepted by the existing context edit route."
      ],
      "suggestedFields": [
        "topic"
      ],
      "unsupportedSuggestedFields": []
    },
    {
      "schema": "shall.contextQualityAdapter.routeHint.v1",
      "correctionId": "corr-000002",
      "action": "review",
      "entryId": "ctx-outdated",
      "reason": "review_overdue",
      "supported": true,
      "complete": false,
      "needsOwnerValues": false,
      "method": "POST",
      "path": "/api/v1/v7/context/entries/ctx-outdated/review",
      "body": {
        "intervalDays": 30
      },
      "unmappedFields": [
        "reviewedAt"
      ],
      "precondition": null,
      "unsupportedReason": null,
      "mappedFields": null,
      "requiresOwnerAction": true,
      "autoApply": false,
      "notes": [
        "The context review route stamps lastReviewedAt from the server clock and cannot accept reviewedAt."
      ]
    }
  ]
};

function cqFixture() { return JSON.parse(JSON.stringify(CQ_FIXTURE)); }
function cqClone(value) { return JSON.parse(JSON.stringify(value)); }

function makeCqServer(options = {}) {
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
    if (ctx.pathname !== CQ_PATH) return ctx.jsonResponse({ error: 'v7 fixture route not found', code: 'test/not-found' }, 404);
    requests.push({ raw: ctx.raw, method: ctx.method, body: ctx.body });
    responseFn = ctx.jsonResponse;
    if (responder) return responder(ctx);
    if (hold) return new Promise((resolve) => pending.push(resolve));
    return ctx.jsonResponse(payload || cqFixture(), 200);
  }
  return {
    requests, respond, pending,
    setResponder(fn) { responder = fn; },
    setHold(value) { hold = value === true; },
    setPayload(value) { payload = value; },
    resolvePending(nextPayload = cqFixture(), status = 200) {
      const resolve = pending.shift();
      assert.ok(resolve, 'expected a held Context Quality request');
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
function cqSectionSlice(html) {
  const start = html.indexOf('data-v7-section="context-quality"');
  assert.ok(start >= 0, 'context-quality section exists in the V7 Controls body');
  const next = html.indexOf('data-v7-section="', start + 20);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

test('Context Quality UI static: additive read-only section, one GET with no request input, no auto-apply control, token-only RTL-safe CSS, real help anchor', () => {
  assert.ok(SOURCE.includes("cqPath: '/api/v1/v7/context/quality'"), 'real route path constant');
  assert.equal((SOURCE.match(/api\(V7_CONTROLS\.cqPath\)/g) || []).length, 1, 'one request call site');
  assert.equal(/api\(V7_CONTROLS\.cqPath,/.test(SOURCE), false, 'no request options supplied');
  assert.equal(/\/api\/v1\/v7\/context\/quality\?/.test(SOURCE), false, 'never appends a query string');
  assert.equal(/post\(V7_CONTROLS\.cqPath|patch\(V7_CONTROLS\.cqPath/.test(SOURCE), false, 'no write for context quality');
  assert.ok(SOURCE.includes('const cqSection = v7CqSectionHtml();'), 'section is composed inside V7 Controls');
  assert.ok(SOURCE.includes('${enforcementSection}${cqSection}'), 'section is appended at the end of the V7 Controls body (after enforcement, preserving the release/stop positional literals)');
  assert.ok(SOURCE.includes('data-v7cq-refresh'), 'one on-demand read control');
  assert.ok(SOURCE.includes('aria-describedby="v3-v7-context-quality-note"'), 'the action is described by the read-only note');
  assert.ok(SOURCE.includes('id="v3-v7-context-quality-note"'), 'note target exists');
  assert.ok(SOURCE.includes('id="v3-v7-context-quality-refresh"'), 'stable control id for focus restoration');
  assert.ok(SOURCE.includes('v7cqRefresh !== undefined'), 'delegated click handler exists');
  assert.ok(SOURCE.includes('[data-v7cq-refresh]'), 'help hook selector includes the context quality control');

  const blockStart = SOURCE.indexOf('// ---- V7.1 P1-08 Context Quality (owner-only, read-only, on-demand)');
  const blockEnd = SOURCE.indexOf('// ---- V7.1 P0-12 Autonomy Qualification');
  assert.ok(blockStart > 0 && blockEnd > blockStart, 'context quality source block found');
  const block = SOURCE.slice(blockStart, blockEnd);
  const viewStart = block.indexOf('function v7CqViewHtml(');
  const sectionStart = block.indexOf('function v7CqSectionHtml(');
  assert.ok(viewStart > 0 && sectionStart > viewStart, 'view/section functions found');
  const viewBlock = block.slice(viewStart, sectionStart);
  assert.equal(/<button|<form|type="submit"/.test(viewBlock), false, 'the report block offers no action button or form (only the separate read toolbar has a button)');
  assert.equal(/api\(|fetch\(|post\(|patch\(/.test(viewBlock), false, 'the report block makes no request at all');
  assert.equal(/autoApply:\s*true|applied:\s*true/.test(viewBlock), false, 'the report block never paints an applied/auto state');
  assert.equal(/Date\.now|new Date\s*\(/.test(viewBlock), false, 'the report block invents no clock');
  assert.equal(/new Date\s*\(/.test(block), false, 'the context quality block never constructs a date');

  const loadStart = block.indexOf('async function loadSettingsV7Cq(');
  const loadBlock = block.slice(loadStart);
  assert.ok(loadBlock.includes('raw = await api(V7_CONTROLS.cqPath);'), 'the loader calls only the zero-argument GET');
  assert.equal(/workspaceId|ownerId|projectId|currentRequirements:|clock:|now:/.test(loadBlock), false, 'the loader supplies no requirement/workspace/clock input');
  assert.equal(/JSON\.stringify\([^)]*\)\s*,\s*\{[^}]*method/.test(loadBlock), false, 'the loader sends no request body/method option');

  for (const phrase of ['Apply correction', 'Apply suggestion', 'Apply now', 'Apply all', 'Run correction', 'Acknowledge correction']) {
    assert.equal(viewBlock.includes(phrase), false, `no action phrase in the report block: ${phrase}`);
  }
  assert.ok(viewBlock.includes('currentRequirements is not observed'), 'honest no-observation fallback caveat remains');
  assert.ok(viewBlock.includes('Current requirements are read from persisted'), 'observed persisted requirement source is named');
  assert.ok(viewBlock.includes('No coverage is inferred beyond these persisted facts'), 'coverage honesty for observed requirements is rendered');
  assert.ok(viewBlock.includes('persisted-state only'), 'honest persisted-state-only label');
  assert.ok(viewBlock.includes('autoApply false'), 'corrections are labelled non-auto-apply');
  assert.ok(viewBlock.includes('never sends them'), 'route hints are labelled text-only');

  // RTL/mobile/token-only CSS block.
  const cssStart = CSS.indexOf('V7.1 P1-08 Context Quality');
  const cssEnd = CSS.indexOf('V7 Data & Memory', cssStart);
  assert.ok(cssStart > 0 && cssEnd > cssStart, 'context quality CSS block exists');
  const cssBlock = CSS.slice(cssStart, cssEnd);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no hard-coded hex colours (dark/light token driven)');
  assert.equal(cssBlock.includes('url(') || cssBlock.includes('@import'), false, 'no external assets');
  assert.equal(/(?:margin|padding)-(?:left|right)\s*:/.test(cssBlock), false, 'no physical left/right margin or padding');
  assert.ok(cssBlock.includes('padding: 0'), 'list reset uses a physical-neutral shorthand');
  assert.ok(cssBlock.includes('minmax(0, 1fr)'), 'mobile grid collapses without overflow');
  assert.ok(cssBlock.includes('@media (max-width: 620px)'), 'phone breakpoint present');
  assert.ok(cssBlock.includes('@media (max-width: 380px)'), 'narrow breakpoint present');
  assert.ok(cssBlock.includes('var(--line)') && cssBlock.includes('var(--surface-2)'), 'theme tokens only');

  // Real help anchor.
  const helpDoc = JSON.parse(readFileSync(new URL('../../../docs/help/shall-help.v1.json', import.meta.url), 'utf8'));
  const hasHelpId = (node) => {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some(hasHelpId);
    if (node.id === 'diagnostics.check') return true;
    return Object.values(node).some(hasHelpId);
  };
  assert.ok(hasHelpId(helpDoc), 'diagnostics.check really exists in the shipped help source');
});

test('Context Quality is on demand: pinned V7 load/poll never calls it; an explicit owner action sends one zero-input GET and paints the real report, provenance, correction hints and limitations', async () => {
  const server = makeCqServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(h.api.settingsV7Ui.blocked, false);
  assert.equal(server.requests.length, 0, 'the pinned four-route load never requests context quality');
  assert.equal(h.api.settingsV7Ui.cq, null, 'no context quality state before an explicit check');

  const before = cqSectionSlice(paintV7Body(h).innerHTML);
  assert.ok(before.includes('data-v7-section="context-quality"'));
  assert.ok(before.includes('aria-labelledby="v3-v7-context-quality-title"'));
  assert.ok(before.includes('id="v3-v7-context-quality-title"'));
  assert.ok(before.includes('data-v7cq-empty="1"'), 'idle state');
  assert.ok(before.includes('id="v3-v7-context-quality-refresh"'));
  assert.ok(before.includes('Check Context Quality'));
  assert.ok(before.includes('Owner-only and read-only'));
  assert.ok(before.includes('aria-describedby="v3-v7-context-quality-note"'), 'button is described by the note');
  assert.ok(before.includes('role="status" aria-live="polite" data-v7cq-live="1"'), 'live status region exists');
  assert.equal(before.includes('data-v7cq-view="1"'), false, 'no report before the owner asks');
  assert.equal(before.includes('data-v7cq-loading="1"'), false);

  // The 15 s poll and the pinned toolbar Refresh still read only the four routes.
  server.requests.length = 0;
  const pollTimer = h.pendingTimers(15000).find((timer) => !timer.cleared);
  assert.ok(pollTimer, 'a 15 s V7 poll timer is scheduled');
  await h.runTimer(pollTimer);
  await waitFor(() => !h.api.settingsV7Ui.loading, 'poll finishes');
  assert.equal(server.requests.length, 0, 'the poll never requests context quality');
  clickView(h, { v7Refresh: '' });
  await waitFor(() => !h.api.settingsV7Ui.loading, 'manual V7 refresh finishes');
  assert.equal(server.requests.length, 0, 'the pinned V7 Refresh never requests context quality');

  h.fetchDetails.length = 0;
  clickView(h, { v7cqRefresh: '' });
  await waitFor(() => h.api.settingsV7Ui.cq && !h.api.settingsV7Ui.cqLoading, 'context quality loaded');
  const cqFetches = h.fetchDetails.filter((call) => String(call.raw).includes('/api/v1/v7/context/quality'));
  assert.deepEqual(cqFetches, [{ raw: CQ_PATH, method: 'GET', body: null }], 'exactly one GET with no query string and no body');
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].raw, CQ_PATH);
  assert.equal(server.requests[0].method, 'GET');
  assert.equal(server.requests[0].body, null);
  assert.equal(h.fetchDetails.some((call) => call.method !== 'GET' && String(call.raw).includes('/api/v1/v7/context/quality')), false, 'no write request');
  assert.equal(h.api.settingsV7Ui.cqError, null);
  assert.ok(h.api.settingsV7Ui.cqLoadedAt > 0);

  const ui = h.api.settingsV7Ui.cq;
  assert.equal(ui.schema, 'shall.contextQualityRoute.response.v1');
  assert.equal(ui.report.corrections.length, 2);
  assert.equal(ui.provenance.state.digestVerified, true);

  const html = paintV7Body(h).innerHTML;
  const section = cqSectionSlice(html);
  assert.ok(section.includes('data-v7cq-view="1"'));
  assert.ok(section.includes('data-v7cq-assessed-at="2026-12-23T00:00:00.000Z"'));
  assert.ok(section.includes('data-v7cq-digest-verified="true"'));
  assert.ok(section.includes(`<time datetime="2026-12-23T00:00:00.000Z" data-v7cq-assessed="1">2026-12-23T00:00:00.000Z</time>`));
  assert.ok(section.includes('<h4 id="v3-v7-context-quality-title">Context Quality</h4>'));
  assert.ok(section.includes('data-v7cq-kpi="entries"'));
  assert.ok(section.includes('3 of 3'), 'assessed entries shown');
  assert.ok(section.includes('data-v7cq-kpi="corrections"'));
  assert.ok(section.includes('data-v7cq-kpi="requirements"'));
  assert.equal(section.includes('currentRequirements is not observed'), false,
    'the observed-zero payload is not described as unobserved');
  const requirementsKpi = section.slice(
    section.indexOf('data-v7cq-kpi="requirements"'),
    section.indexOf('data-v7cq-kpi="digest"'),
  );
  assert.ok(requirementsKpi.includes('data-v7cq-kpi-observed="true"'), 'the KPI marks the requirement observation as real');
  assert.ok(requirementsKpi.includes('<span class="muted small">Current requirements observed</span><strong>0 observed</strong>'),
    'an observed zero renders as "0 observed", not as not observed');
  assert.equal(requirementsKpi.includes('<strong>0</strong>'), false, 'no bold zero can be read as a verified requirement count');
  assert.ok(requirementsKpi.includes('From persisted <code>prompt_requirements</code>'),
    'the KPI names the persisted requirement observation source');
  assert.equal(requirementsKpi.includes('not observed'), false, 'a real observed zero is not labelled not observed');
  assert.ok(requirementsKpi.includes('provenance.requirements.total 0'), 'requirement provenance total stays visible');
  assert.ok(section.includes('persisted-state only'));
  assert.ok(section.includes('data-v7cq-kpi="digest"'));
  assert.ok(section.includes('digest verified'));
  assert.ok(section.includes('data-v7cq-honesty="1"'));
  assert.ok(section.includes('data-v7cq-issue-counts="1"'));
  for (const key of ['outdated', 'expired', 'missingEvidence', 'superseded', 'lowTrust', 'missingTrust', 'stale', 'unknownDates', 'contradictoryEntries', 'contradictionGroups', 'exactDuplicateGroups', 'nearDuplicateGroups', 'crossScopeDuplicateGroups', 'coverageGaps', 'corrections']) {
    assert.ok(section.includes(`data-v7cq-issue-count="${key}"`), `issue count ${key}`);
  }
  assert.ok(section.includes('data-v7cq-issue-count="outdated"'));
  assert.ok(/data-v7cq-issue-count="outdated"[^>]*>.*?<strong>1<\/strong>/.test(section), 'outdated count is 1');
  assert.ok(section.includes('data-v7cq-items="outdated"'));
  assert.ok(section.includes('ctx-outdated'), 'outdated entry id is shown');
  assert.ok(section.includes('ctx-missing-topic'), 'coverage gap entry id is shown');
  assert.ok(section.includes('data-v7cq-items="duplicates"'));
  assert.ok(section.includes('data-v7cq-items="audit"'));
  assert.ok(section.includes('data-v7cq-digest="1"'));
  assert.equal((section.match(/data-v7cq-correction="/g) || []).length, 2, 'both correction suggestions render');
  assert.ok(section.includes('data-v7cq-correction="corr-000001"'));
  assert.ok(section.includes('data-v7cq-correction="corr-000002"'));
  assert.ok(section.includes('requiresOwnerAction: true · autoApply: false · applied: false'));
  assert.equal((section.match(/data-v7cq-route="/g) || []).length, 2, 'both route hints render');
  assert.ok(section.includes('data-v7cq-route="corr-000001"'));
  assert.ok(section.includes('data-v7cq-route="corr-000002"'));
  assert.ok(section.includes('data-v7cq-route-supported="true"'));
  assert.ok(section.includes('/api/v1/v7/context/entries/ctx-missing-topic/edit'), 'hint path shown as text');
  assert.ok(section.includes('/api/v1/v7/context/entries/ctx-outdated/review'));
  assert.ok(section.includes('never sends them'), 'route hints labelled text-only');
  assert.ok(section.includes('data-v7cq-provenance="1"'));
  assert.ok(section.includes('shall.contextManager.state.v1'), 'state schema shown');
  assert.ok(section.includes('State revision'));
  assert.ok(section.includes('data-v7cq-provenance-notes="1"'));
  assert.ok(section.includes('data-v7cq-provenance-entries="1"'));
  assert.ok(section.includes('data-v7cq-limitations="1"'));
  assert.equal((section.match(/data-v7cq-limitation="1"/g) || []).length, CQ_FIXTURE.limitations.length, 'all route limitations render');
  assert.ok(section.includes('Read-only · persisted-state only.'));
  assert.ok(section.includes('not a provider token count'));
  assert.ok(section.includes('data-v7cq-caveat="1"'));
  assert.ok(section.includes('id="v3-v7-cq-issues-title"'));
  assert.ok(section.includes('id="v3-v7-cq-corrections-title"'));
  assert.ok(section.includes('id="v3-v7-cq-routes-title"'));
  assert.ok(section.includes('id="v3-v7-cq-provenance-title"'));
  assert.ok(section.includes('id="v3-v7-cq-limitations-title"'));
  for (const id of ['v3-v7-cq-issues-title', 'v3-v7-cq-corrections-title', 'v3-v7-cq-routes-title', 'v3-v7-cq-provenance-title', 'v3-v7-cq-limitations-title']) {
    assert.ok(section.includes(`aria-labelledby="${id}"`), `section labelled by ${id}`);
  }
  // The only control is the separate read toolbar button; the report block has no action control.
  const viewHtml = section.slice(section.indexOf('data-v7cq-view="1"'));
  assert.equal(/<button/.test(viewHtml), false, 'no action button inside the report block');
  assert.equal(/<a\b/.test(viewHtml), false, 'no clickable route or correction link inside the report block');
  assert.equal(/<form|type="submit"/.test(viewHtml), false, 'no form inside the report block');
  assert.ok(section.includes('Refresh Context Quality'), 'button label after load');
  assert.ok(section.includes('Last checked by this page:'), 'page read time shown');

  // Negative forged/dishonest payloads are refused, not painted.
  const good = cqFixture();
  assert.equal(h.api.v7CqCheckedPayload(good).error, undefined);
  const dishonestShapes = [
    null,
    { ok: true },
    { ...good, schema: 'shall.contextQualityRoute.response.v0' },
    { ...good, version: 2 },
    { ...good, readOnly: false },
    { ...good, autoApply: true },
    { ...good, route: { method: 'POST', path: CQ_PATH } },
    { ...good, route: { method: 'GET', path: `${CQ_PATH}?x=1` } },
    { ...good, actor: { source: 'verified_session', userId: '', accountId: 'a' } },
    { ...good, report: { ...good.report, schema: 'shall.contextQuality.report.v0' } },
    { ...good, report: { ...good.report, readOnly: false } },
    { ...good, report: { ...good.report, autoApply: true } },
    { ...good, report: { ...good.report, assessedAt: 'not-a-time' } },
    { ...good, report: { ...good.report, corrections: [{ ...good.report.corrections[0], autoApply: true }, good.report.corrections[1]] } },
    { ...good, report: { ...good.report, corrections: [{ ...good.report.corrections[0], applied: true }, good.report.corrections[1]] } },
    { ...good, report: { ...good.report, corrections: [{ ...good.report.corrections[0], requiresOwnerAction: false }, good.report.corrections[1]] } },
    { ...good, report: { ...good.report, corrections: good.report.corrections.slice(0, 1) } },
    { ...good, correctionRoutes: [{ ...good.correctionRoutes[0], autoApply: true }, good.correctionRoutes[1]] },
    { ...good, correctionRoutes: [{ ...good.correctionRoutes[0], requiresOwnerAction: false }, good.correctionRoutes[1]] },
    { ...good, correctionRoutes: [{ ...good.correctionRoutes[0], correctionId: 'other' }, good.correctionRoutes[1]] },
    { ...good, correctionRoutes: [{ ...good.correctionRoutes[0], schema: 'x' }, good.correctionRoutes[1]] },
    { ...good, provenance: { ...good.provenance, state: { ...good.provenance.state, digestVerified: 'yes' } } },
    { ...good, provenance: { ...good.provenance, schema: 'x' } },
    { ...good, limitations: 'none' },
    { ...good, limitations: [1] },
    { ...good, report: { ...good.report, outdated: 'not-an-array' } },
    { ...good, report: { ...good.report, currentRequirements: null } },
    { ...good, report: { ...good.report, duplicates: { exact: [] } } },
  ];
  for (const invalid of dishonestShapes) {
    assert.ok(h.api.v7CqCheckedPayload(invalid).error, `invalid shape refused: ${JSON.stringify(invalid)?.slice(0, 140)}`);
  }

  // A forged 200 payload with autoApply/applied true is refused end to end.
  server.setResponder(({ jsonResponse }) => jsonResponse({
    ...good,
    report: { ...good.report, corrections: [{ ...good.report.corrections[0], applied: true }, good.report.corrections[1]] },
  }, 200));
  assert.equal(await h.api.loadSettingsV7Cq(), false);
  assert.equal(h.api.settingsV7Ui.cq, null);
  assert.equal(h.api.settingsV7Ui.cqError.kind, 'invalid');
  let forgedHtml = paintV7Body(h).innerHTML;
  assert.ok(forgedHtml.includes('Unexpected runtime response'), 'forged payload becomes an alert');
  assert.equal(forgedHtml.includes('data-v7cq-view="1"'), false, 'forged payload never paints a view');
  assert.equal(forgedHtml.includes('corr-000001'), false, 'no forged correction text painted');

  // XSS: every rendered string is escaped.
  const attack = cqClone(CQ_FIXTURE);
  attack.report.outdated[0].id = '<script>alert("id")</script>';
  attack.report.outdated[0].topic = '<img src=x onerror=alert(1)>';
  attack.limitations.push('<svg onload=alert(2)>');
  attack.provenance.notes.push('<b onmouseover=alert(3)>note</b>');
  attack.correctionRoutes[0].path = '/x"><script>alert(4)</script>';
  attack.report.corrections[0].payload.suggestedFields = ['<iframe srcdoc="<script>alert(5)</script>">'];
  assert.equal(h.api.v7CqCheckedPayload(attack).error, undefined, 'strings are data; escaping is a render concern');
  const escaped = h.api.v7CqViewHtml(attack);
  assert.equal(escaped.includes('<script>'), false, 'no raw script tag in rendered report');
  assert.equal(escaped.includes('<img '), false, 'no raw img tag in rendered report');
  assert.equal(escaped.includes('<svg'), false, 'no raw svg tag in rendered notice/limitations');
  assert.equal(escaped.includes('<iframe'), false, 'no raw iframe in rendered payload');
  assert.ok(escaped.includes('&lt;script&gt;alert(&quot;id&quot;)&lt;/script&gt;'), 'script text is escaped and shown as data');
  assert.ok(escaped.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('Context Quality loading is not optimistic: a held response shows loading + an announced, still-focusable control and no report; a second click sends nothing; failure clears any previous view', async () => {
  const server = makeCqServer({ hold: true });
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');
  assert.equal(server.requests.length, 0);

  clickView(h, { v7cqRefresh: '' });
  await tick();
  assert.equal(server.pending.length, 1, 'one request is in flight');
  assert.equal(h.api.settingsV7Ui.cqLoading, true);
  assert.equal(h.api.settingsV7Ui.cq, null);
  let html = paintV7Body(h).innerHTML;
  let section = cqSectionSlice(html);
  assert.ok(html.includes('data-v7cq-loading="1"'));
  assert.ok(section.includes('role="status"'));
  assert.ok(section.includes('Checking…'));
  assert.ok(/id="v3-v7-context-quality-refresh"[^>]*aria-disabled="true"/.test(section), 'the only control is announced disabled while reading, yet stays focusable');
  assert.ok(section.includes('aria-live="polite"'), 'live region exists while loading');
  assert.equal(section.includes('data-v7cq-view="1"'), false, 'no report painted before the server answers');
  assert.equal(section.includes('data-v7cq-empty="1"'), false, 'idle placeholder replaced by honest loading');
  assert.equal(section.includes('ctx-outdated'), false, 'no guessed report entry while loading');

  // A second click while loading is a no-op (the button is aria-disabled too).
  clickView(h, { v7cqRefresh: '' });
  h.api.refreshSettingsV7Cq();
  await tick();
  assert.equal(server.requests.length, 1, 'still exactly one in-flight request');
  assert.equal(server.pending.length, 1);

  server.resolvePending();
  await waitFor(() => !h.api.settingsV7Ui.cqLoading && h.api.settingsV7Ui.cq, 'held response resolves');
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7cq-view="1"'));
  assert.ok(html.includes('ctx-outdated'));

  // Next refresh holds again: the previous report is cleared, not shown stale.
  server.setHold(true);
  clickView(h, { v7cqRefresh: '' });
  await tick();
  assert.equal(server.pending.length, 1);
  html = paintV7Body(h).innerHTML;
  assert.equal(html.includes('data-v7cq-view="1"'), false, 'stale report removed while re-reading');
  assert.equal(html.includes('ctx-outdated'), false, 'no stale report text remains');
  assert.ok(html.includes('data-v7cq-loading="1"'));

  // 503 resolves the held request: fail closed, only the alert remains.
  server.resolvePending({ error: 'context quality is unavailable: persisted context state failed validation', code: 'context_quality_route/state_corrupt' }, 503);
  await waitFor(() => !h.api.settingsV7Ui.cqLoading, '503 settles');
  assert.equal(h.api.settingsV7Ui.cq, null);
  assert.equal(h.api.settingsV7Ui.cqError.kind, 'unavailable');
  assert.equal(h.api.settingsV7Ui.cqError.status, 503);
  html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('data-v7cq-error="1"'));
  assert.ok(html.includes('data-v7-error="context-quality"'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('503'));
  assert.equal(html.includes('data-v7cq-view="1"'), false);
  assert.equal(html.includes('ctx-outdated'), false, '503 clears the previous live view');
  assert.ok(html.includes('Check Context Quality'), 'control becomes usable again after the error');
  assert.equal(html.includes('data-v7cq-empty="1"'), false, 'error is not disguised as idle');
});

test('Context Quality fails closed on 401/403/405/404/500/503 and invalid or forged payloads; non-owners send nothing and owner-block transitions clear it', async () => {
  const server = makeCqServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');

  // First a real success to prove every failure below removes stale data.
  await h.api.loadSettingsV7Cq();
  assert.ok(h.api.settingsV7Ui.cq);
  assert.ok(paintV7Body(h).innerHTML.includes('data-v7cq-view="1"'));

  const cases = [
    { status: 401, body: { error: 'not signed in', code: 'auth/not-signed-in', readOnly: true }, kind: 'owner', expect: /sign in with the instance owner/i },
    { status: 403, body: { error: 'context quality is restricted to the instance owner', code: 'authz/route-not-wired', readOnly: true }, kind: 'owner', expect: /not the instance owner/i },
    { status: 405, body: { error: 'method not allowed; use GET', code: 'context_quality_route/method_not_allowed' }, kind: 'error', expect: /405/ },
    { status: 404, body: { error: 'not found' }, kind: 'unsupported', expect: /not supported by this runtime \(404\)/i },
    { status: 500, body: { error: 'context quality route failed', code: 'context_quality_route/internal_error' }, kind: 'error', expect: /500/ },
    { status: 503, body: { error: 'context quality is unavailable: persisted context state failed validation', code: 'context_quality_route/state_corrupt', readOnly: true }, kind: 'unavailable', expect: /503/ },
  ];
  for (const scenario of cases) {
    server.setResponder(({ jsonResponse }) => jsonResponse(scenario.body, scenario.status));
    const ok = await h.api.loadSettingsV7Cq();
    assert.equal(ok, false, `status ${scenario.status} reports failure`);
    const ui = h.api.settingsV7Ui;
    assert.equal(ui.cqLoading, false);
    assert.equal(ui.cq, null, `status ${scenario.status} clears the report`);
    assert.equal(ui.cqLoadedAt, null);
    assert.equal(ui.cqError.kind, scenario.kind, `status ${scenario.status} error kind`);
    assert.match(ui.cqError.message, scenario.expect);
    const html = paintV7Body(h).innerHTML;
    assert.ok(html.includes('data-v7cq-error="1"'), `status ${scenario.status} renders an alert`);
    assert.ok(html.includes('role="alert"'));
    assert.equal(html.includes('data-v7cq-view="1"'), false, `status ${scenario.status} leaves no stale report`);
    assert.equal(html.includes('ctx-outdated'), false, `status ${scenario.status} leaves no stale report text`);
    assert.equal(html.includes('data-v7cq-empty="1"'), false);
  }

  // 200 with an invalid or forged shape is refused, never painted.
  const good = cqFixture();
  server.setResponder(({ jsonResponse }) => jsonResponse({ ...good, report: { ...good.report, autoApply: true } }, 200));
  assert.equal(await h.api.loadSettingsV7Cq(), false);
  assert.equal(h.api.settingsV7Ui.cq, null);
  assert.equal(h.api.settingsV7Ui.cqError.kind, 'invalid');
  let html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('Unexpected runtime response'));
  assert.equal(html.includes('data-v7cq-view="1"'), false);

  // A 403 on refresh keeps the section failed closed (no stale live view).
  server.setResponder(({ jsonResponse }) => jsonResponse(good, 200));
  await h.api.loadSettingsV7Cq();
  assert.ok(h.api.settingsV7Ui.cq);
  server.setResponder(({ jsonResponse }) => jsonResponse({ error: 'context quality is restricted to the instance owner', code: 'authz/route-not-wired' }, 403));
  assert.equal(await h.api.loadSettingsV7Cq(), false);
  assert.equal(h.api.settingsV7Ui.cq, null);
  assert.equal(h.api.settingsV7Ui.cqError.kind, 'owner');
  assert.equal(paintV7Body(h).innerHTML.includes('data-v7cq-view="1"'), false);

  // A positively identified non-owner sends nothing at all.
  const server2 = makeCqServer();
  const h2 = createHarness({ url: CODE_BOOT, onV7: server2.respond });
  await boot(h2);
  h2.api.state.auth.phase = 'signed_in';
  h2.api.state.auth.user = { isInstanceOwner: false };
  await h2.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  await tick();
  assert.equal(server2.requests.length, 0, 'non-owner never requests context quality');
  assert.equal(h2.fetchCalls.filter((call) => String(call).includes('/api/v1/v7/')).length, 0, 'non-owner sends no V7 request at all');
  assert.equal(h2.api.settingsV7Ui.blocked, true);
  assert.equal(await h2.api.loadSettingsV7Cq(), false, 'direct non-owner call is refused');
  assert.equal(server2.requests.length, 0);
  html = paintV7Body(h2).innerHTML;
  assert.ok(html.includes('data-v7-blocked="1"'));
  assert.equal(html.includes('data-v7cq'), false, 'blocked owner-only card contains no context quality section');

  // An owner-block transition clears a previously loaded context quality report.
  const server3 = makeCqServer();
  const h3 = createHarness({ url: CODE_BOOT, onV7: server3.respond });
  await enterSettings(h3);
  await waitFor(() => h3.api.settingsV7Ui.loaded && !h3.api.settingsV7Ui.loading, 'V7 controls load');
  await h3.api.loadSettingsV7Cq();
  assert.ok(h3.api.settingsV7Ui.cq, 'loaded before the owner block');
  h3.api.state.auth.phase = 'signed_in';
  h3.api.state.auth.user = { isInstanceOwner: false };
  await h3.api.loadSettingsV7();
  assert.equal(h3.api.settingsV7Ui.blocked, true);
  assert.equal(h3.api.settingsV7Ui.cq, null, 'owner block clears context quality state');
  html = paintV7Body(h3).innerHTML;
  assert.ok(html.includes('data-v7-owner-only-blocked="1"'));
  assert.equal(html.includes('data-v7cq'), false);
});

test('Context Quality retry succeeds after a failure and the report returns from the server, never a cached copy', async () => {
  const server = makeCqServer();
  const h = createHarness({ url: CODE_BOOT, onV7: server.respond });
  await enterSettings(h);
  await waitFor(() => h.api.settingsV7Ui.loaded && !h.api.settingsV7Ui.loading, 'V7 controls load');

  server.setResponder(({ jsonResponse }) => jsonResponse({ error: 'context quality route failed', code: 'context_quality_route/internal_error' }, 500));
  assert.equal(await h.api.loadSettingsV7Cq(), false);
  assert.equal(h.api.settingsV7Ui.cq, null);
  server.setResponder(null);
  assert.equal(await h.api.loadSettingsV7Cq(), true);
  assert.ok(h.api.settingsV7Ui.cq);
  assert.equal(h.api.settingsV7Ui.cqError, null);
  assert.equal(paintV7Body(h).innerHTML.includes('data-v7cq-error="1"'), false);

  // A later successful read replaces the earlier report with the new server payload.
  const second = cqFixture();
  second.report.summary.entries = 7;
  second.report.summary.assessedEntries = 5;
  server.setPayload(second);
  assert.equal(await h.api.loadSettingsV7Cq(), true);
  const html = paintV7Body(h).innerHTML;
  assert.ok(html.includes('5 of 7'), 'live report reflects the latest server answer');
  assert.equal(server.requests.length, 3, 'three explicit reads were sent');
  assert.equal(server.requests.every((request) => request.method === 'GET' && request.raw === CQ_PATH && request.body === null), true, 'every read is a bare GET');
});

// ---------------------------------------------------------------------------
// Opt-in live proof: a real temp runtime (in-memory SQLite through all
// migrations, fresh temp dataDir, dynamic loopback port, loopback test IdP)
// + real headless Chromium. Run explicitly from the repo root:
//
//   SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1 \
//   SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E_EVIDENCE=reports/evidence/v10-p108-context-quality-ui-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-p108-context-quality-ui.test.js
//
// The runtime is the real createApp with its real context-quality route and
// real ContextManager state created through the owner HTTP routes. No context
// text sentinel is echoed. The only emulated response is the 503 fail-closed
// step (Playwright route.fulfill with the route's content-free 503 envelope),
// recorded as `emulatedResponses: true`.
// ---------------------------------------------------------------------------
const LIVE_RUN = process.env.SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E === '1';
const LIVE_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const LIVE_SCREENSHOT_DIR_RAW = process.env.SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E_SCREENSHOT_DIR || '';
const LIVE_EVIDENCE_RAW = process.env.SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V10 P1-08 Context Quality UI E2E: set SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1'
  : (livePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const LIVE_AUTH_CLIENT_ID = '1234567890-w457cq.apps.googleusercontent.com';
const LIVE_AUTH_CLIENT_SECRET = ['w457', 'cq-ui', 'live-test-only-secret'].join('-');
const LIVE_AUTH_ISSUER = 'https://accounts.google.com';
const LIVE_OWNER_DISPLAY_NAME = 'W457 Context Quality UI Owner';
const LIVE_OWNER_USER = Object.freeze({
  sub: 'google-sub-w457-cq-owner', email: 'w457-cq-owner@example.invalid',
  email_verified: true, name: LIVE_OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w457-owner.png',
});
const LIVE_SECOND_USER = Object.freeze({
  sub: 'google-sub-w457-cq-second', email: 'w457-cq-second@example.invalid',
  email_verified: true, name: 'W457 CQ UI Second', picture: 'https://example.invalid/w457-second.png',
});
const LIVE_NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const LIVE_DAY_MS = 24 * 60 * 60 * 1000;
const LIVE_SENTINEL = 'W457_CQ_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED';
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
      verifiedAt: new Date().toISOString(), method: 'w457-cq-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: LIVE_AUTH_ISSUER, subject, idempotencyKey: `w457-cq-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w457-cq-live-verified-identity' } });
}
function liveCreateSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run('o_w457_cq_second', owner.tenant_id, 'W457 CQ Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w457_cq_second', owner.tenant_id, 'w457-cq-second@example.invalid', 'W457 CQ Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run('o_w457_cq_second', 'u_w457_cq_second', 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run('w_w457_cq_second', 'o_w457_cq_second', 'W457 CQ Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run('p_w457_cq_second', 'w_w457_cq_second', 'W457 CQ Second Project', 'greenfield', 'active');
  return 'u_w457_cq_second';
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

test('Context Quality live E2E — real temp runtime + loopback IdP + Chromium: owner on-demand GET renders report/provenance/routes/limitations, no auto-apply, 401/403/405 authz, 503 clears, dark/RTL/mobile', { skip: LIVE_SKIP }, async () => {
  const { chromium } = livePlaywright;
  const startedAt = new Date().toISOString();
  const screenshotDir = LIVE_SCREENSHOT_DIR_RAW ? resolve(process.cwd(), LIVE_SCREENSHOT_DIR_RAW) : null;
  const evidencePath = LIVE_EVIDENCE_RAW ? resolve(process.cwd(), LIVE_EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w457-cq-owner@shall.test';
  process.env.SHALL_OWNER_NAME = LIVE_OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v10-p108-context-quality-ui-live-e2e',
    status: 'BUILT · FIXTURE_TESTED — owner-only Context Quality UI over the real route; persisted-state-only report; not a quality certification',
    task: 'SW-457/P1-08/H05',
    branch: 'swarm/v71-p108-context-quality-ui',
    baseCommit: '1bd74817',
    startedAt, finishedAt: null, ok: false,
    envGated: true,
    browser: null,
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + loopback test IdP' },
    route: { path: CQ_PATH, method: 'GET' },
    emulatedResponses: [{ kind: 'emulated-503', how: 'Playwright route.fulfill with the route content-free 503 envelope', why: 'prove the UI fail-closed reaction without corrupting the real runtime' }],
    checks: {},
    screenshots: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440x900 + mobile 390x844 viewport emulation only; no physical phone, native WKWebView or screen-reader certification is claimed.',
      'The UI is a read-only consumer of the real owner route. The report is persisted-state-only: currentRequirements are observed from persisted owner-initiated project-scoped prompt_requirements (contentHash only, no wording); retrieval metadata and coverage expectations are still not observed. No correction is applied, approved, edited, pinned, revoked, expired, deleted or rebuilt.',
      'The 503 fail-closed step is an emulated response (Playwright route.fulfill with the real route 503 envelope), labelled in the evidence. 401/403/405 are real node-level auth answers; non-owner UI is a real signed-in second account.',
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
  let context2 = null;
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;
  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w457-cq-ui-'));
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
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp, v7Now: () => LIVE_NOW_MS, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0 });
    await liveLinkOwner(runtime, { subject: LIVE_OWNER_USER.sub });
    const secondUserId = liveCreateSecondAccount(runtime);
    await liveLinkOwner(runtime, { subject: LIVE_SECOND_USER.sub, ownerUserId: secondUserId });
    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // --- real node-level auth + route contract -----------------------------
    const ownerCookie = await liveNodeSignIn(runtime.app);
    const otherCookie = await liveNodeSignIn(runtime.app, { params: { test_user: '1' } });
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

    // Real persisted ContextManager state (metadata + raw sentinel content that
    // must never come back from the route or the UI).
    const projectRes = await ownerRequest('POST', '/api/v1/projects', { workspaceId: runtime.bootstrap.workspaceId, name: 'W457 CQ live project' });
    assert.ok(projectRes.status >= 200 && projectRes.status < 300, `project create failed: ${projectRes.status} ${projectRes.text.slice(0, 300)}`);
    const projectId = projectRes.body.project.id;
    const createEntry = async (id, fields) => {
      const result = await ownerRequest('POST', '/api/v1/v7/context/entries', {
        id, layer: 'project_knowledge', category: 'decision', scope: { projectId }, approved: true, pinned: false, ...fields,
      });
      assert.ok(result.status >= 200 && result.status < 300, `context entry ${id} create failed: ${result.status} ${result.text.slice(0, 300)}`);
      return result;
    };
    await createEntry('ctx-outdated', {
      topic: 'outdated-topic', title: `${LIVE_SENTINEL}_TITLE`, content: `${LIVE_SENTINEL}_BODY`,
      reviewAt: new Date(LIVE_NOW_MS - 2 * LIVE_DAY_MS).toISOString(), reviewIntervalDays: 30,
    });
    await createEntry('ctx-missing-topic', { title: 'W457 missing topic title', content: 'W457 missing topic body' });

    let apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`, { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200, await apiRes.clone().text());
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayload = await apiRes.json();
    assert.equal(realPayload.schema, 'shall.contextQualityRoute.response.v1');
    assert.equal(realPayload.readOnly, true);
    assert.equal(realPayload.autoApply, false);
    assert.equal(realPayload.route.path, CQ_PATH);
    assert.equal(realPayload.report.schema, 'shall.contextQuality.report.v1');
    assert.equal(realPayload.report.currentRequirements.length, 0, 'no prompt requirement was seeded in this scenario');
    assert.equal(realPayload.provenance.requirements.total, 0);
    assert.equal(realPayload.provenance.requirements.observed, true, 'the real reader observed the requirement table');
    assert.equal(realPayload.provenance.requirements.source, 'prompt_requirements');
    assert.equal(realPayload.provenance.state.digestVerified, true);
    assert.ok(realPayload.report.corrections.length > 0, 'real seed yields correction suggestions');
    assert.equal(realPayload.correctionRoutes.length, realPayload.report.corrections.length);
    assert.equal(realPayload.limitations.length, 7);
    assert.equal(JSON.stringify(realPayload).includes(LIVE_SENTINEL), false, 'raw context text never appears in the route payload');
    assert.ok(realPayload.report.outdated.some((entry) => entry.id === 'ctx-outdated'));
    evidence.checks.realRoute = {
      ownerGet: 200,
      schema: realPayload.schema,
      assessedAt: realPayload.report.assessedAt,
      entries: realPayload.report.summary.entries,
      assessedEntries: realPayload.report.summary.assessedEntries,
      outdated: realPayload.report.summary.issueCounts.outdated,
      corrections: realPayload.report.corrections.length,
      correctionRoutes: realPayload.correctionRoutes.length,
      limitations: realPayload.limitations.length,
      digestVerified: realPayload.provenance.state.digestVerified,
      currentRequirements: realPayload.report.currentRequirements.length,
      requirementProvenanceTotal: realPayload.provenance.requirements.total,
      requirementObserved: realPayload.provenance.requirements.observed,
      requirementSource: realPayload.provenance.requirements.source,
      correctionsRequiredOwnerAction: realPayload.report.corrections.every((c) => c.requiresOwnerAction === true && c.autoApply === false && c.applied === false),
      routesAutoApplyFalse: realPayload.correctionRoutes.every((h) => h.requiresOwnerAction === true && h.autoApply === false),
    };

    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`, { headers: { cookie: otherCookie } });
    assert.equal(apiRes.status, 403, await apiRes.clone().text());
    const forbidden = await apiRes.json();
    assert.equal(forbidden.code, 'authz/route-not-wired');
    assert.equal('report' in forbidden, false, '403 returns no report');
    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`);
    assert.equal(apiRes.status, 401);
    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}`, {
      method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(apiRes.status, 405);
    const allowHeader = apiRes.headers.get('allow') || '';
    assert.match(allowHeader, /GET/);
    assert.equal('report' in (await apiRes.json()), false, 'refused write returns no report');
    evidence.checks.authMatrix = { ownerGet: 200, nonOwnerGet: 403, signedOutGet: 401, ownerPost: 405, allow: allowHeader };

    // Request-supplied query values never change the report or get echoed.
    const spoofQuery = '?currentRequirements=ATTACK&now=2030-01-01T00:00:00.000Z&workspaceId=ATTACK&projectId=ATTACK';
    apiRes = await runtime.app.request(`http://localhost${CQ_PATH}${spoofQuery}`, { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200);
    const spoof = await apiRes.json();
    assert.deepEqual(spoof.report, realPayload.report, 'query inputs never change the report');
    assert.deepEqual(spoof.correctionRoutes, realPayload.correctionRoutes, 'query inputs never change correction hints');
    assert.equal(JSON.stringify(spoof).includes('ATTACK'), false, 'query values never echo');
    evidence.checks.requestInputRefused = { queryAccepted: true, reportEqual: true, attackerValuesEchoed: false, currentRequirements: spoof.report.currentRequirements.length };

    // --- real Chromium owner flow ------------------------------------------
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const cqRequestDetails = [];
    page.on('request', (req) => {
      if (req.url().includes(CQ_PATH)) cqRequestDetails.push({ url: req.url(), method: req.method(), postData: req.postData() });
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
    await page.waitForSelector('#v3-settings-v7-body [data-v7cq-refresh]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await liveSettleNetwork(page);
    await liveSleep(250);

    assert.equal(cqRequestDetails.length, 0, 'boot + V7 load + nav never request context quality');
    const idle = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7cq-empty="1"]')),
      button: Boolean(document.querySelector('[data-v7cq-refresh]')),
      buttonLabel: (document.querySelector('[data-v7cq-refresh]')?.innerText || '').trim(),
      text: document.querySelector('[data-v7-section="context-quality"]')?.innerText || '',
    }));
    assert.equal(idle.view, false);
    assert.equal(idle.empty, true);
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check Context Quality/);
    evidence.checks.onDemandBeforeClick = { ...idle, cqRequests: cqRequestDetails.length };

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollCqIntoView = async () => {
      await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector('[data-v7-section="context-quality"]');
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
    await scrollCqIntoView();
    await shot('v10-p108-context-quality-idle-desktop.png');

    // Keyboard activation: focus the read control and press Enter. The same
    // delegated click handler runs; no separate keyboard path is invented.
    await page.locator('[data-v7cq-refresh]').focus();
    const [readResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET', { timeout: 30000 }),
      page.keyboard.press('Enter'),
    ]);
    assert.equal(readResponse.status(), 200);
    const uiPayload = await readResponse.json();
    await page.waitForSelector('[data-v7cq-view="1"]', { state: 'visible', timeout: 20000 });

    const rendered = await page.evaluate(() => {
      const root = document.querySelector('[data-v7cq-view="1"]');
      const view = document.querySelector('#v3-view');
      const button = document.querySelector('[data-v7cq-refresh]');
      const issueCounts = [...document.querySelectorAll('[data-v7cq-issue-count]')].map((el) => ({
        key: el.getAttribute('data-v7cq-issue-count'), text: el.textContent.trim(),
      }));
      return {
        assessedAtAttr: root.getAttribute('data-v7cq-assessed-at'),
        digestVerified: root.getAttribute('data-v7cq-digest-verified'),
        text: root.innerText,
        kpiEntries: document.querySelector('[data-v7cq-kpi="entries"]')?.innerText || '',
        kpiRequirements: document.querySelector('[data-v7cq-kpi="requirements"]')?.innerText || '',
        kpiRequirementsValue: document.querySelector('[data-v7cq-kpi="requirements"] strong')?.textContent || '',
        issueCounts,
        correctionCount: document.querySelectorAll('[data-v7cq-correction]').length,
        correctionIds: [...document.querySelectorAll('[data-v7cq-correction]')].map((el) => el.getAttribute('data-v7cq-correction')),
        routeCount: document.querySelectorAll('[data-v7cq-route]').length,
        limitationCount: document.querySelectorAll('[data-v7cq-limitation="1"]').length,
        provenancePresent: Boolean(document.querySelector('[data-v7cq-provenance="1"]')),
        provenanceText: document.querySelector('[data-v7cq-provenance="1"]')?.innerText || '',
        viewButtons: root.querySelectorAll('button').length,
        viewLinks: root.querySelectorAll('a').length,
        viewForms: root.querySelectorAll('form').length,
        headingText: document.querySelector('#v3-v7-context-quality-title')?.textContent || '',
        subheadings: [...root.querySelectorAll('h5[id]')].map((el) => el.id),
        labelled: [...root.querySelectorAll('section[aria-labelledby]')].map((el) => el.getAttribute('aria-labelledby')),
        activeId: document.activeElement?.id || '',
        ariaDescribedBy: button?.getAttribute('aria-describedby') || '',
        live: document.querySelector('[data-v7cq-live]')?.getAttribute('aria-live') || '',
        liveRole: document.querySelector('[data-v7cq-live]')?.getAttribute('role') || '',
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        refreshHeight: Math.round(button.getBoundingClientRect().height),
        honestText: document.querySelector('[data-v7cq-honesty="1"]')?.innerText || '',
      };
    });
    assert.equal(rendered.assessedAtAttr, uiPayload.report.assessedAt);
    assert.equal(rendered.digestVerified, 'true');
    assert.equal(rendered.kpiEntries.includes(`${uiPayload.report.summary.assessedEntries} of ${uiPayload.report.summary.entries}`), true);
    assert.doesNotMatch(rendered.kpiRequirements, /not observed/i);
    assert.equal(rendered.kpiRequirementsValue, '0 observed', 'an observed zero is rendered as an observed count');
    assert.match(rendered.kpiRequirements, /Current requirements observed/);
    assert.match(rendered.kpiRequirements, /From persisted prompt_requirements/);
    const outdatedCount = uiPayload.report.summary.issueCounts.outdated;
    const outdatedRow = rendered.issueCounts.find((entry) => entry.key === 'outdated');
    assert.ok(outdatedRow, 'outdated issue count row rendered');
    assert.match(outdatedRow.text, new RegExp(`\\b${outdatedCount}\\b`));
    assert.equal(rendered.correctionCount, uiPayload.report.corrections.length);
    assert.deepEqual(rendered.correctionIds, uiPayload.report.corrections.map((entry) => entry.correctionId));
    assert.equal(rendered.routeCount, uiPayload.correctionRoutes.length);
    assert.equal(rendered.limitationCount, uiPayload.limitations.length);
    assert.equal(rendered.provenancePresent, true);
    assert.match(rendered.provenanceText, /shall\.contextManager\.state\.v1/);
    assert.equal(rendered.viewButtons, 0, 'no apply/action button inside the report');
    assert.equal(rendered.viewLinks, 0, 'no clickable correction link inside the report');
    assert.equal(rendered.viewForms, 0, 'no form inside the report');
    assert.equal(rendered.headingText, 'Context Quality');
    for (const id of ['v3-v7-cq-issues-title', 'v3-v7-cq-corrections-title', 'v3-v7-cq-routes-title', 'v3-v7-cq-provenance-title', 'v3-v7-cq-limitations-title']) {
      assert.ok(rendered.subheadings.includes(id), `subheading ${id}`);
      assert.ok(rendered.labelled.includes(id), `section labelled by ${id}`);
    }
    assert.equal(rendered.activeId, 'v3-v7-context-quality-refresh', 'focus returns to the read control after the repaint');
    assert.equal(rendered.ariaDescribedBy, 'v3-v7-context-quality-note');
    assert.equal(rendered.live, 'polite');
    assert.equal(rendered.liveRole, 'status');
    assert.equal(rendered.overflow, false, 'desktop: no horizontal overflow');
    assert.ok(rendered.refreshHeight >= 24, 'read control is at least 24px tall');
    assert.match(rendered.text, /ctx-outdated/);
    assert.match(rendered.text, /ctx-missing-topic/);
    assert.match(rendered.honestText, /Current requirements are read from persisted prompt_requirements rows/);
    assert.match(rendered.honestText, /No coverage is inferred beyond these persisted facts/);
    assert.doesNotMatch(rendered.honestText, /currentRequirements is not observed/);
    assert.match(rendered.honestText, /persisted-state only/);
    assert.match(rendered.text, /autoApply: false/);
    assert.match(rendered.text, /never sends them/);
    assert.match(rendered.text, /not a provider token count/);
    assert.equal(rendered.text.includes(LIVE_SENTINEL), false, 'raw context sentinel never appears in the UI');
    assert.equal(cqRequestDetails.length, 1, 'the explicit keyboard activation sent exactly one request');
    assert.deepEqual(cqRequestDetails[0], { url: `${base}${CQ_PATH}`, method: 'GET', postData: null }, 'no query string / no request body');
    evidence.checks.ownerUi = {
      assessedAt: rendered.assessedAtAttr, digestVerified: rendered.digestVerified,
      kpiEntries: rendered.kpiEntries, kpiRequirements: rendered.kpiRequirements,
      outdatedRow: outdatedRow.text, correctionCount: rendered.correctionCount,
      routeCount: rendered.routeCount, limitationCount: rendered.limitationCount,
      viewButtons: rendered.viewButtons, viewLinks: rendered.viewLinks, viewForms: rendered.viewForms,
      headingText: rendered.headingText, activeIdAfterLoad: rendered.activeId,
      ariaDescribedBy: rendered.ariaDescribedBy, live: rendered.live, overflow: rendered.overflow,
      refreshHeight: rendered.refreshHeight,
    };
    await scrollCqIntoView();
    await shot('v10-p108-context-quality-desktop-light.png');
    await scrollSectionIntoView('#v3-v7-cq-corrections-title');
    await shot('v10-p108-context-quality-desktop-corrections.png');
    await scrollSectionIntoView('#v3-v7-cq-routes-title');
    await shot('v10-p108-context-quality-desktop-route-hints.png');
    await scrollSectionIntoView('#v3-v7-cq-provenance-title');
    await shot('v10-p108-context-quality-desktop-provenance.png');
    await scrollSectionIntoView('#v3-v7-cq-limitations-title');
    await shot('v10-p108-context-quality-desktop-limitations.png');
    await scrollCqIntoView();

    // Dark theme (DOM theme switch only; screenshot + computed colour change).
    const lightColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7cq-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor };
    });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(150);
    const darkColors = await page.evaluate(() => {
      const root = document.querySelector('[data-v7cq-view="1"]');
      return { color: getComputedStyle(root).color, pageBg: getComputedStyle(document.body).backgroundColor, theme: document.documentElement.dataset.theme };
    });
    assert.equal(darkColors.theme, 'dark');
    assert.notEqual(darkColors.color, lightColors.color, 'dark theme changes the computed context quality text colour');
    await scrollCqIntoView();
    await shot('v10-p108-context-quality-desktop-dark.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

    // RTL direction (layout proof only, not an Arabic translation audit).
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(120);
    const rtl = await page.evaluate(() => {
      const root = document.querySelector('[data-v7cq-view="1"]');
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
    await scrollCqIntoView();
    await shot('v10-p108-context-quality-desktop-rtl.png');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });

    // Mobile 390x844.
    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(200);
    const mobile = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const button = document.querySelector('[data-v7cq-refresh]').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1 || view.scrollWidth > view.clientWidth + 1,
        innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth,
        buttonHeight: Math.round(button.height), buttonWidth: Math.round(button.width),
      };
    });
    assert.equal(mobile.overflow, false, 'mobile 390: no horizontal overflow');
    assert.ok(mobile.buttonHeight >= 24, 'mobile control >= 24px');
    await scrollCqIntoView();
    await shot('v10-p108-context-quality-mobile-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });
    await liveSleep(200);
    evidence.checks.responsive = {
      lightColors, darkColors, rtl, mobile,
      darkMethod: 'document.documentElement.dataset.theme = "dark" (token switch + screenshot)',
      rtlMethod: 'document.documentElement.dir = "rtl" (layout + screenshot; no translation claim)',
    };

    // 503 fails closed: the previous report disappears and only the alert remains.
    await page.route(`**${CQ_PATH}`, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 503, contentType: 'application/json',
          body: JSON.stringify({ error: 'context quality is unavailable: persisted context state failed validation', code: 'context_quality_route/state_corrupt' }),
        });
      } else await route.continue();
    });
    const [emulated503] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.status() === 503, { timeout: 20000 }),
      page.locator('[data-v7cq-refresh]').click(),
    ]);
    assert.equal(emulated503.status(), 503);
    await page.waitForSelector('[data-v7cq-error="1"]', { state: 'visible', timeout: 20000 });
    const failedClosed = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      errorText: document.querySelector('[data-v7cq-error="1"]')?.innerText || '',
      hasAlert: Boolean(document.querySelector('[data-v7cq-error="1"] [role="alert"]')),
      staleText: (document.querySelector('[data-v7-section="context-quality"]')?.innerText || '').includes('ctx-outdated'),
      buttonLabel: (document.querySelector('[data-v7cq-refresh]')?.innerText || '').trim(),
    }));
    assert.equal(failedClosed.view, false, '503 removes the previous report');
    assert.equal(failedClosed.hasAlert, true);
    assert.match(failedClosed.errorText, /503/);
    assert.match(failedClosed.errorText, /state_corrupt|unavailable/i);
    assert.equal(failedClosed.staleText, false, '503 leaves no stale report text');
    assert.match(failedClosed.buttonLabel, /Check Context Quality/);
    await scrollCqIntoView();
    await shot('v10-p108-context-quality-503-fail-closed.png');
    await page.unroute(`**${CQ_PATH}`);
    const [recoveredResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET', { timeout: 30000 }),
      page.locator('[data-v7cq-refresh]').click(),
    ]);
    assert.equal(recoveredResponse.status(), 200);
    await page.waitForSelector('[data-v7cq-view="1"]', { state: 'visible', timeout: 20000 });
    const recovered = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7cq-view="1"]')),
      error: Boolean(document.querySelector('[data-v7cq-error="1"]')),
      assessedAt: document.querySelector('[data-v7cq-view="1"]')?.getAttribute('data-v7cq-assessed-at') || '',
      activeId: document.activeElement?.id || '',
    }));
    assert.equal(recovered.view, true);
    assert.equal(recovered.error, false);
    assert.equal(recovered.assessedAt, uiPayload.report.assessedAt);
    evidence.checks.failClosed503 = { emulated: true, ...failedClosed, recovered };

    // Every page-level context-quality request was a GET to the exact path with no query.
    assert.ok(cqRequestDetails.length >= 3);
    for (const detail of cqRequestDetails) {
      assert.equal(detail.url, `${base}${CQ_PATH}`);
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.contextRequests = cqRequestDetails;

    // --- real signed-in non-owner browser: no context-quality request, no UI ----
    const otherValue = otherCookie.slice(otherCookie.indexOf('=') + 1);
    context2 = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await context2.addCookies([{ name: 'shall_web_session', value: otherValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
    const page2 = await context2.newPage();
    const nonOwnerCqRequests = [];
    page2.on('request', (req) => { if (req.url().includes(CQ_PATH)) nonOwnerCqRequests.push(req.url()); });
    await page2.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await page2.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
    await liveSettleNetwork(page2);
    await page2.locator('#v3-account-gear').click();
    await page2.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
    await page2.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
    const nonOwnerUi = await page2.evaluate(() => ({
      blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
      blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
      cqSection: Boolean(document.querySelector('[data-v7-section="context-quality"]')),
      cqButton: Boolean(document.querySelector('[data-v7cq-refresh]')),
    }));
    assert.equal(nonOwnerUi.blocked, true);
    assert.match(nonOwnerUi.blockedText, /Owner-only/i);
    assert.equal(nonOwnerUi.cqSection, false, 'non-owner sees no Context Quality section');
    assert.equal(nonOwnerUi.cqButton, false);
    assert.equal(nonOwnerCqRequests.length, 0, 'non-owner browser sends no context-quality request');
    evidence.checks.nonOwnerBrowser = { ...nonOwnerUi, cqRequests: nonOwnerCqRequests.length };

    // No unexpected browser errors: tolerate only the known baseline Settings
    // updates-status 503 and our deliberate emulated 503.
    const baselineUpdates = scenarioErrors.server.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const induced503 = scenarioErrors.server.filter((line) => line === `503 ${base}${CQ_PATH}`);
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
