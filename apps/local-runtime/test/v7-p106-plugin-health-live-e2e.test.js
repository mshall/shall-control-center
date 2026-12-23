// V7.1 P1-06 — Plugin Health Center opt-in live Chromium E2E.
//
// Default runs skip this file. Run explicitly from the repo worktree:
//
//   SHALL_V7_P106_PLUGIN_HEALTH_E2E=1 \
//   SHALL_V7_P106_PLUGIN_HEALTH_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V7_P106_PLUGIN_HEALTH_E2E_EVIDENCE=reports/evidence/v7-p106-plugin-health-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v7-p106-plugin-health-live-e2e.test.js
//
// Optional: SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
//
// Scenario A (default, real catalog, real local probes):
//   - isolated temp runtime (in-memory SQLite + temp dataDir + dynamic loopback
//     port + the existing loopback test IdP), real auth gate, real 40-entry
//     catalog, real /api/v1/plugins/adapters/status probes (no fixture proxy)
//     and the real 8 placeholder OAuth flows (none configured, no accounts);
//   - the owner signs in through the loopback IdP in real Chromium, opens
//     Plugins (Discover remains the default), then the new Health Center tab;
//   - 40 rows render, exactly 5 rows carry the catalog live-verification
//     snapshot marker (git/playwright/sqlite/docker/ollama) and 35 carry
//     configuration required. Live local health: a healthy not-enabled local
//     tool is Available with "No sign-in required" (never called Connected);
//   - search, category, state filter and clear-filters are exercised on the
//     real UI, plus a guided step panel and a real switch to Connections.
// Scenario B (fake connection fixture states via the EXISTING runtime contract):
//   - a second isolated temp runtime with persistent temp SQLite + dataDir,
//     configured GitHub/GitLab/Gmail OAuth flows and an injected verify hook
//     (loopback fixture identities/tokens — no vendor network). Connections
//     are completed through the real begin/callback routes; then the Gmail
//     memory-vault credential is removed and the runtime is restarted so the
//     existing lifecycle reconciles it to Reconnect required.
//   - Git is installed from its real catalog manifest and enabled; the UI
//     invokes the real read-only Git status action via Plugins → Discover
//     (approved temp repo) and the Health Center then shows that successful
//     operation. This is ONE live local scoped action; the fixture OAuth
//     connections are NOT counted as live verified.
//   - the Health Center shows Verified (GitHub), Limited Access (GitLab),
//     Authentication Expired (Gmail), Enabled (Git), account labels, granted
//     and missing scopes, and still reports 5/40 live verified / 35/40
//     configuration required.
// Screenshots: desktop 1440×900 + mobile 390×844.
//
// This is a temp-runtime fixture proof, not vendor credential evidence. No
// real vendor credential is used; the loopback IdP and injected verify tokens
// are local test-only. The 5/40 live-verified baseline is unchanged.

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

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V7_P106_PLUGIN_HEALTH_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_P106_PLUGIN_HEALTH_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V7_P106_PLUGIN_HEALTH_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', join(REPO_ROOT, 'node_modules', 'playwright-core'), '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in V7 P1-06 Plugin Health Center live E2E: set SHALL_V7_P106_PLUGIN_HEALTH_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w282p106.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w282-p106-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Plugin Health Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w282-p106-owner', email: 'w282-p106-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w282-owner.png',
});
const WAVE_1 = ['github', 'aws', 'huawei-cloud', 'git', 'ollama', 'docker', 'playwright', 'sqlite'];
const WAVE_2 = ['google-drive', 'gmail', 'google-calendar', 'jira', 'gitlab', 'figma', 'kubernetes', 'grafana', 'sentry'];
const WAVE_3 = ['microsoft-azure', 'google-cloud', 'notion', 'slack'];
const STATE_LABELS = ['Available', 'Enabled', 'Connected', 'Verified', 'Limited Access', 'Authentication Expired', 'Configuration Required', 'Unavailable', 'Unknown'];

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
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
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function nodeSignIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node auth start must set a binding cookie');
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node auth callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}
async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w282-p106-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w282-p106-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w282-p106-live-verified-identity' } });
}
async function startAuthIdp(base) {
  const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
      redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}
function applyAuthEnv(base) {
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
  delete process.env.SHALL_PLUGIN_CONNECTION_TEST_PROVIDER;
  delete process.env.SHALL_PLUGIN_CONNECTION_TEST_DATA;
}

async function closeServer(server) {
  if (!server) return;
  try { await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
}

async function signInBrowser(page, base, displayName) {
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(document.querySelector('[data-auth-action="signin"]') || document.querySelector('#v3-account-button')), null, { timeout: 30000 });
  if (await page.locator('[data-auth-action="signin"]').count()) {
    await page.locator('[data-auth-action="signin"]').first().click();
  }
  await page.waitForFunction(() => {
    const u = new URL(location.href);
    return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
  }, null, { timeout: 30000 });
  await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), displayName, { timeout: 30000 });
  await page.waitForSelector('[data-sidebar-id="tool:plugins"]', { state: 'visible', timeout: 30000 });
  await settleNetwork(page);
}

async function openHealthCenter(page) {
  await page.locator('[data-sidebar-id="tool:plugins"]').click();
  await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'plugins', null, { timeout: 15000 });
  await page.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
  assert.equal(await page.locator('[data-plugin-tab="discover"]').getAttribute('aria-selected'), 'true', 'Plugins still opens on Discover by default');
  await page.locator('[data-plugin-tab="health"]').click();
  await page.waitForSelector('[data-plugin-health-root]', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => {
    const rows = document.querySelectorAll('article.ph-row[data-plugin-health-id]');
    return rows.length === 40 && !document.querySelector('[data-plugin-health-loading]') && !document.querySelector('[data-plugin-health-refreshing]');
  }, null, { timeout: 30000 });
  await settleNetwork(page);
}

async function readHealth(page) {
  return page.evaluate(() => ({
    rows: [...document.querySelectorAll('article.ph-row[data-plugin-health-id]')].map((el) => ({
      id: el.dataset.pluginHealthId,
      state: el.dataset.pluginHealthState,
      wave: Number(el.dataset.pluginHealthWave),
      label: (el.querySelector('[data-plugin-health-state-chip]')?.textContent || '').trim(),
      live: el.querySelector('[data-plugin-health-live]')?.getAttribute('data-plugin-health-live'),
      liveText: (el.querySelector('[data-plugin-health-live]')?.textContent || '').trim(),
      text: el.innerText,
      implementation: (el.querySelector('.ph-fact dt')?.parentElement?.innerText || ''),
      action: (el.querySelector('.ph-fact:nth-of-type(3) dd')?.innerText || ''),
    })),
    liveRows: document.querySelectorAll('article.ph-row [data-plugin-health-live="true"]').length,
    falseRows: document.querySelectorAll('article.ph-row [data-plugin-health-live="false"]').length,
    waveCounts: [1, 2, 3, 4].map((wave) => document.querySelectorAll(`article.ph-row[data-plugin-health-wave="${wave}"]`).length),
    labels: [...document.querySelectorAll('[data-plugin-health-action="set-state"]')].map((b) => b.textContent.trim()),
    text: document.querySelector('[data-plugin-health-root]')?.innerText || '',
    countLine: document.querySelector('[data-plugin-health-count]')?.textContent || '',
    rootText: document.querySelector('[data-plugin-health-root]')?.textContent || '',
  }));
}

// ---------------------------------------------------------------------------
test('V7 P1-06 Plugin Health Center live E2E — real Chromium + temp loopback IdP runtime, real 40 catalog and local probes, fixture connection states via existing lifecycle, real Git status action, desktop/mobile screenshots', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
  if (evidencePath) mkdirSync(dirname(evidencePath), { recursive: true });
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    kind: 'v7-p106-plugin-health-live-e2e',
    startedAt, finishedAt: null, ok: false, envGated: true,
    browser: null,
    environment: { playwright: PLAYWRIGHT_CORE_PATH || 'playwright-core resolved', runtime: 'temp runtime per scenario, dynamic loopback port, loopback test IdP; no vendor network' },
    fixtures: {
      catalog: 'REAL merged 40-entry catalog (CATALOG_VERSION/CATALOG_AS_OF) via /api/v1/plugins/catalog',
      localAdapters: 'REAL local probes via /api/v1/plugins/adapters/status in scenario A and B (no proxy)',
      connections: 'scenario B: configured provider flows + injected pluginConnectionVerify fixture identities/tokens through real begin/callback routes; Gmail credential removed from the injected memory vault then runtime restarted so the real lifecycle marks Reconnect required',
      gitAction: 'scenario B: real /api/v1/plugins/git/action invoked from Discover against a temp approved Git repo (read-only status)',
    },
    screenshots: [],
    checks: {},
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium 1440×900 desktop + 390×844 viewport emulation only; no physical phone or screen-reader pass is claimed.',
      'Scenario B OAuth identities and credentials are loopback/injected fixtures (no vendor network). They are NOT live vendor integrations and do not change the 5/40 catalog live-verified baseline.',
      'Only one live local scoped action (Git status, read-only) is re-run in this E2E. The other 4 catalog live-verified local adapters come from the catalog snapshot, not re-verified here; the 35 configuration-required integrations have no live action result and show Unknown/no-claim.',
      'The Gmail Authentication Expired state is produced by deleting one injected memory-vault credential and restarting the temp runtime; it is fixture evidence for the real lifecycle state, not a real vendor token expiry.',
      'No real provider credential, paid API, external network or owner data directory is used.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (evidencePath) writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };
  const tempDirs = [];
  const servers = [];
  const contexts = [];
  const idps = [];
  const runtimes = [];
  let browser = null;
  const trackPage = (page, bucket) => {
    page.on('console', (msg) => { if (msg.type() === 'error') { evidence.consoleErrors.push(msg.text()); bucket.console.push(msg.text()); } });
    page.on('pageerror', (err) => { evidence.pageErrors.push(err.message); bucket.page.push(err.message); });
    page.on('response', (res) => { if (res.status() >= 400) { evidence.serverErrors.push(`${res.status()} ${res.url()}`); bucket.server.push(`${res.status()} ${res.url()}`); } });
    page.on('requestfailed', (req) => { evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`); bucket.failed.push(req.url()); });
  };
  const shot = async (page, name, { fullPage = false } = {}) => {
    if (!screenshotDir) return;
    await page.evaluate(() => { window.scrollTo(0, 0); const v = document.querySelector('#v3-view'); if (v) v.scrollTop = 0; });
    await sleep(120);
    await page.screenshot({ path: join(screenshotDir, name), fullPage });
    evidence.screenshots.push(name);
  };

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();

    // =====================================================================
    // Scenario A — default: real catalog + real local probes + no accounts
    // =====================================================================
    {
      const scenario = { name: 'default-real-catalog', startedAt: new Date().toISOString(), stateCounts: {}, ok: false };
      evidence.checks.default = scenario;
      const tempBase = mkdtempSync(join(tmpdir(), 'shall-w282-p106-default-'));
      tempDirs.push(tempBase);
      const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
      const port = await reserveLoopbackPort();
      const base = `http://127.0.0.1:${port}`;
      scenario.port = port;
      process.env.SHALL_OWNER_EMAIL = 'w282-p106-owner@shall.test';
      process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
      const idp = await startAuthIdp(base); idps.push(idp);
      applyAuthEnv(base);
      const { createApp } = await import('../src/app.js');
      const { serve } = await import('@hono/node-server');
      const runtime = createApp({
        dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp,
        pluginHealthTimeoutMs: 2000, pluginHealthCacheTtlMs: 0,
      });
      runtimes.push(runtime);
      await linkOwner(runtime, { subject: OWNER_USER.sub });
      const server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
      servers.push(server);
      await once(server, 'listening');

      // Node-level proof: real owner-only gate on the adapter status used by
      // the Health Center; no owner cookie → 401, owner cookie → 200.
      const cookie = await nodeSignIn(runtime.app);
      const ownerStatus = await runtime.app.request('http://localhost/api/v1/plugins/adapters/status', { headers: { cookie } });
      assert.equal(ownerStatus.status, 200, `owner adapter status: ${await ownerStatus.clone().text()}`);
      const anonStatus = await runtime.app.request('http://localhost/api/v1/plugins/adapters/status');
      assert.equal(anonStatus.status, 401, 'signed-out adapter status is refused');
      scenario.apiGate = { ownerStatus: 200, signedOutStatus: 401 };

      const bucket = { console: [], page: [], server: [], failed: [] };
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      trackPage(page, bucket);
      await signInBrowser(page, base, OWNER_DISPLAY_NAME);
      await openHealthCenter(page);
      const view = await readHealth(page);
      assert.equal(view.rows.length, 40, 'real catalog renders all 40 health rows');
      assert.equal(view.liveRows, 5, 'exactly 5 rows carry live verification true');
      assert.equal(view.falseRows, 35, 'exactly 35 rows carry live verification false');
      assert.ok(view.text.includes('5/40') && view.text.includes('35/40'), '5/40 and 35/40 snapshot counts render');
      for (const label of STATE_LABELS) assert.ok(view.rootText.includes(label), `state label rendered: ${label}`);
      assert.deepEqual(view.waveCounts, [8, 9, 4, 19], 'priority-wave counts cover all 40 catalog rows without hiding any');
      for (const id of WAVE_1) assert.equal(view.rows.find((row) => row.id === id).wave, 1, `${id} wave 1`);
      for (const id of WAVE_2) assert.equal(view.rows.find((row) => row.id === id).wave, 2, `${id} wave 2`);
      for (const id of WAVE_3) assert.equal(view.rows.find((row) => row.id === id).wave, 3, `${id} wave 3`);
      const liveIds = view.rows.filter((row) => row.live === 'true').map((row) => row.id).sort();
      assert.deepEqual(liveIds, ['docker', 'git', 'ollama', 'playwright', 'sqlite'], 'only the 5 catalog live-verified local tools carry live true');

      // Read the real API payloads from this page and compare independent facts.
      const apiFacts = await page.evaluate(async () => {
        const get = async (url) => { const r = await fetch(url, { credentials: 'same-origin' }); return { status: r.status, body: await r.json() }; };
        const [catalog, status, connections, installed] = await Promise.all([
          get('/api/v1/plugins/catalog'), get('/api/v1/plugins/adapters/status'),
          get('/api/v1/plugins/connections?includeDisconnected=1'), get('/api/v1/plugins'),
        ]);
        return {
          catalogStatus: catalog.status, catalogCount: catalog.body.count,
          live: catalog.body.entries.filter((e) => e.verification && e.verification.liveVerified === true).length,
          configRequired: catalog.body.entries.filter((e) => e.verification && e.verification.state === 'configuration-required').length,
          catalogAsOf: catalog.body.asOf,
          statusStatus: status.status, statusIds: Object.keys(status.body.records || {}),
          statusRecords: status.body.records || {},
          connectionsStatus: connections.status, connectionCount: connections.body.connections.length,
          providerConfigured: connections.body.providers.filter((p) => p.configured).length,
          installedStatus: installed.status, installedCount: installed.body.plugins.length,
        };
      });
      assert.equal(apiFacts.catalogStatus, 200); assert.equal(apiFacts.catalogCount, 40);
      assert.equal(apiFacts.live, 5); assert.equal(apiFacts.configRequired, 35);
      assert.equal(apiFacts.statusStatus, 200); assert.equal(apiFacts.connectionsStatus, 200);
      assert.equal(apiFacts.connectionCount, 0); assert.equal(apiFacts.providerConfigured, 0);
      assert.equal(apiFacts.installedStatus, 200); assert.equal(apiFacts.installedCount, 0);
      assert.equal(view.liveRows, apiFacts.live, 'UI live-verified rows equal the real catalog verification count');
      // Derive the allowed default local states from the REAL probe records and
      // compare using the same public semantics (never hard-coded machine state).
      for (const id of apiFacts.statusIds) {
        const record = apiFacts.statusRecords[id];
        const row = view.rows.find((entry) => entry.id === id);
        assert.ok(row, `status record ${id} has a health row`);
        if (record.health && record.health.ok === true && record.enabled === false) {
          assert.equal(row.state, 'available', `${id} healthy local adapter reports Available`);
          assert.ok(row.text.includes('No sign-in required'), `${id} says no sign-in is required`);
        } else if (record.health && record.health.ok === false) {
          const code = record.health.error && record.health.error.code;
          assert.equal(row.state, code === 'configuration_required' ? 'configuration-required' : 'unavailable', `${id} failed probe maps to Configuration Required/Unavailable`);
          assert.ok(row.text.includes('Recheck'), `${id} failed probe has a remedy`);
        }
      }
      for (const row of view.rows) {
        assert.equal(row.state === 'expired', false, 'no auth-expired state is invented in the default runtime');
        assert.equal(row.state === 'verified' || row.state === 'connected' || row.state === 'limited', false, 'no account state is invented with zero connections');
        if (row.live === 'true') assert.ok(row.liveText.includes('Live verified'), `${row.id} live verification label is truthful`);
        else assert.ok(row.liveText.includes('not live verified'), `${row.id} non-live row is explicitly not live verified`);
        assert.ok(/scoped action/i.test(row.text), `${row.id} declares its scoped read-only action`);
      }

      scenario.stateCounts = view.rows.reduce((acc, row) => { acc[row.state] = (acc[row.state] || 0) + 1; return acc; }, {});
      scenario.rows = view.rows.length;
      scenario.liveVerified = view.liveRows;
      scenario.configurationRequired = view.falseRows;
      scenario.waveCounts = view.waveCounts;
      scenario.catalogAsOf = apiFacts.catalogAsOf;
      await shot(page, 'v7-p106-plugin-health-default-desktop.png');

      // Real UI search: 'github' narrows to the GitHub row and restores to 40.
      await page.locator('#shall-ph-search').fill('github');
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('article.ph-row[data-plugin-health-id]')];
        return rows.length < 40 && rows.some((r) => r.dataset.pluginHealthId === 'github');
      }, null, { timeout: 10000 });
      const searched = await readHealth(page);
      assert.equal(searched.rows.length, 1, 'search github returns exactly the GitHub row');
      assert.equal(searched.rows[0].id, 'github');
      scenario.search = { query: 'github', rows: searched.rows.length };
      await page.locator('#shall-ph-search').fill('');
      await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40, null, { timeout: 10000 });

      // Category filter = local-tools → 5 rows; state filter → computed count.
      await page.locator('#shall-ph-category').selectOption('local-tools');
      await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 5, null, { timeout: 10000 });
      const localFiltered = await readHealth(page);
      assert.equal(localFiltered.rows.length, 5);
      assert.deepEqual(Array.from(localFiltered.rows.map((r) => r.id)).sort(), ['blender', 'git', 'ollama', 'playwright', 'sqlite']);
      scenario.categoryFilter = { category: 'local-tools', rows: localFiltered.rows.length };
      await page.locator('#shall-ph-category').selectOption('all');
      await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40, null, { timeout: 10000 });

      const expectedConfig = view.rows.filter((row) => row.state === 'configuration-required').length;
      await page.locator('[data-plugin-health-action="set-state"][data-plugin-health-state="configuration-required"]').click();
      await page.waitForFunction((count) => {
        const rows = [...document.querySelectorAll('article.ph-row[data-plugin-health-id]')];
        return rows.length === count && rows.every((r) => r.dataset.pluginHealthState === 'configuration-required');
      }, expectedConfig, { timeout: 10000 });
      const stateFiltered = await readHealth(page);
      scenario.stateFilter = { state: 'configuration-required', rows: stateFiltered.rows.length, expected: expectedConfig };
      assert.ok(stateFiltered.rows.length === expectedConfig && stateFiltered.rows.every((r) => r.state === 'configuration-required'));
      await page.locator('[data-plugin-health-action="clear-filters"]').click();
      await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40, null, { timeout: 10000 });

      // Guided steps for a configuration-required integration with no flow.
      const aws = page.locator('article.ph-row[data-plugin-health-id="aws"]');
      await aws.locator('[data-plugin-health-action="toggle-guide"]').click();
      await page.waitForSelector('[data-plugin-health-guide="aws"]', { state: 'visible', timeout: 10000 });
      const guideText = await page.locator('[data-plugin-health-guide="aws"]').innerText();
      assert.ok(guideText.includes('Do not paste credentials here'), 'guide tells the user not to paste secrets');
      assert.ok(guideText.includes('no live credential-entry or connection flow'), 'guide states the build limitation');
      scenario.guide = { id: 'aws', hasSteps: true, statesNoCredentialUI: true };
      await aws.scrollIntoViewIfNeeded();
      await shot(page, 'v7-p106-plugin-health-guide-desktop.png');
      await aws.locator('[data-plugin-health-action="toggle-guide"]').click();

      // Primary CTA for unconfigured GitHub leads to the existing Connections
      // screen (all 8 providers Not configured, no fake connect button).
      await page.locator('article.ph-row[data-plugin-health-id="github"] [data-plugin-health-action="primary"]').click();
      await page.waitForSelector('[data-plugin-connections-root]', { state: 'visible', timeout: 30000 });
      await page.waitForSelector('[data-plugin-connection-provider]', { state: 'visible', timeout: 30000 });
      const connectionsView = await page.evaluate(() => ({
        providers: document.querySelectorAll('[data-plugin-connection-provider]').length,
        notConfigured: document.querySelectorAll('[data-plugin-connection-not-configured]').length,
        connectButtons: document.querySelectorAll('[data-plugin-connection-action="connect"]').length,
        tabSelected: document.querySelector('[data-plugin-tab="connections"]')?.getAttribute('aria-selected'),
      }));
      assert.equal(connectionsView.providers, 8, 'existing Connections screen shows the 8 real provider flows');
      assert.equal(connectionsView.notConfigured, 8, 'all 8 placeholder flows are honestly not configured');
      assert.equal(connectionsView.connectButtons, 0, 'no Begin connect is offered for an unconfigured provider');
      assert.equal(connectionsView.tabSelected, 'true');
      scenario.guidedConnections = connectionsView;
      scenario.errors = bucket;
      assert.deepEqual(bucket.page, [], 'no page errors in default scenario');
      assert.deepEqual(bucket.failed, [], 'no request failures in default scenario');
      assert.deepEqual(bucket.console, [], 'no console errors in default scenario');
      assert.deepEqual(bucket.server, [], 'no 4xx/5xx responses in default scenario');

      // Mobile viewport from the same signed-in storage state.
      const storageState = await context.storageState();
      const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState });
      contexts.push(mobileContext);
      const mobile = await mobileContext.newPage();
      trackPage(mobile, bucket);
      await mobile.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await mobile.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
      await mobile.waitForSelector('#v3-menu', { state: 'visible', timeout: 30000 });
      await mobile.locator('#v3-menu').click();
      await mobile.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 15000 });
      await mobile.waitForSelector('[data-sidebar-id="tool:plugins"]', { state: 'visible', timeout: 30000 });
      await mobile.locator('[data-sidebar-id="tool:plugins"]').click();
      await mobile.waitForFunction(() => !document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 15000 });
      await mobile.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
      await mobile.locator('[data-plugin-tab="health"]').click();
      await mobile.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40 && !document.querySelector('[data-plugin-health-loading]'), null, { timeout: 30000 });
      await settleNetwork(mobile);
      const mobileLayout = await mobile.evaluate(() => {
        const root = document.querySelector('.plugin-health');
        const rect = root ? root.getBoundingClientRect() : null;
        return {
          innerWidth: window.innerWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          rootRight: rect ? Math.round(rect.right) : null,
          rootWidth: rect ? Math.round(rect.width) : null,
          rowCount: document.querySelectorAll('article.ph-row[data-plugin-health-id]').length,
          chipScrollable: (() => { const c = document.querySelector('.ph-chiprow'); return Boolean(c && c.scrollWidth >= c.clientWidth); })(),
          topLabel: (document.querySelector('[data-plugin-health-state-chip]')?.textContent || '').trim(),
        };
      });
      assert.ok(mobileLayout.docScrollWidth <= mobileLayout.innerWidth + 1, `mobile document has no horizontal overflow (${mobileLayout.docScrollWidth} <= ${mobileLayout.innerWidth})`);
      assert.ok(mobileLayout.rootRight !== null && mobileLayout.rootRight <= mobileLayout.innerWidth + 1, 'health root stays inside the mobile viewport');
      assert.equal(mobileLayout.rowCount, 40, 'mobile lists all 40 rows');
      scenario.mobile = mobileLayout;
      await shot(mobile, 'v7-p106-plugin-health-default-mobile.png');

      scenario.ok = true;
      scenario.finishedAt = new Date().toISOString();
      await mobileContext.close();
      await context.close();
      await closeServer(server);
      runtime.db.close();
      if (typeof idp.close === 'function') await idp.close();
    }

    // =====================================================================
    // Scenario B — fixture connection states + enabled local Git + action
    // =====================================================================
    {
      const scenario = { name: 'fixture-connection-states', startedAt: new Date().toISOString(), stateCounts: {}, ok: false };
      evidence.checks.connected = scenario;
      const tempBase = mkdtempSync(join(tmpdir(), 'shall-w282-p106-connected-'));
      tempDirs.push(tempBase);
      const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
      const dbFile = join(tempBase, 'runtime.sqlite');
      const gitRepo = join(tempBase, 'approved-repo'); mkdirSync(gitRepo, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main', gitRepo]);
      writeFileSync(join(gitRepo, 'README.md'), '# W282 P1-06 live action repo\n');
      execFileSync('git', ['-C', gitRepo, 'config', 'user.email', 'w282-p106@example.invalid']);
      execFileSync('git', ['-C', gitRepo, 'config', 'user.name', 'W282 P106 Fixture']);
      execFileSync('git', ['-C', gitRepo, 'add', 'README.md']);
      execFileSync('git', ['-C', gitRepo, 'commit', '-q', '-m', 'fixture initial commit']);
      process.env.SHALL_PLUGIN_APPROVED_ROOTS = gitRepo;
      const port = await reserveLoopbackPort();
      const base = `http://127.0.0.1:${port}`;
      scenario.port = port;
      process.env.SHALL_OWNER_EMAIL = 'w282-p106-owner@shall.test';
      process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
      const idp = await startAuthIdp(base); idps.push(idp);
      applyAuthEnv(base);
      const { createApp } = await import('../src/app.js');
      const { serve } = await import('@hono/node-server');
      const { PROVIDER_FLOW_CONFIGS, configureProviderFlow } = await import('../../../packages/shall-plugins/src/connection-lifecycle.js');
      const { createCredentialVault, createMemoryCredentialStore, credentialStoreKey } = await import('../../../packages/shall-plugins/src/secure-store-contract.js');
      const { toPluginManifest } = await import('../../../packages/shall-plugins/src/catalog.js');
      const flowIds = ['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail', 'google-drive', 'onedrive'];
      const flows = flowIds.map((id) => configureProviderFlow(PROVIDER_FLOW_CONFIGS[id], {
        clientId: 'w282-p106-public-client', redirectUri: `${base}/api/v1/plugins/connections/${id}/callback`,
      }));
      const verify = {
        github: async ({ flow }) => ({
          identity: { subject: 'w282-github-subject', displayName: 'W282 GitHub Owner', username: 'w282-github' },
          grantedScopes: [...flow.scopes.requested], credentials: { accessToken: 'fixture-w282-github-access', refreshToken: 'fixture-w282-github-refresh' }, expiresIn: 3600,
        }),
        gitlab: async ({ flow }) => ({
          identity: { subject: 'w282-gitlab-subject', displayName: 'W282 GitLab Limited', username: 'w282-gitlab' },
          grantedScopes: [...flow.scopes.required], credentials: { accessToken: 'fixture-w282-gitlab-access' }, expiresIn: 3600,
        }),
        gmail: async ({ flow }) => ({
          identity: { subject: 'w282-gmail-subject', displayName: 'W282 Gmail Account', username: 'w282-gmail' },
          grantedScopes: [...flow.scopes.requested], credentials: { accessToken: 'fixture-w282-gmail-access' }, expiresIn: 3600,
        }),
      };
      const vaultStore = createMemoryCredentialStore();
      const vaultFactory = () => createCredentialVault({ store: vaultStore });
      const runtimeOptions = {
        dbPath: dbFile, dataDir, autoStartScheduler: false, authTestIdp: idp,
        pluginConnectionFlows: flows, pluginConnectionVerify: verify, pluginConnectionVaultFactory: vaultFactory,
        pluginHealthTimeoutMs: 2000, pluginHealthCacheTtlMs: 0,
      };
      let runtime = createApp(runtimeOptions);
      runtimes.push(runtime);
      await linkOwner(runtime, { subject: OWNER_USER.sub });
      let server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
      servers.push(server);
      await once(server, 'listening');
      let ownerCookie = await nodeSignIn(runtime.app);
      const workspaceId = runtime.bootstrap.workspaceId;

      // Install + enable the real local Git catalog manifest.
      const installRes = await runtime.app.request('http://localhost/api/v1/plugins/install', {
        method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ manifest: toPluginManifest('git'), source: 'catalog' }),
      });
      assert.ok([200, 201].includes(installRes.status), `install git manifest: ${await installRes.clone().text()}`);
      const enableRes = await runtime.app.request('http://localhost/api/v1/plugins/git/enable', {
        method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ acknowledgePermissions: true }),
      });
      assert.equal(enableRes.status, 200, `enable git: ${await enableRes.clone().text()}`);

      // Complete 3 connections through the REAL begin/callback routes with
      // the injected verifier; only fixture identities and tokens are used.
      const seedConnection = async (providerId) => {
        const started = await runtime.app.request(`http://localhost/api/v1/plugins/connections/${providerId}/begin`, {
          method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' },
          body: JSON.stringify({ returnTarget: { windowId: 'w282-p106-e2e' }, workspaceId }),
        });
        assert.equal(started.status, 200, `begin ${providerId}: ${await started.clone().text()}`);
        const startedJson = await started.json();
        const state = new URL(startedJson.authorizationUrl).searchParams.get('state');
        assert.ok(state, `begin ${providerId} returned a state`);
        // The loopback redirect URI bound to the flow is on the actual base
        // origin (127.0.0.1:<port>), so the callback request URL must match it.
        const callback = await runtime.app.request(`${base}/api/v1/plugins/connections/${providerId}/callback?code=w282-fixture-code&state=${encodeURIComponent(state)}`, { headers: { cookie: ownerCookie } });
        assert.equal(callback.status, 200, `callback ${providerId}: ${await callback.clone().text()}`);
        return callback.json();
      };
      const githubDone = await seedConnection('github');
      const gitlabDone = await seedConnection('gitlab');
      const gmailDone = await seedConnection('gmail');
      assert.equal(githubDone.status || githubDone.connection?.status, 'Connected');
      assert.equal(gitlabDone.status || gitlabDone.connection?.status, 'Connected · Limited');
      assert.equal(gmailDone.status || gmailDone.connection?.status, 'Connected');

      let connListRes = await runtime.app.request(`http://localhost/api/v1/plugins/connections?workspaceId=${encodeURIComponent(workspaceId)}&includeDisconnected=1`, { headers: { cookie: ownerCookie } });
      let connList = await connListRes.json();
      const gmailConnection = connList.connections.find((c) => c.providerId === 'gmail');
      assert.ok(gmailConnection && gmailConnection.id, 'gmail connection id from real connections route');
      // Remove only Gmail's injected memory-vault credential; restart so the
      // real lifecycle reconcile marks it Reconnect required (Authentication
      // Expired in the Health Center) while GitHub/GitLab stay connected.
      await vaultStore.delete(credentialStoreKey(gmailConnection.id));
      await closeServer(server);
      runtime.db.close();
      runtime = createApp(runtimeOptions);
      runtimes.push(runtime);
      server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
      servers.push(server);
      await once(server, 'listening');
      ownerCookie = await nodeSignIn(runtime.app);
      connListRes = await runtime.app.request(`http://localhost/api/v1/plugins/connections?workspaceId=${encodeURIComponent(workspaceId)}&includeDisconnected=1`, { headers: { cookie: ownerCookie } });
      assert.equal(connListRes.status, 200, await connListRes.clone().text());
      connList = await connListRes.json();
      const byProvider = Object.fromEntries(connList.connections.map((c) => [c.providerId, c]));
      assert.equal(byProvider.github.status, 'Connected');
      assert.equal(byProvider.gitlab.status, 'Connected · Limited');
      assert.equal(byProvider.gmail.status, 'Reconnect required', 'real lifecycle reconcile marks the missing credential Reconnect required');
      assert.equal(byProvider.gmail.identityVerified, true);
      assert.ok(byProvider.gmail.grantedScopes.length > 0);
      scenario.connectionFixtures = {
        github: byProvider.github.status, gitlab: byProvider.gitlab.status, gmail: byProvider.gmail.status,
        configuredFlows: connList.providers.filter((p) => p.configured).length,
        accountLabels: { github: byProvider.github.account?.displayName, gitlab: byProvider.gitlab.account?.displayName, gmail: byProvider.gmail.account?.displayName },
        note: 'injected verify fixtures via existing begin/callback routes; Gmail vault credential removed + runtime restarted; NOT live vendor verification',
      };

      const bucket = { console: [], page: [], server: [], failed: [] };
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      trackPage(page, bucket);
      await signInBrowser(page, base, OWNER_DISPLAY_NAME);
      await openHealthCenter(page);
      const view = await readHealth(page);
      assert.equal(view.rows.length, 40);
      assert.equal(view.liveRows, 5, 'fixture connections do not raise the live-verified count');
      assert.equal(view.falseRows, 35);
      const row = (id) => view.rows.find((entry) => entry.id === id);
      assert.equal(row('github').state, 'verified', 'GitHub fixture connection maps to Verified');
      assert.equal(row('gitlab').state, 'limited', 'GitLab partial grant maps to Limited Access');
      assert.equal(row('gmail').state, 'expired', 'Gmail missing-vault credential maps to Authentication Expired');
      assert.equal(row('git').state, 'enabled', 'enabled local Git maps to Enabled');
      assert.ok(row('git').text.includes('Ready · No sign-in required'));
      assert.equal(row('google-drive').state, 'available', 'configured OAuth flow with no account maps to Available');
      assert.equal(row('aws').state, 'configuration-required');
      for (const text of ['W282 GitHub Owner', 'W282 GitLab Limited', 'W282 Gmail Account', 'read:user', 'read_api', 'Authentication Expired', 'Limited Access']) {
        assert.ok(view.text.includes(text), `live health UI shows ${text}`);
      }
      assert.match(view.text, /5\/40/); assert.match(view.text, /35\/40/);
      assert.ok(!view.text.includes('Live verified · fixture'), 'no fixture is labelled live verified');
      scenario.stateCounts = view.rows.reduce((acc, entry) => { acc[entry.state] = (acc[entry.state] || 0) + 1; return acc; }, {});
      scenario.rows = view.rows.length;
      scenario.liveVerified = view.liveRows;
      await shot(page, 'v7-p106-plugin-health-connected-desktop.png');
      // Show the real Verified row (GitHub fixture account/scopes) via the
      // state filter before taking the mobile screenshot from this context.
      await page.locator('[data-plugin-health-action="set-state"][data-plugin-health-state="verified"]').click();
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('article.ph-row[data-plugin-health-id]')];
        return rows.length === 1 && rows[0].dataset.pluginHealthId === 'github';
      }, null, { timeout: 10000 });
      await shot(page, 'v7-p106-plugin-health-verified-desktop.png');
      await page.locator('[data-plugin-health-action="clear-filters"]').click();
      await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40, null, { timeout: 10000 });
      scenario.verifiedFilter = { state: 'verified', rows: 1, id: 'github' };
      // Mobile connected screenshot from the same storage state (before the
      // guided Discover action changes the in-memory last-operation display).
      const storageState = await context.storageState();
      const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState });
      contexts.push(mobileContext);
      const mobile = await mobileContext.newPage();
      trackPage(mobile, bucket);
      await mobile.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await mobile.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
      await mobile.waitForSelector('#v3-menu', { state: 'visible', timeout: 30000 });
      await mobile.locator('#v3-menu').click();
      await mobile.waitForFunction(() => document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 15000 });
      await mobile.waitForSelector('[data-sidebar-id="tool:plugins"]', { state: 'visible', timeout: 30000 });
      await mobile.locator('[data-sidebar-id="tool:plugins"]').click();
      await mobile.waitForFunction(() => !document.querySelector('#v3-app')?.classList.contains('sidebar-open'), null, { timeout: 15000 });
      await mobile.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
      await mobile.locator('[data-plugin-tab="health"]').click();
      await mobile.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40 && !document.querySelector('[data-plugin-health-loading]'), null, { timeout: 30000 });
      await settleNetwork(mobile);
      const mobileLayout = await mobile.evaluate(() => ({
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        rootRight: Math.round(document.querySelector('.plugin-health')?.getBoundingClientRect().right ?? 9999),
        rowCount: document.querySelectorAll('article.ph-row[data-plugin-health-id]').length,
      }));
      assert.ok(mobileLayout.docScrollWidth <= mobileLayout.innerWidth + 1, 'connected mobile view has no page-level horizontal overflow');
      assert.ok(mobileLayout.rootRight <= mobileLayout.innerWidth + 1, 'connected mobile health root fits the viewport');
      assert.equal(mobileLayout.rowCount, 40);
      scenario.mobile = mobileLayout;
      await shot(mobile, 'v7-p106-plugin-health-connected-mobile.png');
      await mobileContext.close();

      // Discover → real read-only Git status action against the approved temp
      // repo. This is the ONE live local scoped action re-run by this E2E.
      await page.locator('[data-plugin-tab="discover"]').click();
      await page.waitForSelector('#v3-plugin-discover-host', { state: 'visible', timeout: 30000 });
      await page.waitForSelector('#v3-plugin-discover-host [data-pd-action="primary"][data-plugin-id="git"][data-pd-intent="invoke"]', { state: 'visible', timeout: 30000 });
      const actionResponsePromise = page.waitForResponse((res) => res.url().includes('/api/v1/plugins/git/action') && res.request().method() === 'POST', { timeout: 15000 });
      await page.locator('#v3-plugin-discover-host [data-pd-action="primary"][data-plugin-id="git"]').click();
      const actionResponse = await actionResponsePromise;
      assert.equal(actionResponse.status(), 200, 'real Git status action HTTP status');
      const actionBody = await actionResponse.json();
      assert.equal(actionBody.ok, true, 'real Git status action returned ok:true');
      await page.waitForFunction(() => (document.querySelector('#v3-toast')?.textContent || '').includes('Read-only plugin action completed.'), null, { timeout: 10000 });
      scenario.gitAction = { route: 'POST /api/v1/plugins/git/action', actionId: 'status', http: 200, ok: actionBody.ok, scoped: 'read-only status in approved temp repo' };
      await settleNetwork(page);
      await page.waitForSelector('[data-plugin-tab="health"]', { state: 'visible', timeout: 30000 });
      await page.locator('[data-plugin-tab="health"]').click();
      await page.waitForSelector('[data-plugin-health-root]', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => document.querySelectorAll('article.ph-row[data-plugin-health-id]').length === 40 && !document.querySelector('[data-plugin-health-loading]') && !document.querySelector('[data-plugin-health-refreshing]'), null, { timeout: 30000 });
      await settleNetwork(page);
      const after = await readHealth(page);
      const gitAfter = after.rows.find((entry) => entry.id === 'git');
      assert.ok(/last successful operation/i.test(gitAfter.text), 'Last successful operation fact is rendered for Git');
      assert.ok(gitAfter.text.includes('Read-only plugin action completed.'), 'Health Center reflects the real successful scoped operation');
      assert.ok(!gitAfter.text.includes('no successful operation history'), 'a known success is not replaced with Unknown');
      scenario.afterGitAction = {
        gitState: gitAfter.state,
        lastSuccessVisible: gitAfter.text.includes('Read-only plugin action completed.'),
        liveVerifiedRowsUnchanged: after.liveRows,
      };
      assert.equal(after.liveRows, 5, 'action + connection fixtures never raise live verification');
      const gitRow = page.locator('article.ph-row[data-plugin-health-id="git"]');
      await gitRow.scrollIntoViewIfNeeded();
      await shot(page, 'v7-p106-plugin-health-git-success-desktop.png');

      scenario.errors = bucket;
      assert.deepEqual(bucket.page, [], 'no page errors in connected scenario');
      assert.deepEqual(bucket.failed, [], 'no request failures in connected scenario');
      assert.deepEqual(bucket.console, [], 'no console errors in connected scenario');
      assert.deepEqual(bucket.server, [], 'no 4xx/5xx responses in connected scenario');
      scenario.ok = true;
      scenario.finishedAt = new Date().toISOString();

      await context.close();
      await closeServer(server);
      runtime.db.close();
      if (typeof idp.close === 'function') await idp.close();
    }

    evidence.ok = true;
    writeEvidence();
  } catch (error) {
    evidence.error = String(error && error.stack ? error.stack : error);
    writeEvidence();
    throw error;
  } finally {
    for (const context of contexts) { try { await context.close(); } catch { /* best effort */ } }
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
    for (const server of servers) { try { await closeServer(server); } catch { /* best effort */ } }
    for (const runtime of runtimes) { try { runtime.db.close(); } catch { /* best effort */ } }
    for (const idp of idps) { try { if (typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ } }
    for (const dir of tempDirs) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
