// V6.4 A04 owner migration — live E2E: real headless Chromium, a temp runtime +
// temp SQLite database (real migrations), a configured auth gate and the gated
// loopback test identity provider. No fetch mocks and no real Google account.
//
// Default test runs skip this (opt-in live probe). Run it explicitly:
//
//   SHALL_V64_MIGRATION_E2E=1 \
//   SHALL_V64_MIGRATION_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_MIGRATION_E2E_EVIDENCE=reports/evidence/v64-owner-migration-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-owner-migration-live-e2e.test.js
//
// What it proves against the real Settings → Account & Login UI and the real
// /api/v1/auth routes (loopback test IdP only, temp data only):
//   - the signed-out /v3 landing offers Account & Login; the Local owner
//     migration panel auto-loads its inventory-only dry-run preview with counts,
//     warnings and zero writes (all-table DB snapshot equality);
//   - "Verify Google identity" starts the owner_link OAuth intent, the loopback
//     IdP callback sets ONLY the HttpOnly/SameSite=Strict migration ticket
//     cookie and redirects to /v3?accountMigration=verified; no session row and
//     no session cookie are created; Account & Login auto-opens with a READY
//     preview (verified subject, counts, warning account/will-be-created);
//   - the link button stays disabled until the explicit confirmation checkbox is
//     ticked; no owner-proof request is made before that; ticking writes nothing;
//   - the confirmed link issues a one-time proof and commits the claim + identity
//     (claim status linked), still signed out (no session row/cookie);
//   - the panel then shows the already-linked preview and a Sign in with Google
//     button; a normal Google sign-in for the SAME loopback identity succeeds
//     and Account & Login shows the linked identity + Local owner migration status
//     (claims, preserved records, rollback control);
//   - the rollback modal requires a reason + explicit confirm; the real rollback
//     removes the identity, revokes every session, clears the session cookie and
//     returns to the signed-out landing; legacy rows are unchanged;
//   - after rollback a fresh Google verification + preview now shows the seeded
//     account/inactive blocker (blocked badge + blocker notice, no confirm
//     control); restoring the account lets "Preview again" recover to READY;
//     a second link + sign-in shows Local owner migration status history with
//     the rolled-back claim and the new linked claim;
//   - the raw ticket cookie, session cookie and one-time owner-proof token never
//     appear in the DOM text/HTML, document.cookie, localStorage,
//     sessionStorage or the browser console, and the evidence JSON is scanned
//     for every recorded secret before it is written.
//
// No owner environment/data is used: SHALL_* env is cleared for the duration, a
// fresh mkdtemp data dir + temp SQLite file + reserved loopback port are used,
// and the process is self-cleaning. The loopback test IdP is gated by
// SHALL_TEST_ONLY_IDP=1 only at construction time.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_LIVE = process.env.SHALL_V64_MIGRATION_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_MIGRATION_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_MIGRATION_E2E_EVIDENCE || '';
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
  ? 'opt-in live owner-migration E2E: set SHALL_V64_MIGRATION_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const AUTH_CLIENT_ID = '1234567890-w112migr.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w112-migration-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w112-owner-migration', email: 'w112-migration-owner@example.invalid', email_verified: true,
  name: 'W112 Migration Owner', picture: 'https://example.invalid/w112-owner.png',
});
const ROLLBACK_REASON = 'w112 live e2e — rollback verification';
const SEED = Object.freeze({
  projectId: 'prj_w112_legacy',
  projectName: 'W112 Legacy Project',
  promptId: 'pr_w112_legacy',
  conversationId: 'conv_w112_legacy',
  knowledgeId: 'kn_w112_legacy',
});
// Legacy tables migration must never rewrite (includes the seeded rows).
const LEGACY_TABLES = Object.freeze(['users', 'org_members', 'organizations', 'workspaces', 'projects', 'prompt_runs', 'conversations', 'knowledge_records']);
const MIGRATION_SECRET_KEY_PATTERN = /token|secret|password|proof|hash/i;

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();

function allTableRows(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const out = {};
  for (const { name } of tables) {
    if (name.startsWith('sqlite_')) continue;
    try { out[name] = db.prepare(`SELECT * FROM "${String(name).replace(/"/g, '""')}" ORDER BY rowid`).all(); }
    catch { /* virtual/shadow table shape not needed for the snapshot */ }
  }
  return out;
}
const snapshot = (db) => JSON.stringify(allTableRows(db));
function legacySnapshot(db) {
  const out = {};
  for (const table of LEGACY_TABLES) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  return JSON.stringify(out);
}

function attachDiagnostics(target, bucket) {
  target.on('console', (msg) => {
    const text = msg.text();
    bucket.consoleAll.push(`[${msg.type()}] ${text}`);
    if (msg.type() === 'error') bucket.consoleErrors.push(text);
  });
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

function assertNoSecretKeys(value, label) {
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        // Inventory counts are numbers keyed by table name (e.g. pairing_tokens is
        // a count, not a credential); only non-numeric fields can carry secrets.
        if (typeof child !== 'number') {
          assert.doesNotMatch(key, MIGRATION_SECRET_KEY_PATTERN, `${label}: response key ${key} must not expose secret material`);
        }
        walk(child);
      }
    }
  };
  walk(value);
}

test('V6.4 owner migration live E2E — real Chromium + temp auth-gated runtime + loopback IdP ticket → link → sign-in → rollback', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-owner-migration-live-e2e-2026-12-22.json');

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null;
  let server = null;
  let browser = null;
  let idp = null;
  let context = null;
  let page = null;
  let tempBase = '';
  let base = '';
  let port = null;
  let ownerAccountId = '';
  let firstClaimId = '';
  let secondClaimId = '';
  let rawProofTokens = [];
  const secrets = new Set();
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  noteSecret(AUTH_CLIENT_SECRET);
  const screenshots = [];

  // Records every /api/v1/auth/migration/* response (request JSON + body) in memory
  // for assertions; evidence gets a secret-free summary only.
  const wire = { migration: [], auth: [] };
  let pendingWire = [];
  const flushWire = async () => {
    for (;;) {
      if (pendingWire.length === 0) return;
      const batch = pendingWire.splice(0, pendingWire.length);
      await Promise.all(batch);
    }
  };
  const diag = { consoleAll: [], consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };

  const evidence = {
    kind: 'v64-owner-migration-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v64-migration-e2e',
    base: '1900fab',
    browser: null,
    runtime: {
      port: null, db: 'temp SQLite file (real migrations through 0064)', dataDirIsTemp: true, authConfigured: true,
      migrationsHead: null, migrationVersions: [],
    },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1)',
    owner: { subject: OWNER_USER.sub, name: OWNER_USER.name, email: OWNER_USER.email },
    seededLegacyData: { ...SEED },
    checks: {},
    wire: {},
    screenshots: [],
    defectsFound: [],
    observations: [],
    optInEnv: 'SHALL_V64_MIGRATION_E2E=1',
    command: 'SHALL_V64_MIGRATION_E2E=1 SHALL_V64_MIGRATION_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V64_MIGRATION_E2E_EVIDENCE=reports/evidence/v64-owner-migration-live-e2e-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-owner-migration-live-e2e.test.js',
    limits: [
      'Headless Chromium only (1440×900, light theme): no physical display, screen reader, VoiceOver or native WKWebView pass.',
      'Identity provider is the gated loopback test IdP only — no real Google account, client, token or endpoint is contacted. All data lives in a fresh temp SQLite file + temp data dir; owner runtime/data is never used.',
      'The blocked-preview step seeds one real blocker (account/inactive via shall_accounts.status=disabled) with a direct UPDATE on the temp SQLite row and restores it to active; no production data is mutated. The rendered blocked badge text is recorded as-is (see defectsFound if any).',
      'Rollback is link-level: it removes the linked Google identity, revokes account sessions and records the claim as rolled_back; it is not a database restore (legacy rows are asserted unchanged).',
      'The verified-identity ticket is in-memory per runtime process (10 min TTL); a restart would require Google verification again.',
      'Screenshots are captured after the relevant UI settled; they are evidence images, not a video recording of the flow.',
      'No mobile width / dark theme pass is claimed for this slice.',
    ],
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

  // A screenshot helper: temporarily enlarge the viewport so a tall Settings card
  // is captured whole, screenshot the locator (or the full page when null), restore.
  const capture = async (filename, locator = '#v3-account-settings') => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    const previous = page.viewportSize();
    await page.setViewportSize({ width: 1440, height: 1500 });
    try {
      if (locator) {
        const target = page.locator(locator).first();
        await target.scrollIntoViewIfNeeded();
        await target.screenshot({ path: join(screenshotDir, filename) });
      } else {
        await page.screenshot({ path: join(screenshotDir, filename) });
      }
    } finally {
      await page.setViewportSize(previous);
    }
    screenshots.push(filename);
  };

  // Scan what the page can actually expose for every secret recorded so far.
  const scanForLeaks = async (label) => {
    const scan = await page.evaluate(() => {
      const readStorage = (storage) => {
        const out = {};
        for (let i = 0; i < storage.length; i += 1) { const key = storage.key(i); out[key] = storage.getItem(key); }
        return out;
      };
      return {
        text: document.body ? document.body.innerText : '',
        html: document.documentElement ? document.documentElement.outerHTML : '',
        documentCookie: document.cookie || '',
        localStorage: readStorage(window.localStorage),
        sessionStorage: readStorage(window.sessionStorage),
      };
    });
    const surfaces = {
      domText: scan.text,
      domHtml: scan.html,
      documentCookie: scan.documentCookie,
      localStorage: JSON.stringify(scan.localStorage),
      sessionStorage: JSON.stringify(scan.sessionStorage),
      console: diag.consoleAll.join('\n'),
    };
    const clean = {};
    for (const [surface, text] of Object.entries(surfaces)) {
      let surfaceClean = true;
      for (const secret of secrets) {
        if (text.includes(secret)) surfaceClean = false;
      }
      assert.equal(surfaceClean, true, `${label}: secret material leaked into ${surface}`);
      clean[surface] = true;
    }
    evidence.checks.leakScans = evidence.checks.leakScans || {};
    evidence.checks.leakScans[label] = { clean, secretsChecked: secrets.size, localStorageKeys: Object.keys(scan.localStorage) };
    return clean;
  };

  const count = (sql, ...params) => Number(runtime.db.prepare(sql).get(...params).n);
  const tableCounts = () => ({
    accounts: count('SELECT COUNT(*) AS n FROM shall_accounts'),
    identities: count('SELECT COUNT(*) AS n FROM shall_account_identities'),
    claims: count('SELECT COUNT(*) AS n FROM shall_account_migration_claims'),
    proofs: count('SELECT COUNT(*) AS n FROM shall_account_owner_proofs'),
    sessions: count('SELECT COUNT(*) AS n FROM shall_account_sessions'),
    migrationAudit: count('SELECT COUNT(*) AS n FROM shall_account_migration_audit'),
  });
  const migrationResponses = (suffix) => wire.migration.filter((entry) => entry.path.endsWith(suffix));
  const latestResponse = (suffix) => migrationResponses(suffix).at(-1) || null;

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-migration-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    process.env.SHALL_OWNER_EMAIL = 'w112-migration-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_USER.name;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');

    // Settings renders the Updates card; give it a real temp install root so
    // opening Settings does not log the expected missing-root 503.
    const updateRoot = join(tempBase, 'update-root');
    const initialized = initializeInstall({
      root: updateRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
      files: { 'main.js': 'export const version = "1.0.0";\n' },
    });
    assert.equal(initialized.ok, true, `initializeInstall: ${JSON.stringify(initialized)}`);
    process.env.SHALL_UPDATE_ROOT = updateRoot;

    // --- Gated loopback auth IdP on a dynamic loopback port (browser-reachable).
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
      else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'migration.sqlite'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });

    const migrationVersions = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
    assert.equal(migrationVersions.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');
    assert.ok(migrationVersions.includes('0062_v64_accounts_identity'), 'the accounts/identity/migration migration must be applied');
    const migrationTables = runtime.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN
      ('shall_accounts','shall_account_identities','shall_account_migration_claims','shall_account_owner_proofs',
       'shall_account_sessions','shall_account_migration_audit') ORDER BY name`).all().map((row) => row.name);
    assert.equal(migrationTables.length, 6, `account migration tables missing: ${migrationTables.join(',')}`);
    evidence.runtime.migrationsHead = migrationVersions.at(-1);
    evidence.runtime.migrationVersions = migrationVersions.slice(-3);
    evidence.runtime.accountTables = migrationTables;

    // --- Seed legacy data so the dry-run preview has deterministic counts > bootstrap.
    // (Same temp SQLite the runtime files use; these rows are the "existing data".)
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(SEED.projectId, runtime.bootstrap.workspaceId, SEED.projectName, 'existing', 'active');
    runtime.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, status) VALUES (?,?,?,?)')
      .run(SEED.promptId, SEED.projectId, 'W112 legacy prompt kept with the owner', 'queued');
    runtime.db.prepare('INSERT INTO conversations (id, project_id, title) VALUES (?,?,?)')
      .run(SEED.conversationId, SEED.projectId, 'W112 legacy conversation');
    runtime.db.prepare('INSERT INTO knowledge_records (id, project_id, category, content, content_hash) VALUES (?,?,?,?,?)')
      .run(SEED.knowledgeId, SEED.projectId, 'architecture', 'W112 legacy knowledge record',
        createHash('sha256').update('w112-legacy-knowledge').digest('hex'));

    const baselineLegacy = legacySnapshot(runtime.db);
    const baselineTables = tableCounts();
    assert.deepEqual(baselineTables, { accounts: 0, identities: 0, claims: 0, proofs: 0, sessions: 0, migrationAudit: 0 },
      'the fresh temp runtime starts with zero account/migration rows');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();

    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page = await context.newPage();
    attachDiagnostics(page, diag);

    // Wire observer: migration API bodies + auth start/callback facts.
    page.on('response', (res) => {
      let url = null;
      try { url = new URL(res.url()); } catch { return; }
      const path = url.pathname;
      const request = res.request();
      let requestBody = null;
      try { requestBody = request.postDataJSON(); } catch { /* not JSON */ }
      if (path.startsWith('/api/v1/auth/migration/')) {
        pendingWire.push((async () => {
          let body = null;
          try { body = await res.json(); } catch { /* non-JSON */ }
          const headers = await res.allHeaders();
          const cacheControl = headers['cache-control'] || '';
          const entry = { method: request.method(), path, status: res.status(), requestBody, body, cacheControl };
          if (path.endsWith('/owner-proof') && body && body.proof && typeof body.proof.token === 'string') {
            rawProofTokens.push(body.proof.token);
            noteSecret(body.proof.token);
          }
          wire.migration.push(entry);
        })());
      } else if (path === '/api/v1/auth/google/start' || path === '/api/v1/auth/google/callback') {
        pendingWire.push((async () => {
          let body = null;
          try { body = await res.json(); } catch { /* callback 302 has no JSON body */ }
          const headers = await res.allHeaders();
          const entry = {
            method: request.method(), path, status: res.status(),
            requestBody: path.endsWith('/start') ? requestBody : null,
            // The page navigates away immediately after /start, so the JSON body may be
            // unavailable to Playwright; the request body still carries the intent.
            intent: body && typeof body.intent === 'string' ? body.intent
              : (requestBody && typeof requestBody.intent === 'string' ? requestBody.intent : null),
            prepared: body ? Boolean(body.authorizationUrl) : null,
            location: path.endsWith('/callback') ? (headers.location || '') : null,
          };
          wire.auth.push(entry);
        })());
      }
    });

    // =====================================================================
    // A. Signed-out /v3 landing → Account & Login → inventory-only dry run.
    // =====================================================================
    const snapshotBeforeLanding = snapshot(runtime.db);
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const landingText = squash(await page.locator('#v3-view').innerText());
    assert.match(landingText, /Sign in to open your workspace/);
    assert.equal(squash(await page.locator('#v3-view [data-auth-action="settings"]').innerText()), 'Account & Login settings');
    assert.equal((await context.cookies()).some((cookie) => cookie.name === 'shall_web_session'), false, 'signed-out landing has no session cookie');
    evidence.checks.landing = {
      url: page.url(),
      heading: 'Sign in to open your workspace',
      accountSettingsButton: 'Account & Login settings',
      sessionCookiePresent: false,
    };
    await capture('v64-owner-migration-live-e2e-01-landing-signed-out.png', null);

    await page.locator('#v3-view [data-auth-action="settings"]').click();
    await page.waitForSelector('#v3-account-migration', { state: 'visible', timeout: 30000 });
    assert.match(squash(await page.locator('#v3-account-settings-title').innerText()), /Account & Login/);
    assert.match(squash(await page.locator('#v3-account-migration').innerText()), /Local owner migration/);

    // Auto-loads the inventory-only preview (no verified ticket yet).
    await waitUntil(async () => {
      try { return (await page.locator('#v3-account-migration .account-migration-preview').count()) > 0; } catch { return false; }
    }, { timeout: 20000, label: 'signed-out inventory-only preview' });
    await flushWire();
    const previewNoTicket = latestResponse('/preview');
    assert.ok(previewNoTicket, 'the signed-out preview POST was observed on the wire');
    assert.equal(previewNoTicket.method, 'POST');
    assert.equal(previewNoTicket.status, 200);
    assert.equal(previewNoTicket.cacheControl, 'no-store');
    assert.equal(previewNoTicket.body.dryRun, true);
    assert.equal(previewNoTicket.body.writes, false);
    assert.equal(previewNoTicket.body.step, 'verify-google');
    assert.equal(previewNoTicket.body.eligible, false);
    assert.equal(previewNoTicket.body.verifiedIdentity, null);
    assert.ok(previewNoTicket.body.inventory.total >= 11, `inventory total ${previewNoTicket.body.inventory.total} includes the seeded legacy rows`);
    assert.equal(previewNoTicket.body.inventory.counts.projects, 1);
    assert.equal(previewNoTicket.body.inventory.counts.prompt_runs, 1);
    assert.equal(previewNoTicket.body.inventory.counts.conversations, 1);
    assert.equal(previewNoTicket.body.inventory.counts.knowledge_records, 1);
    assert.ok(previewNoTicket.body.warnings.some((warning) => warning.code === 'identity/verification-required'));
    assert.deepEqual(previewNoTicket.body.blockers, []);
    const previewNoTicketText = squash(await page.locator('#v3-account-migration').innerText());
    assert.match(previewNoTicketText, /Needs Google verification/);
    assert.match(previewNoTicketText, /Dry run · no writes/);
    assert.match(previewNoTicketText, /No verified Google identity for this preview/);
    assert.ok(previewNoTicketText.includes(`${previewNoTicket.body.inventory.total} records stay with the account`), 'UI shows the real inventory total');
    assert.ok(previewNoTicketText.includes(`${previewNoTicket.body.inventory.counts.projects} project`), 'UI shows the per-table project count');
    assert.ok(previewNoTicketText.includes('identity/verification-required'), 'UI renders the real warning code');
    assert.equal(await page.locator('[data-migration-confirm]').count(), 0, 'no confirm checkbox before a verified preview');
    assert.equal(await page.locator('#v3-migration-link').count(), 0, 'no link control before a verified preview');
    assert.equal(await page.locator('#v3-account-migration [data-auth-action="migration-verify"]').count(), 1, 'verify button present');
    assert.equal(await page.locator('#v3-account-migration [data-auth-action="migration-preview"]').count(), 1, 'preview button present');

    // Dry-run zero-write proof: the entire DB snapshot is byte-identical after
    // the landing + preview round trip.
    const snapshotAfterPreview = snapshot(runtime.db);
    assert.equal(snapshotAfterPreview, snapshotBeforeLanding, 'dry-run preview must not write any table');
    assert.equal(snapshotAfterPreview, JSON.stringify(allTableRows(runtime.db)));
    const afterPreviewTables = tableCounts();
    assert.deepEqual(afterPreviewTables, baselineTables, 'no account/identity/claim/proof/session/audit row was created by the dry run');
    evidence.checks.signedOutPreviewNoTicket = {
      wire: { method: 'POST', path: '/api/v1/auth/migration/preview', status: 200, cacheControl: 'no-store', requestBody: previewNoTicket.requestBody },
      preview: {
        dryRun: previewNoTicket.body.dryRun, writes: previewNoTicket.body.writes, step: previewNoTicket.body.step,
        eligible: previewNoTicket.body.eligible, alreadyLinked: previewNoTicket.body.alreadyLinked, collision: previewNoTicket.body.collision,
        blockers: previewNoTicket.body.blockers, warningCodes: previewNoTicket.body.warnings.map((warning) => warning.code),
        inventoryTotal: previewNoTicket.body.inventory.total, inventoryCounts: previewNoTicket.body.inventory.counts,
        inventoryFingerprint: previewNoTicket.body.inventory.fingerprint,
        idempotency: previewNoTicket.body.idempotency, verifiedIdentity: previewNoTicket.body.verifiedIdentity,
      },
      ui: {
        badge: 'Needs Google verification', dryRunLabel: 'Dry run · no writes', warningCodeRendered: 'identity/verification-required',
        confirmCheckboxes: 0, linkButtons: 0, verifyButtons: 1, previewButtons: 1,
      },
      dryRunZeroWrites: { allTableSnapshotEqual: true, ...afterPreviewTables },
    };
    await scanForLeaks('signedOutPreviewNoTicket');
    await capture('v64-owner-migration-live-e2e-02-preview-needs-verification.png');
    await page.waitForTimeout(150);
    // No owner-proof or link request may exist before the user confirms.
    assert.equal(migrationResponses('/owner-proof').length, 0);
    assert.equal(migrationResponses('/link').length, 0);

    // =====================================================================
    // B. Verify Google identity via the real UI button → loopback IdP →
    //    ticket cookie only → /v3?accountMigration=verified auto-opens settings.
    // =====================================================================
    await Promise.all([
      page.waitForURL((url) => url.pathname === '/v3' && url.searchParams.get('accountMigration') === 'verified', { timeout: 45000 }),
      page.locator('#v3-account-migration [data-auth-action="migration-verify"]').click(),
    ]);
    await page.waitForSelector('#v3-account-migration', { state: 'visible', timeout: 30000 });
    // The return auto-opens Account & Login with the verified READY preview.
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('Ready to link'); } catch { return false; }
    }, { timeout: 30000, label: 'verified READY preview after the IdP return' });
    await flushWire();

    const startEntry = wire.auth.find((entry) => entry.path === '/api/v1/auth/google/start' && entry.intent === 'owner_link');
    assert.ok(startEntry, 'the owner_link auth start POST was observed on the wire');
    assert.equal(startEntry.status, 200);
    assert.equal(startEntry.requestBody.intent, 'owner_link');
    assert.equal(startEntry.requestBody.prompt, 'select_account');
    assert.equal(startEntry.requestBody.returnTo, '/v3');
    const callbackEntry = wire.auth.filter((entry) => entry.path === '/api/v1/auth/google/callback').at(-1);
    assert.ok(callbackEntry, 'the loopback IdP callback was observed on the wire');
    assert.equal(callbackEntry.status, 302);
    assert.equal(callbackEntry.location, '/v3?accountMigration=verified');
    assert.equal(new URL(page.url()).searchParams.get('accountMigration'), 'verified');

    const cookiesAfterVerify = await context.cookies();
    const ticketCookie = cookiesAfterVerify.find((cookie) => cookie.name === 'shall_migration_ticket');
    assert.ok(ticketCookie, 'callback sets the shall_migration_ticket cookie');
    assert.equal(ticketCookie.httpOnly, true, 'ticket cookie is HttpOnly');
    assert.equal(ticketCookie.sameSite, 'Strict', 'ticket cookie is SameSite=Strict');
    assert.equal(ticketCookie.path, '/api/v1/auth');
    const ticketTtlSeconds = Math.round(ticketCookie.expires - Date.now() / 1000);
    assert.ok(ticketTtlSeconds > 480 && ticketTtlSeconds <= 600, `ticket TTL ~10 min, got ${ticketTtlSeconds}s`);
    noteSecret(ticketCookie.value);
    assert.equal(cookiesAfterVerify.some((cookie) => cookie.name === 'shall_web_session'), false, 'the migration ticket flow must NOT set a session cookie');
    const documentCookieAfterVerify = await page.evaluate(() => document.cookie || '');
    assert.equal(documentCookieAfterVerify.includes('shall_migration_ticket'), false, 'the HttpOnly ticket is not readable from script');
    assert.equal(documentCookieAfterVerify.includes('shall_web_session'), false, 'no session cookie readable from script');
    for (const cookie of cookiesAfterVerify) noteSecret(cookie.value);

    // No account/session row may exist from verification alone; compare the whole DB.
    assert.deepEqual(tableCounts(), baselineTables, 'verification wrote no account/identity/claim/proof/session/audit row');
    assert.equal(snapshot(runtime.db), snapshotAfterPreview, 'the OAuth verification ticket flow writes nothing to any table');
    assert.equal(legacySnapshot(runtime.db), baselineLegacy, 'verification never rewrites legacy rows');

    const readyPreview = latestResponse('/preview');
    assert.ok(readyPreview, 'the verified READY preview was observed');
    assert.equal(readyPreview.status, 200);
    assert.equal(readyPreview.body.dryRun, true);
    assert.equal(readyPreview.body.writes, false);
    assert.equal(readyPreview.body.step, 'ready');
    assert.equal(readyPreview.body.eligible, true);
    assert.equal(readyPreview.body.alreadyLinked, false);
    assert.equal(readyPreview.body.collision, false);
    assert.deepEqual(readyPreview.body.blockers, []);
    assert.ok(readyPreview.body.warnings.some((warning) => warning.code === 'account/will-be-created'), 'warning account/will-be-created is present');
    assert.equal(readyPreview.body.verifiedIdentity.subject, OWNER_USER.sub);
    assert.equal(readyPreview.body.verifiedIdentity.issuer, AUTH_ISSUER);
    assert.deepEqual(readyPreview.body.inventory.counts, previewNoTicket.body.inventory.counts, 'inventory counts are unchanged by verification');
    assert.equal(readyPreview.body.inventory.total, previewNoTicket.body.inventory.total);
    assert.equal(readyPreview.body.inventory.fingerprint, previewNoTicket.body.inventory.fingerprint);
    assert.equal(readyPreview.body.idempotency.outcome, 'new');

    const readyText = squash(await page.locator('#v3-account-migration').innerText());
    assert.match(readyText, /Ready to link/);
    assert.match(readyText, /Dry run · no writes/);
    assert.ok(readyText.includes(`Verified Google identity: subject ${OWNER_USER.sub}`), 'UI shows the verified Google subject');
    assert.ok(readyText.includes(`${readyPreview.body.inventory.total} records stay with the account`));
    assert.ok(readyText.includes('account/will-be-created'), 'UI renders the account/will-be-created warning');
    assert.ok(readyText.includes('Idempotence: new link (first attempt)'), 'UI shows the idempotence outcome');
    assert.equal(await page.locator('#v3-account-migration .account-notice.error').count(), 0, 'no blocker notice on the ready preview');
    assert.equal(await page.locator('[data-migration-confirm]').count(), 1, 'explicit confirmation checkbox is shown');
    assert.equal(await page.locator('[data-migration-confirm]').isChecked(), false, 'checkbox starts unchecked');
    const linkButton = page.locator('#v3-migration-link');
    assert.equal(await linkButton.count(), 1);
    assert.equal(await linkButton.isDisabled(), true, 'link button starts disabled');
    assert.equal(squash(await linkButton.innerText()), 'Link verified Google identity');
    const readyTextBeforeConfirm = await page.locator('#v3-account-migration').innerText();
    assert.match(squash(readyTextBeforeConfirm), /I explicitly confirm linking the verified Google identity/);
    assert.equal(await page.locator('#v3-account-migration [data-auth-action="migration-verify"]').count(), 0, 'verify button is replaced by the confirm controls');

    evidence.checks.verifyGoogleIdentity = {
      authStart: { method: 'POST', path: startEntry.path, status: 200, requestBody: startEntry.requestBody, intent: 'owner_link' },
      callback: { method: 'GET', path: callbackEntry.path, status: 302, location: '/v3?accountMigration=verified' },
      returnUrl: page.url().replace(base, ''),
      autoOpenedAccountLogin: true,
      ticketCookie: {
        present: true, httpOnly: ticketCookie.httpOnly, sameSite: ticketCookie.sameSite, path: ticketCookie.path,
        ttlSeconds: ticketTtlSeconds,
      },
      sessionCookiePresent: false,
      sessionRows: tableCounts().sessions,
      accountRows: tableCounts().accounts,
      identityRows: tableCounts().identities,
      claimRows: tableCounts().claims,
      proofRows: tableCounts().proofs,
      migrationAuditRows: tableCounts().migrationAudit,
      documentCookieReadableTicket: false,
    };
    evidence.checks.readyPreview = {
      wire: { method: 'POST', path: '/api/v1/auth/migration/preview', status: 200 },
      preview: {
        dryRun: readyPreview.body.dryRun, writes: readyPreview.body.writes, step: readyPreview.body.step,
        eligible: readyPreview.body.eligible, alreadyLinked: readyPreview.body.alreadyLinked, collision: readyPreview.body.collision,
        blockers: readyPreview.body.blockers, warningCodes: readyPreview.body.warnings.map((warning) => warning.code),
        verifiedIdentity: readyPreview.body.verifiedIdentity,
        inventoryTotal: readyPreview.body.inventory.total, inventoryCounts: readyPreview.body.inventory.counts,
        idempotency: readyPreview.body.idempotency,
      },
      ui: {
        badge: 'Ready to link', dryRunLabel: 'Dry run · no writes', verifiedSubjectShown: true,
        warningCodeRendered: 'account/will-be-created', idempotenceLabel: 'new link (first attempt)',
        confirmCheckbox: 1, checkboxChecked: false, linkButtonDisabledBeforeConfirm: true,
        linkButtonLabel: 'Link verified Google identity', blockersRendered: 0,
      },
    };
    await scanForLeaks('readyPreview');
    await capture('v64-owner-migration-live-e2e-03-preview-ready.png');
    assert.equal(migrationResponses('/owner-proof').length, 0, 'no owner-proof request before the explicit confirm');

    // =====================================================================
    // C. Explicit checkbox → enabled Link → owner-proof → link (confirm:true)
    // =====================================================================
    await page.locator('[data-migration-confirm]').check();
    await waitUntil(async () => !(await linkButton.isDisabled()), { timeout: 10000, label: 'link button enabled after checking the confirm checkbox' });
    assert.equal(await page.locator('[data-migration-confirm]').isChecked(), true);
    await flushWire();
    assert.equal(migrationResponses('/owner-proof').length, 0, 'checking the checkbox alone issues no proof');
    assert.equal(migrationResponses('/link').length, 0, 'checking the checkbox alone sends no link request');
    assert.equal(snapshot(runtime.db), snapshotAfterPreview, 'checking the checkbox writes nothing');
    const confirmGateSnapshot = snapshot(runtime.db);

    const linkButtonCountBefore = migrationResponses('/link').length;
    await linkButton.click();
    // "Linking…" while busy, then the success notice + already-linked preview.
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('Google identity linked.'); } catch { return false; }
    }, { timeout: 30000, label: 'linked success notice' });
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('already linked to the local owner account'); } catch { return false; }
    }, { timeout: 20000, label: 'already-linked preview after the link' });
    await flushWire();
    assert.equal(migrationResponses('/link').length, linkButtonCountBefore + 1, 'exactly one link request was sent by the click');

    const proofEntry = migrationResponses('/owner-proof').at(-1);
    assert.ok(proofEntry, 'the owner-proof POST was observed');
    assert.equal(proofEntry.status, 201);
    assert.equal(proofEntry.cacheControl, 'no-store');
    assert.deepEqual(proofEntry.requestBody, {});
    assert.equal(typeof proofEntry.body.proof.token, 'string');
    assert.ok(proofEntry.body.proof.token.length >= 32);
    assert.ok(rawProofTokens.includes(proofEntry.body.proof.token));
    const proofToken = proofEntry.body.proof.token;

    const linkEntry = migrationResponses('/link').at(-1);
    assert.ok(linkEntry, 'the link POST was observed');
    assert.equal(linkEntry.status, 200);
    assert.equal(linkEntry.cacheControl, 'no-store');
    assert.equal(linkEntry.requestBody.confirm, true, 'the UI sends confirm:true');
    assert.equal(typeof linkEntry.requestBody.idempotencyKey, 'string');
    assert.ok(linkEntry.requestBody.idempotencyKey.startsWith('mig-'));
    assert.equal(linkEntry.requestBody.ownerProofToken, proofToken, 'the one-time proof from the observed owner-proof response is sent to link');
    assert.equal(linkEntry.body.linked, true);
    assert.equal(linkEntry.body.idempotent, false);
    assert.equal(linkEntry.body.identityCreated, true);
    assert.equal(linkEntry.body.claimPrepared, true);
    assert.equal(linkEntry.body.signedIn, false);
    assert.equal(linkEntry.body.claim.status, 'linked');
    assert.equal(linkEntry.body.claim.subject, OWNER_USER.sub);
    assert.equal(linkEntry.body.identity.subject, OWNER_USER.sub);
    assert.equal(linkEntry.body.identity.issuer, AUTH_ISSUER);
    firstClaimId = linkEntry.body.claimId;
    assert.match(firstClaimId, /^claim_[0-9a-f]+$/);
    assertNoSecretKeys(linkEntry.body, 'link response');
    for (const secret of secrets) {
      assert.equal(JSON.stringify(linkEntry.body).includes(secret), false, 'link response must not echo proof/ticket/secrets');
    }

    // Server-side state: identity + linked claim + hash-only proof, still no session.
    const linkedIdentityRow = runtime.db.prepare('SELECT * FROM shall_account_identities WHERE issuer = ? AND subject = ?').get(AUTH_ISSUER, OWNER_USER.sub);
    assert.ok(linkedIdentityRow, 'identity row exists after link');
    ownerAccountId = linkedIdentityRow.account_id;
    assert.equal(ownerAccountId, linkEntry.body.claim ? runtime.db.prepare('SELECT account_id FROM shall_account_migration_claims WHERE id = ?').get(firstClaimId).account_id : ownerAccountId);
    const ownerAccountRow = runtime.db.prepare('SELECT * FROM shall_accounts WHERE id = ?').get(ownerAccountId);
    assert.ok(ownerAccountRow, 'the normalized owner account row was created by the confirmed link');
    assert.equal(ownerAccountRow.user_id, runtime.bootstrap.owner.id);
    assert.equal(ownerAccountRow.status, 'active');
    const firstClaimRow = runtime.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(firstClaimId);
    assert.equal(firstClaimRow.status, 'linked');
    assert.equal(firstClaimRow.subject, OWNER_USER.sub);
    assert.equal(firstClaimRow.idempotency_key, linkEntry.requestBody.idempotencyKey);
    assert.equal(firstClaimRow.identity_id, linkedIdentityRow.id);
    const proofRow = runtime.db.prepare('SELECT * FROM shall_account_owner_proofs WHERE id = ?').get(proofEntry.body.proof.proofId);
    assert.ok(proofRow, 'the proof row exists');
    assert.notEqual(proofRow.token_hash, proofToken, 'only the proof hash is stored');
    assert.equal(JSON.stringify(allTableRows(runtime.db)).includes(proofToken), false, 'the raw one-time proof token is not stored in any DB row');
    const auditAfterLink = runtime.db.prepare('SELECT event FROM shall_account_migration_audit ORDER BY rowid').all().map((row) => row.event);
    assert.deepEqual(auditAfterLink, ['proof_issued', 'claim_prepared', 'link_committed']);
    assert.equal(tableCounts().sessions, 0, 'the link route creates no session row');
    assert.equal(tableCounts().identities, 1);
    assert.equal(tableCounts().claims, 1);
    assert.equal(legacySnapshot(runtime.db), baselineLegacy, 'the confirmed link never rewrites legacy rows');

    const cookiesAfterLink = await context.cookies();
    assert.equal(cookiesAfterLink.some((cookie) => cookie.name === 'shall_web_session'), false, 'the link route sets no session cookie');
    assert.ok(cookiesAfterLink.some((cookie) => cookie.name === 'shall_migration_ticket'), 'the ticket remains until the normal sign-in clears it');
    for (const cookie of cookiesAfterLink) noteSecret(cookie.value);
    const signedOutStatusRes = await context.request.get(`${base}/api/v1/auth/status`);
    assert.equal(signedOutStatusRes.status(), 200);
    assert.equal((await signedOutStatusRes.json()).signedIn, false, '/auth/status reports signedOut after linking');
    const signedOutMeRes = await context.request.get(`${base}/api/v1/auth/me`);
    assert.equal(signedOutMeRes.status(), 401, '/auth/me rejects after linking (not signed in)');
    const signedOutMigrationStatusRes = await context.request.get(`${base}/api/v1/auth/migration/status`);
    assert.equal(signedOutMigrationStatusRes.status(), 401, 'migration status still requires a session');

    const linkedText = squash(await page.locator('#v3-account-migration').innerText());
    assert.match(linkedText, /Google identity linked\./);
    assert.match(linkedText, /Linking does not sign you in/);
    assert.ok(linkedText.includes(firstClaimId), 'UI shows the real claim id');
    assert.match(linkedText, /Already linked/);
    assert.match(linkedText, /Dry run · no writes/);
    assert.match(linkedText, /This Google identity is already linked to the local owner account/);
    assert.equal(await page.locator('[data-migration-confirm]').count(), 0, 'no confirm checkbox once already linked');
    assert.equal(await page.locator('#v3-migration-link').count(), 0, 'no link button once already linked');
    assert.equal(await page.locator('#v3-account-migration [data-auth-action="signin"]').count(), 1, 'a normal Sign in with Google button is offered');
    const alreadyLinkedPreview = latestResponse('/preview');
    assert.equal(alreadyLinkedPreview.body.step, 'already-linked');
    assert.equal(alreadyLinkedPreview.body.alreadyLinked, true);
    assert.equal(alreadyLinkedPreview.body.eligible, false);
    assert.equal(alreadyLinkedPreview.body.idempotency.outcome, 'already-linked');
    assert.ok(alreadyLinkedPreview.body.warnings.some((warning) => warning.code === 'identity/already-linked'));
    assert.equal(alreadyLinkedPreview.body.verifiedIdentity.subject, OWNER_USER.sub);

    evidence.checks.link = {
      proofWire: {
        method: 'POST', path: '/api/v1/auth/migration/owner-proof', status: 201, cacheControl: 'no-store',
        requestBody: {}, proofId: proofEntry.body.proof.proofId, ttlMs: proofEntry.body.proof.ttlMs,
        tokenReturnedOnce: true, tokenLength: proofToken.length, tokenLooksRandom: proofToken.length >= 32,
        storedRawInAnyDbRow: false, storedHashOnly: true,
      },
      linkWire: {
        method: 'POST', path: '/api/v1/auth/migration/link', status: 200, cacheControl: 'no-store',
        request: {
          confirm: linkEntry.requestBody.confirm, idempotencyKey: linkEntry.requestBody.idempotencyKey,
          ownerProofTokenPresent: true, ownerProofTokenSentMatchesProofResponse: true,
        },
        response: {
          linked: linkEntry.body.linked, idempotent: linkEntry.body.idempotent, identityCreated: linkEntry.body.identityCreated,
          claimPrepared: linkEntry.body.claimPrepared, claimResumed: linkEntry.body.claimResumed, claimId: linkEntry.body.claimId,
          claimStatus: linkEntry.body.claim.status, subject: linkEntry.body.identity.subject, signedIn: linkEntry.body.signedIn,
          next: linkEntry.body.next,
        },
      },
      confirmGate: { checkboxChecked: true, linkEnabledAfterCheck: true, noWriteOnCheck: true, noProofBeforeConfirm: true },
      db: {
        accounts: tableCounts().accounts, identities: 1, claims: 1, proofs: 1, sessions: 0,
        claimsDetail: [{ id: firstClaimRow.id, status: firstClaimRow.status, subject: firstClaimRow.subject, idempotencyKey: firstClaimRow.idempotency_key }],
        ownerAccountId, auditEvents: auditAfterLink, legacyRowsUnchanged: true, rawProofTokenStored: false,
      },
      cookiesAfterLink: { sessionPresent: false, ticketStillPresent: true },
      signedOutApis: { authStatusHttp: 200, authStatusSignedIn: false, meHttp: 401, migrationStatusHttp: 401 },
      alreadyLinkedPreview: {
        wire: { status: 200 }, step: alreadyLinkedPreview.body.step, alreadyLinked: alreadyLinkedPreview.body.alreadyLinked,
        eligible: alreadyLinkedPreview.body.eligible, idempotencyOutcome: alreadyLinkedPreview.body.idempotency.outcome,
        warningCodes: alreadyLinkedPreview.body.warnings.map((warning) => warning.code),
        verifiedSubject: alreadyLinkedPreview.body.verifiedIdentity.subject,
      },
      ui: {
        successNotice: true, linkingDoesNotSignYouIn: true, claimIdShown: firstClaimId,
        badge: 'Already linked', dryRunLabel: 'Dry run · no writes', notice: 'already linked to the local owner account',
        confirmCheckboxes: 0, linkButtons: 0, signInButtons: 1,
      },
    };
    assert.equal(snapshot(runtime.db) === confirmGateSnapshot, false, 'the confirmed link wrote rows (unlike the dry run)');
    await scanForLeaks('linkedStillSignedOut');
    await capture('v64-owner-migration-live-e2e-04-linked-still-signed-out.png');

    // =====================================================================
    // D. Normal Google sign-in (same identity) → Account & Login status
    // =====================================================================
    const signInButtons = page.locator('#v3-account-migration [data-auth-action="signin"]');
    await Promise.all([
      page.waitForURL((url) => url.pathname === '/v3' && url.search === '', { timeout: 45000 }),
      signInButtons.first().click(),
    ]);
    await waitUntil(async () => {
      try { return (await page.locator('#v3-account-button').innerText()).includes(OWNER_USER.name); } catch { return false; }
    }, { timeout: 30000, label: 'normal sign-in after link shows the owner account' });
    await flushWire();
    const signInStart = wire.auth.filter((entry) => entry.path === '/api/v1/auth/google/start').at(-1);
    assert.ok(signInStart, 'the normal sign-in start was observed');
    assert.equal(signInStart.status, 200);
    assert.notEqual(signInStart.intent, 'owner_link', 'normal sign-in does not use the owner_link intent');
    assert.equal(signInStart.requestBody.intent, undefined, 'normal sign-in body has no intent override');
    const signInCallback = wire.auth.filter((entry) => entry.path === '/api/v1/auth/google/callback').at(-1);
    assert.ok(signInCallback);
    assert.equal(signInCallback.status, 302);
    assert.equal(signInCallback.location, '/v3');
    const cookiesAfterSignIn = await context.cookies();
    const sessionCookie = cookiesAfterSignIn.find((cookie) => cookie.name === 'shall_web_session');
    assert.ok(sessionCookie, 'normal Google sign-in sets the session cookie');
    assert.equal(sessionCookie.httpOnly, true);
    assert.equal(sessionCookie.sameSite, 'Strict');
    assert.equal(sessionCookie.path, '/');
    noteSecret(sessionCookie.value);
    assert.equal(cookiesAfterSignIn.some((cookie) => cookie.name === 'shall_migration_ticket'), false, 'normal sign-in clears the migration ticket cookie');
    assert.equal(tableCounts().sessions, 1, 'exactly one session row after the normal sign-in');
    for (const cookie of cookiesAfterSignIn) noteSecret(cookie.value);
    const accountButtonText = squash(await page.locator('#v3-account-button').innerText());

    // Open Settings via the real gear → Account & Login → migration status.
    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('#v3-account-settings', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await page.locator('#v3-account-settings .account-migration-facts').count()) > 0; } catch { return false; }
    }, { timeout: 20000, label: 'signed-in migration status panel' });
    await flushWire();
    const statusEntry = latestResponse('/status');
    assert.ok(statusEntry, 'GET /api/v1/auth/migration/status was observed from the UI');
    assert.equal(statusEntry.status, 200);
    assert.equal(statusEntry.cacheControl, 'no-store');
    assert.equal(statusEntry.body.signedIn, true);
    assert.equal(statusEntry.body.isInstanceOwner, true);
    assert.equal(statusEntry.body.linked, true);
    assert.equal(statusEntry.body.accountId, ownerAccountId);
    assert.equal(statusEntry.body.accountStatus, 'active');
    assert.equal(statusEntry.body.identities.length, 1);
    assert.equal(statusEntry.body.identities[0].subject, OWNER_USER.sub);
    assert.equal(statusEntry.body.pendingClaims, 0);
    assert.equal(statusEntry.body.rollbackAvailable, true);
    assert.equal(statusEntry.body.claims.length, 1);
    assert.equal(statusEntry.body.claims[0].id, firstClaimId);
    assert.equal(statusEntry.body.claims[0].status, 'linked');
    assert.equal(statusEntry.body.claims[0].rollbackReason, null);
    assert.equal(statusEntry.body.inventory.total, previewNoTicket.body.inventory.total, 'status reports the same preserved record total');
    assert.deepEqual(statusEntry.body.audit.map((event) => event.event), ['proof_issued', 'claim_prepared', 'link_committed']);
    assertNoSecretKeys(statusEntry.body, 'migration status response');
    for (const secret of secrets) {
      assert.equal(JSON.stringify(statusEntry.body).includes(secret), false, 'migration status must not echo tokens/secrets');
    }

    const statusText = squash(await page.locator('#v3-account-settings').innerText());
    assert.match(statusText, /Account & Login/);
    assert.match(statusText, /Local owner migration/);
    assert.match(statusText, /Linked Google identities\s*1/);
    assert.match(statusText, /Pending migration claims\s*0/);
    assert.match(statusText, new RegExp(`Records preserved\\s*${previewNoTicket.body.inventory.total}`));
    assert.ok(statusText.includes(OWNER_USER.sub), 'status panel shows the linked identity subject');
    assert.ok(statusText.includes(firstClaimId), 'status panel shows the claim id');
    assert.ok(statusText.includes('linked'), 'status panel shows the linked claim badge');
    const rollbackButtonsBefore = await page.locator('#v3-account-settings [data-auth-action="migration-rollback"]').count();
    assert.equal(rollbackButtonsBefore, 1, 'one Roll back link control for the linked claim');
    assert.equal(await page.locator('#v3-account-settings [data-auth-action="migration-status"]').count(), 1, 'Refresh migration status control present');

    evidence.checks.normalSignInAndStatus = {
      normalSignIn: {
        startStatus: signInStart.status, startIntent: signInStart.intent, startRequestBody: signInStart.requestBody,
        callbackStatus: signInCallback.status, callbackLocation: signInCallback.location,
        sessionCookie: { present: true, httpOnly: true, sameSite: 'Strict', path: '/' },
        ticketCookieCleared: true, sessionRows: tableCounts().sessions,
        accountButtonText,
      },
      statusWire: {
        method: 'GET', path: '/api/v1/auth/migration/status', status: 200, cacheControl: 'no-store',
        signedIn: true, isInstanceOwner: true, linked: true, accountId: ownerAccountId, accountStatus: 'active',
        identities: statusEntry.body.identities.map((identity) => ({ issuer: identity.issuer, subject: identity.subject })),
        pendingClaims: 0, rollbackAvailable: true,
        claims: statusEntry.body.claims.map((claim) => ({ id: claim.id, status: claim.status, subject: claim.subject, rollbackReason: claim.rollbackReason })),
        inventoryTotal: statusEntry.body.inventory.total,
        auditEvents: statusEntry.body.audit.map((event) => event.event),
      },
      ui: {
        accountLoginHeading: true, localOwnerMigrationHeading: true,
        linkedIdentitiesFact: '1', pendingClaimsFact: '0', recordsPreservedFact: String(statusEntry.body.inventory.total),
        linkedSubjectShown: true, claimIdShown: true, rollbackButtons: rollbackButtonsBefore,
        refreshStatusButton: true,
      },
    };
    await scanForLeaks('signedInStatus');
    await capture('v64-owner-migration-live-e2e-05-account-login-linked-status.png');

    // =====================================================================
    // E. Rollback modal: mandatory reason + explicit confirm
    // =====================================================================
    await page.locator('#v3-account-settings [data-auth-action="migration-rollback"]').first().click();
    await page.waitForSelector('#v3-modal:not([hidden])', { state: 'visible', timeout: 15000 });
    assert.equal(squash(await page.locator('#v3-modal-title').innerText()), 'Roll back Google link');
    const modalText = squash(await page.locator('#v3-modal-box').innerText());
    assert.match(modalText, /removes the linked Google identity/);
    assert.match(modalText, /revokes\s*all\s*active sessions/);
    assert.match(modalText, /not\s*deleted or reassigned/);
    assert.equal(await page.locator('#v3-migration-rollback-reason').count(), 1, 'rollback reason input present');
    assert.equal(await page.locator('#v3-migration-rollback-confirm').count(), 1, 'rollback confirm button present');
    assert.equal(await page.locator('#v3-migration-rollback-cancel').count(), 1, 'rollback cancel button present');

    // Empty reason → in-modal notice, no rollback request.
    await page.locator('#v3-migration-rollback-confirm').click();
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-migration-rollback-notice').innerText()).includes('Enter a reason to roll back this link.'); } catch { return false; }
    }, { timeout: 10000, label: 'empty-reason rollback notice' });
    await flushWire();
    assert.equal(migrationResponses('/rollback').length, 0, 'empty reason sends no rollback request');
    assert.equal(await page.locator('#v3-modal:not([hidden])').count(), 1, 'modal stays open after refusing an empty reason');

    await page.locator('#v3-migration-rollback-reason').fill(ROLLBACK_REASON);
    assert.equal(await page.locator('#v3-migration-rollback-reason').inputValue(), ROLLBACK_REASON);
    await capture('v64-owner-migration-live-e2e-06-rollback-modal.png', '#v3-modal-box');

    await page.locator('#v3-migration-rollback-confirm').click();
    await waitUntil(async () => {
      try { return (await page.locator('#v3-modal').getAttribute('hidden')) !== null; } catch { return false; }
    }, { timeout: 30000, label: 'rollback modal closes after confirm' });
    await waitUntil(async () => {
      try {
        const text = squash(await page.locator('#v3-view').innerText());
        return text.includes('Sign in to open your workspace') && (await page.locator('#v3-view [data-auth-action="signin"]').count()) > 0;
      } catch { return false; }
    }, { timeout: 30000, label: 'signed-out landing after rollback revoked the session' });
    await flushWire();

    const rollbackEntry = latestResponse('/rollback');
    assert.ok(rollbackEntry, 'the rollback POST was observed');
    assert.equal(rollbackEntry.method, 'POST');
    assert.equal(rollbackEntry.status, 200);
    assert.equal(rollbackEntry.cacheControl, 'no-store');
    assert.deepEqual(rollbackEntry.requestBody, { claimId: firstClaimId, reason: ROLLBACK_REASON, confirm: true });
    assert.equal(rollbackEntry.body.rolledBack, true);
    assert.equal(rollbackEntry.body.claimId, firstClaimId);
    assert.equal(rollbackEntry.body.status, 'rolled_back');
    assert.equal(rollbackEntry.body.signedIn, false);
    assert.ok(Number(rollbackEntry.body.sessionsRevoked) >= 1, 'rollback revoked at least the signed-in session');
    assert.equal(rollbackEntry.body.removedIdentity.subject, OWNER_USER.sub);
    assertNoSecretKeys(rollbackEntry.body, 'rollback response');

    // Server-side after rollback: identity removed, claim rolled_back, sessions revoked, legacy untouched.
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities WHERE issuer = ? AND subject = ?').get(AUTH_ISSUER, OWNER_USER.sub).n, 0, 'linked identity row removed');
    const rolledBackClaim = runtime.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(firstClaimId);
    assert.equal(rolledBackClaim.status, 'rolled_back');
    assert.equal(rolledBackClaim.rollback_reason, ROLLBACK_REASON);
    assert.ok(rolledBackClaim.rolled_back_at, 'rolled_back_at is recorded');
    assert.equal(rolledBackClaim.rolled_back_by, runtime.bootstrap.owner.id);
    const sessionRowsAfterRollback = runtime.db.prepare('SELECT * FROM shall_account_sessions ORDER BY rowid').all();
    assert.equal(sessionRowsAfterRollback.length, 1);
    assert.ok(sessionRowsAfterRollback.every((row) => row.revoked_at), 'every session for the account is revoked');
    assert.equal(sessionRowsAfterRollback[0].revoked_reason, 'migration_rollback');
    const auditAfterRollback = runtime.db.prepare('SELECT event FROM shall_account_migration_audit ORDER BY rowid').all().map((row) => row.event);
    assert.deepEqual(auditAfterRollback, ['proof_issued', 'claim_prepared', 'link_committed', 'link_rolled_back']);
    assert.equal(legacySnapshot(runtime.db), baselineLegacy, 'rollback leaves every legacy row unchanged');
    assert.ok(runtime.db.prepare('SELECT id FROM shall_accounts WHERE id = ?').get(ownerAccountId), 'the normalized account row stays after rollback');
    const cookiesAfterRollback = await context.cookies();
    assert.equal(cookiesAfterRollback.some((cookie) => cookie.name === 'shall_web_session'), false, 'the session cookie is cleared by rollback');
    const afterRollbackMe = await context.request.get(`${base}/api/v1/auth/me`);
    assert.equal(afterRollbackMe.status(), 401, 'the revoked session no longer resolves');
    const afterRollbackStatus = await context.request.get(`${base}/api/v1/auth/status`);
    assert.equal((await afterRollbackStatus.json()).signedIn, false);
    const afterRollbackMigrationStatus = await context.request.get(`${base}/api/v1/auth/migration/status`);
    assert.equal(afterRollbackMigrationStatus.status(), 401, 'signed-out migration status is 401 after rollback');

    const landingAfterRollback = squash(await page.locator('#v3-view').innerText());
    assert.match(landingAfterRollback, /Sign in to open your workspace/);
    assert.equal(landingAfterRollback.includes(firstClaimId), false, 'the signed-out landing shows no migration state');
    const footerAfterRollback = squash(await page.locator('#v3-account-button').innerText());
    assert.match(footerAfterRollback, /Sign in/);
    assert.equal(footerAfterRollback.includes(OWNER_USER.name), false, 'signed-out footer no longer shows the owner name');

    evidence.checks.rollback = {
      modal: {
        title: 'Roll back Google link', consequenceText: true, reasonInput: true, confirmButton: true, cancelButton: true,
        emptyReasonRefused: true, emptyReasonNotice: 'Enter a reason to roll back this link.',
        noRequestOnEmptyReason: true, reasonEntered: ROLLBACK_REASON,
      },
      wire: {
        method: 'POST', path: '/api/v1/auth/migration/rollback', status: 200, cacheControl: 'no-store',
        requestBody: rollbackEntry.requestBody,
        response: {
          rolledBack: rollbackEntry.body.rolledBack, claimId: rollbackEntry.body.claimId, status: rollbackEntry.body.status,
          signedIn: rollbackEntry.body.signedIn, sessionsRevoked: rollbackEntry.body.sessionsRevoked,
          removedIdentity: { issuer: rollbackEntry.body.removedIdentity.issuer, subject: rollbackEntry.body.removedIdentity.subject },
        },
      },
      db: {
        identities: 0, claimStatus: 'rolled_back', rollbackReason: ROLLBACK_REASON,
        sessionsRevoked: sessionRowsAfterRollback.length, sessionRevokeReason: 'migration_rollback',
        auditEvents: auditAfterRollback, legacyRowsUnchanged: true, ownerAccountStillExists: true,
      },
      after: {
        sessionCookiePresent: false, meHttp: 401, authStatusSignedIn: false, migrationStatusHttp: 401,
        landingShown: true, landingShowsMigrationState: false,
      },
    };
    await scanForLeaks('rolledBackSignedOut');
    await capture('v64-owner-migration-live-e2e-07-rollback-signed-out.png', null);

    // =====================================================================
    // F. Seeded blocker preview (account/inactive) → recover → relink →
    //    Local owner migration status shows the rolled-back history.
    // =====================================================================
    runtime.db.prepare("UPDATE shall_accounts SET status = 'disabled' WHERE id = ?").run(ownerAccountId);
    await page.locator('#v3-view [data-auth-action="settings"]').click();
    await page.waitForSelector('#v3-account-migration', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await page.locator('#v3-account-migration .account-migration-preview').count()) > 0; } catch { return false; }
    }, { timeout: 20000, label: 'second signed-out inventory preview' });
    await page.locator('#v3-account-migration [data-auth-action="migration-verify"]').click();
    await page.waitForURL((url) => url.pathname === '/v3' && url.searchParams.get('accountMigration') === 'verified', { timeout: 45000 });
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('Blocked'); } catch { return false; }
    }, { timeout: 30000, label: 'blocked preview with the seeded account/inactive blocker' });
    await flushWire();
    const cookiesAfterSecondVerify = await context.cookies();
    for (const cookie of cookiesAfterSecondVerify) noteSecret(cookie.value);
    assert.ok(cookiesAfterSecondVerify.some((cookie) => cookie.name === 'shall_migration_ticket'), 'a fresh ticket cookie is set by the second verification');
    assert.equal(cookiesAfterSecondVerify.some((cookie) => cookie.name === 'shall_web_session'), false, 'the second verification still creates no session cookie');
    const blockedPreviewEntry = latestResponse('/preview');
    assert.ok(blockedPreviewEntry);
    assert.equal(blockedPreviewEntry.status, 200);
    assert.equal(blockedPreviewEntry.body.step, 'blocked');
    assert.equal(blockedPreviewEntry.body.eligible, false);
    assert.equal(blockedPreviewEntry.body.collision, false);
    assert.ok(blockedPreviewEntry.body.blockers.some((blocker) => blocker.code === 'account/inactive'), 'preview reports the account/inactive blocker');
    assert.ok(blockedPreviewEntry.body.blockers.every((blocker) => typeof blocker.message === 'string' && blocker.message.length > 0));
    const blockedText = squash(await page.locator('#v3-account-migration').innerText());
    assert.match(blockedText, /Blocked:/);
    assert.match(blockedText, /the legacy owner account is not active/);
    assert.match(blockedText, /Nothing was changed/);
    assert.equal(await page.locator('[data-migration-confirm]').count(), 0, 'blocked preview offers no confirm checkbox');
    assert.equal(await page.locator('#v3-migration-link').count(), 0, 'blocked preview offers no link button');
    assert.equal(await page.locator('#v3-account-migration [data-auth-action="migration-verify"]').count(), 1, 'blocked preview offers a different-identity verification retry');
    assert.equal(await page.locator('#v3-account-migration [data-auth-action="migration-preview"]').count(), 1, 'blocked preview offers Preview again');
    const blockedBadgeText = squash(await page.locator('#v3-account-migration .account-migration-preview .badge').first().innerText());
    assert.match(blockedBadgeText, /^Blocked/);
    evidence.checks.blockedPreview = {
      seededBlocker: 'direct temp-SQLite UPDATE shall_accounts SET status=disabled for the owner account, then restored to active',
      preview: {
        step: blockedPreviewEntry.body.step, eligible: blockedPreviewEntry.body.eligible, collision: blockedPreviewEntry.body.collision,
        blockers: blockedPreviewEntry.body.blockers, warningCodes: blockedPreviewEntry.body.warnings.map((warning) => warning.code),
      },
      ui: {
        badgeText: blockedBadgeText, blockedNoticeShown: true, noConfirmCheckbox: true, noLinkButton: true,
        verifyButton: 1, previewAgainButton: 1,
      },
    };
    await capture('v64-owner-migration-live-e2e-08-blocked-preview.png');

    // Restore the account → read-only Preview again recovers to READY with the same ticket.
    runtime.db.prepare("UPDATE shall_accounts SET status = 'active' WHERE id = ?").run(ownerAccountId);
    await page.locator('#v3-account-migration [data-auth-action="migration-preview"]').click();
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('Ready to link'); } catch { return false; }
    }, { timeout: 20000, label: 'recovered READY preview after restoring the account' });
    await flushWire();
    const recoveredPreview = latestResponse('/preview');
    assert.equal(recoveredPreview.body.step, 'ready');
    assert.equal(recoveredPreview.body.eligible, true);
    assert.equal(recoveredPreview.body.verifiedIdentity.subject, OWNER_USER.sub);
    assert.equal(await page.locator('[data-migration-confirm]').count(), 1, 'recovered preview offers confirm again');

    // Relink with the same identity through the real UI.
    await page.locator('[data-migration-confirm]').check();
    await waitUntil(async () => !(await page.locator('#v3-migration-link').isDisabled()), { timeout: 10000, label: 'relink button enabled' });
    await page.locator('#v3-migration-link').click();
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('Google identity linked.'); } catch { return false; }
    }, { timeout: 30000, label: 'second link success' });
    await waitUntil(async () => {
      try { return squash(await page.locator('#v3-account-migration').innerText()).includes('already linked to the local owner account'); } catch { return false; }
    }, { timeout: 20000, label: 'second already-linked preview' });
    await flushWire();
    const secondLinkEntry = latestResponse('/link');
    assert.equal(secondLinkEntry.status, 200);
    assert.equal(secondLinkEntry.body.linked, true);
    assert.equal(secondLinkEntry.body.idempotent, false);
    assert.notEqual(secondLinkEntry.body.claimId, firstClaimId, 'relink creates a fresh claim (new idempotency key)');
    secondClaimId = secondLinkEntry.body.claimId;
    assert.equal(secondLinkEntry.body.claim.status, 'linked');
    assert.equal(tableCounts().claims, 2);
    assert.equal(tableCounts().identities, 1);
    assert.equal(tableCounts().proofs, 2);
    const activeSessionsAfterRelink = count('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE revoked_at IS NULL');
    assert.equal(activeSessionsAfterRelink, 0, 'the second link also creates no active session (the first session row stays revoked)');
    const totalSessionsAfterRelink = tableCounts().sessions;
    assert.equal(totalSessionsAfterRelink, 1, 'only the revoked first session row exists before the second normal sign-in');
    assert.equal(legacySnapshot(runtime.db), baselineLegacy);

    // Sign in again → Account & Login shows Local owner migration status history.
    await Promise.all([
      page.waitForURL((url) => url.pathname === '/v3' && url.search === '', { timeout: 45000 }),
      page.locator('#v3-account-migration [data-auth-action="signin"]').first().click(),
    ]);
    await waitUntil(async () => {
      try { return (await page.locator('#v3-account-button').innerText()).includes(OWNER_USER.name); } catch { return false; }
    }, { timeout: 30000, label: 'second normal sign-in' });
    const cookiesAfterSecondSignIn = await context.cookies();
    for (const cookie of cookiesAfterSecondSignIn) noteSecret(cookie.value);
    assert.ok(cookiesAfterSecondSignIn.some((cookie) => cookie.name === 'shall_web_session'), 'the second normal sign-in sets a session cookie');
    assert.equal(cookiesAfterSecondSignIn.some((cookie) => cookie.name === 'shall_migration_ticket'), false, 'the second normal sign-in clears the ticket cookie');
    const activeSessionsAfterSecondSignIn = count('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE revoked_at IS NULL');
    assert.equal(activeSessionsAfterSecondSignIn, 1);
    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('#v3-account-settings', { state: 'visible', timeout: 30000 });
    await waitUntil(async () => {
      try { return (await page.locator('#v3-account-settings .account-migration-facts').count()) > 0; } catch { return false; }
    }, { timeout: 20000, label: 'status after relink and second sign-in' });
    await flushWire();
    const finalStatusEntry = latestResponse('/status');
    assert.equal(finalStatusEntry.status, 200);
    assert.equal(finalStatusEntry.body.linked, true);
    assert.equal(finalStatusEntry.body.identities.length, 1);
    assert.equal(finalStatusEntry.body.claims.length, 2);
    const claimStatuses = finalStatusEntry.body.claims.map((claim) => claim.status);
    assert.deepEqual(claimStatuses, ['rolled_back', 'linked'], 'status history keeps the rolled-back claim and the new linked claim');
    assert.equal(finalStatusEntry.body.claims[0].id, firstClaimId);
    assert.equal(finalStatusEntry.body.claims[0].rollbackReason, ROLLBACK_REASON);
    assert.equal(finalStatusEntry.body.claims[1].id, secondClaimId);
    assert.equal(finalStatusEntry.body.pendingClaims, 0);
    assert.equal(finalStatusEntry.body.rollbackAvailable, true);
    assert.deepEqual(finalStatusEntry.body.audit.map((event) => event.event), ['proof_issued', 'claim_prepared', 'link_committed', 'link_rolled_back', 'proof_issued', 'claim_prepared', 'link_committed']);
    assertNoSecretKeys(finalStatusEntry.body, 'final migration status response');
    const finalSettingsText = squash(await page.locator('#v3-account-settings').innerText());
    assert.ok(finalSettingsText.includes(firstClaimId), 'history shows the rolled-back claim id');
    assert.ok(finalSettingsText.includes(secondClaimId), 'history shows the new linked claim id');
    assert.ok(finalSettingsText.includes('rolled_back'), 'history shows the rolled_back badge');
    assert.match(finalSettingsText, /Linked Google identities\s*1/);
    assert.equal(await page.locator('#v3-account-settings [data-auth-action="migration-rollback"]').count(), 1, 'only the newly linked claim offers rollback');
    const claimListItems = await page.locator('#v3-account-settings .account-migration-claims li').allInnerTexts();
    assert.ok(claimListItems.some((text) => text.includes('rolled_back') && text.includes(firstClaimId)), 'rolled_back history row rendered');
    assert.ok(claimListItems.some((text) => text.includes('linked') && text.includes(secondClaimId)), 'new linked history row rendered');

    evidence.checks.blockerRecoveryAndRelink = {
      recoveredPreview: {
        step: recoveredPreview.body.step, eligible: recoveredPreview.body.eligible,
        verifiedSubject: recoveredPreview.body.verifiedIdentity.subject, warningCodes: recoveredPreview.body.warnings.map((warning) => warning.code),
      },
      secondLink: {
        status: 200, claimId: secondClaimId, linked: true, idempotent: false, claimStatus: secondLinkEntry.body.claim.status,
        claimsRows: tableCounts().claims, identityRows: tableCounts().identities,
        activeSessionRowsBeforeSecondSignIn: activeSessionsAfterRelink,
        totalSessionRowsBeforeSecondSignIn: totalSessionsAfterRelink,
        activeSessionRowsAfterSecondSignIn: activeSessionsAfterSecondSignIn,
        totalSessionRowsAfterSecondSignIn: tableCounts().sessions,
        freshClaimId: true,
      },
      finalStatus: {
        status: 200, linked: true, identityCount: finalStatusEntry.body.identities.length,
        claims: finalStatusEntry.body.claims.map((claim) => ({ id: claim.id, status: claim.status, rollbackReason: claim.rollbackReason })),
        pendingClaims: finalStatusEntry.body.pendingClaims, rollbackAvailable: finalStatusEntry.body.rollbackAvailable,
        auditEvents: finalStatusEntry.body.audit.map((event) => event.event),
      },
      ui: {
        historyShowsRolledBackClaim: true, historyShowsNewLinkedClaim: true,
        rollbackButtonsForLinkedClaimOnly: 1, facts: 'linked 1 / pending 0',
      },
    };
    await scanForLeaks('finalSignedInStatus');
    await capture('v64-owner-migration-live-e2e-09-relinked-status-history.png');

    // =====================================================================
    // G. Wire / console accounting
    // =====================================================================
    await flushWire();

    // Evidence-safe wire summary (no raw proof token, ticket, session value).
    evidence.wire = {
      auth: wire.auth.map((entry) => ({
        method: entry.method, path: entry.path, status: entry.status, intent: entry.intent,
        requestBody: entry.requestBody, prepared: entry.prepared,
        location: entry.location ? entry.location.replace(base, '') : null,
      })),
      migration: wire.migration.map((entry) => {
        const out = { method: entry.method, path: entry.path, status: entry.status, cacheControl: entry.cacheControl };
        if (entry.path.endsWith('/link')) {
          out.request = {
            confirm: entry.requestBody?.confirm, idempotencyKey: entry.requestBody?.idempotencyKey,
            ownerProofTokenPresent: typeof entry.requestBody?.ownerProofToken === 'string',
            ownerProofTokenLength: typeof entry.requestBody?.ownerProofToken === 'string' ? entry.requestBody.ownerProofToken.length : 0,
          };
          out.response = {
            linked: entry.body?.linked, idempotent: entry.body?.idempotent, identityCreated: entry.body?.identityCreated,
            claimId: entry.body?.claimId, claimStatus: entry.body?.claim?.status, signedIn: entry.body?.signedIn,
          };
        } else if (entry.path.endsWith('/owner-proof')) {
          out.request = entry.requestBody || {};
          out.response = {
            proof: entry.body?.proof ? {
              proofId: entry.body.proof.proofId, issuedAt: entry.body.proof.issuedAt, expiresAt: entry.body.proof.expiresAt,
              ttlMs: entry.body.proof.ttlMs, tokenReturned: typeof entry.body.proof.token === 'string',
            } : null,
            verifiedIdentity: entry.body?.verifiedIdentity,
          };
        } else if (entry.path.endsWith('/preview')) {
          out.request = entry.requestBody || {};
          const p = entry.body || {};
          out.response = {
            dryRun: p.dryRun, writes: p.writes, step: p.step, status: p.status, eligible: p.eligible,
            alreadyLinked: p.alreadyLinked, collision: p.collision, blockers: p.blockers,
            warningCodes: Array.isArray(p.warnings) ? p.warnings.map((warning) => warning.code) : [],
            verifiedIdentity: p.verifiedIdentity ? { issuer: p.verifiedIdentity.issuer, subject: p.verifiedIdentity.subject } : null,
            inventoryTotal: p.inventory?.total, inventoryFingerprint: p.inventory?.fingerprint,
            idempotency: p.idempotency, accountExists: p.accountExists,
          };
        } else if (entry.path.endsWith('/status')) {
          const s = entry.body || {};
          out.response = {
            signedIn: s.signedIn, isInstanceOwner: s.isInstanceOwner, accountId: s.accountId, accountStatus: s.accountStatus,
            linked: s.linked, identities: (s.identities || []).map((identity) => ({ issuer: identity.issuer, subject: identity.subject })),
            pendingClaims: s.pendingClaims, rollbackAvailable: s.rollbackAvailable,
            claims: (s.claims || []).map((claim) => ({ id: claim.id, status: claim.status, rollbackReason: claim.rollbackReason })),
            inventoryTotal: s.inventory?.total, auditEvents: (s.audit || []).map((event) => event.event),
          };
        } else if (entry.path.endsWith('/rollback')) {
          out.request = entry.requestBody || {};
          out.response = {
            rolledBack: entry.body?.rolledBack, claimId: entry.body?.claimId, status: entry.body?.status,
            signedIn: entry.body?.signedIn, sessionsRevoked: entry.body?.sessionsRevoked,
            removedIdentity: entry.body?.removedIdentity ? { issuer: entry.body.removedIdentity.issuer, subject: entry.body.removedIdentity.subject } : null,
          };
        }
        return out;
      }),
    };
    evidence.checks.console = {
      consoleErrorCount: diag.consoleErrors.length,
      pageErrorCount: diag.pageErrors.length,
      httpErrors: diag.httpErrors,
      requestFailures: diag.requestFailures,
      consoleErrors: diag.consoleErrors,
    };
    assert.deepEqual(diag.pageErrors, [], `page errors: ${diag.pageErrors.join(' | ')}`);
    assert.deepEqual(diag.requestFailures, [], `failed requests: ${diag.requestFailures.join(' | ')}`);
    assert.deepEqual(diag.httpErrors, [], `unexpected HTTP errors: ${diag.httpErrors.join(' | ')}`);
    assert.deepEqual(diag.consoleErrors, [], `unexpected console errors: ${diag.consoleErrors.join(' | ')}`);

    // Final leak scan across every surface for every secret ever recorded.
    await scanForLeaks('final');
    const allWireText = JSON.stringify(evidence.wire);
    for (const secret of secrets) {
      assert.equal(allWireText.includes(secret), false, 'the evidence wire summary must not include any secret');
    }

    evidence.observations = [
      {
        severity: 'minor-ui-copy', stage: 'blockedPreview', observed: `status badge reads "${blockedBadgeText}" while the blocker is account/inactive (not identity/collision)`,
        impact: 'Only the badge label is imprecise: the blocker notice ("Blocked: the legacy owner account is not active. Nothing was changed.") is correct, no confirm/link control is offered, and Preview again recovers.',
        action: 'reported to the lead; not fixed in w112 (test/evidence/docs scope only; w111 active on v3-client)',
      },
      {
        severity: 'minor-ui-state', stage: 'rollbackModal', observed: 'After clicking "Roll back link" with an empty reason, the notice "Enter a reason to roll back this link." stays visible after a reason is typed until the successful rollback closes the modal (visible in the rollback-modal screenshot).',
        impact: 'Cosmetic only: the rollback still requires and uses the typed reason (POST body asserted).',
        action: 'reported to the lead; not fixed in w112',
      },
    ];
    evidence.screenshots = screenshots;
    evidence.ok = true;

    // Default-skip sanity: the live test only runs when explicitly opted in.
    assert.equal(RUN_LIVE, true);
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
