// V7.1 P0-10 / SW-443 — fail-closed hardening of the owner-only read-only
// release provenance route (/api/v1/v7/release/provenance).
//
// Fixes the two SW-435 validation findings:
//   F1 (Medium) — a nonexistent/empty/non-runtime source root used to answer
//                 200 Unknown (and vacuous per-check Verified rows in a
//                 minimal-deps composition). It now answers the exact
//                 content-free 503.
//   F2 (Low)    — a throwing observation source (databaseReadiness, health,
//                 readinessLatest) used to be swallowed into a missing fact
//                 (200 Unknown). It now propagates to the same 503.
//
// A valid source-checkout root (the real repository root) still answers 200
// Unknown / verified:false — never Verified. The HTTP method gate still wins:
// any method other than GET/HEAD is a 405 with Allow: GET, HEAD.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import {
  RELEASE_PROVENANCE_ROUTE_METHODS,
  RELEASE_PROVENANCE_ROUTE_PATH,
  createReleaseProvenanceRouteHandler,
  registerReleaseProvenanceRoute,
} from '../src/releaseRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const PATH = RELEASE_PROVENANCE_ROUTE_PATH;
const SENTINEL = 'W443_SENTINEL_MUST_NOT_BE_ECHOED';
const UNAVAILABLE = Object.freeze({
  error: 'release provenance is unavailable',
  code: 'release_provenance_route/unavailable',
  readOnly: true,
});
const METHOD_NOT_ALLOWED = Object.freeze({
  error: 'method not allowed',
  code: 'release_provenance_route/method_not_allowed',
  readOnly: true,
});

function handlerApp(deps) {
  const app = new Hono();
  registerReleaseProvenanceRoute(app, deps);
  return app;
}

async function call(app, { method = 'GET', path = PATH, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, text, body: parsed, headers: response.headers };
}

function assertContentFree503(res, label) {
  assert.equal(res.status, 503, `${label}: fail-closed 503`);
  assert.deepEqual(res.body, UNAVAILABLE, `${label}: exact content-free body`);
  assert.equal(res.headers.get('cache-control'), 'no-store', `${label}: no-store`);
  assert.equal(res.headers.get('allow'), null, `${label}: no Allow on 503`);
  for (const forbidden of [SENTINEL, '/Users/', tmpdir(), REPO]) {
    assert.equal(res.text.includes(forbidden), false, `${label}: must not echo ${forbidden}`);
  }
  assert.equal(/"(status|verified|checks|report|missing|contradictions|runtimeKind)"\s*:/.test(res.text), false,
    `${label}: no verdict is returned on failure`);
  assert.equal('status' in (res.body ?? {}), false);
  assert.equal('verified' in (res.body ?? {}), false);
  assert.equal('checks' in (res.body ?? {}), false);
}

function migrationList(count) {
  return Array.from({ length: count }, (_value, index) => String(index + 1));
}

function appLikeDeps(overrides = {}) {
  return {
    now: () => new Date().toISOString(),
    runtimeRoot: REPO,
    health: () => ({ status: 'ok', app: 'shall-control-center', version: '0.1.0' }),
    databaseReadiness: () => ({ ready: true, migrations: migrationList(70) }),
    readinessLatest: () => null,
    runtimeVersion: '0.1.0',
    packageVersion: '0.1.0',
    ...overrides,
  };
}

function semanticView(body) {
  const clone = JSON.parse(JSON.stringify(body));
  delete clone.capturedAt;
  delete clone.evaluatedAt;
  if (clone.report) delete clone.report.evaluatedAt;
  return clone;
}

/** Fixture roots that are NOT an observable runtime checkout. */
function makeInvalidRoots() {
  const base = mkdtempSync(join(tmpdir(), 'shall-w443-invalid-'));
  const emptyDir = join(base, 'empty');
  mkdirSync(emptyDir);
  const unrelatedDir = join(base, 'unrelated');
  mkdirSync(unrelatedDir);
  writeFileSync(join(unrelatedDir, 'notes.txt'), SENTINEL);
  const plainFile = join(base, 'not-a-directory.txt');
  writeFileSync(plainFile, SENTINEL);

  const packageOnly = join(base, 'package-only');
  mkdirSync(packageOnly);
  writeFileSync(join(packageOnly, 'package.json'), JSON.stringify({ name: 'shall-control-center', version: '0.1.0' }));

  const scriptsOnly = join(base, 'scripts-only');
  mkdirSync(join(scriptsOnly, 'scripts'), { recursive: true });
  writeFileSync(join(scriptsOnly, 'scripts', 'shall.mjs'), "export const VERSION = '0.1.0';\n");

  const noVersion = join(base, 'no-version');
  mkdirSync(join(noVersion, 'scripts'), { recursive: true });
  writeFileSync(join(noVersion, 'package.json'), JSON.stringify({ name: 'shall-control-center' }));
  writeFileSync(join(noVersion, 'scripts', 'shall.mjs'), "export const VERSION = '0.1.0';\n");

  return {
    base,
    nonexistent: join(base, 'does-not-exist'),
    emptyDir,
    unrelatedDir,
    plainFile,
    packageOnly,
    scriptsOnly,
    noVersion,
    cleanup() { rmSync(base, { recursive: true, force: true }); },
  };
}

test('SW-443 F1: nonexistent, empty, non-directory and unobservable roots fail closed with the exact content-free 503', async () => {
  const roots = makeInvalidRoots();
  try {
    const cases = [
      ['nonexistent root', roots.nonexistent],
      ['empty directory', roots.emptyDir],
      ['regular file', roots.plainFile],
      ['non-runtime directory', roots.unrelatedDir],
      ['package.json without scripts/shall.mjs', roots.packageOnly],
      ['scripts/shall.mjs without package.json', roots.scriptsOnly],
      ['package.json without a version', roots.noVersion],
    ];
    for (const [label, root] of cases) {
      const app = handlerApp({ now: () => new Date().toISOString(), runtimeRoot: root });
      const res = await call(app);
      assertContentFree503(res, label);
      assert.equal(res.headers.get('content-type')?.includes('application/json'), true, `${label}: JSON 503`);

      const head = await call(app, { method: 'HEAD' });
      assert.equal(head.status, 503, `${label}: HEAD also fails closed`);
      assert.equal(head.text, '', `${label}: HEAD 503 has no body`);
      assert.equal(head.headers.get('cache-control'), 'no-store');
    }

    // A request-supplied root query cannot rescue an invalid server root.
    const query = new URLSearchParams({ runtimeRoot: `/tmp/${SENTINEL}`, status: 'Verified', verified: 'true' });
    const queried = await call(handlerApp({ now: () => new Date().toISOString(), runtimeRoot: roots.emptyDir }), {
      path: `${PATH}?${query.toString()}`,
    });
    assertContentFree503(queried, 'query injection on an invalid root');
  } finally {
    roots.cleanup();
  }
});

test('SW-443 F1: the full app-like observation set does not turn an invalid root into 200 Unknown', async () => {
  const roots = makeInvalidRoots();
  try {
    for (const [label, root] of [
      ['nonexistent root', roots.nonexistent],
      ['empty directory', roots.emptyDir],
      ['non-runtime directory', roots.unrelatedDir],
      ['package.json without scripts/shall.mjs', roots.packageOnly],
    ]) {
      const app = handlerApp(appLikeDeps({ runtimeRoot: root }));
      const res = await call(app);
      assertContentFree503(res, `${label} + app-like observations`);
    }
  } finally {
    roots.cleanup();
  }
});

test('SW-443 F2: a throwing databaseReadiness source answers the exact content-free 503 (not a swallowed Unknown)', async () => {
  const app = handlerApp(appLikeDeps({
    databaseReadiness: () => { throw new Error(`/Users/private/${SENTINEL} boom`); },
  }));
  const res = await call(app);
  assertContentFree503(res, 'throwing databaseReadiness');

  // HEAD is refused by the same fail-closed catch.
  const head = await call(app, { method: 'HEAD' });
  assert.equal(head.status, 503);
  assert.equal(head.text, '');
});

test('SW-443 F2: health, readinessLatest and throwing dependency getters also propagate to the content-free 503', async () => {
  const throwingDeps = [
    ['health throw', appLikeDeps({ health: () => { throw new Error(`/Users/private/${SENTINEL} health`); } })],
    ['readinessLatest throw', appLikeDeps({ readinessLatest: () => { throw new Error(`/Users/private/${SENTINEL} readiness`); } })],
    ['databaseReadiness getter throw', Object.defineProperty(appLikeDeps(), 'databaseReadiness', {
      enumerable: true,
      get() { throw new Error(`/Users/private/${SENTINEL} getter`); },
    })],
    ['health getter throw', Object.defineProperty(appLikeDeps(), 'health', {
      enumerable: true,
      get() { throw new Error(`/Users/private/${SENTINEL} getter`); },
    })],
  ];
  for (const [label, deps] of throwingDeps) {
    const res = await call(handlerApp(deps));
    assertContentFree503(res, label);
  }

  // A throwing source does not poison a healthy composition.
  const healthy = await call(handlerApp(appLikeDeps()));
  assert.equal(healthy.status, 200);
  assert.equal(healthy.body.status, 'Unknown');
  assert.equal(healthy.body.verified, false);
});

test('SW-443 valid source-checkout root: 200 Unknown / verified:false (never Verified), minimal and app-like, no path/secret leak', async () => {
  for (const [label, deps] of [
    ['minimal deps', { now: () => new Date().toISOString(), runtimeRoot: REPO }],
    ['app-like deps', appLikeDeps()],
  ]) {
    const app = handlerApp(deps);
    const res = await call(app);
    assert.equal(res.status, 200, `${label}: valid root still answers 200`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.runtimeKind, 'source-checkout');
    assert.equal(res.body.status, 'Unknown', `${label}: overall status stays Unknown`);
    assert.equal(res.body.verified, false);
    assert.equal(res.body.report.status, 'Unknown');
    assert.equal(res.body.report.verified, false);
    assert.equal(res.body.report.exactCandidateMatch, false);
    assert.equal(res.body.report.testReceiptVerified, false);
    assert.equal(res.body.readOnly, true);
    for (const forbidden of [SENTINEL, '/Users/', tmpdir(), REPO]) {
      assert.equal(res.text.includes(forbidden), false, `${label}: response must not echo ${forbidden}`);
    }
    for (const key of ['dataDir', 'dataProfile', 'input', 'observations', 'runtime', 'root', 'evidence']) {
      assert.equal(new RegExp(`"${key}"\\s*:`).test(res.text), false, `${label}: raw "${key}" block must be absent`);
    }

    const again = await call(app);
    assert.equal(again.status, 200);
    assert.deepEqual(semanticView(again.body), semanticView(res.body), `${label}: deterministic apart from clocks`);
    assert.equal(again.body.status, 'Unknown');
    assert.equal(again.body.verified, false);
  }
});

test('SW-443 method gate still wins: POST/PUT/PATCH/DELETE/OPTIONS are 405 with Allow GET, HEAD even when the root/source would fail closed', async () => {
  const roots = makeInvalidRoots();
  try {
    const app = handlerApp(appLikeDeps({
      runtimeRoot: roots.emptyDir,
      databaseReadiness: () => { throw new Error(`/Users/private/${SENTINEL} boom`); },
    }));
    assert.deepEqual([...RELEASE_PROVENANCE_ROUTE_METHODS], ['GET', 'HEAD']);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const sentBody = method === 'OPTIONS' ? undefined : { status: 'Verified', verified: true, runtimeRoot: `/tmp/${SENTINEL}` };
      const res = await call(app, { method, body: sentBody });
      assert.equal(res.status, 405, `${method} must stay 405`);
      assert.deepEqual(res.body, METHOD_NOT_ALLOWED);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.text.includes(SENTINEL), false, `${method}: request body is never echoed`);
      const allow = (res.headers.get('allow') ?? '').split(',').map((value) => value.trim()).filter(Boolean);
      assert.deepEqual(allow, ['GET', 'HEAD']);
      assert.equal('status' in res.body, false);
      assert.equal('verified' in res.body, false);
      assert.equal('checks' in res.body, false);
    }

    // Method override headers do not turn a refused write into a read.
    const override = await call(app, {
      method: 'POST',
      body: { status: 'Verified', verified: true },
      headers: { 'x-http-method-override': 'GET' },
    });
    assert.equal(override.status, 405);
    assert.equal(override.text.includes(SENTINEL), false);

    // The same handler still fails closed for the allowed read.
    const get = await call(app);
    assertContentFree503(get, 'GET on the same failing handler');
  } finally {
    roots.cleanup();
  }
});

test('SW-443 helper contract: the direct builder still projects a minimal empty-root observation (W428 helper-level compatibility), while the route refuses it', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'shall-w443-helper-empty-'));
  try {
    const { buildReleaseProvenanceResponse } = await import('../src/releaseRoute.js');
    const body = buildReleaseProvenanceResponse({
      now: () => new Date().toISOString(),
      runtimeRoot: emptyDir,
      runtimeVersion: '0.1.0', packageVersion: '0.1.0',
    });
    assert.equal(body.runtimeKind, 'source-checkout');
    assert.equal(body.status, 'Unknown');
    assert.equal(body.verified, false);

    const res = await call(handlerApp({ now: () => new Date().toISOString(), runtimeRoot: emptyDir }));
    assertContentFree503(res, 'HTTP handler on the same empty root');
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('SW-443 static: the HTTP route is still the single GET/HEAD owner-checked registration, reads no request input beyond the method, and keeps the 405 branch before validation', async () => {
  const { readFileSync } = await import('node:fs');
  const helper = readFileSync(join(HERE, '../src/releaseRoute.js'), 'utf8');
  assert.equal(
    /writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|execFile|execSync|spawn\s*\(|node:sqlite|node:http|node:https|node:net|fetch\s*\(/.test(helper),
    false,
    'route helper must not use write/network/child-process APIs',
  );
  assert.equal(/(c\.req\.query|\bc\.req\.json|c\.req\.param|c\.req\.header|await\s+c\.req)/.test(helper), false,
    'route reads no request input except the method');
  assert.equal((helper.match(/app\.all\(RELEASE_PROVENANCE_ROUTE_PATH/g) ?? []).length, 1,
    'the route is registered exactly once');
  assert.equal(typeof createReleaseProvenanceRouteHandler, 'function');
  const methodIndex = helper.indexOf('if (!RELEASE_PROVENANCE_ROUTE_METHODS.includes(method))');
  const tryIndex = helper.indexOf('try {', methodIndex);
  assert.ok(methodIndex > 0 && tryIndex > methodIndex, '405 gate precedes the fail-closed try block');
  assert.ok(helper.includes('buildReleaseProvenanceResponseInternal(deps, true)'),
    'the HTTP handler validates an observable root');
});
