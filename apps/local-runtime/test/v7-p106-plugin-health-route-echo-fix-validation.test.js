// V7.1 P1-06 / SW-472 / R05 — INDEPENDENT validation of the SW-464 trusted-echo
// scrub fix (w453 F1 + F2) for the owner-only GET /api/v1/plugins/health route.
//
// Validation only: NO source file is edited by this slice. The suite exercises
// the real registered handler (real Hono app + real default adapter) and an
// injected buildBundle seam to prove that the two server-side echo slots —
// top-level `scope.workspaceId` and top-level `asOf` — now cross the same
// scrubWireText boundary as every other string, while a valid workspace id /
// ISO instant is untouched and the 200/auth/405/no-store/one-clock contract is
// unchanged.
//
// Synthetic only: runtime-built ghp_ token and /Users/w472-synthetic path. No
// real credential, no real path, no network, no SQLite/store, no user data.
// The "pre-fix projection" control is a plain object built in this test from
// *already fetched* valid data — production source is never touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Hono } from 'hono';

import {
  PLUGIN_HEALTH_ADAPTER_SCHEMA,
  PLUGIN_HEALTH_ADAPTER_VERSION,
  buildPluginHealthBundle,
} from '../src/pluginHealthAdapter.js';
import {
  PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  PLUGIN_HEALTH_ROUTE_METHOD,
  PLUGIN_HEALTH_ROUTE_PATH,
  PLUGIN_HEALTH_ROUTE_SCHEMA,
  PLUGIN_HEALTH_ROUTE_VERSION,
  registerPluginHealthRoute,
  scrubWireText,
} from '../src/pluginHealthRoute.js';

const NOW_MS = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const OWNER_ID = 'user_w472_owner';
const OWNER_WORKSPACE_ID = 'ws_w472_owner';
const OWNER_AUTH = Object.freeze({ principal: Object.freeze({ userId: OWNER_ID }) });
const OTHER_AUTH = Object.freeze({ principal: Object.freeze({ userId: 'user_w472_other' }) });

// Built at runtime so this file contains no credential-shaped literal.
const SYNTHETIC_TOKEN = ['ghp_', 'W472PluginRouteEchoValidationSyntheticToken0123456789'].join('');
const SYNTHETIC_PATH = '/Users/w472-synthetic/private/echo-fixture.json';
const HOSTILE_WORKSPACE_ID = `ws_${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
const FORGED_AS_OF = `${SYNTHETIC_PATH} ${SYNTHETIC_TOKEN}`;

// Strings that must never appear in any reply or scrubbed field.
const RAW_LEAK_NEEDLES = Object.freeze([
  SYNTHETIC_TOKEN,
  'ghp_',
  SYNTHETIC_PATH,
  '/Users/w472-synthetic',
  'echo-fixture.json',
  'file://',
]);

const GENERIC_500_BODY = Object.freeze({
  ok: false,
  schema: PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  version: PLUGIN_HEALTH_ROUTE_VERSION,
  readOnly: true,
  code: 'plugin_health_failed',
  error: 'plugin health could not be evaluated',
});

const ROUTE_DOC_PATH = '../../../docs/implementation/workstreams/v7-p106-plugin-health-route.md';
const ROUTE_TEST_PATH = './v7-p106-plugin-health-route.test.js';

function leaksIn(text) {
  return RAW_LEAK_NEEDLES.filter((needle) => text.includes(needle));
}

function assertNoRawLeak(text, label) {
  assert.deepEqual(leaksIn(text), [], `${label}: raw token/path leaked`);
}

function assertBothMarkers(text, label) {
  assert.match(text, /\[redacted\]/, `${label}: credential marker missing`);
  assert.match(text, /\[path redacted\]/, `${label}: path marker missing`);
}

function expectNoStore(res) {
  assert.equal(res.headers.get('cache-control'), 'no-store');
}

/** The unchanged 200 wire shape: top-level constants, 40 rows, 7/8/25 split. */
function expectWireShape(body, { adapterSchema = PLUGIN_HEALTH_ADAPTER_SCHEMA } = {}) {
  assert.equal(body.ok, true);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.catalogCount, 40);
  assert.equal(body.report.summary.total, 40);
  const counts = body.report.summary.implementationCounts;
  assert.equal(counts['local-adapter'], 7);
  assert.equal(counts['oauth-flow'], 8);
  assert.equal(counts['credential-gated'], 25);
  assert.equal(body.adapter.schema, adapterSchema);
  assert.equal(body.adapter.version, PLUGIN_HEALTH_ADAPTER_VERSION);
  assert.deepEqual(Object.keys(body.scope), ['workspaceId']);
}

/** Real Hono app + real registered handler; every injected dep is counted. */
function makeHarness(options = {}) {
  const calls = { owner: 0, resolve: 0, collect: 0, now: 0, build: 0 };
  const collected = [];
  const resolveScope = options.resolveScope
    ?? (() => ({ ok: true, scope: { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID } }));

  const deps = {
    getAuthContext: (c) => {
      const mode = c.req.header('x-w472-auth');
      if (mode === 'owner') return OWNER_AUTH;
      if (mode === 'other') return OTHER_AUTH;
      return null;
    },
    isInstanceOwner: (ctx) => {
      calls.owner += 1;
      return ctx === OWNER_AUTH;
    },
    resolveScope: (c, ctx) => {
      calls.resolve += 1;
      return resolveScope(c, ctx);
    },
    collectSources: (scope) => {
      calls.collect += 1;
      collected.push(scope);
      return {};
    },
    now: () => {
      calls.now += 1;
      return NOW_MS;
    },
  };
  // When omitted, the handler's real default buildPluginHealthBundle runs.
  if (options.buildBundle !== undefined) {
    deps.buildBundle = (sources, opts) => {
      calls.build += 1;
      return options.buildBundle(sources, opts);
    };
  }

  const app = new Hono();
  registerPluginHealthRoute(app, deps);
  // The app.js catch-all, registered after the health route (route must win).
  app.get('/api/v1/plugins/:id', (c) => c.json({ error: 'plugin not found' }, 404));

  return {
    app,
    calls,
    collected,
    deps,
    request({ method = 'GET', auth = 'owner', query = '' } = {}) {
      const headers = auth === null ? {} : { 'x-w472-auth': auth };
      return app.request(`http://localhost${PLUGIN_HEALTH_ROUTE_PATH}${query}`, { method, headers });
    },
  };
}

/** A clean, cloned real bundle we can poison for the injected-buildBundle seam. */
function cleanBundle() {
  return buildPluginHealthBundle({}, { now: NOW_MS });
}

/** Poison every allowed field family with the synthetic token + path. */
function poisonedBundle() {
  const bundle = structuredClone(cleanBundle());
  bundle.schema = `shall.pluginHealthAdapter.v1 ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
  bundle.report.asOf = FORGED_AS_OF;
  bundle.report.rows[0].summary = `row summary ${SYNTHETIC_TOKEN} at ${SYNTHETIC_PATH}`;
  bundle.report.rows[0].remedy.steps[0] = `open ${SYNTHETIC_PATH} with ${SYNTHETIC_TOKEN}`;
  bundle.report.sources[0].error = `source error ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
  bundle.provenance.notes = [`note ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`];
  bundle.canonical.schema = `canonical ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
  bundle.canonical.asOf = `file://${SYNTHETIC_PATH} ${SYNTHETIC_TOKEN}`;
  bundle.canonical.providers = [{
    providerId: 'github',
    state: 'unknown',
    reason: `reason ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`,
  }];
  bundle.limitations = [`limit ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`];
  return bundle;
}

// ---------------------------------------------------------------------------
// 1. Hostile resolver workspaceId — top-level scope echo scrubbed
// ---------------------------------------------------------------------------

test('SW-472 R05: hostile resolver workspaceId is scrubbed at the top-level scope echo without changing the 40-row report', async () => {
  const clean = makeHarness();
  const cleanRes = await clean.request();
  assert.equal(cleanRes.status, 200);
  expectNoStore(cleanRes);
  const cleanBody = await cleanRes.json();
  expectWireShape(cleanBody);

  const hostile = makeHarness({
    resolveScope: () => ({
      ok: true,
      scope: {
        userKey: OWNER_ID,
        workspaceId: HOSTILE_WORKSPACE_ID,
        // Extra resolver fields must never be copied into the reply.
        token: SYNTHETIC_TOKEN,
        ownerId: OWNER_ID,
      },
    }),
  });
  // A request-supplied query echo must not influence the server-derived scope.
  const res = await hostile.request({ query: `?workspaceId=${encodeURIComponent(HOSTILE_WORKSPACE_ID)}&userKey=OTHER` });
  assert.equal(res.status, 200);
  expectNoStore(res);
  const text = await res.text();
  assertNoRawLeak(JSON.stringify([...res.headers.entries()]), 'hostile workspaceId reply headers');
  const body = JSON.parse(text);

  expectWireShape(body);
  assertNoRawLeak(text, 'hostile workspaceId reply');
  assertBothMarkers(body.scope.workspaceId, 'scrubbed scope.workspaceId');
  assert.notEqual(body.scope.workspaceId, HOSTILE_WORKSPACE_ID);
  assert.equal(body.scope.workspaceId, scrubWireText(HOSTILE_WORKSPACE_ID));
  assert.equal(text.includes(OWNER_ID), false, 'owner userKey / extra scope fields are never echoed');

  // Valid top-level asOf is unaffected and equals report.asOf.
  assert.equal(body.asOf, NOW_ISO);
  assert.equal(body.report.asOf, NOW_ISO);
  assert.equal(body.canonical.asOf, NOW_ISO);
  assert.equal(body.provenance.asOf, NOW_ISO);

  // Scrubbing happens at the wire boundary only: the collector got the exact
  // pre-scrub validated scope, and report/canonical/provenance are unchanged.
  assert.deepEqual(hostile.collected, [{ userKey: OWNER_ID, workspaceId: HOSTILE_WORKSPACE_ID }]);
  assert.deepEqual(body.report, cleanBody.report);
  assert.deepEqual(body.canonical, cleanBody.canonical);
  assert.deepEqual(body.provenance, cleanBody.provenance);

  // Default real adapter ran (buildBundle omitted → no build counter) and the
  // response deep-equals the direct adapter + wire projection for the same
  // clean scope (the only difference is the scrubbed scope echo).
  const expected = buildPluginHealthBundle({}, { now: NOW_MS });
  assert.equal(JSON.stringify(body.report), JSON.stringify(expected.report));
  assert.equal(hostile.calls.build, 0);
  assert.equal(hostile.calls.owner, 1);
  assert.equal(hostile.calls.resolve, 1);
  assert.equal(hostile.calls.collect, 1);
  assert.equal(hostile.calls.now, 1);
});

// ---------------------------------------------------------------------------
// 2. Valid workspace id / ISO instant unchanged (no over-redaction)
// ---------------------------------------------------------------------------

test('SW-472 R05: valid workspace id and ISO asOf are unchanged (no over-redaction) with 200/40 rows/no-store', async () => {
  const harness = makeHarness();
  const res = await harness.request();
  assert.equal(res.status, 200);
  expectNoStore(res);
  const text = await res.text();
  const body = JSON.parse(text);

  expectWireShape(body);
  assert.equal(text.includes('[redacted]'), false, 'a valid reply must not contain a redaction marker');
  assert.equal(text.includes('[path redacted]'), false, 'a valid reply must not contain a path marker');

  assert.equal(body.scope.workspaceId, OWNER_WORKSPACE_ID);
  assert.equal(body.asOf, NOW_ISO);
  assert.equal(body.report.asOf, NOW_ISO);
  assert.equal(body.canonical.asOf, NOW_ISO);
  assert.equal(body.provenance.asOf, NOW_ISO);
  assert.equal(body.adapter.schema, PLUGIN_HEALTH_ADAPTER_SCHEMA);
  assert.equal(body.adapter.version, PLUGIN_HEALTH_ADAPTER_VERSION);

  assert.deepEqual(harness.collected, [{ userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }]);
  assert.deepEqual(harness.calls, { owner: 1, resolve: 1, collect: 1, now: 1, build: 0 });
});

// ---------------------------------------------------------------------------
// 3. Injected-buildBundle forged report.asOf — top-level asOf scrubbed and
//    report.asOf matches the top-level asOf after the scrub
// ---------------------------------------------------------------------------

test('SW-472 R05: injected-bundle forged report.asOf is scrubbed at top level and report.asOf equals the top-level asOf after scrub', async () => {
  const base = cleanBundle();
  const harness = makeHarness({
    buildBundle: () => ({
      ...base,
      report: { ...base.report, asOf: FORGED_AS_OF },
    }),
  });
  const res = await harness.request();
  assert.equal(res.status, 200);
  expectNoStore(res);
  const text = await res.text();
  assertNoRawLeak(JSON.stringify([...res.headers.entries()]), 'forged asOf reply headers');
  const body = JSON.parse(text);

  expectWireShape(body);
  assertNoRawLeak(text, 'forged asOf reply');
  assertBothMarkers(body.asOf, 'scrubbed top-level asOf');
  assert.notEqual(body.asOf, FORGED_AS_OF);
  assert.equal(body.asOf, scrubWireText(FORGED_AS_OF));
  // The fix's invariant: after the scrub, report.asOf and top-level asOf agree.
  assert.equal(body.report.asOf, body.asOf);
  assertBothMarkers(body.report.asOf, 'scrubbed report.asOf');
  assert.equal(body.report.rows.length, 40);
  assert.equal(harness.calls.now, 1);
  assert.equal(harness.calls.build, 1);
  assert.equal(harness.calls.resolve, 1);
  assert.equal(harness.calls.collect, 1);

  // Control: the same injected seam with a real ISO asOf stays exact.
  const validHarness = makeHarness({ buildBundle: () => structuredClone(base) });
  const validRes = await validHarness.request();
  assert.equal(validRes.status, 200);
  expectNoStore(validRes);
  const validBody = await validRes.json();
  assert.equal(validBody.asOf, NOW_ISO);
  assert.equal(validBody.report.asOf, NOW_ISO);
  assert.equal(JSON.stringify(validBody).includes('[path redacted]'), false);
});

// ---------------------------------------------------------------------------
// 4. Deep-scrubbed other fields through the handler
// ---------------------------------------------------------------------------

test('SW-472 R05: adapter schema, report rows/sources, provenance, canonical and limitations are deep-scrubbed; no raw token/path anywhere', async () => {
  const bundle = poisonedBundle();
  // Sanity: the poison is really in the input, proving scrubbing is load-bearing.
  const rawInput = JSON.stringify(bundle);
  assert.ok(leaksIn(rawInput).length >= 2, 'poisoned bundle must contain raw markers before scrubbing');

  const harness = makeHarness({
    resolveScope: () => ({
      ok: true,
      scope: {
        userKey: OWNER_ID,
        workspaceId: HOSTILE_WORKSPACE_ID,
        token: SYNTHETIC_TOKEN,
        extra: SYNTHETIC_PATH,
      },
    }),
    buildBundle: () => bundle,
  });
  const res = await harness.request();
  assert.equal(res.status, 200);
  expectNoStore(res);
  const text = await res.text();
  assertNoRawLeak(JSON.stringify([...res.headers.entries()]), 'deep-scrub reply headers');
  const body = JSON.parse(text);

  expectWireShape(body, { adapterSchema: scrubWireText(bundle.schema) });
  assertNoRawLeak(text, 'deep-scrub reply');
  assert.equal(text.includes(OWNER_ID), false, 'extra scope fields never copied');
  assert.deepEqual(body.scope, { workspaceId: scrubWireText(HOSTILE_WORKSPACE_ID) });

  // Top-level echo pair + every deep string family.
  assert.equal(body.asOf, scrubWireText(FORGED_AS_OF));
  assert.equal(body.report.asOf, body.asOf);
  assertBothMarkers(body.asOf, 'deep-scrub asOf');
  assert.equal(body.adapter.schema, scrubWireText(bundle.schema));
  assertBothMarkers(body.adapter.schema, 'deep-scrub adapter.schema');
  assert.equal(body.report.rows[0].summary, scrubWireText(bundle.report.rows[0].summary));
  assertBothMarkers(body.report.rows[0].summary, 'deep-scrub row summary');
  assert.equal(
    body.report.rows[0].remedy.steps[0],
    scrubWireText(bundle.report.rows[0].remedy.steps[0]),
  );
  assertBothMarkers(body.report.rows[0].remedy.steps[0], 'deep-scrub row remedy');
  assert.equal(body.report.sources[0].error, scrubWireText(bundle.report.sources[0].error));
  assertBothMarkers(body.report.sources[0].error, 'deep-scrub report source error');
  assert.equal(body.provenance.notes[0], scrubWireText(bundle.provenance.notes[0]));
  assertBothMarkers(body.provenance.notes[0], 'deep-scrub provenance note');
  assert.equal(body.canonical.asOf, scrubWireText(bundle.canonical.asOf));
  assertBothMarkers(body.canonical.asOf, 'deep-scrub canonical.asOf');
  assert.equal(body.canonical.schema, scrubWireText(bundle.canonical.schema));
  assert.equal(body.canonical.providers[0].reason, scrubWireText(bundle.canonical.providers[0].reason));
  assertBothMarkers(body.canonical.providers[0].reason, 'deep-scrub canonical provider reason');
  assert.equal(body.limitations[0], scrubWireText(bundle.limitations[0]));
  assertBothMarkers(body.limitations[0], 'deep-scrub limitation');

  // The report still has 40 rows and the implementation split is untouched.
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.summary.implementationCounts['local-adapter'], 7);
  assert.equal(body.report.summary.implementationCounts['oauth-flow'], 8);
  assert.equal(body.report.summary.implementationCounts['credential-gated'], 25);
});

// ---------------------------------------------------------------------------
// 5. Preserved 200/auth/405/no-store/one-clock contract
// ---------------------------------------------------------------------------

test('SW-472 R05: auth 401/403, non-GET 405 + Allow GET, no-store, and one clock read are unchanged by the scrub fix', async () => {
  const harness = makeHarness();

  const missing = await harness.request({ auth: null });
  assert.equal(missing.status, 401);
  expectNoStore(missing);
  const missingBody = await missing.json();
  assert.equal(missingBody.ok, false);
  assert.equal(missingBody.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
  assert.equal(missingBody.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(missingBody.code, 'auth/not-signed-in');
  assert.deepEqual(harness.calls, { owner: 0, resolve: 0, collect: 0, now: 0, build: 0 });

  const other = await harness.request({ auth: 'other' });
  assert.equal(other.status, 403);
  expectNoStore(other);
  const otherBody = await other.json();
  assert.equal(otherBody.code, 'authz/route-not-wired');
  assert.deepEqual(harness.calls, { owner: 1, resolve: 0, collect: 0, now: 0, build: 0 });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
    const res = await harness.request({ method });
    assert.equal(res.status, 405, `${method} must be 405`);
    expectNoStore(res);
    assert.equal(res.headers.get('allow'), PLUGIN_HEALTH_ROUTE_METHOD);
    if (method !== 'HEAD') {
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.code, 'method_not_allowed');
      assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    }
    assert.deepEqual(
      harness.calls,
      { owner: 1, resolve: 0, collect: 0, now: 0, build: 0 },
      `${method} must not read auth/scope/source/clock`,
    );
  }

  const ok = await harness.request();
  assert.equal(ok.status, 200);
  expectNoStore(ok);
  const body = await ok.json();
  expectWireShape(body);
  assert.equal(body.scope.workspaceId, OWNER_WORKSPACE_ID);
  assert.equal(body.asOf, NOW_ISO);
  // One owner check, one resolver, one collector, one clock read for the GET.
  assert.deepEqual(harness.calls, { owner: 2, resolve: 1, collect: 1, now: 1, build: 0 });
});

// ---------------------------------------------------------------------------
// 6. F2 — route doc count 15 and actual route test file count 15
// ---------------------------------------------------------------------------

test('SW-472 R05: route workstream doc says 15 tests and v7-p106-plugin-health-route.test.js really has 15 test() cases (w453 F2)', () => {
  const doc = readFileSync(fileURLToPath(new URL(ROUTE_DOC_PATH, import.meta.url)), 'utf8');
  const routeTests = readFileSync(fileURLToPath(new URL(ROUTE_TEST_PATH, import.meta.url)), 'utf8');

  const caseCount = (routeTests.match(/^test\(/gm) ?? []).length;
  assert.equal(caseCount, 15, 'route test file must contain exactly 15 test() cases');

  assert.equal(doc.includes('15/15'), true, 'route doc must report 15/15');
  assert.equal(doc.includes('## 5. Tests — 15 cases'), true, 'route doc §5 heading must say 15 cases');

  // The §5 case table must enumerate exactly case numbers 1..15.
  const sectionStart = doc.indexOf('## 5. Tests — 15 cases');
  const sectionEnd = doc.indexOf('## 6.', sectionStart);
  assert.ok(sectionStart >= 0 && sectionEnd > sectionStart, 'route doc §5 section must exist');
  const section = doc.slice(sectionStart, sectionEnd);
  const numbers = [...section.matchAll(/^\| (\d+) \|/gm)].map((m) => Number(m[1]));
  assert.deepEqual(numbers, Array.from({ length: 15 }, (_, i) => i + 1));

  // Stale 14-test count claims must be gone (row "#14" is fine and covered above).
  assert.equal(doc.includes('14/14'), false, 'stale 14/14 count must be gone');
  assert.equal(doc.includes('Tests — 14 cases'), false, 'stale 14-case heading must be gone');
  assert.equal(doc.includes('14 cases'), false, 'stale "14 cases" wording must be gone');

  // The route doc's scrubbing contract names the fixed top-level fields.
  assert.match(doc, /top-level `asOf` and `scope\.workspaceId`/);
});

// ---------------------------------------------------------------------------
// 7. Negative controls for the leak detector / scrub boundary
// ---------------------------------------------------------------------------

test('SW-472 R05 negative controls: the leak detector flags the raw bundle and a pre-fix echo projection, while the fixed reply passes; token-only/path-only poisons get their own marker', async () => {
  const bundle = cleanBundle();
  // Control A: the raw adapter bundle carries no synthetic token/path (clean).
  assert.deepEqual(leaksIn(JSON.stringify(bundle)), []);

  // Control B: a poisoned bundle is caught by the detector.
  const rawAsOf = FORGED_AS_OF;
  const rawWs = HOSTILE_WORKSPACE_ID;
  const rawPoison = JSON.parse(JSON.stringify(bundle));
  rawPoison.report.asOf = rawAsOf;
  const rawPoisonText = JSON.stringify(rawPoison);
  assert.ok(leaksIn(rawPoisonText).includes(SYNTHETIC_TOKEN));
  assert.ok(leaksIn(rawPoisonText).includes(SYNTHETIC_PATH));

  // Control C: a "pre-fix projection" (what the handler would have returned
  // before SW-464: raw top-level echo slots next to the valid scrubbed body)
  // is caught by the same detector used on the fixed reply — so the passing
  // no-leak assertion below is not vacuous.
  const cleanRes = await makeHarness().request();
  assert.equal(cleanRes.status, 200);
  const cleanBody = await cleanRes.json();
  const preFixProjection = {
    ...cleanBody,
    asOf: rawAsOf,
    scope: { workspaceId: rawWs },
  };
  const preFixText = JSON.stringify(preFixProjection);
  assert.ok(leaksIn(preFixText).includes(SYNTHETIC_TOKEN), 'detector must flag a raw token');
  assert.ok(leaksIn(preFixText).includes(SYNTHETIC_PATH), 'detector must flag a raw path');

  // Control D: a fixed handler reply for the same hostile inputs passes.
  const harness = makeHarness({
    resolveScope: () => ({
      ok: true,
      scope: { userKey: OWNER_ID, workspaceId: HOSTILE_WORKSPACE_ID },
    }),
    buildBundle: () => ({ ...bundle, report: { ...bundle.report, asOf: FORGED_AS_OF } }),
  });
  const fixed = await harness.request();
  assert.equal(fixed.status, 200);
  expectNoStore(fixed);
  const fixedText = await fixed.text();
  assertNoRawLeak(JSON.stringify([...fixed.headers.entries()]), 'fixed reply headers');
  const fixedBody = JSON.parse(fixedText);
  assert.deepEqual(leaksIn(fixedText), []);
  assert.equal(fixedBody.asOf, scrubWireText(FORGED_AS_OF));
  assert.equal(fixedBody.report.asOf, fixedBody.asOf);
  assert.equal(fixedBody.scope.workspaceId, scrubWireText(HOSTILE_WORKSPACE_ID));

  // Control E: single-marker poisons each get exactly their own marker (no
  // over-broad marker substitution).
  const tokenOnly = scrubWireText(`ws_${SYNTHETIC_TOKEN}`);
  assert.match(tokenOnly, /\[redacted\]/);
  assert.equal(tokenOnly.includes('[path redacted]'), false);
  const pathOnly = scrubWireText(`ws_${SYNTHETIC_PATH}`);
  assert.match(pathOnly, /\[path redacted\]/);
  assert.equal(pathOnly.includes('[redacted]'), false);

  // Control F: a clean valid reply has neither marker (no collateral scrub).
  assert.equal(JSON.stringify(cleanBody).includes('[redacted]'), false);
  assert.equal(JSON.stringify(cleanBody).includes('[path redacted]'), false);
});

// ---------------------------------------------------------------------------
// 8. Negative control: asOf must still be a present string after the fix
// ---------------------------------------------------------------------------

test('SW-472 R05: after the scrub fix an injected bundle with missing/empty asOf still fails closed with 500 and no-store', async () => {
  for (const badAsOf of [undefined, '', null, 42]) {
    const base = cleanBundle();
    const report = { ...base.report, asOf: badAsOf };
    const harness = makeHarness({ buildBundle: () => ({ ...base, report }) });
    const res = await harness.request();
    assert.equal(res.status, 500, `asOf ${String(badAsOf)} must fail closed`);
    expectNoStore(res);
    const body = await res.json();
    assert.deepEqual(body, GENERIC_500_BODY);
    assert.equal(JSON.stringify(body).includes(SYNTHETIC_TOKEN), false);
    assert.equal(harness.calls.now, 1, 'clock is read once before the adapter/bundle failure');
    assert.equal(harness.calls.owner, 1);
    assert.equal(harness.calls.resolve, 1);
    assert.equal(harness.calls.collect, 1);
  }
});
