// V7 D3 follow-up — opt-in live Chromium E2E for the owner Command Inbox UI.
//
// Default runs skip. Run explicitly from the repo root:
//
//   SHALL_V7_MOBILE_COMMANDS_E2E=1 \
//   SHALL_V7_MOBILE_COMMANDS_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_MOBILE_COMMANDS_E2E_EVIDENCE=reports/evidence/v7-mobile-commands-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js
//
// Real temp runtime (in-memory SQLite through all 70 migrations + temp dataDir
// + dynamic loopback port + loopback IdP owner). The owner signs in through
// the real auth landing, opens Settings → Remote Control, selects a project
// and clicks Execute once (confirm dialog) / Reject with reason on two real
// pending mobile commands. The test then verifies the real prompt row, the
// host receipt and the phone-visible command state. No relay, TLS, real phone
// or off-LAN claim is made.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_MOBILE_COMMANDS_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_MOBILE_COMMANDS_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_MOBILE_COMMANDS_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 mobile command inbox E2E: set SHALL_V7_MOBILE_COMMANDS_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w251cmds.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w251cmds-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Mobile Commands Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w251-commands-owner', email: 'w251-commands-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w251-owner.png',
});
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function api(app, method, path, { body, cookie, token } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  return { status: res.status, body: json, text, headers: res.headers };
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
async function ownerSignIn(app) {
  const start = await api(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, start.text);
  const binding = setCookieInfo(start, 'shall_auth_binding');
  assert.ok(binding);
  const url = new URL(start.body.authorizationUrl);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const callbackUrl = new URL(response.headers.get('location'));
  const res = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(res.status, 302, await res.text());
  const session = setCookieInfo(res, 'shall_web_session');
  assert.ok(session);
  return { cookie: `shall_web_session=${session.value}`, value: session.value };
}
async function linkOwner(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w251-commands-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w251-commands-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w251-commands-live-verified-identity' },
  });
}
async function pairPhone(app, cookie, { scopes = ['view', 'submit_prompts'], device = { name: 'W251 Live Phone', platform: 'ios' } } = {}) {
  const created = await api(app, 'POST', '/api/v1/remote-control/pairings', { cookie, body: { scopes, label: 'W251 live phone' } });
  assert.equal(created.status, 201, created.text);
  const pairing = created.body.pairing;
  const claimed = await api(app, 'POST', '/api/v1/remote-mobile/pairings/claim', { body: { manualCode: pairing.manualCode, device } });
  assert.equal(claimed.status, 200, claimed.text);
  const claim = claimed.body.claim;
  const confirmed = await api(app, 'POST', `/api/v1/remote-control/pairings/${pairing.pairingId}/confirm`, {
    cookie, body: { deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject },
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  const collected = await api(app, 'POST', '/api/v1/remote-mobile/pairings/collect', { token: claimed.body.claimSession.token, body: {} });
  assert.equal(collected.status, 200, collected.text);
  const opened = await api(app, 'POST', '/api/v1/remote-mobile/session', { token: collected.body.credential, body: {} });
  assert.equal(opened.status, 200, opened.text);
  return {
    credential: collected.body.credential, deviceId: collected.body.deviceId,
    connectionId: opened.body.connection.connectionId,
  };
}

test('V7 mobile command inbox live E2E — owner Settings Command inbox: select project → Execute once confirm → prompt + receipt; Reject with reason → rejected, no prompt', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w251-commands-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v7-mobile-commands-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite through 70 migrations + temp dataDir + dynamic loopback port', port: null, schedulerStarted: false },
    auth: 'loopback IdP owner through the real sign-in route; owner session cookie added to the Chromium context',
    checks: {}, screenshots: [], dialogs: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium 1440×900 + 390×844 viewport emulation only; no physical phone, native WKWebView, iOS Safari, screen reader or off-LAN test is claimed.',
      'Temp in-memory SQLite + temp dataDir + loopback IdP; all pairing, device, credential and prompt data is synthetic. No provider call, external message, deploy or money movement is involved.',
      'The phone submits through the real /api/v1/remote-mobile commands route from Node (device bearer credential); the browser test exercises the owner Settings → Remote Control inbox UI, not the /remote/ phone page.',
      'Same-origin loopback HTTP only: no TLS, relay, push provider, Tailscale/WireGuard or public-internet exposure is provided or verified.',
      'Prompt text rendered by the inbox is the stored secret-redacted command payload, not the phone input before redaction.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-mobile-commands-live-'));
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

    const { createApp } = await import('../src/app.js');
    const { v7CommandInboxPromptCommandId } = await import('../src/v7RemoteRuntime.js');
    const { serve } = await import('@hono/node-server');
    const clock = { now: Date.now() };
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
      scheduleNow: () => clock.now, v7Now: () => clock.now, v7MissionTimezone: 'UTC',
      v7HardwareProfile: 'balanced', v7BudgetCurrency: 'USD', v7BudgetTimezone: 'UTC',
      v7HostResourceFacts: () => ({
        cpuCount: 8, loadAverage1m: 1.2,
        totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
        memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
        thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
        power: { onAc: true, lowPowerMode: false }, battery: { present: false },
        host: { cpuModel: 'V7 Mobile Commands Live E2E Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
      }),
      v7HardwareJobs: () => [{ id: 'w251-fixture-job', kind: 'build', state: 'queued' }],
      v7HardwareLoadedModels: () => [],
      v7WatchdogPolicy: { heartbeatTimeoutMs: 1000, noProgressTimeoutMs: 1000, baseBackoffMs: 20, backoffFactor: 2, maxBackoffMs: 100, maxRetriesPerRun: 2, globalRetryBudget: 4 },
    });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await linkOwner(runtime, { subject: OWNER_USER.sub });

    // Owner cookie via the real loopback sign-in.
    const owner = await ownerSignIn(runtime.app);
    // Project + a paired phone + two real pending mobile submit_prompt commands.
    const project = await api(runtime.app, 'POST', '/api/v1/projects', {
      cookie: owner.cookie, body: { name: 'W251 Live Inbox Project', kind: 'greenfield', workspaceId: runtime.bootstrap.workspaceId },
    });
    assert.equal(project.status, 201, project.text);
    const projectId = project.body.project.id;
    const phone = await pairPhone(runtime.app, owner.cookie);
    const submit = async (clientCommandId, prompt) => {
      const r = await api(runtime.app, 'POST', '/api/v1/remote-mobile/commands', {
        token: phone.credential,
        body: { connectionId: phone.connectionId, clientCommandId, kind: 'submit_prompt', payload: { prompt } },
      });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.command.status, 'pending');
      assert.equal(r.body.command.executed, false);
    };
    await submit('live-exec-cmd', 'W251 live inbox execute prompt');
    await submit('live-reject-cmd', 'W251 live inbox reject prompt');
    evidence.checks.pendingBeforeUi = { count: 2, projectId, deviceId: phone.deviceId };

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: 'shall_web_session', value: owner.value, url: base }]);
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
      await sleep(180);
    };

    // ------------------------------------------------------------------
    // Open the real owner UI → Settings → Remote Control → Command inbox.
    // ------------------------------------------------------------------
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-remote-control', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-remote-section="status"]', { state: 'attached', timeout: 30000 });
    await page.locator('[data-remote-nav="remote-control"]').click();
    await page.waitForFunction(() => document.querySelector('[data-remote-nav="remote-control"]')?.getAttribute('aria-current') === 'true', null, { timeout: 10000 });
    await page.waitForSelector('[data-remote-section="command-inbox"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-remote-inbox-row="live-exec-cmd"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-remote-inbox-row="live-reject-cmd"]', { state: 'visible', timeout: 30000 });
    await sleep(200);

    const inboxView = await page.evaluate(() => ({
      rows: [...document.querySelectorAll('[data-remote-inbox-row]')].map((el) => ({
        id: el.getAttribute('data-remote-inbox-row'),
        device: el.getAttribute('data-remote-inbox-device'),
        kind: el.getAttribute('data-remote-inbox-kind'),
        executable: el.getAttribute('data-remote-inbox-executable'),
        text: el.textContent || '',
      })),
      execDisabled: document.querySelector('[data-remote-inbox-row="live-exec-cmd"] [data-remote-inbox-execute]')?.disabled,
      options: [...document.querySelectorAll('[data-remote-inbox-row="live-exec-cmd"] select[data-remote-inbox-project] option')].map((o) => ({ value: o.value, text: o.textContent })),
      heading: document.querySelector('[data-remote-section="command-inbox"] h4')?.textContent || '',
      readOnlyHistoryRowsWithButtons: document.querySelectorAll('[data-remote-command] button').length,
    }));
    assert.equal(inboxView.rows.length, 2);
    assert.equal(inboxView.execDisabled, false, 'the valid pending submit_prompt is executable');
    const execRowView = inboxView.rows.find((r) => r.id === 'live-exec-cmd');
    assert.match(execRowView.text, /W251 live inbox execute prompt/);
    assert.match(execRowView.text, /submit_prompts/);
    assert.match(execRowView.text, /W251 Live Phone/);
    assert.ok(inboxView.options.some((o) => o.value === projectId), 'owned project is offered as an explicit target');
    assert.match(inboxView.heading, /Command inbox/i);
    assert.equal(inboxView.readOnlyHistoryRowsWithButtons, 0, 'the legacy history row has no per-row buttons');
    evidence.checks.inbox = inboxView;
    await scrollToTopOf('[data-remote-section="command-inbox"]');
    await shot('v7-mobile-commands-01-inbox-desktop.png');

    // ------------------------------------------------------------------
    // Execute once: select project, click, accept the confirm dialog.
    // ------------------------------------------------------------------
    const execRow = page.locator('[data-remote-inbox-row="live-exec-cmd"]');
    await execRow.locator('select[data-remote-inbox-project]').selectOption(projectId);
    const dialogCountBefore = evidence.dialogs.length;
    const [execResponse] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/v1/remote-control/command-inbox/')
        && res.url().endsWith('/execute') && res.request().method() === 'POST', { timeout: 30000 }),
      execRow.locator('[data-remote-inbox-execute]').click(),
    ]);
    assert.equal(execResponse.status(), 200);
    const execBody = await execResponse.json();
    assert.equal(execBody.command.status, 'executed');
    assert.equal(execBody.command.executed, true);
    assert.ok(execBody.prompt && execBody.prompt.id);
    assert.ok(evidence.dialogs.length > dialogCountBefore, 'Execute once asked for confirmation');
    const execDialog = evidence.dialogs[evidence.dialogs.length - 1].message;
    assert.match(execDialog, /Execute mobile command live-exec-cmd once\?/);
    assert.match(execDialog, /Target project: W251 Live Inbox Project/);
    assert.match(execDialog, /ONE real prompt/);
    await page.waitForSelector('[data-remote-inbox-row="live-exec-cmd"]', { state: 'detached', timeout: 20000 });
    await page.waitForSelector('[data-remote-command="live-exec-cmd"][data-remote-command-executed="true"]', { state: 'attached', timeout: 20000 });
    await page.waitForFunction(() => (document.querySelector('[data-remote-action-notice="1"]')?.textContent || '').includes('executed once'), null, { timeout: 20000 });
    const noticeAfterExec = await page.locator('[data-remote-action-notice="1"]').textContent();
    assert.match(noticeAfterExec, /executed once/);
    const promptId = execBody.prompt.id;
    const derivedExec = v7CommandInboxPromptCommandId(phone.deviceId, 'live-exec-cmd');
    const promptRows = runtime.db.prepare("SELECT id, project_id, prompt_text FROM prompt_runs WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?").all(derivedExec);
    assert.equal(promptRows.length, 1, 'one real prompt row created');
    assert.equal(promptRows[0].id, promptId);
    assert.equal(promptRows[0].project_id, projectId);
    assert.equal(promptRows[0].prompt_text, 'W251 live inbox execute prompt');
    let mobile = await api(runtime.app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=live-exec-cmd`, { token: phone.credential });
    assert.equal(mobile.status, 200, mobile.text);
    assert.equal(mobile.body.command.executed, true);
    assert.equal(mobile.body.command.receipt.promptId, promptId);
    evidence.checks.execute = {
      dialog: execDialog, notice: noticeAfterExec, promptId, projectId,
      promptRows: promptRows.length, mobileExecuted: mobile.body.command.executed,
      mobileReceiptPromptId: mobile.body.command.receipt.promptId,
    };
    await scrollToTopOf('[data-remote-section="command-inbox"]');
    await shot('v7-mobile-commands-02-executed-desktop.png');

    // ------------------------------------------------------------------
    // Reject with reason: fill the reason, click, accept; no prompt created.
    // ------------------------------------------------------------------
    const rejectRow = page.locator('[data-remote-inbox-row="live-reject-cmd"]');
    await rejectRow.locator('input[data-remote-inbox-reason]').fill('Live E2E: duplicate request, do not run');
    const [rejectResponse] = await Promise.all([
      page.waitForResponse((res) => res.url().includes('/api/v1/remote-control/command-inbox/')
        && res.url().endsWith('/reject') && res.request().method() === 'POST', { timeout: 30000 }),
      rejectRow.locator('[data-remote-inbox-reject]').click(),
    ]);
    assert.equal(rejectResponse.status(), 200);
    const rejectBody = await rejectResponse.json();
    assert.equal(rejectBody.command.status, 'rejected');
    assert.equal(rejectBody.command.executed, false);
    assert.equal(rejectBody.command.receipt.executed, false);
    const rejectDialog = evidence.dialogs[evidence.dialogs.length - 1].message;
    assert.match(rejectDialog, /Reject mobile command live-reject-cmd/);
    assert.match(rejectDialog, /No prompt will be created/);
    await page.waitForSelector('[data-remote-inbox-row="live-reject-cmd"]', { state: 'detached', timeout: 20000 });
    await page.waitForSelector('[data-remote-command="live-reject-cmd"][data-remote-command-status="rejected"]', { state: 'attached', timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('[data-remote-inbox-empty="1"]'), null, { timeout: 20000 });
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?").get(v7CommandInboxPromptCommandId(phone.deviceId, 'live-reject-cmd')).c, 0, 'reject created no prompt');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, 1, 'still exactly one prompt total');
    mobile = await api(runtime.app, 'GET', `/api/v1/remote-mobile/commands?connectionId=${encodeURIComponent(phone.connectionId)}&clientCommandId=live-reject-cmd`, { token: phone.credential });
    assert.equal(mobile.body.command.status, 'rejected');
    assert.equal(mobile.body.command.executed, false);
    assert.match(mobile.body.command.receipt.reason, /duplicate request/);
    const historyView = await page.evaluate(() => ({
      execStatus: document.querySelector('[data-remote-command="live-exec-cmd"]')?.getAttribute('data-remote-command-status') || '',
      execExecuted: document.querySelector('[data-remote-command="live-exec-cmd"]')?.getAttribute('data-remote-command-executed') || '',
      rejectStatus: document.querySelector('[data-remote-command="live-reject-cmd"]')?.getAttribute('data-remote-command-status') || '',
      rejectExecuted: document.querySelector('[data-remote-command="live-reject-cmd"]')?.getAttribute('data-remote-command-executed') || '',
      empty: Boolean(document.querySelector('[data-remote-inbox-empty="1"]')),
      readOnlyHeading: document.querySelector('[data-remote-section="commands"] h4')?.textContent || '',
    }));
    assert.equal(historyView.execStatus, 'executed');
    assert.equal(historyView.execExecuted, 'true');
    assert.equal(historyView.rejectStatus, 'rejected');
    assert.equal(historyView.rejectExecuted, 'false');
    assert.equal(historyView.empty, true);
    assert.match(historyView.readOnlyHeading, /read only/i);
    evidence.checks.reject = {
      dialog: rejectDialog, receipt: rejectBody.command.receipt, mobileStatus: mobile.body.command.status,
      mobileExecuted: mobile.body.command.executed, promptTotal: 1, historyView,
    };
    await scrollToTopOf('[data-remote-section="command-inbox"]');
    await shot('v7-mobile-commands-03-after-actions-desktop.png');

    // ------------------------------------------------------------------
    // Phone-width layout for the now-empty inbox: no horizontal overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const inbox = document.querySelector('[data-remote-section="command-inbox"]');
      return {
        viewportWidth: window.innerWidth,
        documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
        viewOverflow: view ? view.scrollWidth - view.clientWidth : 0,
        inboxWidth: inbox ? inbox.getBoundingClientRect().width : 0,
        inboxEmptyVisible: Boolean(document.querySelector('[data-remote-inbox-empty="1"]')),
      };
    });
    assert.ok(mobileOverflow.documentOverflow <= 1, `no document overflow at 390px (${mobileOverflow.documentOverflow})`);
    assert.ok(mobileOverflow.viewOverflow <= 1, `no #v3-view overflow at 390px (${mobileOverflow.viewOverflow})`);
    assert.equal(mobileOverflow.inboxEmptyVisible, true);
    evidence.checks.mobileEmpty = mobileOverflow;
    await scrollToTopOf('[data-remote-section="command-inbox"]');
    await shot('v7-mobile-commands-04-empty-mobile.png');

    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer)}`);
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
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
