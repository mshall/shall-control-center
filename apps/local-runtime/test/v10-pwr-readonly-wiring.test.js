// V10 POWER-RECOVERY — unit tests for the owner-only READ-ONLY route wiring.
//
// Pure, keychain-free, no app / no DB / no network / no OS probe. Covers:
//   * absent server input -> honest untested defaults (never a fake ready)
//   * trusted injected facts -> real evaluator output flows through
//   * per-model matrix (Intel MacBookPro16,1 explicit untested by default)
//   * the handler's auth / owner / 405 / zero-argument reader contract
//   * request query/header/body fields never reach the reader
//   * no POST/execute route, no probes, app.js minimal additive registration.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildPowerRecoveryReport,
  createPowerRecoveryRouteHandler,
  registerV7PowerRecoveryRoute,
  POWER_RECOVERY_ROUTE_ERROR_CODES,
  POWER_RECOVERY_ROUTE_LIMITATIONS,
  POWER_RECOVERY_ROUTE_PATH,
  POWER_RECOVERY_ROUTE_SCHEMA,
  POWER_RECOVERY_ROUTE_VERSION,
  resolvePowerRecoveryInput,
} from '../src/v7PowerRecoveryWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const ISO = new Date(NOW).toISOString();

const OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: { userId: 'u_owner_w620', accountId: 'a_owner_w620', status: 'active' },
  session: { accountId: 'a_owner_w620' },
});

function fullFacts() {
  return {
    architecture: { platform: 'macos', architecture: 'x86_64', modelIdentifier: 'MacBookPro16,1' },
    os: { supported: true, securitySupported: true },
    agents: [{ id: 'agent-a', installed: true, compatible: true }],
    tools: [{ id: 'git', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 80 },
    thermal: { pressure: 'nominal', temperatureC: 50 },
    resource: { memoryFreePercent: 40, diskFreePercent: 30 },
    network: { adapters: [{ type: 'wifi', connected: true }] },
    wake: { wolSupported: true, acRestoreSupported: true },
    lid: { closed: false, clamshellMode: false, externalDisplayConnected: true },
    login: { fileVaultEnabled: true, loginRequiredAfterSleep: true, autoLoginEnabled: false },
    relay: {
      kind: 'independent-lan-relay', independent: true, alwaysOn: true,
      trusted: true, available: true, publicPortsExposed: false, lastHeartbeatAt: ISO,
    },
  };
}
const INTEL_HARDWARE_EVIDENCE = Object.freeze({
  modelId: 'macbook-pro-16-2019-intel', architecture: 'x86_64',
  buildArchitecture: 'x86_64', kind: 'hardware', passed: true,
});

function validReadReport(overrides = {}) {
  const report = buildPowerRecoveryReport({ now: NOW });
  return { ...report, ...overrides };
}

// ---------------------------------------------------------------------------
// T1 — absent trusted input -> honest all-untested report, no fake ready
// ---------------------------------------------------------------------------
test('W620 default (absent powerRecoveryInput): verdict untested, 12 untested checks, 9 untested capabilities, 70 untested matrix rows, Intel MacBookPro16,1 untested, state unreachable, no probes', () => {
  const report = buildPowerRecoveryReport({ now: NOW });
  assert.equal(report.schema, POWER_RECOVERY_ROUTE_SCHEMA);
  assert.equal(report.version, POWER_RECOVERY_ROUTE_VERSION);
  assert.equal(report.readOnly, true);
  assert.equal(report.actionsAvailable, false);
  assert.equal(report.syntheticOnly, true);
  assert.equal(report.probesPerformed, false);
  assert.equal(report.asOf, ISO);
  assert.deepEqual(report.provenance, {
    source: 'absent_default', provided: false, requestDerived: false, probesPerformed: false,
  });
  assert.equal(report.verdict, 'untested');
  assert.equal(report.readiness.schema, 'shall.powerRecovery.readiness.v1');
  assert.equal(report.readiness.verdict, 'untested');
  assert.equal(report.readiness.syntheticOnly, true);
  assert.equal(report.readiness.probesPerformed, false);
  assert.equal(report.readiness.checks.length, 12);
  assert.ok(report.readiness.checks.every((check) => check.status === 'untested'));
  assert.equal(report.readiness.capabilities.length, 9);
  assert.ok(report.readiness.capabilities.every((cap) => cap.status === 'untested'));
  assert.equal(report.readiness.relay.status, 'untested');
  assert.equal(report.readiness.relay.usableForWake, false);
  assert.equal(report.relay.status, 'untested');
  assert.deepEqual(report.power, { acConnected: null, batteryPercent: null, present: null });
  assert.equal(report.powerState.schema, 'shall.powerRecovery.state.v1');
  assert.equal(report.powerState.state, 'unreachable');
  assert.equal(report.powerState.reason, 'no_fresh_evidence');
  assert.equal(report.powerState.confidence, 'unknown');
  assert.equal(report.powerState.probesPerformed, false);
  assert.equal(report.matrix.schema, 'shall.powerRecovery.matrix.v1');
  assert.deepEqual(report.matrix.summary, {
    models: 5, scenariosPerModel: 14, totalRows: 70, supported: 0, unsupported: 0, untested: 70,
  });
  assert.equal(report.matrix.rows.length, 70);
  assert.ok(report.matrix.rows.every((row) => row.status === 'untested' && row.recoveryMs === null && row.dataLoss === null));
  assert.equal(report.models.length, 5);
  const intel = report.models.find((model) => model.id === 'macbook-pro-16-2019-intel');
  assert.equal(intel.modelIdentifier, 'MacBookPro16,1');
  assert.equal(intel.architecture, 'x86_64');
  assert.equal(intel.status, 'untested');
  assert.equal(intel.supported, 0);
  assert.equal(intel.unsupported, 0);
  assert.equal(intel.untested, 14);
  assert.equal(intel.total, 14);
  assert.equal(intel.inheritsAppleSiliconStartupBehavior, false);
  assert.ok(report.models.every((model) => model.status === 'untested'));
  assert.equal(report.limits.syntheticOnly, true);
  assert.equal(report.limits.probesPerformed, false);
  assert.equal(report.limits.realPowerActions, 0);
  assert.equal(report.limits.realNetworkActions, 0);
  assert.equal(report.limits.publicPortsAllowed, false);
  assert.deepEqual(report.limitations, POWER_RECOVERY_ROUTE_LIMITATIONS);
  assert.ok(report.states.includes('unreachable'));
  assert.ok(report.states.includes('ready'));
  assert.ok(!JSON.stringify(report).includes('"verdict":"ready"'), 'default report never claims ready');
});

// ---------------------------------------------------------------------------
// T2 — trusted injected facts flow through; no evidence is still not ready
// ---------------------------------------------------------------------------
test('W620 trusted injected facts: full facts + matching hardware evidence -> ready; facts without matching evidence stay untested (never promoted by facts alone)', () => {
  const input = { modelId: 'macbook-pro-16-2019-intel', facts: fullFacts(), evidence: [INTEL_HARDWARE_EVIDENCE] };
  const before = JSON.stringify(input);
  const ready = buildPowerRecoveryReport({ powerRecoveryInput: input, now: NOW });
  assert.equal(JSON.stringify(input), before, 'the trusted input is not mutated');
  assert.equal(ready.provenance.source, 'server_injected');
  assert.equal(ready.provenance.provided, true);
  assert.equal(ready.verdict, 'ready');
  assert.equal(ready.readiness.verdict, 'ready');
  assert.ok(ready.readiness.checks.every((check) => check.status === 'supported'));
  assert.ok(ready.readiness.capabilities.every((cap) => cap.status === 'supported'));
  assert.equal(ready.relay.status, 'supported');
  assert.equal(ready.readiness.model.supportStatus, 'supported');
  assert.equal(ready.asOf, ISO);

  const factsOnly = buildPowerRecoveryReport({
    powerRecoveryInput: { modelId: 'macbook-pro-16-2019-intel', facts: fullFacts() }, now: NOW,
  });
  assert.equal(factsOnly.readiness.model.supportStatus, 'untested');
  assert.equal(factsOnly.verdict, 'untested');
  assert.ok(factsOnly.readiness.capabilities.every((cap) => cap.status === 'untested'),
    'missing hardware evidence must never promote capabilities');
});

test('W620 matrix: matching hardware evidence supports only its own model/case; other rows and any other model stay untested', () => {
  const report = buildPowerRecoveryReport({
    now: NOW,
    powerRecoveryInput: {
      evidence: [{
        modelId: 'macbook-pro-16-2019-intel', caseId: 'ac-lid-open-wifi-sleep', architecture: 'x86_64',
        buildArchitecture: 'x86_64', kind: 'hardware', passed: true, recoveryMs: 42000,
      }],
    },
  });
  const row = report.matrix.rows.find((r) => r.modelId === 'macbook-pro-16-2019-intel' && r.caseId === 'ac-lid-open-wifi-sleep');
  assert.equal(row.status, 'supported');
  assert.equal(row.recoveryMs, 42000);
  const otherCase = report.matrix.rows.find((r) => r.modelId === 'macbook-pro-16-2019-intel' && r.caseId === 'locked-boot');
  assert.equal(otherCase.status, 'untested');
  assert.equal(otherCase.recoveryMs, null);
  assert.ok(report.matrix.rows.filter((r) => r.modelId !== 'macbook-pro-16-2019-intel').every((r) => r.status === 'untested'));
  assert.equal(report.matrix.summary.supported, 1);
  assert.equal(report.matrix.summary.untested, 69);
  const intel = report.models.find((model) => model.id === 'macbook-pro-16-2019-intel');
  assert.equal(intel.status, 'partial');
  assert.equal(intel.supported, 1);
  assert.equal(intel.untested, 13);
});

test('W620 power state derives only from the injected observation (never probes); fresh reachable sleep -> sleep, default -> unreachable', () => {
  const withObservation = buildPowerRecoveryReport({
    now: NOW,
    powerRecoveryInput: { observation: { host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: ISO } } },
  });
  assert.equal(withObservation.powerState.state, 'sleep');
  assert.equal(withObservation.powerState.reason, 'host_reported_sleep');
  assert.equal(withObservation.powerState.confidence, 'confirmed');
  assert.equal(withObservation.powerState.probesPerformed, false);
  const missing = buildPowerRecoveryReport({ now: NOW, powerRecoveryInput: { observation: {} } });
  assert.equal(missing.powerState.state, 'unreachable');
  assert.equal(missing.powerState.reason, 'no_fresh_evidence');
});

// ---------------------------------------------------------------------------
// T3 — input resolution: only the trusted option; factory supported; invalid fails
// ---------------------------------------------------------------------------
test('W620 input resolution: absent/null/undefined -> default; zero-argument factory per report; invalid shapes rejected', () => {
  assert.deepEqual(resolvePowerRecoveryInput(undefined), { input: {}, provided: false });
  assert.deepEqual(resolvePowerRecoveryInput(null), { input: {}, provided: false });
  let calls = 0;
  const input = { modelId: 'macbook-pro-16-2019-intel', facts: fullFacts() };
  const factory = () => { calls += 1; return input; };
  const first = buildPowerRecoveryReport({ now: NOW, powerRecoveryInput: factory });
  const second = buildPowerRecoveryReport({ now: NOW + 1000, powerRecoveryInput: factory });
  assert.equal(calls, 2, 'the server factory is called on each report');
  assert.equal(first.asOf, ISO);
  assert.equal(second.asOf, new Date(NOW + 1000).toISOString());
  assert.equal(first.verdict, 'untested');
  assert.throws(() => resolvePowerRecoveryInput('ready'), (error) => error.code === 'powerRecoveryRoute/invalid_input');
  assert.throws(() => resolvePowerRecoveryInput([1, 2]), (error) => error.code === 'powerRecoveryRoute/invalid_input');
  assert.throws(() => resolvePowerRecoveryInput(async () => input), (error) => error.code === 'powerRecoveryRoute/invalid_input');
  assert.throws(() => buildPowerRecoveryReport({ now: NaN }), (error) => error.code === 'powerRecoveryRoute/invalid_clock');
  assert.throws(() => buildPowerRecoveryReport({ now: NOW, powerRecoveryInput: 'not-an-object' }),
    (error) => error.code === 'powerRecoveryRoute/invalid_input');
});

// ---------------------------------------------------------------------------
// T4 — framework-free handler: auth, owner, 405, zero-arg reader, sanitised errors
// ---------------------------------------------------------------------------
test('W620 handler: 401 signed-out/invalid context, 403 non-owner, 405 owner POST with Allow GET, 200 owner GET with verified actor', async () => {
  let readerCalls = 0;
  let receivedArgs = null;
  const readReport = function (...args) { readerCalls += 1; receivedArgs = args; return validReadReport(); };
  const handler = createPowerRecoveryRouteHandler({ readReport, isOwner: (ctx) => ctx === OWNER_AUTH || (ctx && ctx.principal && ctx.principal.accountId === 'a_owner_w620') });

  const signedOut = await handler({ method: 'GET', authContext: null });
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.body.code, 'auth/not-signed-in');
  assert.equal(readerCalls, 0);

  const invalid = await handler({ method: 'GET', authContext: { kind: 'session', principal: {}, session: {} } });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.body.code, 'auth/invalid-context');
  assert.equal(readerCalls, 0);

  const nonOwnerAuth = { ...OWNER_AUTH, principal: { ...OWNER_AUTH.principal, accountId: 'a_someone_else' }, session: { accountId: 'a_someone_else' } };
  const nonOwner = await handler({ method: 'GET', authContext: nonOwnerAuth });
  assert.equal(nonOwner.status, 403);
  assert.equal(nonOwner.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.notOwner);
  assert.equal(readerCalls, 0);

  const deniedPost = await handler({ method: 'POST', authContext: nonOwnerAuth });
  assert.equal(deniedPost.status, 403, 'owner check precedes the method check');
  assert.equal(readerCalls, 0);

  const post = await handler({ method: 'POST', authContext: OWNER_AUTH, body: { verdict: 'ready' } });
  assert.equal(post.status, 405);
  assert.equal(post.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.methodNotAllowed);
  assert.equal(post.headers.allow, 'GET');
  assert.equal(post.body.report, undefined);
  assert.equal(readerCalls, 0, 'a disallowed method never calls the reader');

  const ok = await handler({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.body.schema, POWER_RECOVERY_ROUTE_SCHEMA);
  assert.equal(ok.body.route.method, 'GET');
  assert.equal(ok.body.route.path, POWER_RECOVERY_ROUTE_PATH);
  assert.equal(ok.body.actor.source, 'verified_session');
  assert.equal(ok.body.actor.userId, 'u_owner_w620');
  assert.equal(ok.body.actor.accountId, 'a_owner_w620');
  assert.equal(ok.body.readOnly, true);
  assert.equal(ok.body.actionsAvailable, false);
  assert.equal(ok.body.verdict, 'untested');
  assert.equal(readerCalls, 1);
  assert.deepEqual(receivedArgs, [], 'the reader is called with zero arguments');
});

test('W620 handler ignores request query/header/body fields entirely (a throwing proxy for them still succeeds)', async () => {
  let readerCalls = 0;
  const handler = createPowerRecoveryRouteHandler({ readReport: () => { readerCalls += 1; return validReadReport(); }, isOwner: () => true });
  const request = { method: 'GET', authContext: OWNER_AUTH };
  for (const field of ['query', 'headers', 'body', 'url', 'params', 'powerRecoveryInput', 'now', 'owner']) {
    Object.defineProperty(request, field, {
      enumerable: false,
      get() { throw new Error(`handler must not read request.${field}`); },
    });
  }
  const res = await handler(request);
  assert.equal(res.status, 200);
  assert.equal(readerCalls, 1);
  assert.equal(res.body.verdict, 'untested');
});

test('W620 handler fails closed on a throwing/malformed reader with generic codes only (no raw error text)', async () => {
  const owner = () => true;
  const throwing = createPowerRecoveryRouteHandler({
    readReport: () => { const e = new Error('SECRET_INTERNAL_PATH /private/owner.sqlite'); e.code = 'powerRecovery/invalid-input'; throw e; },
    isOwner: owner,
  });
  const badConfig = await throwing({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(badConfig.status, 500);
  assert.equal(badConfig.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.invalidConfiguration);
  assert.equal(JSON.stringify(badConfig.body).includes('SECRET_INTERNAL_PATH'), false);

  const generic = createPowerRecoveryRouteHandler({
    readReport: () => { throw new Error('SECRET_INTERNAL_PATH /private/owner.sqlite'); }, isOwner: owner,
  });
  const internal = await generic({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(internal.status, 500);
  assert.equal(internal.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.internalError);
  assert.equal(JSON.stringify(internal.body).includes('SECRET_INTERNAL_PATH'), false);

  const invalidReader = createPowerRecoveryRouteHandler({
    readReport: () => ({ schema: POWER_RECOVERY_ROUTE_SCHEMA, version: 1, readOnly: false }), isOwner: owner,
  });
  const invalid = await invalidReader({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(invalid.status, 500);
  assert.equal(invalid.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.invalidReaderResult);

  const ownerThrows = createPowerRecoveryRouteHandler({ readReport: () => validReadReport(), isOwner: () => { throw new Error('boom'); } });
  const denied = await ownerThrows({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(denied.status, 500);
  assert.equal(denied.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.internalError);
});

test('W620 handler rejects a report claiming to be writable/actionable', async () => {
  for (const patch of [{ readOnly: false }, { actionsAvailable: true }, { probesPerformed: true }, { syntheticOnly: false }]) {
    const handler = createPowerRecoveryRouteHandler({ readReport: () => validReadReport(patch), isOwner: () => true });
    const res = await handler({ method: 'GET', authContext: OWNER_AUTH });
    assert.equal(res.status, 500);
    assert.equal(res.body.code, POWER_RECOVERY_ROUTE_ERROR_CODES.invalidReaderResult);
  }
});

// ---------------------------------------------------------------------------
// T5 — the Hono registration is additive, GET-only (all -> handler 405) and
//      reads only the verified auth context from the request.
// ---------------------------------------------------------------------------
test('W620 registerV7PowerRecoveryRoute registers exactly one path via app.all and reads only method+authContext', async () => {
  const routes = [];
  const fakeApp = { all(path, handler) { routes.push({ method: 'all', path, handler }); } };
  const handler = registerV7PowerRecoveryRoute(fakeApp, { powerRecoveryInput: null, now: () => NOW, isOwner: () => true });
  assert.equal(typeof handler, 'function');
  assert.equal(routes.length, 1);
  assert.equal(routes[0].method, 'all');
  assert.equal(routes[0].path, POWER_RECOVERY_ROUTE_PATH);
  assert.equal(routes[0].path, '/api/v1/v7/power-recovery/readiness');

  const headers = [];
  const c = {
    req: { method: 'GET', query() { throw new Error('request query must not be read'); }, header() { throw new Error('request header must not be read'); } },
    get(name) { assert.equal(name, 'authContext'); return OWNER_AUTH; },
    header(name, value) { headers.push([name, value]); },
    json(body, status) { return { status, body }; },
  };
  const out = await routes[0].handler(c);
  assert.equal(out.status, 200);
  assert.equal(out.body.verdict, 'untested');
  assert.equal(out.body.provenance.source, 'absent_default');
  assert.equal(out.body.route.path, POWER_RECOVERY_ROUTE_PATH);
  assert.ok(headers.some(([name, value]) => name === 'cache-control' && value === 'no-store'));
});

// ---------------------------------------------------------------------------
// T6 — scope guard: no action/POST route, no probes/clock/fs, minimal app.js
// ---------------------------------------------------------------------------
test('W620 wiring module is inert: no POST/execute route, no process/fs/net imports, no Date.now, no fetch', () => {
  const source = readFileSync(join(HERE, '../src/v7PowerRecoveryWiring.js'), 'utf8');
  assert.equal(/app\.(post|put|patch|delete)\s*\(/.test(source), false, 'no mutating route registration');
  assert.equal(/\b(fetch|exec|execFile|spawn|execSync|spawnSync|setInterval|setTimeout)\s*\(/.test(source), false, 'no network/process/timer calls');
  assert.equal(/\bDate\.now\b/.test(source), false, 'clock is injected by the server');
  assert.equal(/from ['"](node:)?(fs|child_process|http|https|net|dns|os|tls)['"]/.test(source), false, 'no probe-capable imports');
  assert.match(source, /app\.all\(POWER_RECOVERY_ROUTE_PATH/);
  assert.match(source, /actionsAvailable:\s*false/);
  assert.match(source, /probesPerformed:\s*false/);
  assert.match(source, /requestDerived:\s*false/);
});

test('W620 app.js wiring is minimal add-only: one import, one option defaulting null, one registration, exact recorded line budget', () => {
  const source = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  const lines = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 16498, `app.js stays at the exact 16498-line budget (0 added lines, 3 same-line additive edits); got ${lines}`);
  assert.equal((source.match(/from '\.\/v7PowerRecoveryWiring\.js'/g) ?? []).length, 1);
  assert.equal((source.match(/registerV7PowerRecoveryRoute\(app/g) ?? []).length, 1);
  assert.ok(source.includes('powerRecoveryInput = null,'));
  assert.ok(source.includes("registerV7PowerRecoveryRoute(app, { powerRecoveryInput, now: v7NowFn, isOwner: authIsInstanceOwner })"));
  assert.equal(/app\.(post|put|delete|patch)\(\s*['"]\/api\/v1\/v7\/power-recovery/.test(source), false,
    'no POST/execute power-recovery route exists');
  assert.equal(source.includes("'/api/v1/v7/power-recovery/models'"), false, 'no extra optional route added');
});
