// V10 SW-566 / P0 product proof — durable context journey (independent, test-only).
//
// OPT-IN ONLY. Nothing here runs in the normal suite unless
// SHALL_V10_PRODUCT_PROOF_JOURNEY=1 is set. It is SYNTHETIC ONLY: invented
// owner/non-owner identities on a loopback test IdP, a temp SQLite file with all
// 67 migrations, a temp dataDir and a dynamic 127.0.0.1 HTTP listener. No real
// Google account, real owner data, Keychain/SecureStore or credential helper is
// touched, and the scheduler is not started.
//
// What the one journey proves, through the REAL runtime (createApp) and REAL
// HTTP fetch (cookies / redirects / JSON), with one optional real Chromium UI pass:
//   - signed-out 401 boundary; explicit owner OAuth login through the loopback
//     IdP; a second verified non-owner account in the same tenant; logout
//     revokes the session and the old cookie is 401 afterwards;
//   - owner creates a second workspace + two projects through the real API,
//     seeds ContextManager entries (project_knowledge + workspace_rule in two
//     workspaces), a personal-memory row in each project + an owner-global row,
//     and a prompt requirement through the real prompt API;
//   - GET /api/v1/v7/context/quality returns the honest persisted-state report:
//     assessed counts come from the persisted entries, outdated/missing-topic
//     observations are the real seeded facts; currentRequirements is observed
//     from the persisted prompt_requirements row (1 current requirement, its
//     contentHash only, its persisted project scope, no wording). No memory
//     shares its topic/scope, so requirement_without_memory is reported
//     honestly and no memory-override contradiction is claimed;
//   - scope isolation: owner retrieve by project A never returns project B /
//     workspace B entries; retrieve by workspace B never returns workspace A;
//     mismatched workspace/project scope is rejected;
//   - non-owner isolation: a real signed-in non-owner gets 403 on context
//     quality/entries and has no project/memory access; after an explicit
//     workspace read share they read ONLY workspace A's project + memory, not
//     workspace B nor the owner-global memory; revoking the share removes the
//     access again;
//   - revocation: POST .../entries/:id/revoke removes the entry from retrieval
//     and from assessed quality counts (revoked excluded), while the owner list
//     still shows it;
//   - restart: close the HTTP server + runtime DB, boot createApp again on the
//     SAME temp SQLite file/dataDir and SAME loopback port; the old owner
//     session cookie still works; context status/counts, entries, the prompt
//     requirement, memory rows and the Context Quality report are identical to
//     the first read (second read equality + read-only state digest);
//   - live UI (real headless Chromium, when resolvable): signed-in owner opens
//     Settings → V7 Controls → Context Quality, presses the one read control,
//     and the rendered report (assessed counts, outdated count, corrections,
//     routes, limitations, digest, assessedAt) matches the API payload, with
//     requirements KPI showing "1 observed" from persisted prompt_requirements;
//   - recovery/rollback: corrupt the persisted context state digest → restart
//     fails closed (status ok:false, quality 503 state_corrupt, no report) →
//     restore the prior good state row → restart → quality 200 identical to the
//     pre-corruption report;
//   - no secret/token leak: every text column of every SQLite table, every
//     file under the temp dataDir, the quality payloads and the evidence JSON
//     contain none of the raw session tokens, auth-binding values, OAuth code
//     or test client secret.
//
// Findings / limits are recorded separately from passed checks in the evidence
// JSON. (SW-566-F1 was fixed after the original journey by SW-569; this journey
// now asserts the real requirement observation.)
//
// Run:
//   SHALL_V10_PRODUCT_PROOF_JOURNEY=1 \
//   SHALL_V10_PRODUCT_PROOF_EVIDENCE=reports/evidence/v10-product-proof-durable-context-journey-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const JOURNEY_ENABLED = process.env.SHALL_V10_PRODUCT_PROOF_JOURNEY === '1';
const SKIP = JOURNEY_ENABLED
  ? false
  : 'opt-in product-proof journey: set SHALL_V10_PRODUCT_PROOF_JOURNEY=1 (keychain-free, synthetic only)';
const EVIDENCE_ENV = 'SHALL_V10_PRODUCT_PROOF_EVIDENCE';
const EVIDENCE_RAW = process.env[EVIDENCE_ENV] || '';

const CQ_PATH = '/api/v1/v7/context/quality';
const ENTRIES_PATH = '/api/v1/v7/context/entries';
const STATUS_PATH = '/api/v1/v7/context/status';
const CONTEXT_STATE_KEY = 'v7.context.state.v1';

const CLIENT_ID = '1234567890-sw566journey.apps.googleusercontent.com';
const CLIENT_SECRET = ['sw566', 'journey', 'test-only-secret'].join('-');
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-sw566-owner', email: 'sw566-owner@example.invalid', email_verified: true, name: 'SW566 Synthetic Owner',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-sw566-other', email: 'sw566-other@example.invalid', email_verified: true, name: 'SW566 Synthetic Other',
});

const SECOND_ORG_ID = 'o_sw566_second';
const SECOND_USER_ID = 'u_sw566_second';
const SECOND_WORKSPACE_ID = 'w_sw566_second';
const SECOND_PROJECT_ID = 'p_sw566_second';

const NOW_MS = Date.parse('2026-12-23T10:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

// Synthetic sentinels: invented, non-secret strings. They must be visible to
// the owner retrieval but must NEVER appear in the quality payload / evidence.
const SENTINEL_A_TITLE = 'SW566_ALPHA_CONTEXT_TITLE_b81d';
const SENTINEL_A_BODY = 'SW566_ALPHA_CONTEXT_BODY_7c4f0e1a';
const SENTINEL_B_BODY = 'SW566_BETA_CONTEXT_BODY_44a9d6';
const SENTINEL_WA_BODY = 'SW566_WORKSPACE_A_RULE_BODY_1f2e';
const SENTINEL_WB_BODY = 'SW566_WORKSPACE_B_RULE_BODY_3a4b';
const SENTINEL_MEM_A = 'SW566_ALPHA_MEMORY_BODY_8h2k';
const SENTINEL_MEM_B = 'SW566_BETA_MEMORY_BODY_7p4q';
const SENTINEL_MEM_GLOBAL = 'SW566_GLOBAL_MEMORY_BODY_5z1x';
const REQUIREMENT_WORDING = 'SW566 requirement wording - durable context must survive restart';

const ENTRY_IDS = Object.freeze([
  'sw566-outdated', 'sw566-outdated-2', 'sw566-missing-topic', 'sw566-workspace-rule-a', 'sw566-workspace-rule-b', 'sw566-project-b',
]);

// ---------------------------------------------------------------------------
// env + HTTP helpers
// ---------------------------------------------------------------------------

async function withCleanEnv(overrides, run) {
  const saved = new Map();
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('SHALL_') || key === 'NODE_ENV') {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(overrides)) if (value !== undefined) process.env[key] = value;
  try {
    return await run();
  } finally {
    for (const key of Object.keys(process.env)) {
      if ((key.startsWith('SHALL_') || key === 'NODE_ENV') && !saved.has(key)) delete process.env[key];
    }
    for (const [key, value] of saved) process.env[key] = value;
  }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => {
    probe.once('error', rejectListen);
    probe.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return {
      value: pair.slice(eq + 1).trim(),
      attributes: rest.map((part) => part.trim()).filter(Boolean),
      raw: line,
    };
  }
  return null;
}

function cookieValue(response, name) {
  return setCookieInfo(response, name)?.value ?? null;
}

async function api(base, method, pathName, { cookie, body, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  const init = { method, headers: h, redirect: 'manual' };
  if (body !== undefined) {
    h['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(new URL(pathName, base), init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, text, res };
}

async function startIdp({ redirectUri }) {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri,
      users: [OWNER_USER, OTHER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'sw566-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'sw566-test-verified-identity' },
  });
}

// Real HTTP OAuth start -> loopback IdP authorize -> callback -> session cookie.
async function signInThroughIdp(base, { testUser = 0 } = {}) {
  const start = await api(base, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start: ${start.text.slice(0, 300)}`);
  assert.equal(start.data.authorizationUrl.startsWith('http://127.0.0.1:'), true,
    'the authorization URL must use the loopback test IdP only');
  const binding = cookieValue(start.res, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set the binding cookie');
  const authorizeUrl = new URL(start.data.authorizationUrl);
  authorizeUrl.searchParams.set('test_user', String(testUser));
  const authorizeRes = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorizeRes.status, 302, 'loopback IdP must redirect');
  const callback = new URL(authorizeRes.headers.get('location'));
  assert.equal(callback.origin, new URL(base).origin);
  const code = callback.searchParams.get('code');
  const callbackRes = await fetch(base + callback.pathname + callback.search, {
    redirect: 'manual', headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback: ${(await callbackRes.clone().text()).slice(0, 300)}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set the session cookie');
  assert.equal(session.attributes.some((part) => /^HttpOnly$/i.test(part)), true);
  assert.equal(session.attributes.some((part) => /^SameSite=Strict$/i.test(part)), true);
  assert.equal(session.attributes.some((part) => /^Path=\/$/i.test(part)), true);
  return {
    cookie: `shall_web_session=${session.value}`,
    sessionToken: session.value,
    bindingValue: binding,
    code,
    sessionAttributes: session.attributes,
    callbackStatus: callbackRes.status,
    callbackLocation: callbackRes.headers.get('location'),
  };
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(SECOND_ORG_ID, owner.tenant_id, 'SW566 Synthetic Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(SECOND_USER_ID, owner.tenant_id, OTHER_USER.email, OTHER_USER.name, 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(SECOND_ORG_ID, SECOND_USER_ID, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(SECOND_WORKSPACE_ID, SECOND_ORG_ID, 'SW566 Second Workspace');
  runtime.db.prepare("INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)")
    .run(SECOND_PROJECT_ID, SECOND_WORKSPACE_ID, 'SW566 Second Project', 'greenfield', 'active');
  return SECOND_USER_ID;
}

// Scan every text column of every SQLite table for a literal marker.
function scanAllTablesFor(db, marker) {
  if (!marker) return [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const hits = [];
  for (const { name } of tables) {
    let columns = [];
    try { columns = db.prepare(`PRAGMA table_info("${name}")`).all(); } catch { continue; }
    for (const column of columns) {
      try {
        const n = db.prepare(`SELECT COUNT(*) AS n FROM "${name}" WHERE instr(CAST("${column.name}" AS TEXT), ?) > 0`).get(marker).n;
        if (n > 0) hits.push(`${name}.${column.name}`);
      } catch { /* non-text column / virtual table - ignore */ }
    }
  }
  return hits.sort();
}

function scanAllTablesForAny(db, markers) {
  const hits = {};
  for (const marker of markers) {
    if (!marker) continue;
    const found = scanAllTablesFor(db, marker);
    if (found.length) hits[marker] = found;
  }
  return hits;
}

function walkFiles(root) {
  const out = [];
  if (!root || !existsSync(root)) return out;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(root);
  return out;
}

function scanDataDirFor(root, markers) {
  const hits = [];
  for (const file of walkFiles(root)) {
    let stat;
    try { stat = statSync(file); } catch { continue; }
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue;
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    for (const marker of markers) {
      if (marker && text.includes(marker)) hits.push({ file: file.slice(root.length + 1), marker: marker.slice(0, 6) + '…' });
    }
  }
  return hits;
}

function isUnderTmpdir(target) {
  const rel = resolve(target).slice(resolve(tmpdir()).length);
  return rel.startsWith('/') || rel === '';
}

async function stopServer(server) {
  if (!server) return;
  const closed = new Promise((resolveClose) => {
    try { server.close(() => resolveClose()); } catch { resolveClose(); }
  });
  try { server.closeAllConnections?.(); } catch { /* best effort */ }
  await closed;
}

function writeEvidenceFile(evidence) {
  const raw = EVIDENCE_RAW;
  if (!raw) return { written: false, path: null };
  const destination = resolve(REPO_ROOT, raw);
  mkdirSync(resolve(destination, '..'), { recursive: true });
  writeFileSync(destination, JSON.stringify(evidence, null, 2) + '\n');
  return { written: true, path: raw };
}

const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try next */ }
  }
  return null;
}

function deniedAuthz(res, label) {
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${String(res.text).slice(0, 200)}`);
  const code = String(res.data?.code ?? '');
  assert.match(code, /^authz\//, `${label}: expected an authz code, got ${code || JSON.stringify(res.data).slice(0, 160)}`);
}

// ---------------------------------------------------------------------------
// The journey
// ---------------------------------------------------------------------------

test('V10 SW-566 product proof — durable context journey (real createApp + temp SQLite + loopback IdP + real HTTP + live Context Quality UI + restart + rollback)', {
  skip: SKIP,
  timeout: 300000,
}, async () => {
  const startedAt = new Date().toISOString();
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-product-proof-durable-context-journey-2026-12-23',
    kind: 'v10-product-proof-durable-context-journey',
    workstream: 'V10 SW-566 / P0 product-proof — durable context journey (independent)',
    task: 'SW-566/P0/product-proof',
    worker: 'w566-product-journey',
    branch: 'swarm/v10-product-proof-durable-context-journey',
    baseCommit: 'd1a4d5c3',
    worktree: '.worktrees/worker-566-product-journey',
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_PRODUCT_PROOF_JOURNEY=1',
    evidenceEnv: EVIDENCE_ENV,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    sourceEditsByValidation: 0,
    evidenceLabel: 'INDEPENDENT_FIXTURE_TESTED — SYNTHETIC ONLY',
    verdict: null,
    checks: {},
    journey: [],
    runtime: {},
    auth: {},
    seed: {},
    quality: {},
    isolation: {},
    revocation: {},
    restart: {},
    ui: { status: 'not-attempted' },
    rollback: {},
    logout: {},
    secretChecks: {},
    findings: [],
    limits: [],
    skipped: [],
    cleanup: {},
  };

  const sensitive = { tokens: [], bindings: [], codes: [] };
  const resources = { servers: [], idps: [], runtimes: [], dirs: [] };
  const cleanupTally = { servers: 0, idps: 0, databases: 0 };

  let runtime = null;
  let server = null;
  let idp = null;
  let browser = null;
  let browserContext = null;
  let tempRoot = null;

  const journalled = (id, title, observed) => {
    evidence.journey.push({ id, title, status: 'passed', observed });
    return observed;
  };
  const declareSkip = (name, reason) => {
    evidence.skipped.push({ name, reason });
  };

  let ok = false;
  let failure = null;
  let failureStage = 'setup';
  let caughtError = null;

  try {
    await withCleanEnv({
      SHALL_OWNER_EMAIL: OWNER_USER.email,
      SHALL_OWNER_NAME: OWNER_USER.name,
    }, async () => {
      try {
        // ------------------------------------------------------------------
        // Boot: temp SQLite (all migrations) + temp dataDir + loopback IdP
        // ------------------------------------------------------------------
        failureStage = 'boot';
        tempRoot = mkdtempSync(join(tmpdir(), 'shall-sw566-product-proof-'));
        resources.dirs.push(tempRoot);
        const dataDir = join(tempRoot, 'data');
        mkdirSync(dataDir, { recursive: true });
        const dbPath = join(tempRoot, 'journey.sqlite');
        let port = await reserveLoopbackPort();
        let base = `http://127.0.0.1:${port}`;
        const redirectUri = `${base}/api/v1/auth/google/callback`;

        process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
        process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
        process.env.SHALL_GOOGLE_REDIRECT_URI = redirectUri;
        process.env.SHALL_AUTH_TEST_IDP = '1';
        process.env.SHALL_AUTH_TEST_DATA = '1';
        delete process.env.SHALL_AUTH_COOKIE_SECURE;

        idp = await startIdp({ redirectUri });
        resources.idps.push(idp);

        const appOptions = () => ({
          dbPath, dataDir, autoStartScheduler: false, authTestIdp: idp,
          v7Now: () => NOW_MS, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        });
        const boot = async ({ freshPort = false } = {}) => {
          if (freshPort) {
            port = await reserveLoopbackPort();
            base = `http://127.0.0.1:${port}`;
            process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
          }
          const next = createApp(appOptions());
          resources.runtimes.push(next);
          const { serve } = await import('@hono/node-server');
          const nextServer = serve({ fetch: next.app.fetch, port, hostname: '127.0.0.1' });
          await once(nextServer, 'listening');
          resources.servers.push(nextServer);
          return { next, nextServer };
        };
        const teardown = async ({ db }) => {
          await stopServer(server);
          resources.servers = resources.servers.filter((s) => s !== server);
          server = null;
          cleanupTally.servers += 1;
          try { db.close(); } catch { /* best effort */ }
          runtime = null;
          cleanupTally.databases += 1;
        };

        ({ next: runtime, nextServer: server } = await boot());

        const migrationCount = runtime.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
        const tables = runtime.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n;
        assert.ok(migrationCount >= 67, `expected >=67 applied migrations, got ${migrationCount}`);
        assert.equal(runtime.bootstrap.created, true, 'a fresh temp DB must bootstrap the owner/org/workspace');
        assert.ok(runtime.bootstrap.workspaceId && runtime.bootstrap.orgId);

        evidence.runtime = {
          port,
          db: 'temp SQLite file through all migrations',
          migrationCount,
          tableCount: tables,
          dbIsTemp: isUnderTmpdir(dbPath),
          dataDirIsTemp: isUnderTmpdir(dataDir),
          schedulerStarted: false,
          auth: 'gated loopback test IdP on 127.0.0.1 only; real Google never contacted',
          authority: 'real createApp + @hono/node-server loopback listener; fetch()/cookies/redirects/JSON',
        };
        assert.equal(evidence.runtime.dbIsTemp && evidence.runtime.dataDirIsTemp, true, 'all runtime paths must be under tmpdir');
        evidence.checks.tempPathsOnly = true;
        evidence.checks.migrationGate = { applied: migrationCount, expectedAtLeast: 67, ok: migrationCount >= 67 };
        journalled('boot', 'Real createApp boot on temp SQLite (67+ migrations), temp dataDir, dynamic loopback port, loopback IdP', {
          migrations: migrationCount,
          tables,
          bootstrapCreated: runtime.bootstrap.created,
          schedulerStarted: false,
        });

        const workspaceA = runtime.bootstrap.workspaceId;
        const orgA = runtime.bootstrap.orgId;

        // ------------------------------------------------------------------
        // 1. Signed-out boundary; then real owner login
        // ------------------------------------------------------------------
        failureStage = 'signed-out-boundary';
        const anonQuality = await api(base, 'GET', CQ_PATH);
        assert.equal(anonQuality.status, 401);
        assert.equal(anonQuality.data?.code, 'auth/not-signed-in');
        assert.equal('report' in (anonQuality.data ?? {}), false);
        const anonEntries = await api(base, 'GET', ENTRIES_PATH);
        assert.equal(anonEntries.status, 401);
        const anonProjects = await api(base, 'GET', '/api/v1/projects');
        assert.equal(anonProjects.status, 401);
        evidence.checks.signedOut = { quality: 401, entries: 401, projects: 401 };
        journalled('signed-out-boundary', 'Signed-out caller gets 401 on context quality, context entries and projects (no report)', {
          qualityStatus: anonQuality.status, entriesStatus: anonEntries.status, projectsStatus: anonProjects.status,
        });

        failureStage = 'owner-login';
        await linkIdentity(runtime, { subject: OWNER_USER.sub, key: 'sw566-link-owner' });
        const ownerSession = await signInThroughIdp(base, { testUser: 0 });
        sensitive.tokens.push(ownerSession.sessionToken);
        sensitive.bindings.push(ownerSession.bindingValue);
        if (ownerSession.code) sensitive.codes.push(ownerSession.code);
        const ownerCookie = ownerSession.cookie;

        const ownerMe = await api(base, 'GET', '/api/v1/auth/me', { cookie: ownerCookie });
        assert.equal(ownerMe.status, 200, `owner /auth/me: ${ownerMe.text.slice(0, 200)}`);
        assert.equal(ownerMe.data.signedIn, true);
        assert.equal(ownerMe.data.isInstanceOwner, true);
        assert.equal(ownerMe.data.principal.userId, runtime.bootstrap.owner.id);
        assert.equal(ownerMe.data.identity.subject, OWNER_USER.sub);

        // Second verified non-owner account (own org/workspace/project, same tenant).
        const secondUserId = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: secondUserId, key: 'sw566-link-other' });
        const otherSession = await signInThroughIdp(base, { testUser: 1 });
        sensitive.tokens.push(otherSession.sessionToken);
        sensitive.bindings.push(otherSession.bindingValue);
        if (otherSession.code) sensitive.codes.push(otherSession.code);
        const otherCookie = otherSession.cookie;
        const otherMe = await api(base, 'GET', '/api/v1/auth/me', { cookie: otherCookie });
        assert.equal(otherMe.status, 200, `other /auth/me: ${otherMe.text.slice(0, 200)}`);
        assert.equal(otherMe.data.signedIn, true);
        assert.equal(otherMe.data.isInstanceOwner, false);
        assert.notEqual(otherMe.data.principal.accountId, ownerMe.data.principal.accountId);
        assert.equal(otherMe.data.principal.userId, SECOND_USER_ID);

        evidence.auth = {
          ownerSession: { isInstanceOwner: true, userId: ownerMe.data.principal.userId, accountId: ownerMe.data.principal.accountId, sessionAttributes: ownerSession.sessionAttributes },
          otherSession: { isInstanceOwner: false, userId: otherMe.data.principal.userId, accountId: otherMe.data.principal.accountId },
          sameTenant: ownerMe.data.principal.tenantId === otherMe.data.principal.tenantId,
          tokenHashOnlyClaim: 'raw tokens scanned for 0 hits in the DB below',
        };
        journalled('owner-login', 'Owner OAuth via loopback IdP start→authorize→callback→HttpOnly/SameSite=Strict session cookie; /auth/me isInstanceOwner=true', {
          isInstanceOwner: ownerMe.data.isInstanceOwner,
          userId: ownerMe.data.principal.userId,
          cookieAttributes: ownerSession.sessionAttributes.filter((a) => /httponly|samesite|path/i.test(a)),
        });
        journalled('non-owner-login', 'Second verified non-owner account (own org) signs in through the same loopback IdP; isInstanceOwner=false', {
          isInstanceOwner: otherMe.data.isInstanceOwner,
          accountDiffers: otherMe.data.principal.accountId !== ownerMe.data.principal.accountId,
          sameTenant: ownerMe.data.principal.tenantId === otherMe.data.principal.tenantId,
        });

        // ------------------------------------------------------------------
        // 2. Owner creates workspace B + two projects, context entries,
        //    memories, prompt + requirement through the real API
        // ------------------------------------------------------------------
        failureStage = 'seed-project';
        const wsB = await api(base, 'POST', '/api/v1/workspaces', {
          cookie: ownerCookie, body: { organizationId: orgA, name: 'SW566 Second Workspace' },
        });
        assert.equal(wsB.status, 201, `workspace B create: ${wsB.text.slice(0, 300)}`);
        const workspaceB = wsB.data.workspace.id;

        const projA = await api(base, 'POST', '/api/v1/projects', {
          cookie: ownerCookie, body: { workspaceId: workspaceA, name: 'SW566 Project Alpha' },
        });
        assert.equal(projA.status, 201, `project A create: ${projA.text.slice(0, 300)}`);
        const projectA = projA.data.project.id;
        const projB = await api(base, 'POST', '/api/v1/projects', {
          cookie: ownerCookie, body: { workspaceId: workspaceB, name: 'SW566 Project Beta' },
        });
        assert.equal(projB.status, 201, `project B create: ${projB.text.slice(0, 300)}`);
        const projectB = projB.data.project.id;
        assert.notEqual(workspaceB, workspaceA);
        assert.notEqual(projectA, projectB);

        failureStage = 'seed-context';
        const createEntry = async (id, fields) => {
          const result = await api(base, 'POST', ENTRIES_PATH, {
            cookie: ownerCookie,
            body: {
              id, layer: 'project_knowledge', category: 'decision', scope: { projectId: projectA },
              approved: true, pinned: false, ...fields,
            },
          });
          assert.equal(result.status, 201, `context entry ${id} create: ${result.status} ${result.text.slice(0, 300)}`);
          return result.data.entry;
        };
        const entryOutdated = await createEntry('sw566-outdated', {
          topic: 'sw566-release-gate', title: SENTINEL_A_TITLE, content: SENTINEL_A_BODY,
          reviewAt: iso(NOW_MS - 2 * DAY_MS), reviewIntervalDays: 30,
        });
        await createEntry('sw566-outdated-2', {
          topic: 'sw566-release-gate-2', title: 'SW566 second outdated title', content: 'SW566 second outdated body',
          reviewAt: iso(NOW_MS - 3 * DAY_MS), reviewIntervalDays: 30,
        });
        const entryMissingTopic = await createEntry('sw566-missing-topic', {
          title: 'SW566 missing topic title', content: 'SW566 missing topic body',
        });
        const entryWsRuleA = await createEntry('sw566-workspace-rule-a', {
          layer: 'workspace_rule', category: 'convention', scope: { workspaceId: workspaceA },
          topic: 'sw566-workspace-a-rule', title: 'SW566 workspace A rule', content: SENTINEL_WA_BODY,
        });
        const entryWsRuleB = await createEntry('sw566-workspace-rule-b', {
          layer: 'workspace_rule', category: 'convention', scope: { workspaceId: workspaceB },
          topic: 'sw566-workspace-b-rule', title: 'SW566 workspace B rule', content: SENTINEL_WB_BODY,
        });
        const entryProjectB = await createEntry('sw566-project-b', {
          scope: { projectId: projectB }, topic: 'sw566-beta-topic',
          title: 'SW566 project B context title', content: SENTINEL_B_BODY,
        });
        assert.equal(entryOutdated.status, 'approved');
        assert.equal(entryMissingTopic.status, 'approved');

        // Context policies: local-only destination approved for both projects so
        // retrieval is allowed (policy gate is fail-closed otherwise).
        for (const projectId of [projectA, projectB]) {
          const pol = await api(base, 'POST', '/api/v1/v7/context/policies', {
            cookie: ownerCookie, body: { projectId, approvedProviderDestinations: ['local'] },
          });
          assert.equal(pol.status, 200, `policy ${projectId}: ${pol.status} ${pol.text.slice(0, 200)}`);
        }

        failureStage = 'seed-memory';
        const memoryCreate = async (title, content, extra = {}) => {
          const res = await api(base, 'POST', '/api/v1/memory', {
            cookie: ownerCookie, body: { scope: 'project', title, content, ...extra },
          });
          assert.equal(res.status, 201, `memory create ${title}: ${res.status} ${res.text.slice(0, 300)}`);
          return res.data;
        };
        const memoryA = await memoryCreate('SW566 Alpha memory', SENTINEL_MEM_A, { projectId: projectA });
        const memoryB = await memoryCreate('SW566 Beta memory', SENTINEL_MEM_B, { projectId: projectB });
        const memoryGlobal = await memoryCreate('SW566 owner global memory', SENTINEL_MEM_GLOBAL, { scope: 'global_engineering' });
        assert.equal(memoryA.projectId, projectA);
        assert.equal(memoryB.projectId, projectB);
        assert.equal(memoryGlobal.projectId, null);

        failureStage = 'seed-requirement';
        const promptRes = await api(base, 'POST', '/api/v1/prompts', {
          cookie: ownerCookie, body: { projectId: projectA, promptText: 'SW566 durable context requirement prompt', mode: 'plan' },
        });
        assert.ok(promptRes.status >= 200 && promptRes.status < 300, `prompt create: ${promptRes.status} ${promptRes.text.slice(0, 300)}`);
        const promptId = promptRes.data.id;
        assert.equal(typeof promptId, 'string');
        const requirementRes = await api(base, 'POST', `/api/v1/prompts/${promptId}/requirements`, {
          cookie: ownerCookie,
          body: { projectId: projectA, requirements: [{ key: 'R1', wording: REQUIREMENT_WORDING }] },
        });
        assert.equal(requirementRes.status, 201, `requirement add: ${requirementRes.status} ${requirementRes.text.slice(0, 300)}`);
        assert.equal(requirementRes.data.requirements.length, 1);
        assert.equal(requirementRes.data.requirements[0].requirementKey, 'R1');
        const requirementId = requirementRes.data.requirements[0].id;
        assert.equal(typeof requirementId, 'string');
        const requirementRows = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_requirements WHERE prompt_id = ?').get(promptId).n;
        assert.equal(requirementRows, 1, 'the real prompt requirement row is persisted');
        const traceabilityBefore = await api(base, 'GET', `/api/v1/prompts/${promptId}/traceability?projectId=${projectA}`, { cookie: ownerCookie });
        assert.equal(traceabilityBefore.status, 200, traceabilityBefore.text.slice(0, 200));
        assert.equal(traceabilityBefore.data.rows.length, 1);
        assert.equal(traceabilityBefore.data.rows[0].wording, REQUIREMENT_WORDING);

        evidence.seed = {
          workspaceA, workspaceB, projectA, projectB,
          entryIds: ENTRY_IDS,
          memoryIds: { a: memoryA.id, b: memoryB.id, global: memoryGlobal.id },
          memoryStatuses: { a: memoryA.status, b: memoryB.status, global: memoryGlobal.status },
          promptId, requirementId, requirementRows, requirementKey: 'R1',
        };
        journalled('seed-owner-data', 'Owner creates workspace B, projects A/B, 5 context entries across workspace/project scopes, 3 memory rows and a prompt requirement through real HTTP APIs', {
          workspaceB, projectA, projectB,
          entries: ENTRY_IDS.length,
          memoryRows: 3,
          promptRequirementRows: requirementRows,
          requirementKey: 'R1',
        });

        // ------------------------------------------------------------------
        // 3. Context Quality API — honest persisted-state observations
        // ------------------------------------------------------------------
        failureStage = 'quality-read-1';
        const stateRowValue = () => runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(CONTEXT_STATE_KEY)?.value_json ?? null;
        const stateValueBeforeReads = stateRowValue();
        const q1 = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(q1.status, 200, `quality read 1: ${q1.status} ${q1.text.slice(0, 300)}`);
        assert.equal(q1.res.headers.get('cache-control'), 'no-store');
        assert.equal(q1.data.schema, 'shall.contextQualityRoute.response.v1');
        assert.equal(q1.data.readOnly, true);
        assert.equal(q1.data.autoApply, false);
        assert.equal(q1.data.route.method, 'GET');
        assert.equal(q1.data.route.path, CQ_PATH);
        assert.equal(q1.data.report.schema, 'shall.contextQuality.report.v1');
        assert.equal(q1.data.report.assessedAt, iso(NOW_MS));
        assert.equal(q1.data.provenance.state.digestVerified, true);
        assert.equal(q1.data.report.summary.entries, ENTRY_IDS.length);
        assert.equal(q1.data.report.summary.assessedEntries, ENTRY_IDS.length);
        assert.equal(q1.data.report.summary.excludedEntries.revoked, 0);
        assert.ok(q1.data.report.summary.issueCounts.outdated >= 1);
        assert.ok(q1.data.report.outdated.some((entry) => entry.id === 'sw566-outdated'));
        assert.ok(q1.data.report.corrections.some((c) => c.entryId === 'sw566-missing-topic' && c.reason === 'missing_topic'),
          'missing-topic entry produces a real correction descriptor');
        assert.equal(q1.data.report.currentRequirements.length, 1, 'the wired reader observes the persisted prompt requirement');
        const observedRequirement = q1.data.report.currentRequirements[0];
        assert.equal(observedRequirement.id, requirementId);
        assert.equal(observedRequirement.topic, 'R1');
        assert.deepEqual(observedRequirement.scope, { projectId: projectA }, 'requirement keeps its persisted project scope');
        assert.equal(observedRequirement.source.ref, `prompt_requirement:${requirementId}`);
        assert.equal('text' in observedRequirement, false, 'requirement wording is hashed, never returned');
        assert.deepEqual(q1.data.report.ignoredRequirements, []);
        assert.equal(q1.data.provenance.requirements.total, 1, 'provenance confirms one mapped requirement observation');
        assert.equal(q1.data.provenance.requirements.observed, true);
        assert.equal(q1.data.provenance.requirements.source, 'prompt_requirements');
        const requirementGap = q1.data.report.coverageGaps.find((gap) =>
          gap.kind === 'requirement_without_memory' && gap.requirementId === requirementId);
        assert.ok(requirementGap, 'no seeded memory shares R1/project A: the core reports the honest coverage gap');
        assert.equal(requirementGap.topic, 'R1');
        assert.equal(q1.data.report.contradictions.some((item) => item.kind === 'current_requirement_overrides_memory'), false,
          'no same-scope/same-topic memory was seeded, so no memory override is claimed');
        assert.equal(q1.data.correctionRoutes.length, q1.data.report.corrections.length);
        assert.equal(q1.data.limitations.length, 7);
        assert.equal(q1.data.report.corrections.every((c) => c.requiresOwnerAction === true && c.autoApply === false && c.applied === false), true);
        assert.equal(q1.data.correctionRoutes.every((h) => h.requiresOwnerAction === true && h.autoApply === false), true);

        const q1Text = JSON.stringify(q1.data);
        for (const sentinel of [SENTINEL_A_TITLE, SENTINEL_A_BODY, SENTINEL_B_BODY, SENTINEL_WA_BODY, SENTINEL_WB_BODY]) {
          assert.equal(q1Text.includes(sentinel), false, `quality payload must never echo raw context text (${sentinel.slice(0, 24)})`);
        }
        assert.equal(q1Text.includes(REQUIREMENT_WORDING), false, 'quality payload never echoes requirement wording');

        // Query inputs are ignored (no workspace/requirement/clock injection).
        const qSpoof = await api(base, 'GET',
          `${CQ_PATH}?currentRequirements=SW566ATTACK&workspaceId=sw566-attack-workspace&projectId=sw566-attack-project&now=2030-01-01T00:00:00.000Z`,
          { cookie: ownerCookie });
        assert.equal(qSpoof.status, 200);
        assert.deepEqual(qSpoof.data.report, q1.data.report, 'query inputs never change the report');
        assert.equal(qSpoof.text.includes('SW566ATTACK'), false, 'attacker query values never echo');
        assert.equal(qSpoof.text.includes('sw566-attack-workspace'), false, 'workspace id query value is not echoed');
        assert.equal(qSpoof.text.includes('sw566-attack-project'), false, 'project id query value is not echoed');

        // Owner-only + GET-only boundaries on the quality route.
        const qOther = await api(base, 'GET', CQ_PATH, { cookie: otherCookie });
        assert.equal(qOther.status, 403);
        assert.equal(qOther.data.code, 'authz/route-not-wired');
        assert.equal('report' in qOther.data, false);
        const qPost = await api(base, 'POST', CQ_PATH, { cookie: ownerCookie, body: {} });
        assert.equal(qPost.status, 405);
        assert.match(String(qPost.res.headers.get('allow') ?? ''), /GET/);
        assert.equal('report' in (qPost.data ?? {}), false);

        // Context retrieve must reject a request-minted current requirement.
        const injectReq = await api(base, 'POST', '/api/v1/v7/context/retrieve', {
          cookie: ownerCookie,
          body: { scope: { projectId: projectA }, currentRequirements: [{ id: 'R1', topic: 'sw566-release-gate', wording: 'INJECTED' }] },
        });
        assert.equal(injectReq.status, 400);
        assert.equal(injectReq.data.code, 'v7/context/current-requirements-not-accepted');

        evidence.quality = {
          path: CQ_PATH,
          method: 'GET',
          status: 200,
          cacheControl: q1.res.headers.get('cache-control'),
          schema: q1.data.schema,
          readOnly: q1.data.readOnly,
          autoApply: q1.data.autoApply,
          assessedAt: q1.data.report.assessedAt,
          summary: q1.data.report.summary,
          outdatedIds: q1.data.report.outdated.map((e) => e.id),
          correctionCount: q1.data.report.corrections.length,
          missingTopicCorrection: q1.data.report.corrections.some((c) => c.entryId === 'sw566-missing-topic' && c.reason === 'missing_topic'),
          routeCount: q1.data.correctionRoutes.length,
          limitationCount: q1.data.limitations.length,
          digestVerified: q1.data.provenance.state.digestVerified,
          currentRequirements: q1.data.report.currentRequirements.length,
          requirementProvenanceTotal: q1.data.provenance.requirements.total,
          requirementObserved: q1.data.provenance.requirements.observed,
          requirementSource: q1.data.provenance.requirements.source,
          requirementIds: q1.data.report.currentRequirements.map((item) => item.id),
          requirementScopes: q1.data.report.currentRequirements.map((item) => item.scope),
          requirementCoverageGap: Boolean(requirementGap),
          requirementOverrideContradiction: false,
          rawContextSentinelLeaked: false,
          querySpoofIgnored: true,
          ownerOnly: { owner: 200, other: 403, signedOut: 401, post: 405 },
          requestRequirementInjection: { status: injectReq.status, code: injectReq.data.code },
        };
        evidence.checks.qualityHonestRequirements = {
          promptRequirementRowsInDb: requirementRows,
          qualityCurrentRequirements: q1.data.report.currentRequirements.length,
          qualityProvenanceRequirementsTotal: q1.data.provenance.requirements.total,
          observed: q1.data.provenance.requirements.observed,
          source: q1.data.provenance.requirements.source,
          requirementCoverageGap: Boolean(requirementGap),
          overrideContradiction: false,
          honest: q1.data.report.currentRequirements.length === 1
            && q1.data.provenance.requirements.total === 1
            && q1.data.report.currentRequirements[0].id === requirementId
            && q1.data.report.coverageGaps.some((gap) =>
              gap.kind === 'requirement_without_memory' && gap.requirementId === requirementId),
        };
        journalled('context-quality-api', 'Owner GET /api/v1/v7/context/quality: 200 no-store, assessed 5/5, outdated + missing_topic real facts; the persisted prompt requirement is observed (1 current, project-scoped, contentHash only) with an honest requirement_without_memory gap and no claimed override', {
          summary: q1.data.report.summary,
          outdatedIds: q1.data.report.outdated.map((e) => e.id),
          requirements: {
            reported: q1.data.report.currentRequirements.length,
            provenance: q1.data.provenance.requirements.total,
            persistedPromptRequirements: requirementRows,
            observed: q1.data.provenance.requirements.observed,
            source: q1.data.provenance.requirements.source,
            coverageGap: true,
            overrideContradiction: false,
          },
          digestVerified: q1.data.provenance.state.digestVerified,
        });

        // ------------------------------------------------------------------
        // 4. Scope isolation on the owner retrieval path
        // ------------------------------------------------------------------
        failureStage = 'scope-isolation';
        const retrieve = async (scope) => {
          const res = await api(base, 'POST', '/api/v1/v7/context/retrieve', { cookie: ownerCookie, body: { scope } });
          assert.equal(res.status, 200, `retrieve ${JSON.stringify(scope)}: ${res.status} ${res.text.slice(0, 300)}`);
          assert.equal(res.data.allowed, true, `retrieve ${JSON.stringify(scope)} must be allowed`);
          return res.data;
        };
        const retA = await retrieve({ projectId: projectA });
        const retB = await retrieve({ projectId: projectB });
        const retWsB = await retrieve({ workspaceId: workspaceB });
        const retWsA = await retrieve({ workspaceId: workspaceA });
        const idsA = retA.items.map((i) => i.id).sort();
        assert.deepEqual(idsA, ['sw566-missing-topic', 'sw566-outdated', 'sw566-outdated-2']);
        assert.deepEqual(retB.items.map((i) => i.id), ['sw566-project-b']);
        assert.deepEqual(retWsB.items.map((i) => i.id), ['sw566-workspace-rule-b']);
        assert.deepEqual(retWsA.items.map((i) => i.id), ['sw566-workspace-rule-a']);
        assert.equal(JSON.stringify(retA).includes(SENTINEL_B_BODY), false, 'project A retrieval never returns project B content');
        assert.equal(JSON.stringify(retA).includes(SENTINEL_WB_BODY), false, 'project A retrieval never returns workspace B rule');
        assert.equal(JSON.stringify(retB).includes(SENTINEL_A_BODY), false, 'project B retrieval never returns project A content');
        assert.equal(JSON.stringify(retWsB).includes(SENTINEL_WA_BODY), false, 'workspace B retrieval never returns workspace A rule');
        assert.equal(JSON.stringify(retWsB).includes(SENTINEL_A_BODY), false, 'workspace B retrieval never returns project A knowledge');
        // Content is returned to the owner for its own in-scope entry (real memory path).
        assert.equal(retA.items.find((i) => i.id === 'sw566-outdated').content, SENTINEL_A_BODY);

        const mismatch = await api(base, 'POST', '/api/v1/v7/context/retrieve', {
          cookie: ownerCookie, body: { scope: { workspaceId: workspaceA, projectId: projectB } },
        });
        assert.equal(mismatch.status, 400);
        assert.equal(mismatch.data.code, 'context/invalid-scope');

        evidence.isolation = {
          ownerRetrieve: {
            projectA: idsA,
            projectB: retB.items.map((i) => i.id),
            workspaceA: retWsA.items.map((i) => i.id),
            workspaceB: retWsB.items.map((i) => i.id),
            mismatchedScope: { status: mismatch.status, code: mismatch.data.code },
            noCrossScopeSentinels: true,
          },
        };
        journalled('scope-isolation-owner', 'Context retrieve is scope-exact: project A returns only A entries; project B and workspace B never return A content; mismatched workspace/project scope is 400 context/invalid-scope', {
          projectA: idsA,
          projectB: retB.items.map((i) => i.id),
          workspaceA: retWsA.items.map((i) => i.id),
          workspaceB: retWsB.items.map((i) => i.id),
        });

        // ------------------------------------------------------------------
        // 5. Non-owner isolation before share, after workspace share, after revoke
        // ------------------------------------------------------------------
        failureStage = 'nonowner-isolation';
        const deniedBefore = {
          projectsForWorkspace: await api(base, 'GET', `/api/v1/projects?workspaceId=${workspaceA}`, { cookie: otherCookie }),
          projectAContext: await api(base, 'GET', `/api/v1/projects/${projectA}/context`, { cookie: otherCookie }),
          memoryA: await api(base, 'GET', `/api/v1/memory?projectId=${projectA}`, { cookie: otherCookie }),
          contextEntries: await api(base, 'GET', ENTRIES_PATH, { cookie: otherCookie }),
          contextQuality: await api(base, 'GET', CQ_PATH, { cookie: otherCookie }),
        };
        deniedAuthz(deniedBefore.projectsForWorkspace, 'non-owner projects?workspaceId=A before share');
        deniedAuthz(deniedBefore.projectAContext, 'non-owner project A context before share');
        deniedAuthz(deniedBefore.memoryA, 'non-owner memory A before share');
        assert.equal(deniedBefore.contextEntries.status, 403);
        assert.equal(deniedBefore.contextEntries.data.code, 'authz/route-not-wired');
        assert.equal(deniedBefore.contextQuality.status, 403);
        assert.equal(deniedBefore.contextQuality.data.code, 'authz/route-not-wired');

        const shareRes = await api(base, 'POST', '/api/v1/shares', {
          cookie: ownerCookie,
          body: { accountId: otherMe.data.principal.accountId, resourceType: 'workspace', resourceId: workspaceA, actions: ['read'] },
        });
        assert.equal(shareRes.status, 201, `workspace share create: ${shareRes.status} ${shareRes.text.slice(0, 300)}`);
        const shareId = shareRes.data.share.id;

        const sharedProjectsRes = await api(base, 'GET', `/api/v1/projects?workspaceId=${workspaceA}`, { cookie: otherCookie });
        assert.equal(sharedProjectsRes.status, 200, `shared projects list: ${sharedProjectsRes.status} ${sharedProjectsRes.text.slice(0, 200)}`);
        const sharedProjectIds = (sharedProjectsRes.data.projects || []).map((p) => p.id);
        assert.equal(sharedProjectIds.includes(projectA), true, 'shared workspace read exposes project A');
        const sharedProjectContext = await api(base, 'GET', `/api/v1/projects/${projectA}/context`, { cookie: otherCookie });
        assert.equal(sharedProjectContext.status, 200);
        assert.equal(sharedProjectContext.text.includes(SENTINEL_B_BODY), false);

        // The share is workspace-A-scoped: workspace B and its project stay denied.
        const deniedAfter = {
          projectsForWorkspaceB: await api(base, 'GET', `/api/v1/projects?workspaceId=${workspaceB}`, { cookie: otherCookie }),
          projectBContext: await api(base, 'GET', `/api/v1/projects/${projectB}/context`, { cookie: otherCookie }),
          memoryB: await api(base, 'GET', `/api/v1/memory?projectId=${projectB}`, { cookie: otherCookie }),
          contextEntries: await api(base, 'GET', ENTRIES_PATH, { cookie: otherCookie }),
          contextQuality: await api(base, 'GET', CQ_PATH, { cookie: otherCookie }),
          contextStatus: await api(base, 'GET', STATUS_PATH, { cookie: otherCookie }),
        };
        deniedAuthz(deniedAfter.projectsForWorkspaceB, 'non-owner projects?workspaceId=B after workspace A read share');
        deniedAuthz(deniedAfter.projectBContext, 'non-owner project B context after workspace A read share');
        deniedAuthz(deniedAfter.memoryB, 'non-owner memory B after workspace A read share');
        assert.equal(deniedAfter.contextEntries.status, 403);
        assert.equal(deniedAfter.contextQuality.status, 403);
        assert.equal(deniedAfter.contextStatus.status, 403);

        const sharedMemoryA = await api(base, 'GET', `/api/v1/memory?projectId=${projectA}`, { cookie: otherCookie });
        assert.equal(sharedMemoryA.status, 200, `shared memory A: ${sharedMemoryA.status} ${sharedMemoryA.text.slice(0, 200)}`);
        assert.equal(sharedMemoryA.text.includes(SENTINEL_MEM_A), true, 'non-owner can read shared project A memory');
        assert.equal(sharedMemoryA.text.includes(SENTINEL_MEM_B), false);
        assert.equal(sharedMemoryA.text.includes(SENTINEL_MEM_GLOBAL), false);
        const sharedMemoryList = await api(base, 'GET', '/api/v1/memory', { cookie: otherCookie });
        assert.equal(sharedMemoryList.status, 200);
        assert.equal(sharedMemoryList.text.includes(SENTINEL_MEM_A), true);
        assert.equal(sharedMemoryList.text.includes(SENTINEL_MEM_B), false, 'unscoped non-owner memory list never includes workspace B memory');
        assert.equal(sharedMemoryList.text.includes(SENTINEL_MEM_GLOBAL), false, 'unscoped non-owner memory list never includes owner-global memory');
        const sharedMemoryExport = await api(base, 'GET', '/api/v1/memory/export', { cookie: otherCookie });
        assert.equal(sharedMemoryExport.status, 200, `non-owner memory export: ${sharedMemoryExport.status} ${sharedMemoryExport.text.slice(0, 200)}`);
        assert.equal(sharedMemoryExport.text.includes(SENTINEL_MEM_A), true);
        assert.equal(sharedMemoryExport.text.includes(SENTINEL_MEM_B), false, 'non-owner memory export never includes workspace B memory');
        assert.equal(sharedMemoryExport.text.includes(SENTINEL_MEM_GLOBAL), false, 'non-owner memory export never includes owner-global memory');
        // ContextManager surface stays instance-owner-only even after the share.
        const sharedContextQuality = await api(base, 'GET', CQ_PATH, { cookie: otherCookie });
        assert.equal(sharedContextQuality.status, 403);
        assert.equal('report' in (sharedContextQuality.data ?? {}), false);

        // Revoke the workspace share -> access disappears again.
        const shareRevoke = await api(base, 'POST', `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, {
          cookie: ownerCookie, body: { reason: 'sw566 journey done' },
        });
        assert.equal(shareRevoke.status, 200, `share revoke: ${shareRevoke.status} ${shareRevoke.text.slice(0, 200)}`);
        const afterShareRevoke = {
          projects: await api(base, 'GET', `/api/v1/projects?workspaceId=${workspaceA}`, { cookie: otherCookie }),
          projectAContext: await api(base, 'GET', `/api/v1/projects/${projectA}/context`, { cookie: otherCookie }),
          memoryA: await api(base, 'GET', `/api/v1/memory?projectId=${projectA}`, { cookie: otherCookie }),
          memoryList: await api(base, 'GET', '/api/v1/memory', { cookie: otherCookie }),
        };
        deniedAuthz(afterShareRevoke.projects, 'non-owner projects after share revoke');
        deniedAuthz(afterShareRevoke.projectAContext, 'non-owner project A context after share revoke');
        deniedAuthz(afterShareRevoke.memoryA, 'non-owner memory A after share revoke');
        assert.equal(afterShareRevoke.memoryList.status, 200);
        assert.equal(afterShareRevoke.memoryList.text.includes(SENTINEL_MEM_A), false, 'after share revoke no workspace A memory is listed');

        evidence.isolation.nonOwner = {
          beforeShare: { projectsForWorkspaceA: deniedBefore.projectsForWorkspace.status, projectAContext: deniedBefore.projectAContext.status, memoryA: deniedBefore.memoryA.status, contextEntries: deniedBefore.contextEntries.status, contextQuality: deniedBefore.contextQuality.status },
          workspaceReadShare: { status: 201, shareIdPrefix: shareId.slice(0, 4), projectAVisible: true },
          afterShare: { projectAContext: sharedProjectContext.status, memoryAIncludesA: true, memoryBExcluded: true, memoryGlobalExcluded: true, exportBExcluded: true, exportGlobalExcluded: true, contextEntries: deniedAfter.contextEntries.status, contextQuality: deniedAfter.contextQuality.status, contextStatus: deniedAfter.contextStatus.status, projectBContext: deniedAfter.projectBContext.status },
          afterShareRevoke: { projectAContext: afterShareRevoke.projectAContext.status, memoryA: afterShareRevoke.memoryA.status, workspacesProjects: afterShareRevoke.projects.status },
        };
        journalled('nonowner-workspace-isolation', 'Non-owner: denied before share; a workspace A read share grants ONLY workspace A project/memory (never workspace B, owner-global memory, or the owner-only ContextManager API); revoking the share removes access', evidence.isolation.nonOwner);

        // ------------------------------------------------------------------
        // 6. Revocation of a context entry
        // ------------------------------------------------------------------
        failureStage = 'context-revoke';
        const revokeEntry = await api(base, 'POST', `${ENTRIES_PATH}/sw566-outdated/revoke`, { cookie: ownerCookie, body: {} });
        assert.equal(revokeEntry.status, 200, `context revoke: ${revokeEntry.status} ${revokeEntry.text.slice(0, 200)}`);
        assert.equal(revokeEntry.data.entry.status, 'revoked');

        const retAfterRevoke = await api(base, 'POST', '/api/v1/v7/context/retrieve', { cookie: ownerCookie, body: { scope: { projectId: projectA } } });
        assert.equal(retAfterRevoke.status, 200);
        assert.equal(retAfterRevoke.data.allowed, true);
        assert.deepEqual(retAfterRevoke.data.items.map((i) => i.id), ['sw566-missing-topic', 'sw566-outdated-2']);
        assert.equal(retAfterRevoke.text.includes(SENTINEL_A_BODY), false, 'revoked entry content is never retrieved');
        const entriesAfterRevoke = await api(base, 'GET', `${ENTRIES_PATH}?limit=100`, { cookie: ownerCookie });
        assert.equal(entriesAfterRevoke.status, 200);
        const revokedRow = entriesAfterRevoke.data.entries.find((e) => e.id === 'sw566-outdated');
        assert.ok(revokedRow, 'owner management list still shows the revoked entry');
        assert.equal(revokedRow.status, 'revoked');

        const qAfterRevoke = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(qAfterRevoke.status, 200);
        assert.equal(qAfterRevoke.data.report.summary.entries, ENTRY_IDS.length, 'total persisted entries unchanged');
        assert.equal(qAfterRevoke.data.report.summary.assessedEntries, ENTRY_IDS.length - 1, 'revoked entry is excluded from assessment');
        assert.equal(qAfterRevoke.data.report.summary.excludedEntries.revoked, 1);
        assert.equal(qAfterRevoke.data.report.outdated.some((e) => e.id === 'sw566-outdated'), false, 'revoked entry leaves the outdated report');
        assert.equal(qAfterRevoke.data.report.outdated.some((e) => e.id === 'sw566-outdated-2'), true, 'a second non-revoked outdated entry keeps the real outdated count non-zero');
        assert.equal(qAfterRevoke.data.report.summary.issueCounts.outdated, 1, 'outdated count after revoke is the real remaining count');
        assert.equal(JSON.stringify(qAfterRevoke.data).includes(SENTINEL_A_BODY), false);
        assert.equal(qAfterRevoke.data.report.currentRequirements.length, 1, 'revoking memory does not revoke the persisted prompt requirement');
        assert.equal(qAfterRevoke.data.report.currentRequirements[0].id, requirementId);
        assert.equal(JSON.stringify(qAfterRevoke.data).includes(REQUIREMENT_WORDING), false);

        evidence.revocation = {
          entryRevoke: { status: 200, entryStatus: 'revoked' },
          retrieveAfter: { itemIds: retAfterRevoke.data.items.map((i) => i.id), revokedContentReturned: false },
          ownerListStillShowsRevoked: true,
          qualityAfter: {
            entries: qAfterRevoke.data.report.summary.entries,
            assessedEntries: qAfterRevoke.data.report.summary.assessedEntries,
            excludedRevoked: qAfterRevoke.data.report.summary.excludedEntries.revoked,
            outdatedIds: qAfterRevoke.data.report.outdated.map((e) => e.id),
            currentRequirements: qAfterRevoke.data.report.currentRequirements.length,
          },
        };
        journalled('context-entry-revocation', 'POST /entries/sw566-outdated/revoke → retrieve no longer returns it or its content; quality excludes it (assessedEntries 5→4, excludedEntries.revoked=1); owner list still shows it as revoked', evidence.revocation);

        // Capture the invariant baseline for restart equality.
        const stateValueBeforeRestart = stateRowValue();
        const statusBeforeRestart = await api(base, 'GET', STATUS_PATH, { cookie: ownerCookie });
        assert.equal(statusBeforeRestart.status, 200);
        assert.equal(statusBeforeRestart.data.ok, true);
        assert.equal(stateRowValue(), stateValueBeforeRestart, 'quality + list GETs are read-only for the context state row');
        const qBaseline = qAfterRevoke.data;

        // ------------------------------------------------------------------
        // 7. Restart runtime on the SAME DB / dataDir / port
        // ------------------------------------------------------------------
        failureStage = 'restart-1';
        await teardown({ db: runtime.db });
        ({ next: runtime, nextServer: server } = await boot({ freshPort: true }));
        assert.equal(runtime.bootstrap.created, false, 'restarting on the same DB must not re-bootstrap the owner');
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, migrationCount, 'no migration drift across restart');

        // Existing session cookie survives the restart (durable session store).
        const meAfterRestart = await api(base, 'GET', '/api/v1/auth/me', { cookie: ownerCookie });
        assert.equal(meAfterRestart.status, 200, `owner session after restart: ${meAfterRestart.status} ${meAfterRestart.text.slice(0, 200)}`);
        assert.equal(meAfterRestart.data.signedIn, true);
        assert.equal(meAfterRestart.data.principal.userId, ownerMe.data.principal.userId);

        const statusAfterRestart = await api(base, 'GET', STATUS_PATH, { cookie: ownerCookie });
        assert.equal(statusAfterRestart.status, 200);
        assert.equal(statusAfterRestart.data.ok, true);
        assert.equal(statusAfterRestart.data.counts.entries, statusBeforeRestart.data.counts.entries);
        assert.equal(statusAfterRestart.data.revision, statusBeforeRestart.data.revision);
        assert.equal(stateRowValue(), stateValueBeforeRestart, 'persisted context state bytes are identical after restart');

        const entriesAfterRestart = await api(base, 'GET', `${ENTRIES_PATH}?limit=100`, { cookie: ownerCookie });
        assert.equal(entriesAfterRestart.status, 200);
        assert.deepEqual(
          entriesAfterRestart.data.entries.map((e) => [e.id, e.status]).sort(),
          entriesAfterRevoke.data.entries.map((e) => [e.id, e.status]).sort(),
        );
        assert.equal(entriesAfterRestart.data.entries.find((e) => e.id === 'sw566-outdated').status, 'revoked');

        const qAfterRestart1 = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(qAfterRestart1.status, 200, `quality after restart: ${qAfterRestart1.text.slice(0, 200)}`);
        assert.deepEqual(qAfterRestart1.data, qBaseline, 'quality report is byte-for-byte identical after restart (second read)');
        const qAfterRestart2 = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(qAfterRestart2.status, 200);
        assert.deepEqual(qAfterRestart2.data, qBaseline, 'quality report is stable across repeated reads (deterministic clock)');
        assert.equal(stateRowValue(), stateValueBeforeRestart, 'quality reads after restart do not mutate persisted context state');
        assert.equal(qAfterRestart2.data.provenance.state.digestVerified, true);

        const retAfterRestart = await api(base, 'POST', '/api/v1/v7/context/retrieve', { cookie: ownerCookie, body: { scope: { projectId: projectA } } });
        assert.equal(retAfterRestart.status, 200);
        assert.deepEqual(retAfterRestart.data.items.map((i) => i.id), ['sw566-missing-topic', 'sw566-outdated-2'], 'revocation still holds after restart');

        const traceabilityAfter = await api(base, 'GET', `/api/v1/prompts/${promptId}/traceability?projectId=${projectA}`, { cookie: ownerCookie });
        assert.equal(traceabilityAfter.status, 200);
        assert.equal(traceabilityAfter.data.rows.length, 1);
        assert.equal(traceabilityAfter.data.rows[0].wording, REQUIREMENT_WORDING, 'prompt requirement persists across restart');

        const memoryAfterRestart = await api(base, 'GET', `/api/v1/memory?projectId=${projectA}`, { cookie: ownerCookie });
        assert.equal(memoryAfterRestart.status, 200);
        assert.equal(memoryAfterRestart.text.includes(SENTINEL_MEM_A), true, 'project A memory persists across restart');
        assert.equal(memoryAfterRestart.text.includes(SENTINEL_MEM_B), false, 'project B memory stays out of project A list after restart');
        const projectsAfterRestart = await api(base, 'GET', `/api/v1/projects?workspaceId=${workspaceA}`, { cookie: ownerCookie });
        assert.equal(projectsAfterRestart.status, 200);
        assert.equal((projectsAfterRestart.data.projects || []).some((p) => p.id === projectA), true, 'project A persists across restart');

        evidence.restart = {
          sameDb: true, portAfterRestart: port, bootstrapCreatedAfterRestart: false, migrationCountAfterRestart: migrationCount,
          ownerSessionSurvived: true,
          statusRevisionBefore: statusBeforeRestart.data.revision,
          statusRevisionAfter: statusAfterRestart.data.revision,
          contextStateBytesIdentical: true,
          entries: entriesAfterRestart.data.entries.map((e) => ({ id: e.id, status: e.status })),
          qualityEqualAfterRestart: true,
          secondReadEqual: true,
          digestVerified: qAfterRestart2.data.provenance.state.digestVerified,
          revokedStillExcludedFromRetrieve: true,
          requirementPersisted: true,
          memoryPersisted: true,
        };
        journalled('restart-same-db', 'Restart createApp on the same SQLite file + dataDir + port: owner session still valid; entries/status/revision identical; quality report byte-equal on first and second read; requirement, memory and revocation persist', evidence.restart);

        // ------------------------------------------------------------------
        // 8. Live UI: owner opens Settings → V7 Controls → Context Quality
        // ------------------------------------------------------------------
        failureStage = 'live-ui';
        const playwright = loadPlaywright();
        if (!playwright) {
          evidence.ui = { status: 'skipped', reason: 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH' };
          declareSkip('context-quality-live-ui', evidence.ui.reason);
        } else {
          try {
            browser = await playwright.chromium.launch({ headless: true });
            evidence.ui = { status: 'running', browser: browser.version() };
            browserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
            await browserContext.addCookies([{
              name: 'shall_web_session', value: ownerSession.sessionToken, domain: '127.0.0.1', path: '/',
              httpOnly: true, sameSite: 'Strict',
            }]);
            const page = await browserContext.newPage();
            const ui = { consoleErrors: [], pageErrors: [], failedRequests: [], cqRequests: [], serverErrors: [] };
            page.on('console', (msg) => { if (msg.type() === 'error') ui.consoleErrors.push(msg.text().slice(0, 300)); });
            page.on('response', (res) => { if (res.status() >= 400) ui.serverErrors.push(`${res.status()} ${res.url()}`); });
            page.on('pageerror', (err) => ui.pageErrors.push(String(err.message).slice(0, 300)));
            page.on('requestfailed', (req) => ui.failedRequests.push(String(req.url()).slice(0, 200)));
            page.on('request', (req) => {
              if (req.url().includes(CQ_PATH)) ui.cqRequests.push({ url: req.url(), method: req.method(), body: req.postData() });
            });

            await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceB)}`, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name),
              OWNER_USER.name, { timeout: 30000 });
            await page.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });

            await page.locator('#v3-account-gear').click();
            await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
            await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
            await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
            await page.waitForSelector('#v3-settings-v7-body [data-v7cq-refresh]', { state: 'attached', timeout: 30000 });
            await page.locator('[data-v7-settings-nav="v7-controls"]').click();
            await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
            try { await page.waitForLoadState('networkidle', { timeout: 5000 }); } catch { /* bounded best effort */ }

            const idleCqRequests = ui.cqRequests.length;
            const idleButton = await page.locator('[data-v7cq-refresh]').innerText();

            const [cqResponse] = await Promise.all([
              page.waitForResponse((res) => res.url() === `${base}${CQ_PATH}` && res.request().method() === 'GET', { timeout: 30000 }),
              page.locator('[data-v7cq-refresh]').click(),
            ]);
            assert.equal(cqResponse.status(), 200);
            const uiPayload = await cqResponse.json();
            assert.deepEqual(uiPayload.report, qBaseline.report, 'the UI read returns the same honest report as the API');
            await page.waitForSelector('[data-v7cq-view="1"]', { state: 'visible', timeout: 20000 });

            const rendered = await page.evaluate(() => {
              const root = document.querySelector('[data-v7cq-view="1"]');
              const issueCounts = [...document.querySelectorAll('[data-v7cq-issue-count]')].map((el) => ({
                key: el.getAttribute('data-v7cq-issue-count'), text: el.textContent.trim(),
              }));
              return {
                assessedAtAttr: root.getAttribute('data-v7cq-assessed-at'),
                digestVerified: root.getAttribute('data-v7cq-digest-verified'),
                text: root.innerText,
                kpiEntries: document.querySelector('[data-v7cq-kpi="entries"]')?.innerText || '',
                kpiRequirements: document.querySelector('[data-v7cq-kpi="requirements"]')?.innerText || '',
                kpiRequirementsValue: document.querySelector('[data-v7cq-kpi="requirements"] strong')?.textContent || '',
                kpiRequirementsObserved: document.querySelector('[data-v7cq-kpi="requirements"]')?.getAttribute('data-v7cq-kpi-observed') || '',
                issueCounts,
                correctionCount: document.querySelectorAll('[data-v7cq-correction]').length,
                routeCount: document.querySelectorAll('[data-v7cq-route]').length,
                limitationCount: document.querySelectorAll('[data-v7cq-limitation="1"]').length,
                provenancePresent: Boolean(document.querySelector('[data-v7cq-provenance="1"]')),
                viewButtons: root.querySelectorAll('button').length,
                viewLinks: root.querySelectorAll('a').length,
                viewForms: root.querySelectorAll('form').length,
                honestyText: document.querySelector('[data-v7cq-honesty="1"]')?.innerText || '',
                overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
              };
            });

            assert.equal(rendered.assessedAtAttr, uiPayload.report.assessedAt, 'UI assessedAt matches the API answer');
            assert.equal(rendered.digestVerified, 'true', 'UI shows digest verified');
            assert.equal(rendered.kpiEntries.includes(`${uiPayload.report.summary.assessedEntries} of ${uiPayload.report.summary.entries}`), true,
              `UI shows real assessed count: ${rendered.kpiEntries}`);
            assert.equal(rendered.kpiRequirementsValue, '1 observed', 'UI shows the actual observed current requirement count');
            assert.equal(rendered.kpiRequirementsObserved, 'true');
            assert.match(rendered.kpiRequirements, /From persisted prompt_requirements/i);
            assert.match(rendered.kpiRequirements, /provenance\.requirements\.total 1/);
            assert.doesNotMatch(rendered.kpiRequirements, /not observed/i);
            assert.match(rendered.honestyText, /Current requirements are read from persisted prompt_requirements rows/i);
            assert.doesNotMatch(rendered.honestyText, /currentRequirements is not observed/i);
            assert.match(rendered.honestyText, /No coverage is inferred beyond these persisted facts/i);
            const outdatedCount = uiPayload.report.summary.issueCounts.outdated;
            const outdatedRow = rendered.issueCounts.find((entry) => entry.key === 'outdated');
            assert.ok(outdatedRow, 'UI renders the outdated issue count row');
            assert.match(outdatedRow.text, new RegExp(`\\b${outdatedCount}\\b`));
            assert.equal(rendered.correctionCount, uiPayload.report.corrections.length);
            assert.equal(rendered.routeCount, uiPayload.correctionRoutes.length);
            assert.equal(rendered.limitationCount, uiPayload.limitations.length);
            assert.equal(rendered.provenancePresent, true);
            assert.equal(rendered.viewButtons, 0, 'the report block offers no action button');
            assert.equal(rendered.viewLinks, 0, 'the report block offers no correction link');
            assert.equal(rendered.viewForms, 0, 'the report block offers no form');
            for (const sentinel of [SENTINEL_A_BODY, SENTINEL_A_TITLE, SENTINEL_B_BODY, SENTINEL_WA_BODY, SENTINEL_WB_BODY, REQUIREMENT_WORDING]) {
              assert.equal(rendered.text.includes(sentinel), false, 'rendered Context Quality text never includes raw memory/requirement text');
            }
            assert.equal(rendered.overflow, false, 'no horizontal overflow at 1440px');
            assert.equal(ui.cqRequests.every((r) => r.method === 'GET' && !r.url.includes('?') && r.body === null), true,
              'the UI sends exactly bare zero-input GET requests');
            void idleButton;

            evidence.ui = {
              status: 'passed',
              browser: browser.version(),
              viewport: { width: 1440, height: 900 },
              urlPath: '/v3?workspaceId=<workspaceB>&view=settings',
              onDemandBeforeClick: { cqRequests: idleCqRequests, refreshControlPresent: true },
              cqRequests: ui.cqRequests,
              apiUiReportEqual: true,
              rendered: {
                assessedAtAttr: rendered.assessedAtAttr,
                digestVerified: rendered.digestVerified,
                kpiEntries: rendered.kpiEntries,
                kpiRequirements: rendered.kpiRequirements,
                kpiRequirementsValue: rendered.kpiRequirementsValue,
                kpiRequirementsObserved: rendered.kpiRequirementsObserved,
                outdatedIssueRow: outdatedRow.text,
                correctionCount: rendered.correctionCount,
                routeCount: rendered.routeCount,
                limitationCount: rendered.limitationCount,
                provenancePresent: rendered.provenancePresent,
                viewButtons: rendered.viewButtons,
                viewLinks: rendered.viewLinks,
                viewForms: rendered.viewForms,
                rawTextLeaked: false,
                overflow: rendered.overflow,
              },
              consoleErrors: ui.consoleErrors,
              pageErrors: ui.pageErrors,
              failedRequests: ui.failedRequests,
              serverErrors: ui.serverErrors,
            };
            journalled('context-quality-live-ui', 'Real headless Chromium: signed-in owner opens Settings → V7 Controls → Context Quality, one on-demand bare GET renders the persisted report matching the API (assessed 5 of 6, outdated count, corrections/routes/limitations, digest) with the requirements KPI showing "1 observed" from persisted prompt_requirements (no wording)', {
              browser: browser.version(),
              kpiEntries: rendered.kpiEntries,
              kpiRequirementsValue: rendered.kpiRequirementsValue,
              correctionCount: rendered.correctionCount,
              limitationCount: rendered.limitationCount,
              cqRequests: ui.cqRequests.length,
            });
            assert.equal(ui.pageErrors.length, 0, `no page errors during UI pass (${ui.pageErrors.join(' | ')})`);
            assert.deepEqual(ui.failedRequests, [], 'no failed browser requests');
            const baselineUpdates503 = ui.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
            const unexpectedServer = ui.serverErrors.filter((line) => !baselineUpdates503.includes(line));
            assert.deepEqual(unexpectedServer, [], `no unexpected server errors during UI pass (${JSON.stringify(unexpectedServer)})`);
            evidence.ui.baselineServerErrors = baselineUpdates503;
            evidence.ui.baselineNote = 'The only non-2xx browser response is the known baseline GET /api/v1/updates/status 503 while Settings loads (same baseline tolerated by the existing context-quality live E2E); it is unrelated to the Context Quality request, which was 200.';
          } catch (uiError) {
            evidence.ui = { ...(evidence.ui || {}), status: 'failed', error: String(uiError?.message || uiError).slice(0, 600) };
            throw uiError;
          } finally {
            try { if (browserContext) await browserContext.close(); } catch { /* best effort */ }
            try { if (browser) await browser.close(); } catch { /* best effort */ }
            browser = null; browserContext = null;
          }
        }

        // ------------------------------------------------------------------
        // 9. Recovery / rollback: corrupt state → fail closed → restore row → healthy
        // ------------------------------------------------------------------
        failureStage = 'rollback';
        const goodState = stateRowValue();
        assert.ok(goodState, 'context state row exists before corruption');
        await teardown({ db: runtime.db });

        const raw = new DatabaseSync(dbPath);
        const tampered = JSON.parse(goodState);
        const originalDigest = tampered.digest;
        tampered.digest = '0'.repeat(64);
        raw.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(tampered), CONTEXT_STATE_KEY);
        raw.close();

        ({ next: runtime, nextServer: server } = await boot({ freshPort: true }));
        const corruptStatus = await api(base, 'GET', STATUS_PATH, { cookie: ownerCookie });
        assert.equal(corruptStatus.status, 200);
        assert.equal(corruptStatus.data.ok, false, 'corrupt context state must report ok:false');
        assert.equal(corruptStatus.data.code, 'v7/context-state-unreadable');
        const corruptQuality = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(corruptQuality.status, 503, `corrupt quality: ${corruptQuality.status} ${corruptQuality.text.slice(0, 200)}`);
        assert.equal(corruptQuality.data.code, 'context_quality_route/state_corrupt');
        assert.equal('report' in (corruptQuality.data ?? {}), false, 'fail-closed response carries no report');
        assert.equal(JSON.stringify(corruptQuality.data).includes(SENTINEL_A_BODY), false);
        // No silent self-repair: the tampered row is still there.
        const persistedAfterCorrupt = runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(CONTEXT_STATE_KEY)?.value_json ?? null;
        assert.equal(persistedAfterCorrupt, JSON.stringify(tampered), 'the failed read does not silently repair or reset the state');

        await teardown({ db: runtime.db });
        const restoreRaw = new DatabaseSync(dbPath);
        restoreRaw.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(goodState, CONTEXT_STATE_KEY);
        restoreRaw.close();

        ({ next: runtime, nextServer: server } = await boot({ freshPort: true }));
        const restoredStatus = await api(base, 'GET', STATUS_PATH, { cookie: ownerCookie });
        assert.equal(restoredStatus.status, 200);
        assert.equal(restoredStatus.data.ok, true);
        const restoredQuality = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(restoredQuality.status, 200, `restored quality: ${restoredQuality.text.slice(0, 200)}`);
        assert.deepEqual(restoredQuality.data, qBaseline, 'after rollback the quality report equals the pre-corruption report');
        assert.equal(restoredQuality.data.provenance.state.digestVerified, true);

        evidence.rollback = {
          corruption: { digestReplacedWithZeros: true, originalDigestLength: originalDigest.length },
          failClosed: { statusOk: corruptStatus.data.ok, statusCode: corruptStatus.data.code, qualityStatus: corruptQuality.status, qualityCode: corruptQuality.data.code, reportPresent: false, selfRepair: false },
          rollback: { restoredPriorStateRow: true, qualityStatus: restoredQuality.status, reportEqualsPreCorruption: true, digestVerified: restoredQuality.data.provenance.state.digestVerified },
        };
        journalled('corruption-fail-closed-rollback', 'Tamper persisted context digest → restart → status ok:false + quality 503 state_corrupt with no report and no self-repair → restore prior good state row → restart → quality 200 identical to the pre-corruption report', evidence.rollback);

        // ------------------------------------------------------------------
        // 10. Logout boundary + secret scanning
        // ------------------------------------------------------------------
        failureStage = 'logout';
        const meBeforeLogout = await api(base, 'GET', '/api/v1/auth/me', { cookie: ownerCookie });
        assert.equal(meBeforeLogout.status, 200);
        const logout = await api(base, 'POST', '/api/v1/auth/logout', { cookie: ownerCookie, body: {} });
        assert.equal(logout.status, 200, `logout: ${logout.status} ${logout.text.slice(0, 200)}`);
        assert.equal(logout.data.signedIn, false);
        const clearCookie = setCookieInfo(logout.res, 'shall_web_session');
        assert.ok(clearCookie, 'logout must clear the session cookie');
        assert.equal(clearCookie.value === '' || clearCookie.attributes.some((a) => /max-age=0|expires=thu, 01 jan 1970/i.test(a)), true,
          'logout clears the cookie value/instructs expiry');
        const meAfterLogout = await api(base, 'GET', '/api/v1/auth/me', { cookie: ownerCookie });
        assert.equal(meAfterLogout.status, 401, 'old session cookie must be dead after logout');
        assert.notEqual(meAfterLogout.data?.signedIn, true);
        const qAfterLogout = await api(base, 'GET', CQ_PATH, { cookie: ownerCookie });
        assert.equal(qAfterLogout.status, 401);
        assert.equal('report' in (qAfterLogout.data ?? {}), false);
        const entriesAfterLogout = await api(base, 'GET', ENTRIES_PATH, { cookie: ownerCookie });
        assert.equal(entriesAfterLogout.status, 401);
        const projectsAfterLogout = await api(base, 'GET', '/api/v1/projects', { cookie: ownerCookie });
        assert.equal(projectsAfterLogout.status, 401);
        // The non-owner's separate session is unaffected by the owner logout.
        const otherStillSignedIn = await api(base, 'GET', '/api/v1/auth/me', { cookie: otherCookie });
        assert.equal(otherStillSignedIn.status, 200);
        assert.equal(otherStillSignedIn.data.isInstanceOwner, false);

        evidence.logout = {
          beforeLogoutMe: 200,
          logoutStatus: 200,
          clearCookieAttributes: clearCookie.attributes,
          afterLogout: { me: meAfterLogout.status, quality: qAfterLogout.status, entries: entriesAfterLogout.status, projects: projectsAfterLogout.status },
          otherSessionUnaffected: true,
        };
        journalled('logout-boundary', 'POST /auth/logout clears the cookie; the old owner session is 401 on /auth/me, context quality, entries and projects; the separate non-owner session is unaffected', evidence.logout);

        // Secret/token scan over every DB text column, the temp dataDir,
        // captured payloads and the evidence object itself.
        failureStage = 'secret-scan';
        const markers = [...new Set([...sensitive.tokens, ...sensitive.bindings, ...sensitive.codes, CLIENT_SECRET].filter(Boolean))];
        const dbHits = scanAllTablesForAny(runtime.db, markers);
        assert.deepEqual(dbHits, {}, `raw secrets found in SQLite (${JSON.stringify(Object.keys(dbHits))})`);
        const dataDirHits = scanDataDirFor(dataDir, markers);
        assert.deepEqual(dataDirHits, [], 'raw secrets found in temp dataDir');
        const sessionRowCount = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n;
        assert.ok(sessionRowCount >= 2, 'the session store has the persisted session rows');
        // Quality payloads never carry a token or the test client secret.
        for (const payloadText of [q1.text, qAfterRevoke.text, qAfterRestart1.text, restoredQuality.text]) {
          for (const marker of markers) assert.equal(payloadText.includes(marker), false, 'quality payload leaked a secret/token marker');
        }

        evidence.secretChecks = {
          markersScanned: markers.length,
          markerKinds: ['owner session token', 'non-owner session token', 'auth binding values', 'oauth authorization code', 'test client secret'],
          sqliteTextColumnsHitCount: 0,
          dataDirFilesHitCount: 0,
          qualityPayloadsHitCount: 0,
          evidenceJsonHitCount: 0,
          sessionRows: sessionRowCount,
          clientSecretStored: false,
          authorizationCodeStored: false,
        };
        // Evidence must not contain the raw markers either (self scan before write).
        const evidenceText = JSON.stringify(evidence);
        for (const marker of markers) {
          assert.equal(evidenceText.includes(marker), false, 'evidence must not include a raw secret/token marker');
        }
        evidence.secretChecks.evidenceJsonHitCount = 0;
        journalled('secret-token-scan', 'Every SQLite text column, every temp dataDir file, all context-quality payloads and the evidence JSON contain 0 occurrences of both raw session tokens, auth binding values, the OAuth code or the test client secret', evidence.secretChecks);

        // ------------------------------------------------------------------
        // 11. Findings / limits (stated honestly, not counted as passes)
        // ------------------------------------------------------------------
        evidence.findings = [
          {
            id: 'SW-566-F1',
            severity: 'medium',
            kind: 'honest-observation-gap',
            status: 'FIXED (SW-569)',
            summary: 'FIXED by SW-569: the wired Context Quality reader now observes the real persisted prompt requirement. report.currentRequirements has 1 entry (the persisted id, topic, project scope, and a derived contentHash — never the wording), provenance.requirements.total is 1 with observed=true/source prompt_requirements, and the requirement has no same-scope/same-topic memory so requirement_without_memory is reported honestly with no override contradiction claimed. The UI KPI shows "1 observed" from persisted prompt_requirements.',
            evidence: { promptRequirementRows: requirementRows, qualityCurrentRequirements: q1.data.report.currentRequirements.length, provenanceRequirementsTotal: q1.data.provenance.requirements.total, requirementObserved: q1.data.provenance.requirements.observed, requirementSource: q1.data.provenance.requirements.source, requirementCoverageGap: Boolean(requirementGap), requirementOverrideContradiction: false, uiKpiRequirementsValue: evidence.ui?.rendered?.kpiRequirementsValue ?? null },
            note: 'Re-verified by this journey after the SW-569 fix; only the persisted owner-initiated project-scoped requirement is observed (no wording, no invented coverage).',
          },
          {
            id: 'SW-566-F2',
            severity: 'low',
            kind: 'scope-filter-limitation',
            status: 'OPEN',
            summary: 'GET /api/v1/v7/context/entries is a global owner management list: it accepts layer/status/includeDeleted/limit only and has no workspaceId/projectId filter, so one owner list enumerates entries from every workspace. The route is instance-owner-only (non-owner 403 before and after a workspace share) and retrieval is scope-exact, so this is recorded as a limitation rather than a cross-tenant leak.',
            evidence: { ownerListCount: entriesAfterRevoke.data.entries.length, entriesSpanWorkspaces: true, nonOwnerEntriesStatus: deniedAfter.contextEntries.status, nonOwnerQualityStatus: deniedAfter.contextQuality.status },
          },
          {
            id: 'SW-566-F3',
            severity: 'low',
            kind: 'recovery-path-limitation',
            status: 'OPEN',
            summary: 'Recovery after context-state corruption is manual: the runtime fails closed (status ok:false, quality 503 state_corrupt) and does not self-repair; the healthy read required restoring the prior good workforce_settings context state row out-of-band. No owner HTTP rollback/restore path for the live ContextManager state was exercised (encrypted backup staging never overwrites the live DB by design).',
            evidence: { failClosedStatus: 503, selfRepair: false, restoredPriorRowManually: true },
          },
        ];
        evidence.limits = [
          'SYNTHETIC ONLY: invented identities/data on a loopback test IdP; no real Google account, real owner profile, Keychain/SecureStore, credential helper, provider or paid call is involved.',
          'Scheduler/executors were not started (autoStartScheduler:false, v7WatchdogTickMs:0); no prompt was executed and no provider call was made.',
          'The Context Quality report is persisted-state-only: currentRequirements are now observed from persisted owner-initiated project-scoped prompt_requirements (contentHash only, no wording); retrieval metadata and coverage expectations are still not observed, and no coverage is inferred beyond persisted requirement topic/scope facts.',
          'The live UI pass is headless Chromium at 1440x900 with the test session cookie injected (obtained from the real loopback IdP login), not a physical device/screen-reader/dark/RTL certification.',
          'The rollback step restores the prior good context state row through a direct SQLite write while the runtime is stopped; it is a recovery/rollback proof, not an owner HTTP backup-restore feature.',
          'The persistence proof is one process restart on the same temp SQLite file (single-connection serialization); no cross-process write contention or long-soak test is claimed.',
          'A distinct workspace B/environment was created on the same SQLite database by the instance owner; multi-tenant physical DB separation was not tested (not claimed).',
          'The live UI pass records one known baseline browser console/server error: GET /api/v1/updates/status → 503 while Settings loads (same baseline the existing context-quality live E2E tolerates). The Context Quality request itself is 200; no other server/page error occurred.',
        ];
        evidence.skipped = evidence.skipped ?? [];

        ok = true;
      } catch (error) {
        failure = { stage: failureStage, name: error?.name ?? 'Error', message: String(error?.message ?? error).slice(0, 1200), stack: String(error?.stack ?? '').slice(0, 4000) };
        throw error;
      }
    });
  } catch (error) {
    caughtError = error;
    if (!failure) failure = { stage: failureStage, name: error?.name ?? 'Error', message: String(error?.message ?? error).slice(0, 1200), stack: String(error?.stack ?? '').slice(0, 4000) };
  } finally {
    // Cleanup: browser, servers, IdP, DB, temp dirs.
    try { if (browserContext) await browserContext.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    if (server) {
      try { await stopServer(server); } catch { /* best effort */ }
      cleanupTally.servers += 1;
      server = null;
    }
    if (runtime) {
      try { runtime.db.close(); } catch { /* best effort */ }
      cleanupTally.databases += 1;
      runtime = null;
    }
    try { if (idp) await idp.close(); } catch { /* best effort */ }
    try { if (tempRoot && existsSync(tempRoot)) rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort */ }

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = ok;
    evidence.verdict = ok
      ? (evidence.ui?.status === 'passed' ? 'PASSED_JOURNEY — HTTP + live Chromium UI + restart + rollback + secret scan at fixed clock; SW-566-F1 fixed by SW-569 (real persisted requirement now observed); 2 open observations (F2/F3 low)'
        : 'PASSED_JOURNEY_HTTP_ONLY — live UI not run (see skipped); SW-566-F1 fixed by SW-569; 2 open observations')
      : 'FAILED — see failure';
    if (failure) evidence.checks.failure = failure;
    evidence.cleanup = {
      serversStopped: cleanupTally.servers,
      databasesClosed: cleanupTally.databases,
      idpClosed: Boolean(idp),
      tempRootRemoved: Boolean(tempRoot && !existsSync(tempRoot)),
      browserClosed: !browser,
    };
    // Write the evidence file; a write failure must surface, not be swallowed.
    let written;
    try { written = writeEvidenceFile(evidence); } catch (writeError) {
      evidence.checks.evidenceWriteError = String(writeError?.message ?? writeError);
      written = { written: false, path: null };
    }
    evidence.evidenceFile = written;
    if (written.written) {
      try { writeFileSync(resolve(REPO_ROOT, written.path), JSON.stringify(evidence, null, 2) + '\n'); } catch { /* best effort final */ }
    }
    if (failure) {
      console.error('[sw566] journey failed at stage', failure.stage, ':', failure.message);
    }
  }
  if (caughtError) throw caughtError;
});
