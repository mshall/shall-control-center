// Test-only synthetic update-signing fixture (SW-484 / W378-G2).
//
// Generates a fresh in-memory Ed25519 key pair for one test run. No key is
// committed, bundled or production: these fixtures exist only to exercise the
// injectable trusted-key surface in apps/local-runtime/src/updateSigningGate.js.
// Use `createUpdateSigningTestKit()` once per test file and pass `.trustedKeys`
// through createApp({ updateSigningTrust: { trustedKeys } }); candidates are
// signed with `.signCandidate(candidateDir)` after their manifest is written.

import { createHash, generateKeyPairSync, sign as signPayload } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  UPDATE_SIGNATURE_ALGORITHM, UPDATE_SIGNATURE_FILENAME, UPDATE_SIGNATURE_SCHEMA, UPDATE_SIGNATURE_SCHEMA_VERSION,
  updateSignatureArtifactsDigest, updateSignaturePayload,
} from '../../../packages/shall-product/src/updateSigning.js';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function createUpdateSigningTestKit({
  keyId = 'w484-test-update-key', signerId = 'w484-test-publisher', teamId = 'TEAM-W484-TEST',
} = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const identity = { keyId, signerId, teamId };

  function buildEnvelope(manifest, manifestBytes, options = {}) {
    const now = options.now ?? Date.now();
    const issuedAt = options.issuedAt ?? new Date(now - 60_000).toISOString();
    const expiresAt = options.expiresAt ?? new Date(now + 60 * 60 * 1000).toISOString();
    const envelope = {
      schema: UPDATE_SIGNATURE_SCHEMA,
      schemaVersion: UPDATE_SIGNATURE_SCHEMA_VERSION,
      algorithm: UPDATE_SIGNATURE_ALGORITHM,
      keyId: options.keyId ?? keyId,
      signer: { id: options.signerId ?? signerId, teamId: options.teamId ?? teamId },
      channel: options.channel ?? manifest.channel,
      subject: {
        manifestSha256: sha256(manifestBytes),
        version: options.version ?? manifest.version,
        artifactsDigest: options.artifactsDigest ?? updateSignatureArtifactsDigest(manifest),
      },
      issuedAt,
      expiresAt,
    };
    const payload = updateSignaturePayload({ manifest, manifestDigest: sha256(manifestBytes), envelope });
    return { ...envelope, signature: signPayload(null, payload, privateKey).toString('base64') };
  }

  function signCandidate(dir, options = {}) {
    const manifestBytes = readFileSync(join(dir, 'manifest.json'));
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const envelope = buildEnvelope(manifest, manifestBytes, options);
    writeFileSync(join(dir, UPDATE_SIGNATURE_FILENAME), JSON.stringify(envelope, null, 2));
    return envelope;
  }

  return {
    keyId, signerId, teamId, identity,
    publicKeyPem,
    trustedKeys: [{ keyId, publicKey: publicKeyPem, signerId, teamId }],
    updateSigningTrust: { trustedKeys: [{ keyId, publicKey: publicKeyPem, signerId, teamId }] },
    buildEnvelope,
    signCandidate,
  };
}
