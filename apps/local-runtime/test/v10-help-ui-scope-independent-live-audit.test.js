// w699 HELP-UI-LIVE-AUDIT — INDEPENDENT live audit of the w695 Help UI scope wiring.
//
// Independent audit only: this file adds no product source and edits no existing
// test, pin or evidence file. It runs against the real v3-client Help block and
// the real helpRuntime routes, in real headless Chromium, through a gated
// loopback test IdP and a temp SQLite runtime (synthetic owner/project only).
//
// What it verifies (w695 UX-HELP-UI-SCOPE, candidate 314e0471):
//   - contextual `?` opens GET /api/v1/help/context with helpId (and a screen
//     only when the article is tagged for the current route), then renders the
//     localized runtime article title / section heading / section text / deep
//     link BEFORE the locally embedded answer;
//   - the scope bar (role=group, named) shows helpId[/screen], scoped search
//     sends helpId/screen, clearing the scope re-runs the same query unscoped
//     and removes the bar;
//   - scoped search fails closed on a missing echo (help/scope-missing), a
//     mismatched echo (help/scope-mismatch), an invalid scope echo
//     (data-help-scope-invalid), and an unknown-valid helpId (scoped empty,
//     no widened rows, no recovery chips);
//   - a 503 on /context and on /search is visible, focusable, retryable in the
//     SAME scope, and never shows unverified rows;
//   - keyboard/focus: delayed context response keeps focus on the context
//     title, a context error moves focus to the alert and Retry returns focus
//     to the context title, Tab is trapped/wraps inside the dialog, Escape
//     closes and returns focus to the exact opener, dialog/live-region names
//     and ARIA states are present;
//   - Arabic RTL desktop, 390x844 mobile light and dark: localized runtime
//     text, dir/lang, no horizontal overflow / clipping;
//   - XSS: hostile contextual payload fields and a hostile #help-id= hash
//     never become elements or execute script;
//   - no external origin, only GET help traffic, honesty stays
//     reviewed:false / 18 pending / coverage red / not offline-packaged.
//
// Default run (no env): one cheap pure source-derived audit-facts test; the
// live audit is SKIPPED.
//   node --test apps/local-runtime/test/v10-help-ui-scope-independent-live-audit.test.js
//
// Opt-in live run:
//   SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-scope-independent-live-audit.test.js
//
// Evidence defaults (override with SHALL_V10_HELP_UI_SCOPE_AUDIT_EVIDENCE /
// _SCREENSHOT_DIR):
//   reports/evidence/v10-help-ui-scope-independent-live-audit/audit.json
//   reports/evidence/v10-help-ui-scope-independent-live-audit/screenshots/
//
// VERDICT: PASS | PASS_WITH_FINDINGS | FAIL, written to evidence.verdict.
// A node:test pass only means the audit ran to completion; read verdict and
// findings. This is automated Chromium DOM/computed-style/keyboard evidence,
// NOT a human or screen-reader (VoiceOver/NVDA) certification and NOT a WCAG
// conformance claim. Help content remains unreviewed (reviewed:false, 18
// critical articles pending, coverage red).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHelpRuntime } from '../src/helpRuntime.js';
import { answerContextualHelp } from '../../../packages/shall-product/src/contextualHelp.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE === '1';
const ENV_PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const ENV_EVIDENCE_PATH = process.env.SHALL_V10_HELP_UI_SCOPE_AUDIT_EVIDENCE || '';
const ENV_SCREENSHOT_DIR = process.env.SHALL_V10_HELP_UI_SCOPE_AUDIT_SCREENSHOT_DIR || '';
const DEFAULT_EVIDENCE_DIR = join(REPO_ROOT, 'reports/evidence/v10-help-ui-scope-independent-live-audit');
const EVIDENCE_PATH = ENV_EVIDENCE_PATH ? resolve(process.cwd(), ENV_EVIDENCE_PATH) : join(DEFAULT_EVIDENCE_DIR, 'audit.json');
const SCREENSHOT_DIR = ENV_SCREENSHOT_DIR ? resolve(process.cwd(), ENV_SCREENSHOT_DIR) : join(DEFAULT_EVIDENCE_DIR, 'screenshots');
const SCREENSHOT_PREFIX = 'w699-help-scope-audit-';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [ENV_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP_LIVE = !RUN_LIVE
  ? 'opt-in w699 independent Help UI scope live audit: set SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1 (and SHALL_PLAYWRIGHT_CORE_PATH if needed)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const OWNER = Object.freeze({ sub: 'google-sub-w699-help-scope-audit-owner', email: 'w699-help-scope-audit-owner@example.invalid', email_verified: true, name: 'W699 Help Scope Audit Owner' });
const CLIENT_ID = '1234567890-w699helpscopeaudit.apps.googleusercontent.com';
const CLIENT_SECRET = 'w699-help-scope-audit-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const PROJECT_ID = 'prj_w699_synthetic_help_scope_audit';
const PROJECT_NAME = 'W699 Synthetic Help Scope Audit Project';
const HELP_ID_CHAT = 'settings.permissions.mode';
const HELP_ID_SETTINGS = 'settings.permissions.full-admin';
// Hostile AND unknown: a helpId that is not in the registry, carrying markup.
const UNKNOWN_HELP_ID = '<img src=x onerror=window.__w699HashXss=1>';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

// ---------------------------------------------------------------------------
// Always-on (pure, keychain-free, no network): facts the live audit relies on,
// derived independently from the help source + the real helpRuntime.
// ---------------------------------------------------------------------------

test('W699-SCOPE-STATIC — target helpIds/screens/localized runtime answers and the unreviewed baseline are derived from source', () => {
  const runtime = createHelpRuntime();
  const status = runtime.getStatus();
  assert.equal(status.available, true);
  assert.equal(status.reviewed, false, 'Help content is still an unreviewed baseline');
  assert.equal(status.pendingReview, 18, '18 critical articles still pending review');
  assert.equal(status.coverageStatus, 'red', 'help coverage is still red');
  assert.equal(status.offlinePackaged, false, 'not offline-packaged');

  const source = JSON.parse(readFileSync(join(REPO_ROOT, 'docs/help/shall-help.v1.json'), 'utf8'));
  const fullAdmin = source.articles.find((a) => a.id === 'full-admin-access' || a.slug === 'full-admin-access');
  assert.ok(fullAdmin, 'full-admin-access article exists');
  assert.ok(Array.isArray(fullAdmin.screens) && fullAdmin.screens.includes('settings'), 'full-admin-access is tagged for settings');
  assert.equal(fullAdmin.screens.includes('chat'), false, 'full-admin-access is not tagged for chat');

  // The same target helpIds the audit drives, with their pure, localized refs.
  for (const [helpId, slug, anchor] of [
    [HELP_ID_CHAT, 'full-admin-access', 'what'],
    [HELP_ID_SETTINGS, 'full-admin-access', 'boundaries'],
  ]) {
    for (const locale of ['en', 'ar']) {
      const pure = answerContextualHelp({ helpId, locale });
      assert.equal(pure.ok, true, `${helpId} ${locale} answers`);
      assert.equal(pure.articleRef.slug, slug, `${helpId} ${locale} slug`);
      assert.equal(pure.articleRef.anchor, anchor, `${helpId} ${locale} anchor`);
    }
  }

  const ctxEn = runtime.context({ helpId: HELP_ID_SETTINGS, locale: 'en', screen: 'settings' });
  const ctxAr = runtime.context({ helpId: HELP_ID_SETTINGS, locale: 'ar', screen: 'settings' });
  assert.equal(ctxEn.total, 1, 'english settings context has exactly one match');
  assert.equal(ctxAr.total, 1, 'arabic settings context has exactly one match');
  assert.equal(ctxEn.matches[0].deepLink, 'full-admin-access#boundaries');
  assert.equal(ctxAr.matches[0].deepLink, 'full-admin-access#boundaries');
  assert.match(ctxAr.matches[0].section.heading, /[\u0600-\u06FF]/, 'arabic section heading is Arabic');
  assert.notEqual(ctxEn.matches[0].section.heading, ctxAr.matches[0].section.heading, 'section heading is localized');

  // Scoped search truth used by the live audit: scoped total is strictly lower
  // than the unscoped total, and the search echoes the requested scope.
  const scoped = runtime.search({ q: 'admin', locale: 'en', limit: '8', helpId: HELP_ID_SETTINGS, screen: 'settings' });
  const unscoped = runtime.search({ q: 'admin', locale: 'en', limit: '8' });
  assert.equal(scoped.total, 1, 'scoped "admin" is 1 result');
  assert.ok(unscoped.total > scoped.total, `unscoped "admin" (${unscoped.total}) is wider than scoped (${scoped.total})`);
  assert.equal(scoped.scope.helpId, HELP_ID_SETTINGS);
  assert.equal(scoped.scope.screen, 'settings');
  assert.equal(scoped.scope.invalid, false);
  assert.ok(scoped.results.every((r) => String(r.deepLink || '').startsWith('full-admin-access#')), 'scoped rows stay inside the scoped article');

  const unknown = runtime.context({ helpId: 'w699.audit.unknown.topic', locale: 'en' });
  assert.equal(unknown.total, 0, 'unknown helpId context is empty (fail closed)');
  assert.equal(unknown.scopeInvalid, false, 'unknown valid helpId is not an invalid scope');
  const unknownScoped = runtime.search({ q: 'admin', locale: 'en', limit: '8', helpId: 'w699.audit.unknown.topic' });
  assert.equal(unknownScoped.total, 0, 'unknown scoped search is empty, never widened');
  assert.equal(unknownScoped.scope.articleCount, 0);
});

// ---------------------------------------------------------------------------
// Live Chromium audit
// ---------------------------------------------------------------------------

test('W699-SCOPE-LIVE — independent synthetic-loopback Chromium audit of contextual, scoped search, fail-closed, a11y, RTL/mobile/dark, XSS', { skip: SKIP_LIVE, timeout: 420000 }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  let tempBase = ''; let runtime = null; let server = null; let idp = null; let browser = null; let context = null; let page = null;
  let port = null; let base = ''; let ownerSessionCookie = '';
  const screenshots = [];
  const checkLog = [];
  const checks = {};
  const findings = [];
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-help-ui-scope-independent-live-audit-2026-12-24',
    kind: 'v10-help-ui-scope-independent-live-audit',
    workstream: 'V10 UX-HELP-UI-SCOPE independent live audit (w695 wiring on latest candidate)',
    task: 'HELP-UI-LIVE-AUDIT',
    worker: 'w699-help-ui-a11y',
    branch: 'swarm/help-ui-live-audit',
    baseCommit: '314e0471cd92708639e2bb4819e7040c747de2a8',
    worktree: '.worktrees/worker-699-help-ui-a11y',
    independent: true,
    sourceEdits: false,
    existingTestsOrPinsEdited: false,
    startedAt, finishedAt: null, ok: false, verdict: null,
    optInEnv: 'SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1',
    browser: { engine: 'chromium', headless: true, version: null, viewports: ['1440x900 light', '390x844 light', '390x844 dark'], locales: ['en', 'ar (rtl)'] },
    runtime: {
      port: null, db: 'temp SQLite file (real migrations)', dbIsTemp: true, dataDirIsTemp: true, schedulerStarted: false,
      auth: 'gated loopback test IdP only; real Google never contacted',
      helpSource: 'docs/help/shall-help.v1.json served by the owner-only read-only GET /api/v1/help/* routes',
    },
    owner: { name: OWNER.name, email: OWNER.email, subject: OWNER.sub },
    fixture: { syntheticOnly: true, projectId: PROJECT_ID, projectName: PROJECT_NAME, goalOrPromptSeeded: false, seededVia: 'synthetic runtime.db project row' },
    checks, checkLog, findings,
    sections: {},
    helpRequests: [], helpRequestIndex: {},
    externalRequests: [], mutatingRequestsAfterHelpStart: [],
    diagnostics: { consoleErrors: [], pageErrors: [], httpErrors: [] },
    screenshots: [], limits: [],
  };

  const check = (name, condition, detail) => {
    const ok = Boolean(condition);
    checkLog.push({ name, ok, detail: detail == null ? null : String(detail).slice(0, 900) });
    assert.ok(condition, `${name}${detail != null ? ': ' + detail : ''}`);
    checks[name] = true;
  };

  let shotCounter = 0;
  const shot = async (slug) => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    shotCounter += 1;
    const filename = `${SCREENSHOT_PREFIX}${String(shotCounter).padStart(2, '0')}-${slug}.png`;
    await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
    screenshots.push({ slug, filename });
    return filename;
  };

  const addFinding = (finding) => findings.push(finding);
  const helpRequests = evidence.helpRequests;
  const externalRequests = evidence.externalRequests;
  const helpRequestsSince = (index, pathname) => helpRequests.slice(index).filter((r) => !pathname || r.path === pathname);
  const readContextUi = () => page.evaluate(() => {
    const host = document.getElementById('v3-help-center');
    const dialog = host ? host.querySelector('.help-dialog') : null;
    const ctxEl = host ? host.querySelector('.help-context') : null;
    const resolved = host ? host.querySelector('.help-context-resolved') : null;
    const answer = host ? host.querySelector('.help-context-answer') : null;
    const scope = host ? host.querySelector('[data-help-scope="1"]') : null;
    const title = document.getElementById('help-context-title');
    const active = document.activeElement;
    const ann = document.getElementById('v3-help-announce');
    const labelEl = dialog ? document.getElementById(dialog.getAttribute('aria-labelledby')) : null;
    const descEl = dialog ? document.getElementById(dialog.getAttribute('aria-describedby')) : null;
    const scopeStyle = scope ? getComputedStyle(scope) : null;
    return {
      hostHidden: host ? host.hidden : null,
      state: ctxEl ? ctxEl.getAttribute('data-help-context-state') : null,
      helpIdAttr: ctxEl ? ctxEl.getAttribute('data-help-context-id') : null,
      heading: title ? title.textContent : null,
      headingTag: title ? title.tagName : null,
      activeId: active ? (active.id || null) : null,
      activeTag: active ? active.tagName : null,
      activeInDialog: Boolean(active && dialog && dialog.contains(active)),
      activeIsContextError: Boolean(active && host && active.contains(host.querySelector('[data-help-context-error]'))),
      resolved: resolved ? {
        articleTitle: (resolved.querySelector('.help-context-article-title') || {}).textContent || null,
        sectionHeading: (resolved.querySelector('.help-context-section-heading') || {}).textContent || null,
        sectionText: (resolved.querySelector('.help-context-section-text') || {}).textContent || null,
        deepLinkAttr: resolved.getAttribute('data-help-context-deeplink'),
        articleId: resolved.getAttribute('data-help-context-article-id'),
        headingDir: resolved.querySelector('.help-context-section-heading') ? resolved.querySelector('.help-context-section-heading').getAttribute('dir') : null,
        textDir: resolved.querySelector('.help-context-section-text') ? resolved.querySelector('.help-context-section-text').getAttribute('dir') : null,
      } : null,
      resolvedBeforeAnswer: Boolean(resolved && answer && (resolved.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)),
      answerText: answer ? answer.textContent : null,
      answerPresent: Boolean(answer),
      linkAttr: host && host.querySelector('[data-help-context-article]') ? host.querySelector('[data-help-context-article]').getAttribute('data-help-context-article') : null,
      scope: scope ? {
        role: scope.getAttribute('role'),
        ariaLabel: scope.getAttribute('aria-label'),
        helpId: scope.getAttribute('data-help-scope-help-id'),
        screen: scope.getAttribute('data-help-scope-screen'),
        text: scope.innerText,
        clearText: scope.querySelector('[data-help-scope-clear]') ? scope.querySelector('[data-help-scope-clear]').textContent : null,
        clearTag: scope.querySelector('[data-help-scope-clear]') ? scope.querySelector('[data-help-scope-clear]').tagName : null,
        clearVisible: Boolean(scope.querySelector('[data-help-scope-clear]')),
        direction: scopeStyle ? scopeStyle.direction : null,
        codeDirs: [...scope.querySelectorAll('code')].map((c) => c.getAttribute('dir')),
      } : null,
      announce: ann ? { text: ann.textContent, role: ann.getAttribute('role'), live: ann.getAttribute('aria-live'), atomic: ann.getAttribute('aria-atomic') } : null,
      dialog: dialog ? {
        role: dialog.getAttribute('role'),
        ariaModal: dialog.getAttribute('aria-modal'),
        labelledby: dialog.getAttribute('aria-labelledby'),
        labelText: labelEl ? labelEl.textContent : null,
        describedby: dialog.getAttribute('aria-describedby'),
        describedExists: Boolean(descEl),
        hostDir: host.getAttribute('dir'),
        hostLang: host.getAttribute('lang'),
      } : null,
      appInert: document.getElementById('v3-app') ? document.getElementById('v3-app').inert === true : null,
      imgOrScriptCount: host ? host.querySelectorAll('img,script').length : null,
      xssFlags: { xss: typeof window.__w699Xss === 'undefined' ? null : window.__w699Xss, hashXss: typeof window.__w699HashXss === 'undefined' ? null : window.__w699HashXss },
    };
  });
  // Layout/overflow measurement for the dialog (content clipped? page widened?).
  const measureLayout = () => page.evaluate(() => {
    const vw = window.innerWidth; const vh = window.innerHeight;
    const host = document.getElementById('v3-help-center');
    const dialog = host ? host.querySelector('.help-dialog') : null;
    if (!dialog) return { missing: true };
    const content = document.getElementById('v3-help-content');
    const scopeHost = document.getElementById('v3-help-scope');
    const scope = scopeHost && scopeHost.firstElementChild ? scopeHost.firstElementChild : null;
    const root = document.documentElement;
    const drect = dialog.getBoundingClientRect();
    const offenders = [];
    for (const el of dialog.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.right > vw + 1 || r.left < -1) {
        offenders.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), text: (el.textContent || '').trim().slice(0, 40) });
      }
    }
    const clipped = [];
    for (const el of dialog.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (el.closest('.sr-only')) continue;
      if (el.scrollWidth > el.clientWidth + 1 && (cs.overflowX === 'hidden' || cs.overflowX === 'clip')) {
        clipped.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 60), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
      }
    }
    const box = (el) => el ? { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight } : null;
    return {
      viewport: { w: vw, h: vh },
      doc: { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight },
      dialogRect: { left: Math.round(drect.left), right: Math.round(drect.right), top: Math.round(drect.top), bottom: Math.round(drect.bottom), width: Math.round(drect.width), height: Math.round(drect.height) },
      dialog: box(dialog), content: box(content), scope: box(scope),
      offenders: offenders.slice(0, 25), offenderCount: offenders.length,
      clipped: clipped.slice(0, 25), clippedCount: clipped.length,
    };
  });
  const layoutOk = (m) => Boolean(m && !m.missing
    && m.doc.scrollWidth <= m.doc.clientWidth + 1
    && m.dialogRect.left >= -1 && m.dialogRect.right <= m.viewport.w + 1
    && m.dialog.scrollWidth <= m.dialog.clientWidth + 1
    && m.content.scrollWidth <= m.content.clientWidth + 1
    && (!m.scope || m.scope.scrollWidth <= m.scope.clientWidth + 1)
    && m.offenderCount === 0 && m.clippedCount === 0);

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let helpPhaseStarted = false;
  const allowedOrigins = new Set();

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w699-help-scope-audit-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;
    allowedOrigins.add(base);
    process.env.SHALL_OWNER_EMAIL = OWNER.email;
    process.env.SHALL_OWNER_NAME = OWNER.name;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');

    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER], issuer: ISSUER,
      });
    } finally { delete process.env.SHALL_TEST_ONLY_IDP; }
    allowedOrigins.add(idp.baseUrl);
    evidence.allowedLoopbackOrigins = [...allowedOrigins];
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'help-scope-audit.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({
        verified: true, issuer: ISSUER, subject: OWNER.sub,
        verifiedAt: new Date().toISOString(), method: 'w699-help-scope-audit-fixture',
      }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const claim = migration.prepareLink({
      ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject: OWNER.sub,
      idempotencyKey: 'w699-help-scope-audit-owner',
    });
    await migration.completeLink({ claimId: claim.id, proofToken: ownerProof.token, confirmation: { type: 'w699-help-scope-audit-fixture' } });
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, runtime.bootstrap.workspaceId, PROJECT_NAME, 'existing', 'active');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser.version = await browser.version();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();

    page.on('pageerror', (err) => evidence.diagnostics.pageErrors.push(String((err && err.message) || err).slice(0, 800)));
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.diagnostics.consoleErrors.push(msg.text().slice(0, 500)); });
    page.on('response', (res) => {
      if (res.status() < 400) return;
      let pathname = res.url();
      try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
      evidence.diagnostics.httpErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    });
    page.on('request', (req) => {
      let u; try { u = new URL(req.url()); } catch { return; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      if (!allowedOrigins.has(u.origin)) {
        externalRequests.push(`${req.method()} ${u.origin}${u.pathname}`);
        return;
      }
      if (u.pathname.startsWith('/api/v1/help')) {
        const params = {}; for (const [k, v] of u.searchParams) params[k] = v;
        helpRequests.push({ method: req.method(), path: u.pathname, query: u.search.slice(0, 320), params, at: Date.now() });
      }
      if (helpPhaseStarted && req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') {
        evidence.mutatingRequestsAfterHelpStart.push(`${req.method()} ${u.pathname}`);
      }
    });

    // --- 0. Real landing -> gated loopback IdP -> owner session on /v3.
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('#v3-view [data-auth-action="signin"]').first().click();
    await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(OWNER.name), { timeout: 30000, label: 'owner signed in through the loopback IdP' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    ownerSessionCookie = (await context.cookies()).find((c) => c.name === 'shall_web_session')?.value || '';
    check('signedInOwnerThroughLoopbackIdP', Boolean(ownerSessionCookie));
    const me = await page.evaluate(async () => (await (await fetch('/api/v1/auth/me')).json()).principal || null);
    check('principalIsTheSyntheticOwnerOnly', me && me.email === OWNER.email, JSON.stringify(me && { email: me.email, platformRole: me.platformRole }));

    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}&projectId=${encodeURIComponent(PROJECT_ID)}&experience=chat&view=chat`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-composer .help-q[data-help-trigger="settings.permissions.mode"]', { state: 'visible', timeout: 30000 });
    await sleep(500);
    helpPhaseStarted = true;

    // =======================================================================
    // A. Contextual `?` from CHAT: screen omitted, delayed /context keeps
    //    focus on the context title, localized runtime section renders first.
    // =======================================================================
    const ctxEnExpected = await page.evaluate(async (helpId) => (await (await fetch(`/api/v1/help/context?helpId=${encodeURIComponent(helpId)}&locale=en`)).json()), HELP_ID_CHAT);
    const pureEn = answerContextualHelp({ helpId: HELP_ID_CHAT, locale: 'en' });
    check('chatContextRuntimeAnswerHasOneLocalizedMatch', ctxEnExpected.total === 1 && ctxEnExpected.locale === 'en' && /[\u0600-\u06FF]/.test(ctxEnExpected.matches[0].section.heading) === false && ctxEnExpected.matches[0].deepLink === 'full-admin-access#what', JSON.stringify({ total: ctxEnExpected.total, deepLink: ctxEnExpected.matches[0].deepLink }));

    let contextDelayMs = 700;
    const delayContextRoute = async (route) => {
      if (new URL(route.request().url()).pathname === '/api/v1/help/context' && contextDelayMs > 0) {
        const ms = contextDelayMs; contextDelayMs = 0; await sleep(ms);
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/context*', delayContextRoute);
    const chatOpenRequestIndex = helpRequests.length;
    await page.locator('#v3-composer .help-q[data-help-trigger="settings.permissions.mode"]').first().click();
    await page.waitForSelector('#v3-help-center:not([hidden]) [data-help-context-state="loading"]', { state: 'visible', timeout: 10000 });
    const loadingUi = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const active = document.activeElement;
      const note = host.querySelector('[data-help-context-loading="1"]');
      const scope = host.querySelector('[data-help-scope="1"]');
      return {
        state: host.querySelector('.help-context')?.getAttribute('data-help-context-state') || null,
        heading: (document.getElementById('help-context-title') || {}).textContent || null,
        activeId: active ? active.id || null : null,
        activeInDialog: Boolean(active && host.contains(active)),
        loadingNote: note ? { text: note.textContent, role: note.getAttribute('role') } : null,
        scopeBarPresent: Boolean(scope),
        scopeHelpId: scope ? scope.getAttribute('data-help-scope-help-id') : null,
        scopeScreen: scope ? scope.getAttribute('data-help-scope-screen') : null,
      };
    });
    evidence.sections.contextLoading = loadingUi;
    check('delayedContextShowsLoadingStateWithContextTitleAndStatusNote', loadingUi.state === 'loading' && loadingUi.heading === pureEn.title && loadingUi.loadingNote && loadingUi.loadingNote.role === 'status' && /Loading the localized help section/.test(loadingUi.loadingNote.text) && loadingUi.scopeBarPresent === true && loadingUi.scopeHelpId === HELP_ID_CHAT, JSON.stringify(loadingUi));
    await shot('context-loading-chat-en');

    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
    await sleep(120);
    const ctxChatUi = await readContextUi();
    evidence.sections.contextualChat = ctxChatUi;
    const chatCtxRequests = helpRequestsSince(chatOpenRequestIndex, '/api/v1/help/context');
    check('chatContextRequestSendsHelpIdWithoutGuessedScreen', chatCtxRequests.length === 1 && chatCtxRequests[0].method === 'GET' && chatCtxRequests[0].params.helpId === HELP_ID_CHAT && chatCtxRequests[0].params.locale === 'en' && !('screen' in chatCtxRequests[0].params), JSON.stringify(chatCtxRequests.map((r) => ({ p: r.path, q: r.query }))));
    check('contextualRendersLocalizedRuntimeSectionBeforeEmbeddedAnswer', ctxChatUi.state === 'ready' && ctxChatUi.resolvedBeforeAnswer === true && ctxChatUi.resolved && ctxChatUi.resolved.sectionHeading === ctxEnExpected.matches[0].section.heading && ctxChatUi.resolved.sectionText === ctxEnExpected.matches[0].section.text && ctxChatUi.resolved.articleTitle === ctxEnExpected.matches[0].articleTitle && ctxChatUi.resolved.deepLinkAttr === ctxEnExpected.matches[0].deepLink && ctxChatUi.linkAttr === ctxEnExpected.matches[0].deepLink, JSON.stringify(ctxChatUi.resolved));
    check('contextualHeadingIsTheLocalizedPureAnswerTitle', ctxChatUi.heading === pureEn.title && ctxChatUi.headingTag === 'H2', JSON.stringify({ heading: ctxChatUi.heading, expected: pureEn.title }));
    check('lateContextLoadReturnsFocusToContextTitle', ctxChatUi.activeId === 'help-context-title' && ctxChatUi.activeInDialog === true, JSON.stringify({ active: ctxChatUi.activeId }));
    check('contextPersistsEmbeddedAnswer', ctxChatUi.answerPresent === true && typeof ctxChatUi.answerText === 'string' && ctxChatUi.answerText.length > 0 && ctxChatUi.resolvedBeforeAnswer === true, JSON.stringify({ answerPresent: ctxChatUi.answerPresent }));
    check('contextScopeBarNamesHelpIdNoScreenRoleGroup', ctxChatUi.scope && ctxChatUi.scope.role === 'group' && ctxChatUi.scope.ariaLabel === 'Scope' && ctxChatUi.scope.helpId === HELP_ID_CHAT && ctxChatUi.scope.screen === '' && ctxChatUi.scope.clearVisible && ctxChatUi.scope.clearTag === 'BUTTON' && ctxChatUi.scope.clearText === 'Search all help', JSON.stringify(ctxChatUi.scope));
    check('screenLessScopeBarDoesNotMentionAScreen', ctxChatUi.scope && /helpId/.test(ctxChatUi.scope.text) && !/screen\b/.test(ctxChatUi.scope.text) && /Search is limited to this context/.test(ctxChatUi.scope.text), ctxChatUi.scope && ctxChatUi.scope.text);
    check('dialogIsNamedModalWithDescriptionAndBackgroundInert', ctxChatUi.dialog && ctxChatUi.dialog.role === 'dialog' && ctxChatUi.dialog.ariaModal === 'true' && ctxChatUi.dialog.labelText === 'Help Center' && ctxChatUi.dialog.describedExists && ctxChatUi.appInert === true, JSON.stringify(ctxChatUi.dialog));
    check('contextLoadedAnnouncementInPoliteStatusLiveRegion', ctxChatUi.announce && ctxChatUi.announce.role === 'status' && ctxChatUi.announce.live === 'polite' && ctxChatUi.announce.text.includes('Contextual help loaded') && ctxChatUi.announce.text.includes(ctxEnExpected.matches[0].section.heading), JSON.stringify(ctxChatUi.announce));
    await shot('context-ready-chat-en');

    const helpDomExternal = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const refs = [...host.querySelectorAll('[href],[src]')].map((el) => ({ tag: el.tagName, value: el.getAttribute('href') || el.getAttribute('src') || '' }));
      return { refs, activeResourceEls: host.querySelectorAll('script,iframe,link,object,embed').length };
    });
    evidence.sections.helpDomExternal = helpDomExternal;
    check('helpCenterDomHasNoExternalResourceReferencesOrActiveEmbeds', helpDomExternal.refs.every((r) => !/^(?:https?:)?\/\//i.test(r.value) && !/^data:/i.test(r.value)) && helpDomExternal.activeResourceEls === 0, JSON.stringify(helpDomExternal));

    // Honesty (never hard-coded green; matches live /status).
    const liveStatus = await page.evaluate(async () => (await (await fetch('/api/v1/help/status')).json()));
    const honestyUi = await page.evaluate(() => {
      const el = document.getElementById('v3-help-honesty');
      return { textBook: el ? el.innerText : '', reviewed: el ? el.getAttribute('data-help-reviewed') : null, pending: el ? el.getAttribute('data-help-pending-review') : null, coverage: el ? el.getAttribute('data-help-coverage') : null, offline: el ? el.getAttribute('data-help-offline-packaged') : null, hidden: el ? el.hidden : null, dialogText: document.getElementById('v3-help-center').innerText };
    });
    evidence.sections.honesty = { liveStatus: { reviewed: liveStatus.reviewed, pendingReview: liveStatus.pendingReview, coverageStatus: liveStatus.coverageStatus, offlinePackaged: liveStatus.offlinePackaged }, honestyUi: { ...honestyUi, dialogText: honestyUi.dialogText.slice(0, 300) } };
    check('honestyMatchesLiveStatusReviewedFalse18PendingRedNotPackaged', honestyUi.reviewed === 'false' && honestyUi.pending === '18' && honestyUi.coverage === 'red' && honestyUi.offline === 'false' && liveStatus.reviewed === false && liveStatus.pendingReview === 18 && liveStatus.coverageStatus === 'red' && liveStatus.offlinePackaged === false, JSON.stringify({ honestyReviewed: honestyUi.reviewed, liveReviewed: liveStatus.reviewed }));
    check('honestyCopyVisibleAndNeverClaimsFullyReviewed', /Unreviewed baseline/.test(honestyUi.textBook) && /18 critical articles pending review/.test(honestyUi.textBook) && /Coverage red/.test(honestyUi.textBook) && /Not offline-packaged/.test(honestyUi.textBook) && !/fully reviewed/i.test(honestyUi.dialogText), honestyUi.textBook.slice(0, 200));

    // Deep link -> exact article section, then Back restores the contextual scope/data.
    const contextRequestsBeforeArticle = helpRequests.filter((r) => r.path === '/api/v1/help/context').length;
    await page.locator('[data-help-context-article]').click();
    await page.waitForSelector('.help-article .help-section.is-target', { state: 'visible', timeout: 10000 });
    await sleep(250);
    const articleUi = await page.evaluate(() => {
      const a = document.querySelector('.help-article');
      const t = a.querySelector('.help-section.is-target');
      return { slug: a.getAttribute('data-help-article-slug'), target: t.getAttribute('data-help-section'), targetId: t.id, activeId: document.activeElement ? document.activeElement.id : null, hash: location.hash, heading: (document.getElementById('v3-help-article-title') || {}).textContent || null, text: t.textContent.slice(0, 200) };
    });
    evidence.sections.deepLink = articleUi;
    check('contextualDeepLinkOpensExactArticleSectionWithFocus', articleUi.slug === 'full-admin-access' && articleUi.target === 'what' && articleUi.targetId === 'help-section-full-admin-access-what' && articleUi.activeId === 'help-section-full-admin-access-what' && decodeURIComponent(articleUi.hash).includes('full-admin-access#what'), JSON.stringify(articleUi));
    await shot('contextual-article-target-en');
    await page.locator('#v3-help-back-top').click();
    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 10000 });
    await sleep(120);
    const backUi = await readContextUi();
    evidence.sections.backToContext = { activeId: backUi.activeId, state: backUi.state, scope: backUi.scope && { helpId: backUi.scope.helpId, screen: backUi.scope.screen }, resolvedBeforeAnswer: backUi.resolvedBeforeAnswer };
    check('backRestoresContextualScopeAndDataWithoutRefetch', backUi.state === 'ready' && backUi.scope && backUi.scope.helpId === HELP_ID_CHAT && backUi.scope.screen === '' && backUi.resolvedBeforeAnswer === true && backUi.activeInDialog === true && helpRequests.filter((r) => r.path === '/api/v1/help/context').length === contextRequestsBeforeArticle, JSON.stringify(evidence.sections.backToContext));
    check('backLeavesFocusOnTheDialogTitleInsideTheModal', backUi.activeId === 'v3-help-title' && backUi.activeInDialog === true, JSON.stringify({ active: backUi.activeId }));

    // Escape closes, focus returns to the exact contextual ? trigger.
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(250);
    const escapeUi = await page.evaluate(() => {
      const host = document.getElementById('v3-help-center');
      const a = document.activeElement;
      return { hidden: host.hidden, hostHtmlLength: host.innerHTML.length, appInert: document.getElementById('v3-app').inert === true, activeId: a ? a.id || null : null, activeTrigger: a ? a.getAttribute('data-help-trigger') : null, activeInComposer: Boolean(a && a.closest('#v3-composer')) };
    });
    evidence.sections.escape = escapeUi;
    check('escapeClosesClearsAndReturnsFocusToExactComposerTrigger', escapeUi.hidden && escapeUi.hostHtmlLength === 0 && escapeUi.appInert === false && escapeUi.activeTrigger === HELP_ID_CHAT && escapeUi.activeInComposer === true, JSON.stringify(escapeUi));
    await page.unroute('**/api/v1/help/context*', delayContextRoute);
    await sleep(300);

    // =======================================================================
    // B. Settings contextual: helpId+screen=settings in the context call and
    //    scope bar; scoped search; clear scope (query branch).
    // =======================================================================
    await page.locator('#v3-account-gear').click();
    await waitUntil(async () => (await page.locator('#v3-view-title').innerText().catch(() => '')) === 'Settings', { timeout: 15000, label: 'Settings opened' });
    await page.waitForSelector('[data-help-trigger="settings.permissions.full-admin"]', { state: 'visible', timeout: 15000 });
    await sleep(400);
    const settingsViewDom = await page.evaluate(() => ({ title: (document.getElementById('v3-view-title') || {}).textContent || null, hasPermissionsSection: Boolean(document.querySelector('[data-settings-section="permissions"]')) }));
    check('settingsRouteIsTheCurrentViewForTheAudit', settingsViewDom.title === 'Settings' && settingsViewDom.hasPermissionsSection === true, JSON.stringify(settingsViewDom));

    const ctxEnSettings = await page.evaluate(async (helpId) => (await (await fetch(`/api/v1/help/context?helpId=${encodeURIComponent(helpId)}&locale=en&screen=settings`)).json()), HELP_ID_SETTINGS);
    const settingsOpenIndex = helpRequests.length;
    await page.locator(`[data-help-trigger="${HELP_ID_SETTINGS}"]`).first().click();
    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
    await sleep(150);
    const ctxSettingsUi = await readContextUi();
    evidence.sections.contextualSettings = ctxSettingsUi;
    const settingsCtxRequests = helpRequestsSince(settingsOpenIndex, '/api/v1/help/context');
    check('settingsContextRequestCarriesVerifiedScreenSettings', settingsCtxRequests.length === 1 && settingsCtxRequests[0].params.helpId === HELP_ID_SETTINGS && settingsCtxRequests[0].params.screen === 'settings' && settingsCtxRequests[0].params.locale === 'en', JSON.stringify(settingsCtxRequests.map((r) => r.query)));
    check('settingsContextScopeBarShowsBothHelpIdAndScreen', ctxSettingsUi.scope && ctxSettingsUi.scope.helpId === HELP_ID_SETTINGS && ctxSettingsUi.scope.screen === 'settings' && /helpId/.test(ctxSettingsUi.scope.text) && /screen/.test(ctxSettingsUi.scope.text) && /settings\.permissions\.full-admin/.test(ctxSettingsUi.scope.text), JSON.stringify(ctxSettingsUi.scope));
    check('settingsContextRendersLocalizedBoundariesSectionFirst', ctxSettingsUi.state === 'ready' && ctxSettingsUi.resolvedBeforeAnswer && ctxSettingsUi.resolved && ctxSettingsUi.resolved.sectionHeading === ctxEnSettings.matches[0].section.heading && ctxSettingsUi.resolved.sectionText === ctxEnSettings.matches[0].section.text && ctxSettingsUi.resolved.deepLinkAttr === 'full-admin-access#boundaries' && ctxSettingsUi.heading === answerContextualHelp({ helpId: HELP_ID_SETTINGS, locale: 'en' }).title, JSON.stringify(ctxSettingsUi.resolved && { heading: ctxSettingsUi.resolved.sectionHeading, deep: ctxSettingsUi.resolved.deepLinkAttr }));
    await shot('context-ready-settings-scoped-en');

    // EN mobile 390: contextual before the search (light).
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const mobileEnCtx = await measureLayout();
    evidence.sections.mobileEnContextual = mobileEnCtx;
    check('englishContextualAt390LightHasNoHorizontalOverflowOrClipping', layoutOk(mobileEnCtx), JSON.stringify({ doc: mobileEnCtx.doc, dialog: mobileEnCtx.dialogRect, content: mobileEnCtx.content, scope: mobileEnCtx.scope, offenders: mobileEnCtx.offenderCount, clipped: mobileEnCtx.clippedCount }));
    await shot('context-mobile-390-en-light');
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(300);

    const scopedExp = await page.evaluate(async () => (await (await fetch('/api/v1/help/search?q=admin&locale=en&limit=8&helpId=settings.permissions.full-admin&screen=settings')).json()));
    const unscopedExp = await page.evaluate(async () => (await (await fetch('/api/v1/help/search?q=admin&locale=en&limit=8')).json()));
    check('runtimeSearchScopeEchoIsPresentAndNarrowerThanUnscoped', scopedExp.scope && scopedExp.scope.helpId === HELP_ID_SETTINGS && scopedExp.scope.screen === 'settings' && scopedExp.scope.invalid === false && scopedExp.total === 1 && unscopedExp.total === 3 && unscopedExp.total > scopedExp.total, JSON.stringify({ scoped: scopedExp.total, unscoped: unscopedExp.total }));

    const scopedSearchIndex = helpRequests.length;
    await page.locator('#v3-help-search').fill('admin');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await waitUntil(async () => (await page.locator('[data-help-results]').getAttribute('data-help-total').catch(() => null)) === String(scopedExp.total), { timeout: 8000, label: 'scoped search total' });
    await sleep(120);
    const scopedSearchUi = await page.evaluate(() => {
      const box = document.querySelector('[data-help-results]');
      return {
        total: Number(box.getAttribute('data-help-total')), rows: box.querySelectorAll('.help-result').length,
        links: [...box.querySelectorAll('.help-result-title')].map((b) => b.getAttribute('data-help-article')),
        titles: [...box.querySelectorAll('.help-result-title')].map((b) => b.textContent),
        scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')),
        scopeHelpId: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-help-id') : null,
        scopeScreen: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-screen') : null,
        activeId: document.activeElement ? document.activeElement.id || null : null,
        announce: (document.getElementById('v3-help-announce') || {}).textContent || '',
      };
    });
    const scopedReq = helpRequestsSince(scopedSearchIndex, '/api/v1/help/search');
    evidence.sections.scopedSearch = { ui: scopedSearchUi, requests: scopedReq.map((r) => r.query), expectedLinks: scopedExp.results.map((r) => r.deepLink), expectedTitles: scopedExp.results.map((r) => r.title) };
    check('scopedSearchSendsHelpIdAndScreenAndRendersOnlyScopedRuntimeRows', scopedReq.length === 1 && scopedReq[0].method === 'GET' && scopedReq[0].params.q === 'admin' && scopedReq[0].params.locale === 'en' && scopedReq[0].params.limit === '8' && scopedReq[0].params.helpId === HELP_ID_SETTINGS && scopedReq[0].params.screen === 'settings' && scopedSearchUi.total === scopedExp.total && scopedSearchUi.rows === scopedExp.results.length && scopedSearchUi.links.join('|') === scopedExp.results.map((r) => r.deepLink).join('|') && scopedSearchUi.titles.join('|') === scopedExp.results.map((r) => r.title).join('|') && scopedSearchUi.scopeBar && scopedSearchUi.scopeHelpId === HELP_ID_SETTINGS && scopedSearchUi.scopeScreen === 'settings', JSON.stringify(scopedSearchUi));
    check('scopedSearchKeepsFocusInSearchInputAndAnnouncesCount', scopedSearchUi.activeId === 'v3-help-search' && /1 results for admin/.test(scopedSearchUi.announce), JSON.stringify({ active: scopedSearchUi.activeId, announce: scopedSearchUi.announce }));
    await shot('scoped-search-en-settings');

    // Clear scope with a live query: same query, unscoped request echo dropped.
    const clearIndex = helpRequests.length;
    await page.evaluate(() => {
      window.__w699Announcements = [];
      const el = document.getElementById('v3-help-announce');
      window.__w699AnnounceObserver = new MutationObserver(() => window.__w699Announcements.push(el.textContent));
      window.__w699AnnounceObserver.observe(el, { childList: true, subtree: true, characterData: true });
    });
    await page.locator('#v3-help-scope [data-help-scope-clear]').click();
    await waitUntil(async () => await page.evaluate((expected) => {
      const sel = document.querySelector('[data-help-results]');
      return Boolean(sel && sel.getAttribute('data-help-total') === String(expected));
    }, unscopedExp.total), { timeout: 10000, label: 'unscoped search total after clearing scope' });
    await sleep(120);
    const clearedUi = await page.evaluate(() => {
      const box = document.querySelector('[data-help-results]');
      const a = document.activeElement;
      return {
        total: box ? Number(box.getAttribute('data-help-total')) : null, rows: document.querySelectorAll('.help-result').length,
        scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), scopeHostText: (document.getElementById('v3-help-scope') || {}).textContent || '',
        activeId: a ? a.id || null : null, activeTag: a ? a.tagName : null, activeIsSearch: Boolean(a && a.id === 'v3-help-search'),
        queryInput: (document.getElementById('v3-help-search') || {}).value || '', announce: (document.getElementById('v3-help-announce') || {}).textContent || '',
        announcements: (window.__w699Announcements || []).slice(),
      };
    });
    const clearedReq = helpRequestsSince(clearIndex, '/api/v1/help/search');
    evidence.sections.clearScopeAfterQuery = { ui: clearedUi, requests: clearedReq.map((r) => r.query) };
    check('clearScopeRerunsSameQueryUnscopedAndRemovesScopeBar', clearedUi.total === unscopedExp.total && clearedUi.rows > 0 && clearedUi.scopeBar === false && clearedUi.queryInput === 'admin' && clearedReq.length === 1 && clearedReq[0].params.q === 'admin' && clearedReq[0].params.locale === 'en' && !('helpId' in clearedReq[0].params) && !('screen' in clearedReq[0].params), JSON.stringify(clearedUi));
    check('clearScopeAnnouncesScopeCleared', (clearedUi.announcements || []).some((t) => /Scope cleared/.test(t)), JSON.stringify(clearedUi.announcements));
    if (!clearedUi.activeIsSearch) {
      addFinding({
        id: 'W699-SCOPE-AUDIT-F1', severity: 'low', area: 'keyboard focus after "Search all help" clear with an active query',
        title: 'Clearing the scope with an active query drops focus to <body> instead of the search input',
        detail: `After clicking the scope-bar "Search all help" while "admin" was in the search box and results were showing, document.activeElement was ${clearedUi.activeTag || 'null'}${clearedUi.activeId ? '#' + clearedUi.activeId : ''} (not #v3-help-search). The bar disappears and the unscoped request/result render work; the clicked clear button is removed with the scope host innerHTML, and the query branch of helpClearScope() returns helpRunSearch(query) without a helpFocus('#v3-help-search') call (the no-query branch does focus it).`,
        observed: clearedUi,
        lineRefs: ['apps/local-runtime/src/v3-client.js:32681-32691 (helpClearScope; query branch returns helpRunSearch without focus)', 'apps/local-runtime/src/v3-client.js:32328-32329 (helpRefresh replaces scopeHost.innerHTML)'],
        expected: 'Documented in docs/implementation/workstreams/v10-ux-help-ui-scope.md: "Clearing re-runs the current query unscoped; focus goes to the search input; the bar disappears."',
        remedy: 'After the clear-scope query branch completes (or immediately after helpRefresh), call helpFocus("#v3-help-search") so keyboard focus is not lost to <body> when the clear button it was on is removed.',
      });
    }
    await shot('scope-cleared-unscoped-en');

    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(250);
    const escapeSettings = await page.evaluate(() => { const a = document.activeElement; return a ? a.getAttribute('data-help-trigger') || a.id || null : null; });
    check('escapeAfterScopedSearchReturnsFocusToTheSettingsTrigger', escapeSettings === HELP_ID_SETTINGS, String(escapeSettings));

    // =======================================================================
    // C. Fail-closed scope echo: missing -> mismatch -> retry -> invalid.
    // =======================================================================
    const reopenScoped = async () => {
      await page.locator(`[data-help-trigger="${HELP_ID_SETTINGS}"]`).first().click();
      await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
      await sleep(120);
    };
    await reopenScoped();
    const contextRequestsBeforeEchoTests = helpRequests.filter((r) => r.path === '/api/v1/help/context').length;

    // C1: missing scope echo in a scoped search response.
    const missingEchoBody = JSON.parse(JSON.stringify(scopedExp)); delete missingEchoBody.scope;
    let missingEchoCalls = 0;
    const missingEchoRoute = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/search' && u.searchParams.has('helpId') && missingEchoCalls === 0) {
        missingEchoCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(missingEchoBody) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/search*', missingEchoRoute);
    await page.locator('#v3-help-search').fill('admin');
    await page.waitForSelector('[data-help-search-error]', { state: 'visible', timeout: 10000 });
    await sleep(80);
    const missingEchoUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-search-error]');
      return { status: e ? e.getAttribute('data-help-error-status') : null, code: e ? e.getAttribute('data-help-error-code') : null, role: e ? e.getAttribute('role') : null, text: e ? e.innerText : '', rows: document.querySelectorAll('.help-result').length, resultsList: Boolean(document.querySelector('[data-help-results]')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), retry: Boolean(document.querySelector('[data-help-retry-search]')), announce: (document.getElementById('v3-help-announce') || {}).textContent || '' };
    });
    evidence.sections.scopeMissing = missingEchoUi;
    check('missingScopeEchoFailsClosedWithhelpScopeMissingAndNoRows', missingEchoCalls === 1 && missingEchoUi.code === 'help/scope-missing' && missingEchoUi.rows === 0 && missingEchoUi.resultsList === false && missingEchoUi.role === 'alert' && missingEchoUi.retry === true && missingEchoUi.scopeBar === true && /did not include its scope/.test(missingEchoUi.text), JSON.stringify(missingEchoUi));
    await shot('scope-echo-missing-fail-closed');
    await page.unroute('**/api/v1/help/search*', missingEchoRoute);

    // C2: mismatched scope echo (helpId + screen) must fail closed; retry works in scope.
    const mismatchBody = JSON.parse(JSON.stringify(scopedExp));
    mismatchBody.scope = { ...mismatchBody.scope, helpId: 'w699.other.topic', screen: 'other' };
    let mismatchCalls = 0;
    const mismatchRoute = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/search' && u.searchParams.has('helpId') && mismatchCalls === 0) {
        mismatchCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mismatchBody) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/search*', mismatchRoute);
    await page.locator('[data-help-retry-search]').click();
    await page.waitForSelector('[data-help-search-error]', { state: 'visible', timeout: 10000 });
    await sleep(80);
    const mismatchUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-search-error]');
      return { status: e ? e.getAttribute('data-help-error-status') : null, code: e ? e.getAttribute('data-help-error-code') : null, role: e ? e.getAttribute('role') : null, text: e ? e.innerText : '', rows: document.querySelectorAll('.help-result').length, resultsList: Boolean(document.querySelector('[data-help-results]')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), retry: Boolean(document.querySelector('[data-help-retry-search]')) };
    });
    evidence.sections.scopeMismatch = mismatchUi;
    check('mismatchedScopeEchoFailsClosedWithhelpScopeMismatchAndNoRows', mismatchCalls === 1 && mismatchUi.code === 'help/scope-mismatch' && mismatchUi.rows === 0 && mismatchUi.resultsList === false && mismatchUi.role === 'alert' && mismatchUi.retry === true && mismatchUi.scopeBar === true && /did not confirm the requested scope/.test(mismatchUi.text), JSON.stringify(mismatchUi));
    await shot('scope-echo-mismatch-fail-closed');
    await page.unroute('**/api/v1/help/search*', mismatchRoute);

    const retryClickRequestIndex = helpRequests.length;
    await page.locator('[data-help-retry-search]').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await waitUntil(async () => (await page.locator('[data-help-results]').getAttribute('data-help-total').catch(() => null)) === String(scopedExp.total), { timeout: 8000, label: 'retry scoped search recovers' });
    const retryScopedUi = await page.evaluate(() => ({ total: Number(document.querySelector('[data-help-results]').getAttribute('data-help-total')), rows: document.querySelectorAll('.help-result').length, scopeHelpId: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-help-id') : null, scopeScreen: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-screen') : null }));
    const retryScopedReq = helpRequestsSince(retryClickRequestIndex, '/api/v1/help/search');
    evidence.sections.scopeMismatchRetry = { ui: retryScopedUi, requests: retryScopedReq.map((r) => r.query) };
    check('retryAfterMismatchRecoversInTheSameScope', retryScopedUi.total === scopedExp.total && retryScopedUi.rows === 1 && retryScopedUi.scopeHelpId === HELP_ID_SETTINGS && retryScopedUi.scopeScreen === 'settings' && retryScopedReq.some((r) => r.params.helpId === HELP_ID_SETTINGS && r.params.screen === 'settings' && r.params.q === 'admin'), JSON.stringify(retryScopedUi));

    // C2b: 503 on scoped search -> visible retryable alert, then same-scope retry.
    const search503Body = { schema: 'shall.help.runtime.unavailable.v1', ok: false, available: false, unavailable: true, code: 'help/source-unavailable', error: 'help source unavailable', reason: 'source-missing', details: { cause: 'ENOENT' }, readOnly: true, noAction: true };
    let search503Calls = 0;
    const search503Route = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/search' && u.searchParams.has('helpId') && search503Calls === 0) {
        search503Calls += 1;
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(search503Body) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/search*', search503Route);
    await page.locator('#v3-help-search').fill('grant');
    await page.waitForSelector('[data-help-search-error]', { state: 'visible', timeout: 10000 });
    await sleep(80);
    const search503Ui = await page.evaluate(() => {
      const e = document.querySelector('[data-help-search-error]');
      return { status: e ? e.getAttribute('data-help-error-status') : null, code: e ? e.getAttribute('data-help-error-code') : null, role: e ? e.getAttribute('role') : null, text: e ? e.innerText : '', rows: document.querySelectorAll('.help-result').length, resultsList: Boolean(document.querySelector('[data-help-results]')), retry: Boolean(document.querySelector('[data-help-retry-search]')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), scopeHelpId: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-help-id') : null, scopeScreen: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-screen') : null };
    });
    evidence.sections.search503 = search503Ui;
    check('search503ShowsRetryableAlertWithNoRowsAndKeepsTheScope', search503Calls === 1 && search503Ui.status === '503' && search503Ui.code === 'help/source-unavailable' && search503Ui.role === 'alert' && search503Ui.rows === 0 && search503Ui.resultsList === false && search503Ui.retry === true && search503Ui.scopeBar === true && search503Ui.scopeHelpId === HELP_ID_SETTINGS && search503Ui.scopeScreen === 'settings' && /Search failed/.test(search503Ui.text), JSON.stringify(search503Ui));
    await shot('search-503-fail-closed');
    await page.unroute('**/api/v1/help/search*', search503Route);
    const search503RetryIndex = helpRequests.length;
    await page.locator('[data-help-retry-search]').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await sleep(100);
    const search503RetryUi = await page.evaluate(() => ({ total: Number(document.querySelector('[data-help-results]').getAttribute('data-help-total')), rows: document.querySelectorAll('.help-result').length, scopeHelpId: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-help-id') : null, scopeScreen: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-screen') : null, query: (document.getElementById('v3-help-search') || {}).value || '' }));
    const search503RetryReq = helpRequestsSince(search503RetryIndex, '/api/v1/help/search');
    evidence.sections.search503Retry = { ui: search503RetryUi, requests: search503RetryReq.map((r) => r.query) };
    check('search503RetryRunsInTheSameScopeAndRecoversRows', search503RetryReq.length === 1 && search503RetryReq[0].params.q === 'grant' && search503RetryReq[0].params.helpId === HELP_ID_SETTINGS && search503RetryReq[0].params.screen === 'settings' && search503RetryUi.rows > 0 && search503RetryUi.total > 0 && search503RetryUi.scopeHelpId === HELP_ID_SETTINGS && search503RetryUi.scopeScreen === 'settings', JSON.stringify(search503RetryUi));

    // C3: invalid scope echo: explicit invalid alert, invalid keys, zero rows, clear offered.
    const invalidSearchBody = JSON.parse(JSON.stringify(scopedExp));
    invalidSearchBody.total = 0; invalidSearchBody.returned = 0; invalidSearchBody.results = [];
    invalidSearchBody.scope = { ...scopedExp.scope, invalid: true, invalidKeys: ['helpId'], articleIds: [], articleCount: 0 };
    let invalidSearchCalls = 0;
    const invalidSearchRoute = async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/help/search' && u.searchParams.has('helpId') && invalidSearchCalls === 0) {
        invalidSearchCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(invalidSearchBody) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/search*', invalidSearchRoute);
    await page.locator('#v3-help-search').fill('settings');
    await page.waitForSelector('[data-help-scope-invalid]', { state: 'visible', timeout: 10000 });
    await sleep(80);
    const invalidSearchUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-scope-invalid]');
      return { role: e ? e.getAttribute('role') : null, text: e ? e.innerText : '', invalidKeysVisible: /helpId/.test(e ? e.innerText : ''), rows: document.querySelectorAll('.help-result').length, resultsList: Boolean(document.querySelector('[data-help-results]')), clearButton: Boolean(e && e.querySelector('[data-help-scope-clear]')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')) };
    });
    evidence.sections.scopeInvalidSearch = invalidSearchUi;
    check('invalidSearchScopeEchoShowsNamedAlertWithKeysAndZeroRows', invalidSearchCalls === 1 && invalidSearchUi.role === 'alert' && /This help scope is not valid/.test(invalidSearchUi.text) && /Nothing was searched outside that scope/.test(invalidSearchUi.text) && invalidSearchUi.invalidKeysVisible && invalidSearchUi.rows === 0 && invalidSearchUi.resultsList === false && invalidSearchUi.clearButton === true && invalidSearchUi.scopeBar === true, JSON.stringify(invalidSearchUi));
    await shot('scope-invalid-fail-closed');
    await page.unroute('**/api/v1/help/search*', invalidSearchRoute);

    const invalidClearIndex = helpRequests.length;
    await page.locator('#v3-help-content [data-help-scope-clear]').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await waitUntil(async () => (await page.locator('[data-help-results]').getAttribute('data-help-total').catch(() => null)) !== null, { timeout: 8000, label: 'unscoped search after invalid-scope clear' });
    const invalidCleared = await page.evaluate(() => ({ total: Number(document.querySelector('[data-help-results]').getAttribute('data-help-total')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), activeId: document.activeElement ? document.activeElement.id || null : null }));
    const invalidClearReq = helpRequestsSince(invalidClearIndex, '/api/v1/help/search');
    evidence.sections.scopeInvalidSearchClear = { ui: invalidCleared, requests: invalidClearReq.map((r) => r.query) };
    check('clearScopeFromInvalidSearchRestoresUnscopedSearch', invalidClearReq.length === 1 && invalidClearReq[0].params.q === 'settings' && !('helpId' in invalidClearReq[0].params) && !('screen' in invalidClearReq[0].params) && invalidCleared.scopeBar === false, JSON.stringify(invalidCleared));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // =======================================================================
    // D. Context 503: alert, focus, embedded answer kept, retry same scope.
    // =======================================================================
    const unavailableBody = { schema: 'shall.help.runtime.unavailable.v1', ok: false, available: false, unavailable: true, code: 'help/source-unavailable', error: 'help source unavailable', reason: 'source-missing', details: { cause: 'ENOENT' }, readOnly: true, noAction: true };
    let context503Calls = 0;
    const context503Route = async (route) => {
      if (new URL(route.request().url()).pathname === '/api/v1/help/context' && context503Calls === 0) {
        context503Calls += 1;
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(unavailableBody) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/context*', context503Route);
    const context503Index = helpRequests.length;
    await page.locator(`[data-help-trigger="${HELP_ID_SETTINGS}"]`).first().click();
    await page.waitForSelector('[data-help-context-error]', { state: 'visible', timeout: 15000 });
    await sleep(100);
    const context503Ui = await page.evaluate(() => {
      const e = document.querySelector('[data-help-context-error]');
      const a = document.activeElement;
      const ann = document.getElementById('v3-help-announce');
      return {
        state: document.querySelector('.help-context') ? document.querySelector('.help-context').getAttribute('data-help-context-state') : null,
        status: e ? e.getAttribute('data-help-error-status') : null, code: e ? e.getAttribute('data-help-error-code') : null, reason: e ? e.getAttribute('data-help-error-reason') : null,
        role: e ? e.getAttribute('role') : null, text: e ? e.innerText : '', tabindex: e ? e.getAttribute('tabindex') : null,
        activeIsError: Boolean(e && (a === e || e.contains(a))), activeId: a ? a.id || null : null,
        embeddedAnswer: Boolean(document.querySelector('.help-context-answer')), matchExists: Boolean(document.querySelector('.help-context-resolved')),
        scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), scopeHelpId: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-help-id') : null, scopeScreen: document.querySelector('[data-help-scope="1"]') ? document.querySelector('[data-help-scope="1"]').getAttribute('data-help-scope-screen') : null,
        retry: Boolean(document.querySelector('[data-help-retry-context]')), clearScope: Boolean(document.querySelector('.help-context [data-help-scope-clear]')),
        announce: ann ? { role: ann.getAttribute('role'), live: ann.getAttribute('aria-live'), text: ann.textContent } : null,
        rows: document.querySelectorAll('.help-result').length,
      };
    });
    evidence.sections.context503 = context503Ui;
    check('context503ShowsStructuredAlertWithFocusAndKeepsEmbeddedAnswer', context503Calls === 1 && context503Ui.state === 'error' && context503Ui.status === '503' && context503Ui.code === 'help/source-unavailable' && context503Ui.reason === 'source-missing' && context503Ui.role === 'alert' && context503Ui.activeIsError === true && context503Ui.embeddedAnswer === true && context503Ui.matchExists === false && context503Ui.retry === true && context503Ui.clearScope === true && context503Ui.scopeHelpId === HELP_ID_SETTINGS && context503Ui.scopeScreen === 'settings' && context503Ui.rows === 0 && /Help is unavailable|contextual help lookup failed/.test(context503Ui.text), JSON.stringify({ status: context503Ui.status, code: context503Ui.code, active: context503Ui.activeIsError, state: context503Ui.state }));
    check('context503AnnouncesAssertively', context503Ui.announce && context503Ui.announce.live === 'assertive' && context503Ui.announce.role === 'alert' && context503Ui.announce.text.length > 0, JSON.stringify(context503Ui.announce));
    await shot('context-503-error-en');
    const context503Req = helpRequestsSince(context503Index, '/api/v1/help/context');
    check('context503RequestStillCarriesTheScopedScreen', context503Req.length === 1 && context503Req[0].params.helpId === HELP_ID_SETTINGS && context503Req[0].params.screen === 'settings', JSON.stringify(context503Req.map((r) => r.query)));

    await page.locator('[data-help-retry-context]').click();
    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
    await sleep(120);
    const contextRetryUi = await readContextUi();
    evidence.sections.context503Retry = contextRetryUi;
    const contextRetryReq = helpRequestsSince(context503Index, '/api/v1/help/context');
    check('contextRetryAfter503LoadsTheLocalizedMatchAndRefocusesTitleInSameScope', contextRetryReq.length === 2 && contextRetryReq[1].params.helpId === HELP_ID_SETTINGS && contextRetryReq[1].params.screen === 'settings' && contextRetryUi.state === 'ready' && contextRetryUi.resolved && contextRetryUi.resolved.deepLinkAttr === 'full-admin-access#boundaries' && contextRetryUi.activeId === 'help-context-title' && contextRetryUi.scope && contextRetryUi.scope.screen === 'settings', JSON.stringify({ active: contextRetryUi.activeId, state: contextRetryUi.state, req: contextRetryReq.length }));
    await shot('context-503-retry-recovered-en');

    // =======================================================================
    // E. Invalid scope echo from /context: explicit alert + embedded answer.
    //    Then audit what "Search all help" (clear scope) actually does here.
    // =======================================================================
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(180);
    const contextInvalidBody = { ...ctxEnSettings, matches: [], total: 0, returned: 0, truncated: false, articles: [], scopeInvalid: true, invalidScopeKeys: ['helpId'] };
    let contextInvalidCalls = 0;
    const contextInvalidRoute = async (route) => {
      if (new URL(route.request().url()).pathname === '/api/v1/help/context' && contextInvalidCalls === 0) {
        contextInvalidCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(contextInvalidBody) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/context*', contextInvalidRoute);
    await page.locator(`[data-help-trigger="${HELP_ID_SETTINGS}"]`).first().click();
    await page.waitForSelector('.help-context [data-help-scope-invalid]', { state: 'visible', timeout: 15000 });
    await sleep(100);
    const contextInvalidUi = await page.evaluate(() => {
      const e = document.querySelector('.help-context [data-help-scope-invalid]');
      const ctx = document.querySelector('.help-context');
      return { state: ctx ? ctx.getAttribute('data-help-context-state') : null, role: e ? e.getAttribute('role') : null, text: e ? e.innerText : '', invalidKeysVisible: /helpId/.test(e ? e.innerText : ''), matchExists: Boolean(document.querySelector('.help-context-resolved')), embeddedAnswer: Boolean(document.querySelector('.help-context-answer')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), clearInContext: Boolean(document.querySelector('.help-context [data-help-scope-clear]')), heading: (document.getElementById('help-context-title') || {}).textContent || '' };
    });
    evidence.sections.contextInvalidScope = contextInvalidUi;
    check('invalidContextScopeShowsExplicitAlertWithKeysAndNoInventedMatch', contextInvalidCalls === 1 && contextInvalidUi.state === 'invalid' && contextInvalidUi.role === 'alert' && /runtime rejected the help scope/.test(contextInvalidUi.text) && contextInvalidUi.invalidKeysVisible && contextInvalidUi.matchExists === false && contextInvalidUi.embeddedAnswer === true && contextInvalidUi.clearInContext === true && contextInvalidUi.scopeBar === true, JSON.stringify(contextInvalidUi));
    await shot('context-invalid-scope-alert-en');
    await page.unroute('**/api/v1/help/context*', contextInvalidRoute);

    const invalidCtxClearIndex = helpRequests.length;
    await page.locator('.help-context [data-help-scope-clear]').click();
    await sleep(350);
    const invalidCtxAfterClear = await page.evaluate(() => {
      const ctx = document.querySelector('.help-context');
      return { state: ctx ? ctx.getAttribute('data-help-context-state') : null, scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), invalidBlock: Boolean(document.querySelector('.help-context [data-help-scope-invalid]')), text: (document.querySelector('.help-context') || {}).innerText ? document.querySelector('.help-context').innerText.slice(0, 220) : '', clearButtons: document.querySelectorAll('[data-help-scope-clear]').length, activeId: document.activeElement ? document.activeElement.id || null : null, activeTag: document.activeElement ? document.activeElement.tagName : null };
    });
    await page.evaluate(() => { const b = document.querySelector('.help-context [data-help-scope-clear]'); if (b) b.click(); });
    await sleep(300);
    const invalidCtxAfterSecondClear = await page.evaluate(() => ({ state: document.querySelector('.help-context') ? document.querySelector('.help-context').getAttribute('data-help-context-state') : null, scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), invalidBlock: Boolean(document.querySelector('.help-context [data-help-scope-invalid]')), clearButtons: document.querySelectorAll('[data-help-scope-clear]').length }));
    const invalidCtxClearReqs = helpRequestsSince(invalidCtxClearIndex);
    evidence.sections.contextInvalidScopeClear = { afterFirstClick: invalidCtxAfterClear, afterSecondClick: invalidCtxAfterSecondClear, requestsAfterClick: invalidCtxClearReqs.map((r) => `${r.path}${r.query}`) };
    if (invalidCtxAfterClear.scopeBar === false && invalidCtxAfterClear.state === 'invalid' && invalidCtxAfterClear.invalidBlock === true) {
      addFinding({
        id: 'W699-SCOPE-AUDIT-F2', severity: 'medium', area: 'contextual invalid/empty/error "Search all help" clear-scope action',
        title: 'In contextual invalid-scope state, "Search all help" clears only the scope: the invalid alert remains, the scope bar disappears, and the remaining clear button is inert',
        detail: `After clicking the in-context "Search all help" button (scope null; query empty) the dialog stayed data-help-context-state="invalid" with the invalid alert still visible; the scope bar is gone and one data-help-scope-clear button remains, but a second click changed nothing and issued no request (helpClearScope returns early when !s.scope). Observed after first click: ${JSON.stringify(invalidCtxAfterClear)}; after second click: ${JSON.stringify(invalidCtxAfterSecondClear)}; requests after clicks: ${JSON.stringify(invalidCtxClearReqs.map((r) => r.path))}.`,
        observed: { afterFirstClick: invalidCtxAfterClear, afterSecondClick: invalidCtxAfterSecondClear },
        lineRefs: ['apps/local-runtime/src/v3-client.js:32681-32691 (helpClearScope: only sets scope=null and refresh when query is empty)', 'apps/local-runtime/src/v3-client.js:32238-32245 (contextual invalid branch keeps rendering on contextData.scopeInvalid)', 'apps/local-runtime/src/v3-client.js:32174 (clear-scope button in context error offers the same data-help-scope-clear action)', 'apps/local-runtime/src/v3-client.js:32237 (empty contextual state clear-scope action)'],
        expected: 'The button is labelled "Search all help" (helpT clearScope) in the invalid/empty/error contextual states. It should produce a usable all-help state (e.g. unscoped home/search resets contextData/contextError, clears the invalid block) or the action should be distinct/unavailable; a second click should not be a silent no-op.',
        remedy: 'Treat clear-scope without a query from contextual invalid/empty/error as leaving the contextual state: reset contextData/contextError, set view home (or rerun an unscoped search if query is non-empty), refresh and focus the search input/dialog title. Or make the in-context action run an unscoped home/search instead of only nulling scope.',
      });
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(250);

    // =======================================================================
    // F. Unknown-valid+HOSTILE helpId via a real #help-id= page load: empty
    //    state, no widening, no auto search, no XSS, clear-scope behaviour.
    // =======================================================================
    const hashUnknownUrl = `${chatUrl}&audit=unknown#help-id=${encodeURIComponent(UNKNOWN_HELP_ID)}`;
    const searchCountBeforeHash = helpRequests.filter((r) => r.path === '/api/v1/help/search').length;
    await page.goto(hashUnknownUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-context[data-help-context-state="empty"]', { state: 'visible', timeout: 30000 });
    await sleep(150);
    const unknownUi = await page.evaluate((hostileId) => {
      const ctx = document.querySelector('.help-context');
      const scope = document.querySelector('[data-help-scope="1"]');
      const code = scope ? scope.querySelector('code') : null;
      return {
        state: ctx ? ctx.getAttribute('data-help-context-state') : null,
        helpIdAttr: ctx ? ctx.getAttribute('data-help-context-id') : null,
        heading: (document.getElementById('help-context-title') || {}).textContent || '',
        emptyText: (document.querySelector('[data-help-context-empty="1"]') || {}).textContent || '',
        matchExists: Boolean(document.querySelector('.help-context-resolved')),
        scopeBar: Boolean(scope), scopeCodeText: code ? code.textContent : null, scopeHelpId: scope ? scope.getAttribute('data-help-scope-help-id') : null,
        scopeCodeIsHostileLiteral: Boolean(code && code.textContent === hostileId),
        imgOrScriptCount: document.querySelectorAll('#v3-help-center img, #v3-help-center script').length,
        hashXssFlag: typeof window.__w699HashXss === 'undefined' ? null : window.__w699HashXss,
        clearInContext: Boolean(document.querySelector('.help-context [data-help-scope-clear]')),
        dialogDir: document.getElementById('v3-help-center').getAttribute('dir'),
      };
    }, UNKNOWN_HELP_ID);
    evidence.sections.unknownContextEmpty = unknownUi;
    check('hostileUnknownHashHelpIdRendersAsTextWithNoXssAndEmptyFailClosedState', unknownUi.state === 'empty' && unknownUi.helpIdAttr === UNKNOWN_HELP_ID && unknownUi.scopeHelpId === UNKNOWN_HELP_ID && unknownUi.scopeCodeIsHostileLiteral === true && unknownUi.imgOrScriptCount === 0 && unknownUi.hashXssFlag === null && unknownUi.matchExists === false && /not widened to all help/.test(unknownUi.emptyText) && unknownUi.clearInContext === true, JSON.stringify(unknownUi));
    const unknownCtxReq = helpRequests.filter((r) => r.path === '/api/v1/help/context').slice(-1)[0];
    check('unknownHashHelpIdSendsOneContextLookupAndNoAutoSearchWidening', unknownCtxReq && unknownCtxReq.params.helpId === UNKNOWN_HELP_ID && unknownCtxReq.params.locale === 'en' && !('screen' in unknownCtxReq.params) && helpRequests.filter((r) => r.path === '/api/v1/help/search').length === searchCountBeforeHash, JSON.stringify(unknownCtxReq && unknownCtxReq.query));
    await shot('unknown-help-id-empty-fail-closed');

    // Clear scope with an empty query in the contextual empty state.
    await page.locator('.help-context [data-help-scope-clear]').click();
    await sleep(300);
    const unknownAfterClear = await page.evaluate(() => ({ state: document.querySelector('.help-context') ? document.querySelector('.help-context').getAttribute('data-help-context-state') : null, scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), emptyBlock: Boolean(document.querySelector('.help-context [data-help-context-empty="1"]')), clearButtons: document.querySelectorAll('[data-help-scope-clear]').length, activeId: document.activeElement ? document.activeElement.id || null : null }));
    evidence.sections.unknownContextAfterClear = unknownAfterClear;
    if (unknownAfterClear.scopeBar === false && unknownAfterClear.state === 'empty' && unknownAfterClear.emptyBlock === true) {
      addFinding({
        id: 'W699-SCOPE-AUDIT-F2-empty', severity: 'medium', area: 'contextual empty "Search all help" clear-scope action',
        title: 'In the contextual empty state, "Search all help" only removes the scope bar; the "No help topic is mapped" empty card remains and the remaining clear button is inert',
        detail: `Unknown helpId via #help-id= opened data-help-context-state="empty" with a "Search all help" button. Clicking it removed the scope bar but the empty card persisted (${JSON.stringify(unknownAfterClear)}); with no query helpClearScope() only nulls scope and refreshes. The same in-context button then early-returns until a search query is typed.`,
        observed: unknownAfterClear,
        lineRefs: ['apps/local-runtime/src/v3-client.js:32681-32691 (helpClearScope)', 'apps/local-runtime/src/v3-client.js:32230-32237 (empty contextual branch)'],
        expected: 'The action labelled "Search all help" should take the user to a usable unscoped all-help state (home or an unscoped search), not leave an empty scoped-mode card with a different label.',
        remedy: 'On clear-scope from contextual empty/invalid/error, leave the contextual view and reset contextData/contextError (or rerun an unscoped search when a query exists) so the UI offers all help; then focus the search input.',
      });
    }
    check('clearingScopeFromEmptyContextLeavesNoWideningSearchRequest', helpRequests.filter((r) => r.path === '/api/v1/help/search').length === searchCountBeforeHash, 'no search request issued with empty query');

    // Reload the unknown hash and drive the scoped search: zero rows, no widening.
    await page.goto(`${chatUrl}&audit=unknown2#help-id=${encodeURIComponent(UNKNOWN_HELP_ID)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-context[data-help-context-state="empty"]', { state: 'visible', timeout: 30000 });
    await sleep(120);
    const unknownSearchIndex = helpRequests.length;
    await page.locator('#v3-help-search').fill('admin');
    await page.waitForSelector('[data-help-empty-scope="1"]', { state: 'visible', timeout: 10000 });
    await sleep(100);
    const unknownScopedUi = await page.evaluate(() => {
      const e = document.querySelector('[data-help-empty-scope="1"]');
      return { text: e ? e.innerText : '', emptyScope: Boolean(e), resultsList: Boolean(document.querySelector('[data-help-results]')), rows: document.querySelectorAll('.help-result').length, recoveryChips: document.querySelectorAll('[data-help-topic]').length, recoveryRelated: document.querySelectorAll('.help-recovery').length, clear: Boolean(e && e.querySelector('[data-help-scope-clear]')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')) };
    });
    const unknownSearchReq = helpRequestsSince(unknownSearchIndex, '/api/v1/help/search');
    evidence.sections.unknownScopedSearch = { ui: unknownScopedUi, requests: unknownSearchReq.map((r) => r.query) };
    check('unknownValidScopeSearchIsScopedEmptyWithNoWidenedRowsOrRecoveryChips', unknownSearchReq.length === 1 && unknownSearchReq[0].params.helpId === UNKNOWN_HELP_ID && unknownSearchReq[0].params.q === 'admin' && unknownScopedUi.emptyScope && unknownScopedUi.rows === 0 && unknownScopedUi.resultsList === false && unknownScopedUi.recoveryChips === 0 && unknownScopedUi.recoveryRelated === 0 && unknownScopedUi.clear === true && unknownScopedUi.scopeBar === true && /No help in this scope/.test(unknownScopedUi.text), JSON.stringify(unknownScopedUi));
    await shot('unknown-scope-search-empty-fail-closed');

    // Clear scope from the scoped-empty RESULTS state (query exists) -> unscoped rows return.
    const unknownClearIndex = helpRequests.length;
    await page.locator('#v3-help-content [data-help-scope-clear]').click();
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await waitUntil(async () => (await page.locator('[data-help-results]').getAttribute('data-help-total').catch(() => null)) === '3', { timeout: 8000, label: 'unscoped admin rows after empty-scope clear' });
    const unknownClearedUi = await page.evaluate(() => ({ total: Number(document.querySelector('[data-help-results]').getAttribute('data-help-total')), rows: document.querySelectorAll('.help-result').length, scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), activeId: document.activeElement ? document.activeElement.id || null : null }));
    const unknownClearReq = helpRequestsSince(unknownClearIndex, '/api/v1/help/search');
    evidence.sections.unknownScopedSearchClear = { ui: unknownClearedUi, requests: unknownClearReq.map((r) => r.query) };
    check('clearScopeFromScopedEmptyResultsRestoresUnscopedRows', unknownClearReq.length === 1 && unknownClearReq[0].params.q === 'admin' && !('helpId' in unknownClearReq[0].params) && unknownClearedUi.rows === 3 && unknownClearedUi.scopeBar === false, JSON.stringify(unknownClearedUi));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // =======================================================================
    // G. XSS via a hostile runtime /context payload (live escaping check).
    // =======================================================================
    const realPermCtx = await page.evaluate(async () => (await (await fetch('/api/v1/help/context?helpId=settings.permissions.mode&locale=en')).json()));
    const evilMarkup = '<img src=x onerror="window.__w699Xss=1">Evil Article';
    const evilHeading = '<script>window.__w699Xss=2</script>Evil Heading';
    const evilText = '<b onmouseover="window.__w699Xss=3">Evil Body</b>';
    const evilLink = 'evil#"><img src=x onerror="window.__w699Xss=4">';
    const evilContext = JSON.parse(JSON.stringify(realPermCtx));
    evilContext.matches[0].articleTitle = evilMarkup;
    evilContext.matches[0].section.heading = evilHeading;
    evilContext.matches[0].section.text = evilText;
    evilContext.matches[0].deepLink = evilLink;
    let evilContextCalls = 0;
    const evilContextRoute = async (route) => {
      if (new URL(route.request().url()).pathname === '/api/v1/help/context' && evilContextCalls === 0) {
        evilContextCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(evilContext) });
      }
      return route.continue();
    };
    await page.route('**/api/v1/help/context*', evilContextRoute);
    await page.locator('#v3-composer .help-q[data-help-trigger="settings.permissions.mode"]').first().click();
    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
    await sleep(160);
    const xssUi = await page.evaluate(() => {
      const resolved = document.querySelector('.help-context-resolved');
      const title = resolved ? resolved.querySelector('.help-context-article-title') : null;
      const heading = resolved ? resolved.querySelector('.help-context-section-heading') : null;
      const text = resolved ? resolved.querySelector('.help-context-section-text') : null;
      const link = document.querySelector('[data-help-context-article]');
      return {
        xssFlag: typeof window.__w699Xss === 'undefined' ? null : window.__w699Xss,
        imgCount: document.querySelectorAll('#v3-help-center img, #v3-help-center script').length,
        articleTitleText: title ? title.textContent : null,
        headingText: heading ? heading.textContent : null,
        sectionText: text ? text.textContent : null,
        deepLinkAttr: resolved ? resolved.getAttribute('data-help-context-deeplink') : null,
        linkAttr: link ? link.getAttribute('data-help-context-article') : null,
        resolvedExists: Boolean(resolved),
      };
    });
    evidence.sections.xssContextPayload = xssUi;
    check('hostileContextPayloadIsFullyEscapedAndNeverExecutes', evilContextCalls === 1 && xssUi.xssFlag === null && xssUi.imgCount === 0 && xssUi.articleTitleText === evilMarkup && xssUi.headingText === evilHeading && xssUi.sectionText === evilText && xssUi.deepLinkAttr === evilLink && xssUi.linkAttr === evilLink, JSON.stringify(xssUi));
    await shot('xss-context-payload-escaped');
    await page.unroute('**/api/v1/help/context*', evilContextRoute);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // =======================================================================
    // H. Keyboard: Tab order/wrap inside the dialog, then Escape focus return.
    // =======================================================================
    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('[data-settings-section="permissions"]', { state: 'visible', timeout: 15000 });
    await page.waitForSelector(`[data-help-trigger="${HELP_ID_SETTINGS}"]`, { state: 'visible', timeout: 15000 });
    await sleep(300);
    await page.locator(`[data-help-trigger="${HELP_ID_SETTINGS}"]`).first().click();
    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
    await sleep(150);

    const tabSetup = await page.evaluate(() => {
      const dialog = document.querySelector('#v3-help-center .help-dialog');
      const sel = 'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      const list = [...dialog.querySelectorAll(sel)].filter((el) => (typeof el.getClientRects === 'function' ? el.getClientRects().length > 0 : true));
      list.forEach((el, i) => el.setAttribute('data-audit-tab', String(i)));
      return { count: list.length, labels: list.map((el, i) => ({ i, tag: el.tagName, id: el.id || null, text: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48), trigger: el.getAttribute('data-help-trigger'), scopeClear: el.hasAttribute('data-help-scope-clear') })) };
    });
    const tabPresses = [];
    for (let i = 0; i < tabSetup.count + 2; i += 1) {
      await page.keyboard.press('Tab');
      tabPresses.push(await page.evaluate(() => { const a = document.activeElement; const dialog = document.querySelector('#v3-help-center .help-dialog'); return { idx: a && a.hasAttribute('data-audit-tab') ? Number(a.getAttribute('data-audit-tab')) : null, inDialog: Boolean(a && dialog && dialog.contains(a)), tag: a ? a.tagName : null, id: a ? a.id || null : null }; }));
    }
    const allTabInDialog = tabPresses.every((p) => p.inDialog === true && p.idx !== null);
    const tabIndices = tabPresses.map((p) => p.idx);
    const wrapsForward = tabIndices.some((v, i) => i > 0 && tabIndices[i - 1] === tabSetup.count - 1 && v === 0);
    const coversAllStops = new Set(tabIndices).size === tabSetup.count;
    await page.keyboard.press('Shift+Tab');
    const shiftTab = await page.evaluate(() => { const a = document.activeElement; return { idx: a && a.hasAttribute('data-audit-tab') ? Number(a.getAttribute('data-audit-tab')) : null, inDialog: Boolean(a && a.closest('#v3-help-center .help-dialog')), tag: a ? a.tagName : null }; });
    await page.evaluate(() => { const el = document.querySelector('#v3-help-center [data-audit-tab="0"]'); if (el) el.focus(); });
    await page.keyboard.press('Shift+Tab');
    const shiftTabWrap = await page.evaluate(() => { const a = document.activeElement; return { idx: a && a.hasAttribute('data-audit-tab') ? Number(a.getAttribute('data-audit-tab')) : null, inDialog: Boolean(a && a.closest('#v3-help-center .help-dialog')), tag: a ? a.tagName : null }; });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(250);
    const afterKeyboardEscape = await page.evaluate(() => { const a = document.activeElement; return { trigger: a ? a.getAttribute('data-help-trigger') : null, inDialog: Boolean(a && a.closest('#v3-help-center')) }; });
    evidence.sections.keyboard = { tabSetup, tabPresses, wrapsForward, coversAllStops, shiftTab, shiftTabWrap, afterKeyboardEscape };
    check('tabOrderStaysInsideTheDialogCoversEveryStopAndWraps', allTabInDialog && tabSetup.count >= 8 && coversAllStops && wrapsForward, JSON.stringify({ count: tabSetup.count, indices: tabIndices, wrapsForward, coversAllStops }));
    check('shiftTabStepsBackwardsAndWrapsFromFirstToLastInsideDialog', shiftTab.inDialog === true && shiftTab.idx === tabSetup.count - 2 && shiftTabWrap.inDialog === true && shiftTabWrap.idx === tabSetup.count - 1, JSON.stringify({ shiftTab, shiftTabWrap, count: tabSetup.count }));
    check('escapeAfterKeyboardTabCycleReturnsFocusToSettingsTrigger', afterKeyboardEscape.trigger === HELP_ID_SETTINGS && afterKeyboardEscape.inDialog === false, JSON.stringify(afterKeyboardEscape));

    // =======================================================================
    // I. Arabic RTL desktop, 390x844 mobile light + dark (overflow/clipping),
    //    localized context + scoped search.
    // =======================================================================
    await page.locator('#v3-quick-locale').click();
    await waitUntil(async () => await page.evaluate(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'), { timeout: 10000, label: 'Arabic locale + rtl document direction' });
    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('[data-settings-section="permissions"]', { state: 'visible', timeout: 15000 });
    await page.waitForSelector(`[data-help-trigger="${HELP_ID_SETTINGS}"]`, { state: 'visible', timeout: 15000 });
    await sleep(400);
    const arCtxExpected = await page.evaluate(async (helpId) => (await (await fetch(`/api/v1/help/context?helpId=${encodeURIComponent(helpId)}&locale=ar&screen=settings`)).json()), HELP_ID_SETTINGS);
    const arOpenIndex = helpRequests.length;
    await page.locator(`[data-help-trigger="${HELP_ID_SETTINGS}"]`).first().click();
    await page.waitForSelector('.help-context[data-help-context-state="ready"]', { state: 'visible', timeout: 15000 });
    await sleep(150);
    const arCtxUi = await readContextUi();
    evidence.sections.arabicContext = arCtxUi;
    const arCtxReqs = helpRequestsSince(arOpenIndex, '/api/v1/help/context');
    const pureAr = answerContextualHelp({ helpId: HELP_ID_SETTINGS, locale: 'ar' });
    check('arabicContextRequestIsLocalizedAndScreenScoped', arCtxReqs.length === 1 && arCtxReqs[0].params.helpId === HELP_ID_SETTINGS && arCtxReqs[0].params.locale === 'ar' && arCtxReqs[0].params.screen === 'settings', JSON.stringify(arCtxReqs.map((r) => r.query)));
    check('arabicContextIsRtlLocalizedFromRuntimeSource', arCtxUi.dialog && arCtxUi.dialog.hostDir === 'rtl' && arCtxUi.dialog.hostLang === 'ar' && arCtxUi.heading === pureAr.title && arCtxUi.resolved && arCtxUi.resolved.sectionHeading === arCtxExpected.matches[0].section.heading && arCtxUi.resolved.sectionText === arCtxExpected.matches[0].section.text && arCtxUi.resolved.articleTitle === arCtxExpected.matches[0].articleTitle && arCtxUi.resolved.deepLinkAttr === arCtxExpected.matches[0].deepLink && /[\u0600-\u06FF]/.test(arCtxUi.heading || ''), JSON.stringify({ heading: arCtxUi.heading, dir: arCtxUi.dialog && arCtxUi.dialog.hostDir }));
    check('arabicContextDirectionalAttributesAndLocalizedScopeNames', arCtxUi.resolved && arCtxUi.resolved.headingDir === 'auto' && arCtxUi.resolved.textDir === 'auto' && arCtxUi.scope && arCtxUi.scope.ariaLabel === 'النطاق' && arCtxUi.scope.clearText === 'ابحث في كل المساعدة' && arCtxUi.scope.direction === 'rtl' && arCtxUi.scope.codeDirs.every((d) => d === 'ltr') && /البحث محصور في هذا السياق/.test(arCtxUi.scope.text), JSON.stringify({ scopeDir: arCtxUi.scope && arCtxUi.scope.direction, label: arCtxUi.scope && arCtxUi.scope.ariaLabel, dirs: arCtxUi.scope && arCtxUi.scope.codeDirs }));
    check('arabicContextAnnouncementIsLocalizedInPoliteLiveRegion', arCtxUi.announce && arCtxUi.announce.role === 'status' && arCtxUi.announce.live === 'polite' && /[\u0600-\u06FF]/.test(arCtxUi.announce.text) && arCtxUi.announce.text.includes(arCtxExpected.matches[0].section.heading), JSON.stringify(arCtxUi.announce));
    const arDesktopLayout = await measureLayout();
    evidence.sections.arabicDesktopLayout = arDesktopLayout;
    check('arabicRtlDesktopHasNoHorizontalOverflowOrClipping', layoutOk(arDesktopLayout), JSON.stringify({ doc: arDesktopLayout.doc, offenders: arDesktopLayout.offenderCount, clipped: arDesktopLayout.clippedCount }));
    await shot('context-ar-rtl-desktop');

    // 390x844 mobile light, Arabic RTL contextual.
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const arMobileCtxLayout = await measureLayout();
    evidence.sections.mobileArContextual = arMobileCtxLayout;
    check('arabicRtlContextualAt390LightHasNoHorizontalOverflowOrClipping', layoutOk(arMobileCtxLayout) && arMobileCtxLayout.dialogRect.left >= -1 && arMobileCtxLayout.dialogRect.right <= 391 && arMobileCtxLayout.dialogRect.bottom <= 845, JSON.stringify({ doc: arMobileCtxLayout.doc, dialog: arMobileCtxLayout.dialogRect, offenders: arMobileCtxLayout.offenderCount, clipped: arMobileCtxLayout.clippedCount }));
    await shot('context-ar-rtl-mobile-390-light');

    // Scoped search in Arabic at 390.
    const arScopedExpected = await page.evaluate(async () => (await (await fetch('/api/v1/help/search?q=admin&locale=ar&limit=8&helpId=settings.permissions.full-admin&screen=settings')).json()));
    const arSearchIndex = helpRequests.length;
    await page.locator('#v3-help-search').fill('admin');
    await page.waitForSelector('[data-help-results]', { state: 'visible', timeout: 10000 });
    await waitUntil(async () => (await page.locator('[data-help-results]').getAttribute('data-help-total').catch(() => null)) === String(arScopedExpected.total), { timeout: 8000, label: 'arabic scoped search total' });
    await sleep(120);
    const arSearchUi = await page.evaluate(() => {
      const box = document.querySelector('[data-help-results]');
      return { total: Number(box.getAttribute('data-help-total')), rows: box.querySelectorAll('.help-result').length, titles: [...box.querySelectorAll('.help-result-title')].map((b) => b.textContent), links: [...box.querySelectorAll('.help-result-title')].map((b) => b.getAttribute('data-help-article')), scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), text: box.innerText.slice(0, 300), announce: (document.getElementById('v3-help-announce') || {}).textContent || '' };
    });
    const arSearchReq = helpRequestsSince(arSearchIndex, '/api/v1/help/search');
    evidence.sections.arabicScopedSearch = { ui: arSearchUi, requests: arSearchReq.map((r) => r.query), expectedTitles: arScopedExpected.results.map((r) => r.title) };
    check('arabicScopedSearchSendsBothScopeParamsAndRendersLocalizedRuntimeRows', arSearchReq.length === 1 && arSearchReq[0].params.helpId === HELP_ID_SETTINGS && arSearchReq[0].params.screen === 'settings' && arSearchReq[0].params.locale === 'ar' && arSearchUi.total === arScopedExpected.total && arSearchUi.rows === arScopedExpected.results.length && arSearchUi.titles.join('|') === arScopedExpected.results.map((r) => r.title).join('|') && arSearchUi.links.join('|') === arScopedExpected.results.map((r) => r.deepLink).join('|') && arSearchUi.scopeBar, JSON.stringify(arSearchUi));
    const arMobileSearchLayout = await measureLayout();
    evidence.sections.mobileArScopedSearch = arMobileSearchLayout;
    check('arabicRtlScopedSearchAt390LightHasNoHorizontalOverflowOrClipping', layoutOk(arMobileSearchLayout), JSON.stringify({ doc: arMobileSearchLayout.doc, dialog: arMobileSearchLayout.dialogRect, content: arMobileSearchLayout.content, scope: arMobileSearchLayout.scope, offenders: arMobileSearchLayout.offenderCount, clipped: arMobileSearchLayout.clippedCount }));
    await shot('scoped-search-ar-rtl-mobile-390-light');

    // Dark theme at 390: same content, different surface, still no overflow.
    const lightDialogBg = await page.evaluate(() => getComputedStyle(document.querySelector('.help-dialog')).backgroundColor);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(300);
    const darkUi = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, dialogBg: getComputedStyle(document.querySelector('.help-dialog')).backgroundColor, text: getComputedStyle(document.querySelector('.help-dialog')).color }));
    const arMobileDarkLayout = await measureLayout();
    evidence.sections.mobileArDark = { lightDialogBg, ...darkUi, layout: arMobileDarkLayout };
    check('darkThemeChangesSurfaceTokenAndStillHasNoOverflowOrClippingAt390', darkUi.theme === 'dark' && darkUi.dialogBg !== lightDialogBg && layoutOk(arMobileDarkLayout), JSON.stringify({ lightDialogBg, darkDialogBg: darkUi.dialogBg, offenders: arMobileDarkLayout.offenderCount, clipped: arMobileDarkLayout.clippedCount }));
    await shot('scoped-search-ar-rtl-mobile-390-dark');
    // Honesty stays red/unreviewed in dark + Arabic too.
    const arHonesty = await page.evaluate(() => { const el = document.getElementById('v3-help-honesty'); return { reviewed: el.getAttribute('data-help-reviewed'), pending: el.getAttribute('data-help-pending-review'), coverage: el.getAttribute('data-help-coverage'), offline: el.getAttribute('data-help-offline-packaged'), text: el.innerText.slice(0, 160) }; });
    evidence.sections.arabicDarkHonesty = arHonesty;
    check('arabicDarkHonestyStillReviewedFalse18PendingRedNotPackaged', arHonesty.reviewed === 'false' && arHonesty.pending === '18' && arHonesty.coverage === 'red' && arHonesty.offline === 'false', JSON.stringify(arHonesty));

    await page.keyboard.press('Escape');
    await page.waitForSelector('#v3-help-center', { state: 'hidden', timeout: 5000 });
    await sleep(200);

    // =======================================================================
    // J. Global guarantees: no external origin, only GET help traffic, no
    //    uncaught page error, no DOM external references in Help.
    // =======================================================================
    const helpMethods = [...new Set(helpRequests.map((r) => r.method))];
    const seenPaths = [...new Set(helpRequests.map((r) => r.path))].sort();
    evidence.helpRequestIndex = { total: helpRequests.length, methods: helpMethods, paths: seenPaths, contextRequests: helpRequests.filter((r) => r.path === '/api/v1/help/context').length, searchRequests: helpRequests.filter((r) => r.path === '/api/v1/help/search').length };
    check('onlyGetHelpTrafficAndAllFiveReadOnlyHelpPathsExercised', helpRequests.length > 0 && helpMethods.length === 1 && helpMethods[0] === 'GET' && ['/api/v1/help/article', '/api/v1/help/bundle', '/api/v1/help/context', '/api/v1/help/search', '/api/v1/help/status'].every((p) => seenPaths.includes(p)), JSON.stringify(evidence.helpRequestIndex));
    check('noExternalOriginsContactedDuringTheWholeAudit', externalRequests.length === 0, JSON.stringify(externalRequests.slice(0, 5)));
    check('noMutatingRequestsAfterHelpUsageStarted', evidence.mutatingRequestsAfterHelpStart.length === 0, JSON.stringify(evidence.mutatingRequestsAfterHelpStart.slice(0, 8)));
    check('zeroUncaughtPageErrors', evidence.diagnostics.pageErrors.length === 0, JSON.stringify(evidence.diagnostics.pageErrors.slice(0, 3)));
    evidence.diagnostics.unexpectedConsoleErrors = evidence.diagnostics.consoleErrors.filter((line) => !/status of (503|401|403)/.test(line) && !/Failed to load resource/.test(line));
    check('noUnexpectedConsoleErrors', evidence.diagnostics.unexpectedConsoleErrors.length === 0, JSON.stringify(evidence.diagnostics.unexpectedConsoleErrors.slice(0, 5)));
    check('helpCenterClearedFromDomAfterFinalClose', await page.evaluate(() => document.getElementById('v3-help-center').innerHTML.length === 0));

    // =======================================================================
    // K. Extra invalid-scope edge: a whitespace-only #help-id= can never
    //    fail closed (observed: stuck loading, no request, no retry).
    // =======================================================================
    const blankHashUrl = `${chatUrl}&audit=blank#help-id=%20%20`;
    const ctxBeforeBlank = helpRequests.filter((r) => r.path === '/api/v1/help/context').length;
    await page.goto(blankHashUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-help-center:not([hidden]) .help-context', { state: 'visible', timeout: 30000 });
    await sleep(1500);
    const blankHashUi = await page.evaluate(() => {
      const ctx = document.querySelector('.help-context');
      return { state: ctx ? ctx.getAttribute('data-help-context-state') : null, heading: (document.getElementById('help-context-title') || {}).textContent || '', loadingNote: (document.querySelector('[data-help-context-loading="1"]') || {}).textContent || '', scopeBar: Boolean(document.querySelector('[data-help-scope="1"]')), retryButton: Boolean(document.querySelector('[data-help-retry-context]')), errorBlock: Boolean(document.querySelector('[data-help-context-error]')), clearButton: Boolean(document.querySelector('.help-context [data-help-scope-clear]')), activeId: document.activeElement ? document.activeElement.id || null : null };
    });
    const ctxAfterBlank = helpRequests.filter((r) => r.path === '/api/v1/help/context').length;
    evidence.sections.blankHashHelpId = { ...blankHashUi, contextRequestsDelta: ctxAfterBlank - ctxBeforeBlank };
    if (blankHashUi.state === 'loading' && ctxAfterBlank === ctxBeforeBlank && !blankHashUi.errorBlock) {
      addFinding({
        id: 'W699-SCOPE-AUDIT-F3', severity: 'low', area: 'invalid (whitespace-only) #help-id= never resolves',
        title: 'A whitespace-only #help-id= lands in a permanent contextual "loading" state with no request, no error and no Retry',
        detail: `Opening ${chatUrl}&audit=blank#help-id=%20%20 left data-help-context-state="loading" after 1.5 s, with the loading note "${blankHashUi.loadingNote}", no scope bar, no error and no Retry; no /api/v1/help/context request was made (delta ${ctxAfterBlank - ctxBeforeBlank}). helpScopeForHelpId trims a blank id to null, anyway openHelpCenter set contextLoading=true, and loadHelpContext's trimmed empty id returns before issuing a request or clearing the loading flag.`,
        observed: { ...blankHashUi, contextRequestsDelta: ctxAfterBlank - ctxBeforeBlank },
        lineRefs: ['apps/local-runtime/src/v3-client.js:32822 (openHelpCenter sets contextLoading=true for any truthy helpId)', 'apps/local-runtime/src/v3-client.js:32521-32525 (loadHelpContext: const id=trim(); if(!id) return before loading reset)', 'apps/local-runtime/src/v3-client.js:31917-31920 (helpScopeForHelpId trims a blank id to null)'],
        expected: 'A supplied-but-invalid (blank) scope should fail closed with an explicit invalid/empty state and a recovery action (like the invalid scope echo), never a stranded loading state.',
        remedy: 'In openHelpCenter (or loadHelpContext), trim-and-validate the helpId before setting contextLoading; for a blank value render the invalid-scope error with clear-scope, or ignore the hash open entirely.',
      });
    }
    check('blankHashHelpIdObservationRecorded', blankHashUi.state !== null, JSON.stringify(blankHashUi));

    evidence.ok = true;
  } catch (error) {
    evidence.error = { message: String((error && error.message) || error).slice(0, 3000), stack: String((error && error.stack) || '').slice(0, 5000) };
    throw error;
  } finally {
    try { if (page && !page.isClosed()) await page.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.helpRequestIndex = { total: helpRequests.length, methods: [...new Set(helpRequests.map((r) => r.method))], paths: [...new Set(helpRequests.map((r) => r.path))].sort(), contextRequests: helpRequests.filter((r) => r.path === '/api/v1/help/context').length, searchRequests: helpRequests.filter((r) => r.path === '/api/v1/help/search').length };
    evidence.screenshots = screenshots;
    evidence.counts = { checks: checkLog.length, passed: checkLog.filter((c) => c.ok).length, failed: checkLog.filter((c) => !c.ok).length, findings: findings.length, screenshots: screenshots.length, helpRequests: helpRequests.length };
    evidence.findingsBySeverity = findings.reduce((acc, f) => { acc[f.severity] = (acc[f.severity] || 0) + 1; return acc; }, {});
    evidence.verdict = evidence.error ? 'FAIL' : (findings.length ? 'PASS_WITH_FINDINGS' : 'PASS');
    evidence.summary = {
      verdict: evidence.verdict,
      checks: evidence.counts.checks, passed: evidence.counts.passed,
      findings: findings.length, bySeverity: evidence.findingsBySeverity,
      note: 'A node:test pass means the audit ran to completion; read evidence.verdict and evidence.findings. PASS_WITH_FINDINGS is not a product green light: Help stays reviewed:false, 18 pending, coverage red. No human/screen-reader certification.',
    };
    evidence.limits = [
      'Headless Chromium only: automated DOM/computed-style/keyboard evidence. No physical screen reader (VoiceOver/NVDA) announcement test, no native WKWebView, no physical device, no axe-core/WCAG conformance certification.',
      'Arabic and mobile checks cover the w695-added contextual card, scope bar and scoped search; translation completeness and full WCAG 2.5.8 spacing-exception evaluation are out of scope.',
      '503 and scope-echo faults are injected by intercepting the real /api/v1/help/* requests in the browser; the real owner-gate and helper auth boundaries are covered by existing Help runtime tests.',
      'XSS is exercised by intercepting a real /context payload plus a hostile #help-id= hash; a full fuzz of every escaped field remains covered by the existing w695 VM scope test (HELP-SCOPE-08).',
      'Synthetic fixture only: one project row in a temp SQLite DB, a gated loopback test IdP owner, scheduler off; no goal/prompt/queue seeded, no real account, model, network, deploy, credential, Keychain or live data.',
      'Help content is the unreviewed baseline: reviewed:false, 18 critical articles pending review, coverage red, offlinePackaged:false. This audit does not certify review readiness.',
      'Verdict PASS/PASS_WITH_FINDINGS/FAIL is about the w695 scope-wiring audit only; any finding above is reported to the Lead and was not fixed in product code.',
    ];
    evidence.tests = {
      file: 'apps/local-runtime/test/v10-help-ui-scope-independent-live-audit.test.js',
      optIn: RUN_LIVE,
      defaultRun: 'static W699-SCOPE-STATIC facts test runs; live Chromium audit is skipped unless SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1',
      thisRun: RUN_LIVE ? 'live Chromium audit (SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1)' : 'not run',
    };

    let serialized = JSON.stringify(evidence, null, 2);
    if (ownerSessionCookie && serialized.includes(ownerSessionCookie)) serialized = serialized.split(ownerSessionCookie).join('[redacted-session-cookie]');
    if (serialized.includes(CLIENT_SECRET)) serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-secret]');
    if (RUN_LIVE) {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    }
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    if (RUN_LIVE) t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
