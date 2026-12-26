// V7.1 P0-11 runtime egress enforcement — real provider CLI dispatch, retry,
// owner approval lifecycle, source-classification derivation, external
// webhook telemetry adapter and the remaining shared outbound channels.
//
// Every integration test runs a temp SQLite FILE through all 70 migrations, a
// temp dataDir, the gated loopback IdP owner session, a fixed v7 clock, a
// fake local model call and a controlled remote sink (an injected
// executionRunner / webhook fetch that only counts calls). No real provider,
// network target, owner data or secret is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import {
  V7_EGRESS_STATE_KEY, providerCliDestination, webhookDestination,
} from '../src/egressRuntime.js';
import { EGRESS_OUTBOUND_CHANNELS } from '../../../packages/shall-product/src/egressPolicy.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CLIENT_ID = '1234567890-w270test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w270-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2701', email: 'w270-owner@example.invalid', email_verified: true,
  name: 'W270 Owner', picture: 'https://example.invalid/w270-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2702', email: 'w270-second@example.invalid', email_verified: true,
  name: 'W270 Second', picture: 'https://example.invalid/w270-second.png',
});

// Synthetic privacy markers; assembled where useful so a repository secret
// scanner never mistakes a marker for a credential shape.
const UNKNOWN_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'UNKNOWN', 'MARKER', '9c1f2a'].join('_');
const HIGH_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'HIGH', 'MARKER', '8b7e1c'].join('_');
const CONFIDENTIAL_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'CONFIDENTIAL', 'MARKER', '7a6d0e'].join('_');
const INTERNAL_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'INTERNAL', 'MARKER', '6f5c9b'].join('_');
const ATTACHMENT_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'ATTACHMENT', 'MARKER', '5e4b8a'].join('_');
const CONTEXT_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'CONTEXT', 'MARKER', '4d3a7f'].join('_');
const WEBHOOK_HIGH_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'WEBHOOK', 'HIGH', 'MARKER', '3c2b6e'].join('_');
const WEBHOOK_OK_MARKER = ['SYNTHETIC', 'V7', 'EGRESS', 'WEBHOOK', 'INTERNAL', 'MARKER', '2b1a5d'].join('_');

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
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w270-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w270-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w270-test-verified-identity' },
  });
}

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w270-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W270 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return dir;
}

async function withEgressHarness(options, run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w270-egress-'));
      const repo = fixtureRepo();
      const clock = { now: BASE };
      const executionCalls = [];
      const localCalls = [];
      const webhookCalls = [];
      const runtime = createApp({
        dbPath: join(dir, 'w270-egress.db'), dataDir: dir, autoStartScheduler: false,
        ...localAIAdmissionTestOptions(['qwen2.5:0.5b']), // W876: synthetic trusted evidence/telemetry for the allowed local path
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
        v7EgressEnforcement: options.enforce !== false,
        v7EgressRegion: options.region ?? 'test-region',
        v7EgressWebhookFetch: async (url, init = {}) => {
          webhookCalls.push({ url, body: init.body });
          return { status: 204 };
        },
        scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 10000, monitorMs: 20 },
        executionRunner: options.executionRunner ?? (async (args) => {
          executionCalls.push(args);
          return { output: 'controlled egress sink reached', exitCode: 0, durationMs: 1 };
        }),
        codingModelCall: options.codingModelCall ?? (async (args) => {
          localCalls.push(args);
          return args.chat ? 'LOCAL_MODEL_ALLOWED_SYNTHETIC_ANSWER' : '{}';
        }),
        proactiveWebhookAllowlist: options.webhookOrigin ?? 'http://127.0.0.1:43167',
        proactiveWebhookSecret: 'w270-synthetic-egress-test-secret',
      });
      try {
        const { app, db, bootstrap } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(app);
        // The real provider CLI route is eligible once its provider row is authenticated.
        db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
        // No local model is inserted here: these scenarios exercise the real
        // provider CLI route (`codex` authenticated/unattended-eligible above).
        // The local-model test inserts one only at the end of its own scenario.

        const api = {
          get: async (path) => {
            const res = await requestWithCookie(app, 'GET', path, { cookie: owner.cookie });
            let body = null; try { body = await res.json(); } catch { /* non-JSON error */ }
            return { status: res.status, body };
          },
          post: async (path, body) => {
            const res = await requestWithCookie(app, 'POST', path, { cookie: owner.cookie, body: body ?? {} });
            let data = null; try { data = await res.json(); } catch { /* non-JSON error */ }
            return { status: res.status, body: data };
          },
        };
        const createProject = async (name = 'W270 egress project') => {
          const res = await api.post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name, repoPath: repo });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.project.id;
        };
        const createPrompt = async (projectId, body) => {
          const res = await api.post('/api/v1/prompts', { projectId, ...body });
          assert.equal(res.status, 201, JSON.stringify(res.body));
          return res.body.id;
        };
        const drain = async (promptId) => {
          runtime.scheduler.start();
          let row;
          for (let i = 0; i < 400; i += 1) {
            row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
            if (row && !['queued', 'running'].includes(row.status)) break;
            await sleep(25);
          }
          await runtime.scheduler.stop({ timeoutMs: 2000 });
          assert.ok(row, 'prompt row exists');
          return row;
        };
        const retry = async (projectId, promptId) => {
          const res = await api.post(`/api/v1/prompts/${promptId}/retry`, { projectId });
          assert.equal(res.status, 200, JSON.stringify(res.body));
        };
        const ledger = async () => (await api.get('/api/v1/v7/egress/ledger?limit=500')).body;
        const ledgerFor = async (promptId) => {
          const all = await ledger();
          return all.entries.filter((entry) => entry.operationId === `prompt-run:${promptId}`).at(-1) ?? null;
        };
        const stateRaw = () => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY)?.value_json ?? '';
        try {
          return await run({
            runtime, app, db, bootstrap, owner, clock, dir, repo,
            executionCalls, localCalls, webhookCalls,
            api, createProject, createPrompt, drain, retry, ledger, ledgerFor, stateRaw,
          });
        } finally {
          try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
          try { runtime.db.close(); } catch { /* already closed */ }
          try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
          try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      } catch (error) {
        try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
        try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
        throw error;
      }
    });
  } finally {
    await provider.close();
  }
}

const LEDGER_KEYS = Object.freeze([
  'approvalId', 'approvedBy', 'at', 'basis', 'channel', 'classification', 'code', 'decision',
  'destination', 'operationDigest', 'operationId', 'quarantined', 'reason', 'schema', 'seq',
].sort());

function assertLedgerWhitelist(entries) {
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), [...LEDGER_KEYS], 'ledger entry has only the whitelisted content-free keys');
    assert.equal('content' in entry, false);
    assert.equal('prompt' in entry, false);
    assert.equal('sources' in entry, false);
  }
}

function assertNoRawMarker(db, ledgerJson, marker) {
  assert.ok(!ledgerJson.includes(marker), `raw marker must never appear in the ledger: ${marker}`);
  const stateRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY);
  assert.ok(stateRow, 'egress state row exists');
  assert.ok(!stateRow.value_json.includes(marker), `raw marker must never appear in persisted egress state: ${marker}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE payload_json LIKE ?').get(`%${marker}%`).c, 0,
    `raw marker must never appear in audit events: ${marker}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE steps_json LIKE ?').get(`%${marker}%`).c, 0,
    `raw marker must never appear in prompt log steps: ${marker}`);
}

// ---------------------------------------------------------------------------
// 1. Real provider CLI dispatch: owner auth, quarantine, local-only classes,
//    exact approval, retry, and a redacted ledger.
// ---------------------------------------------------------------------------

test('V7.1 P0-11 egress runtime: owner-only API, unknown quarantine, confidential/highly_confidential never reach the remote sink, public/internal need policy + exact approval, retries stay enforced and the ledger is content-free', async () => {
  await withEgressHarness({}, async (h) => {
    // Owner-only: no session is 401 via the central gate; the owner reaches the API.
    assert.equal((await h.app.request('http://localhost/api/v1/v7/egress/status')).status, 401);
    assert.equal((await h.app.request('http://localhost/api/v1/v7/egress/policy')).status, 401);
    const unauthPost = await h.app.request('http://localhost/api/v1/v7/egress/approvals', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(unauthPost.status, 401);
    const status = await h.api.get('/api/v1/v7/egress/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.enforcement, 'active');
    assert.equal(status.body.flagEnabled, true);
    assert.equal(status.body.policy.localOnly, true);
    assert.deepEqual(status.body.policy.allowedDestinations, []);
    assert.deepEqual(status.body.channels, [...EGRESS_OUTBOUND_CHANNELS]);
    assert.equal(status.body.corrupt, false);

    // A signed-in non-owner is denied (the same instance-owner rule as every
    // /api/v1/v7 owner route); it cannot read or change the egress policy.
    const ownerRow = h.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(h.bootstrap.owner.id);
    h.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w270_second', ?, 'W270 Second Org')").run(ownerRow.tenant_id);
    h.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w270_second', ?, 'w270-second@example.invalid', 'W270 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
    h.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w270_second', 'u_w270_second', 'org_owner')").run();
    h.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w270_second', 'o_w270_second', 'W270 Second Workspace')").run();
    await linkIdentity(h.runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w270_second' });
    const second = await signIn(h.app, { params: { test_user: '1' } });
    const nonOwnerGet = await requestWithCookie(h.app, 'GET', '/api/v1/v7/egress/status', { cookie: second.cookie });
    assert.equal(nonOwnerGet.status, 403);
    assert.equal((await nonOwnerGet.json()).code, 'authz/route-not-wired');
    const nonOwnerPost = await requestWithCookie(h.app, 'POST', '/api/v1/v7/egress/policy', {
      cookie: second.cookie, body: { localOnly: false, allowedDestinations: [{ providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal' }] },
    });
    assert.equal(nonOwnerPost.status, 403);
    assert.equal((await h.api.get('/api/v1/v7/egress/policy')).body.policy.localOnly, true, 'the denied non-owner did not change the owner policy');

    const projectId = await h.createProject();

    // --- IMM-03 stricter default: the unified execution policy is ON by
    // default with one classification snapshot. A plain prompt is classified
    // from its content (`INTERNAL`), so it reaches the egress layer and is
    // denied by the default local-only egress policy — zero sink calls. The
    // dedicated unknown-classification quarantine is still proven at the shared
    // egress gate (test 4, unclassified source) and by the policy admission
    // denial of an explicitly unknown classification below.
    const unknownPrompt = await h.createPrompt(projectId, {
      promptText: `Summarize this unclassified note ${UNKNOWN_MARKER} locally only.`, mode: 'execute',
    });
    let row = await h.drain(unknownPrompt);
    assert.equal(row.status, 'blocked');
    assert.equal(h.executionCalls.length, 0, 'the internal-but-local-only prompt never reaches the remote sink');
    assert.ok(JSON.parse(row.steps_json).some((step) => step.label === 'Classification' && step.detail.includes('INTERNAL')));
    assert.ok(JSON.parse(row.steps_json).some((step) => step.label === 'Egress blocked' && step.detail.includes('deny_local_only_policy')));
    let ledger = await h.ledger();
    let last = ledger.entries.at(-1);
    assert.equal(last.operationId, `prompt-run:${unknownPrompt}`);
    assert.equal(last.decision, 'deny');
    assert.equal(last.code, 'deny_local_only_policy');
    assert.equal(last.classification, 'internal');
    assert.equal(last.channel, 'dispatch');
    assert.equal(last.destination.providerId, 'provider_cli:codex');
    assert.equal(last.destination.region, 'test-region');
    assert.equal(last.approvalId, null);
    assertLedgerWhitelist(ledger.entries);
    assertNoRawMarker(h.db, JSON.stringify(ledger), UNKNOWN_MARKER);

    // An explicitly UNKNOWN classification is denied EARLIER — at prompt
    // admission (403 classification_unknown) before any prompt row or egress
    // ledger entry exists; the remote sink is never reached.
    const unknownAdmission = await h.api.post('/api/v1/prompts', {
      projectId, promptText: 'Explicit unknown classification is denied at admission.', mode: 'execute',
      metadata: { egress: { classification: 'unknown' } },
    });
    assert.equal(unknownAdmission.status, 403, JSON.stringify(unknownAdmission.body));
    assert.equal(unknownAdmission.body.code, 'classification_unknown');
    assert.equal(unknownAdmission.body.promptCreated, false);
    assert.equal(h.executionCalls.length, 0);
    assert.equal((await h.ledger()).entries.some((entry) => entry.classification === 'unknown'), false,
      'the admission-denied unknown prompt never reaches the egress ledger');

    // --- owner policy: allow the exact remote destination for these classes --
    const policyRes = await h.api.post('/api/v1/v7/egress/policy', {
      policy: {
        localOnly: false,
        allowedDestinations: [{
          providerId: 'provider_cli:codex', region: 'test-region',
          maxClassification: 'highly_confidential', channels: [...EGRESS_OUTBOUND_CHANNELS],
        }],
      },
    });
    assert.equal(policyRes.status, 200, JSON.stringify(policyRes.body));
    assert.equal(policyRes.body.policy.localOnly, false);
    assert.equal(policyRes.body.policy.allowedDestinations.length, 1);

    // --- IMM-03 stricter default: highly_confidential/confidential are now
    // denied EARLIER by the unified execution policy (classification_remote_
    // prohibited) before the egress layer / any approval can be consulted. The
    // remote sink is never reached and no egress ledger row is written. The
    // egress layer's own confidential/high denial remains asserted directly in
    // test 4 (shared final gate).
    const ledgerBeforeHigh = (await h.ledger()).entries.length;
    const highPrompt = await h.createPrompt(projectId, {
      promptText: `A synthetic private note ${HIGH_MARKER} must remain local.`, mode: 'execute',
      metadata: { egress: { classification: 'highly_confidential' } },
    });
    row = await h.drain(highPrompt);
    assert.equal(row.status, 'blocked');
    assert.equal(h.executionCalls.length, 0, 'highly_confidential never reaches the remote sink');
    assert.match(String(row.error), /classification_remote_prohibited/);
    assert.ok(row.steps_json.includes('classification_remote_prohibited'), 'blocked by the policy layer before egress');
    ledger = await h.ledger();
    assert.equal(ledger.entries.length, ledgerBeforeHigh, 'the policy denial pre-empts the egress layer: no new egress ledger row');
    // Retry re-evaluates the same policy deny and never reaches the sink either.
    await h.retry(projectId, highPrompt);
    row = await h.drain(highPrompt);
    assert.equal(row.status, 'blocked');
    assert.match(String(row.error), /classification_remote_prohibited/);
    assert.equal(h.executionCalls.length, 0, 'retry of a highly_confidential prompt still never reaches the sink');
    assert.equal((await h.ledger()).entries.length, ledgerBeforeHigh);
    assertNoRawMarker(h.db, JSON.stringify(await h.ledger()), HIGH_MARKER);

    // --- confidential also never reaches the sink (policy deny pre-empts) ---
    const confidentialPrompt = await h.createPrompt(projectId, {
      promptText: `A synthetic confidential note ${CONFIDENTIAL_MARKER} must remain local.`, mode: 'execute',
      metadata: { egress: { classification: 'confidential' } },
    });
    row = await h.drain(confidentialPrompt);
    assert.equal(row.status, 'blocked');
    assert.equal(h.executionCalls.length, 0);
    assert.match(String(row.error), /classification_remote_prohibited/);
    ledger = await h.ledger();
    assert.equal(ledger.entries.length, ledgerBeforeHigh, 'confidential also stops at the policy layer (no egress ledger row)');
    assert.equal(ledger.entries.some((entry) => entry.classification === 'confidential'), false);
    assertNoRawMarker(h.db, JSON.stringify(ledger), CONFIDENTIAL_MARKER);

    // --- internal: policy alone is not enough, exact approval is required ---
    const internalPrompt = await h.createPrompt(projectId, {
      promptText: `Share this internal task ${INTERNAL_MARKER} with the approved provider.`, mode: 'execute',
      metadata: { egress: { classification: 'internal' } },
    });
    row = await h.drain(internalPrompt);
    assert.equal(row.status, 'blocked');
    assert.equal(h.executionCalls.length, 0, 'no approval means no remote dispatch');
    ledger = await h.ledger();
    last = ledger.entries.at(-1);
    // No approval matches this exact digest (an earlier approval for a
    // different digest exists, so the pure core reports the exact-binding
    // mismatch rather than plain "approval required" — both deny).
    assert.ok(['deny_approval_required', 'deny_approval_digest_mismatch'].includes(last.code), last.code);
    assert.equal(last.decision, 'deny');
    assert.equal(last.approvalId, null);
    assert.equal(last.classification, 'internal');
    assert.equal(last.channel, 'dispatch');
    const exactlyDigest = last.operationDigest;
    const exactlyDestination = last.destination;

    // approvedBy is server-derived — a caller-supplied value is ignored.
    const approvalRes = await h.api.post('/api/v1/v7/egress/approvals', {
      operationDigest: exactlyDigest, classification: 'internal', destination: exactlyDestination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization',
      expiresAt: iso(h.clock.now + 3600_000), approvedBy: 'attacker-supplied-owner',
    });
    assert.equal(approvalRes.status, 201, JSON.stringify(approvalRes.body));
    assert.equal(approvalRes.body.approval.approvedBy, h.bootstrap.owner.id);
    assert.notEqual(approvalRes.body.approval.approvedBy, 'attacker-supplied-owner');
    assert.deepEqual(approvalRes.body.approval.destination, exactlyDestination);

    // Owner retry → the SAME exact operation digest is allowed on the retry channel.
    await h.retry(projectId, internalPrompt);
    row = await h.drain(internalPrompt);
    assert.equal(h.executionCalls.length, 1, 'the exact approval allows exactly the remote runner call');
    assert.equal(h.executionCalls[0].provider, 'codex');
    assert.ok(h.executionCalls[0].prompt.includes(INTERNAL_MARKER), 'the allow decision is bound to the exact prompt payload');
    ledger = await h.ledger();
    last = ledger.entries.at(-1);
    assert.equal(last.operationId, `prompt-run:${internalPrompt}`);
    assert.equal(last.decision, 'allow');
    assert.equal(last.code, 'allow_remote_with_basis');
    assert.equal(last.channel, 'retry');
    assert.equal(last.classification, 'internal');
    assert.equal(last.operationDigest, exactlyDigest);
    assert.equal(last.approvalId, approvalRes.body.approval.id);
    assert.equal(last.approvedBy, h.bootstrap.owner.id);
    assert.equal(last.basis, 'owner_explicit_authorization');
    assert.equal(last.quarantined, false);
    assertLedgerWhitelist(ledger.entries);

    // The raw synthetic markers never leaked into the ledger/state/audit/logs.
    const ledgerJson = JSON.stringify(ledger);
    for (const marker of [UNKNOWN_MARKER, HIGH_MARKER, CONFIDENTIAL_MARKER, INTERNAL_MARKER]) {
      assertNoRawMarker(h.db, ledgerJson, marker);
    }

    // Approvals are persisted and readable by the owner; no content is returned.
    const approvals = await h.api.get('/api/v1/v7/egress/approvals');
    assert.equal(approvals.status, 200);
    assert.ok(approvals.body.approvals.some((a) => a.id === approvalRes.body.approval.id && a.operationDigest === exactlyDigest));
    assert.equal(JSON.stringify(approvals.body).includes(INTERNAL_MARKER), false);
    assert.equal(JSON.stringify((await h.api.get('/api/v1/v7/egress/policy')).body).includes(INTERNAL_MARKER), false);
  });
});

// ---------------------------------------------------------------------------
// 2. Approval lifecycle denials and local-model allowance.
// ---------------------------------------------------------------------------

test('V7.1 P0-11 egress runtime: expired, digest-mismatched, destination-mismatched and revoked approvals are denied; the local model still runs under active enforcement', async () => {
  await withEgressHarness({}, async (h) => {
    const projectId = await h.createProject('W270 approval lifecycle');
    const policyRes = await h.api.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: 'provider_cli:codex', region: 'test-region',
        maxClassification: 'internal', channels: ['dispatch', 'retry'],
      }],
    });
    assert.equal(policyRes.status, 200);

    let markerCount = 0;
    const newInternalPrompt = async () => {
      markerCount += 1;
      return h.createPrompt(projectId, {
        promptText: `Approval lifecycle internal task ${INTERNAL_MARKER}_AT_${markerCount}.`, mode: 'execute',
        metadata: { egress: { classification: 'internal' } },
      });
    };
    const firstDenial = async () => {
      const promptId = await newInternalPrompt();
      const row = await h.drain(promptId);
      assert.equal(row.status, 'blocked');
      const entry = await h.ledgerFor(promptId);
      // Earlier approvals may exist for other exact digests, so the pure
      // core reports either "approval required" or the exact digest mismatch.
      assert.ok(['deny_approval_required', 'deny_approval_digest_mismatch'].includes(entry.code), entry.code);
      assert.equal(entry.decision, 'deny');
      assert.equal(entry.approvalId, null);
      assert.equal(entry.channel, 'dispatch');
      return { promptId, entry };
    };
    const retryAndExpectDeny = async (promptId, code) => {
      await h.retry(projectId, promptId);
      const row = await h.drain(promptId);
      assert.equal(row.status, 'blocked');
      const entry = await h.ledgerFor(promptId);
      assert.equal(entry.code, code);
      assert.equal(entry.decision, 'deny');
    };

    // expired at the boundary
    const expired = await firstDenial();
    const expiredGrant = await h.api.post('/api/v1/v7/egress/approvals', {
      operationDigest: expired.entry.operationDigest, classification: 'internal', destination: expired.entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 5_000),
    });
    assert.equal(expiredGrant.status, 201);
    h.clock.now += 10_000;
    await retryAndExpectDeny(expired.promptId, 'deny_approval_expired');
    assert.equal(h.executionCalls.length, 0, 'an expired approval never calls the sink');

    // digest mismatch
    const digestMismatch = await firstDenial();
    const wrongDigest = `${digestMismatch.entry.operationDigest.slice(0, -1)}${digestMismatch.entry.operationDigest.endsWith('0') ? '1' : '0'}`;
    const wrongDigestGrant = await h.api.post('/api/v1/v7/egress/approvals', {
      operationDigest: wrongDigest, classification: 'internal', destination: digestMismatch.entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrongDigestGrant.status, 201);
    await retryAndExpectDeny(digestMismatch.promptId, 'deny_approval_digest_mismatch');
    assert.equal(h.executionCalls.length, 0, 'a digest-mismatched approval never calls the sink');

    // destination mismatch
    const destinationMismatch = await firstDenial();
    const wrongDestination = { ...destinationMismatch.entry.destination, region: 'other-region' };
    const wrongDestinationGrant = await h.api.post('/api/v1/v7/egress/approvals', {
      operationDigest: destinationMismatch.entry.operationDigest, classification: 'internal', destination: wrongDestination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrongDestinationGrant.status, 201);
    await retryAndExpectDeny(destinationMismatch.promptId, 'deny_approval_destination_mismatch');
    assert.equal(h.executionCalls.length, 0, 'a destination-mismatched approval never calls the sink');

    // revocation
    const revoked = await firstDenial();
    const revocableGrant = await h.api.post('/api/v1/v7/egress/approvals', {
      operationDigest: revoked.entry.operationDigest, classification: 'internal', destination: revoked.entry.destination,
      channels: ['dispatch', 'retry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(revocableGrant.status, 201);
    const revokeRes = await h.api.post(`/api/v1/v7/egress/approvals/${revocableGrant.body.approval.id}/revoke`, { reason: 'owner_revoked' });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.body.approval.revokedBy, h.bootstrap.owner.id);
    assert.ok(revokeRes.body.approval.revokedAt);
    await retryAndExpectDeny(revoked.promptId, 'deny_approval_revoked');
    assert.equal(h.executionCalls.length, 0, 'a revoked approval never calls the sink');

    // local model is still allowed under the same active enforcement, even
    // without classification/approval (unknown is quarantined from remote only).
    h.db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w270_local','ollama','qwen2.5:0.5b','Qwen','active')").run();
    h.db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES ('m_w270_local','verified','balanced_engineering',92,1,1)").run();
    const ledgerBeforeLocal = (await h.ledger()).total;
    const localPrompt = await h.createPrompt(projectId, {
      promptText: 'LOCAL_ALLOWED_MARKER: answer this locally without any remote egress.', mode: 'ask', modelId: 'm_w270_local',
    });
    const localRow = await h.drain(localPrompt);
    assert.equal(localRow.status, 'completed', `${localRow.status}: ${localRow.error ?? ''}`);
    assert.ok(localRow.output_text.includes('LOCAL_MODEL_ALLOWED_SYNTHETIC_ANSWER'));
    assert.equal(h.localCalls.length, 1);
    assert.equal(h.localCalls[0].chat, true);
    assert.equal(h.executionCalls.length, 0, 'no remote runner was called for the local model');
    assert.equal((await h.ledger()).total, ledgerBeforeLocal, 'the local model is not an outbound remote attempt');
    assert.equal(h.runtime.v7Egress.isEnforced(), true);
  });
});

// ---------------------------------------------------------------------------
// 3. Source-classification derivation from prompt metadata, contextInjection,
//    attachments, current requirements and owner-declared sources.
// ---------------------------------------------------------------------------

test('V7.1 P0-11 egress runtime: effective classification derives from prompt metadata, contextInjection, attachments, current requirements and explicit owner declarations', async () => {
  await withEgressHarness({}, async (h) => {
    const projectId = await h.createProject('W270 source derivation');

    // prompt metadata classification
    const metadataPrompt = await h.createPrompt(projectId, {
      promptText: 'Prompt metadata declares internal classification.', mode: 'execute',
      metadata: { egress: { classification: 'internal' } },
    });
    assert.equal((await h.drain(metadataPrompt)).status, 'blocked');
    let entry = await h.ledgerFor(metadataPrompt);
    assert.equal(entry.classification, 'internal');
    assert.equal(entry.code, 'deny_local_only_policy');

    // explicit owner-declared source for a prompt with no metadata classification
    const declaredPrompt = await h.createPrompt(projectId, {
      promptText: 'Prompt without its own classification; owner declares it.', mode: 'execute',
    });
    const declared = await h.api.post('/api/v1/v7/egress/classifications', {
      promptId: declaredPrompt, classification: 'internal', note: 'owner_declared_internal',
    });
    assert.equal(declared.status, 201, JSON.stringify(declared.body));
    assert.equal(declared.body.classification.declaredBy, h.bootstrap.owner.id);
    assert.equal(declared.body.classification.promptId, declaredPrompt);
    assert.equal((await h.drain(declaredPrompt)).status, 'blocked');
    entry = await h.ledgerFor(declaredPrompt);
    assert.equal(entry.classification, 'internal');
    assert.equal(entry.code, 'deny_local_only_policy');

    // generated metadata sources (derived summary class raises the max)
    const sourcePrompt = await h.createPrompt(projectId, {
      promptText: 'Prompt with an explicit metadata source list.', mode: 'execute',
      metadata: { egress: { classification: 'public', sources: [{ id: 'summary-w270', kind: 'derived_summary', classification: 'confidential' }] } },
    });
    // IMM-03 stricter default: the unified execution policy now denies
    // confidential remote dispatch BEFORE the egress layer. The effective
    // classification snapshot still derives `confidential` from the explicit
    // metadata source; the policy block is the earlier enforcement.
    const sourceRow = await h.drain(sourcePrompt);
    assert.equal(sourceRow.status, 'blocked');
    assert.match(String(sourceRow.error), /classification_remote_prohibited/);
    const sourcePromptRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(sourcePrompt);
    assert.equal(h.runtime.v7Egress.promptBoundaryClassification(sourcePromptRow, { promptClassification: 'internal' }), 'confidential',
      'derived summary source raises the effective classification snapshot to confidential');
    assert.equal(await h.ledgerFor(sourcePrompt), null, 'policy denial pre-empts the egress layer ledger');
    assert.equal(h.executionCalls.length, 0);

    // attachment linked to the prompt is an unknown source by default → quarantine
    const form = new FormData();
    form.append('file', new Blob([`${ATTACHMENT_MARKER} synthetic attachment bytes`], { type: 'text/plain' }), 'private-note.txt');
    form.append('projectId', projectId);
    const uploadRes = await h.app.request('http://localhost/api/v1/attachments', {
      method: 'POST', headers: { cookie: h.owner.cookie }, body: form,
    });
    assert.equal(uploadRes.status, 201, await uploadRes.clone().text());
    const attachment = await uploadRes.json();
    assert.ok(attachment.id);
    const attachmentBody = {
      promptText: 'Prompt with an unclassified attachment.', mode: 'execute',
      metadata: { egress: { classification: 'internal' } }, attachmentIds: [attachment.id],
    };
    // IMM-03 stricter default: the unknown attachment source makes the
    // effective classification unknown at the pre-dispatch policy gate, so the
    // prompt is blocked with classification_unknown and NEVER reaches the
    // egress layer / ledger or the remote sink.
    const attachmentPrompt = await h.createPrompt(projectId, attachmentBody);
    const attachmentBlocked = await h.drain(attachmentPrompt);
    assert.equal(attachmentBlocked.status, 'blocked');
    assert.match(String(attachmentBlocked.error), /classification_unknown/);
    assert.equal(h.executionCalls.length, 0);
    assert.equal(await h.ledgerFor(attachmentPrompt), null, 'the policy denial pre-empts the egress ledger');
    // owner resolves the attachment source by sourceId → retry is now internal
    // and reaches the egress layer (default local-only egress deny).
    const resolveAttachment = await h.api.post('/api/v1/v7/egress/classifications', {
      sourceId: attachment.id, classification: 'internal',
    });
    assert.equal(resolveAttachment.status, 201, JSON.stringify(resolveAttachment.body));
    await h.retry(projectId, attachmentPrompt);
    assert.equal((await h.drain(attachmentPrompt)).status, 'blocked');
    entry = await h.ledgerFor(attachmentPrompt);
    assert.equal(entry.channel, 'retry');
    assert.equal(entry.classification, 'internal');
    assert.equal(entry.code, 'deny_local_only_policy');
    assert.equal(JSON.stringify(await h.ledger()).includes(ATTACHMENT_MARKER), false);
    assert.equal(h.stateRaw().includes(ATTACHMENT_MARKER), false);

    // current requirement source: owner raises one requirement to confidential
    const requirementPrompt = await h.createPrompt(projectId, {
      promptText: 'Prompt with a traceability requirement.', mode: 'execute',
      metadata: { egress: { classification: 'internal' } }, requirements: ['Synthetic traceability requirement'],
    });
    const requirement = h.db.prepare('SELECT id FROM prompt_requirements WHERE prompt_id = ?').get(requirementPrompt);
    assert.ok(requirement?.id);
    // W784 narrow classification fix: an ordinary owner-authorised current
    // requirement takes MAX(metadata class, policy content classification) =
    // internal (NOT the metadata-only unknown), so the prompt is not denied
    // classification_unknown and reaches the egress layer.
    const initialRequirement = await h.drain(requirementPrompt);
    assert.equal(initialRequirement.status, 'blocked');
    assert.equal(initialRequirement.error.includes('classification_unknown'), false);
    let requirementEntry = await h.ledgerFor(requirementPrompt);
    assert.equal(requirementEntry.classification, 'internal');
    assert.equal(requirementEntry.code, 'deny_local_only_policy');
    const resolvedRequirement = await h.api.post('/api/v1/v7/egress/classifications', {
      sourceId: requirement.id, classification: 'confidential',
    });
    assert.equal(resolvedRequirement.status, 201, JSON.stringify(resolvedRequirement.body));
    const ledgerCountBeforeRaise = (await h.ledger()).entries.length;
    await h.retry(projectId, requirementPrompt);
    // IMM-03 stricter default: the owner-raised requirement class makes the
    // effective classification confidential; the policy denies remote dispatch
    // before the egress layer (no new egress ledger row).
    const requirementRow = await h.drain(requirementPrompt);
    assert.equal(requirementRow.status, 'blocked');
    assert.match(String(requirementRow.error), /classification_remote_prohibited/);
    const requirementPromptRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(requirementPrompt);
    assert.equal(h.runtime.v7Egress.promptBoundaryClassification(requirementPromptRow, { promptClassification: 'internal' }), 'confidential');
    assert.equal((await h.ledger()).entries.length, ledgerCountBeforeRaise, 'the policy denial pre-empts the egress layer: no new ledger row');
    assert.equal((await h.ledgerFor(requirementPrompt)).classification, 'internal');
    assert.equal(h.executionCalls.length, 0);

    // contextInjection provenance: the real worker injects an approved
    // provider_cli:codex entry under a restricted project sensitivity.
    const contextPolicy = await h.api.post('/api/v1/v7/context/policies', {
      projectId, approvedProviderDestinations: ['local', 'provider_cli:codex'], sensitivity: 'restricted',
    });
    assert.equal(contextPolicy.status, 200, JSON.stringify(contextPolicy.body));
    const contextEntry = await h.api.post('/api/v1/v7/context/entries', {
      layer: 'project_knowledge', category: 'decision', title: 'Synthetic egress restricted context',
      content: `${CONTEXT_MARKER} restricted project knowledge`, scope: { projectId }, approved: true,
      providerDestination: 'provider_cli:codex',
    });
    assert.equal(contextEntry.status, 201, JSON.stringify(contextEntry.body));
    const contextPrompt = await h.createPrompt(projectId, {
      promptText: 'Use the approved project context for this provider task.', mode: 'execute',
      metadata: { egress: { classification: 'internal' } },
    });
    assert.equal((await h.drain(contextPrompt)).status, 'blocked');
    const contextRow = h.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(contextPrompt);
    const contextMeta = JSON.parse(contextRow.metadata_json || '{}');
    assert.equal(contextMeta.contextInjection?.providerDestination, 'provider_cli:codex', 'the real worker injected the approved context for the provider CLI destination');
    assert.ok(contextMeta.contextInjection.entryIds.includes(contextEntry.body.entry.id));
    entry = await h.ledgerFor(contextPrompt);
    assert.equal(entry.classification, 'highly_confidential', 'restricted context sensitivity raises the effective classification');
    assert.equal(entry.code, 'deny_classification_remote_prohibited');
    assert.equal(h.executionCalls.length, 0, 'no prompt with the above classifications reached the remote sink');
    assert.equal(JSON.stringify(await h.ledger()).includes(CONTEXT_MARKER), false);
    assert.equal(h.stateRaw().includes(CONTEXT_MARKER), false);

    // classification views are owner-only and content-free; revoke is persisted.
    const declarations = await h.api.get('/api/v1/v7/egress/classifications');
    assert.equal(declarations.status, 200);
    assert.ok(declarations.body.classifications.some((d) => d.id === declared.body.classification.id));
    assert.equal(JSON.stringify(declarations.body).includes(CONTEXT_MARKER), false);
    const revoke = await h.api.post(`/api/v1/v7/egress/classifications/${declared.body.classification.id}/revoke`, {});
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.declaration.revokedBy, h.bootstrap.owner.id);
    assert.ok(revoke.body.declaration.revokedAt);
  });
});

// ---------------------------------------------------------------------------
// 4. Remaining outbound channels + the real external webhook telemetry adapter.
// ---------------------------------------------------------------------------

test('V7.1 P0-11 egress runtime: every outbound channel is denied for confidential data with zero sink calls; the real webhook adapter quarantines/blocks high data and allows internal only with exact policy + approval', async () => {
  const webhookOrigin = 'http://127.0.0.1:43167';
  await withEgressHarness({ webhookOrigin }, async (h) => {
    const projectId = await h.createProject('W270 channels and webhook');
    const at = new Date(h.clock.now).toISOString();
    const insertFinding = (id, title, summary, fingerprint) => {
      h.db.prepare(`INSERT INTO proactive_findings (id,fingerprint,project_id,category,severity,title,summary,evidence_json,confidence,response_policy,status,first_detected_at,last_seen_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, fingerprint, projectId, 'synthetic', 'high', title, summary, '[]', 0.9, 'notify', 'open', at, at, at, at);
    };
    const destination = providerCliDestination('codex', 'test-region');

    // high-class external webhook notification is denied before the real fetch
    insertFinding('pf_w270_hi', 'Synthetic high finding', `${WEBHOOK_HIGH_MARKER} must not leave locally`, 'w270:hi');
    const declareHigh = await h.api.post('/api/v1/v7/egress/classifications', {
      sourceId: 'finding:pf_w270_hi', classification: 'highly_confidential',
    });
    assert.equal(declareHigh.status, 201, JSON.stringify(declareHigh.body));
    const webhookDenied = await h.api.post('/api/v1/intelligence/findings/pf_w270_hi/webhook', { url: `${webhookOrigin}/notify` });
    assert.ok(webhookDenied.status >= 400, 'the denied webhook response is an error, never a success');
    assert.equal(h.webhookCalls.length, 0, 'the controlled webhook sink was never called for highly_confidential data');
    let ledger = await h.ledger();
    let last = ledger.entries.at(-1);
    assert.equal(last.operationId, 'webhook:pf_w270_hi');
    assert.equal(last.channel, 'telemetry');
    assert.equal(last.classification, 'highly_confidential');
    assert.equal(last.decision, 'deny');
    assert.equal(last.code, 'deny_classification_remote_prohibited');
    assertNoRawMarker(h.db, JSON.stringify(ledger), WEBHOOK_HIGH_MARKER);

    // shared final gate for the non-provider channels: every channel denies a
    // confidential marker and never invokes the controlled sink.
    const declareChannelSource = await h.api.post('/api/v1/v7/egress/classifications', {
      sourceId: 'w270-channel-confidential-source', classification: 'confidential',
    });
    assert.equal(declareChannelSource.status, 201);
    let channelSinkCalls = 0;
    for (const channel of EGRESS_OUTBOUND_CHANNELS) {
      const operationId = `w270-channel-${channel}`;
      const outcome = await h.runtime.v7Egress.attemptRemote({
        operationId, content: `Synthetic channel marker ${CONFIDENTIAL_MARKER} for ${channel}`,
        destination, channel, sourceId: 'w270-channel-confidential-source', sourceKind: 'prompt_revision', sourceType: 'owner',
      }, async () => { channelSinkCalls += 1; return 'sink reached'; });
      assert.equal(outcome.allowed, false, `${channel} must be denied for confidential data`);
      assert.equal(outcome.code, 'deny_classification_remote_prohibited');
      assert.equal(outcome.decision.channel, channel);
      assert.equal(channelSinkCalls, 0, `${channel} sink was not called`);
    }
    assert.equal(h.executionCalls.length, 0);
    assert.equal(h.webhookCalls.length, 0);
    // unclassified shared-gate source is remote quarantine on fallback
    const unclassified = await h.runtime.v7Egress.attemptRemote({
      operationId: 'w270-channel-unclassified', content: `Unknown ${UNKNOWN_MARKER}`,
      destination, channel: 'fallback', sourceId: 'w270-channel-unclassified-source',
      sourceKind: 'tool_output', sourceType: 'tool',
    }, async () => { channelSinkCalls += 1; });
    assert.equal(unclassified.allowed, false);
    assert.equal(unclassified.decision.decision, 'quarantine');
    assert.equal(unclassified.code, 'quarantine_unknown_classification');
    assert.equal(channelSinkCalls, 0);
    ledger = await h.ledger();
    assertLedgerWhitelist(ledger.entries);
    for (const marker of [WEBHOOK_HIGH_MARKER, CONFIDENTIAL_MARKER, UNKNOWN_MARKER]) {
      assertNoRawMarker(h.db, JSON.stringify(ledger), marker);
    }

    // An internal webhook can be allowed only after exact policy + approval,
    // and the approved body then reaches the controlled sink exactly once.
    insertFinding('pf_w270_ok', 'Synthetic internal finding', `${WEBHOOK_OK_MARKER} approved external notification`, 'w270:ok');
    const declareOk = await h.api.post('/api/v1/v7/egress/classifications', {
      sourceId: 'finding:pf_w270_ok', classification: 'internal',
    });
    assert.equal(declareOk.status, 201, JSON.stringify(declareOk.body));
    const webhookDest = webhookDestination(`${webhookOrigin}/notify`);
    const policyRes = await h.api.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{ providerId: webhookDest.providerId, region: webhookDest.region, maxClassification: 'internal', channels: ['telemetry'] }],
    });
    assert.equal(policyRes.status, 200, JSON.stringify(policyRes.body));
    const deniedNoApproval = await h.api.post('/api/v1/intelligence/findings/pf_w270_ok/webhook', { url: `${webhookOrigin}/notify` });
    assert.ok(deniedNoApproval.status >= 400);
    assert.equal(h.webhookCalls.length, 0, 'policy without an exact approval does not dispatch');
    ledger = await h.ledger();
    last = ledger.entries.at(-1);
    assert.equal(last.operationId, 'webhook:pf_w270_ok');
    assert.equal(last.channel, 'telemetry');
    assert.equal(last.code, 'deny_approval_required');
    const webhookDigest = last.operationDigest;
    const webhookDestinationBinding = last.destination;
    const approvalRes = await h.api.post('/api/v1/v7/egress/approvals', {
      operationDigest: webhookDigest, classification: 'internal', destination: webhookDestinationBinding,
      channels: ['telemetry'], basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(approvalRes.status, 201, JSON.stringify(approvalRes.body));
    const allowed = await h.api.post('/api/v1/intelligence/findings/pf_w270_ok/webhook', { url: `${webhookOrigin}/notify` });
    assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
    assert.equal(allowed.body.delivered, true);
    assert.equal(h.webhookCalls.length, 1, 'the approved telemetry payload reaches the real webhook sink exactly once');
    assert.ok(h.webhookCalls[0].body.includes(WEBHOOK_OK_MARKER));
    ledger = await h.ledger();
    last = ledger.entries.at(-1);
    assert.equal(last.operationId, 'webhook:pf_w270_ok');
    assert.equal(last.channel, 'telemetry');
    assert.equal(last.decision, 'allow');
    assert.equal(last.code, 'allow_remote_with_basis');
    assert.equal(last.operationDigest, webhookDigest);
    assert.equal(last.approvalId, approvalRes.body.approval.id);
    assert.equal(last.approvedBy, h.bootstrap.owner.id);
    assertLedgerWhitelist(ledger.entries);
  });
});

// ---------------------------------------------------------------------------
// 5. Tamper-evident persisted state, corrupt fail-closed, honest activation.
// ---------------------------------------------------------------------------

test('V7.1 P0-11 egress runtime: persisted state is tamper-evident, corrupt state fails closed, and without the flag or owner state enforcement is a transparent pass-through', async () => {
  await withEgressHarness({}, async (h) => {
    const projectId = await h.createProject('W270 state integrity');
    const promptId = await h.createPrompt(projectId, {
      promptText: 'Internal task before state tampering.', mode: 'execute', metadata: { egress: { classification: 'internal' } },
    });
    assert.equal((await h.drain(promptId)).status, 'blocked');
    const before = await h.ledger();
    assert.equal(before.total, 1);
    assert.equal(before.entries[0].code, 'deny_local_only_policy');

    // Tamper the persisted policy without updating the state integrity digest.
    const raw = JSON.parse(h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY).value_json);
    raw.policy.localOnly = false;
    h.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(raw), V7_EGRESS_STATE_KEY);
    const corruptStatus = await h.api.get('/api/v1/v7/egress/status');
    assert.equal(corruptStatus.status, 200);
    assert.equal(corruptStatus.body.corrupt, true);
    assert.equal(corruptStatus.body.enforcement, 'active_corrupt_fail_closed');
    // IMM-03 stricter default: the corrupt egress state makes the boundary
    // classification snapshot fail closed to unknown, so prompt ADMISSION is
    // denied with 403 classification_unknown — earlier than the old egress
    // step (egress_runtime/state_corrupt). No prompt row, no ledger row.
    const tamperBody = {
      promptText: 'Internal task after state tampering.', mode: 'execute', metadata: { egress: { classification: 'internal' } },
    };
    const tamperedAdmission = await h.api.post('/api/v1/prompts', { projectId, ...tamperBody });
    assert.equal(tamperedAdmission.status, 403, JSON.stringify(tamperedAdmission.body));
    assert.equal(tamperedAdmission.body.code, 'classification_unknown');
    assert.equal(tamperedAdmission.body.promptCreated, false);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE prompt_text = ?').get(tamperBody.promptText).c, 0);
    assert.equal(h.executionCalls.length, 0, 'corrupt state fails closed and never calls the remote sink');
    // A corrupt state is unreadable and immutable from the enforcement path:
    // it is never silently rewritten with a new approval/ledger entry.
    const corruptLedger = await h.ledger();
    assert.equal(corruptLedger.total, 0);
    const tamperedState = h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY).value_json;
    assert.equal(JSON.parse(tamperedState).policy.localOnly, false, 'the corrupt raw row is left untouched for the owner to inspect/reset');

    // Explicit owner policy write is the reset path; the new state is valid.
    const reset = await h.api.post('/api/v1/v7/egress/policy', { localOnly: true, allowedDestinations: [] });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.equal((await h.api.get('/api/v1/v7/egress/status')).body.corrupt, false);
    const afterResetPrompt = await h.createPrompt(projectId, {
      promptText: 'Internal task after owner state reset.', mode: 'execute', metadata: { egress: { classification: 'internal' } },
    });
    assert.equal((await h.drain(afterResetPrompt)).status, 'blocked');
    const afterReset = await h.ledger();
    assert.equal(afterReset.total, 1, 'the owner reset starts a fresh trusted ledger that records the new denied attempt');
    assert.equal(afterReset.entries.at(-1).code, 'deny_local_only_policy');
    assert.equal(afterReset.entries.at(-1).classification, 'internal');
  });

  // No flag and no persisted state: enforcement is inactive, state is untouched,
  // and a guarded remote attempt is a transparent pass-through to its sink.
  const defaultRuntime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7EgressEnforcement: false });
  try {
    assert.equal(defaultRuntime.v7Egress.isEnforced(), false);
    const status = defaultRuntime.v7Egress.status();
    assert.equal(status.enabled, false);
    assert.equal(status.enforcement, 'inactive');
    assert.equal(status.statePresent, false);
    const destination = providerCliDestination('codex', 'provider-default');
    let calls = 0;
    const out = await defaultRuntime.v7Egress.attemptRemote({
      operationId: 'w270-inactive-check', content: 'any content', destination, channel: 'dispatch',
    }, async () => { calls += 1; return 'pass-through'; });
    assert.equal(out.allowed, true);
    assert.equal(out.enforced, false);
    assert.equal(out.result, 'pass-through');
    assert.equal(calls, 1);
    assert.equal(defaultRuntime.db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY).c, 0,
      'inactive enforcement does not create or read a policy state');
  } finally {
    try { defaultRuntime.db.close(); } catch { /* ignore */ }
  }
});
