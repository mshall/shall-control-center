// V7.1 P0-12 / SW-495 / W378-G2 / R05 — INDEPENDENT validation of the owner
// update-route signing/provenance gate added by SW-484.
//
// Validation only: this file creates no source change. It independently
// generates two fresh in-memory Ed25519 keys with node:crypto and builds its
// own domain-separated payload/envelope builder (it does NOT use the SW-484
// updateSigningTestKit helper). The only imports from the product are the
// public contract (`updateSignaturePayload`, used as a byte-for-byte
// cross-check) and the real runtime/engine entry points under test.
//
// What is proven independently:
//   - static contract: apps/local-runtime/src/app.js is exactly 16410 lines,
//     the gate is wired before the engine in check/preview/apply only, status
//     and rollback/channel blocks never call it, the gate imports only
//     read-only FS/crypto helpers and no key material is bundled;
//   - no trusted registry: check/preview/apply answer 503
//     update_signing_unavailable before any staging/lock/audit/consent/backup
//     write (whole update-root tree snapshot unchanged), while GET status is
//     readable and read-only; empty/malformed/duplicate/RSA registries and an
//     invalid clock all fail closed;
//   - a valid independently-signed candidate passes owner-loopback
//     check -> preview -> apply into a temp root and installs the synthetic
//     content; zero fetch calls are made; rollback and GET status keep
//     working in a second runtime that has NO signing trust at all;
//   - 24 source-candidate tamper/trust-refusal cases produce the exact expected
//     code at check and leave the whole update root byte/mode-identical with
//     nothing staged;
//   - staged artifact tamper is refused at preview and apply before consent
//     consumption/backup/app writes, and the same token then still applies the
//     repaired pristine bytes;
//   - a staged manifest/envelope tamper matrix is refused at preview with
//     exact codes and at apply with the documented candidate_integrity_failed
//     mapping; the tree does not change and the token stays usable;
//   - expiry is re-evaluated at apply through the injected clock and refuses
//     before consent consumption;
//   - SW-565 supersedes the old direct-engine residual (case 8): the engine
//     path now requires the same detached signature gate and accepts a signed
//     candidate only with injected trust. G4 remains open
//     (no runtime build/commit observation); releaseProvenance now models beta
//     alongside stable/development. W517 later
//     superseded the G3 gap: releaseProvenance now models caller-attested
//     teamIdentifier/signerId (no certificate chain/codesign verification).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHash, generateKeyPairSync, sign as cryptoSign,
} from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { createUpdateSigningGate } from '../src/updateSigningGate.js';
import { updateSignaturePayload } from '../../../packages/shall-product/src/updateSigning.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  applyUpdate, checkForUpdate, initializeInstall, previewUpdate,
} from '../../../scripts/shall-updates.mjs';

const SIG_FILE = 'manifest.sig.json';
const ENVELOPE_SCHEMA = 'shall-update-signature';
const PAYLOAD_DOMAIN = 'shall-update-signature/v1';

const CANDIDATE_CONTENT = 'export const w495SyntheticMarker = "signed";\n';
const TAMPERED_CONTENT = 'export const w495SyntheticMarker = "TAMPER";\n';
assert.equal(Buffer.byteLength(TAMPERED_CONTENT), Buffer.byteLength(CANDIDATE_CONTENT),
  'artifact byte tamper must keep the size identical so the hash check is the refusing gate');
const OWNER_DATA = 'SW-495 synthetic owner data — must survive every accepted update\n';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Independent synthetic Ed25519 credentials (node:crypto, in memory only)
// ---------------------------------------------------------------------------

function newSyntheticKey({ keyId, signerId, teamId }) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const trustedKey = Object.freeze({ keyId, publicKey: publicKeyPem, signerId, teamId });
  return Object.freeze({
    keyId, signerId, teamId, publicKeyPem, privateKey, trustedKey,
    trustedKeys: [trustedKey],
    updateSigningTrust: { trustedKeys: [trustedKey] },
  });
}

// Two independent per-process keys only. No key material is committed, bundled
// or production; the private keys stay in this test process memory.
const KEY_A = newSyntheticKey({
  keyId: 'w495-synthetic-primary-key',
  signerId: 'w495-synthetic-publisher',
  teamId: 'TEAM-W495-SYNTHETIC',
});
const KEY_B = newSyntheticKey({
  keyId: 'w495-synthetic-other-key',
  signerId: 'w495-synthetic-other-publisher',
  teamId: 'TEAM-W495-OTHER',
});
assert.match(KEY_A.publicKeyPem, /-----BEGIN PUBLIC KEY-----/);

function artifactsDigest(manifest) {
  const projected = manifest.artifacts.map((artifact) => ({
    path: artifact.path, target: artifact.target, sha256: artifact.sha256, bytes: artifact.bytes,
  }));
  return sha256(JSON.stringify(projected));
}

// Independent reconstruction of the documented domain-separated bytes. The
// helper below also asserts byte equality with the product's public contract.
function independentPayload(manifest, manifestDigest, envelope) {
  const fields = [
    PAYLOAD_DOMAIN,
    `algorithm:${envelope.algorithm}`,
    `keyId:${envelope.keyId}`,
    `signerId:${envelope.signer.id}`,
    `teamId:${envelope.signer.teamId}`,
    `channel:${envelope.channel}`,
    `manifestSha256:${manifestDigest}`,
    `version:${manifest.version}`,
    `artifactsDigest:${artifactsDigest(manifest)}`,
    `issuedAt:${envelope.issuedAt}`,
    `expiresAt:${envelope.expiresAt}`,
  ];
  return Buffer.from(`${fields.join('\n')}\n`, 'utf8');
}

function signCandidate(dir, key = KEY_A, opts = {}) {
  const manifestBytes = readFileSync(join(dir, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const now = opts.now ?? Date.now();
  const envelope = {
    schema: opts.schema ?? ENVELOPE_SCHEMA,
    schemaVersion: opts.schemaVersion ?? 1,
    algorithm: opts.algorithm ?? 'ed25519',
    keyId: opts.keyId ?? key.keyId,
    signer: {
      id: opts.signerId ?? key.signerId,
      teamId: opts.teamId ?? key.teamId,
    },
    channel: opts.channel ?? manifest.channel,
    subject: {
      manifestSha256: opts.manifestSha256 ?? sha256(manifestBytes),
      version: opts.version ?? manifest.version,
      artifactsDigest: opts.artifactsDigest ?? artifactsDigest(manifest),
    },
    issuedAt: opts.issuedAt ?? iso(now - 60_000),
    expiresAt: opts.expiresAt ?? iso(now + 10 * 60 * 1000),
  };
  const manifestDigest = sha256(manifestBytes);
  const payload = independentPayload(manifest, manifestDigest, envelope);
  assert.deepEqual(payload, updateSignaturePayload({ manifest, manifestDigest, envelope }),
    'the independent payload builder must match the documented update signature contract');
  envelope.signature = opts.signature
    ?? cryptoSign(null, payload, key.privateKey).toString('base64');
  writeFileSync(join(dir, SIG_FILE), JSON.stringify(envelope, null, 2));
  return envelope;
}

function writeCandidate(base, name, {
  version = '1.1.0', channel = 'stable', content = CANDIDATE_CONTENT,
  signing = true, key = KEY_A, sign = {},
} = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, 'payload'), { recursive: true });
  const bytes = Buffer.from(content, 'utf8');
  writeFileSync(join(dir, 'payload', 'feature.js'), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel, version,
    releasedAt: '2026-12-23T00:00:00.000Z',
    notes: 'SW-495 independent synthetic signed content candidate; no network/install',
    compatibility: {
      minVersion: '1.0.0', maxVersion: null, allowDowngrade: false,
      dataSchema: { from: 1, to: 1 },
    },
    artifacts: [{
      path: 'payload/feature.js', target: 'lib/feature.js',
      sha256: sha256(bytes), bytes: bytes.length,
    }],
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (signing) signCandidate(dir, key, sign);
  return { dir, manifest };
}

function mutateEnvelope(dir, mutate) {
  const envelope = JSON.parse(readFileSync(join(dir, SIG_FILE), 'utf8'));
  mutate(envelope);
  writeFileSync(join(dir, SIG_FILE), JSON.stringify(envelope, null, 2));
}

function mutateManifest(dir, mutate) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  mutate(manifest);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

function flipSignatureByte(dir) {
  mutateEnvelope(dir, (envelope) => {
    const bytes = Buffer.from(envelope.signature, 'base64');
    bytes[0] ^= 0xff;
    envelope.signature = bytes.toString('base64');
  });
}

// ---------------------------------------------------------------------------
// Auth + real temp runtime harness (owner loopback)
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

const CLIENT_ID = '1234567890-w495validate.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts.
const CLIENT_SECRET = ['w495', 'validation-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w495-owner-1', email: 'w495-owner@example.invalid', email_verified: true,
  name: 'W495 Validation Owner', picture: 'https://example.invalid/w495-owner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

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
      verifiedAt: new Date().toISOString(), method: 'w495-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w495-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w495-synthetic-test-identity' },
  });
}

// A real createApp instance with a temp SQLite file, temp dataDir, owner-loopback
// IdP and an optional injected signing trust/clock. Each call owns its own
// runtime directory; the caller-owned `baseDir` (and any managed update root
// created there) survives so a second runtime can be started over the same root.
async function withRuntime({ baseDir, updateSigningTrust = KEY_A.updateSigningTrust } = {}, run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let runtimeDir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    runtimeDir = baseDir
      ? (mkdirSync(baseDir, { recursive: true }), mkdtempSync(join(baseDir, 'rt-')))
      : mkdtempSync(join(tmpdir(), 'shall-w495-runtime-'));
    runtime = createApp({
      dbPath: join(runtimeDir, 'runtime.sqlite'), dataDir: runtimeDir, autoStartScheduler: false,
      authTestIdp: provider, v7HostResourceFacts: () => ({}), updateSigningTrust,
    });
    const { app, db } = runtime;
    assert.ok(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c >= 70,
      'the temp SQLite file must be through all migrations');
    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerApi = clientFor(app, owner.cookie);
    return await run({ runtime, app, db, runtimeDir, provider, ownerApi });
  } finally {
    if (runtime) {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (runtimeDir) { try { rmSync(runtimeDir, { recursive: true, force: true }); } catch { /* best effort */ } }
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
    throw new Error('SW-495: update routes must not perform network I/O');
  };
  return { get calls() { return calls; }, restore() { globalThis.fetch = original; } };
}

// ---------------------------------------------------------------------------
// Temp update root / candidate / snapshot helpers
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

function stagedCounts(root) {
  const counts = { stable: [], beta: [], development: [] };
  for (const channel of Object.keys(counts)) {
    const dir = join(root, 'state', 'candidates', channel);
    if (!existsSync(dir)) continue;
    counts[channel] = readdirSync(dir).filter((name) => !name.startsWith('.')).sort();
  }
  return counts;
}
const EMPTY_STAGED = { stable: [], beta: [], development: [] };

function inventoryTree(root) {
  const out = {};
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(child);
      if (stat.isSymbolicLink()) {
        out[key] = { type: 'symlink', target: readlinkSync(child), mode: stat.mode & 0o777 };
      } else if (stat.isDirectory()) {
        out[key] = { type: 'dir', mode: stat.mode & 0o777 };
        walk(child, key);
      } else if (stat.isFile()) {
        out[key] = {
          type: 'file', sha256: sha256(readFileSync(child)), bytes: stat.size, mode: stat.mode & 0o777,
        };
      } else {
        out[key] = { type: 'other', mode: stat.mode & 0o777 };
      }
    }
  };
  walk(root, '');
  return out;
}
const snapshot = (root) => JSON.stringify(inventoryTree(root));

// ---------------------------------------------------------------------------
// 1. Static contract: line count, wiring order, read-only imports, no key, limits
// ---------------------------------------------------------------------------

test('SW-495 static contract: app.js 16410 lines, gate-before-engine wiring only on check/preview/apply, read-only imports, no bundled key', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const app = read('../src/app.js');
  const gate = read('../src/updateSigningGate.js');
  const sign = read('../../../packages/shall-product/src/updateSigning.js');
  const engine = read('../../../scripts/shall-updates.mjs');
  const releaseProvenance = read('../../../packages/shall-product/src/releaseProvenance.js');

  const appLineCount = app.endsWith('\n') ? app.slice(0, -1).split('\n').length : app.split('\n').length;
  assert.equal(appLineCount, 16410, 'apps/local-runtime/src/app.js must stay at exactly 16410 lines');

  // One gate construction (plus its import), four updateSigningDenied references
  // (the definition and its three route uses), exactly three verify calls.
  assert.equal((app.match(/createUpdateSigningGate\(/g) ?? []).length, 1, 'one gate construction');
  assert.equal((app.match(/updateSigningDenied/g) ?? []).length, 4, 'definition + three route uses');
  assert.equal((app.match(/updateSigningDenied\(/g) ?? []).length, 3, 'three route uses');
  assert.equal((app.match(/updateSigning\.verify/g) ?? []).length, 3, 'exactly source/preview/apply verify');
  assert.ok(app.includes('updateSigningTrust = null'), 'createApp default trust must be null');
  assert.equal(app.includes('updateSigningTrust = {'), false, 'no default trust literal in createApp');

  const idx = (needle) => {
    const at = app.indexOf(needle);
    assert.ok(at > 0, `missing app.js route marker: ${needle}`);
    return at;
  };
  const statusAt = idx("app.get('/api/v1/updates/status'");
  const checkAt = idx("app.post('/api/v1/updates/check'");
  const previewAt = idx("app.post('/api/v1/updates/preview'");
  const applyAt = idx("app.post('/api/v1/updates/apply'");
  const rollbackAt = idx("app.post('/api/v1/updates/rollback'");
  const channelAt = idx("app.post('/api/v1/updates/channel'");
  assert.ok(statusAt < checkAt && checkAt < previewAt && previewAt < applyAt
    && applyAt < rollbackAt && rollbackAt < channelAt, 'update route registration order is stable');

  const afterChannel = app.indexOf('\n  app.', channelAt + 10);
  assert.ok(afterChannel > channelAt, 'channel route block must end before the next app registration');
  const blocks = {
    status: app.slice(statusAt, checkAt),
    check: app.slice(checkAt, previewAt),
    preview: app.slice(previewAt, applyAt),
    apply: app.slice(applyAt, rollbackAt),
    rollback: app.slice(rollbackAt, channelAt),
    channel: app.slice(channelAt, afterChannel),
  };

  const before = (block, a, b, label) => {
    const at = block.indexOf(a);
    const bt = block.indexOf(b);
    assert.ok(at >= 0, `${label}: ${a} must be present`);
    assert.ok(bt >= 0, `${label}: ${b} must be present`);
    assert.ok(at < bt, `${label}: ${a} must run before ${b}`);
  };
  before(blocks.check, 'updateSigning.verifySource(', 'checkUpdatesNow(', 'check');
  before(blocks.preview, 'updateSigning.verifyPreview(', 'previewUpdates(', 'preview');
  before(blocks.apply, 'updateSigning.verifyApply(', 'applyUpdates(', 'apply');
  for (const name of ['status', 'rollback', 'channel']) {
    assert.equal(blocks[name].includes('updateSigning.'), false,
      `${name} must not consult the candidate signing gate`);
  }
  assert.ok(app.includes("integrity ? 'candidate_integrity_failed' : r.code")
    && app.includes('cause: r.code'), 'apply integrity refusal mapping is kept');

  // Read-only gate surface: only the documented FS/crypto imports and no write
  // or network/process helper anywhere in updateSigningGate.js.
  const gateImports = [...gate.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]).sort();
  assert.deepEqual(gateImports, [
    '../../../packages/shall-product/src/updatePolicy.js',
    '../../../packages/shall-product/src/updateSigning.js',
    'node:crypto', 'node:fs', 'node:path',
  ].sort(), 'gate import allowlist');
  const fsImport = /import\s*{([^}]+)}\s*from\s*'node:fs'/.exec(gate);
  assert.ok(fsImport, 'gate must import node:fs helpers');
  const fsNames = fsImport[1].split(',').map((name) => name.trim()).filter(Boolean).sort();
  assert.deepEqual(fsNames, ['lstatSync', 'readFileSync', 'readdirSync', 'realpathSync'],
    'the gate may import only read-only node:fs helpers');
  assert.equal(/\b(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rmSync|rmdirSync|renameSync|rename|copyFile|copyFileSync|unlinkSync|chmodSync|chownSync|createWriteStream|execFile|execFileSync|spawn|spawnSync|execSync|fetch)\b/.test(gate),
    false, 'gate must not contain write/network/process helpers');
  assert.equal(/node:(?:http|https|net|tls|dgram|child_process|worker_threads)/.test(gate), false);
  assert.equal(gate.includes('releaseProvenance'), false,
    'the gate does not consume the separate releaseProvenance model');

  const signImports = [...sign.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual(signImports, ['node:crypto'], 'pure verifier imports only node:crypto');
  assert.equal(/node:(?:fs|http|https|net|tls|dgram|child_process|worker_threads)/.test(sign), false);
  assert.equal(/\bfetch\s*\(/.test(sign), false);

  // No production/bundled key or certificate material in the reviewed sources.
  // Build the PEM header at runtime so the test does not itself embed a token
  // that a secret scanner would flag.
  const pemBegin = (...label) => ['-----BEGIN', ...label].join(' ');
  for (const [label, source] of [['app.js', app], ['updateSigningGate.js', gate], ['updateSigning.js', sign]]) {
    assert.equal(source.includes(pemBegin('PRIVATE', 'KEY-----')), false, `${label}: no private key`);
    assert.equal(source.includes(pemBegin('PUBLIC', 'KEY-----')), false, `${label}: no public key`);
    assert.equal(source.includes(pemBegin('CERTIFICATE-----')), false, `${label}: no certificate`);
    assert.equal(source.includes(KEY_A.keyId), false, `${label}: no generated key id`);
    assert.equal(source.includes(KEY_A.publicKeyPem.trim().split('\n')[1]), false,
      `${label}: no generated public key bytes`);
  }
  assert.equal(createUpdateSigningGate(null).available, false, 'no default trust');
  assert.equal(createUpdateSigningGate({}).available, false, 'empty config is not trust');

  // W517 supersedes the old W378-G3 gap: releaseProvenance signing now models
  // caller-attested teamIdentifier/signerId and an optional caller-injected
  // trusted allowlist. It still claims no certificate chain/codesign check.
  assert.equal(releaseProvenance.includes('teamIdentifier'), true,
    'W517: releaseProvenance now models caller-attested teamIdentifier signer identity');
  assert.equal(releaseProvenance.includes('trustedTeamIdentifiers'), true,
    'W517: an optional caller-injected trusted team allowlist is supported');
  assert.equal(releaseProvenance.includes('certificate chain'), true,
    'W517: the limit explicitly does not claim certificate-chain verification');
  // Residual G4 facts (documented limits, not new regressions). Beta is now
  // modelled by releaseProvenance; the runtime build/commit observation gap
  // is unchanged.
  const releaseChannels = releaseProvenance.split('\n').find((line) => line.startsWith('export const RELEASE_CHANNELS'));
  assert.ok(releaseChannels && releaseChannels.includes("'stable'") && releaseChannels.includes("'development'")
    && releaseChannels.includes("'beta'"), 'releaseProvenance models stable, beta and development');
  assert.equal(releaseProvenance.includes('updateSigning'), false,
    'the update signing gate is not wired into releaseProvenance');
  assert.ok(app.includes("version: '0.1.0'"),
    'G4: runtime health identity still hardcodes 0.1.0 (no build/commit observation)');

  // SW-565 fixed the W378-G2 residual: the direct engine path now runs the
  // same owner-route signing gate and injects trust only from its caller.
  assert.equal(/from\s+['"][^'"]*updateSigningGate\.js['"]/.test(engine), true,
    'SW-565: the direct engine imports the shared owner update signing gate');
  assert.ok(engine.includes('createUpdateSigningGate') && engine.includes('takeUpdateEngineSigningGate'));
  assert.ok(engine.includes('updateSigningTrust'), 'the engine accepts injected trust, not ambient/default trust');
  assert.equal(engine.includes('UPDATE_SIGNATURE_FILENAME'), true,
    'the engine still carries the detached signature copy into the staged candidate');
});

// ---------------------------------------------------------------------------
// 2. No trust: 503 fail-closed before every engine side effect; GET stays usable
// ---------------------------------------------------------------------------

test('SW-495 no trust fails closed 503 on check/preview/apply with the whole update root unchanged; invalid registries and clock fail closed', async () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-notrust-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const candidate = writeCandidate(sources, 'good');

    await withRuntime({ baseDir: join(base, 'rt'), updateSigningTrust: null }, async (h) => {
      await withUpdateEnv(root, sources, async () => {
        const before = snapshot(root);
        const status0 = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(status0.status, 200, status0.text);
        assert.equal(status0.body.ok, true, status0.text);
        assert.equal(status0.body.version, '1.0.0');
        assert.equal(snapshot(root), before, 'GET status must stay read-only without trust');

        const check = await h.ownerApi.post('/api/v1/updates/check', {});
        assert.equal(check.status, 503, check.text);
        assert.equal(check.body.code, 'update_signing_unavailable', check.text);
        assert.equal(snapshot(root), before, 'no trust: check must not lock/audit/stage');
        assert.deepEqual(stagedCounts(root), EMPTY_STAGED);

        // Seed a genuinely staged candidate + engine consent directly, then
        // prove preview and apply still answer 503 and touch nothing.
        const engineCheck = checkForUpdate({ root, source: candidate.dir, updateSigningTrust: KEY_A.updateSigningTrust });
        assert.equal(engineCheck.ok, true, JSON.stringify(engineCheck));
        const enginePreview = previewUpdate({ root, candidateId: engineCheck.candidateId, activeTasks: 0, updateSigningTrust: KEY_A.updateSigningTrust });
        assert.equal(enginePreview.ok, true, JSON.stringify(enginePreview));
        const seeded = snapshot(root);
        assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

        const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: engineCheck.candidateId });
        assert.equal(preview.status, 503, preview.text);
        assert.equal(preview.body.code, 'update_signing_unavailable', preview.text);
        assert.equal(snapshot(root), seeded, 'no trust: preview must not remove/rewrite consent or audit');

        const apply = await h.ownerApi.post('/api/v1/updates/apply', {
          candidateId: engineCheck.candidateId, consentToken: enginePreview.consent.token,
        });
        assert.equal(apply.status, 503, apply.text);
        assert.equal(apply.body.code, 'update_signing_unavailable', apply.text);
        assert.equal(snapshot(root), seeded, 'no trust: apply must not consume consent/backup/swap');
        assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0, 'no backup may be written');
        assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');
      });
    });

    // Pure registry/clock negative controls: absent/empty/malformed/duplicate/
    // RSA/wrong-algorithm registries cannot become trust, and a bad clock is
    // still unavailable (503) rather than a pass.
    const { publicKey: rsaPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const rsaPem = rsaPublicKey.export({ type: 'spki', format: 'pem' });
    const invalidRegistries = [
      null,
      {},
      { trustedKeys: [] },
      { trustedKeys: [{ keyId: 'x' }] },
      { trustedKeys: [KEY_A.trustedKey, KEY_A.trustedKey] },
      { trustedKeys: [{ ...KEY_A.trustedKey, algorithm: 'rsa-sha256' }] },
      { trustedKeys: [{ ...KEY_A.trustedKey, publicKey: 'not-a-public-key' }] },
      { trustedKeys: [{ ...KEY_A.trustedKey, publicKey: rsaPem }] },
      { trustedKeys: [{ ...KEY_A.trustedKey, signerId: '' }] },
    ];
    for (const config of invalidRegistries) {
      const gate = createUpdateSigningGate(config);
      assert.equal(gate.available, false, `invalid trust registry must not become available: ${JSON.stringify(config)}`);
      const result = gate.verifySource({ root, source: candidate.dir });
      assert.equal(result.ok, false);
      assert.equal(result.code, 'update_signing_unavailable');
      assert.equal(result.status, 503);
    }

    const badClock = createUpdateSigningGate({
      trustedKeys: KEY_A.trustedKeys, now: () => new Date('not-a-valid-clock'),
    });
    assert.equal(badClock.available, true, 'valid keys with a bad clock are configured but clock-unavailable');
    const clockRefusal = badClock.verifySource({ root, source: candidate.dir });
    assert.equal(clockRefusal.ok, false);
    assert.equal(clockRefusal.code, 'update_signing_unavailable');
    assert.equal(clockRefusal.status, 503);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 3. Positive control: independently signed candidate installs; rollback/GET
//    remain ungated in a second runtime with no signing trust at all.
// ---------------------------------------------------------------------------

test('SW-495 independently signed candidate passes check→preview→apply; a no-trust runtime still serves GET status and healthy rollback', async () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-positive-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const candidate = writeCandidate(sources, 'up');
    let candidateId;
    let backupId;

    await withRuntime({ baseDir: join(base, 'rt-a'), updateSigningTrust: { trustedKeys: KEY_A.trustedKeys } }, async (h) => {
      await withUpdateEnv(root, candidate.dir, async () => {
        const before = snapshot(root);
        const status0 = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(status0.status, 200, status0.text);
        assert.equal(status0.body.ok, true, status0.text);
        assert.equal(status0.body.version, '1.0.0');
        assert.equal(snapshot(root), before, 'GET status is read-only');

        const fetchTrap = trapFetch();
        let check;
        let preview;
        let applied;
        try {
          check = await h.ownerApi.post('/api/v1/updates/check', {});
          assert.equal(check.status, 200, check.text);
          assert.equal(check.body.ok, true, check.text);
          assert.equal(check.body.available, true, check.text);
          assert.equal(check.body.channel, 'stable');
          candidateId = check.body.candidateId;
          assert.ok(typeof candidateId === 'string' && candidateId.startsWith('1.1.0-'), check.text);

          const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);
          assert.equal(existsSync(join(stagedDir, SIG_FILE)), true,
            'the detached signature envelope must be staged byte-identically');
          assert.deepEqual(readFileSync(join(stagedDir, SIG_FILE)), readFileSync(join(candidate.dir, SIG_FILE)));
          assert.deepEqual(readFileSync(join(stagedDir, 'manifest.json')), readFileSync(join(candidate.dir, 'manifest.json')));

          preview = await h.ownerApi.post('/api/v1/updates/preview', {});
          assert.equal(preview.status, 200, preview.text);
          assert.equal(preview.body.ok, true, preview.text);
          assert.equal(preview.body.candidateId, candidateId);
          assert.ok(preview.body.consent?.token, 'verified preview issues the one-time consent token');

          applied = await h.ownerApi.post('/api/v1/updates/apply', {
            candidateId, consentToken: preview.body.consent.token,
          });
          assert.equal(applied.status, 200, applied.text);
          assert.equal(applied.body.ok, true, applied.text);
          assert.equal(applied.body.toVersion, '1.1.0', applied.text);
          assert.equal(applied.body.dataPreserved, true, applied.text);
          backupId = applied.body.backupId;
          assert.ok(typeof backupId === 'string' && backupId.length > 0, 'a verified apply makes a backup');
        } finally { fetchTrap.restore(); }
        assert.equal(fetchTrap.calls, 0, 'check/preview/apply must perform no network I/O');

        const status1 = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(status1.status, 200, status1.text);
        assert.equal(status1.body.version, '1.1.0');
        assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
        assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
        assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false,
          'the one-time consent is consumed after a successful apply');
        assert.ok(readdirSync(join(root, 'state', 'backups')).length >= 1, 'a backup exists after apply');
      });
    });

    // Second real runtime: NO signing trust. GET status and rollback (a non
    // candidate-install route) must keep their pre-gate behaviour.
    await withRuntime({ baseDir: join(base, 'rt-b'), updateSigningTrust: null }, async (h) => {
      await withUpdateEnv(root, undefined, async () => {
        const before = snapshot(root);
        const status = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(status.status, 200, status.text);
        assert.equal(status.body.ok, true, status.text);
        assert.equal(status.body.version, '1.1.0');
        assert.equal(snapshot(root), before, 'GET status stays read-only in the no-trust runtime');

        const rollback = await h.ownerApi.post('/api/v1/updates/rollback', { confirm: true, backupId });
        assert.equal(rollback.status, 200, rollback.text);
        assert.equal(rollback.body.ok, true, rollback.text);
        assert.equal(rollback.body.fromVersion, '1.1.0', rollback.text);
        assert.equal(rollback.body.toVersion, '1.0.0', rollback.text);
        assert.equal(rollback.body.backupId, backupId, rollback.text);
        assert.equal(rollback.body.dataPreserved, true, rollback.text);

        const status2 = await h.ownerApi.get('/api/v1/updates/status');
        assert.equal(status2.status, 200, status2.text);
        assert.equal(status2.body.version, '1.0.0');
        assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA,
          'rollback keeps owner data intact');
      });
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 4. Source-candidate tamper/trust matrix: exact code + zero root side effects
// ---------------------------------------------------------------------------

test('SW-495 check refuses unsigned/wrong-schema/tampered/tampered-trust candidates with exact codes and leaves the whole update root untouched', async () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-matrix-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const realNow = Date.now();
    const scenarios = [];
    const add = (name, code, build) => scenarios.push({ name, code, build });

    add('unsigned', 'update_signature_missing', () => writeCandidate(sources, 'unsigned', { signing: false }));
    add('envelope-malformed-json', 'update_signature_invalid', () => {
      const candidate = writeCandidate(sources, 'envelope-malformed-json');
      writeFileSync(join(candidate.dir, SIG_FILE), '{');
      return candidate;
    });
    add('envelope-wrong-schema', 'update_signature_invalid', () => writeCandidate(sources, 'envelope-wrong-schema', {
      sign: { schema: 'shall-update-signature-v2' },
    }));
    add('envelope-wrong-schema-version', 'update_signature_invalid', () => writeCandidate(sources, 'envelope-wrong-schema-version', {
      sign: { schemaVersion: 2 },
    }));
    add('envelope-wrong-algorithm', 'update_signature_invalid', () => writeCandidate(sources, 'envelope-wrong-algorithm', {
      sign: { algorithm: 'rsa-sha256' },
    }));
    add('envelope-channel', 'update_signature_channel_mismatch', () => writeCandidate(sources, 'envelope-channel', {
      sign: { channel: 'development' },
    }));
    add('install-channel', 'channel_mismatch', () => writeCandidate(sources, 'install-channel', {
      channel: 'development',
    }));
    add('manifest-wrong-schema', 'manifest_schema_invalid', () => {
      const candidate = writeCandidate(sources, 'manifest-wrong-schema');
      mutateManifest(candidate.dir, (manifest) => { manifest.schema = 'shall-update-manifest-v2'; });
      return candidate;
    });
    add('manifest-wrong-schema-version', 'unsupported_schema_version', () => {
      const candidate = writeCandidate(sources, 'manifest-wrong-schema-version');
      mutateManifest(candidate.dir, (manifest) => { manifest.schemaVersion = 2; });
      return candidate;
    });
    add('signed-version', 'update_signature_manifest_mismatch', () => writeCandidate(sources, 'signed-version', {
      sign: { version: '9.9.9' },
    }));
    add('manifest-notes-edited', 'update_signature_manifest_mismatch', () => {
      const candidate = writeCandidate(sources, 'manifest-notes-edited');
      mutateManifest(candidate.dir, (manifest) => { manifest.notes = 'SW-495 manifest bytes changed after signing'; });
      return candidate;
    });
    add('manifest-version-edited', 'update_signature_manifest_mismatch', () => {
      const candidate = writeCandidate(sources, 'manifest-version-edited');
      mutateManifest(candidate.dir, (manifest) => { manifest.version = '1.2.0'; });
      return candidate;
    });
    add('envelope-manifest-digest', 'update_signature_manifest_mismatch', () => {
      const candidate = writeCandidate(sources, 'envelope-manifest-digest');
      mutateEnvelope(candidate.dir, (envelope) => {
        envelope.subject.manifestSha256 = '0'.repeat(64);
      });
      return candidate;
    });
    add('envelope-artifacts-digest', 'update_signature_artifact_mismatch', () => {
      const candidate = writeCandidate(sources, 'envelope-artifacts-digest');
      mutateEnvelope(candidate.dir, (envelope) => {
        envelope.subject.artifactsDigest = '0'.repeat(64);
      });
      return candidate;
    });
    add('manifest-artifact-metadata', 'update_signature_artifact_mismatch', () => {
      const candidate = writeCandidate(sources, 'manifest-artifact-metadata');
      // Change signed artifact metadata (target) and fix the manifest digest in
      // the envelope, leaving the signed artifactsDigest stale: only the
      // artifactsDigest binding can catch this now.
      mutateManifest(candidate.dir, (manifest) => { manifest.artifacts[0].target = 'lib/feature-renamed.js'; });
      mutateEnvelope(candidate.dir, (envelope) => {
        envelope.subject.manifestSha256 = sha256(readFileSync(join(candidate.dir, 'manifest.json')));
      });
      return candidate;
    });
    add('artifact-bytes', 'artifact_sha256_mismatch', () => {
      const candidate = writeCandidate(sources, 'artifact-bytes');
      writeFileSync(join(candidate.dir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      return candidate;
    });
    add('artifact-size', 'artifact_size_mismatch', () => {
      const candidate = writeCandidate(sources, 'artifact-size');
      writeFileSync(join(candidate.dir, 'payload', 'feature.js'), `${CANDIDATE_CONTENT}//x`);
      return candidate;
    });
    add('unknown-key', 'update_signature_unknown_signer', () => writeCandidate(sources, 'unknown-key', { key: KEY_B }));
    add('impersonated-signer', 'update_signature_unknown_signer', () => writeCandidate(sources, 'impersonated-signer', {
      sign: { signerId: 'w495-impersonator' },
    }));
    add('wrong-team', 'update_signature_unknown_signer', () => writeCandidate(sources, 'wrong-team', {
      sign: { teamId: 'TEAM-W495-OTHER' },
    }));
    add('expired', 'update_signature_expired', () => writeCandidate(sources, 'expired', {
      sign: { now: realNow, issuedAt: iso(realNow - 120_000), expiresAt: iso(realNow - 60_000) },
    }));
    add('future-issued', 'update_signature_not_yet_valid', () => writeCandidate(sources, 'future-issued', {
      sign: { now: realNow, issuedAt: iso(realNow + 3_600_000), expiresAt: iso(realNow + 7_200_000) },
    }));
    add('forged-signature-bytes', 'update_signature_invalid', () => {
      const candidate = writeCandidate(sources, 'forged-signature-bytes');
      flipSignatureByte(candidate.dir);
      return candidate;
    });
    add('short-signature', 'update_signature_invalid', () => {
      const candidate = writeCandidate(sources, 'short-signature');
      mutateEnvelope(candidate.dir, (envelope) => { envelope.signature = 'AAAA'; });
      return candidate;
    });

    assert.equal(scenarios.length, 24, 'the tamper/trust matrix is 24 independent cases');
    assert.equal(new Set(scenarios.map((scenario) => scenario.name)).size, scenarios.length);

    await withRuntime({ baseDir: join(base, 'rt'), updateSigningTrust: KEY_A.updateSigningTrust }, async (h) => {
      await withUpdateEnv(root, sources, async () => {
        const before = snapshot(root);
        for (const scenario of scenarios) {
          scenario.build();
          const response = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: scenario.name });
          assert.equal(response.status, 200, `${scenario.name}: ${response.text}`);
          assert.equal(response.body.ok, false, `${scenario.name}: ${response.text}`);
          assert.equal(response.body.available, false, `${scenario.name}: refusal must report available:false`);
          assert.equal(response.body.code, scenario.code, `${scenario.name}: ${response.text}`);
          assert.equal(snapshot(root), before,
            `${scenario.name}: refused check must not write/stage/lock/audit anything in the update root`);
          assert.deepEqual(stagedCounts(root), EMPTY_STAGED, `${scenario.name}: no candidate may be staged`);
        }
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');
      });
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 5. Staged artifact tamper at preview/apply: no consent/backup/app write;
//    the same token still applies the repaired pristine bytes.
// ---------------------------------------------------------------------------

test('SW-495 staged artifact tamper is refused at preview and apply before consent consumption or backup, then the same token applies the repaired candidate', async () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-artifact-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const candidate = writeCandidate(sources, 'up');

    await withRuntime({ baseDir: join(base, 'rt'), updateSigningTrust: KEY_A.updateSigningTrust }, async (h) => {
      await withUpdateEnv(root, candidate.dir, async () => {
        const check = await h.ownerApi.post('/api/v1/updates/check', {});
        assert.equal(check.status, 200, check.text);
        assert.equal(check.body.ok, true, check.text);
        const candidateId = check.body.candidateId;
        const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);
        const stagedArtifact = join(stagedDir, 'payload', 'feature.js');

        writeFileSync(stagedArtifact, TAMPERED_CONTENT);
        const tamperedPreviewBefore = snapshot(root);
        const previewTampered = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
        assert.equal(previewTampered.status, 200, previewTampered.text);
        assert.equal(previewTampered.body.ok, false, previewTampered.text);
        assert.equal(previewTampered.body.code, 'artifact_sha256_mismatch', previewTampered.text);
        assert.equal(previewTampered.body.consent, null, previewTampered.text);
        assert.equal(previewTampered.body.autoInstall, false);
        assert.equal(previewTampered.body.blockers?.[0]?.gate, 'candidate');
        assert.equal(previewTampered.body.blockers?.[0]?.code, 'artifact_sha256_mismatch');
        assert.equal(snapshot(root), tamperedPreviewBefore,
          'preview refusal must not write consent/audit or remove anything');

        // Repair and preview successfully.
        writeFileSync(stagedArtifact, CANDIDATE_CONTENT);
        const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
        assert.equal(preview.status, 200, preview.text);
        assert.equal(preview.body.ok, true, preview.text);
        const token = preview.body.consent?.token;
        assert.ok(token, 'valid preview returns a one-time token');
        const consentBaseline = snapshot(root);
        assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

        // Tamper after consent: apply must refuse before the engine consumes
        // the token or writes a backup / swaps the app.
        writeFileSync(stagedArtifact, TAMPERED_CONTENT);
        const tamperedApplyBefore = snapshot(root);
        const applyTampered = await h.ownerApi.post('/api/v1/updates/apply', {
          candidateId, consentToken: token,
        });
        assert.equal(applyTampered.status, 200, applyTampered.text);
        assert.equal(applyTampered.body.ok, false, applyTampered.text);
        assert.equal(applyTampered.body.code, 'candidate_integrity_failed', applyTampered.text);
        assert.equal(applyTampered.body.cause, 'artifact_sha256_mismatch', applyTampered.text);
        assert.equal(applyTampered.body.autoInstall, false);
        assert.equal(applyTampered.body.candidateId, candidateId);
        assert.equal(snapshot(root), tamperedApplyBefore,
          'apply refusal must leave the token and every other update-root file untouched');
        assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true,
          'the gate is read-only and does not consume the pending consent');
        assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0, 'no backup may be written');
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');

        // Restore the exact consented bytes; the same token still applies.
        writeFileSync(stagedArtifact, CANDIDATE_CONTENT);
        assert.equal(snapshot(root), consentBaseline, 'restoring the pristine staged bytes restores the tree');
        const applied = await h.ownerApi.post('/api/v1/updates/apply', {
          candidateId, consentToken: token,
        });
        assert.equal(applied.status, 200, applied.text);
        assert.equal(applied.body.ok, true, applied.text);
        assert.equal(applied.body.toVersion, '1.1.0', applied.text);
        assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
        assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.1.0');
      });
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 6. Staged manifest/envelope tamper matrix at preview and the apply mapping.
// ---------------------------------------------------------------------------

test('SW-495 staged manifest/envelope tamper matrix refuses exact preview codes read-only and apply returns candidate_integrity_failed before consuming the token', async () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-staged-matrix-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const candidate = writeCandidate(sources, 'up');

    await withRuntime({ baseDir: join(base, 'rt'), updateSigningTrust: KEY_A.updateSigningTrust }, async (h) => {
      await withUpdateEnv(root, candidate.dir, async () => {
        const check = await h.ownerApi.post('/api/v1/updates/check', {});
        assert.equal(check.body.ok, true, check.text);
        const candidateId = check.body.candidateId;
        const stagedDir = join(root, 'state', 'candidates', 'stable', candidateId);
        const stagedManifest = join(stagedDir, 'manifest.json');
        const stagedSig = join(stagedDir, SIG_FILE);
        const stagedArtifact = join(stagedDir, 'payload', 'feature.js');
        const save = (path) => ({
          bytes: readFileSync(path), mode: lstatSync(path).mode & 0o777,
        });
        const originals = {
          manifest: save(stagedManifest),
          sig: save(stagedSig),
          artifact: save(stagedArtifact),
        };
        const restore = () => {
          writeFileSync(stagedManifest, originals.manifest.bytes);
          writeFileSync(stagedSig, originals.sig.bytes);
          writeFileSync(stagedArtifact, originals.artifact.bytes);
          chmodSync(stagedManifest, originals.manifest.mode);
          chmodSync(stagedSig, originals.sig.mode);
          chmodSync(stagedArtifact, originals.artifact.mode);
        };
        const stagedBaseline = snapshot(root);

        const previewMutations = [
          ['preview-manifest-notes', 'candidate_id_mismatch', () => {
            mutateManifest(stagedDir, (manifest) => { manifest.notes = 'SW-495 staged manifest changed after signing'; });
          }],
          ['preview-manifest-schema', 'manifest_schema_invalid', () => {
            mutateManifest(stagedDir, (manifest) => { manifest.schema = 'shall-update-manifest-v2'; });
          }],
          ['preview-manifest-version', 'candidate_id_mismatch', () => {
            mutateManifest(stagedDir, (manifest) => { manifest.version = '1.2.0'; });
          }],
          ['preview-envelope-schema', 'update_signature_invalid', () => {
            mutateEnvelope(stagedDir, (envelope) => { envelope.schema = 'shall-update-signature-v2'; });
          }],
          ['preview-envelope-schema-version', 'update_signature_invalid', () => {
            mutateEnvelope(stagedDir, (envelope) => { envelope.schemaVersion = 2; });
          }],
          ['preview-envelope-signature', 'update_signature_invalid', () => flipSignatureByte(stagedDir)],
          ['preview-envelope-channel', 'update_signature_channel_mismatch', () => {
            mutateEnvelope(stagedDir, (envelope) => { envelope.channel = 'development'; });
          }],
          ['preview-envelope-artifacts-digest', 'update_signature_artifact_mismatch', () => {
            mutateEnvelope(stagedDir, (envelope) => { envelope.subject.artifactsDigest = '0'.repeat(64); });
          }],
          ['preview-envelope-version', 'update_signature_manifest_mismatch', () => {
            mutateEnvelope(stagedDir, (envelope) => { envelope.subject.version = '9.9.9'; });
          }],
          ['preview-signature-missing', 'update_signature_missing', () => unlinkSync(stagedSig)],
          ['preview-manifest-missing', 'manifest_missing', () => unlinkSync(stagedManifest)],
          ['preview-artifact-missing', 'artifact_missing', () => unlinkSync(stagedArtifact)],
        ];

        for (const [name, expectedCode, mutate] of previewMutations) {
          mutate();
          const before = snapshot(root);
          const response = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
          assert.equal(response.status, 200, `${name}: ${response.text}`);
          assert.equal(response.body.ok, false, `${name}: ${response.text}`);
          assert.equal(response.body.code, expectedCode, `${name}: ${response.text}`);
          assert.equal(response.body.consent, null, `${name}: no consent may be issued`);
          assert.equal(response.body.autoInstall, false, `${name}: autoInstall must stay false`);
          assert.equal(response.body.blockers?.[0]?.gate, 'candidate', `${name}: candidate blocker shape`);
          assert.equal(response.body.blockers?.[0]?.code, expectedCode, `${name}: blocker code`);
          assert.equal(snapshot(root), before, `${name}: preview refusal must be read-only`);
          assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false,
            `${name}: no consent may be written`);
          restore();
          assert.equal(snapshot(root), stagedBaseline, `${name}: pristine staged bytes restore the tree`);
        }

        const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
        assert.equal(preview.status, 200, preview.text);
        assert.equal(preview.body.ok, true, preview.text);
        const token = preview.body.consent?.token;
        assert.ok(token, 'valid preview returns a one-time token');
        const consentBaseline = snapshot(root);

        const applyMutations = [
          ['apply-manifest-notes', 'candidate_integrity_failed', 'candidate_id_mismatch', () => {
            mutateManifest(stagedDir, (manifest) => { manifest.notes = 'SW-495 staged manifest changed before apply'; });
          }],
          ['apply-manifest-schema', 'candidate_integrity_failed', 'manifest_schema_invalid', () => {
            mutateManifest(stagedDir, (manifest) => { manifest.schema = 'shall-update-manifest-v2'; });
          }],
          ['apply-envelope-schema', 'update_signature_invalid', undefined, () => {
            mutateEnvelope(stagedDir, (envelope) => { envelope.schema = 'shall-update-signature-v2'; });
          }],
          ['apply-envelope-signature', 'update_signature_invalid', undefined, () => flipSignatureByte(stagedDir)],
          ['apply-signature-missing', 'update_signature_missing', undefined, () => unlinkSync(stagedSig)],
          ['apply-artifact-bytes', 'candidate_integrity_failed', 'artifact_sha256_mismatch', () => {
            writeFileSync(stagedArtifact, TAMPERED_CONTENT);
          }],
        ];

        for (const [name, expectedCode, expectedCause, mutate] of applyMutations) {
          mutate();
          const before = snapshot(root);
          const response = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
          assert.equal(response.status, 200, `${name}: ${response.text}`);
          assert.equal(response.body.ok, false, `${name}: ${response.text}`);
          assert.equal(response.body.code, expectedCode, `${name}: ${response.text}`);
          if (expectedCause !== undefined) {
            assert.equal(response.body.cause, expectedCause, `${name}: ${response.text}`);
          } else {
            assert.equal(response.body.cause, undefined, `${name}: no integrity remap for this code`);
          }
          assert.equal(response.body.autoInstall, false, `${name}: autoInstall must stay false`);
          assert.equal(snapshot(root), before, `${name}: apply refusal must leave the tree untouched`);
          assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true,
            `${name}: the pending consent/token must survive the refusal`);
          assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0, `${name}: no backup`);
          restore();
          assert.equal(snapshot(root), consentBaseline, `${name}: pristine staged bytes restore the tree`);
        }

        // The token was never consumed by the refusals; the pristine candidate
        // still applies successfully with that same token.
        const applied = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
        assert.equal(applied.status, 200, applied.text);
        assert.equal(applied.body.ok, true, applied.text);
        assert.equal(applied.body.toVersion, '1.1.0', applied.text);
        assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
        assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.1.0');
      });
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 7. Expiry is re-evaluated at apply against the injected clock.
// ---------------------------------------------------------------------------

test('SW-495 signature expiry at apply is denied through the injected clock before consent consumption; restoring the clock lets the same token apply', async () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-expiry-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const sources = join(base, 'sources');
    mkdirSync(sources);
    const clock = { now: Date.now() };
    const trust = { trustedKeys: KEY_A.trustedKeys, now: () => new Date(clock.now) };
    const candidate = writeCandidate(sources, 'up', {
      sign: {
        now: clock.now,
        issuedAt: iso(clock.now - 60_000),
        expiresAt: iso(clock.now + 10 * 60 * 1000),
      },
    });
    const originalNow = clock.now;

    await withRuntime({ baseDir: join(base, 'rt'), updateSigningTrust: trust }, async (h) => {
      await withUpdateEnv(root, candidate.dir, async () => {
        const check = await h.ownerApi.post('/api/v1/updates/check', {});
        assert.equal(check.body.ok, true, check.text);
        const candidateId = check.body.candidateId;
        const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId });
        assert.equal(preview.body.ok, true, preview.text);
        const token = preview.body.consent?.token;
        assert.ok(token);

        clock.now += 60 * 60 * 1000;
        const before = snapshot(root);
        const expired = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
        assert.equal(expired.status, 200, expired.text);
        assert.equal(expired.body.ok, false, expired.text);
        assert.equal(expired.body.code, 'update_signature_expired', expired.text);
        assert.equal(snapshot(root), before, 'expired apply is read-only');
        assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
        assert.equal(readdirSync(join(root, 'state', 'backups')).length, 0);
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.0.0');

        // Negative control: restoring the injected clock (expiry only) lets the
        // still-pending token apply the same staged candidate.
        clock.now = originalNow;
        const applied = await h.ownerApi.post('/api/v1/updates/apply', { candidateId, consentToken: token });
        assert.equal(applied.status, 200, applied.text);
        assert.equal(applied.body.ok, true, applied.text);
        assert.equal(applied.body.toVersion, '1.1.0', applied.text);
        assert.equal((await h.ownerApi.get('/api/v1/updates/status')).body.version, '1.1.0');
      });
    });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// 8. SW-565 parity: the direct engine path is now signature-gated too.
// ---------------------------------------------------------------------------

test('SW-565 parity: the direct scripts/shall-updates.mjs engine refuses unsigned/no-trust candidates and accepts a signed one', () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w495-g2-residual-'));
  try {
    const root = newUpdateRoot(base, 'root');
    const candidate = writeCandidate(base, 'unsigned', { signing: false });
    assert.equal(existsSync(join(candidate.dir, SIG_FILE)), false);

    const before = snapshot(root);
    const noTrust = checkForUpdate({ root, source: candidate.dir });
    assert.equal(noTrust.ok, false, JSON.stringify(noTrust));
    assert.equal(noTrust.code, 'update_signing_unavailable');
    assert.equal(snapshot(root), before, 'no trust: the direct check must not lock, audit or stage');

    const unsigned = checkForUpdate({ root, source: candidate.dir, updateSigningTrust: KEY_A.updateSigningTrust });
    assert.equal(unsigned.ok, false, JSON.stringify(unsigned));
    assert.equal(unsigned.code, 'update_signature_missing');
    assert.equal(snapshot(root), before, 'unsigned: the direct check must not lock, audit or stage');

    const signed = writeCandidate(base, 'signed');
    const check = checkForUpdate({ root, source: signed.dir, updateSigningTrust: KEY_A.updateSigningTrust });
    assert.equal(check.ok, true, JSON.stringify(check));
    const preview = previewUpdate({ root, candidateId: check.candidateId, activeTasks: 0, updateSigningTrust: KEY_A.updateSigningTrust });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.ok(preview.consent?.token);
    const applied = applyUpdate({
      root, candidateId: check.candidateId, consentToken: preview.consent.token, activeTasks: 0, updateSigningTrust: KEY_A.updateSigningTrust,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.toVersion, '1.1.0');
    assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
    assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
