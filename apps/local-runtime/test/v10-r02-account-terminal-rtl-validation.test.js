// SW-613 / V10 R02 — INDEPENDENT validation of the SW-604 terminal-account
// honesty fix (W598-F1) and the Arabic/RTL account-security + Steer fix
// (W598-F2), on top of fc419ba8.
//
// Validation only: this file edits no source and reuses no SW-604 test helper
// or assertion. It drives the real createApp() through the real central
// session gate with a loopback synthetic IdP (temp SQLite/dataDir) and, behind
// an opt-in env gate, the real Settings / account-security / Steer UI in
// headless Chromium at 1440 and 390 widths, EN and AR/RTL.
//
//   SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 \
//     node --test apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js
//
// Default run: the real-HTTP/temp-SQLite tests execute; the Chromium tests
// are skipped. Targeted + keychain-free only: no full `npm test`, no
// Keychain/SecureStore/credentials test or module is imported or run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { createV7AccountSecurityRouteHandler } from '../src/v7AccountSecurityWiring.js';
import { deleteAccount, ACCOUNT_SECURITY_ERROR_CODES } from '../../../packages/shall-product/src/accountSecurity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

const STATUS_PATH = '/api/v1/v7/account-security/status';
const ACTION_PATHS = Object.freeze({
  grantConsent: '/api/v1/v7/account-security/consent/grant',
  withdrawConsent: '/api/v1/v7/account-security/consent/withdraw',
  revoke: '/api/v1/v7/account-security/revoke',
  delete: '/api/v1/v7/account-security/delete',
});
const ACTION_NAMES = Object.freeze(Object.keys(ACTION_PATHS));
const CAPABILITY_NAMES = Object.freeze(['grantConsent', 'withdrawConsent', 'revoke', 'delete']);

const RUN_BROWSER = process.env.SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_BROWSER ? loadPlaywright() : null;
const BROWSER_SKIP = !RUN_BROWSER
  ? 'opt-in Chromium validation: set SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const CLIENT_ID = '1234567890-w613val.apps.googleusercontent.com';
const CLIENT_SECRET = 'w613-validation-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const REDIRECT_URI = 'http://127.0.0.1:43199/api/v1/auth/google/callback';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w613val-owner', email: 'w613val-owner@example.invalid', email_verified: true,
  name: 'W613 Validation Owner', picture: 'https://example.invalid/w613-owner.png',
});

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

// --- env isolation: never read/write a real SHALL_* setting or credential ----
async function withCleanEnv(run) {
  const saved = new Map();
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('SHALL_') || key === 'NODE_ENV') {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  }
  try {
    return await run();
  } finally {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_') || key === 'NODE_ENV') delete process.env[key];
    }
    for (const [key, value] of saved) process.env[key] = value;
  }
}

function setAuthEnv(redirectUri) {
  process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
  process.env.SHALL_GOOGLE_REDIRECT_URI = redirectUri;
  process.env.SHALL_AUTH_TEST_IDP = '1';
  process.env.SHALL_AUTH_TEST_DATA = '1';
  process.env.SHALL_OWNER_EMAIL = OWNER_USER.email;
  process.env.SHALL_OWNER_NAME = OWNER_USER.name;
}

async function startTestIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: process.env.SHALL_GOOGLE_REDIRECT_URI,
      clientSecret: CLIENT_SECRET, users: [OWNER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function cookieFromResponse(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return pair.slice(eq + 1).trim();
  }
  return null;
}

// Performs the real loopback IdP authorization-code flow against the real app.
// Returns the callback status/body and the resulting session cookie (if one
// was issued). A terminal account must NOT receive a fresh session.
async function beginSignIn(app, { params = {}, oldCookie = null, intent = null } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (oldCookie) headers.cookie = oldCookie;
  const body = intent ? { returnTo: '/v3', intent } : { returnTo: '/v3' };
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers, body: JSON.stringify(body),
  });
  const started = await startRes.json();
  assert.equal(startRes.status, 200, `IdP start failed: ${JSON.stringify(started)}`);
  const binding = cookieFromResponse(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackCookie = `shall_auth_binding=${binding}${oldCookie ? `; ${oldCookie}` : ''}`;
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: callbackCookie },
  });
  let callbackBody = null;
  try { callbackBody = await callbackRes.clone().json(); } catch { /* redirect or non-JSON */ }
  const session = cookieFromResponse(callbackRes, 'shall_web_session');
  return {
    startRes, callbackRes, status: callbackRes.status, body: callbackBody,
    cookie: session ? `shall_web_session=${session}` : null,
  };
}

async function signIn(app, options = {}) {
  const result = await beginSignIn(app, options);
  assert.equal(result.status, 302, `auth callback failed: status ${result.status} ${JSON.stringify(result.body)}`);
  assert.ok(result.cookie, 'auth callback must set a session cookie');
  return result.cookie;
}

async function linkIdentity(runtime, ownerUserId, subject, idempotencyKey) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w613-validation-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w613-validation-test-verified-identity' },
  });
}

function makeRuntime(dir, provider, dbFile = 'account-terminal-validation.db') {
  return createApp({
    dbPath: join(dir, dbFile), dataDir: dir, autoStartScheduler: false,
    authTestIdp: provider, pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
  });
}

async function closeRuntime(runtime) {
  if (!runtime) return;
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* none */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 150 }); } catch { /* already stopped */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
}

function apiFor(app, cookie = null) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data, headers: res.headers };
  };
  return {
    raw: call,
    get: (path, headers = {}) => call('GET', path, undefined, headers),
    post: (path, body, headers = {}) => call('POST', path, body ?? {}, headers),
    put: (path, body, headers = {}) => call('PUT', path, body ?? {}, headers),
    del: (path, headers = {}) => call('DELETE', path, undefined, headers),
  };
}

// Read-only complete snapshot of every row a refused/read-only call must not move.
function ledgerSnapshot(runtime) {
  const rows = (sql) => runtime.db.prepare(sql).all().map((row) => ({ ...row }));
  return {
    state: rows('SELECT account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision, updated_at FROM shall_account_security_state ORDER BY account_id'),
    revocations: rows('SELECT account_id, subject_ref, revoked_at, reason_code FROM shall_account_revocation ORDER BY account_id, subject_ref'),
    audit: rows('SELECT id, at, account_id, actor, action, consent_epoch_before, consent_epoch_after, revocation_epoch_before, revocation_epoch_after, revision_before, revision_after, detail_digest FROM shall_account_security_audit ORDER BY id'),
    commands: rows("SELECT key, value_json, updated_at FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%' ORDER BY key"),
  };
}
function snapJson(runtime) { return JSON.stringify(ledgerSnapshot(runtime)); }
function accountIdForUser(runtime, userId) {
  const row = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(userId);
  assert.ok(row, `account row must exist for ${userId}`);
  return row.id;
}
function stateRow(runtime, accountId) {
  return runtime.db.prepare('SELECT * FROM shall_account_security_state WHERE account_id = ?').get(accountId);
}
function accountRow(runtime, accountId) {
  return runtime.db.prepare('SELECT id, status FROM shall_accounts WHERE id = ?').get(accountId);
}
function sessionCount(runtime, accountId) {
  return runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions WHERE account_id = ?').get(accountId).c;
}

async function withRuntime(run) {
  return withCleanEnv(async () => {
    setAuthEnv(REDIRECT_URI);
    const provider = await startTestIdp();
    const dir = mkdtempSync(join(tmpdir(), 'shall-w613-r02-http-'));
    let runtime = null;
    try {
      runtime = makeRuntime(dir, provider);
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w613-link-owner');
      const ownerCookie = await signIn(runtime.app);
      const ctx = {
        dir, provider, ownerCookie,
        get runtime() { return runtime; },
        owner: () => apiFor(runtime.app, ownerCookie),
        anon: () => apiFor(runtime.app, null),
        api: (cookie) => apiFor(runtime.app, cookie),
        async restart() {
          await closeRuntime(runtime);
          runtime = makeRuntime(dir, provider);
          return runtime;
        },
      };
      return await run(ctx);
    } finally {
      await closeRuntime(runtime);
      try { await provider.close(); } catch { /* best effort */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  });
}

function assertTerminalCapabilitiesFalse(capabilities, context) {
  assert.ok(capabilities && typeof capabilities === 'object', `${context}: capabilities object expected`);
  for (const name of CAPABILITY_NAMES) {
    assert.equal(capabilities[name], false, `${context}: capabilities.${name} must be false in a terminal state`);
  }
  assert.deepEqual(Object.keys(capabilities).sort(), [...CAPABILITY_NAMES].sort(), `${context}: capability key set changed`);
}

function assertTerminalGateRefusal(res, lifecycle, context) {
  assert.equal(res.status, 403, `${context}: expected 403, got ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body?.code, 'principal/inactive', `${context}: code must stay principal/inactive`);
  assert.equal(res.body?.accountTerminal, true, `${context}: server-derived accountTerminal flag expected`);
  assert.equal(res.body?.lifecycleState, lifecycle, `${context}: lifecycleState must be the server lifecycle`);
  assert.equal(typeof res.body?.error, 'string');
  assert.equal(res.body?.capabilities, undefined, `${context}: a 403 must not carry a capabilities view`);
}

// ===========================================================================
// 1. Static contract (independent of the SW-604 static tests)
// ===========================================================================
test('SW-613 static: no account-security public path, terminal fields server-derived, revoked delete refused, AR dictionary covers every new UI key', () => {
  const appSource = readFileSync(resolve(HERE, '../src/app.js'), 'utf8');
  const clientSource = readFileSync(resolve(HERE, '../src/v3-client.js'), 'utf8');
  const wiringSource = readFileSync(resolve(HERE, '../src/v7AccountSecurityWiring.js'), 'utf8');
  const serviceSource = readFileSync(resolve(HERE, '../../../packages/shall-product/src/accountSecurity.js'), 'utf8');

  // No account-security path was made public.
  const publicBlock = appSource.slice(appSource.indexOf('const authPublicApiPaths = new Set(['), appSource.indexOf('const authPublicPaths = new Set(['));
  assert.ok(publicBlock.length > 0);
  assert.equal(publicBlock.includes('account-security'), false, 'no account-security path may be added to authPublicApiPaths');
  assert.equal((appSource.match(/registerV7AccountSecurityRoutes\(app,/g) || []).length, 1, 'exactly one owner-only account-security registration');

  // Terminal extra fields are derived from the failed session's account id and
  // the persisted ledger row, never from request input.
  const helperStart = appSource.indexOf('const accountSecurityTerminalForError');
  assert.ok(helperStart > 0, 'server-side terminal helper must exist');
  const helper = appSource.slice(helperStart, helperStart + 600);
  assert.match(helper, /error\?\.details\?\.accountId/, 'terminal helper reads the account id from the failed session error only');
  assert.match(helper, /shall_account_security_state/, 'terminal helper reads the persisted lifecycle row');
  assert.match(helper, /lifecycle_state === 'revoked' \|\| row\.lifecycle_state === 'deleted'/, 'only revoked/deleted are terminal');
  assert.equal(helper.includes('request'), false, 'terminal helper must not read request input');
  assert.match(appSource, /status === 403 \? \(\(\) => \{ const terminal = accountSecurityTerminalForError\(error\)/, 'only a 403 attaches the terminal fields');
  assert.match(appSource, /authGateDeny\(c, sessionFailure\.status, sessionFailure\.code, sessionFailure\.message, sessionFailure\.accountTerminal \?/, 'terminal fields flow into the central gate refusal');
  assert.match(appSource, /auth\/status[\s\S]{0,1800}accountTerminal: true, lifecycleState: terminal/, '/api/v1/auth/status must report the honest terminal cause');

  // Wiring: a terminal lifecycle advertises no delete capability.
  assert.match(wiringSource, /delete: ledger\.lifecycleState !== 'deleted' && ledger\.lifecycleState !== 'revoked'/, 'terminal capabilities.delete must be false');
  assert.match(wiringSource, /delete: ledger\.lifecycleState !== 'deleted' && ledger\.lifecycleState !== 'revoked'/, 'revoked must not advertise delete');
  // Service: revoke -> delete is refused with ACCOUNT_REVOKED.
  assert.match(serviceSource, /if \(current\.lifecycleState === 'revoked'\) \{\s*\n\s*fail\(ACCOUNT_SECURITY_ERROR_CODES\.ACCOUNT_REVOKED/, 'deleteAccount must refuse a revoked lifecycle');

  // Localization: every accSec*/steer*/accountTerminal* key used via uiText()/uiTextFmt() exists in the Arabic dictionary.
  const usedKeys = new Set();
  for (const m of clientSource.matchAll(/uiText(?:Fmt)?\(\s*['"]([a-zA-Z0-9_]+)['"]/g)) {
    if (/^(accSec|steer|accountTerminal)/.test(m[1])) usedKeys.add(m[1]);
  }
  assert.ok(usedKeys.size >= 80, `expected the new account-security/steer/terminal key family (${usedKeys.size})`);
  const arStart = clientSource.indexOf('const UI_TEXT_AR = {');
  const arEnd = clientSource.indexOf('\n};', arStart);
  const arBlock = clientSource.slice(arStart, arEnd);
  const missing = [...usedKeys].filter((key) => !new RegExp(`\\b${key}\\s*:`).test(arBlock));
  assert.deepEqual(missing, [], `Arabic dictionary is missing: ${missing.join(', ')}`);
  assert.equal(clientSource.includes('English only'), false, 'the old English-only disclaimer must be gone from the client');
});

// ===========================================================================
// 2. HTTP revoke -> fully terminal
// ===========================================================================
test('SW-613 HTTP revoke is terminal: capabilities all false, same session 403 principal/inactive+accountTerminal, auth/status honest, delete 409 account-revoked, zero writes, no resurrection', async () => {
  await withRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerUserId = ctx.runtime.bootstrap.owner.id;
    const ownerAccountId = accountIdForUser(ctx.runtime, ownerUserId);

    // Baseline: a live owner session may delete directly (non-terminal).
    const s0 = await owner.get(STATUS_PATH);
    assert.equal(s0.status, 200, JSON.stringify(s0.body));
    assert.equal(s0.body.schema, 'shall.v7AccountSecurity.v1');
    assert.equal(s0.body.ok, true);
    assert.equal(s0.body.terminal, false);
    assert.equal(s0.body.state.lifecycleState, 'active');
    assert.equal(s0.body.state.consentState, 'not_recorded');
    assert.equal(s0.body.state.revision, 1);
    assert.equal(s0.body.capabilities.grantConsent, true);
    assert.equal(s0.body.capabilities.withdrawConsent, false);
    assert.equal(s0.body.capabilities.revoke, true);
    assert.equal(s0.body.capabilities.delete, true, 'delete must be available before the account is terminal');
    assert.equal(s0.headers.get('cache-control'), 'no-store');

    // Anonymous must stay 401 and auth/status must not invent a terminal cause.
    const anon = ctx.anon();
    assert.equal((await anon.get(STATUS_PATH)).status, 401);
    const anonStatus = await anon.get('/api/v1/auth/status');
    assert.equal(anonStatus.status, 200);
    assert.equal(anonStatus.body.signedIn, false);
    assert.equal('accountTerminal' in anonStatus.body, false, 'anonymous auth/status must not carry accountTerminal');
    assert.equal('lifecycleState' in anonStatus.body, false);
    const garbage = await ctx.api('shall_web_session=not-a-real-session-token').get('/api/v1/auth/status');
    assert.equal(garbage.status, 200);
    assert.equal(garbage.body.signedIn, false);
    assert.equal('accountTerminal' in garbage.body, false);

    // Explicit revoke.
    const revoked = await owner.post(ACTION_PATHS.revoke,
      { confirm: true, expectedRevision: 1, commandId: 'sw613-terminal-revoke' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.applied, true);
    assert.equal(revoked.body.terminal, true);
    assert.equal(revoked.body.state.lifecycleState, 'revoked');
    assert.equal(revoked.body.state.revision, 2);
    assert.equal(revoked.body.state.consentEpoch, 0);
    assert.equal(revoked.body.state.revocationEpoch, 1);
    assertTerminalCapabilitiesFalse(revoked.body.capabilities, 'revoke response');
    assert.equal(revoked.body.audit.entries[0].action, 'account_revoked');
    assert.equal(revoked.body.audit.entries[0].actor, `owner:${ownerUserId}`);
    assert.ok(revoked.body.revoked.includes(`account:revoked:${ownerAccountId}:1`));
    assert.equal(revoked.body.reauth, null);
    assert.equal(accountRow(ctx.runtime, ownerAccountId).status, 'disabled', 'revoke disables the account row');

    const afterRevoke = snapJson(ctx.runtime);
    assert.equal(stateRow(ctx.runtime, ownerAccountId).lifecycle_state, 'revoked');

    // Every post-terminal request made with the same real session is refused
    // by the central gate with the server-derived terminal cause.
    const sameSessionGet = await owner.get(STATUS_PATH);
    assertTerminalGateRefusal(sameSessionGet, 'revoked', 'GET status after revoke');
    assert.equal(sameSessionGet.headers.get('cache-control'), 'no-store');
    // NOTE: /api/v1/auth/me is an auth route handled before the central gate.
    // It resolves the session itself and answers 401 (not signed in) rather
    // than the gated 403; it must still never report a signed-in terminal
    // session. This exact shape is recorded as an observation in the audit doc.
    const meAfterRevoke = await owner.get('/api/v1/auth/me');
    assert.ok([401, 403].includes(meAfterRevoke.status), `auth/me after revoke: ${meAfterRevoke.status}`);
    assert.notEqual(meAfterRevoke.body?.signedIn, true, 'auth/me must not report a terminal session as signed in');
    assert.equal(meAfterRevoke.body?.principal, undefined, 'auth/me must not expose a principal for a terminal account');
    for (const name of ACTION_NAMES) {
      const res = await owner.post(ACTION_PATHS[name], {
        confirm: true, expectedRevision: 2, commandId: `sw613-after-revoke-${name}`,
      });
      assertTerminalGateRefusal(res, 'revoked', `POST ${name} after revoke`);
    }
    // Spoofed body identity/state fields can never override the gate or the ledger.
    const spoofedBody = await owner.post(ACTION_PATHS.delete, {
      confirm: true, expectedRevision: 2, commandId: 'sw613-after-revoke-spoof',
      accountId: ownerAccountId, lifecycleState: 'active', actor: 'owner', epoch: 99,
    });
    assertTerminalGateRefusal(spoofedBody, 'revoked', 'body-spoofed delete after revoke');
    // A self-asserted identity header is rejected globally (before the gate).
    const spoofed = await owner.post(ACTION_PATHS.delete, {
      confirm: true, expectedRevision: 2, commandId: 'sw613-after-revoke-spoof-header',
    }, { 'x-shall-owner': 'true' });
    assert.ok([400, 403].includes(spoofed.status), `spoofed header request must be refused (got ${spoofed.status})`);
    assert.notEqual(spoofed.body?.accountTerminal, false);
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'every post-revoke refusal must write nothing');

    // /api/v1/auth/status is honest for the terminal cookie and leaks no identity.
    const authStatus = await owner.get('/api/v1/auth/status');
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.signedIn, false);
    assert.equal(authStatus.body.accountTerminal, true);
    assert.equal(authStatus.body.lifecycleState, 'revoked');
    assert.equal(authStatus.body.configured, true);
    assert.equal(authStatus.body.testMode, true);
    assert.equal(authStatus.body.user, undefined, 'auth/status must not expose a user for a terminal account');
    assert.equal(JSON.stringify(authStatus.body).includes('google-sub-w613val-owner'), false);
    assert.equal(JSON.stringify(authStatus.body).includes('shall_web_session'), false);
    assert.equal(authStatus.headers.get('cache-control'), 'no-store');

    // DELETE after revoke is refused with 409 account-security/account-revoked
    // at the real HTTP handler (the central gate refuses the same session first).
    const handler = createV7AccountSecurityRouteHandler({
      db: ctx.runtime.db, isOwner: async () => true, now: () => Date.now(),
    });
    const authContext = {
      kind: 'session',
      principal: { userId: ownerUserId, accountId: ownerAccountId, status: 'active' },
      session: { id: 'sw613-handler-session', accountId: ownerAccountId, createdAt: new Date().toISOString() },
    };
    const invoke = (operation, method, body) => handler({ operation, method, authContext, body, bodyValid: true });
    const handlerStatus = await invoke('status', 'GET', undefined);
    assert.equal(handlerStatus.status, 200);
    assert.equal(handlerStatus.body.terminal, true);
    assert.equal(handlerStatus.body.state.lifecycleState, 'revoked');
    assertTerminalCapabilitiesFalse(handlerStatus.body.capabilities, 'handler status after revoke');
    const handlerDelete = await invoke('delete', 'POST', {
      confirm: true, expectedRevision: 2, commandId: 'sw613-handler-delete-after-revoke',
    });
    assert.equal(handlerDelete.status, 409, JSON.stringify(handlerDelete.body));
    assert.equal(handlerDelete.body.code, 'account-security/account-revoked');
    for (const name of ['grantConsent', 'withdrawConsent']) {
      const res = await invoke(name, 'POST', { confirm: true, expectedRevision: 2, commandId: `sw613-handler-${name}` });
      assert.equal(res.status, 409, `${name} must be refused after revoke`);
      assert.equal(res.body.code, 'account-security/account-revoked');
    }
    const handlerRevokeAgain = await invoke('revoke', 'POST', { confirm: true, expectedRevision: 2, commandId: 'sw613-handler-revoke-again' });
    assert.equal(handlerRevokeAgain.status, 409);
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'handler-level refusals must write nothing');

    // Service-level deleteAccount also refuses revoked with ACCOUNT_REVOKED.
    assert.throws(
      () => deleteAccount(ctx.runtime.db, { accountId: ownerAccountId, actor: `owner:${ownerUserId}`, at: new Date().toISOString() }),
      (error) => error && error.code === ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED,
      'deleteAccount(revoked) must fail with ACCOUNT_REVOKED',
    );
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'service-level refusal writes nothing');

    // Persistence never resurrects or deletes the tombstone.
    assert.throws(() => ctx.runtime.db.prepare('UPDATE shall_account_security_state SET lifecycle_state = ? WHERE account_id = ?').run('active', ownerAccountId), /terminal/i);
    assert.throws(() => ctx.runtime.db.prepare('DELETE FROM shall_account_security_state WHERE account_id = ?').run(ownerAccountId), /permanent/i);
    assert.equal(snapJson(ctx.runtime), afterRevoke);

    // A fresh real sign-in attempt cannot mint a session for the terminal account.
    const sessionsBefore = sessionCount(ctx.runtime, ownerAccountId);
    const retry = await beginSignIn(ctx.runtime.app, { oldCookie: ctx.ownerCookie });
    assert.equal(retry.status, 403, `sign-in after revoke must fail: ${JSON.stringify(retry.body)}`);
    assert.equal(retry.body?.code, 'account/inactive');
    assert.equal(retry.cookie, null, 'no new session cookie may be issued for a terminal account');
    assert.equal(sessionCount(ctx.runtime, ownerAccountId), sessionsBefore, 'no session row may be created for a terminal account');
    assert.equal(snapJson(ctx.runtime), afterRevoke);

    // Reopen the same temp DB (new createApp, no in-memory state carried over):
    // the old cookie still reports the honest terminal cause.
    await ctx.restart();
    const reopened = ctx.api(ctx.ownerCookie);
    assertTerminalGateRefusal(await reopened.get(STATUS_PATH), 'revoked', 'GET status after restart');
    const reopenedStatus = await reopened.get('/api/v1/auth/status');
    assert.equal(reopenedStatus.status, 200);
    assert.equal(reopenedStatus.body.signedIn, false);
    assert.equal(reopenedStatus.body.accountTerminal, true);
    assert.equal(reopenedStatus.body.lifecycleState, 'revoked');
    const retryAfterRestart = await beginSignIn(ctx.runtime.app, { oldCookie: ctx.ownerCookie });
    assert.equal(retryAfterRestart.status, 403);
    assert.equal(retryAfterRestart.cookie, null);
    assert.equal(snapJson(ctx.runtime), afterRevoke);

    // Even a raw DB flip of the mirrored account row cannot resurrect the
    // session: the terminal security lifecycle is checked independently.
    ctx.runtime.db.prepare('UPDATE shall_accounts SET status = ? WHERE id = ?').run('active', ownerAccountId);
    assertTerminalGateRefusal(await reopened.get(STATUS_PATH), 'revoked', 'GET status after account-row flip');
    const flippedAuthStatus = await reopened.get('/api/v1/auth/status');
    assert.equal(flippedAuthStatus.body.signedIn, false);
    assert.equal(flippedAuthStatus.body.accountTerminal, true);
    assert.equal(flippedAuthStatus.body.lifecycleState, 'revoked');
    assert.throws(
      () => new AccountMigrationService(ctx.runtime.db).createSession({ accountId: ownerAccountId }),
      (error) => error && error.code === 'account/inactive' && /terminal/i.test(error.message),
      'createSession must refuse the terminal lifecycle even when the account row is active',
    );
    assert.equal(sessionCount(ctx.runtime, ownerAccountId), sessionsBefore, 'no session may be minted via the service either');
  });
});

// ===========================================================================
// 3. HTTP direct delete from a non-terminal account still works
// ===========================================================================
test('SW-613 HTTP direct delete from non-terminal works: 200 deleted + terminal, capabilities all false, same-session 403, auth/status honest, post-delete 409 account-deleted, zero writes', async () => {
  await withRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerUserId = ctx.runtime.bootstrap.owner.id;
    const ownerAccountId = accountIdForUser(ctx.runtime, ownerUserId);

    const s0 = await owner.get(STATUS_PATH);
    assert.equal(s0.status, 200);
    assert.equal(s0.body.state.lifecycleState, 'active');
    assert.equal(s0.body.state.consentState, 'not_recorded');
    assert.equal(s0.body.capabilities.delete, true);

    const deleted = await owner.post(ACTION_PATHS.delete,
      { confirm: true, expectedRevision: 1, commandId: 'sw613-terminal-delete-direct' });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.applied, true);
    assert.equal(deleted.body.terminal, true);
    assert.equal(deleted.body.state.lifecycleState, 'deleted');
    assert.equal(deleted.body.state.revision, 2);
    assert.equal(deleted.body.state.consentEpoch, 0);
    assert.equal(deleted.body.state.revocationEpoch, 1);
    assertTerminalCapabilitiesFalse(deleted.body.capabilities, 'delete response');
    assert.equal(deleted.body.audit.entries[0].action, 'account_deleted');
    assert.equal(deleted.body.audit.entries[0].actor, `owner:${ownerUserId}`);
    assert.ok(deleted.body.revoked.includes(`account:deleted:${ownerAccountId}:1`));
    assert.equal(deleted.body.reauth, null);
    assert.equal(accountRow(ctx.runtime, ownerAccountId).status, 'disabled');

    const afterDelete = snapJson(ctx.runtime);
    const sameSessionGet = await owner.get(STATUS_PATH);
    assertTerminalGateRefusal(sameSessionGet, 'deleted', 'GET status after direct delete');
    for (const name of ACTION_NAMES) {
      const res = await owner.post(ACTION_PATHS[name], {
        confirm: true, expectedRevision: 2, commandId: `sw613-after-delete-${name}`,
      });
      assertTerminalGateRefusal(res, 'deleted', `POST ${name} after direct delete`);
    }
    const authStatus = await owner.get('/api/v1/auth/status');
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.signedIn, false);
    assert.equal(authStatus.body.accountTerminal, true);
    assert.equal(authStatus.body.lifecycleState, 'deleted');
    assert.equal(snapJson(ctx.runtime), afterDelete, 'all post-delete refusals must write nothing');

    // The ungated handler reports the honest terminal conflict for every action.
    const handler = createV7AccountSecurityRouteHandler({ db: ctx.runtime.db, isOwner: async () => true, now: () => Date.now() });
    const authContext = {
      kind: 'session',
      principal: { userId: ownerUserId, accountId: ownerAccountId, status: 'active' },
      session: { id: 'sw613-deleted-handler-session', accountId: ownerAccountId, createdAt: new Date().toISOString() },
    };
    for (const name of ACTION_NAMES) {
      const result = await handler({
        operation: name, method: 'POST', authContext,
        body: { confirm: true, expectedRevision: 2, commandId: `sw613-deleted-handler-${name}` }, bodyValid: true,
      });
      assert.equal(result.status, 409, `${name} after delete must be 409: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.code, 'account-security/account-deleted');
    }
    assert.equal(snapJson(ctx.runtime), afterDelete, 'handler refusals after delete write nothing');

    // No resurrection at the DB level; no fresh session through the real IdP.
    assert.throws(() => ctx.runtime.db.prepare('UPDATE shall_account_security_state SET lifecycle_state = ? WHERE account_id = ?').run('active', ownerAccountId), /terminal/i);
    const retry = await beginSignIn(ctx.runtime.app);
    assert.equal(retry.status, 403);
    assert.equal(retry.cookie, null);
    assert.equal(snapJson(ctx.runtime), afterDelete);
  });
});

// ===========================================================================
// 4. Non-terminal inactive vs terminal: the additive fields stay honest
// ===========================================================================
test('SW-613 HTTP additive terminal fields are absent for a merely inactive account: 403 principal/inactive without accountTerminal/lifecycleState, auth/status not terminal, and the session still works after reactivation', async () => {
  await withRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerAccountId = accountIdForUser(ctx.runtime, ctx.runtime.bootstrap.owner.id);
    assert.equal((await owner.get(STATUS_PATH)).status, 200);

    // A non-terminal account row is disabled only at shall_accounts.status.
    ctx.runtime.db.prepare('UPDATE shall_accounts SET status = ? WHERE id = ?').run('disabled', ownerAccountId);
    const status = await owner.get(STATUS_PATH);
    assert.equal(status.status, 403, JSON.stringify(status.body));
    assert.equal(status.body.code, 'principal/inactive');
    assert.equal(status.body.accountTerminal, undefined, 'a merely inactive account is not terminal');
    assert.equal(status.body.lifecycleState, undefined, 'a merely inactive account has no terminal lifecycle');
    const authStatus = await owner.get('/api/v1/auth/status');
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.signedIn, false);
    assert.equal(authStatus.body.accountTerminal, undefined);
    assert.equal(authStatus.body.lifecycleState, undefined);
    assert.equal(stateRow(ctx.runtime, ownerAccountId).lifecycle_state, 'active', 'no lifecycle row mutation happened');

    // Reactivation restores the very same cookie: nothing was made terminal.
    ctx.runtime.db.prepare('UPDATE shall_accounts SET status = ? WHERE id = ?').run('active', ownerAccountId);
    const again = await owner.get(STATUS_PATH);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.state.lifecycleState, 'active');
    assert.equal(again.body.terminal, false);
  });
});

// ===========================================================================
// Chromium helpers (real Settings / account-security / Steer UI; opt-in)
// ===========================================================================
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function withBrowserRuntime(run) {
  return withCleanEnv(async () => {
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    setAuthEnv(`${base}/api/v1/auth/google/callback`);
    const provider = await startTestIdp();
    const dir = mkdtempSync(join(tmpdir(), 'shall-w613-r02-ui-'));
    let runtime = null; let server = null;
    try {
      runtime = createApp({
        dbPath: join(dir, 'account-terminal-ui-validation.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
      });
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w613-ui-link-owner');
      const { serve } = await import('@hono/node-server');
      server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
      await once(server, 'listening');
      return await run({ runtime, base });
    } finally {
      try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
      await closeRuntime(runtime);
      try { await provider.close(); } catch { /* best effort */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  });
}

function trackAccountSecurity(page) {
  const requests = [];
  page.on('request', (req) => {
    let url; try { url = new URL(req.url()); } catch { return; }
    if (!url.pathname.startsWith('/api/v1/v7/account-security/')) return;
    let body = null;
    try { body = req.postData() ? JSON.parse(req.postData()) : null; } catch { body = req.postData(); }
    requests.push({ method: req.method(), path: url.pathname, body });
  });
  return requests;
}

function trackApiRequests(page) {
  const requests = [];
  page.on('request', (req) => {
    let url; try { url = new URL(req.url()); } catch { return; }
    if (url.pathname.startsWith('/api/')) requests.push({ method: req.method(), path: url.pathname });
  });
  return requests;
}

async function browserSignIn(page, base, expectedName) {
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('#v3-view [data-auth-action="signin"]').first().click();
  await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(expectedName),
    { timeout: 30000, label: `signed-in account name ${expectedName}` });
  await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
}

async function openSettings(page, base, workspaceId) {
  await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=code&view=code`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
  await page.evaluate(() => document.getElementById('v3-account-gear')?.click());
  await page.waitForSelector('#v3-settings-account-security', { state: 'visible', timeout: 30000 });
  await page.waitForSelector('#v3-account-security-body [data-account-security-revision]', { state: 'visible', timeout: 30000 });
}

async function waitRevision(page, value) {
  await page.waitForFunction((v) => document.querySelector('[data-account-security-revision]')?.textContent?.trim() === String(v), value, { timeout: 15000 });
}

async function confirmDialog(page) { await page.click('#v3-account-security-confirm'); }

async function switchToArabic(page) {
  await page.evaluate(() => document.querySelector('[data-locale-set="ar"]')?.click());
  await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('#v3-settings-account-security h3')?.textContent?.trim() === 'أمان الحساب', null, { timeout: 15000 });
}

async function terminalLayout(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const card = document.querySelector('[data-account-terminal-state]');
    const rect = card ? card.getBoundingClientRect() : null;
    const signIn = document.querySelector('[data-account-terminal-signin]');
    const signInRect = signIn ? signIn.getBoundingClientRect() : null;
    const view = document.getElementById('v3-view');
    return {
      innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      scrollWidth: doc.scrollWidth, bodyScrollWidth: document.body.scrollWidth,
      lang: doc.lang, dir: doc.dir,
      state: card ? card.getAttribute('data-account-terminal-state') : null,
      cardLeft: rect ? Math.round(rect.left) : null, cardRight: rect ? Math.round(rect.right) : null,
      cardWidth: rect ? Math.round(rect.width) : null,
      cardFits: Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1),
      noHorizontalOverflow: doc.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1,
      signInDisabled: Boolean(signIn && signIn.disabled === true),
      signInAriaDisabled: Boolean(signIn && signIn.getAttribute('aria-disabled') === 'true'),
      signInVisible: Boolean(signInRect && signInRect.width > 0 && signInRect.height > 0),
      signInText: signIn ? (signIn.innerText || '').trim() : '',
      title: card ? (card.querySelector('h2')?.textContent || '').trim() : '',
      viewText: view ? (view.innerText || '') : '',
      htmlDir: getComputedStyle(card || doc).direction,
    };
  });
}

async function terminalButtons(page) {
  return page.evaluate(() => [...document.querySelectorAll('#v3-view button')].map((b) => ({
    text: (b.innerText || '').trim(),
    disabled: b.disabled === true,
    id: b.id || '',
    dataAuth: b.getAttribute('data-auth-action') || '',
    terminalSignin: b.getAttribute('data-account-terminal-signin') || '',
  })));
}

function assertTerminalLandingShape(layout, buttons, { lifecycle, lang, dir }) {
  assert.equal(layout.state, `account-${lifecycle}`);
  assert.equal(layout.lang, lang);
  assert.equal(layout.dir, dir);
  assert.equal(layout.signInDisabled, true, 'terminal landing sign-in control must be disabled');
  assert.equal(layout.signInAriaDisabled, true, 'terminal landing sign-in control must expose aria-disabled');
  assert.equal(layout.signInVisible, true, 'terminal landing sign-in control must remain visible');
  // The only enabled control on the terminal landing may be the (non-mutating)
  // help/diagnostics button. Every other button must be disabled.
  const enabled = buttons.filter((b) => !b.disabled);
  assert.deepEqual(enabled.map((b) => b.dataAuth), ['help'],
    `terminal landing may expose no enabled action besides help: ${JSON.stringify(enabled)}`);
  assert.equal(buttons.some((b) => b.terminalSignin === 'disabled' && b.disabled === true), true);
}

// ===========================================================================
// 5. EN revoke -> localized terminal landing, 1440 + 390, no polling, reload
// ===========================================================================
test('SW-613 Chromium EN: revoke terminal landing — disabled sign-in, no action buttons/dead Delete/Owner-only, no further account-security polling, reload keeps terminal at 1440 and 390', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  await withBrowserRuntime(async ({ runtime, base }) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = []; page.on('pageerror', (error) => pageErrors.push(error.message));
      const securityRequests = trackAccountSecurity(page);
      const apiRequests = trackApiRequests(page);
      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      assert.equal(await page.locator('#v3-account-security-delete').isEnabled(), true, 'non-terminal delete is offered');
      assert.equal(await page.locator('#v3-account-security-revoke').isEnabled(), true);

      // Confirmation dialog: focus inside, ARIA wiring, Escape restores focus, nothing sent.
      await page.click('#v3-account-security-revoke');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /Revoke this account\?/);
      assert.match(await page.locator('#v3-account-security-dialog-desc').innerText(), /terminal/i);
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal')?.contains(document.activeElement)), true,
        'the confirmation dialog must receive focus');
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal-box')?.getAttribute('aria-describedby')), 'v3-account-security-dialog-desc');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-account-security-revoke', 'Escape must return focus to the opener');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').length, 0, 'opening/closing the dialog sends nothing');

      await page.click('#v3-account-security-revoke');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      await confirmDialog(page);
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });

      const lastPost = securityRequests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(lastPost.path, ACTION_PATHS.revoke);
      assert.deepEqual(Object.keys(lastPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(lastPost.body.confirm, true);
      assert.equal(lastPost.body.expectedRevision, 1);

      const landing = await page.locator('[data-account-terminal-state="account-revoked"]').innerText();
      assert.match(landing, /Account revoked/);
      assert.match(landing, /signed out/i);
      assert.match(landing, /sign-in is disabled/i);
      assert.equal(landing.includes('Owner-only'), false, 'no misleading Owner-only message on the terminal landing');
      assert.equal(await page.locator('[data-account-security-status], [data-account-security-actions], [data-account-security-action], [data-account-security-blocked], #v3-settings-account-security, #v3-account-security-delete').count(), 0,
        'no settings card, dead Delete, or blocked Owner-only state remains');
      const buttons = await terminalButtons(page);
      assertTerminalLandingShape(await terminalLayout(page), buttons, { lifecycle: 'revoked', lang: 'en', dir: 'ltr' });
      assert.equal(buttons.filter((b) => b.text === 'Delete account').length, 0, 'no dead Delete button');

      // Record where keyboard focus lands after the terminal response (accessibility observation).
      const focusAfterTerminal = await page.evaluate(() => ({
        tag: document.activeElement?.tagName || null, id: document.activeElement?.id || null,
        insideView: Boolean(document.getElementById('v3-view')?.contains(document.activeElement)),
        insideModal: Boolean(document.getElementById('v3-modal')?.contains(document.activeElement)),
      }));
      t.diagnostic(`EN revoke landing focus after terminal: ${JSON.stringify(focusAfterTerminal)}; buttons=${JSON.stringify(buttons.map((b) => `${b.text}|disabled=${b.disabled}`))}`);

      // No follow-up account-security request or timer after the terminal response.
      const afterTerminalSecurity = securityRequests.length;
      const afterTerminalAll = apiRequests.length;
      await sleep(2300);
      assert.equal(securityRequests.length, afterTerminalSecurity, 'the terminal response triggers no further account-security request or polling');
      const lateApi = apiRequests.slice(afterTerminalAll).map((r) => `${r.method} ${r.path}`);
      t.diagnostic(`EN revoke: requests after terminal over 2.3s: ${JSON.stringify(lateApi)}`);
      assert.equal(securityRequests.some((r) => r.method === 'POST' && r.path === ACTION_PATHS.delete), false, 'no dead Delete was sent');
      assert.equal(securityRequests.filter((r) => r.method === 'GET').length, 1, 'the only status GET was the one from opening Settings');

      // Direct same-session API truth: 403 + accountTerminal, auth/status honest,
      // direct delete refused, and the persisted ledger/audit did not move.
      const ownerAccountId = accountIdForUser(runtime, runtime.bootstrap.owner.id);
      assert.equal(stateRow(runtime, ownerAccountId).lifecycle_state, 'revoked');
      assert.equal(stateRow(runtime, ownerAccountId).revision, 2);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit WHERE account_id = ?').get(ownerAccountId).c, 1);
      const snapshotAfterTerminal = snapJson(runtime);
      const cookieHeader = (await context.cookies()).filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const direct = await fetch(`${base}${STATUS_PATH}`, { headers: { cookie: cookieHeader } });
      const directBody = await direct.json().catch(() => null);
      assert.equal(direct.status, 403);
      assert.equal(directBody?.code, 'principal/inactive');
      assert.equal(directBody?.accountTerminal, true);
      assert.equal(directBody?.lifecycleState, 'revoked');
      const authStatusRes = await fetch(`${base}/api/v1/auth/status`, { headers: { cookie: cookieHeader } });
      const authStatusBody = await authStatusRes.json();
      assert.equal(authStatusBody.signedIn, false);
      assert.equal(authStatusBody.accountTerminal, true);
      assert.equal(authStatusBody.lifecycleState, 'revoked');
      const directDelete = await fetch(`${base}${ACTION_PATHS.delete}`, {
        method: 'POST', headers: { cookie: cookieHeader, 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, expectedRevision: 2, commandId: 'sw613-terminal-direct-delete' }),
      });
      const directDeleteBody = await directDelete.json().catch(() => null);
      assert.equal(directDelete.status, 403);
      assert.equal(directDeleteBody?.code, 'principal/inactive');
      assert.equal(directDeleteBody?.accountTerminal, true);
      assert.equal(snapJson(runtime), snapshotAfterTerminal, 'post-terminal delete refused and wrote nothing');

      // Reload at 1440 keeps the terminal landing (auth/status honest).
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const layout1440 = await terminalLayout(page);
      assert.equal(layout1440.noHorizontalOverflow, true, 'no horizontal overflow at 1440');
      assert.equal(layout1440.cardFits, true, 'the terminal card fits 1440');
      assert.equal(layout1440.title === 'Account revoked', true);
      assert.equal(await page.locator('[data-account-terminal-signin="disabled"][disabled]').count(), 1);
      assert.equal(await page.locator('[data-account-security-status], [data-account-security-blocked]').count(), 0);

      // 390 mobile width: reload keeps terminal, no horizontal overflow, card and disabled sign-in fit.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const layout390 = await terminalLayout(page);
      assert.equal(layout390.noHorizontalOverflow, true, `no horizontal overflow at 390 (scrollWidth ${layout390.scrollWidth} / ${layout390.innerWidth})`);
      assert.equal(layout390.cardFits, true, 'the terminal card fits the 390 viewport');
      assert.equal(layout390.signInVisible, true, 'disabled sign-in stays visible at 390');
      assert.equal(layout390.signInDisabled, true);
      assert.equal(layout390.state, 'account-revoked');
      assert.equal(await page.locator('[data-account-security-action], [data-account-security-blocked]').count(), 0);
      assert.deepEqual(pageErrors, [], 'no page errors');
      // Observation only (not an acceptance assertion): what happens when the
      // exempt /api/v1/auth/me auth route is called with the terminal cookie?
      // It answers 401 (not the gated 403) and clears the session cookie, so a
      // following reload no longer reports accountTerminal via auth/status.
      const meProbe = await page.evaluate(async () => {
        const res = await fetch('/api/v1/auth/me', { credentials: 'include' });
        let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body };
      });
      const cookiesAfterMe = (await context.cookies()).filter((c) => c.name === 'shall_web_session').length;
      const statusAfterMe = await page.evaluate(async () => {
        const res = await fetch('/api/v1/auth/status', { credentials: 'include' });
        return { status: res.status, body: await res.json().catch(() => null) };
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(1200);
      const landingAfterMeReload = await page.evaluate(() => ({
        terminalState: document.querySelector('[data-account-terminal-state]')?.getAttribute('data-account-terminal-state') || null,
        viewText: (document.getElementById('v3-view')?.innerText || '').slice(0, 300),
        signInButtons: [...document.querySelectorAll('#v3-view [data-auth-action="signin"]')].length,
      }));
      t.diagnostic(`auth/me terminal observation: ${JSON.stringify({ meProbe, cookiesAfterMe, statusAfterMe, landingAfterMeReload })}`);
      t.diagnostic(`EN revoke: 1440 card=${layout1440.cardLeft}..${layout1440.cardRight} scroll=${layout1440.scrollWidth}; 390 card=${layout390.cardLeft}..${layout390.cardRight} scroll=${layout390.scrollWidth}; security requests=${securityRequests.map((r) => r.method + ' ' + r.path).join(', ')}`);
    } finally {
      try { await browser.close(); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// 6. EN delete -> terminal deleted landing, reload, direct-session truth
// ===========================================================================
test('SW-613 Chromium EN: delete directly from non-terminal works through the dialog and shows a localized terminal signed-out landing at 1440 and 390; reload keeps terminal; no dead action', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  await withBrowserRuntime(async ({ runtime, base }) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = []; page.on('pageerror', (error) => pageErrors.push(error.message));
      const securityRequests = trackAccountSecurity(page);
      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      await page.click('#v3-account-security-delete');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /Delete this account\?/);
      const dialogText = await page.locator('#v3-modal-box').innerText();
      assert.match(dialogText, /terminal/i);
      assert.match(dialogText, /tombstone/i);
      await confirmDialog(page);
      await page.waitForSelector('[data-account-terminal-state="account-deleted"]', { state: 'visible', timeout: 15000 });

      const lastPost = securityRequests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(lastPost.path, ACTION_PATHS.delete);
      assert.deepEqual(Object.keys(lastPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(lastPost.body.expectedRevision, 1);
      const landing = await page.locator('[data-account-terminal-state="account-deleted"]').innerText();
      assert.match(landing, /Account deleted/);
      assert.match(landing, /signed out/i);
      assert.match(landing, /sign-in is disabled/i);
      assert.match(landing, /tombstone/i);
      assert.equal(landing.includes('Owner-only'), false);
      assert.equal(await page.locator('[data-account-security-status], [data-account-security-action], [data-account-security-blocked]').count(), 0);
      const buttons = await terminalButtons(page);
      assertTerminalLandingShape(await terminalLayout(page), buttons, { lifecycle: 'deleted', lang: 'en', dir: 'ltr' });
      assert.equal(buttons.filter((b) => b.text === 'Delete account').length, 0);
      const ownerAccountId = accountIdForUser(runtime, runtime.bootstrap.owner.id);
      assert.equal(stateRow(runtime, ownerAccountId).lifecycle_state, 'deleted');
      assert.equal(stateRow(runtime, ownerAccountId).revision, 2);
      assert.equal(stateRow(runtime, ownerAccountId).revocation_epoch, 1);
      assert.equal(runtime.db.prepare('SELECT action FROM shall_account_security_audit WHERE account_id = ? ORDER BY id DESC LIMIT 1').get(ownerAccountId).action, 'account_deleted');

      const afterTerminal = securityRequests.length;
      await sleep(2200);
      assert.equal(securityRequests.length, afterTerminal, 'delete terminal response triggers no further account-security request or polling');

      const cookieHeader = (await context.cookies()).filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const direct = await fetch(`${base}${STATUS_PATH}`, { headers: { cookie: cookieHeader } });
      const directBody = await direct.json().catch(() => null);
      assert.equal(direct.status, 403);
      assert.equal(directBody?.code, 'principal/inactive');
      assert.equal(directBody?.accountTerminal, true);
      assert.equal(directBody?.lifecycleState, 'deleted');
      const authStatusBody = await (await fetch(`${base}/api/v1/auth/status`, { headers: { cookie: cookieHeader } })).json();
      assert.equal(authStatusBody.signedIn, false);
      assert.equal(authStatusBody.accountTerminal, true);
      assert.equal(authStatusBody.lifecycleState, 'deleted');

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-deleted"]', { state: 'visible', timeout: 15000 });
      assert.equal((await page.locator('[data-account-terminal-state="account-deleted"] h2').innerText()).trim(), 'Account deleted');
      assert.equal(await page.locator('[data-account-terminal-signin="disabled"][disabled]').count(), 1);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-deleted"]', { state: 'visible', timeout: 15000 });
      const layout390 = await terminalLayout(page);
      assert.equal(layout390.noHorizontalOverflow, true);
      assert.equal(layout390.cardFits, true);
      assert.equal(layout390.signInVisible, true);
      assert.equal(layout390.signInDisabled, true);
      assert.equal(layout390.state, 'account-deleted');
      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`EN delete: landing account-deleted, 390 scroll=${layout390.scrollWidth}/${layout390.innerWidth}, security requests=${securityRequests.length}`);
    } finally {
      try { await browser.close(); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// 7. Arabic / RTL: account-security card + dialogs + Steer UI + terminal landing
// ===========================================================================
test('SW-613 Chromium Arabic/RTL: localized account-security card/dialogs with keyboard focus, localized Steer button/dialog/dir=auto guidance/notice/focus, Arabic revoke terminal landing at 1440 and 390 with reload', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  await withBrowserRuntime(async ({ runtime, base }) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = []; page.on('pageerror', (error) => pageErrors.push(error.message));
      const securityRequests = trackAccountSecurity(page);
      const steerPosts = [];
      page.on('request', (req) => {
        let url; try { url = new URL(req.url()); } catch { return; }
        if (req.method() === 'POST' && /\/api\/v1\/prompts\/[^/]+\/steer$/.test(url.pathname)) steerPosts.push(url.pathname);
      });
      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      await switchToArabic(page);

      const cardFacts = () => page.evaluate(() => {
        const section = document.getElementById('v3-settings-account-security');
        const rect = section?.getBoundingClientRect();
        const style = section ? getComputedStyle(section) : null;
        return {
          lang: document.documentElement.lang, docDir: document.documentElement.dir,
          dir: style?.direction || '', text: section?.textContent || '',
          fits: Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1),
          sectionOverflow: section ? section.scrollWidth - section.clientWidth : null,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          grant: document.getElementById('v3-account-security-grant')?.textContent?.trim() || '',
          withdraw: document.getElementById('v3-account-security-withdraw')?.textContent?.trim() || '',
          revoke: document.getElementById('v3-account-security-revoke')?.textContent?.trim() || '',
          delete: document.getElementById('v3-account-security-delete')?.textContent?.trim() || '',
        };
      });

      // Arabic account-security card at 1440.
      const card1440 = await cardFacts();
      assert.equal(card1440.lang, 'ar');
      assert.equal(card1440.docDir, 'rtl');
      assert.equal(card1440.dir, 'rtl');
      assert.equal(card1440.fits, true, 'Arabic/RTL security card fits the 1440 viewport (logical layout)');
      assert.ok(card1440.text.includes('دورة الحياة') && card1440.text.includes('حقبة الموافقة'));
      assert.equal(card1440.text.includes('Owner-only'), false);
      assert.equal(card1440.grant, 'منح الموافقة');
      assert.equal(card1440.withdraw, 'سحب الموافقة');
      assert.equal(card1440.revoke, 'إبطال الحساب');
      assert.equal(card1440.delete, 'حذف الحساب');

      // Arabic account-security card at 390.
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(200);
      const card390 = await cardFacts();
      assert.equal(card390.fits, true, `Arabic security card fits 390 (left/right ${card390.docOverflow} doc overflow)`);
      assert.equal(card390.sectionOverflow <= 1, true, `no horizontal overflow inside the security card at 390 (${card390.sectionOverflow})`);
      t.diagnostic(`AR card layout: 390 docOverflow=${card390.docOverflow} sectionOverflow=${card390.sectionOverflow} cardFits=${card390.fits}`);
      await page.setViewportSize({ width: 1440, height: 900 });
      await sleep(200);

      // Keyboard-opened localized dialog: focus in modal, Tab stays trapped,
      // Escape closes and returns focus to the opener, zero POSTs.
      await page.focus('#v3-account-security-grant');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /منح موافقة الحساب/);
      assert.match(await page.locator('#v3-account-security-dialog-desc').innerText(), /موافقتك الصريحة/);
      assert.equal((await page.locator('#v3-account-security-confirm').innerText()).trim(), 'تأكيد منح الموافقة');
      assert.equal((await page.locator('#v3-account-security-cancel').innerText()).trim(), 'إلغاء');
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal')?.contains(document.activeElement)), true, 'dialog receives focus after keyboard open');
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal-box')?.getAttribute('aria-describedby')), 'v3-account-security-dialog-desc');
      let trapped = true;
      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press('Tab');
        // eslint-disable-next-line no-await-in-loop
        if (!(await page.evaluate(() => document.getElementById('v3-modal')?.contains(document.activeElement)))) { trapped = false; break; }
      }
      assert.equal(trapped, true, 'Tab focus stays inside the open account-security dialog');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-account-security-grant', 'Escape returns focus to the Arabic dialog opener');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').length, 0, 'keyboard dialog open/close sends nothing');

      // Create a queued prompt through the real authenticated API.
      const cookieHeader = (await context.cookies()).filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const api = async (method, path, body) => {
        const res = await fetch(base + path, {
          method, headers: { cookie: cookieHeader, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: json };
      };
      const ws = runtime.bootstrap.workspaceId;
      const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'SW-613 Arabic Steer Project' });
      assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
      const projectId = projectRes.body.project.id;
      const created = await api('POST', '/api/v1/prompts', { projectId, promptText: 'SW-613 steered queued prompt', mode: 'ask' });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const queuedId = created.body.id;
      assert.equal(created.body.status, 'queued');

      await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      const steerSelector = `[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`;
      await page.waitForSelector(steerSelector, { state: 'visible', timeout: 30000 });
      const steerButton = page.locator(steerSelector);
      assert.equal((await steerButton.innerText()).trim(), 'توجيه…');
      assert.match(await steerButton.getAttribute('aria-label') || '', /توجيه الطلب المعلّق/);
      assert.match(await steerButton.getAttribute('title') || '', /إرشاد المالك/);
      assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');

      // Arabic Steer dialog: localized, dir=auto guidance, Escape restores focus.
      await steerButton.click();
      await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /هل تريد توجيه هذا الطلب المعلّق/);
      assert.equal((await page.locator('.queue-steer-label').innerText()).trim(), 'إرشاد للتشغيل التالي');
      assert.equal(await page.locator('#queue-steer-guidance').getAttribute('dir'), 'auto', 'user guidance keeps dir=auto in RTL');
      assert.equal((await page.locator('#queue-steer-confirm').innerText()).trim(), 'تأكيد التوجيه');
      assert.equal((await page.locator('#queue-steer-cancel').innerText()).trim(), 'الاحتفاظ بدون توجيه');
      assert.equal((await page.locator('.queue-steer-modal').innerText()).includes('Steer this pending prompt?'), false);
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal')?.contains(document.activeElement)), true, 'Steer dialog receives focus');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });
      assert.equal(steerPosts.length, 0, 'Escape sends no Steer POST');

      // Arabic Steer confirm: localized notice + toast, focus moves to the
      // rerendered Steer button (not BODY, not the detached old one).
      await steerButton.click();
      await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
      await page.fill('#queue-steer-guidance', 'إرشاد تحقق SW-613 للتشغيل التالي');
      assert.equal(await page.locator('#queue-steer-guidance').getAttribute('dir'), 'auto');
      await page.evaluate((sel) => { window.__w613OriginalSteerButton = document.querySelector(sel); }, steerSelector);
      await page.locator('#queue-steer-confirm').click();
      await page.waitForFunction(() => /سُجّل إرشاد التوجيه/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
      await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });
      const focusAfter = await page.evaluate(() => {
        const el = document.activeElement;
        const original = window.__w613OriginalSteerButton;
        return {
          tag: el?.tagName ?? null, steer: el?.getAttribute?.('data-queue-steer') ?? null,
          originalConnected: original ? original.isConnected : null, sameAsOriginal: original === el,
        };
      });
      assert.equal(focusAfter.tag, 'BUTTON');
      assert.equal(focusAfter.steer, queuedId, 'focus lands on the rerendered Arabic Steer button');
      assert.equal(focusAfter.originalConnected, false, 'queue rerender detached the old Steer button');
      assert.equal(focusAfter.sameAsOriginal, false);
      assert.equal(steerPosts.length, 1, 'exactly one explicit Steer confirm POST');
      const queueText = await page.locator('#v3-queue-ui').innerText();
      assert.match(queueText, /سُجّل إرشاد التوجيه عند المراجعة 2/);
      assert.match(await page.locator('#v3-toast').textContent(), /لم يبدأ هذا الطلب/);
      assert.equal(queueText.includes('Steer guidance recorded'), false);

      // Back to Settings (Arabic persists): the localized revoke ends in the
      // localized terminal signed-out landing with sign-in disabled.
      await page.evaluate(() => document.getElementById('v3-account-gear')?.click());
      await page.waitForSelector('#v3-settings-account-security', { state: 'visible', timeout: 30000 });
      await waitRevision(page, 1);
      assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
      await page.click('#v3-account-security-revoke');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /إبطال هذا الحساب/);
      assert.match(await page.locator('#v3-account-security-dialog-desc').innerText(), /الإبطال نهائي/);
      await confirmDialog(page);
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });

      const landingText = await page.locator('#v3-view').innerText();
      assert.match(landingText, /تم إبطال الحساب/);
      assert.match(landingText, /تم تسجيل خروجك/);
      assert.match(landingText, /تسجيل الدخول معطّل/);
      assert.equal(landingText.includes('Owner-only'), false);
      assert.equal(landingText.includes('Account revoked'), false, 'no English terminal title under Arabic');
      assert.equal(landingText.includes('You have been signed out'), false, 'no English terminal body under Arabic');
      const arabicEnglishTokens = [...new Set(landingText.match(/[A-Za-z][A-Za-z&' ]{3,}/g) || [])].map((s) => s.trim());
      t.diagnostic(`AR terminal landing residual Latin tokens: ${JSON.stringify(arabicEnglishTokens)}`);
      const buttons = await terminalButtons(page);
      assertTerminalLandingShape(await terminalLayout(page), buttons, { lifecycle: 'revoked', lang: 'ar', dir: 'rtl' });
      assert.equal(await page.locator('[data-account-security-action], [data-account-security-blocked], [data-account-security-status]').count(), 0);

      // No further account-security request after the terminal response.
      const afterTerminal = securityRequests.length;
      await sleep(2200);
      assert.equal(securityRequests.length, afterTerminal, 'Arabic terminal response triggers no further account-security request or polling');

      // Reload at 1440 keeps the Arabic terminal landing; then at 390 too.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const layout1440 = await terminalLayout(page);
      assert.equal(layout1440.noHorizontalOverflow, true);
      assert.equal(layout1440.cardFits, true);
      assert.equal(layout1440.title, 'تم إبطال الحساب');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const layout390 = await terminalLayout(page);
      assert.equal(layout390.noHorizontalOverflow, true, `no horizontal overflow at 390 in Arabic (scroll ${layout390.scrollWidth}/${layout390.innerWidth})`);
      assert.equal(layout390.cardFits, true, 'Arabic terminal card fits 390');
      assert.equal(layout390.signInVisible, true, 'disabled sign-in is visible at 390 in Arabic');
      assert.equal(layout390.signInDisabled, true);
      assert.equal(layout390.dir, 'rtl');
      assert.equal(layout390.lang, 'ar');
      assert.equal(layout390.title, 'تم إبطال الحساب');
      // Observation only (not an acceptance assertion): the terminal Settings
      // screen reachable by Ctrl+, after the terminal landing. Record whether
      // its shell/diagnostics copy is localized.
      await page.keyboard.press('Control+,');
      await sleep(700);
      const terminalSettings = await page.evaluate(() => ({
        viewText: document.getElementById('v3-view')?.innerText || '',
        terminalState: document.querySelector('[data-account-terminal-state]')?.getAttribute('data-account-terminal-state') || null,
        disabledSignin: document.querySelectorAll('[data-account-terminal-signin="disabled"][disabled]').length,
        accountSecurityActionCount: document.querySelectorAll('[data-account-security-action]').length,
        enabledButtons: [...document.querySelectorAll('#v3-view button')].filter((b) => !b.disabled).map((b) => (b.innerText || '').trim()),
      }));
      t.diagnostic(`AR terminal Settings via Ctrl+,: ${JSON.stringify(terminalSettings).slice(0, 1000)}`);
      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`AR/RTL complete: card1440 fits=${card1440.fits}; 390 layout scroll=${layout390.scrollWidth}/${layout390.innerWidth} card=${layout390.cardLeft}..${layout390.cardRight}; steer focus=${JSON.stringify(focusAfter)}; securityRequests=${securityRequests.length}`);
    } finally {
      try { await browser.close(); } catch { /* best effort */ }
    }
  });
});

// ===========================================================================
// 8. Arabic / RTL: delete -> localized Arabic terminal landing at 1440 / 390
// ===========================================================================
test('SW-613 Chromium Arabic/RTL: direct delete from non-terminal shows the localized Arabic terminal signed-out landing at 1440 and 390; reload keeps it; sign-in disabled; no action buttons', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  await withBrowserRuntime(async ({ runtime, base }) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = []; page.on('pageerror', (error) => pageErrors.push(error.message));
      const securityRequests = trackAccountSecurity(page);
      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      await switchToArabic(page);
      await page.click('#v3-account-security-delete');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /حذف هذا الحساب/);
      assert.match(await page.locator('#v3-account-security-dialog-desc').innerText(), /شاهد أمني/);
      await confirmDialog(page);
      await page.waitForSelector('[data-account-terminal-state="account-deleted"]', { state: 'visible', timeout: 15000 });
      const landingText = await page.locator('#v3-view').innerText();
      assert.match(landingText, /تم حذف الحساب/);
      assert.match(landingText, /تم تسجيل خروجك/);
      assert.match(landingText, /تسجيل الدخول معطّل/);
      assert.equal(landingText.includes('Owner-only'), false);
      assert.equal(landingText.includes('Account deleted'), false);
      const buttons = await terminalButtons(page);
      assertTerminalLandingShape(await terminalLayout(page), buttons, { lifecycle: 'deleted', lang: 'ar', dir: 'rtl' });
      assert.equal(await page.locator('[data-account-security-action], [data-account-security-blocked], [data-account-security-status]').count(), 0);
      const ownerAccountId = accountIdForUser(runtime, runtime.bootstrap.owner.id);
      assert.equal(stateRow(runtime, ownerAccountId).lifecycle_state, 'deleted');
      assert.equal(stateRow(runtime, ownerAccountId).revision, 2);
      const afterTerminal = securityRequests.length;
      await sleep(2200);
      assert.equal(securityRequests.length, afterTerminal, 'Arabic delete terminal response triggers no further account-security polling');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-deleted"]', { state: 'visible', timeout: 15000 });
      const layout390 = await terminalLayout(page);
      assert.equal(layout390.noHorizontalOverflow, true);
      assert.equal(layout390.cardFits, true);
      assert.equal(layout390.signInVisible, true);
      assert.equal(layout390.signInDisabled, true);
      assert.equal(layout390.dir, 'rtl');
      assert.equal(layout390.title, 'تم حذف الحساب');
      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`AR delete: landing deleted 390 scroll=${layout390.scrollWidth}/${layout390.innerWidth}; securityRequests=${securityRequests.length}`);
    } finally {
      try { await browser.close(); } catch { /* best effort */ }
    }
  });
});
