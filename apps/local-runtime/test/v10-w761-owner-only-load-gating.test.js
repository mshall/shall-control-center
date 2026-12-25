// W761-F2/F3 — owner-only client load gating regression (Node VM, real
// v3-client.js source + real sidebar/workspace-tree modules; mocked fetch only,
// no browser, server, network, credentials, Keychain or live data).
//
// F2: Settings auto-load called GET /api/v1/v7/account-security/status in
//     local/legacy (unconfigured) mode and the route answered 401 (console
//     noise + failed a11y/bundle/repair runs). The ledger belongs to a VERIFIED
//     signed-in instance owner; local/pending/non-owner must send nothing.
// F3: the non-owner shell fired owner-only GET /api/v1/workspace-tree three
//     times (3 x 403 + 3 console errors) and hid the legacy sidebar groups.
//     The tree UI is owner-only; a signed-in non-owner keeps the V6.5 sidebar
//     and sends no request, while owner + local/legacy tree reads still work.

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
import * as workspaceTree from '../src/workspaceTree.js';
import * as workspaceTreeUi from '../src/workspaceTreeUi.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const AT = '2026-12-25T10:00:00.000Z';

function statusPayload(overrides = {}) {
  return {
    schema: 'shall.v7AccountSecurity.v1', version: 1, operation: 'status', ok: true, ownerOnly: true, readOnly: true,
    actor: { source: 'verified_session', userId: 'u_owner', accountId: 'acc_owner' }, accountId: 'acc_owner',
    state: { lifecycleState: 'active', consentState: 'not_recorded', consentEpoch: 0, revocationEpoch: 0, revision: 1, updatedAt: AT },
    epochs: { consent: 0, revocation: 0 }, revoked: [], revocations: [], audit: { count: 0, entries: [] }, terminal: false,
    capabilities: { grantConsent: true, withdrawConsent: false, revoke: true, delete: true },
    requirements: {
      confirm: true, confirmField: 'confirm', confirmMustBeTrue: true, expectedRevisionRequired: true,
      recentAuthRequired: true, recentAuthWindowMs: 300000, recentAuthSatisfied: true,
      recentAuthenticatedAt: '2026-12-25T09:59:00.000Z', recentAuthExpiresAt: '2026-12-25T10:04:00.000Z',
    },
    reauth: null, generatedAt: AT,
    ...overrides,
  };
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
        if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value);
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

  for (const id of ['v3-modal', 'v3-palette', 'v3-toast', 'v3-view', 'v3-queue-ui', 'v3-app', 'v3-modal-box']) {
    const el = makeElement('div'); el.id = id; el.hidden = id !== 'v3-queue-ui' && id !== 'v3-view' && id !== 'v3-app' && id !== 'v3-modal-box';
  }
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
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const sessionStorage = {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    removeItem(k) { this._m.delete(k); },
  };
  const history = { pushState() {}, replaceState() {}, back() {}, forward() {} };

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
    if (pathname === '/api/v1/v7/account-security/status') {
      if (typeof options.onAccountSecurity === 'function') return options.onAccountSecurity({ pathname, method, body: reqBody, raw, url: u, jsonResponse });
      return jsonResponse(statusPayload());
    }
    if (pathname === '/api/v1/workspace-tree') {
      if (typeof options.onWorkspaceTree === 'function') return options.onWorkspaceTree({ pathname, method, body: reqBody, raw, url: u, jsonResponse });
      return jsonResponse({ snapshot: { schemaVersion: 1, items: [], workspaces: [], windows: {}, enabledModes: ['chat', 'code'] } });
    }
    if (typeof options.onOther === 'function') return options.onOther({ pathname, method, body: reqBody, raw, url: u, jsonResponse });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: options.width || 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  let timerSeq = 0;
  const timers = [];
  function fakeSetTimeout(fn, ms) { timerSeq += 1; timers.push({ id: timerSeq, fn, ms, cleared: false }); return timerSeq; }
  function fakeClearTimeout(id) { const entry = timers.find((timer) => timer.id === id); if (entry) entry.cleared = true; }
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion, ...settingsRegistry,
    ...workspaceTree, ...workspaceTreeUi,
    console, URL, URLSearchParams, document, location: loc, localStorage, sessionStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, setInterval() { return 0; }, clearInterval() {},
    innerWidth: options.width || 1200, innerHeight: options.height || 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'ensureShellNavigation', 'ensureAccountUi', 'ensureQueueUi', 'ensureComposerGoalButton', 'bindStatic',
    'loadSettingsAccountSecurity', 'settingsAccountSecurityUi', 'paintSettingsAccountSecurityPanel',
    'workspaceTreeUiAvailable', 'loadWorkspaceTree', 'workspaceTreeStoreState', 'renderSidebarGroupsHtml',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__sidebar = { ${exportNames.join(', ')},
  getSettingsSearchQuery: () => settingsSearchQuery,
  __setView: (view) => { nav = { ...(nav || {}), route: { ...((nav && nav.route) || {}), view } }; },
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

  const setAuth = (patch) => { Object.assign(api.state.auth, patch); };
  return { context, api, document, documentElement, localStorage, storage, fetchCalls, fetchDetails, elements, setAuth,
    getElement: (selector) => elements.get(selector) };
}
function ensureElement(h, id, tag = 'div') {
  let el = h.document.getElementById(id);
  if (!el) { el = h.document.createElement(tag); el.id = id; }
  return el;
}
const accountSecurityRequests = (h) => h.fetchDetails.filter((item) => item.raw.includes('/api/v1/v7/account-security/'));
const workspaceTreeRequests = (h) => h.fetchDetails.filter((item) => new URL(item.raw, 'http://127.0.0.1:3995').pathname === '/api/v1/workspace-tree');

// ---------------------------------------------------------------------------
// F2 — legacy/local Settings auto-load must not call the owner-only ledger.
// ---------------------------------------------------------------------------
test('W761-F2: local/legacy Settings sends NO account-security request; verified signed-in owner still loads the real status', async () => {
  const h = createHarness();
  h.api.__setView('settings');
  h.api.state.auth.settingsOpen = true;
  ensureElement(h, 'v3-account-security-body');
  ensureElement(h, 'v3-account-security-title', 'h3');
  ensureElement(h, 'v3-account-security-refresh', 'button');

  // Legacy/local runtime: /auth/status said unconfigured; nobody is signed in.
  h.setAuth({ phase: 'local', configured: false, blocked: false, locked: false, user: null, reason: 'unconfigured' });
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), false, 'local mode loader returns false');
  assert.equal(accountSecurityRequests(h).length, 0, 'local/legacy mode sends ZERO owner-only account-security requests');
  assert.equal(h.fetchCalls.length, 0, 'no request at all from the blocked gate');
  assert.equal(h.api.settingsAccountSecurityUi.blocked, true, 'the card shows the honest blocked/sign-in note');
  assert.equal(h.api.settingsAccountSecurityUi.status, null);
  const blockedHtml = h.document.getElementById('v3-account-security-body').innerHTML;
  assert.ok(blockedHtml.includes('data-account-security-blocked="1"'));
  assert.match(blockedHtml, /signed-in instance owner session/i, 'local-mode explanation names the verified owner-session requirement');

  // Pending (auth not resolved yet) is equally unauthorized: no request.
  h.setAuth({ phase: 'pending', user: null });
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), false);
  assert.equal(accountSecurityRequests(h).length, 0, 'pending auth state sends nothing');

  // Signed-in NON-owner: kept the existing owner-only refusal, no request.
  h.setAuth({ phase: 'signed_in', configured: true, user: { id: 'u2', name: 'Other', method: 'google', isInstanceOwner: false } });
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), false);
  assert.equal(accountSecurityRequests(h).length, 0, 'signed-in non-owner sends nothing');
  assert.match(h.document.getElementById('v3-account-security-body').innerHTML, /not the instance owner/i);

  // A real signed-in OWNER: the loader still reads the real status route once
  // and paints the server view verbatim.
  h.setAuth({ phase: 'signed_in', configured: true, user: { id: 'u_owner', name: 'Owner', email: 'owner@shall.test', method: 'google', isInstanceOwner: true } });
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true, 'signed-in owner still loads');
  assert.equal(accountSecurityRequests(h).length, 1, 'owner issues exactly one GET status');
  assert.equal(accountSecurityRequests(h)[0].method, 'GET');
  assert.equal(h.api.settingsAccountSecurityUi.blocked, false);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.lifecycleState, 'active');
  const ownerHtml = h.document.getElementById('v3-account-security-body').innerHTML;
  assert.ok(ownerHtml.includes('data-account-security-lifecycle="1">active'));
  assert.ok(ownerHtml.includes('data-account-security-revision="1">1'));
  assert.equal(ownerHtml.includes('data-account-security-blocked'), false);
});

// ---------------------------------------------------------------------------
// F3 — non-owner shell never asks for the owner-only workspace tree.
// ---------------------------------------------------------------------------
test('W761-F3: signed-in non-owner sends ZERO workspace-tree GETs (UI falls back); owner and local/legacy tree reads still work', async () => {
  const h = createHarness();
  // Signed-in non-owner (the v64-provider lane principal: org owner, not instance owner).
  h.setAuth({ phase: 'signed_in', configured: true, blocked: false, locked: false, user: { id: 'u_a', name: 'A', method: 'google', isInstanceOwner: false } });
  assert.equal(h.api.workspaceTreeUiAvailable(), false, 'non-owner is not offered the owner-only workspace tree UI');
  assert.equal(await h.api.loadWorkspaceTree({ silent: true }), null, 'non-owner loader returns null');
  assert.equal(workspaceTreeRequests(h).length, 0, 'non-owner issues ZERO /api/v1/workspace-tree requests');
  assert.equal(h.fetchCalls.length, 0, 'no denied request of any kind');
  assert.equal(h.api.workspaceTreeStoreState().snapshot, null, 'no stale tree snapshot is built for a non-owner');

  // Legacy/local runtime: the single local owner keeps the tree.
  h.setAuth({ phase: 'local', configured: false, user: null });
  assert.equal(h.api.workspaceTreeUiAvailable(), true, 'local/legacy local owner keeps the workspace tree');
  const localModel = await h.api.loadWorkspaceTree({ silent: true });
  assert.ok(localModel, 'local/legacy tree load still returns a model');
  assert.equal(workspaceTreeRequests(h).length, 1, 'local/legacy read hits the tree route once');

  // Signed-in instance owner: the real tree read still works and builds the model.
  h.setAuth({ phase: 'signed_in', configured: true, user: { id: 'u_owner', name: 'Owner', method: 'google', isInstanceOwner: true } });
  assert.equal(h.api.workspaceTreeUiAvailable(), true, 'signed-in owner gets the workspace tree');
  const ownerModel = await h.api.loadWorkspaceTree({ silent: true });
  assert.ok(ownerModel, 'owner tree load still returns a model');
  assert.equal(workspaceTreeRequests(h).length, 2, 'owner read hits the tree route');
  assert.equal(h.api.workspaceTreeStoreState().loaded, true);
});
