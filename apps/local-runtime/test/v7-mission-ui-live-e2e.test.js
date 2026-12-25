// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V7 Mission Control / Morning Report / Night Shift — opt-in live Chromium E2E
// against an isolated temp runtime, its REAL owner-only w223 routes and the
// gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_MISSION_UI_E2E=1 \
//   SHALL_V7_MISSION_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_MISSION_UI_E2E_EVIDENCE=reports/evidence/v7-mission-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-mission-ui-live-e2e.test.js
//
// The proof uses the real /v3 shell, signed-in owner auth, temp in-memory
// SQLite, a fresh temp data dir and a dynamic loopback port. Goals, evidence,
// approvals, goal usage, a running prompt row and an emergency stop are seeded
// through the real runtime services/routes; Mission Control, morning report
// and Night Shift preview/start/decide/tick/stop all run through real routes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_MISSION_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_MISSION_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_MISSION_UI_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live V7 Mission Control E2E: set SHALL_V7_MISSION_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w227mission.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w227-mission-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Mission Control Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w227-mission-owner', email: 'w227-mission-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w227-owner.png',
});

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w227-mission-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w227-mission-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w227-mission-live-verified-identity' },
  });
}

async function apiFetch(page, path, method = 'GET', body = null) {
  return page.evaluate(async ({ path, method, body }) => {
    const init = { method, headers: {} };
    if (body !== null) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    let json = null;
    try { json = await res.json(); } catch { /* non-json */ }
    return { status: res.status, body: json };
  }, { path, method, body });
}

function utcHHMM(ms) {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

test('V7 Mission Control live E2E — real Chromium + temp runtime + loopback IdP + real w223 routes', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w227-mission-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-mission-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    seams: {
      v7Now: 'injected clock — the E2E computes the local window around this instant',
      v7NightShiftHostReadiness: 'deterministic host readiness observation (awake/power/disk/runtime all ok, checkedAt = injected clock)',
      v7HostResourceFacts: 'deterministic host facts so the pre-existing w220 V7 Controls card loads cleanly',
      v7HardwareJobs: 'one queued fixture job seam',
      v7HardwareLoadedModels: 'no loaded models seam',
      v7MissionTimezone: 'UTC',
    },
    checks: {}, screenshots: [], dialogs: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'Temp in-memory SQLite + a fresh temp data dir + loopback test IdP; goals/evidence/approvals/prompt/emergency-stop are synthetic seeded rows. No real owner data, paid provider, external tool, process kill, notification delivery or dispatch happens.',
      'Night Shift preview/start/decide/tick/stop use real routes; there is no dispatch endpoint and none is called. Restart reconcile/resume are exercised in the VM suite against the same route shapes; the live run does not forge an in-flight state.',
      'Only Chromium desktop 1440×900 and mobile 390×844 viewport emulation are covered; no pixel-diff baseline is asserted.',
      'Pre-existing baseline: Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in a temp runtime without an update root. Those known responses are counted and excluded from the zero-unexpected-error assertion; V7 Mission routes add none.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = ''; let projectId = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-mission-ui-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const clock = { now: Date.now() };
    const startMs = clock.now - 30 * 60 * 1000;
    const endMs = clock.now + 90 * 60 * 1000;
    const windowStartLocal = utcHHMM(startMs);
    const windowEndLocal = utcHHMM(endMs);
    evidence.checks.nightWindow = { timezone: 'UTC', startLocal: windowStartLocal, endLocal: windowEndLocal };

    const hostFacts = {
      cpuCount: 8, loadAverage1m: 1.2,
      totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
      memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
      thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
      power: { onAc: true, lowPowerMode: false }, battery: { present: false },
      host: { cpuModel: 'V7 Mission Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
    };
    const fixtureJobs = () => [{ id: 'w227-fixture-job', kind: 'build', state: 'queued' }];
    const fixtureModels = () => [];

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => hostFacts, v7HardwareJobs: fixtureJobs, v7HardwareLoadedModels: fixtureModels,
      v7HardwareProfile: 'balanced',
      v7WatchdogPolicy: { heartbeatTimeoutMs: 1000, noProgressTimeoutMs: 1000, baseBackoffMs: 20, backoffFactor: 2, maxBackoffMs: 100, maxRetriesPerRun: 2, globalRetryBudget: 4 },
      v7BudgetCurrency: 'USD', v7BudgetTimezone: 'UTC',
      v7MissionTimezone: 'UTC',
      v7NightShiftHostReadiness: () => ({
        checkedAt: new Date(clock.now).toISOString(), hostId: 'w227-live-host',
        checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
      }),
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });
    page.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('dialog', async (dialog) => {
      evidence.dialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.accept();
    });

    const shot = async (name) => {
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
      return name;
    };
    const scrollToTopOf = async (selector) => {
      await page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
        window.scrollTo(0, 0);
      }, selector);
      await sleep(120);
    };

    // ------------------------------------------------------------------
    // 1. Sign in through the real auth landing → gated loopback IdP.
    // ------------------------------------------------------------------
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);
    ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.ok(ws, 'signed-in route carries the owner workspace');
    const authStatus = await apiFetch(page, '/api/v1/auth/status');
    assert.equal(authStatus.body.configured, true);
    assert.equal(authStatus.body.signedIn, true);
    evidence.checks.signIn = { signedIn: true, workspaceIdFromRoute: ws, testMode: Boolean(authStatus.body.testMode) };

    // ------------------------------------------------------------------
    // 2. Seed real goals, evidence, approvals, goal usage, a running prompt
    //    row and an emergency stop through the real routes/services.
    // ------------------------------------------------------------------
    const projectRes = await apiFetch(page, '/api/v1/projects', 'POST', { name: 'W227 Mission Control Live Project', workspaceId: ws });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    projectId = projectRes.body.project.id;
    assert.ok(projectId);

    const goalARes = await apiFetch(page, '/api/v1/goals', 'POST', {
      projectId, title: 'Ship Mission Control UI', objective: 'An authorized owner goal with real evidence',
      priority: 'high',
      acceptanceCriteria: [
        { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
        { id: 'crit_b', text: 'Documentation updated', weight: 1 },
      ],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal(goalARes.status, 201, JSON.stringify(goalARes.body));
    const goalA = goalARes.body.goal;
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalA.id}/activate`, 'POST', {})).status, 200);
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalA.id}/transition`, 'POST', { to: 'verifying', reason: 'implementation complete; verifying' })).status, 200);
    const evARes = await apiFetch(page, `/api/v1/goals/${goalA.id}/evidence`, 'POST', {
      criterionId: 'crit_a', kind: 'test', title: 'Test log for crit_a', locator: 'evidence://w227/crit_a', summary: 'unit tests passed',
    });
    assert.equal(evARes.status, 201, JSON.stringify(evARes.body));
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalA.id}/verify`, 'POST', {
      criterionId: 'crit_a', evidenceId: evARes.body.evidence.id, verdict: 'verified', note: 'tests are green',
    })).status, 200);
    const evBRes = await apiFetch(page, `/api/v1/goals/${goalA.id}/evidence`, 'POST', {
      criterionId: 'crit_b', kind: 'manual', title: 'Documentation proof', locator: 'evidence://w227/crit_b',
    });
    assert.equal(evBRes.status, 201, JSON.stringify(evBRes.body));
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalA.id}/verify`, 'POST', {
      criterionId: 'crit_b', evidenceId: evBRes.body.evidence.id, verdict: 'rejected', note: 'documentation missing',
    })).status, 200);

    const goalBRes = await apiFetch(page, '/api/v1/goals', 'POST', {
      projectId, title: 'Archive nightly evidence', objective: 'A completed goal with real evidence and cost',
      acceptanceCriteria: [{ id: 'crit_ok', text: 'Deliverable verified', weight: 1 }],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal(goalBRes.status, 201, JSON.stringify(goalBRes.body));
    const goalB = goalBRes.body.goal;
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalB.id}/activate`, 'POST', {})).status, 200);
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalB.id}/transition`, 'POST', { to: 'verifying', reason: 'ready to verify' })).status, 200);
    const evOkRes = await apiFetch(page, `/api/v1/goals/${goalB.id}/evidence`, 'POST', {
      criterionId: 'crit_ok', kind: 'test', title: 'Acceptance test', locator: 'evidence://w227/crit_ok',
    });
    assert.equal(evOkRes.status, 201, JSON.stringify(evOkRes.body));
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalB.id}/verify`, 'POST', {
      criterionId: 'crit_ok', evidenceId: evOkRes.body.evidence.id, verdict: 'verified', note: 'all acceptance tests pass',
    })).status, 200);
    const usage = runtime.goals.recordUsage({
      goalId: goalB.id, actorId: runtime.bootstrap.owner.id, amountUsd: 12.5, note: 'w227 synthetic night run',
    });
    assert.equal(usage.duplicate, false);
    assert.equal((await apiFetch(page, `/api/v1/goals/${goalB.id}/complete`, 'POST', { note: 'verified and delivered' })).status, 200);

    // ApprovalService through the signed-in runtime's own service: the HTTP POST
    // /approvals principal mapping does not allow a criterion 'step' target, so
    // the canonical ApprovalService.request() writes the exact legacy approvals
    // inbox rows the w223 wiring reads (scope 'step' crit_a + project scope).
    const stepApprovalRes = { body: runtime.approvals.request({
      kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
      payload: { target: 'synthetic-temp-directory', environment: 'production-like' },
      requestedBy: runtime.bootstrap.owner.id, ttlMs: 3600000,
    }) };
    const projectApprovalRes = { body: runtime.approvals.request({
      kind: 'project_export', scope: 'project', scopeId: projectId, payload: { format: 'zip' },
      requestedBy: runtime.bootstrap.owner.id, ttlMs: 3600000,
    }) };
    assert.ok(stepApprovalRes.body.id && projectApprovalRes.body.id);

    const promptRes = await apiFetch(page, '/api/v1/prompts', 'POST', {
      projectId, promptText: 'W227_NIGHTLY_PROMPT_BODY_MUST_NOT_LEAK', title: 'Nightly verification run',
      goalId: goalA.id, priority: 'high',
    });
    assert.equal(promptRes.status, 201, JSON.stringify(promptRes.body));
    const promptId = promptRes.body.id;
    runtime.db.prepare(`UPDATE prompt_runs SET status = 'running', started_at = ?, heartbeat_at = ?,
      updated_at = ?, steps_json = ? WHERE id = ?`).run(
      new Date(clock.now).toISOString(), new Date(clock.now).toISOString(), new Date(clock.now).toISOString(),
      JSON.stringify([{ ts: new Date(clock.now).toISOString(), label: 'Verification started', detail: 'read-only checks' }]),
      promptId,
    );

    const stopRes = await apiFetch(page, '/api/v1/emergency/stops', 'POST', {
      control: 'pause_workspace', scope: 'workspace', scopeId: ws, reason: 'w227 live blocker fixture',
    });
    assert.equal(stopRes.status, 201, JSON.stringify(stopRes.body));

    // Seed rows were written in real time after the initial clock snapshot; move
    // the injected v7Now past them so the default 24h morning-report window
    // includes the evidence/usage just created (the Night Shift window is still open).
    clock.now = Date.now();

    const mcTruth = await apiFetch(page, '/api/v1/v7/mission-control');
    assert.equal(mcTruth.status, 200, JSON.stringify(mcTruth.body));
    const rowATruth = mcTruth.body.rows.find((row) => row.id === goalA.id);
    assert.ok(rowATruth, 'seeded goal A is in Mission Control');
    assert.equal(rowATruth.verifiedPercent, 66.67, 'real weight-based verified % from the runtime');
    assert.equal(rowATruth.needsAction, true);
    assert.match(String(rowATruth.blocker || ''), /emergency_stop:pause_workspace/, 'real emergency stop adds a blocker');
    assert.equal(mcTruth.body.rows.find((row) => row.id === goalB.id).verifiedPercent, 100);
    assert.equal(mcTruth.body.summary.verifiedPercent, 75, 'weighted summary is (2+1)/(3+1) = 75%');
    assert.ok(mcTruth.body.runtime.approvals.items.some((item) => item.id === stepApprovalRes.body.id && item.linked === true));
    assert.ok(mcTruth.body.runtime.approvals.items.some((item) => item.id === projectApprovalRes.body.id && item.linked === false));
    const reportTruth = await apiFetch(page, '/api/v1/v7/morning-report');
    assert.equal(reportTruth.status, 200);
    assert.ok(reportTruth.body.failed.some((item) => item.stepId === 'crit_b'), 'rejected criterion is in failed');
    assert.equal(reportTruth.body.cost.currencies.find((bucket) => bucket.currency === 'USD').measuredMinor, 1250, 'goal usage 12.5 USD = 1250 minor');
    assert.equal(reportTruth.body.ownerDecisions.total, 1);
    evidence.checks.seed = {
      workspaceId: ws, projectId, goalA: goalA.id, goalB: goalB.id, stepApprovalId: stepApprovalRes.body.id,
      projectApprovalId: projectApprovalRes.body.id, promptId,
      verifiedPercentGoalA: rowATruth.verifiedPercent, summaryVerifiedPercent: mcTruth.body.summary.verifiedPercent,
      usageMeasuredMinor: reportTruth.body.cost.currencies[0].measuredMinor,
      blocker: rowATruth.blocker,
    };

    // ------------------------------------------------------------------
    // 3. Open Settings, find V7 Mission Control through search + nav.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-mission', { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-v7m-row="${goalA.id}"]`, { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-v7m-runtime-approval="${stepApprovalRes.body.id}"]`, { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    await page.locator('[data-settings-nav="account"]').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-nav="account"]')?.getAttribute('aria-current') === 'true', null, { timeout: 10000 });

    const initialNav = await page.evaluate(() => ({
      legacy: document.querySelectorAll('[data-settings-nav]').length,
      v7Controls: document.querySelectorAll('[data-v7-settings-nav="v7-controls"]').length,
      v7Data: document.querySelectorAll('[data-v7-data-nav="v7-data"]').length,
      v7Mission: document.querySelectorAll('[data-v7-mission-nav="v7-mission"]').length,
      canonicalCards: document.querySelectorAll('[data-settings-section]').length,
      group: Boolean(document.querySelector('[data-v7-mission-nav-group="v7-mission"]')),
      ownerNote: document.querySelector('[data-v7m-owner-note="1"]')?.textContent || '',
    }));
    assert.equal(initialNav.legacy, 20, 'w202 20-entry sidebar intact');
    assert.equal(initialNav.v7Controls, 1, 'w220 Controls entry intact');
    assert.equal(initialNav.v7Data, 1, 'w224 Data entry intact');
    assert.equal(initialNav.v7Mission, 1, 'one additive Mission Control nav entry');
    assert.equal(initialNav.canonicalCards, 15, '15 canonical cards intact');
    assert.equal(initialNav.group, true);
    assert.match(initialNav.ownerNote, /Owner-only/);

    await page.locator('#v3-settings-search').fill('v7 mission');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-mission"]');
      const controls = document.querySelector('[data-settings-card="v7-controls"]');
      const nav = document.querySelector('[data-v7-mission-nav="v7-mission"]');
      return card && !card.hasAttribute('hidden') && controls?.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    const searchState = await page.evaluate(() => ({
      cardVisible: document.querySelector('[data-settings-card="v7-mission"]')?.hasAttribute('hidden') === false,
      navVisible: document.querySelector('[data-v7-mission-nav="v7-mission"]')?.hasAttribute('hidden') === false,
      accountHidden: document.querySelector('[data-settings-nav="account"]')?.hasAttribute('hidden') === true,
      status: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      navStatus: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
    }));
    assert.match(searchState.status, /matching settings panel/);
    assert.match(searchState.navStatus, /matching/);
    assert.equal(searchState.searchFocused, true, 'search field keeps focus');
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-mission"]')?.hasAttribute('hidden') === false && document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20, null, { timeout: 10000 });
    await page.locator('[data-v7-mission-nav="v7-mission"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-mission', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-mission-nav="v7-mission"]').getAttribute('aria-current'), 'true');
    evidence.checks.searchAndNav = { ...initialNav, search: searchState, navClickFocusedMission: true };

    // ------------------------------------------------------------------
    // 4. Rendered Mission Control rows, runtime approvals and morning report.
    // ------------------------------------------------------------------
    const rendered = await page.evaluate((ids) => {
      const row = document.querySelector(`[data-v7m-row="${ids.goalA}"]`);
      const rowB = document.querySelector(`[data-v7m-row="${ids.goalB}"]`);
      const runtimeApproval = document.querySelector(`[data-v7m-runtime-approval="${ids.stepApprovalId}"]`);
      const unlinkedApproval = document.querySelector(`[data-v7m-runtime-approval="${ids.projectApprovalId}"]`);
      const decision = document.querySelector(`[data-v7m-report-decision="${ids.stepApprovalId}"]`);
      const text = (sel, root = document) => root?.querySelector(sel)?.textContent?.trim() || '';
      return {
        rowCount: document.querySelectorAll('[data-v7m-row]').length,
        rowState: row?.getAttribute('data-v7m-row-state') || '',
        rowPercent: row?.getAttribute('data-v7m-row-percent') || '',
        rowText: row?.textContent || '',
        rowVerified: text('[data-v7m-row-verified="1"]', row),
        rowBlocker: text('[data-v7m-row-blocker="1"]', row),
        rowSpend: text('[data-v7m-row-spend="1"]', row),
        rowNext: text('[data-v7m-row-next-action="1"]', row),
        rowNeeds: text('[data-v7m-needs-action="1"]', row),
        rowAgents: text('[data-v7m-row-agents="1"]', row),
        rowBPercent: rowB?.getAttribute('data-v7m-row-percent') || '',
        summaryVerified: text('[data-v7m-summary-verified="1"]'),
        summaryText: text('[data-v7m-summary-spend="1"]'),
        runtimeApprovalAccount: text('[data-v7m-approval-account="1"]', runtimeApproval),
        runtimeApprovalOperation: text('[data-v7m-approval-operation="1"]', runtimeApproval),
        runtimeApprovalImpact: text('[data-v7m-approval-impact="1"]', runtimeApproval),
        unlinkedApprovalLinked: unlinkedApproval?.getAttribute('data-v7m-approval-linked') || '',
        unlinkedApprovalImpact: text('[data-v7m-approval-impact="1"]', unlinkedApproval),
        decisionAccount: text('[data-v7m-decision-account="1"]', decision),
        decisionOperation: text('[data-v7m-decision-operation="1"]', decision),
        decisionImpact: text('[data-v7m-decision-impact="1"]', decision),
        decisionLink: text('[data-v7m-decision-link="1"]', decision),
        finishedCount: document.querySelectorAll('[data-v7m-finished-item]').length,
        evidenceCount: document.querySelectorAll('[data-v7m-evidence-item]').length,
        failedCount: document.querySelectorAll('[data-v7m-failed-item]').length,
        skippedCount: document.querySelectorAll('[data-v7m-skipped-item]').length,
        reportCost: text('[data-v7m-report-cost-currencies="1"]') || text('[data-v7m-report-cost-summary="1"]'),
        reportDecisions: document.querySelectorAll('[data-v7m-report-decision]').length,
        ownerDecisionUrgency: document.querySelector('[data-v7m-report-decision]')?.getAttribute('data-v7m-decision-urgency') || '',
        nightStatus: document.querySelector('[data-v7m-night-status]')?.getAttribute('data-v7m-night-status') || '',
        nightForm: Boolean(document.querySelector('[data-v7m-night-form="1"]')),
        rawPromptLeak: (document.body.innerText || '').includes('W227_NIGHTLY_PROMPT_BODY_MUST_NOT_LEAK'),
      };
    }, { goalA: goalA.id, goalB: goalB.id, stepApprovalId: stepApprovalRes.body.id, projectApprovalId: projectApprovalRes.body.id });
    assert.equal(rendered.rowCount, 2, 'both authorized seeded goals rendered');
    assert.equal(rendered.rowState, 'paused', 'the real emergency pause moved the seeded goal to paused');
    assert.equal(rendered.rowPercent, '66.67', 'row displays the runtime verified %');
    assert.match(rendered.rowVerified, /66\.67%/);
    assert.match(rendered.rowVerified, /weighted 2 \/ 3/);
    assert.match(rendered.rowBlocker, /emergency_stop:pause_workspace/, 'real blocker rendered');
    assert.match(rendered.rowSpend, /none recorded/);
    assert.match(rendered.rowNext, /Owner decision: Production Publish|Owner decision/i);
    assert.equal(rendered.rowNeeds.includes('Needs action'), true);
    assert.match(rendered.rowAgents, /Nightly verification run|Verification started|agent|prompt/i);
    assert.equal(rendered.rowBPercent, '100');
    assert.match(rendered.summaryVerified, /75%/, 'weighted summary verified % rendered');
    const linkedApprovalTruth = mcTruth.body.runtime.approvals.items.find((item) => item.id === stepApprovalRes.body.id);
    assert.equal(rendered.runtimeApprovalAccount, linkedApprovalTruth.requestedBy, 'rendered approval account matches the runtime owner id');
    assert.equal(rendered.decisionAccount, linkedApprovalTruth.requestedBy, 'rendered decision account matches the runtime owner id');
    assert.equal(rendered.runtimeApprovalOperation, 'production_publish');
    assert.match(rendered.runtimeApprovalImpact, /scope step:crit_a · linked to goal/);
    assert.match(rendered.runtimeApprovalImpact, /impact detail\/cost: not recorded/);
    assert.equal(rendered.unlinkedApprovalLinked, 'false');
    assert.match(rendered.unlinkedApprovalImpact, /not linked to a goal step — never widened/);
    assert.equal(rendered.decisionOperation, 'production_publish');
    assert.match(rendered.decisionImpact, /Approval request \(production_publish\) for exact step crit_a/);
    assert.match(rendered.decisionImpact, /cost not recorded/);
    assert.match(rendered.decisionLink, /^#\/mission-control\/goals\/.+\/steps\/crit_a$/);
    assert.ok(rendered.finishedCount >= 2, 'finished items rendered');
    assert.ok(rendered.evidenceCount >= 1, 'evidence item rendered');
    assert.ok(rendered.failedCount >= 1, 'failed criterion rendered');
    assert.ok(rendered.skippedCount >= 0, 'skipped section rendered (count may be zero)');
    assert.match(rendered.reportCost, /1,250/, 'morning report cost 12.5 USD → 1,250 minor units');
    assert.equal(rendered.reportDecisions, 1, 'one pending owner decision rendered');
    assert.equal(rendered.ownerDecisionUrgency, 'critical');
    assert.equal(rendered.nightStatus, 'idle');
    assert.equal(rendered.nightForm, true);
    assert.equal(rendered.rawPromptLeak, false, 'prompt body never reaches the Mission Control UI');
    evidence.checks.rendered = {
      rowCount: rendered.rowCount, rowState: rendered.rowState, rowPercent: rendered.rowPercent,
      rowVerified: rendered.rowVerified, rowBlocker: rendered.rowBlocker, rowSpend: rendered.rowSpend,
      rowNext: rendered.rowNext, summaryVerified: rendered.summaryVerified,
      runtimeApprovalAccount: rendered.runtimeApprovalAccount, runtimeApprovalOperation: rendered.runtimeApprovalOperation,
      runtimeApprovalImpact: rendered.runtimeApprovalImpact, decisionOperation: rendered.decisionOperation,
      decisionImpact: rendered.decisionImpact, decisionLink: rendered.decisionLink,
      finishedCount: rendered.finishedCount, evidenceCount: rendered.evidenceCount, failedCount: rendered.failedCount,
      reportCost: rendered.reportCost, reportDecisions: rendered.reportDecisions,
    };

    await scrollToTopOf('#v3-settings-v7-mission');
    await sleep(120);
    await shot('v7-mission-ui-desktop.png');

    // ------------------------------------------------------------------
    // 5. Client-side row filters (no extra requests, summary unchanged).
    // ------------------------------------------------------------------
    await page.locator('#v3-v7m-filter-query').fill('Archive nightly evidence');
    await page.waitForFunction(() => document.querySelectorAll('[data-v7m-row]').length === 1, null, { timeout: 10000 });
    const filtered = await page.evaluate(() => ({
      rows: document.querySelectorAll('[data-v7m-row]').length,
      rowId: document.querySelector('[data-v7m-row]')?.getAttribute('data-v7m-row') || '',
      count: document.querySelector('[data-v7m-filter-count="1"]')?.textContent?.trim() || '',
    }));
    assert.equal(filtered.rows, 1);
    assert.equal(filtered.rowId, goalB.id);
    assert.match(filtered.count, /Showing 1 of 2 authorized rows/);
    await shot('v7-mission-ui-desktop-filtered.png');
    await page.locator('[data-v7m-filter-clear]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-v7m-row]').length === 2, null, { timeout: 10000 });
    evidence.checks.filters = { ...filtered, cleared: true };

    // ------------------------------------------------------------------
    // 6. Night Shift: preview → explicit checkbox + digest confirm → start.
    // ------------------------------------------------------------------
    await page.locator('#v3-v7m-workspace').fill(ws);
    await page.locator('#v3-v7m-projects').fill(projectId);
    await page.locator('#v3-v7m-tz').fill('UTC');
    await page.locator('#v3-v7m-start-local').fill(windowStartLocal);
    await page.locator('#v3-v7m-end-local').fill(windowEndLocal);
    await page.locator('#v3-v7m-allowed-tools').fill('read_file, run_tests');
    await page.locator('#v3-v7m-max-spend').fill('1000');
    await page.locator('#v3-v7m-currency').fill('USD');
    const liveTasks = [
      { id: 't1', projectId, title: 'Read-only review', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
      { id: 't2', projectId, title: 'Documents patch', category: 'documentation', tools: ['run_tests'], estimatedMaxMinor: 100, requiresApproval: true, dependencies: ['t1'] },
    ];
    await page.locator('#v3-v7m-tasks-json').fill(JSON.stringify(liveTasks));

    const [previewResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/night-shift/preview` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-v7m-night-preview]').click(),
    ]);
    assert.equal(previewResponse.status(), 200);
    const previewRequest = previewResponse.request().postDataJSON();
    assert.equal(previewRequest.config.ownerId, 'owner');
    assert.equal(previewRequest.config.workspaceId, ws);
    assert.equal(previewRequest.config.window.timezone, 'UTC');
    assert.deepEqual(previewRequest.tasks, liveTasks);
    await page.waitForSelector('[data-v7m-preview="1"]', { state: 'attached', timeout: 20000 });
    await page.waitForSelector('[data-v7m-night-start="1"]', { state: 'attached', timeout: 20000 });
    const previewState = await page.evaluate(() => ({
      ready: document.querySelector('[data-v7m-preview="1"]')?.getAttribute('data-v7m-preview-ready') || '',
      digest: document.querySelector('[data-v7m-preview-digest] code')?.textContent?.trim() || '',
      blockersEmpty: Boolean(document.querySelector('[data-v7m-preview-blockers-empty="1"]')),
      warnings: document.querySelector('[data-v7m-preview-warnings="1"]')?.textContent?.trim() || '',
      planTasks: [...document.querySelectorAll('[data-v7m-preview-task]')].map((el) => ({
        id: el.getAttribute('data-v7m-preview-task'), status: el.getAttribute('data-v7m-preview-task-status'),
      })),
    }));
    assert.equal(previewState.ready, 'true', 'preview is ready with the deterministic host readiness + open window');
    assert.match(previewState.digest, /^[0-9a-f]{64}$/, 'real previewDigest rendered');
    assert.equal(previewState.blockersEmpty, true);
    assert.match(previewState.warnings, /tasks_blocked|approvals_required/, 'runtime preview warnings rendered as returned');
    assert.ok(previewState.planTasks.some((task) => task.id === 't2' && task.status === 'waiting_approval'));
    const previewDigest = previewState.digest;
    await scrollToTopOf('[data-v7m-preview="1"]');
    await sleep(120);
    await shot('v7-mission-ui-desktop-night-preview.png');
    evidence.checks.preview = { status: previewResponse.status(), digest: previewDigest, request: previewRequest, ...previewState };

    // Start without the explicit checkbox: no request, honest error, still idle.
    const statusBeforeRefusal = await apiFetch(page, '/api/v1/v7/night-shift/status');
    assert.equal(statusBeforeRefusal.body.started, false);
    await page.locator('[data-v7m-night-start="1"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-v7m-action-error="1"]')?.textContent || '').includes('explicit start confirmation'), null, { timeout: 10000 });
    const statusAfterRefusal = await apiFetch(page, '/api/v1/v7/night-shift/status');
    assert.equal(statusAfterRefusal.body.started, false, 'unchecked explicit start sent no request and created no state');
    evidence.checks.startRefusedWithoutCheckbox = true;

    // Check the explicit confirmation, then Start: dialog carries the digest.
    await page.locator('#v3-v7m-start-explicit').check();
    const dialogsBeforeStart = evidence.dialogs.length;
    const [startResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/night-shift/start` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-v7m-night-start="1"]').click(),
    ]);
    assert.equal(startResponse.status(), 200);
    const startRequest = startResponse.request().postDataJSON();
    assert.equal(startRequest.previewDigest, previewDigest, 'start sends the exact previewDigest');
    assert.equal(startRequest.explicitStart, true);
    assert.equal(Object.prototype.hasOwnProperty.call(startRequest, 'actor'), false, 'no actor field sent');
    assert.deepEqual(startRequest.config, previewRequest.config, 'start reuses the previewed config snapshot');
    assert.deepEqual(startRequest.tasks, liveTasks);
    assert.ok(evidence.dialogs.length > dialogsBeforeStart, 'a confirm dialog was shown');
    assert.ok(evidence.dialogs.slice(dialogsBeforeStart).some((dialog) => dialog.type === 'confirm' && dialog.message.includes(previewDigest)), 'the confirm dialog names the previewDigest');
    await page.waitForFunction(() => document.querySelector('[data-v7m-night-status]')?.getAttribute('data-v7m-night-status') === 'active', null, { timeout: 20000 });
    await page.waitForSelector('[data-v7m-pending-approval="t2"]', { state: 'attached', timeout: 20000 });
    const startedView = await page.evaluate(() => ({
      status: document.querySelector('[data-v7m-night-status]')?.getAttribute('data-v7m-night-status') || '',
      session: document.querySelector('[data-v7m-night-session="1"]')?.textContent?.trim() || '',
      window: document.querySelector('[data-v7m-night-status]')?.closest('.v7-kpi')?.parentElement?.textContent?.includes('window_end') || document.body.textContent.includes('window_end'),
      pendingDigest: document.querySelector('[data-v7m-pending-digest="1"]')?.textContent?.trim() || '',
      taskCount: document.querySelectorAll('[data-v7m-task]').length,
      previewGone: !document.querySelector('[data-v7m-preview="1"]'),
    }));
    assert.equal(startedView.status, 'active');
    assert.ok(startedView.session && startedView.session !== 'not reported');
    assert.equal(startedView.window, true);
    assert.match(startedView.pendingDigest, /^[0-9a-f]{64}$/);
    assert.equal(startedView.taskCount, 2, 'both stored tasks rendered from real status');
    assert.equal(startedView.previewGone, true, 'preview cleared after a confirmed start');
    const statusAfterStart = await apiFetch(page, '/api/v1/v7/night-shift/status');
    assert.equal(statusAfterStart.body.started, true);
    assert.equal(statusAfterStart.body.status, 'active');
    assert.equal(statusAfterStart.body.pendingApprovals.length, 1);
    await scrollToTopOf('[data-v7m-pending-approval="t2"]');
    await sleep(120);
    await shot('v7-mission-ui-desktop-night-started.png');
    evidence.checks.start = {
      status: startResponse.status(), request: startRequest, responseStatus: statusAfterStart.body.status,
      pendingApprovals: statusAfterStart.body.pendingApprovals.length, confirmDialogNamedDigest: true,
      refusedWithoutCheckbox: true, ...startedView,
    };

    // ------------------------------------------------------------------
    // 7. Digest-bound decision, tick and stop through the real POST routes.
    // ------------------------------------------------------------------
    const [decideResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/night-shift/decide` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-v7m-night-decide="t2"][data-v7m-decision="approved"]').click(),
    ]);
    assert.equal(decideResponse.status(), 200);
    const decideRequest = decideResponse.request().postDataJSON();
    assert.deepEqual(decideRequest, {
      taskId: 't2', decision: 'approved', digest: statusAfterStart.body.pendingApprovals[0].digest,
    });
    await page.waitForSelector('[data-v7m-pending-approvals-empty="1"]', { state: 'attached', timeout: 20000 });
    const statusAfterDecide = await apiFetch(page, '/api/v1/v7/night-shift/status');
    assert.equal(statusAfterDecide.body.pendingApprovals.length, 0);
    assert.equal(statusAfterDecide.body.tasks.find((task) => task.id === 't2').approval.status, 'approved');
    evidence.checks.decide = { status: decideResponse.status(), request: decideRequest, pendingAfter: 0 };

    const [tickResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/night-shift/tick` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-v7m-night-tick="1"]').click(),
    ]);
    assert.equal(tickResponse.status(), 200);
    assert.deepEqual(tickResponse.request().postDataJSON(), {});
    await page.waitForFunction(() => (document.querySelector('[data-v7m-action-notice="1"]')?.textContent || '').includes('Tick applied'), null, { timeout: 10000 });
    const statusAfterTick = await apiFetch(page, '/api/v1/v7/night-shift/status');
    assert.equal(statusAfterTick.body.status, 'active', 'tick does not dispatch or change the active status');
    evidence.checks.tick = { status: tickResponse.status(), body: {}, activeAfter: true };

    await sleep(100);
    const [stopResponse] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/night-shift/stop` && res.request().method() === 'POST', { timeout: 20000 }),
      page.locator('[data-v7m-night-stop="1"]').click(),
    ]);
    assert.equal(stopResponse.status(), 200);
    assert.deepEqual(stopResponse.request().postDataJSON(), {});
    await page.waitForFunction(() => document.querySelector('[data-v7m-night-status]')?.getAttribute('data-v7m-night-status') === 'stopped', null, { timeout: 20000 });
    const statusAfterStop = await apiFetch(page, '/api/v1/v7/night-shift/status');
    assert.equal(statusAfterStop.body.status, 'stopped');
    const stoppedView = await page.evaluate(() => ({
      status: document.querySelector('[data-v7m-night-status]')?.getAttribute('data-v7m-night-status') || '',
      stopButtonGone: !document.querySelector('[data-v7m-night-stop="1"]'),
      stopRecord: Boolean(document.querySelector('[data-v7m-night-stop-record="1"]')),
    }));
    assert.equal(stoppedView.stopButtonGone, true);
    assert.equal(stoppedView.stopRecord, true);
    await scrollToTopOf('[data-v7m-night-status]');
    await sleep(120);
    await shot('v7-mission-ui-desktop-night-stopped.png');
    evidence.checks.stop = { status: stopResponse.status(), body: {}, statusAfter: statusAfterStop.body.status, ...stoppedView };

    // ------------------------------------------------------------------
    // 8. Mobile 390×844: collapsed nav, toggle, mission nav click, no overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-v7m-row="${goalA.id}"]`, { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    const mobileCollapsed = await page.evaluate(() => ({
      bodyHidden: document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === true,
      expanded: document.querySelector('#v3-settings-nav-toggle')?.getAttribute('aria-expanded'),
      toggleVisible: (() => { const toggle = document.querySelector('#v3-settings-nav-toggle'); if (!toggle) return false; const rect = toggle.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; })(),
      viewOverflow: (() => { const view = document.querySelector('#v3-view'); return view ? view.scrollWidth - view.clientWidth : 0; })(),
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.equal(mobileCollapsed.bodyHidden, true, 'mobile Settings nav starts collapsed');
    assert.equal(mobileCollapsed.toggleVisible, true);
    assert.ok(mobileCollapsed.viewOverflow <= 1, `no mobile #v3-view overflow (${mobileCollapsed.viewOverflow})`);
    assert.ok(mobileCollapsed.documentOverflow <= 1, `no mobile document overflow (${mobileCollapsed.documentOverflow})`);
    await page.locator('#v3-settings-nav-toggle').click();
    await page.waitForFunction(() => document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-mission-nav="v7-mission"]').isVisible(), true, 'mission entry reachable in mobile nav');
    await page.locator('[data-v7-mission-nav="v7-mission"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-mission', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-mission-nav="v7-mission"]').getAttribute('aria-current'), 'true');
    await scrollToTopOf('#v3-settings-v7-mission');
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const card = document.querySelector('#v3-settings-v7-mission');
      const previewCodes = [...document.querySelectorAll('#v3-settings-v7-mission code')];
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: card?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
        widestCodeOverflow: previewCodes.reduce((max, el) => Math.max(max, el.scrollWidth - el.clientWidth), 0),
      };
    });
    assert.ok(mobileOverflow.view <= 1, `no mobile overflow with mission card focused (${mobileOverflow.view})`);
    assert.ok(mobileOverflow.document <= 1, `no mobile document overflow (${mobileOverflow.document})`);
    assert.ok(mobileOverflow.cardWidth <= mobileOverflow.viewportWidth, 'mission card fits the phone viewport');
    await sleep(120);
    await shot('v7-mission-ui-mobile.png');
    await scrollToTopOf('[data-v7m-night-status]');
    await sleep(120);
    await shot('v7-mission-ui-mobile-night.png');
    evidence.checks.mobile = { viewport: '390×844', collapsedByDefault: true, toggleOpened: true, navClickFocusedMission: true, overflow: mobileOverflow };

    // ------------------------------------------------------------------
    // 9. Error/console audit (only the pre-existing updates-status 503 baseline).
    // ------------------------------------------------------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer)}`);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
    assert.ok(evidence.consoleErrors.length <= baselineUpdates.length, 'console errors only map to the baseline updates 503s');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
    evidence.checks.noPageErrors = true;
    evidence.ok = true;
  } finally {
    writeEvidence();
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
