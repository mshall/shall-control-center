// W852 HELP-REVIEW-PACKAGED-STORE — packaged apps keep a real human-review
// store in the per-user runtime data dir, seeded byte-for-byte from the
// bundled unreviewed template. The signed .app bundle is never written.
//
// Synthetic, local-only: temp copies of a packaged runtime layout, temp data
// dirs, injected clock. Every decision in these tests is a synthetic fixture
// written only under a temp directory; the real repository review store and
// Help source are only hashed and asserted byte-identical (0 events / 18
// critical pending before and after).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync,
  realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Hono } from 'hono';

import {
  HELP_REVIEW_BASE_PATH, HELP_REVIEW_DECISIONS_PATH, isPackagedRuntimeRoot, resolveHelpReviewPaths,
} from '../src/helpReviewApi.js';
import {
  buildHelpPayloadInto, verifyHelpPayloadDirectory,
} from '../../../scripts/build-help-bundle.mjs';
import {
  HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH, installHelpReviewTemplate, verifyHelpReviewTemplate,
} from '../../../scripts/v64-package-helpers.mjs';
import { createApp } from '../src/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_REL = 'docs/help/shall-help.v1.json';
const REVIEW_REL = 'docs/help/review/help-review-state.v1.json';
const SOURCE_PATH = path.join(REPO_ROOT, SOURCE_REL);
const REVIEW_PATH = path.join(REPO_ROOT, REVIEW_REL);
const README_PATH = path.join(REPO_ROOT, 'docs/help/review/README.md');
const REAL_SOURCE_BYTES = readFileSync(SOURCE_PATH);
const REAL_REVIEW_BYTES = readFileSync(REVIEW_PATH);
const REAL_SOURCE_SHA256 = sha256(REAL_SOURCE_BYTES);
const REAL_REVIEW_SHA256 = sha256(REAL_REVIEW_BYTES);
const T0 = Date.parse('2026-12-26T08:00:00.000Z');

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function treeSnapshot(root) {
  const rows = [];
  const visit = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const absolute = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(absolute, rel);
      else if (entry.isSymbolicLink()) rows.push(`${rel}->${readlinkSync(absolute)}`);
      else rows.push(`${rel}:${statSync(absolute).size}:${sha256(readFileSync(absolute))}`);
    }
  };
  visit(root, '');
  return rows.join('\n');
}

/**
 * Reproduce the parts of the packaged layout that select the user-data store:
 * <tmp>/<App>.app/Contents/Resources/runtime (with the packager's sibling
 * package-info.json + Info.plist) and a copy of the minimal runtime modules.
 */
function makePackagedLayout() {
  // Node resolves imported module URLs through symlinks (macOS /var -> /private/var),
  // so use the real path for the layout to keep every fixture path comparable.
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'w852-help-review-packaged-')));
  const appDir = path.join(base, 'Shall Control Center Dev.app');
  const contents = path.join(appDir, 'Contents');
  const resources = path.join(contents, 'Resources');
  const runtimeRoot = path.join(resources, 'runtime');
  mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  mkdirSync(resources, { recursive: true });
  writeFileSync(path.join(contents, 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n');
  writeFileSync(path.join(resources, 'package-info.json'), `${JSON.stringify({
    schema: 1, channel: 'development', appName: 'Vanthor Dev', version: '0.1.0', staging: true,
  }, null, 2)}\n`);
  for (const rel of [
    'apps/local-runtime/src/helpReviewApi.js',
    'scripts/help-review.mjs',
    'packages/shall-product/src/helpBundle.js',
    'packages/shall-product/src/helpCenter.js',
    SOURCE_REL,
    REVIEW_REL,
    'package.json',
  ]) {
    const destination = path.join(runtimeRoot, ...rel.split('/'));
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(path.join(REPO_ROOT, ...rel.split('/')), destination);
  }
  return {
    base,
    appDir,
    runtimeRoot,
    templatePath: path.join(runtimeRoot, ...REVIEW_REL.split('/')),
    dataDir: path.join(base, 'profile', 'data'),
    userStore: path.join(base, 'profile', 'data', 'help-review', 'help-review-state.v1.json'),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

async function loadPackagedModule(layout, suffix = '') {
  const modulePath = path.join(layout.runtimeRoot, 'apps/local-runtime/src/helpReviewApi.js');
  return import(`${pathToFileURL(modulePath).href}?w852=${suffix}`);
}

function makeApp(module, options) {
  const app = new Hono();
  module.registerHelpReviewRoutes(app, { isOwner: () => true, now: () => T0, ...options });
  return app;
}

async function call(app, method, urlPath, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${urlPath}`, init);
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data, text };
}

function decisionBody(articleDigest) {
  return {
    articleId: 'emergency-stop',
    decision: 'approve',
    reviewer: 'W852 Packaged Store Reviewer',
    humanAttestation: true,
    note: 'Synthetic packaged-store test decision; temp data only.',
    ...(articleDigest ? { expectedArticleDigest: articleDigest } : {}),
  };
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function assertRealStoreUntouched() {
  assert.equal(sha256(readFileSync(REVIEW_PATH)), REAL_REVIEW_SHA256, 'real repo review store bytes changed');
  assert.equal(sha256(readFileSync(SOURCE_PATH)), REAL_SOURCE_SHA256, 'real Help source bytes changed');
  const store = readJson(REVIEW_PATH);
  assert.equal(store.events.length, 0, 'real repo review store must keep 0 events');
  assert.equal(Object.values(store.articles).filter((entry) => entry && entry.decision).length, 0);
  assert.equal(Object.values(store.articles).filter((entry) => entry && entry.criticalSafety === true && !entry.decision).length, 18);
}

// ---------------------------------------------------------------------------
// 1. A source checkout is unchanged; explicit overrides still win.
// ---------------------------------------------------------------------------

test('W852 repo checkout keeps the CLI review store; explicit option wins; repo root is not packaged', () => {
  const defaults = resolveHelpReviewPaths({ helpReviewDataDir: path.join(tmpdir(), 'w852-not-used-in-repo-mode') });
  assert.equal(defaults.storeMode, 'repository');
  assert.equal(defaults.storePath, REVIEW_PATH);
  assert.equal(defaults.templatePath, null);
  assert.equal(defaults.storePathInvalid, false);
  assert.equal(defaults.sourcePath, SOURCE_PATH);
  assert.equal(isPackagedRuntimeRoot(REPO_ROOT), false);
  assert.equal(isPackagedRuntimeRoot('/tmp/not-a-package'), false);

  const overridden = resolveHelpReviewPaths({
    helpReviewDataDir: path.join(tmpdir(), 'w852-ignored'),
    helpReviewStorePath: '/tmp/w852-explicit-review-store.json',
  });
  assert.equal(overridden.storeMode, 'configured');
  assert.equal(overridden.storePath, '/tmp/w852-explicit-review-store.json');
  assert.equal(overridden.templatePath, null);
  assert.equal(overridden.storeConfigured, true);

  const invalid = resolveHelpReviewPaths({ helpReviewStorePath: 42 });
  assert.equal(invalid.storePathInvalid, true);
  assert.equal(invalid.storePath, null);
  assert.equal(invalid.storeMode, 'configured');
  assert.match(readFileSync(README_PATH, 'utf8'), /human review pending/i);
  assertRealStoreUntouched();
});

// ---------------------------------------------------------------------------
// 2. The packaged layout selects the per-user store and never the bundle.
// ---------------------------------------------------------------------------

test('W852 packaged layout selects <dataDir>/help-review; missing dataDir fails closed; explicit option still wins', async () => {
  const layout = makePackagedLayout();
  try {
    const module = await loadPackagedModule(layout, 'selection');
    assert.equal(module.isPackagedRuntimeRoot(layout.runtimeRoot), true, 'simulated package layout must be recognized');
    assert.equal(module.isPackagedRuntimeRoot(path.dirname(layout.runtimeRoot)), false);
    // A directory named `runtime` without the package markers is not packaged.
    const fakeRuntime = path.join(layout.base, 'not-a-package', 'Contents', 'Resources', 'runtime');
    mkdirSync(fakeRuntime, { recursive: true });
    assert.equal(module.isPackagedRuntimeRoot(fakeRuntime), false);

    const selected = module.resolveHelpReviewPaths({ helpReviewDataDir: layout.dataDir });
    assert.equal(selected.storeMode, 'packaged-user-data');
    assert.equal(selected.storePath, layout.userStore);
    assert.equal(selected.templatePath, layout.templatePath);
    assert.equal(selected.storePathInvalid, false);

    // No dataDir: fail closed (never write inside the bundle, never fall back).
    const withoutDataDir = module.resolveHelpReviewPaths({});
    assert.equal(withoutDataDir.storeMode, 'packaged-user-data');
    assert.equal(withoutDataDir.storePath, null);
    assert.equal(withoutDataDir.templatePath, layout.templatePath);
    assert.equal(withoutDataDir.storePathInvalid, true);
    const beforeBundle = treeSnapshot(layout.runtimeRoot);
    const appNoData = makeApp(module, {});
    const refused = await call(appNoData, 'GET', HELP_REVIEW_BASE_PATH);
    assert.equal(refused.status, 503);
    assert.equal(refused.data.code, 'help-review/storage-unavailable');
    assert.equal(refused.data.reason, 'store-path-invalid');
    assert.equal(existsSync(layout.dataDir), false, 'no data dir or store is created without an explicit runtime dataDir');
    assert.equal(treeSnapshot(layout.runtimeRoot), beforeBundle, 'bundle must be untouched');

    // Explicit option wins over the packaged default and never uses the dataDir store.
    const explicitStore = path.join(layout.base, 'explicit-review-state.v1.json');
    copyFileSync(layout.templatePath, explicitStore);
    const explicitSelection = module.resolveHelpReviewPaths({
      helpReviewDataDir: layout.dataDir, helpReviewStorePath: explicitStore,
    });
    assert.equal(explicitSelection.storeMode, 'configured');
    assert.equal(explicitSelection.storePath, explicitStore);
    assert.equal(explicitSelection.templatePath, null);
    const appExplicit = makeApp(module, { helpReviewDataDir: layout.dataDir, helpReviewStorePath: explicitStore });
    const explicitGet = await call(appExplicit, 'GET', HELP_REVIEW_BASE_PATH);
    assert.equal(explicitGet.status, 200);
    assert.equal(explicitGet.data.store.mode, 'configured');
    assert.equal(explicitGet.data.store.path, explicitStore);
    assert.equal(explicitGet.data.events.count, 0);
    assert.equal(existsSync(layout.userStore), false, 'explicit override must not seed the packaged default store');
    assert.equal(treeSnapshot(layout.runtimeRoot), beforeBundle, 'bundle must be untouched');
    assertRealStoreUntouched();
  } finally { layout.cleanup(); }
});

// ---------------------------------------------------------------------------
// 3. First run: exact template copy; pending 0/18 preserved; replay is a no-op.
// ---------------------------------------------------------------------------

test('W852 first run seeds the per-user store byte-for-byte from the bundled template; pending 0/18; bundle unchanged', async () => {
  const layout = makePackagedLayout();
  try {
    const templateBefore = readFileSync(layout.templatePath);
    const beforeBundle = treeSnapshot(layout.runtimeRoot);
    const module = await loadPackagedModule(layout, 'seed');
    const app = makeApp(module, { helpReviewDataDir: layout.dataDir });

    const first = await call(app, 'GET', HELP_REVIEW_BASE_PATH);
    assert.equal(first.status, 200, first.text.slice(0, 300));
    assert.equal(first.data.store.mode, 'packaged-user-data');
    assert.equal(first.data.store.writable, true);
    assert.equal(first.data.store.path, layout.userStore);
    assert.match(first.data.store.note, /not copied into the repository review store/i);
    assert.equal(first.data.helpSource.reviewed, false);
    assert.equal(first.data.helpGate.ready, false);
    assert.equal(first.data.humanReview.critical.total, 18);
    assert.equal(first.data.humanReview.critical.pending, 18);
    assert.equal(first.data.humanReview.critical.approved, 0);
    assert.equal(first.data.humanReview.critical.reviewed, 0);
    assert.equal(first.data.humanReview.allCriticalApproved, false);
    assert.equal(first.data.events.count, 0);
    assert.equal(first.data.mutation, null);

    assert.equal(existsSync(layout.userStore), true, 'per-user store was not seeded');
    assert.deepEqual(readFileSync(layout.userStore), templateBefore, 'seeded store must be the exact template bytes');
    assert.equal(sha256(readFileSync(layout.userStore)), sha256(templateBefore));
    const seeded = readJson(layout.userStore);
    assert.equal(seeded.events.length, 0);
    assert.equal(Object.values(seeded.articles).filter((entry) => entry && entry.decision).length, 0);
    assert.equal(Object.values(seeded.articles).filter((entry) => entry && entry.criticalSafety === true && !entry.decision).length, 18);
    assert.equal((statSync(path.dirname(layout.userStore)).mode & 0o077), 0, 'per-user help-review dir must be owner-only');
    assert.equal((statSync(layout.userStore).mode & 0o077), 0, 'per-user help-review store must be owner-only');

    // The bundle and its template are read-only in this flow.
    assert.deepEqual(readFileSync(layout.templatePath), templateBefore, 'bundled template bytes changed');
    assert.equal(treeSnapshot(layout.runtimeRoot), beforeBundle, 'packaged runtime tree must be unchanged after GET seeding');

    // A second GET (and a fresh module instance = restart) reads the same store; no reseed/reset.
    writeFileSync(layout.userStore, readFileSync(layout.userStore)); // keep bytes, touch mtime
    const again = await call(app, 'GET', HELP_REVIEW_BASE_PATH);
    assert.equal(again.status, 200);
    assert.equal(again.data.store.writable, true);
    assert.deepEqual(readFileSync(layout.userStore), templateBefore);
    assert.equal(treeSnapshot(layout.runtimeRoot), beforeBundle);
    assertRealStoreUntouched();
  } finally { layout.cleanup(); }
});

// ---------------------------------------------------------------------------
// 4. A synthetic human decision persists in the per-user store; template stays pending.
// ---------------------------------------------------------------------------

test('W852 packaged decision persists in the user-data store across reopen; bundled template and repo store stay pending', async () => {
  const layout = makePackagedLayout();
  try {
    const templateBefore = readFileSync(layout.templatePath);
    const sourceBefore = readFileSync(path.join(layout.runtimeRoot, ...SOURCE_REL.split('/')));
    const beforeBundle = treeSnapshot(layout.runtimeRoot);

    const module = await loadPackagedModule(layout, 'write-1');
    const app = makeApp(module, { helpReviewDataDir: layout.dataDir });
    const initial = await call(app, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`);
    assert.equal(initial.status, 200, initial.text.slice(0, 300));
    assert.equal(initial.data.article.id, 'emergency-stop');
    const digest = initial.data.article.articleDigest;
    assert.match(digest, /^[0-9a-f]{64}$/);

    const written = await call(app, 'POST', HELP_REVIEW_DECISIONS_PATH, decisionBody(digest));
    assert.equal(written.status, 200, written.text.slice(0, 400));
    assert.deepEqual(written.data.mutation, { type: 'decision_recorded', articleId: 'emergency-stop', eventSeq: 1 });
    assert.equal(written.data.article.status, 'approved');
    assert.equal(written.data.article.decision.reviewer, 'W852 Packaged Store Reviewer');
    assert.equal(written.data.article.decision.humanAttestation, true);
    assert.equal(written.data.events.count, 1);
    assert.equal(written.data.helpGate.ready, false);
    assert.equal(written.data.helpSource.reviewed, false);

    const saved = readJson(layout.userStore);
    assert.equal(saved.events.length, 1);
    assert.equal(saved.events[0].type, 'decision_recorded');
    assert.equal(saved.events[0].reviewer, 'W852 Packaged Store Reviewer');
    assert.equal(saved.events[0].decision, 'approve');
    assert.equal(saved.articles['emergency-stop'].decision.decision, 'approve');
    assert.equal(saved.articles['emergency-stop'].decision.articleDigest, digest);

    // The bundled template, its Help source and the repo store remain byte-identical.
    assert.deepEqual(readFileSync(layout.templatePath), templateBefore, 'bundled template changed after a packaged decision');
    assert.deepEqual(readFileSync(path.join(layout.runtimeRoot, ...SOURCE_REL.split('/'))), sourceBefore);
    const template = JSON.parse(templateBefore.toString('utf8'));
    assert.equal(template.events.length, 0, 'bundled template must stay pending');
    assert.equal(Object.values(template.articles).filter((entry) => entry && entry.criticalSafety === true && !entry.decision).length, 18);
    assert.equal(treeSnapshot(layout.runtimeRoot), beforeBundle, 'packaged runtime tree must be unchanged after a decision');

    // Simulated restart: a fresh module instance + app with the same dataDir sees the stored decision.
    const reopenedModule = await loadPackagedModule(layout, 'write-2');
    const reopenedApp = makeApp(reopenedModule, { helpReviewDataDir: layout.dataDir });
    const reopened = await call(reopenedApp, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`);
    assert.equal(reopened.status, 200, reopened.text.slice(0, 300));
    assert.equal(reopened.data.events.count, 1);
    assert.equal(reopened.data.humanReview.critical.approved, 1);
    assert.equal(reopened.data.humanReview.critical.pending, 17);
    assert.equal(reopened.data.humanReview.critical.reviewed, 1);
    assert.equal(reopened.data.article.status, 'approved');
    assert.equal(reopened.data.article.decision.reviewer, 'W852 Packaged Store Reviewer');
    assert.equal(reopened.data.helpGate.ready, false);
    assert.equal(reopened.data.helpSource.reviewed, false);

    // An old template, if a missing-template package were ever built, cannot break an existing user store.
    rmSync(layout.templatePath);
    const withoutTemplate = await call(reopenedApp, 'GET', HELP_REVIEW_BASE_PATH);
    assert.equal(withoutTemplate.status, 200);
    assert.equal(withoutTemplate.data.events.count, 1);

    assertRealStoreUntouched();
  } finally { layout.cleanup(); }
});

// ---------------------------------------------------------------------------
// 5. Missing/invalid/mismatched templates and failed seeding fail closed, honestly.
// ---------------------------------------------------------------------------

test('W852 packaged missing/invalid/mismatched templates answer fixed 503 and seed nothing', async () => {
  for (const variant of ['missing', 'invalid-json', 'invalid-schema', 'mismatch']) {
    const layout = makePackagedLayout();
    try {
      const original = readFileSync(layout.templatePath, 'utf8');
      if (variant === 'missing') rmSync(layout.templatePath);
      else if (variant === 'invalid-json') writeFileSync(layout.templatePath, '{not json');
      else if (variant === 'invalid-schema') writeFileSync(layout.templatePath, JSON.stringify({ schema: 'not-the-review-schema', articles: {} }));
      else {
        const store = JSON.parse(original);
        store.helpSource.sha256 = '0'.repeat(64);
        writeFileSync(layout.templatePath, JSON.stringify(store, null, 2));
      }
      const module = await loadPackagedModule(layout, `failure-${variant}`);
      const app = makeApp(module, { helpReviewDataDir: layout.dataDir });
      const get = await call(app, 'GET', HELP_REVIEW_BASE_PATH);
      assert.equal(get.status, 503, `${variant}: ${get.text.slice(0, 200)}`);
      assert.equal(get.data.code, 'help-review/storage-unavailable');
      assert.equal(get.data.reason, {
        missing: 'store-template-missing',
        'invalid-json': 'store-template-unreadable',
        'invalid-schema': 'store-template-invalid',
        mismatch: 'store-template-mismatch',
      }[variant]);
      const post = await call(app, 'POST', HELP_REVIEW_DECISIONS_PATH, decisionBody());
      assert.equal(post.status, 503);
      assert.equal(post.data.code, 'help-review/storage-unavailable');
      assert.equal(existsSync(layout.userStore), false, `${variant}: no store may be seeded from a bad template`);
      assert.equal(existsSync(path.dirname(layout.userStore)), false, `${variant}: no per-user review dir may be created`);
      assert.equal(JSON.parse(original).events.length, 0);
      assertRealStoreUntouched();
    } finally { layout.cleanup(); }
  }

  // A dataDir that cannot be created reports store-seed-failed (still fixed 503).
  const layout = makePackagedLayout();
  try {
    const blocked = path.join(layout.base, 'blocked');
    writeFileSync(blocked, 'not a directory');
    const module = await loadPackagedModule(layout, 'failure-seed');
    const app = makeApp(module, { helpReviewDataDir: path.join(blocked, 'data') });
    const get = await call(app, 'GET', HELP_REVIEW_BASE_PATH);
    assert.equal(get.status, 503);
    assert.equal(get.data.code, 'help-review/storage-unavailable');
    assert.equal(get.data.reason, 'store-seed-failed');
    assert.equal(treeSnapshot(layout.runtimeRoot).includes('blocked'), false);
  } finally { layout.cleanup(); }
});

// ---------------------------------------------------------------------------
// 6. Packaging copies the template, excludes it from Help payload metadata, and verifies it.
// ---------------------------------------------------------------------------

test('W852 packager installs the review template below runtime/docs/help/review and verifies schema + digests', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'w852-packager-template-'));
  const runtimeRoot = path.join(base, 'Contents', 'Resources', 'runtime');
  try {
    mkdirSync(runtimeRoot, { recursive: true });
    const metadata = buildHelpPayloadInto(runtimeRoot, { repoRoot: REPO_ROOT });
    const before = verifyHelpPayloadDirectory(runtimeRoot, { expected: metadata });
    assert.equal(before.ok, true, before.problems.join('\n'));

    const installed = installHelpReviewTemplate(runtimeRoot, metadata);
    assert.equal(installed.relativePath, HELP_REVIEW_STATE_TEMPLATE_RELATIVE_PATH);
    assert.equal(installed.relativePath, REVIEW_REL);
    assert.equal(installed.schema, 'shall.help.review-state.v1');
    assert.equal(installed.sha256, REAL_REVIEW_SHA256);
    assert.equal(installed.decidedArticles, 0);
    assert.equal(installed.events, 0);
    assert.equal(installed.criticalCount, 18);
    assert.equal(installed.criticalPending, 18);
    assert.deepEqual(readFileSync(path.join(runtimeRoot, ...REVIEW_REL.split('/'))), REAL_REVIEW_BYTES);

    // The review template is not Help content metadata, but its presence in docs/help/review
    // must not be misreported as an unlisted help payload file.
    const after = verifyHelpPayloadDirectory(runtimeRoot, { expected: metadata });
    assert.equal(after.ok, true, after.problems.slice(0, 10).join('\n'));
    assert.deepEqual(after.problems, []);
    const checked = verifyHelpReviewTemplate(runtimeRoot, metadata);
    assert.equal(checked.sha256, installed.sha256);
    assert.equal(checked.criticalPending, 18);

    // Digest/source mismatches fail closed in the packager too.
    const mismatched = JSON.parse(JSON.stringify(metadata));
    mismatched.source.sha256 = '0'.repeat(64);
    assert.throws(() => verifyHelpReviewTemplate(runtimeRoot, mismatched), /digests do not match/i);
    const tamperedTemplate = JSON.parse(REAL_REVIEW_BYTES.toString('utf8'));
    tamperedTemplate.helpSource.semanticHash = '1'.repeat(64);
    writeFileSync(path.join(runtimeRoot, ...REVIEW_REL.split('/')), JSON.stringify(tamperedTemplate));
    assert.throws(() => verifyHelpReviewTemplate(runtimeRoot, metadata), /digests do not match/i);
    rmSync(path.join(runtimeRoot, ...REVIEW_REL.split('/')));
    assert.throws(() => verifyHelpReviewTemplate(runtimeRoot, metadata), /missing/i);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 7. SHALL_HELP_REVIEW_STORE (explicit env) still wins in createApp and writes exactly there.
// ---------------------------------------------------------------------------

test('W852 explicit SHALL_HELP_REVIEW_STORE still wins in createApp; no default store is written', async () => {
  const base = mkdtempSync(path.join(tmpdir(), 'w852-env-override-'));
  const explicitStore = path.join(base, 'copied-store.v1.json');
  const tempSource = path.join(base, 'shall-help.v1.json');
  copyFileSync(REVIEW_PATH, explicitStore);
  copyFileSync(SOURCE_PATH, tempSource);
  const dataDir = path.join(base, 'data');
  const ENV_KEYS = [
    'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
    'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
    'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
    'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
    'SHALL_HELP_REVIEW_STORE',
  ];
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.SHALL_HELP_REVIEW_STORE = explicitStore;
  let runtime = null;
  try {
    runtime = createApp({
      dbPath: ':memory:', dataDir, autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      helpSourcePath: tempSource, v7Now: () => T0,
    });
    const response = await runtime.app.request(`http://localhost${HELP_REVIEW_BASE_PATH}`);
    const text = await response.text();
    assert.equal(response.status, 200, text.slice(0, 300));
    const data = JSON.parse(text);
    assert.equal(data.store.mode, 'configured');
    assert.equal(data.store.path, explicitStore);
    assert.equal(data.store.writable, true);
    assert.equal(data.events.count, 0);
    assert.equal(existsSync(path.join(dataDir, 'help-review')), false, 'the env override must not seed a default store');
    assert.equal(readFileSync(explicitStore, 'utf8'), REAL_REVIEW_BYTES.toString('utf8'));
  } finally {
    if (runtime) runtime.db.close();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(base, { recursive: true, force: true });
  }
  assertRealStoreUntouched();
});
