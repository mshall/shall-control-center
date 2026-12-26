// W891 — Operations Center: Approvals Center (read-only internal section).
//
// VM + static tests for the REAL apps/local-runtime/src/v3-client.js with the
// real sidebarModel / experienceRoute exports injected (only imports stripped)
// and a mocked fetch boundary. The harness is the W877/W886 VM harness family
// (same element/fetch/document mock), extended with the approvals fixtures.
// No external browser or network dependency in this default test; live
// evidence is recorded under reports/evidence/w891-ops-approvals-center/.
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
const APPROVALS_PATH = '/api/v1/approvals';
const OPS_URL_LIST = [
  '/api/v1/health', '/api/v1/compute/nodes', '/api/v1/v7/storage/admission',
  '/api/v1/models', '/api/v1/v7/mission-control', '/api/v1/v7/governance/diagnostics',
];
const CODE_BOOT = '/v3?workspaceId=w1&experience=code&view=code&projectId=p1';
const CHAT_BOOT_W2 = '/v3?workspaceId=w2&experience=chat&view=chat';

function count(haystack, needle) { return haystack.split(needle).length - 1; }
function sliceBetween(start, end) {
  const a = SOURCE.indexOf(start);
  assert.ok(a >= 0, `missing start: ${start}`);
  const b = SOURCE.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end after ${start}: ${end}`);
  return SOURCE.slice(a, b);
}
const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 800) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-nav-style']);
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
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };

  const empty = Boolean(options.empty);
  const data = {
    workspaces: [{ id: 'w1', name: 'Alpha', isDefault: true, status: 'active' }, { id: 'w2', name: 'Beta', isDefault: false, status: 'active' }],
    projects: {
      w1: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }, { id: 'p2', workspaceId: 'w1', name: 'Alpha Two' }],
      w2: [{ id: 'p3', workspaceId: 'w2', name: 'Beta One' }],
    },
    conversations: { p1: [{ id: 'c1', projectId: 'p1', title: 'Pinned chat', pinned: true, updatedAt: '2026-12-20T10:00:00.000Z' }], p2: [] },
    goals: empty ? [] : [{ id: 'g1', title: 'Ship unified sidebar', state: 'active', objective: 'One sidebar from one route.', priority: 'high', progress: { percent: 40 }, acceptanceCriteria: [{ text: 'Grouped IA' }] }],
    runs: empty ? [] : [{ id: 'pr1', title: 'Fix sidebar overflow', status: 'running', prompt_text: 'Fix the sidebar overflow.', created_at: '2026-12-21T09:00:00.000Z' }],
    knowledge: [], repositories: [], worktrees: [],
    readiness: { ready: false, reasons: [], metrics: { runsCompleted: 0, runsTotal: 0, acceptanceCriteria: { verified: 0, pending: 0, failed: 0, blocked: 0 } } },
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
    fetchCalls.push({ path: raw, method: (opts && opts.method) || 'GET', cache: opts && opts.cache, credentials: opts && opts.credentials, body: opts && opts.body, headers: (opts && opts.headers) || {} });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (Object.prototype.hasOwnProperty.call(ops.fail, pathname)) {
      const failure = ops.fail[pathname];
      if (failure === 'throw') throw new TypeError('synthetic network failure');
      if (failure === 'abort') { const error = new Error('The operation was aborted'); error.name = 'AbortError'; throw error; }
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
    if (pathname === '/api/v1/goals') return jsonResponse({ items: data.goals });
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
    if (pathname === '/api/v1/notifications') return jsonResponse({ notifications: [], unread: 0 });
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
    'finishSignedOut', 'resetWorkspaceMemory', 'renderAuthScreen', 'updateRouteStatus',
    // W891 exports
    'loadOpsApprovals', 'opsCenterOpenSection', 'opsCenterSection', 'paintOpsCenter', 'opsMapApprovals', 'opsApprovalsClearState', 'handleOpsCenterKeydown',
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
    context, api, document, documentElement, localStorage, storage, fetchCalls, elements, window, windowListeners, ops, historyCalls, loc,
    getElement: (selector) => elements.get(selector),
    setOps(next) { ops = { responses: (next && next.responses) || {}, fail: (next && next.fail) || {} }; },
    setApprovals(payload) { ops.responses[APPROVALS_PATH] = payload; delete ops.fail[APPROVALS_PATH]; },
    failApprovals(failure) { ops.fail[APPROVALS_PATH] = failure; },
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
function opsButton(dataset) {
  return { tagName: 'BUTTON', dataset, closest(selector) { return selector === 'button, [data-suggestion]' ? this : null; }, getAttribute() { return null; }, hasAttribute() { return false; } };
}
function clickView(h, dataset) { h.api.handleViewClick({ target: opsButton(dataset) }); }

// ---------------------------------------------------------------------------
// Fixtures — shapes copied from the GET /api/v1/approvals contract
// (ApprovalService rows + decorateApprovalRow decoration). Synthetic only.
// ---------------------------------------------------------------------------
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);
const DIGEST_D = 'd'.repeat(64);
const DIGEST_E = 'e'.repeat(64);
const DIGEST_F = 'f'.repeat(64);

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
    '/api/v1/health': { status: 'ok', app: 'Vanthor', version: '0.1.0', dataProfile: { id: 'w891-synthetic', dataDir: '/tmp/should-not-render' }, time: '2026-12-26T12:00:00.000Z' },
    '/api/v1/compute/nodes': { nodes: [{ id: 'cn_1', name: 'Device B', status: 'enrolled', networkHealth: 'online', reportedNetworkHealth: 'online', heartbeatStale: false, heartbeatAgeMs: 12000, lastHeartbeatAt: '2026-12-26T11:59:48.000Z' }] },
    '/api/v1/v7/storage/admission': opsStorageFixture(),
    '/api/v1/models': { models: [{ source: 'ollama', lifecycle: 'active' }] },
    '/api/v1/v7/mission-control': {
      schema: 'shall.missionControl.v1', generatedAt: '2026-12-26T12:00:06.000Z',
      rows: [{ id: 'g1', state: 'active' }],
      summary: { rowCount: 1, byState: { active: 1, blocked: 0 }, rowsNeedingAction: 0, pendingOwnerDecisions: 0, completedGoals: 0 },
      runtime: { sources: { runningPromptRuns: 0 } },
    },
    '/api/v1/v7/governance/diagnostics': {
      schema: 'shall.governance.diagnostics.v1', version: 1, readOnly: true, advisoryOnly: true, actionsAvailable: false,
      asOf: '2026-12-26T12:00:07.000Z',
      summary: { status: 'nominal', findingCount: 0, bySeverity: { critical: 0, warning: 0, info: 0 }, pendingEffectiveApprovalCount: 1, activeEmergencyStopCount: 0, stopControlDisplay: 'active', stopped: false, nightShiftStatus: 'idle', unavailableSections: [] },
      findings: [],
    },
  };
}

function approvalFixtures(now = Date.now()) {
  const future = new Date(now + 3600_000).toISOString();
  const past = new Date(now - 120_000).toISOString();
  const expiredPast = new Date(now - 7200_000).toISOString();
  return {
    approvals: [
      {
        id: 'ap_w891_pending_high', kind: 'deploy_release', scope: 'project', scope_id: 'p1', payload_hash: DIGEST_A,
        status: 'pending', requested_by: 'agent-alpha', decided_by: null, decided_at: null, expires_at: future,
        operationDetail: 'Deploy synthetic release to staging', impact: 'Publishes the synthetic staging build; reversible by rollback',
        highImpact: true, cost: 'USD 12 minor units (estimated)', alternatives: 'Stage only • Request changes',
        rollback: 'Revert the release commit', environment: 'staging', workspaceId: 'w1', contextRecorded: true,
        canDecide: true, decisionBlockedReason: null, goalId: 'g1', stepId: 'crit_1', revision: 3, criterionHash: DIGEST_C, binding: { goalId: 'g1' },
      },
      {
        id: 'ap_w891_approved', kind: 'project_export', scope: 'workspace', scope_id: 'w2', payload_hash: DIGEST_B, status: 'approved',
        requested_by: 'agent-beta', decided_by: 'owner-principal', decided_at: past, expires_at: future,
        operationDetail: 'Export synthetic workspace archive', impact: 'Creates a local archive', reason: 'Synthetic recorded reason',
        highImpact: false, workspaceId: 'w2', contextRecorded: true, canDecide: false, decisionBlockedReason: 'status approved',
      },
      {
        id: 'ap_w891_rejected', kind: 'deploy_release', scope: 'project', scope_id: 'p2', payload_hash: DIGEST_D, status: 'rejected',
        requested_by: null, decided_by: 'owner-principal', decided_at: past, expires_at: null,
        operationDetail: 'Deploy legacy build', highImpact: null, contextRecorded: false, canDecide: false,
      },
      {
        id: 'ap_w891_expired', kind: 'goal.transition', scope: 'goal', scope_id: 'goal-9', payload_hash: DIGEST_E, status: 'expired',
        requested_by: 'agent-gamma', expires_at: expiredPast, highImpact: false, canDecide: false,
      },
      {
        id: 'ap_w891_invalidated', kind: 'step.complete', scope: 'step', scope_id: 'crit_1', payload_hash: DIGEST_F, status: 'invalidated',
        requested_by: 'agent-delta', expires_at: future, highImpact: false, contextRecorded: true, canDecide: false, decisionBlockedReason: 'approval/digest-mismatch',
      },
      {
        id: 'ap_w891_unknown_state', kind: 'custom_action', scope: 'project', scope_id: 'p1', status: 'quarantined',
        requested_by: 'agent-epsilon', expires_at: future, workspaceId: 'w1', highImpact: false,
      },
    ],
  };
}

function opsCalls(h) {
  return h.fetchCalls.filter((call) => { try { return OPS_URL_LIST.includes(new URL(call.path, 'http://127.0.0.1:3995').pathname); } catch { return false; } });
}
function approvalCalls(h) {
  return h.fetchCalls.filter((call) => { try { return new URL(call.path, 'http://127.0.0.1:3995').pathname === APPROVALS_PATH; } catch { return false; } });
}
function markup(h) { return h.getElement('#v3-view').innerHTML; }
function rowFragment(html, id) {
  const marker = `data-ops-approval-row="${id}"`;
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `approval row ${id} rendered`);
  const open = html.lastIndexOf('<article', start);
  const end = html.indexOf('</article>', start);
  return html.slice(open, end + '</article>'.length);
}
function fieldHtml(rowHtml, field) {
  const marker = `data-ops-ap-field="${field}"`;
  const i = rowHtml.indexOf(marker);
  assert.ok(i >= 0, `approval field ${field} rendered`);
  const gt = rowHtml.indexOf('>', i);
  const end = rowHtml.indexOf('</dd>', gt);
  return rowHtml.slice(gt + 1, end);
}
function fieldText(rowHtml, field) { return fieldHtml(rowHtml, field).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
function buttonsHtml(html) { return [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]); }
function buttonText(button) { return button.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
const ALLOWED_BUTTON = /data-ops-(refresh|close|drill|section)/;

async function bootOwner(h) {
  h.api.state.auth.phase = 'local'; h.api.state.auth.blocked = false; h.api.state.auth.locked = false; h.api.state.auth.user = null;
  const ok = await h.api.bootNavigation();
  assert.equal(ok, true, 'owner route booted');
  await tick();
  return h.api.getSidebarModel();
}
async function openOverviewAndWait(h) {
  await h.api.openOperationsCenter();
  await waitFor(() => h.api.getOpsUi().loaded === true && h.api.getOpsUi().loading === false, 'Executive Overview read settled');
}
async function switchSection(h, id) {
  clickView(h, { opsSection: id });
  if (id === 'approvals') {
    await h.api.opsCenterOpenSection;
    await waitFor(() => h.api.getOpsUi().section === 'approvals' && (h.api.getOpsUi().approvals.loaded === true || h.api.getOpsUi().approvals.loading === true), 'Approvals section entered');
    await waitFor(() => h.api.getOpsUi().approvals.loading === false, 'Approvals Center read settled');
  } else {
    await waitFor(() => h.api.getOpsUi().section === 'overview', 'Overview section entered');
  }
  await tick();
}
function newHarnessWithApprovals(extra = {}) {
  const responses = { ...opsFixtures(), [APPROVALS_PATH]: approvalFixtures() };
  if (extra.responses) Object.assign(responses, extra.responses);
  return createHarness({ url: CODE_BOOT, ops: { responses, fail: extra.fail || {} } });
}
function approvalsButtonCalls(h) { return h.fetchCalls.filter((call) => approvalCalls(h).includes(call)); }

// ---------------------------------------------------------------------------
// 1. Static wiring / contract
// ---------------------------------------------------------------------------
test('W891 static: Approvals Center is additive, read-only, GET-only to /api/v1/approvals and adds no approval action', () => {
  const block = sliceBetween('// W891 — Operations Center: Approvals Center (read-only internal section)', '// Delegated events');
  assert.ok(block.length > 4000, 'W891 block present');
  // Exactly one existing authoritative endpoint, never a subpath (no /decide).
  assert.equal(count(block, "path: '"), 1, 'one approvals source');
  assert.ok(block.includes("path: '/api/v1/approvals'"), 'uses the existing authoritative inbox route');
  assert.ok(!block.includes('/api/v1/approvals/'), 'no approve/reject/decide subpath is referenced');
  assert.ok(!block.includes('/api/v1/v7/egress/approvals') && !block.includes('/api/v1/v7/policy/approvals'), 'other approval families are not called');
  assert.ok(!block.includes('?status=') && !block.includes('status=pending'), 'no status filter or query string is built');
  // Same read options as W877 (GET / no-store / same-origin / accept json) + bounded abort.
  assert.ok(block.includes("method: 'GET', cache: 'no-store', credentials: 'same-origin'"), 'no-store same-origin GET helper');
  assert.ok(block.includes('OPS_CENTER_FETCH_TIMEOUT_MS'), 'bounded abort timeout reused');
  // No mutations, no direct fetch, no polling timers, no persistence in the approvals block.
  for (const banned of ["method: 'POST'", "method: 'PATCH'", "method: 'PUT'", "method: 'DELETE'", 'post(', 'patch(', 'put(', 'del(', 'fetch(', 'XMLHttpRequest', 'sendBeacon', 'setInterval(', 'localStorage', 'sessionStorage', 'history.pushState', 'history.replaceState']) {
    assert.ok(!block.includes(banned), `approvals block contains no ${banned}`);
  }
  for (const banned of [/data-approval-review/, /data-approval-decide/, /approvalAction/, /decideApproval/, /submitApproval/, /approval-confirm/]) {
    assert.ok(!banned.test(block), `approvals block contains no ${banned}`);
  }
  assert.ok(!/\bsetTimeout\([^)]*loadOpsApprovals/.test(block), 'no timer triggers an approvals reload');
  // The only setTimeout in the block is the bounded AbortController abort.
  assert.equal(count(block, 'setTimeout('), 1, 'only the bounded abort timeout');
  assert.ok(/setTimeout\(\(\) => \{ try \{ controller\.abort\(\); \} catch/.test(block), 'the single timer is the abort guard');
  // Markup stays semantic and unstyled inline-free: no forms/inputs and no inline handlers.
  for (const banned of ['<form', '<input', '<textarea', '<select', ' onclick=', ' onerror=', ' onload=', ' onmouseover=', 'href="javascript:']) {
    assert.ok(!block.includes(banned), `approvals markup contains no ${banned}`);
  }
  // Internal section nav exists in the overlay only; one sidebar entry stays.
  assert.ok(block.includes('data-ops-subnav="1"') && block.includes('data-ops-section="${item.id}"'), 'overlay-internal section nav');
  assert.ok(!block.includes('data-sidebar-id="ops:approvals"'), 'no new sidebar entry');
  // Existing owner/auth gate is reused; blocked branch precedes any api() call in the loader.
  const loader = sliceBetween('async function loadOpsApprovals(options = {}) {', 'function opsCenterFocusTitle() {');
  assert.ok(loader.includes('const access = opsCenterAccess();') && loader.includes('if (!access.allowed) {'), 'owner gate checked before the read');
  const gateBlock = loader.slice(loader.indexOf('if (!access.allowed) {'), loader.indexOf('if (a.loading) return false;'));
  assert.ok(!gateBlock.includes('api('), 'blocked branch performs no request');
  assert.ok(gateBlock.includes('paintOpsCenter();') && gateBlock.includes('return false;'), 'blocked branch paints the blocked note and stops');
  assert.ok(loader.indexOf('if (!access.allowed) {') < loader.indexOf('await api('), 'gate precedes the GET');
  // The legacy six-source overview list is untouched.
  const sourcesBlock = sliceBetween('const OPS_CENTER_SOURCES = Object.freeze([', ']);');
  assert.equal(count(sourcesBlock, 'path: '), 6, 'Executive Overview still reads exactly six sources');
  assert.ok(SOURCE.includes("const EXPERIENCE_IDS = ['chat', 'code', 'game', 'marketplace'];"), 'primary experiences unchanged');
  // CSS: W891 section only, tokens, RTL, phone breakpoints, no motion/hex/external assets/fixed wide widths.
  const css = CSS.slice(CSS.indexOf('W891 — Operations Center · Approvals Center'));
  assert.ok(css.length > 1500, 'W891 CSS section present');
  for (const sel of ['.ops-subnav', '.ops-subnav-btn', '.ops-subnav-btn.is-active', '.ops-ap-card', '.ops-ap-facts', '.ops-ap-status', '.ops-ap-list']) assert.ok(css.includes(sel), `CSS has ${sel}`);
  assert.ok(css.includes('@media (max-width: 640px)') && css.includes('@media (max-width: 380px)'), 'phone breakpoints');
  assert.ok(css.includes('html[lang="ar"]'), 'RTL/LTR code-isolation hook');
  assert.ok(!/\b(?:animation|transition|@keyframes)\s*:/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no motion declarations added');
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(css), 'no fixed hex colours');
  assert.ok(!css.includes('url(') && !css.includes('@import'), 'no external assets');
  assert.ok(!/(?:^|\s)(?:min-width|width):\s*(?:[2-9]\d{2,}|\d{4,})px/.test(css), 'no fixed wide pixel widths');
  assert.ok(css.includes('minmax(min(100%, 220px), 1fr)'), 'fluid facts grid with min() guards');
});

// ---------------------------------------------------------------------------
// 2. Global reachability, internal nav, keyboard/ARIA, no URL/route change
// ---------------------------------------------------------------------------
test('W891 VM: Approvals Center is reached from the overlay section nav from any workspace/project, with active/ARIA state and no route or URL change', async () => {
  const h = newHarnessWithApprovals();
  await bootOwner(h);
  h.fetchCalls.length = 0;
  const hrefBefore = h.loc.href;
  const historyBefore = h.historyCalls.length;
  const routeBefore = JSON.stringify(h.api.getNav().route);
  await openOverviewAndWait(h);
  assert.equal(opsCalls(h).length, 6);
  assert.equal(approvalCalls(h).length, 0, 'opening Executive Overview never requests approvals');
  // Overview now carries the overlay-internal section nav; the top sidebar still has ONE Operations Center entry.
  const overviewHtml = markup(h);
  assert.ok(overviewHtml.includes('data-ops-subnav="1"'));
  assert.ok(overviewHtml.includes('aria-label="Operations Center sections"'));
  assert.ok(/<button[^>]*id="ops-section-overview"[^>]*data-ops-section="overview"[^>]*data-ops-section-active="1"[^>]*aria-current="page"/.test(overviewHtml), 'overview tab active with aria-current');
  assert.ok(/<button[^>]*id="ops-section-approvals"[^>]*data-ops-section="approvals"[^>]*data-ops-section-active="0"/.test(overviewHtml), 'approvals tab present and inactive');
  assert.ok(!/id="ops-section-approvals"[^>]*aria-current/.test(overviewHtml), 'inactive section has no aria-current');
  assert.ok(overviewHtml.includes('>Executive Overview</span>') && overviewHtml.includes('>Approvals Center</span>'), 'both section labels visible');
  const sidebarHtml = h.getElement('#v3-sidebar-groups').innerHTML;
  assert.equal(count(sidebarHtml, 'data-sidebar-id="ops:'), 1, 'top sidebar keeps exactly one Operations Center entry');
  assert.ok(!sidebarHtml.includes('ops:approvals') && !sidebarHtml.includes('Approvals Center'), 'top sidebar is not polluted with section entries');
  assert.ok(sidebarHtml.includes('data-sidebar-group="opsCenter"') && sidebarHtml.includes('Executive Overview'));

  // Switch to the Approvals Center through the delegated click handler (the native button activation path).
  clickView(h, { opsSection: 'approvals' });
  await waitFor(() => h.api.getOpsUi().section === 'approvals' && h.api.getOpsUi().approvals.loaded === true && h.api.getOpsUi().approvals.loading === false, 'Approvals Center loaded');
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'first open of the section performs exactly one approvals GET');
  const call = approvalCalls(h)[0];
  const url = new URL(call.path, 'http://127.0.0.1:3995');
  assert.equal(url.pathname, '/api/v1/approvals');
  assert.equal(url.search, '', 'no query string / status filter');
  assert.equal(call.method, 'GET');
  assert.equal(call.cache, 'no-store');
  assert.equal(call.credentials, 'same-origin');
  assert.equal(call.body, undefined, 'no request body');
  assert.equal(opsCalls(h).length, 6, 'opening the section does not re-read the overview');
  // Overlay semantics: same route, same URL, same primary mode, overlay still open, no history write.
  assert.equal(h.api.getOpsUi().open, true);
  assert.equal(h.api.getNav().route.view, 'code');
  assert.equal(h.api.getNav().route.projectId, 'p1');
  assert.equal(JSON.stringify(h.api.getNav().route), routeBefore, 'route untouched by the section switch');
  assert.equal(h.loc.href, hrefBefore, 'URL untouched by the section switch');
  assert.equal(h.historyCalls.length, historyBefore, 'no history push/replace for the section switch');
  assert.equal(h.api.state.primaryTab, 'code');
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.getSidebarModel().activeIds)), ['ops:overview'], 'one sidebar active destination stays the Operations Center entry');
  assert.equal(h.getElement('#v3-view').className, 'view ops-center-view');
  // Approvals markup: subnav active on approvals, heading, ARIA/status semantics.
  const apHtml = markup(h);
  assert.ok(apHtml.includes('data-ops-center="approvals"'));
  assert.ok(/<button[^>]*id="ops-section-approvals"[^>]*data-ops-section-active="1"[^>]*aria-current="page"/.test(apHtml), 'approvals tab active');
  assert.ok(/<button[^>]*id="ops-section-overview"[^>]*data-ops-section="overview"[^>]*data-ops-section-active="0"/.test(apHtml), 'overview tab inactive');
  assert.ok(apHtml.includes('aria-labelledby="ops-center-title"'));
  assert.ok(apHtml.includes('<h2 id="ops-center-title" tabindex="-1">Approvals Center</h2>'));
  assert.ok(apHtml.includes('role="status" aria-live="polite" data-ops-ap-status-strip="ready"'), 'status strip is a live region');
  assert.ok(apHtml.includes('data-ops-ap-list="1" role="list"'), 'rows list semantics');
  assert.equal(count(apHtml, 'role="listitem"'), 6, 'one listitem per reported approval row');
  // Accessible controls: native buttons only, nothing disabled except none, no decision controls.
  const buttons = buttonsHtml(apHtml);
  assert.ok(buttons.length >= 4, 'nav + refresh + back + drills present');
  for (const button of buttons) {
    assert.ok(ALLOWED_BUTTON.test(button), `no unexpected action control: ${button}`);
    assert.ok(/^<button type="button"/.test(button), 'native type=button control');
  }
  const navButtons = buttons.filter((b) => b.includes('data-ops-section='));
  assert.equal(navButtons.length, 2, 'two internal section buttons');
  for (const button of navButtons) assert.ok(!/ disabled/.test(button), 'section buttons are operable');
  for (const button of buttons) assert.ok(!/\bdata-approval-(review|decide|confirm|revoke)\b/.test(button), 'no approvals decision control is rendered');
  assert.ok(!/\bdata-approval-(review|decide|open)\b/.test(apHtml), 'no existing approvals action hook is emitted');
  const texts = buttons.map(buttonText);
  assert.ok(texts.some((t) => t === 'Refresh') && texts.includes('Open Approvals inbox'));
  for (const text of texts) assert.ok(!/^(Approve|Reject|Request changes|Invalidate|Revoke|Delete|Decide)\b/i.test(text), `no decision action button: ${text}`);
  assert.ok(!/<form\b|<input\b|<select\b|<textarea\b/.test(apHtml), 'no form/input/select/textarea inside the read-only section');
  assert.ok(/<button[^>]*id="ops-refresh"[^>]*data-ops-refresh="1"[^>]*aria-label="Refresh the Approvals Center snapshot"/.test(apHtml), 'Refresh has an explicit accessible name');
  assert.ok(apHtml.includes('data-ops-readonly="1"') && apHtml.includes('Read-only · no actions'));
  // Global from a project-less workspace too.
  const h2 = newHarnessWithApprovals();
  await bootOwner(h2);
  // boot at project-less chat workspace w2 by opening the overlay directly there; first prove the source is global by switching after nav boot.
  const hChat = createHarness({ url: CHAT_BOOT_W2, ops: { responses: { ...opsFixtures(), [APPROVALS_PATH]: approvalFixtures() } } });
  await bootOwner(hChat);
  hChat.fetchCalls.length = 0;
  await openOverviewAndWait(hChat);
  await switchSection(hChat, 'approvals');
  assert.equal(hChat.api.getNav().route.workspaceId, 'w2');
  assert.equal(hChat.api.getNav().route.projectId, null);
  assert.equal(hChat.api.getNav().route.view, 'chat');
  assert.equal(approvalCalls(hChat).length, 1, 'project-less workspace reads the same global approvals source once');
  assert.equal(new URL(approvalCalls(hChat)[0].path, 'http://127.0.0.1:3995').search, '');
  assert.equal(opsCalls(hChat).length, 6);
  assert.ok(markup(hChat).includes('Deploy synthetic release to staging'));
  void h2;
});

// ---------------------------------------------------------------------------
// 2b. Keyboard on the internal section nav
// ---------------------------------------------------------------------------
test('W891 VM: the internal section nav is keyboard-operable — native buttons keep Enter/Space, arrow/Home/End keys move and activate a section, ARIA active state follows', async () => {
  const h = newHarnessWithApprovals();
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOverviewAndWait(h);
  // Enter/Space are not intercepted: they remain native <button> activation.
  for (const key of ['Enter', ' ', 'Tab', 'Escape']) {
    let prevented = false;
    assert.equal(h.api.handleOpsCenterKeydown({ key, target: { dataset: { opsSection: 'overview' } }, preventDefault() { prevented = true; } }), false, `${key} is not hijacked`);
    assert.equal(prevented, false);
  }
  assert.equal(h.api.handleOpsCenterKeydown({ key: 'ArrowRight', target: { dataset: {} }, preventDefault() {} }), false, 'keys outside the nav buttons are ignored');
  assert.equal(h.api.getOpsUi().section, 'overview');
  // ArrowRight from the overview button moves to (and activates) the Approvals Center.
  let prevented = false;
  const handled = h.api.handleOpsCenterKeydown({ key: 'ArrowRight', target: { dataset: { opsSection: 'overview' } }, preventDefault() { prevented = true; } });
  assert.equal(handled, true);
  assert.equal(prevented, true, 'the handled arrow key prevents page scrolling');
  await waitFor(() => h.api.getOpsUi().section === 'approvals' && h.api.getOpsUi().approvals.loaded === true && h.api.getOpsUi().approvals.loading === false, 'keyboard opened approvals section');
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'keyboard activation loads the section exactly like a click');
  const ap = markup(h);
  assert.ok(/<button[^>]*id="ops-section-approvals"[^>]*data-ops-section-active="1"[^>]*aria-current="page"/.test(ap), 'approvals is the active aria-current section after keyboard activation');
  assert.ok(!/id="ops-section-overview"[^>]*aria-current/.test(ap));
  assert.equal(h.api.getOpsUi().open, true);
  // ArrowLeft from the approvals button moves back to the overview with no read.
  prevented = false;
  assert.equal(h.api.handleOpsCenterKeydown({ key: 'ArrowLeft', target: { dataset: { opsSection: 'approvals' } }, preventDefault() { prevented = true; } }), true);
  assert.equal(prevented, true);
  await waitFor(() => h.api.getOpsUi().section === 'overview', 'keyboard returned to overview');
  await tick();
  assert.equal(approvalCalls(h).length, 1);
  assert.equal(opsCalls(h).length, 6, 'keyboard section switching is served from the per-section cache');
  assert.ok(markup(h).includes('data-ops-center="overview"'));
  // End jumps to the last section; Home jumps back to the first.
  assert.equal(h.api.handleOpsCenterKeydown({ key: 'End', target: { dataset: { opsSection: 'overview' } }, preventDefault() {} }), true);
  await waitFor(() => h.api.getOpsUi().section === 'approvals', 'End key jumps to approvals');
  assert.equal(h.api.handleOpsCenterKeydown({ key: 'Home', target: { dataset: { opsSection: 'approvals' } }, preventDefault() {} }), true);
  await waitFor(() => h.api.getOpsUi().section === 'overview', 'Home key jumps to overview');
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'keyboard switches never re-read the cached approvals section');
  // Home while already on overview is a handled no-op.
  assert.equal(h.api.handleOpsCenterKeydown({ key: 'Home', target: { dataset: { opsSection: 'overview' } }, preventDefault() {} }), true);
  assert.equal(h.api.getOpsUi().section, 'overview');
  // The view keydown listener wires the handler ahead of the other view handlers.
  assert.ok(SOURCE.includes("if (handleOpsCenterKeydown(e)) return;\n    if (state.view === 'approvals' && handleApprovalsKeydown(e)) return;"), 'listener wiring present');
  assert.deepEqual(h.fetchCalls.filter((c) => c.method !== 'GET'), []);
});

// ---------------------------------------------------------------------------
// 3. Owner / auth gate with zero fetch
// ---------------------------------------------------------------------------
test('W891 VM: signed-out, pending, locked and non-owner states show blocked notes on both sections and send ZERO approvals requests', async () => {
  const cases = [
    { name: 'signed_out', expectReason: 'signed_out', text: 'Sign in required', setup(h) { Object.assign(h.api.state.auth, { phase: 'signed_out', blocked: true, locked: false, user: null }); } },
    { name: 'checking', expectReason: 'checking', text: 'Checking account access', setup(h) { Object.assign(h.api.state.auth, { phase: 'pending', blocked: false, locked: false, user: null }); } },
    { name: 'non_owner', expectReason: 'non_owner', text: 'not the instance owner', setup(h) { Object.assign(h.api.state.auth, { phase: 'signed_in', blocked: false, locked: false, user: { email: 'member@example.invalid', name: 'Member', isInstanceOwner: false } }); } },
  ];
  for (const item of cases) {
    const h = newHarnessWithApprovals();
    await bootOwner(h);
    h.api.opsCenterReset();
    item.setup(h);
    h.fetchCalls.length = 0;
    assert.equal(h.api.opsCenterAccess().reason, item.expectReason, `${item.name}: gate reason`);
    await h.api.openOperationsCenter();
    await tick();
    assert.equal(h.fetchCalls.length, 0, `${item.name}: opening overview sends nothing`);
    // Try every route into the Approvals Center: section switch, direct loader, section opener.
    clickView(h, { opsSection: 'approvals' });
    await tick();
    const viaOpen = await h.api.opsCenterOpenSection('approvals');
    await h.api.loadOpsApprovals({ reason: 'test-blocked' });
    const viaClickRefresh = (() => { clickView(h, { opsRefresh: '1' }); return true; })();
    await tick();
    assert.equal(approvalCalls(h).length, 0, `${item.name}: ZERO approvals requests from any path`);
    assert.equal(opsCalls(h).length, 0, `${item.name}: ZERO overview requests from any path`);
    assert.equal(h.fetchCalls.length, 0, `${item.name}: no request at all`);
    const blocked = markup(h);
    assert.ok(blocked.includes('data-ops-center="approvals"'), `${item.name}: approvals section paints its own blocked note`);
    assert.ok(blocked.includes(`data-ops-blocked="${item.expectReason}"`), `${item.name}: blocked reason rendered`);
    assert.ok(blocked.includes(item.text), `${item.name}: blocked copy visible`);
    assert.ok(blocked.includes('Zero requests were sent'), `${item.name}: zero-fetch statement`);
    assert.ok(!blocked.includes('data-ops-ap-list=') && !blocked.includes('data-ops-approval-row=') && !blocked.includes('data-ops-approvals-empty='), `${item.name}: no approval rows/empty state shown`);
    assert.ok(!blocked.includes('data-ops-ap-status-strip=') && !blocked.includes('data-ops-ap-total='), `${item.name}: no counts/status strip rendered`);
    assert.ok(!blocked.includes('No approvals reported'), `${item.name}: no fake empty/zero copy`);
    assert.ok(/<button[^>]*id="ops-refresh"[^>]*disabled aria-disabled="true"/.test(blocked), `${item.name}: Refresh disabled while blocked`);
    assert.ok(!/Approve|Reject/.test(buttonsHtml(blocked).map(buttonText).join(' ')), `${item.name}: no decision controls`);
    assert.equal(h.api.getOpsUi().approvals.loaded, false, `${item.name}: approvals cache stays empty`);
    assert.equal(h.api.getOpsUi().approvals.result, null);
    void viaOpen; void viaClickRefresh;
  }
  // Locked: the lock screen owns the UI; opening and every approvals path is refused without a request.
  const locked = newHarnessWithApprovals();
  await bootOwner(locked);
  locked.api.opsCenterReset();
  Object.assign(locked.api.state.auth, { phase: 'locked', blocked: true, locked: true, user: null });
  locked.fetchCalls.length = 0;
  assert.equal(locked.api.opsCenterAccess().reason, 'locked');
  assert.equal(await locked.api.openOperationsCenter(), false);
  assert.equal(await locked.api.opsCenterOpenSection('approvals'), false);
  assert.equal(await locked.api.loadOpsApprovals({ reason: 'test-locked' }), false);
  await tick();
  assert.equal(approvalCalls(locked).length, 0, 'locked: zero approvals requests');
  assert.equal(locked.fetchCalls.length, 0, 'locked: no request at all');
  assert.equal(locked.api.getOpsUi().open, false, 'locked: overlay never opens');
});

// ---------------------------------------------------------------------------
// 4. Real populated mapping
// ---------------------------------------------------------------------------
test('W891 VM: real approval rows map every reported field (title, requester, workspace/scope, kind, risk/impact, reason, evidence, expiry, state) in API order; missing fields read Not reported', async () => {
  const h = newHarnessWithApprovals();
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOverviewAndWait(h);
  await switchSection(h, 'approvals');
  assert.equal(approvalCalls(h).length, 1, 'one approvals GET');
  assert.equal(opsCalls(h).length, 6);
  const html = markup(h);
  assert.ok(html.includes('data-ops-ap-status-strip="ready"'));
  assert.ok(html.includes('6 approval row(s) reported'), 'real total from the returned rows');
  assert.ok(html.includes('data-ops-ap-total="1"'));
  // Summary counts only from returned rows and only for statuses present.
  for (const [key, n] of [['pending', 1], ['approved', 1], ['rejected', 1], ['expired', 1], ['invalidated', 1]]) {
    assert.ok(html.includes(`data-ops-ap-count="${key}"`), `summary chip ${key}`);
  }
  assert.ok(/data-ops-ap-count="pending"[^>]*>[\s\S]*?<span class="ops-num">1<\/span>/.test(html), 'pending count 1');
  assert.ok(html.includes('data-ops-ap-count="quarantined" data-ops-ap-count-unknown="1"'), 'unknown status counted by its raw name only');
  assert.ok(!html.includes('data-ops-ap-count="cancelled"'), 'statuses that were not reported are not invented');
  // API order preserved in the rendered list.
  const order = [...html.matchAll(/data-ops-approval-row="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['ap_w891_pending_high', 'ap_w891_approved', 'ap_w891_rejected', 'ap_w891_expired', 'ap_w891_invalidated', 'ap_w891_unknown_state'], 'rows in the order the runtime returned them');

  // --- row 1: pending, high impact, full decoration ---------------------------
  const r1 = rowFragment(html, 'ap_w891_pending_high');
  assert.ok(r1.includes('data-ops-approval-status="pending"'));
  assert.ok(r1.includes('data-ops-ap-status-pill="pending" data-ops-ap-status-known="1"'));
  assert.ok(/data-ops-ap-status-pill="pending"[^>]*><span aria-hidden="true">◷<\/span> Pending<\/span>/.test(r1), 'pending pill is text + symbol, not colour-only');
  assert.ok(r1.includes('ops-chip--warn'), 'pending tone mapping');
  assert.ok(r1.includes('data-ops-ap-high-impact="1"') && r1.includes('High impact'));
  assert.ok(r1.includes('<h4 class="ops-ap-title" id="ops-ap-title-0">Deploy synthetic release to staging</h4>'), 'decision title heading = reported operationDetail');
  assert.equal(fieldHtml(r1, 'title').trim(), 'Deploy synthetic release to staging');
  assert.equal(fieldHtml(r1, 'requestedBy').trim(), 'agent-alpha');
  assert.equal(fieldHtml(r1, 'workspace').trim(), 'w1');
  assert.ok(fieldHtml(r1, 'scope').includes('<code dir="ltr">project</code>') && fieldHtml(r1, 'scope').includes('<code dir="ltr">p1</code>'));
  assert.ok(fieldHtml(r1, 'kind').includes('<code dir="ltr">deploy_release</code>'));
  assert.equal(fieldHtml(r1, 'risk').trim(), 'High impact');
  assert.equal(fieldHtml(r1, 'impact').trim(), 'Publishes the synthetic staging build; reversible by rollback');
  assert.ok(fieldHtml(r1, 'reason').includes('ops-ap-missing') && fieldText(r1, 'reason') === 'Not reported', 'reason absent from the list route reads Not reported (never invented)');
  const ev1 = fieldHtml(r1, 'evidence');
  assert.ok(ev1.includes('Payload digest (sha256)') && ev1.includes(DIGEST_A), 'payload digest evidence shown');
  assert.ok(ev1.includes('Request context recorded: Yes'));
  assert.ok(ev1.includes('Binding: goal g1 · step crit_1 · revision 3'), 'binding fields shown when reported');
  assert.ok(ev1.includes('Criterion hash') && ev1.includes(DIGEST_C));
  assert.ok(fieldHtml(r1, 'expires').includes('<time datetime=') && /<time[^>]*>[^<]+<\/time>/.test(fieldHtml(r1, 'expires')), 'expiry timestamp rendered in time element');
  assert.ok(fieldHtml(r1, 'state').includes('data-ops-ap-status-pill="pending"'));
  assert.ok(fieldHtml(r1, 'capability').includes('The runtime reports this account can decide this approval in the Approvals inbox'));
  // Optional additional context only when reported.
  assert.ok(r1.includes('Additional reported context'));
  assert.ok(r1.includes('data-ops-ap-field="environment"') && fieldHtml(r1, 'environment').trim() === 'staging');
  assert.equal(fieldHtml(r1, 'cost').trim(), 'USD 12 minor units (estimated)');
  assert.equal(fieldHtml(r1, 'alternatives').trim(), 'Stage only • Request changes');
  assert.equal(fieldHtml(r1, 'rollback').trim(), 'Revert the release commit');
  assert.ok(r1.includes(`data-ops-drill="approvals" data-ops-approval-ref="ap_w891_pending_high"`), 'row drills into the existing Approvals inbox');
  assert.ok(r1.includes('Decisions, if available, happen only in the existing Approvals inbox — never here.'));
  assert.ok(!r1.includes('data-ops-approval-status="approved"'));
  // No policy-family fields are requested or rendered.
  assert.ok(!/egress|policy\/approvals/i.test(approvalCalls(h)[0].path));

  // --- row 2: approved with recorded decision + reason returned ----------------
  const r2 = rowFragment(html, 'ap_w891_approved');
  assert.ok(r2.includes('data-ops-approval-status="approved"'));
  assert.ok(r2.includes('ops-chip--ok') && r2.includes('Approved'), 'approved tone mapping + text');
  assert.ok(!r2.includes('data-ops-ap-high-impact="1"'), 'non-high-impact row has no high-impact chip');
  assert.equal(fieldHtml(r2, 'risk').trim(), 'Not flagged high impact', 'explicit highImpact:false is reported honestly');
  assert.equal(fieldHtml(r2, 'reason').trim(), 'Synthetic recorded reason', 'reason shown when actually returned');
  assert.ok(fieldHtml(r2, 'decided').includes('owner-principal') && fieldHtml(r2, 'decided').includes('<time datetime='), 'recorded decision shown when present');
  assert.ok(fieldHtml(r2, 'capability').includes('cannot decide this approval') && fieldHtml(r2, 'capability').includes('(status approved)'));
  assert.equal(fieldHtml(r2, 'requestedBy').trim(), 'agent-beta');
  assert.equal(fieldHtml(r2, 'workspace').trim(), 'w2');
  assert.ok(fieldHtml(r2, 'scope').includes('<code dir="ltr">workspace</code>') && fieldHtml(r2, 'scope').includes('<code dir="ltr">w2</code>'));
  assert.ok(fieldHtml(r2, 'expires').includes('<time datetime='));

  // --- row 3: rejected with missing fields -> Not reported, never zero/blank ---
  const r3 = rowFragment(html, 'ap_w891_rejected');
  assert.ok(r3.includes('data-ops-approval-status="rejected"') && r3.includes('ops-chip--bad') && r3.includes('Rejected'));
  assert.equal(fieldText(r3, 'requestedBy'), 'Not reported', 'missing requested_by reads Not reported');
  assert.equal(fieldText(r3, 'workspace'), 'Not reported', 'missing workspaceId reads Not reported');
  assert.equal(fieldText(r3, 'risk'), 'Not reported', 'missing highImpact reads Not reported (not "not flagged")');
  assert.equal(fieldText(r3, 'impact'), 'Not reported');
  assert.equal(fieldText(r3, 'reason'), 'Not reported');
  assert.equal(fieldText(r3, 'expires'), 'Not reported');
  assert.ok(fieldHtml(r3, 'evidence').includes(DIGEST_D) && fieldHtml(r3, 'evidence').includes('Request context recorded: No'), 'reported payload digest + contextRecorded:false are shown as recorded');
  assert.ok(fieldHtml(r3, 'decided').includes('owner-principal'), 'decidedBy stays visible');
  assert.ok(!r3.includes('Additional reported context'), 'no extra context block when nothing extra was returned');
  assert.equal(fieldHtml(r3, 'title').trim(), 'Deploy legacy build');

  // --- row 4: minimal expired row: title falls back to kind, everything else honest ---
  const r4 = rowFragment(html, 'ap_w891_expired');
  assert.ok(r4.includes('Reduced') === false);
  assert.ok(r4.includes('Expired') && r4.includes('ops-chip--bad'));
  assert.ok(r4.includes('<h4 class="ops-ap-title" id="ops-ap-title-3">goal.transition</h4>'), 'heading falls back to the real kind when no operation detail was returned');
  assert.equal(fieldText(r4, 'title'), 'Not reported', 'missing decision title reads Not reported');
  assert.equal(fieldText(r4, 'impact'), 'Not reported');
  assert.ok(fieldHtml(r4, 'scope').includes('<code dir="ltr">goal</code>') && fieldHtml(r4, 'scope').includes('<code dir="ltr">goal-9</code>'));
  assert.equal(fieldHtml(r4, 'requestedBy').trim(), 'agent-gamma');
  assert.ok(fieldHtml(r4, 'expires').includes('<time datetime='));
  assert.ok(fieldHtml(r4, 'capability').includes('cannot decide this approval'));

  // --- row 5: invalidated with blocked-reason capability -----------------------
  const r5 = rowFragment(html, 'ap_w891_invalidated');
  assert.ok(r5.includes('data-ops-approval-status="invalidated"') && r5.includes('Invalidated'));
  assert.ok(!r5.includes('ops-chip--bad') && !r5.includes('ops-chip--ok'), 'invalidated is neutral tone, label carries the state');
  assert.ok(fieldHtml(r5, 'capability').includes('(approval/digest-mismatch)'));
  assert.equal(fieldText(r5, 'impact'), 'Not reported');

  // --- row 6: unknown state shown as reported, never coerced to pending/approved ---
  const r6 = rowFragment(html, 'ap_w891_unknown_state');
  assert.ok(r6.includes('data-ops-approval-status="quarantined"'));
  assert.ok(r6.includes('data-ops-ap-status-pill="quarantined" data-ops-ap-status-known="0"'));
  assert.ok(r6.includes('quarantined') && r6.includes('state reported by the runtime outside the known list — shown as reported'));
  assert.ok(!/Pending|Approved|Rejected|Expired|Invalidated/.test(fieldHtml(r6, 'state')), 'unknown state is not mapped onto a known one');
  assert.ok(!r6.includes('ops-chip--warn') && !r6.includes('ops-chip--ok') && !r6.includes('ops-chip--bad'), 'unknown state uses neutral tone');
  assert.equal(fieldHtml(r6, 'requestedBy').trim(), 'agent-epsilon');
  assert.equal(fieldHtml(r6, 'risk').trim(), 'Not flagged high impact');
  assert.equal(fieldText(r6, 'evidence'), 'Not reported', 'a row with no digest, binding or context flag reads Not reported for evidence');
  assert.equal(fieldText(r6, 'title'), 'Not reported', 'no operationDetail on this row -> Decision title Not reported');

  // Source / scope / freshness / read-only boundary text.
  assert.ok(html.includes('data-ops-ap-source="1"'));
  assert.ok(html.includes('<code dir="ltr">GET /api/v1/approvals</code>') && html.includes('no query string and no status filter'));
  assert.ok(html.includes('Instance owner session — approval rows readable by this account only'));
  assert.ok(html.includes('the approvals response has no generated timestamp; freshness is the read time'));
  assert.ok(html.includes('Last updated '));
  assert.ok(html.includes('data-ops-ap-boundaries="1"'));
  assert.ok(html.includes('Read-only: no approve, reject, request-changes, invalidate or any other state-changing control. Decisions stay in the existing Approvals inbox.'));
  assert.ok(html.includes('other approval families (for example egress or policy approvals) are not called here'));
  assert.ok(html.includes('Fields this endpoint does not return — such as a reason or an independent decision title — read Not reported'));
  assert.ok(html.includes('An internal Operations Center section, not a bookmarkable route; the URL does not change when sections are switched.'));
  assert.ok(html.includes('data-ops-drill="approvals"') && html.includes('id="ops-approvals-open-inbox"') && html.includes('Open Approvals inbox'), 'section-level drill-down to the existing inbox');
  assert.ok(html.includes('data-ops-readonly="1"') && html.includes('Read-only · no actions'));
  // No mutation request of any kind ever left the client during this whole flow.
  assert.deepEqual(h.fetchCalls.filter((c) => c.method !== 'GET'), [], 'every request in the flow is a GET');
});

// ---------------------------------------------------------------------------
// 5. Real zero vs malformed
// ---------------------------------------------------------------------------
test('W891 VM: a real empty approvals list shows the real zero "No approvals reported"; malformed payloads fail closed to Unavailable and never show a fake zero', async () => {
  // Real empty list -> real zero.
  const empty = newHarnessWithApprovals({ responses: { [APPROVALS_PATH]: { approvals: [] } } });
  await bootOwner(empty);
  empty.fetchCalls.length = 0;
  await openOverviewAndWait(empty);
  await switchSection(empty, 'approvals');
  assert.equal(approvalCalls(empty).length, 1);
  const emptyHtml = markup(empty);
  assert.ok(emptyHtml.includes('data-ops-ap-status-strip="empty"'), 'empty is its own status, not unavailable');
  assert.ok(emptyHtml.includes('data-ops-approvals-empty="1"'));
  assert.ok(emptyHtml.includes('>No approvals reported</h3>'), 'real zero copy');
  assert.ok(emptyHtml.includes('0 approval row(s) reported'), 'real zero total from the returned empty array');
  assert.ok(emptyHtml.includes('data-ops-ap-empty-count="1"') && emptyHtml.includes('This is a real zero: no approval rows are currently recorded for this account.'));
  assert.ok(emptyHtml.includes('does not cover other approval families outside GET /api/v1/approvals'));
  assert.ok(!emptyHtml.includes('data-ops-approval-row='), 'no fabricated row');
  assert.ok(emptyHtml.includes('data-ops-ap-list=') === false);
  assert.ok(!emptyHtml.includes('data-ops-approvals-unavailable=') && !emptyHtml.includes('data-ops-ap-status-strip="unavailable"'));
  assert.ok(!emptyHtml.includes('data-ops-ap-count="pending"'), 'no per-status chips for an empty result');
  assert.ok(emptyHtml.includes('data-ops-ap-source="1"') && emptyHtml.includes('Last updated '));
  assert.ok(/<button[^>]*id="ops-refresh"[^>]*data-ops-refresh="1"/.test(emptyHtml) && !/<button[^>]*id="ops-refresh"[^>]*disabled/.test(emptyHtml), 'Refresh stays available after an empty read');
  assert.equal(empty.api.getOpsUi().approvals.loaded, true);
  assert.equal(empty.api.getOpsUi().approvals.result.ok, true);
  assert.equal(empty.api.getOpsUi().approvals.result.value.total, 0);

  // Malformed payloads: whole section Unavailable, no rows, no zero/empty copy.
  const malformed = [
    ['approvals not an array', { approvals: 'not-an-array' }],
    ['payload not an object', []],
    ['missing approvals key', {}],
    ['null row', { approvals: [null] }],
    ['row missing id', { approvals: [{ kind: 'deploy_release', status: 'pending' }] }],
    ['row with blank id', { approvals: [{ id: '   ', kind: 'deploy_release', status: 'pending' }] }],
    ['row missing kind', { approvals: [{ id: 'ap_x', status: 'pending' }] }],
    ['row missing status', { approvals: [{ id: 'ap_x', kind: 'deploy_release' }] }],
    ['one bad row among valid rows', { approvals: [{ id: 'ap_ok', kind: 'k', status: 'pending' }, { id: 'ap_bad', kind: 'k' }] }],
    ['non-string status', { approvals: [{ id: 'ap_x', kind: 'k', status: 7 }] }],
  ];
  for (const [label, payload] of malformed) {
    const h = newHarnessWithApprovals({ responses: { [APPROVALS_PATH]: payload } });
    await bootOwner(h);
    h.fetchCalls.length = 0;
    await openOverviewAndWait(h);
    await switchSection(h, 'approvals');
    assert.equal(approvalCalls(h).length, 1, `${label}: one GET attempt`);
    const bad = markup(h);
    assert.ok(bad.includes('data-ops-approvals-unavailable="1"'), `${label}: unavailable section`);
    assert.ok(bad.includes('data-ops-ap-status-strip="unavailable"'), `${label}: status strip says unavailable`);
    assert.ok(bad.includes('data-ops-error="shape"') && bad.includes('ui/unexpected-shape'), `${label}: invalid contract mapped`);
    assert.ok(!bad.includes('data-ops-approval-row='), `${label}: no row rendered from a malformed payload`);
    assert.ok(!bad.includes('data-ops-ap-total=') && !bad.includes('approval row(s) reported'), `${label}: no total shown`);
    assert.ok(!bad.includes('No approvals reported') && !bad.includes('data-ops-approvals-empty='), `${label}: never shown as a real zero/empty`);
    assert.ok(!bad.includes('data-ops-ap-count="pending"'), `${label}: no pending count`);
    assert.ok(bad.includes('Approvals are unavailable') && bad.includes('No approval list is shown. Nothing is counted as zero or as “no approvals”.'), `${label}: honest unavailable copy`);
    assert.equal(h.api.getOpsUi().approvals.result.ok, false, `${label}: stored as failed result`);
    assert.equal(h.api.getOpsUi().approvals.loaded, true, `${label}: settled`);
    // Section-local: the Executive Overview stays cached and live.
    await switchSection(h, 'overview');
    assert.ok(markup(h).includes('data-ops-status="ready"') && markup(h).includes('6 of 6 sources available'), `${label}: overview unaffected by approvals shape failure`);
    assert.equal(opsCalls(h).length, 6, `${label}: overview not re-read when returning`);
  }
});

// ---------------------------------------------------------------------------
// 6. HTTP failures stay section-local
// ---------------------------------------------------------------------------
test('W891 VM: 403/404/503/500/network/timeout responses show the Approvals Center as Unavailable (never zero, never a stale list) while the overview stays live; Refresh recovers', async () => {
  const cases = [
    ['403', { status: 403, code: 'authz/route-not-wired' }, 'forbidden', '403'],
    ['404', { status: 404, code: 'route/not-found' }, 'missing', '404'],
    ['503', { status: 503, code: 'ops/down' }, 'unavailable', '503'],
    ['500', { status: 500, code: 'runtime/error' }, 'server', '500'],
    ['network', 'throw', 'network', ''],
    ['timeout', 'abort', 'timeout', ''],
  ];
  for (const [label, failure, kind, statusText] of cases) {
    const h = newHarnessWithApprovals({ fail: { [APPROVALS_PATH]: failure } });
    await bootOwner(h);
    h.fetchCalls.length = 0;
    await openOverviewAndWait(h);
    await switchSection(h, 'approvals');
    assert.equal(approvalCalls(h).length, 1, `${label}: exactly one attempt, no retry loop`);
    const html = markup(h);
    assert.ok(html.includes('data-ops-approvals-unavailable="1"'), `${label}: section unavailable`);
    assert.ok(html.includes('data-ops-ap-status-strip="unavailable"'), `${label}: status unavailable`);
    assert.ok(html.includes(`data-ops-error="${kind}"`), `${label}: error kind ${kind} mapped`);
    if (statusText) assert.ok(html.includes(`data-ops-status="${statusText}"`) && html.includes(`HTTP ${statusText}`), `${label}: HTTP status shown`);
    assert.ok(html.includes('Approvals are unavailable') && html.includes('No approval list is shown. Nothing is counted as zero or as “no approvals”.'));
    assert.ok(!html.includes('data-ops-approval-row='), `${label}: no rows`);
    assert.ok(!html.includes('No approvals reported') && !html.includes('data-ops-approvals-empty='), `${label}: never a fake empty/zero`);
    assert.ok(!html.includes('data-ops-ap-total=') && !html.includes('data-ops-ap-count="pending"'), `${label}: no counts`);
    assert.ok(html.includes('data-ops-ap-source="1"') && html.includes('Last attempt '), `${label}: source/freshness still stated`);
    // Refresh is enabled again for a manual retry; overview still open & cached.
    assert.ok(/<button[^>]*id="ops-refresh"[^>]*data-ops-refresh="1"/.test(html) && !/<button[^>]*id="ops-refresh"[^>]*disabled/.test(html), `${label}: Refresh enabled after failure`);
    assert.equal(h.api.getOpsUi().open, true);
    await switchSection(h, 'overview');
    const ov = markup(h);
    assert.ok(ov.includes('data-ops-status="ready"') && ov.includes('6 of 6 sources available'), `${label}: overview is not affected by the approvals failure`);
    assert.ok(ov.includes('data-ops-card="governance" data-ops-state="ok"'));
    assert.equal(opsCalls(h).length, 6, `${label}: switching back reads nothing`);
    assert.equal(approvalCalls(h).length, 1, `${label}: cached failure is kept until explicit Refresh`);
    // Explicit Refresh on the approvals section recovers with a real list.
    await switchSection(h, 'approvals');
    assert.equal(approvalCalls(h).length, 1, `${label}: returning to the failed section does not auto-retry`);
    h.setApprovals(approvalFixtures());
    clickView(h, { opsRefresh: '1' });
    await waitFor(() => approvalCalls(h).length === 2 && h.api.getOpsUi().approvals.loading === false && h.api.getOpsUi().approvals.loaded === true, `${label}: manual refresh recovered`);
    await tick();
    const recovered = markup(h);
    assert.ok(recovered.includes('data-ops-ap-status-strip="ready"'), `${label}: recovered status`);
    assert.ok(recovered.includes('data-ops-approval-row="ap_w891_pending_high"') && recovered.includes('6 approval row(s) reported'), `${label}: real rows shown after recovery`);
    assert.ok(!recovered.includes('data-ops-approvals-unavailable=') && !recovered.includes('data-ops-error='), `${label}: stale failure cleared`);
    assert.equal(opsCalls(h).length, 6, `${label}: approvals Refresh never re-reads the overview sources`);
    assert.equal(h.fetchCalls.filter((c) => c.method !== 'GET').length, 0, `${label}: GET only`);
  }
});

// ---------------------------------------------------------------------------
// 7. Request discipline / per-section cache / refresh current only
// ---------------------------------------------------------------------------
test('W891 VM: one approvals GET on first section open + explicit Refresh only; section switches and re-renders never re-read; Refresh refreshes the current section only; single-flight; failed refresh replaces stale rows', async () => {
  const h = newHarnessWithApprovals();
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOverviewAndWait(h);
  assert.equal(opsCalls(h).length, 6, 'open: six overview GETs');
  assert.equal(approvalCalls(h).length, 0, 'no approvals GET while only the overview was opened');
  // First open of the Approvals Center section: exactly +1 GET.
  clickView(h, { opsSection: 'approvals' });
  await waitFor(() => h.api.getOpsUi().approvals.loaded === true && h.api.getOpsUi().approvals.loading === false, 'approvals first open');
  assert.equal(approvalCalls(h).length, 1, 'section open: exactly one approvals GET');
  assert.equal(opsCalls(h).length, 6);
  // Idle ticks and unrelated re-renders never re-read anything.
  await tick(); await tick();
  h.api.renderHeader(); h.api.renderNav(); h.api.renderSidebarModel();
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'idle/re-render: no approvals re-read');
  assert.equal(opsCalls(h).length, 6, 'idle/re-render: no overview re-read');
  // Re-selecting the current section only refocuses: no request.
  clickView(h, { opsSection: 'approvals' });
  await tick();
  assert.equal(approvalCalls(h).length, 1);
  // Switch back to overview: cached, zero requests, real content still there.
  clickView(h, { opsSection: 'overview' });
  await waitFor(() => h.api.getOpsUi().section === 'overview', 'back on overview');
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'overview switch: no approvals re-read');
  assert.equal(opsCalls(h).length, 6, 'overview switch: overview cache reused (no re-read)');
  const ov = markup(h);
  assert.ok(ov.includes('data-ops-center="overview"') && ov.includes('data-ops-status="ready"') && ov.includes('6 of 6 sources available'));
  assert.ok(ov.includes('data-ops-card="health" data-ops-state="ok"') && ov.includes('data-ops-card="governance" data-ops-state="ok"'));
  assert.ok(/id="ops-section-overview"[^>]*aria-current="page"/.test(ov), 'overview section active again');
  // Switch to approvals again: cached, zero requests.
  clickView(h, { opsSection: 'approvals' });
  await waitFor(() => h.api.getOpsUi().section === 'approvals', 'back on approvals');
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'return to approvals: cache reused, no re-read');
  assert.ok(markup(h).includes('data-ops-approval-row="ap_w891_pending_high"'), 'cached approvals rows painted');
  // Explicit Refresh (approvals current) re-reads approvals only.
  clickView(h, { opsRefresh: '1' });
  await waitFor(() => approvalCalls(h).length === 2 && h.api.getOpsUi().approvals.loading === false && h.api.getOpsUi().approvals.loaded === true, 'approvals refresh');
  await tick();
  assert.equal(approvalCalls(h).length, 2, 'Refresh on approvals: exactly one more approvals GET');
  assert.equal(opsCalls(h).length, 6, 'Refresh on approvals does not re-read the six overview sources');
  // Single-flight: a Refresh + a direct loader call while one approvals read is in flight are ignored.
  let release;
  const deferred = new Promise((resolve) => { release = resolve; });
  h.failApprovals(() => deferred);
  clickView(h, { opsRefresh: '1' });
  await waitFor(() => approvalCalls(h).length === 3 && h.api.getOpsUi().approvals.loading === true, 'deferred approvals refresh in flight');
  clickView(h, { opsRefresh: '1' });
  const duplicate = h.api.loadOpsApprovals({ reason: 'duplicate-during-flight' });
  await duplicate;
  await tick();
  assert.equal(approvalCalls(h).length, 3, 'overlapping approvals refresh ignored (single flight)');
  release({ ok: true, status: 200, async text() { return JSON.stringify(approvalFixtures()); } });
  await waitFor(() => h.api.getOpsUi().approvals.loading === false && h.api.getOpsUi().approvals.loaded === true, 'deferred refresh settled');
  await tick();
  assert.equal(approvalCalls(h).length, 3, 'still one bounded round');
  assert.ok(markup(h).includes('data-ops-approval-row="ap_w891_pending_high"'));
  // Refresh on overview re-reads only the six overview sources and keeps the approvals cache.
  clickView(h, { opsSection: 'overview' });
  await waitFor(() => h.api.getOpsUi().section === 'overview', 'overview current');
  clickView(h, { opsRefresh: '1' });
  await waitFor(() => opsCalls(h).length === 12 && h.api.getOpsUi().loading === false && h.api.getOpsUi().loaded === true, 'overview refresh');
  await tick();
  assert.equal(opsCalls(h).length, 12, 'Refresh on overview: one more GET per overview source');
  assert.equal(approvalCalls(h).length, 3, 'Refresh on overview never re-reads approvals');
  // Back to approvals, then a failed Refresh replaces the previous live rows (no stale list).
  clickView(h, { opsSection: 'approvals' });
  await waitFor(() => h.api.getOpsUi().section === 'approvals', 'approvals current again');
  assert.equal(approvalCalls(h).length, 3);
  h.failApprovals({ status: 503, code: 'approvals/down' });
  clickView(h, { opsRefresh: '1' });
  await waitFor(() => approvalCalls(h).length === 4 && h.api.getOpsUi().approvals.loading === false && h.api.getOpsUi().approvals.loaded === true, 'failed approvals refresh');
  await tick();
  const failed = markup(h);
  assert.ok(failed.includes('data-ops-approvals-unavailable="1"') && failed.includes('data-ops-ap-status-strip="unavailable"'));
  assert.ok(!failed.includes('data-ops-approval-row='), 'failed refresh does not leave stale approval rows');
  assert.ok(!failed.includes('data-ops-approvals-empty=') && !failed.includes('No approvals reported'), 'failed refresh is not shown as zero/empty');
  assert.ok(!failed.includes('data-ops-ap-total=') && !failed.includes('approval row(s) reported'));
  // The overview cache is still intact after the approvals failure.
  clickView(h, { opsSection: 'overview' });
  await waitFor(() => h.api.getOpsUi().section === 'overview', 'overview after failed approvals refresh');
  assert.equal(opsCalls(h).length, 12, 'overview still cached');
  assert.ok(markup(h).includes('data-ops-status="ready"') && markup(h).includes('6 of 6 sources available'));
  // Closing drops both per-section caches; a fresh open starts on the overview and reads again.
  clickView(h, { opsClose: '1' });
  await waitFor(() => h.api.getOpsUi().open === false && markup(h).includes('CODE WORKSPACE'), 'closed via Back');
  assert.equal(h.api.getOpsUi().approvals.loaded, false, 'approvals cache cleared on close');
  assert.equal(h.api.getOpsUi().approvals.result, null);
  assert.deepEqual(Object.keys(h.api.getOpsUi().results), [], 'overview cache cleared on close');
  assert.equal(h.api.getOpsUi().section, 'overview', 'a closed overlay forgets the last section');
  assert.equal(approvalCalls(h).length, 4);
  await openOverviewAndWait(h);
  assert.equal(opsCalls(h).length, 18, 'fresh open: one bounded overview round again');
  assert.equal(approvalCalls(h).length, 4, 'fresh open still starts on overview with no approvals read');
  h.setApprovals(approvalFixtures());
  clickView(h, { opsSection: 'approvals' });
  await waitFor(() => approvalCalls(h).length === 5 && h.api.getOpsUi().approvals.loading === false && h.api.getOpsUi().approvals.loaded === true, 'fresh open approvals read');
  assert.ok(markup(h).includes('data-ops-ap-status-strip="ready"'), 'fresh open re-read replaced the old failure');
});

// ---------------------------------------------------------------------------
// 8. Hostile strings, redaction, RTL/Arabic
// ---------------------------------------------------------------------------
test('W891 VM: hostile approval strings are escaped on every field and free text is redacted; Arabic RTL labels/dir apply and switch without any new request', async () => {
  const hostile = {
    approvals: [
      {
        id: 'ap_w891_<img src=x onerror=alert(1)>', kind: 'deploy"><script>alert(2)</script>', scope: 'proj<img src=x onerror=alert(3)>', scope_id: 'p1"><iframe>',
        status: '<svg onload=alert(4)>', requested_by: '<b onmouseover=alert(5)>agent</b>', workspaceId: 'w1<img src=x onerror=alert(6)>',
        operationDetail: 'Deploy with api_key=supersecretvalue123 and Authorization: Bearer abcdef123456 for alice@example.com <img src=x onerror=alert(7)>',
        impact: '<script>alert(8)</script> impact', reason: '"><img src=x onerror=alert(9)>', highImpact: true,
        environment: '<svg onload=alert(10)> staging', cost: '<img src=x onerror=alert(11)>', alternatives: '<iframe src=javascript:alert(12)>', rollback: '<script>alert(13)</script>',
        payload_hash: '<img src=x onerror=alert(14)>', goalId: '<svg onload=alert(15)>', stepId: '"><img src=x onerror=alert(16)>', scheduleId: '<b onmouseover=alert(17)>s</b>',
        revision: '<img src=x onerror=alert(18)>', criterionHash: '<script>alert(19)</script>', contextRecorded: true,
        canDecide: true, decided_by: '<img src=x onerror=alert(20)>', decided_at: '2026-12-26T12:00:00.000Z',
        expires_at: '2026-12-26T13:00:00.000Z', binding: {},
      },
      {
        id: 'ap_w891_second', kind: 'project_export', scope: 'project', scope_id: 'p1', status: 'approved', requested_by: 'agent-beta',
        operationDetail: 'Export archive', payload_hash: DIGEST_A, expires_at: '2026-12-26T13:00:00.000Z', decided_by: 'owner',
      },
      {
        id: 'ap_w891_third_pending', kind: 'tool.call', scope: 'project', scope_id: 'p1', status: 'pending', requested_by: 'agent-gamma',
        operationDetail: 'Call a synthetic tool', payload_hash: DIGEST_B, expires_at: '2026-12-26T13:00:00.000Z', highImpact: false,
      },
    ],
  };
  const h = newHarnessWithApprovals({ responses: { [APPROVALS_PATH]: hostile } });
  await bootOwner(h);
  // Arabic locale through the existing shell switch; it must not create an approvals request.
  h.api.applyLocale('ar', { persist: false, rerender: false });
  h.api.renderSidebarModel();
  await tick();
  assert.equal(h.api.currentLocale(), 'ar');
  assert.equal(h.api.getOpsUi().approvals.requestSeq, 0);
  assert.equal(approvalCalls(h).length, 0);
  h.fetchCalls.length = 0;
  await openOverviewAndWait(h);
  assert.equal(approvalCalls(h).length, 0);
  const ovAr = markup(h);
  assert.ok(ovAr.includes('data-ops-center="overview" lang="ar" dir="rtl"'), 'overview root still RTL in Arabic');
  assert.ok(ovAr.includes('>النظرة التنفيذية</span>') && ovAr.includes('>مركز الموافقات</span>'), 'Arabic section labels in the internal nav');
  assert.ok(ovAr.includes('aria-label="أقسام مركز العمليات"'));
  await switchSection(h, 'approvals');
  assert.equal(approvalCalls(h).length, 1, 'one approvals GET in Arabic');
  const ar = markup(h);
  assert.ok(ar.includes('data-ops-center="approvals" lang="ar" dir="rtl"'), 'RTL root on the Approvals Center');
  assert.ok(ar.includes('<h2 id="ops-center-title" tabindex="-1">مركز الموافقات</h2>'), 'Arabic title');
  assert.ok(ar.includes('مركز العمليات · مركز الموافقات'), 'Arabic kicker');
  assert.ok(ar.includes('للقراءة فقط'), 'Arabic read-only copy');
  assert.ok(ar.includes('>تحديث</button>'), 'Arabic Refresh label');
  assert.ok(ar.includes('قيد الانتظار'), 'Arabic pending pill label');
  assert.ok(ar.includes('معتمد'), 'Arabic approved pill label');
  assert.ok(ar.includes('أثر عالٍ'), 'Arabic high-impact label');
  assert.ok(ar.includes('عنوان القرار') && ar.includes('الجهة الطالبة') && ar.includes('مساحة العمل') && ar.includes('هدف النطاق') && ar.includes('الإجراء المطلوب'), 'Arabic fact labels');
  assert.ok(ar.includes('المخاطر') && ar.includes('الأثر') && ar.includes('السبب') && ar.includes('الدليل') && ar.includes('الانتهاء') && ar.includes('الحالة'), 'Arabic risk/impact/reason/evidence/expiry/state labels');
  assert.ok(ar.includes('المصدر والنطاق والحداثة') && ar.includes('حدود هذا القسم'), 'Arabic source + boundaries headings');
  assert.ok(ar.includes('لا توجد موافقات مُبلّغة') === false, 'no empty copy while rows exist');
  // Every hostile raw payload is absent; escaped text is present (or redacted before escaping).
  for (const raw of ['<img src=x', '<script>alert(', '<svg onload=', '<b onmouseover=', '<iframe src=javascript:', '<img src=x onerror=alert(2)>']) {
    assert.ok(!ar.includes(raw), `raw hostile payload absent: ${raw}`);
  }
  assert.ok(ar.includes('&lt;img src=x onerror=alert(7)&gt;'), 'operationDetail escaped');
  assert.ok(ar.includes('&lt;script&gt;alert(8)&lt;/script&gt; impact'), 'impact escaped');
  assert.ok(ar.includes('&lt;svg onload=alert(10)&gt; staging'), 'environment escaped');
  assert.ok(ar.includes('&lt;svg onload=alert(4)&gt;'), 'unknown status escaped in pill + summary + note');
  assert.ok(ar.includes('&lt;b onmouseover=alert(5)&gt;agent&lt;/b&gt;'), 'requester escaped (or redacted)');
  assert.ok(ar.includes('&lt;img src=x onerror=alert(6)&gt;'), 'workspace escaped');
  // Secrets/free text were redacted before escaping: no raw secret, no raw email.
  assert.ok(!ar.includes('supersecretvalue123'), 'api_key value not rendered');
  assert.ok(!ar.includes('abcdef123456'), 'bearer token not rendered');
  assert.ok(!ar.includes('alice@example.com'), 'email not rendered');
  assert.ok(ar.includes('api_key=[redacted]'), 'api_key redacted');
  assert.ok(ar.includes('authorization: [redacted credential]'), 'authorization header redacted');
  assert.ok(ar.includes('[redacted email]'), 'email redacted');
  // No second request for any of this: locale switch while the approvals section is open repaints only.
  h.api.applyLocale('en', { persist: false });
  await tick();
  assert.equal(approvalCalls(h).length, 1, 'locale switch while on approvals repaints without a read');
  const en = markup(h);
  assert.ok(en.includes('data-ops-center="approvals"') && !en.includes('lang="ar"'), 'back to English root');
  assert.ok(en.includes('>Approvals Center</h2>') && en.includes('>Executive Overview</span>'));
  assert.ok(en.includes('Pending</span>') && en.includes('Approved</span>'));
  assert.ok(en.includes('No approvals reported') === false);
  // Raw payloads are still absent in English.
  for (const raw of ['<img src=x', '<script>alert(', '<svg onload=', '<iframe src=javascript:']) assert.ok(!en.includes(raw), `raw hostile payload absent (en): ${raw}`);
  // Also verify the raw HTML source never contains inline event handlers from payloads.
  assert.ok(!/\son(?:error|load|mouseover|click)=/.test(ar.replace(/&lt;[^&]*&gt;/g, '')), 'no injected inline event handler');
  // No cross-account data: the only approvals data source used is the owner-session GET.
  assert.equal(approvalCalls(h).length, 1);
  assert.equal(h.fetchCalls.filter((c) => c.method !== 'GET').length, 0);
});

// ---------------------------------------------------------------------------
// 9. W886 chrome / status / close / auth reset semantics with sections
// ---------------------------------------------------------------------------
test('W886/W891 VM: switching sections never loses overlay/chrome; closing from approvals restores the underlying view; account settings and auth reset drop both caches and late approvals responses', async () => {
  for (const locale of ['en', 'ar']) {
    const h = newHarnessWithApprovals();
    await bootOwner(h);
    if (locale === 'ar') { h.api.applyLocale('ar', { persist: false, rerender: true }); await tick(); }
    const viewEl = h.getElement('#v3-view');
    const composer = h.getElement('#v3-composer-wrap');
    const status = h.getElement('#v3-route-status');
    if (!status) { const el = h.document.createElement('div'); el.id = 'v3-route-status'; el.setAttribute('role', 'status'); }
    const routeStatus = h.getElement('#v3-route-status');
    h.api.updateRouteStatus();
    const bootStatus = routeStatus.textContent;
    assert.equal(composer.hidden, false);
    assert.ok(viewEl.className.includes('experience-view'));
    h.fetchCalls.length = 0;
    await openOverviewAndWait(h);
    assert.equal(composer.hidden, true, `${locale}: overlay hides the composer`);
    assert.equal(viewEl.className, 'view ops-center-view');
    const headerTitle = locale === 'ar' ? 'مركز العمليات' : 'Operations Center';
    assert.equal(h.getElement('#v3-view-title').textContent, headerTitle);
    const overviewSubtitle = locale === 'ar' ? 'النظرة التنفيذية — للقراءة فقط' : 'Executive Overview — read-only';
    assert.equal(h.getElement('#v3-view-subtitle').textContent, overviewSubtitle);
    // Switch to approvals: overlay stays open, chrome stays, header subtitle follows the section.
    await switchSection(h, 'approvals');
    assert.equal(h.api.getOpsUi().open, true, `${locale}: switching section keeps the overlay open`);
    assert.equal(composer.hidden, true);
    assert.equal(viewEl.className, 'view ops-center-view');
    assert.equal(h.getElement('#v3-view-title').textContent, headerTitle);
    assert.equal(h.getElement('#v3-view-subtitle').textContent, locale === 'ar' ? 'مركز الموافقات — للقراءة فقط' : 'Approvals Center — read-only', `${locale}: header subtitle follows the section`);
    assert.ok(routeStatus.textContent.includes(locale === 'ar' ? 'قسم مركز الموافقات' : 'Approvals Center section'), `${locale}: status announces the section`);
    assert.equal(opsCalls(h).length, 6);
    assert.equal(approvalCalls(h).length, 1);
    // Switch back: still open, cache, subtitle back, no reads.
    clickView(h, { opsSection: 'overview' });
    await waitFor(() => h.api.getOpsUi().section === 'overview', `${locale}: back to overview section`);
    await tick();
    assert.equal(h.api.getOpsUi().open, true);
    assert.equal(composer.hidden, true);
    assert.equal(viewEl.className, 'view ops-center-view');
    assert.equal(h.getElement('#v3-view-subtitle').textContent, overviewSubtitle);
    assert.ok(markup(h).includes('data-ops-center="overview"') && markup(h).includes('data-ops-status="ready"'));
    assert.equal(opsCalls(h).length, 6, `${locale}: returning to overview reads nothing`);
    assert.equal(approvalCalls(h).length, 1, `${locale}: returning to overview reads no approvals`);
    // Go to approvals, then Back: underlying Code view, composer, class and status restored; no Ops/approvals read.
    await switchSection(h, 'approvals');
    clickView(h, { opsClose: '1' });
    await waitFor(() => h.api.getOpsUi().open === false && composer.hidden === false && markup(h).includes('CODE WORKSPACE'), `${locale}: Back from approvals restores Code`);
    await tick();
    assert.equal(viewEl.className, 'view experience-view', `${locale}: underlying view class restored`);
    assert.equal(routeStatus.textContent, bootStatus, `${locale}: route status restored`);
    assert.equal(approvalCalls(h).length, 1, `${locale}: Back does not re-read approvals`);
    assert.equal(opsCalls(h).length, 6, `${locale}: Back does not re-read the overview`);
    assert.equal(h.api.getOpsUi().section, 'overview', `${locale}: section resets on close`);
    assert.equal(h.api.getOpsUi().approvals.loaded, false);
    assert.equal(h.api.getOpsUi().approvals.result, null);
    // Second round: same-route destination close from the approvals section.
    await openOverviewAndWait(h);
    assert.equal(opsCalls(h).length, 12);
    await switchSection(h, 'approvals');
    assert.equal(approvalCalls(h).length, 2);
    const beforePromptReads = h.fetchCalls.filter((c) => { try { return new URL(c.path, 'http://127.0.0.1:3995').pathname === '/api/v1/prompts'; } catch { return false; } }).length;
    await h.api.setView('code');
    await tick();
    assert.equal(h.api.getOpsUi().open, false, `${locale}: same-route destination closes the overlay from approvals`);
    assert.equal(composer.hidden, false);
    assert.equal(viewEl.className, 'view experience-view');
    assert.equal(routeStatus.textContent, bootStatus);
    assert.equal(h.api.getOpsUi().approvals.loaded, false, `${locale}: same-route close drops approvals cache`);
    assert.equal(approvalCalls(h).length, 2, `${locale}: same-route close re-reads no approvals`);
    assert.equal(opsCalls(h).length, 12, `${locale}: same-route close re-reads no overview sources`);
    const afterPromptReads = h.fetchCalls.filter((c) => { try { return new URL(c.path, 'http://127.0.0.1:3995').pathname === '/api/v1/prompts'; } catch { return false; } }).length;
    assert.equal(afterPromptReads - beforePromptReads, 1, `${locale}: underlying Code view read exactly once`);
    // Third round: Account settings takes over from the approvals section.
    await openOverviewAndWait(h);
    await switchSection(h, 'approvals');
    const approvalsBeforeSettings = approvalCalls(h).length;
    await h.api.openAccountSettings();
    await tick();
    assert.equal(h.api.getOpsUi().open, false, `${locale}: Account settings closes the overlay`);
    assert.equal(viewEl.className.includes('ops-center-view'), false, `${locale}: stale ops-center-view class removed`);
    assert.equal(h.api.getOpsUi().approvals.loaded, false, `${locale}: Account settings drops the approvals cache`);
    assert.equal(h.api.getOpsUi().approvals.result, null);
    assert.equal(approvalCalls(h).length, approvalsBeforeSettings, `${locale}: Account settings never re-reads approvals`);
  }

  // Auth reset while an approvals Refresh is in flight: everything is dropped and the late response cannot paint.
  const h = newHarnessWithApprovals();
  await bootOwner(h);
  await openOverviewAndWait(h);
  await switchSection(h, 'approvals');
  assert.equal(Object.keys(h.api.getOpsUi().results).length, 6);
  assert.equal(h.api.getOpsUi().approvals.loaded, true);
  let release;
  const deferred = new Promise((resolve) => { release = resolve; });
  h.failApprovals(() => deferred);
  clickView(h, { opsRefresh: '1' });
  await waitFor(() => approvalCalls(h).length === 2 && h.api.getOpsUi().approvals.loading === true, 'approvals refresh in flight before reset');
  const approvalsSeqBefore = h.api.getOpsUi().approvals.requestSeq;
  const overviewSeqBefore = h.api.getOpsUi().requestSeq;
  h.api.finishSignedOut({ reason: 'session-ended', notice: { kind: 'error', text: 'synthetic session end' } });
  await tick();
  const ui = h.api.getOpsUi();
  assert.equal(ui.open, false, 'auth reset closes the overlay from approvals');
  assert.equal(ui.section, 'overview', 'auth reset forgets the section');
  assert.equal(ui.approvals.loaded, false, 'auth reset clears approvals loading/loaded');
  assert.equal(ui.approvals.loading, false);
  assert.equal(ui.approvals.result, null, 'auth reset drops buffered approvals rows');
  assert.ok(ui.approvals.requestSeq > approvalsSeqBefore, 'in-flight approvals sequence invalidated');
  assert.ok(ui.requestSeq > overviewSeqBefore);
  assert.deepEqual(Object.keys(ui.results), [], 'auth reset drops overview results too');
  assert.equal(h.getElement('#v3-view').className, 'view', 'stale ops-center-view class removed by auth reset');
  assert.ok(!markup(h).includes('data-ops-center'), 'no Operations Center markup remains after auth reset');
  const landingHtml = markup(h);
  assert.ok(landingHtml.length > 0 && /data-auth-action/.test(landingHtml), 'auth landing rendered');
  release({ ok: true, status: 200, async text() { return JSON.stringify(approvalFixtures()); } });
  await waitFor(() => h.api.getOpsUi().approvals.loading === false, 'late approvals response processed');
  await tick();
  assert.equal(h.api.getOpsUi().open, false, 'late approvals response does not reopen the overlay');
  assert.equal(h.api.getOpsUi().approvals.result, null, 'late approvals response is dropped');
  assert.equal(h.api.getOpsUi().approvals.loaded, false, 'late approvals response does not mark loaded');
  assert.equal(markup(h), landingHtml, 'late approvals response did not touch the auth landing');
  assert.equal(approvalCalls(h).length, 2, 'reset/late response issued no new approvals GET');
  // No global leaks of the new section helpers.
  for (const name of ['opsCenterOpenSection', 'loadOpsApprovals', 'paintOpsApprovals', 'opsApprovalsReset']) {
    assert.equal(h.window[name], undefined, `${name} stays module-local (no window global)`);
  }
});

// ---------------------------------------------------------------------------
// 10. Drill-down to the existing Approvals inbox
// ---------------------------------------------------------------------------
test('W891 VM: the Approvals Center only links into the existing Approvals inbox; the inbox performs the load and nothing is approved/rejected from the overlay', async () => {
  // Section-level drill: existing Approvals view opens, overlay closes, only GETs happened.
  const h = newHarnessWithApprovals();
  await bootOwner(h);
  h.fetchCalls.length = 0;
  await openOverviewAndWait(h);
  await switchSection(h, 'approvals');
  const before = approvalCalls(h).length;
  clickView(h, { opsDrill: 'approvals', opsApprovalRef: null });
  await waitFor(() => h.api.getNav().route.view === 'approvals' && h.api.getOpsUi().open === false, 'drilled into the existing Approvals inbox');
  await tick();
  assert.equal(h.api.getOpsUi().open, false, 'overlay closes when the inbox takes over');
  assert.equal(h.api.getNav().route.view, 'approvals');
  assert.equal(h.api.getOpsUi().approvals.loaded, false, 'overlay cache cleared by the navigation');
  assert.ok(markup(h).includes('data-v3-approvals-view="1"'), 'existing Approvals panel rendered');
  assert.ok(approvalCalls(h).length > before, 'existing inbox performs its own authoritative read');
  for (const call of approvalCalls(h)) assert.equal(call.method, 'GET');
  assert.deepEqual(h.fetchCalls.filter((c) => c.method !== 'GET'), [], 'drill emitted no state-changing request');
  assert.equal(h.api.state.view, 'approvals');
  assert.equal(h.api.getNav().route.experience, 'code');

  // Row-scoped drift: "Review in Approvals inbox" opens the existing read-only detail view for that row when loaded.
  const h2 = newHarnessWithApprovals();
  await bootOwner(h2);
  h2.fetchCalls.length = 0;
  await openOverviewAndWait(h2);
  await switchSection(h2, 'approvals');
  const ref = 'ap_w891_pending_high';
  assert.ok(markup(h2).includes(`data-ops-approval-ref="${ref}"`));
  clickView(h2, { opsDrill: 'approvals', opsApprovalRef: ref });
  await waitFor(() => h2.api.getNav().route.view === 'approvals' && h2.api.getOpsUi().open === false, 'row drill navigated to the inbox');
  await waitFor(() => h2.api.state.approvalsDetailId === ref, 'existing approval detail opened for the row');
  await tick();
  assert.ok(markup(h2).includes('data-v3-approvals-view="1"'));
  assert.equal(h2.api.state.approvalsLoaded, true);
  assert.equal(h2.api.state.approvalsDetailId, ref, 'existing detail view addressed by the row id');
  assert.equal(h2.api.state.approvalsConfirm, null, 'no decision confirmation state is set');
  assert.equal(h2.api.state.approvalsBusy, null);
  assert.deepEqual(h2.fetchCalls.filter((c) => c.method !== 'GET'), [], 'opening the existing detail emits no POST/PATCH/DELETE');
  for (const call of approvalCalls(h2)) assert.equal(call.method, 'GET');
});
