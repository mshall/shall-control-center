// V6.4 §11 — emergency controls UI (w86) — static contract + a VM of the REAL
// v3-client.js source (imports stripped; the REAL pure modules injected) with a
// mocked fetch boundary for /api/v1/emergency/**. No browser / Playwright.
//
// Proves: the seven controls + their allowed scopes mirror the real API,
// reachability from topbar (desktop/mobile) / account menu / palette / active
// banner, real POST routes for request/reconcile/confirm/acknowledge/resume,
// requested vs confirmed honesty, explicit agreement + force semantics,
// irreversible-effects notice, audit + effects reads, unavailable/denied
// states that never fake success, and preserved auth/lock gating.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import { EMERGENCY_CONTROL_LABELS, EMERGENCY_CONTROL_SCOPES } from '../../../packages/shall-product/src/emergencyControl.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

function sliceBetween(start, end) {
  const a = SOURCE.indexOf(start);
  assert.ok(a >= 0, `missing start: ${start}`);
  const b = SOURCE.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end after ${start}: ${end}`);
  return SOURCE.slice(a, b);
}
function count(haystack, needle) { return haystack.split(needle).length - 1; }
const tick = async () => { for (let i = 0; i < 25; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

// ---------------------------------------------------------------------------
// Static wiring / reachability contract
// ---------------------------------------------------------------------------
test('V6.4 emergency UI: seven controls and their allowed scopes mirror the real emergency API', () => {
  const ids = Object.keys(EMERGENCY_CONTROL_LABELS);
  assert.equal(ids.length, 7);
  for (const id of ids) {
    const label = EMERGENCY_CONTROL_LABELS[id];
    const row = SOURCE.match(new RegExp(`id: '${id}', label: '${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}', scopes: Object\\.freeze\\(\\[([^\\]]*)\\]\\)`));
    assert.ok(row, `${id} is declared in EMERGENCY_CONTROL_UI with the exact server label`);
    const scopes = row[1].split(',').map((part) => part.trim().replace(/^'|'$/g, '')).filter(Boolean);
    assert.deepEqual(scopes, [...EMERGENCY_CONTROL_SCOPES[id]], `${id} scope matrix mirrors EMERGENCY_CONTROL_SCOPES`);
  }
  for (const label of Object.values(EMERGENCY_CONTROL_LABELS)) {
    assert.ok(SOURCE.includes(label), `UI carries the exact control label: ${label}`);
  }
  assert.ok(SOURCE.includes('This control is not resumable — re-pair to regain access.'), 'Revoke Remote Access is described as not resumable');
  assert.ok(SOURCE.includes('Revoked sessions stay revoked'), 'revocation irreversibility is stated');
  assert.ok(SOURCE.includes('Disables') || SOURCE.includes('disables paid categories C–F'), 'paid operations describe the paid-only freeze');
});

test('V6.4 emergency UI: reachable from topbar (desktop + mobile), account menu, palette and an active-stop banner', () => {
  const initBody = sliceBetween('async function init() {', 'init().catch(');
  assert.ok(initBody.indexOf('ensureEmergencyUi();') > initBody.indexOf('ensureAccountUi();'), 'ensureEmergencyUi runs after the account chrome exists');
  assert.ok(initBody.indexOf('ensureEmergencyUi();') < initBody.indexOf('await resolveAccount();'), 'emergency chrome is created before account resolution');
  assert.ok(SOURCE.includes("btn.setAttribute('data-emergency-open', 'topbar')"), 'topbar trigger uses the delegated open contract');
  assert.ok(SOURCE.includes("controls.insertBefore(btn, controls.firstChild)"), 'topbar trigger is injected into the existing topbar controls');
  assert.ok(SOURCE.includes("accountMenuItem('emergency', 'Emergency controls'"), 'account menu exposes Emergency controls');
  assert.ok(SOURCE.includes("if (action === 'emergency') { openEmergencyPanel(); return; }"), 'account menu action opens the surface');
  assert.ok(SOURCE.includes("items.push({ label: 'Emergency controls — stop, pause or revoke'"), 'command palette exposes the surface');
  assert.ok(SOURCE.includes("document.addEventListener('click', handleEmergencyDocumentClick)"), 'delegated trigger/action clicks are bound');
  assert.ok(SOURCE.includes("data-emergency-open=\"banner\""), 'active banner opens the surface');

  const bootBody = sliceBetween('async function bootAuthorizedWorkspace()', 'async function init()');
  assert.ok(bootBody.includes('loadEmergencyStops({ includeResumed: false, silent: true })'), 'boot reads active stops with includeResumed=false');
  assert.ok(bootBody.includes('startEmergencyPolling()'), 'banner state is refreshed on a guarded poll');
  const resetBody = sliceBetween('function resetWorkspaceMemory()', '// --- account state resolution');
  assert.ok(resetBody.includes('resetEmergencyState()'), 'lock/sign-out reset clears emergency state');

  // Mobile: topbar trigger stays visible, label collapses; layout wraps, uses tokens.
  assert.ok(CSS.includes('.emergency-trigger-label { display: none; }'), 'mobile hides only the trigger label (icon + aria-label remain)');
  assert.ok(CSS.includes('.emergency-banner { display: flex; flex-wrap: wrap;'), 'banner wraps instead of overflowing');
  assert.ok(CSS.includes('.emergency-actions { display: flex; flex-wrap: wrap;'), 'actions wrap on narrow screens');
  const tail = CSS.slice(CSS.indexOf('V6.4 §11 — emergency controls surface'));
  assert.ok(tail.includes('var(--red)') && tail.includes('var(--surface)'), 'emergency CSS uses theme tokens');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(tail), 'no fixed hex colours in the emergency CSS');
  assert.ok(!tail.includes('url(') && !tail.includes('@import'), 'no external assets in emergency CSS');

  // Auth gating that already existed is not weakened.
  assert.ok(CSS.includes('#v3-app.auth-blocked .topbar-controls'), 'blocked chrome still hides the topbar controls');
  assert.ok(CSS.includes('#v3-app.auth-blocked #v3-sidebar-groups'), 'blocked chrome still hides workspace nav');
  assert.ok(CSS.includes('.lock-screen { position: fixed; inset: 0; z-index: 120;'), 'lock screen overlay remains');
});

test('V6.4 emergency UI: every control uses the real emergency routes and never invents confirmation', () => {
  const emergency = sliceBetween('// V6.4 §11 — Emergency controls (real /api/v1/emergency/stops routes).', '// --- Account & Login surfaces');
  for (const route of [
    '/api/v1/emergency/stops?includeResumed=${wantResumed ? \'true\' : \'false\'}&limit=100',
    "api('/api/v1/emergency/stops'",
    '/${encodeURIComponent(stopId)}/${action}',
    '/api/v1/emergency/stops/${encodeURIComponent(stopId)}/audit',
    '/api/v1/emergency/effects?includeResumed=true&limit=100',
  ]) assert.ok(emergency.includes(route), `route literal present: ${route}`);
  for (const action of ['reconcile', 'confirm', 'acknowledge', 'resume']) {
    assert.ok(emergency.includes(`'${action}'`), `${action} is an explicit action`);
  }
  assert.ok(emergency.includes('requested — NOT confirmed yet'), 'the requested state is named honestly');
  assert.ok(emergency.includes('requested — awaiting confirmation'), 'status badge separates requested from confirmed');
  assert.ok(emergency.includes('Requested is not confirmed, and resume is not undo'), 'the form carries the irreversible-effects warning');
  assert.ok(emergency.includes('This is real. Some effects cannot be reversed.'), 'the confirmation step carries the real-action warning');
  assert.ok(emergency.includes('Resume does not undo the stop'), 'resume carries its own non-undo warning');
  assert.ok(emergency.includes('Runtime acknowledgement only — not a cancel button'), 'acknowledge is explicitly runtime-only');
  assert.ok(emergency.includes('The execution host observed the cancel flag'), 'acknowledge requires explicit agreement');
  assert.ok(emergency.includes('I understand resume only lifts the freeze'), 'resume requires explicit agreement');
  assert.ok(emergency.includes('force: true') || emergency.includes('force = false'), 'force is a client-side option, default off');
  assert.ok(emergency.includes('Requested is not confirmed') || emergency.includes('requested — NOT confirmed'), 'request/confirm distinction is documented in UI copy');
  // No secret handling or side channels in the new surface.
  assert.ok(!emergency.includes('localStorage'), 'emergency state is not persisted to localStorage');
  assert.ok(!emergency.includes('console.'), 'emergency code does not log');
  assert.ok(!emergency.includes('Authorization'), 'emergency code does not build auth headers itself (the existing api()/cookie flow does)');
  assert.ok(emergency.includes('encodeURIComponent(stopId)'), 'stop ids are URI-encoded');
  assert.ok(emergency.includes('esc('), 'dynamic values are escaped with esc()');
});

// ---------------------------------------------------------------------------
// VM harness — real client source, module imports stripped, mocked fetch
// ---------------------------------------------------------------------------
function makeStop(overrides = {}) {
  const control = overrides.control || 'pause_workspace';
  const status = overrides.status || 'requested';
  const label = EMERGENCY_CONTROL_LABELS[control] || control;
  const pending = overrides.pending !== undefined ? overrides.pending : [{ kind: 'prompt_run', id: 'pr1', status: 'running' }];
  return {
    stopId: overrides.stopId || 'st1',
    control, label,
    scope: overrides.scope || { type: 'workspace', id: 'w1' },
    status, active: status !== 'resumed', resumable: control !== 'revoke_remote_access',
    freezeMode: control === 'stop_paid_operations' ? 'paid_only' : 'all',
    reason: overrides.reason || 'operator request',
    requestedAt: '2026-12-22T00:00:00.000Z',
    confirmedAt: status === 'confirmed' ? '2026-12-22T00:00:05.000Z' : null,
    resumedAt: status === 'resumed' ? '2026-12-22T00:01:00.000Z' : null,
    resumedBy: null, resumeReason: null,
    requestedBy: { accountId: 'acct-1', userId: 'user-1' },
    freezeScopes: [{ kind: 'workspace', id: 'w1' }],
    effectCounts: { prompt_run: 1, checkpoint: 1 },
    effects: [
      { kind: 'prompt_run', id: 'pr1', effect: 'cancel_requested', irreversible: true, reversal: 'explicit_requeue_required' },
      { kind: 'checkpoint', id: 'ck1', effect: 'preserved', irreversible: false, reversal: null },
    ],
    irreversibleEffects: [
      { kind: 'prompt_run', id: 'pr1', effect: 'cancel_requested', irreversible: true, reversal: 'explicit_requeue_required' },
    ],
    checkpoints: { preserved: 1, ids: ['ck1'], workItemIds: [], goalEventIds: [] },
    pending: status === 'requested' ? pending : [],
    goalsRequiringResume: overrides.goalsRequiringResume || [],
    summary: { counts: { prompt_run: 1 }, checkpointsPreserved: 1, pendingAtRequest: 1, frozenAt: '2026-12-22T00:00:00.000Z', control },
  };
}

function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function createHarness() {
  const elements = new Map();
  let document;
  let uuidSeq = 0;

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

  function pre(idOrSelector, tag = 'div') {
    const el = makeElement(tag);
    if (idOrSelector.startsWith('#') && !idOrSelector.includes(' ')) el.id = idOrSelector.slice(1);
    elements.set(idOrSelector, el);
    return el;
  }

  for (const id of ['#v3-modal', '#v3-modal-box', '#v3-toast']) pre(id).hidden = true;
  pre('#v3-app');
  pre('#v3-main');
  pre('#v3-view');
  pre('#v3-header .topbar-controls');
  pre('#v3-bottom');
  pre('#v3-panel');
  pre('#v3-account-menu');
  pre('#v3-account-button');

  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    // Strict: unknown selectors return null, like a real (empty) document.
    querySelector(selector) { return elements.get(selector) || null; },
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

  // --- mutable emergency API mock -----------------------------------------
  const server = {
    stops: [], history: [], audit: [], effects: null,
    listStatus: 200, listCode: 'emergency/forbidden',
    postError: null, confirmPending: null, reconcileStatus: null, acknowledgeStatus: 'confirmed',
    nextRequestStatus: 'requested', nextReportExtra: null, idSeq: 0,
    calls: [],
  };

  function replaceStop(report) {
    const list = server.stops;
    const idx = list.findIndex((s) => s.stopId === report.stopId);
    if (idx >= 0) list.splice(idx, 1, report);
    const histIdx = server.history.findIndex((s) => s.stopId === report.stopId);
    if (histIdx >= 0) server.history.splice(histIdx, 1, report);
  }
  function findStop(id) {
    return server.stops.find((s) => s.stopId === id) || server.history.find((s) => s.stopId === id) || null;
  }

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String(opts.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof opts.body === 'string' && opts.body) { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    server.calls.push({ path: raw, method, body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;

    if (pathname === '/api/v1/emergency/stops' && method === 'GET') {
      if (server.listStatus !== 200) return jsonResponse({ error: server.listStatus === 403 ? 'emergency/forbidden' : 'not available', code: server.listCode }, server.listStatus);
      const include = ['1', 'true', 'yes'].includes(String(u.searchParams.get('includeResumed') || '').toLowerCase());
      const stops = include ? [...server.stops, ...server.history] : [...server.stops];
      return jsonResponse({ stops, count: stops.length, includeResumed: include, limit: 100 });
    }
    if (pathname === '/api/v1/emergency/stops' && method === 'POST') {
      if (server.postError) return jsonResponse(server.postError.body, server.postError.status);
      const body = parsedBody || {};
      const report = makeStop({ stopId: `stop-${++server.idSeq}`, control: body.control, scope: body.scope || { type: 'account' }, status: server.nextRequestStatus, reason: body.reason || '', ...(server.nextReportExtra || {}) });
      report.idempotencyKey = body.idempotencyKey || null;
      if (report.status !== 'resumed') server.stops.unshift(report); else server.history.unshift(report);
      return jsonResponse(report, 201);
    }
    let m = pathname.match(/^\/api\/v1\/emergency\/stops\/([^/]+)\/(reconcile|confirm|acknowledge|resume|audit)$/);
    if (m) {
      const id = decodeURIComponent(m[1]); const action = m[2];
      if (method !== 'POST' && action !== 'audit') return jsonResponse({ error: 'method' }, 405);
      if (action === 'audit') return jsonResponse({ stopId: id, events: server.audit });
      const base = findStop(id);
      if (!base) return jsonResponse({ error: 'emergency stop not found', code: 'emergency/not-found' }, 404);
      if (action === 'reconcile') {
        if (!server.reconcileStatus) return jsonResponse(base);
        const next = { ...base, status: server.reconcileStatus, active: server.reconcileStatus !== 'resumed' };
        next.pending = server.reconcileStatus === 'confirmed' ? [] : base.pending;
        if (server.reconcileStatus === 'confirmed') next.confirmedAt = '2026-12-22T00:02:00.000Z';
        replaceStop(next);
        return jsonResponse(next);
      }
      if (action === 'confirm') {
        if (server.confirmPending && server.confirmPending.length) {
          return jsonResponse({ error: 'emergency stop is not confirmed', code: 'emergency/stop-not-confirmed', details: { pending: server.confirmPending } }, 409);
        }
        const next = { ...base, status: 'confirmed', active: true, pending: [], confirmedAt: '2026-12-22T00:02:00.000Z' };
        replaceStop(next);
        return jsonResponse(next);
      }
      if (action === 'acknowledge') {
        const next = { ...base, status: server.acknowledgeStatus, pending: server.acknowledgeStatus === 'confirmed' ? [] : base.pending };
        if (next.status === 'confirmed') next.confirmedAt = '2026-12-22T00:02:00.000Z';
        replaceStop(next);
        return jsonResponse(next);
      }
      if (action === 'resume') {
        if (base.resumable === false) return jsonResponse({ error: 'emergency stop is not resumable', code: 'emergency/not-resumable' }, 409);
        const body = parsedBody || {};
        if (base.status === 'requested' && body.force !== true) {
          return jsonResponse({ error: 'emergency stop is not confirmed', code: 'emergency/stop-not-confirmed', details: { pending: base.pending || [] } }, 409);
        }
        const next = { ...base, status: 'resumed', active: false, resumedAt: '2026-12-22T00:03:00.000Z', resumeReason: body.reason || null, pending: [], goalsRequiringResume: base.goalsRequiringResume || [] };
        server.stops = server.stops.filter((s) => s.stopId !== id);
        const hi = server.history.findIndex((s) => s.stopId === id);
        if (hi >= 0) server.history.splice(hi, 1, next); else server.history.unshift(next);
        return jsonResponse(next);
      }
    }
    if (pathname === '/api/v1/emergency/effects' && method === 'GET') {
      if (!server.effects) return jsonResponse({ generatedAt: '2026-12-22T00:00:00.000Z', includeResumed: true, stopCount: 0, effectCounts: {}, irreversibleCount: 0, irreversibleEffects: [], pending: [], checkpoints: { preserved: 0, ids: [] }, stops: [] });
      return jsonResponse(server.effects);
    }
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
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
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    crypto: { randomUUID: () => `uuid-${++uuidSeq}` },
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__em = {
  state, ensureEmergencyUi, ensureAccountUi, renderEmergencyChrome, renderEmergencyPanelBody, openEmergencyPanel, closeModal,
  emergencyState, resetEmergencyState, emergencyPanelHtml, emergencyStopCardHtml, emergencyReportNotice, emergencyActionErrorMessage,
  loadEmergencyStops, submitEmergencyStop, reconcileEmergencyStop, confirmEmergencyStop, acknowledgeEmergencyStop, resumeEmergencyStop,
  loadEmergencyAudit, loadEmergencyEffects, toggleEmergencyHistory, emergencyServiceUsable, handleAuthAction, handleEmergencyDocumentClick,
  handleEmergencyPanelAction, accountMenuHtml, buildPaletteItems, applyAuthChrome, resetWorkspaceMemory, renderAccountFooter,
  bootAuthorizedWorkspace, startEmergencyPolling, getNav: () => nav,
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__em;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  api.ensureEmergencyUi();
  return {
    context, api, document, elements, server, storage, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    clickOpen(where = 'topbar') {
      document.dispatch('click', { target: { closest: (sel) => (sel === '[data-emergency-open]' ? { dataset: { emergencyOpen: where } } : null) }, preventDefault() {} });
    },
    clickAction(action, stopId = null) {
      document.dispatch('click', { target: { closest: (sel) => (sel === '[data-emergency-action]' ? { dataset: { emergencyAction: action, emergencyStop: stopId || '' } } : null) }, preventDefault() {} });
    },
  };
}

async function opened(h) {
  await h.api.loadEmergencyStops({ includeResumed: false });
  h.api.openEmergencyPanel();
  await tick();
  assert.equal(h.api.emergencyState().open, true, 'emergency panel opened');
}

// ---------------------------------------------------------------------------
// Rendering / reachability
// ---------------------------------------------------------------------------
test('V6.4 emergency UI VM: banner reflects GET stops?includeResumed=false and topbar/account/palette all open the real panel', async () => {
  const h = createHarness();
  h.server.stops.push(
    makeStop({ stopId: 'st-req', control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' }, status: 'requested' }),
    makeStop({ stopId: 'st-conf', control: 'stop_paid_operations', scope: { type: 'account' }, status: 'confirmed', pending: [] }),
  );
  await h.api.loadEmergencyStops({ includeResumed: false });
  const listCall = h.server.calls.find((c) => c.method === 'GET' && c.path.startsWith('/api/v1/emergency/stops?'));
  assert.ok(listCall, 'banner uses a real GET');
  assert.ok(listCall.path.includes('includeResumed=false'), 'banner reads only active stops (includeResumed=false)');
  assert.ok(listCall.path.includes('limit=100'));
  await tick();
  const banner = h.getElement('#v3-emergency-banner');
  assert.ok(banner, 'active banner element exists');
  assert.equal(banner.hidden, false);
  assert.ok(banner.innerHTML.includes('Emergency stop active'));
  assert.ok(banner.innerHTML.includes('Pause Workspace'));
  assert.ok(banner.innerHTML.includes('requested — awaiting confirmation'));
  assert.ok(banner.innerHTML.includes('+1 more active stop'));

  const trigger = h.getElement('#v3-emergency-open');
  assert.ok(trigger, 'topbar trigger exists');
  assert.equal(trigger.getAttribute('data-emergency-open'), 'topbar');

  h.clickOpen('topbar');
  await tick();
  assert.equal(h.api.emergencyState().open, true);
  assert.equal(h.getElement('#v3-app').inert, true, 'modal marks the app inert like every other modal');
  let html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('data-emergency-surface="1"'));
  for (const label of Object.values(EMERGENCY_CONTROL_LABELS)) assert.ok(html.includes(label), `panel lists ${label}`);
  assert.ok(html.includes('Requested is not confirmed, and resume is not undo'));
  assert.match(html, /irreversible effects/i, 'irreversible effects notice is visible before any request');
  assert.ok(html.includes('Active stops (2)'));
  assert.ok(html.includes('requested — awaiting confirmation') && html.includes('confirmed'));
  assert.ok(html.includes('Audit trail'), 'audit/report actions are offered for stops');

  h.api.closeModal();
  assert.equal(h.api.emergencyState().open, false);
  assert.equal(h.getElement('#v3-app').inert, false);

  // Account menu (signed in) exposes the entry and dispatches to the surface.
  h.api.state.auth.phase = 'signed_in';
  h.api.state.auth.user = { name: 'Aisha', email: 'aisha@example.test', method: 'google' };
  const menu = h.api.accountMenuHtml();
  assert.ok(menu.includes('data-account-action="emergency"') && menu.includes('Emergency controls'));
  await h.api.handleAuthAction('emergency');
  await tick();
  assert.equal(h.api.emergencyState().open, true);
  h.api.closeModal();

  // Command palette entry.
  const items = h.api.buildPaletteItems();
  assert.ok(items.some((item) => item.label.startsWith('Emergency controls')), 'palette carries Emergency controls');

  // Account menu in local (legacy local runtime) mode also carries it.
  h.api.state.auth.phase = 'local'; h.api.state.auth.user = null;
  assert.ok(h.api.accountMenuHtml().includes('data-account-action="emergency"'));
  // Signed-out/pending menu is auth-blocked and does not offer emergency writes.
  h.api.state.auth.phase = 'signed_out';
  assert.ok(!h.api.accountMenuHtml().includes('data-account-action="emergency"'));
});

// ---------------------------------------------------------------------------
// Stop requests
// ---------------------------------------------------------------------------
test('V6.4 emergency UI VM: POST /api/v1/emergency/stops carries exact control/scope/idempotency and shows requested vs confirmed honestly', async () => {
  const h = createHarness();
  await opened(h);

  h.server.nextRequestStatus = 'requested';
  h.server.nextReportExtra = { pending: [{ kind: 'prompt_run', id: 'pr9', status: 'running' }] };
  const report = await h.api.submitEmergencyStop({
    control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' }, reason: 'operator drill', idempotencyKey: 'k-1',
  });
  assert.ok(report && report.status === 'requested');
  const post = h.server.calls.find((c) => c.method === 'POST' && c.path === '/api/v1/emergency/stops');
  assert.ok(post, 'real POST route was called');
  assert.deepEqual(post.body, { control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' }, reason: 'operator drill', idempotencyKey: 'k-1' });
  assert.equal(post.body.scopeId, undefined, 'scope shorthand is not invented');
  assert.match(h.api.state.emergency.notice.text, /requested — NOT confirmed yet/);
  assert.match(h.api.state.emergency.notice.text, /1 in-flight prompt run\(s\) are pending/);
  assert.equal(h.api.state.emergency.lastResult.status, 'requested');
  const gets = h.api.state.emergency && h.server.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/emergency/stops?'));
  assert.ok(gets.at(-1).path.includes('includeResumed=false'), 'the stop list reload stays active-only');
  assert.ok(h.api.emergencyState().stops.some((s) => s.stopId === report.stopId));
  await tick();
  let html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('requested — awaiting confirmation'));
  assert.ok(html.includes('Pause Workspace'));
  assert.ok(html.includes('Workspace w1'));
  assert.ok(html.includes('pr9'), 'pending prompt id is shown');
  assert.equal(h.getElement('#v3-emergency-banner').hidden, false, 'banner picks up the new active stop');

  // Confirmed path: no in-flight work → "confirmed", never "requested".
  h.server.nextRequestStatus = 'confirmed';
  h.server.nextReportExtra = { pending: [] };
  const r2 = await h.api.submitEmergencyStop({ control: 'pause_workspace', scope: { type: 'workspace', id: 'w2' }, idempotencyKey: 'k-2' });
  assert.equal(r2.status, 'confirmed');
  assert.match(h.api.state.emergency.notice.text, /confirmed — no in-flight target remained/);
  assert.doesNotMatch(h.api.state.emergency.notice.text, /NOT confirmed/);
  await tick();
  html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('confirmed — no in-flight target remained') || html.includes('Stop status') || html.includes('confirmed'));
  assert.ok(html.includes('confirmed'));
  const confirmedCard = h.api.emergencyStopCardHtml(r2);
  assert.ok(confirmedCard.includes('confirmed'));
  assert.ok(!confirmedCard.includes('Requested — not confirmed'), 'a confirmed card has no requested-pending block');

  // Account scope omits the id (the service fills the signed-in account).
  h.server.nextRequestStatus = 'confirmed';
  await h.api.submitEmergencyStop({ control: 'pause_all_authorized_jobs', scope: { type: 'account' }, reason: 'all stop', idempotencyKey: 'k-3' });
  const lastPost = h.server.calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/emergency/stops').at(-1);
  assert.deepEqual(lastPost.body.scope, { type: 'account' });
  assert.equal(lastPost.body.control, 'pause_all_authorized_jobs');
});

test('V6.4 emergency UI VM: client validation blocks wrong scopes / empty targets before any POST; dynamic text is escaped', async () => {
  const h = createHarness();
  await opened(h);
  const posts = () => h.server.calls.filter((c) => c.method === 'POST').length;
  const before = posts();

  assert.equal(await h.api.submitEmergencyStop({ control: 'pause_workspace', scope: { type: 'task', id: 't1' } }), null);
  assert.match(h.api.state.emergency.notice.text, /Pause Workspace accepts only: Workspace/);
  assert.equal(await h.api.submitEmergencyStop({ control: 'pause_workspace', scope: { type: 'workspace' } }), null);
  assert.match(h.api.state.emergency.notice.text, /Enter the exact Workspace id/);
  assert.equal(await h.api.submitEmergencyStop({ control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' }, reason: 'x'.repeat(501) }), null);
  assert.match(h.api.state.emergency.notice.text, /500 characters/);
  assert.equal(await h.api.submitEmergencyStop({ control: 'bogus', scope: { type: 'workspace', id: 'w1' } }), null);
  assert.match(h.api.state.emergency.notice.text, /not one of the supported emergency controls/);
  assert.equal(posts(), before, 'no POST was sent for any invalid request');

  // The description + scope selector reflect the selected control's matrix.
  const state = h.api.emergencyState();
  state.draft = { control: 'stop_paid_operations', scopeType: 'project', scopeId: 'proj-1', reason: '' };
  const html = h.api.emergencyPanelHtml();
  assert.ok(html.includes('Stop Paid Operations'));
  for (const scope of ['account', 'workspace', 'project', 'agent']) assert.ok(html.includes(`<option value="${scope}"`), `allowed scope ${scope} is offered`);
  assert.ok(!html.includes('<option value="task" selected'), 'task is not offered for paid operations');
  assert.ok(html.includes('What this control does — scope: Project'));
  assert.ok(html.includes('paid categories C–F'));

  // Server-returned text is HTML-escaped in the stop card.
  h.server.nextRequestStatus = 'confirmed';
  await h.api.submitEmergencyStop({ control: 'pause_all_authorized_jobs', scope: { type: 'account' }, reason: '<img src=x onerror=alert(1)>' });
  await tick();
  const rendered = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(rendered.includes('&lt;img src=x onerror=alert(1)&gt;'), 'reason is escaped');
  assert.ok(!rendered.includes('<img src=x'), 'no raw HTML injection from server-echoed reason');
});

test('V6.4 emergency UI VM: confirmation step shows exact scope + irreversible-effects warning before the request is sent', async () => {
  const h = createHarness();
  await opened(h);
  const e = h.api.emergencyState();
  e.draft = { control: 'revoke_remote_access', scopeType: 'workspace', scopeId: 'w1', reason: 'lost device' };
  e.confirmDraft = { control: 'revoke_remote_access', scope: { type: 'workspace', id: 'w1' }, reason: 'lost device', idempotencyKey: 'ui-uuid-1' };
  const html = h.api.emergencyPanelHtml();
  assert.ok(html.includes('Confirm emergency stop'));
  assert.ok(html.includes('Revoke Remote Access'));
  assert.ok(html.includes('Workspace w1'));
  assert.ok(html.includes('lost device'));
  assert.ok(html.includes('This is real. Some effects cannot be reversed.'));
  assert.ok(html.includes('This stop cannot be resumed'));
  assert.ok(html.includes('Resume only lifts the freeze'));
  assert.ok(html.includes('data-emergency-action="request"'));
  assert.ok(html.includes('id="emergency-request-confirm"'));
  assert.ok(!html.includes('id="emergency-review"'), 'the entry form is replaced by the explicit confirmation step');
  const before = h.server.calls.filter((c) => c.method === 'POST').length;
  assert.equal(before, 0, 'opening/reviewing never sends a request by itself');

  // Back clears the draft and returns to the form for every control.
  h.api.handleEmergencyPanelAction('back');
  const form = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(form.includes('id="emergency-review"'));
  assert.ok(form.includes('Choose a control…'));
  for (const label of Object.values(EMERGENCY_CONTROL_LABELS)) assert.ok(form.includes(label));

  // Review action uses the form values, derives the default allowed scope, and sets a confirm draft.
  const select = { value: 'stop_current_task' }; h.elements.set('#emergency-control', select);
  h.elements.set('#emergency-scope-type', { value: 'task' });
  h.elements.set('#emergency-scope-id', { value: ' pr-123 ' });
  h.elements.set('#emergency-reason', { value: ' runaway task ' });
  h.api.handleEmergencyPanelAction('review');
  const review = h.api.emergencyState().confirmDraft;
  assert.ok(review, 'review produced a confirmation draft');
  assert.equal(review.control, 'stop_current_task');
  assert.deepEqual(JSON.parse(JSON.stringify(review.scope)), { type: 'task', id: 'pr-123' });
  assert.equal(review.reason, 'runaway task');
  assert.ok(typeof review.idempotencyKey === 'string' && review.idempotencyKey.length > 4);
  assert.equal(h.server.calls.filter((c) => c.method === 'POST').length, 0, 'review never POSTs');
  h.api.handleEmergencyPanelAction('request');
  await tick();
  const post = h.server.calls.find((c) => c.method === 'POST' && c.path === '/api/v1/emergency/stops');
  assert.ok(post, 'the explicit request action finally POSTs');
  assert.equal(post.body.idempotencyKey, review.idempotencyKey, 'the review idempotency key is reused for the request');
  assert.equal(post.body.control, 'stop_current_task');
});

// ---------------------------------------------------------------------------
// Reconcile / confirm / acknowledge / resume
// ---------------------------------------------------------------------------
test('V6.4 emergency UI VM: reconcile and confirm use real routes; pending 409 never reads as confirmed', async () => {
  const h = createHarness();
  h.server.stops = [makeStop({ stopId: 'st1', status: 'requested' })];
  await opened(h);

  h.server.reconcileStatus = 'requested';
  let report = await h.api.reconcileEmergencyStop('st1');
  assert.equal(report.status, 'requested');
  assert.ok(h.server.calls.some((c) => c.method === 'POST' && c.path === '/api/v1/emergency/stops/st1/reconcile'));
  assert.match(h.api.state.emergency.notice.text, /still requested — 1 in-flight prompt run\(s\) still pending\. Not confirmed\./);

  h.server.reconcileStatus = 'confirmed';
  report = await h.api.reconcileEmergencyStop('st1');
  assert.equal(report.status, 'confirmed');
  assert.match(h.api.state.emergency.notice.text, /confirmed — no pending in-flight target remains/);

  // A requested stop whose confirmation is refused stays requested (409 pending).
  h.server.stops = [makeStop({ stopId: 'st1', status: 'requested' })];
  await h.api.loadEmergencyStops({ includeResumed: false });
  h.api.state.emergency.lastResult = null;
  h.server.confirmPending = [{ kind: 'prompt_run', id: 'pr1', status: 'running' }];
  const before = h.server.calls.length;
  const refused = await h.api.confirmEmergencyStop('st1');
  assert.equal(refused, null);
  assert.ok(h.server.calls.some((c) => c.path === '/api/v1/emergency/stops/st1/confirm'));
  assert.match(h.api.state.emergency.notice.text, /Stop is still requested — not confirmed/);
  assert.match(h.api.state.emergency.notice.text, /1 in-flight prompt run\(s\)/);
  assert.ok(!h.server.calls.slice(before).some((c) => c.method === 'GET' && c.path.startsWith('/api/v1/emergency/stops?')), 'a refused confirm does not reload a fake success');
  assert.equal(h.api.state.emergency.lastResult, null, 'no report is recorded from a 409');
  assert.ok(h.api.emergencyState().stops.find((s) => s.stopId === 'st1').status === 'requested', 'local state still requested');

  h.server.confirmPending = null;
  report = await h.api.confirmEmergencyStop('st1');
  assert.equal(report.status, 'confirmed');
  assert.match(h.api.state.emergency.notice.text, /confirmed — the runtime reports no pending in-flight target/);
  await tick();
  const html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('confirmed'));
  assert.ok(html.includes('data-emergency-action="reconcile"'));
  assert.ok(html.includes('data-emergency-action="resume-open"'));
});

test('V6.4 emergency UI VM: acknowledge requires explicit runtime agreement, then POSTs the real acknowledge route', async () => {
  const h = createHarness();
  h.server.stops = [makeStop({ stopId: 'st1', status: 'requested' })];
  await opened(h);

  const before = h.server.calls.length;
  assert.equal(await h.api.acknowledgeEmergencyStop('st1', { agree: false }), null);
  assert.equal(h.server.calls.length, before, 'without agreement nothing is POSTed');
  assert.match(h.api.state.emergency.notice.text, /execution host has actually observed the cancel flag/);

  h.api.handleEmergencyPanelAction('ack-open', 'st1');
  let html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('Acknowledge runtime cancellation'));
  assert.ok(html.includes('Runtime acknowledgement only — not a cancel button'));
  assert.ok(html.includes('The execution host observed the cancel flag'));
  assert.ok(html.includes('id="emergency-action-agree"'));
  assert.ok(html.includes('id="emergency-action-confirm"'));

  // The action-confirm dispatcher refuses without the checkbox (no parsed DOM ⇒ null checkbox).
  const beforeConfirm = h.server.calls.length;
  h.api.handleEmergencyPanelAction('action-confirm');
  assert.equal(h.server.calls.length, beforeConfirm, 'unchecked agreement blocks the acknowledged POST');
  assert.match(h.api.state.emergency.notice.text, /tick the confirmation checkbox first/);

  const report = await h.api.acknowledgeEmergencyStop('st1', { agree: true, note: 'host saw cancel' });
  assert.equal(report.status, 'confirmed');
  const post = h.server.calls.find((c) => c.method === 'POST' && c.path === '/api/v1/emergency/stops/st1/acknowledge');
  assert.deepEqual(post.body, { ack: true, note: 'host saw cancel' });
  assert.match(h.api.state.emergency.notice.text, /acknowledged by the runtime — stop is now confirmed/);
  assert.equal(h.api.emergencyState().actionConfirm, null, 'successful acknowledgement closes the confirm step');

  // Still-requested acknowledgement is reported as not confirmed.
  h.server.stops = [makeStop({ stopId: 'st2', status: 'requested' })];
  await h.api.loadEmergencyStops({ includeResumed: false });
  h.server.acknowledgeStatus = 'requested';
  const incomplete = await h.api.acknowledgeEmergencyStop('st2', { agree: true });
  assert.equal(incomplete.status, 'requested');
  assert.match(h.api.state.emergency.notice.text, /still requested — 1 pending target\(s\) remain/);
});

test('V6.4 emergency UI VM: resume requires explicit agreement, force is explicit, and non-resumable stops never POST', async () => {
  const h = createHarness();
  h.server.stops = [makeStop({ stopId: 'st1', status: 'requested' })];
  await opened(h);

  const before = h.server.calls.length;
  assert.equal(await h.api.resumeEmergencyStop('st1', { agree: false }), null);
  assert.equal(h.server.calls.length, before, 'without agreement nothing is POSTed');
  assert.match(h.api.state.emergency.notice.text, /only lifts the freeze and does not reverse irreversible effects/);

  const denied = await h.api.resumeEmergencyStop('st1', { agree: true, reason: 'operator cleared' });
  assert.equal(denied, null, 'requested stop without force is refused by the server');
  assert.match(h.api.state.emergency.notice.text, /Stop is still requested — not confirmed/);
  const refusedPost = h.server.calls.filter((c) => c.path === '/api/v1/emergency/stops/st1/resume').at(-1);
  assert.deepEqual(refusedPost.body, { reason: 'operator cleared' }, 'force is not sent unless explicitly chosen');

  const report = await h.api.resumeEmergencyStop('st1', { agree: true, force: true, reason: 'operator cleared' });
  assert.equal(report.status, 'resumed');
  const forcedPost = h.server.calls.filter((c) => c.path === '/api/v1/emergency/stops/st1/resume').at(-1);
  assert.deepEqual(forcedPost.body, { reason: 'operator cleared', force: true });
  assert.match(h.api.state.emergency.notice.text, /resumed — this stop's dispatch freeze is lifted; other active stops may still block dispatch/);
  assert.match(h.api.state.emergency.notice.text, /Irreversible effects remain/);
  assert.ok(h.server.calls.some((c) => c.method === 'GET' && c.path.includes('includeResumed=false')), 'list reload drops the resumed stop from active stops');
  assert.equal(h.api.emergencyState().stops.some((s) => s.stopId === 'st1'), false);
  assert.equal(h.api.emergencyState().actionConfirm, null);

  // Revoke Remote Access is never resumable — no Resume button, no POST.
  h.server.stops = [makeStop({ stopId: 'st-revoke', control: 'revoke_remote_access', status: 'confirmed', pending: [] })];
  h.server.history = [];
  await h.api.loadEmergencyStops({ includeResumed: false });
  await tick();
  let html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('not resumable'));
  assert.ok(!html.includes('data-emergency-action="resume-open" data-emergency-stop="st-revoke"'), 'no Resume button for a non-resumable stop');
  const resumeCallsBefore = h.server.calls.filter((c) => c.path.endsWith('/resume')).length;
  assert.equal(await h.api.resumeEmergencyStop('st-revoke', { agree: true }), null);
  assert.equal(h.server.calls.filter((c) => c.path.endsWith('/resume')).length, resumeCallsBefore, 'non-resumable stop does not hit the server');
  assert.match(h.api.state.emergency.notice.text, /not resumable/);

  // Resume confirmation screen states what resume can and cannot restore.
  h.server.stops = [makeStop({ stopId: 'st2', status: 'requested', goalsRequiringResume: ['goal-1'] })];
  await h.api.loadEmergencyStops({ includeResumed: false });
  h.api.handleEmergencyPanelAction('resume-open', 'st2');
  html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('Resume does not undo the stop'));
  assert.ok(html.includes('id="emergency-force"'), 'force is an explicit checkbox for requested stops');
  assert.ok(html.includes('id="emergency-action-agree"'));
  assert.ok(html.includes('paused goals are <strong>not</strong> restored') || html.includes('paused goals are'));
  assert.ok(html.includes('explicit Goal resume') || html.includes('separate explicit Goal resume'));
});

// ---------------------------------------------------------------------------
// Audit / effects / history / errors / gating
// ---------------------------------------------------------------------------
test('V6.4 emergency UI VM: audit trail and aggregate effects use real GET routes; resumed history is opt-in; output is escaped', async () => {
  const h = createHarness();
  h.server.stops = [makeStop({ stopId: 'st1', status: 'confirmed', pending: [] })];
  await opened(h);

  h.server.audit = [
    { id: 'e1', seq: 1, at: '2026-12-22T00:00:00.000Z', event: 'requested', detail: {} },
    { id: 'e2', seq: 2, at: '2026-12-22T00:00:01.000Z', event: 'dispatch_frozen', detail: {} },
    { id: 'e3', seq: 3, at: '2026-12-22T00:00:02.000Z', event: '<img src=x onerror=alert(1)>', detail: {} },
  ];
  await h.api.loadEmergencyAudit('st1');
  assert.ok(h.server.calls.some((c) => c.method === 'GET' && c.path === '/api/v1/emergency/stops/st1/audit'));
  let html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('Audit trail — st1'));
  assert.ok(html.includes('requested') && html.includes('dispatch_frozen'));
  assert.ok(html.includes('emergency.*'), 'the audit mirror notice is present');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'audit event text is escaped');
  assert.ok(!html.includes('<img src=x'), 'no raw HTML from audit data');

  h.server.effects = {
    generatedAt: '2026-12-22T00:04:00.000Z', includeResumed: true, stopCount: 2, effectCounts: { prompt_run: 2 },
    irreversibleCount: 1,
    irreversibleEffects: [{ stopId: 'st1', control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' }, kind: 'prompt_run', id: 'pr1', effect: 'cancel_requested', reversal: 'explicit_requeue_required' }],
    pending: [], checkpoints: { preserved: 2, ids: [] }, stops: [],
  };
  await h.api.loadEmergencyEffects();
  const effectsCall = h.server.calls.find((c) => c.method === 'GET' && c.path.startsWith('/api/v1/emergency/effects'));
  assert.ok(effectsCall, 'aggregate effects GET was called');
  assert.ok(effectsCall.path.includes('includeResumed=true'), 'effects covers resumed history explicitly');
  html = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(html.includes('Effects report'));
  assert.ok(html.includes('explicit_requeue_required'));
  assert.ok(html.includes('2 checkpoint(s) preserved'));
  assert.ok(html.includes('1 irreversible effect(s)'));

  // Resumed history is opt-in via includeResumed=true; the banner stays active-only.
  h.server.history.push(makeStop({ stopId: 'st-old', control: 'pause_workspace', status: 'resumed', pending: [], scope: { type: 'workspace', id: 'w1' } }));
  const before = h.server.calls.length;
  h.api.handleEmergencyPanelAction('toggle-history');
  await tick();
  const nextGet = h.server.calls.slice(before).reverse().find((c) => c.method === 'GET' && c.path.startsWith('/api/v1/emergency/stops?'));
  assert.ok(nextGet.path.includes('includeResumed=true'));
  assert.equal(h.api.emergencyState().includeResumed, true);
  assert.ok(h.api.emergencyState().stops.some((s) => s.stopId === 'st-old'));
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('data-emergency-stop-card="st-old"'), 'resumed history is rendered only when opted in');
  assert.ok(h.getElement('#v3-modal-box').innerHTML.includes('resumed'));
  assert.ok(!h.getElement('#v3-emergency-banner').innerHTML.includes('st-old'), 'resumed stop is not an active banner');
  assert.equal(h.getElement('#v3-emergency-banner').hidden, false, 'the still-confirmed stop remains an active banner');
  assert.ok(h.getElement('#v3-emergency-banner').innerHTML.includes('confirmed'));

  h.api.handleEmergencyPanelAction('toggle-history');
  await tick();
  assert.equal(h.api.emergencyState().includeResumed, false);
  assert.equal(h.api.emergencyState().stops.some((s) => s.stopId === 'st-old'), false);
});

test('V6.4 emergency UI VM: unavailable / denied / server-failed reads are honest, disable writes, and recover after refresh', async () => {
  const h = createHarness();
  h.server.listStatus = 404;
  await h.api.loadEmergencyStops({ includeResumed: false });
  let e = h.api.state.emergency;
  assert.equal(e.unavailable, true);
  assert.ok(e.error && e.error.status === 404);
  let html = h.api.emergencyPanelHtml();
  assert.ok(html.includes('Emergency service unavailable'));
  assert.ok(html.includes('data-emergency-state="unavailable"'));
  assert.ok(html.includes('id="emergency-review" data-emergency-action="review" disabled'), 'the review action is disabled while unavailable');
  const postCount = () => h.server.calls.filter((c) => c.method === 'POST').length;
  assert.equal(await h.api.submitEmergencyStop({ control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' } }), null);
  assert.equal(postCount(), 0, 'no stop is POSTed while the service is unavailable');

  // Recovery: a 200 list read restores readiness.
  h.server.listStatus = 200;
  await h.api.loadEmergencyStops({ includeResumed: false });
  e = h.api.state.emergency;
  assert.equal(e.unavailable, false);
  assert.equal(e.error, null);
  assert.ok(h.api.emergencyPanelHtml().includes('Emergency service ready'));

  // 403 is an authorization failure, not "unavailable".
  h.server.listStatus = 403; h.server.listCode = 'emergency/forbidden';
  await h.api.loadEmergencyStops({ includeResumed: false });
  assert.equal(h.api.state.emergency.unavailable, false);
  html = h.api.emergencyPanelHtml();
  assert.ok(html.includes('Not authorized'));
  assert.ok(html.includes('data-emergency-state="error"'));
  h.server.listStatus = 200;
  await h.api.loadEmergencyStops({ includeResumed: false });
  h.api.openEmergencyPanel();
  await tick();

  // A real 403 on the POST is surfaced; no success state is faked.
  h.server.postError = { status: 403, body: { error: 'emergency/forbidden', code: 'emergency/forbidden' } };
  assert.equal(await h.api.submitEmergencyStop({ control: 'pause_workspace', scope: { type: 'workspace', id: 'w1' } }), null);
  assert.match(h.api.state.emergency.notice.text, /Not authorized for this stop request/);
  assert.equal(h.api.state.emergency.lastResult, null);
  assert.equal(h.api.state.emergency.stops.length, 0);
  h.server.postError = null;

  // A 409 stop-not-confirmed from confirm is described with pending counts.
  h.server.stops = [makeStop({ stopId: 'st1', status: 'requested' })];
  await h.api.loadEmergencyStops({ includeResumed: false });
  h.server.confirmPending = [{ id: 'pr1' }, { id: 'pr2' }];
  assert.equal(await h.api.confirmEmergencyStop('st1'), null);
  assert.match(h.api.state.emergency.notice.text, /Stop is still requested — not confirmed/);
  assert.match(h.api.state.emergency.notice.text, /2 in-flight prompt run\(s\)/);
  assert.equal(h.api.state.emergency.lastResult, null);
});

test('V6.4 emergency UI VM: auth/lock gating preserved — blocked/locked chrome disables the trigger, hides the banner, and lock reset clears all emergency state', async () => {
  const h = createHarness();
  h.server.stops = [makeStop({ stopId: 'st1', status: 'requested' })];
  await opened(h);
  assert.equal(h.api.emergencyState().open, true);
  assert.equal(h.getElement('#v3-emergency-banner').hidden, false);

  h.api.state.auth.locked = true;
  h.api.applyAuthChrome();
  assert.equal(h.getElement('#v3-emergency-open').disabled, true, 'lock disables the trigger');
  assert.equal(h.getElement('#v3-emergency-banner').hidden, true, 'lock hides the banner');
  h.api.closeModal();

  h.api.state.auth.locked = false;
  h.api.state.auth.blocked = true;
  h.api.applyAuthChrome();
  assert.equal(h.getElement('#v3-emergency-open').disabled, true, 'blocked auth disables the trigger');
  assert.equal(h.getElement('#v3-emergency-banner').hidden, true);
  const callsBefore = h.server.calls.length;
  h.api.openEmergencyPanel();
  await tick();
  assert.equal(h.api.state.emergency.open, false, 'blocked auth cannot open the emergency panel');
  assert.equal(h.server.calls.length, callsBefore, 'blocked auth makes no emergency request');

  // Unblocked, open, then the lock/sign-out reset clears the state and closes the modal.
  h.api.state.auth.blocked = false; h.api.state.auth.locked = false;
  h.api.openEmergencyPanel();
  await tick();
  assert.equal(h.api.emergencyState().open, true);
  const epoch = h.api.state.auth.epoch;
  h.api.resetWorkspaceMemory();
  assert.equal(h.api.state.auth.epoch, epoch + 1, 'existing epoch-based stale-response guard still bumps');
  assert.equal(h.api.state.emergency, null, 'emergency stops/details are cleared from memory');
  assert.equal(h.getElement('#v3-modal').hidden, true, 'an open emergency modal is closed on reset');
  assert.equal(h.getElement('#v3-emergency-banner').hidden, true);
  assert.equal(h.getElement('#v3-emergency-banner').innerHTML, '', 'banner text from the previous account is cleared');

  // Stale in-flight list responses cannot repopulate after the epoch bump.
  const stale = h.api.loadEmergencyStops({ includeResumed: false });
  h.api.resetWorkspaceMemory();
  await stale;
  await tick();
  assert.equal(h.api.state.emergency, null, 'late response did not recreate state after reset');
});
