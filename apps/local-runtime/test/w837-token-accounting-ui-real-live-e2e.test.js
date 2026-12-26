// W837 — opt-in live Chromium evidence for the read-only token accounting card
// inside Outcome Economics against the REAL W833 backend route
// (GET /api/v1/outcome-economics/token-accounting) in a real createApp runtime.
//
// W834 closed the UI wiring with a live smoke whose token-accounting request
// was answered by a Playwright route fulfilment (a synthetic w833-shaped view)
// because the W833 backend route was not merged into that worktree. This suite
// closes that residual: there is NO Playwright route for the token-accounting
// path. Every browser GET reaches the real Hono route, is observed at the
// server fetch boundary, and the parsed response is compared field by field to
// what the DOM renders for the SAME selected project.
//
// Run explicitly (default is skipped):
//   SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E=1 \
//   SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_SCREENSHOT_DIR=reports/evidence/token-accounting-ui-real-r240 \
//   SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_EVIDENCE=reports/evidence/token-accounting-ui-real-r240/live-smoke.json \
//   SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/token-accounting-ui-real-r240/negative-control.json \
//   node --test apps/local-runtime/test/w837-token-accounting-ui-real-live-e2e.test.js
//
// Scope: fresh temp file SQLite + fresh temp dataDir + dynamic loopback port +
// loopback test IdP (signed-in owner) + real Chromium. Synthetic projects and
// synthetic resource_usage rows are seeded through the app-owned
// OutcomeEconomicsService (see w837-token-accounting-ui-real-fixture.js).
// No production data, no provider API/invoice/DSH log, no external network,
// no spend, no full L4, no mutation route, no pin/R01 edits.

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
import { TOKEN_ACCOUNTING_ROUTE_PATH } from '../src/tokenAccountingApi.js';
import {
  W837_MANY_ROWS, W837_WINDOW_DAYS, seedTokenAccountingLiveFixture,
} from './w837-token-accounting-ui-real-fixture.js';

const RUN_LIVE = process.env.SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_EVIDENCE || '';
const NEGATIVE_EVIDENCE_RAW = process.env.SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E_NEGATIVE_EVIDENCE || '';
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
  ? 'opt-in live W837 real-route token accounting UI E2E: set SHALL_W837_TOKEN_ACCOUNTING_UI_REAL_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w837tok.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w837-token-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W837 Token Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w837-token-live-owner',
  email: 'w837-token-live-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
  picture: 'https://example.invalid/w837-owner.png',
});
const OWNER_EMAIL_ENV = 'w837-token-live-owner@shall.test';
const NON_OWNER_USER_ID = 'u_w837_nonowner';
const NON_OWNER_NAME = 'W837 Non Owner';

const API_SCHEMA = 'shall.tokenAccounting.api.v1';
const DAY_MS = 86_400_000;
const METRIC_FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'reasoningTokens'];
const OPTIONAL_FIELDS = new Set(['cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens', 'expandedTotalTokens']);

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');
const fmtInt = (value) => Math.trunc(Number(value)).toLocaleString('en-US');
const intOf = (text) => Number(String(text).replace(/[,\s]/g, '').trim());

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitFor(predicate, label, tries = 200) {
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
      verifiedAt: new Date().toISOString(), method: 'w837-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject: OWNER_USER.sub,
    idempotencyKey: `w837-live-link-${OWNER_USER.sub}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w837-live-verified-identity' },
  });
}

/**
 * Real createApp stack: temp file SQLite + temp dataDir + dynamic loopback
 * port + loopback test IdP (auth configured) + seeded synthetic token rows.
 * Every token-accounting request is observed at the server fetch boundary and
 * is NEVER served by Playwright.
 */
async function withLiveStack({ now, label, tokenAccounting404 = false }, run) {
  const savedEnv = snapshotShallEnv();
  const tempBase = mkdtempSync(join(tmpdir(), `shall-w837-${label}-`));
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
    runtime = createApp({
      dbPath: join(dataDir, 'w837-live.db'),
      dataDir,
      autoStartScheduler: false,
      authTestIdp: idp,
      v7Now: () => now,
    });
    const seed = seedTokenAccountingLiveFixture(runtime, { now });

    const baseFetch = runtime.app.fetch.bind(runtime.app);
    const observedFetch = async (request, env, ctx) => {
      const url = new URL(request.url);
      if (url.pathname !== TOKEN_ACCOUNTING_ROUTE_PATH) return baseFetch(request, env, ctx);
      const probe = request.headers.get('x-w837-probe') === '1';
      const common = {
        at: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search,
        sameOrigin: url.origin === base,
        hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(request.headers.get('cookie') || ''),
        accept: request.headers.get('accept') || '',
        probe,
      };
      if (tokenAccounting404) {
        const body = JSON.stringify({ ok: false, error: 'not found (W837 negative control)', code: 'w837/negative-control-404' });
        serverHits.push({
          ...common, status: 404, cacheControl: 'no-store', contentType: 'application/json; charset=utf-8',
          bytes: Buffer.byteLength(body), bodySha256: sha256Hex(body), bodyIndex: null, envelopeOk: false,
          simulated: 'server-level 404 (W837 negative control only; the main evidence run has no wrapper)',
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

    return await run({ runtime, base, port, serverHits, bodyTexts, seed });
  } finally {
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
}

function createNonOwnerSession(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(NON_OWNER_USER_ID, owner.tenant_id, 'w837-nonowner@example.invalid', NON_OWNER_NAME, 'engineer', 'active');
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
      search: url.search, at: new Date().toISOString(),
      accept: request.headers().accept || '',
    });
  });
  page.on('response', (res) => {
    const url = new URL(res.url());
    if (url.pathname === TOKEN_ACCOUNTING_ROUTE_PATH) log.tokenResponses.push({ status: res.status(), path: url.pathname });
    if (res.status() >= 400) log.serverErrors.push(`${res.status()} ${res.url()}`);
  });
  page.on('console', (msg) => { if (msg.type() === 'error') log.consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => log.pageErrors.push(err.message));
  page.on('requestfailed', (req) => log.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
}

// DOM snapshot of the token-accounting card: numeric text, attributes, group
// rows and state flags only (no page source, no secrets).
const SNAPSHOT_FN = () => {
  const section = document.querySelector('#oe-ta-section');
  if (!section) return null;
  const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
  const q = (sel) => section.querySelector(sel);
  const qa = (sel) => [...section.querySelectorAll(sel)];
  const metrics = {};
  for (const el of qa('[data-oe-ta-metric]')) {
    metrics[`${el.getAttribute('data-oe-ta-provenance')}.${el.getAttribute('data-oe-ta-metric')}`] = {
      unavailable: el.getAttribute('data-oe-ta-unavailable'),
      value: txt(el.querySelector('[data-oe-ta-value]')),
      text: txt(el),
    };
  }
  const groups = {};
  for (const el of qa('[data-oe-ta-group-dim]')) {
    groups[el.getAttribute('data-oe-ta-group-dim')] = {
      heading: txt(el.querySelector('.section-heading')),
      rows: [...el.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => txt(td))),
    };
  }
  const err = q('[data-oe-ta-error="1"]');
  const refresh = q('#oe-ta-refresh');
  return {
    sectionPresent: true,
    sectionText: txt(section),
    viewPresent: Boolean(q('[data-oe-ta="view"]')),
    viewLang: q('[data-oe-ta="view"]')?.getAttribute('lang') ?? '',
    viewDir: q('[data-oe-ta="view"]')?.getAttribute('dir') ?? '',
    sectionLang: section.getAttribute('lang') ?? '',
    sectionDir: section.getAttribute('dir') ?? '',
    htmlLang: document.documentElement.lang,
    htmlDir: document.documentElement.dir,
    heading: txt(q('#oe-ta-title')),
    readOnly: txt(q('[data-oe-ta-readonly="1"]')),
    refresh: refresh ? { text: txt(refresh), type: refresh.getAttribute('type'), disabled: refresh.disabled } : null,
    ariaBusy: q('#oe-ta-body')?.getAttribute('aria-busy') ?? null,
    loadedAt: txt(q('[data-oe-ta-loaded-at="1"]')),
    window: {
      from: txt(q('[data-oe-ta-window-from="1"]')),
      to: txt(q('[data-oe-ta-window-to="1"]')),
      days: txt(q('[data-oe-ta-window-days="1"]')),
      generatedAt: txt(q('[data-oe-ta-generated-at="1"]')),
    },
    source: {
      table: txt(q('[data-oe-ta-source-table="1"]')),
      totalRows: txt(q('[data-oe-ta-total-rows="1"]')),
      usableRows: txt(q('[data-oe-ta-usable-rows="1"]')),
      invalidRows: txt(q('[data-oe-ta-invalid-rows="1"]')),
      totalRowsInWindow: txt(q('[data-oe-ta-total-rows-window="1"]')),
      includedRows: txt(q('[data-oe-ta-included-rows="1"]')),
      rowsOutsideWindow: txt(q('[data-oe-ta-rows-outside-window="1"]')),
      truncated: txt(q('[data-oe-ta-truncated-flag="1"]')),
      excluded: txt(q('[data-oe-ta-excluded="1"]')),
    },
    scope: {
      project: txt(q('[data-oe-ta-scope-project="1"]')),
      workspace: txt(q('[data-oe-ta-scope-workspace="1"]')),
    },
    recordsWithCounts: txt(q('[data-oe-ta-records-with-counts="1"]')),
    recordsWithoutTokenCounts: txt(q('[data-oe-ta-records-without-counts="1"]')),
    overlapRisk: txt(q('[data-oe-ta-overlap-risk="1"]')),
    provenance: Object.fromEntries(['measured', 'estimated', 'unavailable']
      .map((name) => [name, txt(q(`[data-oe-ta-provenance-count="${name}"]`))])),
    buckets: qa('[data-oe-ta-bucket]').map((el) => ({
      name: el.getAttribute('data-oe-ta-bucket'),
      empty: el.getAttribute('data-oe-ta-bucket-empty') === '1',
      text: txt(el),
    })),
    metrics,
    semantics: txt(q('[data-oe-ta-semantics="1"]')),
    totalNote: txt(q('[data-oe-ta-total-note="1"]')),
    tps: {
      status: q('[data-oe-ta-tps]')?.getAttribute('data-oe-ta-tps') ?? null,
      text: txt(q('[data-oe-ta-tps]')),
    },
    groups,
    limitationsCount: qa('[data-oe-ta-limitations-list="1"] li').length,
    notesCount: qa('[data-oe-ta-notes-list="1"] li').length,
    empty: Boolean(q('[data-oe-ta-empty="1"]')),
    emptyText: txt(q('[data-oe-ta-empty="1"]')),
    emptyWindow: Boolean(q('[data-oe-ta-empty-window="1"]')),
    noCounts: Boolean(q('[data-oe-ta-no-counts="1"]')),
    error: err ? {
      status: err.getAttribute('data-oe-ta-error-status') ?? null,
      code: err.getAttribute('data-oe-ta-error-code') ?? null,
      text: txt(err),
    } : null,
    blocked: q('[data-oe-ta-blocked]')?.getAttribute('data-oe-ta-blocked') ?? null,
    metricCount: qa('[data-oe-ta-metric]').length,
    bucketCount: qa('[data-oe-ta-bucket]').length,
    groupCount: qa('[data-oe-ta-group-dim]').length,
    viewTextHasNaN: /\bNaN\b/.test(txt(section)),
    viewTextHasUndefined: /\bundefined\b/.test(txt(section)),
  };
};

const SELECTION_FN = () => {
  const opts = [...document.querySelectorAll('#v3-project-select option')].map((o) => ({ value: o.value, text: (o.textContent || '').trim() }));
  const scope = document.querySelector('[data-oe-ta-scope-project="1"]');
  return {
    href: location.href,
    urlProjectId: new URL(location.href).searchParams.get('projectId'),
    urlView: new URL(location.href).searchParams.get('view'),
    selectValue: document.querySelector('#v3-project-select')?.value ?? null,
    selectOptions: opts,
    scopeProjectText: (scope?.textContent || '').trim(),
    viewHeading: (document.querySelector('#v3-view h2')?.textContent || '').trim(),
  };
};

function expectedMetricState(view, bucket, field) {
  const value = typeof bucket[field] === 'number' && Number.isFinite(bucket[field]) ? bucket[field] : null;
  const coverage = (bucket.fieldCoverage && bucket.fieldCoverage[field])
    || (view.fieldCoverage && view.fieldCoverage[field]) || null;
  if (value === null) return { available: false, value: null, coverage };
  if (coverage && (coverage.available === false || coverage.recordsWithValue === 0)) {
    return { available: false, value: null, coverage };
  }
  if (!coverage && value === 0 && OPTIONAL_FIELDS.has(field)) return { available: false, value: null, coverage };
  return { available: true, value, coverage };
}

function parseProvenanceCount(text, name) {
  const digits = String(text).replace(name, '').replace(/,/g, '').trim();
  return Number(digits);
}

function assertSnapshotMatchesView(snap, view, { locale = 'en' } = {}) {
  const ar = locale === 'ar';
  const unavailableText = ar ? 'غير متاح — غير مسجَّل' : 'Unavailable — not recorded';
  assert.ok(snap, 'token accounting section snapshot exists');
  assert.equal(snap.viewPresent, true, 'token accounting view rendered');
  assert.equal(snap.error, null, 'no section error');
  assert.equal(snap.blocked, null, 'not blocked');
  assert.equal(snap.heading, ar ? 'محاسبة الرموز' : 'Token accounting');
  assert.equal(snap.readOnly, ar ? 'للقراءة فقط' : 'Read-only');
  assert.equal(snap.refresh?.type, 'button');
  assert.equal(snap.refresh?.text, ar ? 'تحديث' : 'Refresh');
  assert.equal(snap.refresh?.disabled, false, 'Refresh is enabled on a loaded view');
  assert.equal(snap.ariaBusy, 'false');
  assert.equal(snap.viewTextHasNaN, false, 'no NaN in the rendered card');
  assert.equal(snap.viewTextHasUndefined, false, 'no "undefined" in the rendered card');
  assert.ok(snap.loadedAt.includes('on-demand reads only') || snap.loadedAt.includes('قراءات عند الطلب'), 'on-demand copy present');

  // window / source / scope vs the REAL backend response
  assert.equal(snap.window.days, String(view.window.windowDays));
  assert.equal(snap.window.from, view.window.from);
  assert.equal(snap.window.to, view.window.to);
  assert.equal(snap.window.generatedAt, view.generatedAt);
  assert.equal(snap.source.table, view.source.table);
  for (const key of ['totalRows', 'usableRows', 'invalidRows', 'totalRowsInWindow', 'includedRows', 'rowsOutsideWindow']) {
    assert.equal(intOf(snap.source[key]), view.source[key], `source.${key} matches response`);
  }
  assert.equal(snap.source.truncated, view.source.truncated ? (ar ? 'نعم' : 'yes') : (ar ? 'لا' : 'no'));
  for (const key of Object.keys(view.source.excluded)) {
    if (typeof view.source.excluded[key] === 'number') {
      assert.ok(snap.source.excluded.includes(`${key} ${view.source.excluded[key]}`), `excluded.${key} rendered`);
    }
  }
  assert.equal(snap.scope.project, view.scope.projectId, 'DOM project scope equals response scope');
  assert.equal(snap.scope.workspace, view.scope.workspaceId);
  assert.equal(intOf(snap.recordsWithCounts), view.recordsWithCounts);
  assert.equal(intOf(snap.recordsWithoutTokenCounts), view.recordsWithoutTokenCounts);
  assert.equal(intOf(snap.overlapRisk), view.totals.overlapRiskRecords);
  for (const name of ['measured', 'estimated', 'unavailable']) {
    assert.equal(parseProvenanceCount(snap.provenance[name], name), view.provenance[name], `provenance ${name} matches response`);
  }
  assert.equal(snap.semantics.includes(ar ? 'مُبلَّغ من المزوّد: لا' : 'provider-reported: no'), true, 'measured is not provider-reported');
  assert.equal(snap.semantics.includes(ar ? 'مسجَّل في التطبيق: نعم' : 'app-recorded: yes'), true);
  if (view.provenanceSemantics?.note) assert.ok(snap.semantics.includes(view.provenanceSemantics.note), 'semantics note rendered');

  // limitations / notes counts equal the response arrays
  assert.equal(snap.limitationsCount, view.limitations.length, 'all limitations rendered');
  assert.equal(snap.notesCount, view.notes.length, 'all notes rendered');
  if (!ar) {
    if (view.limitations[0]) assert.ok(snap.sectionText.includes(view.limitations[0]), 'first limitation text rendered');
    if (view.notes[0]) assert.ok(snap.sectionText.includes(view.notes[0]), 'first note text rendered');
  }

  const buckets = Object.fromEntries(snap.buckets.map((b) => [b.name, b]));

  // ── empty ledger: clear message, no metric grid, no bucket, no groups ──
  if (view.recordsWithCounts === 0 && view.source.includedRows === 0) {
    assert.equal(snap.empty, true, 'empty state rendered');
    assert.equal(snap.metricCount, 0, 'empty ledger renders NO metric grid');
    assert.equal(snap.bucketCount, 0, 'empty ledger renders NO provenance buckets');
    assert.equal(snap.groupCount, 0, 'empty ledger renders no group tables');
    assert.equal(snap.noCounts, false);
    if (view.source.totalRows > 0) {
      assert.equal(snap.emptyWindow, true, 'empty window over scanned rows is called out');
      const n = fmtInt(view.source.totalRows);
      assert.ok(snap.emptyText.includes(ar ? `0 ${ar ? 'من' : 'of'} ${n}` : `0 of ${n}`), 'empty window states 0 of N scanned rows');
    } else {
      assert.equal(snap.emptyWindow, false);
      assert.ok(snap.emptyText.includes(ar ? 'لا يوجد استخدام رموز للتزويد مسجَّل (0 صفوف)' : 'No provider token usage recorded (0 rows)'),
        `exact empty-ledger message rendered: ${snap.emptyText}`);
    }
    assert.equal(snap.viewPresent, true);
    assert.equal(snap.error, null);
    return;
  }

  // ── populated view ──────────────────────────────────────────────────────
  assert.equal(snap.empty, false, 'non-empty view does not claim the empty state');
  assert.equal(snap.emptyWindow, false);
  assert.equal(snap.noCounts, false);
  assert.ok(snap.buckets.length >= 3, 'provenance buckets rendered separately');
  for (const bname of ['measured', 'estimated', 'unavailable', 'combined']) {
    const bucket = view.totals[bname];
    const domBucket = buckets[bname];
    assert.ok(domBucket, `bucket ${bname} is rendered`);
    if (bucket.records === 0) {
      assert.equal(domBucket.empty, true, `empty ${bname} bucket is labelled empty`);
      continue;
    }
    if (bname === 'unavailable') {
      assert.equal(snap.metrics[`unavailable.inputTokens`], undefined, 'unavailable bucket has no fabricated metric grid');
      assert.ok(domBucket.text.includes(fmtInt(bucket.records)), 'unavailable bucket shows its record count');
      continue;
    }
    for (const field of METRIC_FIELDS) {
      const m = snap.metrics[`${bname}.${field}`];
      assert.ok(m, `${bname}.${field} metric rendered`);
      const expected = expectedMetricState(view, bucket, field);
      if (expected.available) {
        assert.notEqual(m.unavailable, '1', `${bname}.${field} should be available`);
        assert.equal(intOf(m.value), expected.value, `${bname}.${field} numeric value matches the backend JSON`);
        if (expected.coverage && expected.coverage.recordsWithValue > 0) {
          if (!ar) {
            assert.ok(m.text.includes(`recorded on ${expected.coverage.recordsWithValue} of ${bucket.records} records`),
              `${bname}.${field} coverage note matches the backend JSON`);
          }
        }
      } else {
        assert.equal(m.unavailable, '1', `${bname}.${field} must be marked unavailable, not zero`);
        assert.equal(m.value, '', `${bname}.${field} renders no numeric value`);
        assert.ok(m.text.includes(unavailableText), `${bname}.${field} says unavailable`);
      }
    }
  }
  if (!ar) {
    assert.ok(buckets.combined.text.includes('display only'), 'combined bucket is labelled display only');
    assert.ok(snap.totalNote.includes('Total tokens = reported input + reported output'), 'total note rendered');
  }

  // groups: only non-empty dimensions render; the 6-row bound is applied
  const expectedDims = Object.keys(view.groups).filter((key) => Array.isArray(view.groups[key]) && view.groups[key].length > 0);
  assert.deepEqual(Object.keys(snap.groups).sort(), expectedDims.sort(), 'rendered group dimensions match the response');
  for (const dim of expectedDims) {
    const all = view.groups[dim];
    const domDim = snap.groups[dim];
    const expectedRows = all.slice(0, 6);
    assert.equal(domDim.rows.length, expectedRows.length, `${dim} row count bounded to 6`);
    if (!ar) assert.ok(domDim.heading.includes(`showing ${expectedRows.length} of ${all.length}`), `${dim} heading says showing N of M`);
    expectedRows.forEach((g, i) => {
      const row = domDim.rows[i];
      assert.equal(row[0], g.key === null || g.key === undefined ? 'unknown' : String(g.key), `${dim}[${i}] key`);
      assert.equal(intOf(row[1]), g.records, `${dim}[${i}] records`);
      const expectTotal = (sub) => (sub.records === 0 ? '—' : (sub.totalTokens === null ? unavailableText : fmtInt(sub.totalTokens)));
      assert.equal(row[2], expectTotal(g.measured), `${dim}[${i}] measured total`);
      assert.equal(row[3], expectTotal(g.estimated), `${dim}[${i}] estimated total`);
      const without = g.combined ? g.combined.recordsWithoutTokenCounts : null;
      if (without !== null && without !== undefined) assert.equal(intOf(row[4]), without, `${dim}[${i}] without counts`);
    });
  }

  // tokens per successful task: insufficient_data is not zero
  assert.equal(snap.tps.status, view.tokensPerSuccessfulTask.status);
  if (view.tokensPerSuccessfulTask.status !== 'ok') {
    assert.ok(snap.tps.text.includes(ar ? 'بيانات غير كافية' : 'insufficient data'));
    for (const reason of view.tokensPerSuccessfulTask.insufficientReasons || []) {
      assert.ok(snap.tps.text.includes(reason), `tps reason ${reason} rendered`);
    }
  }
}

function summarizeSnapshot(snap) {
  return {
    viewPresent: snap.viewPresent,
    heading: snap.heading,
    readOnly: snap.readOnly,
    refresh: snap.refresh,
    window: snap.window,
    source: snap.source,
    scope: snap.scope,
    recordsWithCounts: snap.recordsWithCounts,
    recordsWithoutTokenCounts: snap.recordsWithoutTokenCounts,
    overlapRisk: snap.overlapRisk,
    provenance: snap.provenance,
    bucketNames: snap.buckets.map((b) => `${b.name}${b.empty ? ':empty' : ''}`),
    keyMetrics: {
      measuredInput: snap.metrics['measured.inputTokens'] ?? null,
      measuredOutput: snap.metrics['measured.outputTokens'] ?? null,
      measuredTotal: snap.metrics['measured.totalTokens'] ?? null,
      estimatedInput: snap.metrics['estimated.inputTokens'] ?? null,
      estimatedTotal: snap.metrics['estimated.totalTokens'] ?? null,
      combinedInput: snap.metrics['combined.inputTokens'] ?? null,
      combinedOutput: snap.metrics['combined.outputTokens'] ?? null,
      combinedTotal: snap.metrics['combined.totalTokens'] ?? null,
      measuredCached: snap.metrics['measured.cachedInputTokens'] ?? null,
      measuredReasoning: snap.metrics['measured.reasoningTokens'] ?? null,
      combinedCached: snap.metrics['combined.cachedInputTokens'] ?? null,
      combinedReasoning: snap.metrics['combined.reasoningTokens'] ?? null,
    },
    groupDimensions: Object.fromEntries(Object.entries(snap.groups).map(([k, v]) => [k, v.rows.length])),
    groupSample: snap.groups.byProvider ?? null,
    tps: snap.tps,
    limitationsCount: snap.limitationsCount,
    notesCount: snap.notesCount,
    empty: snap.empty,
    emptyText: snap.emptyText,
    error: snap.error,
    blocked: snap.blocked,
    metricCount: snap.metricCount,
    bucketCount: snap.bucketCount,
    groupCount: snap.groupCount,
  };
}

function assertSeededPopulated(view, seed) {
  const e = seed.expected.populated;
  assert.equal(view.schema, API_SCHEMA);
  assert.equal(view.scope.projectId, seed.projects.populated.id);
  assert.equal(view.scope.workspaceId, seed.workspaceId);
  assert.equal(view.window.windowDays, W837_WINDOW_DAYS);
  assert.equal(view.window.to, new Date(seed.now).toISOString());
  assert.equal(view.window.from, new Date(seed.now - W837_WINDOW_DAYS * DAY_MS).toISOString());
  assert.equal(view.generatedAt, new Date(seed.now).toISOString());
  assert.equal(view.source.table, 'resource_usage');
  for (const key of ['totalRows', 'usableRows', 'invalidRows', 'totalRowsInWindow', 'includedRows', 'rowsOutsideWindow']) {
    assert.equal(view.source[key], e[key], `source.${key} equals the seeded value`);
  }
  assert.equal(view.source.truncated, false);
  assert.deepEqual(view.source.excluded, { beforeFrom: 2, afterTo: 0, afterCutoff: 0, undated: 0 });
  assert.equal(view.recordsWithCounts, e.recordsWithCounts);
  assert.equal(view.recordsWithoutTokenCounts, e.recordsWithoutTokenCounts);
  assert.deepEqual(view.provenance, e.provenance);
  assert.equal(view.provenanceSemantics.providerReported, false);
  assert.equal(view.provenanceSemantics.appRecorded, true);
  assert.equal(view.totals.records, 9);
  assert.equal(view.totals.measured.records, e.measured.records);
  assert.equal(view.totals.measured.inputTokens, e.measured.inputTokens);
  assert.equal(view.totals.measured.outputTokens, e.measured.outputTokens);
  assert.equal(view.totals.measured.totalTokens, e.measured.totalTokens);
  assert.equal(view.totals.measured.cachedInputTokens, null);
  assert.equal(view.totals.measured.reasoningTokens, null);
  assert.equal(view.totals.estimated.records, e.estimated.records);
  assert.equal(view.totals.estimated.inputTokens, e.estimated.inputTokens);
  assert.equal(view.totals.estimated.outputTokens, e.estimated.outputTokens);
  assert.equal(view.totals.estimated.totalTokens, e.estimated.totalTokens);
  assert.equal(view.totals.unavailable.records, 3);
  assert.equal(view.totals.unavailable.inputTokens, null);
  assert.equal(view.totals.unavailable.totalTokens, null);
  assert.equal(view.totals.combined.records, e.combined.records);
  assert.equal(view.totals.combined.inputTokens, e.combined.inputTokens);
  assert.equal(view.totals.combined.outputTokens, e.combined.outputTokens);
  assert.equal(view.totals.combined.totalTokens, e.combined.totalTokens);
  assert.equal(view.totals.combined.recordsWithoutTokenCounts, e.combined.recordsWithoutTokenCounts);
  assert.equal(view.totals.combined.cachedInputTokens, null);
  assert.equal(view.fieldCoverage.inputTokens.recordsWithValue, 6);
  assert.equal(view.fieldCoverage.inputTokens.recordsWithoutValue, 3);
  assert.equal(view.fieldCoverage.inputTokens.available, true);
  assert.equal(view.fieldCoverage.cachedInputTokens.recordsWithValue, 0);
  assert.equal(view.fieldCoverage.cachedInputTokens.available, false);
  assert.equal(view.fieldCoverage.reasoningTokens.recordsWithValue, 0);
  assert.equal(view.fieldCoverage.reasoningTokens.available, false);
  const providers = Object.fromEntries(view.groups.byProvider.map((b) => [b.key, b.records]));
  assert.deepEqual(providers, { anthropic: 2, ollama: 2, openai: 3, unattributed: 2 });
  assert.equal(view.groups.byPeriod.length, 6);
  assert.deepEqual(view.groups.byPeriod.map((b) => b.records), [1, 1, 2, 2, 1, 2]);
  assert.equal(view.groups.byPeriod.reduce((sum, b) => sum + b.records, 0), 9);
  assert.equal(view.groups.byDevice.length, 1);
  assert.equal(view.groups.byDevice[0].key, 'unknown');
  assert.equal(view.groups.byDevice[0].records, 9);
  assert.equal(view.groups.byOverhead.length, 1);
  assert.equal(view.groups.byOverhead[0].key, 'unknown');
  assert.equal(view.tokensPerSuccessfulTask.status, 'insufficient_data');
  assert.equal(view.tokensPerSuccessfulTask.value, null);
  assert.ok(view.limitations.length > 0, 'real limitations present');
  assert.ok(view.notes.some((line) => /6 of 9 included records carry recorded token counts/.test(line)), 'seeded count note present');
}

function assertSeededEmpty(view, seed) {
  assert.equal(view.schema, API_SCHEMA);
  assert.equal(view.scope.projectId, seed.projects.empty.id);
  assert.equal(view.recordsWithCounts, 0);
  assert.equal(view.recordsWithoutTokenCounts, 0);
  assert.equal(view.totals.records, 0);
  assert.equal(view.source.totalRows, 0);
  assert.equal(view.source.totalRowsInWindow, 0);
  assert.equal(view.source.includedRows, 0);
  assert.equal(view.source.truncated, false);
  assert.ok(view.notes.some((line) => /No provider token usage recorded/.test(line)), 'empty ledger note present');
  assert.equal(view.groups.byProvider.length, 0);
}

function assertSeededMany(view, seed) {
  const e = seed.expected.many;
  assert.equal(view.schema, API_SCHEMA);
  assert.equal(view.scope.projectId, seed.projects.many.id);
  for (const key of ['totalRows', 'usableRows', 'invalidRows', 'totalRowsInWindow', 'includedRows', 'rowsOutsideWindow']) {
    assert.equal(view.source[key], e[key], `many source.${key}`);
  }
  assert.equal(view.source.truncated, false);
  assert.equal(view.recordsWithCounts, W837_MANY_ROWS);
  assert.equal(view.recordsWithoutTokenCounts, 0);
  assert.deepEqual(view.provenance, e.provenance);
  assert.equal(view.totals.measured.records, W837_MANY_ROWS);
  assert.equal(view.totals.measured.inputTokens, 1200);
  assert.equal(view.totals.measured.outputTokens, 2400);
  assert.equal(view.totals.measured.totalTokens, 3600);
  assert.equal(view.totals.combined.totalTokens, 3600);
  assert.equal(view.totals.estimated.records, 0);
  assert.equal(view.totals.unavailable.records, 0);
  const providers = Object.fromEntries(view.groups.byProvider.map((b) => [b.key, b.records]));
  assert.deepEqual(providers, { anthropic: 600, openai: 600 });
  assert.equal(view.groups.byPeriod.length, 1);
  assert.equal(view.groups.byPeriod[0].records, W837_MANY_ROWS);
  assert.ok(view.notes.some((line) => /1200 of 1200 included records carry recorded token counts/.test(line)));
}

// ───────────────────────────────────────────────────────────────────────────
// 1. Main evidence: real route, real Chromium, signed-in owner (loopback IdP),
//    project picker, Refresh click/Enter, AR/RTL, mobile, auth negatives.
// ───────────────────────────────────────────────────────────────────────────

test('W837 live real-route: signed-in owner opens Outcome Economics and the REAL w833 token-accounting route feeds the card; picker selection, Refresh/Enter, AR/RTL, mobile, auth gates', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const now = Date.now();
  const evidence = {
    kind: 'w837-token-accounting-ui-real-live-smoke',
    startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W837_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W837_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'local-only; temp file SQLite + fresh temp dataDir + dynamic loopback port; REAL w833 token-accounting route in createApp runtime; loopback test IdP signed-in owner; synthetic resource_usage rows seeded through OutcomeEconomicsService.recordUsage; real Chromium; no production data',
    route: TOKEN_ACCOUNTING_ROUTE_PATH,
    routeServedBy: 'real createApp runtime route (app.js registerTokenAccountingRoute -> tokenAccountingApi.js); NO Playwright route fulfilment — page.route is never called',
    playwrightRouteHandlersInstalledForTokenAccounting: 0,
    runtime: { db: 'temp file SQLite (w837-live.db)', dataDir: 'fresh temp dir', port: null, schedulerStarted: false, auth: 'configured: loopback test IdP, signed-in instance owner' },
    seed: null,
    requests: { pageTokenAccounting: [], serverHits: [] },
    responseDigests: [],
    contract: null,
    checks: {}, screenshots: [], screenshotDigests: {},
    authGate: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 and mobile 390×844 viewport emulation only; no physical device or screen-reader pass is claimed.',
      'Temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port; projects and resource_usage rows are synthetic and seeded via the app-owned OutcomeEconomicsService.recordUsage. No production data, provider API, invoice, DSH session log, external network, credential or spend.',
      'Read-only only: the signed-in observation window contains GET/HEAD/OPTIONS only; zero mutation requests. The token-accounting contract is GET-only.',
      'Auth mode is auth-configured signed-in instance owner via the loopback test IdP. The legacy local-owner (auth unconfigured) UI flow is covered by W834 existing opt-in live smoke (synthetic route) and the W834 VM flow tests; not re-run here.',
      'No full L4, no pin/R01 edits, no product code edits; the negative control is a separate runtime with a server-level 404 simulation and is not part of this main evidence.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  const capturedEnvelopes = {};
  try {
    await withLiveStack({ now, label: 'real-live', tokenAccounting404: false }, async ({ runtime, base, port, serverHits, bodyTexts, seed }) => {
      evidence.runtime.port = port;
      evidence.seed = {
        workspaceId: seed.workspaceId,
        now: new Date(now).toISOString(),
        windowDays: seed.windowDays,
        projects: seed.projects,
        expected: seed.expected,
        seededThrough: 'runtime.outcomeEconomics.recordUsage(...) — app-owned OutcomeEconomicsService validation/insert path',
      };
      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();

      const log = { requests: [], tokenResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);

      const scrollSectionTop = async () => {
        // #v3-view is the inner scroll container; bring the token card to the
        // top of the viewport so the screenshot shows its real content.
        await page.evaluate(() => {
          const view = document.querySelector('#v3-view');
          const target = document.querySelector('#oe-ta-section');
          if (view && target) {
            view.style.scrollBehavior = 'auto';
            view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
            view.style.scrollBehavior = '';
          }
          window.scrollTo(0, 0);
        });
        await sleep(150);
      };
      const shot = async (name) => {
        if (!screenshotDir) return;
        mkdirSync(screenshotDir, { recursive: true });
        await scrollSectionTop();
        const path = join(screenshotDir, name);
        await page.screenshot({ path, fullPage: true });
        evidence.screenshots.push(name);
        evidence.screenshotDigests[name] = sha256Hex(readFileSync(path));
      };
      // A second viewport capture further down the same card (the inner
      // #v3-view scroll container clips an element screenshot, so evidence is
      // collected as scrolled viewport captures instead of a stitched image).
      const shotMore = async (name, extra) => {
        if (!screenshotDir) return;
        mkdirSync(screenshotDir, { recursive: true });
        await scrollSectionTop();
        await page.evaluate((dy) => {
          const view = document.querySelector('#v3-view');
          if (view) view.scrollTop += dy;
        }, extra);
        await sleep(150);
        const path = join(screenshotDir, name);
        await page.screenshot({ path, fullPage: true });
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

      // Observation window begins once signed in: everything from here must be GET.
      const observationStart = log.requests.length;
      const uiHits = () => serverHits.filter((h) => !h.probe);
      const tokenPageRequests = () => log.requests.filter((r) => r.path === TOKEN_ACCOUNTING_ROUTE_PATH);
      const outcomeNonTokenRequests = () => log.requests.filter((r) => r.path.startsWith('/api/v1/outcome-economics/') && r.path !== TOKEN_ACCOUNTING_ROUTE_PATH);

      const pop = seed.projects.populated.id;
      const emptyId = seed.projects.empty.id;
      const manyId = seed.projects.many.id;
      await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(seed.workspaceId)}&experience=chat&view=outcomes&projectId=${encodeURIComponent(pop)}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#oe-ta-section', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('#oe-ta-body [data-oe-ta="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 1, 'first real token accounting GET');
      await page.waitForFunction(() => document.querySelector('#oe-ta-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1200);

      assert.equal(uiHits().length, 1, 'exactly one token-accounting GET on Outcome Economics open');
      assert.equal(tokenPageRequests().length, 1, 'exactly one page request to the token-accounting path on open');
      const firstHit = uiHits()[0];
      assert.equal(firstHit.status, 200, 'real route answered 200 (no silent 404/403)');
      assert.equal(firstHit.method, 'GET');
      assert.equal(firstHit.sameOrigin, true);
      assert.equal(firstHit.hasSessionCookie, true, 'real route saw the owner session cookie');
      assert.equal(firstHit.cacheControl, 'no-store');
      assert.ok(String(firstHit.contentType).includes('application/json'));
      assert.equal(firstHit.envelopeOk, true);
      assert.deepEqual(new URLSearchParams(firstHit.query).get('projectId'), pop, 'route was asked for the selected project');
      assert.equal(new URLSearchParams(firstHit.query).get('windowDays'), null, 'UI sends only projectId (windowDays is the server default)');
      const envelopeText = bodyTexts[firstHit.bodyIndex];
      const envelope = JSON.parse(envelopeText);
      capturedEnvelopes.populated = envelope;
      assert.equal(envelope.ok, true);
      assert.equal(envelope.schema, API_SCHEMA);
      const view = envelope.view;
      assert.equal(view.schema, API_SCHEMA);
      assertSeededPopulated(view, seed);
      evidence.contract = {
        schema: envelope.schema,
        envelopeKeys: Object.keys(envelope).sort(),
        viewKeys: Object.keys(view).sort(),
        windowKeys: Object.keys(view.window).sort(),
        sourceKeys: Object.keys(view.source).sort(),
        totalsKeys: Object.keys(view.totals).sort(),
        bucketKeys: Object.keys(view.totals.measured).sort(),
        groupKeys: Object.keys(view.groups).sort(),
        fieldCoverageKeys: Object.keys(view.fieldCoverage).sort(),
        tokensPerSuccessfulTaskStatus: view.tokensPerSuccessfulTask.status,
      };
      evidence.checks.noPolling = {
        idleWindowMs: 1200, requestsAfterIdleWindow: uiHits().length,
        note: 'no polling timer: no further token-accounting GET before any explicit Refresh/Enter',
      };

      const selection = await page.evaluate(SELECTION_FN);
      assert.equal(selection.urlProjectId, pop, 'URL project selection is the populated project');
      assert.equal(selection.selectValue, pop, 'Outcome Economics project picker shows the populated project');
      assert.equal(selection.viewHeading, 'Outcome Economics');
      assert.ok(selection.selectOptions.some((o) => o.value === pop), 'populated project is in the real picker');
      assert.ok(selection.selectOptions.some((o) => o.value === emptyId), 'empty project is in the real picker');
      assert.ok(selection.selectOptions.some((o) => o.value === manyId), 'many project is in the real picker');
      const initialSnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesView(initialSnap, view, { locale: 'en' });
      assert.equal(initialSnap.scope.project, pop, 'card scope == picker == URL == request projectId');
      assert.equal(initialSnap.empty, false);
      evidence.checks.initialPopulated = {
        ...summarizeSnapshot(initialSnap),
        selection,
        routeQuery: firstHit.query,
        bodySha256: firstHit.bodySha256,
        bytes: firstHit.bytes,
      };
      evidence.responseDigests.push({ via: 'page GET #1 (Outcome Economics open)', projectId: pop, status: firstHit.status, bytes: firstHit.bytes, sha256: firstHit.bodySha256 });
      // The two native <details> are closed by default; open them to prove
      // the group tables and limitations/notes are really rendered and interactive.
      await page.locator('details[data-oe-ta-groups="1"] > summary').click();
      await page.locator('details[data-oe-ta-limitations="1"] > summary').click();
      const detailsOpen = await page.evaluate(() => {
        const g = document.querySelector('details[data-oe-ta-groups="1"]');
        const l = document.querySelector('details[data-oe-ta-limitations="1"]');
        return {
          groupsOpen: g?.open === true,
          groupDims: g ? g.querySelectorAll('[data-oe-ta-group-dim]').length : 0,
          groupRows: g ? g.querySelectorAll('tbody tr').length : 0,
          limitationsOpen: l?.open === true,
          limitationItems: l ? l.querySelectorAll('[data-oe-ta-limitations-list="1"] li').length : 0,
          noteItems: l ? l.querySelectorAll('[data-oe-ta-notes-list="1"] li').length : 0,
        };
      });
      assert.equal(detailsOpen.groupsOpen, true, 'Groups details opens on click');
      assert.equal(detailsOpen.groupDims, Object.keys(initialSnap.groups).length, 'every non-empty group dimension is rendered');
      assert.equal(detailsOpen.groupRows, Object.values(initialSnap.groups).reduce((n, g) => n + g.rows.length, 0));
      assert.equal(detailsOpen.limitationsOpen, true, 'Limitations and notes details opens on click');
      assert.equal(detailsOpen.limitationItems, view.limitations.length, 'all limitation lines are real list items');
      assert.equal(detailsOpen.noteItems, view.notes.length, 'all note lines are real list items');
      assert.equal(uiHits().length, 1, 'opening native details issues no request');
      evidence.checks.groupsAndLimitationsOpen = detailsOpen;
      await shot('desktop-1440-token-accounting-real-en.png');
      await shotMore('desktop-1440-token-accounting-real-en-scroll2.png', 560);

      // Refresh button click → exactly one additional real GET.
      let before = uiHits().length;
      const otherBefore = outcomeNonTokenRequests().length;
      await page.locator('#oe-ta-refresh').click();
      await waitFor(() => uiHits().length >= before + 1, 'Refresh click request');
      await page.waitForFunction(() => document.querySelector('#oe-ta-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(400);
      assert.equal(uiHits().length, before + 1, 'Refresh click sends exactly one additional token-accounting GET');
      assert.equal(outcomeNonTokenRequests().length, otherBefore, 'Refresh does not reload analytics/outcomes/usage');
      const afterClickSnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesView(afterClickSnap, view, { locale: 'en' });
      evidence.checks.afterRefreshClick = { requests: uiHits().length, viewPresent: afterClickSnap.viewPresent, refresh: afterClickSnap.refresh };

      // Keyboard Enter on the focused Refresh → exactly one more real GET.
      before = uiHits().length;
      await page.locator('#oe-ta-refresh').focus();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'oe-ta-refresh', 'Refresh is focusable');
      await page.keyboard.press('Enter');
      await waitFor(() => uiHits().length >= before + 1, 'keyboard Enter refresh request');
      await page.waitForFunction(() => document.querySelector('#oe-ta-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(400);
      assert.equal(uiHits().length, before + 1, 'keyboard Enter sends exactly one additional token-accounting GET');
      assert.equal(outcomeNonTokenRequests().length, otherBefore, 'Enter Refresh does not reload analytics/outcomes/usage');
      const afterEnterSnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesView(afterEnterSnap, view, { locale: 'en' });
      evidence.checks.afterEnter = { requests: uiHits().length, viewPresent: afterEnterSnap.viewPresent };

      // No polling after the explicit reads.
      await sleep(1000);
      assert.equal(uiHits().length, 3, 'no polling: requests stay at 3 after the two explicit refreshes');
      evidence.checks.noPolling.afterExplicitReads = uiHits().length;
      evidence.checks.requests = { initial: 1, afterRefreshClick: 2, afterEnter: 3 };

      // All populated-read responses are the same deterministic GET body.
      for (const hit of uiHits()) {
        assert.equal(hit.status, 200);
        assert.equal(hit.method, 'GET');
        assert.equal(hit.sameOrigin, true);
        assert.equal(hit.hasSessionCookie, true);
        assert.equal(hit.cacheControl, 'no-store');
      }
      assert.equal(new Set(uiHits().map((h) => h.bodySha256)).size, 1, 'all three populated UI responses have the same digest (deterministic read, no mutation)');
      for (const hit of uiHits().slice(1)) {
        evidence.responseDigests.push({ via: `page GET #${uiHits().indexOf(hit) + 1} (Refresh)`, projectId: pop, status: hit.status, bytes: hit.bytes, sha256: hit.bodySha256 });
      }
      assert.equal(tokenPageRequests().every((r) => r.method === 'GET' && r.sameOrigin && r.accept.includes('application/json')), true);
      assert.equal(tokenPageRequests().every((r) => new URLSearchParams(r.search).get('projectId') === pop), true);

      // Direct backend probe (outside the page) with the owner cookie: same
      // real route + same response digest as the browser-observed body.
      const cookies = await context.cookies(base);
      const ownerCookie = cookies.find((c) => c.name === 'shall_web_session');
      assert.ok(ownerCookie, 'owner session cookie present after browser sign-in');
      const ownerProbeRes = await fetch(`${base}${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${encodeURIComponent(pop)}`, {
        headers: { cookie: `shall_web_session=${ownerCookie.value}`, accept: 'application/json', 'x-w837-probe': '1' },
      });
      const ownerProbeText = await ownerProbeRes.text();
      assert.equal(ownerProbeRes.status, 200);
      assert.equal(sha256Hex(ownerProbeText), firstHit.bodySha256, 'direct owner probe returns the same real view');
      assert.deepEqual(JSON.parse(ownerProbeText).view, view);
      evidence.backendProbe = { ownerStatus: ownerProbeRes.status, bodySha256: sha256Hex(ownerProbeText), sameAsUiResponse: true };
      await sleep(100);

      // ── project picker: switch to the empty synthetic project ────────────
      before = uiHits().length;
      const otherBeforeEmpty = outcomeNonTokenRequests().length;
      await page.selectOption('#v3-project-select', emptyId);
      await page.waitForFunction((id) => new URL(location.href).searchParams.get('projectId') === id, emptyId, { timeout: 15000 });
      await waitFor(() => uiHits().length >= before + 1, 'empty project token accounting GET');
      await page.waitForFunction(() => {
        const b = document.querySelector('#oe-ta-body');
        return b && b.getAttribute('aria-busy') === 'false' && Boolean(b.querySelector('[data-oe-ta-empty="1"]'));
      }, null, { timeout: 20000 });
      await sleep(300);
      assert.equal(uiHits().length, before + 1, 'project switch sends exactly one additional token-accounting GET');
      assert.ok(outcomeNonTokenRequests().length >= otherBeforeEmpty + 1, 'project switch reloads the Outcome Economics analytics for the newly selected project');
      const emptyHit = uiHits().at(-1);
      assert.equal(emptyHit.status, 200);
      assert.equal(emptyHit.method, 'GET');
      assert.equal(emptyHit.cacheControl, 'no-store');
      assert.equal(new URLSearchParams(emptyHit.query).get('projectId'), emptyId, 'empty project request uses the selected projectId');
      const emptyEnvelope = JSON.parse(bodyTexts[emptyHit.bodyIndex]);
      capturedEnvelopes.empty = emptyEnvelope;
      assertSeededEmpty(emptyEnvelope.view, seed);
      const emptySnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesView(emptySnap, emptyEnvelope.view, { locale: 'en' });
      assert.equal(emptySnap.scope.project, emptyId);
      assert.equal(emptySnap.empty, true);
      assert.equal(emptySnap.metricCount, 0, 'empty state has no metric grid');
      assert.equal(emptySnap.bucketCount, 0, 'empty state has no provenance buckets');
      assert.equal(emptySnap.groupCount, 0, 'empty state has no group tables');
      const emptySelection = await page.evaluate(SELECTION_FN);
      assert.equal(emptySelection.urlProjectId, emptyId);
      assert.equal(emptySelection.selectValue, emptyId);
      assert.equal(emptySelection.scopeProjectText, emptyId);
      assert.equal(emptySelection.viewHeading, 'Outcome Economics');
      evidence.checks.emptyProject = {
        ...summarizeSnapshot(emptySnap),
        selection: emptySelection,
        routeQuery: emptyHit.query,
        bodySha256: emptyHit.bodySha256,
        bytes: emptyHit.bytes,
      };
      evidence.responseDigests.push({ via: 'page GET #4 (project picker -> empty)', projectId: emptyId, status: emptyHit.status, bytes: emptyHit.bytes, sha256: emptyHit.bodySha256 });
      await shot('desktop-1440-token-accounting-real-empty-en.png');

      // ── project picker: switch to the 1200-row bounded project ───────────
      before = uiHits().length;
      await page.selectOption('#v3-project-select', manyId);
      await page.waitForFunction((id) => new URL(location.href).searchParams.get('projectId') === id, manyId, { timeout: 15000 });
      await waitFor(() => uiHits().length >= before + 1, 'many project token accounting GET');
      await page.waitForFunction(() => {
        const b = document.querySelector('#oe-ta-body');
        const inc = b?.querySelector('[data-oe-ta-included-rows="1"]');
        return b && b.getAttribute('aria-busy') === 'false' && Boolean(b.querySelector('[data-oe-ta="view"]'))
          && Number((inc?.textContent || '').replace(/,/g, '')) === 1200;
      }, null, { timeout: 20000 });
      await sleep(300);
      assert.equal(uiHits().length, before + 1);
      const manyHit = uiHits().at(-1);
      assert.equal(manyHit.status, 200);
      assert.equal(new URLSearchParams(manyHit.query).get('projectId'), manyId);
      const manyEnvelope = JSON.parse(bodyTexts[manyHit.bodyIndex]);
      capturedEnvelopes.many = manyEnvelope;
      assertSeededMany(manyEnvelope.view, seed);
      const manySnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesView(manySnap, manyEnvelope.view, { locale: 'en' });
      assert.equal(intOf(manySnap.source.includedRows), 1200, 'UI shows all 1,200 included rows (no LIMIT-1000 truncation)');
      assert.equal(intOf(manySnap.recordsWithCounts), 1200);
      assert.equal(manySnap.source.truncated, 'no');
      assert.equal(intOf(manySnap.source.totalRows), 1200);
      assert.equal(manySnap.scope.project, manyId);
      assert.equal(manySnap.groups.byProvider.rows.find((r) => r[0] === 'openai')?.[1], '600');
      assert.equal(manySnap.groups.byProvider.rows.find((r) => r[0] === 'anthropic')?.[1], '600');
      const manySelection = await page.evaluate(SELECTION_FN);
      assert.equal(manySelection.urlProjectId, manyId);
      assert.equal(manySelection.selectValue, manyId);
      assert.equal(manySelection.scopeProjectText, manyId);
      evidence.checks.manyProject = {
        ...summarizeSnapshot(manySnap),
        selection: manySelection,
        routeQuery: manyHit.query,
        bodySha256: manyHit.bodySha256,
        bytes: manyHit.bytes,
      };
      evidence.responseDigests.push({ via: 'page GET #5 (project picker -> 1200-row project)', projectId: manyId, status: manyHit.status, bytes: manyHit.bytes, sha256: manyHit.bodySha256 });
      await shot('desktop-1440-token-accounting-real-1200-en.png');

      // ── back to the populated project, then Arabic via the real locale ───
      before = uiHits().length;
      await page.selectOption('#v3-project-select', pop);
      await page.waitForFunction((id) => new URL(location.href).searchParams.get('projectId') === id, pop, { timeout: 15000 });
      await waitFor(() => uiHits().length >= before + 1, 'populated project re-select token accounting GET');
      await page.waitForFunction(() => {
        const b = document.querySelector('#oe-ta-body');
        const inc = b?.querySelector('[data-oe-ta-included-rows="1"]');
        return b && b.getAttribute('aria-busy') === 'false' && Boolean(b.querySelector('[data-oe-ta="view"]'))
          && (inc?.textContent || '').trim() === '9';
      }, null, { timeout: 20000 });
      await sleep(200);
      const reselectSnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesView(reselectSnap, view, { locale: 'en' });
      evidence.responseDigests.push({ via: 'page GET #6 (project picker -> populated again)', projectId: pop, status: uiHits().at(-1).status, bytes: uiHits().at(-1).bytes, sha256: uiHits().at(-1).bodySha256 });
      assert.equal(uiHits().at(-1).bodySha256, firstHit.bodySha256, 'populated response digest is deterministic after switching back');

      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
      before = uiHits().length;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#oe-ta-section', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('#oe-ta-body [data-oe-ta="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= before + 1, 'Arabic reload token accounting GET');
      await page.waitForFunction(() => document.documentElement.dir === 'rtl', null, { timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('#oe-ta-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(300);
      assert.equal(uiHits().length, before + 1, 'Arabic reload sends exactly one token-accounting GET');
      const arHit = uiHits().at(-1);
      assert.equal(arHit.status, 200);
      assert.equal(new URLSearchParams(arHit.query).get('projectId'), pop, 'Arabic reload keeps the same selected projectId');
      assert.equal(arHit.bodySha256, firstHit.bodySha256, 'same-populated response digest across locale reload');
      const arabicSnap = await page.evaluate(SNAPSHOT_FN);
      assert.equal(arabicSnap.htmlDir, 'rtl', 'document is RTL in Arabic locale');
      assert.equal(arabicSnap.htmlLang, 'ar');
      assert.equal(arabicSnap.sectionLang, 'ar');
      assert.equal(arabicSnap.sectionDir, 'rtl');
      assert.equal(arabicSnap.viewLang, 'ar');
      assert.equal(arabicSnap.viewDir, 'rtl');
      assertSnapshotMatchesView(arabicSnap, view, { locale: 'ar' });
      assert.ok(arabicSnap.sectionText.includes('رموز الإدخال'));
      assert.ok(arabicSnap.sectionText.includes('رموز الإخراج'));
      assert.ok(arabicSnap.sectionText.includes('إجمالي الرموز'));
      assert.ok(arabicSnap.metrics['measured.cachedInputTokens'].text.includes('غير متاح — غير مسجَّل'));
      const arabicSelection = await page.evaluate(SELECTION_FN);
      assert.equal(arabicSelection.urlProjectId, pop);
      assert.equal(arabicSelection.selectValue, pop);
      assert.equal(arabicSelection.scopeProjectText, pop);
      evidence.checks.arabic = { ...summarizeSnapshot(arabicSnap), selection: arabicSelection, routeQuery: arHit.query, bodySha256: arHit.bodySha256 };
      evidence.responseDigests.push({ via: 'page GET #7 (Arabic locale reload)', projectId: pop, status: arHit.status, bytes: arHit.bytes, sha256: arHit.bodySha256 });
      await shot('desktop-1440-token-accounting-real-rtl-ar.png');
      await shotMore('desktop-1440-token-accounting-real-rtl-ar-scroll2.png', 560);

      // ── mobile 390×844: no horizontal overflow, Refresh reachable ────────
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(400);
      const mobile = await page.evaluate(() => {
        const section = document.querySelector('#oe-ta-section');
        const view = document.querySelector('#v3-view');
        const button = document.querySelector('#oe-ta-refresh');
        const b = section.getBoundingClientRect();
        return {
          width: window.innerWidth,
          docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          viewScroll: view ? view.scrollWidth - view.clientWidth : null,
          sectionScroll: section.scrollWidth - section.clientWidth,
          left: b.left, right: b.right,
          buttonVisible: Boolean(button) && button.getBoundingClientRect().width > 0,
          buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
          tableWrapOverflow: [...section.querySelectorAll('.oe-ta-table-wrap')].map((el) => el.scrollWidth - el.clientWidth),
        };
      });
      assert.equal(mobile.width, 390);
      assert.ok(mobile.docScroll <= 1, `document has no horizontal overflow at 390 (${mobile.docScroll})`);
      assert.ok(mobile.viewScroll === null || mobile.viewScroll <= 1, `#v3-view has no horizontal overflow at 390 (${mobile.viewScroll})`);
      assert.ok(mobile.sectionScroll <= 1, `token accounting section has no horizontal overflow at 390 (${mobile.sectionScroll})`);
      assert.ok(mobile.right <= mobile.width + 1, 'section stays inside the 390px viewport');
      assert.equal(mobile.buttonVisible, true, 'Refresh stays visible on mobile');
      assert.ok(mobile.buttonHeight >= 36, `Refresh keeps a usable touch target on mobile (${mobile.buttonHeight}px)`);
      evidence.checks.mobile = mobile;
      await shot('mobile-390-token-accounting-real-rtl-ar.png');
      await shotMore('mobile-390-token-accounting-real-rtl-ar-scroll2.png', 700);

      // ── mutation/request audit over the signed-in observation window ─────
      const observed = log.requests.slice(observationStart);
      const nonGet = observed.filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method));
      assert.equal(nonGet.length, 0, `zero non-GET requests after sign-in: ${JSON.stringify(nonGet)}`);
      assert.equal(tokenPageRequests().every((r) => r.method === 'GET'), true, 'token accounting page requests are GET only');
      assert.equal(tokenPageRequests().length, uiHits().length, 'one server hit per page token-accounting GET (1:1)');
      assert.equal(uiHits().length, 7, 'expected 7 UI token-accounting GETs (initial, click, Enter, empty, many, re-select, Arabic reload)');
      const observedCounts = {};
      for (const r of observed) observedCounts[r.path] = (observedCounts[r.path] || 0) + 1;
      evidence.checks.requestAudit = {
        observationStartIndex: observationStart, observedRequests: observed.length,
        nonGetRequests: nonGet.length,
        tokenAccountingPageRequests: tokenPageRequests().length,
        tokenAccountingServerHits: uiHits().length,
        otherOutcomeEconomicsRequests: outcomeNonTokenRequests().length,
        perPath: observedCounts,
      };
      evidence.checks.requests = {
        initial: 1, afterRefreshClick: 2, afterEnter: 3, afterEmptySelect: 4, afterManySelect: 5,
        afterPopulatedReselect: 6, afterArabicReload: 7,
        pageTokenAccounting: tokenPageRequests().length, serverTokenAccountingHits: uiHits().length,
      };
      evidence.checks.noMutationRequests = true;

      evidence.checks.noPageErrors = log.pageErrors.length === 0;
      assert.equal(log.pageErrors.length, 0, `no page errors: ${JSON.stringify(log.pageErrors)}`);
      // A pre-existing in-flight read (/api/v1/plugins/adapters/status) is
      // aborted by the browser on page navigation; it is not a token-accounting
      // request failure. Any other failed request is unexpected.
      const unexpectedRequestFailures = log.requestFailures.filter((line) => !/\/api\/v1\/plugins\/adapters\/status net::ERR_ABORTED$/.test(line));
      assert.deepEqual(unexpectedRequestFailures, [], `no unexpected request failures: ${JSON.stringify(unexpectedRequestFailures)}`);
      assert.equal(log.requestFailures.some((line) => line.includes(TOKEN_ACCOUNTING_ROUTE_PATH)), false, 'no token-accounting request failed');
      evidence.checks.baselineAbortedPluginStatusRequests = log.requestFailures.length;
      const unexpectedServer = log.serverErrors.filter((line) => !/^503 .*\/api\/v1\/updates\/status$/.test(line));
      assert.deepEqual(unexpectedServer, [], `no unexpected HTTP >= 400 responses: ${JSON.stringify(unexpectedServer)}`);
      const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
      const unexpectedConsole = log.consoleErrors.filter((text) => text !== baselineConsole);
      assert.deepEqual(unexpectedConsole, [], `no unexpected console errors: ${JSON.stringify(unexpectedConsole)}`);
      evidence.checks.baselineUpdatesStatus503 = log.serverErrors.length - unexpectedServer.length;
      evidence.pageErrors = [...log.pageErrors];
      evidence.consoleErrors = [...log.consoleErrors];
      evidence.serverErrors = [...log.serverErrors];
      evidence.requestFailures = [...log.requestFailures];

      // ── non-owner signed-in session: blocked before any token GET ────────
      const nonOwner = createNonOwnerSession(runtime);
      const nonOwnerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await nonOwnerContext.addCookies([{
        name: 'shall_web_session', value: nonOwner.token, url: base, httpOnly: true, sameSite: 'Lax',
      }]);
      const nonOwnerPage = await nonOwnerContext.newPage();
      const nonOwnerLog = { requests: [], tokenResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(nonOwnerPage, base, nonOwnerLog);
      const nonOwnerHitsBefore = uiHits().length;
      await nonOwnerPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForSelector('#v3-account-button', { timeout: 30000 });
      await nonOwnerPage.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), NON_OWNER_NAME, { timeout: 30000 });
      await nonOwnerPage.goto(`${base}/v3?workspaceId=${encodeURIComponent(seed.workspaceId)}&experience=chat&view=outcomes&projectId=${encodeURIComponent(pop)}`, { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForFunction(() => {
        const v = document.querySelector('#v3-view');
        return Boolean(v) && (v.innerText.includes('Could not load this view') || v.innerText.includes('Outcome Economics'));
      }, null, { timeout: 30000 });
      await sleep(800);
      const nonOwnerDom = await nonOwnerPage.evaluate(() => {
        const v = document.querySelector('#v3-view');
        return {
          viewText: (v?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500),
          hasTokenSection: Boolean(document.querySelector('#oe-ta-section')),
          hasBody: Boolean(document.querySelector('#oe-ta-body')),
          couldNotLoad: Boolean(v?.innerText.includes('Could not load this view')),
          bodyText: (document.querySelector('body')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500),
        };
      });
      const nonOwnerTokenRequests = nonOwnerLog.requests.filter((r) => r.path === TOKEN_ACCOUNTING_ROUTE_PATH).length;
      const nonOwnerHitsAfter = uiHits().length;
      assert.equal(nonOwnerTokenRequests, 0, 'non-owner session sends zero token-accounting GETs');
      assert.equal(nonOwnerHitsAfter, nonOwnerHitsBefore, 'non-owner session adds zero token-accounting server hits');
      assert.equal(nonOwnerDom.hasTokenSection, false, 'non-owner never gets a token-accounting section');
      const nonOwnerAnalyticsDenied = nonOwnerLog.serverErrors.some((line) => /^403 .*\/api\/v1\/outcome-economics\/(analytics|outcomes|usage)/.test(line));
      assert.equal(nonOwnerAnalyticsDenied, true, 'non-owner Outcome Economics view access is denied by the real backend (403)');
      await nonOwnerContext.close();

      const nonOwnerProbe = await fetch(`${base}${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${encodeURIComponent(pop)}`, {
        headers: { cookie: nonOwner.cookie, accept: 'application/json', 'x-w837-probe': '1' },
      });
      const nonOwnerProbeBody = await nonOwnerProbe.json();
      assert.equal(nonOwnerProbe.status, 403, 'signed-in non-owner direct route answer is 403');
      assert.equal(nonOwnerProbeBody.code, 'authz/route-not-wired');
      assert.equal(typeof nonOwnerProbeBody.view, 'undefined', 'non-owner 403 carries no view');
      const noCookieProbe = await fetch(`${base}${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${encodeURIComponent(pop)}`, {
        headers: { accept: 'application/json', 'x-w837-probe': '1' },
      });
      const noCookieProbeBody = await noCookieProbe.json();
      assert.equal(noCookieProbe.status, 401, 'signed-out direct route answer is 401');
      assert.equal(noCookieProbeBody.code, 'auth/not-signed-in');
      assert.equal(typeof noCookieProbeBody.view, 'undefined', 'signed-out 401 carries no view');

      // ── signed-out browser context: sign-in landing, zero token GETs ─────
      const signedOutContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const signedOutPage = await signedOutContext.newPage();
      const signedOutLog = { requests: [], tokenResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(signedOutPage, base, signedOutLog);
      await signedOutPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await signedOutPage.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await sleep(300);
      const signedOutTokenRequests = signedOutLog.requests.filter((r) => r.path === TOKEN_ACCOUNTING_ROUTE_PATH).length;
      assert.equal(signedOutTokenRequests, 0, 'signed-out landing sends zero token-accounting GETs');
      await signedOutContext.close();

      evidence.authGate = {
        owner: { signedIn: true, isInstanceOwner: true, uiTokenAccountingRequests: tokenPageRequests().length, serverHits: uiHits().length, status: 200, directProbeStatus: 200 },
        nonOwner: {
          signedIn: true, isInstanceOwner: false, uiTokenAccountingRequests: nonOwnerTokenRequests,
          serverHitsDuringNonOwnerSession: nonOwnerHitsAfter - nonOwnerHitsBefore,
          hasTokenSection: nonOwnerDom.hasTokenSection,
          outcomeEconomicsAnalyticsDenied: nonOwnerAnalyticsDenied,
          viewText: nonOwnerDom.viewText,
          directProbeStatus: nonOwnerProbe.status, directProbeCode: nonOwnerProbeBody.code,
          allRequests: nonOwnerLog.requests.length,
          serverErrors: nonOwnerLog.serverErrors.slice(0, 10),
        },
        signedOut: {
          signInLandingVisible: true, uiTokenAccountingRequests: signedOutTokenRequests,
          directProbeStatus: noCookieProbe.status, directProbeCode: noCookieProbeBody.code,
        },
      };

      evidence.requests.pageTokenAccounting = tokenPageRequests().map((r) => ({
        method: r.method, path: r.path, sameOrigin: r.sameOrigin, accept: r.accept, search: r.search,
      }));
      evidence.requests.serverHits = serverHits.map((h) => ({
        at: h.at, method: h.method, path: h.path, query: h.query, sameOrigin: h.sameOrigin,
        hasSessionCookie: h.hasSessionCookie, accept: h.accept, probe: h.probe,
        status: h.status, cacheControl: h.cacheControl, contentType: h.contentType,
        bytes: h.bytes, bodySha256: h.bodySha256, envelopeOk: h.envelopeOk,
      }));
      evidence.requests.nonOwner = { total: nonOwnerLog.requests.length, tokenAccounting: nonOwnerTokenRequests };
      evidence.requests.signedOutTotal = signedOutLog.requests.length;
      evidence.requestSecrets = { sessionCookieValueRecorded: false, cookiesRecorded: false };
      evidence.ok = true;
    });
  } catch (error) {
    evidence.error = error?.message || String(error);
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    if (evidencePath) {
      try {
        for (const [name, envelope] of Object.entries(capturedEnvelopes)) {
          const file = join(dirname(evidencePath), `backend-view-${name}.json`);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, `${JSON.stringify(envelope, null, 2)}\n`);
        }
      } catch { /* best effort */ }
    }
    writeEvidence();
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 2. Negative control (separate runtime + separate evidence file): if the real
//    backend route is absent/404 the main populated "ready" assertions cannot
//    pass. This is a server-level 404 in a fresh runtime (no Playwright route);
//    the main evidence run has no such wrapper and asserts status 200.
// ───────────────────────────────────────────────────────────────────────────

test('W837 negative control: with the token-accounting route answering 404 in a separate runtime, the UI degrades section-locally and the main ready assertions fail', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const negativeEvidencePath = NEGATIVE_EVIDENCE_RAW ? resolve(process.cwd(), NEGATIVE_EVIDENCE_RAW) : null;
  const now = Date.now();
  const evidence = {
    kind: 'w837-token-accounting-ui-real-live-negative-control',
    startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W837_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W837_HEAD || gitLine(['rev-parse', 'HEAD']),
    negativeControl: true,
    mode: 'local-only; separate temp runtime; server-level 404 for GET token-accounting (no Playwright route); main evidence unaffected',
    note: 'Proves the main evidence run would genuinely fail if the real W833 route were absent/404: the card shows its section-local 404 notice, no view/metric fields render, and the main "view rendered" assertions cannot hold.',
    route: TOKEN_ACCOUNTING_ROUTE_PATH,
    requests: [], responseDigest: null, checks: {}, pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!negativeEvidencePath) return;
    mkdirSync(dirname(negativeEvidencePath), { recursive: true });
    writeFileSync(negativeEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  try {
    await withLiveStack({ now, label: 'negative-control', tokenAccounting404: true }, async ({ base, serverHits, seed }) => {
      evidence.port = new URL(base).port;
      evidence.seed = { populated: seed.projects.populated.id, workspaceId: seed.workspaceId, rows: seed.projects.populated.resourceUsageRows };
      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = { requests: [], tokenResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);

      await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await page.locator('[data-auth-action="signin"]').click();
      await page.waitForFunction(() => {
        const u = new URL(location.href);
        return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
      }, null, { timeout: 30000 });
      await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });

      await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(seed.workspaceId)}&experience=chat&view=outcomes&projectId=${encodeURIComponent(seed.projects.populated.id)}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#oe-ta-section', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('#oe-ta-body [data-oe-ta-error="1"]', { state: 'attached', timeout: 30000 });
      await sleep(500);

      const snap = await page.evaluate(SNAPSHOT_FN);
      const hits = serverHits.filter((h) => !h.probe);
      assert.equal(hits.length, 1, 'one token-accounting GET reached the server boundary');
      assert.equal(hits[0].status, 404, 'server boundary returned the simulated 404');
      assert.equal(hits[0].method, 'GET');
      assert.equal(hits[0].cacheControl, 'no-store');
      assert.equal(log.requests.filter((r) => r.path === TOKEN_ACCOUNTING_ROUTE_PATH).length, 1);

      assert.equal(snap.viewPresent, false, 'no token accounting view rendered on 404');
      assert.equal(snap.metricCount, 0, 'no metric grid on 404');
      assert.equal(snap.bucketCount, 0, 'no provenance buckets on 404');
      assert.equal(snap.error !== null, true, 'token accounting section shows its own error box');
      assert.equal(snap.error.status, '404');
      assert.equal(snap.error.code, 'w837/negative-control-404');
      assert.ok(snap.error.text.includes('Token accounting is unavailable on this runtime (HTTP 404)'), `404 error text: ${snap.error.text}`);
      assert.ok(snap.error.text.includes('Other Outcome Economics sections are unaffected'));
      assert.equal(snap.heading, 'Token accounting', 'the token accounting card heading stays (only its body errors)');
      assert.equal(snap.sectionText.includes('data-oe-ta'), false, 'no raw attribute text rendered');
      const pageText = await page.evaluate(() => (document.querySelector('#v3-view')?.innerText || '').replace(/\s+/g, ' '));
      assert.ok(pageText.includes('Outcome Economics'), 'the Outcome Economics page itself stays rendered');
      assert.ok(pageText.includes('Cost classes'), 'the adjacent Cost classes card remains rendered');
      assert.equal(snap.empty, false, 'no fake empty-state claim on 404');
      const mainReadyWouldHold = snap.viewPresent && snap.error === null && snap.metricCount > 0;
      assert.equal(mainReadyWouldHold, false, 'the main "view rendered / metrics match" assertions fail under 404');

      evidence.checks = {
        uiTokenAccountingRequests: 1, serverHits: hits.length, serverStatus: hits[0].status, serverBodySha256: hits[0].bodySha256,
        viewPresent: snap.viewPresent, metricCount: snap.metricCount, bucketCount: snap.bucketCount,
        error: snap.error, empty: snap.empty,
        pageStillRendersOutcomeEconomics: pageText.includes('Outcome Economics'),
        pageStillRendersCostClasses: pageText.includes('Cost classes'),
        mainReadyAssertionWouldFail: mainReadyWouldHold === false,
        pageErrors: log.pageErrors.length,
      };
      assert.equal(log.pageErrors.length, 0, `no page errors: ${JSON.stringify(log.pageErrors)}`);
      evidence.pageErrors = [...log.pageErrors];
      evidence.consoleErrors = [...log.consoleErrors];
      evidence.serverErrors = [...log.serverErrors];
      evidence.requestFailures = [...log.requestFailures];
      evidence.requests = log.requests.filter((r) => r.path === TOKEN_ACCOUNTING_ROUTE_PATH).map((r) => ({ method: r.method, path: r.path, search: r.search, sameOrigin: r.sameOrigin }));
      evidence.responseDigest = { status: hits[0].status, bodySha256: hits[0].bodySha256, bytes: hits[0].bytes };

      if (screenshotDir) {
        await page.locator('#oe-ta-section').scrollIntoViewIfNeeded();
        await sleep(150);
        const name = 'desktop-1440-token-accounting-negative-control-404.png';
        const path = join(screenshotDir, name);
        await page.screenshot({ path, fullPage: true });
        evidence.screenshots = [name];
        evidence.screenshotDigests = { [name]: sha256Hex(readFileSync(path)) };
      }
      evidence.ok = true;
    });
  } catch (error) {
    evidence.error = error?.message || String(error);
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    writeEvidence();
  }
});
