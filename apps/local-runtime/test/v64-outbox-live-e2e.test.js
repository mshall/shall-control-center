// V6.4 O01 — offline outbox LIVE browser E2E.
//
// REAL headless Chromium against an isolated in-process runtime with a temp
// SQLite file, configured auth (gated loopback test IdP) and the instance
// owner signed in through the real landing page. No fetch mocks of the runtime,
// no invented outbox: every entry is written by the real /api/v1/outbox route
// and delivered by the real in-process prompt-create executor.
//
// Default test runs skip this. Opt in with:
//
//   SHALL_V64_OUTBOX_E2E=1 \
//   SHALL_V64_OUTBOX_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_OUTBOX_E2E_EVIDENCE=reports/evidence/v64-outbox-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-outbox-live-e2e.test.js
//
// What the real browser drives (all against one temp runtime/DB):
//   1. Owner signs in via the real landing → loopback IdP → callback; the
//      unified sidebar shows a VISIBLE offline-outbox indicator.
//   2. Normal online send: composer → POST /api/v1/prompts → exactly one
//      prompt_runs row; no outbox entry created.
//   3. Real browser offline (context.setOffline(true) → real `offline` event):
//      indicator switches to Offline, the panel shows the offline note, the
//      (truly offline) best-effort pause fails and nothing is queued.
//   4. Local-runtime-reachable offline (navigator.onLine=false + `offline`
//      event, while only POST /api/v1/prompts is network-aborted with
//      page.route — the runtime stays reachable): the offline pause is
//      persisted (gate.reason='offline'), the composer send fails at the
//      network and falls back to POST /api/v1/outbox with the SAME commandId
//      and the SAME payload, the composer is cleared, the indicator shows
//      1 pending; a duplicate POST of the same commandId returns duplicate
//      and never adds a second row.
//   5. Online again (`online` event): the offline gate is resumed and the real
//      in-process prompt executor flushes → exactly ONE prompt_runs row with
//      the matching commandId; the indicator returns to Outbox clear.
//   6. A seeded commandId conflict (server prompt + outbox entry with the same
//      commandId and a different prompt text) shows the "Needs a decision" row
//      with Retry / Discard / Accept server version; clicking Accept server
//      version resolves it without resending (still one server prompt row).
//   7. A failed entry (unknown modelId → real 400 model/not-found) shows the
//      failed row with Retry/Discard (never Accept remote); Discard resolves
//      it, removes the action buttons and leaves the indicator clear.
//
// No payload text, token or credential is ever rendered in the indicator or
// the outbox panel (asserted against the real DOM text + localStorage).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V64_OUTBOX_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_OUTBOX_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_OUTBOX_E2E_EVIDENCE || '';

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
  ? 'opt-in outbox live E2E: set SHALL_V64_OUTBOX_E2E=1 (playwright-core resolves from the root node_modules)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const E2E_CLIENT_ID = '1234567890-w152outbox.apps.googleusercontent.com';
const E2E_CLIENT_SECRET = 'w152-outbox-live-test-only-client-secret';
const E2E_ISSUER = 'https://accounts.google.com';
const E2E_OWNER = Object.freeze({
  sub: 'google-sub-w152-outbox-owner', email: 'w152-outbox-owner@example.invalid',
  email_verified: true, name: 'Outbox Live Owner',
});
const E2E_PROJECT = 'prj_w152_outbox_live';
const E2E_PROJECT_NAME = 'W152 Outbox Live Project';
const ONLINE_TEXT = 'W152 online send: normal composer path creates one prompt';
const OFFLINE_TEXT = 'W152 offline send: queued by the composer fallback with the same commandId';
const CONFLICT_CLIENT_TEXT = 'W152 conflict client text — must never be sent or displayed';
const CONFLICT_SERVER_TEXT = 'W152 conflict server text — authoritative existing prompt';
const FAILED_TEXT = 'W152 failed send text — must never be displayed or delivered';

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitFor(check, { timeoutMs = 20000, intervalMs = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  for (;;) {
    try { const value = await check(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(intervalMs);
  }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

function cookieValueFromContext(cookies, name) {
  return cookies.find((cookie) => cookie.name === name)?.value || null;
}

test('V6.4 O01 live E2E — real Chromium + temp auth runtime + loopback IdP owner: online send → offline enqueue → reconnect delivery → conflict/failed decisions', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-outbox-live-e2e-2026-12-22.json');

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null; let server = null; let browser = null; let context = null; let page = null; let idp = null;
  let tempBase = ''; let base = ''; let port = null;
  const screenshots = [];
  const secrets = new Set([E2E_CLIENT_SECRET]);
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  const promptPosts = [];
  const outboxPosts = [];
  const diag = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
  const checks = {};
  let cookieHeader = '';
  let ownerAccountId = null;

  const evidence = {
    kind: 'v64-outbox-live-e2e',
    startedAt, finishedAt: null, ok: false,
    branch: 'swarm/v64-outbox-live', baseCommit: '8c239d2c50eeb2d14211b841b4cf3dabbbdf8d72',
    browser: null,
    runtime: { port: null, db: 'temp SQLite file (real migrations)', dataDirIsTemp: true, authConfigured: true, autoStartScheduler: false },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1) — real Google never contacted',
    account: { name: E2E_OWNER.name, email: E2E_OWNER.email, subject: E2E_OWNER.sub },
    project: { id: E2E_PROJECT, name: E2E_PROJECT_NAME },
    optInEnv: 'SHALL_V64_OUTBOX_E2E=1',
    command: 'SHALL_V64_OUTBOX_E2E=1 SHALL_V64_OUTBOX_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V64_OUTBOX_E2E_EVIDENCE=reports/evidence/v64-outbox-live-e2e-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-outbox-live-e2e.test.js',
    checks, screenshots,
    defectsFound: [],
    observations: [],
    limits: [
      'Headless Chromium only (1440×900, light theme): no physical display, screen reader, native WKWebView or mobile pass.',
      'The loopback test IdP only stands in for Google. No real Google account, client credential or endpoint was contacted.',
      'All data is a fresh temp SQLite file + temp data dir; no owner runtime or owner data was used.',
      'The runtime is reachable locally while the browser is "offline" (the documented w123 model): phases 4-5 use navigator.onLine=false + a real window offline event plus a page.route network abort of POST /api/v1/prompts only. A truly offline browser (context.setOffline(true), phase 3) cannot reach even the local runtime, so the best-effort pause/enqueue fails there — asserted, not hidden.',
      'The prompt scheduler is disabled (autoStartScheduler:false): prompt rows are really inserted by the real prompt route with the matching commandId, but no model/provider is started.',
    ],
  };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    // Only payload-free metadata goes into the report: never session cookies,
    // never prompt text, never the client secret.
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) if (serialized.includes(secret)) throw new Error('evidence would contain a session token or secret — refusing to write');
    for (const text of [ONLINE_TEXT, OFFLINE_TEXT, CONFLICT_CLIENT_TEXT, CONFLICT_SERVER_TEXT, FAILED_TEXT]) {
      if (serialized.includes(text)) throw new Error('evidence would contain a prompt payload — refusing to write');
    }
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${serialized}\n`);
  };
  const capture = async (filename) => {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, filename) });
    screenshots.push(filename);
  };

  const api = async (path, { method = 'GET', body } = {}) => {
    const headers = { cookie: cookieHeader };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, text };
  };
  const outboxGet = async () => (await api('/api/v1/outbox?order=desc&limit=100')).data;
  const promptRowCount = (text) => runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ? AND prompt_text = ?').get(E2E_PROJECT, text).n;
  const promptRowsByCommand = (commandId) => runtime.db.prepare(
    "SELECT id, prompt_text FROM prompt_runs WHERE project_id = ? AND json_extract(COALESCE(metadata_json,'{}'),'$.commandId') = ?",
  ).all(E2E_PROJECT, commandId);
  const indicatorState = async () => page.locator('#v3-outbox-indicator').getAttribute('data-state');
  const indicatorText = async () => (await page.locator('#v3-outbox-indicator').innerText()).replace(/\s+/g, ' ').trim();
  const waitIndicatorState = (state) => page.waitForSelector(`#v3-outbox-indicator[data-state="${state}"]`, { state: 'attached', timeout: 30000 });
  const openPanel = async () => {
    await page.locator('#v3-outbox-indicator').click();
    await page.waitForSelector('#v3-modal:not([hidden]) #v3-modal-box', { timeout: 15000 });
  };
  const closePanel = async () => {
    await page.locator('#v3-modal-box [data-outbox-act="close"]').click();
    await page.waitForFunction(() => document.querySelector('#v3-modal')?.hidden === true, null, { timeout: 15000 });
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-outbox-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = E2E_OWNER.email;
    process.env.SHALL_OWNER_NAME = E2E_OWNER.name;
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: E2E_CLIENT_ID, clientSecret: E2E_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [E2E_OWNER], issuer: E2E_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = E2E_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = E2E_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE; delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'outbox-live.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });

    // Link the bootstrap owner's identity to the loopback IdP subject (same
    // pattern as the w123 outbox runtime auth test / A08 UI live test).
    const linkIdentity = async (subject) => {
      const service = new AccountMigrationService(runtime.db, {
        verifyIdentity: async (_confirmation, claim) => ({
          verified: true, issuer: claim.issuer, subject: claim.subject,
          verifiedAt: new Date().toISOString(), method: 'w152-outbox-live-e2e-verified-identity',
        }),
      });
      const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
      const claim = service.prepareLink({ ownerUserId: runtime.bootstrap.owner.id, issuer: E2E_ISSUER, subject, idempotencyKey: 'w152-link-owner' });
      return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w152-outbox-live-e2e-verified-identity' } });
    };
    await linkIdentity(E2E_OWNER.sub);
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(E2E_PROJECT, runtime.bootstrap.workspaceId, E2E_PROJECT_NAME, 'existing', 'active');
    evidence.runtime.workspaceId = runtime.bootstrap.workspaceId;

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      let location = ''; try { location = msg.location()?.url || ''; } catch { /* unavailable */ }
      diag.consoleErrors.push({ text: msg.text(), url: location });
    });
    page.on('pageerror', (err) => diag.pageErrors.push(String(err && err.message || err)));
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let path = res.url(); try { path = new URL(res.url()).pathname; } catch { /* keep raw */ }
      diag.httpErrors.push(`${res.status()} ${res.request().method()} ${path}`);
    });
    page.on('requestfailed', (req) => {
      let path = req.url(); try { path = new URL(req.url()).pathname; } catch { /* keep raw */ }
      diag.requestFailures.push({ method: req.method(), path, error: req.failure()?.errorText || '' });
    });
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      let pathname = ''; try { pathname = new URL(req.url()).pathname; } catch { return; }
      if (pathname !== '/api/v1/prompts' && pathname !== '/api/v1/outbox') return;
      let body = null; try { body = req.postDataJSON(); } catch { body = null; }
      if (pathname === '/api/v1/prompts') promptPosts.push({ at: Date.now(), body });
      else outboxPosts.push({ at: Date.now(), body });
    });

    // ===================================================================
    // 1. Owner signs in through the real landing → loopback IdP → callback.
    // ===================================================================
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').click();
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(async () => (await page.locator('#v3-account-button').innerText()).includes(E2E_OWNER.name), { label: 'owner account name in the sidebar' });
    const meBody = await page.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meBody.principal.email, E2E_OWNER.email);
    ownerAccountId = meBody.principal.accountId;
    const ownerCookie = cookieValueFromContext(await context.cookies(), 'shall_web_session');
    assert.ok(ownerCookie, 'session cookie set after the UI sign-in');
    noteSecret(ownerCookie);
    cookieHeader = `shall_web_session=${ownerCookie}`;
    checks.signIn = { via: 'real landing sign-in → loopback IdP → callback → /v3', email: E2E_OWNER.email, accountIdTail: String(ownerAccountId).slice(-6), cookieHttpOnly: Boolean((await context.cookies()).find((c) => c.name === 'shall_web_session')?.httpOnly) };

    // Explicit project route (never relies on a saved project with no query).
    const routeUrl = `${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(E2E_PROJECT)}`;
    await page.goto(routeUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-outbox-indicator', { state: 'attached', timeout: 30000 });
    await waitIndicatorState('clear');

    // Real unified sidebar (`sidebar-model`) must show the indicator. This is
    // the live-only check a DOM-shim VM test cannot make.
    const indicatorBox = await page.locator('#v3-outbox-indicator').boundingBox();
    assert.ok(indicatorBox && indicatorBox.width > 0 && indicatorBox.height > 0, `outbox indicator must be visible in the real sidebar (box=${JSON.stringify(indicatorBox)})`);
    assert.equal(await page.locator('#v3-outbox-indicator').isVisible(), true, 'outbox indicator is visible');
    checks.indicator = {
      visibleInUnifiedSidebar: true,
      sidebarHasModelClass: await page.evaluate(() => document.querySelector('#v3-sidebar')?.classList.contains('sidebar-model') === true),
      box: { width: Math.round(indicatorBox.width), height: Math.round(indicatorBox.height) },
      initialState: await indicatorState(),
      initialText: await indicatorText(),
    };

    // ===================================================================
    // 2. Normal online send — the existing prompt path, one prompt row.
    // ===================================================================
    await page.locator('#v3-input').fill(ONLINE_TEXT);
    await page.locator('#v3-send').click();
    await waitFor(() => promptPosts.some((p) => p.body?.promptText === ONLINE_TEXT), { label: 'online prompt POST' });
    await page.waitForFunction(() => document.querySelector('#v3-input')?.value === '', null, { timeout: 30000 });
    await waitFor(() => promptRowCount(ONLINE_TEXT) === 1, { label: 'online prompt row inserted' });
    const onlinePost = promptPosts.find((p) => p.body?.promptText === ONLINE_TEXT).body;
    assert.equal(promptPosts.filter((p) => p.body?.promptText === ONLINE_TEXT).length, 1, 'one normal prompt POST');
    assert.ok(onlinePost.commandId, 'the normal path sends a client commandId');
    assert.equal(promptRowCount(ONLINE_TEXT), 1);
    assert.equal(promptRowCount(ONLINE_TEXT), 1);
    let outbox = await outboxGet();
    assert.equal(outbox.counts.total, 0, 'a successful online send creates no outbox entry');
    assert.equal(await indicatorState(), 'clear');
    const onlineRow = promptRowsByCommand(onlinePost.commandId)[0];
    assert.equal(onlineRow.prompt_text, ONLINE_TEXT);
    assert.equal(promptRowsByCommand(onlinePost.commandId).length, 1);
    await capture('v64-outbox-live-e2e-online-sent.png');
    checks.onlineSend = {
      composerCleared: true, promptRowsForText: 1, commandIdTail: String(onlinePost.commandId).slice(-6),
      promptRowId: onlineRow.id, outboxTotalAfterOnlineSend: 0, indicatorState: 'clear',
    };

    // ===================================================================
    // 3. REALLY offline browser: context.setOffline(true) → real offline event.
    //    The local runtime is unreachable too, so the best-effort offline pause
    //    fails (as the w123 handoff says) — the indicator still says Offline.
    // ===================================================================
    await context.setOffline(true);
    await waitIndicatorState('offline');
    assert.equal(await page.evaluate(() => navigator.onLine), false, 'browser reports offline');
    assert.match(await indicatorText(), /Offline/);
    await openPanel();
    assert.equal(await page.locator('#v3-modal-box .outbox-summary').getAttribute('data-outbox-status'), 'offline');
    assert.ok((await page.locator('#v3-modal-box').innerText()).includes('The browser reports offline'));
    await capture('v64-outbox-live-e2e-truly-offline-panel.png');
    await closePanel();
    assert.equal((await api('/api/v1/outbox')).data.gate.paused, false, 'truly offline: the best-effort pause cannot reach the local runtime');
    await context.setOffline(false);
    await waitIndicatorState('clear');
    await sleep(300);
    outbox = await outboxGet();
    assert.equal(outbox.counts.total, 0, 'nothing was queued while the runtime was unreachable');
    checks.trulyOffline = {
      contextOffline: true, realOfflineEvent: true, indicatorState: 'offline', panelOfflineNote: true,
      bestEffortPauseReachedRuntime: false, outboxTotal: 0, recoveredToClearOnOnline: true,
    };

    // ===================================================================
    // 4. Local-runtime-reachable offline: navigator.onLine=false + offline
    //    event, and only POST /api/v1/prompts aborted at the network layer.
    //    (The documented w123 model: the local runtime may stay reachable.)
    // ===================================================================
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      window.dispatchEvent(new Event('offline'));
    });
    await waitIndicatorState('offline');
    await waitFor(async () => {
      const body = (await api('/api/v1/outbox')).data;
      return body.gate && body.gate.paused === true && body.gate.reason === 'offline';
    }, { label: 'persisted offline pause gate' });
    assert.match(await indicatorText(), /Offline/);
    let gate = (await outboxGet()).gate;
    assert.equal(gate.paused, true); assert.equal(gate.reason, 'offline');

    // Open the panel: it must show Offline and the paused-offline reason/copy.
    await openPanel();
    assert.equal(await page.locator('#v3-modal-box .outbox-summary').getAttribute('data-outbox-status'), 'offline');
    assert.ok((await page.locator('#v3-modal-box').innerText()).includes('Offline'));
    assert.ok((await page.locator('#v3-modal-box').innerText()).includes('reason offline'));
    await capture('v64-outbox-live-e2e-offline-paused.png');
    await closePanel();

    // Abort ONLY the prompt POST (network failure, no HTTP status).
    const promptAbortHandler = (route) => {
      if (route.request().method() === 'POST') return route.abort('failed');
      return route.continue();
    };
    await page.route('**/api/v1/prompts', promptAbortHandler);

    await page.locator('#v3-input').fill(OFFLINE_TEXT);
    await page.locator('#v3-send').click();
    await page.waitForFunction(() => document.querySelector('#v3-toast')?.textContent?.includes('saved to the outbox'), null, { timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#v3-input')?.value === '', null, { timeout: 30000 });
    await waitFor(() => outboxPosts.some((p) => p.body?.payload?.promptText === OFFLINE_TEXT), { label: 'outbox fallback POST' });
    const failedPromptPost = promptPosts.find((p) => p.body?.promptText === OFFLINE_TEXT);
    assert.ok(failedPromptPost, 'the normal prompt POST was attempted and failed at the network');
    const fallbackPost = outboxPosts.find((p) => p.body?.payload?.promptText === OFFLINE_TEXT).body;
    assert.equal(fallbackPost.kind, 'prompt.create');
    assert.equal(fallbackPost.scopeType, 'project');
    assert.equal(fallbackPost.scopeId, E2E_PROJECT);
    assert.equal(fallbackPost.commandId, failedPromptPost.body.commandId, 'the fallback reuses the SAME commandId');
    assert.deepEqual(fallbackPost.payload, failedPromptPost.body, 'the fallback carries the SAME payload object');
    const offlineCommandId = fallbackPost.commandId;
    assert.ok(offlineCommandId);

    await waitFor(async () => {
      const body = await outboxGet();
      return body.counts.pending === 1 && body.entries.some((e) => e.commandId === offlineCommandId && e.state === 'pending');
    }, { label: 'pending outbox entry visible via API' });
    await page.waitForFunction(() => document.querySelector('#v3-outbox-indicator')?.innerText.includes('1 pending'), null, { timeout: 15000 });
    assert.equal(await indicatorState(), 'offline');
    outbox = await outboxGet();
    const listedEntry = outbox.entries.find((e) => e.commandId === offlineCommandId);
    assert.equal(listedEntry.hasPayload, true);
    assert.equal(Object.prototype.hasOwnProperty.call(listedEntry, 'payload'), false, 'outbox list metadata omits payload');
    assert.equal(promptRowCount(OFFLINE_TEXT), 0, 'the failed prompt POST created no prompt row');
    const storedPayload = runtime.db.prepare('SELECT payload_json, state FROM shall_offline_outbox WHERE command_id = ?').get(offlineCommandId);
    assert.equal(storedPayload.state, 'pending');
    assert.deepEqual(JSON.parse(storedPayload.payload_json), fallbackPost.payload, 'stored payload equals the prompt payload');

    // Duplicate enqueue with the same commandId + payload: idempotent, no second row.
    const duplicate = await api('/api/v1/outbox', { method: 'POST', body: fallbackPost });
    assert.equal(duplicate.status, 200, duplicate.text);
    assert.equal(duplicate.data.duplicate, true);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_offline_outbox WHERE command_id = ?').get(offlineCommandId).n, 1);
    await waitFor(async () => (await outboxGet()).counts.total === 1, { label: 'still exactly one outbox row' });
    await waitFor(async () => (await outboxGet()).counts.pending === 1, { label: 'pending count stable after duplicate' });

    // Panel shows the queued pending row; payload text and token never appear.
    await openPanel();
    await page.waitForSelector(`#v3-modal-box .outbox-row[data-outbox-entry="${offlineCommandId}"]`, { timeout: 15000 });
    const queuedRow = page.locator(`#v3-modal-box .outbox-row[data-outbox-entry="${offlineCommandId}"]`);
    assert.equal(await queuedRow.getAttribute('data-outbox-state'), 'pending');
    assert.equal(await queuedRow.locator('[data-outbox-resolve]').count(), 0, 'pending entries offer no resolution buttons');
    const modalText = await page.locator('#v3-modal-box').innerText();
    assert.equal(modalText.includes(OFFLINE_TEXT), false, 'the outbox panel never displays payload text');
    assert.equal(modalText.includes(ONLINE_TEXT), false, 'the outbox panel never displays any earlier payload text');
    const bodyText = await page.locator('body').innerText();
    assert.equal(bodyText.includes(ownerCookie), false, 'the session cookie never appears in the page text');
    const storageDump = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    assert.equal(storageDump.includes(OFFLINE_TEXT), false, 'the composer draft is cleared after the durable outbox enqueue');
    assert.equal(storageDump.includes(ownerCookie), false, 'the session cookie never appears in web storage');
    await capture('v64-outbox-live-e2e-offline-queued-panel.png');
    await closePanel();

    checks.offlineQueue = {
      navigatorOnLine: false, offlineEvent: true, gatePausedReason: 'offline',
      abortedPromptPost: { path: '/api/v1/prompts', method: 'POST' },
      fallbackPath: '/api/v1/outbox', sameCommandId: true, samePayloadDeepEqual: true,
      commandIdTail: String(offlineCommandId).slice(-6), composerCleared: true, pendingCount: 1,
      listedEntryOmitsPayload: true, storedPayloadEqualsPromptPayload: true,
      duplicateEnqueueStatus: duplicate.status, duplicateFlag: duplicate.data.duplicate,
      outboxRowsForCommandId: 1, promptRowsBeforeDelivery: 0, payloadTextNotInPanel: true, tokenNotInPageText: true,
      draftClearedFromWebStorage: true, tokenNotInWebStorage: true,
    };

    // ===================================================================
    // 5. Online again: the offline gate resumes and the REAL in-process prompt
    //    executor flushes → exactly one prompt row with the same commandId.
    // ===================================================================
    await page.unroute('**/api/v1/prompts', promptAbortHandler);
    await page.evaluate(() => {
      delete navigator.onLine; // restore the native getter → true
      window.dispatchEvent(new Event('online'));
    });
    assert.equal(await page.evaluate(() => navigator.onLine), true);
    await waitIndicatorState('clear');
    await waitFor(async () => {
      const body = await outboxGet();
      const entry = body.entries.find((e) => e.commandId === offlineCommandId);
      return entry && entry.state === 'acked' && body.gate.paused === false;
    }, { label: 'online resume + flush ack' });
    await waitFor(() => promptRowCount(OFFLINE_TEXT) === 1, { label: 'delivered prompt row' });
    assert.equal(promptRowCount(OFFLINE_TEXT), 1, 'exactly one delivered prompt row for the offline text');
    const deliveredRows = promptRowsByCommand(offlineCommandId);
    assert.equal(deliveredRows.length, 1, 'exactly one prompt row carries the offline commandId');
    assert.equal(deliveredRows[0].prompt_text, OFFLINE_TEXT);
    outbox = await outboxGet();
    const ackedEntry = outbox.entries.find((e) => e.commandId === offlineCommandId);
    assert.equal(ackedEntry.state, 'acked');
    assert.equal(outbox.gate.paused, false);
    assert.equal(outbox.counts.pending, 0);
    assert.equal(outbox.counts.acked, 1);
    const offlineEvents = (await api(`/api/v1/outbox/events?commandId=${encodeURIComponent(offlineCommandId)}`)).data.events;
    assert.ok(offlineEvents.some((e) => e.toState === 'acked'), 'the audit trail records the ack');
    assert.equal(JSON.stringify(offlineEvents).includes(OFFLINE_TEXT), false, 'outbox events never store payload text');
    checks.reconnect = {
      onlineEvent: true, gateResumed: true, entryState: 'acked', indicatorState: await indicatorState(),
      promptRowsForOfflineText: 1, promptRowsForCommandId: 1, promptRowId: deliveredRows[0].id,
      totalPromptRowsInProject: runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(E2E_PROJECT).n,
      eventsContainNoPayloadText: true,
    };

    await openPanel();
    await page.waitForSelector(`#v3-modal-box .outbox-row[data-outbox-entry="${offlineCommandId}"][data-outbox-state="acked"]`, { timeout: 15000 });
    await capture('v64-outbox-live-e2e-reconnected-delivered-panel.png');
    await closePanel();
    assert.equal(await indicatorState(), 'clear');

    // ===================================================================
    // 6. Conflict: seed a server prompt with commandId C, then enqueue an
    //    outbox entry with the SAME commandId and a different prompt text.
    //    Flush → real 409 command_conflict → the UI must show all 3 decisions;
    //    "Accept server version" must ack without resending.
    // ===================================================================
    const conflictCommandId = `w152-live-conflict-${Date.now()}`;
    const seededPrompt = await api('/api/v1/prompts', { method: 'POST', body: {
      projectId: E2E_PROJECT, promptText: CONFLICT_SERVER_TEXT, commandId: conflictCommandId,
      mode: 'ask', priority: 'medium', queueOnly: false, title: CONFLICT_SERVER_TEXT.slice(0, 80),
    } });
    assert.equal(seededPrompt.status, 201, seededPrompt.text);
    const conflictEnqueue = await api('/api/v1/outbox', { method: 'POST', body: {
      commandId: conflictCommandId, kind: 'prompt.create', scopeType: 'project', scopeId: E2E_PROJECT,
      payload: { promptText: CONFLICT_CLIENT_TEXT },
    } });
    assert.equal(conflictEnqueue.status, 201, conflictEnqueue.text);
    const conflictFlush = await api('/api/v1/outbox/flush', { method: 'POST', body: {} });
    assert.equal(conflictFlush.status, 200, conflictFlush.text);
    assert.equal(conflictFlush.data.results?.[0]?.outcome, 'conflict', JSON.stringify(conflictFlush.data.results?.[0] || {}));
    const conflictEntry = (await outboxGet()).entries.find((e) => e.commandId === conflictCommandId);
    assert.equal(conflictEntry.state, 'conflict');
    assert.ok(Array.isArray(conflictEntry.conflict?.resolutionOptions));
    assert.ok(conflictEntry.conflict.resolutionOptions.includes('accept_remote'));
    assert.equal(promptRowsByCommand(conflictCommandId).length, 1, 'the server prompt row exists once');

    await waitFor(async () => (await outboxGet()).counts.conflict === 1, { label: 'conflict count visible' });
    await waitFor(async () => (await indicatorState()) === 'conflict', { label: 'indicator switches to Conflicts' });
    await openPanel();
    const conflictRow = page.locator(`#v3-modal-box .outbox-row[data-outbox-entry="${conflictCommandId}"]`);
    await conflictRow.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await conflictRow.getAttribute('data-outbox-state'), 'conflict');
    assert.equal(await conflictRow.locator('[data-outbox-resolve="retry"]').count(), 1);
    assert.equal(await conflictRow.locator('[data-outbox-resolve="discard"]').count(), 1);
    assert.equal(await conflictRow.locator('[data-outbox-resolve="accept_remote"]').count(), 1);
    const conflictModalText = await page.locator('#v3-modal-box').innerText();
    assert.equal(conflictModalText.includes(CONFLICT_CLIENT_TEXT), false, 'conflict payload text is never shown');
    assert.equal(conflictModalText.includes(CONFLICT_SERVER_TEXT), false, 'conflict panel never shows the server prompt text either');
    await capture('v64-outbox-live-e2e-conflict-panel.png');

    await conflictRow.locator('[data-outbox-resolve="accept_remote"]').click();
    await waitFor(async () => {
      const entry = (await outboxGet()).entries.find((e) => e.commandId === conflictCommandId);
      return entry && entry.state === 'acked' && entry.resolution === 'accepted_remote';
    }, { label: 'accept_remote resolution' });
    await page.waitForSelector(`#v3-modal-box .outbox-row[data-outbox-entry="${conflictCommandId}"][data-outbox-state="acked"]`, { timeout: 15000 });
    assert.equal(promptRowsByCommand(conflictCommandId).length, 1, 'accepting the server version does not resend or add a prompt row');
    assert.equal(promptRowCount(CONFLICT_CLIENT_TEXT), 0, 'the rejected client text never became a prompt');
    await closePanel();
    await waitIndicatorState('clear');
    checks.conflictAcceptRemote = {
      seededPromptStatus: seededPrompt.status, enqueueStatus: conflictEnqueue.status, flushOutcome: conflictFlush.data.results?.[0]?.outcome,
      state: 'conflict', actions: ['retry', 'discard', 'accept_remote'],
      resolution: 'accepted_remote', finalState: 'acked', promptRowsForCommandId: 1, clientTextPromptRows: 0,
      payloadTextNotInPanel: true, indicatorAfter: 'clear',
    };

    // ===================================================================
    // 7. Failed entry: payload with an unknown modelId reaches the real prompt
    //    route and fails with 400 model/not-found. The UI must show Retry /
    //    Discard only; Discard must resolve it, hide the action buttons and
    //    remove it from "Needs a decision".
    // ===================================================================
    const failedCommandId = `w152-live-failed-${Date.now()}`;
    const failedEnqueue = await api('/api/v1/outbox', { method: 'POST', body: {
      commandId: failedCommandId, kind: 'prompt.create', scopeType: 'project', scopeId: E2E_PROJECT,
      payload: { promptText: FAILED_TEXT, modelId: 'model_w152_does_not_exist', mode: 'ask' },
    } });
    assert.equal(failedEnqueue.status, 201, failedEnqueue.text);
    const failedFlush = await api('/api/v1/outbox/flush', { method: 'POST', body: {} });
    assert.equal(failedFlush.status, 200, failedFlush.text);
    assert.equal(failedFlush.data.results?.[0]?.outcome, 'failed', JSON.stringify(failedFlush.data.results?.[0] || {}));
    await waitFor(async () => {
      const entry = (await outboxGet()).entries.find((e) => e.commandId === failedCommandId);
      return entry && entry.state === 'failed';
    }, { label: 'failed outbox entry' });
    const failedEntry = (await outboxGet()).entries.find((e) => e.commandId === failedCommandId);
    assert.ok(failedEntry.lastErrorCode, 'the failed entry stores a bounded error code');
    assert.equal(promptRowCount(FAILED_TEXT), 0, 'the failed prompt never became a prompt row');

    await waitFor(async () => (await indicatorState()) === 'failed', { label: 'indicator switches to Failed items' });
    await openPanel();
    const failedRow = page.locator(`#v3-modal-box .outbox-row[data-outbox-entry="${failedCommandId}"]`);
    await failedRow.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await failedRow.getAttribute('data-outbox-state'), 'failed');
    assert.equal(await failedRow.locator('[data-outbox-resolve="retry"]').count(), 1);
    assert.equal(await failedRow.locator('[data-outbox-resolve="discard"]').count(), 1);
    assert.equal(await failedRow.locator('[data-outbox-resolve="accept_remote"]').count(), 0, 'failed entries never offer accept_remote');
    const failedModalText = await page.locator('#v3-modal-box').innerText();
    assert.equal(failedModalText.includes(FAILED_TEXT), false, 'failed payload text is never shown');
    await capture('v64-outbox-live-e2e-failed-panel.png');

    await failedRow.locator('[data-outbox-resolve="discard"]').click();
    await waitFor(async () => {
      const entry = (await outboxGet()).entries.find((e) => e.commandId === failedCommandId);
      return entry && entry.resolution === 'discarded';
    }, { label: 'failed discard resolution' });

    // A resolved (discarded) entry must NOT offer resolution actions again, and
    // must not sit under "Needs a decision" waiting for the user.
    await waitFor(async () => (await failedRow.locator('[data-outbox-resolve]').count()) === 0, { label: 'resolved row hides its action buttons' });
    const afterDiscardText = await page.locator('#v3-modal-box').innerText();
    const decisionSection = afterDiscardText.split('Needs a decision')[1]?.split('Recent actions')[0] || '';
    assert.equal(decisionSection.includes(failedCommandId), false, 'a discarded entry is no longer under Needs a decision');
    await waitFor(async () => (await indicatorState()) === 'clear', { label: 'indicator clear after discarding the failed entry' });
    await capture('v64-outbox-live-e2e-after-discard.png');
    await closePanel();
    checks.failedDiscard = {
      enqueueStatus: failedEnqueue.status, flushOutcome: failedFlush.data.results?.[0]?.outcome,
      lastErrorCode: failedEntry.lastErrorCode, preResolution: 'failed', actionsBefore: ['retry', 'discard'],
      acceptRemoteOffered: false, resolution: 'discarded', actionsAfter: 0, stillUnderNeedsDecision: false,
      promptRowsForFailedText: 0, indicatorAfter: 'clear', payloadTextNotInPanel: true,
    };

    // ===================================================================
    // Diagnostics: only the DELIBERATE network failures may appear. There must
    // be zero uncaught page errors and zero unexpected console/HTTP errors.
    // ===================================================================
    assert.deepEqual(diag.pageErrors, [], 'no uncaught page errors');
    const allowedConsole = (entry) => (
      /net::ERR_FAILED|net::ERR_INTERNET_DISCONNECTED|Failed to fetch|Load failed/i.test(entry.text)
    );
    const unexpectedConsole = diag.consoleErrors.filter((entry) => !allowedConsole(entry));
    assert.deepEqual(unexpectedConsole, [], `unexpected console errors: ${JSON.stringify(unexpectedConsole)}`);
    const unexpectedHttp = diag.httpErrors.filter((line) => !/^(401|403|409|423) /.test(line));
    assert.deepEqual(unexpectedHttp, [], `unexpected HTTP errors: ${JSON.stringify(unexpectedHttp)}`);
    // Nothing in the whole run should have produced a browser-visible 4xx/5xx
    // from the outbox UI except the intentional, network-level failures.
    const meaningfulFailures = diag.requestFailures.filter((f) => !/ERR_ABORTED/.test(f.error));
    assert.ok(meaningfulFailures.every((f) => f.path === '/api/v1/prompts'
      || f.path === '/api/v1/outbox/pause'
      || (f.path === '/api/v1/outbox' && /ERR_INTERNET_DISCONNECTED/.test(f.error))), `unexpected request failures: ${JSON.stringify(meaningfulFailures)}`);
    checks.diagnostics = {
      pageErrors: diag.pageErrors.length,
      consoleErrorsAllowed: diag.consoleErrors.length,
      allowedConsoleErrorPatterns: ['net::ERR_FAILED (deliberate prompt POST abort)', 'net::ERR_INTERNET_DISCONNECTED (context offline phase)'],
      unexpectedConsoleErrors: 0, unexpectedHttpErrors: 0,
      navigationAbortedRequests: diag.requestFailures.filter((f) => /ERR_ABORTED/.test(f.error)).length,
      requestFailures: meaningfulFailures,
      httpErrors: diag.httpErrors,
    };

    evidence.diagnostics = diag;
    evidence.defectsFound = [
      {
        id: 'OUTBOX-LIVE-1', status: 'fixed in this branch (apps/local-runtime/src/v3-style.css)',
        summary: 'The unified-sidebar guard `.sidebar.sidebar-model > :not(.side-head):not(#v3-sidebar-groups):not(#v3-sidebar-footer) { display:none !important }` hid #v3-outbox-indicator, which w123 inserts as a direct child of #v3-sidebar above #v3-sidebar-footer. In the real sidebar-model UI the offline outbox indicator was display:none (boundingBox null) — invisible to users, though the DOM-shim VM test could not see CSS. The guard now also exempts #v3-outbox-indicator, and the indicator is flex:0 0 auto so it cannot be squeezed. First live run failed on `boundingBox=null`; after the fix the indicator is visible at 251×53.',
        firstFailure: 'outbox indicator must be visible in the real sidebar (box=null)',
      },
      {
        id: 'OUTBOX-LIVE-2', status: 'fixed in this branch (apps/local-runtime/src/v3-client.js)',
        summary: 'After a conflict/failed entry was resolved (discard → the module keeps state failed, resolution discarded), the panel still offered Retry / Discard for it (POST resolve → 409 outbox/already-resolved), kept it under "Needs a decision", and the indicator kept showing "Failed items". The row renderer now omits resolution buttons for any entry with a resolution; needsAttention/recent split skips resolved rows (they appear as history under Recent actions); outboxStatus/modal summary subtract resolved failed rows from counts.failed. First live run failed on `timed out waiting for resolved row hides its action buttons`; after the fix the discarded row has zero action buttons, sits under Recent actions and the indicator is Outbox clear.',
        firstFailure: 'timed out waiting for resolved row hides its action buttons',
      },
    ];
    evidence.observations = [
      'The sidebar indicator is inserted by w123 as a direct child of #v3-sidebar above #v3-sidebar-footer; the sidebar-model guard had to exempt it (defect OUTBOX-LIVE-1).',
      'A truly offline browser (context.setOffline(true)) cannot reach even the loopback local runtime: the best-effort offline pause POST fails and no outbox entry can be written. The indicator still switches to Offline via the real offline event and the panel shows the offline note (asserted). The enqueue + reconnect path is proved with navigator.onLine=false + a real window offline event while only POST /api/v1/prompts is network-aborted, i.e. the documented w123 "local runtime may still be reachable while the browser is offline" model.',
      'While the browser reports offline the gate is persisted with reason=offline; the online event resumed that gate and flushed through the real in-process prompt executor. A manual/auth pause was not auto-resumed (unchanged w123 behaviour, covered by the VM test).',
      'The outbox list response omits payload; events contain no payload text; the panel, body text and web storage never showed the prompt texts or the session cookie.',
      'counts.failed from the module still counts resolved-discarded rows (state stays failed). The client now subtracts the resolved failed rows it can see for the indicator/modal "failed" count; a server-side resolved-failed count would be cleaner (app.js is out of this worker scope).',
    ];
    evidence.ok = true;
  } catch (error) {
    evidence.error = String((error && error.stack) || error);
    try { evidence.diagnostics = diag; } catch { /* noop */ }
    throw error;
  } finally {
    try { writeEvidence(); } catch { /* do not mask the assertion error */ }
    try { if (page) await page.unrouteAll?.({ behavior: 'ignoreErrors' }); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) { await new Promise((res) => server.close(res)); } } catch { /* best effort */ }
    try { if (runtime?.closeOfflineOutboxes) runtime.closeOfflineOutboxes(); } catch { /* best effort */ }
    try { if (runtime?.db?.close) runtime.db.close(); } catch { /* best effort */ }
    try { if (idp?.close) await idp.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const [key, value] of savedShallEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
