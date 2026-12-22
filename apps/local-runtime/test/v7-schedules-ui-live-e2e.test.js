// V7 Schedules UI — opt-in live Chromium E2E against an isolated temp runtime,
// its REAL /api/v1/schedules routes and the gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_SCHEDULES_UI_E2E=1 \
//   SHALL_V7_SCHEDULES_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_SCHEDULES_UI_E2E_EVIDENCE=reports/evidence/v7-schedules-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-schedules-ui-live-e2e.test.js
//
// The proof uses the real /v3 shell, signed-in owner auth, temp in-memory
// SQLite + a fresh temp data dir + a dynamic loopback port. A schedule is
// seeded through POST /api/v1/schedules, then runtime.schedules.tick() queues
// one run so history has real runs/events. The UI then exercises list, search,
// nav, preview, create, PATCH update, pause, resume, skip, history, soft delete
// and includeDeleted through the real routes, at 1440×900 and 390×844.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_SCHEDULES_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_SCHEDULES_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_SCHEDULES_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 Schedules UI E2E: set SHALL_V7_SCHEDULES_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w231schedules.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w231-schedules-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Schedules Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w231-schedules-owner', email: 'w231-schedules-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w231-owner.png',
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
      verifiedAt: new Date().toISOString(), method: 'w231-schedules-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w231-schedules-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w231-schedules-live-verified-identity' },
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

test('V7 Schedules UI live E2E — real Chromium + temp runtime + loopback IdP + real /api/v1/schedules routes', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w231-schedules-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-schedules-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    seams: {
      scheduleNow: 'injected clock (same clock as v7Now); tick() is invoked directly; autoStartScheduler is false',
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
      'Temp in-memory SQLite + a fresh temp data dir + loopback test IdP. The seeded schedule and the UI-created schedule are synthetic; no real owner data, paid provider, external tool or notification delivery is involved.',
      'This e2e invokes the schedule tick directly with autoStartScheduler:false; the opt-in ScheduleExecutor is default OFF (SHALL_SCHEDULE_EXECUTOR not set), so no prompt is dispatched, the schedule API has no webhook field and no external write happens. tick() only materializes a queued run for one real occurrence so history has runs/events to render.',
      'The UI exposes daily/weekly editing only; hourly/monthly rules (API-supported) are listed/read/actioned but not editable in this simple form. Edit sends PATCH with expectedRevision.',
      'Only Chromium desktop 1440×900 and mobile 390×844 viewport emulation are covered; no pixel-diff baseline is asserted.',
      'Pre-existing baseline: Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in a temp runtime without an update root. Those known responses are counted and excluded from the zero-unexpected-error assertion; /api/v1/schedules routes add none.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = ''; let seedId = ''; let newId = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-schedules-ui-live-'));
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
      host: { cpuModel: 'V7 Schedules Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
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
    // 2. Seed one real schedule via POST /api/v1/schedules, then tick once
    //    at its first occurrence so the real history has a queued run/events.
    // ------------------------------------------------------------------
    const seedStartMs = clock.now + 5 * 60 * 1000;
    const seedStart = new Date(seedStartMs);
    const seedRes = await apiFetch(page, '/api/v1/schedules', 'POST', {
      workspaceId: ws, title: 'W231 seeded nightly archive', timezone: 'UTC',
      recurrence: { freq: 'daily', interval: 1, hour: seedStart.getUTCHours(), minute: seedStart.getUTCMinutes() },
      startsAt: seedStart.toISOString(),
      actionSafety: 'safe', overlapPolicy: 'skip', failurePolicy: 'retry', failureMaxRetries: 2,
      missedRunPolicy: 'catch_up_once', instructions: 'W231 seeded schedule — read-only synthetic.',
    });
    assert.equal(seedRes.status, 201, JSON.stringify(seedRes.body));
    seedId = seedRes.body.schedule.id;
    assert.ok(seedId);
    assert.equal(seedRes.body.schedule.nextOccurrences.length, 3);
    const seedOccurrenceId = seedRes.body.schedule.nextOccurrences[0].occurrenceId;
    const beforeTick = await apiFetch(page, '/api/v1/schedules');
    assert.equal(beforeTick.body.total, 1);
    // advance the injected clock to the first occurrence's scheduledFor, then tick.
    clock.now = Date.parse(seedRes.body.schedule.nextOccurrences[0].scheduledFor) + 500;
    const tickSummary = runtime.schedules.tick();
    assert.ok(tickSummary.queued >= 1, `tick queued a due occurrence: ${JSON.stringify(tickSummary)}`);
    const seedHistoryBeforeUi = await apiFetch(page, `/api/v1/schedules/${seedId}/history`);
    assert.equal(seedHistoryBeforeUi.status, 200);
    assert.ok(seedHistoryBeforeUi.body.runs.length >= 1, 'real tick created a queued run');
    assert.ok(seedHistoryBeforeUi.body.runs.some((run) => run.status === 'queued'));
    assert.ok(seedHistoryBeforeUi.body.events.some((event) => event.type === 'queued'));
    assert.ok(seedHistoryBeforeUi.body.occurrences.some((occ) => occ.id === seedOccurrenceId && occ.status === 'queued'));
    evidence.checks.seed = {
      workspaceId: ws, seedId, seedStart: seedRes.body.schedule.startsAt,
      tickSummary, runCount: seedHistoryBeforeUi.body.runs.length,
      runStatus: seedHistoryBeforeUi.body.runs[0].status,
      events: seedHistoryBeforeUi.body.events.map((event) => event.type),
    };

    // ------------------------------------------------------------------
    // 3. Open Settings, find Schedules through search + nav, inspect list.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-schedules', { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-schedules-item="${seedId}"]`, { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-schedules-list="1"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    await page.locator('[data-settings-nav="account"]').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true', null, { timeout: 10000 });

    const initialNav = await page.evaluate(() => ({
      legacy: document.querySelectorAll('[data-settings-nav]').length,
      v7Controls: document.querySelectorAll('[data-v7-settings-nav="v7-controls"]').length,
      v7Data: document.querySelectorAll('[data-v7-data-nav="v7-data"]').length,
      v7Mission: document.querySelectorAll('[data-v7-mission-nav="v7-mission"]').length,
      schedules: document.querySelectorAll('[data-schedules-nav="schedules"]').length,
      canonicalCards: document.querySelectorAll('[data-settings-section]').length,
      group: Boolean(document.querySelector('[data-schedules-nav-group="schedules"]')),
      ownerNote: document.querySelector('[data-schedules-owner-note="1"]')?.textContent || '',
    }));
    assert.equal(initialNav.legacy, 20, 'w202 20-entry sidebar intact');
    assert.equal(initialNav.v7Controls, 1, 'w220 Controls entry intact');
    assert.equal(initialNav.v7Data, 1, 'w224 Data entry intact');
    assert.equal(initialNav.v7Mission, 1, 'w227 Mission entry intact');
    assert.equal(initialNav.schedules, 1, 'one additive Schedules nav entry');
    assert.equal(initialNav.canonicalCards, 15, '15 canonical cards intact');
    assert.equal(initialNav.group, true);
    assert.match(initialNav.ownerNote, /Owner-only/);

    await page.locator('#v3-settings-search').fill('schedules');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="schedules"]');
      const controls = document.querySelector('[data-settings-card="v7-controls"]');
      const nav = document.querySelector('[data-schedules-nav="schedules"]');
      return card && !card.hasAttribute('hidden') && controls?.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    const searchState = await page.evaluate(() => ({
      cardVisible: document.querySelector('[data-settings-card="schedules"]')?.hasAttribute('hidden') === false,
      navVisible: document.querySelector('[data-schedules-nav="schedules"]')?.hasAttribute('hidden') === false,
      accountHidden: document.querySelector('[data-settings-nav="account"]')?.hasAttribute('hidden') === true,
      status: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      navStatus: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
    }));
    assert.match(searchState.status, /matching settings panel/);
    assert.match(searchState.navStatus, /matching/);
    assert.equal(searchState.searchFocused, true, 'search field keeps focus');
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="schedules"]')?.hasAttribute('hidden') === false && document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20, null, { timeout: 10000 });
    await page.locator('[data-schedules-nav="schedules"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-schedules', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-schedules-nav="schedules"]').getAttribute('aria-current'), 'true');
    evidence.checks.searchAndNav = { ...initialNav, search: searchState, navClickFocusedSchedules: true };

    const seededView = await page.evaluate((id) => {
      const row = document.querySelector(`[data-schedules-item="${id}"]`);
      const text = (selector) => row?.querySelector(selector)?.textContent?.trim() || '';
      return {
        rowCount: document.querySelectorAll('[data-schedules-item]').length,
        status: row?.getAttribute('data-schedules-item-status') || '',
        title: text('[data-schedules-item-title="1"]'),
        timezone: text('[data-schedules-timezone="1"]'),
        recurrence: text('[data-schedules-recurrence="1"]'),
        nextCount: row ? row.querySelectorAll('[data-schedules-next-list] [data-schedules-occurrence]').length : 0,
        nextIds: row ? [...row.querySelectorAll('[data-schedules-next-list] [data-schedules-occurrence]')].map((el) => el.getAttribute('data-schedules-occurrence-id')) : [],
        hasPause: Boolean(row?.querySelector('[data-schedules-pause]')),
        hasSkip: Boolean(row?.querySelector('[data-schedules-skip]')),
        hasHistory: Boolean(row?.querySelector('[data-schedules-history]')),
        webhookInputs: document.querySelectorAll('[data-schedules-field="webhook"]').length,
        text: row?.textContent || '',
      };
    }, seedId);
    assert.equal(seededView.rowCount, 1, 'one seeded schedule rendered');
    assert.equal(seededView.status, 'active');
    assert.equal(seededView.title, 'W231 seeded nightly archive');
    assert.equal(seededView.timezone, 'UTC');
    assert.match(seededView.recurrence, /every 1 day\(s\)/);
    assert.equal(seededView.nextCount, 3, 'three next occurrences rendered');
    assert.ok(seededView.nextIds.includes(seedOccurrenceId) === false, 'the queued occurrence is no longer a future occurrence; pending ones remain');
    assert.equal(seededView.hasPause, true);
    assert.equal(seededView.hasSkip, true);
    assert.equal(seededView.hasHistory, true);
    assert.equal(seededView.webhookInputs, 0, 'no invented webhook field is rendered');
    assert.match(seededView.text, /no webhook/i);
    assert.match(seededView.text, /Archive|synthetic/);
    evidence.checks.seededView = seededView;

    await scrollToTopOf('#v3-settings-schedules');
    await sleep(120);
    await shot('v7-schedules-ui-desktop.png');

    // real history read from the seeded schedule: events + queued run visible
    const [seedHistoryRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${seedId}/history` && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator(`[data-schedules-history="${seedId}"]`).click(),
    ]);
    assert.equal(seedHistoryRes.status(), 200);
    await page.waitForSelector(`[data-schedules-history-panel="${seedId}"] [data-schedules-history-runs="1"]`, { state: 'attached', timeout: 20000 });
    const seededHistoryView = await page.evaluate((id) => {
      const panel = document.querySelector(`[data-schedules-history-panel="${id}"]`);
      return {
        events: [...(panel?.querySelectorAll('[data-schedules-history-event]') || [])].map((el) => el.getAttribute('data-schedules-history-event')),
        runs: panel?.querySelectorAll('[data-schedules-history-run]').length || 0,
        runStatuses: [...(panel?.querySelectorAll('[data-schedules-history-run]') || [])].map((el) => el.getAttribute('data-schedules-history-run-status')),
        counts: panel?.querySelector('[data-schedules-history-counts="1"]')?.textContent?.trim() || '',
        occurrences: panel?.querySelectorAll('[data-schedules-history-occurrence]').length || 0,
      };
    }, seedId);
    assert.ok(seededHistoryView.events.includes('created'));
    assert.ok(seededHistoryView.events.includes('queued'));
    assert.ok(seededHistoryView.runs >= 1, 'real queued run is rendered from history');
    assert.ok(seededHistoryView.runStatuses.includes('queued'));
    assert.match(seededHistoryView.counts, /runs 1/);
    evidence.checks.seededHistory = seededHistoryView;
    await scrollToTopOf(`[data-schedules-history-panel="${seedId}"]`);
    await sleep(120);
    await shot('v7-schedules-ui-desktop-seed-history.png');
    await page.locator('[data-schedules-history-close]').click();
    await page.waitForFunction(() => !document.querySelector('[data-schedules-history-panel]'), null, { timeout: 10000 });

    // ------------------------------------------------------------------
    // 4. Fill the simple form, preview 3 dates (stateless), then create.
    // ------------------------------------------------------------------
    const startLocal = await localInputValue(clock.now + 10 * 60 * 1000);
    const expiresLocal = await localInputValue(clock.now + 30 * 24 * 60 * 60 * 1000);
    assert.equal(await page.locator('#v3-schedules-workspace').inputValue(), ws, 'workspace prefilled from the route');
    await page.locator('#v3-schedules-workspace').fill(ws);
    await page.locator('#v3-schedules-title').fill('W231 live daily review');
    await page.locator('#v3-schedules-timezone').fill('UTC');
    await page.locator('#v3-schedules-freq').selectOption('daily');
    await page.locator('#v3-schedules-start').fill(startLocal);
    await page.locator('#v3-schedules-time').fill('01:30');
    await page.locator('#v3-schedules-interval').fill('1');
    await page.locator('#v3-schedules-quiet-start').fill('01:00');
    await page.locator('#v3-schedules-quiet-end').fill('02:00');
    await page.locator('#v3-schedules-expires').fill(expiresLocal);
    await page.locator('#v3-schedules-action-safety').selectOption('safe');
    await page.locator('#v3-schedules-overlap').selectOption('queue');
    await page.locator('#v3-schedules-failure').selectOption('retry');
    await page.locator('#v3-schedules-retries').fill('2');
    await page.locator('#v3-schedules-missed').selectOption('catch_up_once');
    await page.locator('#v3-schedules-instructions').fill('W231 synthetic create via the UI.');

    const [previewRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/preview` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-schedules-preview]').click(),
    ]);
    assert.equal(previewRes.status(), 200);
    const previewRequest = previewRes.request().postDataJSON();
    assert.equal(previewRequest.workspaceId, ws);
    assert.equal(previewRequest.timezone, 'UTC');
    assert.deepEqual(previewRequest.recurrence, { freq: 'daily', interval: 1, hour: 1, minute: 30 });
    assert.deepEqual(previewRequest.quietHours, { start: '01:00', end: '02:00' });
    assert.equal(previewRequest.count, 3);
    assert.equal(previewRequest.startsAt, new Date(startLocal).toISOString());
    assert.equal(previewRequest.expiresAt, new Date(expiresLocal).toISOString());
    assert.equal(Object.prototype.hasOwnProperty.call(previewRequest, 'title'), false, 'stateless preview carries no title');
    assert.equal(Object.prototype.hasOwnProperty.call(previewRequest, 'actorId'), false, 'preview carries no actor');
    await page.waitForSelector('[data-schedules-preview-result="1"][data-schedules-preview-count="3"]', { state: 'attached', timeout: 20000 });
    const previewState = await page.evaluate(() => ({
      count: document.querySelectorAll('[data-schedules-preview-occurrences] [data-schedules-occurrence]').length,
      quietDeferred: [...document.querySelectorAll('[data-schedules-preview-occurrences] [data-schedules-occurrence]')].some((el) => (el.textContent || '').includes('quiet-deferred')),
      localScheduled: [...document.querySelectorAll('[data-schedules-preview-occurrences] [data-schedules-occurrence]')].map((el) => el.textContent || '').join(' '),
      rowsStill: document.querySelectorAll('[data-schedules-item]').length,
      notice: document.querySelector('[data-schedules-action-notice="1"]')?.textContent?.trim() || '',
    }));
    assert.equal(previewState.count, 3, 'three preview dates rendered');
    assert.equal(previewState.quietDeferred, true, 'quiet-deferred preview flag rendered');
    assert.match(previewState.localScheduled, /02:00:00/, 'quiet-deferred local scheduled time rendered');
    assert.equal(previewState.rowsStill, 1, 'preview wrote nothing');
    const afterPreviewList = await apiFetch(page, '/api/v1/schedules');
    assert.equal(afterPreviewList.body.total, 1, 'preview created no schedule');
    evidence.checks.preview = { status: previewRes.status(), request: previewRequest, ...previewState, totalAfterPreview: afterPreviewList.body.total };
    await scrollToTopOf('[data-schedules-preview-result="1"]');
    await sleep(120);
    await shot('v7-schedules-ui-desktop-preview.png');

    const [createRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-schedules-create]').click(),
    ]);
    assert.equal(createRes.status(), 201);
    const createRequest = createRes.request().postDataJSON();
    assert.equal(createRequest.workspaceId, ws);
    assert.equal(createRequest.title, 'W231 live daily review');
    assert.equal(createRequest.timezone, 'UTC');
    assert.deepEqual(createRequest.recurrence, { freq: 'daily', interval: 1, hour: 1, minute: 30 });
    assert.deepEqual(createRequest.quietHours, { start: '01:00', end: '02:00' });
    assert.equal(createRequest.actionSafety, 'safe');
    assert.equal(createRequest.overlapPolicy, 'queue');
    assert.equal(createRequest.failurePolicy, 'retry');
    assert.equal(createRequest.failureMaxRetries, 2);
    assert.equal(createRequest.missedRunPolicy, 'catch_up_once');
    assert.equal(createRequest.instructions, 'W231 synthetic create via the UI.');
    assert.equal(createRequest.startsAt, new Date(startLocal).toISOString());
    assert.equal(createRequest.expiresAt, new Date(expiresLocal).toISOString());
    assert.equal(Object.prototype.hasOwnProperty.call(createRequest, 'actorId'), false, 'create never sends an actor');
    assert.equal(Object.prototype.hasOwnProperty.call(createRequest, 'ownerUserId'), false, 'create never sends an owner');
    newId = (await createRes.json()).schedule.id;
    assert.ok(newId, 'created schedule id returned');
    await page.waitForSelector(`[data-schedules-item="${newId}"]`, { state: 'attached', timeout: 20000 });
    await page.waitForFunction((id) => document.querySelectorAll('[data-schedules-item]').length === 2 && Boolean(document.querySelector(`[data-schedules-item="${id}"]`)), newId, { timeout: 20000 });
    const createdList = await apiFetch(page, '/api/v1/schedules');
    assert.equal(createdList.body.total, 2, 'list re-read shows the created schedule');
    const createdTruth = createdList.body.items.find((item) => item.id === newId);
    assert.ok(createdTruth, 'created schedule is in the real list');
    assert.equal(createdTruth.title, 'W231 live daily review');
    assert.equal(createdTruth.status, 'active');
    assert.equal(createdTruth.revision, 1);
    assert.equal(createdTruth.nextOccurrences.length, 3);
    evidence.checks.create = { status: createRes.status(), request: createRequest, newId, revision: createdTruth.revision, nextOccurrences: createdTruth.nextOccurrences.length };

    // ------------------------------------------------------------------
    // 5. Edit through PATCH with expectedRevision, then pause / resume /
    //    skip next through the real POST routes with native confirms.
    // ------------------------------------------------------------------
    await page.locator(`[data-schedules-edit="${newId}"]`).click();
    await page.waitForSelector('[data-schedules-editing="1"]', { state: 'attached', timeout: 10000 });
    assert.equal(await page.locator('#v3-schedules-title').inputValue(), 'W231 live daily review');
    assert.equal(await page.locator('#v3-schedules-time').inputValue(), '01:30');
    assert.equal(await page.locator('#v3-schedules-workspace').isDisabled(), true, 'workspace input is disabled on update');
    await page.locator('#v3-schedules-title').fill('W231 live daily review (edited)');
    const [patchRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${newId}` && res.request().method() === 'PATCH', { timeout: 20000 }),
      page.locator('[data-schedules-create]').click(),
    ]);
    assert.equal(patchRes.status(), 200);
    const patchRequest = patchRes.request().postDataJSON();
    assert.equal(patchRequest.expectedRevision, 1);
    assert.equal(patchRequest.title, 'W231 live daily review (edited)');
    assert.equal(Object.prototype.hasOwnProperty.call(patchRequest, 'workspaceId'), false, 'workspace is immutable on update');
    assert.deepEqual(patchRequest.recurrence, { freq: 'daily', interval: 1, hour: 1, minute: 30 });
    await page.waitForFunction(({ id }) => (document.querySelector(`[data-schedules-item="${id}"] [data-schedules-item-title="1"]`)?.textContent || '').includes('(edited)'), { id: newId }, { timeout: 20000 });
    const afterEdit = await apiFetch(page, '/api/v1/schedules');
    const editedTruth = afterEdit.body.items.find((item) => item.id === newId);
    assert.equal(editedTruth.revision, 2);
    assert.equal(editedTruth.title, 'W231 live daily review (edited)');
    evidence.checks.update = { status: patchRes.status(), request: patchRequest, revision: editedTruth.revision, title: editedTruth.title };

    const [pauseRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${newId}/pause` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator(`[data-schedules-pause="${newId}"]`).click(),
    ]);
    assert.equal(pauseRes.status(), 200);
    assert.deepEqual(pauseRes.request().postDataJSON(), { expectedRevision: 2 });
    await page.waitForFunction((id) => document.querySelector(`[data-schedules-item="${id}"]`)?.getAttribute('data-schedules-item-status') === 'paused', newId, { timeout: 20000 });
    let truth = await apiFetch(page, '/api/v1/schedules');
    assert.equal(truth.body.items.find((item) => item.id === newId).status, 'paused');
    assert.equal(truth.body.items.find((item) => item.id === newId).revision, 3);
    evidence.checks.pause = { status: pauseRes.status(), request: pauseRes.request().postDataJSON(), revision: 3, uiStatus: 'paused' };

    const [resumeRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${newId}/resume` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator(`[data-schedules-resume="${newId}"]`).click(),
    ]);
    assert.equal(resumeRes.status(), 200);
    assert.deepEqual(resumeRes.request().postDataJSON(), { expectedRevision: 3 });
    await page.waitForFunction((id) => document.querySelector(`[data-schedules-item="${id}"]`)?.getAttribute('data-schedules-item-status') === 'active', newId, { timeout: 20000 });
    truth = await apiFetch(page, '/api/v1/schedules');
    const resumed = truth.body.items.find((item) => item.id === newId);
    assert.equal(resumed.status, 'active');
    assert.equal(resumed.revision, 4);
    const occurrenceToSkip = resumed.nextOccurrences[0].occurrenceId;
    assert.ok(occurrenceToSkip);
    evidence.checks.resume = { status: resumeRes.status(), request: resumeRes.request().postDataJSON(), revision: 4, uiStatus: 'active' };

    const [skipRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${newId}/skip` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator(`[data-schedules-skip="${newId}"]`).click(),
    ]);
    assert.equal(skipRes.status(), 200);
    assert.deepEqual(skipRes.request().postDataJSON(), { occurrenceId: occurrenceToSkip, expectedRevision: 4 });
    const skipBody = await skipRes.json();
    assert.equal(skipBody.occurrence.status, 'skipped');
    await page.waitForFunction(({ id, occ }) => !document.querySelector(`[data-schedules-item="${id}"] [data-schedules-next-list] [data-schedules-occurrence-id="${occ}"]`), { id: newId, occ: occurrenceToSkip }, { timeout: 20000 });
    truth = await apiFetch(page, '/api/v1/schedules');
    const skippedTruth = truth.body.items.find((item) => item.id === newId);
    assert.equal(skippedTruth.revision, 4, 'real ScheduleService.skip() leaves the schedule revision unchanged');
    assert.equal(skippedTruth.nextOccurrences.some((occ) => occ.occurrenceId === occurrenceToSkip), false);
    assert.ok(evidence.dialogs.some((dialog) => dialog.type === 'confirm' && dialog.message.includes(occurrenceToSkip)), 'skip confirm named the occurrenceId');
    evidence.checks.skip = { status: skipRes.status(), request: skipRes.request().postDataJSON(), revision: 4, skipped: occurrenceToSkip, occurrenceStatus: skipBody.occurrence.status };

    // ------------------------------------------------------------------
    // 6. History after mutations: events created/updated/paused/resumed/
    //    skipped, then soft delete + includeDeleted and readable history.
    // ------------------------------------------------------------------
    const [historyAfterRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${newId}/history` && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator(`[data-schedules-history="${newId}"]`).click(),
    ]);
    assert.equal(historyAfterRes.status(), 200);
    await page.waitForSelector(`[data-schedules-history-panel="${newId}"] [data-schedules-history-events="1"]`, { state: 'attached', timeout: 20000 });
    const historyAfterView = await page.evaluate((id) => {
      const panel = document.querySelector(`[data-schedules-history-panel="${id}"]`);
      return {
        events: [...(panel?.querySelectorAll('[data-schedules-history-event]') || [])].map((el) => el.getAttribute('data-schedules-history-event')),
        occurrenceStatuses: [...(panel?.querySelectorAll('[data-schedules-history-occurrence]') || [])].map((el) => el.getAttribute('data-schedules-history-occurrence-status')),
        runsText: panel?.querySelector('[data-schedules-history-runs-empty="1"]')?.textContent?.trim() || '',
      };
    }, newId);
    for (const required of ['created', 'updated', 'paused', 'resumed', 'skipped']) {
      assert.ok(historyAfterView.events.includes(required), `history UI shows the ${required} event`);
    }
    assert.ok(historyAfterView.occurrenceStatuses.includes('skipped'), 'history UI shows the skipped occurrence');
    assert.ok(historyAfterView.runsText.length > 0, 'empty runs state is explained honestly for a schedule with no queued runs');
    evidence.checks.historyAfterMutations = historyAfterView;
    await scrollToTopOf(`[data-schedules-history-panel="${newId}"]`);
    await sleep(120);
    await shot('v7-schedules-ui-desktop-history.png');

    const [deleteRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules/${newId}` && res.request().method() === 'DELETE', { timeout: 20000 }),
      page.locator(`[data-schedules-delete="${newId}"]`).click(),
    ]);
    assert.equal(deleteRes.status(), 200);
    assert.deepEqual(deleteRes.request().postDataJSON(), { expectedRevision: 4 });
    const deleteBody = await deleteRes.json();
    assert.equal(deleteBody.deleted, true);
    await page.waitForFunction((id) => !document.querySelector(`[data-schedules-item="${id}"]`), newId, { timeout: 20000 });
    truth = await apiFetch(page, '/api/v1/schedules');
    assert.equal(truth.body.total, 1, 'soft-deleted schedule leaves the default list');
    assert.equal(truth.body.items.some((item) => item.id === newId), false);
    const deletedHistory = await apiFetch(page, `/api/v1/schedules/${newId}/history`);
    assert.equal(deletedHistory.status, 200, 'history stays readable after soft delete');
    assert.ok(deletedHistory.body.events.some((event) => event.type === 'deleted'));
    await page.waitForFunction((id) => Boolean(document.querySelector(`[data-schedules-history-panel="${id}"]`)) && (document.querySelector(`[data-schedules-history-panel="${id}"]`)?.textContent || '').includes('deleted'), newId, { timeout: 20000 });
    evidence.checks.delete = { status: deleteRes.status(), request: deleteRes.request().postDataJSON(), deleted: deleteBody.deleted, totalAfterDelete: truth.body.total, historyReadable: true };

    // includeDeleted GET + deleted row with no mutation controls, then untick.
    const [includeDeletedRes] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules?includeDeleted=1` && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator('#v3-schedules-include-deleted').check(),
    ]);
    assert.equal(includeDeletedRes.status(), 200);
    await page.waitForSelector(`[data-schedules-item="${newId}"][data-schedules-item-status="deleted"]`, { state: 'attached', timeout: 20000 });
    const deletedView = await page.evaluate((id) => {
      const row = document.querySelector(`[data-schedules-item="${id}"]`);
      return {
        status: row?.getAttribute('data-schedules-item-status') || '',
        hasDelete: Boolean(row?.querySelector('[data-schedules-delete]')),
        hasPause: Boolean(row?.querySelector('[data-schedules-pause]')),
        hasResume: Boolean(row?.querySelector('[data-schedules-resume]')),
        hasEdit: Boolean(row?.querySelector('[data-schedules-edit]')),
        text: row?.textContent || '',
      };
    }, newId);
    assert.equal(deletedView.status, 'deleted');
    assert.equal(deletedView.hasDelete, false);
    assert.equal(deletedView.hasPause, false);
    assert.equal(deletedView.hasResume, false);
    assert.equal(deletedView.hasEdit, false);
    await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/schedules` && res.request().method() === 'GET', { timeout: 20000 }),
      page.locator('#v3-schedules-include-deleted').uncheck(),
    ]);
    await page.waitForFunction((id) => !document.querySelector(`[data-schedules-item="${id}"]`), newId, { timeout: 20000 });
    evidence.checks.includeDeleted = { ...deletedView, returnedToDefaultList: true };

    // ------------------------------------------------------------------
    // 7. Mobile 390×844: collapsed nav, toggle, Schedules nav focus, no overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-schedules-item="${seedId}"]`, { state: 'attached', timeout: 30000 });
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
    assert.equal(await page.locator('[data-schedules-nav="schedules"]').isVisible(), true, 'schedules entry reachable in mobile nav');
    await page.locator('[data-schedules-nav="schedules"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-schedules', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-schedules-nav="schedules"]').getAttribute('aria-current'), 'true');
    await scrollToTopOf('#v3-settings-schedules');
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const card = document.querySelector('#v3-settings-schedules');
      const codes = [...document.querySelectorAll('#v3-settings-schedules code')];
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: card?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
        widestCodeOverflow: codes.reduce((max, el) => Math.max(max, el.scrollWidth - el.clientWidth), 0),
      };
    });
    assert.ok(mobileOverflow.view <= 1, `no mobile overflow with schedules card focused (${mobileOverflow.view})`);
    assert.ok(mobileOverflow.document <= 1, `no mobile document overflow (${mobileOverflow.document})`);
    assert.ok(mobileOverflow.cardWidth <= mobileOverflow.viewportWidth, 'schedules card fits the phone viewport');
    await sleep(120);
    await shot('v7-schedules-ui-mobile.png');
    await scrollToTopOf('[data-schedules-form="1"]');
    const mobileFormOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        formWidth: document.querySelector('[data-schedules-form="1"]')?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
      };
    });
    assert.ok(mobileFormOverflow.view <= 1, `no mobile overflow over the schedule form (${mobileFormOverflow.view})`);
    assert.ok(mobileFormOverflow.document <= 1, `no mobile document overflow over the form (${mobileFormOverflow.document})`);
    assert.ok(mobileFormOverflow.formWidth <= mobileFormOverflow.viewportWidth, 'schedule form fits the phone viewport');
    await sleep(120);
    await shot('v7-schedules-ui-mobile-form.png');
    evidence.checks.mobile = {
      viewport: '390×844', collapsedByDefault: true, toggleOpened: true, navClickFocusedSchedules: true,
      overflow: mobileOverflow, formOverflow: mobileFormOverflow,
    };

    // ------------------------------------------------------------------
    // 8. Error / console audit (only the pre-existing updates-status 503).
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
