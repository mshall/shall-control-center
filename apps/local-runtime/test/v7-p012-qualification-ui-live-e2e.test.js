// V7.1 P0-12 Autonomy Qualification — opt-in live Chromium E2E.
//
// Default runs skip this file. Run explicitly:
//
//   SHALL_V7_P012_QUALIFICATION_UI_E2E=1 \
//   SHALL_V7_P012_QUALIFICATION_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_P012_QUALIFICATION_UI_E2E_EVIDENCE=reports/evidence/v7-p012-qualification-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-p012-qualification-ui-live-e2e.test.js
//
// Two isolated temp runtimes (in-memory SQLite, loopback test IdP, dynamic
// loopback port, injected v7Now clock):
//  1. default-off → UI creates an 8h (unattended) plan, explicit Start is
//     refused 409 by the real runtime with an unattended_not_allowed blocker
//     and its remedy; the plan stays not_started with 0 elapsed and 0 days;
//  2. createApp-enabled flags + seeded fresh backup/verified-restore evidence
//     → UI creates a 30m plan, explicit Start succeeds, the injected clock is
//     advanced with manual Tick clicks only (paused 5m), checkpoints are
//     observed, and the window completes with 30m active / 35m wall → the UI
//     shows 0.0208 qualification days (< 1 day), never 1 day.
// Loopback owner-only at node level: signed-out 401, non-owner 403, owner 200.
// Screenshots are taken at desktop 1440×900 and mobile 390×844.
// The clock and host/backup facts are deterministic fixtures: this is NOT a
// real 30m wall-clock run and NOT a real qualification day.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_P012_QUALIFICATION_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_P012_QUALIFICATION_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_P012_QUALIFICATION_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 P0-12 qualification UI E2E: set SHALL_V7_P012_QUALIFICATION_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w278p012.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w278-p012-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Qualification Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w278-p012-owner', email: 'w278-p012-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w278-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w278-p012-second', email: 'w278-p012-second@example.invalid',
  email_verified: true, name: 'V7 Qualification Live E2E Second', picture: 'https://example.invalid/w278-second.png',
});
const MIN = 60_000;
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
      verifiedAt: new Date().toISOString(), method: 'w278-p012-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w278-p012-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w278-p012-live-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w278_second';
  const userId = 'u_w278_second_owner';
  const workspaceId = 'w_w278_second';
  const projectId = 'p_w278_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W278 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w278-p012-second@example.invalid', 'W278 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W278 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W278 Second Project', 'greenfield', 'active');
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

test('V7 P0-12 Autonomy Qualification live E2E — real Chromium + temp loopback IdP runtime + injected v7Now clock: blocked default start, explicit start, tick/pause/observe, completed 30m < 1 day', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w278-p012-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-p012-qualification-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    browser: null,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port per scenario + injected v7Now clock', scenarios: {} },
    fixtures: {
      clock: 'injected v7Now clock advanced by the test only between manual Tick clicks — NOT real elapsed wall time',
      host: 'deterministic complete fact-shaped CPU/memory/swap/thermal/disk/power/battery fixture (v7HostResourceFacts)',
      backup: 'temp DB rows: backups(status=completed, ts=clock.now) + recovery_tests(result_json={ok:true}) seeded only for the enabled scenario',
      auth: 'real loopback test IdP + gate-verified owner session cookie',
      windows: 'real QUALIFICATION_WINDOWS from the merged pure qualificationRunner core',
    },
    screenshots: [],
    checks: {},
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'The v7Now clock is injected and advanced by the test; the completed 30m window is a fixture, NOT a real 30-minute or 14-day qualification run. qualificationDays shown 0.0208 is 30m/24h arithmetic, not real qualification evidence.',
      'Host facts and backup/recovery_tests rows are deterministic fixtures seeded in the temp runtime; no real host probe or real restore is performed.',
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
      { name: 'default-off', options: {}, seedBackup: false, windowId: '8h', expectBlocked: true },
      {
        name: 'enabled-createapp-options', seedBackup: true, windowId: '30m', expectBlocked: false,
        options: {
          v7HardwareEnforcement: true, v7UnifiedSpending: true, v7WatchdogAdmissionBlock: true,
          autoRunNightShift: true, v7HardwareUnload: true, v7EgressEnforcement: true,
          ollamaRuntime: { unloadModel: async () => ({ ok: true }) },
        },
      },
    ];

    for (const scenario of scenarios) {
      process.env.SHALL_OWNER_EMAIL = 'w278-p012-owner@shall.test';
      process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
      const scenarioEvidence = { startedAt: new Date().toISOString(), options: Object.keys(scenario.options), windowId: scenario.windowId, expectBlocked: scenario.expectBlocked };
      evidence.runtime.scenarios[scenario.name] = scenarioEvidence;
      const tempBase = mkdtempSync(join(tmpdir(), `shall-w278-qualification-ui-${scenario.name}-`));
      const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
      const port = await reserveLoopbackPort();
      const base = `http://127.0.0.1:${port}`;
      scenarioEvidence.port = port;
      let server = null; let runtime = null; let idp = null; let context = null;
      try {
        const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
        delete process.env.SHALL_V7_QUALIFICATION_TICK;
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
        scenarioEvidence.startClock = clock.now;
        const hostFacts = {
          cpuCount: 8, loadAverage1m: 1.2,
          totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
          memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
          thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
          power: { onAc: true, lowPowerMode: false }, battery: { present: false },
          host: { cpuModel: 'V7 Qualification Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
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
            .run('bk_w278_live', ts, 'fixture://w278-live-backup', JSON.stringify({ fixture: true }), 'sha256:w278-live', 'completed');
          runtime.db.prepare('INSERT INTO recovery_tests (id, backup_id, started_at, finished_at, result_json) VALUES (?,?,?,?,?)')
            .run('rt_w278_live', 'bk_w278_live', new Date(clock.now - 5000).toISOString(), ts, JSON.stringify({ ok: true, method: 'w278-live-fixture-restore' }));
        }
        await linkOwner(runtime, { subject: OWNER_USER.sub });
        const secondUserId = createSecondAccount(runtime);
        await linkOwner(runtime, { subject: SECOND_USER.sub, ownerUserId: secondUserId });
        server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
        await once(server, 'listening');

        // --- node-level owner-only proof with a VALID non-owner session ---
        const ownerCookie = await nodeSignIn(runtime.app);
        const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
        let apiRes = await runtime.app.request('http://localhost/api/v1/v7/qualification/status', { headers: { cookie: ownerCookie } });
        assert.equal(apiRes.status, 200, await apiRes.clone().text());
        apiRes = await runtime.app.request('http://localhost/api/v1/v7/qualification/status', { headers: { cookie: otherCookie } });
        assert.equal(apiRes.status, 403);
        assert.equal((await apiRes.json()).code, 'authz/route-not-wired');
        apiRes = await runtime.app.request('http://localhost/api/v1/v7/qualification/tick', {
          method: 'POST', headers: { cookie: otherCookie, 'content-type': 'application/json' }, body: JSON.stringify({ runId: 'x' }),
        });
        assert.equal(apiRes.status, 403);
        apiRes = await runtime.app.request('http://localhost/api/v1/v7/qualification/status');
        assert.equal(apiRes.status, 401);
        scenarioEvidence.ownerOnly = { ownerGet: 200, nonOwnerGet: 403, nonOwnerPost: 403, signedOutGet: 401 };

        // --- real browser: sign in through the loopback IdP, open V7 Controls ---
        context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const scenarioErrors = { console: [], page: [], server: [], failed: [] };
        const qualificationRequests = [];
        page.on('request', (req) => { if (new URL(req.url()).pathname.includes('/qualification')) qualificationRequests.push(`${req.method()} ${new URL(req.url()).pathname}`); });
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
        // Fake-clock fixture only (same adaptation as
        // v7-p012-qualification-runtime-independent.test.js): the browser
        // session is minted on the real auth clock with a 30m idle TTL, while
        // qualification readiness/policy time is the injected v7Now clock this
        // test advances to +35m. From bdfcb8b5 the continuing readiness gate
        // (SW-376 F1) re-checks identity on every tick and correctly reports
        // `readiness_invalid:identity_session_expired` once the injected clock
        // passes the session's real-clock idle expiry, even though the auth
        // gate still accepts the cookie. A real owner ticking a live window has
        // a live session; extend the temp runtime's session TTLs so the
        // identity readiness observation stays valid for the whole window.
        {
          const DAY_MS = 24 * 60 * 60 * 1000;
          const far = new Date(clock.now + 365 * DAY_MS).toISOString();
          runtime.db.prepare('UPDATE shall_account_sessions SET idle_ttl_ms = ?, idle_expires_at = ?, absolute_expires_at = ?')
            .run(365 * DAY_MS, far, far);
        }

        await page.locator('#v3-account-gear').click();
        await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
        await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
        await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
        await page.waitForSelector('#v3-settings-v7-body [data-v7q-refresh]', { state: 'attached', timeout: 30000 });
        // Bring the V7 Controls card to the top of the Settings view.
        await page.locator('#v3-settings-search').fill('v7 controls');
        await page.waitForFunction(() => {
          const card = document.querySelector('[data-settings-card="v7-controls"]');
          return card && !card.hasAttribute('hidden');
        }, null, { timeout: 10000 });
        await page.locator('#v3-settings-search-clear').click();
        await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-controls"]')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
        await page.locator('[data-v7-settings-nav="v7-controls"]').click();
        await settleNetwork(page);
        await sleep(150);

        const scrollToSection = async (selector) => {
          // Same approach as the w274 readiness live E2E: move the real
          // scroll container (#v3-view) with scroll-behavior forced to auto so
          // the jump is immediate and deterministic on both viewport sizes.
          await page.evaluate((targetSelector) => {
            const view = document.querySelector('#v3-view');
            const target = document.querySelector(targetSelector);
            if (view && target) {
              const previous = view.style.scrollBehavior;
              view.style.scrollBehavior = 'auto';
              view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
              view.style.scrollBehavior = previous;
            } else if (target) {
              target.scrollIntoView({ block: 'start' });
            }
            window.scrollTo(0, 0);
          }, selector);
          await sleep(150);
          const visible = await page.evaluate((targetSelector) => {
            const target = document.querySelector(targetSelector);
            if (!target) return false;
            const rect = target.getBoundingClientRect();
            return rect.top >= -1 && rect.top < window.innerHeight;
          }, selector);
          if (!visible) {
            const diag = await page.evaluate((targetSelector) => {
              const target = document.querySelector(targetSelector);
              if (!target) return { found: false };
              const rect = target.getBoundingClientRect();
              const view = document.querySelector('#v3-view');
              return {
                found: true, top: rect.top, bottom: rect.bottom, innerHeight: window.innerHeight, scrollY: window.scrollY,
                view: view ? { top: view.getBoundingClientRect().top, scrollTop: view.scrollTop, scrollHeight: view.scrollHeight, clientHeight: view.clientHeight } : null,
              };
            }, selector);
            assert.fail(`${selector} is scrolled into view for the screenshot: ${JSON.stringify(diag)}`);
          }
        };
        const shot = async (name) => {
          if (!screenshotDir) return;
          mkdirSync(screenshotDir, { recursive: true });
          await page.screenshot({ path: join(screenshotDir, name) });
          evidence.screenshots.push(name);
        };

        // On demand: before the owner clicks there is no qualification view and
        // no qualification request was made during the pinned controls load.
        const before = await page.evaluate(() => ({
          view: Boolean(document.querySelector('[data-v7q-view="1"]')),
          empty: Boolean(document.querySelector('[data-v7-empty="qualification"]')),
          button: Boolean(document.querySelector('[data-v7q-refresh]')),
        }));
        assert.equal(before.view, false, 'qualification is not auto-loaded');
        assert.equal(before.empty, true);
        assert.equal(before.button, true);
        assert.equal(qualificationRequests.length, 0, 'no qualification request before the owner clicks Check');

        const [statusResponse] = await Promise.all([
          page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/status' && res.request().method() === 'GET', { timeout: 30000 }),
          page.locator('[data-v7q-refresh]').click(),
        ]);
        assert.equal(statusResponse.status(), 200);
        await page.waitForSelector('[data-v7q-view="1"]', { state: 'visible', timeout: 20000 });
        await page.waitForFunction(() => document.querySelectorAll('[data-v7q-window]').length === 6, null, { timeout: 20000 });

        const loadedUi = await page.evaluate(() => ({
          days: document.querySelector('[data-v7q-qualification-days]')?.getAttribute('data-v7q-qualification-days'),
          daysText: document.querySelector('[data-v7q-qualification-days]')?.textContent || '',
          windows: document.querySelectorAll('[data-v7q-window]').length,
          tickEnabled: document.querySelector('[data-v7q-tick-enabled]')?.getAttribute('data-v7q-tick-enabled'),
          plansEmpty: Boolean(document.querySelector('[data-v7q-empty-plans="1"]')),
          createForm: Boolean(document.querySelector('[data-v7q-create-form="1"]')),
          honesty: document.querySelector('[data-v7q-honesty-note]')?.innerText || '',
          rawSchemaText: document.body.innerText.includes('"schema":'),
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        }));
        assert.equal(loadedUi.days, '0');
        assert.match(loadedUi.daysText, /0 days/);
        assert.equal(loadedUi.windows, 6);
        assert.equal(loadedUi.tickEnabled, 'false');
        assert.equal(loadedUi.plansEmpty, true);
        assert.equal(loadedUi.createForm, true);
        assert.match(loadedUi.honesty, /0\.0208 days/);
        assert.equal(loadedUi.rawSchemaText, false, 'no raw JSON dump in the DOM');
        assert.equal(loadedUi.overflow, false, 'desktop: no horizontal overflow');

        // Create the synthetic draft plan through the real UI form.
        await page.locator('#v7q-window').selectOption(scenario.windowId);
        await page.locator('#v7q-build').fill('build-w278-live');
        await page.locator('#v7q-scope').fill('w278 live synthetic disposable fixture');
        await page.locator('#v7q-ack').check();
        const [createResponse] = await Promise.all([
          page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/plans' && res.request().method() === 'POST', { timeout: 30000 }),
          page.locator('[data-v7q-create]').click(),
        ]);
        assert.equal(createResponse.status(), 201);
        await page.waitForSelector('[data-v7q-detail="1"]', { state: 'visible', timeout: 20000 });
        await page.waitForFunction(() => document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status') === 'not_started', null, { timeout: 20000 });

        const draftUi = await page.evaluate(() => ({
          status: document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status'),
          runId: document.querySelector('[data-v7q-run-id]')?.textContent || '',
          startButton: Boolean(document.querySelector('[data-v7q-start]')),
          wall: document.querySelector('[data-v7q-elapsed-wall]')?.getAttribute('data-v7q-elapsed-wall'),
          startReadiness: Boolean(document.querySelector('[data-v7q-start-readiness="1"]')),
          notices: document.querySelector('[data-v7q-action-notice]')?.innerText || '',
        }));
        assert.equal(draftUi.status, 'not_started');
        assert.ok(draftUi.runId.length > 0);
        assert.equal(draftUi.startButton, true);
        assert.equal(draftUi.wall, '0');
        assert.equal(draftUi.startReadiness, true);
        assert.match(draftUi.notices, /NOT been started/);
        scenarioEvidence.runId = draftUi.runId;

        if (scenario.expectBlocked) {
          // Explicit Start on default readiness → real 409 with a visible remedy.
          page.once('dialog', (dialog) => dialog.accept());
          const [startResponse] = await Promise.all([
            page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/start' && res.request().method() === 'POST', { timeout: 30000 }),
            page.locator('[data-v7q-start]').click(),
          ]);
          assert.equal(startResponse.status(), 409, 'default-off unattended window start is refused by the runtime');
          await page.waitForSelector('[data-v7q-blockers="action"]', { state: 'visible', timeout: 20000 });
          const blockedUi = await page.evaluate(() => ({
            status: document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status'),
            blockerCodes: [...document.querySelectorAll('[data-v7q-blocker]')].map((el) => el.getAttribute('data-v7q-blocker')),
            blockerText: document.querySelector('[data-v7q-blockers="action"]')?.innerText || '',
            wall: document.querySelector('[data-v7q-elapsed-wall]')?.getAttribute('data-v7q-elapsed-wall'),
            runId: document.querySelector('[data-v7q-run-id]')?.textContent || '',
          }));
          assert.equal(blockedUi.status, 'not_started', 'refused start never paints running');
          assert.ok(blockedUi.blockerCodes.includes('unattended_not_allowed'), 'unattended blocker is shown');
          assert.match(blockedUi.blockerText, /Remedy:/);
          assert.match(blockedUi.blockerText, /Enable the mandatory protections, re-evaluate readiness and retry\./);
          assert.equal(blockedUi.wall, '0', 'refused start adds no elapsed time');
          const daysAfterBlocked = await page.locator('[data-v7q-qualification-days]').getAttribute('data-v7q-qualification-days');
          assert.equal(daysAfterBlocked, '0');
          await scrollToSection('[data-v7-section="qualification"]');
          await shot('v7-p012-qualification-default-off-blocked-desktop.png');
          await page.setViewportSize({ width: 390, height: 844 });
          await sleep(200);
          const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
          assert.equal(mobileOverflow, false, 'mobile: no horizontal overflow');
          await scrollToSection('[data-v7q-blockers="action"]');
          await shot('v7-p012-qualification-default-off-blocked-mobile.png');
          await page.setViewportSize({ width: 1440, height: 900 });
          await sleep(200);
          scenarioEvidence.result = { blocked: true, blockerCodes: blockedUi.blockerCodes, wall: blockedUi.wall, qualificationDays: daysAfterBlocked, mobileOverflow };
        } else {
          // Explicit Start with enabled readiness + fresh backup evidence.
          page.once('dialog', (dialog) => dialog.accept());
          const [startResponse] = await Promise.all([
            page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/start' && res.request().method() === 'POST', { timeout: 30000 }),
            page.locator('[data-v7q-start]').click(),
          ]);
          assert.equal(startResponse.status(), 200, `enabled explicit start: ${await startResponse.text()}`);
          await page.waitForFunction(() => document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status') === 'running', null, { timeout: 20000 });
          await page.waitForSelector('[data-v7q-tick]', { state: 'visible', timeout: 20000 });
          const t0 = clock.now;
          scenarioEvidence.startClock = t0;
          assert.equal(await page.locator('[data-v7q-elapsed-wall]').getAttribute('data-v7q-elapsed-wall'), '0');

          // Move the injected clock WITHOUT ticking → the painted elapsed must not move.
          clock.now = t0 + 4 * MIN;
          await sleep(300);
          assert.equal(await page.locator('[data-v7q-elapsed-wall]').getAttribute('data-v7q-elapsed-wall'), '0', 'page never fakes elapsed before a tick');

          const tickTo = async (atMs) => {
            clock.now = atMs;
            const [resp] = await Promise.all([
              page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/tick' && res.request().method() === 'POST', { timeout: 30000 }),
              page.locator('[data-v7q-tick]').click(),
            ]);
            assert.equal(resp.status(), 200, `tick at +${Math.round((atMs - t0) / MIN)}m failed`);
            await page.waitForFunction((expected) => document.querySelector('[data-v7q-elapsed-wall]')?.getAttribute('data-v7q-elapsed-wall') === String(expected), atMs - t0, { timeout: 20000 });
          };
          const observeAt = async (checkpointId, atMs) => {
            clock.now = atMs;
            const [resp] = await Promise.all([
              page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/observe' && res.request().method() === 'POST', { timeout: 30000 }),
              page.locator(`[data-v7q-observe="${checkpointId}"]`).click(),
            ]);
            assert.equal(resp.status(), 200, `observe ${checkpointId} failed`);
            await page.waitForFunction((cp) => document.querySelector(`[data-v7q-checkpoint="${cp}"]`)?.getAttribute('data-v7q-checkpoint-status') === 'observed', checkpointId, { timeout: 20000 });
          };

          // +4m tick → 4m wall + active, then Pause for 5m (not active).
          await tickTo(t0 + 4 * MIN);
          assert.equal(await page.locator('[data-v7q-elapsed-active]').getAttribute('data-v7q-elapsed-active'), String(4 * MIN));
          await scrollToSection('[data-v7q-detail="1"]');
          await shot('v7-p012-qualification-enabled-running-desktop.png');
          await page.setViewportSize({ width: 390, height: 844 });
          await sleep(200);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'mobile: no horizontal overflow (running)');
          await scrollToSection('[data-v7q-detail="1"]');
          await shot('v7-p012-qualification-enabled-running-mobile.png');
          await page.setViewportSize({ width: 1440, height: 900 });
          await sleep(200);

          page.once('dialog', (dialog) => dialog.accept());
          const [pauseResponse] = await Promise.all([
            page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/pause' && res.request().method() === 'POST', { timeout: 30000 }),
            page.locator('[data-v7q-pause]').click(),
          ]);
          assert.equal(pauseResponse.status(), 200);
          await page.waitForFunction(() => document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status') === 'paused', null, { timeout: 20000 });
          await tickTo(t0 + 9 * MIN); // paused tick: wall 9m, paused 5m, active 4m
          const pausedUi = await page.evaluate(() => ({
            wall: document.querySelector('[data-v7q-elapsed-wall]')?.getAttribute('data-v7q-elapsed-wall'),
            active: document.querySelector('[data-v7q-elapsed-active]')?.getAttribute('data-v7q-elapsed-active'),
            paused: document.querySelector('[data-v7q-elapsed-paused]')?.getAttribute('data-v7q-elapsed-paused'),
            status: document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status'),
          }));
          assert.equal(pausedUi.wall, String(9 * MIN));
          assert.equal(pausedUi.active, String(4 * MIN), 'paused time is not active');
          assert.equal(pausedUi.paused, String(5 * MIN));
          assert.equal(pausedUi.status, 'paused');

          // Resume and observe the three checkpoints as they become due.
          const [resumeResponse] = await Promise.all([
            page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/v7/qualification/resume' && res.request().method() === 'POST', { timeout: 30000 }),
            page.locator('[data-v7q-resume]').click(),
          ]);
          assert.equal(resumeResponse.status(), 200);
          await page.waitForFunction(() => document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status') === 'running', null, { timeout: 20000 });

          await tickTo(t0 + 14 * MIN);
          await page.waitForSelector('[data-v7q-observe="30m-cp-01"]', { state: 'visible', timeout: 20000 });
          await observeAt('30m-cp-01', t0 + 14 * MIN);
          await tickTo(t0 + 19 * MIN);
          await tickTo(t0 + 24 * MIN);
          await page.waitForSelector('[data-v7q-observe="30m-cp-02"]', { state: 'visible', timeout: 20000 });
          await observeAt('30m-cp-02', t0 + 24 * MIN);
          await tickTo(t0 + 29 * MIN);
          await tickTo(t0 + 34 * MIN);
          await page.waitForSelector('[data-v7q-observe="30m-cp-03"]', { state: 'visible', timeout: 20000 });
          await observeAt('30m-cp-03', t0 + 34 * MIN);
          const beforeFinish = await page.evaluate(() => ({
            status: document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status'),
            complete: document.querySelector('[data-v7q-summary]')?.getAttribute('data-v7q-summary-complete'),
            active: document.querySelector('[data-v7q-elapsed-active]')?.getAttribute('data-v7q-elapsed-active'),
          }));
          assert.notEqual(beforeFinish.status, 'completed', 'all checkpoints before 30m active is not complete');
          assert.equal(beforeFinish.complete, 'false');
          // +35m tick → active 30m, wall 35m, all checkpoints observed → completed.
          await tickTo(t0 + 35 * MIN);
          await page.waitForFunction(() => document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status') === 'completed', null, { timeout: 20000 });
          const completedUi = await page.evaluate(() => ({
            status: document.querySelector('[data-v7q-plan-status]')?.getAttribute('data-v7q-plan-status'),
            complete: document.querySelector('[data-v7q-summary]')?.getAttribute('data-v7q-summary-complete'),
            days: document.querySelector('[data-v7q-qualification-days]')?.getAttribute('data-v7q-qualification-days'),
            daysText: document.querySelector('[data-v7q-qualification-days]')?.textContent || '',
            wall: document.querySelector('[data-v7q-elapsed-wall]')?.getAttribute('data-v7q-elapsed-wall'),
            active: document.querySelector('[data-v7q-elapsed-active]')?.getAttribute('data-v7q-elapsed-active'),
            paused: document.querySelector('[data-v7q-elapsed-paused]')?.getAttribute('data-v7q-elapsed-paused'),
            text: document.querySelector('[data-v7q-view="1"]')?.innerText || '',
            observationCount: [...document.querySelectorAll('[data-v7q-checkpoint-status="observed"]')].length,
            tickButton: Boolean(document.querySelector('[data-v7q-tick]')),
            rawSchemaText: document.body.innerText.includes('"schema":'),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          }));
          assert.equal(completedUi.status, 'completed');
          assert.equal(completedUi.complete, 'true');
          assert.equal(completedUi.days, String(30 / 1440));
          assert.ok(Number(completedUi.days) < 1, '30m qualification window is less than one qualification day');
          assert.match(completedUi.daysText, /0\.0208 days/);
          assert.doesNotMatch(completedUi.daysText, /^1 day/);
          assert.equal(completedUi.wall, String(35 * MIN));
          assert.equal(completedUi.active, String(30 * MIN));
          assert.equal(completedUi.paused, String(5 * MIN));
          assert.match(completedUi.text, /1 completed window\(s\) · 30 min completed wall time/);
          assert.equal(completedUi.observationCount, 3);
          assert.equal(completedUi.tickButton, false, 'terminal completed run has no tick button');
          assert.equal(completedUi.rawSchemaText, false);
          assert.equal(completedUi.overflow, false);

          await scrollToSection('[data-v7-section="qualification"]');
          await shot('v7-p012-qualification-enabled-completed-desktop.png');
          await page.setViewportSize({ width: 390, height: 844 });
          await sleep(200);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'mobile: no horizontal overflow (completed)');
          await scrollToSection('[data-v7q-qualification-days]');
          await shot('v7-p012-qualification-enabled-completed-mobile.png');
          await page.setViewportSize({ width: 1440, height: 900 });
          await sleep(200);
          scenarioEvidence.result = {
            blocked: false, status: completedUi.status, complete: completedUi.complete,
            qualificationDays: completedUi.days, qualificationDaysText: completedUi.daysText,
            wallMs: Number(completedUi.wall), activeMs: Number(completedUi.active), pausedMs: Number(completedUi.paused),
            checkpointsObserved: completedUi.observationCount,
          };
        }

        // No unexpected server/page errors (the known Settings updates-status
        // 503 baseline is tolerated exactly like the w274/w220 live E2Es).
        const baselineUpdates = scenarioErrors.server.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
        // The default-off scenario DELIBERATELY triggers a 409 start refusal.
        const expectedBlockedStart = scenario.expectBlocked
          ? scenarioErrors.server.filter((line) => /^409 .*\/api\/v1\/v7\/qualification\/start$/.test(line))
          : [];
        const unexpectedServer = scenarioErrors.server.filter((line) => !baselineUpdates.includes(line) && !expectedBlockedStart.includes(line));
        assert.deepEqual(unexpectedServer, [], `no unexpected server errors (${scenario.name})`);
        assert.deepEqual(scenarioErrors.page, [], `no page errors (${scenario.name})`);
        assert.deepEqual(scenarioErrors.failed, [], `no failed requests (${scenario.name})`);
        const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
        const allowedConsole = [baselineConsole];
        if (scenario.expectBlocked) allowedConsole.push('Failed to load resource: the server responded with a status of 409 (Conflict)');
        const unexpectedConsole = scenarioErrors.console.filter((text) => !allowedConsole.includes(text));
        assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors (${scenario.name})`);

        scenarioEvidence.ok = true;
        await context.close(); context = null;
      } finally {
        try { if (context) await context.close(); } catch { /* best effort */ }
        try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
        try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
        try { runtime?.db?.close?.(); } catch { /* best effort */ }
        try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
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
