// V6.5 settings UX — opt-in live Chromium E2E against an isolated temp runtime
// with the real auth gate and the gated loopback test identity provider.
//
// Default test runs skip this. Run it explicitly:
//
//   SHALL_V65_SETTINGS_UX_E2E=1 \
//   SHALL_V65_SETTINGS_UX_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V65_SETTINGS_UX_E2E_EVIDENCE=reports/evidence/v65-settings-ux-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-settings-live-e2e.test.js
//
// What it proves with the real /v3 shell and real runtime routes (no fetch
// mocks, temp in-memory SQLite, fresh temp data dir, dynamic loopback port):
//   - the signed-in /v3 shell opens Settings and shows grouped LEFT navigation
//     (Account, General & workspace, Appearance & themes, Plugins & permissions,
//     Data & models, Diagnostics & updates) mapping every nav entry to a real card;
//   - clicking a nav entry scrolls to/focuses its card and sets aria-current;
//   - the canonical #v3-settings-search field lives in the sidebar; typing
//     filters both nav entries and cards live (15 canonical cards remain in the
//     DOM, hidden), reports a match count / empty state, and clearing restores;
//   - Settings → Plugins lists the installed fixture plugin with declared
//     permissions and a real role=switch; clicking enable uses the real
//     POST /api/v1/plugins/:id/enable with acknowledgePermissions:true after the
//     explicit confirm (cancelling sends nothing); disable uses the real route;
//   - Settings → System permissions shows the honest helper disclosures (what
//     it is for, what the toggle enables, risk, how to grant), statuses that
//     never claim live OS grants, and disabled switches; plugin capabilities
//     come from the installed manifests;
//   - Settings → Themes preset + colour picker apply derived CSS variables
//     (readable ink, contrast ≥ 4.5:1), persist to localStorage, survive a
//     reload, keep working across light/dark switches, and reset to defaults;
//   - desktop 1440×900 and mobile 390×844 screenshots are captured when a
//     screenshot directory is configured; mobile starts collapsed, the toggle
//     opens the search+nav and the layout has no horizontal overflow.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V65_SETTINGS_UX_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_SETTINGS_UX_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_SETTINGS_UX_E2E_EVIDENCE || '';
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
  ? 'opt-in live settings UX E2E: set SHALL_V65_SETTINGS_UX_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const AUTH_CLIENT_ID = '1234567890-w65settings.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w65-settings-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V65 Settings UX Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w65-settings-ux-owner', email: 'w65-settings-owner@example.invalid', email_verified: true,
  name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w65-settings-owner.png',
});
const PLUGIN_ID = 'settings-ux-live';
const PLUGIN_NAME = 'Settings UX Live Plugin';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

// Same w76/w84 identity link helper used by the other signed-in live probes.
async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w65-settings-e2e-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w65-settings-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w65-settings-e2e-verified-identity' },
  });
}

function channelLum(channel) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function contrastRatio(hexA, hexB) {
  const rgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
  const lum = (h) => { const c = rgb(h); return 0.2126 * channelLum(c.r) + 0.7152 * channelLum(c.g) + 0.0722 * channelLum(c.b); };
  const a = lum(hexA), b = lum(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('V6.5 settings UX live E2E — real Chromium + temp runtime + loopback IdP signed in', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w65-settings-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v65-settings-ux-live-e2e', startedAt, finishedAt: null, ok: false, envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    checks: {}, screenshots: [], consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium only (desktop 1440×900 + mobile 390×844 viewport emulation); no physical phone, screen reader, native WKWebView or real OS pointer/keyboard pass.',
      'System permission rows intentionally show static Unknown/Unsupported/Policy-managed states: this runtime has no macOS TCC read or change API, so no live OS grant state is claimed or tested.',
      'The dark/light switch check only verifies the custom accent persists across existing theme preferences; it does not claim OS-level prefers-color-scheme emulation.',
      'Screenshots are viewport captures of the real /v3 shell when a screenshot directory is configured; no pixel-diff baseline is claimed.',
      'The fixture plugin is installed in the temp in-memory runtime only; no owner state, production data, vendor network or real Keychain is used.',
      'Pre-existing baseline: the existing Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in this temp runtime without an update root. Those known responses (count recorded in checks.baselineUpdatesStatus503) are excluded from the zero-unexpected-error assertion; this feature adds no such call.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-settings-ux-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const track = (p) => {
      p.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
      p.on('pageerror', (err) => evidence.pageErrors.push(err.message));
      p.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });
      p.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
    };
    track(page);

    const shot = async (name) => {
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
      return name;
    };
    const scrollTop = () => page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      if (view) { view.style.scrollBehavior = 'auto'; view.scrollTop = 0; }
      window.scrollTo(0, 0);
    });
    const settingsSearchStatus = () => page.locator('#v3-settings-search-status').innerText();

    // ------------------------------------------------------------------
    // 1. Sign in via the real auth landing → gated loopback IdP.
    // ------------------------------------------------------------------
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);
    ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.ok(ws, 'signed-in route carries the owner workspace');
    const authStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/status')).json());
    assert.equal(authStatus.configured, true);
    assert.equal(authStatus.signedIn, true);
    evidence.checks.signIn = { signedIn: true, workspaceIdFromRoute: ws, testMode: Boolean(authStatus.testMode) };

    // Install one disabled fixture plugin through the real owner API (the
    // browser session is signed in). It starts disabled with declared permissions.
    const install = await page.evaluate(async ({ id, name }) => {
      const res = await fetch('/api/v1/plugins/install', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: 'owner-created',
          manifest: {
            id, name, version: '1.0.0', apiVersion: '1', type: 'tool', publisher: 'v65-settings-live',
            description: 'Temp-runtime fixture used by the V6.5 Settings UX live E2E.',
            permissions: ['project:read', 'files:project-read'],
          },
        }),
      });
      let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body };
    }, { id: PLUGIN_ID, name: PLUGIN_NAME });
    assert.equal(install.status, 201, `plugin install: ${JSON.stringify(install.body)}`);
    const installed = await page.evaluate(async (id) => (await fetch(`/api/v1/plugins/${id}`)).json(), PLUGIN_ID);
    assert.equal(installed.enabled, false, 'installs still start disabled');
    assert.deepEqual([...installed.permissions], ['project:read', 'files:project-read']);

    // ------------------------------------------------------------------
    // 2. Open Settings via the real gear → grouped left sidebar.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector(`[data-settings-plugin-toggle="${PLUGIN_ID}"]`, { state: 'visible', timeout: 30000 });
    await settleNetwork(page);
    await scrollTop();

    const groups = await page.evaluate(() => [...document.querySelectorAll('#v3-settings-nav-groups [data-settings-nav-group]')].map((g) => ({
      id: g.dataset.settingsNavGroup,
      label: g.querySelector('.settings-nav-group-label')?.textContent?.trim() || '',
      entries: [...g.querySelectorAll('[data-settings-nav]')].map((b) => b.dataset.settingsNav),
    })));
    assert.deepEqual(groups.map((g) => g.id), ['account', 'general', 'appearance', 'extensions', 'data', 'system']);
    assert.deepEqual(groups.map((g) => g.label), ['Account', 'General & workspace', 'Appearance & themes', 'Plugins & permissions', 'Data & models', 'Diagnostics & updates']);
    const allNavIds = groups.flatMap((g) => g.entries);
    assert.equal(allNavIds.length, 20, '15 canonical + sharing + capture + themes + plugins + system-permissions');
    assert.equal(new Set(allNavIds).size, 20);
    const mapping = await page.evaluate((ids) => ids.map((id) => ({
      id,
      card: Boolean(document.querySelector(`[data-settings-section="${id}"]`) || document.querySelector(`[data-settings-card="${id}"]`)),
      nav: Boolean(document.querySelector(`[data-settings-nav="${id}"]`)),
    })), allNavIds);
    assert.ok(mapping.every((m) => m.card && m.nav), 'every nav entry maps to a real settings card');
    assert.equal(await page.locator('[data-settings-section]').count(), 15, 'the canonical 15-section DOM contract is intact');
    assert.equal((await page.locator('[data-settings-nav="account"]').getAttribute('aria-current')), 'true', 'account is current by default');
    // The canonical search field lives inside the sidebar above the nav group list.
    const searchInsideSidebar = await page.evaluate(() => {
      const input = document.querySelector('#v3-settings-search');
      const sidebar = document.querySelector('.settings-sidebar');
      return { inside: Boolean(input && sidebar && sidebar.contains(input)), beforeNav: Boolean(input && input.compareDocumentPosition(document.querySelector('#v3-settings-nav-groups')) & Node.DOCUMENT_POSITION_FOLLOWING) };
    });
    assert.deepEqual(searchInsideSidebar, { inside: true, beforeNav: true });
    evidence.checks.sidebar = { groups: groups.map((g) => ({ id: g.id, label: g.label, entries: g.entries.length })), entries: allNavIds.length, allMapToCards: true, searchInsideSidebar: true };
    await shot('v65-settings-ux-desktop-sidebar.png');

    // Nav click → scroll/focus mapped card + aria-current.
    await page.locator('[data-settings-nav="plugins"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-plugins', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-settings-nav="plugins"]').getAttribute('aria-current'), 'true');
    assert.equal(await page.locator('[data-settings-nav="account"]').getAttribute('aria-current'), null);
    evidence.checks.navClick = { focused: 'v3-settings-plugins', ariaCurrent: 'plugins' };

    // ------------------------------------------------------------------
    // 3. Sidebar search filters nav + cards live; count/empty state; clear.
    // ------------------------------------------------------------------
    await page.locator('#v3-settings-search').fill('plugins');
    await page.waitForFunction(() => document.querySelector('[data-settings-section="appearance"]')?.hasAttribute('hidden') === true, null, { timeout: 10000 });
    const filtered = await page.evaluate(() => ({
      query: document.querySelector('#v3-settings-search')?.value || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
      canonicalTotal: document.querySelectorAll('[data-settings-section]').length,
      canonicalVisible: [...document.querySelectorAll('[data-settings-section]')].filter((el) => !el.hasAttribute('hidden')).length,
      pluginsHidden: document.querySelector('[data-settings-card="plugins"]')?.hasAttribute('hidden'),
      themesHidden: document.querySelector('[data-settings-card="themes"]')?.hasAttribute('hidden'),
      navPluginsHidden: document.querySelector('[data-settings-nav="plugins"]')?.hasAttribute('hidden'),
      navAccountHidden: document.querySelector('[data-settings-nav="account"]')?.hasAttribute('hidden'),
      navCount: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      canonicalStatus: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
    }));
    assert.equal(filtered.query, 'plugins', 'typed query remains in the sidebar field');
    assert.equal(filtered.searchFocused, true, 'search keeps focus while filtering');
    assert.equal(filtered.canonicalTotal, 15, 'cards are hidden, never removed');
    assert.equal(filtered.canonicalVisible, 0, 'no canonical card matches "plugins" by legacy keywords');
    assert.equal(filtered.pluginsHidden, false, 'the Plugins panel is visible');
    assert.equal(filtered.themesHidden, true, 'unrelated Themes panel is hidden');
    assert.equal(filtered.navPluginsHidden, false, 'matching nav item visible');
    assert.equal(filtered.navAccountHidden, true, 'non-matching nav item hidden');
    assert.match(filtered.navCount, /matching/, 'nav shows a match count');
    assert.match(filtered.canonicalStatus, /matching settings definition|sections/, 'content status is truthful for a panel match');

    // Existing query keeps its exact pinned status.
    await page.locator('#v3-settings-search').fill('sharing');
    await page.waitForFunction(() => (document.querySelector('#v3-settings-search-status')?.textContent || '').trim() === '1 of 16 sections', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-settings-card="sharing"]').getAttribute('hidden'), null);

    // Empty state (nav + content) and clearing restores everything.
    await page.locator('#v3-settings-search').fill('zzz-no-such-setting');
    await page.waitForSelector('[data-settings-nav-empty="1"]', { state: 'visible', timeout: 10000 });
    const emptyState = await page.evaluate(() => ({
      navEmpty: document.querySelector('[data-settings-nav-empty]')?.textContent?.trim() || '',
      contentStatus: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      visibleNav: [...document.querySelectorAll('[data-settings-nav]')].filter((b) => !b.hasAttribute('hidden')).length,
      navTotal: document.querySelectorAll('[data-settings-nav]').length,
    }));
    assert.match(emptyState.navEmpty, /No sections match/);
    assert.match(emptyState.contentStatus, /No settings match/);
    assert.equal(emptyState.visibleNav, 0);
    assert.equal(emptyState.navTotal, 20);
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('#v3-settings-search')?.value === '' && document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20, null, { timeout: 10000 });
    assert.equal(await page.locator('#v3-settings-search-status').innerText(), '', 'status is empty once cleared');
    evidence.checks.search = { typed: 'plugins', pluginsVisible: true, themesHidden: true, navAccountHidden: true, navCount: filtered.navCount, sharingStatus: '1 of 16 sections', emptyState, cleared: true };

    // ------------------------------------------------------------------
    // 4. Settings → Plugins: real enable/disable toggle with real API.
    // ------------------------------------------------------------------
    await page.locator('[data-settings-nav="plugins"]').click();
    await page.waitForSelector(`[data-settings-plugin="${PLUGIN_ID}"]`, { state: 'visible', timeout: 10000 });
    const pluginRowText = await page.locator(`[data-settings-plugin="${PLUGIN_ID}"]`).innerText();
    assert.ok(pluginRowText.includes(PLUGIN_NAME));
    assert.ok(pluginRowText.includes('project:read') && pluginRowText.includes('files:project-read'), 'declared permissions are shown');
    const toggle = page.locator(`[data-settings-plugin-toggle="${PLUGIN_ID}"]`);
    assert.equal(await toggle.getAttribute('role'), 'switch');
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    // The permission helper explains every declared capability.
    await page.locator(`[data-plugin-permission-helper="${PLUGIN_ID}"] summary`).click();
    const helperText = await page.locator(`[data-plugin-permission-helper="${PLUGIN_ID}"]`).innerText();
    assert.match(helperText, /Read project metadata/);
    assert.match(helperText, /Read files inside the active project/);

    // Cancel the explicit review dialog → no enable request, still disabled.
    page.once('dialog', async (dialog) => { evidence.checks.toggleDialogText = dialog.message(); await dialog.dismiss(); });
    await page.locator(`[data-settings-plugin-toggle="${PLUGIN_ID}"]`).click();
    await sleep(300);
    assert.equal(await page.locator(`[data-settings-plugin-toggle="${PLUGIN_ID}"]`).getAttribute('aria-checked'), 'false', 'cancelled review leaves the switch off');
    assert.equal((await page.evaluate(async (id) => (await fetch(`/api/v1/plugins/${id}`)).json(), PLUGIN_ID)).enabled, false, 'cancel sent no enable request');
    assert.match(evidence.checks.toggleDialogText, /project:read/);

    // Accept → real POST /enable with acknowledgePermissions, runtime flips to enabled.
    page.once('dialog', async (dialog) => { evidence.checks.toggleDialogText = dialog.message(); await dialog.accept(); });
    await page.locator(`[data-settings-plugin-toggle="${PLUGIN_ID}"]`).click();
    await page.waitForFunction((id) => document.querySelector(`[data-settings-plugin-toggle="${id}"]`)?.getAttribute('aria-checked') === 'true', PLUGIN_ID, { timeout: 15000 });
    let livePlugin = await page.evaluate(async (id) => (await fetch(`/api/v1/plugins/${id}`)).json(), PLUGIN_ID);
    assert.equal(livePlugin.enabled, true, 'the real runtime reports enabled');
    assert.equal(livePlugin.state, 'enabled');
    // The real plugin events include the enabled event with the acknowledged permissions.
    const events = await page.evaluate(async (id) => (await fetch(`/api/v1/plugins/${id}/events`)).json(), PLUGIN_ID);
    assert.ok((events.events || []).some((e) => e.type === 'enabled'), 'a real enabled lifecycle event was recorded');
    await shot('v65-settings-ux-desktop-plugins.png');

    // Disable → real /disable route.
    await page.locator(`[data-settings-plugin-toggle="${PLUGIN_ID}"]`).click();
    await page.waitForFunction((id) => document.querySelector(`[data-settings-plugin-toggle="${id}"]`)?.getAttribute('aria-checked') === 'false', PLUGIN_ID, { timeout: 15000 });
    livePlugin = await page.evaluate(async (id) => (await fetch(`/api/v1/plugins/${id}`)).json(), PLUGIN_ID);
    assert.equal(livePlugin.enabled, false, 'the real runtime reports disabled');
    evidence.checks.pluginsToggle = { enabledThenDisabled: true, dialogMentionsPermissions: true, runtimeEnabledAfterAccept: true, disabledAfterSecondClick: true, enabledEventRecorded: true };

    // ------------------------------------------------------------------
    // 5. Settings → System permissions: helper disclosure, disabled switch.
    // ------------------------------------------------------------------
    await page.locator('[data-settings-nav="system-permissions"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-system-permissions', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-system-permission]').count(), 5);
    const systemToggle = page.locator('[data-system-permission-toggle="screen-recording"]');
    assert.equal(await systemToggle.isDisabled(), true, 'unavailable OS permission switch is disabled');
    assert.equal(await systemToggle.getAttribute('aria-checked'), 'false');
    const permRow = page.locator('[data-system-permission="screen-recording"]');
    const permRowClosed = await permRow.innerText();
    assert.ok(permRowClosed.includes('Unknown — not verified'), 'status is honest, never a fake grant');
    assert.equal(await permRow.locator('details').evaluate((el) => el.open), false, 'helper starts collapsed');
    await permRow.locator('summary').click();
    assert.equal(await permRow.locator('details').evaluate((el) => el.open), true, 'helper disclosure opens');
    const permHelperText = await permRow.innerText();
    for (const text of ['What it is for', 'What the toggle enables', 'Risk & privacy', 'How to grant it', 'System Settings', 'Capture & consent']) {
      assert.ok(permHelperText.includes(text), `helper explains: ${text}`);
    }
    assert.ok((await page.locator('[data-system-permission="accessibility"]').innerText()).includes('Unsupported by this runtime'));
    assert.equal(await page.locator('[data-plugin-capability="project:read"]').count(), 1, 'capabilities come from installed manifests');
    assert.ok((await page.locator('[data-plugin-capability="project:read"]').innerText()).includes('Requested by:'));
    await page.locator('[data-system-permission="screen-recording"]').scrollIntoViewIfNeeded();
    await shot('v65-settings-ux-desktop-system-permissions.png');
    evidence.checks.systemPermissions = { rows: 5, toggleDisabled: true, helperDisclosureOpened: true, honestStatus: 'Unknown — not verified', capabilityDerived: 'project:read' };

    // ------------------------------------------------------------------
    // 6. Settings → Themes: preset + picker live CSS, persistence, reload, reset.
    // ------------------------------------------------------------------
    await page.locator('[data-settings-nav="themes"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-theme-card', null, { timeout: 10000 });
    const themeState = () => page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      let stored = null; try { stored = JSON.parse(localStorage.getItem('shall.v3.customTheme') || 'null'); } catch { /* ignore */ }
      const preview = document.querySelector('.settings-preview-primary');
      return {
        accent: cs.getPropertyValue('--accent').trim(), accentInk: cs.getPropertyValue('--accent-ink').trim(),
        hover: cs.getPropertyValue('--accent-hover').trim(), warm: cs.getPropertyValue('--warm').trim(),
        soft: cs.getPropertyValue('--accent-soft').trim(),
        custom: document.documentElement.dataset.customTheme || null,
        stored, contrastText: document.querySelector('#v3-theme-contrast')?.textContent || '',
        previewBg: preview ? getComputedStyle(preview).backgroundColor : '', previewColor: preview ? getComputedStyle(preview).color : '',
        theme: document.documentElement.dataset.theme || null,
        inputPrimary: document.querySelector('#v3-theme-primary')?.value || '', inputSecondary: document.querySelector('#v3-theme-secondary')?.value || '',
      };
    });

    await page.locator('[data-theme-preset="harbor"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.customTheme === 'on', null, { timeout: 10000 });
    let themed = await themeState();
    assert.deepEqual(themed.stored, { primary: '#1f4f78', secondary: '#e0a458' });
    assert.equal(themed.accent, '#1f4f78');
    assert.equal(themed.warm, '#e0a458');
    assert.ok(themed.accentInk === '#ffffff' || themed.accentInk === '#000000');
    assert.ok(contrastRatio(themed.accent, themed.accentInk) >= 4.5, 'auto ink reaches AA text contrast');
    assert.ok(themed.contrastText.includes('Primary ink') && themed.contrastText.includes('AA'));
    assert.equal(themed.previewBg, 'rgb(31, 79, 120)', 'preview uses the chosen primary colour');
    assert.equal(themed.previewColor, themed.accentInk === '#ffffff' ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)');

    // Live colour picker input (input[type=color]) → applies immediately.
    await page.locator('#v3-theme-primary').fill('#aa3300');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('shall.v3.customTheme') || 'null')?.primary === '#aa3300', null, { timeout: 10000 });
    themed = await themeState();
    assert.equal(themed.accent, '#aa3300', 'colour picker input applies the CSS variable live');
    assert.equal(themed.stored.primary, '#aa3300');
    assert.equal(themed.inputPrimary, '#aa3300');
    assert.ok(contrastRatio(themed.accent, themed.accentInk) >= 4.5);
    assert.equal(themed.previewBg, 'rgb(170, 51, 0)');
    const storedBeforeReload = themed.stored;
    await page.locator('#v3-theme-card').scrollIntoViewIfNeeded();
    await sleep(100);
    await shot('v65-settings-ux-desktop-themes.png');

    // Reload at the same Settings route → persisted per device and re-applied.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.dataset.customTheme === 'on', null, { timeout: 15000 });
    const afterReload = await themeState();
    assert.deepEqual(afterReload.stored, storedBeforeReload, 'custom palette survives reload');
    assert.equal(afterReload.accent, '#aa3300');
    assert.equal(afterReload.accentInk, themed.accentInk);
    assert.equal(afterReload.inputPrimary, '#aa3300', 'pickers show the stored colours after reload');
    assert.equal(await page.locator('[data-settings-nav="account"]').getAttribute('aria-current'), 'true', 'reload at view=settings re-renders Settings with the default current entry');

    // Theme switch to dark keeps the custom accent (derived soft tint may change).
    await page.locator('#v3-view [data-settings-section="appearance"] [data-theme-set="dark"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 10000 });
    const darkState = await themeState();
    assert.equal(darkState.accent, '#aa3300', 'custom accent survives the dark theme');
    assert.equal(darkState.theme, 'dark');
    assert.notEqual(darkState.soft, afterReload.soft, 'the soft tint is re-derived from the resolved theme surface');
    await page.locator('#v3-view [data-settings-section="appearance"] [data-theme-set="light"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 10000 });
    assert.equal((await themeState()).accent, '#aa3300');

    // Reset to theme defaults → no inline accent, storage cleared, theme back to default accent.
    await page.locator('#v3-theme-reset').click();
    await page.waitForFunction(() => localStorage.getItem('shall.v3.customTheme') === null, null, { timeout: 10000 });
    const resetState = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return { accent: cs.getPropertyValue('--accent').trim(), tokenAccent: cs.getPropertyValue('--shall-color-accent').trim(), custom: document.documentElement.dataset.customTheme || null, inline: document.documentElement.style.getPropertyValue('--accent'), stored: localStorage.getItem('shall.v3.customTheme') };
    });
    assert.equal(resetState.stored, null);
    assert.equal(resetState.custom, null);
    assert.equal(resetState.inline, '');
    // W761-F7: the Vanthor rebrand (d7ed0561) re-points the light default accent
    // to Obsidian (#141614); the reset still restores the theme's generated
    // --shall-color-accent token exactly (never the old warm #963d1e).
    assert.equal(resetState.tokenAccent, '#141614', 'Vanthor light brand accent token');
    assert.equal(resetState.accent, resetState.tokenAccent, 'light theme default accent restored to the current brand token');
    evidence.checks.theme = { preset: { primary: '#1f4f78', secondary: '#e0a458' }, pickerApplied: '#aa3300', ink: themed.accentInk, contrastMinimum: Number(contrastRatio(themed.accent, themed.accentInk).toFixed(2)), persistedReload: true, survivedDarkTheme: true, resetRestoredDefault: true };

    // Leave the harbor preset applied for the evidence screenshots.
    await page.locator('[data-theme-preset="harbor"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.customTheme === 'on', null, { timeout: 10000 });
    await scrollTop();
    await page.locator('[data-settings-nav="account"]').click();
    await scrollTop();
    await sleep(100);
    await shot('v65-settings-ux-desktop-themed.png');

    // ------------------------------------------------------------------
    // 7. Mobile 390×844: collapsed by default, toggle opens, no overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.dataset.customTheme === 'on', null, { timeout: 15000 });
    const mobileCollapsed = await page.evaluate(() => ({
      bodyHidden: document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === true,
      expanded: document.querySelector('#v3-settings-nav-toggle')?.getAttribute('aria-expanded'),
      toggleVisible: (() => { const t = document.querySelector('#v3-settings-nav-toggle'); if (!t) return false; const r = t.getBoundingClientRect(); return r.width > 0 && r.height > 0; })(),
      viewOverflow: (() => { const v = document.querySelector('#v3-view'); return v ? v.scrollWidth - v.clientWidth : 0; })(),
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    }));
    assert.equal(mobileCollapsed.bodyHidden, true, 'narrow viewport starts with the sidebar body collapsed');
    assert.equal(mobileCollapsed.expanded, 'false');
    assert.equal(mobileCollapsed.toggleVisible, true, 'the sections/search toggle is visible on mobile');
    assert.ok(mobileCollapsed.viewOverflow <= 1, `no #v3-view horizontal overflow (${mobileCollapsed.viewOverflow})`);
    assert.ok(mobileCollapsed.documentOverflow <= 1, `no document horizontal overflow (${mobileCollapsed.documentOverflow})`);
    assert.equal(mobileCollapsed.accent, '#1f4f78', 'custom theme still applied on mobile');
    await scrollTop();
    await shot('v65-settings-ux-mobile-collapsed.png');

    await page.locator('#v3-settings-nav-toggle').click();
    await page.waitForFunction(() => document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    assert.equal(await page.locator('#v3-settings-nav-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#v3-settings-search').isVisible(), true, 'search is reachable once the mobile nav is open');
    await shot('v65-settings-ux-mobile-nav-open.png');
    await page.locator('[data-settings-nav="plugins"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-plugins', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-settings-nav="plugins"]').getAttribute('aria-current'), 'true');
    const mobileOpenOverflow = await page.evaluate(() => { const v = document.querySelector('#v3-view'); return v ? v.scrollWidth - v.clientWidth : 0; });
    assert.ok(mobileOpenOverflow <= 1, 'mobile nav open + plugins panel does not overflow horizontally');
    evidence.checks.mobile = { viewport: '390×844', collapsedByDefault: true, toggleOpensSearchAndNav: true, navClickFocusesCard: true, noHorizontalOverflow: true };
    await page.setViewportSize({ width: 1440, height: 900 });

    // ------------------------------------------------------------------
    // 8. Console / page errors / server errors were checked by the tracker.
    // ------------------------------------------------------------------
    evidence.checks.noPageErrors = evidence.pageErrors.length === 0;
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    // Pre-existing baseline: the existing Settings updates refresh calls
    // GET /api/v1/updates/status, which answers 503 in a temp runtime that has
    // no update root configured. It is not caused by this feature and is
    // excluded from the zero-unexpected-error assertion (count recorded).
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedServer, [], 'no unexpected failed HTTP responses during the run');
    assert.deepEqual(unexpectedConsole, [], 'no unexpected browser console errors');
    assert.ok(evidence.consoleErrors.length <= baselineUpdates.length, 'the only console errors correspond to the baseline updates-status 503s');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests during the run');
    evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
    evidence.ok = true;
  } finally {
    writeEvidence();
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
