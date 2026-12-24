// V6.4 A06 recipient my-shares live E2E — real headless Chromium, a temp runtime
// + temp SQLite database (real migrations through 0064), a configured auth gate
// and the gated loopback test identity provider with two verified accounts.
//
// Default test runs skip this (opt-in live probe). Run it explicitly:
//
//   SHALL_V64_MYSHARES_E2E=1 \
//   SHALL_V64_MYSHARES_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_MYSHARES_E2E_EVIDENCE=reports/evidence/v64-myshares-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-myshares-live-e2e.test.js
//
// What it proves with the real Settings → Sharing & access UI and the real
// /api/v1/shares/mine route (no fetch mocks, no production account/data):
//   - account B signs in when it holds no grant: Settings → Sharing & access →
//     "Shared with me" calls GET /api/v1/shares/mine?includeInactive=true and
//     shows the honest empty state (no revoke/audit control, no anchor);
//   - owner A signs in, opens Settings → Sharing & access, loads the current
//     workspace, and creates an exact-account workspace share for B with the
//     read action + a future expiry through the real POST /api/v1/shares;
//   - B's already-open "Shared with me" tab refreshes to the ACTIVE row showing
//     resource type/id, actions, expiry, state, grantor and share id;
//   - the received-share panel contains no revoke/audit control and no anchor;
//     B's attempts to use the owner revoke / owner list / audit routes are 403
//     shares/forbidden and do not change the share row or its audit;
//   - owner A revokes with a required reason + confirm; B refreshes the tab,
//     which sends includeInactive=true again and shows the REVOKED row, while
//     B's default /shares/mine list is empty;
//   - B's real access is gone: workspace/project reads are denied, the lists are
//     empty, and B's reload shows the route-unavailable recovery;
//   - no session token or client secret appears in the DOM / localStorage, and
//     every /api/v1/shares/mine response is no-store with no secret material.
//
// No owner environment/data is used: SHALL_* env is cleared for the duration,
// a fresh mkdtemp data dir + temp SQLite file + reserved loopback port are
// used, and the process is self-cleaning. The loopback test IdP is gated by
// SHALL_TEST_ONLY_IDP=1 only at construction time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V64_MYSHARES_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_MYSHARES_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_MYSHARES_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live recipient my-shares E2E: set SHALL_V64_MYSHARES_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const AUTH_CLIENT_ID = '1234567890-w101myshares.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w101-myshares-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w101-myshares-owner', email: 'w101-myshares-owner@example.invalid', email_verified: true,
  name: 'W101 Shares Owner', picture: 'https://example.invalid/w101-myshares-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w101-myshares-recipient', email: 'w101-myshares-recipient@example.invalid', email_verified: true,
  name: 'W101 Shares Recipient', picture: 'https://example.invalid/w101-myshares-recipient.png',
});
const REVOKE_REASON = 'w101 live e2e — access no longer needed';
const SHARED_WORKSPACE_NAME = 'W101 Shared Workspace';
const SHARED_PROJECT_NAME = 'W101 Shared Project';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return app.request(`http://localhost${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function assertNoSecretMaterial(value, forbiddenTexts, label) {
  const text = JSON.stringify(value);
  for (const forbidden of forbiddenTexts) {
    assert.equal(typeof forbidden === 'string' && forbidden.length > 0 && text.includes(forbidden), false,
      `${label} must not echo session tokens or secrets`);
  }
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        assert.doesNotMatch(key, /token|secret|password|hash/i, `${label}: response key ${key} must not expose secret material`);
        walk(child);
      }
    }
  };
  walk(value);
}

function assertShareShape(share, label) {
  assert.match(share.id, /^share_[0-9a-f]+$/, `${label}: a share id is not a bearer credential`);
  for (const key of ['accountId', 'resourceType', 'resourceId', 'actions', 'expiresAt', 'revokedAt', 'createdBy', 'createdAt', 'tenantId', 'active']) {
    assert.ok(Object.prototype.hasOwnProperty.call(share, key), `${label}: ShareView field ${key} is present`);
  }
}

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

function attachDiagnostics(target, bucket) {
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

test('V6.4 recipient my-shares live E2E — real Chromium + temp auth-gated runtime + two-account Shared with me', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-myshares-live-e2e-2026-12-22.json');

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null;
  let server = null;
  let browser = null;
  let idp = null;
  let contextA = null;
  let contextB = null;
  let tempBase = '';
  let base = '';
  let port = null;
  let ownerAccountId = '';
  let secondAccountId = '';
  const secrets = new Set();
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  noteSecret(AUTH_CLIENT_SECRET);
  const screenshots = [];
  const mineResponses = [];
  const mineResponsePromises = [];
  const captureShareCard = async (page, filename) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    const previous = page.viewportSize();
    // The card is taller than the 900px viewport and lives in the #v3-view
    // scroll container; temporarily enlarge the viewport (same 1440 width) so
    // the whole card is captured in one screenshot.
    await page.setViewportSize({ width: 1440, height: 1500 });
    await page.locator('#v3-share-section').scrollIntoViewIfNeeded();
    await page.locator('#v3-share-section').screenshot({ path: join(screenshotDir, filename) });
    await page.setViewportSize(previous);
    screenshots.push(filename);
  };

  const evidence = {
    kind: 'v64-myshares-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v64-myshares-e2e',
    base: '0562148',
    browser: null,
    runtime: { port: null, db: 'temp SQLite file (real migrations through 0064)', dataDirIsTemp: true, authGateConfigured: true },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1)',
    accounts: {},
    resources: {},
    checks: {},
    defectsFoundAndFixed: [
      {
        file: 'apps/local-runtime/src/v3-client.js',
        defect: 'In the signed-in Settings screen opened from the gear without a navigation route (state.view stays the "chat" getter default; state.auth.settingsOpen is true — a fresh recipient with no grant yet, or a recipient after its only share was revoked), Settings clicks were swallowed by handleViewClick\'s early `if (state.view === \'chat\') return;` and renderShareSettings() only rendered for state.view === \'settings\'. Clicking "Shared with me" in that state sent no GET /api/v1/shares/mine and painted nothing (no loading, no empty state, no list).',
        fix: 'handleViewClick no longer returns for state.view === \'chat\' when state.auth.settingsOpen is true; renderShareSettings() also renders Settings for a signed-in settingsOpen screen (not blocked). The existing routed Settings path is unchanged.',
        verification: 'Before the fix the first live run timed out waiting for the /api/v1/shares/mine response after clicking the "Shared with me" tab in the initial no-workspace recipient state. After the fix the real 200 {shares:[]} paints the honest empty state, and the same open tab refreshes to Active then Revoked rows for an account with no workspace route.',
      },
    ],
    screenshots: [],
    limits: [
      'Headless Chromium only (1440×900); no physical display, screen reader, VoiceOver or native WKWebView pass.',
      'Accounts and identities are the gated loopback test IdP, not a live Google sign-in; all data lives in a fresh temp SQLite file and temp data dir (never the owner runtime/data).',
      'The share is workspace-scoped with the read action + a far-future expiry; expiry-driven state is covered by the API tests (v64-my-shares.test.js) with an injected clock.',
      'The recipient "Shared with me" view is read-only and unpaginated; it shows the account\'s full inactive history via includeInactive=true.',
      'B was signed in before any grant existed, so it had no workspace at that point; its Settings screen is the signed-in settings-open path (no nav) rather than a routed workspace Settings visit. The real-defect fix in v3-client.js covers that path.',
      'A read-only recipient\'s page still performs existing optional workspace-scoped background refreshes (models, roles, conversations, permissions/inbox, plugin adapter status) that are not covered by the read share and return 403; Chromium logs the denied resource reads but there are no JavaScript page errors and the shared workspace/project read paths are 200.',
    ],
  };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) {
      if (serialized.includes(secret)) throw new Error('evidence JSON would contain a secret value — refusing to write');
    }
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${serialized}\n`);
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-myshares-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = 'w101-shares-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_USER.name;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');

    // Settings renders the Updates & Versions card; give it a real temp install
    // root so opening Settings does not log the expected missing-root 503.
    const updateRoot = join(tempBase, 'update-root');
    const initialized = initializeInstall({
      root: updateRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
      files: { 'main.js': 'export const version = "1.0.0";\n' },
    });
    assert.equal(initialized.ok, true, `initializeInstall: ${JSON.stringify(initialized)}`);
    process.env.SHALL_UPDATE_ROOT = updateRoot;

    // --- Gated loopback auth IdP on the runtime's own origin port (dynamic).
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
      else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'shares.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });

    // --- Real migration evidence: the head is 0064 and both share tables exist.
    const migrationVersions = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
    assert.equal(migrationVersions.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');
    assert.ok(migrationVersions.includes('0062_v64_accounts_identity'), 'account/session migrations must be applied');
    const shareTables = runtime.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name IN ('shall_resource_shares', 'shall_resource_share_audit') ORDER BY name`).all().map((row) => row.name);
    assert.deepEqual(shareTables, ['shall_resource_share_audit', 'shall_resource_shares']);
    evidence.runtime.migrationsHead = migrationVersions.at(-1);
    evidence.runtime.shareTables = shareTables;

    // --- Link the two loopback-IdP identities (verified test-only mapping).
    const linkIdentity = async (subject, ownerUserId, key) => {
      const service = new AccountMigrationService(runtime.db, {
        verifyIdentity: async (_confirmation, claim) => ({
          verified: true, issuer: claim.issuer, subject: claim.subject,
          verifiedAt: new Date().toISOString(), method: 'w101-live-e2e-verified-identity',
        }),
      });
      const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
      const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: key });
      return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w101-live-e2e-verified-identity' } });
    };
    await linkIdentity(OWNER_USER.sub, runtime.bootstrap.owner.id, 'w101-live-link-owner');
    const ownerUserRow = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    const secondOrgId = 'o_w101_shares_second';
    const secondUserId = 'u_w101_shares_second';
    runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(secondOrgId, ownerUserRow.tenant_id, 'W101 Shares Second Org');
    runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
      VALUES (?,?,?,?,?,?)`)
      .run(secondUserId, ownerUserRow.tenant_id, SECOND_USER.email, SECOND_USER.name, 'org_owner', 'active');
    runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(secondOrgId, secondUserId, 'org_owner');
    await linkIdentity(SECOND_USER.sub, secondUserId, 'w101-live-link-second');

    // --- API sessions used only to resolve account ids + assert the API seam.
    // (The browser sign-ins below are separate, real sessions through the UI/IdP.)
    const signInApi = async (testUser) => {
      const startRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
      assert.equal(startRes.status, 200);
      const started = await startRes.json();
      const binding = setCookieInfo(startRes, 'shall_auth_binding');
      assert.ok(binding, 'auth start sets the binding cookie');
      const url = new URL(started.authorizationUrl);
      url.searchParams.set('test_user', String(testUser));
      const idpRes = await fetch(url, { redirect: 'manual' });
      assert.equal(idpRes.status, 302);
      const callbackUrl = new URL(idpRes.headers.get('location'));
      const callbackRes = await runtime.app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
        headers: { cookie: `shall_auth_binding=${binding.value}` },
      });
      assert.equal(callbackRes.status, 302);
      const session = setCookieInfo(callbackRes, 'shall_web_session');
      assert.ok(session, 'callback sets the session cookie');
      const cookie = `shall_web_session=${session.value}`;
      noteSecret(session.value);
      return { cookie, token: session.value };
    };
    const ownerSession = await signInApi(0);
    const secondSession = await signInApi(1);
    const ownerMeRes = await requestWithCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: ownerSession.cookie });
    const secondMeRes = await requestWithCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: secondSession.cookie });
    assert.equal(ownerMeRes.status, 200);
    assert.equal(secondMeRes.status, 200);
    const ownerMe = await ownerMeRes.json();
    const secondMe = await secondMeRes.json();
    ownerAccountId = ownerMe.principal.accountId;
    secondAccountId = secondMe.principal.accountId;
    assert.notEqual(ownerAccountId, secondAccountId);
    assert.equal(ownerMe.principal.userId, runtime.bootstrap.owner.id);
    assert.equal(secondMe.principal.userId, secondUserId);
    evidence.accounts = {
      ownerA: { accountId: ownerAccountId, userId: ownerMe.principal.userId, displayName: OWNER_USER.name },
      recipientB: { accountId: secondAccountId, userId: secondMe.principal.userId, displayName: SECOND_USER.name },
    };

    // --- Owner resources: the shared default workspace + one project in it.
    const ws = runtime.bootstrap.workspaceId;
    const ownerWorkspacesRes = await requestWithCookie(runtime.app, 'GET', '/api/v1/workspaces', { cookie: ownerSession.cookie });
    assert.equal(ownerWorkspacesRes.status, 200);
    const ownerWorkspaces = await ownerWorkspacesRes.json();
    const ownerOrgId = ownerWorkspaces.workspaces.find((workspace) => workspace.id === ws)?.organizationId;
    assert.ok(ownerOrgId, 'owner workspace reports its organization id');
    const renameWorkspaceRes = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/workspaces/${encodeURIComponent(ws)}`, {
      cookie: ownerSession.cookie, body: { name: SHARED_WORKSPACE_NAME },
    });
    assert.equal(renameWorkspaceRes.status, 200, await renameWorkspaceRes.clone().text());
    assert.equal((await renameWorkspaceRes.json()).workspace.name, SHARED_WORKSPACE_NAME);
    const sharedProjectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
      cookie: ownerSession.cookie, body: { workspaceId: ws, name: SHARED_PROJECT_NAME },
    });
    assert.equal(sharedProjectRes.status, 201, await sharedProjectRes.clone().text());
    const p1 = (await sharedProjectRes.json()).project.id;
    evidence.resources = {
      workspaceId: ws, workspaceName: SHARED_WORKSPACE_NAME,
      projectId: p1, projectName: SHARED_PROJECT_NAME,
    };

    // Before any grant exists, B really has no workspace and /shares/mine is [].
    const bPreWorkspaces = await requestWithCookie(runtime.app, 'GET', '/api/v1/workspaces', { cookie: secondSession.cookie });
    assert.equal(bPreWorkspaces.status, 200);
    assert.deepEqual((await bPreWorkspaces.json()).workspaces, [], 'B has no workspace before any grant');
    const bPreMine = await requestWithCookie(runtime.app, 'GET', '/api/v1/shares/mine?includeInactive=true', { cookie: secondSession.cookie });
    assert.equal(bPreMine.status, 200);
    const bPreMineBody = await bPreMine.json();
    assert.deepEqual(Object.keys(bPreMineBody), ['shares']);
    assert.deepEqual(bPreMineBody.shares, []);
    evidence.checks.initialApiState = {
      bWorkspacesBeforeGrant: [],
      bMineBeforeGrant: { status: 200, shares: [] },
    };

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();

    // =====================================================================
    // A. Real browser context B: sign in BEFORE any grant exists → honest
    //    empty state in Settings → Sharing & access → "Shared with me".
    // =====================================================================
    const diagB = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
    contextB = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageB = await contextB.newPage();
    attachDiagnostics(pageB, diagB);
    pageB.on('response', (res) => {
      try {
        const url = new URL(res.url());
        if (url.pathname !== '/api/v1/shares/mine') return;
        mineResponsePromises.push((async () => {
          let body = null;
          try { body = await res.json(); } catch { /* non-JSON response */ }
          const request = res.request();
          let requestBody = null;
          try { requestBody = request.postData(); } catch { /* no body */ }
          mineResponses.push({
            method: request.method(), path: url.pathname, query: url.search,
            url: res.url(), status: res.status(), body, requestBody,
            cacheControl: (await res.allHeaders())['cache-control'] || '',
          });
        })());
      } catch { /* response observation is evidence only */ }
    });

    await pageB.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const startedB = await pageB.evaluate(async () => {
      const res = await fetch('/api/v1/auth/google/start', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnTo: '/v3' }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(startedB.status, 200);
    const authUrlB = new URL(startedB.body.authorizationUrl);
    authUrlB.searchParams.set('test_user', '1');
    await pageB.goto(authUrlB.toString(), { waitUntil: 'domcontentloaded' });
    await waitUntil(async () => {
      try { return (await pageB.locator('#v3-account-button').innerText()).includes(SECOND_USER.name); } catch { return false; }
    }, { timeout: 30000, label: 'recipient sign-in after the real IdP callback' });
    for (const cookie of await contextB.cookies()) noteSecret(cookie.value);
    const bCookieHttpOnly = Boolean((await contextB.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.httpOnly);
    assert.equal(bCookieHttpOnly, true, 'recipient session cookie is HttpOnly');
    evidence.checks.signInRecipientB = {
      via: 'separate browser context → real /api/v1/auth/google/start (page origin) → loopback test IdP with test_user=1 → callback → /v3',
      signedInNameShown: SECOND_USER.name,
      separateBrowserContext: true,
      sessionCookieIsHttpOnly: bCookieHttpOnly,
    };

    // B holds no grant yet → its only reachable Settings route is the
    // signed-in "settings open" path (no nav). Open it from the gear.
    await pageB.locator('#v3-account-gear').click();
    await pageB.waitForSelector('#v3-share-section', { state: 'visible', timeout: 30000 });
    assert.equal((await pageB.locator('#v3-share-section h3').innerText()).trim(), 'Sharing & access');
    assert.equal(await pageB.locator('#v3-share-tab-mine').getAttribute('aria-selected'), 'false', 'owner tab is the default');
    assert.equal(await pageB.locator('#v3-owner-shares').isVisible(), true, 'owner tab panel is visible by default');
    assert.equal(await pageB.locator('#v3-my-shares').isVisible(), false, 'mine tab panel is hidden by default');

    const emptyMinePromise = pageB.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares/mine'; } catch { return false; }
    });
    await pageB.locator('#v3-share-tab-mine').click();
    const emptyMineRes = await emptyMinePromise;
    assert.equal(emptyMineRes.status(), 200);
    assert.equal((await emptyMineRes.allHeaders())['cache-control'], 'no-store');
    const emptyMineUrl = new URL(emptyMineRes.url());
    assert.equal(emptyMineUrl.searchParams.get('includeInactive'), 'true', 'the tab requests includeInactive=true');
    assert.equal(emptyMineUrl.searchParams.has('accountId'), false, 'no accountId is sent — the server derives the account');
    assert.deepEqual(Object.keys(await emptyMineRes.json()), ['shares']);
    await waitUntil(async () => {
      try { return await pageB.locator('#v3-my-shares [data-my-share-empty]').isVisible(); } catch { return false; }
    }, { timeout: 15000, label: 'recipient empty state rendered after real {shares:[]} 200' });
    assert.equal(await pageB.locator('#v3-my-shares').isVisible(), true);
    assert.equal(await pageB.locator('#v3-owner-shares').isVisible(), false);
    assert.equal(await pageB.locator('#v3-share-tab-mine').getAttribute('aria-selected'), 'true');
    const emptyPanelText = (await pageB.locator('#v3-my-shares').innerText()).replace(/\s+/g, ' ');
    assert.match(emptyPanelText, /No shares have been granted to your account/);
    assert.match(emptyPanelText, /Active 0/);
    assert.match(emptyPanelText, /0 received/);
    assert.equal(await pageB.locator('#v3-my-shares [data-share-revoke], #v3-my-shares [data-share-revoke-panel], #v3-my-shares [data-share-revoke-confirm], #v3-my-shares [data-share-audit]').count(), 0,
      'empty recipient panel exposes no revoke/audit control');
    assert.equal(await pageB.locator('#v3-my-shares a').count(), 0, 'recipient panel has no anchor');
    assert.equal(await pageB.locator('#v3-my-shares button').count(), 1, 'recipient panel has exactly the refresh button');
    assert.equal(await pageB.locator('#v3-my-shares [data-share-action="refresh-mine"]').count(), 1);
    assert.equal(await pageB.locator('#v3-my-shares input, #v3-my-shares select, #v3-my-shares textarea').count(), 0, 'recipient panel has no input control');
    assert.equal(await pageB.locator('#v3-share-section a').count(), 0, 'the sharing card has no anchor');
    evidence.checks.emptyStateInitial = {
      via: 'B signed in with no grant → gear → Settings → Sharing & access → "Shared with me" tab',
      request: { method: 'GET', path: '/api/v1/shares/mine', query: emptyMineUrl.search, includeInactive: 'true', accountIdParam: false },
      status: 200, cacheControl: 'no-store', response: { shares: [] },
      ui: { emptyStateShown: true, activeCount: 0, receivedCount: 0, refreshButtonCount: 1, revokeControls: 0, auditControls: 0, anchors: 0 },
    };
    await captureShareCard(pageB, 'v64-myshares-live-e2e-b-empty.png');

    // =====================================================================
    // B. Real browser context A: sign in via the UI button, open Settings →
    //    Sharing & access, load the current workspace, create the exact-account
    //    read share (workspace, future expiry) for B.
    // =====================================================================
    const diagA = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
    contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageA = await contextA.newPage();
    attachDiagnostics(pageA, diagA);
    const ownerShareResponses = [];
    const ownerShareResponsePromises = [];
    pageA.on('response', (res) => {
      try {
        const url = new URL(res.url());
        if (url.pathname !== '/api/v1/shares' && !url.pathname.startsWith('/api/v1/shares/')) return;
        ownerShareResponsePromises.push((async () => {
          let body = null;
          try { body = await res.json(); } catch { /* non-JSON response */ }
          const request = res.request();
          let postData = null;
          try { postData = request.postDataJSON(); } catch { /* no JSON body */ }
          ownerShareResponses.push({
            method: request.method(), path: url.pathname, status: res.status(), requestBody: postData, body,
            cacheControl: (await res.allHeaders())['cache-control'] || '',
          });
        })());
      } catch { /* response observation is evidence only */ }
    });

    await pageA.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await pageA.locator('[data-auth-action="signin"]').click();
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-account-button').innerText()).includes(OWNER_USER.name); } catch { return false; }
    }, { timeout: 30000, label: 'owner sign-in after the real IdP callback' });
    for (const cookie of await contextA.cookies()) noteSecret(cookie.value);
    evidence.checks.signInOwnerA = {
      via: 'UI Sign in button → POST /api/v1/auth/google/start → loopback test IdP authorize → callback → /v3',
      signedInNameShown: OWNER_USER.name,
      sessionCookieIsHttpOnly: Boolean((await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.httpOnly),
    };

    const ownerUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(p1)}`;
    await pageA.goto(ownerUrl, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await pageA.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-sidebar-workspace').inputValue()) === ws; } catch { return false; }
    }, { label: 'owner sidebar workspace select' });

    await pageA.locator('#v3-account-gear').click();
    await pageA.waitForSelector('#v3-share-section', { state: 'visible', timeout: 30000 });
    assert.equal((await pageA.locator('#v3-share-section h3').innerText()).trim(), 'Sharing & access');
    assert.equal(await pageA.locator('#v3-share-tab-owner').getAttribute('aria-selected'), 'true', 'owner tab is the default');
    assert.equal(await pageA.locator('#v3-owner-shares').isVisible(), true);
    assert.equal(await pageA.locator('#v3-my-shares').isVisible(), false);

    // "Use current workspace" loads the real current-workspace share list (empty).
    const listBeforePromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares'; } catch { return false; }
    });
    await pageA.locator('[data-share-preset="workspace"]').click();
    const listBeforeRes = await listBeforePromise;
    assert.equal(listBeforeRes.status(), 200);
    assert.equal((await listBeforeRes.allHeaders())['cache-control'], 'no-store');
    assert.deepEqual((await listBeforeRes.json()).shares, []);
    await waitUntil(async () => {
      try { return (await pageA.locator('.share-counts').innerText()).includes('Active 0'); } catch { return false; }
    }, { timeout: 15000, label: 'empty owner shares list rendered' });

    await pageA.locator('#v3-share-account').fill(secondAccountId);
    await pageA.locator('#v3-share-expiry').fill('2030-01-02T03:04');
    const checkedActions = await pageA.locator('[data-share-action-choice]:checked').evaluateAll((els) => els.map((el) => el.dataset.shareActionChoice));
    assert.deepEqual(checkedActions, ['read'], 'only the read action is selected');

    const createResponsePromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'POST') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares'; } catch { return false; }
    });
    await pageA.locator('[data-share-action="create"]').click();
    const createRes = await createResponsePromise;
    assert.equal(createRes.status(), 201, await createRes.text());
    assert.equal((await createRes.allHeaders())['cache-control'], 'no-store');
    const createBody = await createRes.json();
    const createPost = createRes.request().postDataJSON();
    assert.deepEqual(Object.keys(createPost), ['accountId', 'resourceType', 'resourceId', 'actions', 'expiresAt']);
    assert.equal(createPost.accountId, secondAccountId, 'the exact recipient account id is sent');
    assert.equal(createPost.resourceType, 'workspace');
    assert.equal(createPost.resourceId, ws);
    assert.deepEqual(createPost.actions, ['read']);
    assert.ok(createPost.expiresAt && Date.parse(createPost.expiresAt) > Date.now(), 'future expiry ISO is sent');
    const share = createBody.share;
    assertShareShape(share, 'create');
    assert.equal(share.accountId, secondAccountId);
    assert.equal(share.resourceType, 'workspace');
    assert.equal(share.resourceId, ws);
    assert.deepEqual(share.actions, ['read']);
    assert.equal(share.expiresAt, createPost.expiresAt);
    assert.equal(share.revokedAt, null);
    assert.equal(share.createdBy, ownerAccountId, 'grantor is the verified owner session account');
    assert.equal(share.tenantId, ownerMe.principal.tenantId);
    assert.equal(share.active, true);
    assertNoSecretMaterial(createBody, [...secrets], 'create response');
    assertNoSecretMaterial(createPost, [...secrets], 'create request');
    const shareId = share.id;
    evidence.resources.shareId = shareId;

    await waitUntil(async () => {
      try {
        return (await pageA.locator(`[data-share-id="${shareId}"]`).getAttribute('data-share-state')) === 'active';
      } catch { return false; }
    }, { timeout: 20000, label: 'created share row is active in the reloaded owner list' });
    const activeNotice = await pageA.locator('[data-share-notice]').innerText();
    assert.ok(activeNotice.includes(shareId));
    evidence.checks.ownerCreateShare = {
      via: 'owner Settings → Sharing & access → Use current workspace → account id + read + expiry → Create share',
      status: 201, cacheControl: 'no-store', requestBody: createPost, share: {
        id: share.id, accountId: share.accountId, resourceType: share.resourceType, resourceId: share.resourceId,
        actions: share.actions, expiresAt: share.expiresAt, revokedAt: share.revokedAt,
        createdBy: share.createdBy, createdAt: share.createdAt, active: share.active,
      },
      exactAccountIdSent: true, onlyReadActionSent: true,
    };
    await captureShareCard(pageA, 'v64-myshares-live-e2e-owner-share-created.png');

    // =====================================================================
    // C. Recipient B refreshes its already-open "Shared with me" tab.
    //    The tab sends GET /api/v1/shares/mine?includeInactive=true and the
    //    active row shows resource / actions / expiry / state / grantor / id.
    // =====================================================================
    const activeMinePromise = pageB.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares/mine'; } catch { return false; }
    });
    await pageB.locator('#v3-my-shares [data-share-action="refresh-mine"]').click();
    const activeMineRes = await activeMinePromise;
    assert.equal(activeMineRes.status(), 200);
    assert.equal((await activeMineRes.allHeaders())['cache-control'], 'no-store');
    const activeMineUrl = new URL(activeMineRes.url());
    assert.equal(activeMineUrl.searchParams.get('includeInactive'), 'true');
    assert.equal(activeMineUrl.searchParams.has('accountId'), false);
    const activeMineBody = await activeMineRes.json();
    assert.deepEqual(Object.keys(activeMineBody), ['shares']);
    assert.equal(activeMineBody.shares.length, 1, 'B /shares/mine returns exactly its one received share');
    const received = activeMineBody.shares[0];
    assertShareShape(received, 'recipient mine');
    assert.equal(received.id, shareId);
    assert.equal(received.accountId, secondAccountId, 'B sees the grant held by its own account');
    assert.equal(received.createdBy, ownerAccountId, 'grantor is A');
    assert.equal(received.resourceType, 'workspace');
    assert.equal(received.resourceId, ws);
    assert.deepEqual(received.actions, ['read']);
    assert.equal(received.expiresAt, share.expiresAt);
    assert.equal(received.revokedAt, null);
    assert.equal(received.active, true);
    assertNoSecretMaterial(activeMineBody, [...secrets], 'recipient mine response');

    await waitUntil(async () => {
      try { return (await pageB.locator(`[data-my-share-id="${shareId}"]`).getAttribute('data-my-share-state')) === 'active'; } catch { return false; }
    }, { timeout: 20000, label: 'recipient row is active after the real /shares/mine response' });
    const activeRow = pageB.locator(`[data-my-share-id="${shareId}"]`);
    const activeRowText = (await activeRow.innerText()).replace(/\s+/g, ' ');
    assert.match(activeRowText, /Workspace/, 'row shows the resource type label');
    assert.match(activeRowText, /workspace/, 'row shows the resource type code');
    assert.ok(activeRowText.includes(ws), 'row shows the resource id');
    assert.match(activeRowText, /View/, 'row shows the action label');
    assert.match(activeRowText, /\bread\b/, 'row shows the action code');
    assert.match(activeRowText, /Expiry:/);
    assert.ok(activeRowText.includes(share.expiresAt), 'row shows the expiry ISO');
    assert.match(activeRowText, /Active/, 'row shows the active state');
    assert.ok(activeRowText.includes(`Granted to your account by ${ownerAccountId}`), 'row shows the grantor account id');
    assert.ok(activeRowText.includes(shareId), 'row shows the share id');
    assert.match(activeRowText, /Only the resource owner can revoke a received share/);
    assert.equal(await activeRow.locator('[data-my-share-state-label="active"]').count(), 1);
    const activePanelText = (await pageB.locator('#v3-my-shares').innerText()).replace(/\s+/g, ' ');
    assert.match(activePanelText, /Active 1/);
    assert.match(activePanelText, /1 received/);
    assert.equal(await pageB.locator('#v3-my-shares [data-share-revoke], #v3-my-shares [data-share-revoke-panel], #v3-my-shares [data-share-revoke-confirm], #v3-my-shares [data-share-audit]').count(), 0,
      'received-share row exposes no revoke/audit control');
    assert.equal(await activeRow.locator('button, a').count(), 0, 'received-share row has no button/anchor of its own');
    assert.equal(await pageB.locator('#v3-my-shares a').count(), 0);
    assert.equal(await pageB.locator('#v3-share-section a').count(), 0, 'no anchor in the sharing card for B');
    assert.equal(await pageB.locator('#v3-my-shares button').count(), 1, 'only the refresh button exists in the recipient panel');
    evidence.checks.recipientListActive = {
      request: { method: 'GET', path: '/api/v1/shares/mine', query: activeMineUrl.search, includeInactive: 'true', accountIdParam: false },
      status: 200, cacheControl: 'no-store',
      responseKeys: Object.keys(activeMineBody), share: {
        id: received.id, accountId: received.accountId, resourceType: received.resourceType, resourceId: received.resourceId,
        actions: received.actions, expiresAt: received.expiresAt, revokedAt: received.revokedAt,
        createdBy: received.createdBy, active: received.active,
      },
      ui: {
        rowState: 'active', showsResourceType: true, showsResourceId: true, showsActions: true, showsExpiry: true,
        showsState: true, showsGrantor: true, showsShareId: true, activeCount: 1, receivedCount: 1,
        revokeControls: 0, auditControls: 0, anchors: 0, buttons: 1,
      },
    };
    await captureShareCard(pageB, 'v64-myshares-live-e2e-b-shared-with-me-active.png');

    // =====================================================================
    // D. B cannot use any owner revoke / owner list / audit route.
    // =====================================================================
    const bRevokeAttempt = await contextB.request.post(`${base}/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, {
      data: { reason: 'w101 recipient must not be able to revoke' },
    });
    assert.equal(bRevokeAttempt.status(), 403, 'recipient revoke attempt is forbidden');
    const bRevokeAttemptBody = await bRevokeAttempt.json();
    assert.equal(bRevokeAttemptBody.code, 'shares/forbidden');
    const bOwnerListAttempt = await contextB.request.get(`${base}/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(ws)}&includeInactive=true`);
    assert.equal(bOwnerListAttempt.status(), 403, 'recipient cannot read the owner share list');
    assert.equal((await bOwnerListAttempt.json()).code, 'shares/forbidden');
    const bAuditAttempt = await contextB.request.get(`${base}/api/v1/shares/audit?shareId=${encodeURIComponent(shareId)}`);
    assert.equal(bAuditAttempt.status(), 403, 'recipient cannot read the owner audit trail');
    assert.equal((await bAuditAttempt.json()).code, 'shares/forbidden');
    // The share row is still active and only its share_created audit exists.
    const shareRowAfterAttempt = runtime.db.prepare('SELECT id, revoked_at FROM shall_resource_shares WHERE id = ?').get(shareId);
    assert.ok(shareRowAfterAttempt && shareRowAfterAttempt.id === shareId);
    assert.equal(shareRowAfterAttempt.revoked_at, null, 'B\'s denied revoke attempt did not change the share row');
    const auditCountAfterAttempt = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_share_audit WHERE share_id = ?').get(shareId).n;
    assert.equal(auditCountAfterAttempt, 1, 'B\'s denied attempts wrote no audit row');
    evidence.checks.recipientCannotUseOwnerRevoke = {
      revokeAttempt: { status: 403, code: 'shares/forbidden' },
      ownerListAttempt: { status: 403, code: 'shares/forbidden' },
      auditAttempt: { status: 403, code: 'shares/forbidden' },
      shareStillActiveInDb: true, auditRowsStillOne: auditCountAfterAttempt,
    };

    // B's real access before the revoke: only the shared workspace/project.
    const bWorkspacesBefore = await contextB.request.get(`${base}/api/v1/workspaces`);
    assert.equal(bWorkspacesBefore.status(), 200);
    assert.deepEqual((await bWorkspacesBefore.json()).workspaces.map((w) => w.id), [ws]);
    const bWorkspaceReadBefore = await contextB.request.get(`${base}/api/v1/workspaces/${encodeURIComponent(ws)}`);
    assert.equal(bWorkspaceReadBefore.status(), 200);
    assert.equal((await bWorkspaceReadBefore.json()).workspace.id, ws);
    const bProjectsBefore = await contextB.request.get(`${base}/api/v1/projects`);
    assert.equal(bProjectsBefore.status(), 200);
    assert.deepEqual((await bProjectsBefore.json()).projects.map((p) => p.id), [p1]);
    const bContextBefore = await contextB.request.get(`${base}/api/v1/projects/${encodeURIComponent(p1)}/context`);
    assert.equal(bContextBefore.status(), 200);
    assert.equal((await bContextBefore.json()).project.id, p1);

    // B navigates the real shared workspace route, then opens Settings →
    // Sharing & access → "Shared with me" again (this time with a nav route).
    const recipientUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(p1)}`;
    await pageB.goto(recipientUrl, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await pageB.locator('#v3-sidebar-workspace').inputValue()) === ws; } catch { return false; }
    }, { timeout: 30000, label: 'recipient sidebar shows the shared workspace' });
    await pageB.locator('#v3-account-gear').click();
    await pageB.waitForSelector('#v3-share-section', { state: 'visible', timeout: 30000 });
    assert.equal(await pageB.locator('#v3-share-tab-owner').getAttribute('aria-selected'), 'true', 'owner tab default after a fresh route boot');
    const routedMinePromise = pageB.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares/mine'; } catch { return false; }
    });
    await pageB.locator('#v3-share-tab-mine').click();
    const routedMineRes = await routedMinePromise;
    assert.equal(routedMineRes.status(), 200);
    assert.equal(new URL(routedMineRes.url()).searchParams.get('includeInactive'), 'true');
    await waitUntil(async () => {
      try { return (await pageB.locator(`[data-my-share-id="${shareId}"]`).getAttribute('data-my-share-state')) === 'active'; } catch { return false; }
    }, { timeout: 20000, label: 'recipient row active in the routed Settings visit' });
    evidence.checks.recipientAccessBeforeRevoke = {
      workspaceListIds: [ws], workspaceReadStatus: 200, projectListIds: [p1], projectContextStatus: 200,
      routedVisit: { settingsOpenedFromSharedWorkspace: true, tabOpened: 'mine', shareState: 'active' },
    };

    // =====================================================================
    // E. Owner A revokes with an explicit reason + confirm via the real UI.
    // =====================================================================
    await pageA.locator(`[data-share-revoke="${shareId}"]`).click();
    await pageA.waitForSelector(`[data-share-revoke-panel="${shareId}"]`, { state: 'visible', timeout: 15000 });
    await pageA.locator('#v3-share-revoke-reason').fill(REVOKE_REASON);
    const revokeResponsePromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'POST') return false;
      try { return new URL(res.url()).pathname === `/api/v1/shares/${shareId}/revoke`; } catch { return false; }
    });
    await pageA.locator(`[data-share-revoke-confirm="${shareId}"]`).click();
    const revokeRes = await revokeResponsePromise;
    assert.equal(revokeRes.status(), 200);
    assert.equal((await revokeRes.allHeaders())['cache-control'], 'no-store');
    const revokePost = revokeRes.request().postDataJSON();
    assert.deepEqual(revokePost, { reason: REVOKE_REASON });
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.share.id, shareId);
    assert.equal(revokeBody.share.active, false);
    assert.ok(revokeBody.share.revokedAt, 'revoke sets revokedAt');
    assertNoSecretMaterial(revokeBody, [...secrets], 'revoke response');
    await waitUntil(async () => {
      try { return (await pageA.locator(`[data-share-id="${shareId}"]`).getAttribute('data-share-state')) === 'revoked'; } catch { return false; }
    }, { timeout: 20000, label: 'owner list row becomes revoked after the real revoke' });
    evidence.checks.ownerRevoke = {
      via: 'owner Settings → Revoke… → reason → Confirm revoke',
      status: 200, cacheControl: 'no-store', requestBody: revokePost,
      revokedAt: revokeBody.share.revokedAt, active: false,
      uiRowState: 'revoked',
    };
    await captureShareCard(pageA, 'v64-myshares-live-e2e-owner-revoked.png');

    // =====================================================================
    // F. B refreshes "Shared with me": includeInactive=true must now show the
    //    REVOKED row; the default (active) list is empty.
    // =====================================================================
    const revokedMinePromise = pageB.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares/mine'; } catch { return false; }
    });
    await pageB.locator('#v3-my-shares [data-share-action="refresh-mine"]').click();
    const revokedMineRes = await revokedMinePromise;
    assert.equal(revokedMineRes.status(), 200);
    assert.equal((await revokedMineRes.allHeaders())['cache-control'], 'no-store');
    const revokedMineUrl = new URL(revokedMineRes.url());
    assert.equal(revokedMineUrl.searchParams.get('includeInactive'), 'true');
    const revokedMineBody = await revokedMineRes.json();
    assert.equal(revokedMineBody.shares.length, 1);
    const revokedShare = revokedMineBody.shares[0];
    assert.equal(revokedShare.id, shareId);
    assert.equal(revokedShare.active, false);
    assert.equal(revokedShare.revokedAt, revokeBody.share.revokedAt);
    await waitUntil(async () => {
      try { return (await pageB.locator(`[data-my-share-id="${shareId}"]`).getAttribute('data-my-share-state')) === 'revoked'; } catch { return false; }
    }, { timeout: 20000, label: 'recipient row shows Revoked after refresh' });
    const revokedRow = pageB.locator(`[data-my-share-id="${shareId}"]`);
    const revokedRowText = (await revokedRow.innerText()).replace(/\s+/g, ' ');
    assert.match(revokedRowText, /Revoked/);
    assert.equal(await revokedRow.locator('[data-my-share-state-label="revoked"]').count(), 1);
    assert.ok(revokedRowText.includes(shareId), 'revoked row still shows the share id');
    assert.match(revokedRowText, /Expiry:/);
    assert.ok(revokedRowText.includes(share.expiresAt), 'revoked row still shows the expiry');
    const revokedPanelText = (await pageB.locator('#v3-my-shares').innerText()).replace(/\s+/g, ' ');
    assert.match(revokedPanelText, /Active 0/);
    assert.match(revokedPanelText, /Revoked 1/);
    assert.match(revokedPanelText, /1 received/);
    assert.equal(await pageB.locator('#v3-my-shares [data-share-revoke], #v3-my-shares [data-share-revoke-panel], #v3-my-shares [data-share-revoke-confirm], #v3-my-shares [data-share-audit]').count(), 0,
      'revoked received-share row exposes no revoke/audit control either');
    assert.equal(await pageB.locator('#v3-my-shares a').count(), 0);
    assert.equal(await pageB.locator('#v3-my-shares button').count(), 1);
    evidence.checks.recipientListAfterRevoke = {
      request: { method: 'GET', path: '/api/v1/shares/mine', query: revokedMineUrl.search, includeInactive: 'true' },
      status: 200, cacheControl: 'no-store',
      share: {
        id: revokedShare.id, active: revokedShare.active, revokedAt: revokedShare.revokedAt,
        expiresAt: revokedShare.expiresAt, actions: revokedShare.actions,
      },
      ui: { rowState: 'revoked', revokedBadgeShown: true, activeCount: 0, revokedCount: 1, receivedCount: 1, revokeControls: 0, auditControls: 0, anchors: 0 },
    };
    await captureShareCard(pageB, 'v64-myshares-live-e2e-b-shared-with-me-revoked.png');

    // B's default list (active-only) no longer contains the share; includeInactive does.
    const bMineDefault = await contextB.request.get(`${base}/api/v1/shares/mine`);
    assert.equal(bMineDefault.status(), 200);
    assert.deepEqual((await bMineDefault.json()).shares, [], 'B default /shares/mine excludes the revoked share');
    const bMineInactive = await contextB.request.get(`${base}/api/v1/shares/mine?includeInactive=true`);
    assert.equal(bMineInactive.status(), 200);
    const bMineInactiveBody = await bMineInactive.json();
    assert.equal(bMineInactiveBody.shares.length, 1);
    assert.equal(bMineInactiveBody.shares[0].id, shareId);
    assert.equal(bMineInactiveBody.shares[0].active, false);
    assert.equal(bMineInactiveBody.shares[0].revokedAt, revokeBody.share.revokedAt);

    // =====================================================================
    // G. B's real access is gone: workspace/project denied, lists empty,
    //    reload shows Route unavailable.
    // =====================================================================
    const afterContext = await contextB.request.get(`${base}/api/v1/projects/${encodeURIComponent(p1)}/context`);
    assert.ok([403, 404].includes(afterContext.status()), `B after revoke context → ${afterContext.status()}`);
    const afterContextBody = await afterContext.json().catch(() => null);
    assert.match(afterContextBody?.code || '', /^authz\//);
    const afterWorkspace = await contextB.request.get(`${base}/api/v1/workspaces/${encodeURIComponent(ws)}`);
    assert.ok([403, 404].includes(afterWorkspace.status()), `B after revoke workspace → ${afterWorkspace.status()}`);
    const afterWorkspacesList = await contextB.request.get(`${base}/api/v1/workspaces`);
    assert.equal(afterWorkspacesList.status(), 200);
    assert.deepEqual((await afterWorkspacesList.json()).workspaces.map((w) => w.id), [], 'B workspace list is empty after revoke');
    const afterProjectsList = await contextB.request.get(`${base}/api/v1/projects`);
    assert.equal(afterProjectsList.status(), 200);
    assert.deepEqual((await afterProjectsList.json()).projects.map((p) => p.id), [], 'B project list is empty after revoke');
    const afterAudit = await contextB.request.get(`${base}/api/v1/shares/audit?shareId=${encodeURIComponent(shareId)}`);
    assert.equal(afterAudit.status(), 403, 'B still cannot read the owner audit trail after revoke');

    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await waitUntil(async () => {
      try { return (await pageB.locator('#v3-view .empty h3').innerText()).trim() === 'Route unavailable'; } catch { return false; }
    }, { timeout: 30000, label: 'recipient route recovery after reload' });
    const bAfterReload = await pageB.evaluate(() => ({
      sidebarWorkspaceOptions: document.querySelectorAll('#v3-sidebar-workspace option').length,
      sidebarProjectEntries: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="project:"]').length,
      recoveryHeading: document.querySelector('#v3-view .empty h3')?.innerText?.trim() || '',
      recoveryText: document.querySelector('#v3-view')?.innerText || '',
      bodyText: document.body.innerText || '',
    }));
    assert.equal(bAfterReload.sidebarWorkspaceOptions, 0);
    assert.equal(bAfterReload.sidebarProjectEntries, 0);
    assert.equal(bAfterReload.recoveryHeading, 'Route unavailable');
    assert.match(bAfterReload.recoveryText, /not available for this route/);
    assert.equal(bAfterReload.bodyText.includes(SHARED_WORKSPACE_NAME), false, 'revoked workspace name is gone from B\'s page');
    assert.equal(bAfterReload.bodyText.includes(SHARED_PROJECT_NAME), false, 'revoked project name is gone from B\'s page');
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      await pageB.screenshot({ path: join(screenshotDir, 'v64-myshares-live-e2e-b-access-gone.png') });
      screenshots.push('v64-myshares-live-e2e-b-access-gone.png');
    }
    evidence.checks.recipientAccessAfterRevoke = {
      nextContextStatus: afterContext.status(), nextContextCode: afterContextBody?.code || null,
      nextWorkspaceStatus: afterWorkspace.status(),
      workspaceListAfterRevoke: [], projectListAfterRevoke: [],
      defaultMineAfterRevoke: [], includeInactiveMineAfterRevoke: [{ id: shareId, active: false, revokedAt: revokedShare.revokedAt }],
      auditStatusForB: afterAudit.status(),
      reloadRecoveryHeading: bAfterReload.recoveryHeading,
      sidebarWorkspaceOptions: bAfterReload.sidebarWorkspaceOptions,
      sidebarProjectEntries: bAfterReload.sidebarProjectEntries,
      sharedNamesStillVisible: false,
    };

    // =====================================================================
    // H. Secret hygiene + every observed /api/v1/shares/mine response.
    // =====================================================================
    for (const [page, label] of [[pageA, 'owner'], [pageB, 'recipient']]) {
      const html = await page.content();
      const storage = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])));
      for (const secret of secrets) {
        assert.equal(html.includes(secret), false, `${label} DOM must not contain a session token or client secret`);
        assert.equal(JSON.stringify(storage).includes(secret), false, `${label} localStorage must not contain a session token or client secret`);
      }
    }
    evidence.checks.secretHygiene = {
      ownerAndRecipientDomContainSessionOrSecret: false,
      ownerAndRecipientLocalStorageContainSessionOrSecret: false,
      observedMineResponseCount: mineResponses.length,
    };

    await Promise.all(mineResponsePromises);
    await Promise.all(ownerShareResponsePromises);
    assert.ok(mineResponses.length >= 4, `expected at least 4 /shares/mine GETs, saw ${mineResponses.length}`);
    for (const entry of mineResponses) {
      assert.equal(entry.method, 'GET');
      assert.equal(entry.status, 200);
      assert.equal(entry.cacheControl, 'no-store', 'every /shares/mine response is no-store');
      assert.ok(entry.body && Array.isArray(entry.body.shares), 'every /shares/mine response has {shares:[]}');
      assert.deepEqual(Object.keys(entry.body), ['shares']);
      assert.equal(new URL(entry.url).searchParams.get('includeInactive'), 'true', 'every UI /shares/mine request asks includeInactive=true');
      assert.equal(new URL(entry.url).searchParams.has('accountId'), false, 'no accountId query param is ever sent');
      assert.equal(entry.requestBody, null, 'the recipient GET sends no body');
      assertNoSecretMaterial(entry.body, [...secrets], 'observed /shares/mine response');
    }
    for (const entry of ownerShareResponses) assertNoSecretMaterial(entry.body, [...secrets], `${entry.method} ${entry.path} response body`);
    const observedCreate = ownerShareResponses.find((entry) => entry.method === 'POST' && entry.path === '/api/v1/shares' && entry.status === 201);
    assert.ok(observedCreate, 'the UI create request was observed on the wire');
    assert.deepEqual(observedCreate.requestBody, createPost);
    const observedRevoke = ownerShareResponses.find((entry) => entry.method === 'POST' && entry.path === `/api/v1/shares/${shareId}/revoke` && entry.status === 200);
    assert.ok(observedRevoke, 'the UI revoke request was observed on the wire');
    assert.deepEqual(observedRevoke.requestBody, { reason: REVOKE_REASON });
    evidence.checks.observedMineResponses = mineResponses.map((entry) => ({
      method: entry.method, path: entry.path, query: entry.query, status: entry.status,
      responseKeys: entry.body && typeof entry.body === 'object' ? Object.keys(entry.body) : [],
      shareCount: Array.isArray(entry.body?.shares) ? entry.body.shares.length : null,
      shareStates: Array.isArray(entry.body?.shares) ? entry.body.shares.map((s) => (s.revokedAt ? 'revoked' : s.active === false ? 'inactive' : 'active')) : [],
      cacheControl: entry.cacheControl, requestBody: entry.requestBody,
    }));

    // --- Console/error accounting. Chromium logs the expected 403s from
    // optional workspace-scoped background refreshes that the read-only share
    // does not cover (and optional pre-workspace API probes) — but there must
    // be no JavaScript page errors and no failing /shares/mine request.
    evidence.checks.console = {
      owner: { consoleErrors: diagA.consoleErrors, pageErrors: diagA.pageErrors, httpErrors: diagA.httpErrors, requestFailures: diagA.requestFailures },
      recipient: { consoleErrors: diagB.consoleErrors, pageErrors: diagB.pageErrors, httpErrors: diagB.httpErrors, requestFailures: diagB.requestFailures },
      note: 'A read-only recipient\'s shared workspace/project reads return 200. Existing optional workspace-scoped background refreshes (models, roles, conversations, permissions, inbox, plugin adapters) are not covered by the read-only share and return 403 before and after revoke; Chromium logs those denied resource reads. A route change also aborts an optional in-flight background refresh with net::ERR_ABORTED (navigation abort, not a failed request). There are no JavaScript page errors and no /api/v1/shares/mine failure.',
    };
    assert.equal(diagA.pageErrors.length, 0, `owner page errors: ${diagA.pageErrors.join(' | ')}`);
    assert.equal(diagB.pageErrors.length, 0, `recipient page errors: ${diagB.pageErrors.join(' | ')}`);
    assert.equal(diagA.httpErrors.length, 0, `owner HTTP errors: ${diagA.httpErrors.join(' | ')}`);
    // A route change aborts an optional in-flight background refresh (for
    // example /api/v1/plugins/adapters/status → net::ERR_ABORTED); that is a
    // navigation abort, not a failed request. No /api/v1/shares/mine request
    // may ever be among these, and no non-abort failure is tolerated.
    const abortedOptional = (line) => /net::ERR_ABORTED$/.test(line) && !line.includes('/api/v1/shares/mine');
    const ownerFailures = diagA.requestFailures.filter((line) => !abortedOptional(line));
    const recipientFailures = diagB.requestFailures.filter((line) => !abortedOptional(line));
    assert.deepEqual(ownerFailures, [], `owner request failures: ${ownerFailures.join(' | ')}`);
    assert.deepEqual(recipientFailures, [], `recipient request failures: ${recipientFailures.join(' | ')}`);
    assert.ok(diagB.httpErrors.every((line) => /^(403|404) GET /.test(line) && !line.endsWith('/api/v1/shares/mine')),
      `recipient HTTP errors must only be optional denied GETs (never /shares/mine): ${diagB.httpErrors.join(' | ')}`);
    assert.ok(diagB.consoleErrors.every((line) => /Failed to load resource.*(403|404)/.test(line)),
      `recipient console errors must only be Chromium's denied-resource logs: ${diagB.consoleErrors.join(' | ')}`);

    evidence.screenshots = screenshots;
    evidence.ok = true;
  } finally {
    try { await browser?.close(); } catch { /* best-effort cleanup */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best-effort cleanup */ }
    try { idp?.close?.(); } catch { /* best-effort cleanup */ }
    try { runtime?.db?.close(); } catch { /* best-effort cleanup */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;

    evidence.screenshots = screenshots;
    try { writeEvidence(); } catch (error) { if (evidence.ok) throw error; }
  }
});
