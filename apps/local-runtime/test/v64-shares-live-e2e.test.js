// V6.4 shares live E2E — real headless Chromium, a temp runtime + temp SQLite
// database (real migrations through 0064), a configured auth gate and the
// gated loopback test identity provider with two verified accounts.
//
// Default test runs skip this (opt-in live probe). Run it explicitly:
//
//   SHALL_V64_SHARES_E2E=1 \
//   SHALL_V64_SHARES_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_SHARES_E2E_EVIDENCE=reports/evidence/v64-shares-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-shares-live-e2e.test.js
//
// What it proves with the real Settings → Sharing & access UI and the real
// /api/v1/shares routes (no fetch mocks, no production account/data):
//   - signed-out boot shows the real auth landing; owner A signs in through the
//     UI button → /api/v1/auth/google/start → loopback IdP → callback → /v3;
//   - Settings search "sharing" → 1 of 16 sections, then the Sharing & access
//     card; "Use current workspace" loads the current workspace's shares;
//   - owner A creates an exact-account workspace share for account B with the
//     read action + a future expiry through the real POST (body asserted);
//   - the active list shows B's exact account id, share id, read action, expiry;
//   - a duplicate create gets the real 409 {error,code,details.shareId} and the
//     UI renders HTTP 409, the code and the existing share id;
//   - the audit trail renders the real {shareId,events} response: share_created
//     with the verified owner actor, then (after revoke) share_revoked + reason;
//   - a second browser context signs in as B with a real session through the
//     same loopback IdP; B's sidebar/lists contain ONLY the shared workspace
//     and project, B can read (200) and cannot write or read the unshared
//     workspace/project (403/404) or manage the share (403);
//   - A revokes with a required reason + confirm; the list immediately shows
//     Revoked; B's very next request is denied, B's sidebar/list lose the
//     workspace after reload, and the audit shows both events;
//   - no secret/token appears in the DOM, localStorage, request bodies or
//     responses, and the share surface has no public-link/invite control.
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

const RUN_LIVE = process.env.SHALL_V64_SHARES_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_SHARES_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_SHARES_E2E_EVIDENCE || '';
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
  ? 'opt-in live shares E2E: set SHALL_V64_SHARES_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const AUTH_CLIENT_ID = '1234567890-w97shares.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w97-shares-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w97-shares-owner', email: 'w97-shares-owner@example.invalid', email_verified: true,
  name: 'W97 Shares Owner', picture: 'https://example.invalid/w97-shares-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w97-shares-recipient', email: 'w97-shares-recipient@example.invalid', email_verified: true,
  name: 'W97 Shares Recipient', picture: 'https://example.invalid/w97-shares-recipient.png',
});
const REVOKE_REASON = 'w97 live e2e — access no longer needed';
const SHARED_WORKSPACE_NAME = 'W97 Shared Workspace';
const SHARED_PROJECT_NAME = 'W97 Shared Project';
const UNSHARED_WORKSPACE_NAME = 'W97 Unshared Workspace';
const UNSHARED_PROJECT_NAME = 'W97 Unshared Project';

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

test('V6.4 shares live E2E — real Chromium + temp auth-gated runtime + two-account share/revoke', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-shares-live-e2e-2026-12-22.json');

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
  const shareResponses = [];
  const shareResponsePromises = [];
  const captureShareCard = async (page, filename) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    const previous = page.viewportSize();
    // The card is taller than the 900px viewport and lives in the #v3-view
    // scroll container; temporarily enlarge the viewport so the whole card
    // (list + audit trail) is captured in one screenshot.
    await page.setViewportSize({ width: 1440, height: 1500 });
    await page.locator('#v3-share-section').scrollIntoViewIfNeeded();
    await page.locator('#v3-share-section').screenshot({ path: join(screenshotDir, filename) });
    await page.setViewportSize(previous);
    screenshots.push(filename);
  };

  const evidence = {
    kind: 'v64-shares-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v64-shares-e2e',
    base: '659d33d',
    browser: null,
    runtime: { port: null, db: 'temp SQLite file (real migrations through 0064)', dataDirIsTemp: true, authGateConfigured: true },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1)',
    accounts: {},
    resources: {},
    checks: {},
    defectsFoundAndFixed: [
      {
        file: 'apps/local-runtime/src/v3-client.js',
        defect: 'Settings → Sharing & access expected the audit response to be {entries} but the real w95 route GET /api/v1/shares/audit returns {shareId, events}. In the live browser a successful audit read was shown as "The runtime returned an unexpected audit response. No entries are shown."',
        fix: 'loadShareAudit() now reads the real {shareId, events} contract (events first) while still tolerating the legacy {entries} shape the w96 VM tests mock. No other client change was needed: the error envelope {error, code, details.shareId} already maps through api() error.data to shareErrorInfo() (verified live via the real duplicate-share 409).',
        verification: 'Real browser audit trail rendered share_created then share_revoked after the fix; w96 VM tests still pass.',
      },
    ],
    screenshots: [],
    limits: [
      'Headless Chromium only (1440×900); no physical display, screen reader, VoiceOver or native WKWebView pass.',
      'Accounts and identities are the gated loopback test IdP, not a live Google sign-in; all data lives in a fresh temp SQLite file and temp data dir (never the owner runtime/data).',
      'The share is workspace-scoped with the read action + a far-future expiry; expiry-driven access loss is left to the API tests (v64-shares-api.test.js).',
      'No public link, email invite or wildcard target is offered; the share surface has no link/invite control and share ids are not bearer tokens.',
      'One deliberate 409 duplicate-share probe may produce Chromium\'s standard "Failed to load resource: 409" console entry; it is counted separately and is not a JavaScript error.',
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-shares-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = 'w97-shares-owner@shall.test';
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
          verifiedAt: new Date().toISOString(), method: 'w97-live-e2e-verified-identity',
        }),
      });
      const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
      const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: key });
      return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w97-live-e2e-verified-identity' } });
    };
    await linkIdentity(OWNER_USER.sub, runtime.bootstrap.owner.id, 'w97-live-link-owner');
    const ownerUserRow = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    const secondOrgId = 'o_w97_shares_second';
    const secondUserId = 'u_w97_shares_second';
    runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(secondOrgId, ownerUserRow.tenant_id, 'W97 Shares Second Org');
    runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
      VALUES (?,?,?,?,?,?)`)
      .run(secondUserId, ownerUserRow.tenant_id, SECOND_USER.email, SECOND_USER.name, 'org_owner', 'active');
    runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(secondOrgId, secondUserId, 'org_owner');
    await linkIdentity(SECOND_USER.sub, secondUserId, 'w97-live-link-second');

    // --- API sessions used only to set up resources + assert the two-account seam.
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

    // --- Owner resources: shared workspace (Default) + shared project; a second
    // workspace/project in the owner's org that is never shared with B.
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
    const unsharedWorkspaceRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/workspaces', {
      cookie: ownerSession.cookie, body: { name: UNSHARED_WORKSPACE_NAME, organizationId: ownerOrgId },
    });
    assert.equal(unsharedWorkspaceRes.status, 201, await unsharedWorkspaceRes.clone().text());
    const w2 = (await unsharedWorkspaceRes.json()).workspace.id;
    const unsharedProjectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
      cookie: ownerSession.cookie, body: { workspaceId: w2, name: UNSHARED_PROJECT_NAME },
    });
    assert.equal(unsharedProjectRes.status, 201, await unsharedProjectRes.clone().text());
    const p3 = (await unsharedProjectRes.json()).project.id;
    const promptId = 'pr_w97_shared';
    runtime.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
      .run(promptId, p1, 'W97 shared prompt (readable by the recipient)');
    evidence.resources = {
      workspaceId: ws, workspaceName: SHARED_WORKSPACE_NAME,
      projectId: p1, projectName: SHARED_PROJECT_NAME, promptId,
      unsharedWorkspaceId: w2, unsharedWorkspaceName: UNSHARED_WORKSPACE_NAME,
      unsharedProjectId: p3, unsharedProjectName: UNSHARED_PROJECT_NAME,
    };

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();

    // =====================================================================
    // A. Real browser context 1: sign in owner A through the UI button.
    // =====================================================================
    const diagA = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
    contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageA = await contextA.newPage();
    attachDiagnostics(pageA, diagA);
    pageA.on('response', (res) => {
      try {
        const path = new URL(res.url()).pathname;
        if (path === '/api/v1/shares' || path.startsWith('/api/v1/shares/')) {
          shareResponsePromises.push((async () => {
            let body = null;
            try { body = await res.json(); } catch { /* non-JSON response */ }
            const request = res.request();
            let postData = null;
            try { postData = request.postDataJSON(); } catch { /* no JSON body */ }
            shareResponses.push({
              method: request.method(), path, status: res.status(),
              requestBody: postData, body,
              cacheControl: (await res.allHeaders())['cache-control'] || '',
            });
          })());
        }
      } catch { /* response observation is evidence only */ }
    });

    await pageA.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const landingText = await pageA.locator('#v3-view').innerText();
    assert.match(landingText, /Sign in to open your workspace/);
    await pageA.locator('[data-auth-action="signin"]').click();

    await waitUntil(async () => {
      try {
        return (await pageA.locator('#v3-account-button').innerText()).includes(OWNER_USER.name);
      } catch { return false; }
    }, { timeout: 30000, label: 'owner sign-in after the real IdP callback' });
    const ownerAccountButtonText = await pageA.locator('#v3-account-button').innerText();
    assert.match(ownerAccountButtonText, new RegExp(OWNER_USER.name));
    evidence.checks.signInOwnerA = {
      landingShown: true,
      via: 'UI Sign in button → POST /api/v1/auth/google/start → loopback test IdP authorize → callback → /v3',
      signedInNameShown: OWNER_USER.name,
      sessionCookieIsHttpOnly: Boolean((await contextA.cookies()).find((cookie) => cookie.name === 'shall_web_session')?.httpOnly),
    };
    for (const cookie of await contextA.cookies()) noteSecret(cookie.value);

    const ownerUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(p1)}`;
    await pageA.goto(ownerUrl, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await pageA.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-sidebar-workspace').inputValue()) === ws; } catch { return false; }
    }, { label: 'owner sidebar workspace select' });
    // V7-A1-06: project rows now live in the unified workspace tree.
    await pageA.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${p1}"]`, { state: 'visible', timeout: 30000 });
    // The unified tree defaults to All Workspaces (so the owner also sees the
    // unshared workspace's project). Scope it to the shared workspace — the
    // same workspace scope the retired sidebar project list applied — and
    // then assert owner routing shows only the shared project.
    await pageA.selectOption('#wt-scope-select', ws);
    await pageA.waitForFunction((projectId) => {
      const rows = [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-kind="project"]')];
      return rows.length === 1 && rows[0].dataset.treeKey === `project:${projectId}`;
    }, p1, { timeout: 15000 });
    const ownerSidebar = await pageA.evaluate(() => ({
      workspaceOptions: [...document.querySelectorAll('#v3-sidebar-workspace option')].map((option) => ({ value: option.value, label: option.textContent.trim() })),
      projectEntries: [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-kind="project"]')].map((entry) => entry.dataset.treeKey),
      legacySidebarProjectEntries: [...document.querySelectorAll('#v3-sidebar [data-sidebar-id^="project:"]')].map((entry) => entry.dataset.sidebarId),
      projectOptions: [...document.querySelectorAll('#v3-sidebar-project option')].map((option) => ({ value: option.value, label: option.textContent.trim() })),
    }));
    assert.ok(ownerSidebar.workspaceOptions.some((option) => option.value === ws));
    assert.ok(ownerSidebar.workspaceOptions.some((option) => option.value === w2), 'owner can see the unshared workspace');
    assert.deepEqual(ownerSidebar.projectEntries, [`project:${p1}`], 'owner project routing now lives in the unified workspace tree and is scoped to the shared workspace');
    assert.deepEqual(ownerSidebar.legacySidebarProjectEntries, [], 'the unified workspace tree supersedes the retired sidebar projects group');
    evidence.checks.ownerSidebar = ownerSidebar;

    // --- Settings → search "sharing" → Sharing & access card.
    await pageA.locator('#v3-account-gear').click();
    await pageA.waitForSelector('#v3-share-section', { state: 'visible', timeout: 30000 });
    assert.match(await pageA.locator('#v3-share-section').innerText(), /Sharing & access/);
    await pageA.locator('#v3-settings-search').fill('sharing');
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-settings-search-status').innerText()).trim() === '1 of 16 sections'; } catch { return false; }
    }, { timeout: 15000, label: 'Settings search status 1 of 16 sections' });
    assert.equal(await pageA.locator('#v3-share-section').isVisible(), true, 'sharing card is visible for the "sharing" search');
    evidence.checks.settingsSearch = {
      query: 'sharing', status: '1 of 16 sections', cardVisible: true,
      title: (await pageA.locator('#v3-share-section h3').innerText()).trim(),
    };
    await pageA.locator('#v3-settings-search-clear').click();
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-settings-search-status').innerText()).trim() === ''; } catch { return false; }
    }, { timeout: 15000, label: 'Settings search cleared' });
    assert.equal(await pageA.locator('#v3-share-section').isVisible(), true);

    // The share surface offers no link/invite control and says so.
    assert.equal(await pageA.locator('#v3-share-section a').count(), 0, 'no anchors/public-link controls in the sharing card');
    assert.match((await pageA.locator('#v3-share-section').innerText()).toLowerCase(), /no public links/);

    // --- "Use current workspace" loads the real current-workspace share list.
    const listBeforePromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares'; } catch { return false; }
    });
    await pageA.locator('[data-share-preset="workspace"]').click();
    const listBeforeRes = await listBeforePromise;
    assert.equal(listBeforeRes.status(), 200);
    assert.equal((await listBeforeRes.allHeaders())['cache-control'], 'no-store');
    const listBeforeBody = await listBeforeRes.json();
    assert.deepEqual(Object.keys(listBeforeBody), ['shares']);
    assert.deepEqual(listBeforeBody.shares, []);
    await waitUntil(async () => {
      try { return (await pageA.locator('.share-counts').innerText()).includes('Active 0'); } catch { return false; }
    }, { timeout: 15000, label: 'empty shares list rendered' });
    const presetTitle = await pageA.locator('[data-share-preset="workspace"]').getAttribute('title');
    assert.equal(presetTitle, ws, 'the preset prefilled/loaded the current workspace id');
    evidence.checks.loadedShares = {
      via: 'Use current workspace', resourceType: 'workspace', resourceId: ws,
      status: 200, cacheControl: 'no-store', activeCount: 0,
      requestUrl: listBeforeRes.url(),
    };

    // --- Create an exact-account read share with a future optional expiry.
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
    const createRequest = createRes.request();
    const createPost = createRequest.postDataJSON();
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
    assert.equal(share.createdBy, ownerAccountId, 'creator is the verified owner session account');
    assert.equal(share.tenantId, ownerMe.principal.tenantId);
    assert.equal(share.active, true);
    assertNoSecretMaterial(createBody, [...secrets], 'create response');
    assertNoSecretMaterial(createPost, [...secrets], 'create request');
    const shareId = share.id;

    await waitUntil(async () => {
      try {
        return (await pageA.locator(`[data-share-id="${shareId}"]`).getAttribute('data-share-state')) === 'active';
      } catch { return false; }
    }, { timeout: 20000, label: 'created share row is active in the reloaded list' });
    const activeNotice = await pageA.locator('[data-share-notice]').innerText();
    assert.match(activeNotice, new RegExp(`Share created for ${secondAccountId}`));
    assert.ok(activeNotice.includes(shareId));
    const activeRowText = await pageA.locator(`[data-share-id="${shareId}"]`).innerText();
    assert.ok(activeRowText.includes(secondAccountId), 'active list shows B\'s exact account id');
    assert.ok(activeRowText.includes(shareId), 'active list shows the share id');
    assert.match(activeRowText, /read/, 'active list shows the read action');
    assert.ok(activeRowText.includes(share.expiresAt), 'active list shows the expiry ISO');
    const activeCountsText = (await pageA.locator('.share-counts').innerText()).replace(/\s+/g, ' ');
    assert.match(activeCountsText, /Active 1/, `active counts: ${activeCountsText}`);
    assert.match(activeCountsText, /Revoked 0/);
    const listAfterCreateUrl = listBeforeRes.url(); // same query shape (includeInactive=true)
    assert.equal(new URL(listAfterCreateUrl).searchParams.get('includeInactive'), 'true');
    evidence.checks.createShare = {
      status: 201, cacheControl: 'no-store', requestBody: createPost, share,
      renderedNotice: activeNotice.trim(), activeCounts: activeCountsText.trim(),
      activeRowShowsExactAccountId: true, activeRowShowsReadAction: true, activeRowShowsExpiry: true,
    };

    // --- Duplicate create gets the real 409 envelope {error,code,details.shareId}
    // and the UI maps error.data.code / details.shareId (not the wrong shape).
    await pageA.locator('#v3-share-account').fill(secondAccountId);
    const duplicatePromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'POST') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares'; } catch { return false; }
    });
    await pageA.locator('[data-share-action="create"]').click();
    const duplicateRes = await duplicatePromise;
    assert.equal(duplicateRes.status(), 409);
    const duplicateBody = await duplicateRes.json();
    assert.equal(duplicateBody.code, 'shares/already-exists');
    assert.equal(duplicateBody.details?.shareId, shareId);
    assert.equal(typeof duplicateBody.error, 'string');
    await waitUntil(async () => {
      try { return (await pageA.locator('[data-share-error]').innerText()).includes('shares/already-exists'); } catch { return false; }
    }, { timeout: 15000, label: 'duplicate conflict error rendered' });
    const conflictText = await pageA.locator('[data-share-error]').innerText();
    assert.match(conflictText, /HTTP 409/);
    assert.ok(conflictText.includes('shares/already-exists'));
    assert.ok(conflictText.includes(shareId), 'details.shareId is surfaced by the UI');
    assert.match(conflictText, /Existing share/);
    evidence.checks.duplicateConflict = {
      status: 409, code: duplicateBody.code, error: duplicateBody.error,
      detailsShareIdMatches: duplicateBody.details?.shareId === shareId,
      uiShows: { http409: true, code: true, existingShareId: true, conflictCopy: /Conflict/.test(conflictText) },
    };
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      await pageA.locator('#v3-share-section').screenshot({ path: join(screenshotDir, 'v64-shares-live-e2e-owner-duplicate-conflict.png') });
      screenshots.push('v64-shares-live-e2e-owner-duplicate-conflict.png');
    }

    // Refresh clears the conflict notice and re-reads the active list.
    const refreshAfterConflictPromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares'; } catch { return false; }
    });
    await pageA.locator('[data-share-action="refresh"]').click();
    assert.equal((await refreshAfterConflictPromise).status(), 200);
    await waitUntil(async () => {
      try { return (await pageA.locator('[data-share-error]').count()) === 0; } catch { return false; }
    }, { timeout: 15000, label: 'conflict error cleared by refresh' });

    // --- Audit trail (real w95 response shape {shareId, events}) renders create.
    const auditCreatePromise = pageA.waitForResponse((res) => {
      if (res.request().method() !== 'GET') return false;
      try { return new URL(res.url()).pathname === '/api/v1/shares/audit'; } catch { return false; }
    });
    await pageA.locator(`[data-share-audit="${shareId}"]`).click();
    const auditCreateRes = await auditCreatePromise;
    assert.equal(auditCreateRes.status(), 200);
    assert.equal((await auditCreateRes.allHeaders())['cache-control'], 'no-store');
    const auditCreateBody = await auditCreateRes.json();
    assert.equal(auditCreateBody.shareId, shareId);
    assert.ok(Array.isArray(auditCreateBody.events), 'the live audit response is {shareId, events}');
    assert.equal(auditCreateBody.events.length, 1);
    const createdEvent = auditCreateBody.events[0];
    assert.equal(createdEvent.event, 'share_created');
    assert.equal(createdEvent.accountId, secondAccountId);
    assert.equal(createdEvent.actorAccountId, ownerAccountId);
    assert.equal(createdEvent.resourceType, 'workspace');
    assert.equal(createdEvent.resourceId, ws);
    assert.deepEqual(createdEvent.detail.actions, ['read']);
    assert.equal(createdEvent.detail.expiresAt, share.expiresAt);
    assertNoSecretMaterial(auditCreateBody, [...secrets], 'audit response');
    await waitUntil(async () => {
      try {
        return (await pageA.locator(`[data-share-audit-panel="${shareId}"] [data-share-audit-event="share_created"]`).count()) === 1;
      } catch { return false; }
    }, { timeout: 15000, label: 'audit panel renders the real events[0] share_created entry' });
    const auditPanelCreateText = await pageA.locator(`[data-share-audit-panel="${shareId}"]`).innerText();
    assert.match(auditPanelCreateText, /Share created/);
    assert.ok(auditPanelCreateText.includes(ownerAccountId), 'audit shows the verified owner actor account id');
    assert.ok(auditPanelCreateText.includes(secondAccountId), 'audit header shows the recipient account id');
    evidence.checks.auditCreate = {
      status: 200, cacheControl: 'no-store', responseKeys: Object.keys(auditCreateBody),
      events: auditCreateBody.events.map((event) => ({ event: event.event, actorAccountId: event.actorAccountId, accountId: event.accountId })),
      uiRenderedShareCreated: true, uiShowsActorAccountId: true,
    };

    await captureShareCard(pageA, 'v64-shares-live-e2e-owner-share-active.png');

    // --- Secret/public-link hygiene in the live owner DOM + localStorage.
    await pageA.waitForTimeout(100);
    const ownerHtml = await pageA.content();
    const ownerStorage = await pageA.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])));
    for (const secret of secrets) {
      assert.equal(ownerHtml.includes(secret), false, 'owner DOM must not contain a session token or client secret');
      assert.equal(JSON.stringify(ownerStorage).includes(secret), false, 'owner localStorage must not contain a session token or client secret');
    }
    assert.equal(await pageA.locator('#v3-share-section a').count(), 0);
    evidence.checks.ownerSecretHygiene = {
      domContainsSessionOrSecret: false, localStorageContainsSessionOrSecret: false,
      shareSurfaceAnchorCount: 0, noPublicLinksCopyShown: true,
    };

    // =====================================================================
    // B. Real browser context 2: sign in recipient B through the same IdP
    // (test_user=1 selects the second verified loopback user).
    // =====================================================================
    const diagB = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
    contextB = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageB = await contextB.newPage();
    attachDiagnostics(pageB, diagB);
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
    evidence.checks.signInRecipientB = {
      via: 'second browser context → real /api/v1/auth/google/start (page origin) → loopback test IdP with test_user=1 → callback → /v3',
      signedInNameShown: SECOND_USER.name,
      separateBrowserContext: true,
    };

    const recipientUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(p1)}`;
    await pageB.goto(recipientUrl, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await pageB.locator('#v3-sidebar-workspace').inputValue()) === ws; } catch { return false; }
    }, { timeout: 30000, label: 'recipient sidebar workspace select' });
    const bSidebar = await pageB.evaluate(() => ({
      workspaceOptions: [...document.querySelectorAll('#v3-sidebar-workspace option')].map((option) => ({ value: option.value, label: option.textContent.trim() })),
      projectEntries: [...document.querySelectorAll('#v3-workspace-tree-host [data-tree-kind="project"]')].map((entry) => entry.dataset.treeKey),
      legacySidebarProjectEntries: [...document.querySelectorAll('#v3-sidebar [data-sidebar-id^="project:"]')].map((entry) => entry.dataset.sidebarId),
      projectOptions: [...document.querySelectorAll('#v3-sidebar-project option')].map((option) => ({ value: option.value, label: option.textContent.trim() })),
      sidebarText: document.querySelector('#v3-sidebar')?.innerText || '',
      workspaceValue: document.querySelector('#v3-sidebar-workspace')?.value || null,
      projectValue: document.querySelector('#v3-sidebar-project')?.value || null,
      workspaceSelectedLabel: document.querySelector('#v3-sidebar-workspace')?.selectedOptions?.[0]?.textContent?.trim() || null,
      projectSelectedLabel: document.querySelector('#v3-sidebar-project')?.selectedOptions?.[0]?.textContent?.trim() || null,
    }));
    assert.deepEqual(bSidebar.workspaceOptions.map((option) => option.value), [ws], 'B sees ONLY the shared workspace in the sidebar');
    assert.deepEqual(bSidebar.workspaceOptions.map((option) => option.label), [SHARED_WORKSPACE_NAME]);
    // W761-F6 / W761-F3 (d4a8fe13): B is a read-only recipient (not the
    // instance owner), so the owner-only workspace tree never loads for B.
    // With the F3 fix a signed-in non-owner keeps the legacy sidebar
    // navigator; on a pre-fix base the sidebar projects group is hidden by the
    // unified tree. Whichever navigator renders, B must never see a project
    // other than the shared one.
    const bProjectNavigatorEntries = [...bSidebar.legacySidebarProjectEntries, ...bSidebar.projectEntries];
    assert.ok(bProjectNavigatorEntries.every((entry) => entry === `project:${p1}`),
      `B project navigator entries never include another project: ${JSON.stringify(bProjectNavigatorEntries)}`);
    assert.deepEqual(bSidebar.projectEntries, [], 'B (not the instance owner) has no owner-only workspace-tree rows');
    assert.deepEqual(bSidebar.projectOptions.map((option) => option.value), ['', p1]);
    assert.deepEqual(bSidebar.projectOptions.map((option) => option.label), ['All projects', SHARED_PROJECT_NAME]);
    assert.equal(bSidebar.workspaceValue, ws);
    assert.equal(bSidebar.projectValue, p1);
    assert.equal(bSidebar.workspaceSelectedLabel, SHARED_WORKSPACE_NAME);
    assert.equal(bSidebar.projectSelectedLabel, SHARED_PROJECT_NAME);
    assert.equal(bSidebar.sidebarText.includes(UNSHARED_WORKSPACE_NAME), false, 'unshared workspace is not in B\'s sidebar');
    assert.equal(bSidebar.sidebarText.includes(UNSHARED_PROJECT_NAME), false, 'unshared project is not in B\'s sidebar');
    const bSidebarAfterGrant = bSidebar;
    evidence.checks.bSidebarAfterGrant = bSidebar;

    // --- API two-account seam using B's real browser session cookies.
    const bWorkspacesRes = await contextB.request.get(`${base}/api/v1/workspaces`);
    assert.equal(bWorkspacesRes.status(), 200);
    const bWorkspaces = await bWorkspacesRes.json();
    assert.deepEqual(bWorkspaces.workspaces.map((workspace) => workspace.id), [ws], 'B\'s workspace list is ONLY the shared workspace');
    const bProjectsRes = await contextB.request.get(`${base}/api/v1/projects`);
    assert.equal(bProjectsRes.status(), 200);
    const bProjects = await bProjectsRes.json();
    assert.deepEqual(bProjects.projects.map((project) => project.id), [p1], 'B\'s project list is ONLY the shared project');

    // Read via the page's own session (browser cookie, same-origin fetch).
    const bReadViaPage = await pageB.evaluate(async (projectId) => {
      const contextRes = await fetch(`/api/v1/projects/${encodeURIComponent(projectId)}/context`);
      const contextBody = await contextRes.json().catch(() => null);
      const promptsRes = await fetch(`/api/v1/prompts?projectId=${encodeURIComponent(projectId)}`);
      const promptsBody = await promptsRes.json().catch(() => null);
      return {
        contextStatus: contextRes.status, contextProjectId: contextBody?.project?.id ?? null,
        promptsStatus: promptsRes.status, promptTotal: promptsBody?.total ?? null,
        promptIds: Array.isArray(promptsBody?.runs) ? promptsBody.runs.map((run) => run.id) : [],
      };
    }, p1);
    assert.equal(bReadViaPage.contextStatus, 200);
    assert.equal(bReadViaPage.contextProjectId, p1);
    assert.equal(bReadViaPage.promptsStatus, 200);
    assert.equal(bReadViaPage.promptTotal, 1);
    assert.deepEqual(bReadViaPage.promptIds, [promptId]);
    const bWorkspaceRead = await contextB.request.get(`${base}/api/v1/workspaces/${ws}`);
    assert.equal(bWorkspaceRead.status(), 200);
    assert.equal((await bWorkspaceRead.json()).workspace.id, ws);

    // Write attempt on the shared project is denied and creates no prompt row.
    const promptCountBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(p1).n;
    const bWriteRes = await contextB.request.post(`${base}/api/v1/prompts`, {
      data: { projectId: p1, promptText: 'W97 recipient write probe — must be refused' },
    });
    assert.ok([403, 404].includes(bWriteRes.status()), `read-only B write attempt → ${bWriteRes.status()}`);
    const bWriteBody = await bWriteRes.json().catch(() => null);
    assert.match(bWriteBody?.code || '', /^authz\//);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(p1).n, promptCountBefore,
      'read-only B write attempt did not create a prompt');

    // Unshared workspace/project are denied and invisible to B.
    const bUnsharedWorkspace = await contextB.request.get(`${base}/api/v1/workspaces/${w2}`);
    assert.ok([403, 404].includes(bUnsharedWorkspace.status()), `B unshared workspace → ${bUnsharedWorkspace.status()}`);
    const bUnsharedWorkspaceBody = await bUnsharedWorkspace.json().catch(() => null);
    assert.match(bUnsharedWorkspaceBody?.code || '', /^authz\//);
    const bUnsharedProject = await contextB.request.get(`${base}/api/v1/projects/${p3}/context`);
    assert.ok([403, 404].includes(bUnsharedProject.status()), `B unshared project → ${bUnsharedProject.status()}`);
    const bUnsharedProjectBody = await bUnsharedProject.json().catch(() => null);
    assert.match(bUnsharedProjectBody?.code || '', /^authz\//);
    const bScopedUnshared = await contextB.request.get(`${base}/api/v1/projects?workspaceId=${encodeURIComponent(w2)}`);
    if (bScopedUnshared.status() === 200) {
      assert.deepEqual((await bScopedUnshared.json()).projects, [], 'B project list scoped to the unshared workspace is empty');
    } else {
      assert.ok([403, 404].includes(bScopedUnshared.status()));
    }
    const bManageShares = await contextB.request.get(`${base}/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(ws)}`);
    assert.equal(bManageShares.status(), 403, 'a read-only recipient cannot manage shares');
    assert.equal((await bManageShares.json()).code, 'shares/forbidden');

    evidence.checks.bSeamAfterGrant = {
      workspaceListIds: [ws], projectListIds: [p1],
      uiReadInPage: bReadViaPage, workspaceReadStatus: 200,
      writeStatus: bWriteRes.status(), writeCode: bWriteBody?.code || null,
      promptCountUnchanged: promptCountBefore,
      unsharedWorkspaceStatus: bUnsharedWorkspace.status(), unsharedWorkspaceCode: bUnsharedWorkspaceBody?.code || null,
      unsharedProjectStatus: bUnsharedProject.status(), unsharedProjectCode: bUnsharedProjectBody?.code || null,
      scopedUnsharedStatus: bScopedUnshared.status(),
      manageSharesStatus: bManageShares.status(), manageSharesCode: 'shares/forbidden',
    };

    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      await pageB.screenshot({ path: join(screenshotDir, 'v64-shares-live-e2e-b-shared.png') });
      screenshots.push('v64-shares-live-e2e-b-shared.png');
    }

    const recipientHtml = await pageB.content();
    const recipientStorage = await pageB.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])));
    for (const secret of secrets) {
      assert.equal(recipientHtml.includes(secret), false, 'recipient DOM must not contain a session token or client secret');
      assert.equal(JSON.stringify(recipientStorage).includes(secret), false, 'recipient localStorage must not contain a session token or client secret');
    }
    // While the grant is active the recipient's shared workspace/project reads
    // succeed (asserted above). Some optional workspace-scoped background
    // refreshes (models, roles, conversations, permissions/inbox, adapter
    // status) are not covered by the read-only share and return 403; Chromium
    // logs those denied resource reads, but there are no JavaScript page errors.
    const bBeforeRevoke = {
      consoleErrors: diagB.consoleErrors.length, httpErrors: diagB.httpErrors.length,
      endpoints: [...new Set(diagB.httpErrors)],
    };
    assert.ok(diagB.consoleErrors.every((line) => /403/.test(line)), `recipient console errors before revoke: ${diagB.consoleErrors.join(' | ')} [http: ${diagB.httpErrors.join(' | ')}]`);
    assert.ok(diagB.httpErrors.every((line) => line.startsWith('403 GET ')), `recipient HTTP errors before revoke: ${diagB.httpErrors.join(' | ')}`);
    assert.equal(diagB.pageErrors.length, 0);

    // =====================================================================
    // C. Owner A: revoke with an explicit reason + confirm → B loses access.
    // =====================================================================
    await pageA.locator(`[data-share-revoke="${shareId}"]`).click();
    await pageA.waitForSelector(`[data-share-revoke-panel="${shareId}"]`, { state: 'visible', timeout: 15000 });
    assert.equal(await pageA.locator(`[data-share-revoke-confirm="${shareId}"]`).count(), 1);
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
      try {
        return (await pageA.locator(`[data-share-id="${shareId}"]`).getAttribute('data-share-state')) === 'revoked';
      } catch { return false; }
    }, { timeout: 20000, label: 'revoked row after list reload' });
    await waitUntil(async () => {
      try {
        return (await pageA.locator(`[data-share-audit-panel="${shareId}"] [data-share-audit-event="share_revoked"]`).count()) === 1;
      } catch { return false; }
    }, { timeout: 20000, label: 'audit panel reload with the revoke event' });
    const revokedRowText = await pageA.locator(`[data-share-id="${shareId}"]`).innerText();
    assert.match(revokedRowText, /Revoked/);
    assert.ok(revokedRowText.includes(secondAccountId));
    assert.equal(await pageA.locator(`[data-share-id="${shareId}"] [data-share-revoke]`).count(), 0, 'revoked row has no revoke button');
    const revokedCounts = (await pageA.locator('.share-counts').innerText()).replace(/\s+/g, ' ');
    assert.match(revokedCounts, /Active 0/);
    assert.match(revokedCounts, /Revoked 1/);
    const auditEventsRendered = await pageA.locator(`[data-share-audit-panel="${shareId}"] [data-share-audit-event]`).evaluateAll((els) => els.map((el) => el.dataset.shareAuditEvent));
    assert.deepEqual(auditEventsRendered, ['share_created', 'share_revoked'], 'audit shows create then revoke, oldest first');
    const auditPanelAfter = await pageA.locator(`[data-share-audit-panel="${shareId}"]`).innerText();
    assert.ok(auditPanelAfter.includes(REVOKE_REASON), 'audit renders the revoke reason');
    assert.ok(auditPanelAfter.includes(ownerAccountId), 'audit renders the revoke actor account id');
    assert.match(auditPanelAfter, /Share revoked/);
    evidence.checks.revoke = {
      status: 200, cacheControl: 'no-store', requestBody: revokePost,
      revokedAt: revokeBody.share.revokedAt, uiRowState: 'revoked', uiRevokedCounts: revokedCounts.trim(),
      uiHidesRevokeButtonForRevoked: true, auditEventsRendered, uiShowsReason: true,
    };

    // Server-side after state (real API, owner session): active list empty,
    // includeInactive list has the revoked row, audit has both events.
    const activeAfter = await requestWithCookie(runtime.app, 'GET', `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(ws)}`, { cookie: ownerSession.cookie });
    assert.equal(activeAfter.status, 200);
    assert.deepEqual((await activeAfter.json()).shares, []);
    const inactiveAfter = await requestWithCookie(runtime.app, 'GET', `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(ws)}&includeInactive=true`, { cookie: ownerSession.cookie });
    const inactiveList = (await inactiveAfter.json()).shares;
    assert.equal(inactiveList.length, 1);
    assert.equal(inactiveList[0].id, shareId);
    assert.equal(inactiveList[0].active, false);
    assert.equal(inactiveList[0].revokedAt, revokeBody.share.revokedAt);
    const auditAfterRes = await requestWithCookie(runtime.app, 'GET', `/api/v1/shares/audit?shareId=${encodeURIComponent(shareId)}&limit=50`, { cookie: ownerSession.cookie });
    assert.equal(auditAfterRes.status, 200);
    const auditAfterBody = await auditAfterRes.json();
    assert.equal(auditAfterBody.shareId, shareId);
    assert.deepEqual(auditAfterBody.events.map((event) => event.event), ['share_created', 'share_revoked']);
    assert.equal(auditAfterBody.events[1].detail.reason, REVOKE_REASON);
    assert.equal(auditAfterBody.events[1].actorAccountId, ownerAccountId);
    assert.equal(auditAfterBody.events[1].accountId, secondAccountId);
    assertNoSecretMaterial(auditAfterBody, [...secrets], 'audit after revoke');
    evidence.checks.ownerListAfterRevoke = {
      defaultList: [], includeInactive: [{ id: shareId, active: false, revokedAt: inactiveList[0].revokedAt }],
      auditEvents: auditAfterBody.events.map((event) => event.event),
      auditRevokeReason: auditAfterBody.events[1].detail.reason,
      auditRevokeActorAccountId: auditAfterBody.events[1].actorAccountId,
    };

    await captureShareCard(pageA, 'v64-shares-live-e2e-owner-revoked-audit.png');

    // --- B loses access on the very next request (same browser session).
    const afterContext = await contextB.request.get(`${base}/api/v1/projects/${p1}/context`);
    assert.ok([403, 404].includes(afterContext.status()), `B after revoke context → ${afterContext.status()}`);
    const afterContextBody = await afterContext.json().catch(() => null);
    assert.match(afterContextBody?.code || '', /^authz\//);
    const afterWorkspace = await contextB.request.get(`${base}/api/v1/workspaces/${ws}`);
    assert.ok([403, 404].includes(afterWorkspace.status()), `B after revoke workspace → ${afterWorkspace.status()}`);
    const afterWorkspacesList = await contextB.request.get(`${base}/api/v1/workspaces`);
    assert.equal(afterWorkspacesList.status(), 200);
    const afterWorkspacesBody = await afterWorkspacesList.json();
    assert.deepEqual(afterWorkspacesBody.workspaces.map((workspace) => workspace.id), [], 'B workspace list is empty after revoke');
    const afterProjectsList = await contextB.request.get(`${base}/api/v1/projects`);
    assert.equal(afterProjectsList.status(), 200);
    assert.deepEqual((await afterProjectsList.json()).projects.map((project) => project.id), [], 'B project list is empty after revoke');
    const afterAudit = await contextB.request.get(`${base}/api/v1/shares/audit?shareId=${encodeURIComponent(shareId)}`);
    assert.equal(afterAudit.status(), 403, 'B cannot read the owner audit trail');

    // B's browser reload: recovery route, empty sidebar, no shared names.
    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await waitUntil(async () => {
      try {
        return (await pageB.locator('#v3-view .empty h3').innerText()).trim() === 'Route unavailable';
      } catch { return false; }
    }, { timeout: 30000, label: 'recipient route recovery after reload' });
    const bAfterReload = await pageB.evaluate(() => ({
      sidebarWorkspaceOptions: document.querySelectorAll('#v3-sidebar-workspace option').length,
      sidebarProjectEntries: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="project:"]').length,
      treeProjectEntries: document.querySelectorAll('#v3-workspace-tree-host [data-tree-kind="project"]').length,
      recoveryHeading: document.querySelector('#v3-view .empty h3')?.innerText?.trim() || '',
      recoveryText: document.querySelector('#v3-view')?.innerText || '',
      bodyText: document.body.innerText || '',
      accountName: document.querySelector('#v3-account-button')?.innerText || '',
    }));
    assert.equal(bAfterReload.sidebarWorkspaceOptions, 0);
    assert.equal(bAfterReload.sidebarProjectEntries, 0);
    assert.equal(bAfterReload.treeProjectEntries, 0, 'no workspace-tree project row remains for the revoked recipient');
    assert.equal(bAfterReload.recoveryHeading, 'Route unavailable');
    assert.match(bAfterReload.recoveryText, /not available for this route/);
    assert.equal(bAfterReload.bodyText.includes(SHARED_WORKSPACE_NAME), false, 'revoked workspace name is gone from B\'s page');
    assert.equal(bAfterReload.bodyText.includes(SHARED_PROJECT_NAME), false, 'revoked project name is gone from B\'s page');
    evidence.checks.bAfterRevoke = {
      nextContextStatus: afterContext.status(), nextContextCode: afterContextBody?.code || null,
      nextWorkspaceStatus: afterWorkspace.status(),
      workspaceList: [], projectList: [],
      auditStatusForB: afterAudit.status(),
      reloadRecoveryHeading: bAfterReload.recoveryHeading,
      sidebarWorkspaceOptions: bAfterReload.sidebarWorkspaceOptions,
      sidebarProjectEntries: bAfterReload.sidebarProjectEntries,
      sharedNamesStillVisible: false,
    };

    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      await pageB.screenshot({ path: join(screenshotDir, 'v64-shares-live-e2e-b-after-revoke.png') });
      screenshots.push('v64-shares-live-e2e-b-after-revoke.png');
    }

    // --- Wait for and audit every observed /api/v1/shares response.
    await Promise.all(shareResponsePromises);
    for (const entry of shareResponses) assertNoSecretMaterial(entry.body, [...secrets], `${entry.method} ${entry.path} response body`);
    const createObserved = shareResponses.find((entry) => entry.method === 'POST' && entry.path === '/api/v1/shares' && entry.status === 201);
    assert.ok(createObserved, 'the UI create request was observed on the wire');
    assert.equal(createObserved.cacheControl, 'no-store');
    assert.deepEqual(createObserved.requestBody, createPost);
    const auditObserved = shareResponses.filter((entry) => entry.path === '/api/v1/shares/audit').map((entry) => entry.body);
    assert.ok(auditObserved.some((body) => Array.isArray(body.events) && body.events.length === 1), 'the UI audit read used the real events response');
    assert.ok(auditObserved.some((body) => Array.isArray(body.events) && body.events.length === 2), 'the post-revoke reload used the real events response');
    evidence.checks.observedShareResponses = shareResponses.map((entry) => ({
      method: entry.method, path: entry.path, status: entry.status,
      requestBody: entry.requestBody,
      responseKeys: entry.body && typeof entry.body === 'object' ? Object.keys(entry.body) : [],
      cacheControl: entry.cacheControl,
    }));

    // --- Console/error accounting (the duplicate 409 is the one expected status).
    evidence.checks.console = {
      owner: { consoleErrors: diagA.consoleErrors, pageErrors: diagA.pageErrors, httpErrors: diagA.httpErrors, requestFailures: diagA.requestFailures },
      recipient: {
        beforeRevoke: bBeforeRevoke,
        afterRevoke: { consoleErrors: diagB.consoleErrors, pageErrors: diagB.pageErrors, httpErrors: diagB.httpErrors, requestFailures: diagB.requestFailures },
        note: 'A read-only recipient\'s shared workspace/project reads return 200. Existing optional workspace-scoped background refreshes (models, roles, conversations, permissions, inbox, plugin adapters) are not covered by the read-only share and return 403 both before and after revoke; Chromium logs those denied resource reads. A route change aborts an optional in-flight background GET with net::ERR_ABORTED (navigation abort, not a failed request); no /api/v1/shares or /api/v1/auth request failure is tolerated and no non-abort failure is allowed. There are no JavaScript page errors.',
      },
    };
    const ownerExpected409 = diagA.httpErrors.filter((line) => line === '409 POST /api/v1/shares').length;
    assert.equal(ownerExpected409, 1, 'exactly one deliberate duplicate 409 from the UI probe');
    assert.equal(diagA.pageErrors.length, 0, `owner page errors: ${diagA.pageErrors.join(' | ')}`);
    assert.equal(diagB.pageErrors.length, 0, `recipient page errors: ${diagB.pageErrors.join(' | ')}`);
    assert.ok(diagB.httpErrors.every((line) => line.startsWith('403 GET ')),
      `only post-revoke 403 background refreshes may fail: ${diagB.httpErrors.join(' | ')}`);
    assert.ok(diagB.consoleErrors.every((line) => /403/.test(line)),
      `only the post-revoke 403 resource logs may remain: ${diagB.consoleErrors.join(' | ')}`);
    // A route change aborts an optional in-flight background refresh (for example
    // GET /api/v1/projects → net::ERR_ABORTED); that is a navigation abort, not a
    // failed request. Only background GETs may be tolerated: no share or auth
    // request may ever be among them, and no non-abort failure is allowed.
    const abortedOptional = (line) => /^GET \S+ net::ERR_ABORTED$/.test(line)
      && !line.includes('/api/v1/shares') && !line.includes('/api/v1/auth');
    const ownerFailures = diagA.requestFailures.filter((line) => !abortedOptional(line));
    const recipientFailures = diagB.requestFailures.filter((line) => !abortedOptional(line));
    evidence.checks.toleratedNavigationAborts = {
      owner: diagA.requestFailures.filter(abortedOptional),
      recipient: diagB.requestFailures.filter(abortedOptional),
      note: 'Only GET ... net::ERR_ABORTED from optional background refreshes; any /api/v1/shares or /api/v1/auth failure is never tolerated.',
    };
    assert.deepEqual(ownerFailures, [], `owner request failures: ${ownerFailures.join(' | ')}`);
    assert.deepEqual(recipientFailures, [], `recipient request failures: ${recipientFailures.join(' | ')}`);
    const ownerUnexpectedConsole = diagA.consoleErrors.filter((line) => !/409/.test(line));
    assert.deepEqual(ownerUnexpectedConsole, [], 'only the deliberate 409 may log a Chromium resource error');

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
