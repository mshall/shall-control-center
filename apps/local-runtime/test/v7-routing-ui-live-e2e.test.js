// V7 Routing & Auto Team — opt-in live Chromium E2E against an isolated temp
// runtime, its REAL owner-only /api/v1/v7/routing and /api/v1/v7/team routes
// and the gated loopback test identity provider.
//
// Default runs skip this file. Run it explicitly:
//
//   SHALL_V7_ROUTING_UI_E2E=1 \
//   SHALL_V7_ROUTING_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_ROUTING_UI_E2E_EVIDENCE=reports/evidence/v7-routing-ui-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-routing-ui-live-e2e.test.js
//
// The proof uses the real /v3 shell, signed-in owner auth, temp in-memory
// SQLite, a fresh temp data dir and a dynamic loopback port. Inventory,
// decisions (strict / quota / local-only), Auto Team workspace, agents,
// plan create / cycle rejection / assign / activate, ownership grant /
// transfer / revoke, a server-redacted handoff and review findings all run
// through the real routes — first seeded through the API, then driven by the
// Settings UI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V7_ROUTING_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_ROUTING_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_ROUTING_UI_E2E_EVIDENCE || '';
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
  ? 'opt-in live V7 Routing & Auto Team E2E: set SHALL_V7_ROUTING_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w238routing.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w238-routing-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Routing Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w238-routing-owner', email: 'w238-routing-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w238-owner.png',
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
      verifiedAt: new Date().toISOString(), method: 'w238-routing-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w238-routing-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w238-routing-live-verified-identity' },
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

test('V7 Routing & Auto Team live E2E — real Chromium + temp runtime + loopback IdP + real w234 routes', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    kind: 'v7-routing-ui-live-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp in-memory SQLite + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    checks: {}, screenshots: [], dialogs: [],
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 + mobile 390×844 viewport emulation only; no physical phone, native WKWebView or screen-reader pass is claimed.',
      'Temp in-memory SQLite + a fresh temp data dir + loopback test IdP; inventory entries, plans, agents, ownership and reviews are synthetic owner-supplied observations/records. No real provider, paid call, credential or dispatch happens.',
      'Decisions are read-only advisories. Auto Team assignment/activation/ownership/handoff/review are planning records only: no prompt, schedule, provider call, spend or delegation is created.',
      'The reviewer independence check uses owner-supplied planning-agent metadata (not a cryptographic identity).',
      'Only Chromium desktop 1440×900 and mobile 390×844 viewport emulation are covered; no pixel-diff baseline is asserted.',
      'Intentional negative paths: one 400 dependency/cycle plan create and one 409 stale-revision inventory save are driven through the UI and expected in the server/console error audit. The pre-existing Settings updates refresh GET /api/v1/updates/status 503 baseline is counted and excluded.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = ''; let ws = '';
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-routing-ui-live-'));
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
    process.env.SHALL_OWNER_EMAIL = 'w238-routing-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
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
      await sleep(120);
    };

    // ------------------------------------------------------------------
    // 1. Sign in through the real auth landing → gated loopback IdP.
    // ------------------------------------------------------------------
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
    assert.equal(authStatus.body.configured, true);
    assert.equal(authStatus.body.signedIn, true);
    evidence.checks.signIn = { signedIn: true, workspaceIdFromRoute: ws, testMode: Boolean(authStatus.body.testMode) };

    // ------------------------------------------------------------------
    // 2. Seed the real routing inventory (owner-supplied observations).
    // ------------------------------------------------------------------
    const nowIso = new Date().toISOString();
    const flags = (over = {}) => ({ installed: true, running: true, authenticated: true, compatible: true, healthy: true, offline: false, rate_limited: false, exhausted: false, unknown: false, ...over });
    const localEntry = {
      id: 'local-live', provider: 'ollama', model: 'qwen2.5-coder-live', version: '1.0', digest: 'a'.repeat(64),
      locality: 'local', billingRoute: 'local', capabilities: ['code', 'tools'], tools: ['read', 'search'],
      contextLimit: 32768, memoryFootprintMb: 4096,
      entitlement: { status: 'entitled', basis: 'owner-observed local' }, lastCheckAt: nowIso,
      status: flags(), metrics: { quality: 80, successRate: 0.9, availability: 0.95, latencyMs: 400, marginalCostPer1KMinor: 0, samples: 12 },
    };
    const remoteEntry = {
      id: 'remote-a', provider: 'deepseek', model: 'deepseek-chat', version: 'v3', digest: 'b'.repeat(64),
      locality: 'remote', billingRoute: 'api', capabilities: ['code'], tools: ['read'],
      contextLimit: 65536, memoryFootprintMb: 8192,
      entitlement: { status: 'entitled', basis: 'owner-observed paid plan' }, lastCheckAt: nowIso,
      status: flags(), metrics: { quality: 92, successRate: 0.96, availability: 0.99, latencyMs: 900, marginalCostPer1KMinor: 25, samples: 20 },
    };
    const unknownRemote = {
      id: 'remote-b', provider: 'deepseek', model: 'deepseek-reasoner', version: 'v3', digest: 'c'.repeat(64),
      locality: 'remote', billingRoute: 'subscription', capabilities: ['code'], tools: ['read'],
      contextLimit: 65536, memoryFootprintMb: 8192,
      entitlement: { status: 'unknown' }, lastCheckAt: nowIso,
      status: flags(), metrics: { quality: 90, successRate: 0.94, availability: 0.97, latencyMs: 700, marginalCostPer1KMinor: 10, samples: 8 },
    };
    let routingStatus = await apiFetch(page, '/api/v1/v7/routing/status');
    assert.equal(routingStatus.status, 200, JSON.stringify(routingStatus.body));
    let revision = routingStatus.body.revision;
    assert.equal(routingStatus.body.inventoryCount, 0, 'boot routing state starts with an empty inventory');
    for (const entry of [localEntry, remoteEntry, unknownRemote]) {
      const put = await apiFetch(page, `/api/v1/v7/routing/inventory/${entry.id}`, 'PUT', { expectedRevision: revision, entry });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      assert.equal(put.body.created, true);
      revision = put.body.revision;
    }
    const invTruth = await apiFetch(page, '/api/v1/v7/routing/inventory');
    assert.equal(invTruth.status, 200);
    assert.equal(invTruth.body.inventory.entries.length, 3);
    const unknownTruth = invTruth.body.inventory.entries.find((e) => e.id === 'remote-b');
    assert.equal(unknownTruth.entitlement.status, 'unknown', 'entitlement is the stored observation, not inferred');
    evidence.checks.seedRouting = {
      workspaceId: ws, revision, inventoryCount: invTruth.body.inventory.entries.length,
      ids: invTruth.body.inventory.entries.map((e) => e.id),
      unknownEntitlementStatus: unknownTruth.entitlement.status,
    };

    // ------------------------------------------------------------------
    // 3. Open Settings; the additive Routing & Auto Team card is real.
    // ------------------------------------------------------------------
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-routing', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-v7rt-entry="local-live"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);

    const navState = await page.evaluate(() => ({
      legacy: document.querySelectorAll('[data-settings-nav]').length,
      v7Controls: document.querySelectorAll('[data-v7-settings-nav="v7-controls"]').length,
      v7Data: document.querySelectorAll('[data-v7-data-nav="v7-data"]').length,
      v7Mission: document.querySelectorAll('[data-v7-mission-nav="v7-mission"]').length,
      schedules: document.querySelectorAll('[data-schedules-nav="schedules"]').length,
      remote: document.querySelectorAll('[data-remote-nav="remote-control"]').length,
      routing: document.querySelectorAll('[data-v7-routing-nav="v7-routing"]').length,
      routingGroup: document.querySelectorAll('[data-v7-routing-nav-group="v7-routing"]').length,
      canonicalCards: document.querySelectorAll('[data-settings-section]').length,
      routingCard: Boolean(document.querySelector('[data-settings-card="v7-routing"]')),
      ownerNote: document.querySelector('[data-v7rt-owner-note="1"]')?.textContent || '',
    }));
    assert.equal(navState.legacy, 20, 'w202 20-entry sidebar intact');
    assert.equal(navState.v7Controls, 1, 'w220 Controls entry intact');
    assert.equal(navState.v7Data, 1, 'w224 Data entry intact');
    assert.equal(navState.v7Mission, 1, 'w227 Mission entry intact');
    assert.equal(navState.schedules, 1, 'Schedules entry intact');
    assert.equal(navState.remote, 1, 'Remote Control entry intact');
    assert.equal(navState.routing, 1, 'one additive Routing & Auto Team nav entry');
    assert.equal(navState.routingGroup, 1, 'own sidebar group');
    assert.equal(navState.canonicalCards, 15, '15 canonical cards intact');
    assert.equal(navState.routingCard, true);
    assert.match(navState.ownerNote, /Owner-only/);

    await page.locator('#v3-settings-search').fill('v7 routing');
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-settings-card="v7-routing"]');
      const other = document.querySelector('[data-settings-card="v7-mission"]');
      const nav = document.querySelector('[data-v7-routing-nav="v7-routing"]');
      return card && !card.hasAttribute('hidden') && other?.hasAttribute('hidden') && nav && !nav.hasAttribute('hidden');
    }, null, { timeout: 10000 });
    const searchState = await page.evaluate(() => ({
      cardVisible: document.querySelector('[data-settings-card="v7-routing"]')?.hasAttribute('hidden') === false,
      navVisible: document.querySelector('[data-v7-routing-nav="v7-routing"]')?.hasAttribute('hidden') === false,
      status: document.querySelector('#v3-settings-search-status')?.textContent?.trim() || '',
      navStatus: document.querySelector('#v3-settings-nav-status')?.textContent?.trim() || '',
      searchFocused: document.activeElement?.id === 'v3-settings-search',
    }));
    assert.match(searchState.status, /1 matching settings panel/);
    assert.match(searchState.navStatus, /1 of 21 matching/);
    assert.equal(searchState.searchFocused, true, 'search field keeps focus');
    await page.locator('#v3-settings-search-clear').click();
    await page.waitForFunction(() => document.querySelector('[data-settings-card="v7-routing"]')?.hasAttribute('hidden') === false && document.querySelectorAll('[data-settings-nav]:not([hidden])').length === 20, null, { timeout: 10000 });
    await page.locator('[data-v7-routing-nav="v7-routing"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-routing', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-routing-nav="v7-routing"]').getAttribute('aria-current'), 'true');
    evidence.checks.searchAndNav = { ...navState, search: searchState, navClickFocusedRouting: true };

    const renderedInventory = await page.evaluate(() => {
      const entry = (id) => document.querySelector('[data-v7rt-entry="' + id + '"]');
      const card = document.querySelector('#v3-settings-v7-routing');
      return {
        entryCount: document.querySelectorAll('[data-v7rt-entry]').length,
        localEntitlement: entry('local-live')?.getAttribute('data-v7rt-entry-entitlement') || '',
        unknownEntitlement: entry('remote-b')?.getAttribute('data-v7rt-entry-entitlement') || '',
        unknownText: entry('remote-b')?.textContent || '',
        localStatuses: entry('local-live')?.querySelector('[data-v7rt-entry-statuses="1"]')?.textContent?.trim() || '',
        noteText: card?.querySelector('[data-v7rt-entitlement-note="1"]')?.textContent?.trim() || '',
        routingRevision: card?.querySelector('[data-v7rt-routing-revision="1"]')?.textContent?.trim() || '',
        inventoryCount: card?.querySelector('[data-v7rt-inventory-count="1"]')?.textContent?.trim() || '',
        teamRevision: card?.querySelector('[data-v7rt-team-revision="1"]')?.textContent?.trim() || '',
      };
    });
    assert.equal(renderedInventory.entryCount, 3);
    assert.equal(renderedInventory.localEntitlement, 'entitled');
    assert.equal(renderedInventory.unknownEntitlement, 'unknown');
    assert.match(renderedInventory.unknownText, /unknown/);
    assert.match(renderedInventory.noteText, /unknown is never shown as entitled/i);
    assert.match(renderedInventory.localStatuses, /installed/);
    assert.match(renderedInventory.localStatuses, /healthy/);
    assert.equal(renderedInventory.routingRevision, '4');
    assert.equal(renderedInventory.inventoryCount, '3');
    evidence.checks.renderedInventory = renderedInventory;
    await scrollToTopOf('#v3-settings-v7-routing');
    await shot('v7-routing-ui-desktop-top.png');

    // ------------------------------------------------------------------
    // 4. Decision tester through the real UI: auto, strict, quota, local-only.
    // ------------------------------------------------------------------
    const decideUi = async ({ mode, sensitivity, modelId, provider, localOnly }) => {
      if (mode) await page.selectOption('[data-v7rt-field="decide.mode"]', mode);
      if (sensitivity !== undefined) await page.selectOption('[data-v7rt-field="decide.sensitivity"]', sensitivity);
      if (modelId !== undefined) await page.fill('[data-v7rt-field="decide.modelId"]', modelId);
      if (provider !== undefined) await page.fill('[data-v7rt-field="decide.provider"]', provider);
      if (localOnly !== undefined) {
        const box = page.locator('[data-v7rt-field="decide.localOnly"]');
        if ((await box.isChecked()) !== localOnly) await box.click();
      }
      await page.locator('[data-v7rt-action="decide"]').click();
      await page.waitForFunction(() => Boolean(document.querySelector('[data-v7rt-decision-result="1"]')), null, { timeout: 20000 });
      return page.evaluate(() => {
        const result = document.querySelector('[data-v7rt-decision-result="1"]');
        return {
          outcome: result?.querySelector('[data-v7rt-decision-outcome]')?.getAttribute('data-v7rt-decision-outcome') || '',
          selected: result?.querySelector('[data-v7rt-selected]')?.getAttribute('data-v7rt-selected') || '',
          reason: result?.querySelector('[data-v7rt-decision-reason="1"]')?.textContent?.trim() || '',
          text: result?.textContent || '',
          rejectedCodes: [...(result?.querySelectorAll('[data-v7rt-rejected-code]') || [])].map((el) => el.getAttribute('data-v7rt-rejected-code')),
          blockerCodes: [...(result?.querySelectorAll('[data-v7rt-blocker-code]') || [])].map((el) => el.getAttribute('data-v7rt-blocker-code')),
          optionCodes: [...(result?.querySelectorAll('[data-v7rt-option-code]') || [])].map((el) => el.getAttribute('data-v7rt-option-code')),
          strict: Boolean(result?.querySelector('[data-v7rt-strict="1"]')),
        };
      });
    };

    // 4a. Auto (balanced default), internal sensitivity → local-live wins on score.
    let decision = await decideUi({ mode: 'auto', sensitivity: 'internal', modelId: '', provider: '', localOnly: false });
    assert.equal(decision.outcome, 'selected');
    assert.equal(decision.selected, 'local-live', 'auto selects the eligible local candidate under balanced preference');
    assert.ok(decision.rejectedCodes.includes('entitlement_unverified'), 'unknown-entitlement remote candidate rejected, never selected');
    evidence.checks.decisionAuto = decision;
    await scrollToTopOf('[data-v7rt-decision-result="1"]');
    await shot('v7-routing-ui-desktop-decision.png');

    // 4b. Strict explicit model → the exact model is selected, no substitution.
    decision = await decideUi({ mode: 'strict', sensitivity: 'internal', modelId: 'remote-a', provider: 'deepseek' });
    assert.equal(decision.outcome, 'selected');
    assert.equal(decision.selected, 'remote-a');
    assert.equal(decision.strict, true);
    evidence.checks.decisionStrict = decision;

    // 4c. Record a REAL quota exhaustion outcome for remote-a, refresh, strict again → wait, no substitute.
    routingStatus = await apiFetch(page, '/api/v1/v7/routing/status');
    const quotaOutcome = await apiFetch(page, '/api/v1/v7/routing/outcomes', 'POST', {
      expectedRevision: routingStatus.body.revision,
      event: { candidateId: 'remote-a', provider: 'deepseek', outcome: 'failure', kind: 'quota_exhausted', retryAfterMs: 3600000, at: new Date().toISOString(), message: 'live E2E quota observation' },
    });
    assert.equal(quotaOutcome.status, 200, JSON.stringify(quotaOutcome.body));
    const quotaStatus = await apiFetch(page, '/api/v1/v7/routing/status');
    assert.ok(quotaStatus.body.runtime.failures['remote-a'], 'runtime quota failure persisted');
    await page.locator('#v3-settings-v7-routing [data-v7rt-action="refresh"]').click();
    await page.waitForFunction((want) => document.querySelector('[data-v7rt-routing-revision="1"]')?.textContent?.trim() === want, String(quotaStatus.body.revision), { timeout: 20000 });
    decision = await decideUi({ mode: 'strict', sensitivity: 'internal', modelId: 'remote-a', provider: 'deepseek' });
    assert.equal(decision.outcome, 'wait', 'strict waits on a quota exhausted explicit model');
    assert.equal(decision.selected, '', 'strict does not substitute another model');
    assert.ok(decision.blockerCodes.includes('quota_exhausted'));
    assert.ok(decision.rejectedCodes.includes('strict_model_fixed'), 'other candidates are reported as strict-fixed');
    assert.ok(decision.optionCodes.includes('switch_to_auto'), 'owner-only switch_to_auto option offered, never applied');
    evidence.checks.decisionQuotaStrict = decision;

    // 4d. Auto after the quota failure → local-live selected and remote-a rejected as quota_exhausted.
    decision = await decideUi({ mode: 'auto', sensitivity: 'internal', modelId: '', provider: '', localOnly: false });
    assert.equal(decision.outcome, 'selected');
    assert.equal(decision.selected, 'local-live');
    assert.ok(decision.rejectedCodes.includes('quota_exhausted'), 'real quota failure rejects remote-a in auto');
    evidence.checks.decisionAutoAfterQuota = decision;

    // 4e. Local-only sensitivity (confidential): remote never selected; after local quota too → wait, never remote.
    decision = await decideUi({ mode: 'auto', sensitivity: 'confidential', modelId: '', provider: '' });
    assert.equal(decision.outcome, 'selected');
    assert.equal(decision.selected, 'local-live', 'confidential sensitivity selects local only');
    assert.ok(decision.rejectedCodes.includes('local_only'), 'remote candidates rejected as local_only');
    evidence.checks.decisionLocalOnly = decision;

    routingStatus = await apiFetch(page, '/api/v1/v7/routing/status');
    const localFailure = await apiFetch(page, '/api/v1/v7/routing/outcomes', 'POST', {
      expectedRevision: routingStatus.body.revision,
      event: { candidateId: 'local-live', provider: 'ollama', outcome: 'failure', kind: 'quota_exhausted', retryAfterMs: 3600000, at: new Date().toISOString(), message: 'live E2E local quota observation' },
    });
    assert.equal(localFailure.status, 200, JSON.stringify(localFailure.body));
    const localFailureStatus = await apiFetch(page, '/api/v1/v7/routing/status');
    await page.locator('#v3-settings-v7-routing [data-v7rt-action="refresh"]').click();
    await page.waitForFunction((want) => document.querySelector('[data-v7rt-routing-revision="1"]')?.textContent?.trim() === want, String(localFailureStatus.body.revision), { timeout: 20000 });
    decision = await decideUi({ mode: 'auto', sensitivity: 'confidential', modelId: '', provider: '' });
    assert.equal(decision.outcome, 'wait', 'local-only waits when the only local candidate is exhausted');
    assert.equal(decision.selected, '', 'local-only never falls back to remote');
    assert.ok(decision.rejectedCodes.includes('local_only'), 'remote blocked as local_only when local waits');
    assert.match(decision.text, /local[- ]only/i, 'local-only reason text present');
    evidence.checks.decisionLocalOnlyWait = decision;

    // ------------------------------------------------------------------
    // 5. Inventory editor: stale expectedRevision 409 → real re-read → retry.
    // ------------------------------------------------------------------
    const staleSeed = { ...localEntry, id: 'local-live-3', model: 'qwen2.5-coder-live-3' };
    const beforeRevision = (await apiFetch(page, '/api/v1/v7/routing/status')).body.revision;
    const staleSeedPut = await apiFetch(page, '/api/v1/v7/routing/inventory/local-live-3', 'PUT', { expectedRevision: beforeRevision, entry: staleSeed });
    assert.equal(staleSeedPut.status, 200, JSON.stringify(staleSeedPut.body));
    const staleRevision = staleSeedPut.body.revision;
    await page.locator('[data-v7rt-action="entry-template"]').click();
    const newEntry = { ...localEntry, id: 'local-live-2', model: 'qwen2.5-coder-live-2' };
    const entryJson = JSON.stringify(newEntry, null, 2);
    await page.fill('[data-v7rt-field="entry.json"]', entryJson);
    await page.locator('[data-v7rt-action="entry-save"]').click();
    await page.waitForSelector('[data-v7rt-action-error="1"]', { timeout: 20000 });
    const conflictText = await page.locator('[data-v7rt-action-error="1"]').textContent();
    assert.match(conflictText, /409/);
    assert.match(conflictText, /v7\/revision-conflict/);
    await page.waitForFunction((want) => document.querySelector('[data-v7rt-routing-revision="1"]')?.textContent?.trim() === want, String(staleRevision), { timeout: 20000 });
    await page.locator('[data-v7rt-action="entry-save"]').click();
    await page.waitForSelector('[data-v7rt-entry="local-live-2"]', { state: 'attached', timeout: 20000 });
    const afterSaveStatus = await apiFetch(page, '/api/v1/v7/routing/status');
    assert.equal(afterSaveStatus.body.inventoryCount, 5, 'stale retry saved the new entry (3 seed + stale seed + retry)');
    assert.equal(afterSaveStatus.body.revision, staleRevision + 1);
    evidence.checks.inventoryEditor = {
      conflictShown: true,
      conflictText: conflictText.trim().slice(0, 240),
      revisionAfterConflict: staleRevision,
      revisionAfterRetry: afterSaveStatus.body.revision,
      inventoryCount: afterSaveStatus.body.inventoryCount,
    };

    // ------------------------------------------------------------------
    // 6. Auto Team: workspace config → agents → plan create + cycle rejection.
    // ------------------------------------------------------------------
    await page.fill('[data-v7rt-field="workspace.workspaceId"]', ws);
    await page.locator('[data-v7rt-action="ws-create"]').click();
    await page.waitForSelector('[data-v7rt-workspace="' + ws + '"]', { state: 'attached', timeout: 20000 });

    await page.locator('[data-v7rt-action="agents-example"]').click();
    const agents = [
      { id: 'agent-researcher', name: 'Researcher', provider: 'deepseek', capabilities: ['research'], roles: ['researcher'], tools: ['read'], available: true, enabled: true },
      { id: 'agent-reviewer', name: 'Reviewer', provider: 'deepseek', capabilities: ['review'], roles: ['reviewer'], tools: ['read'], available: true, enabled: true, independent: true },
    ];
    await page.fill('[data-v7rt-field="agentsEdit.json"]', JSON.stringify(agents, null, 2));
    await page.locator('[data-v7rt-action="agents-save"]').click();
    await page.waitForSelector('[data-v7rt-agent="agent-reviewer"]', { state: 'attached', timeout: 20000 });

    await page.fill('[data-v7rt-field="plan.workspaceId"]', ws);
    await page.fill('[data-v7rt-field="plan.planId"]', 'plan-live');
    await page.fill('[data-v7rt-field="plan.goal"]', 'Ship routing and Auto Team settings');
    await page.locator('[data-v7rt-action="plan-example-tasks"]').click();
    const exampleTasks = JSON.parse(await page.locator('[data-v7rt-field="plan.tasks"]').inputValue());
    await page.locator('[data-v7rt-action="plan-create"]').click();
    await page.waitForSelector('[data-v7rt-plan-detail="plan-live"]', { state: 'attached', timeout: 20000 });
    let planTruth = await apiFetch(page, '/api/v1/v7/team/plans/plan-live');
    assert.equal(planTruth.status, 200, JSON.stringify(planTruth.body));
    assert.equal(planTruth.body.plan.status, 'draft');
    assert.equal(planTruth.body.plan.revision, 1);
    assert.equal(planTruth.body.plan.workspaceId, ws);
    evidence.checks.planCreated = { id: 'plan-live', status: planTruth.body.plan.status, revision: planTruth.body.plan.revision };

    // Cycle rejection through the real UI → server 400 dependency/cycle, no fake plan.
    await page.fill('[data-v7rt-field="plan.planId"]', 'plan-cycle');
    await page.fill('[data-v7rt-field="plan.goal"]', 'Cycle plan should be refused');
    const cycleTasks = JSON.parse(JSON.stringify(exampleTasks));
    const cycleSecond = JSON.parse(JSON.stringify(exampleTasks[0]));
    cycleSecond.id = 't2'; cycleSecond.title = 'Second cycle task';
    cycleTasks[0].dependsOn = ['t2']; cycleSecond.dependsOn = ['t1'];
    cycleTasks.push(cycleSecond);
    await page.fill('[data-v7rt-field="plan.tasks"]', JSON.stringify(cycleTasks));
    await page.locator('[data-v7rt-action="plan-create"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-v7rt-action-error="1"]')?.textContent || '').includes('dependency/cycle'), null, { timeout: 20000 });
    const plansAfterCycle = await apiFetch(page, '/api/v1/v7/team/plans');
    assert.equal(plansAfterCycle.body.plans.some((p) => p.id === 'plan-cycle'), false, 'cycle plan was not created');
    assert.ok(plansAfterCycle.body.plans.some((p) => p.id === 'plan-live'), 'real plan still listed');
    evidence.checks.cycleRejected = { error: (await page.locator('[data-v7rt-action-error="1"]').textContent()).trim().slice(0, 240), planCount: plansAfterCycle.body.plans.length };
    await page.waitForSelector('[data-v7rt-plan-detail="plan-live"]', { state: 'attached', timeout: 20000 });

    // ------------------------------------------------------------------
    // 7. Plan detail: assign → activate → ownership → handoff → revoke.
    // ------------------------------------------------------------------
    await page.locator('[data-v7rt-action="plan-assign"]').click();
    await page.waitForFunction(() => document.querySelector('[data-v7rt-task="t1"]')?.getAttribute('data-v7rt-task-owner') === 'agent-researcher', null, { timeout: 20000 });
    planTruth = await apiFetch(page, '/api/v1/v7/team/plans/plan-live');
    assert.equal(planTruth.body.plan.tasks.find((t) => t.id === 't1').owner, 'agent-researcher', 'capability assignment persisted');

    await page.locator('[data-v7rt-action="plan-activate"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-v7rt-action-notice="1"]')?.textContent || '').includes('activated'), null, { timeout: 20000 });
    planTruth = await apiFetch(page, '/api/v1/v7/team/plans/plan-live');
    assert.equal(planTruth.body.plan.status, 'active');
    evidence.checks.planActivated = { status: planTruth.body.plan.status, revision: planTruth.body.plan.revision };

    await page.fill('[data-v7rt-field="ownership.owner"]', 'worker-live');
    await page.fill('[data-v7rt-field="ownership.resources"]', 'docs/research.md');
    await page.locator('[data-v7rt-action="ownership-grant"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-v7rt-grant="docs/research.md"]')?.textContent || '').includes('worker-live'), null, { timeout: 20000 });
    let ownTruth = await apiFetch(page, '/api/v1/v7/team/plans/plan-live/ownership');
    assert.equal(ownTruth.body.ownership.epoch, 1);
    assert.equal(ownTruth.body.ownership.grants['docs/research.md'].owner, 'worker-live');

    await page.fill('[data-v7rt-field="ownership.from"]', 'worker-live');
    await page.fill('[data-v7rt-field="ownership.to"]', 'worker-2');
    await page.fill('[data-v7rt-field="ownership.resources"]', 'docs/research.md');
    await page.locator('[data-v7rt-action="ownership-transfer"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-v7rt-grant="docs/research.md"]')?.textContent || '').includes('worker-2'), null, { timeout: 20000 });
    ownTruth = await apiFetch(page, '/api/v1/v7/team/plans/plan-live/ownership');
    assert.equal(ownTruth.body.ownership.grants['docs/research.md'].owner, 'worker-2');
    assert.equal(ownTruth.body.ownership.epoch, 2);
    evidence.checks.ownershipTransfer = { epoch: ownTruth.body.ownership.epoch, owner: ownTruth.body.ownership.grants['docs/research.md'].owner };

    const secretValue = 'sk-live-live-live-live-secret-123';
    await page.fill('[data-v7rt-field="handoff.taskId"]', 't1');
    await page.fill('[data-v7rt-field="handoff.from"]', 'worker-2');
    await page.fill('[data-v7rt-field="handoff.to"]', 'worker-3');
    await page.fill('[data-v7rt-field="handoff.baseCommit"]', 'abc123');
    await page.fill('[data-v7rt-field="handoff.changedFiles"]', 'docs/research.md');
    await page.fill('[data-v7rt-field="handoff.acceptedDecisions"]', 'Use observed statuses only');
    await page.fill('[data-v7rt-field="handoff.evidence"]', secretValue + '\nTest log attached');
    await page.fill('[data-v7rt-field="handoff.outstandingQuestions"]', 'None');
    await page.fill('[data-v7rt-field="handoff.nextStep"]', 'Continue the routing card');
    await page.locator('[data-v7rt-action="handoff-issue"]').click();
    await page.waitForSelector('[data-v7rt-handoff]', { state: 'attached', timeout: 20000 });
    const handoffDom = await page.evaluate(() => {
      const node = document.querySelector('[data-v7rt-handoff]');
      return { text: node?.textContent || '', redaction: node?.querySelector('[data-v7rt-handoff-redaction="1"]')?.textContent || '' };
    });
    assert.match(handoffDom.redaction, /redactedFields: \$\.evidence\[0\]/);
    assert.match(handoffDom.text, /\[REDACTED\]/);
    const afterHandoff = await apiFetch(page, '/api/v1/v7/team/plans/plan-live');
    const handoffTruth = afterHandoff.body.handoffs[0];
    assert.ok(handoffTruth, 'handoff persisted');
    assert.equal(JSON.stringify(handoffTruth).includes(secretValue), false, 'raw secret never returned by the runtime');
    assert.ok(Array.isArray(handoffTruth.redactedFields) && handoffTruth.redactedFields.length > 0, 'server listed redacted field paths');
    assert.equal(afterHandoff.body.ownership.grants['docs/research.md'].owner, 'worker-3', 'handoff advanced ownership epoch and owner');
    evidence.checks.handoff = {
      id: handoffTruth.id, redactedFields: handoffTruth.redactedFields, omittedFields: handoffTruth.omittedFields,
      hasRedactedValue: handoffTruth.evidence.some((line) => String(line).includes('[REDACTED]')),
      rawSecretPresentInHandoff: JSON.stringify(handoffTruth).includes(secretValue),
      ownershipEpoch: afterHandoff.body.ownership.epoch,
    };
    await scrollToTopOf('[data-v7rt-handoff]');
    await shot('v7-routing-ui-desktop-handoff.png');

    await page.fill('[data-v7rt-field="ownership.resources"]', '');
    await page.locator('[data-v7rt-action="ownership-revoke"]').click();
    await page.waitForSelector('[data-v7rt-grants-empty="1"]', { state: 'attached', timeout: 20000 });
    ownTruth = await apiFetch(page, '/api/v1/v7/team/plans/plan-live/ownership');
    assert.deepEqual(Object.keys(ownTruth.body.ownership.grants), [], 'revoke cleared all grants');
    evidence.checks.ownershipRevoke = { epoch: ownTruth.body.ownership.epoch, grants: 0 };

    // ------------------------------------------------------------------
    // 8. Reviews: open through the real route, load, add a finding, resolve it.
    // ------------------------------------------------------------------
    const teamStatusNow = await apiFetch(page, '/api/v1/v7/team/status');
    const reviewOpen = await apiFetch(page, '/api/v1/v7/team/plans/plan-live/reviews', 'POST', {
      expectedRevision: teamStatusNow.body.revision,
      change: {
        id: 'chg-live', title: 'Routing settings card', author: 'agent-researcher', revision: 1, consequential: true,
        acceptanceCriteria: [{ id: 'crit_a', statement: 'Inventory observations are listed with honest entitlement labels.' }],
      },
      reviewer: 'agent-reviewer',
    });
    assert.equal(reviewOpen.status, 200, JSON.stringify(reviewOpen.body));
    const reviewId = reviewOpen.body.review.id;
    assert.equal(reviewOpen.body.review.status, 'in_review', 'independent registered reviewer puts the review in_review');
    await page.locator('#v3-settings-v7-routing [data-v7rt-action="refresh"]').click();
    await page.waitForSelector('[data-v7rt-review="' + reviewId + '"]', { state: 'attached', timeout: 20000 });

    await page.selectOption('[data-v7rt-field="finding.reviewId"]', reviewId);
    await page.fill('[data-v7rt-field="finding.criterionId"]', 'crit_a');
    await page.fill('[data-v7rt-field="finding.summary"]', 'Entitlement labels were not visible');
    await page.fill('[data-v7rt-field="finding.steps"]', 'Open Settings; inspect the inventory rows');
    await page.fill('[data-v7rt-field="finding.expected"]', 'Each row shows its observed entitlement');
    await page.fill('[data-v7rt-field="finding.actual"]', 'No entitlement label was rendered');
    await page.locator('[data-v7rt-action="finding-add"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-v7rt-finding]').length >= 2, null, { timeout: 20000 });
    const reviewAfterFinding = await apiFetch(page, '/api/v1/v7/team/reviews/' + reviewId);
    assert.equal(reviewAfterFinding.body.review.findings.length, 1, 'finding recorded on the real review');
    const findingId = reviewAfterFinding.body.review.findings[0].id;
    assert.equal(reviewAfterFinding.body.review.findings[0].criterionId, 'crit_a');

    await page.selectOption('[data-v7rt-field="resolve.reviewId"]', reviewId);
    await page.fill('[data-v7rt-field="resolve.findingId"]', findingId);
    await page.fill('[data-v7rt-field="resolve.evidence"]', 'Screenshot and VM regression test pass');
    await page.locator('[data-v7rt-action="finding-resolve"]').click();
    await page.waitForFunction(() => document.querySelector('[data-v7rt-finding-status="resolved"]') !== null, null, { timeout: 20000 });
    const reviewAfterResolve = await apiFetch(page, '/api/v1/v7/team/reviews/' + reviewId);
    assert.equal(reviewAfterResolve.body.review.findings[0].status, 'resolved');
    evidence.checks.review = { reviewId, findingId, statusAfterResolve: reviewAfterResolve.body.review.findings[0].status };
    await scrollToTopOf('[data-v7rt-review="' + reviewId + '"]');
    await shot('v7-routing-ui-desktop-review.png');

    // ------------------------------------------------------------------
    // 9. Mobile 390×844: collapsed nav, toggle, nav click, zero overflow.
    // ------------------------------------------------------------------
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-settings-search', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-v7rt-entry="local-live"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    const mobileCollapsed = await page.evaluate(() => ({
      bodyHidden: document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === true,
      expanded: document.querySelector('#v3-settings-nav-toggle')?.getAttribute('aria-expanded'),
      toggleVisible: (() => { const toggle = document.querySelector('#v3-settings-nav-toggle'); if (!toggle) return false; const rect = toggle.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; })(),
      viewOverflow: (() => { const view = document.querySelector('#v3-view'); return view ? view.scrollWidth - view.clientWidth : 0; })(),
      documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.equal(mobileCollapsed.bodyHidden, true, 'mobile Settings nav starts collapsed');
    assert.equal(mobileCollapsed.toggleVisible, true);
    assert.ok(mobileCollapsed.viewOverflow <= 1, `no mobile #v3-view overflow (${mobileCollapsed.viewOverflow})`);
    assert.ok(mobileCollapsed.documentOverflow <= 1, `no mobile document overflow (${mobileCollapsed.documentOverflow})`);
    await page.locator('#v3-settings-nav-toggle').click();
    await page.waitForFunction(() => document.querySelector('#v3-settings-nav-body')?.hasAttribute('hidden') === false, null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-routing-nav="v7-routing"]').isVisible(), true, 'routing entry reachable in mobile nav');
    await page.locator('[data-v7-routing-nav="v7-routing"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-routing', null, { timeout: 10000 });
    assert.equal(await page.locator('[data-v7-routing-nav="v7-routing"]').getAttribute('aria-current'), 'true');
    await scrollToTopOf('#v3-settings-v7-routing');
    const mobileOverflow = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const card = document.querySelector('#v3-settings-v7-routing');
      const codes = [...document.querySelectorAll('#v3-settings-v7-routing code')];
      return {
        view: view ? view.scrollWidth - view.clientWidth : 0,
        document: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: card?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
        widestCodeOverflow: codes.reduce((max, el) => Math.max(max, el.scrollWidth - el.clientWidth), 0),
      };
    });
    assert.ok(mobileOverflow.view <= 1, `no mobile overflow with routing card focused (${mobileOverflow.view})`);
    assert.ok(mobileOverflow.document <= 1, `no mobile document overflow (${mobileOverflow.document})`);
    assert.ok(mobileOverflow.cardWidth <= mobileOverflow.viewportWidth, 'routing card fits the phone viewport');
    await sleep(120);
    await shot('v7-routing-ui-mobile.png');
    evidence.checks.mobile = { viewport: '390×844', collapsedByDefault: true, toggleOpened: true, navClickFocusedRouting: true, overflow: mobileOverflow };

    // ------------------------------------------------------------------
    // 10. Error/console audit: only expected negative paths + baseline.
    // ------------------------------------------------------------------
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    const expectedCycle = evidence.serverErrors.filter((line) => /^400 .*\/api\/v1\/v7\/team\/plans$/.test(line));
    const expectedConflict = evidence.serverErrors.filter((line) => /^409 .*\/api\/v1\/v7\/routing\/inventory\//.test(line));
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line) && !expectedCycle.includes(line) && !expectedConflict.includes(line));
    assert.deepEqual(unexpectedServer, [], `no unexpected failed HTTP responses: ${JSON.stringify(unexpectedServer)}`);
    assert.ok(expectedCycle.length >= 1, 'the intentional dependency/cycle 400 was observed');
    assert.ok(expectedConflict.length >= 1, 'the intentional stale-revision 409 was observed');
    const allowedConsole = /Failed to load resource: the server responded with a status of (503 \(Service Unavailable\)|400 \(Bad Request\)|409 \(Conflict\))/;
    const unexpectedConsole = evidence.consoleErrors.filter((text) => !allowedConsole.test(text));
    assert.deepEqual(unexpectedConsole, [], `no unexpected browser console errors: ${JSON.stringify(unexpectedConsole)}`);
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    evidence.checks.expectedHttpErrors = { dependencyCycle400: expectedCycle.length, staleRevision409: expectedConflict.length };
    evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
    evidence.checks.confirmDialogs = evidence.dialogs.length;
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
