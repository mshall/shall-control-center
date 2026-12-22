// V7 Data & Memory — opt-in live Chromium E2E against an isolated temp runtime,
// its REAL owner-only w221 Context Manager / encrypted-backup routes and the
// gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_CONTEXT_BACKUP_UI_E2E=1 \
//   SHALL_V7_CONTEXT_BACKUP_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_CONTEXT_BACKUP_UI_E2E_EVIDENCE=reports/evidence/v7-context-backup-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-context-backup-ui-live-e2e.test.js
//
// The proof uses the real /v3 shell, signed-in owner auth, temp in-memory
// SQLite, a fresh temp data dir (seeded profile files) and a dynamic loopback
// port. Context state, provider policies, encrypted archives, passphrase
// KDF/encryption, staging, restore-dir/live commit, retention and security
// epochs are all real w221 createApp routes with an injected clock only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_CONTEXT_BACKUP_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_CONTEXT_BACKUP_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_CONTEXT_BACKUP_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 Data & Memory E2E: set SHALL_V7_CONTEXT_BACKUP_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w224v7data.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w224-v7-data-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Data Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w224-v7-data-owner', email: 'w224-v7-data-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w224-owner.png',
});
// Synthetic, test-only passphrase/email constants. They never leave this test's temp runtime.
const SYNTHETIC_PASSPHRASE = 'synthetic-w224-live-passphrase-staple-2026';
const SYNTHETIC_EMAIL = 'w224-live-redact-me@example.invalid';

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
      verifiedAt: new Date().toISOString(), method: 'w224-v7-data-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w224-v7-data-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w224-v7-data-live-verified-identity' },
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

test('V7 Data & Memory live E2E — Chromium + temp runtime + loopback IdP + real w221 context/backup routes', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w224-v7-data-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-context-backup-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false, clock: 'injected v7Now; advanced +60s before the second backup' },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    seededProfileFiles: ['brand.json', 'capture-settings.json', 'attachments/welcome.txt', 'attachments/notes.log'],
    checks: {}, screenshots: [], dialogs: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'The runtime is a temp in-memory SQLite DB + fresh temp data dir with an injected v7Now clock; only synthetic fixture profile files and a synthetic passphrase are used. No real owner data, production data, external network or vendor call is involved.',
      'Safe-snapshot is a redacted JSON snapshot (not a lossless SQL restore). Virtual snapshot files cannot be applied live; this test stages and live-applies only the plain profile files.',
      'The passphrase was typed into the password input for create/verify/preview/stage and cleared after each attempt; evidence contains no passphrase value. It is never persisted in state, localStorage, URLs, responses or the temp DB by the asserted checks.',
      'Security epoch/revocation metadata is seeded through the real owner POST /api/v1/v7/backups/security route; the UI itself reads it read-only and offers no mutation.',
      'Pre-existing baseline: Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in a temp runtime without an update root. Those known responses are counted and excluded from the zero-unexpected-error assertion; V7 Data routes add none.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = ''; let dataDir = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-context-backup-ui-live-'));
    dataDir = join(tempBase, 'data');
    mkdirSync(join(dataDir, 'attachments'), { recursive: true });
    const originalBrand = `${JSON.stringify({ name: 'W224 Live Temp Brand', accent: '#224466' }, null, 2)}\n`;
    const originalCapture = `${JSON.stringify({ captureMode: 'manual', redactByDefault: true }, null, 2)}\n`;
    const originalAttachment = 'w224 live e2e attachment payload v1\n';
    const excludedLog = 'temporary log that the excludeGlobs must skip\n';
    writeFileSync(join(dataDir, 'brand.json'), originalBrand);
    writeFileSync(join(dataDir, 'capture-settings.json'), originalCapture);
    writeFileSync(join(dataDir, 'attachments', 'welcome.txt'), originalAttachment);
    writeFileSync(join(dataDir, 'attachments', 'notes.log'), excludedLog);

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
    // Deterministic C2 seams only so the pre-existing w220 V7 Controls card also
    // loads cleanly without probing the real host; the V7 Data routes never use them.
    const hostFacts = {
      cpuCount: 8, loadAverage1m: 1.2,
      totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
      memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
      thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
      power: { onAc: true, lowPowerMode: false }, battery: { present: false },
      host: { cpuModel: 'V7 Data Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
    };
    const fixtureJobs = () => [{ id: 'w224-fixture-job', kind: 'build', state: 'queued' }];
    const fixtureModels = () => [];
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => hostFacts, v7HardwareJobs: fixtureJobs, v7HardwareLoadedModels: fixtureModels,
      v7HardwareProfile: 'balanced',
      v7WatchdogPolicy: { heartbeatTimeoutMs: 1000, noProgressTimeoutMs: 1000, baseBackoffMs: 20, backoffFactor: 2, maxBackoffMs: 100, maxRetriesPerRun: 2, globalRetryBudget: 4 },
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
    const postResponse = (pathname) => page.waitForResponse((res) => {
      try { const u = new URL(res.url()); return u.pathname === pathname && res.request().method() === 'POST'; } catch { return false; }
    }, { timeout: 25000 });
    const clickForPost = async (selector, pathname, expectedStatus) => {
      const pending = postResponse(pathname);
      await page.locator(selector).click();
      const res = await pending;
      assert.equal(res.status(), expectedStatus, `${pathname} expected ${expectedStatus}, got ${res.status()}`);
      return res;
    };
    const dataText = async () => (await page.locator('#v3-settings-v7-data-body').textContent()) || '';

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

    // Ensure a real owner-tenant project exists for context scopes.
    let projects = await apiFetch(page, `/api/v1/projects?workspaceId=${encodeURIComponent(ws)}`);
    let projectId = projects.body?.projects?.[0]?.id || null;
    if (!projectId) {
      const createdProject = await apiFetch(page, '/api/v1/projects', 'POST', { name: 'W224 Live Context Project', kind: 'greenfield', workspaceId: ws });
      assert.equal(createdProject.status, 201, `project create: ${JSON.stringify(createdProject.body)}`);
      projects = await apiFetch(page, `/api/v1/projects?workspaceId=${encodeURIComponent(ws)}`);
      projectId = projects.body?.projects?.[0]?.id || null;
    }
    assert.ok(projectId, 'a real owner project id exists for context scope');
    evidence.checks.project = { projectId };

    // ------------------------------------------------------------------
    // 2. Open Settings; find V7 Data & Memory through search + sidebar nav.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-data-body #v3-v7data-entry-form', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    await page.locator('[data-settings-nav="account"]').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true', null, { timeout: 10000 });

    const initialNav = await page.evaluate(() => ({
      legacy: document.querySelectorAll('[data-settings-nav]').length,
      v7Controls: document.querySelectorAll('[data-v7-settings-nav="v7-controls"]').length,
      v7Data: document.querySelectorAll('[data-v7-data-nav="v7-data"]').length,
      canonicalCards: document.querySelectorAll('[data-settings-section]').length,
      dataGroup: Boolean(document.querySelector('[data-v7-data-nav-group="v7-data"]')),
      controlsGroup: Boolean(document.querySelector('[data-v7-settings-nav-group="v7-controls"]')),
      dataCard: Boolean(document.querySelector('[data-settings-card="v7-data"]')),
      accountCurrent: document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true',
      ownerNote: document.querySelector('[data-v7data-owner-note="1"]')?.textContent || '',
    }));
    assert.equal(initialNav.legacy, 20, '20-entry w202 sidebar remains intact');
    assert.equal(initialNav.v7Controls, 1, 'one additive V7 Controls nav entry');
    assert.equal(initialNav.v7Data, 1, 'one additive V7 Data nav entry');
    assert.equal(initialNav.canonicalCards, 15, '15 canonical cards remain intact');
    assert.equal(initialNav.dataGroup, true);
    assert.equal(initialNav.controlsGroup, true);
    assert.equal(initialNav.dataCard, true);
    assert.equal(initialNav.accountCurrent, true);
    assert.match(initialNav.ownerNote, /Owner-only/);

    await page.locator('#v3-settings-search').fill('v7 data');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-data"]');
      const controls = document.querySelector('[data-settings-card="v7-controls"]');
      const nav = document.querySelector('[data-v7-data-nav="v7-data"]');
      return card && !card.hasAttribute('hidden') && controls?.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    const searchState = await page.evaluate(() => ({
      cardVisible: document.querySelector('[data-settings-card="v7-data"]')?.hasAttribute('hidden') === false,
      navVisible: document.querySelector('[data-v7-data-nav="v7-data"]')?.hasAttribute('hidden') === false,
      controlsHidden: document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === true,
      accountHidden: document.querySelector('[data-settings-nav="account"]')?.hasAttribute('hidden') === true,
      status: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      navStatus: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
    }));
    assert.match(searchState.status, /matching settings panel/);
    assert.match(searchState.navStatus, /matching/);
    assert.equal(searchState.searchFocused, true, 'search field keeps focus');
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20 && document.querySelector('[data-settings-card="v7-data"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    await page.locator('[data-v7-data-nav="v7-data"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-data', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-data-nav="v7-data"]').getAttribute('aria-current'), 'true');
    evidence.checks.searchAndNav = { initialNav, search: searchState, navClickFocusedData: true };

    // ------------------------------------------------------------------
    // 3. Context: create entry (runtime redacts the email at rest), approve,
    //    pin, review.
    // ------------------------------------------------------------------
    await page.locator('#v3-v7data-entry-layer').selectOption('project_knowledge');
    await page.locator('#v3-v7data-entry-category').selectOption('decision');
    await page.locator('#v3-v7data-entry-scope').fill(projectId);
    await page.locator('#v3-v7data-entry-title').fill('Live UI project rule');
    await page.locator('#v3-v7data-entry-topic').fill('delivery');
    await page.locator('#v3-v7data-entry-content').fill(`Owner mailbox ${SYNTHETIC_EMAIL} is only for escalations.`);
    const createEntryRes = await clickForPost('#v3-v7data-entry-save', '/api/v1/v7/context/entries', 201);
    const createdEntry = (await createEntryRes.json()).entry;
    const entryId = createdEntry.id;
    assert.equal(createdEntry.status, 'proposed');
    assert.equal(createdEntry.trustLevel, 'trusted');
    assert.equal(createdEntry.owner, runtime.bootstrap.owner.id, 'owner provenance is server-derived');
    assert.equal(createdEntry.source.type, 'owner');
    assert.equal(createdEntry.content.includes(SYNTHETIC_EMAIL), false, 'runtime redacted the email at rest');
    assert.ok(createdEntry.content.includes('[REDACTED:email]'));
    await page.waitForSelector(`[data-v7data-entry="${entryId}"]`, { state: 'attached', timeout: 15000 });
    await page.waitForFunction((id) => document.querySelector(`[data-v7data-entry="${id}"]`)?.getAttribute('data-v7data-entry-status') === 'proposed', entryId, { timeout: 15000 });
    assert.equal((await dataText()).includes(SYNTHETIC_EMAIL), false, 'redacted content only in the DOM');
    evidence.checks.contextEntryCreate = { entryId, status: 'proposed', trustLevel: 'trusted', redactionKinds: createdEntry.redaction.kinds, rawEmailAbsent: true };

    const dialogsBeforeApprove = evidence.dialogs.length;
    await clickForPost(`[data-v7data-entry-action="approve"][data-v7data-entry-id="${entryId}"]`, `/api/v1/v7/context/entries/${entryId}/approve`, 200);
    await page.waitForFunction((id) => document.querySelector(`[data-v7data-entry="${id}"]`)?.getAttribute('data-v7data-entry-status') === 'approved', entryId, { timeout: 15000 });
    assert.ok(evidence.dialogs.slice(dialogsBeforeApprove).some((dialog) => dialog.type === 'confirm' && dialog.message.includes('Approve context entry')), 'approve required a confirm dialog');

    await clickForPost(`[data-v7data-entry-action="pin"][data-v7data-entry-id="${entryId}"]`, `/api/v1/v7/context/entries/${entryId}/pin`, 200);
    await page.waitForFunction((id) => document.querySelector(`[data-v7data-entry="${id}"] [data-v7data-entry-pinned]`)?.getAttribute('data-v7data-entry-pinned') === 'true', entryId, { timeout: 15000 });
    await clickForPost(`[data-v7data-entry-action="review"][data-v7data-entry-id="${entryId}"]`, `/api/v1/v7/context/entries/${entryId}/review`, 200);
    await page.waitForFunction((id) => { const button = document.querySelector(`[data-v7data-entry-action="revoke"][data-v7data-entry-id="${id}"]`); return button && !button.disabled; }, entryId, { timeout: 15000 });
    const reviewedEntry = await apiFetch(page, `/api/v1/v7/context/entries/${entryId}`);
    assert.equal(reviewedEntry.status, 200);
    assert.ok(reviewedEntry.body.entry.lastReviewedAt, 'review action recorded lastReviewedAt');

    // Second entry: create → exclude → revoke → delete (content-free tombstone).
    await page.locator('#v3-v7data-entry-title').fill('Temporary excluded note');
    await page.locator('#v3-v7data-entry-content').fill('This entry will be excluded, revoked and deleted through the UI.');
    const create2Res = await clickForPost('#v3-v7data-entry-save', '/api/v1/v7/context/entries', 201);
    const secondId = (await create2Res.json()).entry.id;
    await page.waitForSelector(`[data-v7data-entry="${secondId}"]`, { state: 'attached', timeout: 15000 });
    await clickForPost(`[data-v7data-entry-action="exclude"][data-v7data-entry-id="${secondId}"]`, `/api/v1/v7/context/entries/${secondId}/exclude`, 200);
    await page.waitForFunction((id) => document.querySelector(`[data-v7data-entry="${id}"]`)?.getAttribute('data-v7data-entry-status') === 'excluded', secondId, { timeout: 15000 });
    await clickForPost(`[data-v7data-entry-action="revoke"][data-v7data-entry-id="${secondId}"]`, `/api/v1/v7/context/entries/${secondId}/revoke`, 200);
    await page.waitForFunction((id) => document.querySelector(`[data-v7data-entry="${id}"]`)?.getAttribute('data-v7data-entry-status') === 'revoked', secondId, { timeout: 15000 });
    await clickForPost(`[data-v7data-entry-action="delete"][data-v7data-entry-id="${secondId}"]`, `/api/v1/v7/context/entries/${secondId}/delete`, 200);
    await page.waitForFunction((id) => document.querySelector(`[data-v7data-entry="${id}"]`)?.getAttribute('data-v7data-entry-status') === 'deleted', secondId, { timeout: 15000 });
    const tombstone = await apiFetch(page, `/api/v1/v7/context/entries/${secondId}`);
    assert.equal(tombstone.status, 200);
    assert.equal(tombstone.body.entry.content, null, 'delete purged content');
    assert.equal(tombstone.body.entry.title, null, 'delete purged title');
    assert.ok((await dataText()).includes('deleted tombstone'), 'deleted tombstone is rendered without content');
    evidence.checks.contextLifecycle = { entryId, approve: true, pin: true, review: true, secondId, exclude: true, revoke: true, delete: true, tombstoneContent: null };

    // ------------------------------------------------------------------
    // 4. Provider policy: local-only denial, summarize, set policy, retrieve.
    // ------------------------------------------------------------------
    await page.locator('#v3-v7data-retrieve-scope-type').selectOption('projectId');
    await page.locator('#v3-v7data-retrieve-scope-id').fill(projectId);
    await page.locator('#v3-v7data-retrieve-query').fill('escalations');
    await page.locator('#v3-v7data-retrieve-destination').fill('cloud-x');
    const deniedRes = await clickForPost('#v3-v7data-retrieve-run', '/api/v1/v7/context/retrieve', 200);
    const deniedJson = await deniedRes.json();
    assert.equal(deniedJson.allowed, false, 'unset policy is local only (fail closed)');
    assert.equal(deniedJson.code, 'provider_destination_not_approved');
    assert.equal(deniedJson.items.length, 0);
    await page.waitForSelector('[data-v7data-retrieve-result="denied"]', { state: 'attached', timeout: 15000 });
    assert.ok((await page.locator('[data-v7data-retrieve-result="denied"]').textContent() || '').includes('not approved'));

    await page.locator('#v3-v7data-summarize-scope-type').selectOption('projectId');
    await page.locator('#v3-v7data-summarize-scope-id').fill(projectId);
    await page.locator('#v3-v7data-summarize-destination').fill('local');
    await clickForPost('#v3-v7data-summarize-run', '/api/v1/v7/context/summarize', 200);
    await page.waitForSelector('[data-v7data-summarize-result="allowed"]', { state: 'attached', timeout: 15000 });
    await page.waitForSelector(`[data-v7data-summarize-entry="${entryId}"]`, { state: 'attached', timeout: 15000 });

    await page.locator('#v3-v7data-policy-project').fill(projectId);
    await page.locator('#v3-v7data-policy-destinations').fill('local, cloud-x');
    await page.locator('#v3-v7data-policy-sensitivity').selectOption('sensitive');
    await clickForPost('#v3-v7data-policy-save', '/api/v1/v7/context/policies', 200);
    await page.waitForSelector(`[data-v7data-policy="${projectId}"]`, { state: 'attached', timeout: 15000 });
    assert.match(await page.locator(`[data-v7data-policy="${projectId}"]`).textContent() || '', /cloud-x/);

    // Rebuild the index through the card.
    const statusBeforeRebuild = await apiFetch(page, '/api/v1/v7/context/status');
    const generationBefore = statusBeforeRebuild.body.indexGeneration;
    const dialogsBeforeRebuild = evidence.dialogs.length;
    await clickForPost('[data-v7data-rebuild]', '/api/v1/v7/context/rebuild', 200);
    await page.waitForSelector('[data-v7data-rebuild-result="1"]', { state: 'attached', timeout: 15000 });
    assert.ok(evidence.dialogs.slice(dialogsBeforeRebuild).some((dialog) => dialog.type === 'confirm' && dialog.message.includes('Rebuild the context index')), 'rebuild required a confirm dialog');
    const statusAfterRebuild = await apiFetch(page, '/api/v1/v7/context/status');
    assert.equal(statusAfterRebuild.body.indexGeneration, generationBefore + 1, 'rebuild bumped the real index generation');

    // Allowed retrieve after the policy change: redacted excerpt rendered, raw email absent.
    await page.locator('#v3-v7data-retrieve-destination').fill('local');
    await page.locator('#v3-v7data-retrieve-query').fill('escalations');
    const allowedRes = await clickForPost('#v3-v7data-retrieve-run', '/api/v1/v7/context/retrieve', 200);
    const allowedJson = await allowedRes.json();
    assert.equal(allowedJson.allowed, true);
    assert.equal(allowedJson.returned, 1);
    assert.ok(allowedJson.items[0].excerpt.includes('[REDACTED:email]'));
    await page.waitForSelector('[data-v7data-retrieve-result="allowed"]', { state: 'attached', timeout: 15000 });
    await page.waitForSelector('[data-v7data-retrieve-item]', { state: 'attached', timeout: 15000 });
    const retrievePanel = (await page.locator('[data-v7data-retrieve-result="allowed"]').textContent()) || '';
    assert.ok(retrievePanel.includes('[REDACTED:email]'), 'redacted excerpt is displayed');
    assert.equal(retrievePanel.includes(SYNTHETIC_EMAIL), false, 'raw email is not displayed');
    assert.ok(await page.locator('[data-v7data-audit-record="approve"]').count() >= 1, 'content-free audit records are rendered');
    assert.ok(await page.locator('[data-v7data-audit-record="policy_update"]').count() >= 1, 'policy audit record is rendered');
    evidence.checks.contextQueryPolicy = {
      deniedBeforePolicy: { allowed: false, code: deniedJson.code, items: deniedJson.items.length },
      summarizeEntryVisible: true, policySaved: true, rebuildGenerationBefore: generationBefore,
      rebuildGenerationAfter: statusAfterRebuild.body.indexGeneration, allowedRetrieveReturned: allowedJson.returned,
      redactedExcerptShown: true, rawEmailInDom: false, auditVisible: true,
    };

    await scrollToTopOf('#v3-settings-v7-data');
    await shot('v7-context-backup-ui-desktop-context.png');
    await scrollToTopOf('[data-v7data-section="query"]');
    await shot('v7-context-backup-ui-desktop-context-query.png');

    // ------------------------------------------------------------------
    // 5. Seed real security metadata, then create an encrypted backup with
    //    a synthetic passphrase typed into the password input only.
    // ------------------------------------------------------------------
    const secSeed = await apiFetch(page, '/api/v1/v7/backups/security', 'POST', {
      epochs: { access: 1, device: 2, publication: 0 },
      revoked: [{ id: 'revoked-live-1', subject: 'subject-live-1' }],
      published: [],
    });
    assert.equal(secSeed.status, 200, `security seed: ${JSON.stringify(secSeed.body)}`);

    const seamStatus = await apiFetch(page, '/api/v1/v7/backups/status');
    assert.equal(seamStatus.status, 200);
    assert.equal(seamStatus.body.passphraseSeamConfigured, false, 'no server-side passphrase seam: the typed passphrase is required');

    // Uncheck safe-snapshot so this backup contains only live-profile-mappable files.
    assert.equal(await page.locator('[data-v7data-source="safe-snapshot"]').isChecked(), true, 'safe-snapshot is default-selected while available');
    await page.locator('[data-v7data-source="safe-snapshot"]').uncheck();
    await page.locator('#v3-v7data-exclude-globs').fill('*.log');
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    const backup1Res = await clickForPost('#v3-v7data-backup-create', '/api/v1/v7/backups', 201);
    const backup1 = (await backup1Res.json()).backup;
    const backup1Id = backup1.id;
    assert.ok(backup1Id);
    await page.waitForSelector(`[data-v7data-backup="${backup1Id}"]`, { state: 'attached', timeout: 15000 });
    assert.equal(await page.locator('#v3-v7data-passphrase').inputValue(), '', 'passphrase cleared after create');
    const backupsAfterCreate = await apiFetch(page, '/api/v1/v7/backups');
    const backup1Record = backupsAfterCreate.body.backups.find((backup) => backup.id === backup1Id);
    assert.ok(backup1Record, 'created backup is in the real list route');
    assert.deepEqual(backup1Record.sources, ['settings', 'attachments']);
    assert.ok(backup1Record.manifest.excluded.some((item) => String(item.path || '').endsWith('notes.log')), 'excludeGlobs excluded notes.log from the manifest');
    assert.equal(backup1Record.manifest.files.some((file) => String(file.path).endsWith('safe-profile.json')), false, 'no virtual snapshot file was included');
    assert.equal(backup1Record.manifest.files.some((file) => String(file.path).endsWith('welcome.txt')), true);
    assert.equal(backup1Record.manifest.files.some((file) => String(file.path).endsWith('brand.json')), true);
    assert.equal(backup1Record.manifest.files.some((file) => String(file.path).endsWith('notes.log')), false);
    // Passphrase never echoed, stored or placed in a URL.
    assert.equal((await page.locator('body').innerText()).includes(SYNTHETIC_PASSPHRASE), false, 'passphrase not in DOM text');
    assert.equal((await page.evaluate(async () => (await fetch('/api/v1/v7/backups')).text())).includes(SYNTHETIC_PASSPHRASE), false, 'passphrase not in backup API response');
    assert.equal((await page.evaluate(() => JSON.stringify({ ...localStorage }))).includes(SYNTHETIC_PASSPHRASE), false, 'passphrase not in localStorage');
    const securityShown = await page.locator('[data-v7data-epoch="access"]').textContent();
    assert.match(securityShown || '', /1/);
    assert.ok(((await page.locator('[data-v7data-section="security"]').textContent()) || '').includes('revoked-live-1'));
    evidence.checks.backupCreate = {
      id: backup1Id, sources: backup1Record.sources, excludedGlobs: ['*.log'], excludedNoteLog: true,
      filesInManifest: backup1Record.manifest.files.length, passphraseCleared: true, passphraseEchoed: false,
    };

    // Verify with the typed passphrase.
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    await clickForPost(`[data-v7data-backup-verify="${backup1Id}"]`, `/api/v1/v7/backups/${backup1Id}/verify`, 200);
    await page.waitForSelector(`[data-v7data-verify-result="${backup1Id}"]`, { state: 'attached', timeout: 15000 });
    assert.equal(await page.locator('#v3-v7data-passphrase').inputValue(), '', 'passphrase cleared after verify');

    // Mutate the live profile after the backup: brand.json newer, welcome.txt removed.
    const brandPath = join(dataDir, 'brand.json');
    const welcomePath = join(dataDir, 'attachments', 'welcome.txt');
    writeFileSync(brandPath, `${JSON.stringify({ name: 'W224 Live Brand modified after backup', accent: '#996600' }, null, 2)}\n`);
    const future = new Date(Date.now() + 10_000);
    utimesSync(brandPath, future, future);
    unlinkSync(welcomePath);

    // Full preview: brand.json keep-current (current-newer), welcome.txt add.
    await page.locator('#v3-v7data-restore-selection').fill('');
    await page.locator('#v3-v7data-restore-replace').fill('');
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    await clickForPost(`[data-v7data-backup-preview="${backup1Id}"]`, `/api/v1/v7/backups/${backup1Id}/preview`, 200);
    await page.waitForFunction((id) => {
      const result = document.querySelector(`[data-v7data-preview-result="${id}"]`);
      return result && result.getAttribute('data-v7data-preview-ok') === 'true' && /keep-current 1/.test(result.textContent || '') && /add 1/.test(result.textContent || '');
    }, backup1Id, { timeout: 15000 });
    const fullPreviewText = (await page.locator(`[data-v7data-preview-result="${backup1Id}"]`).textContent()) || '';
    assert.ok(fullPreviewText.includes('current-newer'), 'current-newer is visible for the modified brand.json');
    assert.ok(await page.locator('[data-v7data-preview-action="keep-current"]').count() === 1);
    await shot('v7-context-backup-ui-desktop-backups.png');

    // Selective preview: only the deleted welcome.txt selected → one add, two not selected.
    await page.locator('#v3-v7data-restore-selection').fill('profile/attachments/welcome.txt');
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    await clickForPost(`[data-v7data-backup-preview="${backup1Id}"]`, `/api/v1/v7/backups/${backup1Id}/preview`, 200);
    await page.waitForFunction((id) => {
      const result = document.querySelector(`[data-v7data-preview-result="${id}"]`);
      return result && /not selected 2/.test(result.textContent || '');
    }, backup1Id, { timeout: 15000 });
    const selectiveText = (await page.locator(`[data-v7data-preview-result="${backup1Id}"]`).textContent()) || '';
    assert.ok(selectiveText.includes('add 1') && selectiveText.includes('keep-current 0'));
    assert.equal(await page.locator('[data-v7data-preview-action="add"]').count(), 1);
    assert.equal(await page.locator('[data-v7data-preview-action="keep-current"]').count(), 0);

    // Stage the selective restore (confirm), commit to the restore dir.
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    const stage1Res = await clickForPost(`[data-v7data-backup-stage="${backup1Id}"]`, `/api/v1/v7/backups/${backup1Id}/stage`, 200);
    const staging1 = (await stage1Res.json()).staging;
    const staging1Id = staging1.stagingId;
    assert.match(staging1Id, /^stg_[a-f0-9]{20}$/);
    assert.equal(staging1.stagedFileCount, 1, 'only the selected welcome.txt is staged');
    await page.waitForSelector(`[data-v7data-stage-result="${staging1Id}"]`, { state: 'attached', timeout: 15000 });
    await page.waitForSelector(`[data-v7data-staging="${staging1Id}"]`, { state: 'attached', timeout: 15000 });
    assert.ok(evidence.dialogs.some((dialog) => dialog.type === 'confirm' && dialog.message.includes('Stage restore')), 'stage required a confirm dialog');

    await clickForPost(`[data-v7data-staging-commit="${staging1Id}"][data-v7data-commit-target="restore-dir"]`, `/api/v1/v7/backups/staging/${staging1Id}/commit`, 200);
    await page.waitForSelector(`[data-v7data-commit-result="${staging1Id}"][data-v7data-commit-target="restore-dir"]`, { state: 'attached', timeout: 15000 });
    const restoredFile = join(dataDir, 'v7-backup-restore', staging1Id, 'files', 'profile', 'attachments', 'welcome.txt');
    assert.equal(readFileSync(restoredFile, 'utf8'), originalAttachment, 'restore-dir commit wrote the restored welcome.txt');
    assert.equal(existsSync(welcomePath), false, 'restore-dir commit leaves live profile files untouched');
    assert.equal(await page.locator(`[data-v7data-staging-commit="${staging1Id}"]`).count(), 0, 'committed staging has no further commit buttons');
    evidence.checks.restoreDirCommit = { stagingId: staging1Id, stagedFileCount: 1, restoredFileWritten: true, liveUntouched: true };

    // Second staging: all files selected, explicit replacePaths for brand.json → live commit (two confirms).
    await page.locator('#v3-v7data-restore-selection').fill('');
    await page.locator('#v3-v7data-restore-replace').fill('profile/settings/brand.json');
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    const stage2Res = await clickForPost(`[data-v7data-backup-stage="${backup1Id}"]`, `/api/v1/v7/backups/${backup1Id}/stage`, 200);
    const staging2 = (await stage2Res.json()).staging;
    const staging2Id = staging2.stagingId;
    assert.equal(staging2.stagedFileCount, 2, 'brand replace + welcome add staged');
    await page.waitForSelector(`[data-v7data-staging="${staging2Id}"]`, { state: 'attached', timeout: 15000 });
    const dialogsBeforeLive = evidence.dialogs.length;
    await clickForPost(`[data-v7data-staging-commit="${staging2Id}"][data-v7data-commit-target="live"]`, `/api/v1/v7/backups/staging/${staging2Id}/commit`, 200);
    await page.waitForSelector(`[data-v7data-commit-result="${staging2Id}"][data-v7data-commit-target="live"]`, { state: 'attached', timeout: 15000 });
    const liveDialogs = evidence.dialogs.slice(dialogsBeforeLive);
    assert.ok(liveDialogs.filter((dialog) => dialog.type === 'confirm').length >= 2, 'live commit required two confirm dialogs');
    assert.equal(readFileSync(brandPath, 'utf8'), originalBrand, 'live brand.json was restored to the backup content');
    assert.equal(readFileSync(welcomePath, 'utf8'), originalAttachment, 'live welcome.txt was restored');
    evidence.checks.liveCommit = { stagingId: staging2Id, stagedFileCount: 2, confirmDialogs: liveDialogs.length, brandRestored: true, attachmentRestored: true };
    await scrollToTopOf(`[data-v7data-commit-result="${staging2Id}"]`);
    await shot('v7-context-backup-ui-desktop-live-commit.png');

    // ------------------------------------------------------------------
    // 6. Second backup (clock advanced), stage → discard, retention plan/apply.
    // ------------------------------------------------------------------
    clock.now += 60_000;
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    const backup2Res = await clickForPost('#v3-v7data-backup-create', '/api/v1/v7/backups', 201);
    const backup2Id = (await backup2Res.json()).backup.id;
    await page.waitForSelector(`[data-v7data-backup="${backup2Id}"]`, { state: 'attached', timeout: 15000 });

    await page.locator('#v3-v7data-restore-selection').fill('');
    await page.locator('#v3-v7data-restore-replace').fill('');
    await page.locator('#v3-v7data-passphrase').fill(SYNTHETIC_PASSPHRASE);
    const stage3Res = await clickForPost(`[data-v7data-backup-stage="${backup2Id}"]`, `/api/v1/v7/backups/${backup2Id}/stage`, 200);
    const staging3Id = (await stage3Res.json()).staging.stagingId;
    await page.waitForSelector(`[data-v7data-staging="${staging3Id}"]`, { state: 'attached', timeout: 15000 });
    const dialogsBeforeDiscard = evidence.dialogs.length;
    await clickForPost(`[data-v7data-staging-discard="${staging3Id}"]`, `/api/v1/v7/backups/staging/${staging3Id}/discard`, 200);
    await page.waitForFunction((id) => !document.querySelector(`[data-v7data-staging="${id}"]`), staging3Id, { timeout: 15000 });
    assert.ok(evidence.dialogs.slice(dialogsBeforeDiscard).some((dialog) => dialog.type === 'confirm' && dialog.message.includes('Discard staging')), 'discard required a confirm dialog');
    evidence.checks.discard = { stagingId: staging3Id, rowRemoved: true };

    await page.locator('#v3-v7data-retention-keep-last').fill('1');
    await page.locator('#v3-v7data-retention-keep-days').fill('');
    await clickForPost('#v3-v7data-retention-plan', '/api/v1/v7/backups/retention/plan', 200);
    await page.waitForSelector('[data-v7data-retention-plan-result="1"]', { state: 'attached', timeout: 15000 });
    const planText = (await page.locator('[data-v7data-retention-plan-result="1"]').textContent()) || '';
    assert.ok(planText.includes(backup1Id), 'older backup1 is in the retention removal plan');
    assert.ok(planText.includes('nothing deleted yet'));
    const backupsAfterPlan = await apiFetch(page, '/api/v1/v7/backups');
    assert.equal(backupsAfterPlan.body.count, 2, 'planning deletes nothing');
    await scrollToTopOf('[data-v7data-retention-plan-result="1"]');
    await shot('v7-context-backup-ui-desktop-retention.png');

    const dialogsBeforeApply = evidence.dialogs.length;
    await clickForPost('[data-v7data-retention-apply]', '/api/v1/v7/backups/retention/apply', 200);
    await page.waitForFunction((keptId) => document.querySelectorAll('[data-v7data-backup]').length === 1
      && document.querySelector(`[data-v7data-backup="${keptId}"]`) && !document.querySelector('[data-v7data-retention-plan-result]'), backup2Id, { timeout: 15000 });
    const backupsAfterApply = await apiFetch(page, '/api/v1/v7/backups');
    assert.equal(backupsAfterApply.body.count, 1);
    assert.equal(backupsAfterApply.body.backups[0].id, backup2Id);
    assert.ok(evidence.dialogs.slice(dialogsBeforeApply).some((dialog) => dialog.type === 'confirm' && dialog.message.includes('Apply retention')), 'retention apply required a confirm dialog');
    evidence.checks.retention = {
      keepLast: 1, plannedRemoved: [backup1Id], plannedKept: [backup2Id], countAfterPlan: backupsAfterPlan.body.count,
      countAfterApply: backupsAfterApply.body.count, remainingId: backup2Id,
    };

    // ------------------------------------------------------------------
    // 7. Mobile 390×844: collapsed nav, toggle, V7 Data nav focus, zero overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-data-body #v3-v7data-entry-form', { state: 'attached', timeout: 30000 });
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
    assert.equal(await page.locator('[data-v7-data-nav="v7-data"]').isVisible(), true, 'V7 Data entry is reachable in mobile nav');
    await page.locator('[data-v7-data-nav="v7-data"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-data', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-data-nav="v7-data"]').getAttribute('aria-current'), 'true');
    await scrollToTopOf('#v3-settings-v7-data');
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: document.querySelector('#v3-settings-v7-data')?.getBoundingClientRect().width || 0,
        tableWrapperOverflow: (() => { const wrapper = document.querySelector('.v7d-table-wrap'); return wrapper ? wrapper.scrollWidth - wrapper.clientWidth : 0; })(),
      };
    });
    assert.ok(mobileOverflow.view <= 1, `no mobile overflow with the V7 data card focused (${mobileOverflow.view})`);
    assert.ok(mobileOverflow.document <= 1, `no mobile document overflow (${mobileOverflow.document})`);
    await sleep(120);
    await shot('v7-context-backup-ui-mobile.png');
    await scrollToTopOf('[data-v7data-section="entries"]');
    const mobileEntryOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      return { view: view ? view.scrollWidth - view.clientWidth : 0, document: document.documentElement.scrollWidth - window.innerWidth };
    });
    assert.ok(mobileEntryOverflow.view <= 1 && mobileEntryOverflow.document <= 1, 'entry table scrolls inside its wrapper without page overflow');
    await shot('v7-context-backup-ui-mobile-entries.png');
    evidence.checks.mobile = { viewport: '390×844', collapsedByDefault: true, toggleOpened: true, navClickFocusedData: true, overflow: mobileOverflow, entryOverflow: mobileEntryOverflow };

    // ------------------------------------------------------------------
    // 8. Error / console audit (only the pre-existing updates-status 503 baseline).
    // ------------------------------------------------------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer.slice(0, 5))}`);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole.slice(0, 5))}`);
    assert.ok(evidence.consoleErrors.length <= baselineUpdates.length, 'console errors only map to the baseline updates 503s');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    assert.equal(JSON.stringify(evidence).includes(SYNTHETIC_PASSPHRASE), false, 'evidence contains no passphrase value');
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
