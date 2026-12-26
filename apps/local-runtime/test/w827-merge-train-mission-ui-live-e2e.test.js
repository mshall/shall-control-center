// W827 — opt-in live Chromium smoke for the read-only merge-train Mission view
// inside the real Settings → V7 Mission Control panel.
//
// Run explicitly (default is skipped):
//   SHALL_W827_MERGE_TRAIN_UI_E2E=1 \
//   SHALL_W827_MERGE_TRAIN_UI_E2E_SCREENSHOT_DIR=reports/evidence/merge-train-mission-ui-r237 \
//   SHALL_W827_MERGE_TRAIN_UI_E2E_EVIDENCE=reports/evidence/merge-train-mission-ui-r237/live-smoke.json \
//   node --test apps/local-runtime/test/w827-merge-train-mission-ui-live-e2e.test.js
//
// Scope: a fresh temp in-memory runtime + temp data dir + dynamic loopback port
// + the existing gated loopback test identity provider. The w826-owned
// `/api/v1/v7/local-ci/merge-train/mission-view` route is not in this worktree
// yet, so the browser request is answered by a Playwright route with a
// SYNTHETIC view built by the real w823 projection module. Nothing is written
// to the app database for this view; no production data/provider/network is
// involved and no mutation route is called. This is a bounded UI live smoke,
// not a full L4 run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMergeTrainMissionView,
  MERGE_TRAIN_PENDING_SEAL_SCHEMA,
} from '../../../packages/shall-product/src/mergeTrainMissionView.js';

const RUN_LIVE = process.env.SHALL_W827_MERGE_TRAIN_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W827_MERGE_TRAIN_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W827_MERGE_TRAIN_UI_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W827 merge-train Mission view smoke: set SHALL_W827_MERGE_TRAIN_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w827mt.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w827-mission-view-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W827 Merge Train View Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w827-merge-train-view-owner', email: 'w827-merge-train-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w827-owner.png',
});

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha = (c) => c.repeat(40);
const digest = (c) => `sha256:${c.repeat(64)}`;

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitFor(predicate, label, tries = 150) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await sleep(100);
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w827-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w827-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w827-live-verified-identity' },
  });
}

// Synthetic, content-free status payload, projected by the real w823 module.
function syntheticView(nowIso) {
  const nowMs = Date.parse(nowIso);
  const approvedAt = new Date(nowMs - 10 * 60 * 1000).toISOString();
  const expiresAt = new Date(nowMs + 20 * 60 * 1000).toISOString();
  const raw = {
    ok: true, schema: 'shall.v7Lifecycle.mergeTrain.status.v1', version: 1,
    configured: true, missingProducers: [], localCIMergeGateMode: 'governed',
    mergeTrainGate: 'w781-governed-always', evidenceGatePolicy: 'governed',
    queueDigest: digest('a'),
    queues: [{
      key: '/tmp/w827-live/repo#main',
      target: { repository: '/tmp/w827-live/repo', targetBranch: 'main' },
      baseSha: sha('1'), baseGeneration: 2, seq: 3,
      candidateOrder: ['cand_q', 'cand_c', 'cand_a'],
      candidates: [
        { candidateId: 'cand_q', status: 'queued', candidateSha: sha('2') },
        { candidateId: 'cand_c', status: 'conflict', candidateSha: sha('4'), reason: 'base_moved' },
        { candidateId: 'cand_a', status: 'integrated', candidateSha: sha('2'), integratedSha: sha('3') },
      ],
    }],
    composedReview: {
      required: 'owner-explicit-exact-queue-state',
      latest: {
        authorizationId: 'mtrev_w827_synthetic', actorUserId: 'u_owner',
        queueDigest: digest('a'), approvedAt, expiresAt, candidateIds: ['cand_a'],
      },
    },
    deliveryEvidence: {
      requiredForGovernedDelivery: true,
      latest: {
        authorizationId: 'mtevd_w827_synthetic', reviewAuthorizationId: 'mtrev_w827_synthetic',
        queueDigest: digest('a'), approvedAt, expiresAt, candidateIds: ['cand_a'],
        criterionMappingCount: 2, negativeControlCount: 3,
      },
    },
    lastRun: {
      at: approvedAt,
      train: {
        status: 'completed', rounds: 1, ciRuns: 1, mergedCandidates: ['cand_a'],
        isolatedCandidates: [], lastAttemptedTrainId: 'mtrain_w827_synthetic',
      },
      candidates: [{ candidateId: 'cand_a', disposition: 'merged' }],
      delivered: [{ runId: 'lr_w827', candidateId: 'cand_a', integratedSha: sha('3') }],
      deliveryPending: [], blockedRuns: [], idempotent: false,
    },
  };
  const seal = {
    schema: MERGE_TRAIN_PENDING_SEAL_SCHEMA,
    pendingId: 'mtpend_w827_synthetic', status: 'pending',
    repository: '/tmp/w827-live/repo', targetBranch: 'main',
    authorizationId: 'mtevd_w827_synthetic', reviewAuthorizationId: 'mtrev_w827_synthetic',
    actorUserId: 'u_owner', policyDigest: digest('b'), configDigest: digest('c'),
    suiteId: 'suite_w827', queueDigestBefore: digest('a'), baseSha: sha('1'),
    trainId: 'mtrain_w827_synthetic', round: 1, candidateId: 'cand_a', runId: 'lr_w827',
    appliedCommitSha: sha('3'), appliedTreeHash: sha('5'), parentSha: sha('1'),
    sourceCommitSha: sha('2'), sourceTreeHash: sha('6'),
    options: { marker: 'SYNTHETIC_OPTIONS_MUST_NOT_RENDER' },
    checks: [{ name: 'synthetic-check', passed: true }],
    gateCapturedAt: approvedAt, authorizationApprovedAt: approvedAt, authorizationExpiresAt: expiresAt,
  };
  const view = buildMergeTrainMissionView(raw, {
    now: nowIso,
    runSummaries: [{ runId: 'lr_w827', evidenceGate: { verdict: 'pass' } }],
    pendingSeals: [seal],
  });
  return JSON.parse(JSON.stringify(view));
}

test('W827 live Chromium smoke — signed-in owner opens Settings, sees the read-only merge-train view, Refresh stays GET-only, RTL + mobile fit', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'w827-merge-train-mission-ui-live-smoke', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W827_BRANCH || null, head: process.env.SHALL_W827_HEAD || null,
    mode: 'local-only; temp in-memory runtime; synthetic w823 view via Playwright route; no production data',
    route: '/api/v1/v7/local-ci/merge-train/mission-view',
    routeServedBy: 'playwright route fulfil with buildMergeTrainMissionView(synthetic status) — w826 route is not merged in this worktree',
    requests: [], checks: {}, screenshots: [], pageErrors: [], consoleErrors: [], serverErrors: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w827-merge-train-view-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.port = port;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = 'w827-merge-train-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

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
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };

    const view = syntheticView(new Date().toISOString());
    const envelope = { ok: true, schema: 'shall.missionControl.mergeTrainView.v1', view };
    let routeCalls = 0;
    await page.route('**/api/v1/v7/local-ci/merge-train/mission-view', async (route) => {
      const request = route.request();
      routeCalls += 1;
      evidence.requests.push({
        method: request.method(), url: request.url(),
        sameOrigin: new URL(request.url()).origin === base,
        accept: request.headers().accept || '',
        secFetchSite: request.headers()['sec-fetch-site'] || '',
      });
      if (request.method() !== 'GET') { await route.abort(); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope) });
    });
    const mergeTrainMutations = [];
    page.on('request', (request) => {
      const url = request.url();
      if (/\/api\/v1\/v7\/local-ci\/merge-train\/(?!mission-view)/.test(url)) mergeTrainMutations.push(`${request.method()} ${url}`);
    });

    // Real gated sign-in through the existing loopback test IdP.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });

    // Open the real Settings surface and the existing V7 Mission card.
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-v7-mission', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('[data-v7mt-view="1"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => routeCalls >= 1, 'mission-view request');
    const initial = await page.evaluate(() => {
      const section = document.querySelector('[data-v7m-section="mergeTrainMission"]');
      const buttons = [...section.querySelectorAll('button')].map((button) => ({
        id: button.id, type: button.getAttribute('type'), text: button.innerText.trim(),
      }));
      return {
        hasSection: Boolean(section),
        view: Boolean(section.querySelector('[data-v7mt-view="1"]')),
        readOnly: section.querySelector('[data-v7mt-readonly="true"]')?.textContent?.trim() || '',
        state: section.querySelector('[data-v7mt-view="1"]')?.getAttribute('data-v7mt-state') || '',
        buttons,
        refreshExists: Boolean(section.querySelector('#v3-v7mt-refresh')),
        candidates: [...section.querySelectorAll('[data-v7mt-candidate]')].map((el) => el.getAttribute('data-v7mt-candidate')),
        text: section.innerText,
      };
    });
    assert.equal(initial.hasSection, true, 'merge-train section is in the existing V7 Mission card');
    assert.equal(initial.view, true);
    assert.equal(initial.readOnly, 'Read-only');
    assert.equal(initial.state, 'ready');
    assert.equal(initial.buttons.length, 1, 'only the safe Refresh button is present');
    assert.equal(initial.buttons[0].id, 'v3-v7mt-refresh');
    assert.equal(initial.buttons[0].type, 'button');
    assert.equal(initial.buttons[0].text, 'Refresh');
    for (const needle of ['w781-governed-always', 'cand_q', 'cand_c', 'cand_a', 'mtpend_w827_synthetic', 'structural_only', 'Read-only']) {
      assert.ok(initial.text.includes(needle), `live DOM shows ${needle}`);
    }
    assert.equal(initial.text.includes('SYNTHETIC_OPTIONS_MUST_NOT_RENDER'), false, 'seal options never render');
    assert.equal(routeCalls, 1, 'one mission-view GET on Settings open');
    assert.equal(evidence.requests[0].method, 'GET');
    assert.equal(evidence.requests[0].sameOrigin, true);
    assert.ok(evidence.requests[0].accept.includes('application/json'));
    evidence.checks.initial = { state: initial.state, readOnly: initial.readOnly, buttons: initial.buttons, candidates: initial.candidates };

    await page.locator('[data-v7m-section="mergeTrainMission"]').scrollIntoViewIfNeeded();
    await sleep(150);
    await shot('desktop-1440-merge-train-view.png');

    // Keyboard-refresh: focus the Refresh button and press Enter → exactly one new GET.
    await page.locator('#v3-v7mt-refresh').focus();
    const beforeEnter = routeCalls;
    await page.keyboard.press('Enter');
    await waitFor(() => routeCalls > beforeEnter, 'keyboard refresh request');
    assert.equal(routeCalls, beforeEnter + 1, 'keyboard Enter on Refresh sends one new GET');
    assert.equal(evidence.requests.every((request) => request.method === 'GET'), true, 'every request is GET');

    // RTL/Arabic: switch the document language and refresh → localized section.
    await page.evaluate(() => { document.documentElement.lang = 'ar'; document.documentElement.dir = 'rtl'; });
    await page.locator('#v3-v7mt-refresh').click();
    await page.waitForSelector('[data-v7mt-render="1"][lang="ar"][dir="rtl"]', { state: 'attached', timeout: 10000 });
    const rtl = await page.evaluate(() => ({
      lang: document.querySelector('[data-v7mt-render="1"]')?.getAttribute('lang') || '',
      dir: document.querySelector('[data-v7mt-render="1"]')?.getAttribute('dir') || '',
      readOnly: document.querySelector('[data-v7mt-readonly="true"]')?.textContent?.trim() || '',
      text: document.querySelector('[data-v7m-section="mergeTrainMission"]')?.innerText || '',
    }));
    assert.equal(rtl.lang, 'ar');
    assert.equal(rtl.dir, 'rtl');
    assert.equal(rtl.readOnly, 'للقراءة فقط');
    assert.ok(rtl.text.includes('قائمة الانتظار'));
    evidence.checks.rtl = { lang: rtl.lang, dir: rtl.dir, readOnly: rtl.readOnly };
    await page.locator('[data-v7m-section="mergeTrainMission"]').scrollIntoViewIfNeeded();
    await sleep(150);
    await shot('desktop-1440-merge-train-view-rtl-ar.png');

    // Mobile 390×844: no horizontal overflow of the view or the card.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await page.locator('[data-v7m-section="mergeTrainMission"]').scrollIntoViewIfNeeded();
    const mobile = await page.evaluate(() => {
      const view = document.querySelector('#v3-view');
      const card = document.querySelector('#v3-settings-v7-mission');
      const section = document.querySelector('[data-v7m-section="mergeTrainMission"]');
      return {
        viewOverflow: view ? view.scrollWidth - view.clientWidth : 0,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        cardWidth: card?.getBoundingClientRect().width || 0,
        viewportWidth: window.innerWidth,
        sectionOverflow: section ? section.scrollWidth - section.clientWidth : 0,
      };
    });
    assert.ok(mobile.viewOverflow <= 1, `no mobile #v3-view overflow (${mobile.viewOverflow})`);
    assert.ok(mobile.docOverflow <= 1, `no mobile document overflow (${mobile.docOverflow})`);
    assert.ok(mobile.sectionOverflow <= 1, `no mobile section overflow (${mobile.sectionOverflow})`);
    assert.ok(mobile.cardWidth <= mobile.viewportWidth, 'mission card fits the phone viewport');
    evidence.checks.mobile = mobile;
    await sleep(150);
    await shot('mobile-390-merge-train-view-rtl-ar.png');

    assert.equal(mergeTrainMutations.length, 0, 'no merge-train mutation endpoint was requested');
    assert.equal(evidence.requests.every((request) => request.sameOrigin), true, 'all mission-view requests are same-origin');
    assert.equal(evidence.pageErrors.length, 0, `no page errors: ${JSON.stringify(evidence.pageErrors)}`);
    evidence.checks.requests = routeCalls;
    evidence.checks.noMutationRequests = true;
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
