// V7.1 P0-07 Execution Readiness — opt-in live Chromium E2E.
//
// Default runs skip this file. Run explicitly:
//
//   SHALL_V7_P007_READINESS_UI_E2E=1 \
//   SHALL_V7_P007_READINESS_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_P007_READINESS_UI_E2E_EVIDENCE=reports/evidence/v7-p007-readiness-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js
//
// Two isolated temp runtimes (in-memory SQLite, loopback test IdP, dynamic
// loopback port), one with DEFAULT flags and one with createApp-enabled flags:
//  1. default → UI "Check readiness" shows Not allowed, six flags Disabled;
//  2. enabled + fresh seeded backup/verified-restore evidence → all required
//     checks Enabled → Unattended Allowed (the readiness surface CAN become
//     ready only when the injected host facts / auth session / DB evidence say so);
//  3. loopback owner only: node-level non-owner session gets 403 on GET+POST.
// Screenshots are taken at desktop 1440×900 and mobile 390×844.
// The host facts are deterministic fixtures; backup/recovery_tests rows are
// seeded in the temp DB. This is NOT a real host / provider / physical phone run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_P007_READINESS_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_P007_READINESS_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_P007_READINESS_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 P0-07 readiness E2E: set SHALL_V7_P007_READINESS_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w274p007.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w274-p007-readiness-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Readiness Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w274-p007-owner', email: 'w274-p007-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w274-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w274-p007-second', email: 'w274-p007-second@example.invalid',
  email_verified: true, name: 'V7 Readiness Live E2E Second', picture: 'https://example.invalid/w274-second.png',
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
async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w274-p007-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w274-p007-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w274-p007-live-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w274_second';
  const userId = 'u_w274_second_owner';
  const workspaceId = 'w_w274_second';
  const projectId = 'p_w274_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W274 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w274-p007-second@example.invalid', 'W274 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W274 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W274 Second Project', 'greenfield', 'active');
  return userId;
}
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
// Node-side loopback IdP sign-in used only to obtain a VALID non-owner session
// cookie for the 403 check (the owner UI proof uses the real browser flow).
async function nodeSignIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

test('V7 P0-07 Execution Readiness live E2E — real Chromium + temp loopback IdP runtime: default OFF not ready, createApp-enabled flags truthful, non-owner 403', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w274-p007-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-p007-readiness-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    browser: null,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port per scenario', scenarios: {} },
    fixtures: {
      host: 'deterministic complete fact-shaped CPU/memory/swap/thermal/disk/power/battery fixture (v7HostResourceFacts)',
      hardwareJobs: [], hardwareLoadedModels: [],
      backup: 'temp DB rows: backups(status=completed, ts=now) + recovery_tests(result_json={ok:true}) seeded only for the enabled scenario',
      auth: 'real loopback test IdP + gate-verified owner session cookie',
    },
    screenshots: [],
    checks: {},
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'Host facts and backup/recovery_tests rows are deterministic fixtures seeded in the temp runtime; no real host probe or real restore is performed. The enabled scenario therefore proves the wired evaluator responds truthfully to supplied evidence, not that a real machine is ready.',
      'No provider, paid API, external network or real credential is used; the loopback IdP and temp SQLite are local test-only.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const scenarios = [
      { name: 'default-off', options: {}, seedBackup: false, expectAllowed: false, expectSupervised: true },
      {
        // SW-401 F2/F3 (eb4da531) made budget readiness require a *configured*
        // limit (zero limits => Disabled blocker even with the gate flag on)
        // and egress a required flag. The scenario therefore seeds a real
        // unified budget limit and enables egress; the gate stays enforced.
        name: 'enabled-createapp-options', seedBackup: true, seedBudget: true, expectAllowed: true, expectSupervised: true,
        options: {
          v7HardwareEnforcement: true, v7UnifiedSpending: true, v7WatchdogAdmissionBlock: true,
          autoRunNightShift: true, v7HardwareUnload: true, v7EgressEnforcement: true,
          ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
        },
      },
    ];

    for (const scenario of scenarios) {
      // The per-scenario finally clears every SHALL_* key, so re-seed the temp
      // owner identity before creating the second runtime.
      process.env.SHALL_OWNER_EMAIL = 'w274-p007-owner@shall.test';
      process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
      const scenarioEvidence = { startedAt: new Date().toISOString(), options: Object.keys(scenario.options), expectAllowed: scenario.expectAllowed };
      evidence.runtime.scenarios[scenario.name] = scenarioEvidence;
      const tempBase = mkdtempSync(join(tmpdir(), `shall-w274-readiness-ui-${scenario.name}-`));
      const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
      const port = await reserveLoopbackPort();
      const base = `http://127.0.0.1:${port}`;
      scenarioEvidence.port = port;
      let server = null; let runtime = null; let idp = null; let context = null;
      try {
        const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
        const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
        process.env.SHALL_TEST_ONLY_IDP = '1';
        try {
          idp = await startLoopbackTestIdentityProvider({
            clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
            redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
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
          host: { cpuModel: 'V7 Readiness Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
        };
        const { createApp } = await import('../src/app.js');
        const { serve } = await import('@hono/node-server');
        runtime = createApp({
          dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
          v7Now: () => clock.now, v7HostResourceFacts: () => hostFacts,
          v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
          v7BudgetCurrency: 'USD', v7BudgetTimezone: 'UTC',
          ...scenario.options,
        });
        if (scenario.seedBackup) {
          const ts = new Date(clock.now).toISOString();
          runtime.db.prepare('INSERT INTO backups (id, ts, destination, manifest_json, integrity_hash, status) VALUES (?,?,?,?,?,?)')
            .run('bk_w274_live', ts, 'fixture://w274-live-backup', JSON.stringify({ fixture: true }), 'sha256:w274-live', 'completed');
          runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
            .run('rt_w274_live', 'bk_w274_live', new Date(clock.now - 5000).toISOString(), ts, JSON.stringify({ ok: true, method: 'w274-live-fixture-restore' }));
        }
        await linkOwner(runtime, { subject: OWNER_USER.sub });
        const secondUserId = createSecondAccount(runtime);
        await linkOwner(runtime, { subject: SECOND_USER.sub, ownerUserId: secondUserId });
        server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
        await once(server, 'listening');

        // --- node-level owner-only proof with a VALID non-owner session ---
        const ownerCookie = await nodeSignIn(runtime.app);
        const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
        if (scenario.seedBudget) {
          // W761-F11: a configured unified spending limit is now required by
          // the readiness evaluator (SW-401 F2). Seed it through the real
          // owner-only route with the same synthetic owner session.
          const budgetRes = await runtime.app.request('http://localhost/api/v1/v7/spending/budgets', {
            method: 'POST',
            headers: { cookie: ownerCookie, 'content-type': 'application/json' },
            body: JSON.stringify({
              path: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId },
              dailyMinor: 500, monthlyMinor: 2000,
            }),
          });
          assert.equal(budgetRes.status, 201, await budgetRes.clone().text());
          const budgetBody = await budgetRes.json();
          assert.ok(budgetBody.budget && budgetBody.budget.id, 'seeded unified budget has an id');
          scenarioEvidence.budgetLimit = {
            id: budgetBody.budget.id, dailyMinor: 500, monthlyMinor: 2000, source: 'POST /api/v1/v7/spending/budgets (owner session)',
          };
        }
        let apiRes = await runtime.app.request('http://localhost/api/v1/v7/readiness', { headers: { cookie: ownerCookie } });
        assert.equal(apiRes.status, 200, await apiRes.clone().text());
        apiRes = await runtime.app.request('http://localhost/api/v1/v7/readiness', { headers: { cookie: otherCookie } });
        assert.equal(apiRes.status, 403);
        assert.equal((await apiRes.json()).code, 'authz/route-not-wired');
        apiRes = await runtime.app.request('http://localhost/api/v1/v7/readiness/recheck', { method: 'POST', headers: { cookie: otherCookie } });
        assert.equal(apiRes.status, 403);
        apiRes = await runtime.app.request('http://localhost/api/v1/v7/readiness');
        assert.equal(apiRes.status, 401);
        scenarioEvidence.ownerOnly = { ownerGet: 200, nonOwnerGet: 403, nonOwnerPost: 403, signedOutGet: 401 };

        // --- real browser: sign in through the loopback IdP, open V7 Controls ---
        context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const scenarioErrors = { console: [], page: [], server: [], failed: [] };
        page.on('console', (msg) => { if (msg.type() === 'error') { evidence.consoleErrors.push(msg.text()); scenarioErrors.console.push(msg.text()); } });
        page.on('pageerror', (err) => { evidence.pageErrors.push(err.message); scenarioErrors.page.push(err.message); });
        page.on('response', (res) => { if (res.status() >= 400) { evidence.serverErrors.push(`${scenario.name} ${res.status()} ${res.url()}`); scenarioErrors.server.push(`${res.status()} ${res.url()}`); } });
        page.on('requestfailed', (req) => { evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`); scenarioErrors.failed.push(req.url()); });

        await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
        await page.locator('[data-auth-action="signin"]').click();
        await page.waitForFunction(() => {
          const u = new URL(location.href);
          return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
        }, null, { timeout: 30000 });
        await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
        await settleNetwork(page);

        await page.locator('#v3-account-gear').click();
        await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
        await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
        await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
        await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
        await page.locator('#v3-settings-search').fill('v7 controls');
        await page.waitForFunction(() => {
          const card = document.querySelector('[data-settings-card="v7-controls"]');
          return card && !card.hasAttribute('hidden');
        }, null, { timeout: 10000 });
        await page.locator('#v3-settings-search-clear').click();
        await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
        await page.locator('[data-v7-settings-nav="v7-controls"]').click();
        await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
        await settleNetwork(page);

        const scrollCardToTop = async () => {
          await page.evaluate(() => {
            const view = document.querySelector('#v3-view');
            const target = document.querySelector('#v3-settings-v7-controls');
            if (view && target) {
              const previous = view.style.scrollBehavior;
              view.style.scrollBehavior = 'auto';
              view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
              view.style.scrollBehavior = previous;
            }
            window.scrollTo(0, 0);
          });
          await sleep(150);
        };
        const shot = async (name) => {
          if (!screenshotDir) return;
          mkdirSync(screenshotDir, { recursive: true });
          await page.screenshot({ path: join(screenshotDir, name) });
          evidence.screenshots.push(name);
        };

        // Readiness is on-demand: before the owner clicks there are no checks.
        const before = await page.evaluate(() => ({
          checks: document.querySelectorAll('[data-v7-readiness-check]').length,
          empty: Boolean(document.querySelector('[data-v7-empty="readiness"]')),
          button: Boolean(document.querySelector('[data-v7-readiness-refresh]')),
        }));
        assert.equal(before.checks, 0, 'readiness is not auto-loaded by the four-route controls load');
        assert.equal(before.empty, true);
        assert.equal(before.button, true);

        const [readResponse] = await Promise.all([
          page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/readiness` && res.request().method() === 'GET', { timeout: 30000 }),
          page.locator('[data-v7-readiness-refresh]').click(),
        ]);
        assert.equal(readResponse.status(), 200);
        await page.waitForSelector('[data-v7-readiness-view="1"]', { state: 'visible', timeout: 20000 });
        await page.waitForFunction(() => document.querySelectorAll('[data-v7-readiness-check]').length === 12, null, { timeout: 20000 });

        const ui = await page.evaluate(() => {
          const checks = [...document.querySelectorAll('[data-v7-readiness-check]')].map((el) => ({ id: el.getAttribute('data-v7-readiness-check'), status: el.getAttribute('data-v7-readiness-status') }));
          return {
            allowed: document.querySelector('[data-v7-readiness-mode="unattended"]')?.getAttribute('data-v7-readiness-allowed'),
            supervised: document.querySelector('[data-v7-readiness-mode="supervised"]')?.getAttribute('data-v7-readiness-supervised'),
            checks: Object.fromEntries(checks.map((c) => [c.id, c.status])),
            checkCount: checks.length,
            hasBackupRemedy: Boolean(document.querySelector('[data-v7-readiness-remedy="backup"]')),
            hasBasis: Boolean(document.querySelector('[data-v7-readiness-basis="1"]')),
            hasLeases: Boolean(document.querySelector('[data-v7-readiness-active-leases="1"]')),
            text: document.querySelector('[data-v7-readiness-view="1"]')?.innerText || '',
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        });
        assert.equal(ui.checkCount, 12);
        assert.equal(ui.allowed, String(scenario.expectAllowed));
        // Supervised is blocked only by a Blocked required check; in the authenticated
        // default scenario flags are merely Disabled and backup Degraded, so it stays Ready.
        assert.equal(ui.supervised, String(scenario.expectSupervised));
        assert.equal(ui.hasLeases, true);
        assert.equal(ui.hasBasis, true);
        for (const id of ['SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK', 'SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_EGRESS_ENFORCEMENT']) {
          assert.equal(ui.checks[id], scenario.expectAllowed ? 'Enabled' : 'Disabled', `${scenario.name} ${id}`);
        }
        if (scenario.expectAllowed) {
          assert.equal(ui.checks.identity, 'Enabled');
          assert.equal(ui.checks.backup, 'Enabled');
          assert.equal(ui.checks.hostPressure, 'Enabled');
          assert.equal(ui.checks.leases, 'Enabled');
          assert.equal(ui.checks.permissions, 'Enabled');
          assert.equal(ui.checks.stopPath, 'Enabled');
          assert.match(ui.text, /Unattended/i);
          assert.match(ui.text, /Allowed/);
        } else {
          // Auth IS configured with the loopback IdP and the owner is signed in,
          // so identity is Enabled; the default OFF flags are Disabled and the
          // missing backup is Degraded — unattended still stays Not allowed.
          assert.equal(ui.checks.identity, 'Enabled');
          assert.equal(ui.checks.backup, 'Degraded');
          assert.equal(ui.hasBackupRemedy, true);
          assert.match(ui.text, /Not allowed/);
        }
        assert.equal(ui.overflow, false, 'desktop: no horizontal overflow');

        await scrollCardToTop();
        await shot(`v7-p007-readiness-${scenario.name}-desktop.png`);

        // Mobile 390×844 viewport: same state, readable and no horizontal overflow.
        await page.setViewportSize({ width: 390, height: 844 });
        await sleep(150);
        await scrollCardToTop();
        const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.equal(mobileOverflow, false, 'mobile: no horizontal overflow');
        await shot(`v7-p007-readiness-${scenario.name}-mobile.png`);
        await page.setViewportSize({ width: 1440, height: 900 });
        await sleep(150);

        // Owner Re-run checks → POST .../readiness/recheck, pure diff is shown.
        const [recheckResponse] = await Promise.all([
          page.waitForResponse((res) => res.url() === `${base}/api/v1/v7/readiness/recheck` && res.request().method() === 'POST', { timeout: 30000 }),
          page.locator('[data-v7-readiness-recheck]').click(),
        ]);
        assert.equal(recheckResponse.status(), 200);
        await page.waitForSelector('[data-v7-readiness-recheck="1"]', { state: 'visible', timeout: 20000 });
        const recheckBody = await recheckResponse.json();
        assert.ok(recheckBody.readiness.recheck && Array.isArray(recheckBody.readiness.recheck.changed));

        // No console/page errors and no unexpected failed HTTP responses for
        // this scenario (the known Settings updates-status 503 baseline is
        // tolerated exactly like the w220 controls live E2E).
        const baselineUpdates = scenarioErrors.server.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
        const unexpectedServer = scenarioErrors.server.filter((line) => !baselineUpdates.includes(line));
        assert.deepEqual(unexpectedServer, [], `no unexpected server errors (${scenario.name})`);
        assert.deepEqual(scenarioErrors.page, [], `no page errors (${scenario.name})`);
        assert.deepEqual(scenarioErrors.failed, [], `no failed requests (${scenario.name})`);
        const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
        const unexpectedConsole = scenarioErrors.console.filter((text) => text !== baselineConsole);
        assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors (${scenario.name})`);

        scenarioEvidence.result = { allowed: ui.allowed === 'true', supervised: ui.supervised === 'true', checkCount: ui.checkCount, flagStatuses: ui.checks, mobileOverflow, recheck: { changed: recheckBody.readiness.recheck.changed.length, unchanged: recheckBody.readiness.recheck.unchanged } };
        scenarioEvidence.ok = true;
        await context.close(); context = null;
      } finally {
        try { if (context) await context.close(); } catch { /* best effort */ }
        try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
        try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
        try { runtime?.db?.close?.(); } catch { /* best effort */ }
        try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
        // Restore a clean SHALL_ auth slate before the next scenario re-sets them.
        for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
      }
    }
    evidence.ok = true;
  } finally {
    writeEvidence();
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
