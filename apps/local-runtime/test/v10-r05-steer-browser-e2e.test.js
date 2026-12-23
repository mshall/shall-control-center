// V10 R05 SW-583 — opt-in live Chromium evidence for the real queue Steer UI.
//
// Default runs skip this (like the other opt-in live GUI probes). Run it with:
//
//   SHALL_V10_R05_STEER_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-r05-steer-browser-e2e.test.js
//
//   Optional: SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//
// It drives the real /v3 client served by a real in-process createApp() runtime
// (`:memory:` SQLite, temp dataDir, dynamic port, real scheduler, deterministic
// gated worker seam — no model/provider/tool/network call) and drives the real
// queue UI in headless Chromium:
//   1. a queued row offers a visible Steer control; the running row does not;
//   2. clicking Steer opens an explicit confirmation dialog, focuses the
//      guidance textarea, keeps Confirm steer disabled until text is typed,
//      and sends no POST while opening/typing;
//   3. Confirm steer records a real durable guidance revision (HTTP 200) while
//      the prompt stays queued and the running prompt keeps running;
//   4. a real out-of-band queue edit bumps the revision while the dialog is
//      open; Confirm gets a real 409, keeps the typed guidance, shows the
//      conflict + Reload queue, then Reload adopts the current revision and a
//      second Confirm succeeds;
//   5. Escape closes the dialog and returns focus to the rerendered Steer button.
//
// It is keychain-free and isolated: every SHALL_* env var is cleared for the
// duration, the runtime never leaves loopback and no owner data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V10_R05_STEER_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in live Chromium Steer E2E: set SHALL_V10_R05_STEER_E2E=1 (playwright-core resolves from /tmp/w47-pw or SHALL_PLAYWRIGHT_CORE_PATH)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitFor(check, { timeoutMs = 20000, intervalMs = 30, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

function createWorkerControl() {
  const started = [];
  const gates = new Map();
  const worker = async (run, ctx = {}) => {
    started.push(run.id);
    return await new Promise((resolveOutcome) => {
      let settled = false;
      const done = (outcome) => { if (!settled) { settled = true; resolveOutcome(outcome); } };
      gates.set(run.id, () => done({ status: 'completed', output: `deterministic Steer E2E completion for ${run.id}` }));
      if (ctx.signal) ctx.signal.addEventListener('abort', () => done({ status: 'cancelled' }), { once: true });
    });
  };
  const releaseAll = () => { for (const [id, gate] of [...gates]) { gates.delete(id); gate(); } };
  return { worker, started, gates, releaseAll };
}

test('V10 R05 Steer UI live Chromium: visible queued control, explicit confirm, real revision conflict + Reload, Escape focus return', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v10-r05-steer-browser-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V10 R05 Steer Browser E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v10-r05-steer-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  const control = createWorkerControl();
  let runtime = null; let server = null; let browser = null; let page = null;
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const serverErrors = [];
  const steerPosts = [];

  try {
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: true,
      queueUndoWindowMs: 120000,
      scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10, worker: control.worker },
    });
    const ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non JSON */ }
      return { status: res.status, body: json };
    };
    const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'V10 R05 Steer Browser E2E Project' });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const getPrompt = async (id) => {
      const res = await api('GET', `/api/v1/prompts/${id}?projectId=${projectId}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const createPrompt = async (promptText) => {
      const res = await api('POST', '/api/v1/prompts', { projectId, promptText, mode: 'ask' });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };

    const active = await createPrompt('Steer E2E active prompt');
    await waitFor(() => control.gates.has(active.id), { label: 'active prompt claimed by the real scheduler' });
    const queued = await createPrompt('Steer E2E queued prompt original');

    browser = await chromium.launch({ headless: true });
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })).newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('response', async (res) => {
      const req = res.request();
      let pathname = res.url();
      try { pathname = new URL(pathname).pathname; } catch { /* keep url */ }
      if (res.status() >= 400) serverErrors.push(`${res.status()} ${req.method()} ${pathname}`);
      if (req.method() === 'POST' && pathname.endsWith('/steer')) {
        let body = null; try { body = await res.json(); } catch { /* non JSON */ }
        steerPosts.push({ status: res.status(), body });
      }
    });

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#v3-account-button')?.innerText.includes('Local workspace'), null, { timeout: 30000 });
    await page.waitForFunction(() => {
      const text = (document.querySelector('.queue-tray-counts')?.textContent || '').replace(/\s+/g, ' ');
      return text.includes('1 running') && text.includes('1 queued');
    }, null, { timeout: 30000 });

    const queuedSteer = page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`);
    await queuedSteer.waitFor({ state: 'visible', timeout: 15000 });
    const runningSteerCount = await page.locator(`[data-queue-row="${active.id}"] [data-queue-steer]`).count();
    assert.equal(runningSteerCount, 0, 'a running row never offers Steer');
    assert.equal((await queuedSteer.innerText()).trim(), 'Steer…', 'the visible Steer label is distinct');

    // 2. Open the dialog: focus moves to the labelled guidance textarea; nothing is sent.
    await queuedSteer.click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#v3-modal-box h2').innerText(), /Steer this pending prompt\?/);
    assert.match(await page.locator('.queue-steer-modal').innerText(), /does not send the prompt now/);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'queue-steer-guidance', 'focus starts in the guidance textarea');
    assert.equal(await page.locator('#queue-steer-confirm').isDisabled(), true, 'Confirm steer is disabled before guidance is typed');
    assert.equal(steerPosts.length, 0, 'opening the dialog never POSTs');
    assert.equal((await getPrompt(queued.id)).version, 1, 'opening the dialog never mutates the prompt');

    const guidance1 = 'Owner guidance: use only the synthetic fixture and report the exact write.';
    await page.fill('#queue-steer-guidance', guidance1);
    assert.equal(await page.locator('#queue-steer-confirm').isDisabled(), false, 'Confirm steer enables after typing');
    assert.equal(steerPosts.length, 0, 'typing guidance never auto-submits');

    // 3. Explicit confirmation records a real durable revision, status unchanged.
    await page.locator('#queue-steer-confirm').click();
    await page.waitForSelector('.queue-steer-modal', { state: 'detached', timeout: 10000 }).catch(async () => {
      // The modal box is cleared (innerHTML=''), so the element detaches; wait for the notice instead.
    });
    await page.waitForFunction(() => /Steer guidance recorded at revision 2/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
    await waitFor(() => steerPosts.length === 1, { label: 'one real POST /steer' });
    assert.equal(steerPosts[0].status, 200, JSON.stringify(steerPosts[0].body));
    assert.equal(steerPosts[0].body.steered, true);
    assert.equal(steerPosts[0].body.version, 2);
    const afterSteer = await getPrompt(queued.id);
    assert.equal(afterSteer.version, 2, 'the API sees the steered revision');
    assert.equal(afterSteer.status, 'queued', 'Steer never changes status');
    assert.match(afterSteer.prompt_text, /Steer E2E queued prompt original/);
    assert.match(afterSteer.prompt_text, /\[Owner steer guidance\] rev 2/);
    assert.ok(afterSteer.prompt_text.includes(guidance1));
    assert.equal(await page.locator(`[data-queue-row="${active.id}"]`).getAttribute('data-queue-status'), 'running', 'the running prompt is untouched');

    // 4. Real out-of-band queue edit -> real 409 conflict -> Reload -> second Confirm succeeds.
    await page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`).click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    const guidance2 = 'Owner guidance after a concurrent queue edit.';
    await page.fill('#queue-steer-guidance', guidance2);
    const patched = await api('PATCH', `/api/v1/prompts/${queued.id}/queue`, {
      projectId, expectedRevision: 2, promptText: 'Steer E2E queued prompt edited out-of-band', commandId: 'w583-browser-queue-edit',
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.version, 3);
    await page.locator('#queue-steer-confirm').click();
    await page.waitForFunction(() => /now revision 3/.test(document.querySelector('#queue-steer-notice')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await page.inputValue('#queue-steer-guidance'), guidance2, 'typed guidance survives the conflict');
    assert.match(await page.locator('#queue-steer-notice').innerText(), /Nothing was overwritten/);
    assert.equal(await page.locator('#queue-steer-reload').isVisible(), true, 'Reload queue is offered');
    await waitFor(() => steerPosts.length === 2, { label: 'the conflicting POST /steer' });
    assert.equal(steerPosts[1].status, 409, JSON.stringify(steerPosts[1].body));
    assert.equal(steerPosts[1].body.code, 'steer/revision-conflict');
    assert.equal(steerPosts[1].body.currentRevision, 3);

    await page.locator('#queue-steer-reload').click();
    await page.waitForFunction(() => /Reloaded the queue: this prompt is now revision 3/.test(document.querySelector('#queue-steer-notice')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await page.inputValue('#queue-steer-guidance'), guidance2, 'Reload keeps the typed guidance');
    await page.locator('#queue-steer-confirm').click();
    await page.waitForFunction(() => /Steer guidance recorded at revision 4/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
    await waitFor(() => steerPosts.length === 3, { label: 'the post-Reload POST /steer' });
    assert.equal(steerPosts[2].status, 200, JSON.stringify(steerPosts[2].body));
    assert.equal(steerPosts[2].body.version, 4);
    const afterConflict = await getPrompt(queued.id);
    assert.equal(afterConflict.version, 4);
    assert.equal(afterConflict.status, 'queued');
    assert.match(afterConflict.prompt_text, /edited out-of-band/);
    assert.match(afterConflict.prompt_text, /\[Owner steer guidance\] rev 4/);
    assert.ok(afterConflict.prompt_text.includes(guidance2));

    // 5. Escape closes the dialog and returns focus to the (rerendered) Steer control.
    const queuedSteerAgain = page.locator(`[data-queue-row="${queued.id}"] [data-queue-steer="${queued.id}"]`);
    await queuedSteerAgain.click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'queue-steer-guidance');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.queue-steer-modal', { state: 'hidden', timeout: 5000 });
    assert.equal(await page.evaluate(() => document.getElementById('v3-modal').hidden), true, 'Escape closes the modal');
    await page.waitForFunction((id) => document.activeElement?.getAttribute('data-queue-steer') === id, queued.id, { timeout: 5000 });
    assert.equal(steerPosts.length, 3, 'Escape sends nothing');

    // Console/network hygiene: only the one intentional 409 may appear.
    assert.deepEqual(pageErrors, [], 'no JS page errors');
    assert.deepEqual(failedRequests, [], 'no failed requests');
    assert.deepEqual(serverErrors, [`409 POST /api/v1/prompts/${queued.id}/steer`], `only the intentional conflict: ${JSON.stringify(serverErrors)}`);
    const unexpectedConsole = consoleErrors.filter((text) => !/status of 409/.test(text));
    assert.deepEqual(unexpectedConsole, [], `no console errors besides the intentional 409: ${JSON.stringify(consoleErrors)}`);
  } finally {
    try { control.releaseAll(); } catch { /* best effort */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
