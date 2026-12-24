// V6.4 §9 U04 capture live E2E — real headless Chromium against an isolated
// temp runtime + temp SQLite file (real migrations through 0065), a configured
// auth gate and the gated loopback test identity provider with two verified
// accounts (owner A + recipient B admitted through a real project write share).
//
// Default test runs skip this (opt-in live probe). Run it explicitly:
//
//   SHALL_V64_CAPTURE_E2E=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-capture-live-e2e.test.js
//
// Optional output overrides (the defaults are the checked-in evidence paths):
//   SHALL_V64_CAPTURE_E2E_SCREENSHOT_DIR=reports/screenshots
//   SHALL_V64_CAPTURE_E2E_EVIDENCE=reports/evidence/v64-capture-live-e2e-2026-12-22.json
//
// What it proves with the real Settings → Capture & consent UI and the real
// /api/v1/capture/* routes (no fetch mocks, no production account/data):
//   - a temp project whose repo_path + repositories.local_path are the server
//     roots (created through POST /api/v1/projects with repoPath);
//   - sign-in through the real UI / loopback IdP; Settings → Capture & consent;
//     opening the modal only reads GET /opt-in (no preview POST on open);
//   - the owner explicitly enables Finder + screenshots through the checkboxes
//     (PUT bodies asserted) — the opt-in defaults off and is owner-only;
//   - a Finder preview through the real UI for an existing file (submitted via
//     an in-repo symlink alias) shows the CANONICAL resolved target, the
//     relative destination, the 64-hex digest and all guarantee flags; no
//     alias/outside-root path appears in the preview; a nonexistent path gets
//     the honest 400 capture/resource-unavailable and the UI shows its code;
//   - consent ({digest, confirm:true}) returns a metadata-only dispatch with
//     selectedResourcesOnly true, backgroundCapture false, clipboardPolling
//     false, writesWorkspace true; the panel says "No executor is wired to this
//     plan"; re-read dispatch, then mark complete clears the dispatch;
//   - screenshot metadata preview with the exact local origin (set through
//     SHALL_CAPTURE_ALLOWED_ORIGINS) is accepted; a foreign origin is refused;
//     permission request → permission_pending → explicit grant → new digest →
//     consent → dispatch with origin/crop/redaction metadata (no pixels/data
//     URLs); revoke with a reason clears the dispatch and a dispatch re-read is
//     409 invalid-state; a second screenshot permission resolve(false) → denied;
//   - cancel, deny and revoke through the UI; preview → post-preview delete,
//     size change or symlink swap → consent 403 capture/authorization-revoked
//     reason path-changed, state revoked, dispatch null, UI error shown;
//   - the audit panel shows redacted events; audit events + audit_events DB
//     rows contain no path/name/digest/image metadata;
//   - recipient B (real project write share) can preview the shared root in the
//     UI, cannot change opt-in, read A's preview/audit or consent after the
//     share is revoked (consent 404; the read share still lets the refresh GET
//     answer 200 with the old `previewed` snapshot). The client now ignores that
//     non-actionable snapshot: stale preview + Consent action are cleared and
//     the honest unavailable/revoked explanation is shown; no
//     clipboard/getDisplayMedia call was made;
//   - the disabled primary Consent button (permission not-determined) renders
//     a distinct neutral theme-token disabled state (cursor not-allowed) that
//     differs from the enabled accent state (w144 polish).
//
// No owner environment/data is used: SHALL_* env is cleared for the duration,
// a fresh mkdtemp data dir + temp SQLite file + temp repo + reserved loopback
// port are used, and the process is self-cleaning. The loopback test IdP is
// gated by SHALL_TEST_ONLY_IDP=1 only at construction time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V64_CAPTURE_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_CAPTURE_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_CAPTURE_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live capture E2E: set SHALL_V64_CAPTURE_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const CLIENT_ID = '1234567890-w136capture.apps.googleusercontent.com';
const CLIENT_SECRET = 'w136-capture-live-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w136-capture-owner', email: 'w136-capture-owner@example.invalid', email_verified: true,
  name: 'W136 Capture Owner', picture: 'https://example.invalid/w136-capture-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w136-capture-second', email: 'w136-capture-second@example.invalid', email_verified: true,
  name: 'W136 Capture Second', picture: 'https://example.invalid/w136-capture-second.png',
});
const PROJECT_NAME = 'W136 Capture Live Project';
const DESTINATION = 'imports/w136-capture-notes.txt';
const NOTES_CONTENT = 'V6.4 capture live E2E notes — owner previewed this exact file.\n';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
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

function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

// Capture payloads are metadata only. No payload may carry image bytes, pixel
// data, a data URL or clipboard text.
function assertMetadataOnly(value, label) {
  const forbiddenKey = /^(dataUrl|dataURL|dataUri|base64|pixels|pixelData|imageBytes|bytes|clipboardText|clipboard|screenshotBytes|png|jpeg)$/i;
  const seen = new Set();
  const walk = (node) => {
    if (node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(walk); return; }
    for (const [key, child] of Object.entries(node)) {
      assert.equal(forbiddenKey.test(key), false, `${label}: capture payload must not contain a bytes/clipboard field "${key}"`);
      walk(child);
    }
  };
  walk(value);
  const text = JSON.stringify(value ?? null);
  assert.equal(/data:image\//i.test(text), false, `${label}: must not embed an image data URL`);
  assert.equal(/iVBORw0KGgo|base64,/i.test(text), false, `${label}: must not embed base64 image data`);
  return true;
}

// The redacted audit event stream may carry ids/codes/counts/reasons only. It
// must never carry a filesystem path, file name, digest or image metadata.
function assertRedactedCaptureEvents(events, forbiddenStrings, label) {
  assert.ok(Array.isArray(events) && events.length > 0, `${label}: expected redacted audit events`);
  const allowedTop = new Set(['seq', 'at', 'type', 'previewId', 'action', 'kind', 'workspaceId', 'detail']);
  const forbiddenDetailKeys = new Set([
    'path', 'canonicalPath', 'name', 'digest', 'previewDigest', 'resources', 'screenshot',
    'bytes', 'pixels', 'dataUrl', 'clipboard', 'image', 'origin', 'crop', 'redactions',
  ]);
  for (const event of events) {
    for (const key of Object.keys(event)) {
      assert.ok(allowedTop.has(key), `${label}: unexpected audit event field ${key}`);
    }
    const detail = event.detail && typeof event.detail === 'object' ? event.detail : {};
    for (const key of Object.keys(detail)) {
      assert.equal(forbiddenDetailKeys.has(key), false, `${label}: audit detail must not carry ${key}`);
    }
  }
  const text = JSON.stringify(events);
  for (const forbidden of forbiddenStrings) {
    if (typeof forbidden !== 'string' || !forbidden) continue;
    assert.equal(text.includes(forbidden), false, `${label}: audit must not contain ${forbidden}`);
  }
  return text;
}

function attachDiagnostics(target, bucket) {
  target.on('console', (msg) => { if (msg.type() === 'error') bucket.consoleErrors.push(msg.text()); });
  target.on('pageerror', (err) => bucket.pageErrors.push(err.message));
  target.on('response', (res) => {
    if (res.status() < 400) return;
    let path = res.url();
    try { path = new URL(res.url()).pathname; } catch { /* keep raw */ }
    bucket.httpErrors.push(`${res.status()} ${res.request().method()} ${path}`);
  });
  target.on('requestfailed', (req) => {
    let path = req.url();
    try { path = new URL(req.url()).pathname; } catch { /* keep raw */ }
    bucket.requestFailures.push(`${req.method()} ${path} ${req.failure()?.errorText || ''}`);
  });
  return bucket;
}

test('V6.4 capture live E2E — real headless Chromium, temp runtime/SQLite through 0065, loopback IdP, consent/refusal/audit', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-capture-live-e2e-2026-12-22.json');

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null;
  let server = null;
  let browser = null;
  let idp = null;
  let contextA = null;
  let contextB = null;
  let tempBase = '';
  let base = '';
  let port = null;
  let ownerAccountId = '';
  let secondAccountId = '';
  let ws = '';
  let projectId = '';
  let shareId = '';
  const secrets = new Set();
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  noteSecret(CLIENT_SECRET);
  const screenshots = [];
  const exchangeLog = [];

  const evidence = {
    kind: 'v64-capture-live-e2e',
    worker: 'w144-capture-polish',
    branch: 'swarm/v64-capture-polish',
    base: '2717ceb',
    startedAt,
    finishedAt: null,
    ok: false,
    browser: null,
    runtime: {
      port: null,
      db: 'temp SQLite file (real migrations through 0065)',
      dataDirIsTemp: true,
      migrationsHead: null,
      migrationCount: null,
    },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1)',
    accounts: {},
    fixture: { project: PROJECT_NAME, destination: DESTINATION },
    checks: {},
    defectsFound: [],
    limits: [
      'Headless Chromium only at 1440×900; no physical display, screen reader, native WKWebView or real pointer pass.',
      'The loopback test IdP supplies both verified accounts (never live Google); all data is in a fresh temp SQLite file + temp data/repo dirs, never the owner runtime/data.',
      'The preview sheet intentionally shows the canonical absolute path that is being consented to (inside the approved project repo root). The relative destination is shown; the audit panel, audit events and audit_events rows carry no path, file name, digest or image metadata. The in-repo symlink alias and any outside-root path never appear in the preview.',
      'Screenshot metadata is caller-supplied through the real UI form (width/height/byteLength/crop/redactions). No image bytes, pixel decode, OCR or real screen capture exists in this runtime; the permission request/resolve only moves policy state and is not proof of macOS TCC.',
      'Consent returns a metadata-only dispatch. No executor is wired to it: complete/revoke are user-driven state transitions here and do not prove that anything ran.',
      'Previews/opt-in/audit ring are in memory for the process; a restart resets them. Post-preview delete/size/symlink swap is detected at consent; TOCTOU is not eliminated by design.',
      'The deliberately refused requests (nonexistent path, foreign origin, three post-preview changes, revoked-share preview) produce Chromium\'s standard "Failed to load resource: 400/403/404" console entries; they are counted as expected resource logs and there are no JS page errors.',
      'Playwright is not a repository dependency: the test is opt-in and resolves playwright-core from SHALL_PLAYWRIGHT_CORE_PATH, normal resolution or the workstation /tmp/w47-pw install.',
    ],
    screenshots: [],
  };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) {
      if (serialized.includes(secret)) throw new Error('evidence JSON would contain a secret value — refusing to write');
    }
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${serialized}\n`);
  };

  const shot = async (page, filename, selector = null) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    if (selector) {
      await page.locator(selector).first().evaluate((el) => el.scrollIntoView({ block: 'start', inline: 'nearest' })).catch(() => {});
      await page.waitForTimeout(120);
    }
    await page.screenshot({ path: join(screenshotDir, filename) });
    screenshots.push(filename);
  };

  try {
    tempBase = realpathSync(mkdtempSync(join(tmpdir(), 'shall-v64-capture-live-e2e-')));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });

    // --- Temp project repository + files (all inside one approved root).
    const repo = join(tempBase, 'repo');
    const outside = join(tempBase, 'outside');
    mkdirSync(join(repo, 'nested'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(repo, 'notes.txt'), NOTES_CONTENT);
    writeFileSync(join(repo, 'nested', 'plan.md'), '# W136 capture live E2E plan\n');
    writeFileSync(join(repo, 'delete-me.txt'), 'W136 delete-after-preview target\n');
    writeFileSync(join(repo, 'resize-me.txt'), 'W136 resize-after-preview target\n');
    writeFileSync(join(repo, 'swap-me.txt'), 'W136 symlink-swap-after-preview target\n');
    writeFileSync(join(outside, 'outside.txt'), 'outside the approved workspace root\n');
    symlinkSync('notes.txt', join(repo, 'alias-notes.txt'));
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.email', 'w136-capture@shall.local']);
    git(repo, ['config', 'user.name', 'W136 Capture E2E']);
    git(repo, ['add', '.']);
    git(repo, ['commit', '-qm', 'w136 capture e2e fixture baseline']);

    const notesPath = join(repo, 'notes.txt');
    const aliasPath = join(repo, 'alias-notes.txt');
    const missingPath = join(repo, 'does-not-exist-w136.txt');
    const deletePath = join(repo, 'delete-me.txt');
    const resizePath = join(repo, 'resize-me.txt');
    const swapPath = join(repo, 'swap-me.txt');
    const outsideFile = join(outside, 'outside.txt');
    assert.equal(realpathSync(aliasPath), notesPath, 'the fixture alias resolves to the canonical file');

    // --- Loopback IdP on the runtime's own origin port (dynamic).
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = 'w136-capture-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_USER.name;
    process.env.SHALL_UPDATE_ROOT = join(tempBase, 'update-root');

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');

    const initialized = initializeInstall({
      root: process.env.SHALL_UPDATE_ROOT, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
      files: { 'main.js': 'export const version = "1.0.0";\n' },
    });
    assert.equal(initialized.ok, true, `initializeInstall: ${JSON.stringify(initialized)}`);

    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
      else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    process.env.SHALL_CAPTURE_ALLOWED_ORIGINS = base;
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'capture.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    ws = runtime.bootstrap.workspaceId;

    // --- Real migration evidence: the head is 0066.
    const migrationVersions = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
    assert.equal(migrationVersions.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');
    assert.ok(migrationVersions.includes('0062_v64_accounts_identity'), 'account/session migrations must be applied');
    evidence.runtime.migrationsHead = migrationVersions.at(-1);
    evidence.runtime.migrationCount = migrationVersions.length;

    // --- Link the two loopback-IdP identities (verified test-only mapping).
    const linkIdentity = async (subject, ownerUserId, key) => {
      const service = new AccountMigrationService(runtime.db, {
        verifyIdentity: async (_confirmation, claim) => ({
          verified: true, issuer: claim.issuer, subject: claim.subject,
          verifiedAt: new Date().toISOString(), method: 'w136-live-e2e-verified-identity',
        }),
      });
      const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
      const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
      return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w136-live-e2e-verified-identity' } });
    };
    await linkIdentity(OWNER_USER.sub, runtime.bootstrap.owner.id, 'w136-live-link-owner');

    const ownerUserRow = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    const secondOrgId = 'o_w136_capture_second';
    const secondUserId = 'u_w136_capture_second';
    runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(secondOrgId, ownerUserRow.tenant_id, 'W136 Capture Second Org');
    runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
      VALUES (?,?,?,?,?,?)`)
      .run(secondUserId, ownerUserRow.tenant_id, SECOND_USER.email, SECOND_USER.name, 'org_owner', 'active');
    runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(secondOrgId, secondUserId, 'org_owner');
    await linkIdentity(SECOND_USER.sub, secondUserId, 'w136-live-link-second');

    // --- API sessions used only for setup + the two-account seam.
    const signInApi = async (testUser) => {
      const startRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
      assert.equal(startRes.status, 200);
      const started = await startRes.json();
      const binding = setCookieInfo(startRes, 'shall_auth_binding');
      assert.ok(binding, 'auth start sets the binding cookie');
      const url = new URL(started.authorizationUrl);
      url.searchParams.set('test_user', String(testUser));
      const idpRes = await fetch(url, { redirect: 'manual' });
      assert.equal(idpRes.status, 302);
      const callbackUrl = new URL(idpRes.headers.get('location'));
      const callbackRes = await runtime.app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
        headers: { cookie: `shall_auth_binding=${binding.value}` },
      });
      assert.equal(callbackRes.status, 302);
      const session = setCookieInfo(callbackRes, 'shall_web_session');
      assert.ok(session, 'callback sets the session cookie');
      noteSecret(session.value);
      return { cookie: `shall_web_session=${session.value}`, token: session.value };
    };
    const ownerApi = await signInApi(0);
    const secondApi = await signInApi(1);
    const ownerMe = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: ownerApi.cookie })).json();
    const secondMe = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: secondApi.cookie })).json();
    ownerAccountId = ownerMe.principal.accountId;
    secondAccountId = secondMe.principal.accountId;
    assert.notEqual(ownerAccountId, secondAccountId);
    assert.equal(ownerMe.principal.userId, runtime.bootstrap.owner.id);
    assert.equal(secondMe.principal.userId, secondUserId);
    evidence.accounts = {
      ownerA: { accountId: ownerAccountId, userId: ownerMe.principal.userId, displayName: OWNER_USER.name },
      recipientB: { accountId: secondAccountId, userId: secondMe.principal.userId, displayName: SECOND_USER.name },
    };

    // --- Temp project through the real API: repo_path + repositories.local_path.
    const createProjectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
      cookie: ownerApi.cookie,
      body: { workspaceId: ws, name: PROJECT_NAME, kind: 'existing', repoPath: repo },
    });
    assert.equal(createProjectRes.status, 201, await createProjectRes.clone().text());
    const createdProject = await createProjectRes.json();
    projectId = createdProject.project.id;
    assert.ok(projectId);
    const projectRow = runtime.db.prepare('SELECT repo_path FROM projects WHERE id = ?').get(projectId);
    const repoRow = runtime.db.prepare('SELECT local_path FROM repositories WHERE project_id = ?').get(projectId);
    assert.equal(projectRow.repo_path, repo, 'projects.repo_path is the canonical temp repo');
    assert.equal(repoRow.local_path, repo, 'repositories.local_path is the canonical temp repo');
    evidence.fixture.projectId = projectId;
    evidence.fixture.workspaceId = ws;
    evidence.fixture.repoPathRecords = { projectsRepoPath: true, repositoriesLocalPath: true };

    // --- Real project WRITE share for account B (the two-account seam).
    // A workspace READ share lets B's sidebar/settings boot in the shared
    // workspace; capture still requires WRITE, which only the project share
    // grants (the projection below asserts the project-level grant prefix).
    const createWorkspaceShareRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
      cookie: ownerApi.cookie,
      body: { accountId: secondAccountId, resourceType: 'workspace', resourceId: ws, actions: ['read'] },
    });
    assert.equal(createWorkspaceShareRes.status, 201, await createWorkspaceShareRes.clone().text());
    const workspaceShareId = (await createWorkspaceShareRes.json()).share.id;
    assert.ok(workspaceShareId);
    const createShareRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
      cookie: ownerApi.cookie,
      body: { accountId: secondAccountId, resourceType: 'project', resourceId: projectId, actions: ['write'] },
    });
    assert.equal(createShareRes.status, 201, await createShareRes.clone().text());
    const createdShare = await createShareRes.json();
    shareId = createdShare.share.id;
    assert.ok(shareId);
    evidence.fixture.shareId = shareId;
    evidence.fixture.workspaceShareId = workspaceShareId;
    evidence.fixture.shareActions = { project: ['write'], workspace: ['read'] };

    // Default opt-in is off (before any browser toggle).
    const optInBefore = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/capture/opt-in', { cookie: ownerApi.cookie })).json();
    assert.deepEqual(optInBefore.optIn, { finder: false, screenshots: false });
    assert.equal(optInBefore.owner, true);
    evidence.checks.defaultOptIn = { optIn: optInBefore.optIn, owner: optInBefore.owner };

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();

    // Instrument the page so any clipboard read/write or screen capture request
    // would be recorded (none is expected, and none is made by the capture UI).
    const instrument = () => {
      window.__captureProbe = { clipboardCalls: [], getDisplayMediaCalls: [] };
      try {
        const clip = navigator.clipboard;
        if (clip) {
          for (const method of ['readText', 'read', 'writeText', 'write']) {
            try {
              const original = clip[method];
              if (typeof original === 'function') {
                clip[method] = function patchedClipboard(...args) {
                  window.__captureProbe.clipboardCalls.push(method);
                  return original.apply(clip, args);
                };
              }
            } catch { /* an unwritable method simply stays uninstrumented */ }
          }
        }
      } catch { /* navigator.clipboard may be absent on an insecure context */ }
      try {
        const media = navigator.mediaDevices;
        if (media && typeof media.getDisplayMedia === 'function') {
          const original = media.getDisplayMedia.bind(media);
          media.getDisplayMedia = (...args) => {
            window.__captureProbe.getDisplayMediaCalls.push('getDisplayMedia');
            return original(...args);
          };
        }
      } catch { /* optional instrumentation only */ }
    };

    const describeCaptureResponse = async (res) => {
      const req = res.request();
      const url = new URL(res.url());
      let requestBody = null;
      try { requestBody = req.postDataJSON(); } catch { /* no JSON body */ }
      let responseBody = null;
      try { responseBody = await res.json(); } catch { /* non-JSON response */ }
      const headers = await res.allHeaders();
      return {
        method: req.method(), path: url.pathname, query: url.search, status: res.status(),
        requestBody, responseBody,
        cacheControl: headers['cache-control'] || '',
        contentType: headers['content-type'] || '',
      };
    };
    const waitCapture = async (page, predicate, act) => {
      const responsePromise = page.waitForResponse((res) => {
        try { return predicate(new URL(res.url()), res.request().method(), res); } catch { return false; }
      }, { timeout: 30000 });
      await act();
      const response = await responsePromise;
      const record = await describeCaptureResponse(response);
      exchangeLog.push(record);
      return record;
    };
    const waitUiState = (page, state) => page.waitForFunction(
      (expected) => document.querySelector('[data-capture-state]')?.getAttribute('data-capture-state') === expected,
      state, { timeout: 20000 },
    );

    // =====================================================================
    // A. Real browser context 1: owner A signs in through the UI button.
    // =====================================================================
    const diagA = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
    contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await contextA.addInitScript(instrument);
    const pageA = await contextA.newPage();
    attachDiagnostics(pageA, diagA);
    const captureCallsA = [];
    pageA.on('response', (res) => {
      try {
        const path = new URL(res.url()).pathname;
        if (path.startsWith('/api/v1/capture/')) {
          captureCallsA.push({ method: res.request().method(), path, status: res.status() });
        }
      } catch { /* observation only */ }
    });

    await pageA.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    assert.match(await pageA.locator('#v3-view').innerText(), /Sign in to open your workspace/);
    await pageA.locator('[data-auth-action="signin"]').click();
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-account-button').innerText()).includes(OWNER_USER.name); } catch { return false; }
    }, { timeout: 30000, label: 'owner sign-in after the real loopback IdP callback' });
    for (const cookie of await contextA.cookies()) noteSecret(cookie.value);
    evidence.checks.signInOwnerA = {
      via: 'UI Sign in button → POST /api/v1/auth/google/start → loopback test IdP authorize → callback → /v3',
      signedInNameShown: OWNER_USER.name,
    };

    const ownerUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await pageA.goto(ownerUrl, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await pageA.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await pageA.locator('#v3-sidebar-workspace').inputValue()) === ws; } catch { return false; }
    }, { label: 'owner sidebar workspace select' });

    // --- Settings → search "capture" → Capture & consent card → modal.
    await pageA.locator('#v3-account-gear').click();
    await pageA.waitForSelector('#v3-capture-section', { state: 'visible', timeout: 30000 });
    await pageA.locator('#v3-settings-search').fill('capture');
    let searchStatus = '';
    await waitUntil(async () => {
      searchStatus = (await pageA.locator('#v3-settings-search-status').innerText()).trim();
      return /^1 of \d+ sections$/.test(searchStatus);
    }, { timeout: 15000, label: 'Settings search status for "capture"' });
    assert.equal(await pageA.locator('#v3-capture-section').isVisible(), true, 'capture card is visible for the "capture" search');
    assert.equal((await pageA.locator('#v3-capture-section h3').innerText()).trim(), 'Capture & consent');
    evidence.checks.settingsSearch = { query: 'capture', status: searchStatus, captureCardVisible: true };

    await pageA.locator('#v3-capture-open').click();
    await pageA.waitForSelector('#v3-capture-surface', { state: 'visible', timeout: 30000 });
    await pageA.waitForSelector('#v3-capture-optin-finder:not([disabled])', { timeout: 15000 });
    const callsOnOpen = [...captureCallsA];
    assert.equal(callsOnOpen.filter((call) => call.method === 'POST').length, 0, 'opening the capture modal sends no preview POST');
    assert.equal(callsOnOpen.some((call) => call.path.endsWith('/preview')), false, 'opening the capture modal creates no preview');
    assert.ok(callsOnOpen.some((call) => call.method === 'GET' && call.path === '/api/v1/capture/opt-in'), 'opening only reads GET /opt-in');
    assert.equal(await pageA.locator('#v3-capture-optin-finder').isChecked(), false, 'Finder opt-in defaults off');
    assert.equal(await pageA.locator('#v3-capture-optin-screenshots').isChecked(), false, 'screenshot opt-in defaults off');
    assert.equal(await pageA.locator('#v3-capture-optin-finder').isDisabled(), false, 'owner can change opt-in');
    evidence.checks.openModal = {
      via: 'Settings → search "capture" → Open Capture & consent…',
      requestsOnOpen: callsOnOpen.map((call) => `${call.method} ${call.path} ${call.status}`),
      previewPostOnOpen: 0,
      optInDefaultOff: true,
      ownerControlsEnabled: true,
    };

    // --- Explicit opt-in via the real checkboxes (one PUT per family).
    const optInFinderRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/opt-in' && method === 'PUT',
      async () => { await pageA.locator('#v3-capture-optin-finder').check(); });
    assert.equal(optInFinderRes.status, 200);
    assert.deepEqual(optInFinderRes.requestBody, { finder: true });
    assert.deepEqual(optInFinderRes.responseBody.optIn, { finder: true, screenshots: false });
    await pageA.waitForFunction(() => document.querySelector('[data-capture-notice]')?.innerText.includes('Capture opt-in updated'), null, { timeout: 15000 });

    const optInScreenshotsRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/opt-in' && method === 'PUT',
      async () => { await pageA.locator('#v3-capture-optin-screenshots').check(); });
    assert.equal(optInScreenshotsRes.status, 200);
    assert.deepEqual(optInScreenshotsRes.requestBody, { screenshots: true });
    assert.deepEqual(optInScreenshotsRes.responseBody.optIn, { finder: true, screenshots: true });
    await pageA.waitForFunction(() => document.querySelector('#v3-capture-optin-screenshots')?.checked === true, null, { timeout: 15000 });
    const optInAfter = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/capture/opt-in', { cookie: ownerApi.cookie })).json();
    assert.deepEqual(optInAfter.optIn, { finder: true, screenshots: true });
    assert.equal(optInAfter.owner, true);
    evidence.checks.optIn = {
      viaUiCheckboxes: true,
      putBodies: [optInFinderRes.requestBody, optInScreenshotsRes.requestBody],
      final: optInAfter.optIn,
      ownerOnly: true,
    };

    // =====================================================================
    // B. Finder preview through the real UI (submitted via the alias symlink).
    // =====================================================================
    assert.equal(await pageA.locator('#v3-capture-workspace').inputValue(), ws, 'the workspace id is prefilled from the route');
    await pageA.locator('#v3-capture-finder-action').selectOption('add_to_workspace');
    await pageA.locator('#v3-capture-paths').fill(aliasPath);
    await pageA.locator('#v3-capture-destination').fill(DESTINATION);

    const finderReadyRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-finder').click(); });
    assert.equal(finderReadyRes.status, 200, JSON.stringify(finderReadyRes.responseBody));
    assert.equal(finderReadyRes.cacheControl, 'no-store');
    assert.deepEqual(finderReadyRes.requestBody, {
      userInitiated: true, workspaceId: ws, action: 'add_to_workspace',
      selection: [aliasPath], destination: DESTINATION,
    }, 'the real UI sends the explicit userInitiated marker, alias selection and relative destination');
    const finderPreview = finderReadyRes.responseBody;
    assert.equal(finderPreview.state, 'previewed');
    assert.equal(finderPreview.kind, 'finder');
    assert.equal(finderPreview.action, 'add_to_workspace');
    assert.equal(finderPreview.workspaceId, ws);
    assert.match(finderPreview.previewDigest, /^[0-9a-f]{64}$/);
    assert.equal(finderPreview.resources.length, 1);
    assert.equal(finderPreview.resources[0].path, notesPath, 'the preview canonicalised the alias to the real file');
    assert.equal(finderPreview.resources[0].canonicalPath, notesPath);
    assert.equal(finderPreview.resources[0].name, 'notes.txt');
    assert.equal(finderPreview.resources[0].kind, 'file');
    assert.equal(finderPreview.resources[0].sizeBytes, Buffer.byteLength(NOTES_CONTENT));
    assert.notEqual(finderPreview.resources[0].path, aliasPath, 'the alias path is not the previewed canonical resource');
    assert.deepEqual(finderPreview.destination, { relative: DESTINATION, root: repo, path: join(repo, DESTINATION) });
    assert.equal(finderPreview.plan.selectedResourcesOnly, true);
    assert.equal(finderPreview.plan.backgroundCapture, false);
    assert.equal(finderPreview.plan.clipboardPolling, false);
    assert.equal(finderPreview.plan.writesWorkspace, true);
    assert.equal(finderPreview.plan.requiresDestination, true);
    assert.equal(finderPreview.plan.requiresExplicitConsent, true);
    assert.equal(finderPreview.permission.required, false);
    assert.equal(finderPreview.permission.satisfied, true);
    assert.equal(finderPreview.dispatch, null, 'a preview creates no dispatch');
    assertMetadataOnly(finderPreview, 'finder preview');

    await waitUiState(pageA, 'previewed');
    const finderPreviewText = await pageA.locator('[data-capture-preview-box]').innerText();
    assert.ok(finderPreviewText.includes(notesPath), 'the preview panel shows the canonical target');
    assert.equal(finderPreviewText.includes(aliasPath), false, 'the alias path never appears in the preview panel');
    assert.ok(finderPreviewText.includes(DESTINATION), 'the preview panel shows the relative destination');
    assert.ok(finderPreviewText.includes(finderPreview.previewDigest), 'the preview panel shows the full digest');
    assert.match(finderPreviewText, /previewed/i);
    assert.match(finderPreviewText, /selected resources only\s+true/i);
    assert.match(finderPreviewText, /background capture\s+false/i);
    assert.match(finderPreviewText, /clipboard polling\s+false/i);
    assert.equal(finderPreviewText.includes(outside), false, 'no outside-root path leaks into the preview panel');
    assert.equal(await pageA.locator('#v3-capture-consent').isEnabled(), true, 'Finder consent is enabled after preview');
    await shot(pageA, 'v64-capture-live-e2e-ready.png', '[data-capture-preview-box]');
    evidence.checks.finderPreview = {
      viaUiPreviewButton: true,
      submittedAlias: true,
      canonicalTargetShown: true,
      aliasPathShownInPreview: false,
      relativeDestinationShown: true,
      digestShown: true,
      workspacePrefilled: true,
      guarantees: {
        selectedResourcesOnly: finderPreview.plan.selectedResourcesOnly,
        backgroundCapture: finderPreview.plan.backgroundCapture,
        clipboardPolling: finderPreview.plan.clipboardPolling,
        requiresExplicitConsent: finderPreview.plan.requiresExplicitConsent,
        writesWorkspace: finderPreview.plan.writesWorkspace,
        requiresDestination: finderPreview.plan.requiresDestination,
      },
      resourceCount: finderPreview.resources.length,
      resourceKind: finderPreview.resources[0].kind,
      resourceBytes: finderPreview.resources[0].sizeBytes,
    };

    // --- Nonexistent selection → honest 400 capture/resource-unavailable in the UI.
    await pageA.locator('#v3-capture-finder-action').selectOption('review_code');
    await pageA.locator('#v3-capture-destination').fill('');
    await pageA.locator('#v3-capture-paths').fill(missingPath);
    const missingRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-finder').click(); });
    assert.equal(missingRes.status, 400);
    assert.equal(missingRes.responseBody.code, 'capture/resource-unavailable');
    await pageA.waitForSelector('[data-capture-error]', { state: 'visible', timeout: 15000 });
    const missingErrorText = (await pageA.locator('[data-capture-error]').innerText()).trim();
    assert.match(missingErrorText, /capture\/resource-unavailable/, 'the UI shows the honest unavailable code');
    assert.equal(await pageA.locator('[data-capture-state]').count(), 0, 'no stale preview survives the failed preview');
    assert.equal(await pageA.locator('[data-capture-empty]').count(), 1, 'the preview box returns to its empty state');
    await shot(pageA, 'v64-capture-live-e2e-unavailable.png', '[data-capture-error]');
    evidence.checks.nonexistentSelection = {
      status: missingRes.status,
      code: missingRes.responseBody.code,
      shownInUi: true,
      errorText: missingErrorText.replace(/[\r\n]+/g, ' ').slice(0, 240),
      stalePreviewCleared: true,
    };

    // --- Preview again (existing file) then consent: digest-bound, confirm:true.
    await pageA.locator('#v3-capture-finder-action').selectOption('add_to_workspace');
    await pageA.locator('#v3-capture-paths').fill(aliasPath);
    await pageA.locator('#v3-capture-destination').fill(DESTINATION);
    const finderConsentReadyRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-finder').click(); });
    assert.equal(finderConsentReadyRes.status, 200);
    const finderConsentReady = finderConsentReadyRes.responseBody;
    assert.equal(finderConsentReady.state, 'previewed');
    await waitUiState(pageA, 'previewed');
    assert.equal(await pageA.locator('#v3-capture-consent').isEnabled(), true);

    const finderConsentRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${finderConsentReady.previewId}/consent` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-consent').click(); });
    assert.equal(finderConsentRes.status, 200, JSON.stringify(finderConsentRes.responseBody));
    assert.deepEqual(finderConsentRes.requestBody, { digest: finderConsentReady.previewDigest, confirm: true },
      'consent sends exactly the current digest + literal confirm:true');
    const finderConsented = finderConsentRes.responseBody;
    assert.equal(finderConsented.state, 'consented');
    assert.match(finderConsented.consentId, /^cd_|^ds_|^[a-z]+_/, 'a consentId is returned');
    assert.equal(finderConsented.consentId, finderConsented.dispatch.dispatchId);
    const finderDispatch = finderConsented.dispatch;
    assert.equal(finderDispatch.previewId, finderConsentReady.previewId);
    assert.equal(finderDispatch.action, 'add_to_workspace');
    assert.equal(finderDispatch.kind, 'finder');
    assert.equal(finderDispatch.selectedResourcesOnly, true);
    assert.equal(finderDispatch.backgroundCapture, false);
    assert.equal(finderDispatch.clipboardPolling, false);
    assert.equal(finderDispatch.writesWorkspace, true);
    assert.equal(finderDispatch.requiresDestination, true);
    assert.equal(finderDispatch.destination.relative, DESTINATION);
    assert.equal(finderDispatch.resources.length, 1);
    assert.equal(finderDispatch.resources[0].path, notesPath);
    assert.match(String(finderDispatch.grantId), /^w58_ws_/, 'the dispatch carries the w58 workspace write grant');
    assert.equal(Object.prototype.hasOwnProperty.call(finderDispatch, 'executor'), false, 'no executor is attached to the dispatch');
    assertMetadataOnly(finderConsented, 'finder consent/dispatch');

    await waitUiState(pageA, 'consented');
    assert.equal(await pageA.locator('[data-capture-dispatch]').count(), 1, 'dispatch metadata panel is shown');
    const dispatchText = await pageA.locator('[data-capture-dispatch]').innerText();
    assert.match(dispatchText, /No executor is wired to this plan/i);
    assert.match(dispatchText, /Dispatch metadata \(plan only\)/i);
    assert.match(dispatchText, /Selected resources only\s+true/i);
    assert.match(dispatchText, /Background capture\s+false/i);
    assert.match(dispatchText, /Clipboard polling\s+false/i);
    assert.match(dispatchText, /Writes workspace\s+true/i);
    assert.match(dispatchText, /Requires destination\s+true/i);
    await shot(pageA, 'v64-capture-live-e2e-dispatch.png', '[data-capture-dispatch]');
    evidence.checks.finderConsent = {
      requestBodyKeys: Object.keys(finderConsentRes.requestBody).sort(),
      confirmTrue: finderConsentRes.requestBody.confirm === true,
      digestMatchedPreview: finderConsentRes.requestBody.digest === finderConsentReady.previewDigest,
      state: finderConsented.state,
      dispatchFlags: {
        selectedResourcesOnly: finderDispatch.selectedResourcesOnly,
        backgroundCapture: finderDispatch.backgroundCapture,
        clipboardPolling: finderDispatch.clipboardPolling,
        writesWorkspace: finderDispatch.writesWorkspace,
        requiresDestination: finderDispatch.requiresDestination,
      },
      grantPrefix: 'w58_ws_',
      executorWired: false,
      dispatchPanelSaysNoExecutor: true,
      metadataOnly: true,
    };

    // --- Re-read dispatch metadata from the consented preview, then complete.
    const dispatchIdFinder = finderDispatch.dispatchId;
    const rereadRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/consents/${dispatchIdFinder}/dispatch` && method === 'GET',
      async () => { await pageA.locator('#v3-capture-read-dispatch').click(); });
    assert.equal(rereadRes.status, 200);
    assert.equal(rereadRes.responseBody.dispatch.dispatchId, dispatchIdFinder);
    assert.equal(rereadRes.responseBody.dispatch.selectedResourcesOnly, true);
    assertMetadataOnly(rereadRes.responseBody, 'dispatch re-read');

    const completeRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${finderConsentReady.previewId}/complete` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-complete').click(); });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.responseBody.state, 'completed');
    assert.equal(completeRes.responseBody.dispatch, null, 'completing clears the dispatch');
    await waitUiState(pageA, 'completed');
    assert.equal(await pageA.locator('[data-capture-dispatch]').count(), 0, 'the dispatch panel disappears after completion');
    const dispatchAfterComplete = await contextA.request.get(`${base}/api/v1/capture/consents/${dispatchIdFinder}/dispatch`);
    assert.equal(dispatchAfterComplete.status(), 409, 'a closed consent answers 409, not a usable dispatch');
    assert.equal((await dispatchAfterComplete.json()).code, 'capture/invalid-state');
    evidence.checks.dispatchRereadAndComplete = {
      rereadStatus: rereadRes.status, rereadDispatchIdMatches: true,
      completeStatus: completeRes.status, state: completeRes.responseBody.state,
      dispatchCleared: completeRes.responseBody.dispatch === null,
      dispatchAfterCompleteStatus: 409,
    };

    // =====================================================================
    // C. Screenshot metadata preview → permission request/resolve → consent.
    // =====================================================================
    await pageA.locator('#v3-capture-origin').fill('https://not-allowed.example.invalid');
    const foreignOriginRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/screenshots/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-screenshot').click(); });
    assert.equal(foreignOriginRes.status, 400);
    assert.equal(foreignOriginRes.responseBody.code, 'capture/origin-not-allowed');
    await pageA.waitForSelector('[data-capture-error]', { state: 'visible', timeout: 15000 });
    assert.match(await pageA.locator('[data-capture-error]').innerText(), /capture\/origin-not-allowed/);
    evidence.checks.foreignOriginRefused = {
      status: foreignOriginRes.status, code: foreignOriginRes.responseBody.code, shownInUi: true,
    };

    await pageA.locator('#v3-capture-origin').fill(base);
    await pageA.locator('#v3-capture-screenshot-action').selectOption('ask_about');
    await pageA.locator('#v3-capture-mime').selectOption('image/png');
    await pageA.locator('#v3-capture-width').fill('800');
    await pageA.locator('#v3-capture-height').fill('600');
    await pageA.locator('#v3-capture-bytes').fill('2048');
    await pageA.locator('#v3-capture-crop').fill('100,50,400,300');
    await pageA.locator('#v3-capture-redactions').fill(JSON.stringify([{ x: 120, y: 70, width: 80, height: 20, reason: 'account email' }]));
    await pageA.locator('#v3-capture-permission').selectOption('not-determined');

    const shotPreviewRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/screenshots/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-screenshot').click(); });
    assert.equal(shotPreviewRes.status, 200, JSON.stringify(shotPreviewRes.responseBody));
    assert.deepEqual(shotPreviewRes.requestBody, {
      userInitiated: true, workspaceId: ws, action: 'ask_about', origin: base,
      image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048 },
      crop: { x: 100, y: 50, width: 400, height: 300 },
      redactions: [{ x: 120, y: 70, width: 80, height: 20, reason: 'account email' }],
      permission: 'not-determined',
    });
    const shotPreview = shotPreviewRes.responseBody;
    assert.equal(shotPreview.state, 'previewed');
    assert.equal(shotPreview.kind, 'screenshot');
    assert.equal(shotPreview.screenshot.origin, base, 'the exact local origin is the allowlisted origin');
    assert.equal(shotPreview.screenshot.image.mimeType, 'image/png');
    assert.equal(shotPreview.screenshot.image.width, 800);
    assert.equal(shotPreview.screenshot.image.height, 600);
    assert.equal(shotPreview.screenshot.image.byteLength, 2048);
    assert.equal(shotPreview.screenshot.image.pixelCount, 480000);
    assert.deepEqual(shotPreview.screenshot.crop, { x: 100, y: 50, width: 400, height: 300 });
    assert.equal(shotPreview.screenshot.redactions.length, 1);
    assert.equal(shotPreview.screenshot.redactions[0].x, 120);
    assert.equal(shotPreview.screenshot.redactions[0].reason, 'account email');
    assert.equal(shotPreview.permission.state, 'not-determined');
    assert.equal(shotPreview.permission.required, true);
    assert.equal(shotPreview.permission.satisfied, false);
    assert.equal(shotPreview.permission.requestable, true);
    assert.equal(shotPreview.dispatch, null);
    assertMetadataOnly(shotPreview, 'screenshot preview');

    await waitUiState(pageA, 'previewed');
    assert.equal(await pageA.locator('#v3-capture-consent').isEnabled(), false, 'consent is disabled until permission is satisfied');
    assert.equal(await pageA.locator('#v3-capture-permission-request').isVisible(), true);
    // w144 polish: the disabled primary button must LOOK disabled (theme-token
    // .btn.primary:disabled → neutral surface + muted text, not-allowed cursor).
    const disabledConsentStyle = await pageA.locator('#v3-capture-consent').evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        disabled: el.disabled,
        cursor: cs.cursor,
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        borderColor: cs.borderColor,
        opacity: cs.opacity,
      };
    });
    assert.equal(disabledConsentStyle.disabled, true);
    assert.equal(disabledConsentStyle.cursor, 'not-allowed', 'a disabled primary button shows the not-allowed cursor');
    await shot(pageA, 'v64-capture-live-e2e-screenshot-permission.png', '[data-capture-preview-box]');

    const shotRequestRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${shotPreview.previewId}/permission/request` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-permission-request').click(); });
    assert.equal(shotRequestRes.status, 200);
    assert.equal(shotRequestRes.responseBody.state, 'permission_pending');
    await waitUiState(pageA, 'permission_pending');
    assert.equal(await pageA.locator('#v3-capture-permission-grant').isVisible(), true);
    assert.equal(await pageA.locator('#v3-capture-permission-deny').isVisible(), true);

    const shotGrantRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${shotPreview.previewId}/permission/resolve` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-permission-grant').click(); });
    assert.equal(shotGrantRes.status, 200);
    assert.deepEqual(shotGrantRes.requestBody, { granted: true });
    const shotGranted = shotGrantRes.responseBody;
    assert.equal(shotGranted.state, 'previewed');
    assert.equal(shotGranted.permission.state, 'granted');
    assert.equal(shotGranted.permission.satisfied, true);
    assert.notEqual(shotGranted.previewDigest, shotPreview.previewDigest, 'a permission grant changes the preview digest');
    assert.equal(shotGranted.previewDigest, shotGrantRes.responseBody.previewDigest);
    await waitUiState(pageA, 'previewed');
    await pageA.waitForFunction((digest) => document.querySelector('[data-capture-digest]')?.innerText === digest,
      shotGranted.previewDigest, { timeout: 15000 });
    assert.equal(await pageA.locator('#v3-capture-consent').isEnabled(), true, 'consent is enabled after the grant');
    const enabledConsentStyle = await pageA.locator('#v3-capture-consent').evaluate((el) => {
      const cs = getComputedStyle(el);
      return { cursor: cs.cursor, backgroundColor: cs.backgroundColor, color: cs.color, borderColor: cs.borderColor, opacity: cs.opacity };
    });
    assert.notEqual(enabledConsentStyle.backgroundColor, disabledConsentStyle.backgroundColor,
      'the enabled accent primary and the disabled neutral primary are visually distinct');
    assert.notEqual(enabledConsentStyle.cursor, 'not-allowed', 'the enabled Consent button no longer looks disabled');
    evidence.checks.disabledPrimaryAffordance = {
      button: '#v3-capture-consent',
      disabled: {
        cursor: disabledConsentStyle.cursor,
        backgroundColor: disabledConsentStyle.backgroundColor,
        color: disabledConsentStyle.color,
        borderColor: disabledConsentStyle.borderColor,
        opacity: disabledConsentStyle.opacity,
      },
      enabled: {
        cursor: enabledConsentStyle.cursor,
        backgroundColor: enabledConsentStyle.backgroundColor,
        color: enabledConsentStyle.color,
        borderColor: enabledConsentStyle.borderColor,
        opacity: enabledConsentStyle.opacity,
      },
      backgroundsDiffer: enabledConsentStyle.backgroundColor !== disabledConsentStyle.backgroundColor,
      disabledCursorNotAllowed: disabledConsentStyle.cursor === 'not-allowed',
    };
    await shot(pageA, 'v64-capture-live-e2e-screenshot-ready.png', '[data-capture-preview-box]');

    const shotConsentRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${shotPreview.previewId}/consent` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-consent').click(); });
    assert.equal(shotConsentRes.status, 200, JSON.stringify(shotConsentRes.responseBody));
    assert.deepEqual(shotConsentRes.requestBody, { digest: shotGranted.previewDigest, confirm: true });
    const shotConsented = shotConsentRes.responseBody;
    assert.equal(shotConsented.state, 'consented');
    const shotDispatch = shotConsented.dispatch;
    assert.equal(shotDispatch.kind, 'screenshot');
    assert.equal(shotDispatch.screenshot.origin, base);
    assert.equal(shotDispatch.screenshot.image.mimeType, 'image/png');
    assert.equal(shotDispatch.screenshot.image.width, 800);
    assert.equal(shotDispatch.screenshot.image.height, 600);
    assert.equal(shotDispatch.screenshot.image.byteLength, 2048);
    assert.deepEqual(shotDispatch.screenshot.crop, { x: 100, y: 50, width: 400, height: 300 });
    assert.equal(shotDispatch.screenshot.redactions.length, 1);
    assert.equal(shotDispatch.selectedResourcesOnly, true);
    assert.equal(shotDispatch.backgroundCapture, false);
    assert.equal(shotDispatch.clipboardPolling, false);
    assertMetadataOnly(shotConsented, 'screenshot consent/dispatch');
    await waitUiState(pageA, 'consented');
    const shotDispatchText = await pageA.locator('[data-capture-dispatch]').innerText();
    assert.match(shotDispatchText, /No executor is wired to this plan/i);
    assert.match(shotDispatchText, /Screenshot\s+origin/i);
    assert.match(shotDispatchText, /redactions 1/i);
    assert.match(shotDispatchText, /crop 100, 50 · 400 × 300/i);
    await shot(pageA, 'v64-capture-live-e2e-screenshot-dispatch.png', '[data-capture-dispatch]');
    evidence.checks.screenshotFlow = {
      foreignOrigin: { code: 'capture/origin-not-allowed', status: 400 },
      allowedOrigin: base,
      preview: { state: 'previewed', permissionState: 'not-determined', consentDisabledBeforeGrant: true },
      permissionRequest: { status: shotRequestRes.status, state: shotRequestRes.responseBody.state },
      permissionGrant: { status: shotGrantRes.status, state: shotGranted.state, permissionState: shotGranted.permission.state, digestChanged: true },
      consent: {
        requestBodyKeys: Object.keys(shotConsentRes.requestBody).sort(),
        confirmTrue: shotConsentRes.requestBody.confirm === true,
        state: shotConsented.state,
        dispatchShowsOrigin: true,
        dispatchCrop: shotDispatch.screenshot.crop,
        dispatchRedactionCount: shotDispatch.screenshot.redactions.length,
        dispatchFlags: {
          selectedResourcesOnly: shotDispatch.selectedResourcesOnly,
          backgroundCapture: shotDispatch.backgroundCapture,
          clipboardPolling: shotDispatch.clipboardPolling,
        },
        metadataOnly: true,
      },
    };

    // --- Revoke the consented screenshot preview (with reason), then audit.
    const revokeReason = 'w136 live e2e — revoked by owner';
    await pageA.locator('#v3-capture-reason').fill(revokeReason);
    const shotRevokeRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${shotPreview.previewId}/revoke` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-revoke').click(); });
    assert.equal(shotRevokeRes.status, 200);
    assert.deepEqual(shotRevokeRes.requestBody, { reason: revokeReason });
    assert.equal(shotRevokeRes.responseBody.state, 'revoked');
    assert.equal(shotRevokeRes.responseBody.dispatch, null, 'revoke clears the dispatch');
    await waitUiState(pageA, 'revoked');
    assert.equal(await pageA.locator('[data-capture-dispatch]').count(), 0);
    assert.equal(await pageA.locator('#v3-capture-consent').count(), 0, 'a revoked preview cannot be consented again');
    const shotDispatchId = shotDispatch.dispatchId;
    const shotDispatchAfter = await contextA.request.get(`${base}/api/v1/capture/consents/${shotDispatchId}/dispatch`);
    assert.equal(shotDispatchAfter.status(), 409, 'dispatch is gone after revoke');
    assert.equal((await shotDispatchAfter.json()).code, 'capture/invalid-state');
    evidence.checks.revoke = {
      status: shotRevokeRes.status, state: shotRevokeRes.responseBody.state,
      dispatchCleared: shotRevokeRes.responseBody.dispatch === null,
      dispatchAfterRevokeStatus: 409,
      consentButtonGone: true,
    };

    // --- Audit panel: refresh, then verify the redacted event list.
    const auditRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/audit' && method === 'GET',
      async () => { await pageA.locator('#v3-capture-audit-refresh').click(); });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.query.includes(`previewId=${encodeURIComponent(shotPreview.previewId)}`), 'audit is scoped to the current preview');
    const auditEvents = auditRes.responseBody.events;
    const auditTypes = auditEvents.map((event) => event.type);
    for (const expectedType of ['preview_created', 'permission_requested', 'permission_resolved', 'consent_granted', 'preview_revoked']) {
      assert.ok(auditTypes.includes(expectedType), `audit includes ${expectedType}: ${auditTypes.join(',')}`);
    }
    const revokeEvent = auditEvents.find((event) => event.type === 'preview_revoked');
    assert.ok(revokeEvent && JSON.stringify(revokeEvent.detail ?? {}).includes('revoked by owner'), 'the revoke event records the sanitized reason');
    assert.ok(auditEvents.some((event) => event.type === 'permission_resolved' && event.detail?.granted === true));
    assertRedactedCaptureEvents(auditEvents, [repo, notesPath, aliasPath, 'notes.txt', shotPreview.previewDigest, shotGranted.previewDigest, base], 'capture audit');
    await pageA.waitForSelector('[data-capture-audit]', { state: 'visible', timeout: 15000 });
    const auditBoxText = await pageA.locator('[data-capture-audit-box]').innerText();
    assert.ok(auditBoxText.includes('consent_granted'));
    assert.ok(auditBoxText.includes('preview_revoked'));
    assert.equal(auditBoxText.includes(repo), false, 'the audit panel shows no absolute path');
    assert.equal(auditBoxText.includes('notes.txt'), false, 'the audit panel shows no file name');
    assert.equal(auditBoxText.includes(shotPreview.previewDigest), false, 'the audit panel shows no digest');
    await shot(pageA, 'v64-capture-live-e2e-audit.png', '[data-capture-audit-box]');
    evidence.checks.audit = {
      responseEvents: auditTypes,
      revokeReasonSanitizedShown: true,
      noPathInAuditEvents: true,
      noFileNameInAuditEvents: true,
      noDigestInAuditEvents: true,
      noPathInAuditPanel: true,
      queriedByPreviewId: true,
      cacheControl: auditRes.cacheControl,
    };

    // --- Permission denied is terminal: request -> resolve(false) -> denied.
    const shotDeniedRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/screenshots/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-screenshot').click(); });
    assert.equal(shotDeniedRes.status, 200);
    const shotDeniedPreview = shotDeniedRes.responseBody;
    assert.equal(shotDeniedPreview.state, 'previewed');
    assert.equal(shotDeniedPreview.permission.state, 'not-determined');
    await waitUiState(pageA, 'previewed');
    const shotDeniedRequestRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${shotDeniedPreview.previewId}/permission/request` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-permission-request').click(); });
    assert.equal(shotDeniedRequestRes.status, 200);
    await waitUiState(pageA, 'permission_pending');
    const shotDenyRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${shotDeniedPreview.previewId}/permission/resolve` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-permission-deny').click(); });
    assert.equal(shotDenyRes.status, 200);
    assert.deepEqual(shotDenyRes.requestBody, { granted: false });
    assert.equal(shotDenyRes.responseBody.state, 'denied');
    await waitUiState(pageA, 'denied');
    assert.equal(await pageA.locator('#v3-capture-consent').count(), 0, 'permission-denied preview has no consent action');
    assert.equal(await pageA.locator('[data-capture-dispatch]').count(), 0);
    await shot(pageA, 'v64-capture-live-e2e-screenshot-denied.png', '[data-capture-preview-box]');
    evidence.checks.permissionDenied = {
      status: shotDenyRes.status, state: shotDenyRes.responseBody.state,
      consentButtonAbsent: true, dispatchAbsent: true,
    };

    // =====================================================================
    // D. Cancel + deny through the UI on fresh Finder previews.
    // =====================================================================
    await pageA.locator('#v3-capture-finder-action').selectOption('review_code');
    await pageA.locator('#v3-capture-paths').fill(notesPath);
    await pageA.locator('#v3-capture-destination').fill('');

    const cancelPreviewRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-finder').click(); });
    assert.equal(cancelPreviewRes.status, 200);
    const cancelPreview = cancelPreviewRes.responseBody;
    await waitUiState(pageA, 'previewed');
    const cancelReason = 'w136 live e2e — owner cancelled';
    await pageA.locator('#v3-capture-reason').fill(cancelReason);
    const cancelRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${cancelPreview.previewId}/cancel` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-cancel').click(); });
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(cancelRes.requestBody, { reason: cancelReason });
    assert.equal(cancelRes.responseBody.state, 'cancelled');
    await waitUiState(pageA, 'cancelled');
    assert.equal(await pageA.locator('#v3-capture-consent').count(), 0);
    evidence.checks.cancel = { status: cancelRes.status, state: cancelRes.responseBody.state, reasonSent: true };

    const denyPreviewRes = await waitCapture(pageA,
      (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
      async () => { await pageA.locator('#v3-capture-preview-finder').click(); });
    assert.equal(denyPreviewRes.status, 200);
    const denyPreview = denyPreviewRes.responseBody;
    await waitUiState(pageA, 'previewed');
    const denyReason = 'w136 live e2e — owner denied';
    await pageA.locator('#v3-capture-reason').fill(denyReason);
    const denyRes = await waitCapture(pageA,
      (url, method) => url.pathname === `/api/v1/capture/previews/${denyPreview.previewId}/deny` && method === 'POST',
      async () => { await pageA.locator('#v3-capture-deny').click(); });
    assert.equal(denyRes.status, 200);
    assert.deepEqual(denyRes.requestBody, { reason: denyReason });
    assert.equal(denyRes.responseBody.state, 'denied');
    await waitUiState(pageA, 'denied');
    assert.equal(await pageA.locator('#v3-capture-consent').count(), 0);
    evidence.checks.deny = { status: denyRes.status, state: denyRes.responseBody.state, reasonSent: true };

    // =====================================================================
    // E. Post-preview file delete / size change / symlink swap → 403 revoked.
    // =====================================================================
    const previewFinderPath = async (filePath) => {
      await pageA.locator('#v3-capture-paths').fill(filePath);
      const res = await waitCapture(pageA,
        (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
        async () => { await pageA.locator('#v3-capture-preview-finder').click(); });
      assert.equal(res.status, 200, JSON.stringify(res.responseBody));
      assert.equal(res.responseBody.state, 'previewed');
      await waitUiState(pageA, 'previewed');
      return res.responseBody;
    };
    const refuseConsent = async (preview) => {
      const res = await waitCapture(pageA,
        (url, method) => url.pathname === `/api/v1/capture/previews/${preview.previewId}/consent` && method === 'POST',
        async () => { await pageA.locator('#v3-capture-consent').click(); });
      assert.equal(res.status, 403, JSON.stringify(res.responseBody));
      assert.equal(res.responseBody.code, 'capture/authorization-revoked');
      assert.equal(res.responseBody.reason, 'path-changed');
      assert.equal(res.responseBody.previewId, preview.previewId);
      await pageA.waitForSelector('[data-capture-error]', { state: 'visible', timeout: 15000 });
      const errorText = (await pageA.locator('[data-capture-error]').innerText()).trim();
      assert.match(errorText, /capture\/authorization-revoked/, 'the refusal is shown honestly with its code');
      await waitUiState(pageA, 'revoked');
      assert.equal(await pageA.locator('[data-capture-dispatch]').count(), 0, 'a revoked consent produces no dispatch panel');
      assert.equal(await pageA.locator('#v3-capture-consent').count(), 0, 'a revoked preview has no consent button');
      const after = await (await requestWithCookie(runtime.app, 'GET', `/api/v1/capture/previews/${preview.previewId}`, { cookie: ownerApi.cookie })).json();
      assert.equal(after.state, 'revoked');
      assert.equal(after.dispatch, null);
      return { status: res.status, code: res.responseBody.code, reason: res.responseBody.reason, state: after.state, uiErrorShown: true };
    };

    // (1) delete after preview
    const deletePreview = await previewFinderPath(deletePath);
    unlinkSync(deletePath);
    const deleteRefusal = await refuseConsent(deletePreview);
    await shot(pageA, 'v64-capture-live-e2e-refusal.png', '[data-capture-preview-box]');

    // (2) grow the file after preview
    const resizePreview = await previewFinderPath(resizePath);
    writeFileSync(resizePath, 'W136 resize-after-preview target — now longer than previewed bytes, so the size differs.\n');
    const resizeRefusal = await refuseConsent(resizePreview);

    // (3) replace the previewed file with a symlink that escapes the root
    const swapPreview = await previewFinderPath(swapPath);
    renameSync(swapPath, `${swapPath}.previewed-original`);
    symlinkSync(outsideFile, swapPath);
    const symlinkRefusal = await refuseConsent(swapPreview);

    evidence.checks.postPreviewRefusals = {
      delete: deleteRefusal,
      sizeChange: resizeRefusal,
      symlinkSwap: symlinkRefusal,
      all: '403 capture/authorization-revoked reason path-changed; state revoked; dispatch null; UI error shown',
    };

    // =====================================================================
    // F. Recipient B (real project write share) in a second browser context.
    // =====================================================================
    const diagB = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
    contextB = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await contextB.addInitScript(instrument);
    const pageB = await contextB.newPage();
    attachDiagnostics(pageB, diagB);
    await pageB.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const startedB = await pageB.evaluate(async () => {
      const res = await fetch('/api/v1/auth/google/start', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnTo: '/v3' }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(startedB.status, 200);
    const authUrlB = new URL(startedB.body.authorizationUrl);
    authUrlB.searchParams.set('test_user', '1');
    await pageB.goto(authUrlB.toString(), { waitUntil: 'domcontentloaded' });
    await waitUntil(async () => {
      try { return (await pageB.locator('#v3-account-button').innerText()).includes(SECOND_USER.name); } catch { return false; }
    }, { timeout: 30000, label: 'recipient sign-in after the real IdP callback' });
    for (const cookie of await contextB.cookies()) noteSecret(cookie.value);

    const recipientUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await pageB.goto(recipientUrl, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await pageB.locator('#v3-sidebar-workspace').inputValue()) === ws; } catch { return false; }
    }, { timeout: 30000, label: 'recipient sidebar workspace select (shared)' });

    await pageB.locator('#v3-account-gear').click();
    await pageB.waitForSelector('#v3-capture-section', { state: 'visible', timeout: 30000 });
    await pageB.locator('#v3-capture-open').click();
    await pageB.waitForSelector('#v3-capture-surface', { state: 'visible', timeout: 30000 });
    await pageB.waitForSelector('#v3-capture-optin-finder[disabled]', { timeout: 15000 });
    await pageB.waitForFunction(() => document.querySelector('#v3-capture-optin-finder')?.checked === true
      && document.querySelector('#v3-capture-optin-screenshots')?.checked === true, null, { timeout: 15000 });
    assert.equal(await pageB.locator('#v3-capture-optin-finder').isChecked(), true, 'the process-wide opt-in is visible but read-only');
    assert.equal(await pageB.locator('#v3-capture-optin-screenshots').isChecked(), true);
    assert.equal(await pageB.locator('#v3-capture-optin-finder').isDisabled(), true, 'a non-owner cannot change opt-in');
    assert.match(await pageB.locator('#v3-capture-surface').innerText(), /Only the instance owner can change capture opt-in/);
    const optInAsB = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/capture/opt-in', { cookie: secondApi.cookie })).json();
    assert.equal(optInAsB.owner, false);
    assert.deepEqual(optInAsB.optIn, { finder: true, screenshots: true });

    // B can preview the shared project root through the real UI (write share).
    assert.equal(await pageB.locator('#v3-capture-workspace').inputValue(), ws);
    assert.equal(await pageB.locator('#v3-capture-finder-action').inputValue(), 'review_code');
    await pageB.locator('#v3-capture-paths').fill(notesPath);
    const bPreviewRes = await waitCapture(pageB,
      (url, method) => url.pathname === '/api/v1/capture/finder/preview' && method === 'POST',
      async () => { await pageB.locator('#v3-capture-preview-finder').click(); });
    assert.equal(bPreviewRes.status, 200, JSON.stringify(bPreviewRes.responseBody));
    const bPreview = bPreviewRes.responseBody;
    assert.equal(bPreview.state, 'previewed');
    assert.equal(bPreview.workspaceId, ws);
    assert.equal(bPreview.resources[0].path, notesPath);
    assert.match(String(bPreview.authorization?.preview?.grantId), /^w58_proj_/, 'B is admitted through the project-level write share grant');
    await waitUiState(pageB, 'previewed');
    await shot(pageB, 'v64-capture-live-e2e-recipient.png', '[data-capture-preview-box]');

    // B cannot see A's preview/audit, cannot change opt-in.
    const bReadOwnersPreview = await contextB.request.get(`${base}/api/v1/capture/previews/${finderPreview.previewId}`);
    assert.equal(bReadOwnersPreview.status(), 404, 'another account cannot read A\'s preview');
    const bReadOwnersAudit = await contextB.request.get(`${base}/api/v1/capture/audit?previewId=${encodeURIComponent(finderPreview.previewId)}`);
    assert.equal(bReadOwnersAudit.status(), 404, 'another account cannot read A\'s audit trail');
    const bOptInPut = await contextB.request.put(`${base}/api/v1/capture/opt-in`, { data: { finder: false } });
    assert.equal(bOptInPut.status(), 403, 'a non-owner cannot change opt-in through the API');
    assert.equal((await bOptInPut.json()).code, 'authz/forbidden');
    const optInStillOn = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/capture/opt-in', { cookie: ownerApi.cookie })).json();
    assert.deepEqual(optInStillOn.optIn, { finder: true, screenshots: true });

    // Owner revokes the share → B's pending preview can no longer be consented,
    // and a fresh preview is denied with the opaque 404 authz/not-found.
    const revokeShareRes = await requestWithCookie(runtime.app, 'POST',
      `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, { cookie: ownerApi.cookie, body: {} });
    assert.equal(revokeShareRes.status, 200, await revokeShareRes.clone().text());
    // B clicks the still-visible Consent button after the share is gone: the
    // server refuses (404, opaque) and the follow-up preview GET answers 200
    // because B still has workspace READ — it echoes the old `previewed`
    // snapshot. w144 polish: the stale snapshot is cleared — no old `previewed`
    // badge, no Consent button — and the alert says the preview is no longer
    // available (access may have been revoked or it expired) next to the
    // server code. After an unavailable action the client only accepts a
    // refreshed snapshot when its state is closed.
    const bRefreshAfterRevokePromise = pageB.waitForResponse((res) => {
      try {
        const u = new URL(res.url());
        return res.request().method() === 'GET' && u.pathname === `/api/v1/capture/previews/${bPreview.previewId}`;
      } catch { return false; }
    }, { timeout: 20000 });
    const bConsentAfterRevoke = await waitCapture(pageB,
      (url, method) => url.pathname === `/api/v1/capture/previews/${bPreview.previewId}/consent` && method === 'POST',
      async () => { await pageB.locator('#v3-capture-consent').click(); });
    assert.equal(bConsentAfterRevoke.status, 404, 'share revocation blocks consent before any dispatch');
    assert.equal(bConsentAfterRevoke.responseBody.code, 'capture/not-found');
    assert.deepEqual(bConsentAfterRevoke.requestBody, { digest: bPreview.previewDigest, confirm: true });
    const bRefreshAfterRevoke = await bRefreshAfterRevokePromise;
    // The project WRITE share is gone (consent 404) but B keeps the workspace
    // READ share, so the preview GET itself still answers 200 with the old
    // non-closed snapshot. That is exactly the stale state the UI must ignore.
    assert.equal(bRefreshAfterRevoke.status(), 200, 'the read share still lets the refresh GET succeed');
    const bRefreshAfterRevokeBody = await bRefreshAfterRevoke.json();
    assert.equal(bRefreshAfterRevokeBody.state, 'previewed', 'the readable snapshot is still not actionable (write share is gone)');
    await pageB.waitForSelector('[data-capture-error]', { state: 'visible', timeout: 15000 });
    await pageB.waitForFunction(() => !document.querySelector('[data-capture-state]')
      && !document.querySelector('#v3-capture-consent')
      && Boolean(document.querySelector('[data-capture-empty]')), null, { timeout: 15000 });
    const bConsentAfterRevokeError = (await pageB.locator('[data-capture-error]').innerText()).trim();
    assert.match(bConsentAfterRevokeError, /capture\/not-found/);
    assert.match(bConsentAfterRevokeError, /no longer available/i);
    assert.match(bConsentAfterRevokeError, /access may have been revoked/i);
    await pageB.waitForTimeout(150);
    const bUiAfterRevoke = await pageB.evaluate(() => ({
      errorText: (document.querySelector('[data-capture-error]')?.innerText || '').trim(),
      stateBadge: document.querySelector('[data-capture-state]')?.getAttribute('data-capture-state') || null,
      consentButtonStillRendered: Boolean(document.querySelector('#v3-capture-consent')),
      previewEmptyShown: Boolean(document.querySelector('[data-capture-empty]')),
    }));
    assert.equal(bUiAfterRevoke.stateBadge, null, 'the stale previewed badge is gone after the refused consent + refresh');
    assert.equal(bUiAfterRevoke.consentButtonStillRendered, false, 'the stale Consent button is gone after the refused consent + refresh');
    assert.equal(bUiAfterRevoke.previewEmptyShown, true, 'the preview box is back to its honest empty state');
    await shot(pageB, 'v64-capture-live-e2e-recipient-revoked.png', '[data-capture-preview-box]');

    const bPreviewAfterRevoke = await contextB.request.post(`${base}/api/v1/capture/finder/preview`, {
      data: { userInitiated: true, workspaceId: ws, action: 'review_code', selection: [notesPath] },
    });
    assert.equal(bPreviewAfterRevoke.status(), 404, 'share revocation blocks a new preview');
    assert.equal((await bPreviewAfterRevoke.json()).code, 'authz/not-found');

    evidence.checks.twoAccounts = {
      recipientUiOptInDisabled: true,
      recipientUiOptInCheckedFromProcessWideOptIn: true,
      recipientUiOwnerNoteShown: true,
      recipientPreviewStatus: 200,
      recipientGrantPrefix: 'w58_proj_',
      recipientCannotReadOwnersPreview: 404,
      recipientCannotReadOwnersAudit: 404,
      recipientOptInPutStatus: 403,
      shareRevokedConsentStatus: 404,
      shareRevokedFreshPreviewStatus: 404,
      recipientUiConsentAfterShareRevoke: {
        status: bConsentAfterRevoke.status,
        code: bConsentAfterRevoke.responseBody.code,
        refreshGetStatus: bRefreshAfterRevoke.status(),
        refreshGetState: bRefreshAfterRevokeBody.state,
        errorShown: true,
        errorText: bConsentAfterRevokeError.replace(/[\r\n]+/g, ' ').slice(0, 320),
        stateBadgeCleared: bUiAfterRevoke.stateBadge === null,
        consentButtonRemoved: !bUiAfterRevoke.consentButtonStillRendered,
        previewEmptyShown: bUiAfterRevoke.previewEmptyShown,
        unavailableNoteShown: /no longer available/i.test(bConsentAfterRevokeError),
      },
    };

    // =====================================================================
    // G. Cross-cutting: audit_events rows, service status, no bytes/clipboard.
    // =====================================================================
    const auditRows = runtime.db.prepare("SELECT action, payload_json FROM audit_events WHERE action LIKE 'capture.%' ORDER BY rowid ASC").all();
    assert.ok(auditRows.length > 0, 'capture audit sink wrote audit_events rows');
    assert.ok(auditRows.every((row) => String(row.action).startsWith('capture.')));
    const auditRowText = auditRows.map((row) => row.payload_json).join('\n');
    for (const forbidden of [repo, notesPath, aliasPath, 'notes.txt', 'data:image', finderPreview.previewDigest, shotPreview.previewDigest]) {
      assert.equal(auditRowText.includes(forbidden), false, `audit_events payload must not contain ${forbidden}`);
    }
    for (const row of auditRows) {
      let parsed;
      assert.doesNotThrow(() => { parsed = JSON.parse(row.payload_json); });
      assert.ok(parsed && typeof parsed.type === 'string', 'audit_events payload is a redacted event');
    }
    const auditActions = [...new Set(auditRows.map((row) => row.action))].sort();
    assert.ok(auditActions.includes('capture.preview_created'));
    assert.ok(auditActions.includes('capture.consent_granted'));
    assert.ok(auditActions.includes('capture.preview_revoked'));
    assert.ok(auditActions.includes('capture.opt_in_changed'));
    evidence.checks.auditSinkDb = {
      rows: auditRows.length,
      actions: auditActions,
      noPathOrDigest: true,
    };

    // Owner's global (no previewId) audit includes opt_in_changed and is redacted too.
    const allAuditRes = await requestWithCookie(runtime.app, 'GET', '/api/v1/capture/audit?limit=100', { cookie: ownerApi.cookie });
    assert.equal(allAuditRes.status, 200);
    const allAuditEvents = (await allAuditRes.json()).events;
    assert.ok(allAuditEvents.some((event) => event.type === 'opt_in_changed'));
    assertRedactedCaptureEvents(allAuditEvents, [repo, notesPath, aliasPath, 'notes.txt', finderPreview.previewDigest], 'owner global audit');

    const serviceStatus = runtime.captureService.status();
    assert.deepEqual(serviceStatus.optIn, { finder: true, screenshots: true });
    assert.equal(serviceStatus.auditSink.failures, 0, 'the audit sink delivered without failures');
    assert.ok(serviceStatus.previews.total > 0);
    evidence.checks.serviceStatus = {
      optIn: serviceStatus.optIn,
      previewsTotal: serviceStatus.previews.total,
      previewsByState: serviceStatus.previews.byState,
      auditSinkConfigured: serviceStatus.auditSink.configured,
      auditSinkFailures: serviceStatus.auditSink.failures,
    };

    // Every capture response answered cache-control: no-store and carried no bytes.
    assert.ok(exchangeLog.length >= 10, 'the flow exercised the real capture routes');
    assert.ok(exchangeLog.every((entry) => entry.cacheControl === 'no-store'), 'every capture route response is no-store');
    for (const entry of exchangeLog) {
      assertMetadataOnly(entry.responseBody, `${entry.method} ${entry.path} response`);
      if (entry.requestBody && typeof entry.requestBody === 'object') {
        assertMetadataOnly(entry.requestBody, `${entry.method} ${entry.path} request`);
      }
    }
    const captureResponseCount = exchangeLog.length;

    const probeA = await pageA.evaluate(() => window.__captureProbe || null);
    const probeB = await pageB.evaluate(() => window.__captureProbe || null);
    assert.deepEqual(probeA?.clipboardCalls ?? [], [], 'owner page made no clipboard API call');
    assert.deepEqual(probeA?.getDisplayMediaCalls ?? [], [], 'owner page made no getDisplayMedia call');
    assert.deepEqual(probeB?.clipboardCalls ?? [], [], 'recipient page made no clipboard API call');
    assert.deepEqual(probeB?.getDisplayMediaCalls ?? [], [], 'recipient page made no getDisplayMedia call');

    // Supporting static check: the capture UI block has no clipboard/bytes API.
    const clientSource = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
    const blockStart = clientSource.indexOf('V6.4 §9 U04 — Settings → Capture & consent');
    assert.ok(blockStart > 0, 'the capture UI marker exists in the served client');
    const blockEnd = clientSource.indexOf('function renderSettings()', blockStart);
    const captureBlock = clientSource.slice(blockStart, blockEnd > blockStart ? blockEnd : blockStart + 40000);
    for (const forbidden of ['navigator.clipboard', 'getDisplayMedia', 'toDataURL', 'data:image', 'readText(']) {
      assert.equal(captureBlock.includes(forbidden), false, `capture UI block must not use ${forbidden}`);
    }
    evidence.checks.noCaptureBytesOrClipboard = {
      captureExchangesChecked: captureResponseCount,
      allCacheControlNoStore: true,
      metadataOnlyResponses: true,
      clipboardCalls: 0,
      getDisplayMediaCalls: 0,
      captureUiBlockStaticForbiddenAbsent: true,
    };

    // Diagnostics: every console error must be a deliberate resource-load log.
    const expectedResourceLog = /Failed to load resource: the server responded with a status of (400|403|404)/;
    const ownerUnexpectedConsole = diagA.consoleErrors.filter((line) => !expectedResourceLog.test(line));
    assert.deepEqual(ownerUnexpectedConsole, [], `owner unexpected console errors: ${ownerUnexpectedConsole.join(' | ')}`);
    assert.equal(diagA.pageErrors.length, 0, `owner page errors: ${diagA.pageErrors.join(' | ')}`);
    const ownerUnexpectedHttp = diagA.httpErrors.filter((line) => !/^40[034] (POST|GET) \/api\/v1\/capture\//.test(line));
    assert.deepEqual(ownerUnexpectedHttp, [], `owner unexpected HTTP errors: ${ownerUnexpectedHttp.join(' | ')}`);
    const ownerAbortedOptional = diagA.requestFailures.filter((line) => /^GET \S+ net::ERR_ABORTED$/.test(line));
    assert.equal(ownerAbortedOptional.length, diagA.requestFailures.length,
      `only optional GET aborts may remain: ${diagA.requestFailures.join(' | ')}`);

    assert.equal(diagB.pageErrors.length, 0, `recipient page errors: ${diagB.pageErrors.join(' | ')}`);
    const bCaptureHttp = diagB.httpErrors.filter((line) => /\/api\/v1\/capture\//.test(line));
    const bOtherHttp = diagB.httpErrors.filter((line) => !/\/api\/v1\/capture\//.test(line));
    evidence.checks.diagnostics = {
      owner: {
        consoleErrors: diagA.consoleErrors.length,
        expectedResourceLogs: diagA.consoleErrors.filter((line) => expectedResourceLog.test(line)).length,
        pageErrors: diagA.pageErrors.length,
        httpErrors: diagA.httpErrors,
        requestFailures: diagA.requestFailures,
      },
      recipient: {
        consoleErrors: diagB.consoleErrors.length,
        pageErrors: diagB.pageErrors.length,
        captureHttpErrors: bCaptureHttp,
        otherHttpErrors: bOtherHttp.slice(0, 20),
        otherHttpErrorCount: bOtherHttp.length,
        requestFailures: diagB.requestFailures.slice(0, 20),
      },
    };

    evidence.screenshots = screenshots;
    evidence.ok = true;
  } finally {
    try { await browser?.close(); } catch { /* best-effort cleanup */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best-effort cleanup */ }
    try { idp?.close?.(); } catch { /* best-effort cleanup */ }
    try { runtime?.db?.close(); } catch { /* best-effort cleanup */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;

    evidence.screenshots = screenshots;
    try { writeEvidence(); } catch (error) { if (evidence.ok) throw error; }
  }
});
