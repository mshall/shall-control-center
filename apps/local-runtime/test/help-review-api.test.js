// WIRE-HELP-REVIEW-OWNER-API (w838) — owner-only Help human-review HTTP API.
//
// Synthetic, local-only: temp copies of the Help source + review store, a
// loopback test IdP / DB-minted sessions, in-memory SQLite, fixed injected
// clock. The real docs/help/shall-help.v1.json and
// docs/help/review/help-review-state.v1.json are NEVER written here (and the
// after() hook asserts their bytes are unchanged and the real store still has
// 0 decisions / 18 pending critical articles).
//
// Proves the route contract in apps/local-runtime/src/helpReviewApi.js:
//   * GET is owner-only, read-only, no-store, strict-query and metadata-only;
//   * POST decision requires humanAttestation === true (boolean) from a named,
//     non-placeholder human; writes only the configured store via the existing
//     recordDecision/recordComment + atomic rename; never edits the Help
//     source; helpGate.ready stays false and source.reviewed stays false;
//   * every refused body (unknown field, wrong type, bad decision, placeholder
//     reviewer, bad article, oversize, malformed JSON, wrong content-type,
//     stale expectedArticleDigest) leaves the store byte-identical;
//   * a changed article makes the previous approval stale; a fresh decision
//     binds the new digest;
//   * two concurrent decisions are serialized and both persist;
//   * missing/invalid/read-only stores answer fixed 503 storage-unavailable
//     with no fallback, and an unreadable Help source answers 503;
//   * the central auth gate answers signed-out 401, non-owner 403 and owner
//     200; same-origin/cross-site POST fences behave like adjacent routes.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import {
  HELP_REVIEW_API_SCHEMA,
  HELP_REVIEW_BASE_PATH,
  HELP_REVIEW_COMMENTS_PATH,
  HELP_REVIEW_DECISIONS_PATH,
  HELP_REVIEW_BODY_MAX_BYTES,
  resolveHelpReviewPaths,
} from '../src/helpReviewApi.js';
import { articleDigest, loadHelpSource, loadReviewStore } from '../../../scripts/help-review.mjs';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const STORE_PATH = path.join(REPO_ROOT, 'docs/help/review/help-review-state.v1.json');
const README_PATH = path.join(REPO_ROOT, 'docs/help/review/README.md');
const REAL_SOURCE_BYTES = readFileSync(SOURCE_PATH);
const REAL_STORE_BYTES = readFileSync(STORE_PATH);
const REAL_STORE_SHA256 = createHash('sha256').update(REAL_STORE_BYTES).digest('hex');
const REAL_SOURCE_SHA256 = createHash('sha256').update(REAL_SOURCE_BYTES).digest('hex');
const T0 = Date.parse('2026-12-26T05:00:00.000Z');
const IDP_CLIENT_ID = '1234567890-w838review.apps.googleusercontent.com';
const IDP_CLIENT_SECRET = 'w838-review-test-only-client-secret';
const IDP_REDIRECT_URI = 'http://127.0.0.1:43776/api/v1/auth/google/callback';
const IDP_ISSUER = 'https://accounts.google.com';
const IDP_OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-8381', email: 'w838-owner-review@example.invalid', email_verified: true,
  name: 'W838 Owner Reviewer', picture: 'https://example.invalid/w838-owner.png',
});
const IDP_SECOND_USER = Object.freeze({
  sub: 'google-sub-second-8382', email: 'w838-second-review@example.invalid', email_verified: true,
  name: 'W838 Second Reviewer', picture: 'https://example.invalid/w838-second.png',
});
const iso = (ms) => new Date(ms).toISOString();

const ENV_KEYS = Object.freeze([
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
  'SHALL_HELP_REVIEW_STORE',
]);
const GOOGLE_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: '1234567890-w838help.apps.googleusercontent.com',
  SHALL_GOOGLE_CLIENT_SECRET: 'w838-help-review-test-only-secret',
  SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43238/api/v1/auth/google/callback',
});

async function withEnv(overrides, run) {
  const keys = [...new Set([...ENV_KEYS, ...Object.keys(overrides)])];
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  try {
    for (const key of keys) {
      const value = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function tempFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'w838-help-review-'));
  const source = path.join(dir, 'shall-help.v1.json');
  const store = path.join(dir, 'help-review-state.v1.json');
  copyFileSync(SOURCE_PATH, source);
  copyFileSync(STORE_PATH, store);
  return {
    dir, source, store,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createRuntime(fixture, extra = {}) {
  const state = { now: T0 };
  const runtime = createApp({
    dbPath: ':memory:', autoStartScheduler: false,
    pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    helpSourcePath: fixture.source,
    helpReviewStorePath: fixture.store,
    v7Now: () => state.now,
    ...extra,
  });
  return { runtime, state };
}

async function call(app, method, urlPath, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    if (!Object.keys(init.headers).some((key) => key.toLowerCase() === 'content-type')) {
      init.headers['content-type'] = 'application/json';
    }
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${urlPath}`, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, text, headers: res.headers };
}

function readStoreFile(storePath) {
  return JSON.parse(readFileSync(storePath, 'utf8'));
}

function decisionBody(overrides = {}) {
  return {
    articleId: 'emergency-stop', decision: 'approve', reviewer: 'A Named Human',
    humanAttestation: true, ...overrides,
  };
}

function ownerCookie(runtime) {
  return `shall_web_session=${runtime.accountMigration.createSessionForUser({ userId: runtime.bootstrap.owner.id }).token}`;
}

function addNonOwner(runtime) {
  const owner = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const membership = runtime.db.prepare('SELECT org_id FROM org_members WHERE user_id = ? ORDER BY org_id LIMIT 1')
    .get(runtime.bootstrap.owner.id);
  assert.ok(owner && membership, 'bootstrap owner tenant/org fixture must exist');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w838_other', owner.tenant_id, 'w838-other@example.invalid', 'W838 Other User', 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(membership.org_id, 'u_w838_other', 'engineer');
  runtime.accountMigration.ensureAccountForUser('u_w838_other');
  return { cookie: `shall_web_session=${runtime.accountMigration.createSessionForUser({ userId: 'u_w838_other' }).token}` };
}


async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: IDP_CLIENT_ID, redirectUri: IDP_REDIRECT_URI, clientSecret: IDP_CLIENT_SECRET,
      users: [IDP_OWNER_USER, IDP_SECOND_USER], issuer: IDP_ISSUER,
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

async function signInWithIdp(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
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
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdpIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w838-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: IDP_ISSUER, subject, idempotencyKey: `w838-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w838-test-verified-identity' },
  });
}

function createSecondIdpAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w838_second';
  const userId = 'u_w838_second_owner';
  const workspaceId = 'w_w838_second';
  const projectId = 'p_w838_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W838 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w838-second@example.invalid', 'W838 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W838 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W838 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// The real repo review store and Help source are read-only fixtures for this
// suite. Assert AFTER all tests that no test wrote them.
after(() => {
  const afterStore = readFileSync(STORE_PATH);
  const afterSource = readFileSync(SOURCE_PATH);
  assert.equal(createHash('sha256').update(afterStore).digest('hex'), REAL_STORE_SHA256,
    'real docs/help/review/help-review-state.v1.json must stay byte-identical after the suite');
  assert.equal(createHash('sha256').update(afterSource).digest('hex'), REAL_SOURCE_SHA256,
    'real docs/help/shall-help.v1.json must stay byte-identical after the suite');
  const realStore = JSON.parse(afterStore.toString('utf8'));
  const decided = Object.values(realStore.articles).filter((entry) => entry.decision !== null).length;
  assert.equal(decided, 0, 'real review store must keep 0 decisions');
  assert.equal(realStore.events.length, 0, 'real review store must keep 0 events');
  assert.equal(realStore.schema, 'shall.help.review-state.v1');
  const realCritical = Object.entries(realStore.articles).filter(([, entry]) => entry.criticalSafety === true);
  assert.equal(realCritical.length, 18);
  assert.equal(realCritical.filter(([, entry]) => entry.decision === null).length, 18,
    'real review store must keep all 18 critical articles pending');
  assert.equal(JSON.parse(afterSource.toString('utf8')).reviewed, false, 'real Help source keeps reviewed:false');
});

// ---------------------------------------------------------------------------
// 1. Read-only GET: metadata, strict query, no-store, GET-only, no writes.
// ---------------------------------------------------------------------------

test('W838 GET review: owner read is metadata-only/no-store, honest unreviewed gate, strict query and GET-only', async () => {
  await withEnv({}, async () => {
    const fixture = tempFixture();
    const { runtime } = createRuntime(fixture);
    try {
      const before = readFileSync(fixture.store, 'utf8');
      const res = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
      assert.equal(res.status, 200, res.text.slice(0, 400));
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.data.schema, HELP_REVIEW_API_SCHEMA);
      assert.equal(res.data.ok, true);
      assert.equal(res.data.readOnly, true);
      assert.equal(res.data.mutation, null);
      assert.equal(res.data.asOf, iso(T0));
      assert.deepEqual(res.data.humanReview.critical, {
        total: 18, approved: 0, rejected: 0, changesRequested: 0, stale: 0, pending: 18, remaining: 18, reviewed: 0,
      });
      assert.equal(res.data.humanReview.all.total, 30);
      assert.equal(res.data.humanReview.all.pending, 30);
      assert.equal(res.data.humanReview.allCriticalApproved, false);
      assert.equal(res.data.articles.length, 18);
      assert.equal(res.data.otherArticles.length, 12);
      assert.equal(res.data.nextArticleId, 'emergency-stop');
      assert.equal(res.data.reviewerOrder.length, 18);
      assert.equal(res.data.reviewerOrder[0], 'emergency-stop');
      assert.equal(res.data.events.count, 0);
      assert.equal(res.data.events.lastSeq, 0);
      assert.equal(res.data.helpSource.reviewed, false);
      assert.equal(res.data.helpSource.sourceStatus, 'baseline-authored-unreviewed');
      assert.equal(res.data.helpSource.version, '1.4.6');
      assert.equal(res.data.helpSource.sha256, createHash('sha256').update(readFileSync(fixture.source)).digest('hex'));
      assert.match(res.data.helpSource.semanticHash, /^[0-9a-f]{64}$/);
      assert.equal(res.data.helpSource.articleCount, 30);
      assert.equal(res.data.helpSource.criticalCount, 18);
      assert.equal(res.data.helpSource.path, fixture.source);
      assert.equal(res.data.helpGate.ready, false);
      assert.equal(res.data.helpGate.sourceReviewed, false);
      assert.equal(res.data.policy.humanAttestationRequired, true);
      assert.equal(res.data.policy.decisionRequiresHumanFlag, true);
      assert.equal(res.data.policy.doesNotMutateHelpSource, true);
      assert.equal(res.data.store.path, fixture.store);
      assert.equal(res.data.store.writable, true);
      // Metadata only: no full Help article content in the queue rows.
      for (const row of res.data.articles) {
        assert.equal(Object.prototype.hasOwnProperty.call(row, 'locales'), false, 'queue rows must not carry article content');
        assert.equal(row.status, 'pending');
      }
      assert.ok(res.text.length < 200_000, 'the queue response stays bounded metadata');

      // Optional strict articleId detail carries the digest, decision and comment thread.
      const detail = await call(runtime.app, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`);
      assert.equal(detail.status, 200);
      assert.equal(detail.headers.get('cache-control'), 'no-store');
      assert.equal(detail.data.article.id, 'emergency-stop');
      assert.equal(detail.data.article.status, 'pending');
      assert.equal(detail.data.article.decision, null);
      assert.deepEqual(detail.data.article.commentThread, []);
      assert.equal(detail.data.article.articleDigest, articleDigest(loadHelpSource(fixture.source).source.articles.find((a) => a.id === 'emergency-stop')));
      assert.equal(detail.data.articles.length, 18, 'summary queue stays available');

      // A non-critical article is also readable by id.
      const otherDetail = await call(runtime.app, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=launch-close-quit`);
      assert.equal(otherDetail.status, 200);
      assert.equal(otherDetail.data.article.id, 'launch-close-quit');
      assert.equal(otherDetail.data.article.criticalSafety, false);

      // Strict query allowlist: unknown, duplicate, blank, control, over-long.
      for (const query of ['limit=1', 'articleId=emergency-stop&limit=1', 'articleId=emergency-stop&articleId=queue-actions',
        'articleId=', 'articleId=a%00b', `articleId=${'x'.repeat(201)}`, 'locale=en']) {
        const bad = await call(runtime.app, 'GET', `${HELP_REVIEW_BASE_PATH}?${query}`);
        assert.equal(bad.status, 400, query);
        assert.equal(bad.data.code, 'help-review/invalid-query', query);
        assert.equal(bad.headers.get('cache-control'), 'no-store');
      }
      const unknown = await call(runtime.app, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=no-such-article`);
      assert.equal(unknown.status, 404);
      assert.equal(unknown.data.code, 'help-review/article-not-found');

      // GET-only: every wrong method on the three exact paths answers 405.
      for (const [method, urlPath, allow] of [
        ['POST', HELP_REVIEW_BASE_PATH, 'GET'], ['PUT', HELP_REVIEW_BASE_PATH, 'GET'], ['DELETE', HELP_REVIEW_BASE_PATH, 'GET'],
        ['GET', HELP_REVIEW_DECISIONS_PATH, 'POST'], ['PUT', HELP_REVIEW_DECISIONS_PATH, 'POST'],
        ['GET', HELP_REVIEW_COMMENTS_PATH, 'POST'], ['DELETE', HELP_REVIEW_COMMENTS_PATH, 'POST'],
      ]) {
        const res = await call(runtime.app, method, urlPath, method === 'GET' ? {} : { body: {} });
        assert.equal(res.status, 405, `${method} ${urlPath}`);
        assert.equal(res.data.code, 'help-review/method-not-allowed', `${method} ${urlPath}`);
        assert.equal(res.headers.get('allow'), allow, `${method} ${urlPath}`);
        assert.equal(res.headers.get('cache-control'), 'no-store');
      }

      // GET / refusals wrote nothing.
      assert.equal(readFileSync(fixture.store, 'utf8'), before);
    } finally {
      runtime.db.close();
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Central owner-only auth, owner path, and cross-site/origin fences.
// ---------------------------------------------------------------------------

test('W838 auth: signed-out 401, non-owner 403, owner 200; refused requests never write; cross-site/origin refused', async () => {
  await withEnv(GOOGLE_ENV, async () => {
    const fixture = tempFixture();
    const { runtime, state } = createRuntime(fixture);
    try {
      const before = readFileSync(fixture.store, 'utf8');
      const valid = decisionBody({ reviewer: 'Owner Reviewer' });

      // Signed-out: 401 from the central session gate, never a handler write.
      for (const [method, urlPath, body] of [
        ['GET', HELP_REVIEW_BASE_PATH, undefined],
        ['GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`, undefined],
        ['POST', HELP_REVIEW_DECISIONS_PATH, valid],
        ['POST', HELP_REVIEW_COMMENTS_PATH, { articleId: 'emergency-stop', reviewer: 'Owner Reviewer', text: 'nope' }],
      ]) {
        const res = await call(runtime.app, method, urlPath, { body });
        assert.equal(res.status, 401, `${method} ${urlPath}`);
        assert.equal(res.data.code, 'auth/not-signed-in');
      }
      const invalidSession = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH, { cookie: 'shall_web_session=not-a-session' });
      assert.equal(invalidSession.status, 401);
      assert.equal(invalidSession.data.code, 'session/invalid');

      const owner = ownerCookie(runtime);
      const ownerGet = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH, { cookie: owner });
      assert.equal(ownerGet.status, 200, ownerGet.text.slice(0, 300));
      assert.equal(ownerGet.data.humanReview.critical.pending, 18);

      const other = addNonOwner(runtime);
      for (const [method, urlPath, body] of [
        ['GET', HELP_REVIEW_BASE_PATH, undefined],
        ['GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`, undefined],
        ['POST', HELP_REVIEW_DECISIONS_PATH, { ...valid, reviewer: 'Other Nonowner' }],
        ['POST', HELP_REVIEW_COMMENTS_PATH, { articleId: 'emergency-stop', reviewer: 'Other Nonowner', text: 'nope' }],
      ]) {
        const res = await call(runtime.app, method, urlPath, { cookie: other.cookie, body });
        assert.equal(res.status, 403, `${method} ${urlPath}`);
        assert.equal(res.data.code, 'authz/route-not-wired');
      }
      assert.equal(readFileSync(fixture.store, 'utf8'), before, 'no refused request wrote the store');

      // CSRF-style fences inherited from the central app trust fence.
      const crossSite = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        cookie: owner, body: valid, headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(crossSite.status, 403);
      assert.equal(crossSite.data.error, 'cross-site request refused');
      const badOrigin = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        cookie: owner, body: valid, headers: { origin: 'https://evil.example.invalid' },
      });
      assert.equal(badOrigin.status, 403);
      assert.equal(badOrigin.data.error, 'origin not allowed');
      assert.equal(readFileSync(fixture.store, 'utf8'), before, 'CSRF fences must refuse before any write');

      // Owner succeeds with a same-origin JSON request. Injected clock is used.
      state.now = T0 + 60_000;
      const ok = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        cookie: owner, body: valid, headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json; charset=utf-8' },
      });
      assert.equal(ok.status, 200, ok.text.slice(0, 400));
      assert.equal(ok.data.article.status, 'approved');
      assert.equal(ok.data.article.decision.decidedAt, iso(T0 + 60_000));
      assert.equal(ok.data.article.decision.reviewer, 'Owner Reviewer');
      const saved = readStoreFile(fixture.store);
      assert.equal(saved.events.length, 1);
      assert.equal(saved.events[0].reviewer, 'Owner Reviewer');
      assert.equal(saved.events[0].at, iso(T0 + 60_000));
    } finally {
      runtime.db.close();
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Strict decision/comment validation: every refusal is a no-write.
// ---------------------------------------------------------------------------

test('W838 validation: unknown fields, bad types/decision/reviewer, missing/false attestation, bad article/oversize all refuse with no write', async () => {
  await withEnv({}, async () => {
    const fixture = tempFixture();
    const { runtime } = createRuntime(fixture);
    try {
      const before = readFileSync(fixture.store, 'utf8');
      const longNote = 'n'.repeat(4001);
      const decisionCases = [
        [{ ...decisionBody(), humanAttestation: undefined }, 400, 'help-review/human-attestation-required'],
        [decisionBody({ humanAttestation: false }), 400, 'help-review/human-attestation-required'],
        [decisionBody({ humanAttestation: 'true' }), 400, 'help-review/human-attestation-required'],
        [decisionBody({ humanAttestation: 1 }), 400, 'help-review/human-attestation-required'],
        [decisionBody({ humanAttestation: null }), 400, 'help-review/human-attestation-required'],
        [{ articleId: 'emergency-stop', decision: 'approve', reviewer: 'A Named Human' }, 400, 'help-review/human-attestation-required'],
        [decisionBody({ at: iso(T0) }), 400, 'help-review/unknown-field'],
        [decisionBody({ owner: 'owner' }), 400, 'help-review/unknown-field'],
        [decisionBody({ decision: 'maybe' }), 400, 'help-review/invalid-decision'],
        [decisionBody({ decision: 'APPROVE' }), 400, 'help-review/invalid-decision'],
        [decisionBody({ decision: 1 }), 400, 'help-review/invalid-decision'],
        [decisionBody({ reviewer: 'AI' }), 400, 'help-review/reviewer-not-human'],
        [decisionBody({ reviewer: 'bot' }), 400, 'help-review/reviewer-not-human'],
        [decisionBody({ reviewer: 'claude' }), 400, 'help-review/reviewer-not-human'],
        [decisionBody({ reviewer: '  system  ' }), 400, 'help-review/reviewer-not-human'],
        [decisionBody({ reviewer: '' }), 400, 'help-review/reviewer-required'],
        [decisionBody({ reviewer: ' A ' }), 400, 'help-review/reviewer-invalid'],
        [decisionBody({ reviewer: 'A'.repeat(121) }), 400, 'help-review/reviewer-invalid'],
        [decisionBody({ reviewer: 'Bad\u0000Name' }), 400, 'help-review/reviewer-invalid'],
        [decisionBody({ reviewer: 42 }), 400, 'help-review/invalid-field'],
        [decisionBody({ articleId: 'no-such-article' }), 404, 'help-review/article-not-found'],
        [decisionBody({ articleId: '' }), 400, 'help-review/invalid-field'],
        [decisionBody({ articleId: 7 }), 400, 'help-review/invalid-field'],
        [decisionBody({ note: 12 }), 400, 'help-review/invalid-field'],
        [decisionBody({ note: longNote }), 400, 'help-review/note-too-long'],
        [decisionBody({ expectedArticleDigest: 'not-a-digest' }), 400, 'help-review/invalid-field'],
        [decisionBody({ expectedArticleDigest: '0'.repeat(64) }), 409, 'help-review/article-changed'],
      ];
      for (const [body, status, code] of decisionCases) {
        const res = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body });
        assert.equal(res.status, status, `${code}: ${res.text.slice(0, 300)}`);
        assert.equal(res.data.code, code);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.data.ok, false);
      }

      const malformed = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: '{"articleId":' });
      assert.equal(malformed.status, 400);
      assert.equal(malformed.data.code, 'help-review/invalid-json');
      const arrayBody = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: [] });
      assert.equal(arrayBody.status, 400);
      assert.equal(arrayBody.data.code, 'help-review/invalid-body');
      const nullBody = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: 'null' });
      assert.equal(nullBody.status, 400);
      assert.equal(nullBody.data.code, 'help-review/invalid-body');
      const wrongType = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: decisionBody(), headers: { 'content-type': 'text/plain' },
      });
      assert.equal(wrongType.status, 415);
      assert.equal(wrongType.data.code, 'help-review/invalid-content-type');
      const missingType = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: decisionBody(), headers: { 'content-type': '' },
      });
      assert.equal(missingType.status, 415);
      assert.equal(missingType.data.code, 'help-review/invalid-content-type');
      const oversize = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: decisionBody({ note: 'x'.repeat(HELP_REVIEW_BODY_MAX_BYTES + 1) }),
      });
      assert.equal(oversize.status, 413);
      assert.equal(oversize.data.code, 'help-review/body-too-large');

      const commentCases = [
        [{ articleId: 'emergency-stop', reviewer: 'A Named Human', text: 'ok', humanAttestation: true }, 400, 'help-review/unknown-field'],
        [{ articleId: 'emergency-stop', reviewer: 'A Named Human', text: 42 }, 400, 'help-review/invalid-field'],
        [{ articleId: 'emergency-stop', reviewer: 'A Named Human', text: '   ' }, 400, 'help-review/comment-required'],
        [{ articleId: 'emergency-stop', reviewer: 'A Named Human', text: 'x'.repeat(4001) }, 400, 'help-review/comment-too-long'],
        [{ articleId: 'emergency-stop', reviewer: 'AI', text: 'ok' }, 400, 'help-review/reviewer-not-human'],
        [{ articleId: 'no-such-article', reviewer: 'A Named Human', text: 'ok' }, 404, 'help-review/article-not-found'],
        [{ articleId: 'emergency-stop', reviewer: 'A Named Human', text: 'ok', at: iso(T0) }, 400, 'help-review/unknown-field'],
        [{ articleId: 'emergency-stop', reviewer: 'A Named Human', text: 'ok', expectedArticleDigest: '0'.repeat(64) }, 409, 'help-review/article-changed'],
      ];
      for (const [body, status, code] of commentCases) {
        const res = await call(runtime.app, 'POST', HELP_REVIEW_COMMENTS_PATH, { body });
        assert.equal(res.status, status, `${code}: ${res.text.slice(0, 300)}`);
        assert.equal(res.data.code, code);
      }
      // Oversize on the comment route too.
      const oversizeComment = await call(runtime.app, 'POST', HELP_REVIEW_COMMENTS_PATH, {
        body: { articleId: 'emergency-stop', reviewer: 'A Named Human', text: 'y'.repeat(HELP_REVIEW_BODY_MAX_BYTES) },
      });
      assert.equal(oversizeComment.status, 413);

      // Nothing was written by ANY refusal; no temp file was left in the dir.
      assert.equal(readFileSync(fixture.store, 'utf8'), before);
      assert.deepEqual(readdirSync(fixture.dir).sort(), ['help-review-state.v1.json', 'shall-help.v1.json']);
      const store = readStoreFile(fixture.store);
      assert.equal(store.events.length, 0);
      assert.equal(Object.values(store.articles).filter((entry) => entry.decision !== null).length, 0);
    } finally {
      runtime.db.close();
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Valid writes: decision binding, counts/progress, injected clock, comment.
// ---------------------------------------------------------------------------

test('W838 writes: a real named-human attestation decision binds the digest, updates progress, and a comment appends without changing status', async () => {
  await withEnv({}, async () => {
    const fixture = tempFixture();
    const { runtime, state } = createRuntime(fixture);
    try {
      const sourceInfo = loadHelpSource(fixture.source);
      const article = sourceInfo.source.articles.find((entry) => entry.id === 'emergency-stop');
      const digest = articleDigest(article);
      const sourceBefore = readFileSync(fixture.source, 'utf8');
      const storeBefore = readStoreFile(fixture.store);

      const res = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: {
          articleId: 'emergency-stop', decision: 'approve', reviewer: '  A Named Human  ',
          humanAttestation: true, note: '  Reviewed EN+AR against source  ',
          expectedArticleDigest: digest,
        },
      });
      assert.equal(res.status, 200, res.text.slice(0, 500));
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.data.ok, true);
      assert.equal(res.data.readOnly, false);
      assert.deepEqual(res.data.mutation, { type: 'decision_recorded', articleId: 'emergency-stop', eventSeq: 1 });
      assert.equal(res.data.article.id, 'emergency-stop');
      assert.equal(res.data.article.status, 'approved');
      assert.equal(res.data.article.decisionStale, false);
      assert.equal(res.data.article.articleDigest, digest);
      assert.equal(res.data.article.decision.decision, 'approve');
      assert.equal(res.data.article.decision.reviewer, 'A Named Human');
      assert.equal(res.data.article.decision.humanAttestation, true);
      assert.equal(res.data.article.decision.note, 'Reviewed EN+AR against source');
      assert.equal(res.data.article.decision.articleDigest, digest);
      assert.equal(res.data.article.decision.decidedAt, iso(T0));
      assert.equal(res.data.article.decision.sourceVersion, sourceInfo.source.version);
      assert.equal(res.data.humanReview.critical.approved, 1);
      assert.equal(res.data.humanReview.critical.pending, 17);
      assert.equal(res.data.humanReview.critical.reviewed, 1);
      assert.equal(res.data.humanReview.critical.remaining, 17);
      assert.equal(res.data.humanReview.all.reviewed, 1);
      assert.equal(res.data.nextArticleId, 'full-admin-access');
      assert.equal(res.data.helpGate.ready, false);
      assert.equal(res.data.helpGate.sourceReviewed, false);
      assert.equal(res.data.helpSource.reviewed, false);
      assert.equal(res.data.events.count, 1);
      assert.equal(res.data.events.lastSeq, 1);
      assert.equal(res.data.readOnly, false);

      // The persisted store keeps the v1 schema and appends an event; other
      // articles are untouched; the Help source is byte-identical.
      const saved = readStoreFile(fixture.store);
      assert.equal(saved.schema, 'shall.help.review-state.v1');
      assert.equal(saved.events.length, 1);
      assert.equal(saved.events[0].seq, 1);
      assert.equal(saved.events[0].type, 'decision_recorded');
      assert.equal(saved.events[0].humanAttestation, true);
      assert.equal(saved.events[0].at, iso(T0));
      assert.equal(saved.articles['emergency-stop'].decision.decision, 'approve');
      assert.equal(saved.articles['emergency-stop'].decision.articleDigest, digest);
      assert.equal(saved.articles['queue-actions'].decision, null);
      assert.deepEqual(saved.reviewerOrder, storeBefore.reviewerOrder);
      assert.deepEqual(saved.helpSource, storeBefore.helpSource);
      assert.equal(saved.updatedAt, iso(T0));
      assert.equal(readFileSync(fixture.source, 'utf8'), sourceBefore);
      assert.equal(readStoreFile(fixture.store).articles['emergency-stop'].comments.length, 0);

      // A later injected clock is the only time source for the next decision.
      state.now = T0 + 5_000;
      const second = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: { articleId: 'queue-actions', decision: 'reject', reviewer: 'A Named Human', humanAttestation: true },
      });
      assert.equal(second.status, 200, second.text.slice(0, 400));
      assert.equal(second.data.article.status, 'rejected');
      assert.equal(second.data.article.decision.decidedAt, iso(T0 + 5_000));
      assert.equal(second.data.article.decision.note, null);
      assert.equal(second.data.humanReview.critical.approved, 1);
      assert.equal(second.data.humanReview.critical.rejected, 1);
      assert.equal(second.data.humanReview.critical.reviewed, 2);
      assert.equal(second.data.humanReview.critical.pending, 16);
      assert.equal(second.data.events.count, 2);
      assert.equal(second.data.readOnly, false);

      // request-changes is a valid enum value too.
      const third = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: { articleId: 'workspace-deletion', decision: 'request-changes', reviewer: 'A Named Human', humanAttestation: true, note: 'Fix AR wording' },
      });
      assert.equal(third.status, 200);
      assert.equal(third.data.article.status, 'changes_requested');
      assert.equal(third.data.humanReview.critical.changesRequested, 1);

      // Comment append: no human flag required, no status change, event appended.
      state.now = T0 + 9_000;
      const comment = await call(runtime.app, 'POST', HELP_REVIEW_COMMENTS_PATH, {
        body: { articleId: 'emergency-stop', reviewer: 'A Named Human', text: '  Live Undo refused as expected  ' },
      });
      assert.equal(comment.status, 200, comment.text.slice(0, 400));
      assert.equal(comment.data.readOnly, false);
      assert.deepEqual(comment.data.mutation, { type: 'comment_added', articleId: 'emergency-stop', eventSeq: 4, commentId: 'c1' });
      assert.equal(comment.data.article.status, 'approved', 'comments never change status');
      assert.equal(comment.data.article.comments, 1);
      assert.equal(comment.data.article.commentThread.length, 1);
      assert.equal(comment.data.article.commentThread[0].id, 'c1');
      assert.equal(comment.data.article.commentThread[0].reviewer, 'A Named Human');
      assert.equal(comment.data.article.commentThread[0].text, 'Live Undo refused as expected');
      assert.equal(comment.data.article.commentThread[0].at, iso(T0 + 9_000));
      assert.equal(comment.data.article.commentThread[0].articleDigest, digest);
      assert.equal(comment.data.article.commentThread[0].currentDigest, true);
      assert.equal(comment.data.humanReview.critical.approved, 1);
      assert.equal(comment.data.events.count, 4);

      const savedAfter = readStoreFile(fixture.store);
      assert.equal(savedAfter.events.length, 4);
      assert.deepEqual(savedAfter.events.map((event) => event.seq), [1, 2, 3, 4]);
      assert.deepEqual(savedAfter.events.map((event) => event.type), ['decision_recorded', 'decision_recorded', 'decision_recorded', 'comment_added']);
      assert.equal(savedAfter.counters.nextCommentId, 2);
      assert.equal(savedAfter.counters.nextEventSeq, 5);
      assert.equal(savedAfter.articles['emergency-stop'].comments.length, 1);
      assert.equal(savedAfter.articles['emergency-stop'].decision.decision, 'approve');
      assert.equal(readFileSync(fixture.source, 'utf8'), sourceBefore, 'Help source never mutated');

      // GET reflects the persisted state and the per-article detail.
      const detail = await call(runtime.app, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`);
      assert.equal(detail.status, 200);
      assert.equal(detail.data.article.status, 'approved');
      assert.equal(detail.data.article.commentThread.length, 1);
      assert.equal(detail.data.article.commentThread[0].text, 'Live Undo refused as expected');
      assert.equal(detail.data.humanReview.critical.approved, 1);
    } finally {
      runtime.db.close();
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Stale digest after an article edit; expectedArticleDigest guard.
// ---------------------------------------------------------------------------

test('W838 staleness: after the article changes, the old approval is stale, an old-digest decision is 409, and a fresh decision binds the new digest', async () => {
  await withEnv({}, async () => {
    const fixture = tempFixture();
    const { runtime, state } = createRuntime(fixture);
    try {
      const first = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: decisionBody() });
      assert.equal(first.status, 200);
      const oldDigest = first.data.article.articleDigest;
      assert.match(oldDigest, /^[0-9a-f]{64}$/);

      // Edit the temp Help source article (never the repo source): change title.
      const source = JSON.parse(readFileSync(fixture.source, 'utf8'));
      const edited = source.articles.find((entry) => entry.id === 'emergency-stop');
      edited.locales.en.title = `${edited.locales.en.title} (edited)`;
      writeFileSync(fixture.source, `${JSON.stringify(source, null, 2)}\n`);
      const changedSourceInfo = loadHelpSource(fixture.source);
      const newDigest = articleDigest(changedSourceInfo.source.articles.find((entry) => entry.id === 'emergency-stop'));
      assert.notEqual(newDigest, oldDigest);

      const afterEdit = await call(runtime.app, 'GET', `${HELP_REVIEW_BASE_PATH}?articleId=emergency-stop`);
      assert.equal(afterEdit.status, 200);
      assert.equal(afterEdit.data.article.status, 'stale');
      assert.equal(afterEdit.data.article.decisionStale, true);
      assert.equal(afterEdit.data.article.decision.decision, 'approve');
      assert.equal(afterEdit.data.article.decision.articleDigest, oldDigest);
      assert.equal(afterEdit.data.article.articleDigest, newDigest);
      assert.equal(afterEdit.data.humanReview.critical.stale, 1);
      assert.equal(afterEdit.data.humanReview.critical.approved, 0);
      assert.equal(afterEdit.data.humanReview.critical.reviewed, 1, 'stale still has a recorded decision but is not an approval');
      assert.equal(afterEdit.data.humanReview.critical.remaining, 18);
      assert.equal(afterEdit.data.nextArticleId, 'emergency-stop');
      assert.equal(afterEdit.data.helpGate.ready, false);

      const storeBeforeRefusal = readFileSync(fixture.store, 'utf8');
      const staleAttempt = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: decisionBody({ expectedArticleDigest: oldDigest, note: 'using the old digest' }),
      });
      assert.equal(staleAttempt.status, 409);
      assert.equal(staleAttempt.data.code, 'help-review/article-changed');
      assert.equal(staleAttempt.data.expectedArticleDigest, oldDigest);
      assert.equal(staleAttempt.data.currentArticleDigest, newDigest);
      assert.equal(readFileSync(fixture.store, 'utf8'), storeBeforeRefusal, '409 wrote nothing');

      // Approve again with the new digest: approved returns, stale clears.
      state.now = T0 + 10_000;
      const redo = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
        body: decisionBody({ expectedArticleDigest: newDigest, note: 'Reviewed the edited article' }),
      });
      assert.equal(redo.status, 200, redo.text.slice(0, 400));
      assert.equal(redo.data.article.status, 'approved');
      assert.equal(redo.data.article.articleDigest, newDigest);
      assert.equal(redo.data.article.decision.articleDigest, newDigest);
      assert.equal(redo.data.article.decision.decidedAt, iso(T0 + 10_000));
      assert.equal(redo.data.humanReview.critical.stale, 0);
      assert.equal(redo.data.humanReview.critical.approved, 1);
      assert.equal(redo.data.humanReview.critical.remaining, 17);
      assert.equal(redo.data.events.count, 2);
      const saved = readStoreFile(fixture.store);
      assert.deepEqual(saved.events.map((event) => event.seq), [1, 2]);
      assert.equal(saved.events[0].articleDigest, oldDigest);
      assert.equal(saved.events[1].articleDigest, newDigest);
    } finally {
      runtime.db.close();
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Concurrency: two simultaneous decisions both persist (serialized writes).
// ---------------------------------------------------------------------------

test('W838 concurrency: two concurrent decisions are serialized into one valid store with both events', async () => {
  await withEnv({}, async () => {
    const fixture = tempFixture();
    const { runtime } = createRuntime(fixture);
    try {
      const [a, b] = await Promise.all([
        call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
          body: { articleId: 'queue-actions', decision: 'approve', reviewer: 'A Named Human', humanAttestation: true, note: 'from request A' },
        }),
        call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
          body: { articleId: 'goal-create-verify', decision: 'reject', reviewer: 'A Named Human', humanAttestation: true, note: 'from request B' },
        }),
      ]);
      assert.equal(a.status, 200, a.text.slice(0, 300));
      assert.equal(b.status, 200, b.text.slice(0, 300));
      const saved = readStoreFile(fixture.store);
      assert.equal(saved.events.length, 2, 'neither concurrent write is lost');
      assert.deepEqual(saved.events.map((event) => event.seq), [1, 2]);
      assert.deepEqual(saved.events.map((event) => event.articleId).sort(), ['goal-create-verify', 'queue-actions']);
      assert.equal(saved.articles['queue-actions'].decision.decision, 'approve');
      assert.equal(saved.articles['goal-create-verify'].decision.decision, 'reject');
      assert.equal(saved.articles['queue-actions'].decision.reviewer, 'A Named Human');
      // Exactly two event records and no leftover temp files in the store dir.
      assert.deepEqual(readdirSync(fixture.dir).sort(), ['help-review-state.v1.json', 'shall-help.v1.json']);

      // Two concurrent decisions on the same article: both events append, the
      // final decision is the last event's decision (predictable serialization).
      const same = await Promise.all([
        call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
          body: decisionBody({ articleId: 'emergency-stop', decision: 'reject', note: 'same-article first' }),
        }),
        call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
          body: decisionBody({ articleId: 'emergency-stop', decision: 'approve', note: 'same-article second' }),
        }),
      ]);
      assert.equal(same[0].status, 200);
      assert.equal(same[1].status, 200);
      const finalStore = readStoreFile(fixture.store);
      assert.equal(finalStore.events.length, 4);
      assert.deepEqual(finalStore.events.map((event) => event.seq), [1, 2, 3, 4]);
      const lastEvent = finalStore.events[3];
      assert.equal(finalStore.articles['emergency-stop'].decision.decision, lastEvent.decision);
      assert.equal(finalStore.articles['emergency-stop'].decision.note, lastEvent.note);
      const lastResponse = same.find((entry) => entry.data.article.decision.note === lastEvent.note);
      assert.ok(lastResponse, 'the final response matches the last persisted same-article decision');
    } finally {
      runtime.db.close();
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Unavailable storage / source: fixed 503, no fallback, no write.
// ---------------------------------------------------------------------------

test('W838 storage: missing/invalid/read-only store and missing source answer fixed 503, never fall back and never write', async () => {
  await withEnv({}, async () => {
    const fixture = tempFixture();
    try {
      // Missing store path: GET and POST both 503; no file is created.
      const missing = path.join(fixture.dir, 'no-such-store.json');
      {
        const runtime = createApp({
          dbPath: ':memory:', autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
          helpSourcePath: fixture.source, helpReviewStorePath: missing, v7Now: () => T0,
        });
        try {
          const get = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
          assert.equal(get.status, 503);
          assert.equal(get.data.code, 'help-review/storage-unavailable');
          assert.equal(get.data.reason, 'store-missing');
          assert.equal(get.headers.get('cache-control'), 'no-store');
          assert.equal(get.data.articles, undefined);
          const post = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: decisionBody() });
          assert.equal(post.status, 503);
          assert.equal(post.data.code, 'help-review/storage-unavailable');
          assert.equal(existsSync(missing), false, 'no fallback or auto-create may write a missing store');
          assert.deepEqual(readdirSync(fixture.dir).sort(), ['help-review-state.v1.json', 'shall-help.v1.json']);
        } finally { runtime.db.close(); }
      }

      // Invalid JSON store: 503 store-invalid, no partial write.
      const invalid = path.join(fixture.dir, 'invalid-store.json');
      writeFileSync(invalid, '{not json');
      {
        const runtime = createApp({
          dbPath: ':memory:', autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
          helpSourcePath: fixture.source, helpReviewStorePath: invalid, v7Now: () => T0,
        });
        try {
          const get = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
          assert.equal(get.status, 503);
          assert.equal(get.data.code, 'help-review/storage-unavailable');
          const post = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: decisionBody() });
          assert.equal(post.status, 503);
          assert.equal(post.data.code, 'help-review/storage-unavailable');
          assert.equal(readFileSync(invalid, 'utf8'), '{not json');
        } finally { runtime.db.close(); }
      }
      rmSync(invalid);

      // Read-only store: GET still reads (writable:false); POST 503 store-read-only.
      const readOnlyFixture = tempFixture();
      try {
        chmodSync(readOnlyFixture.store, 0o444);
        const before = readFileSync(readOnlyFixture.store, 'utf8');
        const runtime = createApp({
          dbPath: ':memory:', autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
          helpSourcePath: readOnlyFixture.source, helpReviewStorePath: readOnlyFixture.store, v7Now: () => T0,
        });
        try {
          const get = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
          assert.equal(get.status, 200);
          assert.equal(get.data.store.writable, false);
          const post = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: decisionBody() });
          assert.equal(post.status, 503, post.text.slice(0, 200));
          assert.equal(post.data.code, 'help-review/storage-unavailable');
          assert.equal(post.data.reason, 'store-read-only');
          assert.equal(readFileSync(readOnlyFixture.store, 'utf8'), before);
        } finally { runtime.db.close(); }
      } finally { chmodSync(readOnlyFixture.store, 0o644); readOnlyFixture.cleanup(); }

      // Unusable option type fails closed with 503 (no silent default fallback).
      {
        const runtime = createApp({
          dbPath: ':memory:', autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
          helpSourcePath: fixture.source, helpReviewStorePath: 42, v7Now: () => T0,
        });
        try {
          const get = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
          assert.equal(get.status, 503);
          assert.equal(get.data.code, 'help-review/storage-unavailable');
          assert.equal(get.data.reason, 'store-path-invalid');
        } finally { runtime.db.close(); }
      }

      // Missing Help source: 503 source-unavailable, store untouched.
      const missingSource = path.join(fixture.dir, 'missing-help.json');
      {
        const beforeStore = readFileSync(fixture.store, 'utf8');
        const runtime = createApp({
          dbPath: ':memory:', autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
          helpSourcePath: missingSource, helpReviewStorePath: fixture.store, v7Now: () => T0,
        });
        try {
          const get = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
          assert.equal(get.status, 503);
          assert.equal(get.data.code, 'help-review/source-unavailable');
          const post = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, { body: decisionBody() });
          assert.equal(post.status, 503);
          assert.equal(post.data.code, 'help-review/source-unavailable');
          assert.equal(readFileSync(fixture.store, 'utf8'), beforeStore);
        } finally { runtime.db.close(); }
      }
    } finally {
      fixture.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Default store-path resolution is module/repo-relative, not cwd-relative.
// ---------------------------------------------------------------------------

test('W838 path resolution: default store is the repo CLI store (no request input), options override; no real store is touched here', () => {
  const savedCwd = process.cwd();
  try {
    process.chdir(tmpdir());
    const defaults = resolveHelpReviewPaths({});
    assert.equal(defaults.storePath, STORE_PATH, 'default must resolve to <repo>/docs/help/review/help-review-state.v1.json');
    assert.equal(defaults.sourcePath, SOURCE_PATH);
    assert.equal(defaults.storeConfigured, false);
    const overridden = resolveHelpReviewPaths({
      helpSourcePath: '/tmp/does-not-exist-help.json', helpReviewStorePath: '/tmp/does-not-exist-store.json',
    });
    assert.equal(overridden.storePath, '/tmp/does-not-exist-store.json');
    assert.equal(overridden.sourcePath, '/tmp/does-not-exist-help.json');
    assert.equal(overridden.storeConfigured, true);
    assert.equal(resolveHelpReviewPaths({ helpReviewStorePath: 42 }).storePathInvalid, true);
    assert.equal(resolveHelpReviewPaths({ helpReviewStorePath: 42 }).storePath, null);
  } finally {
    process.chdir(savedCwd);
  }
  // Reading the repo README is fine; its content still describes the CLI and
  // that the app route was previously absent (it remains human-review pending).
  assert.match(readFileSync(README_PATH, 'utf8'), /human review pending/i);
});

// ---------------------------------------------------------------------------
// 9. Loopback IdP sign-in: owner 200, linked second user 403, signed-out 401.
// ---------------------------------------------------------------------------

test('W838 loopback IdP: real sign-in owner reads/writes, signed-out 401 and a linked non-owner 403, with no write', async () => {
  const provider = await startIdp();
  try {
    await withEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: IDP_CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: IDP_REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const fixture = tempFixture();
      const { runtime } = createRuntime(fixture, { authTestIdp: provider });
      try {
        await linkIdpIdentity(runtime, { subject: IDP_OWNER_USER.sub });
        const second = createSecondIdpAccount(runtime);
        await linkIdpIdentity(runtime, { subject: IDP_SECOND_USER.sub, ownerUserId: second.userId });

        const signedOut = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH);
        assert.equal(signedOut.status, 401);
        assert.equal(signedOut.data.code, 'auth/not-signed-in');

        const owner = await signInWithIdp(runtime.app);
        const other = await signInWithIdp(runtime.app, { params: { test_user: '1' } });
        const ownerMe = await (await runtime.app.request('http://localhost/api/v1/auth/me', { headers: { cookie: owner.cookie } })).json();
        const otherMe = await (await runtime.app.request('http://localhost/api/v1/auth/me', { headers: { cookie: other.cookie } })).json();
        assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId, 'the two IdP logins resolve to distinct accounts');

        const ownerGet = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH, { cookie: owner.cookie });
        assert.equal(ownerGet.status, 200, ownerGet.text.slice(0, 300));
        assert.equal(ownerGet.data.humanReview.critical.pending, 18);

        const before = readFileSync(fixture.store, 'utf8');
        const otherGet = await call(runtime.app, 'GET', HELP_REVIEW_BASE_PATH, { cookie: other.cookie });
        assert.equal(otherGet.status, 403);
        assert.equal(otherGet.data.code, 'authz/route-not-wired');
        const otherPost = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
          cookie: other.cookie, body: { ...decisionBody(), reviewer: 'IdP Other' },
        });
        assert.equal(otherPost.status, 403);
        assert.equal(otherPost.data.code, 'authz/route-not-wired');
        assert.equal(readFileSync(fixture.store, 'utf8'), before, 'non-owner IdP write refused without mutation');

        const ownerPost = await call(runtime.app, 'POST', HELP_REVIEW_DECISIONS_PATH, {
          cookie: owner.cookie, body: decisionBody({ reviewer: 'IdP Owner Human' }),
        });
        assert.equal(ownerPost.status, 200, ownerPost.text.slice(0, 300));
        assert.equal(ownerPost.data.article.status, 'approved');
        assert.equal(ownerPost.data.article.decision.humanAttestation, true);
        assert.equal(readStoreFile(fixture.store).events[0].reviewer, 'IdP Owner Human');
      } finally {
        runtime.db.close();
        fixture.cleanup();
      }
    });
  } finally {
    await provider.close();
  }
});
