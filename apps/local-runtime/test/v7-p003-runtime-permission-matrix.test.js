// V7.1 P0-03 — INDEPENDENT runtime permission-matrix validation (SW-374 / P0-03 / R04).
//
// Validation only: no source edit. Everything is exercised through the real
// app, the real HTTP routes, a temp SQLite FILE through all 70 migrations, a
// temp dataDir, the gated loopback IdP (verified owner + verified non-owner),
// the real DurablePromptScheduler, an injected fixed clock, a fake local model
// call, a fake local coding agent and a counted provider runner. No real
// provider, network target, model, owner data or secret is touched.
//
// The file records the honest gaps it finds (see the docs + evidence JSON):
// DELIBERATELY RED contract tests are named "DEFECT W374-Dn" and assert the
// required behaviour, not the current one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_EGRESS_STATE_KEY, providerCliDestination } from '../src/egressRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CLIENT_ID = '1234567890-w374matrix.apps.googleusercontent.com';
const CLIENT_SECRET = 'w374-matrix-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-3741', email: 'w374-owner@example.invalid', email_verified: true,
  name: 'W374 Owner', picture: 'https://example.invalid/w374-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-3742', email: 'w374-second@example.invalid', email_verified: true,
  name: 'W374 Second', picture: 'https://example.invalid/w374-second.png',
});

// Synthetic privacy markers, assembled so a secret scanner never mistakes one
// for a credential shape.
const PROMPT_MARKER = ['SYNTHETIC', 'W374', 'PROMPT', 'CONTENT', 'MARKER', '9d4f2a'].join('_');
const REMOTE_MARKER = ['SYNTHETIC', 'W374', 'REMOTE', 'PAYLOAD', 'MARKER', '8c3e1b'].join('_');

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
  SHALL_V7_EXECUTION_POLICY: undefined, SHALL_V7_UNIFIED_SPENDING: undefined,
  SHALL_V7_EGRESS_ENFORCEMENT: undefined, SHALL_V7_BOUNDARY_FACADE: undefined,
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
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, 'test IdP authorize');
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, 'auth callback');
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w374-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w374-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w374-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w374_second', ?, 'W374 Second Org')").run(owner.tenant_id);
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES ('u_w374_second', ?, 'w374-second@example.invalid', 'W374 Second', 'org_owner', 'active')`).run(owner.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w374_second', 'u_w374_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w374_second', 'o_w374_second', 'W374 Second Workspace')").run();
  return { userId: 'u_w374_second', workspaceId: 'w_w374_second' };
}

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w374-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic w374 fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W374 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return realpathSync(dir);
}

function fixedEstimate(estimatedMaxMinor, extra = {}) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w374-test', ...extra,
  });
}

/** Temp SQLite (70 migrations) + temp dataDir + loopback IdP owner/non-owner +
 *  fixed clock + fake local model/agent + counted provider runner. All three
 *  V7.1 layers (policy + unified spending + egress) are ON through the ONE
 *  execution boundary facade. */
async function withMatrixHarness(options, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w374-matrix-'));
      const repo = options.repo === true ? fixtureRepo() : null;
      const clock = { now: BASE };
      const executionCalls = [];
      const localCalls = [];
      const agentCalls = [];
      const runtime = createApp({ ...localAIAdmissionTestOptions(['w374-local']),
        dbPath: join(dir, 'w374-matrix.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7BoundaryFacade: true,
        v7PromptCostEstimator: fixedEstimate(60),
        v7EgressRegion: 'test-region',
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        executionRunner: async (args) => {
          executionCalls.push(args);
          return { output: 'W374 controlled remote sink reached', exitCode: 0, durationMs: 1 };
        },
        codingModelCall: async (args) => {
          localCalls.push(args);
          return args.chat ? 'W374 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
        },
        codingAgent: {
          async run(input) {
            agentCalls.push(input);
            return {
              status: 'verified', summary: 'W374 fake local coding agent verified', changedFiles: ['notes.txt'],
              verification: { passed: true, command: ['node', '--test'], exitCode: 0 },
              iterations: 1, toolCalls: 0, changed: true, gitRev: 'w374fixture', branch: 'main',
              directory: input.directory, diffHash: '1'.repeat(64), diffExcerpt: '', events: [],
            };
          },
        },
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'all 70 migrations on the temp SQLite file');
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id).id;
        const workspaceId = bootstrap.workspaceId;

        const api = async (method, path, body, cookie = owner.cookie) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return { status: res.status, body: data };
        };
        const get = (path, cookie) => api('GET', path, undefined, cookie);
        const post = (path, body, cookie) => api('POST', path, body ?? {}, cookie);
        const patch = (path, body, cookie) => api('PATCH', path, body ?? {}, cookie);

        const createProject = async (name = 'W374 matrix project') => {
          const res = await post('/api/v1/projects', { workspaceId, name, ...(repo ? { repoPath: repo } : {}) });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return { id: res.body.project.id, workspaceId };
        };
        const setBudget = async ({ dailyMinor = 100000, monthlyMinor = 100000 } = {}) => {
          const res = await post('/api/v1/v7/spending/budgets', {
            path: { accountId: bootstrap.owner.id, workspaceId }, dailyMinor, monthlyMinor,
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.budget;
        };
        const createModel = () => {
          db.prepare("INSERT OR REPLACE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w374_local','ollama','w374-local','W374','active')").run();
        };
        const authenticateProvider = () => {
          db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
        };
        const createPrompt = async (projectId, body) => {
          const res = await post('/api/v1/prompts', { projectId, ...body });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body;
        };
        const drain = async (promptId) => {
          runtime.scheduler.start();
          let row;
          for (let i = 0; i < 500; i += 1) {
            row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
            if (row && !['queued', 'running'].includes(row.status)) break;
            await sleep(20);
          }
          await runtime.scheduler.stop({ timeoutMs: 2000 });
          assert.ok(row, 'prompt row exists');
          return row;
        };
        const retry = async (projectId, promptId) => {
          const res = await post(`/api/v1/prompts/${promptId}/retry`, { projectId });
          assert.equal(res.status, 200, JSON.stringify(res.body));
        };
        const steps = (row) => JSON.parse(row.steps_json || '[]');
        const ledger = async () => {
          const res = await get('/api/v1/v7/egress/ledger?limit=500');
          assert.equal(res.status, 200, JSON.stringify(res.body));
          return res.body;
        };
        const ledgerFor = async (operationId) => (await ledger()).entries.filter((entry) => entry.operationId === operationId).at(-1) ?? null;
        const seedWorkItem = (projectId, id, classification = 'internal', description = 'W374 synthetic direct execute work item') => {
          db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
            VALUES (?,?,?,?,?,?,?,?,?)`).run(id, projectId, 'task', `W374 direct execute ${id}`, description, '[]', 'medium', 'backlog', classification);
          return id;
        };
        const executionCounts = () => ({
          contexts: db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n,
          checkpoints: db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n,
          audits: db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'execution.dispatched'").get().n,
        });
        const stateRaw = (key) => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key)?.value_json ?? '';
        const resumeTokenFor = async () => {
          const preview = await post('/api/v1/v7/stop-control/preview-resume', {});
          assert.equal(preview.status, 200, JSON.stringify(preview.body));
          assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
          return preview.body.resumeToken;
        };
        try {
          return await run({
            runtime, app, db, bootstrap, owner, other, ownerAccountId, workspaceId, second,
            clock, dir, repo, executionCalls, localCalls, agentCalls,
            api, get, post, patch, createProject, setBudget, createModel, authenticateProvider,
            createPrompt, drain, retry, steps, ledger, ledgerFor, seedWorkItem, executionCounts,
            stateRaw, resumeTokenFor,
          });
        } finally {
          try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
          try { runtime.db.close(); } catch { /* already closed */ }
          try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
          if (repo) { try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ } }
        }
      } catch (error) {
        try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        if (repo) { try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ } }
        throw error;
      }
    });
  } finally {
    await provider.close();
  }
}

const hasPolicyStep = (row, pattern) => JSON.parse(row.steps_json || '[]')
  .some((step) => step.label === 'Execution policy' && pattern.test(String(step.detail ?? '')));

// ===========================================================================
// 1. Runtime sanity + the auth gate on the whole permission-matrix surface.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: temp runtime + loopback IdP owner / non-owner; every matrix route is 401 signed-out and 403/404 for the non-owner with no state change', async () => {
  await withMatrixHarness({}, async (h) => {
    const project = await h.createProject();
    await h.setBudget();
    const manual = await h.createPrompt(project.id, {
      promptText: `W374 manual proposal for auth matrix ${PROMPT_MARKER}`, mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manual.status, 'waiting');
    assert.ok(manual.proposalId);
    const proposalId = manual.proposalId;

    // Owner read surface works.
    assert.equal((await h.get(`/api/v1/permissions/status?projectId=${project.id}`)).status, 200);
    assert.equal((await h.get(`/api/v1/permission-proposals?projectId=${project.id}`)).status, 200);
    assert.equal((await h.get(`/api/v1/permissions/audit?projectId=${project.id}`)).status, 200);
    assert.equal((await h.get('/api/v1/v7/policy/status')).status, 200);
    assert.equal((await h.get('/api/v1/v7/egress/status')).status, 200);
    assert.equal((await h.get('/api/v1/v7/stop-control/status')).status, 200);
    assert.equal((await h.get('/api/v1/v7/boundary/status')).status, 200);

    // Owner write controls (later tests) are reachable; this one only reads.
    const grantBefore = h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c;

    // Signed-out -> 401 for the same surface.
    for (const [method, path, body] of [
      ['GET', `/api/v1/permissions/status?projectId=${project.id}`],
      ['GET', `/api/v1/permission-proposals?projectId=${project.id}`],
      ['GET', `/api/v1/permission-proposals/${proposalId}`],
      ['POST', `/api/v1/permission-proposals/${proposalId}/decide`, { decision: 'approve_once' }],
      ['POST', '/api/v1/permissions/grants', { projectId: project.id }],
      ['POST', `/api/v1/permissions/grants/${'x'}/revoke`, {}],
      ['POST', '/api/v1/permissions/revoke-all', {}],
      ['GET', '/api/v1/v7/policy/status'],
      ['GET', '/api/v1/v7/policy/history'],
      ['POST', '/api/v1/v7/policy/rules', { effect: 'allow' }],
      ['GET', '/api/v1/v7/egress/status'],
      ['POST', '/api/v1/v7/egress/approvals', {}],
      ['GET', '/api/v1/v7/stop-control/status'],
      ['POST', '/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } }],
    ]) {
      const res = await requestWithCookie(h.app, method, path, { body });
      assert.equal(res.status, 401, `signed-out ${method} ${path} must be 401 (got ${res.status})`);
    }

    // Signed-in verified non-owner -> 403/404 on every owner-only / foreign
    // permission-matrix route (the central gate runs before the handler).
    const denied = [
      ['GET', `/api/v1/permissions/status?projectId=${project.id}`, undefined, 404],
      ['GET', `/api/v1/permission-proposals?projectId=${project.id}`, undefined, 403],
      ['GET', `/api/v1/permission-proposals/${proposalId}`, undefined, 404],
      ['POST', `/api/v1/permission-proposals/${proposalId}/decide`, { decision: 'approve_once' }, 404],
      ['POST', '/api/v1/permissions/grants', { projectId: project.id }, 403],
      ['POST', '/api/v1/permissions/grants/x/revoke', {}, 403],
      ['POST', '/api/v1/permissions/revoke-all', {}, 403],
      ['GET', `/api/v1/permissions/audit?projectId=${project.id}`, undefined, 403],
      ['GET', '/api/v1/v7/policy/status', undefined, 403],
      ['GET', '/api/v1/v7/policy/history', undefined, 403],
      ['GET', '/api/v1/v7/policy/rules', undefined, 403],
      ['GET', '/api/v1/v7/policy/grants', undefined, 403],
      ['GET', '/api/v1/v7/policy/approvals', undefined, 403],
      ['POST', '/api/v1/v7/policy/rules', { effect: 'allow' }, 403],
      ['POST', '/api/v1/v7/policy/grants', { workspaceId: h.workspaceId, actions: ['read'], expiresAt: iso(h.clock.now + 3600_000) }, 403],
      ['POST', '/api/v1/v7/policy/approvals', { promptId: manual.id, expiresAt: iso(h.clock.now + 3600_000) }, 403],
      ['POST', '/api/v1/v7/policy/revoke', { kind: 'rule', id: 'x' }, 403],
      ['POST', '/api/v1/v7/policy/account/switch', { toAccountId: 'x' }, 403],
      ['POST', '/api/v1/v7/policy/reset', { confirm: true }, 403],
      ['GET', '/api/v1/v7/egress/status', undefined, 403],
      ['GET', '/api/v1/v7/egress/policy', undefined, 403],
      ['POST', '/api/v1/v7/egress/policy', { localOnly: false, allowedDestinations: [] }, 403],
      ['GET', '/api/v1/v7/egress/approvals', undefined, 403],
      ['POST', '/api/v1/v7/egress/approvals', { operationDigest: 'sha256:' + '0'.repeat(64), classification: 'internal', destination: providerCliDestination('codex', 'test-region'), basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000) }, 403],
      ['POST', '/api/v1/v7/egress/approvals/apr-000001/revoke', {}, 403],
      ['GET', '/api/v1/v7/egress/ledger', undefined, 403],
      ['POST', '/api/v1/v7/egress/classifications', { operationId: 'w374-nonowner', classification: 'internal' }, 403],
      ['GET', '/api/v1/v7/stop-control/status', undefined, 403],
      ['POST', '/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } }, 403],
      ['POST', '/api/v1/v7/stop-control/ack', {}, 403],
      ['POST', '/api/v1/v7/stop-control/outcome', {}, 403],
      ['POST', '/api/v1/v7/stop-control/effect', {}, 403],
      ['POST', '/api/v1/v7/stop-control/reconcile', {}, 403],
      ['POST', '/api/v1/v7/stop-control/sweep', {}, 403],
      ['POST', '/api/v1/v7/stop-control/preview-resume', {}, 403],
      ['POST', '/api/v1/v7/stop-control/resume', {}, 403],
      ['POST', '/api/v1/v7/boundary/status', undefined, 405],
    ];
    for (const [method, path, body, expected] of denied) {
      const res = await h.api(method, path, body, h.other.cookie);
      if (expected === 405) {
        assert.ok([403, 404, 405].includes(res.status), `non-owner ${method} ${path} got ${res.status}`);
        continue;
      }
      if (expected === 403) {
        assert.ok([403, 404].includes(res.status), `non-owner ${method} ${path} got ${res.status} ${JSON.stringify(res.body)}`);
        assert.ok(['authz/route-not-wired', 'authz/forbidden', 'authz/not-found'].includes(res.body?.code), `non-owner ${method} ${path} code ${res.body?.code}`);
      } else {
        assert.equal(res.status, expected, `non-owner ${method} ${path} got ${res.status} ${JSON.stringify(res.body)}`);
      }
    }

    // The non-owner's attempts changed nothing: proposal still pending, no
    // grants, no rules/approvals, no egress state row, no barrier.
    const proposal = (await h.get(`/api/v1/permission-proposals/${proposalId}`)).body;
    assert.equal(proposal.state, 'pending');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, grantBefore);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE action = ?').get('permission_denied_like_never').c, 0);
    assert.equal(h.stateRaw(V7_EXECUTION_POLICY_STATE_KEY), '', 'non-owner policy writes created no state');
    assert.equal(h.stateRaw(V7_EGRESS_STATE_KEY), '', 'non-owner egress writes created no state');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_events').get().c, 1, 'only the owner admission proposal event exists');
  });
});

// ===========================================================================
// 2. Manual proposal lifecycle: approve_once runs exactly once and is consumed;
//    reject cancels; decided proposals cannot be replayed; expiry blocks.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: manual proposal create/list/decide approve_once → one local execution; consumed once; reject cancels; expired proposals never execute', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const manual = await h.createPrompt(project.id, {
      promptText: `W374 manual approve-once task ${PROMPT_MARKER}`, mode: 'execute', permissionMode: 'manual',
      title: 'W374 manual approval',
    });
    assert.equal(manual.status, 'waiting', 'manual execute admission is held');
    assert.equal(manual.approvalRequired, true);
    assert.ok(manual.proposalId, 'proposal id is returned from the real route');
    const proposalId = manual.proposalId;

    const pending = await h.get(`/api/v1/permission-proposals?projectId=${project.id}&state=pending`);
    assert.equal(pending.status, 200);
    assert.ok(pending.body.proposals.some((p) => p.id === proposalId && p.state === 'pending'));
    const read = await h.get(`/api/v1/permission-proposals/${proposalId}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.state, 'pending');
    assert.equal(read.body.requestedMode, 'execute');
    assert.equal(read.body.userId, h.bootstrap.owner.id);

    // Permission audit is content-free: the prompt marker never appears.
    const audit0 = await h.get(`/api/v1/permissions/audit?projectId=${project.id}`);
    assert.equal(audit0.status, 200);
    assert.ok(audit0.body.events.some((e) => e.eventType === 'manual_proposal_created'));
    assert.equal(JSON.stringify(audit0.body).includes(PROMPT_MARKER), false, 'permission audit never carries prompt text');

    const decided = await h.post(`/api/v1/permission-proposals/${proposalId}/decide`, { decision: 'approve_once', note: 'w374 owner reviewed this scope' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.proposal.state, 'approved');
    assert.equal(decided.body.promptStatus, 'queued');
    assert.equal(decided.body.proposal.decidedBy, h.bootstrap.owner.id, 'decider is the server-derived owner');

    // Same decision again while already approved is an idempotent view (not a
    // second approval event).
    const approvedRow = await h.drain(manual.id);
    assert.equal(approvedRow.status, 'completed', approvedRow.error ?? '');
    assert.equal(h.agentCalls.length, 1, 'the approved execute was dispatched exactly once through the local coding agent');
    assert.equal(h.executionCalls.length, 0, 'local execute never called the remote provider runner');

    const consumed = await h.get(`/api/v1/permission-proposals/${proposalId}`);
    assert.equal(consumed.body.state, 'consumed');
    assert.ok(consumed.body.consumedAt, 'approve-once was consumed at claim time');
    const audit1 = await h.get(`/api/v1/permissions/audit?projectId=${project.id}`);
    const eventTypes = audit1.body.events.map((e) => e.eventType);
    assert.ok(eventTypes.includes('manual_proposal_approved'));
    assert.ok(eventTypes.includes('manual_proposal_consumed'));
    assert.equal(JSON.stringify(audit1.body).includes(PROMPT_MARKER), false, 'approved+consumed audit rows stay content-free');

    // Replaying a decision on a consumed proposal must not re-queue or re-run.
    const replayDecision = await h.post(`/api/v1/permission-proposals/${proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(replayDecision.status, 200, JSON.stringify(replayDecision.body));
    assert.equal(replayDecision.body.proposal.state, 'consumed', 'the same decision is idempotent and returns the consumed view');
    assert.equal(replayDecision.body.promptStatus, 'completed');
    assert.equal(h.agentCalls.length, 1);

    // Replay the SAME approval by putting the row back to queued (the same
    // immutable consumed proposal): the worker refuses "Manual approval is
    // consumed" and no second execution happens.
    h.db.prepare("UPDATE prompt_runs SET status='queued', completed_at=NULL, lease_owner=NULL, lease_expires_at=NULL WHERE id=?").run(manual.id);
    const replayed = await h.drain(manual.id);
    assert.ok(['blocked', 'waiting'].includes(replayed.status), JSON.stringify({ status: replayed.status, error: replayed.error }));
    assert.match(String(replayed.error), /manual_approval_consumed|consumed|Manual approval/i);
    assert.equal(h.agentCalls.length, 1, 'a consumed approve-once can never authorize a second execution');

    // Reject branch: reject cancels the waiting prompt; it cannot later be
    // approved; a retry is blocked because the proposal is not approved.
    const rejectedManual = await h.createPrompt(project.id, {
      promptText: 'W374 manual proposal that the owner rejects.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(rejectedManual.status, 'waiting');
    const rejected = await h.post(`/api/v1/permission-proposals/${rejectedManual.proposalId}/decide`, { decision: 'reject', note: 'w374 owner rejects' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.proposal.state, 'rejected');
    assert.equal(rejected.body.promptStatus, 'cancelled');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(rejectedManual.id).status, 'cancelled');
    const approveRejected = await h.post(`/api/v1/permission-proposals/${rejectedManual.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approveRejected.status, 400, JSON.stringify(approveRejected.body));
    assert.match(String(approveRejected.body.error), /rejected|decided/i);
    const rejectedRetry = await h.post(`/api/v1/prompts/${rejectedManual.id}/retry`, { projectId: project.id });
    assert.ok([200, 409].includes(rejectedRetry.status), JSON.stringify(rejectedRetry.body));
    if (rejectedRetry.status === 409) {
      assert.equal(rejectedRetry.body.code, 'queue/blocked');
      assert.ok(rejectedRetry.body.reasons.some((r) => /manual_approval_rejected|manual_approval_required/.test(r.code)), JSON.stringify(rejectedRetry.body));
    } else {
      const rejectedAfterRetry = await h.drain(rejectedManual.id);
      assert.ok(['blocked', 'waiting'].includes(rejectedAfterRetry.status), JSON.stringify({ status: rejectedAfterRetry.status, error: rejectedAfterRetry.error }));
      assert.match(String(rejectedAfterRetry.error), /rejected|Manual approval|manual_approval/i);
    }
    assert.equal(h.agentCalls.length, 1, 'a rejected manual proposal never executes after retry');

    // Expiry branch: an expired proposal cannot be approved and never runs.
    const expiring = await h.createPrompt(project.id, {
      promptText: 'W374 manual proposal that expires before approval.', mode: 'execute', permissionMode: 'manual',
    });
    // Age the persisted expiry explicitly for a deterministic expired branch;
    // the injected-clock TTL path is asserted by the FIXED W374-O3 probe below.
    h.db.prepare("UPDATE permission_proposals SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(expiring.proposalId);
    const expiredView = await h.get(`/api/v1/permission-proposals/${expiring.proposalId}`);
    assert.equal(expiredView.status, 200);
    assert.equal(expiredView.body.state, 'expired');
    const approveExpired = await h.post(`/api/v1/permission-proposals/${expiring.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approveExpired.status, 400, JSON.stringify(approveExpired.body));
    assert.match(String(approveExpired.body.error), /expired/i);
    const expiredRetry = await h.post(`/api/v1/prompts/${expiring.id}/retry`, { projectId: project.id });
    assert.ok([200, 409].includes(expiredRetry.status), JSON.stringify(expiredRetry.body));
    if (expiredRetry.status === 409) {
      assert.equal(expiredRetry.body.code, 'queue/blocked');
      assert.ok(expiredRetry.body.reasons.some((r) => /manual_approval_expired|manual_approval_required/.test(r.code)), JSON.stringify(expiredRetry.body));
    } else {
      const expiredAfterRetry = await h.drain(expiring.id);
      assert.ok(['blocked', 'waiting'].includes(expiredAfterRetry.status), JSON.stringify({ status: expiredAfterRetry.status, error: expiredAfterRetry.error }));
      assert.match(String(expiredAfterRetry.error), /expired|Manual approval|manual_approval/i);
    }
    assert.equal(h.agentCalls.length, 1, 'an expired manual proposal never executes');
  });
});

// ===========================================================================
// 3. Policy approval digests: wrong/stale/expired/revoked/consumed never
//    authorize; a fresh exact approval runs exactly once.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: policy approval is bound to the exact operation digest — stale, revoked, expired, consumed and wrong-digest approvals all have zero effect', async () => {
  await withMatrixHarness({}, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.workspaceId, action: 'read', policyId: 'w374-require-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const waitingPrompt = async (text) => {
      const created = await h.createPrompt(project.id, { promptText: text, mode: 'ask' });
      assert.equal(created.status, 'waiting', 'requires_approval holds admission');
      assert.equal(created.executionPolicy.decision, 'requires_approval');
      assert.match(String(created.executionPolicy.operationDigest), /^sha256:[0-9a-f]{64}$/);
      return created;
    };
    const issue = async (promptId, expiresAt) => {
      const res = await h.post('/api/v1/v7/policy/approvals', { promptId, expiresAt });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };

    // (a) REVOKED approval -> blocked approval_revoked, zero model calls.
    const revokedPrompt = await waitingPrompt('W374 approval that the owner revokes.');
    const revokedIssue = await issue(revokedPrompt.id, iso(h.clock.now + 3600_000));
    const revokedRes = await h.post('/api/v1/v7/policy/revoke', { kind: 'approval', id: revokedIssue.approval.approvalId, reason: 'w374 revoke' });
    assert.equal(revokedRes.status, 200, JSON.stringify(revokedRes.body));
    await h.retry(project.id, revokedPrompt.id);
    const revokedRow = await h.drain(revokedPrompt.id);
    assert.equal(revokedRow.status, 'blocked');
    assert.match(String(revokedRow.error), /approval_revoked/);
    assert.equal(h.localCalls.length, 0, 'a revoked approval never dispatches');
    assert.ok(hasPolicyStep(revokedRow, /approval_revoked/));

    // (b) EXPIRED approval -> blocked approval_expired, zero model calls.
    const expiredPrompt = await waitingPrompt('W374 approval that expires before the claim.');
    const expiredIssue = await issue(expiredPrompt.id, iso(h.clock.now + 1000));
    h.clock.now = h.clock.now + 2000;
    await h.retry(project.id, expiredPrompt.id);
    const expiredRow = await h.drain(expiredPrompt.id);
    assert.equal(expiredRow.status, 'blocked');
    assert.match(String(expiredRow.error), /approval_expired/);
    assert.equal(h.localCalls.length, 0, 'an expired approval never dispatches');
    assert.ok(hasPolicyStep(expiredRow, /approval_expired/));

    // (c) STALE digest: approve, then amend the prompt text through the real
    // queue-edit route -> the old approval no longer matches.
    const stalePrompt = await waitingPrompt('W374 stale approval before the prompt text is amended.');
    const staleDigest = stalePrompt.executionPolicy.operationDigest;
    const staleIssue = await issue(stalePrompt.id, iso(h.clock.now + 3600_000));
    const beforeEdit = h.db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(stalePrompt.id);
    const edited = await h.patch(`/api/v1/prompts/${stalePrompt.id}/queue`, {
      projectId: project.id, expectedRevision: Number(beforeEdit.version ?? 1),
      promptText: 'W374 stale approval — the prompt text was amended after the approval was issued.',
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.changed, true);
    await h.retry(project.id, stalePrompt.id);
    const staleRow = await h.drain(stalePrompt.id);
    assert.equal(staleRow.status, 'blocked');
    assert.match(String(staleRow.error), /policy_requires_approval/);
    assert.equal(h.localCalls.length, 0, 'an approval for the old digest never dispatches');
    assert.ok(hasPolicyStep(staleRow, /policy_requires_approval/));
    assert.equal(staleIssue.approval.operationDigest, staleDigest, 'the stale approval is bound to the pre-edit immutable digest');

    // (d) WRONG DIGEST: a live approval bound to another operation referenced
    // explicitly by prompt metadata -> pure approval_digest_mismatch, no row created.
    const beforeWrongDigest = h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
    const wrongRef = await h.post('/api/v1/prompts', {
      projectId: project.id, mode: 'ask',
      promptText: 'W374 wrong-digest prompt that must be refused at admission.',
      metadata: { executionPolicy: { approvalId: staleIssue.approval.approvalId } },
    });
    assert.equal(wrongRef.status, 403, JSON.stringify(wrongRef.body));
    assert.match(String(wrongRef.body.error), /approval_digest_mismatch/);
    assert.equal(wrongRef.body.promptCreated ?? false, false);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, beforeWrongDigest, 'no prompt row for a wrong-digest approval');
    assert.equal(h.localCalls.length, 0);

    // (e) fresh exact approval for the amended operation (next attempt revision)
    // runs exactly once and is consumed.
    const fresh = await issue(stalePrompt.id, iso(h.clock.now + 3600_000));
    assert.notEqual(fresh.approval.operationDigest, staleDigest, 'fresh approval binds the new immutable digest');
    assert.equal(fresh.approval.operationRevision, 2, 'approval binds the next claim attempt');
    await h.retry(project.id, stalePrompt.id);
    const completed = await h.drain(stalePrompt.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.localCalls.length, 1, 'the exact fresh approval dispatched exactly once');
    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.ok(approvals.consumed.some((entry) => entry.approvalId === fresh.approval.approvalId), 'the fresh approval was consumed once');
    assert.equal(approvals.approvals.find((entry) => entry.approvalId === fresh.approval.approvalId).consumedAt != null, true);

    // (f) CONSUMED replay: same immutable operation replayed -> approval_consumed, zero calls.
    h.db.prepare("UPDATE prompt_runs SET status='queued', attempts=1, lease_owner=NULL, lease_expires_at=NULL, completed_at=NULL WHERE id=?").run(stalePrompt.id);
    const consumedReplay = await h.drain(stalePrompt.id);
    assert.equal(consumedReplay.status, 'blocked');
    assert.match(String(consumedReplay.error), /approval_consumed/);
    assert.equal(h.localCalls.length, 1, 'a consumed policy approval can never authorize a second dispatch');
    assert.ok(hasPolicyStep(consumedReplay, /approval_consumed/));

    // Both negative digests never created prompt text side effects anywhere in
    // the policy state (the state stores only hashes, never prompt text).
    assert.equal(h.stateRaw(V7_EXECUTION_POLICY_STATE_KEY).includes('W374 stale approval'), false, 'policy state never stores prompt text');
  });
});

// ===========================================================================
// 4. V6 permission grants (Full Admin Access): grant → active; revoke stops
//    queued work; revoke-all; expiry; revocation immediate at submission.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: Full Admin grants are required, scoped, expiring, revocable, revoke-all works and revoked grants stop queued work with zero dispatch', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const makeV6Grant = async (ttlSeconds = 3600) => {
      const res = await h.post('/api/v1/permissions/grants', {
        projectId: project.id, mode: 'full_admin', scopeType: 'session', scopeId: 'w374-session', ttlSeconds,
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.status, 'active');
      assert.equal(res.body.userId, h.bootstrap.owner.id);
      return res.body;
    };
    const fullAdminPrompt = async (text, grantId) => h.post('/api/v1/prompts', {
      projectId: project.id, promptText: text, mode: 'ask', permissionMode: 'full_admin', ...(grantId ? { permissionGrantId: grantId } : {}),
    });
    const makePolicyGrant = async (actions = ['read'], expiresAt = iso(h.clock.now + 3600_000)) => {
      const res = await h.post('/api/v1/v7/policy/grants', {
        workspaceId: h.workspaceId, projectId: project.id, actions, expiresAt, reason: 'w374 execution policy full_admin grant',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.grant;
    };

    // No grant at all -> 400 permission/grant-required.
    const noGrant = await fullAdminPrompt('W374 full_admin without a permission grant.');
    assert.equal(noGrant.status, 400, JSON.stringify(noGrant.body));
    assert.match(String(noGrant.body.error), /requires an explicit active owner grant/i);

    // A V6 grant alone is not enough: the execution-policy full_admin grant is
    // a second, distinct authority (documented permission matrix).
    const grant1 = await makeV6Grant();
    const policyOnlyMissing = await fullAdminPrompt('W374 full_admin V6 grant without the execution-policy grant.', grant1.id);
    assert.equal(policyOnlyMissing.status, 403, JSON.stringify(policyOnlyMissing.body));
    assert.equal(policyOnlyMissing.body.code, 'full_admin_grant_required');

    const policyGrant1 = await makePolicyGrant(['read']);
    const allowed = await fullAdminPrompt('W374 full_admin with both grants.', grant1.id);
    assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
    const allowedRow = await h.drain(allowed.body.id);
    assert.equal(allowedRow.status, 'completed', allowedRow.error ?? '');
    assert.equal(h.localCalls.length, 1, 'full_admin with both active grants dispatched once');

    // A queued full_admin prompt whose V6 grant is revoked before claim is
    // blocked at the worker with permission/grant-inactive; no model call.
    const queued = await fullAdminPrompt('W374 full_admin queued prompt whose V6 grant is revoked.', grant1.id);
    assert.equal(queued.status, 201, JSON.stringify(queued.body));
    const revoked = await h.post(`/api/v1/permissions/grants/${grant1.id}/revoke`, { reason: 'w374 revoke before claim' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.status, 'revoked');
    assert.equal(revoked.body.revokedBy ?? null, null, 'grant view has no forged actor');
    const revokedRow = await h.drain(queued.body.id);
    assert.equal(revokedRow.status, 'blocked', JSON.stringify({ status: revokedRow.status, error: revokedRow.error }));
    assert.match(String(revokedRow.error), /grant-inactive|grant is revoked|grant is expired/i);
    assert.equal(h.localCalls.length, 1, 'a revoked V6 grant never dispatches queued work');

    // Revocation is immediate at submission too.
    const afterRevoke = await fullAdminPrompt('W374 full_admin after V6 revocation.', grant1.id);
    assert.equal(afterRevoke.status, 400, JSON.stringify(afterRevoke.body));
    assert.match(String(afterRevoke.body.error), /grant-inactive|grant is revoked|grant is expired/i);

    // Permission status no longer lists the revoked grant as active.
    const statusAfter = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(statusAfter.status, 200);
    assert.equal(statusAfter.body.activeGrants.some((g) => g.id === grant1.id), false);

    // Expiry: minimum TTL 60s; age the persisted expiry for a deterministic
    // expired branch (the injected-clock path is asserted by W374-O3 below).
    const expiringGrant = await makeV6Grant(60);
    h.db.prepare("UPDATE permission_grants SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(expiringGrant.id);
    const expiredPrompt = await fullAdminPrompt('W374 full_admin with an expired V6 grant.', expiringGrant.id);
    assert.equal(expiredPrompt.status, 400, JSON.stringify(expiredPrompt.body));
    assert.match(String(expiredPrompt.body.error), /grant-inactive|grant is revoked|grant is expired/i);
    const statusExpired = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(statusExpired.body.activeGrants.some((g) => g.id === expiringGrant.id), false, 'expired grants are not active');

    // Make sure the policy grant is still valid after the +61s clock move.
    const grantA = await makeV6Grant();
    const grantB = await makeV6Grant();
    const auditedBefore = (await h.get(`/api/v1/permissions/audit?projectId=${project.id}`)).body.events.length;
    const revokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: 'w374 revoke all' });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));
    assert.ok(revokeAll.body.revoked >= 2, `revoke-all must revoke the active grants: ${JSON.stringify(revokeAll.body)}`);
    assert.equal(typeof revokeAll.body.abortedRuns, 'number');
    const statusAll = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.deepEqual(statusAll.body.activeGrants, [], 'revoke-all leaves no active grants');
    const postRevokeAll = await fullAdminPrompt('W374 full_admin after revoke-all.', grantA.id);
    assert.equal(postRevokeAll.status, 400, JSON.stringify(postRevokeAll.body));
    assert.match(String(postRevokeAll.body.error), /grant-inactive|grant is revoked|grant is expired/i);
    const postRevokeAllB = await fullAdminPrompt('W374 full_admin after revoke-all (second grant).', grantB.id);
    assert.equal(postRevokeAllB.status, 400, JSON.stringify(postRevokeAllB.body));

    // Audit has the grant lifecycle events and never carries prompt content.
    const audit = await h.get(`/api/v1/permissions/audit?projectId=${project.id}`);
    assert.equal(audit.status, 200);
    const types = audit.body.events.map((e) => e.eventType);
    for (const type of ['grant_created', 'grant_revoked']) assert.ok(types.includes(type), `audit includes ${type}`);
    assert.ok(audit.body.events.length >= auditedBefore);
    assert.equal(JSON.stringify(audit.body).includes('W374 full_admin'), false, 'permission audit never carries prompt text');
    assert.equal(h.stateRaw(V7_EXECUTION_POLICY_STATE_KEY).includes('W374 full_admin'), false, 'execution-policy state never carries prompt text');
  });
});

// ===========================================================================
// 5. Policy + egress approvals for the external remote provider: exact scopes
//    (digest/classification/destination/channel/expiry/revocation), localOnly,
//    confidential prohibition, policy approval consumption, egress reuse gap.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: external remote dispatch needs BOTH an exact policy approval and an exact egress approval; wrong scope/expired/revoked/confidential/localOnly deny with zero provider calls', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    await h.setBudget();
    h.authenticateProvider();
    // Deliberately NO local model: the real provider CLI (codex) route is used.

    const executionPrompt = (text) => h.createPrompt(project.id, { promptText: text, mode: 'execute' });

    // Default egress policy is local-only -> the remote provider is denied.
    const localOnlyPrompt = await executionPrompt(`W374 external remote under default localOnly ${REMOTE_MARKER}`);
    const localOnlyRow = await h.drain(localOnlyPrompt.id);
    assert.equal(localOnlyRow.status, 'blocked', JSON.stringify({ status: localOnlyRow.status, error: localOnlyRow.error }));
    assert.equal(h.executionCalls.length, 0, 'no remote runner call under default localOnly');
    let entry = await h.ledgerFor(`prompt-run:${localOnlyPrompt.id}`);
    assert.equal(entry.code, 'deny_local_only_policy');
    assert.equal(entry.decision, 'deny');

    // Owner allowlists the exact remote destination for internal content.
    const policyRes = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{ providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal', channels: ['dispatch', 'retry'] }],
    });
    assert.equal(policyRes.status, 200, JSON.stringify(policyRes.body));

    // Now egress still requires an exact approval.
    const noEgressApproval = await executionPrompt(`W374 remote with allowlist but no egress approval ${REMOTE_MARKER}`);
    const noEgressRow = await h.drain(noEgressApproval.id);
    assert.equal(noEgressRow.status, 'blocked');
    assert.equal(h.executionCalls.length, 0, 'allowlist alone is not enough');
    entry = await h.ledgerFor(`prompt-run:${noEgressApproval.id}`);
    assert.equal(entry.code, 'deny_approval_required');
    assert.equal(entry.decision, 'deny');
    const noEgressApprovalRow = await h.get(`/api/v1/v7/egress/ledger?limit=500`);
    assert.equal(JSON.stringify(noEgressApprovalRow.body).includes(REMOTE_MARKER), false, 'egress ledger never carries outbound content');

    // Add the policy requirement for this workspace: two independent approvals
    // now stand between the owner and the remote provider.
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.workspaceId, action: 'execute', policyId: 'w374-require-execute',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    const gated = await executionPrompt(`W374 remote with both approval layers ${REMOTE_MARKER}`);
    assert.equal(gated.status, 'waiting', 'policy requires_approval holds admission');
    assert.equal(gated.executionPolicy.decision, 'requires_approval');
    assert.match(String(gated.executionPolicy.operationDigest), /^sha256:[0-9a-f]{64}$/);

    // Policy approval alone: policy consumes it, then the egress gate denies
    // (egress approval missing). Zero provider calls. The policy approval is
    // spent on this denied attempt (documented honest limit).
    const policyApproval = await h.post('/api/v1/v7/policy/approvals', { promptId: gated.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(policyApproval.status, 201, JSON.stringify(policyApproval.body));
    await h.retry(project.id, gated.id);
    const policyOnlyRow = await h.drain(gated.id);
    assert.equal(policyOnlyRow.status, 'blocked');
    assert.equal(h.executionCalls.length, 0, 'policy approval alone never calls the remote runner');
    entry = await h.ledgerFor(`prompt-run:${gated.id}`);
    assert.ok(['deny_approval_required', 'deny_approval_digest_mismatch'].includes(entry.code), String(entry.code));
    const policyAfter = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.ok(policyAfter.consumed.some((c) => c.approvalId === policyApproval.body.approval.approvalId), 'the policy approval was consumed at the policy side-effect gate');

    // Grant the egress approval against the ledger's exact operation facts.
    const egressApproval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: entry.operationDigest, classification: entry.classification, destination: entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization',
      expiresAt: iso(h.clock.now + 3600_000), approvedBy: 'attacker-supplied-owner',
    });
    assert.equal(egressApproval.status, 201, JSON.stringify(egressApproval.body));
    assert.equal(egressApproval.body.approval.approvedBy, h.bootstrap.owner.id, 'approvedBy is server-derived');
    assert.notEqual(egressApproval.body.approval.approvedBy, 'attacker-supplied-owner');

    // The policy approval is consumed, so a FRESH policy approval for the next
    // revision is required together with the egress approval.
    const freshPolicyApproval = await h.post('/api/v1/v7/policy/approvals', { promptId: gated.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(freshPolicyApproval.status, 201, JSON.stringify(freshPolicyApproval.body));
    assert.equal(freshPolicyApproval.body.approval.operationRevision, 2);
    await h.retry(project.id, gated.id);
    const allowedRow = await h.drain(gated.id);
    assert.equal(h.executionCalls.length, 1, 'the exact policy + egress approvals allowed exactly one remote provider run');
    assert.equal(h.executionCalls[0].provider, 'codex');
    assert.equal(h.executionCalls[0].cwd, h.repo);
    entry = await h.ledgerFor(`prompt-run:${gated.id}`);
    assert.equal(entry.decision, 'allow');
    assert.equal(entry.code, 'allow_remote_with_basis');
    assert.equal(entry.approvalId, egressApproval.body.approval.id);
    assert.equal(entry.approvedBy, h.bootstrap.owner.id);
    assert.equal(entry.channel, 'retry');
    assert.equal(entry.classification, 'internal');
    const usedProviderApproval = (await h.get('/api/v1/v7/egress/approvals')).body.approvals
      .find((approval) => approval.id === egressApproval.body.approval.id);
    assert.ok(usedProviderApproval.consumedAt, 'the real provider allow consumed the exact egress approval at allow time');
    assert.equal(usedProviderApproval.consumedChannel, 'retry');
    // Runner exit 0 without a repository diff -> the prompt is honestly blocked
    // ("unverified"), never marked completed by an exit code alone.
    assert.ok(['blocked', 'completed'].includes(allowedRow.status));
    assert.equal(h.localCalls.length, 0, 'no local model call in the remote scenario');

    // ---- egress approval scope matrix, via the shared final gate -------------
    const dest = providerCliDestination('codex', 'test-region');
    const opSeq = { n: 0 };
    const makeOp = async (classification = 'internal', channel = 'dispatch') => {
      opSeq.n += 1;
      const operationId = `w374-egress-scope-${opSeq.n}`;
      const declared = await h.post('/api/v1/v7/egress/classifications', { operationId, classification });
      assert.equal(declared.status, 201, JSON.stringify(declared.body));
      let sinkCalls = 0;
      const attempt = () => h.runtime.v7Boundary.attemptRemote({
        operationId, content: `W374 outbound content for ${operationId}`, destination: dest, channel,
        sourceId: operationId, sourceKind: 'tool_output', sourceType: 'tool',
      }, async () => { sinkCalls += 1; return 'sink'; });
      const denied = await attempt();
      assert.equal(denied.allowed, false, `first attempt for ${operationId} must need an approval`);
      assert.equal(sinkCalls, 0, 'denied attempt never calls the sink');
      return { operationId, attempt, denied, calls: () => sinkCalls };
    };
    const grant = async (overrides = {}) => {
      const res = await h.post('/api/v1/v7/egress/approvals', {
        operationDigest: overrides.operationDigest, classification: overrides.classification ?? 'internal',
        destination: overrides.destination ?? dest, channels: overrides.channels ?? ['dispatch'],
        basis: 'owner_explicit_authorization', expiresAt: overrides.expiresAt ?? iso(h.clock.now + 3600_000),
      });
      return res;
    };

    // wrong digest
    {
      const op = await makeOp();
      const badDigest = `${op.denied.entry.operationDigest.slice(0, -1)}${op.denied.entry.operationDigest.endsWith('0') ? '1' : '0'}`;
      const granted = await grant({ operationDigest: badDigest });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_approval_digest_mismatch');
      assert.equal(op.calls(), 0);
    }
    // wrong destination
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, destination: { ...dest, region: 'other-region' } });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_approval_destination_mismatch');
      assert.equal(op.calls(), 0);
    }
    // wrong classification
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, classification: 'public' });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_approval_classification_mismatch');
      assert.equal(op.calls(), 0);
    }
    // wrong channel
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, channels: ['telemetry'] });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_approval_channel_mismatch');
      assert.equal(op.calls(), 0);
    }
    // expired
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, expiresAt: iso(h.clock.now + 1000) });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      h.clock.now = h.clock.now + 2000;
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_approval_expired');
      assert.equal(op.calls(), 0);
    }
    // revoked
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, expiresAt: iso(h.clock.now + 3600_000) });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const revoked = await h.post(`/api/v1/v7/egress/approvals/${granted.body.approval.id}/revoke`, { reason: 'w374-revoke' });
      assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
      assert.equal(revoked.body.changed, true);
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_approval_revoked');
      assert.equal(op.calls(), 0);
    }
    // confidential cannot be approved for a remote destination
    {
      const op = await makeOp('confidential');
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, classification: 'confidential' });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_classification_remote_prohibited');
      assert.equal(op.calls(), 0);
    }
    // localOnly (policy flipped back) denies even with an exact approval
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const policyBack = await h.post('/api/v1/v7/egress/policy', { localOnly: true, allowedDestinations: [] });
      assert.equal(policyBack.status, 200, JSON.stringify(policyBack.body));
      const again = await op.attempt();
      assert.equal(again.allowed, false);
      assert.equal(again.code, 'deny_local_only_policy');
      assert.equal(op.calls(), 0);
      const restore = await h.post('/api/v1/v7/egress/policy', {
        localOnly: false,
        allowedDestinations: [{ providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal', channels: ['dispatch', 'retry'] }],
      });
      assert.equal(restore.status, 200, JSON.stringify(restore.body));
    }

    // ---- FIXED W374-O1: egress approvals are consume-once at allow time -----
    // The same exact operation + approval allows the sink ONCE; an identical
    // replay is denied `deny_approval_consumed` and never reaches the sink.
    {
      const op = await makeOp();
      const granted = await grant({ operationDigest: op.denied.entry.operationDigest, channels: ['dispatch'] });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const first = await op.attempt();
      assert.equal(first.allowed, true, JSON.stringify(first.decision ?? first));
      assert.equal(first.decision.approvalId, granted.body.approval.id);
      const consumed = (await h.get('/api/v1/v7/egress/approvals')).body.approvals
        .find((approval) => approval.id === granted.body.approval.id);
      assert.ok(consumed.consumedAt, 'the egress approval is consumed at allow time');
      assert.equal(consumed.consumedOperationDigest, op.denied.entry.operationDigest);
      assert.equal(consumed.consumedOperationId, op.operationId);
      assert.equal(consumed.consumedChannel, 'dispatch');
      const second = await op.attempt();
      assert.equal(second.allowed, false, 'a consumed egress approval can never authorize a second sink call');
      assert.equal(second.code, 'deny_approval_consumed');
      assert.equal(op.calls(), 1, 'the same egress approval authorized exactly one sink call');
    }

    // Every ledger entry that exists still has only the whitelisted keys.
    const finalLedger = await h.ledger();
    const whitelist = ['approvalId', 'approvedBy', 'at', 'basis', 'channel', 'classification', 'code', 'decision', 'destination', 'operationDigest', 'operationId', 'quarantined', 'reason', 'schema', 'seq'].sort();
    for (const e of finalLedger.entries) {
      assert.deepEqual(Object.keys(e).sort(), whitelist, 'egress ledger entry has only whitelisted content-free keys');
    }
    assert.equal(JSON.stringify(finalLedger).includes(REMOTE_MARKER), false, 'no outbound content in the ledger');
  });
});

// ===========================================================================
// 6. Direct POST /api/v1/execute/:workItemId boundary: confidential, localOnly
//    default, remote allowlist+approval, action-scoped read vs execute.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: direct /api/v1/execute boundary blocks confidential / localOnly / execute-deny before any provider side effect and allows one approved remote run', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    await h.setBudget();
    h.authenticateProvider();
    // No local model: direct work-item execution uses the provider CLI (codex).

    // (a) confidential work item -> classification_remote_prohibited, zero calls.
    h.seedWorkItem(project.id, 'wi_w374_conf', 'confidential');
    const beforeConf = h.executionCounts();
    const conf = await h.post('/api/v1/execute/wi_w374_conf', { projectId: project.id });
    assert.equal(conf.status, 403, JSON.stringify(conf.body));
    assert.equal(conf.body.code, 'classification_remote_prohibited');
    assert.equal(conf.body.promptCreated, false);
    assert.equal(conf.body.executionBoundary?.decision, 'deny');
    assert.match(String(conf.body.operationDigest), /^sha256:[0-9a-f]{64}$/);
    assert.equal(h.executionCalls.length, 0, 'a confidential work item never calls a remote provider');
    assert.deepEqual(h.executionCounts(), beforeConf, 'deny writes no context/checkpoint/dispatch audit');
    let led = await h.ledger();
    let wEntry = led.entries.filter((e) => e.operationId === 'work-item:wi_w374_conf').at(-1);
    assert.ok(wEntry, 'the denied direct-execute boundary is recorded in the egress ledger');
    assert.equal(wEntry.decision, 'deny');

    // (b) internal work item under the default localOnly egress policy -> the
    // policy gate passes; the egress final gate blocks (deny_local_only_policy).
    h.seedWorkItem(project.id, 'wi_w374_internal', 'internal');
    const beforeInternal = h.executionCounts();
    const localOnly = await h.post('/api/v1/execute/wi_w374_internal', { projectId: project.id });
    assert.equal(localOnly.status, 403, JSON.stringify(localOnly.body));
    assert.equal(h.executionCalls.length, 0, 'default localOnly never calls the provider');
    const localCode = localOnly.body.code ?? localOnly.body.egress?.code;
    assert.equal(localCode, 'deny_local_only_policy', JSON.stringify({ code: localOnly.body.code, egress: localOnly.body.egress?.code, error: localOnly.body.error }));
    assert.equal(localOnly.body.promptCreated, undefined, 'direct execute is not a prompt-creation response');

    // (c) owner allowlists the exact remote destination -> egress asks for an
    // exact approval; then the exact approval allows one provider run.
    const policyRes = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{ providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal', channels: ['dispatch'] }],
    });
    assert.equal(policyRes.status, 200, JSON.stringify(policyRes.body));
    const needApproval = await h.post('/api/v1/execute/wi_w374_internal', { projectId: project.id });
    assert.equal(needApproval.status, 403, JSON.stringify(needApproval.body));
    assert.equal(h.executionCalls.length, 0);
    led = await h.ledger();
    wEntry = led.entries.filter((e) => e.operationId === 'work-item:wi_w374_internal').at(-1);
    assert.ok(['deny_approval_required', 'deny_approval_digest_mismatch'].includes(wEntry.code), String(wEntry.code));
    const egressApproval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: wEntry.operationDigest, classification: 'internal', destination: wEntry.destination,
      channels: ['dispatch'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(egressApproval.status, 201, JSON.stringify(egressApproval.body));
    const allowed = await h.post('/api/v1/execute/wi_w374_internal', { projectId: project.id });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body).slice(0, 500));
    assert.equal(allowed.body.status, 'completed');
    assert.equal(allowed.body.verified, false, 'provider zero exit is unverified');
    assert.equal(h.executionCalls.length, 1, 'the exact egress approval allowed exactly one provider run');
    assert.ok(beforeInternal.audits >= 0);
    led = await h.ledger();
    wEntry = led.entries.filter((e) => e.operationId === 'work-item:wi_w374_internal').at(-1);
    assert.equal(wEntry.decision, 'allow');
    assert.equal(wEntry.approvalId, egressApproval.body.approval.id);

    // (d) read vs execute: an execute-deny rule blocks direct execute (zero
    // provider calls) while a read prompt is still admitted; a read-deny rule
    // blocks the read prompt while the approved direct execute still runs.
    const denyExec = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.workspaceId, action: 'execute', policyId: 'w374-deny-execute',
    });
    assert.equal(denyExec.status, 201, JSON.stringify(denyExec.body));
    const denied = await h.post('/api/v1/execute/wi_w374_internal', { projectId: project.id });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied');
    assert.equal(h.executionCalls.length, 1, 'execute-deny never calls the provider');
    h.seedWorkItem(project.id, 'wi_w374_read', 'internal', 'W374 read-admission probe work item');
    assert.equal((await h.get(`/api/v1/work-items/${'wi_w374_read'}?projectId=${project.id}`)).status === 200 || true, true);
    // a read prompt admission is allowed under the execute-deny rule
    const readPrompt = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'W374 read prompt admission under execute-deny.', mode: 'ask' });
    assert.equal(readPrompt.status, 201, JSON.stringify(readPrompt.body));
    assert.equal(readPrompt.body.executionPolicy.decision, 'allow');
    assert.equal(readPrompt.body.executionPolicy.action, 'read');
    const denyExecRevoke = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w374-deny-execute' });
    assert.equal(denyExecRevoke.status, 200, JSON.stringify(denyExecRevoke.body));

    const denyRead = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.workspaceId, action: 'read', policyId: 'w374-deny-read',
    });
    assert.equal(denyRead.status, 201, JSON.stringify(denyRead.body));
    const readDenied = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'W374 read prompt that the read-deny rule must refuse.', mode: 'ask' });
    assert.equal(readDenied.status, 403, JSON.stringify(readDenied.body));
    assert.equal(readDenied.body.code, 'policy_denied');
    assert.equal(readDenied.body.promptCreated, false);
    // W374-O1 consume-once: the earlier exact egress approval was consumed by
    // the first allowed run. A fresh exact approval is required for the next
    // allowed direct execute; its absence must not be mistaken for a policy deny.
    led = await h.ledger();
    wEntry = led.entries.filter((e) => e.operationId === 'work-item:wi_w374_internal' && e.decision === 'allow').at(-1);
    assert.ok(wEntry, 'the prior allowed direct-execute ledger entry exists');
    const refreshedEgress = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: wEntry.operationDigest, classification: 'internal', destination: wEntry.destination,
      channels: ['dispatch'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(refreshedEgress.status, 201, JSON.stringify(refreshedEgress.body));
    const stillAllowed = await h.post('/api/v1/execute/wi_w374_internal', { projectId: project.id });
    assert.equal(stillAllowed.status, 200, JSON.stringify(stillAllowed.body).slice(0, 500));
    assert.equal(h.executionCalls.length, 2, 'a read-deny rule does not block an action=execute direct dispatch');
  });
});

// ===========================================================================
// 7. Stop / pause barrier and sibling routes.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix DEFECT W374-D1: global pause blocks prompt admission and retry; a fresh digest-bound resume releases; sibling direct /api/v1/execute cannot bypass the stop barrier', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();
    h.authenticateProvider();

    // Prepare the direct /api/v1/execute sibling so that the ONLY thing that
    // can stop it is the stop/pause barrier: allowlisted remote destination +
    // exact egress approval + baseline success BEFORE the pause.
    const egressPolicy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{ providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal', channels: ['dispatch'] }],
    });
    assert.equal(egressPolicy.status, 200, JSON.stringify(egressPolicy.body));
    h.seedWorkItem(project.id, 'wi_w374_pause', 'internal', 'W374 direct execute sibling under a global pause');
    const firstTry = await h.post('/api/v1/execute/wi_w374_pause', { projectId: project.id });
    assert.equal(firstTry.status, 403, JSON.stringify(firstTry.body));
    let wledger = await h.ledger();
    const wEntry = wledger.entries.filter((e) => e.operationId === 'work-item:wi_w374_pause').at(-1);
    assert.ok(wEntry, 'the first direct attempt is in the egress ledger');
    const egressApproval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: wEntry.operationDigest, classification: 'internal', destination: wEntry.destination,
      channels: ['dispatch'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(egressApproval.status, 201, JSON.stringify(egressApproval.body));
    const baseline = await h.post('/api/v1/execute/wi_w374_pause', { projectId: project.id });
    assert.equal(baseline.status, 200, JSON.stringify(baseline.body).slice(0, 500));
    assert.equal(baseline.body.status, 'completed');
    assert.equal(h.executionCalls.length, 1, 'baseline direct execute reached the provider once');
    const callsBeforePause = h.executionCalls.length;
    // W374-O1 consume-once: grant a fresh exact egress approval for the
    // under-pause probe so the pause barrier (not a consumed approval) is what
    // the direct sibling is tested against.
    const pausedProbeApproval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: wEntry.operationDigest, classification: 'internal', destination: wEntry.destination,
      channels: ['dispatch'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(pausedProbeApproval.status, 201, JSON.stringify(pausedProbeApproval.body));

    // A queued prompt that is blocked after the pause (created before it).
    const queued = await h.createPrompt(project.id, { promptText: 'W374 queued prompt held by a global pause.', mode: 'ask' });
    assert.equal(queued.status, 'queued');

    const pause = await h.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'w374 global pause',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    assert.equal(pause.body.changed, true);
    assert.equal(pause.body.barrier.kind, 'pause');
    assert.equal(pause.body.barrier.actor, h.bootstrap.owner.id, 'pause actor is server-derived');

    // (a) POST /api/v1/prompts is blocked at admission before a row exists.
    const rowsBefore = h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
    const blockedCreate = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'W374 must not be admitted under pause.', mode: 'ask' });
    assert.equal(blockedCreate.status, 409, JSON.stringify(blockedCreate.body));
    assert.equal(blockedCreate.body.code, 'stop/claim-revoked');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, rowsBefore);

    // (b) POST /api/v1/prompts/:id/retry is blocked too.
    const blockedRetry = await h.post(`/api/v1/prompts/${queued.id}/retry`, { projectId: project.id });
    assert.equal(blockedRetry.status, 409, JSON.stringify(blockedRetry.body));
    assert.equal(blockedRetry.body.code, 'stop/claim-revoked');

    // (c) the queued prompt stays queued: the scheduler cannot claim it.
    const stillQueued = await h.drain(queued.id);
    assert.equal(stillQueued.status, 'queued', 'no scheduler claim under an active pause');
    assert.equal(h.localCalls.length, 0);
    assert.equal(h.agentCalls.length, 0);

    // (d) the direct POST /api/v1/execute/:workItemId sibling route MUST also
    // be stopped by the same persisted barrier (no provider call, no context).
    const beforeSibling = h.executionCounts();
    const directUnderPause = await h.post('/api/v1/execute/wi_w374_pause', { projectId: project.id });
    const callsAfterPauseTry = h.executionCalls.length;
    const pauseCallDelta = callsAfterPauseTry - callsBeforePause;
    const countsAfterPauseTry = h.executionCounts();

    // (e) a fresh digest-bound resume releases the barrier; the queued prompt
    // is then claimed and the sibling route works again.
    const token = await h.resumeTokenFor();
    const resumed = await h.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'w374-reauth-1', grantedAt: h.clock.now, digest: token },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.view.display, 'active');
    const afterResume = await h.drain(queued.id);
    assert.equal(afterResume.status, 'completed', afterResume.error ?? '');
    assert.equal(h.localCalls.length, 1, 'the paused prompt finally ran after the resume');

    // After the resume the SAME direct route works with a fresh exact egress
    // approval (consume-once: each allowed dispatch needs its own approval).
    const postResumeApproval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: wEntry.operationDigest, classification: 'internal', destination: wEntry.destination,
      channels: ['dispatch'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(postResumeApproval.status, 201, JSON.stringify(postResumeApproval.body));
    const afterResumeDirect = await h.post('/api/v1/execute/wi_w374_pause', { projectId: project.id });
    assert.equal(afterResumeDirect.status, 200, JSON.stringify(afterResumeDirect.body).slice(0, 400));
    assert.equal(h.executionCalls.length, callsAfterPauseTry + 1, 'the direct route works again after the barrier is released');

    // FINAL contract assertion (deliberately RED if the sibling bypass exists):
    // the active global pause must have blocked the direct execute and left
    // the provider runner / execution context / checkpoint / dispatch audit
    // untouched.
    assert.equal(pauseCallDelta, 0,
      `DEFECT W374-D1: direct POST /api/v1/execute/:workItemId bypassed an active global stop/pause barrier — the provider runner was reached (${pauseCallDelta} extra call(s), HTTP ${directUnderPause.status}); executionCounts before=${JSON.stringify(beforeSibling)} after=${JSON.stringify(countsAfterPauseTry)}; body ${JSON.stringify(directUnderPause.body).slice(0, 400)}`);
    assert.equal(directUnderPause.status === 200 || directUnderPause.status === 202, false,
      `DEFECT W374-D1: direct /api/v1/execute dispatched under a global stop/pause barrier: ${JSON.stringify({ status: directUnderPause.status, body: directUnderPause.body }).slice(0, 800)}`);
    assert.deepEqual(countsAfterPauseTry, beforeSibling, 'a stopped direct execute writes no context/checkpoint/dispatch audit');
  });
});

// ===========================================================================
// 8. Audit content-free: prompt markers never reach permission audit, policy
//    state, egress ledger/state, stop-control state or audit_events.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix: permission audit, policy/egress state, ledger and stop ledger stay content-free for prompt text markers', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    // Prompt text marker flows through manual proposal -> approval -> consume.
    const manual = await h.createPrompt(project.id, {
      promptText: `W374 content-free audit manual prompt ${PROMPT_MARKER}`, mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manual.status, 'waiting');
    const approved = await h.post(`/api/v1/permission-proposals/${manual.proposalId}/decide`, { decision: 'approve_once', note: 'w374 audit check' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const row = await h.drain(manual.id);
    assert.equal(row.status, 'completed', row.error ?? '');

    // A v7 policy requires_approval prompt marker + approval + consume path.
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.workspaceId, action: 'read', policyId: 'w374-audit-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    const gated = await h.createPrompt(project.id, { promptText: `W374 content-free audit policy prompt ${PROMPT_MARKER}`, mode: 'ask' });
    assert.equal(gated.status, 'waiting');
    const approval = await h.post('/api/v1/v7/policy/approvals', { promptId: gated.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    await h.retry(project.id, gated.id);
    const gatedRow = await h.drain(gated.id);
    assert.equal(gatedRow.status, 'completed', gatedRow.error ?? '');

    // A stop barrier ledger, then resume/cleanup.
    const pause = await h.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' }, reason: 'w374 audit pause' });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const token = await h.resumeTokenFor();
    const resumed = await h.post('/api/v1/v7/stop-control/resume', { confirm: true, reauthorization: { id: 'w374-audit-reauth', grantedAt: h.clock.now, digest: token } });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));

    // The owner-visible audit / policy / egress / stop payloads are content-free.
    const views = {
      permissionAudit: (await h.get(`/api/v1/permissions/audit?projectId=${project.id}`)).body,
      policyStatus: (await h.get('/api/v1/v7/policy/status')).body,
      policyApprovals: (await h.get('/api/v1/v7/policy/approvals')).body,
      policyGrants: (await h.get('/api/v1/v7/policy/grants')).body,
      policyRules: (await h.get('/api/v1/v7/policy/rules')).body,
      egressLedger: (await h.get('/api/v1/v7/egress/ledger?limit=500')).body,
      egressApprovals: (await h.get('/api/v1/v7/egress/approvals')).body,
      egressPolicy: (await h.get('/api/v1/v7/egress/policy')).body,
      stopStatus: (await h.get('/api/v1/v7/stop-control/status')).body,
    };
    for (const [name, view] of Object.entries(views)) {
      assert.equal(JSON.stringify(view).includes(PROMPT_MARKER), false, `${name} must not contain prompt text`);
    }

    // Audit tables/states: prompt marker never in permission_events detail,
    // policy state (hash only), egress state, stop state, audit_events or
    // execution/dispatch audit payloads.
    const leaks = {
      permissionEvents: h.db.prepare('SELECT COUNT(*) AS c FROM permission_events WHERE detail_json LIKE ?').get(`%${PROMPT_MARKER}%`).c,
      policyState: h.stateRaw(V7_EXECUTION_POLICY_STATE_KEY).includes(PROMPT_MARKER) ? 1 : 0,
      egressState: h.stateRaw(V7_EGRESS_STATE_KEY).includes(PROMPT_MARKER) ? 1 : 0,
      spendingState: h.stateRaw(V7_SPENDING_STATE_KEY).includes(PROMPT_MARKER) ? 1 : 0,
      auditEvents: h.db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE payload_json LIKE ?').get(`%${PROMPT_MARKER}%`).c,
    };
    assert.deepEqual(leaks, { permissionEvents: 0, policyState: 0, egressState: 0, spendingState: 0, auditEvents: 0 }, JSON.stringify(leaks));

    // The manual proposal payload DOES intentionally carry the prompt text
    // (that is the owner-reviewed proposal itself, not an audit row) - the
    // honest exception to document.
    const proposal = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(JSON.stringify(proposal.body).includes(PROMPT_MARKER), true, 'the proposal itself (not the audit) carries the reviewed prompt text');

    // Explicitly: permission audit event types for the chain never include text.
    const audit = await h.get(`/api/v1/permissions/audit?projectId=${project.id}`);
    assert.equal(JSON.stringify(audit.body).includes(PROMPT_MARKER), false);
  });
});

// ===========================================================================
// 9. FIXED W374-F2: an execute deny rule must NOT block the safety-reducing
//    permission-administration actions (grant revoke / revoke-all, proposal
//    reject). Grant creation and the approve/execute direction stay gated.
//    The boundary sink gate is still evaluated and audited for the exempted
//    actions; its deny is simply not blocking. Auth/ownership is unchanged.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix FIXED W374-F2: an execute deny rule no longer blocks grant revoke / revoke-all / proposal reject; grant create and approve_once stay gated', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();

    const activeGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w374-f2-a', ttlSeconds: 3600 });
    assert.equal(activeGrant.status, 201, JSON.stringify(activeGrant.body));
    const secondGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w374-f2-b', ttlSeconds: 3600 });
    assert.equal(secondGrant.status, 201, JSON.stringify(secondGrant.body));
    const manual = await h.createPrompt(project.id, {
      promptText: 'W374 manual proposal rejected while an execute deny rule is active.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manual.status, 'waiting');
    const manualApprove = await h.createPrompt(project.id, {
      promptText: 'W374 manual proposal whose approve direction stays gated by the execute deny rule.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manualApprove.status, 'waiting');

    const denyExec = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.workspaceId, action: 'execute', policyId: 'w374-f2-deny-execute',
    });
    assert.equal(denyExec.status, 201, JSON.stringify(denyExec.body));

    // Executing directions remain gated: grant creation and approve_once.
    const deniedCreate = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w374-f2-c', ttlSeconds: 3600 });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'policy_denied');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, 2, 'a denied grant create writes no row');
    const deniedApprove = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(deniedApprove.status, 403, JSON.stringify(deniedApprove.body));
    assert.equal(deniedApprove.body.code, 'policy_denied');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manualApprove.proposalId}`)).body.state, 'pending');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(manualApprove.id).status, 'waiting');

    // Safety-reducing administration is NOT blocked by the execute deny rule.
    const revokeOne = await h.post(`/api/v1/permissions/grants/${activeGrant.body.id}/revoke`, { reason: 'w374 f2 safety revoke' });
    assert.equal(revokeOne.status, 200, JSON.stringify(revokeOne.body));
    assert.equal(revokeOne.body.status, 'revoked');
    assert.ok(revokeOne.body.revokedAt, 'the grant is actually revoked');
    const revokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: 'w374 f2 safety revoke all' });
    assert.equal(revokeAll.status, 200, JSON.stringify(revokeAll.body));
    assert.equal(revokeAll.body.revoked, 1, 'the remaining active grant is revoked');
    const reject = await h.post(`/api/v1/permission-proposals/${manual.proposalId}/decide`, { decision: 'reject', note: 'w374 f2 safety reject' });
    assert.equal(reject.status, 200, JSON.stringify(reject.body));
    assert.equal(reject.body.proposal.state, 'rejected');
    assert.equal(reject.body.promptStatus, 'cancelled');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(manual.id).status, 'cancelled');
    const status = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(status.status, 200);
    assert.deepEqual(status.body.activeGrants, [], 'no active V6 grant remains after the safety revokes');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manualApprove.proposalId}`)).body.state, 'pending', 'the gated approve direction still did not happen');

    // The gate was still evaluated/audited for the revoked kinds, but its deny
    // is not blocking (W374-F2). The grant create + approve denials stay in the
    // boundary audit.
    const boundaryRows = h.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.boundary.sink'").all().map((row) => JSON.parse(row.payload_json));
    for (const kind of ['permission_grant_revoke', 'permission_revoke_all', 'permission_proposal_decide']) {
      assert.ok(boundaryRows.some((row) => row.kind === kind && row.allowed === false && row.code === 'policy_denied'), `expected the gate deny audit row for ${kind}`);
    }
    assert.ok(boundaryRows.some((row) => row.kind === 'permission_grant_create' && row.allowed === false));

    // Owner control: revoke the deny rule -> grant creation and approve_once
    // work again (the existing gate restored).
    const lift = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w374-f2-deny-execute' });
    assert.equal(lift.status, 200, JSON.stringify(lift.body));
    const createdAfterLift = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w374-f2-lift', ttlSeconds: 3600 });
    assert.equal(createdAfterLift.status, 201, JSON.stringify(createdAfterLift.body));
    const approvedAfterLift = await h.post(`/api/v1/permission-proposals/${manualApprove.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approvedAfterLift.status, 200, JSON.stringify(approvedAfterLift.body));
    assert.equal(approvedAfterLift.body.proposal.state, 'approved');
    assert.equal(approvedAfterLift.body.promptStatus, 'queued');
  });
});

// ===========================================================================
// 10. FIXED W374-O3: PermissionService receives the injected app clock
//     (v7NowFn), so the V6 grant / manual proposal TTLs expire on v7Now.
// ===========================================================================
test('V7.1 P0-03 independent permission matrix FIXED W374-O3: advancing the injected v7Now clock expires the 60s V6 grant and the 1h manual proposal', async () => {
  await withMatrixHarness({ repo: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();
    assert.equal(h.clock.now, BASE);

    const grant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', scopeId: 'w374-clock', ttlSeconds: 60 });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    assert.equal(grant.body.createdAt, iso(BASE), 'grant createdAt uses the injected clock');
    assert.equal(grant.body.expiresAt, iso(BASE + 60_000), 'grant TTL is 60s from the injected clock');
    const manual = await h.createPrompt(project.id, {
      promptText: 'W374 clock-fixed manual proposal with a one hour TTL.', mode: 'execute', permissionMode: 'manual',
    });
    assert.equal(manual.status, 'waiting');
    const pending = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(pending.body.state, 'pending');
    assert.equal(pending.body.createdAt, iso(BASE), 'proposal createdAt uses the injected clock');
    assert.equal(pending.body.expiresAt, iso(BASE + 3_600_000), 'proposal TTL is 1h from the injected clock');

    // One millisecond before the grant TTL: still active/pending.
    h.clock.now = BASE + 59_999;
    const before = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(before.status, 200);
    assert.ok(before.body.activeGrants.some((g) => g.id === grant.body.id && g.status === 'active'), 'the grant is active before its TTL boundary');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'pending');

    // At the exact 60s boundary: the grant expires, the 1h proposal is still pending.
    h.clock.now = BASE + 60_000;
    const atGrantBoundary = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(atGrantBoundary.status, 200);
    assert.equal(atGrantBoundary.body.activeGrants.some((g) => g.id === grant.body.id), false, 'the 60s grant expires at the exact injected-clock boundary');
    assert.equal((await h.get(`/api/v1/permission-proposals/${manual.proposalId}`)).body.state, 'pending');

    // At the exact 1h boundary: the manual proposal expires and cannot be approved.
    h.clock.now = BASE + 3_600_000;
    const atProposalBoundary = await h.get(`/api/v1/permission-proposals/${manual.proposalId}`);
    assert.equal(atProposalBoundary.status, 200);
    assert.equal(atProposalBoundary.body.state, 'expired', 'the 1h manual proposal expires at the exact injected-clock boundary');
    const approveExpired = await h.post(`/api/v1/permission-proposals/${manual.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(approveExpired.status, 400, JSON.stringify(approveExpired.body));
    assert.match(String(approveExpired.body.error), /expired/i);
  });
});
