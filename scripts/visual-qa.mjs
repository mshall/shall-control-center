#!/usr/bin/env node
/**
 * Phase 2 synthetic visual QA — Shall Control Center.
 *
 * Runs an isolated local-runtime server against a throwaway `/tmp` data dir,
 * seeds only fabricated projects/prompts through the public API, then drives
 * headless Google Chrome with a temporary `playwright-core` client. No live
 * data directory is read or written. `package.json` gains no dependency.
 *
 * Usage (from the repository root):
 *   node scripts/visual-qa.mjs
 *
 * One-time temporary client setup (not part of the product dependencies):
 *   npm install --prefix /tmp/shall-visual playwright-core
 *
 * Optional environment overrides:
 *   PLAYWRIGHT_CORE  directory or entry file of playwright-core
 *                    (default /tmp/shall-visual/node_modules/playwright-core)
 *   CHROME_PATH      Chrome executable
 *                    (default /Applications/Google Chrome.app/Contents/MacOS/Google Chrome)
 *   KEEP_QA_DATA=1   keep the /tmp data dir (default: removed after the run)
 *
 * Outputs:
 *   reports/screenshots/phase2-*.png
 *   reports/screenshots/phase2-visual-qa.json
 *
 * The script creates, measures and screenshots the app; it never edits the
 * shell or runtime. A single `data-qa-bubble` attribute is added at runtime to
 * take element screenshots of two user bubbles (it has no visual effect).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'reports', 'screenshots');
const JSON_PATH = join(SHOTS, 'phase2-visual-qa.json');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PW_PATH = process.env.PLAYWRIGHT_CORE || '/tmp/shall-visual/node_modules/playwright-core';
const DATA_DIR = mkdtempSync(join('/tmp', 'shall-visual-phase2-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEWPORTS = {
  desktop: { width: 1440, height: 1000 },
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
};

if (!existsSync(PW_PATH)) {
  console.error('playwright-core not found at ' + PW_PATH);
  console.error('Install the temporary client: npm install --prefix /tmp/shall-visual playwright-core');
  process.exit(2);
}
if (!existsSync(CHROME)) {
  console.error('Chrome not found at ' + CHROME + ' (set CHROME_PATH)');
  process.exit(2);
}
mkdirSync(SHOTS, { recursive: true });

const require = createRequire(import.meta.url);
const { chromium } = require(PW_PATH);

// ---------------------------------------------------------------------------
// Isolated runtime server
// ---------------------------------------------------------------------------
let activeServer = null;
const serverRuns = [];

function freePort() {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

async function startServer() {
  if (activeServer) throw new Error('server already active');
  const port = await freePort();
  const proc = spawn(process.execPath, ['apps/local-runtime/src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SHALL_DATA_DIR: DATA_DIR,
      PORT: String(port),
      SHALL_HOST: '127.0.0.1',
      SHALL_COCKPIT_AUTOSTART: '0',
      SHALL_OWNER_NAME: 'QA Synthetic Owner',
      SHALL_OWNER_EMAIL: 'qa-owner@example.test',
      SHALL_PROMPT_POLL_MS: '50',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const run = { port, pid: proc.pid, logs: '', exit: null };
  proc.stdout.on('data', (d) => { run.logs += String(d); });
  proc.stderr.on('data', (d) => { run.logs += String(d); });
  proc.once('exit', (code, signal) => { run.exit = { code, signal }; });

  let base = null;
  for (let i = 0; i < 150; i++) {
    const m = run.logs.match(/http:\/\/localhost:(\d+)\//);
    if (m) { base = `http://127.0.0.1:${m[1]}`; run.actualPort = Number(m[1]); break; }
    if (proc.exitCode !== null) throw new Error('server exited before listening:\n' + run.logs);
    await sleep(100);
  }
  if (!base) throw new Error('server did not print a listen URL:\n' + run.logs);
  let healthy = false;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(base + '/api/v1/health');
      if (r.ok) { healthy = true; break; }
    } catch { /* not ready yet */ }
    await sleep(100);
  }
  if (!healthy) throw new Error('health endpoint never became ready:\n' + run.logs);
  activeServer = { proc, base, run };
  serverRuns.push(run);
  return activeServer;
}

async function stopServer() {
  if (!activeServer) return;
  const { proc, run } = activeServer;
  activeServer = null;
  if (proc.exitCode !== null) return;
  await new Promise((done) => {
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } done(); }, 8000);
    proc.once('exit', () => { clearTimeout(timer); done(); });
    try { proc.kill('SIGTERM'); } catch { clearTimeout(timer); done(); }
  });
  await sleep(200);
  // run.exit is populated by the exit listener registered in startServer.
  if (run.exit && run.exit.code !== 0 && run.exit.signal !== 'SIGTERM') {
    console.error('[qa] server exit was not clean:', JSON.stringify(run.exit));
  }
}

async function api(path, { method = 'GET', body } = {}) {
  if (!activeServer) throw new Error('no active server');
  const res = await fetch(activeServer.base + path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

// ---------------------------------------------------------------------------
// Result accumulator (incremental JSON, so a failed run still leaves evidence)
// ---------------------------------------------------------------------------
const result = {
  meta: {
    generatedAt: new Date().toISOString(),
    script: 'scripts/visual-qa.mjs',
    scope: 'phase-2 synthetic headless visual QA (worker 6)',
    isolatedDataDir: DATA_DIR,
    dataDirRemovedAfterRun: false,
    viewports: VIEWPORTS,
    chrome: CHROME,
    playwrightCore: PW_PATH,
    serverEnv: { SHALL_COCKPIT_AUTOSTART: '0', SHALL_OWNER_NAME: 'QA Synthetic Owner', SHALL_OWNER_EMAIL: 'qa-owner@example.test', SHALL_PROMPT_POLL_MS: '50' },
    total: 'Synthetic visual QA — not full acceptance; see complete flag.',
  },
  seed: null,
  screenshots: [],
  audits: [],
  scenarios: {},
  buckets: [],
  deepLinks: [],
  states: {},
  persistence: null,
  defects: [],
  remainingGaps: [],
  complete: false,
};
const screenshotNames = new Set();
const buckets = [];

function pngInfo(file) {
  const full = join(SHOTS, file);
  if (!existsSync(full)) return null;
  const buf = readFileSync(full);
  return {
    file: `reports/screenshots/${file}`,
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: statSync(full).size,
  };
}

function flush(complete) {
  result.screenshots = [...screenshotNames].map(pngInfo).filter(Boolean);
  result.buckets = buckets;
  result.complete = complete;
  if (complete) result.meta.dataDirRemovedAfterRun = !process.env.KEEP_QA_DATA;
  writeFileSync(JSON_PATH, JSON.stringify(result, null, 2));
}

function recordShot(name) { screenshotNames.add(name); }

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------
let browser = null;

function trackPage(page, bucket) {
  page.on('console', (m) => { if (m.type() === 'error') bucket.consoleErrors.push(m.text().slice(0, 500)); });
  page.on('pageerror', (e) => bucket.pageErrors.push(String(e.message ?? e).slice(0, 500)));
  page.on('requestfailed', (r) => {
    const u = r.url();
    bucket.requestFailures.push({ url: u.replace(/^http:\/\/127\.0\.0\.1:\d+/, ''), error: r.failure()?.errorText ?? null });
  });
  page.on('response', (r) => {
    if (r.status() >= 400) {
      bucket.httpErrors.push({ status: r.status(), url: r.url().replace(/^http:\/\/127\.0\.0\.1:\d+/, '') });
    }
  });
}

async function openContext(viewport, label, options = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: 'light', ...options });
  const page = await context.newPage();
  const bucket = { label, consoleErrors: [], pageErrors: [], requestFailures: [], httpErrors: [] };
  buckets.push(bucket);
  trackPage(page, bucket);
  return { context, page, bucket };
}

async function setTheme(page, theme) {
  await page.selectOption('#theme', theme);
  await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme, { timeout: 5000 });
  await sleep(260);
}

async function waitEditor(page) {
  try {
    await page.waitForFunction(
      () => !!document.querySelector('#editor .ProseMirror') || document.getElementById('editor')?.isContentEditable === true,
      null, { timeout: 9000 },
    );
  } catch { /* report what is there instead of failing the scenario */ }
  return page.evaluate(() => ({
    tiptap: !!document.querySelector('#editor .ProseMirror'),
    contentEditable: !!document.getElementById('editor')?.isContentEditable,
    editorHeight: Math.round(document.getElementById('editor')?.getBoundingClientRect().height ?? 0),
    composerStatus: document.getElementById('composer-status')?.textContent ?? '',
  }));
}

async function waitForApp(page) {
  await page.waitForSelector('.proj.active', { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll('#metrics .card').length > 0, null, { timeout: 20000 });
  await waitEditor(page);
  await sleep(200);
}

async function clickTab(page, tab) {
  await page.locator(`nav#tabs button[data-tab="${tab}"]`).click();
  await page.waitForFunction((t) => document.querySelector('.panel.active')?.id === 'tab-' + t, tab, { timeout: 10000 });
  await sleep(200);
}

async function waitThread(page) {
  await page.waitForFunction(() => (document.getElementById('thread')?.innerText ?? '').trim().length > 0, null, { timeout: 20000 });
  await sleep(200);
}

async function waitIntegrations(page) {
  await page.waitForFunction(() => document.querySelectorAll('#llm-providers .card').length > 0, null, { timeout: 25000 });
  await sleep(200);
}

async function runDiscovery(page) {
  await page.locator('#agents-discover').click();
  await page.waitForSelector('[data-agent-card]', { timeout: 45000 });
  await page.waitForFunction(() => document.getElementById('agents-onboard-status')?.textContent?.startsWith('Read-only discovery complete'), null, { timeout: 45000 });
  await sleep(350);
}

async function shot(page, file, { fullPage = false } = {}) {
  await page.screenshot({ path: join(SHOTS, file), fullPage, animations: 'disabled', caret: 'hide' });
  recordShot(file);
  return file;
}

async function elementShot(locator, file) {
  await locator.screenshot({ path: join(SHOTS, file), animations: 'disabled' });
  recordShot(file);
  return file;
}

function summaryLine(a) {
  return `[audit] ${a.viewport} ${a.scenario}: overflowX=${a.horizontalPageOverflowPx}px overflowers=${a.overflowersCount} clipped=${a.clippedCount} overlaps=${a.interactiveOverlapsCount} paths=${a.personalPathCount} scrollHeight=${a.documentScrollHeight}`;
}

async function audit(page, viewport, scenario, theme) {
  const layout = await page.evaluate(collectLayout, { viewport, scenario, theme });
  result.audits.push(layout);
  console.log(summaryLine(layout));
  if (layout.overflowersCount) console.log('   first overflowers:', JSON.stringify(layout.overflowers.slice(0, 3)));
  if (layout.clippedCount) console.log('   first clipped:', JSON.stringify(layout.clipped.slice(0, 3)));
  if (layout.interactiveOverlapsCount) console.log('   first overlaps:', JSON.stringify(layout.interactiveOverlaps.slice(0, 3)));
  return layout;
}

async function threadState(page) {
  return page.evaluate(() => {
    const el = document.getElementById('thread');
    return {
      runs: document.querySelectorAll('#thread > div').length,
      waitingBadges: [...el.querySelectorAll('.badge')].filter((b) => b.textContent.includes('waiting for capacity')).length,
      textLength: el.innerText.length,
      head: el.innerText.replace(/\s+/g, ' ').slice(0, 260),
      emptyCard: el.innerText.includes('No prompts yet'),
      composerStatus: document.getElementById('composer-status')?.textContent ?? '',
      threadButtons: [...el.querySelectorAll('button')].map((b) => b.textContent.trim()).slice(0, 12),
    };
  });
}

async function discoveryState(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-agent-card]')];
    return {
      cards: cards.length,
      names: cards.map((c) => c.querySelector('.n')?.textContent?.trim() ?? ''),
      status: document.getElementById('agents-onboard-status')?.textContent ?? '',
      checked: [...document.querySelectorAll('#agent-discovery-grid [data-agent-key]')].filter((e) => e.checked).map((e) => e.dataset.agentKey),
      disabled: [...document.querySelectorAll('#agent-discovery-grid [data-agent-key]')].filter((e) => e.disabled).map((e) => e.dataset.agentKey),
      enabledCards: cards.filter((c) => [...c.querySelectorAll('.badge')].some((b) => b.textContent.trim() === 'Enabled')).map((c) => c.dataset.agentCard),
      selectedNotEnabledCards: cards.filter((c) => c.innerText.includes('Selected · not enabled')).map((c) => c.dataset.agentCard),
      pathTokens: [...new Set([...document.querySelectorAll('#agent-discovery-grid')].flatMap((e) => e.innerText.match(/~\/[^\n]+/g) ?? []))].slice(0, 5),
    };
  });
}

async function mobileDeepLinkChecks() {
  const out = [];
  const cases = [
    ['compose', 'phase2-mobile-compose-deeplink-light.png'],
    ['integrations', 'phase2-mobile-integrations-deeplink-light.png'],
    ['outcomes', null],
  ];
  for (const [tab, shotName] of cases) {
    const c = await openContext(VIEWPORTS.mobile, 'mobile-deeplink-' + tab, { serviceWorkers: 'block' });
    const p = c.page;
    await p.goto(activeServer.base + '/#' + tab, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction((t) => document.querySelector('.panel.active')?.id === 'tab-' + t, tab, { timeout: 15000 });
    if (tab === 'compose') await waitThread(p);
    if (tab === 'integrations') await waitIntegrations(p);
    if (tab === 'outcomes') await p.waitForFunction(() => document.querySelectorAll('#dora-cards .card').length > 0, null, { timeout: 15000 });
    await setTheme(p, 'light');
    const state = await p.evaluate(() => {
      const nav = document.getElementById('tabs');
      const active = document.querySelector('nav#tabs button.active');
      const nr = nav.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      const visible = Math.max(0, Math.min(ar.right, nr.right, window.innerWidth) - Math.max(ar.left, nr.left, 0));
      return {
        hash: location.hash,
        activePanel: document.querySelector('.panel.active')?.id ?? null,
        activeTab: active?.dataset.tab ?? null,
        tabsScrollLeft: Math.round(nav.scrollLeft),
        tabsScrollWidth: nav.scrollWidth,
        tabsClientWidth: nav.clientWidth,
        activeTabVisibleFraction: ar.width ? Math.round((visible / ar.width) * 100) / 100 : 0,
        activeTabRect: { left: Math.round(ar.left), right: Math.round(ar.right) },
        navRect: { left: Math.round(nr.left), right: Math.round(nr.right) },
        contentReady: (document.querySelector('.panel.active')?.innerText ?? '').trim().length > 0,
      };
    });
    if (shotName) await shot(p, shotName);
    out.push(state);
    await c.context.close();
  }
  return out;
}

// ---------------------------------------------------------------------------
// In-page layout audit (passed to page.evaluate; must be self-contained)
// ---------------------------------------------------------------------------
function collectLayout(opts) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rnd = (n) => Math.round(n * 10) / 10;
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(),
    id: el.id || null,
    cls: (typeof el.className === 'string' ? el.className : '').trim().slice(0, 70) || null,
    text: String(el.getAttribute('aria-label') || el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 70),
  });
  const isVisible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true;
    }
    return false;
  };
  const rectOf = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: rnd(r.left), top: rnd(r.top), right: rnd(r.right), bottom: rnd(r.bottom), width: rnd(r.width), height: rnd(r.height) };
  };
  const all = [...document.querySelectorAll('body *')].filter(isVisible);

  const overflowers = [];
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(el)) {
      overflowers.push({ ...describe(el), left: rnd(r.left), right: rnd(r.right), width: rnd(r.width) });
    }
  }

  const clipped = [];
  for (const el of all) {
    if (el.children.length) continue;
    const text = (el.innerText || '').trim();
    if (!text) continue;
    const s = getComputedStyle(el);
    const x = el.scrollWidth > el.clientWidth + 1;
    const y = el.scrollHeight > el.clientHeight + 1;
    if (!x && !y) continue;
    clipped.push({
      ...describe(el),
      axis: x && y ? 'xy' : x ? 'x' : 'y',
      overflowX: s.overflowX,
      overflowY: s.overflowY,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
      ellipsis: s.textOverflow === 'ellipsis',
      whiteSpace: s.whiteSpace,
    });
  }

  const sel = 'button, a[href], select, input:not([type=hidden]), textarea, [contenteditable="true"], summary, [role="button"]';
  const ints = [...new Set([...document.querySelectorAll(sel)])].filter(isVisible)
    .filter((el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh; })
    .map((el) => ({ el, r: el.getBoundingClientRect() }));
  const overlaps = [];
  for (let i = 0; i < ints.length; i++) {
    for (let j = i + 1; j < ints.length; j++) {
      const a = ints[i];
      const b = ints[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w > 2 && h > 2) overlaps.push({ a: describe(a.el), b: describe(b.el), w: rnd(w), h: rnd(h) });
    }
  }

  const projectList = document.getElementById('project-list');
  const tabsNav = document.getElementById('tabs');
  const activeProj = document.querySelector('.proj.active');
  const activeTab = document.querySelector('nav#tabs button.active');
  const visFraction = (el, parent) => {
    if (!el || !parent) return null;
    const r = el.getBoundingClientRect();
    const pr = parent.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.right, pr.right, vw) - Math.max(r.left, pr.left, 0));
    return r.width ? Math.round((visible / r.width) * 100) / 100 : 0;
  };

  const sidebar = document.getElementById('sidebar');
  const maincol = document.getElementById('maincol');
  let sidebarMainOverlap = null;
  if (sidebar && maincol) {
    const a = sidebar.getBoundingClientRect();
    const b = maincol.getBoundingClientRect();
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 2 && h > 2) sidebarMainOverlap = { w: rnd(w), h: rnd(h) };
  }

  const text = document.body.innerText;
  const visibleUserPaths = text.match(/\/Users\/[A-Za-z0-9._-]+/g) ?? [];
  const htmlUserPaths = document.documentElement.innerHTML.match(/\/Users\/[A-Za-z0-9._-]+/g) ?? [];
  const hiddenTemplateUserPaths = [...new Set(htmlUserPaths)]
    .map((p) => p.replace(/^\/Users\/[^/]+/, '/Users/<user>')).slice(0, 3);

  const comp = rectOf('#composer');
  const composerInViewport = !!comp && comp.left >= -1 && comp.right <= vw + 1 && comp.top >= -1 && comp.bottom <= vh + 1;

  return {
    scenario: opts.scenario,
    viewport: opts.viewport,
    theme: opts.theme,
    innerWidth: vw,
    innerHeight: vh,
    documentScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    horizontalPageOverflowPx: Math.max(0, document.documentElement.scrollWidth - vw),
    documentScrollHeight: document.documentElement.scrollHeight,
    activePanel: document.querySelector('.panel.active')?.id ?? null,
    dataTheme: document.documentElement.dataset.theme,
    overflowersCount: overflowers.length,
    overflowers: overflowers.slice(0, 15),
    clippedCount: clipped.length,
    clipped: clipped.slice(0, 15),
    interactiveOverlapsCount: overlaps.length,
    interactiveOverlaps: overlaps.slice(0, 15),
    sidebarMainOverlap,
    composer: comp,
    composerWrap: rectOf('#composer-wrap'),
    composerInViewport,
    thread: rectOf('#thread'),
    sidebar: rectOf('#sidebar'),
    main: rectOf('#maincol'),
    projectList: projectList ? {
      scrollWidth: projectList.scrollWidth,
      clientWidth: projectList.clientWidth,
      scrollLeft: Math.round(projectList.scrollLeft),
      activeProjectText: activeProj?.innerText?.trim().replace(/\s+/g, ' ').slice(0, 60) ?? null,
      activeProjectVisibleFraction: visFraction(activeProj, projectList),
    } : null,
    tabsNav: tabsNav ? {
      scrollWidth: tabsNav.scrollWidth,
      clientWidth: tabsNav.clientWidth,
      scrollLeft: Math.round(tabsNav.scrollLeft),
      activeTabText: activeTab?.innerText?.trim() ?? null,
      activeTabVisibleFraction: visFraction(activeTab, tabsNav),
    } : null,
    threadRuns: document.querySelectorAll('#thread > div').length,
    discoveryCards: document.querySelectorAll('[data-agent-card]').length,
    // Screenshot-relevant metric: paths that are actually rendered as text.
    // The shell's hidden import-dialog template also contains the generic
    // placeholder /Users/you/projects/my-repo, counted separately and sanitized.
    personalPathCount: visibleUserPaths.length,
    personalPathInText: visibleUserPaths.length,
    hiddenTemplateUserPathCount: htmlUserPaths.length,
    hiddenTemplateUserPathSample: hiddenTemplateUserPaths,
  };
}

// ---------------------------------------------------------------------------
// Seeding (fabricated data only)
// ---------------------------------------------------------------------------
const PROMPTS = [
  'Synthetic QA · mixed Arabic/English — اشرح بإيجاز كيف يعمل التدفق المحلي، ثم قارن بين وضع Ask ووضع Execute. This is fabricated test content, not a real request. Keep the word verification.',
  'Synthetic QA · code review: Review this fabricated TypeScript snippet for clarity:\n\n```ts\nconst expected = "verified";\nexport function isVerified(value: string): boolean {\n  return value === expected;\n}\n```\n\nReturn a short checklist.',
  'Synthetic QA · long thread 01: Draft a release-readiness checklist for a fictitious service called Orbit. Cover build, test, documentation, rollback and ownership. Treat every detail as fictional sample content.',
  'Synthetic QA · overflow probe: https://example.test/synthetic/' + 'a'.repeat(160) + '/end — this long unbroken synthetic token should wrap inside the bubble.',
  'ما حالة التحقق من التدفق المحلي؟ هذه بيانات اصطناعية لاختبار العرض فقط، ولا تتضمن أي معلومات حقيقية.',
  'Synthetic QA · long thread 02: Compare two fictional deployment options for a static site: a single server and a managed edge cache. Use only invented numbers.',
  'Synthetic QA · long thread 03: Write three acceptance checks for a fake "Save selected agents" button that must show selected versus enabled separately.',
  'Synthetic QA · long thread 04: List the questions you would ask before touching an unfamiliar repository. This is synthetic sample content for layout only.',
];

async function seedAll() {
  const mk = async (name, description) => (await api('/api/v1/projects', {
    method: 'POST', body: { name, description, kind: 'greenfield' },
  })).project;

  const aurora = await mk('Synthetic Aurora QA', 'Fabricated visual-QA workspace — contains only synthetic test data.');
  const beacon = await mk('Synthetic Beacon QA', 'Second synthetic project for sidebar/list visuals.');
  const empty = await mk('Synthetic Empty QA', 'Empty-state synthetic project — no prompts are seeded here.');
  await api(`/api/v1/projects/${aurora.id}/activate`, { method: 'POST', body: {} });

  const promptIds = [];
  for (const text of PROMPTS) {
    const r = await api('/api/v1/prompts', { method: 'POST', body: { projectId: aurora.id, mode: 'ask', priority: 'medium', promptText: text } });
    promptIds.push(r.id);
  }

  const deadline = Date.now() + 45000;
  let runs = [];
  let queued = -1;
  while (Date.now() < deadline) {
    const d = await api(`/api/v1/prompts?projectId=${encodeURIComponent(aurora.id)}`);
    runs = d.runs;
    queued = d.queued;
    if (queued === 0 && runs.length === PROMPTS.length && runs.every((r) => !['queued', 'running'].includes(r.status))) break;
    await sleep(120);
  }
  const final = await api(`/api/v1/prompts?projectId=${encodeURIComponent(aurora.id)}`);
  runs = final.runs;
  return {
    projects: {
      aurora: { id: aurora.id, name: aurora.name },
      beacon: { id: beacon.id, name: beacon.name },
      empty: { id: empty.id, name: empty.name },
    },
    prompts: { submitted: promptIds.length, ids: promptIds },
    runCount: runs.length,
    queuedAtSettle: final.queued,
    statuses: runs.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {}),
    errors: [...new Set(runs.map((r) => r.error).filter(Boolean))],
    stepsPerRun: runs.map((r) => (r.steps ?? []).length),
    lastRunAt: runs.at(-1)?.created_at ?? null,
    settled: final.queued === 0 && runs.length === PROMPTS.length && runs.every((r) => !['queued', 'running'].includes(r.status)),
  };
}

function persistAgentSummary(agents) {
  const a = (agents ?? []).find((x) => x.key === 'deepseek');
  if (!a) return null;
  return {
    key: a.key,
    selected: a.selected ?? null,
    enabled: a.enabled ?? null,
    installed: a.installed ?? null,
    status: a.status ?? a.healthStatus ?? null,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
let exiting = false;

async function main() {
  console.log('[qa] worktree', ROOT);
  console.log('[qa] isolated data dir', DATA_DIR);
  await startServer();
  console.log('[qa] server #1 at', activeServer.base);

  result.seed = await seedAll();
  console.log('[qa] seed', JSON.stringify({ runCount: result.seed.runCount, statuses: result.seed.statuses, settled: result.seed.settled }));
  flush(false);

  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check'],
  });

  // =========================================================================
  // A. Desktop 1440x1000: Overview light, Command Center light/dark,
  //    Integrations discovery light/dark, UI save, empty state.
  // =========================================================================
  const desktop = await openContext(VIEWPORTS.desktop, 'desktop');
  const dp = desktop.page;
  await dp.goto(activeServer.base + '/', { waitUntil: 'domcontentloaded' });
  await waitForApp(dp);
  result.scenarios.desktop = { editor: await waitEditor(dp) };
  await setTheme(dp, 'light');
  await shot(dp, 'phase2-desktop-overview-light.png');
  await audit(dp, 'desktop', 'overview-light', 'light');

  await clickTab(dp, 'compose');
  await waitThread(dp);
  result.scenarios.desktop.editorActive = await waitEditor(dp);
  await sleep(250);
  result.scenarios.desktop.thread = await threadState(dp);
  await shot(dp, 'phase2-desktop-command-center-light.png');
  await shot(dp, 'phase2-desktop-command-center-light-full.png', { fullPage: true });
  await audit(dp, 'desktop', 'command-center-light', 'light');

  // Mark two user bubbles at runtime for element screenshots / bidi measurements.
  await dp.evaluate(() => {
    for (const run of document.querySelectorAll('#thread > div')) {
      if (run.innerText.includes('Synthetic QA · mixed')) run.firstElementChild?.firstElementChild?.setAttribute('data-qa-bubble', 'mixed');
      if (run.innerText.includes('ما حالة التحقق')) run.firstElementChild?.firstElementChild?.setAttribute('data-qa-bubble', 'arabic');
    }
  });
  const mixed = dp.locator('[data-qa-bubble="mixed"]');
  const arabic = dp.locator('[data-qa-bubble="arabic"]');
  result.scenarios.bubbles = {};
  for (const [name, loc] of [['mixed', mixed], ['arabic', arabic]]) {
    if (await loc.count()) {
      await loc.scrollIntoViewIfNeeded();
      await sleep(200);
      result.scenarios.bubbles[name] = await loc.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          text: el.innerText.slice(0, 240),
          direction: cs.direction,
          dirAttribute: el.getAttribute('dir'),
          whiteSpace: cs.whiteSpace,
          wordBreak: cs.wordBreak,
          overflowWrap: cs.overflowWrap,
          width: Math.round(r.width),
          height: Math.round(r.height),
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          overflowX: cs.overflowX,
        };
      });
      await elementShot(loc, `phase2-${name}-bubble-light.png`);
    }
  }
  await dp.evaluate(() => window.scrollTo(0, 0));
  await sleep(150);

  await setTheme(dp, 'dark');
  await shot(dp, 'phase2-desktop-command-center-dark.png');
  await shot(dp, 'phase2-desktop-command-center-dark-full.png', { fullPage: true });
  await audit(dp, 'desktop', 'command-center-dark', 'dark');

  // Integrations discovery — desktop, light + dark.
  await setTheme(dp, 'light');
  await clickTab(dp, 'integrations');
  await waitIntegrations(dp);
  await runDiscovery(dp);
  result.scenarios.discovery = await discoveryState(dp);
  await shot(dp, 'phase2-desktop-integrations-light.png');
  await elementShot(dp.locator('#agent-discovery-grid'), 'phase2-desktop-integrations-grid-light.png');
  await audit(dp, 'desktop', 'integrations-light', 'light');
  await setTheme(dp, 'dark');
  await shot(dp, 'phase2-desktop-integrations-dark.png');
  await audit(dp, 'desktop', 'integrations-dark', 'dark');
  await setTheme(dp, 'light');

  // Save selection through the real UI and then read the server inventory.
  const deepseekBox = dp.locator('[data-agent-key="deepseek"]');
  if (await deepseekBox.count()) {
    if (!(await deepseekBox.isChecked())) await deepseekBox.check();
    await dp.locator('#agents-save').click();
    await dp.waitForFunction(() => document.getElementById('agents-onboard-status')?.textContent?.startsWith('Saved and verified'), null, { timeout: 45000 });
    await sleep(300);
    const saveUi = await dp.evaluate(() => {
      const card = document.querySelector('[data-agent-card="deepseek"]');
      return {
        status: document.getElementById('agents-onboard-status')?.textContent ?? '',
        checked: [...document.querySelectorAll('#agent-discovery-grid [data-agent-key]')].filter((e) => e.checked).map((e) => e.dataset.agentKey),
        deepseekBadge: card ? [...card.querySelectorAll('.badge')].map((b) => b.textContent.trim()) : [],
        deepseekButtons: card ? [...card.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
      };
    });
    const inv = await api('/api/v1/agent-integrations');
    result.scenarios.saveSelection = { ui: saveUi, apiDeepseek: persistAgentSummary(inv.agents) };
    await shot(dp, 'phase2-desktop-integrations-saved-light.png');
  } else {
    result.scenarios.saveSelection = { error: 'deepseek checkbox not present in discovery grid' };
  }

  // Empty-state: switch to the synthetic empty project through the sidebar.
  await clickTab(dp, 'compose');
  await waitThread(dp);
  await dp.locator('.proj', { hasText: 'Synthetic Empty QA' }).click({ position: { x: 30, y: 10 } });
  await dp.waitForFunction(() => document.querySelector('.proj.active')?.innerText.includes('Synthetic Empty QA'), null, { timeout: 15000 });
  await dp.waitForFunction(() => document.getElementById('thread')?.innerText.includes('No prompts yet'), null, { timeout: 15000 });
  await sleep(250);
  const emptyUi = await dp.evaluate(() => ({
    activeProject: document.querySelector('.proj.active')?.innerText?.trim().replace(/\s+/g, ' ').slice(0, 60) ?? null,
    threadText: document.getElementById('thread')?.innerText?.trim() ?? '',
    threadRuns: document.querySelectorAll('#thread > div').length,
    composerStatus: document.getElementById('composer-status')?.textContent ?? '',
    activePanel: document.querySelector('.panel.active')?.id ?? null,
  }));
  await shot(dp, 'phase2-desktop-empty-light.png');
  const emptyAudit = await audit(dp, 'desktop', 'empty-compose-light', 'light');

  // Restore the Aurora project (also the active project that must survive a restart).
  await dp.locator('.proj', { hasText: 'Synthetic Aurora QA' }).click({ position: { x: 30, y: 10 } });
  await dp.waitForFunction(() => document.querySelector('.proj.active')?.innerText.includes('Synthetic Aurora QA'), null, { timeout: 15000 });
  await wpThreadRestore(dp);
  const restoredRuns = await dp.evaluate(() => document.querySelectorAll('#thread > div').length);
  result.scenarios.emptyState = { ui: emptyUi, auditSummary: { overflowers: emptyAudit.overflowersCount, clipped: emptyAudit.clippedCount, overlaps: emptyAudit.interactiveOverlapsCount }, restoredRuns };
  await desktop.context.close();

  // =========================================================================
  // B. Tablet 768x1024 and Mobile 390x844: light + dark.
  // =========================================================================
  for (const [label, viewport] of [['tablet', VIEWPORTS.tablet], ['mobile', VIEWPORTS.mobile]]) {
    const c = await openContext(viewport, label);
    const p = c.page;
    await p.goto(activeServer.base + '/', { waitUntil: 'domcontentloaded' });
    await waitForApp(p);
    result.scenarios[label] = { editor: await waitEditor(p) };
    await setTheme(p, 'light');
    await shot(p, `phase2-${label}-overview-light.png`);
    await audit(p, label, 'overview-light', 'light');

    await clickTab(p, 'compose');
    await waitThread(p);
    result.scenarios[label].editorActive = await waitEditor(p);
    await sleep(250);
    result.scenarios[label].thread = await threadState(p);
    await shot(p, `phase2-${label}-command-center-light.png`);
    await shot(p, `phase2-${label}-command-center-light-full.png`, { fullPage: true });
    await audit(p, label, 'command-center-light', 'light');
    // Scroll to the end to confirm the sticky composer sits in flow after the
    // last run (no overlap with the final content at max scroll).
    await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await sleep(300);
    await shot(p, `phase2-${label}-command-center-light-bottom.png`);
    await audit(p, label, 'command-center-light-bottom', 'light');
    await p.evaluate(() => window.scrollTo(0, 0));
    await sleep(200);
    await setTheme(p, 'dark');
    await shot(p, `phase2-${label}-command-center-dark.png`);
    await audit(p, label, 'command-center-dark', 'dark');
    await setTheme(p, 'light');

    await clickTab(p, 'integrations');
    await waitIntegrations(p);
    await runDiscovery(p);
    result.scenarios[label].discovery = await discoveryState(p);
    await shot(p, `phase2-${label}-integrations-light.png`);
    await audit(p, label, 'integrations-light', 'light');
    await setTheme(p, 'dark');
    await shot(p, `phase2-${label}-integrations-dark.png`);
    await audit(p, label, 'integrations-dark', 'dark');
    await c.context.close();
  }

  // =========================================================================
  // C. Deep-link / tab-loader checks (fresh page loads, not clicks).
  // =========================================================================
  const deep = await openContext({ width: 1280, height: 900 }, 'deep-link');
  for (const tab of ['compose', 'integrations', 'models', 'kanban', 'outcomes', 'cost', 'workforce', 'fleet']) {
    const page = await deep.context.newPage();
    trackPage(page, deep.bucket);
    const started = Date.now();
    let ready = false;
    let error = null;
    try {
      await page.goto(activeServer.base + '/#' + tab, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction((t) => {
        if (document.querySelector('.panel.active')?.id !== 'tab-' + t) return false;
        const n = (sel) => document.querySelectorAll(sel).length;
        if (t === 'compose') return document.querySelectorAll('#thread > div').length > 0;
        if (t === 'integrations') return n('#llm-providers .card') > 0;
        if (t === 'models') return n('#models > *') > 0;
        if (t === 'kanban') return n('#kanban-board .col') > 0;
        if (t === 'outcomes') return n('#dora-cards .card') > 0;
        if (t === 'cost') return n('#cost-policy .card') > 0;
        if (t === 'workforce') return n('#wf-overview .card') > 0;
        if (t === 'fleet') return n('#agents .card') > 0;
        return true;
      }, tab, { timeout: 25000 });
      ready = true;
    } catch (e) {
      error = String(e.message ?? e).slice(0, 200);
    }
    const state = await page.evaluate(() => {
      const active = document.querySelector('nav#tabs button.active');
      return {
        hash: location.hash,
        activePanel: document.querySelector('.panel.active')?.id ?? null,
        activeNavTab: active?.dataset.tab ?? null,
        threadRuns: document.querySelectorAll('#thread > div').length,
        integrationCards: document.querySelectorAll('#llm-providers .card').length,
        modelCards: document.querySelectorAll('#models > *').length,
        kanbanCols: document.querySelectorAll('#kanban-board .col').length,
        doraCards: document.querySelectorAll('#dora-cards .card').length,
        costCards: document.querySelectorAll('#cost-policy .card').length,
        workforceCards: document.querySelectorAll('#wf-overview .card').length,
        fleetCards: document.querySelectorAll('#agents .card').length,
        sampleText: (document.querySelector('.panel.active')?.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 140),
      };
    });
    result.deepLinks.push({ tab, ready, ms: Date.now() - started, error, ...state });
    if (tab === 'cost') {
      result.states.errorCost = await page.evaluate(() => ({
        costPolicyText: (document.getElementById('cost-policy')?.innerText ?? '').trim().slice(0, 300),
        costAwsChildren: document.getElementById('cost-aws')?.children.length ?? -1,
        costProvidersChildren: document.getElementById('cost-providers')?.children.length ?? -1,
        costPolicyCards: document.querySelectorAll('#cost-policy .card').length,
      }));
      await shot(page, 'phase2-desktop-error-cost.png');
    }
    console.log('[deep-link]', tab, ready ? 'ready' : 'TIMEOUT', Date.now() - started + 'ms', 'activePanel=' + state.activePanel);
    await page.close();
  }
  await deep.context.close();

  result.scenarios.mobileDeepLinks = await mobileDeepLinkChecks();
  console.log('[mobile-deeplink]', JSON.stringify(result.scenarios.mobileDeepLinks));

  // =========================================================================
  // D. Loading / error states via request interception (DOM only, no product edits).
  // =========================================================================
  // D1. Overview loading: hold /api/v1/state/summary, observe the loading copy.
  {
    const c = await openContext(VIEWPORTS.desktop, 'state-loading-overview', { serviceWorkers: 'block' });
    const p = c.page;
    let release;
    const gate = new Promise((r) => { release = r; });
    let intercepted = 0;
    await p.route((url) => url.pathname === '/api/v1/state/summary', async (route) => { intercepted++; await gate; await route.continue(); });
    await p.goto(activeServer.base + '/', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.getElementById('status')?.textContent?.includes('Loading verified platform state'), null, { timeout: 10000 });
    await sleep(300);
    const state = await p.evaluate(() => ({
      statusText: document.getElementById('status')?.textContent ?? '',
      metricCards: document.querySelectorAll('#metrics .card').length,
      ariaBusy: document.getElementById('status')?.getAttribute('aria-busy'),
      hasSpinner: !!document.querySelector('#tab-overview [class*="spinner"], #tab-overview [role="progressbar"]'),
    }));
    await shot(p, 'phase2-desktop-loading-overview.png');
    await audit(p, 'desktop', 'loading-overview', 'dark');
    release();
    let recovered = false;
    try {
      await p.waitForFunction(() => document.querySelectorAll('#metrics .card').length > 0, null, { timeout: 12000 });
      recovered = true;
    } catch { /* recorded below */ }
    result.states.loadingOverview = { intercepted, ...state, recovered, pageErrors: [...c.bucket.pageErrors], consoleErrors: [...c.bucket.consoleErrors] };
    await c.context.close();
  }

  // D2. Command Center loading: hold the thread request; the UI has no loading placeholder.
  {
    const c = await openContext(VIEWPORTS.desktop, 'state-loading-thread', { serviceWorkers: 'block' });
    const p = c.page;
    let release;
    const gate = new Promise((r) => { release = r; });
    let intercepted = 0;
    await p.route((url) => url.pathname === '/api/v1/prompts' && url.searchParams.has('projectId'), async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      intercepted++;
      await gate;
      await route.continue();
    });
    await p.goto(activeServer.base + '/#compose', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.querySelector('.panel.active')?.id === 'tab-compose', null, { timeout: 12000 });
    await waitEditor(p);
    await sleep(500);
    const state = await p.evaluate(() => ({
      threadChildren: document.querySelectorAll('#thread > *').length,
      threadText: (document.getElementById('thread')?.innerText ?? '').trim(),
      composerStatus: document.getElementById('composer-status')?.textContent ?? '',
      threadAriaBusy: document.getElementById('thread')?.getAttribute('aria-busy'),
      hasLoadingIndicator: !!document.querySelector('#tab-compose [role="progressbar"], #tab-compose [aria-busy="true"], #tab-compose [class*="skeleton"], #tab-compose [class*="spinner"]'),
    }));
    await shot(p, 'phase2-desktop-loading-thread.png');
    release();
    let recoveredRuns = 0;
    try {
      await p.waitForFunction(() => (document.getElementById('thread')?.innerText ?? '').includes('waiting for capacity'), null, { timeout: 12000 });
      recoveredRuns = await p.evaluate(() => document.querySelectorAll('#thread > div').length);
    } catch { /* recorded below */ }
    result.states.loadingThread = { intercepted, ...state, recoveredRuns };
    await c.context.close();
  }

  // D3. Thread HTTP 500: the UI renders the returned error string, with no retry.
  {
    const c = await openContext(VIEWPORTS.desktop, 'state-error-http', { serviceWorkers: 'block' });
    const p = c.page;
    await p.route((url) => url.pathname === '/api/v1/prompts' && url.searchParams.has('projectId'), async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic QA error: conversation store unavailable (fabricated).' }) });
    });
    await p.goto(activeServer.base + '/#compose', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => (document.getElementById('thread')?.innerText ?? '').includes('Synthetic QA error'), null, { timeout: 15000 });
    await waitEditor(p);
    await sleep(300);
    const state = await p.evaluate(() => ({
      threadText: (document.getElementById('thread')?.innerText ?? '').trim(),
      threadButtons: [...document.querySelectorAll('#thread button')].map((b) => b.textContent.trim()),
      threadRole: document.getElementById('thread')?.getAttribute('role'),
      composerStatus: document.getElementById('composer-status')?.textContent ?? '',
      hasRetry: !!document.querySelector('#thread button'),
    }));
    await shot(p, 'phase2-desktop-error-thread-http.png');
    result.states.errorHttp = { ...state, consoleErrors: [...c.bucket.consoleErrors], pageErrors: [...c.bucket.pageErrors] };
    await c.context.close();
  }

  // D4. Thread network failure (request aborted): loadThread has no catch path.
  {
    const c = await openContext(VIEWPORTS.desktop, 'state-error-network', { serviceWorkers: 'block' });
    const p = c.page;
    await p.route((url) => url.pathname === '/api/v1/prompts' && url.searchParams.has('projectId'), async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      await route.abort('failed');
    });
    await p.goto(activeServer.base + '/#compose', { waitUntil: 'domcontentloaded' });
    await waitEditor(p);
    await sleep(1500);
    const state = await p.evaluate(() => ({
      threadChildren: document.querySelectorAll('#thread > *').length,
      threadText: (document.getElementById('thread')?.innerText ?? '').trim(),
      composerStatus: document.getElementById('composer-status')?.textContent ?? '',
      hasErrorUi: !!document.querySelector('#thread .card'),
    }));
    await shot(p, 'phase2-desktop-error-thread-network.png');
    result.states.errorNetwork = { ...state, consoleErrors: [...c.bucket.consoleErrors], pageErrors: [...c.bucket.pageErrors], requestFailures: [...c.bucket.requestFailures] };
    await c.context.close();
  }

  // D5. Discovery HTTP 500: status text should surface the server error.
  {
    const c = await openContext(VIEWPORTS.desktop, 'state-error-discovery', { serviceWorkers: 'block' });
    const p = c.page;
    await p.route((url) => url.pathname === '/api/v1/agent-integrations/discover', async (route) => {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic QA discovery failure (fabricated).' }) });
    });
    await p.goto(activeServer.base + '/#integrations', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.querySelector('.panel.active')?.id === 'tab-integrations', null, { timeout: 12000 });
    await waitIntegrations(p);
    await p.locator('#agents-discover').click();
    await sleep(500);
    const state = await p.evaluate(() => ({
      status: document.getElementById('agents-onboard-status')?.textContent ?? '',
      cards: document.querySelectorAll('[data-agent-card]').length,
      gridText: (document.getElementById('agent-discovery-grid')?.innerText ?? '').trim().slice(0, 200),
    }));
    await shot(p, 'phase2-desktop-error-discovery.png');
    result.states.errorDiscovery = { ...state, consoleErrors: [...c.bucket.consoleErrors], pageErrors: [...c.bucket.pageErrors] };
    await c.context.close();
  }

  // =========================================================================
  // E. Restart persistence — same isolated data dir, new server process & port.
  // =========================================================================
  const invBefore = await api('/api/v1/agent-integrations');
  const projectsBefore = await api('/api/v1/projects');
  const beforePort = activeServer.run.actualPort;
  await stopServer();
  await startServer();
  console.log('[qa] server #2 (restarted) at', activeServer.base);
  const invAfter = await api('/api/v1/agent-integrations');
  const projectsAfter = await api('/api/v1/projects');
  const runsAfter = await api(`/api/v1/prompts?projectId=${encodeURIComponent(result.seed.projects.aurora.id)}`);

  const post = await openContext(VIEWPORTS.desktop, 'after-restart');
  const pp = post.page;
  await pp.goto(activeServer.base + '/#integrations', { waitUntil: 'domcontentloaded' });
  await pp.waitForFunction(() => document.querySelector('.panel.active')?.id === 'tab-integrations', null, { timeout: 12000 });
  await waitIntegrations(pp);
  await runDiscovery(pp);
  await setTheme(pp, 'light');
  const postUi = await discoveryState(pp);
  const postDeepseek = await pp.evaluate(() => {
    const card = document.querySelector('[data-agent-card="deepseek"]');
    const box = document.querySelector('[data-agent-key="deepseek"]');
    return {
      checkboxPresent: !!box,
      checked: !!box?.checked,
      badge: card ? [...card.querySelectorAll('.badge')].map((b) => b.textContent.trim()) : [],
      buttons: card ? [...card.querySelectorAll('button')].map((b) => b.textContent.trim()) : [],
    };
  });
  await shot(pp, 'phase2-desktop-integrations-after-restart-light.png');
  await audit(pp, 'desktop', 'integrations-after-restart-light', 'light');
  await post.context.close();

  result.persistence = {
    beforeRestart: { port: beforePort, apiDeepseek: persistAgentSummary(invBefore.agents), activeProject: projectsBefore.projects.find((p) => p.active)?.name ?? null },
    afterRestart: {
      port: activeServer.run.actualPort,
      apiDeepseek: persistAgentSummary(invAfter.agents),
      activeProject: projectsAfter.projects.find((p) => p.active)?.name ?? null,
      projects: projectsAfter.projects.map((p) => p.name),
      promptRuns: runsAfter.runs.length,
      promptStatuses: runsAfter.runs.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {}),
      ui: postUi,
      deepseekCard: postDeepseek,
    },
  };
  console.log('[persistence]', JSON.stringify(result.persistence, null, 2));

  await browser.close();
  browser = null;
  await stopServer();
}

async function wpThreadRestore(page) {
  // After switching projects back, wait for the thread to repopulate.
  await waitThread(page);
  await page.waitForFunction(() => document.querySelectorAll('#thread > div').length > 0, null, { timeout: 15000 }).catch(() => {});
  await sleep(200);
}

try {
  await main();
  exiting = true;
  flush(true);
  console.log('[qa] complete — metrics:', JSON_PATH);
} catch (error) {
  console.error('[qa] FAILED:', error?.stack ?? error);
  result.meta.error = String(error?.message ?? error).slice(0, 1000);
  try { flush(false); } catch { /* best effort */ }
  process.exitCode = 1;
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  try { await stopServer(); } catch { /* ignore */ }
  result.serverRuns = serverRuns.map((r) => ({ port: r.actualPort, pid: r.pid, exit: r.exit, logHead: r.logs.slice(0, 500).replace(/\/Users\/[^/\s]+/g, '~') }));
  if (result.complete && !process.env.KEEP_QA_DATA) {
    try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* leave for inspection */ }
  }
  try {
    writeFileSync(JSON_PATH, JSON.stringify({ ...result, screenshots: [...screenshotNames].map(pngInfo).filter(Boolean) }, null, 2));
  } catch { /* ignore */ }
  if (!exiting) process.exitCode = process.exitCode ?? 1;
}
