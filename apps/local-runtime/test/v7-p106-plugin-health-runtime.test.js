// SW-382 / P1-06 / R05 — INDEPENDENT plugin health runtime validation.
//
// Scope: validation only. This file, its handoff doc and its evidence JSON are
// the ONLY new files; no source, route, UI, migration or existing test is edited.
// SW-399 update: the F1 assertion block alone was flipped to expect the fix in
// packages/shall-plugins/src/connection-lifecycle.js (SW-382-F1 is now fixed).
// SW-424 update: the F2 assertion block alone was flipped to expect the fix in
// apps/local-runtime/src/v3-client.js (SW-382-F2 is now fixed).
//
// It boots its own temp runtime with a temp SQLite DB, a temp dataDir and a
// loopback IdP (signed-in owner + signed-in non-owner), then reads the REAL
// plugin/health routes through app.request():
//   GET /api/v1/plugins/catalog
//   GET /api/v1/plugins/adapters/status   (real local probes, owner-only)
//   GET /api/v1/plugins/connections       (per-principal connections)
//   GET /api/v1/plugins                   (installed registry, owner-only)
// It feeds those REAL payloads into the pure `evaluatePluginHealth` core and
// into the real v3-client.js Health Center block (Node VM, network boundary
// mocked from the same payloads).
//
// Connection lifecycle states use the EXISTING injected-flow/verify hook seam:
// public clientId + redirectUri on 127.0.0.1, synthetic fixture identities and
// tokens, a memory vault. No vendor host is contacted; no real credential is
// used. The only network is the loopback IdP and local loopback probes.
//
// A global fetch recorder wraps all application fetch calls: every observed
// URL must be loopback and the read-only query phase must be GET-only.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createApp } from '../src/app.js';
import * as routeModel from '../src/experienceRoute.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';
import { toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import { LOCAL_IDS, createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS, configureProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import { createCredentialVault, createMemoryCredentialStore, credentialStoreKey } from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { evaluatePluginHealth, liveReceiptsFromCatalogSnapshot, redactSecrets } from '../../../packages/shall-product/src/pluginHealth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const UI_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const APP_SOURCE = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

const OAUTH_IDS = ['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail', 'google-drive', 'onedrive'];
const LIVE_IDS = ['docker', 'git', 'playwright', 'sqlite', 'ollama'];
const LOCAL_ID_SET = new Set(LOCAL_IDS);
const STATE_IDS = ['available', 'enabled', 'connected', 'verified', 'limited', 'expired', 'configuration-required', 'unavailable', 'unknown'];

// ---------------------------------------------------------------------------
// Ambient env: deterministic auth/plugin test env for this process only.
// ---------------------------------------------------------------------------
const ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_TEST_ONLY_IDP',
  'SHALL_PLUGIN_CONNECTION_FLOWS', 'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER', 'SHALL_PLUGIN_CONNECTION_TEST_DATA',
  'SHALL_PLUGIN_APPROVED_ROOTS', 'SHALL_PLUGIN_APPROVED_CONTEXTS', 'SHALL_PLUGIN_APPROVED_ORIGINS',
  'SHALL_OWNER_EMAIL', 'SHALL_OWNER_NAME', 'SHALL_V7_BOUNDARY_FACADE', 'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_EXECUTION_POLICY', 'SHALL_SCHEDULE_EXECUTOR', 'SHALL_NIGHT_SHIFT_EXECUTOR',
];
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
for (const key of ENV_KEYS) delete process.env[key];

const AUTH_CLIENT_ID = '1234567890-w382p106.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w382-p106-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43182/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w382-p106-owner', email: 'w382-p106-owner@example.invalid',
  email_verified: true, name: 'W382 P106 Owner',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w382-p106-second', email: 'w382-p106-second@example.invalid',
  email_verified: true, name: 'W382 P106 Second',
});
const FIXTURE_BASE = 'http://127.0.0.1:43189';
const FLOW_IDS = ['github', 'gitlab', 'gmail', 'google-drive'];

let idp = null;
const TEMP_DIRS = [];

// Global fetch recorder — catches every application fetch (auth exchange,
// Ollama loopback probe, anything else). Non-loopback is recorded as a finding.
const fetchCalls = [];
let fetchPhase = 'setup';
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  let url = '';
  try { url = typeof input === 'string' ? input : (input && (input.url || String(input))) || String(input); } catch { /* ignore */ }
  let method = 'GET';
  try { method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase(); } catch { /* ignore */ }
  fetchCalls.push({ url, method, phase: fetchPhase });
  return realFetch(input, init);
};
function isLoopbackUrl(value) {
  try {
    const h = new URL(value).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch { return false; }
}
function nonLoopbackCalls() { return fetchCalls.filter((c) => !isLoopbackUrl(c.url)); }

before(async () => {
  const prev = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    idp = await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, redirectUri: AUTH_REDIRECT_URI, clientSecret: AUTH_CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
    });
  } finally {
    if (prev === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = prev;
  }
  Object.assign(process.env, {
    SHALL_GOOGLE_CLIENT_ID: AUTH_CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: AUTH_CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  });
});

after(async () => {
  try { await idp?.close(); } catch { /* best effort */ }
  for (const dir of TEMP_DIRS) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
  for (const key of ENV_KEYS) {
    if (savedEnv.get(key) === undefined) delete process.env[key]; else process.env[key] = savedEnv.get(key);
  }
  globalThis.fetch = realFetch;
  if (process.env.SHALL_W382_P106_WRITE_EVIDENCE === '1') {
    EVIDENCE.generatedAt = new Date().toISOString();
    writeFileSync(new URL('../../../reports/evidence/v7-p106-plugin-health-runtime-2026-12-23.json', import.meta.url), JSON.stringify(EVIDENCE, null, 2) + '\n');
  }
});

// ---------------------------------------------------------------------------
// Evidence collector (written only on the opt-in run).
// ---------------------------------------------------------------------------
const EVIDENCE = {
  schema: 'shall.evidence.v1',
  id: 'v7-p106-plugin-health-runtime-2026-12-23',
  kind: 'v7-p106-plugin-health-runtime-independent-validation',
  workstream: 'V10 P1-06 — independent plugin health runtime validation (SW-382 / P1-06 / R05)',
  task: 'SW-382/P1-06/R05',
  worker: 'w382-plugin-validation',
  branch: 'swarm/v7-p106-plugin-health-validation',
  baseCommit: '6f5ae0a6a5f4e7e3a691b3539aa49ab7ec09b813',
  worktree: '.worktrees/worker-382-plugin-validation',
  sourceEditsByValidation: 0,
  evidenceLabel: 'INDEPENDENT_FIXTURE_TESTED — real temp runtime routes + pure evaluator + real client VM; OPEN discrepancy findings recorded',
  scopeFiles: [
    'apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js',
    'docs/implementation/workstreams/v7-p106-plugin-health-runtime.md',
    'reports/evidence/v7-p106-plugin-health-runtime-2026-12-23.json',
  ],
  readOnlyReviewed: [
    'packages/shall-product/src/pluginHealth.js',
    'packages/shall-product/test/pluginHealth.test.js',
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/src/v3-client.js',
    'apps/local-runtime/src/pluginDiscover.js',
    'apps/local-runtime/test/v7-p106-plugin-health.test.js',
    'apps/local-runtime/test/v7-p106-plugin-health-live-e2e.test.js',
    'apps/local-runtime/test/v65-plugin-connection-api.test.js',
    'apps/local-runtime/test/v65-provider-persist.test.js',
    'packages/shall-plugins/src/catalog.js',
    'packages/shall-plugins/src/adapters.js',
    'packages/shall-plugins/src/local-adapters.js',
    'packages/shall-plugins/src/connection-lifecycle.js',
    'packages/shall-plugins/src/connection-store.js',
    'packages/shall-plugins/src/secure-store-contract.js',
    'packages/shall-plugins/src/index.js',
    'docs/implementation/workstreams/v7-p106-plugin-health.md',
    'docs/implementation/workstreams/v10-p106-plugin-health-core.md',
    'docs/implementation/workstreams/v10-r03-runtime-isolation.md',
  ],
  method: {
    tempRuntime: true,
    tempSqlite: 'mkdtemp under tmpdir + runtime.sqlite (real createApp migrations)',
    tempDataDir: true,
    loopbackIdp: 'startLoopbackTestIdentityProvider on 127.0.0.1, owner + synthetic second org/user non-owner, real Google start/authorize/callback session cookie',
    connectionFixtures: 'existing createApp pluginConnectionFlows/pluginConnectionVerify/pluginConnectionVaultFactory seams; public clientId+redirectUri, synthetic identities/tokens, memory vault; real POST begin + GET callback routes; no vendor host contacted',
    network: 'only loopback IdP + local Ollama loopback probe (global fetch recorder asserts every observed URL is loopback and read-only phase is GET-only); HTTP routes via in-process app.request()',
    realVendorCredentials: 0,
    realVendorNetworkCalls: 0,
    pluginActionsInvoked: 0,
    ui: 'real v3-client.js source in Node VM; only DOM/network boundary mocked from the same real runtime payloads',
  },
  observations: {},
  findings: [],
  gaps: [
    {
      id: 'SW-382-G1', severity: 'gap (known, w361)',
      summary: 'Plugin registry/config is instance-global (plugins table has no tenant/owner column) and owner-only; non-owner receives 403 authz/route-not-wired for registry/get/config/adapters-status; plugin events are account-scoped and show the non-owner zero owner rows; Health Center local rows are Unknown for a non-owner.',
    },
    {
      id: 'SW-382-G2', severity: 'gap (wiring/live-count)',
      summary: 'Wired in SW-521: the owner-only GET /api/v1/plugins/health route now serves the aggregate report through the v7PluginHealthWiring helper (app.js itself still does not import evaluatePluginHealth). The 5/40 live-verified count is the catalog snapshot asOf 2026-12-21 mapped through liveReceiptsFromCatalogSnapshot; it is not a fresh live plugin measurement. Installed plugin count in the fresh temp runtime is 0.',
    },
    {
      id: 'SW-382-G3', severity: 'gap (live coverage)',
      summary: 'This validation invoked no plugin action (read-only GET routes only). Only the prior w282 live E2E re-ran one real Git status action; the other 4 live-verified adapters (docker, ollama, playwright, sqlite) rely on the catalog snapshot; the 35 configuration-required rows stay configuration-required. No runtime operation-history source exists (operations source = missing).',
    },
  ],
  limits: [
    'Validation-only: no source, route, UI, migration or existing test was edited; findings F1/F2 remain OPEN.',
    'Synthetic fixtures only: temp SQLite/dataDir, loopback IdP, injected OAuth verify hooks with synthetic identities/tokens, memory vault. No vendor credential or vendor network was used.',
    'The fetch recorder proves no non-loopback application fetch was observed; it is not a kernel-level network sandbox. HTTP routes were exercised via in-process app.request().',
    'The v3-client Health Center was run as the real source in a Node VM with mocked DOM/fetch, not in a real browser; no screenshot or layout evidence is claimed here.',
    'Local adapter health outcomes depend on the machine at run time (this run: 5 available, 34 configuration-required, 1 unavailable by independent payload derivation).',
    'Credential expiry was exercised by a runtime record with credentials.expiresIn:0 (already past at creation) and by deleting the injected memory-vault credential + restart; no real time wait or vendor refresh was run.',
    'The revoked markers in F2 were applied to cloned real-shape connection records; the current runtime lifecycle does not emit credentialState=revoked/credential_revoked/revoked:true itself.',
    'Non-owner coverage is one org_owner of its own synthetic tenant; the full w361 matrix and lower roles were not repeated.',
    'Only the listed API/audit surfaces were checked (connections API/status, plugin-connections.json, plugin_events, audit_events SQLite rows, health report); no general log-sink or Keychain review.',
  ],
  verification: {
    focusedRun: {
      command: 'node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js',
      tests: 12, pass: 12, fail: 0, skipped: 0, exitCode: 0,
      note: 'latest evidence-writing run; also passed repeatedly earlier (15-23 s, one loaded ~90 s run)',
    },
    fullSuite: {
      command: 'npm test',
      workspaces: 26, tests: 3787, pass: 3728, fail: 0, skipped: 59, exitCode: 0,
      note: 'canonical root npm test (npm test --workspaces --if-present); includes this file: 12 tests, 12 pass, 0 skip',
    },
    fullSuiteAttemptsBeforeGreen: [
      { command: 'node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js', tests: 3774, pass: 3714, fail: 1, skipped: 59, exitCode: 1, failure: 'unrelated pre-existing v64-owner-migration.test.js ECONNRESET; it passed 14/14 in isolation' },
      { command: 'node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js', tests: 3774, pass: 3712, fail: 3, skipped: 59, exitCode: 1, failure: 'three of this file\'s tests hit a loopback IdP socket reset under load; added an authorize retry and focused run passes' },
      { command: 'node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js', tests: 3774, pass: 3714, fail: 1, skipped: 59, exitCode: 1, failure: 'unrelated v63-runtime-profile.test.js duplicate-start pid assertion; it passed 3/3 in isolation' },
    ],
    secretScan: {
      command: 'node scripts/secret-scan.mjs', result: 'passed: 1661 tracked text files, 0 findings (current tree only)', exitCode: 0,
    },
    scopeCheck: {
      insertedExistingFiles: 0,
      newFiles: [
        'apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js',
        'docs/implementation/workstreams/v7-p106-plugin-health-runtime.md',
        'reports/evidence/v7-p106-plugin-health-runtime-2026-12-23.json',
      ],
      gitDiffEmpty: true,
    },
  },
};

// ---------------------------------------------------------------------------
// Runtime harness helpers
// ---------------------------------------------------------------------------
function newTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const abs = resolve(dir);
  assert.ok(!abs.startsWith(resolve(ROOT) + '/'), 'temp dir must be outside the repo');
  assert.ok(abs.startsWith(resolve(tmpdir())), 'temp dir must be under tmpdir');
  TEMP_DIRS.push(dir);
  return dir;
}

function bootRuntime(options = {}) {
  const dir = newTempDir('shall-w382-p106-');
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const base = {
    dbPath: join(dir, 'runtime.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp,
    pluginHealthTimeoutMs: 2000, pluginHealthCacheTtlMs: 0,
  };
  const runtime = createApp({ ...base, ...options });
  return {
    dir, dataDir, runtime, options, base,
    restart(extra = {}) { return createApp({ ...base, ...options, ...extra }); },
  };
}

const setCookieInfo = (response, name) => {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
};

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  // A loopback keep-alive socket can be reset under full-suite load; retry the
  // stateless authorize GET a few times (the IdP mints a fresh code per call).
  let response = null;
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try { response = await realFetch(url, { redirect: 'manual' }); lastError = null; break; }
    catch (error) { lastError = error; await new Promise((r) => setTimeout(r, 50 + attempt * 100)); }
  }
  if (lastError) throw lastError;
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w382-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: AUTH_ISSUER, subject,
    idempotencyKey: key ?? `w382-link-${subject}`,
  });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w382-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const ownerRow = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const second = { orgId: 'o_w382_p106_second', userId: 'u_w382_p106_second_owner', workspaceId: 'w_w382_p106_second' };
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(second.orgId, ownerRow.tenant_id, 'W382 P106 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(second.userId, ownerRow.tenant_id, 'w382-p106-second@example.invalid', 'W382 P106 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(second.orgId, second.userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(second.workspaceId, second.orgId, 'W382 P106 Second Workspace');
  return second;
}

async function prepareAccounts(ctx) {
  await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub, key: 'w382-p106-link-owner' });
  const second = createSecondAccount(ctx.runtime);
  await linkIdentity(ctx.runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w382-p106-link-second' });
  // bootstrapOwner() only returns workspaceId on first creation; keep the
  // server-issued owner workspace id across a restart in this validation.
  ctx.workspaceId = ctx.runtime.bootstrap.workspaceId;
  ctx.ownerId = ctx.runtime.bootstrap.owner.id;
  return second;
}

async function req(app, method, path, { cookie, body } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const absolute = /^https?:\/\//.test(path) ? path : `http://localhost${path}`;
  const res = await app.request(absolute, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

function assertNoStore(res, label) {
  assert.equal(res.headers.get('cache-control'), 'no-store', `${label} must be no-store`);
}

// ---------------------------------------------------------------------------
// Payload / evaluator helpers
// ---------------------------------------------------------------------------
async function readOwnerSurface(ctx, cookie) {
  const ws = ctx.workspaceId || ctx.runtime.bootstrap.workspaceId;
  const catalog = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/catalog', { cookie });
  const health = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/adapters/status', { cookie });
  const connections = await req(ctx.runtime.app, 'GET', `/api/v1/plugins/connections?includeDisconnected=1&workspaceId=${encodeURIComponent(ws)}`, { cookie });
  const installed = await req(ctx.runtime.app, 'GET', '/api/v1/plugins', { cookie });
  assert.equal(catalog.status, 200, `catalog: ${catalog.text.slice(0, 200)}`);
  assert.equal(health.status, 200, `adapters/status: ${health.text.slice(0, 200)}`);
  assert.equal(connections.status, 200, `connections: ${connections.text.slice(0, 200)}`);
  assert.equal(installed.status, 200, `installed: ${installed.text.slice(0, 200)}`);
  assertNoStore(catalog, 'catalog');
  assertNoStore(health, 'adapters/status');
  assertNoStore(connections, 'connections');
  assert.equal(Array.isArray(installed.json.plugins), true, 'installed payload has plugins[]');
  return {
    workspaceId: ws,
    catalog: catalog.json, health: health.json, connections: connections.json, installed: installed.json,
    responses: { catalog, health, connections, installed },
  };
}

function implementationRecords(catalogEntries) {
  const providerIds = new Set(Object.keys(PROVIDER_FLOW_CONFIGS));
  const records = {};
  for (const entry of catalogEntries) {
    records[entry.id] = {
      kind: LOCAL_ID_SET.has(entry.id) ? 'local-adapter'
        : (providerIds.has(entry.id) ? 'oauth-flow' : 'credential-gated'),
    };
  }
  return records;
}

function receiptsFor(catalogEntries) {
  return liveReceiptsFromCatalogSnapshot(catalogEntries);
}

function buildReport(surface, { now = new Date().toISOString(), liveEvidence, connections, health, installed } = {}) {
  const catalog = surface.catalog.entries;
  return evaluatePluginHealth({
    catalog,
    now,
    health: health ?? surface.health,
    installed: installed ?? surface.installed,
    connections: connections ?? surface.connections,
    implementation: { records: implementationRecords(catalog) },
    liveEvidence: liveEvidence ?? { receipts: receiptsFor(catalog) },
  });
}

const RECONNECT_CODES = new Set([
  'credential_expired', 'credential_missing', 'reconnect_required', 'refresh_failed',
  'token_expired', 'invalid_grant', 'credential_revoked', 'unauthorized',
]);

/**
 * Independent expected-state derivation from the REAL payloads (does not call
 * the evaluator). Mirrors the canonical precedence for the facts these runtime
 * payloads actually carry and throws (returns 'unexplained') on unhandled data.
 */
function expectedState(entry, surface, nowIso) {
  const id = entry.id;
  if (LOCAL_ID_SET.has(id)) {
    const record = surface.health.records?.[id];
    if (!record) return 'unknown';
    const h = record.health;
    if (!h || typeof h.ok !== 'boolean') return 'unknown';
    if (h.ok === false) {
      const code = String(h.error?.code ?? '').toLowerCase();
      return code === 'configuration_required' ? 'configuration-required' : 'unavailable';
    }
    return record.enabled === true ? 'enabled' : 'available';
  }
  const rows = (surface.connections.connections ?? []).filter((c) => c && c.providerId === id && c.status !== 'Disconnected');
  if (rows.length) {
    const c = rows.find((r) => r.isDefault === true) || rows.find((r) => r.status === 'Connected') || rows[0];
    const cs = String(c.credentialState ?? '').toLowerCase();
    const code = String(c.errorCode ?? '').toLowerCase();
    const expiresAt = c.credentialExpiresAt ?? c.expiresAt;
    if (c.needsReconnect === true || c.revoked === true || cs === 'revoked' || ['expired', 'missing', 'removed'].includes(cs)
      || RECONNECT_CODES.has(code) || c.credentialPresent === false
      || (expiresAt && Date.parse(expiresAt) <= Date.parse(nowIso))) return 'expired';
    if ((c.missingScopes || []).length > 0 || String(c.status ?? '') === 'Connected · Limited') return 'limited';
    if (c.status === 'Connected') return c.identityVerified === true ? 'verified' : 'connected';
    return 'unexplained';
  }
  const provider = (surface.connections.providers ?? []).find((p) => p && p.providerId === id);
  if (provider) return provider.configured === true ? 'available' : (provider.configured === false ? 'configuration-required' : 'unexplained');
  const vs = entry.verification?.state;
  if (vs === 'configuration-required') return 'configuration-required';
  if (['blocked', 'missing', 'implemented-simulated'].includes(vs)) return 'unavailable';
  if (vs === 'live-verified') return 'unknown';
  return 'unexplained';
}

function expectedStateCounts(catalogEntries, surface, nowIso) {
  const counts = Object.fromEntries(STATE_IDS.map((id) => [id, 0]));
  for (const entry of catalogEntries) counts[expectedState(entry, surface, nowIso)] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// Connection fixtures through the EXISTING injected flow/verify hook seam.
// No vendor host is contacted: the callback route is exercised in-process with
// the state issued by the real begin route, and the injected verify hook
// returns synthetic (clearly test-only) identities/tokens.
// ---------------------------------------------------------------------------
function memoryVault() {
  const store = createMemoryCredentialStore();
  return { store, factory: () => createCredentialVault({ store }) };
}

function fixtureFlows() {
  return FLOW_IDS.map((id) => configureProviderFlow(PROVIDER_FLOW_CONFIGS[id], {
    clientId: `w382-p106-public-client-${id}`,
    redirectUri: `${FIXTURE_BASE}/api/v1/plugins/connections/${id}/callback`,
  }));
}

function fixtureVerify() {
  return {
    github: async ({ flow }) => ({
      identity: { subject: 'w382-p106-github-subject', displayName: 'W382 P106 GitHub Owner', username: 'w382-p106-github' },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: 'w382-fixture-github-access-token', refreshToken: 'w382-fixture-github-refresh-token' },
      expiresIn: 3600,
    }),
    gitlab: async ({ flow }) => ({
      identity: { subject: 'w382-p106-gitlab-subject', displayName: 'W382 P106 GitLab Limited', username: 'w382-p106-gitlab' },
      grantedScopes: [...flow.scopes.required],
      credentials: { accessToken: 'w382-fixture-gitlab-access-token' },
      expiresIn: 3600,
    }),
    gmail: async ({ flow }) => ({
      identity: { subject: 'w382-p106-gmail-subject', displayName: 'W382 P106 Gmail Account', username: 'w382-p106-gmail' },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: 'w382-fixture-gmail-access-token' },
      expiresIn: 3600,
    }),
  };
}

function connectionRuntimeOptions(vault, extra = {}) {
  return {
    pluginConnectionFlows: fixtureFlows(),
    pluginConnectionVerify: fixtureVerify(),
    pluginConnectionVaultFactory: vault.factory,
    ...extra,
  };
}

async function completeFixtureConnection(ctx, cookie, provider) {
  const ws = ctx.workspaceId || ctx.runtime.bootstrap.workspaceId;
  const began = await req(ctx.runtime.app, 'POST', `/api/v1/plugins/connections/${provider}/begin`, {
    cookie, body: { returnTarget: { windowId: 'w382-p106-window' }, workspaceId: ws },
  });
  assert.equal(began.status, 200, `begin ${provider}: ${began.text.slice(0, 300)}`);
  assert.equal(began.json.ok, true, `begin ${provider} ok`);
  assertNoStore(began, `begin ${provider}`);
  const state = new URL(began.json.authorizationUrl).searchParams.get('state');
  assert.ok(state, `begin ${provider} returned an authorizationUrl state`);
  const callback = await req(ctx.runtime.app, 'GET',
    `${FIXTURE_BASE}/api/v1/plugins/connections/${provider}/callback?code=w382-fixture-code&state=${encodeURIComponent(state)}`,
    { cookie });
  assert.equal(callback.status, 200, `callback ${provider}: ${callback.text.slice(0, 300)}`);
  assert.equal(callback.json.ok, true, `callback ${provider} ok`);
  assertNoStore(callback, `callback ${provider}`);
  return callback.json;
}

async function readConnectionPayload(ctx, cookie, workspaceId = (ctx.workspaceId || ctx.runtime.bootstrap.workspaceId)) {
  return req(ctx.runtime.app, 'GET',
    `/api/v1/plugins/connections?includeDisconnected=1&workspaceId=${encodeURIComponent(workspaceId)}`, { cookie });
}

// ---------------------------------------------------------------------------
// Real v3-client.js Node VM harness (the SAME client source the browser ships)
// with ONLY the network boundary mocked from the real runtime payloads.
// ---------------------------------------------------------------------------
const tick = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };

function createUiHarness(payloads, { workspaceId, isInstanceOwner = true } = {}) {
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
  api.state.workspaces = [{ id: workspaceId, name: 'W382 P106', isDefault: true, status: 'active' }];
  api.state.projects = [];
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  api.state.auth.phase = 'signed_in';
  api.state.auth.user = { name: 'W382 P106 Owner', email: OWNER_USER.email, isInstanceOwner, userId: 'w382-owner' };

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

// ===========================================================================
// 1. Auth boundary — signed-out 401; non-owner 403 on owner-only plugin
//    sources; catalog is shared; connections are principal+workspace scoped.
// ===========================================================================
test('SW-382/P1-06 auth boundary: signed-out 401, non-owner 403 on owner-only plugin health sources, own connections allowed and owner connection not leaked', async () => {
  const vault = memoryVault();
  const ctx = bootRuntime(connectionRuntimeOptions(vault));
  try {
    const second = await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    await completeFixtureConnection(ctx, owner.cookie, 'github');
    const ownerConns = await readConnectionPayload(ctx, owner.cookie);
    assert.equal(ownerConns.status, 200);
    assert.equal(ownerConns.json.connections.length, 1, 'owner has one GitHub fixture connection');
    assert.equal(ownerConns.json.connections[0].account.displayName, 'W382 P106 GitHub Owner');

    const signedOut = [
      ['GET', '/api/v1/plugins/catalog'],
      ['GET', '/api/v1/plugins/adapters/status'],
      ['GET', '/api/v1/plugins'],
      ['GET', '/api/v1/plugins/connections'],
      ['GET', '/api/v1/plugins/connections/status'],
      ['GET', '/api/v1/plugins/github/events'],
    ];
    const signedOutObserved = [];
    for (const [method, path] of signedOut) {
      const res = await req(ctx.runtime.app, method, path);
      signedOutObserved.push({ method, path, status: res.status, code: res.json?.code ?? null });
      assert.equal(res.status, 401, `signed-out ${method} ${path}: ${res.text.slice(0, 200)}`);
      assert.equal(res.json?.code, 'auth/not-signed-in');
    }

    const nonOwner = await signIn(ctx.runtime.app, { params: { test_user: '1' } });
    const nonOwnerRows = [];
    const expectDenied = async (method, path, body) => {
      const res = await req(ctx.runtime.app, method, path, { cookie: nonOwner.cookie, body });
      nonOwnerRows.push({ method, path, status: res.status, code: res.json?.code ?? null });
      assert.equal(res.status, 403, `non-owner ${method} ${path}: ${res.text.slice(0, 200)}`);
      assert.match(String(res.json?.code), /^authz\//, `non-owner denial carries an authz code: ${res.json?.code}`);
      return res;
    };
    await expectDenied('GET', '/api/v1/plugins/adapters/status');
    await expectDenied('GET', '/api/v1/plugins');
    await expectDenied('GET', '/api/v1/plugins/github');
    await expectDenied('PATCH', '/api/v1/plugins/github/config', { config: { w382: 'nonowner-write' } });

    // Account-scoped plugin events are admitted to any signed-in principal, but
    // only its OWN rows: the non-owner sees none of the owner's events.
    const nonOwnerEvents = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/github/events', { cookie: nonOwner.cookie });
    assert.equal(nonOwnerEvents.status, 200, 'plugin events are account-scoped, admitted to non-owner');
    assert.deepEqual(nonOwnerEvents.json.events, [], 'non-owner never sees the owner plugin events');
    nonOwnerRows.push({ method: 'GET', path: '/api/v1/plugins/github/events', status: nonOwnerEvents.status, code: null, scope: 'allowed-account-scoped' });

    // Catalog metadata is static and shared with any signed-in principal.
    const nonOwnerCatalog = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/catalog', { cookie: nonOwner.cookie });
    assert.equal(nonOwnerCatalog.status, 200);
    assert.equal(nonOwnerCatalog.json.count, 40);
    assert.equal(nonOwnerCatalog.json.entries.length, 40);

    // Non-owner connections are scoped to their own workspace + userKey only.
    const ownConns = await readConnectionPayload(ctx, nonOwner.cookie, second.workspaceId);
    nonOwnerRows.push({ method: 'GET', path: '/api/v1/plugins/connections?workspaceId=<own>', status: ownConns.status, code: ownConns.json?.code ?? null });
    assert.equal(ownConns.status, 200, ownConns.text.slice(0, 200));
    assert.equal(ownConns.json.scope.userKey, second.userId);
    assert.equal(ownConns.json.scope.workspaceId, second.workspaceId);
    assert.deepEqual(ownConns.json.connections, [], 'non-owner does not see the owner GitHub connection');
    assert.equal(ownConns.text.includes('W382 P106 GitHub Owner'), false, 'owner account label never leaks to non-owner');

    // Cross-workspace reads are refused (owner is not a wildcard).
    const crossToSecond = await readConnectionPayload(ctx, owner.cookie, second.workspaceId);
    assert.equal(crossToSecond.status, 404, `owner -> second workspace: ${crossToSecond.text.slice(0, 200)}`);
    assert.match(String(crossToSecond.json?.code), /^authz\//);
    const crossToOwner = await readConnectionPayload(ctx, nonOwner.cookie, ctx.workspaceId);
    assert.equal(crossToOwner.status, 404, `non-owner -> owner workspace: ${crossToOwner.text.slice(0, 200)}`);
    assert.match(String(crossToOwner.json?.code), /^authz\//);

    EVIDENCE.observations.auth = {
      signedOut: signedOutObserved,
      nonOwner: nonOwnerRows,
      nonOwnerCatalog: { status: nonOwnerCatalog.status, count: nonOwnerCatalog.json.count },
      nonOwnerEvents: { status: nonOwnerEvents.status, count: nonOwnerEvents.json.events.length, scope: 'account-scoped' },
      nonOwnerOwnConnections: { status: ownConns.status, scope: ownConns.json.scope, connectionCount: ownConns.json.connections.length },
      crossWorkspace: { ownerToSecond: crossToSecond.status, nonOwnerToOwner: crossToOwner.status },
      ownerConnectionsVisibleToOwner: ownerConns.json.connections.length,
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 2. Default 40-row runtime truth (owner, no connections yet).
// ===========================================================================
test('SW-382/P1-06 default runtime: 40 real catalog rows, 5/40 snapshot receipts, implementation vs live separated, actual probe-derived states, no invented Connected/Verified', async () => {
  const ctx = bootRuntime();
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const surface = await readOwnerSurface(ctx, owner.cookie);

    assert.equal(surface.catalog.count, 40);
    assert.equal(surface.catalog.entries.length, 40);
    assert.equal(surface.catalog.asOf, '2026-12-21');
    assert.equal(surface.catalog.entries.filter((e) => e.verification?.liveVerified === true).length, 5);
    assert.equal(surface.catalog.entries.filter((e) => e.verification?.state === 'configuration-required').length, 35);
    assert.deepEqual(
      surface.catalog.entries.filter((e) => e.verification?.liveVerified === true).map((e) => e.id).sort(),
      [...LIVE_IDS].sort());
    assert.equal(Object.keys(surface.health.records).length, 7, 'the 7 local adapters were probed');
    assert.deepEqual(Object.keys(surface.health.records).sort(), [...LOCAL_IDS].sort());
    assert.equal(surface.connections.connections.length, 0, 'no connection has been made');
    assert.equal(surface.connections.providers.length, 8);
    assert.equal(surface.connections.providers.every((p) => p.configured === false), true, 'all 8 placeholder OAuth flows are unconfigured');
    assert.equal(surface.installed.plugins.length, 0, 'no plugin installed yet');
    assert.equal(Array.isArray(surface.installed.plugins), true);

    const now = new Date().toISOString();
    const report = buildReport(surface, { now });
    assert.equal(report.catalogCount, 40);
    assert.equal(report.rows.length, 40);
    assert.equal(new Set(report.rows.map((r) => r.id)).size, 40);
    assert.deepEqual(report.rows.map((r) => r.id), surface.catalog.entries.map((e) => e.id), 'catalog order is preserved');

    // Receipt evidence is explicit and action-scoped (catalog snapshot only).
    const receipts = receiptsFor(surface.catalog.entries);
    assert.equal(receipts.length, 5);
    assert.deepEqual(receipts.map((r) => r.integrationId).sort(), [...LIVE_IDS].sort());
    for (const receipt of receipts) {
      assert.equal(receipt.kind, 'live');
      assert.equal(receipt.live, true);
      assert.equal(receipt.outcome, 'passed');
      assert.equal(receipt.source, 'catalog-snapshot');
      assert.ok(receipt.actionId, 'receipt is action-scoped');
      assert.ok(receipt.evidence.length > 0, 'receipt carries dated evidence text');
      assert.ok(Number.isFinite(Date.parse(receipt.verifiedAt)), 'receipt is dated');
    }
    assert.equal(report.summary.liveVerifiedCount, 5);
    assert.equal(report.summary.liveVerifiedTotal, 40);
    assert.equal(report.summary.liveVerifiedLabel, '5/40 live verified');
    assert.deepEqual([...report.summary.liveVerifiedIds].sort(), [...LIVE_IDS].sort());
    assert.equal(report.summary.acceptedLiveReceipts, 5);
    assert.deepEqual(report.summary.rejectedLiveReceipts, []);
    for (const row of report.rows) assert.equal(row.liveVerification.verified, LIVE_IDS.includes(row.id), `live verification only for the 5 receipt-backed ids: ${row.id}`);

    // Independent implementation vs live columns.
    assert.deepEqual(report.summary.implementationCounts, {
      'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
      declared: 0, 'not-implemented': 0, unknown: 0,
    });
    for (const row of report.rows) {
      const entry = surface.catalog.entries.find((e) => e.id === row.id);
      assert.equal(row.implementation.kind, LOCAL_ID_SET.has(row.id) ? 'local-adapter' : (OAUTH_IDS.includes(row.id) ? 'oauth-flow' : 'credential-gated'));
      assert.equal(row.catalogVerification.state, entry.verification.state, 'catalog snapshot claim kept separate');
      // Implementation and live verification are independent values.
      if (row.implementation.kind === 'oauth-flow') assert.equal(row.liveVerification.verified, false);
      if (row.implementation.kind === 'credential-gated') assert.equal(row.liveVerification.verified, false);
    }
    assert.equal(report.rows.find((r) => r.id === 'github').implementation.kind, 'oauth-flow');
    assert.equal(report.rows.find((r) => r.id === 'github').liveVerification.verified, false);
    assert.equal(report.rows.find((r) => r.id === 'git').implementation.kind, 'local-adapter');
    assert.equal(report.rows.find((r) => r.id === 'git').liveVerification.verified, true);

    // States derive from the REAL probe payloads (machine health can vary).
    const expected = expectedStateCounts(surface.catalog.entries, surface, now);
    assert.deepEqual(report.summary.stateCounts, expected, 'state counts equal the independent payload derivation');
    for (const id of LOCAL_IDS) {
      const row = report.rows.find((r) => r.id === id);
      const record = surface.health.records[id];
      assert.equal(row.state, expectedState(surface.catalog.entries.find((e) => e.id === id), surface, now), `${id} state derives from its real health probe`);
      if (record.health?.ok === true && record.enabled !== true) assert.equal(row.state, 'available');
      if (record.health?.ok === false && record.health?.error?.code === 'configuration_required') assert.equal(row.state, 'configuration-required');
    }
    assert.equal(report.rows.find((r) => r.id === 'github').state, 'configuration-required', 'unconfigured OAuth provider is Configuration Required, not Connected');
    assert.equal(report.rows.find((r) => r.id === 'slack').state, 'configuration-required');
    assert.equal(report.rows.find((r) => r.id === 'aws').state, 'configuration-required');
    assert.equal(report.summary.stateCounts.connected, 0, 'no connection exists yet -> no Connected state invented');
    assert.equal(report.summary.stateCounts.verified, 0, 'no connection exists yet -> no Verified state invented');
    assert.equal(report.summary.stateCounts.enabled, 0, 'no local adapter is enabled');
    assert.equal(report.summary.stateCounts.limited, 0);
    assert.equal(report.summary.stateCounts.expired, 0);
    assert.equal(report.summary.stateCounts.unknown, 0, 'all six sources needed for a state are readable for the owner');
    const total = Object.values(report.summary.stateCounts).reduce((a, b) => a + b, 0);
    assert.equal(total, 40, 'state counts sum to the 40 catalog rows');
    assert.equal(report.sources.find((s) => s.source === 'operations').status, 'missing', 'no runtime operation-history source exists');

    EVIDENCE.observations.default = {
      catalog: { count: surface.catalog.count, asOf: surface.catalog.asOf, liveVerified: 5, configurationRequired: 35 },
      liveIds: [...LIVE_IDS],
      localProbe: Object.fromEntries(Object.entries(surface.health.records).map(([id, record]) => [id, {
        enabled: record.enabled === true, installed: record.installed === true,
        healthOk: record.health?.ok === true, errorCode: record.health?.error?.code ?? null,
        stateFromPayload: expectedState(surface.catalog.entries.find((e) => e.id === id), surface, now),
      }])),
      stateCounts: report.summary.stateCounts,
      implementationCounts: report.summary.implementationCounts,
      liveVerifiedCount: report.summary.liveVerifiedCount,
      acceptedLiveReceipts: report.summary.acceptedLiveReceipts,
      rejectedLiveReceipts: report.summary.rejectedLiveReceipts.length,
      pluginsInstalled: surface.installed.plugins.length,
      configuredProviders: surface.connections.providers.filter((p) => p.configured === true).length,
      sources: report.sources,
      receiptsSample: receipts[0],
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 3. The REAL v3-client.js Health Center block over the same real payloads.
// ===========================================================================
test('SW-382/P1-06 real v3-client Health Center VM: 40 rows, 5/40 live count, 7/8/25 implementation, states agree with the canonical evaluator; non-owner model marks the 7 local rows Unknown and never calls owner-only routes', async () => {
  const ctx = bootRuntime();
  try {
    const second = await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const surface = await readOwnerSurface(ctx, owner.cookie);
    const now = new Date().toISOString();
    const report = buildReport(surface, { now });

    const ui = createUiHarness(surface, { workspaceId: surface.workspaceId, isInstanceOwner: true });
    const model = await ui.openHealthCenter();
    assert.equal(model.total, 40, 'all 40 catalog entries are rendered');
    assert.equal(model.rows.length, 40);
    assert.equal(model.liveVerifiedCount, 5);
    assert.equal(model.verificationConfigRequiredCount, 35);
    assert.deepEqual(JSON.parse(JSON.stringify(model.implementation)), { local: 7, oauth: 8, other: 25, oauthKnown: true });
    for (const stateId of STATE_IDS) assert.equal(model.counts.all[stateId] || 0, report.summary.stateCounts[stateId], `state ${stateId} agrees with the canonical evaluator`);
    for (const row of report.rows) {
      const uiRow = model.rows.find((r) => r.id === row.id);
      assert.ok(uiRow, `UI has a row for ${row.id}`);
      assert.equal(uiRow.state, row.state, `UI state equals canonical evaluator state for ${row.id}`);
      assert.equal(uiRow.verification.live, row.liveVerification.verified, `UI live flag equals receipt-backed core flag for ${row.id}`);
    }
    const html = ui.hostHtml();
    assert.equal((html.match(/<article class="ph-row/g) || []).length, 40);
    assert.equal((html.match(/data-plugin-health-live="true"/g) || []).length, 5);
    assert.equal((html.match(/data-plugin-health-live="false"/g) || []).length, 35);
    assert.ok(html.includes('5/40') && html.includes('35/40'));
    assert.ok(html.includes('Implementation') && html.includes('Live verification'));
    assert.ok(html.includes('Local read-only adapter') && html.includes('OAuth connection flow + read-only adapter') && html.includes('Credential-gated read-only adapter'));
    assert.equal(ui.calls.length, 4, 'Health Center makes exactly the four real read calls');
    assert.deepEqual(ui.calls.map((c) => c.method), ['GET', 'GET', 'GET', 'GET']);
    assert.ok(ui.calls.some((c) => c.path === '/api/v1/plugins/catalog'));
    assert.ok(ui.calls.some((c) => c.path === '/api/v1/plugins/adapters/status'));
    assert.ok(ui.calls.some((c) => c.path.startsWith('/api/v1/plugins/connections?')));
    assert.ok(ui.calls.some((c) => c.path === '/api/v1/plugins'));

    // Non-owner: own connections only; owner-only sources skipped; locals Unknown.
    const nonOwner = await signIn(ctx.runtime.app, { params: { test_user: '1' } });
    const ownConns = await readConnectionPayload(ctx, nonOwner.cookie, second.workspaceId);
    assert.equal(ownConns.status, 200);
    const nonOwnerUi = createUiHarness({ catalog: surface.catalog, connections: ownConns.json }, {
      workspaceId: second.workspaceId, isInstanceOwner: false,
    });
    const nonOwnerModel = await nonOwnerUi.openHealthCenter();
    assert.equal(nonOwnerModel.total, 40);
    assert.equal(nonOwnerModel.counts.all.unknown || 0, 7, 'non-owner local rows are Unknown');
    assert.equal(nonOwnerModel.counts.all['configuration-required'] || 0, 33);
    for (const id of LOCAL_IDS) assert.equal(nonOwnerModel.rows.find((r) => r.id === id).state, 'unknown', `${id} Unknown for non-owner`);
    assert.equal(nonOwnerUi.calls.some((c) => c.path === '/api/v1/plugins/adapters/status'), false, 'non-owner client never calls owner-only adapter status');
    assert.equal(nonOwnerUi.calls.some((c) => c.path === '/api/v1/plugins'), false, 'non-owner client never calls the owner-only installed registry');
    assert.equal(nonOwnerUi.calls.length, 2, 'non-owner client only reads catalog + own connections');
    assert.ok(nonOwnerUi.hostHtml().includes('data-plugin-health-source-skipped="adapters"'));
    assert.ok(nonOwnerUi.hostHtml().includes('instance-owner only'));
    assert.ok(nonOwnerUi.hostHtml().includes('5/40'), 'live count from the shared catalog snapshot is still shown honestly');

    EVIDENCE.observations.ui = {
      total: model.total, liveVerifiedCount: model.liveVerifiedCount,
      verificationConfigRequiredCount: model.verificationConfigRequiredCount,
      implementation: model.implementation,
      stateCounts: model.counts.all,
      device: { htmlRows: 40, liveTrue: 5, liveFalse: 35, calls: ui.calls.map((c) => `${c.method} ${c.path}`) },
      nonOwner: {
        total: nonOwnerModel.total, stateCounts: nonOwnerModel.counts.all,
        calls: nonOwnerUi.calls.map((c) => `${c.method} ${c.path}`),
      },
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 4. Read-only queries: no non-loopback egress, GET-only, no row mutation.
// ===========================================================================
test('SW-382/P1-06 read-only queries: all fetch egress is loopback-only and GET-only; owner health reads change no plugin/event rows', async () => {
  const ctx = bootRuntime();
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const beforeCounts = {
      plugins: ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM plugins').get().c,
      pluginEvents: ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM plugin_events').get().c,
    };
    fetchPhase = 'readonly-health';
    const startIndex = fetchCalls.length;
    const surface = await readOwnerSurface(ctx, owner.cookie);
    const afterCounts = {
      plugins: ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM plugins').get().c,
      pluginEvents: ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM plugin_events').get().c,
    };
    fetchPhase = 'after-readonly';
    const phaseCalls = fetchCalls.slice(startIndex);
    assert.equal(surface.catalog.count, 40);
    assert.equal(phaseCalls.every((c) => c.method === 'GET'), true, 'read-only health queries issue GET fetches only');
    assert.equal(phaseCalls.every((c) => isLoopbackUrl(c.url)), true, `every fetch in the read-only phase is loopback: ${JSON.stringify(phaseCalls.filter((c) => !isLoopbackUrl(c.url)))}`);
    assert.equal(nonLoopbackCalls().length, 0, `no non-loopback fetch anywhere in this file: ${JSON.stringify(nonLoopbackCalls())}`);
    assert.deepEqual(afterCounts, beforeCounts, 'the read-only health route calls change no plugin/event rows');
    EVIDENCE.observations.readOnly = {
      fetchCallsInPhase: phaseCalls.length,
      loopbackOnly: true,
      methods: [...new Set(phaseCalls.map((c) => c.method))],
      allFetchCallsInFile: fetchCalls.length,
      nonLoopbackFetchCalls: nonLoopbackCalls().length,
      rowCountsBefore: beforeCounts, rowCountsAfter: afterCounts,
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 5. Failure isolation — one adapter failing (real injected adapter), the
//    whole adapter-status source failing (real 500), and a connections source
//    failure at the evaluator boundary. Only dependent rows go Unknown.
// ===========================================================================
test('SW-382/P1-06 failure isolation: one throwing real adapter poisons only that row; a real adapters/status 500 makes only the 7 local rows Unknown; a connections source error makes only the 8 OAuth-flow rows Unknown; error text is redacted', async () => {
  const gitAdapter = createCatalogAdapters().find((a) => a.id === 'git');
  assert.ok(gitAdapter, 'the real git adapter exists');

  // --- 5a. One real adapter throws inside its healthCheck. -----------------
  const ctx1 = bootRuntime({
    pluginAdapters: [{
      ...gitAdapter,
      healthCheck: async () => { throw new Error('w382-probe-explosion with token ghp_' + 'C'.repeat(36)); },
    }],
  });
  try {
    await prepareAccounts(ctx1);
    const owner = await signIn(ctx1.runtime.app);
    const surface = await readOwnerSurface(ctx1, owner.cookie);
    const gitRecord = surface.health.records.git;
    assert.equal(gitRecord.health.ok, false);
    assert.equal(gitRecord.health.error.code, 'adapter_error');
    assert.equal(gitRecord.health.error.message, 'Adapter health check failed.');
    assert.equal(surface.responses.health.text.includes('w382-probe-explosion'), false, 'the thrown error text is not echoed in the API');
    assert.equal(Object.keys(surface.health.records).length, 7, 'all seven local adapter records are still present');
    for (const other of [...LOCAL_IDS].filter((id) => id !== 'git')) {
      const record = surface.health.records[other];
      assert.ok(record, `${other} still has a health record`);
      assert.equal(typeof record.health?.ok, 'boolean', `${other} still evaluated`);
    }
    const now = new Date().toISOString();
    const report = buildReport(surface, { now });
    assert.equal(report.rows.length, 40);
    assert.equal(report.rows.find((r) => r.id === 'git').state, 'unavailable', 'a throwing adapter maps to Unavailable, not Unknown/Available');
    for (const id of [...LOCAL_IDS].filter((x) => x !== 'git')) {
      assert.equal(report.rows.find((r) => r.id === id).state, expectedState(surface.catalog.entries.find((e) => e.id === id), surface, now), `${id} unaffected by git's failure`);
    }
    for (const id of OAUTH_IDS) assert.equal(report.rows.find((r) => r.id === id).state, 'configuration-required', `${id} unaffected by a local adapter failure`);
    assert.equal(report.summary.liveVerifiedCount, 5, 'a failing local health probe never changes receipt-backed live verification');

    // --- 5b. Connections source error at the evaluator boundary. -----------
    const connFail = buildReport(surface, {
      now, connections: { ok: false, error: { code: 'connection_list_failed', message: 'plugin connections could not be listed' } },
    });
    assert.equal(connFail.rows.length, 40);
    const changed = connFail.rows.filter((r) => r.state !== report.rows.find((x) => x.id === r.id).state).map((r) => r.id).sort();
    assert.deepEqual(changed, [...OAUTH_IDS].sort(), 'only the 8 OAuth-flow rows change when the connection source fails');
    for (const id of changed) assert.equal(connFail.rows.find((r) => r.id === id).state, 'unknown', `${id} fails closed to Unknown`);
    assert.equal(connFail.rows.find((r) => r.id === 'git').state, 'unavailable', 'local rows keep their own facts');
    assert.equal(connFail.rows.find((r) => r.id === 'aws').state, 'configuration-required', 'credential-gated rows keep the catalog fallback');
    assert.equal(connFail.summary.liveVerifiedCount, 5);
    assert.equal(connFail.sources.find((s) => s.source === 'connections').status, 'error');

    // Redaction of the source error string (credential-shaped synthetic token).
    const synthetic = ['ghp_', 'B'.repeat(36)].join('');
    const failMsg = `connection source failed: Bearer ${synthetic} at https://provider.invalid/callback?token=${'Q'.repeat(24)}`;
    const connFailRedacted = buildReport(surface, {
      now, connections: { ok: false, error: { code: 'connection_list_failed', message: failMsg } },
    });
    const sourceError = connFailRedacted.sources.find((s) => s.source === 'connections');
    assert.ok(sourceError.error.includes('[redacted]'), 'the source error is redacted');
    assert.equal(JSON.stringify(connFailRedacted).includes(synthetic), false, 'no credential-shaped token in the report');
    assert.equal(JSON.stringify(connFailRedacted).includes('Q'.repeat(24)), false, 'no URL query secret in the report');
    assert.deepEqual(connFailRedacted.summary.stateCounts, connFail.summary.stateCounts, 'redaction does not alter state derivation');

    EVIDENCE.observations.failureIsolation = {
      perRow: { gitHealthOk: gitRecord.health.ok, gitCode: gitRecord.health.error.code, gitState: 'unavailable', rows: report.rows.length, liveVerifiedCount: report.summary.liveVerifiedCount },
      connectionsSource: { changedRows: changed, liveVerifiedCount: connFail.summary.liveVerifiedCount, sourceStatus: 'error' },
      redactedSourceError: sourceError.error,
    };
  } finally { try { ctx1.runtime.db.close(); } catch { /* closed */ } }

  // --- 5c. The WHOLE adapters/status source throws a real 500. ------------
  const ctx2 = bootRuntime({
    pluginAdapters: [{ ...gitAdapter, actions: null }],
  });
  try {
    await prepareAccounts(ctx2);
    const owner = await signIn(ctx2.runtime.app);
    const healthRes = await req(ctx2.runtime.app, 'GET', '/api/v1/plugins/adapters/status', { cookie: owner.cookie });
    assert.equal(healthRes.status, 500, `adapters/status should fail: ${healthRes.text.slice(0, 200)}`);
    assert.equal(healthRes.json?.code, 'plugin_status_failed');
    assert.equal(healthRes.json?.error, 'adapter status could not be collected');
    assert.equal(healthRes.text.includes('Cannot read'), false, 'no internal exception text is echoed');
    assert.equal(healthRes.text.includes('filter'), false, 'no stack/detail is echoed');
    assert.equal(healthRes.headers.get('cache-control'), 'no-store');
    const catalog = (await req(ctx2.runtime.app, 'GET', '/api/v1/plugins/catalog', { cookie: owner.cookie })).json;
    const connections = (await req(ctx2.runtime.app, 'GET',
      `/api/v1/plugins/connections?includeDisconnected=1&workspaceId=${encodeURIComponent(ctx2.runtime.bootstrap.workspaceId)}`, { cookie: owner.cookie })).json;
    const installed = (await req(ctx2.runtime.app, 'GET', '/api/v1/plugins', { cookie: owner.cookie })).json;
    const report2 = evaluatePluginHealth({
      catalog: catalog.entries, now: new Date().toISOString(),
      health: { ok: false, error: { code: healthRes.json.code, message: healthRes.json.error } },
      installed, connections,
      implementation: { records: implementationRecords(catalog.entries) },
      liveEvidence: { receipts: receiptsFor(catalog.entries) },
    });
    assert.equal(report2.rows.length, 40, 'all rows remain');
    assert.equal(report2.sources.find((s) => s.source === 'health').status, 'error');
    assert.deepEqual(report2.rows.filter((r) => r.state === 'unknown').map((r) => r.id).sort(), [...LOCAL_IDS].sort(), 'only the 7 local rows fail closed to Unknown');
    for (const row of report2.rows.filter((r) => !LOCAL_ID_SET.has(r.id))) {
      assert.equal(row.state, 'configuration-required', `${row.id} still computed from connections/catalog`);
    }
    assert.equal(report2.rows.find((r) => r.id === 'github').reason, 'provider_not_configured');
    assert.equal(report2.summary.liveVerifiedCount, 5);
    assert.equal(report2.summary.stateCounts.unknown, 7);
    assert.equal(report2.summary.stateCounts['configuration-required'], 33);
    EVIDENCE.observations.failureIsolation.healthSource500 = {
      status: healthRes.status, code: healthRes.json.code, error: healthRes.json.error,
      unknownIds: report2.rows.filter((r) => r.state === 'unknown').map((r) => r.id).sort(),
      stateCounts: report2.summary.stateCounts, rows: report2.rows.length,
    };
  } finally { try { ctx2.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 6. Connection lifecycle receipts — real begin/callback routes through the
//    existing injected verify seam (no vendor network, synthetic identities).
// ===========================================================================
test('SW-382/P1-06 connection receipts: real begin/callback gives Verified/Limited/Available states, action-scoped receipts stay 5/40, a connection never counts as live, invalid/fixture receipts are rejected', async () => {
  const vault = memoryVault();
  const ctx = bootRuntime(connectionRuntimeOptions(vault));
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const before = await readOwnerSurface(ctx, owner.cookie);
    const beforeReport = buildReport(before);
    assert.equal(before.connections.providers.filter((p) => p.configured === true).length, 4);
    assert.equal(beforeReport.rows.find((r) => r.id === 'github').state, 'available', 'a configured flow with no account is Available (connect an account), not Connected');
    assert.equal(beforeReport.summary.liveVerifiedCount, 5);

    const githubDone = await completeFixtureConnection(ctx, owner.cookie, 'github');
    const gitlabDone = await completeFixtureConnection(ctx, owner.cookie, 'gitlab');
    const gmailDone = await completeFixtureConnection(ctx, owner.cookie, 'gmail');
    assert.equal(githubDone.status, 'Connected');
    assert.equal(gitlabDone.status, 'Connected · Limited');
    assert.equal(gmailDone.status, 'Connected');

    const after = await readOwnerSurface(ctx, owner.cookie);
    const conns = after.connections.connections;
    assert.equal(conns.length, 3);
    const byProvider = Object.fromEntries(conns.map((c) => [c.providerId, c]));
    assert.equal(byProvider.github.status, 'Connected');
    assert.equal(byProvider.github.identityVerified, true);
    assert.deepEqual(byProvider.github.missingScopes, []);
    assert.equal(byProvider.github.account.displayName, 'W382 P106 GitHub Owner');
    assert.equal(byProvider.github.scope.userKey, ctx.ownerId);
    assert.equal(byProvider.github.scope.workspaceId, ctx.workspaceId);
    assert.equal(byProvider.gitlab.status, 'Connected · Limited');
    assert.deepEqual(byProvider.gitlab.missingScopes, ['read_api']);
    assert.equal(byProvider.gitlab.identityVerified, true);
    assert.equal(byProvider.gmail.status, 'Connected');
    assert.equal(byProvider.github.credentialState, 'valid');
    assert.equal(byProvider.github.credentialPresent, true);
    assert.equal(byProvider.github.credentialExpiresAt !== null, true);
    const providerRows = Object.fromEntries(after.connections.providers.map((p) => [p.providerId, p]));
    assert.equal(providerRows.github.configured, true);
    assert.equal(providerRows['google-drive'].configured, true);
    assert.equal(providerRows['google-drive'].status, 'Not connected');
    assert.equal(providerRows.slack.configured, false);

    const now = new Date().toISOString();
    const report = buildReport(after, { now });
    assert.equal(report.rows.length, 40);
    assert.equal(report.rows.find((r) => r.id === 'github').state, 'verified');
    assert.equal(report.rows.find((r) => r.id === 'github').reason, 'identity_verified');
    assert.equal(report.rows.find((r) => r.id === 'gitlab').state, 'limited');
    assert.equal(report.rows.find((r) => r.id === 'gitlab').reason, 'missing_scopes');
    assert.deepEqual(report.rows.find((r) => r.id === 'gitlab').scopes.missing, ['read_api']);
    assert.equal(report.rows.find((r) => r.id === 'gmail').state, 'verified');
    assert.equal(report.rows.find((r) => r.id === 'google-drive').state, 'available');
    assert.equal(report.rows.find((r) => r.id === 'google-drive').reason, 'oauth_flow_configured');
    assert.equal(report.rows.find((r) => r.id === 'google-drive').account, null, 'configured flow with no account is not Connected');
    assert.equal(report.rows.find((r) => r.id === 'slack').state, 'configuration-required');
    assert.equal(report.rows.find((r) => r.id === 'aws').state, 'configuration-required');
    assert.equal(report.summary.stateCounts.connected, 0, 'none of these are bare Connected (identity verified / limited / available elsewhere)');
    assert.deepEqual(report.summary.stateCounts, expectedStateCounts(after.catalog.entries, after, now));

    // Connection identity / account facts are kept independent of live verification.
    const githubRow = report.rows.find((r) => r.id === 'github');
    assert.equal(githubRow.account.identityVerified, true);
    assert.equal(githubRow.account.label, 'W382 P106 GitHub Owner');
    assert.equal(githubRow.liveVerification.verified, false, 'a verified OAuth identity is not live verification');
    assert.equal(githubRow.liveVerification.status, 'not-verified');
    assert.equal(githubRow.liveVerification.receiptCount, 0);
    assert.equal(githubRow.liveVerification.verifiedAt, null);
    assert.equal(githubRow.implementation.kind, 'oauth-flow');

    assert.equal(report.summary.liveVerifiedCount, 5, 'connecting three accounts does not raise the live-verified count');
    assert.equal(report.summary.liveVerifiedTotal, 40);
    assert.deepEqual([...report.summary.liveVerifiedIds].sort(), [...LIVE_IDS].sort());
    assert.equal(report.summary.acceptedLiveReceipts, 5);
    assert.deepEqual(report.summary.rejectedLiveReceipts, []);
    const receipts = receiptsFor(after.catalog.entries);
    assert.equal(receipts.length, 5);
    for (const receipt of receipts) {
      const entry = after.catalog.entries.find((e) => e.id === receipt.integrationId);
      const declaredAction = entry.actions.some((a) => a.id === receipt.actionId);
      assert.equal(declaredAction, true, `${receipt.integrationId} receipt action is action-scoped and declared`);
      assert.ok(receipt.evidence.length > 0 && Number.isFinite(Date.parse(receipt.verifiedAt)));
    }
    assert.equal(receipts.some((r) => ['github', 'gitlab', 'gmail', 'google-drive'].includes(r.integrationId)), false, 'no connection fixture produced a live receipt');

    // Invalid/fixture receipts never count, and are reported with a reason only.
    const githubPrimary = after.catalog.entries.find((e) => e.id === 'github').primaryAction;
    const badAction = { ...receipts[0], id: 'w382-bad-action', integrationId: 'github', actionId: 'w382.no-such-action' };
    const fixtureReceipt = { ...receipts[0], id: 'w382-fixture-receipt', integrationId: 'github', actionId: githubPrimary, fixture: true, source: 'fixture' };
    const extra = buildReport(after, { liveEvidence: { receipts: [...receipts, badAction, fixtureReceipt] } });
    assert.equal(extra.summary.liveVerifiedCount, 5, 'invalid and fixture receipts never raise the count');
    assert.equal(extra.summary.acceptedLiveReceipts, 5);
    const reasons = extra.summary.rejectedLiveReceipts.map((r) => r.reason).sort();
    assert.deepEqual(reasons, ['action_not_declared', 'fixture_never_counts']);
    assert.equal(extra.rows.find((r) => r.id === 'github').liveVerification.verified, false);
    assert.equal(JSON.stringify(extra).includes('w382-fixture-receipt'), true, 'rejected receipt id is listed without its evidence');

    // Real v3-client model on the same connected payloads.
    const ui = createUiHarness(after, { workspaceId: after.workspaceId, isInstanceOwner: true });
    const model = await ui.openHealthCenter();
    assert.equal(model.total, 40);
    assert.equal(model.liveVerifiedCount, 5, 'UI live count stays 5/40 after fixture connections');
    assert.equal(model.verificationConfigRequiredCount, 35);
    for (const stateId of STATE_IDS) assert.equal(model.counts.all[stateId] || 0, report.summary.stateCounts[stateId], `UI state count ${stateId} equals the canonical evaluator`);
    for (const [id, expected] of [['github', 'verified'], ['gitlab', 'limited'], ['gmail', 'verified'], ['google-drive', 'available'], ['slack', 'configuration-required'], ['aws', 'configuration-required']]) {
      assert.equal(model.rows.find((r) => r.id === id).state, expected, `UI row ${id}`);
    }
    assert.equal((ui.hostHtml().match(/data-plugin-health-live="true"/g) || []).length, 5);

    EVIDENCE.observations.connectionScenario = {
      connections: conns.map((c) => ({ providerId: c.providerId, status: c.status, identityVerified: c.identityVerified, missingScopes: c.missingScopes, credentialState: c.credentialState })),
      providerState: Object.fromEntries(['github', 'gitlab', 'gmail', 'google-drive', 'slack'].map((id) => [id, { state: report.rows.find((r) => r.id === id).state, reason: report.rows.find((r) => r.id === id).reason }])),
      stateCounts: report.summary.stateCounts,
      liveVerifiedCount: report.summary.liveVerifiedCount,
      acceptedLiveReceipts: report.summary.acceptedLiveReceipts,
      rejected: extra.summary.rejectedLiveReceipts,
      uiStateCounts: model.counts.all,
      beforeLiveVerifiedCount: beforeReport.summary.liveVerifiedCount,
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 7. Expired credential — remove the injected memory-vault credential and
//    restart; the real lifecycle reconciles to Reconnect required, and both the
//    evaluator and the real client model report Authentication Expired.
// ===========================================================================
test('SW-382/P1-06 expired credential: deleting the vault credential then restarting marks Gmail Reconnect required -> canonical Authentication Expired + UI expired, while GitHub stays Verified and live stays 5/40', async () => {
  const vault = memoryVault();
  const ctx = bootRuntime(connectionRuntimeOptions(vault));
  try {
    await prepareAccounts(ctx);
    let owner = await signIn(ctx.runtime.app);
    await completeFixtureConnection(ctx, owner.cookie, 'github');
    await completeFixtureConnection(ctx, owner.cookie, 'gmail');
    let surface = await readOwnerSurface(ctx, owner.cookie);
    const connectedGmail = surface.connections.connections.find((c) => c.providerId === 'gmail');
    assert.equal(connectedGmail.status, 'Connected');
    assert.equal(connectedGmail.credentialPresent, true);

    await vault.store.delete(credentialStoreKey(connectedGmail.id));
    ctx.runtime.db.close();
    ctx.runtime = ctx.restart();
    owner = await signIn(ctx.runtime.app);

    surface = await readOwnerSurface(ctx, owner.cookie);
    const gmail = surface.connections.connections.find((c) => c.providerId === 'gmail');
    const github = surface.connections.connections.find((c) => c.providerId === 'github');
    assert.ok(gmail && github, 'both connections survived the restart');
    assert.equal(gmail.status, 'Reconnect required');
    assert.equal(gmail.needsReconnect, true);
    assert.equal(gmail.credentialPresent, false);
    assert.equal(gmail.credentialState, 'expired');
    assert.equal(gmail.errorCode, 'credential_missing');
    assert.equal(github.status, 'Connected', 'the unaffected connection stays Connected');
    assert.equal(github.credentialPresent, true);

    const now = new Date().toISOString();
    const report = buildReport(surface, { now });
    const gmailRow = report.rows.find((r) => r.id === 'gmail');
    const githubRow = report.rows.find((r) => r.id === 'github');
    assert.equal(gmailRow.state, 'expired');
    assert.equal(gmailRow.stateLabel, 'Authentication Expired');
    assert.equal(gmailRow.reason, 'reconnect_required');
    assert.equal(gmailRow.remedy.kind, 'reconnect');
    assert.equal(gmailRow.credential.needsReconnect, true);
    assert.equal(gmailRow.credential.revoked, false);
    assert.equal(gmailRow.credential.expired, true);
    assert.equal(gmailRow.liveVerification.verified, false, 'an expired credential is never live verified');
    assert.equal(githubRow.state, 'verified', 'the other connected account is unaffected');
    assert.equal(report.summary.liveVerifiedCount, 5, 'expiry does not change the receipt-backed live count');
    assert.deepEqual([...report.summary.liveVerifiedIds].sort(), [...LIVE_IDS].sort());
    assert.deepEqual(report.summary.stateCounts, expectedStateCounts(surface.catalog.entries, surface, now));

    const ui = createUiHarness(surface, { workspaceId: surface.workspaceId, isInstanceOwner: true });
    const model = await ui.openHealthCenter();
    assert.equal(model.rows.find((r) => r.id === 'gmail').state, 'expired', 'real client shows Authentication Expired');
    assert.equal(model.rows.find((r) => r.id === 'gmail').stateLabel, 'Authentication Expired');
    assert.equal(model.rows.find((r) => r.id === 'github').state, 'verified');
    assert.equal(model.liveVerifiedCount, 5);
    for (const stateId of STATE_IDS) assert.equal(model.counts.all[stateId] || 0, report.summary.stateCounts[stateId], `UI state count ${stateId} equals the canonical evaluator`);
    assert.ok(ui.hostHtml().includes('Authentication Expired'));

    EVIDENCE.observations.expiredCredential = {
      gmailAfterRestart: { status: gmail.status, needsReconnect: gmail.needsReconnect, credentialPresent: gmail.credentialPresent, credentialState: gmail.credentialState, errorCode: gmail.errorCode },
      githubAfterRestart: { status: github.status },
      gmailState: gmailRow.state, gmailReason: gmailRow.reason, remedy: gmailRow.remedy.kind,
      githubState: githubRow.state, liveVerifiedCount: report.summary.liveVerifiedCount,
      uiGmailState: model.rows.find((r) => r.id === 'gmail').state,
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 8. Gap G1 (w361): plugin registry/config is instance-global and owner-only.
//    Re-observed here from the plugin-health perspective; no source fix.
// ===========================================================================
test('SW-382/P1-06 gap: plugin registry/config is instance-global (no tenant/owner column) and owner-only; non-owner 403 on registry/config while plugin events are account-scoped and empty; plugin events keep key names only; health output never copies config values', async () => {
  const ctx = bootRuntime();
  try {
    const second = await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const manifest = toPluginManifest('git');
    const installed = await req(ctx.runtime.app, 'POST', '/api/v1/plugins/install', {
      cookie: owner.cookie, body: { manifest, source: 'catalog' },
    });
    assert.equal(installed.status, 201, `install git: ${installed.text.slice(0, 200)}`);
    const marker = 'w382-instance-global-config-marker';
    const configured = await req(ctx.runtime.app, 'PATCH', '/api/v1/plugins/git/config', {
      cookie: owner.cookie, body: { config: { probeMarker: marker } },
    });
    assert.equal(configured.status, 200, configured.text.slice(0, 200));
    assert.equal(configured.json.config.probeMarker, marker);

    const ownerList = await req(ctx.runtime.app, 'GET', '/api/v1/plugins', { cookie: owner.cookie });
    assert.equal(ownerList.status, 200);
    assert.equal(ownerList.json.plugins.length, 1);
    assert.equal(ownerList.json.plugins[0].id, 'git');
    assert.equal(ownerList.json.plugins[0].installedVersion, manifest.version);
    assert.equal(ownerList.json.plugins[0].enabled, false);
    assert.equal(ownerList.json.plugins[0].config.probeMarker, marker, 'owner-only registry returns the owner config verbatim');
    assert.ok(ownerList.text.includes(marker));

    // The registry row has no tenant/account/workspace ownership column: it is instance-global.
    const columns = ctx.runtime.db.prepare('PRAGMA table_info(plugins)').all().map((c) => c.name);
    for (const forbidden of ['tenant_id', 'account_id', 'user_id', 'workspace_id', 'owner_id', 'organization_id', 'org_id']) {
      assert.equal(columns.includes(forbidden), false, `plugins table has no ${forbidden} ownership column (instance-global)`);
    }

    const nonOwner = await signIn(ctx.runtime.app, { params: { test_user: '1' } });
    const denied = [];
    for (const [method, path, body] of [
      ['GET', '/api/v1/plugins'],
      ['GET', '/api/v1/plugins/git'],
      ['PATCH', '/api/v1/plugins/git/config', { config: { probeMarker: 'nonowner-overwrite' } }],
      ['GET', '/api/v1/plugins/adapters/status'],
    ]) {
      const res = await req(ctx.runtime.app, method, path, { cookie: nonOwner.cookie, body });
      denied.push({ method, path, status: res.status, code: res.json?.code ?? null });
      assert.equal(res.status, 403, `non-owner ${method} ${path}: ${res.text.slice(0, 200)}`);
      assert.equal(res.json?.code, 'authz/route-not-wired');
    }
    // The denied PATCH left the instance-global config byte-identical.
    const afterPatchAttempt = await req(ctx.runtime.app, 'GET', '/api/v1/plugins', { cookie: owner.cookie });
    assert.equal(afterPatchAttempt.json.plugins[0].config.probeMarker, marker);
    assert.equal(afterPatchAttempt.text.includes('nonowner-overwrite'), false);

    // Plugin events are account-scoped: the non-owner route is admitted but
    // returns none of the owner's rows (owner events stay invisible).
    const nonOwnerEvents = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/git/events', { cookie: nonOwner.cookie });
    assert.equal(nonOwnerEvents.status, 200, 'plugin events route is admitted to the non-owner (account-scoped)');
    assert.deepEqual(nonOwnerEvents.json.events, [], 'non-owner sees zero owner plugin events');
    assert.equal(nonOwnerEvents.text.includes(marker), false);

    // Owner plugin-events audit: configured carries only the key names, never values.
    const events = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/git/events', { cookie: owner.cookie });
    assert.equal(events.status, 200);
    const configuredEvent = events.json.events.find((e) => e.type === 'configured');
    assert.ok(configuredEvent, 'configured plugin event exists');
    assert.deepEqual(configuredEvent.details.keys, ['probeMarker']);
    assert.equal(events.text.includes(marker), false, 'plugin events audit contains key names only, never the config value');
    const installedEvent = events.json.events.find((e) => e.type === 'installed');
    assert.ok(installedEvent);

    // Health output never carries the config value from the installed payload.
    const surface = await readOwnerSurface(ctx, owner.cookie);
    assert.equal(surface.installed.plugins[0].config.probeMarker, marker);
    const report = buildReport(surface);
    assert.equal(JSON.stringify(report).includes(marker), false, 'the health report copies no installed config field');
    assert.equal(JSON.stringify(report).includes('probeMarker'), false);
    const gitRow = report.rows.find((r) => r.id === 'git');
    assert.equal(gitRow.installed.installed, true);
    assert.equal(gitRow.installed.enabled, false);
    const gitExpected = expectedState(surface.catalog.entries.find((e) => e.id === 'git'), surface, new Date().toISOString());
    assert.equal(gitRow.state, gitExpected);
    // Non-owner cannot read the owner-only health source, so local rows are Unknown (recorded in observations.ui).
    assert.equal(denied.find((d) => d.path === '/api/v1/plugins/adapters/status').status, 403);

    EVIDENCE.observations.instanceGlobalPluginConfig = {
      columnsWithoutOwnership: true,
      nonOwnerDenied: denied,
      nonOwnerEvents: { status: nonOwnerEvents.status, count: nonOwnerEvents.json.events.length },
      ownerConfigReadBackByOwner: true,
      pluginEventsConfiguredKeys: configuredEvent.details.keys,
      pluginEventsContainsConfigValue: events.text.includes(marker),
      healthReportContainsConfigValue: JSON.stringify(report).includes(marker),
      installedCountOwner: ownerList.json.plugins.length,
      nonOwnerWorkspace: second.workspaceId,
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 9. Redaction — synthetic credential-shaped tokens must not appear in the
//    connections API, the persisted connection audit, plugin events, the DB,
//    or the canonical health report. A throwing verifier message is not echoed.
// ===========================================================================
test('SW-382/P1-06 redaction: synthetic token-shaped credentials and a verifier-failure message never appear in connections API/status, plugin-connections.json audit, plugin/audit DB rows or the health report', async () => {
  const syntheticAccess = ['ghp_', 'D'.repeat(36)].join('');
  const syntheticRefresh = ['sk-', 'E'.repeat(36)].join('');
  const vault = memoryVault();
  const verify = {
    github: async ({ flow }) => ({
      identity: { subject: 'w382-p106-github-subject', displayName: 'W382 P106 GitHub Owner', username: 'w382-p106-github' },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: syntheticAccess, refreshToken: syntheticRefresh },
      expiresIn: 3600,
    }),
    gitlab: async ({ flow }) => ({
      identity: { subject: 'w382-p106-gitlab-subject', displayName: 'W382 P106 GitLab Limited' },
      grantedScopes: [...flow.scopes.required], credentials: { accessToken: 'w382-fixture-gitlab-access-token' }, expiresIn: 3600,
    }),
    gmail: async () => { throw new Error(`verification failed: Bearer ${syntheticAccess}`); },
  };
  const ctx = bootRuntime({
    pluginConnectionFlows: fixtureFlows(), pluginConnectionVerify: verify, pluginConnectionVaultFactory: vault.factory,
  });
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const githubDone = await completeFixtureConnection(ctx, owner.cookie, 'github');
    assert.equal(githubDone.status, 'Connected');
    assert.equal(JSON.stringify(githubDone).includes(syntheticAccess), false, 'the callback response never echoes the access token');
    assert.equal(JSON.stringify(githubDone).includes(syntheticRefresh), false, 'the callback response never echoes the refresh token');

    const conns = await readConnectionPayload(ctx, owner.cookie);
    const status = await req(ctx.runtime.app, 'GET', `/api/v1/plugins/connections/status?workspaceId=${encodeURIComponent(ctx.workspaceId)}`, { cookie: owner.cookie });
    assert.equal(conns.status, 200);
    assert.equal(status.status, 200);
    for (const [label, res] of [['connections', conns], ['connections/status', status]]) {
      assert.equal(res.text.includes(syntheticAccess), false, `${label} API must not include the access token`);
      assert.equal(res.text.includes(syntheticRefresh), false, `${label} API must not include the refresh token`);
    }
    const metaPath = join(ctx.dataDir, 'plugin-connections.json');
    assert.equal(existsSync(metaPath), true, 'the connection metadata file exists in temp dataDir');
    const metaText = readFileSync(metaPath, 'utf8');
    assert.equal(metaText.includes(syntheticAccess), false, 'persisted connection metadata/audit has no access token');
    assert.equal(metaText.includes(syntheticRefresh), false, 'persisted connection metadata/audit has no refresh token');
    const meta = JSON.parse(metaText);
    const flatAudit = JSON.stringify(meta);
    assert.equal(flatAudit.includes('connection_connected'), true, 'the connection audit receipt exists');
    assert.equal(flatAudit.includes('authorization_started'), true);

    // Whole canonical DB bytes: no token landed in SQLite either.
    const dbBytes = readFileSync(join(ctx.dir, 'runtime.sqlite'));
    assert.equal(dbBytes.includes(Buffer.from(syntheticAccess)), false, 'SQLite bytes contain no access token');
    assert.equal(dbBytes.includes(Buffer.from(syntheticRefresh)), false, 'SQLite bytes contain no refresh token');
    const pluginEventText = JSON.stringify(ctx.runtime.db.prepare('SELECT * FROM plugin_events').all());
    const auditEventText = JSON.stringify(ctx.runtime.db.prepare('SELECT * FROM audit_events').all());
    assert.equal(pluginEventText.includes(syntheticAccess), false, 'plugin_events audit rows contain no token');
    assert.equal(auditEventText.includes(syntheticAccess), false, 'audit_events rows contain no token');

    // Verifier throws with a credential-shaped message: outcome + audit stay clean.
    const gmailBegan = await req(ctx.runtime.app, 'POST', '/api/v1/plugins/connections/gmail/begin', {
      cookie: owner.cookie, body: { returnTarget: { windowId: 'w382-p106-window' }, workspaceId: ctx.workspaceId },
    });
    assert.equal(gmailBegan.status, 200);
    const gmailState = new URL(gmailBegan.json.authorizationUrl).searchParams.get('state');
    const gmailFail = await req(ctx.runtime.app, 'GET',
      `${FIXTURE_BASE}/api/v1/plugins/connections/gmail/callback?code=w382-fixture-code&state=${encodeURIComponent(gmailState)}`, { cookie: owner.cookie });
    assert.equal(gmailFail.status, 502, `throwing verifier returns 502: ${gmailFail.text.slice(0, 200)}`);
    assert.equal(gmailFail.json.code, 'authorization_failed');
    assert.equal(gmailFail.text.includes(syntheticAccess), false, 'the verifier message token is not echoed in the failure response');
    const metaTextAfter = readFileSync(metaPath, 'utf8');
    assert.equal(metaTextAfter.includes(syntheticAccess), false, 'the persisted audit stays clean after a throwing verifier');
    const metaAfter = JSON.parse(metaTextAfter);
    const flatAfter = JSON.stringify(metaAfter);
    assert.ok(flatAfter.includes('authorization_verification_failed'));
    assert.ok(flatAfter.includes('verifier_threw'));
    const connsAfter = await readConnectionPayload(ctx, owner.cookie);
    assert.equal(connsAfter.json.connections.some((c) => c.providerId === 'gmail'), false, 'no gmail connection was created after the verifier failed');

    // The canonical evaluator's own redaction on the same real shapes.
    const surface = await readOwnerSurface(ctx, owner.cookie);
    const surfaceWithSecretHealth = structuredClone(surface.health);
    surfaceWithSecretHealth.records.git.health = {
      ok: false,
      error: { code: 'adapter_error', message: `Bearer ${syntheticAccess} token=${syntheticRefresh}`, remedy: `Use ${syntheticRefresh}` },
    };
    const report = buildReport(surface, { health: surfaceWithSecretHealth });
    assert.equal(JSON.stringify(report).includes(syntheticAccess), false, 'health report has no credential-shaped token');
    assert.equal(JSON.stringify(report).includes(syntheticRefresh), false, 'health report has no second token');
    assert.ok(JSON.stringify(report).includes('[redacted]'), 'health report shows its redaction marker');
    assert.equal(redactSecrets(syntheticAccess), '[redacted]');
    assert.equal(JSON.stringify(buildReport(surface)).includes(syntheticAccess), false, 'normal report has no token');

    EVIDENCE.observations.redaction = {
      tokens: 'synthetic token-shaped strings assembled at runtime; never committed literal',
      inConnectionsApi: false, inConnectionsStatusApi: false,
      inPluginConnectionsMetadataAudit: false, inSqliteBytes: false,
      inPluginEventsRows: false, inAuditEventsRows: false,
      verifierFailureEchoedToken: false, verifierFailureStatus: gmailFail.status,
      healthReportRedacted: true,
      metadataAuditTypes: [...new Set([...metaTextAfter.matchAll(/"type":\s*"([^"]+)"/g)].map((m) => m[1]))],
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// FINDING F1 — a credential-shaped OAuth callback `error` value was reflected
// verbatim in the JSON failure response and persisted in the connection audit.
// SW-399 fixed the lifecycle gate; this regression test now asserts redaction.
// ===========================================================================
test('SW-382-F1 / SW-399 regression (credential redaction): a token-shaped OAuth callback error is not echoed in the API error details or persisted in the plugin-connections audit', async () => {
  const synthetic = ['ghp_', 'F'.repeat(36)].join('');
  const vault = memoryVault();
  const ctx = bootRuntime(connectionRuntimeOptions(vault));
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const ws = ctx.workspaceId;
    const began = await req(ctx.runtime.app, 'POST', '/api/v1/plugins/connections/github/begin', {
      cookie: owner.cookie, body: { returnTarget: { windowId: 'w382-p106-window' }, workspaceId: ws },
    });
    assert.equal(began.status, 200);
    const state = new URL(began.json.authorizationUrl).searchParams.get('state');
    const failed = await req(ctx.runtime.app, 'GET',
      `${FIXTURE_BASE}/api/v1/plugins/connections/github/callback?state=${encodeURIComponent(state)}&error=${encodeURIComponent(synthetic)}`,
      { cookie: owner.cookie });
    assert.equal(failed.status, 502, `callback provider-error status: ${failed.status}`);
    assert.equal(failed.json.code, 'authorization_failed');
    // SW-399: the credential-shaped providerError is normalised before return.
    assert.equal(failed.json.error.details.providerError, 'provider_error', 'providerError must be reduced to the generic code');
    assert.equal(failed.text.includes(synthetic), false, 'the API failure response must not contain the token-shaped value');
    const metaPath = join(ctx.dataDir, 'plugin-connections.json');
    const metaText = readFileSync(metaPath, 'utf8');
    assert.equal(metaText.includes(synthetic), false, 'the persisted connection audit must not contain the token-shaped value');
    const meta = JSON.parse(metaText);
    let auditEntry = null;
    for (const scope of meta.scopes || []) {
      for (const entry of scope?.state?.audit || []) {
        if (entry && entry.type === 'authorization_failed' && entry.providerError === 'provider_error') auditEntry = entry;
      }
    }
    assert.ok(auditEntry, 'the audit entry records the generic providerError code');
    assert.equal(auditEntry.reason, 'provider_error');
    const conns = await readConnectionPayload(ctx, owner.cookie);
    assert.equal(conns.json.connections.length, 0, 'no connection was created by the failed callback');

    // Control: an error value that does not match the code alphabet is normalised.
    const began2 = await req(ctx.runtime.app, 'POST', '/api/v1/plugins/connections/github/begin', {
      cookie: owner.cookie, body: { returnTarget: { windowId: 'w382-p106-window' }, workspaceId: ws },
    });
    const state2 = new URL(began2.json.authorizationUrl).searchParams.get('state');
    const failed2 = await req(ctx.runtime.app, 'GET',
      `${FIXTURE_BASE}/api/v1/plugins/connections/github/callback?state=${encodeURIComponent(state2)}&error=${encodeURIComponent('has spaces not a code')}`,
      { cookie: owner.cookie });
    assert.equal(failed2.status, 502);
    assert.equal(failed2.json.error.details.providerError, 'provider_error');

    EVIDENCE.observations.callbackErrorRedaction = {
      status: failed.status, code: failed.json.code,
      providerError: failed.json.error.details.providerError,
      echoedInApi: false, persistedInAudit: false, auditType: auditEntry.type, auditReason: auditEntry.reason,
      sanitizedControlValue: failed2.json.error.details.providerError,
    };
    EVIDENCE.findings.push({
      id: 'SW-382-F1',
      severity: 'medium',
      title: 'Credential-shaped OAuth callback error was reflected in the API failure response and persisted unredacted in the connection audit',
      evidence: 'Real POST begin -> GET callback with a valid state and error=<synthetic ghp_... token>; before SW-399 HTTP 502 error.details.providerError and plugin-connections.json scope[].state.audit[] authorization_failed.providerError equalled the token. SW-399 routes the value through sanitizeProviderError before outcome.details/recordAudit and on hydration.',
      impact: 'Resolved: the credential-shaped value is now replaced by the generic provider_error code in the response and persisted audit.',
      remedy: 'Fixed by SW-399 in packages/shall-plugins/src/connection-lifecycle.js; regression asserted by this test and the SW-399 redaction tests.',
      status: 'FIXED by SW-399 — regression test updated to assert redaction',
    });
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// FINDING F2 — FIXED by SW-424: the real v3-client Health Center now derives
// the chosen connection with the canonical expiry/revoked/reauth rules. A
// runtime Connected record with a past credentialExpiresAt and revoked-marker
// variants report "Authentication Expired" in both the canonical evaluator and
// the real client (never Verified).
// ===========================================================================
test('SW-382/P1-06 FINDING F2 (fixed by SW-424): canonical evaluator and the real v3-client Health Center both report Authentication Expired for a past credentialExpiresAt and for revoked markers', async () => {
  const verify = fixtureVerify();
  verify.github = async ({ flow }) => ({
    identity: { subject: 'w382-p106-github-subject', displayName: 'W382 P106 GitHub Owner', username: 'w382-p106-github' },
    grantedScopes: [...flow.scopes.requested],
    credentials: { accessToken: 'w382-fixture-already-expired-access-token' },
    expiresIn: 0,
  });
  const vault = memoryVault();
  const ctx = bootRuntime({
    pluginConnectionFlows: fixtureFlows(), pluginConnectionVerify: verify, pluginConnectionVaultFactory: vault.factory,
  });
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const done = await completeFixtureConnection(ctx, owner.cookie, 'github');
    assert.equal(done.status, 'Connected', 'the lifecycle still reports Connected: it does not reject an already-expired credential');
    const surface = await readOwnerSurface(ctx, owner.cookie);
    const gh = surface.connections.connections.find((c) => c.providerId === 'github');
    assert.ok(gh, 'github connection record exists');
    assert.equal(gh.status, 'Connected');
    assert.ok(gh.credentialExpiresAt, 'the runtime record carries credentialExpiresAt');
    assert.ok(Date.parse(gh.credentialExpiresAt) <= Date.now(), 'the runtime-produced credential expiry is already in the past');

    const now = new Date(Date.now() + 60_000).toISOString();
    const expiredReport = buildReport(surface, { now });
    const expiredRow = expiredReport.rows.find((r) => r.id === 'github');
    assert.equal(expiredRow.state, 'expired', 'canonical evaluator uses credentialExpiresAt with explicit now');
    assert.equal(expiredRow.reason, 'credential_expired');
    assert.equal(expiredRow.stateLabel, 'Authentication Expired');

    const expiredUi = createUiHarness(surface, { workspaceId: surface.workspaceId, isInstanceOwner: true });
    const expiredModel = await expiredUi.openHealthCenter();
    // FIXED by SW-424: the real client uses the canonical derivation, so the
    // past credentialExpiresAt is Authentication Expired, never Verified.
    const expiredUiRow = expiredModel.rows.find((r) => r.id === 'github');
    assert.equal(expiredUiRow.state, 'expired', 'client now reports the expired credential as Authentication Expired');
    assert.equal(expiredUiRow.stateLabel, 'Authentication Expired');
    assert.equal(expiredUiRow.connectionState?.state, 'expired');
    assert.equal(expiredUiRow.connectionState?.reason, 'credential_expired');
    assert.equal(expiredUiRow.verification.live, false, 'expired is never live verified');
    assert.equal(expiredModel.liveVerifiedCount, 5, 'an expired credential does not change the retained 5/40 catalog live receipts');

    // Revoked markers recognised by the canonical evaluator (same real record shape).
    const variants = {
      credentialStateRevoked: (record) => { record.credentialState = 'revoked'; },
      errorCodeCredentialRevoked: (record) => { record.errorCode = 'credential_revoked'; },
      revokedFlag: (record) => { record.revoked = true; },
    };
    const variantObserved = {};
    for (const [name, mutate] of Object.entries(variants)) {
      const connections = structuredClone(surface.connections);
      mutate(connections.connections.find((c) => c.providerId === 'github'));
      const core = buildReport(surface, { now, connections });
      const coreRow = core.rows.find((r) => r.id === 'github');
      assert.equal(coreRow.state, 'expired', `canonical evaluator honours revoked marker ${name}`);
      const ui = createUiHarness({ ...surface, connections }, { workspaceId: surface.workspaceId, isInstanceOwner: true });
      const model = await ui.openHealthCenter();
      const uiRow = model.rows.find((r) => r.id === 'github');
      assert.equal(uiRow.state, 'expired', `real client honours revoked marker ${name} (never Verified)`);
      assert.equal(uiRow.connectionState?.state, 'revoked', `canonical revoked state exposed for ${name}`);
      assert.equal(uiRow.connectionState?.label, 'Access Revoked', `honest canonical label for ${name}`);
      assert.equal(model.liveVerifiedCount, 5, `revoked marker ${name} does not change the 5/40 live receipts`);
      variantObserved[name] = { coreState: coreRow.state, coreReason: coreRow.reason, uiState: uiRow.state, uiConnectionState: uiRow.connectionState?.state, uiLabel: uiRow.connectionState?.label };
    }
    assert.equal(expiredRow.liveVerification.verified, false);
    assert.equal(expiredReport.summary.liveVerifiedCount, 5);

    EVIDENCE.observations.credentialValidityDivergence = {
      runtimeRecord: { status: gh.status, credentialExpiresAt: gh.credentialExpiresAt, expiryInPast: true },
      canonical: { state: expiredRow.state, reason: expiredRow.reason },
      ui: { state: expiredUiRow.state, stateLabel: expiredUiRow.stateLabel, connectionState: expiredUiRow.connectionState?.state, reason: expiredUiRow.connectionState?.reason },
      revokedVariants: variantObserved,
      fixedBy: 'SW-424 — v3-client derives the chosen connection with the canonical state contract',
    };
    EVIDENCE.findings.push({
      id: 'SW-382-F2',
      severity: 'medium',
      title: 'FIXED by SW-424 — Health Center UI now honours credentialExpiresAt and revoked markers via the canonical connection state',
      evidence: 'After SW-424: a runtime-produced Connected GitHub record with credentialExpiresAt in the past is state=expired (reason credential_expired) in evaluatePluginHealth and now state=expired (connectionState.state=expired, stateLabel Authentication Expired) in the real v3-client Health Center VM. Cloned revoked-marker records (credentialState:revoked, errorCode:credential_revoked, revoked:true) are expired in the core and now expired in the UI with connectionState.state=revoked / label Access Revoked. Retained catalog live receipts stay 5/40 in all cases.',
      impact: 'Before the fix, after a credential TTL elapsed while the lifecycle had not yet refreshed/marked Reconnect required, the Health Center could show a green Verified state for an expired credential.',
      remedy: 'Fixed by SW-424 in apps/local-runtime/src/v3-client.js: derivePluginHealthRow now uses the canonical connection-state rules (expiry inclusive boundary, revoked, reauth, missing/invalid/unclocked expiry -> Unknown) and never falls through to Verified. Regression asserted by this test and v10-p106-plugin-health-ui-canonical.test.js.',
      status: 'FIXED by SW-424 — regression assertions now expect Authentication Expired / revoked (never Verified)',
    });
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});

// ===========================================================================
// 10. Wiring/live-count status — SW-521 wired the owner-only aggregate
//     plugin-health route through v7PluginHealthWiring.js; the pure evaluator
//     is still not imported by app.js; the 5/40 "live verified" count is the
//     dated catalog snapshot, not a fresh live measurement.
// ===========================================================================
test('SW-382/P1-06 wiring (SW-521): GET /api/v1/plugins/health is the owner-only wired 200 route; app.js still does not import the pure evaluator; 5/40 comes from the 2026-12-21 catalog snapshot while installed plugin count is 0', async () => {
  assert.equal(APP_SOURCE.includes('evaluatePluginHealth'), false, 'the pure evaluator is not wired into app.js');
  assert.equal(APP_SOURCE.includes('pluginHealth.js'), false, 'app.js does not import pluginHealth.js');
  assert.equal(/['"`]\/api\/v1\/plugins\/health['"`]/.test(APP_SOURCE), false, 'the aggregate plugin-health route literal stays in the wiring/route modules');
  assert.equal(APP_SOURCE.includes('registerV7PluginHealthRoute'), true, 'app.js registers the plugin health wiring helper');
  assert.equal(UI_SOURCE.includes("api('/api/v1/plugins/adapters/status')"), true, 'the client composes state from the four real source routes');

  const ctx = bootRuntime();
  try {
    await prepareAccounts(ctx);
    const owner = await signIn(ctx.runtime.app);
    const aggregate = await req(ctx.runtime.app, 'GET', '/api/v1/plugins/health', { cookie: owner.cookie });
    assert.equal(aggregate.status, 200);
    assertNoStore(aggregate, 'wired plugin health');
    assert.equal(aggregate.json?.ok, true);
    assert.equal(aggregate.json?.schema, 'shall.pluginHealthRoute.v1');
    assert.equal(aggregate.json?.readOnly, true);
    assert.deepEqual(aggregate.json?.scope, { workspaceId: ctx.workspaceId });
    assert.equal(aggregate.json?.report?.catalogCount, 40);
    assert.equal(aggregate.json?.report?.rows?.length, 40);
    assert.equal(aggregate.json?.report?.summary?.liveVerifiedCount, 5);
    assert.equal(aggregate.json?.report?.summary?.acceptedLiveReceipts, 5, 'the 5 accepted receipts come only from the dated catalog snapshot');
    assert.equal(aggregate.json?.provenance?.sources?.installed?.plugins, 0, 'owner installed-plugin count is 0 in the fresh temp runtime');
    assert.equal(aggregate.json?.report?.sources?.find((s) => s.source === 'operations')?.status, 'missing');
    assert.equal(aggregate.json?.provenance?.sources?.liveEvidence?.status, 'ok');
    const surface = await readOwnerSurface(ctx, owner.cookie);
    const report = buildReport(surface);
    assert.equal(surface.catalog.asOf, '2026-12-21', 'the live-verified flags are dated catalog snapshot metadata');
    assert.equal(report.summary.liveVerifiedCount, 5);
    assert.equal(report.summary.acceptedLiveReceipts, 5, 'the 5 accepted receipts come only from liveReceiptsFromCatalogSnapshot');
    assert.equal(surface.installed.plugins.length, 0, 'owner installed-plugin count is 0 in the fresh temp runtime');
    assert.equal(report.sources.find((s) => s.source === 'operations').status, 'missing');
    assert.equal(report.sources.find((s) => s.source === 'liveEvidence').status, 'ok');
    EVIDENCE.observations.wiringAndLiveCount = {
      aggregateHealthRoutePresent: true,
      aggregateProbe: {
        path: '/api/v1/plugins/health', status: aggregate.status,
        schema: aggregate.json?.schema, rows: aggregate.json?.report?.rows?.length,
        liveVerifiedCount: aggregate.json?.report?.summary?.liveVerifiedCount,
      },
      evaluatorImportedByAppJs: false,
      clientSourceRoutes: ['GET /api/v1/plugins/catalog', 'GET /api/v1/plugins/adapters/status', 'GET /api/v1/plugins/connections', 'GET /api/v1/plugins'],
      catalogAsOf: '2026-12-21',
      liveVerifiedCount: 5,
      acceptedLiveReceipts: 5,
      installedPluginsInFreshRuntime: 0,
      operationsSourceStatus: 'missing',
    };
  } finally { try { ctx.runtime.db.close(); } catch { /* closed */ } }
});
