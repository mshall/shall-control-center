// V6.4 §9 U04 — explicit capture consent routes + Settings UI VM.
//
// Real auth-gated createApp over a temp SQLite file (migrations through 0065),
// two principals signed in through the multi-signal loopback test IdP:
//   A = instance owner (bootstrap.owner linked to a Google identity)
//   B = org_owner of its own organization/workspace/project
//
// Covers: signed-out 401, default-off owner-only opt-in, server-derived roots
// (projects.repo_path + repositories.local_path only — a body root is rejected),
// traversal / symlink escape rejection, explicit userInitiated requirement,
// preview → consent → metadata-only dispatch → complete, cancel/deny/revoke/
// fail/expiry, screenshot origin allowlist + permission request/resolve,
// two-account list/audit/by-id isolation, and the redacted audit sink.
//
// The loopback IdP is imported HERE only (never by runtime/release code) and
// requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, realpathSync, unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

const CLIENT_ID = '1234567890-w133test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w133-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43233/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const CAPTURE_ORIGIN = 'https://app.example.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-13301', email: 'w133-owner@example.invalid', email_verified: true,
  name: 'W133 Owner', picture: 'https://example.invalid/w133-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-13302', email: 'w133-second@example.invalid', email_verified: true,
  name: 'W133 Second', picture: 'https://example.invalid/w133-second.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_CAPTURE_ALLOWED_ORIGINS: undefined,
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

const getWithCookie = (app, path, cookie) => requestWithCookie(app, 'GET', path, { cookie });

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
  return { cookie: `shall_web_session=${session.value}`, token: session.value, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w133-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w133-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w133-test-verified-identity' },
  });
}

function createFixture(dir) {
  const ownerRepo = join(dir, 'owner-repo');
  const ownerRepo2 = join(dir, 'owner-repo-two');
  const secondRepo = join(dir, 'second-repo');
  const outside = join(dir, 'outside');
  for (const d of [ownerRepo, ownerRepo2, secondRepo, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ownerRepo, 'notes.txt'), 'hello capture\n');
  writeFileSync(join(ownerRepo, 'plan.md'), '# plan\n');
  writeFileSync(join(ownerRepo2, 'repo-file.txt'), 'repository local path\n');
  writeFileSync(join(secondRepo, 'secret.txt'), 'other workspace data\n');
  writeFileSync(join(outside, 'outside.txt'), 'outside the approved root\n');
  symlinkSync(join(outside, 'outside.txt'), join(ownerRepo, 'escape-link.txt'));
  return {
    ownerRepo: realpathSync(ownerRepo),
    ownerRepo2: realpathSync(ownerRepo2),
    secondRepo: realpathSync(secondRepo),
    outside: realpathSync(outside),
  };
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w133_second';
  const userId = 'u_w133_second_owner';
  const workspaceId = 'w_w133_second';
  const projectId = 'p_w133_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W133 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W133 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W133 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status, repo_path) VALUES (?,?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W133 Second Project', 'existing', 'active', null);
  return { orgId, userId, workspaceId, projectId };
}

function seedCaptureProjects(runtime, fixture, second) {
  const w1 = runtime.bootstrap.workspaceId;
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status, repo_path)
    VALUES (?,?,?,?,?,?)`)
    .run('p_w133_owner', w1, 'W133 Capture Owner Project', 'existing', 'active', fixture.ownerRepo);
  runtime.db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, local_path)
    VALUES (?,?,?,?,?,?)`)
    .run('r_w133_owner', 'p_w133_owner', 'github', 'w133-capture-owner',
      'https://example.invalid/w133-capture-owner', fixture.ownerRepo2);
  runtime.db.prepare('UPDATE projects SET repo_path = ? WHERE id = ?').run(fixture.secondRepo, second.projectId);
  return { ownerWorkspaceId: w1, ownerProjectId: 'p_w133_owner' };
}

async function prepareAccounts(runtime, fixture) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  const seeds = seedCaptureProjects(runtime, fixture, second);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
  const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', other.cookie)).json();
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  return {
    second, seeds, owner, other,
    ownerAccountId: ownerMe.principal.accountId,
    secondAccountId: otherMe.principal.accountId,
    ownerUserId: ownerMe.principal.userId,
    secondUserId: otherMe.principal.userId,
    tenantId: ownerMe.principal.tenantId,
  };
}

async function withCaptureRuntime(provider, run, extraOptions = {}) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v64-capture-routes-'));
    const fixture = createFixture(dir);
    let runtime;
    try {
      runtime = createApp({
        dbPath: join(dir, 'capture.sqlite'), dataDir: dir, autoStartScheduler: false, authTestIdp: provider,
        pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        captureAllowedOrigins: [CAPTURE_ORIGIN],
        ...extraOptions,
      });
      await run(runtime, fixture, dir);
    } finally {
      try { runtime?.db.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
}

const previewFinder = (runtime, cookie, body) =>
  requestWithCookie(runtime.app, 'POST', '/api/v1/capture/finder/preview', { cookie, body });
const previewScreenshot = (runtime, cookie, body) =>
  requestWithCookie(runtime.app, 'POST', '/api/v1/capture/screenshots/preview', { cookie, body });
const capturePost = (runtime, cookie, path, body) =>
  requestWithCookie(runtime.app, 'POST', path, { cookie, body: body ?? {} });

async function optIn(runtime, cookie, patch = { finder: true, screenshots: true }) {
  const res = await requestWithCookie(runtime.app, 'PUT', '/api/v1/capture/opt-in', { cookie, body: patch });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}

function finderBody(workspaceId, overrides = {}) {
  return {
    userInitiated: true,
    workspaceId,
    action: 'review_code',
    selection: [],
    ...overrides,
  };
}

function screenshotBody(workspaceId, overrides = {}) {
  return {
    userInitiated: true,
    workspaceId,
    action: 'ask_about',
    origin: CAPTURE_ORIGIN,
    image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Signed-out gate, default-off owner-only opt-in, server-derived roots.
// ---------------------------------------------------------------------------
test('V6.4 capture routes: signed-out 401; default-off opt-in is owner-only; approved roots come only from project rows', async () => {
  const provider = await startIdp();
  try {
    await withCaptureRuntime(provider, async (runtime, fixture) => {
      // Signed-out: every capture route is behind the w67 session gate (401).
      for (const [method, path] of [
        ['GET', '/api/v1/capture/opt-in'],
        ['PUT', '/api/v1/capture/opt-in'],
        ['POST', '/api/v1/capture/finder/preview'],
        ['POST', '/api/v1/capture/screenshots/preview'],
        ['GET', '/api/v1/capture/previews'],
        ['GET', '/api/v1/capture/audit'],
        ['GET', '/api/v1/capture/consents/c_missing/dispatch'],
        ['POST', '/api/v1/capture/previews/pv_missing/consent'],
        ['POST', '/api/v1/capture/revoke-all'],
      ]) {
        const res = await requestWithCookie(runtime.app, method, path, {
          body: method === 'GET' ? undefined : {},
        });
        assert.equal(res.status, 401, `${method} ${path}`);
        const body = await res.json();
        assert.equal(body.code, 'auth/not-signed-in');
        assert.equal(res.headers.get('cache-control'), 'no-store');
      }

      const accounts = await prepareAccounts(runtime, fixture);
      const { owner, other, seeds } = accounts;

      // Default off (no opt-in injected).
      const optInRes = await getWithCookie(runtime.app, '/api/v1/capture/opt-in', owner.cookie);
      assert.equal(optInRes.status, 200);
      const optInBody = await optInRes.json();
      assert.deepEqual(optInBody.optIn, { finder: false, screenshots: false });
      assert.equal(optInBody.owner, true);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/capture/opt-in', other.cookie)).status, 200);

      // Before owner opt-in: preview is refused with feature-disabled (no FS work, no preview/audit).
      const disabled = await previewFinder(runtime, owner.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [join(fixture.ownerRepo, 'notes.txt')] }));
      assert.equal(disabled.status, 400);
      assert.equal((await disabled.json()).code, 'capture/feature-disabled');

      // Non-owner cannot toggle the process-wide opt-in; empty PATCH changes nothing.
      const deniedOptIn = await requestWithCookie(runtime.app, 'PUT', '/api/v1/capture/opt-in',
        { cookie: other.cookie, body: { finder: true } });
      assert.equal(deniedOptIn.status, 403);
      assert.equal((await deniedOptIn.json()).code, 'authz/forbidden');
      const deniedRevokeAll = await capturePost(runtime, other.cookie, '/api/v1/capture/revoke-all', {});
      assert.equal(deniedRevokeAll.status, 403);
      assert.equal(runtime.captureService.getOptIn().finder, false, 'non-owner opt-in left the service off');

      // Owner explicitly opts in (both families).
      const enabled = await optIn(runtime, owner.cookie);
      assert.deepEqual(enabled.optIn, { finder: true, screenshots: true });
      assert.deepEqual(enabled.revokedIds, []);

      // userInitiated: true is literally required (never inferred, never a string).
      for (const bad of [undefined, false, 'true', 1]) {
        const body = finderBody(seeds.ownerWorkspaceId, { selection: [join(fixture.ownerRepo, 'notes.txt')] });
        if (bad === undefined) delete body.userInitiated; else body.userInitiated = bad;
        const res = await previewFinder(runtime, owner.cookie, body);
        assert.equal(res.status, 400, `userInitiated=${String(bad)}`);
        assert.equal((await res.json()).code, 'capture/user-action-required');
      }

      // A body `roots` field is rejected — never a source of approved roots.
      const suppliedRoots = await previewFinder(runtime, owner.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.ownerRepo, 'notes.txt')], roots: [fixture.ownerRepo],
      }));
      assert.equal(suppliedRoots.status, 400);
      assert.equal((await suppliedRoots.json()).code, 'capture/invalid-request');

      // Roots: project.repo_path and repositories.local_path both work.
      const fromRepoPath = await previewFinder(runtime, owner.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.ownerRepo, 'notes.txt')],
      }));
      assert.equal(fromRepoPath.status, 200, await fromRepoPath.clone().text());
      const fsnap = await fromRepoPath.json();
      assert.equal(fsnap.state, 'previewed');
      assert.equal(fsnap.kind, 'finder');
      assert.equal(fsnap.resources[0].path, join(fixture.ownerRepo, 'notes.txt'));
      assert.equal(fsnap.resources[0].kind, 'file');
      assert.equal(fsnap.resources[0].sizeBytes, 14);
      assert.match(fsnap.previewDigest, /^[0-9a-f]{64}$/);
      assert.equal(fsnap.dispatch, null);
      assert.equal(fsnap.consentId, null);

      const fromLocalPath = await previewFinder(runtime, owner.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.ownerRepo2, 'repo-file.txt')],
      }));
      assert.equal(fromLocalPath.status, 200, await fromLocalPath.clone().text());
      assert.equal((await fromLocalPath.json()).resources[0].path, join(fixture.ownerRepo2, 'repo-file.txt'));

      // Outside every approved root is refused (lexical check).
      const outside = await previewFinder(runtime, owner.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.outside, 'outside.txt')],
      }));
      assert.equal(outside.status, 400);
      assert.equal((await outside.json()).code, 'capture/path-outside-roots');

      // A symlink inside the root that resolves outside is refused (realpath check).
      const escape = await previewFinder(runtime, owner.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.ownerRepo, 'escape-link.txt')],
      }));
      assert.equal(escape.status, 400);
      assert.equal((await escape.json()).code, 'capture/path-escape');

      // The other workspace's repo is NOT a root for the owner workspace.
      const foreignRoot = await previewFinder(runtime, owner.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.secondRepo, 'secret.txt')],
      }));
      assert.equal(foreignRoot.status, 400);
      assert.equal((await foreignRoot.json()).code, 'capture/path-outside-roots');

      // Account B cannot preview in the owner workspace (w58 denies → 404, no oracle).
      const crossPreview = await previewFinder(runtime, other.cookie, finderBody(seeds.ownerWorkspaceId, {
        selection: [join(fixture.ownerRepo, 'notes.txt')],
      }));
      assert.equal(crossPreview.status, 404);
      assert.equal((await crossPreview.json()).code, 'authz/not-found');

      // Account B CAN preview its own workspace's project root.
      const ownPreview = await previewFinder(runtime, other.cookie, finderBody(accounts.second.workspaceId, {
        selection: [join(fixture.secondRepo, 'secret.txt')],
      }));
      assert.equal(ownPreview.status, 200, await ownPreview.clone().text());
      assert.equal((await ownPreview.json()).workspaceId, accounts.second.workspaceId);
    });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 2. Finder preview → digest-bound consent → metadata-only dispatch → complete.
//    list/audit/by-id are scoped to the caller's account + readable workspace.
// ---------------------------------------------------------------------------
test('V6.4 capture routes: finder preview → consent → metadata-only dispatch → complete; other account sees nothing', async () => {
  const provider = await startIdp();
  try {
    await withCaptureRuntime(provider, async (runtime, fixture) => {
      const accounts = await prepareAccounts(runtime, fixture);
      const { owner, other, seeds } = accounts;
      await optIn(runtime, owner.cookie);

      const notes = join(fixture.ownerRepo, 'notes.txt');
      const planPath = join(fixture.ownerRepo, 'plan.md');
      const created = await previewFinder(runtime, owner.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [notes, planPath] }));
      assert.equal(created.status, 200, await created.clone().text());
      const preview = await created.json();
      assert.equal(preview.state, 'previewed');
      assert.equal(preview.kind, 'finder');
      assert.equal(preview.label, 'Review Code');
      assert.equal(preview.resources.length, 2);
      assert.deepEqual(preview.resources.map((r) => r.path), [notes, planPath].sort());
      const previewId = preview.previewId;

      // consent errors happen before any dispatch exists
      const wrongDigest = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/consent`, { digest: '0'.repeat(64), confirm: true });
      assert.equal(wrongDigest.status, 409);
      assert.equal((await wrongDigest.json()).code, 'capture/preview-changed');
      const noConfirm = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/consent`, { digest: preview.previewDigest });
      assert.equal(noConfirm.status, 400);
      assert.equal((await noConfirm.json()).code, 'capture/confirmation-required');
      const extraField = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/consent`,
        { digest: preview.previewDigest, confirm: true, resources: [{ path: notes }] });
      assert.equal(extraField.status, 400);
      assert.equal((await extraField.json()).code, 'capture/invalid-request');

      // Account B in its own workspace cannot read or mutate A's preview.
      assert.equal((await getWithCookie(runtime.app, `/api/v1/capture/previews/${previewId}`, other.cookie)).status, 404);
      assert.equal((await capturePost(runtime, other.cookie,
        `/api/v1/capture/previews/${previewId}/consent`,
        { digest: preview.previewDigest, confirm: true })).status, 404);
      const otherList = await (await getWithCookie(runtime.app, '/api/v1/capture/previews', other.cookie)).json();
      assert.equal(otherList.previews.some((p) => p.previewId === previewId), false, 'B list excludes A preview');
      const otherAuditPreview = await getWithCookie(runtime.app,
        `/api/v1/capture/audit?previewId=${encodeURIComponent(previewId)}`, other.cookie);
      assert.equal(otherAuditPreview.status, 404, 'B cannot read A audit events');
      const otherAudit = await (await getWithCookie(runtime.app, '/api/v1/capture/audit', other.cookie)).json();
      assert.equal(otherAudit.events.some((e) => e.previewId === previewId), false);
      const otherDispatch = await getWithCookie(runtime.app,
        `/api/v1/capture/consents/${encodeURIComponent(previewId)}/dispatch`, other.cookie);
      assert.equal(otherDispatch.status, 404);
      // B cannot list the owner workspace either.
      const crossList = await getWithCookie(runtime.app,
        `/api/v1/capture/previews?workspaceId=${encodeURIComponent(seeds.ownerWorkspaceId)}`, other.cookie);
      assert.equal(crossList.status, 404);
      assert.equal((await crossList.json()).code, 'authz/not-found');

      // Owner list/get; list filters validate.
      const ownerList = await (await getWithCookie(runtime.app,
        `/api/v1/capture/previews?workspaceId=${encodeURIComponent(seeds.ownerWorkspaceId)}`, owner.cookie)).json();
      assert.equal(ownerList.previews.some((p) => p.previewId === previewId), true);
      const badKind = await getWithCookie(runtime.app, '/api/v1/capture/previews?kind=clipboard', owner.cookie);
      assert.equal(badKind.status, 400);
      assert.equal((await badKind.json()).code, 'capture/invalid-request');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/previews/${previewId}`, owner.cookie)).status, 200);

      // Explicit consent: exact digest + confirm:true → metadata-only dispatch.
      const consentRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/consent`,
        { digest: preview.previewDigest, confirm: true });
      assert.equal(consentRes.status, 200, await consentRes.clone().text());
      const consented = await consentRes.json();
      assert.equal(consented.state, 'consented');
      assert.ok(consented.dispatch);
      assert.equal(consented.consentId, consented.dispatch.dispatchId);
      const dispatch = consented.dispatch;
      assert.equal(dispatch.kind, 'finder');
      assert.equal(dispatch.action, 'review_code');
      assert.equal(dispatch.workspaceId, seeds.ownerWorkspaceId);
      assert.deepEqual(dispatch.resources.map((r) => r.path), [notes, planPath].sort());
      assert.equal(dispatch.selectedResourcesOnly, true);
      assert.equal(dispatch.backgroundCapture, false);
      assert.equal(dispatch.clipboardPolling, false);
      assert.equal(dispatch.screenshot, null);
      const dispatchText = JSON.stringify(dispatch);
      assert.equal(/dataUrl|"bytes"|"pixels"|clipboardText|imageData/.test(dispatchText), false,
        'dispatch is metadata only — no bytes/pixels/clipboard');
      assert.match(dispatch.grantId, /^w58_/);

      // The metadata dispatch is readable by consent id while consented.
      const dispatchRes = await getWithCookie(runtime.app,
        `/api/v1/capture/consents/${encodeURIComponent(consented.consentId)}/dispatch`, owner.cookie);
      assert.equal(dispatchRes.status, 200);
      assert.equal(dispatchRes.headers.get('cache-control'), 'no-store');
      assert.deepEqual((await dispatchRes.json()).dispatch, dispatch);

      // Consent is single-use.
      const replay = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/consent`,
        { digest: preview.previewDigest, confirm: true });
      assert.equal(replay.status, 409);
      assert.equal((await replay.json()).code, 'capture/invalid-state');

      // complete() closes the plan and invalidates getDispatch immediately.
      const completedRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/complete`);
      assert.equal(completedRes.status, 200);
      const completed = await completedRes.json();
      assert.equal(completed.state, 'completed');
      assert.equal(completed.dispatch, null);
      assert.equal(completed.consentId, null);
      const afterComplete = await getWithCookie(runtime.app,
        `/api/v1/capture/consents/${encodeURIComponent(consented.consentId)}/dispatch`, owner.cookie);
      assert.equal(afterComplete.status, 409);
      assert.equal((await afterComplete.json()).code, 'capture/invalid-state');
      const completeAgain = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${previewId}/complete`);
      assert.equal(completeAgain.status, 409);

      // Audit is available to the creator and redacted (no paths or digest).
      const auditRes = await getWithCookie(runtime.app,
        `/api/v1/capture/audit?previewId=${encodeURIComponent(previewId)}&limit=50`, owner.cookie);
      assert.equal(auditRes.status, 200);
      const audit = await auditRes.json();
      assert.ok(audit.events.length >= 3, 'preview/consent/dispatch audit events exist');
      const auditText = JSON.stringify(audit.events);
      assert.equal(auditText.includes(fixture.ownerRepo), false, 'audit never carries a filesystem path');
      assert.equal(auditText.includes(preview.previewDigest), false, 'audit never carries the preview digest');
      assert.ok(audit.events.some((e) => e.type === 'preview_created'));
      assert.ok(audit.events.some((e) => e.type === 'consent_granted'));
      assert.ok(audit.events.some((e) => e.type === 'dispatch_completed'));

      // Unknown preview ids / bad ids are a 404 with the capture envelope.
      const missing = await getWithCookie(runtime.app, '/api/v1/capture/previews/pv_does_not_exist', owner.cookie);
      assert.equal(missing.status, 404);
      assert.equal((await missing.json()).code, 'capture/not-found');
    });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 3. cancel / deny / revoke / fail / complete, TTL expiry, opt-in withdrawal.
// ---------------------------------------------------------------------------
test('V6.4 capture routes: cancel/deny/revoke/fail close the plan; expiry and opt-in-off invalidate dispatch', async () => {
  const provider = await startIdp();
  let clockMs = Date.parse('2026-12-22T00:00:00.000Z');
  try {
    await withCaptureRuntime(provider, async (runtime, fixture) => {
      const accounts = await prepareAccounts(runtime, fixture);
      const { owner, seeds } = accounts;
      await optIn(runtime, owner.cookie);
      const notes = join(fixture.ownerRepo, 'notes.txt');
      const startPreview = async () => {
        const res = await previewFinder(runtime, owner.cookie,
          finderBody(seeds.ownerWorkspaceId, { selection: [notes] }));
        assert.equal(res.status, 200, await res.clone().text());
        return res.json();
      };
      const stateOf = async (previewId) =>
        (await (await getWithCookie(runtime.app, `/api/v1/capture/previews/${previewId}`, owner.cookie)).json()).state;

      // cancel
      const pCancel = await startPreview();
      const cancelledRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pCancel.previewId}/cancel`, { reason: 'user closed the sheet' });
      assert.equal(cancelledRes.status, 200);
      assert.equal((await cancelledRes.json()).state, 'cancelled');
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pCancel.previewId}/cancel`, {})).status, 409);

      // deny
      const pDeny = await startPreview();
      const deniedRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pDeny.previewId}/deny`, { reason: 'not now' });
      assert.equal(deniedRes.status, 200);
      assert.equal((await deniedRes.json()).state, 'denied');
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pDeny.previewId}/revoke`, {})).status, 409, 'denied is terminal');

      // revoke
      const pRevoke = await startPreview();
      const revokedRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pRevoke.previewId}/revoke`, { reason: 'scope changed' });
      assert.equal(revokedRes.status, 200);
      assert.equal((await revokedRes.json()).state, 'revoked');

      // consent → fail
      const pFail = await startPreview();
      const failConsent = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pFail.previewId}/consent`,
        { digest: pFail.previewDigest, confirm: true });
      assert.equal(failConsent.status, 200);
      const failDispatch = (await failConsent.json()).dispatch;
      const failedRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pFail.previewId}/fail`, { reason: 'executor is not wired' });
      assert.equal(failedRes.status, 200);
      const failed = await failedRes.json();
      assert.equal(failed.state, 'failed');
      assert.equal(failed.outcome.status, 'failed');
      assert.equal(failed.dispatch, null);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/consents/${encodeURIComponent(failDispatch.dispatchId)}/dispatch`, owner.cookie)).status, 409);
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pFail.previewId}/complete`)).status, 409, 'failed is terminal');

      // consent → cancel removes the dispatch before any completion
      const pCancelAfter = await startPreview();
      const c2 = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pCancelAfter.previewId}/consent`,
        { digest: pCancelAfter.previewDigest, confirm: true });
      assert.equal(c2.status, 200);
      const d2 = (await c2.json()).dispatch;
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pCancelAfter.previewId}/cancel`, {})).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/consents/${encodeURIComponent(d2.dispatchId)}/dispatch`, owner.cookie)).status, 409);
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pCancelAfter.previewId}/complete`)).status, 409);

      // Finder permission request is not applicable (explicit-only, no TCC state).
      const pNoPerm = await startPreview();
      const noPerm = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pNoPerm.previewId}/permission/request`, {});
      assert.equal(noPerm.status, 400);
      assert.equal((await noPerm.json()).code, 'capture/permission-not-needed');

      // TTL expiry with the injected clock.
      const pExpire = await startPreview();
      clockMs += 1_001; // capturePreviewTtlMs: 1000
      const expiredConsent = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pExpire.previewId}/consent`,
        { digest: pExpire.previewDigest, confirm: true });
      assert.equal(expiredConsent.status, 409);
      assert.equal((await expiredConsent.json()).code, 'capture/expired');
      assert.equal(await stateOf(pExpire.previewId), 'expired');
      const expiredList = await (await getWithCookie(runtime.app,
        '/api/v1/capture/previews?state=expired', owner.cookie)).json();
      assert.ok(expiredList.previews.some((p) => p.previewId === pExpire.previewId), 'state filter finds expired preview');

      // Withdrawing finder opt-in immediately revokes an outstanding consent.
      const pOptOut = await startPreview();
      const c3 = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pOptOut.previewId}/consent`,
        { digest: pOptOut.previewDigest, confirm: true });
      assert.equal(c3.status, 200);
      const d3 = (await c3.json()).dispatch;
      const outRes = await requestWithCookie(runtime.app, 'PUT', '/api/v1/capture/opt-in',
        { cookie: owner.cookie, body: { finder: false } });
      assert.equal(outRes.status, 200);
      const out = await outRes.json();
      assert.equal(out.optIn.finder, false);
      assert.equal(out.optIn.screenshots, true, 'families toggle separately');
      assert.ok(out.revokedIds.includes(pOptOut.previewId), 'opt-in-off revoked the active finder preview');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/consents/${encodeURIComponent(d3.dispatchId)}/dispatch`, owner.cookie)).status, 409);
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${pOptOut.previewId}/complete`)).status, 409);
      const disabledAgain = await previewFinder(runtime, owner.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [notes] }));
      assert.equal(disabledAgain.status, 400);
      assert.equal((await disabledAgain.json()).code, 'capture/feature-disabled');

      // Re-enable so the rest of the runtime is left as the owner had it.
      const back = await requestWithCookie(runtime.app, 'PUT', '/api/v1/capture/opt-in',
        { cookie: owner.cookie, body: { finder: true } });
      assert.equal(back.status, 200);
    }, { captureNow: () => clockMs, capturePreviewTtlMs: 1000 });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 4. Screenshot metadata preview: exact origin allowlist, explicit permission
//    request/resolve, crop/redaction metadata in the dispatch — never pixels.
// ---------------------------------------------------------------------------
test('V6.4 capture routes: screenshot metadata preview rejects foreign origins; permission request/resolve changes the digest; dispatch has no pixels', async () => {
  const provider = await startIdp();
  try {
    await withCaptureRuntime(provider, async (runtime, fixture, dir) => {
      const accounts = await prepareAccounts(runtime, fixture);
      const { owner, seeds } = accounts;
      await optIn(runtime, owner.cookie);
      const ws = seeds.ownerWorkspaceId;

      // The injected server allowlist includes a wildcard entry: it is discarded.
      const foreign = await previewScreenshot(runtime, owner.cookie,
        screenshotBody(ws, { origin: 'https://evil.example' }));
      assert.equal(foreign.status, 400);
      assert.equal((await foreign.json()).code, 'capture/origin-not-allowed');

      // Malformed origins fail closed (no file:, credentials, path).
      for (const origin of ['file:///etc/passwd', 'https://user:pw@app.example.com', 'https://app.example.com/path']) {
        const res = await previewScreenshot(runtime, owner.cookie, screenshotBody(ws, { origin }));
        assert.equal(res.status, 400, origin);
        assert.match((await res.json()).code, /^capture\/(invalid-origin|origin-not-allowed)$/);
      }

      // The request's Origin header is never an allowlist source.
      const headerSpoof = await requestWithCookie(runtime.app, 'POST', '/api/v1/capture/screenshots/preview', {
        cookie: owner.cookie,
        headers: { origin: 'https://spoof.example' },
        body: screenshotBody(ws, { origin: 'https://spoof.example' }),
      });
      // The global same-origin fence may already answer 403; either way a
      // request Origin header can never add itself to the allowlist.
      assert.ok([400, 403].includes(headerSpoof.status), `spoofed Origin status ${headerSpoof.status}`);
      if (headerSpoof.status === 400) {
        assert.equal((await headerSpoof.json()).code, 'capture/origin-not-allowed');
      }

      // Owner settings file is a server-side source (no request field adds it).
      writeFileSync(join(dir, 'capture-settings.json'), JSON.stringify({ allowedOrigins: ['https://owner.example.com'] }));
      const fromFile = await previewScreenshot(runtime, owner.cookie,
        screenshotBody(ws, { origin: 'https://owner.example.com' }));
      assert.equal(fromFile.status, 200, await fromFile.clone().text());

      // Non-owner B cannot preview in the owner workspace.
      const cross = await previewScreenshot(runtime, accounts.other.cookie, screenshotBody(ws));
      assert.equal(cross.status, 404);
      assert.equal((await cross.json()).code, 'authz/not-found');

      // Invalid metadata shapes are rejected before a preview exists.
      const noImage = screenshotBody(ws);
      delete noImage.image;
      const noImageRes = await previewScreenshot(runtime, owner.cookie, noImage);
      assert.equal(noImageRes.status, 400);
      assert.equal((await noImageRes.json()).code, 'capture/invalid-image');
      const withBytes = await previewScreenshot(runtime, owner.cookie, screenshotBody(ws, {
        image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048, dataUrl: 'data:image/png;base64,AAAA' },
      }));
      assert.equal(withBytes.status, 400);
      assert.equal((await withBytes.json()).code, 'capture/invalid-image');
      const svg = await previewScreenshot(runtime, owner.cookie, screenshotBody(ws, {
        image: { mimeType: 'image/svg+xml', width: 800, height: 600 },
      }));
      assert.equal(svg.status, 400);
      assert.equal((await svg.json()).code, 'capture/unsupported-format');

      // Valid preview: metadata + crop + redaction rectangles only.
      const created = await previewScreenshot(runtime, owner.cookie, screenshotBody(ws, {
        crop: { x: 10, y: 20, width: 400, height: 300 },
        redactions: [{ x: 25, y: 25, width: 50, height: 50, reason: 'email field' }],
      }));
      assert.equal(created.status, 200, await created.clone().text());
      const preview = await created.json();
      assert.equal(preview.state, 'previewed');
      assert.equal(preview.kind, 'screenshot');
      assert.equal(preview.permission.state, 'not-determined');
      assert.equal(preview.permission.satisfied, false);
      assert.equal(preview.screenshot.origin, CAPTURE_ORIGIN);
      assert.equal(preview.screenshot.image.width, 800);
      assert.equal(preview.screenshot.image.height, 600);
      assert.equal(preview.screenshot.image.pixelCount, 480000);
      assert.deepEqual(preview.screenshot.crop, { x: 10, y: 20, width: 400, height: 300 });
      assert.equal(preview.screenshot.redactions.length, 1);
      assert.equal(preview.screenshot.redactions[0].reason, 'email field');
      assert.equal(JSON.stringify(preview).includes('data:image'), false, 'no image bytes in a preview');
      assert.equal(preview.dispatch, null);

      // Consent is blocked until permission is satisfied.
      const blocked = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/consent`,
        { digest: preview.previewDigest, confirm: true });
      assert.equal(blocked.status, 400);
      assert.equal((await blocked.json()).code, 'capture/permission-required');

      // Explicit permission request (state only; no OS prompt is made here).
      const requested = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/permission/request`, {});
      assert.equal(requested.status, 200);
      const pending = await requested.json();
      assert.equal(pending.state, 'permission_pending');
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/permission/request`, {})).status, 409,
      'cannot re-request while pending');
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/consent`,
        { digest: preview.previewDigest, confirm: true })).status, 409);

      // resolve needs a real boolean.
      const badResolve = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/permission/resolve`, { granted: 'yes' });
      assert.equal(badResolve.status, 400);
      assert.equal((await badResolve.json()).code, 'capture/invalid-request');

      const grantedRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/permission/resolve`, { granted: true });
      assert.equal(grantedRes.status, 200, await grantedRes.clone().text());
      const granted = await grantedRes.json();
      assert.equal(granted.state, 'previewed');
      assert.equal(granted.permission.state, 'granted');
      assert.notEqual(granted.previewDigest, preview.previewDigest, 'a permission grant changes the digest');

      // The pre-grant digest is stale.
      const staleConsent = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/consent`,
        { digest: preview.previewDigest, confirm: true });
      assert.equal(staleConsent.status, 409);
      assert.equal((await staleConsent.json()).code, 'capture/preview-changed');

      const consentRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/consent`,
        { digest: granted.previewDigest, confirm: true });
      assert.equal(consentRes.status, 200, await consentRes.clone().text());
      const consented = await consentRes.json();
      assert.equal(consented.state, 'consented');
      assert.equal(consented.dispatch.kind, 'screenshot');
      assert.equal(consented.dispatch.screenshot.origin, CAPTURE_ORIGIN);
      assert.deepEqual(consented.dispatch.screenshot.crop, { x: 10, y: 20, width: 400, height: 300 });
      assert.deepEqual(consented.dispatch.screenshot.redactions.map((r) => [r.x, r.y, r.width, r.height]),
        [[25, 25, 50, 50]]);
      assert.equal(consented.dispatch.backgroundCapture, false);
      assert.equal(consented.dispatch.clipboardPolling, false);
      const dispatchText = JSON.stringify(consented.dispatch);
      assert.equal(/data:image|base64|"bytes"|"pixels"|pixelData|clipboardText/.test(dispatchText), false,
        'screenshot dispatch carries normalized metadata only');
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview.previewId}/complete`)).status, 200);

      // Denied permission is terminal and cannot be consented.
      const created2 = await previewScreenshot(runtime, owner.cookie, screenshotBody(ws));
      const preview2 = await created2.json();
      await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview2.previewId}/permission/request`, {});
      const deniedRes = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview2.previewId}/permission/resolve`, { granted: false });
      assert.equal(deniedRes.status, 200, await deniedRes.clone().text());
      const denied = await deniedRes.json();
      assert.equal(denied.state, 'denied');
      const afterDeny = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview2.previewId}/consent`,
        { digest: denied.previewDigest, confirm: true });
      assert.equal(afterDeny.status, 409);
      assert.equal((await afterDeny.json()).code, 'capture/invalid-state');
      assert.equal((await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${preview2.previewId}/permission/request`, {})).status, 409);
    }, { captureAllowedOrigins: ['*', CAPTURE_ORIGIN] });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 5. Redacted audit sink (existing audit_events table + optional hook),
//    post-preview filesystem/root changes revoke before dispatch, no timers.
// ---------------------------------------------------------------------------
test('V6.4 capture routes: redacted audit sink writes audit_events; a changed file or removed root revokes before dispatch; block has no timer/clipboard/capture', async () => {
  const provider = await startIdp();
  const sinkEvents = [];
  try {
    await withCaptureRuntime(provider, async (runtime, fixture) => {
      const accounts = await prepareAccounts(runtime, fixture);
      const { owner, seeds } = accounts;
      await optIn(runtime, owner.cookie);
      const ws = seeds.ownerWorkspaceId;

      // A file that is changed after the preview → consent must revoke.
      const mutable = join(fixture.ownerRepo, 'mutable.txt');
      writeFileSync(mutable, 'original bytes\n');
      const first = await (await previewFinder(runtime, owner.cookie,
        finderBody(ws, { selection: [mutable] }))).json();
      assert.equal(first.state, 'previewed');
      writeFileSync(mutable, 'changed bytes that are longer\n');
      const changed = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${first.previewId}/consent`,
        { digest: first.previewDigest, confirm: true });
      assert.equal(changed.status, 403);
      const changedBody = await changed.json();
      assert.equal(changedBody.code, 'capture/authorization-revoked');
      assert.equal(changedBody.reason, 'path-changed');
      assert.equal(changedBody.previewId, first.previewId);
      const revoked = await (await getWithCookie(runtime.app,
        `/api/v1/capture/previews/${first.previewId}`, owner.cookie)).json();
      assert.equal(revoked.state, 'revoked');
      assert.equal(revoked.dispatch, null);

      // A symlink swapped in after the preview is also caught.
      const swappable = join(fixture.ownerRepo, 'swappable.txt');
      writeFileSync(swappable, 'swap me\n');
      const second = await (await previewFinder(runtime, owner.cookie,
        finderBody(ws, { selection: [swappable] }))).json();
      unlinkSync(swappable);
      symlinkSync(join(fixture.outside, 'outside.txt'), swappable);
      const swapped = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${second.previewId}/consent`,
        { digest: second.previewDigest, confirm: true });
      assert.equal(swapped.status, 403);
      assert.equal((await swapped.json()).code, 'capture/authorization-revoked');

      // A greenfield drag onto a new destination? Not needed here.

      // Removing every approved root after the preview revokes at consent.
      const finalFile = join(fixture.ownerRepo, 'plan.md');
      const third = await (await previewFinder(runtime, owner.cookie,
        finderBody(ws, { selection: [finalFile] }))).json();
      runtime.db.prepare('UPDATE projects SET repo_path = NULL WHERE id = ?').run(seeds.ownerProjectId);
      runtime.db.prepare('DELETE FROM repositories WHERE id = ?').run('r_w133_owner');
      const rootGone = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${third.previewId}/consent`,
        { digest: third.previewDigest, confirm: true });
      assert.equal(rootGone.status, 403);
      const rootGoneBody = await rootGone.json();
      assert.equal(rootGoneBody.code, 'capture/authorization-revoked');
      assert.ok(['roots-unavailable', 'path-outside-roots'].includes(rootGoneBody.reason), String(rootGoneBody.reason));

      // Audit sink hook received exactly the policy's redacted events.
      assert.ok(sinkEvents.some((e) => e.type === 'preview_created'));
      assert.ok(sinkEvents.some((e) => e.type === 'preview_revoked'));
      assert.ok(sinkEvents.some((e) => e.type === 'preview_revoked'
        && JSON.stringify(e.detail ?? {}).includes('path-changed')), 'service preflight revocation reason recorded');
      const sinkText = JSON.stringify(sinkEvents);
      assert.equal(sinkText.includes(fixture.ownerRepo), false, 'sink events never carry filesystem paths');
      assert.equal(sinkText.includes(third.previewDigest), false, 'sink events never carry digests');

      // Existing audit_events table rows: user attributed, redacted payload.
      const rows = runtime.db.prepare("SELECT * FROM audit_events WHERE action LIKE 'capture.%' ORDER BY rowid ASC").all();
      assert.ok(rows.length >= 4, 'capture events were persisted to the existing audit log');
      assert.ok(rows.every((row) => String(row.action).startsWith('capture.')));
      const ownerRows = rows.filter((row) => row.user_id === accounts.ownerUserId);
      assert.ok(ownerRows.length >= 1, 'request principal attributed on the audit row');
      assert.ok(ownerRows.every((row) => row.tenant_id === accounts.tenantId));
      const rowText = JSON.stringify(rows);
      assert.equal(rowText.includes(fixture.ownerRepo), false);
      assert.equal(rowText.includes(third.previewDigest), false);
      assert.equal(/clipboardText|dataUrl|pixels/.test(rowText), false);

      const status = runtime.captureService.status();
      assert.equal(status.auditSink.configured, true);
      assert.equal(status.auditSink.failures, 0, 'healthy sink has no failures');
      assert.ok(status.auditSink.delivered >= rows.length, 'sink watermark advanced');

      // Static proof: the capture block contains no timer/clipboard/capture API.
      const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
      const start = source.indexOf('// --- V6.4 §9 U04 explicit capture consent routes');
      const end = source.indexOf('// --- V6.4 O03 safe repair API', start);
      assert.ok(start > 0 && end > start, 'capture route block found');
      const block = source.slice(start, end);
      for (const forbidden of ['setInterval(', 'setTimeout(', 'navigator.clipboard', 'clipboard.read', 'readClipboard',
        'screencapture', 'CGPreflightScreenCaptureAccess', 'CGRequestScreenCaptureAccess', 'execFile(', 'spawn(',
        'readFileSync(join(fixture']) {
        assert.equal(block.includes(forbidden), false, `capture block must not use ${forbidden}`);
      }
      assert.ok(block.includes('body.userInitiated !== true'), 'route refuses a missing literal user gesture');
      assert.ok(block.includes('captureRootsFor'), 'roots come from the server provider');
      assert.ok(block.includes("SELECT repo_path AS root FROM projects"), 'projects.repo_path is a root source');
      assert.ok(block.includes("SELECT local_path AS root FROM repositories"), 'repositories.local_path is a root source');
      assert.ok(block.includes("trimmed.includes('*')"), 'wildcard origins are discarded');
      assert.ok(block.includes('captureContext.run(ctx'), 'per-request principal context is bound to the service call');
      assert.ok(block.includes('captureAccountActive(ctx)'), 'the live account is re-checked');
    }, { captureAuditSink: (event) => sinkEvents.push(event) });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 6. Per-request w58 project share: a write grant lets account B preview the
//    owner's project root; read-only does not; revoking blocks consent.
// ---------------------------------------------------------------------------
test('V6.4 capture routes: explicit w58 project write share admits B to the owner root and revoking it blocks consent', async () => {
  const provider = await startIdp();
  try {
    await withCaptureRuntime(provider, async (runtime, fixture) => {
      const accounts = await prepareAccounts(runtime, fixture);
      const { owner, other, seeds } = accounts;
      await optIn(runtime, owner.cookie);
      const notes = join(fixture.ownerRepo, 'notes.txt');

      const createShare = (actions) => requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        cookie: owner.cookie,
        body: {
          accountId: accounts.secondAccountId,
          resourceType: 'project',
          resourceId: seeds.ownerProjectId,
          actions,
        },
      });
      const revokeShare = (shareId) => requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, { cookie: owner.cookie, body: {} });

      // read-only share: w58 read passes, but capture requires write.
      const readGrantRes = await createShare(['read']);
      assert.equal(readGrantRes.status, 201, await readGrantRes.clone().text());
      const readShare = (await readGrantRes.json()).share;
      const readDenied = await previewFinder(runtime, other.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [notes] }));
      assert.equal(readDenied.status, 404);
      assert.equal((await readDenied.json()).code, 'authz/not-found');
      assert.equal((await revokeShare(readShare.id)).status, 200);

      // write share: B may preview the shared project's repo root.
      const writeGrantRes = await createShare(['write']);
      assert.equal(writeGrantRes.status, 201, await writeGrantRes.clone().text());
      const writeShare = (await writeGrantRes.json()).share;
      const sharedPreviewRes = await previewFinder(runtime, other.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [notes] }));
      assert.equal(sharedPreviewRes.status, 200, await sharedPreviewRes.clone().text());
      const sharedPreview = await sharedPreviewRes.json();
      assert.equal(sharedPreview.workspaceId, seeds.ownerWorkspaceId);
      assert.equal(sharedPreview.resources[0].path, notes);
      // Both roots of the SAME shared project are usable (repo_path and the
      // project's repositories.local_path).
      const sharedLocal = await previewFinder(runtime, other.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [join(fixture.ownerRepo2, 'repo-file.txt')] }));
      assert.equal(sharedLocal.status, 200, await sharedLocal.clone().text());
      // A DIFFERENT owner project in the same workspace is not a root for B.
      const privateRepo = join(fixture.outside, '..', 'owner-private-repo');
      mkdirSync(privateRepo, { recursive: true });
      writeFileSync(join(privateRepo, 'private.txt'), 'private owner project\n');
      const privateRoot = realpathSync(privateRepo);
      runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status, repo_path)
        VALUES (?,?,?,?,?,?)`)
        .run('p_w133_owner_private', seeds.ownerWorkspaceId, 'W133 Unshared Owner Project', 'existing', 'active', privateRoot);
      const otherRoot = await previewFinder(runtime, other.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [join(privateRoot, 'private.txt')] }));
      assert.equal(otherRoot.status, 400);
      assert.equal((await otherRoot.json()).code, 'capture/path-outside-roots');
      // The owner can still use that project's root.
      const ownerPrivate = await previewFinder(runtime, owner.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [join(privateRoot, 'private.txt')] }));
      assert.equal(ownerPrivate.status, 200, await ownerPrivate.clone().text());

      // The shared member still cannot read previews the owner created earlier.
      const ownerPreview = await previewFinder(runtime, owner.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [notes] }));
      const ownerPreviewBody = await ownerPreview.json();
      assert.equal(ownerPreview.status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/previews/${ownerPreviewBody.previewId}`, other.cookie)).status, 404,
      'w58 share does not expose another account\'s preview');
      const sharedList = await (await getWithCookie(runtime.app,
        `/api/v1/capture/previews?workspaceId=${encodeURIComponent(seeds.ownerWorkspaceId)}`, other.cookie)).json();
      assert.ok(sharedList.previews.some((p) => p.previewId === sharedPreview.previewId));
      assert.equal(sharedList.previews.some((p) => p.previewId === ownerPreviewBody.previewId), false);

      // Revoke the grant → the next request re-checks w58 and hides the preview
      // (404, never an existence oracle). The service is not called at all.
      assert.equal((await revokeShare(writeShare.id)).status, 200);
      const consentAfterRevoke = await capturePost(runtime, other.cookie,
        `/api/v1/capture/previews/${sharedPreview.previewId}/consent`,
        { digest: sharedPreview.previewDigest, confirm: true });
      assert.equal(consentAfterRevoke.status, 404);
      const revokedBody = await consentAfterRevoke.json();
      assert.equal(revokedBody.code, 'capture/not-found');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/previews/${sharedPreview.previewId}`, other.cookie)).status, 404);
      const afterList = await (await getWithCookie(runtime.app, '/api/v1/capture/previews', other.cookie)).json();
      assert.equal(afterList.previews.some((p) => p.previewId === sharedPreview.previewId), false);
      // The owner cannot see B's preview either: previews are creator-scoped.
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/capture/previews/${sharedPreview.previewId}`, owner.cookie)).status, 404);

      // A new preview after the revoke is refused again.
      const afterRevoke = await previewFinder(runtime, other.cookie,
        finderBody(seeds.ownerWorkspaceId, { selection: [notes] }));
      assert.equal(afterRevoke.status, 404);

      // Re-granting write allows the still-live preview to be consented: the
      // denial happened at the route gate and did not consume the preview.
      const reGrantRes = await createShare(['write']);
      assert.equal(reGrantRes.status, 201);
      const consented = await capturePost(runtime, other.cookie,
        `/api/v1/capture/previews/${sharedPreview.previewId}/consent`,
        { digest: sharedPreview.previewDigest, confirm: true });
      assert.equal(consented.status, 200, await consented.clone().text());
      assert.equal((await consented.json()).state, 'consented');

      // Owner preview/consent still works.
      const ownerConsent = await capturePost(runtime, owner.cookie,
        `/api/v1/capture/previews/${ownerPreviewBody.previewId}/consent`,
        { digest: ownerPreviewBody.previewDigest, confirm: true });
      assert.equal(ownerConsent.status, 200);
    });
  } finally { await provider.close?.(); }
});

// ===========================================================================
// Settings UI VM — the REAL v3-client.js source with a mocked fetch boundary.
// No browser/Playwright; the VM exercises the real functions, escaping and
// request bodies. Opening reads only /opt-in; previews happen on clicks only.
// ===========================================================================
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CLIENT_CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const tick = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const countIn = (haystack, needle) => haystack.split(needle).length - 1;

function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function makeFinderPreview(overrides = {}) {
  const digest = 'a'.repeat(64);
  return {
    schema: 'shall.capture-policy.preview.v1', previewId: 'pv_finder_1', state: 'previewed',
    action: 'review_code', kind: 'finder', label: 'Review Code', description: 'Review selected files',
    workspaceId: 'w_cur', createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z',
    expiresAt: '2026-12-22T00:05:00.000Z', previewDigest: digest,
    resources: [{ path: '/approved/root/notes.txt', name: 'notes.txt', kind: 'file', sizeBytes: 14, canonicalPath: '/approved/root/notes.txt' }],
    screenshot: null, destination: null,
    permission: { id: null, required: false, state: 'not-required', satisfied: true, requestable: false, requestedAt: null, resolvedAt: null },
    plan: {
      action: 'review_code', label: 'Review Code', target: 'workspace', summary: 'Review selected files only',
      sideEffects: ['read_selected_resources'], writesWorkspace: false, requiresDestination: false, destination: null,
      selectedResourcesOnly: true, resourceCount: 1, requiresExplicitConsent: true,
      backgroundCapture: false, clipboardPolling: false,
      permission: { id: null, required: false, state: 'not-required', satisfied: true, requestable: false },
      previewTtlMs: 300000, crop: null, redactionCount: 0,
    },
    authorization: { preview: { checkedAt: '2026-12-22T00:00:00.000Z', grantId: 'w58_ws_w_cur_write' }, dispatch: null },
    consent: null, dispatch: null, outcome: null, closed: null, consentId: null,
    ...overrides,
  };
}

function makeScreenshotPreview(overrides = {}) {
  const digest = 'b'.repeat(64);
  return {
    schema: 'shall.capture-policy.preview.v1', previewId: 'pv_shot_1', state: 'previewed',
    action: 'ask_about', kind: 'screenshot', label: 'Ask about', description: 'Ask about a screenshot',
    workspaceId: 'w_cur', createdAt: '2026-12-22T00:00:00.000Z', updatedAt: '2026-12-22T00:00:00.000Z',
    expiresAt: '2026-12-22T00:05:00.000Z', previewDigest: digest,
    resources: [],
    screenshot: {
      image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048, pixelCount: 480000 },
      origin: 'https://app.example.com', crop: { x: 0, y: 0, width: 800, height: 600 },
      redactions: [{ x: 10, y: 10, width: 40, height: 20, reason: 'email' }],
    },
    destination: null,
    permission: { id: 'screen_recording', required: true, state: 'not-determined', satisfied: false, requestable: true, requestedAt: null, resolvedAt: null },
    plan: {
      action: 'ask_about', label: 'Ask about', target: 'workspace', summary: 'Ask about the selected screenshot',
      sideEffects: [], writesWorkspace: false, requiresDestination: false, destination: null,
      selectedResourcesOnly: true, resourceCount: 0, requiresExplicitConsent: true,
      backgroundCapture: false, clipboardPolling: false,
      permission: { id: 'screen_recording', required: true, state: 'not-determined', satisfied: false, requestable: true },
      previewTtlMs: 300000, crop: { x: 0, y: 0, width: 800, height: 600 }, redactionCount: 1,
    },
    authorization: { preview: { checkedAt: '2026-12-22T00:00:00.000Z', grantId: 'w58_ws_w_cur_write' }, dispatch: null },
    consent: null, dispatch: null, outcome: null, closed: null, consentId: null,
    ...overrides,
  };
}

function makeDispatch(preview, dispatchId = 'cd_test_1') {
  return {
    dispatchId, previewId: preview.previewId, previewDigest: preview.previewDigest,
    action: preview.action, kind: preview.kind, label: preview.label, workspaceId: preview.workspaceId,
    resources: preview.resources, screenshot: preview.screenshot, destination: preview.destination,
    grantId: 'w58_ws_w_cur_write', authorizedAt: '2026-12-22T00:00:05.000Z', target: preview.plan.target,
    writesWorkspace: preview.plan.writesWorkspace, requiresDestination: preview.plan.requiresDestination,
    sideEffects: preview.plan.sideEffects, selectedResourcesOnly: true,
    backgroundCapture: false, clipboardPolling: false,
  };
}

function createCaptureHarness() {
  const elements = new Map();
  let document;
  let uuidSeq = 0;

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0, parentNode: null, firstChild: null,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value); this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() { if (id) elements.delete(`#${id}`); },
      focus() { if (document) document.activeElement = el; },
      blur() {},
      click() { this.dispatch('click', { target: this }); },
      scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) elements.set(`#${value}`, el); },
    });
    return el;
  }

  function pre(idOrSelector, tag = 'div') {
    const el = makeElement(tag);
    if (idOrSelector.startsWith('#') && !idOrSelector.includes(' ')) el.id = idOrSelector.slice(1);
    elements.set(idOrSelector, el);
    return el;
  }

  for (const id of ['#v3-modal', '#v3-modal-box', '#v3-toast']) pre(id).hidden = true;
  pre('#v3-app');
  pre('#v3-main');
  pre('#v3-view');
  pre('#v3-bottom');
  pre('#v3-panel');
  pre('#v3-account-menu');
  pre('#v3-account-button');
  pre('#v3-header .topbar-controls');
  pre('#v3-capture-reason', 'input').value = '';

  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) { this._attrs[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
    getAttribute(name) { if (name.startsWith('data-')) { const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()); if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel]; } return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return elements.get(selector) || null; },
    querySelectorAll() { return []; },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const history = { pushState() {}, replaceState() {}, back() {}, forward() {} };

  const server = {
    calls: [],
    onOptIn: () => ({ status: 200, body: { optIn: { finder: false, screenshots: false }, owner: true } }),
    onOptInPut: (call) => ({ status: 200, body: { optIn: call.body, revokedIds: [] } }),
    onFinderPreview: () => ({ status: 200, body: makeFinderPreview() }),
    onScreenshotPreview: () => ({ status: 200, body: makeScreenshotPreview() }),
    onGetPreview: () => ({ status: 200, body: makeFinderPreview() }),
    onConsent: () => ({ status: 409, body: { error: 'no consent responder', code: 'capture/invalid-state' } }),
    onPermissionRequest: () => ({ status: 200, body: makeScreenshotPreview({ state: 'permission_pending' }) }),
    onPermissionResolve: () => ({ status: 200, body: makeScreenshotPreview() }),
    onAction: (call, id, action) => ({ status: 200, body: { ...makeFinderPreview({ previewId: id }), state: action === 'fail' ? 'failed' : action === 'deny' ? 'denied' : action === 'revoke' ? 'revoked' : action === 'complete' ? 'completed' : 'cancelled' } }),
    onDispatch: () => ({ status: 200, body: { dispatch: makeDispatch(makeFinderPreview()) } }),
    onAudit: () => ({ status: 200, body: { events: [] } }),
  };

  function respond(response) {
    if (!response) return jsonResponse({ error: 'no response' }, 500);
    if (response.networkError) throw new TypeError(response.networkError);
    return jsonResponse(response.body, response.status || 200);
  }

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String(opts.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof opts.body === 'string' && opts.body) { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const call = { raw, pathname: u.pathname, search: u.search, method, body: parsedBody, params: Object.fromEntries(u.searchParams) };
    server.calls.push(call);
    if (u.pathname === '/api/v1/capture/opt-in' && method === 'GET') return respond(await server.onOptIn(call));
    if (u.pathname === '/api/v1/capture/opt-in' && method === 'PUT') return respond(await server.onOptInPut(call));
    if (u.pathname === '/api/v1/capture/finder/preview' && method === 'POST') return respond(await server.onFinderPreview(call));
    if (u.pathname === '/api/v1/capture/screenshots/preview' && method === 'POST') return respond(await server.onScreenshotPreview(call));
    if (u.pathname === '/api/v1/capture/previews' && method === 'GET') return respond(await server.onListPreviews ? server.onListPreviews(call) : { status: 200, body: { previews: [] } });
    let m = /^\/api\/v1\/capture\/previews\/([^/]+)$/.exec(u.pathname);
    if (m && method === 'GET') return respond(await server.onGetPreview(call, decodeURIComponent(m[1])));
    m = /^\/api\/v1\/capture\/previews\/([^/]+)\/permission\/(request|resolve)$/.exec(u.pathname);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      return respond(m[2] === 'request'
        ? await server.onPermissionRequest(call, id) : await server.onPermissionResolve(call, id));
    }
    m = /^\/api\/v1\/capture\/previews\/([^/]+)\/consent$/.exec(u.pathname);
    if (m && method === 'POST') return respond(await server.onConsent(call, decodeURIComponent(m[1])));
    m = /^\/api\/v1\/capture\/previews\/([^/]+)\/(cancel|deny|revoke|complete|fail)$/.exec(u.pathname);
    if (m && method === 'POST') return respond(await server.onAction(call, decodeURIComponent(m[1]), m[2]));
    m = /^\/api\/v1\/capture\/consents\/([^/]+)\/dispatch$/.exec(u.pathname);
    if (m && method === 'GET') return respond(await server.onDispatch(call, decodeURIComponent(m[1])));
    if (u.pathname === '/api/v1/capture/audit' && method === 'GET') return respond(await server.onAudit(call));
    return jsonResponse({ error: 'not found' }, 404);
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    crypto: { randomUUID: () => `uuid-${++uuidSeq}` },
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = CLIENT_SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT_SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${CLIENT_SOURCE.slice(start, stop)}
;globalThis.__captureUi = {
  state, captureUi, captureSettingsHtml, capturePreviewHtml, captureDispatchHtml, capturePanelHtml,
  openCapturePanel, closeCapturePanel, renderCapturePanel, loadCaptureOptIn, setCaptureOptIn,
  previewCaptureFinder, previewCaptureScreenshot, consentCapturePreview, requestCapturePermission,
  resolveCapturePermission, captureAction, loadCaptureDispatch, loadCaptureAudit, bindCapturePanel,
  renderSettings, filterSettingsSections, settingsSearchStatusText, setSettingsSearchQuery,
  setCaptureOptIn, handleViewClick, openSettingsRegistryResult, settingsRegistryCardElement,
  SETTINGS_SEARCH_SECTIONS, SETTINGS_CAPTURE_SEARCH,
  getSettingsSearchQuery: () => settingsSearchQuery,
  setSettingsRoute: (opts = {}) => {
    nav = { route: { workspaceId: opts.workspaceId === undefined ? 'w_cur' : opts.workspaceId, projectId: opts.projectId === undefined ? 'p_cur' : opts.projectId, conversationId: null, folderId: null, view: 'settings', experience: 'professional' } };
    state.projects = [{ id: 'p_cur', name: 'Demo project', workspaceId: 'w_cur' }];
  },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__captureUi;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  api.setSettingsRoute();

  return {
    context, api, document, elements, server, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    html: () => elements.get('#v3-view')?.innerHTML || '',
    modalHtml: () => elements.get('#v3-modal-box')?.innerHTML || '',
    render() { api.renderSettings(); return elements.get('#v3-view')?.innerHTML || ''; },
    setValue(id, value) {
      let el = elements.get(`#${id}`); if (!el) el = pre(`#${id}`, 'input');
      el.value = String(value); return el;
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Settings card / search / CSS / static guarantees.
// ---------------------------------------------------------------------------
test('V6.4 capture UI: supplemental Settings card keeps 15 canonical sections, search matches it, CSS is token-only and the block has no timers', async () => {
  const start = CLIENT_SOURCE.indexOf('// V6.4 §9 U04 — Settings → Capture & consent');
  const end = CLIENT_SOURCE.indexOf('function renderSettings() {', start);
  assert.ok(start > 0 && end > start, 'capture UI block exists');
  const block = CLIENT_SOURCE.slice(start, end);
  assert.ok(block.length > 5000);
  assert.ok(block.includes('Preview Finder selection') && block.includes('Preview screenshot'), 'the two explicit buttons are rendered');
  assert.ok(block.includes('data-capture-state') && block.includes('data-capture-dispatch'));
  assert.ok(block.includes('userInitiated: true'), 'preview POSTs carry the literal gesture marker');
  assert.ok(block.includes("post('/api/v1/capture/finder/preview', body)"));
  assert.ok(block.includes("post('/api/v1/capture/screenshots/preview', body)"));
  assert.ok(block.includes("api('/api/v1/capture/opt-in'"));
  assert.ok(block.includes("method: 'PUT'"), 'opt-in uses PUT');
  assert.ok(block.includes("confirm: true"), 'consent sends literal confirm:true');
  assert.ok(block.includes('No screen capture, clipboard read') || block.includes('No screen capture, clipboard read or background capture'), 'honest no-capture note');
  for (const bad of ['setInterval(', 'setTimeout(', 'localStorage', 'console.', 'navigator.clipboard', 'document.cookie', 'clipboardText', 'data:image']) {
    assert.equal(block.includes(bad), false, `capture UI block must not contain ${bad}`);
  }
  assert.ok(block.includes('esc(p.previewDigest)'), 'the digest is escaped');
  assert.ok(block.includes("['Dispatch ID', dispatch.dispatchId]") && block.includes('esc(value == null'), 'dispatch fields are rendered through esc()');
  // CSS
  const cssStart = CLIENT_CSS.indexOf('V6.4 §9 U04 — Settings → Capture & consent');
  assert.ok(cssStart > 0, 'capture CSS section exists');
  const cssTail = CLIENT_CSS.slice(cssStart);
  assert.ok(cssTail.length > 700);
  assert.ok(cssTail.includes('.capture-panel') && cssTail.includes('.capture-dispatch') && cssTail.includes('.capture-grid'));
  assert.ok(cssTail.includes('var(--surface)') && cssTail.includes('var(--line)'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssTail), false, 'no fixed hex colours');
  assert.equal(cssTail.includes('url(') || cssTail.includes('@import'), false, 'no external assets');
  assert.ok(cssTail.includes('overflow-wrap: anywhere') && cssTail.includes('min-width: 0'));
  assert.ok(cssTail.includes('@media (max-width: 720px)') && cssTail.includes('@media (max-width: 520px)'));

  const h = createCaptureHarness();
  const html = h.render();
  assert.equal(countIn(html, 'data-settings-section="'), 15, 'all 15 canonical section cards remain');
  assert.equal(countIn(html, 'data-settings-card="capture"'), 1, 'capture card rendered once');
  assert.ok(html.includes('id="v3-capture-section"') && html.includes('Capture &amp; consent'));
  assert.ok(html.includes('id="v3-capture-open"'));
  assert.ok(/data-settings-card="capture"(?![^>]*hidden)/.test(html), 'visible with no search');
  assert.equal(h.api.SETTINGS_SEARCH_SECTIONS.length, 15, 'canonical index stays 15');
  const captureFilter = h.api.filterSettingsSections('capture');
  assert.equal(captureFilter.matchedIds.length, 0, 'capture is supplemental, not a canonical id');
  assert.equal(captureFilter.captureMatch, true);
  assert.equal(h.api.settingsSearchStatusText(captureFilter), '1 of 16 sections');
  const logo = h.api.filterSettingsSections('logo motion');
  assert.equal(logo.captureMatch, false);
  assert.equal(h.api.settingsSearchStatusText(logo), '1 of 15 sections', 'existing query total unchanged');
  const sharing = h.api.filterSettingsSections('sharing');
  assert.equal(sharing.sharingMatch, true);
  assert.equal(sharing.captureMatch, false, 'sharing query does not match capture');
  assert.equal(h.api.settingsSearchStatusText(sharing), '1 of 16 sections', 'sharing total unchanged');
  assert.equal(h.api.filterSettingsSections('الالتقاط').captureMatch, true, 'Arabic keyword match');
  assert.equal(h.api.filterSettingsSections('zzz-no-such-setting').captureMatch, false);

  h.api.setSettingsSearchQuery('capture');
  let filtered = h.html();
  assert.equal(countIn(filtered, 'data-settings-section="'), 15, 'filtered render keeps all canonical cards');
  assert.ok(/data-settings-card="capture"(?![^>]*hidden)/.test(filtered), 'capture visible for its query');
  assert.ok(/data-settings-card="sharing"[^>]* hidden/.test(filtered), 'unrelated sharing card hidden');
  assert.ok(filtered.includes('1 of 16 sections'));
  h.api.setSettingsSearchQuery('sharing');
  filtered = h.html();
  assert.ok(/data-settings-card="capture"[^>]* hidden/.test(filtered), 'capture hidden for sharing query');
  assert.ok(/data-settings-card="sharing"(?![^>]*hidden)/.test(filtered), 'sharing still visible for its query');
  h.api.setSettingsSearchQuery('');

  // The Settings click delegation opens the capture modal.
  const fakeButton = { id: 'v3-capture-open', dataset: { captureOpen: '1' }, hasAttribute: () => false, closest() { return this; } };
  h.api.handleViewClick({ target: fakeButton, preventDefault() {} });
  await tick();
  assert.equal(h.getElement('#v3-modal').hidden, false, 'capture modal opened from Settings');
  assert.ok(h.modalHtml().includes('id="v3-capture-surface"'));
  const openCalls = h.server.calls.map((c) => `${c.method} ${c.pathname}`);
  assert.deepEqual(openCalls, ['GET /api/v1/capture/opt-in'], 'opening reads only opt-in: no preview is created automatically');
  assert.ok(h.modalHtml().includes('No preview yet'));
  assert.ok(h.modalHtml().includes('Preview Finder selection') && h.modalHtml().includes('Preview screenshot'));
  assert.ok(h.modalHtml().includes('No screen capture, clipboard read'));
});

// ---------------------------------------------------------------------------
// 8. Finder + screenshot UI flow over the mocked capture routes.
// ---------------------------------------------------------------------------
test('V6.4 capture UI VM: explicit finder preview → consent → dispatch metadata → cancel/deny; errors are shown honestly', async () => {
  const h = createCaptureHarness();
  h.api.openCapturePanel();
  await tick();

  // Owner opt-in toggle: explicit PUT with the patch only.
  await h.api.setCaptureOptIn({ finder: true });
  const optCall = h.server.calls.find((c) => c.method === 'PUT' && c.pathname === '/api/v1/capture/opt-in');
  assert.ok(optCall, 'opt-in PUT was sent');
  assert.deepEqual(optCall.body, { finder: true });
  assert.equal(h.api.captureUi.optIn.finder, true);

  Object.assign(h.api.captureUi.form, {
    workspaceId: 'w_cur', finderAction: 'review_code',
    selectionPaths: '/approved/root/notes.txt\n/approved/root/plan.md', destination: '',
  });
  const preview = makeFinderPreview();
  h.server.onFinderPreview = () => ({ status: 200, body: preview });
  await h.api.previewCaptureFinder();
  await tick();
  const finderCall = h.server.calls.find((c) => c.pathname === '/api/v1/capture/finder/preview');
  assert.equal(finderCall.method, 'POST');
  assert.deepEqual(finderCall.body, {
    userInitiated: true, workspaceId: 'w_cur', action: 'review_code',
    selection: ['/approved/root/notes.txt', '/approved/root/plan.md'],
  });
  let html = h.modalHtml();
  assert.ok(html.includes('data-capture-state="previewed"'));
  assert.ok(html.includes(preview.previewDigest), 'full digest is shown before consent');
  assert.ok(html.includes('/approved/root/notes.txt'), 'canonical resource path rendered');
  assert.ok(html.includes('id="v3-capture-consent"'));
  assert.ok(html.includes('background capture') && html.includes('clipboard polling'));
  assert.equal(html.includes('data-capture-dispatch="1"'), false, 'no dispatch before consent');

  // Consent posts the current digest + literal confirm:true, then renders metadata.
  const dispatch = makeDispatch(preview);
  const consented = { ...preview, state: 'consented', dispatch, consentId: dispatch.dispatchId };
  h.server.onConsent = () => ({ status: 200, body: consented });
  await h.api.consentCapturePreview();
  await tick();
  const consentCall = h.server.calls.find((c) => c.pathname.endsWith('/consent'));
  assert.equal(consentCall.method, 'POST');
  assert.deepEqual(consentCall.body, { digest: preview.previewDigest, confirm: true });
  html = h.modalHtml();
  assert.ok(html.includes('data-capture-dispatch="1"'), 'dispatch metadata block rendered');
  assert.ok(html.includes('Dispatch metadata (plan only)'));
  assert.ok(html.includes('No executor is wired to this plan'));
  assert.ok(html.includes(dispatch.dispatchId));
  assert.ok(html.includes('w58_ws_w_cur_write'));
  assert.ok(html.includes('Selected resources only'));
  assert.ok(html.includes('id="v3-capture-complete"') && html.includes('id="v3-capture-fail"'), 'consented actions offered');
  assert.equal(h.api.captureUi.dispatch.dispatchId, dispatch.dispatchId);
  assert.equal(html.includes('data:image'), false, 'no pixels/bytes are displayed');

  // Re-read the dispatch metadata (GET) while consented.
  h.server.onDispatch = () => ({ status: 200, body: { dispatch } });
  await h.api.loadCaptureDispatch();
  await tick();
  const readCall = h.server.calls.find((c) => c.method === 'GET' && c.pathname === `/api/v1/capture/consents/${dispatch.dispatchId}/dispatch`);
  assert.ok(readCall, 'dispatch metadata route was read');

  // Cancel: reason is passed, dispatch display is cleared, state rendered.
  h.setValue('v3-capture-reason', 'user closed the sheet');
  h.server.onAction = () => ({ status: 200, body: { ...consented, state: 'cancelled', dispatch: null, consentId: null } });
  await h.api.captureAction('cancel');
  await tick();
  const cancelCall = h.server.calls.filter((c) => c.pathname.endsWith('/cancel')).pop();
  assert.ok(cancelCall && cancelCall.method === 'POST');
  assert.deepEqual(cancelCall.body, { reason: 'user closed the sheet' });
  assert.equal(h.api.captureUi.preview.state, 'cancelled');
  assert.equal(h.api.captureUi.dispatch, null);
  html = h.modalHtml();
  assert.ok(html.includes('data-capture-state="cancelled"'));
  assert.equal(html.includes('data-capture-dispatch="1"'), false, 'cancelled state clears dispatch display');

  // Denied preview: terminal state, no consent button.
  const deniedPreview = makeFinderPreview({ previewId: 'pv_finder_denied', previewDigest: 'c'.repeat(64) });
  h.api.captureUi.preview = deniedPreview; h.api.captureUi.dispatch = null;
  h.server.onAction = () => ({ status: 200, body: { ...deniedPreview, state: 'denied' } });
  await h.api.captureAction('deny');
  await tick();
  html = h.modalHtml();
  assert.ok(html.includes('data-capture-state="denied"'));
  assert.equal(html.includes('id="v3-capture-consent"'), false, 'denied preview cannot be consented');
  assert.ok(html.includes('cannot be consented again'));

  // Refusal error: the UI shows the safe code/message and keeps no preview.
  h.server.onFinderPreview = () => ({ status: 400, body: { error: 'a selected resource is outside the authorized workspace roots', code: 'capture/path-outside-roots' } });
  await h.api.previewCaptureFinder();
  await tick();
  assert.equal(h.api.captureUi.preview, null);
  assert.ok(h.api.captureUi.error.includes('capture/path-outside-roots'));
  html = h.modalHtml();
  assert.ok(html.includes('data-capture-error="1"'));
  assert.ok(html.includes('capture/path-outside-roots'));

  // Stale digest at consent: error shown, preview refreshed from the server.
  const fresh = makeFinderPreview({ previewId: 'pv_finder_stale', previewDigest: 'd'.repeat(64) });
  h.api.captureUi.preview = fresh; h.api.captureUi.error = null;
  h.server.onConsent = () => ({ status: 409, body: { error: 'the preview changed; show the updated preview again before consent', code: 'capture/preview-changed' } });
  h.server.onGetPreview = () => ({ status: 200, body: fresh });
  await h.api.consentCapturePreview();
  await tick();
  assert.ok(h.api.captureUi.error.includes('capture/preview-changed'));
  assert.ok(h.server.calls.some((c) => c.method === 'GET' && c.pathname === '/api/v1/capture/previews/pv_finder_stale'),
    'a stale consent refreshes the preview from the server');
});

test('V6.4 capture UI VM: screenshot metadata preview → permission request/resolve → consent; dispatch shows crop/redaction metadata only', async () => {
  const h = createCaptureHarness();
  h.api.openCapturePanel();
  await tick();
  Object.assign(h.api.captureUi.form, {
    workspaceId: 'w_cur', origin: 'https://app.example.com', screenshotAction: 'ask_about',
    mimeType: 'image/png', width: '800', height: '600', byteLength: '2048',
    crop: '0,0,800,600', redactions: '[{"x":10,"y":10,"width":40,"height":20,"reason":"email"}]',
    permission: 'not-determined',
  });
  const preview = makeScreenshotPreview();
  h.server.onScreenshotPreview = (call) => ({ status: 200, body: preview });
  await h.api.previewCaptureScreenshot();
  await tick();
  const shotCall = h.server.calls.find((c) => c.pathname === '/api/v1/capture/screenshots/preview');
  assert.equal(shotCall.method, 'POST');
  assert.equal(shotCall.body.userInitiated, true);
  assert.equal(shotCall.body.workspaceId, 'w_cur');
  assert.equal(shotCall.body.action, 'ask_about');
  assert.equal(shotCall.body.origin, 'https://app.example.com');
  assert.deepEqual(shotCall.body.image, { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048 });
  assert.deepEqual(shotCall.body.crop, { x: 0, y: 0, width: 800, height: 600 });
  assert.equal(shotCall.body.redactions[0].reason, 'email');
  assert.equal(shotCall.body.permission, 'not-determined');

  let html = h.modalHtml();
  assert.ok(html.includes('data-capture-state="previewed"'));
  assert.ok(html.includes('not-determined'));
  assert.ok(html.includes('id="v3-capture-permission-request"'), 'explicit permission request button is offered');
  assert.ok(html.includes('No macOS permission prompt is triggered here'));
  assert.ok(html.includes('id="v3-capture-consent" disabled'), 'consent stays disabled until permission is satisfied');
  assert.ok(html.includes('email'), 'redaction reason is displayed');
  assert.ok(html.includes('10, 10') || html.includes('10, 10 ·'), 'redaction rectangle is displayed');

  // Consent before permission is refused client-side (no request sent).
  const before = h.server.calls.filter((c) => c.pathname.endsWith('/consent')).length;
  await h.api.consentCapturePreview();
  assert.equal(h.server.calls.filter((c) => c.pathname.endsWith('/consent')).length, before);

  // Permission request (state only), then explicit grant with a new digest.
  await h.api.requestCapturePermission();
  await tick();
  assert.ok(h.server.calls.some((c) => c.method === 'POST' && c.pathname === '/api/v1/capture/previews/pv_shot_1/permission/request'));
  assert.equal(h.api.captureUi.preview.state, 'permission_pending');
  html = h.modalHtml();
  assert.ok(html.includes('id="v3-capture-permission-grant"') && html.includes('id="v3-capture-permission-deny"'));
  assert.ok(html.includes('permission_pending'));

  const grantedDigest = 'e'.repeat(64);
  const granted = makeScreenshotPreview({
    previewDigest: grantedDigest,
    permission: { id: 'screen_recording', required: true, state: 'granted', satisfied: true, requestable: false, requestedAt: '2026-12-22T00:00:01.000Z', resolvedAt: '2026-12-22T00:00:02.000Z' },
  });
  h.server.onPermissionResolve = () => ({ status: 200, body: granted });
  await h.api.resolveCapturePermission(true);
  await tick();
  const resolveCall = h.server.calls.find((c) => c.pathname.endsWith('/permission/resolve'));
  assert.equal(resolveCall.method, 'POST');
  assert.deepEqual(resolveCall.body, { granted: true });
  assert.equal(h.api.captureUi.preview.previewDigest, grantedDigest, 'the new digest replaces the stale one');
  html = h.modalHtml();
  assert.ok(html.includes(grantedDigest));
  assert.ok(html.includes('granted'));
  assert.equal(html.includes('id="v3-capture-consent" disabled'), false, 'consent is enabled after a grant');

  // Consent posts the NEW digest; dispatch shows metadata + crop/redactions only.
  const dispatch = makeDispatch(granted, 'cd_shot_1');
  const consented = { ...granted, state: 'consented', dispatch, consentId: dispatch.dispatchId };
  h.server.onConsent = () => ({ status: 200, body: consented });
  await h.api.consentCapturePreview();
  await tick();
  const consentCall = h.server.calls.filter((c) => c.pathname.endsWith('/consent')).pop();
  assert.deepEqual(consentCall.body, { digest: grantedDigest, confirm: true });
  html = h.modalHtml();
  assert.ok(html.includes('data-capture-dispatch="1"'));
  assert.ok(html.includes('https://app.example.com'));
  assert.ok(html.includes('cd_shot_1'));
  assert.ok(html.includes('0, 0 · 800 × 600'), 'crop metadata rendered');
  assert.ok(html.includes('redactions 1'), 'redaction count rendered');
  assert.equal(html.includes('data:image'), false, 'no image bytes are displayed');
});
