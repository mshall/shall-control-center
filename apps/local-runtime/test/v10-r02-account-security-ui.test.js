// V10 R02 / SW-592 — Settings → Account security UI, exercised in a Node VM
// against the REAL v3-client.js source (no browser, no network, no Keychain /
// SecureStore / credentials test; synthetic fixtures only).
//
// The harness is the focused VM pattern used by v10-r02-isolated-restore-ui.
// It boots the real client shell with a mocked fetch: rendering Settings sends
// NOTHING; the status GET happens only when the loader runs (Settings open /
// explicit Refresh); every transition is a POST that only follows an explicit
// confirmation dialog; the request body is exactly {confirm, expectedRevision,
// commandId}; 403 recent-auth-required shows guidance + refreshes; 409
// stale-state refreshes, updates expectedRevision and requires a second
// explicit confirm (no auto-retry); the UI never increments epochs locally and
// never sends an accountId or actor.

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
    if (pathname.startsWith('/api/v1/v7/account-security/')) {
      if (typeof options.onAccountSecurity === 'function') return options.onAccountSecurity({ pathname, method, body: reqBody, raw, url: u, jsonResponse });
      return jsonResponse({ error: 'account security fixture not configured', code: 'test/not-configured' }, 404);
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
    'bootNavigation', 'navigateAction', 'loadCurrentView', 'renderSettings', 'handleViewClick',
    'V7_ACCOUNT_SECURITY', 'V7_ACCOUNT_SECURITY_ACTION_META', 'settingsAccountSecurityUi',
    'settingsAccountSecurityHtml', 'settingsAccountSecurityBodyHtml', 'paintSettingsAccountSecurityPanel',
    'loadSettingsAccountSecurity', 'refreshSettingsAccountSecurity', 'openAccountSecurityConfirm',
    'confirmAccountSecurityAction', 'closeAccountSecurityDialog', 'renderAccountSecurityDialog',
    'accountSecurityDialogHtml', 'accountSecurityStatusView', 'focusAccountSecurityStatus',
    'queueSteerModalHtml', 'queueSteerNoticeHtml',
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
  // W761-F2: the account-security loader now reads only after a verified
  // signed-in owner session exists (local/legacy/pending must not call the
  // owner-only route). This harness exercises the real owner path, so give it
  // the same positive /auth/status + /auth/me outcome the browser has.
  api.state.auth.phase = 'signed_in';
  api.state.auth.configured = true;
  api.state.auth.user = { name: 'Owner', email: 'owner@shall.test', method: 'google', isInstanceOwner: true };
  api.ensureShellNavigation();
  api.ensureAccountUi();
  api.ensureQueueUi();
  api.ensureComposerGoalButton();
  api.bindStatic();

  return {
    context, api, document, documentElement, localStorage, storage, fetchCalls, fetchDetails, elements, window, windowListeners,
    timers,
    getElement: (selector) => elements.get(selector),
    setUrl,
  };
}

function ensureElement(h, id, tag = 'div') {
  let el = h.document.getElementById(id);
  if (!el) { el = h.document.createElement(tag); el.id = id; }
  return el;
}

// ---------------------------------------------------------------------------
// Server-view fixtures mirroring v7AccountSecurityWiring.js status shape.
// ---------------------------------------------------------------------------
const AT = '2026-12-23T10:00:00.000Z';
function statusPayload(overrides = {}) {
  const base = {
    schema: 'shall.v7AccountSecurity.v1', version: 1, operation: 'status', ok: true, ownerOnly: true, readOnly: true,
    actor: { source: 'verified_session', userId: 'u_owner', accountId: 'acc_owner' },
    accountId: 'acc_owner',
    state: { lifecycleState: 'active', consentState: 'not_recorded', consentEpoch: 0, revocationEpoch: 0, revision: 1, updatedAt: AT },
    epochs: { consent: 0, revocation: 0 },
    revoked: [],
    revocations: [],
    audit: { count: 0, entries: [] },
    terminal: false,
    capabilities: { grantConsent: true, withdrawConsent: false, revoke: true, delete: true },
    requirements: {
      confirm: true, confirmField: 'confirm', confirmMustBeTrue: true, expectedRevisionRequired: true,
      recentAuthRequired: true, recentAuthWindowMs: 300000, recentAuthSatisfied: true,
      recentAuthenticatedAt: '2026-12-23T09:59:00.000Z', recentAuthExpiresAt: '2026-12-23T10:04:00.000Z',
    },
    reauth: null,
    generatedAt: AT,
  };
  return { ...base, ...overrides };
}
function auditEntry(action, revisionBefore, revisionAfter, extra = {}) {
  return {
    auditId: `asa_${action}_${revisionAfter}`, at: AT, actor: 'owner:u_owner', action,
    consentEpochBefore: 0, consentEpochAfter: 0, revocationEpochBefore: 0, revocationEpochAfter: 0,
    revisionBefore, revisionAfter, ...extra,
  };
}

// A tiny synthetic server state machine matching the real response contract.
function makeServer(initial = statusPayload()) {
  let view = initial;
  const posts = [];
  const gets = [];
  function onAccountSecurity({ pathname, method, body, jsonResponse }) {
    if (pathname === '/api/v1/v7/account-security/status' && method === 'GET') {
      gets.push({ pathname, method });
      return jsonResponse(view);
    }
    if (method !== 'POST') return jsonResponse({ ok: false, code: 'account-security/method-not-allowed', error: 'method not allowed' }, 405);
    const parsed = body ? JSON.parse(body) : null;
    posts.push({ pathname, parsed });
    const action = pathname.endsWith('/consent/grant') ? 'grantConsent'
      : pathname.endsWith('/consent/withdraw') ? 'withdrawConsent'
        : pathname.endsWith('/revoke') ? 'revoke'
          : pathname.endsWith('/delete') ? 'delete' : null;
    if (!action) return jsonResponse({ ok: false, code: 'account-security/invalid-input', error: 'unknown operation' }, 400);
    if (parsed?.confirm !== true) return jsonResponse({ ok: false, code: 'account-security/confirmation-required', error: 'confirm required' }, 409);
    if (parsed?.expectedRevision !== view.state.revision) {
      return jsonResponse({ ok: false, code: 'account-security/stale-state', error: 'the account security state changed; reload the status and confirm again' }, 409);
    }
    const state = { ...view.state, revision: view.state.revision + 1, updatedAt: AT };
    const epochs = { ...view.epochs };
    const capabilities = { ...view.capabilities };
    let revoked = view.revoked;
    let revocations = view.revocations;
    let terminal = view.terminal;
    let actionName = null;
    if (action === 'grantConsent') {
      epochs.consent += 1; state.consentState = 'granted'; state.consentEpoch = epochs.consent;
      capabilities.grantConsent = false; capabilities.withdrawConsent = true; actionName = 'consent_granted';
    } else if (action === 'withdrawConsent') {
      epochs.consent += 1; epochs.revocation += 1; state.consentState = 'withdrawn';
      state.consentEpoch = epochs.consent; state.revocationEpoch = epochs.revocation;
      capabilities.grantConsent = true; capabilities.withdrawConsent = false; actionName = 'consent_withdrawn';
      revoked = [...revoked, `consent:withdrawn:acc_owner:${epochs.revocation}`];
      revocations = [...revocations, { subjectRef: revoked[revoked.length - 1], reasonCode: 'consent_withdrawn', revokedAt: AT }];
    } else if (action === 'revoke') {
      epochs.revocation += 1; state.lifecycleState = 'revoked'; state.revocationEpoch = epochs.revocation;
      capabilities.grantConsent = false; capabilities.withdrawConsent = false; capabilities.revoke = false; capabilities.delete = false;
      terminal = true; actionName = 'account_revoked';
      revoked = [...revoked, `account:revoked:acc_owner:${epochs.revocation}`];
    } else if (action === 'delete') {
      epochs.revocation += 1; state.lifecycleState = 'deleted'; state.revocationEpoch = epochs.revocation;
      capabilities.grantConsent = false; capabilities.withdrawConsent = false; capabilities.revoke = false; capabilities.delete = false;
      terminal = true; actionName = 'account_deleted';
      revoked = [...revoked, `account:deleted:acc_owner:${epochs.revocation}`];
    }
    view = {
      ...view, operation: action, readOnly: false, applied: true, idempotent: false,
      commandId: parsed.commandId ?? null, action: actionName, at: AT,
      state, epochs, revoked, revocations, terminal, capabilities,
      audit: { count: view.audit.count + 1, entries: [auditEntry(actionName, view.state.revision, state.revision), ...view.audit.entries] },
    };
    return jsonResponse(view);
  }
  return {
    onAccountSecurity, posts, gets,
    get view() { return view; },
    setView(next) { view = next; },
    bumpRevisionOnly() { view = { ...view, state: { ...view.state, revision: view.state.revision + 1 } }; },
  };
}
function freshHarness(server, options = {}) {
  const h = createHarness({ onAccountSecurity: server.onAccountSecurity, ...options });
  h.api.__setView('settings');
  h.api.state.auth.settingsOpen = true;
  ensureElement(h, 'v3-account-security-body');
  ensureElement(h, 'v3-account-security-title', 'h3');
  ensureElement(h, 'v3-account-security-refresh', 'button');
  return h;
}
function securityRequests(h) { return h.fetchDetails.filter((item) => item.raw.includes('/api/v1/v7/account-security/')); }

test('SW-592 UI: Account security card renders accessible owner-only copy with NO request and no auto-submit; status is fetched only by the loader; blocked (403) shows no live state', async () => {
  const server = makeServer();
  const h = freshHarness(server);

  const cardHtml = h.api.settingsAccountSecurityHtml();
  assert.ok(cardHtml.includes('id="v3-settings-account-security"'));
  assert.ok(cardHtml.includes('aria-labelledby="v3-account-security-title"'));
  assert.ok(cardHtml.includes('id="v3-account-security-title"'));
  assert.ok(cardHtml.includes('Owner-only'));
  assert.equal(cardHtml.includes('English only'), false, 'the English-only disclaimer is gone (SW-604 localization)');
  assert.match(cardHtml, /<h3[^>]*>Account security<\/h3>/);
  assert.deepEqual(h.fetchCalls, [], 'rendering the card sends nothing');

  // The settings grid really includes the new section adjacent to Account & Login.
  h.api.renderSettings();
  const settingsHtml = h.document.getElementById('v3-view').innerHTML;
  assert.ok(settingsHtml.includes('id="v3-settings-account-security"'), 'renderSettings renders the account security card');
  assert.ok(settingsHtml.includes('id="v3-account-security-body"'));
  // A signed-in owner also loads the unrelated account-migration status on
  // render (W761-F2 harness uses the real signed-in phase), so scope this to
  // the account-security routes: rendering Settings must not read them.
  assert.deepEqual(securityRequests(h), [], 'rendering Settings does not call account security');

  // Only the loader issues a GET; it never post anything.
  server.setView(statusPayload());
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  assert.equal(server.gets.length, 1);
  assert.deepEqual(server.posts, [], 'loading status never posts');
  assert.deepEqual(securityRequests(h).map((r) => `${r.method} ${new URL(r.raw, 'http://x').pathname}`), ['GET /api/v1/v7/account-security/status']);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.revision, 1);
  assert.equal(h.api.settingsAccountSecurityUi.loaded, true);
  await tick();
  assert.equal(server.gets.length, 1, 'no polling timer re-reads status');
  const rendered = h.document.getElementById('v3-account-security-body').innerHTML;
  for (const needle of ['data-account-security-lifecycle="1">active', 'data-account-security-consent="1">not_recorded',
    'data-account-security-consent-epoch="1">0', 'data-account-security-revocation-epoch="1">0',
    'data-account-security-revision="1">1', 'Grant consent', 'Withdraw consent', 'Revoke account', 'Delete account',
    'aria-haspopup="dialog"', 'aria-describedby="v3-account-security-actions-help"', 'expectedRevision', 'confirm: true',
    'Recent sign-in satisfied']) {
    assert.ok(rendered.includes(needle), `rendered status must include ${needle}`);
  }
  // The read-only status never sends a mutation.
  assert.equal(server.posts.length, 0);
  // No account/actor/session identifiers or tokens are painted.
  for (const secret of ['acc_owner', 'u_owner', 'token', 'cookie']) {
    assert.equal(rendered.includes(secret), false, `rendered HTML must not expose ${secret}`);
  }

  // A signed-in non-owner: the real gate answers 403 -> the section shows the
  // owner-only refusal and drops any live state instead of keeping stale data.
  const blockedServer = { onAccountSecurity: ({ jsonResponse }) => jsonResponse({ error: 'this route is restricted to the instance owner until per-principal authorization is wired', code: 'authz/route-not-wired' }, 403) };
  const blocked = createHarness({ onAccountSecurity: blockedServer.onAccountSecurity });
  blocked.api.__setView('settings');
  ensureElement(blocked, 'v3-account-security-body');
  assert.equal(await blocked.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), false);
  assert.equal(blocked.api.settingsAccountSecurityUi.blocked, true);
  assert.equal(blocked.api.settingsAccountSecurityUi.status, null, 'no live state survives a 403');
  const blockedHtml = blocked.document.getElementById('v3-account-security-body').innerHTML;
  assert.ok(blockedHtml.includes('data-account-security-blocked="1"'));
  assert.ok(blockedHtml.includes('restricted to the instance owner'));
  assert.equal(blockedHtml.includes('data-account-security-summary'), false);
  assert.equal(blocked.api.settingsAccountSecurityUi.actionNotice, null);
});

test('SW-592 UI: status → Grant consent → Withdraw consent → re-grant; each action needs the dialog, sends only confirm/expectedRevision/commandId, and the display is the server view (no local epochs)', async () => {
  const server = makeServer();
  const h = freshHarness(server);
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  assert.deepEqual(server.posts, []);

  // Opening the confirmation dialog sends nothing; it captures the rendered
  // revision and generates a stable commandId.
  const opener = ensureElement(h, 'v3-account-security-grant', 'button');
  h.document.activeElement = opener;
  assert.equal(h.api.openAccountSecurityConfirm('grantConsent'), true);
  assert.deepEqual(server.posts, [], 'opening the dialog must not POST');
  assert.equal(h.api.settingsAccountSecurityUi.dialog.action, 'grantConsent');
  assert.equal(h.api.settingsAccountSecurityUi.dialog.revision, 1);
  assert.match(h.api.settingsAccountSecurityUi.dialog.commandId, /^[A-Za-z0-9._:-]{1,128}$/);
  const dialogHtml = h.api.accountSecurityDialogHtml(h.api.settingsAccountSecurityUi.dialog);
  assert.ok(dialogHtml.includes('id="v3-modal-title"'));
  assert.ok(dialogHtml.includes('Grant account consent?'));
  assert.ok(dialogHtml.includes('id="v3-account-security-confirm"'));
  assert.ok(dialogHtml.includes('id="v3-account-security-cancel"'));
  assert.ok(dialogHtml.includes('data-account-security-dialog-revision="1">1'));
  assert.ok(dialogHtml.includes('Escape cancels'));
  assert.ok(dialogHtml.includes('aria-describedby') === false || dialogHtml.includes('v3-account-security-dialog-desc'));
  // Focus moved into the dialog (the modal box is focused by openModal).
  assert.equal(h.document.activeElement.id, 'v3-modal-box');

  const dialogCommandId = h.api.settingsAccountSecurityUi.dialog.commandId;
  assert.equal(await h.api.confirmAccountSecurityAction(), true);
  assert.equal(server.posts.length, 1);
  assert.equal(server.posts[0].pathname, '/api/v1/v7/account-security/consent/grant');
  assert.deepEqual(Object.keys(server.posts[0].parsed).sort(), ['commandId', 'confirm', 'expectedRevision']);
  assert.equal(server.posts[0].parsed.confirm, true);
  assert.equal(server.posts[0].parsed.expectedRevision, 1);
  assert.equal(server.posts[0].parsed.commandId, dialogCommandId);
  assert.equal(JSON.stringify(server.posts[0].parsed).includes('accountId'), false);
  assert.equal(JSON.stringify(server.posts[0].parsed).includes('actor'), false);
  // The status shown is the server's post-transition view.
  assert.equal(h.api.settingsAccountSecurityUi.status.state.consentState, 'granted');
  assert.equal(h.api.settingsAccountSecurityUi.status.state.revision, 2);
  assert.equal(h.api.settingsAccountSecurityUi.status.epochs.consent, 1);
  assert.equal(h.api.settingsAccountSecurityUi.dialog, null);
  assert.equal(h.document.getElementById('v3-account-security-body').innerHTML.includes('Consent epoch'), true);
  assert.ok(h.document.getElementById('v3-account-security-body').innerHTML.includes('data-account-security-consent-epoch="1">1'));
  assert.equal(h.document.activeElement.id, 'v3-account-security-title', 'after success focus leaves the closed dialog for the refreshed status heading');
  // The grant capability is now false -> the action button is disabled and a
  // second grant dialog cannot be opened at all.
  assert.equal(h.api.openAccountSecurityConfirm('grantConsent'), false);
  assert.equal(h.api.settingsAccountSecurityUi.dialog, null);
  const afterGrant = h.document.getElementById('v3-account-security-body').innerHTML;
  assert.match(afterGrant, /id="v3-account-security-grant"[^>]*disabled/);
  assert.match(afterGrant, /id="v3-account-security-withdraw"[^>]*>/);
  assert.equal(/id="v3-account-security-withdraw"[^>]*disabled/.test(afterGrant), false);

  // Withdraw: the dialog reads the refreshed revision (2) from the rendered state.
  assert.equal(h.api.openAccountSecurityConfirm('withdrawConsent'), true);
  assert.equal(h.api.settingsAccountSecurityUi.dialog.revision, 2);
  assert.equal(await h.api.confirmAccountSecurityAction(), true);
  assert.equal(server.posts.length, 2);
  assert.equal(server.posts[1].pathname, '/api/v1/v7/account-security/consent/withdraw');
  assert.deepEqual(server.posts[1].parsed, { confirm: true, expectedRevision: 2, commandId: h.api.settingsAccountSecurityUi.dialog ? '' : server.posts[1].parsed.commandId });
  assert.equal(h.api.settingsAccountSecurityUi.status.epochs.consent, 2);
  assert.equal(h.api.settingsAccountSecurityUi.status.epochs.revocation, 1);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.consentState, 'withdrawn');
  assert.ok(h.api.settingsAccountSecurityUi.status.revoked.includes('consent:withdrawn:acc_owner:1'));

  // Re-grant adopts the server's new revision again.
  assert.equal(h.api.openAccountSecurityConfirm('grantConsent'), true);
  assert.equal(h.api.settingsAccountSecurityUi.dialog.revision, 3);
  assert.equal(await h.api.confirmAccountSecurityAction(), true);
  assert.equal(server.posts.length, 3);
  assert.equal(server.posts[2].parsed.expectedRevision, 3);
  assert.equal(h.api.settingsAccountSecurityUi.status.epochs.consent, 3);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.revision, 4);
  // All three POSTs sent exactly the three allowed keys.
  for (const post of server.posts) {
    assert.deepEqual(Object.keys(post.parsed).sort(), ['commandId', 'confirm', 'expectedRevision']);
  }

  // Cancel/Escape path: open the withdraw dialog from its opener button, close
  // it without confirming, and the modal's ordinary return-focus restores it.
  const cancelOpener = ensureElement(h, 'v3-account-security-withdraw', 'button');
  h.document.activeElement = cancelOpener;
  assert.equal(h.api.openAccountSecurityConfirm('withdrawConsent'), true);
  const beforeCancel = server.posts.length;
  h.api.closeAccountSecurityDialog();
  assert.equal(server.posts.length, beforeCancel, 'closing the dialog sends nothing');
  assert.equal(h.api.settingsAccountSecurityUi.dialog, null);
  assert.equal(h.document.activeElement, cancelOpener, 'cancel/Escape returns focus to the opener');
});

test('SW-592 UI: 403 recent-auth-required closes the dialog, shows reauth guidance and refreshes the status without writing anything', async () => {
  let statusServed = 0;
  const server = makeServer();
  const h = freshHarness(server);
  // Wrap the handler: the first GET is fresh; the POST is refused with 403
  // recent-auth-required; the following refresh GET reports the stale session.
  const base = server.onAccountSecurity;
  h.context.fetch = async (path, opts = {}) => {
    const raw = String(path);
    h.fetchCalls.push(raw);
    const method = String(opts && opts.method || 'GET').toUpperCase();
    const reqBody = opts && typeof opts.body === 'string' ? opts.body : null;
    h.fetchDetails.push({ raw, method, body: reqBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    if (u.pathname === '/api/v1/v7/account-security/status' && method === 'GET') {
      statusServed += 1;
      if (statusServed === 1) return { ok: true, status: 200, async text() { return JSON.stringify(statusPayload()); } };
      return { ok: true, status: 200, async text() { return JSON.stringify(statusPayload({
        requirements: { confirm: true, confirmField: 'confirm', confirmMustBeTrue: true, expectedRevisionRequired: true, recentAuthRequired: true, recentAuthWindowMs: 300000, recentAuthSatisfied: false, recentAuthenticatedAt: '2026-12-23T09:40:00.000Z', recentAuthExpiresAt: '2026-12-23T09:45:00.000Z' },
        reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' },
      })); } };
    }
    if (u.pathname === '/api/v1/v7/account-security/consent/grant' && method === 'POST') {
      server.posts.push({ pathname: u.pathname, parsed: JSON.parse(reqBody) });
      return { ok: false, status: 403, async text() { return JSON.stringify({ schema: 'shall.v7AccountSecurity.v1', version: 1, ok: false, error: 'fresh authentication is required for this account security action; re-authenticate and retry', code: 'account-security/recent-auth-required', reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' } }); } };
    }
    return base({ pathname: u.pathname, method, body: reqBody, raw, url: u, jsonResponse: (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } }) });
  };

  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  assert.equal(h.api.settingsAccountSecurityUi.status.requirements.recentAuthSatisfied, true);
  assert.equal(h.api.openAccountSecurityConfirm('grantConsent'), true);
  assert.equal(await h.api.confirmAccountSecurityAction(), false);
  assert.equal(server.posts.length, 1);
  assert.equal(h.api.settingsAccountSecurityUi.dialog, null, 'the confirmation dialog closes on the 403');
  assert.equal(h.api.settingsAccountSecurityUi.reauthNeeded, true);
  assert.match(h.api.settingsAccountSecurityUi.actionError, /Recent sign-in required/);
  assert.equal(statusServed, 2, '403 recent-auth-required triggers a status refresh GET');
  assert.equal(h.api.settingsAccountSecurityUi.status.requirements.recentAuthSatisfied, false);
  const html = h.document.getElementById('v3-account-security-body').innerHTML;
  assert.ok(html.includes('data-account-security-reauth-guidance="1"'));
  assert.ok(html.includes('data-account-security-reauth="1"'));
  assert.ok(html.includes('Recent sign-in required'));
  assert.ok(html.includes('Re-authenticate with Google'));
  assert.ok(html.includes('Refresh status'));
  assert.ok(html.includes('data-account-security-action-error="1"'));
  // Nothing was written locally either: the refreshed view is the server's.
  assert.equal(h.api.settingsAccountSecurityUi.status.epochs.consent, 0);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.revision, 1);
  assert.equal(server.posts[0].parsed.confirm, true);
  assert.equal(server.posts[0].parsed.expectedRevision, 1);
});

test('SW-592 UI: 409 stale-state refreshes the status, updates the dialog expectedRevision and requires a second explicit confirm (no auto-retry, same commandId)', async () => {
  const server = makeServer();
  const h = freshHarness(server);
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  assert.equal(h.api.openAccountSecurityConfirm('grantConsent'), true);
  const commandId = h.api.settingsAccountSecurityUi.dialog.commandId;
  // Someone else changed the ledger after the dialog opened: the server is now
  // at revision 2 while the dialog shows revision 1.
  server.bumpRevisionOnly();
  assert.equal(server.view.state.revision, 2);

  assert.equal(await h.api.confirmAccountSecurityAction(), false);
  assert.equal(server.posts.length, 1, 'only the one conflicting POST was sent');
  assert.equal(server.posts[0].parsed.expectedRevision, 1);
  const dialog = h.api.settingsAccountSecurityUi.dialog;
  assert.ok(dialog, 'the dialog stays open for reconfirmation');
  assert.equal(dialog.revision, 2, 'expectedRevision is taken from the refreshed rendered state');
  assert.equal(dialog.busy, false);
  assert.match(dialog.notice.text, /refreshed to revision 2/);
  assert.match(dialog.notice.text, /nothing was written/i);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.revision, 2);
  assert.equal(server.posts.length, 1, 'the stale-state refresh does not auto-retry the POST');
  assert.equal(server.gets.length, 2, 'one extra GET refreshed the status');
  const rendered = h.api.accountSecurityDialogHtml(dialog);
  assert.ok(rendered.includes('data-account-security-dialog-revision="1">2'));
  assert.ok(rendered.includes('data-account-security-dialog-notice="1"'));

  // The owner explicitly confirms again; the same stable commandId is reused
  // and the new expectedRevision is sent.
  assert.equal(await h.api.confirmAccountSecurityAction(), true);
  assert.equal(server.posts.length, 2);
  assert.equal(server.posts[1].parsed.expectedRevision, 2);
  assert.equal(server.posts[1].parsed.commandId, commandId);
  assert.deepEqual(Object.keys(server.posts[1].parsed).sort(), ['commandId', 'confirm', 'expectedRevision']);
  assert.equal(h.api.settingsAccountSecurityUi.status.state.consentState, 'granted');
  assert.equal(h.api.settingsAccountSecurityUi.dialog, null);
});

test('SW-592 UI: revoke and delete are terminal explicit actions from a fresh status; the post-transition view is shown verbatim and never locally incremented', async () => {
  for (const [action, path, lifecycle, expectedAction] of [
    ['revoke', '/api/v1/v7/account-security/revoke', 'revoked', 'account_revoked'],
    ['delete', '/api/v1/v7/account-security/delete', 'deleted', 'account_deleted'],
  ]) {
    const server = makeServer();
    const h = freshHarness(server);
    assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
    assert.equal(h.api.openAccountSecurityConfirm(action), true);
    assert.equal(h.api.settingsAccountSecurityUi.dialog.revision, 1);
    assert.equal(await h.api.confirmAccountSecurityAction(), true);
    assert.equal(server.posts.length, 1);
    assert.equal(server.posts[0].pathname, path);
    assert.deepEqual(Object.keys(server.posts[0].parsed).sort(), ['commandId', 'confirm', 'expectedRevision']);
    assert.equal(server.posts[0].parsed.confirm, true);
    assert.equal(server.posts[0].parsed.expectedRevision, 1);
    assert.equal(server.view.state.lifecycleState, lifecycle);
    assert.equal(server.view.action, expectedAction);
    assert.equal(server.view.epochs.revocation, 1);
    assert.equal(server.view.state.revision, 2);
    // SW-604 (W598-F1): the terminal response clears the live status/actions
    // and signs this browser out into the terminal landing — no dead Delete.
    assert.equal(h.api.settingsAccountSecurityUi.status, null, 'terminal response clears the live status and actions');
    assert.equal(h.api.state.auth.phase, 'signed_out');
    assert.equal(h.api.state.auth.reason, lifecycle === 'revoked' ? 'account-revoked' : 'account-deleted');
    const html = h.document.getElementById('v3-view').innerHTML;
    assert.ok(html.includes(`data-account-terminal-state="account-${lifecycle}"`));
    assert.match(html, new RegExp(`Account ${lifecycle}`, 'i'));
    assert.match(html, /signed out/i);
    assert.match(html, /sign-in is disabled/i);
    assert.match(html, /data-account-terminal-signin="disabled"/);
    assert.equal(html.includes('data-account-security-blocked'), false, 'no misleading owner-only blocked state');
    assert.equal(html.includes('data-account-security-action'), false, 'no dead action/Delete is rendered');
    assert.equal(server.gets.length, 1, 'the terminal response causes no further status read');
  }
});

test('SW-592 UI: Settings click delegation wires the explicit account security controls (a click opens the dialog or refreshes — it never posts)', async () => {
  const server = makeServer();
  const h = freshHarness(server);
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  const click = (dataset) => {
    const el = { dataset, hasAttribute: () => false };
    el.closest = () => el;
    h.api.handleViewClick({ target: el, preventDefault() {} });
  };
  const before = h.fetchDetails.length;
  click({ accountSecurityAction: 'grantConsent' });
  assert.equal(h.api.settingsAccountSecurityUi.dialog?.action, 'grantConsent', 'action click opens the confirmation dialog through the delegated Settings handler');
  assert.equal(h.fetchDetails.length, before, 'opening the dialog sends nothing');
  h.api.closeAccountSecurityDialog();
  assert.equal(h.api.settingsAccountSecurityUi.dialog, null);

  click({ accountSecurityRefresh: '1' });
  await waitFor(() => server.gets.length === 2, 'refresh click sends a status GET');
  assert.equal(server.posts.length, 0, 'the explicit Refresh control never posts');
});

// ---------------------------------------------------------------------------
// SW-604 (W598-F2) — Arabic/RTL localization of the Account security card and
// the Steer button/dialog/notices, through the existing uiText/UI_TEXT_AR
// contract. `dir="auto"` is kept for user-authored guidance.
// ---------------------------------------------------------------------------
test('SW-604 VM Arabic/RTL: account-security card, lifecycle labels, dialog and stale notice are localized through uiText; no English-only copy', async () => {
  const server = makeServer();
  const h = freshHarness(server);
  h.documentElement.lang = 'ar'; h.documentElement.dir = 'rtl';
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  const body = h.document.getElementById('v3-account-security-body').innerHTML;
  for (const expected of ['دورة الحياة', 'الموافقة', 'حقبة الموافقة', 'حقبة الإبطال', 'المراجعة', 'منح الموافقة', 'سحب الموافقة', 'إبطال الحساب', 'حذف الحساب', 'نشط', 'غير مسجّلة']) {
    assert.ok(body.includes(expected), `Arabic account-security body must include ${expected}`);
  }
  assert.equal(body.includes('>Grant consent<'), false, 'the English action label is not painted under ar');
  assert.equal(body.includes('>Lifecycle<'), false, 'the English KPI label is not painted under ar');
  const card = h.api.settingsAccountSecurityHtml();
  assert.ok(card.includes('أمان الحساب'));
  assert.equal(card.includes('Owner-only'), false);
  assert.equal(card.includes('English only'), false);

  assert.equal(h.api.openAccountSecurityConfirm('grantConsent'), true);
  const dialogHtml = h.api.accountSecurityDialogHtml(h.api.settingsAccountSecurityUi.dialog);
  assert.ok(dialogHtml.includes('منح موافقة الحساب؟'));
  assert.ok(dialogHtml.includes('تأكيد منح الموافقة'));
  assert.ok(dialogHtml.includes('المراجعة المتوقعة'));
  assert.equal(dialogHtml.includes('Grant account consent?'), false);

  // A real stale-state round trip shows the localized dialog notice.
  server.bumpRevisionOnly();
  assert.equal(await h.api.confirmAccountSecurityAction(), false);
  const notice = h.api.settingsAccountSecurityUi.dialog?.notice?.text || '';
  assert.match(notice, /تغيّرت حالة أمان الحساب/);
  assert.match(notice, /المراجعة 2/);
  h.api.closeAccountSecurityDialog();
});

test('SW-604 VM Arabic terminal landing: revoke renders the localized signed-out + sign-in-disabled state, hides actions and never says Owner-only', async () => {
  const server = makeServer();
  const h = freshHarness(server);
  h.documentElement.lang = 'ar'; h.documentElement.dir = 'rtl';
  assert.equal(await h.api.loadSettingsAccountSecurity({ reason: 'settings-open' }), true);
  assert.equal(h.api.openAccountSecurityConfirm('revoke'), true);
  assert.equal(await h.api.confirmAccountSecurityAction(), true);
  const html = h.document.getElementById('v3-view').innerHTML;
  assert.ok(html.includes('data-account-terminal-state="account-revoked"'));
  assert.ok(html.includes('تم إبطال الحساب'));
  assert.ok(html.includes('تم تسجيل خروجك'));
  assert.ok(html.includes('تسجيل الدخول معطّل'));
  assert.ok(html.includes('data-account-terminal-signin="disabled"'));
  assert.equal(html.includes('Owner-only'), false);
  assert.equal(html.includes('data-account-security-action'), false);
  assert.equal(h.api.settingsAccountSecurityUi.status, null);
});

test('SW-604 VM Arabic/RTL: Steer dialog/notice copy is Arabic, guidance keeps dir="auto"; English locale keeps the English copy', () => {
  const server = makeServer();
  const h = freshHarness(server);
  h.documentElement.lang = 'ar'; h.documentElement.dir = 'rtl';
  const st = { busy: false, guidance: '', notice: null, reload: false, title: 'طلب اختباري', status: 'queued', revision: 3 };
  const html = h.api.queueSteerModalHtml(st);
  assert.ok(html.includes('هل تريد توجيه هذا الطلب المعلّق؟'));
  assert.ok(html.includes('إرشاد للتشغيل التالي'));
  assert.ok(html.includes('تأكيد التوجيه'));
  assert.ok(html.includes('الاحتفاظ بدون توجيه'));
  assert.match(html, /id="queue-steer-guidance"[^>]*dir="auto"/);
  assert.match(html, /role="group" aria-label="توجيه طلب معلّق"/);
  assert.equal(html.includes('Steer this pending prompt?'), false);
  const notice = h.api.queueSteerNoticeHtml({ tone: 'warning', text: 'نص' }, { reload: true });
  assert.match(notice, /إعادة تحميل الطابور/);
  assert.equal(notice.includes('Reload queue'), false);

  h.documentElement.lang = 'en'; h.documentElement.dir = 'ltr';
  const en = h.api.queueSteerModalHtml(st);
  assert.match(en, /Steer this pending prompt\?/);
  assert.match(en, /Confirm steer/);
  assert.match(en, /id="queue-steer-guidance"[^>]*dir="auto"/);
});
