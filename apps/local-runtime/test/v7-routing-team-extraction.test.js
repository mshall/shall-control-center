// APPJS-EXTRACTION-1 — static contract + real HTTP wiring checks for the
// v7 routing/team route module extracted from app.js at c1ad4c95.
//
// The 55 route registrations (17 B2 routing, 38 B3 Auto Team), the
// v7RtError/v7RtGet/v7RtPost helpers and their order moved verbatim to
// v7RoutingTeamRoutes.js. app.js keeps one composition call at the original
// sequence point; the Auto Team explain route stays immediately after it.
//
// Synthetic temp SQLite/dataDir only. No real data, credential, provider,
// network, spend or scheduler start is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerV7RoutingTeamRoutes } from '../src/v7RoutingTeamRoutes.js';
import { createApp } from '../src/app.js';
import { V7_ROUTING_STATE_SCHEMA, V7_TEAM_STATE_SCHEMA } from '../src/v7RoutingTeamRuntime.js';

const APP = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const ROUTES = readFileSync(new URL('../src/v7RoutingTeamRoutes.js', import.meta.url), 'utf8');
const count = (text, needle) => text.split(needle).length - 1;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const lineCount = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;
const APP_LINES_BEFORE = 16498;
const APP_LINES_AFTER = 14733;
const MODULE_LINES = 105;
const callLine = '  registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody });';
const autoTeamLine = "  registerAutoTeamExplainRoute(app); // B3-SLICE GET-only read-only plan/eligibility explanation; owner gate, no state";

// Baseline order-sensitive manifest of the moved block (c1ad4c95; evidence
// routeTableOrderDigest 29fcccf9…). 17 v7/routing + 38 v7/team registrations.
const ORIGINAL_55_ROUTES = [
  ['get', '/api/v1/v7/routing/status'],
  ['get', '/api/v1/v7/routing/state'],
  ['get', '/api/v1/v7/routing/inventory'],
  ['post', '/api/v1/v7/routing/inventory'],
  ['get', '/api/v1/v7/routing/inventory/:id'],
  ['put', '/api/v1/v7/routing/inventory/:id'],
  ['post', '/api/v1/v7/routing/inventory/:id/state'],
  ['get', '/api/v1/v7/routing/runtime'],
  ['put', '/api/v1/v7/routing/runtime'],
  ['post', '/api/v1/v7/routing/outcomes'],
  ['get', '/api/v1/v7/routing/policy'],
  ['put', '/api/v1/v7/routing/policy'],
  ['post', '/api/v1/v7/routing/decide'],
  ['get', '/api/v1/v7/routing/explain'],
  ['get', '/api/v1/v7/routing/updates/plan'],
  ['post', '/api/v1/v7/routing/checkpoints/validate'],
  ['post', '/api/v1/v7/routing/handoff/plan'],
  ['get', '/api/v1/v7/team/status'],
  ['get', '/api/v1/v7/team/workspaces'],
  ['post', '/api/v1/v7/team/workspaces'],
  ['get', '/api/v1/v7/team/workspaces/:workspaceId'],
  ['patch', '/api/v1/v7/team/workspaces/:workspaceId'],
  ['delete', '/api/v1/v7/team/workspaces/:workspaceId'],
  ['post', '/api/v1/v7/team/workspaces/:workspaceId/delete'],
  ['get', '/api/v1/v7/team/agents'],
  ['put', '/api/v1/v7/team/agents'],
  ['get', '/api/v1/v7/team/plans'],
  ['post', '/api/v1/v7/team/plans'],
  ['get', '/api/v1/v7/team/plans/:planId'],
  ['patch', '/api/v1/v7/team/plans/:planId'],
  ['post', '/api/v1/v7/team/plans/:planId/edit'],
  ['patch', '/api/v1/v7/team/plans/:planId/tasks/:taskId'],
  ['post', '/api/v1/v7/team/plans/:planId/assign'],
  ['post', '/api/v1/v7/team/plans/:planId/activate'],
  ['get', '/api/v1/v7/team/plans/:planId/schedule'],
  ['post', '/api/v1/v7/team/plans/:planId/schedule'],
  ['get', '/api/v1/v7/team/plans/:planId/validate'],
  ['post', '/api/v1/v7/team/plans/:planId/validate'],
  ['get', '/api/v1/v7/team/plans/:planId/ownership'],
  ['post', '/api/v1/v7/team/plans/:planId/ownership/grant'],
  ['post', '/api/v1/v7/team/plans/:planId/ownership/transfer'],
  ['post', '/api/v1/v7/team/plans/:planId/ownership/revoke'],
  ['post', '/api/v1/v7/team/plans/:planId/ownership/check'],
  ['post', '/api/v1/v7/team/plans/:planId/handoffs'],
  ['get', '/api/v1/v7/team/plans/:planId/handoffs'],
  ['post', '/api/v1/v7/team/handoffs/:handoffId/validate'],
  ['get', '/api/v1/v7/team/handoffs/:handoffId/validate'],
  ['get', '/api/v1/v7/team/reviews'],
  ['get', '/api/v1/v7/team/reviews/:reviewId'],
  ['post', '/api/v1/v7/team/plans/:planId/reviews'],
  ['get', '/api/v1/v7/team/plans/:planId/reviews'],
  ['post', '/api/v1/v7/team/reviews/:reviewId/findings'],
  ['post', '/api/v1/v7/team/reviews/:reviewId/findings/:findingId/resolve'],
  ['post', '/api/v1/v7/team/reviews/:reviewId/resubmit'],
  ['post', '/api/v1/v7/team/reviews/:reviewId/decision'],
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
  registerV7RoutingTeamRoutes(app, {
    v7RoutingTeam: {},
    v7JsonBody: async () => ({ ok: true, body: {} }),
    v7BadBody: () => null,
  });
  return recorded;
}

function directStaticRoutes(source) {
  // Same lexical shape the audit script counts: app.<method>('<literal>').
  // The single-quoted and template-literal forms cover all 793 remaining
  // static registrations after extraction.
  const re = /app\.(get|post|put|patch|delete)\(\s*(['"`])((?:\\.|(?!\2)[\s\S])*?)\2/g;
  const out = [];
  let match;
  while ((match = re.exec(source)) !== null) {
    out.push({ method: match[1], path: match[3], index: match.index });
  }
  return out;
}

test('APPJS-EXTRACTION-1 static: registrar owns exactly the 55 original v7 routing/team routes in order', () => {
  const recorded = recordRegistrations();
  assert.equal(recorded.length, 55);
  assert.deepEqual(recorded.map(([method, path]) => [method, path]), ORIGINAL_55_ROUTES);
  assert.ok(recorded.every(([, path, handler]) => typeof path === 'string' && typeof handler === 'function'));
  const byMethod = {};
  for (const [method] of recorded) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 22, post: 25, put: 4, patch: 3, delete: 1 });
  const routing = recorded.filter(([, path]) => path.startsWith('/api/v1/v7/routing/')).length;
  const team = recorded.filter(([, path]) => path.startsWith('/api/v1/v7/team/')).length;
  assert.equal(routing, 17);
  assert.equal(team, 38);

  // The module is transport-only and imports only the error-status helper.
  const imports = [...ROUTES.matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)];
  assert.equal(imports.length, 1);
  assert.equal(imports[0][2], './v7RoutingTeamRuntime.js');
  assert.ok(ROUTES.includes('export function registerV7RoutingTeamRoutes(app, { v7RoutingTeam, v7JsonBody, v7BadBody }) {'));
  for (const forbidden of [
    /from\s+['"][^'"]*app\.js['"]/, /from\s+['"]hono['"]/, /\bnew\s+Hono\b/, /\bimport\s*\(/,
    /\brequire\s*\(/, /\bprocess\.env\b/, /\bDate\.now\b/, /\bMath\.random\b/, /\bfetch\s*\(/,
    /\bdb\.prepare\b/, /writeFileSync/, /node:fs|node:net|node:http|node:child_process/,
  ]) assert.equal(forbidden.test(ROUTES), false, `extracted module must stay transport-only: ${forbidden}`);
  assert.equal(count(ROUTES, 'registerAutoTeamExplainRoute'), 0, 'Auto Team explain stays composed by app.js');

  // Helpers and handler bodies live in the module only (no dual path).
  for (const helper of ['v7RtError', 'v7RtGet', 'v7RtPost']) {
    assert.equal(count(ROUTES, `const ${helper} =`), 1, `${helper} is defined once in the module`);
    assert.equal(APP.includes(helper), false, `app.js no longer owns ${helper}`);
  }
  assert.equal(count(ROUTES, 'v7RoutingTeamErrorStatus('), 1);
  assert.equal(ROUTES.includes('v7RoutingTeamErrorStatus('), true);
  assert.equal(APP.includes('v7RoutingTeamErrorStatus'), false);
  assert.equal((ROUTES.match(/^  app\.(get|post|put|patch|delete)\(/gm) ?? []).length, 55);
  assert.equal(count(ROUTES, "app.get('/api/v1/v7/routing/explain', (c) => v7RtGet(c, () => v7RoutingTeam.explainRoute(c.req.url)));"), 1);
  assert.equal(count(ROUTES, "app.get('/api/v1/v7/routing/updates/plan', (c) => v7RtGet(c, () => v7RoutingTeam.explainUpdatePlan(c.req.url)));"), 1);
});

test('APPJS-EXTRACTION-1 static: app.js calls the registrar at the original sequence point, then Auto Team explain', () => {
  assert.equal(count(APP, "import { registerV7RoutingTeamRoutes } from './v7RoutingTeamRoutes.js';"), 1);
  assert.equal(count(APP, 'registerV7RoutingTeamRoutes'), 2, 'one import binding and one composition call');
  assert.equal(count(APP, 'registerAutoTeamExplainRoute'), 2, 'one import binding and one registration call');
  assert.equal(count(APP, callLine), 1);
  assert.equal(count(APP, autoTeamLine), 1);
  const sequence = `${callLine}\n${autoTeamLine}`;
  const callAt = APP.indexOf(sequence);
  assert.ok(callAt > 0, 'the registrar call must be immediately followed by registerAutoTeamExplainRoute(app)');
  assert.equal(count(APP, '/api/v1/v7/routing'), 0, 'no routing route literal remains in app.js');
  assert.equal(count(APP, '/api/v1/v7/team'), 0, 'no team route literal remains in app.js');
  assert.equal(count(APP, 'v7RoutingTeam.'), 0, 'no routing/team handler body remains in app.js');

  // Neighbouring registrations are unchanged: travel-readiness (before) and
  // lifecycle/status (after, registered by the next block in app.js).
  const routeMatches = [...APP.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*(['"`])/g)];
  const previous = routeMatches.filter((m) => m.index < callAt).at(-1);
  const next = routeMatches.find((m) => m.index > callAt + sequence.length);
  assert.ok(APP.slice(previous.index, previous.index + 120).startsWith("app.get('/api/v1/remote-mobile/travel-readiness'"));
  assert.ok(APP.slice(next.index, next.index + 120).startsWith("app.get('/api/v1/v7/lifecycle/status'"));

  // Exact extraction stats (w678 owns the follow-up pin refresh).
  assert.equal(lineCount(APP), APP_LINES_AFTER);
  assert.equal(lineCount(ROUTES), MODULE_LINES);
  assert.equal(APP_LINES_BEFORE - lineCount(APP), 1765);
  assert.ok(lineCount(ROUTES) < 200, 'the new module stays a small, cohesive route module');
});

test('APPJS-EXTRACTION-1 static: effective route table after expansion equals the 749-route baseline digests', () => {
  const recorded = recordRegistrations().map(([method, path]) => [method, path]);
  const direct = directStaticRoutes(APP);
  assert.equal(direct.length, 694, 'app.js direct static-path registrations after extraction');
  const at = APP.indexOf(callLine);
  assert.ok(at > 0);
  const before = direct.filter((route) => route.index < at).map(({ method, path }) => [method, path]);
  const after = direct.filter((route) => route.index > at).map(({ method, path }) => [method, path]);
  const effective = [...before, ...recorded, ...after];
  assert.equal(effective.length, 749);
  assert.equal(sha256(effective.map(([method, path]) => `${method} ${path}`).join('\n')), '15748f1a099dbb60c977fcc51cd4d24c074c1c057f4ef882801e3750a22029e9');
  assert.equal(sha256([...new Set(effective.map(([method, path]) => `${method} ${path}`))].sort().join('\n')), '1ef56f4be57f1cf48d512cd7ab55f6ee86900d62f5b71d2a6449bd289a4434f4');
  const byMethod = {};
  for (const [method] of effective) byMethod[method] = (byMethod[method] ?? 0) + 1;
  assert.deepEqual(byMethod, { get: 335, post: 374, patch: 24, delete: 11, put: 5 });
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-w801-extract-'));
  const runtime = createApp({
    dbPath: join(dir, 'extract.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => Date.parse('2026-12-25T10:00:00.000Z'), v7HostResourceFacts: () => ({}),
    ...extra,
  });
  return { runtime, dir };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

function explainRequirements() {
  return {
    workspaceId: 'ws-w801-extraction',
    goal: 'Verify the extracted Auto Team explain route',
    template: 'manual',
    roles: ['planner', 'implementer', 'researcher', 'qa', 'reviewer'],
    envelope: {
      maxParallel: 1, maxEstimatedCost: 5,
      allowedTools: ['read', 'search', 'edit', 'write', 'test'],
      maxDelegationDepth: 1, maxRepairCycles: 1,
    },
    tasks: [{
      id: 't1', title: 'Task t1', role: 'implementer', deliverable: 'Deliverable for t1',
      allowedFiles: ['src/t1.js'], writeFiles: ['src/t1.js'], allowedTools: ['read', 'edit', 'test'],
      estimatedCost: 1, deadline: '2026-12-31', test: 'test/t1.test.js',
      stopCondition: 'named test passes',
    }],
    agents: [{ id: 'agent-a', provider: 'synthetic', capabilities: ['implementation', 'testing', 'research'] }],
  };
}

test('APPJS-EXTRACTION-1 HTTP: real createApp serves extracted routing/team routes and Auto Team explain', async () => {
  const ctx = makeRuntime();
  try {
    const { app, db } = ctx.runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

    let r = await request(app, 'GET', '/api/v1/v7/routing/status');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.res.headers.get('cache-control'), 'no-store');
    assert.equal(r.body.ok, true);
    assert.equal(r.body.schema, V7_ROUTING_STATE_SCHEMA);
    assert.equal(r.body.stateKey, 'v7.routing.state.v1');
    assert.equal(r.body.revision, 1);
    assert.equal(r.body.inventoryCount, 0);

    r = await request(app, 'GET', '/api/v1/v7/team/status');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.res.headers.get('cache-control'), 'no-store');
    assert.equal(r.body.ok, true);
    assert.equal(r.body.schema, V7_TEAM_STATE_SCHEMA);
    assert.equal(r.body.stateKey, 'v7.team.state.v1');
    assert.equal(r.body.counts.plans, 0);

    // v7RtPost: valid JSON body reaches the runtime; invalid JSON shape maps
    // through v7BadBody to the exact original 400.
    r = await request(app, 'POST', '/api/v1/v7/routing/decide', {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.schema, 'shall.providerRouting.decision.v1');
    assert.equal(r.body.outcome, 'blocked');
    r = await request(app, 'POST', '/api/v1/v7/routing/inventory', []);
    assert.equal(r.status, 400, r.text);
    assert.deepEqual(r.body, { error: 'a JSON object body is required', code: 'v7/invalid-body' });

    // v7RtError: write success, stale-revision 409 and missing-plan 404 keep
    // their original status/body shapes.
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', { expectedRevision: 1, policy: {} });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.revision, 2);
    r = await request(app, 'PUT', '/api/v1/v7/routing/policy', { expectedRevision: 1, policy: {} });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, 'v7/revision-conflict');
    r = await request(app, 'GET', '/api/v1/v7/team/plans/nope');
    assert.equal(r.status, 404, r.text);
    assert.equal(r.body.code, 'v7/team-plan-not-found');

    // Auto Team explain is still registered after all 55 routes.
    r = await request(app, 'GET', '/api/v1/v7/team/explain');
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'auto_team_explain/missing_requirements');
    assert.equal(r.res.headers.get('cache-control'), 'no-store');
    const query = new URLSearchParams({ requirements: JSON.stringify(explainRequirements()) }).toString();
    r = await request(app, 'GET', `/api/v1/v7/team/explain?${query}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.schema, 'shall.autoTeam.planExplanation.v1');
    assert.equal(r.body.readOnly, true);

    // The read/explain calls did not mutate state: revision stays where the
    // one explicit PUT left it.
    r = await request(app, 'GET', '/api/v1/v7/routing/policy');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.revision, 2);
  } finally { closeRuntime(ctx); }
});

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'NODE_ENV',
  'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_TEST_ONLY_IDP',
];

test('APPJS-EXTRACTION-1 HTTP: auth-configured app still gates extracted routes (signed-out 401)', async () => {
  const saved = Object.fromEntries(AUTH_ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    process.env.SHALL_GOOGLE_CLIENT_ID = '1234567890-w801test.apps.googleusercontent.com';
    process.env.SHALL_GOOGLE_CLIENT_SECRET = 'w801-test-only-client-secret';
    process.env.SHALL_GOOGLE_REDIRECT_URI = 'http://127.0.0.1:43180/api/v1/auth/google/callback';
    const ctx = makeRuntime();
    try {
      for (const [method, path, body] of [
        ['GET', '/api/v1/v7/routing/status'],
        ['GET', '/api/v1/v7/team/status'],
        ['GET', '/api/v1/v7/team/explain'],
        ['POST', '/api/v1/v7/routing/decide', {}],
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
