// V7 Remote Control UI — opt-in live Chromium E2E against an isolated temp runtime,
// its REAL /api/v1/remote-control routes and the gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_REMOTE_UI_E2E=1 \
//   SHALL_V7_REMOTE_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_REMOTE_UI_E2E_EVIDENCE=reports/evidence/v7-remote-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-remote-ui-live-e2e.test.js
//
// The proof uses the real /v3 shell, signed-in owner auth, temp in-memory
// SQLite + a fresh temp data dir + a dynamic loopback port. The owner UI
// creates a real pairing challenge, claims it through the bridged desktop
// route with the ephemeral manual code, confirms it while shrinking scopes,
// and the host service seeds one pending command plus one host-receipted
// command for the read-only commands list. Device revoke, travel readiness,
// audit and sweep then run through the real routes at 1440×900 and 390×844.
// The additive status.mobileTransport block (w243) is read by the card: it links
// to the public same-origin /remote/ page over loopback/LAN HTTP only. No TLS,
// relay, push, real-phone or off-LAN proof is claimed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_REMOTE_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_REMOTE_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_REMOTE_UI_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live V7 Remote Control UI E2E: set SHALL_V7_REMOTE_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w233remote.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w233-remote-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Remote Control Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w233-remote-owner', email: 'w233-remote-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w233-owner.png',
});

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

async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w233-remote-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w233-remote-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w233-remote-live-verified-identity' },
  });
}

async function apiFetch(page, path, method = 'GET', body = null) {
  return page.evaluate(async ({ path, method, body }) => {
    const init = { method, headers: {} };
    if (body !== null) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    let json = null;
    try { json = await res.json(); } catch { /* non-json */ }
    return { status: res.status, body: json };
  }, { path, method, body });
}

function utcHHMM(date) {
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

test('V7 Remote Control UI live E2E — real Chromium + temp runtime + loopback IdP + real /api/v1/remote-control routes', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w233-remote-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-remote-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    seams: {
      scheduleNow: 'injected clock (same clock as v7Now); autoStartScheduler is false',
      v7Now: 'injected clock so the pre-existing V7 cards read cleanly',
      v7HostResourceFacts: 'deterministic host facts so the pre-existing w220 V7 Controls card loads cleanly',
      v7HardwareJobs: 'one queued fixture job seam',
      v7HardwareLoadedModels: 'no loaded models seam',
      v7MissionTimezone: 'UTC',
    },
    checks: {}, screenshots: [], dialogs: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'Temp in-memory SQLite + a fresh temp data dir + loopback test IdP. The pairing, device, credential, command, audit and travel data are synthetic; no real owner data, paid provider, external tool or notification delivery is involved.',
      'The w243 phone transport is a same-origin /remote/ page over loopback/LAN HTTP only. No TLS, relay, push provider, Tailscale/WireGuard, public-internet exposure, real phone or off-LAN verification is included; the pairing and command data remain simulated through the owner-bridged claim route and Node host-service seeding.',
      'The UI never acknowledges or executes commands. The one host-receipted command is seeded in Node through the real remoteControl service acknowledgeCommand with a receipt; the UI only reads GET /commands.',
      'Travel readiness is read from the real evaluator over the safe runtime snapshot; it reports Untested. No off-LAN access, remote wake or offline emergency-stop delivery is claimed or tested.',
      'Only Chromium desktop 1440×900 and mobile 390×844 viewport emulation are covered; no pixel-diff baseline is asserted.',
      'Pre-existing baseline: Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in a temp runtime without an update root. Those known responses are counted and excluded from the zero-unexpected-error assertion; /api/v1/remote-control routes add none.',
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
  let createdId = ''; let manualCode = ''; let qrPayload = ''; let rawCredential = ''; let credentialId = ''; let deviceId = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-remote-ui-live-'));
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

    const clock = { now: Date.now() };
    const hostFacts = {
      cpuCount: 8, loadAverage1m: 1.2,
      totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
      memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
      thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
      power: { onAc: true, lowPowerMode: false }, battery: { present: false },
      host: { cpuModel: 'V7 Remote Control Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
    };
    const fixtureJobs = () => [{ id: 'w231-fixture-job', kind: 'build', state: 'queued' }];
    const fixtureModels = () => [];

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      scheduleNow: () => clock.now,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => hostFacts, v7HardwareJobs: fixtureJobs, v7HardwareLoadedModels: fixtureModels,
      v7HardwareProfile: 'balanced',
      v7WatchdogPolicy: { heartbeatTimeoutMs: 1000, noProgressTimeoutMs: 1000, baseBackoffMs: 20, backoffFactor: 2, maxBackoffMs: 100, maxRetriesPerRun: 2, globalRetryBudget: 4 },
      v7BudgetCurrency: 'USD', v7BudgetTimezone: 'UTC',
      v7MissionTimezone: 'UTC',
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });
    page.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('dialog', async (dialog) => {
      evidence.dialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.accept();
    });

    const shot = async (name) => {
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
      return name;
    };
    const scrollToTopOf = async (selector) => {
      await page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
        window.scrollTo(0, 0);
      }, selector);
      await sleep(120);
    };
    const localInputValue = async (ms) => page.evaluate((value) => {
      const d = new Date(value);
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }, ms);

    // ------------------------------------------------------------------
    // 1. Sign in through the real auth landing → gated loopback IdP.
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
    const authStatus = await apiFetch(page, '/api/v1/auth/status');
    assert.equal(authStatus.body.configured, true);
    assert.equal(authStatus.body.signedIn, true);
    evidence.checks.signIn = { signedIn: true, workspaceIdFromRoute: ws, testMode: Boolean(authStatus.body.testMode) };

    // ------------------------------------------------------------------
    // 2. Open Settings, find Remote Control through search + grouped nav,
    //    and read the real status/scopes sections.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-remote-control', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-remote-section="status"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    await page.locator('[data-settings-nav="account"]').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true', null, { timeout: 10000 });

    const initialNav = await page.evaluate(() => ({
      legacy: document.querySelectorAll('[data-settings-nav]').length,
      v7Controls: document.querySelectorAll('[data-v7-settings-nav="v7-controls"]').length,
      v7Data: document.querySelectorAll('[data-v7-data-nav="v7-data"]').length,
      v7Mission: document.querySelectorAll('[data-v7-mission-nav="v7-mission"]').length,
      schedules: document.querySelectorAll('[data-schedules-nav="schedules"]').length,
      remote: document.querySelectorAll('[data-remote-nav="remote-control"]').length,
      canonicalCards: document.querySelectorAll('[data-settings-section]').length,
      group: Boolean(document.querySelector('[data-remote-nav-group="remote-control"]')),
      ownerNote: document.querySelector('[data-remote-owner-note="1"]')?.textContent || '',
      scopeRows: document.querySelectorAll('[data-remote-scope]').length,
      transportNote: document.querySelector('[data-remote-transport-note="1"]')?.textContent || '',
    }));
    assert.equal(initialNav.legacy, 20, 'w202 20-entry sidebar intact');
    assert.equal(initialNav.v7Controls, 1, 'w220 Controls entry intact');
    assert.equal(initialNav.v7Data, 1, 'w224 Data entry intact');
    assert.equal(initialNav.v7Mission, 1, 'w227 Mission entry intact');
    assert.equal(initialNav.schedules, 1, 'Schedules entry intact');
    assert.equal(initialNav.remote, 1, 'one additive Remote Control nav entry');
    assert.equal(initialNav.canonicalCards, 15, '15 canonical cards intact');
    assert.equal(initialNav.group, true, 'Remote Control has its own labelled nav group');
    assert.match(initialNav.ownerNote, /Owner-only/);
    assert.equal(initialNav.scopeRows, 4, 'the four real grantable scopes rendered');
    assert.match(initialNav.transportNote, /additive mobileTransport/);
    assert.match(initialNav.transportNote, /not used for this card/);

    await page.locator('#v3-settings-search').fill('handshake');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="remote-control"]');
      const controls = document.querySelector('[data-settings-card="v7-controls"]');
      const nav = document.querySelector('[data-remote-nav="remote-control"]');
      return card && !card.hasAttribute('hidden') && controls?.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    const searchState = await page.evaluate(() => ({
      cardVisible: document.querySelector('[data-settings-card="remote-control"]')?.hasAttribute('hidden') === false,
      navVisible: document.querySelector('[data-remote-nav="remote-control"]')?.hasAttribute('hidden') === false,
      accountHidden: document.querySelector('[data-settings-nav="account"]')?.hasAttribute('hidden') === true,
      status: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      navStatus: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
    }));
    assert.match(searchState.status, /matching settings panel/, 'remote-only query status is truthful');
    assert.match(searchState.navStatus, /matching/);
    assert.equal(searchState.searchFocused, true, 'search field keeps focus');
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="remote-control"]')?.hasAttribute('hidden') === false && document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20, null, { timeout: 10000 });
    await page.locator('[data-remote-nav="remote-control"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-remote-control', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-remote-nav="remote-control"]').getAttribute('aria-current'), 'true');
    evidence.checks.searchAndNav = { ...initialNav, search: searchState, navClickFocusedRemote: true };

    const statusTruth = await apiFetch(page, '/api/v1/remote-control/status');
    assert.equal(statusTruth.status, 200);
    assert.equal(statusTruth.body.transport.mobileNetworkTransport, 'not_wired_in_this_slice');
    assert.equal(statusTruth.body.transport.ownerDesktopApi, 'wired');
    assert.equal(statusTruth.body.scopes.fullAdminGrantable, false);
    assert.equal(statusTruth.body.mobileTransport.state, 'wired_local_loopback_lan_http');
    assert.equal(statusTruth.body.mobileTransport.phonePage, '/remote/');
    assert.equal(statusTruth.body.mobileTransport.tls, false);
    assert.equal(statusTruth.body.mobileTransport.offLanVerified, false);
    const statusView = await page.evaluate(() => ({
      hostId: [...document.querySelectorAll('[data-remote-section="status"] code')].map((el) => el.textContent.trim())[0] || '',
      text: document.querySelector('[data-remote-section="status"]')?.textContent || '',
      fullAdmin: document.querySelector('[data-remote-section="scopes"]')?.textContent || '',
      phoneSection: document.querySelector('[data-remote-section="phone-transport"]')?.textContent || '',
      phoneReported: document.querySelector('[data-remote-mobile-transport]')?.getAttribute('data-remote-mobile-transport-reported') || '',
      phoneAvailable: document.querySelector('[data-remote-mobile-transport]')?.getAttribute('data-remote-mobile-transport-available') || '',
      phoneState: document.querySelector('[data-remote-mobile-transport]')?.getAttribute('data-remote-mobile-transport-state') || '',
      phoneLinkHref: document.querySelector('[data-remote-phone-link]')?.getAttribute('href') || '',
      phoneLinkTarget: document.querySelector('[data-remote-phone-link]')?.getAttribute('target') || '',
      phoneLinkRel: document.querySelector('[data-remote-phone-link]')?.getAttribute('rel') || '',
      phoneLinkVisible: (() => {
        const link = document.querySelector('[data-remote-phone-link]');
        if (!link) return false;
        const rect = link.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })(),
      limitations: document.querySelector('[data-remote-mobile-limitations="1"]')?.textContent || '',
    }));
    assert.equal(statusView.phoneReported, 'true', 'the additive mobileTransport block is rendered');
    assert.equal(statusView.phoneAvailable, 'true', 'availability comes from the real status.');
    assert.equal(statusView.phoneState, statusTruth.body.mobileTransport.state, 'the real mobileTransport.state is shown');
    assert.ok(statusView.phoneSection.includes('wired_local_loopback_lan_http'));
    assert.equal(statusView.phoneLinkHref, '/remote/', 'link points at the same-origin /remote/ page');
    assert.equal(statusView.phoneLinkTarget, '_blank');
    assert.match(statusView.phoneLinkRel, /noopener/);
    assert.equal(statusView.phoneLinkVisible, true, 'the phone page link is visible');
    assert.match(statusView.limitations, /HTTPS is required for the service worker and an installable PWA/);
    assert.match(statusView.limitations, /Local loopback\/LAN HTTP only — not off-LAN verified/);
    assert.match(statusView.limitations, /real phone or off-LAN access has not been verified/);
    assert.equal(statusView.text.includes('Mobile transport not included'), false, 'stale transport copy is gone');
    assert.equal(statusView.text.includes('not_wired_in_this_slice'), false, 'legacy slice value is not shown as current truth');
    assert.match(statusView.fullAdmin, /Full Admin is never grantable \(confirmed false\)/);
    const phoneProbe = await page.evaluate(async () => {
      const res = await fetch('/remote/', { credentials: 'omit' });
      const text = await res.text();
      return {
        status: res.status,
        hasTitle: text.includes('<title>Vanthor Remote — paired device</title>'),
        hasPairForm: text.includes('id="pair-form"'),
      };
    });
    assert.equal(phoneProbe.status, 200, 'the linked /remote/ page is really served same-origin');
    assert.equal(phoneProbe.hasTitle, true);
    assert.equal(phoneProbe.hasPairForm, true);
    await scrollToTopOf('#v3-settings-remote-control');
    await sleep(120);
    await shot('v7-remote-ui-desktop.png');
    evidence.checks.initialStatus = {
      ...statusView, hostId: statusTruth.body.hostId, transport: statusTruth.body.transport,
      mobileTransport: statusTruth.body.mobileTransport, phoneProbe,
    };

    // ------------------------------------------------------------------
    // 3. Create a real pairing challenge: ephemeral QR payload/manual code,
    //    expiry, copy-to-clipboard; the code must not be retrievable again.
    // ------------------------------------------------------------------
    await page.locator('#v3-remote-pair-label').fill('W233 live owner phone');
    assert.equal(await page.locator('[data-remote-pairing-scope="view"]').isChecked(), true, 'view is the default requested scope');
    await page.locator('[data-remote-pairing-scope="submit_prompts"]').check();
    await page.locator('[data-remote-pairing-scope="approve_scoped"]').check();
    await page.locator('[data-remote-pairing-scope="emergency_stop"]').check();
    const [createPairRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/remote-control/pairings` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-remote-pairing-create]').click(),
    ]);
    assert.equal(createPairRes.status(), 201);
    const createPairReq = createPairRes.request().postDataJSON();
    assert.deepEqual(createPairReq, { scopes: ['view', 'submit_prompts', 'approve_scoped', 'emergency_stop'], label: 'W233 live owner phone' }, 'create sends only scopes + label');
    const createdPairing = (await createPairRes.json()).pairing;
    createdId = createdPairing.pairingId;
    manualCode = createdPairing.manualCode;
    qrPayload = createdPairing.qrPayload;
    assert.match(createdId, /^pair_/);
    assert.ok(manualCode && qrPayload.startsWith('shall-remote://pair?'));
    assert.ok(Date.parse(createdPairing.expiresAt) > Date.now());
    await page.waitForSelector('[data-remote-challenge="1"][data-remote-challenge-status="active"]', { state: 'attached', timeout: 20000 });
    await page.waitForSelector(`[data-remote-pairing="${createdId}"]`, { state: 'attached', timeout: 20000 });
    const challengeView = await page.evaluate(() => ({
      code: document.querySelector('[data-remote-challenge-code="1"]')?.textContent?.trim() || '',
      qr: document.querySelector('[data-remote-challenge-qr="1"]')?.textContent?.trim() || '',
      text: document.querySelector('[data-remote-challenge="1"]')?.textContent || '',
    }));
    assert.equal(challengeView.code, manualCode, 'manual code shown once exactly as returned');
    assert.equal(challengeView.qr, qrPayload, 'QR payload text shown once exactly as returned');
    assert.match(challengeView.text, /shown once/i);
    assert.ok(challengeView.text.includes(createdPairing.expiresAt), 'expiry shown');
    await scrollToTopOf('[data-remote-challenge="1"]');
    await sleep(120);
    await shot('v7-remote-ui-desktop-challenge.png');

    await page.locator('[data-remote-copy="manual"]').click();
    await sleep(120);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), manualCode, 'copy manual code writes the ephemeral code to the clipboard');
    await page.locator('[data-remote-copy="qr"]').click();
    await sleep(120);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), qrPayload, 'copy QR payload writes the ephemeral payload to the clipboard');
    assert.equal(await page.locator('[data-remote-copy="manual"]').count(), 1);
    evidence.checks.challenge = { createdId, expiresAt: createdPairing.expiresAt, manualCodeCopied: true, qrPayloadCopied: true, challengeText: challengeView.text.slice(0, 400) };

    // ------------------------------------------------------------------
    // 4. Bridged desktop claim with the manual code + matched device details.
    // ------------------------------------------------------------------
    await page.locator(`[data-remote-pairing="${createdId}"] [data-remote-pairing-prefill]`).click();
    await page.waitForFunction((id) => document.querySelector('#v3-remote-claim-pairing')?.value === id, createdId, { timeout: 10000 });
    await page.locator('#v3-remote-claim-device-name').fill('W233 live phone');
    await page.locator('#v3-remote-claim-platform').fill('ios');
    await page.locator('#v3-remote-claim-proof').fill(manualCode);
    const [claimRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/remote-control/pairings/${createdId}/claim` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-remote-claim]').click(),
    ]);
    assert.equal(claimRes.status(), 200);
    const claimReq = claimRes.request().postDataJSON();
    assert.deepEqual(claimReq, { manualCode, device: { name: 'W233 live phone', platform: 'ios' } }, 'claim sends proof + device only');
    assert.equal(Object.prototype.hasOwnProperty.call(claimReq, 'identity'), false, 'claim sends no client identity');
    assert.equal(Object.prototype.hasOwnProperty.call(claimReq, 'actorId'), false, 'claim sends no actor');
    const claimed = (await claimRes.json()).claim;
    await page.waitForSelector(`[data-remote-pairing-detail="${createdId}"] [data-remote-confirm="1"]`, { state: 'attached', timeout: 20000 });
    const detailView = await page.evaluate((id) => {
      const panel = document.querySelector(`[data-remote-pairing-detail="${id}"]`);
      return {
        text: panel?.textContent || '',
        scopes: [...(panel?.querySelectorAll('[data-remote-confirm-scope]') || [])].map((el) => el.getAttribute('data-remote-confirm-scope')),
        proofCleared: document.querySelector('#v3-remote-claim-proof')?.value === '',
      };
    }, createdId);
    assert.ok(detailView.text.includes(claimed.identity.subject), 'identity subject echo is shown');
    assert.ok(detailView.text.includes(claimed.deviceFingerprint), 'claimed device fingerprint echo is shown');
    assert.deepEqual(detailView.scopes.sort(), ['approve_scoped', 'emergency_stop', 'submit_prompts', 'view'], 'confirm shows the requested scopes');
    assert.equal(detailView.proofCleared, true, 'single-use manual code is cleared from the claim form after claim');
    await scrollToTopOf(`[data-remote-pairing-detail="${createdId}"]`);
    await sleep(120);
    await shot('v7-remote-ui-desktop-claim-detail.png');
    evidence.checks.claim = { status: claimRes.status(), request: { manualCode: '[redacted ephemeral challenge code]', device: claimReq.device }, identitySubject: claimed.identity.subject, deviceFingerprint: claimed.deviceFingerprint, proofCleared: detailView.proofCleared };

    // ------------------------------------------------------------------
    // 5. Confirm while shrinking scopes (drop approve_scoped; keep view, submit_prompts, emergency_stop): the raw
    //    one-time device credential must never appear in the DOM or storage.
    // ------------------------------------------------------------------
    await page.locator('[data-remote-confirm-scope="approve_scoped"]').uncheck();
    const [confirmRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/remote-control/pairings/${createdId}/confirm` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-remote-confirm]').click(),
    ]);
    assert.equal(confirmRes.status(), 200);
    const confirmReq = confirmRes.request().postDataJSON();
    assert.deepEqual(confirmReq, {
      deviceFingerprint: claimed.deviceFingerprint,
      identitySubject: claimed.identity.subject,
      scopes: ['view', 'submit_prompts', 'emergency_stop'],
    }, 'confirm echoes the claimed identity/fingerprint and shrinks scopes; no label or credential is sent');
    assert.equal(Object.prototype.hasOwnProperty.call(confirmReq, 'credential'), false);
    const confirmed = (await confirmRes.json()).pairing;
    rawCredential = confirmed.credential;
    credentialId = confirmed.credentialId;
    deviceId = confirmed.deviceId;
    assert.ok(rawCredential, 'the real confirm response carries a one-time credential');
    assert.ok(credentialId && deviceId);
    await page.waitForSelector(`[data-remote-credential="${credentialId}"]`, { state: 'attached', timeout: 20000 });
    await page.waitForFunction((id) => !document.querySelector(`[data-remote-pairing-detail="${id}"]`) && !document.querySelector('[data-remote-challenge="1"]'), createdId, { timeout: 10000 });
    const afterConfirm = await page.evaluate(({ raw, credId }) => {
      const storage = [];
      for (let i = 0; i < localStorage.length; i += 1) storage.push(localStorage.getItem(localStorage.key(i)) || '');
      for (let i = 0; i < sessionStorage.length; i += 1) storage.push(sessionStorage.getItem(sessionStorage.key(i)) || '');
      return {
        rawInDom: (document.body.textContent || '').includes(raw) || document.documentElement.innerHTML.includes(raw),
        rawInStorage: storage.some((value) => value.includes(raw)),
        notice: document.querySelector('[data-remote-action-notice="1"]')?.textContent?.trim() || '',
        credentialRow: Boolean(document.querySelector(`[data-remote-credential="${credId}"]`)),
        state: document.querySelector(`[data-remote-credential="${credId}"]`)?.getAttribute('data-remote-device-state') || '',
      };
    }, { raw: rawCredential, credId: credentialId });
    assert.equal(afterConfirm.rawInDom, false, 'raw one-time device credential never reaches the DOM');
    assert.equal(afterConfirm.rawInStorage, false, 'raw one-time device credential never reaches local/session storage');
    assert.match(afterConfirm.notice, /intentionally not displayed or stored/, 'notice states the credential was not displayed');
    assert.equal(afterConfirm.credentialRow, true, 'new credential view rendered from the real device GET');
    assert.equal(afterConfirm.state, 'active');
    const devicesAfterConfirm = await apiFetch(page, '/api/v1/remote-control/devices');
    assert.equal(devicesAfterConfirm.status, 200);
    const confirmedDeviceTruth = devicesAfterConfirm.body.devices.find((d) => d.credentialId === credentialId);
    assert.ok(confirmedDeviceTruth, 'confirmed credential exists in the real devices list');
    assert.equal(confirmedDeviceTruth.state, 'active');
    assert.deepEqual([...confirmedDeviceTruth.scopes].sort(), ['emergency_stop', 'submit_prompts', 'view']);
    assert.equal(confirmedDeviceTruth.fullAdminGranted, false);
    evidence.checks.confirm = { status: confirmRes.status(), request: confirmReq, credentialId, deviceId, rawInDom: afterConfirm.rawInDom, rawInStorage: afterConfirm.rawInStorage, notice: afterConfirm.notice, scopes: confirmedDeviceTruth.scopes };

    // ------------------------------------------------------------------
    // 6. Host-side command statuses (one still pending, one host-receipted);
    //    the UI is read-only: no acknowledgement / execution controls.
    // ------------------------------------------------------------------
    const svc = runtime.v7RemoteRuntime.service;
    const connection = svc.connect({ credential: rawCredential });
    const pendingCommand = svc.submitCommand({
      connectionId: connection.connectionId, clientCommandId: 'w233-live-pending', kind: 'submit_prompt',
      payload: { prompt: 'W233 synthetic pending prompt (not executed)' },
    });
    const settledCommand = svc.submitCommand({
      connectionId: connection.connectionId, clientCommandId: 'w233-live-executed', kind: 'submit_prompt',
      payload: { prompt: 'W233 synthetic host-receipted prompt' },
    });
    const acknowledged = svc.acknowledgeCommand({
      deviceId: settledCommand.deviceId, clientCommandId: settledCommand.clientCommandId,
      outcome: 'executed', receipt: { receiptId: 'w233-receipt-1', source: 'host-live-e2e' },
    });
    assert.equal(pendingCommand.executed, false);
    assert.equal(acknowledged.executed, true);
    const [refreshRes] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/v1/remote-control/commands') && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator('#v3-settings-remote-body .v7-toolbar [data-remote-refresh]').click(),
    ]);
    assert.equal(refreshRes.status(), 200);
    await page.waitForSelector('[data-remote-command="w233-live-pending"]', { state: 'attached', timeout: 20000 });
    await page.waitForSelector('[data-remote-command="w233-live-executed"]', { state: 'attached', timeout: 20000 });
    const commandsView = await page.evaluate(() => ({
      pendingExecuted: document.querySelector('[data-remote-command="w233-live-pending"]')?.getAttribute('data-remote-command-executed'),
      executedFlag: document.querySelector('[data-remote-command="w233-live-executed"]')?.getAttribute('data-remote-command-executed'),
      pendingText: document.querySelector('[data-remote-command="w233-live-pending"]')?.textContent || '',
      executedText: document.querySelector('[data-remote-command="w233-live-executed"]')?.textContent || '',
      buttonsInRows: document.querySelectorAll('[data-remote-command] button').length,
      ackControls: document.querySelectorAll('[data-remote-command-ack], [data-remote-ack]').length,
      sectionText: document.querySelector('[data-remote-section="commands"]')?.textContent || '',
    }));
    assert.equal(commandsView.pendingExecuted, 'false');
    assert.equal(commandsView.executedFlag, 'true');
    assert.match(commandsView.pendingText, /not executed/);
    assert.match(commandsView.executedText, /host receipt: executed/);
    assert.ok(commandsView.executedText.includes('w233-receipt-1'));
    assert.equal(commandsView.buttonsInRows, 0, 'no per-command acknowledgement/execution buttons');
    assert.equal(commandsView.ackControls, 0, 'no acknowledgement controls anywhere');
    assert.match(commandsView.sectionText, /read only/i);
    const commandsTruth = await apiFetch(page, '/api/v1/remote-control/commands');
    assert.equal(commandsTruth.status, 200);
    assert.ok(commandsTruth.body.commands.some((c) => c.clientCommandId === 'w233-live-pending' && c.executed === false));
    assert.ok(commandsTruth.body.commands.some((c) => c.clientCommandId === 'w233-live-executed' && c.executed === true));
    evidence.checks.commands = { pendingExecuted: commandsView.pendingExecuted, executedFlag: commandsView.executedFlag, buttonsInRows: commandsView.buttonsInRows, ackControls: commandsView.ackControls, count: commandsTruth.body.commands.length };
    await scrollToTopOf('[data-remote-section="commands"]');
    await sleep(120);
    await shot('v7-remote-ui-desktop-commands.png');

    // ------------------------------------------------------------------
    // 7. Travel readiness (explicit Untested, no remote wake), audit and sweep.
    // ------------------------------------------------------------------
    const travelTruth = await apiFetch(page, '/api/v1/remote-control/travel-readiness');
    assert.equal(travelTruth.status, 200);
    assert.equal(travelTruth.body.report.overall.status, 'Untested');
    assert.equal(travelTruth.body.report.guarantees.remoteWakeSupported, false);
    assert.equal(travelTruth.body.report.guarantees.offlineEmergencyStopGuaranteed, false);
    assert.equal(travelTruth.body.honesty.remoteWakeSupported, false);
    assert.equal(travelTruth.body.honesty.offlineEmergencyStopGuaranteed, false);
    assert.equal(travelTruth.body.honesty.offLanVerified, false);
    const travelView = await page.evaluate(() => ({
      status: document.querySelector('[data-remote-travel-status]')?.textContent?.trim() || '',
      text: document.querySelector('[data-remote-section="travel"]')?.textContent || '',
      checks: [...document.querySelectorAll('[data-remote-travel-check]')].map((el) => ({ key: el.getAttribute('data-remote-travel-check'), status: el.getAttribute('data-remote-travel-check-status') })),
      limitations: document.querySelectorAll('[data-remote-travel-limitations] .v7-event').length,
    }));
    assert.equal(travelView.status, 'Untested');
    assert.match(travelView.text, /Remote wake: not supported/);
    assert.match(travelView.text, /Offline emergency-stop delivery: not guaranteed/);
    assert.match(travelView.text, /Off-LAN verification: not verified/);
    assert.equal(travelView.checks.length, 6, 'six real travel readiness checks');
    assert.ok(travelView.checks.filter((check) => check.status === 'Ready').every((check) => ['runtime', 'pairedDevices'].includes(check.key)), 'only the observed runtime + eligible paired device may be Ready; power/sleep/connectivity/keep-awake remain Untested');
    assert.ok(travelView.checks.find((check) => check.key === 'connectivity')?.status === 'Untested');
    assert.ok(travelView.limitations > 0, 'honest limitations list rendered');
    await scrollToTopOf('[data-remote-section="travel"]');
    await sleep(120);
    await shot('v7-remote-ui-desktop-travel.png');

    const [travelRefreshRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/remote-control/travel-readiness` && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator('[data-remote-section="travel"] [data-remote-refresh]').click(),
    ]);
    assert.equal(travelRefreshRes.status(), 200);
    await page.waitForFunction(() => document.querySelector('[data-remote-travel-status]')?.textContent?.trim() === 'Untested', null, { timeout: 20000 });

    const auditView = await page.evaluate(() => ({
      actions: [...document.querySelectorAll('[data-remote-audit]')].map((el) => el.getAttribute('data-remote-audit')),
      count: document.querySelectorAll('[data-remote-audit-list] [data-remote-audit]').length,
      text: document.querySelector('[data-remote-section="audit"]')?.textContent || '',
    }));
    for (const action of ['pairing_created', 'pairing_claimed', 'pairing_confirmed', 'command_accepted', 'command_settled']) {
      assert.ok(auditView.actions.includes(action), `audit UI shows ${action}`);
    }
    await scrollToTopOf('[data-remote-section="audit"]');
    await sleep(120);
    await shot('v7-remote-ui-desktop-audit.png');

    const [sweepRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/remote-control/sweep` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-remote-sweep]').click(),
    ]);
    assert.equal(sweepRes.status(), 200);
    assert.deepEqual(sweepRes.request().postDataJSON(), {});
    const sweepBody = await sweepRes.json();
    assert.equal(typeof sweepBody.sweep.expiredPairings, 'number');
    assert.equal(typeof sweepBody.sweep.expiredCredentials, 'number');
    await page.waitForFunction(() => (document.querySelector('[data-remote-action-notice="1"]')?.textContent || '').includes('Sweep complete'), null, { timeout: 20000 });
    evidence.checks.travelAuditSweep = { travelStatus: travelView.status, travelChecks: travelView.checks, limitations: travelView.limitations, auditCount: auditView.count, auditActions: auditView.actions, sweep: sweepBody.sweep };

    // ------------------------------------------------------------------
    // 8. Device revoke: native confirm names the device, exact empty body,
    //    real re-read reflects the revoked state and removes revoke controls.
    // ------------------------------------------------------------------
    const [revokeRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/remote-control/devices/${deviceId}/revoke` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator(`[data-remote-device-revoke="${deviceId}"]`).click(),
    ]);
    assert.equal(revokeRes.status(), 200);
    assert.deepEqual(revokeRes.request().postDataJSON(), {}, 'device revoke sends only the required empty body');
    await page.waitForFunction((id) => document.querySelector(`[data-remote-device="${id}"]`)?.getAttribute('data-remote-device-state') === 'revoked', deviceId, { timeout: 20000 });
    const devicesAfterRevoke = await apiFetch(page, '/api/v1/remote-control/devices');
    assert.equal(devicesAfterRevoke.status, 200);
    const revokedTruth = devicesAfterRevoke.body.devices.find((d) => d.credentialId === credentialId);
    assert.equal(revokedTruth.state, 'revoked');
    assert.ok(revokedTruth.revokedAt);
    const revokeView = await page.evaluate(({ devId, credId }) => ({
      state: document.querySelector(`[data-remote-device="${devId}"]`)?.getAttribute('data-remote-device-state') || '',
      deviceButton: Boolean(document.querySelector(`[data-remote-device-revoke="${devId}"]`)),
      credentialButton: Boolean(document.querySelector(`[data-remote-credential-revoke="${credId}"]`)),
      text: document.querySelector(`[data-remote-device="${devId}"]`)?.textContent || '',
    }), { devId: deviceId, credId: credentialId });
    assert.equal(revokeView.state, 'revoked');
    assert.equal(revokeView.deviceButton, false, 'revoked device exposes no revoke button');
    assert.equal(revokeView.credentialButton, false, 'revoked credential exposes no revoke button');
    assert.ok(evidence.dialogs.some((dialog) => dialog.type === 'confirm' && dialog.message.includes(deviceId)), 'native confirm named the device id');
    evidence.checks.deviceRevoke = { status: revokeRes.status(), state: revokeView.state, deviceButton: revokeView.deviceButton, credentialButton: revokeView.credentialButton, revokedAt: revokedTruth.revokedAt };
    await scrollToTopOf('[data-remote-section="devices"]');
    await sleep(120);
    await shot('v7-remote-ui-desktop-devices-revoked.png');

    // ------------------------------------------------------------------
    // 9. Mobile 390×844: collapsed nav, remote nav focus, no overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-remote-section="status"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    const mobileCollapsed = await page.evaluate(() => ({
      bodyHidden: document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === true,
      expanded: document.querySelector('#v3-settings-nav-toggle')?.getAttribute('aria-expanded'),
      toggleVisible: (() => { const toggle = document.querySelector('#v3-settings-nav-toggle'); if (!toggle) return false; const rect = toggle.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; })(),
      viewOverflow: (() => { const view = document.querySelector('#v3-view'); return view ? view.scrollWidth - view.clientWidth : 0; })(),
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.equal(mobileCollapsed.bodyHidden, true, 'mobile Settings nav starts collapsed');
    assert.equal(mobileCollapsed.toggleVisible, true);
    assert.ok(mobileCollapsed.viewOverflow <= 1, `no mobile #v3-view overflow (${mobileCollapsed.viewOverflow})`);
    assert.ok(mobileCollapsed.documentOverflow <= 1, `no mobile document overflow (${mobileCollapsed.documentOverflow})`);
    await page.locator('#v3-settings-nav-toggle').click();
    await page.waitForFunction(() => document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    assert.equal(await page.locator('[data-remote-nav="remote-control"]').isVisible(), true, 'Remote Control entry reachable in mobile nav');
    await page.locator('[data-remote-nav="remote-control"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-remote-control', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-remote-nav="remote-control"]').getAttribute('aria-current'), 'true');
    await scrollToTopOf('#v3-settings-remote-control');
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const card = document.querySelector('#v3-settings-remote-control');
      const codes = [...document.querySelectorAll('#v3-settings-remote-control code')];
      const btnHeights = [...document.querySelectorAll('#v3-settings-remote-control button')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.getBoundingClientRect().height);
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: card?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
        widestCodeOverflow: codes.reduce((max, el) => Math.max(max, el.scrollWidth - el.clientWidth), 0),
        minButtonHeight: btnHeights.length ? Math.min(...btnHeights) : 0,
      };
    });
    assert.ok(mobileOverflow.view <= 1, `no mobile overflow with Remote Control card focused (${mobileOverflow.view})`);
    assert.ok(mobileOverflow.document <= 1, `no mobile document overflow (${mobileOverflow.document})`);
    assert.ok(mobileOverflow.cardWidth <= mobileOverflow.viewportWidth, 'Remote Control card fits the phone viewport');
    assert.ok(mobileOverflow.widestCodeOverflow <= 1, `long ids/codes wrap on mobile (${mobileOverflow.widestCodeOverflow})`);
    await sleep(120);
    await shot('v7-remote-ui-mobile.png');
    await scrollToTopOf('[data-remote-section="pairing-create"]');
    const mobileFormOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        formWidth: document.querySelector('[data-remote-pairing-form="1"]')?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
      };
    });
    assert.ok(mobileFormOverflow.view <= 1, `no mobile overflow over the pairing form (${mobileFormOverflow.view})`);
    assert.ok(mobileFormOverflow.document <= 1, `no mobile document overflow over the form (${mobileFormOverflow.document})`);
    assert.ok(mobileFormOverflow.formWidth <= mobileFormOverflow.viewportWidth, 'pairing form fits the phone viewport');
    await sleep(120);
    await shot('v7-remote-ui-mobile-form.png');
    const mobileContent = await page.evaluate(({ raw, devId }) => ({
      travelStatus: document.querySelector('[data-remote-travel-status]')?.textContent?.trim() || '',
      revokedRow: document.querySelector(`[data-remote-device="${devId}"]`)?.getAttribute('data-remote-device-state') || '',
      rawInDom: (document.body.textContent || '').includes(raw) || document.documentElement.innerHTML.includes(raw),
      phoneLinkHref: document.querySelector('[data-remote-phone-link]')?.getAttribute('href') || '',
      phoneState: document.querySelector('[data-remote-mobile-transport]')?.getAttribute('data-remote-mobile-transport-state') || '',
    }), { raw: rawCredential, devId: deviceId });
    assert.equal(mobileContent.travelStatus, 'Needs attention', 'after the only paired device is revoked, travel readiness honestly reports Needs attention (no eligible active paired device)');
    assert.equal(mobileContent.rawInDom, false, 'raw one-time device credential still absent from the mobile DOM');
    assert.equal(mobileContent.phoneLinkHref, '/remote/', 'the phone link is present at 390×844');
    assert.equal(mobileContent.phoneState, 'wired_local_loopback_lan_http', 'the additive transport state is present at 390×844');
    evidence.checks.mobile = {
      viewport: '390×844', collapsedByDefault: true, toggleOpened: true, navClickFocusedRemote: true,
      overflow: mobileOverflow, formOverflow: mobileFormOverflow, minButtonHeight: mobileOverflow.minButtonHeight,
      phoneLinkHref: mobileContent.phoneLinkHref, phoneState: mobileContent.phoneState,
    };

    // ------------------------------------------------------------------
    // 10. Error / console audit (only the pre-existing updates-status 503).
    // ------------------------------------------------------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer)}`);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
    assert.ok(evidence.consoleErrors.length <= baselineUpdates.length, 'console errors only map to the baseline updates 503s');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
    evidence.checks.noPageErrors = true;
    evidence.dialogs = evidence.dialogs.filter((dialog) => dialog.type === 'confirm');
    evidence.checks.confirmDialogs = evidence.dialogs.length;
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
