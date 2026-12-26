// W877 — Operations Center (Wave 1): global read-only Executive Overview.
//
// VM + static tests for the REAL apps/local-runtime/src/v3-client.js with the
// real sidebarModel / experienceRoute exports injected (only imports stripped)
// and a mocked fetch boundary. No external browser or network dependency in
// this default test; live Chromium evidence is recorded under
// reports/evidence/w877-ops-center-ui-overview/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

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
  };

  function jsonResponse(payload, status = 200) {
    const text = JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  let ops = { responses: {}, fail: {} };
  if (options.ops) ops = { responses: options.ops.responses || {}, fail: options.ops.fail || {} };
  const fetchCalls = [];
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    fetchCalls.push({ path: raw, method: (opts && opts.method) || 'GET', cache: opts && opts.cache, credentials: opts && opts.credentials, headers: (opts && opts.headers) || {} });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (Object.prototype.hasOwnProperty.call(ops.fail, pathname)) {
      const failure = ops.fail[pathname];
      if (failure === 'throw') throw new TypeError('synthetic network failure');
      if (typeof failure === 'function') return failure();
      return jsonResponse({ error: 'synthetic failure', code: failure.code || 'ops/test-failure' }, failure.status || 500);
    }
    if (Object.prototype.hasOwnProperty.call(ops.responses, pathname)) return jsonResponse(ops.responses[pathname]);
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
    if (pathname === '/api/v1/plugins') return jsonResponse({ plugins: [] });
    if (pathname === '/api/v1/plugins/catalog') return jsonResponse({ version: 1, asOf: '', count: 0, entries: [] });
    if (pathname === '/api/v1/plugins/adapters/status') return jsonResponse({ records: {}, tools: [] });
    if (pathname === '/api/v1/memory') return jsonResponse({ memories: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: options.width || 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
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
    'openOperationsCenter', 'loadOpsOverview', 'opsCenterDrill', 'opsCenterRestoreUnderlying',
    'opsCenterCloseState', 'opsCenterReset', 'opsCenterAccess', 'paintOpsOverview', 'handleViewClick',
    'activatePrimaryTab', 'applyLocale', 'currentLocale', 'openAccountSettings', 'setView',
    // W886 regression coverage: auth reset and underlying-chrome restore.
    'finishSignedOut', 'resetWorkspaceMemory', 'renderAuthScreen', 'updateRouteStatus',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__sidebar = { ${exportNames.join(', ')},
  getNav: () => nav, getNavContext: () => navContext, getSidebarModel: () => sidebarModel,
  getSidebarPreferences: () => sidebarPreferences, getSidebarDrawer: () => sidebarDrawerState,
  getSidebarFocusId: () => sidebarFocusId, getSidebarOffsets: () => sidebarOffsets,
  getOpsUi: () => opsCenterUi,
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
    context, api, document, documentElement, localStorage, storage, fetchCalls, elements, window, windowListeners, ops,
    getElement: (selector) => elements.get(selector),
    setWidth(width) { context.innerWidth = width; window.innerWidth = width; },
    setUrl,
    setOps(next) { ops = { responses: (next && next.responses) || {}, fail: (next && next.fail) || {} }; },
  };
}

function control(dataset) {
  const el = {
    tagName: 'BUTTON', dataset,
    closest(selector) {
      if (selector === '[data-sidebar-conversation-menu]' && dataset.sidebarConversationMenu !== undefined) return el;
      if (selector === '[data-sidebar-more]' && dataset.sidebarMore !== undefined) return el;
      if (selector === '[data-sidebar-less]' && dataset.sidebarLess !== undefined) return el;
      if (selector === '[data-sidebar-toggle]' && dataset.sidebarToggle !== undefined) return el;
      if (selector === '[data-sidebar-id]' && dataset.sidebarId !== undefined) return el;
      return null;
    },
  };
  return el;
}
function clickSidebar(h, dataset) { h.api.handleSidebarClick({ target: control(dataset) }); }

// ---------------------------------------------------------------------------
// Fixtures — shapes copied from live temp-runtime responses at 8e0ebf6f
// (see reports/evidence/w877-ops-center-ui-overview/live-evidence.json groundTruth).
// ---------------------------------------------------------------------------
const OPS_URL_LIST = [
  '/api/v1/health', '/api/v1/compute/nodes', '/api/v1/v7/storage/admission',
  '/api/v1/models', '/api/v1/v7/mission-control', '/api/v1/v7/governance/diagnostics',
];
const CODE_BOOT = '/v3?workspaceId=w1&experience=code&view=code&projectId=p1';
const CHAT_BOOT_W2 = '/v3?workspaceId=w2&experience=chat&view=chat';

function opsStorageFixture() {
  return {
    schema: 'shall.storageAdmission.v1', version: 1, generatedAt: '2026-12-26T12:00:05.000Z',
    readOnly: true, dryRun: true, sideEffects: false, deletionPerformed: false, cleanupNotOffered: true,
    actionsAvailable: false, approvalToken: null,
    snapshot: {
      capturedAt: '2026-12-26T12:00:04.000Z', source: 'fs.statfs', path: '/System/Volumes/Data',
      totalBytes: 1000 * 1024 ** 3, freeBytes: 200 * 1024 ** 3, usedBytes: 800 * 1024 ** 3, usedRatio: 0.8, freeRatio: 0.2,
    },
    pressure: { level: 'warn', reasons: ['warn-free-bytes'], budgetExceededBytes: 0 },
    device: { id: 'device-a', label: 'Device A synthetic', budgetBytes: 1000, minFreeBytes: 100, admissionBlockAtOrAbove: 'warn', thresholds: {} },
    categories: [],
    quotaTotals: { categories: 0, measuredCategories: 0, usedBytes: 0, capBytes: 0, reservedBytes: 0, overCapBytes: 0, reclaimableBytes: 0, overCapCategories: [] },
    inventory: { supplied: false }, notes: [], limitations: [], admission: null,
  };
}

function opsFixtures() {
  return {
    '/api/v1/health': { status: 'ok', app: 'Vanthor', version: '0.1.0', dataProfile: { id: 'w877-synthetic', dataDir: '/tmp/should-not-render' }, time: '2026-12-26T12:00:00.000Z' },
    '/api/v1/compute/nodes': {
      nodes: [
        { id: 'cn_1', name: 'Device B', status: 'enrolled', networkHealth: 'online', reportedNetworkHealth: 'online', heartbeatStale: false, heartbeatAgeMs: 12000, lastHeartbeatAt: '2026-12-26T11:59:48.000Z' },
        { id: 'cn_2', name: 'Device C', status: 'enrolled', networkHealth: 'degraded', heartbeatStale: false, lastHeartbeatAt: '2026-12-26T11:59:30.000Z' },
        { id: 'cn_3', name: 'Device D', status: 'enrolled', networkHealth: 'offline', heartbeatStale: true, lastHeartbeatAt: '2026-12-26T11:40:00.000Z' },
        { id: 'cn_4', name: 'Paused node', status: 'paused', networkHealth: 'online', heartbeatStale: false, lastHeartbeatAt: '2026-12-26T11:58:00.000Z' },
        { id: 'cn_5', name: 'Revoked node', status: 'revoked', networkHealth: 'online' },
      ],
    },
    '/api/v1/v7/storage/admission': opsStorageFixture(),
    '/api/v1/models': {
      models: [
        { source: 'ollama', lifecycle: 'active' }, { source: 'ollama', lifecycle: 'qualified' },
        { source: 'ollama', lifecycle: 'disabled' }, { source: 'ollama', lifecycle: 'discovered' },
        { source: 'openai', lifecycle: 'active' },
      ],
    },
    '/api/v1/v7/mission-control': {
      schema: 'shall.missionControl.v1', generatedAt: '2026-12-26T12:00:06.000Z',
      rows: [{ id: 'g1', state: 'active' }, { id: 'g2', state: 'blocked' }],
      summary: { rowCount: 2, byState: { draft: 0, active: 1, blocked: 1, needs_action: 0, completed: 0 }, rowsNeedingAction: 1, pendingOwnerDecisions: 2, completedGoals: 0 },
      runtime: { sources: { runningPromptRuns: 3, goalCount: 2 } },
    },
    '/api/v1/v7/governance/diagnostics': {
      schema: 'shall.governance.diagnostics.v1', version: 1, readOnly: true, advisoryOnly: true, actionsAvailable: false,
      asOf: '2026-12-26T12:00:07.000Z',
      summary: { status: 'attention', findingCount: 2, bySeverity: { critical: 0, warning: 1, info: 1 }, pendingEffectiveApprovalCount: 2, activeEmergencyStopCount: 0, stopControlDisplay: 'active', stopped: false, nightShiftStatus: 'idle', unavailableSections: [] },
      findings: [{ severity: 'warning', code: 'approvals_pending' }, { severity: 'info', code: 'approvals_pending' }],
    },
  };
}

function opsCalls(h) {
  return h.fetchCalls.filter((call) => { try { return OPS_URL_LIST.includes(new URL(call.path, 'http://127.0.0.1:3995').pathname); } catch { return false; } });
}
function html(h) { return h.getElement('#v3-view').innerHTML; }
function cardFragment(markup, key) {
  const start = markup.indexOf(`data-ops-card="${key}"`);
  assert.ok(start >= 0, `card ${key} present`);
  const open = markup.lastIndexOf('<article', start);
  const end = markup.indexOf('</article>', start);
  return markup.slice(open, end + '</article>'.length);
}
function opsButton(dataset) {
  return { tagName: 'BUTTON', dataset, closest(selector) { return selector === 'button, [data-suggestion]' ? this : null; }, getAttribute() { return null; }, hasAttribute() { return false; } };
}
async function bootOwner(h) {
  h.api.state.auth.phase = 'local'; h.api.state.auth.blocked = false; h.api.state.auth.locked = false; h.api.state.auth.user = null;
  const ok = await h.api.bootNavigation();
  assert.equal(ok, true, 'owner route booted');
  await tick();
  return h.api.getSidebarModel();
}
async function openOpsAndWait(h) {
  await h.api.openOperationsCenter();
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false, 'Operations Center read settled');
}

// ---------------------------------------------------------------------------
// 1. Static wiring / contract
// ---------------------------------------------------------------------------
test('W877 static: Operations Center is additive in v3-client/style and reads exactly six existing GET endpoints read-only', () => {
  const block = sliceBetween('// W877 — Operations Center (Wave 1): global, read-only Executive Overview.', '// Delegated events');
  for (const path of OPS_URL_LIST) assert.ok(block.includes(`'${path}'`), `source registers ${path}`);
  const sourcesBlock = sliceBetween('const OPS_CENTER_SOURCES = Object.freeze([', ']);');
  assert.equal(count(sourcesBlock, 'path: '), 6, 'exactly six Executive Overview sources');
  // One read helper with explicit GET/no-store/same-origin options.
  assert.ok(block.includes("method: 'GET', cache: 'no-store', credentials: 'same-origin'"), 'no-store same-origin GET helper');
  // No mutation verbs, no direct fetch, no polling timers in the Operations Center block.
  for (const banned of ["method: 'POST'", "method: 'PATCH'", "method: 'PUT'", "method: 'DELETE'", 'post(', 'patch(', 'fetch(', 'setInterval(']) {
    assert.ok(!block.includes(banned), `Operations Center block contains no ${banned}`);
  }
  assert.ok(!/\bsetTimeout\([^)]*loadOpsOverview/.test(block), 'no timer triggers an Operations Center reload');
  // Existing owner/auth gates are used; blocked paths never call api/fetch.
  assert.ok(block.includes('ownerOnlyUiAllowed') && block.includes('authContentAllowed'), 'existing owner/content gates');
  const gate = sliceBetween('function opsCenterAccess() {', 'function opsCenterOverlayActive() {');
  assert.ok(gate.includes("reason: 'non_owner'") && gate.includes("reason: 'locked'") && gate.includes("reason: 'checking'"), 'gate classifies blocked states');
  assert.ok(!gate.includes('api(') && !gate.includes('fetch('), 'gate itself performs no request');
  // No fourth primary mode: EXPERIENCE_IDS is untouched and the new group is a plain sidebar group.
  assert.ok(SOURCE.includes("const EXPERIENCE_IDS = ['chat', 'code', 'game', 'marketplace'];"), 'primary experiences unchanged');
  assert.ok(block.includes("id: OPS_CENTER_SIDEBAR_GROUP_ID") && block.includes("kind: 'opsCenter'"), 'additive sidebar group, not a mode');
  assert.ok(!block.includes('EXPERIENCE_IDS.push') && !block.includes("EXPERIENCE_IDS = [..., 'ops"), 'no new primary mode');
  // CSS: scoped, token-only, responsive, RTL and reduced motion hooks.
  const css = CSS.slice(CSS.indexOf('W877 — Operations Center (Wave 1)'));
  assert.ok(css.length > 500, 'Operations Center CSS section present');
  assert.ok(css.includes('.ops-center') && css.includes('.ops-metrics-grid') && css.includes('.ops-card'));
  assert.ok(css.includes('minmax(min(100%, 300px), 1fr)'), 'fluid grid with no fixed card width');
  assert.ok(css.includes('@media (max-width: 640px)') && css.includes('@media (max-width: 380px)'), 'phone breakpoints');
  assert.ok(css.includes('html[lang="ar"]'), 'RTL/LTR code-isolation hook via lang (the overlay root sets dir="rtl" in markup)');
  assert.ok(block.includes("dirAttr = ar ? ' lang=\"ar\" dir=\"rtl\"'"), 'Operations Center root carries lang/dir for Arabic');
  // No motion is added by this block (v10-ux-responsive-shell pins that the
  // additive CSS introduces no animation/transition declarations).
  assert.ok(!/\b(?:animation|transition|@keyframes)\s*:/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no motion declarations added');
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(css), 'no fixed hex colours in the Operations Center CSS');
  assert.ok(!css.includes('url(') && !css.includes('@import'), 'no external assets');
  assert.ok(!/(?:^|\s)(?:min-width|width):\s*(?:[2-9]\d{2,}|\d{4,})px/.test(css), 'no fixed wide pixel widths');
});

// ---------------------------------------------------------------------------
// 2. Global sidebar destination, active state, keyboard
// ---------------------------------------------------------------------------
test('W877 VM: grouped sidebar exposes Operations Center from any route, keeps Chat/Code/Game Studio/Marketplace, and is keyboard reachable', async () => {
  const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  const model = await bootOwner(h);
  const sidebarHtml = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.ok(sidebarHtml.includes('data-sidebar-group="opsCenter"'), 'Operations Center group rendered');
  assert.ok(sidebarHtml.includes('data-sidebar-id="ops:overview"'), 'Executive Overview entry rendered');
  assert.ok(sidebarHtml.includes('Operations Center') && sidebarHtml.includes('Executive Overview'));
  const order = [...sidebarHtml.matchAll(/data-sidebar-group="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(order.indexOf('opsCenter') > order.indexOf('modes'), 'after the primary modes');
  assert.ok(order.indexOf('opsCenter') < order.indexOf('quickActions'), 'before quick actions');
  assert.equal(count(sidebarHtml, 'data-sidebar-id="mode:'), 4, 'primary modes unchanged: Chat / Code / Game Studio / Marketplace (+ Marketplace is the 4th experience tab)');
  assert.equal(count(sidebarHtml, 'aria-current="page"'), 1, 'still exactly one active destination');
  assert.ok(!/data-sidebar-id="ops:overview"[^>]*aria-current/.test(sidebarHtml), 'inactive until opened');
  // Keyboard: newest entry sits in the roving focusOrder right after the last mode.
  const opsIndex = model.focusOrder.indexOf('ops:overview');
  assert.ok(opsIndex > model.focusOrder.indexOf('mode:marketplace'), 'in focus order after modes');
  assert.ok(opsIndex < model.focusOrder.indexOf('quick:new'), 'before quick actions');
  const resolved = sidebarModel.resolveSidebarKey(model, 'mode:marketplace', 'ArrowDown');
  assert.equal(resolved.focusId, 'ops:overview', 'ArrowDown reaches Operations Center');
  const opsEntry = model.entries.find((entry) => entry.id === 'ops:overview');
  assert.ok(opsEntry && opsEntry.focusable === true && opsEntry.ariaLabel !== undefined || opsEntry.accessibleLabel !== undefined);
  assert.ok(opsEntry.accessibleLabel.includes('Operations Center') && opsEntry.accessibleLabel.includes('Executive Overview'), 'accessible name');

  h.fetchCalls.length = 0;
  await h.api.activateSidebarEntry('ops:overview');
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false, 'Operations Center loaded');
  assert.equal(h.api.getNav().route.view, 'code', 'overlay does not rewrite the route view');
  assert.equal(h.api.getNav().route.experience, 'code');
  assert.equal(h.api.getNav().route.projectId, 'p1');
  assert.equal(h.api.state.primaryTab, 'code', 'primary mode unchanged');
  const afterModel = h.api.getSidebarModel();
  assert.deepEqual(JSON.parse(JSON.stringify(afterModel.activeIds)), ['ops:overview'], 'Operations Center is the one active destination while open');
  const opened = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(opened, 'aria-current="page"'), 1, 'exactly one aria-current while open');
  assert.ok(/data-sidebar-id="ops:overview"[^>]*aria-current="page"/.test(opened));
  assert.ok(!/data-sidebar-id="mode:code"[^>]*aria-current/.test(opened), 'underlying mode is not also marked current');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-ops-center="overview"'));
  assert.equal(opsCalls(h).length, 6, 'open performs exactly one GET per source');
  for (const call of opsCalls(h)) {
    const url = new URL(call.path, 'http://127.0.0.1:3995');
    assert.equal(url.search, '', `global read carries no project/workspace/conversation query: ${call.path}`);
    assert.equal(call.method, 'GET');
    assert.equal(call.cache, 'no-store');
    assert.equal(call.credentials, 'same-origin');
  }
  // The global destination reads the same sources from a project-less workspace.
  const h2 = createHarness({ url: CHAT_BOOT_W2, ops: { responses: opsFixtures() } });
  await bootOwner(h2);
  h2.fetchCalls.length = 0;
  await h2.api.activateSidebarEntry('ops:overview');
  await waitFor(() => h2.api.getOpsUi().loaded === true && h2.api.getOpsUi().loading === false, 'project-less Operations Center loaded');
  assert.equal(h2.api.getNav().route.workspaceId, 'w2');
  assert.equal(h2.api.getNav().route.projectId, null);
  assert.equal(opsCalls(h2).length, 6);
  for (const call of opsCalls(h2)) assert.equal(new URL(call.path, 'http://127.0.0.1:3995').search, '');
  assert.ok(html(h2).includes('2 goal row(s)'));
  assert.ok(cardFragment(html(h2), 'cost').includes('Select a project first to open Outcome Economics.'), 'project-less route does not offer a project-scoped drill-down');
  assert.ok(!cardFragment(html(h2), 'cost').includes('data-ops-drill="outcomes"'));
  // Leaving through a primary mode closes the overlay and routes to that mode.
  await h.api.activateSidebarEntry('mode:game');
  await tick();
  assert.equal(h.api.getOpsUi().open, false, 'overlay closed by sidebar navigation');
  assert.equal(h.api.getNav().route.experience, 'game');
  assert.equal(count(h.getElement('#v3-sidebar-groups').innerHTML, 'aria-current="page"'), 1, 'one current after navigation');
});

test('W877 VM: Back, same-route sidebar clicks and the underlying view restore without any Operations Center refetch', async () => {
  const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await h.api.activateSidebarEntry('ops:overview');
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false);
  assert.equal(opsCalls(h).length, 6);

  // Explicit Back button restores the underlying Code view; no Ops read.
  h.api.handleViewClick({ target: opsButton({ opsClose: '1' }) });
  await waitFor(() => h.api.getOpsUi().open === false && html(h).includes('CODE WORKSPACE'), 'underlying Code view restored');
  assert.equal(h.api.getNav().route.view, 'code');
  assert.ok(!html(h).includes('data-ops-center="overview"'));
  assert.equal(opsCalls(h).length, 6, 'closing/restoring does not re-read Operations Center sources');
  assert.ok(h.getElement('#v3-sidebar-groups').innerHTML.includes('data-sidebar-id="mode:code"'));

  // While open, clicking the destination already underneath (Code) closes the
  // overlay in navigateAction's routesEqual branch and re-reads Code only.
  await h.api.openOperationsCenter();
  assert.equal(opsCalls(h).length, 12, 'second open performs one more bounded read');
  const before = opsCalls(h).length;
  await h.api.activateSidebarEntry('mode:code');
  await tick();
  assert.equal(h.api.getOpsUi().open, false, 'same-route sidebar click closes overlay');
  assert.equal(h.api.getNav().route.view, 'code');
  assert.equal(opsCalls(h).length, before, 'no Ops refetch on same-route close');
  assert.ok(!html(h).includes('data-ops-center="overview"'));
  assert.ok(/data-sidebar-id="mode:code"[^>]*aria-current="page"/.test(h.getElement('#v3-sidebar-groups').innerHTML), 'underlying mode active again');

  // Opening account settings closes the overlay too.
  await h.api.openOperationsCenter();
  await h.api.openAccountSettings();
  await tick();
  assert.equal(h.api.getOpsUi().open, false, 'account settings takes over from the overlay');
  assert.equal(h.api.getNav().route.view, 'settings');
});

// ---------------------------------------------------------------------------
// 3. Owner / auth gate with zero fetch
// ---------------------------------------------------------------------------
test('W877 VM: signed-out, pending, locked and non-owner states show blocked notes and send ZERO requests', async () => {
  const cases = [
    { name: 'signed_out', expectReason: 'signed_out', text: 'Sign in required', setup(h) { Object.assign(h.api.state.auth, { phase: 'signed_out', blocked: true, locked: false, user: null }); } },
    { name: 'checking', expectReason: 'checking', text: 'Checking account access', setup(h) { Object.assign(h.api.state.auth, { phase: 'pending', blocked: false, locked: false, user: null }); } },
    { name: 'non_owner', expectReason: 'non_owner', text: 'not the instance owner', setup(h) { Object.assign(h.api.state.auth, { phase: 'signed_in', blocked: false, locked: false, user: { email: 'member@example.invalid', name: 'Member', isInstanceOwner: false } }); } },
  ];
  for (const item of cases) {
    const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
    await bootOwner(h);
    h.api.opsCenterReset();
    item.setup(h);
    h.fetchCalls.length = 0;
    assert.equal(h.api.opsCenterAccess().reason, item.expectReason, `${item.name}: gate reason`);
    await h.api.openOperationsCenter();
    await tick();
    assert.equal(opsCalls(h).length, 0, `${item.name}: zero Operations Center requests`);
    assert.equal(h.fetchCalls.length, 0, `${item.name}: no request at all`);
    const markup = html(h);
    assert.ok(markup.includes(`data-ops-blocked="${item.expectReason}"`), `${item.name}: blocked note rendered`);
    assert.ok(markup.includes(item.text), `${item.name}: blocked copy visible`);
    assert.ok(markup.includes('Zero requests were sent') || markup.includes('Zero requests'), `${item.name}: zero-fetch statement`);
    assert.ok(!markup.includes('data-ops-card='), `${item.name}: no metric card or zero/healthy value rendered`);
    // Calling the loader directly in a blocked state is also refused without a request.
    await h.api.loadOpsOverview();
    assert.equal(h.fetchCalls.length, 0, `${item.name}: loader refuses blocked state`);
  }
  // Locked: the lock screen owns the UI; opening is refused and never fetches.
  const lockedHarness = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  await bootOwner(lockedHarness);
  lockedHarness.api.opsCenterReset();
  Object.assign(lockedHarness.api.state.auth, { phase: 'locked', blocked: true, locked: true, user: null });
  lockedHarness.fetchCalls.length = 0;
  assert.equal(lockedHarness.api.opsCenterAccess().reason, 'locked');
  await lockedHarness.api.openOperationsCenter();
  assert.equal(opsCalls(lockedHarness).length, 0, 'locked: zero Operations Center requests');
  assert.equal(lockedHarness.fetchCalls.length, 0, 'locked: no request at all');
});

// ---------------------------------------------------------------------------
// 4. Real data mapping and honest definitions
// ---------------------------------------------------------------------------
test('W877 VM: Executive Overview maps the six real source contracts (counts, freshness, scope, Not reported cost)', async () => {
  const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await h.api.activateSidebarEntry('ops:overview');
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false, 'Operations Center settled');
  const calls = opsCalls(h);
  assert.equal(calls.length, 6, 'one request per source');
  assert.deepEqual(calls.map((call) => new URL(call.path, 'http://127.0.0.1:3995').pathname).sort(), [...OPS_URL_LIST].sort());
  for (const call of calls) { assert.equal(call.method, 'GET'); assert.equal(call.cache, 'no-store'); assert.equal(call.credentials, 'same-origin'); }
  const markup = html(h);
  assert.ok(markup.includes('data-ops-status="ready"'), 'all sources available');
  assert.ok(markup.includes('6 of 6 sources available'));
  for (const key of ['health', 'compute', 'storage', 'models', 'mission', 'governance', 'cost']) assert.ok(markup.includes(`data-ops-card="${key}"`), `card ${key}`);

  // Runtime health — raw status, server time + read time; dataDir is never rendered.
  const health = cardFragment(markup, 'health');
  assert.ok(health.includes('data-ops-state="ok"'));
  assert.ok(health.includes('Status: ok'));
  assert.ok(health.includes('Vanthor') && health.includes('v0.1.0') && health.includes('w877-synthetic'));
  assert.ok(health.includes('Server time') && health.includes('Read '));
  assert.ok(health.includes('GET /api/v1/health'));
  assert.ok(!health.includes('/tmp/should-not-render'), 'raw dataDir path is not rendered');

  // Compute nodes — projected networkHealth, active/paused/revoked split, latest heartbeat.
  const compute = cardFragment(markup, 'compute');
  assert.ok(compute.includes('data-ops-state="ok"'));
  assert.ok(compute.includes('3 active of 5 registered'), 'enrolled nodes only');
  assert.ok(compute.includes('Online 1') && compute.includes('Degraded 1') && compute.includes('Offline 1'), 'online/degraded/offline counts');
  assert.ok(compute.includes('Active 3 · paused 1 · revoked 1'), 'paused/revoked are not counted online');
  assert.ok(compute.includes('Last heartbeat') && compute.includes('Stale heartbeats: 1'));
  assert.ok(compute.includes('GET /api/v1/compute/nodes'));
  assert.ok(compute.includes('Open Compute Network'));

  // Storage — real scanner snapshot fields and pressure.
  const storage = cardFragment(markup, 'storage');
  assert.ok(storage.includes('data-ops-state="ok"'));
  assert.ok(storage.includes('200.0 GiB free of 1000.0 GiB'), 'free/total bytes formatted from snapshot');
  assert.ok(storage.includes('Pressure: warn (Warning)'));
  assert.ok(storage.includes('Free 20.0%'));
  assert.ok(storage.includes('warn-free-bytes'));
  assert.ok(storage.includes('Snapshot captured') && storage.includes('Generated'));
  assert.ok(storage.includes('GET /api/v1/v7/storage/admission'));
  assert.ok(storage.includes('Read-only') || storage.includes('read-only'));

  // Models — catalog admission rule (ollama + active/qualified).
  const models = cardFragment(markup, 'models');
  assert.ok(models.includes('data-ops-state="ok"'));
  assert.ok(models.includes('2 admitted for local routing'));
  assert.ok(models.includes('local not admitted 2') && models.includes('other sources 1') && models.includes('5 catalog entries'));
  assert.ok(models.includes('GET /api/v1/models'));
  assert.ok(models.includes('catalog response has no generated timestamp'));

  // Missions — global Mission Control projection, no project filters.
  const mission = cardFragment(markup, 'mission');
  assert.ok(mission.includes('data-ops-state="ok"'));
  assert.ok(mission.includes('2 goal row(s)'));
  assert.ok(mission.includes('data-ops-mission-state="active"') && mission.includes('data-ops-mission-state="blocked"'));
  assert.ok(mission.includes('Running prompt runs: 3') && mission.includes('Rows needing action: 1'));
  assert.ok(mission.includes('GET /api/v1/v7/mission-control'));
  assert.ok(mission.includes('Projection generated'));

  // Governance — advisory projection, findings, approvals, stops.
  const governance = cardFragment(markup, 'governance');
  assert.ok(governance.includes('data-ops-state="ok"'));
  assert.ok(governance.includes('Status: Attention'));
  assert.ok(governance.includes('Findings: 2 (critical 0 · warning 1 · info 1)'));
  assert.ok(governance.includes('Pending effective approvals: 2'));
  assert.ok(governance.includes('Active emergency stops: 0'));
  assert.ok(governance.includes('Stop control: active'));
  assert.ok(governance.includes('approvals_pending'));
  assert.ok(governance.includes('GET /api/v1/v7/governance/diagnostics'));
  assert.ok(governance.includes('As of'));

  // Cost & tokens — explicit Not reported card, no request and no global sum.
  const cost = cardFragment(markup, 'cost');
  assert.ok(cost.includes('data-ops-state="not_reported"'));
  assert.ok(cost.includes('Not reported in this global view'));
  assert.ok(cost.includes('project-scoped') || cost.includes('Project-scoped'));
  assert.ok(cost.includes('data-ops-drill="outcomes"'), 'project-selected route offers only the existing project-scoped surface');
  assert.ok(!calls.some((call) => call.path.includes('token-accounting') || call.path.includes('budget/forecast')), 'no project-scoped cost endpoint is called');

  // Definitions, source, scope and freshness are shown on every live card.
  for (const key of ['health', 'compute', 'storage', 'models', 'mission', 'governance']) {
    const card = cardFragment(markup, key);
    for (const label of ['Definition', 'Source', 'Scope', 'Freshness']) assert.ok(card.includes(`<dt>${label}</dt>`), `${key}: ${label} present`);
  }
  assert.ok(markup.includes('Filters are not available in Wave 1'), 'unavailable filters are stated honestly');
  assert.ok(markup.includes('No silent aggregation'), 'cross-project aggregation boundary stated');
  assert.ok(markup.includes('not a bookmarkable route'), 'overlay/address boundary stated');
  assert.ok(markup.includes('Read-only · no actions'), 'read-only badge');
  // The only interactive controls are Refresh, Back, navigation drill-downs and
  // (W891) the overlay-internal section buttons of the Operations Center nav.
  // The section buttons carry no approval/decision action; they only switch
  // between Executive Overview and the read-only Approvals Center in place.
  const controls = [...markup.matchAll(/<(button|a)\b[^>]*>/g)].map((match) => match[0]);
  for (const control of controls) {
    assert.ok(/data-ops-(refresh|close|drill|section)/.test(control), `no unexpected action control: ${control}`);
  }
});

test('W877 VM: a selected project offers the project-scoped Outcome Economics drill-down only, never a global aggregation', async () => {
  const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  await bootOwner(h);
  await openOpsAndWait(h);
  const cost = cardFragment(html(h), 'cost');
  assert.ok(cost.includes('data-ops-drill="outcomes"'), 'project-selected route offers the existing project-scoped surface');
  assert.ok(cost.includes('data-ops-state="not_reported"'));
  assert.ok(cost.includes('Not reported in this global view'));
  assert.equal(opsCalls(h).length, 6);
});

// ---------------------------------------------------------------------------
// 5. Partial failures, HTTP statuses and no fake zeros
// ---------------------------------------------------------------------------
test('W877 VM: 403/404/503/network/invalid-shape failures stay section-local and never become zero or healthy', async () => {
  const responses = opsFixtures();
  responses['/api/v1/models'] = { models: 'not-an-array' };
  const fail = {
    '/api/v1/health': { status: 503, code: 'ops/down' },
    '/api/v1/compute/nodes': { status: 403, code: 'authz/route-not-wired' },
    '/api/v1/v7/storage/admission': { status: 404, code: 'route/not-found' },
    '/api/v1/v7/mission-control': 'throw',
  };
  const h = createHarness({ url: CODE_BOOT, ops: { responses, fail } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOpsAndWait(h);
  const markup = html(h);
  for (const key of ['health', 'compute', 'storage', 'models', 'mission']) {
    assert.ok(markup.includes(`data-ops-card="${key}" data-ops-state="unavailable"`), `${key} unavailable independently`);
    const fragment = cardFragment(markup, key);
    assert.ok(fragment.includes('Unavailable'), `${key} says Unavailable`);
    assert.ok(!/Status: ok|active of|free of|admitted for local routing|goal row\(s\)|Findings:/.test(fragment), `${key} shows no value when unavailable`);
  }
  assert.ok(markup.includes('data-ops-error="unavailable"') && markup.includes('503'), '503 mapped');
  assert.ok(markup.includes('data-ops-error="forbidden"') && markup.includes('403'), '403 mapped');
  assert.ok(markup.includes('data-ops-error="missing"') && markup.includes('404'), '404 mapped');
  assert.ok(markup.includes('data-ops-error="shape"'), 'invalid shape mapped');
  assert.ok(markup.includes('data-ops-error="network"'), 'network failure mapped');
  // Governance still live and authoritative; status strip says partial, not ready.
  assert.ok(markup.includes('data-ops-card="governance" data-ops-state="ok"'));
  assert.ok(cardFragment(markup, 'governance').includes('Status: Attention'));
  assert.ok(markup.includes('data-ops-status="partial"'));
  assert.ok(markup.includes('1 of 6 sources available') && markup.includes('5 unavailable'));
  assert.ok(!markup.includes('data-ops-status="ready"'));
  assert.equal(opsCalls(h).length, 6, 'one attempt per source even when some fail');
});

test('W877 VM: when every source fails nothing is shown as zero, healthy or nominal', async () => {
  const fail = Object.fromEntries(OPS_URL_LIST.map((path) => [path, { status: 503 }]));
  const h = createHarness({ url: CODE_BOOT, ops: { responses: {}, fail } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOpsAndWait(h);
  const markup = html(h);
  assert.ok(markup.includes('data-ops-status="failed"'));
  assert.ok(markup.includes('nothing is shown as zero or healthy'));
  for (const key of ['health', 'compute', 'storage', 'models', 'mission', 'governance']) {
    assert.ok(markup.includes(`data-ops-card="${key}" data-ops-state="unavailable"`), `${key} unavailable`);
  }
  assert.ok(!/Status: ok|Status: Nominal|Online 0|active of|free of|admitted for local routing|goal row\(s\)|Findings: 0/.test(markup), 'no fake zero/healthy/nominal values');
  assert.ok(markup.includes('data-ops-card="cost" data-ops-state="not_reported"'), 'cost remains explicitly Not reported');
});

test('W877 VM: real zero counts are shown only when the endpoint actually returned them; missing optional fields read Not reported', async () => {
  const responses = opsFixtures();
  responses['/api/v1/compute/nodes'] = { nodes: [] };
  responses['/api/v1/v7/mission-control'] = {
    schema: 'shall.missionControl.v1', generatedAt: '2026-12-26T12:00:06.000Z', rows: [],
    summary: { rowCount: 0, byState: { draft: 0, active: 0, blocked: 0 }, completedGoals: 0 },
    // runtime.sources and rowsNeedingAction are intentionally absent.
  };
  responses['/api/v1/v7/governance/diagnostics'] = {
    schema: 'shall.governance.diagnostics.v1', version: 1, readOnly: true, advisoryOnly: true, actionsAvailable: false, asOf: '2026-12-26T12:00:07.000Z',
    summary: { status: 'nominal', findingCount: 0, bySeverity: { critical: 0, warning: 0, info: 0 }, pendingEffectiveApprovalCount: null, activeEmergencyStopCount: null, stopControlDisplay: null, unavailableSections: [] },
    findings: [],
  };
  const h = createHarness({ url: CODE_BOOT, ops: { responses } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOpsAndWait(h);
  const markup = html(h);
  const compute = cardFragment(markup, 'compute');
  assert.ok(compute.includes('data-ops-state="ok"'));
  assert.ok(compute.includes('0 active of 0 registered'), 'real empty array -> real zero');
  assert.ok(compute.includes('Online 0') && compute.includes('Degraded 0') && compute.includes('Offline 0'));
  assert.ok(compute.includes('No compute nodes are registered.'));
  assert.ok(compute.includes('No heartbeat reported'));
  const mission = cardFragment(markup, 'mission');
  assert.ok(mission.includes('data-ops-state="ok"'));
  assert.ok(mission.includes('0 goal row(s)'), 'real empty rows -> real zero');
  assert.ok(mission.includes('No Mission Control goal rows were returned.'));
  assert.ok(mission.includes('Running prompt runs: Not reported'), 'absent runtime.sources is Not reported, not zero');
  assert.ok(mission.includes('Rows needing action: Not reported'), 'absent rowsNeedingAction is Not reported, not zero');
  assert.ok(!mission.includes('Running prompt runs: 0') && !mission.includes('Rows needing action: 0'), 'no fake zeros');
  const governance = cardFragment(markup, 'governance');
  assert.ok(governance.includes('Pending effective approvals: Not reported'), 'null approval count is Not reported');
  assert.ok(governance.includes('Active emergency stops: Not reported'));
  assert.ok(governance.includes('Stop control: Not reported'));
  assert.ok(!governance.includes('Pending effective approvals: 0') && !governance.includes('Active emergency stops: 0'));
  assert.ok(governance.includes('Findings: 0 (critical 0 · warning 0 · info 0)'), 'real zero findings from a valid response');
  assert.ok(governance.includes('Status: Nominal'));
  // A malformed node (missing projected networkHealth) fails closed to Unavailable, never a fake count.
  h.setOps({ responses: { ...opsFixtures(), '/api/v1/compute/nodes': { nodes: [{ id: 'cn_x', status: 'enrolled' }] } }, fail: {} });
  await h.api.loadOpsOverview({ reason: 'manual-refresh' });
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false);
  const computeAfter = cardFragment(html(h), 'compute');
  assert.ok(computeAfter.includes('data-ops-state="unavailable"'));
  assert.ok(!computeAfter.includes('0 active of'));
});

// ---------------------------------------------------------------------------
// 6. Explicit Refresh only, one request per source, no idle refetch
// ---------------------------------------------------------------------------
test('W877 VM: one GET per source on open + explicit Refresh only; idle re-renders never refetch; refresh failure replaces stale value', async () => {
  const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await h.api.openOperationsCenter();
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false, 'initial read');
  assert.equal(opsCalls(h).length, 6, 'open: six GETs exactly');
  // Idle ticks and unrelated re-renders never refetch Operations Center data.
  await tick(); await tick();
  h.api.renderHeader(); h.api.renderNav(); h.api.renderSidebarModel();
  await tick();
  assert.equal(opsCalls(h).length, 6, 'idle: no refetch');
  // Opening again while already open only refocuses; no refetch.
  await h.api.openOperationsCenter();
  assert.equal(opsCalls(h).length, 6, 're-open: no refetch');
  // Explicit Refresh via the delegated click handler.
  h.api.handleViewClick({ target: opsButton({ opsRefresh: '1' }) });
  await waitFor(() => opsCalls(h).length === 12 && h.api.getOpsUi().loading === false && h.api.getOpsUi().loaded === true, 'manual refresh');
  assert.equal(opsCalls(h).length, 12, 'Refresh: exactly one more GET per source');
  // A second Refresh while one is in flight is ignored (single-flight guard).
  h.api.handleViewClick({ target: opsButton({ opsRefresh: '1' }) });
  const duplicate = h.api.loadOpsOverview({ reason: 'manual-refresh-during-flight' });
  await duplicate;
  await waitFor(() => opsCalls(h).length === 18 && h.api.getOpsUi().loading === false && h.api.getOpsUi().loaded === true, 'second refresh');
  assert.equal(opsCalls(h).length, 18, 'overlapping refresh ignored: still one bounded round');
  // Refresh failure clears the old live value and shows Unavailable.
  h.setOps({ responses: {}, fail: { '/api/v1/health': { status: 503, code: 'ops/down' }, '/api/v1/v7/governance/diagnostics': { status: 503, code: 'ops/down' } } });
  h.api.handleViewClick({ target: opsButton({ opsRefresh: '1' }) });
  await waitFor(() => opsCalls(h).length === 24 && h.api.getOpsUi().loading === false && h.api.getOpsUi().loaded === true, 'failed refresh');
  const markup = html(h);
  assert.ok(markup.includes('data-ops-card="health" data-ops-state="unavailable"'));
  assert.ok(markup.includes('data-ops-card="governance" data-ops-state="unavailable"'));
  assert.ok(!markup.includes('Status: ok'), 'failed refresh does not leave stale healthy value');
  assert.ok(markup.includes('data-ops-status="failed"'));
});

// ---------------------------------------------------------------------------
// 7. Hostile strings, RTL/Arabic
// ---------------------------------------------------------------------------
test('W877 VM: hostile server strings are escaped on every rendered field; RTL/Arabic labels and dir/lang apply and switch without refetch', async () => {
  const responses = opsFixtures();
  responses['/api/v1/health'] = { status: 'ok<img src=x onerror=alert(1)>', app: '<script>alert(1)</script>', version: '"><svg onload=alert(2)>', time: '2026-12-26T12:00:00.000Z', dataProfile: { id: '<b>prof</b>' } };
  responses['/api/v1/compute/nodes'] = { nodes: [] };
  responses['/api/v1/models'] = { models: [] };
  responses['/api/v1/v7/mission-control'] = {
    schema: 'shall.missionControl.v1', generatedAt: '2026-12-26T12:00:06.000Z', rows: [],
    summary: { rowCount: 0, byState: { '<img src=x onerror=alert(4)>': 2 }, rowsNeedingAction: 0, completedGoals: 0 },
    runtime: { sources: { runningPromptRuns: 0 } },
  };
  const storage = opsStorageFixture();
  storage.pressure.reasons = ['<img src=x onerror=alert(5)>'];
  responses['/api/v1/v7/storage/admission'] = storage;
  responses['/api/v1/v7/governance/diagnostics'] = {
    schema: 'shall.governance.diagnostics.v1', version: 1, readOnly: true, advisoryOnly: true, actionsAvailable: false, asOf: '2026-12-26T12:00:07.000Z',
    summary: { status: 'attention"><img src=x onerror=alert(6)>', findingCount: 1, bySeverity: { critical: 0, warning: 1, info: 0 }, pendingEffectiveApprovalCount: 1, activeEmergencyStopCount: 0, stopControlDisplay: 'active', unavailableSections: [] },
    findings: [{ severity: 'warning', code: '<img src=x onerror=alert(7)>' }],
  };
  const h = createHarness({ url: CODE_BOOT, ops: { responses } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  // Arabic locale is the existing shell switch; it must not create a request.
  h.api.applyLocale('ar', { persist: false, rerender: false });
  h.api.renderSidebarModel();
  await tick();
  assert.equal(opsCalls(h).length, 0, 'locale switch alone makes no Operations Center request');
  const sidebarAr = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.ok(sidebarAr.includes('مركز العمليات'), 'Arabic group label');
  assert.ok(sidebarAr.includes('النظرة التنفيذية'), 'Arabic entry label');
  assert.equal(h.api.currentLocale(), 'ar');
  await openOpsAndWait(h);
  assert.equal(opsCalls(h).length, 6);
  const markup = html(h);
  assert.ok(markup.includes('data-ops-center="overview" lang="ar" dir="rtl"'), 'RTL root');
  assert.ok(markup.includes('>النظرة التنفيذية</h2>'), 'Arabic title');
  assert.ok(markup.includes('مركز العمليات'), 'Arabic header/kicker');
  assert.ok(markup.includes('للقراءة فقط'), 'Arabic read-only copy');
  assert.ok(markup.includes('>تحديث</button>'), 'Arabic Refresh label');
  // Raw HTML payloads must never survive; every payload is escaped text.
  for (const raw of ['<img src=x', '<script>alert(1)</script>', '<svg onload', '<b>prof</b>']) assert.ok(!markup.includes(raw), `raw payload absent: ${raw}`);
  assert.ok(markup.includes('&lt;img src=x onerror=alert(1)&gt;'), 'status payload escaped');
  assert.ok(markup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'health app payload escaped');
  assert.ok(markup.includes('&lt;b&gt;prof&lt;/b&gt;'), 'profile payload escaped');
  assert.ok(markup.includes('&lt;img src=x onerror=alert(4)&gt;'), 'mission state key escaped');
  assert.ok(markup.includes('&lt;img src=x onerror=alert(5)&gt;'), 'storage reason escaped');
  assert.ok(markup.includes('&lt;img src=x onerror=alert(7)&gt;'), 'governance finding code escaped');
  assert.ok(markup.includes('&lt;svg onload=alert(2)&gt;'), 'version payload escaped');
  // Switching language while open repaints from the already-loaded state only.
  h.api.applyLocale('en', { persist: false });
  await tick();
  assert.equal(opsCalls(h).length, 6, 'locale switch while open repaints without refetch');
  assert.ok(html(h).includes('data-ops-center="overview"') && html(h).includes('Executive Overview'));
  assert.ok(html(h).includes('data-ops-status="ready"'));
});

// ---------------------------------------------------------------------------
// 8. W886 regressions — leaving the overlay restores the underlying chrome,
//    auth reset closes it across EN and AR/RTL, same-route close reads once.
// ---------------------------------------------------------------------------
function ensureRouteStatus(h) {
  if (!h.getElement('#v3-route-status')) {
    const el = h.document.createElement('div');
    el.id = 'v3-route-status';
    el.setAttribute('role', 'status');
  }
  return h.getElement('#v3-route-status');
}
function promptsCalls(h) {
  return h.fetchCalls.filter((call) => {
    try { return new URL(call.path, 'http://127.0.0.1:3995').pathname === '/api/v1/prompts'; } catch { return false; }
  });
}

test('W886 VM: Back, same-route navigation, the active experience tab and Account settings restore the underlying view chrome in EN and AR/RTL without extra Operations Center reads', async () => {
  for (const locale of ['en', 'ar']) {
    const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
    await bootOwner(h);
    if (locale === 'ar') { h.api.applyLocale('ar', { persist: false, rerender: true }); await tick(); }
    assert.equal(h.documentElement.lang, locale);
    assert.equal(h.documentElement.dir, locale === 'ar' ? 'rtl' : 'ltr');
    const viewEl = h.getElement('#v3-view');
    const composer = h.getElement('#v3-composer-wrap');
    const status = ensureRouteStatus(h);
    h.api.updateRouteStatus();
    const bootClass = viewEl.className;
    const bootStatus = status.textContent;
    assert.equal(composer.hidden, false, `${locale}: composer visible on the underlying Code view`);
    assert.ok(bootClass.includes('experience-view'), `${locale}: underlying Code view class recorded`);
    assert.ok(bootStatus.length > 0, `${locale}: route status recorded`);
    const openedAnnounce = locale === 'ar' ? 'فُتح مركز العمليات' : 'Operations Center opened';

    // 1) Explicit Back control.
    await openOpsAndWait(h);
    assert.equal(composer.hidden, true, `${locale}: composer hidden while overlay is open`);
    assert.equal(viewEl.className, 'view ops-center-view');
    assert.ok(status.textContent.includes(openedAnnounce), `${locale}: opened announcement localized`);
    assert.equal(opsCalls(h).length, 6);
    h.api.handleViewClick({ target: opsButton({ opsClose: '1' }) });
    await waitFor(() => composer.hidden === false && html(h).includes('CODE WORKSPACE'), `${locale}: Back restores Code chrome`);
    await tick();
    assert.equal(viewEl.className, bootClass, `${locale}: Back restores the underlying view class`);
    assert.equal(status.textContent, bootStatus, `${locale}: Back restores the route status announcement`);
    assert.equal(opsCalls(h).length, 6, `${locale}: Back does not re-read Operations Center`);

    // 2) Same-route destination returns to the underlying view: one read, chrome back.
    await openOpsAndWait(h);
    assert.equal(opsCalls(h).length, 12);
    const beforeSameRoute = promptsCalls(h).length;
    await h.api.setView('code');
    await tick();
    assert.equal(h.api.getOpsUi().open, false, `${locale}: same-route destination closes the overlay`);
    assert.equal(composer.hidden, false, `${locale}: same-route close restores the composer`);
    assert.equal(viewEl.className, bootClass, `${locale}: same-route close restores the underlying view class`);
    assert.equal(status.textContent, bootStatus, `${locale}: same-route close restores the route status`);
    assert.equal(promptsCalls(h).length - beforeSameRoute, 1, `${locale}: same-route close re-reads the underlying Code view exactly once`);
    assert.equal(opsCalls(h).length, 12, `${locale}: same-route close does not re-read Operations Center`);

    // 3) Active experience tab (the primary tab is already code) closes via opsCenterRestoreUnderlying.
    await openOpsAndWait(h);
    assert.equal(opsCalls(h).length, 18);
    const beforeTab = promptsCalls(h).length;
    await h.api.activatePrimaryTab('code');
    await tick();
    assert.equal(h.api.getOpsUi().open, false, `${locale}: active experience tab closes the overlay`);
    assert.equal(composer.hidden, false, `${locale}: active tab restores the composer`);
    assert.equal(viewEl.className, bootClass, `${locale}: active tab restores the underlying view class`);
    assert.equal(status.textContent, bootStatus, `${locale}: active tab restores the route status`);
    assert.equal(promptsCalls(h).length - beforeTab, 1, `${locale}: active tab restores the underlying view once`);
    assert.equal(opsCalls(h).length, 18, `${locale}: active tab does not re-read Operations Center`);

    // 4) Account settings takes over: non-experience chrome hides the composer and drops ops-center-view.
    await openOpsAndWait(h);
    assert.equal(opsCalls(h).length, 24);
    const computeBeforeSettings = h.fetchCalls.filter((call) => String(call.path).includes('/api/v1/compute/nodes')).length;
    await h.api.openAccountSettings();
    await tick();
    assert.equal(h.api.getOpsUi().open, false, `${locale}: Account settings closes the overlay`);
    assert.equal(composer.hidden, true, `${locale}: Settings (non-experience view) keeps the composer hidden`);
    assert.equal(viewEl.className.includes('ops-center-view'), false, `${locale}: stale ops-center-view class removed`);
    assert.equal(status.textContent.includes(openedAnnounce), false, `${locale}: opened Operations Center announcement no longer shown`);
    assert.deepEqual(Object.keys(h.api.getOpsUi().results), [], `${locale}: closing via Account settings drops Operations Center results`);
    assert.equal(h.api.getOpsUi().loaded, false, `${locale}: Operations Center is no longer loading/loaded`);
    const computeAfterSettings = h.fetchCalls.filter((call) => String(call.path).includes('/api/v1/compute/nodes')).length;
    assert.equal(computeAfterSettings, computeBeforeSettings, `${locale}: Account settings never re-reads the Operations Center compute source`);
  }

  // Chat is the primary composer view: Back must bring the composer back too.
  const chat = createHarness({ url: CHAT_BOOT_W2, ops: { responses: opsFixtures() } });
  await bootOwner(chat);
  const chatView = chat.getElement('#v3-view');
  const chatComposer = chat.getElement('#v3-composer-wrap');
  const chatClass = chatView.className;
  assert.ok(chatClass.includes('chat-view'));
  assert.equal(chatComposer.hidden, false);
  await openOpsAndWait(chat);
  assert.equal(chatComposer.hidden, true);
  chat.api.handleViewClick({ target: opsButton({ opsClose: '1' }) });
  await waitFor(() => chatComposer.hidden === false && chatView.className === chatClass, 'Chat composer and view class restored after Back');
  assert.equal(opsCalls(chat).length, 6, 'Chat Back does not re-read Operations Center');

  // Account settings over an underlying Settings view: closing the overlay
  // must still clear ops-center-view and the opened announcement.
  const settingsBoot = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=settings', ops: { responses: opsFixtures() } });
  await bootOwner(settingsBoot);
  const settingsView = settingsBoot.getElement('#v3-view');
  const settingsStatus = ensureRouteStatus(settingsBoot);
  settingsBoot.api.updateRouteStatus();
  const settingsBootStatus = settingsStatus.textContent;
  await openOpsAndWait(settingsBoot);
  assert.equal(settingsView.className, 'view ops-center-view');
  assert.ok(settingsStatus.textContent.includes('Operations Center opened'));
  await settingsBoot.api.openAccountSettings();
  await tick();
  assert.equal(settingsBoot.api.getOpsUi().open, false, 'Account settings over Settings closes the overlay');
  assert.equal(settingsBoot.getElement('#v3-composer-wrap').hidden, true, 'Settings keeps the composer hidden');
  assert.equal(settingsView.className, 'view', 'ops-center-view class removed when Settings was already the current view');
  assert.equal(settingsStatus.textContent, settingsBootStatus, 'Settings route status restored after closing the overlay');
});

test('W886 VM: auth reset closes Operations Center and drops buffered + late responses in EN and AR/RTL, with no global leak', async () => {
  assert.equal(
    /(?:globalThis|window)\.(?:opsCenterReset|opsCenterRestoreChrome)\s*=/.test(SOURCE),
    false,
    'reset/restore stay module-local (never assigned on window/globalThis)',
  );
  for (const locale of ['en', 'ar']) {
    const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
    await bootOwner(h);
    if (locale === 'ar') { h.api.applyLocale('ar', { persist: false, rerender: true }); await tick(); }
    const viewEl = h.getElement('#v3-view');
    const composer = h.getElement('#v3-composer-wrap');
    await openOpsAndWait(h);
    const seqBefore = h.api.getOpsUi().requestSeq;
    assert.equal(Object.keys(h.api.getOpsUi().results).length, 6);
    assert.equal(opsCalls(h).length, 6);

    // Start a Refresh with one deliberately deferred source; the auth reset
    // happens while that read is still in flight.
    let release;
    const deferred = new Promise((resolve) => { release = resolve; });
    h.ops.fail['/api/v1/health'] = () => deferred;
    const refresh = h.api.loadOpsOverview({ reason: 'test-refresh' });
    await tick();
    assert.equal(h.api.getOpsUi().loading, true, `${locale}: refresh in flight`);
    assert.equal(opsCalls(h).length, 12, `${locale}: refresh issued one GET per source`);

    h.api.finishSignedOut({ reason: 'session-ended', notice: { kind: 'error', text: 'synthetic session end' } });
    await tick();
    const ui = h.api.getOpsUi();
    assert.equal(ui.open, false, `${locale}: auth reset closes the overlay`);
    assert.equal(ui.loading, false, `${locale}: auth reset clears loading`);
    assert.deepEqual(Object.keys(ui.results), [], `${locale}: buffered Operations Center results dropped`);
    assert.ok(ui.requestSeq > seqBefore, `${locale}: in-flight request sequence invalidated`);
    assert.equal(h.api.getNav(), null, `${locale}: auth reset drops the previous route state`);
    assert.equal(h.api.state.auth.phase, 'signed_out', `${locale}: auth landed signed out`);
    assert.equal(composer.hidden, true, `${locale}: auth landing owns the chrome; composer stays hidden`);
    assert.equal(viewEl.className, 'view', `${locale}: stale ops-center-view class removed by auth reset`);
    assert.ok(!html(h).includes('data-ops-center'), `${locale}: no Operations Center markup remains`);
    assert.equal(h.api.currentLocale(), locale, `${locale}: locale preserved across auth reset`);
    assert.equal(h.documentElement.lang, locale, `${locale}: document lang preserved across auth reset`);
    assert.equal(h.documentElement.dir, locale === 'ar' ? 'rtl' : 'ltr', `${locale}: document direction preserved across auth reset`);
    const landingHtml = viewEl.innerHTML;
    assert.ok(landingHtml.length > 0 && /data-auth-action/.test(landingHtml), `${locale}: auth landing rendered`);

    // Late response from the invalidated refresh must not paint or reopen anything.
    release({ ok: true, status: 200, async text() { return JSON.stringify(opsFixtures()['/api/v1/health']); } });
    await refresh;
    await tick();
    assert.equal(h.api.getOpsUi().open, false, `${locale}: late response does not reopen the overlay`);
    assert.deepEqual(Object.keys(h.api.getOpsUi().results), [], `${locale}: late response is dropped`);
    assert.equal(viewEl.innerHTML, landingHtml, `${locale}: late Operations Center response did not touch the auth landing`);
    assert.equal(opsCalls(h).length, 12, `${locale}: reset/late response issued no new Operations Center GET`);

    // Direct reset (the function auth reset calls) is idempotent and never throws.
    h.api.opsCenterReset();
    h.api.opsCenterReset();
    assert.equal(h.api.getOpsUi().open, false);
    assert.equal(h.window.opsCenterReset, undefined, `${locale}: no reset global on window`);
    assert.equal(h.window.opsCenterRestoreChrome, undefined, `${locale}: no restore global on window`);
  }
});

test('W886 VM: a same-route close performs exactly one underlying view read, while an ordinary same-route visit still reloads once', async () => {
  const h = createHarness({ url: CODE_BOOT, ops: { responses: opsFixtures() } });
  await bootOwner(h);
  h.fetchCalls.length = 0;
  // Ordinary same-route reload (no overlay): setView reloads the current view once.
  await h.api.setView('code');
  await tick();
  assert.equal(promptsCalls(h).length, 1, 'ordinary same-route visit reloads the view once');
  assert.equal(opsCalls(h).length, 0, 'ordinary same-route visit never reads Operations Center');

  // Overlay open -> same-route close: navigateAction re-reads the underlying
  // view once and returns { opsClosed: true }; setView must skip its duplicate.
  h.fetchCalls.length = 0;
  await openOpsAndWait(h);
  assert.equal(opsCalls(h).length, 6);
  h.fetchCalls.length = 0;
  await h.api.setView('code');
  await tick();
  assert.equal(h.api.getOpsUi().open, false);
  assert.equal(promptsCalls(h).length, 1, 'same-route Operations Center close reads the underlying view exactly once');
  assert.equal(opsCalls(h).length, 0, 'closing Operations Center does not refetch its sources');
  assert.ok(html(h).includes('CODE WORKSPACE'));
});
