// V7.1 P0-12 / SW-565 / W378-G2 — CLI + direct update engine signing gate parity.
//
// SW-484 gated only the owner POST /api/v1/updates/{check,preview,apply} routes;
// the direct scripts/shall-updates.mjs engine (the CLI path) still accepted an
// unsigned candidate (documented residual). This suite proves the same detached
// Ed25519 signing/provenance gate now also runs on that engine path:
//   - check/preview/apply refuse BEFORE lock/audit/consent/stage/apply writes
//     when trust is absent, empty, invalid or the clock is bad, with code
//     `update_signing_unavailable`; GET status stays read-only without trust;
//   - the candidate is verified against the SAME gate module as the owner
//     routes: channel, keyId, signer/team identity, manifest digest, version,
//     artifact digest, expiry and the 64-byte signature are bound;
//   - a signed candidate flows through check -> preview -> apply with injected
//     trust, both directly and through the CLI (`updateSigningTrust` option or
//     an explicit `--trusted-keys <json-file>` trust registry);
//   - the route path keeps working through a one-shot gate receipt, the engine
//     re-runs the gate itself, and the receipt cannot be reused or come from a
//     failed verify; explicit trust does not leave a reusable receipt;
//   - environment variables (e.g. SHALL_UPDATE_SIGNING_*) and extra options
//     (allowUnsigned/skipSignatureVerification) are NOT a bypass;
//   - a staged artifact/manifest tamper is refused read-only at preview/apply
//     and the same token still works after restoring the signed bytes; expiry
//     is re-evaluated at apply before the consent is consumed.
//
// Synthetic in-memory Ed25519 keys only: generated per test process by the
// test-only updateSigningTestKit.js; no key/cert is committed, bundled, read
// from a production store or used with the network. Temp dirs only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import * as engine from '../../../scripts/shall-updates.mjs';
import { createUpdateSigningGate } from '../src/updateSigningGate.js';
import { UPDATE_SIGNATURE_FILENAME } from '../../../packages/shall-product/src/updateSigning.js';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const T0 = '2026-12-23T12:00:00.000Z';
const T0_MS = Date.parse(T0);
const iso = (ms) => new Date(ms).toISOString();
const sha = (value) => createHash('sha256').update(value).digest('hex');

const KIT = createUpdateSigningTestKit({
  keyId: 'w565-parity-primary-key', signerId: 'w565-parity-publisher', teamId: 'TEAM-W565-PARITY',
});
const OTHER_KIT = createUpdateSigningTestKit({
  keyId: 'w565-parity-other-key', signerId: 'w565-parity-other-publisher', teamId: 'TEAM-W565-OTHER',
});
// A second trusted key with the SAME signer/team identity as KIT: changing only
// envelope.keyId must still break the signature (keyId is a signed field).
const SECOND_KEY_SAME_IDENTITY = createUpdateSigningTestKit({
  keyId: 'w565-parity-second-key', signerId: KIT.signerId, teamId: KIT.teamId,
});
const TRUST = KIT.updateSigningTrust;
const TWO_KEYS_TRUST = {
  trustedKeys: [KIT.trustedKeys[0], SECOND_KEY_SAME_IDENTITY.trustedKeys[0]],
};

function treeState(root) {
  const rows = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const child = join(abs, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(child);
      if (stat.isSymbolicLink()) rows.push([key, 'symlink']);
      else if (stat.isDirectory()) { rows.push([key, 'dir', stat.mode & 0o777]); walk(child, key); }
      else rows.push([key, 'file', stat.mode & 0o777, stat.size, sha(readFileSync(child))]);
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

function newRoot(base, name = 'root') {
  const root = join(base, name);
  const init = engine.initializeInstall({
    root, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
    files: { 'main.js': 'export const version = "1.0.0";\n' }, now: T0,
  });
  assert.equal(init.ok, true, `initializeInstall failed: ${JSON.stringify(init)}`);
  mkdirSync(join(root, 'data', 'owner'), { recursive: true });
  writeFileSync(join(root, 'data', 'owner', 'note.txt'), 'owner data survives\n');
  return root;
}

function makeCandidate(base, name = 'candidate', options = {}) {
  const dir = join(base, name);
  mkdirSync(join(dir, 'payload'), { recursive: true });
  const bytes = Buffer.from(options.content ?? 'export const feature = "signed";\n', 'utf8');
  writeFileSync(join(dir, 'payload', 'feature.js'), bytes);
  const manifest = {
    schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
    releasedAt: '2026-12-23T00:00:00.000Z', notes: 'SW-565 synthetic signed candidate',
    compatibility: {
      minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 },
    },
    artifacts: [{
      path: 'payload/feature.js', target: 'lib/feature.js', sha256: sha(bytes), bytes: bytes.length,
    }],
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (options.signing !== false) {
    (options.kit ?? KIT).signCandidate(dir, options.signOptions ?? { now: T0_MS });
  }
  return { dir, manifest };
}

function mutateEnvelope(dir, mutate) {
  const file = join(dir, UPDATE_SIGNATURE_FILENAME);
  const envelope = JSON.parse(readFileSync(file, 'utf8'));
  mutate(envelope);
  writeFileSync(file, JSON.stringify(envelope, null, 2));
}

function runCliJson(args, options = {}) {
  const lines = [];
  const code = engine.runCli(args, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) }, options);
  const text = lines.join('\n');
  let json = null;
  try { json = JSON.parse(text); } catch { /* --help is text */ }
  return { code, json, text };
}

function tempBox(t, prefix = 'shall-w565-parity-') {
  const box = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  return box;
}

// ---------------------------------------------------------------------------
// 1. Static contract: the engine uses the shared owner-route gate, no env trust
// ---------------------------------------------------------------------------

test('SW-565 static: the engine imports the shared owner update signing gate and reads no signing env/default', () => {
  const script = readFileSync(new URL('../../../scripts/shall-updates.mjs', import.meta.url), 'utf8');

  assert.match(script, /from\s+['"]\.\.\/apps\/local-runtime\/src\/updateSigningGate\.js['"]/,
    'the direct engine imports the same gate module as the owner routes');
  assert.ok(script.includes('createUpdateSigningGate') && script.includes('takeUpdateEngineSigningGate'));
  assert.ok(script.includes('updateSigningTrust'), 'trust is an explicit caller option');
  assert.equal(script.includes('process.env'), false, 'the engine must not read trust/bypass values from the environment');
  assert.equal(/SHALL_UPDATE_SIGNING|SHALL_UPDATE_TRUSTED|SHALL_UPDATE_UNSIGNED|ALLOW_UNSIGNED/.test(script), false,
    'no signing env variable or unsigned bypass name exists in the engine');

  for (const name of ['checkForUpdate', 'previewUpdate', 'applyUpdate']) {
    const start = script.indexOf(`export function ${name}(`);
    assert.ok(start > 0, `missing export ${name}`);
    const next = script.indexOf('\nexport ', start + 10);
    const body = script.slice(start, next === -1 ? undefined : next);
    const gateAt = body.indexOf('beginSigningGate(');
    const workspaceAt = body.indexOf('return workspace(');
    assert.ok(gateAt >= 0, `${name}: must call beginSigningGate`);
    assert.ok(workspaceAt > gateAt, `${name}: signing gate must run before workspace() (lock/recovery)`);
  }
  assert.equal((script.match(/const signing = beginSigningGate\(/g) ?? []).length, 3,
    'all three candidate entry points are gated');
  assert.ok(script.includes('finalCheck'), 'apply re-checks the gate at the consent boundary');
});

// ---------------------------------------------------------------------------
// 2. Missing/invalid trust fails closed BEFORE any side effect (all 3 paths)
// ---------------------------------------------------------------------------

test('SW-565 missing/invalid trust refuses check, preview and apply with update_signing_unavailable and leaves the root unchanged', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = makeCandidate(base);
  const before = treeState(root);

  const status0 = engine.getStatus({ root, now: T0 });
  assert.equal(status0.ok, true);
  assert.equal(status0.version, '1.0.0');
  assert.equal(treeState(root), before, 'GET status is still read-only with no trust');

  const noTrustCheck = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(noTrustCheck.ok, false, JSON.stringify(noTrustCheck));
  assert.equal(noTrustCheck.code, 'update_signing_unavailable');
  assert.equal(noTrustCheck.available, false);
  assert.equal(treeState(root), before, 'no trust: check must not lock/audit/stage');
  assert.deepEqual(stagedCounts(root), { stable: [], beta: [], development: [] });
  assert.equal(existsSync(join(root, 'state', 'update.lock')), false);

  // Seed a genuinely verified staged candidate + consent with injected trust,
  // then prove preview/apply without trust answer update_signing_unavailable
  // with that whole state (consent included) unchanged.
  const seeded = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: TRUST });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  const seededPreview = engine.previewUpdate({
    root, candidateId: seeded.candidateId, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(seededPreview.ok, true, JSON.stringify(seededPreview));
  assert.ok(seededPreview.consent?.token);
  const seededState = treeState(root);
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

  const noTrustPreview = engine.previewUpdate({ root, candidateId: seeded.candidateId, activeTasks: 0, now: T0 });
  assert.equal(noTrustPreview.ok, false);
  assert.equal(noTrustPreview.code, 'update_signing_unavailable');
  assert.equal(noTrustPreview.consent, null);
  assert.deepEqual(noTrustPreview.blockers, [{ gate: 'candidate', code: 'update_signing_unavailable', message: noTrustPreview.message }]);
  assert.equal(treeState(root), seededState, 'no trust: preview must not remove/rewrite the consent or audit');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

  const noTrustApply = engine.applyUpdate({
    root, candidateId: seeded.candidateId, consentToken: seededPreview.consent.token, activeTasks: 0, now: T0,
  });
  assert.equal(noTrustApply.ok, false);
  assert.equal(noTrustApply.code, 'update_signing_unavailable');
  assert.equal(treeState(root), seededState, 'no trust: apply must not consume consent, write audit or start a backup');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
  assert.deepEqual(readdirSync(join(root, 'state', 'backups')).filter((n) => !n.startsWith('.')), []);
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.0.0');
  assert.equal(readFileSync(join(root, 'app', 'main.js'), 'utf8'), 'export const version = "1.0.0";\n');

  // Empty/invalid registries and a broken clock are never trust defaults.
  const invalidRegistries = [
    null,
    {},
    { trustedKeys: [] },
    { trustedKeys: [{ keyId: 'x' }] },
    { trustedKeys: [KIT.trustedKeys[0], KIT.trustedKeys[0]] },
    { trustedKeys: [{ ...KIT.trustedKeys[0], algorithm: 'rsa-sha256' }] },
    { trustedKeys: [{ ...KIT.trustedKeys[0], publicKey: 'not-a-public-key' }] },
    { trustedKeys: KIT.trustedKeys, now: () => new Date('not-a-valid-clock') },
  ];
  for (const trust of invalidRegistries) {
    const refused = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: trust });
    assert.equal(refused.ok, false, `invalid trust must fail closed: ${JSON.stringify(trust)}`);
    assert.equal(refused.code, 'update_signing_unavailable');
    assert.equal(treeState(root), seededState, 'invalid trust refuses read-only');
  }
  assert.equal(engine.getStatus({ root, now: T0 }).ok, true, 'status still works and is read-only');
  assert.equal(treeState(root), seededState);
});

// ---------------------------------------------------------------------------
// 3. No spoofed env / anonymous option bypass
// ---------------------------------------------------------------------------

test('SW-565 no bypass: SHALL_UPDATE_SIGNING_* env values and allowUnsigned/skipSignature options are ignored', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const signed = makeCandidate(base, 'signed');
  const unsigned = makeCandidate(base, 'unsigned', { signing: false });
  const before = treeState(root);
  const envNames = [
    'SHALL_UPDATE_SIGNING_TRUST', 'SHALL_UPDATE_SIGNING_TRUSTED_KEYS', 'SHALL_UPDATE_SIGNING_DISABLED',
    'SHALL_UPDATE_SIGNING_SKIP', 'SHALL_UPDATE_ALLOW_UNSIGNED', 'SHALL_UPDATE_TRUSTED_KEYS',
  ];
  const saved = new Map(envNames.map((name) => [name, process.env[name]]));
  try {
    for (const name of envNames) process.env[name] = JSON.stringify({ trustedKeys: KIT.trustedKeys });
    process.env.SHALL_UPDATE_SIGNING_DISABLED = '1';
    process.env.SHALL_UPDATE_SIGNING_SKIP = '1';
    process.env.SHALL_UPDATE_ALLOW_UNSIGNED = '1';

    const noTrust = engine.checkForUpdate({ root, source: signed.dir, now: T0 });
    assert.equal(noTrust.ok, false, 'env trust must not become engine trust');
    assert.equal(noTrust.code, 'update_signing_unavailable');

    const unsignedWithTrust = engine.checkForUpdate({
      root, source: unsigned.dir, now: T0, updateSigningTrust: TRUST,
      allowUnsigned: true, skipSignatureVerification: true, skipSigning: true, unsigned: true,
    });
    assert.equal(unsignedWithTrust.ok, false, 'extra option names must not bypass the signature check');
    assert.equal(unsignedWithTrust.code, 'update_signature_missing');
    assert.equal(treeState(root), before, 'both refusals are read-only');
    assert.deepEqual(stagedCounts(root), { stable: [], beta: [], development: [] });
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Positive control + route-gate receipt parity (one-shot, engine re-verifies)
// ---------------------------------------------------------------------------

test('SW-565 parity: injected trust passes check→preview→apply; a route gate receipt is one-shot and cannot be reused', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = makeCandidate(base);

  // Explicit injected trust verifies the candidate, and its own verification
  // must NOT leave a reusable receipt behind for a later no-trust call.
  const explicit = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: TRUST });
  assert.equal(explicit.ok, true, JSON.stringify(explicit));
  assert.equal(explicit.available, true);
  assert.equal(engine.checkForUpdate({ root, source: candidate.dir, now: T0 }).code, 'update_signing_unavailable',
    'explicit-trust verification must not leave a reusable receipt');

  // The owner-route shape: build the gate from injected trust, verify, then call
  // the engine WITHOUT passing trust. The one-shot receipt lets the engine
  // re-run the same gate. Consuming it without a fresh verify fails closed.
  const gate = createUpdateSigningGate({ trustedKeys: TRUST.trustedKeys, now: () => new Date(T0) });
  assert.equal(gate.verifySource({ root, source: candidate.dir }).ok, true);
  const viaReceipt = engine.checkForUpdate({ root, source: candidate.dir, now: T0 });
  assert.equal(viaReceipt.ok, true, JSON.stringify(viaReceipt));
  assert.equal(viaReceipt.candidateId, explicit.candidateId);
  assert.equal(engine.checkForUpdate({ root, source: candidate.dir, now: T0 }).code, 'update_signing_unavailable',
    'the check receipt is one-shot');

  assert.equal(gate.verifyPreview({ root, candidateId: viaReceipt.candidateId }).ok, true);
  const preview = engine.previewUpdate({ root, candidateId: viaReceipt.candidateId, activeTasks: 0, now: T0 });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.ok(preview.consent?.token);
  assert.equal(engine.previewUpdate({ root, candidateId: viaReceipt.candidateId, activeTasks: 0, now: T0 }).code,
    'update_signing_unavailable', 'the preview receipt is one-shot');

  assert.equal(gate.verifyApply({ root, candidateId: viaReceipt.candidateId }).ok, true);
  const applied = engine.applyUpdate({
    root, candidateId: viaReceipt.candidateId, consentToken: preview.consent.token, activeTasks: 0, now: T0,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), 'export const feature = "signed";\n');
  assert.equal(readFileSync(join(root, 'data', 'owner', 'note.txt'), 'utf8'), 'owner data survives\n');
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.1.0');

  // A failed gate verify does not leave a receipt; a matching no-trust engine
  // call still fails closed.
  const emptyGate = createUpdateSigningGate({ trustedKeys: [] });
  assert.equal(emptyGate.verifySource({ root, source: candidate.dir }).ok, false);
  assert.equal(engine.checkForUpdate({ root, source: candidate.dir, now: T0 }).code, 'update_signing_unavailable');
});

// ---------------------------------------------------------------------------
// 5. Binding: channel, keyId, signer identity, manifest/version/artifact digest,
//    expiry and signature bytes are all covered (through the direct engine).
// ---------------------------------------------------------------------------

test('SW-565 binding: tampered channel/keyId/signer/manifest/version/artifact-digest/expiry/signature are refused before staging', (t) => {
  const flipSignature = (dir) => mutateEnvelope(dir, (envelope) => {
    const bytes = Buffer.from(envelope.signature, 'base64');
    bytes[0] ^= 0xff;
    envelope.signature = bytes.toString('base64');
  });
  const cases = [
    {
      name: 'unsigned', code: 'update_signature_missing',
      prepare: (dir) => rmSync(join(dir, UPDATE_SIGNATURE_FILENAME), { force: true }),
    },
    { name: 'forged signature', code: 'update_signature_invalid', prepare: flipSignature },
    {
      name: 'unknown signer', code: 'update_signature_unknown_signer',
      build: (base) => makeCandidate(base, 'candidate', { kit: OTHER_KIT }),
    },
    {
      name: 'signer identity mismatch', code: 'update_signature_unknown_signer',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.signer.id = 'w565-impostor'; }),
    },
    {
      name: 'envelope channel mismatch', code: 'update_signature_channel_mismatch',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.channel = 'beta'; }),
    },
    {
      name: 'envelope version mismatch', code: 'update_signature_manifest_mismatch',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.subject.version = '9.9.9'; }),
    },
    {
      name: 'manifest bytes changed after signing', code: 'update_signature_manifest_mismatch',
      prepare: (dir) => {
        const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
        manifest.notes = 'SW-565 changed notes after signing';
        writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      },
    },
    {
      name: 'envelope artifact digest mismatch', code: 'update_signature_artifact_mismatch',
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.subject.artifactsDigest = '0'.repeat(64); }),
    },
    {
      name: 'artifact bytes tampered', code: 'artifact_sha256_mismatch',
      prepare: (dir) => writeFileSync(join(dir, 'payload', 'feature.js'), 'export const feature = "TAMPER";\n'),
    },
    {
      name: 'expired signature', code: 'update_signature_expired',
      build: (base) => makeCandidate(base, 'candidate', {
        signOptions: { now: T0_MS, issuedAt: iso(T0_MS - 120_000), expiresAt: iso(T0_MS - 1000) },
      }),
    },
    {
      name: 'changed keyId (same signer/team, other trusted key)', code: 'update_signature_invalid',
      trust: TWO_KEYS_TRUST,
      prepare: (dir) => mutateEnvelope(dir, (envelope) => { envelope.keyId = SECOND_KEY_SAME_IDENTITY.keyId; }),
    },
  ];

  for (const entry of cases) {
    const base = mkdtempSync(join(tmpdir(), 'shall-w565-bind-'));
    try {
      const root = newRoot(base);
      const candidate = entry.build ? entry.build(base) : makeCandidate(base);
      if (entry.prepare) entry.prepare(candidate.dir);
      const before = treeState(root);
      const result = engine.checkForUpdate({
        root, source: candidate.dir, now: T0, updateSigningTrust: entry.trust ?? TRUST,
      });
      assert.equal(result.ok, false, `${entry.name}: refusal expected: ${JSON.stringify(result)}`);
      assert.equal(result.code, entry.code, `${entry.name}: ${JSON.stringify(result)}`);
      assert.equal(result.available, false, `${entry.name}: must not claim an available candidate`);
      assert.equal(treeState(root), before, `${entry.name}: check refusal must be read-only (no lock/audit/stage)`);
      assert.deepEqual(stagedCounts(root), { stable: [], beta: [], development: [] });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Read-only preview refusal + token survives a staged tamper then applies
// ---------------------------------------------------------------------------

test('SW-565 read-only preview/apply: staged tamper is refused without consuming consent or writing, then the restored candidate applies', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = makeCandidate(base);
  const checked = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: TRUST });
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const preview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const token = preview.consent.token;
  const stagedArtifact = join(root, 'state', 'candidates', 'stable', checked.candidateId, 'payload', 'feature.js');
  const original = readFileSync(stagedArtifact);
  const beforeTamper = treeState(root);

  writeFileSync(stagedArtifact, Buffer.from('export const feature = "TAMPER";\n'));
  const tampered = treeState(root);
  assert.notEqual(tampered, beforeTamper);

  const blockedPreview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(blockedPreview.ok, false, JSON.stringify(blockedPreview));
  assert.equal(blockedPreview.code, 'artifact_sha256_mismatch');
  assert.equal(blockedPreview.consent, null);
  assert.equal(blockedPreview.blockers[0].gate, 'candidate');
  assert.equal(treeState(root), tampered, 'tampered preview refusal must not remove consent, audit or stage anything');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true, 'the pending consent survives the refusal');

  const blockedApply = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(blockedApply.ok, false, JSON.stringify(blockedApply));
  assert.equal(blockedApply.code, 'candidate_integrity_failed');
  assert.equal(blockedApply.cause, 'artifact_sha256_mismatch');
  assert.equal(treeState(root), tampered, 'tampered apply refusal is read-only and keeps the consent');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);

  writeFileSync(stagedArtifact, original);
  const applied = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
  assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), 'export const feature = "signed";\n');
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.1.0');
});

// ---------------------------------------------------------------------------
// 7. Expiry is re-evaluated at apply before consent consumption
// ---------------------------------------------------------------------------

test('SW-565 expiry: an expired signed candidate is refused at apply read-only; restoring the clock lets the same token apply', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = makeCandidate(base);
  const checked = engine.checkForUpdate({ root, source: candidate.dir, now: T0, updateSigningTrust: TRUST });
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const preview = engine.previewUpdate({
    root, candidateId: checked.candidateId, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  const token = preview.consent.token;
  const before = treeState(root);

  const expiredNow = iso(T0_MS + 2 * 60 * 60 * 1000);
  const expired = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: expiredNow, updateSigningTrust: TRUST,
  });
  assert.equal(expired.ok, false, JSON.stringify(expired));
  assert.equal(expired.code, 'update_signature_expired');
  assert.equal(treeState(root), before, 'expired apply refusal is read-only (consent untouched, no backup/audit write)');
  assert.equal(existsSync(join(root, 'state', 'pending-consent.json')), true);
  assert.deepEqual(readdirSync(join(root, 'state', 'backups')).filter((n) => !n.startsWith('.')), []);
  assert.equal(engine.getStatus({ root, now: T0 }).version, '1.0.0');

  const applied = engine.applyUpdate({
    root, candidateId: checked.candidateId, consentToken: token, activeTasks: 0, now: T0, updateSigningTrust: TRUST,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.toVersion, '1.1.0');
});

// ---------------------------------------------------------------------------
// 8. CLI: fail closed without trust; explicit --trusted-keys file or caller
//    option works; env spoofing still does not.
// ---------------------------------------------------------------------------

test('SW-565 CLI: candidate commands fail closed without trust; --trusted-keys / updateSigningTrust works; env spoof does not', (t) => {
  const base = tempBox(t);
  const root = newRoot(base);
  const candidate = makeCandidate(base);
  const before = treeState(root);

  const noTrust = runCliJson(['check', '--root', root, '--source', candidate.dir, '--now', T0]);
  assert.equal(noTrust.code, 1, noTrust.text);
  assert.equal(noTrust.json?.ok, false);
  assert.equal(noTrust.json?.code, 'update_signing_unavailable');
  assert.equal(treeState(root), before, 'the CLI check refusal is read-only');

  // A real child process with spoofed env variables still fails closed: the
  // engine never reads signing trust from the environment.
  const script = new URL('../../../scripts/shall-updates.mjs', import.meta.url).pathname;
  const env = {
    ...process.env,
    SHALL_UPDATE_SIGNING_TRUST: JSON.stringify({ trustedKeys: KIT.trustedKeys }),
    SHALL_UPDATE_SIGNING_TRUSTED_KEYS: JSON.stringify({ trustedKeys: KIT.trustedKeys }),
    SHALL_UPDATE_SIGNING_SKIP: '1',
    SHALL_UPDATE_ALLOW_UNSIGNED: '1',
  };
  const spawned = spawnSync(process.execPath, [script, 'check', '--root', root, '--source', candidate.dir, '--now', T0], {
    encoding: 'utf8', env,
  });
  assert.equal(spawned.status, 1, spawned.stdout + spawned.stderr);
  assert.equal(JSON.parse(spawned.stdout).code, 'update_signing_unavailable');
  assert.equal(treeState(root), before, 'spawned env-spoof check is read-only');

  // Explicit trust file: invalid JSON still fails closed.
  const trustFile = join(base, 'trusted-keys.json');
  writeFileSync(trustFile, '{ not json');
  const badTrustFile = runCliJson(['check', '--root', root, '--source', candidate.dir, '--now', T0, '--trusted-keys', trustFile]);
  assert.equal(badTrustFile.code, 1);
  assert.equal(badTrustFile.json?.code, 'update_signing_unavailable');
  assert.equal(treeState(root), before);

  // Explicit trust file with synthetic Ed25519 public keys: check works.
  writeFileSync(trustFile, JSON.stringify({ trustedKeys: KIT.trustedKeys }, null, 2));
  const checked = runCliJson(['check', '--root', root, '--source', candidate.dir, '--now', T0, '--trusted-keys', trustFile]);
  assert.equal(checked.code, 0, checked.text);
  assert.equal(checked.json?.ok, true);
  assert.equal(checked.json?.available, true);
  const candidateId = checked.json.candidateId;

  // Caller-option trust (runCli's third argument) also works; without it, the
  // preview is refused read-only.
  const noTrustPreview = runCliJson(['preview', '--root', root, '--candidate', candidateId, '--active-tasks', '0', '--now', T0]);
  assert.equal(noTrustPreview.code, 1);
  assert.equal(noTrustPreview.json?.code, 'update_signing_unavailable');
  const preview = runCliJson(
    ['preview', '--root', root, '--candidate', candidateId, '--active-tasks', '0', '--now', T0],
    { updateSigningTrust: TRUST },
  );
  assert.equal(preview.code, 0, preview.text);
  assert.equal(preview.json?.ok, true);
  assert.match(preview.json?.consent?.token ?? '', /^[0-9a-f]{64}$/);

  const noTrustApply = runCliJson([
    'apply', '--root', root, '--candidate', candidateId, '--consent', preview.json.consent.token,
    '--active-tasks', '0', '--now', T0,
  ]);
  assert.equal(noTrustApply.code, 1);
  assert.equal(noTrustApply.json?.code, 'update_signing_unavailable');

  const applied = runCliJson([
    'apply', '--root', root, '--candidate', candidateId, '--consent', preview.json.consent.token,
    '--active-tasks', '0', '--now', T0, '--trusted-keys', trustFile,
  ]);
  assert.equal(applied.code, 0, applied.text);
  assert.equal(applied.json?.ok, true);
  assert.equal(applied.json?.toVersion, '1.1.0');
  assert.equal(readFileSync(join(root, 'app', 'lib', 'feature.js'), 'utf8'), 'export const feature = "signed";\n');
});
