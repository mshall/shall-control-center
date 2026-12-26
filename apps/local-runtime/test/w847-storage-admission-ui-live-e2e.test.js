// W847 — opt-in live Chromium smoke for the read-only "Storage admission"
// card inside the real V7 Controls "Budget & hard limits" Settings section.
//
// Run explicitly (default is skipped):
//   SHALL_W847_STORAGE_ADMISSION_UI_E2E=1 \
//   SHALL_W847_STORAGE_ADMISSION_UI_E2E_SCREENSHOT_DIR=reports/evidence/storage-admission-ui-r243 \
//   SHALL_W847_STORAGE_ADMISSION_UI_E2E_EVIDENCE=reports/evidence/storage-admission-ui-r243/live-smoke.json \
//   node --test apps/local-runtime/test/w847-storage-admission-ui-live-e2e.test.js
//
// Scope: one fresh temp in-memory runtime + temp data dir + dynamic loopback
// port. The REAL W845 route (GET /api/v1/v7/storage/admission) is served by
// the temp runtime with trusted server-owned synthetic snapshot/inventory
// seams (storageAdmissionSnapshot / storageAdmissionInventory) so the state is
// deterministic; NO Playwright route interception is used for the OK/EN/AR/
// mobile/dry-run states. One explicitly labelled SYNTHETIC 503 error state is
// produced with a Playwright route fulfil (the real runtime has no way to
// break its own policy on demand from the UI); Refresh then recovers against
// the real route. Local-only, no production data, no credentials, no external
// network, no mutation route. This is a bounded UI smoke, not L4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_W847_STORAGE_ADMISSION_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W847_STORAGE_ADMISSION_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W847_STORAGE_ADMISSION_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live W847 storage admission UI smoke: set SHALL_W847_STORAGE_ADMISSION_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const ROUTE = '/api/v1/v7/storage/admission';
const SCHEMA = 'shall.storageAdmission.v1';
const GIB = 1024 ** 3;
const SNAPSHOT = { totalBytes: 994610155520, freeBytes: 64424509440 };
const INVENTORY = {
  categories: { caches: { bytes: 15866281984, measured: true } },
  capturedAt: '2026-12-26T05:00:00.000Z',
};
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(predicate, label, tries = 300) {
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
function gitInfo() {
  try {
    return {
      branch: execFileSync('git', ['branch', '--show-current'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
      head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
    };
  } catch { return { branch: null, head: null }; }
}

test('W847 live Chromium smoke — storage admission in the real V7 budget Settings section (real W845 route + synthetic snapshot/inventory; dry-run; 15s repaint; AR/RTL; 390 fit; labelled synthetic 503 + recovery)', { skip: SKIP, timeout: 180000 }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const git = gitInfo();
  const sha256 = (relative) => createHash('sha256').update(readFileSync(resolve(REPO_ROOT, relative))).digest('hex');
  const evidence = {
    kind: 'w847-storage-admission-ui-live-smoke', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W847_BRANCH || git.branch, head: process.env.SHALL_W847_HEAD || git.head,
    sourceSha256: {
      'apps/local-runtime/src/v3-client.js': sha256('apps/local-runtime/src/v3-client.js'),
      'apps/local-runtime/src/v3-style.css': sha256('apps/local-runtime/src/v3-style.css'),
    },
    mode: 'local-only; temp in-memory runtime + temp dataDir + dynamic loopback port; REAL W845 route with trusted server-owned synthetic snapshot/inventory seams; one explicitly labelled SYNTHETIC Playwright-route 503 error state; no production data, credentials or external network',
    route: ROUTE, schema: SCHEMA,
    snapshotSource: 'synthetic server-owned storageAdmissionSnapshot seam (not a real fs.statfs read)',
    inventorySource: 'synthetic server-owned storageAdmissionInventory seam (caches only)',
    requests: [], syntheticRequests: [], checks: {}, screenshots: [],
    pageErrors: [], consoleErrors: [], serverErrors: [], storageServerErrors: [],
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w847-storage-admission-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.port = port;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = 'w847-storage-admission-owner@shall.test';
    process.env.SHALL_OWNER_NAME = 'W847 Storage Admission Live Owner';
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false,
      storageAdmissionSnapshot: SNAPSHOT,
      storageAdmissionInventory: INVENTORY,
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const workspaceId = runtime.bootstrap?.workspaceId;
    assert.ok(workspaceId, 'bootstrap workspace exists');
    let res = await fetch(`${base}/api/v1/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId, name: 'W847 synthetic storage admission' }) });
    const pjText = await res.text();
    assert.equal(res.status, 201, `synthetic project created: ${pjText.slice(0, 300)}`);
    const project = JSON.parse(pjText).project;
    evidence.workspaceId = workspaceId; evidence.projectId = project.id;

    // ---- real W845 route checks (direct, before the browser) --------------
    let direct = await fetch(`${base}${ROUTE}`);
    const directText = await direct.text();
    const directJson = JSON.parse(directText);
    evidence.directStatus = {
      status: direct.status, cacheControl: direct.headers.get('cache-control'),
      schema: directJson?.schema ?? null, pressure: directJson?.pressure?.level ?? null,
      categories: Array.isArray(directJson?.categories) ? directJson.categories.length : null,
      sideEffects: directJson?.sideEffects, deletionPerformed: directJson?.deletionPerformed,
      cleanupNotOffered: directJson?.cleanupNotOffered, actionsAvailable: directJson?.actionsAvailable,
      approvalToken: directJson?.approvalToken, admission: directJson?.admission,
      measuredCategories: directJson?.quotaTotals?.measuredCategories ?? null,
      cachesStatus: directJson?.categories?.find?.((c) => c.id === 'caches')?.status ?? null,
    };
    assert.equal(direct.status, 200, directText.slice(0, 300));
    assert.equal(direct.headers.get('cache-control'), 'no-store');
    assert.equal(directJson.schema, SCHEMA);
    assert.equal(directJson.pressure.level, 'critical');
    assert.equal(directJson.categories.length, 11);
    assert.equal(directJson.sideEffects, false);
    assert.equal(directJson.deletionPerformed, false);
    assert.equal(directJson.cleanupNotOffered, true);
    assert.equal(directJson.actionsAvailable, false);
    assert.equal(directJson.approvalToken, null);
    assert.equal(directJson.admission, null, 'status GET has no admission verdict');
    assert.equal(directJson.categories.find((c) => c.id === 'caches').status, 'over-cap');
    assert.equal(directJson.categories.find((c) => c.id === 'logs').usedBytes, null, 'unmeasured usage is null, not 0');

    const directDry = await fetch(`${base}${ROUTE}?category=caches&bytes=1073741824`);
    const directDryJson = await directDry.json();
    evidence.directDryRun = {
      status: directDry.status, cacheControl: directDry.headers.get('cache-control'),
      category: directDryJson?.admission?.category ?? null, requestedBytes: directDryJson?.admission?.requestedBytes ?? null,
      allowed: directDryJson?.admission?.allowed ?? null, blocked: directDryJson?.admission?.blocked ?? null,
      reasons: directDryJson?.admission?.reasons ?? [], applied: directDryJson?.admission?.applied ?? null,
    };
    assert.equal(directDry.status, 200);
    assert.equal(directDryJson.admission.allowed, false);
    assert.equal(directDryJson.admission.blocked, true);
    assert.equal(directDryJson.admission.applied, false);
    assert.ok(directDryJson.admission.reasons.includes('min-free-floor'));
    assert.ok(directDryJson.admission.reasons.includes('pressure-critical'));
    assert.ok(directDryJson.admission.reasons.includes('category-cap'));

    const directUnmeasured = await fetch(`${base}${ROUTE}?category=logs&bytes=1024`);
    const directUnmeasuredJson = await directUnmeasured.json();
    evidence.directDryRunUnmeasured = {
      status: directUnmeasured.status,
      allowed: directUnmeasuredJson?.admission?.allowed ?? null,
      reasons: directUnmeasuredJson?.admission?.reasons ?? [],
      projectedCategoryBytes: directUnmeasuredJson?.admission?.projectedCategoryBytes,
      categoryUsageMeasured: directUnmeasuredJson?.admission?.categoryUsageMeasured,
    };
    assert.equal(directUnmeasuredJson.admission.allowed, false);
    assert.ok(directUnmeasuredJson.admission.reasons.includes('category-usage-unmeasured'));
    assert.equal(directUnmeasuredJson.admission.projectedCategoryBytes, null);

    // PATCH/POST/DELETE are not registered for this route (owner GET-only).
    const directPost = await fetch(`${base}${ROUTE}`, { method: 'POST' });
    assert.ok(directPost.status === 404 || directPost.status === 405, `GET-only route (status ${directPost.status})`);
    evidence.directPostStatus = directPost.status;

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text().slice(0, 300)); });
    let syntheticActive = false;
    page.on('response', (r) => {
      if (r.status() >= 400) {
        evidence.serverErrors.push(`${r.status()} ${r.url()}`);
        if (r.url().includes(ROUTE) && !syntheticActive) evidence.storageServerErrors.push(`${r.status()} ${r.url()}`);
      }
    });

    const shot = async (name, selector = null) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.evaluate((sel) => {
        const section = document.querySelector('#v3-storage-admission');
        const target = sel ? document.querySelector(sel) : section;
        if (!target) return;
        const scroller = document.querySelector('#v3-view');
        if (scroller && scroller.scrollHeight > scroller.clientHeight) {
          const previous = scroller.style.scrollBehavior;
          scroller.style.scrollBehavior = 'auto';
          scroller.scrollTop = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
          scroller.style.scrollBehavior = previous;
        } else {
          target.scrollIntoView({ block: 'start' });
        }
      }, selector);
      await sleep(250);
      await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
      evidence.screenshots.push(name);
    };

    const storageRequests = [];
    page.on('request', (request) => {
      if (request.url().includes(ROUTE)) {
        const entry = { method: request.method(), url: request.url() };
        storageRequests.push(entry);
        evidence.requests.push(entry);
      }
    });

    // ---- 1. REAL route through the real Settings view (EN, 1440) ----------
    const settingsUrl = `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=settings&projectId=${encodeURIComponent(project.id)}`;
    evidence.settingsUrl = settingsUrl;
    await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-storage-admission', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-storage-admission [data-sa="view"][data-sa-pressure="critical"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => storageRequests.length >= 1, 'real storage admission GET');
    await sleep(900);
    assert.equal(storageRequests.length, 1, 'exactly one storage admission GET on Settings open');
    assert.equal(storageRequests[0].method, 'GET');
    assert.equal(new URL(storageRequests[0].url).search, '', 'initial GET has no query');

    const realState = await page.evaluate(() => {
      const section = document.querySelector('#v3-storage-admission');
      const body = section.querySelector('#sa-body');
      const b = section.getBoundingClientRect();
      return {
        inV7Budget: Boolean(section.closest('[data-v7-section="budget"]')),
        inView: Boolean(document.querySelector('#v3-view #v3-storage-admission')),
        text: body.innerText.replace(/\s+/g, ' ').trim(),
        pressure: section.querySelector('[data-sa-pressure-block]')?.getAttribute('data-sa-pressure'),
        pressureLabel: section.querySelector('[data-sa-pressure-label]')?.textContent,
        categories: section.querySelectorAll('[data-sa-cat]').length,
        unmeasured: section.querySelectorAll('[data-sa-cat-used="unmeasured"]').length,
        flags: [...section.querySelectorAll('[data-sa-flag]')].map((el) => `${el.getAttribute('data-sa-flag')}:${el.getAttribute('data-sa-flag-value')}`),
        checkButton: section.querySelector('#sa-check')?.outerHTML || '',
        refreshButton: section.querySelector('#sa-refresh')?.outerHTML || '',
        overflow: { scroll: section.scrollWidth - section.clientWidth, left: b.left, right: b.right, width: window.innerWidth },
      };
    });
    evidence.checks.realCritical = realState;
    assert.equal(realState.inV7Budget, true, 'card lives inside the existing V7 budget section');
    assert.equal(realState.inView, true, 'card lives inside the existing Settings view');
    assert.equal(realState.pressure, 'critical');
    assert.equal(realState.pressureLabel, 'Critical');
    assert.equal(realState.categories, 11, 'all 11 real policy categories rendered');
    assert.equal(realState.unmeasured, 10, '10 unmeasured categories from the real inventory seam');
    assert.ok(realState.text.includes('unmeasured'));
    assert.ok(realState.text.includes('Cleanup is a separate owner-approved operation'));
    for (const flag of ['sideEffects:false', 'deletionPerformed:false', 'cleanupNotOffered:true', 'actionsAvailable:false', 'approvalToken:null']) {
      assert.ok(realState.flags.includes(flag), `explicit ${flag}`);
    }
    assert.ok(realState.text.includes('sideEffects: false'));
    assert.ok(realState.text.includes('deletionPerformed: false'));
    assert.ok(realState.text.includes('cleanupNotOffered: true'));
    assert.ok(realState.text.includes('actionsAvailable: false'));
    assert.match(realState.refreshButton, /^<button[^>]*type="button"/);
    assert.match(realState.refreshButton, /data-sa-refresh="1"/);
    assert.match(realState.checkButton, /data-sa-check="1"/);
    assert.equal(/\sdisabled(?=[\s>])/.test(realState.checkButton), false, 'Check is enabled for an allowed owner');
    assert.equal(realState.overflow.scroll <= 1, true, 'no horizontal overflow at 1440');
    assert.equal(realState.text.includes('<script'), false, 'no raw markup from server text');
    await shot('desktop-1440-storage-admission-real-critical-en.png');
    await shot('desktop-1440-storage-admission-real-categories-en.png', '#v3-storage-admission [data-sa-categories="1"]');

    // ---- 2. 15s V7 repaint must not re-fetch storage admission ------------
    await sleep(16000);
    assert.equal(storageRequests.length, 1, 'the 15s V7 poll repaint did not re-fetch storage admission');
    const afterPoll = await page.evaluate(() => ({
      view: Boolean(document.querySelector('#v3-storage-admission [data-sa="view"]')),
      pressure: document.querySelector('#v3-storage-admission [data-sa-pressure-block]')?.getAttribute('data-sa-pressure') || null,
    }));
    assert.equal(afterPoll.view, true, 'V7 poll repaint kept the storage admission view');
    assert.equal(afterPoll.pressure, 'critical');
    evidence.checks.after15sPoll = { storageRequests: storageRequests.length, ...afterPoll };

    // ---- 3. Keyboard Refresh: focus + Enter adds exactly one GET ----------
    await page.locator('#sa-refresh').focus();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'sa-refresh', 'Refresh is focusable');
    await page.keyboard.press('Enter');
    await waitFor(() => storageRequests.length === 2, 'Refresh storage admission GET');
    await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
    await sleep(900);
    assert.equal(storageRequests.length, 2, 'Refresh adds exactly one GET (no polling after)');
    evidence.checks.refresh = { requestsAfter: storageRequests.length, url: storageRequests[1].url };

    // ---- 4. Explicit-only dry-run: select/type send nothing; Check sends the exact query
    await page.selectOption('#sa-category', 'caches');
    await page.fill('#sa-bytes', '1073741824');
    await sleep(600);
    assert.equal(storageRequests.length, 2, 'select/type send no request');
    await page.locator('#sa-check').click();
    await waitFor(() => storageRequests.length === 3 && storageRequests[2].url.includes('category=caches&bytes=1073741824'), 'blocked dry-run GET');
    await page.waitForSelector('#v3-storage-admission [data-sa-preview="1"][data-sa-verdict="blocked"]', { state: 'attached', timeout: 15000 });
    const blocked = await page.evaluate(() => {
      const preview = document.querySelector('#v3-storage-admission [data-sa-preview="1"]');
      return {
        verdict: preview?.getAttribute('data-sa-verdict'),
        allowed: preview?.querySelector('[data-sa-allowed]')?.getAttribute('data-sa-allowed'),
        blocked: preview?.querySelector('[data-sa-blocked]')?.getAttribute('data-sa-blocked'),
        applied: preview?.querySelector('[data-sa-applied]')?.getAttribute('data-sa-applied'),
        text: (preview?.innerText || '').replace(/\s+/g, ' ').trim(),
        headroomAbove: preview?.querySelector('[data-sa-headroom-field="freeBytesAboveMinFreeFloor"]')?.textContent?.trim() || '',
        categoryCapHeadroom: preview?.querySelector('[data-sa-headroom-field="categoryCapHeadroomBytes"]')?.textContent?.trim() || '',
      };
    });
    evidence.checks.dryRunBlocked = { ...blocked, request: storageRequests[2].url };
    assert.equal(blocked.verdict, 'blocked');
    assert.equal(blocked.allowed, 'false');
    assert.equal(blocked.blocked, 'true');
    assert.equal(blocked.applied, 'false');
    assert.ok(blocked.text.includes('min-free-floor'));
    assert.ok(blocked.text.includes('pressure-critical'));
    assert.ok(blocked.text.includes('category-cap'));
    assert.ok(blocked.text.includes('Blocked — dry-run only'));
    assert.ok(blocked.headroomAbove.includes('-22,548,578,304 B'), 'signed negative headroom rendered');
    assert.ok(blocked.categoryCapHeadroom.includes('-4,055,121,920 B'));
    assert.ok(blocked.text.includes('Negative headroom means the requirement is exceeded.'));
    await shot('desktop-1440-storage-admission-real-dry-run-blocked-en.png', '#v3-storage-admission [data-sa-preview="1"]');
    await sleep(800);
    assert.equal(storageRequests.length, 3, 'dry-run does not retry automatically');

    // Unmeasured category → fail closed with unmeasured, never 0.
    await page.selectOption('#sa-category', 'logs');
    await page.fill('#sa-bytes', '1024');
    await page.locator('#sa-check').click();
    await waitFor(() => storageRequests.length === 4 && storageRequests[3].url.includes('category=logs&bytes=1024'), 'unmeasured dry-run GET');
    await page.waitForSelector('#v3-storage-admission [data-sa-preview="1"][data-sa-verdict="blocked"]', { state: 'attached', timeout: 15000 });
    const unmeasured = await page.evaluate(() => {
      const preview = document.querySelector('#v3-storage-admission [data-sa-preview="1"]');
      return {
        text: (preview?.innerText || '').replace(/\s+/g, ' ').trim(),
        measured: preview?.querySelector('[data-sa-category-usage-measured]')?.getAttribute('data-sa-category-usage-measured'),
        used: preview?.querySelector('[data-sa-preview-category-used]')?.getAttribute('data-sa-preview-category-used'),
        unmeasuredNote: Boolean(preview?.querySelector('[data-sa-preview-unmeasured-note]')),
        categoryCapHeadroom: preview?.querySelector('[data-sa-headroom-field="categoryCapHeadroomBytes"]')?.textContent?.trim() || '',
        projectedText: preview?.innerText?.includes('not reported') || false,
      };
    });
    evidence.checks.dryRunUnmeasured = { ...unmeasured, request: storageRequests[3].url };
    assert.ok(unmeasured.text.includes('category-usage-unmeasured'));
    assert.equal(unmeasured.measured, 'false');
    assert.equal(unmeasured.used, '', 'null categoryUsedBytes is not rendered as 0');
    assert.equal(unmeasured.unmeasuredNote, true);
    assert.ok(unmeasured.categoryCapHeadroom.includes('not reported'));
    assert.ok(unmeasured.text.includes('Category usage is unmeasured, so admission fails closed'));
    await shot('desktop-1440-storage-admission-real-dry-run-unmeasured-en.png', '#v3-storage-admission [data-sa-preview="1"]');

    // ---- 5. Arabic RTL reload: normal persisted locale; one GET on reload ---
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-storage-admission [data-sa="view"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => storageRequests.length === 5, 'Arabic reload GET');
    const arabic = await page.evaluate(() => {
      const section = document.querySelector('#v3-storage-admission');
      const b = section.getBoundingClientRect();
      return {
        htmlDir: document.documentElement.dir,
        lang: section.getAttribute('lang'), dir: section.getAttribute('dir'),
        hasArabicTitle: section.innerText.includes('قبول التخزين'),
        hasArabicPressure: section.innerText.includes('الضغط'),
        refreshText: section.querySelector('#sa-refresh')?.innerText?.trim(),
        checkText: section.querySelector('#sa-check')?.innerText?.trim(),
        timeDir: section.querySelector('time')?.getAttribute('dir'),
        overflow: { scroll: section.scrollWidth - section.clientWidth, left: b.left, right: b.right, width: window.innerWidth },
      };
    });
    evidence.checks.arabic = arabic;
    assert.equal(arabic.htmlDir, 'rtl');
    assert.equal(arabic.lang, 'ar');
    assert.equal(arabic.dir, 'rtl');
    assert.equal(arabic.hasArabicTitle, true);
    assert.equal(arabic.hasArabicPressure, true);
    assert.equal(arabic.refreshText, 'تحديث');
    assert.equal(arabic.checkText, 'فحص القبول (تجريبي)');
    assert.equal(arabic.timeDir, 'ltr', 'UTC instants stay LTR inside the RTL card');
    assert.equal(arabic.overflow.scroll <= 1, true, 'no horizontal overflow at 1440 in Arabic');
    await shot('desktop-1440-storage-admission-real-critical-ar.png');

    // ---- 6. Mobile 390px: no overflow, controls stay reachable ------------
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    const mobile = await page.evaluate(() => {
      const section = document.querySelector('#v3-storage-admission');
      const button = section.querySelector('#sa-check');
      const select = section.querySelector('#sa-category');
      const input = section.querySelector('#sa-bytes');
      const b = section.getBoundingClientRect();
      const k = section.querySelector('.sa-kpis');
      return {
        width: window.innerWidth,
        sectionScroll: section.scrollWidth - section.clientWidth,
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        left: b.left, right: b.right,
        buttonVisible: Boolean(button) && button.getBoundingClientRect().width > 0,
        buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
        selectWidth: select ? Math.round(select.getBoundingClientRect().width) : 0,
        inputWidth: input ? Math.round(input.getBoundingClientRect().width) : 0,
        kpiColumns: k ? getComputedStyle(k).gridTemplateColumns.split(' ').length : 0,
      };
    });
    evidence.checks.mobile = mobile;
    assert.equal(mobile.width, 390);
    assert.equal(mobile.sectionScroll <= 1, true, 'section has no horizontal scroll at 390px');
    assert.equal(mobile.right <= mobile.width + 1, true, 'section stays inside the 390px viewport');
    assert.equal(mobile.buttonVisible, true, 'Check stays visible on mobile');
    assert.equal(mobile.buttonHeight >= 36, true, 'Check keeps a usable touch target');
    assert.equal(mobile.selectWidth <= 390, true);
    assert.equal(mobile.inputWidth <= 390, true);
    assert.equal(mobile.kpiColumns <= 2, true, 'KPI grid collapses at phone width');
    await shot('mobile-390-storage-admission-real-critical-ar.png');

    // ---- 7. Explicitly SYNTHETIC 503 config_unavailable + real Refresh recovery
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));
    await page.setViewportSize({ width: 1440, height: 900 });
    const syntheticRoute = /\/api\/v1\/v7\/storage\/admission/;
    syntheticActive = true;
    await page.route(syntheticRoute, async (route) => {
      const request = route.request();
      evidence.syntheticRequests.push({ method: request.method(), url: request.url(), synthetic: true });
      await route.fulfill({
        status: 503, contentType: 'application/json',
        headers: { 'cache-control': 'no-store' },
        body: JSON.stringify({ error: 'storage admission configuration is unavailable', code: 'storage_admission/config_unavailable' }),
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-storage-admission [data-sa-error="1"][data-sa-error-status="503"]', { state: 'attached', timeout: 30000 });
    const syntheticError = await page.evaluate(() => {
      const section = document.querySelector('#v3-storage-admission');
      return {
        text: (section.innerText || '').replace(/\s+/g, ' ').trim(),
        status: section.querySelector('[data-sa-error]')?.getAttribute('data-sa-error-status'),
        code: section.querySelector('[data-sa-error]')?.getAttribute('data-sa-error-code'),
        hasView: Boolean(section.querySelector('[data-sa="view"]')),
        budgetSectionStillThere: Boolean(document.querySelector('[data-v7-section="budget"]')),
      };
    });
    evidence.checks.synthetic503 = { ...syntheticError, synthetic: true };
    assert.equal(syntheticError.status, '503');
    assert.equal(syntheticError.code, 'storage_admission/config_unavailable');
    assert.ok(syntheticError.text.includes('configuration is unavailable (HTTP 503)'));
    assert.equal(syntheticError.hasView, false, 'no numbers shown for a missing policy');
    assert.equal(syntheticError.budgetSectionStillThere, true, 'other V7 budget section still rendered');
    await shot('desktop-1440-storage-admission-synthetic-503-en.png', '#v3-storage-admission [data-sa-error="1"]');

    await page.unroute(syntheticRoute);
    syntheticActive = false;
    const beforeRecovery = storageRequests.length;
    await page.locator('#sa-refresh').click();
    await page.waitForSelector('#v3-storage-admission [data-sa="view"][data-sa-pressure="critical"]', { state: 'attached', timeout: 30000 });
    await sleep(500);
    assert.ok(storageRequests.length > beforeRecovery, 'Refresh recovery used the real route');
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('#v3-storage-admission [data-sa-error]'))), false, 'error cleared after recovery');
    evidence.checks.recovery = { refresh: true, requests: storageRequests.length };

    assert.equal(evidence.pageErrors.length, 0, 'no page errors across the smoke');
    assert.equal(evidence.storageServerErrors.length, 0, 'no real >=400 response on the storage admission route');
    assert.equal(evidence.requests.some((r) => r.method !== 'GET'), false, 'only GETs were sent to the storage admission route');

    evidence.ok = true;
    writeEvidence();
    t.diagnostic(`W847 live smoke ok: storageRequests=${storageRequests.length}, syntheticRequests=${evidence.syntheticRequests.length}, screenshots=${evidence.screenshots.length}`);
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
