// W829 — opt-in live Chromium evidence for the read-only merge-train Mission
// view against the REAL W826 backend route (`GET
// /api/v1/v7/local-ci/merge-train/mission-view`) in a real createApp runtime.
//
// W827 closed the UI wiring with a live smoke whose mission-view request was
// answered by a Playwright route fulfilment because the W826 backend route was
// not merged into that worktree. This suite closes that residual: there is NO
// Playwright route for the mission-view path. Every browser GET reaches the
// real Hono route, is observed at the server fetch boundary, and its response
// body is compared field by field to what the DOM renders.
//
// Run explicitly (default is skipped):
//   SHALL_W829_MERGE_TRAIN_UI_REAL_E2E=1 \
//   SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_SCREENSHOT_DIR=reports/evidence/merge-train-mission-ui-real-r238 \
//   SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_EVIDENCE=reports/evidence/merge-train-mission-ui-real-r238/live-smoke.json \
//   SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/merge-train-mission-ui-real-r238/negative-control.json \
//   node --test apps/local-runtime/test/w829-merge-train-mission-ui-real-live-e2e.test.js
//
// Scope: fresh temp file SQLite + fresh temp dataDir + dynamic loopback port +
// loopback test IdP + real Chromium. The governed merge-train state is seeded
// with the W826 fixture logic (real pure integration-queue functions + the
// persisted integration doc and lifecycle run docs, plus a persisted
// delivery-evidence authorisation). No production data, no real git/CI, no
// external network, no spend, no full L4, no mutation route.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  W829_FIXTURE, W829_FENCING_TOKEN, W829_SECRET_SENTINEL, W829_VIEW_PATH,
  seedGovernedMergeTrainFixture,
} from './w829-merge-train-mission-ui-real-fixture.js';

const RUN_LIVE = process.env.SHALL_W829_MERGE_TRAIN_UI_REAL_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_EVIDENCE || '';
const NEGATIVE_EVIDENCE_RAW = process.env.SHALL_W829_MERGE_TRAIN_UI_REAL_E2E_NEGATIVE_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W829 real-route merge-train Mission view E2E: set SHALL_W829_MERGE_TRAIN_UI_REAL_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const AUTH_CLIENT_ID = '1234567890-w829mt.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w829-mission-view-real-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W829 Merge Train Real Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w829-merge-train-real-owner',
  email: 'w829-merge-train-real-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
  picture: 'https://example.invalid/w829-owner.png',
});
const OWNER_EMAIL_ENV = 'w829-merge-train-real-owner@shall.test';
const NON_OWNER_USER_ID = 'u_w829_nonowner';
const NON_OWNER_NAME = 'W829 Non Owner';

const VIEW_SCHEMA = 'shall.missionControl.mergeTrainView.v1';
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');
const fmtInt = (value) => Math.trunc(Number(value)).toLocaleString('en-US');
const num = (text) => Number(String(text).replace(/,/g, '').trim());
const firstNumber = (text) => num(String(text).split(' ')[0]);

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitFor(predicate, label, tries = 200) {
  for (let i = 0; i < tries; i += 1) {
    if (await predicate()) return;
    await sleep(100);
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w829-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `w829-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w829-live-verified-identity' },
  });
}

function gitLine(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

function fakeProvider() {
  return {
    admission: () => null,
    ciRunner: () => { throw new Error('w829 fixture provider must not be invoked'); },
    gateInputFor: () => { throw new Error('w829 fixture provider must not be invoked'); },
  };
}

function snapshotShallEnv() {
  return new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
}
function restoreShallEnv(saved) {
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  for (const [key, value] of saved) process.env[key] = value;
}

/**
 * Real createApp stack: temp file SQLite + temp dataDir + dynamic loopback port
 * + loopback test IdP + seeded governed merge-train fixture. Every mission-view
 * request is observed at the server fetch boundary (never served by Playwright).
 */
async function withLiveStack({ now, label, missionView404 = false }, run) {
  const savedEnv = snapshotShallEnv();
  const tempBase = mkdtempSync(join(tmpdir(), `shall-w829-${label}-`));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  let idp = null; let runtime = null; let server = null;
  const serverHits = [];
  const bodyTexts = [];
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = OWNER_EMAIL_ENV;
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;

    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      delete process.env.SHALL_TEST_ONLY_IDP;
    }

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath: join(dataDir, 'w829-live.db'),
      dataDir,
      autoStartScheduler: false,
      authTestIdp: idp,
      v7Now: () => now,
      v7HostResourceFacts: () => ({}),
      v7MergeTrainProvider: fakeProvider(),
    });
    seedGovernedMergeTrainFixture(runtime, { now });

    const baseFetch = runtime.app.fetch.bind(runtime.app);
    const observedFetch = async (request, env, ctx) => {
      const url = new URL(request.url);
      if (url.pathname !== W829_VIEW_PATH) return baseFetch(request, env, ctx);
      const probe = request.headers.get('x-w829-probe') === '1';
      const common = {
        at: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search,
        sameOrigin: url.origin === base, hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(request.headers.get('cookie') || ''),
        accept: request.headers.get('accept') || '',
        probe,
      };
      if (missionView404) {
        serverHits.push({
          ...common, status: 404, cacheControl: 'no-store', contentType: 'application/json; charset=utf-8',
          bytes: 0, bodySha256: null, bodyIndex: null,
          simulated: 'server-level 404 (W829 negative control only; main evidence run has no wrapper)',
        });
        return new Response(JSON.stringify({ error: 'not found (W829 negative control)', code: 'w829/negative-control-404' }), {
          status: 404, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      const res = await baseFetch(request, env, ctx);
      const text = await res.clone().text();
      let envelopeOk = null;
      try { envelopeOk = JSON.parse(text)?.ok === true; } catch { envelopeOk = null; }
      const bodyIndex = text ? bodyTexts.length : null;
      if (bodyIndex !== null) bodyTexts.push(text);
      serverHits.push({
        ...common, status: res.status, cacheControl: res.headers.get('cache-control'),
        contentType: res.headers.get('content-type'), bytes: Buffer.byteLength(text),
        bodySha256: sha256Hex(text), bodyIndex, envelopeOk,
      });
      return res;
    };
    server = serve({ fetch: observedFetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });

    return await run({ runtime, base, port, serverHits, bodyTexts });
  } finally {
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
}

function createNonOwnerSession(runtime) {
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(NON_OWNER_USER_ID, runtime.bootstrap.tenantId, 'w829-nonowner@example.invalid', NON_OWNER_NAME, 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(runtime.bootstrap.orgId, NON_OWNER_USER_ID, 'engineer');
  runtime.accountMigration.ensureAccountForUser(NON_OWNER_USER_ID);
  const session = runtime.accountMigration.createSessionForUser({ userId: NON_OWNER_USER_ID });
  return { token: session.token, cookie: `shall_web_session=${session.token}` };
}

function attachPageObservers(page, base, log) {
  page.on('request', (request) => {
    const url = new URL(request.url());
    log.requests.push({
      method: request.method(), path: url.pathname, sameOrigin: url.origin === base,
      search: url.search, at: new Date().toISOString(),
      accept: request.headers().accept || '',
    });
  });
  page.on('response', (res) => {
    const url = new URL(res.url());
    if (url.pathname === W829_VIEW_PATH) log.missionResponses.push({ status: res.status(), path: url.pathname });
    if (res.status() >= 400) log.serverErrors.push(`${res.status()} ${res.url()}`);
  });
  page.on('console', (msg) => { if (msg.type() === 'error') log.consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => log.pageErrors.push(err.message));
  page.on('requestfailed', (req) => log.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
}

const SNAPSHOT_FN = () => {
  const section = document.querySelector('[data-v7m-section="mergeTrainMission"]');
  if (!section) return null;
  const txt = (el) => ((el?.textContent ?? '')).replace(/\s+/g, ' ').trim();
  const q = (sel) => section.querySelector(sel);
  const qa = (sel) => [...section.querySelectorAll(sel)];
  const dlFor = (block) => {
    const root = section.querySelector(`[data-v7mt-block="${block}"]`);
    const out = {};
    if (!root) return out;
    for (const dt of root.querySelectorAll('dl > dt')) out[txt(dt)] = txt(dt.nextElementSibling);
    return out;
  };
  const blockText = {};
  for (const block of qa('[data-v7mt-block]')) blockText[block.getAttribute('data-v7mt-block')] = txt(block);
  return {
    sectionPresent: true,
    sectionText: txt(section),
    viewPresent: Boolean(q('[data-v7mt-view="1"]')),
    state: q('[data-v7mt-view="1"]')?.getAttribute('data-v7mt-state') ?? null,
    renderPresent: Boolean(q('[data-v7mt-render="1"]')),
    renderLang: q('[data-v7mt-render="1"]')?.getAttribute('lang') ?? '',
    renderDir: q('[data-v7mt-render="1"]')?.getAttribute('dir') ?? '',
    readOnlyBadge: txt(q('[data-v7mt-readonly="true"]')),
    meta: txt(q('[data-v7mt-meta="1"]')),
    reasonCodes: txt(q('[data-v7mt-reason-codes="1"]')),
    unavailable: Boolean(q('[data-v7mt-unavailable="1"]')),
    blocked: Boolean(q('[data-v7mt-blocked="1"]')),
    loading: Boolean(q('[data-v7mt-loading="1"]')),
    refreshing: Boolean(q('[data-v7mt-refreshing="1"]')),
    sectionError: Boolean(q('[data-v7m-error="mergeTrainMission"]')),
    errorKind: q('[data-v7m-error="mergeTrainMission"]')?.getAttribute('data-v7m-error-kind') ?? null,
    errorStatus: q('[data-v7m-error="mergeTrainMission"]')?.getAttribute('data-v7m-error-status') ?? null,
    errorText: txt(q('[data-v7m-error="mergeTrainMission"]')),
    provider: txt(q('[data-v7mt-provider="1"]')),
    providerMissingAlert: Boolean(q('[data-v7mt-provider-missing="1"]')),
    compatWarning: Boolean(q('[data-v7mt-compat-warning="1"]')),
    missingProducers: txt(q('[data-v7mt-missing-producers="1"]')),
    mode: dlFor('mode'),
    queueMeta: txt(q('[data-v7mt-queue-meta="1"]')),
    counts: Object.fromEntries(qa('[data-v7mt-count]').map((el) => [el.getAttribute('data-v7mt-count'), txt(el.querySelector('strong'))])),
    candidates: qa('[data-v7mt-candidate]').map((el) => ({
      id: el.getAttribute('data-v7mt-candidate'), status: el.getAttribute('data-v7mt-candidate-status'), text: txt(el),
    })),
    reviewState: q('[data-v7mt-review-state]')?.getAttribute('data-v7mt-review-state') ?? null,
    review: dlFor('composed-review'),
    reviewTtl: txt(q('[data-v7mt-review-ttl="1"]')),
    reviewText: blockText['composed-review'] ?? '',
    evidenceState: q('[data-v7mt-evidence-state]')?.getAttribute('data-v7mt-evidence-state') ?? null,
    evidence: dlFor('delivery-evidence'),
    evidenceTtl: txt(q('[data-v7mt-evidence-ttl="1"]')),
    evidenceText: blockText['delivery-evidence'] ?? '',
    sealsState: q('[data-v7mt-seals-state]')?.getAttribute('data-v7mt-seals-state') ?? null,
    sealsUnavailable: Boolean(q('[data-v7mt-seals-unavailable="1"]')),
    seals: qa('[data-v7mt-seal]').map((el) => ({
      pendingId: el.getAttribute('data-v7mt-seal'), validation: el.getAttribute('data-v7mt-seal-validation'), text: txt(el),
    })),
    sealsText: blockText['pending-seals'] ?? '',
    lastRunStatus: q('[data-v7mt-last-run-status]')?.getAttribute('data-v7mt-last-run-status') ?? null,
    lastRun: dlFor('last-run'),
    lastRunText: blockText['last-run'] ?? '',
    lastRunCounts: Object.fromEntries(['merged', 'isolated', 'deferred', 'delivery-pending'].map((key) => [key, txt(q(`[data-v7mt-count-${key}="1"]`))])),
    evidenceGate: q('[data-v7mt-evidence-gate]')?.getAttribute('data-v7mt-evidence-gate') ?? null,
    verdicts: Object.fromEntries(qa('[data-v7mt-verdict]').map((el) => [el.getAttribute('data-v7mt-verdict'), txt(el.querySelector('strong'))])),
    alerts: qa('[data-v7mt-alert-code]').map((el) => ({ code: el.getAttribute('data-v7mt-alert-code'), severity: el.getAttribute('data-v7mt-severity'), text: txt(el) })),
    blockers: qa('[data-v7mt-blocker-code]').map((el) => ({ code: el.getAttribute('data-v7mt-blocker-code'), severity: el.getAttribute('data-v7mt-severity'), text: txt(el) })),
    buttons: qa('button').map((b) => ({ id: b.id, type: b.getAttribute('type'), text: txt(b) })),
    hasOwnerRoutes: Boolean(q('[data-v7mt-owner-routes="1"]')),
    diagnostics: txt(q('[data-v7mt-diagnostics="1"]')),
  };
};

function assertSnapshotMatchesBackend(snap, view) {
  assert.ok(snap, 'merge-train mission section exists');
  assert.equal(snap.viewPresent, true, 'merge-train view header rendered');
  assert.equal(snap.state, view.state, 'projection state matches response');
  assert.equal(snap.state, 'ready', 'view state is ready');
  assert.equal(snap.unavailable, false);
  assert.equal(snap.blocked, false);
  assert.equal(snap.loading, false);
  assert.equal(snap.sectionError, false);
  assert.equal(snap.readOnlyBadge, 'Read-only');
  assert.ok(snap.meta.includes(view.schema), 'schema meta shows the schema');
  assert.ok(snap.meta.includes(view.sourceSchema), 'schema meta shows the source schema');
  assert.ok(snap.meta.includes(`version ${view.version}`), 'schema meta shows the version');
  assert.equal(/unavailable|unreachable|not supported by this runtime|could not be reached/i.test(snap.sectionText), false,
    'no unavailable/unreachable text in the merge-train section');
  assert.equal(snap.sectionText.includes(W829_SECRET_SENTINEL), false, 'seal secret sentinel never renders');
  assert.equal(snap.sectionText.includes(W829_FENCING_TOKEN), false, 'writer-lease fencing token never renders');
  assert.deepEqual(view.diagnostics.codes, [], 'fixture projection is not degraded');

  // ── mode / provider ────────────────────────────────────────────────────
  assert.equal(snap.provider, view.mode.providerConfigured ? 'provider configured' : 'provider not configured');
  assert.equal(snap.providerMissingAlert, view.mode.providerConfigured === false || (view.mode.providerConfigured === true && view.mode.missingProducers.length > 0));
  assert.equal(snap.compatWarning, view.mode.lifecycleEvidencePolicy === 'compat' || view.mode.lifecycleEvidenceRequired === false);
  assert.equal(snap.mode['Provider configured'], view.mode.providerConfigured ? 'yes' : 'no');
  assert.equal(snap.mode['Merge-train gate'], view.mode.mergeTrainGate);
  assert.equal(snap.mode['w781 governed always'], view.mode.w781GovernedAlways ? 'yes' : 'no');
  assert.equal(snap.mode['Local CI gate mode'], view.mode.localCIGateMode);
  assert.equal(snap.mode['Lifecycle evidence policy'], view.mode.lifecycleEvidencePolicy);
  assert.equal(snap.mode['Lifecycle evidence required'], view.mode.lifecycleEvidenceRequired ? 'yes' : 'no');
  if (view.mode.missingProducers.length === 0) assert.equal(snap.missingProducers, 'none reported');
  for (const producer of view.mode.missingProducers) assert.ok(snap.missingProducers.includes(producer));

  // ── queue ──────────────────────────────────────────────────────────────
  assert.ok(snap.queueMeta.includes(view.queue.digest), 'queue digest rendered');
  assert.ok(snap.queueMeta.includes(`total queues ${fmtInt(view.queue.totalQueues)}, returned ${fmtInt(view.queue.returnedQueues)}`));
  assert.ok(snap.queueMeta.includes(`total candidates ${fmtInt(view.queue.totalCandidates)}, returned ${fmtInt(view.queue.returnedCandidates)}`));
  for (const status of Object.keys(view.queue.countsByStatus)) {
    assert.equal(num(snap.counts[status]), view.queue.countsByStatus[status], `queue count ${status} matches response`);
  }
  assert.deepEqual(snap.candidates.map((c) => c.id), view.queue.candidates.map((c) => c.candidateId), 'candidate order/ids match response');
  for (const candidate of view.queue.candidates) {
    const domCandidate = snap.candidates.find((c) => c.id === candidate.candidateId);
    assert.ok(domCandidate, `candidate ${candidate.candidateId} rendered`);
    assert.equal(domCandidate.status, candidate.status, `candidate ${candidate.candidateId} status matches response`);
    assert.ok(domCandidate.text.includes(candidate.candidateId));
    if (candidate.branch) {
      assert.ok(domCandidate.text.includes(`branch ${candidate.branch}`), `persisted branch ${candidate.branch} rendered`);
      assert.equal(domCandidate.text.includes('branch not reported'), false);
    } else {
      assert.ok(domCandidate.text.includes('branch not reported'), 'null branch renders the honest fallback');
      assert.ok(domCandidate.text.includes(`queue target ${candidate.targetBranch}`));
    }
  }

  // ── composed review ────────────────────────────────────────────────────
  assert.equal(view.composedReview.state, 'valid');
  assert.equal(snap.reviewState, view.composedReview.state);
  assert.ok(snap.review['authorizationId'].includes(view.composedReview.latest.authorizationId));
  assert.ok(snap.review['TTL remaining'].includes(`${fmtInt(view.composedReview.latest.ttlRemainingMs)} ms`));
  assert.equal(snap.review['Queue digest matches'], view.composedReview.latest.queueDigestMatches ? 'yes' : 'no');
  assert.ok(snap.review['Authorized candidates'].startsWith(`${fmtInt(view.composedReview.latest.candidateCount)} · `));
  for (const id of view.composedReview.latest.candidateIds) assert.ok(snap.review['Authorized candidates'].includes(id));
  assert.ok(snap.reviewText.includes(`composed review: ${view.composedReview.state}`));

  // ── delivery evidence ──────────────────────────────────────────────────
  assert.equal(view.deliveryEvidence.state, 'valid');
  assert.equal(snap.evidenceState, view.deliveryEvidence.state);
  const ev = view.deliveryEvidence.latest;
  assert.ok(snap.evidence['authorizationId'].includes(ev.authorizationId));
  assert.ok(snap.evidence['reviewAuthorizationId'].includes(ev.reviewAuthorizationId));
  assert.equal(snap.evidence['Latest evidence state'], ev.state);
  assert.equal(snap.evidence['Queue digest matches'], ev.queueDigestMatches ? 'yes' : 'no');
  assert.equal(snap.evidence['Review authorization matches'], ev.reviewAuthorizationMatches ? 'yes' : 'no');
  assert.equal(num(snap.evidence['Criterion mappings']), ev.criterionMappingCount);
  assert.equal(num(snap.evidence['Negative controls']), ev.negativeControlCount);
  assert.ok(snap.evidence['TTL remaining'].includes(`${fmtInt(ev.ttlRemainingMs)} ms`));
  assert.ok(snap.evidence['Authorized candidates'].startsWith(`${fmtInt(ev.candidateCount)} · `));
  for (const id of ev.candidateIds) assert.ok(snap.evidence['Authorized candidates'].includes(id));

  // ── pending seals ──────────────────────────────────────────────────────
  assert.equal(view.pendingSeals.exposed, true);
  assert.equal(view.pendingSeals.state, 'invalid');
  assert.equal(snap.sealsState, view.pendingSeals.state);
  assert.equal(snap.sealsUnavailable, false);
  assert.ok(snap.sealsText.includes(`count ${fmtInt(view.pendingSeals.count)} · valid ${fmtInt(view.pendingSeals.validCount)} · invalid ${fmtInt(view.pendingSeals.invalidCount)}`));
  assert.ok(snap.sealsText.includes(`returned ${fmtInt(view.pendingSeals.returned)}`));
  assert.ok(snap.sealsText.includes('validationScope: structural_only'));
  assert.deepEqual(
    snap.seals.map((s) => ({ pendingId: s.pendingId, validation: s.validation })),
    view.pendingSeals.seals.map((s) => ({ pendingId: s.pendingId, validation: s.validation })),
    'pending seals + validation states match response',
  );
  for (const seal of view.pendingSeals.seals) {
    const domSeal = snap.seals.find((s) => s.pendingId === seal.pendingId);
    assert.ok(domSeal.text.includes(seal.candidateId));
    assert.ok(domSeal.text.includes(seal.runId));
    assert.ok(domSeal.text.includes(seal.trainId));
    assert.ok(domSeal.text.includes(seal.commitShortSha));
    for (const code of seal.validationCodes) assert.ok(domSeal.text.includes(code), `seal validation code ${code} rendered`);
  }

  // ── last run + evidence gate verdicts ──────────────────────────────────
  assert.equal(view.lastRun.evidenceGate.state, 'available');
  assert.equal(snap.lastRunStatus, view.lastRun.status);
  assert.equal(snap.lastRun['Stop reason'], view.lastRun.stopReason);
  assert.ok(snap.lastRunText.includes(view.lastRun.trainId));
  assert.ok(snap.lastRunText.includes(`rounds ${fmtInt(view.lastRun.rounds)} · CI runs ${fmtInt(view.lastRun.ciRuns)}`));
  assert.equal(firstNumber(snap.lastRunCounts.merged), view.lastRun.counts.merged);
  assert.equal(firstNumber(snap.lastRunCounts.isolated), view.lastRun.counts.isolated);
  assert.equal(firstNumber(snap.lastRunCounts.deferred), view.lastRun.counts.deferred);
  assert.equal(snap.lastRunCounts['delivery-pending'], `${fmtInt(view.lastRun.counts.deliveryPending)} / reported ${fmtInt(view.lastRun.deliveryPendingCount)}`);
  for (const id of view.lastRun.mergedCandidates) assert.ok(snap.lastRunCounts.merged.includes(id));
  for (const id of view.lastRun.isolatedCandidates) assert.ok(snap.lastRunCounts.isolated.includes(id));
  assert.equal(snap.evidenceGate, view.lastRun.evidenceGate.state);
  for (const key of Object.keys(view.lastRun.evidenceGate.verdicts)) {
    assert.equal(num(snap.verdicts[key]), view.lastRun.evidenceGate.verdicts[key], `evidenceGate verdict ${key} matches response`);
  }
  assert.ok(snap.lastRunText.includes(`total ${fmtInt(view.lastRun.evidenceGate.total)}`));

  // ── alerts / blockers ──────────────────────────────────────────────────
  assert.ok(view.alerts.length > 0, 'fixture exposes real derived alerts');
  assert.ok(view.blockers.length > 0, 'fixture exposes real derived blockers');
  assert.deepEqual(
    snap.alerts.map((a) => ({ code: a.code, severity: a.severity })),
    view.alerts.map((a) => ({ code: a.code, severity: a.severity })),
    'alerts match response (code + severity)',
  );
  assert.deepEqual(
    snap.blockers.map((b) => ({ code: b.code, severity: b.severity })),
    view.blockers.map((b) => ({ code: b.code, severity: b.severity })),
    'blockers match response (code + severity)',
  );
  for (const blocker of view.blockers) {
    const domBlocker = snap.blockers.find((b) => b.code === blocker.code);
    if (blocker.needed) assert.ok(domBlocker.text.includes(blocker.needed), `blocker needed ${blocker.needed} rendered`);
  }

  // ── static/controls ────────────────────────────────────────────────────
  assert.equal(snap.buttons.length, 1, 'only the safe Refresh button is present');
  assert.equal(snap.buttons[0].id, 'v3-v7mt-refresh');
  assert.equal(snap.buttons[0].type, 'button');
  assert.equal(snap.buttons[0].text, 'Refresh');
  assert.equal(snap.hasOwnerRoutes, true, 'static owner route catalogue present');
  assert.ok(snap.diagnostics.includes('codes: none'));

  return {
    state: snap.state,
    readOnly: snap.readOnlyBadge,
    provider: snap.provider,
    providerConfigured: view.mode.providerConfigured,
    mergeTrainGate: view.mode.mergeTrainGate,
    queueDigest: view.queue.digest,
    counts: Object.fromEntries(Object.keys(view.queue.countsByStatus).map((k) => [k, num(snap.counts[k])])),
    candidates: snap.candidates.map((c) => ({
      id: c.id,
      status: c.status,
      branch: (view.queue.candidates.find((x) => x.candidateId === c.id) || {}).branch ?? null,
    })),
    reviewState: snap.reviewState,
    deliveryEvidenceState: snap.evidenceState,
    pendingSealsState: snap.sealsState,
    seals: snap.seals.map((s) => ({ pendingId: s.pendingId, validation: s.validation })),
    lastRunStatus: snap.lastRunStatus,
    lastRunCounts: view.lastRun.counts,
    evidenceGate: snap.evidenceGate,
    verdicts: Object.fromEntries(Object.keys(view.lastRun.evidenceGate.verdicts).map((k) => [k, num(snap.verdicts[k])])),
    alerts: snap.alerts.map((a) => `${a.severity}:${a.code}`),
    blockers: snap.blockers.map((b) => `${b.severity}:${b.code}`),
  };
}

function assertRtlSnapshotMatchesBackend(snap, view) {
  assert.equal(snap.renderLang, 'ar');
  assert.equal(snap.renderDir, 'rtl');
  assert.equal(snap.readOnlyBadge, 'للقراءة فقط');
  assert.equal(snap.state, view.state);
  assert.equal(snap.unavailable, false);
  assert.equal(snap.sectionError, false);
  assert.equal(snap.blocked, false);
  assert.ok(snap.sectionText.includes('عرض قطار الدمج في مركز المهام'));
  assert.ok(snap.sectionText.includes('قائمة الانتظار'));
  assert.deepEqual(snap.candidates.map((c) => c.id), view.queue.candidates.map((c) => c.candidateId));
  assert.deepEqual(snap.candidates.map((c) => c.status), view.queue.candidates.map((c) => c.status));
  for (const status of Object.keys(view.queue.countsByStatus)) assert.equal(num(snap.counts[status]), view.queue.countsByStatus[status]);
  assert.deepEqual(snap.alerts.map((a) => a.code), view.alerts.map((a) => a.code));
  assert.deepEqual(snap.blockers.map((b) => b.code), view.blockers.map((b) => b.code));
  for (const key of Object.keys(view.lastRun.evidenceGate.verdicts)) assert.equal(num(snap.verdicts[key]), view.lastRun.evidenceGate.verdicts[key]);
  assert.equal(snap.evidenceGate, view.lastRun.evidenceGate.state);
  assert.equal(snap.sealsState, view.pendingSeals.state);
  assert.deepEqual(snap.seals.map((s) => s.pendingId), view.pendingSeals.seals.map((s) => s.pendingId));
  assert.equal(snap.sectionText.includes(W829_SECRET_SENTINEL), false);
}

// ───────────────────────────────────────────────────────────────────────────
// 1. Main evidence: real route, real Chromium, owner, Refresh/Enter, RTL,
//    mobile, auth negatives.
// ───────────────────────────────────────────────────────────────────────────

test('W829 live real-route: signed-in owner opens Settings → V7 Mission Control and the real W826 mission-view route feeds the read-only merge-train view', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const now = Date.now();
  const evidence = {
    kind: 'w829-merge-train-mission-ui-real-live-smoke',
    startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W829_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W829_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'local-only; temp file SQLite + fresh temp dataDir + dynamic loopback port; REAL w826 mission-view route in createApp runtime; loopback test IdP owner session; synthetic governed fixture; real Chromium; no production data',
    route: W829_VIEW_PATH,
    routeServedBy: 'real createApp runtime route (registerMergeTrainMissionViewRoute → integration.mergeTrainMissionView); no Playwright route fulfilment — page.route is never called',
    playwrightRouteHandlersInstalledForMissionView: 0,
    runtime: { db: 'temp file SQLite (w829-live.db)', dataDir: 'fresh temp dir', port: null, schedulerStarted: false },
    seed: {
      kind: 'w826-style persisted governed fixture (real pure integration-queue functions + persisted integration doc + lifecycle run docs), plus a persisted delivery-evidence authorisation',
      repository: W829_FIXTURE.repository, targetBranch: W829_FIXTURE.targetBranch,
      candidates: [W829_FIXTURE.mergedCandidate, W829_FIXTURE.isolatedCandidate, W829_FIXTURE.conflictCandidate],
      branches: { [W829_FIXTURE.mergedCandidate]: W829_FIXTURE.mergedBranch, [W829_FIXTURE.isolatedCandidate]: W829_FIXTURE.isolatedBranch, [W829_FIXTURE.conflictCandidate]: null },
      pendingSeals: [W829_FIXTURE.validSeal, W829_FIXTURE.invalidSeal],
      runIds: [W829_FIXTURE.mergedRun, W829_FIXTURE.isolatedRun],
      reviewAuthorizationId: W829_FIXTURE.reviewAuthorizationId,
      deliveryEvidenceAuthorizationId: W829_FIXTURE.deliveryEvidenceAuthorizationId,
      providerSeam: 'test object with producer functions (never invoked); providerConfigured reflects the configured test seam',
      clock: 'createApp({ v7Now }) fixed explicit clock',
    },
    requests: { pageMissionView: [], serverHits: [] },
    responseDigests: [],
    checks: {}, screenshots: [], screenshotDigests: {},
    authGate: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
    limits: [
      'Headless Chromium desktop 1440×900 and mobile 390×844 viewport emulation only; no physical device or screen-reader pass is claimed.',
      'Temp file SQLite + fresh temp dataDir + loopback test IdP; merge-train state is a synthetic persisted fixture (w826 fixture logic) with a test provider seam. No production data, real git, real CI, external network, credentials or spend.',
      'Read-only only: no review/run/delivery-evidence/action route is invoked; zero non-GET requests after the signed-in Settings observation began (auth sign-in POST occurred before that window).',
      'Pre-existing baseline: Settings updates refresh calls GET /api/v1/updates/status, which answers 503 in a temp runtime without an update root; that known response is counted and excluded from the unexpected-error assertion. V7 Mission routes add none.',
      'No full L4, no pin/R01 edits; the negative control is a separate runtime with a server-level 404 simulation and is not part of this main evidence.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  let capturedEnvelope = null;
  try {
    await withLiveStack({ now, label: 'real-live', missionView404: false }, async ({ runtime, base, port, serverHits, bodyTexts }) => {
      evidence.runtime.port = port;
      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();

      const log = { requests: [], missionResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);

      const shot = async (name) => {
        if (!screenshotDir) return;
        mkdirSync(screenshotDir, { recursive: true });
        const path = join(screenshotDir, name);
        await page.screenshot({ path });
        evidence.screenshots.push(name);
        evidence.screenshotDigests[name] = sha256Hex(await (await import('node:fs/promises')).readFile(path));
      };

      // Real gated sign-in through the loopback test IdP.
      await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await page.locator('[data-auth-action="signin"]').click();
      await page.waitForFunction(() => {
        const u = new URL(location.href);
        return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
      }, null, { timeout: 30000 });
      await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });

      // Observation window begins once signed in: everything from here must be GET.
      const observationStart = log.requests.length;
      const uiHits = () => serverHits.filter((h) => !h.probe);

      await page.locator('#v3-account-gear').click();
      await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
      await page.waitForSelector('#v3-settings-v7-mission', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('[data-v7mt-view="1"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 1, 'first real mission-view GET');
      await sleep(1200);

      assert.equal(uiHits().length, 1, 'exactly one mission-view GET on Settings open');
      const missionRequests = () => log.requests.filter((r) => r.path === W829_VIEW_PATH);
      assert.equal(missionRequests().length, 1, 'exactly one page request to mission-view on Settings open');
      evidence.checks.noPolling = {
        idleWindowMs: 1200, requestsAfterIdleWindow: uiHits().length,
        note: 'no polling timer: no further mission-view GET before any explicit Refresh/Enter',
      };

      const firstHit = uiHits()[0];
      assert.equal(firstHit.status, 200, 'real route answered 200');
      assert.equal(firstHit.method, 'GET');
      assert.equal(firstHit.query, '', 'no query string on the mission-view GET');
      assert.equal(firstHit.hasSessionCookie, true, 'real route saw the owner session cookie');
      assert.equal(firstHit.cacheControl, 'no-store');
      assert.ok(String(firstHit.contentType).includes('application/json'));
      assert.equal(typeof firstHit.bodySha256, 'string');
      const envelopeText = bodyTexts[firstHit.bodyIndex];
      capturedEnvelope = JSON.parse(envelopeText);
      assert.equal(capturedEnvelope.ok, true);
      assert.equal(capturedEnvelope.schema, VIEW_SCHEMA);
      const view = capturedEnvelope.view;
      assert.equal(view.schema, VIEW_SCHEMA);
      assert.equal(view.state, 'ready');
      assert.equal(view.now, new Date(now).toISOString());
      assert.equal(view.readOnly, true);
      assert.equal(view.actionsAvailable, false);
      assert.equal(view.mode.providerConfigured, true);
      assert.deepEqual(view.mode.missingProducers, []);
      assert.equal(view.mode.mergeTrainGate, 'w781-governed-always');
      assert.equal(view.mode.localCIGateMode, 'governed');
      assert.equal(view.mode.lifecycleEvidencePolicy, 'governed');
      assert.equal(view.composedReview.state, 'valid');
      assert.equal(view.deliveryEvidence.state, 'valid');
      assert.equal(view.pendingSeals.state, 'invalid');
      assert.equal(view.pendingSeals.count, 2);
      assert.equal(view.pendingSeals.validCount, 1);
      assert.equal(view.pendingSeals.invalidCount, 1);
      assert.equal(view.lastRun.evidenceGate.state, 'available');
      assert.deepEqual(view.lastRun.evidenceGate.verdicts, { pass: 1, fail: 0, not_evaluated: 1, unknown: 0 });
      assert.equal(envelopeText.includes(W829_SECRET_SENTINEL), false, 'response never echoes the seal options/checks sentinel');
      assert.equal(envelopeText.includes(W829_FENCING_TOKEN), false, 'response never echoes the writer-lease fencing token');

      const initialSnap = await page.evaluate(SNAPSHOT_FN);
      const initialSummary = assertSnapshotMatchesBackend(initialSnap, view);
      const docSecret = await page.evaluate((sentinel) => document.body.textContent.includes(sentinel), W829_SECRET_SENTINEL);
      assert.equal(docSecret, false, 'no secret sentinel anywhere in the DOM text');
      evidence.checks.initial = initialSummary;
      evidence.responseDigests.push({ via: 'page GET #1 (Settings open)', status: firstHit.status, bytes: firstHit.bytes, sha256: firstHit.bodySha256 });
      evidence.backendView = {
        schema: view.schema, version: view.version, sourceSchema: view.sourceSchema, state: view.state,
        now: view.now, readOnly: view.readOnly, actionsAvailable: view.actionsAvailable,
        diagnostics: view.diagnostics,
        mode: view.mode,
        queue: { digest: view.queue.digest, countsByStatus: view.queue.countsByStatus, totalCandidates: view.queue.totalCandidates, returnedCandidates: view.queue.returnedCandidates, totalQueues: view.queue.totalQueues, returnedQueues: view.queue.returnedQueues, candidates: view.queue.candidates.map((c) => ({ candidateId: c.candidateId, status: c.status, branch: c.branch, targetBranch: c.targetBranch, commitShortSha: c.commitShortSha, runId: c.runId, disposition: c.disposition })) },
        composedReview: view.composedReview, deliveryEvidence: view.deliveryEvidence,
        pendingSeals: view.pendingSeals, lastRun: view.lastRun,
        alerts: view.alerts, blockers: view.blockers,
      };

      const scrollSectionTop = async () => {
        await page.evaluate(() => {
          const view = document.querySelector('#v3-view');
          const target = document.querySelector('[data-v7m-section="mergeTrainMission"]');
          if (view && target) {
            view.style.scrollBehavior = 'auto';
            view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
            view.style.scrollBehavior = '';
          }
          window.scrollTo(0, 0);
        });
        await sleep(150);
      };
      await scrollSectionTop();
      await shot('desktop-1440-merge-train-view-real-en.png');

      // Refresh button click → exactly one additional real GET.
      let before = uiHits().length;
      await page.locator('#v3-v7mt-refresh').click();
      await waitFor(() => uiHits().length >= before + 1, 'Refresh click request');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-v7mt-view="1"]')) && !document.querySelector('[data-v7mt-refreshing="1"]'), null, { timeout: 15000 });
      await sleep(400);
      assert.equal(uiHits().length, before + 1, 'Refresh click sends exactly one additional mission-view GET');
      assert.equal(missionRequests().length, before + 1);
      const afterClickSnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesBackend(afterClickSnap, view);
      evidence.checks.afterRefreshClick = { requests: uiHits().length, state: afterClickSnap.state };

      // Keyboard Enter on focused Refresh → exactly one more real GET.
      before = uiHits().length;
      await page.locator('#v3-v7mt-refresh').focus();
      await page.keyboard.press('Enter');
      await waitFor(() => uiHits().length >= before + 1, 'keyboard Enter refresh request');
      await page.waitForFunction(() => Boolean(document.querySelector('[data-v7mt-view="1"]')) && !document.querySelector('[data-v7mt-refreshing="1"]'), null, { timeout: 15000 });
      await sleep(400);
      assert.equal(uiHits().length, before + 1, 'keyboard Enter sends exactly one additional mission-view GET');
      assert.equal(missionRequests().length, before + 1);
      const afterEnterSnap = await page.evaluate(SNAPSHOT_FN);
      assertSnapshotMatchesBackend(afterEnterSnap, view);
      evidence.checks.afterEnter = { requests: uiHits().length, state: afterEnterSnap.state };

      // No polling after the explicit reads.
      await sleep(1000);
      assert.equal(uiHits().length, 3, 'no polling: requests stay at 3 after the two explicit refreshes');
      evidence.checks.noPolling.afterExplicitReads = uiHits().length;

      // Response digests: deterministic real responses for the same fixed clock.
      for (const hit of uiHits()) {
        assert.equal(hit.status, 200);
        assert.equal(hit.method, 'GET');
        assert.equal(hit.sameOrigin, true, 'loopback same-origin request');
        assert.equal(hit.hasSessionCookie, true);
        assert.equal(hit.cacheControl, 'no-store');
        assert.equal(hit.query, '');
      }
      assert.equal(new Set(uiHits().map((h) => h.bodySha256)).size, 1, 'all three UI responses have the same digest (deterministic read, no mutation)');
      for (const hit of uiHits().slice(1)) {
        evidence.responseDigests.push({ via: `page GET #${uiHits().indexOf(hit) + 1}`, status: hit.status, bytes: hit.bytes, sha256: hit.bodySha256 });
      }
      assert.equal(new Set(missionRequests().map((r) => r.method)).size, 1);
      assert.equal(missionRequests().every((r) => r.method === 'GET' && r.sameOrigin && r.accept.includes('application/json') && r.search === ''), true);

      // Direct backend probe (outside the page) with the owner cookie: same
      // real route + same response digest as the browser-observed body.
      const cookies = await context.cookies(base);
      const ownerCookie = cookies.find((c) => c.name === 'shall_web_session');
      assert.ok(ownerCookie, 'owner session cookie present after browser sign-in');
      const ownerProbeRes = await fetch(`${base}${W829_VIEW_PATH}`, {
        headers: { cookie: `shall_web_session=${ownerCookie.value}`, accept: 'application/json', 'x-w829-probe': '1' },
      });
      const ownerProbeText = await ownerProbeRes.text();
      assert.equal(ownerProbeRes.status, 200);
      assert.equal(sha256Hex(ownerProbeText), firstHit.bodySha256, 'direct owner probe returns the same real view');
      assert.deepEqual(JSON.parse(ownerProbeText).view, view);
      evidence.backendProbe = { ownerStatus: ownerProbeRes.status, bodySha256: sha256Hex(ownerProbeText), sameAsUiResponse: true };
      await sleep(100);

      // RTL / Arabic via the existing locale switch + explicit Refresh.
      await page.evaluate(() => { document.documentElement.lang = 'ar'; document.documentElement.dir = 'rtl'; });
      before = uiHits().length;
      await page.locator('#v3-v7mt-refresh').click();
      await waitFor(() => uiHits().length >= before + 1, 'RTL refresh request');
      await page.waitForSelector('[data-v7mt-render="1"][lang="ar"][dir="rtl"]', { state: 'attached', timeout: 10000 });
      await sleep(250);
      assert.equal(uiHits().length, before + 1, 'RTL refresh sends exactly one additional mission-view GET');
      const rtlSnap = await page.evaluate(SNAPSHOT_FN);
      assertRtlSnapshotMatchesBackend(rtlSnap, view);
      evidence.checks.rtl = {
        lang: rtlSnap.renderLang, dir: rtlSnap.renderDir, readOnly: rtlSnap.readOnlyBadge,
        state: rtlSnap.state, candidates: rtlSnap.candidates.map((c) => c.id),
      };
      evidence.responseDigests.push({ via: 'page GET #4 (RTL refresh)', status: uiHits().at(-1).status, bytes: uiHits().at(-1).bytes, sha256: uiHits().at(-1).bodySha256 });
      await scrollSectionTop();
      await shot('desktop-1440-merge-train-view-real-rtl-ar.png');

      // Mobile 390×844: no horizontal overflow.
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(300);
      await scrollSectionTop();
      const mobile = await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const card = document.querySelector('#v3-settings-v7-mission');
        const section = document.querySelector('[data-v7m-section="mergeTrainMission"]');
        const block = document.querySelector('[data-v7mt-render="1"]');
        return {
          viewOverflow: view ? view.scrollWidth - view.clientWidth : 0,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          sectionOverflow: section ? section.scrollWidth - section.clientWidth : 0,
          blockOverflow: block ? block.scrollWidth - block.clientWidth : 0,
          cardWidth: card?.getBoundingClientRect().width || 0,
          viewportWidth: window.innerWidth,
        };
      });
      assert.ok(mobile.viewOverflow <= 1, `no mobile #v3-view overflow (${mobile.viewOverflow})`);
      assert.ok(mobile.docOverflow <= 1, `no mobile document overflow (${mobile.docOverflow})`);
      assert.ok(mobile.sectionOverflow <= 1, `no mobile section overflow (${mobile.sectionOverflow})`);
      assert.ok(mobile.blockOverflow <= 1, `no mobile merge-train block overflow (${mobile.blockOverflow})`);
      assert.ok(mobile.cardWidth <= mobile.viewportWidth, 'mission card fits the phone viewport');
      evidence.checks.mobile = mobile;
      await sleep(150);
      await shot('mobile-390-merge-train-view-real-rtl-ar.png');

      // Mutation audit over the entire signed-in observation window.
      const observed = log.requests.slice(observationStart);
      const nonGet = observed.filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method));
      assert.equal(nonGet.length, 0, `zero non-GET requests after sign-in: ${JSON.stringify(nonGet)}`);
      const mergeTrainOther = observed.filter((r) => r.path.startsWith('/api/v1/v7/local-ci/merge-train/') && r.path !== W829_VIEW_PATH);
      assert.equal(mergeTrainOther.length, 0, 'no other merge-train route (mutation or status) was requested');
      const observedCounts = {};
      for (const r of observed) observedCounts[r.path] = (observedCounts[r.path] || 0) + 1;
      evidence.checks.requestAudit = {
        observationStartIndex: observationStart, observedRequests: observed.length,
        nonGetRequests: nonGet.length, otherMergeTrainRequests: mergeTrainOther.length,
        missionViewPageRequests: missionRequests().length,
        missionViewServerHits: uiHits().length,
        perPath: observedCounts,
      };
      evidence.checks.requests = {
        initial: 1, afterRefreshClick: 2, afterEnter: 3, afterRtlRefresh: 4,
        pageMissionView: missionRequests().length, serverMissionViewHits: uiHits().length,
      };
      assert.equal(missionRequests().length, 4);
      assert.equal(uiHits().length, 4, 'one server hit per page mission-view GET (1:1)');
      evidence.checks.noMutationRequests = true;
      evidence.checks.noPageErrors = log.pageErrors.length === 0;
      assert.equal(log.pageErrors.length, 0, `no page errors: ${JSON.stringify(log.pageErrors)}`);

      // Baseline 503 /api/v1/updates/status is pre-existing in a temp runtime.
      const baselineUpdates = log.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
      const unexpectedServer = log.serverErrors.filter((line) => !baselineUpdates.includes(line));
      const baselineConsole = 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)';
      const unexpectedConsole = log.consoleErrors.filter((text) => text !== baselineConsole);
      assert.deepEqual(unexpectedServer, [], `no unexpected server errors: ${JSON.stringify(unexpectedServer)}`);
      assert.deepEqual(unexpectedConsole, [], `no unexpected console errors: ${JSON.stringify(unexpectedConsole)}`);
      assert.ok(log.consoleErrors.length <= baselineUpdates.length, 'console errors only map to baseline updates 503 responses');
      evidence.checks.baselineUpdatesStatus503 = baselineUpdates.length;
      evidence.checks.baselineConsole = log.consoleErrors.length;
      evidence.pageErrors = [...log.pageErrors];
      evidence.consoleErrors = [...log.consoleErrors];
      evidence.serverErrors = [...log.serverErrors];
      evidence.requestFailures = [...log.requestFailures];

      // ── non-owner signed-in session: blocked note before any fetch ──────
      const nonOwner = createNonOwnerSession(runtime);
      const nonOwnerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await nonOwnerContext.addCookies([{
        name: 'shall_web_session', value: nonOwner.token, url: base, httpOnly: true, sameSite: 'Lax',
      }]);
      const nonOwnerPage = await nonOwnerContext.newPage();
      const nonOwnerLog = { requests: [], missionResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(nonOwnerPage, base, nonOwnerLog);
      const nonOwnerHitsBefore = uiHits().length;
      await nonOwnerPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForSelector('#v3-account-button', { timeout: 30000 });
      await nonOwnerPage.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), NON_OWNER_NAME, { timeout: 30000 });
      await nonOwnerPage.locator('#v3-account-gear').click();
      await nonOwnerPage.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
      await nonOwnerPage.waitForSelector('#v3-settings-v7-mission', { state: 'attached', timeout: 30000 });
      await nonOwnerPage.waitForSelector('[data-v7m-owner-only-blocked="1"]', { state: 'attached', timeout: 30000 });
      await sleep(500);
      const nonOwnerDom = await nonOwnerPage.evaluate(() => {
        const body = document.querySelector('#v3-settings-v7-mission-body');
        const card = document.querySelector('#v3-settings-v7-mission');
        return {
          blockedNote: Boolean(body?.querySelector('[data-v7m-owner-only-blocked="1"]')),
          blockedText: (body?.innerText || '').replace(/\s+/g, ' ').trim(),
          mergeTrainSectionRendered: Boolean(card?.querySelector('[data-v7m-section="mergeTrainMission"]')),
          v7mtNodes: card ? card.querySelectorAll('[data-v7mt-view], [data-v7mt-render], [data-v7mt-candidate], [data-v7mt-refresh]').length : -1,
        };
      });
      const nonOwnerMissionViewRequests = nonOwnerLog.requests.filter((r) => r.path === W829_VIEW_PATH).length;
      const nonOwnerHitsAfter = uiHits().length;
      assert.equal(nonOwnerDom.blockedNote, true, 'non-owner sees the owner-only blocked note');
      assert.ok(nonOwnerDom.blockedText.includes('not the instance owner'), 'blocked note says the session is not the instance owner');
      assert.ok(nonOwnerDom.blockedText.includes('no request was sent'), 'blocked note says no request was sent');
      assert.equal(nonOwnerDom.mergeTrainSectionRendered, false, 'no merge-train view state is rendered for a non-owner');
      assert.equal(nonOwnerDom.v7mtNodes, 0, 'no v7mt view nodes are rendered for a non-owner');
      assert.equal(nonOwnerMissionViewRequests, 0, 'non-owner session sends zero mission-view GETs');
      assert.equal(nonOwnerHitsAfter, nonOwnerHitsBefore, 'non-owner session adds zero server mission-view hits');
      if (screenshotDir) {
        await nonOwnerPage.locator('#v3-settings-v7-mission').scrollIntoViewIfNeeded();
        await sleep(120);
        const p = join(screenshotDir, 'desktop-1440-merge-train-non-owner-blocked.png');
        await nonOwnerPage.screenshot({ path: p });
        evidence.screenshots.push('desktop-1440-merge-train-non-owner-blocked.png');
        evidence.screenshotDigests['desktop-1440-merge-train-non-owner-blocked.png'] = sha256Hex(await (await import('node:fs/promises')).readFile(p));
      }
      await nonOwnerContext.close();

      // Direct backend probes for the negative auth evidence (real route).
      const nonOwnerProbe = await fetch(`${base}${W829_VIEW_PATH}`, {
        headers: { cookie: nonOwner.cookie, accept: 'application/json', 'x-w829-probe': '1' },
      });
      const nonOwnerProbeBody = await nonOwnerProbe.json();
      assert.equal(nonOwnerProbe.status, 403, 'signed-in non-owner route answer is 403');
      assert.equal(nonOwnerProbeBody.code, 'authz/route-not-wired');
      const noCookieProbe = await fetch(`${base}${W829_VIEW_PATH}`, { headers: { accept: 'application/json', 'x-w829-probe': '1' } });
      const noCookieProbeBody = await noCookieProbe.json();
      assert.equal(noCookieProbe.status, 401, 'signed-out route answer is 401');
      assert.equal(noCookieProbeBody.code, 'auth/not-signed-in');

      // ── signed-out browser context: sign-in landing, no mission-view GET ─
      const signedOutContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const signedOutPage = await signedOutContext.newPage();
      const signedOutLog = { requests: [], missionResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(signedOutPage, base, signedOutLog);
      await signedOutPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await signedOutPage.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await sleep(300);
      const signedOutUiRequests = signedOutLog.requests.filter((r) => r.path === W829_VIEW_PATH).length;
      assert.equal(signedOutUiRequests, 0, 'signed-out landing sends zero mission-view GETs');
      await signedOutContext.close();

      evidence.authGate = {
        owner: { signedIn: true, isInstanceOwner: true, uiMissionViewRequests: 1, serverHits: 1, status: 200, directProbeStatus: 200 },
        nonOwner: {
          signedIn: true, isInstanceOwner: false, blockedNote: nonOwnerDom.blockedNote,
          blockedText: nonOwnerDom.blockedText, v7mtNodes: nonOwnerDom.v7mtNodes,
          uiMissionViewRequests: nonOwnerMissionViewRequests,
          serverMissionViewHitsDuringNonOwnerSession: nonOwnerHitsAfter - nonOwnerHitsBefore,
          directProbeStatus: nonOwnerProbe.status, directProbeCode: nonOwnerProbeBody.code,
          allRequests: nonOwnerLog.requests.length,
        },
        signedOut: {
          signInLandingVisible: true, uiMissionViewRequests: signedOutUiRequests,
          directProbeStatus: noCookieProbe.status, directProbeCode: noCookieProbeBody.code,
        },
      };

      evidence.requests.pageMissionView = missionRequests().map((r) => ({ method: r.method, path: r.path, sameOrigin: r.sameOrigin, accept: r.accept, search: r.search }));
      evidence.requests.serverHits = serverHits.map((h) => ({
        at: h.at, method: h.method, path: h.path, query: h.query, sameOrigin: h.sameOrigin,
        hasSessionCookie: h.hasSessionCookie, accept: h.accept, probe: h.probe,
        status: h.status, cacheControl: h.cacheControl, contentType: h.contentType,
        bytes: h.bytes, bodySha256: h.bodySha256, envelopeOk: h.envelopeOk,
      }));
      evidence.requests.nonOwner = { total: nonOwnerLog.requests.length, missionView: nonOwnerMissionViewRequests };
      evidence.requests.signedOutTotal = signedOutLog.requests.length;
      evidence.requestSecrets = { sentinelInResponse: false, sentinelInDom: docSecret };
      assert.equal(JSON.stringify(evidence).includes(W829_SECRET_SENTINEL), false, 'evidence JSON never contains the sentinel');
      evidence.ok = true;
    });
  } catch (error) {
    evidence.error = error?.message || String(error);
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    if (evidencePath && capturedEnvelope) {
      try {
        const viewPath = join(dirname(evidencePath), 'backend-view.json');
        mkdirSync(dirname(viewPath), { recursive: true });
        writeFileSync(viewPath, `${JSON.stringify(capturedEnvelope, null, 2)}\n`);
      } catch { /* best effort */ }
    }
    writeEvidence();
  }
});

// ───────────────────────────────────────────────────────────────────────────
// 2. Negative control (separate runtime + separate evidence file): if the real
//    backend route is absent/404 the main evidence assertions cannot pass.
//    This is a server-level 404 in a fresh runtime (no Playwright route); the
//    main evidence run above installs no wrapper and asserts status 200.
// ───────────────────────────────────────────────────────────────────────────

test('W829 negative control: with the mission-view route answering 404 in a separate runtime, the UI degrades honestly and the main "ready" assertions fail', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const negativeEvidencePath = NEGATIVE_EVIDENCE_RAW ? resolve(process.cwd(), NEGATIVE_EVIDENCE_RAW) : null;
  const now = Date.now();
  const evidence = {
    kind: 'w829-merge-train-mission-ui-real-live-negative-control',
    startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W829_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W829_HEAD || gitLine(['rev-parse', 'HEAD']),
    negativeControl: true,
    mode: 'local-only; separate temp runtime; server-level 404 for GET mission-view (no Playwright route); main evidence unaffected',
    note: 'Proves the main evidence run would genuinely fail if the real W826 route were absent/404: the UI shows the 404 unsupported notice, no view fields render, and the main "state ready / data rendered" assertions cannot hold.',
    route: W829_VIEW_PATH,
    requests: [], responseDigest: null, checks: {}, pageErrors: [], consoleErrors: [], serverErrors: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!negativeEvidencePath) return;
    mkdirSync(dirname(negativeEvidencePath), { recursive: true });
    writeFileSync(negativeEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  try {
    await withLiveStack({ now, label: 'negative-control', missionView404: true }, async ({ runtime, base, port, serverHits }) => {
      evidence.runtime = { db: 'temp file SQLite (w829-live.db)', dataDir: 'fresh temp dir', port };
      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = { requests: [], missionResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
      attachPageObservers(page, base, log);

      await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await page.locator('[data-auth-action="signin"]').click();
      await page.waitForFunction(() => {
        const u = new URL(location.href);
        return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
      }, null, { timeout: 30000 });
      await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });

      await page.locator('#v3-account-gear').click();
      await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
      await page.waitForSelector('#v3-settings-v7-mission', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('[data-v7m-error="mergeTrainMission"]', { state: 'attached', timeout: 30000 });
      await sleep(500);

      const snap = await page.evaluate(SNAPSHOT_FN);
      const hits = serverHits.filter((h) => !h.probe);
      assert.equal(hits.length, 1, 'one mission-view GET reached the server boundary');
      assert.equal(hits[0].status, 404, 'server boundary returned the simulated 404');
      assert.equal(log.requests.filter((r) => r.path === W829_VIEW_PATH).length, 1);

      assert.equal(snap.viewPresent, false, 'no view header rendered on 404');
      assert.equal(snap.renderPresent, false, 'no view fields rendered on 404');
      assert.equal(snap.unavailable, false);
      assert.equal(snap.sectionError, true, 'merge-train section shows its own error box');
      assert.equal(snap.errorKind, 'unsupported');
      assert.equal(snap.errorStatus, '404');
      assert.ok(snap.errorText.includes('not supported by this runtime (404)'), `404 error text: ${snap.errorText}`);
      assert.equal(snap.sectionText.includes('cand_w829_merged'), false, 'no seeded candidate state leaks on 404');
      assert.equal(snap.sectionText.includes('mtpend_w829'), false, 'no seeded seal state leaks on 404');
      assert.equal(snap.state, null, 'the main assertion state===ready cannot hold: no state is rendered');

      evidence.checks = {
        uiMissionViewRequests: 1, serverHits: hits.length, serverStatus: hits[0].status,
        viewPresent: snap.viewPresent, renderPresent: snap.renderPresent,
        sectionError: snap.sectionError, errorKind: snap.errorKind, errorStatus: snap.errorStatus,
        errorText: snap.errorText,
        mainStateReadyAssertionHolds: snap.state === 'ready',
        mainReadyAssertionWouldFail: snap.state !== 'ready' && !snap.viewPresent,
        pageErrors: log.pageErrors.length,
      };
      assert.equal(snap.state === 'ready', false, 'the main "state ready" assertion fails under 404');
      assert.equal(log.pageErrors.length, 0, `no page errors: ${JSON.stringify(log.pageErrors)}`);
      evidence.pageErrors = [...log.pageErrors];
      evidence.consoleErrors = [...log.consoleErrors];
      evidence.serverErrors = [...log.serverErrors];
      evidence.requests = log.requests.filter((r) => r.path === W829_VIEW_PATH || r.path.startsWith('/api/v1/v7/local-ci/merge-train/'));
      evidence.responseDigest = { status: hits[0].status, bodySha256: null, note: 'server-level 404 wrapper; no JSON view body' };

      if (screenshotDir) {
        await page.locator('#v3-settings-v7-mission').scrollIntoViewIfNeeded();
        await sleep(120);
        const name = 'desktop-1440-merge-train-negative-control-404.png';
        const path = join(screenshotDir, name);
        await page.screenshot({ path });
        evidence.screenshots = [name];
        evidence.screenshotDigests = {
          [name]: sha256Hex(await (await import('node:fs/promises')).readFile(path)),
        };
      }
      evidence.ok = true;
    });
  } catch (error) {
    evidence.error = error?.message || String(error);
    throw error;
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    writeEvidence();
  }
});
