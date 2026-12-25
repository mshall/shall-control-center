// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V6.5 inline queue + Goals REAL-MODEL E2E — auth runtime → Goal round →
// real DurablePromptScheduler → DEFAULT runPromptRun → local Ollama qwen2.5:0.5b.
//
// Default run: skipped. It is a LIVE test that loads the pre-installed tiny
// model into the local Ollama runtime and unloads only that residency in
// cleanup, so it needs an explicit opt-in:
//
//   SHALL_V65_REAL_MODEL_QUEUE_E2E=1 \
//   SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE=reports/evidence/v65-real-model-queue-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v65-real-model-queue-e2e.test.js
//
// What it proves on this Mac, with NO injected worker and NO model/provider
// substitution:
//   1. READ-ONLY discovery on the real local Ollama HTTP API: /api/tags lists
//      the pre-installed qwen2.5:0.5b and /api/ps does NOT show it resident.
//      Host guard mirrors v64-model-release-live: critical thermal/memory ->
//      blocked evidence, NO model action. A pre-existing residency is never
//      unloaded. Nothing is pulled, installed, removed or deleted.
//   2. A temp DB + temp dataDir createApp with the REAL auth gate, the gated
//      loopback IdP seam (SHALL_AUTH_TEST_IDP/SHALL_AUTH_TEST_DATA +
//      createApp({authTestIdp})) and a temp bootstrap owner (owner identity
//      linked to the IdP subject, then a real OAuth start → loopback authorize
//      → callback → first-party session cookie). An unauthenticated API call
//      is refused.
//   3. The signed-in owner POSTs /api/v1/models/sync-local (real Ollama
//      /api/tags via the runtime client), creates a workspace project, creates
//      a Goal with one weighted acceptance criterion, activates it, and
//      creates a "ask" prompt bound explicitly to that model and the Goal.
//   4. The REAL DurablePromptScheduler is started (no scheduler.worker
//      override — the default real runPromptRun is the worker). It claims the
//      prompt once: attempts=1, the real Goal-aware wrapper records one
//      dispatch_claimed round (roundsUsed 0→1/25), and the default
//      conversational path dispatches "qwen2.5:0.5b via Ollama chat
//      (read-only)". No execute/autonomous coding agent, no tools, no work
//      item, no shell.
//   5. The prompt_runs row finishes status='completed' with non-empty
//      output_text that equals the "Answered ... <N> chars" step length.
//      Steps, goal history, goal roundsUsed and progress are recorded.
//   6. Goal progress is evidence-verified (not automatic): after completion
//      percent is still 0. The test then appends real evidence (kind 'output',
//      digest of output_text) and records an explicit owner 'verified' verdict
//      through the real HTTP routes, reaching 100%. This attestation is a
//      test verification, called out as such in the evidence.
//   7. finally ALWAYS stops the scheduler, closes the DB, unloads ONLY
//      qwen2.5:0.5b via the existing Ollama runtime client when it was not
//      resident at preflight, confirms /api/ps no longer lists it and
//      /api/tags is still the same installed set, closes the loopback IdP,
//      removes the temp dir and restores the process environment.
//
// Safety / scope:
//   - Every direct fetch target is the literal loopback URL
//     http://127.0.0.1:11434 (/api/... only). The app is driven in-process
//     with app.request; the gated IdP listens on 127.0.0.1 only.
//   - No pull/download/install/delete; only warm-residency unload of the one
//     test model. No other resident model is touched.
//   - The prompt is conversational ("ask"): the default worker calls the
//     read-only chat path and NEVER creates a work item or invokes coding
//     tools. No execution directory, git repo or shell command is involved.
//   - All SHALL_* env vars are cleared for the duration and restored after.
//   - Evidence is written only when the test is opted in (or reaches finally
//     after opting in); the default skipped run writes nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createOllamaRuntimeClient } from '../../../packages/shall-inference/src/index.js';
import { probeHostResourceFacts } from '../src/hostResourceFacts.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const RUN = process.env.SHALL_V65_REAL_MODEL_QUEUE_E2E === '1';
const SKIP = RUN ? false : 'opt-in real-model queue/Goals E2E: set SHALL_V65_REAL_MODEL_QUEUE_E2E=1';
const EVIDENCE_RAW = process.env.SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const MODEL_ID = 'qwen2.5:0.5b';
const LOOPBACK = 'http://127.0.0.1:11434';
const APP_ORIGIN = 'http://127.0.0.1:43127';
const REDIRECT_URI = `${APP_ORIGIN}/api/v1/auth/google/callback`;
const ISSUER = 'https://accounts.google.com';
const CLIENT_ID = '1234567890-w193.apps.googleusercontent.com';
const CLIENT_SECRET = 'w193-test-only-client-secret';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w193-real-model-owner', email: 'w193-owner@example.invalid', email_verified: true,
  name: 'V65 Real Model Queue E2E Owner',
});
const PROMPT_TEXT = 'Reply with the single word: pong';
const GOAL_CRITERION = Object.freeze({ id: 'c1', text: 'The local model produces a non-empty reply to the tiny prompt', weight: 1 });

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function waitFor(predicate, { timeout = 20_000, interval = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

/** Direct loopback Ollama HTTP. Only literal /api/ paths on 127.0.0.1:11434. */
async function fetchLoopbackJson(path, init = {}) {
  if (typeof path !== 'string' || !path.startsWith('/api/')) throw new Error(`loopback helper only allows /api/ paths, got ${path}`);
  const response = await fetch(`${LOOPBACK}${path}`, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = typeof text === 'string' ? text.slice(0, 500) : null; }
  return { status: response.status, body };
}

function psModel(m) {
  const name = typeof m?.name === 'string' ? m.name : (typeof m?.model === 'string' ? m.model : null);
  if (!name) return null;
  return {
    name,
    sizeBytes: Number.isFinite(m?.size) ? m.size : null,
    sizeVram: Number.isFinite(m?.size_vram) ? m.size_vram : null,
    expiresAt: typeof m?.expires_at === 'string' ? m.expires_at : null,
    contextWindow: Number.isFinite(m?.context_length) ? m.context_length
      : (Number.isFinite(m?.context_window) ? m.context_window : null),
  };
}

async function readPs() {
  const res = await fetchLoopbackJson('/api/ps');
  if (res.status !== 200 || !Array.isArray(res.body?.models)) throw new Error(`GET /api/ps returned HTTP ${res.status}`);
  const models = res.body.models.map(psModel).filter(Boolean);
  return { models, names: models.map((m) => m.name).sort() };
}

async function readTags() {
  const res = await fetchLoopbackJson('/api/tags');
  if (res.status !== 200 || !Array.isArray(res.body?.models)) throw new Error(`GET /api/tags returned HTTP ${res.status}`);
  const models = res.body.models.map((m) => ({
    name: typeof m?.name === 'string' ? m.name : (typeof m?.model === 'string' ? m.model : null),
    sizeBytes: Number.isFinite(m?.size) ? m.size : null,
    modifiedAt: typeof m?.modified_at === 'string' ? m.modified_at : null,
  })).filter((m) => m.name);
  return { models, names: models.map((m) => m.name).sort() };
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function setCookieInfo(response, name) {
  let lines = [];
  try { lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []; } catch { lines = []; }
  for (const line of lines) {
    const [pair, ...rest] = String(line || '').split(';');
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    if (pair.slice(0, eq).trim() !== name) continue;
    const attributes = rest.map((part) => part.trim()).filter(Boolean);
    return {
      value: pair.slice(eq + 1).trim(),
      attributes,
      httpOnly: attributes.some((part) => /^HttpOnly$/i.test(part)),
      sameSiteStrict: attributes.some((part) => /^SameSite=Strict$/i.test(part)),
      pathRoot: attributes.some((part) => /^Path=\/$/i.test(part)),
    };
  }
  return null;
}

function compactScheduler(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  return {
    started: snapshot.started === true,
    stopping: snapshot.stopping === true,
    active: snapshot.active,
    concurrency: snapshot.concurrency,
    effectiveConcurrency: snapshot.effectiveConcurrency ?? null,
    perProjectConcurrency: snapshot.perProjectConcurrency,
    pollMs: snapshot.pollMs,
  };
}

function compactGoal(goal) {
  if (!goal || typeof goal !== 'object') return null;
  return {
    id: goal.id, state: goal.state, stateLabel: goal.stateLabel, title: goal.title, priority: goal.priority,
    isDone: goal.isDone === true, dispatchFrozen: goal.dispatchFrozen === true,
    roundGuard: goal.roundGuard ?? null,
    progress: goal.progress ?? null,
    criteria: Array.isArray(goal.acceptanceCriteria)
      ? goal.acceptanceCriteria.map((c) => ({ id: c.id, text: c.text, weight: c.weight, status: c.status }))
      : null,
    dispatch: goal.dispatch ?? null,
    revision: goal.revision
      ? { number: goal.revision.number ?? null, hashPrefix: typeof goal.revision.contentHash === 'string' ? goal.revision.contentHash.slice(0, 12) : null }
      : null,
  };
}

function compactPrompt(prompt) {
  if (!prompt || typeof prompt !== 'object') return null;
  return {
    id: prompt.id, status: prompt.status, mode: prompt.mode, permissionMode: prompt.permissionMode,
    requestedModelId: prompt.requestedModelId ?? prompt.requested_model_id ?? null,
    queuePosition: prompt.queuePosition ?? null,
    goals: Array.isArray(prompt.goals)
      ? prompt.goals.map((g) => ({ id: g.id, title: g.title, state: g.state, attachmentId: g.attachmentId, roundGuard: g.roundGuard, progress: g.progress }))
      : null,
    goalId: prompt.goalId ?? null,
  };
}

function compactSteps(steps) {
  return (Array.isArray(steps) ? steps : []).map((step) => ({
    ts: step.ts ?? null, label: step.label ?? null, detail: String(step.detail ?? '').slice(0, 400),
  }));
}

test('V6.5 real-model queue/Goals E2E — auth runtime → Goal round → real scheduler → default runPromptRun → local Ollama qwen2.5:0.5b', {
  skip: SKIP,
  timeout: 360_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW
    ? resolve(process.cwd(), EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v65-real-model-queue-e2e-2026-12-22.json');

  // Isolate the process environment: clear inherited SHALL_* and remember every
  // value we remove so finally restores the ambient shell exactly.
  const savedEnvironment = new Map(
    [...Object.keys(process.env).filter((key) => key.startsWith('SHALL_')), 'NODE_ENV']
      .map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    kind: 'v65-real-model-queue-e2e',
    title: 'V6.5 inline queue + Goals REAL-MODEL E2E — authenticated temp runtime + real scheduler + default runPromptRun → local Ollama qwen2.5:0.5b',
    status: null,
    ok: false,
    branch: 'swarm/v65-real-model-queue',
    baseCommit: 'edd7686',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v65-real-model-queue' },
    startedAt,
    finishedAt: null,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    evidenceClass: 'LIVE_LOCAL_OLLAMA (loopback only) + REAL DEFAULT runPromptRun WORKER + REAL DurablePromptScheduler + REAL AUTH GATE + GATED LOOPBACK IdP SESSION + TEMP_SQLITE + TEMP_DATA_DIR',
    configuration: {
      optInEnv: 'SHALL_V65_REAL_MODEL_QUEUE_E2E=1',
      evidenceEnv: 'SHALL_V65_REAL_MODEL_QUEUE_E2E_EVIDENCE (path override; default reports/evidence/v65-real-model-queue-e2e-2026-12-22.json)',
      model: MODEL_ID,
      ollamaEndpoint: LOOPBACK,
      appOrigin: APP_ORIGIN,
      idp: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1 only for startLoopbackTestIdentityProvider; SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({authTestIdp}))',
      scheduler: {
        worker: 'NOT overridden — default real runPromptRun',
        options: { pollMs: 100, leaseMs: 120_000, heartbeatMs: 500, monitorMs: 25 },
        configuredConcurrency: 'app defaults (SHALL_PROMPT_CONCURRENCY unset)',
      },
      injection: 'none for the worker, scheduler, Ollama chat call, model or provider; only the public createApp({authTestIdp}) seam is used for the gated loopback IdP',
      storage: 'temp SQLite file under mkdtemp + temp dataDir; owner dataDir untouched',
      promptMode: 'ask (conversational read-only path; never execute/autonomous)',
      promptText: PROMPT_TEXT,
      goalCriterion: GOAL_CRITERION,
      env: {
        SHALL_AUTH_TEST_IDP: '1',
        SHALL_AUTH_TEST_DATA: '1',
        SHALL_GOOGLE_CLIENT_ID: 'gated test client id',
        SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
        SHALL_AUTH_COOKIE_SECURE: null,
        NODE_ENV: null,
        SHALL_RELEASE: null,
        SHALL_CHANNEL: null,
        SHALL_API_TOKEN: null,
        SHALL_OLLAMA_URL: null,
        SHALL_RESOURCE_PROFILE_AWARE: null,
        SHALL_MODEL_RELEASE_ENABLED: null,
      },
    },
    preflight: null,
    auth: null,
    modelSync: null,
    project: null,
    goalBefore: null,
    goalActivate: null,
    promptBefore: null,
    scheduler: null,
    run: null,
    promptAfter: null,
    goalAfterRun: null,
    goalHistory: null,
    goalProgressAfterVerify: null,
    goalEvidence: null,
    goalVerify: null,
    promptScopeEvents: null,
    ollamaAfterRun: null,
    cleanup: null,
    defectsFound: [],
    limits: [
      'Single live run on this Mac against the local Ollama HTTP API (127.0.0.1:11434 only). No external network, no pull/download/install/delete.',
      'Only the pre-installed tiny model qwen2.5:0.5b is touched: it is loaded implicitly by the default chat call and its warm residency is unloaded in cleanup via the existing createOllamaRuntimeClient().unloadModel (POST /api/generate keep_alive:0). No removeModel call is made.',
      'The prompt is conversational mode "ask", so the default runPromptRun uses its read-only Ollama chat path. No execute/autonomous coding agent, tool call, work item, execution directory, git or shell is involved.',
      'The Goal acceptance criterion is verified by an EXPLICIT test-attested owner verdict through the real /evidence and /verify HTTP routes (kind "output", digest of output_text). Goal progress is evidence-verified and does NOT advance automatically from prompt completion: it stayed 0% after the model run and reached 100% only after that explicit verification.',
      'The gated loopback test IdP is a test seam (SHALL_AUTH_TEST_IDP/SHALL_AUTH_TEST_DATA/createApp({authTestIdp})); it is not Google and no real credential or Keychain was touched. Identity↔owner linking uses the existing AccountMigrationService test-verified identity hook.',
      'The app is driven in-process through Hono app.request (no listening HTTP port); the gated IdP is the only loopback listener. No browser/UI is exercised.',
      'One host sample at preflight (power/battery/thermal/kernel memory pressure/load/swap) is point-in-time and not pinned. The host guard refuses critical memory pressure or thermal state; warning/normal states proceed and are recorded.',
      'Output is asserted non-empty and its length equals the default worker "Answered ... N chars" step; whether it contains the requested token is recorded as an observation, not a hard assertion (a tiny 0.5b model is not a deterministic fixture).',
    ],
  };

  let runtime = null;
  let idp = null;
  let tempBase = null;
  let runtimeClient = null;
  let preflightTargetRunning = false;
  let preflightOtherRunning = [];
  let tagsBeforeNames = [];
  let blockedStage = null;
  let blockedReason = null;
  let failure = null;
  let passed = false;
  let sessionCookie = null;

  const writeEvidence = () => {
    evidence.finishedAt = evidence.finishedAt || new Date().toISOString();
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  try {
    // -----------------------------------------------------------------------
    // Phase 0 — read-only Ollama discovery + host guards.
    // -----------------------------------------------------------------------
    const hostProbe = probeHostResourceFacts();
    let psBefore = null;
    let tagsBefore = null;
    let discoveryError = null;
    try { psBefore = await readPs(); tagsBefore = await readTags(); } catch (error) { discoveryError = error; }

    evidence.preflight = {
      ollamaEndpoint: LOOPBACK,
      ps: psBefore ? psBefore.models : null,
      psModelNames: psBefore ? psBefore.names : null,
      tagsModelNames: tagsBefore ? tagsBefore.names : null,
      targetInstalled: Boolean(tagsBefore && tagsBefore.names.includes(MODEL_ID)),
      targetRunning: Boolean(psBefore && psBefore.names.includes(MODEL_ID)),
      otherRunningModels: psBefore ? psBefore.names.filter((name) => name !== MODEL_ID) : null,
      hostFacts: {
        platform: hostProbe.platform ?? null,
        sampledAt: hostProbe.sampledAt ?? null,
        power: hostProbe.power ?? null,
        battery: hostProbe.battery ?? null,
        thermal: hostProbe.thermal ?? null,
        loadAverage1m: hostProbe.loadAverage1m ?? null,
        memoryPressure: hostProbe.memoryPressure ?? null,
        swapUsedBytes: hostProbe.swapUsedBytes ?? null,
        swapTotalBytes: hostProbe.swapTotalBytes ?? null,
        diskFreeBytes: hostProbe.diskFreeBytes ?? null,
        limitations: Array.isArray(hostProbe.limitations) ? hostProbe.limitations : [],
      },
    };

    if (discoveryError) {
      blockedStage = 'preflight-discovery';
      blockedReason = `read-only Ollama discovery on ${LOOPBACK} failed: ${discoveryError.message}`;
    } else if (!tagsBefore.names.includes(MODEL_ID)) {
      blockedStage = 'preflight-model';
      blockedReason = `pre-installed test model ${MODEL_ID} is missing from /api/tags (the test never pulls a model); installed: ${tagsBefore.names.join(', ')}`;
    } else if (psBefore.names.includes(MODEL_ID)) {
      preflightTargetRunning = true;
      blockedStage = 'preflight';
      blockedReason = `${MODEL_ID} was already running in /api/ps before the test; refusing to touch a pre-existing residency. No model action was taken.`;
    } else if (hostProbe.memoryPressure?.level === 'critical') {
      blockedStage = 'preflight';
      blockedReason = `macOS memory pressure was critical before load; refusing to load ${MODEL_ID}. No model action was taken.`;
    } else if (hostProbe.thermal === 'critical') {
      blockedStage = 'preflight';
      blockedReason = `macOS thermal state was critical before load; refusing to load ${MODEL_ID}. No model action was taken.`;
    }
    preflightOtherRunning = evidence.preflight.otherRunningModels ?? [];
    tagsBeforeNames = tagsBefore ? [...tagsBefore.names] : [];

    if (!blockedReason) {
      // ---------------------------------------------------------------------
      // Phase 1 — auth env + loopback IdP + temp authenticated runtime.
      // ---------------------------------------------------------------------
      process.env.SHALL_OWNER_EMAIL = 'v65-real-model-queue-e2e@shall.test';
      process.env.SHALL_OWNER_NAME = 'V65 Real Model Queue E2E Owner';
      process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
      process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
      process.env.SHALL_GOOGLE_REDIRECT_URI = REDIRECT_URI;
      process.env.SHALL_AUTH_TEST_IDP = '1';
      process.env.SHALL_AUTH_TEST_DATA = '1';
      delete process.env.SHALL_AUTH_COOKIE_SECURE;
      delete process.env.NODE_ENV;
      delete process.env.SHALL_RELEASE;
      delete process.env.SHALL_CHANNEL;
      delete process.env.SHALL_API_TOKEN;

      const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
      process.env.SHALL_TEST_ONLY_IDP = '1';
      try {
        idp = await startLoopbackTestIdentityProvider({
          clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT_URI,
          users: [OWNER_USER], issuer: ISSUER,
        });
      } finally {
        if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
        else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
      }
      t.after(() => { try { idp?.close(); } catch { /* already closed */ } });
      const idpOrigin = new URL(idp.authorizationEndpoint).origin;
      assert.match(idpOrigin, /^http:\/\/127\.0\.0\.1:\d+$/, 'the gated IdP must listen on loopback only');

      tempBase = mkdtempSync(join(tmpdir(), 'shall-v65-real-model-queue-e2e-'));
      const dataDir = join(tempBase, 'data');
      mkdirSync(dataDir, { recursive: true });
      const dbPath = join(dataDir, 'shall-control-center.db');

      // No scheduler.worker, no codingModelCall, no ollamaRuntime: only the
      // gated loopback IdP is injected via its public createApp seam. The
      // scheduler options tune poll/lease timing only.
      const schedulerOptions = { pollMs: 100, leaseMs: 120_000, heartbeatMs: 500, monitorMs: 25 };
      assert.equal('worker' in schedulerOptions, false, 'this E2E must not override the scheduler worker');

      runtime = createApp({
        dbPath,
        dataDir,
        autoStartScheduler: false,
        authTestIdp: idp,
        scheduler: schedulerOptions,
      });
      const { app, db, bootstrap } = runtime;

      // Dashboard wiring: auth gate active, scheduler not started yet.
      const schedulerBefore = compactScheduler(runtime.scheduler.snapshot());
      assert.equal(schedulerBefore.started, false);
      assert.equal(schedulerBefore.active, 0);

      // ---------------------------------------------------------------------
      // Phase 2 — link the IdP subject to the temp bootstrap owner and sign in
      // through the real OAuth start → loopback authorize → callback → cookie.
      // ---------------------------------------------------------------------
      const migration = new AccountMigrationService(db, {
        verifyIdentity: async (_confirmation, claim) => ({
          verified: true, issuer: claim.issuer, subject: claim.subject,
          verifiedAt: new Date().toISOString(), method: 'v65-real-model-queue-e2e-test-verified-identity',
        }),
      });
      const proof = migration.issueOwnerProof({ ownerUserId: bootstrap.owner.id, ttlMs: 60_000 });
      const claim = migration.prepareLink({
        ownerUserId: bootstrap.owner.id, issuer: ISSUER, subject: OWNER_USER.sub,
        idempotencyKey: 'v65-real-model-queue-e2e-owner-link',
      });
      const linked = await migration.completeLink({
        claimId: claim.id, proofToken: proof.token,
        confirmation: { type: 'v65-real-model-queue-e2e-test-verified-identity' },
      });
      assert.ok(linked?.account?.id, 'the loopback IdP subject must be linked to the temp bootstrap owner account');

      const startRes = await app.request(`${APP_ORIGIN}/api/v1/auth/google/start`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
      });
      assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
      const started = await startRes.json();
      const authorizeUrl = new URL(started.authorizationUrl);
      assert.equal(authorizeUrl.origin, idpOrigin, 'authorizationUrl must point at the loopback test IdP');
      const binding = setCookieInfo(startRes, 'shall_auth_binding');
      assert.ok(binding && binding.value.length > 0, 'auth start must set the binding cookie');

      const authorizeRes = await fetch(authorizeUrl, { redirect: 'manual' });
      assert.equal(authorizeRes.status, 302, `loopback IdP authorize must redirect (got HTTP ${authorizeRes.status})`);
      const callbackUrl = new URL(authorizeRes.headers.get('location'));
      assert.equal(`${callbackUrl.origin}${callbackUrl.pathname}`, REDIRECT_URI, 'IdP must redirect back to the configured loopback callback');
      const callbackRes = await app.request(`${APP_ORIGIN}${callbackUrl.pathname}${callbackUrl.search}`, {
        headers: { cookie: `shall_auth_binding=${binding.value}` },
      });
      assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
      assert.equal(callbackRes.headers.get('location'), '/v3');
      const session = setCookieInfo(callbackRes, 'shall_web_session');
      assert.ok(session && session.value.length >= 32, 'auth callback must set a first-party session cookie');
      assert.equal(session.httpOnly, true, 'session cookie must be HttpOnly');
      assert.equal(session.sameSiteStrict, true, 'session cookie must be SameSite=Strict');
      assert.equal(session.pathRoot, true, 'session cookie must be Path=/');
      sessionCookie = `shall_web_session=${session.value}`;

      const api = async (path, { method = 'GET', body } = {}) => {
        const headers = { cookie: sessionCookie };
        if (body !== undefined) headers['content-type'] = 'application/json';
        const res = await app.request(`${APP_ORIGIN}${path}`, {
          method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        let parsed;
        try { parsed = JSON.parse(text); } catch { parsed = typeof text === 'string' ? text.slice(0, 500) : null; }
        return { status: res.status, body: parsed };
      };

      // Without the session the gate must refuse (auth is really configured).
      const unauth = await app.request(`${APP_ORIGIN}/api/v1/goals`);
      let unauthBody = null;
      try { unauthBody = await unauth.json(); } catch { unauthBody = null; }
      assert.equal(unauth.status, 401, 'auth-gated API must refuse a request without the session cookie');
      assert.equal(unauthBody?.code, 'auth/not-signed-in');

      const authStatus = await api('/api/v1/auth/status');
      assert.equal(authStatus.status, 200);
      assert.deepEqual(authStatus.body, { configured: true, testMode: true, signedIn: true });
      const me = await api('/api/v1/auth/me');
      assert.equal(me.status, 200);
      assert.equal(me.body.signedIn, true);
      assert.equal(me.body.principal.userId, bootstrap.owner.id);
      assert.equal(me.body.principal.isOwner, true);
      assert.equal(me.body.identity.subject, OWNER_USER.sub);
      assert.equal(me.body.identity.issuer, ISSUER);
      assert.equal(JSON.stringify(me.body).includes(session.value), false, 'the session token must never appear in the auth/me response');
      const idpLog = idp.requestLog();
      const idpLogSummary = {};
      for (const entry of idpLog) {
        const key = `${entry.method} ${entry.path} ${entry.outcome}`;
        idpLogSummary[key] = (idpLogSummary[key] ?? 0) + 1;
      }
      evidence.auth = {
        authConfigured: true,
        bootstrapOwner: { email: bootstrap.owner.email, displayName: bootstrap.owner.display_name, isBootstrap: bootstrap.created === true, linkedAccountId: linked.account.id, linkedIdempotent: linked.idempotent === true },
        signIn: {
          startStatus: startRes.status, authorizeStatus: authorizeRes.status, callbackStatus: callbackRes.status,
          callbackLocation: callbackRes.headers.get('location'), bindingCookiePresent: true,
          sessionCookie: { present: true, httpOnly: session.httpOnly, sameSiteStrict: session.sameSiteStrict, pathRoot: session.pathRoot, valueLengthAtLeast32: session.value.length >= 32 },
        },
        authStatus: authStatus.body,
        me: {
          signedIn: me.body.signedIn === true,
          principalUserId: me.body.principal.userId,
          principalIsOwner: me.body.principal.isOwner === true,
          roles: me.body.principal.roles ?? null,
          identityProvider: me.body.identity.provider ?? null,
          identitySubject: me.body.identity.subject ?? null,
          identityIssuer: me.body.identity.issuer ?? null,
          sessionTokenAbsentFromResponse: !JSON.stringify(me.body).includes(session.value),
        },
        unauthenticatedApi: { path: '/api/v1/goals', method: 'GET', status: unauth.status, code: unauthBody?.code ?? null },
        loopbackIdp: { origin: idpOrigin, testOnly: idp.testOnly === true, requestCount: idpLog.length, requestLog: idpLogSummary },
        sessionCookieValueNotRecorded: true,
      };

      // ---------------------------------------------------------------------
      // Phase 3 — model catalog sync (real Ollama /api/tags) + project + Goal.
      // ---------------------------------------------------------------------
      const sync = await api('/api/v1/models/sync-local', { method: 'POST', body: {} });
      assert.equal(sync.status, 200, JSON.stringify(sync.body));
      assert.equal(sync.body.synced, tagsBefore.names.length, 'sync-local must see the same installed model set as read-only /api/tags');
      const target = sync.body.models.find((m) => m.identifier === MODEL_ID);
      assert.ok(target && target.id, `qwen2.5:0.5b must be synced into the local models catalog; got ${JSON.stringify(sync.body.models)}`);
      assert.equal(['active', 'qualified'].includes(target.lifecycle), true, 'the synced qwen2.5:0.5b row must be active/qualified');
      evidence.modelSync = {
        httpStatus: sync.status, synced: sync.body.synced, inserted: sync.body.inserted, updated: sync.body.updated,
        allModels: sync.body.models, target,
        note: 'POST /api/v1/models/sync-local → app ollamaRuntime.listInstalledModels() → real /api/tags; no install/pull route called',
      };

      const workspaces = await api('/api/v1/workspaces');
      assert.equal(workspaces.status, 200);
      assert.ok(Array.isArray(workspaces.body.workspaces) && workspaces.body.workspaces.length >= 1, 'the temp bootstrap owner must have a workspace');
      const workspaceId = workspaces.body.workspaces[0].id;
      const projectRes = await api('/api/v1/projects', { method: 'POST', body: { name: 'V6.5 Real Model Queue E2E', workspaceId } });
      assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
      const projectId = projectRes.body.project.id;
      evidence.project = { id: projectId, name: projectRes.body.project.name, workspaceId, httpStatus: projectRes.status };

      const goalCreate = await api('/api/v1/goals', {
        method: 'POST',
        body: {
          projectId, title: 'V6.5 real-model queue goal', objective: 'Prove one local model turn through the real queue scheduler and bound Goal dispatch',
          acceptanceCriteria: [{ ...GOAL_CRITERION }], priority: 'normal',
        },
      });
      assert.equal(goalCreate.status, 201, JSON.stringify(goalCreate.body));
      const goal = goalCreate.body.goal;
      assert.equal(goal.state, 'draft');
      assert.equal(goal.roundGuard.roundsUsed, 0, 'a fresh Goal has used no dispatch rounds');
      assert.equal(goal.roundGuard.maxRounds, 25);
      assert.equal(goal.progress.percent, 0);
      evidence.goalBefore = { httpStatus: goalCreate.status, goal: compactGoal(goal) };

      const goalId = goal.id;
      const activate = await api(`/api/v1/goals/${goalId}/activate`, { method: 'POST', body: {} });
      assert.equal(activate.status, 200, JSON.stringify(activate.body));
      assert.equal(activate.body.goal.state, 'active');
      assert.equal(activate.body.goal.dispatch?.allowed, true, 'an activated Goal with one criterion must allow dispatch');
      evidence.goalActivate = {
        httpStatus: activate.status, state: activate.body.goal.state,
        releasedPromptCount: activate.body.releasedPromptCount ?? 0,
        dispatch: activate.body.goal.dispatch ?? null, goal: compactGoal(activate.body.goal),
      };

      // ---------------------------------------------------------------------
      // Phase 4 — enqueue the tiny conversational prompt bound to the Goal.
      // ---------------------------------------------------------------------
      const promptCreate = await api('/api/v1/prompts', {
        method: 'POST',
        body: {
          projectId, promptText: PROMPT_TEXT, title: 'V6.5 real-model queue tiny prompt',
          mode: 'ask', modelId: target.id, goalId,
        },
      });
      assert.equal(promptCreate.status, 201, JSON.stringify(promptCreate.body));
      const promptId = promptCreate.body.id;
      assert.equal(promptCreate.body.status, 'queued');
      assert.equal(promptCreate.body.queuePosition, 1);
      assert.equal(promptCreate.body.mode, 'ask');
      assert.equal(promptCreate.body.requestedModelId, target.id);
      assert.equal(promptCreate.body.goalId, goalId);
      assert.equal(promptCreate.body.goals.length, 1);
      assert.equal(promptCreate.body.goals[0].id, goalId);
      assert.equal(promptCreate.body.goals[0].state, 'active');

      const beforeDetail = await api(`/api/v1/prompts/${promptId}?projectId=${projectId}`);
      assert.equal(beforeDetail.status, 200);
      assert.equal(beforeDetail.body.status, 'queued');
      assert.equal(beforeDetail.body.output_text, null, 'no output may exist before the model runs');
      assert.equal(beforeDetail.body.attempts ?? 0, 0, 'no claim may exist before the scheduler starts');
      assert.equal(beforeDetail.body.model ?? null, null);
      const capacityBefore = JSON.parse(beforeDetail.body.capacity_json ?? 'null');
      assert.equal(capacityBefore?.identifier, MODEL_ID, 'the prompt must be bound explicitly to qwen2.5:0.5b at enqueue');
      assert.equal(capacityBefore?.explicit, true);
      evidence.promptBefore = {
        ...compactPrompt(promptCreate.body),
        capacity: capacityBefore,
        detail: {
          status: beforeDetail.body.status, attempts: beforeDetail.body.attempts ?? 0,
          outputText: beforeDetail.body.output_text, model: beforeDetail.body.model ?? null,
          steps: compactSteps(beforeDetail.body.steps),
          blockedReasons: beforeDetail.body.blockedReasons ?? [],
        },
      };
      evidence.scheduler = { beforeStart: schedulerBefore };

      // ---------------------------------------------------------------------
      // Phase 5 — start the REAL scheduler and wait for the real model turn.
      // ---------------------------------------------------------------------
      const startedMs = Date.now();
      runtime.scheduler.start();
      evidence.scheduler.afterStart = compactScheduler(runtime.scheduler.snapshot());
      const observedTransitions = [];
      let finalDetail = null;
      for (;;) {
        const detail = await api(`/api/v1/prompts/${promptId}?projectId=${projectId}`);
        if (detail.status !== 200) throw new Error(`prompt poll failed with HTTP ${detail.status}: ${JSON.stringify(detail.body).slice(0, 400)}`);
        const marker = {
          at: new Date().toISOString(), status: detail.body.status, attempts: detail.body.attempts ?? 0,
          schedulerActive: runtime.scheduler.active.size,
        };
        const previous = observedTransitions[observedTransitions.length - 1];
        if (!previous || previous.status !== marker.status || previous.attempts !== marker.attempts) observedTransitions.push(marker);
        if (['completed', 'failed', 'blocked', 'waiting', 'cancelled'].includes(detail.body.status)) { finalDetail = detail; break; }
        if (Date.now() - startedMs > 210_000) throw new Error(`timed out after 210s waiting for prompt ${promptId}; last status=${detail.body.status}`);
        await sleep(50);
      }
      const waitMs = Date.now() - startedMs;
      await waitFor(() => runtime.scheduler.active.size === 0, { timeout: 10_000, interval: 25, label: 'scheduler active set to drain' });
      const idle = await runtime.scheduler.whenIdle({ timeoutMs: 10_000 });
      assert.equal(idle, true, 'the scheduler must be idle after the completed prompt');
      const schedulerAfter = compactScheduler(runtime.scheduler.snapshot());
      assert.equal(schedulerAfter.started, true);
      assert.equal(schedulerAfter.active, 0);

      // Let any erroneous re-kick surface before the single-claim assertions.
      await sleep(400);
      const afterDetail = await api(`/api/v1/prompts/${promptId}?projectId=${projectId}`);
      const row = runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
      const steps = JSON.parse(row.steps_json ?? '[]');

      assert.equal(finalDetail.body.status, 'completed', `expected a completed run, got ${finalDetail.body.status} (error: ${String(finalDetail.body.error ?? '').slice(0, 300)})`);
      assert.equal(row.status, 'completed');
      assert.equal(row.error ?? null, null);
      assert.equal(row.model, MODEL_ID, 'the scheduler must record the real local model identifier');
      assert.equal(Number(row.attempts), 1, 'the scheduler must have claimed the prompt exactly once');
      assert.equal(row.lease_owner ?? null, null, 'a terminal prompt must release its lease');
      assert.equal(row.lease_expires_at ?? null, null);
      assert.ok(typeof row.started_at === 'string' && row.started_at.length > 0, 'claim must record started_at');
      assert.ok(typeof row.completed_at === 'string' && row.completed_at.length > 0, 'completion must record completed_at');
      assert.equal(row.work_item_id ?? null, null, 'the conversational path must not create/attach a work item');
      assert.equal(row.mode, 'ask');
      assert.equal(row.requested_model_id, target.id);
      const workItems = runtime.db.prepare('SELECT COUNT(*) AS c FROM work_items WHERE project_id = ?').get(projectId).c;
      assert.equal(workItems, 0, 'no work item may be created by a conversational prompt');

      const output = row.output_text;
      assert.equal(typeof output, 'string');
      const outputTrim = output.trim();
      assert.ok(outputTrim.length > 0, 'the real model must produce non-empty output_text');
      assert.equal(afterDetail.status, 200);
      assert.equal(afterDetail.body.status, 'completed');
      assert.equal(afterDetail.body.output_text, output, 'the API must return the same persisted output_text');
      assert.equal(afterDetail.body.attempts, 1, 'no second claim may occur after completion');
      assert.equal(Number(afterDetail.body.attempts), Number(row.attempts));
      assert.equal(afterDetail.body.output_text, finalDetail.body.output_text);

      // Steps must show the default runPromptRun conversational path, not a fake.
      const labels = steps.map((step) => step.label);
      const dispatchSteps = steps.filter((step) => step.label === 'Dispatch');
      const claimSteps = steps.filter((step) => step.label === 'Goal dispatch claimed');
      const answeredSteps = steps.filter((step) => step.label === 'Answered');
      assert.equal(claimSteps.length, 1, 'exactly one Goal dispatch claim step');
      assert.ok(String(claimSteps[0].detail).includes(goalId), 'claim step names the Goal');
      assert.ok(String(claimSteps[0].detail).includes('round 1/25'), 'claim step records round 1 of 25');
      assert.equal(dispatchSteps.length, 1, 'exactly one model dispatch step');
      assert.ok(String(dispatchSteps[0].detail).includes(MODEL_ID), 'dispatch step must name qwen2.5:0.5b');
      assert.ok(String(dispatchSteps[0].detail).includes('via Ollama chat (read-only)'), 'dispatch step must be the read-only Ollama chat path');
      assert.equal(answeredSteps.length, 1, 'exactly one Answered step');
      assert.equal(labels[labels.length - 1], 'Answered', 'the final step must be the model answer');
      assert.ok(String(answeredSteps[0].detail).includes(`${output.length} chars`), 'Answered chars must equal output_text length');
      assert.ok(String(answeredSteps[0].detail).includes('no work item created'));
      assert.equal(steps.some((step) => /^Tool /.test(String(step.label))), false, 'no tool step may be recorded');
      assert.equal(steps.some((step) => step.label === 'Agent turn'), false, 'no coding-agent turn may be recorded');
      assert.equal(steps.some((step) => step.label === 'Work item created'), false);
      assert.ok(labels.includes('Prompt received'), 'default runPromptRun step is present');
      assert.ok(labels.includes('Classification'), 'default runPromptRun classification step is present');
      assert.ok(labels.includes('Queued'), 'enqueue step is present');

      const promptsList = await api(`/api/v1/prompts?projectId=${projectId}`);
      assert.equal(promptsList.status, 200);
      assert.equal(promptsList.body.total, 1, 'the run must not fork or duplicate a prompt row');
      assert.deepEqual(promptsList.body.runs.map((r) => r.id), [promptId]);

      evidence.promptAfter = {
        ...compactPrompt(afterDetail.body),
        detail: {
          status: afterDetail.body.status,
          attempts: afterDetail.body.attempts,
          model: afterDetail.body.model ?? null,
          provider: afterDetail.body.provider ?? null,
          error: afterDetail.body.error ?? null,
          outputText: afterDetail.body.output_text,
          outputChars: typeof afterDetail.body.output_text === 'string' ? afterDetail.body.output_text.length : null,
          workItemId: afterDetail.body.work_item_id ?? null,
          modelRecorded: afterDetail.body.model ?? null,
          leaseOwner: afterDetail.body.lease_owner ?? null,
          completedAt: afterDetail.body.completed_at ?? null,
          steps: compactSteps(afterDetail.body.steps),
        },
      };
      evidence.scheduler.afterRun = schedulerAfter;
      evidence.scheduler.idle = idle === true;
      evidence.scheduler.transitionsObservedByPolling = observedTransitions;
      evidence.run = {
        durationMs: waitMs,
        startedAt: new Date(startedMs).toISOString(),
        completedAt: row.completed_at,
        observedStatuses: observedTransitions.map((entry) => entry.status),
        attempts: Number(row.attempts),
        claimedOnce: Number(row.attempts) === 1,
        status: row.status,
        error: row.error ?? null,
        model: row.model,
        provider: row.provider ?? null,
        outputText: output,
        outputChars: output.length,
        outputTrimmedChars: outputTrim.length,
        outputSha256: sha256Hex(output),
        outputContainsRequestedToken: /\bpong\b/i.test(output),
        outputEqualsPrompt: output === PROMPT_TEXT,
        leaseOwnerAfter: row.lease_owner ?? null,
        startedAtColumn: row.started_at,
        completedAtColumn: row.completed_at,
        workItemId: row.work_item_id ?? null,
        mode: row.mode,
        permissionMode: row.permission_mode ?? null,
        requestedModelId: row.requested_model_id,
        capacity: JSON.parse(row.capacity_json ?? 'null'),
        steps: compactSteps(steps),
        stepLabels: labels,
        workItemsInProject: workItems,
        promptRowsInProject: promptsList.body.total,
        noSecondClaimAfterMs: 400,
        stillCompletedAfterWait: afterDetail.body.status === 'completed' && Number(afterDetail.body.attempts) === 1,
      };
      assert.equal(evidence.run.stillCompletedAfterWait, true);
      assert.equal(evidence.run.outputEqualsPrompt, false, 'a real model reply must not just echo the prompt object');

      // ---------------------------------------------------------------------
      // Phase 6 — Goal round consumed + progress (evidence-verified only).
      // ---------------------------------------------------------------------
      const goalAfterRun = await api(`/api/v1/goals/${goalId}`);
      assert.equal(goalAfterRun.status, 200);
      const gAfter = goalAfterRun.body.goal;
      assert.equal(gAfter.state, 'active');
      assert.equal(gAfter.roundGuard.roundsUsed, 1, 'one real scheduler claim must consume exactly one Goal dispatch round');
      assert.equal(gAfter.roundGuard.maxRounds, 25);
      assert.equal(gAfter.roundGuard.remaining, 24);
      assert.equal(gAfter.roundGuard.exhausted, false);
      assert.equal(gAfter.progress.percent, 0, 'Goal progress is evidence-verified; a completed chat prompt does not auto-verify criteria');
      assert.equal(gAfter.progress.criteriaVerified, 0);
      assert.equal(gAfter.progress.criteriaTotal, 1);
      evidence.goalAfterRun = { httpStatus: goalAfterRun.status, goal: compactGoal(gAfter) };

      const hist = await api(`/api/v1/goals/${goalId}/history`);
      assert.equal(hist.status, 200);
      const goalEvents = Array.isArray(hist.body.events) ? hist.body.events : [];
      const claimEvents = goalEvents.filter((event) => event.type === 'dispatch_claimed');
      assert.equal(claimEvents.length, 1, 'the Goal history must contain exactly one dispatch_claimed event');
      assert.equal(claimEvents[0].detail?.round, 1, 'the claimed round is 1');
      assert.equal(claimEvents[0].detail?.maxRounds, 25);
      assert.equal(claimEvents[0].detail?.promptRunId, promptId, 'the claim is bound to the real prompt run');
      assert.equal(claimEvents[0].detail?.kind, 'dispatch');
      const goalEventTypes = goalEvents.map((event) => event.type);
      for (const required of ['created', 'activated', 'attached', 'dispatch_claimed']) {
        assert.ok(goalEventTypes.includes(required), `Goal history must include ${required}: ${goalEventTypes.join(', ')}`);
      }
      assert.ok(goalEventTypes.indexOf('dispatch_claimed') > goalEventTypes.indexOf('activated'));
      evidence.goalHistory = {
        httpStatus: hist.status,
        eventTypes: goalEventTypes,
        dispatchClaimedEvents: claimEvents.map((event) => ({
          type: event.type, actorUserId: event.actorUserId ?? null, createdAt: event.createdAt ?? null,
          detail: event.detail ?? null,
        })),
        eventCount: goalEvents.length,
      };

      // A model reply is not automatically accepted evidence. Verify the
      // criterion explicitly through the real HTTP routes, using the actual
      // persisted output_text as the evidence payload + digest.
      const evidenceRes = await api(`/api/v1/goals/${goalId}/evidence`, {
        method: 'POST',
        body: {
          criterionId: GOAL_CRITERION.id, kind: 'output',
          title: `qwen2.5:0.5b output from prompt ${promptId}`,
          locator: `prompt_run:${promptId}`,
          summary: output.slice(0, 2000),
          digest: `sha256:${sha256Hex(output)}`,
        },
      });
      assert.equal(evidenceRes.status, 201, JSON.stringify(evidenceRes.body));
      const goalEvidence = evidenceRes.body.evidence;
      assert.equal(goalEvidence.criterionId, GOAL_CRITERION.id);
      assert.equal(goalEvidence.kind, 'output');
      assert.equal(goalEvidence.digest, `sha256:${sha256Hex(output)}`);
      assert.equal(goalEvidence.summary, output.slice(0, 2000));
      evidence.goalEvidence = {
        httpStatus: evidenceRes.status, id: goalEvidence.id, criterionId: goalEvidence.criterionId,
        kind: goalEvidence.kind, title: goalEvidence.title, locator: goalEvidence.locator,
        digest: goalEvidence.digest, summary: goalEvidence.summary,
      };

      const verifyRes = await api(`/api/v1/goals/${goalId}/verify`, {
        method: 'POST',
        body: {
          criterionId: GOAL_CRITERION.id, evidenceId: goalEvidence.id, verdict: 'verified',
          note: 'Test-attested owner verification of the real local model output_text (explicit /evidence + /verify calls; not automatic model self-certification).',
        },
      });
      assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.body));
      const verifiedGoal = verifyRes.body.goal;
      assert.equal(verifiedGoal.progress.criteriaVerified, 1);
      assert.equal(verifiedGoal.progress.criteriaTotal, 1);
      assert.equal(verifiedGoal.progress.verifiedWeight, 1);
      assert.equal(verifiedGoal.progress.totalWeight, 1);
      assert.equal(verifiedGoal.progress.percent, 100);
      evidence.goalVerify = {
        httpStatus: verifyRes.status, criterionId: GOAL_CRITERION.id, evidenceId: goalEvidence.id, verdict: 'verified',
        state: verifiedGoal.state, roundGuard: verifiedGoal.roundGuard, progress: verifiedGoal.progress,
      };

      const progressRes = await api(`/api/v1/goals/${goalId}/progress`);
      assert.equal(progressRes.status, 200);
      assert.equal(progressRes.body.progress.percent, 100);
      assert.equal(progressRes.body.roundGuard.roundsUsed, 1);
      assert.ok(Array.isArray(progressRes.body.proof?.verifications) && progressRes.body.proof.verifications.length >= 1, 'proof must retain the verification');
      evidence.goalProgressAfterVerify = {
        httpStatus: progressRes.status, state: progressRes.body.state, isDone: progressRes.body.isDone,
        progress: progressRes.body.progress, roundGuard: progressRes.body.roundGuard,
        proof: {
          evidenceCount: Array.isArray(progressRes.body.proof?.evidence) ? progressRes.body.proof.evidence.length : null,
          verificationCount: Array.isArray(progressRes.body.proof?.verifications) ? progressRes.body.proof.verifications.length : null,
          verifications: progressRes.body.proof?.verifications ?? null,
        },
        note: 'Automatic progress after the model run was 0%; 100% was reached only through the explicit evidence + verified verdict above.',
      };

      const scopeEvents = await api(`/api/v1/prompts/${promptId}/events?projectId=${projectId}`);
      evidence.promptScopeEvents = {
        httpStatus: scopeEvents.status, events: scopeEvents.body?.events ?? null,
        note: 'GET /api/v1/prompts/:id/events is the progress-scope event feed (acceptance criteria); this prompt had no prompt-level criteria, so it is empty. The real run timeline is steps_json above + the Goal history dispatch_claimed event.',
      };

      // ---------------------------------------------------------------------
      // Phase 7 — observe local Ollama residency after the real chat call.
      // ---------------------------------------------------------------------
      const psAfterRun = await readPs();
      evidence.ollamaAfterRun = {
        observedAt: new Date().toISOString(),
        psModelNames: psAfterRun.names,
        ps: psAfterRun.models,
        targetResidentAfterRun: psAfterRun.names.includes(MODEL_ID),
        targetContextWindow: psAfterRun.models.find((m) => m.name === MODEL_ID)?.contextWindow ?? null,
        otherRunningModels: psAfterRun.names.filter((name) => name !== MODEL_ID),
        note: 'not asserted: the default chat request uses Ollama keep-alive; residency is cleaned up in finally. The "Dispatch ... Ollama chat" step + this post-run /api/ps observation show the real local model was loaded.',
      };

      passed = true;
    }
  } catch (error) {
    failure = error;
    evidence.failure = {
      name: error.name ?? 'Error',
      message: error.message ?? String(error),
      stack: typeof error.stack === 'string' ? error.stack : null,
    };
  } finally {
    const cleanup = {
      attempted: true,
      model: MODEL_ID,
      targetWasRunningBeforeTest: preflightTargetRunning,
      schedulerStopped: false,
      unloadAttempted: false,
      unloadOk: null,
      unloadError: null,
      targetListedAfterUnload: null,
      tagsAfterNames: null,
      targetStillInstalled: null,
      otherRunningModelsStillRunning: null,
      tempDirRemoved: false,
      envRestored: false,
    };
    try {
      if (runtime?.scheduler) {
        try {
          const stopResult = await runtime.scheduler.stop({ timeoutMs: 3000 });
          cleanup.schedulerStopped = true;
          cleanup.schedulerStopResult = stopResult ?? null;
        } catch (error) { cleanup.schedulerStopError = error.message; }
      }
      if (!preflightTargetRunning && !blockedReason) {
        // Existing Ollama runtime client: warm-residency unload only.
        try { runtimeClient = createOllamaRuntimeClient({ endpoint: LOOPBACK }); } catch (error) { cleanup.runtimeClientError = error.message; }
        if (runtimeClient) {
          cleanup.unloadAttempted = true;
          try {
            const unloadResult = await runtimeClient.unloadModel(MODEL_ID);
            cleanup.unloadOk = true;
            cleanup.unloadResult = unloadResult ? {
              name: unloadResult.name ?? null, reached: unloadResult.reached ?? null, done: unloadResult.done ?? null,
              doneReason: unloadResult.doneReason ?? null, keepAlive: unloadResult.keepAlive ?? null,
            } : null;
          } catch (error) { cleanup.unloadOk = false; cleanup.unloadError = error.message; }
          try {
            const psCleanup = await readPs();
            cleanup.psModelNamesAfter = psCleanup.names;
            cleanup.targetListedAfterUnload = psCleanup.names.includes(MODEL_ID);
            cleanup.otherRunningModelsStillRunning = preflightOtherRunning.filter((name) => psCleanup.names.includes(name));
            if (cleanup.targetListedAfterUnload === true && cleanup.unloadOk === true) {
              try { await runtimeClient.unloadModel(MODEL_ID); } catch (error) { cleanup.unloadRetryError = error.message; }
              const psRetry = await readPs();
              cleanup.psModelNamesAfterRetry = psRetry.names;
              cleanup.targetListedAfterUnload = psRetry.names.includes(MODEL_ID);
            }
            const tagsAfter = await readTags();
            cleanup.tagsAfterNames = tagsAfter.names;
            cleanup.targetStillInstalled = tagsAfter.names.includes(MODEL_ID);
            cleanup.installedSetUnchanged = JSON.stringify(tagsAfter.names) === JSON.stringify(tagsBeforeNames);
          } catch (error) { cleanup.psAfterCleanupError = error.message; }
        }
      } else if (preflightTargetRunning) {
        cleanup.unloadAttempted = false;
        cleanup.note = 'target was already running before the test; cleanup intentionally did not unload pre-existing residency';
      } else if (blockedReason) {
        cleanup.unloadAttempted = false;
        cleanup.note = 'preflight was blocked before any model action; cleanup touched no model';
      } else {
        cleanup.note = 'no loopback Ollama runtime client was constructed; nothing to unload';
      }
      if (runtime?.db) {
        try { runtime.db.close(); cleanup.dbClosed = true; } catch (error) { cleanup.dbCloseError = error.message; }
      }
      if (idp) {
        try { idp.close(); cleanup.idpClosed = true; } catch (error) { cleanup.idpCloseError = error.message; }
      }
    } catch (error) {
      cleanup.error = error.message;
      if (!failure) failure = error;
    }
    evidence.cleanup = cleanup;

    // Restore the ambient environment (SHALL_* we removed + NODE_ENV).
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    cleanup.envRestored = true;

    try {
      if (tempBase) {
        rmSync(tempBase, { recursive: true, force: true });
        cleanup.tempDirRemoved = true;
      }
    } catch (error) { cleanup.tempDirError = error.message; }

    evidence.status = passed && !failure && !blockedReason ? 'passed' : (blockedReason ? 'blocked' : 'failed');
    evidence.ok = evidence.status === 'passed';
    if (blockedReason) evidence.blocked = { stage: blockedStage, reason: blockedReason };

    try { writeEvidence(); } catch (writeError) {
      if (!failure) failure = writeError;
      evidence.evidenceWriteError = writeError.message;
    }
  }

  if (failure) throw failure;
  if (blockedReason) t.skip(blockedReason);
});
