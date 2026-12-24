// V6.4 A08 — client-side reload / hydration of server-locked and revoked
// sessions (w54 server contract + w47 account UI).
//
// The always-on tests load the real v3-client.js source into a DOM-shim VM
// (imports stripped, the pure experienceRoute module and logo stub injected).
// The opt-in live test at the bottom uses real Chromium, a temp runtime +
// temp SQLite file, and the gated loopback test IdP with two accounts.
//
//   SHALL_V64_AUTH_UI_E2E=1 \
//   SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_AUTH_UI_E2E_EVIDENCE=reports/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js
//
// The live test is skipped by default. It never contacts real Google.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';

const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

const LOCKED_STATUS = Object.freeze({ configured: true, testMode: false, signedIn: false, locked: true, reauthRequired: true });
const USER_NAME = 'Aisha Reload';
const USER_EMAIL = 'aisha.reload@example.invalid';
const IDENTITY_KEY = 'google:google-sub-v64-reload-a';
const ACCOUNT_HINT = Object.freeze({ identityKey: IDENTITY_KEY, name: USER_NAME, email: USER_EMAIL, method: 'google' });
const ME_REAL = Object.freeze({
  signedIn: true,
  principal: {
    accountId: 'acc_reload_a', userId: 'u_reload_a', tenantId: 't_reload', displayName: USER_NAME, email: USER_EMAIL,
    platformRole: 'org_owner', status: 'active', memberships: [], roles: ['org_owner'], isOwner: true,
  },
  session: {
    id: 'sess_aaaabbbbccccdddd', createdAt: '2026-12-22T08:00:00.000Z', lastSeenAt: '2026-12-22T08:05:00.000Z',
    idleExpiresAt: '2026-12-22T08:35:00.000Z', absoluteExpiresAt: '2026-12-22T20:00:00.000Z',
  },
  identity: { provider: 'google', issuer: 'https://accounts.google.com', subject: 'google-sub-v64-reload-a', verifiedAt: '2026-12-22T07:59:00.000Z' },
});
const LOCKED_ME_BODY = Object.freeze({
  error: 'session is locked; re-authenticate with Google', code: 'session/locked', locked: true, reauthRequired: true,
  session: { idTail: 'aabbccdd' }, reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' },
});

// ---------------------------------------------------------------------------
// Static wiring checks
// ---------------------------------------------------------------------------
test('V6.4 A08 static: locked reload, 423, session invalidation and hint wiring are present without dropping preserved surfaces', () => {
  for (const marker of [
    "kind: 'locked'", 'reauthRequired', 'authPayloadLocked', 'authPayloadSessionEnded', 'settleServerLocked',
    'settleSessionEnded', 'AUTH_ACCOUNT_HINT_KEY', 'sessionStorage', 'res.status === 423',
    'data-session-revoke', 'data-auth-action="unlock"', 'sign-out-all', 'data-revoke-device',
    'data-plugin-connection-action="disconnect"', 'provider revocation', 'event.stopPropagation',
    "if (!authContentAllowed()) { el.innerHTML = ''; return; }",
  ]) assert.ok(source.includes(marker), `missing A08 client wiring: ${marker}`);
  // Static source assertions that the auth boundary keeps the existing
  // sidebar / queue / Goals / plugins / shares / migration surfaces.
  for (const marker of [
    'SIDEBAR_PREFERENCES_KEY', 'readSidebarPreferences', 'writeSidebarPreferences', 'loadQueueTray', 'queueUi',
    'loadGoalsView', 'state.goals', 'loadPluginExplorer', 'pluginConnectionDisconnect', 'shareUi',
    'accountMigrationPanelHtml', 'data-revoke-device', 'data-plugin-connection-action="disconnect"',
  ]) assert.ok(source.includes(marker), `preserved surface marker removed: ${marker}`);
  assert.ok(css.includes('.lock-card .lock-account-name'), 'lock overlay account hint has a style');
  assert.ok(css.includes('.lock-account-hint'), 'lock overlay hint wraps without overflow');
  // The reset must not remove durable user preferences.
  const clearMirrors = source.slice(source.indexOf('function clearAccountMirrors()'), source.indexOf('function applyAccountScope('));
  for (const key of ['shall.v3.theme', 'shall.v3.locale', 'shall.v3.autoLockMinutes', 'shall.v3.sidebar.preferences', 'shall.v3.pluginDiscover', 'shall.v3.modelId']) {
    assert.ok(!clearMirrors.includes(key), `account mirror clear must not remove preference ${key}`);
  }
});

// ---------------------------------------------------------------------------
// DOM-shim VM harness (real v3-client.js source, imports stripped)
// ---------------------------------------------------------------------------
function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const focusedIds = [];
  let document;
  const register = (selector, el) => elements.set(selector, el);
  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
      firstChild: null, parentNode: null, checked: false, inert: false,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this[`attr:${name}`] = String(value); },
      getAttribute(name) { return this[`attr:${name}`] ?? null; },
      removeAttribute(name) { delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { if (type === 'click' && typeof el.onclick === 'function') el.onclick(event); for (const fn of listeners.get(type) || []) fn(event); },
      appendChild() {}, insertBefore() {},
      remove() { if (id) elements.delete(`#${id}`); },
      focus() { focusedIds.push(el.id); if (document) document.activeElement = el; },
      blur() {}, click() {}, scrollIntoView() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; },
      contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) register(`#${value}`, el); },
    });
    return el;
  }

  // These start hidden in the real shell; the shim must not pretend a modal is open.
  for (const id of ['v3-modal', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
  const interactiveIds = new Map();
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    const alias = interactiveIds.get(selector);
    const el = makeElement('div');
    el.id = selector.startsWith('#') ? selector.slice(1) : '';
    if (alias) register(selector, alias); else { register(selector, el); if (el.id) interactiveIds.set(selector, el); }
    return elements.get(selector);
  }
  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
    body: makeElement('body'),
    head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const assignCalls = [];
  loc.assign = (url) => { assignCalls.push(url); };
  loc.reload = () => { assignCalls.push('__reload__'); };
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl(options.url || '/v3');

  function makeStore(initial) {
    const map = new Map(Object.entries(initial || {}));
    return {
      map,
      getItem(key) { return map.has(key) ? map.get(key) : null; },
      setItem(key, value) { map.set(key, String(value)); },
      removeItem(key) { map.delete(key); },
      get length() { return map.size; },
      key(index) { return [...map.keys()][index] ?? null; },
    };
  }
  const localStorage = makeStore(options.storage);
  const sessionStorage = makeStore(options.sessionStorage);
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  const calls = [];
  const fetchCalls = [];
  const data = {
    workspaces: options.workspaces ?? [
      { id: 'w1', name: 'Alpha', isDefault: true, status: 'active' },
      { id: 'w2', name: 'Beta', isDefault: false, status: 'active' },
    ],
    projects: options.projects ?? { w1: [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }], w2: [{ id: 'p2', workspaceId: 'w2', name: 'Beta One' }] },
    conversations: options.conversations ?? { p1: [{ id: 'c1', projectId: 'p1', title: 'First chat', folder: null }] },
  };
  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  function respond(spec) {
    if (spec === undefined) return jsonResponse({ error: 'not found' }, 404);
    if (spec instanceof Error) throw spec;
    if (typeof spec === 'number') return jsonResponse({ error: `HTTP ${spec}` }, spec);
    if (spec && typeof spec === 'object' && ('httpStatus' in spec || 'body' in spec)) return jsonResponse(spec.body === undefined ? {} : spec.body, spec.httpStatus ?? 200);
    return jsonResponse(spec, 200);
  }
  const auth = {
    status: options.authStatus ?? { httpStatus: 404, body: { error: 'not found' } },
    me: options.authMe ?? { httpStatus: 401, body: { error: 'unauthenticated' } },
    start: options.authStart ?? { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test.apps.googleusercontent.com&state=s1', expiresAt: '2026-12-22T09:00:00.000Z' },
    logout: options.authLogout ?? { ok: true, signedIn: false },
    lock: options.authLock ?? { httpStatus: 404, body: { error: 'not implemented' } },
    sessions: options.authSessions ?? { httpStatus: 404, body: { error: 'not implemented' } },
    sessionRevoke: options.authSessionRevoke ?? { httpStatus: 404, body: { error: 'not implemented' } },
    health: options.health ?? { status: 'ok', time: '2026-12-22T08:00:00Z' },
  };
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    fetchCalls.push(raw);
    let parsedBody = null; if (typeof opts.body === 'string') { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    calls.push({ path: raw, method: (opts.method || 'GET').toUpperCase(), body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (pathname === '/api/v1/auth/status') return respond(auth.status);
    if (pathname === '/api/v1/auth/me') return respond(auth.me);
    if (pathname === '/api/v1/auth/google/start') return respond(auth.start);
    if (pathname === '/api/v1/auth/logout') return respond(auth.logout);
    if (pathname === '/api/v1/auth/lock') return respond(auth.lock);
    if (pathname === '/api/v1/auth/sessions') return respond(auth.sessions);
    const revokeMatch = /^\/api\/v1\/auth\/sessions\/([^/]+)\/revoke$/.exec(pathname);
    if (revokeMatch) {
      const spec = typeof auth.sessionRevoke === 'function' ? auth.sessionRevoke(decodeURIComponent(revokeMatch[1]), { method: (opts.method || 'GET').toUpperCase(), body: parsedBody }) : auth.sessionRevoke;
      return respond(spec);
    }
    if (pathname === '/api/v1/health') return respond(auth.health);
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: data.workspaces });
    if (pathname === '/api/v1/projects') {
      const workspaceId = u.searchParams.get('workspaceId');
      if (!workspaceId) return jsonResponse({ error: 'workspaceId required in this test' }, 400);
      return jsonResponse({ projects: data.projects[workspaceId] || [] });
    }
    if (pathname === '/api/v1/conversations') return jsonResponse({ projectId: u.searchParams.get('projectId'), conversations: data.conversations[u.searchParams.get('projectId')] || [] });
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) return jsonResponse({ messages: [], conversation: { id: decodeURIComponent(pathname.split('/')[5]) } });
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 0 }, items: [] });
    if (pathname === '/api/v1/prompts') return jsonResponse({ runs: [] });
    if (pathname === '/api/v1/workforce/roles') return jsonResponse({ roles: [] });
    if (pathname === '/api/v1/models') return jsonResponse({ models: [] });
    if (pathname === '/api/v1/backlogs') return jsonResponse({ backlogs: [] });
    if (pathname === '/api/v1/backlog/items') return jsonResponse({ items: [] });
    if (pathname === '/api/v1/test/protected') return jsonResponse({ ok: true });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const timers = new Map(); let timerId = 0;
  const context = vm.createContext({
    ...routeModel, console, URL, URLSearchParams, document, location: loc, localStorage, sessionStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) } }, FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout(fn, ms) { timerId += 1; timers.set(timerId, { fn, ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = source.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = source.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exports = [
    'state', 'init', 'resolveAccount', 'retryAccountResolution', 'normalizeAuthStatus', 'api', 'handleAuthAction',
    'lockShall', 'settleServerLocked', 'settleSessionEnded', 'finishSignedOut', 'performSignOut', 'renderLockScreen',
    'renderAccountFooter', 'openAccountSessionsModal', 'loadAccountSessionsIntoModal', 'revokeAccountSession',
    'startGoogleSignIn', 'authPayloadLocked', 'authPayloadSessionEnded', 'readAccountHint', 'rememberAccountHint',
    'clearAccountHint', 'removeLockScreen', 'renderChat', 'renderNav', 'renderPrimaryTabs', 'renderAuthScreen',
    'authIsSignedIn', 'authContentAllowed', 'accountHintFromUser', 'accountFooterCopy', 'renderAuthLandingHtml',
    'openAccountMenu', 'closeAccountMenu', 'renderAccountMenu', 'accountMenuHtml', 'applyAccountScope',
    'openSignOutModal', 'authSessionRowHtml', 'clearAccountMirrors', 'ensureShellNavigation', 'ensureAccountUi', 'bindStatic',
    'setView', 'loadCurrentView',
  ];
  const script = `${source.slice(start, stop)}\n;globalThis.__authReload = { ${exports.join(', ')}, getNav: () => nav, getNavContext: () => navContext };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__authReload;
  api.ensureShellNavigation();
  api.ensureAccountUi();
  api.bindStatic();
  return { context, api, elements, document, loc, assignCalls, storage: localStorage, sessionStorage, historyCalls, fetchCalls, calls, windowListeners, data, auth, focusedIds, timers };
}

const tick = async (n = 12) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

// ---------------------------------------------------------------------------
// VM behaviour tests
// ---------------------------------------------------------------------------
test('V6.4 A08 VM: w54 locked status is a lock, not the signed-out landing; legacy shapes still normalize', () => {
  const h = createHarness();
  const n = h.api.normalizeAuthStatus;
  const locked = n(LOCKED_STATUS);
  assert.equal(locked.kind, 'locked'); assert.equal(locked.locked, true);
  assert.equal(locked.reauthRequired, true); assert.equal(locked.configured, true);
  assert.equal(n({ configured: true, signedIn: false, locked: true }).kind, 'locked');
  assert.equal(n({ configured: true, signedIn: false, reauthRequired: true }).kind, 'locked');
  // Historical w47 expectations stay intact.
  const legacyLocked = n({ status: 'locked' });
  assert.equal(legacyLocked.kind, 'signed_in'); assert.equal(legacyLocked.locked, true);
  assert.equal(n({ configured: true, signedIn: false }).kind, 'signed_out');
  assert.equal(n({ configured: false, signedIn: false }).kind, 'local');
  assert.equal(n({ configured: true, signedIn: true }).kind, 'signed_in');

  assert.equal(h.api.authPayloadLocked({ code: 'session/locked', locked: true, reauthRequired: true }), true);
  assert.equal(h.api.authPayloadLocked({ code: 'session/locked' }), true);
  assert.equal(h.api.authPayloadLocked({ locked: true }), false, 'a bare locked flag on an unrelated body is not enough');
  assert.equal(h.api.authPayloadLocked({ ok: false }), false);
  for (const code of ['session/revoked', 'session/invalid', 'session/expired-idle', 'session/expired-absolute', 'auth/not-signed-in']) {
    assert.equal(h.api.authPayloadSessionEnded({ code }), true, code);
  }
  assert.equal(h.api.authPayloadSessionEnded({ code: 'auth/forbidden' }), false);

  // The display hint lives in sessionStorage only (per tab, never a credential).
  h.api.rememberAccountHint({ name: USER_NAME, email: USER_EMAIL, identityKey: IDENTITY_KEY, method: 'google' });
  assert.equal(h.api.readAccountHint().name, USER_NAME);
  assert.ok(h.sessionStorage.getItem('shall.v3.accountHint'));
  assert.equal(h.storage.getItem('shall.v3.accountHint'), null);
  h.api.clearAccountHint();
  assert.equal(h.api.readAccountHint(), null);
});

test('V6.4 A08 VM: a reload with the w54 locked status shows the lock overlay with the account hint and boots no protected data', async () => {
  const h = createHarness({
    authStatus: { httpStatus: 200, body: LOCKED_STATUS },
    sessionStorage: { 'shall.v3.accountHint': JSON.stringify(ACCOUNT_HINT) },
    storage: {
      'shall.v3.project': 'p1', 'shall.v3.draft.p1.new.chat': 'private draft', 'shall.v3.conversation.p1': 'c1',
      'shall.v3.theme': 'dark', 'shall.v3.locale': 'ar', 'shall.v3.autoLockMinutes': '15',
      'shall.v3.sidebar.preferences': '{"collapsed":["pins"]}', 'shall.v3.pluginDiscover': '{"tab":"catalog"}',
      'shall.v3.modelId': 'auto',
    },
  });
  await h.api.init();
  const a = h.api.state.auth;
  assert.equal(a.phase, 'locked');
  assert.equal(a.locked, true); assert.equal(a.lockMode, 'server'); assert.equal(a.blocked, true);
  assert.equal(a.user, null); assert.equal(a.session, null); assert.equal(a.policy, null);
  assert.equal(a.lockHint.name, USER_NAME); assert.equal(a.lockHint.email, USER_EMAIL);
  assert.ok(a.epoch >= 1, 'the lock hydration bumps the auth epoch');
  assert.equal(h.api.getNav(), null);
  assert.ok(h.sessionStorage.getItem('shall.v3.accountHint'), 'the per-tab display hint survives the lock');
  const lock = h.elements.get('#v3-lock-screen');
  assert.ok(lock && lock.innerHTML.includes('Vanthor is locked'));
  assert.ok(lock.innerHTML.includes('Unlock with Google'));
  assert.ok(lock.innerHTML.includes(USER_NAME) && lock.innerHTML.includes(USER_EMAIL));
  assert.ok(lock.innerHTML.includes('Last verified account in this browser tab'));
  assert.ok(lock.innerHTML.includes('display hint only'));
  assert.ok(lock.innerHTML.includes('The runtime confirmed this session is locked'));
  assert.equal(h.elements.get('#v3-app').inert, true);
  assert.equal(h.elements.get('#v3-app').classList.contains('auth-blocked'), true);
  assert.equal(h.elements.get('#v3-bottom').hidden, true);
  assert.ok(!h.elements.get('#v3-view').innerHTML.includes('Alpha One'), 'no old workspace content in the view');
  for (const prefix of ['/api/v1/workspaces', '/api/v1/projects', '/api/v1/conversations', '/api/v1/inbox', '/api/v1/prompts', '/api/v1/permissions', '/api/v1/workforce', '/api/v1/models', '/api/v1/goals', '/api/v1/queue', '/api/v1/backlogs']) {
    assert.ok(!h.fetchCalls.some((url) => url.startsWith(prefix)), `locked reload must not load ${prefix}`);
  }
  assert.ok(!h.fetchCalls.includes('/api/v1/auth/me'), 'locked status hydrates without calling /me');
  assert.equal(h.api.state.workspaces.length, 0); assert.equal(h.api.state.projects.length, 0);
  // Workspace reload mirrors are cleared at the lock boundary; durable user
  // settings (theme/locale/auto-lock/sidebar/plugin/model) are preserved.
  for (const key of ['shall.v3.project', 'shall.v3.draft.p1.new.chat', 'shall.v3.conversation.p1', 'shall.v3.accountScope']) {
    assert.ok(!h.storage.map.has(key), `lock clears workspace mirror ${key}`);
  }
  for (const key of ['shall.v3.theme', 'shall.v3.locale', 'shall.v3.autoLockMinutes', 'shall.v3.sidebar.preferences', 'shall.v3.pluginDiscover', 'shall.v3.modelId']) {
    assert.ok(h.storage.map.has(key), `lock preserves setting ${key}`);
  }

  // Unlock posts the server-bound re-auth intent (never a plain sign-in).
  await h.api.handleAuthAction('unlock');
  const startCall = h.calls.filter((c) => c.path === '/api/v1/auth/google/start').at(-1);
  assert.ok(startCall && startCall.method === 'POST');
  assert.deepEqual(startCall.body, { returnTo: '/v3', channel: 'web', intent: 'reauth', reauth: true, prompt: 'select_account' });
  assert.equal(h.assignCalls.length, 1);
  assert.ok(h.assignCalls[0].startsWith('https://accounts.google.com/'));
  assert.equal(a.busy, null);

  // Re-auth completes in Google and the callback returns to /v3: the fresh
  // load verifies /me, leaves the lock behind and boots the workspace.
  h.auth.status = { configured: true, testMode: false, signedIn: true };
  h.auth.me = ME_REAL;
  await h.api.retryAccountResolution();
  const b = h.api.state.auth;
  assert.equal(b.phase, 'signed_in'); assert.equal(b.locked, false); assert.equal(b.blocked, false);
  assert.equal(b.user.email, USER_EMAIL); assert.equal(b.user.identityKey, IDENTITY_KEY);
  assert.equal(b.lockHint, null);
  assert.equal(h.elements.has('#v3-lock-screen'), false, 'the lock overlay is removed after verified re-auth');
  assert.equal(h.elements.get('#v3-app').inert, false);
  assert.ok(h.api.getNav(), 'workspace boots after re-auth');
  assert.ok(h.fetchCalls.includes('/api/v1/projects?workspaceId=w1'));
  assert.equal(h.api.readAccountHint().email, USER_EMAIL);
});

test('V6.4 A08 VM: status signed-in then a 401 session/locked from /me hydrates the same lock without loading the workspace', async () => {
  const h = createHarness({
    authStatus: { configured: true, testMode: false, signedIn: true },
    authMe: { httpStatus: 401, body: LOCKED_ME_BODY },
    sessionStorage: { 'shall.v3.accountHint': JSON.stringify(ACCOUNT_HINT) },
  });
  await h.api.init();
  const a = h.api.state.auth;
  assert.equal(a.phase, 'locked'); assert.equal(a.locked, true); assert.equal(a.lockMode, 'server');
  assert.equal(a.user, null); assert.equal(a.blocked, true);
  assert.equal(a.lockSession.idTail, 'aabbccdd');
  assert.equal(a.reauth.start, '/api/v1/auth/google/start');
  const lock = h.elements.get('#v3-lock-screen');
  assert.ok(lock.innerHTML.includes('Vanthor is locked'));
  assert.ok(lock.innerHTML.includes('Locked session …aabbccdd'));
  assert.ok(lock.innerHTML.includes(USER_NAME));
  assert.ok(!h.fetchCalls.includes('/api/v1/workspaces'));
  assert.ok(!h.fetchCalls.some((url) => url.startsWith('/api/v1/projects')));
  assert.equal(h.api.getNav(), null);
});

test('V6.4 A08 VM: a 423 data response turns the in-memory verified view into the server lock, clears state and rejects late responses', async () => {
  const h = createHarness({ sessionStorage: { 'shall.v3.accountHint': JSON.stringify(ACCOUNT_HINT) } });
  const a = h.api.state.auth;
  a.phase = 'signed_in'; a.blocked = false; a.user = h.api.accountHintFromUser(ACCOUNT_HINT); a.epoch = 4;
  h.api.state.workspaces = [{ id: 'w1', name: 'Alpha' }];
  h.api.state.projects = [{ id: 'p1', name: 'Alpha One' }];
  h.api.state.messages = [{ id: 'm1', text: 'previous account message' }];

  // A request that was in flight before the lock boundary must be ignored when
  // its response lands after the lock (auth/epoch-changed).
  let releaseLate;
  const lateResponse = new Promise((resolve) => { releaseLate = resolve; });
  const baseFetch = h.context.fetch;
  h.context.fetch = async (path, opts) => {
    if (String(path) === '/api/v1/test/late') {
      const res = await lateResponse;
      return { ok: true, status: 200, async text() { return JSON.stringify(res); } };
    }
    if (String(path) === '/api/v1/test/locked') {
      return { ok: false, status: 423, async text() { return JSON.stringify({ error: 'session is locked; re-authenticate with Google', code: 'session/locked', locked: true, reauthRequired: true, session: { idTail: 'aabbccdd' }, reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' } }); } };
    }
    return baseFetch(path, opts);
  };
  const late = h.api.api('/api/v1/test/late');
  await assert.rejects(h.api.api('/api/v1/test/locked'), (error) => error.status === 423 && error.data.code === 'session/locked');
  assert.equal(a.locked, true); assert.equal(a.phase, 'locked'); assert.equal(a.lockMode, 'server');
  assert.equal(a.blocked, true); assert.equal(a.user, null); assert.equal(h.api.getNav(), null);
  assert.ok(a.epoch > 4, 'the auth epoch bumps at the 423 boundary');
  assert.equal(h.api.state.workspaces.length, 0); assert.equal(h.api.state.projects.length, 0); assert.equal(h.api.state.messages.length, 0);
  assert.equal(h.elements.get('#v3-view').innerHTML, '', 'the old workspace DOM is cleared');
  assert.ok(h.elements.get('#v3-lock-screen').innerHTML.includes('Vanthor is locked'));
  assert.equal(h.elements.get('#v3-app').inert, true);
  assert.ok(h.elements.get('#v3-lock-screen').innerHTML.includes(USER_NAME));
  assert.equal(a.lockSession.idTail, 'aabbccdd');
  // A simultaneous second 423 must not start a new epoch/boot; the first
  // transition owns the lock state.
  await assert.rejects(h.api.api('/api/v1/test/locked'));
  assert.equal(a.locked, true);
  releaseLate({ secret: 'late old-account payload' });
  await assert.rejects(late, (error) => error.code === 'auth/epoch-changed' && error.status === 401);
  assert.equal(a.locked, true);
  assert.equal(h.elements.get('#v3-view').innerHTML, '');
});

test('V6.4 A08 VM: a 401 session/revoked data response ends the session view, bumps the epoch and clears old data and the display hint', async () => {
  const h = createHarness({
    sessionStorage: { 'shall.v3.accountHint': JSON.stringify(ACCOUNT_HINT) },
    storage: { 'shall.v3.project': 'p1', 'shall.v3.draft.p1.new.chat': 'private draft', 'shall.v3.theme': 'dark', 'shall.v3.autoLockMinutes': '15' },
  });
  const a = h.api.state.auth;
  a.phase = 'signed_in'; a.blocked = false; a.user = h.api.accountHintFromUser(ACCOUNT_HINT); a.epoch = 2; a.locked = false;
  h.api.state.workspaces = [{ id: 'w1', name: 'Alpha' }];
  h.api.state.projects = [{ id: 'p1', name: 'Alpha One' }];
  h.api.state.messages = [{ id: 'm1', text: 'previous account prompt' }];
  h.context.fetch = async () => ({ ok: false, status: 401, async text() { return JSON.stringify({ error: 'not signed in', code: 'session/revoked' }); } });
  await assert.rejects(h.api.api('/api/v1/test/protected'), (error) => error.status === 401 && error.data.code === 'session/revoked');
  assert.equal(a.phase, 'signed_out'); assert.equal(a.locked, false); assert.equal(a.blocked, true); assert.equal(a.user, null);
  assert.ok(a.epoch > 2, 'the session-ended boundary bumps the auth epoch');
  assert.equal(h.api.getNav(), null);
  assert.equal(h.api.state.workspaces.length, 0); assert.equal(h.api.state.projects.length, 0); assert.equal(h.api.state.messages.length, 0);
  assert.equal(h.api.readAccountHint(), null);
  assert.ok(!h.storage.map.has('shall.v3.project'));
  assert.ok(!h.storage.map.has('shall.v3.draft.p1.new.chat'));
  assert.equal(h.storage.map.get('shall.v3.theme'), 'dark');
  assert.equal(h.storage.map.get('shall.v3.autoLockMinutes'), '15');
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('Sign in to open your workspace'));
  assert.ok(view.includes('This session was revoked') || view.includes('no longer valid'));
  assert.ok(!view.includes('previous account prompt'));
  assert.ok(!view.includes('Alpha One'));
  assert.equal(h.api.getNav(), null);
});

test('V6.4 A08 VM: a view loader that swallows its 423 cannot paint a stale Queue/Progress view after the lock transition', async () => {
  const h = createHarness({
    authStatus: { configured: true, testMode: false, signedIn: true },
    authMe: ME_REAL,
  });
  await h.api.init();
  assert.equal(h.api.state.auth.phase, 'signed_in');
  const baseFetch = h.context.fetch;
  h.context.fetch = async (path, opts) => {
    let pathname = String(path); try { pathname = new URL(String(path), 'http://127.0.0.1:3995').pathname; } catch { /* keep */ }
    if (pathname === '/api/v1/progress') {
      return { ok: false, status: 423, async text() { return JSON.stringify({ error: 'session is locked; re-authenticate with Google', code: 'session/locked', locked: true, reauthRequired: true, session: { idTail: 'aabbccdd' } }); } };
    }
    return baseFetch(path, opts);
  };
  await h.api.setView('progress');
  await tick();
  const a = h.api.state.auth;
  assert.equal(a.locked, true);
  assert.equal(a.phase, 'locked');
  assert.equal(a.lockMode, 'server');
  assert.equal(h.api.getNav(), null);
  assert.equal(h.elements.get('#v3-view').innerHTML, '', 'loadCurrentView clears any loader paint after the auth boundary');
  assert.ok(h.elements.get('#v3-lock-screen').innerHTML.includes('Vanthor is locked'));
  assert.ok(!h.elements.get('#v3-view').innerHTML.includes('Progress'));
  assert.ok(!h.elements.get('#v3-view').innerHTML.includes('Could not load this view'));
});

test('V6.4 A08 VM: lockShall clears workspace state/mirrors, keeps the per-tab hint, shows the locked account and preserves settings; sign-out everywhere still works', async () => {
  const h = createHarness({
    authStatus: { configured: true, testMode: false, signedIn: true },
    authMe: ME_REAL,
    authLock: { locked: true, lockedAt: '2026-12-22T08:10:00.000Z', session: { idTail: 'aabbccdd' }, reauth: { start: '/api/v1/auth/google/start', intent: 'reauth' } },
    authLogout: { ok: true, signedIn: false, scope: 'all', everywhere: true, revokedAll: true, revokedCount: 2 },
    storage: { 'shall.v3.project': 'p1', 'shall.v3.draft.p1.new.chat': 'draft before lock', 'shall.v3.theme': 'dark', 'shall.v3.locale': 'ar', 'shall.v3.autoLockMinutes': '15', 'shall.v3.sidebar.preferences': '{"favorites":["p1"]}' },
  });
  await h.api.init();
  assert.ok(h.api.getNav());
  const epochBefore = h.api.state.auth.epoch;
  await h.api.lockShall('manual');
  const a = h.api.state.auth;
  assert.equal(a.phase, 'locked'); assert.equal(a.locked, true); assert.equal(a.lockMode, 'server'); assert.equal(a.blocked, true);
  assert.equal(a.user, null); assert.equal(a.session, null);
  assert.equal(a.lockHint.name, USER_NAME);
  assert.equal(a.lockSession.idTail, 'aabbccdd');
  assert.ok(a.epoch > epochBefore);
  assert.equal(h.api.getNav(), null);
  assert.equal(h.api.state.workspaces.length, 0); assert.equal(h.api.state.messages.length, 0);
  assert.equal(h.elements.get('#v3-view').innerHTML, '');
  assert.equal(h.elements.get('#v3-app').inert, true);
  const lockHtml = h.elements.get('#v3-lock-screen').innerHTML;
  assert.ok(lockHtml.includes(USER_NAME) && lockHtml.includes(USER_EMAIL));
  assert.ok(lockHtml.includes('Locked session …aabbccdd'));
  assert.ok(lockHtml.includes('The runtime confirmed this session is locked'));
  assert.ok(h.sessionStorage.getItem('shall.v3.accountHint'), 'hint survives so reload can label the lock');
  for (const key of ['shall.v3.project', 'shall.v3.draft.p1.new.chat']) assert.ok(!h.storage.map.has(key));
  for (const key of ['shall.v3.theme', 'shall.v3.locale', 'shall.v3.autoLockMinutes', 'shall.v3.sidebar.preferences']) assert.ok(h.storage.map.has(key), `settings preserved: ${key}`);
  // The lock state cannot boot, open the palette or hit a workspace API.
  h.auth.status = LOCKED_STATUS;
  assert.equal(await h.api.retryAccountResolution().then(() => h.api.state.auth.locked), true);
  h.api.openAccountMenu();
  assert.equal(h.api.state.auth.menuOpen, false, 'lock disables the account menu');
  // Unlock still posts reauth intent after a lock request.
  await h.api.handleAuthAction('unlock');
  const start = h.calls.filter((c) => c.path === '/api/v1/auth/google/start').at(-1);
  assert.deepEqual(start.body, { returnTo: '/v3', channel: 'web', intent: 'reauth', reauth: true, prompt: 'select_account' });
  // Sign out from the lock screen clears the hint and lands signed out.
  const beforeOut = a.epoch;
  assert.equal(await h.api.performSignOut('here'), true);
  assert.equal(a.phase, 'signed_out'); assert.equal(a.locked, false); assert.equal(a.user, null);
  assert.ok(a.epoch > beforeOut);
  assert.equal(h.api.readAccountHint(), null);
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('Sign in to open your workspace'));
  assert.equal(h.elements.has('#v3-lock-screen'), false);
  // Sign out everywhere uses the w54 confirmation and still clears this tab.
  h.auth.status = { configured: true, testMode: false, signedIn: true };
  h.auth.me = ME_REAL;
  await h.api.resolveAccount();
  h.api.state.auth.blocked = false;
  h.api.rememberAccountHint(ACCOUNT_HINT);
  assert.equal(await h.api.performSignOut('all'), true);
  const logout = h.calls.filter((c) => c.path === '/api/v1/auth/logout').at(-1);
  assert.deepEqual(logout.body, { scope: 'all', everywhere: true });
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.notice, null);
  assert.equal(h.elements.get('#v3-toast').textContent, 'Signed out everywhere.');
  assert.equal(h.api.readAccountHint(), null);
});

test('V6.4 A08 VM: the sessions modal lists the real w54 tails, revokes a non-current session and refreshes the list without signing this browser out', async () => {
  const h = createHarness({
    authStatus: { configured: true, testMode: false, signedIn: true },
    authMe: ME_REAL,
    authSessions: { sessions: [
      { id: 'aabbccdd', idTail: 'aabbccdd', current: true, createdAt: '2026-12-22T08:00:00.000Z', lastSeenAt: '2026-12-22T08:05:00.000Z', idleExpiresAt: '2026-12-22T08:35:00.000Z', absoluteExpiresAt: '2026-12-22T20:00:00.000Z', expiresAt: '2026-12-22T20:00:00.000Z' },
      { id: '11223344', idTail: '11223344', current: false, createdAt: '2026-12-22T07:00:00.000Z', lastSeenAt: '2026-12-22T07:50:00.000Z', idleExpiresAt: '2026-12-22T08:20:00.000Z', absoluteExpiresAt: '2026-12-22T19:00:00.000Z', expiresAt: '2026-12-22T19:00:00.000Z' },
    ] },
    authSessionRevoke: (id) => {
      if (id === '11223344') {
        h.auth.sessions = { sessions: [
          { id: 'aabbccdd', idTail: 'aabbccdd', current: true, createdAt: '2026-12-22T08:00:00.000Z', lastSeenAt: '2026-12-22T08:05:00.000Z', idleExpiresAt: '2026-12-22T08:35:00.000Z', absoluteExpiresAt: '2026-12-22T20:00:00.000Z', expiresAt: '2026-12-22T20:00:00.000Z' },
        ] };
        return { ok: true, revoked: true, alreadyRevoked: false, current: false, cleared: false, signedIn: true, scope: 'session', session: { id: '11223344', idTail: '11223344', current: false } };
      }
      return { httpStatus: 404, body: { error: 'not found', code: 'session/not-found' } };
    },
  });
  await h.api.init();
  assert.equal(h.api.state.auth.phase, 'signed_in');
  const epochBefore = h.api.state.auth.epoch;
  await h.api.handleAuthAction('sessions');
  let body = h.elements.get('#v3-sessions-body').innerHTML;
  assert.ok(body.includes('This browser'));
  assert.ok(body.includes('aabbccdd') && body.includes('11223344'));
  assert.equal(body.split('aabbccdd').length - 1, 1, 'the current session row is shown once, not duplicated between Current session and Account sessions');
  assert.ok(body.includes('data-session-revoke="11223344"'), 'non-current w54 id tail gets a revoke control');
  assert.ok(!body.includes('data-session-revoke="aabbccdd"'), 'the current session gets no revoke button');
  assert.ok(body.includes('started') && body.includes('last seen') && body.includes('expires'));
  const revoke = await h.api.revokeAccountSession('11223344');
  assert.equal(revoke, true);
  assert.ok(h.calls.some((c) => c.method === 'POST' && c.path === '/api/v1/auth/sessions/11223344/revoke'));
  body = h.elements.get('#v3-sessions-body').innerHTML;
  assert.ok(!body.includes('data-session-revoke="11223344"'), 'the revoked row disappears after the list refresh');
  assert.ok(body.includes('11223344') === false || !body.includes('data-session-revoke="11223344"'));
  assert.equal(h.api.state.auth.phase, 'signed_in');
  assert.equal(h.api.state.auth.epoch, epochBefore, 'revoking another device leaves this browser signed in');
  assert.equal(h.elements.get('#v3-toast').textContent, 'Session revoked.');

  // The locked-session answer from the session list uses the lock overlay.
  h.auth.sessions = { httpStatus: 401, body: LOCKED_ME_BODY };
  await h.api.handleAuthAction('sessions');
  assert.equal(h.api.state.auth.locked, true);
  assert.equal(h.api.state.auth.phase, 'locked');
  assert.ok(h.elements.get('#v3-lock-screen').innerHTML.includes('Vanthor is locked'));
});

test('V6.4 A08 VM: revoking the current session and a session/revoked list answer both land on the signed-out screen', async () => {
  const h = createHarness({
    authStatus: { configured: true, testMode: false, signedIn: true },
    authMe: ME_REAL,
    sessionStorage: { 'shall.v3.accountHint': JSON.stringify(ACCOUNT_HINT) },
    authSessions: { sessions: [{ id: 'aabbccdd', idTail: 'aabbccdd', current: true }] },
    authSessionRevoke: { ok: true, revoked: true, alreadyRevoked: false, current: true, cleared: true, signedIn: false, scope: 'session', session: { id: 'aabbccdd', idTail: 'aabbccdd', current: true } },
  });
  await h.api.init();
  await h.api.handleAuthAction('sessions');
  assert.equal(await h.api.revokeAccountSession('aabbccdd'), true);
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.locked, false);
  assert.equal(h.api.state.auth.user, null);
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('Sign in to open your workspace'));
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('This session was revoked'));
  assert.equal(h.api.readAccountHint(), null);
  assert.equal(h.elements.has('#v3-lock-screen'), false);

  const h2 = createHarness({
    authStatus: { configured: true, testMode: false, signedIn: true },
    authMe: ME_REAL,
    sessionStorage: { 'shall.v3.accountHint': JSON.stringify(ACCOUNT_HINT) },
  });
  await h2.api.init();
  h2.auth.sessions = { httpStatus: 401, body: { error: 'not signed in', code: 'session/revoked' } };
  await h2.api.handleAuthAction('sessions');
  assert.equal(h2.api.state.auth.phase, 'signed_out');
  assert.equal(h2.api.state.auth.user, null);
  assert.ok(h2.elements.get('#v3-view').innerHTML.includes('This session was revoked'));
  assert.equal(h2.api.readAccountHint(), null);
});

// ---------------------------------------------------------------------------
// Opt-in live Chromium E2E (default skipped)
// ---------------------------------------------------------------------------
const RUN_LIVE = process.env.SHALL_V64_AUTH_UI_E2E === '1';
const E2E_SCREENSHOT_DIR_RAW = process.env.SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR || '';
const E2E_EVIDENCE_RAW = process.env.SHALL_V64_AUTH_UI_E2E_EVIDENCE || '';
const E2E_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const E2E_CLIENT_ID = '1234567890-w115reload.apps.googleusercontent.com';
const E2E_CLIENT_SECRET = 'w115-reload-live-test-only-client-secret';
const E2E_ISSUER = 'https://accounts.google.com';
const E2E_OWNER = Object.freeze({
  sub: 'google-sub-w115-reload-a', email: 'w115-reload-a@example.invalid', email_verified: true,
  name: 'Amira Reload Owner', picture: 'https://example.invalid/w115-a.png',
});
const E2E_OTHER = Object.freeze({
  sub: 'google-sub-w115-reload-b', email: 'w115-reload-b@example.invalid', email_verified: true,
  name: 'Bilal Reload Other', picture: 'https://example.invalid/w115-b.png',
});
const E2E_PROJECT = 'prj_w115_reload_owner_a';
const E2E_PROJECT_NAME = 'A Reload Only Project';
const E2E_PROTECTED_PREFIXES = [
  '/api/v1/workspaces', '/api/v1/projects', '/api/v1/conversations', '/api/v1/inbox', '/api/v1/prompts',
  '/api/v1/permissions', '/api/v1/workforce', '/api/v1/models', '/api/v1/backlogs', '/api/v1/goals', '/api/v1/queue',
  '/api/v1/plugins', '/api/v1/shares', '/api/v1/emergency', '/api/v1/state', '/api/v1/devices', '/api/v1/remote',
  '/api/v1/memory', '/api/v1/knowledge', '/api/v1/agents', '/api/v1/artifacts', '/api/v1/automations',
];

function loadE2ePlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}
const e2ePlaywright = RUN_LIVE ? loadE2ePlaywright() : null;
const E2E_SKIP = !RUN_LIVE
  ? 'opt-in live auth UI reload E2E: set SHALL_V64_AUTH_UI_E2E=1'
  : (e2ePlaywright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const sleepE2e = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();

async function reserveLoopbackPortE2e() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function waitUntilE2e(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleepE2e(interval);
  }
}
function setCookieInfoE2e(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}
function attachDiagnosticsE2e(target, bucket) {
  target.on('console', (msg) => { if (msg.type() === 'error') bucket.consoleErrors.push(msg.text()); });
  target.on('pageerror', (err) => bucket.pageErrors.push(err.message));
  target.on('response', (res) => {
    if (res.status() < 400) return;
    let path = res.url();
    try { path = new URL(res.url()).pathname; } catch { /* keep raw */ }
    bucket.httpErrors.push(`${res.status()} ${res.request().method()} ${path}`);
  });
  target.on('requestfailed', (req) => {
    let path = req.url();
    try { path = new URL(req.url()).pathname; } catch { /* keep raw */ }
    bucket.requestFailures.push(`${req.method()} ${path} ${req.failure()?.errorText || ''}`);
  });
  return bucket;
}

test('V6.4 A08 live E2E — real Chromium + temp auth runtime + loopback IdP two accounts: lock → reload → overlay → reauth; sessions revoke; sign out everywhere', { skip: E2E_SKIP }, async () => {
  const { chromium } = e2ePlaywright;
  const startedAt = new Date().toISOString();
  const screenshotDir = E2E_SCREENSHOT_DIR_RAW ? resolve(process.cwd(), E2E_SCREENSHOT_DIR_RAW) : join(E2E_REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = E2E_EVIDENCE_RAW ? resolve(process.cwd(), E2E_EVIDENCE_RAW) : join(E2E_REPO_ROOT, 'reports', 'evidence', 'v64-auth-ui-reload-live-e2e-2026-12-22.json');
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null; let server = null; let browser = null; let idp = null;
  let contextA = null; let contextB = null; let pageA = null; let pageB = null;
  let tempBase = ''; let base = ''; let port = null;
  const screenshots = [];
  const secrets = new Set([E2E_CLIENT_SECRET]);
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  const requestsA = [];
  const diagA = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
  const diagB = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
  const checks = {};
  const wire = { startRequests: [], revokeResponses: [], logoutResponses: [] };

  const evidence = {
    kind: 'v64-auth-ui-reload-live-e2e',
    startedAt, finishedAt: null, ok: false,
    branch: 'swarm/v64-auth-ui-reload', base: 'ff349f2',
    browser: null,
    runtime: { port: null, db: 'temp SQLite file (real migrations)', dataDirIsTemp: true, authConfigured: true },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1) — real Google never contacted',
    accounts: { ownerA: { name: E2E_OWNER.name, email: E2E_OWNER.email, subject: E2E_OWNER.sub }, otherB: { name: E2E_OTHER.name, email: E2E_OTHER.email, subject: E2E_OTHER.sub } },
    checks, wire, screenshots,
    defectsFound: [
      { id: 'A08-UI-1', status: 'fixed in this branch', summary: 'The w47 account button click was delegated again by the unified sidebar, toggling the menu open→closed so Sessions/Sign out were unreachable by real click. bindAccountUi now stops propagation and the sidebar handler ignores the account entry; the live Chromium E2E opens Sessions and Sign out through the real menu.' },
      { id: 'A08-UI-2', status: 'fixed in this branch', summary: 'After a 423 on a Queue/Progress read, loadQueueView/loadQueueView-adjacent loader swallowed the error and painted old queue content over the cleared view. loadCurrentView now re-checks authContentAllowed after every awaited loader and clears the view; Goals/Queue/Code/Game/Progress check too. VM + live Chromium cover it.' },
    ],
    observations: [
      'w54 locked /status exposes no account identity (the cookie is revoked). The reloaded lock overlay labels the last verified account only from a per-tab sessionStorage hint and says so; a new tab shows generic lock copy. Reauth remains server-bound to the locked account (wrong account → 403 auth/reauth-account-mismatch, verified live).',
      'A signed-in page keeps optional background reads (e.g. emergency polling) in flight; one may race the reload or return 423 just before the overlay. The new document was separately observed to make only GET /api/v1/auth/status before the lock overlay; no protected boot request.',
      'Account B is a non-owner account; pre-existing optional background reads (models / workforce roles) return 403 in its page. They are not auth-session failures.',
    ],
    optInEnv: 'SHALL_V64_AUTH_UI_E2E=1',
    command: 'SHALL_V64_AUTH_UI_E2E=1 SHALL_V64_AUTH_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V64_AUTH_UI_E2E_EVIDENCE=reports/evidence/v64-auth-ui-reload-live-e2e-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-auth-ui-reload.test.js',
    limits: [
      'Headless Chromium only (1440×900, light theme): no physical display, screen reader, native WKWebView or mobile pass.',
      'The loopback test IdP only stands in for Google. No real Google account, client credential or endpoint was contacted; A02 remains Blocked.',
      'All data is a fresh temp SQLite file + temp data dir; no owner runtime or owner data was used.',
      'The account name on a reload-hydrated lock is a per-tab sessionStorage display hint from the last verified /me. /status and /me expose no account identity for a revoked (locked) cookie; a new tab shows generic lock copy. The server still binds reauth to the locked account.',
      'In-page 423 handling is exercised by locking the cookie out-of-band then clicking the real Queue nav entry; one expected 423 resource error is recorded.',
    ],
  };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) if (serialized.includes(secret)) throw new Error('evidence would contain a session token or secret — refusing to write');
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${serialized}\n`);
  };
  const capture = async (filename) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    await pageA.screenshot({ path: join(screenshotDir, filename) });
    screenshots.push(filename);
  };
  const accountButtonText = async (page) => {
    try { return squash(await page.locator('#v3-account-button').innerText()); } catch { return ''; }
  };
  let pendingCookie = null;

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-auth-ui-reload-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPortE2e();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = E2E_OWNER.email;
    process.env.SHALL_OWNER_NAME = E2E_OWNER.name;
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: E2E_CLIENT_ID, clientSecret: E2E_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [E2E_OWNER, E2E_OTHER], issuer: E2E_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = E2E_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = E2E_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE; delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    runtime = createApp({ dbPath: join(tempBase, 'auth-ui.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0 });

    const linkIdentity = async (subject, ownerUserId, key) => {
      const service = new AccountMigrationService(runtime.db, {
        verifyIdentity: async (_confirmation, claim) => ({
          verified: true, issuer: claim.issuer, subject: claim.subject,
          verifiedAt: new Date().toISOString(), method: 'w115-live-e2e-verified-identity',
        }),
      });
      const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
      const claim = service.prepareLink({ ownerUserId, issuer: E2E_ISSUER, subject, idempotencyKey: key });
      return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w115-live-e2e-verified-identity' } });
    };
    await linkIdentity(E2E_OWNER.sub, runtime.bootstrap.owner.id, 'w115-link-owner-a');
    const ownerRow = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    const secondOrgId = 'o_w115_reload_second';
    const secondUserId = 'u_w115_reload_second';
    runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(secondOrgId, ownerRow.tenant_id, 'W115 Reload Second Org');
    runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(secondUserId, ownerRow.tenant_id, E2E_OTHER.email, E2E_OTHER.name, 'org_owner', 'active', new Date().toISOString());
    runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(secondOrgId, secondUserId, 'org_owner');
    await linkIdentity(E2E_OTHER.sub, secondUserId, 'w115-link-other-b');
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(E2E_PROJECT, runtime.bootstrap.workspaceId, E2E_PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // API-side sign-in helper: real /auth/google/start → loopback IdP → callback.
    // It only sets up an extra session; the browser signs in through its own UI.
    const apiSignIn = async (testUser, cookieHeader = null) => {
      const headers = { 'content-type': 'application/json' }; if (cookieHeader) headers.cookie = cookieHeader;
      const startRes = await fetch(`${base}/api/v1/auth/google/start`, { method: 'POST', headers, body: JSON.stringify({ returnTo: '/v3' }) });
      assert.equal(startRes.status, 200, 'api start returns 200');
      const started = await startRes.json();
      const binding = setCookieInfoE2e(startRes, 'shall_auth_binding');
      assert.ok(binding, 'start sets a binding cookie');
      const url = new URL(started.authorizationUrl); url.searchParams.set('test_user', String(testUser));
      const idpRes = await fetch(url, { redirect: 'manual' }); assert.equal(idpRes.status, 302, 'loopback IdP authorize must redirect');
      const callback = new URL(idpRes.headers.get('location'));
      const cbRes = await fetch(callback, { redirect: 'manual', headers: { cookie: `shall_auth_binding=${binding.value}` } });
      assert.equal(cbRes.status, 302, `api callback status ${cbRes.status}: ${await cbRes.clone().text()}`);
      const session = setCookieInfoE2e(cbRes, 'shall_web_session'); assert.ok(session, 'callback sets shall_web_session');
      noteSecret(session.value);
      return { token: session.value, cookie: `shall_web_session=${session.value}` };
    };
    const meWithToken = async (token) => {
      const res = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: `shall_web_session=${token}` } });
      let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body };
    };
    const statusWithToken = async (token) => {
      const res = await fetch(`${base}/api/v1/auth/status`, { headers: { cookie: `shall_web_session=${token}` } });
      const body = await res.json().catch(() => null); return { status: res.status, body };
    };

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    contextB = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    pageA = await contextA.newPage(); pageB = await contextB.newPage();
    attachDiagnosticsE2e(pageA, diagA); attachDiagnosticsE2e(pageB, diagB);
    pageA.on('request', (req) => {
      let path = null; try { path = new URL(req.url()).pathname; } catch { /* external URL */ }
      let post = null; try { post = req.postDataJSON(); } catch { /* not JSON */ }
      requestsA.push({ method: req.method(), path, url: req.url(), post, at: Date.now() });
      if (path === '/api/v1/auth/google/start') wire.startRequests.push({ method: req.method(), post });
    });

    // =====================================================================
    // 1. Owner A signs in through the real landing → loopback IdP → callback.
    // =====================================================================
    await pageA.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await pageA.locator('#v3-view [data-auth-action="signin"]').click();
    await waitUntilE2e(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeout: 30000, label: 'owner A signed in through the UI' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const meABefore = await pageA.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meABefore.principal.email, E2E_OWNER.email);
    assert.equal(meABefore.identity.subject, E2E_OWNER.sub);
    const sessionAFirst = meABefore.session.id;
    let cookieVal = (await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value;
    assert.ok(cookieVal); noteSecret(cookieVal);
    const hintAfterSignIn = await pageA.evaluate(() => sessionStorage.getItem('shall.v3.accountHint'));
    assert.ok(hintAfterSignIn && hintAfterSignIn.includes(E2E_OWNER.email), 'verified /me writes a sessionStorage display hint');
    checks.signInOwnerUI = {
      via: 'landing Sign in with Google → POST start → loopback IdP → callback → /v3; /me verified owner email',
      accountButton: squash(await accountButtonText(pageA)),
      sessionCookieHttpOnly: Boolean((await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.httpOnly),
      sessionHintPresent: true, sessionIdTail: String(sessionAFirst).slice(-8),
      protectedProjectSeeded: E2E_PROJECT_NAME,
    };

    // =====================================================================
    // 2. Second account B in a separate browser context (loopback test_user=1).
    // =====================================================================
    await pageB.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const startedB = await pageB.evaluate(async () => {
      const res = await fetch('/api/v1/auth/google/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }) });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(startedB.status, 200);
    const authUrlB = new URL(startedB.body.authorizationUrl); authUrlB.searchParams.set('test_user', '1');
    await pageB.goto(authUrlB.toString(), { waitUntil: 'domcontentloaded' });
    await waitUntilE2e(async () => (await accountButtonText(pageB)).includes(E2E_OTHER.name), { timeout: 30000, label: 'other account B signed in through the loopback IdP' });
    const meB = await pageB.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meB.principal.email, E2E_OTHER.email);
    assert.equal(meB.identity.subject, E2E_OTHER.sub);
    assert.notEqual(meB.principal.accountId, meABefore.principal.accountId);
    const sessionsB = await pageB.evaluate(async () => (await fetch('/api/v1/auth/sessions')).json());
    assert.equal(sessionsB.sessions.length, 1);
    const sessionBId = sessionsB.sessions[0].id;
    const bToken = (await contextB.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value;
    assert.ok(bToken); noteSecret(bToken);
    checks.twoAccounts = {
      otherBEmail: meB.principal.email, distinctAccountIds: meB.principal.accountId !== meABefore.principal.accountId,
      otherBSessionIdTail: String(sessionBId).slice(-8),
    };

    // =====================================================================
    // 3. Real sessions list + revoke: second A session via API, revoke by UI.
    // =====================================================================
    const otherA = await apiSignIn(0);
    const otherAMe = await meWithToken(otherA.token);
    assert.equal(otherAMe.status, 200);
    assert.equal(otherAMe.body.principal.email, E2E_OWNER.email);
    const listA = await pageA.evaluate(async () => (await fetch('/api/v1/auth/sessions')).json());
    assert.equal(listA.sessions.length, 2, 'owner A has the browser session + the API-created device session');
    const otherRow = listA.sessions.find((row) => !row.current);
    const currentRow = listA.sessions.find((row) => row.current);
    assert.ok(otherRow && currentRow);
    assert.ok(!listA.sessions.some((row) => row.id === sessionBId), 'owner A\'s list never contains account B\'s session');

    await pageA.locator('#v3-account-button').click();
    await pageA.waitForSelector('#v3-account-menu:not([hidden])', { timeout: 10000 });
    await pageA.locator('#v3-account-menu [data-account-action="sessions"]').click();
    await pageA.waitForSelector(`#v3-sessions-body [data-session-revoke="${otherRow.id}"]`, { state: 'visible', timeout: 15000 });
    const sessionsBodyBefore = squash(await pageA.locator('#v3-sessions-body').innerText());
    assert.match(sessionsBodyBefore, /Account sessions/);
    assert.match(sessionsBodyBefore, /This browser/);
    assert.ok(sessionsBodyBefore.includes(otherRow.id), 'the w54 8-char id tail is visible in the session row');
    assert.equal(await pageA.locator(`#v3-sessions-body [data-session-revoke="${currentRow.id}"]`).count(), 0, 'the current session has no revoke button');
    await capture('v64-auth-ui-reload-live-e2e-01-sessions-list.png');
    const revokeWait = pageA.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith(`/api/v1/auth/sessions/${otherRow.id}/revoke`));
    await pageA.locator(`#v3-sessions-body [data-session-revoke="${otherRow.id}"]`).click();
    const revokeRes = await revokeWait;
    assert.equal(revokeRes.status(), 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.revoked, true); assert.equal(revokeBody.current, false); assert.equal(revokeBody.signedIn, true);
    wire.revokeResponses.push({ status: revokeRes.status(), revoked: revokeBody.revoked, current: revokeBody.current, signedIn: revokeBody.signedIn });
    await waitUntilE2e(async () => (await pageA.locator(`#v3-sessions-body [data-session-revoke="${otherRow.id}"]`).count()) === 0, { timeout: 15000, label: 'revoked session gone from the refreshed list' });
    const afterRevokeText = squash(await pageA.locator('#v3-sessions-body').innerText());
    assert.ok(afterRevokeText.includes(currentRow.id));
    assert.ok(!afterRevokeText.includes(otherRow.id), 'the revoked row disappears after the UI list refresh');
    const deadOther = await meWithToken(otherA.token);
    assert.equal(deadOther.status, 401);
    assert.match(deadOther.body?.code || '', /^session\//);
    const stillCurrent = await pageA.evaluate(async () => { const res = await fetch('/api/v1/auth/me'); return { status: res.status, body: await res.json() }; });
    assert.equal(stillCurrent.status, 200);
    assert.equal(stillCurrent.body.principal.email, E2E_OWNER.email);
    await pageA.locator('#v3-sessions-close').click();
    await pageA.waitForSelector('#v3-modal', { state: 'hidden', timeout: 10000 });
    checks.sessionsRevoke = {
      listed: 2, currentIdTail: currentRow.id, revokedIdTail: otherRow.id,
      revokeStatus: revokeRes.status(), revokeBodyKeys: Object.keys(revokeBody),
      otherSessionAfterRevoke: deadOther.status, otherSessionCode: deadOther.body?.code || null,
      currentSessionStillWorks: stillCurrent.status === 200 && stillCurrent.body.principal.email === E2E_OWNER.email,
      uiSignedInAfterRevoke: (await accountButtonText(pageA)).includes(E2E_OWNER.name),
    };

    // =====================================================================
    // 4. In-page 423: lock the cookie out-of-band, then click the real Queue
    // nav entry. The client api() sees 423 and switches to the lock overlay.
    // =====================================================================
    // Pick the seeded project first so the Queue view really fetches prompts
    // (without a project it renders a "choose a project" message and no API
    // call). Expand the Work group before locking so the post-lock click is
    // immediate, not a sidebar toggle.
    const projectSelect = pageA.locator('#v3-sidebar-project');
    await projectSelect.waitFor({ state: 'attached', timeout: 10000 });
    const projectOptionValues = await projectSelect.locator('option').evaluateAll((opts) => opts.map((o) => o.value));
    assert.ok(projectOptionValues.includes(E2E_PROJECT), 'the seeded owner project is selectable in the sidebar');
    await projectSelect.selectOption(E2E_PROJECT);
    await waitUntilE2e(async () => (await projectSelect.inputValue()) === E2E_PROJECT, { timeout: 10000, label: 'owner project selected in the sidebar' });
    await sleepE2e(150);
    const workToggle = pageA.locator('[data-sidebar-toggle="work"]');
    if ((await workToggle.getAttribute('aria-expanded')) !== 'true') await workToggle.click();
    await pageA.locator('[data-sidebar-id="work:queue"]').first().waitFor({ state: 'visible', timeout: 10000 });
    const lockViaFetch = await pageA.evaluate(async () => {
      const res = await fetch('/api/v1/auth/lock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(lockViaFetch.status, 200); assert.equal(lockViaFetch.body.locked, true); assert.equal(lockViaFetch.body.reauthRequired, true);
    const prompt423Wait = pageA.waitForResponse((res) => {
      try { return new URL(res.url()).pathname === '/api/v1/prompts' && res.status() === 423; } catch { return false; }
    }, { timeout: 15000 });
    await pageA.locator('[data-sidebar-id="work:queue"]').first().click();
    const prompt423Res = await prompt423Wait;
    assert.equal(prompt423Res.status(), 423, 'the Queue nav click made the protected prompt read that returned 423');
    await pageA.waitForSelector('#v3-lock-screen', { state: 'visible', timeout: 20000 });
    const lockAfter423 = await pageA.locator('#v3-lock-screen').innerText();
    assert.match(squash(lockAfter423), /Vanthor is locked/);
    assert.match(squash(lockAfter423), /The runtime confirmed this session is locked/);
    assert.ok((await pageA.locator('#v3-account-button').innerText()).includes('Locked'));
    assert.equal(await pageA.locator('#v3-app').evaluate((el) => el.inert), true);
    assert.equal(squash(await pageA.locator('#v3-view').innerText()), '', 'the 423 transition clears old workspace DOM');
    assert.ok(!(await pageA.locator('body').innerText()).includes(E2E_PROJECT_NAME), 'no old owner project content flashes under the lock');
    assert.ok((await pageA.locator('#v3-lock-screen').innerText()).includes(E2E_OWNER.name), 'lock overlay shows the tab\'s last verified account hint');
    checks.lock423InPage = {
      lockRouteStatus: lockViaFetch.status, lockRouteLocked: lockViaFetch.body.locked,
      queueNavProjectSelected: E2E_PROJECT, queueNavTriggered423: true,
      overlayShownWithoutReload: true, oldWorkspaceDomCleared: true, appInert: true,
      expectedHttpErrors: diagA.httpErrors.filter((line) => line.startsWith('423 ')),
    };
    await capture('v64-auth-ui-reload-live-e2e-02-lock-after-423.png');
    // Leave this locked state via the lock screen's own sign-out button.
    await pageA.locator('#v3-lock-screen [data-auth-action="sign-out-locked"]').click();
    await pageA.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 20000 });
    assert.equal(await pageA.locator('#v3-lock-screen').count(), 0);
    assert.equal(await pageA.evaluate(() => sessionStorage.getItem('shall.v3.accountHint')), null, 'signing out from lock clears the display hint');
    checks.signOutFromLock = { landingShown: true, hintCleared: true };

    // Sign in A again through the landing so the sign-out-everywhere step runs
    // from a fresh, verified browser session.
    await pageA.locator('#v3-view [data-auth-action="signin"]').click();
    await waitUntilE2e(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeout: 30000, label: 'owner A re-signed in after lock sign-out' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const extraA = await apiSignIn(0);
    const extraAMe = await meWithToken(extraA.token);
    assert.equal(extraAMe.status, 200);
    const activeAEvents = Number(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE revoked_at IS NULL AND account_id = (SELECT account_id FROM shall_account_identities WHERE subject = ?)').get(E2E_OWNER.sub)?.n || 0);
    assert.ok(activeAEvents >= 2, 'owner A has the browser session plus the extra active session before signing out everywhere');

    // =====================================================================
    // 5. Sign out everywhere from the account menu → confirm modal → w54
    // scope:'all' confirmation. B's account session must stay untouched.
    // =====================================================================
    await pageA.locator('#v3-account-button').click();
    await pageA.waitForSelector('#v3-account-menu:not([hidden])', { timeout: 10000 });
    await pageA.locator('#v3-account-menu [data-account-action="sign-out"]').click();
    await pageA.waitForSelector('#v3-signout-all', { state: 'visible', timeout: 10000 });
    const logoutWait = pageA.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/api/v1/auth/logout'));
    await pageA.locator('#v3-signout-all').click();
    const logoutRes = await logoutWait;
    const logoutBody = await logoutRes.json();
    assert.equal(logoutRes.status(), 200);
    assert.equal(logoutBody.everywhere, true); assert.equal(logoutBody.revokedAll, true); assert.equal(logoutBody.scope, 'all');
    assert.ok(Number(logoutBody.revokedCount) >= 2, `revokedCount should include current + extra session: ${logoutBody.revokedCount}`);
    wire.logoutResponses.push({ status: logoutRes.status(), scope: logoutBody.scope, everywhere: logoutBody.everywhere, revokedAll: logoutBody.revokedAll, revokedCount: logoutBody.revokedCount });
    await pageA.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 20000 });
    await waitUntilE2e(async () => (await pageA.locator('#v3-toast').innerText().catch(() => '')).includes('Signed out everywhere'), { timeout: 8000, label: 'sign-out-everywhere confirmation toast' });
    assert.equal(await pageA.evaluate(() => sessionStorage.getItem('shall.v3.accountHint')), null);
    const extraAfterAll = await meWithToken(extraA.token);
    assert.equal(extraAfterAll.status, 401);
    const aActiveAfterAll = Number(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE revoked_at IS NULL AND account_id = (SELECT account_id FROM shall_account_identities WHERE subject = ?)').get(E2E_OWNER.sub)?.n || 0);
    assert.equal(aActiveAfterAll, 0, 'no active session remains for account A after sign out everywhere');
    const bStill = await meWithToken(bToken);
    assert.equal(bStill.status, 200, 'account B is unaffected by owner A sign out everywhere');
    assert.equal(bStill.body.principal.email, E2E_OTHER.email);
    assert.ok((await accountButtonText(pageB)).includes(E2E_OTHER.name));
    checks.signOutEverywhere = {
      logoutStatus: logoutRes.status(), scope: logoutBody.scope, everywhere: logoutBody.everywhere, revokedAll: logoutBody.revokedAll, revokedCount: logoutBody.revokedCount,
      activeOwnerSessionsAfter: aActiveAfterAll, extraOwnerSessionAfter: extraAfterAll.status,
      otherAccountBStillSignedIn: bStill.status === 200 && bStill.body.principal.email === E2E_OTHER.email,
      toast: 'Signed out everywhere.', hintCleared: true,
    };

    // =====================================================================
    // 6. Lock via /api/v1/auth/lock → RELOAD → server-locked overlay (not the
    // signed-out landing), with zero protected API requests; a different
    // Google account cannot complete the reauth; the same account can.
    // =====================================================================
    await pageA.locator('#v3-view [data-auth-action="signin"]').click();
    await waitUntilE2e(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeout: 30000, label: 'owner A signs in before the reload lock' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const meBeforeReloadLock = await pageA.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    const oldLockedSessionId = meBeforeReloadLock.session.id;
    const beforeReloadLockCookie = (await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value;
    assert.ok(beforeReloadLockCookie); noteSecret(beforeReloadLockCookie);
    const lockForReload = await pageA.evaluate(async () => {
      const res = await fetch('/api/v1/auth/lock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(lockForReload.status, 200); assert.equal(lockForReload.body.locked, true);
    const requestMark = requestsA.length;
    await pageA.reload({ waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-lock-screen', { state: 'visible', timeout: 30000 });
    await sleepE2e(600);
    // Use the new document's time origin: an old-page emergency poll timer can
    // legitimately be in flight across the navigation boundary (it is not the
    // reloaded document booting anything). Requests issued by the new document
    // start at/after its own performance time origin.
    const newDocumentOriginEpoch = await pageA.evaluate(() => Date.now() - performance.now());
    const allRequestsAcrossReload = requestsA.slice(requestMark).filter((r) => typeof r.path === 'string' && r.path.startsWith('/api/'));
    const oldDocumentStraddle = allRequestsAcrossReload.filter((r) => r.at < newDocumentOriginEpoch).map((r) => `${r.method} ${r.path}`);
    const reloadRequests = allRequestsAcrossReload.filter((r) => r.at >= newDocumentOriginEpoch);
    const protectedAfterReload = reloadRequests.filter((r) => E2E_PROTECTED_PREFIXES.some((prefix) => r.path.startsWith(prefix)));
    assert.deepEqual(protectedAfterReload.map((r) => `${r.method} ${r.path}`), [], 'a locked reload must not fetch protected data');
    assert.ok(reloadRequests.some((r) => r.path === '/api/v1/auth/status'), 'the reload calls only the auth status probe');
    assert.ok(!reloadRequests.some((r) => r.path === '/api/v1/auth/me'), 'locked status does not call /me for identity');
    const lockedOverlayText = squash(await pageA.locator('#v3-lock-screen').innerText());
    assert.match(lockedOverlayText, /Vanthor is locked/);
    assert.match(lockedOverlayText, /The runtime confirmed this session is locked/);
    assert.ok(lockedOverlayText.includes(E2E_OWNER.name) && lockedOverlayText.includes(E2E_OWNER.email), 'the tab hint names the locked account after reload');
    assert.match(lockedOverlayText, /Last verified account in this browser tab/);
    assert.equal(await pageA.locator('#v3-app').evaluate((el) => el.inert), true);
    assert.equal(squash(await pageA.locator('#v3-view').innerText()), '', 'no protected workspace DOM after locked reload');
    assert.ok(!(await pageA.locator('body').innerText()).includes(E2E_PROJECT_NAME));
    const statusAfterReload = await pageA.evaluate(async () => { const res = await fetch('/api/v1/auth/status'); return { status: res.status, body: await res.json() }; });
    assert.equal(statusAfterReload.status, 200);
    assert.equal(statusAfterReload.body.signedIn, false); assert.equal(statusAfterReload.body.locked, true); assert.equal(statusAfterReload.body.reauthRequired, true);
    assert.ok((await pageA.evaluate(() => sessionStorage.getItem('shall.v3.accountHint') || '')).includes(E2E_OWNER.email), 'per-tab hint survives a reload');
    checks.lockedReload = {
      statusAfterReload: statusAfterReload.body, overlay: lockedOverlayText,
      protectedApiRequestsAfterReload: [], authStatusRequestsOnly: reloadRequests.map((r) => `${r.method} ${r.path}`),
      oldDocumentRequestsAcrossNavigation: oldDocumentStraddle,
      appInert: true, workspaceDomCleared: true, accountHintVisible: true, projectNameVisible: false,
      hintFromSessionStorage: true,
    };
    await capture('v64-auth-ui-reload-live-e2e-03-locked-after-reload.png');

    // A different verified Google account must be refused for the reauth
    // intent; the locked row/account binding is enforced by the server.
    const lockedCookieToken = (await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value;
    assert.ok(lockedCookieToken); noteSecret(lockedCookieToken);
    const wrongStartRes = await fetch(`${base}/api/v1/auth/google/start`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: `shall_web_session=${lockedCookieToken}` },
      body: JSON.stringify({ returnTo: '/v3', intent: 'reauth', reauth: true }),
    });
    assert.equal(wrongStartRes.status, 200);
    const wrongStart = await wrongStartRes.json();
    assert.equal(wrongStart.intent, 'reauth');
    const wrongBinding = setCookieInfoE2e(wrongStartRes, 'shall_auth_binding'); assert.ok(wrongBinding);
    const wrongAuthUrl = new URL(wrongStart.authorizationUrl);
    assert.equal(wrongAuthUrl.searchParams.get('prompt'), 'select_account', 'reauth forces prompt=select_account');
    wrongAuthUrl.searchParams.set('test_user', '1');
    const wrongIdp = await fetch(wrongAuthUrl, { redirect: 'manual' }); assert.equal(wrongIdp.status, 302);
    const wrongCallback = new URL(wrongIdp.headers.get('location'));
    const wrongCallbackRes = await fetch(wrongCallback, { redirect: 'manual', headers: { cookie: `shall_auth_binding=${wrongBinding.value}` } });
    assert.equal(wrongCallbackRes.status, 403);
    const wrongCallbackBody = await wrongCallbackRes.json();
    assert.equal(wrongCallbackBody.code, 'auth/reauth-account-mismatch');
    const statusAfterWrong = await statusWithToken(lockedCookieToken);
    assert.equal(statusAfterWrong.body.locked, true, 'a different Google account does not unlock the session');
    checks.wrongAccountReauth = {
      startIntent: wrongStart.intent, prompt: wrongAuthUrl.searchParams.get('prompt'),
      callbackStatus: wrongCallbackRes.status, callbackCode: wrongCallbackBody.code,
      lockedAfterwards: statusAfterWrong.body.locked === true,
    };

    // Same account: real UI "Unlock with Google" → server-bound reauth intent.
    const startsBeforeUnlock = wire.startRequests.length;
    const idpRequestsBeforeUnlock = requestsA.length;
    await pageA.locator('#v3-lock-screen [data-auth-action="unlock"]').click();
    await waitUntilE2e(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeout: 45000, label: 'owner A unlocked with Google reauth' });
    await pageA.waitForSelector('#v3-lock-screen', { state: 'detached', timeout: 15000 }).catch(() => {});
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const unlockStarts = wire.startRequests.slice(startsBeforeUnlock);
    const uiUnlockStart = unlockStarts.find((s) => s.post && s.post.intent === 'reauth');
    assert.ok(uiUnlockStart, 'UI Unlock posts intent:reauth to the real start route');
    assert.equal(uiUnlockStart.post.reauth, true); assert.equal(uiUnlockStart.post.prompt, 'select_account'); assert.equal(uiUnlockStart.post.returnTo, '/v3');
    const idpAuthorize = requestsA.slice(idpRequestsBeforeUnlock).filter((r) => r.path === '/o/oauth2/v2/auth').map((r) => new URL(r.url));
    assert.ok(idpAuthorize.length >= 1);
    assert.equal(idpAuthorize[idpAuthorize.length - 1].searchParams.get('prompt'), 'select_account');
    const meAfterUnlock = await pageA.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meAfterUnlock.principal.email, E2E_OWNER.email);
    assert.notEqual(meAfterUnlock.session.id, oldLockedSessionId, 'reauth issues a fresh session; the locked row stays revoked');
    const newCookie = (await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.value;
    assert.ok(newCookie); noteSecret(newCookie);
    assert.notEqual(newCookie, beforeReloadLockCookie, 'the session cookie rotated after reauth');
    assert.equal(await pageA.locator('#v3-lock-screen').count(), 0, 'the reloaded lock overlay is gone after reauth');
    assert.equal(await pageA.locator('#v3-app').evaluate((el) => el.inert), false);
    assert.equal(await pageA.locator('#v3-app').evaluate((el) => el.classList.contains('auth-blocked')), false);
    assert.ok((await accountButtonText(pageA)).includes(E2E_OWNER.name));
    const preservedSidebar = await pageA.evaluate(() => ({
      goals: document.querySelectorAll('#v3-sidebar [data-sidebar-id="work:goals"]').length,
      queue: document.querySelectorAll('#v3-sidebar [data-sidebar-id="work:queue"]').length,
      plugins: document.querySelectorAll('#v3-sidebar [data-sidebar-id="tool:plugins"]').length,
      settings: document.querySelectorAll('#v3-account-gear').length,
    }));
    assert.ok(preservedSidebar.goals > 0 && preservedSidebar.queue > 0, 'sidebar Goals/Queue entries survive lock and reauth');
    checks.unlockReauth = {
      startRequest: uiUnlockStart.post, idpPrompt: idpAuthorize[idpAuthorize.length - 1].searchParams.get('prompt'),
      oldSessionIdTail: String(oldLockedSessionId).slice(-8), newSessionIdTail: String(meAfterUnlock.session.id).slice(-8),
      sessionRotated: meAfterUnlock.session.id !== oldLockedSessionId, cookieRotated: newCookie !== beforeReloadLockCookie,
      overlayGone: true, appNotInert: true, workspaceBooted: true, accountButton: squash(await accountButtonText(pageA)),
      preservedSidebar,
    };
    await capture('v64-auth-ui-reload-live-e2e-04-reauth-unlocked.png');

    // Account B was never affected by A's lock/sign-out.
    const bStillAfter = await meWithToken(bToken);
    assert.equal(bStillAfter.status, 200);
    checks.otherAccountUnaffected = { status: bStillAfter.status, email: bStillAfter.body.principal.email };

    // Diagnostics: the only expected HTTP error is the deliberate 423 used to
    // enter the lock from a live verified view. 401s happen for the dead session
    // token via Node fetch (outside page diagnostics), not in the browser.
    const expected423 = diagA.httpErrors.filter((line) => line.startsWith('423 '));
    const unexpectedHttpA = diagA.httpErrors.filter((line) => !line.startsWith('423 '));
    assert.deepEqual(unexpectedHttpA, [], `unexpected HTTP errors in owner page: ${unexpectedHttpA.join(' | ')}`);
    assert.equal(diagA.pageErrors.length, 0, `owner page errors: ${diagA.pageErrors.join(' | ')}`);
    // Reloading a page with optional background reads in flight aborts those
    // requests (net::ERR_ABORTED). They are navigation cancellations, not
    // failed auth or boot requests; record them separately.
    const abortedOnNavigation = diagA.requestFailures.filter((line) => line.includes('net::ERR_ABORTED'));
    const unexpectedFailuresA = diagA.requestFailures.filter((line) => !line.includes('net::ERR_ABORTED'));
    assert.deepEqual(unexpectedFailuresA, [], 'owner request failures other than reload aborts');
    assert.ok(abortedOnNavigation.every((line) => /\/api\/v1\/(plugins|emergency|models|permissions|workforce|inbox|conversations|backups|updates)/.test(line)),
      `only optional background reads may abort at reload: ${abortedOnNavigation.join(' | ')}`);
    assert.ok(diagA.consoleErrors.every((line) => /423/.test(line)), `only the expected 423 resource error may log: ${diagA.consoleErrors.join(' | ')}`);
    assert.equal(diagB.pageErrors.length, 0, `other account page errors: ${diagB.pageErrors.join(' | ')}`);
    // Account B is a non-owner member; optional background reads (models,
    // workforce roles) are denied 403 by the existing per-account authz. They
    // are not auth-session failures and existed before this slice.
    assert.ok(diagB.httpErrors.every((line) => line.startsWith('403 ')), `account B may only see background 403s: ${diagB.httpErrors.join(' | ')}`);
    assert.ok(diagB.consoleErrors.every((line) => /403/.test(line)), `account B may only log background 403s: ${diagB.consoleErrors.join(' | ')}`);
    assert.deepEqual(diagB.requestFailures, []);
    evidence.diagnostics = { ownerA: { ...diagA, expected423, expectedReloadAborts: abortedOnNavigation }, otherB: diagB };
    evidence.wire = {
      startRequests: wire.startRequests.map((s) => s.post),
      revokeResponses: wire.revokeResponses,
      logoutResponses: wire.logoutResponses,
    };
    evidence.ok = true;
  } catch (error) {
    evidence.error = String(error?.message || error);
    throw error;
  } finally {
    try { await browser?.close(); } catch { /* best-effort cleanup */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best-effort cleanup */ }
    try { await idp?.close?.(); } catch { /* best-effort cleanup */ }
    try { runtime?.db?.close(); } catch { /* best-effort cleanup */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    evidence.screenshots = screenshots;
    try { writeEvidence(); } catch (error) { if (evidence.ok) throw error; }
  }
});
