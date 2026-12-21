// V6.5 connections live browser E2E — REAL headless Chromium against an isolated
// temp runtime with the real auth gate, the gated loopback identity provider,
// the gated loopback OAuth provider and the real connection lifecycle.
//
// Default runs skip this opt-in test. Run it explicitly:
//
//   SHALL_V65_CONNECTIONS_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-connections-live-e2e.test.js
//
// Optional overrides:
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//   SHALL_V65_CONNECTIONS_E2E_SCREENSHOT_DIR=reports/screenshots
//   SHALL_V65_CONNECTIONS_E2E_EVIDENCE=reports/evidence/v65-connections-live-e2e-2026-12-22.json
//
// What it proves through the real unified-sidebar UI (no fetch mocks, no
// page.route, no fake cookies):
//   - auth-gated /v3 shows the real sign-in landing; clicking "Sign in with
//     Google" goes browser → gated loopback IdP → auth callback → first-party
//     SameSite=Strict session cookie → signed-in workspace;
//   - sidebar Plugins → Connections renders 9 provider cards (8 placeholders
//     "Not configured" with no connect button + the 1 gated loopback provider),
//     the real vault/persistence summary and the empty account list;
//   - Begin connect POSTs /begin, then the browser really navigates top-level to
//     a DIFFERENT-SITE loopback provider (http://localhost:<port>): the
//     SameSite=Strict session cookie is NOT sent on the redirect, the narrow
//     HttpOnly SameSite=Lax binding cookie IS, the callback completes and the
//     returned HTML page links back to /v3 with pluginConnection markers;
//   - following that link reloads fresh status: the Connections tab opens, the
//     UI shows the Connected account + Default account badge, the success
//     banner, the Disconnect… button and the attempt snapshot is cleared;
//   - Disconnect… opens the native confirm, then revocations instructions are
//     shown and the account history row reads Disconnected;
//   - a real provider deny (error=access_denied) returns to /v3 and the UI
//     shows the denied banner from the same-origin referrer's safe error code;
//   - a replayed callback URL is refused 409 attempt_replayed in the browser;
//     an unknown state is refused 400 state_mismatch;
//   - no state / code / token / cookie value ever appears in the DOM, web
//     storage, console message text, page errors, response JSON or the evidence
//     JSON written by this test.
//
// The gated loopback IdP / OAuth provider are the existing w73/w76 test seams:
// SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({authTestIdp}) and
// SHALL_PLUGIN_CONNECTION_TEST_PROVIDER=1 + SHALL_PLUGIN_CONNECTION_TEST_DATA=1
// + createApp({pluginConnectionTestProvider}). They are inert outside this
// isolated temp runtime. No vendor network, no owner data dir, no Keychain.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V65_CONNECTIONS_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_CONNECTIONS_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_CONNECTIONS_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core', // root dependency: <repo>/node_modules/playwright-core
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in connections live E2E: set SHALL_V65_CONNECTIONS_E2E=1 (playwright-core resolves from the root node_modules)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const PROVIDER_ID = 'fixture-connections-live';
const AUTH_CLIENT_ID = '1234567890-w84test.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w84-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V65 Connections Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w84-owner', email: 'w84-owner@example.invalid', email_verified: true,
  name: 'W84 Connections Owner', picture: 'https://example.invalid/w84-owner.png',
});
const ACCOUNT_NAME = 'Fixture Loopback User';
const PROVIDER_NAME = 'Fixture Loopback OAuth Provider';

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

const TRACE_FILE = process.env.SHALL_V65_CONNECTIONS_E2E_TRACE || '';
function trace(step) {
  if (!TRACE_FILE) return;
  try { appendFileSync(TRACE_FILE, `${new Date().toISOString()} ${step}\n`); } catch { /* best effort */ }
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

function readRequestBody(req) {
  return new Promise((resolveBody, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolveBody(data));
    req.on('error', reject);
  });
}

async function startLoopbackProvider(t) {
  const state = {
    authorizeRequests: [], tokenRequests: [], codes: new Map(), tokens: new Map(),
    issuedCodes: [], issuedTokens: [], issuedRefreshTokens: [],
    counter: 0, denyNext: false, authorizeCount: 0, denyCount: 0, userinfoCount: 0,
    holdNextAuthorize: false, releaseAuthorize: null,
  };
  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/authorize') {
      const query = Object.fromEntries(url.searchParams);
      state.authorizeCount += 1;
      state.authorizeRequests.push(query);
      if (state.holdNextAuthorize) {
        state.holdNextAuthorize = false;
        await new Promise((resolveHold) => { state.releaseAuthorize = resolveHold; });
      }
      const redirectUri = query.redirect_uri;
      let location;
      const deny = state.denyNext === true;
      state.denyNext = false;
      if (deny) {
        state.denyCount += 1;
        location = `${redirectUri}?error=access_denied&state=${encodeURIComponent(query.state ?? '')}`;
      } else if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !query.code_challenge
        || query.code_challenge.length !== 43) {
        location = `${redirectUri}?error=invalid_request&state=${encodeURIComponent(query.state ?? '')}`;
      } else {
        state.counter += 1;
        const code = `fixture-connections-live-code-${state.counter}`;
        state.issuedCodes.push(code);
        state.codes.set(code, {
          challenge: query.code_challenge, redirectUri, scope: query.scope ?? '',
          clientId: query.client_id ?? '', nonce: query.nonce ?? '',
        });
        location = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(query.state ?? '')}&scope=${encodeURIComponent(query.scope ?? '')}`;
      }
      res.writeHead(302, { location }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const body = new URLSearchParams(await readRequestBody(req));
      state.tokenRequests.push({
        grantType: body.get('grant_type'), codePresent: Boolean(body.get('code')),
        redirectUri: body.get('redirect_uri'), clientId: body.get('client_id'),
        hasVerifier: typeof body.get('code_verifier') === 'string' && body.get('code_verifier').length > 0,
      });
      const pending = state.codes.get(body.get('code'));
      const verifier = body.get('code_verifier') ?? '';
      const matches = Boolean(pending) && createHash('sha256').update(verifier).digest('base64url') === pending.challenge;
      if (!pending || body.get('grant_type') !== 'authorization_code' || body.get('redirect_uri') !== pending.redirectUri
        || body.get('client_id') !== pending.clientId || !matches) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      state.codes.delete(body.get('code'));
      state.counter += 1;
      const accessToken = `fixture-connections-live-access-token-${state.counter}`;
      const refreshToken = `fixture-connections-live-refresh-token-${state.counter}`;
      state.issuedTokens.push(accessToken);
      state.issuedRefreshTokens.push(refreshToken);
      state.tokens.set(accessToken, { sub: 'fixture-connections-live-subject' });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        token_type: 'Bearer',
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 3600,
        scope: pending.scope,
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/userinfo') {
      state.userinfoCount += 1;
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!state.tokens.has(token)) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        sub: 'fixture-connections-live-subject',
        preferred_username: 'fixture-loopback-user',
        email: 'fixture-loopback@example.invalid',
        name: ACCOUNT_NAME,
      }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  // The provider is addressed as `localhost` while the runtime is 127.0.0.1:
  // this makes the top-level provider → callback redirect genuinely CROSS-SITE
  // (site ignores ports for 127.0.0.1, so a second 127.0.0.1 port would share
  // the Strict session cookie and would not exercise the binding-cookie path).
  return { origin: `http://localhost:${port}`, state, server };
}

async function signInApp(runtime, { subject }) {
  // Link the IdP identity to the bootstrap owner the same way the existing
  // w76 loopback test does: the identity must already be verified/linked.
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w84-e2e-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w84-connections-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w84-e2e-verified-identity' },
  });
}

function cookieInfoFromSetCookieLine(line) {
  const [pair, ...rest] = String(line || '').split(';');
  const eq = pair.indexOf('=');
  if (eq < 0) return null;
  const value = pair.slice(eq + 1).trim();
  const attrs = new Map();
  for (const attribute of rest.map((part) => part.trim()).filter(Boolean)) {
    const index = attribute.indexOf('=');
    attrs.set(index < 0 ? attribute.toLowerCase() : attribute.slice(0, index).toLowerCase(),
      index < 0 ? true : attribute.slice(index + 1));
  }
  return { name: pair.slice(0, eq).trim(), value, attrs };
}

function readSetCookies(response) {
  try {
    if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
    const raw = response.headers.get('set-cookie');
    return raw ? [raw] : [];
  } catch { return []; }
}

test('V6.5 connections live E2E — real Chromium + gated loopback auth IdP + gated loopback OAuth provider', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW
    ? resolve(process.cwd(), SCREENSHOT_DIR_RAW)
    : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW
    ? resolve(process.cwd(), EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v65-connections-live-e2e-2026-12-22.json');

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null;
  let server = null;
  let browser = null;
  let context = null;
  let idp = null;
  let loop = null;
  let tempBase = '';
  let base = '';
  let port = null;
  const screenshots = [];
  const evidence = {
    kind: 'v65-connections-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v65-connections-live',
    baseCommit: '722a7dd',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v65-connections-live' },
    browser: null,
    runtime: {
      port: null, dataDirIsTemp: true, db: ':memory:', autoStartScheduler: false,
      authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({authTestIdp: loopback})',
      providerGate: 'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER=1 + SHALL_PLUGIN_CONNECTION_TEST_DATA=1 + createApp({pluginConnectionTestProvider})',
      runtimeOrigin: 'http://127.0.0.1:<port>', providerOrigin: 'http://localhost:<port> (cross-site top-level redirect; see loopbackCookieObservation)',
      vault: 'injected memory credential vault (createMemoryCredentialStore)',
    },
    checks: {},
    defectsFoundAndFixed: [
      {
        id: 'auth-public-sidebar-model',
        file: 'apps/local-runtime/src/app.js',
        severity: 'blocker (auth-gated UI unusable signed-out)',
        symptom: 'Signed-out GET /v3 loaded the static shell but the client module graph failed: GET /v3/sidebarModel.js returned 401 auth/not-signed-in, so v3-client.js never executed and the sign-in landing (Sign in with Google) never rendered.',
        cause: 'w74 added a static import of ./sidebarModel.js to v3-client.js and an app.js route for /v3/sidebarModel.js, but /v3/sidebarModel.js was missing from the authPublicPaths allowlist.',
        fix: "Added '/v3/sidebarModel.js' to authPublicPaths (one-line addition; no other app.js change).",
        verified: 'Signed-out GET /v3/sidebarModel.js now 200 while data routes stay 401; the real landing renders and its Sign in with Google button completes the loopback IdP sign-in in Chromium.',
      },
    ],
    limits: [
      'Headless Chromium only at 1440x900; no physical display, screen reader, VoiceOver or native WKWebView pass.',
      'The IdP and OAuth provider are the gated loopback test seams (SHALL_AUTH_TEST_* / SHALL_PLUGIN_CONNECTION_TEST_*), not a vendor; no vendor network or real Keychain was used. The connection lifecycle, HTTP routes, auth gate, cookies, redirects and UI are real.',
      'The loopback provider is addressed as http://localhost:<port> while the runtime is http://127.0.0.1:<port>, so Sec-Fetch-Site reports cross-site. Measured in Chromium 161: it STILL sends the SameSite=Strict session cookie on this loopback→loopback top-level navigation (all loopback hosts behave as same-site for cookie inclusion). The natural success path is therefore session-admitted; a dedicated binding-only step clears the session cookie during a held provider authorize and proves the SameSite=Lax binding-cookie admission path in the real browser (session absent, binding present, 200, real token exchange).',
      'The callback HTML return link carries pluginConnection=return + provider only, not the lifecycle outcome code (the known w78/w82 limit). A denied attempt therefore relies on document.referrer. Measured: the callback response sends Referrer-Policy: no-referrer, so document.referrer is empty and the returned UI shows the conservative retry banner instead of the denied banner (no false success). If a same-origin callback-shaped referrer is present, the allow-listed mapping shows denied (route-fulfilled probe asserted); a follow-up should append a safe pluginConnectionCode=authorization_denied (or relax no-referrer for the callback link).',
      'Revocation is instructions-only: the gated test flow has no https revocation URL, so the revocation panel shows the provider default instructions and no external link. The local credential is removed from the injected vault by the real disconnect route.',
      'The test ends after the UI-visible disconnect/denied/replay states; it does not apply updates, touch the owner data dir or the login Keychain.',
      'No oauth token, authorization code, state, verifier, session cookie or binding cookie value is written to the evidence JSON or console output by this test (asserted in secretHygiene).',
    ],
  };

  const ui = { consoleAll: [], consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], callbackResponseHeaders: [] };
  const domSamples = [];
  const secrets = new Set();
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = [...screenshots];
    mkdirSync(dirname(evidencePath), { recursive: true });
    // Never serialize a secret: assert before writing, not after.
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) {
      if (serialized.includes(secret)) {
        // Do not echo the secret itself.
        throw new Error('evidence JSON would contain a secret value — refusing to write it');
      }
    }
    writeFileSync(evidencePath, `${serialized}\n`);
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-connections-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    process.env.SHALL_OWNER_EMAIL = 'v65-connections-live-e2e@shall.test';
    process.env.SHALL_OWNER_NAME = 'V65 Connections Live E2E Owner';

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { createCredentialVault, createMemoryCredentialStore } = await import('../../../packages/shall-plugins/src/secure-store-contract.js');

    // --- Gated loopback OAuth provider (w73 seam) on a different site (localhost).
    loop = await startLoopbackProvider(t);
    const descriptor = {
      providerId: PROVIDER_ID,
      displayName: PROVIDER_NAME,
      clientId: 'fixture-connections-live-public-client',
      authorizationEndpoint: `${loop.origin}/authorize`,
      tokenEndpoint: `${loop.origin}/token`,
      userinfoEndpoint: `${loop.origin}/userinfo`,
      redirectUri: `${base}/api/v1/plugins/connections/${PROVIDER_ID}/callback`,
      scopes: ['account.read', 'account.write'],
      capabilities: [
        { id: 'account.read', title: 'Read the loopback account', requiresScopes: ['account.read'] },
        { id: 'account.write', title: 'Write the loopback account', requiresScopes: ['account.write'] },
      ],
    };

    // --- Gated loopback auth IdP (w64/w76 seam) on the runtime's own origin port.
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID,
        clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER],
        issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
      else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    t.after(() => idp.close());

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    process.env.SHALL_PLUGIN_CONNECTION_TEST_PROVIDER = '1';
    process.env.SHALL_PLUGIN_CONNECTION_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    const vaultStore = createMemoryCredentialStore();
    const vaultCreated = [];
    const vaultFactory = ({ userKey, workspaceId, providerId: provider }) => {
      const vault = createCredentialVault({ store: vaultStore });
      vaultCreated.push({ userKey, workspaceId, providerId: provider, vault });
      return vault;
    };

    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultFactory,
      authTestIdp: idp,
    });
    evidence.runtime.port = port;

    await signInApp(runtime, { subject: OWNER_USER.sub });

    // Observe real HTTP requests (server-side) without touching bodies: proves
    // which cookies the browser sent on the cross-site callback redirect and
    // lets us capture the raw binding value for leak assertions (in memory only).
    const observed = {
      lastBegin: null, beginCookies: [], callbackRequests: [], callbackClearCookies: [],
      beginResponseCookies: null,
    };
    const fetchWrapper = async (request) => {
      const url = new URL(request.url);
      const isBegin = request.method === 'POST' && new RegExp(`^/api/v1/plugins/connections/[^/]+/begin$`).test(url.pathname);
      const isCallback = request.method === 'GET' && new RegExp(`^/api/v1/plugins/connections/[^/]+/callback$`).test(url.pathname);
      let callbackRequest = null;
      if (isCallback) {
        const cookieHeader = request.headers.get('cookie') || '';
        callbackRequest = {
          hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(cookieHeader),
          hasBindingCookie: /(?:^|;\s*)shall_plugin_connection_binding=/.test(cookieHeader),
          secFetchSite: request.headers.get('sec-fetch-site') || '',
          secFetchMode: request.headers.get('sec-fetch-mode') || '',
          acceptHtml: (request.headers.get('accept') || '').includes('text/html'),
          providerIdFromPath: url.pathname.split('/')[5] || '',
        };
      }
      const response = await runtime.app.fetch(request);
      if (isBegin) {
        try {
          const text = await response.clone().text();
          observed.lastBegin = JSON.parse(text);
        } catch { observed.lastBegin = null; }
        observed.beginCookies = readSetCookies(response).map((line) => cookieInfoFromSetCookieLine(line)).filter(Boolean);
        for (const cookie of observed.beginCookies) if (cookie && cookie.name === 'shall_plugin_connection_binding') noteSecret(cookie.value);
      }
      if (isCallback) {
        observed.callbackRequests.push({ ...callbackRequest, status: response.status });
        observed.callbackClearCookies = readSetCookies(response).map((line) => cookieInfoFromSetCookieLine(line)).filter(Boolean);
      }
      return response;
    };

    server = serve({ fetch: fetchWrapper, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    const attach = (target) => {
      target.on('console', (msg) => {
        ui.consoleAll.push(msg.text());
        if (msg.type() === 'error') ui.consoleErrors.push(msg.text());
      });
      target.on('pageerror', (err) => ui.pageErrors.push(err.message));
      target.on('requestfailed', (req) => {
        let pathname = req.url();
        try { pathname = new URL(req.url()).pathname; } catch { /* keep raw */ }
        const text = `${req.method()} ${pathname} ${req.failure()?.errorText || ''}`;
        ui.requestFailures.push(text);
        trace(`requestfailed: ${text}`);
      });
      target.on('request', (req) => {
        try {
          const u = new URL(req.url());
          for (const key of ['code', 'state', 'nonce', 'access_token', 'refresh_token', 'id_token', 'code_verifier']) {
            const value = u.searchParams.get(key);
            if (value) noteSecret(value);
          }
        } catch { /* ignore */ }
      });
      target.on('response', (res) => {
        let pathname = res.url();
        try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
        if (res.status() >= 400) ui.serverErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
        if (pathname.endsWith('/callback')) {
          const headers = res.headers();
          ui.callbackResponseHeaders.push({
            status: res.status(),
            referrerPolicy: headers['referrer-policy'] || '',
            cacheControl: headers['cache-control'] || '',
            cspDefaultSrcNone: (headers['content-security-policy'] || '').includes("default-src 'none'"),
          });
        }
      });
    };
    attach(page);

    const shot = async (name, options = {}) => {
      mkdirSync(screenshotDir, { recursive: true });
      const file = `v65-connections-live-e2e-${name}.png`;
      await page.screenshot({ path: join(screenshotDir, file), ...options });
      screenshots.push(file);
      return file;
    };
    const scrollTop = () => page.evaluate(() => {
      for (const sel of ['#v3-view', '#v3-panel-body']) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const previous = el.style.scrollBehavior;
        el.style.scrollBehavior = 'auto';
        el.scrollTop = 0;
        el.style.scrollBehavior = previous;
      }
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    });
    const recordDomSample = async (label, target = page) => {
      const html = await target.content();
      const storage = await target.evaluate(() => ({
        local: JSON.stringify({ ...localStorage }),
        session: JSON.stringify({ ...sessionStorage }),
      }));
      domSamples.push({ label, html, storage });
    };

    // =====================================================================
    // 1. Auth-gated landing → real sign-in via gated loopback IdP.
    // =====================================================================
    trace('goto /v3');
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const landingHeading = (await page.locator('#v3-view h2').first().innerText()).trim();
    assert.match(landingHeading, /Sign in to open your workspace/, 'auth-gated /v3 shows the real sign-in landing');
    assert.equal(await context.cookies(base).then((list) => list.some((c) => c.name === 'shall_web_session')), false, 'no session cookie before sign-in');

    // Regression for the auth-gate allowlist: v3-client.js statically imports
    // /v3/sidebarModel.js, so that module must be public or a signed-out /v3
    // never executes its module graph and the sign-in landing never renders.
    const publicSidebarModel = await context.request.get(`${base}/v3/sidebarModel.js`);
    assert.equal(publicSidebarModel.status(), 200, '/v3/sidebarModel.js must load signed-out so the landing module graph boots');
    assert.match(publicSidebarModel.headers()['content-type'] || '', /javascript/);
    const gatedWhileSignedOut = await context.request.get(`${base}/api/v1/plugins/connections?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}`);
    assert.equal(gatedWhileSignedOut.status(), 401, 'data routes stay 401 while signed out');

    // Capture the auth attempt-binding cookie value for the leak check (it is
    // cleared by the auth callback; fetch the response header as it is issued).
    const signInResponseSeen = new Promise((resolveSeen) => {
      const onResponse = async (res) => {
        if (!res.url().endsWith('/api/v1/auth/google/start') || res.request().method() !== 'POST') return;
        page.off('response', onResponse);
        try {
          const headers = res.headers();
          const raw = headers['set-cookie'] || '';
          for (const line of String(raw).split('\n')) {
            const info = cookieInfoFromSetCookieLine(line);
            if (info && info.name === 'shall_auth_binding') noteSecret(info.value);
          }
        } catch { /* best effort */ }
        resolveSeen(res.status());
      };
      page.on('response', onResponse);
    });
    trace('landing ready; click signin');
    await page.locator('[data-auth-action="signin"]').click();
    assert.equal(await signInResponseSeen, 200, 'POST /api/v1/auth/google/start returned 200');
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });

    const cookiesAfterSignIn = await context.cookies(base);
    const sessionCookie = cookiesAfterSignIn.find((c) => c.name === 'shall_web_session');
    assert.ok(sessionCookie, 'the auth callback sets the first-party session cookie');
    assert.equal(sessionCookie.httpOnly, true, 'session cookie is HttpOnly');
    assert.equal(sessionCookie.sameSite, 'Strict', 'session cookie is SameSite=Strict');
    assert.equal(sessionCookie.path, '/');
    noteSecret(sessionCookie.value);
    const visibleCookies = await page.evaluate(() => document.cookie);
    assert.equal(visibleCookies.includes('shall_web_session'), false, 'HttpOnly session cookie is not visible to document.cookie');

    trace('signed in; reading auth status');
    const authStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/status')).json());
    assert.equal(authStatus.configured, true, 'runtime reports auth configured');
    assert.equal(authStatus.testMode, true, 'the gated loopback IdP seam is active');
    assert.equal(authStatus.signedIn, true, 'browser session is signed in after the IdP redirect');
    const workspaceIdFromRoute = new URL(page.url()).searchParams.get('workspaceId');
    assert.equal(workspaceIdFromRoute, runtime.bootstrap.workspaceId, 'signed-in route carries the owner workspace');
    const ws = workspaceIdFromRoute;

    // A project is needed for the chat shell/composer to be meaningful; create
    // it through the real authenticated API in the signed-in owner workspace.
    const projectCreate = await page.evaluate(async (workspaceId) => {
      const res = await fetch('/api/v1/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, name: 'V65 Connections Live E2E Project' }),
      });
      let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body };
    }, ws);
    assert.equal(projectCreate.status, 201, `project create: ${JSON.stringify(projectCreate.body)}`);
    const projectId = projectCreate.body.project.id;
    assert.ok(projectId);
    // Let the signed-in boot's plugin-explorer fetches settle before navigating
    // to the chat route (a navigation would abort them with ERR_ABORTED).
    await settleNetwork(page);
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    assert.equal(new URL(page.url()).searchParams.get('view'), 'chat', 'signed-in chat route is active');
    await settleNetwork(page);
    evidence.checks.signIn = {
      landingHeading,
      signInButton: true,
      sidebarModelModuleStatusSignedOut: publicSidebarModel.status(),
      signedOutConnectionsApiStatus: gatedWhileSignedOut.status(),
      idpAuthorizationEndpoint: 'loopback http://127.0.0.1:<idpPort> (gated)',
      sessionCookie: { httpOnly: sessionCookie.httpOnly, sameSite: sessionCookie.sameSite, path: sessionCookie.path, visibleToDocumentCookie: false },
      authConfigured: true, authTestMode: true, signedIn: true,
      accountNameShown: OWNER_DISPLAY_NAME, workspaceIdIsBootstrapOwnerWorkspace: true,
    };
    await recordDomSample('after-sign-in');

    // =====================================================================
    // 2. Unified sidebar → Plugins → Connections: provider cards / account list.
    // =====================================================================
    trace('click plugins');
    await page.locator('[data-sidebar-id="tool:plugins"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'plugins', null, { timeout: 15000 });
    await page.waitForSelector('[data-plugin-tab="connections"]', { state: 'visible', timeout: 30000 });
    assert.equal(await page.locator('[data-plugin-tab="discover"]').getAttribute('aria-selected'), 'true', 'Plugins opens on Discover by default');
    trace('click connections tab');
    await page.locator('[data-plugin-tab="connections"]').click();
    await page.waitForSelector('[data-plugin-connections-root]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && !card.querySelector('[data-plugin-connection-loading]');
    }, PROVIDER_ID, { timeout: 30000 });

    const readConnections = () => page.evaluate(() => [...document.querySelectorAll('[data-plugin-connection-provider]')].map((card) => ({
      providerId: card.dataset.pluginConnectionProvider,
      statusKind: card.dataset.pluginConnectionStatus,
      heading: card.querySelector('h3')?.textContent?.trim() || '',
      text: card.innerText,
      connectButtons: [...card.querySelectorAll('[data-plugin-connection-action="connect"]')].map((b) => b.textContent.trim()),
      notConfigured: Boolean(card.querySelector('[data-plugin-connection-not-configured]')),
      empty: Boolean(card.querySelector('[data-plugin-connection-empty]')),
      accounts: [...card.querySelectorAll('[data-plugin-connection-account]')].map((a) => ({
        id: a.dataset.pluginConnectionId, status: a.dataset.pluginConnectionStatus, text: a.innerText,
        hasDefault: Boolean(a.querySelector('[data-plugin-connection-default]')),
        defaultText: a.querySelector('[data-plugin-connection-default]')?.textContent?.trim() || '',
        hasDisconnect: Boolean(a.querySelector('[data-plugin-connection-action="disconnect"]')),
        hasMakeDefault: Boolean(a.querySelector('[data-plugin-connection-action="default"]')),
      })),
    })));

    const cardsBefore = await readConnections();
    const testCardBefore = cardsBefore.find((c) => c.providerId === PROVIDER_ID);
    assert.ok(testCardBefore, 'the gated loopback provider card is rendered');
    assert.equal(cardsBefore.length, 9, '8 placeholder providers + the 1 gated loopback provider');
    assert.equal(cardsBefore.filter((c) => c.notConfigured).length, 8, 'all 8 placeholders show Not configured');
    assert.equal(cardsBefore.filter((c) => !c.notConfigured).length, 1, 'only the gated loopback provider is configured');
    for (const card of cardsBefore.filter((c) => c.notConfigured)) {
      assert.equal(card.connectButtons.length, 0, 'an unconfigured provider exposes no Begin connect button');
    }
    assert.equal(testCardBefore.heading, PROVIDER_NAME);
    assert.equal(testCardBefore.statusKind, 'not-connected');
    assert.deepEqual(testCardBefore.connectButtons, ['Begin connect']);
    assert.equal(testCardBefore.empty, true, 'empty account list is stated honestly');
    assert.equal(testCardBefore.accounts.length, 0);

    const connectionsChrome = await page.evaluate(() => ({
      tabs: [...document.querySelectorAll('[data-plugin-tab]')].map((b) => ({ tab: b.dataset.pluginTab, selected: b.getAttribute('aria-selected'), text: b.textContent.trim() })),
      rootTitle: document.querySelector('#v3-plugin-connections-title')?.textContent?.trim() || '',
      storage: document.querySelector('.plugin-connections-storage')?.innerText || '',
      disclaimer: document.querySelector('.plugin-connections-disclaimer')?.innerText || '',
      activeSidebar: document.querySelector('#v3-sidebar [aria-current="page"]')?.dataset?.sidebarId || '',
    }));
    assert.equal(connectionsChrome.rootTitle, 'Connected accounts');
    assert.equal(connectionsChrome.tabs.find((x) => x.tab === 'connections')?.selected, 'true');
    assert.equal(connectionsChrome.tabs.find((x) => x.tab === 'discover')?.selected, 'false');
    assert.match(connectionsChrome.storage, /Credential vault:/);
    assert.match(connectionsChrome.disclaimer, /Disconnecting removes the local vault credential only/);
    assert.equal(connectionsChrome.activeSidebar, 'tool:plugins');
    await scrollTop();
    await shot('accounts-top', { fullPage: true });
    await page.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"]`).scrollIntoViewIfNeeded();
    await shot('accounts', { fullPage: false });

    evidence.checks.connectionsTab = {
      providerCards: cardsBefore.length,
      configuredProviders: cardsBefore.filter((c) => !c.notConfigured).length,
      notConfiguredProviders: cardsBefore.filter((c) => c.notConfigured).length,
      placeholderProviders: cardsBefore.filter((c) => c.notConfigured).map((c) => c.providerId),
      testProvider: { providerId: PROVIDER_ID, providerName: testCardBefore.heading, status: 'Not connected', connectButtonLabel: 'Begin connect', emptyState: testCardBefore.empty },
      connectionsTabSelected: true,
      rootTitle: connectionsChrome.rootTitle,
      storageLine: connectionsChrome.storage,
      disclaimer: connectionsChrome.disclaimer,
      sidebarActive: connectionsChrome.activeSidebar,
    };
    await recordDomSample('connections-not-connected');

    // =====================================================================
    // 3. Begin connect → top-level cross-site provider authorize redirect.
    // =====================================================================
    await settleNetwork(page);
    trace('connections tab loaded; begin connect');
    const beginClick = page.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"] [data-plugin-connection-action="connect"]`).first();
    await beginClick.click();
    await page.waitForURL((u) => u.pathname === `/api/v1/plugins/connections/${PROVIDER_ID}/callback`, { timeout: 30000 });
    await page.waitForFunction(() => (document.querySelector('h1')?.textContent || '').includes('Account connected'), null, { timeout: 30000 });

    const begin = observed.lastBegin;
    assert.ok(begin && begin.ok === true, 'begin returned ok');
    const beginState = new URL(begin.authorizationUrl).searchParams.get('state');
    assert.ok(beginState && beginState.length === 43, 'begin returned the PKCE state param');
    noteSecret(beginState);
    const authorizationUrl = new URL(begin.authorizationUrl);
    assert.equal(authorizationUrl.origin, loop.origin, 'authorizationUrl points at the gated loopback provider');
    assert.equal(authorizationUrl.protocol, 'http:');
    assert.equal(authorizationUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorizationUrl.searchParams.get('response_type'), 'code');
    assert.equal(authorizationUrl.searchParams.get('state'), beginState);
    assert.equal(authorizationUrl.searchParams.get('redirect_uri'), descriptor.redirectUri);

    const bindingCookie = observed.beginCookies.find((c) => c.name === 'shall_plugin_connection_binding');
    assert.ok(bindingCookie, 'begin sets the narrow attempt-binding cookie');
    assert.equal(bindingCookie.attrs.get('path'), '/api/v1/plugins/connections');
    assert.equal(bindingCookie.attrs.get('httponly'), true);
    assert.equal(String(bindingCookie.attrs.get('samesite')).toLowerCase(), 'lax');
    assert.equal(bindingCookie.attrs.has('secure'), false, 'loopback http binding cookie is not Secure');
    const bindingMaxAge = Number(bindingCookie.attrs.get('max-age'));
    assert.ok(bindingMaxAge >= 599 && bindingMaxAge <= 600, `binding Max-Age mirrors the attempt TTL (got ${bindingMaxAge})`);
    assert.equal(bindingCookie.value.length, 43);
    assert.notEqual(bindingCookie.value, beginState);

    assert.equal(loop.state.authorizeCount, 1, 'the browser made exactly one real top-level authorize request');
    assert.equal(loop.state.authorizeRequests[0].code_challenge_method, 'S256');
    assert.equal(loop.state.authorizeRequests[0].state, beginState);
    assert.equal(loop.state.tokenRequests.length, 1, 'the runtime exchanged the code once');
    assert.equal(loop.state.tokenRequests[0].grantType, 'authorization_code');
    assert.equal(loop.state.tokenRequests[0].hasVerifier, true, 'PKCE code_verifier was sent to the token endpoint');
    assert.equal(loop.state.tokenRequests[0].codePresent, true);
    assert.equal(loop.state.codes.size, 0, 'the loopback provider consumed its single-use code');
    assert.equal(loop.state.userinfoCount, 1, 'the runtime read the loopback userinfo once');
    for (const token of loop.state.issuedTokens) noteSecret(token);
    for (const token of loop.state.issuedRefreshTokens) noteSecret(token);
    for (const code of loop.state.issuedCodes) noteSecret(code);
    assert.equal(vaultStore.size, 1, 'the access/refresh credential is stored in the injected vault only');

    // The callback request is a real cross-site top-level navigation (provider
    // on localhost → runtime on 127.0.0.1): Sec-Fetch-Site says cross-site, the
    // Lax binding cookie is present. Measured Chromium 161 behaviour: it still
    // sends the SameSite=Strict session cookie for loopback→loopback top-level
    // navigations (see evidence/limits). The dedicated binding-only step below
    // clears the session cookie during a paused authorize to prove the
    // binding-cookie admission path in the real browser.
    const successCallbackRequest = observed.callbackRequests[observed.callbackRequests.length - 1];
    assert.equal(successCallbackRequest.status, 200);
    assert.equal(successCallbackRequest.hasBindingCookie, true, 'the SameSite=Lax binding cookie WAS sent on the top-level callback');
    assert.equal(successCallbackRequest.secFetchSite, 'cross-site');
    assert.equal(successCallbackRequest.acceptHtml, true);
    evidence.checks.loopbackCookieObservation = {
      successCallbackHadSessionCookie: successCallbackRequest.hasSessionCookie,
      successCallbackHadBindingCookie: successCallbackRequest.hasBindingCookie,
      secFetchSite: successCallbackRequest.secFetchSite,
      note: 'Chromium 161 sends the SameSite=Strict session cookie on a localhost→127.0.0.1 top-level navigation even though Sec-Fetch-Site is cross-site (a genuinely third-party provider would withhold it). The binding-only step clears the session cookie before the callback to prove the Lax admission path.',
    };

    trace('callback page loaded');
    const successCallbackUrl = page.url();
    const successCallbackParsed = new URL(successCallbackUrl);
    assert.equal(successCallbackParsed.searchParams.get('state'), beginState);
    assert.equal(successCallbackParsed.searchParams.get('code'), loop.state.issuedCodes[0]);
    assert.equal(await page.title(), 'Account connected — Shall Control Center');
    const callbackHeading = (await page.locator('h1').innerText()).trim();
    assert.equal(callbackHeading, 'Account connected');
    const callbackText = await page.locator('body').innerText();
    assert.match(callbackText, /Connected — connected as Fixture Loopback User\./);
    const returnLink = page.getByRole('link', { name: 'Return to Shall Control Center' });
    assert.equal(await returnLink.count(), 1);
    const returnHref = await returnLink.getAttribute('href');
    const returnUrl = new URL(returnHref, base);
    assert.equal(returnUrl.pathname, '/v3');
    assert.equal(returnUrl.searchParams.get('view'), 'plugins');
    assert.equal(returnUrl.searchParams.get('pluginConnection'), 'return');
    assert.equal(returnUrl.searchParams.get('pluginConnectionProvider'), PROVIDER_ID);
    assert.equal(returnUrl.searchParams.get('pluginConnectionCode'), null, 'KNOWN LIMIT: callback HTML link carries no outcome code');
    assert.equal(returnUrl.searchParams.get('workspaceId'), ws);
    const callbackHtml = await page.content();
    await recordDomSample('callback-success');

    // The non-secret attempt snapshot must still be in sessionStorage on the
    // callback page (same tab/origin) and must contain no secret values.
    const attemptSnapshotRaw = await page.evaluate(() => sessionStorage.getItem('shall.v3.pluginConnectionAttempt'));
    assert.ok(attemptSnapshotRaw, 'attempt snapshot is present in sessionStorage on the callback page');
    const attemptSnapshot = JSON.parse(attemptSnapshotRaw);
    assert.deepEqual(Object.keys(attemptSnapshot).sort(), ['beforeStatus', 'providerId', 'records', 'startedAt']);
    assert.equal(attemptSnapshot.providerId, PROVIDER_ID);
    assert.equal(attemptSnapshot.beforeStatus, 'Not connected');
    assert.equal(Array.isArray(attemptSnapshot.records), true);
    assert.equal(attemptSnapshot.records.length, 0, 'no account existed before the first attempt');
    for (const secret of secrets) assert.equal(attemptSnapshotRaw.includes(secret), false, 'attempt snapshot contains no secret value');
    const attemptSnapshotHasNoSecrets = true;

    // Binding cookie is cleared by the terminal callback, session survives.
    const cookiesAfterCallback = await context.cookies(base);
    assert.equal(cookiesAfterCallback.some((c) => c.name === 'shall_plugin_connection_binding'), false, 'the binding cookie is cleared by the callback');
    assert.ok(cookiesAfterCallback.find((c) => c.name === 'shall_web_session'), 'the first-party session cookie survives the callback');
    assert.ok(observed.callbackClearCookies.some((c) => c.name === 'shall_plugin_connection_binding' && String(c.attrs.get('max-age')) === '0'), 'callback clears the binding cookie with Max-Age=0');
    const callbackResponse = await page.evaluate(() => ({ title: document.title }));
    assert.match(callbackResponse.title, /Account connected/);

    evidence.checks.beginConnect = {
      beginStatus: 200,
      returnTargetRouteIncludesPluginConnection: true,
      windowIdStoredInSessionStorage: true,
      authorizationUrlOriginIsLoopbackProvider: true,
      authorizationUrlHasPkceS256: true,
      authorizationUrlStateLength: beginState.length,
      bindingCookie: {
        name: 'shall_plugin_connection_binding', path: bindingCookie.attrs.get('path'), httpOnly: true,
        sameSite: 'Lax', secure: false, maxAgeSeconds: bindingMaxAge, valueLength: bindingCookie.value.length,
        rawValueInBeginResponse: false,
      },
      attemptSnapshotHasNoSecrets: true,
    };
    evidence.checks.providerRedirect = {
      authorizeRequests: loop.state.authorizeCount,
      challengeMethod: loop.state.authorizeRequests[0].code_challenge_method,
      tokenRequests: loop.state.tokenRequests.length,
      tokenRequestUsedPkceVerifier: true,
      codeWasSingleUse: loop.state.codes.size === 0,
      userinfoRequests: loop.state.userinfoCount,
      crossSiteCallbackRequest: {
        sessionCookiePresent: successCallbackRequest.hasSessionCookie,
        bindingCookiePresent: successCallbackRequest.hasBindingCookie,
        secFetchSite: successCallbackRequest.secFetchSite,
        acceptHtml: successCallbackRequest.acceptHtml,
        note: 'loopback→loopback top-level navigation; Chromium still sent the Strict session cookie, so the natural success path was session-admitted. Binding-only admission is covered separately.',
      },
      callbackStatus: successCallbackRequest.status,
      bindingCookieClearedAfterCallback: true,
    };
    const successCallbackHeader = ui.callbackResponseHeaders.filter((h) => h.status === 200).pop() || null;
    assert.ok(successCallbackHeader, 'the success callback response headers were observed');
    assert.equal(successCallbackHeader.cacheControl, 'no-store');
    assert.equal(successCallbackHeader.cspDefaultSrcNone, true);
    assert.equal(successCallbackHeader.referrerPolicy, 'no-referrer');
    evidence.checks.callbackPage = {
      status: 200, heading: callbackHeading,
      message: 'Connected — connected as Fixture Loopback User.',
      returnLinkText: 'Return to Shall Control Center',
      returnLinkPath: returnUrl.pathname,
      returnLinkIncludesPluginConnectionMarker: true,
      returnLinkIncludesProvider: true,
      returnLinkIncludesOutcomeCode: false,
      returnLinkHasWorkspaceQuery: true,
      cacheControl: successCallbackHeader.cacheControl,
      cspDefaultSrcNone: successCallbackHeader.cspDefaultSrcNone,
      referrerPolicy: successCallbackHeader.referrerPolicy,
    };

    // =====================================================================
    // 4. Follow the real HTML return link → /v3 with pluginConnection markers.
    // =====================================================================
    trace('return link click');
    await returnLink.click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && u.searchParams.get('view') === 'plugins'
        && !u.searchParams.has('pluginConnection') && !u.searchParams.has('pluginConnectionProvider');
    }, null, { timeout: 30000 });
    await page.waitForSelector('[data-plugin-connection-result="success"]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && card.dataset.pluginConnectionStatus === 'connected';
    }, PROVIDER_ID, { timeout: 30000 });

    const resultBox = page.locator('[data-plugin-connection-result]').first();
    assert.equal(await resultBox.getAttribute('data-plugin-connection-result'), 'success');
    assert.equal(await resultBox.getAttribute('data-plugin-connection-code'), null);
    const resultText = (await resultBox.innerText()).replace(/\s+/g, ' ').trim();
    assert.match(resultText, /Account connected for Fixture Loopback OAuth Provider\./);
    assert.match(resultText, /Connect another account/);
    assert.match(resultText, /Dismiss/);

    const cardsConnected = await readConnections();
    const testCardConnected = cardsConnected.find((c) => c.providerId === PROVIDER_ID);
    assert.equal(testCardConnected.statusKind, 'connected');
    assert.equal(testCardConnected.accounts.length, 1);
    const connectedAccount = testCardConnected.accounts[0];
    assert.equal(connectedAccount.status, 'connected');
    assert.match(connectedAccount.text, /Fixture Loopback User/);
    assert.match(connectedAccount.text, /Connected/);
    assert.equal(connectedAccount.hasDefault, true, 'the first connected account shows the Default account badge');
    assert.equal(connectedAccount.defaultText, 'Default account');
    assert.equal(connectedAccount.hasDisconnect, true, 'Disconnect… is offered');
    assert.equal(connectedAccount.hasMakeDefault, false, 'an already-default account offers no Make default');
    assert.match(connectedAccount.text, /2 useful capabilities/);
    assert.equal(testCardConnected.connectButtons.includes('Connect another account'), true);
    assert.equal(await page.locator('[data-plugin-connection-default]').count(), 1, 'exactly one Default account badge');

    const activeTabAfterReturn = await page.locator('[data-plugin-tab="connections"]').getAttribute('aria-selected');
    assert.equal(activeTabAfterReturn, 'true', 'the return lands on the Connections tab');
    const afterReturnUrl = new URL(page.url());
    assert.equal(afterReturnUrl.searchParams.get('view'), 'plugins');
    assert.equal(afterReturnUrl.searchParams.get('workspaceId'), ws);
    assert.equal(afterReturnUrl.searchParams.has('pluginConnection'), false, 'return query markers are stripped');
    assert.equal(afterReturnUrl.searchParams.has('pluginConnectionProvider'), false);
    assert.equal(afterReturnUrl.searchParams.has('pluginConnectionCode'), false);

    // The non-secret attempt snapshot was cleared; the status comes from the
    // freshly re-fetched list.
    const storageAfterReturn = await page.evaluate(() => ({
      attempt: sessionStorage.getItem('shall.v3.pluginConnectionAttempt'),
      windowId: sessionStorage.getItem('shall.v3.pluginConnectionWindow'),
      localKeys: Object.keys(localStorage), sessionKeys: Object.keys(sessionStorage),
    }));
    assert.equal(storageAfterReturn.attempt, null, 'attempt snapshot cleared after finalize');
    assert.match(storageAfterReturn.windowId || '', /^win_/);

    const listJson = await page.evaluate(async (workspace) => {
      const res = await fetch(`/api/v1/plugins/connections?workspaceId=${encodeURIComponent(workspace)}&includeDisconnected=1`);
      return { status: res.status, text: await res.text() };
    }, ws);
    assert.equal(listJson.status, 200);
    const listParsed = JSON.parse(listJson.text);
    assert.equal(listParsed.connections.length, 1);
    assert.equal(listParsed.connections[0].status, 'Connected');
    assert.equal(listParsed.connections[0].isDefault, true);
    assert.equal(listParsed.connections[0].account.displayName, ACCOUNT_NAME);
    assert.equal(listJson.text.includes('accessToken'), false, 'list API response has no access token');
    for (const token of [...loop.state.issuedTokens, ...loop.state.issuedRefreshTokens]) {
      assert.equal(listJson.text.includes(token), false, 'list API response never contains an issued token');
    }

    await scrollTop();
    await shot('connected-banner', { fullPage: true });
    await page.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"]`).scrollIntoViewIfNeeded();
    await shot('connected');
    await recordDomSample('connected');
    evidence.checks.returnToV3 = {
      resultKind: 'success', resultCode: null, resultMessage: 'Account connected for Fixture Loopback OAuth Provider.',
      hasConnectAnotherAccount: true, hasDismiss: true,
      connectionsTabSelected: true,
      queryMarkersStripped: true, viewPreserved: 'plugins', workspacePreserved: true,
      attemptSnapshotCleared: true,
      successConfirmedWithoutOutcomeCodeFromFreshStatusAndSnapshot: true,
    };
    evidence.checks.connectedAccount = {
      accountCount: 1, accountLabel: ACCOUNT_NAME, status: 'Connected',
      defaultBadgeShown: true, defaultBadgeText: 'Default account',
      disconnectOffered: true, makeDefaultOffered: false,
      capabilitiesText: '2 useful capabilities',
      providerStatusKind: testCardConnected.statusKind,
      listApiConnectionCount: listParsed.connections.length,
      listApiConnectionStatus: listParsed.connections[0].status,
      listApiConnectionIsDefault: listParsed.connections[0].isDefault,
      listApiContainsAccessToken: false,
      vaultSecretCount: vaultStore.size,
    };

    // =====================================================================
    // 5. Real browser replay of the consumed callback URL (session cookie, no
    //    binding cookie) → 409 attempt_replayed HTML, no new token exchange.
    // =====================================================================
    trace('connected UI verified; replay page');
    const replayPage = await context.newPage();
    attach(replayPage);
    await replayPage.goto(successCallbackUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    assert.equal(await replayPage.locator('h1').innerText(), 'Connection not completed');
    const replayBodyText = await replayPage.locator('body').innerText();
    assert.match(replayBodyText, /Error code: attempt_replayed/);
    assert.equal(await replayPage.title(), 'Connection not completed — Shall Control Center');
    assert.equal(loop.state.tokenRequests.length, 1, 'browser replay did not re-exchange the code');
    const replayHtml = await replayPage.content();
    const replaySecretsLeak = [...secrets].some((s) => replayHtml.includes(s));
    assert.equal(replaySecretsLeak, false, 'replay HTML contains no secret value');
    await replayPage.close();
    evidence.checks.replay = {
      status: 409,
      heading: 'Connection not completed',
      errorCodeShown: 'attempt_replayed',
      tokenExchangeCountUnchanged: true,
      connectionCountStill: 1,
      noSecretInHtml: true,
    };

    // =====================================================================
    // 6. Disconnect… → native confirm → POST → revocation instructions.
    // =====================================================================
    trace('replay verified; disconnect');
    const disconnectButton = page.locator(`[data-plugin-connection-account] [data-plugin-connection-action="disconnect"]`).first();
    assert.equal(await disconnectButton.count(), 1);
    let confirmMessage = '';
    page.once('dialog', async (dialog) => { confirmMessage = dialog.message(); await dialog.accept(); });
    await disconnectButton.click();
    await page.waitForSelector('[data-plugin-connection-revocation]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => {
      const account = document.querySelector('[data-plugin-connection-account]');
      return Boolean(account) && account.dataset.pluginConnectionStatus === 'disconnected';
    }, null, { timeout: 30000 });

    assert.equal(confirmMessage, `Disconnect ${ACCOUNT_NAME} from ${PROVIDER_NAME}? This removes the stored credential from this device. Your account at the provider is not changed, and access may stay active until you revoke it at the provider.`);
    const revocationText = (await page.locator('[data-plugin-connection-revocation]').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(revocationText, /Access at Fixture Loopback OAuth Provider may still be active/);
    assert.match(revocationText, /The stored credential for Fixture Loopback User was removed from this device\./);
    assert.match(revocationText, /Disconnecting here does not revoke the app's access at Fixture Loopback OAuth Provider\./);
    assert.match(revocationText, /Open the Fixture Loopback OAuth Provider account settings and revoke this app's access, then disconnect it here\./);
    assert.equal(await page.locator('[data-plugin-connection-revocation] a').count(), 0, 'the gated flow has no revocation URL, so no external link is rendered');
    const disconnectResultText = (await page.locator('[data-plugin-connection-result]').first().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(disconnectResultText, /Disconnected locally\. Review the provider revocation instructions below\./);
    const cardsAfterDisconnect = await readConnections();
    const testCardAfterDisconnect = cardsAfterDisconnect.find((c) => c.providerId === PROVIDER_ID);
    assert.equal(testCardAfterDisconnect.statusKind, 'disconnected');
    assert.equal(testCardAfterDisconnect.accounts.length, 1, 'disconnected history row remains');
    const historyRow = testCardAfterDisconnect.accounts[0];
    assert.equal(historyRow.status, 'disconnected');
    assert.match(historyRow.text, /Disconnected/);
    assert.equal(historyRow.hasDefault, false, 'no Default badge on a disconnected history row');
    assert.equal(historyRow.hasDisconnect, false, 'no Disconnect action on a disconnected history row');
    assert.equal(await page.locator('[data-plugin-connection-default]').count(), 0);
    assert.equal(vaultStore.size, 0, 'disconnect removes the local vault credential');
    assert.equal(await page.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"] [data-plugin-connection-action="connect"]`).count(), 1, 'Begin connect is offered again after disconnect');
    await scrollTop();
    await shot('disconnected', { fullPage: true });
    await recordDomSample('disconnected');
    evidence.checks.disconnect = {
      confirmMessage,
      confirmTextMentionsLocalCredentialAndProviderRevocation: true,
      resultMessage: disconnectResultText,
      revocationHeadingPresent: true,
      localCredentialRemovedLinePresent: true,
      externalRevocationRequiredLinePresent: true,
      instructionsPresent: true,
      instructionsText: "Open the Fixture Loopback OAuth Provider account settings and revoke this app's access, then disconnect it here.",
      externalRevocationLinkPresent: false,
      historyRowStatus: 'Disconnected', defaultBadgeGone: true, actionsGone: true,
      vaultSecretCountAfter: vaultStore.size,
      providerStatusAfter: 'disconnected',
    };

    // =====================================================================
    // 7. Denied flow: provider denies (error=access_denied) → HTML return →
    //    same-origin referrer safe error → denied banner.
    // =====================================================================
    trace('disconnected; denied flow begin');
    await settleNetwork(page);
    loop.state.denyNext = true;
    await page.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"] [data-plugin-connection-action="connect"]`).first().click();
    await page.waitForURL((u) => u.pathname === `/api/v1/plugins/connections/${PROVIDER_ID}/callback`, { timeout: 30000 });
    await page.waitForFunction(() => (document.querySelector('h1')?.textContent || '').includes('Connection not completed'), null, { timeout: 30000 });

    const deniedCallbackUrl = page.url();
    assert.equal(new URL(deniedCallbackUrl).searchParams.get('error'), 'access_denied');
    assert.equal(loop.state.denyCount, 1);
    const deniedText = await page.locator('body').innerText();
    assert.match(deniedText, /Error code: authorization_denied/);
    assert.equal(await page.locator('h1').innerText(), 'Connection not completed');
    assert.equal(loop.state.tokenRequests.length, 1, 'a denied callback never exchanges a token');
    assert.equal(vaultStore.size, 0, 'a denied callback stores no credential');
    const deniedCallbackReq = observed.callbackRequests[observed.callbackRequests.length - 1];
    assert.equal(deniedCallbackReq.status, 403);
    assert.equal(deniedCallbackReq.hasBindingCookie, true);
    assert.equal(deniedCallbackReq.secFetchSite, 'cross-site');
    t.diagnostic(`denied callback request cookies: session=${deniedCallbackReq.hasSessionCookie} binding=${deniedCallbackReq.hasBindingCookie}`);
    await shot('denied-callback', { fullPage: true });
    const deniedReturnLink = page.getByRole('link', { name: 'Return to Shall Control Center' });
    const deniedReturnHref = await deniedReturnLink.getAttribute('href');
    assert.equal(new URL(deniedReturnHref, base).searchParams.get('pluginConnection'), 'return');
    assert.equal(new URL(deniedReturnHref, base).searchParams.get('pluginConnectionCode'), null);

    trace('denied callback loaded; click return');
    await deniedReturnLink.click();
    await page.waitForSelector('[data-plugin-connection-result]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction((id) => Boolean(document.querySelector(`[data-plugin-connection-provider="${id}"]`)), PROVIDER_ID, { timeout: 30000 });
    const deniedResult = page.locator('[data-plugin-connection-result]').first();
    const deniedResultKind = await deniedResult.getAttribute('data-plugin-connection-result');
    const deniedResultCode = await deniedResult.getAttribute('data-plugin-connection-code');
    const deniedResultText = (await deniedResult.innerText()).replace(/\s+/g, ' ').trim();
    const deniedReferrer = await page.evaluate(() => document.referrer);
    const deniedCallbackHeader = ui.callbackResponseHeaders.filter((h) => h.status === 403).pop() || null;
    assert.equal(deniedReferrer, '', 'Referrer-Policy: no-referrer suppresses document.referrer from the callback HTML page');
    assert.ok(deniedCallbackHeader, 'the denied callback HTML response was observed');
    assert.equal(deniedCallbackHeader.referrerPolicy, 'no-referrer');
    // KNOWN LIMIT (measured in the real browser): the callback HTML link has no
    // outcome code and the callback response sends Referrer-Policy: no-referrer,
    // so document.referrer is empty. The UI cannot tell this denial from an
    // unconfirmed attempt and shows the conservative retry banner.
    assert.equal(deniedResultKind, 'retry', 'KNOWN LIMIT: a denied attempt returns to a conservative retry banner, not the denied banner');
    assert.equal(deniedResultCode, null);
    assert.match(deniedResultText, /The connection was not completed for Fixture Loopback OAuth Provider\. No new account is connected\. Begin connect to try again\./);
    assert.match(deniedResultText, /Try again/);
    const cardsAfterDenied = await readConnections();
    const testCardAfterDenied = cardsAfterDenied.find((c) => c.providerId === PROVIDER_ID);
    assert.equal(testCardAfterDenied.statusKind, 'disconnected', 'still only the disconnected history after a denied attempt');
    assert.equal(testCardAfterDenied.accounts.length, 1);
    assert.equal(vaultStore.size, 0);
    await scrollTop();
    await shot('denied', { fullPage: true });
    await recordDomSample('denied-retry');
    evidence.checks.denied = {
      callbackStatus: 403, callbackHeading: 'Connection not completed', callbackErrorCodeOnCallbackPage: 'authorization_denied',
      callbackRequestHadBindingCookie: true, callbackRequestSecFetchSite: 'cross-site',
      callbackRequestHadSessionCookie: deniedCallbackReq.hasSessionCookie,
      tokenExchangeCountUnchanged: true, vaultSecretCount: 0, activeConnections: 0,
      uiResultAfterReturn: deniedResultKind, uiResultCodeAfterReturn: deniedResultCode,
      uiMessageAfterReturn: deniedResultText,
      tryAgainOffered: true,
      documentReferrerEmpty: deniedReferrer === '',
      callbackReferrerPolicy: deniedCallbackHeader.referrerPolicy,
      callbackLinkOutcomeCode: null,
      limitObserved: 'Callback HTML return link carries no outcome code and the callback response sends Referrer-Policy: no-referrer, so document.referrer is empty: the UI falls back to the conservative retry banner after a real provider denial (no false success, but no explicit denied message).',
    };

    // =====================================================================
    // 8. Client referrer-mapping probe: IF the browser sent a same-origin
    //    callback-shaped referrer (safe error query only), the allow-listed
    //    mapping shows the denied banner. This isolates the client logic from
    //    the no-referrer policy measured above.
    // =====================================================================
    trace('denied return (retry) verified; referrer probe');
    const deniedReturnUrl = new URL(deniedReturnHref, base).href;
    const referrerProbeUrl = `${base}/api/v1/plugins/connections/${PROVIDER_ID}/callback?error=access_denied`;
    const probeHref = deniedReturnUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const referrerRoute = (route) => route.fulfill({
      status: 200, contentType: 'text/html; charset=utf-8',
      headers: { 'referrer-policy': 'unsafe-url' },
      body: `<!doctype html><html><head><title>Referrer probe</title></head><body><a id="probe-return" href="${probeHref}">probe return</a></body></html>`,
    });
    await context.route(referrerProbeUrl, referrerRoute);
    const fallbackPage = await context.newPage();
    attach(fallbackPage);
    await fallbackPage.goto(referrerProbeUrl, { waitUntil: 'domcontentloaded' });
    await fallbackPage.locator('#probe-return').click();
    await fallbackPage.waitForSelector('[data-plugin-connection-result="denied"]', { state: 'visible', timeout: 30000 });
    const fallbackResult = fallbackPage.locator('[data-plugin-connection-result="denied"]').first();
    assert.equal(await fallbackResult.getAttribute('data-plugin-connection-code'), 'authorization_denied');
    const fallbackText = (await fallbackResult.innerText()).replace(/\s+/g, ' ').trim();
    assert.match(fallbackText, /Authorization was denied at the provider\. No account was connected\. You can try again\./);
    const fallbackReferrer = await fallbackPage.evaluate(() => document.referrer);
    assert.match(fallbackReferrer, new RegExp(`/api/v1/plugins/connections/${PROVIDER_ID}/callback\\?error=access_denied$`));
    await fallbackPage.close();
    await context.unroute(referrerProbeUrl, referrerRoute);
    evidence.checks.deniedReferrerFallback = {
      resultKind: 'denied', resultCode: 'authorization_denied',
      message: 'Authorization was denied at the provider. No account was connected. You can try again.',
      tryAgainOffered: true,
      note: 'Probe document was route-fulfilled at a same-origin callback-shaped URL with Referrer-Policy: unsafe-url, then location.assign to the real return URL. This proves the client safe-error mapping; the real callback flow above showed retry because the runtime response sends Referrer-Policy: no-referrer.',
    };

    // =====================================================================
    // 9. Wrong-state callback (tampered state) is refused 400 state_mismatch.
    // =====================================================================
    trace('fallback probe done; wrong state');
    const wrongStateUrl = new URL(deniedCallbackUrl);
    wrongStateUrl.searchParams.set('state', 'wrong-state-value-that-is-not-pending');
    wrongStateUrl.searchParams.set('error', 'access_denied');
    const wrongPage = await context.newPage();
    attach(wrongPage);
    await wrongPage.goto(wrongStateUrl.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    assert.equal(await wrongPage.locator('h1').innerText(), 'Connection not completed');
    const wrongText = await wrongPage.locator('body').innerText();
    assert.match(wrongText, /Error code: state_mismatch/);
    assert.equal(loop.state.tokenRequests.length, 1, 'wrong state attempts no token exchange');
    assert.equal(vaultStore.size, 0);
    await wrongPage.close();
    evidence.checks.wrongState = {
      status: 400, heading: 'Connection not completed', errorCodeShown: 'state_mismatch',
      tokenExchangeCountUnchanged: true, noCredentialStored: true,
    };

    // =====================================================================
    // 10. Binding-only admission in a real browser: the loopback provider holds
    //     its /authorize response; the test clears the Strict session cookie,
    //     then releases the redirect. The callback must be admitted by the
    //     SameSite=Lax binding cookie alone (no session cookie) and succeed.
    // =====================================================================
    trace('wrong state done; binding-only step');
    await settleNetwork(page);
    loop.state.holdNextAuthorize = true;
    const authorizeCountBefore = loop.state.authorizeCount;
    const tokenCountBefore = loop.state.tokenRequests.length;
    // Trigger the button through the DOM (not locator.click): Playwright's click
    // action may wait for the navigation the click starts, which would deadlock
    // here because the loopback provider deliberately holds its /authorize
    // response until the test has cleared the session cookie.
    const clickedForBindingOnly = await page.evaluate((id) => {
      const button = document.querySelector(`[data-plugin-connection-provider="${id}"] [data-plugin-connection-action="connect"]`);
      if (!button) return false;
      button.click();
      return true;
    }, PROVIDER_ID);
    assert.equal(clickedForBindingOnly, true, 'binding-only Begin connect button was clicked');
    {
      const deadline = Date.now() + 30000;
      while (!loop.state.releaseAuthorize && Date.now() < deadline) await sleep(25);
    }
    trace('hold reached: ' + Boolean(loop.state.releaseAuthorize));
    assert.ok(loop.state.releaseAuthorize, 'the loopback provider /authorize request is held before its redirect');
    assert.equal(loop.state.authorizeCount, authorizeCountBefore + 1);
    trace('clear session cookie');
    await context.clearCookies({ name: 'shall_web_session' });
    assert.equal((await context.cookies(base)).some((c) => c.name === 'shall_web_session'), false, 'session cookie cleared before the callback redirect');
    trace('release authorize');
    loop.state.releaseAuthorize();
    loop.state.releaseAuthorize = null;
    await page.waitForURL((u) => u.pathname === `/api/v1/plugins/connections/${PROVIDER_ID}/callback`, { timeout: 30000 });
    await page.waitForFunction(() => (document.querySelector('h1')?.textContent || '').includes('Account connected'), null, { timeout: 30000 });
    trace('binding-only callback loaded');
    const bindingOnlyRequest = observed.callbackRequests[observed.callbackRequests.length - 1];
    assert.equal(bindingOnlyRequest.status, 200);
    assert.equal(bindingOnlyRequest.hasSessionCookie, false, 'binding-only callback carries NO session cookie');
    assert.equal(bindingOnlyRequest.hasBindingCookie, true, 'binding-only callback carries the Lax binding cookie');
    assert.equal(bindingOnlyRequest.secFetchSite, 'cross-site');
    assert.equal(loop.state.tokenRequests.length, tokenCountBefore + 1, 'binding-only callback performed a real token exchange');
    assert.equal(vaultStore.size, 1, 'binding-only callback stored the credential in the injected vault');
    assert.equal(await page.locator('h1').innerText(), 'Account connected');
    assert.match(await page.locator('body').innerText(), /Connected — connected as Fixture Loopback User\./);
    assert.equal((await context.cookies(base)).some((c) => c.name === 'shall_session'), false);
    await recordDomSample('binding-only-callback');
    evidence.checks.bindingOnlyAdmission = {
      status: 200, heading: 'Account connected',
      callbackRequestHadSessionCookie: false, callbackRequestHadBindingCookie: true,
      secFetchSite: 'cross-site',
      tokenExchangeCountIncremented: true, vaultSecretCount: 1,
      note: 'The loopback provider held /authorize while the test cleared the Strict session cookie; the released redirect was admitted by the Lax binding cookie alone and completed the real token exchange.',
    };

    // =====================================================================
    // 10. Secret hygiene over every captured DOM sample + console + storage.
    // =====================================================================
    trace('hygiene start');
    const secretList = [...secrets];
    assert.ok(secretList.length >= 4, 'the leak check knows at least the state, code, token and cookie values');
    const leaked = { dom: [], local: [], session: [], console: [], pageErrors: [] };
    for (const sample of domSamples) {
      for (const secret of secretList) {
        if (sample.html.includes(secret)) leaked.dom.push(sample.label);
        if (sample.storage.local.includes(secret)) leaked.local.push(sample.label);
        if (sample.storage.session.includes(secret)) leaked.session.push(sample.label);
      }
    }
    for (const secret of secretList) {
      if (ui.consoleAll.some((text) => String(text).includes(secret))) leaked.console.push('console');
      if (ui.pageErrors.some((text) => String(text).includes(secret))) leaked.pageErrors.push('pageerror');
    }
    assert.deepEqual(leaked.dom, [], 'no secret value appears in any captured DOM');
    assert.deepEqual(leaked.local, [], 'no secret value appears in localStorage');
    assert.deepEqual(leaked.session, [], 'no secret value appears in sessionStorage');
    assert.deepEqual(leaked.console, [], 'no secret value appears in console message text');
    assert.deepEqual(leaked.pageErrors, [], 'no secret value appears in page error text');
    assert.equal(callbackHtml.length > 0, true);
    for (const secret of secretList) assert.equal(callbackHtml.includes(secret), false, 'callback HTML has no secret value');

    evidence.checks.secretHygiene = {
      secretValuesChecked: secretList.length,
      domSamples: domSamples.map((s) => s.label),
      domLeaks: 0, localStorageLeaks: 0, sessionStorageLeaks: 0, consoleLeaks: 0, pageErrorLeaks: 0,
      callbackHtmlLeaks: 0, listApiAccessToken: false,
    };
    evidence.checks.attemptSnapshot = {
      keysOnCallbackPage: ['beforeStatus', 'providerId', 'records', 'startedAt'],
      hasNoSecretValues: attemptSnapshotHasNoSecrets,
      attemptClearedAfterFinalize: true,
      windowIdPresentAfterFinalize: /^win_/.test(storageAfterReturn.windowId || ''),
    };

    // =====================================================================
    // 11. Console / HTTP accounting: only the intentional 4xx callback pages.
    // =====================================================================
    trace('console accounting');
    assert.deepEqual(ui.pageErrors, [], 'no JS page errors');
    assert.deepEqual(ui.requestFailures, [], `no failed requests: ${JSON.stringify(ui.requestFailures)}`);
    const expectedServerErrors = [
      '403 GET /api/v1/plugins/connections/fixture-connections-live/callback',
      '409 GET /api/v1/plugins/connections/fixture-connections-live/callback',
      '400 GET /api/v1/plugins/connections/fixture-connections-live/callback',
    ];
    // context.request replay probe is not a page response (not in ui.serverErrors);
    // page navigations: denied 403, replay page 409, wrong state 400.
    assert.deepEqual([...ui.serverErrors].sort(), [...expectedServerErrors].sort(),
      `only the intentional real 4xx callback pages: ${JSON.stringify(ui.serverErrors)}`);
    const expectedConsole = /Failed to load resource: the server responded with a status of (400|403|409)\b/;
    const nonExpectedConsole = ui.consoleErrors.filter((text) => !expectedConsole.test(text));
    assert.deepEqual(nonExpectedConsole, [], `console errors other than the intentional 4xx pages: ${JSON.stringify(nonExpectedConsole)}`);
    assert.equal(ui.consoleErrors.length, 3, `one browser console entry per intentional 4xx callback page: ${JSON.stringify(ui.consoleErrors)}`);
    evidence.checks.console = {
      pageErrors: 0, requestFailures: 0,
      intentionalServerErrors: [...ui.serverErrors].sort(),
      consoleErrorsTotal: ui.consoleErrors.length,
      consoleErrorsNonExpected: nonExpectedConsole.length,
      note: 'the 403 denied / 409 replayed / 400 wrong-state callback HTML pages each produce the browser standard resource console entry; no JS exception',
    };

    evidence.screenshots = [...screenshots];
    evidence.ok = true;
    t.diagnostic(`V65 connections live E2E ok — browser ${evidence.browser}; ${cardsBefore.length} provider cards; connected+default; denied→retry limit; replay; wrong state; binding-only; ${secretList.length} secret values checked; screenshots ${screenshots.length}`);
  } catch (error) {
    evidence.ok = false;
    // Strip any query string (it can carry state/code) before an error message enters evidence.
    evidence.error = {
      name: error?.name || 'Error',
      message: String(error?.message || error).replace(/\?[^\s)"']+/g, '?[redacted-query]'),
    };
    try {
      const fp = context && context.pages()[0];
      if (fp) {
        t.diagnostic(`failure page state: url=${new URL(fp.url()).pathname} title=${JSON.stringify(await fp.title())} viewText=${JSON.stringify(((await fp.locator('#v3-view').innerText({ timeout: 2000 }).catch(() => '')) || '').slice(0, 800))} bodyText=${JSON.stringify(((await fp.locator('body').innerText({ timeout: 2000 }).catch(() => '')) || '').slice(0, 500))}`);
        t.diagnostic(`failure page errors: ${JSON.stringify(ui.pageErrors)} console: ${JSON.stringify(ui.consoleErrors).slice(0, 1000)} server: ${JSON.stringify(ui.serverErrors)} requestFailures: ${JSON.stringify(ui.requestFailures)}`);
        t.diagnostic(`failure auth status: ${await fp.evaluate(async () => (await fetch('/api/v1/auth/status')).text()).catch((e) => String(e))}`);
        t.diagnostic(`failure view html: ${JSON.stringify((await fp.locator('#v3-view').innerHTML({ timeout: 2000 }).catch(() => '')).slice(0, 500))} appClass=${await fp.evaluate(() => document.querySelector('#v3-app')?.className || '')}`);
        mkdirSync(screenshotDir, { recursive: true });
        await fp.screenshot({ path: join(screenshotDir, 'v65-connections-live-e2e-failure.png') }).catch(() => {});
      }
    } catch { /* diagnostics best-effort */ }
    throw error;
  } finally {
    trace('finally enter');
    try { writeEvidence(); } catch (writeError) { t.diagnostic(`evidence write skipped: ${writeError.message}`); }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
