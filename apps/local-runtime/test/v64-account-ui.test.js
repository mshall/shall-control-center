// V6.4 account UI (w47) — static wiring checks + a DOM-shim VM of v3-client.js.
//
// The VM loads the real browser client source with imports stripped (the pure
// experienceRoute module and renderShallLogo stub are injected). It exercises
// the real status → /me → fail-closed boot flow, menu markup, account settings,
// the sign-in redirect guard, sign-out, lock and Escape/Cmd+, keyboard paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';

const source = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../src/v3-shell.js', import.meta.url), 'utf8');

function sliceBetween(start, end) {
  const a = source.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return source.slice(a, b);
}
function count(haystack, needle) { return haystack.split(needle).length - 1; }
const tick = async (n = 12) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, tries = 80) {
  for (let i = 0; i < tries; i += 1) { if (predicate()) return true; await new Promise((resolve) => setTimeout(resolve, 5)); }
  return predicate();
}

// ---------------------------------------------------------------------------
// Static wiring assertions
// ---------------------------------------------------------------------------
test('V6.4 account UI: fixed footer control replaces the legacy placeholder and keeps three experiences', () => {
  assert.ok(shell.includes('<div class="avatar" aria-hidden="true">O</div>'), 'shell still has the legacy placeholder (hidden by CSS)');
  assert.ok(css.includes('.side-foot > .avatar, .side-foot > .side-user { display: none !important; }'), 'legacy Owner/O placeholder is hidden before auth resolves');
  assert.ok(css.includes('.side-foot { position: relative; z-index: 5; flex: 0 0 auto; margin-top: auto; }'), 'sidebar footer is pinned to the bottom as a non-shrinking footer');
  assert.ok(source.includes("for (const el of [...foot.querySelectorAll('.avatar, .side-user')])"), 'client removes the legacy footer placeholder');
  assert.ok(source.includes("account.id = 'v3-account-button'"), 'account menu button injected into the sidebar footer');
  assert.ok(source.includes("gear.id = 'v3-account-gear'"), 'direct gear button injected into the sidebar footer');
  assert.ok(source.includes('ensureAccountUi();'), 'account footer is ensured during init');
  assert.ok(source.includes('const PRIMARY_TABS = [') && source.includes("{ id: 'game', label: 'Game Studio', icon: '✦' }"), 'Chat / Code / Game Studio tabs unchanged');
  assert.ok(source.includes("id=\"v3-primary-tabs\"") === false && shell.includes('id="v3-primary-tabs"'), 'sidebar experience strip stays in the shell');
  assert.ok(source.includes("id=\"v3-workspace-select\"") && source.includes("box.id = 'v3-workspace-picker'"), 'existing workspace picker preserved');
  assert.ok(source.includes('selectExperienceTabs(nav)') && source.includes('renderPrimaryTabs()') && source.includes('renderHeaderExperienceTabs()'), 'existing experience tab renderers preserved');
  // No hard-coded owner identity is rendered by the client account footer.
  assert.ok(!source.includes('<strong>Owner</strong>'), 'client never renders a hard-coded Owner footer');
});

test('V6.4 account UI: auth contract, menu order and required account actions are wired', () => {
  for (const path of ["'/api/v1/auth/status'", "'/api/v1/auth/me'", "'/api/v1/auth/google/start'", "'/api/v1/auth/logout'"]) {
    assert.ok(source.includes(`const AUTH_`), 'auth endpoint constants exist');
    void path;
  }
  for (const path of ["const AUTH_STATUS_PATH = '/api/v1/auth/status';", "const AUTH_ME_PATH = '/api/v1/auth/me';", "const AUTH_START_PATH = '/api/v1/auth/google/start';", "const AUTH_LOGOUT_PATH = '/api/v1/auth/logout';"]) assert.ok(source.includes(path), `missing contract: ${path}`);

  const signedIn = sliceBetween("if (a.phase === 'signed_in' && a.user) {", "if (a.phase === 'signed_out') {");
  for (const label of ['Settings', 'Account & Login', 'Switch account', 'Add Google account', 'Manage sessions & devices', 'Lock Vanthor', 'Sign out']) assert.ok(signedIn.includes(label), `signed-in menu missing: ${label}`);
  assert.ok(signedIn.indexOf("accountMenuItem('settings'") < signedIn.indexOf("accountMenuItem('account-settings'"), 'Settings is the first primary menu action');
  assert.ok(signedIn.includes("accountMenuItem('settings', 'Settings', { primary: true, kbd: '⌘,' })"), 'Settings is the primary action with the Cmd+, hint');
  assert.ok(signedIn.includes('authVerificationBadgesHtml') && signedIn.includes('Signed in with'), 'signed-in menu shows verification badges and sign-in method');
  assert.ok(signedIn.includes('Sign out here') || source.includes('data-auth-action="sign-out-here"'), 'sign out here present');
  assert.ok(source.includes('data-auth-action="sign-out-all"'), 'sign out everywhere present');

  const signedOut = sliceBetween("if (a.phase === 'signed_out') {", "if (a.phase === 'local') {");
  for (const label of ['Sign in with Google', 'Settings', 'Account & Login', 'Help & connection diagnostics']) assert.ok(signedOut.includes(label), `signed-out menu missing: ${label}`);
  assert.ok(!signedOut.includes('Lock Vanthor') && !signedOut.includes('Add Google account'), 'signed-out menu has no account-only actions');

  assert.ok(source.includes('Sign out here') && source.includes('Sign out everywhere'), 'both sign-out scopes are labelled');
  assert.ok(source.includes('Email verified') && source.includes('Email not verified'), 'email verification is shown honestly');
  assert.ok(source.includes('Re-authenticate with Google') && source.includes('Auto-lock this browser after inactivity'), 'lock timeout / reauth UI present');
  assert.ok(source.includes('It does not end the server session or sign out other devices'), 'local lock consequence is stated');
  assert.ok(source.includes('ends every active session for this account on all browsers and devices'), 'sign-out-everywhere consequence is stated');
  assert.ok(source.includes('Sign-in method:'), 'sign-in method shown in Account & Login');
  assert.ok(source.includes("if (meta && (e.key === ',' || e.code === 'Comma'))"), 'Cmd+, opens the same Settings');
  assert.ok(source.includes("if (state.auth.menuOpen) {\n      if (e.key === 'Escape') { e.preventDefault(); closeAccountMenu({ restoreFocus: true }); return; }"), 'Escape closes the menu and restores focus');
  assert.ok(source.includes("btn.setAttribute('aria-haspopup', 'menu')") && source.includes("aria-labelledby', 'v3-account-button'") && source.includes('role="menuitem"'), 'accessible menu wiring');
  assert.ok(source.includes("data-auth-action=\"signin\"") || source.includes('data-auth-action="signin"'), 'Google sign-in control exists');
});

test('V6.4 account UI: no workspace data is loaded before authorization (fail closed)', () => {
  const boot = sliceBetween('async function bootNavigation()', 'async function loadCodeWorkspace()');
  assert.ok(boot.includes('if (!authContentAllowed()) return false;'), 'bootNavigation refuses to load workspaces while blocked');
  const badges = sliceBetween('async function refreshBadges()', '// Home — factual owner briefing');
  assert.ok(badges.includes('if (!authContentAllowed()) return;'), 'queue/action badge counts are not fetched while blocked');
  const view = sliceBetween('async function loadCurrentView()', 'async function refreshBadges()');
  assert.ok(view.includes('if (!authContentAllowed()) return;'), 'view loaders refuse while blocked');
  assert.ok(source.includes('if (state.auth.locked) return;\n  if (view === \'more\')'), 'setView is guarded while locked');
  assert.ok(source.includes('if (state.auth.blocked) {\n    if (view === \'settings\') { await openAccountSettings(); return; }'), 'blocked navigation only reaches account settings');
  assert.ok(source.includes('function openPalette() {\n  if (!authContentAllowed()) return;'), 'command palette is unavailable before authorization');
  assert.ok(source.includes('if (!nav || popstateBusy || !authContentAllowed()) return;'), 'popstate is guarded before authorization');
  assert.ok(source.includes('async function sendPrompt() {\n  if (!authContentAllowed()) return;'), 'composer is guarded before authorization');
  const init = sliceBetween('async function init() {', 'init().catch(');
  assert.ok(init.includes('await resolveAccount();'), 'init resolves the account first');
  assert.ok(init.indexOf('await resolveAccount();') < init.indexOf('await bootAuthorizedWorkspace();'), 'account resolution precedes any workspace boot');
  assert.ok(init.includes('if (state.auth.blocked) { renderAuthScreen(); return; }'), 'blocked init renders the neutral sign-in / unavailable screen');
  assert.ok(source.includes("if (res.status === 404 || res.status === 405 || res.status === 501) return settleLocalAccount(res.status === 404 ? 'unconfigured' : 'unavailable');"), 'absent auth routes fall back to honest local mode');
  assert.ok(source.includes("a.user = user; a.session = extractAuthSession(me.data, res.data); a.policy = extractAuthPolicy(res.data, me.data);"), 'identity only comes from /api/v1/auth/me after signed-in status');
  assert.ok(source.includes('For your privacy, no projects, conversations, drafts or queue counts are loaded until the account service answers.'), 'unavailable state explains the fail-closed choice');
  assert.ok(css.includes('#v3-app.auth-blocked .side-section,') && css.includes('#v3-app.auth-blocked #v3-composer-wrap,'), 'blocked chrome hides sidebar lists and composer');
  assert.ok(source.includes("const bottom = $('#v3-bottom'); if (bottom) bottom.hidden = blocked;"), 'blocked chrome hides the mobile bottom nav (it sits outside #v3-app)');
  assert.ok(css.includes('.lock-screen { position: fixed; inset: 0; z-index: 120;'), 'lock screen covers the whole app');
});

// ---------------------------------------------------------------------------
// VM harness (real client source, imports stripped, DOM shim)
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
      appendChild() {}, insertBefore() {}, remove() {},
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
    // A few selectors must resolve to the same element for a coherent test.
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

  const calls = []; // { path, method, body }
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
    start: options.authStart ?? { url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test.apps.googleusercontent.com&state=s1' },
    logout: options.authLogout ?? { ok: true, signedOut: true },
    lock: options.authLock ?? { httpStatus: 404, body: { error: 'not implemented' } },
    sessions: options.authSessions ?? { httpStatus: 404, body: { error: 'not implemented' } },
    health: options.health ?? { status: 'ok', time: '2026-12-21T10:00:00Z' },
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
    ...routeModel, console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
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
  const script = `${source.slice(start, stop)}\n;globalThis.__acct = { state, init, resolveAccount, retryAccountResolution, bootNavigation, bootAuthorizedWorkspace, ensureAccountUi, ensureShellNavigation, bindStatic, renderAccountFooter, renderAccountMenu, openAccountMenu, closeAccountMenu, accountMenuHtml, accountSettingsHtml, renderAuthLandingHtml, renderBlockedSettingsHtml, renderAuthScreen, normalizeAuthStatus, extractAuthUser, extractAuthSession, extractAuthPolicy, formatAuthDuration, authStartUrl, isSafeAuthRedirect, startGoogleSignIn, performSignOut, finishSignedOut, lockShall, renderLockScreen, openAccountSettings, setView, handleAuthAction, syncAccountUi, openPalette, refreshBadges, loadCurrentView, accountFooterCopy, clearAccountMirrors, applyAccountScope, openSignOutModal, authPhaseLabel, setAutoLockMinutes, openHelpDiagnostics, checkRuntimeConnection, openAccountSessionsModal, renderChat, renderNav, renderPrimaryTabs, getNav: () => nav, getNavContext: () => navContext };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__acct;
  // Real browsers have a sidebar footer; the shim element exists like the others.
  api.ensureShellNavigation();
  api.ensureAccountUi();
  api.bindStatic();
  return { context, api, elements, document, loc, assignCalls, storage, localStorage, historyCalls, fetchCalls, calls, windowListeners, data, auth, focusedIds, timers };
}

// ---------------------------------------------------------------------------
// VM behaviour tests
// ---------------------------------------------------------------------------
test('V6.4 account UI VM: auth status normalisation never invents a signed-in identity', () => {
  const h = createHarness();
  const n = h.api.normalizeAuthStatus;
  assert.equal(n({ configured: true, authenticated: false }).kind, 'signed_out');
  assert.equal(n({ status: 'signed_out' }).kind, 'signed_out');
  assert.equal(n({ status: 'signed-out', user: null }).kind, 'signed_out');
  assert.equal(n({ status: 'ok', auth: { configured: true, authenticated: false } }).kind, 'signed_out');
  assert.equal(n({ googleConfigured: true }).kind, 'signed_out');
  assert.equal(n({ configured: false }).kind, 'local');
  assert.equal(n({ googleConfigured: false }).kind, 'local');
  assert.equal(n({ status: 'unconfigured' }).kind, 'local');
  assert.equal(n({ status: 'disabled' }).kind, 'local');
  assert.equal(n({ legacy: true }).kind, 'local');
  assert.equal(n({ status: 'legacy' }).kind, 'local');
  assert.equal(n({ signedIn: true }).kind, 'signed_in');
  assert.equal(n({ status: 'signed_in' }).kind, 'signed_in');
  assert.equal(n({ auth: { google: { configured: true }, session: { authenticated: true } } }).kind, 'signed_in');
  const locked = n({ status: 'locked' });
  assert.equal(locked.kind, 'signed_in'); assert.equal(locked.locked, true);
  assert.equal(n({}).kind, 'unrecognized');
  assert.equal(n(null).kind, 'unrecognized');
  assert.equal(n('signed_in').kind, 'unrecognized');

  const u = h.api.extractAuthUser({ user: { email: 'owner@example.test', emailVerified: true, name: 'Owner Example', provider: 'google', identityKey: 'google:sub-1' } });
  assert.equal(u.email, 'owner@example.test'); assert.equal(u.name, 'Owner Example'); assert.equal(u.emailVerified, true); assert.equal(u.method, 'google'); assert.equal(u.identityKey, 'google:sub-1');
  const raw = h.api.extractAuthUser({ sub: 'sub-2', email: 'raw@example.test', email_verified: 'true', displayName: 'Raw', provider: 'google' });
  assert.equal(raw.emailVerified, false, 'string "true" is not verified email');
  assert.equal(raw.identityKey, 'google:sub-2');
  assert.equal(h.api.extractAuthUser({ email: 'unverified@example.test', emailVerified: false }).emailVerified, false);
  assert.equal(h.api.extractAuthUser({ configured: true, authenticated: false }), null, 'a status object is not a user identity');
  const noEmail = h.api.extractAuthUser({ provider: 'google', subject: 'sub-3' });
  assert.equal(noEmail.email, null);

  // Real w46 runtime shapes: {configured, testMode, signedIn} and
  // {signedIn, principal, session, identity}.
  assert.equal(n({ configured: true, testMode: false, signedIn: false }).kind, 'signed_out');
  assert.equal(n({ configured: false, testMode: false, signedIn: false }).kind, 'local');
  assert.equal(n({ configured: true, testMode: false, signedIn: true }).kind, 'signed_in');
  const realMe = {
    signedIn: true,
    principal: { accountId: 'acc_1', userId: 'u_1', tenantId: 't_1', displayName: 'Owner Real', email: 'owner@example.test', platformRole: 'org_owner', status: 'active', memberships: [], roles: ['org_owner'], isOwner: true },
    session: { id: 'sess_real_1234', createdAt: '2026-12-21T10:00:00Z', lastSeenAt: '2026-12-21T10:30:00Z', idleExpiresAt: '2026-12-21T11:00:00Z', absoluteExpiresAt: '2026-12-21T22:00:00Z' },
    identity: { provider: 'google', issuer: 'https://accounts.google.com', subject: 'google-sub-123', verifiedAt: '2026-12-21T09:59:00Z' },
  };
  const realUser = h.api.extractAuthUser(realMe);
  assert.equal(realUser.name, 'Owner Real'); assert.equal(realUser.email, 'owner@example.test');
  assert.equal(realUser.method, 'google'); assert.equal(realUser.identityKey, 'google:google-sub-123');
  assert.equal(realUser.emailVerifiedKnown, false, 'the base /me has no emailVerified boolean');
  assert.equal(realUser.emailVerified, false);
  assert.equal(realUser.identityVerifiedAt, '2026-12-21T09:59:00Z');
  assert.equal(realUser.accountId, 'acc_1'); assert.equal(realUser.userId, 'u_1');
  const realSession = h.api.extractAuthSession(realMe, { configured: true, testMode: false, signedIn: true });
  assert.equal(realSession.id, 'sess_real_1234'); assert.equal(realSession.createdAt, '2026-12-21T10:00:00Z');
  assert.equal(realSession.lastSeenAt, '2026-12-21T10:30:00Z'); assert.equal(realSession.idleExpiresAt, '2026-12-21T11:00:00Z');
  assert.equal(realSession.expiresAt, '2026-12-21T22:00:00Z');

  const s = h.api.extractAuthSession(
    { user: { email: 'owner@example.test' }, session: { id: 'sess-1', channel: 'web', createdAt: '2026-12-21T10:00:00Z', lastReauthAt: '2026-12-21T10:05:00Z', expiresAt: '2026-12-21T22:00:00Z' } },
    { session: { idleTtlMs: 1800000 } },
  );
  assert.equal(s.id, 'sess-1'); assert.equal(s.channel, 'web'); assert.equal(s.createdAt, '2026-12-21T10:00:00Z'); assert.equal(s.lastReauthAt, '2026-12-21T10:05:00Z'); assert.equal(s.expiresAt, '2026-12-21T22:00:00Z');
  const p = h.api.extractAuthPolicy({ idleTtlMs: 1800000, absoluteTtlMs: 43200000, reAuthWindowMs: 300000 }, {});
  assert.equal(h.api.formatAuthDuration(p.idleTtlMs), '30 min');
  assert.equal(h.api.formatAuthDuration(p.absoluteTtlMs), '12 h');
  assert.equal(h.api.formatAuthDuration(p.reAuthWindowMs), '5 min');
  assert.equal(h.api.extractAuthPolicy({ sessionPolicy: { idleTtlMs: 1800000, absoluteTtlMs: 43200000 } }, {}).idleTtlMs, 1800000, 'nested sessionPolicy is read');
});

test('V6.4 account UI VM: footer, menu and Account & Login show verified identity only when signed in', () => {
  const h = createHarness();
  const a = h.api.state.auth;
  const btn = h.elements.get('#v3-account-button');
  a.phase = 'signed_in'; a.blocked = false;
  a.user = { name: 'Aisha <Admin>', email: 'aisha@example.test', emailVerified: true, method: 'google', identityKey: 'google:sub-1' };
  a.session = { id: 'sess-abcd1234', channel: 'web', createdAt: '2026-12-21T10:00:00Z', lastReauthAt: '2026-12-21T10:05:00Z', expiresAt: '2026-12-21T22:00:00Z' };
  a.policy = { idleTtlMs: 1800000, absoluteTtlMs: 43200000, reAuthWindowMs: 300000 };
  h.api.renderAccountFooter();
  assert.ok(btn.innerHTML.includes('Aisha &lt;Admin&gt;'), 'display name is escaped');
  assert.ok(!btn.innerHTML.includes('Aisha <Admin>'), 'no raw markup in the footer');
  assert.ok(btn.innerHTML.includes('Google · signed in'));
  assert.equal(btn.getAttribute('aria-haspopup'), 'menu');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.ok(btn.getAttribute('aria-label').includes('Aisha <Admin>'));

  const menu = h.api.accountMenuHtml();
  assert.ok(menu.includes('aisha@example.test') && menu.includes('Email verified'));
  assert.ok(menu.includes('Signed in with Google'));
  const order = ['data-account-action="settings"', 'data-account-action="account-settings"', 'data-account-action="switch-account"', 'data-account-action="add-account"', 'data-account-action="sessions"', 'data-account-action="lock"', 'data-account-action="sign-out"'];
  let last = -1; for (const marker of order) { const at = menu.indexOf(marker); assert.ok(at > last, `signed-in menu order: ${marker}`); last = at; }
  for (const label of ['Settings', 'Account &amp; Login', 'Switch account', 'Add Google account', 'Manage sessions &amp; devices', 'Lock Vanthor', 'Sign out']) assert.ok(menu.includes(label), `signed-in menu missing ${label}`);

  const settings = h.api.accountSettingsHtml();
  for (const expected of ['Account &amp; Login', 'Aisha &lt;Admin&gt;', 'aisha@example.test', 'Email verified', 'Sign-in method: Google', 'idle timeout 30 min', 'absolute timeout 12 h', 'fresh re-auth window 5 min', 'Re-authenticate with Google', 'Lock Vanthor', 'Manage sessions &amp; devices', 'Switch account', 'Add Google account', 'Auto-lock this browser after inactivity', 'Sign out here', 'Sign out everywhere', 'It does not end the server session or sign out other devices', 'ends every active session for this account on all browsers and devices']) {
    assert.ok(settings.includes(expected), `Account & Login signed-in missing: ${expected}`);
  }

  // Real /me shape: identity.verifiedAt is shown as identity verification; email
  // verification is reported as not reported rather than as "verified".
  a.user = { name: 'Owner Real', email: 'owner@example.test', emailVerified: false, emailVerifiedKnown: false, identityVerifiedAt: '2026-12-21T09:59:00Z', method: 'google', identityKey: 'google:google-sub-123' };
  h.api.renderAccountFooter();
  const realMenu = h.api.accountMenuHtml();
  assert.ok(realMenu.includes('Identity verified'), 'identity proof from /me identity.verifiedAt is shown');
  assert.ok(!realMenu.includes('Email verified'), 'does not claim email verification the runtime did not report');
  const realSettings = h.api.accountSettingsHtml();
  assert.ok(realSettings.includes('Identity verified') && realSettings.includes('Email verification not reported'));
  assert.ok(realSettings.includes('Sign-in method: Google') && realSettings.includes('Idle expiry') && realSettings.includes('Last active'));

  // Signed out: neutral, never the previous identity or account-only actions.
  a.phase = 'signed_out'; a.blocked = true; a.user = null; a.session = null; a.policy = null; a.reason = 'signed-out';
  h.api.renderAccountFooter();
  assert.ok(btn.innerHTML.includes('Sign in') && btn.innerHTML.includes('Not signed in'));
  assert.ok(!btn.innerHTML.includes('Aisha') && !btn.innerHTML.includes('aisha@example.test'));
  const outMenu = h.api.accountMenuHtml();
  for (const label of ['Sign in with Google', 'Settings', 'Account &amp; Login', 'Help &amp; connection diagnostics']) assert.ok(outMenu.includes(label), `signed-out menu missing ${label}`);
  assert.ok(!outMenu.includes('Lock Vanthor') && !outMenu.includes('Switch account') && !outMenu.includes('Sign out everywhere'));
  assert.ok(!outMenu.includes('aisha@example.test'));
  const outSettings = h.api.accountSettingsHtml();
  assert.ok(outSettings.includes('Not signed in') && outSettings.includes('Sign in with Google'));
  assert.ok(!outSettings.includes('Email verified') && !outSettings.includes('aisha@example.test'));
  const landing = h.api.renderAuthLandingHtml();
  assert.ok(landing.includes('Sign in to open your workspace') && landing.includes('Sign in with Google'));
  assert.ok(landing.includes('No projects, conversations, drafts or queue counts are loaded until then'));
  assert.ok(!landing.includes('aisha@example.test'));

  // Local/legacy: honest local wording, no fake Google identity.
  a.phase = 'local'; a.reason = 'unconfigured'; a.blocked = false; a.error = null;
  h.api.renderAccountFooter();
  assert.ok(btn.innerHTML.includes('Local workspace'));
  assert.ok(!btn.innerHTML.includes('@') && !btn.innerHTML.includes('Google account'));
  const localMenu = h.api.accountMenuHtml();
  assert.ok(localMenu.includes('Local workspace') && localMenu.includes('Google sign-in is not configured on this runtime'));
  assert.ok(localMenu.includes('Sign in with Google') && localMenu.includes('Settings') && localMenu.includes('Help &amp; connection diagnostics'));
  const localSettings = h.api.accountSettingsHtml();
  assert.ok(localSettings.includes('Local workspace — not signed in') && localSettings.includes('Google sign-in is not configured on this runtime yet.'));
});

test('V6.4 account UI VM: signed-out status fails closed — no workspaces, projects, counts or /me call', async () => {
  const h = createHarness({ authStatus: { configured: true, authenticated: false } });
  await h.api.init();
  const a = h.api.state.auth;
  assert.equal(a.phase, 'signed_out');
  assert.equal(a.blocked, true);
  assert.equal(h.api.getNav(), null);
  assert.equal(h.api.state.projects.length, 0);
  assert.equal(h.api.state.actionCounts, 0);
  assert.ok(h.fetchCalls.includes('/api/v1/auth/status'));
  assert.ok(!h.fetchCalls.includes('/api/v1/auth/me'), 'no identity request while signed out');
  for (const prefix of ['/api/v1/workspaces', '/api/v1/projects', '/api/v1/inbox', '/api/v1/workforce/roles', '/api/v1/models', '/api/v1/conversations']) {
    assert.ok(!h.fetchCalls.some((url) => url.startsWith(prefix)), `signed-out boot must not load ${prefix}`);
  }
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('Sign in to open your workspace') && view.includes('Sign in with Google'));
  assert.ok(!view.includes('Owner'));
  const btn = h.elements.get('#v3-account-button');
  assert.ok(btn.innerHTML.includes('Sign in'));
  assert.ok(!btn.innerHTML.includes('Owner') && !btn.innerHTML.includes('aisha@example.test'));
  assert.equal(h.elements.get('#v3-app').classList.contains('auth-blocked'), true);
  assert.equal(h.elements.get('#v3-bottom').hidden, true, 'mobile bottom nav is hidden while signed out');
});

test('V6.4 account UI VM: signed-in verifies /me first, then boots the workspace and keeps four tabs', async () => {
  const h = createHarness({
    authStatus: { configured: true, authenticated: true, session: { channel: 'web', idleTtlMs: 1800000 } },
    authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google', identityKey: 'google:sub-1' } },
  });
  await h.api.init();
  const a = h.api.state.auth;
  assert.equal(a.phase, 'signed_in');
  assert.equal(a.blocked, false);
  assert.equal(a.user.email, 'aisha@example.test');
  assert.equal(a.user.emailVerified, true);
  assert.equal(a.policy.idleTtlMs, 1800000);
  assert.ok(h.fetchCalls.includes('/api/v1/auth/status'));
  assert.ok(h.fetchCalls.includes('/api/v1/auth/me'));
  assert.ok(h.api.getNav(), 'workspace route booted after verified identity');
  assert.ok(h.fetchCalls.includes('/api/v1/projects?workspaceId=w1'));
  assert.ok(h.fetchCalls.includes('/api/v1/inbox?status=open'));
  const tabs = h.elements.get('#v3-primary-tabs').innerHTML;
  assert.equal(count(tabs, 'data-primary-tab='), 4, 'Chat / Code / Game Studio / Marketplace remain');
  assert.ok(tabs.includes('data-primary-tab="chat"') && tabs.includes('data-primary-tab="code"') && tabs.includes('data-primary-tab="game"') && tabs.includes('data-primary-tab="marketplace"'));
  assert.ok(h.elements.get('#v3-account-button').innerHTML.includes('Aisha'));
  assert.ok(h.elements.get('#v3-account-button').innerHTML.includes('Google · signed in'));
  assert.equal(h.elements.get('#v3-app').classList.contains('auth-blocked'), false);
  assert.equal(h.elements.get('#v3-bottom').hidden, false, 'mobile bottom nav returns after verified sign-in');
});

test('V6.4 account UI VM: a failed /me or failed status blocks content and retry recovers only after /me verifies', async () => {
  // /me 401 after a signed-in status: fail closed to signed-out with no data loaded.
  const h = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { httpStatus: 401, body: { error: 'session_invalid' } } });
  await h.api.init();
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.blocked, true);
  assert.equal(h.api.state.auth.user, null);
  assert.ok(!h.fetchCalls.includes('/api/v1/workspaces'));
  assert.ok(!h.api.getNav());
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('Sign in to open your workspace'));
  assert.ok(view.includes('Your session could not be verified'));

  // /me 500: no fake identity, no content; Retry boots only after a real verified /me.
  const h2 = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { httpStatus: 500, body: { error: 'boom' } } });
  await h2.api.init();
  assert.equal(h2.api.state.auth.phase, 'error');
  assert.equal(h2.api.state.auth.blocked, true);
  assert.equal(h2.api.state.auth.user, null);
  assert.ok(!h2.fetchCalls.includes('/api/v1/workspaces'));
  assert.ok(h2.api.state.auth.error.includes('identity could not be verified'));
  assert.ok(h2.elements.get('#v3-view').innerHTML.includes("We couldn't confirm your account"));
  assert.ok(h2.elements.get('#v3-view').innerHTML.includes('Retry account check'));

  h2.auth.status = { configured: true, authenticated: true };
  h2.auth.me = { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google', identityKey: 'google:sub-1' } };
  await h2.api.retryAccountResolution();
  assert.equal(h2.api.state.auth.phase, 'signed_in');
  assert.equal(h2.api.state.auth.blocked, false);
  assert.ok(h2.api.getNav());
  assert.ok(h2.fetchCalls.includes('/api/v1/projects?workspaceId=w1'));

  // Status 500 without a signed-in hint: blocked error, nothing loaded.
  const h3 = createHarness({ authStatus: { httpStatus: 500, body: { error: 'db down' } } });
  await h3.api.init();
  assert.equal(h3.api.state.auth.phase, 'error');
  assert.equal(h3.api.state.auth.blocked, true);
  assert.ok(!h3.fetchCalls.includes('/api/v1/workspaces'));
  assert.ok(!h3.fetchCalls.includes('/api/v1/auth/me'));
});

test('V6.4 account UI VM: missing auth routes (404) fall back to honest legacy local mode', async () => {
  const h = createHarness(); // default /api/v1/auth/status → 404
  await h.api.init();
  const a = h.api.state.auth;
  assert.equal(a.phase, 'local');
  assert.equal(a.blocked, false);
  assert.equal(a.user, null);
  assert.equal(a.reason, 'unconfigured');
  assert.ok(h.api.getNav(), 'legacy local workspace still boots');
  assert.ok(h.fetchCalls.includes('/api/v1/projects?workspaceId=w1'));
  const localTabs = h.elements.get('#v3-primary-tabs').innerHTML;
  assert.equal(count(localTabs, 'data-primary-tab='), 4);
  assert.ok(localTabs.includes('data-primary-tab="marketplace"'), 'marketplace tab is present in legacy local mode too');
  const btn = h.elements.get('#v3-account-button');
  assert.ok(btn.innerHTML.includes('Local workspace'));
  assert.ok(btn.innerHTML.includes('Not signed in'));
  assert.ok(!btn.innerHTML.includes('@'));
  assert.equal(h.elements.get('#v3-app').classList.contains('auth-blocked'), false);
  const menu = h.api.accountMenuHtml();
  assert.ok(menu.includes('Local workspace') && menu.includes('Sign in with Google') && menu.includes('Settings') && menu.includes('Help &amp; connection diagnostics'));
  // Opening Settings through the gear / account section path works in local mode.
  await h.api.openAccountSettings();
  await tick();
  assert.equal(h.api.state.view, 'settings');
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('id="v3-account-settings"'));
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('Local workspace — not signed in'));
});

test('V6.4 account UI VM: Google start uses the contract route, rejects unsafe redirects and reports absent routes', async () => {
  const h = createHarness();
  h.api.state.auth.phase = 'signed_out'; h.api.state.auth.blocked = true;
  await h.api.startGoogleSignIn({ intent: 'signin' });
  let call = h.calls.find((entry) => entry.path === '/api/v1/auth/google/start');
  assert.ok(call && call.method === 'POST');
  assert.deepEqual(call.body, { returnTo: '/v3', channel: 'web' });
  assert.equal(h.assignCalls.length, 1);
  assert.ok(h.assignCalls[0].startsWith('https://accounts.google.com/'));

  // Unsafe off-site redirect is refused before navigation.
  h.auth.start = { url: 'https://evil.example/steal' };
  await h.api.startGoogleSignIn({ intent: 'signin' });
  assert.equal(h.assignCalls.length, 1, 'unsafe redirect ignored');
  assert.ok(h.api.state.auth.notice.text.includes('unexpected sign-in redirect'));
  assert.equal(h.api.isSafeAuthRedirect('javascript:alert(1)'), false);
  assert.equal(h.api.isSafeAuthRedirect('//evil.example/x'), false);
  assert.equal(h.api.isSafeAuthRedirect('/v3'), true);
  assert.equal(h.api.isSafeAuthRedirect('http://127.0.0.1:4567/oauth'), true);
  assert.equal(h.api.isSafeAuthRedirect('https://accounts.google.com/o/oauth2/v2/auth'), true);
  assert.equal(h.api.authStartUrl({ authorizationUrl: 'https://accounts.google.com/x' }), 'https://accounts.google.com/x');
  assert.equal(h.api.authStartUrl({ redirectTo: '/v3' }), '/v3');
  assert.equal(h.api.authStartUrl({}), null);

  // Absent route is reported as not configured, never as a fake success.
  h.auth.start = { httpStatus: 404, body: { error: 'not found' } };
  await h.api.startGoogleSignIn({ intent: 'signin' });
  assert.equal(h.assignCalls.length, 1);
  assert.ok(h.api.state.auth.notice.text.includes('not configured on this runtime yet'));
  assert.equal(h.api.state.auth.busy, null);

  // Extra intents carry explicit flags (reauth / switch / add account).
  h.auth.start = { url: 'https://accounts.google.com/o/oauth2/v2/auth?state=s2' };
  await h.api.startGoogleSignIn({ intent: 'reauth', prompt: 'select_account' });
  call = h.calls.filter((entry) => entry.path === '/api/v1/auth/google/start').at(-1);
  assert.deepEqual(call.body, { returnTo: '/v3', channel: 'web', intent: 'reauth', reauth: true, prompt: 'select_account' });
  await h.api.startGoogleSignIn({ intent: 'add_account', prompt: 'select_account' });
  call = h.calls.filter((entry) => entry.path === '/api/v1/auth/google/start').at(-1);
  assert.deepEqual(call.body, { returnTo: '/v3', channel: 'web', intent: 'add_account', addAccount: true, prompt: 'select_account' });
  await h.api.startGoogleSignIn({ intent: 'switch_account', prompt: 'select_account' });
  call = h.calls.filter((entry) => entry.path === '/api/v1/auth/google/start').at(-1);
  assert.deepEqual(call.body, { returnTo: '/v3', channel: 'web', intent: 'switch_account', switchAccount: true, prompt: 'select_account' });
});

test('V6.4 account UI VM: sign out here/all posts the scope, clears content, mirrors and the previous identity', async () => {
  const h = createHarness({
    authStatus: { configured: true, authenticated: true },
    authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google', identityKey: 'google:sub-1' } },
    storage: { 'shall.v3.project': 'p1', 'shall.v3.draft.p1.new.chat': 'private draft text', 'shall.v3.conversation.p1': 'c1', 'shall.v3.permission': 'full_admin' },
  });
  await h.api.init();
  assert.ok(h.api.state.auth.user);
  assert.ok(h.api.getNav());
  const result = await h.api.performSignOut('all');
  assert.equal(result, true);
  const logout = h.calls.filter((entry) => entry.path === '/api/v1/auth/logout').at(-1);
  assert.equal(logout.method, 'POST');
  assert.deepEqual(logout.body, { scope: 'all', everywhere: true });
  const a = h.api.state.auth;
  assert.equal(a.phase, 'signed_out'); assert.equal(a.blocked, true); assert.equal(a.user, null); assert.equal(a.session, null);
  assert.equal(h.api.getNav(), null);
  assert.equal(h.api.state.projects.length, 0); assert.equal(h.api.state.workspaces.length, 0); assert.equal(h.api.state.actionCounts, 0);
  assert.equal(h.api.state.projects.length, 0);
  assert.ok(!h.storage.has('shall.v3.draft.p1.new.chat'), 'draft mirror cleared on sign-out');
  assert.ok(!h.storage.has('shall.v3.conversation.p1'));
  assert.ok(!h.storage.has('shall.v3.project'));
  assert.ok(!h.storage.has('shall.v3.permission'));
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('Sign in to open your workspace'));
  assert.ok(!view.includes('aisha@example.test') && !view.includes('Aisha'));
  const btn = h.elements.get('#v3-account-button');
  assert.ok(btn.innerHTML.includes('Sign in') && !btn.innerHTML.includes('Aisha'));
  assert.equal(h.elements.get('#v3-app').classList.contains('auth-blocked'), true);
  assert.equal(h.historyCalls.at(-1)[0], 'replace');
  assert.equal(h.historyCalls.at(-1)[1], '/v3');

  // Sign out here carries the here-only scope.
  const h2 = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { user: { email: 'a@example.test', emailVerified: true, provider: 'google' } } });
  await h2.api.init();
  await h2.api.performSignOut('here');
  assert.deepEqual(h2.calls.filter((entry) => entry.path === '/api/v1/auth/logout').at(-1).body, { scope: 'here', everywhere: false });

  // A failing logout keeps the signed-in state and reports the error.
  const h3 = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { user: { email: 'a@example.test', emailVerified: true, provider: 'google' } }, authLogout: { httpStatus: 500, body: { error: 'db down' } } });
  await h3.api.init();
  const failed = await h3.api.performSignOut('here');
  assert.equal(failed, false);
  assert.equal(h3.api.state.auth.phase, 'signed_in');
  assert.ok(h3.api.state.auth.notice.text.includes('Sign-out failed'));
});

test('V6.4 account UI VM: sign out everywhere is never claimed unless the runtime confirms it', async () => {
  const profile = { configured: true, testMode: false, signedIn: true };
  const me = { signedIn: true, principal: { accountId: 'acc_1', userId: 'u_1', displayName: 'Owner Real', email: 'owner@example.test' }, session: { id: 'sess_real_1234', createdAt: '2026-12-21T10:00:00Z' }, identity: { provider: 'google', subject: 'google-sub-123', verifiedAt: '2026-12-21T09:59:00Z' } };
  // The base runtime's logout ends only this session and returns {ok:true,signedIn:false}.
  const h = createHarness({ authStatus: profile, authMe: me, authLogout: { ok: true, signedIn: false } });
  await h.api.init();
  assert.equal(await h.api.performSignOut('all'), true);
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.notice.kind, 'error');
  assert.ok(h.api.state.auth.notice.text.includes('other devices may still be signed in'));
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('other devices may still be signed in'), 'the signed-out screen says the other sessions were not confirmed');
  assert.ok(h.elements.get('#v3-toast').textContent.includes('Other devices were not confirmed'));
  // Only an explicit runtime confirmation lets the UI say "everywhere".
  const h2 = createHarness({ authStatus: profile, authMe: me, authLogout: { ok: true, everywhere: true, revokedCount: 2 } });
  await h2.api.init();
  assert.equal(await h2.api.performSignOut('all'), true);
  assert.equal(h2.api.state.auth.notice, null);
  assert.equal(h2.elements.get('#v3-toast').textContent, 'Signed out everywhere.');
});

test('V6.4 account UI VM: sign-out bumps the auth epoch and late loader renders cannot overwrite the signed-out screen', async () => {
  const h = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google', identityKey: 'google:sub-1' } } });
  await h.api.init();
  const before = h.api.state.auth.epoch;
  await h.api.performSignOut('here');
  assert.ok(h.api.state.auth.epoch > before, 'sign-out bumps the epoch so in-flight api responses are rejected');
  const landing = h.elements.get('#v3-view').innerHTML;
  assert.ok(landing.includes('Sign in to open your workspace'));
  // A late loader from before the sign-out still holds old messages; guarded
  // renderers must leave the sign-in landing untouched and not refill counts.
  h.api.state.messages = [{ id: 'old-message', prompt_text: 'previous account prompt', status: 'done' }];
  h.api.state.actionCounts = 4;
  h.api.renderChat();
  h.api.renderNav();
  h.api.renderPrimaryTabs();
  assert.equal(h.elements.get('#v3-view').innerHTML, landing, 'late renderChat cannot overwrite the signed-out view');
  assert.equal(h.elements.get('#v3-nav').innerHTML, '');
  assert.equal(h.elements.get('#v3-primary-tabs').innerHTML, '');
  assert.ok(!h.elements.get('#v3-view').innerHTML.includes('previous account prompt'));
});

test('V6.4 account UI VM: Escape closes the menu and restores focus; Cmd+, opens Settings and its Account & Login section', async () => {
  const h = createHarness({
    authStatus: { configured: true, authenticated: true },
    authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google', identityKey: 'google:sub-1' } },
  });
  await h.api.init();
  const btn = h.elements.get('#v3-account-button');
  h.api.openAccountMenu();
  assert.equal(h.api.state.auth.menuOpen, true);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  btn.focus();
  h.document.dispatch('keydown', { key: 'Escape', metaKey: false, ctrlKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(h.api.state.auth.menuOpen, false, 'Escape closes the account menu');
  assert.equal(h.document.activeElement, btn, 'Escape restores focus to the trigger');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');

  h.document.dispatch('keydown', { key: ',', code: 'Comma', metaKey: true, ctrlKey: false, preventDefault() {}, stopPropagation() {} });
  const opened = await waitFor(() => h.api.state.view === 'settings' && h.document.activeElement?.id === 'v3-account-settings');
  assert.equal(opened, true, 'Cmd+, opens Settings and focuses Account & Login');
  const view = h.elements.get('#v3-view').innerHTML;
  assert.ok(view.includes('id="v3-account-settings"'));
  assert.ok(view.includes('Account &amp; Login'));
  assert.ok(view.includes('aisha@example.test'));
  assert.equal(h.api.state.auth.settingsOpen, true);

  // Gear uses the same Settings path (go back to chat first so navigation is real).
  await h.api.setView('chat');
  await tick();
  h.elements.get('#v3-account-gear').dispatch('click', {});
  const gearOpened = await waitFor(() => h.api.state.view === 'settings');
  assert.equal(gearOpened, true, 'gear opens the same Settings');
});

test('V6.4 account UI VM: Lock Vanthor clears content and shows the local/server lock screen; sign-out works from lock', async () => {
  const h = createHarness({
    authStatus: { configured: true, authenticated: true },
    authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google', identityKey: 'google:sub-1' } },
    authLock: { locked: true },
  });
  await h.api.init();
  assert.ok(h.api.getNav());
  await h.api.lockShall('manual');
  const a = h.api.state.auth;
  assert.equal(a.locked, true); assert.equal(a.lockMode, 'server'); assert.equal(a.busy, null);
  assert.equal(h.api.getNav(), null);
  assert.equal(h.api.state.projects.length, 0);
  assert.equal(h.api.state.conversations.length, 0);
  assert.equal(h.api.state.messages.length, 0);
  assert.equal(h.api.state.actionCounts, 0);
  assert.equal(h.elements.get('#v3-view').innerHTML, '', 'workspace DOM is cleared while locked');
  const lock = h.elements.get('#v3-lock-screen');
  assert.ok(lock && lock.innerHTML.includes('Vanthor is locked'));
  assert.ok(lock.innerHTML.includes('Unlock with Google'));
  assert.ok(lock.innerHTML.includes('The runtime confirmed this session is locked'));
  assert.equal(h.elements.get('#v3-app').inert, true);
  assert.equal(await h.api.bootNavigation(), false, 'locked state cannot boot workspace data');
  h.api.openPalette();
  assert.equal(h.elements.get('#v3-palette').hidden, true, 'palette cannot open while locked');
  // No workspace endpoint is hit after the lock reset.
  const afterLock = h.fetchCalls.length;
  h.document.dispatch('keydown', { key: 'k', metaKey: true, ctrlKey: false, preventDefault() {} });
  await tick(2);
  assert.equal(h.fetchCalls.length, afterLock);

  // Signing out from the lock screen goes through the same logout contract.
  const out = await h.api.performSignOut('here');
  assert.equal(out, true);
  assert.equal(h.api.state.auth.phase, 'signed_out');
  assert.equal(h.api.state.auth.locked, false);
  assert.ok(h.elements.get('#v3-view').innerHTML.includes('Sign in to open your workspace'));

  // Without a lock route the UI says so honestly and applies a local screen lock.
  const hLocal = createHarness({
    authStatus: { configured: true, authenticated: true },
    authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google' } },
    authLock: { httpStatus: 404, body: { error: 'not implemented' } },
  });
  await hLocal.api.init();
  await hLocal.api.lockShall('manual');
  assert.equal(hLocal.api.state.auth.locked, true);
  assert.equal(hLocal.api.state.auth.lockMode, 'local');
  assert.ok(hLocal.elements.get('#v3-lock-screen').innerHTML.includes('Local screen lock only'));
});

test('V6.4 account UI VM: local draft mirrors are cleared when a different verified account signs in', () => {
  const h = createHarness({ storage: { 'shall.v3.accountScope': 'google:old', 'shall.v3.project': 'p-old', 'shall.v3.draft.p-old.new.chat': 'old private draft', 'shall.v3.conversation.p-old': 'c-old', 'shall.v3.expanded': '["x"]' } });
  h.api.applyAccountScope({ identityKey: 'google:new' });
  assert.equal(h.storage.get('shall.v3.accountScope'), 'google:new');
  assert.ok(!h.storage.has('shall.v3.draft.p-old.new.chat'));
  assert.ok(!h.storage.has('shall.v3.conversation.p-old'));
  assert.ok(!h.storage.has('shall.v3.project'));
  assert.ok(!h.storage.has('shall.v3.expanded'));

  // Same account keeps its reload mirrors.
  const h2 = createHarness({ storage: { 'shall.v3.accountScope': 'google:same', 'shall.v3.project': 'p1', 'shall.v3.draft.p1.new.chat': 'draft' } });
  h2.api.applyAccountScope({ identityKey: 'google:same' });
  assert.equal(h2.storage.get('shall.v3.project'), 'p1');
  assert.equal(h2.storage.get('shall.v3.draft.p1.new.chat'), 'draft');

  // First scoped sign-in drops legacy unscoped drafts rather than showing them to the new account.
  const h3 = createHarness({ storage: { 'shall.v3.project': 'legacy-p', 'shall.v3.draft.legacy-p.new.chat': 'legacy draft' } });
  h3.api.applyAccountScope({ identityKey: 'google:first' });
  assert.ok(!h3.storage.has('shall.v3.draft.legacy-p.new.chat'));
  assert.ok(!h3.storage.has('shall.v3.project'));
});

test('V6.4 account UI VM: Help & connection diagnostics and sessions modal are honest when optional routes are absent', async () => {
  const h = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google' } } });
  await h.api.init();
  h.api.openHelpDiagnostics();
  let box = h.elements.get('#v3-modal-box');
  assert.ok(box.innerHTML.includes('Help &amp; connection diagnostics'));
  assert.ok(box.innerHTML.includes('/api/v1/auth/status'));
  h.elements.get('#v3-help-check').dispatch('click', {});
  const healthChecked = await waitFor(() => h.document.querySelector('#v3-help-health').innerHTML.includes('Runtime ok'));
  assert.equal(healthChecked, true, 'health check reports the runtime response');
  assert.ok(h.fetchCalls.includes('/api/v1/health'));
  h.elements.get('#v3-help-runtime').dispatch('click', {});
  const runtimeOpened = await waitFor(() => h.elements.get('#v3-modal-box').innerHTML.includes('Runtime diagnostics'));
  assert.equal(runtimeOpened, true, 'runtime diagnostics opens from Help');
});

test('V6.4 account UI VM: optional session listing and missing lock route do not fabricate session data', async () => {
  const h = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google' } }, authSessions: { sessions: [
    { id: 'sess-1', channel: 'web', current: true, createdAt: '2026-12-21T10:00:00Z' },
    { id: 'sess-2', channel: 'mobile', label: 'Phone', lastSeenAt: '2026-12-21T11:00:00Z', expiresAt: '2026-12-21T22:00:00Z' },
  ] } });
  await h.api.init();
  await h.api.handleAuthAction('sessions');
  await tick();
  const body = h.elements.get('#v3-sessions-body');
  assert.ok(body.innerHTML.includes('This browser'));
  assert.ok(body.innerHTML.includes('Phone'));
  assert.ok(body.innerHTML.includes('data-session-revoke="sess-2"'));
  assert.ok(!body.innerHTML.includes('data-session-revoke="sess-1"'), 'current session has no revoke button');

  const h404 = createHarness({ authStatus: { configured: true, authenticated: true }, authMe: { user: { name: 'Aisha', email: 'aisha@example.test', emailVerified: true, provider: 'google' } }, authSessions: { httpStatus: 404, body: { error: 'not implemented' } } });
  await h404.api.init();
  await h404.api.handleAuthAction('sessions');
  await tick();
  const missing = h404.elements.get('#v3-sessions-body');
  assert.ok(missing.innerHTML.includes('does not expose a session list yet'));
  assert.ok(missing.innerHTML.includes('Sign out everywhere'));
});
