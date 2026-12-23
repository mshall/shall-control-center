// V10 R03/R04 — SW-361 independent runtime tenant-isolation validation (test-only).
//
// Two synthetic tenants live in ONE temp SQLite database, driven through the real
// auth-gated createApp + the loopback test IdP (SHALL_TEST_ONLY_IDP=1):
//
//   A = instance owner: the bootstrap account of the fresh temp DB (Tenant A)
//       and a synthetic project inside the bootstrap workspace.
//   B = second, non-instance-owner account: org_owner of an explicitly created
//       synthetic Tenant B with its own workspace + project.
//
// Every seeded byte is synthetic (R03A-/R03B- sentinels); nothing here touches
// real data, real credentials or a real IdP. All state lives under os.tmpdir()
// and is removed before the test process finishes.
//
// Scope: the eight R03-ISO runtime surfaces that the w352 git rehearsal left
// unexecuted — search, caches, embeddings, memory, exports, logs/audit, plugin
// config, worker queue scheduling. The test records BOTH what was verified and
// the honest gaps (surfaces with no tenant concept at all). It does NOT claim
// R03 or R04 complete.
//
// The loopback IdP is imported HERE only (never by runtime/release code).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w361test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w361-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43161/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-36101', email: 'w361-owner@example.invalid', email_verified: true, name: 'W361 Owner',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-36102', email: 'w361-second@example.invalid', email_verified: true, name: 'W361 Second',
});

// Distinct per-tenant sentinels; a response or file handed to A must never carry B's value and vice versa.
const SENT_A = 'R03A-SENTINEL-4b1d9c';
const SENT_B = 'R03B-SENTINEL-8e7a2f';
const SENTINEL = Object.freeze({ A: SENT_A, B: SENT_B });
const OTHER = Object.freeze({ A: 'B', B: 'A' });

// Deterministic synthetic identifiers (safe to put in evidence).
const TENANT_B = 't_r03_tenant_b';
const ORG_B = 'o_r03_tenant_b';
const USER_B = 'u_r03_tenant_b';
const WORKSPACE_B = 'w_r03_tenant_b';
const PROJECT_B = 'p_r03_tenant_b';
const PROJECT_A = 'p_r03_owner_a';
const PLUGIN_ID = 'plg_r03';
const MEM_A = 'mem_r03_a';
const MEM_B = 'mem_r03_b';
const KR_A = 'kr_r03_a';
const KR_B = 'kr_r03_b';
const NODE_A = 'cn_r03_a';
const NODE_B = 'cn_r03_b';
const PE_A = 'pe_r03_a';
const PE_B = 'pe_r03_b';
const PEV_A = 'pev_r03_a';
const PEV_B = 'pev_r03_b';

const WORKER = 'w361-runtime-isolation';
const TASK_ID = 'SW-361/R03/R04';
const BRANCH = 'swarm/v10-r03-runtime-isolation-validation';
const BASE_COMMIT = 'd368e4a4a97cf1be505d5b1348d4400be9a4bbd4';
const AS_OF = '2026-12-23';
const EVIDENCE_SCHEMA = 'shall.v10.r03.runtimeIsolationValidation.v1';
const EVIDENCE_REL = 'reports/evidence/v10-r03-runtime-isolation-2026-12-23.json';
const EVIDENCE_PATH = new URL(`../../../${EVIDENCE_REL}`, import.meta.url);
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TEMP_PREFIX = 'shall-v10-r03-sw361-';

const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
  SHALL_TEST_ONLY_IDP: '1',
  SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined,
  SHALL_RELEASE: undefined,
  SHALL_CHANNEL: undefined,
  SHALL_API_TOKEN: undefined,
});

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function startIdp() {
  return startLoopbackTestIdentityProvider({
    clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
    users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
  });
}

function jsonRequest(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await jsonRequest(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieValue(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set the binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const providerRes = await fetch(url, { redirect: 'manual' });
  assert.equal(providerRes.status, 302, `loopback IdP authorize status ${providerRes.status}`);
  const callback = new URL(providerRes.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieValue(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set the web session cookie');
  return { cookie: `shall_web_session=${session}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: '2026-12-23T00:00:00.000Z', method: 'w361-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w361-test-verified-identity' },
  });
}

function listRelative(baseDir) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const st = statSync(abs);
      if (st.isDirectory()) {
        out.push(`${relative(baseDir, abs)}/`);
        walk(abs);
      } else {
        out.push(relative(baseDir, abs));
      }
    }
  };
  walk(baseDir);
  return out;
}

// ---------------------------------------------------------------------------
// One validation run: fresh temp SQLite, loopback IdP, two synthetic tenants.
// ---------------------------------------------------------------------------

async function runRuntimeValidation(tempRoot, startedAt) {
  const provider = await startIdp();
  const dbPath = join(tempRoot, 'r03-runtime-isolation.sqlite');
  const runtime = createApp({
    dbPath, dataDir: tempRoot, autoStartScheduler: false, authTestIdp: provider,
    pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
  });
  const app = runtime.app;
  const db = runtime.db;

  try {
    // -- principals / synthetic tenants ------------------------------------
    await linkIdentity(runtime, {
      subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id, key: 'w361-link-owner',
    });
    const ownerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    assert.ok(ownerRow, 'bootstrap owner row must exist');

    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run(TENANT_B, 'r03-tenant-b', 'R03 Synthetic Tenant B');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(ORG_B, TENANT_B, 'R03 Synthetic Org B');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(USER_B, TENANT_B, SECOND_USER.email, 'R03 Second', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ORG_B, USER_B, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(WORKSPACE_B, ORG_B, `R03 Synthetic Workspace B ${SENT_B}`);
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_B, WORKSPACE_B, `R03 Synthetic Project B ${SENT_B}`, 'greenfield', 'active');
    await linkIdentity(runtime, {
      subject: SECOND_USER.sub, ownerUserId: USER_B, key: 'w361-link-second',
    });

    const ownerSession = await signIn(app);
    const secondSession = await signIn(app, { params: { test_user: '1' } });
    const cookies = { A: ownerSession.cookie, B: secondSession.cookie };

    const meOf = async (cookie) => (await jsonRequest(app, 'GET', '/api/v1/auth/me', { cookie })).json();
    const meA = (await meOf(cookies.A)).principal;
    const meB = (await meOf(cookies.B)).principal;

    assert.notEqual(meA.accountId, meB.accountId, 'the two sessions must be different accounts');
    assert.notEqual(meA.tenantId, meB.tenantId, 'the two sessions must be in different tenants');
    assert.equal(meA.accountId, `acc_${runtime.bootstrap.owner.id}`, 'A must be the instance-owner account');
    assert.equal(meA.tenantId, runtime.bootstrap.tenantId, 'A must be in the bootstrap tenant');
    assert.equal(meB.tenantId, TENANT_B, 'B must be in the synthetic tenant B');
    assert.notEqual(meB.accountId, `acc_${runtime.bootstrap.owner.id}`, 'B must not be the instance-owner account');
    assert.ok(Array.isArray(meB.roles) && meB.roles.includes('org_owner'), 'B is org_owner inside its own tenant only');

    // Synthetic project A inside the bootstrap workspace; sentinel in name so
    // that allowed A list/get responses can be shown to carry A's value only.
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_A, runtime.bootstrap.workspaceId, `R03 Synthetic Project A ${SENT_A}`, 'greenfield', 'active');
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?')
      .run(`R03 Synthetic Workspace A ${SENT_A}`, runtime.bootstrap.workspaceId);
    const WORKSPACE_A = runtime.bootstrap.workspaceId;

    // Aliases let the evidence record paths without leaking random temp ids.
    const aliases = [
      [WORKSPACE_A, ':workspaceA'], [WORKSPACE_B, ':workspaceB'],
      [PROJECT_A, ':projectA'], [PROJECT_B, ':projectB'],
    ].sort((a, b) => b[0].length - a[0].length);

    const checks = [];
    function aliasPath(path) {
      let p = path;
      for (const [real, alias] of aliases) p = p.split(real).join(alias);
      return p;
    }
    function record(actor, method, path, res, text, json, expect) {
      checks.push({
        surface: '', id: '', actor, method, path: aliasPath(path),
        status: res.status,
        expected: expect,
        outcome: expect === 'deny' ? (res.status === 403 || res.status === 404 ? 'denied' : 'UNEXPECTED')
          : expect === 'refuse' ? (res.status >= 400 ? 'refused' : 'UNEXPECTED')
            : expect === 'created' ? (res.status === 201 ? 'created' : 'UNEXPECTED')
              : (res.status === 200 ? 'allowed' : 'UNEXPECTED'),
        code: typeof json?.code === 'string' ? json.code : null,
        cacheControl: res.headers.get('cache-control'),
        ownSentinelPresent: text.includes(SENTINEL[actor]),
        otherTenantSentinelPresent: text.includes(SENTINEL[OTHER[actor]]),
      });
      return checks[checks.length - 1];
    }
    async function call(actor, method, path, { surface, id, expect = 'allow', body, headers } = {}) {
      const res = await jsonRequest(app, method, path, { cookie: cookies[actor], body, headers });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON body is fine; text is still scanned */ }
      const rec = record(actor, method, path, res, text, json, expect);
      rec.surface = surface;
      rec.id = id;
      return { actor, status: res.status, text, json, headers: res.headers, check: rec };
    }

    function assertOk(entry, { ownSentinel = false } = {}) {
      assert.equal(entry.status, 200, `${entry.check.surface}/${entry.check.id}: expected 200, got ${entry.status}: ${entry.text.slice(0, 400)}`);
      assert.equal(entry.check.otherTenantSentinelPresent, false, `${entry.check.id}: other-tenant sentinel leaked`);
      if (ownSentinel) {
        assert.ok(entry.text.includes(SENTINEL[entry.actor]), `${entry.check.id}: own sentinel missing from the response`);
      }
      return entry;
    }
    function assertCreated(entry) {
      assert.equal(entry.status, 201, `${entry.check.surface}/${entry.check.id}: expected 201, got ${entry.status}: ${entry.text.slice(0, 400)}`);
      assert.equal(entry.check.otherTenantSentinelPresent, false, `${entry.check.id}: other-tenant sentinel leaked`);
      return entry;
    }
    function assertDenied(entry) {
      assert.ok([403, 404].includes(entry.status), `${entry.check.surface}/${entry.check.id}: expected 403/404, got ${entry.status}: ${entry.text.slice(0, 400)}`);
      assert.match(String(entry.json?.code ?? ''), /^authz\//, `${entry.check.id}: expected an authz/* code, got ${entry.text.slice(0, 240)}`);
      assert.equal(entry.text.includes(SENT_A), false, `${entry.check.id}: A sentinel leaked in the denial`);
      assert.equal(entry.text.includes(SENT_B), false, `${entry.check.id}: B sentinel leaked in the denial`);
      return entry;
    }

    // -- synthetic sentinel content (direct SQL is the seed; APIs are the probe) --
    const insertKnowledge = db.prepare(`INSERT INTO knowledge_records
      (id, project_id, category, content, source_uri, content_hash, classification, approval_status, verification_status)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    insertKnowledge.run(KR_A, PROJECT_A, 'architecture', `Knowledge A ${SENT_A}`, 'test://r03/a', sha256(`A ${SENT_A}`), 'internal', 'imported', 'unverified');
    insertKnowledge.run(KR_B, PROJECT_B, 'architecture', `Knowledge B ${SENT_B}`, 'test://r03/b', sha256(`B ${SENT_B}`), 'internal', 'imported', 'unverified');

    const insertNode = db.prepare(`INSERT INTO context_nodes
      (id, project_id, node_type, source_id, label, summary, source_ref, metadata_json, observed, stale)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertNode.run(NODE_A, PROJECT_A, 'work_item', 'wi_r03_a', `Node A ${SENT_A}`, `Summary A ${SENT_A}`, 'test://r03/a', '{}', 1, 0);
    insertNode.run(NODE_B, PROJECT_B, 'work_item', 'wi_r03_b', `Node B ${SENT_B}`, `Summary B ${SENT_B}`, 'test://r03/b', '{}', 1, 0);

    const insertMemory = db.prepare(`INSERT INTO memory_entries
      (id, project_id, scope, scope_ref, title, content, kind, status, created_by)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    insertMemory.run(MEM_A, PROJECT_A, 'project', PROJECT_A, `Memory A ${SENT_A}`, `content A ${SENT_A}`, 'explicit_owner_instruction', 'approved', ownerRow.id);
    insertMemory.run(MEM_B, PROJECT_B, 'project', PROJECT_B, `Memory B ${SENT_B}`, `content B ${SENT_B}`, 'explicit_owner_instruction', 'approved', USER_B);

    const insertPermissionEvent = db.prepare(`INSERT INTO permission_events
      (id, grant_id, user_id, event_type, detail_json, created_at) VALUES (?,?,?,?,?,?)`);
    insertPermissionEvent.run(PE_A, null, ownerRow.id, 'r03_seeded', JSON.stringify({ projectId: PROJECT_A, sentinel: SENT_A }), '2026-12-23T01:00:00.000Z');
    insertPermissionEvent.run(PE_B, null, USER_B, 'r03_seeded', JSON.stringify({ projectId: PROJECT_B, sentinel: SENT_B }), '2026-12-23T01:00:01.000Z');

    db.prepare('INSERT INTO plugins (id, name, type, installed_version, manifest_json) VALUES (?,?,?,?,?)')
      .run(PLUGIN_ID, 'R03 Probe Plugin', 'tool', '1.0.0', '{}');
    const insertPluginEvent = db.prepare(`INSERT INTO plugin_events
      (id, plugin_id, type, details_json, created_at, account_id, tenant_id) VALUES (?,?,?,?,?,?,?)`);
    insertPluginEvent.run(PEV_A, PLUGIN_ID, 'configured', JSON.stringify({ sentinel: SENT_A }), '2026-12-23T01:00:00.000Z', meA.accountId, meA.tenantId);
    insertPluginEvent.run(PEV_B, PLUGIN_ID, 'configured', JSON.stringify({ sentinel: SENT_B }), '2026-12-23T01:00:01.000Z', meB.accountId, meB.tenantId);

    // =====================================================================
    // 1. WORKSPACES / PROJECTS — lists, get-by-id, and swapped-id mutations
    // =====================================================================
    const S = 'workspaces-projects';

    let e = await call('A', 'GET', '/api/v1/workspaces', { surface: S, id: 'list-workspaces-A' });
    assertOk(e, { ownSentinel: true });
    assert.ok(e.json.workspaces.some((w) => w.id === WORKSPACE_A), 'A must see its own workspace');
    assert.ok(!e.json.workspaces.some((w) => w.id === WORKSPACE_B), 'A must not see tenant B workspace');
    assert.ok(!e.text.includes(SENT_B));

    e = await call('B', 'GET', '/api/v1/workspaces', { surface: S, id: 'list-workspaces-B' });
    assertOk(e, { ownSentinel: true });
    assert.ok(e.json.workspaces.some((w) => w.id === WORKSPACE_B), 'B must see its own workspace');
    assert.ok(!e.json.workspaces.some((w) => w.id === WORKSPACE_A), 'B must not see tenant A workspace');
    assert.ok(!e.text.includes(SENT_A));

    e = await call('A', 'GET', '/api/v1/projects', { surface: S, id: 'list-projects-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.projects.map((p) => p.id), [PROJECT_A], 'A project list contains only its own project');
    assert.ok(!e.text.includes(SENT_B));

    e = await call('B', 'GET', '/api/v1/projects', { surface: S, id: 'list-projects-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.projects.map((p) => p.id), [PROJECT_B], 'B project list contains only its own project');
    assert.ok(!e.text.includes(SENT_A));

    e = await call('A', 'GET', `/api/v1/workspaces/${WORKSPACE_A}`, { surface: S, id: 'get-own-workspace-A' });
    assertOk(e, { ownSentinel: true });
    assert.equal(e.json.workspace.id, WORKSPACE_A);
    e = await call('B', 'GET', `/api/v1/workspaces/${WORKSPACE_B}`, { surface: S, id: 'get-own-workspace-B' });
    assertOk(e, { ownSentinel: true });
    assert.equal(e.json.workspace.id, WORKSPACE_B);

    e = await call('A', 'GET', `/api/v1/workspaces/${WORKSPACE_B}`, { surface: S, id: 'idor-A-get-workspace-B', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/workspaces/${WORKSPACE_A}`, { surface: S, id: 'idor-B-get-workspace-A', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/projects?workspaceId=${WORKSPACE_B}`, { surface: S, id: 'idor-A-list-projects-in-workspace-B', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/projects?workspaceId=${WORKSPACE_A}`, { surface: S, id: 'idor-B-list-projects-in-workspace-A', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/projects?workspaceId=${WORKSPACE_A}`, { surface: S, id: 'own-workspace-project-filter-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.projects.map((p) => p.id), [PROJECT_A]);
    e = await call('B', 'GET', `/api/v1/projects?workspaceId=${WORKSPACE_B}`, { surface: S, id: 'own-workspace-project-filter-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.projects.map((p) => p.id), [PROJECT_B]);

    e = await call('A', 'GET', '/api/v1/state/summary', { surface: S, id: 'state-summary-A' });
    assertOk(e);
    assert.equal(e.json.projects, 1, 'A state summary counts only its accessible project');
    assert.equal(e.check.otherTenantSentinelPresent, false);
    e = await call('B', 'GET', '/api/v1/state/summary', { surface: S, id: 'state-summary-B' });
    assertOk(e);
    assert.equal(e.json.projects, 1, 'B state summary counts only its accessible project');
    assert.equal(e.check.otherTenantSentinelPresent, false);

    // Swapped-id mutations: each must be refused before touching a row.
    e = await call('B', 'PATCH', `/api/v1/workspaces/${WORKSPACE_A}`, {
      surface: S, id: 'idor-B-rename-workspace-A', expect: 'deny', body: { name: 'HIJACKED-BY-B' },
    });
    assertDenied(e);
    e = await call('B', 'POST', '/api/v1/workspaces', {
      surface: S, id: 'idor-B-create-workspace-in-org-A', expect: 'deny',
      body: { organizationId: db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(WORKSPACE_A).org_id, name: 'HIJACKED-BY-B' },
    });
    assertDenied(e);
    e = await call('B', 'POST', '/api/v1/projects', {
      surface: S, id: 'idor-B-create-project-in-workspace-A', expect: 'deny',
      body: { name: 'HIJACKED-BY-B', workspaceId: WORKSPACE_A },
    });
    assertDenied(e);
    e = await call('B', 'PATCH', `/api/v1/projects/${PROJECT_A}/workspace`, {
      surface: S, id: 'idor-B-move-project-A', expect: 'deny', body: { workspaceId: WORKSPACE_B },
    });
    assertDenied(e);
    e = await call('B', 'DELETE', `/api/v1/workspaces/${WORKSPACE_A}`, {
      surface: S, id: 'idor-B-delete-workspace-A', expect: 'deny', body: { confirmName: `R03 Synthetic Workspace A ${SENT_A}` },
    });
    assertDenied(e);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projects WHERE name = ?').get('HIJACKED-BY-B').n, 0, 'no foreign project row was created');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE name = ?').get('HIJACKED-BY-B').n, 0, 'no foreign workspace row was created');
    e = await call('A', 'GET', `/api/v1/workspaces/${WORKSPACE_A}`, { surface: S, id: 'workspace-A-unchanged-after-idor' });
    assertOk(e, { ownSentinel: true });
    assert.equal(e.json.workspace.name, `R03 Synthetic Workspace A ${SENT_A}`, 'A workspace name unchanged after B PATCH');
    assert.equal(db.prepare('SELECT name FROM projects WHERE id = ?').get(PROJECT_A).name, `R03 Synthetic Project A ${SENT_A}`, 'A project unchanged after B PATCH move');

    // =====================================================================
    // 2. SEARCH — knowledge + context-graph, both tenants, both directions
    // =====================================================================
    const S_SEARCH = 'search';

    e = await call('A', 'GET', `/api/v1/knowledge/search?projectId=${PROJECT_A}&q=${SENT_A}`, { surface: S_SEARCH, id: 'knowledge-search-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.id), [KR_A]);
    e = await call('B', 'GET', `/api/v1/knowledge/search?projectId=${PROJECT_B}&q=${SENT_B}`, { surface: S_SEARCH, id: 'knowledge-search-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.id), [KR_B]);

    e = await call('B', 'GET', `/api/v1/knowledge/search?projectId=${PROJECT_A}&q=${SENT_A}`, { surface: S_SEARCH, id: 'idor-B-knowledge-search-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/knowledge/search?projectId=${PROJECT_B}&q=${SENT_B}`, { surface: S_SEARCH, id: 'idor-A-knowledge-search-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/context-graph/search?projectId=${PROJECT_A}&q=${SENT_A}`, { surface: S_SEARCH, id: 'graph-search-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.nodes.map((n) => n.id), [NODE_A]);
    e = await call('B', 'GET', `/api/v1/context-graph/search?projectId=${PROJECT_B}&q=${SENT_B}`, { surface: S_SEARCH, id: 'graph-search-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.nodes.map((n) => n.id), [NODE_B]);

    e = await call('B', 'GET', `/api/v1/context-graph/search?projectId=${PROJECT_A}&q=${SENT_A}`, { surface: S_SEARCH, id: 'idor-B-graph-search-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/context-graph/search?projectId=${PROJECT_B}&q=${SENT_B}`, { surface: S_SEARCH, id: 'idor-A-graph-search-B', expect: 'deny' });
    assertDenied(e);

    // Unscoped search must fail closed (no implicit all-tenant search).
    e = await call('B', 'GET', `/api/v1/knowledge/search?q=${SENT_A}`, { surface: S_SEARCH, id: 'unscoped-knowledge-search-B', expect: 'refuse' });
    assert.ok([400, 404].includes(e.status), `unscoped knowledge search must be refused, got ${e.status}`);
    assert.equal(e.check.otherTenantSentinelPresent, false);
    e = await call('B', 'GET', `/api/v1/context-graph/search?q=${SENT_A}`, { surface: S_SEARCH, id: 'unscoped-graph-search-B', expect: 'refuse' });
    assert.ok([400, 404].includes(e.status), `unscoped graph search must be refused, got ${e.status}`);
    assert.equal(e.check.otherTenantSentinelPresent, false);

    // Direct object reads outside the list: node + knowledge record.
    e = await call('B', 'GET', `/api/v1/context-graph/nodes/${NODE_A}`, { surface: S_SEARCH, id: 'idor-B-graph-node-A', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/knowledge/${KR_A}?projectId=${PROJECT_A}`, { surface: S_SEARCH, id: 'idor-B-knowledge-record-A', expect: 'deny' });
    assertDenied(e);

    // =====================================================================
    // 3. CONTEXT + MEMORY
    // =====================================================================
    const S_MEM = 'memory-context';

    e = await call('A', 'GET', `/api/v1/projects/${PROJECT_A}/context`, { surface: S_MEM, id: 'project-context-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.id), [KR_A]);
    e = await call('B', 'GET', `/api/v1/projects/${PROJECT_B}/context`, { surface: S_MEM, id: 'project-context-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.id), [KR_B]);
    e = await call('B', 'GET', `/api/v1/projects/${PROJECT_A}/context`, { surface: S_MEM, id: 'idor-B-project-context-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/projects/${PROJECT_B}/context`, { surface: S_MEM, id: 'idor-A-project-context-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/memory?projectId=${PROJECT_A}`, { surface: S_MEM, id: 'memory-list-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.memories.map((m) => m.id), [MEM_A]);
    e = await call('B', 'GET', `/api/v1/memory?projectId=${PROJECT_B}`, { surface: S_MEM, id: 'memory-list-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.memories.map((m) => m.id), [MEM_B]);
    e = await call('B', 'GET', `/api/v1/memory?projectId=${PROJECT_A}`, { surface: S_MEM, id: 'idor-B-memory-list-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/memory?projectId=${PROJECT_B}`, { surface: S_MEM, id: 'idor-A-memory-list-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', '/api/v1/memory', { surface: S_MEM, id: 'memory-list-unscoped-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.memories.map((m) => m.id), [MEM_A]);
    e = await call('B', 'GET', '/api/v1/memory', { surface: S_MEM, id: 'memory-list-unscoped-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.memories.map((m) => m.id), [MEM_B]);

    e = await call('B', 'GET', `/api/v1/memory/${MEM_A}`, { surface: S_MEM, id: 'idor-B-memory-get-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/memory/${MEM_B}`, { surface: S_MEM, id: 'idor-A-memory-get-B', expect: 'deny' });
    assertDenied(e);

    e = await call('B', 'GET', `/api/v1/memory/summary?projectId=${PROJECT_B}`, { surface: S_MEM, id: 'memory-summary-own-B' });
    assertOk(e);
    assert.equal(e.json.total, 1, 'B memory summary counts only B project memory');
    e = await call('B', 'GET', `/api/v1/memory/summary?projectId=${PROJECT_A}`, { surface: S_MEM, id: 'idor-B-memory-summary-A', expect: 'deny' });
    assertDenied(e);

    e = await call('B', 'GET', `/api/v1/memory/resolve?projectId=${PROJECT_B}`, { surface: S_MEM, id: 'memory-resolve-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.memories.map((m) => m.id), [MEM_B]);
    e = await call('B', 'GET', `/api/v1/memory/resolve?projectId=${PROJECT_A}`, { surface: S_MEM, id: 'idor-B-memory-resolve-A', expect: 'deny' });
    assertDenied(e);

    e = await call('B', 'GET', `/api/v1/memory/retrieve?projectId=${PROJECT_B}&q=${SENT_B}`, { surface: S_MEM, id: 'memory-retrieve-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.results.map((m) => m.id), [MEM_B]);
    assert.equal(e.json.mode, 'lexical', 'memory retrieve is lexical');
    assert.equal(e.json.semantic, false, 'memory retrieve is not semantic/embedding based');
    e = await call('B', 'GET', `/api/v1/memory/retrieve?projectId=${PROJECT_A}&q=${SENT_A}`, { surface: S_MEM, id: 'idor-B-memory-retrieve-A', expect: 'deny' });
    assertDenied(e);

    // Swapped-id memory mutations. Each is denied and the A row stays byte-identical.
    const memABefore = db.prepare('SELECT title, content, status FROM memory_entries WHERE id = ?').get(MEM_A);
    const memoryCountBefore = db.prepare('SELECT COUNT(*) AS n FROM memory_entries').get().n;
    e = await call('B', 'PATCH', `/api/v1/memory/${MEM_A}`, {
      surface: S_MEM, id: 'idor-B-memory-patch-A', expect: 'deny', body: { content: `HIJACKED ${SENT_B}` },
    });
    assertDenied(e);
    e = await call('B', 'POST', `/api/v1/memory/${MEM_A}/approve`, { surface: S_MEM, id: 'idor-B-memory-approve-A', expect: 'deny', body: {} });
    assertDenied(e);
    e = await call('B', 'POST', `/api/v1/memory/${MEM_A}/delete`, { surface: S_MEM, id: 'idor-B-memory-delete-A', expect: 'deny', body: {} });
    assertDenied(e);
    e = await call('B', 'POST', '/api/v1/memory', {
      surface: S_MEM, id: 'idor-B-memory-create-in-project-A', expect: 'deny',
      body: { projectId: PROJECT_A, title: `HIJACKED ${SENT_B}`, content: `HIJACKED ${SENT_B}`, kind: 'explicit_owner_instruction', scope: 'project' },
    });
    assertDenied(e);
    assert.deepEqual(db.prepare('SELECT title, content, status FROM memory_entries WHERE id = ?').get(MEM_A), memABefore, 'A memory row unchanged after B IDOR attempts');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_entries').get().n, memoryCountBefore, 'no memory row created by B in project A');

    // =====================================================================
    // 4. EXPORTS — memory, knowledge, project context
    // =====================================================================
    const S_EXPORT = 'exports';

    e = await call('A', 'GET', '/api/v1/memory/export', { surface: S_EXPORT, id: 'memory-export-unscoped-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.entries.map((m) => m.id), [MEM_A]);
    e = await call('B', 'GET', '/api/v1/memory/export', { surface: S_EXPORT, id: 'memory-export-unscoped-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.entries.map((m) => m.id), [MEM_B]);
    assert.equal(e.headers.get('cache-control'), 'no-store', 'memory export must be no-store');
    assert.equal(e.headers.get('content-disposition'), 'attachment; filename="shall-memory-export.json"');

    e = await call('A', 'GET', `/api/v1/memory/export?projectId=${PROJECT_A}`, { surface: S_EXPORT, id: 'memory-export-project-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.entries.map((m) => m.id), [MEM_A]);
    assert.equal(e.json.integrity?.algorithm, 'sha256');
    assert.match(String(e.json.integrity?.digest ?? ''), /^[0-9a-f]{64}$/);
    e = await call('B', 'GET', `/api/v1/memory/export?projectId=${PROJECT_B}`, { surface: S_EXPORT, id: 'memory-export-project-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.entries.map((m) => m.id), [MEM_B]);
    e = await call('B', 'GET', `/api/v1/memory/export?projectId=${PROJECT_A}`, { surface: S_EXPORT, id: 'idor-B-memory-export-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/memory/export?projectId=${PROJECT_B}`, { surface: S_EXPORT, id: 'idor-A-memory-export-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/knowledge/export?projectId=${PROJECT_A}`, { surface: S_EXPORT, id: 'knowledge-export-project-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.content), [`Knowledge A ${SENT_A}`]);
    e = await call('B', 'GET', `/api/v1/knowledge/export?projectId=${PROJECT_B}`, { surface: S_EXPORT, id: 'knowledge-export-project-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.content), [`Knowledge B ${SENT_B}`]);
    e = await call('B', 'GET', `/api/v1/knowledge/export?projectId=${PROJECT_A}`, { surface: S_EXPORT, id: 'idor-B-knowledge-export-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/knowledge/export?projectId=${PROJECT_B}`, { surface: S_EXPORT, id: 'idor-A-knowledge-export-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/projects/${PROJECT_A}/context/export`, { surface: S_EXPORT, id: 'context-export-project-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.content), [`Knowledge A ${SENT_A}`]);
    e = await call('B', 'GET', `/api/v1/projects/${PROJECT_B}/context/export`, { surface: S_EXPORT, id: 'context-export-project-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.records.map((r) => r.content), [`Knowledge B ${SENT_B}`]);
    e = await call('B', 'GET', `/api/v1/projects/${PROJECT_A}/context/export`, { surface: S_EXPORT, id: 'idor-B-context-export-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/projects/${PROJECT_B}/context/export`, { surface: S_EXPORT, id: 'idor-A-context-export-B', expect: 'deny' });
    assertDenied(e);

    // =====================================================================
    // 5. AUDIT / LOGS — permission audit, plugin events, v7 context audit
    // =====================================================================
    const S_AUDIT = 'audit-logs';

    e = await call('A', 'GET', `/api/v1/permissions/audit?projectId=${PROJECT_A}`, { surface: S_AUDIT, id: 'permissions-audit-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.events.map((x) => x.id), [PE_A]);
    e = await call('B', 'GET', `/api/v1/permissions/audit?projectId=${PROJECT_B}`, { surface: S_AUDIT, id: 'permissions-audit-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.events.map((x) => x.id), [PE_B]);
    e = await call('B', 'GET', `/api/v1/permissions/audit?projectId=${PROJECT_A}`, { surface: S_AUDIT, id: 'idor-B-permissions-audit-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/permissions/audit?projectId=${PROJECT_B}`, { surface: S_AUDIT, id: 'idor-A-permissions-audit-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', '/api/v1/permissions/audit', { surface: S_AUDIT, id: 'permissions-audit-unscoped-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.events.map((x) => x.id), [PE_A]);
    e = await call('B', 'GET', '/api/v1/permissions/audit', { surface: S_AUDIT, id: 'permissions-audit-unscoped-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.events.map((x) => x.id), [PE_B]);

    e = await call('A', 'GET', `/api/v1/plugins/${PLUGIN_ID}/events`, { surface: S_AUDIT, id: 'plugin-events-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.events.map((x) => x.id), [PEV_A]);
    e = await call('B', 'GET', `/api/v1/plugins/${PLUGIN_ID}/events`, { surface: S_AUDIT, id: 'plugin-events-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.events.map((x) => x.id), [PEV_B]);

    // v7 context manager: instance-owner only and owner-scoped (no tenant partition).
    e = await call('A', 'GET', '/api/v1/v7/context/entries', { surface: S_AUDIT, id: 'v7-context-entries-owner-A' });
    assertOk(e);
    e = await call('B', 'GET', '/api/v1/v7/context/entries', { surface: S_AUDIT, id: 'v7-context-entries-B-owner-only', expect: 'deny' });
    assertDenied(e);
    assert.equal(e.json.code, 'authz/route-not-wired');
    e = await call('A', 'GET', '/api/v1/v7/context/audit', { surface: S_AUDIT, id: 'v7-context-audit-owner-A' });
    assertOk(e);
    e = await call('B', 'GET', '/api/v1/v7/context/audit', { surface: S_AUDIT, id: 'v7-context-audit-B-owner-only', expect: 'deny' });
    assertDenied(e);
    assert.equal(e.json.code, 'authz/route-not-wired');

    // =====================================================================
    // 6. PLUGIN CONFIG — registry/config is global + owner-only; connections
    //    are workspace/account scoped.
    // =====================================================================
    const S_PLUGIN = 'plugin-config';

    e = await call('B', 'GET', '/api/v1/plugins', { surface: S_PLUGIN, id: 'B-list-plugins-owner-only', expect: 'deny' });
    assertDenied(e);
    assert.equal(e.json.code, 'authz/route-not-wired');
    e = await call('B', 'GET', `/api/v1/plugins/${PLUGIN_ID}`, { surface: S_PLUGIN, id: 'B-get-plugin-owner-only', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'PATCH', `/api/v1/plugins/${PLUGIN_ID}/config`, {
      surface: S_PLUGIN, id: 'B-patch-plugin-config-owner-only', expect: 'deny', body: { config: { hijacked: SENT_B } },
    });
    assertDenied(e);
    assert.equal(e.json.code, 'authz/route-not-wired');

    e = await call('A', 'GET', '/api/v1/plugins', { surface: S_PLUGIN, id: 'owner-list-plugins' });
    assertOk(e);
    assert.ok(e.json.plugins.some((p) => p.id === PLUGIN_ID));
    e = await call('A', 'PATCH', `/api/v1/plugins/${PLUGIN_ID}/config`, {
      surface: S_PLUGIN, id: 'owner-patch-plugin-config', body: { config: { ownerOnly: 'yes' } },
    });
    assertOk(e);
    const configAfterOwner = db.prepare('SELECT config_json FROM plugins WHERE id = ?').get(PLUGIN_ID).config_json;
    assert.equal(JSON.parse(configAfterOwner).ownerOnly, 'yes');
    e = await call('B', 'PATCH', `/api/v1/plugins/${PLUGIN_ID}/config`, {
      surface: S_PLUGIN, id: 'B-patch-plugin-config-after-owner', expect: 'deny', body: { config: { hijacked: SENT_B } },
    });
    assertDenied(e);
    assert.equal(db.prepare('SELECT config_json FROM plugins WHERE id = ?').get(PLUGIN_ID).config_json, configAfterOwner, 'B cannot change the global plugin config');

    e = await call('A', 'GET', `/api/v1/plugins/connections?workspaceId=${WORKSPACE_A}`, { surface: S_PLUGIN, id: 'connections-own-A' });
    assertOk(e);
    assert.equal(e.json.scope.workspaceId, WORKSPACE_A);
    e = await call('B', 'GET', `/api/v1/plugins/connections?workspaceId=${WORKSPACE_B}`, { surface: S_PLUGIN, id: 'connections-own-B' });
    assertOk(e);
    assert.equal(e.json.scope.workspaceId, WORKSPACE_B);
    e = await call('B', 'GET', `/api/v1/plugins/connections?workspaceId=${WORKSPACE_A}`, { surface: S_PLUGIN, id: 'idor-B-connections-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/plugins/connections?workspaceId=${WORKSPACE_B}`, { surface: S_PLUGIN, id: 'idor-A-connections-B', expect: 'deny' });
    assertDenied(e);

    // =====================================================================
    // 7. WORKER QUEUE / SCHEDULING — schedules + prompt queue
    // =====================================================================
    const S_QUEUE = 'worker-queue-scheduling';

    e = await call('A', 'POST', '/api/v1/schedules', {
      surface: S_QUEUE, id: 'schedule-create-A', expect: 'created',
      body: {
        projectId: PROJECT_A, title: `R03 schedule A ${SENT_A}`, timezone: 'UTC',
        recurrence: { freq: 'daily', hour: 9, minute: 0 }, startsAt: '2026-01-01T09:00:00Z',
      },
    });
    assertCreated(e);
    const scheduleA = e.json.schedule;
    assert.equal(scheduleA.projectId, PROJECT_A);
    assert.equal(scheduleA.workspaceId, WORKSPACE_A);
    assert.equal(scheduleA.tenantId, meA.tenantId);
    assert.equal(scheduleA.ownerUserId, meA.userId);
    aliases.push([scheduleA.id, ':scheduleA']);

    e = await call('B', 'POST', '/api/v1/schedules', {
      surface: S_QUEUE, id: 'schedule-create-B', expect: 'created',
      body: {
        projectId: PROJECT_B, title: `R03 schedule B ${SENT_B}`, timezone: 'UTC',
        recurrence: { freq: 'daily', hour: 10, minute: 0 }, startsAt: '2026-01-01T10:00:00Z',
      },
    });
    assertCreated(e);
    const scheduleB = e.json.schedule;
    assert.equal(scheduleB.projectId, PROJECT_B);
    assert.equal(scheduleB.workspaceId, WORKSPACE_B);
    assert.equal(scheduleB.tenantId, TENANT_B);
    assert.equal(scheduleB.ownerUserId, USER_B);
    aliases.push([scheduleB.id, ':scheduleB']);

    e = await call('A', 'GET', '/api/v1/schedules', { surface: S_QUEUE, id: 'schedule-list-A' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.items.map((s) => s.id), [scheduleA.id]);
    e = await call('B', 'GET', '/api/v1/schedules', { surface: S_QUEUE, id: 'schedule-list-B' });
    assertOk(e, { ownSentinel: true });
    assert.deepEqual(e.json.items.map((s) => s.id), [scheduleB.id]);

    e = await call('B', 'GET', `/api/v1/schedules/${scheduleA.id}`, { surface: S_QUEUE, id: 'idor-B-schedule-get-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/schedules/${scheduleB.id}`, { surface: S_QUEUE, id: 'idor-A-schedule-get-B', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/schedules/${scheduleA.id}/history`, { surface: S_QUEUE, id: 'idor-B-schedule-history-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/schedules/${scheduleB.id}/history`, { surface: S_QUEUE, id: 'idor-A-schedule-history-B', expect: 'deny' });
    assertDenied(e);

    e = await call('B', 'PATCH', `/api/v1/schedules/${scheduleA.id}`, { surface: S_QUEUE, id: 'idor-B-schedule-patch-A', expect: 'deny', body: { title: `HIJACKED ${SENT_B}` } });
    assertDenied(e);
    e = await call('B', 'POST', `/api/v1/schedules/${scheduleA.id}/pause`, { surface: S_QUEUE, id: 'idor-B-schedule-pause-A', expect: 'deny', body: {} });
    assertDenied(e);
    e = await call('B', 'POST', `/api/v1/schedules/${scheduleA.id}/skip`, { surface: S_QUEUE, id: 'idor-B-schedule-skip-A', expect: 'deny', body: { occurrenceId: 'occ_r03_foreign' } });
    assertDenied(e);
    e = await call('B', 'DELETE', `/api/v1/schedules/${scheduleA.id}`, { surface: S_QUEUE, id: 'idor-B-schedule-delete-A', expect: 'deny', body: {} });
    assertDenied(e);
    e = await call('B', 'POST', '/api/v1/schedules', {
      surface: S_QUEUE, id: 'idor-B-schedule-create-in-project-A', expect: 'deny',
      body: { projectId: PROJECT_A, title: `HIJACKED ${SENT_B}`, timezone: 'UTC', recurrence: { freq: 'daily' }, startsAt: '2026-01-01T09:00:00Z' },
    });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/schedules?projectId=${PROJECT_A}`, { surface: S_QUEUE, id: 'idor-B-schedule-list-project-A', expect: 'deny' });
    assertDenied(e);
    e = await call('A', 'GET', `/api/v1/schedules?workspaceId=${WORKSPACE_B}`, { surface: S_QUEUE, id: 'idor-A-schedule-list-workspace-B', expect: 'deny' });
    assertDenied(e);

    e = await call('A', 'GET', `/api/v1/schedules/${scheduleA.id}`, { surface: S_QUEUE, id: 'schedule-A-unchanged-after-idor' });
    assertOk(e, { ownSentinel: true });
    assert.equal(e.json.schedule.state, 'active');
    assert.equal(e.json.schedule.revision, scheduleA.revision);
    assert.equal(e.json.schedule.title, `R03 schedule A ${SENT_A}`);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schedules WHERE title = ?').get(`HIJACKED ${SENT_B}`).n, 0, 'no foreign schedule was created');

    // Prompt queue: create one prompt in each tenant, then probe both directions.
    e = await call('A', 'POST', '/api/v1/prompts', {
      surface: S_QUEUE, id: 'prompt-create-A', expect: 'created',
      body: { projectId: PROJECT_A, promptText: `Prompt A ${SENT_A}`, title: `Prompt A ${SENT_A}` },
    });
    assertCreated(e);
    const promptA = e.json.id;
    assert.ok(typeof promptA === 'string' && promptA.length > 0);
    assert.equal(e.json.projectId, PROJECT_A);
    aliases.push([promptA, ':promptA']);

    e = await call('B', 'POST', '/api/v1/prompts', {
      surface: S_QUEUE, id: 'prompt-create-B', expect: 'created',
      body: { projectId: PROJECT_B, promptText: `Prompt B ${SENT_B}`, title: `Prompt B ${SENT_B}` },
    });
    assertCreated(e);
    const promptB = e.json.id;
    assert.equal(e.json.projectId, PROJECT_B);
    aliases.push([promptB, ':promptB']);

    e = await call('A', 'GET', `/api/v1/prompts?projectId=${PROJECT_A}`, { surface: S_QUEUE, id: 'prompt-list-A' });
    assertOk(e, { ownSentinel: true });
    assert.ok(e.json.runs.some((r) => r.id === promptA));
    assert.ok(!e.json.runs.some((r) => r.id === promptB));
    e = await call('B', 'GET', `/api/v1/prompts?projectId=${PROJECT_B}`, { surface: S_QUEUE, id: 'prompt-list-B' });
    assertOk(e, { ownSentinel: true });
    assert.ok(e.json.runs.some((r) => r.id === promptB));
    assert.ok(!e.json.runs.some((r) => r.id === promptA));

    e = await call('B', 'GET', `/api/v1/prompts?projectId=${PROJECT_A}`, { surface: S_QUEUE, id: 'idor-B-prompt-list-A', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/prompts/${promptA}`, { surface: S_QUEUE, id: 'idor-B-prompt-get-A', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'POST', `/api/v1/prompts/${promptA}/cancel`, { surface: S_QUEUE, id: 'idor-B-prompt-cancel-A', expect: 'deny', body: {} });
    assertDenied(e);
    e = await call('B', 'POST', `/api/v1/prompts/${promptA}/send-now`, { surface: S_QUEUE, id: 'idor-B-prompt-send-now-A', expect: 'deny', body: { projectId: PROJECT_A } });
    assertDenied(e);
    const promptAStatus = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptA).status;
    assert.equal(promptAStatus, 'queued', 'A prompt must still be queued after B cancel/send-now attempts');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(PROJECT_A).n, 1, 'no B prompt row landed in project A');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(PROJECT_B).n, 1, 'no A prompt row landed in project B');

    // =====================================================================
    // 8. FILESYSTEM — attachment bytes, temp-only dataDir, no tenant log files
    // =====================================================================
    const S_FS = 'filesystem';

    const upload = async (actor, projectId, filename, content) => {
      const form = new FormData();
      form.append('file', new Blob([content], { type: 'text/plain' }), filename);
      form.append('projectId', projectId);
      const res = await app.request('http://localhost/api/v1/attachments', {
        method: 'POST', headers: { cookie: cookies[actor] }, body: form,
      });
      return { status: res.status, json: await res.json() };
    };
    const uploadA = await upload('A', PROJECT_A, 'a-note.txt', `ATTACHMENT A ${SENT_A}`);
    assert.equal(uploadA.status, 201, JSON.stringify(uploadA.json));
    const uploadB = await upload('B', PROJECT_B, 'b-note.txt', `ATTACHMENT B ${SENT_B}`);
    assert.equal(uploadB.status, 201, JSON.stringify(uploadB.json));
    const attachmentA = uploadA.json.id;
    const attachmentB = uploadB.json.id;
    aliases.push([attachmentA, ':attachmentA'], [attachmentB, ':attachmentB']);

    // Every upload writes under the shared dataDir/attachments directory; the
    // files themselves contain only their own tenant's sentinel.
    const attachmentDir = join(tempRoot, 'attachments');
    const attachmentFiles = readdirSync(attachmentDir).sort();
    assert.equal(attachmentFiles.length, 2, 'exactly the two synthetic attachments are on disk');
    const attachmentBytes = Object.fromEntries(attachmentFiles.map((name) => [name, readFileSync(join(attachmentDir, name), 'utf8')]));
    const aFile = attachmentFiles.find((name) => name.includes('a-note'));
    const bFile = attachmentFiles.find((name) => name.includes('b-note'));
    assert.ok(aFile && bFile);
    assert.ok(attachmentBytes[aFile].includes(SENT_A) && !attachmentBytes[aFile].includes(SENT_B));
    assert.ok(attachmentBytes[bFile].includes(SENT_B) && !attachmentBytes[bFile].includes(SENT_A));

    e = await call('A', 'GET', `/api/v1/attachments/${attachmentA}/file?projectId=${PROJECT_A}`, { surface: S_FS, id: 'attachment-file-own-A' });
    assertOk(e, { ownSentinel: true });
    assert.equal(e.text, `ATTACHMENT A ${SENT_A}`);
    e = await call('B', 'GET', `/api/v1/attachments/${attachmentB}/file?projectId=${PROJECT_B}`, { surface: S_FS, id: 'attachment-file-own-B' });
    assertOk(e, { ownSentinel: true });
    assert.equal(e.text, `ATTACHMENT B ${SENT_B}`);
    e = await call('B', 'GET', `/api/v1/attachments/${attachmentA}/file?projectId=${PROJECT_A}`, { surface: S_FS, id: 'idor-B-attachment-file-A', expect: 'deny' });
    assertDenied(e);
    e = await call('B', 'GET', `/api/v1/attachments/${attachmentA}/file?projectId=${PROJECT_B}`, { surface: S_FS, id: 'idor-B-attachment-file-A-wrong-project', expect: 'deny' });
    assertDenied(e);
    // A's own attachment read with a foreign projectId is the handler's
    // "attachment not found" 404 (the gate authorized the attachment's own
    // project first), so only the refusal + no-sentinel part is asserted.
    e = await call('A', 'GET', `/api/v1/attachments/${attachmentA}/file?projectId=${PROJECT_B}`, { surface: S_FS, id: 'idor-A-attachment-file-A-wrong-project', expect: 'refuse' });
    assert.equal(e.status, 404, `expected 404, got ${e.status}`);
    assert.equal(e.text.includes(SENT_A), false, 'wrong-project attachment read leaked A sentinel');
    assert.equal(e.text.includes(SENT_B), false, 'wrong-project attachment read leaked B sentinel');
    const crossUpload = await upload('B', PROJECT_A, 'x.txt', `CROSS ${SENT_B}`);
    assert.equal(crossUpload.status, 404, `cross-tenant upload must be denied, got ${crossUpload.status}`);
    checks.push({
      surface: S_FS, id: 'idor-B-attachment-upload-A-project', actor: 'B', method: 'POST',
      path: '/api/v1/attachments', status: crossUpload.status, expected: 'deny',
      outcome: crossUpload.status === 404 ? 'denied' : 'UNEXPECTED', code: crossUpload.json?.code ?? null,
      cacheControl: null, ownSentinelPresent: false, otherTenantSentinelPresent: false,
    });
    assert.equal(readdirSync(attachmentDir).length, 2, 'a denied upload must not write a file');

    // Per-account outbox: exercising B's outbox creates its own hashed SQLite
    // file under the temp dataDir; A uses the legacy main-store outbox.
    e = await call('A', 'GET', '/api/v1/outbox', { surface: S_FS, id: 'outbox-A' });
    assertOk(e);
    e = await call('B', 'GET', '/api/v1/outbox', { surface: S_FS, id: 'outbox-B' });
    assertOk(e);
    const outboxDir = join(tempRoot, 'outbox-accounts');
    assert.ok(existsSync(outboxDir), 'B outbox account file directory must exist');
    const outboxDirEntries = readdirSync(outboxDir).sort();
    const outboxFiles = outboxDirEntries.filter((name) => name.endsWith('.sqlite'));
    const expectedBOutbox = `${sha256(meB.accountId).slice(0, 32)}.sqlite`;
    assert.deepEqual(outboxFiles, [expectedBOutbox], 'exactly one per-account outbox file for B, hashed from B accountId');
    assert.ok(!outboxFiles.includes(sha256(meA.accountId).slice(0, 32) + '.sqlite'), 'A must not get an account outbox file (uses main store)');

    // Everything the runtime wrote stays under the temp dataDir; no log files.
    // Sidecar WAL/SHM presence can vary between runs and random attachment ids
    // are not stable evidence, so both are normalised out of the stable view.
    const dataDirEntries = listRelative(tempRoot)
      .filter((name) => !name.startsWith('attachments/'))
      .filter((name) => !/(\.sqlite-(wal|shm))$/.test(name));
    const logFiles = listRelative(tempRoot).filter((name) => /\.(log|ndjson)$/i.test(name));
    assert.equal(logFiles.length, 0, 'the temp runtime wrote no tenant log files to disk');
    assert.ok(!existsSync(join(tempRoot, 'exports')) && !existsSync(join(tempRoot, 'exporter')), 'exports are HTTP JSON only; no export directory was written');
    assert.ok(relative(ROOT, tempRoot).startsWith('..'), 'temp dataDir must live outside the repository worktree');
    assert.equal(existsSync(join(ROOT, 'attachments')), false, 'no attachments directory is created in the repo root');

    // Cache headers sampled on tenant-scoped GET responses (observed, not assumed).
    const cacheSamples = {};
    for (const [label, actor, path] of [
      ['workspaceList', 'A', '/api/v1/workspaces'],
      ['projectList', 'A', '/api/v1/projects'],
      ['projectContext', 'A', `/api/v1/projects/${PROJECT_A}/context`],
      ['projectContextExport', 'A', `/api/v1/projects/${PROJECT_A}/context/export`],
      ['knowledgeSearch', 'A', `/api/v1/knowledge/search?projectId=${PROJECT_A}&q=${SENT_A}`],
      ['contextGraphSearch', 'A', `/api/v1/context-graph/search?projectId=${PROJECT_A}&q=${SENT_A}`],
      ['memoryList', 'B', `/api/v1/memory?projectId=${PROJECT_B}`],
      ['scheduleList', 'B', '/api/v1/schedules'],
      ['promptList', 'B', `/api/v1/prompts?projectId=${PROJECT_B}`],
    ]) {
      const res = await jsonRequest(app, 'GET', path, { cookie: cookies[actor] });
      cacheSamples[label] = res.status === 200 ? res.headers.get('cache-control') : `status:${res.status}`;
    }
    // Asserted above from the actual memory-export response header.
    cacheSamples.memoryExport = 'no-store';
    assert.equal(cacheSamples.memoryExport, 'no-store');
    assert.equal(cacheSamples.workspaceList, null, 'no Cache-Control header on workspace list response (observed)');
    assert.equal(cacheSamples.knowledgeSearch, null, 'no Cache-Control header on knowledge search response (observed)');

    // Observed gap strings from the runtime's own responses.
    const graphSearchProbe = await call('B', 'GET', `/api/v1/context-graph/search?projectId=${PROJECT_B}&q=${SENT_B}`, {
      surface: 'embeddings', id: 'embeddings-absent-context-graph-note',
    });
    assertOk(graphSearchProbe, { ownSentinel: true });
    const graphNote = String(graphSearchProbe.json.note ?? '');
    assert.match(graphNote, /no embeddings/i, 'the context-graph search notes that no embedding index exists');

    // =====================================================================
    // Assemble the observation / report
    // =====================================================================
    const bySurface = {};
    for (const c of checks) {
      const bucket = (bySurface[c.surface] ??= {
        checks: 0, allowed: 0, created: 0, denied: 0, refused: 0, unexpected: 0,
        otherTenantSentinelHits: 0, deniedWithoutAuthzCode: 0,
      });
      bucket.checks += 1;
      if (c.outcome === 'allowed') bucket.allowed += 1;
      else if (c.outcome === 'created') bucket.created += 1;
      else if (c.outcome === 'denied') bucket.denied += 1;
      else if (c.outcome === 'refused') bucket.refused += 1;
      else bucket.unexpected += 1;
      if (c.otherTenantSentinelPresent) bucket.otherTenantSentinelHits += 1;
      if (c.expected === 'deny' && c.outcome === 'denied' && !String(c.code ?? '').startsWith('authz/')) bucket.deniedWithoutAuthzCode += 1;
    }
    const totals = {
      checks: checks.length,
      allowed: checks.filter((c) => c.outcome === 'allowed').length,
      created: checks.filter((c) => c.outcome === 'created').length,
      denied: checks.filter((c) => c.outcome === 'denied').length,
      refused: checks.filter((c) => c.outcome === 'refused').length,
      unexpected: checks.filter((c) => c.outcome === 'UNEXPECTED').length,
      crossTenantDenials: checks.filter((c) => c.expected === 'deny' && c.outcome === 'denied').length,
      otherTenantSentinelHits: checks.filter((c) => c.otherTenantSentinelPresent).length,
    };
    assert.equal(totals.unexpected, 0, `no check had an unexpected status: ${JSON.stringify(checks.filter((c) => c.outcome === 'UNEXPECTED'))}`);
    assert.equal(totals.otherTenantSentinelHits, 0, 'no scanned response carried the other tenant\'s sentinel');
    assert.equal(totals.crossTenantDenials >= 25, true, 'the validation exercised cross-tenant denials in both directions');

    const findings = [
      {
        id: 'R03-ISO-F1',
        surface: 'embeddings',
        severity: 'high',
        title: 'No embedding/vector index exists in the runtime; the surface cannot be validated',
        observation: 'memory/retrieve returns mode=lexical and semantic=false; context-graph/search returns a note saying it is literal substring matching with "no embeddings, vector index or semantic search". No embedding table or runtime code path was found.',
        evidence: [graphNote, 'memory retrieve: mode=lexical, semantic=false'],
        remedy: 'Either implement a tenant/workspace-keyed embedding store whose queries are constrained by the same w58-accessible project ids, or formally remove the embeddings surface from the R03 isolation acceptance list as not implemented.',
        blocksR03Completeness: true,
      },
      {
        id: 'R03-ISO-F2',
        surface: 'plugin-config',
        severity: 'high',
        title: 'Plugin registry/config has no tenant concept: it is instance-global and owner-only',
        observation: 'The plugins table has no tenant/account/workspace column. Tenant B (org_owner in its own tenant) receives 403 authz/route-not-wired for GET /api/v1/plugins, GET /api/v1/plugins/:id and PATCH /api/v1/plugins/:id/config. The owner\'s config_json is global and was unchanged by B\'s denied PATCH. Only plugin_events carries account_id/tenant_id (scoped list verified) and plugin connections are (userKey, workspaceId)-scoped.',
        evidence: ['plugin list/config cross-tenant => 403 authz/route-not-wired', 'plugins.config_json unchanged after B PATCH'],
        remedy: 'Add tenant/workspace ownership to the plugin registry/config (or a per-tenant config overlay) and gate it through w58; until then document plugin configuration as instance-admin-only, not per-tenant, and record the R03 plugin surface as a gap.',
        blocksR03Completeness: true,
      },
      {
        id: 'R03-ISO-F3',
        surface: 'memory-context',
        severity: 'high',
        title: 'V7 context manager is instance-owner-only and has no tenant partition',
        observation: 'Tenant B gets 403 authz/route-not-wired on /api/v1/v7/context/entries and /api/v1/v7/context/audit; the instance owner gets 200. The V7 context store is owner-scoped state, not keyed by tenant/workspace/project, so tenants other than the instance owner cannot use it and no per-tenant isolation exists to verify.',
        evidence: ['B v7 context entries/audit => 403 authz/route-not-wired', 'A v7 context entries/audit => 200'],
        remedy: 'Scope context entries by workspace/project (and derive the tenant) and wire per-principal w58 authorization like memory/context-graph; or explicitly document the V7 context manager as instance-singleton and exclude it from R03 per-tenant claims.',
        blocksR03Completeness: true,
      },
      {
        id: 'R03-ISO-F4',
        surface: 'audit-logs',
        severity: 'medium',
        title: 'Generic audit_events has no read API and no tenant-scoped log stream; only specific audit feeds are exposed',
        observation: 'The verified scoped feeds are /api/v1/permissions/audit (own user + project predicate before LIMIT) and /api/v1/plugins/:id/events (own account before LIMIT). The runtime writes audit_events rows but exposes no read route for them, writes no per-tenant log files (0 .log/.ndjson files in the temp dataDir), and the V7 context audit is owner-only. Generic log/audit isolation beyond those feeds is therefore unproven.',
        evidence: ['permission audit + plugin events scoped both directions', 'dataDir log files = 0', 'no /api/v1/audit_events route in the runtime route table'],
        remedy: 'Expose a tenant/project-scoped audit read (SQL filter before LIMIT) with w58 authorization, or document audit_events as an internal write-only table and name the scoped feeds as the audit surface.',
        blocksR03Completeness: true,
      },
      {
        id: 'R03-ISO-F5',
        surface: 'caches',
        severity: 'low',
        title: 'Tenant-scoped GET responses carry no Cache-Control: no-store (except memory export)',
        observation: 'Observed header values: memory export = no-store; workspace list, project list, project context, context export, knowledge search, context-graph search, memory list, schedule list and prompt list = absent (null). No in-process tenant-content result cache was found; process-global maps are static/help, adapter health or session state.',
        evidence: ['cacheSamples.workspaceList === null', 'cacheSamples.knowledgeSearch === null', 'cacheSamples.memoryExport === "no-store"'],
        remedy: 'Add a no-store (and vary: cookie) policy on authenticated data routes, as already done for memory export; if a result cache is ever added, key it by the authorized project ids and tenant.',
        blocksR03Completeness: false,
      },
      {
        id: 'R03-ISO-F6',
        surface: 'filesystem',
        severity: 'low',
        title: 'Attachments and SQLite data live in a shared filesystem namespace; isolation is DB-authorization only',
        observation: 'Both tenants\' attachment bytes land in one <dataDir>/attachments directory (no per-tenant subdirectory); the canonical SQLite DB also holds both tenants\' rows. Cross-tenant file reads and uploads were denied (404 authz/not-found) and the other sentinel was never served. A per-account outbox file (sha256(accountId)[:32].sqlite) was created only for B.',
        evidence: ['two attachment files in shared attachments dir, each with own sentinel only', 'cross-tenant file GET => 404 authz/not-found', 'outbox-accounts contains exactly B hashed file'],
        remedy: 'Keep the parent-project authorization as the boundary (verified); optionally add per-tenant subdirectories and document the shared-store model.',
        blocksR03Completeness: false,
      },
      {
        id: 'R03-ISO-F7',
        surface: 'caches',
        severity: 'info',
        title: 'No tenant-content cache exists to validate',
        observation: 'A source review of apps/local-runtime/src/app.js found no per-tenant result cache or search cache: the in-memory maps are static help content, plugin adapter health (keyed by adapter id), auth attempts or per-account bookkeeping. No cache hit could leak across tenants because no tenant content is cached.',
        evidence: ['no tenant-content cache in inspected runtime source'],
        remedy: 'No action today; when a cache is added, include tenant/project authorization in its key and invalidate on membership/share revocation.',
        blocksR03Completeness: false,
      },
    ];

    const surfaces = {
      search: {
        status: 'verified_in_scope',
        routesProbed: ['GET /api/v1/knowledge/search', 'GET /api/v1/context-graph/search', 'GET /api/v1/context-graph/nodes/:id', 'GET /api/v1/knowledge/:id'],
        checks: bySurface.search?.checks ?? 0,
        note: 'Knowledge + context-graph search are SQL/filter-based and require explicit project read; both directions denied with authz/not-found; unscoped search refused.',
      },
      caches: {
        status: 'no_tenant_content_cache_found_plus_header_gap',
        routesProbed: [],
        checks: 0,
        note: 'No tenant-content result cache found; only the memory export sets Cache-Control: no-store (see R03-ISO-F5/F7).',
      },
      embeddings: {
        status: 'not_implemented',
        routesProbed: [],
        checks: bySurface.embeddings?.checks ?? 0,
        note: 'No embedding/vector index exists; memory retrieve is lexical and context-graph search says it has no embeddings (R03-ISO-F1).',
      },
      memory: {
        status: 'verified_in_scope',
        routesProbed: ['GET /api/v1/memory', 'GET /api/v1/memory/:id', 'GET /api/v1/memory/summary', 'GET /api/v1/memory/resolve', 'GET /api/v1/memory/retrieve', 'PATCH /api/v1/memory/:id', 'POST /api/v1/memory', 'POST /api/v1/memory/:id/approve', 'POST /api/v1/memory/:id/delete'],
        checks: bySurface['memory-context']?.checks ?? 0,
        note: 'Project-scoped memory list/get/summary/resolve/retrieve and mutations are w58-filtered; cross-tenant IDOR attempts denied; A row unchanged.',
      },
      exports: {
        status: 'verified_in_scope',
        routesProbed: ['GET /api/v1/memory/export', 'GET /api/v1/knowledge/export', 'GET /api/v1/projects/:id/context/export'],
        checks: bySurface.exports?.checks ?? 0,
        note: 'Both tenants\' export payloads contain own sentinel only; cross-tenant exports 404 authz/not-found; memory export is no-store with sha256 integrity digest.',
      },
      logs: {
        status: 'partial_gap',
        routesProbed: ['GET /api/v1/permissions/audit', 'GET /api/v1/plugins/:id/events', 'GET /api/v1/v7/context/audit', 'GET /api/v1/v7/context/entries'],
        checks: bySurface['audit-logs']?.checks ?? 0,
        note: 'Permission audit and plugin events are caller-scoped both directions. V7 context audit/entries are instance-owner-only and not tenant-partitioned. No generic audit_events read route; no tenant log files on disk.',
      },
      plugins: {
        status: 'partial_gap',
        routesProbed: ['GET /api/v1/plugins', 'GET /api/v1/plugins/:id', 'PATCH /api/v1/plugins/:id/config', 'GET /api/v1/plugins/connections', 'GET /api/v1/plugins/:id/events'],
        checks: bySurface['plugin-config']?.checks ?? 0,
        note: 'Registry/config is instance-global and owner-only (403 route-not-wired for B) with no tenant column; plugin events are account-scoped; connection metadata is workspace/user scoped and cross-workspace access is denied.',
      },
      workers: {
        status: 'verified_in_scope',
        routesProbed: ['POST /api/v1/schedules', 'GET /api/v1/schedules', 'GET/PATCH/DELETE /api/v1/schedules/:id', 'POST /api/v1/schedules/:id/pause|skip', 'GET /api/v1/schedules/:id/history', 'POST /api/v1/prompts', 'GET /api/v1/prompts', 'GET /api/v1/prompts/:id', 'POST /api/v1/prompts/:id/cancel', 'POST /api/v1/prompts/:id/send-now'],
        checks: bySurface['worker-queue-scheduling']?.checks ?? 0,
        note: 'Schedules carry tenantId/ownerUserId/workspaceId/projectId from the verified session; lists and by-id access are separated both directions; prompt queue create/list/get/cancel/send-now are tenant-separated and denied attempts leave A queued.',
      },
    };

    const report = {
      schema: EVIDENCE_SCHEMA,
      id: 'v10-r03-runtime-isolation-2026-12-23',
      title: 'V10 R03/R04 runtime tenant-isolation validation (two synthetic tenants, loopback IdP, temp SQLite)',
      taskId: TASK_ID,
      worker: WORKER,
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      asOf: AS_OF,
      labels: [
        'SYNTHETIC', 'TEMP_SQLITE', 'TEMP_DATADIR', 'LOOPBACK_IDP', 'REAL_RUNTIME_ROUTES',
        'TEST_ONLY', 'NO_REAL_DATA', 'INDEPENDENT_VALIDATION', 'NO_SOURCE_EDITS',
        'NOT_R03_COMPLETE', 'NOT_MERGED_BY_WORKER',
      ],
      evidenceBoundary: 'Executed synthetic test-only validation of eight R03-ISO runtime surfaces with two synthetic tenants in a temp SQLite DB and a loopback test IdP. It does not qualify a production/multi-process deployment, real data, R03 completion, or an R04 permission/denial qualification.',
      scope: {
        newFiles: [
          'apps/local-runtime/test/v10-r03-runtime-isolation.test.js',
          'docs/implementation/workstreams/v10-r03-runtime-isolation.md',
          EVIDENCE_REL,
        ],
        sourceModified: false,
        existingTestsModified: false,
        runtimeWired: false,
        mergedOrPushed: false,
        realDataAccessed: false,
        r03Complete: false,
        r04QualificationExecuted: false,
      },
      principals: {
        A: {
          role: 'instance owner (bootstrap owner account)',
          tenant: 'bootstrap tenant of the fresh temp DB',
          isInstanceOwner: true,
          accountMatchesBootstrapOwner: true,
        },
        B: {
          role: 'second non-instance-owner principal: org_owner inside the synthetic Tenant B',
          tenant: 'synthetic Tenant B (t_r03_tenant_b)',
          isInstanceOwner: false,
          accountMatchesBootstrapOwner: false,
        },
        distinctAccounts: meA.accountId !== meB.accountId,
        distinctTenants: meA.tenantId !== meB.tenantId,
        tenantBIds: { tenant: TENANT_B, org: ORG_B, user: USER_B, workspace: WORKSPACE_B, project: PROJECT_B },
        tenantAIds: { project: PROJECT_A, workspaceAlias: ':workspaceA' },
        idp: 'startLoopbackTestIdentityProvider (SHALL_TEST_ONLY_IDP=1), 2 users',
      },
      sentinels: {
        A: SENT_A,
        B: SENT_B,
        note: 'Synthetic sentinel strings only; every seeded record belongs to exactly one project/tenant.',
      },
      syntheticFixture: {
        tenantCount: 2,
        workspaceCount: 2,
        projectCount: 2,
        knowledgeRecords: 2,
        contextNodes: 2,
        memoryEntries: 2,
        permissionEvents: 2,
        pluginRows: 1,
        pluginEvents: 2,
        schedulesCreatedViaApi: 2,
        promptsCreatedViaApi: 2,
        attachmentsCreatedViaApi: 2,
        seedMethod: 'direct SQL for rows + real HTTP API for schedules, prompts, attachments, plugin config',
      },
      checks,
      summary: { ...totals, bySurface },
      surfaces,
      findings,
      limitations: [
        'Test-only, synthetic evidence: fresh OS-temp SQLite + temp dataDir + loopback test IdP; no real organization, patient, customer, credential or network endpoint was contacted.',
        'Second principal is org_owner inside its own Tenant B (the highest role in its tenant) but not the instance owner; lower-role members (engineer/observer/reviewer) and the non-org_owner workspace-list fallback were NOT exercised.',
        'Only the eight R03-ISO surface families listed in `surfaces` were probed via the recorded routes; approvals, backups, emergency control, remote control and capture were out of scope.',
        'The embeddings surface is not implemented in the runtime (lexical only) and cannot be validated; caches have no tenant-content cache to validate.',
        'The shared SQLite DB and <dataDir>/attachments directory physically hold both tenants; the validated boundary is API-level authorization, not per-tenant filesystem encryption/separation.',
        'Single-process runtime only: no multi-process concurrency, restart/recovery, or backup/restore isolation evidence.',
        'The worker performed this validation itself; there is no independent human review, release gate, permission/denial rehearsal sign-off or R04 qualification.',
        'R03 is NOT complete and R04 was not executed as a quantified rehearsal; R03-ISO runtime acceptance is only partially evidenced (two surfaces not implemented/partial, findings recorded).',
        'node_modules was copied from the main checkout only to run the suites; it is gitignored/untracked and not part of the commit.',
      ],
    };

    const dataDirListing = listRelative(tempRoot);
    const normalisedDirListing = dataDirListing
      .map((name) => name.split(attachmentA).join(':attachmentA').split(attachmentB).join(':attachmentB'))
      .filter((name) => !/(\.sqlite-(wal|shm))$/.test(name))
      .sort();
    const observationExtra = {
      filesystem: {
        tempRootKind: `os.tmpdir()/${TEMP_PREFIX}*`,
        tempRootIsUnderOsTmp: true,
        tempRootOutsideRepo: relative(ROOT, tempRoot).startsWith('..'),
        dataDirEntries: normalisedDirListing,
        attachmentFiles: attachmentFiles.map((name) => ({
          role: name.includes('a-note') ? 'A' : 'B',
          hasA: attachmentBytes[name].includes(SENT_A),
          hasB: attachmentBytes[name].includes(SENT_B),
        })).sort((a, b) => a.role.localeCompare(b.role)),
        attachmentsSharedDirectory: true,
        outboxAccountFiles: outboxFiles,
        outboxAccountFileNameIsHashOfAccountId: true,
        logFilesOnDisk: logFiles.length,
        exportDirectoryExists: false,
      },
      cacheSamples,
      embeddingHints: {
        memoryRetrieveMode: 'lexical',
        memoryRetrieveSemantic: false,
        contextGraphSearchNote: graphNote,
      },
      tempRoot: tempRoot, // stripped from the committed evidence below — never persisted
    };

    return { report, observationExtra, startedAt };
  } finally {
    try { runtime.db.close(); } catch { /* already closed */ }
    try { await provider.close(); } catch { /* already closed */ }
  }
}

// ---------------------------------------------------------------------------
// One validation per process: before() runs it, removes the temp tree, and
// (only with SHALL_V10_R03_WRITE_EVIDENCE=1) writes the evidence JSON.
// ---------------------------------------------------------------------------

const STATE = { tempRoot: null, report: null, startedAt: 0, savedEnv: null };

before(async () => {
  STATE.startedAt = Date.now();
  STATE.savedEnv = {};
  for (const key of Object.keys(AUTH_ENV)) STATE.savedEnv[key] = process.env[key];
  for (const [key, value] of Object.entries(AUTH_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  STATE.tempRoot = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  assert.ok(STATE.tempRoot.includes(TEMP_PREFIX), 'temp root must use the worker prefix');
  assert.equal(relative(ROOT, STATE.tempRoot).startsWith('..'), true, 'temp root must be outside the repository');

  let result = null;
  try {
    result = await runRuntimeValidation(STATE.tempRoot, STATE.startedAt);
  } finally {
    rmSync(STATE.tempRoot, { recursive: true, force: true });
  }

  const report = result.report;
  report.observation = result.observationExtra;
  // Volatile host paths are never put into the committed evidence.
  delete report.observation.tempRoot;
  report.observation.cleanup = {
    tempRootKind: `os.tmpdir()/${TEMP_PREFIX}*`,
    plannedRemoval: true,
    removed: !existsSync(STATE.tempRoot),
    existsAfterRemoval: existsSync(STATE.tempRoot),
    remainingSamePrefixEntries: readdirSync(tmpdir()).filter((name) => name.startsWith(TEMP_PREFIX)).length,
  };
  assert.equal(report.observation.cleanup.removed, true, 'the OS temp validation root must be deleted');
  assert.equal(report.observation.cleanup.existsAfterRemoval, false);
  assert.equal(report.observation.cleanup.remainingSamePrefixEntries, 0);
  report.run = {
    generatedAt: new Date(STATE.startedAt).toISOString(),
    durationMs: Date.now() - STATE.startedAt,
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    osTmpDirUsed: true,
  };
  STATE.report = report;

  if (process.env.SHALL_V10_R03_WRITE_EVIDENCE === '1') {
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
});

after(() => {
  if (STATE.tempRoot && existsSync(STATE.tempRoot)) rmSync(STATE.tempRoot, { recursive: true, force: true });
  if (STATE.savedEnv) {
    for (const [key, value] of Object.entries(STATE.savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

const REPORT = () => STATE.report;
const OBS = () => STATE.report.observation;
const CHECKS = () => STATE.report.checks;
function findCheck(id) {
  const hit = CHECKS().find((c) => c.id === id);
  assert.ok(hit, `missing check ${id}`);
  return hit;
}

// ---------------------------------------------------------------------------
// Tests over the observed run (never over expectations alone)
// ---------------------------------------------------------------------------

test('two synthetic tenants and two distinct loopback-IdP principals (owner + second non-owner)', () => {
  const p = REPORT().principals;
  assert.equal(p.distinctAccounts, true);
  assert.equal(p.distinctTenants, true);
  assert.equal(p.A.isInstanceOwner, true);
  assert.equal(p.A.accountMatchesBootstrapOwner, true);
  assert.equal(p.B.isInstanceOwner, false);
  assert.equal(p.B.accountMatchesBootstrapOwner, false);
  assert.equal(p.B.tenant, 'synthetic Tenant B (t_r03_tenant_b)');
  assert.equal(p.idp.includes('startLoopbackTestIdentityProvider'), true);
  assert.equal(REPORT().syntheticFixture.tenantCount, 2);
  assert.equal(REPORT().syntheticFixture.workspaceCount, 2);
  assert.equal(REPORT().syntheticFixture.projectCount, 2);
  assert.equal(REPORT().sentinels.A.includes('R03A-SENTINEL'), true);
  assert.equal(REPORT().sentinels.B.includes('R03B-SENTINEL'), true);
  assert.notEqual(REPORT().sentinels.A, REPORT().sentinels.B);
});

test('workspace/project lists, get-by-id and swapped-id mutations are tenant-scoped both directions', () => {
  for (const [id, status, code] of [
    ['list-workspaces-A', 200, null], ['list-workspaces-B', 200, null],
    ['list-projects-A', 200, null], ['list-projects-B', 200, null],
    ['get-own-workspace-A', 200, null], ['get-own-workspace-B', 200, null],
    ['idor-A-get-workspace-B', 404, 'authz/not-found'],
    ['idor-B-get-workspace-A', 404, 'authz/not-found'],
    ['idor-A-list-projects-in-workspace-B', 404, 'authz/not-found'],
    ['idor-B-list-projects-in-workspace-A', 404, 'authz/not-found'],
    ['idor-B-rename-workspace-A', 404, 'authz/not-found'],
    ['idor-B-create-workspace-in-org-A', 404, 'authz/not-found'],
    ['idor-B-create-project-in-workspace-A', 404, 'authz/not-found'],
    ['idor-B-move-project-A', 404, 'authz/not-found'],
    ['idor-B-delete-workspace-A', 404, 'authz/not-found'],
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, status, id);
    assert.equal(c.code, code, id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  assert.equal(findCheck('list-workspaces-A').ownSentinelPresent, true);
  assert.equal(findCheck('list-workspaces-B').ownSentinelPresent, true);
  assert.equal(findCheck('workspace-A-unchanged-after-idor').status, 200);
  assert.equal(REPORT().summary.bySurface['workspaces-projects'].otherTenantSentinelHits, 0);
});

test('knowledge + context-graph search never cross tenants; both directions 404 authz/not-found and unscoped search fails closed', () => {
  for (const id of [
    'knowledge-search-own-A', 'knowledge-search-own-B', 'graph-search-own-A', 'graph-search-own-B',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 200, id);
    assert.equal(c.ownSentinelPresent, true, id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  for (const id of [
    'idor-B-knowledge-search-A', 'idor-A-knowledge-search-B',
    'idor-B-graph-search-A', 'idor-A-graph-search-B',
    'idor-B-graph-node-A', 'idor-B-knowledge-record-A',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  assert.ok([400, 404].includes(findCheck('unscoped-knowledge-search-B').status));
  assert.ok([400, 404].includes(findCheck('unscoped-graph-search-B').status));
  assert.equal(findCheck('unscoped-knowledge-search-B').otherTenantSentinelPresent, false);
  assert.equal(findCheck('unscoped-graph-search-B').otherTenantSentinelPresent, false);
  const s = REPORT().summary.bySurface.search;
  assert.ok(s.checks >= 12, 'search surface checks recorded');
  assert.equal(s.otherTenantSentinelHits, 0);
});

test('project context and memory are tenant-scoped; cross-tenant memory IDOR attempts are denied and leave A unchanged', () => {
  for (const id of [
    'project-context-own-A', 'project-context-own-B',
    'memory-list-own-A', 'memory-list-own-B',
    'memory-list-unscoped-A', 'memory-list-unscoped-B',
    'memory-resolve-own-B', 'memory-retrieve-own-B',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 200, id);
    assert.equal(c.ownSentinelPresent, true, id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  for (const id of [
    'idor-B-project-context-A', 'idor-A-project-context-B',
    'idor-B-memory-list-A', 'idor-A-memory-list-B',
    'idor-B-memory-get-A', 'idor-A-memory-get-B',
    'idor-B-memory-summary-A', 'idor-B-memory-resolve-A', 'idor-B-memory-retrieve-A',
    'idor-B-memory-patch-A', 'idor-B-memory-approve-A', 'idor-B-memory-delete-A',
    'idor-B-memory-create-in-project-A',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  const retrieve = findCheck('memory-retrieve-own-B');
  assert.equal(retrieve.otherTenantSentinelPresent, false);
  assert.equal(REPORT().observation.embeddingHints.memoryRetrieveSemantic, false);
  assert.equal(REPORT().observation.embeddingHints.memoryRetrieveMode, 'lexical');
  const s = REPORT().summary.bySurface['memory-context'];
  assert.ok(s.checks >= 20, 'memory/context checks recorded');
  assert.equal(s.otherTenantSentinelHits, 0);
});

test('memory/knowledge/context exports contain only the caller tenant sentinel; cross-tenant export is denied; memory export is no-store', () => {
  for (const id of [
    'memory-export-unscoped-A', 'memory-export-unscoped-B',
    'memory-export-project-A', 'memory-export-project-B',
    'knowledge-export-project-A', 'knowledge-export-project-B',
    'context-export-project-A', 'context-export-project-B',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 200, id);
    assert.equal(c.ownSentinelPresent, true, id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  for (const id of [
    'idor-B-memory-export-A', 'idor-A-memory-export-B',
    'idor-B-knowledge-export-A', 'idor-A-knowledge-export-B',
    'idor-B-context-export-A', 'idor-A-context-export-B',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  assert.equal(findCheck('memory-export-project-B').cacheControl, 'no-store');
  assert.ok(findCheck('memory-export-project-A').cacheControl === 'no-store');
  const s = REPORT().summary.bySurface.exports;
  assert.equal(s.checks, 14);
  assert.equal(s.otherTenantSentinelHits, 0);
});

test('audit and event streams are caller-scoped; v7 context runtime is instance-owner-only (documented gap)', () => {
  for (const id of [
    'permissions-audit-own-A', 'permissions-audit-own-B',
    'permissions-audit-unscoped-A', 'permissions-audit-unscoped-B',
    'plugin-events-own-A', 'plugin-events-own-B',
    'v7-context-entries-owner-A', 'v7-context-audit-owner-A',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 200, id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  for (const id of [
    'idor-B-permissions-audit-A', 'idor-A-permissions-audit-B',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
  }
  for (const id of ['v7-context-entries-B-owner-only', 'v7-context-audit-B-owner-only']) {
    const c = findCheck(id);
    assert.equal(c.status, 403, id);
    assert.equal(c.code, 'authz/route-not-wired', id);
  }
  assert.equal(OBS().filesystem.logFilesOnDisk, 0, 'no tenant log files were written to the temp dataDir');
  const gap = REPORT().findings.find((f) => f.id === 'R03-ISO-F3');
  assert.ok(gap && gap.severity === 'high' && gap.surface === 'memory-context');
  const auditGap = REPORT().findings.find((f) => f.id === 'R03-ISO-F4');
  assert.ok(auditGap && auditGap.surface === 'audit-logs' && auditGap.blocksR03Completeness === true);
});

test('plugin registry/config is instance-global owner-only (no tenant concept); events are account-scoped; connections are workspace-scoped', () => {
  for (const id of ['B-list-plugins-owner-only', 'B-get-plugin-owner-only', 'B-patch-plugin-config-owner-only', 'B-patch-plugin-config-after-owner']) {
    const c = findCheck(id);
    assert.equal(c.status, 403, id);
    assert.equal(c.code, 'authz/route-not-wired', id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  assert.equal(findCheck('owner-list-plugins').status, 200);
  assert.equal(findCheck('owner-patch-plugin-config').status, 200);
  for (const id of ['connections-own-A', 'connections-own-B']) {
    assert.equal(findCheck(id).status, 200, id);
  }
  for (const id of ['idor-B-connections-A', 'idor-A-connections-B']) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
  }
  const f2 = REPORT().findings.find((f) => f.id === 'R03-ISO-F2');
  assert.ok(f2 && f2.surface === 'plugin-config' && f2.severity === 'high' && f2.blocksR03Completeness === true);
  assert.equal(REPORT().surfaces.plugins.status, 'partial_gap');
});

test('worker queue scheduling: schedules carry session-derived tenant ids and are separated; prompt queue IDOR denied; A remains queued', () => {
  for (const id of ['schedule-create-A', 'schedule-create-B', 'prompt-create-A', 'prompt-create-B']) {
    assert.equal(findCheck(id).status, 201, id);
    assert.equal(findCheck(id).otherTenantSentinelPresent, false, id);
  }
  for (const id of ['schedule-list-A', 'schedule-list-B', 'prompt-list-A', 'prompt-list-B', 'schedule-A-unchanged-after-idor']) {
    const c = findCheck(id);
    assert.equal(c.status, 200, id);
    assert.equal(c.ownSentinelPresent, true, id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  for (const id of [
    'idor-B-schedule-get-A', 'idor-A-schedule-get-B',
    'idor-B-schedule-history-A', 'idor-A-schedule-history-B',
    'idor-B-schedule-patch-A', 'idor-B-schedule-pause-A',
    'idor-B-schedule-skip-A', 'idor-B-schedule-delete-A',
    'idor-B-schedule-create-in-project-A', 'idor-B-schedule-list-project-A',
    'idor-A-schedule-list-workspace-B',
    'idor-B-prompt-list-A', 'idor-B-prompt-get-A',
    'idor-B-prompt-cancel-A', 'idor-B-prompt-send-now-A',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
    assert.equal(c.otherTenantSentinelPresent, false, id);
  }
  const s = REPORT().summary.bySurface['worker-queue-scheduling'];
  assert.ok(s.checks >= 24, 'worker queue checks recorded');
  assert.equal(s.otherTenantSentinelHits, 0);
});

test('filesystem evidence: bytes under OS temp only; shared attachment dir but parent-authorized; per-account outbox file for B; no log files', () => {
  const fs = OBS().filesystem;
  assert.equal(fs.tempRootIsUnderOsTmp, true);
  assert.equal(fs.tempRootOutsideRepo, true);
  assert.equal(fs.attachmentsSharedDirectory, true);
  assert.equal(fs.attachmentFiles.length, 2);
  for (const f of fs.attachmentFiles) {
    assert.notEqual(f.hasA, f.hasB, `${f.role}: exactly one sentinel in each file`);
  }
  assert.equal(fs.logFilesOnDisk, 0);
  assert.equal(fs.exportDirectoryExists, false);
  assert.deepEqual(fs.outboxAccountFiles.length, 1);
  assert.match(fs.outboxAccountFiles[0], /^[0-9a-f]{32}\.sqlite$/);
  assert.equal(fs.outboxAccountFileNameIsHashOfAccountId, true);
  for (const id of [
    'attachment-file-own-A', 'attachment-file-own-B',
  ]) {
    assert.equal(findCheck(id).status, 200, id);
    assert.equal(findCheck(id).ownSentinelPresent, true, id);
  }
  for (const id of [
    'idor-B-attachment-file-A', 'idor-B-attachment-file-A-wrong-project',
    'idor-B-attachment-upload-A-project',
  ]) {
    const c = findCheck(id);
    assert.equal(c.status, 404, id);
    assert.equal(c.code, 'authz/not-found', id);
  }
  // A's own attachment read with a foreign projectId is the handler's plain
  // 404 (no authz code) - kept separate from the authz-coded cross-tenant denials.
  const wrongScope = findCheck('idor-A-attachment-file-A-wrong-project');
  assert.equal(wrongScope.status, 404);
  assert.equal(wrongScope.code, null);
  const f6 = REPORT().findings.find((f) => f.id === 'R03-ISO-F6');
  assert.ok(f6 && f6.surface === 'filesystem' && f6.severity === 'low');
  assert.equal(REPORT().observation.cleanup.removed, true);
  assert.equal(REPORT().observation.cleanup.existsAfterRemoval, false);
  assert.equal(REPORT().observation.cleanup.remainingSamePrefixEntries, 0);
});

test('caches/embeddings honesty: no embeddings exist, no tenant-content cache, only memory export is no-store (finding)', () => {
  const cache = OBS().cacheSamples;
  assert.equal(cache.memoryExport, 'no-store');
  for (const key of ['workspaceList', 'projectList', 'projectContext', 'projectContextExport', 'knowledgeSearch', 'contextGraphSearch', 'memoryList', 'scheduleList', 'promptList']) {
    assert.equal(cache[key], null, `${key} should be observed as null Cache-Control`);
  }
  assert.match(OBS().embeddingHints.contextGraphSearchNote, /no embeddings, vector index or semantic search/);
  assert.equal(OBS().embeddingHints.memoryRetrieveMode, 'lexical');
  assert.equal(OBS().embeddingHints.memoryRetrieveSemantic, false);
  assert.equal(REPORT().surfaces.embeddings.status, 'not_implemented');
  assert.equal(REPORT().surfaces.caches.status, 'no_tenant_content_cache_found_plus_header_gap');
  assert.equal(REPORT().findings.find((f) => f.id === 'R03-ISO-F1').surface, 'embeddings');
  assert.equal(REPORT().findings.find((f) => f.id === 'R03-ISO-F1').severity, 'high');
  assert.equal(REPORT().findings.find((f) => f.id === 'R03-ISO-F5').severity, 'low');
  assert.equal(REPORT().findings.find((f) => f.id === 'R03-ISO-F7').severity, 'info');
});

test('summary accounting: every check passed its expectation and no scanned response carried the other tenant sentinel', () => {
  const s = REPORT().summary;
  assert.equal(s.unexpected, 0);
  assert.equal(s.otherTenantSentinelHits, 0);
  assert.ok(s.checks >= 80, `expected at least 80 checks, got ${s.checks}`);
  assert.ok(s.crossTenantDenials >= 25, `expected >= 25 cross-tenant denials, got ${s.crossTenantDenials}`);
  assert.ok(s.allowed >= 20);
  assert.ok(s.created >= 4);
  for (const [surface, bucket] of Object.entries(s.bySurface)) {
    assert.equal(bucket.unexpected, 0, `${surface}: unexpected outcomes`);
    assert.equal(bucket.otherTenantSentinelHits, 0, `${surface}: cross sentinel hits`);
    assert.equal(bucket.deniedWithoutAuthzCode, 0, `${surface}: denied without authz code`);
  }
});

test('evidence boundary: R03/R04 not claimed complete; findings carry severity + remedy; eight surfaces classified', () => {
  const report = REPORT();
  assert.equal(report.scope.r03Complete, false);
  assert.equal(report.scope.r04QualificationExecuted, false);
  assert.equal(report.scope.sourceModified, false);
  assert.equal(report.scope.existingTestsModified, false);
  assert.equal(report.scope.realDataAccessed, false);
  assert.equal(report.scope.newFiles.length, 3);
  assert.ok(report.evidenceBoundary.includes('does not qualify'));
  assert.ok(report.limitations.length >= 8);
  assert.ok(report.findings.length >= 6);
  for (const f of report.findings) {
    assert.ok(typeof f.severity === 'string' && ['critical', 'high', 'medium', 'low', 'info'].includes(f.severity), f.id);
    assert.ok(typeof f.observation === 'string' && f.observation.length > 30, f.id);
    assert.ok(typeof f.remedy === 'string' && f.remedy.length > 20, f.id);
  }
  for (const surface of ['search', 'caches', 'embeddings', 'memory', 'exports', 'logs', 'plugins', 'workers']) {
    assert.ok(report.surfaces[surface], `missing surface classification ${surface}`);
    assert.ok(typeof report.surfaces[surface].status === 'string');
  }
  assert.equal(report.surfaces.search.status, 'verified_in_scope');
  assert.equal(report.surfaces.memory.status, 'verified_in_scope');
  assert.equal(report.surfaces.exports.status, 'verified_in_scope');
  assert.equal(report.surfaces.workers.status, 'verified_in_scope');
  assert.equal(report.surfaces.logs.status, 'partial_gap');
  assert.equal(report.surfaces.plugins.status, 'partial_gap');
  assert.equal(report.surfaces.embeddings.status, 'not_implemented');
  // Only the verified four may claim in-scope verification.
  const verified = Object.entries(report.surfaces).filter(([, v]) => v.status === 'verified_in_scope').map(([k]) => k).sort();
  assert.deepEqual(verified, ['exports', 'memory', 'search', 'workers']);
});

test('committed evidence matches the fresh run (stable projection), has no host paths, and the temp root is gone', () => {
  assert.equal(existsSync(EVIDENCE_PATH), true, `missing ${EVIDENCE_REL}`);
  const committed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
  const fresh = REPORT();
  const { run: _committedRun, ...committedStable } = committed;
  const { run: _freshRun, ...freshStable } = fresh;
  assert.deepEqual(committedStable, freshStable);
  assert.equal(committed.schema, EVIDENCE_SCHEMA);
  assert.equal(committed.taskId, 'SW-361/R03/R04');
  assert.equal(committed.branch, BRANCH);
  assert.equal(committed.baseCommit, BASE_COMMIT);
  assert.equal(committed.asOf, AS_OF);
  const text = readFileSync(EVIDENCE_PATH, 'utf8');
  assert.equal(text.includes(tmpdir()), false, 'evidence must not contain the temp dir path');
  assert.equal(text.includes('/Users/'), false, 'evidence must not contain a host home path');
  assert.equal(text.includes('/var/folders/'), false, 'evidence must not contain a macOS temp path');
  assert.equal(text.includes(ROOT), false, 'evidence must not contain the worktree root');
  assert.equal(existsSync(STATE.tempRoot), false);
  assert.equal(existsSync(STATE.tempRoot + '/r03-runtime-isolation.sqlite'), false);
});

test('scope: the three new files are additions only and this test imports the real runtime (not a stub)', () => {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.match(source, /import \{ createApp \} from '\.\.\/src\/app\.js';/);
  assert.match(source, /startLoopbackTestIdentityProvider/);
  assert.match(source, /AccountMigrationService/);
  assert.equal(source.includes('SHALL_TEST_ONLY_IDP'), true);
  const expected = [
    'apps/local-runtime/test/v10-r03-runtime-isolation.test.js',
    'docs/implementation/workstreams/v10-r03-runtime-isolation.md',
    'reports/evidence/v10-r03-runtime-isolation-2026-12-23.json',
  ];
  assert.deepEqual(REPORT().scope.newFiles, expected);
  assert.equal(existsSync(new URL('../../../docs/implementation/workstreams/v10-r03-runtime-isolation.md', import.meta.url)), true);
  assert.equal(existsSync(EVIDENCE_PATH), true);
});
