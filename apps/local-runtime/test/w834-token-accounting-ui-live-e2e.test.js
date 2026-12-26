// W834 — opt-in live Chromium smoke for the read-only token accounting card
// inside the real Outcome Economics view.
//
// Run explicitly (default is skipped):
//   SHALL_W834_TOKEN_ACCOUNTING_UI_E2E=1 \
//   SHALL_W834_TOKEN_ACCOUNTING_UI_E2E_SCREENSHOT_DIR=reports/evidence/token-accounting-ui-r239 \
//   SHALL_W834_TOKEN_ACCOUNTING_UI_E2E_EVIDENCE=reports/evidence/token-accounting-ui-r239/live-smoke.json \
//   node --test apps/local-runtime/test/w834-token-accounting-ui-live-e2e.test.js
//
// Scope: a fresh temp in-memory runtime + temp data dir + dynamic loopback port.
// The w833-owned `/api/v1/outcome-economics/token-accounting` route is not in
// this worktree yet, so the browser request is answered by a Playwright route
// with a SYNTHETIC w833-shaped `shall.tokenAccounting.api.v1` view. The
// adjacent analytics/outcomes/usage endpoints are the real local runtime
// responses for an empty in-memory project. No production data, provider,
// credential or external network is used; no mutation route is called for the
// token accounting view. This is a bounded UI live smoke, not a full L4 run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_W834_TOKEN_ACCOUNTING_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W834_TOKEN_ACCOUNTING_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W834_TOKEN_ACCOUNTING_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live W834 token accounting UI smoke: set SHALL_W834_TOKEN_ACCOUNTING_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(predicate, label, tries = 150) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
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

// Synthetic w833-shaped `shall.tokenAccounting.api.v1` view. Numbers are
// invented test fixtures; they are not real usage. `cachedInputTokens` /
// `reasoningTokens` are null with fieldCoverage.recordsWithValue 0, matching
// the w833 contract where those fields are unavailable today.
const COVERAGE_FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens', 'expandedTotalTokens'];
function coverage(recordsWithValue, records) {
  const out = {};
  for (const field of COVERAGE_FIELDS) {
    const counted = ['inputTokens', 'outputTokens', 'totalTokens'].includes(field) ? recordsWithValue : 0;
    out[field] = { recordsWithValue: counted, recordsWithoutValue: records - counted, available: counted > 0 };
  }
  return out;
}
function syntheticView(generatedAt) {
  const bucket = (records, inputTokens, outputTokens, totalTokens) => ({
    records, byProvenance: { measured: records, estimated: 0, unavailable: 0 },
    inputTokens, outputTokens, totalTokens, expandedTotalTokens: totalTokens,
    cachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null,
    recordsWithoutTokenCounts: 0, recordsWithExpandedTotal: records,
    fieldCoverage: coverage(records, records),
  });
  const measured = bucket(5, 1000, 500, 1500);
  const estimated = bucket(2, 50, 20, 70);
  const unavailable = {
    records: 3, byProvenance: { measured: 0, estimated: 0, unavailable: 3 },
    inputTokens: null, outputTokens: null, totalTokens: null, expandedTotalTokens: null,
    cachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null,
    recordsWithoutTokenCounts: 3, recordsWithExpandedTotal: 0, fieldCoverage: coverage(0, 3),
  };
  const combined = {
    records: 10, byProvenance: { measured: 5, estimated: 2, unavailable: 3 },
    inputTokens: 1050, outputTokens: 520, totalTokens: 1570, expandedTotalTokens: 1570,
    cachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null,
    recordsWithoutTokenCounts: 3, recordsWithExpandedTotal: 7, fieldCoverage: coverage(7, 10),
  };
  return {
    schema: 'shall.tokenAccounting.api.v1',
    generatedAt,
    scope: { projectId: 'synthetic_project', workspaceId: 'synthetic_workspace' },
    window: { from: '2026-11-26T06:00:00.000Z', to: '2026-12-26T06:00:00.000Z', windowDays: 30, field: 'recordedAt', bounds: 'inclusive' },
    source: {
      table: 'resource_usage', totalRows: 12, usableRows: 12, invalidRows: 0, totalRowsInWindow: 10,
      includedRows: 10, truncated: false, rowsOutsideWindow: 2,
      excluded: { beforeFrom: 2, afterTo: 0, afterCutoff: 0, undated: 0 },
    },
    recordsWithCounts: 7,
    recordsWithoutTokenCounts: 3,
    provenance: { measured: 5, estimated: 2, unavailable: 3 },
    provenanceSemantics: {
      providerReported: false, appRecorded: true,
      measured: 'numeric token counts recorded on a resource_usage row; NOT provider-verified',
      estimated: 'cost_class local_estimated',
      unavailable: 'cost_class unavailable or no token counts recorded',
      note: 'No provider API or invoice was consulted.',
    },
    totals: {
      records: 10, byProvenance: { measured: 5, estimated: 2, unavailable: 3 },
      measured, estimated, unavailable, combined, overlapRiskRecords: 0, warnings: {},
    },
    fieldCoverage: coverage(7, 10),
    groups: {
      byProvider: [{ key: 'synthetic-provider', records: 5, measured, estimated: { ...estimated, records: 0 }, combined: { records: 5, recordsWithoutTokenCounts: 0, totalTokens: 1500 } }],
      byDevice: [{ key: 'unknown', records: 10, measured, estimated, combined }],
      byPeriod: [
        { key: '2026-12-24', records: 2, measured: bucket(2, 400, 200, 600), combined: { records: 2, recordsWithoutTokenCounts: 0, totalTokens: 600 } },
        { key: '2026-12-25', records: 3, measured: bucket(3, 600, 300, 900), combined: { records: 3, recordsWithoutTokenCounts: 0, totalTokens: 900 } },
      ],
    },
    tokensPerSuccessfulTask: { status: 'insufficient_data', value: null, insufficientReasons: ['no_successful_tasks', 'no_measured_token_counts'] },
    limitations: ['Synthetic fixture — provider token fields differ by vendor and API version.'],
    notes: ['Synthetic fixture — no provider token usage recorded.'],
  };
}

test('W834 live Chromium smoke — Outcome Economics token accounting card (synthetic w833-shaped view), Refresh, Arabic RTL, mobile fit', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'w834-token-accounting-ui-live-smoke', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W834_BRANCH || null, head: process.env.SHALL_W834_HEAD || null,
    mode: 'local-only; temp in-memory runtime; synthetic w833-shaped tokenAccounting view via Playwright route; no production data',
    route: '/api/v1/outcome-economics/token-accounting',
    routeServedBy: 'playwright route fulfil with a SYNTHETIC shall.tokenAccounting.api.v1 view — w833 route is not merged in this worktree',
    synthetic: true,
    requests: [], checks: {}, screenshots: [], pageErrors: [], consoleErrors: [], serverErrors: [],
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w834-token-accounting-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.port = port;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = 'w834-token-accounting-owner@shall.test';
    process.env.SHALL_OWNER_NAME = 'W834 Token Accounting Live Owner';
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // Synthetic scope only: the bootstrap workspace + one project in the in-memory DB.
    const workspaceId = runtime.bootstrap?.workspaceId;
    assert.ok(workspaceId, "bootstrap workspace exists");
    let res = await fetch(`${base}/api/v1/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, name: 'W834 synthetic token accounting' }) });
    const pjText = await res.text();
    assert.equal(res.status, 201, `synthetic project created: ${pjText.slice(0, 300)}`);
    const project = JSON.parse(pjText).project;
    evidence.workspaceId = workspaceId; evidence.projectId = project.id;

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('response', (r) => { if (r.status() >= 400) evidence.serverErrors.push(`${r.status()} ${r.url()}`); });

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.locator('#oe-ta-section').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshotDir, name), fullPage: true });
      evidence.screenshots.push(name);
    };

    const generatedAt = new Date().toISOString();
    const envelope = { ok: true, schema: 'shall.tokenAccounting.api.v1', view: syntheticView(generatedAt) };
    let routeCalls = 0;
    await page.route(/\/api\/v1\/outcome-economics\/token-accounting/, async (route) => {
      const request = route.request();
      routeCalls += 1;
      evidence.requests.push({
        method: request.method(), url: request.url(),
        sameOrigin: new URL(request.url()).origin === base,
        accept: request.headers().accept || '',
        secFetchSite: request.headers()['sec-fetch-site'] || '',
      });
      if (request.method() !== 'GET') { await route.abort(); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope) });
    });
    const otherOutcomeRequests = [];
    page.on('request', (request) => {
      const url = request.url();
      if (/\/api\/v1\/outcome-economics\//.test(url) && !/\/token-accounting/.test(url)) otherOutcomeRequests.push(`${request.method()} ${url}`);
    });

    // Unconfigured local runtime = the legacy local single owner (the adjacent
    // Outcome Economics routes are allowed the same way).
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=outcomes&projectId=${encodeURIComponent(project.id)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#oe-ta-section', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-oe-ta="view"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => routeCalls >= 1, 'token accounting request');
    assert.equal(routeCalls, 1, 'exactly one token-accounting GET on view open');
    assert.equal(evidence.requests[0].method, 'GET');
    assert.equal(evidence.requests[0].sameOrigin, true);
    assert.match(evidence.requests[0].url, new RegExp(`projectId=${encodeURIComponent(project.id)}`));

    const initial = await page.evaluate(() => {
      const section = document.querySelector('#oe-ta-section');
      const body = document.querySelector('#oe-ta-body');
      const metric = (field, prov) => section.querySelector(`[data-oe-ta-metric="${field}"][data-oe-ta-provenance="${prov}"]`);
      return {
        hasSection: Boolean(section),
        text: section.innerText,
        withinView: Boolean(document.querySelector('#v3-view #oe-ta-section')),
        refresh: section.querySelector('#oe-ta-refresh')?.outerHTML || '',
        windowDays: section.querySelector('[data-oe-ta-window-days]')?.textContent?.trim(),
        included: section.querySelector('[data-oe-ta-included-rows]')?.textContent?.trim(),
        truncated: section.querySelector('[data-oe-ta-truncated-flag]')?.textContent?.trim(),
        measuredInput: metric('inputTokens', 'measured')?.innerText || '',
        cached: metric('cachedInputTokens', 'measured')?.innerText || '',
        cachedUnavailable: metric('cachedInputTokens', 'measured')?.getAttribute('data-oe-ta-unavailable'),
        reasoningUnavailable: metric('reasoningTokens', 'measured')?.getAttribute('data-oe-ta-unavailable'),
        combinedPresent: Boolean(section.querySelector('[data-oe-ta-bucket="combined"]')),
        ariaBusy: body?.getAttribute('aria-busy'),
        overflow: (() => { const b = section.getBoundingClientRect(); return { left: b.left, right: b.right, width: window.innerWidth, scroll: section.scrollWidth > section.clientWidth + 1 }; })(),
      };
    });
    evidence.checks.initial = {
      hasSection: initial.hasSection, withinView: initial.withinView, windowDays: initial.windowDays,
      included: initial.included, truncated: initial.truncated, cachedUnavailable: initial.cachedUnavailable,
      reasoningUnavailable: initial.reasoningUnavailable, combinedPresent: initial.combinedPresent,
      overflow: initial.overflow,
    };
    assert.equal(initial.hasSection, true, 'token accounting section exists');
    assert.equal(initial.withinView, true, 'section is inside the existing Outcome Economics view');
    assert.ok(initial.text.includes('Token accounting'));
    assert.ok(initial.text.includes('Read-only'));
    assert.ok(initial.text.includes('Vanthor app-recorded usage only'));
    assert.ok(initial.text.includes('resource_usage'));
    assert.equal(initial.windowDays, '30');
    assert.equal(initial.included, '10');
    assert.equal(initial.truncated, 'no');
    assert.ok(initial.measuredInput.includes('1,000'), 'measured input value rendered');
    assert.ok(initial.measuredInput.includes('recorded on 5 of 5 records'));
    assert.equal(initial.cachedUnavailable, '1', 'cached tokens are explicitly unavailable');
    assert.ok(initial.cached.includes('Unavailable — not recorded'));
    assert.equal(initial.cached.includes('data-oe-ta-value'), false);
    assert.equal(initial.reasoningUnavailable, '1', 'reasoning tokens are explicitly unavailable');
    assert.equal(initial.combinedPresent, true, 'combined bucket is separately labelled');
    assert.ok(initial.refresh.includes('type="button"'));
    assert.ok(initial.refresh.includes('data-oe-ta-refresh="1"'));
    assert.equal(initial.overflow.scroll, false, 'section does not overflow horizontally at 1440');
    assert.ok(initial.overflow.right <= initial.overflow.width + 1);
    assert.equal(evidence.pageErrors.length, 0, 'no page errors');
    await shot('desktop-1440-token-accounting-en.png');

    // Keyboard-accessible Refresh: focus the button, press Enter. One more GET.
    const analyticsBefore = otherOutcomeRequests.length;
    await page.locator('#oe-ta-refresh').focus();
    const focused = await page.evaluate(() => document.activeElement?.id);
    assert.equal(focused, 'oe-ta-refresh', 'Refresh is focusable');
    await page.keyboard.press('Enter');
    await waitFor(() => routeCalls >= 2, 'Refresh token accounting request');
    await page.waitForFunction(() => document.querySelector('#oe-ta-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
    assert.equal(routeCalls, 2, 'Refresh adds exactly one GET');
    assert.equal(otherOutcomeRequests.length, analyticsBefore, 'Refresh does not reload analytics/outcomes/usage');
    await sleep(900);
    assert.equal(routeCalls, 2, 'no polling after Refresh');
    evidence.checks.refresh = { focused, routeCallsAfter: routeCalls, otherOutcomeRequests: otherOutcomeRequests.length };

    // Arabic locale is applied at init from the persisted locale; reload the
    // same Outcome Economics URL. This is the normal locale path, not a
    // module-scope test backdoor.
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-oe-ta="view"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => routeCalls >= 3, 'Arabic token accounting request');
    const arabic = await page.evaluate(() => {
      const section = document.querySelector('#oe-ta-section');
      return {
        htmlDir: document.documentElement.dir,
        lang: section.getAttribute('lang'),
        dir: section.getAttribute('dir'),
        hasArabicTitle: section.innerText.includes('محاسبة الرموز'),
        hasArabicInput: section.innerText.includes('رموز الإدخال'),
        hasArabicUnavailable: section.innerText.includes('غير متاح — غير مسجَّل'),
        refreshText: section.querySelector('#oe-ta-refresh')?.innerText?.trim(),
        overflow: (() => { const b = section.getBoundingClientRect(); return { left: b.left, right: b.right, width: window.innerWidth, scroll: section.scrollWidth > section.clientWidth + 1 }; })(),
      };
    });
    evidence.checks.arabic = arabic;
    assert.equal(arabic.htmlDir, 'rtl', 'document is RTL in Arabic locale');
    assert.equal(arabic.lang, 'ar');
    assert.equal(arabic.dir, 'rtl');
    assert.equal(arabic.hasArabicTitle, true);
    assert.equal(arabic.hasArabicInput, true);
    assert.equal(arabic.hasArabicUnavailable, true);
    assert.equal(arabic.refreshText, 'تحديث');
    assert.equal(arabic.overflow.scroll, false, 'Arabic section does not overflow horizontally at 1440');
    await shot('desktop-1440-token-accounting-ar.png');

    // Mobile 390px width: no horizontal overflow and Refresh remains reachable.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const mobile = await page.evaluate(() => {
      const section = document.querySelector('#oe-ta-section');
      const button = section.querySelector('#oe-ta-refresh');
      const b = section.getBoundingClientRect();
      return {
        width: window.innerWidth,
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        sectionScroll: section.scrollWidth - section.clientWidth,
        left: b.left, right: b.right,
        buttonVisible: Boolean(button) && button.getBoundingClientRect().width > 0,
        buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
        kpiColumns: (() => { const k = section.querySelector('.oe-ta-kpis'); return k ? getComputedStyle(k).gridTemplateColumns.split(' ').length : 0; })(),
      };
    });
    evidence.checks.mobile = mobile;
    assert.equal(mobile.width, 390);
    assert.ok(mobile.sectionScroll <= 1, 'section has no horizontal scroll at 390px');
    assert.ok(mobile.right <= mobile.width + 1, 'section stays inside the 390px viewport');
    assert.equal(mobile.buttonVisible, true, 'Refresh stays visible on mobile');
    assert.ok(mobile.buttonHeight >= 36, 'Refresh keeps a usable touch target on mobile');
    await shot('mobile-390-token-accounting-ar.png');

    assert.equal(evidence.pageErrors.length, 0, 'no page errors across locale/mobile views');
    assert.equal(evidence.consoleErrors.length, 0, 'no console errors across locale/mobile views');
    assert.equal(evidence.serverErrors.length, 0, 'no HTTP >= 400 responses during the smoke');

    evidence.ok = true;
    writeEvidence();
    t.diagnostic(`W834 live smoke ok: routeCalls=${routeCalls}, screenshots=${evidence.screenshots.length}`);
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
