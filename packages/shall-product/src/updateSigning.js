// V7.1 P0-12 (SW-484) — pure detached-signature verification for update candidates.
//
// W378-G2 recorded that the safe local content updater had no signature or
// provenance gate: `validateUpdateManifest` rejects an inline `signing` field
// (unknown fields fail closed) and `scripts/shall-updates.mjs` only proved that
// candidate bytes matched a plain local manifest. This module adds the
// cryptographic primitive a route-level gate needs WITHOUT changing that
// manifest schema and WITHOUT bundling any key:
//
//   manifest.json        strict shall-update-manifest (unchanged) — sha256 is
//                        the subject digest that a signer signs.
//   manifest.sig.json    detached, DOMAIN-SEPARATED Ed25519 envelope that
//                        binds the manifest digest, channel, version, signer
//                        identity (signer id + team id) and artifact metadata.
//
// Trust is injected by the caller (trusted public keys + a clock). There is no
// default key, no key lookup, no network fetch, no filesystem access and no
// revocation/transparency service in this module. A caller with no trusted key
// must fail closed; `verifyUpdateSignatureEnvelope` always does.
//
// Honest limits (also documented in the V7.1 P0-12 workstream doc):
//   - This is not Apple codesign/notarytool or Windows Authenticode. It proves
//     possession of the injected Ed25519 key and nothing about the identity
//     documents behind that key; the key/team ids are only as trustworthy as
//     the caller-injected registry.
//   - The body content signature is the whole proof: the envelope carries no
//     certificate chain, revocation list, timestamp authority or transparency
//     log. Expiry is checked against the caller-supplied clock.
//   - `releaseProvenance.js` keeps its own separate model; this module does not
//     silently feed Verified into it.

import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';

export const UPDATE_SIGNATURE_SCHEMA = 'shall-update-signature';
export const UPDATE_SIGNATURE_SCHEMA_VERSION = 1;
export const UPDATE_SIGNATURE_ALGORITHM = 'ed25519';
export const UPDATE_SIGNATURE_FILENAME = 'manifest.sig.json';
export const UPDATE_SIGNATURE_MAX_BYTES = 64 * 1024;
export const UPDATE_SIGNATURE_PAYLOAD_DOMAIN = 'shall-update-signature/v1';
export const UPDATE_SIGNATURE_FUTURE_SKEW_MS = 5 * 60 * 1000;

export const UPDATE_SIGNATURE_CODES = Object.freeze({
  missing: 'update_signature_missing',
  invalid: 'update_signature_invalid',
  unknownSigner: 'update_signature_unknown_signer',
  expired: 'update_signature_expired',
  notYetValid: 'update_signature_not_yet_valid',
  channelMismatch: 'update_signature_channel_mismatch',
  manifestMismatch: 'update_signature_manifest_mismatch',
  artifactMismatch: 'update_signature_artifact_mismatch',
  unavailable: 'update_signing_unavailable',
});

const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const isSafeText = (value, max = 256) => typeof value === 'string' && value.length > 0
  && value.length <= max && !CONTROL_RE.test(value);
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

function canonicalIso(value) {
  if (typeof value !== 'string' || !ISO_RE.test(value)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString() === value ? value : null;
}

/** Digest of the ordered artifact metadata a signer commits to (paths, targets, sha256, bytes). */
export function updateSignatureArtifactsDigest(manifest) {
  if (!isPlainObject(manifest) || !Array.isArray(manifest.artifacts)) {
    throw new TypeError('updateSignatureArtifactsDigest requires a validated manifest');
  }
  const projected = manifest.artifacts.map((artifact) => ({
    path: artifact.path, target: artifact.target, sha256: artifact.sha256, bytes: artifact.bytes,
  }));
  return sha256Hex(JSON.stringify(projected));
}

/**
 * Domain-separated bytes an Ed25519 key signs. The fields are newline-delimited
 * and every text field is validated to contain no control characters, so the
 * encoding cannot be shifted between fields.
 */
export function updateSignaturePayload({ manifest, manifestDigest, envelope }) {
  if (!isPlainObject(manifest) || !isPlainObject(envelope) || !isPlainObject(envelope.signer)) {
    throw new TypeError('updateSignaturePayload requires manifest, manifestDigest and envelope');
  }
  const fields = [
    UPDATE_SIGNATURE_PAYLOAD_DOMAIN,
    `algorithm:${envelope.algorithm}`,
    `keyId:${envelope.keyId}`,
    `signerId:${envelope.signer.id}`,
    `teamId:${envelope.signer.teamId}`,
    `channel:${envelope.channel}`,
    `manifestSha256:${manifestDigest}`,
    `version:${manifest.version}`,
    `artifactsDigest:${updateSignatureArtifactsDigest(manifest)}`,
    `issuedAt:${envelope.issuedAt}`,
    `expiresAt:${envelope.expiresAt}`,
  ];
  return Buffer.from(`${fields.join('\n')}\n`, 'utf8');
}

/**
 * Normalise an injected trusted-key list. Entries without a keyId, signer id,
 * team id or a valid Ed25519 public key are rejected (they never become trust
 * defaults). Returns a Map keyId -> { keyId, signerId, teamId, publicKey }.
 * Throws on a duplicate keyId so an ambiguous registry cannot silently win.
 */
export function normalizeUpdateSigningTrust(trustedKeys) {
  const out = new Map();
  if (trustedKeys === undefined || trustedKeys === null) return out;
  if (!Array.isArray(trustedKeys)) throw new TypeError('trustedKeys must be an array');
  for (const raw of trustedKeys) {
    if (!isPlainObject(raw)) throw new TypeError('trusted key entry must be a plain object');
    if (!isSafeText(raw.keyId) || !isSafeText(raw.signerId) || !isSafeText(raw.teamId)) {
      throw new TypeError('trusted key entry needs keyId, signerId and teamId');
    }
    if (raw.algorithm !== undefined && raw.algorithm !== UPDATE_SIGNATURE_ALGORITHM) {
      throw new TypeError(`trusted key ${raw.keyId} has an unsupported algorithm`);
    }
    let publicKey;
    try {
      publicKey = raw.publicKey?.type === 'public' ? raw.publicKey : createPublicKey(raw.publicKey);
    } catch {
      throw new TypeError(`trusted key ${raw.keyId} is not a readable public key`);
    }
    if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') {
      throw new TypeError(`trusted key ${raw.keyId} must be an Ed25519 public key`);
    }
    if (out.has(raw.keyId)) throw new TypeError(`trusted key ${raw.keyId} is duplicated`);
    out.set(raw.keyId, Object.freeze({ keyId: raw.keyId, signerId: raw.signerId, teamId: raw.teamId, publicKey }));
  }
  return out;
}

/**
 * Verify a detached envelope against manifest bytes and an injected trust map.
 * `trustedKeys` is the Map produced by normalizeUpdateSigningTrust (a plain
 * array is also accepted for convenience). `now` is a Date, an ISO timestamp or
 * epoch milliseconds. Every failure is a closed refusal with a stable code.
 *
 * The caller remains responsible for validating the manifest itself (schema,
 * channel compatibility, artifact bytes) before trusting this result.
 */
export function verifyUpdateSignatureEnvelope({
  manifest, manifestBytes, envelope, trustedKeys, now,
} = {}) {
  const fail = (code, message) => ({ ok: false, code, message });
  const trusted = trustedKeys instanceof Map ? trustedKeys : normalizeUpdateSigningTrust(trustedKeys);
  if (trusted.size === 0) return fail(UPDATE_SIGNATURE_CODES.unavailable, 'no trusted update signing key is configured');
  if (!isPlainObject(manifest) || typeof manifest.version !== 'string' || typeof manifest.channel !== 'string') {
    return fail(UPDATE_SIGNATURE_CODES.manifestMismatch, 'manifest is not available for signature verification');
  }
  if (!(typeof manifestBytes === 'string' || Buffer.isBuffer(manifestBytes) || manifestBytes instanceof Uint8Array)) {
    return fail(UPDATE_SIGNATURE_CODES.manifestMismatch, 'manifest bytes are not available for signature verification');
  }
  const manifestDigest = sha256Hex(manifestBytes);
  if (!isPlainObject(envelope)) return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope must be a JSON object');
  if (envelope.schema !== UPDATE_SIGNATURE_SCHEMA) return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope schema is not recognised');
  if (envelope.schemaVersion !== UPDATE_SIGNATURE_SCHEMA_VERSION) return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope schemaVersion is not supported');
  if (envelope.algorithm !== UPDATE_SIGNATURE_ALGORITHM) return fail(UPDATE_SIGNATURE_CODES.invalid, `signature algorithm must be ${UPDATE_SIGNATURE_ALGORITHM}`);
  if (!isSafeText(envelope.keyId) || !isPlainObject(envelope.signer)
    || !isSafeText(envelope.signer.id) || !isSafeText(envelope.signer.teamId)) {
    return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope is missing signer identity');
  }
  if (!isSafeText(envelope.channel) || envelope.channel !== manifest.channel) {
    return fail(UPDATE_SIGNATURE_CODES.channelMismatch, 'signature envelope channel does not match the manifest channel');
  }
  const subject = envelope.subject;
  if (!isPlainObject(subject) || typeof subject.manifestSha256 !== 'string' || !SHA256_RE.test(subject.manifestSha256)
    || typeof subject.version !== 'string' || typeof subject.artifactsDigest !== 'string' || !SHA256_RE.test(subject.artifactsDigest)) {
    return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope subject is invalid');
  }
  if (subject.manifestSha256 !== manifestDigest) {
    return fail(UPDATE_SIGNATURE_CODES.manifestMismatch, 'manifest bytes do not match the signed manifest digest');
  }
  if (subject.version !== manifest.version) {
    return fail(UPDATE_SIGNATURE_CODES.manifestMismatch, 'manifest version does not match the signed version');
  }
  if (subject.artifactsDigest !== updateSignatureArtifactsDigest(manifest)) {
    return fail(UPDATE_SIGNATURE_CODES.artifactMismatch, 'manifest artifact metadata does not match the signed artifact digest');
  }
  const issuedAt = canonicalIso(envelope.issuedAt);
  const expiresAt = canonicalIso(envelope.expiresAt);
  const nowMs = now instanceof Date ? now.getTime() : (typeof now === 'number' ? now : Date.parse(now));
  if (issuedAt === null || expiresAt === null) return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope timestamps must be canonical UTC ISO timestamps');
  if (!Number.isFinite(nowMs)) return fail(UPDATE_SIGNATURE_CODES.unavailable, 'signature verification clock is not valid');
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope expiresAt must be after issuedAt');
  if (Date.parse(envelope.issuedAt) > nowMs + UPDATE_SIGNATURE_FUTURE_SKEW_MS) return fail(UPDATE_SIGNATURE_CODES.notYetValid, 'signature envelope issuedAt is in the future');
  if (nowMs >= Date.parse(expiresAt)) return fail(UPDATE_SIGNATURE_CODES.expired, 'signature envelope has expired');
  const trust = trusted.get(envelope.keyId);
  if (!trust) return fail(UPDATE_SIGNATURE_CODES.unknownSigner, 'signature key is not in the trusted update key registry');
  if (trust.signerId !== envelope.signer.id || trust.teamId !== envelope.signer.teamId) {
    return fail(UPDATE_SIGNATURE_CODES.unknownSigner, 'signer identity does not match the trusted key binding');
  }
  if (typeof envelope.signature !== 'string' || envelope.signature.length === 0 || envelope.signature.length > 1024) {
    return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature envelope has no signature bytes');
  }
  let signatureBytes;
  try { signatureBytes = Buffer.from(envelope.signature, 'base64'); } catch { return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature is not valid base64'); }
  if (signatureBytes.length !== 64 || signatureBytes.toString('base64') !== envelope.signature) {
    return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature must be a 64-byte Ed25519 signature in canonical base64');
  }
  let payload;
  try { payload = updateSignaturePayload({ manifest, manifestDigest, envelope }); } catch { return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature payload could not be built'); }
  let verified = false;
  try { verified = cryptoVerify(null, payload, trust.publicKey, signatureBytes); } catch { verified = false; }
  if (!verified) return fail(UPDATE_SIGNATURE_CODES.invalid, 'signature does not verify for the trusted update key');
  return {
    ok: true,
    manifestDigest,
    signer: { keyId: trust.keyId, signerId: trust.signerId, teamId: trust.teamId },
    issuedAt,
    expiresAt,
  };
}
