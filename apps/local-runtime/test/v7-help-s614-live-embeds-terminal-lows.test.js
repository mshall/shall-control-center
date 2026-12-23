// SW-614 / H01-H08 / R02 P1/P0 — targeted keychain-free tests for:
//   1. the synced v3-client embedded contextual help (pure v1.4.3 registry:
//      rich.response* live wording + the 7 account-security helpIds), and
//   2. the W613 Low findings fixed in this slice:
//      W613-F1  /api/v1/auth/me terminal cookie keeps accountTerminal /
//               lifecycleState and does NOT clear the terminal cookie;
//      W613-F2  Arabic terminal landing has the Arabic Help & connection
//               diagnostics label;
//      W613-F3  terminal landing heading receives focus and the message is
//               announced (role=alert wrapper + aria-labelledby/describedby).
//
// Default run: static + real HTTP + real temp SQLite owner sign-in.
// Opt-in Chromium (SHALL_V7_HELP_S614_E2E=1): real /v3 Settings → Arabic
// revoke → terminal landing → /auth/me probe → reload terminal landing.
//
// No full `npm test`; no Keychain/SecureStore/credentials test or module.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { answerContextualHelp, listContextualHelpEntries } from '../../../packages/shall-product/src/contextualHelp.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');
const HELP_SOURCE = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/help/shall-help.v1.json'), 'utf8'));

const RUN_BROWSER = process.env.SHALL_V7_HELP_S614_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', join(REPO_ROOT, 'node_modules/playwright-core')].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_BROWSER ? loadPlaywright() : null;
const BROWSER_SKIP = !RUN_BROWSER
  ? 'opt-in Chromium SW-614: set SHALL_V7_HELP_S614_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const CLIENT_ID = '1234567890-w614help.apps.googleusercontent.com';
const CLIENT_SECRET = 'w614-help-s614-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w614-help-s614-owner', email: 'w614-help-s614-owner@example.invalid', email_verified: true,
  name: 'W614 Help S614 Owner',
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

async function withCleanEnv(run) {
  const saved = new Map();
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('SHALL_') || key === 'NODE_ENV') { saved.set(key, process.env[key]); delete process.env[key]; }
  }
  try { return await run(); } finally {
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') || key === 'NODE_ENV') delete process.env[key];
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
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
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
async function signIn(app) {
  const headers = { 'content-type': 'application/json' };
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers, body: JSON.stringify({ returnTo: '/v3' }),
  });
  const started = await startRes.json();
  assert.equal(startRes.status, 200, `IdP start failed: ${JSON.stringify(started)}`);
  const binding = cookieFromResponse(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const response = await fetch(new URL(started.authorizationUrl), { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  const session = cookieFromResponse(callbackRes, 'shall_web_session');
  assert.equal(callbackRes.status, 302, `auth callback failed: ${callbackRes.status}`);
  assert.ok(session, 'auth callback must set a session cookie');
  return `shall_web_session=${session}`;
}
async function linkIdentity(runtime, ownerUserId, subject) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w614-help-s614-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: 'w614-help-s614-owner' });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w614-help-s614-verified-identity' } });
}
function makeRuntime(dir, provider) {
  return createApp({ dbPath: join(dir, 'w614-help-s614.sqlite'), dataDir: dir, autoStartScheduler: false, authTestIdp: provider, pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0 });
}
async function closeRuntime(runtime) {
  if (!runtime) return;
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* none */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 150 }); } catch { /* already stopped */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
}
function apiFor(app, cookie = null) {
  const call = async (method, path, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null; try { data = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data, headers: res.headers };
  };
  return { get: (path) => call('GET', path), post: (path, body) => call('POST', path, body ?? {}) };
}
async function withRuntime(run) {
  return withCleanEnv(async () => {
    setAuthEnv('http://127.0.0.1:43197/api/v1/auth/google/callback');
    const provider = await startTestIdp();
    const dir = mkdtempSync(join(tmpdir(), 'shall-w614-help-s614-http-'));
    let runtime = null;
    try {
      runtime = makeRuntime(dir, provider);
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub);
      const ownerCookie = await signIn(runtime.app);
      return await run({ runtime, owner: apiFor(runtime.app, ownerCookie), ownerCookie });
    } finally {
      await closeRuntime(runtime);
      try { await provider.close(); } catch { /* best effort */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  });
}

// ---------------------------------------------------------------------------
// Static: embedded contextual help equals all 101 pure v1.4.5 helpIds (SW-627
// sync; the 39 PWR-10 ids are embedded and wired to PWR hooks)
// ---------------------------------------------------------------------------
function embeddedContextual() {
  const start = CLIENT.indexOf('const HELP_CONTEXTUAL = {');
  assert.ok(start > 0, 'HELP_CONTEXTUAL exists in v3-client.js');
  const end = CLIENT.indexOf('\n};', start);
  return JSON.parse(CLIENT.slice(CLIENT.indexOf('{', start), end + 2));
}
test('SW-627 static — v3-client HELP_CONTEXTUAL embeds all 101 pure v1.4.5 helpIds incl. the 39 PWR-10 ids (rich.response* live, account-security present)', () => {
  const embedded = embeddedContextual();
  const pureEntries = listContextualHelpEntries();
  assert.equal(pureEntries.length, 101);
  const pwrIds = new Set(pureEntries.filter((e) => e.helpId.startsWith('power-recovery') || e.helpId === 'surface.power-recovery').map((e) => e.helpId));
  assert.equal(pwrIds.size, 39);
  assert.equal(Object.keys(embedded).length, 101);
  assert.deepEqual(Object.keys(embedded).sort(), pureEntries.map((e) => e.helpId).sort());
  for (const e of pureEntries) {
    const local = embedded[e.helpId];
    const en = answerContextualHelp({ helpId: e.helpId, locale: 'en' });
    const ar = answerContextualHelp({ helpId: e.helpId, locale: 'ar' });
    assert.equal(local.slug, en.articleRef.slug, `${e.helpId} slug`);
    assert.equal(local.anchor, en.articleRef.anchor, `${e.helpId} anchor`);
    assert.equal(local.en.title, en.title, `${e.helpId} EN title`);
    assert.equal(local.en.answer, en.plainAnswer, `${e.helpId} EN answer`);
    assert.equal(local.ar.title, ar.title, `${e.helpId} AR title`);
    assert.equal(local.ar.answer, ar.plainAnswer, `${e.helpId} AR answer`);
  }
  for (const id of pwrIds) {
    assert.equal(embedded[id]?.slug, 'power-recovery', `${id} embedded against the power-recovery article`);
  }
  for (const needle of ["'#v3-power-recovery-title'", "helpId: 'power-recovery.panel'", "helpId: 'power-recovery.readiness.architecture'", "helpId: 'power-recovery.capability.wake'", "helpId: 'power-recovery.state.unreachable'", "helpId: 'power-recovery.relay'", "helpId: 'power-recovery.matrix.intel'"]) assert.ok(CLIENT.includes(needle), `PWR hook source: ${needle}`);
  for (const id of ['rich.response', 'rich.response.tables', 'rich.response.copy', 'rich.response.columns', 'rich.response.bidi']) {
    assert.match(embedded[id].en.answer, /host wiring is live/i, `${id} live wording`);
    assert.equal(/pending|inert|not loaded by the app yet/i.test(embedded[id].en.answer + ' ' + embedded[id].ar.answer), false, `${id} no stale pending/inert wording`);
  }
  for (const id of ['settings.account-security', 'settings.account-security.grant-consent',
    'settings.account-security.withdraw-consent', 'settings.account-security.revoke',
    'settings.account-security.delete', 'settings.account-security.recent-auth',
    'settings.account-security.terminal']) {
    assert.equal(embedded[id]?.slug, 'account-security', `${id} embedded`);
    assert.ok(embedded[id].anchor.length > 0, `${id} anchor`);
  }
  assert.equal(HELP_SOURCE.version, '1.4.5');
  assert.equal(HELP_SOURCE.reviewed, false);
  assert.equal(HELP_SOURCE.articles.filter((a) => a.criticalSafety === true).length, 18);
  // The Account security card + dialogs now carry the v1.4.3 hooks and the
  // 7 helpIds are no longer metadata-only.
  for (const needle of [
    "'#v3-account-security-title'", "helpId: 'settings.account-security'",
    "helpId: 'settings.account-security.grant-consent'", "helpId: 'settings.account-security.withdraw-consent'",
    "helpId: 'settings.account-security.revoke'", "helpId: 'settings.account-security.delete'",
    "helpId: 'settings.account-security.recent-auth'", "helpId: 'settings.account-security.terminal'",
  ]) assert.ok(CLIENT.includes(needle), `account-security hook source: ${needle}`);
  // W613-F1 / F2 / F3 static wiring.
  assert.match(CLIENT, /data-account-terminal-announce="1"/);
  assert.match(CLIENT, /id="v3-account-terminal-title" tabindex="-1"/);
  assert.match(CLIENT, /function focusAccountTerminalLanding\(viewEl\)/);
  assert.match(CLIENT, /if \(closed\) focusAccountTerminalLanding\(viewEl\);/);
  assert.match(CLIENT, /if \(me\.data && me\.data\.accountTerminal === true\) return settleAccountTerminal\(me\.data\.lifecycleState\);/);
  assert.match(CLIENT, /authHelpDiagnostics: 'المساعدة وتشخيصات الاتصال'/);
  assert.ok(CLIENT.includes("uiText('authHelpDiagnostics', 'Help & connection diagnostics')"));
});

// ---------------------------------------------------------------------------
// HTTP: W613-F1 /auth/me terminal cookie path
// ---------------------------------------------------------------------------
test('SW-614 HTTP — /api/v1/auth/me with a revoked terminal cookie keeps accountTerminal + lifecycleState, does not clear the cookie, and /auth/status agrees', async () => {
  await withRuntime(async ({ runtime, owner, ownerCookie }) => {
    const rev = await owner.post('/api/v1/v7/account-security/revoke', { confirm: true, expectedRevision: 1, commandId: 'sw614-terminal-me-revoke' });
    assert.equal(rev.status, 200, JSON.stringify(rev.body));
    assert.equal(rev.body.terminal, true);
    assert.equal(rev.body.state.lifecycleState, 'revoked');

    const me = await owner.get('/api/v1/auth/me');
    assert.equal(me.status, 401);
    assert.equal(me.body.code, 'principal/inactive');
    assert.equal(me.body.error, 'not signed in');
    assert.equal(me.body.accountTerminal, true, 'terminal cookie /auth/me carries accountTerminal:true');
    assert.equal(me.body.lifecycleState, 'revoked', 'terminal cookie /auth/me carries the persisted lifecycleState');
    assert.equal(me.body.signedIn, undefined, 'no signedIn claim for the terminal session');
    assert.equal(me.body.principal, undefined, 'no principal leaks for the terminal session');
    assert.equal(me.body.session, undefined, 'no session object leaks for the terminal session');
    assert.equal(JSON.stringify(me.body).includes(OWNER_USER.sub), false, 'no subject leaks');
    assert.equal(me.headers.get('cache-control'), 'no-store');
    const setCookies = me.headers.getSetCookie();
    assert.equal(setCookies.some((line) => /^shall_web_session=/.test(line)), false, 'terminal /auth/me must NOT clear shall_web_session');
    assert.equal(ownerCookie.startsWith('shall_web_session='), true);

    const status = await owner.get('/api/v1/auth/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.signedIn, false);
    assert.equal(status.body.accountTerminal, true);
    assert.equal(status.body.lifecycleState, 'revoked');
    assert.equal(status.body.principal, undefined);

    // Calling /auth/me again with the still-present cookie is identical (not a
    // one-shot state change and not a cookie-clearing path). The same cookie
    // still gives /auth/status the terminal answer after the /auth/me call.
    const me2 = await owner.get('/api/v1/auth/me');
    assert.equal(me2.status, 401);
    assert.equal(me2.body.accountTerminal, true);
    assert.equal(me2.body.lifecycleState, 'revoked');
    const status2 = await owner.get('/api/v1/auth/status');
    assert.equal(status2.body.accountTerminal, true);
    assert.equal(status2.body.lifecycleState, 'revoked');

    // Anonymous + garbage cookie stay plain 401 with no terminal fields.
    const app = runtime.app;
    const anon = await apiFor(app, null).get('/api/v1/auth/me');
    assert.equal(anon.status, 401);
    assert.equal(anon.body.accountTerminal, undefined);
    assert.equal(anon.body.lifecycleState, undefined);
    const garbage = await apiFor(app, 'shall_web_session=not-a-real-token').get('/api/v1/auth/me');
    assert.equal(garbage.status, 401);
    assert.equal(garbage.body.accountTerminal, undefined);
    assert.equal(garbage.body.lifecycleState, undefined);
  });
});

test('SW-614 HTTP — /api/v1/auth/me after a direct terminal delete carries lifecycleState deleted, keeps the cookie, and never resurrects a session', async () => {
  await withRuntime(async ({ runtime, owner }) => {
    const del = await owner.post('/api/v1/v7/account-security/delete', { confirm: true, expectedRevision: 1, commandId: 'sw614-terminal-me-delete' });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal(del.body.terminal, true);
    assert.equal(del.body.state.lifecycleState, 'deleted');

    const me = await owner.get('/api/v1/auth/me');
    assert.equal(me.status, 401);
    assert.equal(me.body.accountTerminal, true);
    assert.equal(me.body.lifecycleState, 'deleted');
    assert.equal(me.body.code, 'principal/inactive');
    assert.equal(me.body.principal, undefined);
    assert.equal(me.headers.getSetCookie().some((line) => /^shall_web_session=/.test(line)), false, 'delete-terminal /auth/me must NOT clear the cookie');

    const status = await owner.get('/api/v1/auth/status');
    assert.equal(status.body.accountTerminal, true);
    assert.equal(status.body.lifecycleState, 'deleted');
    assert.equal(status.body.signedIn, false);

    // Same-session protected requests are still refused 403 by the central
    // gate (`accountTerminal` + lifecycleState), never 200.
    const get = await owner.get('/api/v1/v7/account-security/status');
    assert.equal(get.status, 403);
    assert.equal(get.body.accountTerminal, true);
    assert.equal(get.body.lifecycleState, 'deleted');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions WHERE account_id = (SELECT id FROM shall_accounts WHERE user_id = ?)').get(runtime.bootstrap.owner.id).c > 0, true);
  });
});

// ---------------------------------------------------------------------------
// Opt-in Chromium: W613-F1/F2/F3 in the real Arabic terminal landing
// ---------------------------------------------------------------------------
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
    const dir = mkdtempSync(join(tmpdir(), 'shall-w614-help-s614-ui-'));
    let runtime = null; let server = null;
    try {
      runtime = makeRuntime(dir, provider);
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub);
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
async function switchToArabic(page) {
  await page.evaluate(() => document.querySelector('[data-locale-set="ar"]')?.click());
  await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('#v3-settings-account-security h3')?.textContent?.trim() === 'أمان الحساب', null, { timeout: 15000 });
}

test('SW-614 Chromium (opt-in) — Arabic terminal revoke: heading focus + role=alert announcement, Arabic help label, /auth/me terminal cookie retained, reload keeps terminal', { skip: BROWSER_SKIP }, async () => {
  const { chromium } = playwright;
  await withBrowserRuntime(async ({ runtime, base }) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = []; page.on('pageerror', (error) => pageErrors.push(error.message));
      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await switchToArabic(page);

      await page.click('#v3-account-security-revoke');
      await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
      await page.click('#v3-account-security-confirm');
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });

      const landing = await page.evaluate(() => {
        const card = document.querySelector('[data-account-terminal-state="account-revoked"]');
        const heading = document.getElementById('v3-account-terminal-title');
        const active = document.activeElement;
        const help = card?.querySelector('[data-auth-action="help"]');
        const announce = card?.querySelector('[data-account-terminal-announce]');
        return {
          activeId: active?.id || null,
          activeTag: active?.tagName || null,
          activeIsHeading: active === heading,
          activeInsideView: Boolean(document.getElementById('v3-view')?.contains(active)),
          headingText: heading?.textContent?.trim() || '',
          headingTabindex: heading?.getAttribute('tabindex') || null,
          announceRole: announce?.getAttribute('role') || null,
          announceAriaLive: announce?.getAttribute('aria-live') || null,
          announceAtomic: announce?.getAttribute('aria-atomic') || null,
          announceText: announce?.textContent?.replace(/\s+/g, ' ').trim() || '',
          cardRole: card?.getAttribute('role') || null,
          labelledBy: card?.getAttribute('aria-labelledby') || null,
          describedBy: card?.getAttribute('aria-describedby') || null,
          helpText: help?.textContent?.trim() || '',
          viewText: document.getElementById('v3-view')?.innerText || '',
        };
      });
      assert.equal(landing.headingText, 'تم إبطال الحساب');
      assert.equal(landing.headingTabindex, '-1');
      assert.equal(landing.activeIsHeading, true, 'activeElement is the terminal heading after the revoke response');
      assert.equal(landing.activeId, 'v3-account-terminal-title');
      assert.equal(landing.activeTag, 'H2');
      assert.equal(landing.activeInsideView, true);
      assert.equal(landing.announceRole, 'alert', 'the terminal message wrapper is a role=alert live announcement');
      assert.equal(landing.announceAriaLive, 'assertive');
      assert.equal(landing.announceAtomic, 'true');
      assert.ok(landing.announceText.includes('تم إبطال الحساب') && landing.announceText.includes('تم تسجيل خروجك'), 'announced text carries the Arabic title + body');
      assert.equal(landing.cardRole, 'region');
      assert.equal(landing.labelledBy, 'v3-account-terminal-title');
      assert.equal(landing.describedBy, 'v3-account-terminal-copy');
      assert.equal(landing.helpText, 'المساعدة وتشخيصات الاتصال', 'the terminal Help & connection diagnostics label is Arabic');
      assert.equal(landing.viewText.includes('Help & connection diagnostics'), false, 'no Latin help label remains on the Arabic terminal landing');
      const latin = [...new Set(landing.viewText.match(/[A-Za-z][A-Za-z&' ]{3,}/g) || [])].map((s) => s.trim());
      assert.equal(latin.some((s) => /Help|connection diagnostics/i.test(s)), false, `no Latin help/connection diagnostics label: ${JSON.stringify(latin)}`);

      // W613-F1: an out-of-flow /auth/me call with the terminal cookie keeps the
      // terminal fields and the cookie, and a later reload keeps the landing.
      const meProbe = await page.evaluate(async () => {
        const res = await fetch('/api/v1/auth/me');
        let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body };
      });
      assert.equal(meProbe.status, 401);
      assert.equal(meProbe.body.accountTerminal, true);
      assert.equal(meProbe.body.lifecycleState, 'revoked');
      assert.equal(meProbe.body.principal, undefined);
      const cookiesAfterMe = await context.cookies();
      assert.ok(cookiesAfterMe.some((c) => c.name === 'shall_web_session'), 'terminal /auth/me kept the shall_web_session cookie');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const afterReload = await page.evaluate(() => ({
        activeId: document.activeElement?.id || null,
        heading: document.getElementById('v3-account-terminal-title')?.textContent?.trim() || '',
        helpText: document.querySelector('[data-account-terminal-state] [data-auth-action="help"]')?.textContent?.trim() || '',
      }));
      assert.equal(afterReload.heading, 'تم إبطال الحساب', 'reload keeps the Arabic terminal landing');
      assert.equal(afterReload.helpText, 'المساعدة وتشخيصات الاتصال', 'reload keeps the Arabic help label');
      assert.equal(afterReload.activeId, 'v3-account-terminal-title', 'reload refocuses the terminal heading');
      assert.deepEqual(pageErrors, [], 'no page errors');
    } finally { try { await browser.close(); } catch { /* best effort */ } }
  });
});
