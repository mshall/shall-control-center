// W844 — opt-in live Chromium smoke for the read-only "Budget forecast" card
// inside the real V7 Controls "Budget & hard limits" Settings section.
//
// Run explicitly (default is skipped):
//   SHALL_W844_BUDGET_FORECAST_UI_E2E=1 \
//   SHALL_W844_BUDGET_FORECAST_UI_E2E_SCREENSHOT_DIR=reports/evidence/budget-forecast-ui-r242 \
//   SHALL_W844_BUDGET_FORECAST_UI_E2E_EVIDENCE=reports/evidence/budget-forecast-ui-r242/live-smoke.json \
//   node --test apps/local-runtime/test/w844-budget-forecast-ui-live-e2e.test.js
//
// Scope: one fresh temp in-memory runtime + temp data dir + dynamic loopback
// port. The first visit reads the REAL w842 route against an empty project ->
// real 200 availability no_budget (no fabricated numbers). The OK / Arabic /
// mobile states then use a Playwright route that answers the same URL with a
// SYNTHETIC w842-shaped `shall.budgetForecast.api.v1` view built by the real
// W842 builder from a synthetic local snapshot. No production data, provider,
// credential, pricing/FX lookup or external network is used, and no mutation
// route is called for the forecast view. This is a bounded UI smoke, not L4.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBudgetForecastQuery, buildBudgetForecastView } from '../src/budgetForecastApi.js';

const RUN_LIVE = process.env.SHALL_W844_BUDGET_FORECAST_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W844_BUDGET_FORECAST_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W844_BUDGET_FORECAST_UI_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W844 budget forecast UI smoke: set SHALL_W844_BUDGET_FORECAST_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const ROUTE = '/api/v1/v7/budget/forecast';
const SCHEMA = 'shall.budgetForecast.api.v1';
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(predicate, label, tries = 200) {
  for (let i = 0; i < tries; i += 1) {
    if (await predicate()) return;
    await sleep(100);
  }
  assert.fail(`timed out waiting for ${label}`);
}
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

// SYNTHETIC w842-shaped view builder fixture — local test data only.
const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const T = (text) => Date.parse(text);
function syntheticView() {
  const parsed = parseBudgetForecastQuery(new URLSearchParams('projectId=p1'));
  const authority = {
    kind: 'legacy-budget-ledger', stateSchema: 'shall.budgetLedger.state.v1', currency: 'USD', timezone: 'UTC',
    budgets: [
      { id: 'budget-alpha', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Daily + monthly project cap', dailyMinor: 500, monthlyMinor: 10000, dailyTokens: 1000, monthlyTokens: 1000, dailyTimeMs: 3600000 },
      { id: 'budget-beta', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Second node (must not be summed)', dailyMinor: 3000, monthlyMinor: 3000, dailyTokens: 5000, monthlyTokens: 5000 },
    ],
    usage: [
      { id: 'u1', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 8000, tokens: 600, at: T('2026-12-05T06:00:00.000Z') },
      { id: 'u2', kind: 'measured', scope: { projectId: 'p1' }, category: 'review', amountMinor: 2000, tokens: 200, at: T('2026-12-20T12:00:00.000Z') },
      { id: 'u3', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 500, tokens: 300, at: T('2026-12-26T06:00:00.000Z') },
    ],
    totalBudgetRows: 2, unknownResolutions: {},
  };
  return buildBudgetForecastView({
    project: { id: 'p1', workspaceId: 'w1' }, authority, ownerUserId: 'owner-1', nowMs: NOW_MS, query: parsed.query,
  });
}

test('W844 live Chromium smoke — budget forecast in the real V7 budget Settings section (real no_budget + synthetic OK/ar/mobile), Refresh, no polling, 390 fit', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'w844-budget-forecast-ui-live-smoke', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W844_BRANCH || null, head: process.env.SHALL_W844_HEAD || null,
    mode: 'local-only; temp in-memory runtime; real w842 route for empty-project no_budget; SYNTHETIC w842-shaped view via Playwright route for OK/ar/mobile',
    route: ROUTE,
    realBackendNoBudget: { routeServedBy: 'real w842 route in the temp runtime', synthetic: false },
    syntheticOk: { routeServedBy: 'playwright route fulfil with a SYNTHETIC shall.budgetForecast.api.v1 view built by the real W842 builder', synthetic: true },
    requests: [], checks: {}, screenshots: [], pageErrors: [], consoleErrors: [], serverErrors: [], budgetServerErrors: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let tempBase = '';
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w844-budget-forecast-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.port = port;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = 'w844-budget-forecast-owner@shall.test';
    process.env.SHALL_OWNER_NAME = 'W844 Budget Forecast Live Owner';
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const workspaceId = runtime.bootstrap?.workspaceId;
    assert.ok(workspaceId, 'bootstrap workspace exists');
    let res = await fetch(`${base}/api/v1/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, name: 'W844 synthetic budget forecast' }) });
    const pjText = await res.text();
    assert.equal(res.status, 201, `synthetic project created: ${pjText.slice(0, 300)}`);
    const project = JSON.parse(pjText).project;
    evidence.workspaceId = workspaceId; evidence.projectId = project.id;

    // The real w842 route on an empty project returns 200 no_budget (honest).
    const direct = await fetch(`${base}${ROUTE}?projectId=${encodeURIComponent(project.id)}`);
    const directText = await direct.text();
    const directJson = JSON.parse(directText);
    evidence.realBackendNoBudget.directStatus = direct.status;
    evidence.realBackendNoBudget.cacheControl = direct.headers.get('cache-control');
    evidence.realBackendNoBudget.availability = directJson?.view?.availability?.status || null;
    evidence.realBackendNoBudget.schema = directJson?.schema || null;
    assert.equal(direct.status, 200, directText.slice(0, 300));
    assert.equal(directJson.schema, SCHEMA);
    assert.equal(directJson.view.availability.status, 'no_budget');
    assert.equal(direct.headers.get('cache-control'), 'no-store');
    assert.equal(directJson.view.forecasts.length, 0);

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('response', (r) => {
      if (r.status() >= 400) {
        evidence.serverErrors.push(`${r.status()} ${r.url()}`);
        if (r.url().includes(ROUTE)) evidence.budgetServerErrors.push(`${r.status()} ${r.url()}`);
      }
    });

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      // The Settings view is a long internal scroll container; bring the card's
      // top into view and capture the real 1440/390 viewport (not a 22k page).
      await page.evaluate(() => {
        const section = document.querySelector('#v3-budget-forecast');
        if (!section) return;
        const scroller = document.querySelector('#v3-view');
        if (scroller && scroller.scrollHeight > scroller.clientHeight) {
          // The Settings view scrolls inside #v3-view with CSS smooth scrolling;
          // force an instant jump so the viewport evidence shows the card top.
          const previous = scroller.style.scrollBehavior;
          scroller.style.scrollBehavior = 'auto';
          scroller.scrollTop = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
          scroller.style.scrollBehavior = previous;
        } else {
          section.scrollIntoView({ block: 'start' });
        }
      });
      await sleep(250);
      await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
      evidence.screenshots.push(name);
    };

    const forecastRequests = [];
    page.on('request', (request) => {
      if (request.url().includes(ROUTE)) forecastRequests.push({ method: request.method(), url: request.url() });
    });

    // ---- 1. REAL backend no_budget through the real Settings view ----------
    const settingsUrl = `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=settings&projectId=${encodeURIComponent(project.id)}`;
    evidence.settingsUrl = settingsUrl;
    await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-budget-forecast', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-budget-forecast [data-bf-availability="no_budget"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => forecastRequests.length >= 1, 'real no_budget forecast GET');
    await sleep(900);
    assert.equal(forecastRequests.length, 1, 'exactly one real forecast GET on Settings open');
    assert.equal(forecastRequests[0].method, 'GET');
    assert.equal(new URL(forecastRequests[0].url).searchParams.get('projectId'), project.id);

    const realState = await page.evaluate(() => {
      const section = document.querySelector('#v3-budget-forecast');
      const body = section.querySelector('#bf-body');
      const inV7Budget = Boolean(section.closest('[data-v7-section="budget"]'));
      const inView = Boolean(document.querySelector('#v3-view #v3-budget-forecast'));
      return {
        inV7Budget, inView,
        text: body.innerText.replace(/\s+/g, ' ').trim(),
        availability: section.querySelector('[data-bf-availability]')?.getAttribute('data-bf-availability'),
        cards: section.querySelectorAll('[data-bf-forecast="1"]').length,
        kpis: section.querySelectorAll('[data-bf-kpi]').length,
        refreshOuter: section.querySelector('#bf-refresh')?.outerHTML || '',
        overflow: (() => { const b = section.getBoundingClientRect(); return { scroll: section.scrollWidth - section.clientWidth, left: b.left, right: b.right, width: window.innerWidth }; })(),
      };
    });
    evidence.checks.realNoBudget = { inV7Budget: realState.inV7Budget, inView: realState.inView, availability: realState.availability, cards: realState.cards, kpis: realState.kpis };
    assert.equal(realState.inV7Budget, true, 'card lives inside the existing V7 budget section');
    assert.equal(realState.inView, true, 'card lives inside the existing Settings view');
    assert.equal(realState.availability, 'no_budget');
    assert.ok(realState.text.includes('No stored budget in the active authority covers this project'));
    assert.equal(realState.cards, 0, 'no forecast card for no_budget');
    assert.equal(realState.kpis, 0, 'no fabricated KPI numbers');
    assert.equal(realState.text.includes('0.00 USD'), false);
    assert.match(realState.refreshOuter, /^<button[^>]*type="button"/);
    assert.match(realState.refreshOuter, /data-bf-refresh="1"/);
    assert.equal(realState.overflow.scroll <= 1, true, 'no horizontal overflow at 1440');
    evidence.checks.realNoBudgetRefreshButton = realState.refreshOuter.slice(0, 300);
    await shot('desktop-1440-budget-forecast-real-no-budget-en.png');

    // ---- 2. SYNTHETIC w842-shaped OK view for visual/flow states ----------
    const envelope = { ok: true, schema: SCHEMA, view: syntheticView() };
    evidence.syntheticOk.forecastCount = envelope.view.forecasts.length;
    evidence.syntheticOk.availability = envelope.view.availability.status;
    evidence.syntheticOk.triggeredAlerts = envelope.view.alerts.triggeredCount;
    assert.equal(envelope.view.availability.status, 'ok');
    let syntheticCalls = 0;
    await page.route(/\/api\/v1\/v7\/budget\/forecast/, async (route) => {
      const request = route.request();
      syntheticCalls += 1;
      evidence.requests.push({
        method: request.method(), url: request.url(),
        sameOrigin: new URL(request.url()).origin === base,
        accept: request.headers().accept || '',
        secFetchSite: request.headers()['sec-fetch-site'] || '',
      });
      if (request.method() !== 'GET') { await route.abort(); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope) });
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-budget-forecast [data-bf="view"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-budget-forecast [data-bf-availability="ok"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => syntheticCalls >= 1, 'synthetic OK forecast GET');
    await sleep(600);
    assert.equal(syntheticCalls, 1, 'exactly one synthetic GET on reload/open');
    assert.equal(evidence.requests[0].method, 'GET');
    assert.equal(evidence.requests[0].sameOrigin, true);
    assert.match(evidence.requests[0].url, new RegExp(`projectId=${encodeURIComponent(project.id)}`));

    const okState = await page.evaluate(() => {
      const section = document.querySelector('#v3-budget-forecast');
      const body = section.querySelector('#bf-body');
      return {
        text: body.innerText.replace(/\s+/g, ' ').trim(),
        availability: section.querySelector('[data-bf-availability]')?.getAttribute('data-bf-availability'),
        cards: section.querySelectorAll('[data-bf-forecast="1"]').length,
        mainCards: section.querySelectorAll('[data-bf-cards="1"] > [data-bf-forecast="1"]').length,
        more: Boolean(section.querySelector('[data-bf-more="1"]')),
        advisory: body.innerText.includes('advisory only — no automatic stop'),
        alpha: body.innerText.includes('Daily + monthly project cap'),
        sourceInsideBudget: Boolean(section.closest('[data-v7-section="budget"]')),
        ariaBusy: body.getAttribute('aria-busy'),
        overflow: (() => { const b = section.getBoundingClientRect(); return { scroll: section.scrollWidth - section.clientWidth, left: b.left, right: b.right, width: window.innerWidth }; })(),
      };
    });
    evidence.checks.syntheticOk = { availability: okState.availability, cards: okState.cards, mainCards: okState.mainCards, more: okState.more, advisory: okState.advisory, sourceInsideBudget: okState.sourceInsideBudget };
    assert.equal(okState.availability, 'ok');
    assert.ok(okState.cards >= 8, 'all returned forecast cards rendered (6 + details remainder)');
    assert.equal(okState.mainCards, 6, 'first page is bounded to six cards');
    assert.equal(okState.more, true, 'remaining cards live in one no-fetch details');
    assert.equal(okState.advisory, true, 'advisory-only wording visible');
    assert.equal(okState.alpha, true, 'budget label rendered from the synthetic view');
    assert.equal(okState.sourceInsideBudget, true, 'still inside the existing V7 budget section');
    assert.equal(okState.ariaBusy, 'false');
    assert.ok(okState.text.includes('OK — projection available'));
    assert.ok(okState.text.includes('heuristic (not a statistical guarantee)'));
    assert.ok(okState.text.includes('Period (UTC instants)'));
    assert.equal(okState.overflow.scroll <= 1, true, 'no horizontal overflow at 1440');
    await shot('desktop-1440-budget-forecast-synthetic-ok-en.png');

    // Keyboard-accessible Refresh: focus the button, press Enter. One more GET.
    await page.locator('#bf-refresh').focus();
    const focused = await page.evaluate(() => document.activeElement?.id);
    assert.equal(focused, 'bf-refresh', 'Refresh is focusable');
    await page.keyboard.press('Enter');
    await waitFor(() => syntheticCalls >= 2, 'Refresh forecast GET');
    await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
    assert.equal(syntheticCalls, 2, 'Refresh adds exactly one GET');
    await sleep(1300);
    assert.equal(syntheticCalls, 2, 'no polling after Refresh');
    evidence.checks.refresh = { focused, callsAfter: syntheticCalls };

    // ---- 3. Arabic RTL (normal persisted-locale reload) --------------------
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-budget-forecast [data-bf="view"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => syntheticCalls >= 3, 'Arabic forecast GET');
    const arabic = await page.evaluate(() => {
      const section = document.querySelector('#v3-budget-forecast');
      const b = section.getBoundingClientRect();
      return {
        htmlDir: document.documentElement.dir,
        lang: section.getAttribute('lang'), dir: section.getAttribute('dir'),
        hasArabicTitle: section.innerText.includes('توقّع الميزانية'),
        hasArabicAdvisory: section.innerText.includes('استشارية فقط — بلا إيقاف تلقائي'),
        refreshText: section.querySelector('#bf-refresh')?.innerText?.trim(),
        timeDir: section.querySelector('time')?.getAttribute('dir'),
        overflow: { scroll: section.scrollWidth - section.clientWidth, left: b.left, right: b.right, width: window.innerWidth },
      };
    });
    evidence.checks.arabic = arabic;
    assert.equal(arabic.htmlDir, 'rtl');
    assert.equal(arabic.lang, 'ar');
    assert.equal(arabic.dir, 'rtl');
    assert.equal(arabic.hasArabicTitle, true);
    assert.equal(arabic.hasArabicAdvisory, true);
    assert.equal(arabic.refreshText, 'تحديث');
    assert.equal(arabic.timeDir, 'ltr', 'UTC instants stay LTR inside the RTL card');
    assert.equal(arabic.overflow.scroll <= 1, true, 'no horizontal overflow at 1440 in Arabic');
    await shot('desktop-1440-budget-forecast-synthetic-ok-ar.png');

    // ---- 4. Mobile 390px: card fits and Refresh stays reachable -----------
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(400);
    const mobile = await page.evaluate(() => {
      const section = document.querySelector('#v3-budget-forecast');
      const button = section.querySelector('#bf-refresh');
      const b = section.getBoundingClientRect();
      const k = section.querySelector('.bf-kpis');
      return {
        width: window.innerWidth,
        sectionScroll: section.scrollWidth - section.clientWidth,
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        left: b.left, right: b.right,
        buttonVisible: Boolean(button) && button.getBoundingClientRect().width > 0,
        buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
        kpiColumns: k ? getComputedStyle(k).gridTemplateColumns.split(' ').length : 0,
      };
    });
    evidence.checks.mobile = mobile;
    assert.equal(mobile.width, 390);
    assert.equal(mobile.sectionScroll <= 1, true, 'section has no horizontal scroll at 390px');
    assert.equal(mobile.right <= mobile.width + 1, true, 'section stays inside the 390px viewport');
    assert.equal(mobile.buttonVisible, true, 'Refresh stays visible on mobile');
    assert.equal(mobile.buttonHeight >= 36, true, 'Refresh keeps a usable touch target');
    assert.equal(mobile.kpiColumns <= 2, true, 'KPI grid collapses at phone width');
    await shot('mobile-390-budget-forecast-synthetic-ok-ar.png');

    assert.equal(evidence.pageErrors.length, 0, 'no page errors across the smoke');
    assert.equal(evidence.budgetServerErrors.length, 0, 'no HTTP >= 400 response on the forecast route');
    assert.equal(evidence.requests.some((r) => r.method !== 'GET'), false, 'only GETs were sent to the forecast route');

    evidence.ok = true;
    writeEvidence();
    t.diagnostic(`W844 live smoke ok: syntheticCalls=${syntheticCalls}, screenshots=${evidence.screenshots.length}`);
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    try { if (server) { server.close(); await once(server, 'close'); } } catch { /* ignore */ }
    try { if (runtime && typeof runtime.close === 'function') await runtime.close(); } catch { /* ignore */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* ignore */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    writeEvidence();
  }
});
