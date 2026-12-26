// W846 — opt-in live Chromium evidence for the W844 read-only "Budget forecast"
// card against the REAL W842 backend route in a real createApp runtime.
//
// Closes the W844 residual: the OK / AR / mobile states no longer use a
// Playwright route fulfilment. Every browser forecast GET reaches the real Hono
// route, is observed at the server fetch boundary, and the parsed response is
// compared field by field with what the DOM renders for the same selected
// project.
//
// Run explicitly (default is skipped):
//   SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E=1 \
//   SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_SCREENSHOT_DIR=reports/evidence/budget-forecast-ui-live-real-r243 \
//   SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/live-smoke.json \
//   SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/budget-forecast-ui-live-real-r243/negative-control-404.json \
//   node --test apps/local-runtime/test/w846-budget-forecast-ui-live-real-live-e2e.test.js
//
// Scope: fresh temp file SQLite + fresh temp dataDir + dynamic loopback port +
// loopback test IdP (signed-in instance owner) + real Chromium. Synthetic
// projects + stored budgets/usage are seeded in the ACTIVE budget authority
// through the runtime's own services (legacy BudgetLedger default, or the
// unified SpendingAuthority variant). No page.route for the forecast path.
// No production data, provider API, invoice, DSH log, external network, vertex
// spend, full L4, pin/R01 edit or product-code edit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  W846_LABELS, W846_NOW_MS, seedLegacyBudgetForecastLiveFixture, seedUnifiedBudgetForecastLiveFixture,
} from './w846-budget-forecast-ui-live-real-fixture.js';

const RUN_LIVE = process.env.SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_EVIDENCE || '';
const NEGATIVE_EVIDENCE_RAW = process.env.SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE || '';
const UNIFIED_EVIDENCE_RAW = process.env.SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E_UNIFIED_EVIDENCE || '';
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
  ? 'opt-in live W846 budget forecast UI real-route E2E: set SHALL_W846_BUDGET_FORECAST_UI_LIVE_REAL_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const ROUTE = '/api/v1/v7/budget/forecast';
const SCHEMA = 'shall.budgetForecast.api.v1';
const AUTH_CLIENT_ID = '1234567890-w846live.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w846-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W846 Budget Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w846-budget-live-owner',
  email: 'w846-budget-live-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
  picture: 'https://example.invalid/w846-owner.png',
});
const OWNER_EMAIL_ENV = 'w846-budget-live-owner@shall.test';
const NON_OWNER_USER_ID = 'u_w846_nonowner';
const NON_OWNER_NAME = 'W846 Budget Non Owner';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitFor(predicate, label, tries = 250) {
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
      verifiedAt: new Date().toISOString(), method: 'w846-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject: OWNER_USER.sub,
    idempotencyKey: `w846-live-link-${OWNER_USER.sub}`,
  });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w846-live-verified-identity' } });
}

function createNonOwnerSession(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(NON_OWNER_USER_ID, owner.tenant_id, 'w846-nonowner@example.invalid', NON_OWNER_NAME, 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(runtime.bootstrap.orgId, NON_OWNER_USER_ID, 'engineer');
  runtime.accountMigration.ensureAccountForUser(NON_OWNER_USER_ID);
  const session = runtime.accountMigration.createSessionForUser({ userId: NON_OWNER_USER_ID });
  return { token: session.token, cookie: `shall_web_session=${session.token}` };
}

function attachPageObservers(page, base, log) {
  page.on('request', (request) => {
    const url = new URL(request.url());
    log.requests.push({
      method: request.method(), path: url.pathname, sameOrigin: url.origin === base,
      search: url.search, at: new Date().toISOString(), accept: request.headers().accept || '',
    });
  });
  page.on('response', (res) => {
    const url = new URL(res.url());
    if (url.pathname === ROUTE) log.forecastResponses.push({ status: res.status(), path: url.pathname });
    if (res.status() >= 400) log.serverErrors.push(`${res.status()} ${res.url()}`);
  });
  page.on('console', (msg) => { if (msg.type() === 'error') log.consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => log.pageErrors.push(err.message));
  page.on('requestfailed', (req) => log.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
}

/**
 * Real createApp stack: temp file SQLite + temp dataDir + dynamic loopback
 * port + loopback test IdP (auth configured) + seeded synthetic budgets/usage.
 * Every forecast request is observed at the server fetch boundary and is NEVER
 * served by Playwright. `forecast404` is the separate negative-control runtime.
 */
async function withLiveStack({ now, label, forecast404 = false, unified = false }, run) {
  const savedEnv = snapshotShallEnv();
  const tempBase = mkdtempSync(join(tmpdir(), `shall-w846-${label}-`));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  let idp = null; let runtime = null; let server = null;
  const serverHits = [];
  const bodyTexts = [];
  try {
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

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      delete process.env.SHALL_TEST_ONLY_IDP;
    }

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const clock = { now };
    const appOptions = {
      dbPath: join(dataDir, 'w846-live.db'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, v7Now: () => clock.now,
    };
    if (unified) { appOptions.v7UnifiedSpending = true; appOptions.v7HostResourceFacts = () => ({}); }
    runtime = createApp(appOptions);
    const seed = unified
      ? await seedUnifiedBudgetForecastLiveFixture(runtime, { clock })
      : seedLegacyBudgetForecastLiveFixture(runtime, { clock });

    const baseFetch = runtime.app.fetch.bind(runtime.app);
    const observedFetch = async (request, env, ctx) => {
      const url = new URL(request.url);
      if (url.pathname !== ROUTE) return baseFetch(request, env, ctx);
      const probe = request.headers.get('x-w846-probe') === '1';
      const common = {
        at: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search,
        sameOrigin: url.origin === base,
        hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(request.headers.get('cookie') || ''),
        accept: request.headers.get('accept') || '',
        probe,
      };
      if (forecast404) {
        const body = JSON.stringify({ ok: false, error: 'not found (W846 negative control)', code: 'w846/negative-control-404' });
        serverHits.push({
          ...common, status: 404, cacheControl: 'no-store', contentType: 'application/json; charset=utf-8',
          bytes: Buffer.byteLength(body), bodySha256: sha256Hex(body), bodyIndex: null, envelopeOk: false,
          simulated: 'server-level 404 (W846 negative control only; the main evidence run has no wrapper)',
        });
        return new Response(body, {
          status: 404, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      const res = await baseFetch(request, env, ctx);
      const text = await res.clone().text();
      let envelopeOk = null;
      try { envelopeOk = JSON.parse(text)?.ok === true; } catch { envelopeOk = null; }
      const bodyIndex = text ? bodyTexts.length : null;
      if (bodyIndex !== null) bodyTexts.push(text);
      serverHits.push({
        ...common, status: res.status, cacheControl: res.headers.get('cache-control'),
        contentType: res.headers.get('content-type'), bytes: Buffer.byteLength(text),
        bodySha256: sha256Hex(text), bodyIndex, envelopeOk,
      });
      return res;
    };
    server = serve({ fetch: observedFetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await linkOwnerIdentity(runtime);

    return await run({ runtime, base, port, serverHits, bodyTexts, seed, clock });
  } finally {
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// DOM snapshot of the budget forecast card (attributes + visible text only;
// no page source, no cookie, no secret).
// ───────────────────────────────────────────────────────────────────────────
const SNAP_FN = () => {
  const section = document.querySelector('#v3-budget-forecast');
  if (!section) return null;
  const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const txt = (el) => norm(el?.textContent ?? '');
  const q = (sel) => section.querySelector(sel);
  const qa = (sel) => [...section.querySelectorAll(sel)];

  const cardSnap = (el) => {
    const kpis = {};
    for (const k of el.querySelectorAll('[data-bf-kpi]')) {
      const dd = k.querySelector('dd');
      let value = txt(dd);
      let bits = null;
      if (k.getAttribute('data-bf-kpi') === 'confidence') {
        const conf = k.querySelector('[data-bf-confidence]');
        if (conf) {
          const clone = conf.cloneNode(true);
          clone.querySelector('[data-bf-confidence-drivers]')?.remove();
          bits = norm(clone.textContent);
        }
      }
      kpis[k.getAttribute('data-bf-kpi')] = { label: txt(k.querySelector('dt')), value, bits };
    }
    const conf = el.querySelector('[data-bf-confidence]');
    const startTime = el.querySelector('[data-bf-period-start] time');
    const endTime = el.querySelector('[data-bf-period-end] time');
    return {
      budgetId: el.getAttribute('data-bf-budget-id'),
      metric: el.getAttribute('data-bf-metric'),
      window: el.getAttribute('data-bf-window'),
      forecastStatus: el.getAttribute('data-bf-forecast-status'),
      label: txt(el.querySelector('.bf-budget-name')),
      statusLabel: txt(el.querySelector('[data-bf-forecast-status-label]')),
      headBadge: txt(el.querySelectorAll('.bf-card-head .badge')[1] ?? null),
      covers: el.querySelector('[data-bf-covers]')?.getAttribute('data-bf-covers') ?? null,
      coversText: txt(el.querySelector('[data-bf-covers]')),
      sharedCap: Boolean(el.querySelector('[data-bf-shared-cap]')),
      kpis,
      periodStartIso: startTime?.getAttribute('datetime') ?? null,
      periodStartText: txt(el.querySelector('[data-bf-period-start]')),
      periodEndIso: endTime?.getAttribute('datetime') ?? null,
      periodEndText: txt(el.querySelector('[data-bf-period-end]')),
      periodTimeDirs: [...el.querySelectorAll('.bf-kpi[data-bf-kpi="period"] time')].map((t) => t.getAttribute('dir')),
      exhaustionBefore: el.querySelector('[data-bf-exhausts-before]')?.getAttribute('data-bf-exhausts-before') ?? null,
      exhaustionBeforeText: txt(el.querySelector('[data-bf-exhausts-before]')),
      confidenceLevel: conf?.getAttribute('data-bf-confidence-level') ?? null,
      confidenceDrivers: [...el.querySelectorAll('[data-bf-confidence-drivers] .badge')].map((b) => norm(b.textContent)),
      reasons: [...el.querySelectorAll('[data-bf-forecast-reasons] [data-bf-reason]')].map((x) => x.getAttribute('data-bf-reason')),
      warnings: [...el.querySelectorAll('[data-bf-forecast-warnings] .badge')].map((x) => norm(x.textContent)),
      footerText: txt(el.querySelector('.bf-card-foot')),
      inMain: Boolean(el.closest('[data-bf-cards="1"]')),
      inMore: Boolean(el.closest('[data-bf-cards-more="1"]')),
      hasOver: Boolean(el.querySelector('[data-bf-over]')),
      hasUnder: Boolean(el.querySelector('[data-bf-under]')),
      hasExhaustionNow: Boolean(el.querySelector('[data-bf-exhaustion-now]')),
    };
  };

  const cards = qa('[data-bf-forecast="1"]').map(cardSnap);
  const alertItems = qa('[data-bf-alert-list] [data-bf-alert]').map((li) => ({
    id: li.getAttribute('data-bf-alert'),
    severity: li.getAttribute('data-bf-alert-severity'),
    text: txt(li),
  }));
  const thresholdItems = qa('[data-bf-thresholds] li').map((li) => txt(li));
  const sourceInt = (attr) => txt(q(`[data-bf-${attr}]`));
  return {
    sectionPresent: true,
    sectionLang: section.getAttribute('lang') ?? '',
    sectionDir: section.getAttribute('dir') ?? '',
    htmlLang: document.documentElement.lang,
    htmlDir: document.documentElement.dir,
    inV7Budget: Boolean(section.closest('[data-v7-section="budget"]')),
    inSettingsView: Boolean(document.querySelector('#v3-view #v3-budget-forecast')),
    heading: txt(q('#v3-budget-forecast-title')),
    readOnly: txt(q('[data-bf-readonly]')),
    refresh: (() => {
      const b = q('#bf-refresh');
      if (!b) return null;
      return {
        text: txt(b), type: b.getAttribute('type'), disabled: b.disabled,
        ariaLabel: b.getAttribute('aria-label'), height: Math.round(b.getBoundingClientRect().height),
        visible: b.getBoundingClientRect().width > 0,
      };
    })(),
    ariaBusy: q('#bf-body')?.getAttribute('aria-busy') ?? null,
    loadedAt: txt(q('[data-bf-loaded-at="1"]')),
    availability: q('[data-bf-availability]')?.getAttribute('data-bf-availability') ?? null,
    availabilityText: txt(q('[data-bf-availability]')),
    forecastCountsText: txt(q('[data-bf-forecast-counts]')),
    availabilityReasons: [...section.querySelectorAll('[data-bf-availability-reasons] [data-bf-reason]')].map((x) => x.getAttribute('data-bf-reason')),
    context: {
      authorityAttr: q('[data-bf-authority]')?.getAttribute('data-bf-authority') ?? null,
      authorityText: txt(q('[data-bf-authority]')),
      currency: txt(q('[data-bf-currency]')),
      timezone: txt(q('[data-bf-timezone]')),
      projectId: txt(q('[data-bf-scope-project]')),
      workspaceId: txt(q('[data-bf-scope-workspace]')),
      generatedAtIso: q('[data-bf-generated-at] time')?.getAttribute('datetime') ?? null,
      generatedAtText: txt(q('[data-bf-generated-at]')),
      query: txt(q('[data-bf-query]')),
      sliceText: txt(q('[data-bf-project-slice]')),
    },
    forecastsTitle: txt(q('[data-bf-forecasts-title]')),
    cards,
    cardCount: cards.length,
    mainCardCount: qa('[data-bf-cards="1"] > [data-bf-forecast="1"]').length,
    morePresent: Boolean(q('[data-bf-more="1"]')),
    moreOpen: q('[data-bf-more="1"]')?.hasAttribute('open') ?? null,
    moreSummary: txt(q('[data-bf-more="1"] summary')),
    kpiCount: qa('.bf-kpi').length,
    advisoryOnlyAttr: q('[data-bf-advisory]')?.getAttribute('data-bf-advisory-only') ?? null,
    advisoryText: txt(q('[data-bf-advisory]')),
    alertCountsText: txt(q('[data-bf-alert-counts]')),
    alertItems,
    alertNone: Boolean(q('[data-bf-alert-none="1"]')),
    alertTruncated: Boolean(q('[data-bf-alert-truncated="1"]')),
    alertListEmpty: Boolean(q('[data-bf-alert-list-empty="1"]')),
    thresholdItems,
    thresholdCount: thresholdItems.length,
    unsupported: qa('[data-bf-unsupported]').map((li) => ({
      reason: li.getAttribute('data-bf-unsupported-reason'), text: txt(li),
    })),
    unsupportedHeading: txt(q('[data-bf-unsupported-section] .section-heading')),
    source: {
      totalBudgets: sourceInt('source-total-budgets'),
      applicableBudgets: sourceInt('source-applicable-budgets'),
      forecastedBudgets: sourceInt('source-forecasted-budgets'),
      projectUsageRows: sourceInt('source-project-usage'),
      otherProjectExcluded: sourceInt('source-other-excluded'),
      unattributableExcluded: sourceInt('source-unattributable-excluded'),
      malformedUsageRows: sourceInt('source-malformed-usage'),
      malformedBudgetRows: sourceInt('source-malformed-budgets'),
      truncated: sourceInt('source-truncated'),
      usageKinds: txt(q('[data-bf-source-usage-kinds]')),
    },
    limitationsCount: qa('[data-bf-limitations-list] li').length,
    notesCount: qa('[data-bf-notes-list] li').length,
    limitationsSummary: txt(q('[data-bf-limitations] summary')),
    error: (() => {
      const e = q('[data-bf-error="1"]');
      return e ? {
        status: e.getAttribute('data-bf-error-status'), code: e.getAttribute('data-bf-error-code'), text: txt(e),
      } : null;
    })(),
    blocked: q('[data-bf-blocked]')?.getAttribute('data-bf-blocked') ?? null,
    blockedText: txt(q('[data-bf-blocked]')),
    hasView: Boolean(q('[data-bf="view"]')),
    hasForecasts: Boolean(q('[data-bf-forecasts="1"]')),
    fullText: txt(section),
    hasNaN: /\bNaN\b/.test(txt(section)),
    hasUndefined: /\bundefined\b/.test(txt(section)),
    overflow: (() => {
      const b = section.getBoundingClientRect();
      const k = section.querySelector('.bf-kpis');
      return {
        width: window.innerWidth,
        sectionScroll: section.scrollWidth - section.clientWidth,
        documentScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        left: b.left, right: b.right,
        kpiColumns: k ? getComputedStyle(k).gridTemplateColumns.split(' ').filter((x) => x && x !== 'none').length : 0,
      };
    })(),
  };
};

// ───────────────────────────────────────────────────────────────────────────
// Expected-text builders mirroring W844's rendering contract (EN + AR).
// ───────────────────────────────────────────────────────────────────────────
const groupInt = (n) => String(Math.trunc(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function minorMajor(n) {
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}${groupInt(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
}
function amountText(value, unit, currency, locale) {
  const notReported = locale === 'ar' ? 'غير مُبلَّغ' : 'not reported';
  if (value === null || value === undefined) return notReported;
  if (unit === 'costCents') {
    const major = minorMajor(value);
    const cur = currency || (locale === 'ar' ? 'العملة غير مُبلَّغة' : 'currency not reported');
    return `${major} ${cur} (${groupInt(Math.abs(value))} ${locale === 'ar' ? 'وحدات صغرى' : 'minor units'})`;
  }
  if (unit === 'tokens') return `${groupInt(value)} ${locale === 'ar' ? 'رمز' : 'tokens'}`;
  return locale === 'ar' ? 'غير متاح — وحدة غير مدعومة' : 'unavailable — unsupported unit';
}
function durationText(ms) {
  let rest = Math.floor(ms / 1000);
  const d = Math.floor(rest / 86400); rest -= d * 86400;
  const h = Math.floor(rest / 3600); rest -= h * 3600;
  const m = Math.floor(rest / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  return parts.length ? parts.join(' ') : '<1m';
}
function exhaustionText(f, locale) {
  const reason = f.timeToExhaustionReason;
  if (reason === 'zero_burn_rate') return locale === 'ar' ? 'غير مُسقَط — معدّل الاستهلاك المُقاس صفر' : 'not projected — zero measured burn rate';
  if (reason === 'period_ended') return locale === 'ar' ? 'غير مُسقَط — انتهت الفترة' : 'not projected — period ended';
  if (reason === 'no_forecast') return locale === 'ar' ? 'غير مُسقَط — لا يوجد توقّع' : 'not projected — no forecast';
  const ms = f.timeToExhaustionMs;
  const at = f.timeToExhaustionAt;
  if (reason === null) {
    if (ms === 0) return locale === 'ar' ? 'عند الحد أو فوقه بالفعل (0 ms)' : 'already at or over the limit (0 ms)';
    if (ms !== null || at) {
      const pieces = [];
      if (at) pieces.push(at);
      if (ms !== null) pieces.push(`${locale === 'ar' ? 'بعد نحو' : 'in about'} ${durationText(ms) || String(ms)}`);
      return pieces.join(' · ');
    }
  }
  return locale === 'ar' ? 'غير مُبلَّغ' : 'not reported';
}
function overUnderText(f, unit, currency, locale) {
  const notReported = locale === 'ar' ? 'غير مُبلَّغ' : 'not reported';
  if (f.projectedOverBudget === true) {
    const amt = f.projectedOverBudgetAmount;
    return `${locale === 'ar' ? 'فوق الميزانية بمقدار' : 'over by'} ${amt === null || amt === undefined ? notReported : amountText(amt, unit, currency, locale)}`;
  }
  if (f.projectedOverBudget === false) {
    const amt = f.projectedUnderBudgetAmount;
    return `${locale === 'ar' ? 'تحت الميزانية بمقدار' : 'under by'} ${amt === null || amt === undefined ? notReported : amountText(amt, unit, currency, locale)}`;
  }
  const signed = f.projectedOverUnder;
  if (signed !== null && signed !== undefined) {
    if (signed > 0) return `${locale === 'ar' ? 'فوق الميزانية بمقدار' : 'over by'} ${amountText(signed, unit, currency, locale)}`;
    if (signed < 0) return `${locale === 'ar' ? 'تحت الميزانية بمقدار' : 'under by'} ${amountText(Math.abs(signed), unit, currency, locale)}`;
    return locale === 'ar' ? 'عند الحد تماماً' : 'exactly at the limit';
  }
  return locale === 'ar' ? 'غير مُسقَط' : 'not projected';
}
function confidenceBitsText(c, locale) {
  const level = c.level === 'high' ? (locale === 'ar' ? 'عالية' : 'high')
    : c.level === 'medium' ? (locale === 'ar' ? 'متوسطة' : 'medium')
      : c.level === 'low' ? (locale === 'ar' ? 'منخفضة' : 'low') : String(c.level);
  const bits = [level];
  if (typeof c.score === 'number') bits.push(`${locale === 'ar' ? 'الدرجة' : 'score'} ${c.score}`);
  bits.push(c.heuristic === true
    ? (locale === 'ar' ? 'استدلالي (ليس ضماناً إحصائياً)' : 'heuristic (not a statistical guarantee)')
    : (locale === 'ar' ? 'لم يُوسَم استدلالياً' : 'not marked heuristic'));
  if (typeof c.sampleCount === 'number' && typeof c.sampleTarget === 'number') bits.push(`${locale === 'ar' ? 'العيّنات' : 'samples'} ${c.sampleCount}/${c.sampleTarget}`);
  return bits.join(' · ');
}
function statusText(status, locale) {
  const map = locale === 'ar'
    ? { ok: 'موافق — يوجد توقّع', insufficient_data: 'بيانات غير كافية — لا توقّع', period_ended: 'انتهت الفترة — القيمة النهائية الفعلية', empty_period: 'فترة فارغة' }
    : { ok: 'OK — projection available', insufficient_data: 'insufficient data — no projection', period_ended: 'period ended — final actual', empty_period: 'empty period' };
  return map[status] || (locale === 'ar' ? 'حالة غير معروفة' : 'unknown status');
}
function methodText(method, locale) {
  if (method === 'elapsed_average') return locale === 'ar' ? 'المتوسط المنقضي' : 'elapsed average';
  if (method === 'recent_window') return locale === 'ar' ? 'نافذة حديثة' : 'recent window';
  return String(method);
}
const pctText = (bps) => `${Number.isInteger(bps / 100) ? String(bps / 100) : String(Math.round((bps / 100) * 10) / 10)}%`;

function budgetMeta(view, budgetId) {
  return (view.budgets || []).find((b) => b && b.id === budgetId) || {};
}

/**
 * Compare the DOM snapshot against the REAL backend view for the same project.
 * Returns a small comparison record for evidence. `locale` is 'en' or 'ar'.
 */
function assertSnapshotMatchesView(snap, view, { locale }) {
  const ar = locale === 'ar';
  const cmp = { locale, cardFieldsCompared: 0, alertItemsCompared: 0, thresholdsCompared: 0, unsupportedCompared: 0 };

  assert.ok(snap, 'budget forecast section snapshot exists');
  assert.equal(snap.hasView, true, 'budget forecast view rendered');
  assert.equal(snap.error, null, 'no section error');
  assert.equal(snap.blocked, null, 'not blocked');
  assert.equal(snap.inV7Budget, true, 'inside the existing V7 budget section');
  assert.equal(snap.inSettingsView, true, 'inside the existing Settings view');
  assert.equal(snap.hasNaN, false, 'no NaN in the rendered card');
  assert.equal(snap.hasUndefined, false, 'no "undefined" in the rendered card');
  assert.equal(snap.ariaBusy, 'false');
  assert.equal(snap.refresh?.type, 'button');
  assert.equal(snap.refresh?.disabled, false, 'Refresh is enabled on a loaded view');
  assert.equal(snap.refresh?.text, ar ? 'تحديث' : 'Refresh');
  assert.equal(snap.refresh?.ariaLabel, ar ? 'تحديث توقّع الميزانية' : 'Refresh budget forecast');
  assert.ok(snap.loadedAt.includes(ar ? 'قراءات عند الطلب فقط' : 'on-demand reads only (no polling timer)'), 'on-demand copy present');
  assert.equal(snap.availability, view.availability.status);
  assert.equal(snap.heading, ar ? 'توقّع الميزانية' : 'Budget forecast');
  assert.equal(snap.readOnly, ar ? 'للقراءة فقط' : 'Read-only');

  // ---- availability + counts ----
  const av = view.availability;
  const fc = av.forecastCounts || {};
  if (!ar) {
    assert.equal(
      snap.forecastCountsText,
      `Forecasts: total ${fc.total} · ok ${fc.ok} · insufficient data ${fc.insufficient_data} · period ended ${fc.period_ended} · empty period ${fc.empty_period} · Budgets covering this project ${av.applicableBudgetCount}`,
      'forecast counts text equals the real view counts',
    );
  } else {
    for (const n of [fc.total, fc.ok, fc.insufficient_data, fc.period_ended, fc.empty_period, av.applicableBudgetCount]) {
      assert.ok(snap.forecastCountsText.includes(String(n)), `AR counts text keeps the real number ${n}`);
    }
  }
  assert.deepEqual(snap.availabilityReasons, av.reasons || [], 'availability reasons equal the view');
  if (av.status === 'ok') {
    assert.ok(snap.availabilityText.includes(ar ? 'متاح — التوقّع متوفر' : 'OK — projection available'));
  }

  // ---- context: authority kind, currency, timezone, project/workspace, generatedAt, query, units ----
  assert.equal(snap.context.authorityAttr, view.authority.kind, 'authority data attribute equals view.authority.kind');
  const authorityLabel = view.authority.kind === 'unified-spending'
    ? (ar ? 'سلطة الإنفاق الموحّدة (unified-spending)' : 'Unified spending authority (unified-spending)')
    : (ar ? 'دفتر الميزانية القديم (legacy-budget-ledger)' : 'Legacy budget ledger (legacy-budget-ledger)');
  assert.equal(snap.context.authorityText, authorityLabel, 'authority label equals the view kind');
  assert.equal(snap.context.currency, view.currency);
  assert.equal(snap.context.timezone, view.authority.timezone);
  assert.equal(snap.context.projectId, view.scope.projectId, 'rendered project id equals the view project id');
  assert.equal(snap.context.projectId, view.query.projectId, 'rendered project id equals the query project id');
  if (view.scope.workspaceId) assert.equal(snap.context.workspaceId, view.scope.workspaceId);
  assert.equal(snap.context.generatedAtIso, new Date(view.generatedAt).toISOString());
  assert.equal(snap.context.generatedAtText, view.generatedAt);
  const q = view.query;
  const qBits = [
    ar ? `النافذة ${q.window}` : `window ${q.window}`,
    ar ? `الطريقة ${methodText(q.method, 'ar')}` : `method ${methodText(q.method, 'en')}`,
    ar ? `الحد الأدنى للعيّنات ${q.minimumSamples}` : `minimum samples ${q.minimumSamples}`,
    ar ? `هدف عيّنات الثقة ${q.confidenceSampleTarget}` : `confidence sample target ${q.confidenceSampleTarget}`,
  ];
  if (q.rateWindowMs !== null && q.rateWindowMs !== undefined) qBits.push(ar ? `نافذة المعدّل (ملّي ثانية) ${q.rateWindowMs}` : `rate window ms ${q.rateWindowMs}`);
  qBits.push(q.budgetId ? (ar ? `الميزانية ${q.budgetId}` : `budget ${q.budgetId}`) : (ar ? 'الميزانية كل الميزانيات' : 'budget all budgets'));
  for (const bit of qBits) assert.ok(snap.context.query.includes(bit), `query text includes "${bit}"`);
  if (view.units.length) {
    assert.ok(snap.context.query.includes(view.units.join(', ')), 'query text lists the view units');
  }
  assert.ok(snap.context.sliceText.length > 20, 'project-slice note present');
  assert.ok(snap.context.sliceText.includes(ar ? 'شريحة المشروع' : 'Project slice:'), 'project-slice note wording');

  // ---- per-forecast cards: same order, same values ----
  const forecasts = view.forecasts || [];
  assert.equal(snap.cardCount, forecasts.length, 'rendered forecast card count equals view.forecasts.length');
  assert.equal(snap.kpiCount, forecasts.length * 8, 'eight KPI rows per rendered forecast card');
  if (forecasts.length > 6) {
    assert.equal(snap.mainCardCount, 6, 'first page is bounded to six cards');
    assert.equal(snap.morePresent, true, 'remaining cards live in one details block');
    assert.equal(snap.moreOpen, false, 'the rest details block is closed by default');
    assert.ok(snap.moreSummary.includes(String(forecasts.length)) && snap.moreSummary.includes(String(forecasts.length - 6)), 'details summary names total + remainder');
    assert.ok(snap.forecastsTitle.includes(`6`) && snap.forecastsTitle.includes(String(forecasts.length)), 'showing 6 of total');
  } else {
    assert.equal(snap.mainCardCount, forecasts.length);
    assert.equal(snap.morePresent, false);
  }

  forecasts.forEach((item, index) => {
    const card = snap.cards[index];
    const f = item.forecast || {};
    const meta = budgetMeta(view, item.budgetId);
    const unit = item.unit || f.unit || null;
    const currency = item.currency || f.currency || meta.currency || view.currency || view.authority.currency;
    const label = item.budgetLabel || f.budget?.label || meta.label || (ar ? '(ميزانية بلا تسمية)' : '(unlabelled budget)');
    assert.equal(card.budgetId, item.budgetId, `card[${index}] budgetId`);
    assert.equal(card.metric, item.metric, `card[${index}] metric`);
    assert.equal(card.window, item.window, `card[${index}] window`);
    assert.equal(card.forecastStatus, item.status, `card[${index}] status`);
    assert.equal(card.label, label, `card[${index}] budget label`);
    assert.ok(card.statusLabel.endsWith(statusText(item.status, locale)), `card[${index}] status label`);
    assert.equal(card.headBadge, `${item.window} · ${item.metric} · ${unit || (ar ? 'الوحدة غير مُبلَّغة' : 'unit not reported')}`);
    assert.equal(card.covers, meta.coversProjectAs ?? null, `card[${index}] coversProjectAs attr`);
    if (meta.coversProjectAs) {
      const coverText = meta.coversProjectAs === 'whole_project'
        ? (ar ? 'نطاق المشروع كاملاً' : 'whole project')
        : (ar ? 'شريحة المشروع (نطاق جزئي)' : 'project slice (partial scope)');
      assert.equal(card.coversText, coverText, `card[${index}] coversProjectAs text`);
    }
    assert.equal(card.sharedCap, meta.sharedCap === true, `card[${index}] sharedCap marker`);

    // exact amount text from the real view numbers
    assert.equal(card.kpis.limit.value, amountText(item.limit !== undefined ? item.limit : f.limit, unit, currency, locale), `card[${index}] limit`);
    assert.equal(card.kpis.spent.value, amountText(f.totalSpent, unit, currency, locale), `card[${index}] spent`);
    assert.equal(card.kpis.remaining.value, amountText(f.remainingBudget, unit, currency, locale), `card[${index}] remaining`);
    assert.equal(
      card.kpis.projected.value,
      f.projectedPeriodEndSpend === null || f.projectedPeriodEndSpend === undefined
        ? (ar ? 'غير مُسقَط' : 'not projected')
        : amountText(f.projectedPeriodEndSpend, unit, currency, locale),
      `card[${index}] projected period-end spend`,
    );
    assert.equal(card.kpis.overunder.value, overUnderText(f, unit, currency, locale), `card[${index}] over/under`);
    assert.equal(card.kpis.exhaustion.value, exhaustionText(f, locale), `card[${index}] time to exhaustion`);
    if (f.confidence === null || f.confidence === undefined) {
      assert.equal(card.kpis.confidence.bits, null, `card[${index}] confidence missing -> no confidence block`);
      assert.equal(card.kpis.confidence.value, ar ? 'غير مُبلَّغ' : 'not reported', `card[${index}] confidence honest not-reported`);
    } else {
      assert.equal(card.kpis.confidence.bits, confidenceBitsText(f.confidence, locale), `card[${index}] confidence bits`);
    }
    assert.equal(card.confidenceLevel, f.confidence?.level ?? null, `card[${index}] confidence level attr`);
    assert.deepEqual(card.confidenceDrivers, (f.confidence?.drivers || []).map(String), `card[${index}] confidence drivers`);

    // period start / end + UTC LTR time markup
    assert.equal(card.periodStartIso, item.period.start, `card[${index}] period start datetime`);
    assert.equal(card.periodEndIso, item.period.end, `card[${index}] period end datetime`);
    assert.equal(card.periodStartText, item.period.start, `card[${index}] period start text`);
    assert.equal(card.periodEndText, item.period.end, `card[${index}] period end text`);
    assert.deepEqual(card.periodTimeDirs, ['ltr', 'ltr'], `card[${index}] period times keep dir=ltr`);
    assert.ok(card.kpis.period.value.includes(item.period.timezone), `card[${index}] period timezone shown`);

    assert.equal(
      card.exhaustionBefore,
      f.exhaustsBeforePeriodEnd === true ? 'true' : f.exhaustsBeforePeriodEnd === false ? 'false' : 'unknown',
      `card[${index}] exhaustsBeforePeriodEnd attr`,
    );
    assert.ok(card.footerText.includes(methodText(f.method, locale)), `card[${index}] method text`);
    assert.ok(card.footerText.includes(String(f.includedRecords)), `card[${index}] included records count`);
    const expectReasons = (item.reasons?.length ? item.reasons : f.reasons) || [];
    assert.deepEqual(card.reasons, expectReasons, `card[${index}] reasons`);
    assert.equal(card.warnings.length, (f.warnings || []).length, `card[${index}] warning count`);
    assert.equal(card.hasOver, f.projectedOverBudget === true, `card[${index}] over marker`);
    assert.equal(card.hasUnder, f.projectedOverBudget === false, `card[${index}] under marker`);
    assert.equal(card.hasExhaustionNow, f.timeToExhaustionMs === 0 && f.timeToExhaustionReason === null, `card[${index}] exhaustion-now marker`);
    assert.equal(card.inMain, index < 6, `card[${index}] in main list`);
    assert.equal(card.inMore, index >= 6, `card[${index}] in details remainder`);
    cmp.cardFieldsCompared += 1;
  });

  // ---- advisory alerts: count, text, ids, severities ----
  const alerts = view.alerts || {};
  assert.equal(snap.advisoryOnlyAttr, alerts.advisoryOnly === true ? 'true' : 'false', 'advisoryOnly attribute equals response');
  const advisoryPhrase = ar ? 'استشارية فقط — بلا إيقاف تلقائي' : 'advisory only — no automatic stop';
  assert.ok(snap.advisoryText.includes(advisoryPhrase), 'advisory-only wording present');
  assert.ok(snap.alertCountsText.includes(String(alerts.triggeredCount)), 'triggered count rendered');
  assert.ok(snap.alertCountsText.includes(String(alerts.count)), 'evaluated count rendered');
  const triggered = alerts.triggered || [];
  assert.equal(snap.alertItems.length, triggered.length, 'triggered alert list length equals the response');
  assert.equal(snap.alertTruncated, alerts.triggeredTruncated === true, 'truncated flag matches');
  triggered.forEach((a, i) => {
    const item = snap.alertItems[i];
    assert.equal(item.id, a.id, `alert[${i}] id`);
    assert.equal(item.severity, a.severity, `alert[${i}] severity`);
    const label = (view.budgets || []).find((b) => b && b.id === a.budgetId)?.label;
    if (label) assert.ok(item.text.includes(label), `alert[${i}] budget label shown`);
    if (a.forecastMetric) assert.ok(item.text.includes(a.forecastMetric), `alert[${i}] forecastMetric shown`);
    if (a.window) assert.ok(item.text.includes(a.window), `alert[${i}] window shown`);
    if (typeof a.thresholdBps === 'number' && a.thresholdBps > 0) assert.ok(item.text.includes(pctText(a.thresholdBps)), `alert[${i}] threshold percent shown`);
    assert.ok(item.text.includes(advisoryPhrase), `alert[${i}] says advisory only`);
    cmp.alertItemsCompared += 1;
  });
  if (alerts.triggeredCount === 0) assert.equal(snap.alertNone, true, 'no-triggered note present');
  const thresholds = alerts.policy?.thresholds || [];
  assert.equal(snap.thresholdCount, thresholds.length, 'threshold list count equals the policy');
  thresholds.forEach((t, i) => assert.ok(snap.thresholdItems[i].includes(t.id), `threshold[${i}] id shown`));
  cmp.thresholdsCompared = thresholds.length;

  // ---- unsupported limits: honest, never a forecast card ----
  const unsupported = view.unsupported || [];
  assert.equal(snap.unsupported.length, unsupported.length, 'unsupported list length equals the response');
  unsupported.forEach((u, i) => {
    assert.equal(snap.unsupported[i].reason, u.reason, `unsupported[${i}] reason`);
    if (u.budgetId) assert.ok(snap.unsupported[i].text.includes(u.budgetId), `unsupported[${i}] budget id shown`);
    if (u.metric) assert.ok(snap.unsupported[i].text.includes(u.metric), `unsupported[${i}] metric shown`);
    if (u.window) assert.ok(snap.unsupported[i].text.includes(u.window), `unsupported[${i}] window shown`);
    cmp.unsupportedCompared += 1;
  });
  for (const u of unsupported) {
    assert.equal(snap.cards.some((c) => c.metric === u.metric && c.budgetId === u.budgetId), false, 'unsupported limit never becomes a forecast card');
  }
  if (unsupported.length) assert.ok(snap.unsupportedHeading.includes(String(unsupported.length)), 'unsupported heading count');

  // ---- source counts + usage kinds ----
  assert.equal(snap.source.totalBudgets, String(view.source.totalBudgets));
  assert.equal(snap.source.applicableBudgets, String(view.source.applicableBudgets));
  assert.equal(snap.source.forecastedBudgets, String(view.source.forecastedBudgets));
  assert.equal(snap.source.projectUsageRows, String(view.source.projectUsageRows));
  assert.equal(snap.source.otherProjectExcluded, String(view.source.otherProjectUsageRowsExcluded));
  assert.equal(snap.source.unattributableExcluded, String(view.source.unattributableUsageRowsExcluded));
  assert.equal(snap.source.malformedUsageRows, String(view.source.malformedUsageRows));
  assert.equal(snap.source.malformedBudgetRows, String(view.source.malformedBudgetRows));
  assert.equal(snap.source.truncated, view.source.truncated === true ? (ar ? 'نعم' : 'yes') : (ar ? 'لا' : 'no'));
  assert.equal(
    snap.source.usageKinds,
    ['measured', 'estimated', 'included', 'unknown', 'unpriced'].filter((k) => typeof view.source.usageKinds?.[k] === 'number').map((k) => `${k} ${view.source.usageKinds[k]}`).join(' · '),
    'usage kinds text equals source.usageKinds',
  );

  // ---- limitations / notes counts ----
  assert.equal(snap.limitationsCount, (view.limitations || []).length, 'limitations list count');
  assert.equal(snap.notesCount, (view.notes || []).length, 'notes list count');
  assert.ok(snap.limitationsSummary.includes(String((view.limitations || []).length + (view.notes || []).length)), 'limitations summary total');

  // ---- raw store keys never leaked into the DOM ----
  for (const leak of ['workforce_settings', 'v7.runtime.state.v1', 'v7.spending.state.v1', 'stateSchema']) {
    assert.equal(snap.fullText.includes(leak), false, `raw store key ${leak} not rendered`);
  }
  assert.equal(snap.fullText.includes(W846_LABELS.usageNote), false, 'raw usage note not rendered');
  if (view.scope.projectId !== 'p_w846_live_budget_other') {
    assert.equal(snap.fullText.includes('W846 other project cap'), false, 'other-project label not rendered');
    assert.equal(snap.fullText.includes('54321'), false, 'other-project spend not rendered');
  }
  return cmp;
}

// ───────────────────────────────────────────────────────────────────────────
// Browser helpers (real gated sign-in via the loopback test IdP)
// ───────────────────────────────────────────────────────────────────────────
async function signInOwner(page) {
  await page.goto(`${baseUrlForHelpers()}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('[data-auth-action="signin"]').click();
  await page.waitForFunction(() => {
    const u = new URL(location.href);
    return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
  }, null, { timeout: 30000 });
  await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
}

// `signInOwner` needs the current base URL without threading it through every call.
let CURRENT_BASE = '';
function baseUrlForHelpers() { return CURRENT_BASE; }

function settingsUrl(base, workspaceId, projectId) {
  return `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=settings${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`;
}

async function scrollForecastTop(page) {
  await page.evaluate(() => {
    const section = document.querySelector('#v3-budget-forecast');
    if (!section) return;
    const scroller = document.querySelector('#v3-view');
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      const previous = scroller.style.scrollBehavior;
      scroller.style.scrollBehavior = 'auto';
      scroller.scrollTop = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
      scroller.style.scrollBehavior = previous;
    } else {
      section.scrollIntoView({ block: 'start' });
    }
  });
  await sleep(250);
}

function readDigestOfScreenshot(evidence, name, screenshotDir) {
  if (!screenshotDir) return;
  evidence.screenshotDigests[name] = sha256Hex(readFileSync(join(screenshotDir, name)));
}

function classifyErrors(log, uiHits, evidence) {
  const forecastErrors = log.serverErrors.filter((line) => line.includes(ROUTE));
  const baselineUpdates503 = log.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
  const unexpectedServerErrors = log.serverErrors.filter((line) => !line.includes(ROUTE) && !/^503 .*\/api\/v1\/updates\/status$/.test(line));
  const consoleBaseline = log.consoleErrors.filter((text) => /503 \(Service Unavailable\)/.test(text));
  const consoleUnexpected = log.consoleErrors.filter((text) => !/503 \(Service Unavailable\)/.test(text));
  evidence.errorClassification = {
    forecastErrors, baselineUpdates503, unexpectedServerErrors, consoleBaseline, consoleUnexpected,
    pageErrors: log.pageErrors, requestFailures: log.requestFailures,
  };
  assert.equal(log.pageErrors.length, 0, 'no page errors');
  assert.equal(forecastErrors.length, 0, 'no HTTP >= 400 response on the forecast route');
  assert.equal(unexpectedServerErrors.length, 0, `unexpected server errors: ${unexpectedServerErrors.join('; ')}`);
  assert.equal(consoleUnexpected.length, 0, `unexpected console errors: ${consoleUnexpected.join('; ')}`);
}

// Observed request invariants shared by main/unified/negative-control.
function assertForecastRequestShape(hit, projectId) {
  assert.equal(hit.method, 'GET', 'forecast request method is GET');
  assert.equal(hit.path, ROUTE);
  assert.equal(hit.sameOrigin, true, 'same-origin forecast request');
  assert.equal(hit.hasSessionCookie, true, 'forecast request carried the owner session cookie');
  assert.equal(new URLSearchParams(hit.query).get('projectId'), projectId, 'forecast GET asks for the selected project');
  assert.deepEqual([...new URLSearchParams(hit.query).keys()], ['projectId'], 'UI sends only projectId (server defaults apply)');
  assert.equal(hit.accept.includes('application/json'), true, 'accept: application/json');
}

// ───────────────────────────────────────────────────────────────────────────
// 1. MAIN EVIDENCE — legacy budget ledger (default ACTIVE authority), real OK
// ───────────────────────────────────────────────────────────────────────────
test('W846 live real-route: signed-in owner, real legacy-ledger OK view in the real Settings budget section, deep-equal probe, Refresh click+Enter, AR/RTL, mobile 390, empty/no_budget, gates', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const now = W846_NOW_MS;
  const evidence = {
    kind: 'w846-budget-forecast-ui-live-real-live-smoke', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W846_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W846_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'local-only; temp file SQLite + fresh temp dataDir + dynamic loopback port; REAL w842 budget forecast route in createApp runtime; loopback test IdP signed-in owner; legacy BudgetLedger limits + measured usage seeded through the real v7Runtime services; real Chromium; no production data',
    route: ROUTE,
    routeServedBy: 'real createApp runtime route (app.js registerBudgetForecastRoute -> budgetForecastApi.js); NO Playwright route fulfilment — page.route is never called',
    playwrightRouteHandlersInstalledForBudgetForecast: 0,
    runtime: { db: 'temp file SQLite (w846-live.db)', dataDir: 'fresh temp dir', port: null, schedulerStarted: false, auth: 'configured: loopback test IdP, signed-in instance owner' },
    seed: null,
    requests: { pageForecast: [], serverHits: [], counts: {} },
    responseDigests: [],
    contract: null,
    checks: {}, screenshots: [], screenshotDigests: {},
    authGate: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 and mobile 390×844 viewport emulation only; no physical device or screen-reader pass is claimed.',
      'Temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port. Projects are synthetic DB rows; budgets and usage are synthetic and seeded through the real v7Runtime BudgetLedger services (setLimit / recordUsage / resolveUnknown). No production data, provider API, invoice, DSH log, external network, credential or spend.',
      'The clock is fixed to 2026-12-26T12:00:00Z via createApp v7Now so budget windows / projections are deterministic; generatedAt equals that instant in both the page response and the direct owner probe (deep-equal).',
      'Read-only observation: the signed-in window contains GET/HEAD/OPTIONS only; zero mutation requests. No mutation route was called.',
      'The real OK view uses the default legacy-budget-ledger authority. The unified-spending authority is covered by the separate W846 unified live test in this file.',
      'No full L4, no pin/R01 edits, no product code edits. The 404 negative control is a separate runtime (negative-control-404.json) and is not part of this main evidence.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };
  const shot = async (page, name) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    await scrollForecastTop(page);
    await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
    evidence.screenshots.push(name);
    readDigestOfScreenshot(evidence, name, screenshotDir);
  };

  let browser = null;
  try {
    await withLiveStack({ now, label: 'real-live' }, async ({ runtime, base, port, serverHits, bodyTexts, seed }) => {
      CURRENT_BASE = base;
      evidence.runtime.port = port;
      evidence.seed = {
        ...seed,
        note: 'synthetic projects + stored budgets/usage; nothing from production; view is computed by the real route, never written',
      };
      const uiHits = () => serverHits.filter((h) => !h.probe);

      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = { requests: [], forecastResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);

      await signInOwner(page);
      const observationStart = log.requests.length;
      const mainId = seed.projects.main.id;
      const emptyId = seed.projects.empty.id;
      assert.equal(serverHits.length, 0, 'no forecast request before the Settings view opened');

      // ---------- settings open: exactly one real forecast GET ----------
      await page.goto(settingsUrl(base, seed.workspaceId, mainId), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('#v3-budget-forecast [data-bf="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 1, 'first real forecast GET');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1200);

      assert.equal(uiHits().length, 1, 'exactly one forecast GET on Settings open');
      const firstHit = uiHits()[0];
      assertForecastRequestShape(firstHit, mainId);
      assert.equal(firstHit.status, 200, 'real route answered 200');
      assert.equal(firstHit.cacheControl, 'no-store');
      assert.ok(String(firstHit.contentType).includes('application/json'));
      assert.equal(firstHit.envelopeOk, true);

      const pageForecastRequests = () => log.requests.filter((r) => r.path === ROUTE);
      assert.equal(pageForecastRequests().length, 1, 'exactly one page request to the forecast path on open');
      assert.equal(serverHits.filter((h) => !h.probe).length, pageForecastRequests().length, 'page forecast GETs == server hits (not synthetic)');
      evidence.requests.pageForecast = pageForecastRequests().map((r) => ({ method: r.method, path: r.path, search: r.search, sameOrigin: r.sameOrigin, accept: r.accept }));

      const envelopeText = bodyTexts[firstHit.bodyIndex];
      const envelope = JSON.parse(envelopeText);
      const view = envelope.view;
      evidence.responseDigests.push({
        phase: 'settings-open', projectId: mainId, sha256: firstHit.bodySha256, bytes: firstHit.bytes,
        bodyIndex: firstHit.bodyIndex,
      });
      evidence.contract = {
        schema: envelope.schema, envelopeKeys: Object.keys(envelope).sort(), viewKeys: Object.keys(view).sort(),
        authorityKind: view.authority.kind, unifiedSpendingEnabled: view.authority.unifiedSpendingEnabled,
        authorityCurrency: view.authority.currency, authorityTimezone: view.authority.timezone,
        availabilityStatus: view.availability.status, forecastCounts: view.availability.forecastCounts,
        applicableBudgetCount: view.availability.applicableBudgetCount,
        forecastCount: view.forecasts.length, budgetCount: view.budgets.length,
        unsupportedCount: view.unsupported.length, triggeredAlertCount: view.alerts.triggeredCount,
        evaluatedAlertCount: view.alerts.count,
      };
      assert.equal(envelope.ok, true);
      assert.equal(envelope.schema, SCHEMA);
      assert.equal(view.schema, SCHEMA);
      assert.equal(view.authority.kind, 'legacy-budget-ledger');
      assert.equal(view.authority.unifiedSpendingEnabled, false);
      assert.equal(view.authority.currency, 'USD');
      assert.equal(view.authority.timezone, 'UTC');
      assert.equal(view.scope.projectId, mainId);
      assert.equal(view.scope.workspaceId, seed.workspaceId);
      assert.equal(view.availability.status, 'ok');
      assert.equal(view.availability.forecastCounts.total, 10);
      assert.equal(view.availability.forecastCounts.ok, 9);
      assert.equal(view.availability.forecastCounts.insufficient_data, 1);
      assert.equal(view.availability.applicableBudgetCount, 3);
      assert.equal(view.forecasts.length, 10, 'real route returned 10 forecast items');
      assert.equal(view.budgets.length, 3);
      assert.deepEqual(view.availability.reasons, ['no_measured_records'], 'availability carries the real insufficient_data reason');
      assert.equal(view.unsupported.length, 2, 'timeMs limits reported unsupported, not converted');
      assert.equal(view.alerts.advisoryOnly, true);
      assert.equal(view.alerts.triggeredCount, 12);
      assert.equal(view.alerts.count, 50);
      assert.equal(view.alerts.triggered.length, 12);
      assert.equal(view.source.otherProjectUsageRowsExcluded, 1, 'other-project usage excluded from the slice');
      assert.equal(view.source.totalBudgets, 4);
      assert.equal(view.forecasts.filter((item) => item.status === 'ok').length, 9);
      assert.equal(view.forecasts.filter((item) => item.status === 'insufficient_data').length, 1);
      // hard numbers derived from the seeded legacy ledger (no synthetic view)
      const alphaId = seed.budgets.alpha;
      const betaId = seed.budgets.beta;
      const alphaDaily = view.forecasts.find((x) => x.budgetId === alphaId && x.metric === 'dailyMinor');
      const alphaMonthly = view.forecasts.find((x) => x.budgetId === alphaId && x.metric === 'monthlyMinor');
      const betaMonthly = view.forecasts.find((x) => x.budgetId === betaId && x.metric === 'monthlyMinor');
      assert.equal(alphaDaily.limit, 150);
      assert.equal(alphaDaily.forecast.totalSpent, 100);
      assert.equal(alphaDaily.forecast.projectedPeriodEndSpend, 200);
      assert.equal(alphaDaily.forecast.timeToExhaustionMs, 21_600_000);
      assert.equal(alphaDaily.forecast.projectedOverBudget, true);
      assert.equal(alphaMonthly.forecast.totalSpent, 3900);
      assert.equal(alphaMonthly.forecast.projectedPeriodEndSpend, 4741);
      assert.equal(alphaMonthly.forecast.remainingBudget, 6100);
      assert.equal(betaMonthly.limit, 3000);
      assert.equal(betaMonthly.forecast.projectedOverBudget, true);
      assert.equal(betaMonthly.forecast.timeToExhaustionMs, 0);
      assert.equal(betaMonthly.forecast.remainingBudget, -900);
      assert.equal(new Set(view.forecasts.map((x) => x.budgetId)).size, 3, 'three budget nodes are never summed');
      // real insufficient_data forecast: non-empty reasons, null projection/confidence (never a fabricated 0)
      const extraDaily = view.forecasts.find((x) => x.budgetId === seed.budgets.extra && x.metric === 'dailyMinor');
      assert.equal(extraDaily.status, 'insufficient_data');
      assert.deepEqual(extraDaily.reasons, ['no_measured_records']);
      assert.equal(extraDaily.forecast.projectedPeriodEndSpend, null);
      assert.equal(extraDaily.forecast.confidence, null);
      assert.equal(extraDaily.forecast.timeToExhaustionReason, 'no_forecast');
      assert.equal(extraDaily.limit, 500);
      assert.equal(extraDaily.forecast.totalSpent, 0);
      assert.equal(extraDaily.period.timezone, 'Pacific/Kiritimati');
      assert.equal(extraDaily.period.start, '2026-12-26T10:00:00.000Z');
      assert.equal(extraDaily.period.end, '2026-12-27T10:00:00.000Z');
      // no other-project leakage in the real response
      assert.equal(envelopeText.includes(W846_LABELS.other), false, 'other-project label absent from the response');
      assert.equal(envelopeText.includes('54321'), false, 'other-project spend absent from the response');
      assert.equal(envelopeText.includes(W846_LABELS.usageNote), false, 'raw usage note absent from the response');

      evidence.checks.settingsOpen = {
        uiForecastGets: uiHits().length, pageForecastRequests: pageForecastRequests().length,
        serverHitIndex: 0, status: firstHit.status, cacheControl: firstHit.cacheControl,
        contentType: firstHit.contentType, bytes: firstHit.bytes, bodySha256: firstHit.bodySha256,
        hasSessionCookie: firstHit.hasSessionCookie, query: firstHit.query,
      };

      // ---------- direct owner probe: deep-equal view ----------
      const cookies = await context.cookies(base);
      const ownerSession = cookies.find((c) => c.name === 'shall_web_session');
      assert.ok(ownerSession, 'owner session cookie present after browser sign-in');
      const probeRes = await fetch(`${base}${ROUTE}?projectId=${encodeURIComponent(mainId)}`, {
        headers: { cookie: `shall_web_session=${ownerSession.value}`, accept: 'application/json', 'x-w846-probe': '1' },
      });
      const probeText = await probeRes.text();
      const probeJson = JSON.parse(probeText);
      assert.equal(probeRes.status, 200, probeText.slice(0, 300));
      assert.equal(probeRes.headers.get('cache-control'), 'no-store');
      assert.ok(String(probeRes.headers.get('content-type')).includes('application/json'));
      assert.equal(probeJson.ok, true);
      assert.equal(probeJson.schema, SCHEMA);
      assert.deepEqual(probeJson.view, view, 'direct owner probe view is deep-equal to the page response view');
      assert.equal(sha256Hex(probeText), firstHit.bodySha256, 'direct probe response digest equals the page response digest');
      const probeHit = serverHits.find((h) => h.probe && h.status === 200);
      assert.ok(probeHit, 'owner probe observed at the server fetch boundary');
      assert.equal(probeHit.hasSessionCookie, true);
      evidence.checks.directOwnerProbe = {
        status: probeRes.status, cacheControl: probeRes.headers.get('cache-control'),
        bytes: Buffer.byteLength(probeText), sha256: sha256Hex(probeText),
        deepEqualView: true, equalsPageDigest: sha256Hex(probeText) === firstHit.bodySha256,
      };
      assert.equal(uiHits().length, 1, 'owner probe is not counted as a UI hit');

      // ---------- UI vs REAL view equality (EN) ----------
      const snapEn = await page.evaluate(SNAP_FN);
      const cmpEn = assertSnapshotMatchesView(snapEn, view, { locale: 'en' });
      const insuffCard = snapEn.cards.find((c) => c.forecastStatus === 'insufficient_data');
      assert.ok(insuffCard, 'the real insufficient_data forecast is rendered as a card');
      assert.deepEqual(insuffCard.reasons, ['no_measured_records'], 'per-forecast reasons chip rendered');
      assert.equal(insuffCard.kpis.projected.value, 'not projected', 'null projection is not projected, never 0');
      assert.equal(insuffCard.kpis.overunder.value, 'not projected');
      assert.equal(insuffCard.kpis.exhaustion.value, 'not projected — no forecast');
      assert.equal(insuffCard.kpis.confidence.value, 'not reported', 'null confidence is not reported, never a fabricated value');
      assert.equal(insuffCard.confidenceLevel, null);
      assert.equal(insuffCard.exhaustionBefore, 'unknown');
      assert.ok(snapEn.availabilityText.includes('no measured records'), 'availability shows the insufficient_data reason');
      assert.ok(snapEn.advisoryText.includes('advisory only — no automatic stop'));
      assert.equal(snapEn.advisoryOnlyAttr, 'true');
      assert.ok(snapEn.fullText.includes('heuristic (not a statistical guarantee)'));
      assert.ok(snapEn.fullText.includes('exhausts before period end: yes') || snapEn.fullText.includes('Exhausts before period end: yes'));
      evidence.uiViewEquality = {
        en: cmpEn,
        desc: 'DOM snapshot compared field-for-field against the REAL w842 route view (authority, currency/timezone, counts, every forecast card field, alerts, unsupported, source counts, limitations)',
      };
      evidence.checks.realOk = {
        availability: snapEn.availability, cardCount: snapEn.cardCount, mainCardCount: snapEn.mainCardCount,
        morePresent: snapEn.morePresent, moreSummary: snapEn.moreSummary, kpiCount: snapEn.kpiCount,
        advisoryOnlyAttr: snapEn.advisoryOnlyAttr, alertItems: snapEn.alertItems.length,
        thresholdCount: snapEn.thresholdCount, unsupported: snapEn.unsupported.length,
        authorityAttr: snapEn.context.authorityAttr, currency: snapEn.context.currency, timezone: snapEn.context.timezone,
        projectId: snapEn.context.projectId, inV7Budget: snapEn.inV7Budget,
      };
      await shot(page, 'desktop-1440-budget-forecast-live-real-ok-en.png');

      // ---------- Refresh CLICK: exactly one extra GET, then no polling ----------
      await page.locator('#bf-refresh').click();
      await waitFor(() => uiHits().length >= 2, 'forecast GET after Refresh click');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1500);
      assert.equal(uiHits().length, 2, 'Refresh click adds exactly one GET');
      assert.equal(pageForecastRequests().length, 2, 'Refresh click adds exactly one page request');
      assert.equal(uiHits()[1].method, 'GET');
      assert.equal(uiHits()[1].status, 200);
      assert.equal(uiHits()[1].bodySha256, firstHit.bodySha256, 'deterministic fixed-clock response after Refresh');
      evidence.checks.refreshClick = { before: 1, after: uiHits().length, extra: 1, sha256: uiHits()[1].bodySha256, idleWindowMs: 1500 };

      // ---------- Refresh ENTER (keyboard): exactly one extra GET ----------
      await page.locator('#bf-refresh').focus();
      const focused = await page.evaluate(() => document.activeElement?.id);
      assert.equal(focused, 'bf-refresh', 'Refresh is focusable');
      await page.keyboard.press('Enter');
      await waitFor(() => uiHits().length >= 3, 'forecast GET after keyboard Enter');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1500);
      assert.equal(uiHits().length, 3, 'keyboard Enter on Refresh adds exactly one GET');
      assert.equal(pageForecastRequests().length, 3, 'keyboard Enter adds exactly one page request');
      assert.equal(uiHits()[2].method, 'GET');
      evidence.checks.refreshEnter = { focused, before: 2, after: uiHits().length, extra: 1, sha256: uiHits()[2].bodySha256, idleWindowMs: 1500 };

      // ---------- no polling after idle; no mutation requests in the window ----------
      await sleep(1200);
      assert.equal(uiHits().length, 3, 'no polling after the idle window');
      const windowRequests = log.requests.slice(observationStart);
      const nonGet = windowRequests.filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method));
      assert.equal(nonGet.length, 0, `signed-in window has zero mutation requests: ${nonGet.map((r) => r.method + ' ' + r.path).join(', ')}`);
      assert.equal(windowRequests.filter((r) => r.path === ROUTE && r.method !== 'GET').length, 0, 'forecast route only GET');
      evidence.checks.noPollingAndNoMutation = {
        signedInWindowRequests: windowRequests.length,
        forecastPageRequests: pageForecastRequests().length,
        mutationRequests: nonGet.length,
        methods: [...new Set(windowRequests.map((r) => r.method))].sort(),
        idleWindowMs: 1200,
      };

      // ---------- Arabic RTL reload: labels/numbers same ----------
      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast [data-bf="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 4, 'Arabic reload forecast GET');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(900);
      assert.equal(uiHits().length, 4, 'Arabic reload sends exactly one forecast GET');
      const arHit = uiHits()[3];
      assertForecastRequestShape(arHit, mainId);
      assert.equal(arHit.bodySha256, firstHit.bodySha256, 'Arabic reload response is the same real view');

      const snapAr = await page.evaluate(SNAP_FN);
      assert.equal(snapAr.htmlDir, 'rtl');
      assert.equal(snapAr.sectionLang, 'ar');
      assert.equal(snapAr.sectionDir, 'rtl');
      assert.equal(snapAr.hasView, true);
      assert.equal(snapAr.availability, 'ok');
      assert.equal(snapAr.advisoryText.includes('استشارية فقط — بلا إيقاف تلقائي'), true);
      assert.equal(snapAr.refresh.text, 'تحديث');
      assert.equal(snapAr.alertItems.length, snapEn.alertItems.length, 'AR alert count unchanged');
      // same numbers for the same cards (digit signature per card)
      const numsOf = (snap) => snap.cards.map((c) => Object.fromEntries(Object.entries(c.kpis).map(([k, v]) => [k, (v.value.match(/\d[\d,.\/]*\d|\d/g) || []).join('|')])));
      assert.deepEqual(numsOf(snapAr), numsOf(snapEn), 'AR reload shows the same numbers as EN for every KPI');
      assert.deepEqual(snapAr.cards.map((c) => [c.budgetId, c.metric, c.forecastStatus]), snapEn.cards.map((c) => [c.budgetId, c.metric, c.forecastStatus]), 'AR cards are the same real items');
      // AR structural equality against the same real view
      const cmpAr = assertSnapshotMatchesView(snapAr, view, { locale: 'ar' });
      evidence.uiViewEquality.ar = cmpAr;
      evidence.checks.arabic = {
        htmlDir: snapAr.htmlDir, lang: snapAr.sectionLang, dir: snapAr.sectionDir,
        hasArabicTitle: snapAr.heading, refreshText: snapAr.refresh.text,
        timeDirs: snapAr.cards[0].periodTimeDirs, alertItems: snapAr.alertItems.length,
        numbersEqualEn: true, cardsEqualEn: true,
      };
      await shot(page, 'desktop-1440-budget-forecast-live-real-ok-ar.png');

      // ---------- mobile 390px: zero overflow ----------
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(450);
      const mobile = await page.evaluate(() => {
        const section = document.querySelector('#v3-budget-forecast');
        const button = section.querySelector('#bf-refresh');
        const b = section.getBoundingClientRect();
        const k = section.querySelector('.bf-kpis');
        return {
          width: window.innerWidth,
          sectionScroll: section.scrollWidth - section.clientWidth,
          docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          left: b.left, right: b.right,
          buttonVisible: Boolean(button) && button.getBoundingClientRect().width > 0,
          buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
          kpiColumns: k ? getComputedStyle(k).gridTemplateColumns.split(' ').filter((x) => x && x !== 'none').length : 0,
          cards: section.querySelectorAll('[data-bf-forecast="1"]').length,
        };
      });
      evidence.checks.mobile390 = mobile;
      assert.equal(mobile.width, 390);
      assert.equal(mobile.sectionScroll <= 1, true, 'section has no horizontal scroll at 390px');
      assert.equal(mobile.docScroll <= 1, true, 'document has no horizontal scroll at 390px');
      assert.equal(mobile.left >= -1, true, 'section starts inside the 390px viewport');
      assert.equal(mobile.right <= mobile.width + 1, true, 'section stays inside the 390px viewport');
      assert.equal(mobile.buttonVisible, true, 'Refresh stays visible on mobile');
      assert.equal(mobile.buttonHeight >= 36, true, 'Refresh keeps a usable touch target');
      assert.equal(mobile.kpiColumns <= 2, true, 'KPI grid collapses at phone width');
      assert.equal(mobile.cards, 10, 'all real forecast cards still present on mobile');
      await shot(page, 'mobile-390-budget-forecast-live-real-ok-ar.png');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));

      // ---------- empty/no_budget project on the SAME real backend ----------
      await page.goto(settingsUrl(base, seed.workspaceId, emptyId), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast [data-bf-availability="no_budget"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 5, 'empty-project forecast GET');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(700);
      assert.equal(uiHits().length, 5, 'one new forecast GET for the empty project');
      const emptyHit = uiHits()[4];
      assertForecastRequestShape(emptyHit, emptyId);
      assert.equal(emptyHit.status, 200);
      const emptyView = JSON.parse(bodyTexts[emptyHit.bodyIndex]).view;
      assert.equal(emptyView.availability.status, 'no_budget');
      assert.equal(emptyView.forecasts.length, 0);
      assert.equal(emptyView.availability.applicableBudgetCount, 0);
      const emptySnap = await page.evaluate(SNAP_FN);
      assert.equal(emptySnap.availability, 'no_budget');
      assert.equal(emptySnap.cardCount, 0, 'no forecast cards for no_budget');
      assert.equal(emptySnap.kpiCount, 0, 'no KPI numbers for no_budget');
      assert.equal(emptySnap.hasForecasts, false, 'no forecasts block for no_budget');
      assert.ok(emptySnap.availabilityText.includes('No stored budget in the active authority covers this project'));
      assert.deepEqual(emptySnap.availabilityReasons, emptyView.availability.reasons);
      assert.equal(emptySnap.fullText.includes('0.00 USD'), false, 'no fabricated amount');
      assert.equal(emptySnap.advisoryOnlyAttr, 'true');
      assert.deepEqual(emptySnap.unsupported, []);
      evidence.checks.emptyNoBudget = {
        status: emptyHit.status, availability: emptyView.availability.status,
        forecasts: emptyView.forecasts.length, cardCount: emptySnap.cardCount, kpiCount: emptySnap.kpiCount,
        reasons: emptyView.availability.reasons, bodySha256: emptyHit.bodySha256,
      };
      await shot(page, 'desktop-1440-budget-forecast-live-real-empty-en.png');

      // ---------- no-project (owner, Settings URL without projectId): blocked, zero GETs ----------
      const hitsBeforeNoProject = uiHits().length;
      await page.goto(settingsUrl(base, seed.workspaceId, ''), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast [data-bf-blocked="no_project"]', { state: 'attached', timeout: 30000 });
      await sleep(900);
      assert.equal(uiHits().length, hitsBeforeNoProject, 'no-project state sends zero forecast GETs');
      const noProjectSnap = await page.evaluate(SNAP_FN);
      assert.equal(noProjectSnap.blocked, 'no_project');
      assert.equal(noProjectSnap.hasView, false);
      assert.equal(noProjectSnap.cardCount, 0);
      assert.ok(noProjectSnap.blockedText.includes('Select a project'));
      evidence.checks.noProjectUi = { blocked: noProjectSnap.blocked, uiForecastGetsAdded: 0, hasView: noProjectSnap.hasView };
      await shot(page, 'desktop-1440-budget-forecast-live-real-no-project-en.png');

      // ---------- non-owner UI (signed-in session, engineer): owner gate blocks before any GET ----------
      const nonOwner = createNonOwnerSession(runtime);
      const nonOwnerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await nonOwnerContext.addCookies([{
        name: 'shall_web_session', value: nonOwner.token, url: base, httpOnly: true, sameSite: 'Lax',
      }]);
      const nonOwnerPage = await nonOwnerContext.newPage();
      const nonOwnerLog = { requests: [], forecastResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(nonOwnerPage, base, nonOwnerLog);
      await nonOwnerPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForSelector('#v3-account-button', { timeout: 30000 });
      await nonOwnerPage.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), NON_OWNER_NAME, { timeout: 30000 });
      const nonOwnerHitsBefore = uiHits().length;
      await nonOwnerPage.goto(settingsUrl(base, seed.workspaceId, mainId), { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForSelector('[data-v7-owner-only-blocked="1"]', { state: 'attached', timeout: 30000 });
      await sleep(1000);
      const nonOwnerDom = await nonOwnerPage.evaluate(() => ({
        hasBudgetForecastSection: Boolean(document.querySelector('#v3-budget-forecast')),
        ownerOnlyBlocked: Boolean(document.querySelector('[data-v7-owner-only-blocked="1"]')),
        blockedText: (document.querySelector('[data-v7-owner-only-blocked="1"]')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300),
        hasView: Boolean(document.querySelector('#v3-budget-forecast [data-bf="view"]')),
      }));
      const nonOwnerForecastRequests = nonOwnerLog.requests.filter((r) => r.path === ROUTE).length;
      assert.equal(nonOwnerForecastRequests, 0, 'non-owner session sends zero budget-forecast GETs');
      assert.equal(uiHits().length, nonOwnerHitsBefore, 'non-owner session adds zero forecast server hits');
      assert.equal(nonOwnerDom.hasBudgetForecastSection, false, 'non-owner never gets the budget forecast section');
      assert.equal(nonOwnerDom.ownerOnlyBlocked, true, 'non-owner sees the owner-only blocked note');
      await nonOwnerContext.close();

      const nonOwnerProbe = await fetch(`${base}${ROUTE}?projectId=${encodeURIComponent(mainId)}`, {
        headers: { cookie: nonOwner.cookie, accept: 'application/json', 'x-w846-probe': '1' },
      });
      const nonOwnerProbeText = await nonOwnerProbe.text();
      const nonOwnerProbeJson = JSON.parse(nonOwnerProbeText);
      assert.equal(nonOwnerProbe.status, 403, `signed-in non-owner direct route answer is 403: ${nonOwnerProbe.status}`);
      assert.equal(nonOwnerProbeJson.code, 'authz/route-not-wired');
      assert.equal(nonOwnerProbe.headers.get('cache-control'), 'no-store');
      assert.equal(typeof nonOwnerProbeJson.view, 'undefined', 'non-owner 403 carries no view');
      assert.equal(nonOwnerProbeText.includes('monthlyMinor') || nonOwnerProbeText.includes('totalSpent'), false, 'no forecast leak in 403');

      // ---------- signed-out: direct 401 + UI shows sign-in, zero forecast GETs ----------
      const signedOutProbe = await fetch(`${base}${ROUTE}?projectId=${encodeURIComponent(mainId)}`, {
        headers: { accept: 'application/json', 'x-w846-probe': '1' },
      });
      const signedOutProbeText = await signedOutProbe.text();
      const signedOutProbeJson = JSON.parse(signedOutProbeText);
      assert.equal(signedOutProbe.status, 401);
      assert.equal(signedOutProbeJson.code, 'auth/not-signed-in');
      assert.equal(signedOutProbe.headers.get('cache-control'), 'no-store');
      assert.equal(typeof signedOutProbeJson.view, 'undefined');

      const signedOutContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const signedOutPage = await signedOutContext.newPage();
      const signedOutLog = { requests: [], forecastResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(signedOutPage, base, signedOutLog);
      await signedOutPage.goto(settingsUrl(base, seed.workspaceId, mainId), { waitUntil: 'domcontentloaded' });
      await signedOutPage.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await sleep(700);
      const signedOutForecastRequests = signedOutLog.requests.filter((r) => r.path === ROUTE).length;
      assert.equal(signedOutForecastRequests, 0, 'signed-out page sends zero budget-forecast GETs');
      assert.equal(await signedOutPage.locator('#v3-budget-forecast').count(), 0, 'signed-out page has no budget forecast section');
      await signedOutContext.close();

      // ---------- owner direct probe for an unknown project: fixed 404 code ----------
      const unknownProbe = await fetch(`${base}${ROUTE}?projectId=${encodeURIComponent('p_w846_does_not_exist')}`, {
        headers: { cookie: `shall_web_session=${ownerSession.value}`, accept: 'application/json', 'x-w846-probe': '1' },
      });
      const unknownProbeJson = await unknownProbe.json();
      assert.equal(unknownProbe.status, 404);
      assert.equal(unknownProbeJson.code, 'budget_forecast/project_not_found');
      assert.equal(typeof unknownProbeJson.view, 'undefined');

      evidence.authGate = {
        nonOwner: {
          signedIn: true, uiForecastRequests: nonOwnerForecastRequests,
          serverHitsDuringNonOwnerSession: uiHits().length - nonOwnerHitsBefore,
          hasBudgetForecastSection: nonOwnerDom.hasBudgetForecastSection,
          ownerOnlyBlocked: nonOwnerDom.ownerOnlyBlocked, blockedText: nonOwnerDom.blockedText,
          directProbeStatus: nonOwnerProbe.status, directProbeCode: nonOwnerProbeJson.code,
          directProbeHasView: typeof nonOwnerProbeJson.view !== 'undefined',
        },
        signedOut: {
          uiForecastRequests: signedOutForecastRequests,
          directProbeStatus: signedOutProbe.status, directProbeCode: signedOutProbeJson.code,
          directProbeHasView: typeof signedOutProbeJson.view !== 'undefined',
        },
        ownerUnknownProject: { status: unknownProbe.status, code: unknownProbeJson.code },
      };

      // ---------- final invariants ----------
      evidence.pageErrors = log.pageErrors;
      evidence.consoleErrors = log.consoleErrors;
      evidence.serverErrors = log.serverErrors;
      evidence.requestFailures = log.requestFailures;
      classifyErrors(log, uiHits, evidence);
      evidence.requests.pageForecast = pageForecastRequests().map((r) => ({ method: r.method, path: r.path, search: r.search, sameOrigin: r.sameOrigin, accept: r.accept }));
      assert.equal(evidence.requests.pageForecast.length, pageForecastRequests().length);
      assert.equal(evidence.requests.pageForecast.length, 5, 'five page forecast GETs: open + click + Enter + AR reload + empty project');
      assert.equal(uiHits().length, 5, 'total UI forecast GETs: open + click + Enter + AR reload + empty project');
      assert.equal(uiHits().every((h) => h.method === 'GET' && h.status === 200 && h.cacheControl === 'no-store'), true);
      assert.equal(serverHits.filter((h) => h.probe).length >= 4, true, 'direct probes observed at the server boundary');
      evidence.requests.serverHits = serverHits.map((h, i) => ({
        i, at: h.at, method: h.method, path: h.path, query: h.query, probe: h.probe,
        hasSessionCookie: h.hasSessionCookie, accept: h.accept, status: h.status,
        cacheControl: h.cacheControl, contentType: h.contentType, bytes: h.bytes,
        bodySha256: h.bodySha256, bodyIndex: h.bodyIndex, envelopeOk: h.envelopeOk,
      }));
      evidence.requests.counts = {
        pageForecastRequests: pageForecastRequests().length,
        serverHitsTotal: serverHits.length,
        uiServerHits: uiHits().length,
        probeHits: serverHits.filter((h) => h.probe).length,
        pageEqualsServerUi: pageForecastRequests().length === uiHits().length,
      };

      evidence.ok = true;
      writeEvidence();
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    CURRENT_BASE = '';
    writeEvidence();
  }
  assert.equal(evidence.ok, true, 'W846 main evidence run completed');
  assert.equal(evidence.screenshots.length >= 4, true, 'screenshots written (EN, AR, mobile, empty)');
});

// ───────────────────────────────────────────────────────────────────────────
// 2. UNIFIED SpendingAuthority variant — same real route, authority kind differs
// ───────────────────────────────────────────────────────────────────────────
test('W846 live real-route unified SpendingAuthority: authority kind unified-spending, real OK view + UI equality, Refresh, AR numbers unchanged', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = UNIFIED_EVIDENCE_RAW ? resolve(process.cwd(), UNIFIED_EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'w846-budget-forecast-ui-live-real-unified-smoke', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W846_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W846_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'local-only; temp file SQLite + loopback IdP signed-in owner; v7UnifiedSpending=true; unified SpendingAuthority path budget + real reserve/reconcile measured usage; real w842 route; real Chromium; no route fulfilment',
    route: ROUTE,
    playwrightRouteHandlersInstalledForBudgetForecast: 0,
    requests: { pageForecast: [], serverHits: [], counts: {} },
    responseDigests: [], contract: null, checks: {}, screenshots: [], screenshotDigests: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium viewport emulation only. Temp SQLite/dataDir/loopback IdP; synthetic unified budget + usage via runtime.v7Spending.setBudget and authority.reserve/reconcile (same calls as POST /api/v1/v7/spending/budgets). No production data or external network.',
      'The unified authority is the ACTIVE authority for this runtime (v7UnifiedSpending=true): view.authority.kind=unified-spending.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  try {
    await withLiveStack({ now: W846_NOW_MS, label: 'unified-live', unified: true }, async ({ base, port, serverHits, bodyTexts, seed }) => {
      CURRENT_BASE = base;
      evidence.runtime = { port, db: 'temp file SQLite (w846-live.db)', schedulerStarted: false, unifiedSpending: true };
      evidence.seed = seed;
      const uiHits = () => serverHits.filter((h) => !h.probe);
      const mainId = seed.projects.main.id;

      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = { requests: [], forecastResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);
      await signInOwner(page);
      const observationStart = log.requests.length;
      await page.goto(settingsUrl(base, seed.workspaceId, mainId), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast [data-bf="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 1, 'unified forecast GET');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1000);
      assert.equal(uiHits().length, 1, 'exactly one forecast GET on Settings open (unified)');
      const hit = uiHits()[0];
      assertForecastRequestShape(hit, mainId);
      assert.equal(hit.status, 200);
      assert.equal(hit.cacheControl, 'no-store');
      const envelopeText = bodyTexts[hit.bodyIndex];
      const envelope = JSON.parse(envelopeText);
      const view = envelope.view;
      assert.equal(view.schema, SCHEMA);
      assert.equal(view.authority.kind, 'unified-spending');
      assert.equal(view.authority.unifiedSpendingEnabled, true);
      assert.equal(view.availability.status, 'ok');
      assert.equal(view.availability.forecastCounts.total, 4);
      assert.equal(view.availability.applicableBudgetCount, 1);
      assert.equal(view.forecasts.length, 4);
      assert.equal(view.budgets.length, 1);
      assert.equal(view.budgets[0].coversProjectAs, 'whole_project');
      assert.equal(view.source.otherProjectUsageRowsExcluded, 1);
      const monthly = view.forecasts.find((x) => x.metric === 'monthlyMinor');
      assert.equal(monthly.forecast.totalSpent, 3600);
      assert.equal(monthly.forecast.projectedPeriodEndSpend, 4376);
      assert.equal(monthly.limit, 10000);
      evidence.contract = {
        schema: envelope.schema, authorityKind: view.authority.kind, unifiedSpendingEnabled: view.authority.unifiedSpendingEnabled,
        availabilityStatus: view.availability.status, forecastCounts: view.availability.forecastCounts,
        forecastCount: view.forecasts.length, budgetCount: view.budgets.length,
        appliedBudgetLabel: view.budgets[0].label, effectiveLimits: view.budgets[0].effectiveLimits,
      };
      evidence.responseDigests.push({ phase: 'unified-settings-open', sha256: hit.bodySha256, bytes: hit.bytes });

      const snapEn = await page.evaluate(SNAP_FN);
      const cmpEn = assertSnapshotMatchesView(snapEn, view, { locale: 'en' });
      assert.ok(snapEn.fullText.includes('Unified spending authority (unified-spending)'));
      evidence.uiViewEquality = { en: cmpEn };
      evidence.checks.unifiedOk = {
        availability: snapEn.availability, cardCount: snapEn.cardCount, authorityAttr: snapEn.context.authorityAttr,
        authorityText: snapEn.context.authorityText, morePresent: snapEn.morePresent,
      };
      if (screenshotDir) {
        mkdirSync(screenshotDir, { recursive: true });
        await scrollForecastTop(page);
        const name = 'desktop-1440-budget-forecast-live-real-unified-ok-en.png';
        await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
        evidence.screenshots.push(name);
        evidence.screenshotDigests[name] = sha256Hex(readFileSync(join(screenshotDir, name)));
      }

      // Refresh click: one extra GET
      await page.locator('#bf-refresh').click();
      await waitFor(() => uiHits().length >= 2, 'unified Refresh GET');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1200);
      assert.equal(uiHits().length, 2, 'unified Refresh adds exactly one GET');
      assert.equal(uiHits()[1].bodySha256, hit.bodySha256);

      // AR reload: numbers unchanged
      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast [data-bf="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 3, 'unified AR forecast GET');
      await page.waitForFunction(() => document.querySelector('#bf-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(700);
      assert.equal(uiHits().length, 3, 'unified Arabic reload sends exactly one forecast GET');
      const snapAr = await page.evaluate(SNAP_FN);
      assert.equal(snapAr.htmlDir, 'rtl');
      const cmpAr = assertSnapshotMatchesView(snapAr, view, { locale: 'ar' });
      const numsOf = (snap) => snap.cards.map((c) => Object.fromEntries(Object.entries(c.kpis).map(([k, v]) => [k, (v.value.match(/\d[\d,.\/]*\d|\d/g) || []).join('|')])));
      assert.deepEqual(numsOf(snapAr), numsOf(snapEn), 'unified AR numbers equal EN numbers');
      evidence.uiViewEquality.ar = cmpAr;
      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));

      const windowRequests = log.requests.slice(observationStart).filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method));
      assert.equal(windowRequests.length, 0, 'unified signed-in window has zero mutation requests');
      evidence.pageErrors = log.pageErrors;
      evidence.consoleErrors = log.consoleErrors;
      evidence.serverErrors = log.serverErrors;
      evidence.requestFailures = log.requestFailures;
      classifyErrors(log, uiHits, evidence);
      evidence.requests.pageForecast = log.requests.filter((r) => r.path === ROUTE).map((r) => ({ method: r.method, path: r.path, search: r.search }));
      evidence.requests.serverHits = serverHits.map((h, i) => ({
        i, method: h.method, query: h.query, probe: h.probe, status: h.status, cacheControl: h.cacheControl,
        bytes: h.bytes, bodySha256: h.bodySha256, hasSessionCookie: h.hasSessionCookie, envelopeOk: h.envelopeOk,
      }));
      evidence.requests.counts = {
        pageForecastRequests: evidence.requests.pageForecast.length,
        uiServerHits: uiHits().length, probeHits: serverHits.filter((h) => h.probe).length,
        pageEqualsServerUi: evidence.requests.pageForecast.length === uiHits().length,
      };
      evidence.ok = true;
      writeEvidence();
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    CURRENT_BASE = '';
    writeEvidence();
  }
  assert.equal(evidence.ok, true, 'W846 unified evidence run completed');
});

// ───────────────────────────────────────────────────────────────────────────
// 3. NEGATIVE CONTROL — separate runtime, server-level 404 on the forecast
//    route only: section-local error, rest of the budget section stays, the
//    main OK assertion would fail.
// ───────────────────────────────────────────────────────────────────────────
test('W846 negative control: a server-level 404 on the forecast route is section-local and the main OK assertion fails', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = NEGATIVE_EVIDENCE_RAW ? resolve(process.cwd(), NEGATIVE_EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'w846-budget-forecast-ui-live-real-negative-control-404', startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W846_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W846_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'SEPARATE temp runtime with a server-level 404 simulation on the forecast route only (observed wrapper, no Playwright route); everything else real; not part of main evidence',
    route: ROUTE, simulatedStatus: 404, simulatedCode: 'w846/negative-control-404',
    requests: [], screenshots: [], screenshotDigests: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  try {
    await withLiveStack({ now: W846_NOW_MS, label: 'negative-404', forecast404: true }, async ({ base, port, serverHits, seed }) => {
      CURRENT_BASE = base;
      evidence.runtime = { port };
      const mainId = seed.projects.main.id;
      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = { requests: [], forecastResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);
      await signInOwner(page);
      await page.goto(settingsUrl(base, seed.workspaceId, mainId), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-budget-forecast [data-bf-error="1"]', { state: 'attached', timeout: 30000 });
      await sleep(900);
      assert.equal(serverHits.length, 1, 'exactly one server-level 404 hit');
      assert.equal(serverHits[0].status, 404);
      assert.equal(serverHits[0].simulated.startsWith('server-level 404'), true);
      assert.equal(serverHits[0].hasSessionCookie, true, 'the 404 was for the signed-in owner request');
      assert.equal(new URLSearchParams(serverHits[0].query).get('projectId'), mainId);

      const snap = await page.evaluate(SNAP_FN);
      assert.ok(snap.error, 'section-local error rendered');
      assert.equal(snap.error.status, '404');
      assert.equal(snap.error.code, 'w846/negative-control-404');
      assert.ok(snap.error.text.includes('The budget forecast is unavailable on this runtime (HTTP 404)'));
      assert.ok(snap.error.text.includes('Other V7 Controls sections are unaffected'));
      assert.equal(snap.hasView, false, 'no forecast view on the server-level 404');
      assert.equal(snap.cardCount, 0);
      assert.equal(snap.kpiCount, 0);
      assert.equal(snap.hasForecasts, false);
      assert.equal(snap.inV7Budget, true, 'still inside the existing V7 budget section');

      // section-local: the rest of the budget section is still rendered.
      const sectionCtx = await page.evaluate(() => {
        const v7 = document.querySelector('[data-v7-section="budget"]');
        const fc = document.querySelector('#v3-budget-forecast');
        return {
          v7Present: Boolean(v7), v7Text: (v7?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600),
          forecastSiblings: fc && fc.parentElement ? fc.parentElement.children.length : 0,
          settingsViewPresent: Boolean(document.querySelector('#v3-view')),
        };
      });
      assert.equal(sectionCtx.v7Present, true);
      assert.ok(sectionCtx.v7Text.includes('Budget & hard limits'), 'budget ledger heading still rendered');
      assert.ok(sectionCtx.v7Text.length > 150, 'other budget ledger content still rendered');
      assert.equal(sectionCtx.settingsViewPresent, true);

      // the main OK assertion would fail on this negative control (that is the point)
      const mainOkWouldPass = snap.availability === 'ok' && snap.cardCount === 8 && snap.hasView;
      assert.equal(mainOkWouldPass, false, 'main OK assertion must fail on the server-level 404 control');
      assert.equal(snap.availability, null, 'no availability marker on the error state');

      evidence.serverHits = serverHits.map((h, i) => ({
        i, method: h.method, query: h.query, hasSessionCookie: h.hasSessionCookie, probe: h.probe,
        status: h.status, cacheControl: h.cacheControl, simulated: h.simulated, bodySha256: h.bodySha256,
      }));
      evidence.sectionLocal = {
        errorStatus: snap.error.status, errorCode: snap.error.code,
        errorText: snap.error.text.slice(0, 400),
        hasView: snap.hasView, cardCount: snap.cardCount, kpiCount: snap.kpiCount,
        inV7Budget: snap.inV7Budget, budgetSectionStillRendered: sectionCtx.v7Text.length > 150,
        budgetSectionHeading: 'Budget & hard limits', siblingBlocks: sectionCtx.forecastSiblings,
      };
      evidence.mainOkAssertionWouldFail = {
        wouldPass: mainOkWouldPass,
        because: 'availability is not ok (error state), 0 cards, no [data-bf="view"]',
      };
      evidence.requests = log.requests.filter((r) => r.path === ROUTE);
      evidence.pageErrors = log.pageErrors;
      evidence.consoleErrors = log.consoleErrors;
      evidence.serverErrors = log.serverErrors;
      evidence.requestFailures = log.requestFailures;

      if (screenshotDir) {
        mkdirSync(screenshotDir, { recursive: true });
        await scrollForecastTop(page);
        const name = 'desktop-1440-budget-forecast-live-real-negative-404.png';
        await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
        evidence.screenshots.push(name);
        evidence.screenshotDigests[name] = sha256Hex(readFileSync(join(screenshotDir, name)));
      }
      evidence.ok = true;
      writeEvidence();
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    CURRENT_BASE = '';
    writeEvidence();
  }
  assert.equal(evidence.ok, true, 'W846 negative-control run completed');
});
