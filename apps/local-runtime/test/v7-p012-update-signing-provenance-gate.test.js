// V7.1 P0-12 / SW-484 / W378-G2 — update signing/provenance gate on the REAL
// owner-loopback update routes.
//
// What is proven (all temp, synthetic, no network download, no real installer):
//   - a fresh temp runtime (temp SQLite file through all migrations, temp
//     dataDir, autoStartScheduler:false, gated loopback IdP owner session) runs
//     the real /api/v1/updates/{check,preview,apply} handlers;
//   - a synthetic Ed25519 key pair is generated in memory per test file and
//     injected through createApp({ updateSigningTrust: { trustedKeys } }); no
//     key is bundled and the no-verifier runtime answers 503 fail-closed on
//     check/preview/apply while GET status remains readable and read-only;
//   - a detached manifest.sig.json binds the manifest digest, channel, version,
//     signer/team identity and artifact metadata; only a candidate that
//     verifies passes check → preview → apply (consent) and installs content;
//   - unsigned, invalid/forged signature, unknown key, impersonated signer/team,
//     expired/future signature, envelope/manifest channel mismatch, manifest
//     digest mismatch, artifact metadata/bytes mismatch and staged-copy tamper
//     are refused BEFORE any engine call: update-root tree snapshot unchanged,
//     nothing staged, no consent/backup/audit write, version/data unchanged;
//   - GET /api/v1/updates/status stays read-only even with no verifier.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createApp } from '../src/app.js';
import { createUpdateSigningGate } from '../src/updateSigningGate.js';
import {
  UPDATE_SIGNATURE_FILENAME, normalizeUpdateSigningTrust, verifyUpdateSignatureEnvelope,
} from '../../../packages/shall-product/src/updateSigning.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  checkForUpdate, initializeInstall, previewUpdate,
} from '../../../scripts/shall-updates.mjs';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const KIT = createUpdateSigningTestKit();
const OTHER_KIT = createUpdateSigningTestKit({ keyId: 'w484-other-key', signerId: 'w484-other-publisher', teamId: 'TEAM-W484-OTHER' });

const CLIENT_ID = '1234567890-w484test.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts.
const CLIENT_SECRET = ['w484', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4841', email: 'w484-owner@example.invalid', email_verified: true,
  name: 'W484 Owner', picture: 'https://example.invalid/w484-owner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const CANDIDATE_CONTENT = 'export const w484SyntheticFeature = "signed";\n';
const TAMPERED_CONTENT = 'export const w484SyntheticFeature = "TAMPED";\n';
assert.equal(Buffer.byteLength(TAMPERED_CONTENT), Buffer.byteLength(CANDIDATE_CONTENT));
const OWNER_DATA = 'SW-484 synthetic owner data — must survive every accepted update\n';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Auth + temp runtime harness (owner loopback)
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
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function signIn(app) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const response = await fetch(new URL(started.authorizationUrl), { redirect: 'manual' });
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
      verifiedAt: new Date().toISOString(), method: 'w484-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w484-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w484-synthetic-test-identity' },
  });
}

async function withRuntime(run, { updateSigningTrust = KIT.updateSigningTrust } = {}) {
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
      users: [OWNER_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w484-update-signing-'));
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7HostResourceFacts: () => ({}), updateSigningTrust,
    });
    const { app, db } = runtime;
    assert.ok(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c >= 68,
      'the temp SQLite file must be through all migrations');
    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerApi = clientFor(app, owner.cookie);
    return await run({ runtime, app, db, dir, provider, ownerApi });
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

function trapFetch() {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('SW-484: update routes must not perform network I/O');
  };
  return { get calls() { return calls; }, restore() { globalThis.fetch = original; } };
}

// ---------------------------------------------------------------------------
// Synthetic update fixtures (temp dirs only)
// ---------------------------------------------------------------------------

function newUpdateRoot(base, name, { version = '1.0.0', channel = 'stable' } = {}) {
  const root = join(base, name);
  const init = initializeInstall({
    root, version, channel, dataSchemaVersion: 1,
    files: { 'main.js': `export const version = ${JSON.stringify(version)};\n` },
  });
  assert.equal(init.ok, true, `initializeInstall failed: ${JSON.stringify(init)}`);
  const note = join(root, 'data', 'owner', 'note.txt');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, OWNER_DATA, 'utf8');
  return root;
}

function writeCandidate(base, name, {
  version = '1.1.0', channel = 'stable', content = CANDIDATE_CONTENT, signing = true, kit = KIT, signOptions = {},
} = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, 'payload'), { recursive: true });
  const bytes = Buffer.from(content, 'utf8');
  writeFileSync(join(dir, 'payload', 'feature.js'), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel, version,
    releasedAt: '2026-12-23T00:00:00.000Z', notes: 'SW-484 synthetic signed content candidate; no network/install',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{
      path: 'payload/feature.js', target: 'lib/feature.js', sha256: sha256(bytes), bytes: bytes.length,
    }],
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (signing) kit.signCandidate(dir, signOptions);
  return { dir, manifest };
}

function stagedCounts(root) {
  const counts = { stable: [], beta: [], development: [] };
  for (const channel of Object.keys(counts)) {
    const dir = join(root, 'state', 'candidates', channel);
    if (!existsSync(dir)) continue;
    counts[channel] = readdirSync(dir).filter((name) => !name.startsWith('.')).sort();
  }
  return counts;
}

function inventoryTree(root) {
  const out = {};
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(child);
      if (stat.isDirectory()) walk(child, key);
      else if (stat.isFile()) out[key] = { sha256: sha256(readFileSync(child)), bytes: stat.size, mode: stat.mode & 0o777 };
      else out[key] = { special: 'non-regular' };
    }
  };
  walk(root, '');
  return out;
}
const snapshot = (root) => JSON.stringify(inventoryTree(root));
const emptyStaged = { stable: [], beta: [], development: [] };

// ---------------------------------------------------------------------------
// 1. Positive control: a verified signed candidate is the only path to install
// ---------------------------------------------------------------------------

test('SW-484 signed candidate passes owner-loopback check → preview → apply; GET status stays read-only', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'positive'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    const candidate = writeCandidate(sources, 'up');
    const before = snapshot(root);

    await withUpdateEnv(root, candidate.dir, async () => {
      const statusBefore = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(statusBefore.status, 200);
      assert.equal(statusBefore.body.ok, true);
      assert.equal(statusBefore.body.version, '1.0.0');
      assert.equal(snapshot(root), before, 'GET /api/v1/updates/status must not write anything');

      const fetchTrap = trapFetch();
      try {
        const check = await h.ownerApi.post('/api/v1/updates/check', {});
        assert.equal(check.status, 200, check.text);
        assert.equal(check.body.ok, true, check.text);
        assert.equal(check.body.available, true, check.text);
        assert.equal(check.body.channel, 'stable');
        const candidateId = check.body.candidateId;
        assert.ok(candidateId.startsWith('1.1.0-'));
        const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);
        assert.equal(existsSync(join(stagedDir, UPDATE_SIGNATURE_FILENAME)), true,
          'the detached signature envelope must be carried into the staged candidate');

        // Preview without an explicit candidateId must resolve the single staged
        // candidate through the same read-only signature gate.
        const preview = await h.ownerApi.post('/api/v1/updates/preview', {});
        assert.equal(preview.status, 200, preview.text);
        assert.equal(preview.body.ok, true, preview.text);
        assert.equal(preview.body.candidateId, candidateId);
        assert.ok(preview.body.consent?.token, 'verified preview issues the one-time consent token');

        const applied = await h.ownerApi.post('/api/v1/updates/apply', {
          candidateId, consentToken: preview.body.consent.token,
        });
        assert.equal(applied.status, 200, applied.text);
        assert.equal(applied.body.ok, true, applied.text);
        assert.equal(fetchTrap.calls, 0, 'no network I/O during check/preview/apply');
      } finally { fetchTrap.restore(); }

      const statusAfter = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(statusAfter.body.version, '1.1.0');
      assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
      assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
      assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
      assert.ok(readdirSync(join(root, 'state', 'backups')).length >= 1, 'a verified apply still makes a backup');
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Missing verifier fails closed everywhere, without touching the install
// ---------------------------------------------------------------------------

test('SW-484 no trusted verifier fails closed on check/preview/apply before any update-root write; GET status stays readable', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'missing-verifier'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    const candidate = writeCandidate(sources, 'up');

    await withUpdateEnv(root, sources, async () => {
      const before = snapshot(root);
      const status = await h.ownerApi.get('/api/v1/updates/status');
      assert.equal(status.status, 200, status.text);
      assert.equal(status.body.ok, true);
      assert.equal(status.body.version, '1.0.0');
      assert.equal(snapshot(root), before, 'GET status is preserved and read-only without a verifier');

      const check = await h.ownerApi.post('/api/v1/updates/check', {});
      assert.equal(check.status, 503, check.text);
      assert.equal(check.body.code, 'update_signing_unavailable');
      assert.equal(snapshot(root), before, 'a missing verifier must not stage, lock or audit');
      assert.deepEqual(stagedCounts(root), emptyStaged);

      // Seed a real staged candidate + engine consent directly to prove the
      // route gate refuses preview and apply even for a candidate staged by
      // an older/CLI path when no trusted verifier exists.
      const engineCheck = checkForUpdate({ root, source: candidate.dir, updateSigningTrust: KIT.updateSigningTrust });
      assert.equal(engineCheck.ok, true, JSON.stringify(engineCheck));
      const enginePreview = previewUpdate({ root, candidateId: engineCheck.candidateId, activeTasks: 0, updateSigningTrust: KIT.updateSigningTrust });
      assert.equal(enginePreview.ok, true, JSON.stringify(enginePreview));
      const seeded = snapshot(root);

      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: engineCheck.candidateId });
      assert.equal(preview.status, 503, preview.text);
      assert.equal(preview.body.code, 'update_signing_unavailable');
      assert.equal(snapshot(root), seeded, 'preview refusal is read-only (existing consent/audit untouched)');

      const apply = await h.ownerApi.post('/api/v1/updates/apply', {
        candidateId: engineCheck.candidateId, consentToken: enginePreview.consent.token,
      });
      assert.equal(apply.status, 503, apply.text);
      assert.equal(apply.body.code, 'update_signing_unavailable');
      assert.equal(snapshot(root), seeded, 'apply refusal is read-only; no backup/app/install/consent write');
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');
      assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
    });
  }, { updateSigningTrust: null });

  const emptyGate = createUpdateSigningGate({ trustedKeys: [] });
  assert.equal(emptyGate.available, false, 'an empty trusted key registry is not a production default');
  const invalidGate = createUpdateSigningGate({ trustedKeys: [{ keyId: 'x' }] });
  assert.equal(invalidGate.available, false, 'an invalid trust entry cannot silently become a default');
});

// ---------------------------------------------------------------------------
// 3. All candidate/trust refusals are denied at check before staging
// ---------------------------------------------------------------------------

test('SW-484 unsigned, forged, unknown-signer, expired, channel/digest/artifact mismatches are refused before staging', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'refusals'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const realNow = Date.now();
    const before = snapshot(root);

    const scenarios = [
      ['unsigned', () => writeCandidate(sources, 'unsigned', { signing: false }), 'update_signature_missing'],
      ['invalid-json-envelope', () => { const c = writeCandidate(sources, 'invalid-json-envelope'); writeFileSync(join(c.dir, UPDATE_SIGNATURE_FILENAME), '{'); return c; }, 'update_signature_invalid'],
      ['forged-signature-bytes', () => {
        const c = writeCandidate(sources, 'forged-signature-bytes');
        const env = JSON.parse(readFileSync(join(c.dir, UPDATE_SIGNATURE_FILENAME), 'utf8'));
        env.signature = Buffer.alloc(64).toString('base64');
        writeFileSync(join(c.dir, UPDATE_SIGNATURE_FILENAME), JSON.stringify(env));
        return c;
      }, 'update_signature_invalid'],
      ['unknown-key', () => writeCandidate(sources, 'unknown-key', { kit: OTHER_KIT }), 'update_signature_unknown_signer'],
      ['impersonated-signer', () => writeCandidate(sources, 'impersonated-signer', { signOptions: { signerId: 'w484-impersonator' } }), 'update_signature_unknown_signer'],
      ['wrong-team', () => writeCandidate(sources, 'wrong-team', { signOptions: { teamId: 'TEAM-W484-OTHER' } }), 'update_signature_unknown_signer'],
      ['expired', () => writeCandidate(sources, 'expired', { signOptions: { now: realNow, issuedAt: iso(realNow - 120_000), expiresAt: iso(realNow - 60_000) } }), 'update_signature_expired'],
      ['future-issued', () => writeCandidate(sources, 'future-issued', { signOptions: { now: realNow, issuedAt: iso(realNow + 3_600_000), expiresAt: iso(realNow + 7_200_000) } }), 'update_signature_not_yet_valid'],
      ['envelope-channel', () => writeCandidate(sources, 'envelope-channel', { signOptions: { channel: 'development' } }), 'update_signature_channel_mismatch'],
      ['artifact-digest', () => writeCandidate(sources, 'artifact-digest', { signOptions: { artifactsDigest: 'f'.repeat(64) } }), 'update_signature_artifact_mismatch'],
      ['signed-version', () => writeCandidate(sources, 'signed-version', { signOptions: { version: '9.9.9' } }), 'update_signature_manifest_mismatch'],
      ['signed-manifest-digest', () => {
        const c = writeCandidate(sources, 'signed-manifest-digest');
        const m = JSON.parse(readFileSync(join(c.dir, 'manifest.json'), 'utf8'));
        m.notes = 'SW-484 manifest bytes changed after signing — digest must no longer match';
        writeFileSync(join(c.dir, 'manifest.json'), JSON.stringify(m, null, 2));
        return c;
      }, 'update_signature_manifest_mismatch'],
      ['wrong-install-channel', () => writeCandidate(sources, 'wrong-install-channel', { channel: 'development' }), 'channel_mismatch'],
    ];

    await withUpdateEnv(root, sources, async () => {
      for (const [name, build, expectedCode] of scenarios) {
        build();
        const response = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: name });
        assert.equal(response.status, 200, `${name}: ${response.text}`);
        assert.equal(response.body.ok, false, `${name}: ${response.text}`);
        assert.equal(response.body.available, false, `${name}: ${response.text}`);
        assert.equal(response.body.code, expectedCode, `${name}: ${response.text}`);
        assert.equal(snapshot(root), before, `${name}: refused check must not stage, lock, audit or write the install root`);
        assert.deepEqual(stagedCounts(root), emptyStaged, `${name}: no candidate may be staged`);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 4. Artifact tamper is refused at the source and again from the staged copy
// ---------------------------------------------------------------------------

test('SW-484 artifact tamper refused at check; staged-copy tamper refused at preview and apply before consent/install writes', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'artifact'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    const candidate = writeCandidate(sources, 'up');
    const beforeRoot = snapshot(root);

    await withUpdateEnv(root, candidate.dir, async () => {
      // (a) Source artifact tampered with the same byte length → check refuses before staging.
      writeFileSync(join(candidate.dir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const checkTampered = await h.ownerApi.post('/api/v1/updates/check', {});
      assert.equal(checkTampered.status, 200, checkTampered.text);
      assert.equal(checkTampered.body.ok, false);
      assert.equal(checkTampered.body.code, 'artifact_sha256_mismatch');
      assert.equal(snapshot(root), beforeRoot, 'tampered source refusal writes nothing');
      assert.deepEqual(stagedCounts(root), emptyStaged);

      // Repair source → valid check stages the signed candidate.
      writeFileSync(join(candidate.dir, 'payload', 'feature.js'), CANDIDATE_CONTENT);
      const check = await h.ownerApi.post('/api/v1/updates/check', {});
      assert.equal(check.body.ok, true, JSON.stringify(check.body));
      const candidateId = check.body.candidateId;
      const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);

      // (b) Tamper the staged artifact → preview refuses with no consent/audit write.
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const beforePreview = snapshot(root);
      const previewTampered = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(previewTampered.status, 200, previewTampered.text);
      assert.equal(previewTampered.body.ok, false);
      assert.equal(previewTampered.body.code, 'artifact_sha256_mismatch');
      assert.equal(previewTampered.body.consent, null);
      assert.equal(previewTampered.body.blockers[0].gate, 'candidate');
      assert.equal(previewTampered.body.blockers[0].code, 'artifact_sha256_mismatch');
      assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
      assert.equal(snapshot(root), beforePreview, 'preview refusal is read-only');

      // Repair → valid preview issues a consent token.
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), CANDIDATE_CONTENT);
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
      const token = preview.body.consent.token;

      // (c) Tamper after consent → apply gate refuses BEFORE the engine consumes
      // the token or writes a backup / swaps the app.
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const beforeApply = snapshot(root);
      const applyTampered = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
      assert.equal(applyTampered.status, 200, applyTampered.text);
      assert.equal(applyTampered.body.ok, false);
      assert.equal(applyTampered.body.code, 'candidate_integrity_failed');
      assert.equal(applyTampered.body.cause, 'artifact_sha256_mismatch');
      assert.equal(snapshot(root), beforeApply, 'denied apply performs no filesystem side effect at all');
      assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true, 'gate is read-only and leaves the token for expiry/new preview');
      assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0);
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');

      // (d) Repairing the exact consented bytes and applying with the same token succeeds.
      writeFileSync(join(stagedDir, 'payload', 'feature.js'), CANDIDATE_CONTENT);
      const applied = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
      assert.equal(applied.body.ok, true, JSON.stringify(applied.body));
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.1.0');
      assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Staged manifest/digest tamper is refused at preview
// ---------------------------------------------------------------------------

test('SW-484 staged manifest digest tamper is refused at preview before consent/audit writes', async () => {
  await withRuntime(async (h) => {
    const base = join(h.dir, 'staged-digest'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    const candidate = writeCandidate(sources, 'up');

    await withUpdateEnv(root, candidate.dir, async () => {
      const check = await h.ownerApi.post('/api/v1/updates/check', {});
      assert.equal(check.body.ok, true, JSON.stringify(check.body));
      const candidateId = check.body.candidateId;
      const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);
      const stagedManifest = JSON.parse(readFileSync(join(stagedDir, 'manifest.json'), 'utf8'));
      stagedManifest.notes = 'SW-484 staged manifest changed after signing';
      writeFileSync(join(stagedDir, 'manifest.json'), JSON.stringify(stagedManifest, null, 2));

      const before = snapshot(root);
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(preview.status, 200, preview.text);
      assert.equal(preview.body.ok, false);
      assert.ok(['update_signature_manifest_mismatch', 'candidate_id_mismatch'].includes(preview.body.code), preview.text);
      assert.equal(preview.body.consent, null);
      assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
      assert.equal(snapshot(root), before, 'staged digest refusal is read-only');
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');
    });
  });
});

// ---------------------------------------------------------------------------
// 6. Signature expiry is re-checked at apply against the injected clock
// ---------------------------------------------------------------------------

test('SW-484 signature expiry at apply is denied before consent consumption/install using the injected clock', async () => {
  const clock = { now: Date.now() - 30_000 };
  const trust = { trustedKeys: KIT.trustedKeys, now: () => new Date(clock.now) };
  await withRuntime(async (h) => {
    const base = join(h.dir, 'expiry'); mkdirSync(base);
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    const candidate = writeCandidate(sources, 'up', {
      signOptions: { now: clock.now, issuedAt: iso(clock.now - 60_000), expiresAt: iso(clock.now + 600_000) },
    });

    await withUpdateEnv(root, candidate.dir, async () => {
      const check = await h.ownerApi.post('/api/v1/updates/check', {});
      assert.equal(check.body.ok, true, JSON.stringify(check.body));
      const candidateId = check.body.candidateId;
      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
      assert.equal(preview.body.ok, true, JSON.stringify(preview.body));
      const token = preview.body.consent.token;

      // Advance the injected clock far past expiry.
      clock.now += 3_600_000;
      const beforeApply = snapshot(root);
      const apply = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
      assert.equal(apply.status, 200, apply.text);
      assert.equal(apply.body.ok, false, apply.text);
      assert.equal(apply.body.code, 'update_signature_expired', apply.text);
      assert.equal(snapshot(root), beforeApply, 'expired apply is read-only; nothing consumed/installed');
      assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
      assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0);
      assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');
    });
  }, { updateSigningTrust: trust });
});


// ---------------------------------------------------------------------------
// 7. Pure verifier contract + no bundled key material
// ---------------------------------------------------------------------------

test('SW-484 pure verifier surface: valid envelope verifies; digest/channel/signer/expiry/signature tamper fails closed; no key bundled', async () => {
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [{ path: 'payload/feature.js', target: 'lib/feature.js', sha256: 'a'.repeat(64), bytes: 12 }],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const now = Date.now();
  const envelope = KIT.buildEnvelope(manifest, manifestBytes, { now });
  const good = verifyUpdateSignatureEnvelope({ manifest, manifestBytes, envelope, trustedKeys: KIT.trustedKeys, now });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.signer.keyId, KIT.keyId);
  assert.equal(good.signer.signerId, KIT.signerId);
  assert.equal(good.signer.teamId, KIT.teamId);

  const bad = (mutate, expected) => {
    const copy = JSON.parse(JSON.stringify(envelope));
    mutate(copy);
    const result = verifyUpdateSignatureEnvelope({ manifest, manifestBytes, envelope: copy, trustedKeys: KIT.trustedKeys, now });
    assert.equal(result.ok, false, expected);
    assert.equal(result.code, expected);
  };
  bad((e) => { e.channel = 'development'; }, 'update_signature_channel_mismatch');
  bad((e) => { e.subject.manifestSha256 = '0'.repeat(64); }, 'update_signature_manifest_mismatch');
  bad((e) => { e.subject.artifactsDigest = '0'.repeat(64); }, 'update_signature_artifact_mismatch');
  bad((e) => { e.keyId = 'w484-untrusted-key'; }, 'update_signature_unknown_signer');
  bad((e) => { e.signer.teamId = 'TEAM-W484-OTHER'; }, 'update_signature_unknown_signer');
  bad((e) => { e.signature = Buffer.alloc(64).toString('base64'); }, 'update_signature_invalid');
  assert.equal(verifyUpdateSignatureEnvelope({ manifest, manifestBytes, envelope, trustedKeys: [], now }).code, 'update_signing_unavailable');
  assert.equal(verifyUpdateSignatureEnvelope({ manifest, manifestBytes, envelope, trustedKeys: KIT.trustedKeys, now: now + 2 * 60 * 60 * 1000 }).code, 'update_signature_expired');

  assert.ok(normalizeUpdateSigningTrust(KIT.trustedKeys).has(KIT.keyId));
  // No default/bundled trust: an empty/absent registry is unavailable and fails closed.
  assert.equal(createUpdateSigningGate(null).available, false);
  assert.equal(createUpdateSigningGate({ trustedKeys: [] }).available, false);
  assert.equal(createUpdateSigningGate({ trustedKeys: [] }).verifySource({ root: '/nonexistent', source: '/nonexistent' }).code, 'update_signing_unavailable');

  // No PEM/key material is committed in the production modules.
  for (const file of ['../src/updateSigningGate.js', '../../../packages/shall-product/src/updateSigning.js', '../src/app.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.equal(/-----BEGIN (?:PRIVATE|PUBLIC) KEY-----/.test(source), false, `${file} must not bundle key material`);
    assert.equal(source.includes('w484-test-update-key'), false, `${file} must not carry a test key id`);
  }
  for (const file of ['../src/updateSigningGate.js', '../../../packages/shall-product/src/updateSigning.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.equal(/node:(?:http|https|net|tls|dgram|child_process|worker_threads)|\bfetch\s*\(/.test(source), false,
      `${file} must not import or call network/process APIs`);
  }
});
