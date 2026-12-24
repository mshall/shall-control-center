// V7.1 P0-10 / R01 — independent release-provenance runtime validation
// (SW-378/P0-10/R01, branch swarm/v7-p010-release-provenance-validation).
//
// Black-box against the real local-runtime app: a temp SQLite FILE through all
// 70 migrations, a temp dataDir, a temp managed update root with synthetic
// local candidates only, and the gated loopback test IdP for a real owner
// session plus a real signed-in non-owner. The owner update routes are the real
// /api/v1/updates/{status,check,preview,apply,rollback,channel} handlers.
//
// What this file can prove: the routes report the facts they actually have
// (version / effective flags / migration count), never claim a signature for a
// dev source run, accept only local synthetic manifests, and enforce the
// content-updater refusals (app bundle, tamper, wrong channel, consent).
// What it cannot prove is recorded in the accompanying report: releaseProvenance
// is not wired to any runtime route, and the content updater has no signing /
// notarization / provenance gate. Those are asserted honestly as gaps, not
// silently turned into passes.
//
// No real network, code signing, notarization, installed app, owner profile or
// secret is used. All bytes are synthetic; every temp directory is removed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import {
  APP_BUNDLE_DISABLED_STATEMENT,
  UPDATE_CENTER_AUTO_INSTALL_SUPPORTED,
} from '../src/updateCenter.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  RELEASE_CHANNEL_PLAN,
  evaluateReleaseProvenance,
} from '../../../packages/shall-product/src/releaseProvenance.js';
import {
  SOURCE_TO_BUILD_MANIFEST_SCHEMA,
  assembleSourceToBuildManifest,
  validateSourceToBuildManifest,
} from '../../../packages/shall-product/src/sourceToBuildManifest.js';
import { validateUpdateManifest } from '../../../packages/shall-product/src/updatePolicy.js';
import { initializeInstall } from '../../../scripts/shall-updates.mjs';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TESTS = 'apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js';

// SW-484 / W378-G2: the owner update routes now require a verified detached
// signature. This synthetic in-memory key is test-only (never bundled).
const UPDATE_SIGNING_KIT = createUpdateSigningTestKit();
const CLIENT_ID = '1234567890-w378test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret; assembled from parts below.
const CLIENT_SECRET = ['w378', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-3781', email: 'w378-owner@example.invalid', email_verified: true,
  name: 'W378 Owner', picture: 'https://example.invalid/w378-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-3782', email: 'w378-second@example.invalid', email_verified: true,
  name: 'W378 Second', picture: 'https://example.invalid/w378-second.png',
});

// The gated loopback IdP is the only network hop (127.0.0.1, random port).
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const UPDATE_ROUTES = Object.freeze([
  ['GET', '/api/v1/updates/status'],
  ['POST', '/api/v1/updates/check'],
  ['POST', '/api/v1/updates/preview'],
  ['POST', '/api/v1/updates/apply'],
  ['POST', '/api/v1/updates/rollback'],
  ['POST', '/api/v1/updates/channel'],
]);

// Synthetic plain-content payload. Tamper content below has the SAME byte
// length, so the refusal is a real sha256 mismatch, not only a size mismatch.
const CANDIDATE_CONTENT = 'export const w378SyntheticFeature = "valid";\n';
const TAMPERED_CONTENT = 'export const w378SyntheticFeature = "V0LID";\n';
assert.equal(Buffer.byteLength(TAMPERED_CONTENT), Buffer.byteLength(CANDIDATE_CONTENT));

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// ---------------------------------------------------------------------------
// Auth + runtime harness
// ---------------------------------------------------------------------------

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
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text };
  };
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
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
      verifiedAt: new Date().toISOString(), method: 'w378-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w378-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w378-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime per test: temp SQLite FILE (70 migrations asserted), temp
 * dataDir, autoStartScheduler:false, the gated loopback IdP, owner session and
 * (optionally) a real signed-in non-owner account in the same tenant.
 */
async function withRuntime(run, { nonowner = false } = {}) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w378-p010-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7HostResourceFacts: () => ({}),
      updateSigningTrust: UPDATE_SIGNING_KIT.updateSigningTrust,
    });
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70,
      'the temp SQLite file must be through all 70 migrations');

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    let second = null;
    if (nonowner) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w378_second', ?, 'W378 Second Org')")
        .run(ownerRow.tenant_id);
      db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w378_second', ?, ?, 'W378 Second', 'org_owner', 'active')")
        .run(ownerRow.tenant_id, SECOND_USER.email);
      db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w378_second', 'u_w378_second', 'org_owner')").run();
      db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w378_second', 'o_w378_second', 'W378 Second Workspace')").run();
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w378_second' });
      second = await signIn(app, { params: { test_user: '1' } });
    }

    const ownerApi = clientFor(app, owner.cookie);
    const secondApi = second ? clientFor(app, second.cookie) : null;
    const anonymousApi = clientFor(app, null);
    return await run({
      runtime, app, db, bootstrap, dir, provider,
      owner, ownerApi, second, secondApi, anonymousApi,
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

async function withUpdateEnv(root, source, run) {
  const before = { root: process.env.SHALL_UPDATE_ROOT, source: process.env.SHALL_UPDATE_SOURCE_DIR };
  if (root === undefined) delete process.env.SHALL_UPDATE_ROOT; else process.env.SHALL_UPDATE_ROOT = root;
  if (source === undefined) delete process.env.SHALL_UPDATE_SOURCE_DIR; else process.env.SHALL_UPDATE_SOURCE_DIR = source;
  try { return await run(); } finally {
    if (before.root === undefined) delete process.env.SHALL_UPDATE_ROOT; else process.env.SHALL_UPDATE_ROOT = before.root;
    if (before.source === undefined) delete process.env.SHALL_UPDATE_SOURCE_DIR; else process.env.SHALL_UPDATE_SOURCE_DIR = before.source;
  }
}

/** Count (and block) any global fetch during the update-route calls. */
function trapFetch() {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('W378 validation: no network is allowed during update routes');
  };
  return {
    get calls() { return calls; },
    restore() { globalThis.fetch = original; },
  };
}

// ---------------------------------------------------------------------------
// Update fixtures (all temp, all synthetic content)
// ---------------------------------------------------------------------------

function newUpdateRoot(base, name, { version = '1.0.0', channel = 'stable', dataSchemaVersion = 1 } = {}) {
  const root = join(base, name);
  const init = initializeInstall({ root, version, channel, dataSchemaVersion });
  assert.equal(init.ok, true, `initializeInstall failed: ${JSON.stringify(init)}`);
  return root;
}

function writeCandidate(base, name, {
  version = '1.1.0', channel = 'stable', content = CANDIDATE_CONTENT, signing,
  minVersion = '1.0.0', maxVersion = null, allowDowngrade = false, dataSchema = { from: 1, to: 1 },
} = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, 'payload'), { recursive: true });
  const bytes = Buffer.from(content, 'utf8');
  writeFileSync(join(dir, 'payload', 'feature.js'), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel, version,
    releasedAt: '2026-12-23T00:00:00.000Z', notes: 'W378 synthetic local candidate; no network/install',
    compatibility: { minVersion, maxVersion, allowDowngrade, dataSchema },
    artifacts: [{
      path: 'payload/feature.js', target: 'lib/feature.js', sha256: sha256(bytes), bytes: bytes.length,
    }],
    ...(signing === undefined ? {} : { signing }),
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  // SW-484: every route-reachable candidate now carries a detached signed envelope.
  UPDATE_SIGNING_KIT.signCandidate(dir);
  return dir;
}

function writeOwnerData(root) {
  const file = join(root, 'data', 'owner', 'note.txt');
  mkdirSync(dirname(file), { recursive: true });
  const content = 'W378 synthetic owner data — must survive apply and rollback\n';
  writeFileSync(file, content, 'utf8');
  return { file, content, sha256: sha256(Buffer.from(content, 'utf8')) };
}

/** Deterministic inventory (sha256 + bytes + mode); never follows symlinks. */
function inventoryTree(root) {
  const out = {};
  const walk = (abs, rel) => {
    if (!readdirSync) return;
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(child);
      if (stat.isDirectory()) walk(child, key);
      else if (stat.isFile()) {
        const bytes = readFileSync(child);
        out[key] = { sha256: sha256(bytes), bytes: bytes.length, mode: stat.mode & 0o777 };
      } else out[key] = { special: 'non-regular' };
    }
  };
  walk(root, '');
  return out;
}

const snapshot = (root) => JSON.stringify(inventoryTree(root));

function stagedChannelCounts(root) {
  const dir = join(root, 'state', 'candidates');
  const counts = { stable: [], beta: [], development: [] };
  for (const channel of readdirSync(dir)) {
    counts[channel] = readdirSync(join(dir, channel)).filter((name) => !name.startsWith('.')).sort();
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Pure release-provenance evaluator fixtures
// ---------------------------------------------------------------------------

const EVAL_NOW = Date.parse('2026-12-23T10:00:00.000Z');
const EVAL_COMMIT = 'a'.repeat(40);
const EVAL_ARTIFACT = '1'.repeat(64);
const EVAL_MANIFEST = '3'.repeat(64);
const STABLE = Object.freeze({
  channel: 'stable', bundleId: 'com.shall.controlcenter.personal',
  profileName: 'shall-control-center', port: 3995,
  executablePath: '/Applications/Shall Control Center.app/Contents/MacOS/Shall',
});
const DEVELOPMENT = Object.freeze({
  channel: 'development', bundleId: 'com.shall.controlcenter.dev',
  profileName: 'shall-control-center-dev', port: 3996,
  executablePath: '/Applications/Shall Control Center Dev.app/Contents/MacOS/Shall',
});
const BETA = Object.freeze({
  channel: 'beta', bundleId: 'com.shall.controlcenter.beta',
  profileName: 'shall-control-center-beta', port: 3999,
  executablePath: '/Applications/Shall Control Center Beta.app/Contents/MacOS/Shall',
});
const SIGNED_NOTARIZED = Object.freeze({
  kind: 'developer-id', developerId: true, notarized: true, verified: true,
});
const AD_HOC = Object.freeze({
  kind: 'ad-hoc', developerId: false, notarized: false, verified: true,
});

function provenanceCandidate(overrides = {}) {
  return {
    version: '3.1.0', build: '301', commit: EVAL_COMMIT, channel: 'stable',
    artifactSha256: EVAL_ARTIFACT, packageManifest: { sha256: EVAL_MANIFEST },
    databaseMigrationVersion: '0071_v8_marketplace_favorites_collections.sql',
    effectiveFlags: { SHALL_V7_HARDWARE_ENFORCEMENT: true, SHALL_V7_EGRESS_ENFORCEMENT: false },
    signing: { ...SIGNED_NOTARIZED },
    bundleId: STABLE.bundleId, profileName: STABLE.profileName, port: STABLE.port,
    executablePath: STABLE.executablePath,
    observedAt: new Date(EVAL_NOW - 60_000).toISOString(),
    builtAt: new Date(EVAL_NOW - 2 * 3_600_000).toISOString(),
    source: { dirty: false, patched: false },
    ...overrides,
  };
}

function provenanceInput() {
  const make = () => provenanceCandidate();
  return {
    now: EVAL_NOW,
    installed: make(), running: make(), available: make(), tested: make(),
    testReceipt: {
      id: 'w378-synthetic-receipt-301',
      testedAt: new Date(EVAL_NOW - 3_600_000).toISOString(),
      outcome: 'passed',
      candidate: make(),
    },
  };
}

function overrideAll(input, patch) {
  for (const record of [input.installed, input.running, input.available, input.tested, input.testReceipt.candidate]) {
    patch(record);
  }
  return input;
}

const checkFor = (report, id) => report.checks.find((entry) => entry.id === id);
const findingCodes = (report, id) => checkFor(report, id).findings.map((finding) => finding.code);

// ---------------------------------------------------------------------------
// C01 / C02 — temp runtime + honest current facts
// ---------------------------------------------------------------------------

test('C01/C02 temp runtime reports version, effective flags and migrations honestly; a dev source run has no signing claim and cannot be Verified from route facts', async () => {
  await withRuntime(async (h) => {
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    assert.ok(h.dir.startsWith(tmpdir()) || h.dir.startsWith('/private/var/folders/'), 'temp dataDir');

    const health = await h.ownerApi.get('/api/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.app, 'Shall Control Center');
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
    assert.equal(health.body.version, pkg.version, 'health version must equal the root package version');
    assert.equal(health.body.version, '0.1.0');
    const cliSource = readFileSync(join(REPO, 'scripts/shall.mjs'), 'utf8');
    assert.ok(cliSource.includes(`export const VERSION = '${pkg.version}';`), 'health version must equal the CLI VERSION constant');
    for (const field of ['signing', 'notarized', 'developerId', 'channel', 'commit', 'build']) {
      assert.equal(field in health.body, false, `health must not invent ${field}`);
    }

    const diagnostics = await h.ownerApi.get('/api/v1/runtime/diagnostics');
    assert.equal(diagnostics.status, 200);
    const byId = new Map(diagnostics.body.checks.map((entry) => [entry.id, entry]));
    assert.equal(byId.get('runtime_version').status, 'pass');
    assert.equal(byId.get('runtime_version').details.observedRuntime, '0.1.0');
    assert.equal(byId.get('runtime_version').details.observedPackage, '0.1.0');
    assert.equal(byId.get('database').status, 'pass');
    assert.equal(byId.get('database').details.migrations, 70);
    assert.equal(byId.get('bundle').status, 'untested',
      'a source checkout cannot prove installed bundle resources');
    assert.match(byId.get('bundle').summary, /source checkout cannot prove installed bundle/);
    const diagnosticsText = JSON.stringify(diagnostics.body);
    assert.equal(diagnosticsText.includes('notarized'), false, 'diagnostics must not claim notarization');
    assert.equal(diagnosticsText.includes('developerId'), false, 'diagnostics must not claim a Developer ID');

    const readiness = await h.ownerApi.get('/api/v1/v7/readiness');
    assert.equal(readiness.status, 200);
    const report = readiness.body.readiness;
    assert.ok(Array.isArray(report.provenance) && report.provenance.length >= 6);
    const flags = {};
    for (const flag of report.provenance) {
      assert.equal(flag.source, 'runtime');
      assert.equal(typeof flag.effectiveValue, 'boolean');
      flags[flag.id] = flag.effectiveValue;
    }
    assert.equal(Object.keys(flags).length, Object.keys(report.statusByFlag).length);
    for (const [id, value] of Object.entries(flags)) {
      assert.equal(report.statusByFlag[id], value ? 'Enabled' : 'Disabled', `${id} status must match its effective value`);
      assert.equal(value, false, `${id} defaults to the honest false value in a bare source run`);
    }

    // Feed the pure evaluator ONLY route-observable facts. It must not invent
    // build/commit/channel/signing and must not claim Verified for this dev run.
    const routeRecord = {
      version: health.body.version,
      observedAt: new Date().toISOString(),
      effectiveFlags: flags,
      databaseMigrationVersion: String(byId.get('database').details.migrations),
    };
    const evaluated = evaluateReleaseProvenance({
      now: Date.now() + 1,
      installed: routeRecord, running: routeRecord, available: routeRecord, tested: routeRecord,
    });
    assert.equal(evaluated.verified, false);
    assert.equal(evaluated.status, 'Unknown');
    const incomplete = checkFor(evaluated, 'identity').findings.filter((finding) => finding.code === 'candidate_incomplete');
    const missing = new Set(incomplete.flatMap((finding) => finding.fields));
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifest.sha256', 'signing']) {
      assert.ok(missing.has(field), `route-only facts must leave ${field} unknown`);
    }
    assert.equal(checkFor(evaluated, 'signing').status, 'Unknown');
    assert.ok(findingCodes(evaluated, 'signing').includes('signing_state_unknown'));
    assert.deepEqual(evaluated.roles.installed.signing, {
      kind: null, developerId: null, notarized: null, verified: null,
    }, 'no route fact supplies signing/notarization');
    assert.equal(evaluated.exactCandidateMatch, false);

    // Hard evidence that the pure release-provenance evaluator is not wired to
    // the runtime app in this base: no import, no handler reference.
    const appSource = readFileSync(join(REPO, 'apps/local-runtime/src/app.js'), 'utf8');
    assert.equal(/releaseProvenance|evaluateReleaseProvenance/.test(appSource), false,
      'releaseProvenance must not appear wired in app.js on this base');
    assert.equal(/sourceToBuildManifest/.test(appSource), false,
      'sourceToBuildManifest must not appear wired in app.js on this base');
  });
});

// ---------------------------------------------------------------------------
// C03 / C04 — local-only update check; up-to-date is a no-op
// ---------------------------------------------------------------------------

test('C03/C04 owner check uses only a local synthetic manifest (zero fetch) and an up-to-date candidate is a genuine no-op', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'noop'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root', { version: '1.0.0', channel: 'stable' });
    const sources = join(base, 'sources'); mkdirSync(sources);
    writeCandidate(sources, 'same', { version: '1.0.0', channel: 'stable' });
    const installBefore = readFileSync(join(root, 'state', 'install.json'), 'utf8');
    const appBefore = snapshot(join(root, 'app'));

    await withUpdateEnv(root, sources, async () => {
      const gate = trapFetch();
      try {
        const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'same' });
        assert.equal(check.status, 200);
        assert.equal(check.body.ok, true);
        assert.equal(check.body.available, false);
        assert.equal(check.body.code, 'no_change');
        assert.equal(check.body.kind, 'same');
        assert.equal(check.body.fromVersion, '1.0.0');
        assert.equal(check.body.toVersion, '1.0.0');
        assert.equal(check.body.autoInstall, false);
        assert.equal(check.body.activeTasks, 0);

        const status = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(status.status, 200);
        assert.equal(status.body.ok, true);
        assert.equal(status.body.version, '1.0.0');
        assert.equal(status.body.channel, 'stable');
        assert.equal(status.body.revision, 0);
        assert.equal(status.body.autoInstall, false);
        assert.equal(status.body.pendingConsent, false);
        assert.deepEqual(status.body.backups, []);
        assert.deepEqual(status.body.stagedCandidates, { stable: [], beta: [], development: [] });
        assert.equal(status.body.activeTasks, 0, 'no active prompt task blocks/changes the update');
        assert.equal(gate.calls, 0, 'the check route must not execute fetch');
      } finally { gate.restore(); }
    });

    assert.equal(snapshot(join(root, 'app')), appBefore, 'a no-op check must not change app content');
    assert.equal(readFileSync(join(root, 'state', 'install.json'), 'utf8'), installBefore,
      'a no-op check must not change the install receipt');
    assert.equal(stagedChannelCounts(root).stable.length, 0, 'no candidate is staged for no_change');
    assert.equal(readFileSync(join(root, 'state', 'audit.json'), 'utf8').includes('no_change'), true,
      'the no-op is recorded in the bounded audit');
    assert.equal(JSON.stringify(inventoryTree(join(root, 'state', 'candidates'))), '{}');
  });
});

// ---------------------------------------------------------------------------
// C05 — explicit consent, apply, data preservation, rollback
// ---------------------------------------------------------------------------

test('C05 owner check → preview → explicit consent apply → rollback works on a synthetic content root; owner data survives and confirmation is required', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'happy'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root', { version: '1.0.0', channel: 'stable' });
    const ownerData = writeOwnerData(root);
    const sources = join(base, 'sources'); mkdirSync(sources);
    writeCandidate(sources, 'up', { version: '1.1.0', channel: 'stable' });
    const appBefore = snapshot(join(root, 'app'));

    await withUpdateEnv(root, sources, async () => {
      const gate = trapFetch();
      try {
        const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'up' });
        assert.equal(check.status, 200);
        assert.equal(check.body.ok, true);
        assert.equal(check.body.available, true);
        assert.equal(check.body.staged, true);
        assert.equal(check.body.kind, 'upgrade');
        assert.equal(check.body.version, '1.1.0');
        assert.equal(check.body.fromVersion, '1.0.0');
        assert.equal(check.body.autoInstall, false);
        const candidateId = check.body.candidateId;
        assert.match(candidateId, /^1\.1\.0-[0-9a-f]{12}$/);

        const staged = await h.ownerApi.get('/api/v1/updates/status');
        assert.deepEqual(staged.body.stagedCandidates.stable, [candidateId]);
        assert.deepEqual(staged.body.stagedCandidates.development, []);
        assert.equal(staged.body.version, '1.0.0');
        assert.equal(staged.body.pendingConsent, false);

        const noConsentBeforePreview = await h.ownerApi.post('/api/v1/updates/apply', { candidateId });
        assert.equal(noConsentBeforePreview.status, 200);
        assert.equal(noConsentBeforePreview.body.ok, false);
        assert.equal(noConsentBeforePreview.body.code, 'consent_required');

        const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
        assert.equal(preview.status, 200);
        assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
        assert.equal(preview.body.candidateId, candidateId);
        assert.equal(preview.body.channel, 'stable');
        assert.equal(preview.body.fromVersion, '1.0.0');
        assert.equal(preview.body.toVersion, '1.1.0');
        assert.equal(preview.body.autoInstall, false);
        assert.deepEqual(preview.body.gates.map((entry) => entry.id), ['candidate', 'compatibility', 'activeTasks', 'disk', 'backup']);
        assert.equal(preview.body.gates.every((entry) => entry.ok === true), true);
        assert.equal(preview.body.consent.required, true);
        assert.match(preview.body.consent.token, /^[0-9a-f]{64}$/);
        assert.deepEqual(preview.body.backup.includes, ['app', 'data']);
        const token = preview.body.consent.token;

        const noConsentToken = await h.ownerApi.post('/api/v1/updates/apply', { candidateId });
        assert.equal(noConsentToken.status, 200);
        assert.equal(noConsentToken.body.ok, false);
        assert.equal(noConsentToken.body.code, 'consent_invalid', 'a pending consent record rejects a missing token');

        const applied = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
        assert.equal(applied.status, 200);
        assert.equal(applied.body.ok, true, JSON.stringify(applied.body));
        assert.equal(applied.body.fromVersion, '1.0.0');
        assert.equal(applied.body.toVersion, '1.1.0');
        assert.equal(applied.body.dataPreserved, true);
        assert.deepEqual(applied.body.appliedFiles, ['lib/feature.js']);
        assert.equal(applied.body.revision, 1);
        assert.equal(applied.body.autoInstall, false);
        const backupId = applied.body.backupId;

        const afterApply = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(afterApply.body.version, '1.1.0');
        assert.equal(afterApply.body.revision, 1);
        assert.equal(afterApply.body.backupId, backupId);
        assert.equal(afterApply.body.previousVersion, '1.0.0');
        assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
        assert.equal(readFileSync(ownerData.file, 'utf8'), ownerData.content);
        assert.equal(sha256(readFileSync(ownerData.file)), ownerData.sha256);

        const noConfirm = await h.ownerApi.post('/api/v1/updates/rollback', {});
        assert.equal(noConfirm.status, 200);
        assert.equal(noConfirm.body.ok, false);
        assert.equal(noConfirm.body.code, 'rollback_confirmation_required');
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.1.0');

        const rolledBack = await h.ownerApi.post('/api/v1/updates/rollback', { confirm: true });
        assert.equal(rolledBack.status, 200);
        assert.equal(rolledBack.body.ok, true, JSON.stringify(rolledBack.body));
        assert.equal(rolledBack.body.fromVersion, '1.1.0');
        assert.equal(rolledBack.body.toVersion, '1.0.0');
        assert.equal(rolledBack.body.dataPreserved, true);
        assert.equal(rolledBack.body.revision, 2);
        assert.equal(rolledBack.body.backupId, backupId);

        const afterRollback = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(afterRollback.body.version, '1.0.0');
        assert.equal(afterRollback.body.revision, 2);
        assert.equal(afterRollback.body.previousVersion, '1.1.0');
        assert.equal(afterRollback.body.backupId, null);
        assert.equal(snapshot(join(root, 'app')), appBefore, 'rollback restores the backed-up app content');
        assert.equal(readFileSync(ownerData.file, 'utf8'), ownerData.content, 'owner data is never rolled back');

        const second = await h.ownerApi.post('/api/v1/updates/rollback', { confirm: true });
        assert.equal(second.body.ok, false);
        assert.equal(second.body.code, 'no_backup');
        assert.equal(gate.calls, 0, 'check/preview/apply/rollback must not execute fetch');
      } finally { gate.restore(); }
    });

    // Static boundary: the update engine imports no network / child-process
    // module and never calls fetch.
    const engine = readFileSync(join(REPO, 'scripts', 'shall-updates.mjs'), 'utf8');
    assert.equal(/from\s+['"]node:(?:http|https|net|dgram|child_process)['"]/.test(engine), false);
    assert.equal(/\bfetch\s*\(/.test(engine), false);
  });
});

test('C05b rollback refuses without confirm, across a data-schema change and on a tampered backup; owner data and the installed version stay intact', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'rollback-refuse'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root', { version: '1.0.0', channel: 'stable' });
    const ownerData = writeOwnerData(root);
    const sources = join(base, 'sources'); mkdirSync(sources);
    writeCandidate(sources, 'schema2', {
      version: '1.2.0', channel: 'stable', dataSchema: { from: 1, to: 2 },
    });

    await withUpdateEnv(root, sources, async () => {
      const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'schema2' });
      assert.equal(check.body.ok, true);
      const candidateId = check.body.candidateId;
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
      const applied = await h.ownerApi.post('/api/v1/updates/apply', {
        candidateId, consentToken: preview.body.consent.token,
      });
      assert.equal(applied.body.ok, true, JSON.stringify(applied.body));
      assert.equal(applied.body.dataSchemaVersion, 2);
      const backupId = applied.body.backupId;

      const noConfirm = await h.ownerApi.post('/api/v1/updates/rollback', {});
      assert.equal(noConfirm.body.code, 'rollback_confirmation_required');

      const schemaRefusal = await h.ownerApi.post('/api/v1/updates/rollback', { confirm: true });
      assert.equal(schemaRefusal.body.ok, false);
      assert.equal(schemaRefusal.body.code, 'incompatible_downgrade');
      assert.equal(schemaRefusal.body.dataPreserved, true);
      assert.equal(schemaRefusal.body.version, '1.2.0');
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.2.0');

      // Corrupt the retained backup's app tree, then retry explicitly.
      writeFileSync(join(root, 'state', 'backups', backupId, 'app', 'main.js'), 'corrupted backup content\n');
      const tampered = await h.ownerApi.post('/api/v1/updates/rollback', { confirm: true, backupId });
      assert.equal(tampered.body.ok, false);
      assert.equal(tampered.body.code, 'backup_corrupt');
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.2.0');
      assert.equal(readFileSync(ownerData.file, 'utf8'), ownerData.content);
    });
  });
});

// ---------------------------------------------------------------------------
// C06 — macOS app-bundle refusal (status, preview, apply)
// ---------------------------------------------------------------------------

test('C06 bundle-shaped managed app tree is refused at status, preview and apply after a valid consent; the app tree and owner data are untouched', async () => {
  await withRuntime(async (h) => {
    assert.equal(UPDATE_CENTER_AUTO_INSTALL_SUPPORTED, false);
    assert.match(APP_BUNDLE_DISABLED_STATEMENT, /App bundle updates are disabled in this build/);
    const base = join(h.dir, 'bundle'); mkdirSync(base);
    const sources = join(base, 'sources'); mkdirSync(sources);
    writeCandidate(sources, 'up', { version: '1.1.0', channel: 'stable' });

    // A: bundle tree exists before preview → preview refuses before consent.
    const rootA = newUpdateRoot(base, 'rootA', { version: '1.0.0', channel: 'stable' });
    mkdirSync(join(rootA, 'app', 'Contents'), { recursive: true });
    writeFileSync(join(rootA, 'app', 'Contents', 'Info.plist'), '<plist/>\n');
    const appABefore = snapshot(join(rootA, 'app'));
    await withUpdateEnv(rootA, sources, async () => {
      const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'up' });
      assert.equal(check.body.ok, true, 'check is content validation; the bundle guard is evaluated at preview/apply');
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: check.body.candidateId });
      assert.equal(preview.status, 200);
      assert.equal(preview.body.ok, false);
      assert.equal(preview.body.code, 'unsupported_app_bundle');
      assert.equal(preview.body.consent, null);
      assert.deepEqual(preview.body.gates.map((entry) => entry.id), ['appBundleSafety']);
      assert.equal(preview.body.gates[0].ok, false);
      assert.equal(preview.body.blockers[0].gate, 'appBundleSafety');
      assert.equal(preview.body.blockers[0].code, 'unsupported_app_bundle');
      assert.equal(preview.body.appBundleSafety.scope, 'managed_app_tree');
      assert.equal(preview.body.appBundleSafety.reason, 'info_plist');
      assert.equal(preview.body.appBundleSafety.path, 'Contents/Info.plist');
      assert.equal(preview.body.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');
      assert.match(preview.body.message, /cannot verify or re-sign/);
      assert.equal(readdirSync(join(rootA, 'state')).includes('pending-consent.json'), false);
      const status = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(status.body.ok, true);
      assert.equal(status.body.appBundleSafety.code, 'unsupported_app_bundle');
      assert.equal(status.body.appBundleSafety.scope, 'managed_app_tree');
      assert.equal(status.body.version, '1.0.0');
    });
    assert.equal(snapshot(join(rootA, 'app')), appABefore, 'a refused preview leaves the bundle tree unchanged');

    // B: plain preview issues a consent token; the tree becomes bundle-shaped
    // before apply → apply re-checks and refuses, consuming the token.
    const rootB = newUpdateRoot(base, 'rootB', { version: '1.0.0', channel: 'stable' });
    const ownerData = writeOwnerData(rootB);
    await withUpdateEnv(rootB, sources, async () => {
      const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'up' });
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: check.body.candidateId });
      assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
      const token = preview.body.consent.token;

      mkdirSync(join(rootB, 'app', 'Contents'), { recursive: true });
      writeFileSync(join(rootB, 'app', 'Contents', 'Info.plist'), '<plist/>\n');
      const appBeforeApply = snapshot(join(rootB, 'app'));
      const statusBefore = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(statusBefore.body.appBundleSafety.code, 'unsupported_app_bundle');
      const installBefore = readFileSync(join(rootB, 'state', 'install.json'), 'utf8');

      const refused = await h.ownerApi.post('/api/v1/updates/apply', {
        candidateId: check.body.candidateId, consentToken: token,
      });
      assert.equal(refused.status, 200);
      assert.equal(refused.body.ok, false);
      assert.equal(refused.body.code, 'unsupported_app_bundle');
      assert.equal(refused.body.appBundleSafety.code, 'unsupported_app_bundle');
      assert.equal(refused.body.appBundleSafety.requiredCapability, 'signed_app_bundle_updater');
      assert.match(refused.body.message, /cannot verify or re-sign/);

      const statusAfter = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(statusAfter.body.version, '1.0.0');
      assert.equal(statusAfter.body.revision, 0);
      assert.equal(statusAfter.body.pendingConsent, false, 'the consent token is consumed by the refused apply');
      assert.deepEqual(statusAfter.body.backups, []);
      assert.equal(snapshot(join(rootB, 'app')), appBeforeApply);
      assert.equal(readFileSync(join(rootB, 'state', 'install.json'), 'utf8'), installBefore);
      assert.equal(readFileSync(ownerData.file, 'utf8'), ownerData.content);
      assert.deepEqual(inventoryTree(join(rootB, 'state', 'staging')), {});
    });
  });
});

// ---------------------------------------------------------------------------
// C07 — tampered artifact at check, preview and apply
// ---------------------------------------------------------------------------

test('C07 tampered synthetic artifacts are refused at check, preview and apply; no version/backup/app mutation survives a refusal', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'tamper'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root', { version: '1.0.0', channel: 'stable' });
    const sources = join(base, 'sources'); mkdirSync(sources);
    const source = writeCandidate(sources, 'up', { version: '1.1.0', channel: 'stable' });
    const appBefore = snapshot(join(root, 'app'));

    await withUpdateEnv(root, sources, async () => {
      // a) Source tampered with SAME byte length → sha256 refusal at check.
      writeFileSync(join(source, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const checkTampered = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'up' });
      assert.equal(checkTampered.status, 200);
      assert.equal(checkTampered.body.ok, false);
      assert.equal(checkTampered.body.code, 'artifact_sha256_mismatch');
      assert.deepEqual((await h.ownerApi.get('/api/v1/updates/status')).body.stagedCandidates, {
        stable: [], beta: [], development: [],
      });

      // b) Valid check stages the candidate; tamper the staged copy → preview refuses.
      writeFileSync(join(source, 'payload', 'feature.js'), CANDIDATE_CONTENT);
      const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'up' });
      assert.equal(check.body.ok, true, JSON.stringify(check.body));
      const candidateId = check.body.candidateId;
      const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const previewTampered = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(previewTampered.status, 200);
      assert.equal(previewTampered.body.ok, false);
      assert.equal(previewTampered.body.code, 'artifact_sha256_mismatch');
      assert.equal(previewTampered.body.consent, null);
      assert.equal(previewTampered.body.blockers[0].gate, 'candidate');
      assert.equal(previewTampered.body.blockers[0].code, 'artifact_sha256_mismatch');
      assert.equal(readdirSync(join(root, 'state')).includes('pending-consent.json'), false);

      // c) Repair staged copy → valid preview/consent → tamper again → apply refuses.
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), CANDIDATE_CONTENT);
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const applyTampered = await h.ownerApi.post('/api/v1/updates/apply', {
        candidateId, consentToken: preview.body.consent.token,
      });
      assert.equal(applyTampered.status, 200);
      assert.equal(applyTampered.body.ok, false);
      assert.equal(applyTampered.body.code, 'candidate_integrity_failed');
      assert.equal(applyTampered.body.cause, 'artifact_sha256_mismatch');

      const status = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(status.body.version, '1.0.0');
      assert.equal(status.body.revision, 0);
      // SW-484: the pre-engine route signature/integrity gate is read-only, so a
      // tampered apply is refused BEFORE the engine consumes the pending consent
      // (no audit/consent/backup/app write). The token still expires normally.
      assert.equal(status.body.pendingConsent, true, 'read-only gate leaves the consent record untouched');
      assert.deepEqual(status.body.backups, []);
      assert.equal(snapshot(join(root, 'app')), appBefore);
    });
  });
});

// ---------------------------------------------------------------------------
// C08 — wrong channel refusal + stable/development isolation
// ---------------------------------------------------------------------------

test('C08 wrong-channel candidates are refused, staging is per channel, and a channel switch invalidates the old consent without moving data', async () => {
  await withRuntime(async (h) => {
    assert.notEqual(RELEASE_CHANNEL_PLAN.stable.bundleId, RELEASE_CHANNEL_PLAN.development.bundleId);
    assert.notEqual(RELEASE_CHANNEL_PLAN.stable.profileName, RELEASE_CHANNEL_PLAN.development.profileName);
    assert.notEqual(RELEASE_CHANNEL_PLAN.stable.port, RELEASE_CHANNEL_PLAN.development.port);

    const base = join(h.dir, 'channel'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root', { version: '1.0.0', channel: 'stable' });
    const ownerData = writeOwnerData(root);
    const sources = join(base, 'sources'); mkdirSync(sources);
    writeCandidate(sources, 'stable-up', { version: '1.1.0', channel: 'stable' });
    writeCandidate(sources, 'development-up', { version: '1.1.0', channel: 'development' });

    await withUpdateEnv(root, sources, async () => {
      // A development candidate cannot stage on a stable install.
      const mismatched = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'development-up' });
      assert.equal(mismatched.status, 200);
      assert.equal(mismatched.body.ok, false);
      assert.equal(mismatched.body.code, 'channel_mismatch');
      assert.equal(mismatched.body.activeTasks, 0);
      assert.deepEqual(stagedChannelCounts(root), { stable: [], beta: [], development: [] });

      const stableCheck = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'stable-up' });
      assert.equal(stableCheck.body.ok, true, JSON.stringify(stableCheck.body));
      const stableId = stableCheck.body.candidateId;
      assert.deepEqual(stagedChannelCounts(root), { stable: [stableId], beta: [], development: [] });

      const stablePreview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: stableId });
      assert.equal(stablePreview.body.ok, true, JSON.stringify(stablePreview.body));
      const oldToken = stablePreview.body.consent.token;

      // Switch channel: the old pending consent is removed, stable staging is untouched.
      const switched = await h.ownerApi.post('/api/v1/updates/channel', { channel: 'development' });
      assert.equal(switched.status, 200);
      assert.equal(switched.body.ok, true);
      assert.equal(switched.body.changed, true);
      assert.equal(switched.body.previousChannel, 'stable');
      assert.equal(switched.body.channel, 'development');
      const afterSwitch = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(afterSwitch.body.channel, 'development');
      assert.equal(afterSwitch.body.pendingConsent, false);
      assert.deepEqual(afterSwitch.body.stagedCandidates.stable, [stableId]);
      assert.deepEqual(afterSwitch.body.stagedCandidates.development, []);

      const staleConsent = await h.ownerApi.post('/api/v1/updates/apply', {
        candidateId: stableId, consentToken: oldToken,
      });
      assert.equal(staleConsent.body.ok, false);
      assert.equal(staleConsent.body.code, 'consent_required');
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');

      // The stable candidate remains refused on the development channel ...
      const stableOnDev = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'stable-up' });
      assert.equal(stableOnDev.body.ok, false);
      assert.equal(stableOnDev.body.code, 'channel_mismatch');
      // ... while the development candidate stages only in the development bucket.
      const devCheck = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'development-up' });
      assert.equal(devCheck.body.ok, true, JSON.stringify(devCheck.body));
      const devId = devCheck.body.candidateId;
      const staged = await h.ownerApi.get('/api/v1/updates/status');
      assert.deepEqual(staged.body.stagedCandidates.stable, [stableId]);
      assert.deepEqual(staged.body.stagedCandidates.development, [devId]);

      const devPreview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: devId });
      assert.equal(devPreview.body.ok, true, JSON.stringify(devPreview.body));
      assert.equal(devPreview.body.channel, 'development');
      const devApply = await h.ownerApi.post('/api/v1/updates/apply', {
        candidateId: devId, consentToken: devPreview.body.consent.token,
      });
      assert.equal(devApply.body.ok, true, JSON.stringify(devApply.body));
      const finalStatus = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(finalStatus.body.channel, 'development');
      assert.equal(finalStatus.body.version, '1.1.0');
      assert.equal(readFileSync(ownerData.file, 'utf8'), ownerData.content, 'channel switching never touches owner data');
    });
  });
});

// ---------------------------------------------------------------------------
// C09 / C10 / C11 — the pure evaluator's signing + stale-provenance refusals
// ---------------------------------------------------------------------------

test('C09/C10/C11 evaluator refuses unsigned, cross-signed and stale evidence; the updater can express no signing claim at all', () => {
  const baseline = evaluateReleaseProvenance(provenanceInput());
  assert.equal(baseline.status, 'Verified');
  assert.equal(baseline.verified, true);
  assert.equal(baseline.exactCandidateMatch, true);
  assert.equal(baseline.testReceiptVerified, true);
  assert.deepEqual(Object.keys(baseline.roles.installed.signing).sort(), ['developerId', 'kind', 'notarized', 'verified']);

  // Unsigned → Blocked; ad-hoc dev signing → Limited, never Verified.
  const unsigned = provenanceInput();
  overrideAll(unsigned, (record) => {
    record.signing = { kind: 'unsigned', developerId: false, notarized: false, verified: false };
  });
  const unsignedReport = evaluateReleaseProvenance(unsigned);
  assert.equal(unsignedReport.status, 'Blocked');
  assert.ok(findingCodes(unsignedReport, 'signing').includes('signing_unsigned'));
  assert.equal(unsignedReport.verified, false);

  const adHoc = provenanceInput();
  overrideAll(adHoc, (record) => { record.signing = { ...AD_HOC }; });
  const adHocReport = evaluateReleaseProvenance(adHoc);
  assert.equal(adHocReport.status, 'Limited');
  assert.ok(adHocReport.remedies.some((remedy) => remedy.code === 'signing_ad_hoc'));
  assert.equal(adHocReport.verified, false);

  // Cross-signing: installed vs running use different signing state → identity
  // mismatch fields must include "signing".
  const cross = provenanceInput();
  cross.running.signing = { ...AD_HOC };
  const crossReport = evaluateReleaseProvenance(cross);
  assert.equal(crossReport.status, 'Mismatched');
  const crossFinding = checkFor(crossReport, 'identity').findings.find((finding) => finding.code === 'installed_running_mismatch');
  assert.ok(crossFinding, 'installed vs running signing difference must be a mismatch');
  assert.ok(crossFinding.fields.includes('signing'));
  assert.equal(crossReport.verified, false);

  // Receipt candidate signed differently → receipt candidate mismatch.
  const receiptCross = provenanceInput();
  receiptCross.testReceipt.candidate.signing = { ...AD_HOC };
  const receiptReport = evaluateReleaseProvenance(receiptCross);
  assert.equal(receiptReport.status, 'Mismatched');
  assert.equal(receiptReport.testReceiptVerified, false);
  assert.ok(checkFor(receiptReport, 'identity').findings.some(
    (finding) => /receipt_candidate_mismatch/.test(finding.code) && Array.isArray(finding.fields) && finding.fields.includes('signing')
  ));

  // W378-G3 fixed: Developer ID team identity is part of normalized signing
  // and of the exact-identity comparison. One consistent trusted team is still
  // Verified; a cross-team record is Mismatched and an untrusted team is
  // refused when a trusted team allowlist is injected.
  const teamA = provenanceInput();
  const teamB = provenanceInput();
  overrideAll(teamA, (record) => { record.signing = { ...SIGNED_NOTARIZED, teamIdentifier: 'TEAM-A' }; });
  overrideAll(teamB, (record) => { record.signing = { ...SIGNED_NOTARIZED, teamIdentifier: 'TEAM-B' }; });
  const teamAReport = evaluateReleaseProvenance(teamA);
  assert.equal(teamAReport.status, 'Verified');
  assert.equal(teamAReport.roles.installed.signing.teamIdentifier, 'TEAM-A');
  assert.equal(evaluateReleaseProvenance(teamB).roles.installed.signing.teamIdentifier, 'TEAM-B');

  const crossTeam = provenanceInput();
  overrideAll(crossTeam, (record) => { record.signing = { ...SIGNED_NOTARIZED, teamIdentifier: 'TEAM-A' }; });
  crossTeam.running.signing = { ...SIGNED_NOTARIZED, teamIdentifier: 'TEAM-B' };
  const crossTeamReport = evaluateReleaseProvenance(crossTeam);
  assert.equal(crossTeamReport.status, 'Mismatched');
  assert.equal(crossTeamReport.verified, false);
  assert.ok(checkFor(crossTeamReport, 'identity').findings.some(
    (finding) => finding.code === 'installed_running_mismatch' && finding.fields.includes('signing')
  ));

  const trusted = provenanceInput();
  overrideAll(trusted, (record) => { record.signing = { ...SIGNED_NOTARIZED, teamIdentifier: 'TEAM-A' }; });
  trusted.policy = { trustedTeamIdentifiers: ['TEAM-A'] };
  assert.equal(evaluateReleaseProvenance(trusted).status, 'Verified');
  assert.equal(evaluateReleaseProvenance(teamB).status, 'Verified', 'no trusted allowlist means a consistent team is still self-consistent');
  const untrusted = provenanceInput();
  overrideAll(untrusted, (record) => { record.signing = { ...SIGNED_NOTARIZED, teamIdentifier: 'TEAM-B' }; });
  untrusted.policy = { trustedTeamIdentifiers: ['TEAM-A'] };
  const untrustedReport = evaluateReleaseProvenance(untrusted);
  assert.equal(untrustedReport.status, 'Mismatched');
  assert.equal(untrustedReport.verified, false);
  assert.ok(findingCodes(untrustedReport, 'signing').includes('signing_team_untrusted'));

  // Stale provenance: observation (default 5 min) and receipt (default 7 days)
  // both fall to Unknown, never Verified.
  const staleObservation = provenanceInput();
  overrideAll(staleObservation, (record) => {
    record.observedAt = new Date(EVAL_NOW - 6 * 60_000).toISOString();
  });
  const staleObservationReport = evaluateReleaseProvenance(staleObservation);
  assert.equal(staleObservationReport.status, 'Unknown');
  assert.ok(staleObservationReport.remedies.some((remedy) => remedy.code === 'observation_stale'));
  assert.equal(staleObservationReport.verified, false);

  const staleReceipt = provenanceInput();
  overrideAll(staleReceipt, (record) => {
    record.builtAt = new Date(EVAL_NOW - 10 * 24 * 3_600_000).toISOString();
  });
  staleReceipt.testReceipt.testedAt = new Date(EVAL_NOW - 8 * 24 * 3_600_000).toISOString();
  const staleReceiptReport = evaluateReleaseProvenance(staleReceipt);
  assert.equal(staleReceiptReport.status, 'Unknown');
  assert.ok(staleReceiptReport.remedies.some((remedy) => remedy.code === 'test_receipt_stale'));
  assert.equal(staleReceiptReport.verified, false);

  // Receipt predates the build → Mismatched (a stale receipt cannot carry a new build).
  const predated = provenanceInput();
  predated.testReceipt.testedAt = new Date(EVAL_NOW - 4 * 3_600_000).toISOString();
  const predatedReport = evaluateReleaseProvenance(predated);
  assert.equal(predatedReport.status, 'Mismatched');
  assert.ok(predatedReport.remedies.some((remedy) => remedy.code === 'test_receipt_predates_candidate'));

  // The update manifest has no signing field: a signing/provenance claim is an
  // unknown field and is rejected. This proves the content updater cannot
  // verify unsigned/cross-signed/stale provenance (W378-G2), not that it did.
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{ path: 'payload/feature.js', target: 'lib/feature.js', sha256: 'f'.repeat(64), bytes: 1 }],
    signing: { mode: 'developer-id', developerId: true, notarized: true, verified: true },
  };
  const manifestValidation = validateUpdateManifest(manifest);
  assert.equal(manifestValidation.ok, false);
  assert.ok(manifestValidation.errors.some((error) => error.code === 'manifest_schema_invalid' && /signing/.test(error.message)));
});

test('C08b release-provenance channel plan refuses wrong-channel placement and an available cross-channel change', () => {
  const baseline = evaluateReleaseProvenance(provenanceInput());
  assert.equal(baseline.status, 'Verified');

  // Stable channel with a Development bundle id/profile/port → placement mismatch.
  const wrongPlacement = provenanceInput();
  overrideAll(wrongPlacement, (record) => {
    record.channel = 'stable';
    record.bundleId = DEVELOPMENT.bundleId;
    record.profileName = DEVELOPMENT.profileName;
    record.port = DEVELOPMENT.port;
    record.executablePath = DEVELOPMENT.executablePath;
  });
  const wrongReport = evaluateReleaseProvenance(wrongPlacement);
  assert.equal(wrongReport.status, 'Mismatched');
  const placementCodes = findingCodes(wrongReport, 'channelIsolation');
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(placementCodes.includes(code), `expected ${code}`);
  }
  assert.equal(wrongReport.verified, false);

  // An available candidate on the other channel is a channel change, refused.
  const channelChange = provenanceInput();
  channelChange.available.channel = 'development';
  channelChange.available.bundleId = DEVELOPMENT.bundleId;
  channelChange.available.profileName = DEVELOPMENT.profileName;
  channelChange.available.port = DEVELOPMENT.port;
  channelChange.available.executablePath = DEVELOPMENT.executablePath;
  const changeReport = evaluateReleaseProvenance(channelChange);
  assert.equal(changeReport.update.kind, 'channel_change');
  assert.equal(changeReport.status, 'Mismatched');
  assert.ok(findingCodes(changeReport, 'update').includes('available_channel_mismatch'));
  assert.equal(changeReport.verified, false);

  // Beta is now a modelled channel alongside stable/development (the update
  // center already accepted stable|beta|development). A complete beta
  // attestation with beta placement is Verified; a beta channel claim with
  // another channel's placement is Mismatched, never channel_unsupported.
  // This remains a pure caller-attestation result: no runtime build/commit/
  // channel observation exists yet (W378-G4 remains open).
  const beta = provenanceInput();
  overrideAll(beta, (record) => {
    record.channel = BETA.channel;
    record.bundleId = BETA.bundleId;
    record.profileName = BETA.profileName;
    record.port = BETA.port;
    record.executablePath = BETA.executablePath;
  });
  const betaReport = evaluateReleaseProvenance(beta);
  assert.equal(betaReport.status, 'Verified');
  assert.equal(betaReport.verified, true);
  assert.equal(betaReport.roles.installed.channel, 'beta');
  assert.equal(checkFor(betaReport, 'channelIsolation').status, 'Verified');
  assert.equal(findingCodes(betaReport, 'channelIsolation').includes('channel_unsupported'), false);
  assert.equal(betaReport.policy.channelPlan.beta.port, BETA.port);

  const betaWrongPlacement = provenanceInput();
  overrideAll(betaWrongPlacement, (record) => { record.channel = 'beta'; });
  const betaWrongReport = evaluateReleaseProvenance(betaWrongPlacement);
  assert.equal(betaWrongReport.status, 'Mismatched');
  const betaWrongCodes = findingCodes(betaWrongReport, 'channelIsolation');
  for (const code of ['bundle_id_channel_mismatch', 'profile_channel_mismatch', 'port_channel_mismatch']) {
    assert.ok(betaWrongCodes.includes(code), `beta with stable placement must include ${code}`);
  }
  assert.equal(betaWrongCodes.includes('channel_unsupported'), false);
  assert.equal(betaWrongReport.verified, false);
});

// ---------------------------------------------------------------------------
// C12 — owner-only auth, real signed-in non-owner 403
// ---------------------------------------------------------------------------

test('C12 all six update routes are owner-only: signed-out 401, real signed-in non-owner 403 authz/route-not-wired, owner reaches them, non-owner mutates nothing', async () => {
  await withRuntime(async (h) => {
    const ownerStatus = await h.ownerApi.get('/api/v1/auth/status');
    assert.equal(ownerStatus.status, 200);
    assert.equal(ownerStatus.body.configured, true);
    assert.equal(ownerStatus.body.testMode, true);
    assert.equal(ownerStatus.body.signedIn, true);
    const secondStatus = await h.secondApi.get('/api/v1/auth/status');
    assert.equal(secondStatus.status, 200);
    assert.equal(secondStatus.body.signedIn, true, 'the non-owner is a real signed-in session');

    for (const [method, path] of UPDATE_ROUTES) {
      const anonymous = await h.anonymousApi.call(method, path, method === 'GET' ? undefined : {});
      assert.equal(anonymous.status, 401, `${method} ${path} must be 401 when signed out`);
      const denied = await h.secondApi.call(method, path, method === 'GET' ? undefined : {});
      assert.equal(denied.status, 403, `${method} ${path} must be 403 for a signed-in non-owner`);
      assert.equal(denied.body.code, 'authz/route-not-wired');
      const owner = await h.ownerApi.call(method, path, method === 'GET' ? undefined : {});
      assert.notEqual(owner.status, 401, `${method} ${path}: owner is not unauthenticated`);
      assert.notEqual(owner.status, 403, `${method} ${path}: owner is not denied`);
      assert.equal(owner.status, 503, `${method} ${path}: owner reaches the handler (no update root → honest 503)`);
      assert.equal(owner.body.code, 'update_root_not_configured');
    }

    // With a real temp root: owner can stage; the non-owner still cannot read
    // or mutate the update state or switch the channel.
    const base = join(h.dir, 'auth'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root', { version: '1.0.0', channel: 'stable' });
    const sources = join(base, 'sources'); mkdirSync(sources);
    writeCandidate(sources, 'up', { version: '1.1.0', channel: 'stable' });
    await withUpdateEnv(root, sources, async () => {
      const before = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(before.status, 200);
      assert.equal(before.body.channel, 'stable');
      const deniedStatus = await h.secondApi.get('/api/v1/updates/status');
      assert.equal(deniedStatus.status, 403);
      const deniedCheck = await h.secondApi.post('/api/v1/updates/check', { sourceDir: 'up' });
      assert.equal(deniedCheck.status, 403);
      const deniedChannel = await h.secondApi.post('/api/v1/updates/channel', { channel: 'development' });
      assert.equal(deniedChannel.status, 403);
      const deniedRollback = await h.secondApi.post('/api/v1/updates/rollback', { confirm: true });
      assert.equal(deniedRollback.status, 403);
      const after = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(after.body.channel, 'stable');
      assert.equal(after.body.revision, before.body.revision);
      assert.deepEqual(after.body.stagedCandidates, before.body.stagedCandidates);
      assert.equal(after.body.pendingConsent, false);

      const ownerCheck = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'up' });
      assert.equal(ownerCheck.status, 200);
      assert.equal(ownerCheck.body.ok, true, JSON.stringify(ownerCheck.body));
    });
  }, { nonowner: true });
});

// ---------------------------------------------------------------------------
// C13 — source-to-build candidate freeze / no signature claim
// ---------------------------------------------------------------------------

test('C13 real checkout facts assembled into a source-to-build manifest stay blocked/pending (no artifact, no build freeze, unknown signing never upgraded)', () => {
  const git = (args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();
  const commit = git(['rev-parse', 'HEAD']);
  const tree = git(['rev-parse', 'HEAD^{tree}']);
  const branch = git(['branch', '--show-current']);
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  const now = new Date().toISOString();

  // Only facts that really exist in the checkout are supplied. No artifact,
  // no builtAt, no test profile, no release gate → the manifest must not pass.
  const sparse = {
    candidate: { id: 'w378-current-source-checkout', version: pkg.version, build: commit.slice(0, 12) },
    repo: { commit, tree, branch, channel: 'stable' },
    runtime: { node: process.version },
    signing: { mode: 'unknown' },
  };
  const manifest = assembleSourceToBuildManifest(sparse, { now });
  assert.equal(manifest.schema, SOURCE_TO_BUILD_MANIFEST_SCHEMA);
  assert.equal(manifest.releaseGate.status, 'blocked', 'a source checkout without an artifact is not a frozen candidate');
  const blockCodes = manifest.releaseGate.blocks.map((block) => block.code);
  assert.ok(blockCodes.includes('artifact_missing'));
  assert.ok(blockCodes.includes('signing_state_unknown'));
  assert.equal(manifest.signing.mode, 'unknown');
  assert.equal(manifest.signing.developerId, null);
  assert.equal(manifest.signing.notarized, null);
  assert.equal(manifest.signing.verified, null, 'unknown signing must not be upgraded to verified');

  const validation = validateSourceToBuildManifest(manifest);
  assert.equal(validation.releaseReady, false);
  assert.equal(validation.gateStatus, 'blocked');
  assert.ok(validation.summary.errors > 0);
  assert.ok(validation.findings.some((finding) => finding.code === 'signing_state_unknown'));

  // And an ad-hoc dev signing claim with Developer ID/notarized/verified true
  // is rejected as an overclaim — there is no "dev is signed" pass here.
  const overclaim = assembleSourceToBuildManifest({
    ...sparse,
    signing: { mode: 'ad-hoc', developerId: true, notarized: true, verified: true },
  }, { now });
  assert.equal(overclaim.releaseGate.status, 'blocked');
  assert.ok(overclaim.releaseGate.blocks.some((block) => block.code === 'signing_overclaim'));
  assert.equal(overclaim.releaseGate.blocks.some((block) => block.code === 'signing_state_unknown'), false);
});
