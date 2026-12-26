// V7.1 INDEPENDENT execution-boundary validation — round 1 SW-298 / R04 /
// P0-03, P0-04, P0-11, QA-01 (11 tests, preserved) + round 2 SW-353 / P0-03 /
// P0-11 owner boundary sinks (S1-S9) + round 3 SW-365 revalidation on base
// 87cc548 (S8/S9 flipped to fixed behaviour, S10 bootstrap reopen rerun).
//
// Independent black-box negative-control tests against the CURRENT app, driven
// through the real opt-in flag SHALL_V7_BOUNDARY_FACADE=1:
//   * temp SQLite FILE through all 70 migrations + temp dataDir + temp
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
// W298-D1 (direct-execute classification snapshot) was fixed by c1932ee and is
// an ancestor of this base e6428c8, so the 11 preserved w298 tests all pass now.
// Round 2 (SW-353) added the sink harness + S1-S9. On base e6428c8 S8/S9 passed
// while recording open findings W353-D1 (curated /settings/models/install
// bypassed the model-install boundary + egress) and W353-F1 (knowledge
// write/delete family was unwrapped). SW-355 (w355, merged in 87cc548) fixed
// both; round 3 SW-365 flips S8/S9 to assert the fixed deny/approval/allow
// behaviour and adds S10 (fresh-DB bootstrap + reopen normal scope, SW-357 F1).
// Round 4 SW-375 fixes W353-R1: runtime/ollama/load|unload are now gated as
// model_load/model_unload and S11 asserts the fixed deny behaviour (adjacent
// model_remove + settings sync negative controls retained); models/discover and
// the model-evolution write family are gated in the w375 test file. Broader
// unwrapped families are still inventoried in the w365 report, which predates
// this fix; see docs/implementation/workstreams/v7-model-runtime-boundary.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  mkdtempSync, rmSync, writeFileSync, readdirSync, statSync, readFileSync,
  existsSync, mkdirSync, utimesSync, openSync, ftruncateSync, writeSync, closeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_EGRESS_STATE_KEY, providerCliDestination, webhookDestination } from '../src/egressRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { EGRESS_OUTBOUND_CHANNELS } from '../../../packages/shall-product/src/egressPolicy.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import { createCatalogAdapters } from '../../../packages/shall-plugins/src/adapters.js';
import { initializeInstall } from '../../../scripts/shall-updates.mjs';

// app.js resolves the ollama binary at module-evaluation time. Point it at
// /usr/bin/true BEFORE the dynamic import so an allowed legacy /models/install
// (the real spawn path) exits 0 instantly and never touches the network. The
// W298 prompt-boundary tests below do not use this binary.
process.env.SHALL_OLLAMA_BIN = existsSync('/usr/bin/true') ? '/usr/bin/true' : process.execPath;
const { createApp } = await import('../src/app.js');
const { localAIAdmissionTestOptions } = await import('./localAIAdmissionFixture.js'); // W876: synthetic trusted evidence/telemetry for the allowed local-model path

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// W869: both model install routes now also pass through mandatory runtime
// storage admission. The sink harness injects this trusted snapshot/inventory
// fixture (the shipped policy stays authoritative; 500 GiB free of 1 TiB and
// 1 GiB measured local-ai-models usage) so its boundary/egress assertions are
// deterministic and never depend on the host's real ~/.ollama/models state.
const STORAGE_RUNTIME_GIB = 1024 ** 3;
const HEALTHY_STORAGE_ADMISSION = Object.freeze({
  storageAdmissionSnapshot: Object.freeze({ totalBytes: 1024 * STORAGE_RUNTIME_GIB, freeBytes: 500 * STORAGE_RUNTIME_GIB }),
  storageAdmissionInventory: Object.freeze({
    categories: Object.freeze({ 'local-ai-models': Object.freeze({ bytes: 1 * STORAGE_RUNTIME_GIB, measured: true }) }),
  }),
});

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
  git(['init', '-q', '-b', 'main']);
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
      const runtime = createApp({ ...localAIAdmissionTestOptions(['w298-local']),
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
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'all 70 migrations applied on the temp SQLite file');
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

// ===========================================================================
// SW-353 — independent validation of the owner boundary SINKS (w331 + w339).
// The harness below is deliberately separate from the w298 prompt-boundary
// harness: it creates a runtime with the real env flag SHALL_V7_BOUNDARY_FACADE
// (OFF by default — no createApp option), a loopback IdP owner, a second
// verified non-owner, temp SQLite through all 70 migrations, temp dataDir,
// temp repair roots, a capture origin, a synthetic git adapter stub, a fake
// model-installer spawn and a temp managed-update root. No real provider,
// network, owner data or secret is used.
// ===========================================================================

const SINK_ORIGIN = 'https://app.example.com';
const SINK_BACKUP_PASSPHRASE = 'synthetic-correct-horse-battery-staple-353';
// Assembled from fragments so a repository secret scanner cannot mistake it
// for a credential. It is used only as a body/evidence/note value.
const SINK_MARKER = ['SYNTHETIC', 'W353', 'SINK', 'PRIVATE', 'MARKER', '91c4e7'].join('_');

function sinkManifest(version = '1.0.0') {
  return { ...toPluginManifest('git'), version };
}

function writeSinkOversizedLog(path, bytes = 5 * 1024 * 1024 + 2048) {
  const fd = openSync(path, 'wx', 0o600);
  try { ftruncateSync(fd, bytes); writeSync(fd, 'log-body', 0); } finally { closeSync(fd); }
}

function makeSinkRepairRoots(base) {
  const roots = {
    dataDir: join(base, 'repair-data'), backupDir: join(base, 'repair-backups'),
    runDir: join(base, 'repair-run'), logDir: join(base, 'repair-logs'),
    cacheDir: join(base, 'repair-cache'), tempDir: join(base, 'repair-tmp'),
  };
  for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(roots.runDir, 'local-runtime.json'), `${JSON.stringify({ schema: 1, pid: 4242, state: 'running', host: '127.0.0.1' })}\n`);
  writeFileSync(join(roots.runDir, 'local-runtime.lock'), JSON.stringify({ pid: 4243, createdAt: iso(BASE) }));
  writeSinkOversizedLog(join(roots.logDir, 'local-runtime.log'));
  const old = new Date(BASE - 30 * 24 * 60 * 60 * 1000);
  const oldTemp = new Date(BASE - 2 * 24 * 60 * 60 * 1000);
  writeFileSync(join(roots.cacheDir, 'old-cache.bin'), 'old cache bytes');
  utimesSync(join(roots.cacheDir, 'old-cache.bin'), old, old);
  writeFileSync(join(roots.cacheDir, 'fresh-cache.bin'), 'fresh cache bytes');
  writeFileSync(join(roots.tempDir, 'old-scratch.tmp'), 'old temp bytes');
  utimesSync(join(roots.tempDir, 'old-scratch.tmp'), oldTemp, oldTemp);
  writeFileSync(join(roots.tempDir, 'fresh-scratch.tmp'), 'fresh temp bytes');
  writeFileSync(join(roots.dataDir, 'owner-notes.txt'), 'owner data that must not change');
  writeFileSync(join(roots.backupDir, 'owner-backup.bak'), 'pre-existing owner backup');
  return roots;
}

/** Fake spawn seam for the curated model marketplace (v6.5 route). */
function createSinkInstallerSpawn() {
  const spawns = [];
  function spawnImpl(bin, args, opts) {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 4800 + spawns.length;
    spawns.push({ bin, args, opts });
    setImmediate(() => {
      try { child.stdout.emit('data', Buffer.from('100%\n')); } catch { /* ignore */ }
      try { child.emit('close', 0); } catch { /* ignore */ }
    });
    return child;
  }
  return { spawns, spawnImpl };
}

function assertSinkBlocked(res, { kind, code, classification, destinationId, decision = 'deny' }) {
  assert.equal(res.status, 403, `${kind}: ${JSON.stringify(res.body).slice(0, 1000)}`);
  if (code) assert.equal(res.body.code, code, `${kind}: ${JSON.stringify(res.body).slice(0, 600)}`);
  const b = res.body.executionBoundary;
  assert.ok(b && typeof b === 'object', `${kind}: denial must expose a structured executionBoundary`);
  assert.equal(b.schema, 'shall.executionBoundary.sink.v1');
  assert.equal(b.kind, kind);
  assert.equal(b.decision, decision);
  assert.equal(b.allowed, false);
  assert.match(String(b.operationDigest), /^sha256:[0-9a-f]{64}$/);
  assert.match(String(b.operationId), /^prompt-run:sink_/);
  if (classification) assert.equal(b.classification, classification);
  if (destinationId) assert.equal(b.destination?.id, destinationId);
  assert.ok(Array.isArray(b.reasons) && b.reasons.length > 0, `${kind}: denial carries reason codes`);
  return b;
}

async function withSinkValidationHarness(options, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
      // The ONLY activation switch under validation: the real env flag.
      // IMM-03: default-on is explicit here — facade OFF means the documented
      // both-switches opt-out (SHALL_V7_EXECUTION_POLICY=0), preserving the
      // pre-default-on transparent flow this pin describes.
      SHALL_V7_BOUNDARY_FACADE: options.facade === true ? '1' : undefined,
      SHALL_V7_EXECUTION_POLICY: options.facade === true ? undefined : '0',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w353-sink-'));
      const repo = fixtureRepo();
      const repairRoots = makeSinkRepairRoots(dir);
      const clock = { now: BASE };
      const pluginActionCalls = [];
      const spawn = createSinkInstallerSpawn();
      const baseAdapters = createCatalogAdapters();
      const realGit = baseAdapters.find((adapter) => adapter.id === 'git');
      assert.ok(realGit, 'catalog git adapter must exist');
      const gitStub = {
        ...realGit,
        healthCheck: async () => ({ ok: true, data: { available: true, version: 'w353-git-stub' } }),
        execute: async (actionId, params, ctx) => {
          pluginActionCalls.push({ actionId, params, ctx });
          return { ok: true, data: { stub: true, actionId }, meta: {} };
        },
      };
      const adapters = baseAdapters.map((adapter) => (adapter.id === 'git' ? gitStub : adapter));
      const runtime = createApp({ ...localAIAdmissionTestOptions(['w298-local']),
        dbPath: join(dir, 'w353-sink.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        ...(options.facade === true ? {
          v7PromptCostEstimator: () => ({
            pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
            category: 'prompt', source: 'w353-sink-validation',
          }),
          v7EgressRegion: 'test-region',
        } : {}),
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        repairRoots,
        repairNow: () => new Date(clock.now),
        repairDiagnostics: async () => ({ checks: [] }),
        repairIsPidAlive: () => false,
        captureAllowedOrigins: [SINK_ORIGIN],
        pluginAdapters: adapters,
        allowHealthRepairs: true,
        v7BackupPassphrase: SINK_BACKUP_PASSPHRASE,
        modelInstallerSpawn: spawn.spawnImpl,
        ...HEALTHY_STORAGE_ADMISSION,
        ...(options.ollamaRuntime ? { ollamaRuntime: options.ollamaRuntime } : {}),
      });
      const cleanup = async () => {
        try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
      };
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'all 70 migrations applied on the temp SQLite file');
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(app);
        const request = async (method, path, { body, cookie = owner.cookie } = {}) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return {
            status: res.status, body: data,
            boundaryHeader: res.headers.get('x-shall-execution-boundary'),
            headers: res.headers,
          };
        };
        const get = (path, cookie) => request('GET', path, { cookie });
        const post = (path, body, cookie) => request('POST', path, { body: body ?? {}, cookie });
        const put = (path, body, cookie) => request('PUT', path, { body: body ?? {}, cookie });
        const patch = (path, body, cookie) => request('PATCH', path, { body: body ?? {}, cookie });
        const del = (path, cookie) => request('DELETE', path, { cookie });
        const createProject = async (name = 'W353 sink validation project') => {
          const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name, repoPath: repo });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return { id: res.body.project.id, workspaceId: bootstrap.workspaceId };
        };
        const createManualPrompt = async (projectId, promptText = 'W353 synthetic manual execute prompt.') => {
          const res = await post('/api/v1/prompts', { projectId, promptText, mode: 'execute', permissionMode: 'manual' });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          assert.ok(res.body.proposalId, `a manual proposal must be created: ${JSON.stringify(res.body)}`);
          return res.body;
        };
        const addRule = async (effect, policyId) => {
          const res = await post('/api/v1/v7/policy/rules', {
            effect, policyId, workspaceId: bootstrap.workspaceId, action: 'execute',
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return policyId;
        };
        const revokeRule = async (policyId) => {
          const res = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: policyId });
          assert.equal(res.status, 200, JSON.stringify(res.body));
        };
        const auditRows = () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
          .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
        const boundaryAuditCount = () => db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c;
        const stateRowCount = (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c;
        const repairPreview = async () => {
          const res = await post('/api/v1/repairs/preview', {});
          assert.equal(res.status, 200, JSON.stringify(res.body));
          assert.match(res.body.fingerprint, /^[0-9a-f]{64}$/);
          return res.body.fingerprint;
        };
        const insertStaleRun = (projectId, id = 'stale-w353') => db.prepare(
          "INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode,lease_owner,lease_expires_at,heartbeat_at,attempts,cancel_requested,updated_at,started_at) VALUES (?,?,'stale repair fixture','running','execute','worker-1','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z',1,0,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')",
        ).run(id, projectId);
        const runStatus = (id) => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id).status;
        const createHealthPlan = async (projectId, staleId = 'stale-w353') => {
          insertStaleRun(projectId, staleId);
          const res = await post('/api/v1/health/repairs/plans', {
            projectId, actions: ['requeue_stale_leases'], reason: 'w353 owner repair plan',
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          assert.equal(res.body.persisted, true);
          return res.body.planId;
        };
        const makeKnowledge = async (projectId, content = 'W353 synthetic knowledge record') => {
          const res = await post('/api/v1/knowledge', {
            projectId, category: 'architecture', content, classification: 'internal',
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.id;
        };
        const knowledgeStatus = (id) => db.prepare('SELECT verification_status FROM knowledge_records WHERE id = ?').get(id).verification_status;
        const makeBackup = async () => {
          writeFileSync(join(dir, 'brand.json'), JSON.stringify({ brand: 'w353-v1-backup' }));
          const created = await post('/api/v1/v7/backups', { sources: ['settings'] });
          assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 1000));
          return created.body.backup.id;
        };
        const stageBackup = async (backupId) => {
          writeFileSync(join(dir, 'brand.json'), JSON.stringify({ brand: 'w353-v2-current' }));
          const future = new Date(clock.now + 60_000);
          utimesSync(join(dir, 'brand.json'), future, future);
          return post(`/api/v1/v7/backups/${backupId}/stage`, {
            selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
          });
        };
        const pluginRow = (id = 'git') => db.prepare('SELECT * FROM plugins WHERE id = ?').get(id) ?? null;
        const waitInstallJob = async (jobId) => {
          let job = null;
          for (let i = 0; i < 200; i += 1) {
            job = (await get(`/api/v1/models/install/${jobId}`)).body;
            if (job && (job.status === 'done' || job.status === 'failed')) return job;
            await sleep(10);
          }
          return job;
        };
        const withUpdateRoot = async (fn) => {
          const root = join(dir, 'update-root');
          const initialized = initializeInstall({
            root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
            files: { 'main.js': 'export const version = "1.0.0";\n' },
          });
          assert.equal(initialized.ok, true, JSON.stringify(initialized));
          const saved = process.env.SHALL_UPDATE_ROOT;
          process.env.SHALL_UPDATE_ROOT = root;
          try { return await fn(root); } finally {
            if (saved === undefined) delete process.env.SHALL_UPDATE_ROOT;
            else process.env.SHALL_UPDATE_ROOT = saved;
          }
        };
        try {
          return await run({
            runtime, app, db, bootstrap, owner, clock, dir, repo, repairRoots,
            pluginActionCalls, spawn,
            request, get, post, put, patch, del,
            createProject, createManualPrompt, addRule, revokeRule,
            auditRows, boundaryAuditCount, stateRowCount,
            repairPreview, insertStaleRun, runStatus, createHealthPlan,
            makeKnowledge, knowledgeStatus, makeBackup, stageBackup, pluginRow,
            waitInstallJob, withUpdateRoot,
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

// ===========================================================================
// S1. Default OFF = no SHALL_V7_BOUNDARY_FACADE. Every representative sink
//     family works as before, with zero policy / spending / egress state and
//     zero v7.boundary.sink audit rows.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): default OFF leaves every representative owner sink family working with zero boundary state', async () => {
  await withSinkValidationHarness({ facade: false }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'facade is inactive by default (no env flag)');
    const project = await h.createProject();

    // ---- permission decide + revoke-all ------------------------------------
    const created = await h.createManualPrompt(project.id, 'W353 OFF permission prompt.');
    const decided = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, { decision: 'approve_once' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.proposal.state, 'approved');
    assert.equal(decided.body.promptStatus, 'queued');
    const grant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    const revokedAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id });
    assert.equal(revokedAll.status, 200, JSON.stringify(revokedAll.body));
    assert.equal(revokedAll.body.revoked, 1);

    // ---- capture opt-in -----------------------------------------------------
    const optIn = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(optIn.status, 200, JSON.stringify(optIn.body));
    const optInNow = await h.get('/api/v1/capture/opt-in');
    assert.equal(optInNow.status, 200, JSON.stringify(optInNow.body));
    assert.equal(optInNow.body.optIn.finder, true);
    assert.equal(optInNow.body.optIn.screenshots, true);

    // ---- diagnostics safe repair (preview -> apply) ------------------------
    const fingerprint = await h.repairPreview();
    const repaired = await h.post('/api/v1/repairs/apply', {
      planFingerprint: fingerprint, confirm: true, confirmedBy: 'W353 OFF Owner',
    });
    assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
    assert.equal(repaired.body.outcome, 'applied');
    assert.equal(existsSync(join(h.repairRoots.runDir, 'local-runtime.lock')), false, 'the allowed repair removed the stale lock');

    // ---- plugin install -> enable -> action --------------------------------
    const installed = await h.post('/api/v1/plugins/install', { manifest: sinkManifest() });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));
    const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(h.pluginRow().enabled, 1);
    const action = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(action.status, 200, JSON.stringify(action.body));
    assert.equal(h.pluginActionCalls.length, 1, 'the plugin adapter executor ran once with the boundary OFF');

    // ---- backup create -> stage -> live commit -----------------------------
    const backupId = await h.makeBackup();
    const staged = await h.stageBackup(backupId);
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;
    assert.ok(stagingId);
    const committed = await h.post(`/api/v1/v7/backups/staging/${stagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(committed.status, 200, JSON.stringify(committed.body).slice(0, 1000));
    assert.equal(committed.body.committed, true);
    assert.equal(readFileSync(join(h.dir, 'brand.json'), 'utf8'), '{"brand":"w353-v1-backup"}', 'the live commit restored the backup bytes with the boundary OFF');

    // ---- model install (real /models/install handler; injected ollama bin) -
    const install = await h.post('/api/v1/models/install', { identifier: 'w353/model-fixture' });
    assert.equal(install.status, 202, JSON.stringify(install.body));
    assert.ok(install.body.jobId, 'the allowed model install starts a job with the boundary OFF');
    const installJob = await h.waitInstallJob(install.body.jobId);
    assert.equal(installJob.status, 'done', JSON.stringify(installJob));

    // ---- update channel -----------------------------------------------------
    await h.withUpdateRoot(async () => {
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'stable');
      const changed = await h.post('/api/v1/updates/channel', { channel: 'beta' });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(changed.body.channel, 'beta');
    });

    // ---- knowledge verify ---------------------------------------------------
    const knowledgeId = await h.makeKnowledge(project.id);
    assert.equal(h.knowledgeStatus(knowledgeId), 'unverified');
    const verified = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId: project.id, evidence: 'w353 OFF evidence' });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(h.knowledgeStatus(knowledgeId), 'verified');

    // ---- health repair plan apply ------------------------------------------
    const planId = await h.createHealthPlan(project.id);
    const applied = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'w353 OFF apply' });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.status, 'completed');
    assert.equal(h.runStatus('stale-w353'), 'queued');

    // ---- no boundary/policy state at all -----------------------------------
    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.stateRowCount(key), 0, `${key} must not be created when the facade is OFF`);
    }
    assert.equal(h.boundaryAuditCount(), 0, 'no v7.boundary.sink audit row is written when the facade is OFF');
    assert.equal(h.spawn.spawns.length, 0, 'the legacy /models/install handler does not use the marketplace spawn seam');
  });
});

// ===========================================================================
// S2. SHALL_V7_BOUNDARY_FACADE=1, default owner policy: permission decide /
//     revoke-all, capture opt-in, diagnostics repair, plugin install/enable/
//     action and backup stage/live commit are allowed, perform their effect,
//     and emit one structured content-free allow audit each.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): flag ON allows permission, capture, repair, plugin and backup families with structured content-free allow audits', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    assert.ok(h.runtime.v7Boundary, 'SHALL_V7_BOUNDARY_FACADE=1 activates the facade');
    assert.equal(h.runtime.v7Boundary.status().enabled, true);
    assert.equal(h.runtime.v7Boundary.status().flag, 'SHALL_V7_BOUNDARY_FACADE');
    const project = await h.createProject();

    // ---- permission proposal decide + revoke-all ---------------------------
    const created = await h.createManualPrompt(project.id, 'W353 ON permission prompt.');
    const decided = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, {
      decision: 'approve_once', note: SINK_MARKER,
    });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.proposal.state, 'approved');
    assert.equal(decided.body.promptStatus, 'queued');

    const grant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    const revokedAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: SINK_MARKER });
    assert.equal(revokedAll.status, 200, JSON.stringify(revokedAll.body));
    assert.equal(revokedAll.body.revoked, 1);

    // ---- capture opt-in -----------------------------------------------------
    const optIn = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assert.equal(optIn.status, 200, JSON.stringify(optIn.body));
    const optInNow = await h.get('/api/v1/capture/opt-in');
    assert.equal(optInNow.body.optIn.finder, true);
    assert.equal(optInNow.body.optIn.screenshots, true);

    // ---- diagnostics safe repair -------------------------------------------
    const fingerprint = await h.repairPreview();
    const repaired = await h.post('/api/v1/repairs/apply', {
      planFingerprint: fingerprint, confirm: true, confirmedBy: SINK_MARKER,
    });
    assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
    assert.equal(repaired.body.outcome, 'applied');
    assert.equal(existsSync(join(h.repairRoots.runDir, 'local-runtime.lock')), false);

    // ---- plugin install -> enable -> action ---------------------------------
    const installed = await h.post('/api/v1/plugins/install', { manifest: sinkManifest() });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));
    const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(h.pluginRow().enabled, 1);
    const action = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(action.status, 200, JSON.stringify(action.body));
    assert.equal(action.body.ok, true, JSON.stringify(action.body));
    assert.equal(h.pluginActionCalls.length, 1, 'the allowed plugin action reached the adapter once');

    // ---- backup create -> stage -> live commit ------------------------------
    const backupId = await h.makeBackup();
    const staged = await h.stageBackup(backupId);
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;
    const committed = await h.post(`/api/v1/v7/backups/staging/${stagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(committed.status, 200, JSON.stringify(committed.body).slice(0, 1000));
    assert.equal(committed.body.committed, true);
    assert.equal(readFileSync(join(h.dir, 'brand.json'), 'utf8'), '{"brand":"w353-v1-backup"}');

    // ---- allow audit rows: normalised + content-free -----------------------
    const rows = h.auditRows();
    const expected = {
      permission_proposal_decide: ['internal', 'local:runtime'],
      permission_revoke_all: ['internal', 'local:runtime'],
      capture_opt_in: ['internal', 'local:capture'],
      repair_apply: ['internal', 'local:repair'],
      plugin_install: ['confidential', 'local:plugin'],
      plugin_enable: ['confidential', 'local:plugin'],
      plugin_action: ['confidential', 'local:plugin'],
      backup_create: ['internal', 'local:backup'],
      backup_stage: ['confidential', 'local:backup'],
      backup_restore_commit: ['confidential', 'local:backup'],
    };
    const auditKeys = [
      'action', 'allowed', 'at', 'boundary', 'category', 'classification', 'code', 'cost',
      'decision', 'destination', 'detailsSha256', 'egress', 'kind', 'operationDigest',
      'operationId', 'operationKeySha256', 'operationRevision', 'reasons', 'schema', 'scope',
    ].sort();
    for (const [kind, [classification, destinationId]] of Object.entries(expected)) {
      const row = rows.find((entry) => entry.payload.kind === kind && entry.payload.allowed === true);
      assert.ok(row, `expected an allow audit row for ${kind}`);
      const p = row.payload;
      assert.equal(p.schema, 'shall.executionBoundary.sink.v1');
      assert.equal(p.decision, 'allow');
      assert.equal(p.action, 'execute');
      assert.equal(p.category, 'execute');
      assert.match(String(p.operationDigest), /^sha256:[0-9a-f]{64}$/);
      assert.match(String(p.operationId), /^prompt-run:sink_/);
      assert.equal(p.classification, classification, `${kind} classification`);
      assert.equal(p.destination.id, destinationId, `${kind} destination`);
      assert.equal(p.destination.locality, 'local');
      assert.equal(p.cost.basis, 'included');
      assert.equal(p.scope, 'project', `${kind} normal-scope audit row`);
      assert.deepEqual(Object.keys(p).sort(), auditKeys, `${kind} audit payload keys must be the content-free whitelist`);
    }

    // Raw body/evidence/note markers never reach the boundary audit, egress
    // ledger or persisted boundary state. (The boundary audit stores only the
    // sha256 of the details + operation key.)
    const boundaryPayloadText = JSON.stringify(rows.map((row) => row.payload));
    assert.equal(boundaryPayloadText.includes(SINK_MARKER), false, 'no raw request-body/evidence marker may reach the boundary audit');
    const allAuditHits = h.db.prepare("SELECT action, COUNT(*) AS c FROM audit_events WHERE instr(COALESCE(payload_json, ''), ?) > 0 GROUP BY action").all(SINK_MARKER);
    assert.deepEqual(allAuditHits, [], `no raw marker may reach ANY audit_events payload (hits: ${JSON.stringify(allAuditHits)})`);
    const ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    assert.equal(JSON.stringify(ledger).includes(SINK_MARKER), false, 'no raw marker in the egress ledger');
    const settingsText = JSON.stringify(h.db.prepare('SELECT key, value_json FROM workforce_settings').all());
    assert.equal(settingsText.includes(SINK_MARKER), false, 'no raw marker in persisted boundary state rows');
  });
});

// ===========================================================================
// S3. SHALL_V7_BOUNDARY_FACADE=1 + an owner deny rule on action execute:
//     permission approve_once / grant create, capture opt-in, diagnostics
//     repair apply, plugin install / enable / action and backup stage / live
//     commit are blocked (403, structured) BEFORE the effect. W374-F2: the
//     safety-reducing permission revoke-all is evaluated/audited but NOT
//     blocked. Revoking the rule restores each effect.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): flag ON deny blocks permission, capture, repair, plugin and backup sinks with zero side effects, then revoke restores them', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    const created = await h.createManualPrompt(project.id, 'W353 deny-gated permission prompt.');
    const seededGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assert.equal(seededGrant.status, 201, JSON.stringify(seededGrant.body));
    const grantId = seededGrant.body.id;
    const fingerprint = await h.repairPreview();
    const lockPath = join(h.repairRoots.runDir, 'local-runtime.lock');
    const lockBefore = readFileSync(lockPath, 'utf8');

    await h.addRule('deny', 'w353-deny-w331-family');

    // ---- permission: decide, grant create, revoke-all ---------------------
    const deniedDecide = await h.post(`/api/v1/permission-proposals/${created.proposalId}/decide`, { decision: 'approve_once' });
    const decideBoundary = assertSinkBlocked(deniedDecide, { kind: 'permission_proposal_decide', code: 'policy_denied', classification: 'internal' });
    assert.equal(decideBoundary.destination.locality, 'local');
    assert.equal(deniedDecide.boundaryHeader, 'denied');
    assert.equal((await h.get(`/api/v1/permission-proposals/${created.proposalId}`)).body.state, 'pending', 'denied decide leaves the proposal pending');
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(created.id).status, 'waiting', 'denied decide leaves the prompt waiting');

    const deniedGrant = await h.post('/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 });
    assertSinkBlocked(deniedGrant, { kind: 'permission_grant_create', code: 'policy_denied', classification: 'internal' });
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, 1, 'denied grant create wrote no new grant');

    // W374-F2: revoke-all is safety-reducing permission admin; the execute
    // deny gate is still evaluated/audited but no longer blocks the effect.
    const allowedRevokeAll = await h.post('/api/v1/permissions/revoke-all', { projectId: project.id, reason: 'w374-f2 safety revoke-all under execute-deny' });
    assert.equal(allowedRevokeAll.status, 200, JSON.stringify(allowedRevokeAll.body));
    assert.equal(allowedRevokeAll.body.revoked, 1);
    const grantsStatus = await h.get(`/api/v1/permissions/status?projectId=${project.id}`);
    assert.equal(grantsStatus.status, 200, JSON.stringify(grantsStatus.body));
    assert.equal(grantsStatus.body.activeGrants.some((grant) => grant.id === grantId), false,
      'W374-F2: the safety revoke-all is not blocked by execute-deny and leaves the seeded grant revoked');

    // ---- capture opt-in denied before the policy changes ------------------
    const optInBefore = (await h.get('/api/v1/capture/opt-in')).body.optIn;
    const deniedOptIn = await h.put('/api/v1/capture/opt-in', { finder: true, screenshots: true });
    assertSinkBlocked(deniedOptIn, { kind: 'capture_opt_in', code: 'policy_denied', classification: 'internal', destinationId: 'local:capture' });
    assert.deepEqual((await h.get('/api/v1/capture/opt-in')).body.optIn, optInBefore, 'denied capture opt-in changed nothing');

    // ---- diagnostics repair apply denied before the file change ------------
    const deniedRepair = await h.post('/api/v1/repairs/apply', {
      planFingerprint: fingerprint, confirm: true, confirmedBy: 'W353 Denied Owner',
    });
    assertSinkBlocked(deniedRepair, { kind: 'repair_apply', code: 'policy_denied', classification: 'internal', destinationId: 'local:repair' });
    assert.equal(readFileSync(lockPath, 'utf8'), lockBefore, 'denied repair apply left the stale lock file unchanged');
    assert.equal(existsSync(join(h.repairRoots.dataDir, 'repair-audit.sqlite')), false, 'denied repair apply wrote no repair audit database');

    // ---- plugin install / enable / action denied before each effect --------
    const deniedInstall = await h.post('/api/v1/plugins/install', { manifest: sinkManifest() });
    assertSinkBlocked(deniedInstall, { kind: 'plugin_install', code: 'policy_denied', classification: 'confidential', destinationId: 'local:plugin' });
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM plugins').get().c, 0, 'denied plugin install wrote no plugin row');
    assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM plugin_events WHERE plugin_id = 'git'").get().c, 0, 'denied plugin install wrote no plugin event');

    await h.revokeRule('w353-deny-w331-family');
    const installed = await h.post('/api/v1/plugins/install', { manifest: sinkManifest() });
    assert.equal(installed.status, 201, JSON.stringify(installed.body));

    await h.addRule('deny', 'w353-deny-enable');
    const deniedEnable = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assertSinkBlocked(deniedEnable, { kind: 'plugin_enable', code: 'policy_denied', classification: 'confidential', destinationId: 'local:plugin' });
    assert.equal(h.pluginRow().enabled, 0, 'denied enable leaves the plugin disabled');
    await h.revokeRule('w353-deny-enable');
    const enabled = await h.post('/api/v1/plugins/git/enable', { acknowledgePermissions: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(h.pluginRow().enabled, 1);

    await h.addRule('deny', 'w353-deny-action');
    const deniedAction = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assertSinkBlocked(deniedAction, { kind: 'plugin_action', code: 'policy_denied', classification: 'confidential', destinationId: 'local:plugin' });
    assert.equal(h.pluginActionCalls.length, 0, 'denied plugin action never invoked the adapter');
    await h.revokeRule('w353-deny-action');
    const allowedAction = await h.post('/api/v1/plugins/git/action', { actionId: 'status', params: {} });
    assert.equal(allowedAction.status, 200, JSON.stringify(allowedAction.body));
    assert.equal(allowedAction.body.ok, true, JSON.stringify(allowedAction.body));
    assert.equal(h.pluginActionCalls.length, 1);

    // ---- backup stage + live commit denied before any write ----------------
    const backupId = await h.makeBackup();
    writeFileSync(join(h.dir, 'brand.json'), '{"brand":"w353-v2-current"}');
    const future = new Date(h.clock.now + 60_000);
    utimesSync(join(h.dir, 'brand.json'), future, future);

    await h.addRule('deny', 'w353-deny-backup');
    const deniedStage = await h.post(`/api/v1/v7/backups/${backupId}/stage`, {
      selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'],
    });
    assertSinkBlocked(deniedStage, { kind: 'backup_stage', code: 'policy_denied', classification: 'confidential', destinationId: 'local:backup' });
    assert.equal((await h.get('/api/v1/v7/backups/staging')).body.staging.length, 0, 'denied stage created no staging record');
    await h.revokeRule('w353-deny-backup');

    const staged = await h.stageBackup(backupId);
    assert.equal(staged.status, 200, JSON.stringify(staged.body).slice(0, 1000));
    const stagingId = staged.body.staging.stagingId;

    await h.addRule('deny', 'w353-deny-live-commit');
    const deniedCommit = await h.post(`/api/v1/v7/backups/staging/${stagingId}/commit`, { target: 'live', confirm: true });
    assertSinkBlocked(deniedCommit, { kind: 'backup_restore_commit', code: 'policy_denied', classification: 'confidential', destinationId: 'local:backup' });
    assert.equal(readFileSync(join(h.dir, 'brand.json'), 'utf8'), '{"brand":"w353-v2-current"}', 'denied live commit did not write the live file');
    await h.revokeRule('w353-deny-live-commit');

    const committed = await h.post(`/api/v1/v7/backups/staging/${stagingId}/commit`, { target: 'live', confirm: true });
    assert.equal(committed.status, 200, JSON.stringify(committed.body).slice(0, 1000));
    assert.equal(committed.body.committed, true);
    assert.equal(readFileSync(join(h.dir, 'brand.json'), 'utf8'), '{"brand":"w353-v1-backup"}');

    // ---- every denied operation left a structured deny audit row -----------
    const deniedRows = h.auditRows().filter((row) => row.payload.allowed === false);
    const deniedKinds = new Map(deniedRows.map((row) => [row.payload.kind, row.payload]));
    for (const kind of [
      'permission_proposal_decide', 'permission_grant_create', 'permission_revoke_all',
      'capture_opt_in', 'repair_apply', 'plugin_install', 'plugin_enable', 'plugin_action',
      'backup_stage', 'backup_restore_commit',
    ]) {
      const payload = deniedKinds.get(kind);
      assert.ok(payload, `expected a deny audit row for ${kind}`);
      assert.equal(payload.decision, 'deny');
      assert.equal(payload.code, 'policy_denied');
      assert.match(String(payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
    }
    assert.ok(h.auditRows().some((row) => row.payload.kind === 'plugin_action' && row.payload.allowed === true),
      'the allowed action after revoke has an allow audit row');
  });
});

// ===========================================================================
// S4. The w339 local families — health repair plan apply, knowledge verify,
//     app update channel — are denied before effect under a deny rule and
//     allowed (with an allow audit) once the rule is revoked.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): flag ON blocks health repair apply, knowledge verify and update channel on deny and allows each after revoke', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    await h.withUpdateRoot(async () => {
      const knowledgeId = await h.makeKnowledge(project.id);
      assert.equal(h.knowledgeStatus(knowledgeId), 'unverified');
      const planId = await h.createHealthPlan(project.id);
      assert.equal(h.runStatus('stale-w353'), 'running');
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'stable');

      await h.addRule('deny', 'w353-deny-w339-locals');

      const deniedApply = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'must not apply' });
      assertSinkBlocked(deniedApply, { kind: 'health_repair_apply', code: 'policy_denied', classification: 'internal', destinationId: 'local:repair' });
      assert.equal(h.runStatus('stale-w353'), 'running', 'denied health repair apply leaves the stale run running');
      assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.health.repair_apply'").get().c, 0,
        'denied health repair apply wrote no health apply audit event');

      const deniedVerify = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId: project.id, evidence: 'must not verify' });
      assertSinkBlocked(deniedVerify, { kind: 'knowledge_verify', code: 'policy_denied', classification: 'internal', destinationId: 'local:knowledge' });
      assert.equal(h.knowledgeStatus(knowledgeId), 'unverified', 'denied knowledge verify leaves the record unverified');
      assert.equal(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'knowledge.verified'").get().c, 0,
        'denied knowledge verify wrote no knowledge.verified audit event');

      const deniedChannel = await h.post('/api/v1/updates/channel', { channel: 'beta' });
      assertSinkBlocked(deniedChannel, { kind: 'app_update_channel', code: 'policy_denied', classification: 'internal', destinationId: 'local:runtime' });
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'stable', 'denied update channel write changed nothing');

      await h.revokeRule('w353-deny-w339-locals');

      const applied = await h.post(`/api/v1/health/repairs/${planId}/apply`, { confirm: true, reason: 'allowed apply' });
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      assert.equal(applied.body.status, 'completed');
      assert.equal(h.runStatus('stale-w353'), 'queued');

      const verified = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId: project.id, evidence: 'allowed evidence' });
      assert.equal(verified.status, 200, JSON.stringify(verified.body));
      assert.equal(verified.body.verificationStatus, 'verified');
      assert.equal(h.knowledgeStatus(knowledgeId), 'verified');

      const changed = await h.post('/api/v1/updates/channel', { channel: 'beta' });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal(changed.body.channel, 'beta');
      assert.equal((await h.get('/api/v1/updates/status')).body.channel, 'beta');

      const rows = h.auditRows();
      for (const [kind, destinationId] of [
        ['health_repair_apply', 'local:repair'], ['knowledge_verify', 'local:knowledge'], ['app_update_channel', 'local:runtime'],
      ]) {
        assert.ok(rows.some((row) => row.payload.kind === kind && row.payload.allowed === true && row.payload.classification === 'internal'
          && row.payload.destination.id === destinationId), `expected an allow audit row for ${kind}`);
        assert.ok(rows.some((row) => row.payload.kind === kind && row.payload.allowed === false && row.payload.code === 'policy_denied'),
          `expected a deny audit row for ${kind}`);
      }
    });
  });
});

// ===========================================================================
// S5. requires_approval on a sink: the approval is bound to the exact
//     operation digest; a wrong-digest approval, a changed (stale) request
//     body, an expired approval and a revoked approval all fail closed; one
//     exact approval unlocks exactly one effect and is consumed once.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): sink requires_approval binds the exact digest; wrong, stale, expired and revoked approvals do not authorize', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    await h.addRule('requires_approval', 'w353-requires-capture-opt-in');

    const bodyA = { finder: true, screenshots: false };
    const first = await h.put('/api/v1/capture/opt-in', bodyA);
    const b1 = assertSinkBlocked(first, {
      kind: 'capture_opt_in', code: 'policy_requires_approval', decision: 'requires_approval',
      classification: 'internal', destinationId: 'local:capture',
    });
    const op = b1.operation;
    assert.ok(op && op.operationId && op.details, 'the approval denial exposes exact operation facts');
    assert.equal(op.action, 'execute');
    assert.equal(op.revision, 1);
    assert.equal(typeof op.details.promptSha256, 'string');
    const optBefore = (await h.get('/api/v1/capture/opt-in')).body.optIn;

    // ---- wrong digest: same operation id/details shape, different sha256 ----
    const wrong = await h.post('/api/v1/v7/policy/approvals', {
      operation: { ...op, details: { ...op.details, promptSha256: '0'.repeat(64) } },
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
    assert.notEqual(wrong.body.approval.operationDigest, b1.operationDigest, 'the mutated details yield a different digest');
    const wrongAttempt = await h.put('/api/v1/capture/opt-in', bodyA);
    assertSinkBlocked(wrongAttempt, {
      kind: 'capture_opt_in', code: 'policy_requires_approval', decision: 'requires_approval',
    });
    assert.deepEqual((await h.get('/api/v1/capture/opt-in')).body.optIn, optBefore, 'a wrong-digest approval changed nothing');

    // ---- exact approval: unlocks the original body only --------------------
    const exact = await h.post('/api/v1/v7/policy/approvals', {
      operation: op, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(exact.status, 201, JSON.stringify(exact.body));
    assert.equal(exact.body.approval.operationDigest, b1.operationDigest);

    // A changed request body is a different operation digest: the approval for
    // the earlier body is stale and must not authorize it.
    const changedBody = { finder: true, screenshots: true };
    const staleAttempt = await h.put('/api/v1/capture/opt-in', changedBody);
    assertSinkBlocked(staleAttempt, {
      kind: 'capture_opt_in', code: 'policy_requires_approval', decision: 'requires_approval',
    });
    assert.notEqual(staleAttempt.body.executionBoundary.operationDigest, b1.operationDigest,
      'changing the request body changes the operation digest');
    assert.deepEqual((await h.get('/api/v1/capture/opt-in')).body.optIn, optBefore, 'the stale approval did not change the opt-in');

    // The original body is unlocked, once.
    const allowed = await h.put('/api/v1/capture/opt-in', bodyA);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    const optAfter = (await h.get('/api/v1/capture/opt-in')).body.optIn;
    assert.equal(optAfter.finder, true);
    assert.notEqual(optAfter.screenshots, true);

    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.equal(approvals.consumed.filter((entry) => entry.approvalId === exact.body.approval.approvalId).length, 1,
      'the exact approval is consumed exactly once');
    assert.notEqual(approvals.approvals.find((entry) => entry.approvalId === exact.body.approval.approvalId).consumedAt, null);

    const replay = await h.put('/api/v1/capture/opt-in', bodyA);
    assertSinkBlocked(replay, { kind: 'capture_opt_in', code: 'approval_consumed' });

    // ---- expired approval ----------------------------------------------------
    const bodyB = { finder: false, screenshots: true };
    const second = await h.put('/api/v1/capture/opt-in', bodyB);
    assertSinkBlocked(second, {
      kind: 'capture_opt_in', code: 'policy_requires_approval', decision: 'requires_approval',
    });
    const expiring = await h.post('/api/v1/v7/policy/approvals', {
      operation: second.body.executionBoundary.operation, expiresAt: iso(h.clock.now + 60_000),
    });
    assert.equal(expiring.status, 201, JSON.stringify(expiring.body));
    h.clock.now += 120_000;
    const expired = await h.put('/api/v1/capture/opt-in', bodyB);
    assertSinkBlocked(expired, { kind: 'capture_opt_in', code: 'approval_expired' });
    assert.deepEqual((await h.get('/api/v1/capture/opt-in')).body.optIn, optAfter, 'an expired approval changed nothing');

    // ---- revoked approval ----------------------------------------------------
    const bodyC = { finder: false, screenshots: false };
    const third = await h.put('/api/v1/capture/opt-in', bodyC);
    assertSinkBlocked(third, {
      kind: 'capture_opt_in', code: 'policy_requires_approval', decision: 'requires_approval',
    });
    const toRevoke = await h.post('/api/v1/v7/policy/approvals', {
      operation: third.body.executionBoundary.operation, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(toRevoke.status, 201, JSON.stringify(toRevoke.body));
    const revoked = await h.post('/api/v1/v7/policy/revoke', {
      kind: 'approval', id: toRevoke.body.approval.approvalId, reason: 'w353 revoke approval',
    });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const revokedAttempt = await h.put('/api/v1/capture/opt-in', bodyC);
    assertSinkBlocked(revokedAttempt, { kind: 'capture_opt_in', code: 'approval_revoked' });
    assert.deepEqual((await h.get('/api/v1/capture/opt-in')).body.optIn, optAfter, 'a revoked approval changed nothing');

    const codes = new Set(h.auditRows().filter((row) => row.payload.kind === 'capture_opt_in').map((row) => row.payload.code));
    for (const code of ['policy_requires_approval', 'approval_consumed', 'approval_expired', 'approval_revoked']) {
      assert.ok(codes.has(code), `expected a deny audit row with code ${code}`);
    }
  });
});

// ===========================================================================
// S6. Model install is the remote egress boundary: undeclared source =
//     quarantine; internal + default local-only = deny; exact destination
//     allowlist = deny_approval_required; an owner-declared confidential
//     source can NEVER go remote; expired egress approval = deny; a fresh
//     exact egress approval allows one install job (stubbed /usr/bin/true).
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): model install remote egress stays fail-closed (unknown -> local-only -> approval -> confidential denied -> exact approval allowed)', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    await h.createProject();
    const body = { identifier: 'w353/model-fixture' };

    const first = await h.post('/api/v1/models/install', body);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'quarantine_unknown_classification');
    const b1 = first.body.executionBoundary;
    assert.equal(b1.kind, 'model_install');
    assert.equal(b1.destination.locality, 'remote');
    assert.equal(b1.destination.providerId, 'model_registry:ollama');
    assert.match(String(b1.operationId), /^prompt-run:sink_model_install_/);
    assert.equal(first.body.jobId, undefined, 'a quarantined install starts no job');

    const operationId = b1.operationId;
    const declared = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId });
    assert.equal(declared.status, 201, JSON.stringify(declared.body));

    const second = await h.post('/api/v1/models/install', body);
    assert.equal(second.status, 403, JSON.stringify(second.body));
    assert.equal(second.body.code, 'deny_local_only_policy');
    assert.equal(second.body.jobId, undefined);

    const destination = second.body.executionBoundary.destination;
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: destination.providerId, region: destination.region,
        maxClassification: 'internal', channels: ['tool_call'],
      }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));

    const third = await h.post('/api/v1/models/install', body);
    assert.equal(third.status, 403, JSON.stringify(third.body));
    assert.equal(third.body.code, 'deny_approval_required');
    assert.equal(third.body.jobId, undefined);
    assert.match(String(third.body.executionBoundary.egress.operationDigest), /^sha256:[0-9a-f]{64}$/);

    // Owner declares the source confidential: remote is prohibited regardless
    // of the permissive owner policy/approval.
    const confidential = await h.post('/api/v1/v7/egress/classifications', { classification: 'confidential', operationId });
    assert.equal(confidential.status, 201, JSON.stringify(confidential.body));
    const fourth = await h.post('/api/v1/models/install', body);
    assert.equal(fourth.status, 403, JSON.stringify(fourth.body));
    assert.ok(['classification_remote_prohibited', 'deny_classification_remote_prohibited'].includes(fourth.body.code),
      JSON.stringify(fourth.body));
    assert.equal(fourth.body.jobId, undefined, 'a confidential remote install never starts a job');

    let ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    const codes = ledger.entries.map((entry) => entry.code);
    assert.ok(codes.includes('quarantine_unknown_classification'));
    assert.ok(codes.includes('deny_local_only_policy'));
    assert.ok(codes.includes('deny_approval_required'));
    assert.equal(ledger.entries.some((entry) => entry.decision === 'allow'), false, 'no remote attempt was allowed yet');
    for (const entry of ledger.entries) {
      assert.deepEqual(Object.keys(entry).sort(), [...LEDGER_KEYS], 'egress ledger entries are the content-free whitelist only');
    }
    assert.equal(JSON.stringify(ledger).includes('w353/model-fixture'), false, 'the egress ledger must not contain the model identifier');

    // Lower the source back to internal (revoke the confidential declaration).
    const lowered = await h.post(`/api/v1/v7/egress/classifications/${confidential.body.classification.id}/revoke`, {});
    assert.equal(lowered.status, 200, JSON.stringify(lowered.body));
    const rechecked = await h.post('/api/v1/models/install', body);
    assert.equal(rechecked.status, 403, JSON.stringify(rechecked.body));
    assert.equal(rechecked.body.code, 'deny_approval_required');
    const digest = rechecked.body.executionBoundary.egress.operationDigest;

    // Expired egress approval is denied.
    const expiring = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: digest, classification: 'internal', destination,
      channels: ['tool_call'], basis: 'owner_explicit_authorization',
      expiresAt: iso(h.clock.now + 60_000),
    });
    assert.equal(expiring.status, 201, JSON.stringify(expiring.body));
    h.clock.now += 120_000;
    const expired = await h.post('/api/v1/models/install', body);
    assert.equal(expired.status, 403, JSON.stringify(expired.body));
    assert.equal(expired.body.code, 'deny_approval_expired');
    assert.equal(expired.body.jobId, undefined);

    // Fresh exact egress approval allows exactly one install job.
    const fresh = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: digest, classification: 'internal', destination,
      channels: ['tool_call'], basis: 'owner_explicit_authorization',
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    const allowed = await h.post('/api/v1/models/install', body);
    assert.equal(allowed.status, 202, JSON.stringify(allowed.body));
    assert.ok(allowed.body.jobId, 'the internal exact-approved install starts one job');
    assert.match(allowed.body.command, /^ollama pull hf\.co\/w353\/model-fixture$/);
    const job = await h.waitInstallJob(allowed.body.jobId);
    assert.equal(job.status, 'done', JSON.stringify(job));

    ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    assert.ok(ledger.entries.some((entry) => entry.decision === 'allow' && entry.operationId === operationId));
    for (const entry of ledger.entries) {
      assert.deepEqual(Object.keys(entry).sort(), [...LEDGER_KEYS], 'egress ledger stays content-free for allow entries too');
    }
    const allowRow = h.auditRows().find((row) => row.payload.kind === 'model_install' && row.payload.allowed === true);
    assert.ok(allowRow, 'the allowed model install has an allow audit row');
    assert.equal(allowRow.payload.egress.allowed, true);
    assert.equal(allowRow.payload.destination.locality, 'remote');
    assert.equal(allowRow.payload.classification, 'internal');
    assert.equal(h.spawn.spawns.length, 0, 'the legacy /models/install route spawns the module ollama binary, not the marketplace seam');
  });
});

// ===========================================================================
// S7. Authentication / authorisation attempts against the gated sink routes:
//     signed-out = 401; a second verified non-owner = 403/404 before any
//     handler; no side effect, no boundary audit, no spawn, no policy change.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353): signed-out is 401 and a verified non-owner is denied on every gated sink route with zero side effects', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    const second = await registerSecondNonOwner(h);
    const auditsBeforeAttempts = h.boundaryAuditCount();

    const cases = [
      ['POST', '/api/v1/permission-proposals/proposal_missing/decide', { decision: 'approve_once' }],
      ['POST', '/api/v1/permissions/grants', { projectId: project.id, scopeType: 'session', ttlSeconds: 3600 }],
      ['POST', '/api/v1/permissions/revoke-all', { projectId: project.id }],
      ['PUT', '/api/v1/capture/opt-in', { finder: true, screenshots: true }],
      ['POST', '/api/v1/repairs/apply', { planFingerprint: '0'.repeat(64), confirm: true }],
      ['POST', '/api/v1/plugins/install', { manifest: sinkManifest() }],
      ['POST', '/api/v1/plugins/git/enable', { acknowledgePermissions: true }],
      ['POST', '/api/v1/plugins/git/action', { actionId: 'status', params: {} }],
      ['POST', '/api/v1/v7/backups/staging/stg_missing/commit', { target: 'live', confirm: true }],
      ['POST', '/api/v1/v7/backups/bk_missing/stage', { selection: ['profile/settings/brand.json'], replacePaths: ['profile/settings/brand.json'] }],
      ['POST', '/api/v1/models/install', { identifier: 'w353/model-fixture' }],
      ['POST', '/api/v1/settings/models/install', { name: 'qwen2.5:0.5b' }],
      ['POST', '/api/v1/updates/channel', { channel: 'beta' }],
      ['POST', '/api/v1/knowledge/k_missing/verify', { projectId: project.id, evidence: 'x' }],
      ['POST', '/api/v1/knowledge', { projectId: project.id, category: 'architecture', content: 'x' }],
      ['PATCH', '/api/v1/knowledge/k_missing', { projectId: project.id, content: 'x' }],
      ['POST', '/api/v1/knowledge/k_missing/delete', { projectId: project.id }],
      ['POST', '/api/v1/knowledge/import', { projectId: project.id }],
      ['POST', '/api/v1/settings/models/sync', {}],
      ['POST', '/api/v1/settings/models/llama3.2%3A1b/toggle', {}],
      ['POST', '/api/v1/runtime/ollama/remove', { name: 'w353/model-fixture', confirm: true }],
      ['POST', '/api/v1/health/repairs/plan_missing/apply', { confirm: true }],
    ];

    // signed-out: central auth gate 401 on every route.
    for (const [method, path, body] of cases) {
      const res = await requestWithCookie(h.app, method, path, { body });
      assert.equal(res.status, 401, `signed-out ${method} ${path} must be 401 (got ${res.status})`);
    }

    // signed-in verified non-owner: denied before any handler.
    for (const [method, path, body] of cases) {
      const res = await h.request(method, path, { body, cookie: second.cookie });
      assert.ok([403, 404].includes(res.status), `non-owner ${method} ${path} must be denied (got ${res.status}: ${JSON.stringify(res.body)})`);
      assert.match(String(res.body?.code ?? ''), /^authz\//, `non-owner ${method} ${path} must carry an authz code`);
    }

    // zero side effects; no boundary audit row was added by any non-owner
    // attempt (the setup project_create allow row is the only pre-existing one).
    assert.equal(h.boundaryAuditCount(), auditsBeforeAttempts, 'no gated route reached the boundary gate for a non-owner');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM plugins').get().c, 0);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM permission_grants').get().c, 0);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records WHERE content = ?').get('x').c, 0,
      'the non-owner knowledge upsert attempt wrote no record (a project-scaffold record may exist)');
    assert.equal(h.spawn.spawns.length, 0, 'non-owner never started the marketplace installer');
    const optIn = (await h.get('/api/v1/capture/opt-in')).body.optIn;
    assert.notEqual(optIn.finder, true, 'non-owner did not change capture opt-in');
    assert.equal((await h.get('/api/v1/v7/policy/rules')).body.total, 0, 'non-owner did not add any policy rule');
    assert.equal((await h.get('/api/v1/v7/egress/policy')).body.policy.localOnly, true, 'non-owner did not change egress policy');
    assert.equal((await h.get('/api/v1/v7/egress/ledger')).body.entries.length, 0, 'non-owner caused no egress attempt');
  });
});

// ===========================================================================
// S8. FIXED W353-D1 — the curated marketplace route
//     POST /api/v1/settings/models/install now runs the SAME v7SinkGate and
//     remote egress gate as POST /api/v1/models/install, immediately before
//     modelMarketplace.installModel/spawn. The deny rule blocks both routes
//     with zero job/spawn/egress; after revoke the fail-closed egress chain
//     and a policy requires_approval rule need BOTH the exact policy approval
//     and the exact egress approval to start exactly one `ollama pull`.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353/SW-355): FIXED W353-D1 — curated /settings/models/install is gated: deny blocks, requires_approval + exact egress approval allow one pull', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    await h.createProject();
    await h.addRule('deny', 'w353-deny-model-install');
    const denySpawns = h.spawn.spawns.length;

    // The legacy wrapped route is denied before the spawn (control).
    const guarded = await h.post('/api/v1/models/install', { identifier: 'w353/model-fixture' });
    assertSinkBlocked(guarded, { kind: 'model_install', code: 'policy_denied', classification: 'internal' });
    assert.equal(guarded.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns);

    // The alternative curated route: same outbound `ollama pull`, now the SAME gate.
    const body = { name: 'qwen2.5:0.5b' };
    const denied = await h.post('/api/v1/settings/models/install', body);
    const deniedGate = assertSinkBlocked(denied, {
      kind: 'model_install', code: 'policy_denied', classification: 'internal',
    });
    assert.equal(denied.body.jobId, undefined, 'a denied curated install starts no job (no 202/jobId)');
    assert.equal(deniedGate.destination.locality, 'remote', 'the curated install is a remote egress operation');
    assert.equal(deniedGate.destination.providerId, 'model_registry:ollama');
    assert.equal(typeof deniedGate.destination.region, 'string');
    assert.equal(h.spawn.spawns.length, denySpawns, 'the denied curated install never reached the spawn seam');
    assert.match(String(denied.body.code ?? ''), /policy_denied/, 'denial is a policy deny, not an unwrapped success');

    const deniedRows = h.auditRows().filter((row) => row.payload.kind === 'model_install');
    assert.equal(deniedRows.length, 2, 'one deny boundary audit row per install route');
    for (const row of deniedRows) {
      assert.equal(row.payload.kind, 'model_install');
      assert.equal(row.payload.allowed, false);
      assert.equal(row.payload.code, 'policy_denied');
      assert.equal(row.payload.destination.locality, 'remote');
      assert.equal(row.payload.classification, 'internal');
    }
    assert.equal((await h.get('/api/v1/v7/egress/ledger')).body.entries.length, 0,
      'a policy deny happens before any egress attempt');
    assert.equal((await h.get('/api/v1/v7/egress/policy')).body.policy.localOnly, true,
      'the default local-only egress policy is still in force');

    // Deny revoked: curated install now walks the shared remote egress chain
    // (the w353 bypass would have spawned here without classification).
    await h.revokeRule('w353-deny-model-install');
    const first = await h.post('/api/v1/settings/models/install', body);
    assertSinkBlocked(first, { kind: 'model_install', code: 'quarantine_unknown_classification', classification: 'internal' });
    assert.equal(first.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns, 'quarantined curated install did not spawn');
    const operationId = first.body.executionBoundary.operationId;
    assert.match(String(operationId), /^prompt-run:sink_model_install_/);

    const declared = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', operationId });
    assert.equal(declared.status, 201, JSON.stringify(declared.body));
    const second = await h.post('/api/v1/settings/models/install', body);
    assertSinkBlocked(second, { kind: 'model_install', code: 'deny_local_only_policy', classification: 'internal' });
    assert.equal(second.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns, 'local-only policy denied before spawn');

    const destination = second.body.executionBoundary.destination;
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: destination.providerId, region: destination.region,
        maxClassification: 'internal', channels: ['tool_call'],
      }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    const third = await h.post('/api/v1/settings/models/install', body);
    assertSinkBlocked(third, { kind: 'model_install', code: 'deny_approval_required', classification: 'internal' });
    assert.equal(third.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns, 'egress approval required before spawn');
    const egressDigest = third.body.executionBoundary.egress.operationDigest;
    assert.match(String(egressDigest), /^sha256:[0-9a-f]{64}$/);

    // Add a policy requires_approval rule on top of the egress gate: the pull
    // now needs the exact policy approval AND the exact egress approval.
    await h.addRule('requires_approval', 'w353-requires-curated-model-install');
    const policyBlocked = await h.post('/api/v1/settings/models/install', body);
    const policyGate = assertSinkBlocked(policyBlocked, {
      kind: 'model_install', code: 'policy_requires_approval', decision: 'requires_approval',
      classification: 'internal',
    });
    assert.equal(policyBlocked.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns, 'policy requires_approval denied before spawn');
    const op = policyGate.operation;
    assert.ok(op && op.operationId && op.details, 'the approval denial exposes exact operation facts');

    // Wrong digest does not authorize (negative control).
    const wrong = await h.post('/api/v1/v7/policy/approvals', {
      operation: { ...op, details: { ...op.details, promptSha256: '0'.repeat(64) } },
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
    assert.notEqual(wrong.body.approval.operationDigest, policyGate.operationDigest);
    const wrongAttempt = await h.post('/api/v1/settings/models/install', body);
    assertSinkBlocked(wrongAttempt, {
      kind: 'model_install', code: 'policy_requires_approval', decision: 'requires_approval',
    });
    assert.equal(h.spawn.spawns.length, denySpawns, 'wrong-digest policy approval did not spawn');

    // Exact policy approval alone is not enough: egress approval is still missing.
    const exactPolicy = await h.post('/api/v1/v7/policy/approvals', {
      operation: op, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(exactPolicy.status, 201, JSON.stringify(exactPolicy.body));
    assert.equal(exactPolicy.body.approval.operationDigest, policyGate.operationDigest);
    const stillBlockedByEgress = await h.post('/api/v1/settings/models/install', body);
    assertSinkBlocked(stillBlockedByEgress, { kind: 'model_install', code: 'deny_approval_required', classification: 'internal' });
    assert.equal(stillBlockedByEgress.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns,
      'the exact policy approval alone cannot bypass the remote egress approval requirement');
    assert.equal(stillBlockedByEgress.body.executionBoundary.egress.operationDigest, egressDigest,
      'the egress digest is stable for the same operation across the approval attempts');

    // Exact egress approval + a fresh exact policy approval (the previous one
    // was consumed on the allowed-policy / denied-egress attempt) allow one pull.
    const egressApproval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: egressDigest, classification: 'internal', destination,
      channels: ['tool_call'], basis: 'owner_explicit_authorization',
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(egressApproval.status, 201, JSON.stringify(egressApproval.body));
    const exactPolicyAgain = await h.post('/api/v1/v7/policy/approvals', {
      operation: op, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(exactPolicyAgain.status, 201, JSON.stringify(exactPolicyAgain.body));

    const allowed = await h.post('/api/v1/settings/models/install', body);
    assert.equal(allowed.status, 202, JSON.stringify(allowed.body));
    assert.ok(allowed.body.jobId, 'the approved curated install starts exactly one job');
    assert.equal(allowed.body.command, 'ollama pull qwen2.5:0.5b');
    await sleep(20);
    assert.equal(h.spawn.spawns.length, denySpawns + 1, 'exactly one pull spawn after both exact approvals');
    assert.deepEqual(h.spawn.spawns[denySpawns].args, ['pull', 'qwen2.5:0.5b']);
    const job = await h.waitInstallJob(allowed.body.jobId);
    assert.equal(job.status, 'done', JSON.stringify(job));

    // Replay of the same operation: the policy approval is consumed once.
    const replay = await h.post('/api/v1/settings/models/install', body);
    assertSinkBlocked(replay, { kind: 'model_install', code: 'approval_consumed' });
    assert.equal(replay.body.jobId, undefined);
    assert.equal(h.spawn.spawns.length, denySpawns + 1, 'replay starts no second pull');

    const ledger = (await h.get('/api/v1/v7/egress/ledger')).body;
    assert.ok(ledger.entries.some((entry) => entry.code === 'quarantine_unknown_classification'));
    assert.ok(ledger.entries.some((entry) => entry.code === 'deny_local_only_policy'));
    assert.ok(ledger.entries.some((entry) => entry.code === 'deny_approval_required'));
    assert.ok(ledger.entries.some((entry) => entry.decision === 'allow' && entry.operationId === operationId));
    for (const entry of ledger.entries) {
      assert.deepEqual(Object.keys(entry).sort(), [...LEDGER_KEYS], 'egress ledger stays content-free');
    }

    const allowRow = h.auditRows().find((row) => row.payload.kind === 'model_install' && row.payload.allowed === true);
    assert.ok(allowRow, 'the allowed curated install has an allow audit row');
    assert.equal(allowRow.payload.egress.allowed, true);
    assert.equal(allowRow.payload.destination.locality, 'remote');
    assert.equal(allowRow.payload.classification, 'internal');
    assert.equal(h.auditRows().filter((row) => row.payload.kind === 'model_install' && row.payload.allowed === true).length, 1,
      'exactly one allowed model_install audit row in the whole flow');
  });
});

// ===========================================================================
// S9. FIXED W353-F1 — the knowledge write/delete family is now gated through
//     the same sink gate: under an execute deny rule PATCH changes neither
//     content nor classification, delete does not soft-delete, pin/verify do
//     nothing, with deny audit rows and no allow rows. After revoke the same
//     writes succeed (PATCH to confidential) and write allow audits; the gate
//     classification follows the live record classification.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353/SW-355): FIXED W353-F1 — knowledge PATCH/delete family is gated: deny blocks with zero record change, revoke allows', async () => {
  await withSinkValidationHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    const created = await h.post('/api/v1/knowledge', {
      projectId: project.id, category: 'architecture', content: 'W353 knowledge before deny', classification: 'internal',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const knowledgeId = created.body.id;
    const recordCountBefore = h.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records').get().c;
    const auditCountBeforeDeny = h.auditRows().length;

    await h.addRule('deny', 'w353-deny-knowledge-write-family');

    // verify IS wrapped and is denied (control).
    const deniedVerify = await h.post(`/api/v1/knowledge/${knowledgeId}/verify`, { projectId: project.id, evidence: 'must not verify' });
    assertSinkBlocked(deniedVerify, { kind: 'knowledge_verify', code: 'policy_denied', classification: 'internal' });

    // create is now wrapped: no second record appears.
    const deniedCreate = await h.post('/api/v1/knowledge', {
      projectId: project.id, category: 'architecture', content: 'W353 denied knowledge create', classification: 'internal',
    });
    assertSinkBlocked(deniedCreate, { kind: 'knowledge_create', code: 'policy_denied', classification: 'internal' });
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM knowledge_records').get().c, recordCountBefore,
      'the denied knowledge create wrote no record');

    // PATCH content + classification is now wrapped: zero record change.
    const deniedPatch = await h.patch(`/api/v1/knowledge/${knowledgeId}`, {
      projectId: project.id, content: 'W353 knowledge modified under deny', classification: 'confidential',
    });
    assertSinkBlocked(deniedPatch, {
      kind: 'knowledge_update', code: 'policy_denied', classification: 'internal', destinationId: 'local:knowledge',
    });
    let afterPatch = h.db.prepare('SELECT content, classification FROM knowledge_records WHERE id = ?').get(knowledgeId);
    assert.equal(afterPatch.content, 'W353 knowledge before deny', 'the denied PATCH left content unchanged');
    assert.equal(afterPatch.classification, 'internal', 'the denied PATCH left classification unchanged');

    // pin is wrapped: no pinned_at change.
    const deniedPin = await h.post(`/api/v1/knowledge/${knowledgeId}/pin`, { projectId: project.id });
    assertSinkBlocked(deniedPin, { kind: 'knowledge_pin', code: 'policy_denied', classification: 'internal', destinationId: 'local:knowledge' });
    assert.equal(h.db.prepare('SELECT pinned_at FROM knowledge_records WHERE id = ?').get(knowledgeId).pinned_at, null,
      'the denied pin left the record unpinned');

    // soft delete is now wrapped: the record stays present and not deleted.
    const deniedDelete = await h.post(`/api/v1/knowledge/${knowledgeId}/delete`, { projectId: project.id, reason: 'W353 under deny' });
    assertSinkBlocked(deniedDelete, {
      kind: 'knowledge_delete', code: 'policy_denied', classification: 'internal', destinationId: 'local:knowledge',
    });
    assert.equal(h.db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(knowledgeId).deleted_at, null,
      'the denied delete left the record present');

    const denyRows = h.auditRows().slice(auditCountBeforeDeny)
      .filter((row) => String(row.payload.kind ?? '').startsWith('knowledge_'));
    for (const kind of ['knowledge_verify', 'knowledge_create', 'knowledge_update', 'knowledge_pin', 'knowledge_delete']) {
      const row = denyRows.find((entry) => entry.payload.kind === kind);
      assert.ok(row, `denied ${kind} must write a boundary audit row`);
      assert.equal(row.payload.allowed, false);
      assert.equal(row.payload.code, 'policy_denied');
      assert.equal(row.payload.destination.id, 'local:knowledge');
    }
    assert.equal(denyRows.some((row) => row.payload.allowed === true), false, 'no knowledge allow audit while the deny rule is active');

    // Revoke the deny rule: the same PATCH now succeeds and changes the record
    // classification; the gate classification follows the live record.
    await h.revokeRule('w353-deny-knowledge-write-family');
    const patched = await h.patch(`/api/v1/knowledge/${knowledgeId}`, {
      projectId: project.id, content: 'W353 knowledge modified after revoke', classification: 'confidential',
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    afterPatch = h.db.prepare('SELECT content, classification FROM knowledge_records WHERE id = ?').get(knowledgeId);
    assert.equal(afterPatch.content, 'W353 knowledge modified after revoke');
    assert.equal(afterPatch.classification, 'confidential');

    const pinned = await h.post(`/api/v1/knowledge/${knowledgeId}/pin`, { projectId: project.id });
    assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
    assert.notEqual(h.db.prepare('SELECT pinned_at FROM knowledge_records WHERE id = ?').get(knowledgeId).pinned_at, null);

    // A fresh deny now classifies the record as confidential at the gate; the
    // delete is still blocked and the record is not deleted.
    await h.addRule('deny', 'w353-deny-knowledge-confidential');
    const deniedConfidential = await h.post(`/api/v1/knowledge/${knowledgeId}/delete`, { projectId: project.id, reason: 'W353 confidential under deny' });
    assertSinkBlocked(deniedConfidential, {
      kind: 'knowledge_delete', code: 'policy_denied', classification: 'confidential', destinationId: 'local:knowledge',
    });
    assert.equal(h.db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(knowledgeId).deleted_at, null);
    await h.revokeRule('w353-deny-knowledge-confidential');

    const deleted = await h.post(`/api/v1/knowledge/${knowledgeId}/delete`, { projectId: project.id, reason: 'W353 under allow' });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.notEqual(h.db.prepare('SELECT deleted_at FROM knowledge_records WHERE id = ?').get(knowledgeId).deleted_at, null,
      'the allowed soft delete soft-deleted the record');

    const allowRows = h.auditRows().filter((row) => row.payload.allowed === true);
    const allowUpdate = allowRows.find((row) => row.payload.kind === 'knowledge_update');
    assert.ok(allowUpdate, 'allowed PATCH wrote an allow audit row');
    assert.equal(allowUpdate.payload.classification, 'internal', 'the PATCH gate snapshot is the live record classification before the edit');
    assert.equal(allowUpdate.payload.destination.id, 'local:knowledge');
    const allowDelete = allowRows.find((row) => row.payload.kind === 'knowledge_delete' && row.payload.classification === 'confidential');
    assert.ok(allowDelete, 'allowed delete wrote an allow audit row with the live confidential classification');
    assert.ok(allowRows.some((row) => row.payload.kind === 'knowledge_pin'), 'allowed pin wrote an allow audit row');
  });
});

// ===========================================================================
// S10. SW-355 bootstrap rerun (SW-357 F1 reopen facet): on a fresh DB the
//      first workspace/project use the explicit bootstrap scope (project_id
//      null); after closing and reopening the SAME DB (bootstrapOwner() is a
//      reuse with created:false and no workspaceId), normal project scope
//      resolves the real projects — including with projects in the default
//      and a named workspace — without project_missing or reopening bootstrap.
// ===========================================================================
test('V7.1 sink boundary validation (SW-353/SW-355): fresh-DB bootstrap and reopen normal project scope resolve without reopening bootstrap (SW-357 F1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w365-bootstrap-'));
  let runtime = null;
  const makeRuntime = () => createApp({ ...localAIAdmissionTestOptions(['w298-local']),
    dbPath: join(dir, 'w365-bootstrap.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => BASE, v7BoundaryFacade: true,
    v7PromptCostEstimator: () => ({
      pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
      category: 'prompt', source: 'w365-bootstrap-validation',
    }),
    v7EgressRegion: 'test-region',
  });
  const apiFor = (app) => async (method, path, body) => {
    const init = { method, headers: {} };
    if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null;
    try { data = await res.clone().json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data };
  };
  const stop = async (rt) => {
    try { await rt.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { rt.db.close(); } catch { /* already closed */ }
  };
  try {
    runtime = makeRuntime();
    let db = runtime.db;
    let api = apiFor(runtime.app);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    assert.equal(runtime.bootstrap.created, true, 'fresh DB is a first bootstrap');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 0, 'fresh DB has zero projects');
    const orgId = runtime.bootstrap.orgId;
    const defaultWorkspaceId = runtime.bootstrap.workspaceId;
    assert.ok(orgId && defaultWorkspaceId);

    // Bootstrap: workspace and first project are allowed while zero projects exist.
    const namedWs = await api('POST', '/api/v1/workspaces', { organizationId: orgId, name: 'W365 named workspace' });
    assert.equal(namedWs.status, 201, JSON.stringify(namedWs.body));
    const namedWorkspaceId = namedWs.body.workspace.id;
    const firstProject = await api('POST', '/api/v1/projects', { workspaceId: defaultWorkspaceId, name: 'W365 first project' });
    assert.equal(firstProject.status, 201, JSON.stringify(firstProject.body));
    // Once a project exists normal project scope applies to later creations.
    const secondProject = await api('POST', '/api/v1/projects', { workspaceId: namedWorkspaceId, name: 'W365 named project' });
    assert.equal(secondProject.status, 201, JSON.stringify(secondProject.body));
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 2);

    let rows = db.prepare("SELECT project_id, payload_json FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY rowid").all()
      .map((row) => ({ projectId: row.project_id, payload: JSON.parse(row.payload_json) }));
    const bootstrapWs = rows.find((row) => row.payload.kind === 'workspace_create' && row.payload.allowed === true && row.payload.scope === 'bootstrap');
    const bootstrapProject = rows.find((row) => row.payload.kind === 'project_create' && row.payload.allowed === true && row.payload.scope === 'bootstrap');
    assert.ok(bootstrapWs && bootstrapProject, 'fresh-DB workspace and first project used the explicit bootstrap scope');
    assert.equal(bootstrapWs.projectId, null, 'bootstrap workspace audit row carries no fake project id');
    assert.equal(bootstrapProject.projectId, null, 'bootstrap project audit row carries no fake project id');
    assert.ok(rows.some((row) => row.payload.kind === 'project_create' && row.payload.allowed === true && row.payload.scope === 'project'),
      'the project created after the first used normal project scope');

    // Close and reopen the SAME DB: bootstrapOwner() returns created:false and
    // no workspaceId, with two projects present (default + named workspace).
    await stop(runtime);
    runtime = null;
    runtime = makeRuntime();
    db = runtime.db;
    api = apiFor(runtime.app);
    assert.equal(runtime.bootstrap.created, false, 'reopen is not a new bootstrap');
    assert.equal(runtime.bootstrap.workspaceId, undefined, 'reused bootstrapOwner() has no workspaceId');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 2);

    // SW-357 F1: normal project scope must still resolve (no project_missing)
    // and POST /workspaces + POST /projects must be allowed with the real
    // project anchor, not the bootstrap scope.
    const reopenedWs = await api('POST', '/api/v1/workspaces', { organizationId: orgId, name: 'W365 reopened workspace allowed' });
    assert.equal(reopenedWs.status, 201, `reopened DB normal scope must allow workspace create: ${JSON.stringify(reopenedWs.body)}`);
    const reopenedProject = await api('POST', '/api/v1/projects', { workspaceId: defaultWorkspaceId, name: 'W365 reopened project allowed' });
    assert.equal(reopenedProject.status, 201, `reopened DB normal scope must allow project create: ${JSON.stringify(reopenedProject.body)}`);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 3);

    rows = db.prepare("SELECT project_id, payload_json FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY rowid").all()
      .map((row) => ({ projectId: row.project_id, payload: JSON.parse(row.payload_json) }));
    const lastTwo = rows.slice(-2);
    assert.equal(lastTwo[0].payload.kind, 'workspace_create');
    assert.equal(lastTwo[0].payload.allowed, true);
    assert.equal(lastTwo[0].payload.scope, 'project', 'reopened workspace create uses the normal project scope');
    assert.equal(lastTwo[1].payload.kind, 'project_create');
    assert.equal(lastTwo[1].payload.allowed, true);
    assert.equal(lastTwo[1].payload.scope, 'project', 'reopened project create uses the normal project scope');
    assert.ok(lastTwo.every((row) => row.projectId !== null), 'normal-scope audit rows carry the real project id');
    assert.equal(rows.some((row) => row.payload.code === 'project_missing'), false, 'reopen never failed with project_missing');
    assert.equal(rows.some((row) => row.payload.code === 'execution_boundary/bootstrap_closed'), false,
      'reopen never attempted to reopen the closed bootstrap scope');
  } finally {
    try { await runtime?.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime?.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ===========================================================================
// S11. W353-R1 FIXED (SW-375): POST /api/v1/runtime/ollama/load and /unload
//      are now v7SinkGate-gated as model_load / model_unload (internal,
//      local:model-runtime) BEFORE the injected runtime call. With
//      SHALL_V7_BOUNDARY_FACADE=1 and an active execute deny rule both are
//      403 policy_denied and write one deny audit row each; zero stub calls.
//      Negative controls retained: the sibling POST /runtime/ollama/remove
//      (model_remove) and the w355 settings model sync (model_sync_local) are
//      blocked by the same deny rule and also never reach the runtime.
// ===========================================================================
test('V7.1 sink boundary validation (SW-365/SW-375): FIXED W353-R1 — runtime/ollama/load and unload are gated before the runtime while remove and settings sync stay gated', async () => {
  const calls = [];
  const ollamaRuntime = {
    endpoint: 'http://127.0.0.1:11434',
    health: async () => ({ ok: true, runtimeStatus: 'running', version: 'w365-stub', modelsCount: 0 }),
    listInstalledModels: async () => [],
    runningModels: async () => [],
    showModel: async (name) => ({ name }),
    loadModel: async (name, opts) => { calls.push({ op: 'load', name, opts }); return { loaded: name }; },
    unloadModel: async (name) => { calls.push({ op: 'unload', name }); return { unloaded: name }; },
    removeModel: async (name) => { calls.push({ op: 'remove', name }); return { removed: name }; },
  };
  await withSinkValidationHarness({ facade: true, ollamaRuntime }, async (h) => {
    await h.createProject();
    await h.addRule('deny', 'w365-deny-model-runtime-siblings');
    const auditBefore = h.auditRows().length;

    const load = await h.post('/api/v1/runtime/ollama/load', { name: 'w365/runtime-sibling' });
    assertSinkBlocked(load, { kind: 'model_load', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    const unload = await h.post('/api/v1/runtime/ollama/unload', { name: 'w365/runtime-sibling' });
    assertSinkBlocked(unload, { kind: 'model_unload', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.equal(calls.length, 0, 'the denied load/unload never reached the injected runtime');

    // Negative controls retained: the adjacent model-remove route and the
    // w355-gated settings model sync are still gated and blocked by the same deny rule.
    const remove = await h.post('/api/v1/runtime/ollama/remove', { name: 'w365/runtime-sibling', confirm: true });
    assertSinkBlocked(remove, { kind: 'model_remove', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    const sync = await h.post('/api/v1/settings/models/sync', {});
    assertSinkBlocked(sync, { kind: 'model_sync_local', code: 'policy_denied', classification: 'internal', destinationId: 'local:model-runtime' });
    assert.equal(calls.length, 0, 'no denied model-runtime route reached the runtime');

    const newRows = h.auditRows().slice(auditBefore);
    assert.equal(newRows.length, 4, 'one boundary audit row per denied route: load, unload, remove, sync');
    assert.deepEqual(newRows.map((row) => row.payload.kind).sort(), ['model_load', 'model_remove', 'model_sync_local', 'model_unload']);
    assert.ok(newRows.every((row) => row.payload.allowed === false && row.payload.code === 'policy_denied'));
    assert.equal(newRows.some((row) => JSON.stringify(row.payload).includes('w365/runtime-sibling')), false,
      'boundary audit payloads are content-free');
  });
});
