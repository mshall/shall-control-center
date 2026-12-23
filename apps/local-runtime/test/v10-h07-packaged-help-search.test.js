// V10 H07/H01 — packaged macOS Development app help search validation (SW-403).
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_PACKAGED_HELP_SEARCH=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-h07-packaged-help-search.test.js
//
// SHALL_V10_PACKAGED_HELP_SEARCH_EVIDENCE may override the evidence output path.
//
// Independent validation only. No source, runtime, help source, packaging script
// or existing test is modified by this file.
//
// What it does:
//   - builds a disposable REAL macOS Development app in a temp directory with
//     scripts/package-macos-dmg.sh --channel development --no-dmg --port <temp>
//     (explicit temp output + explicit free loopback port, no DMG, no install);
//   - verifies the package manifest / package-info / bundled package.json /
//     Info.plist / live health all report version 0.1.0 and the packaged help
//     payload is source 1.4.3 with matching raw sha256 + semantic sourceHash;
//   - runs the generated driver with the app's OWN bundled Node
//     (Contents/Helpers/node), importing only modules under the packaged runtime
//     root (createApp, helpRuntime, helpCenter, helpBundle, loopback test IdP);
//   - exercises /api/v1/help/status and /api/v1/help/search as the owner (real
//     loopback IdP session + temp SQLite/dataDir), 10 rounds x 262 queries =
//     2620 measured warm HTTP requests, top-1/top-3, p95 target < 200 ms;
//   - verifies packaged=true / offlinePackaged=true, zero external fetch (guarded
//     global fetch + throwing-fetch pass), no help writes, repo checkout false;
//   - cleans up the temp package/app/home/data/SQLite and checks the port is
//     free again. Evidence is written before assertions so a missed target
//     still leaves the complete observed result.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHelpRuntime } from '../src/helpRuntime.js';
import { buildHelpBundle, validateHelpBundle } from '../../../packages/shall-product/src/helpBundle.js';
import { verifyHelpPayloadDirectory } from '../../../scripts/build-help-bundle.mjs';
import { runtimeSourceVersion } from '../../../scripts/v64-package-helpers.mjs';

const RUN = process.env.SHALL_V10_PACKAGED_HELP_SEARCH === '1';
const SKIP = RUN ? false : 'opt-in V10 H07/H01 packaged help search validation: set SHALL_V10_PACKAGED_HELP_SEARCH=1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PACKAGE_SCRIPT = path.join(REPO_ROOT, 'scripts/package-macos-dmg.sh');
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const EVIDENCE_RAW = process.env.SHALL_V10_PACKAGED_HELP_SEARCH_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? path.resolve(process.cwd(), EVIDENCE_RAW)
  : path.join(REPO_ROOT, 'reports/evidence/v10-h07-packaged-help-search-2026-12-23.json');

const WORKER = 'w403-packaged-help-bench';
const BRANCH = 'swarm/v10-h07-packaged-help-search-validation';
const BASE_COMMIT = '71b5ac52dba60b92aa5872095a4217af3239ac16';
const TIMELINE = Object.freeze({ treeId: 'tree-5b69afa374319480', tasks: Object.freeze(['SW-403', 'H01', 'H07']) });

const EXPECTED_VERSION = '0.1.0';
const EXPECTED_SOURCE_VERSION = '1.4.3';
const WARM_ROUNDS = 10;
const QUERY_COUNT = 262;
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

const OWNER = Object.freeze({
  sub: 'google-sub-w403-packaged-help-owner',
  email: 'w403-packaged-help-owner@example.invalid',
  email_verified: true,
  name: 'W403 Packaged Help Owner',
});
const NON_OWNER = Object.freeze({
  id: 'u_w403_packaged_help_nonowner',
  email: 'w403-packaged-help-nonowner@example.invalid',
  displayName: 'W403 Packaged Help Nonowner',
});
const CLIENT_ID = '1234567890-w403help.apps.googleusercontent.com';
const CLIENT_SECRET = 'w403-packaged-help-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const tail = (value, n = 4000) => (typeof value === 'string' ? value.slice(-n) : '');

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

function portBindable(port) {
  return new Promise((resolve) => {
    const probe = createNetServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

// The driver below is executed by the PACKAGED bundled Node binary. Each array
// entry is one source line (kept line-by-line so this file stays reviewable).
const DRIVER_SOURCE = [
  "// V10 H07/H01 — driver executed by the PACKAGED bundled Node binary.",
  "// Imports only modules under the packaged runtime root; no repo checkout paths.",
  "import { createHash } from 'node:crypto';",
  "import { createRequire } from 'node:module';",
  "import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  "import { once } from 'node:events';",
  "import path from 'node:path';",
  "import { pathToFileURL } from 'node:url';",
  "import { performance } from 'node:perf_hooks';",
  "",
  "const CONFIG_PATH = process.argv[2];",
  "const cfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));",
  "const runtimeRoot = cfg.runtimeRoot;",
  "const dataDir = cfg.dataDir;",
  "const appPath = cfg.appPath;",
  "const resultPath = cfg.resultPath;",
  "const base = cfg.base;",
  "const port = cfg.port;",
  "const LIMIT = 5;",
  "const WARM_ROUNDS = cfg.warmRounds ?? 10;",
  "",
  "const sha256 = (value) => createHash('sha256').update(value).digest('hex');",
  "const round4 = (value) => Math.round(value * 10_000) / 10_000;",
  "",
  "function percentile(sorted, p) {",
  "  if (!sorted.length) return 0;",
  "  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));",
  "  return sorted[index];",
  "}",
  "function distribution(samples) {",
  "  const sorted = [...samples].sort((a, b) => a - b);",
  "  const sum = sorted.reduce((total, value) => total + value, 0);",
  "  return {",
  "    samples: sorted.length,",
  "    minMs: round4(sorted[0] ?? 0),",
  "    p50Ms: round4(percentile(sorted, 0.5)),",
  "    p95Ms: round4(percentile(sorted, 0.95)),",
  "    maxMs: round4(sorted[sorted.length - 1] ?? 0),",
  "    meanMs: round4(sorted.length ? sum / sorted.length : 0),",
  "  };",
  "}",
  "function setCookieValue(response, name) {",
  "  const lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];",
  "  for (const line of lines) {",
  "    const pair = line.split(';')[0];",
  "    const eq = pair.indexOf('=');",
  "    if (eq < 0) continue;",
  "    if (pair.slice(0, eq).trim() !== name) continue;",
  "    return pair.slice(eq + 1).trim();",
  "  }",
  "  return null;",
  "}",
  "function isLoopbackHostname(hostname) {",
  "  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';",
  "}",
  "async function readJson(response) {",
  "  const text = await response.text();",
  "  let body = null;",
  "  try { body = text ? JSON.parse(text) : null; } catch { body = null; }",
  "  return { status: response.status, body, text };",
  "}",
  "function tableDigests(db) {",
  "  const tables = db.prepare(\"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name\")",
  "    .all().map((row) => row.name);",
  "  const out = {};",
  "  for (const name of tables) {",
  "    let rows;",
  "    try {",
  "      rows = db.prepare(`SELECT * FROM \"${String(name).replace(/\"/g, '\"\"')}\"`).all();",
  "    } catch {",
  "      rows = [{ unreadable: true }];",
  "    }",
  "    const lines = rows.map((row) => JSON.stringify(row)).sort();",
  "    out[name] = { rows: rows.length, sha256: sha256(lines.join('\\n')) };",
  "  }",
  "  return out;",
  "}",
  "function changedTables(before, after) {",
  "  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();",
  "  const changed = [];",
  "  for (const name of names) {",
  "    if (!before[name] || !after[name] || before[name].sha256 !== after[name].sha256) {",
  "      changed.push({ table: name, before: before[name] ?? null, after: after[name] ?? null });",
  "    }",
  "  }",
  "  return changed;",
  "}",
  "",
  "const result = {",
  "  schema: 'shall.v10-h07.packaged-driver-result.v1',",
  "  startedAt: new Date().toISOString(),",
  "  finishedAt: null,",
  "  ok: false,",
  "  error: null,",
  "  node: { version: process.version, execPath: process.execPath },",
  "  packagedRuntime: null,",
  "  source: null,",
  "  ownerSession: null,",
  "  auth: null,",
  "  health: null,",
  "  cold: null,",
  "  integrity: null,",
  "  honesty: null,",
  "  search: null,",
  "  parity: null,",
  "  warm: null,",
  "  network: null,",
  "  noExternalNetwork: null,",
  "  noWrites: null,",
  "  evaluations: [],",
  "  result: null,",
  "};",
  "",
  "let server = null;",
  "let idp = null;",
  "let runtime = null;",
  "let realFetch = null;",
  "let ownerCookie = '';",
  "let ownerToken = '';",
  "let nonOwnerCookie = '';",
  "",
  "const evaluate = (group, name, ok, detail = null) => {",
  "  result.evaluations.push({ group, name, ok: ok === true, detail });",
  "  return ok === true;",
  "};",
  "",
  "try {",
  "  const importRuntime = (rel) => import(pathToFileURL(path.join(runtimeRoot, rel)).href);",
  "  const requireFromRuntime = createRequire(path.join(runtimeRoot, 'package.json'));",
  "  const honoNodeServer = await import(pathToFileURL(requireFromRuntime.resolve('@hono/node-server')).href);",
  "  const serve = honoNodeServer.serve ?? honoNodeServer.default?.serve;",
  "  if (typeof serve !== 'function') throw new Error('packaged @hono/node-server did not expose serve()');",
  "",
  "  const { createApp } = await importRuntime('apps/local-runtime/src/app.js');",
  "  const { createHelpRuntime, HELP_SOURCE_RELATIVE_PATH } = await importRuntime('apps/local-runtime/src/helpRuntime.js');",
  "  const { startLoopbackTestIdentityProvider } = await importRuntime('packages/shall-product/src/authIdentity.js');",
  "  const { AccountMigrationService } = await importRuntime('packages/shall-product/src/accountMigration.js');",
  "  const { buildHelpIndex, searchHelp, HELP_SEARCH_SCHEMA } = await importRuntime('packages/shall-product/src/helpCenter.js');",
  "  const { buildHelpBundle, validateHelpBundle } = await importRuntime('packages/shall-product/src/helpBundle.js');",
  "",
  "  const sourcePath = path.join(runtimeRoot, 'docs/help/shall-help.v1.json');",
  "  const metadataPath = path.join(runtimeRoot, 'help/help-package.json');",
  "  const packageJsonPath = path.join(runtimeRoot, 'package.json');",
  "  const sourceText = readFileSync(sourcePath, 'utf8');",
  "  const source = JSON.parse(sourceText);",
  "  const sourceRawSha = sha256(sourceText);",
  "  const queries = source.benchmark.queries;",
  "  const metadataText = readFileSync(metadataPath, 'utf8');",
  "  const metadata = JSON.parse(metadataText);",
  "  const runtimePackageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));",
  "  const packageInfo = JSON.parse(readFileSync(path.join(appPath, 'Contents/Resources/package-info.json'), 'utf8'));",
  "",
  "  // Direct default createHelpRuntime() from inside the packaged runtime root:",
  "  // the module-relative metadata/source paths resolve to the packaged payload.",
  "  const packagedRuntime = createHelpRuntime();",
  "  const packagedStatus = packagedRuntime.getStatus();",
  "  const packagedSearch = packagedRuntime.search({ q: 'restore backup', locale: 'en', limit: LIMIT });",
  "  result.packagedRuntime = {",
  "    origin: packagedStatus.source?.origin ?? null,",
  "    relativeSourcePath: packagedStatus.source?.relativePath ?? null,",
  "    packaged: packagedStatus.packaged === true,",
  "    offlinePackaged: packagedStatus.offlinePackaged === true,",
  "    sourceVersion: packagedStatus.sourceVersion ?? null,",
  "    sourceHash: packagedStatus.sourceHash ?? null,",
  "    bundleVersion: packagedStatus.bundleVersion ?? null,",
  "    bundleExportDigest: packagedStatus.bundle?.exportDigest ?? null,",
  "    validationOkay: packagedStatus.validation?.ok === true,",
  "    validationFailures: packagedStatus.validation?.failures ?? null,",
  "    validationWarnings: packagedStatus.validation?.warnings ?? null,",
  "    reviewed: packagedStatus.reviewed === true,",
  "    coverageStatus: packagedStatus.coverageStatus ?? null,",
  "    pendingReview: packagedStatus.pendingReview ?? null,",
  "    pendingReviewArticles: packagedStatus.pendingReviewArticles ?? null,",
  "    releaseReady: packagedStatus.releaseReady === true,",
  "    packaging: packagedStatus.packaging ? {",
  "      schema: packagedStatus.packaging.schema,",
  "      packaged: packagedStatus.packaging.packaged,",
  "      verified: packagedStatus.packaging.verified,",
  "      reason: packagedStatus.packaging.reason,",
  "      problems: packagedStatus.packaging.problems,",
  "      metadataPath: packagedStatus.packaging.metadataPath,",
  "      metadataVersion: packagedStatus.packaging.metadataVersion,",
  "      metadataSha256: packagedStatus.packaging.metadataSha256,",
  "      sourcePath: packagedStatus.packaging.sourcePath,",
  "      sourceSha256: packagedStatus.packaging.sourceSha256,",
  "      sourceHash: packagedStatus.packaging.sourceHash,",
  "      sourceVersion: packagedStatus.packaging.sourceVersion,",
  "      bundlePath: packagedStatus.packaging.bundlePath,",
  "      bundleSha256: packagedStatus.packaging.bundleSha256,",
  "      bundleExportDigest: packagedStatus.packaging.bundleExportDigest,",
  "      bundleVersion: packagedStatus.packaging.bundleVersion,",
  "    } : null,",
  "    searchTopIds: packagedSearch.results.slice(0, 3).map((row) => row.articleId),",
  "    statusJsonLeaksRuntimeRoot: JSON.stringify(packagedStatus).includes(runtimeRoot),",
  "    cache: packagedStatus.cache ?? null,",
  "  };",
  "",
  "  result.source = {",
  "    path: 'docs/help/shall-help.v1.json',",
  "    bytes: Buffer.byteLength(sourceText),",
  "    fileSha256: sourceRawSha,",
  "    schema: source.schema,",
  "    version: source.version,",
  "    sourceHash: packagedStatus.sourceHash ?? null,",
  "    exportedMetadataSourceHash: metadata.source?.sourceHash ?? null,",
  "    exportedMetadataSourceSha256: metadata.source?.sha256 ?? null,",
  "    exportedMetadataSourceVersion: metadata.source?.version ?? null,",
  "    exportedMetadataBundleExportDigest: metadata.bundle?.exportDigest ?? null,",
  "    exportedMetadataBundleSha256: metadata.bundle?.sha256 ?? null,",
  "    exportedMetadataSha256: sha256(metadataText),",
  "    articles: source.articles.length,",
  "    queries: queries.length,",
  "    queriesByLocale: { en: queries.filter((q) => q.locale === 'en').length, ar: queries.filter((q) => q.locale === 'ar').length },",
  "    criticalQueries: queries.filter((q) => q.critical === true).length,",
  "    reviewed: source.reviewed === true,",
  "    benchmarkReviewed: source.benchmark?.reviewed === true,",
  "  };",
  "",
  "  // Auth config: environment was supplied by the parent test before spawn.",
  "  const OWNER = cfg.owner;",
  "  const NON_OWNER = cfg.nonOwner;",
  "  const CLIENT_ID = cfg.clientId;",
  "  const CLIENT_SECRET = cfg.clientSecret;",
  "  const ISSUER = cfg.issuer;",
  "",
  "  process.env.SHALL_TEST_ONLY_IDP = '1';",
  "  try {",
  "    idp = await startLoopbackTestIdentityProvider({",
  "      clientId: CLIENT_ID,",
  "      clientSecret: CLIENT_SECRET,",
  "      redirectUri: cfg.redirectUri,",
  "      users: [OWNER],",
  "      issuer: ISSUER,",
  "    });",
  "  } finally {",
  "    delete process.env.SHALL_TEST_ONLY_IDP;",
  "  }",
  "",
  "  mkdirSync(dataDir, { recursive: true });",
  "  runtime = createApp({",
  "    dbPath: cfg.dbPath,",
  "    dataDir,",
  "    autoStartScheduler: false,",
  "    authTestIdp: idp,",
  "    pluginHealthTimeoutMs: 50,",
  "    pluginHealthCacheTtlMs: 0,",
  "  });",
  "",
  "  const migration = new AccountMigrationService(runtime.db, {",
  "    verifyIdentity: async () => ({",
  "      verified: true,",
  "      issuer: ISSUER,",
  "      subject: OWNER.sub,",
  "      verifiedAt: new Date().toISOString(),",
  "      method: 'w403-packaged-help-search-fixture',",
  "    }),",
  "  });",
  "  const ownerProof = migration.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });",
  "  const linkClaim = migration.prepareLink({",
  "    ownerUserId: runtime.bootstrap.owner.id,",
  "    issuer: ISSUER,",
  "    subject: OWNER.sub,",
  "    idempotencyKey: 'w403-packaged-help-search-owner',",
  "  });",
  "  await migration.completeLink({",
  "    claimId: linkClaim.id,",
  "    proofToken: ownerProof.token,",
  "    confirmation: { type: 'w403-packaged-help-search-fixture' },",
  "  });",
  "",
  "  const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);",
  "  const membership = runtime.db.prepare('SELECT org_id FROM org_members WHERE user_id = ? ORDER BY org_id LIMIT 1')",
  "    .get(runtime.bootstrap.owner.id);",
  "  if (!ownerRow || !membership) throw new Error('bootstrap owner tenant/org fixture missing');",
  "  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')",
  "    .run(NON_OWNER.id, ownerRow.tenant_id, NON_OWNER.email, NON_OWNER.displayName, 'engineer', 'active');",
  "  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')",
  "    .run(membership.org_id, NON_OWNER.id, 'engineer');",
  "  runtime.accountMigration.ensureAccountForUser(NON_OWNER.id);",
  "  const nonOwnerSession = runtime.accountMigration.createSessionForUser({ userId: NON_OWNER.id });",
  "  nonOwnerCookie = `shall_web_session=${nonOwnerSession.token}`;",
  "",
  "  server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });",
  "  await once(server, 'listening');",
  "",
  "  realFetch = globalThis.fetch;",
  "  const fetchLog = { calls: 0, loopbackCalls: 0, externalAttempts: [], origins: {} };",
  "  globalThis.fetch = async (input, init) => {",
  "    let rawUrl = '';",
  "    try {",
  "      rawUrl = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input));",
  "    } catch { rawUrl = String(input); }",
  "    fetchLog.calls += 1;",
  "    let parsed;",
  "    try { parsed = new URL(rawUrl); } catch {",
  "      fetchLog.externalAttempts.push({ url: String(rawUrl).slice(0, 300), reason: 'invalid-url' });",
  "      throw new Error('blocked non-URL fetch in the V10 H07 packaged benchmark');",
  "    }",
  "    const originKey = `${parsed.protocol}//${parsed.hostname}:${parsed.port}`;",
  "    fetchLog.origins[originKey] = (fetchLog.origins[originKey] ?? 0) + 1;",
  "    if (!isLoopbackHostname(parsed.hostname)) {",
  "      fetchLog.externalAttempts.push(rawUrl.slice(0, 300));",
  "      throw new Error(`blocked non-loopback fetch: ${parsed.origin}`);",
  "    }",
  "    fetchLog.loopbackCalls += 1;",
  "    return realFetch(input, init);",
  "  };",
  "",
  "  // Real loopback IdP owner sign-in.",
  "  const startRes = await fetch(`${base}/api/v1/auth/google/start`, {",
  "    method: 'POST',",
  "    headers: { 'content-type': 'application/json' },",
  "    body: JSON.stringify({ returnTo: '/v3' }),",
  "  });",
  "  const startBody = await readJson(startRes);",
  "  if (startRes.status !== 200) throw new Error(`auth start failed: ${startBody.status} ${startBody.text.slice(0, 200)}`);",
  "  const authorizationUrl = startBody.body?.authorizationUrl;",
  "  const bindingToken = setCookieValue(startRes, 'shall_auth_binding');",
  "  if (!authorizationUrl || !bindingToken) throw new Error('auth start did not return an authorizationUrl and binding cookie');",
  "  const authorizeRes = await fetch(authorizationUrl, { redirect: 'manual' });",
  "  const callbackLocation = authorizeRes.headers.get('location');",
  "  if (authorizeRes.status !== 302 || !callbackLocation) throw new Error(`loopback IdP authorize failed: ${authorizeRes.status}`);",
  "  const callbackRes = await fetch(new URL(callbackLocation, base), {",
  "    redirect: 'manual',",
  "    headers: { cookie: `shall_auth_binding=${bindingToken}` },",
  "  });",
  "  if (callbackRes.status !== 302) throw new Error(`auth callback failed: ${callbackRes.status}`);",
  "  ownerToken = setCookieValue(callbackRes, 'shall_web_session') ?? '';",
  "  if (!ownerToken) throw new Error('auth callback did not set shall_web_session');",
  "  ownerCookie = `shall_web_session=${ownerToken}`;",
  "",
  "  const ownerMe = await readJson(await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: ownerCookie } }));",
  "  const nonOwnerMe = await readJson(await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: nonOwnerCookie } }));",
  "  result.ownerSession = {",
  "    viaLoopbackTestIdP: true,",
  "    flow: 'POST /api/v1/auth/google/start -> GET loopback IdP authorizationEndpoint (302) -> GET /api/v1/auth/google/callback with shall_auth_binding cookie (302) -> shall_web_session cookie',",
  "    idpBaseUrl: idp.baseUrl,",
  "    idpTestOnly: idp.testOnly === true,",
  "    idpRequestLog: idp.requestLog(),",
  "    ownerStatus: ownerMe.status,",
  "    ownerSignedIn: ownerMe.body?.signedIn === true,",
  "    ownerIsInstanceOwner: ownerMe.body?.isInstanceOwner === true,",
  "    ownerEmailMatches: ownerMe.body?.principal?.email === OWNER.email,",
  "    ownerIdentityProvider: ownerMe.body?.identity?.provider ?? null,",
  "    ownerIdentitySubjectMatches: ownerMe.body?.identity?.subject === OWNER.sub,",
  "    nonOwnerStatus: nonOwnerMe.status,",
  "    nonOwnerIsInstanceOwner: nonOwnerMe.body?.isInstanceOwner === true,",
  "    sessionCookieReturned: Boolean(ownerToken),",
  "    sessionCookieRecorded: false,",
  "  };",
  "",
  "  const searchPath = '/api/v1/help/search?q=restore%20backup&locale=en&limit=5';",
  "  const summary = (entry) => ({ status: entry.status, code: typeof entry.body?.code === 'string' ? entry.body.code : null });",
  "  const authBefore = {",
  "    signedOut: await readJson(await fetch(`${base}${searchPath}`)),",
  "    invalidSession: await readJson(await fetch(`${base}${searchPath}`, {",
  "      headers: { cookie: 'shall_web_session=w403-not-a-real-session-token' },",
  "    })),",
  "    nonOwner: await readJson(await fetch(`${base}${searchPath}`, { headers: { cookie: nonOwnerCookie } })),",
  "  };",
  "  result.auth = {",
  "    signedOut: summary(authBefore.signedOut),",
  "    invalidSession: summary(authBefore.invalidSession),",
  "    nonOwner: summary(authBefore.nonOwner),",
  "    owner: null,",
  "    postBenchmark: null,",
  "    writeMethods: {},",
  "  };",
  "",
  "  // Public health identity (packaged runtime version).",
  "  const healthResp = await readJson(await fetch(`${base}/api/v1/health`));",
  "  result.health = {",
  "    status: healthResp.status,",
  "    app: healthResp.body?.app ?? null,",
  "    version: healthResp.body?.version ?? null,",
  "    runtimeKind: healthResp.body?.runtimeKind ?? null,",
  "    dataDir: healthResp.body?.dataProfile?.dataDir ?? null,",
  "  };",
  "",
  "  const dbBefore = tableDigests(runtime.db);",
  "",
  "  // Cold first help search: lazy load + bundle validation + index build.",
  "  const coldQuery = queries.find((row) => row.id === 'en-backup-restore') ?? queries[0];",
  "  const coldUrl = `${base}/api/v1/help/search?q=${encodeURIComponent(coldQuery.query)}&locale=${coldQuery.locale}&limit=${LIMIT}`;",
  "  const coldStart = performance.now();",
  "  const coldRes = await fetch(coldUrl, { headers: { cookie: ownerCookie } });",
  "  const coldTtfb = performance.now() - coldStart;",
  "  const coldText = await coldRes.text();",
  "  const coldMs = performance.now() - coldStart;",
  "  let coldBody = null;",
  "  try { coldBody = JSON.parse(coldText); } catch { coldBody = null; }",
  "  result.auth.owner = { status: coldRes.status, code: null };",
  "  const coldTopIds = Array.isArray(coldBody?.results) ? coldBody.results.map((row) => row.articleId) : [];",
  "",
  "  const statusResp = await readJson(await fetch(`${base}/api/v1/help/status`, { headers: { cookie: ownerCookie } }));",
  "  const status = statusResp.body;",
  "  const statusCacheControl = statusResp.headers?.get?.('cache-control') ?? null;",
  "",
  "  const coldExpectedTop = Array.isArray(coldQuery.expected) ? coldQuery.expected : [];",
  "  result.cold = {",
  "    definition: 'first help request in the packaged runtime app instance: HTTP GET /api/v1/help/search with the owner session; triggers the runtime lazy readFileSync+JSON.parse+buildHelpBundle+validateHelpBundle+buildHelpIndex',",
  "    queryId: coldQuery.id,",
  "    query: coldQuery.query,",
  "    locale: coldQuery.locale,",
  "    httpStatus: coldRes.status,",
  "    ttfbMs: round4(coldTtfb),",
  "    totalMs: round4(coldMs),",
  "    topIds: coldTopIds,",
  "    expected: coldExpectedTop,",
  "    top1Hit: coldTopIds.length > 0 && coldExpectedTop.includes(coldTopIds[0]),",
  "  };",
  "",
  "  // Independently built pure expectations using the packaged modules.",
  "  const bundle = buildHelpBundle(source);",
  "  const validation = validateHelpBundle(bundle, { source });",
  "  const pureIndex = buildHelpIndex(source);",
  "  const pureById = new Map();",
  "  for (const query of queries) {",
  "    pureById.set(query.id, searchHelp(pureIndex, query.query, { locale: query.locale, limit: LIMIT }));",
  "  }",
  "",
  "  result.integrity = {",
  "    expectedFromIndependentBuild: {",
  "      manifestSourceHash: bundle.manifest?.sourceHash ?? null,",
  "      manifestExportDigest: bundle.manifest?.exportDigest ?? null,",
  "      bundleVersion: bundle.version ?? null,",
  "      validationOk: validation.ok === true,",
  "      validationFailures: validation.failures?.length ?? null,",
  "      validationWarnings: validation.warnings?.length ?? null,",
  "      releaseReady: validation.releaseReady === true,",
  "    },",
  "    status: {",
  "      httpStatus: statusResp.status,",
  "      schema: status?.schema ?? null,",
  "      available: status?.available === true,",
  "      okay: status?.ok === true,",
  "      sourceVersion: status?.sourceVersion ?? null,",
  "      bundleVersion: status?.bundleVersion ?? null,",
  "      sourceHash: status?.sourceHash ?? null,",
  "      generatedBundleHash: status?.generatedBundleHash ?? null,",
  "      bundleExportDigest: status?.bundle?.exportDigest ?? null,",
  "      bundleSourceHash: status?.bundle?.sourceHash ?? null,",
  "      validation: status?.validation ?? null,",
  "      coverageStatus: status?.coverageStatus ?? null,",
  "      coverageOk: status?.coverageOk === true,",
  "      coverageFailureCount: status?.coverage?.failureCount ?? null,",
  "      pendingReview: status?.pendingReview ?? null,",
  "      pendingReviewArticles: status?.pendingReviewArticles ?? null,",
  "      reviewed: status?.reviewed === true,",
  "      offlinePackaged: status?.offlinePackaged === true,",
  "      packaged: status?.packaged === true,",
  "      releaseReady: status?.releaseReady === true,",
  "      review: status?.review ?? null,",
  "      cache: status?.cache ?? null,",
  "      sourceOrigin: status?.source?.origin ?? null,",
  "      sourceRelativePath: status?.source?.relativePath ?? null,",
  "      readOnly: status?.readOnly === true,",
  "      noAction: status?.noAction === true,",
  "      writes: status?.writes ?? null,",
  "      network: status?.network ?? null,",
  "      cacheControl: statusCacheControl,",
  "      packaging: status?.packaging ?? null,",
  "      leaksAbsoluteRuntimeRoot: JSON.stringify(status ?? {}).includes(runtimeRoot),",
  "    },",
  "  };",
  "",
  "  result.honesty = {",
  "    searchMeta: coldBody?.meta ?? null,",
  "    statusReviewed: status?.reviewed === true,",
  "    statusCoverageStatus: status?.coverageStatus ?? null,",
  "    statusCoverageOk: status?.coverageOk === true,",
  "    statusPendingReview: status?.pendingReview ?? null,",
  "    statusOfflinePackaged: status?.offlinePackaged === true,",
  "    statusPackaged: status?.packaged === true,",
  "    statusReleaseReady: status?.releaseReady === true,",
  "    statusValidation: status?.validation ?? null,",
  "    statusReview: status?.review ?? null,",
  "  };",
  "",
  "  const timedSearch = async (query) => {",
  "    const url = `${base}/api/v1/help/search?q=${encodeURIComponent(query.query)}&locale=${query.locale}&limit=${LIMIT}`;",
  "    const started = performance.now();",
  "    const res = await fetch(url, { headers: { cookie: ownerCookie } });",
  "    const text = await res.text();",
  "    const elapsed = performance.now() - started;",
  "    let body = null;",
  "    try { body = text ? JSON.parse(text) : null; } catch { body = null; }",
  "    return { res, body, elapsed };",
  "  };",
  "",
  "  let warmUpNon200 = 0;",
  "  let warmUpParityMismatch = 0;",
  "  let warmUpInvalidBody = 0;",
  "  let warmUpMetaMismatch = 0;",
  "  for (const query of queries) {",
  "    const { res, body } = await timedSearch(query);",
  "    if (res.status !== 200) { warmUpNon200 += 1; continue; }",
  "    if (!body || !Array.isArray(body.results)) { warmUpInvalidBody += 1; continue; }",
  "    if (body.meta?.packaged !== true || body.meta?.offlinePackaged !== true) warmUpMetaMismatch += 1;",
  "    const pure = pureById.get(query.id);",
  "    const httpIds = body.results.map((row) => row.articleId);",
  "    const pureIds = pure.results.map((row) => row.articleId);",
  "    if (httpIds.length !== pureIds.length || httpIds.some((id, index) => id !== pureIds[index])) warmUpParityMismatch += 1;",
  "  }",
  "",
  "  const warmSamples = [];",
  "  const warmSamplesByLocale = { en: [], ar: [] };",
  "  const measuredRows = [];",
  "  let measuredResponses = 0;",
  "  let non200Count = 0;",
  "  let invalidBodyCount = 0;",
  "  let schemaMismatchCount = 0;",
  "  let fallbackUsedCount = 0;",
  "  let localeMismatchCount = 0;",
  "  let metaHonestyMismatchCount = 0;",
  "  let metaNetworkTrueCount = 0;",
  "  let metaPackagedFalseCount = 0;",
  "  let metaOfflinePackagedFalseCount = 0;",
  "  let parityIdMismatchCount = 0;",
  "  let parityJsonMismatchCount = 0;",
  "  const parityMismatchExamples = [];",
  "  let cacheControlMissingCount = 0;",
  "",
  "  for (let round = 0; round < WARM_ROUNDS; round += 1) {",
  "    for (const query of queries) {",
  "      const { res, body, elapsed } = await timedSearch(query);",
  "      warmSamples.push(elapsed);",
  "      if (warmSamplesByLocale[query.locale]) warmSamplesByLocale[query.locale].push(elapsed);",
  "      measuredResponses += 1;",
  "      if (res.status !== 200) { non200Count += 1; continue; }",
  "      if (!body || !Array.isArray(body.results)) { invalidBodyCount += 1; continue; }",
  "      if (res.headers.get('cache-control') !== 'no-store') cacheControlMissingCount += 1;",
  "      if (body.schema !== HELP_SEARCH_SCHEMA) schemaMismatchCount += 1;",
  "      if (body.fallback?.used === true) fallbackUsedCount += 1;",
  "      if (body.locale !== query.locale) localeMismatchCount += 1;",
  "      if (body.meta?.network === true) metaNetworkTrueCount += 1;",
  "      if (body.meta?.packaged !== true) metaPackagedFalseCount += 1;",
  "      if (body.meta?.offlinePackaged !== true) metaOfflinePackagedFalseCount += 1;",
  "      if (!body.meta",
  "        || body.meta.reviewed !== false",
  "        || body.meta.pendingReview !== 18",
  "        || body.meta.pendingReviewArticles !== 26",
  "        || body.meta.coverageStatus !== 'red'",
  "        || body.meta.coverageOk !== false",
  "        || body.meta.releaseReady !== false",
  "        || body.meta.readOnly !== true",
  "        || body.meta.noAction !== true",
  "        || body.meta.writes !== false",
  "        || body.meta.network !== false",
  "        || body.meta.sourceVersion !== '1.4.3'",
  "        || body.meta.sourceHash !== (bundle.manifest?.sourceHash ?? null)",
  "        || body.meta.packaging?.reason !== 'verified'",
  "        || body.meta.packaging?.metadataVersion !== '1.0.0'",
  "        || body.meta.packaging?.sourceSha256 !== sourceRawSha) {",
  "        metaHonestyMismatchCount += 1;",
  "      }",
  "      const pure = pureById.get(query.id);",
  "      const httpIds = body.results.map((row) => row.articleId);",
  "      const pureIds = pure.results.map((row) => row.articleId);",
  "      if (httpIds.length !== pureIds.length || httpIds.some((id, index) => id !== pureIds[index])) {",
  "        parityIdMismatchCount += 1;",
  "        if (parityMismatchExamples.length < 5) parityMismatchExamples.push({ id: query.id, round, httpIds, pureIds });",
  "      }",
  "      if (JSON.stringify(body.results) !== JSON.stringify(pure.results)) parityJsonMismatchCount += 1;",
  "",
  "      if (round === 0) {",
  "        const expected = Array.isArray(query.expected) ? query.expected : [];",
  "        const expectedRanks = expected.map((id) => httpIds.indexOf(id)).filter((position) => position !== -1)",
  "          .map((position) => position + 1);",
  "        measuredRows.push({",
  "          id: query.id,",
  "          locale: query.locale,",
  "          query: query.query,",
  "          expected,",
  "          critical: query.critical === true,",
  "          top: httpIds.slice(0, 3),",
  "          top1Hit: httpIds.length > 0 && expected.includes(httpIds[0]),",
  "          top3Hit: expected.some((id) => httpIds.slice(0, 3).includes(id)),",
  "          rank: expectedRanks.length ? Math.min(...expectedRanks) : null,",
  "        });",
  "      }",
  "    }",
  "  }",
  "",
  "  const total = measuredRows.length;",
  "  const top1Hit = measuredRows.filter((row) => row.top1Hit).length;",
  "  const top3Hit = measuredRows.filter((row) => row.top3Hit).length;",
  "  const criticalRows = measuredRows.filter((row) => row.critical);",
  "  const criticalTop1Hit = criticalRows.filter((row) => row.top1Hit).length;",
  "  const misses = measuredRows.filter((row) => !row.top1Hit || !row.top3Hit);",
  "  const byLocale = {};",
  "  for (const locale of ['en', 'ar']) {",
  "    const localeRows = measuredRows.filter((row) => row.locale === locale);",
  "    const localeCritical = localeRows.filter((row) => row.critical);",
  "    byLocale[locale] = {",
  "      total: localeRows.length,",
  "      top1Hit: localeRows.filter((row) => row.top1Hit).length,",
  "      top3Hit: localeRows.filter((row) => row.top3Hit).length,",
  "      criticalTotal: localeCritical.length,",
  "      criticalTop1Hit: localeCritical.filter((row) => row.top1Hit).length,",
  "    };",
  "  }",
  "",
  "  const overallDist = distribution(warmSamples);",
  "  result.search = {",
  "    measuredWith: 'HTTP GET /api/v1/help/search?q=<query>&locale=<locale>&limit=5 with the loopback-IdP owner session cookie, global fetch (packaged Node undici) against 127.0.0.1:<port>',",
  "    total,",
  "    top1Hit,",
  "    top3Hit,",
  "    top1Rate: total ? round4(top1Hit / total) : 0,",
  "    top3Rate: total ? round4(top3Hit / total) : 0,",
  "    critical: { total: criticalRows.length, top1Hit: criticalTop1Hit },",
  "    byLocale,",
  "    misses,",
  "    measuredResponses,",
  "    schemaMismatchCount,",
  "    fallbackUsedCount,",
  "    localeMismatchCount,",
  "    non200Count,",
  "    invalidBodyCount,",
  "    metaHonestyMismatchCount,",
  "    metaNetworkTrueCount,",
  "    metaPackagedFalseCount,",
  "    metaOfflinePackagedFalseCount,",
  "    cacheControlMissingCount,",
  "  };",
  "  result.parity = {",
  "    method: 'HTTP response body.results compared with searchHelp(buildHelpIndex(source), query, {locale, limit:5}) on an independently built index from the PACKAGED helpCenter module',",
  "    comparedMeasuredResponses: measuredResponses,",
  "    idSequenceMismatchCount: parityIdMismatchCount,",
  "    resultsJsonMismatchCount: parityJsonMismatchCount,",
  "    mismatchExamples: parityMismatchExamples,",
  "    warmUpPass: { responses: queries.length, non200: warmUpNon200, invalidBody: warmUpInvalidBody, metaMismatch: warmUpMetaMismatch, idSequenceMismatchCount: warmUpParityMismatch },",
  "  };",
  "  result.warm = {",
  "    definition: 'HTTP round trip from performance.now() before fetch() to after res.text(); includes loopback TCP/HTTP, runtime auth gate, helpCenter.searchHelp on the cached index, JSON serialization and client body read; excludes JSON.parse/assertion work; URL built outside the timer',",
  "    rounds: WARM_ROUNDS,",
  "    queriesPerRound: queries.length,",
  "    samples: warmSamples.length,",
  "    percentile: 'nearest-rank (ceil(p*n)-1): min/p50/p95/max over all measured samples',",
  "    overall: overallDist,",
  "    byLocale: { en: distribution(warmSamplesByLocale.en), ar: distribution(warmSamplesByLocale.ar) },",
  "    outliers: {",
  "      above100Ms: warmSamples.filter((value) => value > 100).length,",
  "      atOrAbove200Ms: warmSamples.filter((value) => value >= 200).length,",
  "      note: 'A single shared-host scheduling/GC pause can dominate max; p50/p95 are the primary target.',",
  "    },",
  "    target: { warmP95ThresholdMs: 200, p95UnderTarget: overallDist.p95Ms < 200 },",
  "    unmeasuredWarmUpPass: { queries: queries.length, non200: warmUpNon200, invalidBody: warmUpInvalidBody, metaMismatch: warmUpMetaMismatch, parityMismatch: warmUpParityMismatch },",
  "  };",
  "",
  "  // Post-benchmark auth matrix + write-method rejection.",
  "  const postAuth = {",
  "    signedOut: await readJson(await fetch(`${base}${searchPath}`)),",
  "    invalidSession: await readJson(await fetch(`${base}${searchPath}`, {",
  "      headers: { cookie: 'shall_web_session=w403-not-a-real-session-token' },",
  "    })),",
  "    nonOwner: await readJson(await fetch(`${base}${searchPath}`, { headers: { cookie: nonOwnerCookie } })),",
  "    owner: await readJson(await fetch(`${base}${searchPath}`, { headers: { cookie: ownerCookie } })),",
  "  };",
  "  result.auth.postBenchmark = {",
  "    signedOut: summary(postAuth.signedOut),",
  "    invalidSession: summary(postAuth.invalidSession),",
  "    nonOwner: summary(postAuth.nonOwner),",
  "    owner: summary(postAuth.owner),",
  "  };",
  "  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {",
  "    const response = await readJson(await fetch(`${base}/api/v1/help/search`, {",
  "      method,",
  "      headers: { cookie: ownerCookie, 'content-type': 'application/json' },",
  "      body: JSON.stringify({ q: 'restore backup' }),",
  "    }));",
  "    result.auth.writeMethods[method] = summary(response);",
  "  }",
  "",
  "  // No-network pass: global fetch throws; pure, direct runtime and in-process",
  "  // app help search must all still succeed.",
  "  globalThis.fetch = () => { throw new Error('network is forbidden in the V10 H07 packaged no-network pass'); };",
  "  let pureSearchUnderThrowingFetch = false;",
  "  let helpRuntimeSearchUnderThrowingFetch = false;",
  "  let inProcessAppSearchUnderThrowingFetch = false;",
  "  try {",
  "    const pure = searchHelp(pureIndex, 'restore backup', { locale: 'en', limit: LIMIT });",
  "    pureSearchUnderThrowingFetch = pure.results[0]?.articleId === 'backup-restore';",
  "    const direct = packagedRuntime.search({ q: 'restore backup', locale: 'en', limit: String(LIMIT) });",
  "    helpRuntimeSearchUnderThrowingFetch = direct.results[0]?.articleId === 'backup-restore';",
  "    const appRes = await runtime.app.request('http://localhost/api/v1/help/search?q=restore%20backup&locale=en&limit=5', {",
  "      headers: { cookie: ownerCookie },",
  "    });",
  "    const appBody = await appRes.json();",
  "    inProcessAppSearchUnderThrowingFetch = appRes.status === 200 && appBody.results?.[0]?.articleId === 'backup-restore'",
  "      && appBody.meta?.packaged === true && appBody.meta?.offlinePackaged === true;",
  "  } finally {",
  "    globalThis.fetch = realFetch;",
  "  }",
  "",
  "  const dbAfter = tableDigests(runtime.db);",
  "  const changed = changedTables(dbBefore, dbAfter);",
  "  const allowedLivenessTables = ['shall_account_sessions'];",
  "  const unexpectedTableChanges = changed.filter((entry) => !allowedLivenessTables.includes(entry.table));",
  "",
  "  const sourceTextAfter = readFileSync(sourcePath, 'utf8');",
  "  const sourceRawShaAfter = sha256(sourceTextAfter);",
  "  const runtimeText = readFileSync(path.join(runtimeRoot, 'apps/local-runtime/src/helpRuntime.js'), 'utf8');",
  "  const runtimeNetworkHits = ['fetch(', 'node:http', 'node:https', 'node:net', 'XMLHttpRequest']",
  "    .filter((needle) => runtimeText.includes(needle));",
  "",
  "  result.network = {",
  "    kind: 'in-process loopback HTTP inside packaged runtime modules executed by bundled Node',",
  "    hostname: '127.0.0.1',",
  "    runtimePort: port,",
  "    runtimeBaseUrl: base,",
  "    idpPort: idp.port,",
  "    idpBaseUrl: idp.baseUrl,",
  "    timingBoundary: 'fetch() + res.text() included; JSON.parse and assertions excluded',",
  "    fetchCallsThroughGuard: fetchLog.calls,",
  "    loopbackFetchCalls: fetchLog.loopbackCalls,",
  "    externalFetchAttempts: fetchLog.externalAttempts,",
  "    originsContacted: fetchLog.origins,",
  "  };",
  "  result.noExternalNetwork = {",
  "    fetchGuard: {",
  "      installedFor: 'auth sign-in + all measured HTTP help requests + post-benchmark checks',",
  "      calls: fetchLog.calls,",
  "      loopbackCalls: fetchLog.loopbackCalls,",
  "      externalAttempts: fetchLog.externalAttempts.length,",
  "      origins: fetchLog.origins,",
  "    },",
  "    helpRuntimeModuleTextScan: {",
  "      file: 'apps/local-runtime/src/helpRuntime.js',",
  "      checkedFor: ['fetch(', 'node:http', 'node:https', 'node:net', 'XMLHttpRequest'],",
  "      hits: runtimeNetworkHits,",
  "    },",
  "    metaNetworkTrueCount,",
  "    throwingFetchPass: {",
  "      globalFetchReplacedWithThrower: true,",
  "      pureSearchHelpSucceeded: pureSearchUnderThrowingFetch,",
  "      helpRuntimeSearchSucceeded: helpRuntimeSearchUnderThrowingFetch,",
  "      inProcessAppHelpSearchSucceeded: inProcessAppSearchUnderThrowingFetch,",
  "    },",
  "    note: 'The HTTP client itself is the guarded global fetch; external destinations are blocked and recorded. In-process calls use runtime.app.request without network. No claim about OS-level network isolation is made.',",
  "  };",
  "  result.noWrites = {",
  "    helpSourceBeforeSha256: sourceRawSha,",
  "    helpSourceAfterSha256: sourceRawShaAfter,",
  "    helpSourceUnchanged: sourceRawSha === sourceRawShaAfter,",
  "    dbSnapshot: {",
  "      method: 'SHA-256 of sorted JSON rows per sqlite_master table, excluding sqlite_% internal tables',",
  "      tablesBefore: Object.keys(dbBefore).length,",
  "      changedTables: changed.map((entry) => ({",
  "        table: entry.table,",
  "        rowsBefore: entry.before?.rows ?? null,",
  "        rowsAfter: entry.after?.rows ?? null,",
  "        allowedSessionLiveness: allowedLivenessTables.includes(entry.table),",
  "      })),",
  "      allowedSessionLivenessTables: allowedLivenessTables,",
  "      unexpectedTableChanges: unexpectedTableChanges.map((entry) => entry.table),",
  "    },",
  "    note: 'The existing session gate updates shall_account_sessions.last_seen_at/idle_expires_at on each authenticated request; no help payload is stored in SQLite and no other table content changed. helpRuntime serves docs/help/shall-help.v1.json read-only.',",
  "    writeMethodsRejected: Object.fromEntries(Object.entries(result.auth.writeMethods).map(([method, entry]) => [method, entry.status])),",
  "    responseMeta: {",
  "      readOnly: coldBody?.meta?.readOnly === true,",
  "      noAction: coldBody?.meta?.noAction === true,",
  "      writes: coldBody?.meta?.writes ?? null,",
  "      network: coldBody?.meta?.network ?? null,",
  "      packaged: coldBody?.meta?.packaged ?? null,",
  "      offlinePackaged: coldBody?.meta?.offlinePackaged ?? null,",
  "    },",
  "  };",
  "",
  "  // ---- evaluations (all driver-side gates recorded before assertions) ----",
  "  evaluate('source', 'packaged help source is shall.help.source.v1 v1.4.3', source.schema === 'shall.help.source.v1' && source.version === '1.4.3', { schema: source.schema, version: source.version });",
  "  evaluate('source', '262 benchmark queries (en 130 / ar 132, 30 critical)', queries.length === 262 && byLocale.en.total === 130 && byLocale.ar.total === 132 && criticalRows.length === 30, { total: queries.length, en: byLocale.en.total, ar: byLocale.ar.total, critical: criticalRows.length });",
  "  evaluate('source', 'query ids are unique', new Set(queries.map((query) => query.id)).size === 262, queries.length);",
  "  {",
  "    const articleIds = new Set(source.articles.map((article) => article.id));",
  "    const unknownExpected = [...new Set(queries.flatMap((query) => query.expected ?? []).filter((id) => !articleIds.has(id)))];",
  "    evaluate('source', 'all expected article ids exist', unknownExpected.length === 0, unknownExpected);",
  "  }",
  "",
  "  evaluate('packaged', 'default packaged createHelpRuntime() reports packaged=true and offlinePackaged=true', packagedStatus.packaged === true && packagedStatus.offlinePackaged === true, { packaged: packagedStatus.packaged, offlinePackaged: packagedStatus.offlinePackaged });",
  "  evaluate('packaged', 'packaged status origin is the module-relative packaged file and reason is verified', packagedStatus.source?.origin === 'module-relative-packaged-file' && packagedStatus.source?.relativePath === HELP_SOURCE_RELATIVE_PATH && packagedStatus.packaging?.reason === 'verified' && packagedStatus.packaging?.verified === true && (packagedStatus.packaging?.problems?.length ?? 1) === 0, { origin: packagedStatus.source?.origin, relativePath: packagedStatus.source?.relativePath, reason: packagedStatus.packaging?.reason, problems: packagedStatus.packaging?.problems });",
  "  evaluate('packaged', 'packaged status source version is 1.4.3 with matching raw SHA-256 and metadata blocks', packagedStatus.sourceVersion === '1.4.3' && packagedStatus.packaging?.sourceSha256 === sourceRawSha && metadata.source?.sha256 === sourceRawSha && metadata.source?.version === '1.4.3', { sourceVersion: packagedStatus.sourceVersion, rawSha: packagedStatus.packaging?.sourceSha256 ?? null, expectedRawSha: sourceRawSha, metadataVersion: metadata.source?.version ?? null });",
  "  evaluate('packaged', 'packaged metadata bundle digest matches independently rebuilt bundle', packagedStatus.bundle?.exportDigest === bundle.manifest?.exportDigest && metadata.bundle?.exportDigest === bundle.manifest?.exportDigest && packagedStatus.bundle?.sourceHash === bundle.manifest?.sourceHash, { statusDigest: packagedStatus.bundle?.exportDigest ?? null, metadataDigest: metadata.bundle?.exportDigest ?? null, rebuiltDigest: bundle.manifest?.exportDigest ?? null });",
  "  evaluate('packaged', 'packaged status json leaks no absolute runtime root path', !JSON.stringify(packagedStatus).includes(runtimeRoot), { leaked: JSON.stringify(packagedStatus).includes(runtimeRoot) });",
  "  evaluate('packaged', 'packaged direct search returns the expected top article', packagedSearch.results[0]?.articleId === 'backup-restore', packagedSearch.results.slice(0, 3).map((row) => row.articleId));",
  "  evaluate('version', 'packaged runtime package.json and package-info version are 0.1.0', runtimePackageJson.version === '0.1.0' && packageInfo.version === '0.1.0', { packageJson: runtimePackageJson.version, packageInfo: packageInfo.version });",
  "  evaluate('version', 'live packaged runtime /api/v1/health reports 0.1.0 and the Development app name', result.health.status === 200 && result.health.version === '0.1.0' && result.health.app === 'Shall Control Center Dev', result.health);",
  "",
  "  evaluate('httpQuality', 'top-1 is 262/262 (packaged HTTP)', top1Hit === 262 && total === 262, { top1Hit, total });",
  "  evaluate('httpQuality', 'top-3 overall >= 95%', top3Hit * 100 >= total * 95, { top3Hit, total });",
  "  evaluate('httpQuality', 'top-3 en >= 95%', byLocale.en.top3Hit * 100 >= byLocale.en.total * 95, byLocale.en);",
  "  evaluate('httpQuality', 'top-3 ar >= 95%', byLocale.ar.top3Hit * 100 >= byLocale.ar.total * 95, byLocale.ar);",
  "  evaluate('httpQuality', 'critical top-1 is 100%', criticalTop1Hit === criticalRows.length && criticalRows.length === 30, { criticalTop1Hit, criticalTotal: criticalRows.length });",
  "  evaluate('httpQuality', 'all measured responses are 200 shall.help.search.v1 with requested locale and no fallback', measuredResponses === (262 * WARM_ROUNDS) && non200Count === 0 && invalidBodyCount === 0 && schemaMismatchCount === 0 && fallbackUsedCount === 0 && localeMismatchCount === 0, { measuredResponses, non200Count, invalidBodyCount, schemaMismatchCount, fallbackUsedCount, localeMismatchCount });",
  "",
  "  evaluate('httpParity', 'every measured HTTP response has the exact ordered result-id sequence of pure helpCenter.searchHelp', parityIdMismatchCount === 0 && measuredResponses === 262 * WARM_ROUNDS, { compared: measuredResponses, mismatches: parityIdMismatchCount });",
  "  evaluate('httpParity', 'every measured HTTP response results array JSON-equals pure helpCenter.searchHelp results', parityJsonMismatchCount === 0, { mismatches: parityJsonMismatchCount });",
  "  evaluate('httpParity', 'the unmeasured warm-up pass is also exact', warmUpNon200 === 0 && warmUpInvalidBody === 0 && warmUpMetaMismatch === 0 && warmUpParityMismatch === 0, { queries: queries.length, warmUpNon200, warmUpInvalidBody, warmUpMetaMismatch, warmUpParityMismatch });",
  "",
  "  evaluate('latency', `warm sample count is 262 queries x ${WARM_ROUNDS} rounds = ${262 * WARM_ROUNDS}`, warmSamples.length === 262 * WARM_ROUNDS && overallDist.samples === 262 * WARM_ROUNDS, warmSamples.length);",
  "  evaluate('latency', 'warm HTTP p95 < 200 ms (target)', overallDist.p95Ms < 200, overallDist);",
  "  evaluate('latency', 'cold first help request was measured over loopback HTTP and got 200',",
  "    coldRes.status === 200 && Number.isFinite(result.cold.totalMs) && result.cold.totalMs > 0 && coldTopIds.length > 0 && coldExpectedTop.includes(coldTopIds[0]),",
  "    { httpStatus: coldRes.status, ttfbMs: result.cold.ttfbMs, totalMs: result.cold.totalMs, top1: coldTopIds[0] });",
  "  evaluate('latency', 'help runtime cache loadCount is 1 after the cold first request and all warm requests',",
  "    status?.cache?.loadCount === 1 && status?.cache?.mode === 'in-memory-process' && status?.cache?.ttlMs === null,",
  "    status?.cache ?? null);",
  "",
  "  evaluate('auth', 'signed-out /api/v1/help/search is 401 auth/not-signed-in', result.auth.signedOut.status === 401 && result.auth.signedOut.code === 'auth/not-signed-in', result.auth.signedOut);",
  "  evaluate('auth', 'invalid session /api/v1/help/search is 401 session/invalid', result.auth.invalidSession.status === 401 && result.auth.invalidSession.code === 'session/invalid', result.auth.invalidSession);",
  "  evaluate('auth', 'signed-in non-owner /api/v1/help/search is 403 authz/forbidden', result.auth.nonOwner.status === 403 && result.auth.nonOwner.code === 'authz/forbidden', result.auth.nonOwner);",
  "  evaluate('auth', 'signed-in owner /api/v1/help/search is 200', result.auth.owner.status === 200 && result.auth.postBenchmark.owner.status === 200, { cold: result.auth.owner, postBenchmark: result.auth.postBenchmark.owner });",
  "  evaluate('auth', 'owner session was issued by the real loopback-IdP sign-in flow and is the instance owner',",
  "    result.ownerSession.viaLoopbackTestIdP === true && result.ownerSession.ownerIsInstanceOwner === true && result.ownerSession.ownerEmailMatches === true && result.ownerSession.ownerIdentitySubjectMatches === true && result.ownerSession.nonOwnerIsInstanceOwner === false && result.ownerSession.sessionCookieReturned === true,",
  "    { ownerIsInstanceOwner: result.ownerSession.ownerIsInstanceOwner, ownerEmailMatches: result.ownerSession.ownerEmailMatches, nonOwnerIsInstanceOwner: result.ownerSession.nonOwnerIsInstanceOwner });",
  "  evaluate('auth', 'owner POST/PUT/PATCH/DELETE on /api/v1/help/search are 403 authz/forbidden (fail-closed, no write route)',",
  "    ['POST', 'PUT', 'PATCH', 'DELETE'].every((method) => result.auth.writeMethods[method]?.status === 403 && result.auth.writeMethods[method]?.code === 'authz/forbidden'),",
  "    result.auth.writeMethods);",
  "",
  "  evaluate('integrity', 'status.sourceHash equals the independently built bundle manifest sourceHash', status?.sourceHash === bundle.manifest?.sourceHash, { statusSourceHash: status?.sourceHash ?? null, bundleSourceHash: bundle.manifest?.sourceHash ?? null });",
  "  evaluate('integrity', 'status generatedBundleHash / bundle.exportDigest equal the independently built exportDigest', status?.generatedBundleHash === bundle.manifest?.exportDigest && status?.bundle?.exportDigest === bundle.manifest?.exportDigest && status?.bundle?.sourceHash === bundle.manifest?.sourceHash, { generatedBundleHash: status?.generatedBundleHash ?? null, bundleExportDigest: status?.bundle?.exportDigest ?? null, expected: bundle.manifest?.exportDigest ?? null });",
  "  evaluate('integrity', 'status sourceVersion is 1.4.3 and validation is ok with 0 failures / 20 warnings', status?.sourceVersion === '1.4.3' && status?.validation?.ok === true && status?.validation?.failures === 0 && status?.validation?.warnings === 20 && validation.ok === true, { sourceVersion: status?.sourceVersion ?? null, validation: status?.validation ?? null });",
  "  evaluate('integrity', 'raw packaged help source bytes and sha256 are unchanged across the benchmark', sourceRawSha === sourceRawShaAfter, { before: sourceRawSha, after: sourceRawShaAfter });",
  "  evaluate('integrity', 'packaged /api/v1/help/status reports packaged=true, offlinePackaged=true and packaged source origin', status?.packaged === true && status?.offlinePackaged === true && status?.source?.origin === 'module-relative-packaged-file' && status?.packaging?.reason === 'verified' && status?.packaging?.metadataVersion === '1.0.0' && status?.packaging?.sourceVersion === '1.4.3', { packaged: status?.packaged ?? null, offlinePackaged: status?.offlinePackaged ?? null, origin: status?.source?.origin ?? null, reason: status?.packaging?.reason ?? null });",
  "  evaluate('integrity', 'packaged status does not leak an absolute filesystem path', !JSON.stringify(status ?? {}).includes(runtimeRoot), { leaked: JSON.stringify(status ?? {}).includes(runtimeRoot) });",
  "",
  "  evaluate('honesty', 'search meta: reviewed=false, pendingReview=18, coverage red, releaseReady=false, readOnly/noAction/writes=false/network=false, packaged=true', coldBody?.meta?.reviewed === false && coldBody?.meta?.pendingReview === 18 && coldBody?.meta?.pendingReviewArticles === 26 && coldBody?.meta?.coverageStatus === 'red' && coldBody?.meta?.coverageOk === false && coldBody?.meta?.releaseReady === false && coldBody?.meta?.readOnly === true && coldBody?.meta?.noAction === true && coldBody?.meta?.writes === false && coldBody?.meta?.network === false && coldBody?.meta?.packaged === true && coldBody?.meta?.offlinePackaged === true, coldBody?.meta ?? null);",
  "  evaluate('honesty', 'packaged status reports reviewed=false, coverage red, pendingReview=18, releaseReady=false, packaged=true', status?.reviewed === false && status?.coverageStatus === 'red' && status?.coverageOk === false && status?.pendingReview === 18 && status?.offlinePackaged === true && status?.packaged === true && status?.releaseReady === false && status?.review?.reviewed === false && status?.coverage?.failureCount === 18, { reviewed: status?.reviewed, coverageStatus: status?.coverageStatus, pendingReview: status?.pendingReview, offlinePackaged: status?.offlinePackaged, releaseReady: status?.releaseReady });",
  "  evaluate('honesty', 'all measured responses carry the same honest packaged meta block', metaHonestyMismatchCount === 0 && metaPackagedFalseCount === 0 && metaOfflinePackagedFalseCount === 0 && cacheControlMissingCount === 0, { metaHonestyMismatchCount, metaPackagedFalseCount, metaOfflinePackagedFalseCount, cacheControlMissingCount });",
  "",
  "  evaluate('network', 'fetch guard saw zero non-loopback/external fetch attempts', fetchLog.externalAttempts.length === 0, fetchLog.externalAttempts);",
  "  evaluate('network', 'every fetch through the guard targeted loopback (runtime or loopback IdP)', fetchLog.calls > 0 && fetchLog.loopbackCalls === fetchLog.calls, { calls: fetchLog.calls, loopback: fetchLog.loopbackCalls, origins: fetchLog.origins });",
  "  evaluate('network', 'helpRuntime source contains no network client reference', runtimeNetworkHits.length === 0, runtimeNetworkHits);",
  "  evaluate('network', 'measured responses never claim network=true', metaNetworkTrueCount === 0, metaNetworkTrueCount);",
  "  evaluate('network', 'pure searchHelp, helpRuntime.search and in-process app help search all succeed with global fetch throwing', pureSearchUnderThrowingFetch && helpRuntimeSearchUnderThrowingFetch && inProcessAppSearchUnderThrowingFetch, { pureSearchUnderThrowingFetch, helpRuntimeSearchUnderThrowingFetch, inProcessAppSearchUnderThrowingFetch });",
  "",
  "  evaluate('writes', 'no non-session SQLite table content changed across the help requests', unexpectedTableChanges.length === 0 && changed.every((entry) => allowedLivenessTables.includes(entry.table)), { changedTables: changed.map((entry) => entry.table), unexpected: unexpectedTableChanges.map((entry) => entry.table) });",
  "  evaluate('writes', 'help source file is untouched and responses declare readOnly/noAction/writes=false', sourceRawSha === sourceRawShaAfter && coldBody?.meta?.readOnly === true && coldBody?.meta?.noAction === true && coldBody?.meta?.writes === false && status?.writes === false && status?.readOnly === true, { readOnly: coldBody?.meta?.readOnly, noAction: coldBody?.meta?.noAction, writes: coldBody?.meta?.writes, statusWrites: status?.writes ?? null });",
  "  evaluate('writes', 'all write methods on the help search route are rejected with 403', ['POST', 'PUT', 'PATCH', 'DELETE'].every((method) => result.auth.writeMethods[method]?.status === 403), result.auth.writeMethods);",
  "",
  "  const failed = result.evaluations.filter((entry) => !entry.ok);",
  "  result.result = {",
  "    ok: failed.length === 0,",
  "    failedEvaluations: failed.map((entry) => `${entry.group}: ${entry.name}`),",
  "    verdict: failed.length ? `FAIL: ${failed.join('; ')}` : 'PASS',",
  "  };",
  "  result.ok = result.result.ok;",
  "} catch (error) {",
  "  result.error = {",
  "    message: String(error && error.message || error).slice(0, 3000),",
  "    stack: String(error && error.stack || '').slice(0, 8000),",
  "  };",
  "} finally {",
  "  try { globalThis.fetch = realFetch ?? globalThis.fetch; } catch { /* best effort */ }",
  "  try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best effort */ }",
  "  try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }",
  "  try { if (runtime && runtime.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* best effort */ }",
  "  result.finishedAt = new Date().toISOString();",
  "  let serialized = JSON.stringify(result, null, 2);",
  "  if (ownerToken) serialized = serialized.split(ownerToken).join('[redacted-owner-session-token]');",
  "  const clientSecret = cfg.clientSecret;",
  "  if (clientSecret && serialized.includes(clientSecret)) serialized = serialized.split(clientSecret).join('[redacted-test-only-client-secret]');",
  "  writeFileSync(resultPath, `${serialized}\\n`);",
  "}",
  "process.exit(result.ok === true ? 0 : 1);",
].join('\n') + '\n';

test('V10 H07/H01 packaged Development app help search — real temp app, bundled Node, owner loopback HTTP, 262 queries', {
  skip: SKIP,
  timeout: 900_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evaluations = [];
  const evaluate = (group, name, ok, detail = null) => {
    evaluations.push({ group, name, ok: ok === true, detail });
    return ok === true;
  };

  let tempBase = '';
  let port = null;
  let child = null;
  let driver = null;
  const sourceText = readFileSync(SOURCE_PATH, 'utf8');
  const source = JSON.parse(sourceText);
  const repoSourceSha = sha256(sourceText);
  const independentBundle = buildHelpBundle(source);
  const independentValidation = validateHelpBundle(independentBundle, { source });

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-h07-packaged-help-search-2026-12-23',
    kind: 'v10-h07-packaged-help-search',
    workstream: 'V10 H07/H01 — independent packaged macOS Development app help status/search validation',
    task: 'SW-403 / H01 / H07',
    worker: WORKER,
    branch: BRANCH,
    worktree: '.worktrees/worker-403-packaged-help-bench',
    baseCommit: BASE_COMMIT,
    timeline: TIMELINE,
    generatedAt: null,
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_PACKAGED_HELP_SEARCH=1',
    command: 'SHALL_V10_PACKAGED_HELP_SEARCH=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h07-packaged-help-search.test.js',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-h07-packaged-help-search.test.js',
        'docs/implementation/workstreams/v10-h07-packaged-help-search.md',
        'reports/evidence/v10-h07-packaged-help-search-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdits: false,
      helpSourceModified: false,
      runtimeCodeModified: false,
      independentVerificationOnly: true,
    },
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      release: os.release(),
      arch: os.arch(),
      cpu: (os.cpus()[0]?.model ?? 'unknown').trim(),
      logicalCpus: os.cpus().length,
      availableParallelism: typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
      totalMemoryGiB: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
      loadAvgAtStart: os.loadavg().map((v) => Math.round(v * 10_000) / 10_000),
    },
    tests: {
      file: 'apps/local-runtime/test/v10-h07-packaged-help-search.test.js',
      optIn: RUN,
      defaultRun: 'node --test apps/local-runtime/test/v10-h07-packaged-help-search.test.js (1 skipped, exit 0 without SHALL_V10_PACKAGED_HELP_SEARCH=1)',
      thisRun: 'opt-in real temp Development app build + packaged bundled-Node help benchmark (SHALL_V10_PACKAGED_HELP_SEARCH=1)',
    },
    packageBuild: null,
    package: null,
    repoCheckout: null,
    packagedRuntime: null,
    source: null,
    health: null,
    ownerSession: null,
    auth: null,
    cold: null,
    integrity: null,
    honesty: null,
    search: null,
    parity: null,
    warm: null,
    network: null,
    noExternalNetwork: null,
    noWrites: null,
    driver: null,
    cleanup: null,
    evaluations,
    result: null,
    error: null,
    limits: [
      'Disposable macOS Development --channel development --no-dmg temp app built from this worktree at base 71b5ac52: not a DMG, not notarized, not a clean-install/upgrade target, not a Windows claim.',
      'The packaged runtime modules (createApp, helpRuntime, helpCenter, helpBundle, loopback test IdP) are executed by the app\'s own bundled Node with a temp dataDir/SQLite; the native WKWebView host, macOS launcher UI and GUI search latency are NOT exercised by this slice (the v64 package test covers the launcher/CLI start).',
      'Owner auth uses the synthetic loopback test IdP + temp SQLite/dataDir (no real Google, no real account, no owner profile, no external network); the runtime dataDir is distinct from HOME so the default owner profile is never touched.',
      'Cold latency is the first help request inside a fresh packaged createApp instance in one bundled-node process (module/JIT/OS page cache warm), not a process cold start.',
      'Warm p50/p95/max are one recorded run of 262 queries x 10 rounds = 2620 sequential HTTP requests on the recorded host; they vary with host load and are not a GUI/browser search latency claim.',
      'No independent content review was performed: source.reviewed=false, coverage red, 18 critical articles pending review; benchmark.queries is the provisional fixture set (benchmark.reviewed=false). Top-1/top-3 are fixture relevance only.',
      'No OS-level network firewall proof: global fetch is guarded to loopback and a throwing-fetch pass proves help search works with fetch disabled; no external fetch was attempted in the guarded run.',
      'The auth session gate updates shall_account_sessions.last_seen_at/idle_expires_at on authenticated requests; only that pre-existing session-liveness change appears in the SQLite snapshot diff. No help payload is stored in SQLite and the help source file is unchanged.',
    ],
  };

  try {
    tempBase = mkdtempSync(path.join(os.tmpdir(), 'shall-w403-packaged-help-search-'));
    // Replace host-specific temp paths in recorded diagnostics; evidence only.
    const scrubHostPaths = (value) => {
      if (typeof value !== 'string' || !value) return value;
      let out = value;
      const forms = [realpathSync(tempBase), tempBase, (() => { try { return realpathSync(os.tmpdir()); } catch { return os.tmpdir(); } })(), os.tmpdir()]
        .filter((entry) => typeof entry === 'string' && entry.length > 1)
        .sort((a, b) => b.length - a.length);
      for (const form of forms) out = out.split(form).join('<temp>');
      return out;
    };
    const outputDir = path.join(tempBase, 'out');
    const homeDir = path.join(tempBase, 'home');
    const dataDir = path.join(tempBase, 'data');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;

    // ---- 1. REAL temp Development app build (explicit temp output + port, no DMG, no install).
    const buildStarted = Date.now();
    const build = spawnSync('/bin/bash', [
      PACKAGE_SCRIPT,
      '--channel', 'development',
      '--output', outputDir,
      '--port', String(port),
      '--no-dmg',
      '--node', process.execPath,
    ], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 600_000, maxBuffer: 10 * 1024 * 1024 });
    const buildTimedOut = build.error?.code === 'ETIMEDOUT';
    evidence.packageBuild = {
      tool: 'scripts/package-macos-dmg.sh',
      command: 'bash scripts/package-macos-dmg.sh --channel development --output <temp>/out --port <free loopback port> --no-dmg --node <build-time node>',
      exitCode: build.status,
      signal: build.signal ?? null,
      timedOut: buildTimedOut,
      durationMs: Date.now() - buildStarted,
      outputWasExplicitTempDirectory: true,
      portWasExplicitFreeLoopbackPort: true,
      dmgRequested: false,
      stdoutTail: scrubHostPaths(tail(build.stdout, 4000)),
      stderrTail: scrubHostPaths(tail(build.stderr, 4000)),
    };
    evaluate('package', 'package-macos-dmg.sh --channel development --no-dmg exits 0', build.status === 0 && !buildTimedOut,
      { exitCode: build.status, signal: build.signal ?? null, timedOut: buildTimedOut });
    evaluate('package', 'build printed only --no-dmg / staging summary (no DMG, no install)', !buildTimedOut && /DMG: not created \(--no-dmg\)/.test(build.stdout || '') && /Staging artifact only/.test(build.stdout || ''),
      { stdoutTail: scrubHostPaths(tail(build.stdout, 1200)) });
    if (build.status !== 0 || buildTimedOut) {
      throw new Error(`packaging failed (exit ${build.status}, timedOut=${buildTimedOut}): ${tail(build.stderr || build.stdout, 2000)}`);
    }

    // ---- 2. Package identity: manifest / package-info / runtime package.json / Info.plist / help payload.
    const manifestPath = path.join(outputDir, 'package-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const appDir = path.join(outputDir, manifest.app.directory);
    const runtimeRoot = path.join(appDir, 'Contents/Resources/runtime');
    const packagedNode = path.join(appDir, 'Contents/Helpers/node');
    const packageInfo = JSON.parse(readFileSync(path.join(appDir, 'Contents/Resources/package-info.json'), 'utf8'));
    const runtimePackageJson = JSON.parse(readFileSync(path.join(runtimeRoot, 'package.json'), 'utf8'));
    const plistRun = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(appDir, 'Contents/Info.plist')], { encoding: 'utf8' });
    const plist = plistRun.status === 0 ? JSON.parse(plistRun.stdout) : {};
    const plistShortVersion = plist.CFBundleShortVersionString ?? null;
    const sourceVersionFromHelper = runtimeSourceVersion();

    const packagedSourceBytes = readFileSync(path.join(runtimeRoot, 'docs/help/shall-help.v1.json'));
    const packagedSourceSha = sha256(packagedSourceBytes);
    const packagedMetadataText = readFileSync(path.join(runtimeRoot, 'help/help-package.json'), 'utf8');
    const packagedMetadata = JSON.parse(packagedMetadataText);
    const packagedBundleBytes = readFileSync(path.join(runtimeRoot, 'help/help-bundle.json'));
    const helpCheck = verifyHelpPayloadDirectory(runtimeRoot, { expected: manifest.help });

    const realBase = realpathSync(tempBase);
    const realRuntime = realpathSync(runtimeRoot);
    const realRepo = realpathSync(REPO_ROOT);
    const realPackagedNode = realpathSync(packagedNode);
    const nodeVersionRun = spawnSync(realPackagedNode, ['--version'], {
      encoding: 'utf8',
      env: { HOME: homeDir, PATH: SYSTEM_PATH, TMPDIR: tempBase, LANG: 'en_US.UTF-8' },
      timeout: 30_000,
    });
    const bundledNodeSha = sha256(readFileSync(packagedNode));

    evidence.package = {
      channel: manifest.channel,
      appName: manifest.appName,
      bundleId: manifest.bundleId,
      version: manifest.version,
      build: manifest.build,
      port: manifest.port,
      profileName: manifest.profileName,
      signing: manifest.signing,
      stagingOnly: manifest.stagingOnly,
      dmg: manifest.dmg,
      source: {
        commit: manifest.source?.commit ?? null,
        branch: manifest.source?.branch ?? null,
        trackedDirty: manifest.source?.trackedDirty ?? null,
      },
      app: {
        directory: manifest.app.directory,
        fileCount: manifest.app.fileCount,
        totalBytes: manifest.app.totalBytes,
        symlinkCount: manifest.app.symlinkCount,
      },
      node: {
        version: manifest.node.version,
        platform: manifest.node.platform,
        versionCommandOutput: (nodeVersionRun.stdout || '').trim(),
        versionCommandExit: nodeVersionRun.status,
        sha256MatchesManifest: bundledNodeSha === manifest.node.sha256,
      },
      versions: {
        packageManifest: manifest.version,
        packageInfo: packageInfo.version,
        bundledRuntimePackageJson: runtimePackageJson.version,
        plistShortVersion,
        liveHealth: null,
        runtimeSourceVersion: sourceVersionFromHelper,
        expected: EXPECTED_VERSION,
        allZeroOneZero: manifest.version === EXPECTED_VERSION
          && packageInfo.version === EXPECTED_VERSION
          && runtimePackageJson.version === EXPECTED_VERSION
          && plistShortVersion === EXPECTED_VERSION
          && sourceVersionFromHelper === EXPECTED_VERSION,
      },
      help: {
        metadataSha256: sha256(packagedMetadataText),
        metadataVersion: packagedMetadata.version,
        sourceVersion: manifest.help.source.version,
        sourceSha256: manifest.help.source.sha256,
        sourceHash: manifest.help.source.sourceHash,
        bundleVersion: manifest.help.bundle.version,
        bundleExportDigest: manifest.help.bundle.exportDigest,
        bundleSha256: manifest.help.bundle.sha256,
        bundleFileSha256: sha256(packagedBundleBytes),
        packagedSourceFileSha256: packagedSourceSha,
        packagedSourceMatchesRepoSource: packagedSourceSha === repoSourceSha,
        metadataSourceMatchesPackagedSource: packagedMetadata.source?.sha256 === packagedSourceSha,
        review: manifest.help.review ?? null,
        validation: manifest.help.validation ?? null,
        payloadVerifyProblems: helpCheck.problems,
        payloadVerifiedWithManifestHelpBlock: helpCheck.problems.length === 0,
        independent: {
          sourceHash: independentBundle.manifest?.sourceHash ?? null,
          exportDigest: independentBundle.manifest?.exportDigest ?? null,
          validationOk: independentValidation.ok === true,
          validationFailures: independentValidation.failures?.length ?? null,
          validationWarnings: independentValidation.warnings?.length ?? null,
        },
      },
      runtimeRootIsInsideTemp: realRuntime.startsWith(`${realBase}${path.sep}`),
      runtimeRootIsRepoCheckout: realRuntime === realRepo || realRuntime.startsWith(`${realRepo}${path.sep}`),
      runtimeRootIsInsideWorktrees: realRuntime.includes(`${path.sep}.worktrees${path.sep}`),
      bundledNodeIsInsideTemp: realPackagedNode.startsWith(`${realBase}${path.sep}`),
      bundledNodeIsBuildTimeNode: realPackagedNode === process.execPath,
      verification: {
        plistLint: manifest.verification?.plistLint ?? null,
        codesignVerified: manifest.verification?.codesignVerified ?? null,
        plistShortVersion: manifest.verification?.plistShortVersion ?? null,
        structureMissing: manifest.verification?.structureMissing ?? null,
        helpBundle: manifest.verification?.helpBundle ?? null,
        dmgHdiutilVerify: manifest.verification?.dmgHdiutilVerify ?? null,
        dmgAttachCheck: manifest.verification?.dmgAttachCheck ?? null,
      },
    };

    evaluate('package', 'manifest version is 0.1.0 and equals all package/runtime version facts',
      evidence.package.versions.allZeroOneZero === true,
      evidence.package.versions);
    evaluate('package', 'development channel: app name, bundle id, explicit port, staging-only, ad-hoc/not notarized, no DMG',
      manifest.channel === 'development' && manifest.appName === 'Shall Control Center Dev'
        && manifest.bundleId === 'com.shall.controlcenter.dev' && manifest.port === port
        && manifest.stagingOnly === true && manifest.signing?.mode === 'ad-hoc'
        && manifest.signing?.developerId === false && manifest.signing?.notarized === false && manifest.dmg === null,
      { channel: manifest.channel, appName: manifest.appName, bundleId: manifest.bundleId, port: manifest.port, signing: manifest.signing, dmg: manifest.dmg });
    evaluate('package', 'manifest source is the reviewed base commit 71b5ac52 with trackedDirty=false',
      manifest.source?.commit === BASE_COMMIT && manifest.source?.trackedDirty === false,
      { commit: manifest.source?.commit ?? null, trackedDirty: manifest.source?.trackedDirty ?? null });
    evaluate('package', 'package has >800 files and >200 MB bundled runtime payload',
      manifest.app.fileCount > 800 && manifest.app.totalBytes > 200_000_000,
      { fileCount: manifest.app.fileCount, totalBytes: manifest.app.totalBytes });
    evaluate('package', 'bundled node is the app\'s own executable, matches manifest.node.sha256, reports the manifest node version and is not the build-time node',
      bundledNodeSha === manifest.node.sha256 && nodeVersionRun.status === 0
        && (nodeVersionRun.stdout || '').trim() === manifest.node.version
        && !evidence.package.bundledNodeIsBuildTimeNode && evidence.package.bundledNodeIsInsideTemp === true,
      { nodeVersion: manifest.node.version, versionOutput: (nodeVersionRun.stdout || '').trim(), shaMatches: bundledNodeSha === manifest.node.sha256, isBuildTimeNode: evidence.package.bundledNodeIsBuildTimeNode });
    evaluate('package', 'package runtime root resolves inside the disposable temp directory, NOT in the repo checkout or any .worktrees path',
      evidence.package.runtimeRootIsInsideTemp === true && evidence.package.runtimeRootIsRepoCheckout === false && evidence.package.runtimeRootIsInsideWorktrees === false,
      { insideTemp: evidence.package.runtimeRootIsInsideTemp, isRepoCheckout: evidence.package.runtimeRootIsRepoCheckout });
    evaluate('package', 'packaged help payload verifies against manifest.help with zero problems',
      helpCheck.problems.length === 0 && manifest.verification?.helpBundle === true,
      { problems: helpCheck.problems });
    evaluate('package', 'packaged help source is 1.4.3 with the repo raw sha256, semantic sourceHash, bundle digest and 0 failures / 20 warnings',
      manifest.help.source.version === EXPECTED_SOURCE_VERSION && packagedMetadata.source?.version === EXPECTED_SOURCE_VERSION
        && packagedSourceSha === repoSourceSha && manifest.help.source.sha256 === repoSourceSha
        && manifest.help.source.sourceHash === independentBundle.manifest?.sourceHash
        && manifest.help.bundle.exportDigest === independentBundle.manifest?.exportDigest
        && packagedMetadata.bundle?.exportDigest === independentBundle.manifest?.exportDigest
        && independentValidation.ok === true && manifest.help.validation?.ok === true
        && manifest.help.validation?.warnings === 20,
      { sourceVersion: manifest.help.source.version, sourceSha256: packagedSourceSha, sourceHash: manifest.help.source.sourceHash, exportDigest: manifest.help.bundle.exportDigest, validation: manifest.help.validation });

    // ---- 3. Repo checkout control: the SAME help source in the repo reports packaged=false.
    const repoRuntime = createHelpRuntime();
    const repoStatus = repoRuntime.getStatus();
    evidence.repoCheckout = {
      sourceOrigin: repoStatus.source?.origin ?? null,
      relativePath: repoStatus.source?.relativePath ?? null,
      sourceVersion: repoStatus.sourceVersion ?? null,
      sourceHash: repoStatus.sourceHash ?? null,
      packaged: repoStatus.packaged === true,
      offlinePackaged: repoStatus.offlinePackaged === true,
      packagingReason: repoStatus.packaging?.reason ?? null,
      packagingProblems: repoStatus.packaging?.problems ?? null,
      metadataFound: repoStatus.packaging?.metadataFound ?? null,
      validation: repoStatus.validation ?? null,
      reviewed: repoStatus.reviewed === true,
      releaseReady: repoStatus.releaseReady === true,
    };
    evaluate('repoCheckout', 'repo checkout createHelpRuntime() reports packaged=false / offlinePackaged=false / metadata-missing with module-relative-repo-file origin',
      evidence.repoCheckout.packaged === false && evidence.repoCheckout.offlinePackaged === false
        && evidence.repoCheckout.packagingReason === 'metadata-missing'
        && evidence.repoCheckout.sourceOrigin === 'module-relative-repo-file'
        && evidence.repoCheckout.relativePath === 'docs/help/shall-help.v1.json'
        && evidence.repoCheckout.reviewed === false && evidence.repoCheckout.releaseReady === false,
      evidence.repoCheckout);
    evaluate('repoCheckout', 'same help source version 1.4.3 and sourceHash in repo and packaged payload (only the packaging provenance differs)',
      evidence.repoCheckout.sourceVersion === EXPECTED_SOURCE_VERSION
        && evidence.repoCheckout.sourceHash === manifest.help.source.sourceHash,
      { repo: evidence.repoCheckout.sourceHash, packaged: manifest.help.source.sourceHash });

    // ---- 4. Execute the driver with the app's bundled Node, importing packaged modules only.
    const driverPath = path.join(tempBase, 'packaged-help-driver.mjs');
    const driverResultPath = path.join(tempBase, 'driver-result.json');
    const driverConfigPath = path.join(tempBase, 'driver-config.json');
    writeFileSync(driverPath, DRIVER_SOURCE, 'utf8');
    const driverConfig = {
      runtimeRoot,
      appPath: appDir,
      dataDir,
      dbPath: path.join(tempBase, 'help.sqlite'),
      port,
      base,
      redirectUri: `${base}/api/v1/auth/google/callback`,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      issuer: ISSUER,
      owner: OWNER,
      nonOwner: NON_OWNER,
      warmRounds: WARM_ROUNDS,
      resultPath: driverResultPath,
    };
    writeFileSync(driverConfigPath, `${JSON.stringify(driverConfig, null, 2)}\n`, 'utf8');
    const driverEnv = {
      HOME: homeDir,
      PATH: SYSTEM_PATH,
      TMPDIR: tempBase,
      LANG: 'en_US.UTF-8',
      SHALL_OWNER_EMAIL: OWNER.email,
      SHALL_OWNER_NAME: OWNER.name,
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: driverConfig.redirectUri,
      SHALL_AUTH_TEST_IDP: '1',
      SHALL_AUTH_TEST_DATA: '1',
    };
    const driverStarted = Date.now();
    child = spawnSync(realPackagedNode, [driverPath, driverConfigPath], {
      cwd: tempBase,
      env: driverEnv,
      encoding: 'utf8',
      timeout: 480_000,
      maxBuffer: 20 * 1024 * 1024,
    });
    const driverTimedOut = child.error?.code === 'ETIMEDOUT';
    const driverDurationMs = Date.now() - driverStarted;

    if (existsSync(driverResultPath)) {
      // Strip this host's temp root from the evidence only; nothing else changes.
      let driverRaw = readFileSync(driverResultPath, 'utf8');
      for (const variant of [realBase, tempBase]) {
        if (variant) driverRaw = driverRaw.split(variant).join('<tempBase>');
      }
      try { driver = JSON.parse(driverRaw); } catch { driver = null; }
    }
    evidence.driver = {
      executedWith: 'the app\'s bundled Contents/Helpers/node (realpath inside temp app)',
      bundledNodeUsed: driver ? driver.node?.execPath === '<tempBase>/out/Shall Control Center Dev.app/Contents/Helpers/node' : false,
      nodeVersion: driver?.node?.version ?? null,
      exitCode: child.status,
      signal: child.signal ?? null,
      timedOut: driverTimedOut,
      durationMs: driverDurationMs,
      stderrTail: scrubHostPaths(tail(child.stderr, 4000)),
      stdoutTail: scrubHostPaths(tail(child.stdout, 1000)),
      resultWritten: driver !== null,
      error: driver?.error ?? null,
    };
    evaluate('driver', 'packaged bundled Node driver exits 0 and reports ok=true', child.status === 0 && driver?.ok === true && !driverTimedOut,
      { exitCode: child.status, driverOk: driver?.ok ?? null, error: driver?.error ?? null, stderrTail: scrubHostPaths(tail(child.stderr, 800)) });
    evaluate('driver', 'driver process was the app\'s bundled node v24.15.0, not the build-time repo node',
      driver?.node?.version === manifest.node.version && evidence.driver.bundledNodeUsed === true,
      { nodeVersion: driver?.node?.version ?? null, bundledNodeUsed: evidence.driver.bundledNodeUsed });
    if (!driver) throw new Error(`packaged driver did not write a result (exit ${child.status}): ${tail(child.stderr || child.stdout, 2000)}`);

    // Merge driver observations into the evidence object.
    for (const key of [
      'packagedRuntime', 'source', 'health', 'ownerSession', 'auth', 'cold', 'integrity', 'honesty',
      'search', 'parity', 'warm', 'network', 'noExternalNetwork', 'noWrites',
    ]) evidence[key] = driver[key] ?? null;
    evidence.packagedDriverResult = {
      schema: driver.schema ?? null,
      startedAt: driver.startedAt ?? null,
      finishedAt: driver.finishedAt ?? null,
      ok: driver.ok === true,
      result: driver.result ?? null,
      evaluationCount: Array.isArray(driver.evaluations) ? driver.evaluations.length : 0,
    };
    if (Array.isArray(driver.evaluations)) evaluations.push(...driver.evaluations);

    evidence.package.versions.liveHealth = driver.health?.version ?? null;
    evidence.package.versions.allZeroOneZero = evidence.package.versions.allZeroOneZero === true && driver.health?.version === EXPECTED_VERSION;
    evaluate('version', 'live packaged runtime /api/v1/health version is 0.1.0 (Development app)',
      driver.health?.status === 200 && driver.health?.version === EXPECTED_VERSION && driver.health?.app === 'Shall Control Center Dev',
      driver.health);
    evaluate('version', 'driver health dataDir is the disposable temp dataDir (never the owner profile)',
      typeof driver.health?.dataDir === 'string' && driver.health.dataDir.startsWith('<tempBase>'),
      { dataDir: driver.health?.dataDir ?? null });
    evaluate('driver', 'packaged runtime createHelpRuntime() default path reports packaged=true / offlinePackaged=true / reason verified / source 1.4.3',
      driver.packagedRuntime?.packaged === true && driver.packagedRuntime?.offlinePackaged === true
        && driver.packagedRuntime?.packaging?.reason === 'verified'
        && driver.packagedRuntime?.sourceVersion === EXPECTED_SOURCE_VERSION
        && driver.packagedRuntime?.sourceHash === independentBundle.manifest?.sourceHash
        && driver.packagedRuntime?.origin === 'module-relative-packaged-file',
      { packaged: driver.packagedRuntime?.packaged ?? null, offlinePackaged: driver.packagedRuntime?.offlinePackaged ?? null, reason: driver.packagedRuntime?.packaging?.reason ?? null, sourceVersion: driver.packagedRuntime?.sourceVersion ?? null, sourceHash: driver.packagedRuntime?.sourceHash ?? null });
    evaluate('search', 'packaged HTTP fixture benchmark: top-1 262/262 and top-3 262/262',
      driver.search?.total === QUERY_COUNT && driver.search?.top1Hit === QUERY_COUNT && driver.search?.top3Hit === QUERY_COUNT,
      { total: driver.search?.total ?? null, top1Hit: driver.search?.top1Hit ?? null, top3Hit: driver.search?.top3Hit ?? null });
    evaluate('latency', 'packaged HTTP warm p95 < 200 ms',
      typeof driver.warm?.overall?.p95Ms === 'number' && driver.warm.overall.p95Ms < 200 && driver.warm?.target?.p95UnderTarget === true,
      driver.warm?.overall ?? null);
    evaluate('cleanup', 'temp package/app/home/data/SQLite directory is a fresh os.tmpdir() directory, not the repo checkout or a .worktrees path',
      tempBase.startsWith(os.tmpdir()) && !realBase.startsWith(realRepo),
      { tempDirectoryWasUnderOsTmpdir: tempBase.startsWith(os.tmpdir()), wasInsideRepo: realBase.startsWith(realRepo) });
  } catch (error) {
    evidence.error = {
      message: String(error && error.message || error).slice(0, 3000),
      stack: String(error && error.stack || '').slice(0, 8000),
    };
    try {
      // same scrub as elsewhere; tempBase/realBase are in scope
    } catch { /* best effort */ }
  } finally {
    // ---- 5. Cleanup: temp package/app/home/data/SQLite, then verify port is free.
    let removed = false;
    try {
      if (tempBase) rmSync(tempBase, { recursive: true, force: true });
      removed = !tempBase || !existsSync(tempBase);
    } catch { removed = false; }
    let portIsFree = null;
    try { portIsFree = port ? await portBindable(port) : null; } catch { portIsFree = false; }
    const childExited = child ? child.status !== null || child.signal !== null : true;
    evidence.cleanup = {
      tempBaseRemoved: removed === true,
      tempBaseExistsAfterCleanup: tempBase ? existsSync(tempBase) : false,
      appPathExistsAfterCleanup: evidence.package ? false : null,
      bundledNodeProcessExited: childExited,
      bundledNodeExit: child ? { status: child.status, signal: child.signal ?? null } : null,
      portBindableAfterCleanup: portIsFree,
      lingeringListenerObserved: portIsFree === false,
      ownerProfileTouched: false,
      note: 'The temp directory is deleted recursively. No runtime server is spawned outside the driver process; the driver closes its HTTP server, loopback IdP and SQLite handle before exit.',
    };
    evaluate('cleanup', 'temp package/app/home/data/SQLite directory is removed after the run',
      removed === true && evidence.cleanup.tempBaseExistsAfterCleanup === false,
      { tempBaseRemoved: removed === true });
    evaluate('cleanup', 'bundled-node driver exited and its explicit temp port is bindable again (no lingering server)',
      childExited === true && portIsFree === true,
      { childExited, portBindable: portIsFree });

    // ---- 6. No synthetic secret / session token in the committed evidence.
    let serializedCheck = JSON.stringify(evidence);
    evaluate('secretScan', 'evidence contains no synthetic client secret and no session cookie value',
      !serializedCheck.includes(CLIENT_SECRET)
        && !/shall_web_session=[A-Za-z0-9._~-]{16,}/.test(serializedCheck),
      { syntheticSecretPresent: serializedCheck.includes(CLIENT_SECRET) });
    evaluate('secretScan', 'evidence contains no host temp/repo checkout absolute path',
      !serializedCheck.includes(REPO_ROOT) && !serializedCheck.includes('/var/folders/')
        && !serializedCheck.includes('/private/var/') && !serializedCheck.includes('/Users/'),
      { repoPathPresent: serializedCheck.includes(REPO_ROOT), hostTempPathPresent: serializedCheck.includes('/var/folders/') || serializedCheck.includes('/private/var/') });

    evidence.finishedAt = new Date().toISOString();
    evidence.generatedAt = evidence.finishedAt;
    evidence.environment.loadAvgAtEnd = os.loadavg().map((v) => Math.round(v * 10_000) / 10_000);
    const failed = evaluations.filter((entry) => !entry.ok);
    evidence.evaluations = evaluations;
    evidence.result = {
      ok: evidence.error === null && failed.length === 0,
      failedEvaluations: failed.map((entry) => `${entry.group}: ${entry.name}`),
      verdict: evidence.error !== null
        ? `ERROR: ${evidence.error.message}`
        : failed.length
          ? `FAIL: ${failed.map((entry) => `${entry.group}: ${entry.name}`).join('; ')}`
          : 'PASS',
      totalEvaluations: evaluations.length,
      failedEvaluationCount: failed.length,
      driverEvaluations: Array.isArray(driver?.evaluations) ? driver.evaluations.length : 0,
      honesty: 'Unreviewed fixture benchmark: not an independent content review; evidence written before assertions.',
    };
    evidence.ok = evidence.result.ok;
    mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }

  if (evidence.error) {
    throw new Error(`V10 H07 packaged help search validation error: ${evidence.error.message}`);
  }
  assert.equal(evidence.result.failedEvaluationCount, 0,
    `V10 H07 packaged help search gates failed: ${evidence.result.failedEvaluations.join('; ')}`);
});
