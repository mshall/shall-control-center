// APPJS-EXTRACTION-2 — static contract + real HTTP wiring checks for the
// game-studio route module extracted from app.js at 45f42ad8.
//
// The 39 route registrations, the GAME_CREATIVE_BUILTIN_PROVIDER_IDS set and
// gameCreativeProvidersForRequest moved verbatim to gameStudioRoutes.js.
// app.js keeps one composition call at the original sequence point, between
// the permission-proposal routes and the V5.0 Proactive Intelligence block.
// Central auth still runs first: the global app.use('*') session/authz gate is
// registered before any route, and the module adds no middleware of its own.
//
// Synthetic temp SQLite/dataDir only. No real data, credential, network,
// provider, engine discovery, Godot action, spend or scheduler start is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GAME_BUILD_TARGETS, GAME_CREATIVE_CATEGORIES, GAME_COST_CLASSES,
} from '@shall/shall-product';
import { registerGameStudioRoutes } from '../src/gameStudioRoutes.js';
import { createApp } from '../src/app.js';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const GATE = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
const ROUTES = readFileSync(new URL('../src/gameStudioRoutes.js', import.meta.url), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;
const APP_LINES_BEFORE = 16459;
const APP_LINES_AFTER = 14962;
const MODULE_LINES = 101;
const IMPORT_LINE = "import { registerGameStudioRoutes } from './gameStudioRoutes.js'; // APPJS-EXTRACTION-2: game-studio registrar at the original sequence point";
const CALL_BLOCK = [
  '  registerGameStudioRoutes(app, {',
  '    gameStudio, gameBuilds, db, authzAccessibleIds, authIsInstanceOwner, bootstrap, productError,',
  '  });',
].join('\n');

// Baseline (45f42ad8) effective contract snapshot after expanding the 39
// registrar routes back in at the call line. routeTableDigest is the sorted
// distinct method+path digest; routeTableOrderDigest is order-sensitive and
// guards the Hono registration sequence. Values match appjs-architecture-audit.
const BASELINE_ROUTE_TABLE_DIGEST = 'b8336cf2a0933b63589afdc922d4d97cd6868818d3666291fd4be61708749f0d';
const BASELINE_ROUTE_ORDER_DIGEST = 'cc78433eb1f1893f430abce51171075a8fa5eb67fab6e5e644ae0ff432347e09';

// Baseline order-sensitive manifest of the moved block (45f42ad8), 14 GET +
// 25 POST /api/v1/game-studio/* registrations.
const ORIGINAL_39_ROUTES = [
  ['get', '/api/v1/game-studio/games'],
  ['post', '/api/v1/game-studio/games'],
  ['get', '/api/v1/game-studio/games/:id'],
  ['post', '/api/v1/game-studio/games/:id/gdd'],
  ['get', '/api/v1/game-studio/engines'],
  ['post', '/api/v1/game-studio/engines/discover'],
  ['post', '/api/v1/game-studio/engines/:id/configure'],
  ['post', '/api/v1/game-studio/games/:id/scaffold'],
  ['post', '/api/v1/game-studio/games/:id/gdd/:gddId/approve'],
  ['get', '/api/v1/game-studio/games/:id/budget'],
  ['post', '/api/v1/game-studio/games/:id/budget'],
  ['post', '/api/v1/game-studio/games/:id/cost-checks'],
  ['get', '/api/v1/game-studio/games/:id/cost-events'],
  ['get', '/api/v1/game-studio/creative-providers'],
  ['post', '/api/v1/game-studio/creative-providers'],
  ['get', '/api/v1/game-studio/games/:id/assets'],
  ['post', '/api/v1/game-studio/games/:id/assets'],
  ['post', '/api/v1/game-studio/games/:id/assets/import'],
  ['get', '/api/v1/game-studio/assets/:id'],
  ['post', '/api/v1/game-studio/assets/:id/check'],
  ['post', '/api/v1/game-studio/assets/:id/approve'],
  ['get', '/api/v1/game-studio/games/:id/monetization'],
  ['post', '/api/v1/game-studio/games/:id/monetization/policy'],
  ['post', '/api/v1/game-studio/games/:id/monetization/earn'],
  ['post', '/api/v1/game-studio/games/:id/monetization/purchase'],
  ['get', '/api/v1/game-studio/games/:id/builds'],
  ['post', '/api/v1/game-studio/games/:id/builds'],
  ['get', '/api/v1/game-studio/builds/:id'],
  ['post', '/api/v1/game-studio/builds/:id/run'],
  ['get', '/api/v1/game-studio/games/:id/play-profile'],
  ['post', '/api/v1/game-studio/games/:id/play-defaults'],
  ['post', '/api/v1/game-studio/games/:id/godot-project'],
  ['post', '/api/v1/game-studio/games/:id/godot-reference'],
  ['post', '/api/v1/game-studio/games/:id/godot-export'],
  ['post', '/api/v1/game-studio/games/:id/godot-macos-export'],
  ['get', '/api/v1/game-studio/workforce/roles'],
  ['get', '/api/v1/game-studio/games/:id/workforce'],
  ['post', '/api/v1/game-studio/games/:id/workforce/assign'],
  ['post', '/api/v1/game-studio/games/:id/workforce/remove'],
];

function recordRegistrations() {
  const recorded = [];
  const app = {
    get: (path, handler) => recorded.push(['get', path, handler]),
    post: (path, handler) => recorded.push(['post', path, handler]),
    put: (path, handler) => recorded.push(['put', path, handler]),
    patch: (path, handler) => recorded.push(['patch', path, handler]),
    delete: (path, handler) => recorded.push(['delete', path, handler]),
  };
  registerGameStudioRoutes(app, {
    gameStudio: {}, gameBuilds: {}, db: {},
    authzAccessibleIds: () => [], authIsInstanceOwner: () => false,
    bootstrap: {}, productError: () => null,
  });
  return recorded;
}

function directStaticRoutes(source) {
  // Same lexical shape the audit script counts: app.<method>('<literal>').
  const re = /app\.(get|post|put|patch|delete)\(\s*(['"`])((?:\\.|(?!\2)[\s\S])*?)\2/g;
  const out = [];
  let match;
  while ((match = re.exec(source)) !== null) {
    out.push({ method: match[1], path: match[3], index: match.index });
  }
  return out;
}

test('APPJS-EXTRACTION-2 static: registrar owns exactly the 39 original game-studio routes in order', () => {
  const recorded = recordRegistrations();
  assert.equal(recorded.length, 39);
  assert.deepEqual(recorded.map(([method, path]) => [method, path]), ORIGINAL_39_ROUTES);
  assert.ok(recorded.every(([, path, handler]) => typeof path === 'string' && typeof handler === 'function'));
  const byMethod = {};
  for (const [method] of recorded) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 14, post: 25 });
  assert.equal(recorded.filter(([, path]) => path.startsWith('/api/v1/game-studio/')).length, 39);

  // The module is a single transport registrar importing only the three
  // GAME_* catalogue constants it uses from @shall/shall-product.
  const imports = [...ROUTES.matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)];
  assert.equal(imports.length, 1);
  assert.equal(imports[0][2], '@shall/shall-product');
  assert.equal(count(ROUTES, "import { GAME_CREATIVE_CATEGORIES, GAME_COST_CLASSES, GAME_BUILD_TARGETS } from '@shall/shall-product';"), 1);
  assert.equal(count(ROUTES, 'export function registerGameStudioRoutes(app, { gameStudio, gameBuilds, db, authzAccessibleIds, authIsInstanceOwner, bootstrap, productError }) {'), 1);
  assert.equal((ROUTES.match(/^export /gm) ?? []).length, 1);
  for (const forbidden of [
    /from\s+['"][^'"]*app\.js['"]/, /from\s+['"]hono['"]/, /\bnew\s+Hono\b/, /\bimport\s*\(/,
    /\brequire\s*\(/, /\bprocess\.env\b/, /\bDate\.now\b/, /\bMath\.random\b/, /\bfetch\s*\(/,
    /writeFileSync/, /node:fs|node:net|node:http|node:child_process/,
  ]) assert.equal(forbidden.test(ROUTES), false, `extracted module must stay transport-only: ${forbidden}`);
  assert.equal(count(ROUTES, 'app.use('), 0, 'no middleware in the extracted module');
  assert.equal(count(ROUTES, 'authGateAuthorizeRequest'), 0, 'the central auth gate stays in app.js');

  // Helpers and the three GAME_* constants live in the module only (no dual path).
  for (const helper of ['GAME_CREATIVE_BUILTIN_PROVIDER_IDS', 'gameCreativeProvidersForRequest']) {
    assert.equal(count(ROUTES, `const ${helper} =`), 1, `${helper} is defined once in the module`);
    assert.equal(APP.includes(helper), false, `app.js no longer owns ${helper}`);
  }
  for (const constant of ['GAME_CREATIVE_CATEGORIES', 'GAME_COST_CLASSES', 'GAME_BUILD_TARGETS']) {
    assert.equal(count(ROUTES, constant) >= 2, true, `module imports and uses ${constant}`);
    assert.equal(APP.includes(constant), false, `app.js no longer imports ${constant}`);
  }
  assert.equal((ROUTES.match(/^  app\.(get|post)\(/gm) ?? []).length, 39);
  assert.equal(count(ROUTES, "  app.get('/api/v1/game-studio/creative-providers', (c) => c.json({ providers: gameCreativeProvidersForRequest(c), categories: GAME_CREATIVE_CATEGORIES, costClasses: GAME_COST_CLASSES, note: 'Catalogue only. connected=true means a local procedural integration exists; no external provider is connected.' }));"), 1);
});

test('APPJS-EXTRACTION-2 static: app.js calls the registrar at the original sequence point and the effective route contract is unchanged', () => {
  assert.equal(count(APP, IMPORT_LINE), 1);
  assert.equal(count(APP, 'registerGameStudioRoutes'), 2, 'one import binding and one composition call');
  assert.equal(count(APP, CALL_BLOCK), 1);
  const callAt = APP.indexOf(CALL_BLOCK);
  assert.ok(callAt > 0);

  // No game-studio route registration or extracted handler body remains in
  // app.js. (gameStudio.getGame/listGames stay: godot-web file serving and the
  // runtime diagnostics counts legitimately still use the service in app.js.)
  const appRoutes = directStaticRoutes(APP);
  assert.equal(appRoutes.filter((route) => route.path.startsWith('/api/v1/game-studio/')).length, 0);
  for (const remnant of [
    'gameStudio.createGame(', 'gameStudio.scaffoldGame(', 'gameBuilds.createJob(',
    'gameStudio.listGameRoles(', 'gameBuilds.runJob(', 'gameCreativeProvidersForRequest(',
    'gameStudio.createGodotProject(', 'gameStudio.earnSandboxSparks(',
  ]) assert.equal(count(APP, remnant), 0, `app.js still owns extracted handler call ${remnant}`);
  assert.equal(/app\.(?:get|post|put|patch|delete)\(\s*['"`]\/api\/v1\/game-studio\//.test(APP), false);

  // Hono order: the permission-proposal decide route comes before the call and
  // the V5.0 Proactive Intelligence scan status route immediately after it.
  const previous = appRoutes.filter((route) => route.index < callAt).at(-1);
  const next = appRoutes.find((route) => route.index > callAt + CALL_BLOCK.length);
  assert.deepEqual([previous.method, previous.path], ['post', '/api/v1/permission-proposals/:id/decide']);
  assert.deepEqual([next.method, next.path], ['get', '/api/v1/intelligence/scan/status']);

  // The global central auth middleware (app.use('*')) stays in app.js before
  // this composition point; its game-studio authorization branches moved with
  // the gate body to requestAuthGate.js (APPJS-EXTRACTION-5).
  const gateAt = APP.indexOf("app.use('*', async (c, next) => {");
  assert.ok(gateAt > 0 && gateAt < callAt);
  assert.ok(APP.indexOf('const authGateAuthorizeRequest = createRequestAuthGate({') < callAt);
  assert.equal(count(GATE, "path === '/api/v1/game-studio/engines'"), 1);
  assert.equal(count(GATE, "path === '/api/v1/game-studio/creative-providers'"), 1);

  // Expand the registrar's 39 routes back in at the call line: the effective
  // 795-route table, method counts and order-sensitive digest equal baseline.
  const recorded = recordRegistrations().map(([method, path]) => [method, path]);
  const before = appRoutes.filter((route) => route.index < callAt).map(({ method, path }) => [method, path]);
  const after = appRoutes.filter((route) => route.index > callAt + CALL_BLOCK.length).map(({ method, path }) => [method, path]);
  const effective = [...before, ...recorded, ...after];
  assert.equal(before.length + after.length, 694, 'app.js direct static paths after extraction');
  assert.equal(effective.length, 733);
  const byMethod = {};
  for (const [method] of effective) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 327, post: 374, patch: 21, delete: 10, put: 1 });
  const keys = effective.map(([method, path]) => `${method} ${path}`);
  assert.equal(sha256(keys.join('\n')), BASELINE_ROUTE_ORDER_DIGEST);
  assert.equal(sha256([...new Set(keys)].sort().join('\n')), BASELINE_ROUTE_TABLE_DIGEST);

  // Exact extraction stats (w678 owns the follow-up line/sha pin refresh).
  assert.equal(lineCount(APP), APP_LINES_AFTER);
  assert.equal(lineCount(ROUTES), MODULE_LINES);
  assert.equal(APP_LINES_BEFORE - lineCount(APP), 1497);
  assert.ok(lineCount(ROUTES) < 200, 'the new module stays a small, cohesive route module');
});

async function request(app, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return { res, status: res.status, body: json, text };
}

function makeRuntime(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w815-game-extract-'));
  const runtime = createApp({
    dbPath: join(dir, 'extract.db'), dataDir: dir, autoStartScheduler: false,
    ...extra,
  });
  return { runtime, dir };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

test('APPJS-EXTRACTION-2 HTTP: real createApp serves extracted game-studio routes (legacy local mode)', async () => {
  const ctx = makeRuntime();
  try {
    const { app, db } = ctx.runtime;

    let r = await request(app, 'GET', '/api/v1/game-studio/engines');
    assert.equal(r.status, 200, r.text);
    assert.ok(Array.isArray(r.body.engines));
    assert.deepEqual(r.body.adapters, ['unreal', 'unity', 'godot']);

    r = await request(app, 'GET', '/api/v1/game-studio/games');
    assert.equal(r.status, 200, r.text);
    assert.ok(Array.isArray(r.body.games));

    // Missing project query (db dependency) and unknown game (gameStudio
    // dependency) keep their original 404 shapes.
    r = await request(app, 'GET', '/api/v1/game-studio/games?projectId=missing_w815');
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'project not found' });
    r = await request(app, 'GET', '/api/v1/game-studio/games/gp_missing_w815');
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'game project not found' });
    r = await request(app, 'POST', '/api/v1/game-studio/games/gp_missing_w815/gdd');
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'game project not found' });

    // Build-job lookup (gameBuilds dependency) and an unknown path under the
    // moved prefix both stay ordinary 404s, not accidental matches.
    r = await request(app, 'GET', '/api/v1/game-studio/builds/build_missing_w815');
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'build job not found' });
    r = await request(app, 'GET', '/api/v1/game-studio/not-a-route-w815');
    assert.equal(r.status, 404, r.text);

    // Creative-provider catalogue: the moved helper and the three GAME_*
    // imports from @shall/shall-product are wired through the registrar.
    r = await request(app, 'GET', '/api/v1/game-studio/creative-providers');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.categories, GAME_CREATIVE_CATEGORIES);
    assert.deepEqual(r.body.costClasses, GAME_COST_CLASSES);
    assert.ok(Array.isArray(r.body.providers));
    assert.ok(r.body.providers.some((provider) => provider.id === 'prov_shall_canvas'));
    assert.match(r.body.note, /^Catalogue only\./);

    // Happy create + read path through three moved routes. Synthetic project
    // and temp dataDir only: no engine discovery, Godot action or external call.
    const projectId = 'p_w815_synthetic';
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(projectId, ctx.runtime.bootstrap.workspaceId, 'W815 Synthetic Project', 'greenfield', 'active');
    r = await request(app, 'POST', '/api/v1/game-studio/games', {
      projectId, name: 'W815 Synthetic Game', concept: 'Synthetic extraction fixture only.',
      platforms: ['web'], engine: 'auto',
    });
    assert.equal(r.status, 201, r.text);
    const gameId = r.body.id;
    assert.match(gameId, /^gp_/);
    assert.equal(r.body.projectId, projectId);
    assert.equal(r.body.name, 'W815 Synthetic Game');
    assert.equal(r.body.gddVersions.length, 1);
    assert.ok(r.body.latestGdd?.id);
    assert.equal(r.body.workspaceRef, `game-projects/${gameId}`);

    r = await request(app, 'GET', `/api/v1/game-studio/games/${gameId}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.id, gameId);
    assert.equal(r.body.latestGdd.id, r.body.gddVersions[0].id);

    r = await request(app, 'GET', '/api/v1/game-studio/games');
    assert.equal(r.status, 200, r.text);
    assert.ok(r.body.games.some((game) => game.id === gameId));

    r = await request(app, 'GET', `/api/v1/game-studio/games/${gameId}/budget`);
    assert.equal(r.status, 200, r.text);
    assert.equal(typeof r.body.monthlyLimitCents, 'number');

    // GAME_BUILD_TARGETS is imported by the module and feeds this response.
    r = await request(app, 'GET', `/api/v1/game-studio/games/${gameId}/builds`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.jobs, []);
    assert.deepEqual(r.body.targets, Object.entries(GAME_BUILD_TARGETS).map(([id, spec]) => ({
      id, label: spec.label, steps: spec.steps,
    })));

    r = await request(app, 'GET', `/api/v1/game-studio/games/${gameId}/assets`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.assets, []);
  } finally { closeRuntime(ctx); }
});

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'NODE_ENV',
  'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_TEST_ONLY_IDP',
];

test('APPJS-EXTRACTION-2 HTTP: auth-configured app still gates extracted game-studio routes (signed-out 401)', async () => {
  const saved = Object.fromEntries(AUTH_ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    process.env.SHALL_GOOGLE_CLIENT_ID = '1234567890-w815test.apps.googleusercontent.com';
    process.env.SHALL_GOOGLE_CLIENT_SECRET = 'w815-test-only-client-secret';
    process.env.SHALL_GOOGLE_REDIRECT_URI = 'http://127.0.0.1:43181/api/v1/auth/google/callback';
    const ctx = makeRuntime();
    try {
      for (const [method, path, body] of [
        ['GET', '/api/v1/game-studio/games'],
        ['GET', '/api/v1/game-studio/engines'],
        ['GET', '/api/v1/game-studio/creative-providers'],
        ['POST', '/api/v1/game-studio/games', {}],
        ['POST', '/api/v1/game-studio/engines/discover', {}],
      ]) {
        const r = await request(ctx.runtime.app, method, path, body);
        assert.equal(r.status, 401, `${method} ${path}: ${r.text}`);
        assert.equal(r.body.code, 'auth/not-signed-in');
      }
    } finally { closeRuntime(ctx); }
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});
