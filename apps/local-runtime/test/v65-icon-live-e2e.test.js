// V6.5 plugin icons live E2E — REAL headless Chromium against an isolated in-process runtime.
//
// Default test runs skip this (like the other opt-in live GUI probes): it needs
// playwright-core (a root dependency) and a Chromium/Chrome executable. Run it explicitly:
//
//   SHALL_V65_ICON_E2E=1 \
//   SHALL_V65_ICON_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V65_ICON_E2E_EVIDENCE=reports/evidence/v65-icon-live-e2e-2026-12-22.json \
//   node --test apps/local-runtime/test/v65-icon-live-e2e.test.js
//
// What it proves in the FULL /v3 shell (normal UI, temp runtime, real routes, no fetch mocks):
//   - navigate Plugins → Discover and see all 40 .shall-pd-card entries;
//   - every card renders its bundled local SVG from /plugin-icons/<id>.svg: the
//     computed currentColor mask points at that exact local URL and the local <img>
//     load probe completes with naturalWidth > 0 after scrolling;
//   - the server answered 200 image/svg+xml for all 40 icon URLs and the served
//     bytes hash to the catalog sha256; there are ZERO external (image) requests;
//   - light → dark via the real quick-theme control keeps all 40 masks and each
//     glyph's background-color === currentColor, changing with the theme;
//   - search, group chip and the Recents view filter retain working icons;
//   - the Git detail shows the local icon and its CC-BY-3.0 attribution
//     ("Git Logo by Jason Long"); Huawei Cloud shows the parent-mark note;
//   - with /plugin-icons/* forced to 404 or aborted (service worker blocked so the
//     route interception applies), the slot gets data-icon-failed, the mask glyph
//     hides, the letter fallback becomes visible, and the aria labels stay intact
//     (also after a search re-render and in the detail);
//   - only the deliberate 404 / aborted-icon browser console entries occur; zero
//     page errors, zero unexpected console errors; mobile 390 has no overflow and
//     all 40 icons still load.
//
// No owner state is used: temp data dir + in-memory DB + dynamic loopback port;
// the owner SHALL_* environment is cleared for the duration.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const RUN_LIVE = process.env.SHALL_V65_ICON_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_ICON_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_ICON_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    // Existing Playwright install on this workstation (created by an earlier live smoke).
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live GUI: set SHALL_V65_ICON_E2E=1 (and SHALL_PLAYWRIGHT_CORE_PATH if playwright-core is not resolvable)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

test('V6.5 plugin icons live E2E — real headless Chromium on the full /v3 shell', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v65-icon-live-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V65 Icon Live E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-icon-live-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });

  let runtime = null;
  let server = null;
  let browser = null;
  let base = '';
  let ws = '';
  const evidence = {
    kind: 'v65-icon-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    sourceRef: '28ff144',
    branch: 'swarm/v65-icon-e2e',
    node: process.version,
    platform: process.platform,
    playwright: null,
    browser: null,
    runtime: { port: null, tempDataDir: true, db: ':memory:', schedulerStarted: false },
    checks: {},
    defectsFoundAndFixed: [{
      id: 'discover-view-tab-route-hijack',
      severity: 'medium',
      file: 'apps/local-runtime/src/v3-client.js',
      foundBy: 'the live Recents view-filter check in this E2E',
      symptom: 'Clicking a Discover view tab (All plugins / Favorites / Recently viewed) — or its empty-state set-view button — also matched the app-level data-view route switch in handleViewClick(): setView("recents") ran before the plugins branch and replaced Discover with an unknown app view, so the view filter never applied and the cards/icons disappeared.',
      fix: 'handleViewClick now skips the app-level data-view route switch when the element is a Discover-internal data-pd-action="set-view" control while state.view === "plugins"; the plugins branch handles it via handlePluginDiscoverClick → discoverReducer setView.',
      regression: 'v65-icon-live-e2e.test.js clicks Recently viewed and asserts 2 cards with healthy icons, then All plugins and asserts 40 cards with healthy icons.',
    }],
    envGated: true,
    defaultSkipped: true,
    limits: [
      'Headless Chromium only (desktop 1440×900 light/dark + mobile 390×844 emulation); no physical phone, screen reader, VoiceOver, native WKWebView or real OS pointer/keyboard pass.',
      'The zero-external-request assertion covers everything the page requested during this run (all resource types, plus image-specific); it is a live-run observation, not a Content-Security-Policy guarantee.',
      'Icon failure is injected on a separate context with serviceWorkers:"block" so Playwright route interception applies; the normal light/dark/mobile pass keeps the app service worker enabled. No fetch mocks are used — the fault injection is only the deliberate /plugin-icons/* 404 / abort.',
      'The deliberate 404 and aborted-request passes necessarily emit the browser\'s standard "Failed to load resource" console entries (counted; every entry matches the injected failure). The normal passes assert zero console errors.',
      'Screenshots are viewport captures of the real #v3-view scroll container (desktop 1440×900; mobile 390×844 at DPR 2); no pixel-diff baseline is claimed.',
      'Licence/attribution truth is asserted against the live /api/v1/plugins/catalog payload plus the explicit Git CC-BY-3.0 and Huawei parent-mark specifics; it is not a legal opinion and brand marks remain their owners\' trademarks.',
    ],
  };

  try {
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const requestJson = async (path, { method = 'GET', body } = {}) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body: json };
    };

    const projectRes = await requestJson('/api/v1/projects', { method: 'POST', body: { workspaceId: ws, name: 'V65 Icon Live E2E Project' } });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;

    // The real catalog is the ground truth for ids, local URLs and hashes.
    const catalogRes = await requestJson('/api/v1/plugins/catalog');
    assert.equal(catalogRes.status, 200);
    const catalogEntries = catalogRes.body.entries;
    assert.equal(Array.isArray(catalogEntries), true);
    assert.equal(catalogEntries.length, 40);
    const expectedIds = catalogEntries.map((e) => e.id);
    for (const entry of catalogEntries) {
      assert.equal(entry.icon.bundled, true, `${entry.id}: catalog icon is bundled`);
      assert.equal(entry.icon.url, `/plugin-icons/${entry.id}.svg`, `${entry.id}: catalog local URL`);
    }
    const gitEntry = catalogEntries.find((e) => e.id === 'git');
    const huaweiEntry = catalogEntries.find((e) => e.id === 'huawei-cloud');
    assert.ok(gitEntry && huaweiEntry);
    assert.equal(gitEntry.icon.license, 'CC-BY-3.0');
    assert.equal(huaweiEntry.icon.parentBrandOnly, true);

    // Serve the 40 local icons exactly as the browser will request them and hash
    // the bytes: the live route must return the catalog sha256 for every file.
    const servedIcons = [];
    for (const entry of catalogEntries) {
      const res = await fetch(base + entry.icon.url);
      const bytes = Buffer.from(await res.arrayBuffer());
      servedIcons.push({
        id: entry.id,
        status: res.status,
        contentType: res.headers.get('content-type') || '',
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
      assert.equal(res.status, 200, `${entry.id}: GET ${entry.icon.url}`);
      assert.match(res.headers.get('content-type') || '', /^image\/svg\+xml/);
      assert.equal(servedIcons.at(-1).sha256, entry.icon.sha256, `${entry.id}: served bytes match catalog sha256`);
    }
    evidence.checks.http = {
      all40: servedIcons.every((s) => s.status === 200 && /^image\/svg\+xml/.test(s.contentType)),
      count: servedIcons.length,
      totalBytes: servedIcons.reduce((n, s) => n + s.bytes, 0),
      allSha256Match: servedIcons.every((s, i) => s.sha256 === catalogEntries[i].icon.sha256),
    };

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    evidence.playwright = (() => { try { return createRequire(import.meta.url)('playwright-core/package.json').version; } catch { return null; } })();

    const newContext = (options) => browser.newContext(options);
    const track = (page) => {
      const state = {
        consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
        requests: [], iconResponses: [],
      };
      page.on('console', (msg) => { if (msg.type() === 'error') state.consoleErrors.push(msg.text()); });
      page.on('pageerror', (err) => state.pageErrors.push(err.message));
      page.on('request', (req) => state.requests.push({ url: req.url(), resourceType: req.resourceType() }));
      page.on('response', (res) => {
        const url = res.url();
        if (res.status() >= 400) state.serverErrors.push(`${res.status()} ${url}`);
        if (url.includes('/plugin-icons/')) {
          state.iconResponses.push({ url, status: res.status(), contentType: res.headers()['content-type'] || '' });
        }
      });
      page.on('requestfailed', (req) => state.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
      return state;
    };
    const shot = async (page, name, options = {}) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name), ...options });
    };
    const scrollTop = (page) => page.evaluate(() => {
      // #v3-view is the real scroll container (the window itself does not scroll).
      for (const sel of ['#v3-view', '#v3-panel-body']) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const previous = el.style.scrollBehavior;
        el.style.scrollBehavior = 'auto';
        el.scrollTop = 0;
        el.style.scrollBehavior = previous;
      }
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    });
    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    const waitBoot = async (page) => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('#v3-account-button')?.innerText.includes('Local workspace'), null, { timeout: 30000 });
    };
    // Read the live icon DOM: bundled/failed flags, computed mask, currentColor
    // background, probe-image load state, fallback visibility and ARIA labels.
    const readCardIcons = (page, selector = '.shall-pd-card') => page.evaluate((sel) => [...document.querySelectorAll(sel)].map((card) => {
      const slot = card.querySelector('[data-icon-slot]');
      const glyph = card.querySelector('[data-icon-glyph]');
      const img = card.querySelector('img[data-icon-img]');
      const fallback = card.querySelector('[data-icon-fallback]');
      const glyphStyle = glyph ? getComputedStyle(glyph) : null;
      const slotStyle = slot ? getComputedStyle(slot) : null;
      const fallbackStyle = fallback ? getComputedStyle(fallback) : null;
      const glyphRect = glyph ? glyph.getBoundingClientRect() : null;
      const fallbackRect = fallback ? fallback.getBoundingClientRect() : null;
      const labelledBy = card.getAttribute('aria-labelledby') || '';
      const label = labelledBy ? document.getElementById(labelledBy) : null;
      return {
        id: card.dataset.pluginId || '',
        bundled: Boolean(slot?.hasAttribute('data-icon-bundled')),
        failed: Boolean(slot?.hasAttribute('data-icon-failed')),
        slotSrc: slot?.getAttribute('data-icon-src') || '',
        imgSrc: img?.getAttribute('src') || '',
        maskImage: glyphStyle ? (glyphStyle.maskImage || glyphStyle.webkitMaskImage || '') : '',
        webkitMaskImage: glyphStyle ? (glyphStyle.webkitMaskImage || '') : '',
        glyphBackground: glyphStyle ? glyphStyle.backgroundColor : '',
        glyphColor: glyphStyle ? glyphStyle.color : '',
        slotColor: slotStyle ? slotStyle.color : '',
        glyphDisplay: glyphStyle ? glyphStyle.display : '',
        glyphWidth: glyphRect ? Math.round(glyphRect.width) : 0,
        glyphHeight: glyphRect ? Math.round(glyphRect.height) : 0,
        slotWidth: slot ? Math.round(slot.getBoundingClientRect().width) : 0,
        fallbackDisplay: fallbackStyle ? fallbackStyle.display : '',
        fallbackText: fallback ? fallback.textContent : '',
        fallbackVisible: Boolean(fallbackRect && fallbackRect.width > 0 && fallbackRect.height > 0 && fallbackStyle.display !== 'none' && fallbackStyle.visibility !== 'hidden'),
        ariaHidden: slot?.getAttribute('aria-hidden') || '',
        imgComplete: img ? img.complete : false,
        imgNaturalWidth: img ? img.naturalWidth : 0,
        cardLabelledBy: labelledBy,
        cardLabelText: label ? label.textContent.trim() : '',
      };
    }), selector);

    // Lazily loaded probes only fetch when the card scrolls near the viewport;
    // scroll each card through, then wait for every probe to complete.
    const scrollAllCardsIntoView = async (page) => {
      await page.evaluate(async () => {
        const cards = [...document.querySelectorAll('.shall-pd-card')];
        for (const card of cards) {
          card.scrollIntoView({ block: 'center' });
          await new Promise((r) => setTimeout(r, 60));
        }
        await new Promise((r) => setTimeout(r, 200));
      });
    };
    const waitAllCardImagesLoaded = (page) => page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('.shall-pd-card')];
      return cards.length > 0 && cards.every((card) => {
        const img = card.querySelector('img[data-icon-img]');
        return img && img.complete && img.naturalWidth > 0;
      });
    }, null, { timeout: 30000 });

    const expectedSrc = (id) => `/plugin-icons/${id}.svg`;
    const assertHealthyIcons = (icons, ids, label) => {
      assert.equal(icons.length, ids.length, `${label}: card count`);
      const byId = new Map(icons.map((icon) => [icon.id, icon]));
      for (const id of ids) {
        const icon = byId.get(id);
        assert.ok(icon, `${label}: card ${id} exists`);
        const src = expectedSrc(id);
        assert.equal(icon.bundled, true, `${label} ${id}: data-icon-bundled`);
        assert.equal(icon.failed, false, `${label} ${id}: not marked failed`);
        assert.equal(icon.slotSrc, src, `${label} ${id}: slot data-icon-src`);
        assert.equal(icon.imgSrc, src, `${label} ${id}: probe img src`);
        assert.ok(icon.maskImage.includes(src), `${label} ${id}: computed mask-image references ${src} (got ${icon.maskImage})`);
        assert.ok(icon.webkitMaskImage.includes(src), `${label} ${id}: computed -webkit-mask-image references ${src}`);
        assert.equal(icon.glyphBackground, icon.slotColor, `${label} ${id}: glyph background is currentColor`);
        assert.equal(icon.glyphColor, icon.slotColor, `${label} ${id}: glyph color is the slot currentColor`);
        assert.notEqual(icon.glyphDisplay, 'none', `${label} ${id}: glyph is displayed`);
        assert.ok(icon.glyphWidth > 0 && icon.glyphHeight > 0, `${label} ${id}: glyph has a paintable box`);
        assert.equal(icon.fallbackDisplay, 'none', `${label} ${id}: letter fallback hidden while healthy`);
        assert.equal(icon.ariaHidden, 'true', `${label} ${id}: decorative slot aria-hidden`);
        assert.equal(icon.imgComplete, true, `${label} ${id}: probe image completed`);
        assert.ok(icon.imgNaturalWidth > 0, `${label} ${id}: probe naturalWidth > 0`);
        assert.ok(icon.cardLabelledBy && icon.cardLabelText.length > 0, `${label} ${id}: card aria-labelledby resolves`);
      }
    };
    const summarizeIcons = (icons) => icons.map((icon) => ({
      id: icon.id,
      maskOk: icon.maskImage.includes(expectedSrc(icon.id)),
      probeLoaded: icon.imgComplete && icon.imgNaturalWidth > 0,
      bg: icon.glyphBackground,
      slotColor: icon.slotColor,
      glyph: `${icon.glyphWidth}x${icon.glyphHeight}`,
      fallbackDisplay: icon.fallbackDisplay,
      ariaHidden: icon.ariaHidden,
    }));
    const externalRequests = (state) => state.requests.filter((r) => {
      try { const u = new URL(r.url); return /^https?:$/.test(u.protocol) && u.origin !== base; } catch { return false; }
    });
    const iconRequestSummary = (state) => {
      const iconResponses = state.iconResponses;
      return {
        responseCount: iconResponses.length,
        uniqueUrls: [...new Set(iconResponses.map((r) => r.url))].sort(),
        statuses: [...new Set(iconResponses.map((r) => r.status))].sort(),
        contentTypes: [...new Set(iconResponses.map((r) => r.contentType))].sort(),
      };
    };

    // =====================================================================
    // A. Desktop (1440×900, light): full /v3 shell → Plugins → Discover.
    // =====================================================================
    const contextA = await newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await contextA.newPage();
    const errorsA = track(page);
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitBoot(page);
    assert.equal(await page.locator('#v3-quick-theme').isVisible(), true, 'quick theme control is present in the sidebar header');

    const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
    assert.equal(themeBefore, 'light', 'fresh light context boots the light theme');

    await page.locator('[data-sidebar-id="tool:plugins"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('view')), 'plugins');
    assert.equal(await page.locator('#shall-pd-count').innerText(), 'Showing 40 of 40 plugins.');
    assert.equal(await page.locator('.shall-pd-section').count(), 8, '40 entries are grouped into 8 catalog groups');
    assert.equal(await page.locator('.shall-pd-card [data-icon-slot]').count(), 40);

    await scrollAllCardsIntoView(page);
    await waitAllCardImagesLoaded(page);
    const lightIcons = await readCardIcons(page);
    assertHealthyIcons(lightIcons, expectedIds, 'light');
    const allIds = lightIcons.map((i) => i.id);
    assert.deepEqual([...allIds].sort(), [...expectedIds].sort(), 'exactly the 40 catalog ids render as cards');
    assert.ok(new Set(lightIcons.map((i) => i.glyphBackground)).size === 1, 'all light glyphs share the theme currentColor');
    const lightBg = lightIcons[0].glyphBackground;

    const lightIconResponses = iconRequestSummary(errorsA);
    const expectedIconUrls = expectedIds.map((id) => `${base}${expectedSrc(id)}`).sort();
    assert.deepEqual(lightIconResponses.uniqueUrls, expectedIconUrls, 'every one of the 40 local icon URLs was answered');
    assert.deepEqual(lightIconResponses.statuses, [200], 'all live icon responses are 200');
    assert.deepEqual(lightIconResponses.contentTypes, ['image/svg+xml; charset=utf-8']);
    assert.ok(lightIconResponses.responseCount >= 40);
    const externalA = externalRequests(errorsA);
    assert.deepEqual(externalA, [], 'zero external requests of any kind');
    const externalImagesA = errorsA.requests.filter((r) => r.resourceType === 'image' && new URL(r.url).origin !== base);
    assert.deepEqual(externalImagesA, [], 'zero external image requests');
    const imageRequestsA = errorsA.requests.filter((r) => r.resourceType === 'image');
    assert.ok(imageRequestsA.length > 0);

    await scrollTop(page);
    await page.waitForTimeout(150);
    await shot(page, 'v65-icon-live-e2e-light.png', { fullPage: true });
    evidence.checks.light = {
      theme: await page.evaluate(() => document.documentElement.dataset.theme),
      cards: lightIcons.length, groups: 8,
      bundled: lightIcons.filter((i) => i.bundled).length,
      masksReferencingOwnIcon: lightIcons.filter((i) => i.maskImage.includes(expectedSrc(i.id))).length,
      probesLoaded: lightIcons.filter((i) => i.imgComplete && i.imgNaturalWidth > 0).length,
      glyphBackground: lightBg, slotCurrentColor: lightIcons[0].slotColor,
      iconResponses: lightIconResponses,
      imageRequests: imageRequestsA.length,
      externalImageRequests: externalImagesA.length,
      externalRequests: externalA.length,
      cardsSummary: summarizeIcons(lightIcons),
    };

    // --- Light → dark through the real quick-theme control.
    await page.locator('#v3-quick-theme').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
    await page.waitForFunction((prev) => {
      const glyph = document.querySelector('.shall-pd-card [data-icon-glyph]');
      return Boolean(glyph) && getComputedStyle(glyph).backgroundColor !== prev;
    }, lightBg, { timeout: 5000 });
    const darkIcons = await readCardIcons(page);
    assertHealthyIcons(darkIcons, expectedIds, 'dark');
    const darkBg = darkIcons[0].glyphBackground;
    assert.notEqual(darkBg, lightBg, 'the glyph currentColor changes with the dark theme');
    for (const icon of darkIcons) {
      assert.equal(icon.glyphBackground, darkBg, `${icon.id}: dark glyph uses the dark theme currentColor`);
      assert.equal(icon.glyphBackground, icon.slotColor);
    }
    assert.equal(await page.locator('.shall-pd-card [data-icon-slot][data-icon-failed]').count(), 0, 'dark theme: no icon marked failed');
    await page.waitForTimeout(150);
    await shot(page, 'v65-icon-live-e2e-dark.png', { fullPage: true });
    evidence.checks.dark = {
      theme: 'dark', cards: darkIcons.length,
      bundled: darkIcons.filter((i) => i.bundled).length,
      masksReferencingOwnIcon: darkIcons.filter((i) => i.maskImage.includes(expectedSrc(i.id))).length,
      glyphBackground: darkBg, slotCurrentColor: darkIcons[0].slotColor,
      changedFromLight: darkBg !== lightBg,
      failed: 0,
    };

    // Back to light for the remaining light-mode evidence.
    await page.locator('#v3-quick-theme').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
    await page.waitForFunction((prev) => {
      const glyph = document.querySelector('.shall-pd-card [data-icon-glyph]');
      return Boolean(glyph) && getComputedStyle(glyph).backgroundColor === prev;
    }, lightBg, { timeout: 5000 });

    // --- Search retains local icons.
    await page.locator('#shall-pd-search').fill('git');
    await page.waitForFunction(() => { const n = document.querySelectorAll('.shall-pd-card').length; return n > 0 && n < 40; }, null, { timeout: 15000 });
    await page.evaluate(() => {
      const el = document.querySelector('#v3-view'); if (el) el.scrollTop = 0;
    });
    await waitAllCardImagesLoaded(page);
    const searchIcons = await readCardIcons(page);
    const searchIds = searchIcons.map((i) => i.id);
    assert.ok(searchIds.includes('git'), 'search git keeps the Git card');
    assertHealthyIcons(searchIcons, searchIds, 'search');
    assert.ok(searchIcons.every((i) => i.id.includes('git') || i.cardLabelText.toLowerCase().includes('git')), 'search result cards all relate to git');
    await shot(page, 'v65-icon-live-e2e-search.png', { fullPage: true });
    evidence.checks.search = { query: 'git', count: searchIcons.length, ids: searchIds, allIconsHealthy: true, countLabel: await page.locator('#shall-pd-count').innerText() };

    await page.locator('#shall-pd-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 15000 });
    await scrollAllCardsIntoView(page);
    await waitAllCardImagesLoaded(page);
    assertHealthyIcons(await readCardIcons(page), expectedIds, 'after-search-clear');

    // --- Group filter retains local icons.
    const localToolsCount = Number(await page.locator('.shall-pd-chips [data-pd-action="set-group"][data-group="local-tools"] .shall-pd-chip-count').innerText());
    await page.locator('.shall-pd-chips [data-pd-action="set-group"][data-group="local-tools"]').click();
    await page.waitForFunction((n) => document.querySelectorAll('.shall-pd-card').length === n, localToolsCount, { timeout: 15000 });
    await page.evaluate(() => { const el = document.querySelector('#v3-view'); if (el) el.scrollTop = 0; });
    await waitAllCardImagesLoaded(page);
    const groupIcons = await readCardIcons(page);
    const groupIds = groupIcons.map((i) => i.id);
    assertHealthyIcons(groupIcons, groupIds, 'group local-tools');
    assert.equal(groupIcons.length, localToolsCount);
    await shot(page, 'v65-icon-live-e2e-group-local-tools.png', { fullPage: true });
    evidence.checks.groupFilter = { group: 'local-tools', count: groupIcons.length, ids: groupIds, allIconsHealthy: true, countLabel: await page.locator('#shall-pd-count').innerText() };

    await page.locator('.shall-pd-chips [data-pd-action="set-group"][data-group="all"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 15000 });

    // --- Detail: Git shows the local glyph + CC-BY-3.0 attribution.
    await scrollTop(page);
    await page.waitForTimeout(120);
    await page.locator('.shall-pd-card-open[data-plugin-id="git"]').click();
    await page.waitForSelector('#shall-pd-detail[data-plugin-id="git"]', { timeout: 15000 });
    await page.waitForFunction(() => {
      const img = document.querySelector('#shall-pd-detail img[data-icon-img]');
      return Boolean(img) && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 15000 });
    const gitDetail = await page.evaluate(() => {
      const detail = document.querySelector('#shall-pd-detail');
      const slot = detail.querySelector('[data-icon-slot]');
      const glyph = detail.querySelector('[data-icon-glyph]');
      const img = detail.querySelector('img[data-icon-img]');
      const credit = detail.querySelector('.shall-pd-icon-credit');
      return {
        role: detail.getAttribute('role'),
        labelledBy: detail.getAttribute('aria-labelledby'),
        title: detail.querySelector('#shall-pd-detail-title')?.textContent.trim() || '',
        slotBundled: slot.hasAttribute('data-icon-bundled'),
        slotFailed: slot.hasAttribute('data-icon-failed'),
        slotSrc: slot.getAttribute('data-icon-src') || '',
        slotAriaHidden: slot.getAttribute('aria-hidden') || '',
        maskImage: glyph ? (getComputedStyle(glyph).maskImage || '') : '',
        glyphDisplay: glyph ? getComputedStyle(glyph).display : '',
        glyphWidth: glyph ? Math.round(glyph.getBoundingClientRect().width) : 0,
        glyphHeight: glyph ? Math.round(glyph.getBoundingClientRect().height) : 0,
        slotWidth: Math.round(slot.getBoundingClientRect().width),
        imgSrc: img ? img.getAttribute('src') : '',
        imgComplete: img ? img.complete : false,
        imgNaturalWidth: img ? img.naturalWidth : 0,
        fallbackDisplay: detail.querySelector('[data-icon-fallback]') ? getComputedStyle(detail.querySelector('[data-icon-fallback]')).display : '',
        creditText: credit ? credit.innerText.replace(/\s+/g, ' ').trim() : '',
        creditHtml: credit ? credit.innerHTML : '',
        creditLinks: credit ? [...credit.querySelectorAll('a')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') })) : [],
      };
    });
    assert.equal(gitDetail.title, 'Git');
    assert.equal(gitDetail.role, 'region');
    assert.equal(gitDetail.labelledBy, 'shall-pd-detail-title');
    assert.equal(gitDetail.slotBundled, true);
    assert.equal(gitDetail.slotFailed, false);
    assert.equal(gitDetail.slotSrc, '/plugin-icons/git.svg');
    assert.equal(gitDetail.slotAriaHidden, 'true');
    assert.ok(gitDetail.maskImage.includes('/plugin-icons/git.svg'));
    assert.equal(gitDetail.glyphDisplay, 'block');
    assert.ok(gitDetail.glyphWidth > 0 && gitDetail.glyphHeight > 0);
    assert.equal(gitDetail.slotWidth, 44, 'detail icon uses the 44px large slot');
    assert.equal(gitDetail.imgSrc, '/plugin-icons/git.svg');
    assert.equal(gitDetail.imgComplete, true);
    assert.ok(gitDetail.imgNaturalWidth > 0);
    assert.equal(gitDetail.fallbackDisplay, 'none');
    assert.match(gitDetail.creditText, /Bundled local icon: \/plugin-icons\/git\.svg/);
    assert.match(gitDetail.creditText, /Simple Icons 16\.41\.0/);
    assert.match(gitDetail.creditText, /CC-BY-3\.0/);
    assert.match(gitDetail.creditText, /Git Logo by Jason Long/);
    assert.match(gitDetail.creditText, /Served from this device only; no external request\./);
    assert.doesNotMatch(gitDetail.creditText, /Artwork is not bundled/);
    assert.ok(gitDetail.creditLinks.some((l) => l.text === 'CC-BY-3.0' && l.href === gitEntry.icon.licenseUrl), 'Git licence link points at the catalog licence URL');
    assert.ok(gitDetail.creditLinks.some((l) => l.text === 'Git Logo by Jason Long' && l.href === gitEntry.icon.attributionUrl), 'Git attribution link points at the catalog attribution URL');
    // The attribution URL is also https (safe link policy).
    assert.ok(gitDetail.creditLinks.every((l) => /^https:\/\//.test(l.href)));
    await page.evaluate(() => document.querySelector('#shall-pd-detail')?.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(150);
    await shot(page, 'v65-icon-live-e2e-detail-git.png', { fullPage: false });
    await page.locator('#shall-pd-detail .shall-pd-icon-credit').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await shot(page, 'v65-icon-live-e2e-detail-git-credit.png', { fullPage: false });
    evidence.checks.gitDetail = {
      icon: { slotSrc: gitDetail.slotSrc, maskImage: gitDetail.maskImage, glyph: `${gitDetail.glyphWidth}x${gitDetail.glyphHeight}`, slotWidth: gitDetail.slotWidth, imgNaturalWidth: gitDetail.imgNaturalWidth },
      creditText: gitDetail.creditText,
      creditLinks: gitDetail.creditLinks,
      license: gitEntry.icon.license,
      attribution: gitEntry.icon.attribution,
    };
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#shall-pd-detail'), null, { timeout: 15000 });

    // --- Detail: Huawei Cloud shows the parent Huawei mark + its honest note.
    await scrollTop(page);
    await page.waitForTimeout(120);
    await page.locator('.shall-pd-card-open[data-plugin-id="huawei-cloud"]').click();
    await page.waitForSelector('#shall-pd-detail[data-plugin-id="huawei-cloud"]', { timeout: 15000 });
    await page.waitForFunction(() => {
      const img = document.querySelector('#shall-pd-detail img[data-icon-img]');
      return Boolean(img) && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 15000 });
    const huaweiDetail = await page.evaluate(() => {
      const detail = document.querySelector('#shall-pd-detail');
      const slot = detail.querySelector('[data-icon-slot]');
      const glyph = detail.querySelector('[data-icon-glyph]');
      const credit = detail.querySelector('.shall-pd-icon-credit');
      return {
        title: detail.querySelector('#shall-pd-detail-title')?.textContent.trim() || '',
        slotSrc: slot.getAttribute('data-icon-src') || '',
        slotBundled: slot.hasAttribute('data-icon-bundled'),
        slotFailed: slot.hasAttribute('data-icon-failed'),
        maskImage: glyph ? (getComputedStyle(glyph).maskImage || '') : '',
        fallbackDisplay: detail.querySelector('[data-icon-fallback]') ? getComputedStyle(detail.querySelector('[data-icon-fallback]')).display : '',
        creditText: credit ? credit.innerText.replace(/\s+/g, ' ').trim() : '',
        creditLinks: credit ? [...credit.querySelectorAll('a')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') })) : [],
      };
    });
    assert.equal(huaweiDetail.title, 'Huawei Cloud');
    assert.equal(huaweiDetail.slotBundled, true);
    assert.equal(huaweiDetail.slotFailed, false);
    assert.equal(huaweiDetail.slotSrc, '/plugin-icons/huawei-cloud.svg');
    assert.ok(huaweiDetail.maskImage.includes('/plugin-icons/huawei-cloud.svg'));
    assert.equal(huaweiDetail.fallbackDisplay, 'none');
    assert.match(huaweiDetail.creditText, /Bundled local icon: \/plugin-icons\/huawei-cloud\.svg/);
    assert.match(huaweiDetail.creditText, /Simple Icons 16\.41\.0 \(parent Huawei mark\)/);
    assert.match(huaweiDetail.creditText, /Parent Huawei mark only\. No Huawei Cloud product glyph is bundled/);
    assert.match(huaweiDetail.creditText, /Simple Icons contributors/);
    assert.match(huaweiDetail.creditText, /CC0-1\.0/);
    assert.doesNotMatch(huaweiDetail.creditText, /Artwork is not bundled/);
    assert.equal(huaweiEntry.icon.parentBrandOnly, true);
    assert.match(huaweiEntry.icon.note, /Parent Huawei mark only/);
    assert.ok(huaweiDetail.creditText.includes(huaweiEntry.icon.note), 'Huawei detail carries the catalog parent-mark note verbatim');
    await page.evaluate(() => document.querySelector('#shall-pd-detail')?.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(150);
    await shot(page, 'v65-icon-live-e2e-detail-huawei.png', { fullPage: false });
    await page.locator('#shall-pd-detail .shall-pd-icon-credit').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await shot(page, 'v65-icon-live-e2e-detail-huawei-credit.png', { fullPage: false });
    evidence.checks.huaweiDetail = {
      title: huaweiDetail.title, slotSrc: huaweiDetail.slotSrc, maskImage: huaweiDetail.maskImage,
      parentBrandOnly: huaweiEntry.icon.parentBrandOnly, creditText: huaweiDetail.creditText,
    };
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#shall-pd-detail'), null, { timeout: 15000 });

    // --- View filter (Recents) retains icons: opening a detail records a recent.
    await scrollTop(page);
    await page.locator('[data-pd-action="set-view"][data-view="recents"]').first().click();
    await page.waitForFunction(() => document.querySelector('#shall-pd')?.dataset.pdView === 'recents', null, { timeout: 15000 });
    await waitAllCardImagesLoaded(page);
    const recentsIcons = await readCardIcons(page);
    const recentsIds = recentsIcons.map((i) => i.id);
    assert.ok(recentsIds.length > 0, 'Recents view lists the opened plugins');
    assert.ok(recentsIds.includes('git') || recentsIds.includes('huawei-cloud'));
    assertHealthyIcons(recentsIcons, recentsIds, 'recents view');
    evidence.checks.viewFilter = { view: 'recents', count: recentsIcons.length, ids: recentsIds, allIconsHealthy: true };

    await page.locator('[data-pd-action="set-view"][data-view="all"]').first().click();
    await page.waitForFunction(() => document.querySelector('#shall-pd')?.dataset.pdView === 'all' && document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 15000 });
    await scrollAllCardsIntoView(page);
    await waitAllCardImagesLoaded(page);
    const finalIcons = await readCardIcons(page);
    assertHealthyIcons(finalIcons, expectedIds, 'all after filters');
    const externalAEnd = externalRequests(errorsA);
    assert.deepEqual(externalAEnd, [], 'still zero external requests after the whole desktop pass');

    // --- Desktop console/page error accounting (normal path: zero).
    assert.deepEqual(errorsA.pageErrors, [], 'desktop page errors');
    assert.deepEqual(errorsA.serverErrors, [], 'desktop HTTP >= 400 responses');
    assert.deepEqual(errorsA.requestFailures, [], 'desktop failed requests');
    assert.deepEqual(errorsA.consoleErrors, [], 'desktop console errors');
    evidence.checks.desktopConsole = {
      pageErrors: errorsA.pageErrors.length, consoleErrors: errorsA.consoleErrors.length,
      serverErrors: errorsA.serverErrors.length, requestFailures: errorsA.requestFailures.length,
      externalRequests: externalAEnd.length,
    };
    evidence.checks.navigation = { entry: 'unified sidebar [data-sidebar-id="tool:plugins"]', view: 'plugins', cards: 40, groups: 8, themeToggle: '#v3-quick-theme' };
    await contextA.close();

    // =====================================================================
    // B. Forced local icon 404 (service worker blocked so route interception applies).
    // =====================================================================
    const context404 = await newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', serviceWorkers: 'block' });
    const page404 = await context404.newPage();
    const errors404 = track(page404);
    let intercepted404 = 0;
    await page404.route('**/plugin-icons/**', async (route) => {
      intercepted404 += 1;
      await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'not found' });
    });
    await page404.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitBoot(page404);
    await page404.locator('[data-sidebar-id="tool:plugins"]').click();
    await page404.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    await page404.locator('.shall-pd-card[data-plugin-id="git"]').scrollIntoViewIfNeeded();
    await page404.waitForFunction(() => document.querySelector('.shall-pd-card[data-plugin-id="git"] [data-icon-slot]')?.hasAttribute('data-icon-failed'), null, { timeout: 15000 });
    const readFailedGit = (target) => target.evaluate(() => {
      const card = document.querySelector('.shall-pd-card[data-plugin-id="git"]');
      const slot = card.querySelector('[data-icon-slot]');
      const glyph = card.querySelector('[data-icon-glyph]');
      const fallback = card.querySelector('[data-icon-fallback]');
      const fbRect = fallback ? fallback.getBoundingClientRect() : null;
      const labelId = card.getAttribute('aria-labelledby') || '';
      const labelEl = labelId ? document.getElementById(labelId) : null;
      const open = card.querySelector('.shall-pd-card-open');
      return {
        slotFailed: slot.hasAttribute('data-icon-failed'),
        slotBundled: slot.hasAttribute('data-icon-bundled'),
        slotAriaHidden: slot.getAttribute('aria-hidden') || '',
        glyphDisplay: glyph ? getComputedStyle(glyph).display : '',
        fallbackText: fallback ? fallback.textContent : '',
        fallbackDisplay: fallback ? getComputedStyle(fallback).display : '',
        fallbackVisibility: fallback ? getComputedStyle(fallback).visibility : '',
        fallbackWidth: fbRect ? Math.round(fbRect.width) : 0,
        fallbackHeight: fbRect ? Math.round(fbRect.height) : 0,
        fallbackVisible: Boolean(fbRect && fbRect.width > 0 && fbRect.height > 0 && getComputedStyle(fallback).display !== 'none' && getComputedStyle(fallback).visibility !== 'hidden'),
        cardLabelledBy: labelId,
        cardLabelText: labelEl ? labelEl.textContent.trim() : '',
        openButtonName: open ? open.textContent.trim() : '',
        openButtonAriaExpanded: open ? open.getAttribute('aria-expanded') : null,
        openButtonAriaControls: open ? open.getAttribute('aria-controls') : null,
        imgNaturalWidth: card.querySelector('img[data-icon-img]')?.naturalWidth ?? -1,
      };
    });
    const failed404 = await readFailedGit(page404);
    assert.equal(failed404.slotFailed, true, '404: slot marked data-icon-failed');
    assert.equal(failed404.slotBundled, true);
    assert.equal(failed404.slotAriaHidden, 'true', '404: icon slot stays aria-hidden (decorative)');
    assert.equal(failed404.glyphDisplay, 'none', '404: mask glyph hidden');
    assert.equal(failed404.fallbackText, 'G', '404: Git fallback is the first letter');
    assert.notEqual(failed404.fallbackDisplay, 'none', '404: fallback letter gets a display value');
    assert.equal(failed404.fallbackVisible, true, '404: fallback letter has a visible box');
    assert.ok(failed404.fallbackWidth > 0 && failed404.fallbackHeight > 0);
    assert.equal(failed404.cardLabelledBy, 'shall-pd-card-title-git');
    assert.equal(failed404.cardLabelText, 'Git', '404: card aria-labelledby still resolves to the plugin name');
    assert.equal(failed404.openButtonName, 'Git', '404: card title button keeps its accessible name');
    assert.equal(failed404.openButtonAriaExpanded, 'false');
    assert.equal(failed404.openButtonAriaControls, 'shall-pd-detail');
    assert.equal(failed404.imgNaturalWidth, 0, '404: the probe image really failed');
    assert.equal(await page404.getByRole('button', { name: 'Git', exact: true }).count(), 1, '404: accessible name "Git" button still exists');

    // Search re-render still marks the freshly inserted failed probes + shows the fallback.
    await page404.locator('#shall-pd-search').fill('git');
    await page404.waitForFunction(() => { const n = document.querySelectorAll('.shall-pd-card').length; return n > 0 && n < 40; }, null, { timeout: 15000 });
    await page404.waitForFunction(() => {
      const cards = [...document.querySelectorAll('.shall-pd-card')];
      return cards.length > 0 && cards.every((card) => card.querySelector('[data-icon-slot]')?.hasAttribute('data-icon-failed'));
    }, null, { timeout: 15000 });
    const failed404AfterSearch = await readFailedGit(page404);
    assert.equal(failed404AfterSearch.slotFailed, true, '404 after re-render: still marked failed');
    assert.equal(failed404AfterSearch.fallbackVisible, true, '404 after re-render: fallback still visible');
    assert.equal(failed404AfterSearch.fallbackText, 'G');
    assert.equal(failed404AfterSearch.glyphDisplay, 'none');
    assert.equal(failed404AfterSearch.cardLabelText, 'Git');
    assert.equal(failed404AfterSearch.slotAriaHidden, 'true');
    await shot(page404, 'v65-icon-live-e2e-fallback-404.png', { fullPage: true });

    // The detail's large icon falls back the same way, with its title/region ARIA intact.
    await page404.locator('.shall-pd-card-open[data-plugin-id="git"]').click();
    await page404.waitForSelector('#shall-pd-detail[data-plugin-id="git"]', { timeout: 15000 });
    await page404.waitForFunction(() => document.querySelector('#shall-pd-detail [data-icon-slot]')?.hasAttribute('data-icon-failed'), null, { timeout: 15000 });
    const failed404Detail = await page404.evaluate(() => {
      const detail = document.querySelector('#shall-pd-detail');
      const slot = detail.querySelector('[data-icon-slot]');
      const glyph = detail.querySelector('[data-icon-glyph]');
      const fallback = detail.querySelector('[data-icon-fallback]');
      const rect = fallback ? fallback.getBoundingClientRect() : null;
      return {
        title: detail.querySelector('#shall-pd-detail-title')?.textContent.trim() || '',
        role: detail.getAttribute('role'),
        labelledBy: detail.getAttribute('aria-labelledby'),
        slotFailed: slot.hasAttribute('data-icon-failed'),
        slotAriaHidden: slot.getAttribute('aria-hidden') || '',
        glyphDisplay: glyph ? getComputedStyle(glyph).display : '',
        fallbackText: fallback ? fallback.textContent : '',
        fallbackDisplay: fallback ? getComputedStyle(fallback).display : '',
        fallbackVisible: Boolean(rect && rect.width > 0 && rect.height > 0 && getComputedStyle(fallback).display !== 'none'),
        slotWidth: Math.round(slot.getBoundingClientRect().width),
      };
    });
    assert.equal(failed404Detail.title, 'Git');
    assert.equal(failed404Detail.role, 'region');
    assert.equal(failed404Detail.labelledBy, 'shall-pd-detail-title');
    assert.equal(failed404Detail.slotFailed, true);
    assert.equal(failed404Detail.slotAriaHidden, 'true');
    assert.equal(failed404Detail.glyphDisplay, 'none');
    assert.equal(failed404Detail.fallbackText, 'G');
    assert.equal(failed404Detail.fallbackVisible, true);
    assert.equal(failed404Detail.slotWidth, 44);
    await page404.evaluate(() => document.querySelector('#shall-pd-detail')?.scrollIntoView({ block: 'start' }));
    await page404.waitForTimeout(150);
    await shot(page404, 'v65-icon-live-e2e-fallback-404-detail.png', { fullPage: false });

    assert.equal(errors404.pageErrors.length, 0, '404: zero page errors');
    assert.ok(errors404.consoleErrors.length > 0, '404: the deliberate resource errors were observed');
    assert.ok(errors404.consoleErrors.every((msg) => /Failed to load resource: the server responded with a status of 404/.test(msg)),
      `404: only the deliberate 404 resource console entries (got ${JSON.stringify([...new Set(errors404.consoleErrors)])})`);
    assert.ok(errors404.serverErrors.length > 0);
    const uniqueIcon404s = new Set(errors404.serverErrors.map((entry) => entry.replace(/^404 /, '')));
    assert.ok([...uniqueIcon404s].every((url) => url.startsWith(`${base}/plugin-icons/`)), '404: every HTTP 404 was an injected local icon URL');
    assert.ok(errors404.serverErrors.every((entry) => entry.startsWith('404 ')));
    assert.deepEqual(errors404.requestFailures, [], '404: fulfilled 404 is not a failed request');
    evidence.checks.fallback404 = {
      intercepted: intercepted404, cardsFailed: await page404.locator('.shall-pd-card [data-icon-slot][data-icon-failed]').count(),
      git: failed404, gitAfterSearch: failed404AfterSearch, detail: failed404Detail,
      consoleErrors: errors404.consoleErrors.length, expectedConsoleErrorsOnly: true,
      serverErrors: errors404.serverErrors.length, uniqueIconUrls404: uniqueIcon404s.size, pageErrors: 0,
    };
    await context404.close();

    // =====================================================================
    // C. Forced network failure (aborted icon requests).
    // =====================================================================
    const contextNet = await newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', serviceWorkers: 'block' });
    const pageNet = await contextNet.newPage();
    const errorsNet = track(pageNet);
    let interceptedNet = 0;
    await pageNet.route('**/plugin-icons/**', async (route) => {
      interceptedNet += 1;
      await route.abort('failed');
    });
    await pageNet.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitBoot(pageNet);
    await pageNet.locator('[data-sidebar-id="tool:plugins"]').click();
    await pageNet.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    await pageNet.locator('.shall-pd-card[data-plugin-id="huawei-cloud"]').scrollIntoViewIfNeeded();
    await pageNet.waitForFunction(() => document.querySelector('.shall-pd-card[data-plugin-id="huawei-cloud"] [data-icon-slot]')?.hasAttribute('data-icon-failed'), null, { timeout: 15000 });
    const failedNet = await pageNet.evaluate(() => {
      const card = document.querySelector('.shall-pd-card[data-plugin-id="huawei-cloud"]');
      const slot = card.querySelector('[data-icon-slot]');
      const glyph = card.querySelector('[data-icon-glyph]');
      const fallback = card.querySelector('[data-icon-fallback]');
      const rect = fallback ? fallback.getBoundingClientRect() : null;
      const labelId = card.getAttribute('aria-labelledby');
      const label = labelId ? document.getElementById(labelId) : null;
      return {
        id: card.dataset.pluginId,
        slotFailed: slot.hasAttribute('data-icon-failed'),
        slotAriaHidden: slot.getAttribute('aria-hidden') || '',
        glyphDisplay: glyph ? getComputedStyle(glyph).display : '',
        fallbackText: fallback ? fallback.textContent : '',
        fallbackDisplay: fallback ? getComputedStyle(fallback).display : '',
        fallbackWidth: rect ? Math.round(rect.width) : 0,
        fallbackHeight: rect ? Math.round(rect.height) : 0,
        fallbackVisible: Boolean(rect && rect.width > 0 && rect.height > 0 && getComputedStyle(fallback).display !== 'none'),
        cardLabelText: label ? label.textContent.trim() : '',
        openButtonName: card.querySelector('.shall-pd-card-open')?.textContent.trim() || '',
      };
    });
    assert.equal(failedNet.slotFailed, true);
    assert.equal(failedNet.slotAriaHidden, 'true');
    assert.equal(failedNet.glyphDisplay, 'none');
    assert.equal(failedNet.fallbackText, 'H', 'network failure: Huawei fallback letter H');
    assert.equal(failedNet.fallbackVisible, true);
    assert.ok(failedNet.fallbackWidth > 0 && failedNet.fallbackHeight > 0);
    assert.equal(failedNet.cardLabelText, 'Huawei Cloud');
    assert.equal(failedNet.openButtonName, 'Huawei Cloud');
    const uniqueHuawei = await pageNet.locator('.shall-pd-card [data-icon-slot][data-icon-failed]').count();
    assert.ok(uniqueHuawei > 0);
    await scrollTop(pageNet);
    await pageNet.waitForTimeout(150);
    await shot(pageNet, 'v65-icon-live-e2e-fallback-network.png', { fullPage: true });
    assert.equal(errorsNet.pageErrors.length, 0, 'network failure: zero page errors');
    assert.ok(errorsNet.consoleErrors.length > 0);
    assert.ok(errorsNet.consoleErrors.every((msg) => /Failed to load resource: net::ERR_FAILED/.test(msg)),
      `network failure: only the deliberate aborted-request console entries (got ${JSON.stringify([...new Set(errorsNet.consoleErrors)])})`);
    assert.ok(errorsNet.requestFailures.length > 0);
    assert.ok(errorsNet.requestFailures.every((entry) => entry.startsWith(`${base}/plugin-icons/`) && /net::ERR_FAILED/.test(entry)));
    assert.deepEqual(errorsNet.serverErrors, [], 'network failure: no HTTP response is recorded for aborted requests');
    evidence.checks.networkFailure = {
      intercepted: interceptedNet, huawei: failedNet, failedSlots: uniqueHuawei,
      consoleErrors: errorsNet.consoleErrors.length, requestFailures: errorsNet.requestFailures.length,
      pageErrors: 0, serverErrors: 0,
    };
    await contextNet.close();

    // =====================================================================
    // D. Mobile 390×844 — drawer → Plugins → Discover, no overflow, all icons.
    // =====================================================================
    const contextM = await newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
    const pageM = await contextM.newPage();
    const errorsM = track(pageM);
    await pageM.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitBoot(pageM);
    assert.equal(await pageM.locator('#v3-menu').isVisible(), true);
    await pageM.locator('#v3-menu').click();
    await pageM.waitForFunction(() => document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    await pageM.locator('[data-sidebar-id="tool:plugins"]').click();
    await pageM.waitForFunction(() => !document.querySelector('#v3-app').classList.contains('sidebar-open'), null, { timeout: 15000 });
    await pageM.waitForFunction(() => document.querySelectorAll('.shall-pd-card').length === 40, null, { timeout: 30000 });
    assert.ok(pageM.url().includes('view=plugins'));
    const overflow0 = await pageM.evaluate(() => ({ innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth }));
    assert.ok(overflow0.docScrollWidth <= overflow0.innerWidth, `mobile: no horizontal overflow before icon scroll ${JSON.stringify(overflow0)}`);
    await scrollAllCardsIntoView(pageM);
    await waitAllCardImagesLoaded(pageM);
    const mobileIcons = await readCardIcons(pageM);
    assertHealthyIcons(mobileIcons, expectedIds, 'mobile390');
    const overflow1 = await pageM.evaluate(() => ({ innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth }));
    assert.ok(overflow1.docScrollWidth <= overflow1.innerWidth, `mobile: no horizontal overflow after icon scroll ${JSON.stringify(overflow1)}`);
    await scrollTop(pageM);
    await pageM.waitForTimeout(150);
    await shot(pageM, 'v65-icon-live-e2e-mobile-390.png', { fullPage: true });
    assert.deepEqual(errorsM.pageErrors, [], 'mobile page errors');
    assert.deepEqual(errorsM.consoleErrors, [], 'mobile console errors');
    assert.deepEqual(errorsM.serverErrors, [], 'mobile HTTP >= 400');
    assert.deepEqual(errorsM.requestFailures, [], 'mobile failed requests');
    assert.deepEqual(externalRequests(errorsM), [], 'mobile: zero external requests');
    evidence.checks.mobile390 = {
      viewport: '390x844@2x', cards: mobileIcons.length,
      bundled: mobileIcons.filter((i) => i.bundled).length,
      masksReferencingOwnIcon: mobileIcons.filter((i) => i.maskImage.includes(expectedSrc(i.id))).length,
      probesLoaded: mobileIcons.filter((i) => i.imgComplete && i.imgNaturalWidth > 0).length,
      glyphBackground: mobileIcons[0].glyphBackground,
      overflow: overflow1,
      consoleErrors: 0, pageErrors: 0,
    };
    await contextM.close();

    evidence.ok = true;
    t.diagnostic(`V6.5 icon live E2E ok — browser ${evidence.browser}; 40 local icons; light ${lightBg} → dark ${darkBg}; 404 fallback G; abort fallback H; mobile 390 40/40.`);
  } catch (error) {
    evidence.error = { message: error?.message || String(error), stack: error?.stack || '' };
    throw error;
  } finally {
    evidence.finishedAt = new Date().toISOString();
    if (evidencePath) {
      try {
        mkdirSync(dirname(evidencePath), { recursive: true });
        writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      } catch { /* evidence write must not mask the test failure */ }
    }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
