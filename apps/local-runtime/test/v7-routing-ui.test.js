// V7 Routing & Auto Team UI (B2 provider routing + B3 Auto Team)
//
// Node VM tests run the REAL v3-client.js / v3-style.css source with a mocked
// fetch boundary. No network and no browser is needed. The opt-in Chromium
// proof lives in v7-routing-ui-live-e2e.test.js.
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
    'state', 'ensureShellNavigation', 'ensureAccountUi', 'ensureQueueUi', 'ensureComposerGoalButton', 'bindStatic', 'bootNavigation', 'navigateAction', 'loadCurrentView', 'renderSettings', 'handleViewClick', 'handleViewChange', 'selectSettingsNav', 'settingsNavHtml', 'settingsNavDescriptor', 'settingsPanelVisible', 'settingsPanelHiddenAttr', 'filterSettingsSections', 'settingsSearchStatusText', 'settingsSearchTokens', 'setSettingsSearchQuery', 'clearSettingsSearch', 'settingsSearchHiddenAttr', 'settingsNavEntryVisible', 'setSettingsActiveNav', 'SETTINGS_NAV_GROUPS', 'SETTINGS_NAV_IDS', 'SETTINGS_SEARCH_SECTIONS', 'SETTINGS_PANEL_SEARCH', 'SETTINGS_PANEL_IDS', 'SETTINGS_V7_ROUTING_SEARCH', 'SETTINGS_V7_MISSION_SEARCH', 'SETTINGS_REMOTE_SEARCH', 'SETTINGS_SCHEDULES_SEARCH', 'SETTINGS_V7_DATA_SEARCH', 'SETTINGS_V7_CONTROLS_SEARCH', 'V7_ROUTING', 'V7_ROUTING_LOAD_REQUESTS', 'V7RT_INVENTORY_STATUSES', 'V7RT_EXAMPLE_ENTRY', 'V7RT_EXAMPLE_TASKS', 'V7RT_EXAMPLE_AGENTS', 'settingsV7RoutingUi', 'settingsV7RoutingHtml', 'settingsV7RoutingBodyHtml', 'loadSettingsV7Routing', 'refreshSettingsV7Routing', 'paintSettingsV7RoutingPanel', 'v7rtDecisionRequestFromForm', 'v7rtDecideRoute', 'v7rtPreviewRoutingHandoff', 'v7rtSaveInventoryEntry', 'v7rtCreateWorkspaceConfig', 'v7rtSaveAgents', 'v7rtCreatePlan', 'v7rtOpenPlan', 'v7rtEditPlanGoal', 'v7rtAssignPlan', 'v7rtActivatePlan', 'v7rtGrantOwnership', 'v7rtTransferOwnership', 'v7rtRevokeOwnership', 'v7rtIssueHandoff', 'v7rtAddFinding', 'v7rtResolveFinding', 'handleSettingsV7RoutingInput', 'handleSettingsV7RoutingChange', 'handleSettingsV7RoutingClick', 'v7rtLoadPlanDetail', 'v7rtValidRevision', 'v7rtDecisionValid', 'v7rtPlanDetailValid', 'v7rtRoutingStatusValid', 'v7rtRoutingInventoryValid', 'v7rtTeamStatusValid', 'v7rtRoutingHandoffValid', 'v7rtEntryStatuses',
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


// ---------------------------------------------------------------------------
// Deterministic w234-shaped fixtures: the real /api/v1/v7/routing + /team
// payloads (state revisions, inventory view entries with statuses[],
// entitlement, plans, ownership, reviews). No invented response fields are
// required by the client.
// ---------------------------------------------------------------------------
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const isoAt = (ms) => new Date(ms).toISOString();
const SAVED = isoAt(T0);
const clone = (value) => JSON.parse(JSON.stringify(value));
const stateHash = (letter) => letter.repeat(64);

function routingInventoryEntry(overrides = {}) {
  return {
    id: 'local-coder', provider: 'ollama', model: 'qwen2.5-coder', version: '1.0', digest: stateHash('a'),
    locality: 'local', billingRoute: 'local', capabilities: ['code', 'tools'], tools: ['read', 'search'],
    contextLimit: 32768, memoryFootprintMb: 4096,
    entitlement: { status: 'unknown', basis: 'owner observation', checkedAt: isoAt(T0 - 60000) },
    lastCheckAt: isoAt(T0 - 60000),
    status: { installed: true, running: true, authenticated: false, compatible: true, healthy: true, offline: false, rate_limited: false, exhausted: false, unknown: false },
    statuses: ['installed', 'running', 'compatible', 'healthy'],
    failure: null,
    metrics: { quality: 80, successRate: 0.9, availability: 0.95, latencyMs: 400, marginalCostPer1KMinor: 0, samples: 12 },
    ...overrides,
  };
}
function remoteEntry(overrides = {}) {
  return {
    id: 'remote-a', provider: 'deepseek', model: 'deepseek-chat', version: 'v3', digest: stateHash('b'),
    locality: 'remote', billingRoute: 'api', capabilities: ['code'], tools: ['read'],
    contextLimit: 65536, memoryFootprintMb: null,
    entitlement: { status: 'unknown', basis: null, checkedAt: null },
    lastCheckAt: isoAt(T0 - 60000),
    status: { installed: true, running: true, authenticated: true, compatible: true, healthy: true, offline: false, rate_limited: false, exhausted: false, unknown: false },
    statuses: ['installed', 'running', 'authenticated', 'compatible', 'healthy'],
    failure: { kind: 'quota_exhausted', at: isoAt(T0 - 120000), retryAt: isoAt(T0 + 3600000), message: 'quota reached' },
    metrics: { quality: 92, successRate: 0.96, availability: 0.99, latencyMs: 900, marginalCostPer1KMinor: 25, samples: 40 },
    ...overrides,
  };
}

function teamPlanFixture(overrides = {}) {
  return {
    schema: 'shall.autoteam.plan.v1', id: 'plan-1', workspaceId: 'w1', goal: 'Ship the routing settings card',
    revision: 1, status: 'draft',
    template: { id: 'automatic', mode: 'automatic', name: 'Automatic team', description: '', roles: ['researcher', 'implementer'] },
    workflows: [], complexity: 'standard',
    envelope: { maxParallel: 2, maxParallelPerRole: null, maxParallelPerOwner: null, maxEstimatedCost: 0, allowedTools: ['read', 'search'], maxDelegationDepth: 0, maxRepairCycles: 2 },
    tasks: [{
      id: 't1', title: 'Research the brief', role: 'researcher', deliverable: 'Summarise the approved brief.',
      allowedFiles: ['docs/research.md'], writeFiles: ['docs/research.md'], allowedTools: ['read'],
      estimatedCost: 0, deadline: '2026-12-31', test: 'The summary cites sources.', stopCondition: 'Summary exists.',
      owner: null, assignment: null, dependsOn: [], requiredCapabilities: [], consequential: false, delegationDepth: 0,
    }],
    createdAt: SAVED, updatedAt: SAVED, createdBy: 'owner',
    history: [{ revision: 1, at: SAVED, by: 'owner', actorKind: 'owner', action: 'created' }],
    ...overrides,
  };
}
function reviewFixture(overrides = {}) {
  return {
    schema: 'shall.autoteam.review.v1', id: 'rv_1', changeId: 'chg-1', changeRevision: 1, changeTitle: 'Routing settings card',
    author: 'agent-impl', reviewer: 'agent-reviewer', reviewerMeta: { independent: true, available: true, provider: 'deepseek' },
    consequential: true, privileged: false, independenceRequired: true, status: 'in_review', holdReason: null,
    acceptanceCriteria: [{ id: 'crit_a', statement: 'The routing card shows observed inventory only.' }],
    findings: [], nextFindingSeq: 1, repairCycles: 0, maxRepairCycles: 2, decisions: [],
    events: [{ at: SAVED, type: 'review_opened', by: 'agent-reviewer' }],
    approvedBy: null, approvedAt: null, createdAt: SAVED, updatedAt: SAVED,
    ...overrides,
  };
}

function decisionFixture(overrides = {}) {
  return {
    schema: 'shall.providerRouting.decision.v1', decidedAt: isoAt(T0), mode: 'auto', preference: 'balanced', localOnly: false,
    outcome: 'selected', selected: {
      candidateId: 'local-coder', provider: 'ollama', model: 'qwen2.5-coder', version: '1.0', digest: stateHash('a'),
      locality: 'local', capabilities: ['code', 'tools'], tools: ['read', 'search'], contextLimit: 32768, memoryFootprintMb: 4096,
      billingRoute: 'local', lastCheckAt: isoAt(T0 - 60000), estimatedTokens: 1200, estimatedCostMinor: 0,
      preference: 'balanced', score: 0.91, quality: 80, successRate: 0.9, availability: 0.95, latencyMs: 400, marginalCostPer1KMinor: 0,
    },
    reason: 'Balanced auto pick "ollama/qwen2.5-coder": score 0.91; quality 80/100; success 90%; est. marginal cost 0 minor; latency 400 ms.',
    rejected: [{ candidateId: 'remote-a', provider: 'deepseek', model: 'deepseek-chat', code: 'quota_exhausted', codes: ['quota_exhausted'], reason: 'quota reached; retry later', retryAt: isoAt(T0 + 3600000), estimatedCostMinor: 25 }],
    blockers: [], options: [], waitUntil: null, eligibleCandidateIds: ['local-coder'], strict: null, handoff: null,
    counts: { inventory: 2, evaluated: 2, eligible: 1 },
    ...overrides,
  };
}

function createV7Server() {
  const server = {
    routingStatus: {
      ok: true, schema: 'shall.v7Routing.state.v1', stateKey: 'v7.routing.state.v1', version: 1,
      revision: 3, savedAt: SAVED, inventoryCount: 2,
      policy: { preference: 'balanced', localOnly: false, allowedBillingRoutes: ['local', 'api'] },
      runtime: {
        schema: 'shall.providerRouting.state.v1',
        failures: { 'remote-a': { kind: 'quota_exhausted', at: isoAt(T0 - 120000), retryAt: isoAt(T0 + 3600000), message: 'quota reached' } },
        attempts: { 'remote-a': 1 },
        spend: { totalMinor: 125, byProvider: { deepseek: 125 }, byCandidate: { 'remote-a': 125 } },
      },
    },
    routingInventory: { revision: 3, savedAt: SAVED, inventory: { schema: 'shall.providerRouting.inventory.v1', entries: [routingInventoryEntry(), remoteEntry()], statuses: ['installed', 'running', 'authenticated', 'compatible', 'healthy', 'offline', 'rate_limited', 'exhausted', 'unknown'] } },
    teamStatus: {
      ok: true, schema: 'shall.v7Team.state.v1', stateKey: 'v7.team.state.v1', version: 1, revision: 5, savedAt: SAVED,
      counts: { workspaces: 1, plans: 1, activePlans: 0, ownerships: 1, handoffs: 0, reviews: 1, agents: 1 },
      roles: ['planner', 'implementer', 'researcher', 'qa', 'reviewer', 'challenger', 'integrator'],
      workflowKinds: ['autonomous_cto', 'ai_council', 'night_shift'], complexities: ['simple', 'standard', 'complex'],
      defaultEnvelope: { maxParallel: 2, maxEstimatedCost: 0, allowedTools: ['read', 'search'], maxDelegationDepth: 0, maxRepairCycles: 2 },
    },
    teamWorkspaces: { revision: 5, workspaces: [{
      schema: 'shall.autoteam.workspace.v1', workspaceId: 'w1',
      templates: {
        manual: { id: 'manual', mode: 'manual', name: 'Manual team', description: '', roles: ['planner', 'implementer'] },
        automatic: { id: 'automatic', mode: 'automatic', name: 'Automatic team', description: '', roles: ['researcher', 'implementer'] },
      },
      workflows: [{ id: 'autonomous_cto', ref: 'cto-v1', enabled: true }],
    }] },
    teamAgents: { revision: 5, agents: [{ id: 'agent-researcher', name: 'Researcher', provider: 'deepseek', capabilities: ['research'], roles: ['researcher'], tools: ['read'], available: true, enabled: true }] },
    teamPlans: { revision: 5, workspaceId: null, plans: [teamPlanFixture()] },
    teamReviews: { revision: 5, reviews: [reviewFixture({ planId: 'plan-1' })] },
    ownership: { schema: 'shall.autoteam.ownership.v1', planId: 'plan-1', epoch: 0, grants: {}, history: [] },
    handoffs: [],
    requests: [],
    decideFor: null,
    handoffResponse: null,
    override: null,
  };
  server.plan = server.teamPlans.plans[0];
  server.planDetail = () => ({ revision: server.teamStatus.revision, plan: clone(server.plan), ownership: clone(server.ownership), handoffs: clone(server.handoffs), reviews: clone(server.teamReviews.reviews) });
  server.bumpTeam = () => {
    const r = server.teamStatus.revision + 1;
    server.teamStatus.revision = r; server.teamWorkspaces.revision = r; server.teamAgents.revision = r; server.teamPlans.revision = r; server.teamReviews.revision = r;
    server.teamStatus.savedAt = SAVED;
    return r;
  };
  server.bumpRouting = () => {
    const r = server.routingStatus.revision + 1;
    server.routingStatus.revision = r; server.routingInventory.revision = r;
    server.routingStatus.inventoryCount = server.routingInventory.inventory.entries.length;
    return r;
  };
  return server;
}

function handleV7(server, { pathname, method, body, jsonResponse }) {
  let parsed = null;
  if (typeof body === 'string' && body) { try { parsed = JSON.parse(body); } catch { parsed = null; } }
  server.requests.push({ method, pathname, body: parsed });
  if (typeof server.override === 'function') {
    const out = server.override({ pathname, method, parsed, jsonResponse, server });
    if (out !== undefined) return out;
  }
  const conflict = (what) => jsonResponse({ error: `state revision is stale (${what})`, code: 'v7/revision-conflict' }, 409);

  if (method === 'GET' && pathname === '/api/v1/v7/routing/status') return jsonResponse(server.routingStatus);
  if (method === 'GET' && pathname === '/api/v1/v7/routing/inventory') return jsonResponse(server.routingInventory);
  if (method === 'GET' && pathname === '/api/v1/v7/team/status') return jsonResponse(server.teamStatus);
  if (method === 'GET' && pathname === '/api/v1/v7/team/workspaces') return jsonResponse(server.teamWorkspaces);
  if (method === 'GET' && pathname === '/api/v1/v7/team/agents') return jsonResponse(server.teamAgents);
  if (method === 'GET' && pathname === '/api/v1/v7/team/plans') return jsonResponse(server.teamPlans);
  if (method === 'GET' && pathname === '/api/v1/v7/team/reviews') return jsonResponse(server.teamReviews);
  const detailMatch = pathname.match(/^\/api\/v1\/v7\/team\/plans\/([^/]+)$/);
  if (method === 'GET' && detailMatch) return jsonResponse(server.planDetail());

  if (method === 'PUT' && /^\/api\/v1\/v7\/routing\/inventory\/[^/]+$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.routingStatus.revision) return conflict('inventory');
    const id = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
    const entry = parsed.entry;
    const statuses = entry && entry.status ? Object.keys(entry.status).filter((k) => entry.status[k] === true) : ['unknown'];
    const next = { ...entry, statuses };
    const entries = server.routingInventory.inventory.entries;
    const index = entries.findIndex((e) => e.id === id);
    const created = index < 0;
    if (created) entries.push(next); else entries[index] = next;
    const r = server.bumpRouting();
    return jsonResponse({ revision: r, savedAt: SAVED, entry: next, created });
  }
  if (method === 'POST' && pathname === '/api/v1/v7/routing/decide') {
    const request = parsed && parsed.request ? parsed.request : {};
    const res = typeof server.decideFor === 'function' ? server.decideFor(request) : decisionFixture();
    return jsonResponse(res);
  }
  if (method === 'POST' && pathname === '/api/v1/v7/routing/handoff/plan') {
    if (typeof server.handoffResponse === 'function') return jsonResponse(server.handoffResponse(parsed));
    return jsonResponse(server.handoffResponse || { schema: 'shall.providerRouting.handoff.v1', decidedAt: isoAt(T0), allowed: false, outcome: 'blocked', code: 'handoff_checkpoint_unreconciled', reason: 'Handoff requires a reconciled checkpoint', blockers: [{ code: 'checkpoint_not_reconciled', message: 'checkpoint is not marked reconciled' }], options: [{ code: 'reconcile_checkpoint', label: 'Reconcile the checkpoint before handing off', requiresOwner: false }], from: { candidateId: 'remote-a' }, to: null, checkpoint: null, route: null });
  }

  if (method === 'POST' && pathname === '/api/v1/v7/team/workspaces') {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('workspace');
    if (server.teamWorkspaces.workspaces.some((w) => w.workspaceId === parsed.workspaceId)) return jsonResponse({ error: 'workspace config already exists', code: 'v7/team/workspace-config-exists' }, 409);
    const config = {
      schema: 'shall.autoteam.workspace.v1', workspaceId: parsed.workspaceId,
      templates: { manual: { id: 'manual', mode: 'manual', name: 'Manual team', description: '', roles: ['planner', 'implementer'] }, automatic: { id: 'automatic', mode: 'automatic', name: 'Automatic team', description: '', roles: ['researcher', 'implementer'] } },
      workflows: Array.isArray(parsed.workflows) ? parsed.workflows : [],
    };
    server.teamWorkspaces.workspaces.push(config);
    server.teamStatus.counts.workspaces = server.teamWorkspaces.workspaces.length;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, workspaceId: parsed.workspaceId, config });
  }
  if (method === 'PUT' && pathname === '/api/v1/v7/team/agents') {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('agents');
    server.teamAgents.agents = parsed.agents;
    server.teamStatus.counts.agents = parsed.agents.length;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, agents: parsed.agents });
  }
  if (method === 'POST' && pathname === '/api/v1/v7/team/plans') {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('plan create');
    const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    const ids = tasks.map((t) => t.id);
    const cyclic = tasks.some((t) => Array.isArray(t.dependsOn) && t.dependsOn.some((d) => d === t.id || !ids.includes(d)));
    if (parsed.forceCycle === true || cyclic) return jsonResponse({ error: 'dependency graph has a cycle', code: 'dependency/cycle' }, 400);
    const id = parsed.planId || 'plan_created';
    const plan = teamPlanFixture({ id, goal: parsed.goal, workspaceId: parsed.workspaceId, complexity: parsed.complexity, status: 'draft', revision: 1, tasks: tasks.map((t) => ({ ...t, owner: null, assignment: null })) });
    server.plan = plan;
    server.teamPlans.plans.push(plan);
    server.ownership = { schema: 'shall.autoteam.ownership.v1', planId: id, epoch: 0, grants: {}, history: [] };
    server.teamStatus.counts.plans = server.teamPlans.plans.length;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, plan, ownership: server.ownership });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/edit$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('plan edit');
    if (parsed.planRevision !== server.plan.revision) return jsonResponse({ error: 'plan revision is stale', code: 'v7/plan-revision-conflict' }, 409);
    if (server.plan.status !== 'draft') return jsonResponse({ error: 'only a draft plan can be edited', code: 'plan/not-draft' }, 409);
    if (parsed.patch && typeof parsed.patch.goal === 'string') server.plan.goal = parsed.patch.goal;
    server.plan.revision += 1; server.plan.updatedAt = SAVED;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, plan: server.plan });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/assign$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('assign');
    if (parsed.planRevision !== server.plan.revision) return jsonResponse({ error: 'plan revision is stale', code: 'v7/plan-revision-conflict' }, 409);
    if (server.plan.status !== 'draft') return jsonResponse({ error: 'only a draft plan can be assigned', code: 'plan/not-draft' }, 409);
    if (!server.teamAgents.agents.length) return jsonResponse({ error: 'register planning agents first', code: 'assignment/agents-required' }, 400);
    const agent = server.teamAgents.agents[0];
    server.plan.tasks = server.plan.tasks.map((t) => (t.id === 't1' ? { ...t, owner: agent.id, assignment: { agentId: agent.id, provider: agent.provider || null, role: t.role, requiredCapabilities: ['research'], matchedCapabilities: ['research'], reason: 'capability match: research' } } : t));
    server.plan.revision += 1;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, plan: server.plan, assignments: [{ taskId: 't1', agentId: agent.id, provider: agent.provider || null, reason: 'capability match: research' }], unassigned: [] });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/activate$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('activate');
    if (parsed.planRevision !== server.plan.revision) return jsonResponse({ error: 'plan revision is stale', code: 'v7/plan-revision-conflict' }, 409);
    if (server.plan.status !== 'draft') return jsonResponse({ error: 'the plan is already active', code: 'plan/not-draft' }, 409);
    server.plan.status = 'active'; server.plan.revision += 1; server.plan.activation = { at: SAVED, by: 'owner', revision: server.plan.revision };
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, plan: server.plan });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/ownership\/grant$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('grant');
    server.ownership.epoch += 1;
    const epoch = server.ownership.epoch;
    server.ownership.grants = server.ownership.grants || {};
    for (const resource of parsed.resources) server.ownership.grants[resource] = { resource, owner: parsed.owner, epoch, token: `tok_${epoch}_${resource}_${parsed.owner}` };
    server.ownership.history = [...(server.ownership.history || []), { epoch, at: SAVED, action: 'granted', owner: parsed.owner, resources: parsed.resources, displaced: [] }];
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, ownership: server.ownership, grants: parsed.resources.map((x) => server.ownership.grants[x]), displaced: [] });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/ownership\/transfer$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('transfer');
    for (const resource of parsed.resources) {
      const g = server.ownership.grants[resource];
      if (!g || g.owner !== parsed.from) return jsonResponse({ error: `${parsed.from} does not hold ${resource}`, code: 'ownership/not-owner' }, 403);
    }
    server.ownership.epoch += 1;
    const epoch = server.ownership.epoch; const invalidated = []; const grants = [];
    for (const resource of parsed.resources) {
      invalidated.push(server.ownership.grants[resource]);
      server.ownership.grants[resource] = { resource, owner: parsed.to, epoch, token: `tok_${epoch}_${resource}_${parsed.to}` };
      grants.push(server.ownership.grants[resource]);
    }
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, ownership: server.ownership, grants, invalidated });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/ownership\/revoke$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('revoke');
    const names = Array.isArray(parsed.resources) ? parsed.resources : Object.keys(server.ownership.grants || {});
    const revoked = [];
    for (const name of names) { if (server.ownership.grants[name]) { revoked.push(server.ownership.grants[name]); delete server.ownership.grants[name]; } }
    if (revoked.length) server.ownership.epoch += 1;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, ownership: server.ownership, revoked });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/plans\/[^/]+\/handoffs$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('handoff');
    if (server.plan.status !== 'active') return jsonResponse({ error: 'handoff requires an activated plan', code: 'handoff/plan-not-active' }, 400);
    if (parsed.planRevision !== server.plan.revision) return jsonResponse({ error: 'plan revision is stale', code: 'v7/plan-revision-conflict' }, 409);
    server.ownership.epoch += 1;
    const epoch = server.ownership.epoch;
    const tokens = [];
    for (const task of server.plan.tasks) {
      if (task.id !== parsed.taskId) continue;
      for (const resource of task.writeFiles || []) {
        server.ownership.grants[resource] = { resource, owner: parsed.to, epoch, token: `tok_${epoch}_${resource}_${parsed.to}` };
        tokens.push(server.ownership.grants[resource]);
      }
    }
    const redacted = [];
    const safeEvidence = (parsed.evidence || []).map((line) => {
      const text = typeof line === 'string' ? line : JSON.stringify(line);
      if (/apiKey|password|secret|token/i.test(text)) { redacted.push('evidence'); return '[REDACTED]'; }
      return line;
    });
    const handoff = {
      schema: 'shall.autoteam.handoff.v1', id: 'ho_1', planId: server.plan.id, taskId: parsed.taskId, workspaceId: server.plan.workspaceId,
      from: parsed.from, to: parsed.to, goal: server.plan.goal, goalRevision: server.plan.revision, baseCommit: parsed.baseCommit,
      changedFiles: parsed.changedFiles, acceptedDecisions: parsed.acceptedDecisions, evidence: safeEvidence,
      outstandingQuestions: parsed.outstandingQuestions, nextStep: parsed.nextStep,
      resourceOwnership: tokens.map((g) => ({ resource: g.resource, owner: g.owner, epoch: g.epoch, token: g.token })),
      ownershipEpoch: epoch, invalidated: [], redactedFields: redacted, omittedFields: parsed.note ? ['note'] : [], createdAt: SAVED,
    };
    server.handoffs.push(handoff);
    server.teamStatus.counts.handoffs = server.handoffs.length;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, handoff, ownership: server.ownership, planRevision: server.plan.revision });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/reviews\/[^/]+\/findings$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('finding add');
    const review = server.teamReviews.reviews[0];
    if (!review) return jsonResponse({ error: 'review not found', code: 'v7/team-review-not-found' }, 404);
    const finding = { id: `fd_${review.id}_${review.nextFindingSeq}`, criterionId: parsed.criterionId, criterionStatement: 'The routing card shows observed inventory only.', summary: parsed.summary, reproduction: parsed.reproduction, severity: parsed.severity || 'major', status: 'open', recordedAt: SAVED, resolution: null };
    review.findings = [...(review.findings || []), finding];
    review.nextFindingSeq = (review.nextFindingSeq || 1) + 1;
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, review });
  }
  if (method === 'POST' && /^\/api\/v1\/v7\/team\/reviews\/[^/]+\/findings\/[^/]+\/resolve$/.test(pathname)) {
    if (!parsed || parsed.expectedRevision !== server.teamStatus.revision) return conflict('finding resolve');
    const review = server.teamReviews.reviews[0];
    const finding = review && (review.findings || []).find((f) => f.id === decodeURIComponent(pathname.split('/').slice(-2)[0]));
    if (!finding) return jsonResponse({ error: 'finding not found', code: 'review/finding-not-found' }, 404);
    finding.status = 'resolved'; finding.resolution = { evidence: parsed.evidence, at: SAVED };
    const r = server.bumpTeam();
    return jsonResponse({ revision: r, savedAt: SAVED, review });
  }
  return jsonResponse({ error: 'route not staged in this VM fixture', code: 'test/not-staged' }, 404);
}

async function makeRoutingHarness(server) {
  const h = createHarness({});
  h.context.fetch = async (path, opts = {}) => {
    const raw = String(path);
    h.fetchCalls.push(raw);
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    const reqBody = opts && typeof opts.body === 'string' ? opts.body : null;
    h.fetchDetails.push({ raw, method, body: reqBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    if (u.pathname.startsWith('/api/v1/v7/')) {
      return handleV7(server, {
        pathname: u.pathname, method, body: reqBody, raw, url: u,
        jsonResponse: (payload, status = 200) => { const text = JSON.stringify(payload); return { ok: status >= 200 && status < 300, status, async text() { return text; } }; },
      });
    }
    return { ok: true, status: 200, async text() { return '{}'; } };
  };
  return { h, server };
}

const ROUTING_PATHS = [
  '/api/v1/v7/routing/status', '/api/v1/v7/routing/inventory',
  '/api/v1/v7/team/status', '/api/v1/v7/team/workspaces', '/api/v1/v7/team/agents',
  '/api/v1/v7/team/plans', '/api/v1/v7/team/reviews',
];
function getPaths(h) { return h.fetchDetails.filter((d) => d.method === 'GET').map((d) => d.raw); }
function postBodies(h) { return h.fetchDetails.filter((d) => d.method !== 'GET'); }
const routingBody = (h) => h.api.settingsV7RoutingBodyHtml();

// ---------------------------------------------------------------------------
// 1. Static contract
// ---------------------------------------------------------------------------
test('V7 routing static: real routing/team routes, additive card/nav, pinned 15/20/3 settings counts, token-only CSS', () => {
  for (const route of ['/api/v1/v7/routing/status', '/api/v1/v7/routing/inventory', '/api/v1/v7/routing/decide',
    '/api/v1/v7/routing/handoff/plan', '/api/v1/v7/team/status', '/api/v1/v7/team/workspaces', '/api/v1/v7/team/agents',
    '/api/v1/v7/team/plans', '/api/v1/v7/team/reviews', '/ownership/grant', '/ownership/transfer', '/ownership/revoke',
    '/ownership/grant', '/handoffs', '/findings', '/resolve']) {
    assert.ok(SOURCE.includes(route), `client source carries the real route fragment ${route}`);
  }
  assert.ok(SOURCE.includes('function settingsV7RoutingHtml('));
  assert.ok(SOURCE.includes('id="v3-settings-v7-routing"'), 'additive card id present');
  assert.ok(SOURCE.includes('data-settings-card="v7-routing"'), 'additive data-settings-card namespace');
  assert.ok(!SOURCE.includes('data-settings-section="v7-routing"'), 'never added to the canonical section namespace');
  assert.ok(SOURCE.includes('data-v7-routing-nav="v7-routing"'), 'own nav attribute');
  assert.ok(SOURCE.includes('data-v7-routing-nav-group="v7-routing"'), 'own sidebar group');
  assert.ok(SOURCE.includes('expectedRevision'), 'mutations reference expectedRevision');

  const block = sliceBetween('const V7_ROUTING = Object.freeze', '// V6.5 — Settings → Models: auto-detected installed Ollama models with');
  assert.equal(count(block, 'setTimeout'), 0, 'routing block adds no setTimeout timer');
  assert.equal(count(block, 'setInterval'), 0, 'routing block adds no setInterval timer');
  assert.ok(!block.includes('fetch('), 'all requests go through the shared api() boundary');

  const h = createHarness();
  assert.equal(h.api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical sections stay 15');
  assert.equal(h.api.SETTINGS_NAV_IDS.length, 20, 'legacy nav stays 20');
  assert.equal(h.api.SETTINGS_PANEL_IDS.length, 3, 'supplemental panels stay 3');
  assert.equal(h.api.SETTINGS_V7_ROUTING_SEARCH.id, 'v7-routing');

  const css = CSS.slice(CSS.indexOf('/* V7 Routing & Auto Team — additive Settings card'));
  assert.ok(css.includes('@media (max-width: 620px)'), 'routing CSS collapses on phones');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'routing CSS uses theme tokens only (no hex colours)');
  assert.ok(!css.includes('url(http'), 'no external assets');
  assert.ok(!css.includes('@import'), 'no imports');
});

// ---------------------------------------------------------------------------
// 2. Nav + search
// ---------------------------------------------------------------------------
test('V7 routing nav/search: own grouped entry and flag; legacy pinned search text, counts and current state preserved', () => {
  const h = createHarness();
  const html0 = h.api.settingsNavHtml(h.api.filterSettingsSections(''));
  assert.ok(html0.includes('data-v7-routing-nav-group="v7-routing"'), 'own group rendered');
  assert.equal(count(html0, 'data-v7-routing-nav="v7-routing"'), 1, 'exactly one routing nav button');
  assert.ok(html0.includes('data-v7-mission-nav="v7-mission"'), 'earlier V7 mission group untouched');
  assert.ok(html0.includes('data-remote-nav="remote-control"'), 'earlier remote group untouched');
  assert.ok(html0.includes('data-settings-nav="account"') && html0.includes('class="settings-nav-item active" data-settings-nav="account"'), 'default Account current preserved');

  const f = h.api.filterSettingsSections('v7 routing');
  assert.equal(f.v7RoutingMatch, true, 'own flag matches its query');
  assert.equal(f.v7MissionMatch, false); assert.equal(f.remoteMatch, false); assert.equal(f.v7DataMatch, false); assert.equal(f.v7ControlsMatch, false); assert.equal(f.schedulesMatch, false);
  assert.equal(h.api.settingsSearchStatusText(f), '1 matching settings panel', 'routing-only query has truthful status');
  const html = h.api.settingsNavHtml(f);
  assert.ok(html.includes('1 of 21 matching'), 'nav count includes the one matching additive entry');
  assert.ok(html.includes('data-settings-card="v7-routing"') === false, 'nav html does not render cards');
  assert.equal(h.api.settingsPanelHiddenAttr('v7-routing', f), '', 'routing card visible for its query');
  assert.equal(h.api.settingsPanelHiddenAttr('v7-routing', h.api.filterSettingsSections('v7 mission')), ' hidden', 'routing hidden for a mission query');

  // Old pinned queries must not accidentally match the new descriptor.
  for (const query of ['v7 controls', 'v7 data', 'v7 mission', 'schedules', 'handshake']) {
    const quote = h.api.filterSettingsSections(query);
    assert.equal(quote.v7RoutingMatch, false, `${query} does not match routing`);
    assert.equal(h.api.settingsSearchStatusText(quote), '1 matching settings panel', `${query} keeps its pinned status`);
  }
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('logo motion')), '1 of 15 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('sharing')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('capture')), '1 of 16 sections');
  assert.equal(h.api.settingsSearchStatusText(h.api.filterSettingsSections('zzz-no-such-setting')), 'No settings match “zzz-no-such-setting”');
  assert.equal(h.api.filterSettingsSections('v7 mission').v7RoutingMatch, false);
  assert.equal(h.api.filterSettingsSections('').v7RoutingMatch, false);

  h.api.setSettingsSearchQuery('auto team');
  const atFilter = h.api.filterSettingsSections('auto team');
  const at = h.api.settingsNavHtml(atFilter);
  assert.equal(atFilter.v7RoutingMatch, true, 'description/keywords are searchable');
  assert.ok(/data-v7-routing-nav="v7-routing"(?![^>]*\bhidden\b)/.test(at), 'routing nav visible for the auto team query');
  assert.ok(at.includes('1 of 21 matching'), 'auto team nav count includes the one additive entry');

  // Selecting the additive nav entry makes it the sole current destination.
  const selected = h.api.setSettingsActiveNav('v7-routing');
  assert.equal(selected, true);
  assert.equal(h.api.state.view === undefined || true, true);
  h.api.setSettingsSearchQuery('', { focus: false });
  const activeHtml = h.api.settingsNavHtml(h.api.filterSettingsSections(''));
  assert.ok(/data-v7-routing-nav="v7-routing" aria-current="true"/.test(activeHtml), 'routing nav is current when selected');
  assert.ok(activeHtml.includes('data-settings-nav="account"'), 'canonical entries stay rendered');
  h.api.setSettingsActiveNav('account');

  // renderSettings includes the additive card with the right hidden state.
  h.api.state.auth = h.api.state.auth || {};
  h.api.state.auth.blocked = false;
  h.api.setSettingsSearchQuery('v7 routing', { focus: false });
  h.api.renderSettings();
  const view = h.getElement('#v3-view').innerHTML;
  assert.ok(view.includes('id="v3-settings-v7-routing"'), 'settings render includes the routing card');
  assert.ok(/data-settings-card="v7-routing"(?![^>]*\bhidden\b)/.test(view), 'routing card visible for its query');
  assert.ok(/data-settings-card="v7-mission"[^>]* hidden/.test(view), 'mission card hidden for a routing query');
  h.api.clearSettingsSearch({ focus: false });
});

// ---------------------------------------------------------------------------
// 3. Load/render
// ---------------------------------------------------------------------------
test('V7 routing load/render: exactly the 7 real GETs, honest observed inventory, team status/workspaces/plans/agents/reviews, decision form fields', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  assert.ok(routingBody(h).includes('data-v7rt-idle="routingStatus"'), 'starts unloaded and honest');
  assert.ok(!routingBody(h).includes('data-v7rt-inventory-list'), 'no inventory before the real read');

  const pending = h.api.loadSettingsV7Routing();
  assert.ok(routingBody(h).includes('data-v7rt-loading="all"'), 'loading placeholder while reading');
  assert.equal(await pending, true);
  const gets = getPaths(h);
  assert.equal(gets.length, 7, 'exactly the seven real routing/team GETs');
  assert.deepEqual([...gets].sort(), [...ROUTING_PATHS].sort());
  assert.equal(postBodies(h).length, 0, 'load performs no writes');

  const body = routingBody(h);
  assert.ok(body.includes('data-v7rt-routing-revision="1">3<'), 'routing staff shows the real revision');
  assert.ok(body.includes('data-v7rt-inventory-count="1">2<'), 'inventory count from the real status');
  assert.ok(body.includes('data-v7rt-entry="local-coder"'));
  assert.ok(body.includes('data-v7rt-entry="remote-a"'));
  assert.ok(body.includes('data-v7rt-entry-entitlement="unknown"'), 'unknown entitlement shown as observed unknown');
  assert.ok(body.includes('unknown is never shown as entitled'), 'no entitlement inference claim');
  assert.ok(body.includes('entitlement: unknown'), 'entitlement badge text');
  assert.ok(body.includes('quota_exhausted'), 'stored failure rendered');
  assert.ok(body.includes('observed statuses') || body.includes('Observed statuses'));
  assert.ok(body.includes('installed') && body.includes('compatible') && body.includes('healthy'), 'independent status dimensions rendered');
  assert.ok(body.includes('data-v7rt-entitlement-note="1"'));
  assert.ok(body.includes('data-v7rt-team-revision="1">5<'), 'team revision shown');
  assert.ok(body.includes('data-v7rt-workspace="w1"'));
  assert.ok(body.includes('autonomous_cto') && body.includes('cto-v1'), 'workspace workflow refs displayed (opaque)');
  assert.ok(body.includes('data-v7rt-agent="agent-researcher"'));
  assert.ok(body.includes('data-v7rt-plan="plan-1"') && body.includes('data-v7rt-plan-status="draft"'));
  assert.ok(body.includes('data-v7rt-review="rv_1"'), 'review list rendered');
  assert.ok(body.includes('data-v7rt-decision-form="1"'), 'decision tester form rendered only after state loaded');
  for (const field of ['decide.mode', 'decide.modelId', 'decide.provider', 'decide.preference', 'decide.sensitivity', 'decide.requiredCapabilities', 'decide.requiredTools', 'decide.contextTokens', 'decide.memoryBudgetMb', 'decide.minQuality', 'decide.budgetLimitMinor', 'decide.estimatedTokens', 'decide.excludeCandidateIds', 'decide.localOnly']) {
    assert.ok(body.includes(`data-v7rt-field="${field}"`), `decision field ${field} present`);
  }
  assert.ok(body.includes('data-v7rt-inventory-editor="1"'));
  assert.ok(body.includes('data-v7rt-workspace-form="1"'));
  assert.ok(body.includes('data-v7rt-plan-create-form="1"'));
  assert.ok(body.includes('data-v7rt-handoff-form="1"') === false, 'handoff form needs an opened plan');
  assert.equal(server.requests.filter((r) => r.method !== 'GET').length, 0, 'load performs zero writes');
});

// ---------------------------------------------------------------------------
// 4. Decision tester
// ---------------------------------------------------------------------------
test('V7 routing decision tester: validated request fields, strict no-substitution, wait/local-only/blocked result rendering, read-only', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  h.fetchDetails.length = 0; server.requests.length = 0;
  Object.assign(h.api.settingsV7RoutingUi.forms.decide, {
    mode: 'auto', modelId: '', provider: '', preference: 'economy', sensitivity: 'confidential', localOnly: false,
    requiredCapabilities: 'code, tools', requiredTools: 'read, search', contextTokens: '4096', memoryBudgetMb: '2048',
    minQuality: '50', budgetLimitMinor: '500', estimatedTokens: '1200', excludeCandidateIds: 'remote-a, remote-b',
  });
  let captured = null;
  server.decideFor = (request) => { captured = request; return decisionFixture({
    outcome: 'wait', selected: null, reason: 'Waiting — no eligible candidate now',
    blockers: [{ code: 'local_only', message: 'remote candidate rejected: local only', candidateId: 'remote-a' }],
    rejected: [{ candidateId: 'remote-a', provider: 'deepseek', model: 'deepseek-chat', code: 'local_only', codes: ['local_only'], reason: 'local only', retryAt: null }],
    options: [{ code: 'wait', label: 'Wait for a local candidate to free up', requiresOwner: false }],
    waitUntil: isoAt(T0 + 600000), counts: { inventory: 2, evaluated: 2, eligible: 0 },
  }); };
  const ok = await h.api.v7rtDecideRoute();
  assert.equal(ok, true);
  assert.deepEqual(captured, {
    mode: 'auto', preference: 'economy', sensitivity: 'confidential', requiredCapabilities: ['code', 'tools'],
    requiredTools: ['read', 'search'], contextTokens: 4096, memoryBudgetMb: 2048, minQuality: 50,
    budgetLimitMinor: 500, estimatedTokens: 1200, excludeCandidateIds: ['remote-a', 'remote-b'],
  }, 'only the whitelisted, parsed request fields are sent');
  assert.equal(server.requests.length, 1, 'decide is read-only: no state re-read or write');
  assert.equal(server.requests[0].pathname, '/api/v1/v7/routing/decide');
  let body = routingBody(h);
  assert.ok(body.includes('data-v7rt-decision-outcome="wait"'), 'wait outcome rendered');
  assert.ok(body.includes('data-v7rt-blocker-code="local_only"'), 'blocker code rendered');
  assert.ok(body.includes('data-v7rt-rejected-code="local_only"'), 'rejected code rendered');
  assert.ok(body.includes('data-v7rt-option-code="wait"'), 'owner option rendered');
  assert.ok(body.includes('Waiting — no eligible candidate now'));
  assert.ok(body.includes('data-v7rt-select"') === false || body.includes('data-v7rt-selected-none="1"'));

  // Strict mode without a model id sends nothing.
  h.api.settingsV7RoutingUi.forms.decide.mode = 'strict';
  h.api.settingsV7RoutingUi.forms.decide.modelId = '';
  server.requests.length = 0; h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtDecideRoute(), false);
  assert.equal(server.requests.length, 0, 'strict without modelId sends nothing');
  assert.ok(h.api.settingsV7RoutingUi.actionError.includes('Strict mode requires an explicit model id'));

  // Strict blocked with an explicit model: server answer shows blocked/strict/blockers, no substitution.
  h.api.settingsV7RoutingUi.forms.decide.modelId = 'remote-a';
  h.api.settingsV7RoutingUi.forms.decide.provider = 'deepseek';
  server.decideFor = (request) => { captured = request; return decisionFixture({
    outcome: 'blocked', selected: null, strict: { requestedModelId: 'remote-a', provider: 'deepseek', matchedCandidateIds: ['remote-a'], matchedCandidateId: 'remote-a', fixed: true },
    reason: 'Strict "remote-a" blocked: quota_exhausted — quota reached',
    blockers: [{ code: 'quota_exhausted', message: 'quota reached', candidateId: 'remote-a' }],
    rejected: [{ candidateId: 'local-coder', provider: 'ollama', model: 'qwen2.5-coder', code: 'strict_model_fixed', codes: ['strict_model_fixed'], reason: 'explicit selection is strict; this candidate is never substituted automatically', retryAt: null }],
    options: [{ code: 'switch_to_auto', label: 'Switch to Auto (owner decision only)', requiresOwner: true }],
    counts: { inventory: 2, evaluated: 2, eligible: 0 },
  }); };
  assert.equal(await h.api.v7rtDecideRoute(), true);
  assert.equal(captured.mode, 'strict'); assert.equal(captured.modelId, 'remote-a'); assert.equal(captured.provider, 'deepseek');
  body = routingBody(h);
  assert.ok(body.includes('data-v7rt-decision-outcome="blocked"'));
  assert.ok(body.includes('data-v7rt-strict="1"'));
  assert.ok(body.includes('strict_model_fixed'), 'other candidates reported as strict-fixed, never substituted');
  assert.ok(body.includes('data-v7rt-option-code="switch_to_auto"'));
  assert.ok(body.includes('requires an explicit owner decision'));

  // Invalid numeric fields send nothing.
  const before = server.requests.length;
  h.api.settingsV7RoutingUi.forms.decide.contextTokens = 'not-a-number';
  assert.equal(await h.api.v7rtDecideRoute(), false);
  assert.equal(server.requests.length, before, 'invalid integer field sends nothing');
  assert.ok(h.api.settingsV7RoutingUi.decisionError.includes('non-negative integer'));
  h.api.settingsV7RoutingUi.forms.decide.contextTokens = '';

  // Decision response must match the documented shape; a malformed 200 is an error.
  server.decideFor = () => ({ bogus: true });
  assert.equal(await h.api.v7rtDecideRoute(), false);
  assert.equal(h.api.settingsV7RoutingUi.decision, null, 'malformed decision is not rendered as data');
  assert.ok(h.api.settingsV7RoutingUi.decisionError.includes('unexpected decision payload'));
});

// ---------------------------------------------------------------------------
// 5. Inventory edit + stale expectedRevision re-read
// ---------------------------------------------------------------------------
test('V7 routing inventory save: PUT with expectedRevision, server re-read, invalid JSON sends nothing, stale 409 re-reads and retries', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  h.fetchDetails.length = 0; server.requests.length = 0;
  const entry = routingInventoryEntry({ id: 'local-new', model: 'new-model' });
  h.api.settingsV7RoutingUi.forms.entry.json = JSON.stringify(entry);
  assert.equal(await h.api.v7rtSaveInventoryEntry(), true);
  const puts = h.fetchDetails.filter((d) => d.method === 'PUT');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].raw, '/api/v1/v7/routing/inventory/local-new');
  const putBody = JSON.parse(puts[0].body);
  assert.equal(putBody.expectedRevision, 3, 'expectedRevision came from the real GET');
  assert.equal(putBody.entry.id, 'local-new');
  assert.equal(puts[0].body.includes('owner'), true);
  assert.equal(h.fetchDetails.filter((d) => d.method === 'GET').length, 7, 'success re-reads all seven real GETs');
  assert.equal(h.api.settingsV7RoutingUi.routingInventory.revision, 4, 'revision advanced from the real response');
  assert.ok(routingBody(h).includes('data-v7rt-entry="local-new"'), 'new entry rendered after re-read');
  assert.ok(h.api.settingsV7RoutingUi.actionNotice.includes('created'));

  // Stale revision: the server answers 409 and the client re-reads real state.
  server.routingStatus.revision = 9; server.routingInventory.revision = 9; server.routingStatus.inventoryCount = 3;
  h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtSaveInventoryEntry(), false);
  const staleError = h.api.settingsV7RoutingUi.actionError;
  assert.ok(staleError.includes('409') && staleError.includes('v7/revision-conflict'), 'stale 409 surfaced with the real code');
  assert.equal(h.fetchDetails.filter((d) => d.method === 'GET').length, 7, 'failed mutation still re-reads live state');
  assert.equal(h.api.settingsV7RoutingUi.routingInventory.revision, 9, 'revision refreshed from runtime after conflict');
  assert.equal(routingBody(h).includes('data-v7rt-action-error="1"'), true, 'real error visible after reload');
  // The retry now uses the refreshed revision.
  assert.equal(await h.api.v7rtSaveInventoryEntry(), true);
  const retry = h.fetchDetails.filter((d) => d.method === 'PUT').slice(-1)[0];
  assert.equal(JSON.parse(retry.body).expectedRevision, 9, 'retry sends the refreshed expectedRevision');

  // Client-side validation sends nothing and does not re-read.
  h.fetchDetails.length = 0;
  h.api.settingsV7RoutingUi.forms.entry.json = '{ not-json';
  assert.equal(await h.api.v7rtSaveInventoryEntry(), false);
  assert.equal(h.fetchDetails.length, 0, 'invalid JSON sends nothing');
  assert.ok(h.api.settingsV7RoutingUi.actionError.includes('not valid JSON'));
  h.api.settingsV7RoutingUi.forms.entry.json = JSON.stringify({ model: 'missing-id' });
  assert.equal(await h.api.v7rtSaveInventoryEntry(), false);
  assert.equal(h.fetchDetails.length, 0, 'entry without an id sends nothing');

  // Template + entry-edit click handlers populate the editor from real state.
  h.api.handleSettingsV7RoutingClick(control({ v7rtAction: 'entry-template' }));
  assert.ok(h.api.settingsV7RoutingUi.forms.entry.json.includes('"id": "local-coder"'));
  h.api.handleSettingsV7RoutingClick(control({ v7rtAction: 'entry-edit', v7rtEntryId: 'remote-a' }));
  assert.ok(h.api.settingsV7RoutingUi.forms.entry.json.includes('"id": "remote-a"'));
});

// ---------------------------------------------------------------------------
// 6. Workspace config / agents / plan creation + cycle rejection
// ---------------------------------------------------------------------------
test('V7 routing team setup: workspace config, agent registry, plan creation from template, dependency/cycle rejection re-reads', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  h.fetchDetails.length = 0;
  const ui = h.api.settingsV7RoutingUi;

  Object.assign(ui.forms.workspace, { workspaceId: 'w2', workflows: '[{"id":"ai_council","ref":"council-v1","enabled":true}]' });
  assert.equal(await h.api.v7rtCreateWorkspaceConfig(), true);
  let posts = h.fetchDetails.filter((d) => d.method === 'POST');
  assert.equal(posts[0].raw, '/api/v1/v7/team/workspaces');
  assert.deepEqual(JSON.parse(posts[0].body), { expectedRevision: 5, workspaceId: 'w2', workflows: [{ id: 'ai_council', ref: 'council-v1', enabled: true }] });
  assert.equal(ui.teamWorkspaces.workspaces.length, 2);
  assert.equal(ui.teamStatus.revision, 6);
  assert.ok(routingBody(h).includes('data-v7rt-workspace="w2"'));

  h.fetchDetails.length = 0;
  ui.forms.agentsEdit.json = JSON.stringify([{ id: 'agent-impl', name: 'Implementer', provider: 'deepseek', capabilities: ['implementation', 'research'], roles: ['implementer', 'researcher'], tools: ['read', 'search'], available: true, enabled: true }]);
  assert.equal(await h.api.v7rtSaveAgents(), true);
  posts = h.fetchDetails.filter((d) => d.method === 'PUT');
  assert.equal(posts[0].raw, '/api/v1/v7/team/agents');
  assert.equal(JSON.parse(posts[0].body).expectedRevision, 6);
  assert.equal(JSON.parse(posts[0].body).agents.length, 1);
  assert.equal(ui.teamAgents.agents[0].id, 'agent-impl');
  assert.ok(routingBody(h).includes('data-v7rt-agent="agent-impl"'));

  h.fetchDetails.length = 0;
  const tasks = [{ id: 't1', title: 'Research', role: 'researcher', deliverable: 'Summarise the brief.', allowedFiles: ['docs/research.md'], allowedTools: ['read'], estimatedCost: 0, deadline: '2026-12-31', test: 'Cites sources', stopCondition: 'Summary exists', dependsOn: [], requiredCapabilities: [] }];
  Object.assign(ui.forms.plan, { workspaceId: 'w1', planId: 'plan-2', goal: 'Second goal', template: 'automatic', complexity: 'standard', tasks: JSON.stringify(tasks) });
  assert.equal(await h.api.v7rtCreatePlan(), true);
  const createPost = h.fetchDetails.find((d) => d.method === 'POST' && d.raw === '/api/v1/v7/team/plans');
  const createBody = JSON.parse(createPost.body);
  assert.equal(createBody.expectedRevision, 7);
  assert.equal(createBody.workspaceId, 'w1');
  assert.equal(createBody.goal, 'Second goal');
  assert.equal(createBody.planId, 'plan-2');
  assert.equal(createBody.template, 'automatic');
  assert.equal(createBody.complexity, 'standard');
  assert.deepEqual(createBody.tasks, tasks);
  assert.equal(ui.selectedPlanId, 'plan-2', 'created plan is selected');
  assert.equal(ui.planDetail.plan.id, 'plan-2');
  assert.ok(h.fetchDetails.some((d) => d.raw === '/api/v1/v7/team/plans/plan-2'), 'plan detail GET follows the re-read');
  assert.ok(routingBody(h).includes('data-v7rt-plan-detail="plan-2"'));
  assert.ok(routingBody(h).includes('Second goal'));

  // Cycle rejection: server 400 dependency/cycle → no fake plan, full re-read.
  h.fetchDetails.length = 0;
  const cycTasks = [{ ...tasks[0], dependsOn: ['t1'] }];
  Object.assign(ui.forms.plan, { planId: 'plan-cycle', goal: 'Cycle', tasks: JSON.stringify(cycTasks) });
  assert.equal(await h.api.v7rtCreatePlan(), false);
  assert.ok(ui.actionError.includes('400') && ui.actionError.includes('dependency/cycle'), 'real cycle code surfaced');
  assert.equal(ui.teamPlans.plans.some((p) => p.id === 'plan-cycle'), false, 'no fake plan after rejection');
  assert.ok(h.fetchDetails.filter((d) => d.method === 'GET').length >= 7, 'cycle failure re-reads live state');
  assert.equal(ui.selectedPlanId, 'plan-2', 'previous selection remains');

  // 404 workspace-config-required fails closed with the real code and re-reads.
  h.fetchDetails.length = 0;
  server.override = ({ pathname, method, jsonResponse }) => (method === 'POST' && pathname === '/api/v1/v7/team/plans'
    ? jsonResponse({ error: 'workspace "w9" needs a team template config before planning', code: 'v7/team/workspace-config-required' }, 404) : undefined);
  ui.forms.plan.planId = 'plan-unconfigured'; ui.forms.plan.workspaceId = 'w9'; ui.forms.plan.tasks = JSON.stringify(tasks);
  assert.equal(await h.api.v7rtCreatePlan(), false);
  assert.ok(ui.actionError.includes('404') && ui.actionError.includes('workspace-config-required'));
  assert.ok(h.fetchDetails.filter((d) => d.method === 'GET').length >= 7, '404 mutation re-reads live state');
  server.override = null;
});

// ---------------------------------------------------------------------------
// 7. Plan detail / edit / assign / activate
// ---------------------------------------------------------------------------
test('V7 routing plan lifecycle: detail load, goal edit, stale planRevision 409, assign, activation confirm + frozen refusal', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  const ui = h.api.settingsV7RoutingUi;
  h.fetchDetails.length = 0;

  assert.equal(await h.api.v7rtOpenPlan('plan-1'), true);
  assert.equal(h.fetchDetails.filter((d) => d.method === 'GET').slice(-1)[0].raw, '/api/v1/v7/team/plans/plan-1');
  let body = routingBody(h);
  assert.ok(body.includes('data-v7rt-plan-detail="plan-1"'));
  assert.ok(body.includes('data-v7rt-task="t1"') && body.includes('data-v7rt-task-owner=""'), 'task owner shown as unowned');
  assert.ok(body.includes('data-v7rt-ownership="1"'));
  assert.equal(ui.forms.planEdit.goal, 'Ship the routing settings card', 'goal draft seeded from loaded plan');

  ui.forms.planEdit.goal = 'Edited goal for the routing card';
  h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtEditPlanGoal(), true);
  let post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/edit');
  assert.deepEqual(JSON.parse(post.body), { expectedRevision: 5, planRevision: 1, patch: { goal: 'Edited goal for the routing card' } });
  assert.equal(ui.planDetail.plan.goal, 'Edited goal for the routing card');
  assert.equal(ui.planDetail.plan.revision, 2);
  assert.equal(ui.teamStatus.revision, 6);
  assert.ok(routingBody(h).includes('Edited goal for the routing card'));

  // Stale planRevision: server advanced without the page knowing → 409 + re-read.
  server.plan.revision = 3;
  h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtAssignPlan(), false);
  assert.ok(ui.actionError.includes('409') && ui.actionError.includes('plan-revision-conflict'), 'real plan revision conflict surfaced');
  assert.equal(ui.planDetail.plan.revision, 3, 'conflict re-read refreshed the plan revision');
  assert.ok(h.fetchDetails.filter((d) => d.method === 'GET').some((d) => d.raw === '/api/v1/v7/team/plans/plan-1'));

  // Assign on the refreshed planRevision.
  h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtAssignPlan(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/assign');
  assert.deepEqual(JSON.parse(post.body), { expectedRevision: 6, planRevision: 3 });
  const t1 = ui.planDetail.plan.tasks.find((t) => t.id === 't1');
  assert.equal(t1.owner, 'agent-researcher');
  assert.equal(ui.planDetail.plan.revision, 4);
  assert.ok(routingBody(h).includes('data-v7rt-task-owner="agent-researcher"'));
  assert.ok(ui.actionNotice.includes('Assigned 1 task(s)'));

  // Activation requires a native confirm: cancel sends nothing.
  const confirmCalls = [];
  h.context.confirm = (message) => { confirmCalls.push(message); return false; };
  h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtActivatePlan(), false);
  assert.equal(confirmCalls.length, 1);
  assert.ok(confirmCalls[0].includes('plan-1'));
  assert.equal(h.fetchDetails.length, 0, 'cancelled activation sends nothing');
  assert.ok(ui.actionNotice.includes('cancelled'));
  assert.equal(ui.planDetail.plan.status, 'draft');

  h.context.confirm = (message) => { confirmCalls.push(message); return true; };
  h.fetchDetails.length = 0;
  assert.equal(await h.api.v7rtActivatePlan(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/activate');
  assert.deepEqual(JSON.parse(post.body), { expectedRevision: 7, planRevision: 4 });
  assert.equal(ui.planDetail.plan.status, 'active');
  assert.equal(ui.planDetail.plan.revision, 5);
  assert.ok(routingBody(h).includes('data-v7rt-plan-status="active"'));
  assert.ok(routingBody(h).includes('data-v7rt-plan-detail="plan-1"'));

  // Once active the client refuses further draft edits before sending anything.
  h.fetchDetails.length = 0;
  ui.forms.planEdit.goal = 'Not allowed after activation';
  assert.equal(await h.api.v7rtEditPlanGoal(), false);
  assert.equal(h.fetchDetails.length, 0, 'edit on an active plan sends nothing');
  assert.ok(ui.actionError.includes('Only a draft plan can be edited'));

  // Close plan detail via the delegated click.
  assert.equal(h.api.handleSettingsV7RoutingClick(control({ v7rtAction: 'plan-close' })), true);
  assert.equal(ui.selectedPlanId, null);
  assert.equal(routingBody(h).includes('data-v7rt-plan-detail="plan-1"'), false);
});

// ---------------------------------------------------------------------------
// 8. Ownership grant/transfer/revoke, handoff redaction, review findings
// ---------------------------------------------------------------------------
test('V7 routing ownership/handoff/review: exact revisions, confirm gates, server redaction rendered, findings add/resolve, validation sends nothing', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  const ui = h.api.settingsV7RoutingUi;
  await h.api.v7rtOpenPlan('plan-1');
  await h.api.v7rtAssignPlan();
  await h.api.v7rtActivatePlan();
  assert.equal(ui.planDetail.plan.status, 'active');
  h.fetchDetails.length = 0;

  const beforeGrant = ui.planDetail.revision;
  Object.assign(ui.forms.ownership, { owner: 'worker-1', resources: 'docs/research.md, docs/second.md' });
  assert.equal(await h.api.v7rtGrantOwnership(), true);
  let post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/ownership/grant');
  assert.deepEqual(JSON.parse(post.body), { expectedRevision: beforeGrant, owner: 'worker-1', resources: ['docs/research.md', 'docs/second.md'] });
  assert.equal(ui.planDetail.ownership.epoch, 1);
  assert.ok(routingBody(h).includes('data-v7rt-grants="1"'));
  assert.ok(routingBody(h).includes('worker-1'));

  h.fetchDetails.length = 0;
  Object.assign(ui.forms.ownership, { from: 'worker-1', to: 'worker-2', resources: 'docs/research.md' });
  assert.equal(await h.api.v7rtTransferOwnership(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/ownership/transfer');
  assert.equal(JSON.parse(post.body).from, 'worker-1');
  assert.equal(JSON.parse(post.body).to, 'worker-2');
  assert.deepEqual(JSON.parse(post.body).resources, ['docs/research.md']);
  assert.equal(ui.planDetail.ownership.epoch, 2);
  assert.equal(ui.planDetail.ownership.grants['docs/research.md'].owner, 'worker-2');
  assert.equal(ui.planDetail.ownership.grants['docs/second.md'].owner, 'worker-1');

  h.fetchDetails.length = 0;
  ui.forms.ownership.resources = '';
  assert.equal(await h.api.v7rtRevokeOwnership(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/ownership/revoke');
  assert.deepEqual(JSON.parse(post.body), { expectedRevision: ui.planDetail.revision - 1 }, 'blank resources = omit the field (revoke all)');
  assert.equal(ui.planDetail.ownership.epoch, 3);
  assert.deepEqual(Object.keys(ui.planDetail.ownership.grants), []);
  assert.ok(routingBody(h).includes('data-v7rt-grants-empty="1"'));

  h.fetchDetails.length = 0;
  Object.assign(ui.forms.handoff, {
    taskId: 't1', from: 'worker-1', to: 'worker-2', baseCommit: 'abc123', changedFiles: 'docs/research.md',
    acceptedDecisions: 'Use observed inventory only', evidence: 'apiKey=sk-live-secret-123\nTest log attached',
    outstandingQuestions: 'None', nextStep: 'Continue the routing card', resources: '',
  });
  const handoffRevBefore = ui.planDetail.revision;
  const handoffPlanRevBefore = ui.planDetail.plan.revision;
  assert.equal(await h.api.v7rtIssueHandoff(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/plans/plan-1/handoffs');
  const handoffBody = JSON.parse(post.body);
  assert.equal(handoffBody.expectedRevision, handoffRevBefore);
  assert.equal(handoffBody.planRevision, handoffPlanRevBefore);
  assert.equal(handoffBody.taskId, 't1');
  assert.equal(handoffBody.from, 'worker-1'); assert.equal(handoffBody.to, 'worker-2');
  assert.deepEqual(handoffBody.changedFiles, ['docs/research.md']);
  assert.deepEqual(handoffBody.acceptedDecisions, ['Use observed inventory only']);
  assert.deepEqual(handoffBody.evidence, ['apiKey=sk-live-secret-123', 'Test log attached']);
  assert.deepEqual(handoffBody.outstandingQuestions, ['None']);
  assert.equal(handoffBody.nextStep, 'Continue the routing card');
  assert.equal('resources' in handoffBody, false, 'blank resources omitted so the task writeFiles are used');
  assert.equal(ui.planDetail.handoffs.length, 1);
  assert.deepEqual([...ui.planDetail.handoffs[0].redactedFields], ['evidence']);
  let body = routingBody(h);
  assert.ok(body.includes('data-v7rt-handoff="ho_1"'));
  assert.ok(body.includes('redactedFields: evidence'), 'server redaction field names rendered');
  assert.ok(body.includes('[REDACTED]'), 'redacted value shown');
  assert.equal(JSON.stringify(ui.planDetail).includes('sk-live-secret-123'), false, 'raw secret never returned by the runtime');
  assert.deepEqual([...ui.planDetail.handoffs[0].evidence], ['[REDACTED]', 'Test log attached']);
  assert.equal(routingBody(h).includes('sk-live-secret-123'), true, 'only the owners own draft textarea still holds the typed value');
  assert.ok(ui.actionNotice.includes('redactedFields 1'));

  h.fetchDetails.length = 0;
  ui.forms.handoff.evidence = '';
  assert.equal(await h.api.v7rtIssueHandoff(), false);
  assert.equal(h.fetchDetails.length, 0, 'handoff without evidence sends nothing');
  assert.ok(ui.actionError.includes('evidence needs at least one entry'));

  // Review findings: add + resolve exact bodies, refreshed review state.
  h.fetchDetails.length = 0;
  Object.assign(ui.forms.finding, { reviewId: 'rv_1', criterionId: 'crit_a', summary: 'Observed statuses are not listed', severity: 'blocker', steps: 'open settings; inspect the card', expected: 'The card lists observed statuses', actual: 'The list was absent' });
  assert.equal(await h.api.v7rtAddFinding(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/reviews/rv_1/findings');
  const findingBody = JSON.parse(post.body);
  assert.equal(findingBody.expectedRevision, ui.teamStatus.revision - 1);
  assert.equal(findingBody.criterionId, 'crit_a');
  assert.equal(findingBody.summary, 'Observed statuses are not listed');
  assert.equal(findingBody.severity, 'blocker');
  assert.deepEqual(findingBody.reproduction, { steps: ['open settings', 'inspect the card'], expected: 'The card lists observed statuses', actual: 'The list was absent' });
  assert.ok(routingBody(h).includes('data-v7rt-finding="fd_rv_1_1"'));
  assert.ok(routingBody(h).includes('data-v7rt-finding-status="open"'));

  h.fetchDetails.length = 0;
  Object.assign(ui.forms.resolve, { reviewId: 'rv_1', findingId: 'fd_rv_1_1', evidence: 'Screenshot and VM test pass' });
  assert.equal(await h.api.v7rtResolveFinding(), true);
  post = h.fetchDetails.find((d) => d.method === 'POST');
  assert.equal(post.raw, '/api/v1/v7/team/reviews/rv_1/findings/fd_rv_1_1/resolve');
  assert.ok(JSON.parse(post.body).expectedRevision > 0);
  assert.equal(JSON.parse(post.body).evidence, 'Screenshot and VM test pass');
  assert.ok(routingBody(h).includes('data-v7rt-finding-status="resolved"'));
  assert.ok(ui.actionNotice.includes('resolved with evidence'));

  h.fetchDetails.length = 0;
  ui.forms.finding.steps = '';
  ui.forms.finding.summary = 'No repro';
  assert.equal(await h.api.v7rtAddFinding(), false);
  assert.equal(h.fetchDetails.length, 0, 'finding without reproduction sends nothing');
  assert.ok(ui.actionError.includes('reproduction steps'));
});

// ---------------------------------------------------------------------------
// 9. Routing handoff preview (read-only, server-redacted checkpoint)
// ---------------------------------------------------------------------------
test('V7 routing handoff preview: checkpoint + fromCandidateId only, read-only, unreconciled blocked, redacted summary, invalid JSON sends nothing', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  const ui = h.api.settingsV7RoutingUi;
  h.fetchDetails.length = 0;
  server.requests.length = 0;

  ui.forms.routingHandoff.checkpoint = '{ bad json';
  ui.forms.routingHandoff.fromCandidateId = 'remote-a';
  assert.equal(await h.api.v7rtPreviewRoutingHandoff(), false);
  assert.equal(h.fetchDetails.length, 0, 'invalid checkpoint JSON sends nothing');
  assert.ok(ui.actionError.includes('not valid JSON'));

  Object.assign(ui.forms.routingHandoff, {
    checkpoint: JSON.stringify({ id: 'cp-1', revision: 3, baseCommit: 'abc123', reconciled: true, reconciledAt: isoAt(T0 - 1000), apiKey: 'never-copied-secret' }),
    fromCandidateId: 'remote-a',
  });
  server.handoffResponse = {
    schema: 'shall.providerRouting.handoff.v1', decidedAt: isoAt(T0), allowed: false, outcome: 'blocked', code: 'handoff_no_eligible_destination',
    reason: 'Handoff not allowed: no eligible candidate', blockers: [{ code: 'local_only', message: 'remote candidate rejected' }],
    options: [{ code: 'reconcile_checkpoint', label: 'Reconcile the checkpoint before handing off', requiresOwner: false }],
    from: { candidateId: 'remote-a', provider: 'deepseek', model: 'deepseek-chat', locality: 'remote' }, to: null,
    checkpoint: { id: 'cp-1', revision: 3, baseCommit: 'abc123', reconciled: true, omittedFields: ['apiKey'] },
    route: { outcome: 'blocked' },
  };
  assert.equal(await h.api.v7rtPreviewRoutingHandoff(), true);
  assert.equal(server.requests.length, 1, 'preview is read-only (no re-read, no mutation)');
  const prevPost = h.fetchDetails[0];
  assert.equal(prevPost.raw, '/api/v1/v7/routing/handoff/plan');
  const prevBody = JSON.parse(prevPost.body);
  assert.equal(prevBody.fromCandidateId, 'remote-a');
  assert.equal(prevBody.checkpoint.id, 'cp-1');
  assert.equal('request' in prevBody, false);
  assert.equal('now' in prevBody, false);
  let body = routingBody(h);
  assert.ok(body.includes('data-v7rt-routing-handoff-result="1"'));
  assert.ok(body.includes('data-v7rt-routing-handoff-allowed="false"'));
  assert.ok(body.includes('handoff_no_eligible_destination'));
  assert.ok(body.includes('omitted credential-looking fields: apiKey'), 'server-redacted checkpoint omission shown');
  assert.equal(JSON.stringify(ui.routingHandoff).includes('never-copied-secret'), false, 'redacted checkpoint value is never returned');
  assert.equal(routingBody(h).includes('never-copied-secret'), true, 'only the owners own checkpoint draft textarea still holds the typed value');
  assert.ok(body.includes('data-v7rt-checkpoint-redaction="1"'));

  // allowed:true response with a destination.
  server.handoffResponse = {
    schema: 'shall.providerRouting.handoff.v1', decidedAt: isoAt(T0), allowed: true, outcome: 'selected', code: 'handoff_authorized',
    reason: 'Reconciled checkpoint "cp-1" allows handoff from "deepseek/deepseek-chat" to "ollama/qwen2.5-coder".',
    blockers: [], options: [], from: { candidateId: 'remote-a', provider: 'deepseek', model: 'deepseek-chat', locality: 'remote' },
    to: { candidateId: 'local-coder', provider: 'ollama', model: 'qwen2.5-coder', locality: 'local', estimatedCostMinor: 0 },
    checkpoint: { id: 'cp-1', omittedFields: [] }, route: { outcome: 'selected' },
  };
  assert.equal(await h.api.v7rtPreviewRoutingHandoff(), true);
  body = routingBody(h);
  assert.ok(body.includes('data-v7rt-routing-handoff-allowed="true"'));
  assert.ok(body.includes('data-v7rt-routing-handoff-result="1"'));
  assert.ok(body.includes('local-coder'));
  assert.ok(body.includes('est. 0 minor'));

  // Required fromCandidateId.
  h.fetchDetails.length = 0;
  ui.forms.routingHandoff.fromCandidateId = '';
  assert.equal(await h.api.v7rtPreviewRoutingHandoff(), false);
  assert.equal(h.fetchDetails.length, 0);
  assert.ok(ui.actionError.includes('fromCandidateId is required'));
});

// ---------------------------------------------------------------------------
// 10. Fail closed: 401/403 owner-only, 404/503/malformed per section, zero-request non-owner, recovery
// ---------------------------------------------------------------------------
test('V7 routing fail closed: 401/403 block and clear all state, 404/503/malformed clear only the failing section, non-owner sends zero requests, recovery', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  const ui = h.api.settingsV7RoutingUi;
  assert.ok(routingBody(h).includes('data-v7rt-inventory-list="1"'));

  server.override = ({ jsonResponse }) => jsonResponse({ error: 'route not wired for this principal', code: 'authz/route-not-wired' }, 403);
  assert.equal(await h.api.loadSettingsV7Routing(), false);
  assert.equal(ui.blocked, true);
  assert.equal(ui.routingStatus, null); assert.equal(ui.routingInventory, null); assert.equal(ui.teamStatus, null); assert.equal(ui.teamPlans, null); assert.equal(ui.teamReviews, null);
  let body = routingBody(h);
  assert.ok(body.includes('data-v7rt-blocked="1"') && body.includes('data-v7rt-owner-only-blocked="1"'));
  assert.ok(body.includes('Owner-only'));
  assert.equal(body.includes('data-v7rt-inventory-list'), false, 'no stale inventory after 403');
  assert.equal(body.includes('data-v7rt-decision-form'), false, 'no forms after 403');
  assert.equal(body.includes('data-v7rt-review='), false, 'no stale review rows after 403');

  // Recovery on the next real 200 load.
  server.override = null;
  assert.equal(await h.api.loadSettingsV7Routing(), true);
  assert.equal(ui.blocked, false);
  body = routingBody(h);
  assert.ok(body.includes('data-v7rt-inventory-list="1"'));
  assert.equal(body.includes('data-v7rt-blocked'), false);

  server.override = ({ pathname, jsonResponse }) => (pathname === '/api/v1/v7/routing/status' ? jsonResponse({ error: 'sign in required', code: 'auth/not-signed-in' }, 401) : undefined);
  assert.equal(await h.api.loadSettingsV7Routing(), false);
  assert.equal(ui.blocked, true, '401 also blocks owner-only');
  assert.ok(routingBody(h).includes('data-v7rt-blocked="1"'));
  server.override = null;
  assert.equal(await h.api.loadSettingsV7Routing(), true);

  // 404 only on team plans → that section clears, routing stays healthy.
  server.override = ({ pathname, method, jsonResponse }) => (method === 'GET' && pathname === '/api/v1/v7/team/plans' ? jsonResponse({ error: 'not found', code: 'not-found' }, 404) : undefined);
  assert.equal(await h.api.loadSettingsV7Routing(), true);
  assert.equal(ui.errors.teamPlans.kind, 'unsupported');
  assert.equal(ui.teamPlans, null);
  assert.ok(ui.routingInventory, 'healthy routing inventory stays');
  body = routingBody(h);
  assert.ok(body.includes('data-v7rt-error="teamPlans"') && body.includes('data-v7rt-error-kind="unsupported"'));
  assert.ok(body.includes('data-v7rt-entry="local-coder"'), 'other sections keep rendering when one fails');
  assert.equal(body.includes('data-v7rt-plan-create-form'), false, 'plan create form hidden while plans failed');
  server.override = null;
  assert.equal(await h.api.loadSettingsV7Routing(), true);
  assert.deepEqual(Object.keys(ui.errors), [], 'errors cleared after a real recovery');

  // 503 on routing status → unavailable with the real code; team stays healthy.
  server.override = ({ pathname, jsonResponse }) => (pathname === '/api/v1/v7/routing/status' ? jsonResponse({ error: 'state digest mismatch', code: 'v7/routing-state-unreadable' }, 503) : undefined);
  assert.equal(await h.api.loadSettingsV7Routing(), true);
  assert.equal(ui.errors.routingStatus.kind, 'unavailable');
  assert.equal(ui.routingStatus, null);
  body = routingBody(h);
  assert.ok(body.includes('data-v7rt-error="routingStatus"') && body.includes('data-v7rt-error-kind="unavailable"'));
  assert.ok(body.includes('v7/routing-state-unreadable'));
  assert.ok(body.includes('data-v7rt-team-revision="1"'), 'team status still rendered');
  server.override = null;
  assert.equal(await h.api.loadSettingsV7Routing(), true);

  // Malformed 200 → invalid; that section's data is cleared, never rendered.
  server.override = ({ pathname, jsonResponse }) => (pathname === '/api/v1/v7/routing/inventory' ? jsonResponse({ revision: 3, inventory: { entries: 'not-an-array' } }) : undefined);
  assert.equal(await h.api.loadSettingsV7Routing(), true);
  assert.equal(ui.errors.routingInventory.kind, 'invalid');
  assert.equal(ui.routingInventory, null);
  body = routingBody(h);
  assert.ok(body.includes('data-v7rt-error="routingInventory"') && body.includes('data-v7rt-error-kind="invalid"'));
  assert.equal(body.includes('data-v7rt-entry="local-coder"'), false, 'malformed inventory is not rendered');
  assert.equal(body.includes('data-v7rt-decision-form'), false, 'decision form unavailable while inventory is invalid');
  server.override = null;
  assert.equal(await h.api.loadSettingsV7Routing(), true);

  // A positively identified non-owner sends ZERO requests and sees no live state.
  const server2 = createV7Server();
  const second = await makeRoutingHarness(server2);
  second.h.api.state.auth.phase = 'signed_in';
  second.h.api.state.auth.user = { isInstanceOwner: false };
  assert.equal(await second.h.api.loadSettingsV7Routing(), false);
  assert.equal(second.h.fetchCalls.length, 0, 'non-owner sends zero routing/team requests');
  assert.equal(second.h.api.settingsV7RoutingUi.blocked, true);
  const nb = routingBody(second.h);
  assert.ok(nb.includes('data-v7rt-owner-only-blocked="1"'));
  assert.equal(nb.includes('data-v7rt-decision-form'), false);
  assert.equal(nb.includes('data-v7rt-inventory-list'), false);
  // Clearing the non-owner identity recovers with real reads.
  second.h.api.state.auth.phase = 'local';
  second.h.api.state.auth.user = null;
  assert.equal(await second.h.api.loadSettingsV7Routing(), true);
  assert.equal(second.h.fetchCalls.filter((c) => c.startsWith('/api/v1/v7/')).length, 7);
});

// ---------------------------------------------------------------------------
// 11. Refresh, drafts, no timers
// ---------------------------------------------------------------------------
test('V7 routing refresh: re-reads the real GETs + open plan detail, preserves form drafts, adds no timer', async () => {
  const server = createV7Server();
  const { h } = await makeRoutingHarness(server);
  await h.api.loadSettingsV7Routing();
  const ui = h.api.settingsV7RoutingUi;
  await h.api.v7rtOpenPlan('plan-1');
  ui.forms.decide.sensitivity = 'restricted';
  ui.forms.entry.json = '{"id":"draft-entry","provider":"x","model":"y","locality":"local"}';
  ui.forms.planEdit.goal = 'Draft goal kept across refresh';
  ui.forms.handoff.baseCommit = 'draft-commit';
  h.fetchDetails.length = 0;
  assert.equal(await h.api.refreshSettingsV7Routing(), true);
  const gets = h.fetchDetails.filter((d) => d.method === 'GET').map((d) => d.raw);
  assert.equal(gets.length, 8, 'seven real GETs plus the open plan detail GET');
  for (const path of ROUTING_PATHS) assert.ok(gets.includes(path), `refresh re-reads ${path}`);
  assert.ok(gets.includes('/api/v1/v7/team/plans/plan-1'));
  assert.equal(h.fetchDetails.filter((d) => d.method !== 'GET').length, 0, 'refresh performs no writes');
  assert.equal(ui.forms.decide.sensitivity, 'restricted', 'decision draft preserved');
  assert.equal(ui.forms.entry.json, '{"id":"draft-entry","provider":"x","model":"y","locality":"local"}', 'inventory draft preserved');
  assert.equal(ui.forms.planEdit.goal, 'Draft goal kept across refresh', 'plan edit draft preserved');
  assert.equal(ui.forms.handoff.baseCommit, 'draft-commit', 'handoff draft preserved');
  const body = routingBody(h);
  assert.ok(body.includes('value="restricted" selected'), 'saved draft selection rendered');
  assert.ok(body.includes('Draft goal kept across refresh'), 'goal draft rendered');
  assert.ok(body.includes('draft-commit'), 'handoff draft rendered');
  assert.equal(h.timers.length, 0, 'the routing UI adds no timers');
  assert.equal(typeof ui.pollTimer, 'undefined', 'no polling timer state exists');

  // A failed refresh clears actionError first, then shows the real per-section error.
  server.override = ({ pathname, jsonResponse }) => (pathname === '/api/v1/v7/team/status' ? jsonResponse({ error: 'disk unavailable', code: 'v7/team-state-unreadable' }, 503) : undefined);
  assert.equal(await h.api.refreshSettingsV7Routing(), true);
  assert.equal(ui.errors.teamStatus.kind, 'unavailable');
  assert.ok(routingBody(h).includes('v7/team-state-unreadable'));
  assert.equal(ui.forms.decide.sensitivity, 'restricted', 'draft survives a failed refresh');
  server.override = null;
  assert.equal(await h.api.refreshSettingsV7Routing(), true);
  assert.deepEqual(Object.keys(ui.errors), []);
});
