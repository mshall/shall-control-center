// V6.5 §6.4 connection UI — static wiring checks + a VM of the REAL
// v3-client.js source (same import-stripped VM boundary as v65-ui-integrations)
// with the real pluginDiscover/updateCenter/logoMotion exports and a mocked
// fetch. Drives the actual host functions: Connections tab, provider detail
// panel, begin connect, disconnect + revocation, default switch, callback
// return handling and the safe-code messages. Never touches a real provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import { CATALOG_ENTRIES, CATALOG_VERSION, CATALOG_AS_OF } from '../../../packages/shall-plugins/src/catalog.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const TOKEN = 'tok_' + 'ab'.repeat(24);
const STATE_SECRET = 'state_' + 'cd'.repeat(24);
const AUTH_CODE = 'code_' + 'ef'.repeat(24);
const count = (haystack, needle) => haystack.split(needle).length - 1;
function sliceBetween(start, end) {
  const a = SOURCE.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = SOURCE.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return SOURCE.slice(a, b);
}
const CONNECTION_BLOCK = sliceBetween('// V6.5 §6.4 — Plugin connections / accounts.', '// --- Settings → Appearance → Logo motion');

// ---------------------------------------------------------------------------
// Static wiring checks
// ---------------------------------------------------------------------------
test('V6.5 connection UI: client wires the connection routes, safe URL validation and safe-code handling', () => {
  assert.ok(SOURCE.includes("data-plugin-tab=\"connections\""), 'Connections tab exists in Plugins view');
  assert.ok(SOURCE.includes('function loadPluginConnections('), 'connection loader exists');
  assert.ok(SOURCE.includes('/api/v1/plugins/connections?${params.toString()}'), 'GET /api/v1/plugins/connections is used');
  assert.ok(SOURCE.includes("params.set('providerId', key)"), 'providerId query is sent for provider detail');
  assert.ok(SOURCE.includes("params.set('includeDisconnected', '1')"), 'disconnect history is requested for honest Disconnected state');
  assert.ok(SOURCE.includes('/api/v1/plugins/connections/${encodeURIComponent(id)}/begin'), 'begin route used');
  assert.ok(SOURCE.includes('/api/v1/plugins/connections/${encodeURIComponent(cid)}/disconnect'), 'disconnect route used');
  assert.ok(SOURCE.includes('/api/v1/plugins/connections/${encodeURIComponent(cid)}/default'), 'default route used');
  assert.ok(SOURCE.includes("method: 'POST', body: JSON.stringify(body)"), 'begin/disconnect/default are POST JSON');
  assert.ok(SOURCE.includes('location.assign(authorizationUrl)'), 'authUrl is navigated to via location.assign');
  assert.ok(SOURCE.includes('function pluginConnectionAuthorizationUrl('), 'authorizationUrl validation exists');
  assert.ok(SOURCE.includes("url.protocol === 'https:'"), 'https authUrl accepted');
  assert.ok(SOURCE.includes("url.protocol === 'http:' && loopback"), 'loopback http authUrl accepted for the local test provider');
  assert.ok(SOURCE.includes("host === '127.0.0.1' || host === 'localhost'"), 'loopback hosts are explicit');
  assert.ok(SOURCE.includes('pluginConnectionReturnRoute'), 'returnTarget.route is built');
  assert.ok(SOURCE.includes("pluginConnection=return&pluginConnectionProvider="), 'return route carries only the safe return marker');
  assert.ok(SOURCE.includes('pluginConnectionCaptureReturnFromLocation()'), 'callback return query is captured before route rewrite');
  assert.ok(SOURCE.includes('document.referrer'), 'same-origin callback referrer can classify denied/error safely');
  assert.ok(SOURCE.includes('pluginConnectionProviderErrorCode'), 'provider error code mapping exists');
  assert.ok(SOURCE.includes("if (value === 'access_denied') return 'authorization_denied';"), 'access_denied maps to the lifecycle authorization_denied code');
  assert.ok(SOURCE.includes('pluginConnectionStripQuery'), 'return markers are stripped from the URL');
  assert.ok(SOURCE.includes('pluginConnectionCodeMessage'), 'messages come from the safe code allow-list');
  assert.ok(SOURCE.includes('configuration_required:'), 'configuration_required message exists');
  assert.ok(SOURCE.includes('authorization_denied:'), 'authorization_denied message exists');
  assert.ok(SOURCE.includes('attempt_expired:') && SOURCE.includes('storage_failed:'), 'retryable lifecycle codes exist');
  assert.ok(SOURCE.includes('pluginConnectionFinalizeReturn'), 'return is finalized after reloading status');
  assert.ok(SOURCE.includes("data-plugin-connection-result="), 'result banner is marked for success/error/denied/retry');
  assert.ok(SOURCE.includes("data-plugin-connection-revocation"), 'revocation instructions region exists');
  assert.ok(SOURCE.includes("typeof confirm === 'function'") && SOURCE.includes('Disconnect ${label} from ${providerName}?'), 'disconnect asks for confirm first');
  assert.ok(SOURCE.includes('revocation.instructions'), 'revocation instructions are rendered');
  assert.ok(SOURCE.includes('pluginConnectionSafeHttps'), 'revocation URL is restricted to https');
  assert.ok(SOURCE.includes('data-plugin-connection-action="default"'), 'optional default switch surface exists');
  assert.ok(SOURCE.includes('data-plugin-connection-action="connect"'), 'Begin connect surface exists');
  assert.ok(SOURCE.includes('data-plugin-connection-panel'), 'connection panel is injected into the provider detail');
  assert.ok(SOURCE.includes('pluginConnectionDetailHtml(selectedId)'), 'paintDiscoverHost uses the selected provider detail');
  assert.ok(SOURCE.includes('pluginConnectionEnsureProviderDetail'), 'opening a provider detail loads its provider-filtered status');
  assert.ok(SOURCE.includes('if (t.dataset.pluginConnectionAction) { handlePluginConnectionClick(t); return; }'), 'delegated Plugins click handles connection actions');

  // No token field is read or rendered by the connection UI block.
  assert.ok(!/accessToken|refreshToken|codeVerifier|code_verifier/.test(CONNECTION_BLOCK), 'connection UI never touches token/verifier fields');
  assert.ok(CONNECTION_BLOCK.includes('normalizePluginConnectionPayload(raw)'), 'payload passes an allow-list copy');
  assert.ok(CONNECTION_BLOCK.includes("providerId: typeof raw.providerId === 'string'"), 'record copies named fields only');
  assert.ok(!CONNECTION_BLOCK.includes('raw.connections ? raw.connections : null') && !CONNECTION_BLOCK.includes('...raw'), 'payload is not spread wholesale');

  // Existing Discover/Tools/Updates/queue/Goals/auth/sidebar hooks remain.
  for (const marker of ['function handlePluginDiscoverClick(t)', 'function handlePluginDiscoverInput(e)', 'function handlePluginDiscoverKeydown(e)',
    'buildToolsPickerModel(', 'renderToolsPickerHost(', 'updatesSettingsHtml()', 'renderQueueUi(', 'ensureComposerGoalButton(',
    'renderLockScreen(', 'renderSidebarModel(', 'data-plugin-tab="installed"', 'data-plugin-tab="discover"']) {
    assert.ok(SOURCE.includes(marker), `preserved marker: ${marker}`);
  }
  assert.ok(SOURCE.includes("toast('Credential setup is not available in this build yet. No connection was made.')"), 'legacy harness fallback setup toast stays');
  assert.ok(SOURCE.includes("toast('Disconnect is not available from this screen yet. No credential was changed.')"), 'legacy harness fallback disconnect toast stays');
});

test('V6.5 connection UI CSS: connection panel styles use v3 tokens only and have a mobile rule', () => {
  const section = CSS.slice(CSS.indexOf('V6.5 §6.4 — Plugin connections / accounts.'));
  assert.ok(section.length > 0, 'connection CSS section exists');
  for (const selector of ['.plugin-connections', '.plugin-connection-card', '.plugin-connection-badge', '.plugin-connection-account',
    '.plugin-connection-result', '.plugin-connection-revocation', '.plugin-connection-error', '.plugin-connection-panel']) {
    assert.ok(section.includes(selector), `css selector: ${selector}`);
  }
  assert.ok(section.includes('var(--line)') && section.includes('var(--surface)') && section.includes('var(--green)') && section.includes('var(--red)'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(section), 'no fixed colour literals');
  assert.ok(!section.includes('url(') && !section.includes('@import'), 'no external assets');
  assert.ok(section.includes('@media (max-width: 620px)') && section.includes('min-height: 38px;'), 'mobile tap targets');
});

// ---------------------------------------------------------------------------
// VM harness (same DOM shim approach as v65-ui-integrations.test.js)
// ---------------------------------------------------------------------------
const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 400) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

const SEEDS = [
  { providerId: 'github', providerName: 'GitHub', configured: true, requestedScopes: ['read:user', 'repo'], capabilities: [{ id: 'repos', title: 'Repositories' }] },
  { providerId: 'gitlab', providerName: 'GitLab', configured: false, requestedScopes: ['read_user'], capabilities: [{ id: 'projects', title: 'Projects' }] },
  { providerId: 'slack', providerName: 'Slack', configured: true, requestedScopes: ['channels:read'], capabilities: [{ id: 'channels', title: 'Channels' }] },
  { providerId: 'dropbox', providerName: 'Dropbox', configured: true, requestedScopes: ['files.metadata.read'], capabilities: [{ id: 'files', title: 'Files' }] },
  { providerId: 'linear', providerName: 'Linear', configured: true, requestedScopes: ['read'], capabilities: [{ id: 'issues', title: 'Issues' }] },
];

function fixtureConnections() {
  return [
    {
      id: 'conn_gh_1', providerId: 'github', providerName: 'GitHub', status: 'Connected', isDefault: true,
      account: { subject: 'gh-1001', username: 'ada', email: 'ada@example.test', displayName: 'Ada Lovelace' },
      requestedScopes: ['read:user', 'repo'], grantedScopes: ['read:user', 'repo'], missingScopes: [],
      capabilities: [{ id: 'repos', title: 'Repositories' }], usefulCapabilityCount: 1,
      connectedAt: '2026-12-21T10:00:00.000Z', credentialPresent: true, credentialExpiresAt: '2027-01-20T10:00:00.000Z',
      // Deliberately injected token-like fields: the UI must never render or copy them.
      accessToken: TOKEN, refreshToken: TOKEN, codeVerifier: 'verifier_' + STATE_SECRET, scope: { userKey: 'owner', workspaceId: 'w1' },
    },
    {
      id: 'conn_gh_2', providerId: 'github', providerName: 'GitHub', status: 'Connected · Limited', isDefault: false,
      account: { subject: 'gh-1002', username: 'grace', displayName: '<img src=x onerror=alert(1)>' },
      requestedScopes: ['read:user', 'repo'], grantedScopes: ['read:user'], missingScopes: ['repo'],
      capabilities: [{ id: 'repos', title: 'Repositories' }], usefulCapabilityCount: 1,
      connectedAt: '2026-12-21T11:00:00.000Z', credentialPresent: true, credentialExpiresAt: null,
      accessToken: TOKEN, refreshToken: TOKEN, scope: { userKey: 'owner', workspaceId: 'w1' },
    },
    {
      id: 'conn_slack_1', providerId: 'slack', providerName: 'Slack', status: 'Reconnect required', isDefault: false,
      account: { subject: 'slack-1', displayName: 'Shall Workspace' }, errorCode: 'credential_missing', needsReconnect: true,
      credentialPresent: false, connectedAt: '2026-12-20T09:00:00.000Z', credentialExpiresAt: null,
      requestedScopes: ['channels:read'], grantedScopes: ['channels:read'], missingScopes: [], capabilities: [], usefulCapabilityCount: 0,
      scope: { userKey: 'owner', workspaceId: 'w1' },
    },
    {
      id: 'conn_dbx_1', providerId: 'dropbox', providerName: 'Dropbox', status: 'Disconnected', isDefault: false,
      account: { subject: 'dbx-1', displayName: 'Old Dropbox' }, disconnectedAt: '2026-12-19T08:00:00.000Z',
      credentialPresent: false, connectedAt: '2026-12-18T08:00:00.000Z',
      requestedScopes: ['files.metadata.read'], grantedScopes: ['files.metadata.read'], missingScopes: [], capabilities: [], usefulCapabilityCount: 0,
      scope: { userKey: 'owner', workspaceId: 'w1' },
    },
  ];
}

function createHarness() {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const quickThemeButtons = [];
  const quickLocaleButtons = [];
  let document;

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value);
        this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild() {}, insertBefore() {}, remove() {},
      focus() { if (document) document.activeElement = el; },
      blur() {}, click() {}, scrollIntoView() {},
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

  for (const id of ['v3-modal', 'v3-palette', 'v3-toast', 'v3-view']) { const el = makeElement('div'); el.id = id; el.hidden = id !== 'v3-view'; }
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    const el = makeElement('div');
    if (selector.startsWith('#')) el.id = selector.slice(1);
    elements.set(selector, el);
    return el;
  }
  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) {
      this._attrs[name] = String(value);
      if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value);
    },
    getAttribute(name) {
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel];
      }
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null, referrer: '',
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll(selector) {
      if (selector === '[data-quick-theme]') return quickThemeButtons;
      if (selector === '[data-quick-locale]') return quickLocaleButtons;
      return [];
    },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const assignCalls = [];
  loc.assign = (url) => { assignCalls.push(String(url)); };
  loc.reload = () => {};
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl('/v3');

  const storage = new Map();
  function makeStorage() {
    return {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); },
      removeItem(key) { storage.delete(key); },
      clear() { storage.clear(); },
      get length() { return storage.size; },
      key(index) { return [...storage.keys()][index] ?? null; },
    };
  }
  const localStorage = makeStorage();
  const sessionStore = new Map();
  const sessionStorage = {
    getItem(key) { return sessionStore.has(key) ? sessionStore.get(key) : null; },
    setItem(key, value) { sessionStore.set(key, String(value)); },
    removeItem(key) { sessionStore.delete(key); },
    clear() { sessionStore.clear(); },
    get length() { return sessionStore.size; },
    key(index) { return [...sessionStore.keys()][index] ?? null; },
  };
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  // --- fixtures / mutable mock state ---------------------------------------
  const connections = fixtureConnections();
  let nextConnectionSeq = 1;
  const mock = {
    connectionsError: null, providerError: null,
    beginMode: 'https', beginError: null, revocationUrl: null,
    confirmResult: true, confirmCalls: [],
  };
  const calls = [];
  const beginCalls = [];
  const disconnectCalls = [];
  const defaultCalls = [];
  const catalogPayload = JSON.parse(JSON.stringify({ version: CATALOG_VERSION, asOf: CATALOG_AS_OF, count: CATALOG_ENTRIES.length, entries: CATALOG_ENTRIES }));
  const adaptersPayload = {
    records: {
      git: { enabled: true, installed: true, health: { ok: true, data: { version: 'git version 2.47.0' } }, checkedAt: '2026-12-21T10:00:00.000Z', canDisconnect: false },
    },
    tools: [{ name: 'git.status', adapterId: 'git', actionId: 'status', access: 'read', risk: 'low' }],
  };
  function summaryFor(seed) {
    const records = connections.filter((c) => c.providerId === seed.providerId);
    const active = records.filter((c) => c.status !== 'Disconnected');
    const statuses = active.map((c) => c.status);
    let status = 'Not connected';
    if (statuses.includes('Connected')) status = 'Connected';
    else if (statuses.includes('Connected · Limited')) status = 'Connected · Limited';
    else if (statuses.includes('Reconnect required')) status = 'Reconnect required';
    else if (records.length > 0) status = 'Disconnected';
    const def = records.find((c) => c.isDefault === true && c.status !== 'Disconnected');
    return {
      ...seed, status, connected: active.length > 0, activeConnectionCount: active.length,
      connectionCount: records.length,
      connectedCount: statuses.filter((s) => s === 'Connected').length,
      limitedCount: statuses.filter((s) => s === 'Connected · Limited').length,
      reconnectRequiredCount: statuses.filter((s) => s === 'Reconnect required').length,
      defaultConnectionId: def ? def.id : null,
    };
  }

  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    let parsedBody = null;
    if (typeof opts.body === 'string') { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ path: raw, method, body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (method === 'GET' && pathname === '/api/v1/plugins') return jsonResponse({ plugins: [] });
    if (method === 'GET' && pathname === '/api/v1/plugins/catalog') return jsonResponse(catalogPayload);
    if (method === 'GET' && pathname === '/api/v1/plugins/adapters/status') return jsonResponse(adaptersPayload);
    if (method === 'GET' && pathname === '/api/v1/plugins/connections') {
      const providerId = u.searchParams.get('providerId');
      if (providerId && !SEEDS.some((s) => s.providerId === providerId)) return jsonResponse({ error: 'no provider flow', code: 'unknown_provider' }, 404);
      if (mock.connectionsError) {
        return jsonResponse({ ok: false, code: mock.connectionsError.code, error: { code: mock.connectionsError.code, message: 'raw server detail must not be rendered', remedy: null, retryable: false, details: null } }, mock.connectionsError.status || 500);
      }
      if (mock.providerError && providerId === mock.providerError.providerId) {
        return jsonResponse({ ok: false, code: mock.providerError.code, error: { code: mock.providerError.code, message: 'raw server detail', remedy: null, retryable: false, details: null } }, mock.providerError.status || 500);
      }
      const filtered = providerId ? connections.filter((c) => c.providerId === providerId) : connections;
      const includeDisconnected = u.searchParams.get('includeDisconnected') === '1';
      const listed = includeDisconnected ? filtered : filtered.filter((c) => c.status !== 'Disconnected');
      return jsonResponse({
        ok: true,
        scope: { userKey: 'owner', workspaceId: u.searchParams.get('workspaceId') || 'w1' },
        connections: JSON.parse(JSON.stringify(listed)),
        providers: SEEDS.map(summaryFor),
        vault: { backend: 'memory-reference', persistent: false },
        persistence: { metadata: 'process-memory', pendingAttempts: 'process-memory', credentials: 'memory-reference' },
      });
    }
    let m = pathname.match(/^\/api\/v1\/plugins\/connections\/([^/]+)\/begin$/);
    if (method === 'POST' && m) {
      const providerId = decodeURIComponent(m[1]);
      beginCalls.push({ providerId, body: parsedBody });
      if (mock.beginError) {
        return jsonResponse({ ok: false, code: mock.beginError.code, error: { code: mock.beginError.code, message: 'raw begin detail', remedy: null, retryable: false, details: null } }, mock.beginError.status || 409);
      }
      const returnTarget = parsedBody && parsedBody.returnTarget ? parsedBody.returnTarget : {};
      if (mock.beginMode === 'configuration-required') {
        return jsonResponse({ ok: false, code: 'configuration_required', error: { code: 'configuration_required', message: 'not configured', remedy: null, retryable: false, details: { missing: ['clientId'] } } }, 409);
      }
      if (mock.beginMode === 'missing-url') {
        return jsonResponse({ ok: true, attemptId: 'att_1', providerId, returnTarget, requestedScopes: ['read:user'] });
      }
      let authorizationUrl;
      if (mock.beginMode === 'loopback') authorizationUrl = `http://127.0.0.1:4711/authorize?state=${STATE_SECRET}`;
      else if (mock.beginMode === 'insecure') authorizationUrl = `http://provider.example.test/authorize?state=${STATE_SECRET}`;
      else if (mock.beginMode === 'javascript') authorizationUrl = 'javascript:alert(1)';
      else authorizationUrl = `https://provider.example.test/authorize?client_id=public&state=${STATE_SECRET}&code=${AUTH_CODE}`;
      return jsonResponse({
        ok: true, attemptId: 'att_1', providerId, authorizationUrl,
        expiresAt: new Date(Date.now() + 600000).toISOString(), returnTarget, requestedScopes: ['read:user'],
      });
    }
    m = pathname.match(/^\/api\/v1\/plugins\/connections\/([^/]+)\/disconnect$/);
    if (method === 'POST' && m) {
      const id = decodeURIComponent(m[1]);
      disconnectCalls.push({ id, body: parsedBody });
      const rec = connections.find((c) => c.id === id);
      if (!rec) return jsonResponse({ ok: false, code: 'not_found', error: { code: 'not_found', message: 'not found', remedy: null, retryable: false, details: null } }, 404);
      rec.status = 'Disconnected'; rec.disconnectedAt = '2026-12-22T00:00:00.000Z'; rec.isDefault = false; rec.credentialPresent = false;
      delete rec.accessToken; delete rec.refreshToken;
      const seed = SEEDS.find((s) => s.providerId === rec.providerId);
      return jsonResponse({
        ok: true, connectionId: id, providerId: rec.providerId, status: 'Disconnected',
        localCredentialRemoved: true, alreadyDisconnected: false,
        revocation: {
          providerId: rec.providerId, providerName: seed.providerName,
          url: mock.revocationUrl || 'https://github.com/settings/applications',
          instructions: 'Open GitHub Settings, Applications, Authorized OAuth Apps and revoke access for this app.',
          externalRevocationRequired: true,
        },
        connection: rec,
      });
    }
    m = pathname.match(/^\/api\/v1\/plugins\/connections\/([^/]+)\/default$/);
    if (method === 'POST' && m) {
      const id = decodeURIComponent(m[1]);
      defaultCalls.push({ id, body: parsedBody });
      const rec = connections.find((c) => c.id === id);
      if (!rec) return jsonResponse({ ok: false, code: 'not_found', error: { code: 'not_found', message: 'not found', remedy: null, retryable: false, details: null } }, 404);
      if (rec.status !== 'Connected' && rec.status !== 'Connected · Limited') {
        return jsonResponse({ ok: false, code: 'not_connected', error: { code: 'not_connected', message: 'not connected', remedy: null, retryable: false, details: null } }, 409);
      }
      const previous = connections.find((c) => c.providerId === rec.providerId && c.isDefault === true);
      for (const c of connections) if (c.providerId === rec.providerId) c.isDefault = false;
      rec.isDefault = true;
      return jsonResponse({ ok: true, providerId: rec.providerId, connectionId: id, previousDefaultId: previous ? previous.id : null, scope: { workspaceId: 'w1' } });
    }
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const confirmCalls = mock.confirmCalls;
  const context = vm.createContext({
    ...routeModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, sessionStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: (message) => { confirmCalls.push(String(message)); return mock.confirmResult; },
    prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'loadPlugins', 'renderPluginsView', 'paintDiscoverHost', 'setPluginsTab', 'handlePluginDiscoverClick',
    'handlePluginDiscoverInput', 'handleViewClick', 'handlePluginConnectionClick', 'beginPluginConnection',
    'pluginConnectionDisconnect', 'pluginConnectionSetDefault', 'loadPluginConnections',
    'pluginConnectionCaptureReturnFromLocation', 'pluginConnectionConsumePendingReturn', 'pluginConnectionFinalizeReturn',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__ui = { ${exportNames.join(', ')},
  getConnectionState: () => ({ cache: pluginConnectionCache, ui: pluginConnectionUi, pending: pluginConnectionPendingReturn, promises: pluginConnectionPromises }),
  getDiscoverUi: () => discoverUi, getDiscoverData: () => discoverData, getDiscoverModel: () => discoverModel,
  setUpView(view = 'plugins', workspaceId = 'w1', projectId = 'p1') {
    nav = { route: { workspaceId, experience: 'chat', view, projectId, conversationId: null }, experiences: { chat: { view: 'chat' }, code: { view: 'code' }, game: { view: 'game' }, marketplace: { view: 'marketplace' } } };
  },
  setAuthPatch(patch) { Object.assign(state.auth, patch); },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__ui;
  api.setUpView('plugins', 'w1', 'p1');
  api.state.workspaces = [{ id: 'w1', name: 'Alpha', isDefault: true, status: 'active' }];
  api.state.projects = [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }];
  api.state.auth.blocked = false;
  api.state.auth.locked = false;

  return {
    context, api, document, documentElement: document.documentElement, localStorage, sessionStorage, sessionStore, storage,
    calls, beginCalls, disconnectCalls, defaultCalls, mock, window, windowListeners, elements, assignCalls, confirmCalls,
    getElement: (selector) => elements.get(selector), makeElement, quickThemeButtons, quickLocaleButtons, setUrl,
    addConnection(record) {
      connections.push({ ...record, id: record.id || `conn_new_${nextConnectionSeq++}` });
      return record;
    },
    connections,
  };
}

function fakeTarget(dataset, extra = {}) {
  return { dataset: { ...dataset }, disabled: false, setAttribute() {}, hasAttribute() { return false; }, focus() {}, ...extra };
}

// ---------------------------------------------------------------------------
// Connections tab: provider/account states from the real connection routes
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: Plugins → Connections shows Connected / Limited / Reconnect required / Disconnected / Not connected from GET /connections', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();

  const listCall = h.calls.find((c) => c.method === 'GET' && c.path.startsWith('/api/v1/plugins/connections?'));
  assert.ok(listCall, 'GET /api/v1/plugins/connections called on Plugins load');
  assert.ok(listCall.path.includes('workspaceId=w1'), 'workspace scope sent');
  assert.ok(listCall.path.includes('includeDisconnected=1'), 'disconnected history requested');

  const view = () => h.getElement('#v3-view').innerHTML;
  assert.ok(view().includes('data-plugin-tab="connections"'), 'Connections tab rendered with Discover/Installed');
  api.setPluginsTab('connections');
  await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);
  const html = view();
  assert.ok(html.includes('data-plugin-connections-root'), 'connections root rendered');
  for (const id of ['github', 'gitlab', 'slack', 'dropbox', 'linear']) {
    assert.ok(html.includes(`data-plugin-connection-provider="${id}"`), `provider card: ${id}`);
  }
  assert.ok(html.includes('data-plugin-connection-status="connected"'), 'Connected state');
  assert.ok(html.includes('data-plugin-connection-status="limited"'), 'Connected · Limited state');
  assert.ok(html.includes('data-plugin-connection-status="reconnect"'), 'Reconnect required state');
  assert.ok(html.includes('data-plugin-connection-status="disconnected"'), 'Disconnected state');
  assert.ok(html.includes('data-plugin-connection-status="not-connected"'), 'Not connected state');
  assert.ok(html.includes('Connected · Limited'), 'raw server status label shown');
  assert.ok(html.includes('Reconnect required'), 'reconnect status label shown');
  assert.ok(html.includes('Ada Lovelace') && html.includes('@ada') && html.includes('ada@example.test'), 'account identity shown');
  assert.ok(html.includes('data-plugin-connection-default'), 'default account badge shown');
  assert.ok(html.includes('data-plugin-connection-missing-scopes') && html.includes('Missing permissions'), 'limited account missing scopes shown');
  assert.ok(!html.includes('credential_missing'), 'raw reconnect error code is not rendered; only the safe allow-listed message is');
  assert.ok(html.includes('The stored credential is missing from the vault. Reconnect this account.'), 'reconnect error explained via safe message');
  assert.ok(html.includes('data-plugin-connection-account') && html.includes('conn_dbx_1'), 'disconnected history account shown');
  assert.ok(html.includes('plugin-connections-storage') && html.includes('memory-reference'), 'vault backend shown');
  assert.ok(html.includes('process-memory'), 'metadata persistence shown');

  // XSS in an account display name is escaped, and token-like fields never reach the DOM.
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'display name is escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped display name is present');
  assert.ok(!html.includes(TOKEN), 'no access/refresh token value in DOM');
  assert.ok(!html.includes('accessToken') && !html.includes('refreshToken'), 'no token field names in DOM');
  assert.ok(!html.includes(STATE_SECRET) && !html.includes(AUTH_CODE), 'no state/code in DOM');
  const cachedPayload = JSON.stringify(api.getConnectionState().cache[''].payload);
  assert.ok(!cachedPayload.includes(TOKEN), 'allow-listed payload copy drops token fields from memory too');

  // Unconfigured provider is honest and offers no Begin connect.
  const gitlab = html.slice(html.indexOf('data-plugin-connection-provider="gitlab"'), html.indexOf('data-plugin-connection-provider="slack"'));
  assert.ok(gitlab.includes('data-plugin-connection-not-configured'), 'unconfigured provider explains itself');
  assert.ok(!gitlab.includes('data-plugin-connection-action="connect"'), 'unconfigured provider cannot start connect');
});

// ---------------------------------------------------------------------------
// Provider detail panel uses GET /connections?providerId=...
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: provider Discover detail loads GET /connections?providerId= and keeps the Discover detail intact', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();

  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'github' }));
  await waitFor(() => h.api.getConnectionState().cache.github && h.api.getConnectionState().cache.github.loaded, 'provider-filtered connection load');
  const scoped = h.calls.find((c) => c.method === 'GET' && c.path.includes('/api/v1/plugins/connections?') && c.path.includes('providerId=github'));
  assert.ok(scoped, 'provider-filtered GET issued for the detail');
  assert.ok(scoped.path.includes('workspaceId=w1') && scoped.path.includes('includeDisconnected=1'));

  const host = h.getElement('#v3-plugin-discover-host');
  const html = host.innerHTML;
  assert.ok(html.includes('shall-pd-detail'), 'Discover detail still rendered');
  assert.ok(html.includes('Requirements') && html.includes('Data destination'), 'Discover detail sections preserved');
  assert.ok(html.includes('data-plugin-connection-panel'), 'connection panel injected into the provider detail');
  assert.ok(html.includes('Connected accounts'), 'panel heading present');
  assert.ok(html.includes('Ada Lovelace') && html.includes('Connected · Limited'), 'accounts and statuses present in the detail');
  assert.ok(html.includes('data-plugin-connection-action="disconnect"'), 'disconnect action exists in the detail');
  assert.ok(html.indexOf('data-plugin-connection-panel') < html.indexOf('shall-pd-detail-disconnect-title'), 'panel sits inside the detail before the existing Disconnect section');
  assert.ok(html.includes('data-plugin-connection-action="default"'), 'default switch exists for the non-default account');
  assert.ok(!html.includes(TOKEN), 'no token in the detail');

  // A non-provider plugin detail gets no connection panel and no ?providerId fetch.
  const providerRequestsBefore = h.calls.filter((c) => c.path.includes('providerId=git')).length;
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'git' }));
  await tick();
  assert.ok(!host.innerHTML.includes('data-plugin-connection-panel'), 'no connection panel for a non-provider plugin');
  assert.equal(h.calls.filter((c) => c.path.includes('providerId=git')).length, providerRequestsBefore, 'no provider-filtered request for non-providers');

  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'close-detail' }));
  assert.equal(api.getDiscoverUi().selectedId, null, 'detail closes as before');
});

// ---------------------------------------------------------------------------
// Begin connect: POST via fetch, safe authUrl navigation, honest not-configured
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: Begin connect POSTs /begin, validates the auth URL (https or loopback) and navigates', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();
  api.setPluginsTab('connections');
  await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);

  assert.equal(await api.beginPluginConnection('github'), true);
  assert.equal(h.assignCalls.length, 1, 'navigated once to the returned authUrl');
  assert.ok(h.assignCalls[0].startsWith('https://provider.example.test/authorize?'));
  const call = h.beginCalls.at(-1);
  assert.equal(call.providerId, 'github');
  assert.equal(call.body.workspaceId, 'w1');
  assert.equal(typeof call.body.returnTarget.windowId, 'string');
  assert.ok(call.body.returnTarget.windowId.length > 0 && call.body.returnTarget.windowId.length <= 200);
  assert.ok(call.body.returnTarget.route.startsWith('/v3?'), 'return route is the current in-app route');
  assert.ok(call.body.returnTarget.route.includes('pluginConnection=return'));
  assert.ok(call.body.returnTarget.route.includes('pluginConnectionProvider=github'));
  assert.ok(!call.body.returnTarget.route.includes(STATE_SECRET), 'state is never placed in the return route');
  assert.equal(call.body.scopes, undefined, 'scopes are not requested by the UI');
  // Attempt snapshot (sessionStorage) is non-secret metadata only.
  const snapshot = JSON.parse(h.sessionStorage.getItem('shall.v3.pluginConnectionAttempt'));
  assert.equal(snapshot.providerId, 'github');
  assert.ok(Array.isArray(snapshot.records) && snapshot.records.length === 2, 'attempt snapshot records only account ids/status/connectedAt');
  assert.ok(!JSON.stringify(snapshot).includes(TOKEN) && !JSON.stringify(snapshot).includes(STATE_SECRET), 'attempt snapshot has no token/state');
  assert.ok(!h.getElement('#v3-view').innerHTML.includes(STATE_SECRET), 'auth URL/state never rendered in the DOM');

  // Loopback http is allowed for the gated local test provider.
  h.mock.beginMode = 'loopback';
  assert.equal(await api.beginPluginConnection('github'), true);
  assert.equal(h.assignCalls.length, 2);
  assert.ok(h.assignCalls[1].startsWith('http://127.0.0.1:4711/authorize'));

  // Non-loopback http is refused before any navigation.
  h.mock.beginMode = 'insecure';
  assert.equal(await api.beginPluginConnection('github'), false);
  assert.equal(h.assignCalls.length, 2, 'insecure http authUrl is not navigated');
  let state = api.getConnectionState().ui;
  assert.equal(state.result.kind, 'error');
  assert.equal(state.result.code, 'invalid_authorization_url');
  let html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-plugin-connection-result="error"') && html.includes('data-plugin-connection-code="invalid_authorization_url"'));
  assert.ok(html.includes('not return a safe authorization URL'));
  assert.ok(!html.includes('provider.example.test'), 'rejected URL is not echoed into the DOM');

  // javascript: is refused.
  h.mock.beginMode = 'javascript';
  assert.equal(await api.beginPluginConnection('github'), false);
  assert.equal(h.assignCalls.length, 2);
  assert.ok(!h.getElement('#v3-view').innerHTML.includes('javascript:alert'));

  // Missing authorizationUrl with ok:true → honest "not configured" message, no navigation.
  h.mock.beginMode = 'missing-url';
  assert.equal(await api.beginPluginConnection('github'), false);
  assert.equal(h.assignCalls.length, 2);
  assert.equal(api.getConnectionState().ui.result.code, 'invalid_authorization_url');
  assert.ok(api.getConnectionState().ui.result.message.includes('not configured for browser authorization'));
  assert.ok(h.getElement('#v3-view').innerHTML.includes('Try again'), 'retry action is offered');

  // Server 409 configuration_required → safe not-configured message from allow-list.
  h.mock.beginMode = 'https';
  h.mock.beginError = { code: 'configuration_required', status: 409 };
  assert.equal(await api.beginPluginConnection('github'), false);
  assert.equal(h.assignCalls.length, 2);
  state = api.getConnectionState().ui;
  assert.equal(state.result.kind, 'error');
  assert.equal(state.result.code, 'configuration_required');
  assert.ok(state.result.message.includes('not configured in this runtime yet'));
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-plugin-connection-code="configuration_required"'));
  assert.ok(!html.includes('raw begin detail'), 'raw server error message is not rendered');
});

// ---------------------------------------------------------------------------
// Disconnect: confirm → POST → honest revocation instructions, refreshed state
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: Disconnect confirms, POSTs, shows revocation instructions and refreshes to Disconnected', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();
  api.setPluginsTab('connections');
  await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);

  // Cancelled confirmation: no request, no state change.
  h.mock.confirmResult = false;
  assert.equal(await api.pluginConnectionDisconnect('github', 'conn_gh_1'), false);
  assert.equal(h.disconnectCalls.length, 0, 'cancel sends no disconnect request');
  assert.equal(h.confirmCalls.length, 1);
  assert.ok(h.confirmCalls[0].includes('Disconnect Ada Lovelace from GitHub?'));
  assert.ok(h.confirmCalls[0].includes('removes the stored credential from this device'));
  assert.ok(h.confirmCalls[0].includes('revoke it at the provider'), 'confirm text is honest about remote revocation');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-connection-id="conn_gh_1"'), 'account still present after cancel');

  // Confirmed: POST body carries workspaceId only; state reloads the list.
  h.mock.confirmResult = true;
  const listCallsBefore = h.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/plugins/connections?')).length;
  assert.equal(await api.pluginConnectionDisconnect('github', 'conn_gh_1'), true);
  assert.equal(h.disconnectCalls.length, 1);
  assert.deepEqual(h.disconnectCalls[0], { id: 'conn_gh_1', body: { workspaceId: 'w1' } });
  assert.ok(h.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/plugins/connections?')).length > listCallsBefore, 'status reloaded after disconnect');

  const html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-plugin-connection-result="success"'));
  assert.ok(html.includes('Disconnected locally. Review the provider revocation instructions below.'));
  assert.ok(html.includes('data-plugin-connection-revocation'));
  assert.ok(html.includes('Access at GitHub may still be active'));
  assert.ok(html.includes('does not revoke the app\'s access at GitHub'), 'external revocation is required and stated');
  assert.ok(html.includes('Open GitHub Settings, Applications, Authorized OAuth Apps and revoke access for this app.'), 'revocation instructions rendered');
  assert.ok(html.includes('href="https://github.com/settings/applications"') && html.includes('target="_blank"') && html.includes('rel="noopener noreferrer"'), 'safe revocation link');
  assert.ok(html.includes('The stored credential for Ada Lovelace was removed from this device.'), 'local removal stated honestly');
  const gh = html.slice(html.indexOf('data-plugin-connection-provider="github"'), html.indexOf('data-plugin-connection-provider="gitlab"'));
  assert.ok(gh.includes('data-plugin-connection-id="conn_gh_1"') && gh.includes('data-plugin-connection-status="disconnected"'), 'disconnected history record rendered');
  assert.ok(!html.includes(TOKEN), 'no token in DOM after disconnect');

  // A non-https revocation URL is never rendered as a link.
  h.mock.revocationUrl = 'javascript:alert(1)';
  h.mock.confirmResult = true;
  assert.equal(await api.pluginConnectionDisconnect('github', 'conn_gh_2'), true);
  const html2 = h.getElement('#v3-view').innerHTML;
  assert.ok(html2.includes('data-plugin-connection-revocation'));
  assert.ok(!html2.includes('javascript:alert'), 'unsafe revocation URL dropped');
  assert.ok(!html2.includes('href="javascript'), 'no link rendered for unsafe URL');
});

// ---------------------------------------------------------------------------
// Default switch + honest error states / retry
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: optional default switch POSTs /default and errors surface allow-listed codes with Retry', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();
  api.setPluginsTab('connections');
  await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);

  assert.equal(await api.pluginConnectionSetDefault('github', 'conn_gh_2'), true);
  assert.equal(h.defaultCalls.length, 1);
  assert.deepEqual(h.defaultCalls[0], { id: 'conn_gh_2', body: { workspaceId: 'w1' } });
  let html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('Default account updated.'));
  const gh = html.slice(html.indexOf('data-plugin-connection-provider="github"'), html.indexOf('data-plugin-connection-provider="gitlab"'));
  const limitedAt = gh.indexOf('data-plugin-connection-id="conn_gh_2"');
  const defaultAt = gh.indexOf('data-plugin-connection-default', limitedAt);
  assert.ok(limitedAt >= 0 && defaultAt > limitedAt, 'default badge moved to the switched account');
  assert.equal(count(gh, 'data-plugin-connection-default'), 1, 'only one default badge after switch');

  // Server refuses default for a reconnect-required account → safe code message, no second reload.
  assert.equal(await api.pluginConnectionSetDefault('slack', 'conn_slack_1'), false);
  assert.equal(h.defaultCalls.length, 2);
  let state = api.getConnectionState().ui;
  assert.equal(state.result.kind, 'error');
  assert.equal(state.result.code, 'not_connected');
  assert.ok(state.result.message.includes('No account is connected yet.'));
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-plugin-connection-result="error"') && html.includes('data-plugin-connection-code="not_connected"'));

  // List error → role=alert + Retry, allow-listed message only (raw server text dropped).
  h.mock.connectionsError = { code: 'connection_list_failed', status: 500 };
  await api.loadPluginConnections('', { force: true });
  html = h.getElement('#v3-view').innerHTML;
  assert.ok(html.includes('data-plugin-connection-load-error') && html.includes('role="alert"'));
  assert.ok(html.includes('data-plugin-connection-code="operation_failed"'), 'unknown code maps to operation_failed');
  assert.ok(html.includes('The connection operation failed. Try again.'));
  assert.ok(html.includes('Retry accounts'));
  assert.ok(!html.includes('raw server detail'), 'raw server message is not rendered');
  assert.ok(!html.includes('connection_list_failed'), 'unknown raw code is not rendered');

  // Retry via delegated click recovers.
  h.mock.connectionsError = null;
  const target = fakeTarget({ pluginConnectionAction: 'refresh-all' });
  target.closest = () => target;
  api.handleViewClick({ target });
  await waitFor(() => !api.getConnectionState().cache[''].error, 'retry clears the error');
  await waitFor(() => !h.getElement('#v3-view').innerHTML.includes('data-plugin-connection-load-error'));
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-connections-root'));

  // Provider-specific error inside the Discover detail.
  h.mock.providerError = { providerId: 'linear', code: 'connection_list_failed', status: 500 };
  api.setPluginsTab('discover');
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'linear' }));
  await waitFor(() => api.getConnectionState().cache.linear && api.getConnectionState().cache.linear.error, 'provider detail error');
  const detail = h.getElement('#v3-plugin-discover-host').innerHTML;
  assert.ok(detail.includes('data-plugin-connection-panel'));
  assert.ok(detail.includes('data-plugin-connection-load-error') && detail.includes('role="alert"'));
  assert.ok(detail.includes('data-plugin-connection-action="refresh"'));
  assert.ok(!detail.includes('raw server detail'));
});

// ---------------------------------------------------------------------------
// Callback return: reload status → success / limited / denied / error / retry
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: callback return query reloads status and shows success / limited / denied / error / retry from safe codes', async () => {
  // Success: fresh status Connected; return marker stripped from the URL.
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=return&pluginConnectionProvider=github');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="success"'), 'success banner after reload');
    assert.ok(html.includes('Account connected for GitHub.'));
    assert.ok(html.includes('data-plugin-connections-root'), 'return lands on the Connections tab');
    assert.ok(!h.context.location.search.includes('pluginConnection'), 'return markers stripped from URL');
    assert.ok(h.context.location.search.includes('workspaceId=w1') && h.context.location.search.includes('view=plugins'), 'route params preserved');
  }

  // Limited: fresh status Connected · Limited.
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.addConnection({
      id: 'conn_lin_1', providerId: 'linear', providerName: 'Linear', status: 'Connected · Limited', isDefault: true,
      account: { displayName: 'Linear User' }, missingScopes: ['issues:write'], capabilities: [{ id: 'issues', title: 'Issues' }],
      usefulCapabilityCount: 1, connectedAt: '2026-12-22T00:00:00.000Z', credentialPresent: true,
      requestedScopes: ['read', 'issues:write'], grantedScopes: ['read'], scope: { userKey: 'owner', workspaceId: 'w1' },
    });
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=return&pluginConnectionProvider=linear');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="limited"'));
    assert.ok(html.includes('Account connected with limited access for Linear.'));
    assert.ok(html.includes('data-plugin-connection-missing-scopes'));
  }

  // Denied: read only the provider error code from a same-origin callback referrer.
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.document.referrer = `http://127.0.0.1:3995/api/v1/plugins/connections/github/callback?error=access_denied&state=${STATE_SECRET}&code=${AUTH_CODE}`;
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=return&pluginConnectionProvider=github');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="denied"'), 'denied wins even though an older github account is Connected');
    assert.ok(html.includes('Authorization was denied at the provider.'));
    assert.ok(html.includes('data-plugin-connection-code="authorization_denied"'));
    assert.ok(!html.includes('access_denied'), 'raw provider error text is not echoed');
    assert.ok(!html.includes(STATE_SECRET) && !html.includes(AUTH_CODE), 'state and authorization code from the referrer never reach the DOM');
    assert.ok(!JSON.stringify(h.api.getConnectionState()).includes(AUTH_CODE), 'authorization code not copied into UI state');
  }

  // Error code supplied in the return query (allow-listed): attempt_expired.
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=error&pluginConnectionProvider=gitlab&pluginConnectionCode=attempt_expired');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="error"'));
    assert.ok(html.includes('data-plugin-connection-code="attempt_expired"'));
    assert.ok(html.includes('The connection attempt expired.'));
    assert.ok(html.includes('Try again'));
  }

  // Unknown/malicious query code is ignored → generic retry message, raw text never echoed.
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=return&pluginConnectionProvider=gitlab&pluginConnectionCode=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="retry"'));
    assert.ok(html.includes('The connection was not completed for GitLab.'));
    assert.ok(!html.includes('<script>') && !html.includes('&lt;script&gt;'), 'unknown code not echoed');
    assert.ok(!html.includes('pluginConnectionCode'));
  }

  // A real attempt that produced no new account → retry (not a fake success).
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.api.setPluginsTab('connections');
    await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);
    await h.api.beginPluginConnection('gitlab');
    assert.equal(h.assignCalls.length, 1);
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=return&pluginConnectionProvider=gitlab');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="retry"'));
    assert.ok(html.includes('The connection was not completed for GitLab.'));
    assert.ok(!html.includes('data-plugin-connection-result="success"'));
  }

  // A real attempt that added a new account → success based on the before/after diff.
  {
    const h = createHarness();
    await h.api.loadPlugins();
    h.api.setPluginsTab('connections');
    await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);
    await h.api.beginPluginConnection('linear');
    h.addConnection({
      id: 'conn_lin_new', providerId: 'linear', providerName: 'Linear', status: 'Connected', isDefault: true,
      account: { displayName: 'Linear New' }, requestedScopes: ['read'], grantedScopes: ['read'], missingScopes: [],
      capabilities: [{ id: 'issues', title: 'Issues' }], usefulCapabilityCount: 1,
      connectedAt: '2026-12-22T01:00:00.000Z', credentialPresent: true, scope: { userKey: 'owner', workspaceId: 'w1' },
    });
    h.setUrl('/v3?workspaceId=w1&experience=chat&view=plugins&pluginConnection=return&pluginConnectionProvider=linear');
    h.api.pluginConnectionCaptureReturnFromLocation();
    await h.api.loadPlugins();
    const html = h.getElement('#v3-view').innerHTML;
    assert.ok(html.includes('data-plugin-connection-result="success"'));
    assert.ok(html.includes('Account connected for Linear.'));
    assert.equal(h.sessionStorage.getItem('shall.v3.pluginConnectionAttempt'), null, 'attempt snapshot cleared after return');
  }
});

// ---------------------------------------------------------------------------
// Preservation: Discover 40 cards + tools picker still work with connections UI
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: Discover 40 cards, tools picker and existing click delegation survive the connection wiring', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();
  const host = h.getElement('#v3-plugin-discover-host');
  assert.equal(count(host.innerHTML, '<article class="shall-pd-card"'), 40, 'all 40 Discover cards still render');
  assert.ok(host.innerHTML.includes('data-pd-root') && host.innerHTML.includes('shall-pd-search'), 'Discover search/root intact');
  assert.ok(h.getElement('#v3-tools-picker').innerHTML.includes('shall-pd-tools-trigger'), 'composer tools picker still rendered');
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-tab="discover"'));
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-tab="installed"'));

  // Search still narrows the catalog with the connection loader wired in.
  api.handlePluginDiscoverInput({ target: { id: 'shall-pd-search', value: 'github' } });
  assert.equal(api.getDiscoverUi().query, 'github');
  assert.ok(count(host.innerHTML, '<article class="shall-pd-card"') < 40, 'search narrows still');
  api.handlePluginDiscoverInput({ target: { id: 'shall-pd-search', value: '' } });

  // Delegated view click reaches the connection dismiss action and the Discover actions.
  api.setPluginsTab('connections');
  await waitFor(() => h.api.getConnectionState().cache[''] && h.api.getConnectionState().cache[''].loaded);
  api.getConnectionState().ui.result = { kind: 'success', code: '', providerId: 'github', message: 'test' };
  api.renderPluginsView();
  assert.ok(h.getElement('#v3-view').innerHTML.includes('data-plugin-connection-result="success"'));
  const dismiss = fakeTarget({ pluginConnectionAction: 'dismiss-result' });
  dismiss.closest = () => dismiss;
  api.handleViewClick({ target: dismiss });
  assert.equal(api.getConnectionState().ui.result, null, 'delegated click handles data-plugin-connection-action');
  assert.ok(!h.getElement('#v3-view').innerHTML.includes('data-plugin-connection-result'));

  // Discover disconnect without any known connection keeps the legacy honest toast (old VM harness compatibility).
  api.setPluginsTab('discover');
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'disconnect', pluginId: 'git' }));
  assert.ok(h.getElement('#v3-toast').textContent.includes('No credential was changed'));
});

// ---------------------------------------------------------------------------
// Workspace switch must not show a provider detail cached for another workspace
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM: switching workspace drops provider-scoped payloads and refetches with the new workspaceId', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'github' }));
  await waitFor(() => h.api.getConnectionState().cache.github && h.api.getConnectionState().cache.github.loaded, 'github detail load');
  assert.ok(h.calls.some((c) => c.path.includes('providerId=github') && c.path.includes('workspaceId=w1')));

  api.setUpView('plugins', 'w2', 'p2');
  await api.loadPlugins();
  await waitFor(() => h.api.getConnectionState().cache.github && h.api.getConnectionState().cache.github.loaded
    && h.api.getConnectionState().cache.github.workspaceId === 'w2', 'github detail reload for w2');
  const scoped = [...h.calls].reverse().find((c) => c.path.includes('providerId=github'));
  assert.ok(scoped.path.includes('workspaceId=w2'), 'detail refetched for the new workspace');
  assert.equal(h.api.getConnectionState().cache.github.workspaceId, 'w2', 'provider-scoped cache belongs to the new workspace');
  assert.ok(h.getElement('#v3-plugin-discover-host').innerHTML.includes('data-plugin-connection-panel'));
});

// ---------------------------------------------------------------------------
// Regression: an async provider-detail load must not replace the whole
// Discover host. Replacing host.innerHTML dropped focus from the open card /
// search / close control to <body>, so the view-level Escape keydown handler
// never received the key and the open #shall-pd-detail stayed on screen.
// ---------------------------------------------------------------------------
test('V6.5 connection UI VM regression: async provider detail refresh updates only the injected panel and keeps focus inside #v3-view', async () => {
  const h = createHarness();
  const { api } = h;
  await api.loadPlugins();
  api.handlePluginDiscoverClick(fakeTarget({ pdAction: 'open', pluginId: 'github' }));
  await waitFor(() => api.getConnectionState().cache.github && api.getConnectionState().cache.github.loaded, 'github detail initial load');
  const host = h.getElement('#v3-plugin-discover-host');
  assert.ok(host.innerHTML.includes('data-plugin-connection-panel'));
  assert.equal(api.getDiscoverUi().selectedId, 'github');

  // Model the live DOM: the focused element is a Discover control inside
  // #v3-view but outside the injected panel. An in-place panel replacement
  // keeps the host's other children (and therefore that focus) alive.
  const focusTarget = h.makeElement('button');
  focusTarget.id = 'focused-discover-card';
  h.document.activeElement = focusTarget;
  host.innerHTML = '<div data-w82-sentinel="keep">discover results and detail</div>';
  const fakePanel = { outerHTML: '' };
  host.querySelector = (selector) => (selector === '[data-plugin-connection-panel]' ? fakePanel : null);

  await api.loadPluginConnections('github', { force: true });
  assert.ok(fakePanel.outerHTML.includes('data-plugin-connection-panel'), 'only the injected panel HTML was rebuilt');
  assert.ok(fakePanel.outerHTML.includes('Connected accounts') && fakePanel.outerHTML.includes('Ada Lovelace'), 'panel shows the refreshed provider payload');
  assert.ok(host.innerHTML.includes('data-w82-sentinel="keep"'), 'host.innerHTML was NOT replaced by the async repaint');
  assert.equal(h.document.activeElement, focusTarget, 'focus stays on the element inside #v3-view, so Escape keydown still reaches the view handler');
  assert.equal(api.getDiscoverUi().selectedId, 'github', 'detail state is untouched');

  // Without an injected panel (non-provider detail / no summary) the old full
  // paint stays as the fallback.
  host.querySelector = () => null;
  await api.loadPluginConnections('', { force: true });
  assert.ok(host.innerHTML.includes('shall-pd'), 'fallback paintDiscoverHost still runs when no panel exists');

  // The focused-search / input path is unaffected by the panel refresh hook.
  api.handlePluginDiscoverInput({ target: { id: 'shall-pd-search', value: 'github' } });
  assert.equal(api.getDiscoverUi().query, 'github');
});
