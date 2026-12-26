// W826 — owner-only merge-train Mission Control view route (real wired e2e).
//
// Covers: central auth (anon 401 / signed-in non-owner 403 / owner 200),
// GET-only 404, strict no-query 400, cache-control no-store, the response
// envelope, and a synthetic persisted integration/lifecycle fixture proving
// the server-derived pending-seal count/validation, per-candidate branch and
// evidenceGate verdicts come from real persisted docs — with no raw options/
// checks/tokens and no writes. Governed honest mode, compat warning and
// provider-missing are asserted separately.
//
// Local-only: loopback IdP on 127.0.0.1, temp SQLite DB, synthetic fixtures.
// No external network/provider/credentials, no real git, no full L4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  MERGE_TRAIN_MISSION_VIEW_SCHEMA, MERGE_TRAIN_PENDING_SEAL_SCHEMA, MERGE_TRAIN_STATUS_SCHEMA,
} from '../../../packages/shall-product/src/mergeTrainMissionView.js';
import {
  createIntegrationQueueState, enqueueCandidate, integrationQueueDigest,
} from '../../../packages/shall-product/src/integrationQueue.js';
import {
  V7_INTEGRATION_STATE_SCHEMA, V7_INTEGRATION_STATE_VERSION, V7_INTEGRATION_SETTINGS_KEY,
} from '../src/lifecycleIntegration.js';

const VIEW_PATH = '/api/v1/v7/local-ci/merge-train/mission-view';
const STATUS_PATH = '/api/v1/v7/local-ci/merge-train/status';
const NOW = Date.parse('2026-12-26T09:30:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const SECRET_SENTINEL = 'W826_SYNTHETIC_SECRET_SENTINEL_DO_NOT_ECHO';
const FENCING_TOKEN = 'W826_RAW_FENCING_TOKEN_SENTINEL';

const CLIENT_ID = '1234567890-w826.apps.googleusercontent.com';
const CLIENT_SECRET = 'w826-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43296/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-8261', email: 'w826-owner@example.invalid', email_verified: true, name: 'W826 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-8262', email: 'w826-second@example.invalid', email_verified: true, name: 'W826 Second' });

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
  'SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE', 'SHALL_V7_LOCAL_CI_MERGE_GATE_MODE',
  'SHALL_V7_MERGE_TRAIN_CI_CONFIG',
];

async function withAuthEnv(overrides, run) {
  const saved = {};
  for (const key of AUTH_ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(overrides)) if (value !== undefined) process.env[key] = value;
    return await run();
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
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
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `test IdP authorize status ${idpResponse.status}`);
  const callbackUrl = new URL(idpResponse.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

async function request(app, method, path, { cookie, body, headers: extra } = {}) {
  const headers = { ...(extra ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  return { status: res.status, body: parsed, raw, cacheControl: res.headers.get('cache-control') };
}

function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key } = {}) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w826-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w826-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w826-test-verified-identity' } });
}

function createNonOwnerCookie(runtime) {
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w826_nonowner', runtime.bootstrap.tenantId, 'w826-nonowner@example.invalid', 'W826 Non Owner', 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(runtime.bootstrap.orgId, 'u_w826_nonowner', 'engineer');
  runtime.accountMigration.ensureAccountForUser('u_w826_nonowner');
  const session = runtime.accountMigration.createSessionForUser({ userId: 'u_w826_nonowner' });
  return `shall_web_session=${session.token}`;
}

function makeRuntime({ dir, idp = null, provider = undefined, auth = false }) {
  const dbPath = join(dir, 'w826-mission-view.db');
  const runtime = createApp({
    dbPath,
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => NOW,
    v7HostResourceFacts: () => ({}),
    ...(idp ? { authTestIdp: idp } : {}),
    ...(provider !== undefined ? { v7MergeTrainProvider: provider } : {}),
    ...(auth ? {} : {}),
  });
  return { runtime, dbPath };
}

function fakeProvider() {
  return {
    admission: () => null,
    ciRunner: () => { throw new Error('w826 fixture provider must not be invoked'); },
    gateInputFor: () => { throw new Error('w826 fixture provider must not be invoked'); },
  };
}

function setSetting(db, key, value) {
  db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(value), iso(NOW));
}

function seedLifecycleRun(db, runId, { candidateId = null, branch = null, executionBranch = null, verdict = null, status = 'ready_for_integration' } = {}) {
  const doc = {
    schema: 'shall.v7Lifecycle.run.v1',
    version: 1,
    runId,
    correlationId: `corr-w826-${runId}`,
    title: `W826 synthetic ${runId}`,
    status,
    projectId: 'p_w826',
    workspaceId: 'w_w826',
    tenantId: 't_w826',
    tasks: [],
    events: [],
    receipts: [],
    evidence: [],
    findings: [],
    commands: {},
    reviewState: {
      attempt: 1, promptId: null, lease: null, claim: null, outcome: null, status: null,
      lastResult: { verdict: 'pass' }, needsRereview: false,
    },
    integration: { candidateId, phase: 'queued' },
    execution: executionBranch ? { branch: executionBranch } : undefined,
    prDraft: branch ? { branch } : undefined,
    evidenceGate: verdict ? { schema: 'shall.v7Lifecycle.evidenceGate.v1', verdict } : undefined,
    delivery: status === 'delivered' ? { status: 'delivered' } : null,
  };
  setSetting(db, `v7.lifecycle.run.${runId}`, doc);
}

const REPOSITORY = '/tmp/shall-w826-synthetic-repository';
const TARGET_BRANCH = 'main';

/**
 * Synthetic persisted fixture for the seeded governed-view test. Builds a real
 * integration-queue state through the pure queue functions, then persists the
 * single integration doc (pending seals, last run, review authorization) plus
 * lifecycle run docs (branches + evidenceGate verdicts).
 */
function seedGovernedFixture(runtime) {
  const db = runtime.db;
  const baseSha = '1'.repeat(40);
  const mergedSha = '2'.repeat(40);
  const isolatedSha = '3'.repeat(40);
  const conflictSha = '4'.repeat(40);
  const appliedSha = 'c'.repeat(40);
  const appliedTreeHash = '9'.repeat(40);
  const sourceTreeHash = '8'.repeat(40);

  let state = createIntegrationQueueState();
  const enqueue = (candidateId, candidateSha) => {
    state = enqueueCandidate(state, {
      repository: REPOSITORY,
      targetBranch: TARGET_BRANCH,
      now: NOW,
      candidateId,
      candidateSha,
      baseSha,
      changedFiles: ['src/w826.txt'],
      resourceKeys: [],
      author: { id: 'owner-w826', name: 'W826 Owner' },
      title: `W826 fixture ${candidateId}`,
    }).state;
  };
  enqueue('cand_w826_merged', mergedSha);
  enqueue('cand_w826_iso', isolatedSha);
  enqueue('cand_w826_conflict', conflictSha);
  // The pure queue returns frozen state; fixture edits happen on a writable
  // JSON clone (the persisted doc is plain JSON, exactly like the real store).
  state = JSON.parse(JSON.stringify(state));

  const queueKey = Object.keys(state.queues)[0];
  const queue = state.queues[queueKey];
  queue.candidates.cand_w826_merged.status = 'integrated';
  queue.candidates.cand_w826_merged.integrated = { integratedSha: appliedSha, baseSha, checks: [] };
  queue.candidates.cand_w826_conflict.status = 'conflict';
  queue.candidates.cand_w826_conflict.conflict = { code: 'merge_conflict' };
  queue.writerLease = {
    writerId: 'writer-w826',
    acquiredAt: iso(NOW - 60_000),
    lastHeartbeatAt: iso(NOW - 1_000),
    expiresAt: iso(NOW + 600_000),
    candidateId: 'cand_w826_iso',
    token: FENCING_TOKEN,
  };
  state.lastSeq = (Number(state.lastSeq) || 0) + 3;
  state.updatedAt = iso(NOW - 1_000);
  const queueDigest = integrationQueueDigest(state);

  const validSeal = {
    schema: MERGE_TRAIN_PENDING_SEAL_SCHEMA,
    pendingId: 'mtpend_w826_valid',
    status: 'pending',
    repository: REPOSITORY,
    targetBranch: TARGET_BRANCH,
    authorizationId: 'mtdel_w826_synthetic',
    reviewAuthorizationId: 'mtra_w826_synthetic',
    actorUserId: 'owner-w826',
    policyId: 'policy-w826',
    policyVersion: 1,
    policyDigest: `sha256:${'d'.repeat(64)}`,
    configDigest: `sha256:${'f'.repeat(64)}`,
    suiteId: 'w826-suite',
    queueDigestBefore: queueDigest,
    baseSha,
    targetTipSha: baseSha,
    trainId: 'train_w826_1',
    round: 1,
    candidateId: 'cand_w826_merged',
    runId: 'lr_w826_merged',
    appliedOrder: 0,
    appliedCommitSha: appliedSha,
    appliedTreeHash,
    parentSha: baseSha,
    sourceCommitSha: mergedSha,
    sourceTreeHash,
    prospectiveCandidateSha: appliedSha,
    criterionChecks: [{ name: SECRET_SENTINEL }],
    checks: [{ name: SECRET_SENTINEL, passed: true }],
    options: { bindingFacts: { nested: SECRET_SENTINEL } },
    ciLogDigest: `sha256:${'7'.repeat(64)}`,
    gateCapturedAt: iso(NOW - 30_000),
    authorizationApprovedAt: iso(NOW - 120_000),
    authorizationExpiresAt: iso(NOW + 3_600_000),
  };
  const invalidSeal = {
    ...validSeal,
    schema: 'shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v0',
    pendingId: 'mtpend_w826_invalid',
    candidateId: 'cand_w826_iso',
    runId: 'lr_w826_iso',
    options: { bindingFacts: { nested: SECRET_SENTINEL } },
  };
  delete invalidSeal.appliedTreeHash;

  const lastRun = {
    schema: 'shall.v7Lifecycle.mergeTrain.run.v1',
    version: 1,
    at: iso(NOW - 5 * 60_000),
    actorUserId: 'owner-w826',
    train: {
      status: 'blocked',
      stopReason: 'round_limit',
      baseShaBefore: baseSha,
      tipShaBefore: baseSha,
      tipShaAfter: appliedSha,
      observedTargetTipSha: appliedSha,
      rounds: 1,
      ciRuns: 2,
      mergedCandidates: ['cand_w826_merged'],
      isolatedCandidates: ['cand_w826_iso'],
      lastAttemptedTrainId: 'train_w826_1',
      planIds: [],
      evidenceDir: null,
    },
    candidates: [
      {
        candidateId: 'cand_w826_merged', disposition: 'merged', reason: 'merged',
        queueStatusBefore: 'queued', queueStatusAfter: 'integrated', runId: 'lr_w826_merged',
      },
      {
        candidateId: 'cand_w826_iso', disposition: 'isolated', isolationReason: 'checks_failed',
        stage: 'combined_checks', findingCodes: ['tests_failed'],
        queueStatusBefore: 'queued', queueStatusAfter: 'queued', runId: 'lr_w826_iso',
      },
    ],
    mergedCandidates: ['cand_w826_merged'],
    isolatedCandidates: ['cand_w826_iso'],
    queueDigestBefore: queueDigest,
    queueDigestAfter: queueDigest,
    delivered: [{ runId: 'lr_w826_merged', candidateId: 'cand_w826_merged', integratedSha: appliedSha, baseSha }],
    deliveryPending: [],
    blockedRuns: [],
    idempotent: false,
    auditSeq: 1,
  };

  setSetting(db, V7_INTEGRATION_SETTINGS_KEY, {
    schema: V7_INTEGRATION_STATE_SCHEMA,
    version: V7_INTEGRATION_STATE_VERSION,
    queue: state,
    bindings: {
      lr_w826_merged: { candidateId: 'cand_w826_merged', repository: REPOSITORY, targetBranch: TARGET_BRANCH },
      lr_w826_iso: { candidateId: 'cand_w826_iso', repository: REPOSITORY, targetBranch: TARGET_BRANCH },
    },
    targetChecks: {},
    mergeTrain: lastRun,
    mergeTrainDeliveryPendingSeals: [validSeal, invalidSeal],
    mergeTrainReviewAuthorizations: [{
      authorizationId: 'mtra_w826_synthetic',
      actorUserId: 'owner-w826',
      baseSha,
      queueDigest,
      policyDigest: `sha256:${'d'.repeat(64)}`,
      approvedAt: iso(NOW - 120_000),
      expiresAt: iso(NOW + 3_600_000),
      candidateIds: ['cand_w826_merged', 'cand_w826_iso', 'cand_w826_conflict'],
    }],
    updatedAt: iso(NOW - 1_000),
  });

  // Referenced runs: merged -> governed evidenceGate pass; isolated -> persisted
  // run exists but has no evidenceGate verdict (not_evaluated).
  seedLifecycleRun(db, 'lr_w826_merged', {
    candidateId: 'cand_w826_merged', branch: 'feature/w826-merged', verdict: 'pass', status: 'delivered',
  });
  seedLifecycleRun(db, 'lr_w826_iso', {
    candidateId: 'cand_w826_iso', executionBranch: 'feature/w826-iso',
  });
  // NOT referenced by lastRun: its 'fail' verdict must never be counted.
  seedLifecycleRun(db, 'lr_w826_unreferenced', { branch: 'feature/w826-unreferenced', verdict: 'fail' });

  return { queueDigest, validSeal, invalidSeal, lastRun };
}

/** Persisted row/count footprint excluding the shared session-last-seen UPDATE. */
function persistedFootprint(runtime) {
  const db = runtime.db;
  const tables = db.prepare(`SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map((row) => row.name);
  const counts = {};
  for (const table of tables) {
    // Every authenticated request touches the session resolver's last_seen_at
    // (shared auth middleware, not this route); exclude it from the write check.
    if (table === 'shall_account_sessions') continue;
    counts[table] = db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
  }
  const settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  return { counts, settingsDigest: sha256(JSON.stringify(settings)) };
}

function alertCodes(view) { return view.alerts.map((item) => item.code); }
function blockerCodes(view) { return view.blockers.map((item) => item.code); }

async function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// 1. Authenticated owner-only route + seeded governor fixture.
// ---------------------------------------------------------------------------

test('W826 mission-view route: anon 401, non-owner 403, owner 200, GET-only 404, strict query 400, no-store, no writes, seeded governed view is honest and token-free', async () => {
  const idp = await startIdp();
  const dir = mkdtempSync(join(tmpdir(), 'shall-w826-app-'));
  let ctx = null;
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      ctx = { ...makeRuntime({ dir, idp, provider: fakeProvider() }), dir };
      const runtime = ctx.runtime;
      const seed = seedGovernedFixture(runtime);

      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const ownerCookie = await signIn(runtime.app);
      const nonOwnerCookie = createNonOwnerCookie(runtime);

      // ---- central auth gate: 401 anon, 403 signed-in non-owner ----
      const anon = await request(runtime.app, 'GET', VIEW_PATH);
      assert.equal(anon.status, 401, anon.raw);
      assert.equal(anon.body.code, 'auth/not-signed-in');

      const nonOwner = await request(runtime.app, 'GET', VIEW_PATH, { cookie: nonOwnerCookie });
      assert.equal(nonOwner.status, 403, nonOwner.raw);
      assert.equal(nonOwner.body.code, 'authz/route-not-wired');

      const nonOwnerQuery = await request(runtime.app, 'GET', `${VIEW_PATH}?candidateId=x`, { cookie: nonOwnerCookie });
      assert.equal(nonOwnerQuery.status, 403, 'the auth gate runs before query validation');

      // ---- owner 200: envelope, view shape, injected-clock now ----
      const before = persistedFootprint(runtime);
      const ownerRes = await request(runtime.app, 'GET', VIEW_PATH, { cookie: ownerCookie });
      assert.equal(ownerRes.status, 200, ownerRes.raw);
      assert.equal(ownerRes.cacheControl, 'no-store');
      const body = ownerRes.body;
      assert.equal(body.ok, true);
      assert.equal(body.schema, MERGE_TRAIN_MISSION_VIEW_SCHEMA);
      assert.equal(body.view.schema, MERGE_TRAIN_MISSION_VIEW_SCHEMA);
      assert.equal(body.view.version, 1);
      assert.equal(body.view.sourceSchema, MERGE_TRAIN_STATUS_SCHEMA);
      assert.equal(body.view.readOnly, true);
      assert.equal(body.view.actionsAvailable, false);
      assert.equal(body.view.now, iso(NOW));
      const view = body.view;

      // ---- governed mode honest (default governance, provider configured) ----
      assert.equal(view.state, 'ready');
      assert.deepEqual(view.diagnostics.codes, []);
      assert.equal(view.mode.providerConfigured, true);
      assert.deepEqual(view.mode.missingProducers, []);
      assert.equal(view.mode.mergeTrainGate, 'w781-governed-always');
      assert.equal(view.mode.w781GovernedAlways, true);
      assert.equal(view.mode.localCIGateMode, 'governed');
      assert.equal(view.mode.lifecycleEvidencePolicy, 'governed');
      assert.equal(view.mode.lifecycleEvidenceCompat, false);
      assert.equal(view.mode.lifecycleEvidenceRequired, true);

      // ---- queue: digest + counts + per-candidate branch from the persisted
      // lifecycle run (prDraft.branch / execution.branch), never fabricated ----
      assert.equal(view.queue.digest, seed.queueDigest);
      assert.deepEqual(view.queue.countsByStatus, {
        queued: 1, integrating: 0, integrated: 1, conflict: 1, rejected: 0, unknown: 0,
      });
      assert.equal(view.queue.totalCandidates, 3);
      assert.equal(view.queue.returnedCandidates, 3);
      const byId = Object.fromEntries(view.queue.candidates.map((candidate) => [candidate.candidateId, candidate]));
      assert.equal(byId.cand_w826_merged.branch, 'feature/w826-merged');
      assert.equal(byId.cand_w826_iso.branch, 'feature/w826-iso');
      assert.equal(byId.cand_w826_conflict.branch, null, 'a candidate without persisted branch data must stay null');
      assert.equal(byId.cand_w826_merged.status, 'integrated');
      assert.equal(byId.cand_w826_iso.status, 'queued');
      assert.equal(byId.cand_w826_conflict.status, 'conflict');

      // ---- composed review TTL is computed from the injected now ----
      assert.equal(view.composedReview.state, 'valid');
      assert.equal(view.composedReview.latest.ttlRemainingMs, 3_600_000);
      assert.equal(view.composedReview.latest.queueDigestMatches, true);

      // ---- persisted pending seals: count + structural validation states ----
      assert.equal(view.pendingSeals.exposed, true);
      assert.equal(view.pendingSeals.source, 'caller_supplied');
      assert.equal(view.pendingSeals.validationScope, 'structural_only');
      assert.equal(view.pendingSeals.state, 'invalid');
      assert.equal(view.pendingSeals.count, 2);
      assert.equal(view.pendingSeals.validCount, 1);
      assert.equal(view.pendingSeals.invalidCount, 1);
      assert.equal(view.pendingSeals.returned, 2);
      const validSeal = view.pendingSeals.seals.find((seal) => seal.pendingId === 'mtpend_w826_valid');
      const invalidSeal = view.pendingSeals.seals.find((seal) => seal.pendingId === 'mtpend_w826_invalid');
      assert.equal(validSeal.validation, 'structurally_valid');
      assert.equal(validSeal.candidateId, 'cand_w826_merged');
      assert.equal(validSeal.runId, 'lr_w826_merged');
      assert.equal(validSeal.commitShortSha, 'c'.repeat(12));
      assert.equal(invalidSeal.validation, 'invalid');
      assert.ok(invalidSeal.validationCodes.includes('pending_seal_schema_invalid'));
      assert.ok(invalidSeal.validationCodes.includes('pending_seal_missing_binding'));
      for (const seal of view.pendingSeals.seals) {
        assert.equal(Object.hasOwn(seal, 'options'), false, 'pending-seal options must never be projected');
        assert.equal(Object.hasOwn(seal, 'checks'), false, 'pending-seal checks must never be projected');
        assert.equal(Object.hasOwn(seal, 'criterionChecks'), false);
        assert.equal(Object.hasOwn(seal, 'authorizationId'), false);
        assert.equal(Object.hasOwn(seal, 'actorUserId'), false);
      }

      // ---- lastRun + evidenceGate verdicts from persisted lifecycle docs ----
      assert.equal(view.lastRun.trainId, 'train_w826_1');
      assert.equal(view.lastRun.status, 'blocked');
      assert.deepEqual(view.lastRun.mergedCandidates, ['cand_w826_merged']);
      assert.deepEqual(view.lastRun.isolatedCandidates, ['cand_w826_iso']);
      assert.equal(view.lastRun.counts.merged, 1);
      assert.equal(view.lastRun.counts.isolated, 1);
      assert.equal(view.lastRun.counts.delivered, 1);
      assert.equal(view.lastRun.counts.deliveryPending, 0);
      assert.equal(view.lastRun.evidenceGate.state, 'available');
      assert.equal(view.lastRun.evidenceGate.total, 2);
      assert.deepEqual(view.lastRun.evidenceGate.verdicts, {
        pass: 1, fail: 0, not_evaluated: 1, unknown: 0,
      }, 'only the referenced merged/isolated runs are counted; the unreferenced fail verdict is excluded');

      // ---- alerts / blockers derived from the real data ----
      const alerts = alertCodes(view);
      const blockers = blockerCodes(view);
      for (const expected of [
        'delivery_evidence_required', 'queue_conflicts', 'pending_seals_present',
        'pending_seals_invalid', 'isolated_candidates', 'last_run_blocked',
      ]) assert.ok(alerts.includes(expected), `missing alert ${expected}: ${alerts.join(',')}`);
      assert.equal(alerts.includes('provider_missing'), false);
      assert.equal(alerts.includes('governed_compat_mode'), false);
      assert.equal(alerts.includes('composed_review_missing'), false);
      assert.equal(alerts.includes('evidence_gate_verdicts_unavailable'), false);
      assert.equal(alerts.includes('evidence_gate_verdicts_failed'), false);
      assert.equal(alerts.includes('status_degraded'), false);
      assert.ok(blockers.includes('delivery_evidence_required'));
      assert.ok(blockers.includes('queue_candidates_conflict'));
      assert.ok(blockers.includes('pending_seals_invalid'));
      assert.ok(view.blockers.find((b) => b.code === 'delivery_evidence_required').routeId === 'merge_train_delivery_evidence');
      assert.ok(blockers.includes('owner_conflict_resolution') === false);

      // ---- no raw sentinel/token anywhere in the response ----
      assert.equal(ownerRes.raw.includes(SECRET_SENTINEL), false, 'raw seal options/checks must not echo');
      assert.equal(ownerRes.raw.includes(FENCING_TOKEN), false, 'writer lease fencing token must not echo');
      assert.equal(ownerRes.raw.includes('criterionChecks'), false);
      assert.equal(ownerRes.raw.includes('"options"'), false);
      assert.equal(ownerRes.raw.includes('"checks"'), false);
      assert.equal(ownerRes.raw.includes('ownershipToken'), false);
      assert.equal(ownerRes.raw.includes('actorUserId'), false);
      assert.equal(ownerRes.raw.includes('reviewAuthorizationId'), false);

      // ---- original GET status is unchanged/back-compatible and token-free ----
      const statusRes = await request(runtime.app, 'GET', STATUS_PATH, { cookie: ownerCookie });
      assert.equal(statusRes.status, 200, statusRes.raw);
      assert.equal(statusRes.body.schema, MERGE_TRAIN_STATUS_SCHEMA);
      assert.equal(Object.hasOwn(statusRes.body, 'view'), false);
      assert.equal(statusRes.raw.includes(FENCING_TOKEN), false);
      assert.equal(statusRes.raw.includes('"branch"'), false, 'status keeps no per-candidate branch (additive only on the view)');

      // ---- strict query: any query parameter is a fixed 400, never echoed ----
      for (const query of ['?candidateId=x', '?limit=1', '?x=1', `?secret=${SECRET_SENTINEL}`]) {
        const bad = await request(runtime.app, 'GET', `${VIEW_PATH}${query}`, { cookie: ownerCookie });
        assert.equal(bad.status, 400, `${query}: ${bad.raw}`);
        assert.equal(bad.body.code, 'merge_train/unknown_query');
        assert.equal(bad.cacheControl, 'no-store');
        assert.equal(bad.raw.includes('candidateId'), false);
        assert.equal(bad.raw.includes('limit'), false);
        assert.equal(bad.raw.includes(SECRET_SENTINEL), false);
      }

      // ---- GET-only: other owner methods are not registered (Hono 404) ----
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const r = await request(runtime.app, method, VIEW_PATH, {
          cookie: ownerCookie, ...(method === 'DELETE' ? {} : { body: {} }),
        });
        assert.equal(r.status, 404, `${method} must be 404: ${r.raw}`);
      }

      // ---- repeatable + no writes: same view, same persisted footprint ----
      const second = await request(runtime.app, 'GET', VIEW_PATH, { cookie: ownerCookie });
      assert.equal(second.status, 200);
      assert.deepEqual(second.body.view, view);
      const after = persistedFootprint(runtime);
      assert.deepEqual(after, before, 'the route, its 400s and its 404s must not write SQLite state (session last_seen excluded)');

      // DB file still exists and the seeded settings row was untouched.
      assert.ok(readFileSync(ctx.dbPath).length > 0);
      const row = runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_INTEGRATION_SETTINGS_KEY);
      assert.equal(JSON.parse(row.value_json).schema, V7_INTEGRATION_STATE_SCHEMA);
    });
  } finally {
    if (ctx) await closeRuntime(ctx);
    await idp.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Honesty modes (no auth env: the shared test harness falls back to the
//    local owner actor for the central gate, as in the other local route tests).
// ---------------------------------------------------------------------------

test('W826 mission view honesty: provider missing stays critical, compat warns, and absent lifecycle docs leave evidenceGate unavailable (no fabricated verdicts)', async () => {
  await withAuthEnv({}, async () => {
    // --- A. default governed + NO provider configured -----------------------
    const dirA = mkdtempSync(join(tmpdir(), 'shall-w826-missing-'));
    const ctxA = { ...makeRuntime({ dir: dirA }), dir: dirA };
    try {
      const res = await request(ctxA.runtime.app, 'GET', VIEW_PATH);
      assert.equal(res.status, 200, res.raw);
      assert.equal(res.cacheControl, 'no-store');
      const view = res.body.view;
      assert.equal(view.mode.providerConfigured, false);
      assert.deepEqual(view.mode.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
      assert.equal(view.mode.mergeTrainGate, 'w781-governed-always');
      assert.equal(view.mode.w781GovernedAlways, true);
      assert.equal(view.mode.lifecycleEvidencePolicy, 'governed');
      assert.equal(view.mode.lifecycleEvidenceCompat, false);
      assert.equal(view.mode.lifecycleEvidenceRequired, true);
      assert.ok(alertCodes(view).includes('provider_missing'));
      assert.ok(alertCodes(view).includes('delivery_evidence_required'));
      const providerBlocker = view.blockers.find((b) => b.code === 'provider_unconfigured');
      assert.ok(providerBlocker);
      assert.equal(providerBlocker.severity, 'critical');
      assert.equal(providerBlocker.needed, 'trusted_ci_config');
      assert.deepEqual(providerBlocker.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
      assert.equal(view.pendingSeals.exposed, false);
      assert.equal(view.pendingSeals.state, 'unavailable');
      assert.equal(view.pendingSeals.count, null, 'unknown pending-seal count must not be shown as zero');
      assert.deepEqual(view.pendingSeals.reasonCodes, ['pending_seals_not_exposed']);
      assert.equal(view.lastRun, null);
      assert.equal(view.queue.totalCandidates, 0);
    } finally {
      await closeRuntime(ctxA);
    }

    // --- B. explicit compat: honest warning, never a governed claim ---------
    const dirB = mkdtempSync(join(tmpdir(), 'shall-w826-compat-'));
    process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';
    const ctxB = { ...makeRuntime({ dir: dirB, provider: fakeProvider() }), dir: dirB };
    try {
      const res = await request(ctxB.runtime.app, 'GET', VIEW_PATH);
      assert.equal(res.status, 200, res.raw);
      const view = res.body.view;
      assert.equal(view.mode.providerConfigured, true);
      assert.equal(view.mode.lifecycleEvidencePolicy, 'compat');
      assert.equal(view.mode.lifecycleEvidenceCompat, true);
      assert.equal(view.mode.lifecycleEvidenceRequired, false);
      assert.equal(view.mode.w781GovernedAlways, true, 'w781 gate stays as reported; compat is a separate flag');
      assert.equal(view.deliveryEvidence.requiredForGovernedDelivery, false);
      assert.equal(view.deliveryEvidence.state, 'not_required');
      assert.ok(alertCodes(view).includes('governed_compat_mode'));
      assert.equal(alertCodes(view).includes('delivery_evidence_required'), false);
      assert.equal(blockerCodes(view).includes('delivery_evidence_required'), false);
    } finally {
      delete process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE;
      await closeRuntime(ctxB);
    }

    // --- C. lastRun references lifecycle runs that do NOT exist: the
    //        evidenceGate verdicts stay unavailable (never assumed pass) ----
    const dirC = mkdtempSync(join(tmpdir(), 'shall-w826-absent-'));
    const ctxC = { ...makeRuntime({ dir: dirC, provider: fakeProvider() }), dir: dirC };
    try {
      const queueState = createIntegrationQueueState();
      const queueDigest = integrationQueueDigest(queueState);
      const lastRun = {
        schema: 'shall.v7Lifecycle.mergeTrain.run.v1',
        version: 1,
        at: iso(NOW - 60_000),
        train: {
          status: 'completed', stopReason: null, rounds: 1, ciRuns: 1,
          mergedCandidates: ['cand_w826_missing'], isolatedCandidates: [],
          lastAttemptedTrainId: 'train_w826_absent',
        },
        candidates: [{ candidateId: 'cand_w826_missing', disposition: 'merged', runId: 'lr_w826_does_not_exist' }],
        mergedCandidates: ['cand_w826_missing'],
        isolatedCandidates: [],
        queueDigestBefore: queueDigest,
        queueDigestAfter: queueDigest,
        delivered: [],
        deliveryPending: [],
        idempotent: false,
      };
      setSetting(ctxC.runtime.db, V7_INTEGRATION_SETTINGS_KEY, {
        schema: V7_INTEGRATION_STATE_SCHEMA,
        version: V7_INTEGRATION_STATE_VERSION,
        queue: queueState,
        bindings: {},
        targetChecks: {},
        mergeTrain: lastRun,
        // NOTE: no mergeTrainDeliveryPendingSeals field at all → unavailable.
        updatedAt: iso(NOW - 60_000),
      });
      const res = await request(ctxC.runtime.app, 'GET', VIEW_PATH);
      assert.equal(res.status, 200, res.raw);
      const view = res.body.view;
      assert.equal(view.lastRun.evidenceGate.state, 'unavailable');
      assert.equal(view.lastRun.evidenceGate.total, 0);
      assert.deepEqual(view.lastRun.evidenceGate.verdicts, { pass: 0, fail: 0, not_evaluated: 0, unknown: 0 });
      assert.deepEqual(view.lastRun.evidenceGate.reasonCodes, ['evidence_gate_verdicts_unavailable']);
      assert.ok(alertCodes(view).includes('evidence_gate_verdicts_unavailable'));
      assert.ok(alertCodes(view).includes('evidence_gate_verdicts_failed') === false);
      assert.equal(view.pendingSeals.exposed, false);
      assert.equal(view.pendingSeals.state, 'unavailable');
      assert.equal(view.pendingSeals.count, null);
    } finally {
      await closeRuntime(ctxC);
    }
  });
});
