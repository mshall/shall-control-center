// V7 C1 approvals UI — opt-in live Chromium E2E against a temp runtime and
// the gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_APPROVALS_UI_E2E=1 \
//   SHALL_V7_APPROVALS_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_APPROVALS_UI_E2E_EVIDENCE=reports/evidence/v7-approvals-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-approvals-ui-live-e2e.test.js
//
// Uses the real /v3 shell + signed-in owner auth, temp in-memory SQLite (all
// 67 migrations), a fresh data dir, dynamic loopback port, real HTTP approval
// routes, and the real w223 Mission Control + morning-report routes. No paid
// provider, external network or approval executor is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_APPROVALS_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_APPROVALS_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_APPROVALS_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 approvals UI E2E: set SHALL_V7_APPROVALS_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w228approvals.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w228-approvals-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W228 Approvals Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w228-approvals-live-owner', email: 'w228-approvals-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w228-approvals-owner.png',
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
      verifiedAt: new Date().toISOString(), method: 'w228-approvals-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w228-approvals-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w228-approvals-live-verified-identity' },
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

test('V7 approvals UI live E2E — real Chromium + temp runtime + loopback IdP + real approval/Mission routes', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w228-approvals-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-approvals-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    checks: {}, dialogs: [], screenshots: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone or screen-reader pass is claimed.',
      'Temp in-memory SQLite + fresh temp data dir + loopback test IdP; the goal/criteria and approval are synthetic rows. No real owner data, paid provider, external tool or approval executor is involved.',
      'The approval decision only updates the approvals row + audit events; there is no publish/deploy executor and none is invoked.',
      'No pixel-diff baseline is asserted.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = ''; let projectId = ''; let goalId = '';
  let nextPromptText = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-approvals-live-'));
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
    const hostFacts = {
      cpuCount: 8, loadAverage1m: 1.2,
      totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
      memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
      thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
      power: { onAc: true, lowPowerMode: false }, battery: { present: false },
      host: { cpuModel: 'W228 Approvals Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
    };

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => hostFacts,
      v7HardwareJobs: () => [{ id: 'w228-fixture-job', kind: 'build', state: 'queued' }],
      v7HardwareLoadedModels: () => [],
      v7HardwareProfile: 'balanced',
      v7WatchdogPolicy: { heartbeatTimeoutMs: 1000, noProgressTimeoutMs: 1000, baseBackoffMs: 20, backoffFactor: 2, maxBackoffMs: 100, maxRetriesPerRun: 2, globalRetryBudget: 4 },
      v7BudgetCurrency: 'USD', v7BudgetTimezone: 'UTC', v7MissionTimezone: 'UTC',
      v7NightShiftHostReadiness: () => ({
        checkedAt: new Date(clock.now).toISOString(), hostId: 'w228-live-host',
        checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
      }),
    });
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67, 'all 67 migrations applied');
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
      try {
        if (dialog.type() === 'prompt') await dialog.accept(nextPromptText);
        else await dialog.accept();
      } catch { /* dialog may already be closed */ }
    });

    const shot = async (name) => {
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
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

    // ---- 1. sign in through the real auth landing -> gated loopback IdP ---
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
    assert.equal(authStatus.body.signedIn, true);
    evidence.checks.signIn = { signedIn: true, testMode: Boolean(authStatus.body.testMode) };

    // ---- 2. real project + goal with criteria -----------------------------
    const projectRes = await apiFetch(page, '/api/v1/projects', 'POST', { name: 'W228 Approvals Live Project', workspaceId: ws });
    assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
    projectId = projectRes.body.project.id;
    const goalRes = await apiFetch(page, '/api/v1/goals', 'POST', {
      projectId, title: 'Approve an exact production publish step',
      objective: 'Show authenticated step approvals in the Mission Control UI',
      acceptanceCriteria: [
        { id: 'crit_a', text: 'Automated tests pass', weight: 2 },
        { id: 'crit_b', text: 'Documentation updated', weight: 1 },
      ],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal(goalRes.status, 201, JSON.stringify(goalRes.body));
    goalId = goalRes.body.goal.id;
    assert.ok(goalId);

    // ---- 3. create step approval over real authenticated HTTP -------------
    const approvalBody = {
      kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
      payload: { target: 'synthetic staging build 42' },
      operationDetail: 'Publish build 42',
      impact: 'Publishes build 42 to production hosting; reversible by unpublishing',
      cost: { estimatedMinor: 1250, currency: 'USD' },
      alternatives: ['stage only', 'request changes'],
      rollback: 'Restore the previous build from the artifact store',
      environment: 'production', ttlMs: 3_600_000,
    };
    const createRes = await apiFetch(page, '/api/v1/approvals', 'POST', approvalBody);
    assert.equal(createRes.status, 201, `owner step approval create: ${JSON.stringify(createRes.body)}`);
    const approvalId = createRes.body.id;
    assert.equal(createRes.body.goalId, goalId);
    assert.equal(createRes.body.revision, 1);
    assert.match(createRes.body.criterionHash, /^[0-9a-f]{64}$/);
    const approvalDigest = createRes.body.payloadHash;
    assert.match(approvalDigest, /^[0-9a-f]{64}$/);
    evidence.checks.created = { approvalId, goalId, stepId: createRes.body.stepId, revision: createRes.body.revision };

    // ---- 4. open Settings -> V7 Mission Control --------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-v7-mission', { state: 'attached', timeout: 30000 });
    await page.waitForSelector(`[data-v7m-runtime-approval="${approvalId}"]`, { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    await page.locator('#v3-settings-search').fill('v7 mission');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-mission"]');
      const nav = document.querySelector('[data-v7-mission-nav="v7-mission"]');
      return card && !card.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-mission"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    await page.locator('[data-v7-mission-nav="v7-mission"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-mission', null, { timeout: 10000 });
    await page.waitForSelector(`[data-v7m-runtime-approval="${approvalId}"] [data-v7m-approval-decide="${approvalId}"][data-v7m-approval-decision="approved"]`, { state: 'visible', timeout: 30000 });
    await scrollToTopOf(`[data-v7m-runtime-approval="${approvalId}"]`);
    await shot('v7-approvals-ui-live-before.png');

    const rendered = await page.evaluate((id) => {
      const row = document.querySelector(`[data-v7m-runtime-approval="${id}"]`);
      const text = (sel) => row?.querySelector(sel)?.textContent?.trim() || '';
      return {
        text: row?.textContent || '',
        decidable: row?.getAttribute('data-v7m-approval-decidable') || '',
        highImpactBadge: Boolean(row?.querySelector('[data-v7m-approval-high-impact="1"]')),
        operationDetail: text('[data-v7m-approval-operation-detail="1"]'),
        impactDetail: text('[data-v7m-approval-impact="1"]'),
        cost: text('[data-v7m-approval-cost="1"]'),
        alternatives: text('[data-v7m-approval-alternatives="1"]'),
        rollback: text('[data-v7m-approval-rollback="1"]'),
        environment: text('[data-v7m-approval-environment="1"]'),
        revision: text('[data-v7m-approval-revision="1"]'),
        binding: text('[data-v7m-approval-binding="1"]'),
        approveButton: Boolean(row?.querySelector('[data-v7m-approval-decision="approved"]')),
        rejectButton: Boolean(row?.querySelector('[data-v7m-approval-decision="rejected"]')),
        requestChangesButton: Boolean(row?.querySelector('[data-v7m-approval-decision="request_changes"]')),
        reportDecision: Boolean(document.querySelector(`[data-v7m-report-decision="${id}"]`)),
        reportDecisionButtons: Boolean(document.querySelector(`[data-v7m-report-decision="${id}"] [data-v7m-approval-decide="${id}"]`)),
      };
    }, approvalId);
    assert.equal(rendered.decidable, 'true');
    assert.equal(rendered.highImpactBadge, true, 'high-impact badge rendered');
    assert.equal(rendered.operationDetail, 'Publish build 42', 'operation detail rendered');
    assert.match(rendered.impactDetail, /Publishes build 42 to production hosting/);
    assert.equal(rendered.cost, 'USD 1250 minor units (estimated)');
    assert.match(rendered.alternatives, /stage only/);
    assert.match(rendered.rollback, /previous build/);
    assert.equal(rendered.environment, 'production');
    assert.match(rendered.revision, /^1 · criterion hash/);
    assert.ok(rendered.binding.includes(approvalDigest), 'binding note names the exact digest');
    assert.equal(rendered.approveButton, true);
    assert.equal(rendered.rejectButton, true);
    assert.equal(rendered.requestChangesButton, true);
    assert.equal(rendered.reportDecision, true, 'morning-report owner decision rendered');
    assert.equal(rendered.reportDecisionButtons, true, 'morning-report decision offers the same action');
    evidence.checks.rendered = rendered;

    const mcTruth = await apiFetch(page, '/api/v1/v7/mission-control');
    assert.equal(mcTruth.status, 200);
    const mcItem = mcTruth.body.runtime.approvals.items.find((item) => item.id === approvalId);
    assert.ok(mcItem && mcItem.linked === true && mcItem.canDecide === true);
    evidence.checks.mcTruth = { linked: mcItem.linked, canDecide: mcItem.canDecide, stepId: mcItem.stepId, revision: mcItem.revision };

    // ---- 5. click Approve once… -> native confirm -> real decision --------
    const dialogCountBefore = evidence.dialogs.length;
    await page.locator(`[data-v7m-runtime-approval="${approvalId}"] [data-v7m-approval-decision="approved"]`).click();
    await page.waitForFunction((id) => !document.querySelector(`[data-v7m-runtime-approval="${id}"]`), approvalId, { timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('[data-v7m-action-notice="1"]')), null, { timeout: 15000 }).catch(() => {});
    const approveDialogs = evidence.dialogs.slice(dialogCountBefore);
    assert.equal(approveDialogs.length, 1, 'one native confirm for approve');
    assert.equal(approveDialogs[0].type, 'confirm');
    for (const needle of ['Approve once', 'production_publish', 'HIGH IMPACT', 'Publishes build 42 to production hosting', 'USD 1250 minor units (estimated)', 'stage only', 'goal revision 1', approvalDigest, 'single-use']) {
      assert.ok(approveDialogs[0].message.includes(needle), `approve confirm names ${needle}`);
    }
    const approvedApi = await apiFetch(page, '/api/v1/approvals?status=approved');
    const approvedRow = approvedApi.body.approvals.find((row) => row.id === approvalId);
    assert.ok(approvedRow, 'approval is approved in the real inbox');
    assert.equal(approvedRow.decided_by, runtime.bootstrap.owner.id, 'decided_by is the verified owner session user');
    const mcAfter = await apiFetch(page, '/api/v1/v7/mission-control');
    assert.equal(mcAfter.body.runtime.approvals.items.some((item) => item.id === approvalId), false, 'decided row is gone from the runtime pending list');
    await scrollToTopOf(`[data-v7m-section="runtime"]`);
    await shot('v7-approvals-ui-live-after-approve.png');
    evidence.checks.approve = { dialogs: approveDialogs, decidedBy: approvedRow.decided_by, status: approvedRow.status };

    // ---- 6. second approval -> refresh -> Request changes with prompt -----
    const secondRes = await apiFetch(page, '/api/v1/approvals', 'POST', { ...approvalBody, payload: { target: 'synthetic staging build 43' } });
    assert.equal(secondRes.status, 201, JSON.stringify(secondRes.body));
    const secondId = secondRes.body.id;
    await page.locator('[data-v7m-refresh]').first().click();
    await page.waitForSelector(`[data-v7m-runtime-approval="${secondId}"] [data-v7m-approval-decision="request_changes"]`, { state: 'visible', timeout: 30000 });
    await scrollToTopOf(`[data-v7m-runtime-approval="${secondId}"]`);
    nextPromptText = 'Attach the rollback rehearsal log before this publish can be approved.';
    const dialogCountBeforeChanges = evidence.dialogs.length;
    await page.locator(`[data-v7m-runtime-approval="${secondId}"] [data-v7m-approval-decision="request_changes"]`).click();
    await page.waitForFunction((id) => !document.querySelector(`[data-v7m-runtime-approval="${id}"]`), secondId, { timeout: 30000 });
    const changesDialogs = evidence.dialogs.slice(dialogCountBeforeChanges);
    assert.equal(changesDialogs.length, 2, 'one prompt for the reason then one confirm');
    assert.equal(changesDialogs[0].type, 'prompt');
    assert.match(changesDialogs[0].message, /changes required/i);
    assert.equal(changesDialogs[1].type, 'confirm');
    assert.ok(changesDialogs[1].message.includes('Request changes for'));
    assert.ok(changesDialogs[1].message.includes(nextPromptText), 'confirm names the reason');
    const rejectedApi = await apiFetch(page, '/api/v1/approvals?status=rejected');
    const rejectedRow = rejectedApi.body.approvals.find((row) => row.id === secondId);
    assert.ok(rejectedRow, 'request_changes stored a terminal rejected row');
    const audit = runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'approval.request_changes' ORDER BY rowid DESC LIMIT 1").get();
    assert.ok(audit && JSON.parse(audit.payload_json).reason === nextPromptText, 'request_changes reason is in a distinct audit event');
    await shot('v7-approvals-ui-live-after-request-changes.png');
    evidence.checks.requestChanges = { dialogs: changesDialogs, status: rejectedRow.status, reason: nextPromptText };

    // ---- 7. mobile viewport: no overflow, button still reachable ---------
    const thirdRes = await apiFetch(page, '/api/v1/approvals', 'POST', { ...approvalBody, payload: { target: 'synthetic staging build 44' } });
    assert.equal(thirdRes.status, 201, JSON.stringify(thirdRes.body));
    const thirdId = thirdRes.body.id;
    await page.locator('[data-v7m-refresh]').first().click();
    await page.waitForSelector(`[data-v7m-runtime-approval="${thirdId}"] [data-v7m-approval-decision="approved"]`, { state: 'visible', timeout: 30000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await scrollToTopOf(`[data-v7m-runtime-approval="${thirdId}"]`);
    const mobile = await page.evaluate((id) => {
      const row = document.querySelector(`[data-v7m-runtime-approval="${id}"]`);
      const button = row?.querySelector('[data-v7m-approval-decision="approved"]');
      const rect = button?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        buttonVisible: Boolean(button && rect && rect.width > 0 && rect.height >= 36),
        buttonHeight: rect?.height || 0,
        rowTextHasCost: (row?.textContent || '').includes('USD 1250 minor units (estimated)'),
      };
    }, thirdId);
    assert.ok(mobile.overflow <= 1, `no mobile horizontal overflow (${mobile.overflow})`);
    assert.equal(mobile.buttonVisible, true, 'approve button reachable at 390px and >= 36px tall');
    assert.equal(mobile.rowTextHasCost, true);
    await shot('v7-approvals-ui-live-mobile.png');
    evidence.checks.mobile = { viewport: '390×844', ...mobile };

    // ---- 8. error/console audit ------------------------------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer)}`);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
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
