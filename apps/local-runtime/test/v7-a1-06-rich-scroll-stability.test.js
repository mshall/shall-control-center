// V7.1 SW-596 (H04/H08 + W594-F2) — streaming scroll stability on the rich
// transcript: a scrolled-up reader keeps the EXACT scrollTop when a streaming
// snapshot patches the last message (no smooth-animation residual drift), and
// a reader at the bottom is still followed.
//
// KEYCHAIN-FREE. Never run root `npm test`. Targeted entry:
//   node --test apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js
//
// The opt-in live Chromium case uses legacy local-owner mode (auth
// unconfigured), a temp SQLite file, a dynamic loopback port, synthetic fixture
// text only and clears every SHALL_* env var for its duration:
//   SHALL_V7_A1_06_SCROLL_E2E=1 \
//   SHALL_V7_A1_06_SCROLL_EVIDENCE=reports/evidence/v7-a1-06-rich-scroll-stability-2026-12-23.json \
//   node --test apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CLIENT_PATH = join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const CLIENT = readFileSync(CLIENT_PATH, 'utf8');

const RUN_LIVE = process.env.SHALL_V7_A1_06_SCROLL_E2E === '1';
const EVIDENCE_PATH = process.env.SHALL_V7_A1_06_SCROLL_EVIDENCE
  ? resolve(REPO_ROOT, process.env.SHALL_V7_A1_06_SCROLL_EVIDENCE) : '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in live Chromium scroll test: set SHALL_V7_A1_06_SCROLL_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

// ---------------------------------------------------------------------------
// Always-on static + VM checks.
// ---------------------------------------------------------------------------

function renderChatSource() {
  const start = CLIENT.indexOf('function renderChat(');
  const end = CLIENT.indexOf('async function loadChat(', start);
  assert.ok(start > 0 && end > start, 'renderChat body boundaries exist');
  return CLIENT.slice(start, end);
}

test('SW-596 W594-F2 static — the scrolled-up restore uses the instant CSSOM bypass, not a smooth scrollTop assignment', () => {
  assert.ok(CLIENT.includes('function setTranscriptScroll(el, top)'), 'dedicated instant scroll helper exists');
  const helperStart = CLIENT.indexOf('function setTranscriptScroll(el, top)');
  const helper = CLIENT.slice(helperStart, helperStart + 1400);
  assert.ok(helper.includes("el.scrollTo({ top: y, behavior: 'instant' })"), 'helper calls scrollTo with behavior instant');
  assert.ok(helper.includes("el.style.scrollBehavior = 'auto'"), 'fallback switches scrollBehavior to auto around the assignment');
  const chat = renderChatSource();
  // Both transcript render paths (incremental rich patch + full rebuild) now
  // restore the pre-patch scrollTop through the instant helper.
  assert.equal((chat.match(/else setTranscriptScroll\(el, scrollBefore\);/g) || []).length, 2, 'both render paths restore scrollBefore instantly');
  assert.equal(/el\.scrollTop = scrollBefore/.test(chat), false, 'no smooth scrollTop restore remains');
  // Follow-bottom behaviour for a reader already near the bottom is unchanged.
  assert.equal((chat.match(/if \(forceBottom \|\| nearBottom\) el\.scrollTop = el\.scrollHeight;/g) || []).length, 2, 'near-bottom follow unchanged');
  // W594-F2 pre-fix sensitivity: the base revision had no instant restore.
  let preFix = null;
  try {
    preFix = execFileSync('git', ['show', '941e30e5:apps/local-runtime/src/v3-client.js'], {
      cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch { /* history unavailable: sensitivity check skipped */ }
  if (preFix) {
    assert.equal(preFix.includes('setTranscriptScroll'), false, 'pre-fix client has no instant transcript restore');
    const preChat = preFix.slice(preFix.indexOf('function renderChat('), preFix.indexOf('async function loadChat('));
    assert.ok(preChat.includes('else el.scrollTop = scrollBefore;'), 'pre-fix client used the smooth scrollTop restore');
  }
});

function makeFakeDocument() {
  const noop = () => {};
  const makeElement = () => ({
    innerHTML: '', textContent: '', value: '', dataset: {}, hidden: false,
    style: { setProperty: noop, getPropertyValue: () => '' },
    classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
    setAttribute: noop, getAttribute: () => null, removeAttribute: noop,
    addEventListener: noop, removeEventListener: noop, appendChild: () => {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    focus: noop, click: noop, scrollIntoView: noop,
  });
  const document = {
    documentElement: Object.assign(makeElement(), { lang: 'en', dir: 'ltr', clientWidth: 1200, clientHeight: 800 }),
    body: makeElement(), head: makeElement(), activeElement: null,
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: noop, removeEventListener: noop, createElement: () => makeElement(),
  };
  const location = { search: '', pathname: '/', hash: '', href: 'http://127.0.0.1/' };
  const history = { replaceState: noop, pushState: noop };
  const navigator = { languages: ['en'] };
  const window = {
    addEventListener: noop, removeEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    location, history, navigator, innerWidth: 1200, innerHeight: 800,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0,
  };
  return vm.createContext({
    console, URL, URLSearchParams, document,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location, history, navigator, window,
    fetch: async () => { throw new Error('no network in the scroll static VM test'); },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: noop,
    requestAnimationFrame: () => 0, matchMedia: window.matchMedia,
    confirm: () => true, prompt: () => null, alert: noop,
    innerWidth: 1200, innerHeight: 800, renderShallLogo: () => '',
  });
}

test('SW-596 W594-F2 VM — setTranscriptScroll bypasses smooth behaviour and lands on the exact value; fallback is auto, not animated', () => {
  const context = makeFakeDocument();
  const start = CLIENT.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT.lastIndexOf('init().catch(');
  vm.runInContext(CLIENT.slice(start, stop), context, { filename: 'v3-client.js' });

  // The fake element models the host CSS `.view { scroll-behavior: smooth }`:
  // a plain scrollTop assignment animates and can be interrupted (residual
  // +4px), while scrollTo({behavior:'instant'}) lands exactly.
  const calls = [];
  const el = {
    scrollTop: 0,
    scrollTo(opts) { calls.push(opts); if (opts.behavior === 'instant') this.scrollTop = opts.top; else this.scrollTop = opts.top + 4; },
  };
  context.setTranscriptScroll(el, 137);
  assert.equal(calls[calls.length - 1].top, 137, 'instant scrollTo used with the exact target');
  assert.equal(calls[calls.length - 1].behavior, 'instant', 'instant scrollTo used (not the smooth CSS default)');
  assert.equal(el.scrollTop, 137, 'exact scrollTop, no smooth 4px residual');
  context.setTranscriptScroll(el, 0);
  assert.equal(el.scrollTop, 0, 'zero stays exactly zero');

  // Fallback (no scrollTo): scrollBehavior must be auto during the assignment
  // and restored afterwards, so the assignment is not animated either.
  const assigned = [];
  const style = { scrollBehavior: 'smooth' };
  let scrollTopValue = 5;
  const legacy = {
    style,
    get scrollTop() { return scrollTopValue; },
    set scrollTop(v) { assigned.push({ value: v, behaviorAtAssign: style.scrollBehavior }); scrollTopValue = v; },
  };
  context.setTranscriptScroll(legacy, 42);
  assert.deepEqual(assigned, [{ value: 42, behaviorAtAssign: 'auto' }], 'fallback assigns while scrollBehavior is auto');
  assert.equal(style.scrollBehavior, 'smooth', 'previous scrollBehavior restored');
  assert.equal(legacy.scrollTop, 42);
});

// ---------------------------------------------------------------------------
// Opt-in live Chromium: real runtime, real rich streaming patch.
// ---------------------------------------------------------------------------

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

const CHUNKS = [
  '## Streaming validation\n\nChunk zero is arriving…',
  '## Streaming validation\n\nChunk zero is arriving…\n\n```js\nconst partial = 1;\nconsole.log(partial);\n```\n\n- Stream row one\n- Stream row two\n- Stream row three\n\nSnapshot appended while the list stays byte-identical.\n',
  '## Streaming validation\n\nChunk zero is arriving…\n\n```js\nconst partial = 1;\nconsole.log(partial);\n```\n\n- Stream row one\n- Stream row two\n- Stream row three\n\nSnapshot appended while the list stays byte-identical.\n\nSecond snapshot while the reader stays put.\n',
  '## Streaming validation\n\nChunk zero is arriving…\n\n```js\nconst partial = 1;\nconsole.log(partial);\n```\n\n- Stream row one\n- Stream row two\n- Stream row three\n\nSnapshot appended while the list stays byte-identical.\n\nSecond snapshot while the reader stays put.\n\nThird snapshot while the reader stays put.\n',
  '## Streaming validation\n\nChunk zero is arriving…\n\n```js\nconst partial = 1;\nconsole.log(partial);\n```\n\n- Stream row one\n- Stream row two\n- Stream row three\n\nSnapshot appended while the list stays byte-identical.\n\nSecond snapshot while the reader stays put.\n\nThird snapshot while the reader stays put.\n\nFourth snapshot while the reader stays put.\n',
];

const longOutput = (i) => ['## Synthetic scroll message ' + i, '',
  ...Array.from({ length: 8 }, (_, j) => 'Paragraph ' + j + ' for message ' + i + '. Synthetic scroll fixture text. '.repeat(3)), '',
  '- item one', '- item two', '- item three', ''].join('\n');

test('SW-596 W594-F2 live Chromium — streaming patch preserves the exact scrolled-up scrollTop while a bottom reader is still followed', { skip: SKIP_LIVE }, async () => {
  assert.ok(playwright, 'playwright-core available');
  const { chromium } = playwright;
  const savedEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'sw596-scroll@shall.test';
  process.env.SHALL_OWNER_NAME = 'SW-596 Scroll Fixture Owner';

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-sw596-scroll-'));
  const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
  const dbPath = join(tempBase, 'scroll.sqlite');
  const evidence = {
    id: 'v7-a1-06-rich-scroll-stability-2026-12-23', task: 'SW-596 / V7-A1-06 / W594-F2',
    generatedAt: new Date().toISOString(), syntheticOnly: true, modelCalls: 0,
    checks: {}, limits: [],
  };
  const pageErrors = [];
  let runtime = null; let server = null; let browser = null;
  try {
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    runtime = createApp({ dbPath, dataDir, autoStartScheduler: false });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const call = async (method, path, body) => {
      const res = await fetch(base + path, {
        method, headers: body === undefined ? {} : { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text(); let parsed = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
      return { status: res.status, body: parsed };
    };
    const ws = await call('POST', '/api/v1/workspaces', { name: 'SW-596 Synthetic Scroll Workspace' });
    const workspaceId = ws.body?.workspace?.id || runtime.bootstrap.workspaceId;
    const project = await call('POST', '/api/v1/projects', { name: 'SW-596 Synthetic Scroll Project', workspaceId });
    const projectId = project.body.project.id;
    const conv = await call('POST', '/api/v1/conversations', { projectId, title: 'SW-596 scroll readout' });
    const conversationId = conv.body.id;
    for (let i = 0; i < 4; i += 1) {
      const created = await call('POST', '/api/v1/prompts', { projectId, conversationId, promptText: `Synthetic seed prompt ${i}`, title: `Seed ${i}`, mode: 'execute', priority: 'medium', queueOnly: true });
      assert.ok(created.status < 400, `seed prompt ${i}: ${created.status}`);
      runtime.db.prepare(`UPDATE prompt_runs SET status='completed', output_text=?, model='synthetic', provider='synthetic', completed_at=? WHERE id=? AND project_id=?`)
        .run(longOutput(i), new Date().toISOString(), created.body.id, projectId);
    }
    const stream = await call('POST', '/api/v1/prompts', { projectId, conversationId, promptText: 'Stream a synthetic scroll response.', title: 'SW-596 streaming probe', mode: 'execute', priority: 'medium' });
    const streamId = stream.body.id;
    runtime.db.prepare(`UPDATE prompt_runs SET status='running', output_text=?, started_at=? WHERE id=? AND project_id=?`)
      .run(CHUNKS[0], new Date().toISOString(), streamId, projectId);
    const setChunk = (text) => runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(text, streamId);
    const outSel = `.message.assistant[data-rich-message="${streamId}"] .rich-response[data-rich-output]`;

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e.message || e).slice(0, 500)));
    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}&conversationId=${encodeURIComponent(conversationId)}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((n) => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === n, 5, { timeout: 30000 });
    await page.waitForFunction((sel) => document.querySelector(sel)?.textContent.includes('Chunk zero is arriving'), outSel, { timeout: 20000 });
    await page.waitForTimeout(400); // let the host help triggers settle

    const sample = async () => {
      const out = [];
      for (let i = 0; i < 6; i += 1) {
        out.push(await page.evaluate(() => document.querySelector('#v3-view').scrollTop));
        await page.waitForTimeout(80);
      }
      return out;
    };
    const scrollTo = async (top) => {
      await page.evaluate((y) => { document.querySelector('#v3-view').scrollTo({ top: y, behavior: 'instant' }); }, top);
      await page.waitForFunction((y) => Math.abs(document.querySelector('#v3-view').scrollTop - y) < 0.5, top, { timeout: 10000 });
      return page.evaluate(() => { const v = document.querySelector('#v3-view'); return { top: v.scrollTop, max: v.scrollHeight - v.clientHeight }; });
    };

    // 1. scrolled to the very top, tick from 0 -> must stay exactly 0.
    const before0 = await scrollTo(0);
    assert.ok(before0.max > 1000, `transcript is scrollable at 1440x900 (max ${before0.max})`);
    setChunk(CHUNKS[1]);
    await page.waitForFunction(({ sel }) => document.querySelector(sel)?.textContent.includes('Snapshot appended while the list stays byte-identical'), { sel: outSel }, { timeout: 20000 });
    const trace0 = await sample();
    assert.deepEqual(trace0, [0, 0, 0, 0, 0, 0], `scrolled-up reader at top stays at exact scrollTop 0 (trace ${JSON.stringify(trace0)})`);
    evidence.checks.top = { before: before0.top, trace: trace0, exact: true };

    // 2. scrolled up to a mid position: must stay exactly there, never bottom.
    const before600 = await scrollTo(600);
    setChunk(CHUNKS[2]);
    await page.waitForFunction(({ sel }) => document.querySelector(sel)?.textContent.includes('Second snapshot while the reader stays put'), { sel: outSel }, { timeout: 20000 });
    const trace600 = await sample();
    assert.deepEqual(trace600, [600, 600, 600, 600, 600, 600], `mid-scrolled reader keeps the exact scrollTop 600 (trace ${JSON.stringify(trace600)})`);
    const after600 = await page.evaluate(() => { const v = document.querySelector('#v3-view'); return { top: v.scrollTop, max: v.scrollHeight - v.clientHeight }; });
    assert.ok(after600.max - after600.top > 1000, 'scrolled-up reader is not moved toward the bottom');
    evidence.checks.mid = { before: before600.top, trace: trace600, after: after600 };

    // 3. Two more snapshots at the same mid position: deterministic, no creep.
    const traces = [];
    for (let i = 3; i <= 4; i += 1) {
      setChunk(CHUNKS[i]);
      await page.waitForFunction(({ sel, needle }) => document.querySelector(sel)?.textContent.includes(needle), { sel: outSel, needle: CHUNKS[i].trim().split('\n').pop() }, { timeout: 20000 });
      const trace = await sample();
      assert.deepEqual(trace, [600, 600, 600, 600, 600, 600], `snapshot ${i} keeps scrollTop 600 exactly (trace ${JSON.stringify(trace)})`);
      traces.push(trace);
    }
    evidence.checks.repeatAtMid = traces;

    // 4. A reader who IS near the bottom is still followed to the bottom.
    await page.evaluate(() => { const v = document.querySelector('#v3-view'); v.scrollTo({ top: v.scrollHeight, behavior: 'instant' }); });
    await page.waitForFunction(() => { const v = document.querySelector('#v3-view'); return v.scrollHeight - v.scrollTop - v.clientHeight < 140; }, null, { timeout: 10000 });
    setChunk(CHUNKS[3]);
    await page.waitForFunction(({ sel }) => document.querySelector(sel)?.textContent.includes('Third snapshot while the reader stays put'), { sel: outSel }, { timeout: 20000 });
    await page.waitForTimeout(800);
    const bottom = await page.evaluate(() => { const v = document.querySelector('#v3-view'); return { top: v.scrollTop, remaining: v.scrollHeight - v.scrollTop - v.clientHeight }; });
    assert.ok(bottom.remaining < 140, `near-bottom reader is still followed (remaining ${bottom.remaining}px)`);
    evidence.checks.bottomFollow = bottom;
    evidence.checks.pageErrors = pageErrors;
    assert.deepEqual(pageErrors, [], 'no uncaught page errors');
    evidence.checks.passed = true;
    evidence.checks.stress = { snapshots: 4, exactAtTop: true, exactAtMid: true, bottomFollowed: true };
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const [k, v] of savedEnv) process.env[k] = v;
  }
  if (EVIDENCE_PATH) { mkdirSync(dirname(EVIDENCE_PATH), { recursive: true }); writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + '\n'); }
});
