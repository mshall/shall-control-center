// V6.4 §11 / O04 — live emergency-controls UI E2E.
//
// REAL headless Chromium against an isolated, in-process runtime (temp data dir,
// in-memory SQLite, dynamic port). No fetch mocks, no route interception, no
// owner data / owner runtime. The scheduler is real; the only stand-in is the
// deterministic worker gate installed through the existing createApp
// `scheduler.worker` seam (same seam as v65-queue-browser-e2e). The gate never
// runs a model/tool/network call: it holds the run, observes the real
// `prompt_runs.cancel_requested` flag via bounded DB polling and then waits for
// the test to release it as cancelled (so the requested→confirmed UI steps can
// be driven while the run is genuinely still running).
//
// Default test runs SKIP this (opt-in live GUI):
//
//   SHALL_V64_EMERGENCY_E2E=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-emergency-e2e.test.js
//
// Screenshots default to reports/screenshots/v64-emergency-e2e-*.png and the
// evidence JSON defaults to reports/evidence/v64-emergency-e2e-2026-12-22.json;
// SHALL_V64_EMERGENCY_E2E_SCREENSHOT_DIR / _EVIDENCE override them.
//
// What it proves (real routes, real scheduler, real DB, real DOM):
//   - topbar entry opens the emergency panel on desktop 1440×900;
//   - all seven controls + their real labels and scope matrices are rendered,
//     each with a summary, its allowed scopes and its irreversible-effects text;
//   - Stop Current Task: scope select → review step (no POST yet) → back keeps the
//     draft → review again → explicit confirm sends the exact body;
//   - the response is honest: `requested — awaiting confirmation` badge + notice,
//     the active-stop banner appears, API stop/pending/effects show the freeze,
//     DB cancel_requested=1 + goal paused + checkDispatch blocked;
//   - Confirm stop while still pending returns a real 409 → UI shows "Stop is
//     still requested — not confirmed" and never upgrades the badge;
//   - Acknowledge runtime cancel requires the checkbox (unticked = zero POST);
//     ticked + confirmed → real POST → confirmed badge/notice;
//   - Resume… requires the explicit agreement checkbox (unticked = zero POST);
//     ticked → real POST → resumed, banner hidden, history shows resumed,
//     irreversible effects/audit/effects report stay visible;
//   - pause_workspace on a running prompt + queued prompts: requested→confirmed,
//     queued prompts are preserved (not cancelled), dispatch is frozen, a
//     bounded idle window (real scheduler ticks → no worker start) proves the
//     claim is blocked, goal is paused, resume lifts the freeze (goal needs its
//     own resume);
//   - mobile 390×844: topbar trigger works, all seven labels/scopes visible,
//     no horizontal overflow, 0 page errors;
//   - desktop: 0 page errors, only the expected 409 browser console entry;
//   - no fake success anywhere.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EMERGENCY_CONTROL_LABELS,
  EMERGENCY_CONTROL_SCOPES,
} from '../../../packages/shall-product/src/emergencyControl.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V64_EMERGENCY_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_EMERGENCY_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_EMERGENCY_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    // Existing Playwright install on this workstation (used by the other V6.4/V6.5 live E2E).
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live emergency GUI: set SHALL_V64_EMERGENCY_E2E=1 (and SHALL_PLAYWRIGHT_CORE_PATH if playwright-core is not resolvable)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const SCOPE_LABELS = Object.freeze({ account: 'Account', workspace: 'Workspace', project: 'Project', agent: 'Agent', task: 'Task' });
const CONTROL_IDS = Object.keys(EMERGENCY_CONTROL_LABELS);

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function waitFor(check, { timeout = 10000, interval = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch (error) { lastError = error; }
    await sleep(interval);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

// Deterministic inner worker for the real DurablePromptScheduler. It holds a
// claimed run until it sees the real cancel_requested flag (the same flag the
// emergency service writes); it then waits for the test to release it as
// cancelled. No model/provider/tool/network call is executed.
function createEmergencyWorkerControl(getDb) {
  const started = [];
  const observedCancel = [];
  const finished = [];
  const gates = new Map();
  const cancelWaiters = new Map();

  const worker = async (run, ctx = {}) => {
    started.push(run.id);
    return await new Promise((resolveOutcome) => {
      let settled = false;
      let poll = null;
      const done = (outcome) => {
        if (settled) return;
        settled = true;
        if (poll) clearInterval(poll);
        gates.delete(run.id);
        cancelWaiters.delete(run.id);
        finished.push({ id: run.id, status: outcome.status, at: new Date().toISOString() });
        resolveOutcome(outcome);
      };
      const checkCancel = () => {
        try {
          const row = getDb()?.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(run.id);
          if (row && Number(row.cancel_requested) === 1 && row.status === 'running' && !observedCancel.includes(run.id)) {
            observedCancel.push(run.id);
            // The run is still `running`, so the stop is genuinely "requested —
            // not confirmed". The test releases this cancellation explicitly
            // (same deterministic-gate pattern as the queue browser E2E).
            if (poll) clearInterval(poll);
            cancelWaiters.set(run.id, () => done({ status: 'cancelled', error: 'cancelled after observing emergency cancel_requested' }));
          }
        } catch { /* DB may be closing during teardown */ }
      };
      poll = setInterval(checkCancel, 10);
      if (ctx.signal) {
        ctx.signal.addEventListener('abort', () => {
          // The real scheduler monitor aborts in production; it is configured
          // with a long interval here so the DB-observation order is deterministic.
          done({ status: 'cancelled', error: `scheduler aborted the worker: ${String(ctx.signal.reason ?? '')}` });
        }, { once: true });
      }
      gates.set(run.id, () => done({ status: 'completed', output: `deterministic E2E worker completion for ${run.id}` }));
      checkCancel();
    });
  };

  const release = (id) => {
    const gate = gates.get(id);
    if (!gate) throw new Error(`no worker gate for prompt ${id} (started: ${started.join(', ')})`);
    gate();
  };
  const completeCancel = (id) => {
    const finish = cancelWaiters.get(id);
    if (!finish) throw new Error(`prompt ${id} is not waiting on an observed emergency cancel (observed: ${observedCancel.join(', ')})`);
    cancelWaiters.delete(id);
    finish();
  };
  const releaseAll = () => {
    for (const [id, gate] of [...gates]) { gates.delete(id); gate(); }
    for (const [id, finish] of [...cancelWaiters]) { cancelWaiters.delete(id); finish(); }
  };
  return { worker, started, observedCancel, finished, gates, cancelWaiters, release, releaseAll, completeCancel };
}

test('V6.4 emergency controls live E2E — real headless Chromium, real routes, real scheduler gate', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-emergency-e2e-2026-12-22.json');

  // --- Isolate SHALL_* env (owner credentials/config never leak into the test).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v64-emergency-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V64 Emergency E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-emergency-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });

  let runtime = null;
  let server = null;
  let browser = null;
  let base = '';
  let ws = '';
  const workerControl = createEmergencyWorkerControl(() => runtime?.db);

  const ui = {
    screenshots: [],
    pageErrors: [],
    consoleErrors: [],
    serverErrors: [],
    requestFailures: [],
    emergencyRequests: [],
    emergencyResponses: [],
  };
  const evidence = {
    kind: 'v64-emergency-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v64-emergency-e2e',
    baseCommit: '01fabc8c0c28544c6c575df48e70db09f94936c7',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v64-emergency-e2e' },
    browser: null,
    runtime: {
      dataDirIsTemp: true, db: ':memory:', dynamicPort: true, autoStartScheduler: true,
      scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 60000, heartbeatMs: 5000, monitorMs: 30000 },
      workerSeam: 'createApp({ scheduler: { worker } }) — real DurablePromptScheduler; the deterministic inner worker holds the run, observes the real prompt_runs.cancel_requested flag via bounded DB polling, then waits for the test to release the observed cancel (no model/provider/tool/network call)',
      port: null,
    },
    fixture: { workspaceId: null, projectId: null, goalId: null, runA: null, pause: {} },
    checks: {},
    defectsFound: [],
    console: null,
    limits: [
      'Headless Chromium only (desktop 1440×900 and mobile 390×844 emulation); no physical phone, screen reader, VoiceOver or native WKWebView pass.',
      'The scheduler is real and the DB rows are real, but the inner worker is a deterministic gate installed via createApp({ scheduler: { worker } }) — no model inference, provider, tool or network call is executed and no model output is claimed.',
      'Scheduler monitorMs is set to 30000 (hence the real per-run abort monitor does not race the UI): the deterministic worker observes the real cancel_requested flag by bounded DB polling, holds the run while the requested/acknowledge steps are driven, and the test then explicitly completes the cancel. This is the same flag the production monitor aborts on.',
      'The pause_workspace freeze/claim proof is a bounded idle window (~700 ms; pollMs 20, lane free, two queued prompts, scheduler.tick_failed audit rows counted) plus checkDispatch + DB freeze-scope assertions — not an unbounded wait.',
      'The 409 confirm-while-pending check is a deliberate real HTTP 409; Chromium logs one standard "Failed to load resource … 409" console entry for it (pageErrors remain 0, and no other console error is accepted).',
      'Auth is the unconfigured local runtime (single-owner local mode), the same mode the w86 UI and w71 emergency API handoffs exercise; configured-auth/role/cross-tenant emergency access is covered by v64-emergency-api.test.js, not re-run in the browser here.',
      'No app.js, v3-client.js, v3-style.css or other product file was edited by this workstream.',
    ],
  };

  const shot = async (page, name, options = {}) => {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, name), ...options });
    ui.screenshots.push(name);
    return name;
  };

  const track = (page) => {
    const state = { consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], emergencyRequests: [], emergencyResponses: [] };
    page.on('console', (msg) => { if (msg.type() === 'error') state.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => state.pageErrors.push(err.message));
    page.on('requestfailed', (req) => state.requestFailures.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('request', (req) => {
      const url = req.url();
      if (!url.includes('/api/v1/emergency/')) return;
      let u; try { u = new URL(url); } catch { return; }
      let body = null;
      try { body = req.postDataJSON(); } catch { body = req.postData(); }
      state.emergencyRequests.push({ method: req.method(), pathname: u.pathname, search: u.search, body });
    });
    page.on('response', (res) => {
      const url = res.url();
      let u; try { u = new URL(url); } catch { return; }
      if (res.status() >= 400) state.serverErrors.push(`${res.status()} ${res.request().method()} ${u.pathname}`);
      if (url.includes('/api/v1/emergency/')) state.emergencyResponses.push({ method: res.request().method(), pathname: u.pathname, search: u.search, status: res.status() });
    });
    return state;
  };

  try {
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: true,
      scheduler: {
        concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 60000,
        heartbeatMs: 5000, monitorMs: 30000, worker: workerControl.worker,
      },
    });
    ws = runtime.bootstrap.workspaceId;
    evidence.fixture.workspaceId = ws;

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
      let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body: json };
    };
    const getPrompt = async (id, projectId) => {
      const res = await api('GET', `/api/v1/prompts/${encodeURIComponent(id)}?projectId=${encodeURIComponent(projectId)}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const listStops = async (includeResumed = false) => {
      const res = await api('GET', `/api/v1/emergency/stops?includeResumed=${includeResumed ? 'true' : 'false'}&limit=100`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const stopRow = (stopId) => runtime.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(stopId);
    const goalState = (goalId) => runtime.db.prepare('SELECT state, dispatch_frozen FROM goals WHERE id = ?').get(goalId);

    // =====================================================================
    // 0. Seed: project + ACTIVE GOAL + a prompt the real scheduler claims and
    //    the deterministic gate holds running.
    // =====================================================================
    const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'V64 Emergency E2E project' });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    const projectId = projectRes.body.project.id;
    evidence.fixture.projectId = projectId;

    const goalRes = await api('POST', '/api/v1/goals', {
      projectId, title: 'V64 emergency goal — stop current task',
      objective: 'Exercise the real emergency controls UI against an isolated runtime',
      acceptanceCriteria: [{ text: 'Emergency UI verified' }], priority: 'normal',
    });
    assert.equal(goalRes.status, 201, JSON.stringify(goalRes.body));
    const goalId = goalRes.body.goal.id;
    evidence.fixture.goalId = goalId;
    const goalActivate = await api('POST', `/api/v1/goals/${encodeURIComponent(goalId)}/activate`, {});
    assert.equal(goalActivate.status, 200, JSON.stringify(goalActivate.body));

    const RUN_A_TITLE = 'A — running prompt for Stop Current Task';
    const RUN_A_TEXT = 'A — the real scheduler claimed this prompt; the deterministic gate is waiting for an emergency cancel.';
    const promptARes = await api('POST', '/api/v1/prompts', { projectId, promptText: RUN_A_TEXT, title: RUN_A_TITLE, goalId });
    assert.equal(promptARes.status, 201, JSON.stringify(promptARes.body));
    const runA = promptARes.body.id;
    evidence.fixture.runA = runA;
    await waitFor(() => workerControl.started.includes(runA), { timeout: 15000, label: 'real scheduler claims prompt A and the gate worker starts' });
    const runAStart = await getPrompt(runA, projectId);
    assert.equal(runAStart.status, 'running', 'prompt A is claimed by the real scheduler');
    assert.equal(runtime.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(runA).cancel_requested, 0);

    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };

    const chatUrl = (pid) => `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(pid)}`;
    const waitBoot = async (page, pageState) => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').includes('Local workspace'), null, { timeout: 30000 });
      // bootAuthorizedWorkspace() awaits loadEmergencyStops() before it returns;
      // wait for that real boot GET so a later panel open is not confused with it.
      await waitFor(() => pageState.emergencyResponses.some((r) => r.method === 'GET' && r.pathname === '/api/v1/emergency/stops' && r.status === 200), { timeout: 30000, label: 'boot emergency stop-list GET' });
      await page.waitForSelector('#v3-emergency-open', { state: 'visible', timeout: 15000 });
    };
    // openModal renders the panel immediately from the previous state, then
    // openEmergencyPanel() refreshes it with a GET. Wait for that real GET + its
    // render to settle before touching the form (otherwise a late re-render can
    // replace the fields mid-typing).
    const openEmergency = async (targetPage, targetState, opener) => {
      const stopGets = () => targetState.emergencyResponses.filter((r) => r.method === 'GET' && r.pathname === '/api/v1/emergency/stops').length;
      const before = stopGets();
      await opener();
      await waitFor(() => stopGets() > before, { timeout: 5000, label: 'emergency panel refresh GET /api/v1/emergency/stops' });
      await targetPage.waitForSelector('#v3-modal-box [data-emergency-state="ready"]', { timeout: 15000 });
      await targetPage.waitForTimeout(120);
    };

    // =====================================================================
    // A. Desktop 1440×900 — topbar entry, all seven controls/scopes, review,
    //    Stop Current Task → requested (409 confirm) → acknowledge → confirmed →
    //    resume.
    // =====================================================================
    const contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await contextA.newPage();
    const errorsA = track(page);
    await page.goto(chatUrl(projectId), { waitUntil: 'domcontentloaded' });
    await waitBoot(page, errorsA);

    const triggerInfo = await page.evaluate(() => {
      const btn = document.querySelector('#v3-emergency-open');
      const inTopbar = Boolean(document.querySelector('#v3-header .topbar-controls #v3-emergency-open'));
      const r = btn?.getBoundingClientRect();
      return { exists: Boolean(btn), inTopbar, visible: Boolean(r && r.width > 0 && r.height > 0), label: (btn?.innerText || '').trim(), ariaLabel: btn?.getAttribute('aria-label') || null, triggerAttr: btn?.getAttribute('data-emergency-open') || null };
    });
    assert.equal(triggerInfo.exists, true, 'topbar emergency trigger exists');
    assert.equal(triggerInfo.inTopbar, true, 'trigger is injected into #v3-header .topbar-controls');
    assert.equal(triggerInfo.visible, true, 'topbar emergency trigger is visible on desktop');
    assert.equal(triggerInfo.triggerAttr, 'topbar');
    assert.match(triggerInfo.label, /Emergency/);
    assert.equal(triggerInfo.ariaLabel, 'Open emergency controls');

    await openEmergency(page, errorsA, () => page.locator('#v3-emergency-open').click());
    assert.match(await page.locator('#v3-modal-title').innerText(), /Emergency controls/);
    evidence.checks.topbarOpen = { ...triggerInfo, modalTitle: await page.locator('#v3-modal-title').innerText(), modalWide: await page.evaluate(() => document.querySelector('#v3-modal-box').style.width) };

    // --- all 7 controls: exact labels + each one's allowed scope matrix, summary,
    //     allowed scopes and its own irreversible-effects sentence.
    const controlOptionTexts = await page.locator('#emergency-control option').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(controlOptionTexts, ['Choose a control…', ...CONTROL_IDS.map((id) => EMERGENCY_CONTROL_LABELS[id])]);
    const matrix = [];
    for (const control of CONTROL_IDS) {
      const expectedScopes = [...EMERGENCY_CONTROL_SCOPES[control]];
      await page.selectOption('#emergency-control', control);
      await page.waitForFunction((wanted) => {
        const el = document.querySelector('#emergency-scope-type');
        return JSON.stringify([...(el?.options ?? [])].map((o) => o.value)) === JSON.stringify(wanted);
      }, expectedScopes, { timeout: 5000 });
      const info = await page.evaluate(() => {
        const box = document.querySelector('#v3-modal-box');
        const scopeSelect = document.querySelector('#emergency-scope-type');
        const warning = box?.querySelector('.emergency-section .callout-warning');
        const smalls = warning ? [...warning.querySelectorAll('.small')].map((e) => e.textContent.trim()) : [];
        const summary = box?.querySelector('.emergency-section .callout:not(.callout-warning)');
        return {
          controlValue: document.querySelector('#emergency-control')?.value || '',
          scopeValues: scopeSelect ? [...scopeSelect.options].map((o) => o.value) : [],
          scopeTexts: scopeSelect ? [...scopeSelect.options].map((o) => o.textContent.trim()) : [],
          scopeDefault: scopeSelect?.value || '',
          summaryText: summary ? summary.innerText.replace(/\s+/g, ' ').trim() : '',
          warningTitle: warning?.querySelector('.callout-title')?.textContent?.trim() || '',
          generalWarning: smalls[0] || '',
          irreversible: smalls[smalls.length - 1] || '',
          bodyText: (box?.innerText || '').replace(/\s+/g, ' ').trim(),
        };
      });
      const scopeLabelText = expectedScopes.map((scope) => SCOPE_LABELS[scope]);
      assert.equal(info.controlValue, control);
      assert.deepEqual(info.scopeValues, expectedScopes, `${control} scope options`);
      assert.deepEqual(info.scopeTexts, scopeLabelText, `${control} scope labels`);
      assert.equal(info.scopeDefault, expectedScopes[0], `${control} defaults to its first allowed scope`);
      assert.match(info.summaryText, new RegExp(`What this control does — scope: ${scopeLabelText[0]}`), `${control} summary`);
      assert.ok(info.summaryText.includes(`Allowed scopes: ${scopeLabelText.join(', ')}`), `${control} allowed scopes text: ${info.summaryText}`);
      assert.equal(info.warningTitle, 'Requested is not confirmed, and resume is not undo');
      assert.match(info.generalWarning, /Resume only lifts the dispatch freeze/);
      assert.ok(info.irreversible.length > 20 && !/Irreversible effects depend/.test(info.irreversible), `${control} has a control-specific irreversible warning`);
      matrix.push({ control, label: EMERGENCY_CONTROL_LABELS[control], scopes: info.scopeValues, scopeLabels: info.scopeTexts, summary: info.summaryText.slice(0, 180), irreversible: info.irreversible });
    }
    assert.equal(new Set(matrix.map((row) => row.irreversible)).size, CONTROL_IDS.length, 'each control shows its own irreversible-effects sentence');
    evidence.checks.controlMatrix = { optionCount: controlOptionTexts.length - 1, labels: controlOptionTexts.slice(1), matrix };

    // --- select Stop Current Task / Task scope / exact prompt-run id + reason ---
    await page.selectOption('#emergency-control', 'stop_current_task');
    await page.waitForFunction(() => document.querySelector('#emergency-scope-type')?.value === 'task');
    assert.equal(await page.locator('#emergency-scope-type').inputValue(), 'task');
    assert.deepEqual(await page.locator('#emergency-scope-type option').evaluateAll((els) => els.map((e) => e.value)), ['task']);
    await page.locator('#emergency-scope-id').fill(runA);
    const REASON_1 = 'V64 emergency E2E — stop the gated running prompt';
    await page.locator('#emergency-reason').fill(REASON_1);
    await page.locator('#v3-modal-box').evaluate((el) => { el.scrollTop = 0; });
    await shot(page, 'v64-emergency-e2e-desktop.png');

    const postCreateCount = () => errorsA.emergencyRequests.filter((r) => r.method === 'POST' && r.pathname === '/api/v1/emergency/stops').length;
    assert.equal(postCreateCount(), 0, 'no POST before review/confirm');
    await page.locator('#emergency-review').click();
    await page.waitForSelector('#emergency-confirm-heading', { timeout: 10000 });
    const reviewText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(reviewText, /Confirm emergency stop/);
    assert.ok(reviewText.includes(EMERGENCY_CONTROL_LABELS.stop_current_task), 'review shows the exact control');
    assert.ok(reviewText.includes(`Task ${runA}`), 'review shows the exact task scope + id');
    assert.ok(reviewText.includes(REASON_1), 'review echoes the reason');
    assert.match(reviewText, /This is real\. Some effects cannot be reversed\./);
    assert.match(reviewText, /Resume only lifts the freeze/);
    assert.equal(postCreateCount(), 0, 'review step sent no POST');
    await shot(page, 'v64-emergency-e2e-review.png');

    // Back returns to the form and keeps the draft.
    await page.locator('[data-emergency-action="back"]').click();
    await page.waitForSelector('#emergency-control', { timeout: 10000 });
    assert.equal(await page.locator('#emergency-control').inputValue(), 'stop_current_task');
    assert.equal(await page.locator('#emergency-reason').inputValue(), REASON_1);
    assert.equal(await page.locator('#emergency-scope-id').inputValue(), runA, 'Back kept the exact task target');

    // Review again and explicitly confirm → the one real POST.
    await page.locator('#emergency-review').click();
    await page.waitForSelector('#emergency-request-confirm', { timeout: 10000 });
    assert.equal(postCreateCount(), 0);
    await page.locator('#emergency-request-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('requested — NOT confirmed yet'), null, { timeout: 15000 });
    const noticeRequested = (await page.locator('.emergency-notice').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(noticeRequested, /Stop Current Task: requested — NOT confirmed yet\. 1 in-flight prompt run\(s\) are pending/);

    assert.equal(postCreateCount(), 1, 'exactly one create POST after the explicit confirm click');
    const createRequest = errorsA.emergencyRequests.find((r) => r.method === 'POST' && r.pathname === '/api/v1/emergency/stops');
    assert.equal(createRequest.body.control, 'stop_current_task');
    assert.deepEqual(createRequest.body.scope, { type: 'task', id: runA });
    assert.equal(createRequest.body.reason, REASON_1);
    assert.match(String(createRequest.body.idempotencyKey || ''), /^ui-/, 'the UI created an idempotency key at review');

    // API + DB: the stop is requested with the running prompt pending.
    const stopAResult = (await listStops(false)).stops.find((s) => s.control === 'stop_current_task' && s.status === 'requested');
    assert.ok(stopAResult, 'requested stop_current_task is visible from the API');
    const stopA = stopAResult.stopId;
    evidence.fixture.stopA = stopA;
    assert.deepEqual(stopAResult.scope, { type: 'task', id: runA });
    assert.match(stopAResult.label, /Stop Current Task/);
    assert.deepEqual(stopAResult.pending.map((p) => p.id), [runA]);
    assert.ok(stopAResult.effects.some((fx) => fx.kind === 'prompt_run' && fx.id === runA && fx.effect === 'cancel_requested'), 'stop effect: cancel_requested on the running prompt');
    assert.ok(stopAResult.effects.some((fx) => fx.kind === 'goal' && fx.id === goalId && fx.effect === 'paused'), 'stop effect: attached goal paused');
    assert.ok(stopAResult.irreversibleEffects.length >= 1, 'irreversible effects recorded');
    assert.ok(stopAResult.freezeScopes.some((f) => f.kind === 'task' && f.id === runA), 'task freeze scope recorded');
    const rowAfterRequest = runtime.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(runA);
    assert.equal(rowAfterRequest.status, 'running', 'the gate worker is still running during the requested state');
    assert.equal(rowAfterRequest.cancel_requested, 1, 'the emergency service set the real cancel_requested flag');
    assert.equal(goalState(goalId).state, 'paused', 'the attached goal is paused by the stop');
    const dispatchBlockedA = runtime.emergencyControl.checkDispatch({ promptRunId: runA });
    assert.equal(dispatchBlockedA.allowed, false, 'checkDispatch blocks the frozen prompt');
    assert.ok(dispatchBlockedA.blockers.some((b) => b.stopId === stopA));
    const effectsAfterRequest = await api('GET', '/api/v1/emergency/effects?includeResumed=true&limit=100');
    assert.equal(effectsAfterRequest.status, 200);
    assert.ok(effectsAfterRequest.body.irreversibleCount >= 1);
    assert.ok(effectsAfterRequest.body.irreversibleEffects.some((fx) => fx.stopId === stopA));

    // UI: requested badge + pending callout + banner.
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-emergency-stop-card="${id}"]`);
      return Boolean(card && /requested — awaiting confirmation/.test(card.innerText));
    }, stopA, { timeout: 5000 });
    const requestedCardText = (await page.locator(`[data-emergency-stop-card="${stopA}"]`).innerText()).replace(/\s+/g, ' ');
    assert.match(requestedCardText, /requested — awaiting confirmation/);
    assert.match(requestedCardText, /Requested — not confirmed\. 1 in-flight prompt run\(s\) are pending/);
    assert.ok(requestedCardText.includes(runA));
    const bannerInfo = await page.evaluate(() => {
      const b = document.querySelector('#v3-emergency-banner');
      return { hidden: b?.hidden ?? true, text: (b?.innerText || '').replace(/\s+/g, ' ').trim(), ariaLive: b?.getAttribute('aria-live') || null, role: b?.getAttribute('role') || null, openButton: Boolean(b?.querySelector('[data-emergency-open="banner"]')) };
    });
    assert.equal(bannerInfo.hidden, false, 'active-stop banner appears after the request');
    assert.match(bannerInfo.text, /Emergency stop active/);
    assert.match(bannerInfo.text, /Stop Current Task · Task .* · requested — awaiting confirmation · 1 pending/);
    assert.ok(bannerInfo.text.includes(runA));
    assert.equal(bannerInfo.openButton, true);
    assert.equal(bannerInfo.role, 'status');
    assert.equal(bannerInfo.ariaLive, 'polite');
    evidence.checks.requested = {
      notice: noticeRequested, cardText: requestedCardText, banner: bannerInfo,
      createRequestBody: { ...createRequest.body, idempotencyKey: typeof createRequest.body.idempotencyKey },
      db: { promptStatus: rowAfterRequest.status, cancelRequested: rowAfterRequest.cancel_requested, goalState: goalState(goalId).state },
      api: { stopId: stopA, status: stopAResult.status, pending: stopAResult.pending.map((p) => p.id), irreversibleCount: stopAResult.irreversibleEffects.length, freezeScopes: stopAResult.freezeScopes },
      effectsIrreversibleCount: effectsAfterRequest.body.irreversibleCount,
      dispatchAllowed: dispatchBlockedA.allowed,
      dispatchedBlockers: dispatchBlockedA.blockers.map((b) => ({ stopId: b.stopId, control: b.control, status: b.status })),
    };
    await page.locator('#v3-modal-box').evaluate((el) => { el.scrollTop = 0; });
    await shot(page, 'v64-emergency-e2e-requested.png');

    // --- banner is a real second entry point: close → banner visible → open.
    await page.locator('[data-emergency-action="close"]').click();
    await page.waitForFunction(() => document.querySelector('#v3-modal')?.hidden === true);
    assert.equal(await page.locator('#v3-emergency-banner').isVisible(), true, 'banner is visible after closing the panel');
    await openEmergency(page, errorsA, () => page.locator('#v3-emergency-banner [data-emergency-open="banner"]').click());
    assert.match(await page.locator('#v3-modal-title').innerText(), /Emergency controls/);

    // --- Confirm stop while the gate run is still pending → real HTTP 409 →
    //     honest error, badge stays requested, no confirmed status invented.
    await waitFor(() => workerControl.observedCancel.includes(runA), { timeout: 5000, label: 'the deterministic worker observed the real cancel_requested flag' });
    const confirmBtn = page.locator(`[data-emergency-action="confirm"][data-emergency-stop="${stopA}"]`);
    assert.equal(await confirmBtn.count(), 1, 'Confirm stop button present for the requested stop');
    await confirmBtn.click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('Stop is still requested — not confirmed'), null, { timeout: 10000 });
    const notice409 = (await page.locator('.emergency-notice').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(notice409, /Stop is still requested — not confirmed\. 1 in-flight prompt run\(s\) have not acknowledged cancellation/);
    const after409 = (await listStops(false)).stops.find((s) => s.stopId === stopA);
    assert.equal(after409.status, 'requested', 'after a real 409 the stop is still requested');
    assert.equal(after409.pending.length, 1);
    const cardAfter409 = (await page.locator(`[data-emergency-stop-card="${stopA}"]`).innerText()).replace(/\s+/g, ' ');
    assert.match(cardAfter409, /requested — awaiting confirmation/);
    const badgeAfter409 = (await page.locator(`[data-emergency-stop-card="${stopA}"] .emergency-stop-head .badge`).first().innerText()).trim();
    assert.equal(badgeAfter409, 'requested — awaiting confirmation', 'after a real 409 the badge is still requested, not confirmed');
    const confirm409Response = errorsA.emergencyResponses.find((r) => r.method === 'POST' && r.pathname === `/api/v1/emergency/stops/${stopA}/confirm`);
    assert.equal(confirm409Response?.status, 409, 'the confirm response really was HTTP 409');
    evidence.checks.confirmWhilePending = { httpStatus: confirm409Response?.status, notice: notice409, apiStatusAfter: after409.status, pending: after409.pending.map((p) => p.id) };

    // --- Acknowledge runtime cancel: explicit screen, checkbox required.
    const ackOpens = () => errorsA.emergencyRequests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/acknowledge')).length;
    await page.locator(`[data-emergency-action="ack-open"][data-emergency-stop="${stopA}"]`).click();
    await page.waitForFunction(() => /Acknowledge runtime cancellation/.test(document.querySelector('#v3-modal-title')?.innerText || ''), null, { timeout: 5000 });
    const ackScreenText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(ackScreenText, /Runtime acknowledgement only — not a cancel button/);
    assert.match(ackScreenText, /The execution host observed the cancel flag for the pending work\./);
    assert.ok(ackScreenText.includes(runA), 'ack screen lists the pending prompt run id');
    assert.equal(await page.locator('#emergency-action-agree').isChecked(), false, 'ack checkbox starts unticked');
    assert.equal(ackOpens(), 0);
    await page.locator('#emergency-action-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('tick the confirmation checkbox first'), null, { timeout: 5000 });
    assert.equal(ackOpens(), 0, 'unticked acknowledgement sent no POST');
    assert.equal((await listStops(false)).stops.find((s) => s.stopId === stopA).status, 'requested');
    // Tick the explicit checkbox, then acknowledge for real.
    await page.locator('#emergency-action-agree').check();
    await page.locator('#emergency-action-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('acknowledged by the runtime — stop is now confirmed'), null, { timeout: 10000 });
    const noticeAck = (await page.locator('.emergency-notice').innerText()).replace(/\s+/g, ' ').trim();
    assert.equal(ackOpens(), 1, 'ticked acknowledgement sent exactly one real POST');
    const ackRequest = errorsA.emergencyRequests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/acknowledge')).at(-1);
    assert.equal(ackRequest.pathname, `/api/v1/emergency/stops/${stopA}/acknowledge`);
    assert.deepEqual(ackRequest.body, { ack: true });
    const afterAckStop = (await listStops(false)).stops.find((s) => s.stopId === stopA);
    assert.equal(afterAckStop.status, 'confirmed', 'the API reports confirmed after the runtime acknowledgement');
    assert.deepEqual(afterAckStop.pending, []);
    assert.ok(afterAckStop.confirmedAt, 'confirmedAt is set by the runtime');
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-emergency-stop-card="${id}"]`);
      return Boolean(card && /\bconfirmed\b/.test(card.innerText));
    }, stopA, { timeout: 5000 });
    const confirmedCardText = (await page.locator(`[data-emergency-stop-card="${stopA}"]`).innerText()).replace(/\s+/g, ' ');
    assert.match(confirmedCardText, /\bconfirmed\b/);
    assert.doesNotMatch(confirmedCardText, /requested — awaiting confirmation/);
    const bannerConfirmed = await page.evaluate(() => ({ hidden: document.querySelector('#v3-emergency-banner')?.hidden, text: (document.querySelector('#v3-emergency-banner')?.innerText || '').replace(/\s+/g, ' ').trim() }));
    assert.equal(bannerConfirmed.hidden, false);
    assert.match(bannerConfirmed.text, /confirmed/);
    evidence.checks.acknowledge = { screenText: ackScreenText.slice(0, 400), untickedPosts: 0, postsAfterTick: 1, requestBody: ackRequest.body, notice: noticeAck, apiStatus: afterAckStop.status, confirmedAt: afterAckStop.confirmedAt };
    evidence.checks.confirmed = { cardText: confirmedCardText, banner: bannerConfirmed };
    await page.locator(`[data-emergency-stop-card="${stopA}"]`).scrollIntoViewIfNeeded();
    await shot(page, 'v64-emergency-e2e-confirmed.png');

    // The test now completes the observed cancel → the real scheduler finalizes the prompt.
    workerControl.completeCancel(runA);
    await waitFor(async () => (await getPrompt(runA, projectId)).status === 'cancelled', { timeout: 15000, interval: 50, label: 'scheduler finalizes the cancelled prompt after the acknowledged stop' });

    // --- Resume… : agreement checkbox required; real POST when ticked.
    const resumePosts = () => errorsA.emergencyRequests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/resume')).length;
    await page.locator(`[data-emergency-action="resume-open"][data-emergency-stop="${stopA}"]`).click();
    await page.waitForFunction(() => /Resume emergency stop/.test(document.querySelector('#v3-modal-title')?.innerText || ''), null, { timeout: 5000 });
    const resumeScreenText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(resumeScreenText, /Resume does not undo the stop/);
    assert.match(resumeScreenText, /I understand resume only lifts the freeze and does not reverse irreversible effects or resume paused goals\./);
    assert.match(resumeScreenText, /irreversible effect\(s\) are recorded for this stop and will remain/);
    assert.equal(await page.locator('#emergency-action-agree').isChecked(), false, 'resume agreement checkbox starts unticked');
    assert.equal(resumePosts(), 0);
    await page.locator('#emergency-action-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('Confirm that you understand resume only lifts the freeze'), null, { timeout: 5000 });
    assert.equal(resumePosts(), 0, 'unticked resume sent no POST');
    assert.equal((await listStops(false)).stops.find((s) => s.stopId === stopA).status, 'confirmed', 'unticked resume leaves the stop confirmed');
    await page.locator('#emergency-action-agree').check();
    await page.locator('#emergency-action-reason').fill('V64 emergency E2E — resume after confirmed stop');
    await page.locator('#emergency-action-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('resumed — this stop\'s dispatch freeze is lifted'), null, { timeout: 10000 });
    const noticeResume = (await page.locator('.emergency-notice').innerText()).replace(/\s+/g, ' ').trim();
    assert.equal(resumePosts(), 1, 'ticked resume sent exactly one real POST');
    const resumeRequest = errorsA.emergencyRequests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/resume')).at(-1);
    assert.deepEqual(resumeRequest.body, { reason: 'V64 emergency E2E — resume after confirmed stop' });
    const afterResumeA = (await listStops(true)).stops.find((s) => s.stopId === stopA);
    assert.equal(afterResumeA.status, 'resumed');
    assert.ok(afterResumeA.resumedAt);
    assert.ok(afterResumeA.goalsRequiringResume.includes(goalId), 'the paused goal still needs an explicit Goal resume');
    assert.equal(goalState(goalId).state, 'paused', 'emergency resume does not resume the paused goal');
    assert.ok(afterResumeA.irreversibleEffects.length >= 1, 'irreversible effects remain reported after resume');
    const dispatchAfterResumeA = runtime.emergencyControl.checkDispatch({ promptRunId: runA });
    assert.equal(dispatchAfterResumeA.allowed, true, 'the task freeze is lifted after resume');
    assert.equal(await page.locator('#v3-emergency-banner').isVisible(), false, 'the banner hides once no requested/confirmed stop remains');
    assert.match(noticeResume, /paused goal\(s\) still need an explicit Goal resume/);

    // Resumed history is opt-in and shows the resumed badge + remaining effects.
    await page.locator('[data-emergency-action="toggle-history"]').click();
    await page.waitForFunction(() => /Show active only/.test(document.querySelector('[data-emergency-action="toggle-history"]')?.innerText || ''), null, { timeout: 10000 });
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-emergency-stop-card="${id}"]`);
      return Boolean(card && /\bresumed\b/.test(card.innerText));
    }, stopA, { timeout: 10000 });
    const historyCard = page.locator(`#v3-modal-box section[aria-labelledby="emergency-active-heading"] [data-emergency-stop-card="${stopA}"]`);
    const resumedCardText = (await historyCard.innerText()).replace(/\s+/g, ' ');
    assert.match(resumedCardText, /\bresumed\b/);
    assert.match(resumedCardText, /Irreversible effects \(\d+\) — these are not undone by resume/);
    await historyCard.scrollIntoViewIfNeeded();
    await shot(page, 'v64-emergency-e2e-resumed.png');
    evidence.checks.resumed = { notice: noticeResume, requestBody: resumeRequest.body, apiStatus: afterResumeA.status, goalsRequiringResume: afterResumeA.goalsRequiringResume, goalState: goalState(goalId).state, irreversibleCount: afterResumeA.irreversibleEffects.length, bannerHidden: true, dispatchAllowed: dispatchAfterResumeA.allowed, cardText: resumedCardText };

    await page.locator('[data-emergency-action="toggle-history"]').click();
    await page.waitForFunction(() => /Show resumed history/.test(document.querySelector('[data-emergency-action="toggle-history"]')?.innerText || ''), null, { timeout: 10000 });
    await page.locator('[data-emergency-action="close"]').click();
    await page.waitForFunction(() => document.querySelector('#v3-modal')?.hidden === true);

    // =====================================================================
    // B. pause_workspace on a running goal-attached prompt + two queued
    //    prompts — freeze preserves queued work, claim blocked (bounded idle
    //    window), confirm, irreversible details / audit / effects report UI,
    //    resume, explicit goal resume lets the queue drain again.
    // =====================================================================
    const pauseProjectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'V64 Emergency E2E pause project' });
    assert.equal(pauseProjectRes.status, 201, JSON.stringify(pauseProjectRes.body));
    const pauseProjectId = pauseProjectRes.body.project.id;
    const pauseGoalRes = await api('POST', '/api/v1/goals', {
      projectId: pauseProjectId, title: 'V64 emergency goal — pause workspace',
      objective: 'Prove pause_workspace freezes queued claim until explicit resumes',
      acceptanceCriteria: [{ text: 'Pause workspace flow verified' }], priority: 'normal',
    });
    assert.equal(pauseGoalRes.status, 201, JSON.stringify(pauseGoalRes.body));
    const pauseGoalId = pauseGoalRes.body.goal.id;
    const pauseGoalAct = await api('POST', `/api/v1/goals/${encodeURIComponent(pauseGoalId)}/activate`, {});
    assert.equal(pauseGoalAct.status, 200, JSON.stringify(pauseGoalAct.body));

    const P2_TEXT = 'P2 — running placeholder prompt for pause_workspace.';
    const p2Res = await api('POST', '/api/v1/prompts', { projectId: pauseProjectId, promptText: P2_TEXT, title: 'P2 — running before workspace pause', goalId: pauseGoalId });
    assert.equal(p2Res.status, 201, JSON.stringify(p2Res.body));
    const p2 = p2Res.body.id;
    await waitFor(() => workerControl.started.includes(p2), { timeout: 15000, label: 'scheduler claims P2 (running) for the workspace-pause scenario' });
    // Same project lane is occupied by P2 → these two prompts stay queued.
    const q1Res = await api('POST', '/api/v1/prompts', { projectId: pauseProjectId, promptText: 'Q1 — queued with the attached goal; must survive pause_workspace as queued.', title: 'Q1 — queued with goal', goalId: pauseGoalId });
    assert.equal(q1Res.status, 201, JSON.stringify(q1Res.body));
    const q2Res = await api('POST', '/api/v1/prompts', { projectId: pauseProjectId, promptText: 'Q2 — queued plain prompt; must stay queued while the workspace is frozen.', title: 'Q2 — queued plain prompt' });
    assert.equal(q2Res.status, 201, JSON.stringify(q2Res.body));
    const q1 = q1Res.body.id, q2 = q2Res.body.id;
    assert.equal((await getPrompt(q1, pauseProjectId)).status, 'queued', 'Q1 is queued behind the held P2 run');
    assert.equal((await getPrompt(q2, pauseProjectId)).status, 'queued', 'Q2 is queued behind the held P2 run');
    evidence.fixture.pause = { projectId: pauseProjectId, goalId: pauseGoalId, p2, q1, q2 };

    await openEmergency(page, errorsA, () => page.locator('#v3-emergency-open').click());
    await page.selectOption('#emergency-control', 'pause_workspace');
    await page.waitForFunction(() => document.querySelector('#emergency-scope-type')?.value === 'workspace');
    await page.locator('#emergency-scope-id').fill(ws);
    const REASON_2 = 'V64 emergency E2E — pause the workspace, keep queued prompts';
    await page.locator('#emergency-reason').fill(REASON_2);
    await page.locator('#emergency-review').click();
    await page.waitForSelector('#emergency-request-confirm', { timeout: 10000 });
    const pauseReviewText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(pauseReviewText, /Pause Workspace/);
    assert.ok(pauseReviewText.includes(`Workspace ${ws}`));
    assert.ok(pauseReviewText.includes(REASON_2), `pause review did not echo the reason: ${pauseReviewText}`);
    assert.match(pauseReviewText, /This is real\. Some effects cannot be reversed\./);
    await page.locator('#emergency-request-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('requested — NOT confirmed yet'), null, { timeout: 15000 });
    const pauseRequestedStop = (await listStops(false)).stops.find((s) => s.control === 'pause_workspace' && s.status === 'requested');
    assert.ok(pauseRequestedStop, 'pause_workspace is requested with the running prompt pending');
    const stopB = pauseRequestedStop.stopId;
    evidence.fixture.stopB = stopB;
    assert.deepEqual(pauseRequestedStop.scope, { type: 'workspace', id: ws });
    assert.deepEqual(pauseRequestedStop.pending.map((p) => p.id), [p2]);
    assert.ok(pauseRequestedStop.effects.some((fx) => fx.kind === 'prompt_run' && fx.id === p2 && fx.effect === 'cancel_requested'));
    assert.ok(pauseRequestedStop.effects.some((fx) => fx.kind === 'prompt_run' && fx.id === q1 && fx.effect === 'queued_preserved'), 'Q1 is queued_preserved, not cancelled');
    assert.ok(pauseRequestedStop.effects.some((fx) => fx.kind === 'prompt_run' && fx.id === q2 && fx.effect === 'queued_preserved'), 'Q2 is queued_preserved, not cancelled');
    assert.ok(pauseRequestedStop.effects.some((fx) => fx.kind === 'goal' && fx.id === pauseGoalId && fx.effect === 'paused'), 'the pause goal is paused');
    assert.equal((await getPrompt(q1, pauseProjectId)).status, 'queued', 'Q1 is still queued after the pause request');
    assert.equal((await getPrompt(q2, pauseProjectId)).status, 'queued', 'Q2 is still queued after the pause request');
    assert.equal(goalState(pauseGoalId).state, 'paused');
    const dispatchPaused = runtime.emergencyControl.checkDispatch({ workspaceId: ws });
    assert.equal(dispatchPaused.allowed, false, 'the workspace freeze blocks dispatch');
    assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: q1 }).allowed, false);
    assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: q2 }).allowed, false);

    // The gate observes the real flag; the test then completes that cancel and
    // the real scheduler finalizes P2.
    await waitFor(() => workerControl.observedCancel.includes(p2), { timeout: 5000, label: 'gate worker observed cancel_requested for P2' });
    workerControl.completeCancel(p2);
    await waitFor(async () => (await getPrompt(p2, pauseProjectId)).status === 'cancelled', { timeout: 15000, interval: 50, label: 'scheduler finalizes P2 as cancelled for pause_workspace' });

    // Confirm stop now that no in-flight target remains → real 200 confirmed.
    await page.locator(`[data-emergency-action="confirm"][data-emergency-stop="${stopB}"]`).click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('confirmed — the runtime reports no pending in-flight target'), null, { timeout: 10000 });
    const noticePauseConfirmed = (await page.locator('.emergency-notice').innerText()).replace(/\s+/g, ' ').trim();
    const pauseConfirmed = (await listStops(false)).stops.find((s) => s.stopId === stopB);
    assert.equal(pauseConfirmed.status, 'confirmed');
    assert.deepEqual(pauseConfirmed.pending, []);

    // Bounded idle window: lane free, scheduler pollMs 20, queued prompts exist,
    // workspace freeze active. Real ticks try to claim and fail the DB trigger.
    const tickFailedCount = () => runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'scheduler.tick_failed'").get().c;
    const startedBeforeIdle = workerControl.started.length;
    const tickBefore = tickFailedCount();
    await sleep(700);
    const tickAfter = tickFailedCount();
    assert.equal(workerControl.started.length, startedBeforeIdle, 'no new worker started during the 700 ms frozen idle window');
    assert.ok(tickAfter > tickBefore, `the real scheduler tried to claim and its ticks failed while frozen (${tickBefore} → ${tickAfter} scheduler.tick_failed rows)`);
    assert.equal((await getPrompt(q1, pauseProjectId)).status, 'queued', 'Q1 stays queued during the frozen idle window');
    assert.equal((await getPrompt(q2, pauseProjectId)).status, 'queued', 'Q2 stays queued during the frozen idle window');
    assert.ok(!workerControl.started.includes(q1) && !workerControl.started.includes(q2), 'the frozen claim never reached the worker');
    assert.equal(runtime.emergencyControl.checkDispatch({ promptRunId: q1 }).allowed, false);
    evidence.checks.workspacePause = {
      stopId: stopB, requestedPending: [p2], confirmedStatus: pauseConfirmed.status, notice: noticePauseConfirmed,
      queuedPreserved: [q1, q2], queueRowsAfterRequest: { q1, q2 },
      frozenIdleWindowMs: 700, schedulerPollMs: 20, tickFailedBefore: tickBefore, tickFailedAfter: tickAfter,
      startedBefore: startedBeforeIdle, startedAfter: workerControl.started.length,
      workerStarted: [...workerControl.started],
      goalState: goalState(pauseGoalId).state,
      dispatchAllowed: dispatchPaused.allowed,
    };

    // --- Irreversible-effects <details> in the stop card.
    const details = page.locator(`[data-emergency-stop-card="${stopB}"] details.emergency-details`);
    assert.equal(await details.count(), 1, 'the stop card has an irreversible-effects disclosure');
    assert.match((await details.locator('summary').innerText()).replace(/\s+/g, ' '), /Irreversible effects \(\d+\) — these are not undone by resume/);
    assert.equal(await details.getAttribute('open'), null, 'the disclosure starts collapsed');
    await details.locator('summary').click();
    await page.waitForFunction((id) => Boolean(document.querySelector(`[data-emergency-stop-card="${id}"] details.emergency-details[open]`)), stopB, { timeout: 5000 });
    const detailsText = (await details.innerText()).replace(/\s+/g, ' ').trim();
    assert.match(detailsText, /not undone by resume/i);
    assert.ok(detailsText.includes(p2), 'the expanded irreversible effects list names the cancelled running prompt');
    assert.ok(pauseConfirmed.irreversibleEffects.some((fx) => fx.id === p2), 'API reports the prompt effect as irreversible');

    // --- Audit trail in the UI, compared with the real API audit.
    await page.locator(`[data-emergency-action="audit"][data-emergency-stop="${stopB}"]`).click();
    await page.waitForSelector('#emergency-audit-heading', { timeout: 10000 });
    await page.waitForSelector('#v3-modal-box ol.emergency-event-list li', { timeout: 10000 });
    const auditApi = await api('GET', `/api/v1/emergency/stops/${stopB}/audit`);
    assert.equal(auditApi.status, 200, JSON.stringify(auditApi.body));
    const auditEvents = auditApi.body.events;
    assert.ok(auditEvents.some((ev) => ev.event === 'requested'));
    assert.ok(auditEvents.some((ev) => ev.event === 'confirmed'));
    const auditUi = await page.evaluate(() => ({
      heading: document.querySelector('#emergency-audit-heading')?.textContent || '',
      items: [...document.querySelectorAll('#v3-modal-box .emergency-section ol.emergency-event-list li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()),
      intro: (document.querySelector('#v3-modal-box .emergency-section[aria-labelledby="emergency-audit-heading"] p')?.textContent || '').trim(),
      mirrorNote: (document.querySelector('#v3-modal-box .emergency-section[aria-labelledby="emergency-audit-heading"]')?.innerText || '').includes('emergency.*'),
    }));
    assert.ok(auditUi.heading.includes(stopB));
    assert.equal(auditUi.items.length, auditEvents.length, 'UI audit list length equals the API audit event count');
    assert.equal(auditUi.mirrorNote, true, 'audit panel explains the emergency.* audit mirror');
    assert.ok(auditUi.items.some((line) => /\brequested\b/.test(line)));
    assert.ok(auditUi.items.some((line) => /\bconfirmed\b/.test(line)));
    const auditMirror = runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action LIKE 'emergency.%' AND json_extract(payload_json, '$.stopId') = ?").get(stopB).c;
    assert.ok(auditMirror >= 2, 'the real canonical audit log received emergency.* mirror rows');
    evidence.checks.audit = { stopId: stopB, apiEventCount: auditEvents.length, apiEvents: auditEvents.map((ev) => ev.event), uiItemCount: auditUi.items.length, uiItems: auditUi.items, mirrorNote: auditUi.mirrorNote, canonicalMirrorRows: auditMirror };

    // --- Aggregate effects report in the UI.
    await page.locator(`[data-emergency-action="effects"][data-emergency-stop="${stopB}"]`).click();
    await page.waitForSelector('#emergency-effects-heading', { timeout: 10000 });
    await page.waitForFunction(() => /Aggregate irreversible effects across visible stops/.test(document.querySelector('#v3-modal-box')?.innerText || ''), null, { timeout: 10000 });
    const effectsApi = await api('GET', '/api/v1/emergency/effects?includeResumed=true&limit=100');
    assert.equal(effectsApi.status, 200);
    const effectsUi = await page.evaluate(() => {
      const section = document.querySelector('#emergency-effects-heading')?.closest('section');
      return { text: (section?.innerText || '').replace(/\s+/g, ' ').trim(), items: [...(section?.querySelectorAll('.emergency-effect-list li') ?? [])].map((li) => li.textContent.replace(/\s+/g, ' ').trim()) };
    });
    assert.match(effectsUi.text, /Aggregate irreversible effects across visible stops \(includeResumed=true\)/);
    assert.ok(effectsUi.text.includes(`${effectsApi.body.stopCount} stop(s)`), `effects report stop count ${effectsApi.body.stopCount}: ${effectsUi.text.slice(0, 200)}`);
    assert.ok(effectsUi.text.includes(`${effectsApi.body.irreversibleCount} irreversible effect(s)`), 'effects report irreversible count matches the API');
    assert.ok(effectsUi.text.includes('Resume does not undo these.'));
    assert.ok(effectsApi.body.irreversibleCount > 0 && effectsUi.items.length > 0, 'effects report lists real irreversible effects');
    evidence.checks.effectsReport = { apiStopCount: effectsApi.body.stopCount, apiIrreversibleCount: effectsApi.body.irreversibleCount, apiCheckpointsPreserved: effectsApi.body.checkpoints?.preserved, uiItems: effectsUi.items.length, uiText: effectsUi.text.slice(0, 320) };

    // --- Resume workspace pause + checkbox gate; goal needs its own resume.
    const resumeContinuePosts = () => errorsA.emergencyRequests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/resume')).length;
    const resumesBefore = resumeContinuePosts();
    await page.locator(`[data-emergency-action="resume-open"][data-emergency-stop="${stopB}"]`).click();
    await page.waitForFunction(() => /Resume emergency stop/.test(document.querySelector('#v3-modal-title')?.innerText || ''), null, { timeout: 5000 });
    const pauseResumeScreen = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(pauseResumeScreen, /Resume does not undo the stop/);
    assert.match(pauseResumeScreen, /1 irreversible effect\(s\) are recorded for this stop and will remain/);
    assert.match(pauseResumeScreen, /paused goals are not restored/);
    await page.locator('#emergency-action-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('Confirm that you understand resume only lifts the freeze'), null, { timeout: 5000 });
    assert.equal(resumeContinuePosts(), resumesBefore, 'unticked workspace resume sent no POST');
    await page.locator('#emergency-action-agree').check();
    await page.locator('#emergency-action-confirm').click();
    await page.waitForFunction(() => (document.querySelector('.emergency-notice')?.innerText || '').includes('resumed — this stop\'s dispatch freeze is lifted'), null, { timeout: 10000 });
    const pauseAfterResume = (await listStops(true)).stops.find((s) => s.stopId === stopB);
    assert.equal(pauseAfterResume.status, 'resumed');
    assert.ok(pauseAfterResume.goalsRequiringResume.includes(pauseGoalId));
    assert.equal(goalState(pauseGoalId).state, 'paused');
    assert.equal(runtime.emergencyControl.checkDispatch({ workspaceId: ws }).allowed, true, 'workspace freeze is lifted after resume');
    assert.equal(await page.locator('#v3-emergency-banner').isVisible(), false);
    evidence.checks.workspaceResume = { status: pauseAfterResume.status, goalState: goalState(pauseGoalId).state, goalsRequiringResume: pauseAfterResume.goalsRequiringResume, dispatchAllowedAfter: true };

    // Explicit Goal resume (real GoalService, not the emergency control) lets the
    // preserved queued work be claimed again — proving resume only lifts the freeze.
    const goalResume = await api('POST', `/api/v1/goals/${encodeURIComponent(pauseGoalId)}/resume`, {});
    assert.equal(goalResume.status, 200, `goal resume after emergency pause: ${JSON.stringify(goalResume.body)}`);
    await waitFor(() => workerControl.started.includes(q1) || workerControl.started.includes(q2), { timeout: 10000, label: 'queued prompt is claimed after explicit goal resume and freeze lift' });
    evidence.checks.queueClaimsAfterGoalResume = { goalState: (await api('GET', `/api/v1/goals/${encodeURIComponent(pauseGoalId)}`)).body.goal.state, started: [...workerControl.started], q1Status: (await getPrompt(q1, pauseProjectId)).status, q2Status: (await getPrompt(q2, pauseProjectId)).status };

    // --- desktop console accounting: 0 page errors; the one real 409 response
    //     may produce one standard Chromium resource console entry.
    const expected409Url = `${base}/api/v1/emergency/stops/${stopA}/confirm`;
    assert.equal(errorsA.pageErrors.length, 0, `desktop page errors: ${errorsA.pageErrors.join(' | ')}`);
    assert.equal(errorsA.requestFailures.length, 0, `desktop request failures: ${errorsA.requestFailures.join(' | ')}`);
    const unexpectedServerErrors = errorsA.serverErrors.filter((line) => line !== `409 POST /api/v1/emergency/stops/${stopA}/confirm`);
    assert.deepEqual(unexpectedServerErrors, [], `unexpected HTTP >=400 responses: ${unexpectedServerErrors.join(' | ')}`);
    const unexpectedConsoleErrors = errorsA.consoleErrors.filter((line) => !/status of 409/.test(line));
    assert.deepEqual(unexpectedConsoleErrors, [], `unexpected desktop console errors: ${unexpectedConsoleErrors.join(' | ')}`);
    assert.ok(errorsA.consoleErrors.length <= 1, `at most the one expected 409 console entry: ${errorsA.consoleErrors.join(' | ')}`);
    evidence.checks.desktopConsole = { pageErrors: errorsA.pageErrors.length, consoleErrors: [...errorsA.consoleErrors], serverErrors: [...errorsA.serverErrors], requestFailures: errorsA.requestFailures.length, expected409ConfirmUrl: expected409Url, httpResponses: [...errorsA.emergencyResponses] };
    await contextA.close();

    // =====================================================================
    // C. Mobile 390×844 — topbar trigger (icon-only), panel, all seven
    //    controls/scopes, no horizontal overflow, 0 page errors.
    // =====================================================================
    const contextC = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' });
    const pageC = await contextC.newPage();
    const errorsC = track(pageC);
    await pageC.goto(chatUrl(projectId), { waitUntil: 'domcontentloaded' });
    await waitBoot(pageC, errorsC);

    const mobileTrigger = await pageC.evaluate(() => {
      const btn = document.querySelector('#v3-emergency-open');
      const r = btn?.getBoundingClientRect();
      const label = btn?.querySelector('.emergency-trigger-label');
      const labelStyle = label ? getComputedStyle(label) : null;
      return {
        exists: Boolean(btn), visible: Boolean(r && r.width > 0 && r.height > 0),
        inTopbar: Boolean(document.querySelector('#v3-header .topbar-controls #v3-emergency-open')),
        width: r ? Math.round(r.width) : 0, height: r ? Math.round(r.height) : 0,
        labelDisplay: labelStyle ? labelStyle.display : null,
        ariaLabel: btn?.getAttribute('aria-label') || null,
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    assert.equal(mobileTrigger.exists, true);
    assert.equal(mobileTrigger.visible, true, 'topbar emergency trigger visible at 390px');
    assert.equal(mobileTrigger.inTopbar, true);
    assert.ok(mobileTrigger.width >= 32 && mobileTrigger.height >= 32, `mobile trigger has a ≥32px hit box: ${JSON.stringify(mobileTrigger)}`);
    assert.equal(mobileTrigger.labelDisplay, 'none', 'text label is hidden at ≤620px; the aria-label stays');
    assert.equal(mobileTrigger.ariaLabel, 'Open emergency controls');
    assert.ok(mobileTrigger.scrollWidth <= mobileTrigger.innerWidth, 'no horizontal overflow before opening at 390px');

    await openEmergency(pageC, errorsC, () => pageC.locator('#v3-emergency-open').click());
    assert.match(await pageC.locator('#v3-modal-title').innerText(), /Emergency controls/);
    const mobileControls = await pageC.locator('#emergency-control option').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(mobileControls, ['Choose a control…', ...CONTROL_IDS.map((id) => EMERGENCY_CONTROL_LABELS[id])], 'all 7 control labels on mobile');
    const mobileMatrix = [];
    for (const control of CONTROL_IDS) {
      const expectedScopes = [...EMERGENCY_CONTROL_SCOPES[control]];
      await pageC.selectOption('#emergency-control', control);
      await pageC.waitForFunction((wanted) => {
        const el = document.querySelector('#emergency-scope-type');
        return JSON.stringify([...(el?.options ?? [])].map((o) => o.value)) === JSON.stringify(wanted);
      }, expectedScopes, { timeout: 5000 });
      const row = await pageC.evaluate(() => {
        const box = document.querySelector('#v3-modal-box');
        const sel = document.querySelector('#emergency-scope-type');
        return { scopeTexts: sel ? [...sel.options].map((o) => o.textContent.trim()) : [], summary: box?.querySelector('.emergency-section .callout:not(.callout-warning)')?.innerText.replace(/\s+/g, ' ').trim() || '' };
      });
      assert.deepEqual(row.scopeTexts, expectedScopes.map((scope) => SCOPE_LABELS[scope]), `mobile ${control} scope labels`);
      assert.match(row.summary, /What this control does — scope:/, `mobile ${control} summary visible`);
      assert.ok(row.summary.includes('Allowed scopes:'), `mobile ${control} allowed scopes visible`);
      mobileMatrix.push({ control, label: EMERGENCY_CONTROL_LABELS[control], scopes: expectedScopes, scopeLabels: row.scopeTexts });
    }
    await pageC.selectOption('#emergency-control', 'stop_current_task');
    await pageC.waitForFunction(() => document.querySelector('#emergency-scope-type')?.value === 'task');
    const mobileLayout = await pageC.evaluate(() => {
      const box = document.querySelector('#v3-modal-box');
      const r = box?.getBoundingClientRect();
      return { innerWidth: window.innerWidth, docScrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, boxWidth: r ? Math.round(r.width) : 0, boxLeft: r ? Math.round(r.left) : -1, boxRight: r ? Math.round(r.right) : -1, boxScrollWidth: box?.scrollWidth ?? 0, boxClientWidth: box?.clientWidth ?? 0 };
    });
    assert.ok(mobileLayout.docScrollWidth <= mobileLayout.innerWidth, `no horizontal document overflow with the panel open: ${JSON.stringify(mobileLayout)}`);
    assert.ok(mobileLayout.boxScrollWidth <= mobileLayout.boxClientWidth + 1, `modal content does not overflow horizontally: ${JSON.stringify(mobileLayout)}`);
    assert.ok(mobileLayout.boxLeft >= 0 && mobileLayout.boxRight <= mobileLayout.innerWidth, `modal box stays inside the 390px viewport: ${JSON.stringify(mobileLayout)}`);
    await pageC.locator('#v3-modal-box').evaluate((el) => { el.scrollTop = 0; });
    await shot(pageC, 'v64-emergency-e2e-mobile-390.png');

    assert.equal(errorsC.pageErrors.length, 0, `mobile page errors: ${errorsC.pageErrors.join(' | ')}`);
    assert.deepEqual(errorsC.serverErrors, [], `mobile HTTP >=400: ${errorsC.serverErrors.join(' | ')}`);
    assert.deepEqual(errorsC.consoleErrors, [], `mobile console errors: ${errorsC.consoleErrors.join(' | ')}`);
    assert.deepEqual(errorsC.requestFailures, [], `mobile request failures: ${errorsC.requestFailures.join(' | ')}`);
    evidence.checks.mobile390 = { trigger: mobileTrigger, labels: mobileControls.slice(1), matrix: mobileMatrix, layout: mobileLayout, pageErrors: 0, consoleErrors: 0, serverErrors: 0 };
    await contextC.close();

    // Final global accounting + evidence.
    ui.pageErrors.push(...errorsA.pageErrors, ...errorsC.pageErrors);
    ui.consoleErrors.push(...errorsA.consoleErrors, ...errorsC.consoleErrors);
    ui.serverErrors.push(...errorsA.serverErrors, ...errorsC.serverErrors);
    ui.requestFailures.push(...errorsA.requestFailures, ...errorsC.requestFailures);
    ui.emergencyRequests.push(...errorsA.emergencyRequests, ...errorsC.emergencyRequests);
    ui.emergencyResponses.push(...errorsA.emergencyResponses, ...errorsC.emergencyResponses);

    evidence.checks.zeroPageErrors = ui.pageErrors.length === 0;
    evidence.checks.emergencyRequests = ui.emergencyRequests.map((r) => ({ method: r.method, path: `${r.pathname}${r.search}`, ...(r.body && typeof r.body === 'object' ? { body: r.body } : {}) }));
    evidence.checks.emergencyResponses = ui.emergencyResponses;
    evidence.console = { pageErrors: [...ui.pageErrors], consoleErrors: [...ui.consoleErrors], expectedConsoleEntries: ui.consoleErrors.filter((line) => /status of 409/.test(line)), serverErrors: [...ui.serverErrors], requestFailures: [...ui.requestFailures] };
    evidence.screenshots = [...ui.screenshots];
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;

    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);

    t.diagnostic(`V64 emergency E2E ok — browser ${browser.version()}; stops ${stopA} (stop_current_task requested→confirmed→resumed) + ${stopB} (pause_workspace confirmed→resumed); queue froze for 700ms with ${tickAfter - tickBefore} scheduler.tick_failed ticks; screenshots ${ui.screenshots.length}`);
  } finally {
    try { workerControl.releaseAll(); } catch { /* best effort */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
