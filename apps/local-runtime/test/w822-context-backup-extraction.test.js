// APPJS-EXTRACTION-4 — static contract + real HTTP wiring checks for the
// v7 context and v7 backups route modules extracted from app.js at 32c6857b.
//
// The 23 /api/v1/v7/context/* and 16 /api/v1/v7/backups/* registrations moved
// verbatim to v7ContextRoutes.js / v7BackupRoutes.js. app.js keeps one
// composition call per registrar at each original sequence point, passes
// v7CbError + the five backup boundary dependencies, and leaves the central
// owner-only auth gate untouched.
//
// Synthetic temp SQLite/dataDir only. Auth tests use the existing in-repo
// loopback test IdP (no real Google/network, credentials or browser). No
// restore/stage/commit handler is exercised here, so no live data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { registerV7ContextRoutes } from '../src/v7ContextRoutes.js';
import { registerV7BackupRoutes } from '../src/v7BackupRoutes.js';
import { registerV7RoutingTeamRoutes } from '../src/v7RoutingTeamRoutes.js';
import { registerGameStudioRoutes } from '../src/gameStudioRoutes.js';
import { registerPreviewRoutes } from '../src/previewRoutes.js';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const CONTEXT_ROUTES = readFileSync(new URL('../src/v7ContextRoutes.js', import.meta.url), 'utf8');
const BACKUP_ROUTES = readFileSync(new URL('../src/v7BackupRoutes.js', import.meta.url), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;

// Before extraction: 16,332 lines / 733 direct static routes.
const APP_LINES_BEFORE = 16332;
const APP_LINES_AFTER = 14737;
const APP_DIRECT_ROUTES_BEFORE = 733;
const APP_DIRECT_ROUTES_AFTER = 694;
const CONTEXT_MODULE_LINES = 106;
const BACKUP_MODULE_LINES = 119;

const CONTEXT_IMPORT_LINE = "import { registerV7ContextRoutes } from './v7ContextRoutes.js'; // APPJS-EXTRACTION-4: v7 context registrar at the original sequence point";
const BACKUP_IMPORT_LINE = "import { registerV7BackupRoutes } from './v7BackupRoutes.js'; // APPJS-EXTRACTION-4: v7 backups registrar at the original sequence point";
const CONTEXT_CALL = '  registerV7ContextRoutes(app, { v7ContextBackup, v7JsonBody, v7BadBody, v7CbError });';
const BACKUP_CALL = [
  '  registerV7BackupRoutes(app, {',
  '    v7ContextBackup, v7JsonBody, v7BadBody, v7CbError,',
  '    v7BoundaryFacadeOn, v7SinkGate, v7SinkBlocked, v7SinkBodySha256,',
  '  });',
].join('\n');

// Effective contract before this extraction (all five are now expanded:
// routing-team 55 + game-studio 39 + previews 23 were already separate).
const BASELINE_EFFECTIVE_ROUTE_COUNT = 850;
const BASELINE_EFFECTIVE_ROUTE_TABLE_DIGEST = '085e39db8b51f6babffa314fa9ddf39d084730d2813e1b3a07cafb0f1d1d6d68';
const BASELINE_EFFECTIVE_ROUTE_ORDER_DIGEST = '278bad798014904937c9e02510a614220441045045c445624eaaa74f62688234';
const BASELINE_EFFECTIVE_BY_METHOD = { get: 369, post: 438, patch: 25, delete: 13, put: 5 };

// Original order-sensitive manifest of the moved context block (32c6857b):
// 7 GET + 15 POST + 1 DELETE = 23 /api/v1/v7/context/* routes.
const ORIGINAL_23_CONTEXT_ROUTES = [
  ['get', '/api/v1/v7/context/status'],
  ['get', '/api/v1/v7/context/entries'],
  ['post', '/api/v1/v7/context/entries'],
  ['get', '/api/v1/v7/context/entries/:id'],
  ['post', '/api/v1/v7/context/entries/:id/approve'],
  ['post', '/api/v1/v7/context/entries/:id/edit'],
  ['post', '/api/v1/v7/context/entries/:id/pin'],
  ['post', '/api/v1/v7/context/entries/:id/exclude'],
  ['post', '/api/v1/v7/context/entries/:id/expire'],
  ['post', '/api/v1/v7/context/entries/:id/revoke'],
  ['post', '/api/v1/v7/context/entries/:id/review'],
  ['post', '/api/v1/v7/context/entries/:id/transfer'],
  ['delete', '/api/v1/v7/context/entries/:id'],
  ['post', '/api/v1/v7/context/entries/:id/delete'],
  ['post', '/api/v1/v7/context/rebuild'],
  ['post', '/api/v1/v7/context/retrieve'],
  ['post', '/api/v1/v7/context/summarize'],
  ['get', '/api/v1/v7/context/policies'],
  ['get', '/api/v1/v7/context/policies/:projectId'],
  ['post', '/api/v1/v7/context/policies'],
  ['post', '/api/v1/v7/context/export'],
  ['get', '/api/v1/v7/context/audit'],
  ['get', '/api/v1/v7/context/diagnostics'],
];

// Original order-sensitive manifest of the moved backups block (32c6857b):
// 7 GET + 9 POST = 16 /api/v1/v7/backups/* routes. Static paths stay before
// '/backups/:id' so status/sources/security/staging/retention never parse as ids.
const ORIGINAL_16_BACKUP_ROUTES = [
  ['get', '/api/v1/v7/backups/status'],
  ['get', '/api/v1/v7/backups/sources'],
  ['get', '/api/v1/v7/backups/security'],
  ['post', '/api/v1/v7/backups/security'],
  ['get', '/api/v1/v7/backups/staging'],
  ['get', '/api/v1/v7/backups/staging/:stagingId'],
  ['post', '/api/v1/v7/backups/staging/:stagingId/commit'],
  ['post', '/api/v1/v7/backups/staging/:stagingId/discard'],
  ['post', '/api/v1/v7/backups/retention/plan'],
  ['post', '/api/v1/v7/backups/retention/apply'],
  ['get', '/api/v1/v7/backups'],
  ['post', '/api/v1/v7/backups'],
  ['get', '/api/v1/v7/backups/:id'],
  ['post', '/api/v1/v7/backups/:id/verify'],
  ['post', '/api/v1/v7/backups/:id/preview'],
  ['post', '/api/v1/v7/backups/:id/stage'],
];

function fakeApp() {
  const recorded = [];
  const app = {};
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']) {
    app[method] = (path, handler) => recorded.push([method, path, handler]);
  }
  app.use = (...args) => recorded.push(['use', ...args]);
  return { app, recorded };
}

function recordContextRegistrations() {
  const { app, recorded } = fakeApp();
  registerV7ContextRoutes(app, {
    v7ContextBackup: {}, v7JsonBody: async () => ({ ok: false }), v7BadBody: () => null,
    v7CbError: () => null,
  });
  return recorded;
}

function recordBackupRegistrations(overrides = {}) {
  const { app, recorded } = fakeApp();
  registerV7BackupRoutes(app, {
    v7ContextBackup: {}, v7JsonBody: async () => ({ ok: false }), v7BadBody: () => null,
    v7CbError: () => null, v7BoundaryFacadeOn: false,
    v7SinkGate: async () => ({ allowed: true }), v7SinkBlocked: () => null,
    v7SinkBodySha256: () => '0'.repeat(64),
    ...overrides,
  });
  return recorded;
}

function recordExistingModules() {
  const routing = fakeApp();
  registerV7RoutingTeamRoutes(routing.app, {
    v7RoutingTeam: {}, v7JsonBody: async () => ({ ok: false }), v7BadBody: () => null,
  });
  const game = fakeApp();
  registerGameStudioRoutes(game.app, {
    gameStudio: {}, gameBuilds: {}, db: {}, authzAccessibleIds: () => [],
    authIsInstanceOwner: () => false, bootstrap: {}, productError: () => null,
  });
  const previews = fakeApp();
  registerPreviewRoutes(previews.app, {
    previews: {}, db: {}, actionCenter: {}, effectiveDataDir: '/tmp/w822-unused',
    productError: () => null, authRouteGateEnabled: false,
    authIsInstanceOwner: () => false, authGateDeny: () => null,
  });
  return {
    routing: routing.recorded.filter(([method]) => method !== 'use'),
    game: game.recorded,
    previews: previews.recorded.filter(([method]) => method !== 'use'),
  };
}

function directStaticRoutes(source) {
  // Same lexical shape the audit script counts: app.<method>('<literal>').
  const re = /app\.(get|post|put|patch|delete)\(\s*(['"`])((?:\\.|(?!\2)[\s\S])*?)\2/g;
  const out = [];
  let match;
  while ((match = re.exec(source)) !== null) {
    out.push({
      method: match[1], path: match[3], index: match.index,
      line: source.slice(0, match.index).split('\n').length,
    });
  }
  return out;
}

test('APPJS-EXTRACTION-4 static: context registrar owns exactly the 23 original routes in order', () => {
  const recorded = recordContextRegistrations();
  assert.equal(recorded.length, 23);
  assert.deepEqual(recorded.map(([method, path]) => [method, path]), ORIGINAL_23_CONTEXT_ROUTES);
  assert.ok(recorded.every(([, path, handler]) => typeof path === 'string' && typeof handler === 'function'));
  const byMethod = {};
  for (const [method] of recorded) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 7, post: 15, delete: 1 });
  assert.equal(recorded.filter(([, path]) => path.startsWith('/api/v1/v7/context')).length, 23);
  assert.equal(directStaticRoutes(CONTEXT_ROUTES).length, 23);

  // The module stays a single transport registrar with no imports of its own.
  assert.equal((CONTEXT_ROUTES.match(/^import /gm) ?? []).length, 0);
  assert.equal((CONTEXT_ROUTES.match(/^export /gm) ?? []).length, 1);
  assert.equal(count(CONTEXT_ROUTES, 'export function registerV7ContextRoutes(app, { v7ContextBackup, v7JsonBody, v7BadBody, v7CbError }) {'), 1);
  for (const forbidden of [
    /from\s+['"][^'"]*app\.js['"]/, /from\s+['"]hono['"]/, /\bnew\s+Hono\b/, /\bimport\s*\(/,
    /\brequire\s*\(/, /\bprocess\.env\b/, /\bDate\.now\b/, /\bMath\.random\b/, /\bfetch\s*\(/,
    /writeFileSync/, /node:net|node:http|node:child_process/,
  ]) assert.equal(forbidden.test(CONTEXT_ROUTES), false, `extracted module must stay transport-only: ${forbidden}`);

  // Handler text stayed in the module (not stubbed or dropped).
  for (const needle of [
    "app.get('/api/v1/v7/context/status', (c) => {",
    "try { return c.json(v7ContextBackup.context.status()); } catch (error) { return v7CbError(c, error); }",
    "app.post('/api/v1/v7/context/entries', async (c) => {",
    "try { return c.json(v7ContextBackup.context.create(parsed.body), 201); } catch (error) { return v7CbError(c, error); }",
    "app.post('/api/v1/v7/context/retrieve', async (c) => {",
    "app.get('/api/v1/v7/context/diagnostics', (c) => {",
    "try { return c.json(v7ContextBackup.context.diagnostics()); } catch (error) { return v7CbError(c, error); }",
  ]) assert.equal(count(CONTEXT_ROUTES, needle), 1, `context handler text kept once: ${needle}`);
});

test('APPJS-EXTRACTION-4 static: backup registrar owns exactly the 16 original routes in order and keeps the boundary-sink gates', () => {
  const recorded = recordBackupRegistrations();
  assert.equal(recorded.length, 16);
  assert.deepEqual(recorded.map(([method, path]) => [method, path]), ORIGINAL_16_BACKUP_ROUTES);
  assert.ok(recorded.every(([, path, handler]) => typeof path === 'string' && typeof handler === 'function'));
  const byMethod = {};
  for (const [method] of recorded) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 7, post: 9 });
  assert.equal(recorded.filter(([, path]) => path.startsWith('/api/v1/v7/backups')).length, 16);
  assert.equal(directStaticRoutes(BACKUP_ROUTES).length, 16);
  // Static paths precede the catch-all '/backups/:id' shape.
  const manifest = recorded.map(([method, path]) => `${method} ${path}`);
  assert.ok(manifest.indexOf('get /api/v1/v7/backups/staging/:stagingId') < manifest.indexOf('get /api/v1/v7/backups'));
  assert.ok(manifest.indexOf('get /api/v1/v7/backups/:id') > manifest.indexOf('post /api/v1/v7/backups/retention/apply'));

  assert.equal((BACKUP_ROUTES.match(/^import /gm) ?? []).length, 0);
  assert.equal((BACKUP_ROUTES.match(/^export /gm) ?? []).length, 1);
  assert.equal(count(BACKUP_ROUTES, 'export function registerV7BackupRoutes(app, { v7ContextBackup, v7JsonBody, v7BadBody, v7CbError, v7BoundaryFacadeOn, v7SinkGate, v7SinkBlocked, v7SinkBodySha256 }) {'), 1);
  for (const forbidden of [
    /from\s+['"][^'"]*app\.js['"]/, /from\s+['"]hono['"]/, /\bnew\s+Hono\b/, /\bimport\s*\(/,
    /\brequire\s*\(/, /\bprocess\.env\b/, /\bDate\.now\b/, /\bMath\.random\b/, /\bfetch\s*\(/,
    /writeFileSync/, /node:net|node:http|node:child_process/,
  ]) assert.equal(forbidden.test(BACKUP_ROUTES), false, `extracted module must stay transport-only: ${forbidden}`);

  // Boundary-sink gate handlers + validation stayed verbatim in the module.
  for (const needle of [
    "const bodySha256 = v7SinkBodySha256(parsed.body ?? {});",
    "const gate = await v7SinkGate(c, { kind: 'backup_security_set', operationKey: `backup-security:${bodySha256.slice(0, 24)}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/security', bodySha256 } });",
    "if (!gate.allowed) return v7SinkBlocked(c, gate);",
    "const blocker = await v7SinkGate(c, { kind: 'backup_discard_staging', operationKey: `backup-discard:${stagingId}`, classification: 'confidential', destination: { id: 'local:backup', locality: 'local' }, details: { version: 1, route: 'POST /api/v1/v7/backups/staging/:stagingId/discard', stagingId } });",
    "try { return c.json(v7ContextBackup.backups.stage(c.req.param('id'), parsed.body)); } catch (error) { return v7CbError(c, error); }",
  ]) assert.equal(count(BACKUP_ROUTES, needle) >= 1, true, `backup handler text kept: ${needle}`);
  assert.equal(count(APP, 'backup_security_set'), 0, 'boundary-sink gate text lives in the backup module only');
  assert.equal(count(APP, "v7ContextBackup.backups.stage("), 0);
});

test('APPJS-EXTRACTION-4 static: app.js wires both registrars at their original sequence points and expands to the unchanged 850-route contract', () => {
  assert.equal(count(APP, CONTEXT_IMPORT_LINE), 1);
  assert.equal(count(APP, BACKUP_IMPORT_LINE), 1);
  assert.equal(count(APP, 'registerV7ContextRoutes'), 2, 'one import binding and one composition call');
  assert.equal(count(APP, 'registerV7BackupRoutes'), 2, 'one import binding and one composition call');
  assert.equal(count(APP, CONTEXT_CALL), 1);
  assert.equal(count(APP, BACKUP_CALL), 1);

  // Neither moved family has a route registration or handler body left in app.js.
  const appRoutes = directStaticRoutes(APP);
  assert.equal(appRoutes.length, APP_DIRECT_ROUTES_AFTER);
  assert.equal(appRoutes.length, APP_DIRECT_ROUTES_BEFORE - 39);
  assert.equal(appRoutes.filter((route) => route.path.startsWith('/api/v1/v7/context')).length, 0);
  assert.equal(appRoutes.filter((route) => route.path.startsWith('/api/v1/v7/backups')).length, 0);
  assert.equal(/app\.(?:get|post|put|patch|delete)\(\s*['"`]\/api\/v1\/v7\/(?:context|backups)/.test(APP), false);
  assert.equal(count(APP, 'v7ContextBackup.context.'), 0);
  assert.equal(count(APP, 'v7ContextBackup.backups.'), 0);
  for (const remnant of [
    'backup_restore_commit', 'backup_retention_apply', 'backup_stage', 'backup_create',
    'backup_discard_staging', 'backup_verify', 'backup_preview',
  ]) assert.equal(count(APP, remnant), 0, `app.js still owns extracted backup gate text ${remnant}`);

  // v7CbError stays in app.js (shared by both families) and is passed to both.
  assert.equal(count(APP, '  const v7CbError = (c, error) => {'), 1);
  assert.equal(count(APP, 'v7CbError'), 3, 'one definition + one argument in each registrar call');

  // Check exact original surrounding direct-route neighbours.
  const ctxCallAt = APP.indexOf(CONTEXT_CALL);
  const bakCallAt = APP.indexOf(BACKUP_CALL);
  assert.ok(ctxCallAt > 0 && bakCallAt > ctxCallAt);
  const prevCtx = appRoutes.filter((route) => route.index < ctxCallAt).at(-1);
  const nextCtx = appRoutes.find((route) => route.index > ctxCallAt + CONTEXT_CALL.length);
  assert.deepEqual([prevCtx.method, prevCtx.path], ['post', '/api/v1/v7/hardware/evaluate']);
  assert.deepEqual([nextCtx.method, nextCtx.path], ['get', '/api/v1/v7/egress/status']);
  const prevBak = appRoutes.filter((route) => route.index < bakCallAt).at(-1);
  const nextBak = appRoutes.find((route) => route.index > bakCallAt + BACKUP_CALL.length);
  assert.deepEqual([prevBak.method, prevBak.path], ['post', '/api/v1/v7/stop-control/resume']);
  assert.deepEqual([nextBak.method, nextBak.path], ['post', '/api/v1/v7/hardware/profile']);
  assert.ok(APP.indexOf('registerV7ContextQualityRoute(app,') > ctxCallAt);
  assert.ok(APP.indexOf('registerV7ProjectGraphRoute(app,') < bakCallAt);

  // Expand all five extracted modules at their app.js call lines (the audit
  // --expand-route-module repeated-flag equivalent) and re-derive the
  // effective contract from source. No registrar's routes may be added twice.
  const contextManifest = recordContextRegistrations().map(([method, path]) => [method, path]);
  const backupManifest = recordBackupRegistrations().map(([method, path]) => [method, path]);
  const existing = recordExistingModules();
  assert.equal(contextManifest.length, 23);
  assert.equal(backupManifest.length, 16);
  assert.equal(existing.routing.length, 55);
  assert.equal(existing.game.length, 39);
  assert.equal(existing.previews.length, 23);
  const registrars = [
    { name: 'context', routes: contextManifest, at: ctxCallAt },
    { name: 'backup', routes: backupManifest, at: bakCallAt },
    { name: 'routing', routes: existing.routing.map(([method, path]) => [method, path]), at: APP.indexOf('registerV7RoutingTeamRoutes(app, {') },
    { name: 'game', routes: existing.game.map(([method, path]) => [method, path]), at: APP.indexOf('registerGameStudioRoutes(app, {') },
    { name: 'previews', routes: existing.previews.map(([method, path]) => [method, path]), at: APP.indexOf('registerPreviewRoutes(app, {') },
  ];
  for (const registrar of registrars) {
    assert.ok(registrar.at > 0, `${registrar.name} registrar call found`);
    registrar.line = APP.slice(0, registrar.at).split('\n').length;
  }
  registrars.sort((a, b) => a.line - b.line);
  assert.deepEqual(registrars.map((registrar) => registrar.name), ['context', 'backup', 'routing', 'game', 'previews']);

  const effective = [];
  let registrarIndex = 0;
  for (const route of appRoutes) {
    while (registrarIndex < registrars.length && registrars[registrarIndex].line < route.line) {
      effective.push(...registrars[registrarIndex].routes);
      registrarIndex += 1;
    }
    effective.push([route.method, route.path]);
  }
  while (registrarIndex < registrars.length) {
    effective.push(...registrars[registrarIndex].routes);
    registrarIndex += 1;
  }
  assert.equal(effective.length, BASELINE_EFFECTIVE_ROUTE_COUNT);
  const keys = effective.map(([method, path]) => `${method} ${path}`);
  assert.equal(new Set(keys).size, BASELINE_EFFECTIVE_ROUTE_COUNT);
  const byMethod = {};
  for (const [method] of effective) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, BASELINE_EFFECTIVE_BY_METHOD);
  assert.equal(sha256([...new Set(keys)].sort().join('\n')), BASELINE_EFFECTIVE_ROUTE_TABLE_DIGEST);
  assert.equal(sha256(keys.join('\n')), BASELINE_EFFECTIVE_ROUTE_ORDER_DIGEST);

  // Exact extraction stats; w678 owns the follow-up app.js line/sha pin refresh.
  assert.equal(lineCount(APP), APP_LINES_AFTER);
  assert.equal(lineCount(CONTEXT_ROUTES), CONTEXT_MODULE_LINES);
  assert.equal(lineCount(BACKUP_ROUTES), BACKUP_MODULE_LINES);
  assert.equal(APP_LINES_BEFORE - lineCount(APP), 1595);
  assert.ok(lineCount(APP) < APP_LINES_BEFORE, 'app.js drops below its pre-extraction line count');
});

test('APPJS-EXTRACTION-4 boundary: injected v7BoundaryFacadeOn/v7SinkGate keep the blocked and legacy paths for backup writes', async () => {
  const makeGateApp = ({ boundaryFacadeOn, gateAllowed }) => {
    const app = new Hono();
    const calls = { gates: [], blocked: [], security: [], stage: [] };
    registerV7BackupRoutes(app, {
      v7ContextBackup: {
        backups: {
          setSecurity: (body) => { calls.security.push(body); return { security: { epochs: { access: 1 } }, source: 'persisted-ledger' }; },
          stage: (id, body) => { calls.stage.push([id, body]); return { staging: { id: 'stg_w822_synthetic', backupId: id } }; },
        },
      },
      v7JsonBody: async (c) => {
        try {
          const body = await c.req.json();
          return body && typeof body === 'object' && !Array.isArray(body) ? { ok: true, body } : { ok: false };
        } catch { return { ok: false }; }
      },
      v7BadBody: (c) => c.json({ error: 'a JSON object body is required', code: 'v7/invalid-body' }, 400),
      v7CbError: (c, error) => c.json({ error: error?.message ?? 'v7 context/backup error', code: error?.code ?? 'v7/error' }, 500),
      v7BoundaryFacadeOn: boundaryFacadeOn,
      v7SinkBodySha256: () => 'a'.repeat(64),
      v7SinkGate: async (c, input) => { calls.gates.push(input); return { allowed: gateAllowed }; },
      v7SinkBlocked: (c, gate) => { calls.blocked.push(gate); return c.json({ error: 'synthetic boundary sink blocked', code: 'v7/synthetic-boundary-blocked' }, 403); },
    });
    return { app, calls };
  };
  const post = (app, path, body) => app.request(`http://localhost${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  // Boundary ON + sink denies: blocked before the service call.
  let { app, calls } = makeGateApp({ boundaryFacadeOn: true, gateAllowed: false });
  let res = await post(app, '/api/v1/v7/backups/security', { epochs: { access: 1 } });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'v7/synthetic-boundary-blocked');
  assert.equal(calls.security.length, 0);
  assert.equal(calls.gates.length, 1);
  assert.equal(calls.gates[0].kind, 'backup_security_set');
  assert.ok(calls.gates[0].operationKey.startsWith('backup-security:aaaaaaaa'));
  assert.equal(calls.gates[0].details.route, 'POST /api/v1/v7/backups/security');
  assert.equal(calls.blocked.length, 1);

  // Boundary ON + sink allows: original handler proceeds unchanged.
  ({ app, calls } = makeGateApp({ boundaryFacadeOn: true, gateAllowed: true }));
  res = await post(app, '/api/v1/v7/backups/security', { epochs: { access: 1 } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { security: { epochs: { access: 1 } }, source: 'persisted-ledger' });
  assert.equal(calls.security.length, 1);
  assert.equal(calls.gates.length, 1);
  assert.equal(calls.blocked.length, 0);

  // Boundary OFF (legacy local mode): no sink gate call, service still runs.
  ({ app, calls } = makeGateApp({ boundaryFacadeOn: false, gateAllowed: false }));
  res = await post(app, '/api/v1/v7/backups/security', { epochs: { access: 1 } });
  assert.equal(res.status, 200);
  assert.equal(calls.gates.length, 0);
  assert.equal(calls.blocked.length, 0);
  assert.equal(calls.security.length, 1);

  // Stage route: same pass-through for its own backup_stage gate kind.
  ({ app, calls } = makeGateApp({ boundaryFacadeOn: true, gateAllowed: false }));
  res = await post(app, '/api/v1/v7/backups/bk_w822_synthetic/stage', { selection: ['profile/settings/brand.json'] });
  assert.equal(res.status, 403);
  assert.equal(calls.stage.length, 0);
  assert.equal(calls.gates.length, 1);
  assert.equal(calls.gates[0].kind, 'backup_stage');
  ({ app, calls } = makeGateApp({ boundaryFacadeOn: false, gateAllowed: false }));
  res = await post(app, '/api/v1/v7/backups/bk_w822_synthetic/stage', { selection: ['profile/settings/brand.json'] });
  assert.equal(res.status, 200);
  assert.equal(calls.gates.length, 0);
  assert.equal(calls.stage.length, 1);
  assert.equal(calls.stage[0][0], 'bk_w822_synthetic');
});

async function http(app, method, path, { body, rawBody, cookie } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (rawBody !== undefined) { headers['content-type'] = 'application/json'; payload = rawBody; }
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, {
    method, headers, ...(payload !== undefined ? { body: payload } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return { res, status: res.status, text, body: json };
}

const STRONG = 'synthetic-w822-correct-horse-battery-staple';

function makeRuntime(dir, extra = {}) {
  return createApp({
    dbPath: join(dir, 'w822-extract.db'), dataDir: dir, autoStartScheduler: false, ...extra,
  });
}

test('APPJS-EXTRACTION-4 HTTP: real createApp serves extracted context + backup routes (legacy local mode, happy/error paths, no restore)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w822-extract-'));
  let runtime = null;
  try {
    runtime = makeRuntime(dir);
    writeFileSync(join(dir, 'brand.json'), '{"name":"W822 synthetic brand"}');
    const { app, db } = runtime;
    const projectRes = await http(app, 'POST', '/api/v1/projects', {
      body: { workspaceId: runtime.bootstrap.workspaceId, name: 'W822 Synthetic Context Project' },
    });
    assert.equal(projectRes.status, 201, projectRes.text);
    const projectId = projectRes.body.project.id;

    // Context: status, create 201, list/detail/retrieve and error mapping.
    let r = await http(app, 'GET', '/api/v1/v7/context/status');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.counts);

    r = await http(app, 'POST', '/api/v1/v7/context/entries', {
      body: {
        layer: 'project_knowledge', category: 'decision', title: 'W822 synthetic context',
        content: 'Synthetic context content for extraction parity.',
        scope: { projectId }, approved: true, owner: 'attacker', actor: 'attacker',
      },
    });
    assert.equal(r.status, 201, r.text);
    const entryId = r.body.entry.id;
    assert.equal(r.body.entry.status, 'approved');
    assert.equal(r.body.entry.owner, runtime.bootstrap.owner.id);
    assert.equal(r.body.entry.approvedBy, 'owner');

    r = await http(app, 'GET', '/api/v1/v7/context/entries');
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.entries.some((entry) => entry.id === entryId));
    r = await http(app, 'GET', `/api/v1/v7/context/entries/${entryId}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.entry.id, entryId);
    r = await http(app, 'POST', '/api/v1/v7/context/retrieve', {
      body: { scope: { projectId }, query: 'synthetic context' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.allowed, true);
    assert.ok(r.body.items.some((item) => item.id === entryId));
    r = await http(app, 'GET', '/api/v1/v7/context/policies');
    assert.equal(r.status, 200, r.text);
    assert.ok(Array.isArray(r.body.policies));

    // v7CbError maps service errors; v7BadBody maps a malformed/missing body.
    r = await http(app, 'GET', '/api/v1/v7/context/entries/ctx_w822_missing');
    assert.equal(r.status, 404, r.text);
    assert.equal(r.body.code, 'context/not-found');
    r = await http(app, 'POST', '/api/v1/v7/context/entries', { rawBody: '{' });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'v7/invalid-body');
    r = await http(app, 'POST', '/api/v1/v7/context/entries', {
      body: { layer: 'project_knowledge', category: 'decision', title: 'Missing project', content: 'x', scope: { projectId: 'p_w822_missing' } },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'context/invalid-scope');

    // Backups: read-only status families + list are served by the extracted
    // registrar. Happy create/verify/security runs on temp files only; no
    // stage/commit/discard route is called and no live file is restored.
    r = await http(app, 'GET', '/api/v1/v7/backups/status');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.backupCount, 0);
    r = await http(app, 'GET', '/api/v1/v7/backups/sources');
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.sources.some((source) => source.id === 'settings'));
    r = await http(app, 'GET', '/api/v1/v7/backups/security');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.security.epochs.access, 0);
    r = await http(app, 'GET', '/api/v1/v7/backups/staging');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.staging, []);
    r = await http(app, 'GET', '/api/v1/v7/backups');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.count, 0);

    r = await http(app, 'POST', '/api/v1/v7/backups', { body: { sources: ['settings'] } });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'ERR_BACKUP_WEAK_KEY');
    assert.equal(r.body.code, 'ERR_BACKUP_WEAK_KEY');
    r = await http(app, 'POST', '/api/v1/v7/backups', { rawBody: '{' });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'v7/invalid-body');

    r = await http(app, 'POST', '/api/v1/v7/backups', {
      body: { sources: ['settings'], passphrase: STRONG },
    });
    assert.equal(r.status, 201, r.text);
    const backupId = r.body.backup.id;
    assert.ok(backupId);
    assert.ok(!r.text.includes(STRONG), 'passphrase is never echoed');

    r = await http(app, 'GET', `/api/v1/v7/backups/${backupId}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.backup.id, backupId);
    r = await http(app, 'GET', '/api/v1/v7/backups');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.count, 1);
    r = await http(app, 'POST', `/api/v1/v7/backups/${backupId}/verify`, { body: { passphrase: 'wrong-w822-synthetic-passphrase' } });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'ERR_BACKUP_AUTH_FAILED');
    r = await http(app, 'POST', `/api/v1/v7/backups/${backupId}/verify`, { body: { passphrase: STRONG } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.verified.ok, true);
    assert.equal(r.body.verified.id, backupId);
    r = await http(app, 'POST', '/api/v1/v7/backups/bk_w822_missing/preview', { body: { passphrase: STRONG } });
    assert.equal(r.status, 404, r.text);
    assert.equal(r.body.code, 'v7/backup/not-found');

    r = await http(app, 'POST', '/api/v1/v7/backups/security', { body: { epochs: { access: 1 } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.security.epochs.access, 1);
    assert.equal(r.body.source, 'persisted-ledger');
    r = await http(app, 'GET', '/api/v1/v7/backups/security');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.security.epochs.access, 1);

    // Only metadata/security ledger writes happened; no staging rows were made.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM preview_sessions').get().n, 0);
    r = await http(app, 'GET', '/api/v1/v7/backups/staging');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.staging, []);
  } finally {
    try { runtime?.db?.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- Auth-configured integration (loopback test IdP, synthetic identities) ---
const CLIENT_ID = '1234567890-w822test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w822-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43188/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-8221', email: 'w822-owner@example.invalid', email_verified: true,
  name: 'W822 Owner', picture: 'https://example.invalid/w822-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-8222', email: 'w822-second@example.invalid', email_verified: true,
  name: 'W822 Second', picture: 'https://example.invalid/w822-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w822-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w822-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w822-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w822_second';
  const userId = 'u_w822_second_owner';
  const workspaceId = 'w_w822_second';
  const projectId = 'p_w822_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W822 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w822-second@example.invalid', 'W822 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W822 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W822 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('APPJS-EXTRACTION-4 HTTP: auth-configured createApp keeps signed-out 401 and non-owner 403 on both extracted families', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w822-auth-'));
      const runtime = makeRuntime(dir, { authTestIdp: provider });
      try {
        writeFileSync(join(dir, 'brand.json'), '{"name":"W822 auth synthetic brand"}');
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });
        const ownerMe = await (await runtime.app.request('http://localhost/api/v1/auth/me', { headers: { cookie: owner.cookie } })).json();
        const otherMe = await (await runtime.app.request('http://localhost/api/v1/auth/me', { headers: { cookie: other.cookie } })).json();
        assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);

        // Signed-out callers hit the central auth gate (401) before either registrar's handler.
        for (const [method, path, body] of [
          ['GET', '/api/v1/v7/context/status', undefined],
          ['POST', '/api/v1/v7/context/entries', { layer: 'project_knowledge', category: 'decision', title: 'x', content: 'x', scope: { projectId: 'p_w822' } }],
          ['GET', '/api/v1/v7/backups/status', undefined],
          ['POST', '/api/v1/v7/backups/security', { epochs: { access: 1 } }],
        ]) {
          const res = await http(runtime.app, method, path, { body });
          assert.equal(res.status, 401, `${method} ${path}`);
          assert.equal(res.body.code, 'auth/not-signed-in');
        }

        let r = await http(runtime.app, 'POST', '/api/v1/projects', {
          cookie: owner.cookie,
          body: { name: 'W822 Auth Context Project', workspaceId: runtime.bootstrap.workspaceId },
        });
        assert.equal(r.status, 201, r.text);
        const projectId = r.body.project.id;

        // Signed-in instance owner is admitted by both extracted families.
        r = await http(runtime.app, 'GET', '/api/v1/v7/context/status', { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        r = await http(runtime.app, 'POST', '/api/v1/v7/context/entries', {
          cookie: owner.cookie,
          body: {
            layer: 'project_knowledge', category: 'decision', title: 'W822 owner context',
            content: 'Owner context for auth-configured extraction parity.', scope: { projectId },
          },
        });
        assert.equal(r.status, 201, r.text);
        const ownerEntryId = r.body.entry.id;
        r = await http(runtime.app, 'GET', '/api/v1/v7/backups/status', { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        r = await http(runtime.app, 'POST', '/api/v1/v7/backups/security', {
          cookie: owner.cookie, body: { epochs: { access: 1 } },
        });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.security.epochs.access, 1);

        // Signed-in non-owner gets the generic owner-gate 403 on both GET and POST.
        for (const [method, path, body] of [
          ['GET', '/api/v1/v7/context/entries', undefined],
          ['POST', '/api/v1/v7/context/entries', { layer: 'project_knowledge', category: 'decision', title: 'Hijack', content: 'x', scope: { projectId } }],
          ['POST', '/api/v1/v7/context/retrieve', { scope: { projectId } }],
          ['GET', '/api/v1/v7/backups', undefined],
          ['POST', '/api/v1/v7/backups', { sources: ['settings'], passphrase: STRONG }],
          ['POST', '/api/v1/v7/backups/security', { epochs: { access: 99 } }],
        ]) {
          const res = await http(runtime.app, method, path, { cookie: other.cookie, body });
          assert.equal(res.status, 403, `${method} ${path}`);
          assert.equal(res.body.code, 'authz/route-not-wired');
        }

        // Non-owner denial changed nothing: owner still sees one entry and access epoch 1.
        r = await http(runtime.app, 'GET', '/api/v1/v7/context/entries', { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.body.entries.map((entry) => entry.id), [ownerEntryId]);
        r = await http(runtime.app, 'GET', '/api/v1/v7/backups/security', { cookie: owner.cookie });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.security.epochs.access, 1);
      } finally {
        try { runtime.db.close(); } catch { /* already closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});
