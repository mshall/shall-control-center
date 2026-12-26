// IMM-02 legacy compatibility: this suite pins the pre-gate release provenance
// response shape (source-checkout Unknown / legacy helper contract). The
// production default is the governed evidence-gate precondition; it explicitly
// opts out here with the documented compat mode env (IMM-02 hook tests cover
// the governed missing/stale/mismatched -> Blocked path).
process.env.SHALL_V7_RELEASE_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P0-10 / SW-449 — independent validation of SW-443's fail-closed fix.
//
// Scope: exported-handler tests with fake deps and real temp roots only.
// No source edits. The existing SW-435 suite already exercises the real
// createApp auth matrix, so auth is not re-executed through createApp here;
// the static test only confirms the owner gate and SOURCE_ROOT wiring remain.
//
// Covered independently of the SW-443 test file:
//   - nonexistent / empty / regular-file / non-runtime / package-only /
//     scripts-only / versionless roots (plus malformed and whitespace variants)
//     answer the exact content-free 503 for GET and HEAD, with minimal and
//     full app-like deps,
//   - throwing databaseReadiness / health / readinessLatest functions and
//     throwing dependency getters reach the same content-free 503,
//   - POST/PUT/PATCH/DELETE/OPTIONS answer exact 405 + Allow: GET, HEAD before
//     any dependency is read, even for an invalid root and a Proxy deps object
//     that throws on every property read,
//   - a real temp root with package.json version + scripts/shall.mjs VERSION
//     answers 200 with overall status Unknown / verified:false (never
//     Verified) for minimal and app-like fake deps, without path or secret
//     leaks and with deterministic output.
//
// Known, already-documented SW-443 limit (not reclassified): with a valid root
// but only minimal deps, some report.checks rows can read Verified while the
// authoritative overall status stays Unknown/verified:false.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import {
  RELEASE_PROVENANCE_ROUTE_METHODS,
  RELEASE_PROVENANCE_ROUTE_PATH,
  createReleaseProvenanceRouteHandler,
  registerReleaseProvenanceRoute,
} from '../src/releaseRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROUTE = RELEASE_PROVENANCE_ROUTE_PATH;
const SENTINEL = 'W449_INDEPENDENT_SENTINEL_MUST_NOT_BE_ECHOED';
const CLOCK = '2026-12-23T05:30:00.000Z';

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
const VERDICT_KEYS = ['status', 'verified', 'checks', 'report', 'missing', 'contradictions', 'runtimeKind'];
const RAW_BLOCK_KEYS = ['dataDir', 'dataProfile', 'input', 'observations', 'runtime', 'root', 'evidence'];
const CHECK_STATUSES = new Set(['Verified', 'Limited', 'Unknown', 'Mismatched', 'Blocked']);

function routeApp(deps) {
  const app = new Hono();
  registerReleaseProvenanceRoute(app, deps);
  return app;
}

async function request(app, method = 'GET', { path = ROUTE, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await app.request(`http://localhost${path}`, init);
  const text = await response.text();
  let parsed = null;
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = null; }
  }
  return { status: response.status, headers: response.headers, text, body: parsed };
}

function assertContentFree503(res, label, forbidden = []) {
  assert.equal(res.status, 503, `${label}: fail-closed 503`);
  assert.deepEqual(res.body, UNAVAILABLE, `${label}: exact content-free body`);
  assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error', 'readOnly'], `${label}: body has exactly 3 keys`);
  assert.equal(res.headers.get('cache-control'), 'no-store', `${label}: no-store`);
  assert.equal(res.headers.get('allow'), null, `${label}: no Allow header on 503`);
  assert.equal(res.headers.get('content-type')?.startsWith('application/json'), true, `${label}: JSON 503`);
  for (const key of VERDICT_KEYS) assert.equal(key in res.body, false, `${label}: no ${key} verdict key`);
  assert.equal(res.text.includes('Verified'), false, `${label}: no Verified text in the failure body`);
  assert.equal(/"stack"\s*:/.test(res.text), false, `${label}: no stack`);
  for (const value of [SENTINEL, tmpdir(), '/Users/', ...forbidden]) {
    if (typeof value === 'string' && value.length > 0) {
      assert.equal(res.text.includes(value), false, `${label}: must not echo ${value}`);
    }
  }
}

function assertHead503(res, label) {
  assert.equal(res.status, 503, `${label}: HEAD 503`);
  assert.equal(res.text, '', `${label}: HEAD 503 has an empty body`);
  assert.equal(res.body, null, `${label}: HEAD has no JSON body`);
  assert.equal(res.headers.get('cache-control'), 'no-store', `${label}: HEAD no-store`);
  assert.equal(res.headers.get('allow'), null, `${label}: HEAD 503 has no Allow`);
}

function writeValidRootFiles(root, base) {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'shall-control-center',
    version: '0.1.0',
    description: SENTINEL,
    privateData: { dataDir: join(base, 'private', SENTINEL) },
  }));
  writeFileSync(join(root, 'scripts', 'shall.mjs'), `// ${SENTINEL}\nexport const VERSION = '0.1.0';\n`);
  writeFileSync(join(root, 'notes.txt'), `unrelated note ${SENTINEL}\n`);
}

function makeValidRoot() {
  const base = mkdtempSync(join(tmpdir(), 'shall-w449-valid-'));
  const root = join(base, 'runtime-root');
  writeValidRootFiles(root, base);
  return {
    base,
    root,
    cleanup() { rmSync(base, { recursive: true, force: true }); },
  };
}

/** Fixture roots that are NOT an observable runtime checkout. */
function makeInvalidRoots() {
  const base = mkdtempSync(join(tmpdir(), 'shall-w449-invalid-'));
  const dir = (name) => {
    const path = join(base, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const withPackage = (root, value) => writeFileSync(join(root, 'package.json'), typeof value === 'string' ? value : JSON.stringify(value));
  const withCli = (root, source) => {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'shall.mjs'), source);
  };
  const CLI = "export const VERSION = '9.9.9';\n";
  const cases = [];

  cases.push(['nonexistent root', join(base, 'does-not-exist')]);

  cases.push(['empty directory', dir('empty')]);

  const plainFile = join(base, 'root-is-a-file.txt');
  writeFileSync(plainFile, JSON.stringify({ name: SENTINEL, version: '9.9.9' }));
  cases.push(['regular file as root', plainFile]);

  const nonRuntime = dir('non-runtime');
  writeFileSync(join(nonRuntime, 'notes.txt'), `not a runtime: ${SENTINEL}\n`);
  // A valid-looking nested checkout must not satisfy the root check.
  mkdirSync(join(nonRuntime, 'nested', 'scripts'), { recursive: true });
  writeFileSync(join(nonRuntime, 'nested', 'package.json'), JSON.stringify({ version: '9.9.9' }));
  writeFileSync(join(nonRuntime, 'nested', 'scripts', 'shall.mjs'), CLI);
  cases.push(['non-runtime directory (even with a valid nested checkout)', nonRuntime]);

  const packageOnly = dir('package-only');
  withPackage(packageOnly, { name: 'shall-control-center', version: '9.9.9' });
  cases.push(['package.json only (no scripts/shall.mjs)', packageOnly]);

  const scriptsOnly = dir('scripts-only');
  withCli(scriptsOnly, CLI);
  cases.push(['scripts/shall.mjs only (no package.json)', scriptsOnly]);

  const versionless = dir('versionless');
  withPackage(versionless, { name: 'shall-control-center' });
  withCli(versionless, CLI);
  cases.push(['versionless package.json (valid CLI version)', versionless]);

  const blankVersion = dir('blank-version');
  withPackage(blankVersion, { name: 'shall-control-center', version: '   ' });
  withCli(blankVersion, CLI);
  cases.push(['blank package.json version', blankVersion]);

  const numericVersion = dir('numeric-version');
  withPackage(numericVersion, { name: 'shall-control-center', version: 919 });
  withCli(numericVersion, CLI);
  cases.push(['non-string package.json version', numericVersion]);

  const malformedPackage = dir('malformed-package');
  withPackage(malformedPackage, '{ "name": "shall-control-center", "version": ');
  withCli(malformedPackage, CLI);
  cases.push(['malformed package.json JSON', malformedPackage]);

  const noCliVersion = dir('no-cli-version');
  withPackage(noCliVersion, { name: 'shall-control-center', version: '9.9.9' });
  withCli(noCliVersion, 'export const somethingElse = 1;\n');
  cases.push(['scripts/shall.mjs without a VERSION literal', noCliVersion]);

  const blankCliVersion = dir('blank-cli-version');
  withPackage(blankCliVersion, { name: 'shall-control-center', version: '9.9.9' });
  withCli(blankCliVersion, "export const VERSION = '   ';\n");
  cases.push(['blank scripts/shall.mjs VERSION literal', blankCliVersion]);

  const packageIsDir = dir('package-json-is-a-directory');
  mkdirSync(join(packageIsDir, 'package.json'));
  withCli(packageIsDir, CLI);
  cases.push(['package.json path is a directory', packageIsDir]);

  return {
    base,
    cases,
    cleanup() { rmSync(base, { recursive: true, force: true }); },
  };
}

function minimalDeps(root) {
  return { now: () => CLOCK, runtimeRoot: root };
}

function appLikeDeps(root, overrides = {}) {
  const migrations = Array.from({ length: 70 }, (_value, index) => `000${index + 1}_migration.sql`);
  return {
    now: () => CLOCK,
    runtimeRoot: root,
    health: () => ({
      status: 'ok',
      app: 'Vanthor',
      version: '0.1.0',
      dataDir: `/Users/w449-private/${SENTINEL}/data`,
      extraField: SENTINEL,
    }),
    databaseReadiness: () => ({ ready: true, migrations }),
    readinessLatest: () => null,
    runtimeVersion: '0.1.0',
    packageVersion: '0.1.0',
    ...overrides,
  };
}

function withoutClocks(body) {
  const clone = JSON.parse(JSON.stringify(body));
  delete clone.capturedAt;
  delete clone.evaluatedAt;
  if (clone.report && typeof clone.report === 'object') delete clone.report.evaluatedAt;
  return clone;
}

test('W449 F1 independent: nonexistent/empty/file/non-runtime/package-only/scripts-only/versionless (plus malformed/unreadable) roots answer the exact content-free 503 for GET and HEAD with minimal and app-like deps', async () => {
  const roots = makeInvalidRoots();
  try {
    for (const [label, root] of roots.cases) {
      for (const [depsLabel, deps] of [
        ['minimal deps', minimalDeps(root)],
        ['app-like deps', appLikeDeps(root)],
      ]) {
        const app = routeApp(deps);
        const get = await request(app, 'GET');
        assertContentFree503(get, `${label} / ${depsLabel} GET`, [root, roots.base]);
        assert.equal(get.headers.get('content-type')?.startsWith('application/json'), true,
          `${label} / ${depsLabel}: JSON 503`);
        const head = await request(app, 'HEAD');
        assertHead503(head, `${label} / ${depsLabel} HEAD`);
      }
    }

    // A request-supplied root/verdict query cannot rescue or steer an invalid root.
    const emptyRoot = roots.cases.find(([label]) => label === 'empty directory')[1];
    const query = new URLSearchParams({
      runtimeRoot: `/Users/private/${SENTINEL}`,
      status: 'Verified',
      verified: 'true',
      now: '2030-01-01T00:00:00Z',
    });
    const injected = await request(routeApp(minimalDeps(emptyRoot)), 'GET', { path: `${ROUTE}?${query}` });
    assertContentFree503(injected, 'query injection on an empty root', [emptyRoot, roots.base]);
  } finally {
    roots.cleanup();
  }
});

test('W449 F2 independent: throwing databaseReadiness, health and readinessLatest functions answer the exact content-free 503 for GET and HEAD, including non-Error throws', async () => {
  const valid = makeValidRoot();
  try {
    const cases = [
      ['databaseReadiness throws Error', {
        databaseReadiness: () => { throw new Error(`db failed at /Users/private/${SENTINEL}/db`); },
      }],
      ['health throws Error', {
        health: () => { throw new Error(`health failed at /Users/private/${SENTINEL}/health`); },
      }],
      ['readinessLatest throws Error', {
        readinessLatest: () => { throw new Error(`readiness failed at /Users/private/${SENTINEL}/readiness`); },
      }],
      ['databaseReadiness throws a bare string', {
        databaseReadiness: () => { throw `raw ${SENTINEL}`; },
      }],
      ['health throws a plain object', {
        health: () => { throw { secret: SENTINEL }; },
      }],
    ];
    for (const [label, override] of cases) {
      const app = routeApp(appLikeDeps(valid.root, override));
      assertContentFree503(await request(app, 'GET'), `${label} GET`, [valid.root, valid.base]);
      assertHead503(await request(app, 'HEAD'), `${label} HEAD`);
    }

    // Negative control: a healthy composition is still 200 Unknown/verified:false.
    const healthy = await request(routeApp(appLikeDeps(valid.root)), 'GET');
    assert.equal(healthy.status, 200);
    assert.equal(healthy.body.status, 'Unknown');
    assert.equal(healthy.body.verified, false);
    assert.equal(healthy.text.includes(SENTINEL), false, 'health dataDir/extraField sentinel must not leak');
  } finally {
    valid.cleanup();
  }
});

test('W449 F2 independent: throwing dependency getters (health, databaseReadiness, readinessLatest and the other deps) answer the exact content-free 503 for GET and HEAD', async () => {
  const valid = makeValidRoot();
  try {
    for (const key of ['health', 'databaseReadiness', 'readinessLatest', 'now', 'runtimeVersion', 'packageVersion', 'runtimeRoot']) {
      const deps = appLikeDeps(valid.root);
      Object.defineProperty(deps, key, {
        enumerable: true,
        configurable: true,
        get() { throw new Error(`getter ${key} at /Users/private/${SENTINEL}/${key}`); },
      });
      const app = routeApp(deps);
      assertContentFree503(await request(app, 'GET'), `throwing ${key} getter GET`, [valid.root, valid.base]);
      assertHead503(await request(app, 'HEAD'), `throwing ${key} getter HEAD`);
    }
  } finally {
    valid.cleanup();
  }
});

test('W449 method gate independent: POST/PUT/PATCH/DELETE/OPTIONS answer exact 405 with Allow GET, HEAD before any dependency is read, even for an invalid root or throwing Proxy deps; valid GET/HEAD stay 200', async () => {
  const valid = makeValidRoot();
  try {
    let reads = 0;
    const trappedDeps = new Proxy({}, {
      get(_target, prop) {
        reads += 1;
        throw new Error(`deps get ${String(prop)} ${SENTINEL}`);
      },
      has(_target, prop) {
        reads += 1;
        throw new Error(`deps has ${String(prop)} ${SENTINEL}`);
      },
      ownKeys() {
        reads += 1;
        throw new Error(`deps ownKeys ${SENTINEL}`);
      },
    });
    const app = routeApp(trappedDeps);
    assert.deepEqual([...RELEASE_PROVENANCE_ROUTE_METHODS], ['GET', 'HEAD']);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const sent = method === 'OPTIONS' ? undefined : {
        status: 'Verified', verified: true, runtimeRoot: `/tmp/${SENTINEL}`, secret: SENTINEL,
      };
      const headers = method === 'POST' ? { 'x-http-method-override': 'GET' } : {};
      const res = await request(app, method, { body: sent, headers });
      assert.equal(res.status, 405, `${method}: must stay 405`);
      assert.deepEqual(res.body, METHOD_NOT_ALLOWED, `${method}: exact method_not_allowed body`);
      assert.equal(res.headers.get('cache-control'), 'no-store', `${method}: no-store`);
      assert.equal(res.text.includes(SENTINEL), false, `${method}: request body/header is never echoed`);
      assert.deepEqual((res.headers.get('allow') ?? '').split(',').map((value) => value.trim()).filter(Boolean),
        ['GET', 'HEAD'], `${method}: Allow is exactly GET, HEAD`);
      for (const key of VERDICT_KEYS) assert.equal(key in res.body, false, `${method}: no ${key} verdict key`);
      assert.equal(reads, 0, `${method}: the gate must not read any dependency`);
    }
    assert.equal(reads, 0, 'no dependency read happened for any non-GET/HEAD method');

    // Allowed GET on the same trapped deps reaches the builder and fails closed.
    const get = await request(app, 'GET');
    assertContentFree503(get, 'GET after the method gate on trapped deps');
    assert.ok(reads > 0, 'GET reached the dependency object');

    // Positive control: the same write-method gate on a valid root still 405s,
    // while GET and HEAD remain allowed.
    const good = routeApp(appLikeDeps(valid.root));
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const sent = method === 'OPTIONS' ? undefined : { verified: true, status: 'Verified' };
      const res = await request(good, method, { body: sent });
      assert.equal(res.status, 405, `${method} on valid root: 405`);
      assert.deepEqual(res.body, METHOD_NOT_ALLOWED, `${method} on valid root: exact body`);
      assert.deepEqual((res.headers.get('allow') ?? '').split(',').map((value) => value.trim()).filter(Boolean),
        ['GET', 'HEAD'], `${method} on valid root: Allow GET, HEAD`);
    }
    const ok = await request(good, 'GET');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, 'Unknown');
    assert.equal(ok.body.verified, false);
    const head = await request(good, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
  } finally {
    valid.cleanup();
  }
});

test('W449 valid-root independent: a real temp root with package.json version and scripts/shall.mjs VERSION answers 200 with overall Unknown/verified:false (never Verified) for minimal and app-like deps, without path/secret leaks', async () => {
  const valid = makeValidRoot();
  try {
    for (const [label, deps] of [
      ['minimal deps', minimalDeps(valid.root)],
      ['app-like deps', appLikeDeps(valid.root)],
    ]) {
      const app = routeApp(deps);
      const res = await request(app, 'GET');
      assert.equal(res.status, 200, `${label}: observable valid root answers 200`);
      assert.equal(res.headers.get('cache-control'), 'no-store', `${label}: no-store`);
      assert.equal(res.body.schema, 'shall.releaseProvenanceRoute.v1');
      assert.equal(res.body.version, 1);
      assert.equal(res.body.readOnly, true);
      assert.equal(res.body.runtimeKind, 'source-checkout');
      assert.equal(res.body.status, 'Unknown', `${label}: overall status is Unknown`);
      assert.equal(res.body.verified, false, `${label}: overall verified is false`);
      assert.equal(res.body.report.status, 'Unknown', `${label}: report.status is Unknown`);
      assert.equal(res.body.report.verified, false, `${label}: report.verified is false`);
      assert.equal(res.body.report.exactCandidateMatch, false);
      assert.equal(res.body.report.testReceiptVerified, false);
      assert.equal(res.body.status === 'Verified', false, `${label}: overall status is never Verified`);
      assert.equal(res.body.report.status === 'Verified', false, `${label}: report status is never Verified`);
      assert.ok(Array.isArray(res.body.report.checks), `${label}: report.checks is an array`);
      assert.ok(res.body.report.checks.every((check) => CHECK_STATUSES.has(check.status)),
        `${label}: every check status is in the documented vocabulary`);

      for (const leak of [SENTINEL, valid.root, valid.base, tmpdir(), '/Users/']) {
        assert.equal(res.text.includes(leak), false, `${label}: must not echo ${leak}`);
      }
      for (const rawKey of RAW_BLOCK_KEYS) {
        assert.equal(new RegExp(`"${rawKey}"\\s*:`).test(res.text), false,
          `${label}: raw "${rawKey}" block must be absent`);
      }

      const again = await request(app, 'GET');
      assert.equal(again.status, 200);
      assert.deepEqual(withoutClocks(again.body), withoutClocks(res.body),
        `${label}: repeated GET is deterministic apart from clocks`);

      // Query input must not alter a valid response either.
      const query = new URLSearchParams({
        status: 'Verified',
        verified: 'true',
        runtimeRoot: `/Users/private/${SENTINEL}`,
        now: '2030-01-01T00:00:00Z',
      });
      const injected = await request(app, 'GET', { path: `${ROUTE}?${query}` });
      assert.equal(injected.status, 200);
      assert.equal(injected.text.includes(SENTINEL), false, `${label}: query sentinel not echoed`);
      assert.deepEqual(withoutClocks(injected.body), withoutClocks(res.body),
        `${label}: request query does not steer the response`);

      const head = await request(app, 'HEAD');
      assert.equal(head.status, 200, `${label}: valid HEAD is 200`);
      assert.equal(head.text, '');
    }
  } finally {
    valid.cleanup();
  }
});

test('W449 negative controls: root observability is re-read per request (200 -> 503 -> 200 as the root files are broken and restored) and a prior throwing handler does not poison a healthy handler', async () => {
  const valid = makeValidRoot();
  try {
    const app = routeApp(minimalDeps(valid.root));
    assert.equal((await request(app, 'GET')).status, 200, 'baseline valid root is 200');

    rmSync(join(valid.root, 'package.json'));
    assertContentFree503(await request(app, 'GET'), 'package.json removed', [valid.root, valid.base]);
    writeValidRootFiles(valid.root, valid.base);
    assert.equal((await request(app, 'GET')).status, 200, 'package.json restored -> 200');

    rmSync(join(valid.root, 'scripts', 'shall.mjs'));
    assertContentFree503(await request(app, 'GET'), 'scripts/shall.mjs removed', [valid.root, valid.base]);
    writeValidRootFiles(valid.root, valid.base);
    assert.equal((await request(app, 'GET')).status, 200, 'scripts/shall.mjs restored -> 200');

    writeFileSync(join(valid.root, 'package.json'), JSON.stringify({ name: 'shall-control-center' }));
    assertContentFree503(await request(app, 'GET'), 'package.json version removed', [valid.root, valid.base]);
    writeValidRootFiles(valid.root, valid.base);
    assert.equal((await request(app, 'GET')).status, 200, 'package.json version restored -> 200');

    const throwingApp = routeApp(appLikeDeps(valid.root, {
      readinessLatest: () => { throw new Error(`${SENTINEL} readiness failure`); },
    }));
    assertContentFree503(await request(throwingApp, 'GET'), 'throwing handler', [valid.root, valid.base]);

    const healthy = await request(routeApp(appLikeDeps(valid.root)), 'GET');
    assert.equal(healthy.status, 200, 'a separate healthy handler still answers 200');
    assert.equal(healthy.body.status, 'Unknown');
    assert.equal(healthy.body.verified, false);
  } finally {
    valid.cleanup();
  }
});

test('W449 static independent: one exported all-method registration, only c.req.method is read, no write/network/child-process API, and app.js keeps the owner gate plus SOURCE_ROOT wiring', () => {
  assert.equal(ROUTE, '/api/v1/v7/release/provenance');
  const helper = readFileSync(join(HERE, '../src/releaseRoute.js'), 'utf8');
  assert.equal((helper.match(/app\.all\(RELEASE_PROVENANCE_ROUTE_PATH/g) ?? []).length, 1,
    'the route is registered exactly once via app.all');
  assert.equal((helper.match(/\bc\.req\./g) ?? []).length, 1, 'only one c.req read');
  assert.match(helper, /c\.req\.method/);
  assert.equal(/c\.req\.(?:query|param|header|json|text|raw|formData|arrayBuffer)\b/.test(helper), false,
    'no request query/param/header/body is read');
  assert.equal(/node:fs|node:child_process|node:http|node:https|node:net|node:sqlite|writeFile|appendFile|mkdir|rename|unlink|rmSync|createWriteStream|child_process|execFile|execSync|spawn\s*\(|\bfetch\s*\(/.test(helper), false,
    'no write/network/child-process API in the route module');
  assert.equal((helper.match(/^import\b/gm) ?? []).length, 2, 'two read-only imports: the adapter + the IMM-02 gate precondition');
  assert.deepEqual([...helper.matchAll(/from '([^']+)';/g)].map((m) => m[1]).sort(),
    ['./evidenceGateReleasePrecondition.js', './releaseProvenanceAdapter.js']);
  assert.equal(typeof createReleaseProvenanceRouteHandler, 'function');
  assert.equal(typeof registerReleaseProvenanceRoute, 'function');

  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  const gateSource = readFileSync(join(HERE, '../src/requestAuthGate.js'), 'utf8');
  assert.equal((appSource.match(/registerReleaseRoute\(app, \{/g) ?? []).length, 1,
    'app.js registers the release route once');
  // APPJS-EXTRACTION-5: the auth gate body now lives in requestAuthGate.js.
  const gateStart = gateSource.indexOf("if (path === '/api/v1/v7/release/provenance') {");
  assert.ok(gateStart > 0, 'requestAuthGate.js has the release provenance owner gate');
  const gateWindow = gateSource.slice(gateStart, gateStart + 600);
  assert.match(gateWindow, /authIsInstanceOwner\(ctx\)/, 'owner check must remain');
  assert.match(gateWindow, /authz\/route-not-wired/, 'the 403 owner-gate branch must remain');
  const registrationStart = appSource.indexOf('registerReleaseRoute(app, {');
  assert.ok(registrationStart > 0);
  const registration = appSource.slice(registrationStart, registrationStart + 700);
  assert.match(registration, /runtimeRoot: SOURCE_ROOT/);
  assert.match(registration, /health: runtimeHealthIdentity/);
  assert.match(registration, /databaseReadiness: readDatabaseReadiness/);
  assert.match(registration, /readinessLatest: \(\) => v7Readiness\.latest\(\)/);
});
