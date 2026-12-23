// V7.1 P0-12 / SW-571 / W378-G2-R05 — independent validation of the
// CLI/direct update-engine signing-gate parity landed by SW-565.
//
// Scope: validation only, synthetic in-memory Ed25519 keys, temporary roots.
// This file does not import updateSigningTestKit.js: it generates its own
// keys, reconstructs the documented payload bytes independently (asserting
// byte equality with updateSignaturePayload), constructs every tamper itself,
// and drives the real scripts/shall-updates.mjs engine plus a real owner-route
// createApp runtime.
//
// Cases:
//   1. static contract — shared gate import, three pre-workspace gates, final
//      apply re-check, read-only gate surface, no default/env trust/key, and
//      unchanged owner-route wiring (verify before engine, no trust passed);
//   2. absent / empty / malformed / wrong-algorithm / bad-clock trust fails
//      closed on check, preview and apply with the whole update root unchanged
//      and the pending consent still usable afterwards;
//   3. environment variables and anonymous skip options are not a bypass, in
//      process and through a spawned child CLI;
//   4. a synthetic trusted candidate flows check→preview→apply via the direct
//      engine and a spawned CLI trust file (owner data preserved, no network);
//   5. source binding matrix: channel, keyId, signer, team, manifest bytes,
//      version, artifact metadata/digest/size, expiry, signature bytes;
//   6. staged tamper / missing signature / manifest swap refused read-only,
//      token survives and applies after restoring; expiry refused at apply;
//      a consumed consent token cannot be replayed;
//   7. one-shot in-process route receipt: a real createApp owner route works
//      once, the engine re-verifies on disk, an explicit-trust direct call does
//      not leave a receipt, a failed verify does not issue one, a receipt is
//      kind-bound and cannot be reused, and a skipped verifyApply cannot
//      authorize an unsigned apply.
//
// No Keychain/SecureStore/credential tests are involved. No production key,
// real download, network fetch, installer or owner data is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHash, generateKeyPairSync, sign as cryptoSign,
} from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { createUpdateSigningGate } from '../src/updateSigningGate.js';
import { updateSignaturePayload } from '../../../packages/shall-product/src/updateSigning.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import * as engine from '../../../scripts/shall-updates.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('../../../scripts/shall-updates.mjs', import.meta.url));
const SIG_FILE = 'manifest.sig.json';
const PAYLOAD_DOMAIN = 'shall-update-signature/v1';
const T0 = '2026-12-23T12:00:00.000Z';
const T0_MS = Date.parse(T0);
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const CANDIDATE_CONTENT = 'export const w571Marker = "signed-content";\n';
const TAMPERED_CONTENT = 'export const w571Marker = "TAMPER-content";\n';
assert.equal(Buffer.byteLength(CANDIDATE_CONTENT), Buffer.byteLength(TAMPERED_CONTENT),
  'the artifact tamper must preserve byte length so the hash check is what refuses');
const OWNER_DATA = 'SW-571 synthetic owner data — must survive every accepted update\n';

// ---------------------------------------------------------------------------
// Independent synthetic keys + documented payload reconstruction
// ---------------------------------------------------------------------------

function newKey(keyId, signerId, teamId) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const trustedKey = Object.freeze({ keyId, publicKey: publicKeyPem, signerId, teamId });
  return Object.freeze({
    keyId, signerId, teamId, publicKeyPem, privateKey, trustedKey,
    trustedKeys: [trustedKey], trust: { trustedKeys: [trustedKey] },
  });
}

const KEY_A = newKey('w571-independent-primary-key', 'w571-independent-publisher', 'TEAM-W571-INDEPENDENT');
const KEY_B = newKey('w571-independent-other-key', 'w571-independent-other-publisher', 'TEAM-W571-OTHER');
// Trusted key with the same signer/team identity as KEY_A: changing only the
// signed envelope keyId must still invalidate the signature.
const KEY_A_SAME_IDENTITY = newKey('w571-independent-second-key', KEY_A.signerId, KEY_A.teamId);
const TWO_KEYS_TRUST = {
  trustedKeys: [KEY_A.trustedKeys[0], KEY_A_SAME_IDENTITY.trustedKeys[0]],
};

function independentArtifactsDigest(manifest) {
  const projected = manifest.artifacts.map((artifact) => ({
    path: artifact.path, target: artifact.target, sha256: artifact.sha256, bytes: artifact.bytes,
  }));
  return sha256(JSON.stringify(projected));
}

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
    `artifactsDigest:${independentArtifactsDigest(manifest)}`,
    `issuedAt:${envelope.issuedAt}`,
    `expiresAt:${envelope.expiresAt}`,
  ];
  return Buffer.from(`${fields.join('\n')}\n`, 'utf8');
}

function signCandidate(dir, key = KEY_A, options = {}) {
  const manifestBytes = readFileSync(join(dir, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const manifestDigest = sha256(manifestBytes);
  const now = options.now ?? T0_MS;
  const envelope = {
    schema: options.schema ?? 'shall-update-signature',
    schemaVersion: options.schemaVersion ?? 1,
    algorithm: options.algorithm ?? 'ed25519',
    keyId: options.keyId ?? key.keyId,
    signer: {
      id: options.signerId ?? key.signerId,
      teamId: options.teamId ?? key.teamId,
    },
    channel: options.channel ?? manifest.channel,
    subject: {
      manifestSha256: options.manifestSha256 ?? manifestDigest,
      version: options.version ?? manifest.version,
      artifactsDigest: options.artifactsDigest ?? independentArtifactsDigest(manifest),
    },
    issuedAt: options.issuedAt ?? iso(now - 60_000),
    expiresAt: options.expiresAt ?? iso(now + 10 * 60 * 1000),
  };
  const payload = independentPayload(manifest, manifestDigest, envelope);
  assert.deepEqual(payload, updateSignaturePayload({ manifest, manifestDigest, envelope }),
    'independent payload bytes must equal the product updateSignaturePayload contract');
  envelope.signature = options.signature
    ?? cryptoSign(null, payload, key.privateKey).toString('base64');
  writeFileSync(join(dir, SIG_FILE), JSON.stringify(envelope, null, 2));
  return envelope;
}

function writeCandidate(base, name, options = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, 'payload'), { recursive: true });
  const bytes = Buffer.from(options.content ?? CANDIDATE_CONTENT, 'utf8');
  writeFileSync(join(dir, 'payload', 'feature.js'), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1,
    channel: options.channel ?? 'stable', version: options.version ?? '1.1.0',
    releasedAt: '2026-12-23T00:00:00.000Z',
    notes: 'SW-571 independent synthetic signed content candidate; no network/install',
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
  if (options.signing !== false) signCandidate(dir, options.key ?? KEY_A, options.sign ?? {});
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
// Temp update root / candidate / whole-tree snapshot helpers
// ---------------------------------------------------------------------------

function tempBox(t, prefix = 'shall-w571-parity-validation-') {
  const box = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  return box;
}

function newRoot(base, name = 'root', opts = {}) {
  const root = join(base, name);
  const init = engine.initializeInstall({
    root, version: opts.version ?? '1.0.0', channel: opts.channel ?? 'stable', dataSchemaVersion: 1,
    files: { 'main.js': `export const version = ${JSON.stringify(opts.version ?? '1.0.0')};\n` },
    now: T0,
  });
  assert.equal(init.ok, true, `initializeInstall failed: ${JSON.stringify(init)}`);
  const note = join(root, 'data', 'owner', 'note.txt');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, OWNER_DATA);
  return root;
}

function treeState(root) {
  const rows = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(child);
      if (stat.isSymbolicLink()) rows.push([key, 'symlink']);
      else if (stat.isDirectory()) { rows.push([key, 'dir', stat.mode & 0o777]); walk(child, key); }
      else rows.push([key, 'file', stat.mode & 0o777, stat.size, sha256(readFileSync(child))]);
    }
  };
  walk(root, '');
  return JSON.stringify(rows);
}

function stagedCounts(root) {
  const out = { stable: [], beta: [], development: [] };
  for (const channel of Object.keys(out)) {
    const dir = join(root, 'state', 'candidates', channel);
    if (existsSync(dir)) out[channel] = readdirSync(dir).filter((name) => !name.startsWith('.')).sort();
  }
  return out;
}

const EMPTY_STAGED = { stable: [], beta: [], development: [] };

function listVisible(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => !name.startsWith('.')).sort();
}

function runCliJson(args, options = {}) {
  const lines = [];
  const code = engine.runCli(
    args,
    { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) },
    options,
  );
  const text = lines.join('\n');
  let json = null;
  try { json = JSON.parse(text); } catch { /* --help is text */ }
  return { code, json, text };
}

function spawnCli(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: 'utf8', env: { ...process.env, ...extraEnv },
  });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* --help / stderr only */ }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

// ---------------------------------------------------------------------------
// 1. Static contract — shared gate, pre-workspace placement, no default trust
// ---------------------------------------------------------------------------

test('SW-571 static: all three engine entry points share the read-only owner-route gate before workspace, no env/default key, route wiring unchanged', () => {
  const script = readFileSync(SCRIPT_PATH, 'utf8');
  const gate = readFileSync(new URL('../src/updateSigningGate.js', import.meta.url), 'utf8');
  const pure = readFileSync(new URL('../../../packages/shall-product/src/updateSigning.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

  assert.match(script, /from\s+['"]\.\.\/apps\/local-runtime\/src\/updateSigningGate\.js['"]/,
    'the direct engine imports the same gate module as the owner routes');
  assert.ok(script.includes('createUpdateSigningGate') && script.includes('takeUpdateEngineSigningGate'));
  assert.equal(script.includes('process.env'), false, 'the engine must not read any environment value');
  assert.equal(/SHALL_UPDATE_SIGNING|SHALL_UPDATE_TRUSTED|SHALL_UPDATE_UNSIGNED|ALLOW_UNSIGNED|allowUnsigned|skipSignatureVerification/.test(script),
    false, 'the engine has no signing env variable or unsigned/skip bypass name');
  assert.equal(/SHALL_UPDATE_SIGNING|SHALL_UPDATE_TRUSTED|SHALL_UPDATE_UNSIGNED|allowUnsigned|skipSignatureVerification/.test(gate),
    false, 'the gate has no env/skip bypass name');

  for (const name of ['checkForUpdate', 'previewUpdate', 'applyUpdate']) {
    const start = script.indexOf(`export function ${name}(`);
    assert.ok(start > 0, `missing export ${name}`);
    const next = script.indexOf('\nexport ', start + 10);
    const body = script.slice(start, next === -1 ? undefined : next);
    const gateAt = body.indexOf('beginSigningGate(');
    const workspaceAt = body.indexOf('return workspace(');
    assert.ok(gateAt >= 0, `${name}: must call beginSigningGate`);
    assert.ok(workspaceAt > gateAt, `${name}: signing gate must run before workspace()`);
    assert.ok(body.includes('updateSigningTrust'), `${name}: trust is an explicit caller option`);
  }
  assert.equal((script.match(/const signing = beginSigningGate\(/g) ?? []).length, 3,
    'exactly the three candidate entry points are gated');
  assert.ok(script.includes('finalCheck'), 'apply re-checks the gate at the consent boundary');
  assert.ok(script.includes('gateCheck.manifestDigest !== manifestDigest')
    && script.includes('gateCheck.manifestDigest !== staged.manifestDigest'),
    'locked re-check binds the observed manifest digest to the verified subject');

  // The shared gate stays read-only: only the four read fs helpers, no write,
  // process, network or key generation surface.
  const gateImports = [...gate.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]).sort();
  assert.deepEqual(gateImports, [
    '../../../packages/shall-product/src/updatePolicy.js',
    '../../../packages/shall-product/src/updateSigning.js',
    'node:crypto', 'node:fs', 'node:path',
  ].sort(), 'gate import allowlist');
  const fsImport = /import\s*{([^}]+)}\s*from\s*['"]node:fs['"]/.exec(gate);
  assert.ok(fsImport, 'gate imports node:fs helpers');
  assert.deepEqual(fsImport[1].split(',').map((s) => s.trim()).filter(Boolean).sort(),
    ['lstatSync', 'readFileSync', 'readdirSync', 'realpathSync'],
    'the gate imports only read-only node:fs helpers');
  assert.equal(/\b(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rmSync|rmdirSync|renameSync|rename|copyFile|copyFileSync|unlinkSync|chmodSync|chownSync|createWriteStream|execFile|execFileSync|spawn|spawnSync|execSync|fetch|generateKeyPair|generateKeyPairSync)\b/.test(gate),
    false, 'the gate has no write/network/process/key-generation helper');
  assert.equal(/node:(?:http|https|net|tls|dgram|child_process|worker_threads)/.test(gate), false);
  assert.deepEqual([...pure.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]), ['node:crypto'],
    'the pure verifier imports only node:crypto');

  // Owner route order is unchanged and still passes no trust to the engine:
  // the route relies on the one-shot receipt the gate leaves behind.
  const idx = (text) => { const at = app.indexOf(text); assert.ok(at >= 0, `missing ${text}`); return at; };
  const statusAt = idx("app.get('/api/v1/updates/status'");
  const checkAt = idx("app.post('/api/v1/updates/check'");
  const previewAt = idx("app.post('/api/v1/updates/preview'");
  const applyAt = idx("app.post('/api/v1/updates/apply'");
  const rollbackAt = idx("app.post('/api/v1/updates/rollback'");
  const channelAt = idx("app.post('/api/v1/updates/channel'");
  assert.ok(statusAt < checkAt && checkAt < previewAt && previewAt < applyAt
    && applyAt < rollbackAt && rollbackAt < channelAt, 'update route registration order stable');
  const afterChannel = app.indexOf('\n  app.', channelAt + 10);
  const blocks = {
    status: app.slice(statusAt, checkAt), check: app.slice(checkAt, previewAt),
    preview: app.slice(previewAt, applyAt), apply: app.slice(applyAt, rollbackAt),
    rollback: app.slice(rollbackAt, channelAt), channel: app.slice(channelAt, afterChannel),
  };
  const before = (block, a, b, label) => {
    const at = block.indexOf(a); const bt = block.indexOf(b);
    assert.ok(at >= 0 && bt >= 0 && at < bt, `${label}: ${a} must run before ${b}`);
  };
  before(blocks.check, 'updateSigning.verifySource(', 'checkUpdatesNow(', 'check');
  before(blocks.preview, 'updateSigning.verifyPreview(', 'previewUpdates(', 'preview');
  before(blocks.apply, 'updateSigning.verifyApply(', 'applyUpdates(', 'apply');
  for (const [name, block] of Object.entries(blocks)) {
    if (['status', 'rollback', 'channel'].includes(name)) {
      assert.equal(block.includes('updateSigning.'), false, `${name} must not consult the candidate signing gate`);
    } else {
      assert.equal(block.includes('updateSigningTrust'), false,
        `${name}: route passes no trust to the engine; it must rely on the one-shot receipt`);
    }
  }
  assert.equal((app.match(/updateSigning\.verify(?:Source|Preview|Apply)\(/g) ?? []).length, 3,
    'exactly three route gate calls');
  assert.ok(app.includes('updateSigningTrust = null'),
    'createApp default for update signing trust stays null (default deny)');
  assert.equal(script.includes('process.env'), false);

  // No production/default key material is bundled in the reviewed sources.
  // Build PEM headers at runtime so this test does not embed a scanner token.
  const pemBegin = (...label) => ['-----BEGIN', ...label].join(' ');
  for (const [label, source] of [['engine', script], ['gate', gate], ['pure verifier', pure], ['app.js', app]]) {
    assert.equal(source.includes(pemBegin('PRIVATE', 'KEY-----')), false, `${label}: no private key`);
    assert.equal(source.includes(pemBegin('PUBLIC', 'KEY-----')), false, `${label}: no bundled public key`);
    assert.equal(source.includes(pemBegin('CERTIFICATE-----')), false, `${label}: no certificate`);
    assert.equal(source.includes(KEY_A.keyId), false, `${label}: no generated test key id`);
    assert.equal(source.includes(KEY_A.publicKeyPem.trim().split('\n')[1]), false,
      `${label}: no generated test key bytes`);
  }
  assert.equal(createUpdateSigningGate(null).available, false, 'no default trust');
  assert.equal(createUpdateSigningGate({}).available, false, 'empty config is not trust');
  assert.equal(createUpdateSigningGate({ trustedKeys: [] }).available, false, 'empty registry is not trust');
});

// ---------------------------------------------------------------------------
// 2. No / bad trust fails closed, read-only, consent survives, status works
// ---------------------------------------------------------------------------

test('SW-571 no/bad trust fails closed on check/preview/apply with the whole root unchanged and the pending token still usable', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = writeCandidate(base, 'candidate', { key: KEY_A });

  const checked = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: KEY_A.trust });
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const preview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const token = preview.consent.token;
  const seeded = treeState(root);
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

  // Status remains read-only without trust.
  const status = engine.getStatus({ root, now: T0 });
  assert.equal(status.ok, true);
  assert.equal(status.version, '1.0.0');
  assert.equal(treeState(root), seeded, 'status is read-only');

  // No trust: all three candidate entry points refuse before any workspace
  // lock, audit, consent, stage, backup or app write.
  const noTrustCheck = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(noTrustCheck.ok, false);
  assert.equal(noTrustCheck.code, 'update_signing_unavailable');
  assert.equal(noTrustCheck.available, false);
  assert.equal(treeState(root), seeded, 'no-trust check is read-only');

  const noTrustPreview = engine.previewUpdate({ root, candidateId: checked.candidateId, activeTasks: 0, now: T0 });
  assert.equal(noTrustPreview.ok, false);
  assert.equal(noTrustPreview.code, 'update_signing_unavailable');
  assert.equal(noTrustPreview.consent, null);
  assert.deepEqual(noTrustPreview.blockers,
    [{ gate: 'candidate', code: 'update_signing_unavailable', message: noTrustPreview.message }]);
  assert.equal(treeState(root), seeded, 'no-trust preview is read-only and keeps the consent');

  const noTrustApply = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0,
  });
  assert.equal(noTrustApply.ok, false);
  assert.equal(noTrustApply.code, 'update_signing_unavailable');
  assert.equal(noTrustApply.autoInstall, false);
  assert.equal(treeState(root), seeded, 'no-trust apply is read-only and does not consume the token');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
  assert.deepEqual(listVisible(join(root, 'state', 'backups')), []);
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.0.0');
  assert.equal(readFileSync(join(root, 'app', 'main.js'), 'utf8'), 'export const version = "1.0.0";\n');
  assert.deepEqual(stagedCounts(root).stable, [checked.candidateId]);

  // Invalid registries and a bad clock are never silent trust defaults.
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ecPublicPem = ec.publicKey.export({ type: 'spki', format: 'pem' });
  const invalidTrusts = [
    null,
    {},
    { trustedKeys: [] },
    { trustedKeys: [{ keyId: 'only-an-id' }] },
    { trustedKeys: [KEY_A.trustedKeys[0], KEY_A.trustedKeys[0]] },
    { trustedKeys: [{ ...KEY_A.trustedKeys[0], algorithm: 'rsa-sha256' }] },
    { trustedKeys: [{ ...KEY_A.trustedKeys[0], publicKey: 'not-a-public-key' }] },
    { trustedKeys: [{ ...KEY_A.trustedKeys[0], publicKey: ecPublicPem }] },
    { trustedKeys: KEY_A.trustedKeys, now: () => new Date('not-a-valid-clock') },
  ];
  for (const trust of invalidTrusts) {
    const refused = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: trust });
    assert.equal(refused.ok, false, `invalid trust must fail closed: ${JSON.stringify(trust)}`);
    assert.equal(refused.code, 'update_signing_unavailable');
    assert.equal(treeState(root), seeded, 'invalid-trust check is read-only');
  }
  // Bad trust also refuses preview/apply read-only (not only check).
  for (const call of [
    () => engine.previewUpdate({ root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: { trustedKeys: [] } }),
    () => engine.applyUpdate({ root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: {} }),
  ]) {
    const refused = call();
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'update_signing_unavailable');
    assert.equal(treeState(root), seeded, 'invalid-trust preview/apply is read-only');
  }

  // The untouched token still applies once valid injected trust is supplied.
  const applied = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
});

// ---------------------------------------------------------------------------
// 3. Environment variables and anonymous skip options are ignored
// ---------------------------------------------------------------------------

test('SW-571 no bypass: signing env vars and skip options ignored in process and in child CLI; CLI rejects unknown skip flags', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const signed = writeCandidate(base, 'signed', { key: KEY_A });
  const unsigned = writeCandidate(base, 'unsigned', { signing: false });
  const before = treeState(root);
  const envNames = [
    'SHALL_UPDATE_SIGNING_TRUST', 'SHALL_UPDATE_SIGNING_TRUSTED_KEYS', 'SHALL_UPDATE_SIGNING_DISABLED',
    'SHALL_UPDATE_SIGNING_SKIP', 'SHALL_UPDATE_ALLOW_UNSIGNED', 'SHALL_UPDATE_TRUSTED_KEYS',
    'SHALL_UPDATE_TRUST', 'SHALL_UPDATE_SIGNATURE_REQUIRED',
  ];
  const saved = new Map(envNames.map((name) => [name, process.env[name]]));
  try {
    for (const name of envNames) process.env[name] = JSON.stringify({ trustedKeys: KEY_A.trustedKeys });
    process.env.SHALL_UPDATE_SIGNING_DISABLED = '1';
    process.env.SHALL_UPDATE_SIGNING_SKIP = '1';
    process.env.SHALL_UPDATE_ALLOW_UNSIGNED = '1';
    process.env.SHALL_UPDATE_SIGNATURE_REQUIRED = '0';

    const noTrust = engine.checkForUpdate({ root, source: signed.dir, now: T0 });
    assert.equal(noTrust.ok, false, 'env trust must not become engine trust');
    assert.equal(noTrust.code, 'update_signing_unavailable');
    assert.equal(treeState(root), before, 'env-spoofed no-trust refusal is read-only');

    const extra = engine.checkForUpdate({
      root, source: signed.dir, now: T0,
      allowUnsigned: true, skipSignatureVerification: true, skipSigning: true, unsigned: true,
      skipVerify: true, requireSignature: false,
    });
    assert.equal(extra.ok, false, 'anonymous skip options must not supply trust');
    assert.equal(extra.code, 'update_signing_unavailable');

    const unsignedWithTrust = engine.checkForUpdate({
      root, source: unsigned.dir, now: T0, updateSigningTrust: KEY_A.trust,
      allowUnsigned: true, skipSignatureVerification: true, skipSigning: true, unsigned: true,
    });
    assert.equal(unsignedWithTrust.ok, false, 'extra options must not skip signature verification');
    assert.equal(unsignedWithTrust.code, 'update_signature_missing');
    assert.equal(treeState(root), before, 'skip-option refusals are read-only');
    assert.deepEqual(stagedCounts(root), EMPTY_STAGED);

    // Real child processes with signing env spoof still fail closed for all
    // three candidate commands (check now, then preview/apply after seeding).
    const childCheck = spawnCli(['check', '--root', root, '--source', signed.dir, '--now', T0]);
    assert.equal(childCheck.status, 1, childCheck.stdout + childCheck.stderr);
    assert.equal(childCheck.json?.code, 'update_signing_unavailable');
    assert.equal(treeState(root), before, 'spawned env-spoof check is read-only');

    const childSkipFlag = spawnCli(['check', '--root', root, '--source', signed.dir, '--now', T0, '--allow-unsigned']);
    assert.equal(childSkipFlag.status, 2, childSkipFlag.stdout + childSkipFlag.stderr);
    assert.equal(childSkipFlag.json?.code, 'invalid_arguments');
    assert.equal(treeState(root), before, 'unknown child skip flag is rejected before any engine work');

    // Seed a genuine staged candidate + consent using valid trust.
    const seededCheck = engine.checkForUpdate({ root, source: signed.dir, now: T0, updateSigningTrust: KEY_A.trust });
    assert.equal(seededCheck.ok, true, JSON.stringify(seededCheck));
    const seededPreview = engine.previewUpdate({
      root, candidateId: seededCheck.candidateId, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
    });
    assert.equal(seededPreview.ok, true, JSON.stringify(seededPreview));
    const seeded = treeState(root);
    const childPreview = spawnCli(['preview', '--root', root, '--candidate', seededCheck.candidateId,
      '--active-tasks', '0', '--now', T0]);
    assert.equal(childPreview.status, 1, childPreview.stdout + childPreview.stderr);
    assert.equal(childPreview.json?.code, 'update_signing_unavailable');
    assert.equal(treeState(root), seeded, 'spawned env-spoof preview is read-only');
    const childApply = spawnCli(['apply', '--root', root, '--candidate', seededCheck.candidateId,
      '--consent', seededPreview.consent.token, '--active-tasks', '0', '--now', T0]);
    assert.equal(childApply.status, 1, childApply.stdout + childApply.stderr);
    assert.equal(childApply.json?.code, 'update_signing_unavailable');
    assert.equal(treeState(root), seeded, 'spawned env-spoof apply is read-only, consent untouched');

    // Even with a valid --trusted-keys file, an env "skip" cannot make an
    // unsigned candidate acceptable.
    const trustFile = join(base, 'trust.json');
    writeFileSync(trustFile, JSON.stringify({ trustedKeys: KEY_A.trustedKeys }));
    const unsignedChild = spawnCli(['check', '--root', root, '--source', unsigned.dir, '--now', T0,
      '--trusted-keys', trustFile], { SHALL_UPDATE_SIGNING_SKIP: '1', SHALL_UPDATE_ALLOW_UNSIGNED: '1' });
    assert.equal(unsignedChild.status, 1, unsignedChild.stdout + unsignedChild.stderr);
    assert.equal(unsignedChild.json?.code, 'update_signature_missing');
    assert.equal(treeState(root), seeded, 'env skip with valid trust cannot accept unsigned');
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Synthetic valid trust positive: direct engine and spawned CLI
// ---------------------------------------------------------------------------

test('SW-571 positive: independently signed candidate passes direct check→preview→apply and spawned CLI --trusted-keys without network', (t) => {
  const base = tempBox(t);
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('SW-571: update engine must not fetch'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  try {
    const root = newRoot(base, 'root-direct');
    const candidate = writeCandidate(base, 'candidate-direct', { key: KEY_A });

    const checked = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: KEY_A.trust });
    assert.equal(checked.ok, true, JSON.stringify(checked));
    assert.equal(checked.available, true);
    assert.equal(checked.channel, 'stable');
    assert.equal(checked.version, '1.1.0');
    assert.equal(checked.manifestDigest, sha256(readFileSync(join(candidate.dir, 'manifest.json'))));
    const id = checked.candidateId;
    assert.deepEqual(stagedCounts(root), { stable: [id], beta: [], development: [] });
    const stagedDir = join(root, 'state', 'candidates', 'stable', id);
    assert.deepEqual(readFileSync(join(stagedDir, SIG_FILE)), readFileSync(join(candidate.dir, SIG_FILE)),
      'the detached signed envelope is copied to the staged candidate byte-for-byte');
    assert.deepEqual(readFileSync(join(stagedDir, 'manifest.json')), readFileSync(join(candidate.dir, 'manifest.json')));

    const preview = engine.previewUpdate({
      root, candidateId: id, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
    });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.match(preview.consent?.token ?? '', /^[0-9a-f]{64}$/);
    assert.equal(preview.candidateId, id);

    const applied = engine.applyUpdate({
      root, candidateId: id, consentToken: preview.consent.token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
    });
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.toVersion, '1.1.0');
    assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
    assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
    assert.equal(engine.getStatus({ root, now: T0 }).version, '1.1.0');
    assert.equal(fetchCalls, 0, 'the signed direct flow performs no network fetch');

    // A fully spawned child process using an explicit trust JSON file.
    const root2 = newRoot(base, 'root-cli');
    const candidate2 = writeCandidate(base, 'candidate-cli', { key: KEY_A });
    const trustFile = join(base, 'trusted-keys.json');
    writeFileSync(trustFile, JSON.stringify({ trustedKeys: KEY_A.trustedKeys }, null, 2));
    const childCheck = spawnCli(['check', '--root', root2, '--source', candidate2.dir, '--now', T0, '--trusted-keys', trustFile]);
    assert.equal(childCheck.status, 0, childCheck.stdout + childCheck.stderr);
    assert.equal(childCheck.json?.ok, true);
    const id2 = childCheck.json.candidateId;
    const childPreview = spawnCli(['preview', '--root', root2, '--candidate', id2, '--active-tasks', '0',
      '--now', T0, '--trusted-keys', trustFile]);
    assert.equal(childPreview.status, 0, childPreview.stdout + childPreview.stderr);
    assert.equal(childPreview.json?.ok, true);
    const childApply = spawnCli(['apply', '--root', root2, '--candidate', id2, '--consent', childPreview.json.consent.token,
      '--active-tasks', '0', '--now', T0, '--trusted-keys', trustFile]);
    assert.equal(childApply.status, 0, childApply.stdout + childApply.stderr);
    assert.equal(childApply.json?.ok, true);
    assert.equal(childApply.json.toVersion, '1.1.0');
    assert.equal(readFileSync(join(root2, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
    assert.equal(readFileSync(join(root2, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
    assert.equal(fetchCalls, 0, 'the signed spawned CLI flow performs no network fetch');

    // Bad trust files fail closed read-only before the engine runs.
    const root3 = newRoot(base, 'root-badfile');
    const candidate3 = writeCandidate(base, 'candidate-badfile', { key: KEY_A });
    const before3 = treeState(root3);
    const badJson = join(base, 'bad-trust.json');
    writeFileSync(badJson, '{ not json');
    for (const [label, file] of [['bad JSON', badJson], ['missing file', join(base, 'absent.json')]]) {
      const refused = runCliJson(['check', '--root', root3, '--source', candidate3.dir, '--now', T0, '--trusted-keys', file]);
      assert.equal(refused.code, 1, `${label}: ${refused.text}`);
      assert.equal(refused.json?.code, 'update_signing_unavailable', label);
      assert.equal(treeState(root3), before3, `${label}: trust-file refusal is read-only`);
    }
    const emptyJson = join(base, 'empty-trust.json');
    writeFileSync(emptyJson, JSON.stringify({ trustedKeys: [] }));
    const emptyTrust = runCliJson(['check', '--root', root3, '--source', candidate3.dir, '--now', T0, '--trusted-keys', emptyJson]);
    assert.equal(emptyTrust.code, 1);
    assert.equal(emptyTrust.json?.code, 'update_signing_unavailable');
    assert.equal(treeState(root3), before3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// 5. Source binding matrix (independent tamper construction)
// ---------------------------------------------------------------------------

test('SW-571 binding: channel/keyId/signer/team/manifest/version/artifact-digest/bytes/size/expiry/signature are all refused read-only', (t) => {
  const cases = [
    { name: 'unsigned (missing envelope)', code: 'update_signature_missing',
      prepare: (dir) => rmSync(join(dir, SIG_FILE), { force: true }) },
    { name: 'malformed envelope JSON', code: 'update_signature_invalid',
      prepare: (dir) => writeFileSync(join(dir, SIG_FILE), '{ not json') },
    { name: 'wrong envelope schema', code: 'update_signature_invalid',
      prepare: (dir) => signCandidate(dir, KEY_A, { schema: 'shall-update-signature-v2' }) },
    { name: 'wrong envelope algorithm', code: 'update_signature_invalid',
      prepare: (dir) => signCandidate(dir, KEY_A, { algorithm: 'rsa-sha256' }) },
    { name: 'unknown keyId', code: 'update_signature_unknown_signer',
      prepare: (dir) => signCandidate(dir, KEY_A, { keyId: 'w571-not-trusted-key' }) },
    { name: 'changed keyId to another trusted key with same identity', code: 'update_signature_invalid',
      trust: TWO_KEYS_TRUST,
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.keyId = KEY_A_SAME_IDENTITY.keyId; }) },
    { name: 'envelope signer id mismatch', code: 'update_signature_unknown_signer',
      prepare: (dir) => signCandidate(dir, KEY_A, { signerId: 'w571-impostor-signer' }) },
    { name: 'envelope team id mismatch', code: 'update_signature_unknown_signer',
      prepare: (dir) => signCandidate(dir, KEY_A, { teamId: 'TEAM-W571-IMPOSTOR' }) },
    { name: 'envelope channel differs from manifest channel', code: 'update_signature_channel_mismatch',
      prepare: (dir) => signCandidate(dir, KEY_A, { channel: 'beta' }) },
    { name: 'validly signed beta candidate against stable install', code: 'channel_mismatch',
      build: (base) => writeCandidate(base, 'candidate', { key: KEY_A, channel: 'beta' }),
      trust: KEY_A.trust },
    { name: 'manifest notes changed after signing', code: 'update_signature_manifest_mismatch',
      prepare: (dir) => mutateManifest(dir, (manifest) => { manifest.notes = 'SW-571 notes changed after signing'; }) },
    { name: 'envelope subject version changed', code: 'update_signature_manifest_mismatch',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.subject.version = '9.9.9'; }) },
    { name: 'manifest version changed after signing', code: 'update_signature_manifest_mismatch',
      prepare: (dir) => mutateManifest(dir, (manifest) => { manifest.version = '1.2.0'; }) },
    { name: 'envelope subject artifactsDigest changed', code: 'update_signature_artifact_mismatch',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.subject.artifactsDigest = '0'.repeat(64); }) },
    { name: 'artifact metadata target changed and re-signed with stale artifactsDigest', code: 'update_signature_artifact_mismatch',
      prepare: (dir) => {
        const oldDigest = independentArtifactsDigest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));
        mutateManifest(dir, (manifest) => { manifest.artifacts[0].target = 'lib/other-feature.js'; });
        signCandidate(dir, KEY_A, { artifactsDigest: oldDigest });
      } },
    { name: 'artifact bytes tampered same length', code: 'artifact_sha256_mismatch',
      prepare: (dir) => writeFileSync(join(dir, 'payload', 'feature.js'), TAMPERED_CONTENT) },
    { name: 'artifact size changed', code: 'artifact_size_mismatch',
      prepare: (dir) => writeFileSync(join(dir, 'payload', 'feature.js'), 'x'.repeat(Buffer.byteLength(CANDIDATE_CONTENT) + 1)) },
    { name: 'expired envelope', code: 'update_signature_expired',
      build: (base) => writeCandidate(base, 'candidate', { key: KEY_A,
        sign: { issuedAt: iso(T0_MS - 120_000), expiresAt: iso(T0_MS - 1000) } }) },
    { name: 'future issuedAt', code: 'update_signature_not_yet_valid',
      build: (base) => writeCandidate(base, 'candidate', { key: KEY_A,
        sign: { issuedAt: iso(T0_MS + 30 * 60 * 1000), expiresAt: iso(T0_MS + 60 * 60 * 1000) } }) },
    { name: 'expiresAt not after issuedAt', code: 'update_signature_invalid',
      build: (base) => writeCandidate(base, 'candidate', { key: KEY_A,
        sign: { issuedAt: iso(T0_MS - 1000), expiresAt: iso(T0_MS - 1000) } }) },
    { name: 'forged signature byte', code: 'update_signature_invalid', prepare: flipSignatureByte },
    { name: 'short signature', code: 'update_signature_invalid',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => {
        envelope.signature = Buffer.alloc(32).toString('base64');
      }) },
  ];

  for (const entry of cases) {
    const base = mkdtempSync(join(tmpdir(), 'shall-w571-binding-'));
    try {
      const root = newRoot(base);
      const candidate = entry.build ? entry.build(base) : writeCandidate(base, 'candidate', { key: KEY_A });
      if (entry.prepare) entry.prepare(candidate.dir);
      const before = treeState(root);
      const result = engine.checkForUpdate({
        root, source: candidate.dir, now: T0, updateSigningTrust: entry.trust ?? KEY_A.trust,
      });
      assert.equal(result.ok, false, `${entry.name}: refusal expected: ${JSON.stringify(result)}`);
      assert.equal(result.code, entry.code, `${entry.name}: ${JSON.stringify(result)}`);
      assert.equal(result.available, false, `${entry.name}: must not claim an available candidate`);
      assert.equal(treeState(root), before, `${entry.name}: refusal must be read-only (no lock/audit/stage)`);
      assert.deepEqual(stagedCounts(root), EMPTY_STAGED, `${entry.name}: nothing staged`);
      assert.equal(existsSync(join(root, 'state', 'update.lock')), false, `${entry.name}: no lock left`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Staged tamper / missing signature / consent replay / expiry at apply
// ---------------------------------------------------------------------------

test('SW-571 staged tamper and missing signature refused read-only, same token applies after restore, expiry at apply keeps token, consumed token cannot replay', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = writeCandidate(base, 'candidate', { key: KEY_A });

  const checked = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: KEY_A.trust });
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const preview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const token = preview.consent.token;
  const stagedDir = join(root, 'state', 'candidates', 'stable', checked.candidateId);

  // (a) Tamper the staged artifact bytes after preview.
  const stagedArtifact = join(stagedDir, 'payload', 'feature.js');
  const originalArtifact = readFileSync(stagedArtifact);
  writeFileSync(stagedArtifact, Buffer.from(TAMPERED_CONTENT));
  const tampered = treeState(root);
  const blockedPreview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(blockedPreview.ok, false, JSON.stringify(blockedPreview));
  assert.equal(blockedPreview.code, 'artifact_sha256_mismatch');
  assert.equal(blockedPreview.consent, null);
  assert.equal(blockedPreview.blockers[0].gate, 'candidate');
  assert.equal(treeState(root), tampered, 'tampered preview refusal is read-only and keeps the consent');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

  const blockedApply = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(blockedApply.ok, false, JSON.stringify(blockedApply));
  assert.equal(blockedApply.code, 'candidate_integrity_failed');
  assert.equal(blockedApply.cause, 'artifact_sha256_mismatch');
  assert.equal(treeState(root), tampered, 'tampered apply refusal is read-only and keeps the consent');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
  writeFileSync(stagedArtifact, originalArtifact);

  // (b) Remove the staged signature: preview/apply refuse, consent survives.
  const stagedSig = join(stagedDir, SIG_FILE);
  const originalSig = readFileSync(stagedSig);
  rmSync(stagedSig);
  const noSigState = treeState(root);
  const noSigPreview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(noSigPreview.ok, false, JSON.stringify(noSigPreview));
  assert.equal(noSigPreview.code, 'update_signature_missing');
  assert.equal(treeState(root), noSigState, 'missing-signature preview refusal is read-only');
  const noSigApply = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(noSigApply.ok, false, JSON.stringify(noSigApply));
  assert.equal(noSigApply.code, 'update_signature_missing',
    'signature-code apply refusals keep the raw signature code (no integrity remap)');
  assert.equal(treeState(root), noSigState, 'missing-signature apply refusal is read-only');
  writeFileSync(stagedSig, originalSig);

  // (c) Manifest swap: alter the staged manifest and check both entry points.
  const stagedManifest = join(stagedDir, 'manifest.json');
  const originalManifest = readFileSync(stagedManifest);
  mutateManifest(stagedDir, (manifest) => { manifest.notes = 'SW-571 staged manifest swap after preview'; });
  const swappedState = treeState(root);
  const swapPreview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(swapPreview.ok, false, JSON.stringify(swapPreview));
  assert.equal(swapPreview.code, 'candidate_id_mismatch');
  assert.equal(treeState(root), swappedState, 'staged manifest swap preview is read-only');
  const swapApply = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(swapApply.ok, false, JSON.stringify(swapApply));
  assert.equal(swapApply.code, 'candidate_integrity_failed');
  assert.equal(swapApply.cause, 'candidate_id_mismatch');
  assert.equal(treeState(root), swappedState, 'staged manifest swap apply is read-only');
  writeFileSync(stagedManifest, originalManifest);

  // (d) Expiry is re-evaluated at apply before the token is consumed.
  const beforeExpiry = treeState(root);
  const expiredNow = iso(T0_MS + 2 * 60 * 60 * 1000);
  const expired = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: expiredNow, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(expired.ok, false, JSON.stringify(expired));
  assert.equal(expired.code, 'update_signature_expired');
  assert.equal(treeState(root), beforeExpiry, 'expired apply is read-only: consent untouched, no audit/backup write');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
  assert.deepEqual(listVisible(join(root, 'state', 'backups')), []);
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.0.0');

  // Restoring the clock lets the same untouched token apply exactly once.
  const applied = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
  assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
  const backupsAfterApply = listVisible(join(root, 'state', 'backups'));
  assert.equal(backupsAfterApply.length, 1);

  // (e) Replay the consumed consent token: refused, no second apply/backup.
  const replay = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: KEY_A.trust,
  });
  assert.equal(replay.ok, false, JSON.stringify(replay));
  assert.equal(replay.code, 'consent_required', 'a consumed token cannot be replayed');
  assert.deepEqual(listVisible(join(root, 'state', 'backups')), backupsAfterApply, 'no second backup');
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.1.0');
  assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
});

// ---------------------------------------------------------------------------
// 7. One-shot route-shaped receipt: works once, kind-bound, not fail-issued
// ---------------------------------------------------------------------------

test('SW-571 receipt: route-shaped verify then engine works once; explicit trust and failed verify leave no receipt; wrong kind cannot reuse; skipped verifyApply cannot authorize unsigned apply', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = writeCandidate(base, 'candidate', { key: KEY_A });
  const before = treeState(root);

  // A failed gate verify (wrong trusted key) issues no receipt.
  const wrongGate = createUpdateSigningGate({ trustedKeys: KEY_B.trustedKeys, now: () => new Date(T0) });
  const wrongVerify = wrongGate.verifySource({ root, source: candidate.dir });
  assert.equal(wrongVerify.ok, false);
  assert.equal(wrongVerify.code, 'update_signature_unknown_signer');
  const afterWrongVerify = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(afterWrongVerify.code, 'update_signing_unavailable', 'a failed verify must not authorize the engine');
  assert.equal(treeState(root), before, 'failed-verify engine refusal is read-only');

  // Explicit-trust engine verification must not leave a reusable receipt.
  const explicit = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: KEY_A.trust });
  assert.equal(explicit.ok, true, JSON.stringify(explicit));
  const afterExplicit = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(afterExplicit.code, 'update_signing_unavailable',
    'explicit-trust engine verify leaves no reusable receipt');
  const stagedSnapshot = treeState(root);

  // Route-shaped check receipt: gate.verifySource then engine check without trust.
  const gateForCheck = createUpdateSigningGate({ trustedKeys: KEY_A.trustedKeys, now: () => new Date(T0) });
  assert.equal(gateForCheck.verifySource({ root, source: candidate.dir }).ok, true);
  const viaReceipt = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(viaReceipt.ok, true, JSON.stringify(viaReceipt));
  assert.equal(viaReceipt.candidateId, explicit.candidateId);
  assert.deepEqual(stagedCounts(root).stable, [viaReceipt.candidateId], 'the successful check re-verifies and stages exactly once');
  const afterReceipt = treeState(root);
  const reused = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(reused.code, 'update_signing_unavailable', 'check receipt cannot be reused');
  assert.equal(treeState(root), afterReceipt, 'reused check refusal read-only');

  // Kind binding: a fresh check receipt cannot authorize preview or apply.
  assert.equal(gateForCheck.verifySource({ root, source: candidate.dir }).ok, true);
  const wrongKindPreview = engine.previewUpdate({ root, candidateId: viaReceipt.candidateId, activeTasks: 0, now: T0 });
  assert.equal(wrongKindPreview.code, 'update_signing_unavailable', 'check receipt is not a preview receipt');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), false);
  const afterWrongKindPreview = treeState(root);
  assert.equal(gateForCheck.verifySource({ root, source: candidate.dir }).ok, true);
  const wrongKindApply = engine.applyUpdate({
    root, candidateId: viaReceipt.candidateId, consentToken: 'ab'.repeat(32), activeTasks: 0, now: T0,
  });
  assert.equal(wrongKindApply.code, 'update_signing_unavailable', 'check receipt is not an apply receipt');
  assert.equal(treeState(root), afterWrongKindPreview, 'wrong-kind refusals read-only');

  // Full route-shaped flow with one fresh receipt per step.
  assert.equal(gateForCheck.verifyPreview({ root, candidateId: viaReceipt.candidateId }).ok, true);
  const preview = engine.previewUpdate({
    root, candidateId: viaReceipt.candidateId, activeTasks: 0, now: T0,
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.ok(preview.consent?.token);
  assert.equal(engine.previewUpdate({ root, candidateId: viaReceipt.candidateId, activeTasks: 0, now: T0 }).code,
    'update_signing_unavailable', 'preview receipt is one-shot');

  assert.equal(gateForCheck.verifyApply({ root, candidateId: viaReceipt.candidateId }).ok, true);
  const applied = engine.applyUpdate({
    root, candidateId: viaReceipt.candidateId, consentToken: preview.consent.token, activeTasks: 0, now: T0,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
  assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
  assert.equal(engine.applyUpdate({
    root, candidateId: viaReceipt.candidateId, consentToken: preview.consent.token, activeTasks: 0, now: T0,
  }).code, 'update_signing_unavailable', 'apply receipt is one-shot and the engine leaves none behind');

  // A failed verify does not create a receipt when a fresh one is absent.
  const base2 = mkdtempSync(join(tmpdir(), 'shall-w571-receipt-fail-'));
  try {
    const root2 = newRoot(base2);
    const unsigned = writeCandidate(base2, 'unsigned', { signing: false });
    const goodGate = createUpdateSigningGate({ trustedKeys: KEY_A.trustedKeys, now: () => new Date(T0) });
    const failed = goodGate.verifySource({ root: root2, source: unsigned.dir });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'update_signature_missing');
    const denied = engine.checkForUpdate({ root: root2, source: unsigned.dir, now: T0 });
    assert.equal(denied.code, 'update_signing_unavailable');
    assert.deepEqual(stagedCounts(root2), EMPTY_STAGED);

    // verifyApply returns ok:true/skipped when there is no pending consent; its
    // receipt must still not let the engine install or accept an unsigned
    // candidate (the engine rejects at its own consent boundary, read-only for
    // the app/data, no version change).
    const good = writeCandidate(base2, 'good', { key: KEY_A });
    const goodCheck = engine.checkForUpdate({ root: root2, source: good.dir, now: T0, updateSigningTrust: KEY_A.trust });
    assert.equal(goodCheck.ok, true, JSON.stringify(goodCheck));
    const skipped = goodGate.verifyApply({ root: root2, candidateId: goodCheck.candidateId });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.skipped, true);
    const refusedApply = engine.applyUpdate({
      root: root2, candidateId: goodCheck.candidateId, consentToken: 'cd'.repeat(32), activeTasks: 0, now: T0,
    });
    assert.equal(refusedApply.ok, false);
    assert.equal(refusedApply.code, 'consent_required');
    assert.equal(engine.getStatus({ root: root2, now: T0 }).version, '1.0.0');
  } finally {
    rmSync(base2, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. Real createApp owner-route receipt and route-level reuse refusal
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

const ROUTE_CLIENT_ID = '1234567890-w571validate.apps.googleusercontent.com';
const ROUTE_CLIENT_SECRET = ['w571', 'validation-only', 'client-secret'].join('-');
const ROUTE_REDIRECT_URI = 'http://127.0.0.1:43179/api/v1/auth/google/callback';
const ROUTE_ISSUER = 'https://accounts.google.com';
const ROUTE_OWNER = Object.freeze({
  sub: 'google-sub-w571-owner-1', email: 'w571-owner@example.invalid', email_verified: true,
  name: 'W571 Validation Owner', picture: 'https://example.invalid/w571-owner.png',
});
const ROUTE_AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: ROUTE_CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: ROUTE_CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: ROUTE_REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

async function routeSignIn(app) {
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

async function linkRouteIdentity(runtime) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w571-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: ROUTE_ISSUER, subject: ROUTE_OWNER.sub,
    idempotencyKey: `w571-link-${ROUTE_OWNER.sub}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w571-synthetic-test-identity' },
  });
}

async function withRouteRuntime(baseDir, updateSigningTrust, run) {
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
      clientId: ROUTE_CLIENT_ID, redirectUri: ROUTE_REDIRECT_URI, clientSecret: ROUTE_CLIENT_SECRET,
      users: [ROUTE_OWNER], issuer: ROUTE_ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, ROUTE_AUTH_ENV);

    mkdirSync(baseDir, { recursive: true });
    runtimeDir = mkdtempSync(join(baseDir, 'rt-'));
    runtime = createApp({
      dbPath: join(runtimeDir, 'runtime.sqlite'), dataDir: runtimeDir, autoStartScheduler: false,
      authTestIdp: provider, v7HostResourceFacts: () => ({}), updateSigningTrust,
    });
    const { app, db } = runtime;
    assert.ok(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c >= 67,
      'the temp SQLite file must be through all migrations');
    await linkRouteIdentity(runtime);
    const owner = await routeSignIn(app);
    return await run({ runtime, app, db, runtimeDir, provider, ownerApi: clientFor(app, owner.cookie) });
  } finally {
    if (runtime) {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* not started */ }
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
  process.env.SHALL_UPDATE_ROOT = root;
  process.env.SHALL_UPDATE_SOURCE_DIR = source;
  try { return await run(); } finally {
    if (before.root === undefined) delete process.env.SHALL_UPDATE_ROOT; else process.env.SHALL_UPDATE_ROOT = before.root;
    if (before.source === undefined) delete process.env.SHALL_UPDATE_SOURCE_DIR; else process.env.SHALL_UPDATE_SOURCE_DIR = before.source;
  }
}

test('SW-571 real owner routes: gate+engine works through the one-shot receipt, then direct no-trust replays are refused; a failed route verify issues no receipt', async (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const sources = join(base, 'sources');
  mkdirSync(sources);
  const candidate = writeCandidate(sources, 'good', { key: KEY_A });

  const routeTrust = { trustedKeys: KEY_A.trustedKeys, now: () => new Date(T0) };
  await withRouteRuntime(join(base, 'rt'), routeTrust, async (h) => {
    await withUpdateEnv(root, sources, async () => {
      const check = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'good' });
      assert.equal(check.status, 200, check.text);
      assert.equal(check.body?.ok, true, check.text);
      assert.equal(check.body?.available, true, check.text);
      const id = check.body.candidateId;
      assert.match(id, /^1\.1\.0-[0-9a-f]{12}$/);
      const afterCheck = treeState(root);

      // The route's engine call consumed the one-shot receipt: a direct
      // no-trust engine replay is then refused read-only.
      const directCheck = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
      assert.equal(directCheck.ok, false);
      assert.equal(directCheck.code, 'update_signing_unavailable');
      assert.equal(treeState(root), afterCheck, 'direct replay after route check is read-only');

      const preview = await h.ownerApi.post('/api/v1/updates/preview', { candidateId: id });
      assert.equal(preview.status, 200, preview.text);
      assert.equal(preview.body?.ok, true, preview.text);
      assert.match(preview.body?.consent?.token ?? '', /^[0-9a-f]{64}$/);
      const token = preview.body.consent.token;
      const afterPreview = treeState(root);
      const directPreview = engine.previewUpdate({ root, candidateId: id, activeTasks: 0, now: T0 });
      assert.equal(directPreview.code, 'update_signing_unavailable');
      assert.equal(treeState(root), afterPreview, 'direct replay after route preview is read-only and keeps the consent');

      const applied = await h.ownerApi.post('/api/v1/updates/apply', { candidateId: id, consentToken: token });
      assert.equal(applied.status, 200, applied.text);
      assert.equal(applied.body?.ok, true, applied.text);
      assert.equal(applied.body?.toVersion, '1.1.0');
      assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), CANDIDATE_CONTENT);
      assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), OWNER_DATA);
      const afterApply = treeState(root);
      const directApply = engine.applyUpdate({
        root, candidateId: id, consentToken: token, activeTasks: 0, now: T0,
      });
      assert.equal(directApply.code, 'update_signing_unavailable');
      assert.equal(treeState(root), afterApply, 'direct replay after route apply is read-only');

      // A failed route verify on a tampered source issues no receipt for the
      // following direct no-trust check.
      const candidate2 = writeCandidate(sources, 'tampered', { key: KEY_A });
      writeFileSync(join(candidate2.dir, 'payload', 'feature.js'), TAMPERED_CONTENT);
      const failedRoute = await h.ownerApi.post('/api/v1/updates/check', { sourceDir: 'tampered' });
      assert.equal(failedRoute.status, 200, failedRoute.text);
      assert.equal(failedRoute.body?.ok, false, failedRoute.text);
      assert.equal(failedRoute.body?.code, 'artifact_sha256_mismatch', failedRoute.text);
      const directAfterFail = engine.checkForUpdate({ root, source: candidate2.dir, now: T0 });
      assert.equal(directAfterFail.code, 'update_signing_unavailable', 'a failed route verify issues no receipt');
      assert.equal(treeState(root), afterApply, 'failed route verify and direct replay are read-only');
    });
  });
});
