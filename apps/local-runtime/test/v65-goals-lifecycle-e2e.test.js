// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V6.5 §4 Goals lifecycle — opt-in REAL headless Chromium E2E against an
// isolated in-process runtime + temp SQLite + real migrations + real routes.
//
//   SHALL_V65_GOALS_LIFECYCLE_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-goals-lifecycle-e2e.test.js
//
// Optional overrides:
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//   SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR=reports/screenshots
//   SHALL_V65_GOALS_LIFECYCLE_EVIDENCE=reports/evidence/v65-goals-lifecycle-e2e-2026-12-22.json
//
// What it drives through the real browser UI (no fetch mocks, no page.route):
//   Goals view → Open goal → Activate → Start verification (confirm) →
//   evidence+verify through the real HTTP API → Mark checkpoint met (dialog) →
//   Complete (refuses an empty rationale; completes with a rationale once the
//   real gates pass) → History (revisions + events + integrity) → Archive
//   (confirm, keeps history) → Restore (confirm, always Paused).
//
// Scope isolation: all SHALL_* env vars are cleared for the duration; the
// runtime uses a fresh mkdtemp data dir + ':memory:' SQLite + port 0; the
// browser only talks to 127.0.0.1 on that port. No owner data/port/app touched.
// No model/provider/tool/network call is executed — only Goal lifecycle routes.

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
const RUN = process.env.SHALL_V65_GOALS_LIFECYCLE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_GOALS_LIFECYCLE_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_GOALS_LIFECYCLE_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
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
  ? 'opt-in goals lifecycle browser E2E: set SHALL_V65_GOALS_LIFECYCLE_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitFor(check, { timeoutMs = 15000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

test('V6.5 Goals lifecycle browser E2E — real Chromium + isolated runtime + temp SQLite', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v65-goals-lifecycle-e2e-2026-12-22.json');

  // --- Isolate SHALL_* env (owner credentials/config never leak into the test).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v65-goals-lifecycle-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V65 Goals Lifecycle E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-goals-lifecycle-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });

  let runtime = null, server = null, browser = null, page = null, base = '';
  const ui = { screenshots: [], pageErrors: [], consoleErrors: [], requestFailures: [], goalMutations: [] };
  const evidence = {
    kind: 'v65-goals-lifecycle-e2e',
    startedAt, finishedAt: null, ok: false,
    branch: 'swarm/v65-goals-lifecycle',
    baseCommit: 'e8ea01f',
    browser: null,
    runtime: {
      dataDirIsTemp: true, db: ':memory:', autoStartScheduler: false, port: null,
      note: 'real createApp + temp dataDir + real migrations; no model/worker/tool/network call — Goal lifecycle HTTP routes only',
    },
    checks: {},
    screenshots: [],
    console: null,
    limits: [
      'Headless Chromium at 1440×900 (light) only; no mobile/screen-reader/WKWebView pass.',
      'Criterion evidence + verification are produced through the real /evidence and /verify HTTP routes (the existing UI exposes only progress/proof rendering, not evidence entry).',
      'No model inference or provider call is executed; this E2E covers the Goals lifecycle UI + HTTP contract only.',
      'The browser is headless Chromium driven by playwright-core from the local node_modules cache; no page.route / fetch mocking.',
    ],
  };
  const shot = async (name) => {
    mkdirSync(screenshotDir, { recursive: true });
    const file = `v65-goals-lifecycle-e2e-${name}.png`;
    await page.screenshot({ path: join(screenshotDir, file) });
    ui.screenshots.push(file);
    return file;
  };
  let evidenceWritten = false;
  const writeEvidence = () => {
    if (evidenceWritten) return;
    evidenceWritten = true;
    try {
      evidence.finishedAt = new Date().toISOString();
      evidence.screenshots = [...ui.screenshots];
      evidence.console = { pageErrors: [...ui.pageErrors], consoleErrors: [...ui.consoleErrors], requestFailures: [...ui.requestFailures] };
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch { /* best effort */ }
  };

  try {
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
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
    const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'V65 Goals Lifecycle E2E Project' });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    const goalRes = await api('POST', '/api/v1/goals', {
      projectId, title: 'Verify the lifecycle in Chromium', objective: 'Drive the real Goals UI end to end.',
      acceptanceCriteria: [{ id: 'crit_ui', text: 'The owner verifies this criterion', weight: 1 }],
      checkpoints: [{ id: 'cp_ui', title: 'Owner review', required: true }],
    });
    assert.equal(goalRes.status, 201, JSON.stringify(goalRes.body));
    const goalId = goalRes.body.goal.id;
    evidence.runtime.projectId = projectId;
    evidence.runtime.goalId = goalId;
    const getGoal = async () => {
      const res = await api('GET', `/api/v1/goals/${encodeURIComponent(goalId)}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.goal;
    };
    const waitGoalState = (state) => waitFor(async () => (await getGoal()).state === state, { label: `goal state ${state}` });

    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') ui.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => ui.pageErrors.push(err.message));
    page.on('requestfailed', (req) => ui.requestFailures.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('response', async (res) => {
      let pathname = res.url(); try { pathname = new URL(res.url()).pathname; } catch { /* keep url */ }
      if (!pathname.startsWith('/api/v1/goals')) return;
      const req = res.request(); const method = req.method();
      let body = null; try { body = await res.json(); } catch { /* non JSON */ }
      if (method !== 'GET') ui.goalMutations.push({ method, path: pathname, status: res.status(), code: body?.code || null });
    });

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#v3-account-button')?.innerText.includes('Local workspace'), null, { timeout: 30000 });

    // Goals view → the goal card shows the lifecycle controls.
    await page.locator('[data-sidebar-id="work:goals"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'goals', null, { timeout: 15000 });
    await page.waitForFunction((title) => document.querySelector('#v3-view')?.innerText.includes(title), 'Verify the lifecycle in Chromium', { timeout: 20000 });
    const viewControls = await page.locator('#v3-view').innerText();
    assert.match(viewControls, /History/, 'Goals view card offers History');
    assert.match(viewControls, /Archive/, 'Goals view card offers Archive');
    evidence.checks.goalsView = true;

    const openDetail = async () => {
      await page.locator(`#v3-view [data-goal-open="${goalId}"]`).click();
      await page.waitForFunction(() => {
        const box = document.querySelector('#v3-modal-box');
        // textContent (not innerText) because the CSS heading is uppercase-transformed.
        return box && box.textContent.includes('Acceptance criteria') && box.querySelector('#goal-detail-close');
      }, null, { timeout: 15000 });
    };

    await openDetail();
    assert.ok(await page.locator('#v3-modal-box [data-goal-activate]').count(), 'draft detail offers Activate');
    await page.locator('#v3-modal-box [data-goal-activate]').click();
    await waitGoalState('active');
    evidence.checks.activate = true;

    // Task button only appears for legitimate states; draft showed none.
    assert.equal(await page.locator('#v3-modal-box [data-goal-complete]').count(), 0, 'draft detail offers no Complete');

    await openDetail();
    const verifyBtn = page.locator('#v3-modal-box [data-goal-workflow="verifying"]');
    assert.equal(await verifyBtn.count(), 1, 'active detail offers Start verification');
    await verifyBtn.click();
    await page.waitForSelector('#goal-transition-confirm', { timeout: 15000 });
    const transitionTitle = await page.locator('#v3-modal-title').innerText();
    assert.match(transitionTitle, /Start verification/);
    await page.locator('#goal-transition-reason').fill('implementation ready; evidence being checked');
    await page.locator('#goal-transition-confirm').click();
    await waitGoalState('verifying');
    await page.waitForFunction(() => document.querySelector('#v3-modal-box [data-goal-state="verifying"]') !== null, null, { timeout: 15000 });
    evidence.checks.transitionToVerifying = true;

    // Real HTTP evidence + verdict (the UI exposes progress/proof, not evidence entry).
    const evidenceRes = await api('POST', `/api/v1/goals/${encodeURIComponent(goalId)}/evidence`, {
      criterionId: 'crit_ui', kind: 'test', title: 'Chromium lifecycle evidence',
    });
    assert.equal(evidenceRes.status, 201, JSON.stringify(evidenceRes.body));
    const verifyRes = await api('POST', `/api/v1/goals/${encodeURIComponent(goalId)}/verify`, {
      criterionId: 'crit_ui', evidenceId: evidenceRes.body.evidence.id, note: 'verified through the real route',
    });
    assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.body));
    assert.equal((await getGoal()).progress.percent, 100);

    // Reopen the detail (data changed through the API) → Mark checkpoint met dialog.
    if (await page.locator('#goal-detail-close').count()) await page.locator('#goal-detail-close').click();
    await openDetail();
    const meetBtn = page.locator('#v3-modal-box [data-goal-meet-checkpoint="cp_ui"]');
    assert.equal(await meetBtn.count(), 1, 'unmet checkpoint offers Mark met');
    await meetBtn.click();
    await page.waitForSelector('#goal-checkpoint-confirm', { timeout: 15000 });
    await page.locator('#goal-checkpoint-note').fill('owner reviewed the diff');
    await page.locator('#goal-checkpoint-confirm').click();
    await waitFor(async () => (await getGoal()).checkpoints.find((c) => c.id === 'cp_ui')?.met === true, { label: 'checkpoint met' });
    await page.waitForFunction(() => document.querySelector('#v3-modal-box #goal-detail-close') !== null, null, { timeout: 15000 });
    evidence.checks.checkpointViaDialog = true;

    // Complete dialog: verified criteria shown honestly, empty rationale refused, real completion succeeds.
    await page.locator('#v3-modal-box [data-goal-complete]').click();
    await page.waitForSelector('#goal-complete-note', { timeout: 15000 });
    const completeText = await page.locator('#v3-modal-box').innerText();
    assert.match(completeText, /Completion rationale/);
    assert.match(completeText, /Acceptance criteria verified: 1 \/ 1/);
    assert.match(completeText, /Required checkpoints met: 1 \/ 1/);
    assert.equal(await page.locator('#v3-modal-box [role="progressbar"]').getAttribute('aria-valuenow'), '100');
    const mutationsBeforeEmpty = ui.goalMutations.length;
    await page.locator('#goal-complete-confirm').click();
    await sleep(350);
    assert.equal(ui.goalMutations.length, mutationsBeforeEmpty, 'an empty rationale sends no completion request');
    assert.equal((await getGoal()).state, 'verifying', 'the goal is still Verifying after the empty-rationale click');
    const note = 'Both completion gates verified in the live Chromium run.';
    await page.locator('#goal-complete-note').fill(note);
    await page.locator('#goal-complete-confirm').click();
    await waitGoalState('completed');
    await page.waitForFunction(() => document.querySelector('#v3-modal-box [data-goal-state="completed"]') !== null, null, { timeout: 15000 });
    const completed = await getGoal();
    assert.equal(completed.stateReason, note);
    assert.equal(completed.progress.percent, 100);
    evidence.checks.complete = { state: completed.state, rationaleStored: completed.stateReason === note, percent: completed.progress.percent };
    await shot('completed');

    // History dialog: revisions + events + integrity, from the real routes.
    await page.locator('#v3-modal-box [data-goal-history]').click();
    await page.waitForFunction(() => (document.querySelector('#v3-modal-title')?.innerText || '').includes('Goal history'), null, { timeout: 15000 });
    const historyText = await page.locator('#v3-modal-box').innerText();
    assert.match(historyText, /Integrity OK/);
    assert.match(historyText, /Revision 1/);
    assert.match(historyText, /completed/);
    assert.match(historyText, /Completion rationale|Both completion gates verified/);
    await shot('history');
    await page.locator('#goal-history-close').click();
    evidence.checks.history = true;

    // Archive confirm → archived (history kept) → Restore confirm → Paused (never Active).
    await openDetail();
    await page.locator('#v3-modal-box [data-goal-archive]').click();
    await page.waitForSelector('#goal-archive-confirm', { timeout: 15000 });
    assert.match(await page.locator('#v3-modal-box').innerText(), /never Active/);
    await page.locator('#goal-archive-confirm').click();
    await waitGoalState('archived');
    await page.waitForFunction(() => document.querySelector('#v3-modal-box [data-goal-restore]') !== null, null, { timeout: 15000 });
    evidence.checks.archive = true;

    await page.locator('#v3-modal-box [data-goal-restore]').click();
    await page.waitForSelector('#goal-restore-confirm', { timeout: 15000 });
    const restoreText = await page.locator('#v3-modal-box').innerText();
    assert.match(restoreText, /always comes back Paused, never Active/);
    await page.locator('#goal-restore-confirm').click();
    await waitGoalState('paused');
    await page.waitForFunction(() => document.querySelector('#v3-modal-box [data-goal-state="paused"]') !== null, null, { timeout: 15000 });
    assert.equal((await getGoal()).isDone, false, 'restored goal is Paused and not done');
    evidence.checks.restore = { state: (await getGoal()).state, isDone: false, percent: (await getGoal()).progress.percent };
    await shot('restored');

    assert.deepEqual(ui.pageErrors, [], 'no page errors');
    assert.deepEqual(ui.consoleErrors, [], 'no console errors');
    assert.equal(ui.requestFailures.length, 0, 'no failed requests');
    evidence.ok = true;
    evidence.goalMutations = ui.goalMutations;
    evidence.checks.mutations = ui.goalMutations.map((m) => ({ method: m.method, path: m.path, status: m.status, code: m.code }));
    assert.ok(ui.goalMutations.some((m) => m.path.endsWith('/transition') && m.status === 200), 'transition route called');
    assert.ok(ui.goalMutations.some((m) => m.path.endsWith('/meet-checkpoint') && m.status === 200), 'meet-checkpoint route called');
    assert.ok(ui.goalMutations.some((m) => m.path.endsWith('/complete') && m.status === 200), 'complete route called');
    assert.ok(ui.goalMutations.some((m) => m.path.endsWith('/archive') && m.status === 200), 'archive route called');
    assert.ok(ui.goalMutations.some((m) => m.path.endsWith('/restore') && m.status === 200), 'restore route called');
  } catch (error) {
    evidence.error = String(error?.stack || error);
    throw error;
  } finally {
    try { writeEvidence(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (runtime) runtime.db.close(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const [key, value] of savedShallEnv) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
