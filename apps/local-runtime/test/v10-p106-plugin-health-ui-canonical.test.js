// SW-424 / P1-06 / H05 — v3-client Health Center canonical credential state.
//
// Fixes w382 SW-382-F2: the Health Center used its own incomplete expiry check
// (no credentialExpiresAt, no revoked markers) and could show "Verified" for an
// expired/revoked credential. The client now mirrors the canonical
// derivePluginConnectionState contract (packages/shall-product/src/
// pluginConnectionState.js) and maps it onto the existing nine pluginHealth
// row states exactly like the aligned evaluatePluginHealth mapping.
//
// Tests:
//   1. differential parity of the client mirror against the canonical module
//      over an exhaustive marker matrix + seeded combination sweep;
//   2. the REAL v3-client.js source in a Node VM (only DOM/fetch mocked) over
//      REAL runtime route payloads from a temp createApp (temp SQLite/dataDir),
//      including a runtime-produced credential with expiresIn:0, revoked /
//      reauth / missing-expiry / invalid-expiry / limited variants, the
//      inclusive expiry boundary with an injected clock, and the retained
//      5/40 catalog live-receipt count.
//
// Synthetic fixtures only: temp SQLite/dataDir, injected OAuth verify hook,
// memory vault, loopback redirect URI handled in-process (no socket, no vendor
// network). No real credential or vendor call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createApp } from '../src/app.js';
import * as routeModel from '../src/experienceRoute.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS, configureProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import { createCredentialVault, createMemoryCredentialStore } from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import { evaluatePluginHealth, liveReceiptsFromCatalogSnapshot } from '../../../packages/shall-product/src/pluginHealth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const AT = '2026-12-23T09:00:00.000Z';
const FUTURE = '2027-01-01T00:00:00.000Z';
const PAST = '2026-12-01T00:00:00.000Z';
const FIXTURE_BASE = 'http://127.0.0.1:43189';
const FLOW_IDS = ['github', 'gitlab', 'gmail'];
const LOCAL_ID_SET = new Set(LOCAL_IDS);
const PARITY_KEYS = [
  'state', 'label', 'reason', 'detail', 'canReconnect', 'remedy', 'provisional', 'revoked',
  'expiresAt', 'expiryStatus', 'evaluatedAt', 'verifiedAt', 'lastCheckedAt',
];

const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };

// ---------------------------------------------------------------------------
// 1. Differential parity: client mirror vs canonical module
// ---------------------------------------------------------------------------
function loadClientMirror() {
  const begin = UI_SOURCE.indexOf('// >>> pluginHealth canonical connection-state mirror');
  const end = UI_SOURCE.indexOf('// <<< pluginHealth canonical connection-state mirror');
  assert.ok(begin > 0 && end > begin, 'client mirror markers exist');
  const ctx = vm.createContext({});
  vm.runInContext(`${UI_SOURCE.slice(begin, end)}
;globalThis.__derive = pluginHealthCsDerive;
globalThis.__key = pluginHealthCsTextKey;`, ctx, { filename: 'v3-client-connection-state-mirror.js' });
  assert.equal(typeof ctx.__derive, 'function');
  return ctx;
}

function makeRecord(overrides = {}) {
  return {
    providerId: 'github', status: 'Connected', credentialState: 'valid', credentialPresent: true,
    identityVerified: true, credentialExpiresAt: FUTURE, requestedScopes: ['read:user'],
    grantedScopes: ['read:user'], missingScopes: [], ...overrides,
  };
}

function assertParity(mirror, record, options, label) {
  const canonical = derivePluginConnectionState(record, options);
  // Cross-realm objects have a different Object prototype; compare plain JSON data.
  const mirrored = JSON.parse(JSON.stringify(mirror.__derive(record, options)));
  assert.deepEqual(Object.keys(mirrored).sort(), PARITY_KEYS.slice().sort(), `whitelisted fields only (${label})`);
  assert.deepEqual(mirrored, JSON.parse(JSON.stringify(canonical)), `client mirror matches canonical for ${label}`);
  return canonical;
}

test('SW-424 canonical mirror parity: every marker/expiry branch, precedence, boundary, whitelist and purity matches derivePluginConnectionState', () => {
  const mirror = loadClientMirror();
  const now = Date.parse(AT);
  const cases = [];
  const add = (name, record, options = { now }) => cases.push({ name, record, options });

  // Happy paths and identity rules.
  add('verified future expiry + identityVerified', makeRecord());
  add('connected, identity not verified', makeRecord({ identityVerified: false, identityVerifiedAt: null }));
  add('verified via verifiedAt evidence', makeRecord({ identityVerified: undefined, verifiedAt: '2026-12-20T00:00:00.000Z' }));
  add('explicit identityVerified:false beats verifiedAt', makeRecord({ identityVerified: false, verifiedAt: '2026-12-20T00:00:00.000Z' }));
  add('limited via status', makeRecord({ status: 'Connected · Limited' }));
  add('limited via missingScopes', makeRecord({ missingScopes: ['read_api'] }));
  add('limited via requested minus granted', makeRecord({ grantedScopes: [] }));
  add('limited via Limited Access status', makeRecord({ status: 'Limited Access' }));

  // Expiry sources, boundary, and missing/invalid/unclocked facts.
  add('expiry boundary now === expiry (inclusive expired)', makeRecord({ credentialExpiresAt: AT }), { now });
  add('one ms before expiry is valid', makeRecord({ credentialExpiresAt: AT }), { now: now - 1 });
  add('one ms after expiry is expired', makeRecord({ credentialExpiresAt: AT }), { now: now + 1 });
  add('expired via timestamp past', makeRecord({ credentialExpiresAt: PAST }));
  add('missing expiry is Unknown (never Verified)', makeRecord({ credentialExpiresAt: null, expiresAt: null }));
  add('missing expiry with no fields at all', makeRecord({ credentialExpiresAt: undefined }));
  add('invalid expiry is Unknown', makeRecord({ credentialExpiresAt: 'not-a-date' }));
  add('unclocked expiry is Unknown', makeRecord(), {});
  add('null now is unchecked', makeRecord(), { now: null });
  add('invalid now throws TypeError', makeRecord(), { now: 'not-a-date' });
  add('expiresAt fallback field', makeRecord({ credentialExpiresAt: undefined, expiresAt: FUTURE }));
  add('credentials.expiresAt fallback field', makeRecord({ credentialExpiresAt: undefined, credentials: { expiresAt: FUTURE } }));
  add('credential.expiresAt fallback field', makeRecord({ credentialExpiresAt: undefined, credential: { expiresAt: FUTURE } }));
  add('first invalid expiry never falls through', makeRecord({ credentialExpiresAt: 'bad', expiresAt: FUTURE }));
  add('expiresIn: 0 unanchored is expired', makeRecord({ credentialExpiresAt: null, expiresIn: 0, identityVerifiedAt: null }));
  add('expiresIn: 0 unclocked is Unknown', makeRecord({ credentialExpiresAt: null, expiresIn: 0, identityVerifiedAt: null }), {});
  add('expiresIn anchored at identityVerifiedAt', makeRecord({ credentialExpiresAt: null, expiresIn: 3600, identityVerifiedAt: AT }));
  add('expiresIn anchored in the past', makeRecord({ credentialExpiresAt: null, expiresIn: 3600, identityVerifiedAt: PAST }));
  add('expiresIn positive with no anchor is Unknown', makeRecord({ credentialExpiresAt: null, expiresIn: 3600, identityVerifiedAt: null }));
  add('expiresIn negative is Unknown', makeRecord({ credentialExpiresAt: null, expiresIn: -1 }));
  add('absolute expiry wins over expiresIn', makeRecord({ credentialExpiresAt: FUTURE, expiresIn: 0 }));

  // Expired credential markers.
  for (const credentialState of ['expired']) add(`credentialState ${credentialState}`, makeRecord({ credentialState }));
  for (const errorCode of ['credential_expired', 'token_expired']) add(`errorCode ${errorCode}`, makeRecord({ errorCode }));
  for (const status of ['Expired', 'Authentication Expired', 'Credential Expired', 'Token Expired']) add(`expired status ${status}`, makeRecord({ status }));

  // Reauthentication-required markers.
  add('needsReconnect true', makeRecord({ needsReconnect: true }));
  for (const status of ['Reconnect required', 'Reauthentication required', 'Reauth required', 'Reauthorization required', 'Authorization required']) add(`reauth status ${status}`, makeRecord({ status }));
  for (const credentialState of ['missing', 'removed']) add(`credentialState ${credentialState}`, makeRecord({ credentialState }));
  for (const errorCode of ['credential_missing', 'reconnect_required', 'refresh_failed', 'invalid_grant', 'unauthorized']) add(`errorCode ${errorCode}`, makeRecord({ errorCode }));
  add('credentialPresent false', makeRecord({ credentialPresent: false }));
  add('reauth wins over expired credentialState', makeRecord({ needsReconnect: true, credentialState: 'expired' }));

  // Revoked markers (highest precedence).
  add('revoked true', makeRecord({ revoked: true }));
  add('revokedAt ISO', makeRecord({ revokedAt: AT }));
  add('revokedAt epoch 0', makeRecord({ revokedAt: 0 }));
  add('revokedAt unreadable still revoked', makeRecord({ revokedAt: 'not-a-date' }));
  add('empty revokedAt is not a marker', makeRecord({ revokedAt: '' }));
  add('revoked errorCode', makeRecord({ errorCode: 'credential_revoked' }));
  add('revoked credentialState', makeRecord({ credentialState: 'revoked' }));
  for (const status of ['Revoked', 'Access revoked', 'Credential revoked', 'Authorization revoked', 'Grant revoked']) add(`revoked status ${status}`, makeRecord({ status }));
  add('revoked beats valid future expiry and identity', makeRecord({ revoked: true, credentialExpiresAt: FUTURE, identityVerified: true, missingScopes: ['x'] }));

  // Status buckets / missing / unrecognised.
  for (const status of ['Configuration required', 'Not configured', 'Unconfigured']) add(`config status ${status}`, makeRecord({ status }));
  for (const status of ['Unavailable', 'Blocked', 'Not implemented', 'Unsupported']) add(`unavailable status ${status}`, makeRecord({ status }));
  add('unrecognised status is Unknown', makeRecord({ status: 'Something Else' }));
  add('missing status with no provider fact is Unknown', makeRecord({ status: undefined }));
  add('missing status + providerConfigured true is Available', makeRecord({ status: undefined, providerConfigured: true }));
  add('missing status + providerConfigured false is config required', makeRecord({ status: undefined, providerConfigured: false }));
  add('disconnected + configured true is Available', makeRecord({ status: 'Disconnected', providerConfigured: true }));
  add('disconnected + configured false is config required', makeRecord({ status: 'Disconnected', configured: false }));
  add('disconnected without provider fact is Unknown', makeRecord({ status: 'Disconnected' }));
  add('providerConfigured via options', makeRecord({ status: undefined }), { now, providerConfigured: true });

  // Missing/malformed records.
  add('null record + provider configured', null, { now, providerConfigured: true });
  add('null record + provider not configured', null, { now, configured: false });
  add('null record + no provider fact', null, { now });
  add('undefined record', undefined, { now });
  add('non-object record', 'not-a-record', { now });
  add('non-object record + provider configured', 'not-a-record', { now, providerConfigured: true });
  add('array record is invalid', ['x'], { now });

  for (const { name, record, options } of cases) {
    if (name === 'invalid now throws TypeError') {
      const frozen = makeRecord();
      const before = JSON.stringify(frozen);
      assert.throws(() => mirror.__derive(frozen, options), /options\.now must be a valid date\/time/);
      assert.equal(JSON.stringify(frozen), before, 'the mirror never mutates the record');
      assert.throws(() => derivePluginConnectionState(frozen, options), /options\.now must be a valid date\/time/);
      continue;
    }
    assertParity(mirror, record, options, name);
  }

  // Seeded combination sweep: cross every marker family to catch precedence drift.
  const statuses = ['Connected', 'Connected · Limited', 'Limited', 'Reconnect required', 'Revoked', 'Expired', 'Configuration required', 'Unavailable', 'Disconnected', '', 'Unrecognized', undefined];
  const credentialStates = ['valid', 'expired', 'missing', 'removed', 'revoked', '', undefined];
  const errors = ['', 'credential_expired', 'token_expired', 'credential_missing', 'reconnect_required', 'refresh_failed', 'invalid_grant', 'unauthorized', 'credential_revoked', undefined];
  const expiries = [FUTURE, PAST, AT, null, undefined, 'not-a-date', 0];
  const nowValues = [now, null];
  let seed = 0x424424;
  const rand = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 1500; i += 1) {
    const record = {
      providerId: 'github',
      status: statuses[rand(statuses.length)],
      credentialState: credentialStates[rand(credentialStates.length)],
      errorCode: errors[rand(errors.length)],
      credentialExpiresAt: expiries[rand(expiries.length)],
      identityVerified: rand(3) === 0 ? true : (rand(2) === 0 ? false : undefined),
      verifiedAt: rand(2) ? AT : undefined,
      credentialPresent: rand(4) === 0 ? false : undefined,
      needsReconnect: rand(5) === 0 ? true : false,
      revoked: rand(6) === 0 ? true : false,
      revokedAt: rand(9) === 0 ? AT : undefined,
      missingScopes: rand(5) === 0 ? ['read_api'] : [],
      requestedScopes: ['read:user', 'read_api'],
      grantedScopes: rand(4) === 0 ? ['read:user'] : ['read:user', 'read_api'],
      providerConfigured: rand(5) === 0 ? (rand(2) === 0) : undefined,
      expiresIn: rand(8) === 0 ? [0, 3600, -1][rand(3)] : undefined,
      identityVerifiedAt: rand(3) === 0 ? AT : undefined,
      lastCheckedAt: rand(2) ? AT : undefined,
    };
    const options = { now: nowValues[rand(nowValues.length)] };
    assertParity(mirror, record, options, `combination #${i}`);
  }

  // Determinism, non-mutation and secret-free output.
  const frozen = Object.freeze(makeRecord({
    accessToken: 'w424-fixture-access-token-should-not-leak', account: { displayName: 'W424 Secret Account Name' },
    errorCode: 'credential_expired', credentialState: 'expired', expiresAt: FUTURE,
  }));
  const before = JSON.stringify(frozen);
  const first = assertParity(mirror, frozen, { now }, 'determinism #1');
  const second = assertParity(mirror, frozen, { now }, 'determinism #2');
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(frozen), before, 'frozen input not mutated');
  const serialized = JSON.stringify(first);
  assert.equal(serialized.includes('w424-fixture-access-token-should-not-leak'), false, 'no token leaks');
  assert.equal(serialized.includes('W424 Secret Account Name'), false, 'no raw account text leaks');
  assert.equal('connectionState' in first, false, 'only the 13 canonical fields exist');
});

// ---------------------------------------------------------------------------
// 2. Real runtime (temp SQLite + temp dataDir, no network) helpers
// ---------------------------------------------------------------------------
function bootRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w424-p106-'));
  const abs = resolve(dir);
  assert.ok(abs.startsWith(resolve(tmpdir())) && !abs.startsWith(resolve(HERE, '../../..') + '/'), 'temp dir outside repo');
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const store = createMemoryCredentialStore();
  const flows = FLOW_IDS.map((id) => configureProviderFlow(PROVIDER_FLOW_CONFIGS[id], {
    clientId: `w424-public-client-${id}`,
    redirectUri: `${FIXTURE_BASE}/api/v1/plugins/connections/${id}/callback`,
  }));
  const verify = {
    github: async ({ flow }) => ({
      identity: { subject: 'w424-github-subject', displayName: 'W424 GitHub Account', username: 'w424-github' },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: 'w424-fixture-github-token' },
      expiresIn: 3600,
    }),
    gitlab: async ({ flow }) => ({
      identity: { subject: 'w424-gitlab-subject', displayName: 'W424 GitLab Limited', username: 'w424-gitlab' },
      grantedScopes: [...flow.scopes.required],
      credentials: { accessToken: 'w424-fixture-gitlab-token' },
      expiresIn: 3600,
    }),
    gmail: async ({ flow }) => ({
      identity: { subject: 'w424-gmail-subject', displayName: 'W424 Gmail Expired', username: 'w424-gmail' },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: 'w424-fixture-gmail-token' },
      expiresIn: 0,
    }),
  };
  const runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'), dataDir, autoStartScheduler: false,
    pluginHealthTimeoutMs: 300, pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: flows, pluginConnectionVerify: verify,
    pluginConnectionVaultFactory: () => createCredentialVault({ store }),
  });
  return {
    runtime, dir, store,
    close() {
      try { runtime.db.close(); } catch { /* already closed */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    },
  };
}

async function getJson(runtime, path) {
  const res = await runtime.app.request(`http://localhost${path}`);
  const text = await res.text();
  assert.equal(res.status, 200, `GET ${path}: ${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

async function readSurface(runtime) {
  const catalog = await getJson(runtime, '/api/v1/plugins/catalog');
  const health = await getJson(runtime, '/api/v1/plugins/adapters/status');
  const connections = await getJson(runtime, '/api/v1/plugins/connections?includeDisconnected=1');
  const installed = await getJson(runtime, '/api/v1/plugins');
  const workspaceId = (connections.scope && connections.scope.workspaceId) || runtime.bootstrap.workspaceId || '';
  return { workspaceId, catalog, health, connections, installed };
}

async function connectViaRealRoutes(runtime, provider) {
  const begin = await runtime.app.request(`http://localhost/api/v1/plugins/connections/${provider}/begin`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTarget: { windowId: 'w424-p106-window' } }),
  });
  const began = await begin.json();
  assert.equal(begin.status, 200, `begin ${provider}: ${JSON.stringify(began).slice(0, 200)}`);
  assert.equal(began.ok, true);
  const state = new URL(began.authorizationUrl).searchParams.get('state');
  assert.ok(state, `begin ${provider} issued a state`);
  const callback = await runtime.app.request(`${FIXTURE_BASE}/api/v1/plugins/connections/${provider}/callback?code=w424-fixture-code&state=${encodeURIComponent(state)}`);
  const text = await callback.text();
  assert.equal(callback.status, 200, `callback ${provider}: ${text.slice(0, 300)}`);
  const done = JSON.parse(text);
  assert.equal(done.ok, true);
  return done;
}

function buildReport(surface, { now, connections } = {}) {
  const entries = surface.catalog.entries;
  const providerIds = new Set(Object.keys(PROVIDER_FLOW_CONFIGS));
  const implementation = { records: {} };
  for (const entry of entries) {
    implementation.records[entry.id] = {
      kind: LOCAL_ID_SET.has(entry.id) ? 'local-adapter'
        : (providerIds.has(entry.id) ? 'oauth-flow' : 'credential-gated'),
    };
  }
  return evaluatePluginHealth({
    catalog: entries, now,
    health: surface.health, installed: surface.installed,
    connections: connections ?? surface.connections,
    implementation,
    liveEvidence: { receipts: liveReceiptsFromCatalogSnapshot(entries) },
  });
}

// ---------------------------------------------------------------------------
// 3. Real v3-client.js in a Node VM (DOM/fetch mocked; optional injected clock)
// ---------------------------------------------------------------------------
function makeClockDate(clock) {
  const RealDate = Date;
  class ClockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(clock && Number.isFinite(clock.now) ? clock.now : RealDate.now());
      else super(...args);
    }
    static now() { return clock && Number.isFinite(clock.now) ? clock.now : RealDate.now(); }
  }
  return ClockDate;
}

function createUiHarness(payloads, { workspaceId, isInstanceOwner = true, clock = null } = {}) {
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
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800,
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
  const history = {
    pushState(_state, _title, url) { setUrl(url); },
    replaceState(_state, _title, url) { setUrl(url); },
    back() {}, forward() {},
  };

  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  const calls = [];
  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    calls.push({ path: raw, method });
    const pathname = new URL(raw, 'http://127.0.0.1:3995').pathname;
    if (method === 'GET' && pathname === '/api/v1/plugins/catalog') return jsonResponse(payloads.catalog);
    if (method === 'GET' && pathname === '/api/v1/plugins/adapters/status') return jsonResponse(payloads.health ?? { records: {}, tools: [] });
    if (method === 'GET' && pathname === '/api/v1/plugins/connections') return jsonResponse(payloads.connections);
    if (method === 'GET' && pathname === '/api/v1/plugins') return jsonResponse(payloads.installed ?? { plugins: [] });
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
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
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
    ...(clock ? { Date: makeClockDate(clock) } : {}),
  });
  const start = UI_SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = UI_SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const exportNames = [
    'state', 'loadPlugins', 'renderPluginsView', 'paintDiscoverHost', 'setPluginsTab', 'handlePluginDiscoverClick',
    'handlePluginDiscoverInput', 'handlePluginDiscoverKeydown', 'runPluginDiscoverAction',
    'paintPluginHealthHost', 'buildPluginHealthModel', 'derivePluginHealthRow', 'pluginHealthCenterHtml',
    'loadPluginHealthCenter', 'handlePluginHealthClick', 'handlePluginHealthInput', 'handlePluginHealthKeydown',
    'handlePluginHealthChange', 'pluginHealthReset', 'recordPluginOperation', 'handleViewClick', 'handleViewChange',
    'pluginHealthCsDerive', 'pluginHealthChooseConnection',
  ];
  const script = `${UI_SOURCE.slice(start, stop)}
;globalThis.__ph = { ${exportNames.join(', ')},
  getUi: () => pluginHealthUi, getData: () => pluginHealthData, getModel: () => buildPluginHealthModel(),
  getLastSuccess: () => pluginHealthLastSuccess,
  setNav(view = 'plugins', workspaceId = null, projectId = null) {
    nav = { route: { workspaceId, experience: 'chat', view, projectId, conversationId: null }, experiences: { chat: { view: 'chat' }, code: { view: 'code' }, game: { view: 'game' }, marketplace: { view: 'marketplace' } } };
  },
  setAuthPatch(patch) { Object.assign(state.auth, patch); },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__ph;
  api.setNav('plugins', workspaceId, null);
  api.state.workspaces = [{ id: workspaceId, name: 'W424 P106', isDefault: true, status: 'active' }];
  api.state.projects = [];
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  api.state.auth.phase = 'signed_in';
  api.state.auth.user = { name: 'W424 P106 Owner', email: 'w424-owner@example.invalid', isInstanceOwner, userId: 'w424-owner' };

  async function openHealthCenter() {
    api.setPluginsTab('health');
    await api.loadPluginHealthCenter({ force: true });
    await tick();
    return api.getModel();
  }
  return {
    api, calls, openHealthCenter, setUrl, elements,
    hostHtml: () => getOrCreate('#v3-plugin-health-host').innerHTML,
  };
}

// ---------------------------------------------------------------------------
// 4. Real runtime routes -> real v3-client.js VM
// ---------------------------------------------------------------------------
test('SW-424 real runtime + real v3-client VM: real fixture connections drive canonical Verified/Limited/Expired rows and keep the 5/40 catalog live receipts separate', async (t) => {
  const ctx = bootRuntime();
  t.after(() => ctx.close());
  const runtime = ctx.runtime;

  const surface0 = await readSurface(runtime);
  assert.equal(surface0.catalog.count, 40, 'real 40-entry catalog');
  assert.equal(surface0.connections.connections.length, 0, 'no connections before the fixture OAuth flows');
  const h0 = createUiHarness(surface0, { workspaceId: surface0.workspaceId });
  const model0 = await h0.openHealthCenter();
  assert.equal(model0.total, 40);
  assert.equal(model0.liveVerifiedCount, 5, '5/40 catalog live receipts before connecting');
  assert.equal(model0.rows.find((r) => r.id === 'github').state, 'available', 'configured flow with no account is Available (connect), never Connected');
  assert.equal(model0.rows.find((r) => r.id === 'github').connectionState, null, 'no connectionState without a chosen record');
  assert.equal(model0.rows.find((r) => r.id === 'git').verification.live, true, 'a catalog live-verified local row stays live');
  assert.equal(model0.rows.find((r) => r.id === 'github').verification.live, false, 'an OAuth row is not catalog live verified');

  // Real lifecycle through real begin/callback routes, injected verify hook + memory vault.
  const ghDone = await connectViaRealRoutes(runtime, 'github');
  assert.equal(ghDone.status, 'Connected');
  const glDone = await connectViaRealRoutes(runtime, 'gitlab');
  assert.equal(glDone.status, 'Connected · Limited');
  const gmDone = await connectViaRealRoutes(runtime, 'gmail');
  assert.equal(gmDone.status, 'Connected');

  const surface = await readSurface(runtime);
  const conns = surface.connections.connections;
  assert.equal(conns.length, 3);
  const ghRecord = conns.find((c) => c.providerId === 'github');
  const glRecord = conns.find((c) => c.providerId === 'gitlab');
  const gmRecord = conns.find((c) => c.providerId === 'gmail');
  assert.equal(ghRecord.status, 'Connected');
  assert.ok(ghRecord.credentialExpiresAt && Date.parse(ghRecord.credentialExpiresAt) > Date.now(), 'runtime GitHub expiry is in the future');
  assert.equal(gmRecord.status, 'Connected', 'runtime lifecycle still says Connected for the zero-lifetime credential');
  assert.ok(gmRecord.credentialExpiresAt && Date.parse(gmRecord.credentialExpiresAt) <= Date.now(), 'runtime Gmail credentialExpiresAt is already in the past');
  assert.ok(Array.isArray(glRecord.missingScopes) && glRecord.missingScopes.includes('read_api'), 'runtime GitLab record is a partial grant (missing read_api)');

  const h = createUiHarness(surface, { workspaceId: surface.workspaceId });
  const model = await h.openHealthCenter();
  const row = (id) => model.rows.find((r) => r.id === id);

  // GitHub: identity verified AND a valid future credential expiry -> Verified.
  assert.equal(row('github').state, 'verified');
  assert.equal(row('github').stateLabel, 'Verified');
  assert.equal(row('github').connectionState.state, 'verified');
  assert.equal(row('github').connectionState.reason, 'identity_verified');
  assert.equal(row('github').connectionState.expiryStatus, 'valid');
  assert.equal(row('github').verification.live, false, 'Verified account identity is not live capability verification');

  // GitLab: valid expiry + partial grant -> Limited Access.
  assert.equal(row('gitlab').state, 'limited');
  assert.equal(row('gitlab').stateLabel, 'Limited Access');
  assert.equal(row('gitlab').connectionState.state, 'limited');
  assert.equal(row('gitlab').connectionState.reason, 'missing_scopes');
  assert.ok(row('gitlab').missingScopes.includes('read_api'));
  assert.equal(row('gitlab').verification.live, false);

  // Gmail: runtime-produced Connected record whose credentialExpiresAt is past
  // -> Authentication Expired, NEVER Verified (the F2 defect class).
  assert.equal(row('gmail').state, 'expired', 'real client derives Authentication Expired from credentialExpiresAt');
  assert.equal(row('gmail').stateLabel, 'Authentication Expired');
  assert.equal(row('gmail').connectionState.state, 'expired');
  assert.equal(row('gmail').connectionState.reason, 'credential_expired');
  assert.equal(row('gmail').connectionState.expiryStatus, 'expired');
  assert.notEqual(row('gmail').state, 'verified');
  assert.equal(row('gmail').verification.live, false, 'an expired credential is never live verified');

  // Retained live receipt separation: still 5/40 from the dated catalog snapshot.
  assert.equal(model.liveVerifiedCount, 5, 'fixture connections never change the 5/40 catalog live-receipt count');
  assert.equal(model.verificationConfigRequiredCount, 35);
  const liveIds = [...model.rows].filter((r) => r.verification.live === true).map((r) => r.id).sort();
  assert.deepEqual(liveIds, ['docker', 'git', 'ollama', 'playwright', 'sqlite'], 'exactly the five catalog live-verified rows');
  assert.equal(model0.liveVerifiedCount, model.liveVerifiedCount, 'connections do not move the count');

  // Core evaluator agrees with the client on the same real payloads + explicit now.
  const now = new Date(Date.now() + 60_000).toISOString();
  const report = buildReport(surface, { now });
  assert.equal(report.summary.liveVerifiedCount, 5, 'evaluator receipt-backed count stays 5/40');
  for (const id of ['github', 'gitlab', 'gmail']) {
    const coreRow = report.rows.find((r) => r.id === id);
    const uiRow = row(id);
    assert.equal(uiRow.state, coreRow.state, `${id}: client row state matches the canonical evaluator`);
    assert.equal(uiRow.connectionState.state, coreRow.connectionState.state, `${id}: connectionState matches`);
    assert.equal(uiRow.connectionState.reason, coreRow.reason, `${id}: reason matches`);
    assert.equal(coreRow.liveVerification.verified, false, `${id}: no OAuth row is receipt-backed live verified`);
  }
  assert.equal(report.rows.find((r) => r.id === 'gmail').state, 'expired');

  const html = h.hostHtml();
  assert.ok(html.includes('data-plugin-health-id="gmail"') && html.includes('data-plugin-health-state="expired"'), 'rendered Gmail row exposes expired state');
  assert.ok(html.includes('data-plugin-health-id="github"') && html.includes('data-plugin-health-state="verified"'), 'rendered GitHub row exposes verified state');
  assert.ok(html.includes('Authentication Expired'), 'the honest state label is rendered');
  assert.ok(html.includes('5/40 live verified'), 'the retained 5/40 live count is rendered');
});

test('SW-424 real client VM: revoked, reauth, expired, missing/invalid expiry, status and identity variants never show Verified; each mirrors the canonical evaluator and the 5/40 count', async (t) => {
  const ctx = bootRuntime();
  t.after(() => ctx.close());
  const runtime = ctx.runtime;
  await connectViaRealRoutes(runtime, 'github');
  const surface = await readSurface(runtime);
  const base = surface.connections;
  const github = base.connections.find((c) => c.providerId === 'github');
  assert.equal(github.status, 'Connected');
  assert.ok(github.credentialExpiresAt && Date.parse(github.credentialExpiresAt) > Date.now());

  const variants = [
    { name: 'revoked flag', mutate: (r) => { r.revoked = true; }, state: 'expired', canonical: 'revoked', label: 'Access Revoked', reason: 'credential_revoked' },
    { name: 'revokedAt marker', mutate: (r) => { r.revokedAt = AT; }, state: 'expired', canonical: 'revoked', label: 'Access Revoked', reason: 'credential_revoked' },
    { name: 'revoked credentialState', mutate: (r) => { r.credentialState = 'revoked'; }, state: 'expired', canonical: 'revoked', label: 'Access Revoked', reason: 'credential_revoked' },
    { name: 'revoked errorCode', mutate: (r) => { r.errorCode = 'credential_revoked'; }, state: 'expired', canonical: 'revoked', label: 'Access Revoked', reason: 'credential_revoked' },
    { name: 'revoked status', mutate: (r) => { r.status = 'Access revoked'; }, state: 'expired', canonical: 'revoked', label: 'Access Revoked', reason: 'credential_revoked' },
    { name: 'needsReconnect true', mutate: (r) => { r.needsReconnect = true; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'reconnect_required' },
    { name: 'reauth status', mutate: (r) => { r.status = 'Reauthentication required'; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'reconnect_required' },
    { name: 'credentialState missing', mutate: (r) => { r.credentialState = 'missing'; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'credential_state_missing' },
    { name: 'credentialState removed', mutate: (r) => { r.credentialState = 'removed'; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'credential_state_removed' },
    { name: 'credentialPresent false', mutate: (r) => { r.credentialPresent = false; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'credential_missing' },
    { name: 'errorCode invalid_grant', mutate: (r) => { r.errorCode = 'invalid_grant'; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'credential_error_invalid_grant' },
    { name: 'errorCode refresh_failed', mutate: (r) => { r.errorCode = 'refresh_failed'; }, state: 'expired', canonical: 'reauth_required', label: 'Reauthentication Required', reason: 'credential_error_refresh_failed' },
    { name: 'credentialState expired', mutate: (r) => { r.credentialState = 'expired'; }, state: 'expired', canonical: 'expired', label: 'Authentication Expired', reason: 'credential_state_expired' },
    { name: 'errorCode token_expired', mutate: (r) => { r.errorCode = 'token_expired'; }, state: 'expired', canonical: 'expired', label: 'Authentication Expired', reason: 'credential_error_token_expired' },
    { name: 'status Token Expired', mutate: (r) => { r.status = 'Token Expired'; }, state: 'expired', canonical: 'expired', label: 'Authentication Expired', reason: 'connection_status_expired' },
    { name: 'past credentialExpiresAt', mutate: (r) => { r.credentialExpiresAt = PAST; }, state: 'expired', canonical: 'expired', label: 'Authentication Expired', reason: 'credential_expired' },
    { name: 'missing expiry', mutate: (r) => { r.credentialExpiresAt = null; r.expiresAt = undefined; r.expiresIn = undefined; r.credentials = undefined; }, state: 'unknown', canonical: 'unknown', label: 'Unknown', reason: 'credential_expiry_missing' },
    { name: 'invalid expiry', mutate: (r) => { r.credentialExpiresAt = 'not-a-date'; }, state: 'unknown', canonical: 'unknown', label: 'Unknown', reason: 'credential_expiry_invalid' },
    { name: 'unrecognised status', mutate: (r) => { r.status = 'Something else'; }, state: 'unknown', canonical: 'unknown', label: 'Unknown', reason: 'connection_status_unrecognized' },
    { name: 'missing status', mutate: (r) => { r.status = undefined; }, state: 'unknown', canonical: 'unknown', label: 'Unknown', reason: 'connection_status_missing' },
    { name: 'identity unverified', mutate: (r) => { r.identityVerified = false; r.identityVerifiedAt = null; }, state: 'connected', canonical: 'available', label: 'Available', reason: 'identity_not_verified' },
    { name: 'limited status', mutate: (r) => { r.status = 'Connected · Limited'; }, state: 'limited', canonical: 'limited', label: 'Limited Access', reason: 'limited_grant' },
    { name: 'configuration required status', mutate: (r) => { r.status = 'Configuration required'; }, state: 'configuration-required', canonical: 'config_required', label: 'Configuration Required', reason: 'connection_status_configuration_required' },
    { name: 'unavailable status', mutate: (r) => { r.status = 'Unavailable'; }, state: 'unavailable', canonical: 'unavailable', label: 'Unavailable', reason: 'connection_status_unavailable' },
  ];

  const now = new Date(Date.now() + 60_000).toISOString();
  for (const variant of variants) {
    const connections = structuredClone(base);
    variant.mutate(connections.connections.find((c) => c.providerId === 'github'));
    const ui = createUiHarness({ ...surface, connections }, { workspaceId: surface.workspaceId });
    const model = await ui.openHealthCenter();
    const uiRow = model.rows.find((r) => r.id === 'github');
    assert.equal(uiRow.state, variant.state, `${variant.name}: row state`);
    assert.equal(uiRow.connectionState.state, variant.canonical, `${variant.name}: canonical state exposed`);
    assert.equal(uiRow.connectionState.label, variant.label, `${variant.name}: honest canonical label`);
    assert.equal(uiRow.connectionState.reason, variant.reason, `${variant.name}: canonical reason`);
    assert.notEqual(uiRow.state, 'verified', `${variant.name}: never Verified`);
    assert.notEqual(uiRow.stateLabel, 'Verified', `${variant.name}: never the Verified label`);
    assert.equal(uiRow.verification.live, false, `${variant.name}: never live verified`);
    assert.equal(model.liveVerifiedCount, 5, `${variant.name}: retained 5/40 live receipts`);

    // Core evaluator on the same record + explicit now says the same row state/reason.
    const report = buildReport(surface, { now, connections });
    const coreRow = report.rows.find((r) => r.id === 'github');
    assert.equal(uiRow.state, coreRow.state, `${variant.name}: client matches evaluator row state`);
    assert.equal(uiRow.connectionState.state, coreRow.connectionState.state, `${variant.name}: client matches evaluator connectionState`);
    assert.equal(uiRow.connectionState.reason, coreRow.reason, `${variant.name}: client matches evaluator reason`);
    assert.equal(coreRow.liveVerification.verified, false, `${variant.name}: core never treats it as live verified`);
    assert.equal(report.summary.liveVerifiedCount, 5, `${variant.name}: core count stays 5/40`);

    if (variant.canonical === 'revoked' || variant.canonical === 'reauth_required') {
      assert.ok(ui.hostHtml().includes(`data-plugin-health-canonical-label="${variant.label}"`), `${variant.name}: precise canonical label rendered`);
    }
    assert.ok(ui.hostHtml().includes(`data-plugin-health-canonical-state="${variant.canonical}"`), `${variant.name}: canonical state rendered as a data marker`);
  }
});

test('SW-424 real client VM expiry boundary with injected clock: now === expiry is expired (inclusive), one ms before is verified, and a later model build re-derives without re-fetching', async (t) => {
  const ctx = bootRuntime();
  t.after(() => ctx.close());
  const runtime = ctx.runtime;
  await connectViaRealRoutes(runtime, 'github');
  const surface = await readSurface(runtime);
  const connections = structuredClone(surface.connections);
  const record = connections.connections.find((c) => c.providerId === 'github');
  const boundary = Date.parse(record.credentialExpiresAt);
  assert.ok(Number.isFinite(boundary));
  const clock = { now: boundary };
  const ui = createUiHarness({ ...surface, connections }, { workspaceId: surface.workspaceId, clock });

  let model = await ui.openHealthCenter();
  let row = model.rows.find((r) => r.id === 'github');
  assert.equal(row.state, 'expired', 'now === expiry is expired (inclusive canonical boundary)');
  assert.equal(row.connectionState.state, 'expired');
  assert.equal(row.connectionState.reason, 'credential_expired');
  assert.equal(row.connectionState.expiryStatus, 'expired');

  clock.now = boundary - 1;
  model = ui.api.getModel();
  row = model.rows.find((r) => r.id === 'github');
  assert.equal(row.state, 'verified', 'one ms before expiry is still verified');
  assert.equal(row.connectionState.expiryStatus, 'valid');
  assert.equal(row.connectionState.expiresAt, new Date(boundary).toISOString());

  clock.now = boundary + 1;
  model = ui.api.getModel();
  row = model.rows.find((r) => r.id === 'github');
  assert.equal(row.state, 'expired', 'one ms after expiry is expired again');
  assert.equal(row.connectionState.expiryStatus, 'expired');

  const callsAfterLoad = ui.calls.length;
  model = ui.api.getModel();
  assert.equal(ui.calls.length, callsAfterLoad, 're-derivation reads the clock but makes no new request');
  assert.equal(model.liveVerifiedCount, 5, 'the clock boundary never affects the 5/40 catalog live receipts');
});

test('SW-424 client source: the canonical mirror is present, the browser bundle adds no unserved import, and verified is gated on the canonical derivation', () => {
  assert.ok(UI_SOURCE.includes('// >>> pluginHealth canonical connection-state mirror'), 'mirror markers present');
  assert.ok(UI_SOURCE.includes('pluginHealthCsDerive(chosen, { now: pluginHealthNowMs() })'), 'derivePluginHealthRow uses the canonical derivation with an explicit now');
  assert.equal(UI_SOURCE.includes("from './pluginConnectionState.js'"), false, 'no unserved module import (browser only receives the explicit /v3 assets)');
  assert.equal(UI_SOURCE.includes('pluginHealthCsDerive(null'), false, 'provider-only rows use the equivalent provider branches');
  // The old incomplete expiry check is only a thin compatibility wrapper now.
  const wrapper = UI_SOURCE.slice(UI_SOURCE.indexOf('function pluginHealthConnectionExpired(connection) {'));
  assert.ok(wrapper.slice(0, 500).includes('pluginHealthCsDerive(connection'), 'old helper delegates to the canonical derivation');
  assert.equal(wrapper.slice(0, 500).includes("errorCode === 'refresh_failed'"), false, 'old duplicated marker check is gone');
});
