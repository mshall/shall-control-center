// V6.4 O01 — offline outbox browser-client VM test.
//
// Loads the REAL apps/local-runtime/src/v3-client.js source (imports stripped,
// real route/sidebar/discover/update/logo modules injected) against a DOM shim
// and a mocked fetch boundary. No browser/Playwright dependency.
//
// Proves: the sidebar indicator (pending/failed/conflict counts, offline/paused
// /reconnecting states), conflict action buttons + escaping, the composer's
// network-failure fallback reusing the SAME commandId (no duplicate enqueue),
// unchanged non-network error handling, and offline/online pause-resume-flush.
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

const BLANK_COUNTS = Object.freeze({ pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0, total: 0 });
function outboxGetPayload(overrides = {}) {
  return {
    entries: [], counts: { ...BLANK_COUNTS }, total: 0, conflicts: [],
    gate: { paused: false, reason: null, pausedAt: null, resumedAt: null, updatedAt: null },
    paused: false, ...overrides,
  };
}

function createOutboxHarness() {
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
      remove() { if (id) elements.delete(`#${id}`); },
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
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) { this._attrs[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
    getAttribute(name) { if (name.startsWith('data-')) { const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()); if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel]; } return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null, visibilityState: 'visible',
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const history = { pushState() {}, replaceState() {}, back() {}, forward() {} };

  const fetchCalls = [];
  const server = {
    promptMode: 'success', // 'success' | 'network-error' | 'http-400'
    outboxGet: outboxGetPayload(),
    outboxEnqueueNetworkError: false,
    outboxEnqueueDuplicate: false,
    outboxFlushStopped: 'idle',
    outboxFlushProcessed: 1,
    pauseReason: 'offline',
    pauseGateResponse: null,
    promptResponseStatus: 201,
  };
  function jsonResponse(payload, status = 200) {
    const text = JSON.stringify(payload);
    return {
      ok: status >= 200 && status < 300, status,
      headers: { get() { return null; } },
      async text() { return text; }, async json() { return payload; },
    };
  }
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String(opts.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof opts.body === 'string' && opts.body) { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const call = { raw, pathname: u.pathname, search: u.search, method, body: parsedBody, params: Object.fromEntries(u.searchParams) };
    fetchCalls.push(call);

    if (u.pathname === '/api/v1/prompts' && method === 'POST') {
      if (server.promptMode === 'network-error') throw new TypeError('fetch failed');
      if (server.promptMode === 'http-400') return jsonResponse({ error: 'validation failed', code: 'prompt/invalid' }, 400);
      return jsonResponse({ id: 'pr1', position: 1, conversationId: 'c1', status: 'queued' }, 201);
    }
    if (u.pathname === '/api/v1/outbox' && method === 'GET') {
      if (server.outboxGet === 'network-error') throw new TypeError('fetch failed');
      return jsonResponse(server.outboxGet || outboxGetPayload());
    }
    if (u.pathname === '/api/v1/outbox' && method === 'POST') {
      if (server.outboxEnqueueNetworkError) throw new TypeError('fetch failed');
      return jsonResponse({
        entry: { commandId: parsedBody?.commandId, kind: parsedBody?.kind, scopeType: parsedBody?.scopeType, scopeId: parsedBody?.scopeId, state: 'pending', attempts: 0, maxAttempts: 5 },
        duplicate: Boolean(server.outboxEnqueueDuplicate),
      }, server.outboxEnqueueDuplicate ? 200 : 201);
    }
    if (u.pathname === '/api/v1/outbox/flush' && method === 'POST') {
      return jsonResponse({
        processed: server.outboxFlushProcessed, stopped: server.outboxFlushStopped, results: [], counts: BLANK_COUNTS,
        gate: server.outboxGet?.gate || { paused: false, reason: null },
      });
    }
    if (u.pathname === '/api/v1/outbox/pause' && method === 'POST') {
      return jsonResponse(server.pauseGateResponse || { gate: { paused: true, reason: server.pauseReason, pausedAt: '2026-12-22T00:00:00.000Z' } });
    }
    if (u.pathname === '/api/v1/outbox/resume' && method === 'POST') {
      return jsonResponse({ resumed: true, gate: { paused: false, reason: null } });
    }
    if (/^\/api\/v1\/outbox\/[^/]+\/resolve$/.test(u.pathname) && method === 'POST') {
      return jsonResponse({ entry: { commandId: decodeURIComponent(u.pathname.split('/')[4]), state: parsedBody?.action === 'retry' ? 'pending' : parsedBody?.action === 'accept_remote' ? 'acked' : 'failed' }, resolved: parsedBody?.action });
    }
    if (u.pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: [] });
    if (u.pathname === '/api/v1/projects') return jsonResponse({ projects: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const navigator = { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'], onLine: true };
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator,
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    crypto: { randomUUID: () => `w123-uuid-${++uuidSeq}` },
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  let uuidSeq = 0;
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'outboxUiState', 'outboxStatus', 'outboxIndicatorHtml', 'renderOutboxIndicator',
    'outboxEntryRowHtml', 'outboxEntryActionsHtml', 'outboxModalHtml', 'renderOutboxModal', 'openOutboxPanel',
    'outboxRefresh', 'outboxSetGate', 'outboxFlushNow', 'outboxResolve', 'outboxHandleOffline', 'outboxHandleOnline',
    'ensureOutboxUi', 'sendPrompt', 'isOutboxNetworkError', 'outboxIsOffline', 'OUTBOX_API',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__outbox = { ${exportNames.join(', ')},
  setOutboxRoute: (opts = {}) => {
    nav = { route: { workspaceId: 'w1', projectId: opts.projectId === undefined ? 'p1' : opts.projectId, conversationId: null, folderId: null, view: opts.view || 'chat', experience: 'professional' } };
    state.projects = [{ id: 'p1', name: 'Demo project', workspaceId: 'w1' }];
  },
  setOutboxElement: (selector, props = {}) => {
    const el = document.querySelector(selector);
    Object.assign(el, props);
    return el;
  },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__outbox;
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  api.state.auth.phase = 'local';
  api.setOutboxRoute();
  return {
    context, api, document, elements, server, localStorage, navigator, windowListeners, fetchCalls,
    getElement: (selector) => elements.get(selector) || null,
    resetCalls() { fetchCalls.length = 0; },
    callsTo(pathname, method) { return fetchCalls.filter((call) => call.pathname === pathname && (!method || call.method === method)); },
  };
}

// ---------------------------------------------------------------------------
// Static wiring contract
// ---------------------------------------------------------------------------
test('V6.4 outbox UI static: client wires only the /api/v1/outbox family, no payload display, and the offline indicator has theme-only CSS', () => {
  for (const needle of [
    "const OUTBOX_API = '/api/v1/outbox'",
    'function outboxUiState()', 'function outboxStatus(o)', 'function outboxIndicatorHtml(o)',
    'function renderOutboxIndicator()', 'function outboxEntryRowHtml(entry)', 'function outboxModalHtml(o)',
    'function outboxFlushNow()', 'function outboxResolve(commandId, action)', 'function outboxSetGate(action)',
    'function outboxHandleOffline()', 'function outboxHandleOnline()', 'function ensureOutboxUi()',
    "window.addEventListener('online'", "window.addEventListener('offline'",
    "data-outbox-act=\"flush\"", 'data-outbox-resolve=', 'data-outbox-command=',
    'Retry delivery now', 'Pause outbox', 'Resume outbox', 'Accept server version',
    'pending ${', 'conflict', 'failed',
    'if (isOutboxNetworkError(error) && payload && commandId)',
    "kind: 'prompt.create', scopeType: 'project', scopeId: payload.projectId, payload,",
    "ensureOutboxUi();",
  ]) assert.ok(SOURCE.includes(needle), `client wiring includes: ${needle}`);
  assert.ok(SOURCE.includes("const created = await post('/api/v1/prompts', payload);"), 'the normal online composer send path is preserved');
  assert.equal(SOURCE.includes("kind: 'prompt.cancel'"), false, 'the client queues only prompt.create');
  assert.ok(SOURCE.includes('outboxUiState().counts') === false, 'no invented count field');
  // The modal never renders payload text or a bearer/session value.
  const modalSource = SOURCE.slice(SOURCE.indexOf('function outboxModalHtml(o)'), SOURCE.indexOf('function renderOutboxModal()'));
  assert.equal(modalSource.includes('.payload'), false, 'the outbox modal never reads entry.payload');
  assert.equal(modalSource.includes('localStorage'), false, 'the modal does not read browser credential storage');

  for (const sel of ['.outbox-indicator', '.outbox-indicator-dot', '.outbox-indicator-counts', '.outbox-row', '.outbox-conflict-message', '.outbox-actions']) {
    assert.ok(CSS.includes(sel), `stylesheet ships ${sel}`);
  }
  const tail = CSS.slice(CSS.indexOf('offline outbox indicator + reconnect'));
  assert.ok(tail.length > 500 && tail.includes('var(--'), 'outbox CSS is present and uses theme tokens');
  assert.equal(/#[0-9a-fA-F]{3,8}/.test(tail), false, 'outbox CSS uses no fixed colours');
  assert.equal(tail.includes('url('), false, 'no external assets');
});

// ---------------------------------------------------------------------------
// Indicator rendering
// ---------------------------------------------------------------------------
test('V6.4 outbox UI VM: sidebar indicator shows offline / reconnecting / paused / conflict / failed counts and opens the panel', async () => {
  const h = createOutboxHarness();
  const o = h.api.outboxUiState();
  o.counts = { pending: 2, inflight: 1, acked: 4, failed: 1, conflict: 2, total: 10 };
  o.gate = { paused: false, reason: null };
  o.reachable = true;

  h.api.renderOutboxIndicator();
  const indicator = h.getElement('#v3-outbox-indicator');
  assert.ok(indicator, 'indicator element was created by ensureOutboxUi / renderOutboxIndicator');
  assert.equal(indicator.dataset.state, 'reconnecting');
  assert.ok(indicator.innerHTML.includes('Reconnecting'));
  assert.ok(indicator.innerHTML.includes('3 pending'));
  assert.ok(indicator.innerHTML.includes('1 failed'));
  assert.ok(indicator.innerHTML.includes('2 conflict'));
  assert.ok(indicator.getAttribute('aria-label').includes('Offline outbox'));

  h.api.state.outbox.gate = { paused: true, reason: 'session_expired', pausedAt: '2026-12-22T00:00:00.000Z' };
  h.api.renderOutboxIndicator();
  assert.equal(indicator.dataset.state, 'paused');
  assert.ok(indicator.innerHTML.includes('Paused (session_expired)'));

  h.api.state.outbox.gate = { paused: false };
  h.api.state.outbox.counts = { ...BLANK_COUNTS, conflict: 1 };
  h.api.renderOutboxIndicator();
  assert.equal(indicator.dataset.state, 'conflict');
  assert.ok(indicator.innerHTML.includes('Conflicts'));

  h.navigator.onLine = false;
  h.api.renderOutboxIndicator();
  assert.equal(indicator.dataset.state, 'offline');
  assert.ok(indicator.innerHTML.includes('Offline'));
  h.navigator.onLine = true;

  // ensureOutboxUi is idempotent: one indicator, bound online/offline listeners, initial refresh.
  h.api.ensureOutboxUi();
  h.api.ensureOutboxUi();
  assert.equal(h.callsTo('/api/v1/outbox', 'GET').length >= 1, true);
  const onlineBefore = (h.windowListeners.get('online') || []).length;
  const offlineBefore = (h.windowListeners.get('offline') || []).length;
  assert.equal(onlineBefore, 1, 'exactly one online listener');
  assert.equal(offlineBefore, 1, 'exactly one offline listener');

  // Let the initial refresh settle before changing the server fixture.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  // Opening the panel renders an accessible dialog with pause and retry controls.
  h.server.outboxGet = outboxGetPayload({
    counts: { ...BLANK_COUNTS, pending: 1, conflict: 1, total: 2 },
    entries: [
      { commandId: 'cmd-conflict', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1', state: 'conflict', attempts: 1, maxAttempts: 5, conflict: { code: 'command_conflict', message: 'Server already has a different request.', resolutionOptions: ['retry', 'discard', 'accept_remote'] } },
      { commandId: 'cmd-pending', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1', state: 'pending', attempts: 0, maxAttempts: 5 },
    ],
    conflicts: [],
    gate: { paused: false, reason: null },
  });
  h.api.openOutboxPanel();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.api.outboxUiState().open, true);
  const box = h.getElement('#v3-modal-box');
  assert.ok(box.innerHTML.includes('Offline outbox'));
  assert.ok(box.innerHTML.includes('Retry delivery now'));
  assert.ok(box.innerHTML.includes('Pause outbox'));
  assert.ok(box.innerHTML.includes('data-outbox-resolve="accept_remote"'));
  assert.ok(box.innerHTML.includes('data-outbox-resolve="retry"'));
  assert.ok(box.innerHTML.includes('data-outbox-resolve="discard"'));
  assert.ok(box.innerHTML.includes('Server already has a different request.'));
  assert.ok(box.innerHTML.includes('cmd-conflict'));
  assert.equal(box.innerHTML.includes('payloadText'), false);
});

test('V6.4 outbox UI VM: conflict rows offer state-appropriate resolution buttons and escape all attacker-controlled text', () => {
  const h = createOutboxHarness();
  const conflictHtml = h.api.outboxEntryRowHtml({
    commandId: 'cmd"><img src=x onerror=alert(1)>', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1',
    state: 'conflict', attempts: 1, maxAttempts: 5,
    conflict: { code: 'command_conflict', message: '<script>alert(1)</script>', resolutionOptions: ['retry', 'discard', 'accept_remote'] },
  });
  assert.ok(conflictHtml.includes('data-outbox-resolve="retry"'));
  assert.ok(conflictHtml.includes('data-outbox-resolve="discard"'));
  assert.ok(conflictHtml.includes('data-outbox-resolve="accept_remote"'));
  assert.equal(conflictHtml.includes('<script>alert(1)</script>'), false, 'conflict message is escaped');
  assert.equal(conflictHtml.includes('<img src=x'), false, 'commandId is escaped');
  assert.ok(conflictHtml.includes('&lt;script&gt;'));

  const failedHtml = h.api.outboxEntryRowHtml({ commandId: 'cmd-fail', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1', state: 'failed', attempts: 2, maxAttempts: 2, lastErrorCode: 'model/not-found', conflict: null });
  assert.ok(failedHtml.includes('data-outbox-resolve="retry"'));
  assert.ok(failedHtml.includes('data-outbox-resolve="discard"'));
  assert.equal(failedHtml.includes('accept_remote'), false, 'failed entries do not offer accept_remote');
  assert.ok(failedHtml.includes('model/not-found'));

  const pendingHtml = h.api.outboxEntryRowHtml({ commandId: 'cmd-pending', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1', state: 'pending', attempts: 0, maxAttempts: 5 });
  assert.equal(pendingHtml.includes('data-outbox-resolve'), false, 'pending entries offer no resolution action');

  const modal = h.api.outboxModalHtml({
    entries: [{ commandId: 'cmd-pending', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1', state: 'pending', attempts: 0, maxAttempts: 5 }],
    counts: { ...BLANK_COUNTS, pending: 1, total: 1 }, gate: { paused: true, reason: 'manual', pausedAt: '2026-12-22T00:00:00.000Z' },
    error: null, notice: null, busy: null, reachable: true,
  });
  assert.ok(modal.includes('data-outbox-act="resume"'), 'paused gate shows Resume');
  assert.ok(modal.includes('Paused since'));
});

// ---------------------------------------------------------------------------
// Composer fallback / commandId dedupe
// ---------------------------------------------------------------------------
test('V6.4 outbox UI VM: composer network failure enqueues the SAME commandId once; retry before queueing reuses it; normal HTTP errors are not queued', async () => {
  // 1) Prompt POST fails at the network; outbox enqueue succeeds.
  const h = createOutboxHarness();
  h.document.querySelector('#v3-input').value = 'Finish the offline report';
  h.document.querySelector('#v3-mode').value = 'ask';
  h.server.promptMode = 'network-error';
  await h.api.sendPrompt();

  const promptCalls = h.callsTo('/api/v1/prompts', 'POST');
  const enqueueCalls = h.callsTo('/api/v1/outbox', 'POST');
  assert.equal(promptCalls.length, 1);
  assert.equal(enqueueCalls.length, 1, 'one outbox enqueue after the network failure');
  const promptBody = promptCalls[0].body;
  const queued = enqueueCalls[0].body;
  assert.equal(queued.kind, 'prompt.create');
  assert.equal(queued.scopeType, 'project');
  assert.equal(queued.scopeId, 'p1');
  assert.equal(queued.commandId, promptBody.commandId, 'the outbox keeps the composer commandId');
  assert.equal(queued.payload.commandId, promptBody.commandId);
  assert.equal(queued.payload.promptText, 'Finish the offline report');
  assert.equal(queued.payload.projectId, 'p1');
  assert.equal(queued.payload.mode, 'ask');
  assert.ok(Object.keys(queued).sort().includes('maxAttempts') === false, 'optional fields are omitted when not set');
  assert.equal(h.api.state.pendingCommand, null, 'a durably queued action clears the in-memory retry marker');
  assert.equal(h.document.querySelector('#v3-input').value, '', 'the composer is cleared only after the durable enqueue succeeded');
  assert.ok(h.getElement('#v3-toast').textContent.includes('Offline'));

  // A second send of the same text after it was durably queued starts a new
  // composer action (new commandId) instead of enqueueing the previous one again.
  h.resetCalls();
  h.document.querySelector('#v3-input').value = 'Finish the offline report';
  await h.api.sendPrompt();
  const secondQueued = h.callsTo('/api/v1/outbox', 'POST')[0]?.body;
  assert.ok(secondQueued && secondQueued.commandId !== queued.commandId, 'a new explicit composer action gets a new commandId');

  // 2) Offline enqueue fails too: text + pendingCommand stay, so a composer
  // retry reuses the SAME commandId (no duplicate enqueue / server dedupe can work).
  const h2 = createOutboxHarness();
  h2.document.querySelector('#v3-input').value = 'Retry me';
  h2.document.querySelector('#v3-mode').value = 'ask';
  h2.server.promptMode = 'network-error';
  h2.server.outboxEnqueueNetworkError = true;
  await h2.api.sendPrompt();
  assert.equal(h2.api.state.pendingCommand?.text, 'Retry me', 'pendingCommand survives a failed enqueue');
  assert.equal(h2.document.querySelector('#v3-input').value, 'Retry me', 'text is kept when nothing was queued');
  assert.ok(h2.getElement('#v3-toast').textContent.includes('Could not save to the offline outbox'));
  const firstCommandId = h2.callsTo('/api/v1/prompts', 'POST')[0].body.commandId;

  h2.resetCalls();
  h2.server.outboxEnqueueNetworkError = false;
  await h2.api.sendPrompt();
  const retryPrompt = h2.callsTo('/api/v1/prompts', 'POST')[0].body;
  const retryEnqueue = h2.callsTo('/api/v1/outbox', 'POST')[0].body;
  assert.equal(retryPrompt.commandId, firstCommandId, 'composer retry reuses the same commandId');
  assert.equal(retryEnqueue.commandId, firstCommandId, 'the outbox enqueue reuses the same commandId (idempotent, never a duplicate)');
  assert.equal(h2.api.state.pendingCommand, null);
  assert.equal(h2.document.querySelector('#v3-input').value, '');

  // 3) A real HTTP 4xx from the prompt route is NOT an offline queue situation:
  // no outbox write happens and the error surfaces normally.
  const h3 = createOutboxHarness();
  h3.document.querySelector('#v3-input').value = 'Bad prompt';
  h3.document.querySelector('#v3-mode').value = 'ask';
  h3.server.promptMode = 'http-400';
  await h3.api.sendPrompt();
  assert.equal(h3.callsTo('/api/v1/outbox', 'POST').length, 0, 'HTTP errors are not enqueued as offline work');
  assert.equal(h3.getElement('#v3-toast').textContent, 'validation failed');
  assert.equal(h3.document.querySelector('#v3-input').value, 'Bad prompt', 'the normal error path leaves the text in place');
});

// ---------------------------------------------------------------------------
// offline/online + pause/resume + resolve
// ---------------------------------------------------------------------------
test('V6.4 outbox UI VM: offline pauses; online resumes an offline pause and flushes — but never lifts a manual pause; resolve posts the chosen action', async () => {
  const h = createOutboxHarness();
  h.api.state.outbox = null;
  h.server.outboxGet = outboxGetPayload({ gate: { paused: true, reason: 'offline', pausedAt: '2026-12-22T00:00:00.000Z' } });
  h.api.outboxUiState().gate = { paused: true, reason: 'offline' };
  await h.api.outboxHandleOnline();
  let calls = h.fetchCalls.map((call) => `${call.method} ${call.pathname}`);
  assert.ok(calls.includes('POST /api/v1/outbox/resume'), 'online lifts the offline pause');
  assert.ok(calls.includes('POST /api/v1/outbox/flush'), 'online triggers a flush');
  const resumeIndex = calls.indexOf('POST /api/v1/outbox/resume');
  const flushIndex = calls.lastIndexOf('POST /api/v1/outbox/flush');
  assert.ok(resumeIndex < flushIndex, 'resume happens before flush');

  // A manual pause is the user's decision: reconnecting must not auto-resume it.
  const h2 = createOutboxHarness();
  h2.server.outboxGet = outboxGetPayload({ gate: { paused: true, reason: 'manual', pausedAt: '2026-12-22T00:00:00.000Z' } });
  h2.api.outboxUiState().gate = { paused: true, reason: 'manual' };
  await h2.api.outboxHandleOnline();
  const calls2 = h2.fetchCalls.map((call) => `${call.method} ${call.pathname}`);
  assert.equal(calls2.includes('POST /api/v1/outbox/resume'), false, 'an explicit manual pause is not auto-resumed');
  assert.ok(calls2.includes('POST /api/v1/outbox/flush'), 'flush still runs (the server honestly reports paused)');

  // offline: indicator shows Offline and (when the local server is reachable)
  // the offline pause is persisted.
  const h3 = createOutboxHarness();
  h3.navigator.onLine = false;
  await h3.api.outboxHandleOffline();
  assert.equal(h3.api.outboxIsOffline(), true);
  assert.equal(h3.api.outboxStatus(h3.api.outboxUiState()).code, 'offline');
  const pause = h3.callsTo('/api/v1/outbox/pause', 'POST')[0];
  assert.ok(pause, 'offline posts the offline pause');
  assert.equal(pause.body.reason, 'offline');
  h3.navigator.onLine = true;

  // Manual pause / resume buttons go through the gate endpoints.
  const h4 = createOutboxHarness();
  h4.server.pauseGateResponse = { gate: { paused: true, reason: 'manual' } };
  await h4.api.outboxSetGate('pause');
  const pauseCall = h4.callsTo('/api/v1/outbox/pause', 'POST')[0];
  assert.equal(pauseCall.body.reason, 'manual');
  await h4.api.outboxSetGate('resume');
  const resumeCall = h4.callsTo('/api/v1/outbox/resume', 'POST')[0];
  assert.ok(resumeCall, 'resume calls the resume endpoint');
  assert.equal(resumeCall.body.authVerified, true, 'legacy local mode may assert authVerified; the server decides when auth is configured');

  // Resolve posts the chosen action for the exact commandId.
  const h5 = createOutboxHarness();
  await h5.api.outboxResolve('cmd/with slash', 'accept_remote');
  const resolveCall = h5.callsTo('/api/v1/outbox/cmd%2Fwith%20slash/resolve', 'POST')[0];
  assert.ok(resolveCall, 'resolve uses the encoded commandId path');
  assert.equal(resolveCall.body.action, 'accept_remote');
  assert.ok(h5.api.outboxUiState().notice.includes('server version'));
});
