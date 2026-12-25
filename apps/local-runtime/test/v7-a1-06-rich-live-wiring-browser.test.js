// V7-A1-06 (SW-586) — opt-in live Chromium verification of the rich-response
// live wiring. Default runs skip. Keychain-free: legacy local-owner mode with
// auth unconfigured, temp-file SQLite, dynamic loopback port, synthetic
// fixture strings only (apps/local-runtime/test/rich-live-fixture.js).
//
// Run:
//   SHALL_V7_A1_06_RICH_LIVE_E2E=1 \
//   SHALL_V7_A1_06_RICH_LIVE_E2E_EVIDENCE=reports/evidence/v7-a1-06-rich-live-wiring/browser-e2e.json \
//   SHALL_V7_A1_06_RICH_LIVE_E2E_SCREENSHOT_DIR=reports/evidence/v7-a1-06-rich-live-wiring/screenshots \
//   node --test apps/local-runtime/test/v7-a1-06-rich-live-wiring-browser.test.js
//
// Covers: new rich renderer by default (streaming snapshots, resumed reload,
// history), per-message block ids, persisted Table/Original toggle (mouse and
// keyboard), copy table TSV, copy/export original Markdown, long-table
// expand/collapse, partial Markdown chunks, unchanged-poll DOM identity,
// selection preservation (deferred while the selection intersects a streaming
// output), no forced scroll while reading, exact mixed bidi text, desktop/phone
// layout overflow, light/dark/high-contrast contrast and reduced motion, and
// replay after an app restart against the same SQLite file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RUN_LIVE = process.env.SHALL_V7_A1_06_RICH_LIVE_E2E === '1';
const PLAYWRIGHT_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_PATH = process.env.SHALL_V7_A1_06_RICH_LIVE_E2E_EVIDENCE || '';
const SCREENSHOT_DIR = process.env.SHALL_V7_A1_06_RICH_LIVE_E2E_SCREENSHOT_DIR || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live rich-wiring Chromium E2E: set SHALL_V7_A1_06_RICH_LIVE_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

async function reservePort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitFor(page, fn, arg, label, timeout = 15000) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
  } catch (error) {
    throw new Error(`timed out waiting for ${label}: ${error.message}`);
  }
}

test('SW-586 live Chromium: rich responses wired by default (stream/history/restart, toggle, copy/export, bidi, layout)', { skip: SKIP }, async (t) => {
  const savedEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'sw586-live-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'SW-586 Live E2E Owner';

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-sw586-rich-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(tempBase, 'rich-e2e.sqlite');
  const shots = [];
  const evidence = {
    task: 'SW-586 / V7-A1-06 / rich responses live wiring', generatedAt: new Date().toISOString(),
    fixture: 'synthetic only', modelCalls: 0, checks: {}, diagnostics: { pageErrors: [], consoleErrors: [], httpErrors: [] }, shots: [],
  };

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const { RICH_FIXTURE, RICH_STREAM_FIXTURE, seedRichFixture, addStreamingPrompt } = await import('./rich-live-fixture.js');
  const { richMessagePrefix } = await import('../src/richResponses.js');

  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  let runtime = createApp({ dbPath, dataDir, autoStartScheduler: false });
  let server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
  await once(server, 'listening');
  const fixture = await seedRichFixture({ app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap });
  let browser = null;

  try {
    browser = await playwright.chromium.launch({ headless: true });
    evidence.browserVersion = await browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    const page = await context.newPage();
    page.on('pageerror', (error) => evidence.diagnostics.pageErrors.push(String(error.message || error).slice(0, 500)));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 500)); });
    page.on('response', (res) => { if (res.status() >= 400) evidence.diagnostics.httpErrors.push(`${res.status()} ${res.url()}`); });

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(fixture.workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(fixture.projectId)}&conversationId=${encodeURIComponent(fixture.conversationId)}`;
    const shot = async (name) => {
      if (!SCREENSHOT_DIR) return;
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const file = join(SCREENSHOT_DIR, `after-${name}.png`);
      await page.screenshot({ path: file, animations: 'disabled' });
      shots.push({ file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') });
    };

    // =====================================================================
    // 1. Fresh boot: served CSS is last, real rendered rich output, unique ids.
    // =====================================================================
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 2, null, 'two rich outputs');

    const boot = await page.evaluate(() => {
      const links = [...document.head.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href'));
      const out = [...document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')];
      return {
        stylesheets: links,
        styleHref: document.getElementById('v3-rich-styles')?.getAttribute('href') || null,
        outputPrefixes: out.map((n) => n.getAttribute('data-rich-prefix')),
        outputIds: out.map((n) => n.getAttribute('data-rich-output')),
        blockIds: [...document.querySelectorAll('.rich-response [data-block-id]')].map((n) => n.getAttribute('data-block-id')),
        tableLayout: getComputedStyle(document.querySelector('.rich-response .message-table')).tableLayout,
        richFont: getComputedStyle(document.querySelector('.rich-response')).getPropertyValue('--rich-font-size').trim(),
        toolbarButtonRadius: getComputedStyle(document.querySelector('.rich-response .rich-view-button')).borderRadius,
        hasControllerToolbar: document.querySelectorAll('.rich-response .rich-block-toolbar').length,
        tableCount: document.querySelectorAll('.rich-response .message-table').length,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    assert.equal(boot.styleHref, '/v3/rich.css', 'rich.css link injected by the client');
    assert.ok(boot.stylesheets.indexOf('/v3/style.css') < boot.stylesheets.indexOf('/v3/rich.css'), 'rich.css loads after host CSS (cascade wins)');
    assert.deepEqual(boot.outputIds, fixture.seeded.map((m) => m.id), 'rich output containers are keyed by message id');
    assert.deepEqual(boot.outputPrefixes, fixture.seeded.map((m) => richMessagePrefix(m.id)), 'per-message deterministic blockIdPrefix');
    assert.notEqual(boot.outputPrefixes[0], boot.outputPrefixes[1], 'different messages get different prefixes');
    assert.equal(new Set(boot.blockIds).size, boot.blockIds.length, 'no duplicate DOM block ids across messages');
    assert.ok(boot.blockIds.every((id) => id.startsWith('msg-')), 'block ids are namespaced');
    assert.equal(boot.tableLayout, 'fixed', 'rich.css table rules are applied (not inert HTML)');
    assert.equal(boot.toolbarButtonRadius !== '0px' && boot.toolbarButtonRadius !== '', true, 'rich toolbar is styled');
    assert.ok(boot.hasControllerToolbar >= 4, 'renderer toolbars exist');
    assert.ok(boot.tableCount >= 4, 'lists and authored tables render as tables by default');
    assert.equal(boot.docOverflow, 0, 'no desktop page overflow');
    evidence.checks.boot = boot;

    // =====================================================================
    // 2. Table / Original toggle works (click), persists across reload, and
    //    the keyboard flips it back (Space).
    // =====================================================================
    const blockInfo = await page.evaluate(() => {
      const block = document.querySelector('.rich-response [data-rich-list-view]');
      return { id: block.getAttribute('data-block-id'), view: block.getAttribute('data-rich-list-view') };
    });
    assert.equal(blockInfo.view, 'table', 'default is Table');
    await page.locator(`[data-block-id="${blockInfo.id}"] [data-rich-view-button="original"]`).click();
    let toggleState = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const stored = JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}');
      return {
        view: block.getAttribute('data-rich-list-view'),
        tablePressed: block.querySelector('[data-rich-view-button="table"]').getAttribute('aria-pressed'),
        originalPressed: block.querySelector('[data-rich-view-button="original"]').getAttribute('aria-pressed'),
        tableHidden: block.querySelector('[data-rich-panel="table"]').hasAttribute('hidden'),
        originalHidden: block.querySelector('[data-rich-panel="original"]').hasAttribute('hidden'),
        stored: stored.blocks?.[id] || null,
      };
    }, blockInfo.id);
    assert.equal(toggleState.view, 'original');
    assert.equal(toggleState.tablePressed, 'false');
    assert.equal(toggleState.originalPressed, 'true');
    assert.equal(toggleState.tableHidden, true);
    assert.equal(toggleState.originalHidden, false);
    assert.equal(toggleState.stored, 'original', 'view preference is stored in localStorage');
    evidence.checks.toggle = toggleState;
    await shot('toggle-original-list');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 2, null, 'rich outputs after reload');
    const restored = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      return block ? { view: block.getAttribute('data-rich-list-view'), originalPressed: block.querySelector('[data-rich-view-button="original"]').getAttribute('aria-pressed') } : null;
    }, blockInfo.id);
    assert.deepEqual(restored, { view: 'original', originalPressed: 'true' }, 'remembered view restored after reload (controller.applyPreferences)');

    // Keyboard: focus Table button and press Space → back to table.
    const tableButton = page.locator(`[data-block-id="${blockInfo.id}"] [data-rich-view-button="table"]`);
    await tableButton.focus();
    await page.keyboard.press('Space');
    await sleep(100);
    assert.equal(await page.locator(`[data-block-id="${blockInfo.id}"]`).getAttribute('data-rich-list-view'), 'table', 'keyboard toggle Table works');
    assert.equal(await tableButton.getAttribute('aria-pressed'), 'true');
    evidence.checks.keyboardToggle = true;

    // =====================================================================
    // 3. Copy table (TSV) + copy/export original Markdown, byte-exact.
    // =====================================================================
    await page.locator(`[data-block-id="${blockInfo.id}"] [data-rich-action="copy-table"]`).click();
    await sleep(150);
    const copyTable = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const table = block.querySelector('table');
      const expected = [...table.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('th,td')]
        .map((cell) => (cell.querySelector('.rich-cell-value')?.textContent || cell.textContent || '').replace(/\s+/g, ' ').trim()).join('\t')).join('\n');
      return { clipboard: null, expected, toast: document.querySelector('#v3-toast')?.textContent || null };
    }, blockInfo.id);
    copyTable.clipboard = await page.evaluate(async () => { try { return await navigator.clipboard.readText(); } catch { return null; } });
    assert.equal(copyTable.clipboard, copyTable.expected, 'Copy table writes TSV from DOM text (no button chrome)');
    assert.equal(copyTable.toast, 'Copied to clipboard.');
    evidence.checks.copyTable = { equal: true, rows: copyTable.expected.split('\n').length };

    const copyMdButton = page.locator('[data-copy-markdown]').first();
    await copyMdButton.focus();
    await page.keyboard.press('Enter');
    await sleep(200);
    const copied = await page.evaluate(async () => { try { return await navigator.clipboard.readText(); } catch { return null; } });
    assert.equal(copied, RICH_FIXTURE.messages[0].output, 'Copy Markdown returns the original output_text byte-for-byte');
    assert.equal(await page.locator('#v3-toast').textContent(), 'Original Markdown copied.');

    // Arabic message copy too (mixed-direction source stays exact).
    await page.locator('[data-copy-markdown]').nth(1).click();
    await sleep(150);
    assert.equal(await page.evaluate(async () => navigator.clipboard.readText()), RICH_FIXTURE.messages[1].output, 'Arabic Copy Markdown is byte-exact');

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }),
      page.locator('[data-export-markdown]').first().click(),
    ]);
    const exportedPath = join(tempBase, 'exported.md');
    await download.saveAs(exportedPath);
    const exported = readFileSync(exportedPath, 'utf8');
    assert.equal(exported, RICH_FIXTURE.messages[0].output, 'Export .md writes the exact original Markdown');
    assert.equal(download.suggestedFilename(), 'EN-release-readout.md');
    evidence.checks.copyExport = { markdownSha256: sha256(copied), exportedSha256: sha256(exported), bytes: Buffer.byteLength(exported), filename: download.suggestedFilename() };

    // =====================================================================
    // 4. Long table: 12 rows default expanded; expand/collapse toggles.
    // =====================================================================
    const longTable = await page.evaluate(() => {
      const blocks = [...document.querySelectorAll('.rich-table-block')];
      const block = blocks.find((b) => b.querySelector('[data-rich-table]')?.getAttribute('data-row-count') === '12');
      if (!block) return null;
      const wrap = block.querySelector('[data-rich-table]');
      const expand = block.querySelector('[data-rich-action="expand"]');
      return {
        blockId: block.getAttribute('data-block-id'), expanded: wrap.getAttribute('data-expanded'),
        rowCount: wrap.querySelectorAll('tbody tr').length, buttonLabel: expand.textContent.trim(),
        buttonExpanded: expand.getAttribute('aria-expanded'),
      };
    });
    assert.ok(longTable, 'long table exists');
    assert.equal(longTable.expanded, 'true');
    assert.equal(longTable.rowCount, 12);
    assert.equal(longTable.buttonExpanded, 'true');
    assert.equal(longTable.buttonLabel, 'Show fewer rows');
    await page.locator(`[data-block-id="${longTable.blockId}"] [data-rich-action="expand"]`).click();
    await sleep(100);
    let expandState = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const wrap = block.querySelector('[data-rich-table]');
      const rows = [...wrap.querySelectorAll('tbody tr')];
      return { expanded: wrap.getAttribute('data-expanded'), visible: rows.filter((r) => getComputedStyle(r).display !== 'none').length, label: block.querySelector('[data-rich-action="expand"]').textContent.trim(), buttonExpanded: block.querySelector('[data-rich-action="expand"]').getAttribute('aria-expanded') };
    }, longTable.blockId);
    assert.deepEqual(expandState, { expanded: 'false', visible: 8, label: 'Show all rows', buttonExpanded: 'false' }, 'collapse hides rows after 8 and updates aria/label');
    await page.locator(`[data-block-id="${longTable.blockId}"] [data-rich-action="expand"]`).click();
    await sleep(100);
    expandState = await page.evaluate((id) => {
      const wrap = document.querySelector(`[data-block-id="${id}"] [data-rich-table]`);
      return { expanded: wrap.getAttribute('data-expanded'), visible: [...wrap.querySelectorAll('tbody tr')].filter((r) => getComputedStyle(r).display !== 'none').length };
    }, longTable.blockId);
    assert.deepEqual(expandState, { expanded: 'true', visible: 12 }, 'expand restores all 12 rows');
    evidence.checks.longTable = longTable;

    // =====================================================================
    // 5. Mixed bidi: exact decoded text + direction/isolation attributes.
    // =====================================================================
    const bidi = await page.evaluate(() => {
      const out = document.querySelectorAll('.message.assistant .rich-response')[0];
      const ps = [...out.querySelectorAll('p')];
      const arFirst = ps.find((p) => p.textContent.includes('تم دمج'));
      const enFirst = ps.find((p) => p.textContent.includes('DeepSeek'));
      const inlineCode = out.querySelector('code[dir="ltr"]');
      const arOut = document.querySelectorAll('.message.assistant .rich-response')[1];
      const arHeading = arOut.querySelector('h2');
      const arPara = [...arOut.querySelectorAll('p')].find((p) => p.textContent.includes('تم دمج'));
      const arCode = [...arOut.querySelectorAll('table code')].find((c) => c.textContent === 'npm run test');
      return {
        arFirstText: arFirst?.textContent, arFirstDir: arFirst?.getAttribute('dir'), arFirstLang: arFirst?.getAttribute('lang'),
        enFirstText: enFirst?.textContent, enFirstDir: enFirst?.getAttribute('dir'),
        bdiCount: out.querySelectorAll('bdi').length,
        bidiControls: /[\u202A-\u202E\u2066-\u2069]/.test(out.textContent),
        inlineCodeDir: inlineCode?.getAttribute('dir') || null,
        arHeadingDir: arHeading?.getAttribute('dir'), arParaDir: arPara?.getAttribute('dir'), arParaLang: arPara?.getAttribute('lang'),
        arCodeDir: arCode ? getComputedStyle(arCode).direction : null,
        arCodeUnicodeBidi: arCode ? getComputedStyle(arCode).unicodeBidi : null,
      };
    });
    const arLine = 'تم دمج PR #128 في release/v2.4 — نجح 47/50 اختبارًا (94%)، والمتبقي ٣.';
    const enLine = 'DeepSeek خلّص الخطوة ٢ من ٥ في src/app.ts، والتكلفة USD 12.50.';
    assert.equal(bidi.arFirstText, arLine, 'Arabic-first mixed string is decoded exactly (never rewritten/reversed)');
    assert.equal(bidi.arFirstDir, 'rtl');
    assert.equal(bidi.arFirstLang, 'ar');
    assert.equal(bidi.enFirstText, enLine, 'English-first mixed string is decoded exactly');
    assert.equal(bidi.enFirstDir, 'ltr');
    assert.ok(bidi.bdiCount > 0, '<bdi> isolation is emitted for opposite-direction runs');
    assert.equal(bidi.bidiControls, false, 'no bidi control characters injected');
    assert.equal(bidi.inlineCodeDir, 'ltr');
    assert.equal(bidi.arHeadingDir, 'rtl');
    assert.equal(bidi.arParaDir, 'rtl');
    assert.equal(bidi.arParaLang, 'ar');
    assert.equal(bidi.arCodeDir, 'ltr', 'inline code in Arabic text keeps LTR');
    assert.equal(bidi.arCodeUnicodeBidi, 'isolate');
    evidence.checks.bidi = { ...bidi, expectedArabic: arLine, expectedEnglish: enLine };

    // =====================================================================
    // 6. Viewport / zoom layout matrix while reading the default Table view.
    // =====================================================================
    const layout = {};
    for (const [name, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, mid: { width: 1024, height: 768 }, zoom200: { width: 720, height: 450 }, phone390: { width: 390, height: 844 }, phone360: { width: 360, height: 800 } })) {
      await page.setViewportSize(viewport);
      await sleep(250);
      layout[name] = await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const scrollableAncestor = (el) => { let n = el.parentElement; while (n && n !== document.body) { const o = getComputedStyle(n).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; n = n.parentElement; } return false; };
        const out = [...document.querySelectorAll('.rich-response *')].filter((el) => {
          const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return false;
          return (r.right > window.innerWidth + 1 || r.left < -1) && !scrollableAncestor(el);
        }).length;
        const cells = [...document.querySelectorAll('.rich-response .message-table th, .rich-response .message-table td')];
        const clipped = cells.filter((c) => { const r = c.getBoundingClientRect(); if (r.width === 0) return false; return c.scrollWidth > c.clientWidth + 1 || c.scrollHeight > c.clientHeight + 1; }).length;
        const t = document.querySelector('.rich-response .message-table');
        const thead = t.querySelector('thead');
        return {
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          viewOverflow: view.scrollWidth - view.clientWidth,
          outOfViewport: out, clippedCells: clipped,
          tableDisplay: getComputedStyle(t).display, tableLayout: getComputedStyle(t).tableLayout,
          theadDisplay: getComputedStyle(thead).display,
          stickyHeader: thead.querySelector('th') ? getComputedStyle(thead.querySelector('th')).position : null,
          dataLabelBefore: getComputedStyle(t.querySelector('tbody td[data-label]'), '::before').content,
        };
      });
      assert.equal(layout[name].pageOverflow, 0, `${name}: no page-level horizontal overflow`);
      assert.equal(layout[name].viewOverflow, 0, `${name}: transcript view does not overflow`);
      assert.equal(layout[name].outOfViewport, 0, `${name}: no rich content escapes the viewport`);
      assert.equal(layout[name].clippedCells, 0, `${name}: no clipped table cells`);
      const phone = viewport.width <= 680;
      assert.equal(layout[name].tableDisplay, phone ? 'block' : 'table', `${name}: phone rows stack / desktop stays a table`);
      if (phone) { assert.equal(layout[name].theadDisplay, 'none'); assert.ok(layout[name].dataLabelBefore.includes('data-label') || layout[name].dataLabelBefore.length > 2, `${name}: labelled phone cards`); }
      else { assert.equal(layout[name].stickyHeader, 'sticky', `${name}: sticky table header`); }
      await shot(`layout-${name}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    evidence.checks.layout = layout;

    // =====================================================================
    // 7. Light/dark/high-contrast contrast + reduced motion.
    // =====================================================================
    const contrastProbe = async () => page.evaluate(() => {
      const parseColor = (value) => {
        try {
          const c = document.createElement('canvas'); c.width = 1; c.height = 1;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#010203'; ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
        } catch { return null; }
      };
      const composite = (fg, bg) => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3]), 1];
      const bgOf = (el) => { const stack = []; let n = el; while (n && n.nodeType === 1) { stack.push(parseColor(getComputedStyle(n).backgroundColor)); n = n.parentElement; } let bg = [255, 255, 255, 1]; for (let i = stack.length - 1; i >= 0; i -= 1) if (stack[i] && stack[i][3] > 0) bg = composite(stack[i], bg); return bg; };
      const lum = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
      const ratio = (a, b) => { const x = lum(a), y = lum(b); const hi = Math.max(x, y), lo = Math.min(x, y); return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100; };
      const targets = [['paragraph', '.rich-response p'], ['table cell', '.rich-response .message-table td'], ['toolbar button', '.rich-response .rich-view-button'], ['warning callout', '.rich-response .callout-warning'], ['code', '.rich-response .code-block pre code'], ['code header', '.rich-response .code-header'], ['details summary', '.rich-response .rich-details summary']];
      const samples = targets.map(([name, sel]) => {
        const el = document.querySelector(sel); if (!el) return null;
        const fg = parseColor(getComputedStyle(el).color);
        const bg = bgOf(el);
        return {
          name, ratio: fg ? ratio(fg, bg) : null,
          color: fg, background: bg,
          backgroundLuminance: lum(bg),
    };
      }).filter(Boolean);
      return { theme: document.documentElement.getAttribute('data-theme'), min: Math.min(...samples.map((s) => s.ratio)), samples };
    });
    const themes = {};
    for (const theme of ['light', 'dark', 'high-contrast']) {
      await page.evaluate((value) => localStorage.setItem('shall.v3.theme', value), theme);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 2, null, `rich outputs after ${theme} reload`);
      themes[theme] = await contrastProbe();
      assert.equal(themes[theme].theme, theme);
      assert.ok(themes[theme].min >= 4.5, `${theme}: text contrast >= 4.5:1 (min ${themes[theme].min})`);
    }
    // W761-F7: the Vanthor monochrome palette is symmetric (Obsidian on warm
    // ivory, warm ivory on Obsidian), so the light/dark contrast ratio is the
    // same 16.38 by design. Assert the theme switch from resolved colours
    // instead: the paragraph foreground/background must differ and the light
    // canvas must be lighter than the dark one.
    const lightParagraph = themes.light.samples[0];
    const darkParagraph = themes.dark.samples[0];
    assert.notDeepEqual(
      [lightParagraph.color, lightParagraph.background],
      [darkParagraph.color, darkParagraph.background],
      'light and dark resolve different paragraph colours (symmetric palette, so the ratio alone is not a theme-switch signal)',
    );
    assert.ok(lightParagraph.backgroundLuminance > darkParagraph.backgroundLuminance,
      'light theme paragraph background is lighter than the dark theme background');
    evidence.checks.themes = themes;
    await page.evaluate(() => localStorage.setItem('shall.v3.theme', 'light'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 2, null, 'rich outputs back in light');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await page.evaluate(() => ({ matches: matchMedia('(prefers-reduced-motion: reduce)').matches, transition: getComputedStyle(document.querySelector('.rich-copy-cell')).transitionDuration }));
    assert.equal(reduced.matches, true);
    assert.equal(reduced.transition, '0s', 'reduced motion removes the copy-cell transition');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    evidence.checks.reducedMotion = reduced;

    // =====================================================================
    // 8. Streaming: partial Markdown chunks update in place, no duplicates.
    // =====================================================================
    const stream = await addStreamingPrompt({ app: runtime.app, db: runtime.db, projectId: fixture.projectId, conversationId: fixture.conversationId });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(page, () => document.querySelectorAll('.message.assistant').length === 3 && document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 3, null, '3 messages after streaming prompt seed');
    await page.evaluate(() => { window.__out0 = document.querySelectorAll('.message.assistant')[0]; window.__streamOut = document.querySelectorAll('.rich-response[data-rich-output]')[2]; });
    const streamStep0 = await page.evaluate(() => ({ text: document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent, html: document.querySelectorAll('.rich-response[data-rich-output]')[2].innerHTML, count: document.querySelectorAll('.message.assistant').length }));
    assert.ok(streamStep0.text.includes('First chunk still arriving'));

    // chunk 1: an UNCLOSED fenced code block (streaming-safe incomplete state).
    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(RICH_STREAM_FIXTURE.chunks[1], stream.id);
    await waitFor(page, () => document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent.includes('const value = 1'), null, 'streaming chunk 1 rendered');
    const streamStep1 = await page.evaluate(() => {
      const out = document.querySelectorAll('.rich-response[data-rich-output]')[2];
      return { sameNode: out === window.__streamOut, incomplete: out.querySelectorAll('[data-incomplete="true"]').length, text: out.textContent, msgCount: document.querySelectorAll('.message.assistant').length, firstOccurrences: out.textContent.split('First chunk still arriving').length - 1 };
    });
    assert.equal(streamStep1.sameNode, true, 'streaming chunk patches the existing output container (no flicker)');
    assert.ok(streamStep1.incomplete >= 1, 'unclosed fence renders as an incomplete code block safely');
    assert.equal(streamStep1.msgCount, 3, 'no repeated messages/rows');
    assert.equal(streamStep1.firstOccurrences, 1, 'the streamed chunk is not duplicated');
    await shot('streaming-unclosed-fence');

    // chunk 2: fence closed + list; same container node, no duplicates.
    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(RICH_STREAM_FIXTURE.chunks[2], stream.id);
    await waitFor(page, () => document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent.includes('Partial fence closed safely'), null, 'streaming chunk 2 rendered');
    // Help contextual triggers (v1.4.2) are attached by a 40 ms sweep after a
    // streaming innerHTML replacement; let that one-time decoration land before
    // snapshotting HTML, so the "unchanged poll" check compares stable state.
    await sleep(160);
    const streamStep2 = await page.evaluate(() => {
      const out = document.querySelectorAll('.rich-response[data-rich-output]')[2];
      return {
        sameNode: out === window.__streamOut, incomplete: out.querySelectorAll('[data-incomplete="true"]').length,
        rows: out.querySelectorAll('.rich-list-block .message-table tbody tr').length,
        text: out.textContent, msgCount: document.querySelectorAll('.message.assistant').length,
        html: out.innerHTML,
      };
    });
    assert.equal(streamStep2.sameNode, true);
    assert.equal(streamStep2.incomplete, 0, 'closed fence clears the incomplete marker');
    assert.equal(streamStep2.rows, 2, 'completed list renders as a 2-row derived table');
    assert.equal(streamStep2.msgCount, 3);
    await shot('streaming-complete');

    // Unchanged poll: waiting two poll cycles must not touch the output DOM.
    await sleep(2200);
    const unchanged = await page.evaluate(() => ({ sameNode: document.querySelectorAll('.rich-response[data-rich-output]')[2] === window.__streamOut, htmlSame: document.querySelectorAll('.rich-response[data-rich-output]')[2].innerHTML }));
    assert.equal(unchanged.sameNode, true);
    assert.equal(unchanged.htmlSame, streamStep2.html, 'unchanged poll does zero output DOM writes');
    evidence.checks.streaming = { chunk0: streamStep0.count, chunk1: { ...streamStep1, text: undefined }, chunk2: { ...streamStep2, html: undefined, text: undefined } };

    // =====================================================================
    // 9. Selection + scroll preservation during live polling.
    // =====================================================================
    const selectionBefore = await page.evaluate(() => {
      window.__firstAssistant = document.querySelectorAll('.message.assistant')[0];
      const p = window.__firstAssistant.querySelector('.rich-response p');
      const range = document.createRange(); range.setStart(p.firstChild, 0); range.setEnd(p.firstChild, Math.min(12, p.firstChild.textContent.length));
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      return { text: sel.toString() };
    });
    assert.ok(selectionBefore.text.length > 0);
    // change the streaming output (selection lives in the FIRST message, not it)
    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(`${RICH_STREAM_FIXTURE.chunks[2]}\n\nChanged while the first message is selected.`, stream.id);
    await waitFor(page, () => document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent.includes('Changed while the first message is selected'), null, 'stream update while selecting another message');
    const selectionAfter = await page.evaluate(() => ({
      text: window.getSelection()?.toString() || '',
      sameFirstNode: window.__firstAssistant === document.querySelectorAll('.message.assistant')[0],
      anchorInFirst: window.__firstAssistant.contains(window.getSelection()?.anchorNode || null),
    }));
    assert.equal(selectionAfter.text, selectionBefore.text, 'selection in an unchanged message survives a streaming update elsewhere');
    assert.equal(selectionAfter.sameFirstNode, true, 'unchanged message DOM is not replaced by polls');
    assert.equal(selectionAfter.anchorInFirst, true);
    evidence.checks.selection = { before: selectionBefore.text, after: selectionAfter.text, sameFirstNode: selectionAfter.sameFirstNode };

    // A selection that intersects the streaming output defers its replacement...
    const deferred = await page.evaluate(() => {
      const out = document.querySelectorAll('.rich-response[data-rich-output]')[2];
      const p = [...out.querySelectorAll('p')].find((x) => x.textContent.includes('First chunk'));
      const range = document.createRange(); range.setStart(p.firstChild, 0); range.setEnd(p.firstChild, Math.min(10, p.firstChild.textContent.length));
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      window.__selectBefore = sel.toString();
      return { selected: sel.toString() };
    });
    assert.ok(deferred.selected.length > 0);
    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(`${RICH_STREAM_FIXTURE.chunks[2]}\n\nDeferred until the selection collapses.`, stream.id);
    await sleep(2300);
    const stillDeferred = await page.evaluate(() => ({
      selected: window.getSelection()?.toString() || '',
      hasNewText: document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent.includes('Deferred until the selection collapses'),
    }));
    assert.equal(stillDeferred.selected, deferred.selected, 'selection inside the streaming output is preserved');
    assert.equal(stillDeferred.hasNewText, false, 'snapshot replacement deferred while selection intersects it');
    // collapse selection → selectionchange resumes the deferred render
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await waitFor(page, () => document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent.includes('Deferred until the selection collapses'), null, 'deferred snapshot applied after selection collapse');
    evidence.checks.selectionDeferred = { preserved: stillDeferred.selected === deferred.selected, deferred: !stillDeferred.hasNewText };

    // No forced scroll: scroll to top, let a stream chunk arrive through the poll.
    await page.evaluate(() => { document.querySelector('#v3-view').scrollTop = 0; });
    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(`${RICH_STREAM_FIXTURE.chunks[2]}\n\nScrolled-up reader must stay put.`, stream.id);
    await waitFor(page, () => document.querySelectorAll('.rich-response[data-rich-output]')[2].textContent.includes('Scrolled-up reader must stay put'), null, 'stream update while scrolled to top');
    const scrollState = await page.evaluate(() => ({ top: document.querySelector('#v3-view').scrollTop, max: document.querySelector('#v3-view').scrollHeight }));
    assert.equal(scrollState.top, 0, 'a scrolled-up reader is not forced to the bottom by a streaming update');
    assert.ok(scrollState.max > 0);
    evidence.checks.scroll = scrollState;

    // typing/selection in the composer is untouched by polls (focus check)
    await page.locator('#v3-input').click();
    await page.locator('#v3-input').fill('Draft while streaming');
    await sleep(1800);
    assert.equal(await page.locator('#v3-input').inputValue(), 'Draft while streaming', 'composer draft survives a streaming poll');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-input', 'composer focus survives a streaming poll');
    await page.locator('#v3-input').fill('');

    // =====================================================================
    // 10. Restart replay: same SQLite file, same origin/localStorage.
    // =====================================================================
    // Remember a view choice for a block before restart.
    const rememberBlock = await page.evaluate(() => {
      const block = document.querySelector('.rich-response [data-rich-list-view]');
      return block.getAttribute('data-block-id');
    });
    await page.locator(`[data-block-id="${rememberBlock}"] [data-rich-view-button="original"]`).click();
    await sleep(100);
    runtime.db.prepare("UPDATE prompt_runs SET status='completed', completed_at=? WHERE id=?").run(new Date().toISOString(), stream.id);

    await new Promise((res) => server.close(res));
    runtime.db.close();
    runtime = createApp({ dbPath, dataDir, autoStartScheduler: false });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 3, null, 'rich outputs replayed after restart');
    const replay = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const out = document.querySelectorAll('.message.assistant .rich-response[data-rich-output]');
      return {
        messages: document.querySelectorAll('.message.assistant').length,
        outputCount: out.length,
        rememberedView: block?.getAttribute('data-rich-list-view') || null,
        stored: JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}').blocks?.[id] || null,
        firstText: out[0]?.textContent || '',
        streamingRendered: out[2]?.textContent.includes('Scrolled-up reader must stay put') || false,
        tableCount: document.querySelectorAll('.rich-response .message-table').length,
        richCss: Boolean(document.getElementById('v3-rich-styles')),
      };
    }, rememberBlock);
    assert.equal(replay.outputCount, 3, 'history replays from SQLite after restart');
    assert.equal(replay.rememberedView, 'original', 'remembered Table/Original view survives a server restart + reload');
    assert.equal(replay.stored, 'original');
    assert.ok(replay.firstText.includes('Release readout'), 'historical Markdown re-renders richly after restart');
    assert.equal(replay.streamingRendered, true, 'completed streamed message replays');
    assert.equal(replay.richCss, true);
    evidence.checks.replayAfterRestart = replay;

    // =====================================================================
    // 11. Diagnostics: zero page errors / console errors / failed requests.
    // =====================================================================
    assert.deepEqual(evidence.diagnostics.pageErrors, [], 'no page errors');
    assert.deepEqual(evidence.diagnostics.consoleErrors, [], 'no console errors');
    assert.deepEqual(evidence.diagnostics.httpErrors, [], 'no failed HTTP requests');
    evidence.shots = shots;

    if (EVIDENCE_PATH) writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2));
    await context.close();
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    try { await new Promise((res) => server.close(res)); } catch { /* ignore */ }
    try { runtime.db.close(); } catch { /* ignore */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* ignore */ }
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
});
