// V7 Controls — opt-in live Chromium E2E against an isolated temp runtime,
// its REAL owner-only w215 routes and the gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_CONTROLS_UI_E2E=1 \
//   SHALL_V7_CONTROLS_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_CONTROLS_UI_E2E_EVIDENCE=reports/evidence/v7-controls-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-controls-live-e2e.test.js
//
// The proof uses the real /v3 shell, signed-in owner auth, temp in-memory
// SQLite, a fresh temp data dir and a dynamic loopback port. C2 host facts,
// jobs and model-residency seams are deterministic fixtures; budget ledger,
// hardware profile persistence and watchdog state all run through the real
// createApp/createV7Runtime routes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_CONTROLS_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_CONTROLS_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_CONTROLS_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 Controls E2E: set SHALL_V7_CONTROLS_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w220v7ui.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w220-v7-controls-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Controls Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w220-v7-controls-owner', email: 'w220-v7-controls-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w220-owner.png',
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
      verifiedAt: new Date().toISOString(), method: 'w220-v7-controls-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w220-v7-controls-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w220-v7-controls-live-verified-identity' },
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

test('V7 Controls live E2E — real Chromium + temp runtime + loopback IdP + real w215 routes', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w220-v7-controls-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-controls-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    seams: {
      v7HostResourceFacts: 'deterministic complete fact-shaped CPU/memory/swap/thermal/disk/power/battery fixture; GPU omitted → unavailable',
      v7HardwareJobs: 'one queued fixture job seam',
      v7HardwareLoadedModels: 'one idle managed fixture model seam',
      v7WatchdogPolicy: 'fast test timeouts: noProgressTimeoutMs=1000, heartbeatTimeoutMs=1000',
      v7HardwareProfile: 'balanced (switched to eco through the real UI POST)',
    },
    checks: {}, screenshots: [], dialogs: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'C2 host facts/jobs/loaded-model seams are deterministic fixtures; no real host probe, model release or OS thermal/power control is performed. GPU is omitted and shown as unavailable.',
      'Watchdog and hardware actions are advisory: the test calls only observation/profile/limit routes. No auto retry, kill, reassign, model unload or scheduler enforcement is triggered or claimed.',
      'No provider billing, paid API, vendor network or real Keychain is used; the temp in-memory runtime only receives fixture budget reservations.',
      'Pre-existing baseline: Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in a temp runtime without an update root. Those known responses are counted and excluded from the zero-unexpected-error assertion; V7 routes add none.',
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-controls-ui-live-'));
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
      memoryPressure: { level: 'normal' },
      swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
      thermal: 'nominal',
      diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
      power: { onAc: true, lowPowerMode: false },
      battery: { present: false },
      host: { cpuModel: 'V7 Controls Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
    };
    const fixtureJobs = () => [{ id: 'fixture-queued-build', kind: 'build', state: 'queued' }];
    const fixtureModels = () => [{
      id: 'fixture-local-model', owner: 'shall', managed: true, idle: true, busy: false,
      pinned: false, state: 'loaded', bytes: 1024 ** 3,
    }];

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => hostFacts,
      v7HardwareJobs: fixtureJobs,
      v7HardwareLoadedModels: fixtureModels,
      v7HardwareProfile: 'balanced',
      v7WatchdogPolicy: {
        heartbeatTimeoutMs: 1000, noProgressTimeoutMs: 1000,
        baseBackoffMs: 20, backoffFactor: 2, maxBackoffMs: 100,
        maxRetriesPerRun: 2, globalRetryBudget: 4,
      },
      v7BudgetCurrency: 'USD', v7BudgetTimezone: 'UTC',
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
    // The shell scrolls inside #v3-view, which can have CSS smooth scrolling.
    // Use an instant programmatic scrollTop so the screenshot is not taken
    // mid-animation (and never capture an element clipped by its scroll box).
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
    const scrollCardToTop = () => scrollToTopOf('#v3-settings-v7-controls');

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
    const authStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/status')).json());
    assert.equal(authStatus.configured, true);
    assert.equal(authStatus.signedIn, true);
    evidence.checks.signIn = { signedIn: true, workspaceIdFromRoute: ws, testMode: Boolean(authStatus.testMode) };

    // ------------------------------------------------------------------
    // 2. Open Settings, find V7 Controls through search + sidebar nav.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-limit-form]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    // Anchor the deterministic default state (Account & Login current) before
    // checking the additive V7 entry; this also avoids a scroll-spy race from
    // the initial account-card focus during Settings boot.
    await page.locator('[data-settings-nav="account"]').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true', null, { timeout: 10000 });

    const initialNav = await page.evaluate(() => ({
      legacy: document.querySelectorAll('[data-settings-nav]').length,
      v7: document.querySelectorAll('[data-v7-settings-nav="v7-controls"]').length,
      canonicalCards: document.querySelectorAll('[data-settings-section]').length,
      group: Boolean(document.querySelector('[data-v7-settings-nav-group="v7-controls"]')),
      accountCurrent: document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true',
      currents: [...document.querySelectorAll('[aria-current="true"]')].map((el) => el.dataset.settingsNav || el.dataset.v7SettingsNav || el.id || el.tagName),
      scrollTop: document.querySelector('#v3-view')?.scrollTop ?? null,
      ownerNote: document.querySelector('[data-v7-owner-note="1"]')?.textContent || '',
    }));
    assert.equal(initialNav.legacy, 20, 'w202 20-entry sidebar remains intact');
    assert.equal(initialNav.v7, 1, 'one additive V7 nav entry');
    assert.equal(initialNav.canonicalCards, 15, '15 canonical cards remain intact');
    assert.equal(initialNav.group, true, 'V7 entry is in its own logical group');
    assert.equal(initialNav.accountCurrent, true, JSON.stringify(initialNav));
    assert.match(initialNav.ownerNote, /Owner-only/);

    await page.locator('#v3-settings-search').fill('v7 controls');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-controls"]');
      const themes = document.querySelector('[data-settings-card="themes"]');
      const nav = document.querySelector('[data-v7-settings-nav="v7-controls"]');
      return card && !card.hasAttribute('hidden') && themes?.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    const searchState = await page.evaluate(() => ({
      cardVisible: document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false,
      navVisible: document.querySelector('[data-v7-settings-nav="v7-controls"]')?.hasAttribute('hidden') === false,
      accountHidden: document.querySelector('[data-settings-nav="account"]')?.hasAttribute('hidden') === true,
      status: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      navStatus: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
    }));
    assert.match(searchState.status, /matching settings panel/);
    assert.match(searchState.navStatus, /matching/);
    assert.equal(searchState.searchFocused, true, 'search field keeps focus');
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20 && document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-settings-nav="v7-controls"]').getAttribute('aria-current'), 'true');
    evidence.checks.searchAndNav = { ...initialNav, search: searchState, navClickFocusedV7: true };

    // Initial real data: balanced profile, complete fixture metrics, unavailable GPU.
    const initialCards = await page.evaluate(() => ({
      profile: document.querySelector('[data-v7-hardware-profile][aria-pressed="true"]')?.getAttribute('data-v7-hardware-profile'),
      gpuUnavailable: document.querySelector('[data-v7-hardware-metric="gpu"]')?.getAttribute('data-v7-availability'),
      memory: document.querySelector('[data-v7-hardware-metric="memory"]')?.textContent || '',
      formPresent: Boolean(document.querySelector('#v3-v7-limit-form')),
      enforcement: document.querySelector('[data-v7-enforcement="hardware"]')?.textContent || '',
    }));
    assert.equal(initialCards.profile, 'balanced');
    assert.equal(initialCards.gpuUnavailable, 'unavailable');
    assert.match(initialCards.memory, /20\.0 GiB of 32\.0 GiB/);
    assert.equal(initialCards.formPresent, true);
    assert.match(initialCards.enforcement, /Advisory only/);

    // ------------------------------------------------------------------
    // 3. Create a hard limit through the real POST route + simple form.
    // ------------------------------------------------------------------
    await page.locator('#v3-v7-limit-scope').selectOption('workspace');
    await page.locator('#v3-v7-limit-scope-id').fill(ws);
    await page.locator('#v3-v7-limit-metric').selectOption('amount');
    await page.locator('#v3-v7-limit-window').selectOption('daily');
    await page.locator('#v3-v7-limit-value').fill('1000');
    await page.locator('#v3-v7-limit-currency').fill('USD');
    await page.locator('#v3-v7-limit-label').fill('Live UI workspace cap');
    const [limitResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/budget/limits` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('#v3-v7-limit-save').click(),
    ]);
    assert.equal(limitResponse.status(), 201);
    const limitBody = limitResponse.request().postDataJSON();
    assert.deepEqual(limitBody, { scope: 'workspace', scopeId: ws, dailyMinor: 1000, currency: 'USD', label: 'Live UI workspace cap' });
    const created = await limitResponse.json();
    const limitId = created.limit.id;
    assert.ok(limitId, 'limit response carries the real id');
    await page.waitForSelector(`[data-v7-limit="${limitId}"]`, { state: 'visible', timeout: 15000 });
    assert.match(await page.locator(`[data-v7-limit="${limitId}"]`).innerText(), /Live UI workspace cap/);
    assert.equal(await page.locator('#v3-v7-limit-value').inputValue(), '', 'form value clears only after success');
    const budgetAfterCreate = await apiFetch(page, '/api/v1/v7/budget');
    assert.equal(budgetAfterCreate.status, 200);
    assert.ok(budgetAfterCreate.body.budget.limits.some((limit) => limit.id === limitId && limit.dailyMinor === 1000 && limit.scope === 'workspace' && limit.scopeId === ws));
    evidence.checks.limitCreate = { id: limitId, body: limitBody, status: limitResponse.status(), uiRendered: true };

    // ------------------------------------------------------------------
    // 4. Seed real usage + outstanding reservation + watchdog observation
    //    through the real owner routes, then Refresh in the UI.
    // ------------------------------------------------------------------
    const reserve1 = await apiFetch(page, '/api/v1/v7/budget/reservations', 'POST', {
      scope: { workspaceId: ws }, category: 'prompt', currency: 'USD', pricing: 'fixed',
      estimatedMaxMinor: 400, estimatedMaxTokens: 100, estimatedMaxTimeMs: 1000,
      note: 'v7 controls live E2E measured usage fixture',
    });
    assert.equal(reserve1.status, 201, `first reservation: ${JSON.stringify(reserve1.body)}`);
    const reservation1 = reserve1.body.reservationId;
    assert.ok(reservation1);
    const reconcile = await apiFetch(page, `/api/v1/v7/budget/reservations/${encodeURIComponent(reservation1)}/reconcile`, 'POST', {
      actual: { amountMinor: 400, tokens: 100, timeMs: 1000 }, kind: 'measured', note: 'measured UI E2E usage',
    });
    assert.equal(reconcile.status, 200, `reconcile: ${JSON.stringify(reconcile.body)}`);
    const reserve2 = await apiFetch(page, '/api/v1/v7/budget/reservations', 'POST', {
      scope: { workspaceId: ws }, category: 'prompt', currency: 'USD', pricing: 'fixed',
      estimatedMaxMinor: 500, estimatedMaxTokens: 100, estimatedMaxTimeMs: 1000,
      note: 'v7 controls live E2E outstanding hold fixture',
    });
    assert.equal(reserve2.status, 201, `second reservation: ${JSON.stringify(reserve2.body)}`);
    const outstandingId = reserve2.body.reservationId;
    assert.ok(outstandingId);

    // Watchdog: healthy observed run, then a fresh-heartbeat/no-progress stall.
    const obsAt1 = clock.now;
    const obs1 = await apiFetch(page, '/api/v1/v7/watchdog/observations', 'POST', {
      seq: 1, at: obsAt1, runId: 'live-ui-run', provider: 'fixture-provider',
      heartbeatAt: obsAt1, progressTokens: 5, sideEffectState: 'none',
    });
    assert.equal(obs1.status, 200, `watchdog obs1: ${JSON.stringify(obs1.body)}`);
    assert.equal(obs1.body.decision.condition, 'healthy');
    clock.now = obsAt1 + 1500;
    const obs2 = await apiFetch(page, '/api/v1/v7/watchdog/observations', 'POST', {
      seq: 2, at: clock.now, runId: 'live-ui-run', provider: 'fixture-provider',
      heartbeatAt: clock.now, progressTokens: 5, sideEffectState: 'none',
    });
    assert.equal(obs2.status, 200, `watchdog obs2: ${JSON.stringify(obs2.body)}`);
    assert.equal(obs2.body.decision.condition, 'stalled');
    assert.ok(obs2.body.events.some((event) => event.type === 'watchdog.retry_scheduled'), 'real watchdog emitted an event');

    const [refreshResponse] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/v1/v7/watchdog') && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator('#v3-settings-v7-body [data-v7-refresh]').first().click(),
    ]);
    assert.equal(refreshResponse.status(), 200);
    await page.waitForSelector(`[data-v7-reservation="${outstandingId}"]`, { state: 'attached', timeout: 15000 });
    await page.waitForSelector('[data-v7-run="live-ui-run"]', { state: 'attached', timeout: 15000 });
    await page.waitForSelector('[data-v7-event="watchdog.retry_scheduled"]', { state: 'attached', timeout: 15000 });
    await page.waitForFunction((id) => Boolean(document.querySelector('[data-v7-limit-row-state="warning"]')) && Boolean(document.querySelector(`[data-v7-reservation="${id}"]`)), outstandingId, { timeout: 15000 });
    const refreshedCards = await page.evaluate((id) => ({
      limitState: document.querySelector('[data-v7-limit-row-state="warning"]')?.getAttribute('data-v7-limit-row-state') || '',
      warningText: [...document.querySelectorAll('[data-v7-budget-warning]')].map((el) => el.textContent.trim()),
      reservation: Boolean(document.querySelector(`[data-v7-reservation="${id}"]`)),
      run: document.querySelector('[data-v7-run="live-ui-run"]')?.textContent || '',
      event: Boolean(document.querySelector('[data-v7-event="watchdog.retry_scheduled"]')),
      statusText: document.querySelector('[data-v7-section="status"]')?.textContent || '',
    }), outstandingId);
    assert.equal(refreshedCards.limitState, 'warning');
    assert.ok(refreshedCards.warningText.length > 0, 'budget warnings visible');
    assert.equal(refreshedCards.reservation, true);
    assert.equal(refreshedCards.event, true);
    assert.match(refreshedCards.run, /stalled/);
    evidence.checks.budgetAndWatchdog = {
      reservationId: outstandingId, limitState: refreshedCards.limitState,
      warningCount: refreshedCards.warningText.length, runVisible: true, eventVisible: true,
    };

    // ------------------------------------------------------------------
    // 5. Hardware profile switch via the real POST and refresh.
    // ------------------------------------------------------------------
    const [profileResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/hardware/profile` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-v7-hardware-profile="eco"]').click(),
    ]);
    assert.equal(profileResponse.status(), 200);
    assert.deepEqual(profileResponse.request().postDataJSON(), { profile: 'eco' });
    await page.waitForFunction(() => document.querySelector('[data-v7-hardware-profile="eco"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-v7-hardware-profile="balanced"]')?.getAttribute('aria-pressed') === 'false', null, { timeout: 15000 });
    const statusAfterProfile = await apiFetch(page, '/api/v1/v7/status');
    assert.equal(statusAfterProfile.status, 200);
    assert.equal(statusAfterProfile.body.hardware.profile, 'eco');
    const hardwareAfterProfile = await apiFetch(page, '/api/v1/v7/hardware');
    assert.equal(hardwareAfterProfile.status, 200);
    assert.equal(hardwareAfterProfile.body.hardware.profile.requested, 'eco');
    assert.equal(hardwareAfterProfile.body.hardware.limits.maxConcurrency, 1, 'eco effective concurrency cap');
    assert.equal(hardwareAfterProfile.body.hardware.policy.advisoryOnly, true);
    evidence.checks.hardwareProfile = {
      selected: 'eco', postBody: { profile: 'eco' },
      runtimeProfile: statusAfterProfile.body.hardware.profile,
      effectiveMaxConcurrency: hardwareAfterProfile.body.hardware.limits.maxConcurrency,
      advisoryOnly: hardwareAfterProfile.body.hardware.policy.advisoryOnly,
    };

    // ------------------------------------------------------------------
    // 6. Desktop screenshots (viewport at card top + full card, if tall).
    // ------------------------------------------------------------------
    await scrollCardToTop();
    await settleNetwork(page);
    await shot('v7-controls-ui-desktop.png');
    await scrollToTopOf('[data-v7-section="hardware"]');
    await shot('v7-controls-ui-desktop-hardware.png');
    await scrollToTopOf('[data-v7-section="watchdog"]');
    await shot('v7-controls-ui-desktop-watchdog.png');

    // ------------------------------------------------------------------
    // 7. Mobile 390×844: collapsed nav, toggle, V7 nav click, no overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-limit-form]', { state: 'attached', timeout: 30000 });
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
    assert.equal(await page.locator('[data-v7-settings-nav="v7-controls"]').isVisible(), true, 'V7 entry reachable in mobile nav');
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-settings-nav="v7-controls"]').getAttribute('aria-current'), 'true');
    await scrollCardToTop();
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: document.querySelector('#v3-settings-v7-controls')?.getBoundingClientRect().width || 0,
      };
    });
    assert.ok(mobileOverflow.view <= 1, `no mobile overflow with V7 card focused (${mobileOverflow.view})`);
    assert.ok(mobileOverflow.document <= 1, `no mobile document overflow (${mobileOverflow.document})`);
    await sleep(120);
    await shot('v7-controls-ui-mobile.png');
    evidence.checks.mobile = { viewport: '390×844', collapsedByDefault: true, toggleOpened: true, navClickFocusedV7: true, overflow: mobileOverflow };

    // ------------------------------------------------------------------
    // 8. Remove the limit through the real DELETE route after screenshots.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-limit-form]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-v7-limit="${limitId}"]`, { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    const [deleteResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/budget/limits/${encodeURIComponent(limitId)}` && res.request().method() === 'DELETE', { timeout: 20000 }),
      page.locator(`[data-v7-limit-remove="${limitId}"]`).click(),
    ]);
    assert.equal(deleteResponse.status(), 200);
    assert.equal(deleteResponse.request().method(), 'DELETE');
    await page.waitForFunction((id) => !document.querySelector(`[data-v7-limit="${id}"]`), limitId, { timeout: 15000 });
    const budgetAfterRemove = await apiFetch(page, '/api/v1/v7/budget');
    assert.equal(budgetAfterRemove.status, 200);
    assert.equal(budgetAfterRemove.body.budget.limits.some((limit) => limit.id === limitId), false);
    assert.ok(evidence.dialogs.some((dialog) => dialog.type === 'confirm'), 'remove required an explicit confirm dialog');
    evidence.checks.limitRemove = { id: limitId, confirmDialog: true, status: deleteResponse.status(), uiRowGone: true };

    // ------------------------------------------------------------------
    // 9. Error/console audit (only the pre-existing updates-status 503 baseline).
    // ------------------------------------------------------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedServer, [], 'no unexpected failed HTTP responses');
    assert.deepEqual(unexpectedConsole, [], 'no unexpected browser console errors');
    assert.ok(evidence.consoleErrors.length <= baselineUpdates.length, 'console errors only map to the baseline updates 503s');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
    evidence.checks.noPageErrors = true;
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
