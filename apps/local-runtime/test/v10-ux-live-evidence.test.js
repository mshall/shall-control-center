// UX-LIVE-EVIDENCE — opt-in authenticated local-Chromium proof of the integrated V10 UX candidate.
//
// Default runs skip. The live run starts ONE temporary local runtime on a dynamic loopback port
// with an in-memory SQLite DB, a fresh temp data dir and the existing gated loopback test IdP.
// The browser signs in through the real auth landing → loopback IdP → /v3, then uses the real
// workspace-tree, queue/goal/Steer, rich-response, theme and locale UI. Prompt output and all
// fixture names are synthetic; no model call, vendor, external origin, real account or Keychain.
//
//   SHALL_V10_UX_LIVE_EVIDENCE=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_V10_UX_LIVE_EVIDENCE_OUT=reports/evidence/v10-ux-live-evidence/evidence.json \
//   SHALL_V10_UX_LIVE_EVIDENCE_SCREENSHOT_DIR=reports/evidence/v10-ux-live-evidence \
//   node --test apps/local-runtime/test/v10-ux-live-evidence.test.js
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
const RUN_LIVE = process.env.SHALL_V10_UX_LIVE_EVIDENCE === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_UX_LIVE_EVIDENCE_OUT || 'reports/evidence/v10-ux-live-evidence/evidence.json';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V10_UX_LIVE_EVIDENCE_SCREENSHOT_DIR || 'reports/evidence/v10-ux-live-evidence';
const EVIDENCE_PATH = resolve(REPO_ROOT, EVIDENCE_RAW);
const SCREENSHOT_DIR = resolve(REPO_ROOT, SCREENSHOT_DIR_RAW);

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
  ? 'opt-in authenticated local Chromium evidence: set SHALL_V10_UX_LIVE_EVIDENCE=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

// The gated loopback test IdP only. These are synthetic local-only fixtures, not credentials.
const AUTH_CLIENT_ID = '1234567890-w682uxlive.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'v10-ux-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'UX Live Evidence Synthetic Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-v10-ux-live-owner',
  email: 'v10-ux-live-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
});
const SEARCH_QUERY = 'UX Live';
const MOVE_TITLE = 'UX Live Move Chat';
const GOAL_TITLE = 'UX Live Goal';
const STEER_GUIDANCE = 'Owner guidance: keep the synthetic fixture local and report revision 2.';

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
      method: 'w682-ux-live-evidence-synthetic-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id,
    issuer: AUTH_ISSUER,
    subject,
    idempotencyKey: `w682-ux-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id,
    proofToken: proof.token,
    confirmation: { type: 'w682-ux-live-evidence-synthetic-identity' },
  });
}

const COMBOS = Object.freeze([
  { name: 'desktop-light-en', viewportName: 'desktop', width: 1440, height: 900, theme: 'light', locale: 'en' },
  { name: 'desktop-dark-en', viewportName: 'desktop', width: 1440, height: 900, theme: 'dark', locale: 'en' },
  { name: 'mobile-light-en', viewportName: 'mobile', width: 390, height: 844, theme: 'light', locale: 'en' },
  { name: 'mobile-dark-en', viewportName: 'mobile', width: 390, height: 844, theme: 'dark', locale: 'en' },
  { name: 'desktop-light-ar', viewportName: 'desktop', width: 1440, height: 900, theme: 'light', locale: 'ar' },
  { name: 'desktop-dark-ar', viewportName: 'desktop', width: 1440, height: 900, theme: 'dark', locale: 'ar' },
  { name: 'mobile-light-ar', viewportName: 'mobile', width: 390, height: 844, theme: 'light', locale: 'ar' },
  { name: 'mobile-dark-ar', viewportName: 'mobile', width: 390, height: 844, theme: 'dark', locale: 'ar' },
]);

test('UX-LIVE-EVIDENCE — authenticated loopback Chromium: persisted tree search/selection/safe move, single-home Goal + inline Steer, stable rich table/list/RTL, responsive light/dark EN/AR', { skip: SKIP }, async () => {
  assert.ok(playwright, 'playwright-core is available when the opt-in test runs');
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const head = (() => {
    try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); }
    catch { return null; }
  })();
  const branch = (() => {
    try { return execFileSync('git', ['branch', '--show-current'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); }
    catch { return null; }
  })();

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  const savedNodeEnv = process.env.NODE_ENV;
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v10-ux-live-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v10-ux-live-evidence',
    task: 'UX-LIVE-EVIDENCE',
    generatedAt: startedAt,
    finishedAt: null,
    ok: false,
    envGated: true,
    defaultSkipped: true,
    workingTree: { head, branch, expectedHead: 'fe752de864b30dff008ce35901b0619ecadb8e49' },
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
    fixtures: {},
    checks: {},
    metrics: {
      screenshots: [],
      errors: { pageErrors: [], consoleErrors: [], failedRequests: [], serverErrors: [], steerResponseStatuses: [] },
      requestOrigins: { allowedOrigins: [], counts: {}, externalBlocked: [] },
      skipped: [
        'Physical phone, OS text scaling and a real screen-reader/axe pass were not exercised; 390×844 and 1440×900 are Chromium CSS viewport emulations.',
        'No live model/provider/Ollama call: completed prompt outputs and the running stream snapshot are synthetic rows written to temp SQLite.',
        'before/after means the same authenticated candidate before and after its persisted UX actions, not a source-code diff or pre-fix code checkout.',
        'Arabic enables the shipped locale/RTL shell and tree chrome; the existing UI deliberately leaves some detailed form copy English.',
      ],
      missing: [],
    },
    limits: [
      'No full npm test, parallel browser suite, real account, live credential, external network, deployment, Kiorly access or spend.',
      'Only new test/doc/evidence files were added; product source/CSS/help/workspace/rich/v3-client and existing tests/pins/R01 were not edited.',
      'No pixel-diff baseline is asserted; image hashes are recorded for tamper/check reproducibility only.',
      'Steer records guidance for the prompt’s next admitted claim; it is not a mid-run injection and no worker/model executes here.',
    ],
  };
  const metrics = evidence.metrics;
  const checks = evidence.checks;

  let runtime = null;
  let server = null;
  let idp = null;
  let browser = null;
  let context = null;
  let page = null;
  let tempBase = '';
  let base = '';
  let idpOrigin = '';
  let allowedOrigins = [];
  let ws = '';
  let ws2 = '';
  let organizationId = '';
  let projectId = '';
  let conversationId = '';
  let goalId = '';
  let generalChatKey = '';
  let queuedPromptId = '';
  let queuedPromptStatus = '';
  let streamPromptId = '';
  let treeWindowId = '';
  const richMessageIds = [];
  let pageErrors = [];
  const allPageRequests = [];
  const externalBlocked = [];
  const steerResponses = [];
  const outOfBandApiOrigins = [];

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v10-ux-live-evidence-'));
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
    allowedOrigins = [base, idpOrigin];
    evidence.environment.loopbackIdpOrigin = idpOrigin;
    metrics.requestOrigins.allowedOrigins = allowedOrigins;
    assert.ok(allowedOrigins.every((origin) => new URL(origin).hostname === '127.0.0.1'), 'runtime and test IdP are both literal loopback origins');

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
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });

    // Enforce the local-only boundary before any non-loopback request can leave Chromium.
    await context.route('**/*', async (route) => {
      const request = route.request();
      let url = null;
      try { url = new URL(request.url()); } catch { /* non-URL schemes */ }
      if (url && (url.protocol === 'http:' || url.protocol === 'https:') && !allowedOrigins.includes(url.origin)) {
        externalBlocked.push(`${request.method()} ${url.origin}`);
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });
    page = await context.newPage();
    pageErrors = metrics.errors.pageErrors;
    page.on('pageerror', (error) => pageErrors.push(String(error.message || error).slice(0, 800)));
    page.on('console', (message) => {
      if (message.type() === 'error') metrics.errors.consoleErrors.push(message.text().slice(0, 800));
    });
    page.on('request', (request) => allPageRequests.push(request.url()));
    page.on('requestfailed', (request) => {
      metrics.errors.failedRequests.push(`${request.method()} ${request.url()} ${request.failure()?.errorText || ''}`.slice(0, 1000));
    });
    page.on('response', (response) => {
      const status = response.status();
      if (status >= 400) {
        let pathname = response.url();
        try { pathname = new URL(pathname).pathname; } catch { /* keep URL */ }
        metrics.errors.serverErrors.push(`${status} ${response.request().method()} ${pathname}`);
      }
      const request = response.request();
      if (request.method() === 'POST' && response.url().endsWith('/steer')) {
        steerResponses.push({ status, url: response.url() });
      }
    });

    // ---- 1. Real auth landing → gated loopback IdP → owner /v3 -----------------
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
    checks.auth = { signedIn: authStatus.body.signedIn, testMode: authStatus.body.testMode, ownerLabelMatched: true, origin: new URL(page.url()).origin };

    const browserApi = async (method, path, body = null) => page.evaluate(async ({ method: m, path: p, body: b }) => {
      const init = { method: m, headers: {} };
      if (b !== null) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(b);
      }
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
    const readTree = async () => page.evaluate(async () => {
      const windowId = sessionStorage.getItem('shall.v3.workspaceTree.windowId');
      const res = await fetch(`/api/v1/workspace-tree?windowId=${encodeURIComponent(windowId)}`);
      let body = null;
      try { body = await res.json(); } catch { /* keep null */ }
      return { status: res.status, windowId, snapshot: body?.snapshot || null };
    });

    // ---- 2. Seed synthetic data through the authenticated real HTTP API --------
    const workspaces = expectStatus(await browserApi('GET', '/api/v1/workspaces'), 200, 'list owner workspaces');
    const primary = (workspaces.workspaces || []).find((entry) => entry.id === ws) || workspaces.workspaces?.[0];
    assert.ok(primary && primary.organizationId, 'owner workspace carries an organization');
    organizationId = primary.organizationId;
    const secondary = expectStatus(await browserApi('POST', '/api/v1/workspaces', { organizationId, name: 'UX Live Secondary Workspace' }), 201, 'create second synthetic workspace');
    ws2 = secondary.workspace.id;
    assert.ok(ws2 && ws2 !== ws);
    const project = expectStatus(await browserApi('POST', '/api/v1/projects', { name: 'UX Live Evidence Project', workspaceId: ws }), 201, 'create synthetic project');
    projectId = project.project.id;
    const conversation = expectStatus(await browserApi('POST', '/api/v1/conversations', { projectId, title: 'UX Live Evidence Conversation' }), 201, 'create synthetic conversation');
    conversationId = conversation.id;

    const { RICH_FIXTURE, RICH_STREAM_FIXTURE } = await import('./rich-live-fixture.js');
    const now = () => new Date().toISOString();
    for (const message of RICH_FIXTURE.messages) {
      const created = expectStatus(await browserApi('POST', '/api/v1/prompts', {
        projectId, conversationId, promptText: message.prompt, title: message.title,
        mode: 'execute', priority: 'medium', queueOnly: true,
      }), 201, 'create synthetic rich prompt');
      richMessageIds.push(created.id);
      runtime.db.prepare(`UPDATE prompt_runs SET status='completed', output_text=?, model=?, provider=?, completed_at=? WHERE id=? AND project_id=?`)
        .run(message.output, 'synthetic-local-fixture', 'synthetic-fixture', now(), created.id, projectId);
    }
    const stream = expectStatus(await browserApi('POST', '/api/v1/prompts', {
      projectId, conversationId, promptText: RICH_STREAM_FIXTURE.prompt, title: RICH_STREAM_FIXTURE.title,
      mode: 'execute', priority: 'medium',
    }), 201, 'create synthetic streaming prompt');
    streamPromptId = stream.id;
    runtime.db.prepare(`UPDATE prompt_runs SET status='running', output_text=?, started_at=?, model=?, provider=? WHERE id=? AND project_id=?`)
      .run(RICH_STREAM_FIXTURE.chunks[0], now(), 'synthetic-local-fixture', 'synthetic-fixture', stream.id, projectId);
    const queued = expectStatus(await browserApi('POST', '/api/v1/prompts', {
      projectId, conversationId, promptText: 'Synthetic queued prompt for the inline queue',
      title: 'UX Live Pending Synthetic Prompt', mode: 'execute', priority: 'medium', queueOnly: true,
    }), 201, 'create synthetic queued prompt');
    queuedPromptId = queued.id;
    queuedPromptStatus = queued.status;
    const goal = expectStatus(await browserApi('POST', '/api/v1/goals', {
      projectId, title: GOAL_TITLE, objective: 'Show one composer-owned conversation Goal strip with an honest measured progress state',
      acceptanceCriteria: [{ id: 'crit_a', text: 'Synthetic UX Live criterion', weight: 1 }],
      budget: { limitUsd: 0, currency: 'USD' },
    }), 201, 'create synthetic Goal');
    goalId = goal.goal.id;
    expectStatus(await browserApi('POST', `/api/v1/goals/${goalId}/attach`, { conversationId }), 201, 'attach Goal to conversation');
    const beforeCreate = await readTree();
    assert.equal(beforeCreate.status, 200, 'owner tree snapshot before create-chat');
    const createdChat = expectStatus(await browserApi('POST', '/api/v1/workspace-tree/create-chat', {
      workspaceId: ws, title: MOVE_TITLE, parentId: `workspace:${ws}`, expectedRevision: beforeCreate.snapshot.revision,
    }), 200, 'create synthetic general chat for safe move');
    generalChatKey = createdChat.result?.chat?.key
      || (createdChat.snapshot?.items || []).find((entry) => entry.label === MOVE_TITLE)?.key
      || '';
    assert.ok(generalChatKey.startsWith('chat:gchat_'), `general chat key created: ${generalChatKey}`);

    evidence.fixtures = {
      workspaceId: ws,
      organizationId,
      secondaryWorkspaceId: ws2,
      projectId,
      conversationId,
      goalId,
      richMessageIds,
      streamPromptId,
      queuedPromptId,
      queuedPromptStatus,
      generalChatKey,
      richFixture: 'apps/local-runtime/test/rich-live-fixture.js — deterministic synthetic English/Arabic Markdown; stored via direct temp-SQLite update only after real prompt create',
    };

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}&conversationId=${encodeURIComponent(conversationId)}`;
    const waitForChatReady = async () => {
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      await page.waitForSelector('#v3-workspace-tree-host [data-tree-key]', { state: 'attached', timeout: 30000 });
      await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 3, null, 'three rendered rich outputs', 30000);
      await waitFor(page, () => Boolean(document.querySelector('#v3-queue-ui .goal-strip-conversation')), null, 'composer-owned Goal strip', 30000);
      await waitFor(page, () => Boolean(document.querySelector('#v3-input')), null, 'composer input', 15000);
    };
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await waitForChatReady();
    await settleNetwork(page);
    treeWindowId = await page.evaluate(() => sessionStorage.getItem('shall.v3.workspaceTree.windowId') || '');
    assert.ok(treeWindowId, 'workspace tree has a session-scoped window id');
    checks.treeWindowId = treeWindowId;

    const measureUi = async () => page.evaluate(() => {
      const root = document.documentElement;
      const view = document.querySelector('#v3-view');
      const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'
          && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
      };
      const interactive = [...document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="tab"]')].filter(isVisible);
      const under24 = interactive.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width < 24 || r.height < 24;
      });
      const kinds = {};
      for (const el of interactive) {
        const key = el.tagName.toLowerCase() + (el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : '');
        kinds[key] = (kinds[key] || 0) + 1;
      }
      const goalStrips = [...document.querySelectorAll('.goal-strip-conversation')];
      const queueRows = [...document.querySelectorAll('[data-queue-row]')];
      return {
        viewport: { width: innerWidth, height: innerHeight },
        docOverflow: root.scrollWidth - root.clientWidth,
        docScrollWidth: root.scrollWidth,
        rootClientWidth: root.clientWidth,
        viewOverflow: view ? view.scrollWidth - view.clientWidth : null,
        lang: root.lang,
        dir: root.dir,
        theme: root.dataset.theme || null,
        controls: { visible: interactive.length, under24: under24.length, kinds },
        keyControls: {
          treeSearch: Boolean(document.querySelector('[data-tree-search-input]')),
          treeSearchValue: document.querySelector('[data-tree-search-input]')?.value ?? null,
          composer: Boolean(document.querySelector('#v3-input')),
          queueToggle: Boolean(document.querySelector('[data-queue-toggle]')),
          queueRows: queueRows.length,
          steerButtons: document.querySelectorAll('[data-queue-steer]').length,
          richTables: document.querySelectorAll('.rich-response .message-table').length,
          richListBlocks: document.querySelectorAll('.rich-response .rich-list-block').length,
          goalStripsTotal: goalStrips.length,
          goalStripsInQueue: goalStrips.filter((el) => el.closest('#v3-queue-ui')).length,
          goalStripsInView: goalStrips.filter((el) => el.closest('#v3-view')).length,
        },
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
      metrics.screenshots.push(entry);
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
      if (combo.width <= 980) {
        const open = await page.evaluate(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open') === true);
        if (open) {
          await page.keyboard.press('Escape');
          await waitFor(page, () => document.querySelector('#v3-app')?.classList.contains('sidebar-open') === false, null, 'mobile drawer closed');
        }
      }
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        const view = document.querySelector('#v3-view');
        if (view) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop = 0;
          view.style.scrollBehavior = previous;
        }
        const sidebar = document.querySelector('#v3-sidebar');
        if (sidebar) sidebar.scrollTop = 0;
        const treeHost = document.querySelector('#v3-workspace-tree-host');
        if (treeHost) treeHost.scrollTop = 0;
      });
      await sleep(150);
      await settleNetwork(page);
      const chrome = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        theme: document.documentElement.dataset.theme || null,
        viewport: { width: innerWidth, height: innerHeight },
      }));
      assert.equal(chrome.theme, combo.theme, `${combo.name}: persisted theme applied`);
      assert.equal(chrome.lang, combo.locale, `${combo.name}: persisted locale applied`);
      assert.equal(chrome.dir, combo.locale === 'ar' ? 'rtl' : 'ltr', `${combo.name}: direction follows locale`);
      assert.deepEqual(chrome.viewport, { width: combo.width, height: combo.height }, `${combo.name}: viewport applied`);
    };

    // ---- 3. BEFORE matrix: same seeded authenticated UI before any UX actions -----
    for (const combo of COMBOS) {
      await applyCombo(combo);
      const shot = await recordShot(`${combo.name}-before.png`, {
        phase: 'before', viewportName: combo.viewportName, theme: combo.theme, locale: combo.locale, direction: combo.locale === 'ar' ? 'rtl' : 'ltr',
      });
      assert.ok(shot.docOverflow <= 1, `${combo.name} before: no horizontal document overflow (${shot.docOverflow})`);
    }
    checks.beforeMatrix = { combos: COMBOS.map((combo) => combo.name), screenshots: metrics.screenshots.filter((entry) => entry.phase === 'before').length };

    // ---- 4. Workspace tree: persisted selection, safe move, persisted search ------
    await applyCombo(COMBOS[0]);
    const expandProject = async () => {
      const toggle = page.locator(`[data-tree-toggle="project:${projectId}"]`);
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      await page.waitForSelector(`#v3-workspace-tree-host [data-tree-open="chat:${conversationId}"]`, { state: 'visible', timeout: 10000 });
    };
    await expandProject();
    await page.locator(`[data-tree-open="chat:${conversationId}"]`).click();
    await waitFor(page, (cid) => {
      const el = document.querySelector(`[data-tree-key="chat:${cid}"]`);
      return Boolean(el && el.classList.contains('wt-selected') && el.getAttribute('aria-selected') === 'true');
    }, conversationId, 'conversation selected in tree');
    await waitFor(page, async (cid) => {
      const windowId = sessionStorage.getItem('shall.v3.workspaceTree.windowId');
      const res = await fetch(`/api/v1/workspace-tree?windowId=${encodeURIComponent(windowId)}`);
      const body = await res.json();
      return body?.snapshot?.windows?.[windowId]?.selection?.selectedId === `chat:${cid}`;
    }, conversationId, 'selection persisted by the workspace-tree API');
    const selectionBefore = await readTree();
    checks.selection = {
      selectedKey: `chat:${conversationId}`,
      serverWindowSelection: selectionBefore.snapshot.windows?.[treeWindowId]?.selection?.selectedId || null,
      domSelected: true,
    };

    // A general (project-less) chat is moveable across workspaces; the impact preview precedes mutation.
    await page.locator(`[data-tree-more="${generalChatKey}"]`).click();
    await page.waitForSelector(`[data-tree-menu="${generalChatKey}"] [data-tree-action="move"]`, { state: 'visible', timeout: 8000 });
    await page.locator(`[data-tree-menu="${generalChatKey}"] [data-tree-action="move"]`).click();
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 8000 });
    const moveOptions = await page.evaluate(() => [...document.querySelectorAll('[data-tree-move-target]')].map((el) => ({
      target: el.dataset.treeMoveTarget, text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
    })));
    assert.ok(moveOptions.some((entry) => entry.target === `workspace:${ws2}` && /another workspace/i.test(entry.text)), 'general chat offers the secondary workspace target');
    await page.locator(`[data-tree-move-target="workspace:${ws2}"]`).click();
    await waitFor(page, () => document.querySelector('#wt-move-confirm')?.disabled === false, null, 'Move here enabled after choosing a target');
    await recordShot('extra-move-destination-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    await page.locator('#wt-move-confirm').click();
    await page.waitForSelector('[data-tree-impact-dialog][data-tree-impact-action="move"]', { state: 'visible', timeout: 10000 });
    const moveImpact = await page.evaluate(() => ({
      text: document.querySelector('[data-tree-impact-dialog]')?.innerText || '',
      confirmDisabled: document.querySelector('#wt-impact-confirm')?.disabled,
      keepDecisionShown: Boolean(document.querySelector('#wt-impact-keep')),
    }));
    assert.equal(moveImpact.confirmDisabled, false, 'no active work: preview does not require a keep acknowledgement');
    assert.match(moveImpact.text, /Nothing has changed yet/i);
    for (const fragment of ['Active work', 'History', 'Memory', 'Permissions', 'Dependencies']) {
      assert.ok(moveImpact.text.toLowerCase().includes(fragment.toLowerCase()), `impact preview shows ${fragment}`);
    }
    await recordShot('extra-move-impact-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    await page.locator('#wt-impact-confirm').click();
    await waitFor(page, () => (document.querySelector('[data-tree-notice]')?.innerText || '').includes('Moved'), null, 'moved notice');
    await waitFor(page, async (key, targetWs) => {
      const windowId = sessionStorage.getItem('shall.v3.workspaceTree.windowId');
      const res = await fetch(`/api/v1/workspace-tree?windowId=${encodeURIComponent(windowId)}`);
      const body = await res.json();
      const item = body?.snapshot?.items?.find((entry) => entry.key === key);
      return Boolean(item && item.workspaceId === targetWs && item.parentId === `workspace:${targetWs}`);
    }, [generalChatKey, ws2], 'moved general chat persisted under secondary workspace');
    const moveSnapshot = await readTree();
    const movedItem = moveSnapshot.snapshot.items.find((entry) => entry.key === generalChatKey);
    checks.safeMove = {
      options: moveOptions,
      chosenTarget: `workspace:${ws2}`,
      impact: { confirmDisabled: moveImpact.confirmDisabled, keepDecisionShown: moveImpact.keepDecisionShown, groups: ['Active work', 'History', 'Memory', 'Permissions', 'Dependencies'], saidNothingChanged: /Nothing has changed yet/i.test(moveImpact.text) },
      persisted: { key: movedItem.key, workspaceId: movedItem.workspaceId, parentId: movedItem.parentId },
    };
    assert.equal(movedItem.workspaceId, ws2);
    assert.equal(movedItem.parentId, `workspace:${ws2}`);

    // A canonical project chat follows its project: UI excludes the cross-workspace target, API rejects 409.
    await expandProject();
    await page.locator(`[data-tree-more="chat:${conversationId}"]`).click();
    await page.waitForSelector(`[data-tree-menu="chat:${conversationId}"] [data-tree-action="move"]`, { state: 'visible', timeout: 8000 });
    await page.locator(`[data-tree-menu="chat:${conversationId}"] [data-tree-action="move"]`).click();
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'visible', timeout: 8000 });
    const canonicalOptions = await page.evaluate(() => [...document.querySelectorAll('[data-tree-move-target]')].map((el) => ({
      target: el.dataset.treeMoveTarget, text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
    })));
    assert.equal(canonicalOptions.some((entry) => entry.target === `workspace:${ws2}`), false, 'canonical project chat dialog offers no cross-workspace target');
    assert.equal(canonicalOptions.some((entry) => /another workspace/i.test(entry.text)), false, 'canonical dialog offers no cross-workspace option at all');
    await recordShot('extra-canonical-move-dialog-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-tree-move-dialog]', { state: 'detached', timeout: 8000 });

    const rejectionSnapshotBefore = await readTree();
    const cookieHeader = (await context.cookies(base)).map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
    const rejectUrl = `${base}/api/v1/workspace-tree/move`;
    outOfBandApiOrigins.push(new URL(rejectUrl).origin);
    const rejectRes = await fetch(rejectUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieHeader },
      body: JSON.stringify({
        workspaceId: ws,
        key: `chat:${conversationId}`,
        targetParentId: `workspace:${ws2}`,
        targetWorkspaceId: ws2,
        expectedRevision: rejectionSnapshotBefore.snapshot.revision,
      }),
    });
    const rejectBody = await rejectRes.json();
    assert.equal(rejectRes.status, 409, `canonical cross-workspace move rejected: ${JSON.stringify(rejectBody)}`);
    assert.equal(rejectBody.code, 'workspace-tree/cross-scope-unsupported');
    const rejectionSnapshotAfter = await readTree();
    const canonicalAfterReject = rejectionSnapshotAfter.snapshot.items.find((entry) => entry.key === `chat:${conversationId}`);
    assert.equal(canonicalAfterReject.workspaceId, ws, 'rejected move leaves canonical chat in its owning workspace');
    assert.equal(rejectionSnapshotAfter.snapshot.revision, rejectionSnapshotBefore.snapshot.revision, 'rejected move does not bump tree content revision');
    checks.safeMove.canonicalGuard = {
      dialogTargets: canonicalOptions,
      crossWorkspaceTargetOffered: false,
      directApiStatus: rejectRes.status,
      directApiCode: rejectBody.code,
      workspaceIdAfter: canonicalAfterReject.workspaceId,
      revisionBefore: rejectionSnapshotBefore.snapshot.revision,
      revisionAfter: rejectionSnapshotAfter.snapshot.revision,
    };

    // Broad all-workspaces search scope, then persisted search query across reload.
    await page.locator('#wt-scope-select').selectOption('');
    await waitFor(page, async () => {
      const windowId = sessionStorage.getItem('shall.v3.workspaceTree.windowId');
      const res = await fetch(`/api/v1/workspace-tree?windowId=${encodeURIComponent(windowId)}`);
      const body = await res.json();
      return body?.snapshot?.windows?.[windowId]?.workspaceId === null;
    }, null, 'tree scope saved as all workspaces');
    await page.locator('[data-tree-search-input]').fill(SEARCH_QUERY);
    await waitFor(page, async (query) => {
      const windowId = sessionStorage.getItem('shall.v3.workspaceTree.windowId');
      const res = await fetch(`/api/v1/workspace-tree?windowId=${encodeURIComponent(windowId)}`);
      const body = await res.json();
      const state = body?.snapshot?.windows?.[windowId];
      return Boolean(state && state.searchQuery === query && state.workspaceId === null
        && document.querySelector('[data-tree-search-input]')?.value === query);
    }, SEARCH_QUERY, 'search query persisted by workspace-tree API');
    await waitFor(page, (key) => Boolean(document.querySelector(`#v3-workspace-tree-host [data-tree-key="${key}"]`)), generalChatKey, 'moved chat appears in all-workspaces search results');
    await sleep(400);
    const searchBeforeReload = await readTree();
    const searchServerWindow = searchBeforeReload.snapshot.windows?.[treeWindowId] || {};
    assert.equal(searchServerWindow.searchQuery, SEARCH_QUERY);
    assert.equal(searchServerWindow.workspaceId, null);
    assert.equal(searchServerWindow.selection?.selectedId, `chat:${conversationId}`);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForChatReady();
    await waitFor(page, (query) => document.querySelector('[data-tree-search-input]')?.value === query, SEARCH_QUERY, 'persisted search text restored after reload');
    await waitFor(page, (key) => {
      const host = document.querySelector('#v3-workspace-tree-host');
      return Boolean(host && host.querySelector(`[data-tree-key="${key}"]`) && host.textContent.includes('UX Live Move Chat'));
    }, generalChatKey, 'moved chat remains searchable after reload');
    await waitFor(page, (cid) => Boolean(document.querySelector(`#v3-workspace-tree-host [data-tree-key="chat:${cid}"].wt-selected`)), conversationId, 'selected conversation persists in flat search results after reload');
    const persistedTree = await readTree();
    const persistedWindow = persistedTree.snapshot.windows?.[treeWindowId] || {};
    const searchDom = await page.evaluate(({ cid, chatKey }) => {
      const host = document.querySelector('#v3-workspace-tree-host');
      const selected = host.querySelector(`[data-tree-key="chat:${cid}"]`);
      const moved = host.querySelector(`[data-tree-key="${chatKey}"]`);
      return {
        inputValue: document.querySelector('[data-tree-search-input]')?.value || null,
        summary: host.querySelector('[data-tree-search-summary]')?.innerText || '',
        selectedKey: selected ? `chat:${cid}` : null,
        selectedByClass: Boolean(selected?.classList.contains('wt-selected')),
        movedHit: Boolean(moved),
        movedHitText: (moved?.innerText || '').replace(/\s+/g, ' ').trim(),
        hitKeys: [...host.querySelectorAll('[data-tree-search-hit]')].map((el) => el.closest('[data-tree-key]')?.dataset.treeKey).filter(Boolean),
        scopeValue: document.querySelector('#wt-scope-select')?.value ?? null,
      };
    }, { cid: conversationId, chatKey: generalChatKey });
    assert.equal(searchDom.inputValue, SEARCH_QUERY);
    assert.equal(searchDom.selectedByClass, true);
    assert.equal(searchDom.movedHit, true);
    assert.match(searchDom.movedHitText, /UX Live Secondary Workspace/, 'moved search hit carries its new workspace breadcrumb');
    assert.equal(searchDom.scopeValue, '', 'All Workspaces scope is restored');
    assert.equal(persistedWindow.searchQuery, SEARCH_QUERY);
    assert.equal(persistedWindow.selection?.selectedId, `chat:${conversationId}`);
    assert.equal(persistedWindow.workspaceId, null);
    checks.persistedTree = {
      searchQuery: SEARCH_QUERY,
      windowId: treeWindowId,
      beforeReload: { searchQuery: searchServerWindow.searchQuery, workspaceId: searchServerWindow.workspaceId, selection: searchServerWindow.selection },
      afterReload: { searchQuery: persistedWindow.searchQuery, workspaceId: persistedWindow.workspaceId, selection: persistedWindow.selection, hitKeys: searchDom.hitKeys, summary: searchDom.summary, movedHitText: searchDom.movedHitText },
    };
    await page.evaluate(() => {
      const firstHit = document.querySelector('#v3-workspace-tree-host [data-tree-search-hit]');
      firstHit?.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await sleep(150);
    await recordShot('extra-tree-search-after-reload-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });

    // ---- 5. Single-home Goal strip, inline queue and real Steer ------------------
    await page.waitForSelector('#v3-queue-ui .goal-strip-conversation', { state: 'visible', timeout: 15000 });
    const goalState = await page.evaluate(({ id, goalTitle }) => {
      const queueStrip = document.querySelector('#v3-queue-ui .goal-strip-conversation');
      const details = queueStrip?.querySelector('details.goal-strip-progress') || null;
      const strips = [...document.querySelectorAll('.goal-strip-conversation')];
      const detaches = [...document.querySelectorAll('[data-goal-detach-conversation]')];
      return {
        total: strips.length,
        inQueue: strips.filter((el) => el.closest('#v3-queue-ui')).length,
        inThread: strips.filter((el) => el.closest('#v3-view')).length,
        detachCount: detaches.length,
        detachGoalIds: detaches.map((el) => el.dataset.goalDetachConversation),
        text: (queueStrip?.innerText || '').replace(/\s+/g, ' ').trim(),
        progressOpen: details ? details.hasAttribute('open') : null,
        progressSummary: details?.querySelector('summary')?.innerText.trim() || null,
        titleMentioned: (queueStrip?.innerText || '').includes(goalTitle),
      };
    }, { id: goalId, goalTitle: GOAL_TITLE });
    assert.equal(goalState.total, 1, 'exactly one conversation Goal strip exists');
    assert.equal(goalState.inQueue, 1, 'the Goal strip lives in the sticky composer/queue region');
    assert.equal(goalState.inThread, 0, 'the Chat thread contains no duplicate attached-Goal strip');
    assert.equal(goalState.detachCount, 1, 'exactly one detach control');
    assert.deepEqual(goalState.detachGoalIds, [goalId]);
    assert.ok(goalState.text.includes(GOAL_TITLE));
    assert.equal(goalState.progressOpen, false, 'Goal progress disclosure starts collapsed');
    assert.ok(goalState.progressSummary && /(?:%|Progress|Assessing)/.test(goalState.progressSummary), 'progress summary is honest measured/assessing text');
    checks.goalStrip = goalState;

    const toggle = page.locator('[data-queue-toggle]');
    assert.ok(await toggle.count() === 1, 'one inline queue tray toggle');
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await waitFor(page, () => document.querySelector('[data-queue-toggle]')?.getAttribute('aria-expanded') === 'true', null, 'inline queue expanded');
    await page.waitForSelector(`[data-queue-row="${queuedPromptId}"] [data-queue-steer="${queuedPromptId}"]`, { state: 'visible', timeout: 15000 });
    await page.waitForSelector(`[data-queue-row="${streamPromptId}"][data-queue-status="running"]`, { state: 'visible', timeout: 15000 });
    const queueState = await page.evaluate(({ qid, sid }) => {
      const qrow = document.querySelector(`[data-queue-row="${qid}"]`);
      const srow = document.querySelector(`[data-queue-row="${sid}"]`);
      const tray = document.querySelector('.queue-tray');
      return {
        counts: (tray?.querySelector('.queue-tray-counts')?.innerText || '').replace(/\s+/g, ' ').trim(),
        queuedStatus: qrow?.dataset.queueStatus || null,
        queuedSteerVisible: Boolean(qrow?.querySelector(`[data-queue-steer="${qid}"]`)),
        queuedOwnerChip: (qrow?.innerText || '').includes('Owner · UX Live Evidence Synthetic Owner'),
        runningStatus: srow?.dataset.queueStatus || null,
        runningSteerCount: srow?.querySelectorAll('[data-queue-steer]').length ?? null,
        rows: [...document.querySelectorAll('[data-queue-row]')].map((row) => ({ id: row.dataset.queueRow, status: row.dataset.queueStatus })),
        expanded: document.querySelector('[data-queue-toggle]')?.getAttribute('aria-expanded'),
        queueRegionContainsGoal: Boolean(tray?.closest('#v3-queue-ui')?.querySelector('.goal-strip-conversation')),
      };
    }, { qid: queuedPromptId, sid: streamPromptId });
    assert.ok(['queued', 'waiting'].includes(queueState.queuedStatus), `queued prompt status: ${queueState.queuedStatus}`);
    assert.equal(queueState.queuedSteerVisible, true, 'eligible queued/waiting row has an inline Steer control');
    assert.equal(queueState.queuedOwnerChip, true, 'queue row names the signed-in action owner');
    assert.equal(queueState.runningStatus, 'running');
    assert.equal(queueState.runningSteerCount, 0, 'running row never offers Steer');
    assert.equal(queueState.queueRegionContainsGoal, true, 'Goal strip and queue share the composer region');
    assert.equal(queueState.expanded, 'true');
    checks.inlineQueue = queueState;

    const queuedSteer = page.locator(`[data-queue-row="${queuedPromptId}"] [data-queue-steer="${queuedPromptId}"]`);
    await queuedSteer.click();
    await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
    const steerDialog = await page.evaluate(() => ({
      role: document.querySelector('#v3-modal-box')?.getAttribute('role') || null,
      ariaModal: document.querySelector('#v3-modal-box')?.getAttribute('aria-modal') || null,
      groupRole: document.querySelector('.queue-steer-modal')?.getAttribute('role') || null,
      title: document.querySelector('#v3-modal-box h2')?.innerText || '',
      focusId: document.activeElement?.id || null,
      confirmDisabled: document.querySelector('#queue-steer-confirm')?.disabled,
      copyMentionsNextRun: /next|does not send/i.test(document.querySelector('.queue-steer-modal')?.innerText || ''),
    }));
    assert.equal(steerDialog.role, 'dialog', 'the Steer modal uses the real shell dialog container');
    assert.equal(steerDialog.ariaModal, 'true');
    assert.equal(steerDialog.focusId, 'queue-steer-guidance', 'focus starts in the labelled guidance textarea');
    assert.equal(steerDialog.confirmDisabled, true, 'Confirm steer is disabled before guidance is typed');
    assert.match(steerDialog.title, /Steer this pending prompt\?/);
    await recordShot('extra-steer-dialog-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    await page.fill('#queue-steer-guidance', STEER_GUIDANCE);
    assert.equal(await page.locator('#queue-steer-confirm').isDisabled(), false, 'Confirm steer enables after guidance is typed');
    await page.locator('#queue-steer-confirm').click();
    await waitFor(page, () => /Steer guidance recorded at revision 2/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, 'Steer success notice at revision 2', 15000);
    await sleep(100);
    assert.equal(steerResponses.length, 1, 'exactly one Steer POST from the confirm action');
    assert.equal(steerResponses[0].status, 200);
    const promptAfterSteer = expectStatus(await browserApi('GET', `/api/v1/prompts/${queuedPromptId}?projectId=${projectId}`), 200, 'read prompt after Steer');
    assert.equal(promptAfterSteer.version, 2, 'Steer records a real durable revision 2');
    assert.equal(promptAfterSteer.status, queuedPromptStatus, 'Steer never changes prompt status');
    assert.match(promptAfterSteer.prompt_text, /\[Owner steer guidance\] rev 2/);
    assert.ok(promptAfterSteer.prompt_text.includes(STEER_GUIDANCE));
    const steerNotice = (await page.locator('#v3-queue-ui').innerText()).replace(/\s+/g, ' ');
    assert.match(steerNotice, /Steer guidance recorded at revision 2/);
    checks.steer = {
      dialog: steerDialog,
      guidance: STEER_GUIDANCE,
      postStatuses: steerResponses.map((entry) => entry.status),
      prompt: { id: queuedPromptId, version: promptAfterSteer.version, status: promptAfterSteer.status, hasGuidanceHeader: /\[Owner steer guidance\] rev 2/.test(promptAfterSteer.prompt_text), hasGuidanceText: promptAfterSteer.prompt_text.includes(STEER_GUIDANCE) },
      noticeVisible: true,
    };
    await recordShot('extra-steer-recorded-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });

    // ---- 6. AFTER matrix: same seeded authenticated UI after persisted UX actions --
    for (const combo of COMBOS) {
      await applyCombo(combo);
      const shot = await recordShot(`${combo.name}-after.png`, {
        phase: 'after', viewportName: combo.viewportName, theme: combo.theme, locale: combo.locale, direction: combo.locale === 'ar' ? 'rtl' : 'ltr',
      });
      assert.ok(shot.docOverflow <= 1, `${combo.name} after: no horizontal document overflow (${shot.docOverflow})`);
      assert.equal(shot.keyControls.goalStripsInView, 0, `${combo.name} after: Goal strip stays out of the thread`);
      assert.equal(shot.keyControls.goalStripsInQueue, 1, `${combo.name} after: one Goal strip remains in the composer region`);
    }
    checks.responsive = {
      viewports: [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }],
      matrix: COMBOS.map((combo) => {
        const rows = metrics.screenshots.filter((entry) => entry.phase !== 'diagnostic' && entry.viewportName === combo.viewportName && entry.theme === combo.theme && entry.locale === combo.locale);
        return {
          combo: combo.name,
          beforeDocOverflow: rows.find((entry) => entry.phase === 'before')?.docOverflow ?? null,
          afterDocOverflow: rows.find((entry) => entry.phase === 'after')?.docOverflow ?? null,
        };
      }),
    };

    // ---- 7. Rich stable table/list/RTL + streamed list state/focus ---------------
    await applyCombo(COMBOS[0]);
    await page.waitForFunction(() => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]').length === 3, null, { timeout: 30000 });
    const richDefault = await page.evaluate(() => {
      const outputs = [...document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')];
      const first = outputs[0];
      const blocks = [...document.querySelectorAll('.rich-response [data-block-id]')];
      const listBlocks = [...first.querySelectorAll('.rich-list-block')];
      const ids = blocks.map((el) => el.getAttribute('data-block-id'));
      const tableHeaders = [...first.querySelectorAll('.message-table thead')].map((thead) => [...thead.querySelectorAll('th')].map((th) => th.textContent.trim()));
      return {
        outputCount: outputs.length,
        messageCount: document.querySelectorAll('.message.assistant').length,
        blockCount: ids.length,
        uniqueBlockCount: new Set(ids).size,
        stableIdPattern: ids.every((id) => typeof id === 'string' && id.startsWith('msg-') && /-b\d+/.test(id)),
        firstTableCount: first.querySelectorAll('.message-table').length,
        listBlockCount: listBlocks.length,
        listKinds: [...new Set(listBlocks.map((el) => el.getAttribute('data-list-kind')).filter(Boolean))],
        listViews: [...new Set(listBlocks.map((el) => el.getAttribute('data-rich-list-view')))],
        tableHeaders,
        tableLayout: first.querySelector('.message-table') ? getComputedStyle(first.querySelector('.message-table')).tableLayout : null,
      };
    });
    assert.equal(richDefault.outputCount, 3, 'two completed rich responses plus the running response are rendered');
    assert.equal(richDefault.blockCount, richDefault.uniqueBlockCount, 'rich block ids are unique');
    assert.equal(richDefault.stableIdPattern, true, 'rich block ids use the stable message-ordinal namespace');
    assert.ok(richDefault.firstTableCount >= 4, `authored/derived rich tables render by default (${richDefault.firstTableCount})`);
    assert.ok(richDefault.listKinds.includes('simple') && richDefault.listKinds.includes('comparison'), `list kinds rendered: ${richDefault.listKinds.join(',')}`);
    assert.deepEqual(richDefault.listViews, ['table'], 'rich lists start in Table view');
    assert.equal(richDefault.tableLayout, 'fixed');
    checks.richDefault = richDefault;

    const richBidi = await page.evaluate(() => {
      const outputs = [...document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')];
      const arOut = outputs[1];
      const arabicPara = [...arOut.querySelectorAll('p')].find((p) => p.textContent.includes('تم دمج'));
      const arHeading = arOut.querySelector('h2');
      const arCode = [...arOut.querySelectorAll('table code')].find((code) => code.textContent === 'npm run test');
      return {
        arabicFirstDir: arabicPara?.getAttribute('dir') || null,
        arabicFirstLang: arabicPara?.getAttribute('lang') || null,
        arabicFirstText: arabicPara?.textContent || null,
        arabicHeadingDir: arHeading?.getAttribute('dir') || null,
        inlineCodeDir: arCode?.getAttribute('dir') || null,
        inlineCodeUnicodeBidi: arCode ? getComputedStyle(arCode).unicodeBidi : null,
        bdiCount: arOut.querySelectorAll('bdi').length,
        bidiControlsPresent: /[\u202A-\u202E\u2066-\u2069]/.test(arOut.textContent || ''),
      };
    });
    assert.equal(richBidi.arabicFirstDir, 'rtl');
    assert.equal(richBidi.arabicFirstLang, 'ar');
    assert.equal(richBidi.arabicHeadingDir, 'rtl');
    assert.equal(richBidi.inlineCodeDir, 'ltr');
    assert.equal(richBidi.inlineCodeUnicodeBidi, 'isolate');
    assert.ok(richBidi.bdiCount > 0, 'bidi isolation elements rendered');
    assert.equal(richBidi.bidiControlsPresent, false, 'no bidi control characters injected');
    checks.richRtl = richBidi;

    // Visual diagnostic: align the target below the topbar and above the sticky composer.
    await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      if (!view) return;
      const previousBehavior = view.style.scrollBehavior;
      view.style.scrollBehavior = 'auto';
      view.scrollTop = 0;
      const first = document.querySelector('.message.assistant .rich-response[data-rich-output]');
      const blocks = [...(first?.querySelectorAll('.rich-list-block') || [])].filter((el) => /Cost/.test(el.innerText) && /Latency/.test(el.innerText));
      const target = blocks[0] || first?.querySelector('.message-table');
      if (target) {
        const vr = view.getBoundingClientRect();
        const tr = target.getBoundingClientRect();
        view.scrollTop += tr.top - vr.top - 110;
      }
      view.style.scrollBehavior = previousBehavior;
    });
    await sleep(180);
    const richTableShot = await recordShot('extra-rich-table-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    assert.ok(richTableShot.docOverflow <= 1);
    await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      if (!view) return;
      const previousBehavior = view.style.scrollBehavior;
      view.style.scrollBehavior = 'auto';
      const arOut = document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')[1];
      const para = [...(arOut?.querySelectorAll('p') || [])].find((p) => p.textContent.includes('تم دمج'));
      const target = para || arOut;
      if (target) {
        const vr = view.getBoundingClientRect();
        const tr = target.getBoundingClientRect();
        view.scrollTop += tr.top - vr.top - 110;
      }
      view.style.scrollBehavior = previousBehavior;
    });
    await sleep(180);
    const richRtlShot = await recordShot('extra-rich-rtl-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    assert.ok(richRtlShot.docOverflow <= 1);

    // Toggle a live list to Original, then append streaming snapshots. Stable ids keep view + keyboard focus.
    const stickyBlock = await page.evaluate(() => {
      const block = document.querySelector('.message.assistant .rich-response .rich-list-block[data-list-kind="simple"]');
      return block ? { id: block.getAttribute('data-block-id'), view: block.getAttribute('data-rich-list-view') } : null;
    });
    assert.ok(stickyBlock, 'a simple rich list block is present for the stream-stability check');
    assert.equal(stickyBlock.view, 'table');
    const stickyOriginal = page.locator(`[data-block-id="${stickyBlock.id}"] [data-rich-view-button="original"]`);
    await stickyOriginal.click();
    await waitFor(page, (id) => document.querySelector(`[data-block-id="${id}"]`)?.getAttribute('data-rich-list-view') === 'original', stickyBlock.id, 'list switched to Original');
    const originalStateBeforeStream = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const stored = JSON.parse(localStorage.getItem('shall.rich.views.v1') || '{}');
      return {
        id: block?.getAttribute('data-block-id') || null,
        view: block?.getAttribute('data-rich-list-view') || null,
        originalPressed: block?.querySelector('[data-rich-view-button="original"]')?.getAttribute('aria-pressed') || null,
        storedPreference: stored.blocks?.[id] || null,
        activeOriginal: document.activeElement?.getAttribute('data-rich-view-button') === 'original',
        activeBlockId: document.activeElement?.closest('[data-block-id]')?.getAttribute('data-block-id') || null,
      };
    }, stickyBlock.id);
    assert.equal(originalStateBeforeStream.storedPreference, 'original');
    assert.equal(originalStateBeforeStream.originalPressed, 'true');
    assert.equal(originalStateBeforeStream.activeOriginal, true);

    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(RICH_STREAM_FIXTURE.chunks[1], streamPromptId);
    await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')[2]?.textContent.includes('const value = 1'), null, 'streaming chunk 1 rendered');
    const afterChunk1 = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const streamOut = document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')[2];
      return {
        id: block?.getAttribute('data-block-id') || null,
        view: block?.getAttribute('data-rich-list-view') || null,
        originalPressed: block?.querySelector('[data-rich-view-button="original"]')?.getAttribute('aria-pressed') || null,
        activeOriginal: document.activeElement?.getAttribute('data-rich-view-button') === 'original',
        activeBlockId: document.activeElement?.closest('[data-block-id]')?.getAttribute('data-block-id') || null,
        incompleteBlocks: streamOut?.querySelectorAll('[data-incomplete="true"]').length ?? 0,
      };
    }, stickyBlock.id);
    assert.equal(afterChunk1.id, stickyBlock.id, 'streaming does not change the list block id');
    assert.equal(afterChunk1.view, 'original', 'streaming keeps the reader’s Original choice');
    assert.equal(afterChunk1.originalPressed, 'true');
    assert.equal(afterChunk1.activeOriginal, true, 'streaming keeps focus on the Original toggle');
    assert.equal(afterChunk1.activeBlockId, stickyBlock.id);
    assert.ok(afterChunk1.incompleteBlocks >= 1, 'unclosed streaming code fence renders as incomplete, not broken HTML');

    runtime.db.prepare('UPDATE prompt_runs SET output_text=? WHERE id=?').run(RICH_STREAM_FIXTURE.chunks[2], streamPromptId);
    await waitFor(page, () => document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')[2]?.textContent.includes('Partial fence closed safely'), null, 'streaming chunk 2 rendered');
    await sleep(180);
    const afterChunk2 = await page.evaluate((id) => {
      const block = document.querySelector(`[data-block-id="${id}"]`);
      const streamOut = document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')[2];
      return {
        id: block?.getAttribute('data-block-id') || null,
        view: block?.getAttribute('data-rich-list-view') || null,
        originalPressed: block?.querySelector('[data-rich-view-button="original"]')?.getAttribute('aria-pressed') || null,
        activeOriginal: document.activeElement?.getAttribute('data-rich-view-button') === 'original',
        activeBlockId: document.activeElement?.closest('[data-block-id]')?.getAttribute('data-block-id') || null,
        incompleteBlocks: streamOut?.querySelectorAll('[data-incomplete="true"]').length ?? 0,
        streamHtml: streamOut?.innerHTML || '',
        streamTableRows: streamOut?.querySelectorAll('.message-table tbody tr').length ?? 0,
      };
    }, stickyBlock.id);
    assert.equal(afterChunk2.id, stickyBlock.id, 'completed stream keeps the same stable block id');
    assert.equal(afterChunk2.view, 'original');
    assert.equal(afterChunk2.originalPressed, 'true');
    assert.equal(afterChunk2.activeOriginal, true, 'completed stream keeps focus on the Original toggle');
    assert.equal(afterChunk2.activeBlockId, stickyBlock.id);
    assert.equal(afterChunk2.incompleteBlocks, 0, 'closed fence clears the incomplete marker');
    assert.ok(afterChunk2.streamTableRows >= 2, 'completed stream list renders rows');
    await sleep(2300);
    const afterUnchangedPoll = await page.evaluate(() => {
      const streamOut = document.querySelectorAll('.message.assistant .rich-response[data-rich-output]')[2];
      return { streamHtml: streamOut?.innerHTML || '', messageCount: document.querySelectorAll('.message.assistant').length };
    });
    assert.equal(afterUnchangedPoll.streamHtml, afterChunk2.streamHtml, 'unchanged polling performs no rich-output DOM rewrite');
    checks.richStable = {
      blockId: stickyBlock.id,
      storedPreferenceBeforeStream: originalStateBeforeStream.storedPreference,
      before: originalStateBeforeStream,
      afterChunk1,
      afterChunk2: { ...afterChunk2, streamHtml: undefined },
      unchangedPollPreservedHtml: true,
      messageCountAfter: afterUnchangedPoll.messageCount,
    };
    await page.evaluate((id) => {
      const view = document.querySelector('#v3-view');
      const target = document.querySelector(`[data-block-id="${id}"]`);
      if (!view || !target) return;
      const previousBehavior = view.style.scrollBehavior;
      view.style.scrollBehavior = 'auto';
      const vr = view.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      view.scrollTop += tr.top - vr.top - 110;
      view.style.scrollBehavior = previousBehavior;
    }, stickyBlock.id);
    await sleep(180);
    const originalShot = await recordShot('extra-rich-original-after-stream-en.png', { phase: 'diagnostic', viewportName: 'desktop', theme: 'light', locale: 'en', direction: 'ltr' });
    assert.ok(originalShot.docOverflow <= 1);

    // ---- 8. Phone drawer evidence for the persisted search in both directions -----
    const drawerEvidence = {};
    for (const comboName of ['mobile-light-en', 'mobile-dark-ar']) {
      const combo = COMBOS.find((entry) => entry.name === comboName);
      await applyCombo(combo);
      await page.locator('#v3-menu').click();
      await waitFor(page, () => document.querySelector('#v3-app')?.classList.contains('sidebar-open') === true, null, 'phone sidebar opens');
      await page.evaluate(() => {
        const sidebar = document.querySelector('#v3-sidebar');
        if (sidebar) sidebar.scrollTop = 0;
      });
      await sleep(300);
      await page.evaluate(() => {
        const sidebar = document.querySelector('#v3-sidebar');
        const search = document.querySelector('[data-tree-search-input]');
        const header = document.querySelector('#v3-header');
        if (!sidebar || !search) return;
        const visibleTop = Math.max(sidebar.getBoundingClientRect().top, header?.getBoundingClientRect().bottom || 0);
        const r = search.getBoundingClientRect();
        if (r.top < visibleTop + 4) sidebar.scrollTop += r.top - visibleTop - 16;
      });
      await sleep(150);
      const drawerState = await page.evaluate(({ cid, chatKey }) => {
        const sidebar = document.querySelector('#v3-sidebar');
        const box = sidebar?.getBoundingClientRect();
        const search = document.querySelector('[data-tree-search-input]');
        const rect = search?.getBoundingClientRect();
        const headerBottom = document.querySelector('#v3-header')?.getBoundingClientRect().bottom || 0;
        return {
          open: document.querySelector('#v3-app')?.classList.contains('sidebar-open') === true,
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
          sidebarBox: box ? { x: Math.round(box.x), width: Math.round(box.width), right: Math.round(box.right) } : null,
          searchValue: search?.value ?? null,
          searchBox: rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), right: Math.round(rect.right) } : null,
          searchVisible: Boolean(rect && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= headerBottom - 1 && rect.bottom <= innerHeight + 1),
          selectedHit: Boolean(document.querySelector(`#v3-workspace-tree-host [data-tree-key="chat:${cid}"].wt-selected`)),
          movedHit: Boolean(document.querySelector(`#v3-workspace-tree-host [data-tree-key="${chatKey}"]`)),
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      }, { cid: conversationId, chatKey: generalChatKey });
      assert.equal(drawerState.open, true);
      assert.equal(drawerState.searchVisible, true, `${comboName}: persisted search field is visible in the phone drawer`);
      assert.equal(drawerState.searchValue, SEARCH_QUERY);
      assert.equal(drawerState.selectedHit, true);
      assert.equal(drawerState.movedHit, true);
      assert.ok(drawerState.docOverflow <= 1);
      assert.ok(drawerState.sidebarBox && drawerState.sidebarBox.x >= -1 && drawerState.sidebarBox.right <= combo.width + 1, 'phone drawer stays inside the viewport');
      const file = comboName === 'mobile-light-en' ? 'extra-mobile-light-en-drawer-search.png' : 'extra-mobile-dark-ar-drawer-search.png';
      await recordShot(file, { phase: 'diagnostic', viewportName: 'mobile', theme: combo.theme, locale: combo.locale, direction: combo.locale === 'ar' ? 'rtl' : 'ltr', drawer: drawerState });
      drawerEvidence[comboName] = drawerState;
      await page.keyboard.press('Escape');
      await waitFor(page, () => document.querySelector('#v3-app')?.classList.contains('sidebar-open') === false, null, 'phone drawer closes');
    }
    checks.mobileDrawer = drawerEvidence;

    // ---- 9. Metrics: local-only origins, controls, errors ------------------------
    const originCounts = {};
    const schemes = {};
    for (const raw of allPageRequests) {
      let url = null;
      try { url = new URL(raw); } catch { continue; }
      schemes[url.protocol] = (schemes[url.protocol] || 0) + 1;
      if (url.protocol === 'http:' || url.protocol === 'https:') originCounts[url.origin] = (originCounts[url.origin] || 0) + 1;
    }
    metrics.requestOrigins.counts = originCounts;
    metrics.requestOrigins.schemes = schemes;
    metrics.requestOrigins.externalBlocked = [...externalBlocked];
    metrics.requestOrigins.outOfBandApiOrigins = [...new Set(outOfBandApiOrigins)];
    assert.deepEqual(externalBlocked, [], 'no non-loopback request was attempted');
    assert.deepEqual(Object.keys(originCounts).sort(), allowedOrigins.slice().sort(), 'all browser HTTP(S) request origins are the loopback runtime and loopback test IdP only');
    assert.equal(externalBlocked.length, 0);
    assert.ok((originCounts[base] || 0) > 2, 'the browser really requested the local runtime');
    assert.ok(outOfBandApiOrigins.every((origin) => origin === base), 'the one out-of-band API guard calls the same loopback base');
    checks.requestOrigins = metrics.requestOrigins;
    metrics.errors.steerResponseStatuses = steerResponses.map((entry) => entry.status);
    assert.deepEqual(metrics.errors.pageErrors, [], 'no browser page errors');
    assert.deepEqual(metrics.errors.failedRequests, [], 'no failed browser requests');
    assert.deepEqual(metrics.errors.serverErrors, [], 'no unexpected failed HTTP responses');
    assert.deepEqual(metrics.errors.consoleErrors, [], 'no browser console errors');
    checks.errors = metrics.errors;
    checks.controlsSummary = {
      screenshotsMeasured: metrics.screenshots.length,
      matrixScreenshots: metrics.screenshots.filter((entry) => entry.phase !== 'diagnostic').length,
      diagnosticScreenshots: metrics.screenshots.filter((entry) => entry.phase === 'diagnostic').length,
      viewportNames: [...new Set(metrics.screenshots.map((entry) => entry.viewportName))],
      viewportSizes: [...new Set(metrics.screenshots.map((entry) => `${entry.viewport.width}x${entry.viewport.height}`))],
      controlFields: ['visible', 'under24', 'kinds'],
      example: metrics.screenshots.find((entry) => entry.file === 'mobile-light-en-before.png')?.controls || null,
    };
    assert.ok(metrics.screenshots.filter((entry) => entry.phase === 'before').length === 8, 'eight BEFORE matrix screenshots');
    assert.ok(metrics.screenshots.filter((entry) => entry.phase === 'after').length === 8, 'eight AFTER matrix screenshots');
    assert.ok(metrics.screenshots.some((entry) => entry.phase === 'diagnostic'), 'diagnostic screenshots captured');
    const names = new Set(metrics.screenshots.map((entry) => entry.file));
    for (const combo of COMBOS) {
      assert.ok(names.has(`${combo.name}-before.png`));
      assert.ok(names.has(`${combo.name}-after.png`));
    }
    metrics.missing = [];

    evidence.ok = true;
  } catch (error) {
    evidence.error = { name: error?.name || 'Error', message: String(error?.message || error).slice(0, 2000), stack: String(error?.stack || '').slice(0, 6000) };
    throw error;
  } finally {
    try { writeEvidence(); } catch { /* preserve the primary failure */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try {
      if (server) await new Promise((resolveClose) => { server.close(resolveClose); server.closeAllConnections?.(); });
    } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
  }
});
