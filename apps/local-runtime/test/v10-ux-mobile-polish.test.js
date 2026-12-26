// UX-MOBILE-POLISH — deterministic CSS/DOM contract + opt-in authenticated /v3 Chromium proof.
//
// Default runs are static and hermetic (no server, browser, Keychain, network or credentials).
// With SHALL_V10_UX_MOBILE_POLISH=1 one temporary local runtime on a dynamic loopback port is
// started with in-memory SQLite, a fresh temp data dir and the gated loopback test IdP only.
// It signs in through the real auth landing and renders a synthetic long project name, Goal
// strip and two-row queue tray at a 390px CSS viewport in light/dark EN/AR. No model/provider,
// external origin, real account or Keychain is used. Every server/browser is closed in finally.
//
//   SHALL_V10_UX_MOBILE_POLISH=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   node --test apps/local-runtime/test/v10-ux-mobile-polish.test.js
//
// PHASE=before re-records the pre-fix baseline (no "after" assertions) so the pair is comparable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_UX_MOBILE_POLISH === '1';
const PHASE = process.env.SHALL_V10_UX_MOBILE_POLISH_PHASE === 'before' ? 'before' : 'after';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_UX_MOBILE_POLISH_OUT
  || (PHASE === 'before' ? 'reports/evidence/v10-ux-mobile-polish/before-evidence.json' : 'reports/evidence/v10-ux-mobile-polish/evidence.json');
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_UX_MOBILE_POLISH_SCREENSHOT_DIR || 'reports/evidence/v10-ux-mobile-polish';
const EVIDENCE_PATH = resolve(REPO_ROOT, EVIDENCE_RAW);
const SCREENSHOT_DIR = resolve(REPO_ROOT, SCREENSHOT_DIR_RAW);
const SHOT_PREFIX = `${PHASE}-`;

const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const CLIENT = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next local cache */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in authenticated local Chromium evidence: set SHALL_V10_UX_MOBILE_POLISH=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

// Gated loopback test IdP synthetic fixture only, not credentials.
const AUTH_CLIENT_ID = '1234567890-w685mobile.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'v10-mobile-polish-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'UX Mobile Polish Synthetic Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-v10-ux-mobile-polish-owner',
  email: 'v10-ux-mobile-polish-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
});
const PROJECT_NAME = 'UX Live Evidence Project';
const CONVERSATION_TITLE = 'UX Live Evidence Conversation';
const GOAL_TITLE = 'UX Live Goal';
const QUEUED_TITLE = 'UX Live Pending Synthetic Prompt';
const RUNNING_TITLE = 'Streaming snapshot';
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => {
    probe.once('error', rejectListen);
    probe.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function waitFor(page, fn, arg, label, timeout = 20000) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
  } catch (error) {
    throw new Error(`timed out waiting for ${label}: ${error.message}`);
  }
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true,
      issuer: claim.issuer,
      subject: claim.subject,
      verifiedAt: new Date().toISOString(),
      method: 'w685-ux-mobile-polish-synthetic-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id,
    issuer: AUTH_ISSUER,
    subject,
    idempotencyKey: `w685-ux-mobile-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id,
    proofToken: proof.token,
    confirmation: { type: 'w685-ux-mobile-polish-synthetic-identity' },
  });
}

const COMBOS = Object.freeze([
  { name: 'mobile-light-en', width: 390, height: 844, theme: 'light', locale: 'en' },
  { name: 'mobile-dark-en', width: 390, height: 844, theme: 'dark', locale: 'en' },
  { name: 'mobile-light-ar', width: 390, height: 844, theme: 'light', locale: 'ar' },
  { name: 'mobile-dark-ar', width: 390, height: 844, theme: 'dark', locale: 'ar' },
]);

// ---------------------------------------------------------------------------
// Static contract — the fix is CSS-layout only, uses logical properties, adds
// no raw colour/custom-property/motion and no new @media (the historical
// UX-RESPONSIVE-SHELL audit pins the V10 block to exactly two @media rules).
// ---------------------------------------------------------------------------
test('UX-MOBILE-POLISH: appended CSS stays inside the V10 block contract and scopes phone-only rules by container query', () => {
  const markerAt = CSS.indexOf('V10 UX-RESPONSIVE-SHELL — phone reflow');
  assert.ok(markerAt > 0, 'V10 responsive block marker present');
  const v10Start = CSS.lastIndexOf('/*', markerAt);
  const v10 = CSS.slice(v10Start).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal((v10.match(/@media/g) || []).length, 14, 'the historical two @media plus w834 token, w841 help review, w844 budget, w847 storage, w865 coverage, round251 rebrand and w891 approvals-center (two phone breakpoints) media');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(v10), false, 'no raw hex colours added');
  assert.equal(/(?:^|[;{])\s*--[\w-]+\s*:/m.test(v10), false, 'no new custom-property definitions');
  assert.equal(/(?:^|[;{])\s*(?:left|right)\s*:/i.test(v10), false, 'no physical left/right declarations');
  assert.equal(/-(?:left|right)\s*:/i.test(v10), false, 'no physical left/right shorthands');
  assert.equal(/\b(?:animation|transition)\s*:/i.test(v10), false, 'no motion added');
  assert.equal((v10.match(/\{/g) || []).length, (v10.match(/\}/g) || []).length, 'V10 block braces stay balanced');

  const polishAt = CSS.indexOf('V10 UX-MOBILE-POLISH');
  assert.ok(polishAt > markerAt, 'mobile-polish block is appended inside the V10 block after the responsive rules');
  const polish = CSS.slice(polishAt);
  assert.match(polish, /@container \(max-width: 620px\)/, 'phone-only rules use a container query (no new @media)');
  assert.match(polish, /container-type:\s*inline-size/, 'topbar is an inline-size query container');
  assert.match(polish, /#v3-header \.topbar-mobile-logo,/, 'decorative mobile logo is removed from the phone topbar');
  assert.match(polish, /#v3-header #v3-help-open-header,/, 'duplicate topbar Help opener is removed on phones (drawer keeps Help Center)');
  assert.match(polish, /#v3-header \.topbar-controls \.help-q \{ display: none; \}/, 'duplicate contextual topbar help trigger is hidden on phones');
  assert.match(polish, /#v3-project-select \{ max-inline-size:/, 'project select cap uses a logical inline size');
  assert.match(polish, /\.shall-pd-badge\s*\{[^}]*direction:\s*ltr;[^}]*unicode-bidi:\s*isolate;/, 'Tools count badge reads its own LTR run in RTL');
  assert.equal(/\.btn\.small|\.conv-more|\.brand-quick-controls/.test(polish), false, 'does not touch pinned selectors');
});

test('UX-MOBILE-POLISH: numeric/word chip text is bidi-isolated in the client templates', () => {
  assert.match(CLIENT, /queueCountsHtml\(.*?\)/, 'queue counts have an HTML helper');
  assert.match(CLIENT, /<bdi dir="ltr">\$\{esc\(queueCountsText/, 'queue tray counts render in an isolated LTR run');
  assert.match(CLIENT, /<summary class="muted small goal-strip-progress-summary"[^>]*><bdi dir="ltr">/, 'goal verified-percent summary is isolated');
  assert.match(CLIENT, /<span class="muted small"><bdi dir="ltr">\$\{esc\(goalPercentText/, 'goal progress text is isolated');
  assert.match(CLIENT, /<bdi dir="ltr">\$\{esc\(facts\)\}<\/bdi>/, 'goal facts line is isolated');
  assert.match(CLIENT, /<span class="queue-tray-counts" role="status" aria-live="polite">\$\{queueCountsHtml\(state\.queueCounts\)\}<\/span>/, 'queue count live region keeps its role and isolated run');
});

// ---------------------------------------------------------------------------
// Opt-in authenticated synthetic browser evidence.
// ---------------------------------------------------------------------------
test('UX-MOBILE-POLISH live: authenticated 390px synthetic shell — compact topbar, composer labels and RTL chip ordering', { skip: SKIP }, async () => {
  assert.ok(playwright, 'playwright-core is available when the opt-in test runs');
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const head = (() => {
    try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); } catch { return null; }
  })();
  const branch = (() => {
    try { return execFileSync('git', ['branch', '--show-current'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); } catch { return null; }
  })();

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  const savedNodeEnv = process.env.NODE_ENV;
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v10-ux-mobile-polish-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v10-ux-mobile-polish',
    task: 'UX-MOBILE-POLISH',
    phase: PHASE,
    generatedAt: startedAt,
    finishedAt: null,
    ok: false,
    envGated: true,
    defaultSkipped: true,
    workingTree: { head, branch },
    environment: {
      mode: 'real createApp + dynamic loopback HTTP server + temp in-memory SQLite + fresh temp dataDir + gated loopback test IdP + real /v3 in headless Chromium',
      syntheticOnly: true,
      outboundNetwork: 'guarded at the browser context: only the dynamic runtime origin and its loopback test IdP origin are allowed; other HTTP(S) requests are aborted and recorded',
      modelCalls: 0,
      realAccounts: 0,
      keychain: 'not used',
      browser: null,
      port: null,
    },
    fixtures: { projectName: PROJECT_NAME, conversationTitle: CONVERSATION_TITLE, goalTitle: GOAL_TITLE, queuedTitle: QUEUED_TITLE, runningTitle: RUNNING_TITLE },
    screenshots: [],
    metrics: {},
    errors: { pageErrors: [], consoleErrors: [], failedRequests: [], serverErrors: [] },
    requestOrigins: { allowedOrigins: [], counts: {}, externalBlocked: [] },
    limits: [
      'No full npm test, parallel browser suite, real account, live credential, external network, deployment, Kiorly access or spend.',
      'No live model/provider/Ollama call: prompt output/status is a synthetic temp-SQLite update after real prompt creation.',
      'CSS viewport emulation only (390×844); no physical phone, OS text scale, screen reader or axe pass is claimed.',
      'Arabic enables the shipped locale/RTL shell; detailed UI/form copy remains English by the app’s existing foundation.',
    ],
  };
  const metrics = evidence.metrics;
  const errors = evidence.errors;

  let runtime = null;
  let server = null;
  let idp = null;
  let browser = null;
  let context = null;
  let page = null;
  let tempBase = '';
  let base = '';
  let idpOrigin = '';
  let ws = '';
  let projectId = '';
  let conversationId = '';
  let goalId = '';
  let runningPromptId = '';
  let queuedPromptId = '';
  let allPageRequests = [];

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v10-ux-mobile-polish-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.environment.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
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
    idpOrigin = new URL(idp.baseUrl).origin;
    const allowedOrigins = [base, idpOrigin];
    evidence.requestOrigins.allowedOrigins = allowedOrigins;
    assert.ok(allowedOrigins.every((origin) => new URL(origin).hostname === '127.0.0.1'), 'runtime and test IdP are literal loopback origins');

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;
    delete process.env.NODE_ENV;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({
      headless: true,
      args: ['--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync', '--no-first-run', '--no-default-browser-check'],
    });
    evidence.environment.browser = browser.version();
    context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
    await context.route('**/*', async (route) => {
      const request = route.request();
      let url = null;
      try { url = new URL(request.url()); } catch { /* non-URL scheme */ }
      if (url && (url.protocol === 'http:' || url.protocol === 'https:') && !allowedOrigins.includes(url.origin)) {
        evidence.requestOrigins.externalBlocked.push(`${request.method()} ${url.origin}`);
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });
    page = await context.newPage();
    page.on('pageerror', (error) => errors.pageErrors.push(String(error.message || error).slice(0, 800)));
    page.on('console', (message) => { if (message.type() === 'error') errors.consoleErrors.push(message.text().slice(0, 800)); });
    page.on('request', (request) => allPageRequests.push(request.url()));
    page.on('requestfailed', (request) => errors.failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText || ''}`.slice(0, 1000)));
    page.on('response', (response) => {
      if (response.status() >= 400) {
        let pathname = response.url();
        try { pathname = new URL(pathname).pathname; } catch { /* keep URL */ }
        errors.serverErrors.push(`${response.status()} ${response.request().method()} ${pathname}`);
      }
    });

    // Real auth landing → gated loopback IdP → owner /v3.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await waitFor(page, () => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, 'signed-in /v3 workspace route', 30000);
    await waitFor(page, (name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, 'signed-in owner account label', 30000);
    await settleNetwork(page);
    ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.ok(ws, 'signed-in route carries the owner workspace');
    const authStatus = await page.evaluate(async () => {
      const res = await fetch('/api/v1/auth/status');
      return { status: res.status, body: await res.json() };
    });
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.signedIn, true);
    assert.equal(authStatus.body.testMode, true, 'only the gated loopback test IdP is active');

    const browserApi = async (method, path, body = null) => page.evaluate(async ({ method: m, path: p, body: b }) => {
      const init = { method: m, headers: {} };
      if (b !== null) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(b); }
      const res = await fetch(p, init);
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = text; }
      return { status: res.status, body: json };
    }, { method, path, body });
    const expectStatus = (result, status, label) => {
      assert.equal(result.status, status, `${label}: ${JSON.stringify(result.body).slice(0, 800)}`);
      return result.body;
    };

    // Seed synthetic data through the authenticated real HTTP API.
    const workspaces = expectStatus(await browserApi('GET', '/api/v1/workspaces'), 200, 'list owner workspaces');
    const primary = (workspaces.workspaces || []).find((entry) => entry.id === ws) || workspaces.workspaces?.[0];
    assert.ok(primary && primary.organizationId, 'owner workspace carries an organization');
    const project = expectStatus(await browserApi('POST', '/api/v1/projects', { name: PROJECT_NAME, workspaceId: ws }), 201, 'create synthetic project');
    projectId = project.project.id;
    const conversation = expectStatus(await browserApi('POST', '/api/v1/conversations', { projectId, title: CONVERSATION_TITLE }), 201, 'create synthetic conversation');
    conversationId = conversation.id;

    const now = () => new Date().toISOString();
    const running = expectStatus(await browserApi('POST', '/api/v1/prompts', {
      projectId, conversationId, promptText: 'Stream a synthetic markdown response one chunk at a time.', title: RUNNING_TITLE,
      mode: 'execute', priority: 'medium',
    }), 201, 'create synthetic running prompt');
    runningPromptId = running.id;
    runtime.db.prepare(`UPDATE prompt_runs SET status='running', output_text=?, started_at=?, model=?, provider=? WHERE id=? AND project_id=?`)
      .run('Synthetic streaming response for the mobile polish probe.\n\n', now(), 'synthetic-local-fixture', 'synthetic-fixture', running.id, projectId);
    const queued = expectStatus(await browserApi('POST', '/api/v1/prompts', {
      projectId, conversationId, promptText: 'Synthetic queued prompt for the inline queue', title: QUEUED_TITLE,
      mode: 'execute', priority: 'medium', queueOnly: true,
    }), 201, 'create synthetic queued prompt');
    queuedPromptId = queued.id;
    const goal = expectStatus(await browserApi('POST', '/api/v1/goals', {
      projectId, title: GOAL_TITLE, objective: 'Show a single composer-owned conversation Goal strip in the phone layout',
      acceptanceCriteria: [{ id: 'crit_a', text: 'Synthetic UX Mobile Polish criterion', weight: 1 }],
      budget: { limitUsd: 0, currency: 'USD' },
    }), 201, 'create synthetic Goal');
    goalId = goal.goal.id;
    expectStatus(await browserApi('POST', `/api/v1/goals/${goalId}/attach`, { conversationId }), 201, 'attach Goal to conversation');
    evidence.fixtures = { ...evidence.fixtures, workspaceId: ws, projectId, conversationId, goalId, runningPromptId, queuedPromptId };

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}&conversationId=${encodeURIComponent(conversationId)}`;
    const waitForChatReady = async () => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await waitFor(page, () => Boolean(document.querySelector('#v3-queue-ui .goal-strip-conversation')), null, 'composer-owned Goal strip', 30000);
      await waitFor(page, () => document.querySelectorAll('[data-queue-row]').length >= 2, null, 'two inline queue rows', 30000);
      await waitFor(page, () => document.querySelector('#v3-project-select')?.value === new URL(location.href).searchParams.get('projectId'), null, 'project select synced', 15000);
    };
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitForChatReady();
    await settleNetwork(page);

    const openQueueIfNeeded = async () => {
      const expanded = await page.evaluate(() => document.querySelector('[data-queue-toggle]')?.getAttribute('aria-expanded'));
      if (expanded !== 'true') {
        await page.locator('[data-queue-toggle]').click();
        await waitFor(page, () => document.querySelector('[data-queue-toggle]')?.getAttribute('aria-expanded') === 'true', null, 'inline queue expanded');
      }
      await page.waitForSelector(`[data-queue-row="${queuedPromptId}"] [data-queue-steer="${queuedPromptId}"]`, { state: 'visible', timeout: 15000 });
    };
    await openQueueIfNeeded();

    const measureUi = () => page.evaluate(() => {
      const root = document.documentElement;
      const view = document.querySelector('#v3-view');
      const visible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
      };
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10 };
      };
      const lineRects = (el) => {
        try {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
          const tops = new Set(rects.map((r) => Math.round(r.top)));
          return { count: tops.size, rects: rects.map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) })) };
        } catch { return { count: null, rects: [] }; }
      };
      const overlap = (a, b) => Boolean(a && b) && !(a.right <= b.x + 0.5 || b.right <= a.x + 0.5 || a.bottom <= b.y + 0.5 || b.bottom <= a.y + 0.5);

      const h1 = document.querySelector('#v3-view-title');
      const title = document.querySelector('.topbar-title');
      const controls = document.querySelector('.topbar-controls');
      const h1Rect = box(h1);
      const controlsRect = box(controls);
      const titleRect = box(title);
      const topbar = box(document.querySelector('#v3-header'));
      const h1Style = getComputedStyle(h1);
      const accessibleName = (el) => (el.getAttribute('aria-label') || (el.labels && el.labels[0] ? el.labels[0].textContent : '') || el.getAttribute('title') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const headerButtons = [...document.querySelectorAll('#v3-header button, #v3-header select, #v3-header a[href]')].filter(visible)
        .map((el) => ({ id: el.id || el.className || el.tagName, w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), name: accessibleName(el) }));
      const countsEl = document.querySelector('.queue-tray-counts');
      const summaryEls = [...document.querySelectorAll('.goal-strip-progress-summary')];
      const toolsBadge = document.querySelector('#v3-tools-picker .shall-pd-badge');
      const composerSelects = ['#v3-mode', '#v3-permission', '#v3-goal-button'].map((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { sel, text: (el.innerText || '').replace(/\s+/g, ' ').trim(), ...box(el), direction: cs.direction, visible: visible(el) };
      });
      const placeholder = document.querySelector('#v3-input')?.getAttribute('placeholder') || null;

      return {
        viewport: { width: innerWidth, height: innerHeight },
        docOverflow: root.scrollWidth - root.clientWidth,
        docScrollWidth: root.scrollWidth,
        rootClientWidth: root.clientWidth,
        viewOverflow: view ? view.scrollWidth - view.clientWidth : null,
        lang: root.lang,
        dir: root.dir,
        theme: root.dataset.theme || null,
        topbar,
        title: {
          text: h1?.textContent || '', ...h1Rect,
          lineCount: lineRects(h1).count,
          lines: lineRects(h1).rects,
          font: h1Style.font, lineHeight: h1Style.lineHeight, overflowWrap: h1Style.overflowWrap,
          scrollWidth: h1?.scrollWidth ?? null, clientWidth: h1?.clientWidth ?? null,
          trackWidth: titleRect?.w ?? null,
          overlapsControls: overlap(h1Rect, controlsRect),
          trackRight: titleRect?.right ?? null,
          controlsLeft: controlsRect?.x ?? null,
        },
        topbarControls: headerButtons,
        topbarLogoVisible: visible(document.querySelector('.topbar-mobile-logo')),
        helpHeaderVisible: visible(document.querySelector('#v3-help-open-header')),
        headerHelpQVisible: visible(document.querySelector('#v3-header .help-q')),
        duplicateEntryPoints: {
          sidebarHelpFooter: Boolean(document.querySelector('#v3-help-open-footer')),
          sidebarProjectSelect: Boolean(document.querySelector('#v3-sidebar-project')),
          sidebarWorkspaceSelect: Boolean(document.querySelector('#v3-sidebar-workspace')),
        },
        projectSelect: (() => {
          const el = document.querySelector('#v3-project-select');
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { ...box(el), value: el.value, label: el.selectedOptions?.[0]?.textContent || null, direction: cs.direction, visible: visible(el), labelText: el.labels?.[0]?.textContent || null };
        })(),
        controls: { visible: headerButtons.length, under24: headerButtons.filter((b) => b.w < 24 || b.h < 24).length, under44: headerButtons.filter((b) => b.w < 44 || b.h < 44).map((b) => b.id) },
        chips: {
          queueCounts: countsEl ? {
            text: countsEl.textContent.replace(/\s+/g, ' ').trim(),
            direction: getComputedStyle(countsEl).direction,
            bdiDir: countsEl.querySelector('bdi')?.getAttribute('dir') || null,
            bdiDirection: countsEl.querySelector('bdi') ? getComputedStyle(countsEl.querySelector('bdi')).direction : null,
            ...box(countsEl),
          } : null,
          goalProgress: summaryEls.map((el) => ({
            text: el.textContent.replace(/\s+/g, ' ').trim(),
            direction: getComputedStyle(el).direction,
            bdiDir: el.querySelector('bdi')?.getAttribute('dir') || null,
            bdiDirection: el.querySelector('bdi') ? getComputedStyle(el.querySelector('bdi')).direction : null,
            ...box(el),
          })),
          toolsBadge: toolsBadge ? {
            text: toolsBadge.textContent.replace(/\s+/g, ' ').trim(),
            direction: getComputedStyle(toolsBadge).direction,
            unicodeBidi: getComputedStyle(toolsBadge).unicodeBidi,
            ...box(toolsBadge),
          } : null,
        },
        composer: {
          box: box(document.querySelector('#v3-composer')),
          bar: box(document.querySelector('.composer-bar')),
          left: box(document.querySelector('.composer-left')),
          right: box(document.querySelector('.composer-right')),
          placeholder,
          placeholderLines: (() => { const ta = document.querySelector('#v3-input'); if (!ta) return null; const cs = getComputedStyle(ta); return Math.round((ta.getBoundingClientRect().height - 8) / parseFloat(cs.lineHeight || '22') * 10) / 10; })(),
          selects: composerSelects,
          goalButton: (() => { const el = document.querySelector('#v3-goal-button'); if (!el) return null; const r = el.getBoundingClientRect(); return { text: el.innerText.replace(/\s+/g, ' ').trim(), w: Math.round(r.width), h: Math.round(r.height) }; })(),
          goalDirection: document.querySelector('#v3-goal-button') ? getComputedStyle(document.querySelector('#v3-goal-button')).direction : null,
        },
        queueText: (document.querySelector('.queue-tray')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 700),
        structure: [...document.querySelectorAll('#v3-queue-ui > *, #v3-queue-ui .conversation-goal-header > *, #v3-view > .view-inner > *, #v3-view .goal-strip-conversation, #v3-view .conversation-goal-header > *')].slice(0, 40).map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 70),
            y: Math.round(r.y * 10) / 10, h: Math.round(r.height * 10) / 10, w: Math.round(r.width * 10) / 10,
            display: cs.display, topBorder: cs.borderTopWidth, overflowY: cs.overflowY,
            text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 90),
          };
        }),
      };
    });

    const recordShot = async (file, meta = {}) => {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const fullPath = join(SCREENSHOT_DIR, file);
      await page.screenshot({ path: fullPath, fullPage: false });
      const measured = await measureUi();
      const entry = {
        file,
        path: relative(REPO_ROOT, fullPath).split(sep).join('/'),
        sha256: sha256(readFileSync(fullPath)),
        bytes: statSync(fullPath).size,
        ...meta,
        ...measured,
      };
      evidence.screenshots.push(entry);
      return entry;
    };

    const applyCombo = async (combo) => {
      await page.setViewportSize({ width: combo.width, height: combo.height });
      await page.evaluate(({ theme, locale }) => {
        localStorage.setItem('shall.v3.theme', theme);
        localStorage.setItem('shall.v3.locale', locale);
      }, combo);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForChatReady();
      await openQueueIfNeeded();
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        const view = document.querySelector('#v3-view');
        if (view) { view.style.scrollBehavior = 'auto'; view.scrollTop = 0; view.style.scrollBehavior = ''; }
        const sidebar = document.querySelector('#v3-sidebar'); if (sidebar) sidebar.scrollTop = 0;
      });
      await sleep(150);
      await settleNetwork(page);
      const chrome = await page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir, theme: document.documentElement.dataset.theme || null, viewport: { width: innerWidth, height: innerHeight } }));
      assert.equal(chrome.theme, combo.theme, `${combo.name}: persisted theme applied`);
      assert.equal(chrome.lang, combo.locale, `${combo.name}: persisted locale applied`);
      assert.equal(chrome.dir, combo.locale === 'ar' ? 'rtl' : 'ltr', `${combo.name}: direction follows locale`);
      assert.deepEqual(chrome.viewport, { width: combo.width, height: combo.height }, `${combo.name}: viewport applied`);
    };

    for (const combo of COMBOS) {
      await applyCombo(combo);
      const shot = await recordShot(`${SHOT_PREFIX}${combo.name}.png`, { theme: combo.theme, locale: combo.locale, direction: combo.locale === 'ar' ? 'rtl' : 'ltr' });
      assert.ok(shot.docOverflow <= 1, `${combo.name}: no horizontal document overflow (${shot.docOverflow})`);
      assert.ok(shot.viewOverflow <= 1, `${combo.name}: no horizontal view overflow (${shot.viewOverflow})`);
      if (PHASE === 'after') {
        assert.equal(shot.title.overlapsControls, false, `${combo.name}: title does not overlap topbar controls`);
        assert.equal(shot.title.lineCount, 1, `${combo.name}: the Chat title is not split over multiple lines (${shot.title.lineCount})`);
        assert.ok(shot.title.trackWidth >= 56, `${combo.name}: title track has usable width (${shot.title.trackWidth})`);
        assert.equal(shot.topbarLogoVisible, false, `${combo.name}: decorative mobile logo freed from the phone topbar`);
        assert.equal(shot.helpHeaderVisible, false, `${combo.name}: duplicate topbar help opener hidden on phones`);
        assert.ok(shot.projectSelect && shot.projectSelect.visible, `${combo.name}: project select remains visible`);
        assert.ok(shot.projectSelect.w >= 56, `${combo.name}: project select keeps a readable width (${shot.projectSelect.w})`);
        assert.equal(shot.chips.queueCounts.bdiDir, 'ltr', `${combo.name}: queue counts carry an isolated LTR run`);
        assert.equal(shot.chips.queueCounts.bdiDirection, 'ltr', `${combo.name}: queue counts computed direction is LTR`);
        for (const gp of shot.chips.goalProgress) {
          assert.equal(gp.bdiDir, 'ltr', `${combo.name}: goal percent summary is isolated`);
          assert.equal(gp.bdiDirection, 'ltr', `${combo.name}: goal percent computed direction is LTR`);
        }
        if (shot.chips.toolsBadge) {
          assert.equal(shot.chips.toolsBadge.direction, 'ltr', `${combo.name}: tools count badge resolves LTR`);
          assert.equal(shot.chips.toolsBadge.unicodeBidi, 'isolate', `${combo.name}: tools count badge is bidi-isolated`);
        }
        assert.equal(shot.controls.under24, 0, `${combo.name}: no topbar control below 24px`);
        for (const control of shot.topbarControls) assert.ok(control.name && control.name.length > 0, `${combo.name}: visible topbar control ${control.id} keeps an accessible name`);
        assert.equal(shot.projectSelect.labelText, 'Project', `${combo.name}: project select keeps its label`);
        assert.equal(shot.duplicateEntryPoints.sidebarHelpFooter, true, `${combo.name}: Help Center stays in the drawer footer`);
        for (const sel of ['v3-menu', 'v3-palette-open']) {
          const b = shot.topbarControls.find((entry) => entry.id === sel);
          assert.ok(b && b.w >= 44 && b.h >= 44, `${combo.name}: #${sel} keeps its 44px target`);
        }
      }
    }

    // A 320px regression pass: no overflow and the title still resolves on one line.
    await applyCombo({ name: 'narrow-light-en', width: 320, height: 700, theme: 'light', locale: 'en' });
    const narrow = await recordShot(`${SHOT_PREFIX}narrow-light-en.png`, { theme: 'light', locale: 'en', direction: 'ltr', viewportName: 'narrow' });
    assert.ok(narrow.docOverflow <= 1, `320px: no horizontal document overflow (${narrow.docOverflow})`);
    if (PHASE === 'after') {
      assert.equal(narrow.title.overlapsControls, false, '320px: title does not overlap controls');
      assert.equal(narrow.title.lineCount, 1, `320px: title stays one line (${narrow.title.lineCount})`);
      assert.equal(narrow.controls.under24, 0, '320px: no topbar control below 24px');
    }
    await applyCombo({ name: 'narrow-dark-ar', width: 320, height: 700, theme: 'dark', locale: 'ar' });
    const narrowAr = await recordShot(`${SHOT_PREFIX}narrow-dark-ar.png`, { theme: 'dark', locale: 'ar', direction: 'rtl', viewportName: 'narrow' });
    assert.ok(narrowAr.docOverflow <= 1, `320px AR: no horizontal document overflow (${narrowAr.docOverflow})`);
    if (PHASE === 'after') {
      assert.equal(narrowAr.title.overlapsControls, false, '320px AR: title does not overlap controls');
      assert.equal(narrowAr.title.lineCount, 1, `320px AR: title stays one line (${narrowAr.title.lineCount})`);
    }

    // Metric rollup + hygiene.
    const originCounts = {};
    for (const raw of allPageRequests) {
      let url = null;
      try { url = new URL(raw); } catch { continue; }
      if (url.protocol === 'http:' || url.protocol === 'https:') originCounts[url.origin] = (originCounts[url.origin] || 0) + 1;
    }
    evidence.requestOrigins.counts = originCounts;
    assert.deepEqual(evidence.requestOrigins.externalBlocked, [], 'no non-loopback request was attempted');
    assert.deepEqual(Object.keys(originCounts).sort(), [base, idpOrigin].sort(), 'browser HTTP(S) requests go only to the loopback runtime and loopback test IdP');
    assert.deepEqual(errors.pageErrors, [], 'no browser page errors');
    assert.deepEqual(errors.failedRequests, [], 'no failed browser requests');
    assert.deepEqual(errors.serverErrors, [], 'no unexpected failed HTTP responses');
    assert.deepEqual(errors.consoleErrors, [], 'no browser console errors');
    metrics.screenshots = evidence.screenshots.length;
    metrics.viewports = [...new Set(evidence.screenshots.map((s) => `${s.viewport.width}x${s.viewport.height}`))];
    metrics.after = PHASE === 'after';

    evidence.ok = true;
  } catch (error) {
    evidence.error = { name: error?.name || 'Error', message: String(error?.message || error).slice(0, 2000), stack: String(error?.stack || '').slice(0, 6000) };
    throw error;
  } finally {
    try { writeEvidence(); } catch { /* preserve the primary failure */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => { server.close(resolveClose); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedNodeEnv;
  }
});
