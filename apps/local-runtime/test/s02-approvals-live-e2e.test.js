// S-02 dedicated Approvals view — opt-in live Chromium E2E against a temp
// runtime and the gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly (see
// docs/implementation/S02_LIVE_CHROMIUM_VERIFICATION_2026-12-25.md):
//
//   SHALL_S02_APPROVALS_LIVE_E2E=1 \
//   SHALL_S02_APPROVALS_LIVE_E2E_SCREENSHOT_DIR=reports/screenshots/s02-approvals-live-2026-12-25 \
//   SHALL_S02_APPROVALS_LIVE_E2E_EVIDENCE=reports/evidence/s02-approvals-live-e2e-2026-12-25.json \
//   node --test --test-reporter=spec apps/local-runtime/test/s02-approvals-live-e2e.test.js
//
// What is real here: the /v3 shell + signed-in owner session, temp in-memory
// SQLite (all migrations), fresh temp data dir, dynamic loopback port, real
// HTTP approval routes (POST /api/v1/approvals + /decide) and the real browser
// DOM. Synthetic rows only: no paid provider, no external network, no approval
// executor, no live account. All context strings, goals and secrets are fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_S02_APPROVALS_LIVE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_S02_APPROVALS_LIVE_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_S02_APPROVALS_LIVE_E2E_EVIDENCE || '';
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
  ? 'opt-in S-02 approvals live Chromium E2E: set SHALL_S02_APPROVALS_LIVE_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

// ---- synthetic owner / IdP configuration (identical shape to v7 live E2E) ---
const AUTH_CLIENT_ID = '1234567890-s02approvals.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 's02-approvals-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'S02 Approvals Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-s02-approvals-live-owner', email: 's02-approvals-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/s02-approvals-owner.png',
});

// Fake values used only to prove the UI's redaction. They are not credentials.
const TOKEN_SECRET = 's02-synthetic-token-9f7a';
const PASSWORD_SECRET = 's02-synthetic-password-9f7a';
const EMAIL_SECRET = 's02-owner@example.invalid';
const PAYLOAD_SECRET = 's02-payload-only-secret-4c1d';
const REJECT_REASON = 'Attach the rollback rehearsal log before this synthetic release can be approved.';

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
      verifiedAt: new Date().toISOString(), method: 's02-approvals-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `s02-approvals-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 's02-approvals-live-verified-identity' },
  });
}

const sortedCopy = (arr) => [...arr].sort();
function assertSameMembers(actual, expected, message) {
  assert.equal(actual.length, expected.length, `${message}: length expected ${expected.length}, got ${actual.length} (${JSON.stringify(actual)})`);
  assert.deepEqual(sortedCopy(actual), sortedCopy(expected), message);
}

test('S-02 approvals live E2E — real Chromium + temp runtime + loopback IdP + real approval routes', { skip: SKIP, timeout: 300_000 }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  let gitHead = ''; let gitBranch = '';
  try {
    gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    gitBranch = execFileSync('git', ['branch', '--show-current'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  } catch { /* recorded as unknown; git is not needed for the browser test */ }

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 's02-approvals-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 's02-approvals-live-e2e',
    tree: 'tree-5b69afa374319480',
    task: 'S-02 live browser verification',
    worktree: '.worktrees/worker-760-s02-live',
    branch: gitBranch, gitHead,
    startedAt, finishedAt: null, ok: false, envGated: true, defaultSkipped: true,
    runtime: {
      mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port + loopback test IdP; scheduler not auto-started',
      port: null, migrations: null, node: process.version, platform: process.platform, arch: process.arch,
    },
    setup: {}, checks: {}, screenshots: [], screenshotDir: SCREENSHOT_DIR_RAW || null,
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], externalRequests: [],
    limits: [
      'Headless Chromium desktop 1440×900 + 390×844 viewport emulation only; no physical phone, real screen-reader or assistive-technology pass is claimed.',
      'Temp in-memory SQLite + fresh temp data dir + loopback test IdP + dynamic 127.0.0.1 port; every approval, goal and secret string is synthetic. No real owner data, paid provider, external network or approval executor is involved.',
      'An approval decision only updates the approvals row + audit events; no publish/deploy executor exists or is invoked.',
      'Page visibility was simulated by overriding document.hidden/visibilityState and dispatching visibilitychange: headless Chromium kept every page "visible" across tabs/pages. The real visibilitychange handler and its timer effects were exercised; a physical tab-switch is not claimed.',
      'Redaction is verified at the rendered-DOM/search boundary (no raw synthetic secrets in list/detail/confirm HTML); no claim is made about JS heap/process memory.',
      'Light/dark theme tokens were checked by setting the same documentElement.dataset.theme attribute the app theme switch sets (not via the Settings UI).',
      'No pixel-diff baseline is asserted; screenshots are evidence, not golden images.',
      'No pin/R01/Help manifest edits were made; existing pinned-digest tests were not refreshed or run as part of this lane.',
    ],
  };
  const record = (name, data = {}) => { evidence.checks[name] = { ok: true, ...data }; };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = ''; let ws2 = ''; let projectId = ''; let goalId = '';
  let ownerId = ''; let sessionCookieHeader = '';
  const ids = {};

  const nodeApi = async (path, method = 'GET', body = undefined) => {
    const headers = { cookie: sessionCookieHeader };
    const init = { method, headers };
    if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await fetch(`${base}${path}`, init);
    let json = null;
    try { json = await res.json(); } catch { /* non-json */ }
    return { status: res.status, body: json };
  };
  const listApprovals = async () => {
    const res = await nodeApi('/api/v1/approvals');
    assert.equal(res.status, 200, `GET /api/v1/approvals: ${JSON.stringify(res.body)}`);
    assert.ok(Array.isArray(res.body.approvals), 'approvals array');
    return res.body.approvals;
  };
  const effectiveStatus = (row) => {
    if (row.status !== 'pending') return row.status;
    const expiry = Date.parse(String(row.expires_at || row.expiresAt || ''));
    return Number.isFinite(expiry) && expiry <= Date.now() ? 'expired' : 'pending';
  };
  const countsFromApi = (rows) => {
    const counts = { all: rows.length, pending: 0, approved: 0, rejected: 0, expired: 0, invalidated: 0, actionable: 0 };
    for (const row of rows) {
      const status = effectiveStatus(row);
      if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
      if (row.canDecide === true && status === 'pending') counts.actionable += 1;
    }
    return counts;
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-s02-approvals-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    // ---- temp runtime + gated loopback IdP (no external network) ----------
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
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
    const migrationCount = runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;
    evidence.runtime.migrations = migrationCount;
    assert.ok(migrationCount >= 60, `migrations applied (${migrationCount})`);
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });
    ownerId = runtime.bootstrap.owner.id;

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    try {
      const pwPkg = createRequire(import.meta.url)('playwright-core/package.json');
      evidence.playwrightCore = pwPkg.version;
    } catch { /* recorded only when resolvable */ }
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    // Count every fetch made by the page (used for the polling assertions).
    await context.addInitScript(() => {
      window.__s02FetchLog = [];
      const originalFetch = window.fetch.bind(window);
      window.fetch = (...args) => {
        try {
          const input = args[0];
          const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
          const u = new URL(rawUrl, location.href);
          const method = String((args[1] && args[1].method) || (input && input.method) || 'GET').toUpperCase();
          window.__s02FetchLog.push({ path: u.pathname, search: u.search, method, at: Date.now() });
        } catch { /* logging must never change fetch behavior */ }
        return originalFetch(...args);
      };
    });
    // Hard block: the browser may only talk to the loopback runtime.
    await context.route('**/*', async (route) => {
      const raw = route.request().url();
      try {
        const u = new URL(raw);
        if (u.protocol === 'data:' || u.protocol === 'blob:' || u.hostname === '127.0.0.1' || u.hostname === 'localhost') return route.continue();
      } catch { /* fall through to block */ }
      evidence.externalRequests.push(raw);
      return route.abort();
    });
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });
    page.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));

    const shot = async (name) => {
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
      evidence.screenshots.push(name);
      return name;
    };
    const resetScroll = async () => {
      await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        if (view) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop = 0;
          view.style.scrollBehavior = previous;
        }
        window.scrollTo(0, 0);
      });
      await sleep(80);
    };
    const domRowIds = () => page.evaluate(() => [...document.querySelectorAll('[data-approval-row]')].map((el) => el.getAttribute('data-approval-row')));
    const waitForRowSet = async (expectedIds, timeout = 10000) => {
      try {
        await page.waitForFunction((want) => {
          const rows = [...document.querySelectorAll('[data-approval-row]')].map((el) => el.getAttribute('data-approval-row'));
          return rows.length === want.length && want.every((id) => rows.includes(id));
        }, expectedIds, { timeout });
      } catch (error) {
        try {
          const debug = await page.evaluate(() => ({
            q: document.querySelector('#v3-approvals-q')?.value,
            rows: [...document.querySelectorAll('[data-approval-row]')].map((el) => [el.getAttribute('data-approval-row'), el.getAttribute('data-approval-status')]),
            countText: document.querySelector('[data-approvals-count]')?.textContent,
            noMatch: Boolean(document.querySelector('[data-approvals-no-match]')),
            bodySnippet: (document.querySelector('#v3-approvals-results')?.textContent || '').replace(/\s+/g, ' ').slice(0, 400),
            active: document.activeElement?.id,
          }));
          console.error('S02_ROW_SET_DEBUG', JSON.stringify({ expectedIds, debug }));
        } catch { /* diagnostic only */ }
        throw error;
      }
      const actual = await domRowIds();
      assertSameMembers(actual, expectedIds, 'visible approval rows');
    };
    const readListState = () => page.evaluate(() => {
      const num = (el) => Number(String(el?.textContent || '').replace(/[^0-9-]/g, ''));
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      return {
        url: location.href,
        heading: norm(document.querySelector('#v3-approvals-title')?.textContent),
        rowIds: [...document.querySelectorAll('[data-approval-row]')].map((el) => el.getAttribute('data-approval-row')),
        rowStatuses: Object.fromEntries([...document.querySelectorAll('[data-approval-row]')].map((el) => [el.getAttribute('data-approval-row'), el.getAttribute('data-approval-status')])),
        rowReady: Object.fromEntries([...document.querySelectorAll('[data-approval-row]')].map((el) => [el.getAttribute('data-approval-row'), el.querySelector('[data-approval-ready]')?.getAttribute('data-approval-ready')])),
        kpis: Object.fromEntries([...document.querySelectorAll('[data-approval-kpi]')].map((el) => [el.getAttribute('data-approval-kpi'), num(el.querySelector('[data-approval-kpi-value]'))])),
        chips: Object.fromEntries([...document.querySelectorAll('[data-approval-count]')].map((el) => [el.getAttribute('data-approval-count'), num(el)])),
        pressed: [...document.querySelectorAll('[data-approval-status][aria-pressed="true"]')].map((el) => el.getAttribute('data-approval-status')),
        activeElementId: document.activeElement?.id || '',
        countsText: norm(document.querySelector('[data-approvals-count]')?.textContent),
        metaText: norm(document.querySelector('[data-approval-meta]')?.textContent),
        notice: norm(document.querySelector('[data-approval-notice]')?.textContent),
        error: norm(document.querySelector('[data-approval-error]')?.textContent),
        noMatch: Boolean(document.querySelector('[data-approvals-no-match]')),
        revokedDisabled: Boolean(document.querySelector('[data-approval-status="revoked"]')?.disabled),
        revokedNote: norm(document.querySelector('[data-approval-revoked-note]')?.textContent),
        toolbarColumns: document.querySelector('.v3-ap-toolbar') ? getComputedStyle(document.querySelector('.v3-ap-toolbar')).gridTemplateColumns.split(' ').filter(Boolean).length : 0,
      };
    });
    const readDetail = (id) => page.evaluate((targetId) => {
      const root = document.querySelector(`[data-approval-detail="${targetId}"]`);
      if (!root) return null;
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const field = (name) => norm(root.querySelector(`[data-approval-field="${name}"]`)?.textContent);
      const modal = document.querySelector('#v3-modal');
      const app = document.querySelector('#v3-app');
      return {
        text: norm(root.textContent),
        fields: Object.fromEntries([...root.querySelectorAll('[data-approval-field]')].map((el) => [el.getAttribute('data-approval-field'), norm(el.textContent)])),
        status: root.getAttribute('data-approval-detail-status'),
        title: norm(document.querySelector('#v3-modal-title')?.textContent),
        modalHidden: modal?.hidden === true,
        modalRole: document.querySelector('#v3-modal-box')?.getAttribute('role') || '',
        modalAriaModal: document.querySelector('#v3-modal-box')?.getAttribute('aria-modal') || '',
        appInert: app?.inert === true,
        appAriaHidden: app?.getAttribute('aria-hidden') || '',
        activeElementId: document.activeElement?.id || '',
        activeElementInModal: Boolean(document.activeElement && modal?.contains(document.activeElement)),
        decideButtons: [...root.querySelectorAll('[data-approval-decide]')].map((el) => el.getAttribute('data-approval-decide')),
        nondecidable: norm(root.querySelector('[data-approval-nondecidable]')?.textContent),
        highImpactBadge: Boolean(root.querySelector('[data-approval-high-impact="1"]')),
        timelineItems: root.querySelectorAll('[data-approval-timeline] li').length,
        digest: norm(root.querySelector('[data-approval-digest]')?.textContent),
        decideApprovedLabel: norm(root.querySelector('[data-approval-decide="approved"]')?.textContent),
        decideRejectedLabel: norm(root.querySelector('[data-approval-decide="rejected"]')?.textContent),
      };
    }, id);
    const readConfirm = (id) => page.evaluate((targetId) => {
      const root = document.querySelector(`[data-approval-confirm-id="${targetId}"]`);
      if (!root) return null;
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      return {
        text: norm(root.textContent),
        kind: root.getAttribute('data-approval-confirm'),
        title: norm(document.querySelector('#v3-modal-title')?.textContent),
        reason: norm(root.querySelector('[data-approval-confirm-reason]')?.textContent),
        digest: norm(root.querySelector('[data-approval-digest]')?.textContent),
        submitLabel: norm(root.querySelector('[data-approval-confirm-submit]')?.textContent),
        activeElementId: document.activeElement?.id || '',
      };
    }, id);
    const modalClosed = async () => {
      await page.waitForFunction(() => document.querySelector('#v3-modal')?.hidden === true, null, { timeout: 15000 });
    };
    const approvalsGetLog = () => page.evaluate(() => window.__s02FetchLog.filter((entry) => entry.path === '/api/v1/approvals' && entry.method === 'GET'));

    // ---- 1. sign in through the real /v3 auth landing -> loopback IdP ------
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
    const authStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/status')).json());
    assert.equal(authStatus.signedIn, true);
    const cookies = await context.cookies(base);
    sessionCookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    assert.ok(sessionCookieHeader.length > 20, 'owner session cookie present');
    record('signIn', { signedIn: true, testMode: Boolean(authStatus.testMode), workspaceId: ws, ownerId });
    evidence.setup.ownerDisplayNameRedacted = true;

    // ---- 2. seed a workspace + project + goal through authenticated HTTP ---
    const workspacesBefore = await nodeApi('/api/v1/workspaces');
    assert.equal(workspacesBefore.status, 200, `workspace list: ${JSON.stringify(workspacesBefore.body)}`);
    const primaryWorkspace = (workspacesBefore.body.workspaces || []).find((w) => w.id === ws);
    assert.ok(primaryWorkspace && primaryWorkspace.organizationId, 'primary workspace carries its organizationId');
    const wsRes = await nodeApi('/api/v1/workspaces', 'POST', { name: 'S02 Live Secondary Workspace', organizationId: primaryWorkspace.organizationId });
    assert.equal(wsRes.status, 201, `secondary workspace: ${JSON.stringify(wsRes.body)}`);
    ws2 = wsRes.body.workspace?.id;
    assert.ok(ws2 && ws2 !== ws, 'second workspace id');
    const projectRes = await nodeApi('/api/v1/projects', 'POST', { name: 'S02 Live Synthetic Project', workspaceId: ws });
    assert.equal(projectRes.status, 201, `project: ${JSON.stringify(projectRes.body)}`);
    projectId = projectRes.body.project.id;
    const goalRes = await nodeApi('/api/v1/goals', 'POST', {
      projectId, title: 'Approve an exact synthetic publish step',
      objective: 'Show authenticated step approvals in the dedicated S-02 Approvals view',
      acceptanceCriteria: [
        { id: 'crit_a', text: 'Synthetic approval path verified', weight: 2 },
        { id: 'crit_b', text: 'Synthetic rejection path verified', weight: 1 },
      ],
      budget: { limitUsd: 100, currency: 'USD' },
    });
    assert.equal(goalRes.status, 201, `goal: ${JSON.stringify(goalRes.body)}`);
    goalId = goalRes.body.goal.id;
    evidence.setup.workspaceIds = { primary: ws, secondary: ws2 };
    evidence.setup.projectId = projectId; evidence.setup.goalId = goalId;

    const createApproval = async (label, body) => {
      const res = await nodeApi('/api/v1/approvals', 'POST', body);
      assert.equal(res.status, 201, `${label} POST /api/v1/approvals: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.id, `${label} id`);
      ids[label] = res.body.id;
      return res.body;
    };

    const approveSeed = await createApproval('approve', {
      kind: 'production_publish', scope: 'step', scopeId: 'crit_a',
      payload: { target: 'synthetic staging build 42', apiKey: PAYLOAD_SECRET },
      operationDetail: `Publish synthetic build 42 with token=${TOKEN_SECRET} and password: ${PASSWORD_SECRET} for ${EMAIL_SECRET}`,
      impact: 'Publishes synthetic build 42 to staging hosting; reversible by unpublishing',
      cost: { estimatedMinor: 1250, currency: 'USD' },
      alternatives: ['stage only', 'request changes'],
      rollback: 'Restore the previous synthetic build from the artifact store',
      environment: 'production', ttlMs: 3_600_000, workspaceId: ws,
    });
    assert.equal(approveSeed.revision, 1); assert.match(approveSeed.criterionHash, /^[0-9a-f]{64}$/); assert.match(approveSeed.payloadHash, /^[0-9a-f]{64}$/);
    ids.approveHash = approveSeed.payloadHash; ids.approveCriterionHash = approveSeed.criterionHash;

    await createApproval('reject', {
      kind: 'production_deploy', scope: 'step', scopeId: 'crit_b',
      payload: { target: 'synthetic staging build 43' },
      operationDetail: 'Deploy synthetic build 43 to staging',
      impact: 'Publishes synthetic build 43 to staging for review',
      cost: { estimatedMinor: 900, currency: 'USD' },
      alternatives: ['hold the release'],
      rollback: 'Unpublish the synthetic release',
      environment: 'staging', ttlMs: 3_600_000, workspaceId: ws,
    });

    await createApproval('nondecidable', {
      kind: 'schedule.run_now', scope: 'project', scopeId: projectId,
      payload: { scheduleId: 'sch_s02_synthetic', at: '2026-12-25T00:00:00.000Z' },
      operationDetail: 'Run the synthetic scheduled task now',
      impact: 'Starts a synthetic scheduled run in the isolated runtime',
      alternatives: ['wait for the next schedule'], rollback: 'Stop the synthetic run',
      environment: 'local', ttlMs: 3_600_000, workspaceId: ws,
    });
    // Fixture tweak: make the run-now approval belong to a different schedule
    // owner. The runtime's own canDecide gate then reports false for our owner.
    runtime.db.prepare('UPDATE approvals SET requested_by = ? WHERE id = ?').run('usr_s02_other_schedule_owner', ids.nondecidable);

    await createApproval('pendingOtherWorkspace', {
      kind: 'cleanup_temp_files', scope: 'project', scopeId: projectId,
      payload: { directory: '/tmp/synthetic-s02-live' },
      operationDetail: 'Clean up the synthetic S02 workspace temporary files',
      impact: 'Removes synthetic temp files only', cost: 0,
      alternatives: ['leave the files in place'], rollback: 'No-op for synthetic temp files',
      environment: 'local', ttlMs: 3_600_000, workspaceId: ws2,
    });

    await createApproval('expired', {
      kind: 'cleanup_expired_synthetic', scope: 'project', scopeId: projectId,
      payload: { directory: '/tmp/synthetic-s02-expired' },
      operationDetail: 'Clean up expired synthetic temporary files',
      impact: 'Removes synthetic expired temp files only',
      environment: 'local', ttlMs: 25, workspaceId: ws,
    });

    await createApproval('approvedHistory', {
      kind: 'project_export', scope: 'project', scopeId: projectId,
      payload: { projectId, format: 'json' },
      operationDetail: 'Export the synthetic S02 project archive',
      impact: 'Creates a local synthetic archive', environment: 'local',
      ttlMs: 7_200_000, workspaceId: ws,
    });
    let decided = await nodeApi(`/api/v1/approvals/${encodeURIComponent(ids.approvedHistory)}/decide`, 'POST', { decision: 'approved' });
    assert.equal(decided.status, 200, `seed approvedHistory decide: ${JSON.stringify(decided.body)}`);

    await createApproval('rejectedHistory', {
      kind: 'content_publish', scope: 'project', scopeId: projectId,
      payload: { draft: 'synthetic release notes' },
      operationDetail: 'Publish the synthetic release notes',
      impact: 'Publishes synthetic release notes', environment: 'local',
      ttlMs: 7_200_000, workspaceId: ws,
    });
    decided = await nodeApi(`/api/v1/approvals/${encodeURIComponent(ids.rejectedHistory)}/decide`, 'POST', { decision: 'rejected', reason: 'Seeded synthetic rejection for the history row.' });
    assert.equal(decided.status, 200, `seed rejectedHistory decide: ${JSON.stringify(decided.body)}`);

    await createApproval('invalidated', {
      kind: 'deploy_release', scope: 'project', scopeId: projectId,
      payload: { target: 'synthetic release 99' },
      operationDetail: 'Deploy synthetic release 99',
      impact: 'Would deploy synthetic release 99', environment: 'staging',
      ttlMs: 7_200_000, workspaceId: ws,
    });
    // A caller-supplied digest that does not match the payload hash makes the
    // real runtime invalidate the row (existing decide behaviour).
    const mismatch = await nodeApi(`/api/v1/approvals/${encodeURIComponent(ids.invalidated)}/decide`, 'POST', { decision: 'approved', digest: '0'.repeat(64) });
    assert.equal(mismatch.status, 409, `seed invalidated decide expected 409: ${JSON.stringify(mismatch.body)}`);
    assert.equal(mismatch.body.code, 'approval/digest-mismatch');

    await createApproval('goalScopeNoWorkspace', {
      kind: 'goal_transition', scope: 'goal', scopeId: goalId,
      payload: { from: 'active', to: 'complete' },
      operationDetail: 'Complete the synthetic S02 goal',
      impact: 'Marks the synthetic goal complete', environment: 'local',
      ttlMs: 7_200_000,
    });

    await createApproval('workspaceScope', {
      kind: 'workspace_export', scope: 'workspace', scopeId: ws2,
      payload: { workspaceId: ws2 },
      operationDetail: 'Export the synthetic secondary workspace summary',
      impact: 'Creates a local synthetic summary', environment: 'local',
      ttlMs: 7_200_000,
    });

    await sleep(120);
    let apiRows = await listApprovals();
    assert.equal(apiRows.length, 10, `10 seeded approvals returned (got ${apiRows.length})`);
    const byId = (id) => apiRows.find((row) => row.id === id);
    for (const label of ['approve', 'reject', 'nondecidable', 'pendingOtherWorkspace', 'expired', 'approvedHistory', 'rejectedHistory', 'invalidated', 'goalScopeNoWorkspace', 'workspaceScope']) {
      assert.ok(byId(ids[label]), `seeded row ${label} present in GET /api/v1/approvals`);
    }
    assert.equal(byId(ids.approve).status, 'pending'); assert.equal(byId(ids.approve).canDecide, true);
    assert.equal(byId(ids.reject).status, 'pending'); assert.equal(byId(ids.reject).canDecide, true);
    assert.equal(byId(ids.nondecidable).status, 'pending'); assert.equal(byId(ids.nondecidable).canDecide, false);
    assert.match(String(byId(ids.nondecidable).decisionBlockedReason), /only the schedule owner/);
    assert.equal(byId(ids.pendingOtherWorkspace).status, 'pending'); assert.equal(byId(ids.pendingOtherWorkspace).canDecide, true);
    assert.equal(byId(ids.expired).status, 'expired', 'short-TTL row was swept to expired by the real list read');
    assert.equal(byId(ids.approvedHistory).status, 'approved'); assert.equal(byId(ids.approvedHistory).decided_by, ownerId);
    assert.equal(byId(ids.rejectedHistory).status, 'rejected'); assert.equal(byId(ids.rejectedHistory).decided_by, ownerId);
    assert.equal(byId(ids.invalidated).status, 'invalidated');
    assert.equal(byId(ids.invalidated).canDecide, false);
    const beforeCounts = countsFromApi(apiRows);
    const apiStatusById = Object.fromEntries(apiRows.map((row) => [row.id, effectiveStatus(row)]));
    const actionableIds = apiRows.filter((row) => row.canDecide === true && effectiveStatus(row) === 'pending').map((row) => row.id);
    evidence.setup.ids = { ...ids };
    evidence.setup.seeded = { total: apiRows.length, counts: beforeCounts, actionableIds, statuses: apiStatusById };
    record('seeded', { total: apiRows.length, counts: beforeCounts, actionable: actionableIds.length });

    // ---- 3. deep link: /v3?workspaceId=...&view=approvals -------------------
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&view=approvals`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-v3-approvals-view="1"]', { timeout: 30000 });
    await page.waitForSelector('[data-approvals-list="1"]', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-approval-row]').length === 10, null, { timeout: 30000 });
    await settleNetwork(page);
    await resetScroll();
    let listState = await readListState();
    assert.ok(new URL(listState.url).searchParams.get('view') === 'approvals', 'URL carries view=approvals after deep link');
    assert.equal(listState.heading, 'Approvals');
    assert.equal(listState.rowIds.length, 10);
    assert.deepEqual(listState.rowStatuses, apiStatusById, 'row statuses match GET /api/v1/approvals');
    assert.deepEqual(listState.kpis, {
      all: beforeCounts.all, actionable: beforeCounts.actionable, pending: beforeCounts.pending,
      approved: beforeCounts.approved, rejected: beforeCounts.rejected, expired: beforeCounts.expired, invalidated: beforeCounts.invalidated,
    }, 'KPI strip matches API truth');
    assert.deepEqual(listState.chips, {
      all: beforeCounts.all, pending: beforeCounts.pending, approved: beforeCounts.approved,
      rejected: beforeCounts.rejected, expired: beforeCounts.expired, invalidated: beforeCounts.invalidated,
    }, 'status chip counts match API truth');
    assert.deepEqual(listState.pressed, ['all'], 'All is the active status chip');
    assert.equal(listState.countsText, 'Showing 10 of 10 approvals.');
    assert.match(listState.metaText, /Polls GET \/api\/v1\/approvals every 15 seconds/);
    assert.equal(listState.revokedDisabled, true, 'Revoked chip is disabled');
    assert.match(listState.revokedNote, /Revoked is not a status returned by GET \/api\/v1\/approvals/);
    assert.equal(listState.noMatch, false); assert.equal(listState.error, '');
    assert.equal(listState.toolbarColumns, 3, 'desktop toolbar is three columns');
    assert.equal(listState.rowReady[ids.nondecidable], 'false');
    assert.match(await page.locator(`[data-approval-row="${ids.nondecidable}"] [data-approval-ready]`).textContent(), /Pending — this account cannot decide it/);
    assert.equal(listState.rowReady[ids.expired], 'false');
    assert.equal(listState.rowReady[ids.approve], 'true');
    assert.equal(listState.rowReady[ids.reject], 'true');
    const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(desktopOverflow <= 1, `no document horizontal overflow at 1440px (${desktopOverflow})`);
    await shot('01-desktop-light-approvals-list.png');
    record('deepLinkLoad', {
      urlPath: '/v3?workspaceId=…&view=approvals', heading: listState.heading, rows: 10,
      counts: listState.kpis, chips: listState.chips, metaTextPresent: true, revokedDisabled: true,
    });

    // ---- 4. status filter chips -------------------------------------------
    const statusKeys = ['pending', 'approved', 'rejected', 'expired', 'invalidated', 'all'];
    const statusChipEvidence = {};
    for (const status of statusKeys) {
      await page.locator(`#v3-approvals-status-${status}`).click();
      await page.waitForFunction((s) => document.querySelector(`#v3-approvals-status-${s}`)?.getAttribute('aria-pressed') === 'true', status, { timeout: 10000 });
      const expectedIds = status === 'all' ? apiRows.map((row) => row.id) : apiRows.filter((row) => apiStatusById[row.id] === status).map((row) => row.id);
      await waitForRowSet(expectedIds);
      const st = await readListState();
      assert.deepEqual(st.pressed, [status], `pressed chip is ${status}`);
      assert.deepEqual(st.rowStatuses, Object.fromEntries(expectedIds.map((id) => [id, status === 'all' ? apiStatusById[id] : status])), `${status} rows carry the matching status`);
      statusChipEvidence[status] = { rows: expectedIds.length, chipCount: beforeCounts[status] };
      if (status === 'pending') await shot('02-desktop-light-status-pending.png');
    }
    assert.deepEqual((await readListState()).chips, {
      all: beforeCounts.all, pending: beforeCounts.pending, approved: beforeCounts.approved,
      rejected: beforeCounts.rejected, expired: beforeCounts.expired, invalidated: beforeCounts.invalidated,
    }, 'chip counts unchanged by status filtering');
    record('statusFilters', { clicks: statusKeys, perStatus: statusChipEvidence });

    // keyboard roving navigation over the status chips (ArrowRight/Left, Home, End).
    // The filter click leaves focus on the active chip, which is the intended
    // starting point for the Arrow handler (it indexes from the active status).
    const focusedAfterFilterClick = await page.evaluate(() => document.activeElement?.id || '');
    assert.equal(focusedAfterFilterClick, 'v3-approvals-status-all', 'filter click leaves focus on the active status chip');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.id === 'v3-approvals-status-pending' && document.querySelector('#v3-approvals-status-pending')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
    await waitForRowSet(apiRows.filter((row) => apiStatusById[row.id] === 'pending').map((row) => row.id));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.id === 'v3-approvals-status-approved' && document.querySelector('#v3-approvals-status-approved')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
    await waitForRowSet(apiRows.filter((row) => apiStatusById[row.id] === 'approved').map((row) => row.id));
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.activeElement?.id === 'v3-approvals-status-pending' && document.querySelector('#v3-approvals-status-pending')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.id === 'v3-approvals-status-invalidated' && document.querySelector('#v3-approvals-status-invalidated')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
    await waitForRowSet(apiRows.filter((row) => apiStatusById[row.id] === 'invalidated').map((row) => row.id));
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.activeElement?.id === 'v3-approvals-status-all' && document.querySelector('#v3-approvals-status-all')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
    await waitForRowSet(apiRows.map((row) => row.id));
    record('keyboardChipNavigation', { arrowRight: ['all -> pending', 'pending -> approved'], arrowLeft: 'approved -> pending', end: 'invalidated', home: 'all', focusFollowedChip: true, rowsFollowedChip: true });

    // Non-blocking observation: the Arrow handler indexes from the ACTIVE filter,
    // not from the chip that currently has keyboard focus. Focusing Pending while
    // the active status is All and pressing ArrowRight therefore lands on Pending
    // (not Approved). Record it rather than hiding it; reset with a click afterwards.
    await page.locator('#v3-approvals-status-pending').focus();
    await page.keyboard.press('ArrowRight');
    await sleep(120);
    const focusIndexObservation = await page.evaluate(() => ({
      active: document.activeElement?.id || '',
      pressed: [...document.querySelectorAll('[data-approval-status][aria-pressed="true"]')].map((el) => el.getAttribute('data-approval-status')),
      focused: document.activeElement?.getAttribute('data-approval-status') || '',
    }));
    record('keyboardFocusIndexObservation', {
      severity: 'low / non-blocking accessibility polish',
      description: 'Arrow/Home/End navigation is computed from state.approvalsStatus (active filter), not document.activeElement (focused chip). Tabbing to a non-active chip then pressing ArrowRight lands on the filter after the active one.',
      observed: focusIndexObservation,
    });
    await page.locator('#v3-approvals-status-all').click();
    await waitForRowSet(apiRows.map((row) => row.id));

    // ---- 5. search, redacted search and Escape-to-clear --------------------
    await page.locator('#v3-approvals-q').fill('42 with token');
    await waitForRowSet([ids.approve], 10000);
    let searchState = await readListState();
    assert.equal(searchState.activeElementId, 'v3-approvals-q', 'search keeps focus across re-render');
    assert.equal(searchState.countsText, 'Showing 1 of 10 approvals.');
    await shot('03-desktop-light-search-redacted.png');
    await page.locator('#v3-approvals-q').fill(TOKEN_SECRET);
    await page.waitForSelector('[data-approvals-no-match="1"]', { timeout: 10000 });
    searchState = await readListState();
    assert.equal(searchState.rowIds.length, 0);
    assert.equal(searchState.noMatch, true);
    assert.equal(searchState.chips.pending, 0, 'status counts reflect the active query');
    assert.equal(searchState.kpis.pending, beforeCounts.pending, 'KPI strip stays global');
    await page.locator('#v3-approvals-q').press('Escape');
    await page.waitForFunction(() => document.querySelector('#v3-approvals-q')?.value === '', null, { timeout: 10000 });
    await waitForRowSet(apiRows.map((row) => row.id));
    searchState = await readListState();
    assert.equal(searchState.activeElementId, 'v3-approvals-q', 'Escape keeps focus on the cleared search input');
    assert.equal(searchState.noMatch, false);
    await page.locator('#v3-approvals-q').fill('redacted');
    await waitForRowSet([ids.approve], 10000);
    const redactedSearchIds = await domRowIds();
    await page.locator('#v3-approvals-q').press('Escape');
    await waitForRowSet(apiRows.map((row) => row.id));
    record('search', {
      textQueryRowIds: [ids.approve],
      rawSecretQuery: { matchedRows: 0, noMatchState: true, chipsPending: 0, kpisGlobal: true },
      escapeClearedAndKeptFocus: true,
      redactedMarkerSearchMatched: redactedSearchIds.length,
    });

    // ---- 6. workspace / scope filters + clear ------------------------------
    const selectOptions = await page.evaluate(() => ({
      workspace: [...document.querySelectorAll('#v3-approvals-workspace option')].map((o) => ({ value: o.value, label: o.textContent })),
      scope: [...document.querySelectorAll('#v3-approvals-scope option')].map((o) => ({ value: o.value, label: o.textContent })),
    }));
    assert.ok(selectOptions.workspace.some((o) => o.value === `workspace|${ws}`), 'primary workspace option exists');
    const ws2Option = selectOptions.workspace.find((o) => o.value === `workspace|${ws2}`);
    assert.ok(ws2Option && ws2Option.label.includes('S02 Live Secondary Workspace'), 'secondary workspace option carries its name');
    assert.ok(selectOptions.workspace.some((o) => o.value === 'workspace|'), 'unrecorded workspace option exists');
    const workspaceKeyOf = (row) => row.workspaceId || (row.scope === 'workspace' ? row.scope_id : '') || '';
    await page.locator('#v3-approvals-workspace').selectOption(`workspace|${ws2}`);
    const expectedWs2 = apiRows.filter((row) => workspaceKeyOf(row) === ws2).map((row) => row.id);
    await waitForRowSet(expectedWs2);
    let filterState = await readListState();
    assert.equal(filterState.chips.all, expectedWs2.length, 'status counts apply the workspace filter');
    assert.equal((await page.locator('#v3-approvals-workspace').inputValue()), `workspace|${ws2}`);
    await page.locator('#v3-approvals-workspace').selectOption('all');
    await waitForRowSet(apiRows.map((row) => row.id));

    const scopeOption = selectOptions.scope.find((o) => o.value === 'scope|step|crit_b');
    assert.ok(scopeOption, 'step/crit_b scope option exists');
    await page.locator('#v3-approvals-scope').selectOption('scope|step|crit_b');
    await waitForRowSet([ids.reject]);
    filterState = await readListState();
    assert.equal(filterState.chips.all, 1);
    await page.locator('.v3-ap-actions [data-approval-clear="1"]').click();
    await waitForRowSet(apiRows.map((row) => row.id));
    filterState = await readListState();
    assert.equal(filterState.pressed[0], 'all');
    assert.equal(await page.locator('#v3-approvals-q').inputValue(), '');
    assert.equal(await page.locator('#v3-approvals-workspace').inputValue(), 'all');
    assert.equal(await page.locator('#v3-approvals-scope').inputValue(), 'all');
    assert.equal(await page.locator('.v3-ap-actions [data-approval-clear="1"]').isDisabled(), true, 'clear is disabled with no filters');
    record('workspaceScopeFilters', {
      workspaceOptions: selectOptions.workspace.map((o) => o.value),
      ws2Rows: expectedWs2.length, scopeStepCritBRows: 1, clearRestoredAll: true,
    });

    // ---- 7. detail modal: fields, redaction, focus trap, Escape -----------
    const openerId = `#v3-approval-open-${ids.approve}`;
    await page.locator(openerId).click();
    await page.waitForSelector(`[data-approval-detail="${ids.approve}"]`, { timeout: 10000 });
    let detail = await readDetail(ids.approve);
    assert.ok(detail, 'detail modal content rendered');
    assert.equal(detail.modalHidden, false);
    assert.equal(detail.modalRole, 'dialog', 'modal has role=dialog');
    assert.equal(detail.modalAriaModal, 'true');
    assert.equal(detail.appInert, true, 'app is inert while the modal is open');
    assert.equal(detail.appAriaHidden, 'true');
    assert.equal(detail.activeElementId, 'v3-modal-box', 'focus starts on the modal box');
    assert.equal(detail.status, 'pending');
    assert.ok(detail.title.includes(ids.approve), 'modal title names the approval');
    assert.match(detail.fields.operationDetail, /token=\[redacted\]/, 'token value is redacted');
    assert.match(detail.fields.operationDetail, /password: \[redacted\]/, 'password value is redacted');
    assert.match(detail.fields.operationDetail, /\[redacted email\]/, 'email is redacted');
    assert.equal(detail.fields.operationDetail.includes(TOKEN_SECRET), false, 'raw token not in rendered detail');
    assert.equal(detail.fields.operationDetail.includes(PASSWORD_SECRET), false, 'raw password not in rendered detail');
    assert.equal(detail.fields.operationDetail.includes(EMAIL_SECRET), false, 'raw email not in rendered detail');
    assert.equal(detail.fields.requestedBy, ownerId);
    assert.equal(detail.fields.kind, 'production_publish');
    assert.equal(detail.fields.environment, 'production');
    assert.match(detail.fields.cost, /USD 1250 minor units \(estimated\)/);
    assert.match(detail.fields.alternatives, /stage only/);
    assert.match(detail.fields.alternatives, /request changes/);
    assert.match(detail.fields.rollback, /previous synthetic build/);
    assert.match(detail.fields.requestedPermission, /not recorded/);
    assert.match(detail.fields.executionSource, /not recorded/);
    assert.match(detail.fields.parameters, /raw payload content is not returned/);
    assert.equal(detail.digest, ids.approveHash, 'detail shows the exact payload digest');
    assert.equal(detail.fields.revision, '1');
    assert.equal(detail.fields.criterionHash, ids.approveCriterionHash);
    assert.match(detail.fields.binding, new RegExp(`goal ${goalId}`));
    assert.match(detail.fields.binding, /step crit_a/);
    assert.equal(detail.fields.contextRecorded, 'recorded (approval.context)');
    assert.equal(detail.highImpactBadge, true);
    assert.equal(detail.fields.risk, 'High impact');
    assert.equal(detail.timelineItems, 4, 'timeline has four recorded/not-recorded steps');
    assert.match(detail.text, /Request recorded/);
    assert.deepEqual(detail.decideButtons.sort(), ['approved', 'rejected'], 'pending decidable detail exposes approve and reject');
    assert.equal(detail.decideApprovedLabel, 'Approve…');
    assert.equal(detail.decideRejectedLabel, 'Reject…');
    assert.equal(detail.nondecidable, '');
    const htmlWithModal = await page.evaluate(() => document.body.innerHTML);
    for (const secret of [TOKEN_SECRET, PASSWORD_SECRET, EMAIL_SECRET, PAYLOAD_SECRET]) {
      assert.equal(htmlWithModal.includes(secret), false, `raw secret ${secret === PAYLOAD_SECRET ? 'payload' : 'value'} is absent from the rendered DOM`);
    }
    await shot('04-desktop-light-detail-pending.png');

    // focus trap: Shift+Tab from the box lands on the last focusable; Tab wraps to the first.
    await page.keyboard.press('Shift+Tab');
    const wrapBack = await page.evaluate(() => document.activeElement?.id || '');
    assert.equal(wrapBack, 'v3-approval-detail-close', 'Shift+Tab from the modal box wraps to the last focusable');
    await page.keyboard.press('Tab');
    const wrapForward = await page.evaluate(() => document.activeElement?.id || '');
    assert.equal(wrapForward, 'v3-approval-reason', 'Tab from the last focusable wraps to the first focusable (reason textarea)');
    const focusInside = await page.evaluate(() => Boolean(document.querySelector('#v3-modal')?.contains(document.activeElement)));
    assert.equal(focusInside, true);
    await page.keyboard.press('Escape');
    await modalClosed();
    const afterEscape = await page.evaluate(() => ({
      activeElementId: document.activeElement?.id || '',
      appInert: document.querySelector('#v3-app')?.inert === true,
      appAriaHidden: document.querySelector('#v3-app')?.getAttribute('aria-hidden') || '',
      modalHidden: document.querySelector('#v3-modal')?.hidden === true,
    }));
    assert.equal(afterEscape.modalHidden, true);
    assert.equal(afterEscape.activeElementId, `v3-approval-open-${ids.approve}`, 'Escape returns focus to the row opener');
    assert.equal(afterEscape.appInert, false, 'app inert is cleared after close');
    assert.equal(afterEscape.appAriaHidden, '');
    record('detailModal', {
      fieldsVerified: true, redaction: { token: '[redacted]', password: '[redacted]', email: '[redacted email]' },
      rawSecretInRenderedDom: false, payloadSecretInRenderedDom: false,
      digestMatchesCreate: true, timelineItems: detail.timelineItems, highImpact: true,
      focusTrap: { shiftTabTo: wrapBack, tabTo: wrapForward }, escapeRestoredOpener: true, appInertCleared: true,
    });

    // ---- 8. approve through the real decide endpoint -----------------------
    await page.locator(openerId).click();
    await page.waitForSelector(`[data-approval-detail="${ids.approve}"]`, { timeout: 10000 });
    await page.locator('#v3-modal [data-approval-decide="approved"]').click();
    await page.waitForSelector(`[data-approval-confirm-id="${ids.approve}"][data-approval-confirm="approved"]`, { timeout: 10000 });
    let confirm = await readConfirm(ids.approve);
    assert.ok(confirm, 'approve confirmation rendered');
    assert.equal(confirm.title, `Approve approval ${ids.approve}?`);
    assert.equal(confirm.kind, 'approved');
    assert.equal(confirm.reason, 'none entered');
    assert.equal(confirm.digest, ids.approveHash);
    assert.equal(confirm.submitLabel, 'Confirm approve');
    assert.match(confirm.text, /This decision is final/);
    assert.match(confirm.text, /token=\[redacted\]/);
    for (const secret of [TOKEN_SECRET, PASSWORD_SECRET, EMAIL_SECRET, PAYLOAD_SECRET]) assert.equal(confirm.text.includes(secret), false, 'confirm is redacted');
    await shot('05-desktop-light-confirm-approve.png');
    await page.locator('#v3-approval-confirm-submit').click();
    await modalClosed();
    await page.waitForSelector('[data-approval-notice="1"]', { timeout: 15000 });
    await page.waitForFunction((id) => document.querySelector(`[data-approval-row="${id}"]`)?.getAttribute('data-approval-status') === 'approved', ids.approve, { timeout: 15000 });
    await settleNetwork(page);
    const noticeAfterApprove = (await readListState()).notice;
    assert.ok(noticeAfterApprove.includes(`Decision recorded for ${ids.approve}: approved → approved.`), `approve notice: ${noticeAfterApprove}`);
    let rowsAfterApprove = await listApprovals();
    let approvedRow = rowsAfterApprove.find((row) => row.id === ids.approve);
    assert.equal(approvedRow.status, 'approved');
    assert.equal(approvedRow.decided_by, ownerId, 'decide endpoint recorded the verified owner as actor');
    assert.ok(approvedRow.decided_at, 'decided_at recorded');
    assert.deepEqual(rowsAfterApprove.find((row) => row.id === ids.reject).status, 'pending', 'other rows untouched');
    const focusAfterApprove = await page.evaluate(() => document.activeElement?.id || '');
    const listAfterApprove = await readListState();
    const approveCounts = countsFromApi(rowsAfterApprove);
    assert.equal(listAfterApprove.kpis.pending, approveCounts.pending); assert.equal(listAfterApprove.kpis.approved, approveCounts.approved);
    assert.equal(listAfterApprove.kpis.actionable, approveCounts.actionable);
    assert.equal(listAfterApprove.rowStatuses[ids.approve], 'approved');
    assert.equal(listAfterApprove.rowReady[ids.approve], 'false');
    await resetScroll();
    await shot('06-desktop-light-after-approve.png');
    record('approveFlow', {
      confirmationGatedByModal: true, notice: noticeAfterApprove, apiStatus: approvedRow.status,
      decidedByOwner: approvedRow.decided_by === ownerId, focusAfterDecision: focusAfterApprove,
      counts: approveCounts,
    });

    // ---- 9. reject with a reason ------------------------------------------
    await page.locator(`#v3-approval-open-${ids.reject}`).click();
    await page.waitForSelector(`[data-approval-detail="${ids.reject}"]`, { timeout: 10000 });
    await page.locator('#v3-approval-reason').fill(REJECT_REASON);
    assert.equal(await page.locator('#v3-approval-reason').inputValue(), REJECT_REASON);
    await page.locator('#v3-modal [data-approval-decide="rejected"]').click();
    await page.waitForSelector(`[data-approval-confirm-id="${ids.reject}"][data-approval-confirm="rejected"]`, { timeout: 10000 });
    confirm = await readConfirm(ids.reject);
    assert.equal(confirm.kind, 'rejected');
    assert.equal(confirm.title, `Reject approval ${ids.reject}?`);
    assert.equal(confirm.reason, REJECT_REASON, 'confirmation names the exact reason');
    assert.equal(confirm.submitLabel, 'Confirm reject');
    assert.match(confirm.text, /Rejection closes this request/);
    await shot('07-desktop-light-confirm-reject-reason.png');
    await page.locator('#v3-approval-confirm-submit').click();
    await modalClosed();
    await page.waitForFunction((id) => document.querySelector(`[data-approval-row="${id}"]`)?.getAttribute('data-approval-status') === 'rejected', ids.reject, { timeout: 15000 });
    await settleNetwork(page);
    const noticeAfterReject = (await readListState()).notice;
    assert.ok(noticeAfterReject.includes(`Decision recorded for ${ids.reject}: rejected → rejected.`), `reject notice: ${noticeAfterReject}`);
    const rowsAfterReject = await listApprovals();
    const rejectedRow = rowsAfterReject.find((row) => row.id === ids.reject);
    assert.equal(rejectedRow.status, 'rejected');
    assert.equal(rejectedRow.decided_by, ownerId);
    const noteAudit = runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'approval.decision_note' ORDER BY rowid DESC").all()
      .map((row) => { try { return JSON.parse(row.payload_json); } catch { return null; } })
      .find((payload) => payload && payload.id === ids.reject);
    assert.ok(noteAudit, 'decision_note audit row exists for the rejected approval');
    assert.equal(noteAudit.reason, REJECT_REASON, 'audit stores the exact reason');
    assert.equal(noteAudit.decision, 'rejected');
    const rejectEvent = runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'approval.rejected' ORDER BY rowid DESC").all()
      .map((row) => { try { return JSON.parse(row.payload_json); } catch { return null; } })
      .some((payload) => payload && payload.id === ids.reject);
    assert.equal(rejectEvent, true, 'approval.rejected audit row exists');
    const rejectCounts = countsFromApi(rowsAfterReject);
    const listAfterReject = await readListState();
    assert.equal(listAfterReject.kpis.rejected, rejectCounts.rejected); assert.equal(listAfterReject.kpis.pending, rejectCounts.pending);
    assert.equal(listAfterReject.kpis.actionable, rejectCounts.actionable);
    assert.equal(listAfterReject.rowStatuses[ids.reject], 'rejected');
    await resetScroll();
    await shot('08-desktop-light-after-reject.png');
    record('rejectReasonFlow', {
      reason: REJECT_REASON, confirmationShowedReason: true, apiStatus: rejectedRow.status,
      decidedByOwner: true, auditDecisionNote: true, auditApprovalRejected: true,
      notice: noticeAfterReject, counts: rejectCounts,
    });

    // ---- 10. canDecide gating + expired row (no decision offered) ----------
    const gatedRowBefore = await page.locator(`[data-approval-row="${ids.nondecidable}"]`).getAttribute('data-approval-status');
    assert.equal(gatedRowBefore, 'pending');
    await page.locator(`#v3-approval-open-${ids.nondecidable}`).click();
    await page.waitForSelector(`[data-approval-detail="${ids.nondecidable}"]`, { timeout: 10000 });
    detail = await readDetail(ids.nondecidable);
    assert.equal(detail.status, 'pending');
    assert.equal(detail.decideButtons.length, 0, 'non-decidable row exposes no decide button');
    assert.match(detail.nondecidable, /No decision is offered: only the schedule owner may decide this run-now approval/);
    await shot('09-desktop-light-nondecidable-detail.png');
    // The backend re-checks the same capability: a direct decide attempt is refused.
    const gatedAttempt = await nodeApi(`/api/v1/approvals/${encodeURIComponent(ids.nondecidable)}/decide`, 'POST', { decision: 'approved' });
    assert.equal(gatedAttempt.status, 403, `gated decide: ${JSON.stringify(gatedAttempt.body)}`);
    assert.equal(gatedAttempt.body.code, 'approval/owner-only');
    const stillPending = (await listApprovals()).find((row) => row.id === ids.nondecidable);
    assert.equal(stillPending.status, 'pending', 'refused decision leaves the row pending');
    await page.keyboard.press('Escape');
    await modalClosed();
    assert.equal(await page.evaluate(() => document.activeElement?.id || ''), `v3-approval-open-${ids.nondecidable}`);

    await page.locator(`#v3-approval-open-${ids.expired}`).click();
    await page.waitForSelector(`[data-approval-detail="${ids.expired}"]`, { timeout: 10000 });
    detail = await readDetail(ids.expired);
    assert.equal(detail.status, 'expired');
    assert.equal(detail.decideButtons.length, 0, 'expired row exposes no decide button');
    assert.match(detail.nondecidable, /^Expired — no decision is offered\./);
    await shot('10-desktop-light-expired-detail.png');
    await page.keyboard.press('Escape');
    await modalClosed();
    record('gating', {
      canDecideFalse: { rowStatus: 'pending', why: 'only the schedule owner may decide this run-now approval', decideButtons: 0, apiRefusalStatus: gatedAttempt.status, apiRefusalCode: gatedAttempt.body.code, rowStillPending: true },
      expired: { rowStatus: 'expired', decideButtons: 0, message: 'Expired — no decision is offered.' },
    });

    // ---- 11. polling: ticks while visible, stops hidden, resumes, stops on leaving the view ---
    await settleNetwork(page);
    let approvalsLog = await approvalsGetLog();
    const pollStartCount = approvalsLog.length;
    const pollStartAt = Date.now();
    await page.waitForFunction((n) => window.__s02FetchLog.filter((entry) => entry.path === '/api/v1/approvals' && entry.method === 'GET').length >= n + 1, pollStartCount, { timeout: 25000 });
    await settleNetwork(page);
    let pollLog = await approvalsGetLog();
    const pollCount = pollLog.length;
    assert.ok(pollCount >= pollStartCount + 1, 'a background 15s poll was observed while visible');
    const lastTwo = pollLog.slice(-2);
    const pollIntervalMs = lastTwo.length === 2 ? lastTwo[1].at - lastTwo[0].at : null;
    const pollWaitMs = Date.now() - pollStartAt;
    // simulate real document.hidden (headless Chromium keeps all pages visible)
    const visOverride = await page.evaluate(() => {
      try {
        window.__s02Hidden = false;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__s02Hidden === true });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window.__s02Hidden === true ? 'hidden' : 'visible') });
        window.__s02Hidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
        return { ok: true, hidden: document.hidden, visibilityState: document.visibilityState };
      } catch (error) { return { ok: false, error: String((error && error.message) || error) }; }
    });
    assert.equal(visOverride.ok, true, `visibility override: ${visOverride.error || ''}`);
    assert.equal(visOverride.hidden, true); assert.equal(visOverride.visibilityState, 'hidden');
    await sleep(300);
    const hiddenStartCount = (await approvalsGetLog()).length;
    await sleep(16000);
    const hiddenEndCount = (await approvalsGetLog()).length;
    assert.equal(hiddenEndCount, hiddenStartCount, 'no approvals poll while document.hidden is true');

    // visible again: the real visibilitychange handler re-reads once and reschedules.
    await page.evaluate(() => { window.__s02Hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction((n) => window.__s02FetchLog.filter((entry) => entry.path === '/api/v1/approvals' && entry.method === 'GET').length >= n + 1, hiddenEndCount, { timeout: 10000 });
    await settleNetwork(page);
    const resumeCount = (await approvalsGetLog()).length;
    assert.ok(resumeCount >= hiddenEndCount + 1, 'visibility resume re-read the list');

    // immediately leave the view; the timer must be cleared and stay cleared.
    await page.locator('[data-v3-approvals-view="1"] [data-view="actions"]').first().click();
    await page.waitForFunction(() => /Action Required/.test(document.querySelector('#v3-view h2')?.textContent || ''), null, { timeout: 15000 });
    await settleNetwork(page);
    const leftCount = (await approvalsGetLog()).length;
    await sleep(16000);
    const leftEndCount = (await approvalsGetLog()).length;
    assert.equal(leftEndCount, leftCount, 'no approvals poll after leaving the Approvals view');
    record('polling', {
      pollObserved: true, pollIntervalMs, pollWaitMs,
      visibility: { simulated: true, reason: 'headless Chromium kept every page visible; document.hidden/visibilityState overridden and visibilitychange dispatched' },
      hidden: { waitedMs: 16000, fetchesDuringHidden: hiddenEndCount - hiddenStartCount },
      resumedOnVisible: { fetches: resumeCount - hiddenEndCount },
      leftView: { waitedMs: 16000, fetchesAfterLeaving: leftEndCount - leftCount },
      fetchCounts: { pollStartCount, pollCount, hiddenStartCount, hiddenEndCount, resumeCount, leftCount, leftEndCount },
    });

    // ---- 12. Action Required integration: review link -> Approvals detail ---
    const actionsView = await page.evaluate(() => ({
      heading: (document.querySelector('#v3-view h2')?.textContent || '').trim(),
      inboxLink: Boolean(document.querySelector('#v3-view .view-title-row [data-view="approvals"]')),
      reviewRefs: [...document.querySelectorAll('[data-approval-review]')].map((el) => el.getAttribute('data-approval-review')),
      bareResolveOnApproval: [...document.querySelectorAll('.action-item')].filter((item) => item.querySelector('[data-approval-review]')).some((item) => item.querySelector('[data-resolve-action]')),
    }));
    assert.equal(actionsView.heading, 'Action Required');
    assert.equal(actionsView.inboxLink, true, 'Action Required header links to the Approval inbox');
    assert.ok(actionsView.reviewRefs.length >= 1, 'Action Required lists at least one approval source with a Review in Approvals control');
    assert.equal(actionsView.bareResolveOnApproval, false, 'approval-source rows do not expose a bare decide button');
    const latestInboxRequest = await page.evaluate(() => [...window.__s02FetchLog].reverse().find((entry) => entry.path === '/api/v1/inbox' && entry.method === 'GET'));
    const inboxTruth = await nodeApi(`/api/v1/inbox${latestInboxRequest?.search || ''}`);
    assert.equal(inboxTruth.status, 200);
    const inboxApprovalRefs = (inboxTruth.body.items || []).filter((item) => item.source === 'approval').map((item) => item.refId);
    assertSameMembers(actionsView.reviewRefs, inboxApprovalRefs, 'Action Required shows exactly the approval-source items returned by the real inbox');
    await resetScroll();
    await shot('11-desktop-light-action-required.png');

    const reviewRef = actionsView.reviewRefs[0];
    await page.locator(`[data-approval-review="${reviewRef}"]`).click();
    await page.waitForSelector(`[data-approval-detail="${reviewRef}"]`, { timeout: 15000 });
    assert.equal(new URL(page.url()).searchParams.get('view'), 'approvals', 'Review in Approvals routed to view=approvals');
    assert.equal(await page.locator('[data-v3-approvals-view="1"]').count() > 0, true);
    await page.keyboard.press('Escape');
    await modalClosed();
    // back to Action Required then the inbox button
    await page.locator('[data-v3-approvals-view="1"] [data-view="actions"]').first().click();
    await page.waitForFunction(() => /Action Required/.test(document.querySelector('#v3-view h2')?.textContent || ''), null, { timeout: 15000 });
    await page.locator('#v3-view .view-title-row [data-view="approvals"]').first().click();
    await page.waitForSelector('[data-approvals-list="1"]', { timeout: 15000 });
    await settleNetwork(page);
    assert.equal(new URL(page.url()).searchParams.get('view'), 'approvals', 'Approval inbox button routed to view=approvals');
    const backRows = await domRowIds();
    assertSameMembers(backRows, (await listApprovals()).map((row) => row.id), 'returning to the view shows the live 10-row list');
    record('actionRequiredIntegration', {
      actionRequiredHeading: actionsView.heading, inboxLink: actionsView.inboxLink,
      approvalSourceCount: actionsView.reviewRefs.length, reviewOpenedDetailIdMatch: true,
      reviewRoutedToApprovals: true, inboxButtonRoutedToApprovals: true, bareResolveOnApproval: false,
    });

    // ---- 13. 390px mobile viewport: no horizontal overflow, usable detail ---
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    await resetScroll();
    const mobile = await page.evaluate(() => {
      const doc = document.documentElement;
      const view = document.querySelector('[data-v3-approvals-view="1"]');
      const cards = [...document.querySelectorAll('[data-approval-row]')];
      const buttons = [...document.querySelectorAll('.v3-ap-actions .btn')];
      const toolbar = document.querySelector('.v3-ap-toolbar');
      const heading = document.querySelector('#v3-approvals-title');
      const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      return {
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        docScrollWidth: doc.scrollWidth, docClientWidth: doc.clientWidth,
        bodyScrollWidth: document.body.scrollWidth, bodyClientWidth: document.body.clientWidth,
        viewScrollWidth: view?.scrollWidth || 0, viewClientWidth: view?.clientWidth || 0,
        toolbarColumns: toolbar ? getComputedStyle(toolbar).gridTemplateColumns.split(' ').filter(Boolean).length : 0,
        toolbarRect: toolbar ? rect(toolbar) : null,
        headingRect: heading ? rect(heading) : null,
        maxCardRight: cards.length ? Math.max(...cards.map((el) => el.getBoundingClientRect().right)) : 0,
        minCardLeft: cards.length ? Math.min(...cards.map((el) => el.getBoundingClientRect().left)) : 0,
        minActionButtonHeight: buttons.length ? Math.min(...buttons.map((el) => el.getBoundingClientRect().height)) : 0,
        actionButtonCount: buttons.length,
        cardsCount: cards.length,
        toolbarOverflow: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : 0,
      };
    });
    assert.equal(mobile.innerWidth, 390);
    assert.ok(mobile.docScrollWidth - mobile.docClientWidth <= 1, `no document horizontal overflow at 390px (${mobile.docScrollWidth} vs ${mobile.docClientWidth})`);
    assert.ok(mobile.bodyScrollWidth - mobile.bodyClientWidth <= 1, `no body horizontal overflow at 390px (${mobile.bodyScrollWidth} vs ${mobile.bodyClientWidth})`);
    assert.ok(mobile.viewScrollWidth - mobile.viewClientWidth <= 1, 'no overflow inside the approvals view');
    assert.ok(mobile.maxCardRight <= mobile.innerWidth + 1, `cards stay in the viewport (max right ${mobile.maxCardRight})`);
    assert.ok(mobile.minCardLeft >= -1, 'cards do not start left of the viewport');
    assert.equal(mobile.toolbarColumns, 1, 'toolbar stacks to one column at 390px');
    assert.ok(mobile.toolbarOverflow <= 1, 'toolbar has no horizontal overflow');
    assert.ok(mobile.minActionButtonHeight >= 36, `action buttons are at least 36px tall at 390px (min ${mobile.minActionButtonHeight})`);
    await shot('12-mobile-390-approvals-list.png');

    await page.locator(`#v3-approval-open-${ids.pendingOtherWorkspace}`).click();
    await page.waitForSelector(`[data-approval-detail="${ids.pendingOtherWorkspace}"]`, { timeout: 10000 });
    const mobileDetail = await page.evaluate(() => {
      const doc = document.documentElement;
      const box = document.querySelector('#v3-modal-box');
      const r = box.getBoundingClientRect();
      const buttons = [...document.querySelectorAll('.v3-ap-detail .v3-ap-decision .btn')];
      const close = document.querySelector('#v3-approval-detail-close');
      const cr = close.getBoundingClientRect();
      return {
        docScrollWidth: doc.scrollWidth, docClientWidth: doc.clientWidth,
        boxLeft: r.left, boxRight: r.right, boxWidth: r.width, boxTop: r.top,
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        decideButtonCount: buttons.length,
        minDecideButtonHeight: buttons.length ? Math.min(...buttons.map((el) => el.getBoundingClientRect().height)) : 0,
        closeHeight: cr.height, closeRight: cr.right,
        modalHidden: document.querySelector('#v3-modal').hidden,
      };
    });
    assert.equal(mobileDetail.modalHidden, false);
    assert.ok(mobileDetail.docScrollWidth - mobileDetail.docClientWidth <= 1, 'detail modal does not cause horizontal overflow at 390px');
    assert.ok(mobileDetail.boxLeft >= 0 && mobileDetail.boxRight <= mobileDetail.innerWidth + 1, 'modal box fits inside the 390px viewport');
    assert.equal(mobileDetail.decideButtonCount, 2, 'pending decidable detail offers both decisions at 390px');
    assert.ok(mobileDetail.minDecideButtonHeight >= 36, `decide buttons are at least 36px tall (min ${mobileDetail.minDecideButtonHeight})`);
    assert.ok(mobileDetail.closeHeight >= 36, 'close button is at least 36px tall');
    assert.ok(mobileDetail.closeRight <= mobileDetail.innerWidth + 1, 'close button stays in viewport');
    await shot('13-mobile-390-detail.png');
    await page.locator('#v3-modal [data-approval-decide="approved"]').click();
    await page.waitForSelector(`[data-approval-confirm-id="${ids.pendingOtherWorkspace}"]`, { timeout: 10000 });
    const mobileConfirm = await page.evaluate(() => {
      const box = document.querySelector('#v3-modal-box').getBoundingClientRect();
      const submit = document.querySelector('#v3-approval-confirm-submit').getBoundingClientRect();
      return {
        docScrollWidth: document.documentElement.scrollWidth, docClientWidth: document.documentElement.clientWidth,
        boxLeft: box.left, boxRight: box.right, submitRight: submit.right, submitHeight: submit.height, innerWidth: window.innerWidth,
      };
    });
    assert.ok(mobileConfirm.docScrollWidth - mobileConfirm.docClientWidth <= 1, 'confirm modal has no horizontal overflow at 390px');
    assert.ok(mobileConfirm.boxLeft >= 0 && mobileConfirm.boxRight <= mobileConfirm.innerWidth + 1, 'confirm fits inside viewport');
    assert.ok(mobileConfirm.submitRight <= mobileConfirm.innerWidth + 1 && mobileConfirm.submitHeight >= 36, 'confirm submit is reachable and >=36px');
    await shot('14-mobile-390-confirm.png');
    await page.locator(`[data-approval-back="${ids.pendingOtherWorkspace}"]`).click();
    await page.waitForSelector(`[data-approval-detail="${ids.pendingOtherWorkspace}"]`, { timeout: 10000 });
    await page.locator('#v3-approval-detail-close').click();
    await modalClosed();
    const stillPendingAfterMobile = (await listApprovals()).find((row) => row.id === ids.pendingOtherWorkspace);
    assert.equal(stillPendingAfterMobile.status, 'pending', 'backing out of confirm at mobile changed nothing');
    record('mobile390', {
      viewport: '390×844',
      overflow: { doc: mobile.docScrollWidth - mobile.docClientWidth, body: mobile.bodyScrollWidth - mobile.bodyClientWidth, view: mobile.viewScrollWidth - mobile.viewClientWidth },
      toolbarColumns: mobile.toolbarColumns, maxCardRight: mobile.maxCardRight,
      minActionButtonHeight: mobile.minActionButtonHeight,
      detail: mobileDetail, confirm: mobileConfirm, backedOutWithoutDecision: true,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(200);

    // ---- 14. light/dark theme tokens --------------------------------------
    const themeSnapshot = () => page.evaluate(() => {
      const doc = document.documentElement;
      const style = getComputedStyle(doc);
      const bodyStyle = getComputedStyle(document.body);
      const card = document.querySelector('[data-approval-row]');
      const cardStyle = card ? getComputedStyle(card) : null;
      return {
        theme: doc.dataset.theme || '',
        bodyBg: bodyStyle.backgroundColor, bodyColor: bodyStyle.color,
        cardBg: cardStyle?.backgroundColor || '', cardColor: cardStyle?.color || '',
        vars: Object.fromEntries(['--surface', '--surface-2', '--line', '--muted', '--red'].map((name) => [name, style.getPropertyValue(name).trim()])),
      };
    });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await sleep(100);
    const lightTheme = await themeSnapshot();
    assert.equal(lightTheme.theme, 'light');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(150);
    const darkTheme = await themeSnapshot();
    assert.equal(darkTheme.theme, 'dark');
    assert.notEqual(lightTheme.bodyBg, darkTheme.bodyBg, 'body background token changes between light and dark');
    assert.notEqual(lightTheme.cardBg, darkTheme.cardBg, 'approval card background token changes between light and dark');
    assert.notEqual(lightTheme.bodyColor, darkTheme.bodyColor, 'body text token changes between light and dark');
    assert.ok(Object.values(darkTheme.vars).some((value) => value.length > 0), 'token variables resolve in dark');
    await resetScroll();
    await shot('15-desktop-dark-approvals-list.png');
    await page.locator(`#v3-approval-open-${ids.approve}`).click();
    await page.waitForSelector(`[data-approval-detail="${ids.approve}"]`, { timeout: 10000 });
    const darkDetail = await readDetail(ids.approve);
    assert.equal(darkDetail.status, 'approved');
    assert.equal(darkDetail.decideButtons.length, 0, 'decided row offers no decision buttons');
    assert.match(darkDetail.nondecidable, /This approval is approved/);
    await shot('16-desktop-dark-detail-approved.png');
    await page.keyboard.press('Escape');
    await modalClosed();
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await sleep(100);
    record('themeTokens', {
      light: { bodyBg: lightTheme.bodyBg, bodyColor: lightTheme.bodyColor, cardBg: lightTheme.cardBg },
      dark: { bodyBg: darkTheme.bodyBg, bodyColor: darkTheme.bodyColor, cardBg: darkTheme.cardBg },
      varsDiffer: ['--surface', '--surface-2', '--line', '--muted'].filter((name) => lightTheme.vars[name] !== darkTheme.vars[name]),
      darkDetailOpened: true,
    });

    // ---- 15. final audit: errors, external network, state ------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    assert.deepEqual(evidence.externalRequests, [], 'the browser made no non-loopback request (blocked route audit)');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line));
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer)}`);
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const unexpectedConsole = evidence.consoleErrors.filter((text) => text !== baselineConsole);
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
    assert.equal(evidence.consoleErrors.length, baselineUpdates.length, 'only the baseline updates-status 503 console errors occurred');
    const finalRows = await listApprovals();
    const finalCounts = countsFromApi(finalRows);
    assert.equal(finalRows.length, 10);
    assert.equal(finalRows.filter((row) => row.status === 'pending').length, finalCounts.pending);
    evidence.finalState = { total: finalRows.length, counts: finalCounts, statuses: Object.fromEntries(finalRows.map((row) => [row.id, effectiveStatus(row)])) };
    record('finalAudit', { baselineUpdatesStatus503: baselineUpdates.length, unexpectedServerErrors: 0, unexpectedConsoleErrors: 0, pageErrors: 0, requestFailures: 0, externalRequestsBlocked: 0, finalCounts });

    evidence.ok = true;
  } catch (error) {
    evidence.failure = { message: String((error && error.message) || error), name: error?.name || 'Error' };
    throw error;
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
