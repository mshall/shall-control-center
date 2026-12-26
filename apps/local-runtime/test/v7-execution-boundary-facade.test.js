// V7.1 P0-02 — ONE execution boundary facade over executionPolicy +
// spendingAuthority + egressPolicy.
//
// Every integration test runs a temp SQLite FILE through all 70 migrations, a
// temp dataDir, the gated loopback IdP owner session, a fixed v7 clock, the
// real DurablePromptScheduler, a fake local model call and an injected
// execution runner that only counts calls. No real provider, network target,
// owner data or secret is touched.
//
// SHALL_V7_BOUNDARY_FACADE / createApp v7BoundaryFacade activates the three
// composed runtimes and is DEFAULT OFF: the last test proves the old default
// flow is unchanged and creates no new state rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import {
  V7_EXECUTION_POLICY_STATE_KEY,
} from '../src/executionPolicyRuntime.js';
import {
  V7_EGRESS_STATE_KEY,
  providerCliDestination,
} from '../src/egressRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CLIENT_ID = '1234567890-w287test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w287-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43187/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2871', email: 'w287-owner@example.invalid', email_verified: true,
  name: 'W287 Owner', picture: 'https://example.invalid/w287-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2872', email: 'w287-second@example.invalid', email_verified: true,
  name: 'W287 Second', picture: 'https://example.invalid/w287-second.png',
});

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

function requestWithCookie(app, method, path, { body, cookie, token, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, 'auth start');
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
      verifiedAt: new Date().toISOString(), method: 'w287-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w287-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w287-test-verified-identity' } });
}

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w287-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W287 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return dir;
}

function fixedEstimate(estimatedMaxMinor, extra = {}) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w287-test', ...extra,
  });
}

async function withFacadeHarness(options, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w287-facade-'));
      const repo = fixtureRepo();
      const clock = { now: BASE };
      const executionCalls = [];
      const localCalls = [];
      const runtime = createApp({ ...localAIAdmissionTestOptions(['w287-local']),
        dbPath: join(dir, 'w287-facade.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7BoundaryFacade: options.facade === true,
        ...(options.facade === true ? {
          v7PromptCostEstimator: fixedEstimate(60),
          v7EgressRegion: 'test-region',
        } : {}),
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
        executionRunner: async (args) => {
          executionCalls.push(args);
          return { output: 'controlled boundary sink reached', exitCode: 0, durationMs: 1 };
        },
        codingModelCall: async (args) => {
          localCalls.push(args);
          return args.chat ? 'W287 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
        },
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(app);
        db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();

        const api = async (method, path, body, cookie = owner.cookie) => {
          const res = await requestWithCookie(app, method, path, { cookie, body });
          let data = null;
          try { data = await res.clone().json(); } catch { /* non-JSON */ }
          return { status: res.status, body: data };
        };
        const get = (path, cookie) => api('GET', path, undefined, cookie);
        const post = (path, body, cookie) => api('POST', path, body ?? {}, cookie);
        const createProject = async (name = 'W287 facade project') => {
          const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name, repoPath: repo });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return { id: res.body.project.id, workspaceId: bootstrap.workspaceId };
        };
        const createPrompt = async (projectId, body) => {
          const res = await post('/api/v1/prompts', { projectId, ...body });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body;
        };
        const createModel = () => {
          db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w287_local','ollama','w287-local','W287','active')").run();
        };
        const setBudget = async ({ dailyMinor = 1000, monthlyMinor = 1000 } = {}) => {
          const res = await post('/api/v1/v7/spending/budgets', {
            path: { accountId: bootstrap.owner.id, workspaceId: bootstrap.workspaceId },
            dailyMinor, monthlyMinor,
          });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.budget;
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
        const seedWorkItem = (projectId, id = 'wi_w287_direct') => {
          db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
            VALUES (?,?,?,?,?,?,?,?,?)`).run(id, projectId, 'task', 'W287 direct execute fixture', 'W287 synthetic direct execute work item', '[]', 'medium', 'backlog', 'internal');
          return id;
        };
        const executionCounts = () => ({
          contexts: db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n,
          checkpoints: db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n,
          audits: db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'execution.dispatched'").get().n,
        });
        try {
          return await run({
            runtime, app, db, bootstrap, owner, clock, dir, repo, executionCalls, localCalls,
            api, get, post, createProject, createPrompt, createModel, setBudget, drain, retry, steps,
            seedWorkItem, executionCounts,
          });
        } finally {
          try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
          try { runtime.db.close(); } catch { /* already closed */ }
          try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      } catch (error) {
        try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        throw error;
      }
    });
  } finally {
    await provider.close();
  }
}

const hasPolicyStep = (row, pattern) => {
  const parsed = JSON.parse(row.steps_json || '[]');
  return parsed.some((step) => step.label === 'Execution policy' && pattern.test(String(step.detail ?? '')));
};

// ===========================================================================
// 1. Flag OFF (default): no boundary facade, no new state rows, old flow.
// ===========================================================================
test('V7.1 boundary facade: default OFF leaves the existing prompt flow unchanged and creates no policy/spending/egress state row', async () => {
  await withFacadeHarness({ facade: false }, async (h) => {
    const status = await h.get('/api/v1/v7/boundary/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.enabled, false, 'facade is inactive without the explicit flag');
    assert.equal(h.runtime.v7Boundary, null);
    const project = await h.createProject();
    h.createModel();
    const created = await h.createPrompt(project.id, { promptText: 'An ordinary note under the unchanged default flow.', mode: 'ask' });
    assert.equal(created.status, 'queued');
    assert.equal(created.executionPolicy, undefined, 'no facade/policy output when OFF');
    const row = await h.drain(created.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 1, 'local model called once');
    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(key).c, 0,
        `${key} must not be created when the facade is OFF`);
    }
    assert.equal(h.executionCalls.length, 0);
  });
});

// ===========================================================================
// 2. Facade ON: one admission decision, one classification snapshot, one
//    spending reservation (not two), no duplicate hold, existing prompt runs.
// ===========================================================================
test('V7.1 boundary facade: one decision per phase activates all three layers, uses classification internal for policy and egress, and records exactly one reservation', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const status = await h.get('/api/v1/v7/boundary/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.flagEnabled, true);
    assert.equal(status.body.policy, true);
    assert.equal(status.body.spending, true);
    assert.equal(status.body.egress, true);
    assert.equal(h.runtime.v7Policy.status().enabled, true, 'facade activation enables the composed policy runtime');
    assert.equal(h.runtime.v7Spending.enabled, true, 'facade activation enables the ONE unified spending authority');
    assert.equal(h.runtime.v7Egress.isEnforced(), true, 'facade activation enables egress enforcement');

    const project = await h.createProject();
    h.createModel();
    await h.setBudget();
    const created = await h.createPrompt(project.id, { promptText: 'Summarize this ordinary internal note.', mode: 'ask' });
    assert.equal(created.status, 'queued');
    assert.equal(created.executionPolicy.decision, 'allow');
    assert.equal(created.executionPolicy.classification, 'internal', 'the ONE classification snapshot is internal (not an egress unknown mismatch)');
    assert.match(created.executionPolicy.operationDigest, /^sha256:[0-9a-f]{64}$/);

    // The same facade snapshot is what the egress prompt-source view uses.
    const row0 = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(created.id);
    assert.equal(h.runtime.v7Boundary.resolvePromptClassification(row0), 'internal');

    const row = await h.drain(created.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.localCalls.length, 1, 'local model called once');

    const reservations = h.runtime.v7Spending.listReservations();
    const records = reservations.promptReservations.filter((record) => record.runId === created.id);
    assert.equal(records.length, 1, 'exactly ONE spending reservation for the one attempt (no double hold)');
    const st = h.runtime.v7Spending.status();
    assert.equal(st.outstandingPromptReservationCount, 0, 'the reservation was settled, not left outstanding');
    assert.equal(st.operations.receiptCount, 1, 'one receipt for the one dispatch');
    assert.equal(h.executionCalls.length, 0, 'local model path never reached the remote provider sink');
  });
});

// ===========================================================================
// 3. Direct POST /api/v1/execute/:workItemId was unwrapped. With the facade it
//    is evaluated BEFORE executor.dispatch: a policy deny writes no context,
//    checkpoint or provider call.
// ===========================================================================
test('V7.1 boundary facade: direct POST /api/v1/execute work-item path is denied by policy before any work item work starts', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    const workItemId = h.seedWorkItem(project.id);
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.bootstrap.workspaceId, action: 'execute', policyId: 'w287-deny-direct-execute',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const before = h.executionCounts();
    const denied = await h.post(`/api/v1/execute/${workItemId}`, { projectId: project.id });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'policy_denied', JSON.stringify(denied.body));
    assert.equal(denied.body.promptCreated, false);
    assert.equal(denied.body.executionBoundary?.decision, 'deny');
    assert.match(String(denied.body.operationDigest ?? ''), /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(h.executionCounts(), before, 'no context, checkpoint or execution audit row for a denied direct execute');
    assert.equal(h.executionCalls.length, 0, 'the provider runner is never invoked');
    assert.equal(h.localCalls.length, 0);
  });
});

// ===========================================================================
// 4. Classification snapshot: confidential is blocked at the FINAL remote
//    destination (not at admission, not at the local default), unknown/restricted
//    is quarantined/fails closed, and the facade-routed egress gate quarantines
//    an unclassified shared-gate source.
// ===========================================================================
test('V7.1 boundary facade: confidential prompt is blocked at the final remote destination, unknown classification fails closed, and egress quarantine is routed through the facade', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    await h.setBudget();

    const confidential = await h.createPrompt(project.id, {
      promptText: 'A synthetic confidential note that must not leave the local scope.',
      mode: 'execute',
      metadata: { egress: { classification: 'confidential' } },
    });
    assert.equal(confidential.status, 'queued', 'admission is allowed: the default destination is local');
    assert.equal(confidential.executionPolicy.decision, 'allow');
    assert.equal(confidential.executionPolicy.classification, 'confidential', 'the one snapshot is confidential');
    const blocked = await h.drain(confidential.id);
    assert.equal(blocked.status, 'blocked', blocked.error ?? '');
    assert.match(String(blocked.error), /classification_remote_prohibited/);
    assert.equal(h.executionCalls.length, 0, 'the provider CLI runner was never called');
    assert.ok(hasPolicyStep(blocked, /blocked before side effect.*classification_remote_prohibited/),
      'the final-destination gate recorded the deny');
    const blockedRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(confidential.id);
    assert.equal(h.runtime.v7Boundary.resolvePromptClassification(blockedRow), 'confidential');

    // Unknown / RESTRICTED classification: fail closed at admission, no row.
    const before = h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c;
    const unknown = await h.post('/api/v1/prompts', {
      projectId: project.id, promptText: 'This notes a restricted classification and must fail closed.', mode: 'ask',
      metadata: { egress: { classification: 'RESTRICTED' } },
    });
    assert.equal(unknown.status, 403, JSON.stringify(unknown.body));
    assert.equal(unknown.body.code, 'classification_unknown');
    assert.equal(unknown.body.promptCreated, false);
    assert.equal(h.db.prepare('SELECT COUNT(*) c FROM prompt_runs').get().c, before, 'no prompt row for unknown classification');

    // Facade-routed egress gate: an unclassified shared-gate source is quarantine.
    let sinkCalls = 0;
    const outcome = await h.runtime.v7Boundary.attemptRemote({
      operationId: 'w287-facade-unknown-source',
      content: 'Unclassified synthetic marker.',
      destination: providerCliDestination('codex', 'test-region'),
      channel: 'dispatch',
      sourceId: 'w287-unknown-source',
      sourceKind: 'tool_output',
      sourceType: 'tool',
    }, async () => { sinkCalls += 1; return 'sink reached'; });
    assert.equal(outcome.allowed, false);
    assert.equal(outcome.code, 'quarantine_unknown_classification');
    assert.equal(sinkCalls, 0, 'unknown classification quarantine never calls the sink');
  });
});

// ===========================================================================
// 5. requires_approval with the ONE immutable operation digest: the same
//    digest appears in the combined decision and the approval store, the
//    approval is consumed exactly once at the final gate, and a replay of the
//    same digest is denied approval_consumed.
// ===========================================================================
test('V7.1 boundary facade: a requires_approval decision binds one exact operation digest and is consumed exactly once across the facade gates', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.bootstrap.workspaceId, action: 'read', policyId: 'w287-approval-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const created = await h.createPrompt(project.id, { promptText: 'Approval-gated facade prompt with an exact operation digest.', mode: 'ask' });
    assert.equal(created.status, 'waiting', 'requires_approval admission is held, not queued');
    assert.equal(created.executionPolicy.decision, 'requires_approval');
    const digest = created.executionPolicy.operationDigest;
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(created.executionPolicy.approvalBinding?.operationDigest, digest, 'one digest in the combined decision');
    assert.equal(h.localCalls.length, 0, 'no dispatch before the exact approval exists');

    const issued = await h.post('/api/v1/v7/policy/approvals', { promptId: created.id, expiresAt: iso(h.clock.now + 3600_000) });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const approvalId = issued.body.approval.approvalId;
    assert.equal(issued.body.approval.operationDigest, digest, 'the approval store binds the same digest');
    assert.equal(issued.body.approval.operationRevision, 1);

    await h.retry(project.id, created.id);
    const completed = await h.drain(created.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.localCalls.length, 1, 'approved prompt dispatches once');
    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.equal(approvals.consumed.filter((entry) => entry.approvalId === approvalId).length, 1,
      'the approval is consumed exactly once across the facade policy/egress gates');
    assert.equal(approvals.approvals.find((entry) => entry.approvalId === approvalId).consumedAt != null, true);

    // Replay the SAME immutable operation digest: the consumed approval can never authorize twice.
    h.db.prepare("UPDATE prompt_runs SET status='queued', attempts=0, lease_owner=NULL, lease_expires_at=NULL, completed_at=NULL WHERE id=?").run(created.id);
    const replayed = await h.drain(created.id);
    assert.equal(replayed.status, 'blocked');
    assert.match(String(replayed.error), /approval_consumed/);
    assert.equal(h.localCalls.length, 1, 'no second dispatch after approval consumption');
  });
});

// ===========================================================================
// 6. Spending final allocation: two concurrent claims compete for the last 60;
//    only one reserves (one hold) and dispatches, the other is held with zero
//    usage and zero extra reservation.
// ===========================================================================
test('V7.1 boundary facade: spending final allocation allows exactly one concurrent dispatch and never double-reserves', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget({ dailyMinor: 60, monthlyMinor: 60 });
    const first = await h.createPrompt(project.id, { promptText: 'W287 allocation one.', mode: 'ask' });
    const second = await h.createPrompt(project.id, { promptText: 'W287 allocation two.', mode: 'ask' });
    assert.equal(first.status, 'queued');
    assert.equal(second.status, 'queued');

    h.runtime.scheduler.start();
    let rows = [];
    for (let i = 0; i < 500; i += 1) {
      rows = h.db.prepare('SELECT * FROM prompt_runs ORDER BY rowid').all();
      if (rows.length >= 2 && rows.every((row) => ['completed', 'waiting', 'blocked'].includes(row.status))) break;
      await sleep(20);
    }
    await h.runtime.scheduler.stop({ timeoutMs: 2000 });

    const completed = rows.filter((row) => row.status === 'completed');
    const waiting = rows.filter((row) => row.status === 'waiting');
    assert.equal(completed.length, 1, 'exactly one prompt won the final allocation');
    assert.equal(waiting.length, 1, 'the loser is held, not dispatched');
    assert.equal(h.localCalls.length, 1, 'only ONE real prompt dispatch happened');
    const heldMeta = JSON.parse(waiting[0].metadata_json || '{}');
    assert.equal(heldMeta.v7SpendingHold?.code, 'budget_exceeded');
    const st = h.runtime.v7Spending.status();
    assert.equal(st.promptReservationCount, 1, 'one prompt reservation exists; the denied attempt recorded nothing');
    assert.equal(st.outstandingPromptReservationCount, 0);
    assert.equal(st.operations.callCount, 1);
    assert.equal(st.operations.receiptCount, 1);
    assert.equal(st.budgets[0].windows.daily.amountMinor.remaining, 0, 'the 60 cap is exactly consumed once');
  });
});

// ===========================================================================
// 7. Revoked / expired queued work: a rule added after enqueue blocks at claim
//    (zero calls); revoking it + retry runs. An approval that expires before
//    the claim blocks the queued retry.
// ===========================================================================
test('V7.1 boundary facade: revoked rule and expired approval both block queued/retry work before any dispatch', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    h.createModel();
    await h.setBudget();
    const created = await h.createPrompt(project.id, { promptText: 'Queued facade prompt that a later rule will block.', mode: 'ask' });
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', workspaceId: h.bootstrap.workspaceId, action: 'read', policyId: 'w287-deny-after-enqueue',
    });
    assert.equal(rule.status, 201);
    const blocked = await h.drain(created.id);
    assert.equal(blocked.status, 'blocked');
    assert.match(String(blocked.error), /policy_denied/);
    assert.equal(h.localCalls.length, 0, 'no model call when the claim is denied');
    assert.ok(hasPolicyStep(blocked, /policy_denied/));
    const revoked = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'w287-deny-after-enqueue', reason: 'w287 lift' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    await h.retry(project.id, created.id);
    const completed = await h.drain(created.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.localCalls.length, 1, 'revoking the rule lets the retry run once');

    // Approval expiry: queue after retry, advance the fixed clock past expiry -> blocked.
    const approvalRule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.bootstrap.workspaceId, action: 'read', policyId: 'w287-approval-expire',
    });
    assert.equal(approvalRule.status, 201);
    const p2 = await h.createPrompt(project.id, { promptText: 'Approval expires before this queued prompt runs.', mode: 'ask' });
    assert.equal(p2.status, 'waiting');
    const issued = await h.post('/api/v1/v7/policy/approvals', { promptId: p2.id, expiresAt: iso(h.clock.now + 1000) });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    await h.retry(project.id, p2.id);
    h.clock.now += 5000;
    const expired = await h.drain(p2.id);
    assert.equal(expired.status, 'blocked');
    assert.match(String(expired.error), /approval_expired/);
    assert.equal(h.localCalls.length, 1, 'expired approval never dispatches');
  });
});

// ===========================================================================
// 8. Night Shift materialized prompts carry the unattended marker and are
//    evaluated on the night_shift boundary; tampered state fails closed.
// ===========================================================================
test('V7.1 boundary facade: Night Shift prompts carry unattended + night_shift boundary and tampered persisted state fails closed', async () => {
  await withFacadeHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    // Real NightShiftExecutor materializer (the same function the executor calls).
    const materialized = h.runtime.nightShiftExecutor.materializePrompt({
      session: { id: 'ns_w287', workspaceId: h.bootstrap.workspaceId, ownerId: h.bootstrap.owner.id, currency: 'USD' },
      task: {
        id: 't_w287', projectId: project.id, title: 'Read-only review', category: 'read_only',
        digest: `sha256:${'a'.repeat(64)}`, tools: ['read_file'], writeScopes: [],
      },
      attempt: 1, dispatchId: 'd_w287', commandId: 'ns:w287:t_w287:1', nowIso: iso(h.clock.now),
    });
    const promptRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(materialized.id);
    assert.ok(promptRow, 'the real Night Shift materializer created the prompt row');
    const meta = JSON.parse(promptRow.metadata_json);
    assert.equal(meta.executionPolicy.unattended, true, 'Night Shift prompt carries the unattended marker');
    assert.equal(meta.v7ExecutionBoundary.boundary, 'night_shift', 'Night Shift prompt carries the server-stamped boundary');
    const evalResult = h.runtime.v7Policy.evaluatePromptDispatch(promptRow, { phase: 'claim' });
    assert.equal(evalResult.boundary, 'night_shift', 'the policy runtime evaluates it on the night_shift boundary');
    assert.equal(evalResult.allowed, false);
    assert.ok((evalResult.reasons ?? []).some((reason) => reason.code === 'unattended_protection_missing'),
      `unattended protections fail closed (${JSON.stringify(evalResult.reasons)})`);

    // --- tampered execution policy state fails closed at admission -----------
    const rule = await h.post('/api/v1/v7/policy/rules', { effect: 'allow', workspaceId: h.bootstrap.workspaceId, action: 'read', policyId: 'w287-allow-read' });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    h.db.prepare("UPDATE workforce_settings SET value_json = json_set(value_json, '$.pure.accountGeneration', 99) WHERE key = ?").run(V7_EXECUTION_POLICY_STATE_KEY);
    const tampered = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'Tampered policy state must fail closed.', mode: 'ask' });
    assert.equal(tampered.status, 403, JSON.stringify(tampered.body));
    assert.equal(tampered.body.code, 'execution_policy/state_corrupt');
    assert.equal(tampered.body.promptCreated, false);
    const reset = await h.post('/api/v1/v7/policy/reset', { confirm: true });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));

    // --- tampered egress state makes the classification snapshot unknown -----
    const policy = await h.post('/api/v1/v7/egress/policy', { localOnly: true, allowedDestinations: [] });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));
    h.db.prepare("UPDATE workforce_settings SET value_json = json_set(value_json, '$.policy.localOnly', json('false')) WHERE key = ?").run(V7_EGRESS_STATE_KEY);
    const egressTampered = await h.post('/api/v1/prompts', { projectId: project.id, promptText: 'Tampered egress state must make the classification unknown.', mode: 'ask' });
    assert.equal(egressTampered.status, 403, JSON.stringify(egressTampered.body));
    assert.equal(egressTampered.body.code, 'classification_unknown', 'corrupt egress state fails the ONE classification snapshot closed');
    assert.equal(egressTampered.body.promptCreated, false);
  });
});
