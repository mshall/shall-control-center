// V6.5 Settings → Models — opt-in live Chromium E2E against an isolated temp
// runtime with the real auth gate and the gated loopback test identity provider.
//
// Default test runs skip this. Run it explicitly:
//
//   SHALL_V65_MODELS_MARKETPLACE_E2E=1 \
//   SHALL_V65_MODELS_MARKETPLACE_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V65_MODELS_MARKETPLACE_E2E_EVIDENCE=reports/evidence/v65-models-marketplace-live-e2e.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-models-live-e2e.test.js
//
// What it proves with the real /v3 shell and real runtime routes (temp SQLite
// file, fresh temp data dir, dynamic loopback port, real Chromium):
//   - Settings opens on Models and auto-detects the installed Ollama models from
//     the injected runtime seam (no real Ollama daemon, no network): running
//     badge, size / quantization / digest, disabled state preserved;
//   - the installed-model role=switch toggles through the real
//     POST /api/v1/settings/models/:name/toggle route: disable → the chat model
//     selector loses the model (and invocation refuses it), enable → re-admitted;
//   - the curated marketplace search/filter work; Install calls the real
//     POST /api/v1/settings/models/install, starts the injected fake
//     `ollama pull <allowlisted>` child (NO real model download), polls the real
//     GET /api/v1/models/install/:jobId route with progress, and auto-refreshes
//     the installed list on completion;
//   - duplicate install → 409; non-allowlisted name → 400 with no spawn; a
//     failed pull shows a safe error and never echoes raw stderr;
//   - desktop 1440×900 and mobile 390×844 screenshots + evidence JSON when the
//     env paths are configured; no horizontal overflow on mobile.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V65_MODELS_MARKETPLACE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V65_MODELS_MARKETPLACE_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V65_MODELS_MARKETPLACE_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live models marketplace E2E: set SHALL_V65_MODELS_MARKETPLACE_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const AUTH_CLIENT_ID = '1234567890-w65models.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w65-models-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V65 Models Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w65-models-live-owner', email: 'w65-models-owner@example.invalid', email_verified: true,
  name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w65-models-owner.png',
});
const MIB = 1024 ** 2;
const QWEN = 'qwen2.5:0.5b';
const QWEN3 = 'qwen3:0.6b';
const GEMMA = 'gemma3:270m';
// W869: runtime storage admission is default-on for model installs. Inject the
// same trusted deterministic snapshot/inventory seams as the default test file
// so this opt-in live E2E never depends on the host's real model directory.
const GIB = 1024 ** 3;
const HEALTHY_STORAGE_ADMISSION = Object.freeze({
  storageAdmissionSnapshot: Object.freeze({ totalBytes: 1024 * GIB, freeBytes: 500 * GIB }),
  storageAdmissionInventory: Object.freeze({
    categories: Object.freeze({ 'local-ai-models': Object.freeze({ bytes: 1 * GIB, measured: true }) }),
  }),
});

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitForNode(predicate, { timeout = 5000, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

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

// Same w76/w84 identity link helper used by the other signed-in live probes.
async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w65-models-live-e2e-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w65-models-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w65-models-live-e2e-verified-identity' },
  });
}

test('V6.5 models marketplace live E2E — signed-in Chromium: auto-detect, toggle + selector, curated install progress, desktop + mobile', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w65-models-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const evidence = {
    kind: 'v65-models-marketplace-live-e2e', startedAt, finishedAt: null, ok: false, envGated: true, defaultSkipped: true,
    runtime: { mode: 'temp SQLite file + fresh temp data dir + dynamic loopback port', port: null, schedulerStarted: false },
    seams: 'createApp({ ollamaRuntime: injected runtime state, modelInstallerSpawn: injected fake child process }) — no real Ollama daemon, no real `ollama pull`, no network download',
    authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({ authTestIdp: loopback })',
    checks: {}, screenshots: [], consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], apiCalls: [],
    limits: [
      'Headless Chromium only (desktop 1440×900 + mobile 390×844 viewport emulation); no physical phone, screen reader or native WKWebView pass.',
      'Ollama itself is the public createApp({ ollamaRuntime }) seam with mutable in-memory state, and the installer is the createApp({ modelInstallerSpawn }) seam: the app fills the model name from its fixed curated allowlist and spawns `ollama pull <name>` via that seam, but no real download/daemon/real network is used.',
      'Screenshots are viewport captures of the real /v3 shell when a screenshot directory is configured; no pixel-diff baseline is claimed.',
      'Pre-existing baseline: the existing Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in this temp runtime without an update root. Those known responses (count recorded) are excluded from the zero-unexpected-error assertion; this feature adds no such call.',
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
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-models-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    // In-memory Ollama runtime seam: mutable installed / running state.
    const fakeRuntimeState = {
      installed: [
        { name: QWEN, sizeBytes: 397 * MIB, quantization: 'Q4_K_M', digest: 'sha256:aaaa1111bbbb2222cccc3333', modifiedAt: '2026-12-21T10:00:00.000Z', details: { family: 'qwen2', parameterSize: '494M' } },
        { name: 'nomic-embed-text', sizeBytes: 274 * MIB, quantization: 'F16', digest: 'sha256:embed4444', modifiedAt: '2026-12-20T09:00:00.000Z' },
      ],
      running: [{ name: QWEN, sizeBytes: 397 * MIB }],
      health: { ok: true, version: '0.40.18', runtimeStatus: 'running' },
      calls: [],
    };
    const fakeRuntime = {
      endpoint: 'http://127.0.0.1:11434',
      health: async () => { fakeRuntimeState.calls.push('health'); return fakeRuntimeState.health; },
      listInstalledModels: async () => { fakeRuntimeState.calls.push('list'); return fakeRuntimeState.installed; },
      runningModels: async () => { fakeRuntimeState.calls.push('running'); return fakeRuntimeState.running; },
    };
    const fakeSpawns = [];
    const fakeSpawn = (bin, args, opts) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 5100 + fakeSpawns.length;
      fakeSpawns.push({ bin, args, opts, child });
      return child;
    };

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
    runtime = createApp({
      dbPath: join(tempBase, 'models-e2e.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp,
      ollamaRuntime: fakeRuntime, modelInstallerSpawn: fakeSpawn,
      ...HEALTHY_STORAGE_ADMISSION,
    });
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
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.pathname.startsWith('/api/v1/settings/models') || u.pathname.startsWith('/api/v1/models/install/')) {
        evidence.apiCalls.push(`${req.method()} ${u.pathname}`);
      }
    });

    const shot = async (name) => {
      if (!screenshotDir) return null;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
      return name;
    };
    const scrollTop = () => page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      if (view) { view.style.scrollBehavior = 'auto'; view.scrollTop = 0; }
      window.scrollTo(0, 0);
    });
    const viewState = () => page.evaluate(() => ({
      runtimeText: document.querySelector('#v3-settings-models-runtime')?.innerText || '',
      installedText: document.querySelector('#v3-settings-models-installed')?.innerText || '',
      installedNames: [...document.querySelectorAll('[data-installed-model]')].map((el) => el.getAttribute('data-installed-model')),
      qwenChecked: document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('aria-checked') ?? null,
      qwenRole: document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('role') ?? null,
      qwenLabel: document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('aria-label') ?? null,
      qwenRunning: Boolean(document.querySelector('[data-installed-model="qwen2.5:0.5b"] [data-model-running="1"]')),
      marketplaceCount: document.querySelectorAll('[data-marketplace-model]').length,
      qwenMarketState: document.querySelector('[data-marketplace-model="qwen2.5:0.5b"]')?.getAttribute('data-model-state') ?? null,
      qwen3MarketState: document.querySelector('[data-marketplace-model="qwen3:0.6b"]')?.getAttribute('data-model-state') ?? null,
      canonicalSections: document.querySelectorAll('[data-settings-section]').length,
      localModelsSections: document.querySelectorAll('[data-settings-section="local-models"]').length,
      modelSearchValue: document.querySelector('#v3-model-marketplace-search')?.value ?? null,
      modelOptions: [...document.querySelectorAll('#v3-model option')].map((option) => option.value),
      navLocalModels: Boolean(document.querySelector('[data-settings-nav="local-models"]')),
    }));

    // ------------------------------------------------------------------
    // 1. Sign in via the real auth landing → gated loopback IdP.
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
    evidence.checks.signIn = { signedIn: true, workspaceIdFromRoute: ws };

    // ------------------------------------------------------------------
    // 2. Open Settings → Models: auto-detect installed models.
    // ------------------------------------------------------------------
    const callsBeforeOpen = evidence.apiCalls.length;
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-models', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-installed-model="qwen2.5:0.5b"]', { state: 'visible', timeout: 30000 });
    await settleNetwork(page);
    await scrollTop();

    const openedCalls = evidence.apiCalls.slice(callsBeforeOpen);
    assert.ok(openedCalls.some((line) => line === 'GET /api/v1/settings/models'), `opening Settings must auto-fetch GET /api/v1/settings/models; saw ${JSON.stringify(openedCalls)}`);
    const initial = await viewState();
    assert.match(initial.runtimeText, /Ollama running/);
    assert.match(initial.runtimeText, /0\.40\.18/);
    assert.match(initial.runtimeText, /2 installed model\(s\) detected/);
    assert.deepEqual(initial.installedNames.sort(), ['nomic-embed-text', QWEN]);
    assert.equal(initial.qwenRole, 'switch', 'installed model toggle is a real role=switch button');
    assert.equal(initial.qwenChecked, 'true');
    assert.equal(initial.qwenRunning, true, 'running indicator comes from the injected runtime list');
    assert.match(initial.installedText, /Q4_K_M/);
    assert.match(initial.installedText, /sha256:aaaa1111/);
    assert.match(initial.installedText, /397 MB/);
    assert.equal(initial.qwenMarketState, 'installed');
    assert.equal(initial.qwen3MarketState, 'available');
    assert.equal(initial.marketplaceCount, 10, 'curated allowlist renders all 10 entries');
    assert.equal(initial.canonicalSections, 15, 'the canonical 15 settings sections stay intact');
    assert.equal(initial.localModelsSections, 1, 'local-models section renders exactly once');
    assert.equal(initial.navLocalModels, true, 'local-models remains in the Settings sidebar nav');
    assert.ok(initial.modelOptions.some((value) => /m_/.test(value)), 'chat selector has options for enabled local models');
    evidence.checks.autoDetect = {
      autoFetchedOnOpen: true, runtime: initial.runtimeText.replace(/\s+/g, ' ').trim(),
      installed: initial.installedNames, runningIndicator: initial.qwenRunning,
      quantizationShown: /Q4_K_M/.test(initial.installedText), digestShown: /sha256:aaaa1111/.test(initial.installedText),
      marketplaceCards: initial.marketplaceCount, canonicalSections: initial.canonicalSections,
      openApiCalls: openedCalls,
    };

    await page.evaluate(() => document.querySelector('#v3-settings-models')?.scrollIntoView({ block: 'start' }));
    await sleep(150);
    await shot('v65-models-marketplace-desktop-installed.png');

    // ------------------------------------------------------------------
    // 3. Disable via the role=switch → API lifecycle + chat selector exclude → enable re-admit.
    // ------------------------------------------------------------------
    const modelsBefore = await page.evaluate(async () => (await (await fetch('/api/v1/models')).json()).models);
    const qwenModelId = modelsBefore.find((model) => model.source === 'ollama' && model.identifier === 'qwen2.5:0.5b')?.id;
    assert.ok(qwenModelId, 'qwen model row id present after auto-detect upsert');
    assert.equal(modelsBefore.find((model) => model.id === qwenModelId).lifecycle, 'active');
    assert.ok(initial.modelOptions.includes(qwenModelId), 'enabled model is in the chat model selector');

    await page.locator('[data-model-toggle="qwen2.5:0.5b"]').click();
    await page.waitForFunction(() => document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 15000 });
    await page.waitForFunction((id) => ![...document.querySelectorAll('#v3-model option')].some((option) => option.value === id), qwenModelId, { timeout: 15000 });
    const disabledState = await viewState();
    assert.equal(disabledState.qwenChecked, 'false');
    assert.equal(disabledState.qwenLabel, 'Enable qwen2.5:0.5b');
    assert.match(disabledState.installedText, /Disabled/);
    assert.equal(disabledState.qwenMarketState, 'installed-disabled');
    assert.ok(!disabledState.modelOptions.includes(qwenModelId), 'disabled model is excluded from the chat model selector');
    const disabledApi = await page.evaluate(async () => {
      const settings = await (await fetch('/api/v1/settings/models')).json();
      const catalog = await (await fetch('/api/v1/models')).json();
      return {
        row: settings.installed.find((model) => model.name === 'qwen2.5:0.5b'),
        catalogRow: catalog.models.find((model) => model.identifier === 'qwen2.5:0.5b'),
      };
    });
    assert.equal(disabledApi.row.enabled, false);
    assert.equal(disabledApi.row.lifecycle, 'disabled');
    assert.equal(disabledApi.catalogRow.lifecycle, 'disabled', 'the persisted catalog lifecycle is disabled');
    // Invocation refuses the disabled id (no silent substitution).
    const disabledInvocation = await page.evaluate(async (modelId) => {
      const project = await (await fetch('/api/v1/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: new URLSearchParams(location.search).get('workspaceId'), name: 'Models E2E project', kind: 'greenfield' }) })).json();
      const res = await fetch('/api/v1/prompts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.project.id, promptText: 'models e2e disabled invocation probe', mode: 'ask', queueOnly: true, modelId }) });
      return { status: res.status, body: await res.json() };
    }, qwenModelId);
    assert.equal(disabledInvocation.status, 400);
    assert.equal(disabledInvocation.body.code, 'model/unsupported');
    assert.match(disabledInvocation.body.error, /no automatic substitution/i);
    evidence.checks.toggleDisable = {
      ariaChecked: 'false', lifecycle: disabledApi.row.lifecycle, excludedFromSelector: true,
      invocationStatus: disabledInvocation.status, invocationCode: disabledInvocation.body.code,
    };
    await page.locator('#v3-settings-models').scrollIntoViewIfNeeded();
    await shot('v65-models-marketplace-desktop-disabled.png');

    await page.locator('[data-model-toggle="qwen2.5:0.5b"]').click();
    await page.waitForFunction(() => document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 15000 });
    await page.waitForFunction((id) => [...document.querySelectorAll('#v3-model option')].some((option) => option.value === id), qwenModelId, { timeout: 15000 });
    const enabledState = await viewState();
    assert.equal(enabledState.qwenChecked, 'true');
    assert.ok(enabledState.modelOptions.includes(qwenModelId), 're-enabled model returns to the chat model selector');
    const enabledApi = await page.evaluate(async () => (await (await fetch('/api/v1/settings/models')).json()).installed.find((model) => model.name === 'qwen2.5:0.5b'));
    assert.equal(enabledApi.enabled, true);
    assert.equal(enabledApi.lifecycle, 'active');
    evidence.checks.toggleEnable = { ariaChecked: 'true', lifecycle: enabledApi.lifecycle, readmittedToSelector: true };

    // Auto-detect/refresh must not re-enable a disabled model: disable, refresh, still disabled, then re-enable.
    await page.locator('[data-model-toggle="qwen2.5:0.5b"]').click();
    await page.waitForFunction(() => document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 15000 });
    await page.locator('#v3-sync-local-models').click();
    await page.waitForFunction(() => (document.querySelector('#v3-toast')?.textContent || '').includes('Detected'), null, { timeout: 15000 });
    const afterRefresh = await viewState();
    assert.equal(afterRefresh.qwenChecked, 'false', 'auto-detect/sync preserves the disabled state');
    await page.locator('[data-model-toggle="qwen2.5:0.5b"]').click();
    await page.waitForFunction(() => document.querySelector('[data-model-toggle="qwen2.5:0.5b"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 15000 });
    evidence.checks.syncPreservesDisabled = true;

    // ------------------------------------------------------------------
    // 4. Marketplace search + filter.
    // ------------------------------------------------------------------
    await page.locator('#v3-model-marketplace-search').fill('embed');
    await page.waitForFunction(() => document.querySelectorAll('[data-marketplace-model]').length === 1, null, { timeout: 10000 });
    assert.equal(await page.locator('[data-marketplace-model]').getAttribute('data-marketplace-model'), 'nomic-embed-text');
    await page.locator('#v3-model-marketplace-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('[data-marketplace-model]').length === 10, null, { timeout: 10000 });
    await page.locator('#v3-model-marketplace-filter').selectOption('embedding');
    await page.waitForFunction(() => document.querySelectorAll('[data-marketplace-model]').length === 1, null, { timeout: 10000 });
    assert.equal(await page.locator('[data-marketplace-model]').getAttribute('data-marketplace-model'), 'nomic-embed-text');
    await page.locator('#v3-model-marketplace-filter').selectOption('chat');
    await page.waitForFunction(() => document.querySelectorAll('[data-marketplace-model]').length === 9, null, { timeout: 10000 });
    await page.locator('#v3-model-marketplace-filter').selectOption('all');
    await page.waitForFunction(() => document.querySelectorAll('[data-marketplace-model]').length === 10, null, { timeout: 10000 });
    evidence.checks.searchFilter = { searchEmbed: 1, filterEmbedding: 1, filterChat: 9, clearedToAll: 10 };

    // ------------------------------------------------------------------
    // 5. Curated install: fake spawn → progress polling → auto-refresh.
    // ------------------------------------------------------------------
    assert.equal(fakeSpawns.length, 0, 'nothing has spawned before Install');
    await page.locator('[data-marketplace-model="qwen3:0.6b"] [data-model-install]').click();
    await waitForNode(() => fakeSpawns.length === 1, { label: 'installer spawn after clicking Install' });
    assert.deepEqual(fakeSpawns[0].args, ['pull', QWEN3], 'allowlisted curated name is passed directly to ollama pull');
    assert.ok(!fakeSpawns[0].args.some((arg) => /hf\.co/i.test(arg)), 'curated install never uses an hf.co path');
    evidence.checks.installSpawn = { args: fakeSpawns[0].args, optionStdio: fakeSpawns[0].opts?.stdio };

    await page.waitForSelector('[data-marketplace-model="qwen3:0.6b"] [role="progressbar"]', { state: 'visible', timeout: 10000 });
    fakeSpawns[0].child.stdout.emit('data', Buffer.from('pulling 123 35%\r'));
    await page.waitForFunction(() => document.querySelector('[data-marketplace-model="qwen3:0.6b"] [role="progressbar"]')?.getAttribute('aria-valuenow') === '35', null, { timeout: 15000 });
    const progressText = await page.locator('[data-marketplace-model="qwen3:0.6b"]').innerText();
    assert.match(progressText, /Pulling qwen3:0\.6b — 35%/);
    evidence.checks.installProgress = { observedPercent: 35, progressbar: true };

    // Duplicate install while running → 409 with the existing jobId (no second spawn).
    const duplicate = await page.evaluate(async () => {
      const res = await fetch('/api/v1/settings/models/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'qwen3:0.6b' }) });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.code, 'models/install-running');
    assert.ok(duplicate.body.jobId);
    assert.equal(fakeSpawns.length, 1, 'duplicate install did not spawn again');
    // Non-allowlisted name → 400, no spawn.
    const forbidden = await page.evaluate(async () => {
      const res = await fetch('/api/v1/settings/models/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'hf.co/evil/not-curated:latest' }) });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(forbidden.status, 400);
    assert.equal(forbidden.body.code, 'models/not-allowlisted');
    assert.equal(fakeSpawns.length, 1, 'non-allowlisted name never spawns');
    evidence.checks.installGuards = { duplicateStatus: 409, nonAllowlistedStatus: 400, spawnsStill: 1 };

    // Completion: Ollama now reports the installed model; close the fake child
    // successfully → polling observes done → UI auto-refreshes the installed list.
    fakeRuntimeState.installed.push({ name: QWEN3, sizeBytes: 523 * MIB, quantization: 'Q8_0', digest: 'sha256:qwen3new', modifiedAt: '2026-12-22T10:05:00.000Z' });
    fakeSpawns[0].child.stdout.emit('data', Buffer.from('success\n'));
    fakeSpawns[0].child.emit('close', 0);
    await page.waitForFunction(() => Boolean(document.querySelector('[data-installed-model="qwen3:0.6b"]')), null, { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('[data-marketplace-model="qwen3:0.6b"]')?.getAttribute('data-model-state') === 'installed', null, { timeout: 15000 });
    await page.waitForFunction(() => !document.querySelector('[data-marketplace-model="qwen3:0.6b"] [role="progressbar"]'), null, { timeout: 10000 });
    const afterInstall = await viewState();
    assert.ok(afterInstall.installedNames.includes(QWEN3), 'completion auto-refreshed the installed list');
    assert.equal(afterInstall.qwen3MarketState, 'installed');
    assert.match(afterInstall.installedText, /Q8_0/);
    assert.match(afterInstall.installedText, /sha256:qwen3new/);
    await settleNetwork(page);
    evidence.checks.installComplete = {
      installedNames: afterInstall.installedNames, marketplaceState: afterInstall.qwen3MarketState,
      installJobPolls: evidence.apiCalls.filter((line) => /^GET \/api\/v1\/models\/install\//.test(line)).length,
      installedAutoRefreshed: true,
    };
    await page.locator('#v3-settings-models').scrollIntoViewIfNeeded();
    await shot('v65-models-marketplace-desktop-installed-qwen3.png');

    // ------------------------------------------------------------------
    // 6. Failure path: safe error in the UI, raw stderr never rendered or returned.
    // ------------------------------------------------------------------
    await page.locator('[data-marketplace-model="gemma3:270m"] [data-model-install]').click();
    await waitForNode(() => fakeSpawns.length === 2, { label: 'second installer spawn for failure path' });
    fakeSpawns[1].child.stderr.emit('data', Buffer.from('error: unauthorized /Users/private/secret-token-xyz\n'));
    fakeSpawns[1].child.emit('close', 2);
    await page.waitForFunction(() => (document.querySelector('[data-model-install-error="gemma3:270m"]')?.innerText || '').includes('Ollama pull failed (exit 2)'), null, { timeout: 15000 });
    const failureText = await page.locator('[data-marketplace-model="gemma3:270m"]').innerText();
    assert.match(failureText, /Install failed: Ollama pull failed \(exit 2\)/);
    assert.ok(!failureText.includes('secret-token-xyz'), 'raw stderr is not rendered');
    const failureApi = await page.evaluate(async () => (await (await fetch('/api/v1/settings/models')).json()).jobs.find((job) => job.name === 'gemma3:270m' && job.status === 'failed'));
    assert.ok(failureApi, 'failed job appears in the settings jobs view');
    assert.ok(!JSON.stringify(failureApi).includes('secret-token-xyz'), 'settings jobs view never exposes raw stderr');
    evidence.checks.installFailure = { safeErrorShown: true, rawStderrLeaked: false };
    await shot('v65-models-marketplace-desktop-install-failure.png');

    // ------------------------------------------------------------------
    // 7. Mobile 390×844: models card still readable, no horizontal overflow.
    // ------------------------------------------------------------------
    await page.waitForFunction(() => document.querySelector('#v3-toast')?.hidden === true, null, { timeout: 6000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await page.evaluate(() => document.querySelector('#v3-settings-models')?.scrollIntoView({ block: 'start' }));
    await sleep(150);
    const mobile = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      settingsViewScrollWidth: document.querySelector('#v3-view')?.scrollWidth ?? 0,
      modelsCardWidth: document.querySelector('#v3-settings-models')?.getBoundingClientRect().width ?? 0,
      navToggleVisible: Boolean(document.querySelector('#v3-settings-nav-toggle') && getComputedStyle(document.querySelector('#v3-settings-nav-toggle')).display !== 'none'),
    }));
    assert.ok(mobile.docScrollWidth <= mobile.innerWidth + 1, `mobile doc overflow: ${JSON.stringify(mobile)}`);
    assert.ok(mobile.bodyScrollWidth <= mobile.innerWidth + 1, `mobile body overflow: ${JSON.stringify(mobile)}`);
    assert.ok(mobile.modelsCardWidth > 200 && mobile.modelsCardWidth <= mobile.innerWidth, `models card fits mobile: ${JSON.stringify(mobile)}`);
    await shot('v65-models-marketplace-mobile.png');
    evidence.checks.mobile = mobile;

    // ------------------------------------------------------------------
    // 8. Error hygiene: only the known pre-existing updates-status 503 baseline.
    // ------------------------------------------------------------------
    const baselineUpdates = evidence.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
    // These three 4xx responses are deliberately triggered by this test:
    //   - 400 /api/v1/prompts: invoking the disabled model id is refused;
    //   - 409 /api/v1/settings/models/install: duplicate install while running;
    //   - 400 /api/v1/settings/models/install: non-allowlisted name refused.
    const intentional = evidence.serverErrors.filter((line) => /^400 .*\/api\/v1\/prompts$/.test(line)
      || /^409 .*\/api\/v1\/settings\/models\/install$/.test(line)
      || /^400 .*\/api\/v1\/settings\/models\/install$/.test(line));
    assert.equal(intentional.length, 3, `expected the three intentional 4xx responses; saw ${JSON.stringify(evidence.serverErrors)}`);
    const unexpectedServer = evidence.serverErrors.filter((line) => !baselineUpdates.includes(line) && !intentional.includes(line));
    const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
    const allowedConsole = new Set([
      baselineConsole,
      'Failed to load resource: the server responded with a status of 400 (Bad Request)',
      'Failed to load resource: the server responded with a status of 409 (Conflict)',
    ]);
    const unexpectedConsole = evidence.consoleErrors.filter((text) => !allowedConsole.has(text));
    assert.deepEqual(unexpectedServer, [], 'no unexpected failed HTTP responses during the run');
    assert.deepEqual(unexpectedConsole, [], 'no unexpected browser console errors');
    assert.ok(evidence.consoleErrors.length <= baselineUpdates.length + intentional.length, 'the only console errors correspond to the known baseline 503s and the intentional 4xx probes');
    assert.deepEqual(evidence.pageErrors, [], 'no page errors');
    assert.deepEqual(evidence.requestFailures, [], 'no failed requests');
    evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
    evidence.checks.intentional4xx = intentional.length;

    evidence.ok = true;
    writeEvidence();
  } finally {
    try { await browser?.close?.(); } catch { /* closed */ }
    try { await idp?.close?.(); } catch { /* closed */ }
    try { await new Promise((resolveClose) => server?.close?.(resolveClose)); } catch { /* closed */ }
    try { await runtime?.scheduler?.stop?.(); } catch { /* not started */ }
    try { runtime?.db?.close?.(); } catch { /* closed */ }
    if (tempBase) rmSync(tempBase, { recursive: true, force: true });
    for (const [key, value] of savedShallEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (!evidence.ok) writeEvidence();
  }
});
