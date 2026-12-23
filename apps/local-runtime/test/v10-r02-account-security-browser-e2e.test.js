// V10 R02 / SW-592 — opt-in live Chromium evidence for the Settings → Account
// security UI and the W590-F1 Steer focus regression.
//
// Default runs skip this (like the other opt-in live GUI probes). Run it with:
//
//   SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js
//
//   Optional: SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//
// Keychain-free and isolated: every SHALL_* env var is cleared for the
// duration, the temp SQLite/dataDir are synthetic, the runtime is loopback
// only, and real Google is never contacted (loopback test IdP only).
//
// Account security scenarios (fresh runtime each):
//   A. owner signs in through the real loopback IdP, opens Settings (gear),
//      the Account security section reads GET status once (no polling), then
//      explicit Grant consent → Withdraw consent → re-grant through the
//      confirmation dialog; a real out-of-band change → 409 stale-state
//      refreshes the dialog revision and requires a second explicit confirm
//      (same commandId); a stale session → 403 recent-auth-required shows
//      reauth guidance and refreshes. Each POST body is exactly
//      {confirm:true, expectedRevision, commandId} — never an accountId/actor.
//   B. owner revokes the account: confirmation dialog → terminal revoked view.
//   C. owner deletes the account: confirmation dialog → terminal deleted view.
//   D. (authless local shell) W590-F1: after a successful Steer confirm and
//      queue rerender, focus lands on the new Steer button, not <body>;
//      Escape and Cancel still return focus to the Steer opener.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V10_R02_ACCOUNT_SECURITY_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in live Chromium Account security E2E: set SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 (playwright-core resolves from /tmp/w47-pw or SHALL_PLAYWRIGHT_CORE_PATH)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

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

const CLIENT_ID = '1234567890-w592ui.apps.googleusercontent.com';
const CLIENT_SECRET = 'w592-ui-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w592ui-owner', email: 'w592ui-owner@example.invalid', email_verified: true,
  name: 'W592 UI Owner', picture: 'https://example.invalid/w592-ui-owner.png',
});
const AUTH_ENV_KEYS = Object.freeze([
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_TEST_ONLY_IDP',
  'SHALL_OWNER_EMAIL', 'SHALL_OWNER_NAME',
]);

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function linkIdentity(runtime, ownerUserId, subject, idempotencyKey) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w592-ui-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w592-ui-test-verified-identity' },
  });
}

// Save/clear SHALL_* like the other opt-in browsers tests; restore on exit.
function clearShallEnv() {
  const saved = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  return saved;
}
function restoreShallEnv(saved) {
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  for (const [key, value] of saved) process.env[key] = value;
}

async function withAuthBrowserRuntime(run) {
  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  const redirectUri = `${base}/api/v1/auth/google/callback`;
  const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
  const previousTestOnly = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER], issuer: ISSUER,
    });
  } finally {
    if (previousTestOnly === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousTestOnly;
  }
  const saved = {};
  for (const key of AUTH_ENV_KEYS) saved[key] = process.env[key];
  const dir = mkdtempSync(join(tmpdir(), 'shall-w592-ui-'));
  let runtime = null; let server = null;
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = redirectUri;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    process.env.SHALL_OWNER_EMAIL = OWNER_USER.email;
    process.env.SHALL_OWNER_NAME = OWNER_USER.name;
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: join(dir, 'account-security-ui.db'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
    });
    await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, `w592-ui-link-${Date.now()}`);
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    return await run({ runtime, base });
  } finally {
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    try { await provider?.close?.(); } catch { /* best effort */ }
  }
}

async function signInAndOpenSettings(page, base, workspaceId) {
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('#v3-view [data-auth-action="signin"]').first().click();
  await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER_USER.name), { timeout: 30000, label: 'owner signed in through the loopback IdP' });
  await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
  if (workspaceId) await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=code&view=code`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
  await page.evaluate(() => document.getElementById('v3-account-gear')?.click());
  await page.waitForSelector('#v3-settings-account-security', { state: 'visible', timeout: 30000 });
  await page.waitForSelector('#v3-account-security-body [data-account-security-revision]', { state: 'visible', timeout: 30000 });
}

function trackAccountSecurity(page) {
  const requests = [];
  page.on('request', (req) => {
    let u; try { u = new URL(req.url()); } catch { return; }
    if (!u.pathname.startsWith('/api/v1/v7/account-security/')) return;
    let body = null;
    try { body = req.postData() ? JSON.parse(req.postData()) : null; } catch { body = req.postData(); }
    requests.push({ method: req.method(), path: u.pathname, body });
  });
  return requests;
}

async function bodyText(page) {
  return page.evaluate(() => document.getElementById('v3-account-security-body')?.textContent || '');
}
async function revisionText(page) {
  return page.evaluate(() => document.querySelector('[data-account-security-revision]')?.textContent?.trim() || '');
}
async function waitRevision(page, value) {
  await page.waitForFunction((v) => document.querySelector('[data-account-security-revision]')?.textContent?.trim() === String(v), value, { timeout: 15000 });
}
async function clickAction(page, action) {
  // Wait until the capability-driven button is enabled.
  const selector = `[data-account-security-action="${action}"]`;
  await page.waitForSelector(`${selector}:not([disabled])`, { state: 'visible', timeout: 15000 });
  await page.click(selector);
  await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
}
async function confirmDialog(page) {
  await page.click('#v3-account-security-confirm');
}

test('SW-592 UI live Chromium: status → grant → withdraw → re-grant, stale-state refresh + reconfirm, recent-auth guidance; request bodies carry only confirm/expectedRevision/commandId', { skip: SKIP }, async (t) => {
  const savedEnv = clearShallEnv();
  const { chromium } = playwright;
  let browser = null;
  const pageErrors = [];
  try {
    await withAuthBrowserRuntime(async ({ runtime, base }) => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const securityRequests = trackAccountSecurity(page);

      await signInAndOpenSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      assert.equal(await page.locator('[data-account-security-lifecycle]').innerText(), 'active');
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'not_recorded');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '0');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '0');
      // Status read only: no POST has been sent, and only the GET status route.
      assert.deepEqual(securityRequests.filter((r) => r.method === 'POST'), [], 'opening Settings sends no account security POST');
      assert.equal(securityRequests.filter((r) => r.method === 'GET' && r.path.endsWith('/status')).length >= 1, true);
      assert.equal(securityRequests.every((r) => r.path === '/api/v1/v7/account-security/status'), true, 'only status is read on open');
      // No polling: wait > the 1.8s queue poll cadence and confirm no second read.
      const getsAfterOpen = securityRequests.filter((r) => r.method === 'GET').length;
      await sleep(2200);
      assert.equal(securityRequests.filter((r) => r.method === 'GET').length, getsAfterOpen, 'status is not polled');
      // No account id / user id / token is painted into the section.
      const initialText = await page.evaluate(() => document.getElementById('v3-settings-account-security').textContent);
      for (const needle of ['acc_', 'u_owner', 'shall_web_session']) assert.equal(initialText.includes(needle), false, `section must not expose ${needle}`);

      // Escape from the confirmation dialog sends nothing and returns focus.
      await clickAction(page, 'grantConsent');
      assert.match(await page.locator('#v3-modal-title').innerText(), /Grant account consent\?/);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-modal-box', 'focus starts inside the dialog');
      assert.equal(await page.locator('#v3-account-security-confirm').innerText(), 'Confirm grant consent');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').length, 0, 'the dialog never auto-submits');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      await page.waitForFunction(() => document.activeElement?.id === 'v3-account-security-grant', null, { timeout: 5000 });
      assert.equal(securityRequests.filter((r) => r.method === 'POST').length, 0, 'Escape sends nothing');

      // Grant consent: explicit confirm with expectedRevision 1.
      await clickAction(page, 'grantConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /1/);
      await confirmDialog(page);
      await page.waitForFunction(() => document.querySelector('[data-account-security-consent]')?.textContent === 'granted', null, { timeout: 15000 });
      await waitRevision(page, 2);
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '1');
      const grantPost = securityRequests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(grantPost.path, '/api/v1/v7/account-security/consent/grant');
      assert.deepEqual(Object.keys(grantPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(grantPost.body.confirm, true);
      assert.equal(grantPost.body.expectedRevision, 1);
      assert.equal(typeof grantPost.body.commandId, 'string');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-account-security-title', 'after success focus is on the refreshed status heading');

      // Withdraw consent: the dialog reads the rendered revision 2.
      await clickAction(page, 'withdrawConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /2/);
      await confirmDialog(page);
      await waitRevision(page, 3);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'withdrawn');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '2');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '1');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').at(-1).body.expectedRevision, 2);

      // Re-grant: revision 3.
      await clickAction(page, 'grantConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /3/);
      await confirmDialog(page);
      await waitRevision(page, 4);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'granted');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '3');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').at(-1).body.expectedRevision, 3);

      // Real out-of-band round trip: withdraw then grant over HTTP with the
      // same owner cookie → rev 5 (withdrawn) → rev 6 (granted) while the page
      // still renders revision 4. The dialog opens from the stale rendered view.
      const cookies = await context.cookies();
      const cookieHeader = cookies.filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const outOfBand = async (method, path, body) => {
        const res = await fetch(base + path, {
          method, headers: { cookie: cookieHeader, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        let data = null; try { data = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: data };
      };
      const oobWithdraw = await outOfBand('POST', '/api/v1/v7/account-security/consent/withdraw', { confirm: true, expectedRevision: 4, commandId: 'w592-ui-oob-withdraw' });
      assert.equal(oobWithdraw.status, 200, JSON.stringify(oobWithdraw.body));
      assert.equal(oobWithdraw.body.state.revision, 5);
      const oobGrant = await outOfBand('POST', '/api/v1/v7/account-security/consent/grant', { confirm: true, expectedRevision: 5, commandId: 'w592-ui-oob-grant' });
      assert.equal(oobGrant.status, 200, JSON.stringify(oobGrant.body));
      assert.equal(oobGrant.body.state.revision, 6);
      assert.equal(await revisionText(page), '4', 'the page still renders the revision it last read');

      await clickAction(page, 'withdrawConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /4/);
      const postsBeforeStale = securityRequests.filter((r) => r.method === 'POST').length;
      await confirmDialog(page);
      await page.waitForFunction(() => /refreshed to revision 6/.test(document.querySelector('[data-account-security-dialog-notice]')?.textContent || ''), null, { timeout: 15000 });
      assert.equal(await page.locator('[data-account-security-dialog-revision]').innerText(), '6', 'dialog expectedRevision follows the refreshed rendered state');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').length, postsBeforeStale + 1, 'the stale-state refresh does not auto-retry the POST');
      await page.waitForFunction(() => document.querySelector('[data-account-security-revision]')?.textContent?.trim() === '6', null, { timeout: 5000 });
      const stalePost = securityRequests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(stalePost.body.expectedRevision, 4);
      // The owner explicitly confirms again → same commandId, new revision 6.
      await confirmDialog(page);
      await waitRevision(page, 7);
      const reconfirmPost = securityRequests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(reconfirmPost.body.expectedRevision, 6);
      assert.equal(reconfirmPost.body.commandId, stalePost.body.commandId, 'the same dialog reuses its stable commandId');
      assert.deepEqual(Object.keys(reconfirmPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'withdrawn');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '6');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '3');

      // Recent-auth-required: age the session, then attempt Grant consent from
      // the (still enabled) rendered state. 403 → guidance + status refresh.
      runtime.db.prepare('UPDATE shall_account_sessions SET created_at = ?').run('2026-01-01T00:00:00.000Z');
      await clickAction(page, 'grantConsent');
      await confirmDialog(page);
      await page.waitForSelector('[data-account-security-reauth-guidance]', { state: 'visible', timeout: 15000 });
      await page.waitForSelector('[data-account-security-action-error]', { state: 'visible', timeout: 15000 });
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal').hidden), true, 'the 403 closes the confirmation dialog');
      const textAfter403 = await bodyText(page);
      assert.match(textAfter403, /Recent sign-in required/);
      assert.ok(await page.locator('[data-account-security-reauth]').count() >= 1, 'the re-authenticate button is present');
      const guidanceText = await page.locator('[data-account-security-reauth-guidance]').innerText();
      assert.match(guidanceText, /Re-authenticate with Google/);
      assert.match(guidanceText, /Refresh status/);
      assert.equal(await revisionText(page), '7', 'the 403 wrote nothing — revision stays 7');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '6');
      const lastRequest = securityRequests.at(-1);
      assert.equal(lastRequest.method, 'GET', 'the 403 triggers a status refresh GET, not another POST');
      assert.equal(lastRequest.path, '/api/v1/v7/account-security/status');

      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`account security requests: ${securityRequests.map((r) => `${r.method} ${r.path}`).join(', ')}`);
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
});

test('SW-604 UI live Chromium (W598-F1 fixed): terminal Revoke account and Delete account each require the confirmation dialog and land on the localized signed-out terminal screen with sign-in disabled and no dead Delete', { skip: SKIP }, async (t) => {
  const savedEnv = clearShallEnv();
  const { chromium } = playwright;
  let browser = null;
  try {
    for (const [action, lifecycle, actionName] of [
      ['revoke', 'revoked', 'account_revoked'],
      ['delete', 'deleted', 'account_deleted'],
    ]) {
      await withAuthBrowserRuntime(async ({ runtime, base }) => {
        browser = await chromium.launch({ headless: true });
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
        const page = await context.newPage();
        const securityRequests = trackAccountSecurity(page);
        await signInAndOpenSettings(page, base, runtime.bootstrap.workspaceId);
        await waitRevision(page, 1);
        const buttonId = action === 'revoke' ? '#v3-account-security-revoke' : '#v3-account-security-delete';
        assert.equal(await page.locator(buttonId).isEnabled(), true, `${action} starts enabled`);
        await page.click(buttonId);
        await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
        assert.equal(securityRequests.filter((r) => r.method === 'POST').length, 0, `${action}: opening the dialog sends nothing`);
        const dialogText = await page.locator('#v3-modal-box').innerText();
        assert.match(dialogText, /terminal/i, `${action} dialog states the terminal consequence`);
        assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /1/);
        await confirmDialog(page);
        await page.waitForSelector(`[data-account-terminal-state="account-${lifecycle}"]`, { state: 'visible', timeout: 15000 });
        const lastPost = securityRequests.filter((r) => r.method === 'POST').at(-1);
        assert.equal(lastPost.path, `/api/v1/v7/account-security/${action}`);
        assert.deepEqual(Object.keys(lastPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
        assert.equal(lastPost.body.confirm, true);
        assert.equal(lastPost.body.expectedRevision, 1);
        const landing = await page.locator(`[data-account-terminal-state="account-${lifecycle}"]`).innerText();
        assert.match(landing, new RegExp(`Account ${lifecycle}`, 'i'));
        assert.match(landing, /signed out/i);
        assert.match(landing, /sign-in is disabled/i);
        assert.equal(await page.locator('[data-account-terminal-signin="disabled"][disabled]').count(), 1, `${action}: sign-in is disabled`);
        assert.equal(await page.locator('#v3-settings-account-security').count(), 0, `${action}: the settings card is gone`);
        assert.equal(await page.locator('[data-account-security-action], [data-account-security-blocked], [data-account-security-terminal]').count(), 0,
          `${action}: no dead Delete/action and no misleading Owner-only blocked state`);
        assert.equal((await page.locator('#v3-view').innerText()).includes('Owner-only'), false);
        // The terminal response is the last account-security request: no
        // follow-up status GET, no delete POST after a revoke, and no polling.
        assert.equal(securityRequests.filter((r) => r.method === 'GET').length, 1, `${action}: no post-terminal status GET`);
        const requestsAfterTerminal = securityRequests.length;
        await sleep(2200);
        assert.equal(securityRequests.length, requestsAfterTerminal, `${action}: no further account-security request or polling`);
        assert.equal(securityRequests.some((r) => r.method === 'POST' && r.path.endsWith('/delete') && action === 'revoke'), false, 'revoke never follows with a dead Delete');
        const accountId = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id;
        const state = runtime.db.prepare('SELECT lifecycle_state, revision, revocation_epoch FROM shall_account_security_state WHERE account_id = ?').get(accountId);
        assert.equal(state.lifecycle_state, lifecycle);
        assert.equal(state.revision, 2);
        assert.equal(state.revocation_epoch, 1);
        const audit = runtime.db.prepare('SELECT action FROM shall_account_security_audit WHERE account_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(accountId);
        assert.equal(audit.action, actionName);
        await browser.close(); browser = null;
        t.diagnostic(`${action}: POST ${lastPost.path} body=${JSON.stringify(lastPost.body)} → terminal landing account-${lifecycle}, sign-in disabled`);
      });
    }
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
});

test('SW-604 live Chromium Arabic/RTL: Account security card+dialog and Steer button/dialog/notice are Arabic under dir=rtl, guidance keeps dir=auto, and revoke ends in the localized terminal signed-out state', { skip: SKIP }, async (t) => {
  const savedEnv = clearShallEnv();
  const { chromium } = playwright;
  let browser = null;
  try {
    await withAuthBrowserRuntime(async ({ runtime, base }) => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const securityRequests = trackAccountSecurity(page);
      await signInAndOpenSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);

      // Switch the shell to Arabic/RTL while the Settings card is open.
      await page.evaluate(() => document.querySelector('[data-locale-set="ar"]')?.click());
      await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 5000 });
      await page.waitForFunction(() => document.querySelector('#v3-settings-account-security h3')?.textContent?.trim() === 'أمان الحساب', null, { timeout: 15000 });
      const card = await page.evaluate(() => {
        const section = document.getElementById('v3-settings-account-security');
        const rect = section?.getBoundingClientRect();
        const style = section ? getComputedStyle(section) : null;
        return {
          text: section?.textContent || '', dir: style?.direction || '',
          fitsViewport: Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1),
          grant: document.getElementById('v3-account-security-grant')?.textContent?.trim() || '',
          withdraw: document.getElementById('v3-account-security-withdraw')?.textContent?.trim() || '',
          revoke: document.getElementById('v3-account-security-revoke')?.textContent?.trim() || '',
          delete: document.getElementById('v3-account-security-delete')?.textContent?.trim() || '',
        };
      });
      assert.equal(card.dir, 'rtl');
      assert.equal(card.fitsViewport, true, 'the RTL security card fits the viewport (logical layout)');
      assert.ok(card.text.includes('دورة الحياة') && card.text.includes('حقبة الموافقة'));
      assert.equal(card.text.includes('Owner-only'), false);
      assert.equal(card.text.includes('English only'), false);
      assert.equal(card.grant, 'منح الموافقة');
      assert.equal(card.withdraw, 'سحب الموافقة');
      assert.equal(card.revoke, 'إبطال الحساب');
      assert.equal(card.delete, 'حذف الحساب');

      // Localized confirmation dialog (opened explicitly; Escape closes, no POST).
      await page.click('#v3-account-security-grant');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /منح موافقة الحساب/);
      assert.match(await page.locator('#v3-account-security-dialog-desc').innerText(), /موافقتك الصريحة/);
      assert.equal(await page.locator('#v3-account-security-confirm').innerText(), 'تأكيد منح الموافقة');
      assert.equal(await page.locator('#v3-account-security-cancel').innerText(), 'إلغاء');
      assert.equal(securityRequests.filter((r) => r.method === 'POST').length, 0, 'opening the Arabic dialog sends nothing');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });

      // Create a queued prompt through the real authenticated API, then open
      // the Steer dialog from the Arabic queue row.
      const cookieHeader = (await context.cookies()).filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const api = async (method, path, body) => {
        const res = await fetch(base + path, { method, headers: { cookie: cookieHeader, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
        let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: json };
      };
      const ws = runtime.bootstrap.workspaceId;
      const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'SW-604 Arabic Steer Project' });
      assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
      const projectId = projectRes.body.project.id;
      const created = await api('POST', '/api/v1/prompts', { projectId, promptText: 'SW-604 steered queued prompt', mode: 'ask' });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const queuedId = created.body.id;
      assert.equal(created.body.status, 'queued');

      await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`, { state: 'visible', timeout: 30000 });
      const steerButton = page.locator(`[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`);
      assert.equal((await steerButton.innerText()).trim(), 'توجيه…');
      assert.match(await steerButton.getAttribute('aria-label'), /توجيه الطلب المعلّق/);
      assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
      await steerButton.click();
      await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /هل تريد توجيه هذا الطلب المعلّق/);
      assert.equal(await page.locator('.queue-steer-label').innerText(), 'إرشاد للتشغيل التالي');
      assert.equal(await page.locator('#queue-steer-guidance').getAttribute('dir'), 'auto', 'user guidance keeps dir=auto');
      assert.equal(await page.locator('#queue-steer-confirm').innerText(), 'تأكيد التوجيه');
      assert.equal(await page.locator('#queue-steer-cancel').innerText(), 'الاحتفاظ بدون توجيه');
      assert.equal((await page.locator('.queue-steer-modal').innerText()).includes('Steer this pending prompt?'), false);
      await page.fill('#queue-steer-guidance', 'إرشاد تجريبي للتشغيل التالي');
      await page.locator('#queue-steer-confirm').click();
      await page.waitForFunction(() => /سُجّل إرشاد التوجيه/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
      const queueText = await page.locator('#v3-queue-ui').innerText();
      assert.match(queueText, /سُجّل إرشاد التوجيه عند المراجعة 2/);
      assert.match(await page.locator('#v3-toast').textContent(), /لم يبدأ هذا الطلب/);
      assert.equal(queueText.includes('Steer guidance recorded'), false);

      // Back to Settings: the localized revoke ends in the localized terminal
      // landing with sign-in disabled and no dead Delete/Owner-only error.
      await page.evaluate(() => document.getElementById('v3-account-gear')?.click());
      await page.waitForSelector('#v3-settings-account-security', { state: 'visible', timeout: 30000 });
      await page.waitForSelector('[data-account-security-revision]', { state: 'visible', timeout: 30000 });
      await page.click('#v3-account-security-revoke');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      assert.match(await page.locator('#v3-modal-title').innerText(), /إبطال هذا الحساب/);
      await confirmDialog(page);
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const landing = await page.locator('[data-account-terminal-state="account-revoked"]').innerText();
      assert.match(landing, /تم إبطال الحساب/);
      assert.match(landing, /تم تسجيل خروجك/);
      assert.match(landing, /تسجيل الدخول معطّل/);
      assert.equal(landing.includes('Owner-only'), false);
      assert.equal(await page.locator('[data-account-terminal-signin="disabled"][disabled]').count(), 1);
      assert.equal(await page.locator('[data-account-security-action]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`SW-604 Arabic: account-security + Steer dialog detected dir=rtl/${card.dir}; terminal landing account-revoked Arabic; security requests=${securityRequests.length}`);
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
});

test('W590-F1 live Chromium: after a successful Steer confirm and queue rerender, focus lands on the new Steer button (not BODY); Escape and Cancel still return focus', { skip: SKIP }, async (t) => {
  const savedEnv = clearShallEnv();
  const { chromium } = playwright;
  let runtime = null; let server = null; let browser = null;
  const tempBase = mkdtempSync(join(tmpdir(), 'shall-w592-steer-focus-'));
  try {
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir: join(tempBase, 'data'), autoStartScheduler: false,
      pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
    });
    mkdirSync(join(tempBase, 'data'), { recursive: true });
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = async (method, path, body) => {
      const res = await fetch(base + path, {
        method, headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body: json };
    };
    const ws = runtime.bootstrap.workspaceId;
    const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'W592 Steer Focus Project' });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const created = await api('POST', '/api/v1/prompts', { projectId, promptText: 'W592 Steer focus queued prompt original', mode: 'ask' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const queuedId = created.body.id;
    assert.equal(created.body.status, 'queued');

    browser = await chromium.launch({ headless: true });
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })).newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`, { state: 'visible', timeout: 30000 });

    await page.locator(`[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    await page.fill('#queue-steer-guidance', 'W592 focus regression guidance.');
    await page.locator('#queue-steer-confirm').click();
    await page.waitForFunction(() => /Steer guidance recorded at revision 2/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
    // W590-F1 assertion: the queue rerender detached the old button; focus must
    // be restored to the prompt's NEW Steer button, not drop to <body>.
    await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });
    const focusAfter = await page.evaluate(() => {
      const el = document.activeElement;
      return { tag: el?.tagName ?? null, id: el?.id ?? null, steer: el?.getAttribute?.('data-queue-steer') ?? null };
    });
    assert.equal(focusAfter.tag, 'BUTTON');
    assert.equal(focusAfter.steer, queuedId);
    t.diagnostic(`W590-F1 focus after success: ${JSON.stringify(focusAfter)}`);

    // Escape still returns focus to the (rerendered) Steer opener and sends nothing.
    await page.locator(`[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
    await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });

    // "Keep without steering" (Cancel) still returns focus to the Steer opener.
    await page.locator(`[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    await page.locator('#queue-steer-cancel').click();
    await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
    await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });

    const prompt = await api('GET', `/api/v1/prompts/${queuedId}?projectId=${projectId}`);
    assert.equal(prompt.body.version, 2, 'only the one explicit confirm changed the prompt');
    assert.match(prompt.body.prompt_text, /\[Owner steer guidance\] rev 2/);
    assert.deepEqual(pageErrors, [], 'no page errors');
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
});
