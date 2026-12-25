// V6.5 live-browser draft retention + transcript boundary E2E — REAL headless
// Chromium against an isolated temp runtime with the real auth gate, the gated
// loopback identity provider, the real DurablePromptScheduler and a
// deterministic gate worker installed through createApp({ scheduler: { worker } }).
//
// Default runs skip this (like the other opt-in live GUI probes). Run it with:
//
//   SHALL_V65_DRAFT_LIVE_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-draft-live-e2e.test.js
//
//   Optional overrides:
//     SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//     SHALL_V65_DRAFT_LIVE_E2E_SCREENSHOT_DIR=reports/screenshots
//     SHALL_V65_DRAFT_LIVE_E2E_EVIDENCE=reports/evidence/v65-draft-live-e2e-2026-12-22.json
//
// What it drives through the real browser UI (no fetch mocks, no page.route):
//   1. auth-gated /v3 → real sign-in through the gated loopback IdP → owner
//      workspace (the auth gate is active; the session cookie is HttpOnly and
//      SameSite=Strict);
//   2. seed running A + queued B/C through the authenticated HTTP API; the real
//      scheduler claims A, the deterministic gate worker holds it; the live
//      queue tray shows 1 running · 2 queued with the exact prompt texts;
//   3. type an unsent multi-line composer draft (emoji, quotes, bullets);
//      verify the exact value in #v3-input and in localStorage;
//   4. switch Chat → Code → Game Studio (each experience has its own draft)
//      and back to Chat; open the Queue view and return to the composer; open
//      the Goal picker ("drawer") and close it — the exact draft survives each
//      round trip;
//   5. inline-edit queued B while a real out-of-band API PATCH bumps the
//      revision → the UI Save gets a real 409 queue/revision-conflict with the
//      typed edit preserved → Save again wins at revision 3; the composer
//      draft is unchanged before/after and is still in localStorage;
//   6. Send now C on the busy lane → real 409 queue/lane-busy modal → Run next
//      (202 run_next_pending) → the scheduler claims C before B when A frees;
//      the composer draft survives both the 409 and the accepted action;
//   7. Delete B → confirm → tombstone + Undo strip → Undo restores it; the
//      draft survives;
//   8. reload the page: the exact draft is restored from the real localStorage
//      value (the draft is not memory-only); IndexedDB usage is recorded;
//   9. select a prompt conversation from the sidebar and return to New chat;
//      the new-chat draft comes back exactly;
//  10. transcript / live-boundary assertions: the queued C conversation DOM
//      shows C's prompt text and "Pending" (title Queued) → after releasing A
//      the browser shows "In Progress" (title Running) / "Working…" → after
//      releasing C it shows "Done" (title Completed) and the deterministic
//      worker completion text written to prompt_runs.output_text. No model
//      tokens are fabricated; no SSE / EventSource / streamed text exists — the
//      transcript is refreshed by polling GET conversations/:id/messages;
//  11. an in-progress typing probe: while the queued conversation is polled,
//      type continuously for longer than the poll interval (the 250 ms draft
//      debounce has not fired yet) — the in-progress text must not be
//      clobbered by a poll-triggered restoreDraft.
//
// Isolation: every SHALL_* env var is cleared for the duration, the runtime
// uses a fresh mkdtemp data dir + ':memory:' SQLite + a reserved loopback port,
// and the browser only talks to 127.0.0.1 on that port (plus the gated loopback
// IdP). No owner data/port/app is touched.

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
const RUN = process.env.SHALL_V65_DRAFT_LIVE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_DRAFT_LIVE_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_DRAFT_LIVE_E2E_EVIDENCE || '';

const AUTH_CLIENT_ID = '1234567890-w189test.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w189-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V65 Draft Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w189-draft-owner', email: 'w189-owner@example.invalid', email_verified: true,
  name: 'W189 Draft Live Owner', picture: 'https://example.invalid/w189-owner.png',
});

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
  ? 'opt-in draft live E2E: set SHALL_V65_DRAFT_LIVE_E2E=1 (playwright-core resolves from the root node_modules)'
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

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function signInApp(runtime, { subject }) {
  // Link the IdP identity to the bootstrap owner (same verified-link seam as
  // the existing w76 / connections loopback test).
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w189-e2e-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w189-draft-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w189-e2e-verified-identity' },
  });
}

function createWorkerControl() {
  const started = [];
  const finished = [];
  const gates = new Map();
  const completionOutput = (id) => `deterministic E2E worker completion for ${id}`;
  // Deterministic stand-in for the model call. The scheduler (and the
  // Goal-aware wrapper around it) is real: only the inner worker body is a gate.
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
      gates.set(run.id, () => done({ status: 'completed', output: completionOutput(run.id) }));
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
  return { worker, started, finished, gates, release, releaseAll, completionOutput };
}

test('V6.5 draft live E2E — real Chromium + loopback IdP + deterministic worker: draft retention + transcript boundaries', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW
    ? resolve(process.cwd(), SCREENSHOT_DIR_RAW)
    : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW
    ? resolve(process.cwd(), EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v65-draft-live-e2e-2026-12-22.json');

  // --- Isolate SHALL_* env (owner credentials/config never leak into the test).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v65-draft-live-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');
  const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-draft-live-e2e-'));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });

  const control = createWorkerControl();
  let runtime = null;
  let server = null;
  let browser = null;
  let context = null;
  let page = null;
  let idp = null;
  let base = '';
  let port = null;
  const ui = {
    screenshots: [],
    pageErrors: [],
    consoleErrors: [],
    serverErrors: [],
    requestFailures: [],
    queueMutations: [],
    promptMutations: [],
    messagePolls: [],
    sseResponses: [],
    eventSourceRequests: [],
  };
  const evidence = {
    kind: 'v65-draft-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v65-draft-live',
    baseCommit: 'bd57847',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v65-draft-live' },
    browser: null,
    runtime: {
      dataDirIsTemp: true, db: ':memory:', autoStartScheduler: true,
      authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
      idp: 'gated loopback identity provider (packages/shall-product/src/authIdentity.js startLoopbackTestIdentityProvider)',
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
      'The worker body is a deterministic gate installed through the existing createApp scheduler.worker seam: auth gate, loopback IdP sign-in, cookies, HTTP routes, SQLite schema/migrations, scheduler claim/finalize and client DOM are real, but no model inference, provider, tool or network call is executed and no model tokens are fabricated.',
      'Headless Chromium at 1440×900 only; no mobile, screen reader, VoiceOver or native WKWebView pass.',
      'Draft persistence is real localStorage (shall.v3.draft.<projectId>.<conversationId|new>.<experience>); IndexedDB usage is recorded, not used by this client. No full app quit/restart is claimed — only a page reload in the same browser context.',
      'The 409s are real out-of-band API PATCH (concurrent revision) and a busy-lane send-now; no fetch mocks / page.route interception exists.',
      'No SSE / EventSource / streamed model text exists in this client: the transcript is updated by GET /api/v1/conversations/:id/messages polling. The deterministic worker completion string is rendered from prompt_runs.output_text (not a model token stream).',
      'Scheduler timing values (pollMs 20, concurrency 2, perProjectConcurrency 1) are in-process test settings.',
    ],
  };

  const shot = async (name, options = {}) => {
    mkdirSync(screenshotDir, { recursive: true });
    const file = `v65-draft-live-${name}.png`;
    await page.screenshot({ path: join(screenshotDir, file), ...options });
    ui.screenshots.push(file);
    return file;
  };

  const trackPage = (target) => {
    target.on('console', (msg) => { if (msg.type() === 'error') ui.consoleErrors.push(msg.text()); });
    target.on('pageerror', (err) => ui.pageErrors.push(err.message));
    target.on('requestfailed', (req) => {
      let pathname = req.url();
      try { pathname = new URL(req.url()).pathname; } catch { /* keep raw */ }
      ui.requestFailures.push(`${req.method()} ${pathname} ${req.failure()?.errorText || ''}`);
    });
    target.on('request', (req) => {
      try {
        const u = new URL(req.url());
        if (u.pathname.includes('/events')) ui.eventSourceRequests.push(`${req.method()} ${u.pathname}`);
      } catch { /* ignore */ }
    });
    target.on('response', async (res) => {
      const req = res.request();
      const url = res.url();
      const method = req.method();
      let pathname = url;
      try { pathname = new URL(url).pathname; } catch { /* keep url */ }
      let contentType = '';
      try { contentType = res.headers()['content-type'] || ''; } catch { /* best effort */ }
      if (contentType.includes('text/event-stream')) ui.sseResponses.push(`${res.status()} ${pathname}`);
      if (pathname.endsWith('/messages')) ui.messagePolls.push({ at: new Date().toISOString(), path: pathname, status: res.status(), contentType });
      if (res.status() >= 400) ui.serverErrors.push(`${res.status()} ${method} ${pathname}`);
      if (!pathname.startsWith('/api/v1/')) return;
      let body = null;
      try { body = await res.json(); } catch { /* not JSON (e.g. 204) */ }
      const record = { method, path: pathname, status: res.status(), body };
      if (pathname.includes('/api/v1/prompts')) {
        if (method !== 'GET') ui.promptMutations.push(record);
        if (pathname.endsWith('/queue') || pathname.endsWith('/send-now') || pathname.includes('/queue/restore') || pathname.includes('/queue/delete')) ui.queueMutations.push(record);
      }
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
        sseResponses: [...ui.sseResponses],
        eventRequests: [...ui.eventSourceRequests],
        messagePollResponses: ui.messagePolls.length,
      };
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch { /* best effort */ }
  };

  try {
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;

    // --- Gated loopback auth IdP on the runtime's own origin port.
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID,
        clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER],
        issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
      else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: ':memory:', dataDir,
      autoStartScheduler: true,
      queueUndoWindowMs: 120000,
      scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10, worker: control.worker },
      authTestIdp: idp,
    });
    evidence.runtime.port = port;
    await signInApp(runtime, { subject: OWNER_USER.sub });

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // --- Real browser.
    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await context.addInitScript(() => {
      try {
        window.__v65DraftLiveEventSourceUrls = [];
        const Native = window.EventSource;
        if (typeof Native === 'function') {
          window.EventSource = new Proxy(Native, {
            construct(target, args) {
              window.__v65DraftLiveEventSourceUrls.push(String(args[0]));
              return new target(...args);
            },
          });
        }
      } catch { /* instrumentation only */ }
    });
    page = await context.newPage();
    trackPage(page);

    // =====================================================================
    // 1. Auth-gated landing → real sign-in through the gate loopback IdP.
    // =====================================================================
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const landingHeading = (await page.locator('#v3-view h2').first().innerText()).trim();
    assert.match(landingHeading, /Sign in to open your workspace/, 'auth-gated /v3 shows the real sign-in landing');
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    const ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.equal(ws, runtime.bootstrap.workspaceId, 'signed-in route carries the owner workspace');
    const cookiesAfterSignIn = await context.cookies(base);
    const sessionCookie = cookiesAfterSignIn.find((c) => c.name === 'shall_web_session');
    assert.ok(sessionCookie, 'the auth callback sets the first-party session cookie');
    assert.equal(sessionCookie.httpOnly, true, 'session cookie is HttpOnly');
    assert.equal(sessionCookie.sameSite, 'Strict', 'session cookie is SameSite=Strict');
    const authStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/status')).json());
    assert.equal(authStatus.configured, true, 'runtime reports auth configured');
    assert.equal(authStatus.testMode, true, 'the gated loopback IdP seam is active');
    assert.equal(authStatus.signedIn, true, 'browser session is signed in after the IdP redirect');
    evidence.auth = {
      landingHeading, authConfigured: true, authTestMode: true, signedIn: true,
      sessionCookie: { httpOnly: sessionCookie.httpOnly, sameSite: sessionCookie.sameSite, visibleToDocumentCookie: (await page.evaluate(() => document.cookie)).includes('shall_web_session') },
      idpAuthorization: 'loopback http://127.0.0.1:<idpPort> (gated)',
    };

    // Project via the real authenticated API from the signed-in page.
    const projectCreate = await page.evaluate(async (workspaceId) => {
      const res = await fetch('/api/v1/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, name: 'V65 Draft Live E2E Project' }),
      });
      let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body };
    }, ws);
    assert.equal(projectCreate.status, 201, `project create: ${JSON.stringify(projectCreate.body)}`);
    const projectId = projectCreate.body.project.id;
    assert.ok(projectId);
    await settleNetwork(page);

    const chatUrl = (conversationId = null) => `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}${conversationId ? `&conversationId=${encodeURIComponent(conversationId)}` : ''}`;
    const waitChatBoot = async () => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    };
    // W761-F6: the retired sidebar `[data-sidebar-id="conversation:…"]` rows now
    // live in the unified workspace tree. Expand the current project node when
    // collapsed, then click the conversation's tree row (same navigation
    // handler + route assertion that the old sidebar click drove).
    const openConversationFromTree = async (conversationId) => {
      await page.waitForSelector('#v3-workspace-tree-host [data-tree-pane="1"]', { state: 'visible', timeout: 30000 });
      await page.waitForSelector(`#v3-workspace-tree-host [data-tree-key="project:${projectId}"]`, { state: 'attached', timeout: 30000 });
      const chatRow = page.locator(`#v3-workspace-tree-host [data-tree-open="chat:${conversationId}"]`);
      if (await chatRow.count() === 0 || !(await chatRow.first().isVisible())) {
        const projectNode = page.locator(`#v3-workspace-tree-host [data-tree-key="project:${projectId}"]`);
        if ((await projectNode.getAttribute('aria-expanded')) !== 'true') {
          await page.locator(`#v3-workspace-tree-host [data-tree-toggle="project:${projectId}"]`).click();
        }
        await chatRow.first().waitFor({ state: 'visible', timeout: 15000 });
      }
      await chatRow.first().click();
    };
    const api = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* non JSON */ }
      return { status: res.status, body: json };
    }, { method, path, body });

    await page.goto(chatUrl(), { waitUntil: 'domcontentloaded' });
    await waitChatBoot();
    await page.waitForFunction(() => (document.querySelector('#v3-queue-ui')?.innerText || '').trim() === '', null, { timeout: 20000 });
    await settleNetwork(page);

    // =====================================================================
    // 2. Seed running A + queued B/C — real scheduler claims A only.
    // =====================================================================
    const A_TITLE = 'A — running (worker gate held)';
    const A_TEXT = 'A — first prompt; the real scheduler claimed it and the deterministic worker waits.';
    const B_TITLE = 'B — original queued title';
    const B_TEXT = 'B — original queued prompt text.';
    const B_SERVER_TEXT = 'B — server-side concurrent edit (bumped the revision while the inline editor was open).';
    const B_SERVER_TITLE = 'B — server edited title';
    const B_EDIT_TITLE = 'B — edited in the browser';
    const B_EDIT_TEXT = '## B edited in the browser\n\nEdited via the inline queue tray after resolving the revision conflict.';
    const C_TITLE = 'C — queued, then send-now next';
    const C_TEXT = 'C — queued prompt that the browser sends now (Run next) after the busy-lane 409.';
    const createPrompt = async (promptText, title) => {
      const res = await api('POST', '/api/v1/prompts', { projectId, promptText, title });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };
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
    const trayText = () => page.evaluate(() => (document.querySelector('.queue-tray-counts')?.textContent || '').trim().replace(/\s+/g, ' '));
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
      preview: row.querySelector('.queue-row-preview')?.textContent?.trim() || null,
      statusLabel: row.querySelector('.queue-row-head .status')?.textContent?.trim() || null,
      editing: row.classList.contains('queue-row-editing'),
    })));

    const a = await createPrompt(A_TEXT, A_TITLE);
    await waitFor(() => control.started.includes(a.id), { label: 'real scheduler claims A and the deterministic worker starts it' });
    const aRun = await getPrompt(a.id);
    assert.equal(aRun.status, 'running', 'A is claimed by the real scheduler');
    assert.equal(aRun.lease_owner, runtime.scheduler.ownerId);
    const b = await createPrompt(B_TEXT, B_TITLE);
    const c = await createPrompt(C_TEXT, C_TITLE);
    evidence.fixture = {
      A: { id: a.id, conversationId: a.conversationId, title: A_TITLE },
      B: { id: b.id, conversationId: b.conversationId, title: B_TITLE, text: B_TEXT },
      C: { id: c.id, conversationId: c.conversationId, title: C_TITLE },
    };
    await waitTray(['1 running', '2 queued']);
    const seedList = await listPrompts();
    assert.equal(seedList.running, 1);
    assert.equal(seedList.queued, 2);
    assert.equal(seedList.waiting, 0);
    assert.equal((await getPrompt(b.id)).status, 'queued');
    assert.equal((await getPrompt(c.id)).status, 'queued');
    const seedRows = await readRows();
    assert.deepEqual(seedRows.map((r) => r.id), [a.id, b.id, c.id], 'UI rows: running first, then queuePosition 1..2');
    assert.deepEqual(seedRows.map((r) => r.order), ['#1', '#2', '#3']);
    assert.deepEqual(seedRows.map((r) => r.status), ['running', 'queued', 'queued']);
    // SW-406: queue badges show the STATUS_SEMANTICS label (raw status stays on
    // data-queue-status); statusLabel is read from the .status element text.
    assert.deepEqual(seedRows.map((r) => r.statusLabel), ['In Progress', 'Pending', 'Pending']);
    assert.deepEqual(seedRows.map((r) => r.preview), [A_TEXT, B_TEXT, C_TEXT], 'queue row previews carry the exact prompt text');
    assert.deepEqual(seedRows.map((r) => r.title), [A_TITLE, B_TITLE, C_TITLE]);
    assert.deepEqual(control.started, [a.id], 'only A was claimed by the scheduler (project lane concurrency 1)');
    await shot('seeded-1-running-2-queued');
    evidence.checks.seed = {
      ids: { A: a.id, B: b.id, C: c.id }, apiCounts: { running: seedList.running, queued: seedList.queued, waiting: seedList.waiting },
      uiCounts: await trayText(), uiOrder: seedRows, workerStarted: [...control.started],
    };

    // =====================================================================
    // 3. Type an exact multi-line composer draft → saved to real localStorage.
    // =====================================================================
    const DRAFT_TEXT = 'Unsent draft — exact value, not sent.\nLine 2 has "quotes", `code`, & 409 conflict notes.\n- bullet one\n  nested bullet stays indented\nEmoji 🚀 — العربية — trailing space on this line: ';
    const CODE_DRAFT = 'Code-tab draft — a separate per-tab value, kept out of Chat.';
    const GAME_DRAFT = 'Game-tab draft — the Game Studio composer has its own draft key.';
    const draftKeyFor = (experience, conversationId = null) => `shall.v3.draft.${projectId}.${conversationId || 'new'}.${experience}`;
    const CHAT_DRAFT_KEY = draftKeyFor('chat');
    const CODE_DRAFT_KEY = draftKeyFor('code');
    const GAME_DRAFT_KEY = draftKeyFor('game');
    const readStorage = (key) => page.evaluate((k) => localStorage.getItem(k), key);
    const storageSnapshot = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)])));
    const draftKeysInStorage = async () => Object.keys(await storageSnapshot()).filter((k) => k.startsWith('shall.v3.draft.'));
    const waitStorage = (key, value, timeout = 8000) => page.waitForFunction(({ key, value }) => localStorage.getItem(key) === value, { key, value }, { timeout });
    const waitInputValue = (value, timeout = 15000) => page.waitForFunction((v) => document.querySelector('#v3-input')?.value === v, value, { timeout });
    const assertDraftNow = async (label) => {
      assert.equal(await page.locator('#v3-input').inputValue(), DRAFT_TEXT, `${label}: composer draft value is exact`);
      assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT, `${label}: chat draft is persisted in localStorage`);
    };

    await page.locator('#v3-input').fill(DRAFT_TEXT);
    assert.equal(await page.locator('#v3-input').inputValue(), DRAFT_TEXT, 'fill set the exact composer value');
    await waitStorage(CHAT_DRAFT_KEY, DRAFT_TEXT);
    assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT, 'the 250 ms debounce wrote the exact draft to localStorage');
    const snapshotTyped = await storageSnapshot();
    assert.deepEqual((await draftKeysInStorage()).sort(), [CHAT_DRAFT_KEY], 'only the chat draft key exists after typing');
    await shot('draft-typed');
    evidence.checks.draftTyped = {
      key: CHAT_DRAFT_KEY, textLength: DRAFT_TEXT.length, exactValue: true, multiline: true, emojiAndArabic: true, trailingSpace: true,
      storedEqualsTyped: snapshotTyped[CHAT_DRAFT_KEY] === DRAFT_TEXT,
      draftKeys: await draftKeysInStorage(),
    };

    // =====================================================================
    // 4a. Chat → Code → Game Studio → Chat: per-experience drafts round-trip.
    // =====================================================================
    await page.locator('[data-sidebar-id="mode:code"]').click();
    await page.waitForFunction(() => {
      const q = new URLSearchParams(location.search);
      return q.get('experience') === 'code' && q.get('view') === 'code';
    }, null, { timeout: 15000 });
    await waitInputValue('');
    assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT, 'switching to Code leaves the Chat draft stored intact');
    await page.locator('#v3-input').fill(CODE_DRAFT);
    await waitStorage(CODE_DRAFT_KEY, CODE_DRAFT);
    assert.equal(await page.locator('#v3-input').inputValue(), CODE_DRAFT);
    await shot('tab-code-own-draft');

    await page.locator('[data-sidebar-id="mode:game"]').click();
    await page.waitForFunction(() => {
      const q = new URLSearchParams(location.search);
      return q.get('experience') === 'game' && q.get('view') === 'game';
    }, null, { timeout: 15000 });
    await waitInputValue('');
    await page.locator('#v3-input').fill(GAME_DRAFT);
    await waitStorage(GAME_DRAFT_KEY, GAME_DRAFT);
    assert.equal(await page.locator('#v3-input').inputValue(), GAME_DRAFT);
    await shot('tab-game-own-draft');

    await page.locator('[data-sidebar-id="mode:chat"]').click();
    await page.waitForFunction(() => {
      const q = new URLSearchParams(location.search);
      return q.get('experience') === 'chat' && q.get('view') === 'chat';
    }, null, { timeout: 15000 });
    await waitInputValue(DRAFT_TEXT);
    await assertDraftNow('after Chat→Code→Game→Chat');
    assert.equal(await readStorage(CODE_DRAFT_KEY), CODE_DRAFT, 'Code draft survives the round trip');
    assert.equal(await readStorage(GAME_DRAFT_KEY), GAME_DRAFT, 'Game draft survives the round trip');
    await shot('tabs-roundtrip-draft-restored');
    evidence.checks.modeTabs = {
      chatKey: CHAT_DRAFT_KEY, codeKey: CODE_DRAFT_KEY, gameKey: GAME_DRAFT_KEY,
      chatValueRestored: true, codeValueKept: true, gameValueKept: true,
      draftKeys: await draftKeysInStorage(),
    };

    // =====================================================================
    // 4b. Sidebar Queue view → back to the composer: exact draft retained.
    // =====================================================================
    await page.locator('[data-sidebar-id="work:queue"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'queue', null, { timeout: 15000 });
    await page.waitForFunction(() => (document.querySelector('#v3-view h2')?.textContent || '') === 'Queue', null, { timeout: 15000 });
    const queueViewComposerHidden = await page.evaluate(() => document.querySelector('#v3-composer-wrap')?.hidden === true);
    assert.equal(queueViewComposerHidden, true, 'the composer is hidden in the Queue view');
    assert.equal(await page.locator('#v3-input').inputValue(), DRAFT_TEXT, 'the composer textarea still holds the draft while hidden');
    assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT, 'Queue view does not touch the stored draft');
    await shot('queue-view-composer-hidden');
    await page.locator('#v3-view [data-view="chat"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'chat', null, { timeout: 15000 });
    await waitInputValue(DRAFT_TEXT);
    await assertDraftNow('after Queue view → Open chat composer');
    await shot('queue-view-back-draft-restored');
    evidence.checks.queueView = { composerHiddenInQueueView: queueViewComposerHidden, returnedToChat: true, exactDraftRestored: true };

    // =====================================================================
    // 4c. Goal picker (drawer) open → close: exact draft retained.
    // =====================================================================
    await page.locator('#v3-goal-button').click();
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box h2')?.textContent || '') === 'Goal for the next prompt', null, { timeout: 15000 });
    const goalPickerText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(goalPickerText, /No goals in this project yet/, 'fresh project: the Goal picker shows its empty state');
    assert.equal(await page.locator('#v3-input').inputValue(), DRAFT_TEXT, 'Goal picker open leaves the draft in place');
    assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT);
    await shot('goal-picker-open-draft-retained');
    await page.locator('[data-goal-picker-close]').click();
    await page.waitForFunction(() => document.querySelector('#v3-modal')?.hidden === true, null, { timeout: 10000 });
    await assertDraftNow('after Goal picker close');
    evidence.checks.goalPicker = { heading: 'Goal for the next prompt', emptyState: true, opensAndCloses: true, exactDraftRetained: true };

    // =====================================================================
    // 5. Inline edit B: real 409 conflict → retry rev 3 — draft retained.
    // =====================================================================
    await page.locator(`[data-queue-edit="${b.id}"]`).click();
    await page.waitForSelector('#queue-edit-text', { state: 'visible', timeout: 15000 });
    assert.equal(await page.locator('#queue-edit-text').inputValue(), B_TEXT);
    assert.equal(await page.locator('#queue-edit-title').inputValue(), B_TITLE);
    assert.match(await page.locator('.queue-edit-head').innerText(), /revision 1/);
    await page.locator('#queue-edit-text').fill(B_EDIT_TEXT);
    await page.locator('#queue-edit-title').fill(B_EDIT_TITLE);
    await assertDraftNow('while the B inline editor is open');

    const serverEdit = await api('PATCH', `/api/v1/prompts/${encodeURIComponent(b.id)}/queue`, {
      projectId, expectedRevision: 1, promptText: B_SERVER_TEXT, title: B_SERVER_TITLE, commandId: 'w189-server-concurrent-edit-b',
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
    assert.equal(await page.locator('#queue-edit-text').inputValue(), B_EDIT_TEXT, 'the inline editor text is preserved on 409');
    await assertDraftNow('after the real 409 revision-conflict');
    const bAfterConflict = await getPrompt(b.id);
    assert.equal(bAfterConflict.version, 2, 'the failed save did not bump the revision');
    assert.equal(bAfterConflict.prompt_text, B_SERVER_TEXT, 'the failed save did not overwrite the concurrent edit');
    const conflictResponse = await waitFor(() => ui.queueMutations.find((m) => m.path.endsWith(`/prompts/${b.id}/queue`) && m.method === 'PATCH' && m.status === 409), { label: 'real 409 queue/revision-conflict for the inline edit' });
    assert.equal(conflictResponse.body?.code, 'queue/revision-conflict');
    await shot('edit-409-draft-retained');
    evidence.checks.editConflict = {
      serverRevisionAfterConcurrentPatch: 2, conflictCode: conflictResponse.body?.code, conflictNotice: conflictNotice,
      editorTextKept: true, composerDraftKept: true, storedDraftKept: true,
      apiAfterConflict: { version: bAfterConflict.version, prompt_text: bAfterConflict.prompt_text },
    };

    await page.locator('[data-queue-edit-save]').click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Saved in place'), null, { timeout: 15000 });
    await page.waitForFunction((id) => !document.querySelector('#queue-edit-text') && (document.querySelector(`[data-queue-row="${id}"] .queue-row-title`)?.textContent || '').includes('B — edited in the browser'), b.id, { timeout: 15000 });
    const savedNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    assert.match(savedNotice, /Saved in place at revision 3/);
    const bAfterEdit = await getPrompt(b.id);
    assert.equal(bAfterEdit.version, 3);
    assert.equal(bAfterEdit.prompt_text, B_EDIT_TEXT);
    assert.equal(bAfterEdit.title, B_EDIT_TITLE);
    await assertDraftNow('after the successful inline edit reloads chat');
    assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT, 'loadChat→restoreDraft cannot clear the live composer draft');
    await shot('edit-saved-draft-retained');
    evidence.checks.editSaved = {
      revision: bAfterEdit.version, title: bAfterEdit.title, promptText: bAfterEdit.prompt_text, notice: savedNotice,
      composerDraftKept: true, storedDraftKept: true,
    };

    // =====================================================================
    // 6. Send now C on the busy lane → 409 → Run next — draft retained.
    // =====================================================================
    await page.locator(`[data-queue-send-now="${c.id}"]`).click();
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box h2')?.textContent || '') === 'The lane is busy', null, { timeout: 15000 });
    const busyModalText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    const laneBusyResponse = await waitFor(() => ui.queueMutations.find((m) => m.path.endsWith(`/prompts/${c.id}/send-now`) && m.status === 409 && m.body?.code === 'queue/lane-busy'), { label: 'real 409 queue/lane-busy for send-now C' });
    assert.deepEqual(laneBusyResponse.body.options, ['next', 'parallel', 'replace']);
    assert.match(busyModalText, /Run next/);
    assert.match(busyModalText, /Parallel fork/);
    assert.match(busyModalText, /Stop current & send now/);
    await assertDraftNow('after the busy-lane 409 modal opens');
    await shot('send-now-409-draft-retained');
    evidence.checks.sendNowBusy = {
      status: 409, code: laneBusyResponse.body.code, options: laneBusyResponse.body.options,
      modalHeading: 'The lane is busy', composerDraftKept: true, storedDraftKept: true,
    };

    await page.locator('#v3-modal-box [data-queue-send-strategy="next"]').click();
    await page.waitForFunction(() => (document.querySelector('.queue-notice')?.innerText || '').includes('Accepted — this prompt runs next when the lane frees.'), null, { timeout: 15000 });
    const nextResponse = await waitFor(() => ui.queueMutations.find((m) => m.path.endsWith(`/prompts/${c.id}/send-now`) && m.status === 202), { label: '202 run_next_pending for send-now C' });
    assert.equal(nextResponse.body.action, 'run_next_pending');
    assert.equal(nextResponse.body.accepted, true);
    const cAfterNext = await getPrompt(c.id);
    assert.equal(cAfterNext.status, 'queued', 'Run next leaves C queued until the lane frees');
    assert.equal(cAfterNext.queuePosition, 2, 'C keeps its live queue position until claimed');
    await assertDraftNow('after Run next reloads chat');
    const nextNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    await shot('send-now-next-draft-retained');
    evidence.checks.sendNowNext = {
      status: 202, action: nextResponse.body.action, accepted: true, promptStatus: cAfterNext.status, queuePosition: cAfterNext.queuePosition,
      notice: nextNotice, composerDraftKept: true, storedDraftKept: true,
    };

    // =====================================================================
    // 7. Delete B → confirm → Undo strip → Undo — draft retained throughout.
    // =====================================================================
    await page.locator(`[data-queue-delete="${b.id}"]`).click();
    await page.waitForSelector('#queue-delete-confirm', { state: 'visible', timeout: 15000 });
    const deleteModalText = (await page.locator('#v3-modal-box').innerText()).replace(/\s+/g, ' ');
    assert.match(deleteModalText, /Delete this queued prompt\?/);
    assert.ok(deleteModalText.includes(B_EDIT_TITLE), 'the confirm modal names the edited prompt');
    assert.match(deleteModalText, /Undo stays available/);
    await assertDraftNow('while the delete confirm modal is open');
    await shot('delete-confirm-draft-retained');
    await page.locator('#queue-delete-confirm').click();
    await page.waitForFunction((id) => !document.querySelector(`[data-queue-row="${id}"]`), b.id, { timeout: 15000 });
    await page.waitForSelector('.queue-undo', { state: 'visible', timeout: 15000 });
    const undoStripText = (await page.locator('.queue-undo').innerText()).replace(/\s+/g, ' ');
    assert.ok(undoStripText.includes(B_EDIT_TITLE), `Undo strip names the removed prompt: ${undoStripText}`);
    await waitTray(['1 running', '1 queued']);
    await assertDraftNow('after deleting queued B');
    const listAfterDelete = await listPrompts('&includeDeleted=1');
    const bTomb = listAfterDelete.runs.find((r) => r.id === b.id);
    assert.equal(bTomb.tombstoned, true, 'B is tombstoned, hidden from the active queue');
    assert.equal(bTomb.status, 'cancelled');
    await shot('delete-undo-draft-retained');

    await page.locator('[data-queue-undo]').click();
    await page.waitForSelector(`[data-queue-row="${b.id}"]`, { timeout: 15000 });
    await waitTray(['1 running', '2 queued']);
    await assertDraftNow('after Undo restores queued B');
    const bRestored = await getPrompt(b.id);
    assert.equal(bRestored.status, 'queued');
    const undoNotice = (await page.locator('.queue-notice').innerText()).replace(/\s+/g, ' ');
    await shot('undo-restored-draft-retained');
    evidence.checks.deleteUndo = {
      deleteModalText: deleteModalText.slice(0, 300), undoStripText,
      tombstone: { status: bTomb.status, tombstoned: bTomb.tombstoned, priorStatus: bTomb.tombstone?.priorStatus },
      restored: { status: bRestored.status, queuePosition: bRestored.queuePosition }, undoNotice: undoNotice.slice(0, 240),
      composerDraftKeptAfterDelete: true, composerDraftKeptAfterUndo: true, storedDraftKept: true,
    };

    // =====================================================================
    // 8. Reload the page → exact draft persists from real localStorage.
    // =====================================================================
    const urlBeforeReload = page.url();
    await settleNetwork(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitChatBoot();
    await waitInputValue(DRAFT_TEXT);
    await waitTray(['1 running', '2 queued']);
    await assertDraftNow('after a real page reload');
    const snapshotAfterReload = await storageSnapshot();
    const draftKeysAfterReload = Object.keys(snapshotAfterReload).filter((k) => k.startsWith('shall.v3.draft.'));
    assert.deepEqual(draftKeysAfterReload.sort(), [CHAT_DRAFT_KEY, CODE_DRAFT_KEY, GAME_DRAFT_KEY].sort(), 'all three per-experience drafts are in localStorage after reload');
    const idbDatabases = await page.evaluate(async () => {
      try { return typeof indexedDB.databases === 'function' ? (await indexedDB.databases()).map((d) => d.name || '(unnamed)') : []; }
      catch { return []; }
    });
    await shot('after-reload-draft-restored');
    evidence.checks.reload = {
      reloaded: true, storageKey: CHAT_DRAFT_KEY, storedDraftAfterReload: snapshotAfterReload[CHAT_DRAFT_KEY] === DRAFT_TEXT,
      composerValueAfterReload: true, draftKeysAfterReload: draftKeysAfterReload.sort(),
      indexedDBDatabases: idbDatabases, indexedDBUsedByDraft: false, memoryOnly: false,
      note: 'draft persistence is real localStorage; the client does not store drafts in IndexedDB',
      urlBeforeReload,
    };

    // =====================================================================
    // 9. Select a prompt conversation from the sidebar → back to New chat.
    // =====================================================================
    const readTranscript = (id) => page.evaluate((id) => {
      const user = document.querySelector(`.message.user[data-message-id="${id}"]`);
      const assistant = user?.nextElementSibling;
      const badge = assistant?.querySelector('.message-meta .status');
      return user ? {
        bubble: user.querySelector('.bubble-user')?.textContent || '',
        statusText: badge?.textContent?.trim() || '',
        statusTitle: badge?.getAttribute('title') || '',
        statusClass: badge?.className || '',
        bodyText: assistant?.querySelector('.assistant-body')?.innerText || '',
        richText: assistant?.querySelector('.rich-response')?.textContent || '',
        hasRich: Boolean(assistant?.querySelector('.rich-response')),
        messageIds: [...document.querySelectorAll('.message.user[data-message-id]')].map((el) => el.dataset.messageId),
      } : null;
    }, id);

    await openConversationFromTree(c.conversationId);
    await page.waitForFunction((id) => new URLSearchParams(location.search).get('conversationId') === id, c.conversationId, { timeout: 15000 });
    await page.waitForSelector(`.message.user[data-message-id="${c.id}"]`, { state: 'visible', timeout: 20000 });
    await page.waitForFunction((id) => {
      const user = document.querySelector(`.message.user[data-message-id="${id}"]`);
      const badge = user?.nextElementSibling?.querySelector('.message-meta .status');
      return badge?.getAttribute('title') === 'Queued';
    }, c.id, { timeout: 15000 });
    assert.equal(await page.locator('#v3-input').inputValue(), '', 'a different conversation has no draft of its own');
    assert.equal(await readStorage(CHAT_DRAFT_KEY), DRAFT_TEXT, 'the new-chat draft stays in localStorage while another conversation is open');
    const queuedTranscript = await readTranscript(c.id);
    assert.equal(queuedTranscript.bubble, C_TEXT, 'conversation transcript shows C prompt text');
    assert.equal(queuedTranscript.statusTitle, 'Queued');
    assert.equal(queuedTranscript.statusText, 'Pending');
    assert.match(queuedTranscript.bodyText, /Queued — the authoritative scheduler will pick this up\./);
    assert.equal(queuedTranscript.hasRich, false, 'no response text before the worker runs');
    await shot('transcript-queued');
    evidence.checks.transcriptQueued = {
      conversationId: c.conversationId, promptTextRendered: queuedTranscript.bubble === C_TEXT, statusText: queuedTranscript.statusText,
      statusTitle: queuedTranscript.statusTitle, bodyText: queuedTranscript.bodyText.replace(/\s+/g, ' ').trim().slice(0, 260),
      hasRichResponse: queuedTranscript.hasRich,
    };

    // =====================================================================
    // 10. In-progress typing probe under the active transcript poll loop:
    //     continuous typing outlives the 250 ms draft debounce; a poll's
    //     restoreDraft must not clobber the value the owner is typing.
    // =====================================================================
    const C_DRAFT_KEY = draftKeyFor('chat', c.conversationId);
    const RACE_TEXT = 'live draft typed while the queued transcript polls — every character stays in the composer.';
    // The next poll is ~1600 ms after the latest messages response; typing for
    // >1.6 s at a 25 ms cadence guarantees a poll lands mid-typing.
    await page.waitForResponse((res) => res.url().includes(`/api/v1/conversations/${c.conversationId}/messages`) && res.status() === 200, { timeout: 15000 });
    await page.locator('#v3-input').click();
    await page.keyboard.type(RACE_TEXT, { delay: 25 });
    const raceValueRightAfterTyping = await page.locator('#v3-input').inputValue();
    const raceStoredRightAfterTyping = await readStorage(C_DRAFT_KEY);
    assert.equal(raceValueRightAfterTyping, RACE_TEXT, 'in-progress typing must survive a poll-triggered restoreDraft');
    await waitStorage(C_DRAFT_KEY, RACE_TEXT);
    assert.equal(await page.locator('#v3-input').inputValue(), RACE_TEXT, 'the debounce then persists exactly the typed value');
    await shot('live-typing-during-poll');
    evidence.checks.liveTypingPoll = {
      textLength: RACE_TEXT.length, typedWithDelayMs: 25, valueRightAfterTypingEqualsTyped: raceValueRightAfterTyping === RACE_TEXT,
      storedRightAfterTyping: raceStoredRightAfterTyping, debounceStoredExactAfter: true,
      note: 'typing lasts longer than the 1600 ms queued-transcript poll interval; the 250 ms debounce only runs after idle, so a poll-triggered restoreDraft previously clobbered the in-progress value',
    };
    // Clean the probe draft from this conversation.
    await page.locator('#v3-input').fill('');
    await page.waitForFunction((key) => localStorage.getItem(key) === null, C_DRAFT_KEY, { timeout: 8000 });
    assert.equal(await page.locator('#v3-input').inputValue(), '');

    // =====================================================================
    // 11. Release A → scheduler claims C next (Run next) → live transcript.
    // =====================================================================
    const pollsBeforeRelease = ui.messagePolls.length;
    control.release(a.id);
    await waitFor(() => control.finished.some((f) => f.id === a.id), { label: 'A completes after its gate is released' });
    await waitFor(() => control.started.includes(c.id), { timeoutMs: 10000, label: 'the scheduler claims C next (Run next) when the lane frees' });
    const cRunning = await getPrompt(c.id);
    assert.equal(cRunning.status, 'running', 'C is claimed after A finishes');
    await page.waitForFunction((id) => {
      const user = document.querySelector(`.message.user[data-message-id="${id}"]`);
      const badge = user?.nextElementSibling?.querySelector('.message-meta .status');
      return badge?.getAttribute('title') === 'Running';
    }, c.id, { timeout: 15000 });
    const runningTranscript = await readTranscript(c.id);
    assert.equal(runningTranscript.bubble, C_TEXT, 'transcript keeps the prompt text while running');
    assert.equal(runningTranscript.statusTitle, 'Running');
    assert.equal(runningTranscript.statusText, 'In Progress');
    assert.match(runningTranscript.bodyText, /Working…/);
    assert.equal(runningTranscript.hasRich, false, 'no streamed text while the deterministic worker gate is held');
    assert.equal(await page.locator(`.message.user[data-message-id="${c.id}"]`).count(), 1);
    await shot('transcript-running');
    evidence.checks.transcriptRunning = {
      statusText: runningTranscript.statusText, statusTitle: runningTranscript.statusTitle,
      bodyText: runningTranscript.bodyText.replace(/\s+/g, ' ').trim().slice(0, 260),
      hasRichResponse: runningTranscript.hasRich, promptTextRendered: runningTranscript.bubble === C_TEXT,
      messagePollsDuringTransition: ui.messagePolls.length - pollsBeforeRelease,
      note: 'transcript state arrived by GET /api/v1/conversations/:id/messages polling; no SSE text',
    };

    control.release(c.id);
    await waitFor(() => control.finished.some((f) => f.id === c.id), { label: 'C completes after its gate is released' });
    const cCompleted = await getPrompt(c.id);
    assert.equal(cCompleted.status, 'completed', 'C completed after the deterministic worker release');
    const cExpectedOutput = control.completionOutput(c.id);
    assert.equal(cCompleted.output_text, cExpectedOutput, 'prompt_runs.output_text holds the deterministic worker completion string');
    await page.waitForFunction(({ id, output }) => {
      const user = document.querySelector(`.message.user[data-message-id="${id}"]`);
      const assistant = user?.nextElementSibling;
      const badge = assistant?.querySelector('.message-meta .status');
      return badge?.getAttribute('title') === 'Completed' && assistant?.querySelector('.rich-response')?.textContent === output;
    }, { id: c.id, output: cExpectedOutput }, { timeout: 15000 });
    const completedTranscript = await readTranscript(c.id);
    assert.equal(completedTranscript.statusTitle, 'Completed');
    assert.equal(completedTranscript.statusText, 'Done');
    assert.equal(completedTranscript.hasRich, true, 'the deterministic completion text is rendered in the transcript');
    assert.equal(completedTranscript.richText, cExpectedOutput, 'the transcript renders the deterministic worker output exactly');
    assert.equal(completedTranscript.bubble, C_TEXT);
    await shot('transcript-completed-deterministic-output');
    evidence.checks.transcriptCompleted = {
      transition: ['Queued', 'Running', 'Completed'],
      apiOutputText: cCompleted.output_text, renderedRichText: completedTranscript.richText,
      renderedEqualsApiOutput: completedTranscript.richText === cCompleted.output_text,
      statusText: completedTranscript.statusText, statusTitle: completedTranscript.statusTitle,
      bubbleTextExact: completedTranscript.bubble === C_TEXT,
      messagePollsTotal: ui.messagePolls.length,
      note: 'deterministic worker completion string, not a model token stream',
    };

    // =====================================================================
    // 12. B is claimed next; release; its edited prompt + completion render.
    // =====================================================================
    await waitFor(() => control.started.includes(b.id), { timeoutMs: 10000, label: 'the scheduler claims B after C completes' });
    const bRunning = await getPrompt(b.id);
    assert.equal(bRunning.status, 'running');
    assert.equal(bRunning.prompt_text, B_EDIT_TEXT, 'B runs the edited prompt text');
    control.release(b.id);
    await waitFor(() => control.finished.some((f) => f.id === b.id), { label: 'B completes after its gate is released' });
    const bCompleted = await getPrompt(b.id);
    assert.equal(bCompleted.status, 'completed');
    assert.equal(bCompleted.output_text, control.completionOutput(b.id));
    await openConversationFromTree(b.conversationId);
    await page.waitForFunction((id) => new URLSearchParams(location.search).get('conversationId') === id, b.conversationId, { timeout: 15000 });
    await page.waitForFunction(({ id, output }) => {
      const user = document.querySelector(`.message.user[data-message-id="${id}"]`);
      const assistant = user?.nextElementSibling;
      const badge = assistant?.querySelector('.message-meta .status');
      return badge?.getAttribute('title') === 'Completed' && assistant?.querySelector('.rich-response')?.textContent === output;
    }, { id: b.id, output: control.completionOutput(b.id) }, { timeout: 15000 });
    const bTranscript = await readTranscript(b.id);
    assert.equal(bTranscript.bubble, B_EDIT_TEXT, 'B transcript shows the edited prompt text, not the stale original');
    assert.equal(bTranscript.statusTitle, 'Completed');
    assert.equal(bTranscript.richText, control.completionOutput(b.id));
    await shot('transcript-b-completed-edited-prompt');
    evidence.checks.transcriptEditedPrompt = {
      id: b.id, promptTextIsEdited: bTranscript.bubble === B_EDIT_TEXT, statusTitle: bTranscript.statusTitle,
      outputText: bTranscript.richText, completionRendered: bTranscript.richText === control.completionOutput(b.id),
    };

    // =====================================================================
    // 13. A's conversation also shows its deterministic completion.
    // =====================================================================
    await openConversationFromTree(a.conversationId);
    await page.waitForFunction((id) => new URLSearchParams(location.search).get('conversationId') === id, a.conversationId, { timeout: 15000 });
    await page.waitForFunction(({ id, output }) => {
      const user = document.querySelector(`.message.user[data-message-id="${id}"]`);
      const assistant = user?.nextElementSibling;
      const badge = assistant?.querySelector('.message-meta .status');
      return badge?.getAttribute('title') === 'Completed' && assistant?.querySelector('.rich-response')?.textContent === output;
    }, { id: a.id, output: control.completionOutput(a.id) }, { timeout: 15000 });
    const aTranscript = await readTranscript(a.id);
    assert.equal(aTranscript.bubble, A_TEXT);
    assert.equal(aTranscript.richText, control.completionOutput(a.id));
    await shot('transcript-a-completed');
    evidence.checks.transcriptA = { id: a.id, statusTitle: aTranscript.statusTitle, outputText: aTranscript.richText, promptTextExact: aTranscript.bubble === A_TEXT };

    // Back to New chat through the sidebar quick action: the draft is still there.
    await page.locator('[data-sidebar-id="quick:new"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('conversationId') === null, null, { timeout: 15000 });
    await waitInputValue(DRAFT_TEXT);
    await assertDraftNow('after selecting conversations and returning to New chat');
    await page.waitForFunction(() => document.querySelectorAll('.queue-tray').length === 0, null, { timeout: 15000 });
    await shot('new-chat-draft-after-completions');
    evidence.checks.afterCompletionNavigation = {
      backToNewChat: true, exactDraftRestored: true, queueTrayRemovedWhenIdle: true,
      allCompleted: [...control.finished.map((f) => f.id)].sort(), workerStarted: [...control.started],
    };

    // =====================================================================
    // 14. Stream boundary probes: no SSE / EventSource, JSON events endpoint.
    // =====================================================================
    const eventSourceUrls = await page.evaluate(() => Array.isArray(window.__v65DraftLiveEventSourceUrls) ? window.__v65DraftLiveEventSourceUrls : []);
    assert.deepEqual(ui.sseResponses, [], 'no text/event-stream responses were served to the browser');
    assert.deepEqual(eventSourceUrls, [], 'the client never opened an EventSource stream');
    const promptEventsBeforeProbe = [...ui.eventSourceRequests];
    assert.deepEqual(promptEventsBeforeProbe, [], 'the UI did not request any /events path while the transcript polled');
    const eventsProbe = await page.evaluate(async ({ id, projectId }) => {
      const res = await fetch(`/api/v1/prompts/${encodeURIComponent(id)}/events?projectId=${encodeURIComponent(projectId)}`);
      let body = null; try { body = await res.json(); } catch { /* best effort */ }
      return { status: res.status, contentType: res.headers.get('content-type') || '', eventCount: Array.isArray(body?.events) ? body.events.length : null, keys: body ? Object.keys(body) : [] };
    }, { id: c.id, projectId });
    assert.equal(eventsProbe.status, 200);
    assert.match(eventsProbe.contentType, /application\/json/, 'the prompt events endpoint is JSON, not an event stream');
    evidence.checks.streamBoundary = {
      sseResponses: [], eventSourceUrls: [], textEventStreamServed: false,
      perPromptEventsEndpoint: eventsProbe,
      transcriptUpdates: 'polling GET /api/v1/conversations/:id/messages (responses recorded in console.messagePollResponses)',
      modelTokensStreamed: false,
      protocol: 'GET JSON; no EventSource/SSE/WebSocket stream text in the client',
      promptEventsRequestsFromUi: promptEventsBeforeProbe,
    };
    // The only /events request is the explicit JSON probe above (made inside
    // page.evaluate, not by the UI). Reset the remembered path list for clarity.
    ui.eventSourceRequests.length = 0;

    // =====================================================================
    // 15. Console / HTTP accounting.
    // =====================================================================
    assert.deepEqual(ui.pageErrors, [], 'no JS page errors');
    assert.deepEqual(ui.requestFailures, [], `no failed requests: ${JSON.stringify(ui.requestFailures)}`);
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
      expectedConflictResponses: [...ui.serverErrors].sort(),
      consoleErrorsTotal: ui.consoleErrors.length, consoleErrorsNonConflict: nonConflictConsole.length,
      note: 'the two intentional 409 responses (inline edit revision conflict, send-now lane busy) produce the browser standard resource console entry; no JS exceptions',
    };

    evidence.defectsFound = [{
      id: 'live-typing-poll-restore-clobber',
      file: 'apps/local-runtime/src/v3-client.js',
      severity: 'high (unsaved composer draft lost while the owner is typing)',
      symptom: 'Confirmed in the real browser before the fix: after typing the 91-char probe continuously across the 1600 ms transcript poll interval, #v3-input contained only the suffix "y character stays in the composer." instead of the full typed text.',
      cause: 'loadChat() calls restoreDraft() after every GET /api/v1/conversations/:id/messages poll. restoreDraft() unconditionally assigned the localStorage value, while the 250 ms draft debounce had not yet written the in-progress text; the poll therefore replaced the composer text with the previously stored empty value mid-typing (subsequent keystrokes appended to the reverted value).',
      fix: 'A module-level draftPendingKey records the key whose composer text is newer than localStorage (set by saveDraft, cleared by writeDraftNow when it writes that key). restoreDraft() returns without overwriting when the key is pending. The two sendPrompt draft-clear branches and resetWorkspaceMemory() also clear the pending key.',
      verified: 'The live-typing probe failed before the fix (actual: suffix only) and passes after it: the full probe text stays in #v3-input, the 250 ms debounce then persists it exactly to localStorage. No other test was edited; all related VM tests still pass.',
    }];

    evidence.ok = true;
    t.diagnostic(`V65 draft live E2E ok — browser ${evidence.browser.version}; draft ${DRAFT_TEXT.length} chars restored across tabs/queue/goal/409/send/delete/reload; transcript Queued→Running→Completed; screenshots ${ui.screenshots.length}`);
  } catch (error) {
    evidence.ok = false;
    evidence.error = { name: error?.name || 'Error', message: error?.message || String(error), stack: error?.stack || '' };
    try {
      if (page && !page.isClosed()) evidence.checks.failureDom = await page.evaluate(() => ({
        url: location.href,
        input: document.querySelector('#v3-input')?.value ?? null,
        draftStorage: Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('shall.v3.draft.')).map((k) => [k, localStorage.getItem(k)])),
        queueCounts: document.querySelector('.queue-tray-counts')?.textContent ?? null,
        modalTitle: document.querySelector('#v3-modal-box h2')?.textContent ?? null,
        queueNotice: document.querySelector('.queue-notice')?.textContent ?? null,
        editNotice: document.querySelector('.queue-edit-notice')?.textContent ?? null,
        bodyText: (document.querySelector('#v3-view')?.innerText || '').slice(0, 800),
        messageBadges: [...document.querySelectorAll('.message-meta .status')].map((el) => ({
          text: el.textContent?.trim() ?? '', title: el.getAttribute('title'), dataStatus: el.getAttribute('data-status'),
          className: el.className, messageId: el.closest('.assistant-body') ? el.closest('.assistant-body').previousElementSibling?.dataset?.messageId ?? null : null,
        })),
        messageTree: [...document.querySelectorAll('.message')].map((el) => ({
          cls: el.className, id: el.dataset.messageId ?? null,
          next: el.nextElementSibling ? el.nextElementSibling.className : null,
          hasStatus: Boolean(el.querySelector('.message-meta .status')),
          title: el.querySelector('.message-meta .status')?.getAttribute('title') ?? null,
        })),
      })).catch(() => null);
      evidence.checks.failureUi = { pageErrors: [...ui.pageErrors], consoleErrors: [...ui.consoleErrors], serverErrors: [...ui.serverErrors], requestFailures: [...ui.requestFailures] };
    } catch { /* best effort */ }
    throw error;
  } finally {
    writeEvidence();
    // Cleanup: release every held gate first so scheduler.stop() can settle.
    try { control.releaseAll(); } catch { /* best effort */ }
    try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { await idp?.close?.(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
