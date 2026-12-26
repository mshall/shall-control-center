// W865 — opt-in live Chromium smoke for the usageCoverage notice inside the
// real Outcome Economics view.
//
// Run explicitly (default is skipped):
//   SHALL_W865_USAGE_COVERAGE_UI_E2E=1 \
//   SHALL_W865_USAGE_COVERAGE_UI_E2E_SCREENSHOT_DIR=reports/evidence/outcome-usage-coverage-ui-r248 \
//   SHALL_W865_USAGE_COVERAGE_UI_E2E_EVIDENCE=reports/evidence/outcome-usage-coverage-ui-r248/live-smoke.json \
//   node --test apps/local-runtime/test/w865-usage-coverage-ui-live-e2e.test.js
//
// Scope: a fresh temp in-memory runtime + temp data dir + dynamic loopback
// port. The real w863 analytics/usage responses are produced from synthetic
// in-memory rows: two API-shaped valid rows, four direct-SQL legacy poisoned
// rows (2^53 integer, text, fractional, overflowing amount), one valid
// outcome, plus 1001 valid rows in a separate truncated project. No real,
// production, provider or credential data is used; the browser loads only
// 127.0.0.1. Bounded UI smoke, not a full L4 run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_W865_USAGE_COVERAGE_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W865_USAGE_COVERAGE_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W865_USAGE_COVERAGE_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live W865 usage coverage UI smoke: set SHALL_W865_USAGE_COVERAGE_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(predicate, label, tries = 200) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await sleep(50);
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

const INSERT_USAGE_SQL = `INSERT INTO resource_usage
  (id, project_id, prompt_id, agent, provider, model, role, task_type, cost_class, amount_usd,
   allocation_method, tokens_input, tokens_output, duration_ms, retry_count, evidence, recorded_at, created_by, created_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
function insertUsageRow(runtime, projectId, id, overrides = {}) {
  const row = {
    agent: 'valid-agent', provider: 'valid-provider', model: 'valid-model', role: null, taskType: null,
    costClass: 'actual_billed', amountUsd: 0.01, allocationMethod: null, tokensInput: 1, tokensOutput: 1,
    durationMs: 10, retryCount: 0, evidence: 'W865 synthetic row', recordedAt: '2026-12-20T12:00:00.000Z',
    ...overrides,
  };
  runtime.db.prepare(INSERT_USAGE_SQL).run(
    id, projectId, null, row.agent, row.provider, row.model, row.role, row.taskType, row.costClass,
    row.amountUsd, row.allocationMethod, row.tokensInput, row.tokensOutput, row.durationMs,
    row.retryCount, row.evidence, row.recordedAt, 'owner', '2026-12-20T12:00:00.000Z',
  );
}

test('W865 live smoke (opt-in): real w863 coverage responses render the warning in Outcome Economics', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(REPO_ROOT, SCREENSHOT_DIR_RAW) : '';
  const evidencePath = EVIDENCE_RAW ? resolve(REPO_ROOT, EVIDENCE_RAW) : '';
  const evidence = {
    schema: 'w865.usage-coverage-ui.live-smoke.v1',
    startedAt: new Date().toISOString(),
    syntheticOnly: true, live: true, realBackend: true,
    requests: [], outcomeRequests: [], screenshots: [], pageErrors: [], consoleErrors: [], serverErrors: [],
    checks: {}, seeded: {},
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w865-usage-coverage-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.port = port;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = 'w865-usage-coverage-owner@shall.test';
    process.env.SHALL_OWNER_NAME = 'W865 Usage Coverage Live Owner';
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const workspaceId = runtime.bootstrap?.workspaceId;
    assert.ok(workspaceId, 'bootstrap workspace exists');
    evidence.workspaceId = workspaceId;
    const createProject = async (name) => {
      const res = await fetch(`${base}/api/v1/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, name }) });
      const text = await res.text();
      assert.equal(res.status, 201, `synthetic project created: ${text.slice(0, 300)}`);
      return JSON.parse(text).project;
    };
    const partialProject = await createProject('W865 synthetic partial coverage');
    const cleanProject = await createProject('W865 synthetic clean coverage');
    const truncatedProject = await createProject('W865 synthetic truncated coverage');
    evidence.projects = { partial: partialProject.id, clean: cleanProject.id, truncated: truncatedProject.id };

    const { OutcomeEconomicsService } = await import('../../../packages/shall-product/src/outcomeEconomics.js');
    const svc = new OutcomeEconomicsService(runtime.db);

    // Valid partial-project rows: two usage records + one verified outcome.
    svc.recordUsage({ projectId: partialProject.id, costClass: 'actual_billed', amountUsd: 1.25, tokensInput: 123456, tokensOutput: 654321, durationMs: 100, retryCount: 1, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent', evidence: 'W865 synthetic valid usage v1', recordedAt: '2026-12-20T10:00:00.000Z' });
    svc.recordUsage({ projectId: partialProject.id, costClass: 'incremental_spend', amountUsd: 0.5, tokensInput: 20, tokensOutput: 7, retryCount: 0, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent', evidence: 'W865 synthetic valid usage v2', recordedAt: '2026-12-20T11:00:00.000Z' });
    svc.recordOutcome({ projectId: partialProject.id, outcomeType: 'verified_feature', agent: 'valid-agent', provider: 'valid-provider', model: 'valid-model', evidence: 'W865 synthetic verified outcome evidence', verifiedBy: 'independent-reviewer', occurredAt: '2026-12-20T11:30:00.000Z' });

    // Four direct-SQL legacy poisoned rows: never valid, never shown raw.
    insertUsageRow(runtime, partialProject.id, 'ru_w865_legacy_int', { agent: 'w865-poison-agent', provider: 'w865-poison-provider', model: 'w865-poison-model', tokensInput: 2 ** 53, evidence: 'w865-poison-evidence-int', recordedAt: '2026-12-20T12:00:00.000Z' });
    insertUsageRow(runtime, partialProject.id, 'ru_w865_legacy_text', { agent: 'w865-poison-agent', tokensInput: 'abc', evidence: 'w865-poison-evidence-text', recordedAt: '2026-12-20T12:01:00.000Z' });
    insertUsageRow(runtime, partialProject.id, 'ru_w865_legacy_fraction', { agent: 'w865-poison-agent', tokensOutput: 1.5, evidence: 'w865-poison-evidence-fraction', recordedAt: '2026-12-20T12:02:00.000Z' });
    insertUsageRow(runtime, partialProject.id, 'ru_w865_legacy_amount', { agent: 'w865-poison-agent', amountUsd: 1e308, evidence: 'w865-poison-evidence-amount', recordedAt: '2026-12-20T12:03:00.000Z' });

    // Clean project: one valid usage row, zero invalid.
    svc.recordUsage({ projectId: cleanProject.id, costClass: 'actual_billed', amountUsd: 2, tokensInput: 100, tokensOutput: 50, retryCount: 0, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent', evidence: 'W865 synthetic clean usage', recordedAt: '2026-12-20T10:00:00.000Z' });

    // Truncated project: 1001 valid rows -> includedRows 1000, usableRows 1001, truncated true.
    runtime.db.exec('BEGIN');
    try {
      for (let i = 0; i < 1001; i += 1) insertUsageRow(runtime, truncatedProject.id, `ru_w865_trunc_${i}`, { evidence: 'W865 synthetic truncated row', recordedAt: '2026-12-20T10:00:00.000Z' });
      runtime.db.exec('COMMIT');
    } catch (error) { runtime.db.exec('ROLLBACK'); throw error; }
    evidence.seeded = { partial: { validUsage: 2, invalidUsage: 4, outcomes: 1 }, clean: { validUsage: 1, invalidUsage: 0 }, truncated: { validUsage: 1001 } };

    const analyticsFor = async (projectId) => {
      const res = await fetch(`${base}/api/v1/outcome-economics/analytics?projectId=${encodeURIComponent(projectId)}`);
      assert.equal(res.status, 200, `analytics ${projectId} is 200`);
      return res.json();
    };
    const partialAnalytics = await analyticsFor(partialProject.id);
    const cleanAnalytics = await analyticsFor(cleanProject.id);
    const truncatedAnalytics = await analyticsFor(truncatedProject.id);
    evidence.api = {
      partialUsageCoverage: partialAnalytics.usageCoverage,
      cleanUsageCoverage: cleanAnalytics.usageCoverage,
      truncatedUsageCoverage: truncatedAnalytics.usageCoverage,
      partialUsageRecords: partialAnalytics.usage.records,
      partialPaidCostPerVerifiedOutcome: partialAnalytics.paidCostPerVerifiedOutcome,
      partialDataLimitations: partialAnalytics.dataLimitations,
    };
    assert.deepEqual(
      { totalRows: partialAnalytics.usageCoverage.totalRows, usableRows: partialAnalytics.usageCoverage.usableRows, invalidRows: partialAnalytics.usageCoverage.invalidRows, includedRows: partialAnalytics.usageCoverage.includedRows, truncated: partialAnalytics.usageCoverage.truncated, partial: partialAnalytics.usageCoverage.partial },
      { totalRows: 6, usableRows: 2, invalidRows: 4, includedRows: 2, truncated: false, partial: true },
    );
    assert.equal(partialAnalytics.dataLimitations.invalidUsageRows, 4);
    assert.equal(cleanAnalytics.usageCoverage.partial, false);
    assert.equal(cleanAnalytics.usageCoverage.invalidRows, 0);
    assert.equal(truncatedAnalytics.usageCoverage.usableRows, 1001);
    assert.equal(truncatedAnalytics.usageCoverage.includedRows, 1000);
    assert.equal(truncatedAnalytics.usageCoverage.truncated, true);

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('response', (r) => { if (r.status() >= 400) evidence.serverErrors.push(`${r.status()} ${r.url()}`); });
    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/api/v1/outcome-economics/')) {
        const parsed = new URL(url);
        evidence.outcomeRequests.push({ method: request.method(), path: parsed.pathname, query: parsed.search });
      }
    });

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name), fullPage: true });
      evidence.screenshots.push(name);
    };
    const outcomeUrl = (projectId) => `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=outcomes&projectId=${encodeURIComponent(projectId)}`;
    const outcomeRequestsOf = (kind) => evidence.outcomeRequests.filter((r) => r.path === `/api/v1/outcome-economics/${kind}`);

    // ---------------------------------------------------------------------
    // Partial project (EN, 1440): notice present + counts + no leaked poison
    // ---------------------------------------------------------------------
    await page.goto(outcomeUrl(partialProject.id), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#oe-usage-coverage', { state: 'attached', timeout: 30000 });
    await page.waitForFunction(() => document.body.innerText.includes('Cost classes'), null, { timeout: 30000 });
    await page.waitForFunction(() => document.body.innerText.includes('Token accounting'), null, { timeout: 30000 });
    await sleep(1200);
    assert.equal(outcomeRequestsOf('analytics').length, 1, 'one analytics GET');
    assert.equal(outcomeRequestsOf('outcomes').length, 1, 'one outcomes GET');
    assert.equal(outcomeRequestsOf('usage').length, 1, 'one usage GET');
    assert.equal(outcomeRequestsOf('token-accounting').length, 1, 'one token accounting GET');
    const requestCountBefore = evidence.outcomeRequests.length;

    const partial = await page.evaluate(() => {
      const notice = document.querySelector('#oe-usage-coverage');
      const field = (name) => {
        const wrap = notice?.querySelector(`[data-oe-uc-field="${name}"]`);
        const value = wrap?.querySelector('dd')?.innerText?.trim() || '';
        return { text: value, dataValue: wrap?.querySelector('[data-oe-uc-value]')?.getAttribute('data-oe-uc-value') || null, flag: wrap?.querySelector('[data-oe-uc-flag]')?.getAttribute('data-oe-uc-flag') || null };
      };
      const body = document.body.innerText;
      return {
        hasNotice: Boolean(notice),
        withinView: Boolean(document.querySelector('#v3-view #oe-usage-coverage')),
        role: notice?.getAttribute('role') || null,
        ariaLive: notice?.getAttribute('aria-live') || null,
        heading: notice?.querySelector('.oe-uc-title')?.innerText?.trim() || '',
        noticeText: notice?.innerText || '',
        badge: notice?.querySelector('[data-oe-uc-badge]')?.innerText?.trim() || '',
        stats: Object.fromEntries(['totalRows', 'usableRows', 'invalidRows', 'includedRows', 'maxRows', 'partial', 'truncated'].map((name) => [name, field(name)])),
        warningItems: notice ? notice.querySelectorAll('[data-oe-uc-warning]').length : 0,
        warningsMore: notice?.querySelector('[data-oe-uc-warnings-more]')?.innerText?.trim() || '',
        numDirection: [...(notice?.querySelectorAll('.oe-uc-num') || [])].map((n) => n.getAttribute('dir')),
        codeDirection: [...(notice?.querySelectorAll('code') || [])].map((n) => n.getAttribute('dir')),
        bodyHasPoisonValue: body.includes('9007199254740992'),
        bodyHasPoisonAgent: body.includes('w865-poison-agent'),
        bodyHasPoisonProvider: body.includes('w865-poison-provider'),
        bodyHasPoisonEvidence: body.includes('w865-poison-evidence'),
        normalizedOccurrences: (body.match(/could not be normalized/g) || []).length,
        bodyHasBaselineNote: body.includes('Missing/unavailable cost data is never fabricated'),
        bodyHasLegacyCostClasses: body.includes('Cost classes'),
        bodyHasTokenSection: body.includes('Token accounting'),
        bodyHasVerifiedOutcomeEvent: body.includes('Verified outcome events'),
        bodyHasValidAttribution: body.includes('valid-agent') && body.includes('valid-model'),
        bodyHasExcludedInvalidNote: body.includes('Stored legacy invalid rows remain in the database'),
        overflow: (() => { const b = notice.getBoundingClientRect(); return { left: b.left, right: b.right, width: window.innerWidth, scroll: notice.scrollWidth > notice.clientWidth + 1 }; })(),
      };
    });
    evidence.checks.partial = {
      hasNotice: partial.hasNotice, withinView: partial.withinView, role: partial.role, ariaLive: partial.ariaLive,
      heading: partial.heading, badge: partial.badge, stats: partial.stats, warningItems: partial.warningItems,
      normalizedOccurrences: partial.normalizedOccurrences, overflow: partial.overflow,
    };
    assert.equal(partial.hasNotice, true, 'usageCoverage notice rendered');
    assert.equal(partial.withinView, true, 'notice is inside the existing Outcome Economics view');
    assert.equal(partial.role, 'status', 'status role (text, not colour-only)');
    assert.equal(partial.ariaLive, 'polite');
    assert.equal(partial.heading, 'Usage coverage is partial');
    assert.ok(partial.badge.includes('Warning'), 'text-labelled warning badge');
    assert.equal(partial.stats.totalRows.text, '6');
    assert.equal(partial.stats.totalRows.dataValue, '6');
    assert.equal(partial.stats.usableRows.text, '2');
    assert.equal(partial.stats.invalidRows.text, '4');
    assert.equal(partial.stats.includedRows.text, '2');
    assert.equal(partial.stats.maxRows.text, '1,000');
    assert.equal(partial.stats.partial.flag, 'true');
    assert.equal(partial.stats.truncated.flag, 'false');
    assert.equal(partial.warningItems, 1, 'one deduplicated server warning');
    assert.ok(partial.noticeText.includes('Invalid rows are excluded and not counted'), 'exclusion explanation visible');
    assert.ok(partial.noticeText.includes('Stored legacy invalid rows remain in the database'), 'stored-legacy note visible');
    assert.ok(partial.noticeText.includes('does not repair, delete or guess them'), 'no-guess note visible');
    assert.ok(partial.noticeText.includes('4 resource_usage row(s) matched this scope'), 'server warning text visible');
    assert.equal(partial.noticeText.includes('123456'), false, 'no valid input-token value inside the notice');
    assert.equal(partial.noticeText.includes('654321'), false, 'no valid output-token value inside the notice');
    assert.equal(partial.noticeText.includes('w865-poison'), false, 'no invalid-row attribution inside the notice');
    assert.equal(partial.noticeText.includes('9007199254740992'), false, 'no invalid raw value inside the notice');
    assert.equal(partial.bodyHasPoisonValue, false, 'raw 2^53 value never reaches the page');
    assert.equal(partial.bodyHasPoisonAgent, false, 'invalid-row attribution is not shown');
    assert.equal(partial.bodyHasPoisonProvider, false, 'invalid-row provider is not shown');
    assert.equal(partial.bodyHasPoisonEvidence, false, 'invalid-row evidence is not shown');
    assert.equal(partial.normalizedOccurrences, 1, 'partial warning appears once (dataLimitations duplicate removed)');
    assert.equal(partial.bodyHasBaselineNote, true, 'legacy dataLimitations baseline note kept');
    assert.equal(partial.bodyHasLegacyCostClasses, true);
    assert.equal(partial.bodyHasTokenSection, true);
    assert.equal(partial.bodyHasVerifiedOutcomeEvent, true);
    assert.equal(partial.bodyHasValidAttribution, true);
    assert.equal(partial.bodyHasExcludedInvalidNote, true);
    assert.equal(partial.numDirection.every((d) => d === 'ltr'), true, 'numbers are LTR-isolated');
    assert.equal(partial.codeDirection.every((d) => d === 'ltr'), true, 'code flags are LTR-isolated');
    assert.equal(partial.overflow.scroll, false, 'notice does not overflow at 1440');
    assert.ok(partial.overflow.right <= partial.overflow.width + 1);
    await shot('desktop-1440-outcome-usage-coverage-partial-en.png');

    // No polling / extra outcome request after the initial render.
    await sleep(900);
    assert.equal(evidence.outcomeRequests.length, requestCountBefore, 'no polling or extra outcome-economics request');
    assert.equal(outcomeRequestsOf('analytics').length, 1);
    assert.equal(outcomeRequestsOf('usage').length, 1);

    // ---------------------------------------------------------------------
    // Arabic + RTL, desktop 1440
    // ---------------------------------------------------------------------
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#oe-usage-coverage', { state: 'attached', timeout: 30000 });
    await page.waitForFunction(() => document.body.innerText.includes('Cost classes'), null, { timeout: 30000 });
    await sleep(500);
    const arabic = await page.evaluate(() => {
      const notice = document.querySelector('#oe-usage-coverage');
      const b = notice.getBoundingClientRect();
      return {
        htmlDir: document.documentElement.dir,
        noticeDir: notice.getAttribute('dir'),
        noticeLang: notice.getAttribute('lang'),
        hasArabicHeading: notice.innerText.includes('تغطية الاستخدام جزئية'),
        hasArabicTotal: notice.innerText.includes('إجمالي الصفوف'),
        hasArabicInvalid: notice.innerText.includes('صفوف غير صالحة (مستبعدة)'),
        hasArabicWarning: notice.innerText.includes('تحذيرات الخادم'),
        hasEnglishTotalRow: notice.innerText.includes('Total rows'),
        numDir: notice.querySelector('.oe-uc-num')?.getAttribute('dir') || null,
        overflowScroll: notice.scrollWidth > notice.clientWidth + 1,
        right: b.right, width: window.innerWidth,
      };
    });
    evidence.checks.arabic = arabic;
    assert.equal(arabic.htmlDir, 'rtl', 'document is RTL in Arabic locale');
    assert.equal(arabic.noticeDir, 'rtl');
    assert.equal(arabic.noticeLang, 'ar');
    assert.equal(arabic.hasArabicHeading, true);
    assert.equal(arabic.hasArabicTotal, true);
    assert.equal(arabic.hasArabicInvalid, true);
    assert.equal(arabic.hasArabicWarning, true);
    assert.equal(arabic.hasEnglishTotalRow, false, 'Arabic labels are not English fallbacks');
    assert.equal(arabic.numDir, 'ltr', 'numeric tokens stay LTR inside the RTL notice');
    assert.equal(arabic.overflowScroll, false, 'Arabic notice does not overflow at 1440');
    await shot('desktop-1440-outcome-usage-coverage-partial-ar.png');

    // ---------------------------------------------------------------------
    // Mobile 390 in Arabic: no horizontal overflow
    // ---------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const mobile = await page.evaluate(() => {
      const notice = document.querySelector('#oe-usage-coverage');
      const b = notice.getBoundingClientRect();
      const stats = notice.querySelector('.oe-uc-stats');
      return {
        width: window.innerWidth,
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        noticeScroll: notice.scrollWidth - notice.clientWidth,
        noticeRight: b.right,
        statsColumns: stats ? getComputedStyle(stats).gridTemplateColumns.split(' ').length : 0,
      };
    });
    evidence.checks.mobile = mobile;
    assert.equal(mobile.width, 390);
    assert.ok(mobile.docScroll <= 1, 'document has no horizontal scroll at 390');
    assert.ok(mobile.noticeScroll <= 1, 'notice has no horizontal scroll at 390');
    assert.ok(mobile.noticeRight <= mobile.width + 1, 'notice stays inside the 390px viewport');
    await shot('mobile-390-outcome-usage-coverage-partial-ar.png');

    // ---------------------------------------------------------------------
    // Clean project: no notice, legacy layout retained
    // ---------------------------------------------------------------------
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));
    await page.goto(outcomeUrl(cleanProject.id), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.innerText.includes('Cost classes'), null, { timeout: 30000 });
    await sleep(800);
    const clean = await page.evaluate(() => {
      const body = document.body.innerText;
      return {
        noticeCount: document.querySelectorAll('#oe-usage-coverage, [data-oe-usage-coverage]').length,
        hasPartialText: body.includes('Usage coverage is partial'),
        hasCostClasses: body.includes('Cost classes'),
        hasBaselineNote: body.includes('Missing/unavailable cost data is never fabricated'),
        hasTokenSection: body.includes('Token accounting'),
        hasValidUsage: body.includes('valid-agent'),
      };
    });
    evidence.checks.clean = clean;
    assert.equal(clean.noticeCount, 0, 'clean project shows no usageCoverage notice');
    assert.equal(clean.hasPartialText, false);
    assert.equal(clean.hasCostClasses, true);
    assert.equal(clean.hasBaselineNote, true);
    assert.equal(clean.hasTokenSection, true);
    assert.equal(clean.hasValidUsage, true);
    await shot('desktop-1440-outcome-usage-coverage-clean-en.png');

    // ---------------------------------------------------------------------
    // Truncated project: truncated=true notice with maxRows
    // ---------------------------------------------------------------------
    await page.goto(outcomeUrl(truncatedProject.id), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#oe-usage-coverage', { state: 'attached', timeout: 30000 });
    await page.waitForFunction(() => document.body.innerText.includes('Cost classes'), null, { timeout: 30000 });
    await sleep(500);
    const truncated = await page.evaluate(() => {
      const notice = document.querySelector('#oe-usage-coverage');
      const field = (name) => {
        const wrap = notice?.querySelector(`[data-oe-uc-field="${name}"]`);
        return { text: wrap?.querySelector('dd')?.innerText?.trim() || '', value: wrap?.querySelector('[data-oe-uc-value]')?.getAttribute('data-oe-uc-value') || null, flag: wrap?.querySelector('[data-oe-uc-flag]')?.getAttribute('data-oe-uc-flag') || null };
      };
      return {
        text: notice?.innerText || '',
        usableRows: field('usableRows'), includedRows: field('includedRows'), maxRows: field('maxRows'), truncated: field('truncated'),
        hasTruncatedNote: Boolean(notice?.querySelector('[data-oe-uc-truncated-note]')),
        hasInvalidNote: Boolean(notice?.querySelector('[data-oe-uc-invalid-note]')),
      };
    });
    evidence.checks.truncated = truncated;
    assert.equal(truncated.usableRows.text, '1,001');
    assert.equal(truncated.usableRows.value, '1001');
    assert.equal(truncated.includedRows.text, '1,000');
    assert.equal(truncated.includedRows.value, '1000');
    assert.equal(truncated.maxRows.text, '1,000');
    assert.equal(truncated.truncated.flag, 'true');
    assert.equal(truncated.hasTruncatedNote, true);
    assert.equal(truncated.hasInvalidNote, false, 'no invalid-rows note when invalidRows is 0');
    assert.ok(truncated.text.includes('Usable rows were truncated'));
    await shot('desktop-1440-outcome-usage-coverage-truncated-en.png');

    assert.equal(evidence.pageErrors.length, 0, 'no page errors');
    assert.equal(evidence.consoleErrors.length, 0, 'no console errors');
    assert.equal(evidence.serverErrors.length, 0, 'no HTTP >= 400 responses during the smoke');
    evidence.ok = true;
    writeEvidence();
    t.diagnostic(`W865 live smoke ok: screenshots=${evidence.screenshots.length}, outcomeRequests=${evidence.outcomeRequests.length}`);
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
