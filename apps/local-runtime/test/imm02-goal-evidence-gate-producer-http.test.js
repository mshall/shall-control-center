// IMM-02 — owner-only goal evidence-gate / dossier producer routes over HTTP.
//
// REAL createApp (temp SQLite through all migrations) + the gated loopback test
// IdP (owner session + a real signed-in non-owner). Synthetic data only: no
// network, credentials, spend or owner data. Proves: owner-only access, session
// actor derivation (no body actor), strict body validation without raw echo,
// independent-reviewer refusal, immutable revision binding and the sealed
// plan/dossier/verdict responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { digestEvidenceRecord } from '../../../packages/shall-product/src/evidenceGate.js';
import { goalEvidenceCriterionId } from '../../../packages/shall-product/src/goalEvidenceGate.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w784-owner', email: 'w784-owner@example.invalid', email_verified: true,
  name: 'W784 Owner', picture: 'https://example.invalid/w784-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w784-second', email: 'w784-second@example.invalid', email_verified: true,
  name: 'W784 Second', picture: 'https://example.invalid/w784-second.png',
});
const CLIENT_ID = '1234567890-w784test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w784', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43184/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
});
const GATE_PATH = (id) => `/api/v1/goals/${id}/evidence-gate/produce`;
const DOSSIER_PATH = (id) => `/api/v1/goals/${id}/dossier/produce`;
const SENTINEL = 'W784_SENTINEL_MUST_NOT_BE_ECHOED';
const REVIEWER_ID = 'u_w784_reviewer';
const REVISION_HASH_1 = 'w784-revision-content-hash-1';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function clientFor(app, cookie) {
  const call = async (method, path, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call, get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function signIn(app, { params = {}, linkCookie } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  if (linkCookie) for (const [name, value] of Object.entries(linkCookie)) url.searchParams.set(name, value);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w784-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w784-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w784-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime with the gated loopback IdP, a verified owner session and
 * a signed-in non-owner account that is a member of the owner's organisation
 * with the highest workspace role (so the central goal write gate lets it
 * through and the producer route's own owner-only re-check is what denies it).
 */
async function withRuntime(run) {
  const saved = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);
    dir = mkdtempSync(join(tmpdir(), 'shall-w784-producer-'));
    runtime = createApp({ dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false, authTestIdp: provider, v7HostResourceFacts: () => ({}) });
    const { app, db, bootstrap } = runtime;
    // A distinct existing active user for reviewer identity binding (never signs in).
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, 'W784 Reviewer', 'engineer', 'active')")
      .run(REVIEWER_ID, bootstrap.tenantId, 'w784-reviewer@example.invalid');
    // Real signed-in non-owner: same organisation, high membership role, so it
    // can reach the goal write gate; still NOT the instance owner.
    const nonOwnerId = 'u_w784_second';
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, 'W784 Second', 'org_owner', 'active')")
      .run(nonOwnerId, bootstrap.tenantId, SECOND_USER.email);
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?, ?, ?)').run(bootstrap.orgId, nonOwnerId, 'org_owner');
    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: nonOwnerId });
    const owner = await signIn(app);
    const second = await signIn(app, { params: { test_user: '1' } });
    return await run({
      runtime, app, db, bootstrap, dir,
      ownerApi: clientFor(app, owner.cookie),
      secondApi: clientFor(app, second.cookie),
      anonApi: clientFor(app, null),
      ownerId: bootstrap.owner.id, nonOwnerId,
    });
  } finally {
    if (runtime) {
      try { runtime.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
      try { runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* best effort */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  }
}

function timings() {
  const t0 = Date.now();
  return { sealedAt: t0 - 180_000, dispatchAt: t0 - 120_000, observedAt: t0 - 90_000, reviewedAt: t0 - 60_000 };
}

function makeGoal(runtime) {
  const goal = runtime.goals.create({
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    title: 'W784 owner evidence gate producer goal', objective: 'Produce a sealed evidence gate over HTTP',
    acceptanceCriteria: [
      { id: 'crit_a', text: 'Criterion A passes', weight: 1 },
      { id: 'crit_b', text: 'Criterion B passes', weight: 1 },
    ],
  });
  return goal;
}

function bindingFor() {
  return {
    sourceDigest: 'sha256:w784-candidate-source-a',
    dependencies: [{ name: 'node', version: '24.15.0' }],
    model: { name: 'fixture-model', version: '1' },
    dataset: { name: 'synthetic', version: '1' },
    policy: { name: 'w784-policy', version: '1' },
    build: { id: 'w784-build' },
    environment: { os: 'synthetic', arch: 'temp' },
  };
}

function produceBody(goal, t, overrides = {}) {
  const source = 'sha256:w784-candidate-source-a';
  const b = bindingFor();
  const evidence = ['crit_a', 'crit_b'].map((id) => ({
    id: `ev-${id}`, criterionId: goalEvidenceCriterionId(id), implementerId: 'worker-w784',
    outcome: 'passed', observedAt: t.observedAt, binding: b,
    test: { command: `test ${id === 'crit_a' ? 'a' : 'b'}`, version: '1' },
    metrics: { passRate: 1 }, integrated: true, integrationId: 'w784-release-int',
  }));
  const reviews = evidence.map((record) => ({
    id: `review-${record.id}`, reviewerId: REVIEWER_ID, criterionId: record.criterionId,
    evidenceId: record.id, evidenceDigest: digestEvidenceRecord(record), candidateDigest: source,
    verdict: 'approved', reviewedAt: t.reviewedAt,
  }));
  return {
    expectedRevision: goal.revision.number,
    sealedAt: t.sealedAt,
    planInput: {
      dispatchAt: t.dispatchAt, maxAgeMs: 60 * 60 * 1000, requiredDomains: ['correctness'],
      declaredChangedFiles: ['src/a.js'],
      criteria: [
        { id: 'crit_a', title: 'Criterion A', domain: 'correctness', risk: 'high', threshold: { metric: 'passRate', comparator: 'gte', value: 1 }, test: { command: 'test a', version: '1' } },
        { id: 'crit_b', title: 'Criterion B', domain: 'correctness', risk: 'high', threshold: { metric: 'passRate', comparator: 'gte', value: 1 }, test: { command: 'test b', version: '1' } },
      ],
    },
    candidate: { id: 'w784-candidate-a', sourceDigest: source, integrated: true, integrationId: 'w784-release-int', actualChangedFiles: ['src/a.js'] },
    currentBinding: b,
    evidence,
    reviews,
    waivers: [],
    ...overrides,
  };
}

function bundlePresent(db, goalId) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`goal.evidenceGate.v1.${goalId}`);
  return Boolean(row && row.value_json && row.value_json.includes('shall.goalEvidenceGate.bundle.v1'));
}

test('W784 producer HTTP auth: signed-out 401, signed-in non-owner 403, owner 200 and seals the gate; non-owner cannot produce', async () => {
  await withRuntime(async ({ runtime, app, db, ownerApi, secondApi, anonApi, ownerId }) => {
    const goal = makeGoal(runtime);
    const body = produceBody(goal, timings());

    const anon = await anonApi.post(GATE_PATH(goal.id), body);
    assert.equal(anon.status, 401, anon.text);
    assert.equal('plan' in (anon.body ?? {}), false);
    assert.equal(bundlePresent(db, goal.id), false, 'signed-out caller wrote nothing');

    const denied = await secondApi.post(GATE_PATH(goal.id), body);
    assert.equal(denied.status, 403, denied.text);
    assert.equal(denied.body.code, 'goals/evidence-gate-owner-only', 'the route-level owner-only re-check denies a signed-in non-owner');
    assert.equal(denied.text.includes('"plan"'), false);
    assert.equal(bundlePresent(db, goal.id), false, 'non-owner wrote nothing');

    const deniedDossier = await secondApi.post(DOSSIER_PATH(goal.id), { expectedRevision: goal.revision.number });
    assert.equal(deniedDossier.status, 403, deniedDossier.text);
    assert.equal(deniedDossier.body.code, 'goals/evidence-gate-owner-only');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(`goal.evidenceDossier.v1.${goal.id}`).c, 0);

    const owner = await ownerApi.post(GATE_PATH(goal.id), body);
    assert.equal(owner.status, 200, owner.text);
    assert.equal(owner.body.goalId, goal.id);
    assert.equal(owner.body.goalRevision, goal.revision.number);
    assert.equal(owner.body.goalContentHash, goal.revision.contentHash);
    assert.equal(owner.body.verdict, 'pass');
    assert.ok(owner.body.plan && typeof owner.body.plan === 'object');
    assert.ok(owner.body.plan.planDigest);
    assert.equal(owner.body.report.verdict, 'pass');
    assert.ok(owner.body.bundle && owner.body.bundle.goalId === goal.id);
    assert.equal(owner.body.persisted.key, `goal.evidenceGate.v1.${goal.id}`);
    assert.equal(owner.body.producedBy, ownerId, 'actor is the verified session principal');
    assert.equal(bundlePresent(db, goal.id), true);

    // A revision bump makes the sealed bundle stale for the new revision.
    const revised = runtime.goals.revise({
      goalId: goal.id, actorId: ownerId, expectedRevision: goal.revision.number,
      changes: { title: 'W784 revised owner evidence gate producer goal' }, summary: 'w784 revision bump',
    });
    {
      assert.equal(revised.revision.number, goal.revision.number + 1);
      const staleProduce = await ownerApi.post(GATE_PATH(goal.id), { ...body, expectedRevision: goal.revision.number });
      assert.equal(staleProduce.status, 409, staleProduce.text);
      assert.equal(staleProduce.body.code, 'goals/evidence-gate-stale');

      const staleDossier = await ownerApi.post(DOSSIER_PATH(goal.id), { expectedRevision: revised.revision.number });
      assert.equal(staleDossier.status, 409, staleDossier.text);
      assert.equal(staleDossier.body.code, 'goals/evidence-gate-stale', 'bundle bound to the old content hash is stale');
      assert.match(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('goal.evidenceGate.v1.' + goal.id).value_json, new RegExp(goal.revision.contentHash));
    }
  });
});

test('W784 producer HTTP strict body and independent reviewer: fixed errors, no raw secret echo, body actor cannot spoof the session', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, ownerId }) => {
    const goal = makeGoal(runtime);
    const t = timings();
    const body = produceBody(goal, t);
    const before = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`goal.evidenceGate.v1.${goal.id}`)?.value_json ?? null;

    // Unknown top-level field carrying a secret: fixed 400, raw value never echoed.
    const unknown = await ownerApi.post(GATE_PATH(goal.id), { ...body, actorId: SENTINEL });
    assert.equal(unknown.status, 400, unknown.text);
    assert.equal(unknown.body.code, 'goals/evidence-gate-invalid-body-field');
    assert.equal(unknown.text.includes(SENTINEL), false, 'no raw request value echo');
    assert.equal(JSON.stringify(unknown.body).includes('actorId'), false);

    const ownerField = await ownerApi.post(GATE_PATH(goal.id), { ...body, ownerUserId: ownerId });
    assert.equal(ownerField.status, 400);
    assert.equal(ownerField.body.code, 'goals/evidence-gate-invalid-body-field');

    // Malformed top-level values are fixed 400 errors and echo nothing.
    const malformed = await ownerApi.post(GATE_PATH(goal.id), { ...body, expectedRevision: '1' });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, 'goals/evidence-gate-invalid-body-field');

    // Invalid nested evidenceGate input carrying a sentinel: fixed 400, no echo.
    const badPlan = produceBody(goal, t, {
      planInput: { ...body.planInput, criteria: [{ ...body.planInput.criteria[0], title: SENTINEL }, body.planInput.criteria[1]] },
    });
    badPlan.planInput.criteria[0].domain = 'not-a-domain';
    const invalid = await ownerApi.post(GATE_PATH(goal.id), badPlan);
    assert.equal(invalid.status, 400, invalid.text);
    assert.equal(invalid.body.code, 'goals/evidence-gate-invalid');
    assert.equal(invalid.text.includes(SENTINEL), false, 'nested invalid input value never echoed');

    // Owner cannot name itself as the independent reviewer.
    const selfReview = produceBody(goal, t);
    selfReview.reviews = selfReview.reviews.map((review) => ({ ...review, reviewerId: ownerId }));
    const self = await ownerApi.post(GATE_PATH(goal.id), selfReview);
    assert.equal(self.status, 403, self.text);
    assert.equal(self.body.code, 'goals/evidence-gate-reviewer-not-independent');
    assert.equal(self.text.includes('reviewerId'), false);

    // Owner cannot reuse an implementer identity as the reviewer either.
    const implementerReview = produceBody(goal, t);
    implementerReview.reviews = implementerReview.reviews.map((review) => ({ ...review, reviewerId: 'WORKER-W784' }));
    const impl = await ownerApi.post(GATE_PATH(goal.id), implementerReview);
    assert.equal(impl.status, 403, impl.text);
    assert.equal(impl.body.code, 'goals/evidence-gate-reviewer-not-independent');

    // A reviewer identity that does not resolve to an existing active user is refused.
    const unknownReviewer = produceBody(goal, t);
    unknownReviewer.reviews = unknownReviewer.reviews.map((review) => ({ ...review, reviewerId: `ghost-${SENTINEL}` }));
    const ghost = await ownerApi.post(GATE_PATH(goal.id), unknownReviewer);
    assert.equal(ghost.status, 400, ghost.text);
    assert.equal(ghost.body.code, 'goals/evidence-gate-reviewer-unknown');
    assert.equal(ghost.text.includes(SENTINEL), false);

    // None of the refused attempts persisted a bundle.
    assert.equal(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`goal.evidenceGate.v1.${goal.id}`)?.value_json ?? null, before);

    // Dossier before any sealed bundle: fixed 409 required.
    const noBundle = await ownerApi.post(DOSSIER_PATH(goal.id), { expectedRevision: goal.revision.number });
    assert.equal(noBundle.status, 409, noBundle.text);
    assert.equal(noBundle.body.code, 'goals/evidence-gate-required');
  });
});

test('W784 producer HTTP dossier: after the owner seals a passing bundle the dossier route returns the sealed plan/report/verdict and never fabricates an attestation', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, ownerId }) => {
    const goal = makeGoal(runtime);
    const body = produceBody(goal, timings());
    const produced = await ownerApi.post(GATE_PATH(goal.id), body);
    assert.equal(produced.status, 200, produced.text);
    assert.equal(produced.body.verdict, 'pass');

    const dossier = await ownerApi.post(DOSSIER_PATH(goal.id), { expectedRevision: goal.revision.number });
    assert.equal(dossier.status, 200, dossier.text);
    assert.equal(dossier.body.goalId, goal.id);
    assert.equal(dossier.body.goalRevision, goal.revision.number);
    assert.equal(dossier.body.goalContentHash, goal.revision.contentHash);
    assert.equal(dossier.body.gateVerdict, 'pass');
    assert.ok(dossier.body.plan && typeof dossier.body.plan === 'object');
    assert.ok(dossier.body.plan.dossierId);
    assert.ok(dossier.body.report && typeof dossier.body.report === 'object');
    assert.equal(typeof dossier.body.verdict, 'string');
    assert.equal(dossier.body.verdict, 'NO-GO', 'no attestations supplied -> honest NO-GO (never invented)');
    assert.equal(dossier.body.reportVerified, true);
    assert.equal(dossier.body.dossier.goalId, goal.id);
    assert.equal(dossier.body.dossier.gatePlanDigest, produced.body.plan.planDigest);
    assert.equal(dossier.body.producedBy, ownerId);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(`goal.evidenceDossier.v1.${goal.id}`).c, 1,
      'the dossier artifact is persisted in the existing KV row');

    // Expected revision mismatch on the dossier route is a fixed 409 stale.
    const stale = await ownerApi.post(DOSSIER_PATH(goal.id), { expectedRevision: goal.revision.number + 99 });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(stale.body.code, 'goals/evidence-gate-stale');
    assert.equal(stale.text.includes(SENTINEL), false);
  });
});
