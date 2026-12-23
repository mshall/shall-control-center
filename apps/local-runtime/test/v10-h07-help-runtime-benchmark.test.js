// V10 H07/H08 — independent loopback HTTP benchmark of the merged read-only
// help runtime (GET /api/v1/help/search).
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_HELP_API_BENCHMARK=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js
//
// SHALL_V10_HELP_API_BENCHMARK_EVIDENCE may override the evidence output path.
//
// What it does (real HTTP over a loopback port, NOT app.request in the timed
// path):
//   - creates the real local runtime with a temp SQLite file + temp dataDir;
//   - starts the gated loopback test IdP and signs the owner in through the
//     real start -> IdP authorize -> callback flow using global fetch;
//   - times the cold first help request (lazy source load + bundle/index build);
//   - evaluates all 262 merged-source queries over HTTP, 10 rounds x 262 =
//     2620 measured warm loopback requests;
//   - compares every measured HTTP result against pure helpCenter.searchHelp on
//     an independently built index (exact ordered result ids + full results JSON);
//   - checks the owner gate (401/403/200), honesty metadata, source integrity,
//     no external network (guarded global fetch + a throwing-fetch pass) and
//     no writes (DB content snapshot diff excluding session liveness).
//
// It is IN-PROCESS loopback HTTP only. It is not packaged, not a browser/UI
// measurement, not a clean-install/offline target and not an independent
// content review. Evidence is written before assertions so a missed target
// still leaves the complete observed result.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const RUN = process.env.SHALL_V10_HELP_API_BENCHMARK === '1';
const SKIP = RUN ? false : 'opt-in V10 H07/H08 runtime help HTTP benchmark: set SHALL_V10_HELP_API_BENCHMARK=1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const HELP_RUNTIME_PATH = path.join(REPO_ROOT, 'apps/local-runtime/src/helpRuntime.js');
const EVIDENCE_RAW = process.env.SHALL_V10_HELP_API_BENCHMARK_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? path.resolve(process.cwd(), EVIDENCE_RAW)
  : path.join(REPO_ROOT, 'reports/evidence/v10-h07-help-runtime-benchmark-2026-12-23.json');

const WORKER = 'w341-help-api-benchmark';
const BRANCH = 'swarm/v10-h07-help-runtime-benchmark';
const BASE_COMMIT = '7a6bd29aa311bf6c2bf0672453b65e35995673d1';
const TIMELINE = Object.freeze({ treeId: 'tree-5b69afa374319480', tasks: Object.freeze(['SW-341', 'H07', 'H08']) });

const SEARCH_LIMIT = 5;
const WARM_ROUNDS = 10;
const HEALTH_BASELINE_SAMPLES = 100;

const REQUIRED_NAMED_QUERIES = Object.freeze([
  'ازاي أوقف الوكيل؟',
  'الفرق بين ستير وكيو',
  'أرجع التعديلات إزاي؟',
  'الموبايل ضاع',
  'ليه الموديل اتغير؟',
  'restore backup',
  'revoke device',
  'queue/revision-conflict',
  'workspace/default-protected',
]);

const OWNER = Object.freeze({
  sub: 'google-sub-w341-help-runtime-benchmark-owner',
  email: 'w341-help-runtime-owner@example.invalid',
  email_verified: true,
  name: 'W341 Help Runtime Owner',
});
const NON_OWNER = Object.freeze({
  id: 'u_w341_help_runtime_nonowner',
  email: 'w341-help-runtime-nonowner@example.invalid',
  displayName: 'W341 Help Runtime Nonowner',
});
const CLIENT_ID = '1234567890-w341help.apps.googleusercontent.com';
const CLIENT_SECRET = 'w341-help-runtime-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const round4 = (value) => Math.round(value * 10_000) / 10_000;

// Nearest-rank percentile (same definition as helpCenter.benchmarkHelp).
function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil(p * sortedValues.length) - 1));
  return sortedValues[index];
}

function distribution(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    samples: sorted.length,
    minMs: round4(sorted[0] ?? 0),
    p50Ms: round4(percentile(sorted, 0.5)),
    p95Ms: round4(percentile(sorted, 0.95)),
    maxMs: round4(sorted[sorted.length - 1] ?? 0),
    meanMs: round4(sorted.length ? sum / sorted.length : 0),
  };
}

function setCookieValue(response, name) {
  const lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const line of lines) {
    const pair = line.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    if (pair.slice(0, eq).trim() !== name) continue;
    return pair.slice(eq + 1).trim();
  }
  return null;
}

function isLoopbackHostname(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
}

async function readJson(response) {
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: response.status, body, text, headers: response.headers };
}

function tableDigests(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
  const out = {};
  for (const name of tables) {
    let rows;
    try {
      rows = db.prepare(`SELECT * FROM "${String(name).replace(/"/g, '""')}"`).all();
    } catch {
      rows = [{ unreadable: true }];
    }
    const lines = rows.map((row) => JSON.stringify(row)).sort();
    out[name] = { rows: rows.length, sha256: sha256(lines.join('\n')) };
  }
  return out;
}

function changedTables(before, after) {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changed = [];
  for (const name of names) {
    if (!before[name] || !after[name] || before[name].sha256 !== after[name].sha256) {
      changed.push({
        table: name,
        before: before[name] ?? null,
        after: after[name] ?? null,
      });
    }
  }
  return changed;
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

test('V10 H07/H08 runtime help HTTP benchmark — real loopback HTTP + loopback IdP owner session, temp SQLite/dataDir', {
  skip: SKIP,
  timeout: 300_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evaluations = [];
  const evaluate = (group, name, ok, detail = null) => {
    evaluations.push({ group, name, ok: ok === true, detail });
    return ok === true;
  };

  const sourceTextBefore = readFileSync(SOURCE_PATH, 'utf8');
  const source = JSON.parse(sourceTextBefore);
  const sourceRawShaBefore = sha256(sourceTextBefore);
  const queries = source.benchmark.queries;

  let tempBase = '';
  let runtime = null;
  let server = null;
  let idp = null;
  let realFetch = null;
  let ownerCookie = '';
  let ownerToken = '';
  let nonOwnerCookie = '';

  const savedShallEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const fetchLog = { calls: 0, loopbackCalls: 0, externalAttempts: [], origins: {} };

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-h07-help-runtime-benchmark-2026-12-23',
    kind: 'v10-h07-help-runtime-benchmark',
    workstream: 'V10 H07/H08 — independent loopback HTTP validation of the merged read-only help runtime GET /api/v1/help/search',
    task: 'SW-341 / H07 / H08',
    worker: WORKER,
    branch: BRANCH,
    worktree: '.worktrees/worker-341-help-api-benchmark',
    baseCommit: BASE_COMMIT,
    timeline: TIMELINE,
    generatedAt: null,
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_HELP_API_BENCHMARK=1',
    command: 'SHALL_V10_HELP_API_BENCHMARK=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js',
        'docs/implementation/workstreams/v10-h07-help-runtime-benchmark.md',
        'reports/evidence/v10-h07-help-runtime-benchmark-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceHelpCenterOrRuntimeModified: false,
      helpSourceModified: false,
      independentVerificationOnly: true,
    },
    environment: {
      node: process.version,
      v8: process.versions.v8,
      undici: process.versions.undici ?? null,
      platform: process.platform,
      release: os.release(),
      arch: os.arch(),
      cpu: (os.cpus()[0]?.model ?? 'unknown').trim(),
      logicalCpus: os.cpus().length,
      availableParallelism: typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
      totalMemoryGiB: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
      loadAvgAtStart: os.loadavg().map(round4),
    },
    network: null,
    ownerSession: null,
    auth: null,
    source: null,
    integrity: null,
    honesty: null,
    cold: null,
    warm: null,
    search: null,
    parity: null,
    noExternalNetwork: null,
    noWrites: null,
    tests: {
      file: 'apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js',
      optIn: RUN,
      defaultRun: 'node --test apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js (1 skipped, exit 0 without SHALL_V10_HELP_API_BENCHMARK=1)',
      thisRun: 'opt-in loopback HTTP benchmark (SHALL_V10_HELP_API_BENCHMARK=1)',
    },
    evaluations: [],
    result: null,
    limits: [],
  };

  try {
    tempBase = mkdtempSync(path.join(os.tmpdir(), 'shall-w341-help-runtime-benchmark-'));
    const dataDir = path.join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
    const { buildHelpIndex, searchHelp, HELP_SEARCH_SCHEMA } = await import('../../../packages/shall-product/src/helpCenter.js');
    const { buildHelpBundle, validateHelpBundle } = await import('../../../packages/shall-product/src/helpBundle.js');

    process.env.SHALL_OWNER_EMAIL = OWNER.email;
    process.env.SHALL_OWNER_NAME = OWNER.name;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER],
        issuer: ISSUER,
      });
    } finally {
      delete process.env.SHALL_TEST_ONLY_IDP;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: path.join(tempBase, 'help-api.sqlite'),
      dataDir,
      autoStartScheduler: false,
      authTestIdp: idp,
      pluginHealthTimeoutMs: 50,
      pluginHealthCacheTtlMs: 0,
    });

    // Link the owner's synthetic Google subject through the real migration
    // service (same fixture pattern as the v64 authenticated harness).
    const migration = new AccountMigrationService(runtime.db, {
      verifyIdentity: async () => ({
        verified: true,
        issuer: ISSUER,
        subject: OWNER.sub,
        verifiedAt: new Date().toISOString(),
        method: 'w341-help-runtime-benchmark-fixture',
      }),
    });
    const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
    const linkClaim = migration.prepareLink({
      ownerUserId: runtime.bootstrap.owner.id,
      issuer: ISSUER,
      subject: OWNER.sub,
      idempotencyKey: 'w341-help-runtime-benchmark-owner',
    });
    await migration.completeLink({
      claimId: linkClaim.id,
      proofToken: ownerProof.token,
      confirmation: { type: 'w341-help-runtime-benchmark-fixture' },
    });

    // Synthetic non-owner fixture: a real DB-backed session for a user who is
    // not the instance owner (same construction as the w324 runtime test).
    const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    const membership = runtime.db.prepare('SELECT org_id FROM org_members WHERE user_id = ? ORDER BY org_id LIMIT 1')
      .get(runtime.bootstrap.owner.id);
    assert.ok(ownerRow && membership, 'bootstrap owner tenant/org fixture must exist');
    runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(NON_OWNER.id, ownerRow.tenant_id, NON_OWNER.email, NON_OWNER.displayName, 'engineer', 'active');
    runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(membership.org_id, NON_OWNER.id, 'engineer');
    runtime.accountMigration.ensureAccountForUser(NON_OWNER.id);
    const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: NON_OWNER.id });
    nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // Every fetch in this run (auth, help, health) goes through this guard: it
    // records the target and fails fast on any non-loopback destination.
    realFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      let rawUrl = '';
      try {
        rawUrl = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input));
      } catch { rawUrl = String(input); }
      fetchLog.calls += 1;
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        fetchLog.externalAttempts.push({ url: String(rawUrl).slice(0, 300), reason: 'invalid-url' });
        throw new Error('blocked non-URL fetch in the V10 H07 benchmark');
      }
      const originKey = `${parsed.protocol}//${parsed.hostname}:${parsed.port}`;
      fetchLog.origins[originKey] = (fetchLog.origins[originKey] ?? 0) + 1;
      if (!isLoopbackHostname(parsed.hostname)) {
        fetchLog.externalAttempts.push(rawUrl.slice(0, 300));
        throw new Error(`blocked non-loopback fetch: ${parsed.origin}`);
      }
      fetchLog.loopbackCalls += 1;
      return realFetch(input, init);
    };

    // --- 1. Real loopback IdP owner sign-in over HTTP (no browser, no app.request).
    const startRes = await fetch(`${base}/api/v1/auth/google/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ returnTo: '/v3' }),
    });
    const start = await readJson(startRes);
    assert.equal(start.status, 200, `google start failed: ${start.text.slice(0, 300)}`);
    const authorizationUrl = start.body?.authorizationUrl;
    assert.ok(typeof authorizationUrl === 'string' && authorizationUrl.length > 0, 'start must return an authorizationUrl');
    const bindingToken = setCookieValue(startRes, 'shall_auth_binding');
    assert.ok(bindingToken, 'start must set a shall_auth_binding cookie');

    const authorizeRes = await fetch(authorizationUrl, { redirect: 'manual' });
    assert.equal(authorizeRes.status, 302, `loopback IdP authorize returned ${authorizeRes.status}`);
    const callbackLocation = authorizeRes.headers.get('location');
    assert.ok(callbackLocation, 'loopback IdP authorize must return a callback Location');
    const callbackUrl = new URL(callbackLocation, base);
    const callbackRes = await fetch(callbackUrl, {
      redirect: 'manual',
      headers: { cookie: `shall_auth_binding=${bindingToken}` },
    });
    assert.equal(callbackRes.status, 302, `auth callback returned ${callbackRes.status}`);
    ownerToken = setCookieValue(callbackRes, 'shall_web_session') ?? '';
    assert.ok(ownerToken, 'auth callback must set a shall_web_session cookie');
    ownerCookie = `shall_web_session=${ownerToken}`;

    const ownerMeResponse = await readJson(await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: ownerCookie } }));
    const nonOwnerMeResponse = await readJson(await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: nonOwnerCookie } }));
    assert.equal(ownerMeResponse.status, 200, 'owner /api/v1/auth/me must be 200');
    assert.equal(nonOwnerMeResponse.status, 200, 'non-owner /api/v1/auth/me must be 200');

    evidence.ownerSession = {
      viaLoopbackTestIdP: true,
      flow: 'POST /api/v1/auth/google/start → GET loopback IdP authorizationEndpoint (302) → GET /api/v1/auth/google/callback with shall_auth_binding cookie (302) → shall_web_session cookie',
      idpBaseUrl: idp.baseUrl,
      idpTestOnly: idp.testOnly === true,
      idpRequestLog: idp.requestLog(),
      ownerStatus: ownerMeResponse.status,
      ownerSignedIn: ownerMeResponse.body?.signedIn === true,
      ownerIsInstanceOwner: ownerMeResponse.body?.isInstanceOwner === true,
      ownerEmailMatches: ownerMeResponse.body?.principal?.email === OWNER.email,
      ownerIdentityProvider: ownerMeResponse.body?.identity?.provider ?? null,
      ownerIdentitySubjectMatches: ownerMeResponse.body?.identity?.subject === OWNER.sub,
      nonOwnerStatus: nonOwnerMeResponse.status,
      nonOwnerIsInstanceOwner: nonOwnerMeResponse.body?.isInstanceOwner === true,
      sessionCookieReturned: Boolean(ownerToken),
      sessionCookieRecorded: false,
    };

    // --- 2. Auth negatives BEFORE any owner help request. The auth gate
    // rejects these before the help route handler runs, so the lazy help load
    // is not triggered by them.
    const searchPath = '/api/v1/help/search?q=restore%20backup&locale=en&limit=5';
    const authBefore = {
      signedOut: await readJson(await fetch(`${base}${searchPath}`)),
      invalidSession: await readJson(await fetch(`${base}${searchPath}`, {
        headers: { cookie: 'shall_web_session=w341-not-a-real-session-token' },
      })),
      nonOwner: await readJson(await fetch(`${base}${searchPath}`, { headers: { cookie: nonOwnerCookie } })),
    };
    const authSummary = (entry) => ({
      status: entry.status,
      code: typeof entry.body?.code === 'string' ? entry.body.code : null,
    });
    evidence.auth = {
      signedOut: authSummary(authBefore.signedOut),
      invalidSession: authSummary(authBefore.invalidSession),
      nonOwner: authSummary(authBefore.nonOwner),
      owner: null,
      writeMethods: {},
    };

    // Snapshot every DB table's content digest right before the first help request.
    const dbBefore = tableDigests(runtime.db);

    // --- 3. COLD FIRST HELP REQUEST: lazy source load + bundle validation +
    // index build happen inside this real HTTP request.
    const coldQuery = queries.find((row) => row.id === 'en-backup-restore') ?? queries[0];
    const coldUrl = `${base}/api/v1/help/search?q=${encodeURIComponent(coldQuery.query)}&locale=${coldQuery.locale}&limit=${SEARCH_LIMIT}`;
    const coldStarted = performance.now();
    const coldFetchRes = await fetch(coldUrl, { headers: { cookie: ownerCookie } });
    const coldTtfbMs = performance.now() - coldStarted;
    const coldText = await coldFetchRes.text();
    const coldMs = performance.now() - coldStarted;
    let coldBody = null;
    try { coldBody = JSON.parse(coldText); } catch { coldBody = null; }
    evidence.auth.owner = { status: coldFetchRes.status, code: null };
    const coldTopIds = Array.isArray(coldBody?.results) ? coldBody.results.map((row) => row.articleId) : [];

    // --- 4. Status/source-hash check after the first load (cache loadCount==1).
    const statusResponse = await readJson(await fetch(`${base}/api/v1/help/status`, { headers: { cookie: ownerCookie } }));
    const status = statusResponse.body;
    const statusCacheControl = statusResponse.headers.get('cache-control');

    // Pure, independently built expectations (built AFTER the cold request so
    // they cannot warm the runtime's build path before it is timed).
    const bundle = buildHelpBundle(source);
    const validation = validateHelpBundle(bundle, { source });
    const pureIndex = buildHelpIndex(source);
    const pureById = new Map();
    for (const query of queries) {
      pureById.set(query.id, searchHelp(pureIndex, query.query, { locale: query.locale, limit: SEARCH_LIMIT }));
    }

    evidence.source = {
      path: 'docs/help/shall-help.v1.json',
      bytes: Buffer.byteLength(sourceTextBefore),
      sha256: sourceRawShaBefore,
      schema: source.schema,
      version: source.version,
      updatedAt: source.updatedAt,
      evaluatedAt: source.evaluatedAt,
      sourceStatus: source.sourceStatus,
      reviewed: source.reviewed,
      articles: source.articles.length,
      criticalArticles: source.articles.filter((article) => article.criticalSafety === true).length,
      queries: queries.length,
      queriesByLocale: {
        en: queries.filter((query) => query.locale === 'en').length,
        ar: queries.filter((query) => query.locale === 'ar').length,
      },
      criticalQueries: queries.filter((query) => query.critical === true).length,
      benchmark: {
        reviewed: source.benchmark.reviewed,
        reviewedBy: source.benchmark.reviewedBy,
        reviewedAt: source.benchmark.reviewedAt,
        status: source.benchmark.status,
        note: source.benchmark.note,
      },
      reviewQueue: {
        status: source.reviewQueue.status,
        reviewed: source.reviewQueue.reviewed,
        pendingCounts: source.reviewQueue.pendingCounts,
      },
    };

    evidence.integrity = {
      expectedFromIndependentBuild: {
        manifestSourceHash: bundle.manifest?.sourceHash ?? null,
        manifestExportDigest: bundle.manifest?.exportDigest ?? null,
        bundleVersion: bundle.version ?? null,
        validationOk: validation.ok === true,
        validationFailures: validation.failures?.length ?? null,
        validationWarnings: validation.warnings?.length ?? null,
        releaseReady: validation.releaseReady === true,
      },
      status: {
        httpStatus: statusResponse.status,
        schema: status?.schema ?? null,
        available: status?.available === true,
        ok: status?.ok === true,
        sourceVersion: status?.sourceVersion ?? null,
        bundleVersion: status?.bundleVersion ?? null,
        sourceHash: status?.sourceHash ?? null,
        generatedBundleHash: status?.generatedBundleHash ?? null,
        bundleExportDigest: status?.bundle?.exportDigest ?? null,
        bundleSourceHash: status?.bundle?.sourceHash ?? null,
        validation: status?.validation ?? null,
        coverageStatus: status?.coverageStatus ?? null,
        coverageOk: status?.coverageOk === true,
        coverageFailureCount: status?.coverage?.failureCount ?? null,
        pendingReview: status?.pendingReview ?? null,
        pendingReviewArticles: status?.pendingReviewArticles ?? null,
        reviewed: status?.reviewed === true,
        offlinePackaged: status?.offlinePackaged === true,
        packaged: status?.packaged === true,
        releaseReady: status?.releaseReady === true,
        review: status?.review ?? null,
        cache: status?.cache ?? null,
        sourceOrigin: status?.source?.origin ?? null,
        sourceRelativePath: status?.source?.relativePath ?? null,
        readOnly: status?.readOnly === true,
        noAction: status?.noAction === true,
        writes: status?.writes ?? null,
        network: status?.network ?? null,
        cacheControl: statusCacheControl,
      },
    };

    evidence.honesty = {
      searchMeta: coldBody?.meta ?? null,
      statusReviewed: status?.reviewed === true,
      statusCoverageStatus: status?.coverageStatus ?? null,
      statusCoverageOk: status?.coverageOk === true,
      statusPendingReview: status?.pendingReview ?? null,
      statusOfflinePackaged: status?.offlinePackaged === true,
      statusPackaged: status?.packaged === true,
      statusReleaseReady: status?.releaseReady === true,
      statusValidation: status?.validation ?? null,
      statusReview: status?.review ?? null,
    };

    const coldExpectedTop = Array.isArray(coldQuery.expected) ? coldQuery.expected : [];
    evidence.cold = {
      definition: 'first help request in this runtime: HTTP GET /api/v1/help/search with the owner session; triggers the runtime lazy readFileSync+JSON.parse+buildHelpBundle+validateHelpBundle+buildHelpIndex',
      queryId: coldQuery.id,
      query: coldQuery.query,
      locale: coldQuery.locale,
      urlPath: '/api/v1/help/search',
      httpStatus: coldFetchRes.status,
      ttfbMs: round4(coldTtfbMs),
      totalMs: round4(coldMs),
      topIds: coldTopIds,
      expected: coldExpectedTop,
      top1Hit: coldTopIds.length > 0 && coldExpectedTop.includes(coldTopIds[0]),
      cacheLoadCountAfter: status?.cache?.loadCount ?? null,
      note: 'Fresh runtime object and temp SQLite in one Node process: module JIT/OS page cache and the loopback TCP connection (already used for the auth flow) are warm. Not a packaged-app cold start.',
    };

    const timedSearch = async (query) => {
      const url = `${base}/api/v1/help/search?q=${encodeURIComponent(query.query)}&locale=${query.locale}&limit=${SEARCH_LIMIT}`;
      const started = performance.now();
      const res = await fetch(url, { headers: { cookie: ownerCookie } });
      const text = await res.text();
      const elapsed = performance.now() - started;
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      return { res, body, elapsed };
    };

    let warmUpNon200 = 0;
    let warmUpParityMismatch = 0;
    let warmUpInvalidBody = 0;

    // Unmeasured warm-up pass (one full query set) after the cold load.
    for (const query of queries) {
      const { res, body } = await timedSearch(query);
      if (res.status !== 200) { warmUpNon200 += 1; continue; }
      if (!body || !Array.isArray(body.results)) { warmUpInvalidBody += 1; continue; }
      const pure = pureById.get(query.id);
      const httpIds = body.results.map((row) => row.articleId);
      const pureIds = pure.results.map((row) => row.articleId);
      if (httpIds.length !== pureIds.length || httpIds.some((id, index) => id !== pureIds[index])) warmUpParityMismatch += 1;
    }

    // --- 5. MEASURED WARM HTTP SEARCH: 10 rounds x 262 queries = 2620 samples.
    const warmSamples = [];
    const warmSamplesByLocale = { en: [], ar: [] };
    const measuredRows = [];
    let measuredResponses = 0;
    let non200Count = 0;
    let invalidBodyCount = 0;
    let schemaMismatchCount = 0;
    let fallbackUsedCount = 0;
    let localeMismatchCount = 0;
    let metaHonestyMismatchCount = 0;
    let metaNetworkTrueCount = 0;
    let parityIdMismatchCount = 0;
    let parityJsonMismatchCount = 0;
    const parityMismatchExamples = [];
    let cacheControlMissingCount = 0;

    for (let round = 0; round < WARM_ROUNDS; round += 1) {
      for (const query of queries) {
        const { res, body, elapsed } = await timedSearch(query);
        warmSamples.push(elapsed);
        if (warmSamplesByLocale[query.locale]) warmSamplesByLocale[query.locale].push(elapsed);
        measuredResponses += 1;
        if (res.status !== 200) { non200Count += 1; continue; }
        if (!body || !Array.isArray(body.results)) { invalidBodyCount += 1; continue; }
        if (res.headers.get('cache-control') !== 'no-store') cacheControlMissingCount += 1;
        if (body.schema !== HELP_SEARCH_SCHEMA) schemaMismatchCount += 1;
        if (body.fallback?.used === true) fallbackUsedCount += 1;
        if (body.locale !== query.locale) localeMismatchCount += 1;
        if (body.meta?.network === true) metaNetworkTrueCount += 1;
        if (!body.meta
          || body.meta.reviewed !== false
          || body.meta.pendingReview !== 18
          || body.meta.pendingReviewArticles !== 23
          || body.meta.coverageStatus !== 'red'
          || body.meta.coverageOk !== false
          || body.meta.offlinePackaged !== false
          || body.meta.packaged !== false
          || body.meta.releaseReady !== false
          || body.meta.readOnly !== true
          || body.meta.noAction !== true
          || body.meta.writes !== false
          || body.meta.network !== false) {
          metaHonestyMismatchCount += 1;
        }
        const pure = pureById.get(query.id);
        const httpIds = body.results.map((row) => row.articleId);
        const pureIds = pure.results.map((row) => row.articleId);
        if (httpIds.length !== pureIds.length || httpIds.some((id, index) => id !== pureIds[index])) {
          parityIdMismatchCount += 1;
          if (parityMismatchExamples.length < 5) parityMismatchExamples.push({ id: query.id, round, httpIds, pureIds });
        }
        if (JSON.stringify(body.results) !== JSON.stringify(pure.results)) parityJsonMismatchCount += 1;

        if (round === 0) {
          const expected = Array.isArray(query.expected) ? query.expected : [];
          const expectedRanks = expected.map((id) => httpIds.indexOf(id)).filter((position) => position !== -1)
            .map((position) => position + 1);
          measuredRows.push({
            id: query.id,
            locale: query.locale,
            query: query.query,
            expected,
            critical: query.critical === true,
            top: httpIds.slice(0, 3),
            top1Hit: httpIds.length > 0 && expected.includes(httpIds[0]),
            top3Hit: expected.some((id) => httpIds.slice(0, 3).includes(id)),
            rank: expectedRanks.length ? Math.min(...expectedRanks) : null,
          });
        }
      }
    }

    const total = measuredRows.length;
    const top1Hit = measuredRows.filter((row) => row.top1Hit).length;
    const top3Hit = measuredRows.filter((row) => row.top3Hit).length;
    const criticalRows = measuredRows.filter((row) => row.critical);
    const criticalTop1Hit = criticalRows.filter((row) => row.top1Hit).length;
    const misses = measuredRows.filter((row) => !row.top1Hit || !row.top3Hit);
    const byLocale = {};
    for (const locale of ['en', 'ar']) {
      const localeRows = measuredRows.filter((row) => row.locale === locale);
      const localeCritical = localeRows.filter((row) => row.critical);
      byLocale[locale] = {
        total: localeRows.length,
        top1Hit: localeRows.filter((row) => row.top1Hit).length,
        top3Hit: localeRows.filter((row) => row.top3Hit).length,
        criticalTotal: localeCritical.length,
        criticalTop1Hit: localeCritical.filter((row) => row.top1Hit).length,
      };
    }

    const namedQueries = REQUIRED_NAMED_QUERIES.map((text) => {
      const matches = measuredRows.filter((row) => row.query === text);
      return {
        query: text,
        count: matches.length,
        matches: matches.map((row) => ({
          id: row.id, locale: row.locale, critical: row.critical, expected: row.expected,
          top1Hit: row.top1Hit, top3Hit: row.top3Hit, rank: row.rank, top: row.top,
        })),
      };
    });

    const overallDist = distribution(warmSamples);
    const byLocaleDist = { en: distribution(warmSamplesByLocale.en), ar: distribution(warmSamplesByLocale.ar) };

    evidence.search = {
      measuredWith: 'HTTP GET /api/v1/help/search?q=<query>&locale=<locale>&limit=5 with the loopback-IdP owner session cookie, global fetch (Node undici) against 127.0.0.1:<port>',
      total,
      top1Hit,
      top3Hit,
      top1Rate: total ? round4(top1Hit / total) : 0,
      top3Rate: total ? round4(top3Hit / total) : 0,
      critical: { total: criticalRows.length, top1Hit: criticalTop1Hit },
      byLocale,
      misses,
      namedQueries,
      measuredResponses,
      schemaMismatchCount,
      fallbackUsedCount,
      localeMismatchCount,
      non200Count,
      invalidBodyCount,
      metaHonestyMismatchCount,
      metaNetworkTrueCount,
      cacheControlMissingCount,
      thresholds: {
        top1MatchesW308Baseline262Of262: top1Hit === 262 && total === 262,
        top3AtLeast95Percent: top3Hit * 100 >= total * 95,
        top3EnAtLeast95Percent: byLocale.en.top3Hit * 100 >= byLocale.en.total * 95,
        top3ArAtLeast95Percent: byLocale.ar.top3Hit * 100 >= byLocale.ar.total * 95,
        criticalTop1At100Percent: criticalTop1Hit === criticalRows.length && criticalRows.length > 0,
        allNamedRequiredQueriesPresentAndTop1: namedQueries.every((named) => named.count > 0 && named.matches.every((match) => match.top1Hit)),
      },
    };

    evidence.parity = {
      method: 'HTTP response body.results compared with searchHelp(buildHelpIndex(source), query, {locale, limit:5}) on an independently built index in the same process',
      comparedMeasuredResponses: measuredResponses,
      idSequenceMismatchCount: parityIdMismatchCount,
      resultsJsonMismatchCount: parityJsonMismatchCount,
      mismatchExamples: parityMismatchExamples,
      warmUpPass: { responses: queries.length, non200: warmUpNon200, invalidBody: warmUpInvalidBody, idSequenceMismatchCount: warmUpParityMismatch },
    };

    evidence.warm = {
      definition: 'HTTP round trip from performance.now() before fetch() to after res.text(); includes loopback TCP/HTTP, runtime auth gate, helpCenter.searchHelp on the cached index, JSON serialization and client body read; excludes JSON.parse/assertion work; URL built outside the timer',
      rounds: WARM_ROUNDS,
      queriesPerRound: queries.length,
      samples: warmSamples.length,
      percentile: 'nearest-rank (ceil(p*n)-1): min/p50/p95/max over all measured samples',
      overall: overallDist,
      byLocale: byLocaleDist,
      outliers: {
        above100Ms: warmSamples.filter((value) => value > 100).length,
        atOrAbove200Ms: warmSamples.filter((value) => value >= 200).length,
        note: 'A single shared-host scheduling/GC pause can dominate max; p50/p95 are the primary target.',
      },
      target: { warmP95ThresholdMs: 200, p95UnderTarget: overallDist.p95Ms < 200 },
      unmeasuredWarmUpPass: { queries: queries.length, non200: warmUpNon200, invalidBody: warmUpInvalidBody, parityMismatch: warmUpParityMismatch },
    };

    // --- 6. Post-benchmark auth matrix + write-method rejection.
    const postAuth = {
      signedOut: await readJson(await fetch(`${base}${searchPath}`)),
      invalidSession: await readJson(await fetch(`${base}${searchPath}`, {
        headers: { cookie: 'shall_web_session=w341-not-a-real-session-token' },
      })),
      nonOwner: await readJson(await fetch(`${base}${searchPath}`, { headers: { cookie: nonOwnerCookie } })),
      owner: await readJson(await fetch(`${base}${searchPath}`, { headers: { cookie: ownerCookie } })),
    };
    evidence.auth.postBenchmark = {
      signedOut: authSummary(postAuth.signedOut),
      invalidSession: authSummary(postAuth.invalidSession),
      nonOwner: authSummary(postAuth.nonOwner),
      owner: authSummary(postAuth.owner),
    };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await readJson(await fetch(`${base}/api/v1/help/search`, {
        method,
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ q: 'restore backup' }),
      }));
      evidence.auth.writeMethods[method] = authSummary(response);
    }

    // --- 7. Loopback baseline: a cheap public health GET, same client/port.
    const healthSamples = [];
    let healthNon200 = 0;
    for (let i = 0; i < HEALTH_BASELINE_SAMPLES; i += 1) {
      const h0 = performance.now();
      const res = await fetch(`${base}/api/v1/health`);
      await res.text();
      healthSamples.push(performance.now() - h0);
      if (res.status !== 200) healthNon200 += 1;
    }

    // --- 8. Separate no-external-network pass: with global fetch throwing,
    // pure searchHelp, the help runtime search and an in-process app request
    // for /api/v1/help/search must all still succeed (no network reachable).
    globalThis.fetch = () => { throw new Error('network is forbidden in the V10 H07 no-network pass'); };
    let pureSearchUnderThrowingFetch = false;
    let helpRuntimeSearchUnderThrowingFetch = false;
    let inProcessAppSearchUnderThrowingFetch = false;
    try {
      const pure = searchHelp(pureIndex, 'restore backup', { locale: 'en', limit: SEARCH_LIMIT });
      pureSearchUnderThrowingFetch = pure.results[0]?.articleId === 'backup-restore';
      const direct = runtime.helpRuntime.search({ q: 'restore backup', locale: 'en', limit: String(SEARCH_LIMIT) });
      helpRuntimeSearchUnderThrowingFetch = direct.results[0]?.articleId === 'backup-restore';
      const appRes = await runtime.app.request('http://localhost/api/v1/help/search?q=restore%20backup&locale=en&limit=5', {
        headers: { cookie: ownerCookie },
      });
      const appBody = await appRes.json();
      inProcessAppSearchUnderThrowingFetch = appRes.status === 200 && appBody.results?.[0]?.articleId === 'backup-restore';
    } finally {
      globalThis.fetch = realFetch;
    }

    // DB content snapshot AFTER all help/auth/health requests (includes the
    // in-process no-network app request). Only auth-session liveness is expected
    // to change; no help data is stored in SQLite.
    const dbAfter = tableDigests(runtime.db);
    const changed = changedTables(dbBefore, dbAfter);
    const allowedLivenessTables = ['shall_account_sessions'];
    const unexpectedTableChanges = changed.filter((entry) => !allowedLivenessTables.includes(entry.table));

    const sourceTextAfter = readFileSync(SOURCE_PATH, 'utf8');
    const sourceRawShaAfter = sha256(sourceTextAfter);

    const runtimeText = readFileSync(HELP_RUNTIME_PATH, 'utf8');
    const runtimeNetworkHits = ['fetch(', 'node:http', 'node:https', 'node:net', 'XMLHttpRequest']
      .filter((needle) => runtimeText.includes(needle));

    evidence.environment.loadAvgAtEnd = os.loadavg().map(round4);

    evidence.network = {
      kind: 'in-process loopback HTTP',
      hostname: '127.0.0.1',
      runtimePort: port,
      runtimeBaseUrl: base,
      idpPort: idp.port,
      idpBaseUrl: idp.baseUrl,
      server: '@hono/node-server serve({ fetch: runtime.app.fetch, port, hostname: "127.0.0.1" }) — HTTP/1.1 loopback listener',
      client: 'global fetch (Node undici) — real TCP loopback HTTP requests',
      timingBoundary: 'fetch() + res.text() included; JSON.parse and assertions excluded',
      fetchCallsThroughGuard: fetchLog.calls,
      loopbackFetchCalls: fetchLog.loopbackCalls,
      externalFetchAttempts: fetchLog.externalAttempts,
      originsContacted: fetchLog.origins,
      healthBaseline: {
        endpoint: 'GET /api/v1/health (public, unauthenticated; context only, not a like-for-like auth+help sample)',
        samples: healthSamples.length,
        non200: healthNon200,
        distribution: distribution(healthSamples),
      },
    };

    evidence.noExternalNetwork = {
      fetchGuard: {
        installedFor: 'auth sign-in + all measured HTTP help requests + post-benchmark checks + health baseline',
        calls: fetchLog.calls,
        loopbackCalls: fetchLog.loopbackCalls,
        externalAttempts: fetchLog.externalAttempts.length,
        origins: fetchLog.origins,
      },
      helpRuntimeModuleTextScan: {
        file: 'apps/local-runtime/src/helpRuntime.js',
        checkedFor: ['fetch(', 'node:http', 'node:https', 'node:net', 'XMLHttpRequest'],
        hits: runtimeNetworkHits,
      },
      metaNetworkTrueCount,
      throwingFetchPass: {
        globalFetchReplacedWithThrower: true,
        pureSearchHelpSucceeded: pureSearchUnderThrowingFetch,
        helpRuntimeSearchSucceeded: helpRuntimeSearchUnderThrowingFetch,
        inProcessAppHelpSearchSucceeded: inProcessAppSearchUnderThrowingFetch,
      },
      note: 'The HTTP client itself is the guarded global fetch; external destinations are blocked and recorded. In-process calls use runtime.app.request without network. No claim about OS-level network isolation is made.',
    };

    evidence.noWrites = {
      helpSourceBeforeSha256: sourceRawShaBefore,
      helpSourceAfterSha256: sourceRawShaAfter,
      helpSourceUnchanged: sourceRawShaBefore === sourceRawShaAfter,
      dbSnapshot: {
        method: 'SHA-256 of sorted JSON rows per sqlite_master table, excluding sqlite_% internal tables',
        tablesBefore: Object.keys(dbBefore).length,
        changedTables: changed.map((entry) => ({
          table: entry.table,
          rowsBefore: entry.before?.rows ?? null,
          rowsAfter: entry.after?.rows ?? null,
          allowedSessionLiveness: allowedLivenessTables.includes(entry.table),
        })),
        allowedSessionLivenessTables: allowedLivenessTables,
        unexpectedTableChanges: unexpectedTableChanges.map((entry) => entry.table),
      },
      note: 'The existing session gate updates shall_account_sessions.last_seen_at/idle_expires_at on each authenticated request; no help payload is stored in SQLite and no other table content changed. helpRuntime serves docs/help/shall-help.v1.json read-only.',
      writeMethodsRejected: Object.fromEntries(Object.entries(evidence.auth.writeMethods).map(([method, entry]) => [method, entry.status])),
      responseMeta: {
        readOnly: coldBody?.meta?.readOnly === true,
        noAction: coldBody?.meta?.noAction === true,
        writes: coldBody?.meta?.writes ?? null,
        network: coldBody?.meta?.network ?? null,
      },
    };

    // --- 9. Evaluations (every gate recorded before any assertion).
    evaluate('source', 'merged help source is shall.help.source.v1', source.schema === 'shall.help.source.v1', source.schema);
    evaluate('source', 'merged help source version is 1.2.0', source.version === '1.2.0', source.version);
    evaluate('source', '262 benchmark queries', queries.length === 262, queries.length);
    evaluate('source', 'queries are en 130 / ar 132', byLocale.en.total === 130 && byLocale.ar.total === 132, {
      en: byLocale.en.total, ar: byLocale.ar.total,
    });
    evaluate('source', 'query ids are unique', new Set(queries.map((query) => query.id)).size === 262, queries.length);
    {
      const articleIds = new Set(source.articles.map((article) => article.id));
      const unknownExpected = [...new Set(queries.flatMap((query) => query.expected ?? []).filter((id) => !articleIds.has(id)))];
      evaluate('source', 'all expected article ids exist', unknownExpected.length === 0, unknownExpected);
      const criticalNonCriticalExpected = measuredRows.filter((row) => row.critical)
        .filter((row) => row.expected.some((id) => source.articles.find((article) => article.id === id)?.criticalSafety !== true));
      evaluate('source', '30 critical queries (en 16 / ar 14), all targeting criticalSafety articles',
        criticalRows.length === 30 && byLocale.en.criticalTotal === 16 && byLocale.ar.criticalTotal === 14
          && criticalNonCriticalExpected.length === 0,
        { total: criticalRows.length, en: byLocale.en.criticalTotal, ar: byLocale.ar.criticalTotal });
    }
    evaluate('source', 'all 9 exact named required queries present', namedQueries.every((named) => named.count > 0),
      namedQueries.map((named) => ({ query: named.query, count: named.count })));

    evaluate('httpQuality', 'top-1 is 262/262 (w308 in-process baseline)', top1Hit === 262 && total === 262, { top1Hit, total });
    evaluate('httpQuality', 'top-3 overall >= 95%', top3Hit * 100 >= total * 95, { top3Hit, total });
    evaluate('httpQuality', 'top-3 en >= 95%', byLocale.en.top3Hit * 100 >= byLocale.en.total * 95, byLocale.en);
    evaluate('httpQuality', 'top-3 ar >= 95%', byLocale.ar.top3Hit * 100 >= byLocale.ar.total * 95, byLocale.ar);
    evaluate('httpQuality', 'critical top-1 is 100%', criticalTop1Hit === criticalRows.length && criticalRows.length === 30,
      { criticalTop1Hit, criticalTotal: criticalRows.length });
    evaluate('httpQuality', 'every named required query match is top-1',
      namedQueries.every((named) => named.count > 0 && named.matches.every((match) => match.top1Hit)), namedQueries.map((named) => ({
        query: named.query, top1: named.matches.map((match) => match.top1Hit),
      })));
    evaluate('httpQuality', 'all measured responses are 200 shall.help.search.v1 with requested locale and no fallback',
      measuredResponses === 2620 && non200Count === 0 && invalidBodyCount === 0 && schemaMismatchCount === 0
        && fallbackUsedCount === 0 && localeMismatchCount === 0,
      { measuredResponses, non200Count, invalidBodyCount, schemaMismatchCount, fallbackUsedCount, localeMismatchCount });

    evaluate('httpParity', 'every measured HTTP response has the exact ordered result-id sequence of pure helpCenter.searchHelp',
      parityIdMismatchCount === 0 && measuredResponses === 2620, { compared: measuredResponses, mismatches: parityIdMismatchCount });
    evaluate('httpParity', 'every measured HTTP response results array JSON-equals pure helpCenter.searchHelp results',
      parityJsonMismatchCount === 0, { mismatches: parityJsonMismatchCount });
    evaluate('httpParity', 'the unmeasured warm-up pass is also exact',
      warmUpNon200 === 0 && warmUpInvalidBody === 0 && warmUpParityMismatch === 0,
      { queries: queries.length, warmUpNon200, warmUpInvalidBody, warmUpParityMismatch });

    evaluate('latency', 'warm sample count is 262 queries x 10 rounds = 2620',
      warmSamples.length === 2620 && overallDist.samples === 2620, warmSamples.length);
    evaluate('latency', 'warm HTTP p95 < 200 ms (target)', overallDist.p95Ms < 200, overallDist);
    evaluate('latency', 'cold first help request was measured over loopback HTTP and got 200',
      coldFetchRes.status === 200 && Number.isFinite(evidence.cold.totalMs) && evidence.cold.totalMs > 0
        && coldTopIds.length > 0 && coldExpectedTop.includes(coldTopIds[0]),
      { httpStatus: coldFetchRes.status, ttfbMs: evidence.cold.ttfbMs, totalMs: evidence.cold.totalMs, top1: coldTopIds[0] });
    evaluate('latency', 'help runtime cache loadCount is 1 after the cold first request and all 2620 warm requests',
      status?.cache?.loadCount === 1 && status?.cache?.mode === 'in-memory-process' && status?.cache?.ttlMs === null,
      status?.cache ?? null);

    evaluate('auth', 'signed-out /api/v1/help/search is 401 auth/not-signed-in',
      evidence.auth.signedOut.status === 401 && evidence.auth.signedOut.code === 'auth/not-signed-in', evidence.auth.signedOut);
    evaluate('auth', 'invalid session /api/v1/help/search is 401 session/invalid',
      evidence.auth.invalidSession.status === 401 && evidence.auth.invalidSession.code === 'session/invalid', evidence.auth.invalidSession);
    evaluate('auth', 'signed-in non-owner /api/v1/help/search is 403 authz/forbidden',
      evidence.auth.nonOwner.status === 403 && evidence.auth.nonOwner.code === 'authz/forbidden', evidence.auth.nonOwner);
    evaluate('auth', 'signed-in owner /api/v1/help/search is 200',
      evidence.auth.owner.status === 200 && evidence.auth.postBenchmark.owner.status === 200,
      { cold: evidence.auth.owner, postBenchmark: evidence.auth.postBenchmark.owner });
    evaluate('auth', 'owner session was issued by the real loopback-IdP sign-in flow and is the instance owner',
      evidence.ownerSession.viaLoopbackTestIdP === true && evidence.ownerSession.ownerIsInstanceOwner === true
        && evidence.ownerSession.ownerEmailMatches === true && evidence.ownerSession.ownerIdentitySubjectMatches === true
        && evidence.ownerSession.nonOwnerIsInstanceOwner === false && evidence.ownerSession.sessionCookieReturned === true,
      { ownerIsInstanceOwner: evidence.ownerSession.ownerIsInstanceOwner, ownerEmailMatches: evidence.ownerSession.ownerEmailMatches, nonOwnerIsInstanceOwner: evidence.ownerSession.nonOwnerIsInstanceOwner });
    evaluate('auth', 'owner POST/PUT/PATCH/DELETE on /api/v1/help/search are 403 authz/forbidden (fail-closed, no write route)',
      ['POST', 'PUT', 'PATCH', 'DELETE'].every((method) => evidence.auth.writeMethods[method]?.status === 403
        && evidence.auth.writeMethods[method]?.code === 'authz/forbidden'),
      evidence.auth.writeMethods);

    evaluate('integrity', 'status.sourceHash equals the independently built bundle manifest sourceHash',
      Boolean(status) && status.sourceHash === bundle.manifest?.sourceHash,
      { statusSourceHash: status?.sourceHash ?? null, bundleSourceHash: bundle.manifest?.sourceHash ?? null });
    evaluate('integrity', 'status generatedBundleHash / bundle.exportDigest equal the independently built exportDigest',
      Boolean(status) && status.generatedBundleHash === bundle.manifest?.exportDigest
        && status.bundle?.exportDigest === bundle.manifest?.exportDigest,
      { generatedBundleHash: status?.generatedBundleHash ?? null, bundleExportDigest: status?.bundle?.exportDigest ?? null, expected: bundle.manifest?.exportDigest ?? null });
    evaluate('integrity', 'status sourceVersion is 1.2.0 and validation is ok with 0 failures / 20 warnings',
      status?.sourceVersion === '1.2.0' && status?.validation?.ok === true && status?.validation?.failures === 0
        && status?.validation?.warnings === 20 && validation.ok === true,
      { sourceVersion: status?.sourceVersion ?? null, validation: status?.validation ?? null });
    evaluate('integrity', 'raw help source bytes and sha256 are unchanged across the benchmark',
      sourceRawShaBefore === sourceRawShaAfter, { before: sourceRawShaBefore, after: sourceRawShaAfter });
    evaluate('integrity', 'status source path is the module-relative repo source (not request-controlled)',
      status?.source?.origin === 'module-relative-repo-file' && status?.source?.relativePath === 'docs/help/shall-help.v1.json',
      { origin: status?.source?.origin ?? null, relativePath: status?.source?.relativePath ?? null });

    evaluate('honesty', 'search meta: reviewed=false, pendingReview=18, coverage red, offlinePackaged=false, readOnly/noAction/writes=false/network=false',
      coldBody?.meta?.reviewed === false && coldBody?.meta?.pendingReview === 18
        && coldBody?.meta?.pendingReviewArticles === 23 && coldBody?.meta?.coverageStatus === 'red'
        && coldBody?.meta?.coverageOk === false && coldBody?.meta?.offlinePackaged === false
        && coldBody?.meta?.packaged === false && coldBody?.meta?.releaseReady === false
        && coldBody?.meta?.readOnly === true && coldBody?.meta?.noAction === true
        && coldBody?.meta?.writes === false && coldBody?.meta?.network === false,
      coldBody?.meta ?? null);
    evaluate('honesty', 'status reports reviewed=false, coverage red, pendingReview=18, offlinePackaged=false, releaseReady=false',
      status?.reviewed === false && status?.coverageStatus === 'red' && status?.coverageOk === false
        && status?.pendingReview === 18 && status?.offlinePackaged === false && status?.packaged === false
        && status?.releaseReady === false && status?.review?.reviewed === false
        && status?.coverage?.failureCount === 18,
      { reviewed: status?.reviewed, coverageStatus: status?.coverageStatus, pendingReview: status?.pendingReview, offlinePackaged: status?.offlinePackaged, releaseReady: status?.releaseReady });
    evaluate('honesty', 'all 2620 measured responses carry the same honest meta block',
      metaHonestyMismatchCount === 0 && cacheControlMissingCount === 0,
      { metaHonestyMismatchCount, cacheControlMissingCount });

    evaluate('network', 'fetch guard saw zero non-loopback/external fetch attempts',
      fetchLog.externalAttempts.length === 0, fetchLog.externalAttempts);
    evaluate('network', 'every fetch through the guard targeted loopback (runtime or loopback IdP)',
      fetchLog.calls > 0 && fetchLog.loopbackCalls === fetchLog.calls, { calls: fetchLog.calls, loopback: fetchLog.loopbackCalls, origins: fetchLog.origins });
    evaluate('network', 'helpRuntime source contains no network client reference', runtimeNetworkHits.length === 0, runtimeNetworkHits);
    evaluate('network', 'measured responses never claim network=true', metaNetworkTrueCount === 0, metaNetworkTrueCount);
    evaluate('network', 'pure searchHelp, helpRuntime.search and in-process app help search all succeed with global fetch throwing',
      pureSearchUnderThrowingFetch && helpRuntimeSearchUnderThrowingFetch && inProcessAppSearchUnderThrowingFetch,
      { pureSearchUnderThrowingFetch, helpRuntimeSearchUnderThrowingFetch, inProcessAppSearchUnderThrowingFetch });

    evaluate('writes', 'no non-session SQLite table content changed across the help requests',
      unexpectedTableChanges.length === 0 && changed.every((entry) => allowedLivenessTables.includes(entry.table)),
      { changedTables: changed.map((entry) => entry.table), unexpected: unexpectedTableChanges.map((entry) => entry.table) });
    evaluate('writes', 'help source file is untouched and responses declare readOnly/noAction/writes=false',
      sourceRawShaBefore === sourceRawShaAfter && coldBody?.meta?.readOnly === true
        && coldBody?.meta?.noAction === true && coldBody?.meta?.writes === false
        && status?.writes === false && status?.readOnly === true,
      { readOnly: coldBody?.meta?.readOnly, noAction: coldBody?.meta?.noAction, writes: coldBody?.meta?.writes, statusWrites: status?.writes ?? null });
    evaluate('writes', 'all write methods on the help search route are rejected with 403',
      ['POST', 'PUT', 'PATCH', 'DELETE'].every((method) => evidence.auth.writeMethods[method]?.status === 403),
      evidence.auth.writeMethods);

    const groupOk = (group) => evaluations.filter((entry) => entry.group === group).every((entry) => entry.ok);
    const groups = {};
    for (const group of [...new Set(evaluations.map((entry) => entry.group))]) groups[group] = groupOk(group);
    const failedEvaluations = evaluations.filter((entry) => !entry.ok).map((entry) => `${entry.group}: ${entry.name}`);
    evidence.evaluations = evaluations;
    evidence.result = {
      ok: evaluations.every((entry) => entry.ok),
      groups,
      failedEvaluations,
      verdict: failedEvaluations.length ? `FAIL: ${failedEvaluations.join('; ')}` : 'PASS',
      honesty: 'Unreviewed fixture benchmark: not independent content review; evidence written before assertions.',
    };
    evidence.ok = evidence.result.ok;
    evidence.limits = [
      'In-process loopback HTTP only: runtime listener is 127.0.0.1:<ephemeral port> in the same Node process; not a packaged app, clean install/upgrade or offline-target measurement.',
      'Cold first help request means the first help request in a fresh runtime object (lazy source load + bundle validation + index build). Node module/JIT warm-up, OS page cache and the loopback connection (already used for the auth flow) are warm; not a process cold start.',
      'Warm p50/p95/max are one recorded run of 262 queries x 10 rounds = 2620 sequential HTTP requests on the recorded host; they vary with host load and are not a UI/browser search latency claim.',
      'The loopback health baseline is public/unauthenticated context only; it does not include the auth session gate or help search work.',
      'No independent content review was performed: source.reviewed=false, coverage red, 18 critical articles pending review; benchmark.reviewed=false.',
      'Auth check uses a synthetic loopback test IdP and synthetic non-owner fixture; no real Google service, real account, real data or external network was contacted.',
      'The auth session gate updates shall_account_sessions.last_seen_at/idle_expires_at on authenticated requests; only that pre-existing session-liveness change appears in the DB snapshot diff. No help payload is stored in SQLite.',
      'HTTP uses global fetch (Node undici, keep-alive pool) with a guard that blocks non-loopback destinations; this is not an OS-level firewall proof.',
    ];

    // Evidence is written in finally before assertions surface a failure.

    const failed = evaluations.filter((entry) => !entry.ok);
    assert.equal(failed.length, 0,
      `V10 H07 runtime help benchmark gates failed: ${failed.map((entry) => `${entry.group}: ${entry.name}`).join('; ')}`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  } catch (error) {
    evidence.error = {
      message: String(error && error.message || error).slice(0, 2000),
      stack: String(error && error.stack || '').slice(0, 4000),
    };
    throw error;
  } finally {
    try { globalThis.fetch = realFetch ?? globalThis.fetch; } catch { /* best effort */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    }

    evidence.finishedAt = new Date().toISOString();
    evidence.generatedAt = new Date().toISOString();
    evidence.evaluations = evaluations;
    let serialized = JSON.stringify(evidence, null, 2);
    // Never persist a session token or the synthetic test client secret.
    if (ownerToken && serialized.includes(ownerToken)) serialized = serialized.split(ownerToken).join('[redacted-owner-session-token]');
    if (serialized.includes(CLIENT_SECRET)) serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-client-secret]');
    mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
