// V10 R05 / P0-12 — independent synthetic runtime journey (SW-357).
//
// OPT-IN ONLY. Nothing here runs in the normal suite unless
// SHALL_V10_RUNTIME_JOURNEY=1 is set: this is a slow, real-HTTP journey over
// a fresh temp SQLite database + temp dataDir + temp synthetic git repo + a
// loopback-only test identity provider. It is SYNTHETIC ONLY and is not a
// release qualification.
//
// What it does, through a real @hono/node-server loopback listener (fetch,
// cookies, redirects, JSON bodies — not just app.request):
//   - links the bootstrap owner to a verified loopback IdP identity and signs
//     in through the real OAuth start -> IdP authorize -> callback -> session;
//   - links and signs in a second, non-instance-owner account (own org/workspace)
//     and proves the owner's mutations/resources are denied without state change;
//   - creates a fresh workspace + project from a temp synthetic repo with the
//     execution boundary facade default OFF;
//   - creates a goal and a queued prompt in the same project, reads the queue
//     and the prompt step trail (the prompt is kept unattached so a draft goal
//     does not hold it before the pause/barrier proof);
//   - pauses the workspace with the legacy emergency stop, proves the queued
//     prompt is preserved and both HTTP-reported blockedReasons and the SQLite
//     dispatch trigger block a claim, then resumes and proves the barrier lifted;
//   - creates a manual permission proposal, approves it once, and observes the
//     waiting prompt move to queued; reads the permissions audit and budget ledger;
//   - performs owner-only help status/search/article reads;
//   - checks health/readiness;
//   - inspects prompt/goal/permission/stop/auth receipts;
//   - checks no raw session token / client secret is stored or copied into the
//     evidence, and that every artefact path is under a temp root;
//   - reopens the same temp DB with SHALL_V7_BOUNDARY_FACADE=1 (the OFF->ON
//     comparison) and separately boots a FRESH DB with the facade ON to
//     check the documented fresh-install workspace_create project_missing
//     gap (SW-357/F1; fixed by SW-355 on this base) and its ungated
//     POST /api/v1/projects workaround;
//   - tabulates what the pure evidenceGate / verificationDossier / faultLab /
//     permissionRehearsal / ownerReadinessReport modules promise versus what
//     this runtime journey actually produced, with a source scan proving the
//     only runtime importer of the pure cores and the lifecycleEvidenceAdapter
//     is the approved read-only v7QualificationWiring.js module registered in
//     app.js (SW-357/F2 wiring), plus a live owner-only status read. Wired
//     evidence status is not a qualification verdict.
//
// Independent validation only: NO source file is edited by this workstream.
//
// Run:
//   SHALL_V10_RUNTIME_JOURNEY=1 \
//   SHALL_V10_RUNTIME_JOURNEY_EVIDENCE=reports/evidence/v10-r05-synthetic-runtime-journey-2026-12-23.json \
//   node --test apps/local-runtime/test/v10-r05-synthetic-runtime-journey.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createNetServer } from 'node:net';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';

import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import {
  EVIDENCE_GATE_DOMAINS, EVIDENCE_GATE_BINDING_FIELDS, EVIDENCE_GATE_VERDICTS,
} from '../../../packages/shall-product/src/evidenceGate.js';
import {
  VERIFICATION_DOSSIER_AREAS, VERIFICATION_DOSSIER_VERDICTS,
} from '../../../packages/shall-product/src/verificationDossier.js';
import { FAULT_LAB_SCENARIO_IDS, FAULT_LAB_INVARIANT_IDS, getFaultLabCatalog } from '../../../packages/shall-product/src/faultLab.js';
import { PERMISSION_REHEARSAL_SCENARIO_IDS } from '../../../packages/shall-product/src/permissionRehearsal.js';
import { OWNER_READINESS_VERDICTS } from '../../../packages/shall-product/src/ownerReadinessReport.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const JOURNEY_ENABLED = process.env.SHALL_V10_RUNTIME_JOURNEY === '1';
const SKIP = JOURNEY_ENABLED
  ? false
  : 'opt-in slow synthetic journey: set SHALL_V10_RUNTIME_JOURNEY=1 (no browser used)';
const EVIDENCE_ENV = 'SHALL_V10_RUNTIME_JOURNEY_EVIDENCE';

const CLIENT_ID = '1234567890-w357journey.apps.googleusercontent.com';
const CLIENT_SECRET = 'w357-journey-test-only-secret';
const ISSUER = 'https://accounts.google.com';
const OWNER = Object.freeze({
  sub: 'google-sub-w357-owner', email: 'w357-owner@example.invalid', email_verified: true, name: 'W357 Synthetic Owner',
});
const OTHER = Object.freeze({
  sub: 'google-sub-w357-nonowner', email: 'w357-nonowner@example.invalid', email_verified: true, name: 'W357 Synthetic Nonowner',
});
const NONOWNER_USER_ID = 'u_w357_nonowner';
const NONOWNER_ORG_ID = 'o_w357_nonowner';
const NONOWNER_WORKSPACE_ID = 'w_w357_nonowner';

// Reset every auth/flag/owner env key for the test and restore afterwards.
const ENV_KEYS = Object.freeze([
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
  'SHALL_OWNER_EMAIL', 'SHALL_OWNER_NAME',
  'SHALL_V7_BOUNDARY_FACADE', 'SHALL_V7_EXECUTION_POLICY', 'SHALL_V7_UNIFIED_SPENDING',
  'SHALL_V7_EGRESS_ENFORCEMENT', 'SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT',
  'SHALL_V7_WATCHDOG_ADMISSION_BLOCK', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_NIGHT_SHIFT_EXECUTOR',
  'SHALL_SCHEDULE_EXECUTOR', 'SHALL_V7_QUALIFICATION_TICK', 'SHALL_V7_BACKUP_PASSPHRASE',
]);

async function withEnv(overrides, run) {
  const keys = [...new Set([...ENV_KEYS, ...Object.keys(overrides)])];
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  try {
    for (const key of keys) {
      const value = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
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

async function startIdp({ port, redirectUri }) {
  void port;
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri,
      users: [OWNER, OTHER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w357-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w357-test-verified-identity' },
  });
}

// Real HTTP OAuth start -> loopback IdP authorize -> callback -> session cookie.
async function signInThroughIdp(base, { testUser = 0 } = {}) {
  const start = await api(base, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start: ${start.text}`);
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
  const callbackRes = await fetch(base + callback.pathname + callback.search, {
    redirect: 'manual', headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set the session cookie');
  assert.equal(session.attributes.some((part) => /^HttpOnly$/i.test(part)), true);
  assert.equal(session.attributes.some((part) => /^SameSite=Strict$/i.test(part)), true);
  assert.equal(session.attributes.some((part) => /^Path=\/$/i.test(part)), true);
  return {
    cookie: `shall_web_session=${session.value}`,
    sessionToken: session.value,
    bindingValue: binding,
    sessionAttributes: session.attributes,
    callbackStatus: callbackRes.status,
    callbackLocation: callbackRes.headers.get('location'),
  };
}

function writeSyntheticRepo(root) {
  const dir = join(root, 'synthetic-repo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), '# W357 synthetic runtime journey repo\n\nInvented fixture only; no real project data.\n');
  writeFileSync(join(dir, 'journey.txt'), 'synthetic runtime journey fixture\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'w357-synthetic-journey-repo', version: '0.0.0-synthetic', private: true,
    scripts: { test: 'node --test' },
  }, null, 2) + '\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'w357-fixture@example.invalid']);
  git(['config', 'user.name', 'W357 Synthetic Fixture']);
  git(['add', '.']);
  git(['commit', '-qm', 'W357 synthetic fixture baseline']);
  return dir;
}

function addSecondOrgOwner(runtime) {
  const tenantId = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id).tenant_id;
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(NONOWNER_ORG_ID, tenantId, 'W357 Synthetic Non-owner Org');
  runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)")
    .run(NONOWNER_USER_ID, tenantId, OTHER.email, OTHER.name, 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(NONOWNER_ORG_ID, NONOWNER_USER_ID, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(NONOWNER_WORKSPACE_ID, NONOWNER_ORG_ID, 'W357 Synthetic Non-owner Workspace');
}

// Scan every text column of every SQLite table for a literal marker.
function scanAllTablesFor(db, marker) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const hits = [];
  for (const { name } of tables) {
    let columns = [];
    try { columns = db.prepare(`PRAGMA table_info("${name}")`).all(); } catch { continue; }
    for (const column of columns) {
      try {
        const n = db.prepare(`SELECT COUNT(*) AS n FROM "${name}" WHERE instr(CAST("${column.name}" AS TEXT), ?) > 0`).get(marker).n;
        if (n > 0) hits.push(`${name}.${column.name}`);
      } catch { /* non-text column / virtual table — ignore */ }
    }
  }
  return hits.sort();
}

function tableCounts(db) {
  const count = (table) => {
    try { return db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n; } catch { return null; }
  };
  return {
    prompt_runs: count('prompt_runs'), goals: count('goals'), projects: count('projects'),
    workspaces: count('workspaces'), emergency_stops: count('emergency_stops'),
    permission_proposals: count('permission_proposals'),
  };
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
  const raw = process.env[EVIDENCE_ENV];
  if (!raw) return { written: false, path: null };
  const destination = resolve(REPO_ROOT, raw);
  writeFileSync(destination, JSON.stringify(evidence, null, 2) + '\n');
  return { written: true, path: destination };
}

test('V10 R05 synthetic runtime journey — loopback IdP owner/nonowner, queue pause/resume, proposal, help, receipts, facade OFF→ON and pure-module gap', {
  skip: SKIP,
  timeout: 240000,
}, async () => {
  const startedAt = new Date().toISOString();
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-r05-synthetic-runtime-journey-2026-12-23',
    kind: 'v10-r05-synthetic-runtime-journey',
    workstream: 'V10 R05 / P0-12 — synthetic runtime journey (independent validation)',
    task: 'SW-357/R05/P0-12',
    worker: 'w357-runtime-journey',
    branch: 'swarm/v10-r05-synthetic-runtime-journey',
    baseCommit: '3a7e7bd0c4bf519877eb960c6becfb89f75548b4',
    worktree: '.worktrees/worker-357-runtime-journey',
    timeline: { treeId: 'tree-5b69afa374319480', tasks: ['SW-357', 'R05', 'P0-12'] },
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_RUNTIME_JOURNEY=1',
    evidenceEnv: EVIDENCE_ENV,
    node: process.version,
    platform: process.platform,
    sourceEditsByValidation: 0,
    evidenceLabel: 'INDEPENDENT_FIXTURE_TESTED — SYNTHETIC ONLY',
    verdict: null,
    checks: {},
    journey: [],
    runtime: {},
    auth: {},
    bootstrap: {},
    facade: {},
    receipts: {},
    actualVsPromised: [],
    findings: [],
    limits: [],
    secretChecks: {},
    cleanup: {},
  };

  const sensitive = { tokens: [], bindingValues: [] };
  const resources = { servers: [], idps: [], runtimes: [], dirs: [] };
  const cleanupTally = { servers: 0, idps: 0, databases: 0 };
  let ok = false;
  let failure = null;

  const record = (id, title, observed) => evidence.journey.push({ id, title, status: 'passed', observed });
  const scanFindingsAtEnd = [];

  try {
    await withEnv({}, async () => {
      try {
        // -----------------------------------------------------------------
        // Phase A — facade OFF (default) on a fresh temp SQLite DB
        // -----------------------------------------------------------------
        const offRoot = mkdtempSync(join(tmpdir(), 'shall-w357-journey-off-'));
        resources.dirs.push(offRoot);
        const dataDir = join(offRoot, 'data');
        mkdirSync(dataDir, { recursive: true });
        const dbPath = join(offRoot, 'journey.sqlite');
        const repoPath = writeSyntheticRepo(offRoot);
        const port = await reserveLoopbackPort();
        const base = `http://127.0.0.1:${port}`;
        const redirectUri = `${base}/api/v1/auth/google/callback`;

        process.env.SHALL_OWNER_EMAIL = OWNER.email;
        process.env.SHALL_OWNER_NAME = OWNER.name;
        process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
        process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
        process.env.SHALL_GOOGLE_REDIRECT_URI = redirectUri;
        process.env.SHALL_AUTH_TEST_IDP = '1';
        process.env.SHALL_AUTH_TEST_DATA = '1';
        delete process.env.NODE_ENV;
        delete process.env.SHALL_RELEASE;
        delete process.env.SHALL_CHANNEL;
        delete process.env.SHALL_API_TOKEN;

        const idp = await startIdp({ port, redirectUri });
        resources.idps.push(idp);
        const runtime = createApp({
          dbPath, dataDir, autoStartScheduler: false, authTestIdp: idp,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        });
        resources.runtimes.push(runtime);

        // Lazy import keeps the module load cheap when the test is skipped.
        const { serve } = await import('@hono/node-server');
        const server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
        await once(server, 'listening');
        resources.servers.push(server);

        evidence.runtime = {
          port,
          db: 'temp SQLite file through all migrations',
          dbIsTemp: isUnderTmpdir(dbPath),
          dataDirIsTemp: isUnderTmpdir(dataDir),
          dataDirUnderTmpdir: isUnderTmpdir(dataDir),
          syntheticRepoIsTemp: isUnderTmpdir(repoPath),
          schedulerStarted: false,
          auth: 'gated loopback test IdP on 127.0.0.1 only; real Google never contacted',
          authority: 'real createApp + @hono/node-server loopback listener; fetch()/cookies/redirects/JSON',
          repoFixture: {
            readme: true, packageJson: true, gitCommit: true,
          },
        };
        evidence.checks.tempPathsOnly = evidence.runtime.dbIsTemp && evidence.runtime.dataDirIsTemp
          && evidence.runtime.syntheticRepoIsTemp;

        // --- 0. fresh bootstrap facts (facade OFF) ---------------------------
        assert.equal(runtime.bootstrap.created, true, 'a fresh temp DB must bootstrap an owner/org/workspace');
        assert.ok(runtime.bootstrap.workspaceId && runtime.bootstrap.orgId);
        const boundaryOff = await api(base, 'GET', '/api/v1/v7/boundary/status');
        assert.equal(boundaryOff.status, 401, 'boundary status must require a signed-in owner');
        evidence.facade.off = { signedOutStatus: boundaryOff.status };

        // --- 1. owner: link + real loopback IdP sign-in + profile ------------
        const ownerLink = await linkIdentity(runtime, { subject: OWNER.sub, key: 'w357-owner-link' });
        assert.equal(ownerLink.identity.subject, OWNER.sub);
        const ownerSignIn = await signInThroughIdp(base, { testUser: 0 });
        sensitive.tokens.push(ownerSignIn.sessionToken);
        sensitive.bindingValues.push(ownerSignIn.bindingValue);
        const ownerCookie = ownerSignIn.cookie;

        const ownerMe = await api(base, 'GET', '/api/v1/auth/me', { cookie: ownerCookie });
        assert.equal(ownerMe.status, 200, ownerMe.text);
        assert.equal(ownerMe.data.signedIn, true);
        assert.equal(ownerMe.data.isInstanceOwner, true);
        assert.equal(ownerMe.data.principal.userId, runtime.bootstrap.owner.id);
        assert.equal(ownerMe.data.principal.isOwner, true);
        assert.equal(ownerMe.data.identity.provider, 'google');
        assert.equal(ownerMe.data.identity.subject, OWNER.sub);
        assert.equal(ownerMe.data.principal.email, OWNER.email);
        assert.equal(JSON.stringify(ownerMe.data).includes(ownerSignIn.sessionToken), false);
        const ownerStatus = await api(base, 'GET', '/api/v1/auth/status', { cookie: ownerCookie });
        assert.equal(ownerStatus.status, 200);
        assert.equal(ownerStatus.data.signedIn, true);
        assert.equal(ownerStatus.data.configured, true);
        assert.equal(ownerStatus.data.testMode, true);
        const ownerSessions = await api(base, 'GET', '/api/v1/auth/sessions', { cookie: ownerCookie });
        assert.equal(ownerSessions.status, 200);
        assert.ok(ownerSessions.data.sessions.length >= 1);
        assert.equal(JSON.stringify(ownerSessions.data).includes(ownerSignIn.sessionToken), false);
        evidence.auth.owner = {
          signInViaLoopbackIdP: true,
          isInstanceOwner: ownerMe.data.isInstanceOwner,
          userId: ownerMe.data.principal.userId,
          platformRole: ownerMe.data.principal.platformRole,
          roles: ownerMe.data.principal.roles,
          identityProvider: ownerMe.data.identity.provider,
          identitySubject: ownerMe.data.identity.subject,
          sessionCookieSeenByClient: true,
          sessionCookieHttpOnlyStrict: true,
          sessionsListed: ownerSessions.data.sessions.length,
          sessionIdIsTailOnly: ownerSessions.data.sessions.every((s) => typeof s.id === 'string' && s.id.length <= 12),
          rawSessionTokenInResponses: false,
        };
        evidence.checks.ownerSignedInViaLoopbackIdP = true;
        record('owner-sign-in', 'Owner links verified loopback IdP identity and signs in through real OAuth start/callback; profile + sessions read.', {
          signedIn: ownerMe.data.signedIn, isInstanceOwner: ownerMe.data.isInstanceOwner,
          principalUserId: ownerMe.data.principal.userId, sessionCount: ownerSessions.data.sessions.length,
        });

        const summary0 = await api(base, 'GET', '/api/v1/state/summary', { cookie: ownerCookie });
        assert.equal(summary0.status, 200);
        assert.equal(summary0.data.owner.email, OWNER.email);
        assert.equal(summary0.data.owner.displayName, OWNER.name);
        assert.equal(summary0.data.owner.bootstrapped, true);
        evidence.bootstrap.offFresh = {
          bootstrapCreated: runtime.bootstrap.created,
          bootstrapWorkspaceIdPresent: Boolean(runtime.bootstrap.workspaceId),
          bootstrapOrgIdPresent: Boolean(runtime.bootstrap.orgId),
          summaryBootstrapped: summary0.data.owner.bootstrapped,
        };

        const boundaryOffOwner = await api(base, 'GET', '/api/v1/v7/boundary/status', { cookie: ownerCookie });
        assert.equal(boundaryOffOwner.status, 200, boundaryOffOwner.text);
        assert.equal(boundaryOffOwner.data.enabled, false);
        assert.equal(boundaryOffOwner.data.flagEnabled, false);
        assert.equal(boundaryOffOwner.data.flag, 'SHALL_V7_BOUNDARY_FACADE');
        evidence.facade.off = {
          ...evidence.facade.off,
          enabled: boundaryOffOwner.data.enabled,
          flagEnabled: boundaryOffOwner.data.flagEnabled,
          flag: boundaryOffOwner.data.flag,
          policy: boundaryOffOwner.data.policy ?? null,
          spending: boundaryOffOwner.data.spending ?? null,
          egress: boundaryOffOwner.data.egress ?? null,
        };
        evidence.checks.facadeOffByDefault = boundaryOffOwner.data.enabled === false;

        // --- 2. workspace + project, OFF baseline (temp synthetic repo) ------
        const wsOff = await api(base, 'POST', '/api/v1/workspaces', {
          cookie: ownerCookie, body: { organizationId: runtime.bootstrap.orgId, name: 'W357 Synthetic Workspace' },
        });
        assert.equal(wsOff.status, 201, wsOff.text);
        assert.equal(wsOff.data.workspace.name, 'W357 Synthetic Workspace');
        const workspaceId = wsOff.data.workspace.id;
        const ownerOrgId = runtime.bootstrap.orgId;

        const projectOff = await api(base, 'POST', '/api/v1/projects', {
          cookie: ownerCookie,
          body: {
            name: 'W357 Synthetic Project', workspaceId, kind: 'existing', repoPath,
            description: 'Synthetic owner-journey project — invented data only',
          },
        });
        assert.equal(projectOff.status, 201, projectOff.text);
        assert.equal(projectOff.data.project.workspace_id, workspaceId);
        assert.ok(projectOff.data.repository, 'repoPath import must record a repository');
        const projectId = projectOff.data.project.id;

        const workspaceRead = await api(base, 'GET', `/api/v1/workspaces/${workspaceId}`, { cookie: ownerCookie });
        assert.equal(workspaceRead.status, 200);
        assert.equal(workspaceRead.data.workspace.name, 'W357 Synthetic Workspace');
        const projectsOff = await api(base, 'GET', `/api/v1/projects?workspaceId=${workspaceId}`, { cookie: ownerCookie });
        assert.equal(projectsOff.status, 200);
        assert.equal(projectsOff.data.projects.some((p) => p.id === projectId), true);
        const defaultWorkspaceId = runtime.bootstrap.workspaceId;
        const defaultProjectOff = await api(base, 'POST', '/api/v1/projects', {
          cookie: ownerCookie,
          body: { name: 'W357 Synthetic Default Workspace Project', workspaceId: defaultWorkspaceId, kind: 'greenfield' },
        });
        assert.equal(defaultProjectOff.status, 201, defaultProjectOff.text);
        const defaultProjectOffId = defaultProjectOff.data.project.id;
        evidence.bootstrap.offBaseline = {
          workspaceCreateStatus: wsOff.status,
          projectCreateStatus: projectOff.status,
          workspaceId, projectId,
          defaultWorkspaceId, defaultProjectId: defaultProjectOffId,
          repositoryRecorded: Boolean(projectOff.data.repository),
          repositoryScanFiles: projectOff.data.repository?.scan?.files ?? null,
        };
        evidence.checks.offWorkspaceAndProjectCreated = true;
        record('workspace-project-off', 'With facade OFF, POST workspace (201) and POST project from a temp synthetic git repo (201); explicit reads confirm both.', {
          workspaceId, projectId, repoImported: Boolean(projectOff.data.repository),
        });

        // --- 3. goal + queued prompt, queue read, step trail -----------------
        const goalCreated = await api(base, 'POST', '/api/v1/goals', {
          cookie: ownerCookie,
          body: {
            projectId, title: 'W357 Synthetic Goal', objective: 'Synthetic runtime journey goal — invented only',
            acceptanceCriteria: [{ text: 'Synthetic acceptance criterion' }], priority: 'normal',
          },
        });
        assert.equal(goalCreated.status, 201, goalCreated.text);
        const goalId = goalCreated.data.goal.id;
        assert.equal(goalCreated.data.goal.state, 'draft');

        const queued = await api(base, 'POST', '/api/v1/prompts', {
          cookie: ownerCookie,
          body: { projectId, promptText: 'W357 synthetic queued journey prompt — no real work', title: 'W357 Synthetic Queued Prompt', mode: 'ask' },
        });
        assert.equal(queued.status, 201, queued.text);
        assert.equal(queued.data.status, 'queued');
        const queuedId = queued.data.id;

        const queueRead = await api(base, 'GET', `/api/v1/prompts?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(queueRead.status, 200);
        assert.equal(queueRead.data.runs.some((r) => r.id === queuedId && r.status === 'queued'), true);
        assert.ok(queueRead.data.queued >= 1);
        const promptRead = await api(base, 'GET', `/api/v1/prompts/${queuedId}?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(promptRead.status, 200);
        assert.equal(promptRead.data.status, 'queued');
        assert.ok(Array.isArray(promptRead.data.steps) && promptRead.data.steps.some((s) => s.label === 'Queued'));
        assert.equal(promptRead.data.blockedReasons.length, 0);

        // The /events endpoint is progress-scope events only: empty before a
        // criterion exists, while the queue step trail is on prompt.steps.
        const eventsBeforeCriterion = await api(base, 'GET', `/api/v1/prompts/${queuedId}/events?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(eventsBeforeCriterion.status, 200);
        assert.deepEqual(eventsBeforeCriterion.data.events, []);
        evidence.findings.push({
          id: 'SW-357/F3', severity: 'low', status: 'OPEN',
          title: 'GET /api/v1/prompts/:id/events is not a queue event trail; it is empty for a freshly queued prompt',
          actual: 'After prompt creation the prompt read has steps=[{label:Queued}] and events is []. After POST /prompts/:id/criteria the events endpoint returns one scope_baseline event.',
          expected: 'Callers wanting the queue/audit trail must read prompt.steps (from steps_json); /events only contains acceptance-criteria progress_scope_events.',
          remedy: 'Document the endpoint scope (or expose a unified prompt event trail) and have the journey/report use prompt.steps for queue receipts. No blocking behavior from this gap.',
          evidence: 'queuePrompt.steps vs empty /events before criteria',
        });
        const criterion = await api(base, 'POST', `/api/v1/prompts/${queuedId}/criteria`, {
          cookie: ownerCookie,
          body: { projectId, criteria: [{ criterion: 'W357 synthetic criterion', weight: 1 }] },
        });
        assert.equal(criterion.status, 201, criterion.text);
        const eventsAfterCriterion = await api(base, 'GET', `/api/v1/prompts/${queuedId}/events?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(eventsAfterCriterion.status, 200);
        assert.equal(eventsAfterCriterion.data.events.length, 1);
        assert.equal(eventsAfterCriterion.data.events[0].kind, 'scope_baseline');

        const goalHistory = await api(base, 'GET', `/api/v1/goals/${goalId}/history`, { cookie: ownerCookie });
        assert.equal(goalHistory.status, 200);
        assert.equal(goalHistory.data.revisions.length, 1);
        assert.equal(goalHistory.data.events.some((e) => e.type === 'created'), true);
        const goalIntegrity = await api(base, 'GET', `/api/v1/goals/${goalId}/integrity`, { cookie: ownerCookie });
        assert.equal(goalIntegrity.status, 200);
        assert.equal(goalIntegrity.data.ok, true);

        evidence.receipts.queue = {
          promptSteps: promptRead.data.steps.map((s) => s.label),
          eventsBeforeCriteria: eventsBeforeCriterion.data.events.length,
          eventsAfterCriteria: eventsAfterCriterion.data.events.map((e) => e.kind),
          goalHistoryEvents: goalHistory.data.events.map((e) => e.type),
          goalHistoryRevisions: goalHistory.data.revisions.length,
          goalIntegrityOk: goalIntegrity.data.ok,
          queueCounts: {
            queued: queueRead.data.queued, waiting: queueRead.data.waiting,
            running: queueRead.data.running, total: queueRead.data.total,
          },
        };
        evidence.checks.goalAndQueuedPromptCreated = true;
        record('goal-queued-prompt', 'Create goal + queued prompt (same project), read queue and prompt steps; criterion progress event is recorded.', {
          goalId, queuedId, queueStatus: 'queued', promptStepLabels: promptRead.data.steps.map((s) => s.label),
          eventsAfterCriteria: eventsAfterCriterion.data.events.map((e) => e.kind),
        });

        // --- 4. pause workspace (legacy emergency stop) + barrier + resume ---
        const pause = await api(base, 'POST', '/api/v1/emergency/stops', {
          cookie: ownerCookie,
          body: { control: 'pause_workspace', scopeId: workspaceId, reason: 'W357 synthetic pause for barrier proof' },
        });
        assert.equal(pause.status, 201, pause.text);
        assert.equal(pause.data.control, 'pause_workspace');
        assert.equal(pause.data.status, 'confirmed');
        assert.equal(pause.data.active, true);
        assert.ok(pause.data.freezeScopes.some((s) => s.kind === 'workspace' && s.id === workspaceId));
        assert.ok((pause.data.effectCounts?.prompt_run ?? 0) >= 1);
        assert.ok(pause.data.effects.some((e) => e.id === queuedId && e.effect === 'queued_preserved'));
        const stopId = pause.data.stopId;

        const promptPaused = await api(base, 'GET', `/api/v1/prompts/${queuedId}?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(promptPaused.status, 200);
        assert.equal(promptPaused.data.status, 'queued', 'pause must preserve the queued prompt');
        assert.equal(promptPaused.data.prompt_text, 'W357 synthetic queued journey prompt — no real work');
        assert.equal(promptPaused.data.blockedReasons.some((b) => b.code === 'dispatch_frozen' && b.control === 'pause_workspace'), true,
          'prompt read must expose the emergency barrier as a blocked reason');

        const queuePaused = await api(base, 'GET', `/api/v1/prompts?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(queuePaused.status, 200);
        assert.equal(queuePaused.data.runs.find((r) => r.id === queuedId)?.status, 'queued');

        // The SQLite dispatch trigger must block a claim (queued -> running).
        let claimError = null;
        try {
          runtime.db.prepare("UPDATE prompt_runs SET status = 'running', updated_at = ? WHERE id = ?")
            .run(new Date().toISOString(), queuedId);
        } catch (error) { claimError = error; }
        assert.ok(claimError, 'the emergency dispatch trigger must block a queued->running claim');
        assert.match(String(claimError.message), /emergency dispatch frozen/i);
        assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queuedId).status, 'queued');

        // The goal API reports the same trigger-backed barrier as a clean 400.
        const goalActivatePaused = await api(base, 'POST', `/api/v1/goals/${goalId}/activate`, { cookie: ownerCookie, body: {} });
        assert.equal(goalActivatePaused.status, 400);
        assert.match(String(goalActivatePaused.data?.error ?? ''), /emergency goal dispatch frozen/i);
        assert.equal(runtime.db.prepare('SELECT state FROM goals WHERE id = ?').get(goalId).state, 'draft');

        const stopAuditPaused = await api(base, 'GET', `/api/v1/emergency/stops/${stopId}/audit`, { cookie: ownerCookie });
        assert.equal(stopAuditPaused.status, 200);
        const pausedEvents = stopAuditPaused.data.events.map((e) => e.event);
        for (const name of ['requested', 'dispatch_frozen', 'confirmed']) {
          assert.equal(pausedEvents.includes(name), true, `stop audit must contain ${name}`);
        }

        const resume = await api(base, 'POST', `/api/v1/emergency/stops/${stopId}/resume`, {
          cookie: ownerCookie, body: { reason: 'W357 synthetic resume after barrier proof' },
        });
        assert.equal(resume.status, 200, resume.text);
        assert.equal(resume.data.status, 'resumed');
        assert.equal(resume.data.active, false);
        assert.ok(resume.data.resumedAt);

        const promptResumed = await api(base, 'GET', `/api/v1/prompts/${queuedId}?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(promptResumed.status, 200);
        assert.equal(promptResumed.data.status, 'queued', 'resume must not dispatch or lose the queued prompt');
        assert.equal(promptResumed.data.blockedReasons.length, 0);

        // Prove the claim barrier lifted with a rolled-back transaction, so the
        // journey never actually dispatches a real provider/model call.
        runtime.db.exec('BEGIN IMMEDIATE');
        let claimAllowed = null;
        try {
          claimAllowed = runtime.db.prepare("UPDATE prompt_runs SET status = 'running', updated_at = ? WHERE id = ?")
            .run(new Date().toISOString(), queuedId).changes;
        } finally {
          runtime.db.exec('ROLLBACK');
        }
        assert.equal(claimAllowed, 1, 'after resume a queued->running claim must be allowed again');
        assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queuedId).status, 'queued');

        const goalActivate = await api(base, 'POST', `/api/v1/goals/${goalId}/activate`, { cookie: ownerCookie, body: {} });
        assert.equal(goalActivate.status, 200, goalActivate.text);
        assert.equal(goalActivate.data.goal.state, 'active');

        const stopAuditResumed = await api(base, 'GET', `/api/v1/emergency/stops/${stopId}/audit`, { cookie: ownerCookie });
        assert.equal(stopAuditResumed.status, 200);
        assert.equal(stopAuditResumed.data.events.some((e) => e.event === 'resumed'), true);

        evidence.receipts.pauseResume = {
          stopId, control: pause.data.control, pauseStatus: pause.data.status, resumeStatus: resume.data.status,
          queuedPreservedDuringPause: true, queuedAfterResume: true,
          pausedBlockedReasons: promptPaused.data.blockedReasons.map((b) => ({ code: b.code, control: b.control, message: b.message })),
          sqliteClaimBlocked: true, sqliteClaimErrorMessage: String(claimError.message),
          goalActivateWhilePausedStatus: goalActivatePaused.status,
          goalActivateWhilePausedError: goalActivatePaused.data?.error ?? null,
          claimAllowedAfterResumeWithRollback: claimAllowed === 1,
          goalStateAfterResume: goalActivate.data.goal.state,
          stopAuditEvents: pausedEvents,
          stopAuditEventsAfterResume: stopAuditResumed.data.events.map((e) => e.event),
        };
        evidence.checks.pausePreservesQueueAndBlocksClaims = true;
        evidence.checks.resumeLiftsBarrier = true;
        record('pause-resume', 'Legacy pause_workspace (201, confirmed) preserves the queued prompt and reports dispatch_frozen; SQLite claim trigger blocks; resume (200) lifts barrier without dispatch.', {
          stopId, queuedPreserved: true,
          blockedReasons: promptPaused.data.blockedReasons.map((b) => b.code),
          claimBlocked: true, claimAllowedAfterResume: claimAllowed === 1,
        });

        // --- 5. manual permission proposal -> owner approve_once + budget obs ---
        const manualCreated = await api(base, 'POST', '/api/v1/prompts', {
          cookie: ownerCookie,
          body: {
            projectId, promptText: 'W357 synthetic permission proposal prompt — no real work',
            title: 'W357 Synthetic Manual Approval', mode: 'execute', permissionMode: 'manual',
          },
        });
        assert.equal(manualCreated.status, 201, manualCreated.text);
        assert.equal(manualCreated.data.status, 'waiting');
        assert.equal(manualCreated.data.approvalRequired, true);
        assert.ok(manualCreated.data.proposalId);
        const manualPromptId = manualCreated.data.id;
        const proposalId = manualCreated.data.proposalId;

        const proposals = await api(base, 'GET', `/api/v1/permission-proposals?projectId=${projectId}&state=pending`, { cookie: ownerCookie });
        assert.equal(proposals.status, 200);
        assert.equal(proposals.data.proposals.some((p) => p.id === proposalId && p.state === 'pending'), true);
        const proposalRead = await api(base, 'GET', `/api/v1/permission-proposals/${proposalId}`, { cookie: ownerCookie });
        assert.equal(proposalRead.status, 200);
        assert.equal(proposalRead.data.state, 'pending');

        const decided = await api(base, 'POST', `/api/v1/permission-proposals/${proposalId}/decide`, {
          cookie: ownerCookie, body: { decision: 'approve_once', note: 'W357 synthetic owner approval' },
        });
        assert.equal(decided.status, 200, decided.text);
        assert.equal(decided.data.proposal.state, 'approved');
        assert.equal(decided.data.promptStatus, 'queued');

        const manualPromptAfter = await api(base, 'GET', `/api/v1/prompts/${manualPromptId}?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(manualPromptAfter.status, 200);
        assert.equal(manualPromptAfter.data.status, 'queued');

        const permissionAudit = await api(base, 'GET', `/api/v1/permissions/audit?projectId=${projectId}`, { cookie: ownerCookie });
        assert.equal(permissionAudit.status, 200);
        const permissionEventTypes = permissionAudit.data.events.map((e) => e.eventType);
        assert.equal(permissionEventTypes.includes('manual_proposal_created'), true);
        assert.equal(permissionEventTypes.includes('manual_proposal_approved'), true);

        const budget = await api(base, 'GET', '/api/v1/v7/budget', { cookie: ownerCookie });
        assert.equal(budget.status, 200, budget.text);
        const budgetSnapshot = budget.data.budget?.snapshot ?? null;
        assert.ok(budgetSnapshot && budgetSnapshot.complete === true);
        assert.equal(budgetSnapshot.totals.entryCount, 0, 'no spend was recorded in this synthetic journey');
        assert.equal(budgetSnapshot.totals.amountMinor, 0);

        evidence.receipts.permission = {
          proposalId, manualPromptId, proposalStatusBefore: 'pending', decision: 'approve_once',
          proposalStatusAfter: decided.data.proposal.state, promptStatusAfter: decided.data.promptStatus,
          manualPromptStepLabels: manualPromptAfter.data.steps.map((s) => s.label),
          permissionAuditEventTypes: permissionEventTypes.slice(0, 12),
        };
        evidence.receipts.budget = {
          revision: budget.data.budget.revision,
          complete: budgetSnapshot.complete,
          totals: budgetSnapshot.totals,
        };
        evidence.checks.permissionProposalApprovedOnce = true;
        evidence.checks.budgetReadOnlyObservation = true;
        record('permission-proposal', 'Manual execute prompt created with approvalRequired=true/waiting; owner sees pending proposal, approves once, prompt moves to queued; audit records created+approved; budget ledger is zero-entry and complete.', {
          proposalId, promptStatusAfter: decided.data.promptStatus,
          permissionAuditEventTypes: permissionEventTypes.slice(0, 6),
          budgetEntryCount: budgetSnapshot.totals.entryCount,
        });

        // --- 6. owner-only help search/article -------------------------------
        const helpStatus = await api(base, 'GET', '/api/v1/help/status', { cookie: ownerCookie });
        assert.equal(helpStatus.status, 200, helpStatus.text);
        assert.equal(helpStatus.data.readOnly, true);
        assert.equal(helpStatus.data.noAction, true);
        assert.equal(helpStatus.data.writes, false);
        assert.equal(helpStatus.data.network, false);
        const helpSearch = await api(base, 'GET', '/api/v1/help/search?q=restore%20backup&locale=en&limit=3', { cookie: ownerCookie });
        assert.equal(helpSearch.status, 200, helpSearch.text);
        assert.ok(helpSearch.data.total >= 1);
        assert.ok(Array.isArray(helpSearch.data.results) && helpSearch.data.results.length >= 1);
        const topSlug = helpSearch.data.results[0].slug;
        const helpArticle = await api(base, 'GET', `/api/v1/help/article?slug=${encodeURIComponent(topSlug)}&locale=en`, { cookie: ownerCookie });
        assert.equal(helpArticle.status, 200, helpArticle.text);
        evidence.receipts.help = {
          status: {
            readOnly: helpStatus.data.readOnly, noAction: helpStatus.data.noAction,
            writes: helpStatus.data.writes, network: helpStatus.data.network,
            reviewed: helpStatus.data.reviewed, coverageStatus: helpStatus.data.coverageStatus,
            releaseReady: helpStatus.data.releaseReady, pendingReview: helpStatus.data.pendingReview,
          },
          search: { query: helpSearch.data.query, total: helpSearch.data.total, returned: helpSearch.data.results.length, topSlug },
          articleStatus: helpArticle.status,
        };
        evidence.checks.ownerHelpSearchRead = true;
        record('help-owner', 'Owner reads help status, searches "restore backup" (results > 0) and reads the top article.', {
          total: helpSearch.data.total, returned: helpSearch.data.results.length, topSlug,
          coverageStatus: helpStatus.data.coverageStatus, releaseReady: helpStatus.data.releaseReady,
        });

        // --- 7. health / readiness -------------------------------------------
        const health = await api(base, 'GET', '/api/v1/health');
        assert.equal(health.status, 200, health.text);
        assert.equal(health.data.status, 'ok');
        const readiness = await api(base, 'GET', '/api/v1/readiness');
        assert.equal(readiness.status, 200);
        assert.equal(readiness.data.ready, true);
        assert.ok(readiness.data.migrations.length > 0);
        const v7Readiness = await api(base, 'GET', '/api/v1/v7/readiness', { cookie: ownerCookie });
        assert.equal(v7Readiness.status, 200, v7Readiness.text);
        const readinessBody = v7Readiness.data.readiness;
        assert.equal(typeof readinessBody.unattendedAllowed, 'boolean');
        assert.equal(readinessBody.unattendedAllowed, false,
          'with default-off enforcement flags, unattended readiness must stay false');
        assert.equal(readinessBody.supervisedReady, true);
        evidence.receipts.healthReadiness = {
          health: { status: health.data.status, app: health.data.app, version: health.data.version,
            dataDirUnderTmpdir: isUnderTmpdir(health.data.dataProfile?.dataDir ?? '') },
          schemaReadiness: { ready: readiness.data.ready, migrationCount: readiness.data.migrations.length,
            lastMigration: readiness.data.migrations.at(-1) },
          v7: {
            unattendedAllowed: readinessBody.unattendedAllowed,
            unattendedReasonCode: readinessBody.unattendedReasonCode,
            supervisedReady: readinessBody.supervisedReady,
            requiredForUnattended: readinessBody.requiredForUnattended,
            statusByFlag: readinessBody.statusByFlag,
          },
        };
        evidence.checks.healthAndReadinessChecked = true;
        record('health-readiness', 'Public health (200 ok) + DB readiness (ready, all migrations) + owner v7 readiness (supervisedReady=true, unattendedAllowed=false).', {
          healthStatus: health.data.status, migrations: readiness.data.migrations.length,
          unattendedAllowed: readinessBody.unattendedAllowed,
          unattendedReasonCode: readinessBody.unattendedReasonCode,
        });

        // --- 8. non-owner: separate org/workspace, loopback IdP sign-in ------
        addSecondOrgOwner(runtime);
        const nonOwnerLink = await linkIdentity(runtime, {
          subject: OTHER.sub, ownerUserId: NONOWNER_USER_ID, key: 'w357-link-nonowner',
        });
        assert.equal(nonOwnerLink.identity.subject, OTHER.sub);
        const nonOwnerSignIn = await signInThroughIdp(base, { testUser: 1 });
        sensitive.tokens.push(nonOwnerSignIn.sessionToken);
        sensitive.bindingValues.push(nonOwnerSignIn.bindingValue);
        const nonOwnerCookie = nonOwnerSignIn.cookie;
        const nonOwnerMe = await api(base, 'GET', '/api/v1/auth/me', { cookie: nonOwnerCookie });
        assert.equal(nonOwnerMe.status, 200, nonOwnerMe.text);
        assert.equal(nonOwnerMe.data.signedIn, true);
        assert.equal(nonOwnerMe.data.isInstanceOwner, false);
        assert.equal(nonOwnerMe.data.principal.userId, NONOWNER_USER_ID);
        assert.equal(nonOwnerMe.data.identity.subject, OTHER.sub);
        assert.equal(JSON.stringify(nonOwnerMe.data).includes(nonOwnerSignIn.sessionToken), false);

        const nonOwnerWorkspaces = await api(base, 'GET', '/api/v1/workspaces', { cookie: nonOwnerCookie });
        assert.equal(nonOwnerWorkspaces.status, 200, nonOwnerWorkspaces.text);
        assert.equal(nonOwnerWorkspaces.data.workspaces.some((w) => w.id === workspaceId), false);
        const nonOwnerSummary = await api(base, 'GET', '/api/v1/state/summary', { cookie: nonOwnerCookie });
        assert.equal(nonOwnerSummary.status, 200);
        assert.equal(nonOwnerSummary.data.projects, 0);
        assert.equal(nonOwnerSummary.data.owner.email, OTHER.email);

        const beforeCounts = tableCounts(runtime.db);
        const denials = [];
        const expectDenied = async (label, method, pathName, body) => {
          const r = await api(base, method, pathName, { cookie: nonOwnerCookie, ...(body !== undefined ? { body } : {}) });
          assert.ok(r.status === 403 || r.status === 404, `${label}: expected 403/404, got ${r.status} ${r.text}`);
          denials.push({ label, method, path: pathName, status: r.status, code: r.data?.code ?? null });
          return r;
        };
        await expectDenied('create prompt in owner project', 'POST', '/api/v1/prompts', { projectId, promptText: 'denied' });
        await expectDenied('create goal in owner project', 'POST', '/api/v1/goals', { projectId, title: 'denied', objective: 'denied' });
        await expectDenied('create project in owner workspace', 'POST', '/api/v1/projects', { workspaceId, name: 'denied' });
        await expectDenied('create workspace in owner org', 'POST', '/api/v1/workspaces', { organizationId: ownerOrgId, name: 'denied' });
        await expectDenied('read owner prompts', 'GET', `/api/v1/prompts?projectId=${projectId}`);
        await expectDenied('pause owner workspace', 'POST', '/api/v1/emergency/stops', { control: 'pause_workspace', scopeId: workspaceId });
        await expectDenied('decide owner proposal', 'POST', `/api/v1/permission-proposals/${proposalId}/decide`, { decision: 'approve_once' });
        await expectDenied('help search (owner-only help)', 'GET', '/api/v1/help/search?q=restore%20backup&locale=en');
        await expectDenied('help status (owner-only help)', 'GET', '/api/v1/help/status');
        await expectDenied('read v7 owner readiness/boundary route', 'GET', '/api/v1/v7/boundary/status');

        const afterCounts = tableCounts(runtime.db);
        assert.deepEqual(afterCounts, beforeCounts, 'non-owner denials must not change owner state');
        assert.equal(afterCounts.emergency_stops, beforeCounts.emergency_stops);
        assert.equal(afterCounts.permission_proposals, beforeCounts.permission_proposals);

        // Signed-out checks on the same real listener.
        const anonymous = {};
        for (const [name, method, pathName] of [
          ['prompts', 'GET', `/api/v1/prompts?projectId=${projectId}`],
          ['goals', 'GET', `/api/v1/goals?projectId=${projectId}`],
          ['help', 'GET', '/api/v1/help/search?q=restore%20backup&locale=en'],
          ['state', 'GET', '/api/v1/state/summary'],
        ]) {
          const r = await api(base, method, pathName);
          assert.equal(r.status, 401, `${name} must be 401 signed out`);
          assert.equal(r.data?.code, 'auth/not-signed-in');
          anonymous[name] = r.status;
        }

        evidence.auth.nonOwner = {
          signInViaLoopbackIdP: true,
          isInstanceOwner: nonOwnerMe.data.isInstanceOwner,
          userId: nonOwnerMe.data.principal.userId,
          roles: nonOwnerMe.data.principal.roles,
          ownOrgId: NONOWNER_ORG_ID,
          ownWorkspaceId: NONOWNER_WORKSPACE_ID,
          seesOwnerWorkspace: false,
          summaryProjects: nonOwnerSummary.data.projects,
        };
        evidence.checks.nonOwnerDeniedOwnerMutations = denials.every((d) => d.status === 403 || d.status === 404);
        evidence.checks.signedOut401 = Object.values(anonymous).every((s) => s === 401);
        evidence.receipts.nonOwner = {
          denials,
          tableCountsBefore: beforeCounts,
          tableCountsAfter: afterCounts,
          tableCountsUnchanged: JSON.stringify(beforeCounts) === JSON.stringify(afterCounts),
          signedOut: anonymous,
        };
        record('nonowner-denied', 'A verified non-instance-owner account (own org/workspace) is denied every owner mutation/read on the owner resources; no table counts changed; signed-out calls are 401.', {
          denialCount: denials.length,
          statuses: [...new Set(denials.map((d) => d.status))],
          tableCountsUnchanged: true,
        });

        // --- 9. secrets / real-data checks -----------------------------------
        const ownerTokenHits = scanAllTablesFor(runtime.db, ownerSignIn.sessionToken);
        const nonOwnerTokenHits = scanAllTablesFor(runtime.db, nonOwnerSignIn.sessionToken);
        const bindingHits = sensitive.bindingValues.flatMap((v) => scanAllTablesFor(runtime.db, v));
        const clientSecretHits = scanAllTablesFor(runtime.db, CLIENT_SECRET);
        assert.deepEqual(ownerTokenHits, []);
        assert.deepEqual(nonOwnerTokenHits, []);
        assert.deepEqual(bindingHits, []);
        assert.deepEqual(clientSecretHits, []);
        const tables = runtime.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n;
        // Session lookup proves the token is stored only as a hash (not raw).
        const sessionHashRow = runtime.db.prepare('SELECT token_hash FROM shall_account_sessions WHERE token_hash IS NOT NULL ORDER BY created_at ASC LIMIT 1').get();
        assert.ok(sessionHashRow && /^[0-9a-f]{64}$/.test(sessionHashRow.token_hash));
        evidence.secretChecks = {
          tablesScannedForText: tables,
          clientSecretInDb: false,
          ownerSessionTokenInDb: false,
          nonOwnerSessionTokenInDb: false,
          authBindingInDb: false,
          sessionTokensStoredHashOnly: true,
          syntheticOwnerEmailUsed: true,
          syntheticRepoOnly: true,
          externalNetwork: 'loopback 127.0.0.1 only (loopback IdP + local runtime listener)',
          realGoogleContacted: false,
          realOwnerDataUsed: false,
        };
        evidence.checks.noRawTokensOrClientSecretInDb = true;
        evidence.checks.syntheticOnly = true;
        record('no-secrets', 'Every text column of every table was scanned: no owner/non-owner session token, no binding value, no client secret; session rows store a 64-hex hash only. All paths/emails/repos are invented temp fixtures.', {
          tablesScanned: tables, clientSecretHits: 0, sessionTokenHits: 0,
        });

        // --- 10. source scan: pure qualification modules are wired only -----
        // through the approved read-only qualification-evidence module -------
        const runtimeSrc = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
        const runtimeSrcFiles = readdirSync(new URL('../src/', import.meta.url))
          .filter((f) => f.endsWith('.js'))
          .sort();
        const runtimeSourceByFile = Object.fromEntries(runtimeSrcFiles.map((f) => [f, runtimeSrc(f)]));
        const runtimeAppSource = runtimeSourceByFile['app.js'];
        const adapterSource = runtimeSourceByFile['lifecycleEvidenceAdapter.js'];
        const wiringSource = runtimeSourceByFile['v7QualificationWiring.js'];
        const legacyRuntimeFiles = ['app.js', 'server.js', 'v3-client.js'];
        const pureModules = ['evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab'];
        // Only real module specifiers count. v3-client.js mentions the adapter
        // in comments/UI copy ("lifecycleEvidenceAdapter over ..."), it does
        // not import it; scanning raw text for the bare identifier (the old
        // check) counted that mention as an importer.
        const moduleSpecifiers = (source) => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
        const importsModule = (source, moduleName) => moduleSpecifiers(source)
          .some((specifier) => specifier === `./${moduleName}.js` || specifier.endsWith(`/${moduleName}.js`));
        const imports = {};
        for (const name of pureModules) {
          imports[name] = legacyRuntimeFiles.some((f) => importsModule(runtimeSourceByFile[f], name));
        }
        // SW-357/F2 was closed by V10 QA-01: the five pure cores and the
        // lifecycleEvidenceAdapter are no longer imported by tests only. The
        // supported runtime wiring is v7QualificationWiring.js, loaded by
        // app.js and ownerReadinessDiagnostics.js. Assert the importer set
        // exactly: no orphan, unapproved or direct runtime importer is allowed.
        const pureCoreImporters = {};
        for (const name of pureModules) {
          pureCoreImporters[name] = runtimeSrcFiles.filter((f) => importsModule(runtimeSourceByFile[f], name));
        }
        const adapterImporters = runtimeSrcFiles.filter((f) => importsModule(runtimeSourceByFile[f], 'lifecycleEvidenceAdapter'));
        const adapterMentioners = runtimeSrcFiles.filter((f) => runtimeSourceByFile[f].includes('lifecycleEvidenceAdapter'));
        const wiringModuleImporters = runtimeSrcFiles.filter((f) => importsModule(runtimeSourceByFile[f], 'v7QualificationWiring'));
        const wiringRouteRegistrations = (runtimeAppSource.match(/registerV7QualificationEvidenceRoute\(/g) ?? []).length;
        for (const name of pureModules) assert.equal(imports[name], false, `${name} must not be directly imported by app/server/v3-client`);
        assert.deepEqual(adapterImporters, ['v7QualificationWiring.js'],
          'the only runtime importer of lifecycleEvidenceAdapter must be the approved v7QualificationWiring module');
        assert.equal(adapterMentioners.includes('v3-client.js'), true, 'v3-client.js copy mentions the adapter without importing it');
        assert.equal(adapterImporters.includes('v3-client.js'), false);
        assert.deepEqual(pureCoreImporters.evidenceGate, ['lifecycleEvidenceAdapter.js', 'v7QualificationWiring.js'],
          'evidenceGate is imported only by its adapter and the approved wiring module');
        for (const name of ['verificationDossier', 'faultLab', 'permissionRehearsal', 'ownerReadinessReport']) {
          assert.deepEqual(pureCoreImporters[name], ['v7QualificationWiring.js'],
            `${name} must be imported only by the approved v7QualificationWiring module`);
        }
        assert.deepEqual(wiringModuleImporters, ['app.js', 'ownerReadinessDiagnostics.js']);
        assert.equal(wiringRouteRegistrations, 1, 'app.js must register the qualification evidence route exactly once');
        assert.equal(runtimeAppSource.includes("from './v7QualificationWiring.js'"), true);
        assert.equal(runtimeAppSource.includes('registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });'), true);
        assert.equal(wiringSource.includes('evaluateLifecycleEvidenceGate'), true, 'the wiring module must call the adapter evaluator');
        assert.equal(adapterSource.includes('evidenceGate.js'), true, 'the adapter itself imports evidenceGate');

        // Live proof that the wiring module is actually reached by this runtime
        // (not just imported): the owner-only, read-only status route answers.
        // This fresh synthetic DB persists no lifecycle runs, qualification
        // plans, dossier/rehearsal/faultLab bundles, so every core is honestly
        // listed as not_run / wired=false and no pass may be claimed.
        const qualEvidence = await api(base, 'GET', '/api/v1/v7/qualification/evidence', { cookie: ownerCookie });
        assert.equal(qualEvidence.status, 200, qualEvidence.text);
        assert.equal(qualEvidence.data.readOnly, true);
        assert.equal(qualEvidence.data.autoApply, false);
        assert.equal(qualEvidence.data.route.method, 'GET');
        assert.equal(qualEvidence.data.route.path, '/api/v1/v7/qualification/evidence');
        const qualEvidenceBody = qualEvidence.data.evidence;
        const qualCoreIds = qualEvidenceBody.cores.map((c) => c.id);
        assert.deepEqual(qualCoreIds, pureModules, 'the live route must list exactly the five wired pure cores');
        const qualEvidenceGateCore = qualEvidenceBody.cores.find((c) => c.id === 'evidenceGate');
        assert.equal(qualEvidenceGateCore.via, 'lifecycleEvidenceAdapter.evaluateLifecycleEvidenceGate');
        assert.equal(qualEvidenceGateCore.wired, false, 'no lifecycle run is persisted in this fresh DB, so no gate was evaluated');
        assert.equal(qualEvidenceGateCore.status, 'not_run');
        assert.equal(qualEvidenceGateCore.evaluatedRunCount, 0);
        assert.equal(qualEvidenceBody.readOnly, true);
        assert.equal(qualEvidenceBody.autoApply, false);
        assert.notEqual(qualEvidenceBody.status, 'pass', 'an empty persisted store must never produce a qualification pass');
        assert.equal(qualEvidenceBody.status, 'not_run');
        const qualEvidenceSignedOut = await api(base, 'GET', '/api/v1/v7/qualification/evidence');
        assert.equal(qualEvidenceSignedOut.status, 401, 'qualification evidence must be owner-only (signed out 401)');
        const qualEvidenceNonOwner = await api(base, 'GET', '/api/v1/v7/qualification/evidence', { cookie: nonOwnerCookie });
        assert.equal(qualEvidenceNonOwner.status, 403, 'qualification evidence must be owner-only (non-owner 403)');
        const qualEvidenceRouteObserved = {
          ownerStatus: qualEvidence.status,
          signedOutStatus: qualEvidenceSignedOut.status,
          nonOwnerStatus: qualEvidenceNonOwner.status,
          schema: qualEvidence.data.schema ?? null,
          readOnly: qualEvidence.data.readOnly,
          autoApply: qualEvidence.data.autoApply,
          evidenceStatus: qualEvidenceBody.status,
          evidenceStatusReasons: qualEvidenceBody.statusReasons,
          coreIds: qualCoreIds,
          evidenceGate: {
            wired: qualEvidenceGateCore.wired,
            status: qualEvidenceGateCore.status,
            via: qualEvidenceGateCore.via,
            evaluatedRunCount: qualEvidenceGateCore.evaluatedRunCount,
            passingRunCount: qualEvidenceGateCore.passingRunCount,
          },
        };
        evidence.checks.qualificationCoresWiredOnlyThroughApprovedReadOnlyRoute = true;
        evidence.pureModules = {
          runtimeSourceScan: {
            filesScanned: runtimeSrcFiles.map((f) => `apps/local-runtime/src/${f}`),
            directImportersAmongLegacyRuntimeFiles: imports,
            pureCoreImporters,
            adapterImporters,
            adapterTextMentioners: adapterMentioners,
            wiringModuleImporters,
            wiringRouteRegistrations,
            adapterImportsEvidenceGate: true,
            approvedRoute: 'GET /api/v1/v7/qualification/evidence',
          },
          liveRoute: qualEvidenceRouteObserved,
          promiseSizes: {
            evidenceGateDomains: EVIDENCE_GATE_DOMAINS.length,
            evidenceGateBindingFields: EVIDENCE_GATE_BINDING_FIELDS.length,
            evidenceGateVerdicts: EVIDENCE_GATE_VERDICTS,
            verificationDossierAreas: VERIFICATION_DOSSIER_AREAS.length,
            verificationDossierVerdicts: VERIFICATION_DOSSIER_VERDICTS,
            faultLabScenarios: FAULT_LAB_SCENARIO_IDS.length,
            faultLabInvariants: FAULT_LAB_INVARIANT_IDS.length,
            faultLabCriticalCriteria: getFaultLabCatalog().scenarios.reduce((n, scenario) => n + scenario.criteria.length, 0),
            permissionRehearsalScenarios: PERMISSION_REHEARSAL_SCENARIO_IDS.length,
            ownerReadinessVerdicts: OWNER_READINESS_VERDICTS,
          },
        };
        record('qualification-evidence-wired', 'SW-357/F2 source-scan gap is closed: lifecycleEvidenceAdapter and the five pure cores are imported only by the approved v7QualificationWiring.js (loaded by app.js, route registered once). The live owner-only read-only GET /api/v1/v7/qualification/evidence returns all five cores; with no persisted lifecycle run the evidenceGate core is wired=false/not_run and the bundle status is not_run, never pass; signed-out 401, non-owner 403.', qualEvidenceRouteObserved);
        evidence.findings.push({
          id: 'SW-357/F2', severity: 'medium', status: 'WIRED_READ_ONLY (source-scan gap closed; no qualification verdict from this journey)',
          title: 'SW-357/F2 source-scan gap closed: the pure qualification cores are wired read-only behind the owner-only GET /api/v1/v7/qualification/evidence; this synthetic journey still produces no qualification verdict',
          actual: 'A static import-specifier scan of every runtime src file finds lifecycleEvidenceAdapter imported only by v7QualificationWiring.js; evidenceGate only by lifecycleEvidenceAdapter.js and v7QualificationWiring.js; verificationDossier, faultLab, permissionRehearsal and ownerReadinessReport only by v7QualificationWiring.js; v3-client.js mentions the adapter in copy only (not an import). app.js imports v7QualificationWiring.js and registers the route once. Live owner GET /api/v1/v7/qualification/evidence is 200 readOnly/autoApply=false with all five cores listed and evidenceGate via lifecycleEvidenceAdapter.evaluateLifecycleEvidenceGate; with zero persisted lifecycle runs the evidenceGate core is wired=false/status=not_run and bundle status=not_run (not pass); signed-out 401, non-owner 403. This journey produced HTTP receipts only: no sealed plan, bound evidence, independent review/attestation, negative control or dossier report.',
          expected: 'evidenceGate: stated gate is pass only with sealed predeclaration, exact candidate binding, independent review and mandatory negative controls; verificationDossier: GO/LIMITED/NO-GO needs candidate hash-bound evidence + independent attestations across 10 areas.',
          remedy: 'Keep the qualification evidence wiring read-only and owner-only and keep absent persisted inputs not_run (never invent facts or claim pass). The lifecycle run -> adapter -> evidenceGate evaluation path is covered separately by v10-qa01-qualification-evidence-wiring.test.js; this journey still does not produce a qualification verdict. Keep QA-01/R04/R05/R07 and release status Deferred/LIMITED until independent validation on the exact candidate.',
          evidence: 'source scan + pureModules.liveRoute',
        });

        // --- 11. actual vs promised table ------------------------------------
        evidence.actualVsPromised = [
          {
            area: 'Owner + non-owner identities via loopback IdP over real HTTP',
            promisedBy: 'V6.4 auth runtime (existing)',
            promised: 'OAuth start -> loopback IdP -> callback -> HttpOnly/SameSite session; signed-in role checks; owner-only help; non-owner fail closed.',
            actual: 'Verified: owner is isInstanceOwner=true via OAuth callback; second account isInstanceOwner=false in own org; 10 owner-resource mutations/reads were 403/404 with state counts unchanged; signed-out=401; help search owner 200/non-owner 403.',
            verdict: 'MATCHES (synthetic loopback only)',
          },
          {
            area: 'Workspace/project bootstrap with facade OFF',
            promisedBy: 'V7.1 P0-02 boundary facade default-off',
            promised: 'Default OFF path unchanged; ownership-scoped workspace + project creation.',
            actual: 'Verified: boundary.status enabled=false; POST /workspaces 201; POST /projects 201 from a temp synthetic git repo; repository recorded.',
            verdict: 'MATCHES',
          },
          {
            area: 'Facade ON on a fresh DB — workspace_create bootstrap',
            promisedBy: 'Boundary facade workspace_create sink + w346 documented gap',
            promised: 'When SHALL_V7_BOUNDARY_FACADE=1, sink gates workspace_create.',
            actual: 'REPRODUCED: fresh DB, after signed-in default workspace/org, POST /api/v1/workspaces -> 403 project_missing (no project exists yet). POST /api/v1/projects is intentionally not gated and succeeds in the bootstrap default workspace (201); a second POST /workspaces then succeeds (201).',
            verdict: 'GAP (SW-357/F1, high)',
          },
          {
            area: 'Facade ON after reopening the same DB (project exists)',
            promisedBy: 'Boundary facade',
            promised: 'Facade status active; workspace/project creation gated through policy/spending/egress.',
            actual: 'Verified: boundary.status enabled=true flagEnabled=true policy/spending/egress=true; prior workspace/project persisted; POST /workspaces 201 after project exists (bootstrap.created=false on reopen).',
            verdict: 'MATCHES after a project exists',
          },
          {
            area: 'Queued prompt preservation under emergency pause',
            promisedBy: 'EmergencyControlService pause_workspace + SQLite dispatch triggers',
            promised: 'Queued work preserved; new claims blocked until explicit resume; effects/receipts.',
            actual: 'Verified: prompt remains queued, prompt.blockedReasons shows dispatch_frozen (pause_workspace), SQLite UPDATE queued->running throws "emergency dispatch frozen", goal activate is 400 "emergency goal dispatch frozen"; resume returns status=resumed; rolled-back claim then succeeds.',
            verdict: 'MATCHES (one pause path only)',
          },
          {
            area: 'Manual approval proposal',
            promisedBy: 'V6 manual permission engine',
            promised: 'Approve once permits one state-changing run; no automatic approval/paid fallback.',
            actual: 'Verified: create execute prompt permissionMode=manual -> waiting + approvalRequired + proposalId; pending proposal read; owner approve_once -> approved and promptStatus=queued; audit created+approved; one approval event; no run executed (scheduler off).',
            verdict: 'MATCHES (synthetic, no dispatch)',
          },
          {
            area: 'R05 controlled-failure catalog (faultLab)',
            promisedBy: 'packages/shall-product/src/faultLab.js (pure)',
            promised: '9 scenarios × 31 critical invariants (process loss, network, disk, timeout, exhaustion, duplicates, stalled tool, partial backup, concurrent pause), each with a negative control.',
            actual: 'Only the pause_workspace barrier path was exercised. No process kill, network partition, disk pressure, worker timeout, model exhaustion, duplicate event, stalled tool or partial-backup fault was injected; no faultLab plan/negative-control/report exists. faultLab is wired read-only in v7QualificationWiring.js, but this journey persisted no v7.qualification.faultLab.v1 bundle, so the live qualification evidence route lists it not_run/wired=false.',
            verdict: 'GAP — not auto-run; R05 NOT COMPLETE',
          },
          {
            area: 'QA-01 / P0-08 evidence gate',
            promisedBy: 'packages/shall-product/src/evidenceGate.js + lifecycleEvidenceAdapter.js (pure)',
            promised: 'Sealed predeclaration, exact candidate binding across 7 fields, independent review, mandatory negative controls, pass only with zero blockers; verdicts pass|blocked.',
            actual: 'The adapter -> evidenceGate path is wired read-only via v7QualificationWiring.js and GET /api/v1/v7/qualification/evidence. This fresh DB persists zero lifecycle runs, so the live route lists evidenceGate wired=false/status=not_run and produces no gate plan/evidence/review/report. No QA-01 pass claim.',
            verdict: 'WIRED READ-ONLY — no run evaluated here; no QA-01 pass claim',
          },
          {
            area: 'R07 independent verification dossier',
            promisedBy: 'packages/shall-product/src/verificationDossier.js (pure)',
            promised: '10 areas, candidate build/hash binding, independent attestations, prior-finding rechecks; NO-GO|LIMITED|GO for a scope.',
            actual: 'verificationDossier is wired read-only by v7QualificationWiring.js; this journey persisted no v7.qualification.dossier.v1 bundle, so the live route lists it not_run/wired=false. No dossier plan, evaluation, attestation or candidate hash binding exists in this journey. No independent review occurred in this workstream (independent validation by one worker only).',
            verdict: 'WIRED READ-ONLY, no persisted bundle — no R07 verdict; R07 remains Deferred',
          },
          {
            area: 'R04 permission rehearsal',
            promisedBy: 'packages/shall-product/src/permissionRehearsal.js (pure)',
            promised: '68-scenario matrix, live evidence + scoped timed authorization + receipts + detected negative controls; pending/blocked never pass.',
            actual: 'permissionRehearsal is wired read-only by v7QualificationWiring.js; this journey persisted no v7.qualification.permissionRehearsal.v1 bundle, so the live route lists it not_run/wired=false. One synthetic owner approve_once proposal was exercised; no permissionRehearsal plan/authorization/report or negative-control matrix exists.',
            verdict: 'WIRED READ-ONLY, no persisted bundle — not a live rehearsal',
          },
          {
            area: 'Owner readiness report / unattended readiness',
            promisedBy: 'ownerReadinessReport.js (pure) + /api/v1/v7/readiness',
            promised: 'Readiness only from verified facts; unknown stays pending; unattended needs required controls.',
            actual: 'v7 readiness reports supervisedReady=true, unattendedAllowed=false, reasonCode=required_controls_disabled with all enforcement flags disabled. No ownerReadinessReport composed by /readiness; ownerReadinessReport is wired read-only in v7QualificationWiring.js, but this journey persisted no v7.qualification.state.v1 plan, so the qualification evidence route lists it not_run/wired=false.',
            verdict: 'LIMITED — supervised synthetic only',
          },
          {
            area: 'Help Center search/content',
            promisedBy: 'V10 help runtime (owner-only, read-only)',
            promised: 'Offline read-only help search/index; unreviewed coverage stays red.',
            actual: 'Owner search "restore backup" returns results and an article renders; status says readOnly/noAction/writes=false/network=false but reviewed=false, coverageStatus=red, releaseReady=false. Non-owner 403, signed-out 401.',
            verdict: 'MATCHES for access/function; content NOT review-ready',
          },
        ];

        // --- 12. OFF -> ON reopen of the SAME DB (projects exist) -------------
        await stopServer(server);
        resources.servers = resources.servers.filter((s) => s !== server);
        cleanupTally.servers += 1;
        await idp.close();
        resources.idps = resources.idps.filter((i) => i !== idp);
        cleanupTally.idps += 1;
        runtime.db.close();
        resources.runtimes = resources.runtimes.filter((r) => r !== runtime);
        cleanupTally.databases += 1;

        process.env.SHALL_V7_BOUNDARY_FACADE = '1';
        const reopenPort = await reserveLoopbackPort();
        const reopenBase = `http://127.0.0.1:${reopenPort}`;
        const reopenRuntime = createApp({
          dbPath, dataDir, autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        });
        resources.runtimes.push(reopenRuntime);
        const { serve: serveReopen } = await import('@hono/node-server');
        const reopenServer = serveReopen({ fetch: reopenRuntime.app.fetch, port: reopenPort, hostname: '127.0.0.1' });
        await once(reopenServer, 'listening');
        resources.servers.push(reopenServer);

        const reopenBoundary = await api(reopenBase, 'GET', '/api/v1/v7/boundary/status', { cookie: ownerCookie });
        assert.equal(reopenBoundary.status, 200, reopenBoundary.text);
        assert.equal(reopenBoundary.data.enabled, true);
        assert.equal(reopenBoundary.data.flagEnabled, true);
        assert.equal(reopenBoundary.data.policy, true);
        assert.equal(reopenBoundary.data.spending, true);
        assert.equal(reopenBoundary.data.egress, true);
        assert.equal(reopenRuntime.bootstrap.created, false, 'reopening the same DB must not re-bootstrap the owner');

        const reopenWorkspace = await api(reopenBase, 'GET', `/api/v1/workspaces/${workspaceId}`, { cookie: ownerCookie });
        assert.equal(reopenWorkspace.status, 200);
        assert.equal(reopenWorkspace.data.workspace.name, 'W357 Synthetic Workspace');
        const reopenProjects = await api(reopenBase, 'GET', `/api/v1/projects?workspaceId=${workspaceId}`, { cookie: ownerCookie });
        assert.equal(reopenProjects.status, 200);
        assert.equal(reopenProjects.data.projects.some((p) => p.id === projectId), true);
        const reopenDefaultProjects = await api(reopenBase, 'GET', `/api/v1/projects?workspaceId=${defaultWorkspaceId}`, { cookie: ownerCookie });
        assert.equal(reopenDefaultProjects.status, 200);
        assert.equal(reopenDefaultProjects.data.projects.some((p) => p.id === defaultProjectOffId), true);

        const reopenWsCreate = await api(reopenBase, 'POST', '/api/v1/workspaces', {
          cookie: ownerCookie, body: { organizationId: ownerOrgId, name: 'W357 ON Reopened Workspace' },
        });
        // On base 3a7e7bd bootstrap.created=false on reopen, so
        // bootstrap.workspaceId is absent and the sink gets
        // defaultWorkspaceId=undefined: even with projects present in the
        // bootstrap default workspace, workspace_create still fails closed
        // project_missing. This is facet (b) of SW-357/F1.
        let reopenFacet = {
          bootstrapCreated: reopenRuntime.bootstrap.created,
          bootstrapWorkspaceIdPresent: Boolean(reopenRuntime.bootstrap.workspaceId),
          factoryBootstrapWorkspaceId: reopenRuntime.bootstrap.workspaceId ?? null,
          priorProjectsInDefaultWorkspace: true,
          priorProjectsInNonDefaultWorkspace: true,
          workspaceCreateStatus: reopenWsCreate.status,
          workspaceCreateCode: reopenWsCreate.data?.code ?? null,
          boundaryKind: reopenWsCreate.data?.executionBoundary?.kind ?? null,
          gapReproduced: reopenWsCreate.status === 403 && reopenWsCreate.data?.code === 'project_missing',
        };
        assert.ok(reopenWsCreate.status === 201 || reopenFacet.gapReproduced,
          `unexpected reopened facade ON workspace_create status ${reopenWsCreate.status}: ${reopenWsCreate.text}`);
        if (reopenFacet.gapReproduced) {
          assert.equal(reopenWsCreate.data?.executionBoundary?.allowed, false);
          assert.equal(reopenWsCreate.data?.executionBoundary?.kind, 'workspace_create');
        }
        let reopenProject = null;
        if (reopenWsCreate.status === 201) {
          reopenProject = await api(reopenBase, 'POST', '/api/v1/projects', {
            cookie: ownerCookie, body: { name: 'W357 ON Reopened Project', workspaceId: reopenWsCreate.data.workspace.id, kind: 'greenfield' },
          });
          assert.equal(reopenProject.status, 201, reopenProject.text);
        }

        evidence.facade.onReopened = {
          enabled: reopenBoundary.data.enabled, flagEnabled: reopenBoundary.data.flagEnabled,
          policy: reopenBoundary.data.policy, spending: reopenBoundary.data.spending, egress: reopenBoundary.data.egress,
          bootstrapCreated: reopenRuntime.bootstrap.created,
          bootstrapWorkspaceIdPresent: Boolean(reopenRuntime.bootstrap.workspaceId),
          bootstrapWorkspaceIdOnReopen: reopenFacet.factoryBootstrapWorkspaceId,
          priorWorkspaceReadable: true, priorProjectReadable: true,
          priorProjectsInDefaultWorkspaceReadable: true,
          workspaceCreateStatus: reopenWsCreate.status,
          workspaceCreateCode: reopenFacet.workspaceCreateCode,
          projectCreateStatus: reopenProject?.status ?? null,
          gapReproduced: reopenFacet.gapReproduced,
          gapFacet: 'bootstrap.created=false on reopen => bootstrap.workspaceId absent => sink defaultWorkspaceId undefined => workspace_create 403 project_missing even though projects exist',
        };
        evidence.checks.facadeOnReopenedActivatedAndDataPersisted = reopenBoundary.data.enabled === true
          && reopenWorkspace.status === 200 && reopenProjects.status === 200 && reopenDefaultProjects.status === 200;
        evidence.checks.facadeOnReopenedGapReproduced = reopenFacet.gapReproduced;
        if (!reopenFacet.gapReproduced && reopenWsCreate.status === 201) {
          evidence.checks.facadeOnReopenedGapFixedInBase = true;
        }
        evidence.facade.onReopened.gapFacet = reopenFacet.gapReproduced
          ? evidence.facade.onReopened.gapFacet
          : null;
        record('facade-on-reopened', reopenFacet.gapReproduced
          ? 'Reopened the same temp DB with SHALL_V7_BOUNDARY_FACADE=1: facade enabled (policy/spending/egress true), prior workspace/projects persisted, bootstrap.created=false; workspace_create still 403 project_missing because bootstrap.workspaceId is absent on reopen (facet of SW-357/F1).'
          : 'Reopened the same temp DB with SHALL_V7_BOUNDARY_FACADE=1: facade enabled (policy/spending/egress true), prior workspace/projects persisted, bootstrap.created=false; workspace_create returned 201 and project create 201 — the reopened facet of SW-357/F1 is fixed by SW-355 on this base.', {
          enabled: true, priorDataPersisted: true, workspaceCreateStatus: reopenWsCreate.status,
          workspaceCreateCode: reopenFacet.workspaceCreateCode,
          bootstrapCreated: reopenRuntime.bootstrap.created,
          bootstrapWorkspaceIdPresent: Boolean(reopenRuntime.bootstrap.workspaceId),
          gapReproduced: reopenFacet.gapReproduced,
        });

        await stopServer(reopenServer);
        resources.servers = resources.servers.filter((s) => s !== reopenServer);
        cleanupTally.servers += 1;
        reopenRuntime.db.close();
        resources.runtimes = resources.runtimes.filter((r) => r !== reopenRuntime);
        cleanupTally.databases += 1;

        // --- 13. FRESH DB with facade ON: reproduce the bootstrap gap ---------
        const onRoot = mkdtempSync(join(tmpdir(), 'shall-w357-journey-on-'));
        resources.dirs.push(onRoot);
        const onDataDir = join(onRoot, 'data');
        mkdirSync(onDataDir, { recursive: true });
        const onDbPath = join(onRoot, 'journey-on.sqlite');
        const onPort = await reserveLoopbackPort();
        const onBase = `http://127.0.0.1:${onPort}`;
        const onRedirectUri = `${onBase}/api/v1/auth/google/callback`;
        process.env.SHALL_GOOGLE_REDIRECT_URI = onRedirectUri;
        const onIdp = await startIdp({ port: onPort, redirectUri: onRedirectUri });
        resources.idps.push(onIdp);
        const onRuntime = createApp({
          dbPath: onDbPath, dataDir: onDataDir, autoStartScheduler: false, authTestIdp: onIdp,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        });
        resources.runtimes.push(onRuntime);
        const { serve: serveOn } = await import('@hono/node-server');
        const onServer = serveOn({ fetch: onRuntime.app.fetch, port: onPort, hostname: '127.0.0.1' });
        await once(onServer, 'listening');
        resources.servers.push(onServer);

        await linkIdentity(onRuntime, { subject: OWNER.sub, key: 'w357-owner-link-on' });
        const onSignIn = await signInThroughIdp(onBase, { testUser: 0 });
        sensitive.tokens.push(onSignIn.sessionToken);
        sensitive.bindingValues.push(onSignIn.bindingValue);
        const onCookie = onSignIn.cookie;
        const onMe = await api(onBase, 'GET', '/api/v1/auth/me', { cookie: onCookie });
        assert.equal(onMe.status, 200);
        assert.equal(onMe.data.isInstanceOwner, true);
        const onWorkspaces = await api(onBase, 'GET', '/api/v1/workspaces', { cookie: onCookie });
        assert.equal(onWorkspaces.status, 200);
        assert.equal(onWorkspaces.data.workspaces.some((w) => w.isDefault === true && w.id === onRuntime.bootstrap.workspaceId), true,
          'fresh DB with facade ON must still expose the bootstrap default workspace');

        const onBoundary = await api(onBase, 'GET', '/api/v1/v7/boundary/status', { cookie: onCookie });
        assert.equal(onBoundary.status, 200, onBoundary.text);
        assert.equal(onBoundary.data.enabled, true);
        assert.equal(onBoundary.data.flagEnabled, true);

        const onFreshWorkspace = await api(onBase, 'POST', '/api/v1/workspaces', {
          cookie: onCookie,
          body: { organizationId: onRuntime.bootstrap.orgId, name: 'W357 Facade-On Fresh Workspace' },
        });
        // Current base 3a7e7bd (pre-w355 fix): 403 project_missing with zero
        // projects in the DB. If a future base fixes it, a 201 is equally
        // accepted by this independent validation and recorded as fixed.
        assert.ok(onFreshWorkspace.status === 403 || onFreshWorkspace.status === 201,
          `unexpected facade ON fresh workspace_create status ${onFreshWorkspace.status}: ${onFreshWorkspace.text}`);
        let freshWorkspaceGapReproduced = false;
        if (onFreshWorkspace.status === 403) {
          freshWorkspaceGapReproduced = onFreshWorkspace.data?.code === 'project_missing';
          assert.equal(onFreshWorkspace.data?.code, 'project_missing');
          assert.equal(onFreshWorkspace.data?.executionBoundary?.allowed, false);
          assert.equal(onFreshWorkspace.data?.executionBoundary?.kind, 'workspace_create');
        }
        if (freshWorkspaceGapReproduced || reopenFacet.gapReproduced) {
          evidence.findings.unshift({
            id: 'SW-357/F1', severity: 'high',
            status: 'OPEN (reproduced on base 3a7e7bd)',
            title: 'SHALL_V7_BOUNDARY_FACADE=1: workspace_create fails closed 403 project_missing on a fresh DB (no project yet) and after reopening the same DB (bootstrap.workspaceId is absent on reopen); the ungated POST /api/v1/projects is the bootstrap escape',
            actual: [
              'Facet (a) fresh DB: signed-in owner, bootstrap default workspace/org present, zero projects: POST /api/v1/workspaces {organizationId,name} -> 403 {code:project_missing, executionBoundary.kind:workspace_create, allowed:false}.',
              'The sink (boundarySinks.gate) resolves projectId from an existing project in defaultWorkspaceId=bootstrap.workspaceId; with zero projects evaluationProjectId=null and executionPolicy adds project_missing for this non-govern category.',
              'POST /api/v1/projects is intentionally not gated: creating a project in the bootstrap default workspace -> 201; retrying POST /api/v1/workspaces then -> 201 (workaround works).',
              'Facet (b) reopening the same DB with the facade ON: bootstrap.created=false on reopen, so bootstrap.workspaceId is absent, the sink gets defaultWorkspaceId=undefined, and POST /api/v1/workspaces still -> 403 project_missing even though projects exist in both the bootstrap default workspace and a named workspace.',
            ].join(' '),
            expected: 'Facade ON must permit the bootstrap owner to create a workspace on a fresh instance and after restart (or classify workspace_create as govern) without depending on a project that cannot exist yet or on in-memory bootstrap ids that vanish on reopen.',
            remedy: 'w355/owning worker: give workspace_create a valid project/govern scope (e.g. pass a resolved project or the persisted default workspace, or classify workspace bootstrap as govern) and persist/resolve the default workspace across restart; add fresh-DB and reopen facade-ON regression tests. Interim documented workaround: while facade is ON, first POST /api/v1/projects into the bootstrap default workspace (ungated), then create workspaces; on reopen this workaround still fails, so restart with the flag OFF to bootstrap or wait for the fix. Keep the flag default OFF until fixed. Do not wait for w355 in this validation.',
            evidence: 'facade.onFresh + facade.onReopened',
            observed: {
              fresh: {
                status: onFreshWorkspace.status, code: onFreshWorkspace.data?.code ?? null,
                boundaryKind: onFreshWorkspace.data?.executionBoundary?.kind ?? null,
                boundaryDecision: onFreshWorkspace.data?.executionBoundary?.decision ?? null,
                gapReproduced: freshWorkspaceGapReproduced,
              },
              reopened: reopenFacet,
            },
          });
        }

        const onDefaultProject = await api(onBase, 'POST', '/api/v1/projects', {
          cookie: onCookie,
          body: { name: 'W357 ON Bootstrap Default-workspace Project', workspaceId: onRuntime.bootstrap.workspaceId, kind: 'greenfield' },
        });
        assert.equal(onDefaultProject.status, 201, onDefaultProject.text);
        const onWorkspaceAfterProject = await api(onBase, 'POST', '/api/v1/workspaces', {
          cookie: onCookie,
          body: { organizationId: onRuntime.bootstrap.orgId, name: 'W357 Facade-On Workspace After Project' },
        });
        assert.equal(onWorkspaceAfterProject.status, 201, onWorkspaceAfterProject.text);
        const onProjectAfterWorkspace = await api(onBase, 'POST', '/api/v1/projects', {
          cookie: onCookie,
          body: { name: 'W357 ON Project After Workspace', workspaceId: onWorkspaceAfterProject.data.workspace.id, kind: 'greenfield' },
        });
        assert.equal(onProjectAfterWorkspace.status, 201, onProjectAfterWorkspace.text);

        evidence.facade.onFresh = {
          enabled: onBoundary.data.enabled, flagEnabled: onBoundary.data.flagEnabled,
          policy: onBoundary.data.policy, spending: onBoundary.data.spending, egress: onBoundary.data.egress,
          signedInOwner: true, defaultWorkspacePresent: true, bootstrapCreated: onRuntime.bootstrap.created,
          workspaceCreateWithZeroProjects: {
            status: onFreshWorkspace.status, code: onFreshWorkspace.data?.code ?? null,
            boundaryKind: onFreshWorkspace.data?.executionBoundary?.kind ?? null,
            boundaryDecision: onFreshWorkspace.data?.executionBoundary?.decision ?? null,
            gapReproduced: freshWorkspaceGapReproduced,
          },
          projectCreateUngatedInDefaultWorkspace: {
            status: onDefaultProject.status, projectId: onDefaultProject.data.project.id,
          },
          workspaceCreateAfterDefaultProject: {
            status: onWorkspaceAfterProject.status, workspaceId: onWorkspaceAfterProject.data.workspace.id,
          },
          projectCreateAfterWorkspace: {
            status: onProjectAfterWorkspace.status, projectId: onProjectAfterWorkspace.data.project.id,
          },
        };
        evidence.checks.facadeOnFreshWorkspaceActive = onBoundary.data.enabled === true;
        evidence.checks.facadeOnFreshGapReproduced = freshWorkspaceGapReproduced;
        if (!freshWorkspaceGapReproduced && onFreshWorkspace.status === 201) {
          evidence.checks.facadeOnFreshGapFixedInBase = true;
        }
        record('facade-on-fresh', freshWorkspaceGapReproduced
          ? 'Fresh temp DB with SHALL_V7_BOUNDARY_FACADE=1 + loopback IdP sign-in: boundary enabled; default workspace exists; first workspace_create 403 project_missing (gap); ungated default-workspace project create 201; then workspace create 201 and project create 201.'
          : 'Fresh temp DB with SHALL_V7_BOUNDARY_FACADE=1 + loopback IdP sign-in: boundary enabled; default workspace exists; first workspace_create with zero projects returned 201 — the fresh facet of SW-357/F1 is fixed by SW-355 on this base; project/workspace creates after that also 201.', {
          firstWorkspaceCreate: onFreshWorkspace.status,
          firstWorkspaceCreateCode: onFreshWorkspace.data?.code ?? null,
          defaultWorkspaceProjectCreate: onDefaultProject.status,
          workspaceCreateAfterProject: onWorkspaceAfterProject.status,
          gapReproduced: freshWorkspaceGapReproduced,
        });

        // Section 11 is filled before the facade-ON observations exist; record
        // here whether the SW-357/F1 gap reproduced or the SW-355 fix holds.
        const facadeFreshRow = evidence.actualVsPromised.find((r) => r.area === 'Facade ON on a fresh DB — workspace_create bootstrap');
        facadeFreshRow.actual = freshWorkspaceGapReproduced
          ? 'REPRODUCED: fresh DB, after signed-in default workspace/org, POST /api/v1/workspaces -> 403 project_missing (no project exists yet). POST /api/v1/projects is intentionally not gated and succeeds in the bootstrap default workspace (201); a second POST /workspaces then succeeds (201).'
          : `FIXED on this base: fresh DB, signed-in default workspace/org, zero projects: POST /api/v1/workspaces -> ${onFreshWorkspace.status}; then POST /api/v1/projects -> ${onDefaultProject.status}, POST /api/v1/workspaces -> ${onWorkspaceAfterProject.status}, POST /api/v1/projects -> ${onProjectAfterWorkspace.status}; no 403 project_missing and no SW-357/F1 finding.`;
        facadeFreshRow.verdict = freshWorkspaceGapReproduced
          ? 'GAP (SW-357/F1, high)'
          : 'FIXED (SW-355/w355) — workspace_create 201 with zero projects';
        const facadeReopenRow = evidence.actualVsPromised.find((r) => r.area === 'Facade ON after reopening the same DB (project exists)');
        facadeReopenRow.actual = reopenFacet.gapReproduced
          ? 'REPRODUCED: reopened the same DB with SHALL_V7_BOUNDARY_FACADE=1, bootstrap.created=false and bootstrap.workspaceId absent; POST /api/v1/workspaces -> 403 project_missing even though projects exist in the bootstrap default workspace.'
          : `FIXED on this base: reopened the same DB with SHALL_V7_BOUNDARY_FACADE=1; boundary.status enabled=true flagEnabled=true policy/spending/egress=true; prior workspace/project persisted; bootstrap.created=false; POST /api/v1/workspaces -> ${reopenWsCreate.status} and POST /api/v1/projects -> ${reopenProject?.status ?? 'n/a'} without needing a pre-existing project in the new workspace.`;
        facadeReopenRow.verdict = reopenFacet.gapReproduced
          ? 'GAP (SW-357/F1 reopened facet, high)'
          : 'MATCHES after reopen (SW-357/F1 reopen facet fixed by SW-355)';

        // Final DB secret scan also covers the facade-ON DB.
        assert.deepEqual(scanAllTablesFor(onRuntime.db, onSignIn.sessionToken), []);
        assert.deepEqual(scanAllTablesFor(onRuntime.db, CLIENT_SECRET), []);

        await stopServer(onServer);
        resources.servers = resources.servers.filter((s) => s !== onServer);
        cleanupTally.servers += 1;
        await onIdp.close();
        resources.idps = resources.idps.filter((i) => i !== onIdp);
        cleanupTally.idps += 1;
        onRuntime.db.close();
        resources.runtimes = resources.runtimes.filter((r) => r !== onRuntime);
        cleanupTally.databases += 1;

        // --- 14. evidence self-scan for secrets ------------------------------
        const partial = JSON.stringify(evidence);
        for (const token of sensitive.tokens) {
          assert.equal(partial.includes(token), false, 'the evidence object must never contain a raw session token');
        }
        for (const binding of sensitive.bindingValues) {
          assert.equal(partial.includes(binding), false, 'the evidence object must never contain an auth binding value');
        }
        assert.equal(partial.includes(CLIENT_SECRET), false, 'the evidence object must never contain the test client secret');
        evidence.secretChecks.sessionTokensInEvidence = 0;
        evidence.secretChecks.clientSecretInEvidence = false;
        evidence.checks.evidenceContainsNoSecrets = true;

        ok = true;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        evidence.cleanup = {
          ...evidence.cleanup,
          serversStopped: cleanupTally.servers,
          idpsClosed: cleanupTally.idps,
          databasesClosed: cleanupTally.databases,
          tempDirsRemoved: 0,
        };
        for (const s of resources.servers) { await stopServer(s); evidence.cleanup.serversStopped += 1; }
        for (const i of resources.idps) { try { await i.close(); } catch { /* already closed */ } evidence.cleanup.idpsClosed += 1; }
        for (const r of resources.runtimes) { try { r.db.close(); } catch { /* already closed */ } evidence.cleanup.databasesClosed += 1; }
        for (const d of resources.dirs) {
          try { rmSync(d, { recursive: true, force: true }); evidence.cleanup.tempDirsRemoved += 1; } catch { /* best effort */ }
        }
      }
    });

    if (failure === null) {
      // SW-357/F1 was fixed by SW-355 on this base. Either outcome is valid,
      // but it must be recorded consistently: reproduced => finding present;
      // fixed => both workspace_create paths returned 201 and no finding.
      const f1Finding = evidence.findings.find((f) => f.id === 'SW-357/F1');
      const f1Reproduced = evidence.checks.facadeOnFreshGapReproduced === true
        || evidence.checks.facadeOnReopenedGapReproduced === true;
      if (f1Reproduced) {
        assert.ok(f1Finding, 'a reproduced SW-357/F1 gap must be recorded as a finding');
      } else {
        assert.equal(f1Finding, undefined, 'no SW-357/F1 finding is recorded when the gap is not reproduced');
        assert.equal(evidence.checks.facadeOnFreshGapFixedInBase, true);
        assert.equal(evidence.checks.facadeOnReopenedGapFixedInBase, true);
        assert.equal(evidence.facade.onFresh.workspaceCreateWithZeroProjects.status, 201);
        assert.equal(evidence.facade.onReopened.workspaceCreateStatus, 201);
      }
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    evidence.finishedAt = new Date().toISOString();
    evidence.ok = ok;
    evidence.verdict = ok
      ? 'PASS WITH OPEN FINDINGS — synthetic-only journey executed over real loopback HTTP; NOT a release qualification'
      : `FAILED — ${failure?.message ?? 'unknown error'}`;
    evidence.limits = [
      'Synthetic-only, independent validation on base 3a7e7bd: one temp SQLite DB, temp dataDir, temp synthetic git repo, loopback test IdP; no real Google, provider/model call, paid call, network or real owner data.',
      'autoStartScheduler=false and no model/provider worker: queued prompts never dispatch. The "claim allowed after resume" proof is a rolled-back SQLite transaction, not a real execution.',
      'No browser/Playwright/UI run (the opt-in journey is HTTP/API-only); UI wiring is covered by other suites.',
      'R05 controlled-failure catalogue (faultLab: 9 scenarios × 31 invariants/negative controls) is only exercised for pause_workspace + queue preserved + barrier + resume; process loss, network, disk, timeout, model exhaustion, duplicate events, stalled tool, partial backup, concurrent pause/cancel/steer are NOT injected here.',
      'R04 permission rehearsal: only one owner approve_once manual proposal; not the 68-scenario live matrix and no negative controls.',
      'QA-01 evidenceGate, R07 verificationDossier, R08 ownerReadinessReport, R04 permissionRehearsal and R05 faultLab are wired read-only by v7QualificationWiring.js behind the owner-only GET /api/v1/v7/qualification/evidence; this journey persists no lifecycle runs or dossier/rehearsal/faultLab/qualification-plan bundles, so the route lists the cores not_run/wired=false and no qualification verdict, sealed plan, bound evidence, independent attestation or dossier is produced.',
      'The audit receipt "/api/v1/prompts/:id/events" is progress-scope events only (empty until a criterion is added); queue step trail was read from prompt.steps (steps_json).',
      'v7 readiness reports unattendedAllowed=false / required_controls_disabled with default-off enforcement flags. supervisedReady=true is not an unattended or release qualification.',
      'Help content status is unreviewed: reviewed=false, coverageStatus=red, releaseReady=false; search/read function only.',
      (evidence.checks.facadeOnFreshGapReproduced === true || evidence.checks.facadeOnReopenedGapReproduced === true)
        ? 'The fresh-DB/reopen facade-ON workspace_create gap (SW-357/F1) is recorded, not fixed in this base; POST /api/v1/projects is intentionally ungated and was used as the workaround.'
        : 'The fresh-DB/reopen facade-ON workspace_create gap (SW-357/F1) did not reproduce on this base: workspace_create returned 201 with zero persisted projects (fixed by SW-355/w355) and no F1 finding is recorded. POST /api/v1/projects remains intentionally ungated.',
      'Loopback IdP redirect URIs match the dynamic test ports on 127.0.0.1 only; no TLS, LAN, remote phone or production path is tested.',
    ];
    if (evidence.findings.length === 0) {
      evidence.findings.push({
        id: 'SW-357/F1', severity: 'note', status: 'NOT REPRODUCED',
        title: 'Fresh-DB facade ON workspace_create project_missing was not reproduced in this run', remedy: 'Recheck the facade sink and w346 report.',
      });
    }
    const witness = JSON.stringify(evidence);
    for (const token of sensitive.tokens) assert.equal(witness.includes(token), false);
    for (const binding of sensitive.bindingValues) assert.equal(witness.includes(binding), false);
    assert.equal(witness.includes(CLIENT_SECRET), false);
    const written = writeEvidenceFile(evidence);
    evidence.evidenceFile = written.written ? process.env[EVIDENCE_ENV] : null;
    if (written.written) {
      // The file on disk must also be secret-free and valid JSON.
      const onDisk = readFileSync(written.path, 'utf8');
      for (const token of sensitive.tokens) assert.equal(onDisk.includes(token), false);
      assert.equal(onDisk.includes(CLIENT_SECRET), false);
      JSON.parse(onDisk);
    }
    // Cleanup must have completed for the success path (recorded after finally
    // inside withEnv); assert no temp root remains for this run.
    if (ok) {
      assert.equal(evidence.cleanup.tempDirsRemoved, resources.dirs.length);
      assert.equal(evidence.cleanup.serversStopped + evidence.cleanup.databasesClosed > 0, true);
    }
  }
});
