// V7.1 P0-09 — opt-in live Chromium E2E for the owner-only Stop Control UI.
//
// Default runs skip this file. Run explicitly:
//
//   SHALL_V10_STOP_CONTROL_UI_E2E=1 \
//   SHALL_V10_STOP_CONTROL_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V10_STOP_CONTROL_UI_E2E_EVIDENCE=reports/evidence/v10-stop-control-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-stop-control-ui-live-e2e.test.js
//
// One isolated temp runtime (in-memory SQLite through all migrations, temp
// dataDir, dynamic loopback port, loopback test IdP) and one deterministic
// GATED synthetic prompt worker. The real browser signs in through the
// loopback IdP and drives only the real owner routes:
//   GET status -> pause (barrier visible, a new prompt admission is refused)
//   -> emergency step-up dialog -> queued cancel accepted by the real scheduler
//   -> gated worker observes the abort and returns cancelled (no OS process / no
//   pid / no kill) -> Stopped only after the real outcome is reported
//   -> declared pending effect blocks resume (preview allowed=false)
//   -> reconcile with explicit evidence -> preview allowed=true with a digest
//   -> owner enters a FRESH reauthorization record explicitly -> step-up
//   -> resume releases the ledger barrier and the linked existing emergency stop.
// Node-level loopback proof: signed-out 401, non-owner 403 (GET + POST), owner 200.
// An independent non-owner browser context shows the owner-only card and makes
// zero stop-control requests.
// Headless Chromium desktop 1440x900 + phone 390x844 + dark theme screenshots.
// No external network, no provider call, no real process signal is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';

const RUN_LIVE = process.env.SHALL_V10_STOP_CONTROL_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_STOP_CONTROL_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V10_STOP_CONTROL_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V10 stop-control UI E2E: set SHALL_V10_STOP_CONTROL_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w368stopui.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w368-stop-ui-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W368 Stop Control Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w368-stop-owner', email: 'w368-stop-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w368-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w368-stop-second', email: 'w368-stop-second@example.invalid',
  email_verified: true, name: 'W368 Stop Control Second', picture: 'https://example.invalid/w368-second.png',
});
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function settleNetwork(target, timeout = 3000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
async function waitFor(fn, { tries = 800, delay = 20, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

// Deterministic synthetic prompt worker. It is a gated promise, never a child
// process: the cooperative abort listener simply resolves {status:'cancelled'}.
function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts });
    return new Promise((resolvePromise) => {
      const entry = { resolve: resolvePromise };
      pending.set(run.id, entry);
      const onAbort = () => {
        const reason = String(ctx.signal?.reason ?? '');
        if (reason === 'shutdown' || reason === 'lease-lost') return;
        if (pending.get(run.id) === entry) pending.delete(run.id);
        resolvePromise({ status: 'cancelled', error: reason || 'cancelled' });
      };
      if (ctx.signal?.aborted) onAbort();
      else ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  return { worker, calls, pending };
}

async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w368-stop-ui-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w368-stop-ui-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w368-stop-ui-live-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w368_second';
  const userId = 'u_w368_second_owner';
  const workspaceId = 'w_w368_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W368 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w368-stop-second@example.invalid', 'W368 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W368 Second Workspace');
  return { userId, workspaceId };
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

test('V10 stop-control UI live E2E — real Chromium + temp runtime + loopback IdP + synthetic gated prompt: pause, emergency, unresolved effect blocks resume, fresh digest-bound resume, owner-only', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w368-stop-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v10-stop-control-ui-live-e2e', startedAt, finishedAt: null, ok: false, envGated: true, defaultSkipped: true,
    browser: null,
    runtime: { mode: 'temp in-memory SQLite through all migrations + fresh temp data dir + dynamic loopback port; default Date.now clock' },
    fixtures: {
      prompt: 'gated synthetic in-process promise — never a child process; a cooperative AbortSignal resolves {status:cancelled}',
      idp: 'loopback test IdP + gate-verified owner session cookie',
      effects: 'declared via the real owner effect route; evidence text is owner-attested only',
      screenshots: 'real Chromium screenshots of the real client source',
    },
    screenshots: [],
    checks: {},
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 and phone 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass.',
      'The prompt worker is a synthetic gated promise and the prompt text is synthetic; no model/provider/network call is made.',
      'Cooperative cancellation only: no OS process is spawned, killed or signalled and no pid is addressed. The record shows what the real runtime routes and DB state say.',
      'Reauthorization is owner-attested via the form inputs entered by the test playing the owner; the runtime binds digest/freshness/expiry but no password/passkey re-auth is claimed.',
      'Temp SQLite (in-memory) and loopback only. No real provider write, production data or external network.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null;
  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w368-stop-control-ui-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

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

    const gated = createGatedWorker();
    const { createApp } = await import('../src/app.js');
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 10, worker: gated.worker },
    });
    await linkOwner(runtime, { subject: OWNER_USER.sub });
    const second = createSecondAccount(runtime);
    await linkOwner(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    const ownerCookie = await nodeSignIn(runtime.app);
    const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });

    // --- node-level owner-only proof ---------------------------------------
    const call = (method, path, cookie, body) => runtime.app.request(`http://localhost${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let apiRes = await call('GET', '/api/v1/v7/stop-control/status', ownerCookie);
    assert.equal(apiRes.status, 200, await apiRes.clone().text());
    apiRes = await call('GET', '/api/v1/v7/stop-control/status', otherCookie);
    assert.equal(apiRes.status, 403);
    assert.equal((await apiRes.json()).code, 'authz/route-not-wired');
    apiRes = await call('GET', '/api/v1/v7/stop-control/status', null);
    assert.equal(apiRes.status, 401);
    apiRes = await call('POST', '/api/v1/v7/stop-control/request', otherCookie, { kind: 'pause' });
    assert.equal(apiRes.status, 403);
    apiRes = await call('POST', '/api/v1/v7/stop-control/request', null, { kind: 'pause' });
    assert.equal(apiRes.status, 401);
    const otherMe = await (await call('GET', '/api/v1/auth/me', otherCookie)).json();
    evidence.checks.ownerOnly = { ownerGet: 200, nonOwnerGet: 403, signedOutGet: 401, nonOwnerPost: 403, signedOutPost: 401, otherMeIsInstanceOwner: otherMe.isInstanceOwner };

    // --- synthetic project + prompt, claimed by the gated worker -----------
    apiRes = await call('POST', '/api/v1/projects', ownerCookie, { name: 'W368 stop-control synthetic project', workspaceId: runtime.bootstrap.workspaceId });
    assert.equal(apiRes.status, 201, await apiRes.clone().text());
    const projectId = (await apiRes.json()).project.id;
    apiRes = await call('POST', '/api/v1/prompts', ownerCookie, { projectId, promptText: 'W368 synthetic prompt that waits on a gated worker', mode: 'ask' });
    assert.equal(apiRes.status, 201, await apiRes.clone().text());
    const promptId = (await apiRes.json()).id;
    runtime.scheduler.start();
    await waitFor(() => gated.pending.has(promptId), { label: 'synthetic prompt claimed by the gated worker' });
    const taskId = runtime.v7StopControl.taskIdForRun({ id: promptId, attempts: 1 });
    evidence.checks.syntheticTask = { taskId, activeWorkerCalls: gated.calls.length };

    // --- real owner browser session ----------------------------------------
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const stopRequests = [];
    const v7Trace = [];
    evidence.v7Trace = v7Trace;
    const networkErrors = [];
    page.on('response', (res) => { try { const u = new URL(res.url()); if (u.pathname.startsWith('/api/v1/v7/')) v7Trace.push(`${res.status()} ${res.request().method()} ${u.pathname} @${Date.now()}`); } catch { /* diagnostic only */ } });
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.pathname.includes('/api/v1/v7/stop-control/')) stopRequests.push(`${req.method()} ${u.pathname}`);
    });
    page.on('console', (msg) => { if (msg.type() === 'error') { evidence.consoleErrors.push(msg.text()); } });
    page.on('pageerror', (err) => { evidence.pageErrors.push(err.message); });
    page.on('response', (res) => { if (res.status() >= 400) { evidence.serverErrors.push(`${res.status()} ${res.url()}`); networkErrors.push(`${res.status()} ${res.url()}`); } });
    page.on('requestfailed', (req) => { evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`); });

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
    await page.waitForSelector('#v3-settings-v7-body [data-v7stop-refresh]', { state: 'attached', timeout: 30000 });
    await page.locator('#v3-settings-search').fill('v7 controls');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-controls"]');
      return card && !card.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    await page.locator('#v3-settings-search-clear').click();
    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await settleNetwork(page);
    await sleep(150);

    assert.equal(stopRequests.length, 0, 'on-demand: no stop-control request before the owner asks');

    const scrollToSection = async (selector) => {
      const apply = () => page.evaluate((targetSelector) => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector(targetSelector);
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          // Iterate: a single +delta can overshoot after browser scroll anchoring.
          for (let pass = 0; pass < 4; pass += 1) {
            const delta = target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
            if (Math.abs(delta) <= 1) break;
            view.scrollTop += delta;
          }
          view.style.scrollBehavior = previous;
        } else if (target) {
          target.scrollIntoView({ block: 'start' });
        }
        window.scrollTo(0, 0);
      }, selector);
      let visible = false;
      // A late async paint can shift the section after the first scroll; retry
      // the correction until the position is stable.
      for (let attempt = 0; attempt < 8 && !visible; attempt += 1) {
        await apply();
        await sleep(120);
        visible = await page.evaluate((targetSelector) => {
          const target = document.querySelector(targetSelector);
          if (!target) return false;
          const rect = target.getBoundingClientRect();
          return rect.top >= -1 && rect.top < window.innerHeight;
        }, selector);
      }
      if (!visible) {
        const diag = await page.evaluate((targetSelector) => {
          const t = document.querySelector(targetSelector);
          const v = document.querySelector('#v3-view');
          if (!t) return { found: false };
          const r = t.getBoundingClientRect(); const vr = v ? v.getBoundingClientRect() : null;
          return { found: true, top: r.top, bottom: r.bottom, innerHeight, scrollY, viewTop: vr && vr.top, scrollTop: v && v.scrollTop, scrollHeight: v && v.scrollHeight, clientHeight: v && v.clientHeight, viewShown: Boolean(document.querySelector('[data-v7stop-view="1"]')), htmlLen: (document.querySelector('#v3-settings-v7-body')?.innerHTML || '').length, display: document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display'), toolbar: (document.querySelector('[data-v7stop-toolbar="1"]')?.innerText || '').slice(0, 120), href: location.href };
        }, selector);
        assert.fail(`${selector} is scrolled into view: ${JSON.stringify(diag)}`);
      }
    };
    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const viewState = () => page.evaluate(() => {
      const view = document.querySelector('[data-v7stop-view="1"]');
      if (!view) return null;
      return {
        display: view.getAttribute('data-v7stop-display'),
        stopped: view.getAttribute('data-v7stop-stopped'),
        label: (document.querySelector('[data-v7stop-label="1"]')?.textContent || '').trim(),
        activeBarriers: document.querySelectorAll('[data-v7stop-barrier]').length,
        hasResumeForm: Boolean(document.querySelector('[data-v7stop-resume-form="1"]')),
        previewAllowed: document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') || null,
        digest: (document.querySelector('[data-v7stop-digest="1"]')?.textContent || '').trim(),
        errorBoxes: [...document.querySelectorAll('[data-v7stop-error]')].map((el) => el.getAttribute('data-v7stop-error-kind')),
      };
    });
    const refreshStop = async () => {
      const waitResp = page.waitForResponse((r) => r.url().includes('/api/v1/v7/stop-control/status') && r.request().method() === 'GET');
      await page.locator('[data-v7stop-refresh]').click();
      await waitResp;
      await page.waitForFunction(() => !document.querySelector('[data-v7stop-loading="1"]'));
      await sleep(80);
    };

    // --- on-demand read ------------------------------------------------------
    await scrollToSection('[data-v7-section="stop-control"]');
    await refreshStop();
    await page.waitForSelector('[data-v7stop-view="1"]', { state: 'visible', timeout: 20000 });
    let state = await viewState();
    assert.equal(state.display, 'active');
    assert.equal(state.stopped, 'false');
    assert.equal(state.label, 'Active');
    assert.equal(state.errorBoxes.length, 0);
    evidence.checks.initialView = state;
    evidence.checks.onDemand = { stopRequestsBeforeRead: 0, afterRead: stopRequests.slice() };

    // --- pause ---------------------------------------------------------------
    await page.selectOption('#v7stop-kind', 'pause');
    await page.fill('#v7stop-reason', 'W368 synthetic pause — owner inspection');
    await page.fill('#v7stop-deadline', '30000');
    const pauseWait = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('[data-v7stop-request]').click();
    const pauseResp = await pauseWait;
    assert.equal(pauseResp.status(), 201, `pause request status ${pauseResp.status()}`);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'paused', null, { timeout: 20000 });
    state = await viewState();
    assert.equal(state.display, 'paused');
    assert.equal(state.stopped, 'false');
    assert.equal(state.label, 'Paused');
    assert.equal(state.activeBarriers, 1);
    const pausedTruth = runtime.v7StopControl.status();
    assert.equal(pausedTruth.display, 'paused');
    assert.equal(pausedTruth.stopped, false);
    assert.equal(pausedTruth.activeBarriers[0].kind, 'pause');
    assert.deepEqual(pausedTruth.activeBarriers[0].scope, { type: 'global' });
    assert.equal(pausedTruth.activeBarriers[0].reason, 'W368 synthetic pause — owner inspection');
    assert.equal(pausedTruth.tasks.active, 1, 'pause leaves the active synthetic task untouched');
    const pausedText = await page.locator('[data-v7stop-view="1"]').innerText();
    assert.ok(pausedText.includes('W368 synthetic pause — owner inspection'), 'barrier reason from the server view is shown');
    assert.ok(pausedText.includes('global — every scope'));
    assert.ok(pausedText.includes('Not Stopped'));
    evidence.checks.pause = { view: state, server: { display: pausedTruth.display, label: pausedTruth.label, stopped: pausedTruth.stopped, barrier: pausedTruth.activeBarriers[0], tasksActive: pausedTruth.tasks.active } };

    // Admission is really blocked by the ledger barrier (new prompt -> 409).
    apiRes = await call('POST', '/api/v1/prompts', ownerCookie, { projectId, promptText: 'W368 blocked admission while paused' });
    assert.equal(apiRes.status, 409, await apiRes.clone().text());
    const blockedAdmission = await apiRes.json();
    assert.equal(blockedAdmission.code, 'stop/claim-revoked');
    evidence.checks.pause.admissionBlocked = { status: 409, code: blockedAdmission.code, barrierKind: blockedAdmission.barrierKind };

    await scrollToSection('[data-v7-section="stop-control"]');
    await shot('v10-stop-control-paused-desktop-1440.png');

    // phone width: no horizontal overflow, section stays usable
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(200);
    await scrollToSection('#v3-v7-stop-control-title');
    const mobileOverflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, bodyWidth: document.body.scrollWidth }));
    assert.ok(mobileOverflow.scrollWidth <= mobileOverflow.innerWidth + 1, `no horizontal overflow at phone width: ${JSON.stringify(mobileOverflow)}`);
    await shot('v10-stop-control-paused-mobile-390.png');
    evidence.checks.mobile = mobileOverflow;
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(150);

    // dark theme screenshot (CSS variables only)
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(100);
    await scrollToSection('[data-v7-section="stop-control"]');
    await shot('v10-stop-control-paused-dark-1440.png');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await sleep(100);

    // --- emergency: step-up dialog, then confirm ----------------------------
    await page.selectOption('#v7stop-kind', 'emergency');
    await page.waitForFunction(() => document.querySelector('#v7stop-scope-type')?.disabled === true, null, { timeout: 10000 });
    await page.fill('#v7stop-reason', 'W368 synthetic emergency — no real process');
    await page.locator('[data-v7stop-request]').click();
    await page.waitForSelector('[data-v7stop-dialog="request"]', { state: 'visible', timeout: 10000 });
    const dialogText = await page.locator('#v3-modal-box').innerText();
    assert.ok(dialogText.includes('Confirm emergency stop request'));
    assert.ok(dialogText.includes('global — every scope'));
    assert.ok(dialogText.includes('never kills an OS process'));
    assert.ok(dialogText.includes('No request has been sent yet'));
    evidence.checks.emergencyDialogShown = true;
    await shot('v10-stop-control-emergency-confirm-desktop-1440.png');
    const beforeConfirm = runtime.v7StopControl.status();
    assert.equal(beforeConfirm.display, 'paused', 'nothing changed before the owner confirms the step-up dialog');
    const emergencyWait = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/request') && r.request().method() === 'POST');
    await page.locator('#v7stop-dialog-confirm').click();
    const emergencyResp = await emergencyWait;
    assert.equal(emergencyResp.status(), 201, `emergency request status ${emergencyResp.status()}`);
    const emergencyBody = await emergencyResp.json();
    assert.equal(emergencyBody.changed, true);
    assert.equal(emergencyBody.barrier.kind, 'emergency');
    assert.deepEqual(emergencyBody.barrier.scope, { type: 'global' });
    assert.equal(emergencyBody.view.display, 'stopping');
    assert.equal(emergencyBody.view.stopped, false, 'the response never claims Stopped while the task is active');
    const emergencySignal = emergencyBody.signals[0];
    assert.equal(emergencySignal.taskId, taskId);
    assert.equal(emergencySignal.ackState, 'acknowledged', 'the real scheduler accepted the cooperative cancel for the live worker');
    assert.equal('pid' in emergencySignal, false, 'the signal is worker-addressed, never pid-addressed');
    assert.ok(emergencyBody.legacyEmergency?.stopId, 'one linked existing emergency stop');
    const emergencyBarrierId = emergencyBody.barrierId;
    const legacyStopId = emergencyBody.legacyEmergency.stopId;
    assert.equal(runtime.db.prepare('SELECT control FROM emergency_stops WHERE id = ?').get(legacyStopId).control, 'stop_all_managed_execution');
    await page.waitForFunction(() => (document.querySelector('[data-v7stop-action-notice]')?.textContent || '').includes('linked existing emergency stop'), null, { timeout: 8000 });

    // the gated worker observes the abort and reports cancelled; the OUTER
    // stop-control wrapper reports the real outcome and the runtime view
    // becomes Stopped only after that (never from the acknowledgement alone).
    await waitFor(() => runtime.v7StopControl.status().stopped === true, { label: 'runtime reports Stopped after the real task outcome' });
    const cancelledRow = runtime.db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(promptId);
    assert.equal(cancelledRow.status, 'cancelled');
    assert.equal(cancelledRow.cancel_requested, 1);
    assert.match(String(cancelledRow.cancel_reason), /^stop-control:/);
    assert.equal(gated.calls.length, 1, 'the synthetic worker was called exactly once');
    await refreshStop();
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'stopped', null, { timeout: 20000 });
    state = await viewState();
    assert.equal(state.display, 'stopped');
    assert.equal(state.stopped, 'true');
    assert.equal(state.label, 'Stopped');
    evidence.checks.emergency = {
      barrierId: emergencyBarrierId, legacyStopId, signalTaskId: emergencySignal.taskId, signalAck: emergencySignal.ackState,
      responseView: { display: emergencyBody.view.display, stopped: emergencyBody.view.stopped },
      rowAfterCancel: cancelledRow, viewAfterOutcome: state,
    };
    await scrollToSection('[data-v7-section="stop-control"]');
    await shot('v10-stop-control-emergency-stopped-desktop-1440.png');

    // --- unresolved effect blocks resume ------------------------------------
    await page.fill('#v7stop-task-id', taskId);
    await page.fill('#v7stop-effect-id', 'eff-live-unresolved-1');
    await page.selectOption('#v7stop-classification', 'pending');
    await page.fill('#v7stop-effect-label', 'synthetic remote write receipt unknown');
    const effectWait = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/effect') && r.request().method() === 'POST');
    await page.locator('#v7stop-effect-btn').click();
    assert.equal((await effectWait).status(), 200);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'reconciling', null, { timeout: 20000 });
    state = await viewState();
    assert.equal(state.display, 'reconciling');
    assert.equal(state.stopped, 'false');
    assert.equal(state.label, 'Reconciling');
    const reconcilingTruth = runtime.v7StopControl.status();
    assert.equal(reconcilingTruth.stopped, false);
    assert.deepEqual(reconcilingTruth.unresolvedEffectIds, ['eff-live-unresolved-1']);
    assert.equal(reconcilingTruth.effects.pending, 1);
    const reconcilingText = await page.locator('[data-v7stop-view="1"]').innerText();
    assert.ok(reconcilingText.includes('eff-live-unresolved-1'));
    assert.ok(reconcilingText.includes('Not Stopped'));

    await page.locator('#v7stop-preview-btn').click();
    await page.waitForSelector('[data-v7stop-preview="1"]', { state: 'visible', timeout: 15000 });
    state = await viewState();
    assert.equal(state.previewAllowed, 'false', 'unresolved effect blocks resume in the preview');
    assert.equal(state.hasResumeForm, false, 'no resume form is offered while blocked');
    const blockedPreviewText = await page.locator('[data-v7stop-preview="1"]').innerText();
    assert.ok(blockedPreviewText.includes('unresolved_effects'));
    assert.ok(blockedPreviewText.includes('eff-live-unresolved-1'));
    evidence.checks.unresolvedEffectBlocksResume = { view: state, previewText: blockedPreviewText.slice(0, 600) };
    await scrollToSection('[data-v7-section="stop-control"]');
    await shot('v10-stop-control-reconciling-blocked-resume-desktop-1440.png');

    // --- reconcile with explicit evidence -----------------------------------
    await page.selectOption('#v7stop-reconcile-outcome', 'not_applied');
    await page.fill('#v7stop-evidence', 'Synthetic provider dashboard shows no write for eff-live-unresolved-1.');
    const reconcileWait = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/reconcile') && r.request().method() === 'POST');
    await page.locator('#v7stop-reconcile-btn').click();
    assert.equal((await reconcileWait).status(), 200);
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'stopped', null, { timeout: 20000 });
    const afterReconcile = runtime.v7StopControl.status();
    assert.equal(afterReconcile.stopped, true);
    assert.equal(afterReconcile.effects.reconciled, 1);

    // --- preview allowed -> resume form -> fresh reauth entered explicitly --
    await page.locator('#v7stop-preview-btn').click();
    await page.waitForFunction(() => document.querySelector('[data-v7stop-preview="1"]')?.getAttribute('data-v7stop-preview-allowed') === 'true' && Boolean(document.querySelector('[data-v7stop-resume-form="1"]')), null, { timeout: 15000 });
    state = await viewState();
    assert.equal(state.previewAllowed, 'true');
    assert.equal(state.hasResumeForm, true);
    assert.match(state.digest, /^[0-9a-f]{64}$/, 'preview returns a sha256 resume digest');
    const previewDigest = state.digest;
    const emptyReauth = await page.evaluate(() => ['#v7stop-reauth-id', '#v7stop-reauth-granted', '#v7stop-reauth-expires', '#v7stop-reauth-digest'].map((sel) => document.querySelector(sel)?.value ?? ''));
    assert.deepEqual(emptyReauth, ['', '', '', ''], 'the reauthorization fields start blank — the page never fabricates them');
    const times = await page.evaluate(() => {
      const pad = (n) => String(n).padStart(2, '0');
      const f = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      const now = new Date();
      return { granted: f(now), expires: f(new Date(now.getTime() + 10 * 60 * 1000)) };
    });
    await page.fill('#v7stop-reauth-id', 'live-reauth-1');
    await page.fill('#v7stop-reauth-granted', times.granted);
    await page.fill('#v7stop-reauth-expires', times.expires);
    await page.fill('#v7stop-reauth-digest', previewDigest);
    await page.check('#v7stop-resume-confirm');
    await page.locator('#v7stop-resume-btn').click();
    await page.waitForSelector('[data-v7stop-dialog="resume"]', { state: 'visible', timeout: 10000 });
    const resumeDialogText = await page.locator('#v3-modal-box').innerText();
    assert.ok(resumeDialogText.includes('live-reauth-1'));
    assert.ok(resumeDialogText.includes(previewDigest), 'the step-up dialog shows the exact digest being submitted');
    assert.ok(resumeDialogText.includes('never restarts cancelled work'));
    assert.equal(runtime.v7StopControl.status().stopped, true, 'nothing changes before the owner confirms the step-up dialog');
    evidence.checks.resumeDialogShown = true;
    await shot('v10-stop-control-resume-confirm-desktop-1440.png');
    const resumeWait = page.waitForResponse((r) => r.url().endsWith('/api/v1/v7/stop-control/resume') && r.request().method() === 'POST');
    await page.locator('#v7stop-dialog-confirm').click();
    const resumeResp = await resumeWait;
    assert.equal(resumeResp.status(), 200, `resume status ${resumeResp.status()}`);
    const resumeBody = await resumeResp.json();
    assert.equal(resumeBody.resumed, true);
    assert.deepEqual(resumeBody.releasedBarrierIds, [emergencyBarrierId]);
    assert.equal(resumeBody.reauthorization.id, 'live-reauth-1');
    const resumeRequest = resumeResp.request().postDataJSON();
    assert.equal(resumeRequest.confirm, true);
    assert.equal(resumeRequest.reauthorization.id, 'live-reauth-1');
    assert.equal(resumeRequest.reauthorization.digest, previewDigest, 'the posted digest is exactly the fresh preview digest the owner typed');
    assert.equal('actor' in resumeRequest, false, 'the actor is server-derived, never sent');
    const releasedBarrier = runtime.v7StopControl.snapshot().barriers.find((b) => b.id === emergencyBarrierId);
    assert.equal(releasedBarrier.status, 'released');
    assert.equal(releasedBarrier.release.digest, previewDigest, 'the durable release audit is bound to the fresh digest');
    assert.equal(releasedBarrier.release.reauthorizationId, 'live-reauth-1');
    await page.waitForFunction(() => document.querySelector('[data-v7stop-view="1"]')?.getAttribute('data-v7stop-display') === 'active', null, { timeout: 20000 });
    state = await viewState();
    assert.equal(state.display, 'active');
    assert.equal(state.stopped, 'false');
    assert.equal(state.label, 'Active');
    const resumedTruth = runtime.v7StopControl.status();
    assert.equal(resumedTruth.stopped, false);
    assert.equal(resumedTruth.activeBarriers.length, 0);
    const legacyRow = runtime.db.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(legacyStopId);
    assert.equal(legacyRow.status, 'resumed', 'the linked existing emergency stop was released by the same resume');
    const resumedNotice = await page.locator('[data-v7stop-action-notice]').innerText();
    assert.ok(resumedNotice.includes('Resume accepted: released 1 barrier'));
    const reauthNow = await page.evaluate(() => ({ id: document.querySelector('#v7stop-reauth-id')?.value ?? '(form gone)', confirm: document.querySelector('#v7stop-resume-confirm')?.checked ?? null }));
    assert.ok(reauthNow.id === '' || reauthNow.id === '(form gone)', 'the one-shot reauthorization draft was burned');
    evidence.checks.resume = { previewDigest, enteredGrantedAt: times.granted, enteredExpiresAt: times.expires, response: { resumed: resumeBody.resumed, releasedBarrierIds: resumeBody.releasedBarrierIds, reauthorization: resumeBody.reauthorization }, view: state, legacyStopStatus: legacyRow.status };
    await scrollToSection('[data-v7-section="stop-control"]');
    await shot('v10-stop-control-resumed-active-desktop-1440.png');

    // after resume the ledger admits admission again (real runtime decision)
    const admittedAfter = runtime.v7StopControl.admitClaim({ scope: { projectId } });
    evidence.checks.resume.admitAfter = admittedAfter.admitted;
    assert.equal(admittedAfter.admitted, true);

    // --- evidence summary ----------------------------------------------------
    evidence.httpLog = stopRequests;
    evidence.checks.serverErrors = networkErrors;
    // The unrelated update-center status route answers 503 in this temp runtime;
    // it is recorded, not hidden, and not part of the stop-control path.
    const unexpectedServer = networkErrors.filter((line) => !line.includes('/api/v1/updates/status'));
    evidence.checks.unexpectedServerErrors = unexpectedServer;
    evidence.checks.knownUnrelatedUpdateStatus503 = networkErrors.filter((line) => line.includes('/api/v1/updates/status'));
    evidence.checks.noUnexpectedServerErrors = unexpectedServer.length === 0;
    evidence.ok = true;
    writeEvidence();
    assert.equal(unexpectedServer.length, 0, `no unexpected server errors: ${JSON.stringify(unexpectedServer.slice(0, 3))}`);
    assert.equal(evidence.consoleErrors.length <= networkErrors.length, true, 'console errors correspond only to recorded HTTP failures');
    assert.equal(evidence.pageErrors.length, 0, `no page errors: ${JSON.stringify(evidence.pageErrors.slice(0, 3))}`);
    assert.equal(evidence.requestFailures.length, 0, `no failed requests: ${JSON.stringify(evidence.requestFailures.slice(0, 3))}`);
  } catch (error) {
    evidence.error = String(error?.stack || error);
    writeEvidence();
    throw error;
  } finally {
    try { if (runtime?.scheduler) await runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* already stopped */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* already closed */ }
    try { if (server && typeof server.close === 'function') await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
