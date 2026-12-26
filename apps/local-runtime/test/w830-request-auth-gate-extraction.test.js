// APPJS-EXTRACTION-5 — focused static, decision-matrix and real-HTTP tests for
// the central request authorization gate moved from app.js (e9bf83cc,
// authGateAuthorizeRequest 1,429 lines) to requestAuthGate.js.
//
// The module owns the same policy block, order and fixed 401/403 bodies. app.js
// keeps one createRequestAuthGate(deps) call at the original definition point
// and one `await authGateAuthorizeRequest(c, context)` at the original central
// app.use('*') auth middleware point. The 22 early dependencies are passed by
// value; the 3 plugin-connection helpers (declared later in createApp) are
// getter properties read from deps at request time.
//
// Synthetic in-memory SQLite and the in-repo loopback test IdP only. The
// decision matrix captures middleware/gate decisions (handlers are replaced by
// a 200 sentinel in the Hono match result), so no route handler side effects
// run during the 42-prefix x 6-method x 3-principal sweep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createRequestAuthGate } from '../src/requestAuthGate.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const GATE = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
const MATRIX = JSON.parse(readFileSync(new URL('./w830-request-auth-gate-matrix.fixture.json', import.meta.url), 'utf8'));
const count = (text, needle) => text.split(needle).length - 1;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;

// Measured before extraction at clean e9bf83cc (app.js 16,148 lines / 988,837 B
// / 4b441ffdf162…; createApp 15,422 lines; gate 2,247-3,675 = 1,429 lines).
const APP_LINES_BEFORE = 16148;
const APP_BYTES_BEFORE = 909646;
const APP_SHA_BEFORE = '8b463a42baecb36ce1be9879a9bb34bbeac079a26a1ddcfc92666d13f672c428';
const CREATE_APP_LINES_BEFORE = 15422;
const APP_LINES_AFTER = 14733;
const APP_BYTES_AFTER = 909646;
const APP_SHA_AFTER = '8b463a42baecb36ce1be9879a9bb34bbeac079a26a1ddcfc92666d13f672c428';
const CREATE_APP_LINES_AFTER = 14006;
const GATE_MODULE_LINES = 1494;
const GATE_MODULE_BYTES = 83327;
const GATE_MODULE_SHA = 'cdfa096f738cee09a6b7f8bdc1bfbc03335baaa4d15baaa359db7817b642dc84';

// SHA-256 of the original gate block (const arrow line through `  };`) and of
// its 1,427-line interior (lines 2248-3674). The moved interior must stay
// byte-identical apart from the single appended late-deps destructure line.
const OLD_GATE_BLOCK_SHA = '0ec6070ebe4f76c1d58d9b63ba24a3d39e96c618cc21547186f9fe6d9e728a8a';
const OLD_GATE_BODY_SHA = '102e4540bdd90b4b7ec6e65f212baa4194d814c89d3958ca4de283c5e5cd62e7';

const IMPORT_LINE = "import { createRequestAuthGate } from './requestAuthGate.js'; // APPJS-EXTRACTION-5: request authorization gate at the original definition point";
const CALL_OPEN = '  const authGateAuthorizeRequest = createRequestAuthGate({';
const LATE_DEPS_LINE = '    const { pluginConnectionAttempts, pluginConnectionStateHash, pluginConnectionNowMs } = deps;';

// The 22 dependencies destructured once at factory construction. The other 3
// (pluginConnection*) are live getter properties read inside authorizeRequest.
const EARLY_DEPS = [
  'PrincipalAuthorizationError', 'authGateDeny', 'authIsInstanceOwner',
  'authorizeProjectGraphGate', 'authorizeProjectHealthGate',
  'authzApprovalTargetRequire', 'authzBacklogRequire', 'authzErrorResponse',
  'authzOrganizationIds', 'authzRequestProjectId', 'authzRequire',
  'authzRequireTenantCost', 'authzTenantCostAllowed', 'db', 'memoryRowIsRevoked',
  'modelEvolutionReviewAccessForRequest', 'ownerIdForRequest', 'principalAuthz',
  'templateHasVerifiedOwnership', 'templateManageableBySession',
  'templateRowOwnership', 'templateVisibleToSession',
];

function gateBodyFromModule() {
  const lines = GATE.split('\n');
  const start = lines.indexOf('  const authorizeRequest = async (c, ctx) => {');
  assert.ok(start > 0, 'authorizeRequest arrow found');
  assert.equal(lines[start + 1], LATE_DEPS_LINE);
  const end = lines.indexOf('  };', start);
  assert.ok(end > start + 2, 'authorizeRequest close found');
  return { lines, start, end, body: `${lines.slice(start + 2, end).join('\n')}\n` };
}

// ---------------------------------------------------------------------------
// 1. Static contract: same body, one factory call, one import, same call site.
// ---------------------------------------------------------------------------
test('APPJS-EXTRACTION-5 static: gate body is byte-identical, deps are the exact 25 outer names, app.js wires it at the original point', () => {
  // Moved body: only the single late-deps line is new inside the arrow.
  const { lines, start, end, body } = gateBodyFromModule();
  assert.equal(sha256(body), OLD_GATE_BODY_SHA, 'the moved decision body is byte-identical to the old app.js interior');
  assert.equal(lineCount(body), 1427);
  assert.equal(count(GATE, LATE_DEPS_LINE), 1, 'exactly one added late-deps read line');
  assert.equal(lines[start], '  const authorizeRequest = async (c, ctx) => {');
  assert.equal(lines[end], '  };');

  // No imports, no transport, no clock/random/env/network. The gate only
  // receives values (functions/env-free db handle) via deps.
  assert.equal((GATE.match(/^import /gm) ?? []).length, 0, 'requestAuthGate.js has zero imports');
  assert.equal((GATE.match(/^export /gm) ?? []).length, 1);
  assert.equal(count(GATE, 'export function createRequestAuthGate(deps) {'), 1);
  assert.equal(count(GATE, '  return { authorizeRequest };'), 1);
  for (const forbidden of [
    /from\s+['"][^'"]*app\.js['"]/, /\bnew\s+Hono\b/, /\bimport\s*\(/, /\brequire\s*\(/,
    /\bprocess\.env\b/, /\bDate\.now\b/, /\bMath\.random\b/, /\bfetch\s*\(/,
    /\bwriteFileSync\b/, /node:(?:fs|http|https|net|child_process)/,
  ]) assert.equal(forbidden.test(GATE), false, `gate module stays policy-only: ${forbidden}`);

  // Exact 25 dependencies: 22 destructured at construction + 3 late deps.
  const head = GATE.slice(GATE.indexOf('export function createRequestAuthGate(deps) {'), GATE.indexOf('  const authorizeRequest = async (c, ctx) => {'));
  const destructured = [...head.matchAll(/^    ([A-Za-z_$][\w$]*),$/gm)].map((m) => m[1]);
  assert.deepEqual(destructured, EARLY_DEPS, 'the 22 early deps are exactly the scanned outer names');
  assert.equal(destructured.length, 22);
  assert.equal(count(GATE, '= deps;'), 2, 'one factory destructure + one late-deps destructure');
  assert.equal(count(GATE, LATE_DEPS_LINE), 1);
  // The three plugin-connection identifiers are no longer free names: they are
  // locals of the per-request destructure and keep the same bare spellings in
  // the unchanged body (no method rename, no deps.* rewrite).
  for (const name of ['pluginConnectionAttempts', 'pluginConnectionStateHash', 'pluginConnectionNowMs']) {
    assert.ok(GATE.includes(name), `${name} still referenced`);
    assert.ok(body.includes(name), `${name} used by its original bare name in the moved body`);
    assert.equal(body.includes(`deps.${name}`), false, `${name} is not rewritten to deps.* in the body`);
  }

  // app.js: one import, one factory call, original name/call-site; old arrow
  // definition and gate body are gone (no dual path, no copied branch text).
  assert.equal(count(APP, IMPORT_LINE), 1);
  assert.equal(count(APP, 'createRequestAuthGate'), 2, 'one import binding + one call');
  assert.equal(count(APP, CALL_OPEN), 1);
  assert.equal(count(APP, 'const authGateAuthorizeRequest = async (c, ctx) => {'), 0);
  assert.equal(count(APP, 'await authGateAuthorizeRequest(c, context);'), 1);
  assert.equal(count(APP, "if (path === '/api/v1/help' || path.startsWith('/api/v1/help/'))"), 0,
    'gate branch body is not duplicated in app.js');
  assert.equal(APP.includes('release provenance is restricted to the instance owner'), false);
  assert.equal(APP.includes('this route is restricted to the instance owner until per-principal authorization is wired'), false);
  assert.equal(APP.includes('path === \'/api/v1/projects\''), false);

  // All 22 early deps + 3 late getters are wired in the call block.
  const callText = APP.slice(APP.indexOf(CALL_OPEN), APP.indexOf('  }).authorizeRequest;', APP.indexOf(CALL_OPEN)));
  for (const name of EARLY_DEPS) assert.ok(callText.includes(name), `app.js passes ${name}`);
  for (const name of ['pluginConnectionAttempts', 'pluginConnectionStateHash', 'pluginConnectionNowMs']) {
    assert.equal(count(callText, `get ${name}() { return ${name}; }`), 1, `${name} is a live getter`);
  }
  assert.equal(count(callText, 'get '), 3, 'exactly three getter properties');

  // The original app.use('*') central auth middleware and its call site remain
  // in app.js; the factory call replaces the old definition at that point.
  const useAt = APP.indexOf("app.use('*', async (c, next) => {");
  const factoryAt = APP.indexOf(CALL_OPEN);
  const callAt = APP.indexOf('await authGateAuthorizeRequest(c, context);');
  assert.ok(useAt > 0 && factoryAt > 0 && factoryAt < useAt, 'gate constructed before the central middleware');
  assert.ok(useAt < callAt, 'identical call ordering inside the original central middleware');
  assert.ok(callAt < APP.indexOf('await next();', useAt), 'gate denial still precedes next()');
});

// ---------------------------------------------------------------------------
// 2. Static contract: all 42 API prefixes / 102 path literals stayed in the move
// ---------------------------------------------------------------------------
test('APPJS-EXTRACTION-5 static: the moved gate still names the same 102 /api/v1 literals across 42 prefixes; representative paths come from that set', () => {
  const literals = [...new Set([...GATE.matchAll(/['"](\/api\/[^'"]+)['"]/g)].map((m) => m[1]))].sort();
  assert.equal(literals.length, 102, 'same 102 distinct API path literals as the e9bf83cc audit');
  const prefixes = [...new Set(literals.map((p) => p.split('/').slice(0, 4).join('/')))].sort();
  assert.equal(prefixes.length, 42, 'same 42 API prefixes as the e9bf83cc audit');
  assert.equal(MATRIX.representative.length, 42);
  assert.deepEqual(MATRIX.representative.map((r) => r.prefix), prefixes, 'the matrix covers exactly the 42 gate prefixes');
  for (const { path } of MATRIX.representative) assert.ok(literals.includes(path), `representative path is a gate literal: ${path}`);
  assert.equal(literals.filter((p) => p.startsWith('/api/v1/v7/')).length, 5);
  assert.deepEqual(literals.filter((p) => p.includes('release/provenance')), ['/api/v1/v7/release/provenance']);
  assert.deepEqual(literals.filter((p) => p.includes('plugin')), ['/api/v1/plugins/catalog', '/api/v1/plugins/connections', '/api/v1/plugins/connections/status']);
});

// ---------------------------------------------------------------------------
// 3. Direct gate unit checks: order, method handling, decode and live deps.
// ---------------------------------------------------------------------------
function fakeC(method, path, { query = {}, json = null } = {}) {
  return {
    req: {
      method, path,
      query: (key) => (Object.prototype.hasOwnProperty.call(query, key) ? query[key] : undefined),
      json: async () => json,
    },
  };
}
function gateDeps(overrides = {}) {
  return {
    PrincipalAuthorizationError: class PrincipalAuthorizationError extends Error {},
    authGateDeny: (c, status, code, message, extra = {}) => ({ denied: true, status, code, message, extra }),
    authIsInstanceOwner: (ctx) => Boolean(ctx && ctx.instanceOwner === true),
    authorizeProjectGraphGate: () => undefined,
    authorizeProjectHealthGate: () => undefined,
    authzApprovalTargetRequire: () => null,
    authzBacklogRequire: () => null,
    authzErrorResponse: (c, error) => { throw error; },
    authzOrganizationIds: () => [],
    authzRequestProjectId: () => null,
    authzRequire: () => null,
    authzRequireTenantCost: () => null,
    authzTenantCostAllowed: () => false,
    db: { prepare: () => ({ get: () => null, all: () => [] }) },
    memoryRowIsRevoked: () => false,
    modelEvolutionReviewAccessForRequest: () => ({ exists: false, readable: false, writable: false }),
    ownerIdForRequest: () => 'owner',
    principalAuthz: { authorize() {}, check() { return { allowed: false }; }, searchScope: () => ({ organizationIds: [] }) },
    templateHasVerifiedOwnership: () => false,
    templateManageableBySession: () => false,
    templateRowOwnership: () => null,
    templateVisibleToSession: () => false,
    pluginConnectionAttempts: new Map(),
    pluginConnectionStateHash: (value) => `hash:${value}`,
    pluginConnectionNowMs: () => 1_000_000,
    ...overrides,
  };
}
function buildGate(overrides = {}) {
  return createRequestAuthGate(gateDeps(overrides));
}

test('APPJS-EXTRACTION-5 unit: gate order and exact owner-only denials (release provenance, help, workspace-tree, remote-control, previews, catalog, emergency, unknown fallthrough)', async () => {
  const { authorizeRequest } = buildGate();
  const owner = { kind: 'session', instanceOwner: true, principal: { userId: 'owner-u', accountId: 'owner-a' } };
  const member = { kind: 'session', instanceOwner: false, principal: { userId: 'member-u', accountId: 'member-a' } };
  const deny = (result, status, code) => {
    assert.ok(result && result.denied, 'expected a denial');
    assert.equal(result.status, status);
    assert.equal(result.code, code);
    return result.message;
  };

  // Unknown / not-yet-wired route: fail closed for a non-owner; owner keeps legacy fallthrough.
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/w830-not-a-route'), member), 403, 'authz/route-not-wired'),
    'this route is restricted to the instance owner until per-principal authorization is wired');
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/w830-not-a-route'), owner), null);
  assert.equal(await authorizeRequest(fakeC('DELETE', '/api/v1/w830-not-a-route'), owner), null);

  // Release provenance: specific owner-only branch must run before the generic fallthrough.
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/v7/release/provenance'), member), 403, 'authz/route-not-wired'),
    'release provenance is restricted to the instance owner');
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/v7/release/provenance'), owner), null);
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/v7/provenance/x'), member), 403, 'authz/route-not-wired'),
    'this route is restricted to the instance owner until per-principal authorization is wired');

  // Help: owner + read only; non-owner (any method) and owner writes are 403 forbidden.
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/help'), owner), null);
  assert.equal(await authorizeRequest(fakeC('HEAD', '/api/v1/help/docs'), owner), null);
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/help'), member), 403, 'authz/forbidden'),
    'help is read-only and restricted to the instance owner');
  assert.equal(deny(await authorizeRequest(fakeC('POST', '/api/v1/help'), owner), 403, 'authz/forbidden'),
    'help is read-only and restricted to the instance owner');

  // Workspace-tree / remote-control / repairs owner-only branches.
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/workspace-tree'), member), 403, 'authz/route-not-wired'),
    'workspace tree is restricted to the instance owner');
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/workspace-tree'), owner), null);
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/remote-control/pair'), member), 403, 'authz/forbidden'),
    'remote control is restricted to the instance owner');
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/remote-control'), owner), null);
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/repairs/preview'), member), 403, 'authz/route-not-wired'),
    'repair controls are restricted to the instance owner');

  // Previews: requires a live session ctx kind; non-owner stays 403 previews-owner-only.
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/previews'), member), 403, 'authz/previews-owner-only'),
    'managed previews and browser control are restricted to the instance owner');
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/previews'), owner), null);
  assert.equal(deny(await authorizeRequest(fakeC('GET', '/api/v1/previews'), { instanceOwner: true, kind: 'device' }), 403, 'authz/previews-owner-only'),
    'managed previews and browser control are restricted to the instance owner',
    'a non-session context is refused even if the predicate says owner');

  // Plugins catalog: read-only shared metadata for any session; write falls through owner-only.
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/plugins/catalog'), member), null);
  assert.equal(await authorizeRequest(fakeC('HEAD', '/api/v1/plugins/catalog'), member), null);
  assert.equal(deny(await authorizeRequest(fakeC('POST', '/api/v1/plugins/catalog'), member), 403, 'authz/route-not-wired'),
    'this route is restricted to the instance owner until per-principal authorization is wired');

  // Emergency and capture/marketplace explicitly bypass the generic owner fallthrough
  // for their handlers' own per-resource authorization (any method).
  assert.equal(await authorizeRequest(fakeC('POST', '/api/v1/emergency/stop'), member), null);
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/emergency'), member), null);
  assert.equal(await authorizeRequest(fakeC('POST', '/api/v1/capture'), member), null);
  assert.equal(await authorizeRequest(fakeC('GET', '/api/v1/marketplace/listings'), member), null);
});

test('APPJS-EXTRACTION-5 unit: decoded ids and action mapping are unchanged; plugin-connection getter deps are read at request time', async () => {
  const calls = [];
  const gate = buildGate({
    authzRequire: (c, ctx, request) => { calls.push({ ctx, request }); return null; },
  });
  const member = { kind: 'session', instanceOwner: false, principal: { userId: 'member-u', accountId: 'member-a' } };
  await gate.authorizeRequest(fakeC('GET', '/api/v1/projects/p%5Fmissing/context'), member);
  assert.deepEqual(calls.at(-1).request, { type: 'project', id: 'p_missing', action: 'read' });
  await gate.authorizeRequest(fakeC('DELETE', '/api/v1/projects/p-2'), member);
  assert.deepEqual(calls.at(-1).request, { type: 'project', id: 'p-2', action: 'delete' });
  await gate.authorizeRequest(fakeC('POST', '/api/v1/workspaces/w-1/archive'), member);
  assert.deepEqual(calls.at(-1).request, { type: 'workspace', id: 'w-1', action: 'manage' });

  // pluginConnection* are late-bound getters in app.js. The factory reads them
  // from deps on every request (never a construction-time snapshot).
  let nowMs = 5_000;
  let attempts = new Map();
  const pluginDeps = gateDeps({
    authzRequire: (c, ctx, request) => { calls.push({ plugin: true, request }); return null; },
  });
  Object.defineProperty(pluginDeps, 'pluginConnectionAttempts', { enumerable: true, configurable: true, get: () => attempts });
  Object.defineProperty(pluginDeps, 'pluginConnectionStateHash', { enumerable: true, configurable: true, get: () => (v) => `hash:${v}` });
  Object.defineProperty(pluginDeps, 'pluginConnectionNowMs', { enumerable: true, configurable: true, get: () => () => nowMs });
  const pluginGate = createRequestAuthGate(pluginDeps);
  const callbackPath = '/api/v1/plugins/connections/conn-1/callback';
  attempts.set('hash:state-1', { expiresAtMs: 5_000 + 60_000, entry: { userKey: 'other-user', workspaceId: 'w-cb' } });
  const wrongUser = await pluginGate.authorizeRequest(fakeC('GET', callbackPath, { query: { state: 'state-1' } }), member);
  assert.equal(wrongUser.status, 403);
  assert.equal(wrongUser.code, 'authz/forbidden');
  assert.equal(wrongUser.message, 'this connection attempt belongs to another account');

  const rightCtx = { kind: 'session', instanceOwner: false, principal: { userId: 'other-user', accountId: 'member-a' } };
  const before = calls.length;
  assert.equal(await pluginGate.authorizeRequest(fakeC('GET', callbackPath, { query: { state: 'state-1' } }), rightCtx), null);
  assert.deepEqual(calls.at(-1).request, { type: 'workspace', id: 'w-cb', action: 'write' });
  assert.equal(calls.length, before + 1);

  // Getter liveness: replacing the map and moving the clock changes the next decision.
  attempts = new Map();
  assert.equal(await pluginGate.authorizeRequest(fakeC('GET', callbackPath, { query: { state: 'state-1' } }), rightCtx), null);
  assert.equal(calls.length, before + 1, 'an absent live map entry never authorizes a workspace');
  nowMs = 5_000_000;
  attempts.set('hash:state-2', { expiresAtMs: 1, entry: { userKey: 'other-user', workspaceId: 'w-cb' } });
  assert.equal(await pluginGate.authorizeRequest(fakeC('GET', callbackPath, { query: { state: 'state-2' } }), rightCtx), null,
    'an entry past lifecycle retention is left for the handler state_mismatch outcome (never an authz oracle)');
  assert.equal(calls.length, before + 1, 'an expired entry never authorizes a workspace');
});

// ---------------------------------------------------------------------------
// 4. Full 42-prefix x 6-method x 3-principal decision matrix vs the frozen
//    pre-extraction snapshot (real createApp + loopback IdP; handlers stubbed
//    to a 200 sentinel so no handler side effect can occur).
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w830test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w830-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w830-owner', email: 'w830-owner@example.invalid', email_verified: true,
  name: 'W830 Owner', picture: 'https://example.invalid/w830-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w830-other', email: 'w830-other@example.invalid', email_verified: true,
  name: 'W830 Other', picture: 'https://example.invalid/w830-other.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});
async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, OTHER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}
function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  return app.request(`http://localhost${path}`, init);
}
async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start sets the binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback sets the session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w830-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w830-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w830-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w830_second';
  const userId = 'u_w830_second_owner';
  const workspaceId = 'w_w830_second';
  const projectId = 'p_w830_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W830 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w830-other@example.invalid', 'W830 Other Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W830 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W830 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}
async function withConfiguredRuntime(run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const runtime = createApp({
        dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider,
        pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });
        return await run(runtime, { owner, other, second });
      } finally {
        try { runtime.db.close(); } catch { /* already closed */ }
      }
    });
  } finally { await provider.close(); }
}

function stubEndpointHandlers(app) {
  const router = app.router;
  assert.equal(typeof router.match, 'function', 'Hono router.match is the documented test seam');
  const originalMatch = router.match.bind(router);
  router.match = (method, path) => {
    const result = originalMatch(method, path);
    if (!result || !Array.isArray(result[0])) return result;
    const patched = result[0].map((entry) => {
      const route = entry?.[0]?.[1];
      if (route && route.method && route.method !== 'ALL') {
        const sentinelHandler = (c) => c.text('__W830_GATE_ALLOW__', 200);
        return [[sentinelHandler, route], entry[1]];
      }
      return entry;
    });
    return [patched, result[1]];
  };
}
function matrixTag(observation) {
  if (observation.allow) return 'ALLOW';
  if (observation.noRoute) return 'NO_ROUTE';
  return `${observation.status}|${observation.code ?? ''}|${observation.error ?? ''}`;
}
async function captureGateMatrix(app, cookies) {
  const actual = {};
  let cells = 0;
  for (const { prefix, path } of MATRIX.representative) {
    actual[prefix] = {};
    for (const method of MATRIX.methods) {
      for (const principal of MATRIX.principals) {
        const hasBody = method !== 'GET' && method !== 'HEAD';
        const res = await app.request(`http://localhost${path}`, {
          method,
          headers: {
            ...(cookies[principal] ? { cookie: cookies[principal] } : {}),
            ...(hasBody ? { 'content-type': 'application/json' } : {}),
          },
          ...(hasBody ? { body: '{}' } : {}),
        });
        const text = await res.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* non-JSON */ }
        const obs = {
          status: res.status,
          code: parsed && typeof parsed === 'object' ? (parsed.code ?? null) : null,
          error: parsed && typeof parsed === 'object' ? (parsed.error ?? null) : null,
          allow: text === '__W830_GATE_ALLOW__',
          noRoute: res.status === 404 && text === '404 Not Found',
        };
        assert.ok(res.status < 500, `matrix cell must not 500: ${method} ${path} ${principal} -> ${res.status}`);
        actual[prefix][`${method}:${principal}`] = matrixTag(obs);
        cells += 1;
      }
    }
  }
  assert.equal(cells, 756);
  return actual;
}

test('APPJS-EXTRACTION-5 matrix: 42 prefixes x 6 methods x 3 principals equals the frozen pre-extraction decision snapshot (756 cells)', async () => {
  assert.equal(MATRIX.schema, 'shall.w830-request-auth-gate-matrix.v1');
  assert.equal(MATRIX.cellCount, 756);
  assert.deepEqual(MATRIX.methods, ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
  assert.deepEqual(MATRIX.principals, ['signedOut', 'nonOwner', 'owner']);
  assert.equal(Object.keys(MATRIX.expected).length, 42);

  await withConfiguredRuntime(async (runtime, { owner, other }) => {
    stubEndpointHandlers(runtime.app);
    const actual = await captureGateMatrix(runtime.app, {
      signedOut: null, nonOwner: other.cookie, owner: owner.cookie,
    });
    assert.deepEqual(actual, MATRIX.expected,
      'post-extraction gate decisions must equal the frozen e9bf83cc pre-extraction snapshot');
    assert.equal(sha256(JSON.stringify(actual)), sha256(JSON.stringify(MATRIX.expected)));
    // Snapshot sanity (do not turn this into a whole-matrix allow): the three
    // principal classes are genuinely distinct and every denial family survived.
    const tags = Object.values(actual).flatMap((cells) => Object.values(cells));
    assert.equal(tags.filter((t) => t === 'ALLOW').length, 84);
    assert.equal(tags.filter((t) => t === 'NO_ROUTE').length, 157);
    assert.equal(tags.filter((t) => t === '401|auth/not-signed-in|not signed in').length, 210);
    assert.ok(tags.some((t) => t === '403|authz/previews-owner-only|managed previews and browser control are restricted to the instance owner'));
    assert.ok(tags.some((t) => t === '403|authz/forbidden|help is read-only and restricted to the instance owner'));
    assert.ok(tags.some((t) => t === '403|authz/route-not-wired|workspace tree is restricted to the instance owner'));
    assert.ok(tags.some((t) => t === '403|authz/forbidden|remote control is restricted to the instance owner'));
  });
});

// ---------------------------------------------------------------------------
// 5. Real createApp HTTP cases (no handler stub): signed-out 401, non-owner
//    403 owner-only families, owner admitted, public health open, legacy open.
// ---------------------------------------------------------------------------
test('APPJS-EXTRACTION-5 HTTP: real createApp signed-out 401, non-owner owner-only 403s, owner admits, public/legacy unchanged', async () => {
  await withConfiguredRuntime(async (runtime, { owner, other, second }) => {
    const { app } = runtime;

    // Signed-out: the session gate refuses every protected data route with 401.
    for (const path of [
      '/api/v1/projects', '/api/v1/v7/policy/status', '/api/v1/help', '/api/v1/previews',
      '/api/v1/plugins', '/api/v1/workspace-tree', '/api/v1/remote-control', '/api/v1/state/summary',
    ]) {
      const res = await requestWithCookie(app, 'GET', path);
      assert.equal(res.status, 401, `signed-out GET ${path}`);
      assert.equal((await res.json()).code, 'auth/not-signed-in');
    }
    assert.equal((await requestWithCookie(app, 'POST', '/api/v1/projects', { body: {} })).status, 401);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/health')).status, 200, 'public health stays open');

    // Non-owner: allowed where the original gate delegates to w58/shared scope;
    // owner-only branches keep their exact 403 code + message.
    const otherProjects = await requestWithCookie(app, 'GET', '/api/v1/projects', { cookie: other.cookie });
    assert.equal(otherProjects.status, 200, 'non-owner project list is w58-filtered, not owner-only');
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/state/summary', { cookie: other.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/plugins/catalog', { cookie: other.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', `/api/v1/projects/${second.projectId}/context`, { cookie: other.cookie })).status, 200);

    const deniedCases = [
      ['GET', '/api/v1/v7/policy/status', 403, 'authz/route-not-wired'],
      ['GET', '/api/v1/plugins', 403, 'authz/route-not-wired'],
      ['GET', '/api/v1/workspace-tree', 403, 'authz/route-not-wired'],
      ['GET', '/api/v1/help', 403, 'authz/forbidden'],
      ['POST', '/api/v1/help', 403, 'authz/forbidden'],
      ['GET', '/api/v1/remote-control', 403, 'authz/forbidden'],
      ['GET', '/api/v1/previews', 403, 'authz/previews-owner-only'],
    ];
    for (const [method, path, status, code] of deniedCases) {
      const res = await requestWithCookie(app, method, path, { cookie: other.cookie, body: method === 'POST' ? {} : undefined });
      assert.equal(res.status, status, `non-owner ${method} ${path}`);
      assert.equal((await res.json()).code, code, `non-owner ${method} ${path} code`);
    }
    const helpDenied = await requestWithCookie(app, 'GET', '/api/v1/help', { cookie: other.cookie });
    assert.equal((await helpDenied.json()).error, 'help is read-only and restricted to the instance owner');
    const previewsDenied = await requestWithCookie(app, 'GET', '/api/v1/previews', { cookie: other.cookie });
    assert.equal((await previewsDenied.json()).error, 'managed previews and browser control are restricted to the instance owner');
    const wsDenied = await requestWithCookie(app, 'GET', '/api/v1/workspace-tree', { cookie: other.cookie });
    assert.equal((await wsDenied.json()).error, 'workspace tree is restricted to the instance owner');

    // A non-owner cannot attach a project to the owner's workspace (w58 authz).
    const steal = await requestWithCookie(app, 'POST', '/api/v1/projects', {
      cookie: other.cookie, body: { name: 'w830 stolen project', workspaceId: runtime.bootstrap.workspaceId },
    });
    assert.ok([403, 404].includes(steal.status), `non-owner owner-workspace project create got ${steal.status}`);
    assert.match(String((await steal.json()).code), /^authz\//);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE name = ?').get('w830 stolen project').n, 0);

    // Owner: the same branches admit (or reach the handler's own 404), and a
    // real owner write still succeeds through the extracted gate.
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/projects', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/v7/policy/status', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/help', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/workspace-tree', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/previews', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/plugins', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/plugins/catalog', { cookie: owner.cookie })).status, 200);
    assert.equal((await requestWithCookie(app, 'GET', '/api/v1/state/summary', { cookie: owner.cookie })).status, 200);
    const ownerRemote = await requestWithCookie(app, 'GET', '/api/v1/remote-control', { cookie: owner.cookie });
    assert.equal(ownerRemote.status, 404, 'owner passes the gate; the GET route itself does not exist');

    const created = await requestWithCookie(app, 'POST', '/api/v1/projects', {
      cookie: owner.cookie, body: { name: 'w830 owner gate project', workspaceId: runtime.bootstrap.workspaceId },
    });
    assert.equal(created.status, 201, `owner project create failed: ${await created.clone().text()}`);
    const projectId = (await created.json()).project.id;
    assert.ok(projectId);
    // The owner can read its new project; the non-owner never sees it via the
    // explicit owner project route (w58 authz not-found, no existence oracle).
    assert.equal((await requestWithCookie(app, 'GET', `/api/v1/projects/${projectId}/context`, { cookie: owner.cookie })).status, 200);
    const cross = await requestWithCookie(app, 'GET', `/api/v1/projects/${projectId}/context`, { cookie: other.cookie });
    assert.ok([403, 404].includes(cross.status));
  });

  // Legacy local mode (auth unconfigured): still open, gate middleware inactive.
  await withAuthEnv({}, async () => {
    const legacy = createApp({ dbPath: ':memory:', autoStartScheduler: false });
    try {
      assert.equal((await legacy.app.request('http://localhost/api/v1/projects')).status, 200);
      assert.equal((await legacy.app.request('http://localhost/api/v1/help')).status, 200);
    } finally { legacy.db.close(); }
  });
});
