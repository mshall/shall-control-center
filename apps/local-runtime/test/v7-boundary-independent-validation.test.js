// V7.1 INDEPENDENT execution-boundary validation — SW-298 / R04 / P0-03, P0-04, P0-11, QA-01.
//
// Independent black-box negative-control tests against the CURRENT app, driven
// through the real opt-in flag SHALL_V7_BOUNDARY_FACADE=1:
//   * temp SQLite FILE through all 67 migrations + temp dataDir + temp
//     synthetic git repo;
//   * gated loopback IdP with an owner and a second, non-owner verified user;
//   * fixed v7 clock, real DurablePromptScheduler, fake local model;
//   * a controlled provider sink (injected executionRunner that only counts /
//     captures the exact outbound prompt) and controlled shared-gate sinks;
//   * a synthetic loopback webhook fetch (never HTTP).
// No real provider, network, owner data or secret is used.
//
// No source or product file is edited by this workstream. Every protection is
// paired with a deliberate relaxed/broken "negative control" where the harness
// allows (removing the deny rule, patching the boundary adapter to allow,
// lifting the budget cap, removing the unattended marker, re-approving, ...) to
// prove the assertions are able to detect a relaxed variant.
//
// One criterion is NOT met by the current app (direct execute classification
// snapshot ignores the work-item's confidential classification / declaration).
// The last test is a red negative control that fails against the current app
// and records the failure; see docs/implementation/workstreams/
// v7-boundary-independent-validation.md and reports/evidence/
// v7-boundary-independent-validation-2026-12-23.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_EGRESS_STATE_KEY, providerCliDestination, webhookDestination } from '../src/egressRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { EGRESS_OUTBOUND_CHANNELS } from '../../../packages/shall-product/src/egressPolicy.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CLIENT_ID = '1234567890-w298test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w298-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43198/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2981', email: 'w298-owner@example.invalid', email_verified: true,
  name: 'W298 Owner', picture: 'https://example.invalid/w298-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2982', email: 'w298-second@example.invalid', email_verified: true,
  name: 'W298 Second', picture: 'https://example.invalid/w298-second.png',
});

// Synthetic markers; assembled so a repository secret scanner cannot mistake
// them for a credential shape.
const MARKERS = Object.freeze({
  internal: ['SYNTHETIC', 'W298', 'BOUNDARY', 'INTERNAL', 'MARKER', '7c3a91'].join('_'),
  confidential: ['SYNTHETIC', 'W298', 'BOUNDARY', 'CONFIDENTIAL', 'MARKER', '8b7e1c'].join('_'),
  high: ['SYNTHETIC', 'W298', 'BOUNDARY', 'HIGH', 'MARKER', '5e4b8a'].join('_'),
  unknown: ['SYNTHETIC', 'W298', 'BOUNDARY', 'UNKNOWN', 'MARKER', '9c1f2a'].join('_'),
  secret: ['SYNTHETIC', 'W298', 'API_KEY', 'MARKER', '3c2b6e'].join('_'),
});

// The egress ledger whitelist (content-free): the same keys the egress runtime
// documents. Nothing here may carry raw prompt/attachment/context text.
const LEDGER_KEYS = Object.freeze([
  'approvalId', 'approvedBy', 'at', 'basis', 'channel', 'classification', 'code', 'decision',
  'destination', 'operationDigest', 'operationId', 'quarantined', 'reason', 'schema', 'seq',
].sort());

// Local canonical / local-only records where a synthetic INTERNAL marker is
// allowed to appear by the existing design. The pre-existing local
// collaboration event (agent_events.payload_json, TASK_CREATED) copies the
// first 80 chars of the prompt as a task title exactly like work_items.title
// and conversations.title; it is NOT an outbound ledger/state. Recorded as an
// observation/limit in the validation report. A RESTRICTED secret marker never
// gets this far (admission denies it before any row is written).
const LOCAL_CANONICAL_MARKER_FIELDS = new Set([
  'prompt_runs.prompt_text',
  'work_items.title',
  'work_items.description',
  'conversations.title',
  'agent_events.payload_json',
]);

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
    if (pair.slice(0, eq).trim() === name) return { value: pair.slice(eq + 1).trim(), raw: line };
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
  assert.equal(startRes.status, 200, `auth start: ${await startRes.clone().text()}`);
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
  assert.equal(callbackRes.status, 302, `auth callback: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w298-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w298-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w298-test-verified-identity' },
  });
}

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w298-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W298 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return dir;
}

/** Scan every text column of every SQLite table for a literal marker. */
function scanAllTablesFor(db, marker) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const hits = [];
  for (const { name } of tables) {
    let columns = [];
    try { columns = db.prepare(`PRAGMA table_info("${name}")`).all(); } catch { continue; }
    for (const column of columns) {
      try {
        const n = db.prepare(`SELECT COUNT(*) AS n FROM "${name}" WHERE instr(CAST("${column.name}" AS TEXT), ?) > 0`).get(marker).n;
        if (n > 0) hits.push(`${name}.${column.name}`);
      } catch { /* non-text column / virtual table — ignore */ }
    }
  }
  return hits.sort();
}

/** Scan files under dir (optionally excluding the SQLite database files). */
function scanDirFor(dir, marker, { skipDatabase = false } = {}) {
  const needle = Buffer.from(marker, 'utf8');
  const hits = [];
  const walk = (current, relative) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { walk(full, rel); continue; }
      if (!entry.isFile()) continue;
      if (skipDatabase && /\.db(?:-wal|-shm)?$/.test(entry.name)) continue;
      try {
        const stat = statSync(full);
        if (stat.size > 0 && readFileSync(full).includes(needle)) hits.push(rel);
      } catch { /* unreadable file — ignore for the scan */ }
    }
  };
  walk(dir, '');
  return hits.sort();
}

/**
 * Boundary artifacts that must stay content-free: egress ledger + persisted
 * boundary state rows + audit_events payloads + prompt log steps/errors + any
 * non-database file under the dataDir (a log file).
 */
function assertBoundaryArtifactsContentFree(h, ledgerBody, marker, label) {
  assert.equal(JSON.stringify(ledgerBody).includes(marker), false, `${label}: raw marker must not appear in the egress ledger`);
  const settings = h.db.prepare('SELECT key, value_json FROM workforce_settings').all();
  assert.equal(JSON.stringify(settings).includes(marker), false, `${label}: raw marker must not appear in any persisted boundary state row`);
  for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_EGRESS_STATE_KEY, V7_SPENDING_STATE_KEY]) {
    const row = h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
    if (row) assert.equal(String(row.value_json).includes(marker), false, `${label}: raw marker must not appear in ${key}`);
  }
  assert.equal(
    h.db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE instr(payload_json, ?) > 0').get(marker).c, 0,
    `${label}: raw marker must not appear in audit_events payloads`,
  );
  assert.equal(
    h.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE instr(steps_json, ?) > 0 OR instr(COALESCE(error, ''), ?) > 0").get(marker, marker).c, 0,
    `${label}: raw marker must not appear in prompt log steps/errors`,
  );
  assert.equal(
    h.db.prepare("SELECT COUNT(*) AS c FROM checkpoints WHERE instr(COALESCE(summary_json, ''), ?) > 0").get(marker).c, 0,
    `${label}: raw marker must not appear in checkpoint summaries`,
  );
  assert.deepEqual(scanDirFor(h.dir, marker, { skipDatabase: true }), [], `${label}: no dataDir log file may contain the raw marker`);
}

async function withValidationHarness(run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      // The flag under validation — activation is via the REAL env flag, not
      // the createApp option (both are documented to be the same switch).
      SHALL_V7_BOUNDARY_FACADE: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w298-validation-'));
      const repo = fixtureRepo();
      const clock = { now: BASE };
      const executionCalls = [];
      const localCalls = [];
      const runtime = createApp({
        dbPath: join(dir, 'w298-validation.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7PromptCostEstimator: () => ({
          pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0,
          estimatedMaxTimeMs: 0, category: 'prompt', source: 'w298-validation-test',
        }),
        v7EgressRegion: 'test-region',
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        executionRunner: async (args) => {
          executionCalls.push({ provider: args.provider, prompt: args.prompt, workItemId: args.workItemId, context: args.context });
          return { output: 'controlled boundary sink reached', exitCode: 0, durationMs: 1 };
        },
        codingModelCall: async (args) => {
          localCalls.push(args);
          return args.chat ? 'W298 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
        },
      });
      const cleanup = async () => {
        try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
      };
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67, 'all 67 migrations applied on the temp SQLite file');
        assert.ok(runtime.v7Boundary, 'SHALL_V7_BOUNDARY_FACADE=1 must activate the boundary facade');
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(app);
        // The real provider CLI route is reachable once its provider row is
        // authenticated + unattended eligible (as the egress tests do).
        db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();

        const request = async (method, path, { body, cookie = owner.cookie } = {}) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return { status: res.status, body: data };
        };
        const get = (path, cookie) => request('GET', path, { cookie });
        const post = (path, body, cookie) => request('POST', path, { body: body ?? {}, cookie });
        const createProject = async (name = 'W298 independent validation project') => {
          const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name, repoPath: repo });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.project;
        };
        const createPrompt = async (projectId, body) => {
          const res = await post('/api/v1/prompts', { projectId, ...body });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body;
        };
        const createModel = () => {
          db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w298_local','ollama','w298-local','W298','active')").run();
        };
        const setBudget = ({ dailyMinor = 1000, monthlyMinor = 1000 } = {}) => post('/api/v1/v7/spending/budgets', {
          path: { accountId: bootstrap.owner.id, workspaceId: bootstrap.workspaceId },
          dailyMinor, monthlyMinor,
        });
        const drain = async (promptId) => {
          runtime.scheduler.start();
          let row;
          for (let i = 0; i < 600; i += 1) {
            row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
            if (row && !['queued', 'running'].includes(row.status)) break;
            await sleep(20);
          }
          await runtime.scheduler.stop({ timeoutMs: 2000 });
          assert.ok(row, 'prompt row exists');
          return row;
        };
        const retry = async (projectId, promptId, expectStatus = 200) => {
          const res = await post(`/api/v1/prompts/${promptId}/retry`, { projectId });
          assert.equal(res.status, expectStatus, JSON.stringify(res.body));
        };
        const seedWorkItem = (projectId, { id, title = 'W298 validation work item', description = 'W298 ordinary work item description wording', classification = 'internal' }) => {
          db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
            VALUES (?,?,?,?,?,?,?,?,?)`).run(id, projectId, 'task', title, description, '[]', 'medium', 'backlog', classification);
          return id;
        };
        const executionCounts = () => ({
          contexts: db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n,
          checkpoints: db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n,
          audits: db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'execution.dispatched'").get().n,
        });
        const ledger = async (limit = 500) => (await get(`/api/v1/v7/egress/ledger?limit=${limit}`)).body;
        const egressPolicy = (destination = { providerId: 'provider_cli:codex', region: 'test-region' }) => post('/api/v1/v7/egress/policy', {
          localOnly: false,
          allowedDestinations: [{
            providerId: destination.providerId, region: destination.region,
            maxClassification: 'highly_confidential', channels: [...EGRESS_OUTBOUND_CHANNELS],
          }],
        });
        const approveEgress = (entry, { channels = ['dispatch', 'retry'], expiresAt = iso(clock.now + 3600_000) } = {}) => post('/api/v1/v7/egress/approvals', {
          operationDigest: entry.operationDigest, classification: entry.classification,
          destination: entry.destination, channels, basis: 'owner_explicit_authorization', expiresAt,
        });
        try {
          return await run({
            runtime, app, db, bootstrap, owner, clock, dir, repo,
            executionCalls, localCalls,
            request, get, post, createProject, createPrompt, createModel, setBudget,
            drain, retry, seedWorkItem, executionCounts, ledger, egressPolicy, approveEgress,
          });
        } finally { await cleanup(); }
      } catch (error) {
        await cleanup();
        throw error;
      }
    });
  } finally {
    await provider.close();
  }
}

async function registerSecondNonOwner(h) {
  const ownerTenant = h.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(h.bootstrap.owner.id).tenant_id;
  h.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w298_second', ?, 'W298 Second Org')").run(ownerTenant);
  h.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w298_second', ?, 'w298-second@example.invalid', 'W298 Second', 'org_owner', 'active')").run(ownerTenant);
  h.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w298_second', 'u_w298_second', 'org_owner')").run();
  h.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w298_second', 'o_w298_second', 'W298 Second Workspace')").run();
  await linkIdentity(h.runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w298_second' });
  return signIn(h.app, { params: { test_user: '1' } });
}

// ===========================================================================
// 1. Activation + access control: signed-out 401, signed-in non-owner 403 on
//    every boundary owner route; non-owner cannot create in the owner project
//    or dispatch the owner's work item.
// ===========================================================================
test('V7.1 independent boundary validation: SHALL_V7_BOUNDARY_FACADE=1 activates the facade; signed-out 401 and signed-in non-owner 403 on boundary routes', async () => {
  await withValidationHarness(async (h) => {
    const status = await h.get('/api/v1/v7/boundary/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.schema, 'shall.executionBoundary.facade.v1');
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.flagEnabled, true);
    assert.equal(status.body.flag, 'SHALL_V7_BOUNDARY_FACADE');
    assert.equal(status.body.policy, true);
    assert.equal(status.body.spending, true);
    assert.equal(status.body.egress, true);
    assert.equal(h.runtime.v7Policy.status().enabled, true, 'facade activation enables the composed policy runtime');
    assert.equal(h.runtime.v7Spending.enabled, true, 'facade activation enables the ONE unified spending authority');
    assert.equal(h.runtime.v7Egress.isEnforced(), true, 'facade activation enables egress enforcement');

    // signed-out: central auth gate 401 on every boundary/owner surface.
    for (const [method, path] of [
      ['GET', '/api/v1/v7/boundary/status'],
      ['GET', '/api/v1/v7/policy/status'],
      ['GET', '/api/v1/v7/policy/rules'],
      ['GET', '/api/v1/v7/egress/status'],
      ['GET', '/api/v1/v7/egress/ledger'],
      ['GET', '/api/v1/v7/spending/status'],
    ]) {
      const res = await h.app.request(`http://localhost${path}`, { method });
      assert.equal(res.status, 401, `signed-out ${method} ${path}`);
    }
    const signedOutPrompt = await h.app.request('http://localhost/api/v1/prompts', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p_missing', promptText: 'signed-out prompt' }),
    });
    assert.equal(signedOutPrompt.status, 401, 'signed-out prompt creation must be denied before any policy admission');

    const project = await h.createProject();
    const second = await registerSecondNonOwner(h);

    // signed-in non-owner: every boundary owner route is 403, mutation blocked.
    for (const [method, path, body] of [
      ['GET', '/api/v1/v7/boundary/status', undefined],
      ['GET', '/api/v1/v7/policy/status', undefined],
      ['GET', '/api/v1/v7/policy/rules', undefined],
      ['POST', '/api/v1/v7/policy/rules', { effect: 'allow', workspaceId: h.bootstrap.workspaceId, action: 'read' }],
      ['POST', '/api/v1/v7/policy/grants', { workspaceId: h.bootstrap.workspaceId, actions: ['read'], expiresAt: iso(h.clock.now + 3600_000) }],
      ['POST', '/api/v1/v7/policy/approvals', { promptId: 'pr_missing', expiresAt: iso(h.clock.now + 3600_000) }],
      ['POST', '/api/v1/v7/policy/revoke', { kind: 'rule', id: 'x' }],
      ['POST', '/api/v1/v7/policy/account/switch', { toAccountId: 'acc_x' }],
      ['GET', '/api/v1/v7/egress/status', undefined],
      ['POST', '/api/v1/v7/egress/policy', { localOnly: false, allowedDestinations: [] }],
      ['GET', '/api/v1/v7/egress/ledger', undefined],
      ['POST', '/api/v1/v7/egress/approvals', { operationDigest: 'x', classification: 'internal', destination: {}, basis: 'x', expiresAt: iso(h.clock.now + 3600_000) }],
      ['POST', '/api/v1/v7/egress/classifications', { classification: 'internal', operationId: 'x' }],
      ['GET', '/api/v1/v7/spending/status', undefined],
      ['POST', '/api/v1/v7/spending/budgets', { path: { accountId: h.bootstrap.owner.id, workspaceId: h.bootstrap.workspaceId }, dailyMinor: 1, monthlyMinor: 1 }],
    ]) {
      const res = await h.request(method, path, { body, cookie: second.cookie });
      assert.equal(res.status, 403, `non-owner ${method} ${path} must be 403`);
      assert.equal(res.body?.code, 'authz/route-not-wired', `non-owner ${method} ${path} code`);
    }

    // The denied non-owner changed nothing: no rules, conservative egress default.
    assert.equal((await h.get('/api/v1/v7/policy/rules')).body.total, 0, 'non-owner did not add an execution-policy rule');
    assert.equal((await h.get('/api/v1/v7/egress/policy')).body.policy.localOnly, true, 'non-owner did not change the egress policy');
    // Non-owner cannot use the owner's project (central scope guard) or execute
    // the owner's work item: no prompt row, no context/checkpoint/audit.
    const nonOwnerPrompt = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'W298 non-owner prompt attempt', mode: 'ask' }, second.cookie);
    assert.equal(nonOwnerPrompt.status, 404, JSON.stringify(nonOwnerPrompt.body));
    assert.equal(nonOwnerPrompt.body.code, 'authz/not-found');
    h.seedWorkItem(project.id, { id: 'wi_w298_nonowner' });
    const nonOwnerExecute = await h.post('/api/v1/execute/wi_w298_nonowner', { projectId: project.id }, second.cookie);
    assert.ok([403, 404].includes(nonOwnerExecute.status), `non-owner execute status ${nonOwnerExecute.status}`);
    assert.match(String(nonOwnerExecute.body?.code ?? ''), /^authz\//);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0);
    assert.equal(h.executionCalls.length, 0);
    assert.deepEqual(h.executionCounts(), { contexts: 0, checkpoints: 0, audits: 0 });
  });
});

// ===========================================================================
// 2. Direct POST /api/v1/execute/:workItemId is denied by the policy BEFORE
//    any work starts. Negative controls: remove the deny rule -> work starts;
//    patch the boundary adapter to allow -> the relaxed variant is detected.
// ===========================================================================
test('V7.1 independent boundary validation: direct POST /api/v1/execute is denied by policy before any work; relaxed variants are detected', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    h.seedWorkItem(project.id, { id: 'wi_w298_deny_direct' });
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.bootstrap.workspaceId, action: 'execute', policyId: 'w298-deny-direct-execute',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const before = h.executionCounts();
    const denied = await h.post('/api/v1/execute/wi_w298_deny_direct', { projectId: project.id });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied', JSON.stringify(denied.body));
    assert.equal(denied.body.promptCreated, false);
    assert.equal(denied.body.executionBoundary?.decision, 'deny');
    assert.match(String(denied.body.operationDigest ?? ''), /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(h.executionCounts(), before, 'a policy-denied direct execute writes no context, checkpoint or execution audit row');
    assert.equal(h.executionCalls.length, 0, 'the provider sink is never reached');
    assert.equal(h.localCalls.length, 0, 'the local model is never reached');

    // Negative control 1 — relax the policy: revoke the deny rule and repeat the
    // same route. Work must now start (context/audit rows), proving the rule is
    // the reason work did not start above.
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w298-deny-direct-execute', reason: 'w298 negative control: lift deny' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    h.seedWorkItem(project.id, { id: 'wi_w298_after_revoke' });
    const relaxed = await h.post('/api/v1/execute/wi_w298_after_revoke', { projectId: project.id });
    assert.notEqual(relaxed.body.code, 'policy_denied', 'with the deny rule revoked the same route is no longer policy-denied');
    const afterRelax = h.executionCounts();
    assert.ok(afterRelax.contexts > before.contexts, 'the relaxed variant starts work (one execution context row is written)');
    assert.ok(afterRelax.audits > before.audits, 'the relaxed variant records the execution dispatch audit');
    // It is stopped by the remaining egress layer (default localOnly), not by an exception.
    assert.equal(h.executionCalls.length, 0, 'default egress local-only still stops the remote sink');

    // Negative control 2 — deliberately break the boundary adapter in-process:
    // with a deny rule active again, a facade that always says allow would be
    // detected by our "no work started" assertion (contexts/audits increase).
    const rule2 = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.bootstrap.workspaceId, action: 'execute', policyId: 'w298-deny-direct-execute-2',
    });
    assert.equal(rule2.status, 201);
    h.seedWorkItem(project.id, { id: 'wi_w298_relaxed_adapter' });
    const contextsBeforeRelaxedAdapter = h.executionCounts().contexts;
    const originalAuthorize = h.runtime.v7Boundary.authorizeDirectExecute;
    let patched;
    try {
      h.runtime.v7Boundary.authorizeDirectExecute = () => ({
        allowed: true, decision: 'allow', code: 'allow', reasons: [], obligations: [],
        operationDigest: null, publicDecision: null,
      });
      patched = await h.post('/api/v1/execute/wi_w298_relaxed_adapter', { projectId: project.id });
    } finally {
      h.runtime.v7Boundary.authorizeDirectExecute = originalAuthorize;
    }
    assert.notEqual(patched.body.code, 'policy_denied', 'with the boundary adapter relaxed, the request is no longer policy-denied');
    assert.ok(h.executionCounts().contexts > contextsBeforeRelaxedAdapter,
      'the relaxed-boundary negative control detects that work started (the original zero-work assertion would fail)');

    // Restoration: the deny rule is still active and the restored facade denies.
    h.seedWorkItem(project.id, { id: 'wi_w298_restored' });
    const restoredBase = h.executionCounts();
    const restored = await h.post('/api/v1/execute/wi_w298_restored', { projectId: project.id });
    assert.equal(restored.status, 403);
    assert.equal(restored.body.code, 'policy_denied');
    assert.deepEqual(h.executionCounts(), restoredBase);
  });
});

// ===========================================================================
// 3. Classification on the real provider-CLI dispatch/retry path: confidential
//    and highly_confidential are blocked at the final remote gate (retry too);
//    unknown fails closed at admission and (after a classification change) at
//    claim; an internal prompt with the exact egress approval does reach the
//    controlled sink — the positive control that the gate is live.
// ===========================================================================
test('V7.1 independent boundary validation: confidential/high/unknown never reach the provider sink on dispatch or retry; exact-approved internal does', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    assert.equal((await h.setBudget()).status, 201, 'budget');
    const policy = await h.egressPolicy();
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    assert.equal(policy.body.policy.allowedDestinations.length, 1);

    for (const [label, classification, marker] of [
      ['confidential', 'confidential', MARKERS.confidential],
      ['highly_confidential', 'highly_confidential', MARKERS.high],
    ]) {
      const created = await h.post('/api/v1/prompts', {
        projectId: project.id,
        promptText: `W298 ${label} synthetic note ${marker} must remain local.`,
        mode: 'execute',
        metadata: { egress: { classification } },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.executionPolicy.decision, 'allow', `${label}: admission allowed because the default destination is local`);
      assert.equal(created.body.executionPolicy.classification, classification, `${label}: the one snapshot carries the declared class`);
      let row = await h.drain(created.body.id);
      assert.equal(row.status, 'blocked', `${label}: dispatch blocked`);
      assert.match(String(row.error), /classification_remote_prohibited/, `${label}: dispatch deny code`);
      assert.equal(h.executionCalls.length, 0, `${label}: the provider sink is not called on dispatch`);
      await h.retry(project.id, created.body.id);
      row = await h.drain(created.body.id);
      assert.equal(row.status, 'blocked', `${label}: retry blocked`);
      assert.match(String(row.error), /classification_remote_prohibited/, `${label}: retry deny code`);
      assert.equal(h.executionCalls.length, 0, `${label}: the provider sink is not called on retry`);
    }

    // Unknown at admission: RESTRICTED maps to unknown -> fail closed, no row.
    const promptCountBefore = h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
    const unknown = await h.post('/api/v1/prompts', {
      projectId: project.id,
      promptText: 'W298 unknown RESTRICTED classification admission attempt.',
      mode: 'execute',
      metadata: { egress: { classification: 'RESTRICTED' } },
    });
    assert.equal(unknown.status, 403, JSON.stringify(unknown.body));
    assert.equal(unknown.body.code, 'classification_unknown');
    assert.equal(unknown.body.promptCreated, false);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, promptCountBefore, 'no prompt row for an unknown classification');
    assert.equal(h.executionCalls.length, 0);

    // Unknown at claim and on retry: an admitted internal prompt later becomes
    // unknown (metadata updated in the DB, device marker preserved).
    const queued = await h.post('/api/v1/prompts', {
      projectId: project.id,
      promptText: 'W298 prompt that will become unknown classification before claim.',
      mode: 'execute',
      metadata: { egress: { classification: 'internal' } },
    });
    assert.equal(queued.status, 201);
    assert.equal(queued.body.status, 'queued');
    h.db.prepare("UPDATE prompt_runs SET metadata_json = json_set(metadata_json, '$.egress.classification', 'RESTRICTED') WHERE id = ?").run(queued.body.id);
    let unknownRow = await h.drain(queued.body.id);
    assert.equal(unknownRow.status, 'blocked', 'unknown classification is blocked at claim');
    assert.match(String(unknownRow.error), /classification_unknown/);
    assert.equal(h.executionCalls.length, 0, 'unknown classification never reaches the sink');
    await h.retry(project.id, queued.body.id);
    unknownRow = await h.drain(queued.body.id);
    assert.equal(unknownRow.status, 'blocked');
    assert.match(String(unknownRow.error), /classification_unknown/);
    assert.equal(h.executionCalls.length, 0, 'unknown classification retry never reaches the sink');

    // Positive control: internal + exact egress approval reaches the sink.
    const internal = await h.post('/api/v1/prompts', {
      projectId: project.id,
      promptText: `Share this internal task ${MARKERS.internal} with the approved provider.`,
      mode: 'execute',
      metadata: { egress: { classification: 'internal' } },
    });
    assert.equal(internal.status, 201, JSON.stringify(internal.body));
    let row = await h.drain(internal.body.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /deny_approval_required/);
    assert.equal(h.executionCalls.length, 0, 'internal remote dispatch still needs the exact approval');
    let ledger = await h.ledger();
    let entry = ledger.entries.filter((item) => item.operationId === `prompt-run:${internal.body.id}`).at(-1);
    assert.ok(entry, 'a deny ledger entry exists for the internal prompt');
    assert.equal(entry.classification, 'internal');
    assert.equal(entry.code, 'deny_approval_required');
    const approval = await h.approveEgress(entry);
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    await h.retry(project.id, internal.body.id);
    row = await h.drain(internal.body.id);
    assert.equal(h.executionCalls.length, 1, 'the internal prompt reaches the controlled provider sink after the exact approval');
    assert.equal(h.executionCalls[0].provider, 'codex');
    assert.ok(h.executionCalls[0].prompt.includes(MARKERS.internal), 'the allow is bound to the exact outbound prompt payload');
    ledger = await h.ledger();
    entry = ledger.entries.filter((item) => item.operationId === `prompt-run:${internal.body.id}`).at(-1);
    assert.equal(entry.decision, 'allow');
    assert.equal(entry.code, 'allow_remote_with_basis');
    assert.equal(ledger.entries.some((item) => ['confidential', 'highly_confidential', 'unknown'].includes(item.classification) && item.decision === 'allow'), false,
      'no allow entry exists for a confidential/high/unknown classification');
  });
});

// ===========================================================================
// 4. The shared final gate's remaining channels (fallback, telemetry, dispatch,
//    retry) never call a sink for unknown / confidential / highly_confidential
//    data; internal + exact approval IS reachable (positive control); the real
//    webhook telemetry adapter is guarded before its fetch.
// ===========================================================================
test('V7.1 independent boundary validation: fallback/telemetry/dispatch/retry never call the sink for unknown or confidential data; internal exact-approved control does', async () => {
  await withValidationHarness(async (h) => {
    const webhookUrl = 'https://hooks.example.invalid/w298-telemetry';
    const webhookDest = webhookDestination(webhookUrl);
    const destination = providerCliDestination('codex', 'test-region');
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [
        { providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'highly_confidential', channels: [...EGRESS_OUTBOUND_CHANNELS] },
        { providerId: webhookDest.providerId, region: webhookDest.region, maxClassification: 'highly_confidential', channels: [...EGRESS_OUTBOUND_CHANNELS] },
      ],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));

    const sinkCalls = [];
    let sink = async (channel) => { sinkCalls.push(channel); return 'controlled sink'; };
    const CHANNELS = ['fallback', 'telemetry', 'dispatch', 'retry'];

    for (const channel of CHANNELS) {
      for (const [classification, expectedCode] of [
        ['unknown', 'quarantine_unknown_classification'],
        ['confidential', 'deny_classification_remote_prohibited'],
        ['highly_confidential', 'deny_classification_remote_prohibited'],
      ]) {
        const operationId = `w298-${classification.replace(/_/g, '-')}-${channel}`;
        if (classification !== 'unknown') {
          const declared = await h.post('/api/v1/v7/egress/classifications', { classification, operationId });
          assert.equal(declared.status, 201, JSON.stringify(declared.body));
        }
        const before = sinkCalls.length;
        const outcome = await h.runtime.v7Boundary.attemptRemote({
          operationId,
          content: `W298 ${classification} ${channel} synthetic payload ${MARKERS.confidential}`,
          destination, channel, sourceId: operationId, sourceKind: 'telemetry', sourceType: 'system',
        }, () => sink(channel));
        assert.equal(outcome.allowed, false, `${classification}/${channel}: must be denied`);
        assert.equal(outcome.code, expectedCode, `${classification}/${channel}: deny code`);
        assert.equal(sinkCalls.length, before, `${classification}/${channel}: the sink is never called`);
        assert.ok(outcome.entry, `${classification}/${channel}: the denial is recorded in the ledger`);
        assert.equal(outcome.entry.channel, channel);
        assert.equal(outcome.entry.classification, classification);
      }

      // Positive control: the same channel is reachable for an internal
      // declaration once the exact owner approval exists.
      const okOperation = `w298-internal-${channel}`;
      const declared = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId: okOperation });
      assert.equal(declared.status, 201);
      const args = {
        operationId: okOperation, content: `W298 internal ${channel} payload ${MARKERS.internal}`,
        destination, channel, sourceId: okOperation, sourceKind: 'telemetry', sourceType: 'system',
      };
      let outcome = await h.runtime.v7Boundary.attemptRemote(args, () => sink(channel));
      assert.equal(outcome.allowed, false);
      assert.match(String(outcome.code), /^deny_approval_(?:required|digest_mismatch)$/);
      assert.ok(outcome.entry);
      const approval = await h.approveEgress(outcome.entry, { channels: [channel] });
      assert.equal(approval.status, 201, JSON.stringify(approval.body));
      const beforeAllowed = sinkCalls.length;
      outcome = await h.runtime.v7Boundary.attemptRemote(args, () => sink(channel));
      assert.equal(outcome.allowed, true, `${channel}: internal exact-approved control must be allowed`);
      assert.equal(sinkCalls.length, beforeAllowed + 1, `${channel}: the controlled sink is called exactly once`);
      assert.equal(outcome.entry.decision, 'allow');
    }

    // Real webhook telemetry adapter (ProactiveWebhookDeliverer's fetch is
    // wrapped through v7Boundary.wrapWebhookFetch): unknown + confidential are
    // stopped before the injected fetch; an internal exact approval reaches it.
    const fetchCalls = [];
    const guardedFetch = h.runtime.v7Boundary.wrapWebhookFetch(async () => {
      fetchCalls.push('fetch');
      return { status: 204 };
    });
    const unknownBody = JSON.stringify({ finding: { id: 'f_w298_unknown' }, note: 'W298 unknown telemetry marker' });
    let webhookRes = await guardedFetch(webhookUrl, { method: 'POST', body: unknownBody });
    assert.equal(webhookRes.status, 403);
    assert.match(String(webhookRes.statusText), /quarantine_unknown_classification/);
    assert.equal(fetchCalls.length, 0, 'unknown webhook telemetry never calls the fetch sink');
    const confDecl = await h.post('/api/v1/v7/egress/classifications', { classification: 'confidential', sourceId: 'finding:f_w298_unknown' });
    assert.equal(confDecl.status, 201);
    webhookRes = await guardedFetch(webhookUrl, { method: 'POST', body: unknownBody });
    assert.equal(webhookRes.status, 403);
    assert.match(String(webhookRes.statusText), /deny_classification_remote_prohibited/);
    assert.equal(fetchCalls.length, 0, 'confidential webhook telemetry never calls the fetch sink');

    const okBody = JSON.stringify({ finding: { id: 'f_w298_ok' }, note: 'W298 internal telemetry payload' });
    const okDecl = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', sourceId: 'finding:f_w298_ok' });
    assert.equal(okDecl.status, 201);
    webhookRes = await guardedFetch(webhookUrl, { method: 'POST', body: okBody });
    assert.equal(webhookRes.status, 403);
    assert.match(String(webhookRes.statusText), /deny_approval_(?:required|digest_mismatch)/);
    assert.equal(fetchCalls.length, 0);
    let ledger = await h.ledger();
    const webhookEntry = ledger.entries.filter((item) => item.operationId === 'webhook:f_w298_ok').at(-1);
    assert.ok(webhookEntry, 'webhook denial is ledgered');
    assert.equal(webhookEntry.channel, 'telemetry');
    const webhookApproval = await h.approveEgress(webhookEntry, { channels: ['telemetry'] });
    assert.equal(webhookApproval.status, 201, JSON.stringify(webhookApproval.body));
    webhookRes = await guardedFetch(webhookUrl, { method: 'POST', body: okBody });
    assert.equal(webhookRes.status, 204);
    assert.equal(fetchCalls.length, 1, 'an internal exact-approved webhook telemetry reaches the injected fetch exactly once');
  });
});

// ===========================================================================
// 5. Execution-policy approvals: expired, revoked and stale-digest approvals
//    cannot run; a fresh exact approval for the current revision can. (Fresh
//    approvals are the relaxed positive control proving the denials are causal.)
// ===========================================================================
test('V7.1 independent boundary validation: expired/revoked/stale-digest policy approvals cannot run; fresh exact approval can', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    h.createModel();
    assert.equal((await h.setBudget()).status, 201);
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.bootstrap.workspaceId, action: 'read', policyId: 'w298-approval-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    // --- expired ------------------------------------------------------------
    const p1 = await h.createPrompt(project.id, { promptText: 'W298 policy approval expires before this queued prompt runs.', mode: 'ask' });
    assert.equal(p1.status, 'waiting');
    assert.equal(p1.executionPolicy.decision, 'requires_approval');
    assert.match(String(p1.executionPolicy.operationDigest), /^sha256:[0-9a-f]{64}$/);
    const ap1 = await h.post('/api/v1/v7/policy/approvals', { promptId: p1.id, expiresAt: iso(h.clock.now + 1000) });
    assert.equal(ap1.status, 201, JSON.stringify(ap1.body));
    assert.equal(ap1.body.approval.operationDigest, p1.executionPolicy.operationDigest, 'approval binds the exact admission digest');
    await h.retry(project.id, p1.id);
    h.clock.now += 5000;
    let row = await h.drain(p1.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /approval_expired/);
    assert.equal(h.localCalls.length, 0, 'an expired approval never dispatches');
    // relaxed control: a fresh approval for the current (next) revision unlocks it
    const ap1b = await h.post('/api/v1/v7/policy/approvals', { promptId: p1.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(ap1b.status, 201, JSON.stringify(ap1b.body));
    assert.notEqual(ap1b.body.approval.approvalId, ap1.body.approval.approvalId);
    await h.retry(project.id, p1.id);
    row = await h.drain(p1.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 1, 'fresh exact approval dispatches once');
    const approvalsAfterP1 = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.ok(approvalsAfterP1.consumed.some((entry) => entry.approvalId === ap1b.body.approval.approvalId),
      'the fresh approval was consumed at the side-effect gate');

    // --- revoked ------------------------------------------------------------
    const p2 = await h.createPrompt(project.id, { promptText: 'W298 policy approval is revoked before this queued prompt runs.', mode: 'ask' });
    assert.equal(p2.status, 'waiting');
    const ap2 = await h.post('/api/v1/v7/policy/approvals', { promptId: p2.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(ap2.status, 201, JSON.stringify(ap2.body));
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'approval', id: ap2.body.approval.approvalId, reason: 'w298 revoke approval' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    await h.retry(project.id, p2.id);
    row = await h.drain(p2.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /approval_revoked/);
    assert.equal(h.localCalls.length, 1, 'a revoked approval never dispatches');
    // relaxed control: a fresh approval unlocks it
    const ap2b = await h.post('/api/v1/v7/policy/approvals', { promptId: p2.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(ap2b.status, 201, JSON.stringify(ap2b.body));
    await h.retry(project.id, p2.id);
    row = await h.drain(p2.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 2);

    // --- stale digest -------------------------------------------------------
    const p3 = await h.createPrompt(project.id, { promptText: 'W298 stale digest text will be amended after approval.', mode: 'ask' });
    assert.equal(p3.status, 'waiting');
    const ap3 = await h.post('/api/v1/v7/policy/approvals', { promptId: p3.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(ap3.status, 201, JSON.stringify(ap3.body));
    const oldDigest = ap3.body.approval.operationDigest;
    h.db.prepare('UPDATE prompt_runs SET prompt_text = prompt_text || ? WHERE id = ?').run(' (amended)', p3.id);
    await h.retry(project.id, p3.id);
    row = await h.drain(p3.id);
    assert.equal(row.status, 'blocked', 'approval for the old digest cannot run the amended operation');
    assert.match(String(row.error), /policy_requires_approval|approval_digest_mismatch/);
    assert.equal(h.localCalls.length, 2, 'a stale-digest approval never dispatches');
    // relaxed control: re-approve the CURRENT operation digest and revision
    const ap3b = await h.post('/api/v1/v7/policy/approvals', { promptId: p3.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(ap3b.status, 201, JSON.stringify(ap3b.body));
    assert.notEqual(ap3b.body.approval.operationDigest, oldDigest, 'the amended prompt changed the operation digest');
    await h.retry(project.id, p3.id);
    row = await h.drain(p3.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 3, 'the fresh exact-digest approval dispatches once');
  });
});

// ===========================================================================
// 6. Egress approvals (the separate exact-digest egress store): expired,
//    revoked and stale-digest approvals never reach the provider sink; a fresh
//    approval for the current digest does.
// ===========================================================================
test('V7.1 independent boundary validation: expired/revoked/stale-digest egress approvals cannot run; a fresh approval for the current digest can', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    assert.equal((await h.setBudget()).status, 201);
    assert.equal((await h.egressPolicy()).status, 200);
    const internalPrompt = async (text) => h.createPrompt(project.id, {
      promptText: text, mode: 'execute', metadata: { egress: { classification: 'internal' } },
    });
    const lastEntryFor = async (promptId) => {
      const body = await h.ledger();
      return body.entries.filter((item) => item.operationId === `prompt-run:${promptId}`).at(-1) ?? null;
    };

    // --- expired egress approval -------------------------------------------
    const a = await internalPrompt('W298 egress approval A will expire before its retry.');
    let row = await h.drain(a.id);
    assert.equal(row.status, 'blocked');
    let entry = await lastEntryFor(a.id);
    assert.ok(entry);
    assert.equal(entry.code, 'deny_approval_required');
    const apA = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: entry.operationDigest, classification: 'internal', destination: entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 1000),
    });
    assert.equal(apA.status, 201, JSON.stringify(apA.body));
    h.clock.now += 5000;
    await h.retry(project.id, a.id);
    row = await h.drain(a.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /deny_approval_expired/);
    assert.equal(h.executionCalls.length, 0, 'an expired egress approval never reaches the sink');
    // relaxed control: a fresh exact egress approval unlocks the retry
    const apAb = await h.approveEgress(entry);
    assert.equal(apAb.status, 201, JSON.stringify(apAb.body));
    await h.retry(project.id, a.id);
    row = await h.drain(a.id);
    assert.equal(h.executionCalls.length, 1, 'a fresh egress approval reaches the controlled sink once');
    entry = await lastEntryFor(a.id);
    assert.equal(entry.decision, 'allow');

    // --- revoked egress approval -------------------------------------------
    const b = await internalPrompt('W298 egress approval B will be revoked before its retry.');
    row = await h.drain(b.id);
    assert.equal(row.status, 'blocked');
    entry = await lastEntryFor(b.id);
    assert.ok(entry);
    const apB = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: entry.operationDigest, classification: 'internal', destination: entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(apB.status, 201, JSON.stringify(apB.body));
    const revokeB = await h.post(`/api/v1/v7/egress/approvals/${apB.body.approval.id}/revoke`, { reason: 'w298-revoke-egress' });
    assert.equal(revokeB.status, 200, JSON.stringify(revokeB.body));
    await h.retry(project.id, b.id);
    row = await h.drain(b.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /deny_approval_revoked/);
    assert.equal(h.executionCalls.length, 1, 'a revoked egress approval never reaches the sink');
    assert.equal((await h.approveEgress(entry)).status, 201);
    await h.retry(project.id, b.id);
    row = await h.drain(b.id);
    assert.equal(h.executionCalls.length, 2, 'a fresh egress approval after revocation reaches the sink');

    // --- stale digest -------------------------------------------------------
    const c = await internalPrompt('W298 egress approval C is bound to the original digest.');
    row = await h.drain(c.id);
    assert.equal(row.status, 'blocked');
    entry = await lastEntryFor(c.id);
    assert.ok(entry);
    const oldDigest = entry.operationDigest;
    const apC = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: entry.operationDigest, classification: 'internal', destination: entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(apC.status, 201, JSON.stringify(apC.body));
    // The provider-CLI egress payload is built from work_items.description (the
    // prompt text is only the admission/operation identity), so amend exactly
    // the outbound content the exact egress digest is computed over.
    const cWorkItem = h.db.prepare('SELECT work_item_id FROM prompt_runs WHERE id = ?').get(c.id).work_item_id;
    assert.ok(cWorkItem, 'the execute prompt has a work item whose description is the outbound payload');
    h.db.prepare('UPDATE work_items SET description = description || ? WHERE id = ?').run(' (amended)', cWorkItem);
    await h.retry(project.id, c.id);
    row = await h.drain(c.id);
    assert.equal(row.status, 'blocked', 'an approval for the original digest cannot run the amended prompt');
    assert.match(String(row.error), /deny_approval_|approval/);
    assert.equal(h.executionCalls.length, 2, 'a stale-digest egress approval never reaches the sink');
    entry = await lastEntryFor(c.id);
    assert.notEqual(entry.operationDigest, oldDigest, 'the amended prompt has a different exact digest');
    assert.equal(entry.decision, 'deny');
    // relaxed control: approve the CURRENT digest
    assert.equal((await h.approveEgress(entry)).status, 201);
    await h.retry(project.id, c.id);
    row = await h.drain(c.id);
    assert.equal(h.executionCalls.length, 3, 'a fresh approval for the current digest reaches the sink');
    entry = await lastEntryFor(c.id);
    assert.equal(entry.decision, 'allow');
  });
});

// ===========================================================================
// 7. ONE spending authority: two concurrent queued prompts compete for the
//    last 60 minor units -> exactly ONE dispatch; the loser is held (waiting)
//    with no reservation; raising the cap (relaxed control) releases it.
// ===========================================================================
test('V7.1 independent boundary validation: concurrent final spending allocation allows exactly one dispatch; raising the cap releases the held prompt', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    h.createModel();
    const budget = await h.setBudget({ dailyMinor: 60, monthlyMinor: 60 });
    assert.equal(budget.status, 201, JSON.stringify(budget.body));
    const first = await h.createPrompt(project.id, { promptText: 'W298 allocation one.', mode: 'ask' });
    const second = await h.createPrompt(project.id, { promptText: 'W298 allocation two.', mode: 'ask' });
    assert.equal(first.status, 'queued');
    assert.equal(second.status, 'queued');

    h.runtime.scheduler.start();
    let rows = [];
    for (let i = 0; i < 600; i += 1) {
      rows = h.db.prepare('SELECT * FROM prompt_runs ORDER BY rowid').all();
      if (rows.length >= 2 && rows.every((row) => ['completed', 'waiting', 'blocked'].includes(row.status))) break;
      await sleep(20);
    }
    await h.runtime.scheduler.stop({ timeoutMs: 2000 });

    const completed = rows.filter((row) => row.status === 'completed');
    const waiting = rows.filter((row) => row.status === 'waiting');
    assert.equal(completed.length, 1, 'exactly one concurrent prompt won the final allocation');
    assert.equal(waiting.length, 1, 'the loser is held waiting, never dispatched');
    assert.equal(h.localCalls.length, 1, 'only ONE real prompt dispatch happened');
    const heldMeta = JSON.parse(waiting[0].metadata_json || '{}');
    assert.equal(heldMeta.v7SpendingHold?.code, 'budget_exceeded');

    const st = h.runtime.v7Spending.status();
    assert.equal(st.promptReservationCount, 1, 'one prompt reservation exists; the denied allocation recorded nothing');
    assert.equal(st.outstandingPromptReservationCount, 0);
    assert.equal(st.operations.callCount, 1);
    assert.equal(st.operations.receiptCount, 1);
    assert.equal(st.budgets[0].windows.daily.amountMinor.remaining, 0, 'the 60 cap is exactly consumed once');
    const reservations = await h.get('/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    assert.equal(reservations.body.reservations.filter((entry) => entry.note === `v7:prompt:${first.id}` || entry.note === `v7:prompt:${second.id}`).length, 1,
      'exactly one of the two prompt attempts has a reservation');

    // Relaxed control: double the cap; the same held prompt is now released
    // and dispatches once (proving the hold was the cap, not a dead prompt).
    const raised = await h.setBudget({ dailyMinor: 120, monthlyMinor: 120 });
    assert.equal(raised.status, 201, JSON.stringify(raised.body));
    const heldId = waiting[0].id;
    if (h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(heldId).status === 'waiting') {
      const res = await h.post(`/api/v1/prompts/${heldId}/retry`, { projectId: project.id });
      assert.ok([200, 409].includes(res.status), `retry/promote after cap raise: ${res.status} ${JSON.stringify(res.body)}`);
    }
    h.runtime.scheduler.start();
    let released;
    for (let i = 0; i < 600; i += 1) {
      released = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(heldId);
      if (released && ['completed', 'blocked', 'failed', 'waiting'].includes(released.status)) break;
      await sleep(20);
    }
    await h.runtime.scheduler.stop({ timeoutMs: 2000 });
    assert.equal(released.status, 'completed', released.error ?? '');
    assert.equal(h.localCalls.length, 2, 'the released prompt dispatches once');
    assert.equal(h.runtime.v7Spending.status().promptReservationCount, 2, 'two reservations after the cap is raised');
    assert.equal(h.runtime.v7Spending.status().operations.receiptCount, 2);
  });
});

// ===========================================================================
// 8. Revoked/expired Full Admin grant and owner account switch block queued
//    work (claim and retry). Restoring the authority lets the retry run.
// ===========================================================================
test('V7.1 independent boundary validation: a revoked or expired grant and an account switch block queued work and retry until the authority is restored', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    h.createModel();
    assert.equal((await h.setBudget()).status, 201);
    const permission = await h.post('/api/v1/permissions/grants', { projectId: project.id });
    assert.equal(permission.status, 201, JSON.stringify(permission.body));
    const permissionGrantId = permission.body.id;
    assert.ok(permissionGrantId);
    const fullAdminPrompt = (text) => h.post('/api/v1/prompts', {
      projectId: project.id, promptText: text, mode: 'ask', permissionMode: 'full_admin', permissionGrantId,
    });
    const makeGrant = async (expiresAt) => {
      const res = await h.post('/api/v1/v7/policy/grants', {
        workspaceId: h.bootstrap.workspaceId, projectId: project.id, actions: ['read'], expiresAt, reason: 'w298 independent validation grant',
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.grant;
    };

    // --- revoked grant blocks a queued prompt --------------------------------
    const grant1 = await makeGrant(iso(h.clock.now + 3600_000));
    const q1 = await fullAdminPrompt('W298 full admin prompt whose grant will be revoked.');
    assert.equal(q1.status, 201, JSON.stringify(q1.body));
    assert.equal(q1.body.status, 'queued');
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'grant', id: grant1.grantId, reason: 'w298 revoke grant' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    let row = await h.drain(q1.body.id);
    assert.equal(row.status, 'blocked', 'a revoked grant blocks the queued prompt at claim');
    assert.match(String(row.error), /grant_revoked/);
    assert.equal(h.localCalls.length, 0, 'a revoked grant never dispatches');
    // relaxed control: a fresh active grant + retry runs
    const grantAfterRevoke = await makeGrant(iso(h.clock.now + 3600_000));
    await h.retry(project.id, q1.body.id);
    row = await h.drain(q1.body.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 1, 'a fresh grant lets the retry run once');
    // Retire that grant so the expiry scenario has exactly one candidate.
    assert.equal((await h.post('/api/v1/v7/policy/revoke', { kind: 'grant', id: grantAfterRevoke.grantId, reason: 'w298 retire grant' })).status, 200);

    // --- expired grant blocks a queued prompt ---------------------------------
    await makeGrant(iso(h.clock.now + 60_000));
    const q2 = await fullAdminPrompt('W298 full admin prompt whose grant will expire.');
    assert.equal(q2.status, 201, JSON.stringify(q2.body));
    h.clock.now += 120_000;
    row = await h.drain(q2.body.id);
    assert.equal(row.status, 'blocked', 'an expired grant blocks the queued prompt');
    assert.match(String(row.error), /grant_expired/);
    assert.equal(h.localCalls.length, 1, 'an expired grant never dispatches');
    // relaxed control: a fresh grant + retry runs
    await makeGrant(iso(h.clock.now + 3600_000));
    await h.retry(project.id, q2.body.id);
    row = await h.drain(q2.body.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 2);

    // --- account switch blocks queued work (and its retry) --------------------
    const q3 = await h.createPrompt(project.id, { promptText: 'W298 queued owner prompt invalidated by an account switch.', mode: 'ask' });
    assert.equal(q3.status, 'queued');
    const ownerAccountId = `acc_${h.bootstrap.owner.id}`;
    const ownerTenant = h.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(h.bootstrap.owner.id).tenant_id;
    h.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w298_switch', ?, 'w298-switch@example.invalid', 'W298 Switch', 'observer', 'active')").run(ownerTenant);
    h.db.prepare("INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES ('acc_w298_switch', 'u_w298_switch', 'active', ?, ?)").run(new Date().toISOString(), new Date().toISOString());
    const switched = await h.post('/api/v1/v7/policy/account/switch', { toAccountId: 'acc_w298_switch' });
    assert.equal(switched.status, 200, JSON.stringify(switched.body));
    assert.equal(switched.body.accountId, 'acc_w298_switch');
    row = await h.drain(q3.id);
    assert.equal(row.status, 'blocked', 'an account switch blocks the queued prompt at claim');
    assert.match(String(row.error), /account_mismatch/);
    assert.equal(h.localCalls.length, 2, 'account-switched work never dispatches');
    // relaxed control: switch back + retry runs
    const back = await h.post('/api/v1/v7/policy/account/switch', { toAccountId: ownerAccountId });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    await h.retry(project.id, q3.id);
    row = await h.drain(q3.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 3, 'after switching back the retry runs once');
  });
});

// ===========================================================================
// 9. Night Shift unattended marker fails closed without unattended
//    protections. The real materializer stamps the marker; the policy
//    evaluation reports the six missing protections; the scheduler blocks the
//    prompt with zero model calls. Isolated control: add the unattended marker
//    to an admitted prompt -> blocked on unattended_protection_missing; remove
//    it -> the same prompt completes.
// ===========================================================================
test('V7.1 independent boundary validation: a Night Shift unattended prompt fails closed without the six protections; removing the marker releases the same prompt', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    h.createModel();
    assert.equal((await h.setBudget()).status, 201);

    const materialized = h.runtime.nightShiftExecutor.materializePrompt({
      session: { id: 'ns_w298', workspaceId: h.bootstrap.workspaceId, ownerId: h.bootstrap.owner.id, currency: 'USD' },
      task: {
        id: 't_w298', projectId: project.id, title: 'Read-only review', category: 'read_only',
        digest: `sha256:${'a'.repeat(64)}`, tools: ['read_file'], writeScopes: [],
      },
      attempt: 1, dispatchId: 'd_w298', commandId: 'ns:w298:t_w298:1', nowIso: iso(h.clock.now),
    });
    const nsRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(materialized.id);
    assert.ok(nsRow, 'the real Night Shift materializer created the prompt row');
    const nsMeta = JSON.parse(nsRow.metadata_json);
    assert.equal(nsMeta.executionPolicy?.unattended, true, 'Night Shift prompt carries the unattended marker');
    assert.equal(nsMeta.v7ExecutionBoundary?.boundary, 'night_shift', 'Night Shift prompt carries the server-stamped boundary');
    const nsEval = h.runtime.v7Policy.evaluatePromptDispatch(nsRow, { phase: 'claim' });
    assert.equal(nsEval.boundary, 'night_shift', 'the policy runtime evaluates it on the night_shift boundary');
    assert.equal(nsEval.allowed, false, 'unattended work fails closed');
    const missingReason = (nsEval.reasons ?? []).find((reason) => reason.code === 'unattended_protection_missing');
    assert.ok(missingReason, `unattended_protection_missing must be a reason (${JSON.stringify(nsEval.reasons)})`);
    const missing = missingReason.detail?.missing ?? [];
    for (const protection of ['emergencyStop', 'budgetCeiling', 'approvalBinding', 'revocationCheck', 'toolAllowlist', 'executionReadiness']) {
      assert.ok(missing.includes(protection), `unattended protections are not wired: missing ${protection}`);
    }
    assert.equal(missing.length, 6, 'all six unattended protections are missing (no runtime evidence)');
    const nsDrained = await h.drain(materialized.id);
    assert.equal(nsDrained.status, 'blocked', 'the real scheduler blocks the Night Shift prompt');
    assert.equal(h.localCalls.length, 0, 'the Night Shift prompt never reaches the fake model');

    // Isolated unattended marker on an otherwise admitted prompt: the marker
    // alone makes dispatch fail closed; removing it lets the same prompt run.
    const admitted = await h.createPrompt(project.id, { promptText: 'W298 admitted prompt that receives the unattended marker.', mode: 'ask' });
    assert.equal(admitted.status, 'queued');
    h.db.prepare("UPDATE prompt_runs SET metadata_json = json_set(metadata_json, '$.executionPolicy.unattended', json('true')) WHERE id = ?").run(admitted.id);
    let row = await h.drain(admitted.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /unattended_protection_missing/);
    assert.equal(h.localCalls.length, 0);
    h.db.prepare("UPDATE prompt_runs SET metadata_json = json_remove(metadata_json, '$.executionPolicy.unattended') WHERE id = ?").run(admitted.id);
    await h.retry(project.id, admitted.id);
    row = await h.drain(admitted.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 1, 'removing the unattended marker allows the same prompt to run once');
  });
});

// ===========================================================================
// 10. No raw secret in ledger/state/log: a RESTRICTED secret prompt is denied
//     at admission and persisted in NO SQLite table and NO dataDir file.
//     A synthetic INTERNAL and CONFIDENTIAL marker never appears in the egress
//     ledger, boundary state, audit payloads, prompt steps, checkpoints or
//     non-database dataDir files. The allowed internal remote path is the
//     positive control (ledger holds an allow entry keyed by digest only).
// ===========================================================================
test('V7.1 independent boundary validation: no raw secret in ledger/state/log; boundary artefacts stay content-free while the internal exact-approved ledger allows by digest', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    assert.equal((await h.setBudget()).status, 201);
    assert.equal((await h.egressPolicy()).status, 200);

    // --- RESTRICTED secret: fail closed at admission, NOTHING persisted ------
    const secretPrompt = `Do not send this password ${MARKERS.secret} anywhere.`;
    const secretRes = await h.post('/api/v1/prompts', { projectId: project.id, promptText: secretPrompt, mode: 'execute' });
    assert.equal(secretRes.status, 403, JSON.stringify(secretRes.body));
    assert.equal(secretRes.body.code, 'classification_unknown');
    assert.equal(secretRes.body.promptCreated, false);
    assert.equal(JSON.stringify(secretRes.body).includes(MARKERS.secret), false, 'the denial response must not echo the secret');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0, 'no prompt row is written for a RESTRICTED secret');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM work_items').get().c, 0);
    assert.deepEqual(scanAllTablesFor(h.db, MARKERS.secret), [], 'a RESTRICTED secret marker must not be persisted in ANY SQLite table');
    assert.deepEqual(scanDirFor(h.dir, MARKERS.secret), [], 'no dataDir file (DB or log) may contain the RESTRICTED secret marker');
    assert.equal(h.executionCalls.length, 0);
    assert.equal(h.localCalls.length, 0);

    // --- CONFIDENTIAL prompt is queued locally, blocked at the remote gate --
    const conf = await h.createPrompt(project.id, {
      promptText: `W298 confidential note ${MARKERS.confidential} must stay local.`,
      mode: 'execute', metadata: { egress: { classification: 'confidential' } },
    });
    assert.equal(conf.executionPolicy.classification, 'confidential');
    let row = await h.drain(conf.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /classification_remote_prohibited/);
    assert.equal(h.executionCalls.length, 0);
    let ledger = await h.ledger();
    assertBoundaryArtifactsContentFree(h, ledger, MARKERS.confidential, 'confidential');
    // The raw marker does live in the local canonical prompt row — the absence
    // assertions above are therefore not vacuous.
    assert.ok(h.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(conf.id).prompt_text.includes(MARKERS.confidential),
      'sanity: the confidential marker is really present in the local canonical prompt row');

    // --- INTERNAL exact-approved remote path: ledger allows by digest only ---
    const internal = await h.createPrompt(project.id, {
      promptText: `Share this internal task ${MARKERS.internal} with the approved provider.`,
      mode: 'execute', metadata: { egress: { classification: 'internal' } },
    });
    row = await h.drain(internal.id);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /deny_approval_required/);
    assert.equal(h.executionCalls.length, 0);
    ledger = await h.ledger();
    let entry = ledger.entries.filter((item) => item.operationId === `prompt-run:${internal.id}`).at(-1);
    assert.ok(entry);
    assert.equal((await h.approveEgress(entry)).status, 201);
    await h.retry(project.id, internal.id);
    row = await h.drain(internal.id);
    assert.equal(h.executionCalls.length, 1);
    assert.ok(h.executionCalls[0].prompt.includes(MARKERS.internal), 'sanity: the exact outbound payload carried the internal marker');
    ledger = await h.ledger();
    entry = ledger.entries.filter((item) => item.operationId === `prompt-run:${internal.id}`).at(-1);
    assert.equal(entry.decision, 'allow');
    assert.equal(entry.code, 'allow_remote_with_basis');
    assert.ok(!JSON.stringify(ledger).includes(MARKERS.internal), 'the allow ledger entry must be content-free');
    assertBoundaryArtifactsContentFree(h, ledger, MARKERS.internal, 'internal');
    for (const item of ledger.entries) {
      assert.deepEqual(Object.keys(item).sort(), [...LEDGER_KEYS], 'ledger entries contain only the documented content-free whitelist keys');
    }
    // Every table hit for the internal marker is in the documented local
    // canonical/local-only records, never a boundary ledger/state/log artefact.
    const allInternalHits = scanAllTablesFor(h.db, MARKERS.internal);
    assert.ok(allInternalHits.includes('prompt_runs.prompt_text'), 'scan sanity: the local canonical prompt row carries the marker');
    assert.deepEqual(allInternalHits.filter((hit) => !LOCAL_CANONICAL_MARKER_FIELDS.has(hit)), [],
      'no boundary table may contain the raw internal marker');
    // Boundary state rows that exist are content-free for both markers. (The
    // policy state row is only materialised on an owner policy write; with the
    // flag ON and no writes the default policy is in memory.)
    assert.ok(h.db.prepare('SELECT 1 AS ok FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY), 'egress state row exists');
    assert.ok(h.db.prepare('SELECT 1 AS ok FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY), 'spending state row exists');
    for (const rowKey of [V7_EGRESS_STATE_KEY, V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY]) {
      const stateRow = h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(rowKey);
      if (!stateRow) continue;
      assert.equal(stateRow.value_json.includes(MARKERS.internal), false, `${rowKey} must not contain the raw internal marker`);
      assert.equal(stateRow.value_json.includes(MARKERS.confidential), false, `${rowKey} must not contain the raw confidential marker`);
    }
  });
});

// ===========================================================================
// 11. RED NEGATIVE CONTROL — FAILS AGAINST THE CURRENT APP (DEFECT W298-D1).
//
//     Direct POST /api/v1/execute must not send a work item whose classification
//     is confidential to the remote provider. Today the facade builds its ONE
//     classification snapshot for a direct execute from a synthetic prompt row
//     (description text + metadata only) and NEVER includes the work item's own
//     classification facts (the work_items.classification column and an owner
//     egress classification declaration with workItemId). The snapshot is then
//     registered for the egress final gate and applied as an override, so a
//     confidential work item is logged as "internal" and — once an approval
//     for that internal digest exists — reaches the controlled remote sink.
//
//     Root cause: executionBoundaryFacade.authorizeDirectExecute builds a
//     prompt-shaped row whose id is "work-item:<id>" and calls
//     resolvePromptClassification(row) -> egress.promptBoundaryClassification,
//     which only collects prompt sources for that synthetic row; the real
//     egress evaluateProviderCli collects collectWorkItemSources (declarations
//     by workItemId), then classificationForEgress overrides its primary
//     source with the snapshot. Both the column and a workItemId declaration
//     are therefore lost. Removing the facade resolver (test harness) restores
//     the egress work-item declaration (deny_classification_remote_prohibited),
//     which isolates the facade snapshot as the cause.
// ===========================================================================
test('V7.1 independent boundary validation: a confidential work-item classification fact must block direct /api/v1/execute from the remote sink (DEFECT W298-D1)', async () => {
  await withValidationHarness(async (h) => {
    const project = await h.createProject();
    assert.equal((await h.egressPolicy()).status, 200);

    const scenario = async ({ id, seedClassification = 'internal', declare = false }) => {
      h.seedWorkItem(project.id, { id, classification: seedClassification, title: `W298 work item ${id}`, description: 'W298 ordinary work item description wording' });
      if (declare) {
        const decl = await h.post('/api/v1/v7/egress/classifications', { classification: 'confidential', workItemId: id });
        assert.equal(decl.status, 201, JSON.stringify(decl.body));
      }
      const first = await h.post(`/api/v1/execute/${id}`, { projectId: project.id });
      const ledgerBody = await h.ledger();
      const entry = ledgerBody.entries.filter((item) => item.operationId === `work-item:${id}`).at(-1) ?? null;
      let afterApprovalCalls = null;
      let approvalStatus = null;
      let secondStatus = null;
      if (entry) {
        const approval = await h.post('/api/v1/v7/egress/approvals', {
          operationDigest: entry.operationDigest, classification: entry.classification,
          destination: entry.destination, channels: ['dispatch', 'retry'],
          basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
        });
        approvalStatus = approval.status;
        const callsBefore = h.executionCalls.length;
        const second = await h.post(`/api/v1/execute/${id}`, { projectId: project.id });
        secondStatus = second.status;
        afterApprovalCalls = h.executionCalls.length - callsBefore;
      }
      return { firstStatus: first.status, entry, approvalStatus, secondStatus, afterApprovalCalls };
    };

    // (a) owner egress declaration: POST /v7/egress/classifications { workItemId, classification:'confidential' }
    const declared = await scenario({ id: 'wi_w298_declared_confidential', declare: true });
    // (b) the canonical work_items.classification column itself says confidential
    const column = await scenario({ id: 'wi_w298_column_confidential', seedClassification: 'confidential' });

    // Root-cause isolation: clear the facade's classification resolver for one
    // final work item. The egress gate then derives the work-item declaration
    // itself (confidential -> deny_classification_remote_prohibited, zero sink).
    const rootCauseId = 'wi_w298_declared_root_cause';
    h.seedWorkItem(project.id, { id: rootCauseId, classification: 'internal', title: 'W298 root cause work item', description: 'W298 ordinary work item description wording' });
    assert.equal((await h.post('/api/v1/v7/egress/classifications', { classification: 'confidential', workItemId: rootCauseId })).status, 201);
    h.runtime.v7Egress.setBoundaryClassificationResolver(null);
    const rootCauseFirst = await h.post(`/api/v1/execute/${rootCauseId}`, { projectId: project.id });
    const rootCauseLedger = await h.ledger();
    const rootCauseEntry = rootCauseLedger.entries.filter((item) => item.operationId === `work-item:${rootCauseId}`).at(-1) ?? null;

    const callsBeforeAssert = h.executionCalls.length;
    assert.equal(declared.entry?.classification, 'confidential',
      `DEFECT W298-D1: egress ledger records classification "${declared.entry?.classification}" for a work item declared confidential via /v7/egress/classifications (first status ${declared.firstStatus}); expected confidential`);
    assert.equal(declared.afterApprovalCalls, 0,
      `DEFECT W298-D1: after an approval for the (wrong) internal digest, the declared-confidential work item reached the controlled remote provider sink ${declared.afterApprovalCalls} time(s) (second status ${declared.secondStatus})`);
    assert.equal(column.entry?.classification, 'confidential',
      `DEFECT W298-D1: egress ledger records classification "${column.entry?.classification}" for a work item whose work_items.classification column is confidential (first status ${column.firstStatus}); expected confidential`);
    assert.equal(column.afterApprovalCalls, 0,
      `DEFECT W298-D1: after an approval for the (wrong) internal digest, the confidential-column work item reached the controlled remote provider sink ${column.afterApprovalCalls} time(s) (second status ${column.secondStatus})`);
    assert.equal(rootCauseEntry?.classification, 'confidential', 'root cause: with the facade resolver cleared the egress gate reads the workItemId declaration');
    assert.match(String(rootCauseFirst.status), /^403$/, 'root cause: the declaration is denied (403 blocked) when the facade resolver does not override it');
    assert.ok(['deny_classification_remote_prohibited', 'classification_remote_prohibited'].includes(rootCauseEntry?.code),
      `root cause: expected the egress classification deny, got ${rootCauseEntry?.code}`);
    assert.equal(h.executionCalls.length, callsBeforeAssert, 'root cause: the declared-confidential work item never reaches the sink without the facade override');
  });
});
