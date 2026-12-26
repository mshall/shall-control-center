// APPJS-EXTRACTION-3 — static contract + real HTTP wiring checks for the
// previews route module extracted from app.js at b467ecc0.
//
// The 23 /api/v1/previews/* route registrations, previewRouteOwnerOnly and
// both app.use registrations moved verbatim to previewRoutes.js. app.js keeps
// one composition call at the original sequence point, before the V5.0
// Multi-Device Compute Network block. The central auth gate still runs first;
// the route-registration owner gate is retained as defence in depth.
//
// Synthetic temp SQLite/dataDir only. Auth tests use the existing in-repo
// loopback test IdP (no real Google/network, no credentials or browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { registerPreviewRoutes } from '../src/previewRoutes.js';
import { registerGameStudioRoutes } from '../src/gameStudioRoutes.js';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const GATE = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
const ROUTES = readFileSync(new URL('../src/previewRoutes.js', import.meta.url), 'utf8');
const GAME_STUDIO_ROUTES = readFileSync(new URL('../src/gameStudioRoutes.js', import.meta.url), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;
const APP_LINES_BEFORE = 16381;
const APP_LINES_AFTER = 14782;
const MODULE_LINES = 74;
const IMPORT_LINE = "import { registerPreviewRoutes } from './previewRoutes.js'; // APPJS-EXTRACTION-3: previews registrar at the original sequence point";
const CALL_BLOCK = [
  '  registerPreviewRoutes(app, {',
  '    previews, db, actionCenter, effectiveDataDir, productError,',
  '    authRouteGateEnabled, authIsInstanceOwner, authGateDeny,',
  '  });',
].join('\n');

// Baseline (b467ecc0) app.js-local contract: 756 direct static routes
// (the 39 game-studio routes were already in gameStudioRoutes.js).
const BASELINE_DIRECT_ROUTE_TABLE_DIGEST = '684478b6fd7a20b0fa09362bba3aa084d4149246c158d091ae0f3e2482aa1c47';
const BASELINE_DIRECT_ROUTE_ORDER_DIGEST = '5c8cf195881a1a88e0823c6d11ff6c6a19272b20b175a6eb562b06a085a5b28b';

// Global effective contract after expanding BOTH extracted route modules
// (same values as w815's 795-route baseline snapshot).
const EFFECTIVE_ROUTE_TABLE_DIGEST = '64b4f5fa79f77950bc8c09687a595e608c224f3d02e05b11e7404d38dc97dc76';
const EFFECTIVE_ROUTE_ORDER_DIGEST = 'a5134bdfd87b777618f332a08cb28dfb8af4b4e04e3d97d67b2d50062bf8704b';

// Original order-sensitive manifest of the moved block (b467ecc0):
// 6 GET + 15 POST + 1 PATCH + 1 DELETE = 23 /api/v1/previews/* routes.
const ORIGINAL_23_ROUTES = [
  ['get', '/api/v1/previews'],
  ['post', '/api/v1/previews'],
  ['get', '/api/v1/previews/:id'],
  ['post', '/api/v1/previews/:id/takeover'],
  ['post', '/api/v1/previews/:id/return-control'],
  ['post', '/api/v1/previews/:id/pause'],
  ['post', '/api/v1/previews/:id/resume'],
  ['post', '/api/v1/previews/:id/instructions'],
  ['post', '/api/v1/previews/:id/end'],
  ['post', '/api/v1/previews/:id/revoke'],
  ['post', '/api/v1/previews/:id/capture'],
  ['post', '/api/v1/previews/:id/navigate'],
  ['post', '/api/v1/previews/:id/click'],
  ['post', '/api/v1/previews/:id/run'],
  ['get', '/api/v1/previews/:id/script-runs'],
  ['get', '/api/v1/previews/:id/actions'],
  ['get', '/api/v1/previews/:id/captures'],
  ['get', '/api/v1/previews/captures/:cid/file'],
  ['post', '/api/v1/previews/captures/:cid/annotations'],
  ['post', '/api/v1/previews/annotations/:id/status'],
  ['patch', '/api/v1/previews/annotations/:id'],
  ['delete', '/api/v1/previews/annotations/:id'],
  ['post', '/api/v1/previews/annotations/:id/action'],
];

function recordPreviewRegistrations() {
  const recorded = [];
  const app = {
    use: (...args) => recorded.push(['use', ...args]),
  };
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']) {
    app[method] = (path, handler) => recorded.push([method, path, handler]);
  }
  registerPreviewRoutes(app, {
    previews: {}, db: {}, actionCenter: {}, effectiveDataDir: '/tmp/w817-unused',
    productError: () => null,
    authRouteGateEnabled: false,
    authIsInstanceOwner: () => false,
    authGateDeny: () => null,
  });
  return recorded;
}

function recordGameStudioRegistrations() {
  const recorded = [];
  const app = {};
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head']) {
    app[method] = (path, handler) => recorded.push([method, path, handler]);
  }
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

test('APPJS-EXTRACTION-3 static: registrar owns exactly the 23 original preview routes, ordered after both owner-gate app.use calls', () => {
  const recorded = recordPreviewRegistrations();
  assert.equal(recorded.length, 25);
  const uses = recorded.filter(([method]) => method === 'use');
  const routes = recorded.filter(([method]) => method !== 'use');
  assert.equal(uses.length, 2);
  assert.deepEqual(uses.map(([, path]) => path), ['/api/v1/previews', '/api/v1/previews/*']);
  assert.equal(uses[0][2], uses[1][2], 'both app.use calls share previewRouteOwnerOnly');
  assert.equal(typeof uses[0][2], 'function');
  assert.deepEqual(recorded.slice(0, 2).map(([method]) => method), ['use', 'use']);
  assert.deepEqual(routes.map(([method, path]) => [method, path]), ORIGINAL_23_ROUTES);
  assert.ok(routes.every(([, path, handler]) => typeof path === 'string' && typeof handler === 'function'));
  const byMethod = {};
  for (const [method] of routes) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 6, post: 15, patch: 1, delete: 1 });
  assert.equal(routes.filter(([, path]) => path.startsWith('/api/v1/previews')).length, 23);

  // The module is a single transport registrar importing only node:fs/path
  // for the capture-file handler.
  const imports = [...ROUTES.matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)];
  assert.deepEqual(imports.map((match) => match[2]), ['node:fs', 'node:path']);
  assert.equal(count(ROUTES, "import { existsSync, readFileSync } from 'node:fs';"), 1);
  assert.equal(count(ROUTES, "import { join } from 'node:path';"), 1);
  assert.equal(count(ROUTES, 'export function registerPreviewRoutes(app, { previews, db, actionCenter, effectiveDataDir, productError, authRouteGateEnabled, authIsInstanceOwner, authGateDeny }) {'), 1);
  assert.equal((ROUTES.match(/^export /gm) ?? []).length, 1);
  for (const forbidden of [
    /from\s+['"][^'"]*app\.js['"]/, /from\s+['"]hono['"]/, /\bnew\s+Hono\b/, /\bimport\s*\(/,
    /\brequire\s*\(/, /\bprocess\.env\b/, /\bDate\.now\b/, /\bMath\.random\b/, /\bfetch\s*\(/,
    /writeFileSync/, /node:net|node:http|node:child_process/,
  ]) assert.equal(forbidden.test(ROUTES), false, `extracted module must stay transport-only: ${forbidden}`);

  // previewRouteOwnerOnly is defined once and registered on both preview paths
  // before the first route, preserving auth-disabled legacy pass-through.
  assert.equal(count(ROUTES, 'const previewRouteOwnerOnly = async (c, next) => {'), 1);
  assert.equal(count(ROUTES, 'app.use('), 2);
  assert.equal(count(ROUTES, "app.use('/api/v1/previews', previewRouteOwnerOnly);"), 1);
  assert.equal(count(ROUTES, "app.use('/api/v1/previews/*', previewRouteOwnerOnly);"), 1);
  const firstRouteAt = ROUTES.indexOf("  app.get('/api/v1/previews', (c) => {");
  assert.ok(firstRouteAt > 0);
  assert.ok(ROUTES.indexOf("app.use('/api/v1/previews', previewRouteOwnerOnly);") < firstRouteAt);
  assert.ok(ROUTES.indexOf("app.use('/api/v1/previews/*', previewRouteOwnerOnly);") < firstRouteAt);
  for (const needle of [
    'if (authRouteGateEnabled) {',
    "const ctx = c.get('authContext') ?? null;",
    "if (!ctx || ctx.kind !== 'session' || !authIsInstanceOwner(ctx)) {",
    "return authGateDeny(c, 403, 'authz/previews-owner-only',",
    "'managed previews and browser control are restricted to the instance owner');",
    'await next();',
  ]) assert.equal(count(ROUTES, needle), 1, `previewRouteOwnerOnly text kept once: ${needle}`);

  // Legitimate static handler-text pins moved to the new module (not weakened).
  assert.equal(count(ROUTES, "  app.post('/api/v1/previews/annotations/:id/action', async (c) => {"), 1);
  assert.ok(ROUTES.includes("const actionItem = actionCenter.create({ projectId: ann.projectId, title: `Review preview note: ${ann.comment.slice(0, 120)}`, kind: 'review', detail, requestedBy: 'preview_annotation', options: ['fix', 'dismiss'] });"));
  assert.ok(ROUTES.includes("if (!ann || (body.projectId && ann.projectId !== body.projectId)) return c.json({ error: 'preview annotation not found in the explicit project' }, 404);"));
  assert.ok(ROUTES.includes("if (!existsSync(abs)) return c.json({ error: 'capture bytes missing on disk' }, 410); return new Response(readFileSync(abs), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } }); });"));
  assert.equal(count(ROUTES, "app.get('/api/v1/previews/captures/:cid/file', (c) => { const cap = previews.getCapture(c.req.param('cid'));"), 1);
});

test('APPJS-EXTRACTION-3 static: app.js calls the registrar at the original sequence point and expands to the unchanged contract', () => {
  assert.equal(count(APP, IMPORT_LINE), 1);
  assert.equal(count(APP, 'registerPreviewRoutes'), 2, 'one import binding and one composition call');
  assert.equal(count(APP, CALL_BLOCK), 1);
  const callAt = APP.indexOf(CALL_BLOCK);
  assert.ok(callAt > 0);

  // No preview route registration, middleware or extracted handler body
  // remains in app.js. The central auth-gate previews branch stays in app.js.
  const appRoutes = directStaticRoutes(APP);
  assert.equal(appRoutes.length, 694, 'app.js direct static routes after extraction');
  assert.equal(appRoutes.filter((route) => route.path.startsWith('/api/v1/previews')).length, 0);
  assert.equal(/app\.(?:get|post|put|patch|delete)\(\s*['"`]\/api\/v1\/previews/.test(APP), false);
  assert.equal(count(APP, "app.use('/api/v1/previews'"), 0);
  assert.equal(count(APP, 'const previewRouteOwnerOnly ='), 0, 'gate definition lives only in previewRoutes.js');
  assert.equal(count(APP, 'previewRouteOwnerOnly'), 1, 'only the call-site comment names the gate');
  assert.match(APP.split('\n').find((line) => line.includes('previewRouteOwnerOnly')), /^\s*\/\//);
  for (const remnant of [
    'previews.createSession(', 'previews.listSessions(', 'previews.capture(',
    'previews.addCaptureAnnotation(', 'previews.updateCaptureAnnotation(',
    'previews.deleteCaptureAnnotation(', 'previews.linkCaptureAnnotationAction(',
  ]) assert.equal(count(APP, remnant), 0, `app.js still owns extracted handler call ${remnant}`);
  // APPJS-EXTRACTION-5 moved the auth-gate body to requestAuthGate.js.
  assert.equal(count(GATE, "path === '/api/v1/previews' || path.startsWith('/api/v1/previews/')"), 1);
  assert.equal(count(APP, "authz/previews-owner-only"), 0);
  assert.equal(count(ROUTES, "authz/previews-owner-only"), 1);

  // Hono order: the design-studio token diff route comes before the call and
  // GET /api/v1/compute/nodes immediately after it.
  const previous = appRoutes.filter((route) => route.index < callAt).at(-1);
  const next = appRoutes.find((route) => route.index > callAt + CALL_BLOCK.length);
  assert.deepEqual([previous.method, previous.path], ['get', '/api/v1/design/systems/:id/tokens/diff']);
  assert.deepEqual([next.method, next.path], ['get', '/api/v1/compute/nodes']);

  // The global central auth middleware (app.use('*')) is still registered
  // before this composition point; its previews authorization branch moved
  // with the gate body to requestAuthGate.js (APPJS-EXTRACTION-5).
  const gateAt = APP.indexOf("app.use('*', async (c, next) => {");
  assert.ok(gateAt > 0 && gateAt < callAt);
  const gateBranchAt = GATE.indexOf("path === '/api/v1/previews' || path.startsWith('/api/v1/previews/')");
  assert.ok(gateBranchAt > 0);
  assert.ok(GATE.indexOf('const authorizeRequest = async (c, ctx) => {') < gateBranchAt);
  assert.ok(APP.indexOf('const authGateAuthorizeRequest = createRequestAuthGate({') < callAt);
  assert.ok(APP.indexOf('const previewRouteOwnerOnly') < 0, 'no duplicate middleware in app.js');

  // Expand previewRoutes at its call line (the audit --expand-route-module
  // equivalent): 733 + 23 = 756 routes equals the b467ecc0 direct baseline.
  const previewManifest = recordPreviewRegistrations()
    .filter(([method]) => method !== 'use')
    .map(([method, path]) => [method, path]);
  const beforeCall = appRoutes.filter((route) => route.index < callAt).map(({ method, path }) => [method, path]);
  const afterCall = appRoutes.filter((route) => route.index > callAt + CALL_BLOCK.length).map(({ method, path }) => [method, path]);
  const localEffective = [...beforeCall, ...previewManifest, ...afterCall];
  assert.equal(localEffective.length, 717);
  const localKeys = localEffective.map(([method, path]) => `${method} ${path}`);
  assert.equal(sha256([...new Set(localKeys)].sort().join('\n')), BASELINE_DIRECT_ROUTE_TABLE_DIGEST);
  assert.equal(sha256(localKeys.join('\n')), BASELINE_DIRECT_ROUTE_ORDER_DIGEST);

  // Expand BOTH extracted registrar modules (game-studio 39 + previews 23):
  // the full 795-route global contract, method counts and digests are identical.
  const gsCallAt = APP.indexOf('registerGameStudioRoutes(app, {');
  assert.ok(gsCallAt > 0 && gsCallAt < callAt);
  const gameStudioManifest = recordGameStudioRegistrations().map(([method, path]) => [method, path]);
  assert.equal(gameStudioManifest.length, 39);
  const beforeGsCall = appRoutes.filter((route) => route.index < gsCallAt).map(({ method, path }) => [method, path]);
  const betweenCalls = appRoutes
    .filter((route) => route.index > gsCallAt && route.index < callAt)
    .map(({ method, path }) => [method, path]);
  const effective = [...beforeGsCall, ...gameStudioManifest, ...betweenCalls, ...previewManifest, ...afterCall];
  assert.equal(effective.length, 756);
  assert.equal(new Set(effective.map(([method, path]) => `${method} ${path}`)).size, 756);
  const byMethod = {};
  for (const [method] of effective) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 333, post: 389, patch: 22, delete: 11, put: 1 });
  const effectiveKeys = effective.map(([method, path]) => `${method} ${path}`);
  assert.equal(sha256([...new Set(effectiveKeys)].sort().join('\n')), EFFECTIVE_ROUTE_TABLE_DIGEST);
  assert.equal(sha256(effectiveKeys.join('\n')), EFFECTIVE_ROUTE_ORDER_DIGEST);
  assert.equal(directStaticRoutes(GAME_STUDIO_ROUTES).length, 39, 'game-studio module route count is unchanged');

  // Exact extraction stats (w678 owns the follow-up line/sha pin refresh).
  assert.equal(lineCount(APP), APP_LINES_AFTER);
  assert.equal(lineCount(ROUTES), MODULE_LINES);
  assert.equal(APP_LINES_BEFORE - lineCount(APP), 1599);
  assert.ok(lineCount(APP) < 16381, 'app.js drops below its pre-extraction line count');
  assert.ok(lineCount(ROUTES) < 120, 'the new module stays a small, cohesive route module');
});

function previewGateApp({ authRouteGateEnabled, authContext, isOwner = (ctx) => ctx?.owner === true }) {
  const app = new Hono();
  const seen = { sessions: 0 };
  if (authContext !== undefined) {
    app.use('*', async (c, next) => { c.set('authContext', authContext); await next(); });
  }
  registerPreviewRoutes(app, {
    previews: {
      listSessions: () => { seen.sessions += 1; return []; },
      getSession: () => null,
    },
    db: { prepare() { throw new Error('db must not be reached in the owner-gate test'); } },
    actionCenter: {}, effectiveDataDir: '/tmp/w817-unused', productError: () => null,
    authRouteGateEnabled, authIsInstanceOwner: isOwner,
    authGateDeny: (c, status, code, message) => c.json({ error: message, code }, status),
  });
  return { app, seen };
}

test('APPJS-EXTRACTION-3 gate: previewRouteOwnerOnly allows auth-off/owner and denies no-session/non-owner/non-session principals before routes', async () => {
  // Auth unconfigured: legacy single-owner local runtime stays open (no principal).
  let { app, seen } = previewGateApp({ authRouteGateEnabled: false, authContext: undefined });
  let res = await app.request('http://localhost/api/v1/previews');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sessions: [] });
  assert.equal(seen.sessions, 1);

  // Auth configured, no session context: 403 before the list handler.
  ({ app, seen } = previewGateApp({ authRouteGateEnabled: true, authContext: undefined }));
  res = await app.request('http://localhost/api/v1/previews');
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'authz/previews-owner-only');
  assert.equal(seen.sessions, 0);

  // Auth configured, signed-in non-owner session: 403 before the list handler.
  ({ app, seen } = previewGateApp({ authRouteGateEnabled: true, authContext: { kind: 'session', owner: false } }));
  res = await app.request('http://localhost/api/v1/previews');
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'authz/previews-owner-only');
  assert.equal(seen.sessions, 0);

  // Auth configured, non-session principal even if owner: 403 (kind must be session).
  ({ app, seen } = previewGateApp({ authRouteGateEnabled: true, authContext: { kind: 'api-token', owner: true } }));
  res = await app.request('http://localhost/api/v1/previews');
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'authz/previews-owner-only');
  assert.equal(seen.sessions, 0);

  // Auth configured, signed-in instance owner: allowed through to the route.
  ({ app, seen } = previewGateApp({ authRouteGateEnabled: true, authContext: { kind: 'session', owner: true } }));
  res = await app.request('http://localhost/api/v1/previews');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sessions: [] });
  assert.equal(seen.sessions, 1);

  // The wildcard app.use('/api/v1/previews/*') also gates a subpath before
  // routing: non-owner 403 vs owner reaching the session handler's 404.
  ({ app } = previewGateApp({ authRouteGateEnabled: true, authContext: { kind: 'session', owner: false } }));
  res = await app.request('http://localhost/api/v1/previews/ps_missing_w817');
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'authz/previews-owner-only');
  ({ app } = previewGateApp({ authRouteGateEnabled: true, authContext: { kind: 'session', owner: true } }));
  res = await app.request('http://localhost/api/v1/previews/ps_missing_w817');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'preview session not found in the explicit project' });
});

async function request(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function req(app, method, path, options = {}) {
  const res = await request(app, method, path, options);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  return { res, status: res.status, text, body: json };
}

function makeRuntime(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w817-previews-extract-'));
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

test('APPJS-EXTRACTION-3 HTTP: real createApp serves extracted previews + capture/annotation routes (legacy local mode)', async () => {
  const ctx = makeRuntime();
  try {
    const { app, db, previews } = ctx.runtime;
    const projectBody = { workspaceId: ctx.runtime.bootstrap.workspaceId, name: 'W817 Synthetic Preview Project' };
    let r = await req(app, 'POST', '/api/v1/projects', { body: projectBody });
    assert.equal(r.status, 201, r.text);
    const projectId = r.body.project.id;
    r = await req(app, 'POST', '/api/v1/projects', {
      body: { workspaceId: ctx.runtime.bootstrap.workspaceId, name: 'W817 Other Preview Project' },
    });
    assert.equal(r.status, 201, r.text);
    const otherProjectId = r.body.project.id;

    // Empty list, project filter validation and unknown session/route errors.
    r = await req(app, 'GET', '/api/v1/previews');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { sessions: [] });
    r = await req(app, 'GET', '/api/v1/previews?projectId=missing_w817');
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'project not found' });
    r = await req(app, 'GET', '/api/v1/previews/ps_missing_w817');
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'preview session not found in the explicit project' });
    r = await req(app, 'GET', '/api/v1/previews/not-a-preview-route-w817');
    assert.equal(r.status, 404);

    // Validation still comes from the preview service via productError.
    r = await req(app, 'POST', '/api/v1/previews', {
      body: { projectId, title: 'No domains', previewKind: 'browser', environment: 'synthetic', authorizedDomains: [] },
    });
    assert.equal(r.status, 400, r.text);
    assert.ok(r.body?.error);

    const createBody = {
      projectId, title: 'W817 synthetic preview', previewKind: 'browser', environment: 'synthetic',
      authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate', 'read'],
      dataClassification: 'project_confidential', agentName: 'agent-a',
    };
    r = await req(app, 'POST', '/api/v1/previews', { body: createBody });
    assert.equal(r.status, 201, r.text);
    const sid = r.body.id;
    assert.equal(r.body.projectId, projectId);
    assert.equal(r.body.status, 'active');
    assert.equal(r.body.controlOwner, 'agent');

    r = await req(app, 'GET', `/api/v1/previews?projectId=${projectId}`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.sessions.map((s) => s.id), [sid]);
    r = await req(app, 'GET', `/api/v1/previews/${sid}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.id, sid);
    r = await req(app, 'GET', `/api/v1/previews/${sid}?projectId=${otherProjectId}`);
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'preview session not found in the explicit project' });

    // Moved control-state handlers: takeover, instruction, return, pause, resume.
    r = await req(app, 'POST', `/api/v1/previews/${sid}/takeover`, { body: {} });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'owner_control');
    r = await req(app, 'POST', `/api/v1/previews/${sid}/instructions`, { body: { instruction: 'Synthetic instruction' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.currentOperation, 'Synthetic instruction');
    r = await req(app, 'POST', `/api/v1/previews/${sid}/return-control`, { body: {} });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.controlOwner, 'agent');
    r = await req(app, 'POST', `/api/v1/previews/${sid}/pause`, { body: {} });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'paused');
    r = await req(app, 'POST', `/api/v1/previews/${sid}/resume`, { body: {} });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'active');

    // Capture route: unauthorized host is refused before any browser is touched.
    r = await req(app, 'POST', `/api/v1/previews/${sid}/capture`, {
      body: { url: 'https://evil.invalid/', actor: 'owner' },
    });
    assert.equal(r.status, 400, r.text);
    assert.match(r.body.error, /not in this session's authorized domains/);

    // Capture happy path via a stubbed service capture (no browser/Chrome used):
    // proves the moved handler awaits previews.capture(...) and returns 201.
    const originalCapture = previews.capture;
    let captureArgs = null;
    previews.capture = async (id, body) => {
      captureArgs = { id, body };
      return {
        id: 'pc_w817_capture', sessionId: id, projectId, url: body.url, width: 1280, height: 900,
        bytes: 8, capturedAt: '2026-12-26T00:00:00.000Z', actor: 'owner', createdAt: '2026-12-26T00:00:00.000Z',
        fileUrl: '/api/v1/previews/captures/pc_w817_capture/file?projectId=' + projectId,
        labels: { evidenceType: 'preview_screenshot', liveStream: false }, annotations: [],
      };
    };
    try {
      r = await req(app, 'POST', `/api/v1/previews/${sid}/capture`, {
        body: { url: 'https://synthetic.example.invalid/', actor: 'owner' },
      });
      assert.equal(r.status, 201, r.text);
      assert.equal(r.body.id, 'pc_w817_capture');
      assert.equal(captureArgs.id, sid);
      assert.equal(captureArgs.body.url, 'https://synthetic.example.invalid/');
    } finally { previews.capture = originalCapture; }

    // Capture rows are read/served by the moved list + file routes. Synthetic
    // 8-byte PNG signature only; temp dataDir, no real screenshot evidence.
    const capId = 'pc_w817_capture';
    const rel = `previews/${sid}/${capId}.png`;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    mkdirSync(join(ctx.dir, 'previews', sid), { recursive: true });
    writeFileSync(join(ctx.dir, rel), png);
    const at = '2026-12-26T00:00:00.000Z';
    db.prepare(`INSERT INTO preview_captures(id,session_id,project_id,url,file_path,width,height,bytes,captured_at,actor,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(capId, sid, projectId,
      'https://synthetic.example.invalid/', rel, 1280, 900, png.length, at, 'owner', at);

    r = await req(app, 'GET', `/api/v1/previews/${sid}/captures`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.captures.map((capture) => capture.id), [capId]);

    let res = await request(app, 'GET', `/api/v1/previews/captures/${capId}/file?projectId=${encodeURIComponent(projectId)}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);

    r = await req(app, 'GET', `/api/v1/previews/captures/${capId}/file?projectId=${otherProjectId}`);
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'preview capture not found' });
    r = await req(app, 'GET', `/api/v1/previews/captures/${capId}/file`);
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'preview capture not found' });

    const missingCapId = 'pc_w817_missing';
    db.prepare(`INSERT INTO preview_captures(id,session_id,project_id,url,file_path,width,height,bytes,captured_at,actor,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(missingCapId, sid, projectId,
      'https://synthetic.example.invalid/missing', `previews/${sid}/${missingCapId}.png`, 1280, 900, 1, at, 'owner', at);
    r = await req(app, 'GET', `/api/v1/previews/captures/${missingCapId}/file?projectId=${projectId}`);
    assert.equal(r.status, 410, r.text);
    assert.deepEqual(r.body, { error: 'capture bytes missing on disk' });

    // Annotation CRUD status semantics and the actionCenter dependency.
    r = await req(app, 'POST', `/api/v1/previews/captures/${capId}/annotations`, {
      body: { comment: 'Synthetic review note', xPercent: 10, yPercent: 20, severity: 'medium' },
    });
    assert.equal(r.status, 201, r.text);
    const annId = r.body.id;
    assert.equal(r.body.captureId, capId);
    assert.equal(r.body.status, 'open');
    r = await req(app, 'POST', `/api/v1/previews/captures/${capId}/annotations`, {
      body: { comment: 'Wrong project', projectId: otherProjectId },
    });
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.body, { error: 'preview capture not found in the explicit project' });
    r = await req(app, 'PATCH', `/api/v1/previews/annotations/${annId}`, {
      body: { comment: 'Edited synthetic note', xPercent: 30, yPercent: 40, severity: 'high' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.comment, 'Edited synthetic note');
    assert.equal(r.body.severity, 'high');
    r = await req(app, 'POST', `/api/v1/previews/annotations/${annId}/action`, { body: { projectId } });
    assert.equal(r.status, 201, r.text);
    assert.ok(r.body.actionItem?.id);
    assert.equal(r.body.annotation.actionItemId, r.body.actionItem.id);
    r = await req(app, 'POST', `/api/v1/previews/annotations/${annId}/action`, { body: { projectId } });
    assert.equal(r.status, 400, r.text);
    assert.deepEqual(r.body, { error: 'annotation is already linked to an action item' });

    r = await req(app, 'POST', `/api/v1/previews/captures/${capId}/annotations`, {
      body: { comment: 'Delete me', severity: 'low' },
    });
    assert.equal(r.status, 201, r.text);
    const deleteId = r.body.id;
    r = await req(app, 'POST', `/api/v1/previews/annotations/${deleteId}/status`, { body: { status: 'resolved' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'resolved');
    r = await req(app, 'DELETE', `/api/v1/previews/annotations/${deleteId}?projectId=${projectId}`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { deleted: true, id: deleteId });

    r = await req(app, 'GET', `/api/v1/previews/${sid}/script-runs`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { runs: [] });
    r = await req(app, 'GET', `/api/v1/previews/${sid}/actions`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body, { actions: [] });

    // End and revoke keep their original state semantics.
    r = await req(app, 'POST', `/api/v1/previews/${sid}/end`, { body: { reason: 'Synthetic complete' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'ended');
    r = await req(app, 'POST', '/api/v1/previews', { body: { ...createBody, title: 'W817 second preview' } });
    assert.equal(r.status, 201, r.text);
    const secondId = r.body.id;
    r = await req(app, 'POST', `/api/v1/previews/${secondId}/revoke`, { body: { reason: 'Synthetic revoke' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.status, 'revoked');
  } finally { closeRuntime(ctx); }
});

// --- Auth-configured integration (loopback test IdP, synthetic identities) ---
const CLIENT_ID = '1234567890-w817test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w817-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43187/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-8171', email: 'w817-owner@example.invalid', email_verified: true,
  name: 'W817 Owner', picture: 'https://example.invalid/w817-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-8172', email: 'w817-second@example.invalid', email_verified: true,
  name: 'W817 Second', picture: 'https://example.invalid/w817-second.png',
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

async function withAuthRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-w817-previews-auth-'));
    const runtime = createApp({
      dbPath: join(dir, 'preview-auth.db'), dataDir: dir,
      autoStartScheduler: false, authTestIdp: provider,
    });
    try { await run(runtime); } finally {
      try { runtime.db.close(); } catch { /* already closed */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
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
  const startRes = await request(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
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
      verifiedAt: new Date().toISOString(), method: 'w817-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w817-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w817-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w817_second';
  const userId = 'u_w817_second_owner';
  const workspaceId = 'w_w817_second';
  const projectId = 'p_w817_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W817 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w817-second@example.invalid', 'W817 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W817 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W817 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('APPJS-EXTRACTION-3 HTTP: auth-configured createApp keeps signed-out 401 and non-owner 403 owner gate on extracted preview routes', async () => {
  const provider = await startIdp();
  try {
    await withAuthRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const second = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });

      // Signed-out callers are refused by the central session gate (401).
      for (const [method, path, body] of [
        ['GET', '/api/v1/previews', undefined],
        ['POST', '/api/v1/previews', {}],
        ['POST', '/api/v1/previews/ps_missing_w817/navigate', {}],
      ]) {
        const res = await request(runtime.app, method, path, { body });
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
      }

      const owner = await signIn(runtime.app);
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const ownerMe = await (await request(runtime.app, 'GET', '/api/v1/auth/me', { cookie: owner.cookie })).json();
      const otherMe = await (await request(runtime.app, 'GET', '/api/v1/auth/me', { cookie: other.cookie })).json();
      assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);

      let r = await req(runtime.app, 'POST', '/api/v1/projects', {
        cookie: owner.cookie,
        body: { name: 'W817 Auth Preview Project', workspaceId: runtime.bootstrap.workspaceId },
      });
      assert.equal(r.status, 201, r.text);
      const projectId = r.body.project.id;
      const createBody = {
        projectId, title: 'W817 auth preview', previewKind: 'browser', environment: 'synthetic',
        authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate', 'read'],
        dataClassification: 'project_confidential', agentName: 'agent-a',
      };
      r = await req(runtime.app, 'POST', '/api/v1/previews', { cookie: owner.cookie, body: createBody });
      assert.equal(r.status, 201, r.text);
      const sid = r.body.id;

      // A signed-in non-owner is refused by the explicit owner gate (403),
      // including wildcard subpaths, without mutating the owner's preview.
      for (const [method, path, body] of [
        ['GET', '/api/v1/previews', undefined],
        ['POST', '/api/v1/previews', { ...createBody, title: 'hijacked preview' }],
        ['GET', `/api/v1/previews/${sid}`, undefined],
        ['POST', `/api/v1/previews/${sid}/takeover`, {}],
        ['POST', `/api/v1/previews/${sid}/navigate`, { url: 'https://synthetic.example.invalid/', actor: 'owner' }],
        ['POST', '/api/v1/previews/ps_missing_w817/navigate', { url: 'https://synthetic.example.invalid/' }],
      ]) {
        const res = await request(runtime.app, method, path, { cookie: other.cookie, body });
        assert.equal(res.status, 403, `${method} ${path}`);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const denied = await res.json();
        assert.equal(denied.code, 'authz/previews-owner-only', `${method} ${path} code ${denied.code}`);
      }
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_sessions').get().n, 1);
      const untouched = runtime.db.prepare('SELECT status, control_owner, current_operation FROM preview_sessions WHERE id = ?').get(sid);
      assert.deepEqual({ ...untouched }, { status: 'active', control_owner: 'agent', current_operation: null });

      // The signed-in instance owner still works through the extracted routes.
      r = await req(runtime.app, 'GET', '/api/v1/previews', { cookie: owner.cookie });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.body.sessions.map((s) => s.id), [sid]);
      r = await req(runtime.app, 'GET', `/api/v1/previews/${sid}`, { cookie: owner.cookie });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.id, sid);
      r = await req(runtime.app, 'POST', `/api/v1/previews/${sid}/pause`, { cookie: owner.cookie, body: {} });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.status, 'paused');
    });
  } finally { await provider.close(); }
});
