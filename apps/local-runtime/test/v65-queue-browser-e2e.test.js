// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V6.5 inline queue browser E2E — REAL headless Chromium against an isolated
// in-process runtime with the real DurablePromptScheduler and a deterministic
// worker seam (createApp({ scheduler: { worker } })).
//
// Default runs skip this (like the other opt-in live GUI probes). Run it with:
//
//   SHALL_V65_QUEUE_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-queue-browser-e2e.test.js
//
//   Optional overrides:
//     SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//     SHALL_V65_QUEUE_E2E_SCREENSHOT_DIR=reports/screenshots
//     SHALL_V65_QUEUE_E2E_EVIDENCE=reports/evidence/v65-queue-browser-e2e-2026-12-22.json
//
// What it drives through the real browser UI (no fetch mocks, no page.route):
//   1. seed A (claimed and held by the deterministic worker gate) + B, C, D via
//      the real HTTP API → the UI shows 1 running + 3 queued, in live order;
//   2. inline edit of queued B: an out-of-band API PATCH bumps the revision while
//      the editor is open → the UI Save gets the real 409 queue/revision-conflict,
//      keeps typed text, adopts currentRevision, warns "Nothing was overwritten",
//      then a second Save wins at revision 3 and the revision history is intact;
//   3. Delete D through the confirm modal → tombstone + Undo strip → click Undo →
//      original queue position 3 restored; API/scheduler rows match the UI;
//   4. Send now C on the busy lane → 409 queue/lane-busy modal (Run next /
//      Parallel fork / Stop current & send now) → choose Parallel fork → real
//      fork run claimed by the scheduler, original C stays queued in place,
//      fork has its own execution context and is what the worker receives;
//   5. Goal attach/create via the conversation goal picker → draft Goal holds
//      queued B (waiting) → activate releases it → pause holds it again →
//      release other lanes and prove the scheduler does NOT dispatch B while the
//      goal is paused (0 running, B still waiting, worker never saw B) → Resume
//      releases it, the scheduler claims B and the goal consumes one round;
//   6. verified Goal progress: API evidence + verify one of two criteria → the
//      Goal picker / detail / progress & proof modals render 50% verified, the
//      proof trail and rounds 1 / 25.
//
// The worker seam is the existing `scheduler.worker` option of createApp (the
// Goal-aware wrapper still runs: real prompt eligibility, Goal dispatch claim and
// rounds). A gate-waiting async function stands in for the model call, so there
// are no model/provider/tool/network calls. No app.js/client change is needed.
//
// Isolation: every SHALL_* env var is cleared for the duration, the runtime uses
// a fresh mkdtemp data dir + ':memory:' SQLite + dynamic port, and the browser
// only talks to 127.0.0.1 on that port. No owner data/port/app is touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V65_QUEUE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_QUEUE_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_QUEUE_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core', // root dependency: <repo>/node_modules/playwright-core
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in queue browser E2E: set SHALL_V65_QUEUE_E2E=1 (playwright-core resolves from the root node_modules)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function waitFor(check, { timeoutMs = 15000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

function createWorkerControl() {
  const started = [];
  const finished = [];
  const gates = new Map();
  // Deterministic stand-in for the model call. The scheduler (and the Goal-aware
  // wrapper around it) is real: only the inner worker body is a gate.
  const worker = async (run, ctx = {}) => {
    started.push(run.id);
    return await new Promise((resolveOutcome) => {
      let settled = false;
      const done = (outcome) => {
        if (settled) return;
        settled = true;
        if (outcome.status === 'completed') finished.push({ id: run.id, at: new Date().toISOString() });
        resolveOutcome(outcome);
      };
      gates.set(run.id, () => done({ status: 'completed', output: `deterministic E2E worker completion for ${run.id}` }));
      if (ctx.signal) ctx.signal.addEventListener('abort', () => done({ status: 'cancelled' }), { once: true });
    });
  };
  const release = (id) => {
    const gate = gates.get(id);
    if (!gate) throw new Error(`no worker gate for prompt ${id} (started: ${started.join(', ')})`);
    gates.delete(id);
    gate();
  };
  const releaseAll = () => { for (const [id, gate] of [...gates]) { gates.delete(id); gate(); } };
  return { worker, started, finished, gates, release, releaseAll };
}

test('V6.5 inline queue browser E2E — real Chromium + isolated runtime + real scheduler + deterministic worker', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v65-queue-browser-e2e-2026-12-22.json');

  // --- Isolate SHALL_* env (owner credentials/config never leak into the test).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v65-queue-browser-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V65 Queue Browser E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-queue-browser-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });

  const control = createWorkerControl();
  let runtime = null, server = null, browser = null, page = null;
  let base = '';
  const ui = {
    screenshots: [],
    pageErrors: [],
    consoleErrors: [],
    serverErrors: [],
    requestFailures: [],
    queueMutations: [],
    goalMutations: [],
    promptMutations: [],
  };
  const evidence = {
    kind: 'v65-queue-browser-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v65-queue-browser-e2e',
    baseCommit: '2f060b884a18a73efe65a46d0404fa4473b6d768',
    browser: null,
    runtime: {
      dataDirIsTemp: true, db: ':memory:', autoStartScheduler: true,
      scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10 },
      workerSeam: 'createApp({ scheduler: { worker } }) — real DurablePromptScheduler + real Goal-aware wrapper; inner worker waits on a deterministic gate (no model/provider/tool/network call)',
      queueUndoWindowMs: 120000,
      port: null,
    },
    fixture: {},
    checks: {},
    defectsFound: [],
    console: null,
    limits: [
      'The worker body is a deterministic gate installed through the existing createApp scheduler.worker seam: claim/finalize, Goal eligibility, Goal dispatch rounds, HTTP routes, SQLite schema/migrations and client DOM are real, but no model inference, provider, tool or network call is executed and no model output is claimed.',
      'Headless Chromium at 1440×900 only; no mobile, screen-reader, VoiceOver or native WKWebView pass.',
      'The inline-edit revision conflict is produced by a real out-of-band API PATCH from the test while the editor is open (a genuine concurrent writer); no fake fetch or route interception is used.',
      'Goal verified progress 50% is reached through the real /evidence + /verify HTTP routes (the client has no evidence/verify controls); the UI rendering of progress/proof is what the browser assertions cover.',
      'queueUndoWindowMs is passed as 120000 for run stability (default 60000); expiry→410 remains covered by v65-goals-queue-api.test.js.',
      'Scheduler timing values (pollMs 20, concurrency 2, perProjectConcurrency 1) are in-process test settings; the single positive freeze assertion waits a bounded 600 ms with the lane free and then also checks the API/state.',
      'No app.js, client, CSS or shared contract changes were needed: scheduler.worker already exists in createApp; the Goal-aware wrapper still runs around the deterministic worker.',
    ],
  };
  const shot = async (name, options = {}) => {
    mkdirSync(screenshotDir, { recursive: true });
    const file = `v65-queue-browser-e2e-${name}.png`;
    await page.screenshot({ path: join(screenshotDir, file), ...options });
    ui.screenshots.push(file);
    return file;
  };

  const trackPage = (target) => {
    target.on('console', (msg) => { if (msg.type() === 'error') ui.consoleErrors.push(msg.text()); });
    target.on('pageerror', (err) => ui.pageErrors.push(err.message));
    target.on('requestfailed', (req) => ui.requestFailures.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));
    target.on('response', async (res) => {
      const req = res.request();
      const url = res.url();
      const method = req.method();
      let pathname = url;
      try { pathname = new URL(url).pathname; } catch { /* keep url */ }
      if (res.status() >= 400) ui.serverErrors.push(`${res.status()} ${method} ${pathname}`);
      if (!pathname.startsWith('/api/v1/')) return;
      let body = null;
      try { body = await res.json(); } catch { /* not JSON (e.g. 204) */ }
      const record = { method, path: pathname, status: res.status(), body };
      if (pathname.includes('/api/v1/prompts')) {
        if (method !== 'GET') ui.promptMutations.push(record);
        if (pathname.endsWith('/queue') || pathname.endsWith('/send-now') || pathname.includes('/queue/restore') || pathname.includes('/queue/delete')) ui.queueMutations.push(record);
      }
      if (pathname.startsWith('/api/v1/goals') && method !== 'GET') ui.goalMutations.push(record);
    });
  };

  let evidenceWritten = false;
  const writeEvidence = () => {
    if (evidenceWritten) return;
    evidenceWritten = true;
    try {
      evidence.finishedAt = new Date().toISOString();
      evidence.screenshots = [...ui.screenshots];
      evidence.console = {
        pageErrors: [...ui.pageErrors],
        consoleErrors: [...ui.consoleErrors],
        serverErrors: [...ui.serverErrors],
        requestFailures: [...ui.requestFailures],
        expectedConflicts: ui.serverErrors.filter((e) => e.startsWith('409 ')),
      };
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch { /* best effort */ }
  };

  try {
    runtime = createApp({
      dbPath: ':memory:', dataDir,
      autoStartScheduler: true,
      queueUndoWindowMs: 120000,
      scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10, worker: control.worker },
    });
    const ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const api = async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non JSON */ }
      return { status: res.status, body: json };
    };
    const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'V65 Queue Browser E2E Project' });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    evidence.runtime.workspaceId = ws;
    evidence.runtime.projectId = projectId;

    const getPrompt = async (id) => {
      const res = await api('GET', `/api/v1/prompts/${encodeURIComponent(id)}?projectId=${encodeURIComponent(projectId)}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const listPrompts = async (query = '') => {
      const res = await api('GET', `/api/v1/prompts?projectId=${encodeURIComponent(projectId)}&limit=50${query}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const getGoal = async (id) => {
      const res = await api('GET', `/api/v1/goals/${encodeURIComponent(id)}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.goal;
    };

    // --- Real browser: headless Chromium from the root playwright-core install.
    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
    trackPage(page);

    const chatUrl = (conversationId = null) => `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ''}`;
    const waitBoot = async () => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('#v3-account-button')?.innerText.includes('Local workspace'), null, { timeout: 30000 });
    };
    const trayText = async () => (await page.locator('.queue-tray-counts').innerText()).trim().replace(/\s+/g, ' ');
    const waitTray = async (parts, timeout = 25000) => {
      await page.waitForFunction((wanted) => {
        const text = (document.querySelector('.queue-tray-counts')?.textContent || '').replace(/\s+/g, ' ');
        return wanted.every((part) => text.includes(part));
      }, parts, { timeout });
      return await trayText();
    };
    const readRows = () => page.evaluate(() => [...document.querySelectorAll('.queue-row')].map((row) => ({
      id: row.dataset.queueRow || null,
      status: row.dataset.queueStatus || null,
      order: row.querySelector('.queue-order')?.textContent?.trim() || null,
      title: row.querySelector('.queue-row-title')?.textContent?.trim() || null,
      editing: row.classList.contains('queue-row-editing'),
    })));

    await page.goto(chatUrl(), { waitUntil: 'domcontentloaded' });
    await waitBoot();
    await page.waitForFunction(() => (document.querySelector('#v3-queue-ui')?.innerText || '').trim() === '', null, { timeout: 20000 });

    // =====================================================================
    // 1. Seed A (running) + B, C, D (queued) — real scheduler claims A only.
    // =====================================================================
    const A_TITLE = 'A — running (worker gate held)';
    const A_TEXT = 'A — first prompt; the real scheduler has claimed it and the deterministic worker is waiting on its gate.';
    const B_TITLE = 'B — original queued title';
    const B_TEXT = 'B — original queued prompt text.';
    const B_SERVER_TEXT = 'B — server-side concurrent edit (bumped the revision while the inline editor was open).';
    const B_SERVER_TITLE = 'B — server edited title';
    const B_EDIT_TITLE = 'B — edited in the browser';
    const B_EDIT_TEXT = '## B edited in the browser\n\nEdited via the inline queue tray after resolving the revision conflict.';
    const C_TITLE = 'C — queued for send-now parallel fork';
    const C_TEXT = 'C — original queued prompt; stays queued when a parallel fork is claimed.';
    const D_TITLE = 'D — queued for delete and Undo';
    const D_TEXT = 'D — queued prompt to tombstone and then restore.';

    const createPrompt = async (promptText, title) => {
      const res = await api('POST', '/api/v1/prompts', { projectId, promptText, title });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };
    const a = await createPrompt(A_TEXT, A_TITLE);
    await waitFor(() => control.started.includes(a.id), { label: 'real scheduler claims A and the deterministic worker starts it' });
    const aRun = await getPrompt(a.id);
    assert.equal(aRun.status, 'running', 'A is claimed by the real scheduler');
    assert.equal(aRun.lease_owner, runtime.scheduler.ownerId);
    const b = await createPrompt(B_TEXT, B_TITLE);
    const c = await createPrompt(C_TEXT, C_TITLE);
    const d = await createPrompt(D_TEXT, D_TITLE);
    evidence.fixture = { A: { id: a.id, conversationId: a.conversationId, title: A_TITLE }, B: { id: b.id, conversationId: b.conversationId, title: B_TITLE, text: B_TEXT }, C: { id: c.id, conversationId: c.conversationId, title: C_TITLE }, D: { id: d.id, conversationId: d.conversationId, title: D_TITLE } };

    await waitTray(['1 running', '3 queued']);
    const seedList = await listPrompts();
    assert.equal(seedList.running, 1);
    assert.equal(seedList.queued, 3);
    assert.equal(seedList.waiting, 0);
    assert.equal((await getPrompt(b.id)).status, 'queued');
    assert.equal((await getPrompt(c.id)).status, 'queued');
    assert.equal((await getPrompt(d.id)).status, 'queued');
    const seedRows = await readRows();
    assert.deepEqual(seedRows.map((r) => r.id), [a.id, b.id, c.id, d.id], 'UI rows: running first, then queuePosition 1..3');
    assert.deepEqual(seedRows.map((r) => r.order), ['#1', '#2', '#3', '#4']);
    assert.equal(seedRows[0].status, 'running');
    assert.deepEqual(seedRows.slice(1).map((r) => r.status), ['queued', 'queued', 'queued']);
    assert.deepEqual(control.started, [a.id], 'only A was claimed by the scheduler (project lane concurrency 1)');
    const seedTray = await trayText();
    await shot('running-queued');
    evidence.checks.seed = {
      ids: { A: a.id, B: b.id, C: c.id, D: d.id },
      apiCounts: { running: seedList.running, queued: seedList.queued, waiting: seedList.waiting },
      uiCounts: seedTray,
      uiOrder: seedRows.map((r) => ({ id: r.id, order: r.order, status: r.status, title: r.title })),
      workerStarted: [...control.started],
    };

    // =====================================================================
    // 2. Inline edit B with a REAL expectedRevision conflict + retry.
    // =====================================================================
    await page.locator(`[data-queue-edit="${b.id}"]`).click();
    await page.waitForSelector('#queue-edit-text', { state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('#queue-edit-text').inputValue(), B_TEXT);
    assert.equal(await page.locator('#queue-edit-title').inputValue(), B_TITLE);
    assert.match(await page.locator('.queue-edit-head').innerText(), /revision 1/);
    await page.locator('#queue-edit-text').fill(B_EDIT_TEXT);
    await page.locator('#queue-edit-title').fill(B_EDIT_TITLE);

    // A genuine concurrent writer bumps B while the inline editor is open.
    const serverEdit = await api('PATCH', `/api/v1/prompts/${encodeURIComponent(b.id)}/queue`, {
      projectId, expectedRevision: 1, promptText: B_SERVER_TEXT, title: B_SERVER_TITLE, commandId: 'e2e-server-concurrent-edit-b',
    });
    assert.equal(serverEdit.status, 200, JSON.stringify(serverEdit.body));
    assert.equal(serverEdit.body.version, 2);
    assert.equal((await getPrompt(b.id)).prompt_text, B_SERVER_TEXT);

    await page.locator('[data-queue-edit-save]').click();
    await page.waitForFunction(() => (document.querySelector('.queue-edit-notice')?.innerText || '').includes('Nothing was overwritten'), null, { timeout: 15000 });
    const conflictNotice = (await page.locator('.queue-edit-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(conflictNotice, /revision 2/);
    assert.match(conflictNotice, /Your text is kept/);
    assert.match(await page.locator('.queue-edit-head').innerText(), /revision 2/, 'the editor adopted currentRevision from the 409');
    assert.equal(await page.locator('#queue-edit-text').inputValue(), B_EDIT_TEXT, 'typed text is preserved');
    assert.equal(await page.locator('#queue-edit-title').inputValue(), B_EDIT_TITLE);
    const bAfterConflict = await getPrompt(b.id);
    assert.equal(bAfterConflict.version, 2, 'the failed save did not bump the revision');
    assert.equal(bAfterConflict.prompt_text, B_SERVER_TEXT, 'the failed save did not overwrite the concurrent edit');
    await page.locator('.queue-edit-notice').scrollIntoViewIfNeeded();
    await sleep(150);
    await shot('edit-conflict');
    evidence.checks.editConflict = {
      expectedRevisionSentByUi: 1,
      serverRevisionAtConflict: 2,
      notice: conflictNotice,
      editorRevisionAfterConflict: 2,
      textPreserved: true,
      apiAfterConflict: { version: bAfterConflict.version, prompt_text: bAfterConflict.prompt_text, title: bAfterConflict.title },
    };

    await page.locator('[data-queue-edit-save]').click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Saved in place'), null, { timeout: 15000 });
    await page.waitForFunction((id) => !document.querySelector('#queue-edit-text') && (document.querySelector(`[data-queue-row="${id}"] .queue-row-title`)?.textContent || '').includes('B — edited in the browser'), b.id, { timeout: 15000 });
    const savedNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(savedNotice, /Saved in place at revision 3/);
    assert.match(savedNotice, /Earlier text is kept in revision history/);
    const bAfterEdit = await getPrompt(b.id);
    assert.equal(bAfterEdit.version, 3);
    assert.equal(bAfterEdit.prompt_text, B_EDIT_TEXT);
    assert.equal(bAfterEdit.title, B_EDIT_TITLE);
    const bRevisions = runtime.db.prepare('SELECT version, title, prompt_text FROM prompt_revisions WHERE prompt_id = ? ORDER BY rowid').all(b.id);
    assert.deepEqual(bRevisions.map((r) => r.version), [1, 2], 'one history snapshot per edit');
    assert.equal(bRevisions[0].prompt_text, B_TEXT);
    assert.equal(bRevisions[1].prompt_text, B_SERVER_TEXT);
    await shot('edit-saved');
    evidence.checks.editSaved = {
      revision: bAfterEdit.version, title: bAfterEdit.title, promptText: bAfterEdit.prompt_text,
      notice: savedNotice, historyVersions: bRevisions.map((r) => r.version), historyPromptTexts: bRevisions.map((r) => r.prompt_text),
    };

    // =====================================================================
    // 3. Delete D → confirm modal → tombstone + Undo strip → Undo restores order.
    // =====================================================================
    await page.locator(`[data-queue-delete="${d.id}"]`).click();
    await page.waitForSelector('#queue-delete-confirm', { state: 'visible', timeout: 15000 });
    const deleteModalText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(deleteModalText, /Delete this queued prompt\?/);
    assert.ok(deleteModalText.includes(D_TITLE), 'the confirm modal names the prompt');
    assert.match(deleteModalText, /Undo stays available/);
    await page.locator('#queue-delete-confirm').click();
    await page.waitForFunction((id) => !document.querySelector(`[data-queue-row="${id}"]`), d.id, { timeout: 15000 });
    await page.waitForSelector('.queue-undo', { state: 'visible', timeout: 15000 });
    const undoStripText = (await page.locator('.queue-undo').innerText()).replace(/\s+/g, ' ');
    assert.ok(undoStripText.includes(D_TITLE), `Undo strip names the removed prompt: ${undoStripText}`);
    const countsAfterDelete = await waitTray(['1 running', '2 queued']);
    const listAfterDelete = await listPrompts();
    assert.equal(listAfterDelete.queued, 2);
    assert.ok(!listAfterDelete.runs.some((r) => r.id === d.id), 'default prompt list hides the tombstoned row');
    const listWithDeleted = await listPrompts('&includeDeleted=1');
    const dTomb = listWithDeleted.runs.find((r) => r.id === d.id);
    assert.ok(dTomb, 'includeDeleted=1 exposes the tombstone');
    assert.equal(dTomb.tombstoned, true);
    assert.equal(dTomb.status, 'cancelled');
    assert.equal(dTomb.tombstone.priorStatus, 'queued');
    assert.ok(Date.parse(dTomb.tombstone.expiresAt) > Date.now() - 1000, 'tombstone has an undo window');
    await shot('delete-undo');

    await page.locator('[data-queue-undo]').click();
    await page.waitForSelector(`[data-queue-row="${d.id}"]`, { timeout: 15000 });
    assert.equal(await page.locator('.queue-undo').count(), 0, 'Undo strip cleared after restore');
    const countsAfterUndo = await waitTray(['1 running', '3 queued']);
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Restored to queued at position 3'), null, { timeout: 15000 });
    const restoreNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    const dRestored = await getPrompt(d.id);
    assert.equal(dRestored.status, 'queued');
    assert.equal(dRestored.queuePosition, 3, 'Undo restored the original live queue position');
    assert.equal(Boolean(dRestored.tombstoned), false);
    assert.ok(Number(dRestored.version) > Number(dTomb.version ?? 1), 'Undo bumps the revision');
    const rowsAfterUndo = await readRows();
    assert.deepEqual(rowsAfterUndo.map((r) => r.id), [a.id, b.id, c.id, d.id]);
    assert.deepEqual(rowsAfterUndo.map((r) => r.order), ['#1', '#2', '#3', '#4']);
    await shot('undo-restored');
    evidence.checks.deleteUndo = {
      modalText: deleteModalText,
      undoStripText,
      countsAfterDelete,
      tombstone: { id: dTomb.tombstone.id, priorStatus: dTomb.tombstone.priorStatus, expiresAt: dTomb.tombstone.expiresAt, status: dTomb.status },
      countsAfterUndo,
      restoreNotice,
      restored: { status: dRestored.status, queuePosition: dRestored.queuePosition, version: dRestored.version },
      uiOrderAfterUndo: rowsAfterUndo.map((r) => ({ id: r.id, order: r.order, status: r.status })),
    };

    // =====================================================================
    // 4. Send now C on the busy lane → real 409 → modal → Parallel fork.
    // =====================================================================
    await page.locator(`[data-queue-send-now="${c.id}"]`).click();
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box h2')?.textContent || '') === 'The lane is busy', null, { timeout: 15000 });
    const busyModalText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    const laneBusyResponse = await waitFor(() => ui.queueMutations.find((m) => m.path.endsWith(`/prompts/${c.id}/send-now`) && m.status === 409 && m.body?.code === 'queue/lane-busy'), { label: 'real 409 queue/lane-busy for send-now C' });
    assert.deepEqual(laneBusyResponse.body.options, ['next', 'parallel', 'replace']);
    assert.match(busyModalText, /Run next/);
    assert.match(busyModalText, /Parallel fork/);
    assert.match(busyModalText, /Stop current & send now/);
    assert.ok(busyModalText.includes('project_lane_busy'), `busy modal shows the runtime reason: ${busyModalText}`);
    assert.ok(busyModalText.includes(a.id), 'busy modal lists the running prompt from lane.projectRunningIds');
    await shot('busy-lane-modal');

    await page.locator('#v3-modal-box [data-queue-send-strategy="parallel"]').click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('parallel fork'), null, { timeout: 15000 });
    const forkResponse = await waitFor(() => ui.queueMutations.find((m) => m.path.endsWith(`/prompts/${c.id}/send-now`) && m.status === 200)?.body, { label: '200 parallel_fork response' });
    assert.equal(forkResponse.action, 'parallel_fork');
    assert.equal(forkResponse.sent, true);
    assert.equal(forkResponse.originalPromptId, c.id);
    assert.equal(forkResponse.originalPromptStatus, 'queued');
    const fork = forkResponse.fork;
    assert.ok(fork?.id && fork.id !== c.id);
    assert.equal(fork.status, 'running');
    assert.equal(fork.forkOf, c.id);
    assert.equal(fork.parentPromptId, null);
    assert.equal(fork.independentContext, true);
    await waitTray(['2 running', '3 queued']);
    await waitFor(() => control.started.includes(fork.id), { label: 'scheduler-worker receives the fork' });
    const forkRow = await getPrompt(fork.id);
    const cRow = await getPrompt(c.id);
    assert.equal(forkRow.status, 'running');
    assert.equal(cRow.status, 'queued', 'original C remains queued in place');
    assert.equal(cRow.queuePosition, 2, 'original C kept its queue position (B still holds 1)');
    assert.equal(forkRow.conversation_id, cRow.conversation_id);
    assert.equal(forkRow.parent_prompt_id, null);
    assert.deepEqual(JSON.parse(forkRow.dependencies_json || '[]'), [], 'fork has no dependencies');
    const forkCtx = JSON.parse(forkRow.context_json || '{}');
    const cCtx = JSON.parse(cRow.context_json || '{}');
    assert.ok(forkCtx.executionId && forkCtx.executionId !== cCtx.executionId, 'fork has a fresh executionId');
    assert.ok(forkCtx.contextHash && forkCtx.contextHash !== cCtx.contextHash, 'fork has a fresh contextHash');
    const forkList = await listPrompts();
    assert.equal(forkList.running, 2);
    assert.equal(forkList.queued, 3);
    assert.equal(forkList.waiting, 0);
    assert.ok(!control.started.includes(c.id), 'the original queued C was not claimed');
    assert.deepEqual(control.started, [a.id, fork.id]);
    const forkNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(forkNotice, /independent parallel fork/);
    await shot('parallel-fork');
    evidence.checks.sendNowParallel = {
      laneBusy: { code: laneBusyResponse.body.code, options: laneBusyResponse.body.options, reasons: laneBusyResponse.body.reasons, lane: laneBusyResponse.body.lane, modalText: busyModalText },
      forkResponse: {
        action: forkResponse.action, originalPromptId: forkResponse.originalPromptId, originalPromptStatus: forkResponse.originalPromptStatus,
        forkPromptId: forkResponse.forkPromptId, fork: { id: fork.id, status: fork.status, forkOf: fork.forkOf, parentPromptId: fork.parentPromptId, independentContext: fork.independentContext },
      },
      api: { forkStatus: forkRow.status, originalCStatus: cRow.status, originalCQueuePosition: cRow.queuePosition, conversationId: forkRow.conversation_id },
      contexts: { forkExecutionId: forkCtx.executionId, originalExecutionId: cCtx.executionId, forkContextHash: forkCtx.contextHash, originalContextHash: cCtx.contextHash },
      workerStarted: [...control.started],
      counts: { running: forkList.running, queued: forkList.queued, waiting: forkList.waiting },
      notice: forkNotice,
    };

    // =====================================================================
    // 5. Goal create/attach on queued B via the conversation goal UI,
    //    activate → pause (freeze) → resume (continue).
    // =====================================================================
    await page.goto(chatUrl(b.conversationId), { waitUntil: 'domcontentloaded' });
    await waitBoot();
    await waitTray(['2 running', '3 queued']);
    await page.waitForSelector('[data-goal-pick="conversation"]', { state: 'visible', timeout: 20000 });

    const GOAL_TITLE = 'Verified goal progress in queue E2E';
    const GOAL_OBJECTIVE = 'Prove Goal attach/create/pause/resume on queued work and the verified progress display.';
    await page.locator('[data-goal-pick="conversation"]').first().click();
    await page.waitForSelector('#v3-modal-box [data-goal-new]', { state: 'visible', timeout: 15000 });
    assert.match(await page.locator('#v3-modal-box').innerText(), /No goals in this project yet/);
    await page.locator('#v3-modal-box [data-goal-new]').click();
    await page.waitForSelector('#goal-new-title', { state: 'visible', timeout: 15000 });
    await page.locator('#goal-new-title').fill(GOAL_TITLE);
    await page.locator('#goal-new-objective').fill(GOAL_OBJECTIVE);
    await page.locator('#goal-new-criteria').fill('Criterion one — browser-verified\nCriterion two — remains unverified');
    await page.locator('#goal-new-priority').selectOption('high');
    await page.locator('#goal-new-rounds').fill('25');
    await page.locator('#goal-new-create').click();
    await page.waitForFunction((title) => (document.querySelector('#v3-modal-box h2')?.textContent || '').includes(title), GOAL_TITLE, { timeout: 15000 });
    const goalId = await page.locator('#v3-modal-box [data-goal-activate]').getAttribute('data-goal-activate');
    assert.ok(goalId, 'Goal detail modal opened on the created Draft goal');
    const goalAfterCreate = await getGoal(goalId);
    assert.equal(goalAfterCreate.state, 'draft');
    assert.equal(goalAfterCreate.title, GOAL_TITLE);
    assert.equal(goalAfterCreate.objective, GOAL_OBJECTIVE);
    assert.equal(goalAfterCreate.acceptanceCriteria.length, 2);
    const goalAttachment = (goalAfterCreate.attachments || []).find((x) => x.conversationId === b.conversationId);
    assert.ok(goalAttachment, 'the Goal was attached to B\'s conversation via the UI');
    assert.match(await page.locator('#v3-modal-box').innerText(), /Draft/);
    await shot('goal-created-attached');
    const bDraftHeld = await getPrompt(b.id);
    assert.equal(bDraftHeld.status, 'waiting', 'a draft Goal holds its attached queued prompt');
    assert.equal(bDraftHeld.goalId, goalId);
    assert.ok(bDraftHeld.blockedReasons.some((r) => r.goalId === goalId), `waiting reason references the Goal: ${JSON.stringify(bDraftHeld.blockedReasons)}`);

    // Activate from the detail modal that opened right after creation.
    await page.locator(`#v3-modal-box [data-goal-activate="${goalId}"]`).click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Goal activated'), null, { timeout: 15000 });
    const activateNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(activateNotice, /1 prompt\(s\) released/);
    await waitFor(async () => (await getPrompt(b.id)).status === 'queued', { label: 'activation releases B to queued' });
    await waitTray(['2 running', '3 queued']);
    const activatedGoal = await getGoal(goalId);
    assert.equal(activatedGoal.state, 'active');
    evidence.checks.goalAttach = {
      goalId, title: GOAL_TITLE, objective: GOAL_OBJECTIVE, stateAfterCreate: goalAfterCreate.state,
      criteria: goalAfterCreate.acceptanceCriteria.map((x) => ({ id: x.id, text: x.text })),
      attachment: { id: goalAttachment.id, conversationId: goalAttachment.conversationId, promptRunId: goalAttachment.promptRunId ?? null },
      heldWhileDraft: { promptStatus: bDraftHeld.status, blockedReasons: bDraftHeld.blockedReasons },
      activateNotice,
      stateAfterActivate: activatedGoal.state,
    };

    // Pause while B is queued → B moves to waiting.
    await page.locator(`.goal-strip-conversation [data-goal-pause="${goalId}"]`).first().click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Goal paused — new dispatch frozen'), null, { timeout: 15000 });
    const pauseNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(pauseNotice, /1 queued prompt\(s\) moved to waiting/);
    const pausedTray = await waitTray(['2 running', '3 queued', '1 waiting']);
    const bPaused = await getPrompt(b.id);
    assert.equal(bPaused.status, 'waiting');
    assert.ok(bPaused.blockedReasons.some((r) => r.code === 'goal_paused' && r.goalId === goalId), `blockedReasons: ${JSON.stringify(bPaused.blockedReasons)}`);
    const pausedGoal = await getGoal(goalId);
    assert.equal(pausedGoal.state, 'paused');
    await shot('goal-paused');
    evidence.checks.goalPaused = {
      notice: pauseNotice, uiCounts: pausedTray, promptStatus: bPaused.status,
      blockedReasons: bPaused.blockedReasons, goalState: pausedGoal.state,
    };

    // Free the lane: A + fork complete, then the scheduler runs C and D (not
    // goal-attached). B must stay waiting and must never reach the worker.
    control.release(a.id);
    control.release(fork.id);
    await waitFor(async () => (await getPrompt(a.id)).status === 'completed' && (await getPrompt(fork.id)).status === 'completed', { label: 'A and fork complete' });
    await waitFor(() => control.started.includes(c.id), { label: 'scheduler claims C after the lane frees' });
    control.release(c.id);
    await waitFor(() => control.started.includes(d.id), { label: 'scheduler claims D after C completes' });
    control.release(d.id);
    await waitFor(async () => (await getPrompt(d.id)).status === 'completed', { label: 'D completes' });
    await waitFor(async () => { const l = await listPrompts(); return l.running === 0 && l.queued === 0 && l.waiting === 1; }, { label: 'free lane, only paused B waiting' });
    assert.ok(!control.started.includes(b.id), 'B never reached the worker while its Goal was paused');
    assert.deepEqual(control.started, [a.id, fork.id, c.id, d.id]);
    // Positive freeze assertion: the lane is idle and many scheduler poll ticks
    // pass (pollMs 20) — a queued B would have been claimed; the paused B is not.
    await sleep(600);
    assert.ok(!control.started.includes(b.id), 'still no worker start for B after an idle window');
    const idleList = await listPrompts();
    assert.deepEqual({ running: idleList.running, queued: idleList.queued, waiting: idleList.waiting }, { running: 0, queued: 0, waiting: 1 });
    const bStillWaiting = await getPrompt(b.id);
    assert.equal(bStillWaiting.status, 'waiting');
    const goalStillPaused = await getGoal(goalId);
    assert.equal(goalStillPaused.state, 'paused');
    assert.equal(goalStillPaused.roundGuard.roundsUsed, 0, 'no Goal dispatch round was consumed while paused');
    const freezeTray = await waitTray(['0 running', '1 queued', '1 waiting']);
    await shot('goal-paused-free-lane');
    evidence.checks.pauseFreeze = {
      uiCounts: freezeTray,
      apiCounts: { running: idleList.running, queued: idleList.queued, waiting: idleList.waiting },
      workerStarted: [...control.started],
      promptStatus: bStillWaiting.status,
      blockedReasons: bStillWaiting.blockedReasons,
      goalState: goalStillPaused.state,
      roundsUsed: goalStillPaused.roundGuard.roundsUsed,
      idleWindowMs: 600,
      schedulerPollMs: 20,
    };

    // Resume → B goes back to queued, the real scheduler claims it and the
    // Goal-aware wrapper consumes one dispatch round.
    await page.locator(`.goal-strip-conversation [data-goal-resume="${goalId}"]`).first().click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Goal resumed'), null, { timeout: 15000 });
    const resumeNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(resumeNotice, /1 held prompt\(s\) released/);
    await waitFor(() => control.started.includes(b.id), { label: 'resume lets the scheduler claim B' });
    const bResumed = await getPrompt(b.id);
    assert.equal(bResumed.status, 'running');
    assert.equal(bResumed.lease_owner, runtime.scheduler.ownerId);
    const resumedTray = await waitTray(['1 running', '0 queued']);
    await shot('goal-resumed');
    control.release(b.id);
    await waitFor(async () => (await getPrompt(b.id)).status === 'completed', { label: 'B completes after resume' });
    const goalAfterRun = await getGoal(goalId);
    assert.equal(goalAfterRun.roundGuard.roundsUsed, 1);
    assert.equal(goalAfterRun.state, 'active');
    evidence.checks.resumeContinue = {
      notice: resumeNotice, uiCounts: resumedTray, promptStatusAfterResume: bResumed.status,
      promptStatusFinal: (await getPrompt(b.id)).status,
      workerStarted: [...control.started], roundsUsed: goalAfterRun.roundGuard.roundsUsed,
      roundGuard: goalAfterRun.roundGuard,
    };

    // =====================================================================
    // 6. Verified Goal progress + proof display in the browser.
    // =====================================================================
    const criteria = goalAfterRun.acceptanceCriteria;
    assert.equal(criteria.length, 2);
    const criterion = criteria[0];
    assert.ok(criterion.id, 'criteria carry ids');
    const evidenceRes = await api('POST', `/api/v1/goals/${goalId}/evidence`, {
      criterionId: criterion.id, kind: 'test', title: 'Browser E2E evidence — criterion one',
      summary: 'Recorded by v65-queue-browser-e2e while verifying the Goal progress display.',
      locator: 'reports/evidence/v65-queue-browser-e2e-2026-12-22.json',
    });
    assert.equal(evidenceRes.status, 201, JSON.stringify(evidenceRes.body));
    const verifyRes = await api('POST', `/api/v1/goals/${goalId}/verify`, {
      criterionId: criterion.id, evidenceId: evidenceRes.body.evidence.id, verdict: 'verified',
      note: 'Verified in the deterministic browser E2E run',
    });
    assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.body));
    const progressRes = await api('GET', `/api/v1/goals/${goalId}/progress`);
    assert.equal(progressRes.status, 200);
    assert.equal(progressRes.body.progress.percent, 50, 'one of two equally weighted criteria verified → 50%');

    // The Goal button refreshes state.goals before rendering the picker.
    await page.locator('#v3-goal-button').click();
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box h2')?.textContent || '').includes('Goal for the next prompt'), null, { timeout: 15000 });
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box')?.innerText || '').includes('50% verified'), null, { timeout: 15000 });
    const pickerText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.ok(pickerText.includes(GOAL_TITLE));
    assert.ok(pickerText.includes('50% verified'));
    await page.locator(`#v3-modal-box [data-goal-open="${goalId}"]`).click();
    await page.waitForSelector(`#v3-modal-box [data-goal-progress="${goalId}"]`, { state: 'visible', timeout: 15000 });
    const detailText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(detailText, /50% verified/);
    assert.ok(detailText.includes('Criterion one — browser-verified'));
    assert.ok(detailText.includes('Verified'));
    assert.match(detailText, /Rounds 1 \/ 25/);
    const detailBar = page.locator('#v3-modal-box .goal-progress [role="progressbar"]').first();
    const detailAriaNow = await detailBar.getAttribute('aria-valuenow');
    assert.equal(detailAriaNow, '50');
    assert.equal(await detailBar.getAttribute('aria-label'), 'Goal verified progress');
    await shot('goal-progress-detail');

    await page.locator(`#v3-modal-box [data-goal-progress="${goalId}"]`).click();
    await page.waitForSelector('#goal-progress-close', { state: 'visible', timeout: 15000 });
    const proofText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(proofText, /Progress & proof/);
    assert.match(proofText, /50% verified/);
    assert.ok(proofText.includes('Browser E2E evidence — criterion one'), `proof trail lists the evidence: ${proofText}`);
    assert.match(proofText, /Evidence 1/);
    assert.match(proofText, /Verifications 1/);
    assert.ok(proofText.includes('Verified in the deterministic browser E2E run'));
    assert.match(proofText, /Rounds 1 \/ 25/);
    const proofBar = page.locator('#v3-modal-box .goal-progress [role="progressbar"]').first();
    const proofAriaNow = await proofBar.getAttribute('aria-valuenow');
    assert.equal(proofAriaNow, '50');
    await shot('goal-progress-proof');
    await page.locator('#goal-progress-close').click();
    evidence.checks.progressDisplay = {
      apiProgress: { percent: progressRes.body.progress.percent, state: progressRes.body.state, roundsUsed: progressRes.body.roundGuard.roundsUsed, isDone: progressRes.body.isDone },
      pickerText: { hasGoal: pickerText.includes(GOAL_TITLE), has50: pickerText.includes('50% verified') },
      detail: { ariaValueNow: detailAriaNow, text: detailText.slice(0, 1200) },
      proof: { ariaValueNow: proofAriaNow, hasEvidence: proofText.includes('Browser E2E evidence — criterion one'), hasVerification: proofText.includes('Verified in the deterministic browser E2E run'), text: proofText.slice(0, 1600) },
      evidenceId: evidenceRes.body.evidence.id,
    };

    // =====================================================================
    // Console / HTTP accounting: only the two intentional 409 conflicts may appear.
    // =====================================================================
    assert.deepEqual(ui.pageErrors, [], 'no JS page errors');
    assert.deepEqual(ui.requestFailures, [], 'no failed requests');
    const expectedConflictPaths = [
      `409 PATCH /api/v1/prompts/${b.id}/queue`,
      `409 POST /api/v1/prompts/${c.id}/send-now`,
    ];
    assert.deepEqual([...ui.serverErrors].sort(), [...expectedConflictPaths].sort(), `only the two intentional real 409s: ${JSON.stringify(ui.serverErrors)}`);
    const nonConflictConsole = ui.consoleErrors.filter((text) => !/Failed to load resource: the server responded with a status of 409/.test(text));
    assert.deepEqual(nonConflictConsole, [], `console errors other than the two expected 409s: ${JSON.stringify(nonConflictConsole)}`);
    assert.ok(ui.consoleErrors.length <= 2, `unexpected extra console errors: ${JSON.stringify(ui.consoleErrors)}`);
    evidence.checks.console = {
      pageErrors: 0, requestFailures: 0,
      expectedConflictResponses: [...ui.serverErrors],
      consoleErrorsTotal: ui.consoleErrors.length,
      consoleErrorsNonConflict: nonConflictConsole.length,
      note: 'the two intentional 409 responses (inline edit revision conflict, send-now lane busy) produce the browser\'s standard resource console entry; no JS exceptions',
    };

    evidence.ok = true;
    t.diagnostic(`V65 queue browser E2E ok — browser ${evidence.browser.version}; seed ${seedTray}; fork ${fork.id}; goal ${goalId} 50% verified; screenshots ${ui.screenshots.length}`);
  } catch (error) {
    evidence.ok = false;
    evidence.error = { name: error?.name || 'Error', message: error?.message || String(error), stack: error?.stack || '' };
    throw error;
  } finally {
    writeEvidence();
    // Cleanup: release every held gate first so scheduler.stop() can settle.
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
