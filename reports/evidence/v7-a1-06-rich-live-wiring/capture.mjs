// V7-A1-06 (SW-586) — disposable synthetic fixture screenshot + measurement capture.
//
// Usage (from the repo root, keychain-free; in-memory SQLite + dynamic port):
//   node reports/evidence/v7-a1-06-rich-live-wiring/capture.mjs --label before
//   node reports/evidence/v7-a1-06-rich-live-wiring/capture.mjs --label after
//
// Writes screenshots + capture-<label>.json next to this file. No owner data,
// no Keychain/SecureStore, no real model/provider/network call: every output
// string is invented in apps/local-runtime/test/rich-live-fixture.js.

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const args = process.argv.slice(2);
const LABEL = (args[args.indexOf('--label') + 1] || 'after').replace(/[^a-z0-9_-]/gi, '');
const PREFIX = `${LABEL}-`;
const OUT = HERE;
const SHOTS = join(OUT, 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const req = createRequire(join(REPO_ROOT, 'package.json'));
const playwright = req('playwright-core');

async function reservePort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

const savedEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

process.env.SHALL_OWNER_EMAIL = 'sw586-fixture@shall.test';
process.env.SHALL_OWNER_NAME = 'SW-586 Synthetic Owner';

const tempBase = mkdtempSync(join(tmpdir(), 'shall-sw586-rich-capture-'));
const dataDir = join(tempBase, 'data');
mkdirSync(dataDir, { recursive: true });

const { createApp } = await import(pathToFileURL(join(REPO_ROOT, 'apps/local-runtime/src/app.js')).href);
const { serve } = await import('@hono/node-server');
const { RICH_FIXTURE, seedRichFixture } = await import(pathToFileURL(join(REPO_ROOT, 'apps/local-runtime/test/rich-live-fixture.js')).href);

const runtime = createApp({ dbPath: join(tempBase, 'capture.sqlite'), dataDir, autoStartScheduler: false });
const fixture = await seedRichFixture({ app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap });
const port = await reservePort();
const base = `http://127.0.0.1:${port}`;
const server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
await once(server, 'listening');

const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(fixture.workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(fixture.projectId)}&conversationId=${encodeURIComponent(fixture.conversationId)}`;

const evidence = {
  label: LABEL,
  task: 'SW-586 / V7-A1-06 / rich live wiring',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  fixture: { projectId: fixture.projectId, conversationId: fixture.conversationId, messageIds: fixture.seeded.map((m) => m.id), syntheticOnly: true, modelCalls: 0 },
  screenshots: [],
  measurements: {},
  interactions: {},
  diagnostics: { pageErrors: [], consoleErrors: [], failedRequests: [] },
  limits: [],
};

const browser = await playwright.chromium.launch({ headless: true });
evidence.environment.browserVersion = await browser.version();
evidence.environment.playwright = '1.66.1';

async function newPage(opts = {}) {
  const context = await browser.newContext({
    viewport: opts.viewport || { width: 1440, height: 900 },
    colorScheme: opts.colorScheme || 'light',
    reducedMotion: opts.reducedMotion || 'no-preference',
    forcedColors: opts.forcedColors || 'none',
    deviceScaleFactor: 1,
    locale: opts.locale || 'en-US',
  });
  try { await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base }); } catch { /* optional */ }
  const page = await context.newPage();
  page.on('pageerror', (error) => evidence.diagnostics.pageErrors.push(String(error.message || error).slice(0, 500)));
  page.on('console', (message) => { if (message.type() === 'error') evidence.diagnostics.consoleErrors.push(message.text().slice(0, 500)); });
  page.on('response', (response) => { if (response.status() >= 400) evidence.diagnostics.failedRequests.push(`${response.status()} ${response.url()}`); });
  return { context, page };
}

async function boot(page, { locale = 'en', theme = 'light', zoom = 1 } = {}) {
  await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ locale, theme }) => {
    try {
      localStorage.setItem('shall.v3.locale', locale);
      localStorage.setItem('shall.v3.theme', theme);
      localStorage.removeItem('shall.rich.views.v1');
    } catch { /* ignore */ }
  }, { locale, theme });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.message.assistant .rich-response', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll('.message.assistant .rich-response').length >= 2, null, { timeout: 30000 });
  await page.evaluate(() => document.fonts?.ready ?? null);
  if (zoom !== 1) await page.evaluate((z) => { try { document.documentElement.style.zoom = String(z); } catch { /* ignore */ } }, zoom);
  await sleep(250);
}

async function shot(page, name, opts = {}) {
  const file = join(SHOTS, `${PREFIX}${name}.png`);
  if (opts.locator) await opts.locator.screenshot({ path: file, animations: 'disabled' });
  else await page.screenshot({ path: file, fullPage: opts.fullPage === true, animations: 'disabled' });
  const size = statSync(file).size;
  evidence.screenshots.push({ file: file.slice(REPO_ROOT.length + 1), bytes: size, sha256: sha256File(file), viewport: page.viewportSize(), note: opts.note || null });
  return file;
}

async function shotAt(page, name, opts = {}) {
  if (opts.scrollTo === 'top') {
    await page.evaluate(() => { const v = document.querySelector('#v3-view'); if (v) v.scrollTop = 0; });
    await sleep(450);
  } else if (opts.scrollTo) {
    const loc = typeof opts.scrollTo === 'string' ? page.locator(opts.scrollTo).first() : opts.scrollTo;
    await loc.scrollIntoViewIfNeeded();
    await sleep(650);
  }
  return shot(page, name, { note: opts.note || null });
}

async function measure(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const view = document.querySelector('#v3-view');
    const rect = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; };
    const tableWraps = [...document.querySelectorAll('.rich-response .table-wrap')].map((el) => ({ over: el.scrollWidth - el.clientWidth, rect: rect(el) }));
    const clippedCells = [...document.querySelectorAll('.rich-response .message-table th, .rich-response .message-table td')].filter((cell) => {
      const r = cell.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      return cell.scrollWidth > cell.clientWidth + 1 || cell.scrollHeight > cell.clientHeight + 1;
    }).length;
    const scrollableAncestor = (el) => {
      let n = el.parentElement;
      while (n && n !== document.body && n !== document.documentElement) {
        const ox = getComputedStyle(n).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true;
        n = n.parentElement;
      }
      return false;
    };
    const outOfViewport = [...document.querySelectorAll('.rich-response *')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      return r.right > window.innerWidth + 1 || r.left < -1;
    }).filter((el) => !el.closest('.table-wrap') && !scrollableAncestor(el)).length;
    const cs = getComputedStyle(document.querySelector('.rich-response .message-table') || document.body);
    const parseColor = (value) => {
      try {
        const c = document.createElement('canvas'); c.width = 1; c.height = 1;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#010203'; ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      } catch { return null; }
    };
    const composite = (fg, bg) => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3]), 1];
    const effectiveBg = (el) => {
      const stack = []; let n = el;
      while (n && n.nodeType === 1) { stack.push(parseColor(getComputedStyle(n).backgroundColor)); n = n.parentElement; }
      let bg = [255, 255, 255, 1];
      for (let i = stack.length - 1; i >= 0; i -= 1) if (stack[i] && stack[i][3] > 0) bg = composite(stack[i], bg);
      return bg;
    };
    const luminance = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const l1 = luminance(a), l2 = luminance(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100; };
    const contrastTargets = [
      ['body paragraph', '.message.assistant .rich-response p'],
      ['heading', '.message.assistant .rich-response h2'],
      ['table cell', '.message.assistant .rich-response .message-table td'],
      ['table header', '.message.assistant .rich-response .message-table thead th'],
      ['toolbar button', '.message.assistant .rich-response .rich-view-button'],
      ['warning callout', '.message.assistant .rich-response .callout-warning'],
      ['code block', '.message.assistant .rich-response .code-block pre code'],
      ['code header', '.message.assistant .rich-response .code-header'],
      ['copy table button', '.message.assistant .rich-response [data-rich-action="copy-table"]'],
      ['details summary', '.message.assistant .rich-response .rich-details summary'],
      ['message action', '.message.assistant .message-actions .btn'],
    ];
    const contrast = contrastTargets.map(([name, sel]) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const fg = parseColor(getComputedStyle(el).color);
      const bg = effectiveBg(el);
      return { name, ratio: fg ? ratio(fg, bg) : null, color: getComputedStyle(el).color, background: bg.map((v) => Math.round(v)).join(','), fontSize: getComputedStyle(el).fontSize };
    }).filter(Boolean);
    const minContrast = contrast.reduce((m, x) => (x.ratio !== null && x.ratio < m ? x.ratio : m), Infinity);
    return {
      contrast, minContrast: Number.isFinite(minContrast) ? minContrast : null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      docScrollWidth: doc.scrollWidth, docClientWidth: doc.clientWidth, pageOverflow: doc.scrollWidth - doc.clientWidth,
      viewScrollWidth: view?.scrollWidth ?? null, viewClientWidth: view?.clientWidth ?? null,
      tableWraps, clippedCells, outOfViewport,
      tableDisplay: cs.display, tableLayout: cs.tableLayout,
      theadDisplay: getComputedStyle(document.querySelector('.rich-response .message-table thead') || document.body).display,
      richCssLoaded: Boolean(document.getElementById('v3-rich-styles')) || [...document.styleSheets].some((s) => (s.href || '').includes('/v3/rich.css')),
      richOutputNodes: document.querySelectorAll('.rich-response[data-rich-output]').length,
      richControllersUnknown: true,
      messageCount: document.querySelectorAll('.message.assistant').length,
      tableCount: document.querySelectorAll('.rich-response .message-table').length,
      toggles: document.querySelectorAll('[data-rich-view-button]').length,
      blockIds: [...document.querySelectorAll('.rich-response [data-block-id]')].slice(0, 12).map((el) => el.getAttribute('data-block-id')),
      directionSample: document.querySelector('.rich-response p[dir]')?.getAttribute('dir') || null,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      forcedColors: matchMedia('(forced-colors: active)').matches,
      locale: document.documentElement.lang, htmlDir: document.documentElement.dir,
      theme: document.documentElement.getAttribute('data-theme'),
      hasOverflow: doc.scrollWidth > doc.clientWidth + 1,
    };
  });
}

// ---------------------------------------------------------------------------
// 1. Desktop light + dark (1440) — viewport shots at real scroll offsets.
// ---------------------------------------------------------------------------
{
  const { context, page } = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await boot(page, { locale: 'en', theme: 'light' });
  await page.evaluate(() => { const v = document.querySelector('#v3-view'); if (v) v.scrollTop = 0; });
  evidence.measurements.desktopLight = await measure(page);
  await shotAt(page, 'desktop-light-1440-top', { scrollTo: 'top', note: 'real /v3 chat, synthetic EN fixture, desktop light, top of transcript' });
  await shotAt(page, 'desktop-light-1440-derived-list', { scrollTo: '.rich-list-block', note: 'derived list table (Table view by default) desktop light' });
  await shotAt(page, 'desktop-light-1440-checks-table', { scrollTo: '.rich-table-block', note: 'authored checks table desktop light' });
  await shotAt(page, 'desktop-light-1440-mixed-bidi', { scrollTo: 'h3:has-text("Mixed direction")', note: 'mixed exact bidi strings + warning callout + code block' });
  await shotAt(page, 'desktop-light-1440-long-table', { scrollTo: 'h4:has-text("Long table")', note: 'long 12-row table (default expanded)' });
  await shotAt(page, 'desktop-light-1440-ar-message', { scrollTo: page.locator('.message.assistant').nth(1), note: 'Arabic message in the same transcript, desktop light' });
  await context.close();
}
{
  const { context, page } = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await boot(page, { locale: 'en', theme: 'dark' });
  evidence.measurements.desktopDark = await measure(page);
  await shotAt(page, 'desktop-dark-1440-top', { scrollTo: 'top', note: 'desktop dark, top of transcript' });
  await shotAt(page, 'desktop-dark-1440-derived-list', { scrollTo: '.rich-list-block', note: 'desktop dark derived list table' });
  await shotAt(page, 'desktop-dark-1440-checks-table', { scrollTo: '.rich-table-block', note: 'desktop dark authored table' });
  await shotAt(page, 'desktop-dark-1440-long-table', { scrollTo: 'h4:has-text("Long table")', note: 'desktop dark long table' });
  await context.close();
}

// ---------------------------------------------------------------------------
// 2. Phone 390 + 360, light + dark, Arabic RTL.
// ---------------------------------------------------------------------------
{
  const { context, page } = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  await boot(page, { locale: 'en', theme: 'light' });
  evidence.measurements.phone390Light = await measure(page);
  await shotAt(page, 'phone-390-light-top', { scrollTo: 'top', note: '390px phone light top of transcript' });
  await shotAt(page, 'phone-390-light-derived-list', { scrollTo: '.rich-list-block', note: '390px phone: list-table rows stack into labelled cards' });
  await shotAt(page, 'phone-390-light-checks-table', { scrollTo: '.rich-table-block', note: '390px phone authored table stacked rows' });
  await context.close();
}
{
  const { context, page } = await newPage({ viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  await boot(page, { locale: 'en', theme: 'dark' });
  evidence.measurements.phone360Dark = await measure(page);
  await shotAt(page, 'phone-360-dark-top', { scrollTo: 'top', note: '360px phone dark top' });
  await shotAt(page, 'phone-360-dark-derived-list', { scrollTo: '.rich-list-block', note: '360px phone dark stacked list-table' });
  await shotAt(page, 'phone-360-dark-long-table', { scrollTo: 'h4:has-text("Long table")', note: '360px phone dark long table as cards' });
  await context.close();
}
{
  const { context, page } = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  await boot(page, { locale: 'ar', theme: 'light' });
  evidence.measurements.phone390Arabic = await measure(page);
  await shotAt(page, 'phone-390-ar-rtl-top', { scrollTo: 'top', note: '390px phone Arabic locale + RTL document' });
  await shotAt(page, 'phone-390-ar-rtl-ar-message', { scrollTo: page.locator('.message.assistant').nth(1), note: '390px phone Arabic message in RTL' });
  await context.close();
}
{
  const { context, page } = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await boot(page, { locale: 'ar', theme: 'light' });
  evidence.measurements.desktopArabic = await measure(page);
  await shotAt(page, 'desktop-ar-rtl-1440-top', { scrollTo: 'top', note: 'desktop Arabic locale RTL document' });
  await shotAt(page, 'desktop-ar-rtl-1440-ar-message', { scrollTo: page.locator('.message.assistant').nth(1), note: 'desktop Arabic message in RTL' });
  await context.close();
}

// ---------------------------------------------------------------------------
// 3. 200% zoom equivalent (720x450 CSS px) + high-contrast + reduced motion.
// ---------------------------------------------------------------------------
{
  const { context, page } = await newPage({ viewport: { width: 720, height: 450 }, colorScheme: 'light' });
  await boot(page, { locale: 'en', theme: 'light' });
  evidence.measurements.zoom200 = await measure(page);
  await shotAt(page, 'zoom-200-equivalent-720x450-top', { scrollTo: 'top', note: '200% browser zoom equivalent (720x450 CSS px)' });
  await shotAt(page, 'zoom-200-equivalent-720x450-table', { scrollTo: '.rich-table-block', note: '200% zoom equivalent, authored table' });
  await context.close();
}
{
  const { context, page } = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', forcedColors: 'active' });
  await boot(page, { locale: 'en', theme: 'high-contrast' });
  evidence.measurements.highContrast = await measure(page);
  await shotAt(page, 'high-contrast-forced-colors-1440-table', { scrollTo: '.rich-table-block', note: 'high-contrast theme + forced-colors emulation' });
  await context.close();
}
{
  const { context, page } = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
  await boot(page, { locale: 'en', theme: 'light' });
  evidence.measurements.reducedMotion = await measure(page);
  evidence.interactions.reducedMotion = await page.evaluate(() => {
    const copy = document.querySelector('.rich-copy-cell');
    return { mediaMatches: matchMedia('(prefers-reduced-motion: reduce)').matches, copyTransition: copy ? getComputedStyle(copy).transitionDuration : null };
  });
  await shotAt(page, 'reduced-motion-1440-table', { scrollTo: '.rich-table-block', note: 'prefers-reduced-motion: reduce' });
  await context.close();
}

// ---------------------------------------------------------------------------
// 4. Interactions: keyboard Table→Original→reload persistence; copy; export.
//    Only asserted/recorded when the wired rich output exists (after capture).
// ---------------------------------------------------------------------------
{
  const { context, page } = await newPage({ viewport: { width: 1440, height: 900 } });
  await boot(page, { locale: 'en', theme: 'light' });
  const wired = await page.evaluate(() => Boolean(document.querySelector('.rich-response[data-rich-output]')));
  evidence.interactions.wired = wired;
  if (wired) {
    const firstToggle = page.locator('.rich-response [data-rich-view-button="original"]').first();
    await firstToggle.scrollIntoViewIfNeeded();
    await firstToggle.focus();
    await page.keyboard.press('Enter');
    await sleep(150);
    evidence.interactions.keyboardToggle = await page.evaluate(() => {
      const block = [...document.querySelectorAll('[data-rich-list-view]')].find((b) => b.getAttribute('data-rich-list-view') === 'original');
      const original = block?.querySelector('[data-rich-view-button="original"]');
      const table = block?.querySelector('[data-rich-view-button="table"]');
      const prefs = JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}');
      return {
        blockId: block?.getAttribute('data-block-id') || null,
        activeTag: document.activeElement?.tagName || null,
        originalPressed: original?.getAttribute('aria-pressed'), tablePressed: table?.getAttribute('aria-pressed'),
        originalHidden: block?.querySelector('[data-rich-panel="original"]')?.hasAttribute('hidden'),
        tableHidden: block?.querySelector('[data-rich-panel="table"]')?.hasAttribute('hidden'),
        storedView: block ? prefs.blocks?.[block.getAttribute('data-block-id')] : null,
      };
    });
    await shot(page, 'keyboard-toggle-original-list', { locator: page.locator('.rich-list-block').first(), note: 'focus + Enter on Original: original nested list shown, aria-pressed flipped' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.message.assistant .rich-response', { state: 'visible', timeout: 30000 });
    await sleep(400);
    evidence.interactions.rememberedAfterReload = await page.evaluate(() => {
      const block = [...document.querySelectorAll('[data-rich-list-view]')].find((b) => b.getAttribute('data-rich-list-view') === 'original');
      const prefs = JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}');
      return { blockId: block?.getAttribute('data-block-id') || null, storedView: block ? prefs.blocks?.[block.getAttribute('data-block-id')] : null, restored: Boolean(block) };
    });
    await shot(page, 'after-reload-remembered-original', { locator: page.locator('.rich-list-block').first(), note: 'after reload the Original view is restored from localStorage' });

    // Back to Table through the keyboard.
    const tableBtn = page.locator('.rich-response [data-rich-view-button="table"]').first();
    await tableBtn.focus();
    await page.keyboard.press('Space');
    await sleep(120);
    evidence.interactions.keyboardToggleBack = await page.evaluate(() => {
      const block = document.querySelector('[data-rich-list-view]');
      return { view: block?.getAttribute('data-rich-list-view'), tablePressed: block?.querySelector('[data-rich-view-button="table"]')?.getAttribute('aria-pressed') };
    });

    // Copy table via keyboard on its Copy table button.
    const copyTable = page.locator('.rich-response [data-rich-action="copy-table"]').first();
    await copyTable.focus();
    await page.keyboard.press('Enter');
    await sleep(200);
    evidence.interactions.copyTable = await page.evaluate(async () => {
      const table = document.querySelector('.rich-response .message-table');
      const rows = [...table.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('th,td')].map((c) => (c.querySelector('.rich-cell-value')?.textContent || c.textContent || '').replace(/\s+/g, ' ').trim()).join('\t')).join('\n');
      let clipboard = null; try { clipboard = await navigator.clipboard.readText(); } catch { clipboard = null; }
      return { expected: rows, clipboard, equal: clipboard === rows, toast: document.querySelector('#v3-toast')?.textContent || null };
    });
    await shot(page, 'keyboard-copy-table-toast-1440', { note: 'keyboard Copy table -> clipboard TSV + toast feedback' });

    // Copy original Markdown + export .md.
    const copyMd = page.locator('[data-copy-markdown]').first();
    await copyMd.focus();
    await page.keyboard.press('Enter');
    await sleep(200);
    evidence.interactions.copyMarkdown = await page.evaluate(async () => {
      let clipboard = null; try { clipboard = await navigator.clipboard.readText(); } catch { clipboard = null; }
      return { clone: clipboard, length: clipboard?.length ?? null, toast: document.querySelector('#v3-toast')?.textContent || null };
    });
    await shot(page, 'keyboard-copy-markdown-toast-1440', { note: 'keyboard Copy Markdown -> original markdown to clipboard' });

    const exportBtn = page.locator('[data-export-markdown]').first();
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), exportBtn.click()]);
    const dlPath = join(tempBase, 'exported.md');
    await download.saveAs(dlPath);
    evidence.interactions.exportMarkdown = { suggestedFilename: download.suggestedFilename(), bytes: statSync(dlPath).size, sha256: sha256File(dlPath), path: dlPath };
    evidence.interactions.copyMarkdownExportEqual = evidence.interactions.copyMarkdown.clone === readFileSync(dlPath, 'utf8');

    // Selection survives an unchanged poll/re-render and a change in another message.
    evidence.interactions.selection = await page.evaluate(() => {
      const p = document.querySelector('.message.assistant .rich-response p');
      if (!p || !p.firstChild) return { supported: false };
      const range = document.createRange(); range.setStart(p.firstChild, 0); range.setEnd(p.firstChild, Math.min(12, p.firstChild.textContent.length));
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      return { supported: true, selected: sel.toString() };
    });
    await page.evaluate(() => window.__richProbeNode = document.querySelector('.message.assistant'));
    await sleep(2600);
    evidence.interactions.selectionAfterPoll = await page.evaluate(() => ({
      selected: window.getSelection()?.toString() || '',
      sameNode: window.__richProbeNode === document.querySelector('.message.assistant'),
      scrollTop: document.querySelector('#v3-view')?.scrollTop,
    }));
    await context.close();
  }
}

await browser.close();
server.close();
try { runtime.db.close(); } catch { /* ignore */ }
try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* ignore */ }
for (const [k, v] of savedEnv) process.env[k] = v;

const jsonPath = join(OUT, `capture-${LABEL}.json`);
writeFileSync(jsonPath, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ label: LABEL, json: jsonPath, screenshots: evidence.screenshots.length, measurements: Object.keys(evidence.measurements), wired: evidence.interactions.wired ?? null, pageErrors: evidence.diagnostics.pageErrors.slice(0, 5), consoleErrors: evidence.diagnostics.consoleErrors.slice(0, 5) }, null, 2));
