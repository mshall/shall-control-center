// V7.1 P1-06 — Plugin Health Center owner UI tests (Node VM, no browser).
//
// The REAL v3-client.js source runs in a Node VM with only the network boundary
// mocked, using the REAL 40-entry catalog and payload shapes taken from the
// existing plugin catalog / adapters-status / connections / installed APIs.
// No browser, no real vendor network and no fixture is counted as a live
// integration here. The opt-in Chromium proof is v7-p106-plugin-health-live-e2e.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as routeModel from '../src/experienceRoute.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import { derivePluginState } from '../src/pluginDiscover.js';
import { CATALOG_ENTRIES, CATALOG_VERSION, CATALOG_AS_OF } from '../../../packages/shall-plugins/src/catalog.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const AT = '2026-12-22T12:00:00.000Z';
const LOCAL_IDS = new Set(['git', 'playwright', 'sqlite', 'docker', 'kubernetes', 'blender', 'ollama']);
const OAUTH_IDS = ['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail', 'google-drive', 'onedrive'];
const BY_ID = new Map(CATALOG_ENTRIES.map((entry) => [entry.id, entry]));

const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 500) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

// --- fixture payload builders (shapes copied from the real runtime routes) ---
function localRecord(entry, { enabled = false, installed = false, health } = {}) {
  const record = {
    enabled, installed,
    health: health ?? { ok: true, data: { version: 'fixture local tool version' } },
    checkedAt: AT, credential: null, connectedAs: null, limitations: [],
    blockedActionIds: enabled ? [] : entry.actions.map((action) => action.id),
    canDisconnect: false, lastOperation: null,
  };
  const ui = derivePluginState(entry, record);
  record.state = ui.id; record.detail = ui.detail; record.remedy = ui.remedy;
  record.source = ui.source; record.liveVerified = ui.liveVerified; record.asOf = ui.asOf;
  return record;
}
function defaultAdaptersPayload(overrides = {}) {
  const records = {};
  for (const entry of CATALOG_ENTRIES) {
    if (!LOCAL_IDS.has(entry.id)) continue;
    let health;
    if (entry.id === 'kubernetes') {
      health = { ok: false, error: { code: 'configuration_required', message: 'No current Kubernetes context is configured.', remedy: 'Select a kubeconfig context, then recheck.' } };
    } else if (entry.id === 'blender') {
      health = { ok: false, error: { code: 'missing_tool', message: 'Blender executable was not found on PATH.', remedy: 'Install Blender or configure its binary path.' } };
    } else {
      health = { ok: true, data: { version: 'fixture local tool version' } };
    }
    records[entry.id] = localRecord(entry, { health, ...(overrides[entry.id] || {}) });
  }
  return { records, tools: [] };
}
function baselineProviders(configured = []) {
  const set = new Set(configured);
  return OAUTH_IDS.map((id) => ({
    providerId: id, providerName: (BY_ID.get(id) && BY_ID.get(id).name) || id,
    configured: set.has(id), requestedScopes: [], capabilities: [],
    status: 'Not connected', connected: false, activeConnectionCount: 0,
    connectionCount: 0, connectedCount: 0, limitedCount: 0, reconnectRequiredCount: 0,
    defaultConnectionId: null,
  }));
}
function baselineConnections(configured = [], connections = []) {
  const providers = baselineProviders(configured);
  for (const provider of providers) {
    const rows = connections.filter((connection) => connection.providerId === provider.providerId);
    const active = rows.filter((connection) => connection.status !== 'Disconnected');
    provider.connectionCount = rows.length;
    provider.activeConnectionCount = active.length;
    provider.connected = active.length > 0;
    provider.connectedCount = active.filter((c) => c.status === 'Connected').length;
    provider.limitedCount = active.filter((c) => c.status === 'Connected · Limited').length;
    provider.reconnectRequiredCount = active.filter((c) => c.status === 'Reconnect required').length;
    provider.status = active.some((c) => c.status === 'Connected') ? 'Connected'
      : active.some((c) => c.status === 'Connected · Limited') ? 'Connected · Limited'
        : active.some((c) => c.status === 'Reconnect required') ? 'Reconnect required'
          : rows.length ? 'Disconnected' : 'Not connected';
    provider.defaultConnectionId = (active.find((c) => c.isDefault === true) || {}).id || null;
  }
  return { ok: true, scope: { workspaceId: 'w1' }, connections, providers, vault: { backend: 'injected', persistent: true }, persistence: { metadata: 'process-memory', pendingAttempts: 'process-memory', credentials: 'injected-vault' } };
}
function connection(overrides) {
  return {
    id: overrides.id || `conn_${overrides.providerId}`,
    providerId: overrides.providerId,
    providerName: (BY_ID.get(overrides.providerId) || {}).name || overrides.providerId,
    account: overrides.account || { displayName: 'Fixture Account', username: 'fixture-user', email: 'fixture@example.invalid' },
    identityVerified: overrides.identityVerified !== false,
    identityVerifiedAt: overrides.identityVerified === false ? null : AT,
    status: overrides.status || 'Connected',
    requestedScopes: overrides.requestedScopes || [],
    grantedScopes: overrides.grantedScopes || [],
    missingScopes: overrides.missingScopes || [],
    capabilities: [], usefulCapabilityCount: 1,
    createdAt: AT, updatedAt: AT, connectedAt: AT,
    credentialPresent: overrides.credentialPresent !== false,
    // Canonical SW-424: a real Connected record carries credentialExpiresAt;
    // missing expiry is Unknown (never Verified), so fixtures default future.
    credentialExpiresAt: overrides.credentialExpiresAt !== undefined ? overrides.credentialExpiresAt : new Date(Date.now() + 3600_000).toISOString(),
    credentialState: overrides.credentialState || 'valid',
    lastRefreshedAt: null,
    needsReconnect: overrides.needsReconnect === true,
    errorCode: overrides.errorCode || null,
    disconnectedAt: null,
    isDefault: overrides.isDefault !== false,
  };
}

// ---------------------------------------------------------------------------
// Node VM harness: real v3-client.js source, mocked fetch only.
// ---------------------------------------------------------------------------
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
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() {},
      focus() { if (document) document.activeElement = el; },
      blur() {},
      click() {},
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
    if (selector.startsWith('#')) el.id = selector.slice(1);
    elements.set(selector, el);
    return el;
  }
  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: options.width || 1200, clientHeight: 800,
    _attrs: {}, style: {},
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
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  loc.assign = () => {}; loc.reload = () => {};
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl('/v3');
  const storage = new Map();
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

  const catalogPayload = JSON.parse(JSON.stringify({
    version: CATALOG_VERSION, asOf: CATALOG_AS_OF, count: CATALOG_ENTRIES.length, entries: CATALOG_ENTRIES,
  }));
  const mock = {
    catalogPayload,
    adaptersPayload: options.adaptersPayload || defaultAdaptersPayload(),
    connectionsPayload: options.connectionsPayload || baselineConnections(),
    installedPayload: options.installedPayload || { plugins: [] },
    catalogFail: false, statusFail: false, connectionsFail: false, installedFail: false,
    statusErrorBody: { error: 'adapter status endpoint failed' },
    connectionsErrorBody: { error: 'connections endpoint failed' },
    catalogErrorBody: { error: 'catalog endpoint failed' },
  };
  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  const calls = [];
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    calls.push({ path: raw, method });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (method === 'GET' && pathname === '/api/v1/plugins/catalog') {
      if (mock.catalogFail) return jsonResponse(mock.catalogErrorBody, 500);
      return jsonResponse(mock.catalogPayload);
    }
    if (method === 'GET' && pathname === '/api/v1/plugins/adapters/status') {
      if (mock.statusFail) return jsonResponse(mock.statusErrorBody, 500);
      return jsonResponse(mock.adaptersPayload);
    }
    if (method === 'GET' && pathname === '/api/v1/plugins/connections') {
      if (mock.connectionsFail) return jsonResponse(mock.connectionsErrorBody, 500);
      return jsonResponse(mock.connectionsPayload);
    }
    if (method === 'GET' && pathname === '/api/v1/plugins') return jsonResponse(mock.installedPayload);
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: options.width || 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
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
    'state', 'loadPlugins', 'renderPluginsView', 'paintDiscoverHost', 'setPluginsTab', 'handlePluginDiscoverClick',
    'handlePluginDiscoverInput', 'handlePluginDiscoverKeydown', 'runPluginDiscoverAction',
    'paintPluginHealthHost', 'buildPluginHealthModel', 'derivePluginHealthRow', 'pluginHealthCenterHtml',
    'loadPluginHealthCenter', 'handlePluginHealthClick', 'handlePluginHealthInput', 'handlePluginHealthKeydown',
    'handlePluginHealthChange', 'pluginHealthReset', 'recordPluginOperation', 'handleViewClick', 'handleViewChange',
  ];
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__ph = { ${exportNames.join(', ')},
  getUi: () => pluginHealthUi, getData: () => pluginHealthData, getModel: () => buildPluginHealthModel(),
  getLastSuccess: () => pluginHealthLastSuccess,
  setNav(view = 'plugins', workspaceId = 'w1', projectId = 'p1') {
    nav = { route: { workspaceId, experience: 'chat', view, projectId, conversationId: null }, experiences: { chat: { view: 'chat' }, code: { view: 'code' }, game: { view: 'game' }, marketplace: { view: 'marketplace' } } };
  },
  setAuthPatch(patch) { Object.assign(state.auth, patch); },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__ph;
  api.setNav('plugins', 'w1', 'p1');
  api.state.workspaces = [{ id: 'w1', name: 'Alpha', isDefault: true, status: 'active' }];
  api.state.projects = [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }];
  api.state.auth.blocked = false;
  api.state.auth.locked = false;

  async function openHealthCenter() {
    api.setPluginsTab('health');
    await api.loadPluginHealthCenter({ force: true });
    await tick();
    return api.getModel();
  }
  return {
    context, api, document, documentElement, localStorage, storage, calls, mock, window,
    elements, getElement: (selector) => elements.get(selector), makeElement, setUrl, openHealthCenter,
    hostHtml: () => getOrCreate('#v3-plugin-health-host').innerHTML,
    viewHtml: () => getOrCreate('#v3-view').innerHTML,
  };
}
function fakeDataset(dataset) {
  return { dataset: { ...dataset }, disabled: false, hasAttribute: () => false, setAttribute() {}, focus() {} };
}

// ---------------------------------------------------------------------------
// Static wiring / safety checks
// ---------------------------------------------------------------------------
test('V7 P1-06 health center static: real routes only, eight states + Unknown, independent columns, token-only CSS', () => {
  for (const marker of [
    "api('/api/v1/plugins/catalog')", '/api/v1/plugins/adapters/status', '/api/v1/plugins/connections?',
    "api('/api/v1/plugins')", 'data-plugin-tab="health"', 'Plugin Health Center',
  ]) assert.ok(SOURCE.includes(marker), `client ships ${marker}`);
  for (const label of ['Available', 'Enabled', 'Connected', 'Verified', 'Limited Access', 'Authentication Expired', 'Configuration Required', 'Unavailable', 'Unknown']) {
    assert.ok(SOURCE.includes(`label: '${label}'`), `state label ${label} is defined`);
  }
  assert.ok(SOURCE.includes('Implementation') && SOURCE.includes('Live verification'), 'independent implementation and live verification columns exist');
  assert.ok(SOURCE.includes('data-plugin-health-live='), 'live verification is a distinct data column');
  assert.ok(SOURCE.includes('no successful operation history returned by this runtime'), 'missing operation history is an honest Unknown');
  assert.ok(SOURCE.includes('pluginHealthRedact('), 'display redaction exists');
  assert.ok(SOURCE.includes('pluginHealthEnsureWorkspace()'), 'health data is scoped to the current workspace');
  assert.ok(SOURCE.includes("if (state.view === 'plugins' && handlePluginHealthChange(e)) return;"), 'health sort/category change is delegated with the change event');
  assert.ok(SOURCE.includes('if (handlePluginHealthInput(e)) return;') && SOURCE.includes('if (handlePluginHealthKeydown(e)) return;'), 'health search input/keydown are delegated');
  assert.ok(SOURCE.includes('if (t.dataset.pluginHealthAction) { handlePluginHealthClick(t); return; }'), 'health actions are delegated from the shared view click handler');

  const css = CSS.slice(CSS.indexOf('V7.1 P1-06 — Plugin Health Center'));
  assert.ok(css.includes('.plugin-health') && css.includes('.ph-row'), 'health CSS is shipped');
  assert.ok(css.includes('@media (max-width: 760px)') && css.includes('min-height: 38px;'), 'responsive/mobile tap-target rules exist');
  assert.ok(!/#[0-9a-fA-F]{3,8}\s*[;,)]/.test(css), 'health CSS adds no fixed colour literals');
  assert.ok(!css.includes('@import') && !css.includes('url('), 'health CSS uses no external assets');

  // Existing surfaces are preserved.
  assert.ok(SOURCE.includes('data-plugin-tab="discover"') && SOURCE.includes('data-plugin-tab="connections"') && SOURCE.includes('data-plugin-tab="installed"'));
  assert.ok(SOURCE.includes('let pluginsTab = \'discover\';'), 'Discover stays the Plugins default');
  assert.ok(SOURCE.includes('function pluginRegistryCardsHtml(') && SOURCE.includes('function pluginConnectionsViewHtml('));
});

// ---------------------------------------------------------------------------
// VM 1 — honest default state from the real 40-entry catalog
// ---------------------------------------------------------------------------
test('V7 P1-06 VM default: 40 real catalog entries, 5/40 live verified vs 35/40 configuration required, states computed and all filters populated', async () => {
  const h = createHarness();
  const model = await h.openHealthCenter();
  assert.equal(model.total, 40, 'all 40 catalog entries are listed');
  assert.equal(model.rows.length, 40);
  assert.equal(model.liveVerifiedCount, 5, 'catalog snapshot has exactly 5 live-verified integrations');
  assert.equal(model.verificationConfigRequiredCount, 35, 'catalog snapshot has exactly 35 configuration-required integrations');
  const liveIds = Array.from(model.rows.filter((row) => row.verification.live).map((row) => row.id)).sort();
  assert.deepEqual(liveIds, ['docker', 'git', 'ollama', 'playwright', 'sqlite'], 'only the 5 local tools are live verified by the snapshot');
  assert.equal(model.rows.filter((row) => !row.verification.live && row.verification.label.includes('not live verified')).length, 35);

  const html = h.hostHtml();
  assert.equal((html.match(/<article class="ph-row/g) || []).length, 40, 'all 40 health rows rendered');
  assert.equal((html.match(/data-plugin-health-live="true"/g) || []).length, 5, 'exactly 5 rows carry live-verified true');
  assert.equal((html.match(/data-plugin-health-live="false"/g) || []).length, 35, 'exactly 35 rows carry live-verified false');
  assert.ok(html.includes('5/40') && html.includes('35/40'), 'snapshot counts are visible as 5/40 and 35/40');
  assert.ok(html.includes('does not restrict catalog'), 'priority waves are labels, not a hidden filter');
  for (const label of ['Available', 'Enabled', 'Connected', 'Verified', 'Limited Access', 'Authentication Expired', 'Configuration Required', 'Unavailable', 'Unknown']) {
    assert.ok(html.includes(label), `state label present in the UI: ${label}`);
  }
  const stateOf = Object.fromEntries(model.rows.map((row) => [row.id, row.state]));
  assert.equal(stateOf.git, 'available', 'a healthy not-enabled local tool is Available');
  assert.equal(stateOf.docker, 'available');
  assert.equal(stateOf.kubernetes, 'configuration-required', 'local configuration_required maps to Configuration Required');
  assert.equal(stateOf.blender, 'unavailable', 'missing local dependency maps to Unavailable');
  assert.equal(stateOf.aws, 'configuration-required', 'cloud adapter without a live credential/flow stays Configuration Required');
  assert.equal(stateOf.github, 'configuration-required', 'unconfigured OAuth provider stays Configuration Required');
  assert.equal(model.rows.filter((row) => row.state === 'available').length, 5);
  assert.equal(model.rows.filter((row) => row.state === 'configuration-required').length, 34);
  assert.equal(model.rows.filter((row) => row.state === 'unavailable').length, 1);
  assert.ok(html.includes('No sign-in required'), 'local tools say no sign-in is required');

  // Priority waves: 8 / 9 / 4 / remaining, with no entry removed.
  const wave = (id) => model.rows.find((row) => row.id === id).wave;
  assert.equal(wave('github'), 1); assert.equal(wave('aws'), 1); assert.equal(wave('huawei-cloud'), 1);
  assert.equal(wave('git'), 1); assert.equal(wave('ollama'), 1); assert.equal(wave('docker'), 1);
  assert.equal(wave('playwright'), 1); assert.equal(wave('sqlite'), 1);
  for (const id of ['google-drive', 'gmail', 'google-calendar', 'jira', 'gitlab', 'figma', 'kubernetes', 'grafana', 'sentry']) assert.equal(wave(id), 2, `${id} is wave 2`);
  for (const id of ['microsoft-azure', 'google-cloud', 'notion', 'slack']) assert.equal(wave(id), 3, `${id} is wave 3`);
  assert.equal(model.rows.filter((row) => row.wave === 1).length, 8);
  assert.equal(model.rows.filter((row) => row.wave === 2).length, 9);
  assert.equal(model.rows.filter((row) => row.wave === 3).length, 4);
  assert.equal(model.rows.filter((row) => row.wave === 4).length, 19);
  assert.equal(model.visible[0].id, 'aws', 'priority-wave sort starts at wave 1 in catalog order');

  // No raw JSON / raw payload dumps.
  assert.ok(!html.includes('{"') && !html.includes('data-plugin-health-json'), 'health rows never dump raw JSON');
  assert.ok(!html.includes('suppress'), 'no placeholder fixture text leaked into the UI');
  assert.equal(h.calls.filter((call) => call.method !== 'GET').length, 0, 'health center only reads; it never connects on its own');
  assert.ok(h.calls.some((call) => call.path === '/api/v1/plugins/catalog'));
  assert.ok(h.calls.some((call) => call.path === '/api/v1/plugins/adapters/status'));
  assert.ok(h.calls.some((call) => call.path.startsWith('/api/v1/plugins/connections?')));
  assert.ok(h.calls.some((call) => call.path === '/api/v1/plugins'));
});

// ---------------------------------------------------------------------------
// VM 2 — connection fixture states + account/scopes/last operation/failure
// ---------------------------------------------------------------------------
test('V7 P1-06 VM connection states: Verified, Connected, Limited Access, Authentication Expired, Available and Enabled (local ready) from real payload shapes', async () => {
  const connections = [
    connection({ providerId: 'github', status: 'Connected', identityVerified: true, isDefault: true,
      account: { displayName: 'Lena Owner', username: 'lena', email: 'lena@example.invalid' },
      grantedScopes: ['read:user', 'repo:status', 'checks:read', 'pull_requests:read'], missingScopes: [] }),
    connection({ providerId: 'gitlab', status: 'Connected · Limited', identityVerified: true, isDefault: true,
      account: { displayName: 'GitLab Limited' }, grantedScopes: ['read_user'], missingScopes: ['read_api'] }),
    connection({ providerId: 'slack', status: 'Connected', identityVerified: false, isDefault: true,
      account: { displayName: 'Slack Unverified' }, grantedScopes: ['channels:read'], missingScopes: [] }),
    connection({ providerId: 'gmail', status: 'Reconnect required', identityVerified: true, isDefault: true,
      account: { displayName: 'Gmail Expired' }, grantedScopes: ['email'], missingScopes: [],
      needsReconnect: true, credentialState: 'expired', errorCode: 'credential_expired' }),
  ];
  const payload = baselineConnections(['github', 'gitlab', 'slack', 'gmail', 'google-drive'], connections);
  const adapters = defaultAdaptersPayload({ git: { enabled: true, installed: true } });
  const installed = { plugins: [{ id: 'git', enabled: true, state: 'enabled', name: 'Git' }] };
  const h = createHarness({ connectionsPayload: payload, adaptersPayload: adapters, installedPayload: installed });
  const model = await h.openHealthCenter();
  const row = (id) => model.rows.find((entry) => entry.id === id);
  assert.equal(row('github').state, 'verified');
  assert.equal(row('github').stateLabel, 'Verified');
  assert.equal(row('github').account.label, 'Lena Owner');
  assert.equal(row('github').account.identityVerified, true);
  assert.deepEqual(Array.from(row('github').grantedScopes), ['read:user', 'repo:status', 'checks:read', 'pull_requests:read']);
  assert.ok(row('github').account.status.includes('Connected'));
  assert.equal(row('gitlab').state, 'limited');
  assert.equal(row('gitlab').stateLabel, 'Limited Access');
  assert.deepEqual(Array.from(row('gitlab').missingScopes), ['read_api']);
  assert.equal(row('slack').state, 'connected');
  assert.equal(row('slack').stateLabel, 'Connected');
  assert.equal(row('slack').account.identityVerified, false);
  assert.equal(row('gmail').state, 'expired');
  assert.equal(row('gmail').stateLabel, 'Authentication Expired');
  assert.equal(row('gmail').account.label, 'Gmail Expired');
  assert.equal(row('google-drive').state, 'available');
  assert.ok(row('google-drive').summary.includes('OAuth connection flow is configured'));
  assert.equal(row('git').state, 'enabled');
  assert.equal(row('git').stateLabel, 'Enabled');
  assert.ok(row('git').summary.includes('Ready · No sign-in required'), 'enabled local tool is Ready and needs no sign-in');
  assert.ok(row('git').summary.includes('health check passed'));
  assert.equal(model.liveVerifiedCount, 5, 'fixture connections never raise the live-verified count');
  assert.equal(model.verificationConfigRequiredCount, 35);

  const html = h.hostHtml();
  for (const text of ['Lena Owner', 'read:user', 'checks:read', 'GitLab Limited', 'read_api', 'Gmail Expired', 'Slack Unverified']) {
    assert.ok(html.includes(text), `connection detail rendered: ${text}`);
  }
  assert.ok(html.includes('Verified'), 'verified state rendered');
  assert.ok(html.includes('Limited Access'));
  assert.ok(html.includes('Authentication Expired'));
  assert.ok(html.includes('Identity verified') && html.includes('Identity not verified'));

  // Last success and latest redacted failure are independent facts.
  h.api.recordPluginOperation('git', 'status', { ok: true, result: { status: 'ok' } });
  h.api.paintPluginHealthHost();
  let after = h.api.getModel();
  assert.ok(after.rows.find((entry) => entry.id === 'git').lastSuccess, 'successful operation recorded');
  assert.ok(h.hostHtml().includes('Read-only plugin action completed.'));

  const secretA = 'ghp_' + 'A'.repeat(36);
  const secretB = 'sk-' + 'B'.repeat(40);
  const failureMessage = `Request failed Bearer ${secretA} access_token=${secretB} https://api.example.invalid/v1?token=${'Q'.repeat(24)} {"token":"raw-json-secret"} <img src=x onerror=alert(1)>`;
  h.api.recordPluginOperation('git', 'diff', { ok: false, error: { message: failureMessage, remedy: 'Fix the thing then retry.' } });
  h.api.paintPluginHealthHost();
  after = h.api.getModel();
  const git = after.rows.find((entry) => entry.id === 'git');
  assert.ok(git.lastSuccess, 'a later failure does not erase the last successful operation');
  assert.ok(git.latestFailure, 'latest failure is shown separately');
  const htmlAfter = h.hostHtml();
  for (const raw of [secretA, secretB, 'raw-json-secret', '<img src=x', 'token=QQQQ']) {
    assert.ok(!htmlAfter.includes(raw), `raw secret/HTML/JSON is not rendered: ${raw.slice(0, 24)}`);
  }
  assert.ok(htmlAfter.includes('[redacted]'), 'redaction marker is visible');
  assert.ok(htmlAfter.includes('structured details omitted'), 'structured payload is omitted, not printed');
  assert.ok(htmlAfter.includes('&lt;img src=x onerror=alert(1)&gt;'), 'hostile message text is HTML-escaped');
  assert.ok(htmlAfter.includes('Fix the thing then retry.'), 'remedy is preserved after redaction');
  assert.ok(htmlAfter.includes('Last successful operation') && htmlAfter.includes('Latest failure'));
  const gitStart = htmlAfter.indexOf('data-plugin-health-id="git"');
  const gitHtml = htmlAfter.slice(gitStart, htmlAfter.indexOf('</article>', gitStart));
  assert.ok(!gitHtml.includes('Unknown — no successful operation history'), 'known success is not replaced by Unknown for Git');
});

// ---------------------------------------------------------------------------
// VM 3 — search, category, state and sort filters (counts derive from data)
// ---------------------------------------------------------------------------
test('V7 P1-06 VM search/filter: typo search, category, state, sort and clear filters over the real catalog', async () => {
  const h = createHarness();
  let model = await h.openHealthCenter();
  assert.equal(model.visibleCount, 40);

  assert.equal(h.api.handlePluginHealthInput({ target: { id: 'shall-ph-search', value: 'github' } }), true);
  model = h.api.getModel();
  assert.ok(model.visible.some((row) => row.id === 'github'), 'name search finds GitHub');
  assert.ok(model.visibleCount < 40, 'search narrows the list');
  assert.ok(h.hostHtml().includes('Showing ' + model.visibleCount + ' of 40'));

  h.api.handlePluginHealthInput({ target: { id: 'shall-ph-search', value: 'githbu' } });
  model = h.api.getModel();
  assert.ok(model.visible.some((row) => row.id === 'github'), 'typo search still finds GitHub');

  h.api.handlePluginHealthInput({ target: { id: 'shall-ph-search', value: 'unavailable' } });
  model = h.api.getModel();
  assert.ok(model.visible.some((row) => row.id === 'blender'), 'a state label is searchable');
  h.api.handlePluginHealthInput({ target: { id: 'shall-ph-search', value: '' } });

  h.api.handlePluginHealthChange({ target: { dataset: { pluginHealthControl: 'category' }, value: 'local-tools' } });
  model = h.api.getModel();
  assert.equal(model.visibleCount, 5, 'local-tools category has 5 catalog entries');
  assert.deepEqual(Array.from(model.visible.map((row) => row.id)).sort(), ['blender', 'git', 'ollama', 'playwright', 'sqlite']);
  assert.ok(model.visible.every((row) => row.group === 'local-tools'));

  h.api.handlePluginHealthChange({ target: { dataset: { pluginHealthControl: 'category' }, value: 'all' } });
  h.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'set-state', pluginHealthState: 'configuration-required' }));
  model = h.api.getModel();
  assert.equal(model.visibleCount, 34, 'all configuration-required rows are filtered in, not hidden by waves');
  assert.ok(model.visible.every((row) => row.state === 'configuration-required'));
  assert.equal(h.api.getUi().state, 'configuration-required');
  assert.ok(h.hostHtml().includes('aria-pressed="true"'));

  h.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'set-state', pluginHealthState: 'available' }));
  model = h.api.getModel();
  assert.equal(model.visibleCount, 5);
  assert.ok(model.visible.every((row) => row.state === 'available'));

  h.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'clear-filters' }));
  model = h.api.getModel();
  assert.equal(model.visibleCount, 40);
  assert.equal(h.api.getUi().query, '');
  assert.equal(h.api.getUi().state, 'all');

  h.api.handlePluginHealthChange({ target: { dataset: { pluginHealthControl: 'sort' }, value: 'attention' } });
  model = h.api.getModel();
  assert.equal(model.visible[0].state, 'unavailable', 'attention sort puts unavailable first');
  h.api.handlePluginHealthChange({ target: { dataset: { pluginHealthControl: 'sort' }, value: 'name' } });
  model = h.api.getModel();
  assert.ok(model.visible[0].name.localeCompare(model.visible[39].name) <= 0, 'name sort is ascending');
  h.api.handlePluginHealthChange({ target: { dataset: { pluginHealthControl: 'sort' }, value: 'priority' } });
  model = h.api.getModel();
  assert.equal(model.visible[0].wave, 1, 'priority sort returns to wave 1 first');

  // Escape clears query, then state, then category.
  h.api.handlePluginHealthInput({ target: { id: 'shall-ph-search', value: 'github' } });
  assert.equal(h.api.handlePluginHealthKeydown({ key: 'Escape' }), true);
  assert.equal(h.api.getUi().query, '', 'Escape clears the search first');
  assert.equal(h.api.getUi().state, 'all');
  assert.equal(h.api.getUi().category, 'all');
});

// ---------------------------------------------------------------------------
// VM 4 — fail closed, source isolation and non-owner owner-only avoidance
// ---------------------------------------------------------------------------
test('V7 P1-06 VM fail-closed: failed adapter/connection sources yield Unknown with remedy, never hide the other rows, and non-owner never calls owner-only routes', async () => {
  // Adapter status fails: local tools fall to Unknown, but connection-derived
  // states and the other catalog rows still render from their own sources.
  const connections = [connection({ providerId: 'github', status: 'Connected', identityVerified: true, grantedScopes: ['read:user'], missingScopes: [] })];
  const payload = baselineConnections(['github'], connections);
  const h = createHarness({ connectionsPayload: payload });
  h.mock.statusFail = true;
  let model = await h.openHealthCenter();
  assert.equal(model.total, 40, 'all 40 entries stay listed when one source fails');
  assert.equal(model.rows.find((row) => row.id === 'github').state, 'verified', 'a connection source still resolves independently');
  for (const id of ['git', 'sqlite', 'docker', 'ollama', 'playwright', 'kubernetes', 'blender']) {
    assert.equal(model.rows.find((row) => row.id === id).state, 'unknown', `${id} fails closed to Unknown`);
  }
  assert.ok(h.hostHtml().includes('data-plugin-health-source-error="adapters"'), 'adapter source error is announced');
  assert.ok(h.hostHtml().includes('Local adapter status:') && h.hostHtml().includes('adapter status endpoint failed'));
  assert.ok(model.rows.find((row) => row.id === 'git').remedy.includes('Recheck'), 'Unknown includes a remedy');
  assert.ok(h.hostHtml().includes('Amazon Web Services (AWS)') && h.hostHtml().includes('GitHub'), 'other integrations remain visible');

  // Connection source fails: OAuth-capable entries fail closed, local tools
  // and non-OAuth config-required entries still render their own facts.
  const h2 = createHarness();
  h2.mock.connectionsFail = true;
  model = await h2.openHealthCenter();
  assert.equal(model.total, 40);
  for (const id of OAUTH_IDS) assert.equal(model.rows.find((row) => row.id === id).state, 'unknown', `${id} connection state is Unknown when the source fails`);
  assert.equal(model.rows.find((row) => row.id === 'git').state, 'available', 'local tool state is unaffected by connection source failure');
  assert.equal(model.rows.find((row) => row.id === 'aws').state, 'configuration-required');
  assert.ok(h2.hostHtml().includes('data-plugin-health-source-error="connections"'));
  assert.ok(model.rows.find((row) => row.id === 'github').remedy.includes('Recheck'));

  // One malformed adapter record must not break the other 39.
  const h3 = createHarness();
  h3.mock.adaptersPayload = defaultAdaptersPayload();
  h3.mock.adaptersPayload.records.git = { health: {} };
  model = await h3.openHealthCenter();
  assert.equal(model.total, 40);
  assert.equal(model.rows.find((row) => row.id === 'git').state, 'unknown');
  assert.ok(model.rows.find((row) => row.id === 'sqlite').state === 'available');

  // Non-owner: never calls owner-only adapters/status or installed registry.
  const h4 = createHarness({ connectionsPayload: payload });
  h4.api.setAuthPatch({ phase: 'signed_in', user: { isInstanceOwner: false } });
  model = await h4.openHealthCenter();
  assert.equal(h4.calls.some((call) => call.path === '/api/v1/plugins/adapters/status'), false, 'non-owner skips owner-only adapter status');
  assert.equal(h4.calls.some((call) => call.path === '/api/v1/plugins'), false, 'non-owner skips owner-only installed registry');
  assert.ok(h4.calls.some((call) => call.path.startsWith('/api/v1/plugins/connections?')), 'non-owner can still read own account connections');
  assert.equal(model.total, 40);
  assert.equal(model.rows.find((row) => row.id === 'git').state, 'unknown');
  assert.ok(model.rows.find((row) => row.id === 'git').summary.includes('instance-owner only'));
  assert.equal(model.rows.find((row) => row.id === 'github').state, 'verified', 'non-owner own account connection still computes');
  assert.ok(h4.hostHtml().includes('data-plugin-health-source-skipped="adapters"'));

  // Catalog failure with no cached catalog: no state claim, retry offered.
  const h5 = createHarness();
  h5.mock.catalogFail = true;
  await h5.openHealthCenter();
  const html = h5.hostHtml();
  assert.ok(html.includes('Plugin Health Center unavailable'));
  assert.ok(html.includes('catalog endpoint failed'));
  assert.equal((html.match(/<article class="ph-row/g) || []).length, 0, 'no rows are invented without the catalog');
});

// ---------------------------------------------------------------------------
// VM 5 — guided actions lead to the real screens (or clear steps); never fake connect
// ---------------------------------------------------------------------------
test('V7 P1-06 VM guided actions: primary CTAs route to existing Connections/Installed screens or an honest step guide; no connect request is fabricated', async () => {
  const payload = baselineConnections(['github'], []);
  const h = createHarness({ connectionsPayload: payload });
  let model = await h.openHealthCenter();
  // Provider with a configured flow and no account is Available to connect.
  assert.equal(model.rows.find((row) => row.id === 'github').state, 'available');
  assert.equal(model.rows.find((row) => row.id === 'github').primary.action, 'open-connections');
  h.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'primary', pluginHealthId: 'github', pluginHealthIntent: 'open-connections' }));
  await tick();
  assert.equal(h.api.state.view, 'plugins');
  assert.ok(h.viewHtml().includes('data-plugin-connections-root'), 'Connections tab is opened (existing account screen)');
  assert.ok(h.viewHtml().includes('data-plugin-tab="connections"'));
  assert.ok(h.calls.every((call) => call.method === 'GET'), 'opening Connections never fabricates a connect POST');
  assert.equal(h.calls.some((call) => String(call.path).includes('/begin')), false, 'no authorization request was made by the configure action');

  // Local tool primary CTA opens the existing Installed screen.
  const h2 = createHarness();
  model = await h2.openHealthCenter();
  assert.equal(model.rows.find((row) => row.id === 'git').primary.action, 'open-installed');
  h2.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'primary', pluginHealthId: 'git', pluginHealthIntent: 'open-installed' }));
  await tick();
  assert.ok(h2.viewHtml().includes('data-plugin-tab="installed"'), 'Installed tab is active');
  assert.ok(h2.viewHtml().includes('Installed') && h2.viewHtml().includes('Create plugin'), 'existing Installed screen is shown');

  // A config-required integration with no flow opens a clear step guide.
  const aws = model.rows.find((row) => row.id === 'aws');
  assert.equal(aws.state, 'configuration-required');
  assert.equal(aws.primary.action, 'toggle-guide');
  h2.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'primary', pluginHealthId: 'aws', pluginHealthIntent: 'toggle-guide' }));
  assert.equal(h2.api.getUi().guideId, 'aws');
  let html = h2.hostHtml();
  assert.ok(html.includes('data-plugin-health-guide="aws"'));
  assert.ok(html.includes('Do not paste credentials here'));
  assert.ok(html.includes('no live credential-entry or connection flow'), 'the guide states the build limitation');
  assert.ok(html.includes('No availability is claimed now'));
  assert.ok(html.includes('<h4>Requirements</h4>'), 'catalog prerequisites are shown in the guide');
  h2.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'toggle-guide', pluginHealthId: 'aws' }));
  assert.equal(h2.api.getUi().guideId, '');

  // Recheck re-reads all sources and never sends a mutating request.
  const before = h2.calls.length;
  h2.api.handlePluginHealthClick(fakeDataset({ pluginHealthAction: 'recheck', pluginHealthId: 'git' }));
  await waitFor(() => h2.api.getData().loading === false, 'health recheck finishes');
  await tick();
  assert.ok(h2.calls.length > before, 'recheck re-queries the real status sources');
  assert.ok(h2.calls.slice(before).every((call) => call.method === 'GET'), 'recheck is read-only');
  assert.ok(h2.calls.every((call) => call.method === 'GET'), 'no mutating request was made by any guided action');
  assert.equal(h2.calls.some((call) => String(call.path).includes('/begin')), false);
});
