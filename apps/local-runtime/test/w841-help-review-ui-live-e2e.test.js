// W841 — opt-in live Chromium smoke for the owner-only Help human review
// workspace inside the real Settings view.
//
// Run explicitly (default is skipped):
//   SHALL_W841_HELP_REVIEW_UI_E2E=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   SHALL_W841_HELP_REVIEW_UI_E2E_SCREENSHOT_DIR=reports/evidence/help-review-ui-r241/screenshots \
//   SHALL_W841_HELP_REVIEW_UI_E2E_EVIDENCE=reports/evidence/help-review-ui-r241/live-smoke.json \
//   node --test apps/local-runtime/test/w841-help-review-ui-live-e2e.test.js
//
// Scope: local-only. Temp file SQLite + fresh temp dataDir + dynamic loopback
// port + loopback test IdP (auth configured, signed-in instance owner). The
// real Help source and review store are COPIED into the temp dir and passed
// through createApp's helpSourcePath/helpReviewStorePath seams; the real
// docs/help source and docs/help/review store are only hashed (never written).
//
// The named reviewer / note / comment are explicitly SYNTHETIC TEST FIXTURES
// in a temp store. This is NOT a real human review decision and must never be
// cited as one. No external network, no production data, no credentials.
//
// What it proves: real route GET on Settings open (once) and Refresh (once),
// explicit-only article selection GET + real /api/v1/help/article EN/AR reads,
// the native checkbox gates the explicit decision POST (exact allowlist body),
// success updates from the server response, comments never change status,
// the real source/store bytes stay unchanged, Arabic RTL and mobile 390 fit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const RUN_LIVE = process.env.SHALL_W841_HELP_REVIEW_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W841_HELP_REVIEW_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W841_HELP_REVIEW_UI_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const REAL_SOURCE = join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const REAL_STORE = join(REPO_ROOT, 'docs/help/review/help-review-state.v1.json');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W841 Help review UI smoke: set SHALL_W841_HELP_REVIEW_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w841help.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w841-help-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W841 Help Review Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w841-help-live-owner',
  email: 'w841-help-live-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
  picture: 'https://example.invalid/w841-owner.png',
});
const OWNER_EMAIL_ENV = 'w841-help-live-owner@shall.test';
const NON_OWNER_USER_ID = 'u_w841_nonowner';
const NON_OWNER_NAME = 'W841 Non Owner';
const SYNTHETIC_REVIEWER = 'W841 Synthetic Reviewer';
const SYNTHETIC_NOTE = 'Synthetic live smoke — temp store only';
const SYNTHETIC_COMMENT = 'Synthetic live smoke comment — temp store only';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const fileSha = (path) => sha256Hex(readFileSync(path));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function waitFor(predicate, label, tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (await predicate()) return;
    await sleep(100);
  }
  assert.fail(`timed out waiting for ${label}`);
}
function gitLine(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}
function snapshotShallEnv() {
  return new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
}
function restoreShallEnv(saved) {
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  for (const [key, value] of saved) process.env[key] = value;
}

async function linkOwnerIdentity(runtime) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w841-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject: OWNER_USER.sub,
    idempotencyKey: `w841-live-link-${OWNER_USER.sub}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w841-live-verified-identity' },
  });
}

function createNonOwnerSession(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(NON_OWNER_USER_ID, owner.tenant_id, 'w841-nonowner@example.invalid', NON_OWNER_NAME, 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(runtime.bootstrap.orgId, NON_OWNER_USER_ID, 'engineer');
  runtime.accountMigration.ensureAccountForUser(NON_OWNER_USER_ID);
  const session = runtime.accountMigration.createSessionForUser({ userId: NON_OWNER_USER_ID });
  return { token: session.token, cookie: `shall_web_session=${session.token}` };
}

test('W841 live Chromium smoke — owner-only Help human review in Settings (temp store COPY only, synthetic fixture)', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'w841-help-review-ui-live-smoke',
    title: 'SYNTHETIC TEMP-STORE ONLY — NOT a real human review decision',
    startedAt, finishedAt: null, ok: false,
    branch: gitLine(['branch', '--show-current']), head: gitLine(['rev-parse', 'HEAD']), base: 'f4a9d120',
    mode: 'local-only; temp file SQLite + fresh temp dataDir + dynamic loopback port; loopback test IdP signed-in instance owner; temp COPIES of the real Help source and review store via helpSourcePath/helpReviewStorePath; synthetic reviewer fixture only; real docs source/store never written',
    syntheticTempStoreOnly: true,
    realHumanDecision: false,
    fixtures: { reviewer: SYNTHETIC_REVIEWER, note: SYNTHETIC_NOTE, comment: SYNTHETIC_COMMENT, label: 'synthetic test fixture — not a human reviewer' },
    scope: 'opt-in live Chromium smoke for the Settings Help human review workspace only; not a full L4 run',
    reviewHits: [], helpArticleHits: [], pageRequests: [], externalRequests: [], loopbackOtherRequests: [],
    checks: {}, screenshots: [], screenshotDigests: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let runtime = null; let server = null; let idp = null; let browser = null; let tempBase = '';
  const savedEnv = snapshotShallEnv();
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w841-help-review-live-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const tempSource = join(tempBase, 'shall-help.v1.json');
    const tempStore = join(tempBase, 'help-review-state.v1.json');
    copyFileSync(REAL_SOURCE, tempSource);
    copyFileSync(REAL_STORE, tempStore);
    evidence.temp = {
      base: tempBase,
      store: tempStore, source: tempSource,
      storeIsCopy: true, sourceIsCopy: true,
      originalStorePath: 'docs/help/review/help-review-state.v1.json',
      originalSourcePath: 'docs/help/shall-help.v1.json',
    };
    evidence.realFilesBefore = {
      sourceSha256: fileSha(REAL_SOURCE), storeSha256: fileSha(REAL_STORE),
      sourceBytes: readFileSync(REAL_SOURCE).length, storeBytes: readFileSync(REAL_STORE).length,
    };
    evidence.tempFilesBefore = { storeSha256: fileSha(tempStore), sourceSha256: fileSha(tempSource) };
    assert.equal(evidence.tempFilesBefore.storeSha256, evidence.realFilesBefore.storeSha256, 'temp store starts as an exact copy');
    assert.equal(evidence.tempFilesBefore.sourceSha256, evidence.realFilesBefore.sourceSha256, 'temp source starts as an exact copy');

    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = OWNER_EMAIL_ENV;
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;
    evidence.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally { delete process.env.SHALL_TEST_ONLY_IDP; }

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: join(dataDir, 'w841-live.db'), dataDir, autoStartScheduler: false,
      authTestIdp: idp,
      helpSourcePath: tempSource,
      helpReviewStorePath: tempStore,
    });
    const workspaceId = runtime.bootstrap?.workspaceId;
    assert.ok(workspaceId, 'bootstrap workspace exists');
    evidence.workspaceId = workspaceId;
    evidence.db = { kind: 'temp file SQLite', path: 'temp/w841-live.db', inMemory: false };

    const baseFetch = runtime.app.fetch.bind(runtime.app);
    const observedFetch = async (request, env, ctx) => {
      const url = new URL(request.url);
      const isReview = url.pathname === '/api/v1/v7/help/review' || url.pathname.startsWith('/api/v1/v7/help/review/');
      const isHelpArticle = url.pathname === '/api/v1/help/article';
      if (!isReview && !isHelpArticle) {
        const plain = await baseFetch(request, env, ctx);
        if (plain.status >= 500 && url.pathname === '/v3') {
          try { evidence.v3ErrorBody = (await plain.clone().text()).slice(0, 2000); } catch { /* ignore */ }
        }
        return plain;
      }
      let requestBody = null;
      if (request.method !== 'GET') { try { requestBody = JSON.parse(await request.clone().text()); } catch { requestBody = null; } }
      const res = await baseFetch(request, env, ctx);
      let data = null;
      try { data = JSON.parse(await res.clone().text()); } catch { data = null; }
      const common = {
        at: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search,
        status: res.status, cacheControl: res.headers.get('cache-control'),
        contentType: res.headers.get('content-type'),
        hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(request.headers.get('cookie') || ''),
        requestBody,
      };
      if (isReview) {
        evidence.reviewHits.push({
          ...common,
          responseSchema: data && data.schema ? data.schema : null,
          responseOk: data ? data.ok === true : null,
          responseCode: data && data.code ? data.code : null,
          responseMutation: data && data.mutation ? data.mutation.type : null,
          responseCounts: data && data.humanReview ? {
            critical: data.humanReview.critical, all: data.humanReview.all,
            gateReady: data.helpGate ? data.helpGate.ready === true : null,
            sourceReviewed: data.helpSource ? data.helpSource.reviewed === true : null,
            storeWritable: data.store ? data.store.writable === true : null,
          } : null,
          responseArticle: data && data.article ? {
            id: data.article.id, status: data.article.status,
            articleDigest: data.article.articleDigest,
            commentThread: Array.isArray(data.article.commentThread) ? data.article.commentThread.length : null,
          } : null,
        });
      } else {
        evidence.helpArticleHits.push({
          ...common, locale: url.searchParams.get('locale'), slug: url.searchParams.get('slug'),
          responseOk: data ? data.ok !== false : null,
          title: data && typeof data.title === 'string' ? data.title.slice(0, 160) : null,
          bodySections: data && Array.isArray(data.body) ? data.body.length : null,
        });
      }
      return res;
    };
    server = serve({ fetch: observedFetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await linkOwnerIdentity(runtime);

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('response', (r) => { if (r.status() >= 400) evidence.serverErrors.push(`${r.status()} ${r.url()}`); });
    page.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('request', (request) => {
      const url = new URL(request.url());
      const loopbackHost = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1' || url.hostname === '[::1]';
      // Never store OAuth code/state/nonce/challenge query values in evidence.
      const safeSearch = (url.origin !== base || url.pathname.startsWith('/api/v1/auth/')) && url.search ? '?[redacted-test-idp-query]' : url.search;
      evidence.pageRequests.push({ method: request.method(), path: url.pathname, search: safeSearch, sameOrigin: url.origin === base, loopback: loopbackHost });
      if (!loopbackHost) evidence.externalRequests.push(`${url.origin}${url.pathname}`);
      else if (url.origin !== base) evidence.loopbackOtherRequests.push(`${url.origin}${url.pathname}`);
    });

    const shot = async (name) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.evaluate(() => {
        const t = document.querySelector('#v3-help-review-title');
        const v = document.querySelector('#v3-view');
        if (!t || !v) return;
        v.style.scrollBehavior = 'auto';
        v.scrollTop += Math.round(t.getBoundingClientRect().top - v.getBoundingClientRect().top) - 8;
      });
      await sleep(200);
      const path = join(screenshotDir, name);
      await page.screenshot({ path });
      evidence.screenshots.push(name);
      evidence.screenshotDigests[name] = sha256Hex(readFileSync(path));
    };
    const shotAt = async (name, selector) => {
      if (!screenshotDir) return;
      mkdirSync(screenshotDir, { recursive: true });
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        const v = document.querySelector('#v3-view');
        if (!el || !v) return;
        v.style.scrollBehavior = 'auto';
        v.scrollTop += Math.round(el.getBoundingClientRect().top - v.getBoundingClientRect().top) - 8;
      }, selector);
      await sleep(250);
      const path = join(screenshotDir, name);
      await page.screenshot({ path });
      evidence.screenshots.push(name);
      evidence.screenshotDigests[name] = sha256Hex(readFileSync(path));
    };

    // Real gated sign-in through the loopback test IdP.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    evidence.checks.signedIn = true;

    // Settings via the normal route (the existing Settings surface; no new nav).
    const reviewGetHits = () => evidence.reviewHits.filter((h) => h.method === 'GET' && h.path === '/api/v1/v7/help/review');
    const reviewPostHits = () => evidence.reviewHits.filter((h) => h.method === 'POST');
    const settingsUrl = `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=settings`;
    await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-review', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-help-review-body [data-help-review-panel="source-gate"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => reviewGetHits().length >= 1, 'first real review GET');
    await sleep(1200);
    assert.equal(reviewGetHits().length, 1, 'exactly one real review GET on Settings open');
    assert.equal(reviewGetHits()[0].query, '', 'no articleId query on the initial Settings-open GET');
    assert.equal(reviewGetHits()[0].status, 200, 'real w838 route answered 200');
    assert.equal(reviewGetHits()[0].responseOk, true);
    assert.equal(reviewGetHits()[0].cacheControl, 'no-store');
    assert.equal(reviewGetHits()[0].hasSessionCookie, true, 'the real route saw the owner session cookie');
    assert.equal(reviewGetHits()[0].responseSchema, 'shall.help.review.api.v1');
    assert.equal(reviewPostHits().length, 0, 'no POST on open');
    evidence.checks.initialGet = { count: reviewGetHits().length, query: reviewGetHits()[0].query, status: reviewGetHits()[0].status };

    // No polling: after an idle window there is still exactly one review GET.
    await sleep(2000);
    assert.equal(reviewGetHits().length, 1, 'no timer-driven review GET');
    evidence.checks.noPolling = { idleWindowMs: 2000, reviewGetsAfterIdle: reviewGetHits().length };

    const initialState = await page.evaluate(() => {
      const body = document.querySelector('#v3-help-review-body');
      const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
      const counts = {};
      for (const dl of body.querySelectorAll('[data-help-review-counts]')) {
        const g = dl.getAttribute('data-help-review-counts');
        counts[g] = {};
        for (const d of dl.querySelectorAll('[data-help-review-count]')) counts[g][d.getAttribute('data-help-review-count')] = txt(d.querySelector('dd'));
      }
      const gate = body.querySelector('[data-help-review-gate-ready]');
      const reviewed = body.querySelector('[data-help-review-source-reviewed]');
      return {
        sectionPresent: Boolean(document.querySelector('#v3-help-review')),
        insideExistingSettings: Boolean(document.querySelector('#v3-view #v3-help-review')),
        text: txt(body),
        counts,
        gateReady: gate?.getAttribute('data-help-review-gate-ready'),
        gateClass: gate?.className,
        gateText: txt(gate),
        sourceReviewed: reviewed?.getAttribute('data-help-review-source-reviewed'),
        sourceReviewedText: txt(reviewed),
        storeWritable: body.querySelector('[data-help-review-store-writable]')?.getAttribute('data-help-review-store-writable'),
        storeReadonlyWarning: Boolean(body.querySelector('[data-help-review-store-readonly]')),
        criticalItems: body.querySelectorAll('[data-help-review-list="critical"] [data-help-review-queue-item]').length,
        otherItems: body.querySelectorAll('[data-help-review-list="other"] [data-help-review-queue-item]').length,
        queueItems: body.querySelectorAll('[data-help-review-queue-item]').length,
        nextArticle: body.querySelector('[data-help-review-next-article]')?.getAttribute('data-help-review-next-article'),
        reviewerOrderCount: body.querySelectorAll('[data-help-review-reviewer-order] li').length,
        decisionForms: body.querySelectorAll('[data-help-review-decision-form]').length,
        commentForms: body.querySelectorAll('[data-help-review-comment-form]').length,
        attestation: body.querySelector('#v3-help-review-attestation') ? true : false,
        errorCount: body.querySelectorAll('[data-help-review-error]').length,
        overflow: (() => { const s = document.querySelector('#v3-help-review'); const b = s.getBoundingClientRect(); return { scroll: s.scrollWidth - s.clientWidth, left: b.left, right: b.right, width: window.innerWidth }; })(),
      };
    });
    evidence.checks.initial = {
      sectionPresent: initialState.sectionPresent, insideExistingSettings: initialState.insideExistingSettings,
      counts: initialState.counts, gateReady: initialState.gateReady, gateText: initialState.gateText,
      sourceReviewed: initialState.sourceReviewed, sourceReviewedText: initialState.sourceReviewedText,
      storeWritable: initialState.storeWritable, criticalItems: initialState.criticalItems,
      otherItems: initialState.otherItems, nextArticle: initialState.nextArticle,
      reviewerOrderCount: initialState.reviewerOrderCount, decisionForms: initialState.decisionForms,
    };
    assert.equal(initialState.sectionPresent, true);
    assert.equal(initialState.insideExistingSettings, true, 'section lives inside the existing Settings view');
    assert.equal(initialState.gateReady, 'false');
    assert.equal(initialState.sourceReviewed, 'false');
    assert.equal(initialState.gateText.includes('RED · not ready'), true, 'visible RED / not-ready text');
    assert.equal(initialState.text.includes('GREEN · ready'), false, 'no green status while backend says ready:false');
    assert.equal(initialState.sourceReviewedText.includes('false · not reviewed'), true);
    assert.equal(initialState.counts.critical.total, '18');
    assert.equal(initialState.counts.critical.pending, '18');
    assert.equal(initialState.counts.critical.approved, '0');
    assert.equal(initialState.counts.critical.stale, '0');
    assert.equal(initialState.counts.critical.changesRequested, '0');
    assert.equal(initialState.counts.critical.remaining, '18');
    assert.equal(initialState.counts.all.total, '30');
    assert.equal(initialState.counts.all.pending, '30');
    assert.equal(initialState.storeWritable, 'true', 'temp copy is writable (store.writable true from the real API)');
    assert.equal(initialState.storeReadonlyWarning, false);
    assert.equal(initialState.criticalItems, 18);
    assert.equal(initialState.otherItems, 12);
    assert.equal(initialState.queueItems, 30);
    assert.equal(initialState.nextArticle, 'emergency-stop');
    assert.equal(initialState.reviewerOrderCount, 18);
    assert.equal(initialState.decisionForms, 0, 'no decision form before an article is selected');
    assert.equal(initialState.commentForms, 0);
    assert.equal(initialState.attestation, false);
    assert.equal(initialState.errorCount, 0);
    assert.ok(initialState.overflow.scroll <= 1, 'section has no horizontal scroll at 1440');
    assert.ok(initialState.overflow.right <= initialState.overflow.width + 1);
    await shot('desktop-1440-en-overview.png');

    // Select the next article from the queue: user-driven review GET with
    // ?articleId= plus the real read-only help article endpoint for EN and AR.
    await page.locator('[data-help-review-list="critical"] [data-help-review-select="emergency-stop"]').first().click();
    await waitFor(() => reviewGetHits().length >= 2 && reviewGetHits().some((h) => h.query.includes('articleId=emergency-stop')), 'article-selection review GET');
    await page.waitForSelector('[data-help-review-selected-article="emergency-stop"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => evidence.helpArticleHits.length >= 2, 'EN + AR help article GETs');
    await page.waitForFunction(() => Boolean(document.querySelector('[data-help-review-help-locale="en"][data-help-review-help-available="true"]')) && Boolean(document.querySelector('[data-help-review-help-locale="ar"][data-help-review-help-available="true"]')), null, { timeout: 30000 });
    await sleep(300);
    evidence.checks.selectionRequests = {
      reviewGets: reviewGetHits().length,
      reviewGetQueries: reviewGetHits().map((h) => h.query),
      helpArticleGets: evidence.helpArticleHits.length,
      helpArticleLocales: evidence.helpArticleHits.map((h) => h.locale),
      helpArticleStatuses: evidence.helpArticleHits.map((h) => h.status),
    };
    assert.equal(reviewGetHits().length, 2, 'article selection adds exactly one review GET');
    assert.equal(reviewPostHits().length, 0, 'selection never POSTs');
    assert.equal(evidence.helpArticleHits.length, 2, 'only EN and AR help article GETs');
    assert.deepEqual(evidence.helpArticleHits.map((h) => h.locale).sort(), ['ar', 'en']);
    assert.equal(evidence.helpArticleHits.every((h) => h.status === 200 && h.hasSessionCookie), true);

    const selectedState = await page.evaluate(() => {
      const body = document.querySelector('#v3-help-review-body');
      const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
      const rev = body.querySelector('#v3-help-review-reviewer');
      const att = body.querySelector('#v3-help-review-attestation');
      const confirm = body.querySelector('#v3-help-review-decision-submit');
      const content = body.querySelector('[data-help-review-panel="help-content"]');
      return {
        selectedId: body.querySelector('[data-help-review-selected-article]')?.getAttribute('data-help-review-selected-article'),
        status: body.querySelector('[data-help-review-article-status]')?.getAttribute('data-help-review-article-status'),
        digest: txt(body.querySelector('[data-help-review-article-digest]')),
        hasEnglishTitle: content?.innerText.includes('Emergency stop') || false,
        hasArabicTitle: content?.innerText.includes('إيقاف الطوارئ') || false,
        enAvailable: Boolean(body.querySelector('[data-help-review-help-locale="en"][data-help-review-help-available="true"]')),
        arAvailable: Boolean(body.querySelector('[data-help-review-help-locale="ar"][data-help-review-help-available="true"]')),
        enSectionCount: body.querySelectorAll('[data-help-review-help-locale="en"] [data-help-review-help-section]').length,
        arSectionCount: body.querySelectorAll('[data-help-review-help-locale="ar"] [data-help-review-help-section]').length,
        noComments: Boolean(body.querySelector('[data-help-review-no-comments]')),
        reviewerPresent: Boolean(rev),
        reviewerValue: rev?.value ?? null,
        reviewerPlaceholder: rev?.getAttribute('placeholder') ?? null,
        attestationPresent: Boolean(att),
        attestationChecked: att ? att.checked : null,
        confirmDisabled: confirm ? confirm.disabled : null,
        noteValue: body.querySelector('#v3-help-review-note')?.value ?? null,
        decisionValue: body.querySelector('#v3-help-review-decision')?.value ?? null,
        commentSubmitDisabled: body.querySelector('#v3-help-review-comment-submit')?.disabled ?? null,
        contentTextSample: txt(content).slice(0, 400),
        errors: body.querySelectorAll('[data-help-review-error]').length,
      };
    });
    evidence.checks.selected = {
      selectedId: selectedState.selectedId, status: selectedState.status,
      digestPresent: /^[0-9a-f]{64}$/.test(selectedState.digest),
      enAvailable: selectedState.enAvailable, arAvailable: selectedState.arAvailable,
      enSectionCount: selectedState.enSectionCount, arSectionCount: selectedState.arSectionCount,
      reviewerValue: selectedState.reviewerValue, reviewerPlaceholder: selectedState.reviewerPlaceholder,
      attestationChecked: selectedState.attestationChecked, confirmDisabled: selectedState.confirmDisabled,
    };
    assert.equal(selectedState.selectedId, 'emergency-stop');
    assert.equal(selectedState.status, 'pending');
    assert.equal(/^[0-9a-f]{64}$/.test(selectedState.digest), true, 'a 64-hex article digest is shown');
    assert.equal(selectedState.enAvailable, true, 'real EN help article content is shown');
    assert.equal(selectedState.arAvailable, true, 'real AR help article content is shown');
    assert.ok(selectedState.enSectionCount >= 1, 'EN help sections rendered');
    assert.ok(selectedState.arSectionCount >= 1, 'AR help sections rendered');
    assert.equal(selectedState.hasEnglishTitle, true);
    assert.equal(selectedState.hasArabicTitle, true, 'Arabic article title rendered in the RTL block');
    assert.equal(selectedState.noComments, true);
    assert.equal(selectedState.reviewerPresent, true);
    assert.equal(selectedState.reviewerValue, '', 'reviewer input is empty: not auto-filled from account/session/env');
    assert.equal(selectedState.reviewerPlaceholder, null, 'no placeholder/default reviewer value');
    assert.equal(selectedState.attestationPresent, true);
    assert.equal(selectedState.attestationChecked, false, 'human attestation defaults unchecked');
    assert.equal(selectedState.confirmDisabled, true, 'Confirm disabled until conditions are met');
    assert.equal(selectedState.noteValue, '');
    assert.equal(selectedState.decisionValue, '');
    assert.equal(selectedState.commentSubmitDisabled, true);
    assert.equal(selectedState.errors, 0);
    const expectedDigest = selectedState.digest;
    await shotAt('desktop-1440-en-article.png', '[data-help-review-selected-article="emergency-stop"]');

    // Explicit human-shaped input via the real native controls. Each action is
    // observed; none of them submits. The checkbox gates the Confirm button.
    await page.locator('#v3-help-review-reviewer').fill(SYNTHETIC_REVIEWER);
    await page.locator('#v3-help-review-decision').selectOption('approve');
    await page.locator('#v3-help-review-note').fill(SYNTHETIC_NOTE);
    let confirmDisabled = await page.locator('#v3-help-review-decision-submit').isDisabled();
    assert.equal(confirmDisabled, true, 'still disabled with reviewer+decision but attestation unchecked');
    assert.equal(reviewPostHits().length, 0, 'filling fields never POSTs');
    await page.locator('#v3-help-review-attestation').check();
    assert.equal(await page.locator('#v3-help-review-decision-submit').isDisabled(), false, 'attestation enables explicit Confirm');
    await sleep(400);
    assert.equal(reviewPostHits().length, 0, 'checking the box never auto-submits');
    await page.locator('#v3-help-review-attestation').uncheck();
    assert.equal(await page.locator('#v3-help-review-decision-submit').isDisabled(), true, 'unchecking disables again');
    await sleep(250);
    assert.equal(reviewPostHits().length, 0, 'attestation false never POSTs');
    await page.locator('#v3-help-review-attestation').check();
    assert.equal(await page.locator('#v3-help-review-decision-submit').isDisabled(), false);
    await shotAt('desktop-1440-en-form-ready.png', '[data-help-review-decision-form="1"]');

    // The one explicit click that sends the decision POST.
    await page.locator('#v3-help-review-decision-submit').click();
    await waitFor(() => reviewPostHits().some((h) => h.path === '/api/v1/v7/help/review/decisions'), 'decision POST');
    await page.waitForSelector('[data-help-review-action-notice="decision_recorded"]', { state: 'attached', timeout: 30000 });
    await sleep(400);
    const decisionPost = reviewPostHits().find((h) => h.path === '/api/v1/v7/help/review/decisions');
    evidence.checks.decisionPost = { status: decisionPost.status, requestBody: decisionPost.requestBody, responseOk: decisionPost.responseOk };
    assert.equal(decisionPost.status, 200);
    assert.equal(decisionPost.responseOk, true);
    assert.deepEqual(decisionPost.requestBody, {
      articleId: 'emergency-stop', decision: 'approve', reviewer: SYNTHETIC_REVIEWER,
      humanAttestation: true, note: SYNTHETIC_NOTE, expectedArticleDigest: expectedDigest,
    });
    assert.deepEqual(Object.keys(decisionPost.requestBody).sort(), ['articleId', 'decision', 'expectedArticleDigest', 'humanAttestation', 'note', 'reviewer']);
    assert.equal(typeof decisionPost.requestBody.humanAttestation, 'boolean');
    assert.equal(decisionPost.requestBody.humanAttestation, true);
    assert.equal(reviewPostHits().filter((h) => h.path === '/api/v1/v7/help/review/decisions').length, 1, 'exactly one decision POST');

    const afterDecision = await page.evaluate(() => {
      const body = document.querySelector('#v3-help-review-body');
      const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
      const counts = {};
      for (const dl of body.querySelectorAll('[data-help-review-counts]')) {
        counts[dl.getAttribute('data-help-review-counts')] = {};
        for (const d of dl.querySelectorAll('[data-help-review-count]')) counts[dl.getAttribute('data-help-review-counts')][d.getAttribute('data-help-review-count')] = txt(d.querySelector('dd'));
      }
      return {
        counts,
        notice: Boolean(body.querySelector('[data-help-review-action-notice="decision_recorded"]')),
        actionError: Boolean(body.querySelector('[data-help-review-action-error]')),
        status: body.querySelector('[data-help-review-article-status]')?.getAttribute('data-help-review-article-status'),
        decisionState: body.querySelector('[data-help-review-decision-state]')?.getAttribute('data-help-review-decision-state'),
        gateReady: body.querySelector('[data-help-review-gate-ready]')?.getAttribute('data-help-review-gate-ready'),
        sourceReviewed: body.querySelector('[data-help-review-source-reviewed]')?.getAttribute('data-help-review-source-reviewed'),
        gateText: txt(body.querySelector('[data-help-review-gate-ready]')),
        attestationChecked: body.querySelector('#v3-help-review-attestation')?.checked ?? null,
        reviewerValue: body.querySelector('#v3-help-review-reviewer')?.value ?? null,
        noteValue: body.querySelector('#v3-help-review-note')?.value ?? null,
        decisionValue: body.querySelector('#v3-help-review-decision')?.value ?? null,
      };
    });
    evidence.checks.afterDecision = {
      counts: afterDecision.counts, status: afterDecision.status,
      decisionState: afterDecision.decisionState, gateReady: afterDecision.gateReady,
      sourceReviewed: afterDecision.sourceReviewed, attestationChecked: afterDecision.attestationChecked,
      noteValue: afterDecision.noteValue, decisionValue: afterDecision.decisionValue,
    };
    assert.equal(afterDecision.notice, true);
    assert.equal(afterDecision.actionError, false);
    assert.equal(afterDecision.counts.critical.approved, '1', 'server response state is rendered: 1 approved');
    assert.equal(afterDecision.counts.critical.pending, '17');
    assert.equal(afterDecision.counts.critical.remaining, '17');
    assert.equal(afterDecision.counts.critical.reviewed, '1');
    assert.equal(afterDecision.counts.all.approved, '1');
    assert.equal(afterDecision.status, 'approved');
    assert.equal(afterDecision.decisionState, 'approve');
    assert.equal(afterDecision.gateReady, 'false', 'approving one article never turns the Help gate green');
    assert.equal(afterDecision.sourceReviewed, 'false', 'approving one article never sets the Help source reviewed:true');
    assert.equal(afterDecision.gateText.includes('RED · not ready'), true);
    assert.equal(afterDecision.attestationChecked, false, 'human attestation checkbox is reset after success');
    assert.equal(afterDecision.noteValue, '', 'note is cleared after success');
    assert.equal(afterDecision.decisionValue, '', 'decision select is reset after success');
    assert.equal(afterDecision.reviewerValue, SYNTHETIC_REVIEWER, 'the typed reviewer name remains (typed by the human)');
    await shot('desktop-1440-en-decision-recorded.png');

    // The TEMP store copy now holds the synthetic decision; the real store has
    // not changed (checked again at the end).
    const tempStoreAfterDecision = JSON.parse(readFileSync(tempStore, 'utf8'));
    assert.equal(tempStoreAfterDecision.articles['emergency-stop'].decision.decision, 'approve');
    assert.equal(tempStoreAfterDecision.articles['emergency-stop'].decision.reviewer, SYNTHETIC_REVIEWER);
    assert.equal(tempStoreAfterDecision.articles['emergency-stop'].decision.humanAttestation, true);
    assert.equal(tempStoreAfterDecision.articles['emergency-stop'].decision.note, SYNTHETIC_NOTE);
    assert.ok(Array.isArray(tempStoreAfterDecision.events) && tempStoreAfterDecision.events.length >= 1);
    assert.equal(fileSha(REAL_STORE), evidence.realFilesBefore.storeSha256, 'the real review store is untouched');
    assert.equal(fileSha(REAL_SOURCE), evidence.realFilesBefore.sourceSha256, 'the real Help source is untouched');

    // Separate comment form: explicit POST, no humanAttestation field, status
    // stays approved.
    await page.locator('#v3-help-review-comment-reviewer').fill(SYNTHETIC_REVIEWER);
    await page.locator('#v3-help-review-comment-text').fill(SYNTHETIC_COMMENT);
    assert.equal(await page.locator('#v3-help-review-comment-submit').isDisabled(), false);
    await sleep(300);
    assert.equal(reviewPostHits().filter((h) => h.path === '/api/v1/v7/help/review/comments').length, 0, 'typing a comment never auto-submits');
    await page.locator('#v3-help-review-comment-submit').click();
    await waitFor(() => reviewPostHits().some((h) => h.path === '/api/v1/v7/help/review/comments'), 'comment POST');
    await page.waitForSelector('[data-help-review-action-notice="comment_added"]', { state: 'attached', timeout: 30000 });
    await sleep(300);
    const commentPost = reviewPostHits().find((h) => h.path === '/api/v1/v7/help/review/comments');
    evidence.checks.commentPost = { status: commentPost.status, requestBody: commentPost.requestBody, responseOk: commentPost.responseOk };
    assert.equal(commentPost.status, 200);
    assert.deepEqual(commentPost.requestBody, {
      articleId: 'emergency-stop', reviewer: SYNTHETIC_REVIEWER, text: SYNTHETIC_COMMENT,
      expectedArticleDigest: expectedDigest,
    });
    assert.deepEqual(Object.keys(commentPost.requestBody).sort(), ['articleId', 'expectedArticleDigest', 'reviewer', 'text']);
    assert.equal('humanAttestation' in commentPost.requestBody, false, 'comments never carry humanAttestation');
    const afterComment = await page.evaluate(() => {
      const body = document.querySelector('#v3-help-review-body');
      const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
      const crit = body.querySelector('[data-help-review-counts="critical"]');
      const val = (key) => txt(crit?.querySelector(`[data-help-review-count="${key}"] dd`));
      return {
        commentVisible: txt(body).includes('Synthetic live smoke comment — temp store only'),
        commentCount: body.querySelectorAll('[data-help-review-comment-id]').length,
        approved: val('approved'), pending: val('pending'),
        status: body.querySelector('[data-help-review-article-status]')?.getAttribute('data-help-review-article-status'),
        commentNotice: Boolean(body.querySelector('[data-help-review-action-notice="comment_added"]')),
      };
    });
    evidence.checks.afterComment = afterComment;
    assert.equal(afterComment.commentVisible, true, 'the new comment is rendered');
    assert.ok(afterComment.commentCount >= 1);
    assert.equal(afterComment.approved, '1', 'a comment never changes the approved count');
    assert.equal(afterComment.pending, '17');
    assert.equal(afterComment.status, 'approved', 'a comment never changes status');
    assert.equal(afterComment.commentNotice, true);

    // Explicit Refresh is the only other review GET: one more, still no POST.
    const getsBeforeRefresh = reviewGetHits().length;
    await page.locator('#v3-help-review-refresh').click();
    await waitFor(() => reviewGetHits().length > getsBeforeRefresh, 'Refresh review GET');
    await sleep(800);
    assert.equal(reviewGetHits().length, getsBeforeRefresh + 1, 'Refresh adds exactly one review GET');
    assert.ok(reviewGetHits()[reviewGetHits().length - 1].query.includes('articleId=emergency-stop'), 'Refresh re-reads the selected article');
    await sleep(1200);
    assert.equal(reviewGetHits().length, getsBeforeRefresh + 1, 'no polling after Refresh');
    evidence.checks.refresh = { getsAfter: reviewGetHits().length, lastQuery: reviewGetHits()[reviewGetHits().length - 1].query };

    // Arabic / RTL locale (persisted locale path + reload), then mobile 390.
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-review', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-help-review-body [data-help-review-panel="source-gate"]', { state: 'attached', timeout: 30000 });
    await waitFor(() => reviewGetHits().length > getsBeforeRefresh + 1, 'Arabic reload review GET');
    await sleep(500);
    const arabic = await page.evaluate(() => {
      const section = document.querySelector('#v3-help-review');
      const body = document.querySelector('#v3-help-review-body');
      const open = section.outerHTML.slice(0, section.outerHTML.indexOf('>') + 1);
      const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
      return {
        htmlDir: document.documentElement.dir,
        sectionOpen: open,
        sectionDir: section.getAttribute('dir'),
        sectionLang: section.getAttribute('lang'),
        text: txt(body).slice(0, 300),
        gateText: txt(body.querySelector('[data-help-review-gate-ready]')),
        hasArabicTitle: document.querySelector('#v3-view').innerText.includes('مراجعة المساعدة البشرية') || document.body.innerText.includes('مراجعة المساعدة البشرية'),
        hasArabicStatus: body.innerText.includes('قيد الانتظار') || body.innerText.includes('موافَق عليها'),
        hasGreenText: body.innerText.includes('GREEN · ready'),
        width: window.innerWidth,
        overflow: (() => { const s = document.querySelector('#v3-help-review'); const b = s.getBoundingClientRect(); return { scroll: s.scrollWidth - s.clientWidth, left: b.left, right: b.right, width: window.innerWidth }; })(),
      };
    });
    evidence.checks.arabic = { htmlDir: arabic.htmlDir, sectionDir: arabic.sectionDir, sectionLang: arabic.sectionLang, gateText: arabic.gateText, hasArabicTitle: arabic.hasArabicTitle, overflow: arabic.overflow };
    assert.equal(arabic.htmlDir, 'rtl');
    assert.equal(arabic.sectionDir, 'rtl');
    assert.equal(arabic.sectionLang, 'ar');
    assert.equal(arabic.hasArabicTitle, true);
    assert.equal(arabic.hasArabicStatus, true);
    assert.equal(arabic.hasGreenText, false);
    assert.ok(arabic.overflow.scroll <= 1, 'Arabic section has no horizontal scroll at 1440');
    await shot('desktop-1440-ar-rtl.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(500);
    const mobileAr = await page.evaluate(() => {
      const section = document.querySelector('#v3-help-review');
      const b = section.getBoundingClientRect();
      const refresh = section.querySelector('#v3-help-review-refresh');
      return {
        width: window.innerWidth,
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        sectionScroll: section.scrollWidth - section.clientWidth,
        left: b.left, right: b.right,
        refreshVisible: Boolean(refresh) && refresh.getBoundingClientRect().width > 0,
        refreshHeight: refresh ? Math.round(refresh.getBoundingClientRect().height) : 0,
        buttonCount: section.querySelectorAll('button').length,
      };
    });
    evidence.checks.mobileArabic = mobileAr;
    assert.equal(mobileAr.width, 390);
    assert.ok(mobileAr.docScroll <= 1, 'no document horizontal overflow at 390');
    assert.ok(mobileAr.sectionScroll <= 1, 'no section horizontal overflow at 390');
    assert.ok(mobileAr.right <= mobileAr.width + 1);
    assert.equal(mobileAr.refreshVisible, true);
    assert.ok(mobileAr.refreshHeight >= 36);
    await shot('mobile-390-ar-rtl.png');

    // English at 390 as well (same section, LTR).
    await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-review-body [data-help-review-panel="source-gate"]', { state: 'attached', timeout: 30000 });
    await sleep(500);
    const mobileEn = await page.evaluate(() => {
      const section = document.querySelector('#v3-help-review');
      const b = section.getBoundingClientRect();
      return {
        width: window.innerWidth, htmlDir: document.documentElement.dir,
        docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        sectionScroll: section.scrollWidth - section.clientWidth,
        left: b.left, right: b.right,
      };
    });
    evidence.checks.mobileEnglish = mobileEn;
    assert.equal(mobileEn.width, 390);
    assert.ok(mobileEn.docScroll <= 1);
    assert.ok(mobileEn.sectionScroll <= 1);
    assert.ok(mobileEn.right <= mobileEn.width + 1);
    await shot('mobile-390-en.png');

    // Signed-in non-owner: honest blocked note, ZERO extra review requests.
    const reviewHitsBeforeNonOwner = evidence.reviewHits.length;
    const nonOwner = createNonOwnerSession(runtime);
    const nonOwnerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await nonOwnerContext.addCookies([{ name: 'shall_web_session', value: nonOwner.token, domain: '127.0.0.1', path: '/' }]);
    const nonOwnerPage = await nonOwnerContext.newPage();
    nonOwnerPage.on('pageerror', (err) => evidence.pageErrors.push(`non-owner: ${err.message}`));
    await nonOwnerPage.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
    await nonOwnerPage.waitForSelector('#v3-help-review', { state: 'attached', timeout: 30000 });
    await sleep(1200);
    const nonOwnerState = await nonOwnerPage.evaluate(() => {
      const body = document.querySelector('#v3-help-review-body');
      return {
        blocked: body.querySelector('[data-help-review-blocked]')?.getAttribute('data-help-review-blocked') ?? null,
        text: (body.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
        decisionForms: body.querySelectorAll('[data-help-review-decision-form]').length,
        commentForms: body.querySelectorAll('[data-help-review-comment-form]').length,
      };
    });
    evidence.checks.nonOwner = { ...nonOwnerState, reviewHitsAfterNonOwnerOpen: evidence.reviewHits.length };
    assert.equal(nonOwnerState.blocked, 'non_owner');
    assert.equal(nonOwnerState.decisionForms, 0);
    assert.equal(nonOwnerState.commentForms, 0);
    assert.equal(evidence.reviewHits.length, reviewHitsBeforeNonOwner, 'non-owner sends NO review GET and NO review POST');
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      const nonOwnerShot = join(screenshotDir, 'desktop-1440-en-nonowner-blocked.png');
      await nonOwnerPage.screenshot({ path: nonOwnerShot }).catch(() => {});
      if (existsSync(nonOwnerShot)) {
        evidence.screenshots.push('desktop-1440-en-nonowner-blocked.png');
        evidence.screenshotDigests['desktop-1440-en-nonowner-blocked.png'] = sha256Hex(readFileSync(nonOwnerShot));
      }
    }
    await nonOwnerContext.close();

    // Final invariants: real source/store bytes never changed; only the temp
    // store copy did.
    evidence.realFilesAfter = { sourceSha256: fileSha(REAL_SOURCE), storeSha256: fileSha(REAL_STORE) };
    evidence.tempFilesAfter = { storeSha256: fileSha(tempStore), sourceSha256: fileSha(tempSource) };
    assert.deepEqual(evidence.realFilesAfter, {
      sourceSha256: evidence.realFilesBefore.sourceSha256,
      storeSha256: evidence.realFilesBefore.storeSha256,
    }, 'real docs Help source and review store are byte-identical before/after');
    assert.notEqual(evidence.tempFilesAfter.storeSha256, evidence.tempFilesBefore.storeSha256, 'only the TEMP store copy changed');
    assert.equal(evidence.tempFilesAfter.sourceSha256, evidence.tempFilesBefore.sourceSha256, 'the Help source copy was never written');
    assert.equal(evidence.externalRequests.length, 0, 'no external network requests (loopback IdP on another localhost port is local and recorded separately)');
    assert.deepEqual(evidence.loopbackOtherRequests.map((u) => new URL(u).hostname), [...new Set(evidence.loopbackOtherRequests.map((u) => new URL(u).hostname))], 'non-base loopback requests are only the local test IdP');
    assert.ok(evidence.loopbackOtherRequests.every((u) => new URL(u).port !== new URL(base).port), 'the other loopback port is the loopback IdP, not an external service');
    assert.equal(evidence.pageErrors.length, 0, 'no page errors');
    assert.equal(evidence.requestFailures.filter((u) => /\/api\/v1\/v7\/help\/review|\/api\/v1\/help\/article/.test(u)).length, 0, 'no failed review/help requests');

    evidence.checks.reviewRequestsSummary = {
      total: evidence.reviewHits.length,
      getCount: reviewGetHits().length,
      postCount: reviewPostHits().length,
      paths: evidence.reviewHits.map((h) => `${h.method} ${h.path}${h.query}`),
    };
    evidence.ok = true;
    evidence.resultLabel = 'FIXTURE_TESTED — live local Chromium smoke with a synthetic temporary review store copy; NOT a real human review and NOT a full L4 run';
    writeEvidence();
    t.diagnostic(`W841 live smoke ok: reviewHits=${evidence.reviewHits.length}, screenshots=${evidence.screenshots.length}`);
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    try { if (server) { server.close(); await once(server, 'close'); } } catch { /* ignore */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* ignore */ }
    try { if (runtime && typeof runtime.close === 'function') await runtime.close(); } catch { /* ignore */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* ignore */ }
    restoreShallEnv(savedEnv);
    writeEvidence();
  }
});
