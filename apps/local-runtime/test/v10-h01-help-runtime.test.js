// V10 H01/H06/H08 — read-only local help runtime HTTP wiring tests (SW-324).
//
// Real createApp + real Hono routes + in-memory SQLite; the ONE help source is
// the merged repo docs/help/shall-help.v1.json. Owner, signed-out and non-owner
// sessions are minted server-side from the DB (no network, no IdP fetch).
// Synthetic accounts only. No writes to repo files: corruption tests use temp
// copies of the source.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import {
  createHelpRuntime,
  registerHelpRoutes,
  DEFAULT_HELP_SOURCE_PATH,
  HELP_SOURCE_RELATIVE_PATH,
  HELP_RUNTIME_LIMITS,
  HELP_RUNTIME_ROUTES,
} from '../src/helpRuntime.js';
import { buildHelpIndex, searchHelp, getHelpArticle } from '../../../packages/shall-product/src/helpCenter.js';
import { buildHelpBundle, validateHelpBundle } from '../../../packages/shall-product/src/helpBundle.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const SOURCE = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
const INDEX = buildHelpIndex(SOURCE);
const BUNDLE = buildHelpBundle(SOURCE);
const VALIDATION = validateHelpBundle(BUNDLE, { source: SOURCE });
const SOURCE_TEXT = readFileSync(SOURCE_PATH, 'utf8');
const HELP_ROUTES = Object.freeze([
  '/api/v1/help',
  '/api/v1/help/status',
  '/api/v1/help/bundle?locale=en',
  '/api/v1/help/search?q=restore%20backup&locale=en',
  '/api/v1/help/article?slug=home-and-chat&locale=en',
  '/api/v1/help/manifest',
  '/api/v1/help/assets',
]);

// ---------------------------------------------------------------------------
// Env + app helpers. Legacy tests run with auth unconfigured (implicit single
// local owner); the auth test sets a valid Google client config so the w67
// session gate is active, then mints DB-backed session cookies.
// ---------------------------------------------------------------------------

const ENV_KEYS = Object.freeze([
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
]);

const GOOGLE_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: '1234567890-w324help.apps.googleusercontent.com',
  SHALL_GOOGLE_CLIENT_SECRET: 'w324-help-test-only-client-secret',
  SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43240/api/v1/auth/google/callback',
});

async function withEnv(overrides, run) {
  const keys = [...new Set([...ENV_KEYS, ...Object.keys(overrides)])];
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  try {
    for (const key of keys) {
      const value = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function createRuntime(extra = {}) {
  return createApp({
    dbPath: ':memory:', autoStartScheduler: false,
    pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, ...extra,
  });
}

async function call(runtime, path, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, text, headers: res.headers };
}

function ownerCookie(runtime) {
  return `shall_web_session=${runtime.accountMigration.createSessionForUser({ userId: runtime.bootstrap.owner.id }).token}`;
}

function addNonOwner(runtime) {
  const owner = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const membership = runtime.db.prepare('SELECT org_id FROM org_members WHERE user_id = ? ORDER BY org_id LIMIT 1')
    .get(runtime.bootstrap.owner.id);
  assert.ok(owner && membership, 'bootstrap owner tenant/org fixture must exist');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w324_other', owner.tenant_id, 'w324-other@example.invalid', 'W324 Other User', 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(membership.org_id, 'u_w324_other', 'engineer');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w324_other_owner', owner.tenant_id, 'w324-other-owner@example.invalid', 'W324 Other Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(membership.org_id, 'u_w324_other_owner', 'org_owner');
  runtime.accountMigration.ensureAccountForUser('u_w324_other');
  return {
    cookie: `shall_web_session=${runtime.accountMigration.createSessionForUser({ userId: 'u_w324_other' }).token}`,
  };
}

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'shall-help-runtime-'));
}

// ---------------------------------------------------------------------------
// 1. Module-relative source path + honest status metadata.
// ---------------------------------------------------------------------------

test('help source path is absolute and module-relative; status reports unreviewed red coverage honestly', async () => {
  assert.equal(path.isAbsolute(DEFAULT_HELP_SOURCE_PATH), true);
  assert.equal(DEFAULT_HELP_SOURCE_PATH, SOURCE_PATH, 'default source must resolve to <repo>/docs/help/shall-help.v1.json');
  assert.equal(HELP_SOURCE_RELATIVE_PATH, 'docs/help/shall-help.v1.json');
  assert.equal(VALIDATION.ok, true, 'baseline bundle must validate (warnings allowed)');
  assert.equal(VALIDATION.warnings.length, 20);
  assert.equal(VALIDATION.releaseReady, false);
  assert.equal(SOURCE.reviewed, false);
  assert.equal(SOURCE.reviewQueue.pendingCounts.criticalArticles, 18);

  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      assert.equal(runtime.helpRuntime.sourcePath, DEFAULT_HELP_SOURCE_PATH);
      const first = await call(runtime, '/api/v1/help/status');
      assert.equal(first.status, 200, first.text);
      const s = first.data;
      assert.equal(s.schema, 'shall.help.runtime.status.v1');
      assert.equal(s.available, true);
      assert.equal(s.ok, true);
      assert.equal(s.readOnly, true);
      assert.equal(s.noAction, true);
      assert.equal(s.writes, false);
      assert.equal(s.network, false);
      assert.equal(s.reviewed, false);
      assert.equal(s.coverageStatus, 'red');
      assert.equal(s.coverageOk, false);
      assert.equal(s.pendingReview, 18);
      assert.equal(s.pendingReviewArticles, 29);
      assert.equal(s.releaseReady, false);
      assert.equal(s.offlinePackaged, false);
      assert.equal(s.packaged, false);
      assert.equal(s.generatedBundleHash, BUNDLE.manifest.exportDigest);
      assert.equal(s.sourceHash, BUNDLE.manifest.sourceHash);
      assert.equal(s.sourceVersion, SOURCE.version);
      assert.equal(s.bundleVersion, BUNDLE.version);
      assert.equal(s.bundle.exportDigest, BUNDLE.manifest.exportDigest);
      assert.equal(s.validation.ok, true);
      assert.equal(s.validation.failures, 0);
      assert.equal(s.validation.warnings, 20);
      assert.equal(s.validation.coverageOk, false);
      assert.equal(s.validation.reviewReady, false);
      assert.equal(s.validation.releaseReady, false);
      assert.equal(s.coverage.status, 'red');
      assert.equal(s.coverage.ok, false);
      assert.equal(s.review.reviewed, false);
      assert.deepEqual(s.locales, ['ar', 'en']);
      assert.equal(s.defaultLocale, 'en');
      assert.deepEqual(s.limits, { ...HELP_RUNTIME_LIMITS });
      assert.ok(Array.isArray(s.routes) && s.routes.every((route) => route.method === 'GET'));
      assert.equal(s.cache.mode, 'in-memory-process');
      assert.equal(s.cache.ttlMs, null);
      assert.equal(s.cache.sourceWatch, false);
      assert.equal(s.cache.loadCount, 1);
      assert.ok(Array.isArray(s.cache.invalidatesOn) && s.cache.invalidatesOn.includes('process-restart'));

      // Second request is served from the same cache (no reload / no rebuild).
      const second = await call(runtime, '/api/v1/help/status');
      assert.equal(second.status, 200);
      assert.equal(second.data.cache.loadCount, 1);
      assert.equal(second.data.cache.loadedAt, s.cache.loadedAt);
      assert.equal(second.data.generatedBundleHash, s.generatedBundleHash);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 2. Search uses the pure helpCenter core: identical results and top ranks.
// ---------------------------------------------------------------------------

test('search route returns pure helpCenter results, ranks, filters and limits', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const queries = [
        ['restore backup', 'en'],
        ['ازاي أوقف الوكيل؟', 'ar'],
        ['revoke device', 'en'],
        ['الفرق بين ستير وكيو', 'ar'],
        ['queue', 'en'],
      ];
      for (const [q, locale] of queries) {
        const expected = searchHelp(INDEX, q, { locale });
        const response = await call(runtime, `/api/v1/help/search?q=${encodeURIComponent(q)}&locale=${locale}`);
        assert.equal(response.status, 200, response.text);
        assert.deepEqual(response.data.results, expected.results, `results must match pure helpCenter for ${q}`);
        assert.deepEqual(response.data.results.map((row) => row.rank), expected.results.map((row) => row.rank));
        assert.equal(response.data.total, expected.total);
        assert.equal(response.data.locale, expected.locale);
        assert.equal(response.data.requestedLocale, expected.requestedLocale);
        assert.deepEqual(response.data.fallback, expected.fallback);
        assert.equal(response.data.limit, expected.limit);
        assert.equal(response.data.meta.reviewed, false);
        assert.equal(response.data.meta.coverageStatus, 'red');
        assert.equal(response.data.meta.pendingReview, 18);
        assert.equal(response.data.meta.generatedBundleHash, BUNDLE.manifest.exportDigest);
      }

      // Explicit category filter + clamped limit (same semantics as pure search).
      const filteredExpected = searchHelp(INDEX, 'backup', { locale: 'en', category: 'data-and-recovery', limit: '5' });
      const filtered = await call(runtime, '/api/v1/help/search?q=backup&locale=en&category=data-and-recovery&limit=5');
      assert.equal(filtered.status, 200);
      assert.deepEqual(filtered.data.results, filteredExpected.results);
      assert.equal(filtered.data.filter.category, 'data-and-recovery');
      assert.equal(filtered.data.results.length, filteredExpected.results.length);
      assert.ok(filtered.data.results.length > 0);
      assert.ok(filtered.data.results.every((row) => row.category === 'data-and-recovery'));

      const maxExpected = searchHelp(INDEX, 'backup', { locale: 'en', limit: '100' });
      const maxResponse = await call(runtime, '/api/v1/help/search?q=backup&locale=en&limit=100');
      assert.equal(maxResponse.status, 200);
      assert.equal(maxResponse.data.limit, 50);
      assert.equal(maxResponse.data.limit, maxExpected.limit);
      assert.deepEqual(maxResponse.data.results, maxExpected.results);

      // Empty query behaves exactly like the pure core's recovery/empty result.
      const emptyExpected = searchHelp(INDEX, '', { locale: 'en' });
      const empty = await call(runtime, '/api/v1/help/search?locale=en');
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.data.results, emptyExpected.results);
      assert.equal(empty.data.total, 0);
      assert.deepEqual(empty.data.recovery, emptyExpected.recovery);

      // Unknown locale falls back explicitly, exactly as the pure core reports.
      const fallbackExpected = searchHelp(INDEX, 'restore backup', { locale: 'zz', limit: '3' });
      const fallback = await call(runtime, '/api/v1/help/search?q=restore%20backup&locale=zz&limit=3');
      assert.equal(fallback.status, 200);
      assert.deepEqual(fallback.data.results, fallbackExpected.results);
      assert.equal(fallback.data.fallback.used, true);
      assert.equal(fallback.data.fallback.reason, 'unsupported-locale');
      assert.equal(fallback.data.locale, fallbackExpected.locale);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 3. Article route = pure getHelpArticle; deep links, fallback, 400/404.
// ---------------------------------------------------------------------------

test('article route returns pure helpCenter articles with explicit translation fallback and 400/404 errors', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const expectedEn = getHelpArticle(INDEX, 'home-and-chat', 'en');
      const en = await call(runtime, '/api/v1/help/article?slug=home-and-chat&locale=en');
      assert.equal(en.status, 200, en.text);
      const { meta: enMeta, ...enArticle } = en.data;
      assert.deepEqual(enArticle, expectedEn);
      assert.equal(enMeta.reviewed, false);
      assert.equal(enMeta.pendingReview, 18);
      assert.equal(enMeta.generatedBundleHash, BUNDLE.manifest.exportDigest);

      const expectedAr = getHelpArticle(INDEX, 'home-and-chat', 'ar');
      const ar = await call(runtime, '/api/v1/help/article?slug=home-and-chat&locale=ar');
      assert.equal(ar.status, 200);
      const { meta: _arMeta, ...arArticle } = ar.data;
      assert.deepEqual(arArticle, expectedAr);
      assert.equal(arArticle.locale, 'ar');

      // `id` and `ref` are accepted aliases for the same lookup (pure accepts both).
      const byId = await call(runtime, `/api/v1/help/article?id=${expectedEn.articleId}&locale=en`);
      assert.equal(byId.status, 200);
      assert.deepEqual(byId.data.articleId, expectedEn.articleId);
      assert.deepEqual(byId.data.slug, expectedEn.slug);

      // Unsupported locale: explicit fallback object (never silent).
      const fallbackExpected = getHelpArticle(INDEX, 'home-and-chat', 'zz');
      const fallback = await call(runtime, '/api/v1/help/article?slug=home-and-chat&locale=zz');
      assert.equal(fallback.status, 200);
      assert.deepEqual(fallback.data.translationFallback, fallbackExpected.translationFallback);
      assert.equal(fallback.data.translationFallback.used, true);
      assert.equal(fallback.data.translationFallback.reason, 'unsupported-locale');
      assert.equal(fallback.data.locale, fallbackExpected.locale);

      const missingSlug = await call(runtime, '/api/v1/help/article?locale=en');
      assert.equal(missingSlug.status, 400);
      assert.equal(missingSlug.data.code, 'help/invalid-request');

      const notFound = await call(runtime, '/api/v1/help/article?slug=no-such-article&locale=en');
      assert.equal(notFound.status, 404);
      assert.equal(notFound.data.code, 'help/not-found');
      assert.equal(notFound.data.meta.reviewed, false);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 4. Bundle / manifest / assets / index are read-only views of the same bundle.
// ---------------------------------------------------------------------------

test('bundle, manifest, assets and index routes expose the validated locale-scoped bundle without searchIndex', async () => {
  await withEnv({}, async () => {
    const runtime = createRuntime();
    try {
      const en = await call(runtime, '/api/v1/help/bundle?locale=en');
      assert.equal(en.status, 200, en.text);
      assert.equal(en.data.schema, 'shall.help.runtime.bundleView.v1');
      assert.equal(en.data.locale, 'en');
      assert.equal(en.data.fallback.used, false);
      assert.equal(en.data.articles.length, 29);
      assert.equal(en.data.navigation.length, 7);
      assert.deepEqual(en.data.articles, BUNDLE.articles.byLocale.en);
      assert.deepEqual(en.data.navigation, BUNDLE.navigation.byLocale.en);
      assert.equal(en.data.manifest.exportDigest, BUNDLE.manifest.exportDigest);
      assert.equal(en.data.review.reviewed, false);
      assert.equal(en.data.coverage.ok, false);
      assert.equal(en.data.meta.pendingReview, 18);
      assert.equal(en.data.meta.offlinePackaged, false);
      assert.equal('searchIndex' in en.data, false, 'server-side search index is not part of the readable bundle view');
      assert.equal(JSON.stringify(en.data.articles).includes('"documents"'), false);

      const ar = await call(runtime, '/api/v1/help/bundle?locale=ar');
      assert.equal(ar.status, 200);
      assert.equal(ar.data.locale, 'ar');
      assert.equal(ar.data.articles.length, 29);
      assert.deepEqual(ar.data.articles, BUNDLE.articles.byLocale.ar);
      assert.equal(ar.data.localeDirections.ar, 'rtl');

      const defaulted = await call(runtime, '/api/v1/help/bundle');
      assert.equal(defaulted.status, 200);
      assert.equal(defaulted.data.locale, 'en');

      const unsupported = await call(runtime, '/api/v1/help/bundle?locale=zz');
      assert.equal(unsupported.status, 200);
      assert.equal(unsupported.data.locale, 'en');
      assert.equal(unsupported.data.fallback.used, true);
      assert.equal(unsupported.data.fallback.reason, 'unsupported-locale');

      const manifest = await call(runtime, '/api/v1/help/manifest');
      assert.equal(manifest.status, 200);
      assert.equal(manifest.data.schema, 'shall.help.runtime.manifest.v1');
      assert.deepEqual(manifest.data.manifest, BUNDLE.manifest);
      assert.equal(manifest.data.validation.ok, true);
      assert.equal(manifest.data.validation.warnings, 20);
      assert.equal(manifest.data.validation.releaseReady, false);
      assert.equal(manifest.data.meta.generatedBundleHash, BUNDLE.manifest.exportDigest);

      const assets = await call(runtime, '/api/v1/help/assets');
      assert.equal(assets.status, 200);
      assert.deepEqual(assets.data.assets, []);
      assert.deepEqual(assets.data.content, {});
      assert.equal(assets.data.meta.reviewed, false);

      const index = await call(runtime, '/api/v1/help');
      assert.equal(index.status, 200);
      assert.equal(index.data.schema, 'shall.help.runtime.index.v1');
      assert.equal(index.data.readOnly, true);
      assert.equal(index.data.noAction, true);
      assert.deepEqual(index.data.routes, HELP_RUNTIME_ROUTES);
      assert.ok(index.data.routes.every((route) => route.method === 'GET'));
      assert.ok(index.data.routes.every((route) => route.path.startsWith('/api/v1/help')));
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 5. Owner gate: signed out 401, non-owner 403, owner 200; no write methods.
// ---------------------------------------------------------------------------

test('help routes are owner-gated: signed-out 401, invalid session 401, non-owner 403, owner 200; writes denied', async () => {
  await withEnv({ ...GOOGLE_ENV }, async () => {
    const runtime = createRuntime();
    try {
      // No session → 401 for every help route (never a public help API).
      for (const route of HELP_ROUTES) {
        const res = await call(runtime, route);
        assert.equal(res.status, 401, `signed-out ${route}`);
        assert.equal(res.data.code, 'auth/not-signed-in', `signed-out ${route}`);
      }
      const invalid = await call(runtime, '/api/v1/help/status', { cookie: 'shall_web_session=not-a-real-token' });
      assert.equal(invalid.status, 401);
      assert.equal(invalid.data.code, 'session/invalid');

      const owner = ownerCookie(runtime);
      for (const route of HELP_ROUTES) {
        const res = await call(runtime, route, { cookie: owner });
        assert.equal(res.status, 200, `owner ${route}: ${res.text.slice(0, 300)}`);
      }

      const other = addNonOwner(runtime);
      for (const route of HELP_ROUTES) {
        const res = await call(runtime, route, { cookie: other.cookie });
        assert.equal(res.status, 403, `non-owner ${route}`);
        assert.equal(res.data.code, 'authz/forbidden', `non-owner ${route}`);
      }

      // GET-only: there are no write/action methods under /api/v1/help. A
      // signed-in owner gets 403 rather than falling through to any handler.
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await call(runtime, '/api/v1/help/search', { method, cookie: owner, body: {} });
        assert.equal(res.status, 403, `${method} /api/v1/help/search`);
        assert.equal(res.data.code, 'authz/forbidden');
      }
      for (const pathName of ['/api/v1/help/status', '/api/v1/help/article', '/api/v1/help/bundle']) {
        const res = await call(runtime, pathName, { method: 'POST', cookie: owner, body: {} });
        assert.equal(res.status, 403, `POST ${pathName}`);
      }
      // A signed-out write attempt still stops at the session gate (401).
      const signedOutWrite = await call(runtime, '/api/v1/help/search', { method: 'POST', body: { q: 'x' } });
      assert.equal(signedOutWrite.status, 401);

      // Non-owner wrong-method attempt is still forbidden (never executed).
      const otherWrite = await call(runtime, '/api/v1/help/bundle', { method: 'DELETE', cookie: other.cookie });
      assert.equal(otherWrite.status, 403);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 6. Missing / corrupt / validation-failing source → structured 503, no crash.
// ---------------------------------------------------------------------------

test('missing, corrupt and validation-failing help source answer structured 503 without crashing the app', async () => {
  const dir = tempDir();
  try {
    const missingPath = path.join(dir, 'missing-help.json');
    await withEnv({}, async () => {
      // createApp must not throw and must still serve its other routes.
      const runtime = createRuntime({ helpSourcePath: missingPath });
      try {
        for (const route of HELP_ROUTES) {
          const res = await call(runtime, route);
          assert.equal(res.status, 503, `missing source ${route}`);
          if (route === '/api/v1/help/status') assert.equal(res.data.schema, 'shall.help.runtime.status.v1');
          else assert.equal(res.data.schema, 'shall.help.runtime.unavailable.v1');
          assert.equal(res.data.ok, false);
          assert.equal(res.data.available, false);
          assert.equal(res.data.unavailable, true);
          assert.equal(res.data.code, 'help/source-unavailable');
          assert.equal(res.data.reason, 'source-missing');
          assert.equal(res.data.readOnly, true);
          assert.equal(res.data.noAction, true);
        }
        assert.equal((await call(runtime, '/api/v1/health')).status, 200, 'rest of app stays healthy');
      } finally { runtime.db.close(); }

      const corruptPath = path.join(dir, 'corrupt-help.json');
      writeFileSync(corruptPath, '{ this is not json', 'utf8');
      const corrupt = createRuntime({ helpSourcePath: corruptPath });
      try {
        const res = await call(corrupt, '/api/v1/help/search?q=backup');
        assert.equal(res.status, 503);
        assert.equal(res.data.unavailable, true);
        assert.equal(res.data.code, 'help/source-invalid-json');
        assert.equal(res.data.reason, 'source-invalid-json');
        const status = await call(corrupt, '/api/v1/help/status');
        assert.equal(status.status, 503);
        assert.equal(status.data.available, false);
        assert.equal(status.data.code, 'help/source-invalid-json');
      } finally { corrupt.db.close(); }

      const wrongSchemaPath = path.join(dir, 'wrong-schema.json');
      writeFileSync(wrongSchemaPath, JSON.stringify({ schema: 'not.help', version: '1.0.0', articles: [{}] }), 'utf8');
      const wrongSchema = createRuntime({ helpSourcePath: wrongSchemaPath });
      try {
        const res = await call(wrongSchema, '/api/v1/help/status');
        assert.equal(res.status, 503);
        assert.equal(res.data.code, 'help/source-invalid');
        assert.equal(res.data.available, false);
      } finally { wrongSchema.db.close(); }

      // Valid source shape but bundle validation fails (broken anchors) → 503.
      const broken = JSON.parse(SOURCE_TEXT);
      broken.articles[0].locales.en.body[0].id = 'BROKEN ANCHOR';
      assert.equal(validateHelpBundle(buildHelpBundle(broken), { source: broken }).ok, false,
        'fixture must fail validateHelpBundle');
      const brokenPath = path.join(dir, 'broken-anchor.json');
      writeFileSync(brokenPath, JSON.stringify(broken), 'utf8');
      const brokenRuntime = createRuntime({ helpSourcePath: brokenPath });
      try {
        const res = await call(brokenRuntime, '/api/v1/help/status');
        assert.equal(res.status, 503);
        assert.equal(res.data.unavailable, true);
        assert.equal(res.data.code, 'help/bundle-invalid');
        assert.equal(res.data.reason, 'bundle-validation-failed');
        assert.ok(Array.isArray(res.data.details.failureCodes) && res.data.details.failureCodes.length > 0);
      } finally { brokenRuntime.db.close(); }
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 7. Cache: lazy, in-memory, no TTL/re-read; new runtime picks up new version.
// ---------------------------------------------------------------------------

test('help index cache is per process: corrupt on-disk edits are ignored until a new runtime reads a new source version', async () => {
  const dir = tempDir();
  try {
    const tempSource = path.join(dir, 'shall-help.v1.json');
    copyFileSync(SOURCE_PATH, tempSource);
    let fixedNow = Date.parse('2026-12-23T00:00:00Z');
    const runtimeA = createHelpRuntime({ sourcePath: tempSource, now: () => fixedNow });
    const first = runtimeA.getStatus();
    assert.equal(first.available, true);
    assert.equal(first.cache.loadCount, 1);
    assert.equal(first.sourceVersion, SOURCE.version);
    const digestA = first.generatedBundleHash;
    assert.equal(digestA, BUNDLE.manifest.exportDigest);

    // On-disk corruption after load is NOT observed by the cached runtime.
    writeFileSync(tempSource, '{ corrupted after load', 'utf8');
    const stillCached = runtimeA.getStatus();
    assert.equal(stillCached.available, true);
    assert.equal(stillCached.sourceVersion, SOURCE.version);
    assert.equal(stillCached.generatedBundleHash, digestA);
    assert.equal(stillCached.cache.loadCount, 1);
    assert.equal(runtimeA.search({ q: 'restore backup', locale: 'en' }).results[0].articleId, 'backup-restore');

    // A new runtime (process restart) sees the corrupt file → structured unavailable.
    const runtimeB = createHelpRuntime({ sourcePath: tempSource });
    const corrupt = runtimeB.getStatus();
    assert.equal(corrupt.available, false);
    assert.equal(corrupt.code, 'help/source-invalid-json');
    assert.throws(() => runtimeB.search({ q: 'backup' }), (error) => error.code === 'help/source-invalid-json' && error.status === 503);

    // A valid version change is picked up only by the new runtime; the old
    // cached runtime keeps serving its original version/digest until restart.
    const bumped = JSON.parse(SOURCE_TEXT);
    bumped.version = `${SOURCE.version}-cache-test`;
    writeFileSync(tempSource, JSON.stringify(bumped), 'utf8');
    const runtimeC = createHelpRuntime({ sourcePath: tempSource, now: () => fixedNow });
    const next = runtimeC.getStatus();
    assert.equal(next.available, true);
    assert.equal(next.sourceVersion, `${SOURCE.version}-cache-test`);
    assert.notEqual(next.generatedBundleHash, digestA);
    assert.equal(next.validation.ok, true);
    assert.equal(next.reviewed, false);
    assert.equal(next.pendingReview, 18);
    assert.equal(runtimeA.getStatus().sourceVersion, SOURCE.version);
    assert.equal(runtimeA.getStatus().generatedBundleHash, digestA);
    assert.equal(runtimeA.getStatus().cache.loadCount, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 8. No external call and no request-supplied filesystem path.
// ---------------------------------------------------------------------------

test('help routes make no network call and never take a filesystem path from the request', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network is forbidden in help runtime tests'); };
  try {
    await withEnv({}, async () => {
      const runtime = createRuntime();
      try {
        const baseline = await call(runtime, '/api/v1/help/status');
        assert.equal(baseline.status, 200);
        assert.equal(baseline.data.generatedBundleHash, BUNDLE.manifest.exportDigest);

        // Request fields named like paths must be ignored, not read as paths.
        for (const query of [
          'path=/etc/passwd', 'sourcePath=/etc/passwd', 'file=../../package.json',
          'helpSourcePath=/private/tmp/whatever.json', 'locale=../../etc/passwd',
        ]) {
          const res = await call(runtime, `/api/v1/help/status?${query}`);
          assert.equal(res.status, 200, query);
          assert.equal(res.data.generatedBundleHash, BUNDLE.manifest.exportDigest, query);
          assert.equal(res.data.sourceVersion, SOURCE.version, query);
        }
        // Unknown query fields do not change search results.
        const plain = await call(runtime, '/api/v1/help/search?q=backup&locale=en');
        const withPath = await call(runtime, '/api/v1/help/search?q=backup&locale=en&path=/etc/passwd&source=file:///etc/passwd');
        assert.deepEqual(withPath.data.results, plain.data.results);
        assert.equal(withPath.data.meta.generatedBundleHash, BUNDLE.manifest.exportDigest);

        // The module text must not reference network APIs or request-derived fs paths.
        const moduleText = readFileSync(path.join(HERE, '../src/helpRuntime.js'), 'utf8');
        assert.equal(/\bfetch\s*\(/.test(moduleText), false);
        assert.equal(moduleText.includes('node:http'), false);
        assert.equal(moduleText.includes('node:https'), false);
        assert.equal(moduleText.includes('node:net'), false);
        assert.equal(moduleText.includes('XMLHttpRequest'), false);
        assert.equal(moduleText.includes("c.req.query('path')"), false);
        assert.ok(moduleText.includes('readFileSync(sourcePath'), 'only the module/option sourcePath is read');
      } finally { runtime.db.close(); }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// 9. The register helper is GET-only and rejects invalid wiring explicitly.
// ---------------------------------------------------------------------------

test('registerHelpRoutes requires an app/runtime and registers only GET routes', async () => {
  assert.throws(() => registerHelpRoutes(null, {}), /Hono app/);
  assert.throws(() => registerHelpRoutes({ get() {} }, {}), /createHelpRuntime/);

  // Usage on a bare Hono app: no methods other than GET are added to the app.
  const methods = [];
  const fakeApp = { get: (route) => methods.push(['GET', route]) };
  const runtime = createHelpRuntime();
  try {
    registerHelpRoutes(fakeApp, runtime);
    assert.ok(methods.length >= 7);
    assert.ok(methods.every(([method]) => method === 'GET'));
    const paths = methods.map(([, route]) => route);
    for (const expected of [
      '/api/v1/help', '/api/v1/help/status', '/api/v1/help/bundle', '/api/v1/help/search',
      '/api/v1/help/article', '/api/v1/help/manifest', '/api/v1/help/assets',
    ]) assert.ok(paths.includes(expected), expected);
    const text = readFileSync(path.join(HERE, '../src/helpRuntime.js'), 'utf8');
    for (const method of ['app.post(', 'app.put(', 'app.patch(', 'app.delete(']) {
      assert.equal(text.includes(method), false, `helpRuntime must not register ${method}`);
    }
  } finally { /* no app db to close */ }
});
