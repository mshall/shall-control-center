// V7.1 P0-12 (SW-484) — route-level fail-closed signing/provenance gate for
// the owner update API.
//
// W378-G2: the safe content updater stages and applies a candidate whose bytes
// only match a plain manifest. This module is the read-only gate the runtime
// calls BEFORE any engine call (before lock/audit/consent/staging/backup/app
// writes) for the candidate-mutating routes:
//
//   POST /api/v1/updates/check    -> verifySource
//   POST /api/v1/updates/preview  -> verifyPreview
//   POST /api/v1/updates/apply    -> verifyApply
//
// Trust is injected through createApp({ updateSigningTrust: { trustedKeys, now } }).
// There is NO bundled key and no default trust: a missing/invalid registry
// answers 503 update_signing_unavailable before any engine work. `trustedKeys`
// entries are { keyId, publicKey, signerId, teamId } and pin the signer/team
// identity carried by the detached envelope.
//
// The gate only reads files (lstat/realpath/readFileSync/readdirSync). It never
// writes, never starts a child process and never performs network I/O.
// `scripts/shall-updates.mjs` still owns the actual staging/apply transaction,
// and its own content-hash checks remain the last line of defence.

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import {
  UPDATE_LIMITS, isSafeRelativePath, makeCandidateId, validateInstallState, validateUpdateManifest,
} from '../../../packages/shall-product/src/updatePolicy.js';
import {
  UPDATE_SIGNATURE_CODES, UPDATE_SIGNATURE_FILENAME, UPDATE_SIGNATURE_MAX_BYTES,
  normalizeUpdateSigningTrust, verifyUpdateSignatureEnvelope,
} from '../../../packages/shall-product/src/updateSigning.js';

// SW-565 — one-shot evidence that a configured gate has just evaluated a
// candidate for the CLI/direct engine.
//
// The owner routes verify with a gate built from the injected
// updateSigningTrust and then call the engine (scripts/shall-updates.mjs)
// without passing trust again. To make that boundary gated without editing
// app.js, every successful verify call leaves a one-shot receipt holding the
// SAME gate instance (it is NOT a trust store and has no env/default). The
// engine can take that receipt once, re-run the gate itself, and then the
// receipt is gone. A direct engine call with no injected trust and no fresh
// receipt fails closed (`update_signing_unavailable`).
let engineSigningGateReceipt = null;

export function takeUpdateEngineSigningGate(kind) {
  const receipt = engineSigningGateReceipt;
  engineSigningGateReceipt = null;
  if (!receipt || receipt.kind !== kind) return null;
  return receipt.gate;
}

export function clearUpdateEngineSigningGateReceipt() {
  engineSigningGateReceipt = null;
}

const noteEngineSigningGate = (kind, gate) => {
  engineSigningGateReceipt = { kind, gate };
};

const CANDIDATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,100}$/;
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

const unavailable = (detail) => ({
  ok: false,
  status: 503,
  code: UPDATE_SIGNATURE_CODES.unavailable,
  message: detail
    ? `update signing trust is not configured or invalid (${detail}); inject trusted update keys before updating`
    : 'no trusted update signing key is configured; inject trusted update keys before updating',
});
const refusal = (code, message, extra = {}) => ({ ok: false, status: 200, code, message, ...extra });

function readFileEntry(file, maxBytes) {
  let stat;
  try { stat = lstatSync(file); } catch { return { ok: false, missing: true }; }
  if (!stat.isFile() || stat.isSymbolicLink()) return { ok: false, invalid: true };
  if (stat.size > maxBytes) return { ok: false, tooLarge: true };
  try { return { ok: true, bytes: readFileSync(file) }; } catch { return { ok: false, invalid: true }; }
}

function readInstallState(root) {
  const file = join(root, 'state', 'install.json');
  const entry = readFileEntry(file, 256 * 1024);
  if (!entry.ok) {
    if (entry.missing) return refusal('not_initialized', `install root has no state/install.json: ${root}; run init first`);
    return refusal('state_corrupt', 'install state must be a readable regular file');
  }
  let raw;
  try { raw = JSON.parse(entry.bytes.toString('utf8')); } catch { return refusal('state_corrupt', 'install state is not valid JSON'); }
  const check = validateInstallState(raw);
  if (!check.ok) return refusal(check.errors[0]?.code ?? 'state_corrupt', check.errors[0]?.message ?? 'install state is invalid');
  return { ok: true, install: raw };
}

function readCandidate(dir, { expectedChannel, candidateId, trustedKeys, nowMs } = {}) {
  let dirReal;
  try {
    dirReal = realpathSync(dir);
    if (!lstatSync(dirReal).isDirectory()) return refusal('candidate_not_found', 'candidate path is not a directory');
  } catch { return refusal('candidate_not_found', 'candidate directory does not exist'); }

  const manifestEntry = readFileEntry(join(dirReal, 'manifest.json'), UPDATE_LIMITS.manifestBytes);
  if (!manifestEntry.ok) {
    if (manifestEntry.tooLarge) return refusal('manifest_too_large', `manifest.json exceeds ${UPDATE_LIMITS.manifestBytes} bytes`);
    return manifestEntry.missing
      ? refusal('manifest_missing', 'candidate source has no manifest.json')
      : refusal('manifest_invalid', 'manifest.json must be a regular file inside the candidate');
  }
  let manifest;
  try { manifest = JSON.parse(manifestEntry.bytes.toString('utf8')); } catch {
    return refusal('manifest_invalid_json', 'manifest.json is not valid JSON');
  }
  const validation = validateUpdateManifest(manifest);
  if (!validation.ok) {
    return refusal(validation.errors[0]?.code ?? 'manifest_schema_invalid', validation.errors[0]?.message ?? 'manifest is invalid', { integrity: true });
  }
  if (expectedChannel !== undefined && manifest.channel !== expectedChannel) {
    return refusal('channel_mismatch', `candidate is on channel "${manifest.channel}" but this installation follows "${expectedChannel}"`);
  }
  const manifestDigest = sha256Hex(manifestEntry.bytes);
  if (candidateId !== undefined && makeCandidateId(manifest.version, manifestDigest) !== candidateId) {
    return refusal('candidate_id_mismatch', 'candidate id no longer matches its manifest digest', { integrity: true });
  }

  for (const artifact of manifest.artifacts) {
    if (!isSafeRelativePath(artifact.path)) return refusal('unsafe_artifact_path', `unsafe artifact path: ${artifact.path}`, { integrity: true });
    let real;
    try { real = realpathSync(join(dirReal, ...artifact.path.split('/'))); } catch {
      return refusal('artifact_missing', `artifact ${artifact.path} is missing`, { integrity: true });
    }
    if (!real.startsWith(dirReal + sep)) return refusal('unsafe_artifact_path', `artifact ${artifact.path} resolves outside its directory`, { integrity: true });
    let stat;
    try { stat = lstatSync(real); } catch { return refusal('artifact_missing', `artifact ${artifact.path} is missing`, { integrity: true }); }
    if (!stat.isFile()) return refusal('artifact_not_regular_file', `artifact ${artifact.path} is not a regular file`, { integrity: true });
    if ((stat.mode & 0o111) !== 0) return refusal('artifact_executable', `artifact ${artifact.path} carries executable permission bits; payloads are content files only`, { integrity: true });
    if (stat.size !== artifact.bytes) return refusal('artifact_size_mismatch', `artifact ${artifact.path} is ${stat.size} bytes, manifest says ${artifact.bytes}`, { integrity: true });
    const bytes = readFileSync(real);
    if (sha256Hex(bytes) !== artifact.sha256) return refusal('artifact_sha256_mismatch', `artifact ${artifact.path} does not match its manifest sha256`, { integrity: true });
  }

  const signatureEntry = readFileEntry(join(dirReal, UPDATE_SIGNATURE_FILENAME), UPDATE_SIGNATURE_MAX_BYTES);
  if (!signatureEntry.ok) {
    return signatureEntry.missing
      ? refusal(UPDATE_SIGNATURE_CODES.missing, 'candidate has no detached manifest.sig.json; unsigned updates are refused')
      : refusal(UPDATE_SIGNATURE_CODES.invalid, 'manifest.sig.json must be a regular file inside the candidate');
  }
  let envelope;
  try { envelope = JSON.parse(signatureEntry.bytes.toString('utf8')); } catch {
    return refusal(UPDATE_SIGNATURE_CODES.invalid, 'manifest.sig.json is not valid JSON');
  }
  const verdict = verifyUpdateSignatureEnvelope({
    manifest, manifestBytes: manifestEntry.bytes, envelope, trustedKeys, now: nowMs,
  });
  if (!verdict.ok) {
    const integrity = verdict.code === UPDATE_SIGNATURE_CODES.manifestMismatch
      || verdict.code === UPDATE_SIGNATURE_CODES.artifactMismatch;
    return refusal(verdict.code, verdict.message, integrity ? { integrity: true } : {});
  }
  return {
    ok: true, manifest, manifestDigest, signer: verdict.signer,
    issuedAt: verdict.issuedAt, expiresAt: verdict.expiresAt,
  };
}

export function createUpdateSigningGate(config = null) {
  let trustedKeys = new Map();
  let configError = null;
  try { trustedKeys = normalizeUpdateSigningTrust(config?.trustedKeys); } catch (error) { configError = error?.message ?? 'invalid trust registry'; }
  const configured = configError === null && trustedKeys.size > 0;
  const nowFn = typeof config?.now === 'function' ? config.now : () => new Date();
  const nowMs = () => {
    const value = nowFn();
    const ms = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : Date.parse(value));
    return Number.isFinite(ms) ? ms : NaN;
  };
  const clockNow = () => {
    const ms = nowMs();
    return Number.isFinite(ms) ? ms : null;
  };
  const stagedDir = (root, install, candidateId) => join(root, 'state', 'candidates', install.channel, candidateId);

  /** Check: verify the local candidate source before checkForUpdate stages anything. */
  const verifySource = ({ root, source } = {}) => {
    if (!configured) return unavailable(configError);
    const installResult = readInstallState(root);
    if (!installResult.ok) return installResult;
    const ms = clockNow();
    if (ms === null) return unavailable('clock');
    const candidate = readCandidate(source, {
      expectedChannel: installResult.install.channel, trustedKeys, nowMs: ms,
    });
    if (!candidate.ok) return candidate;
    return {
      ok: true,
      candidateId: makeCandidateId(candidate.manifest.version, candidate.manifestDigest),
      manifestDigest: candidate.manifestDigest,
      channel: candidate.manifest.channel,
      signer: candidate.signer,
    };
  };

  /** Preview: verify the staged candidate before previewUpdate removes a consent / writes audit. */
  const verifyPreview = ({ root, candidateId } = {}) => {
    if (!configured) return unavailable(configError);
    const installResult = readInstallState(root);
    if (!installResult.ok) return installResult;
    const install = installResult.install;
    let id = candidateId;
    if (id === undefined) {
      let names = [];
      try {
        names = readdirSync(join(root, 'state', 'candidates', install.channel), { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && CANDIDATE_ID_RE.test(entry.name))
          .map((entry) => entry.name).sort();
      } catch { names = []; }
      if (names.length === 0) return refusal('no_staged_candidate', `no staged candidate on channel "${install.channel}"; run check first`);
      if (names.length > 1) return refusal('candidate_ambiguous', `multiple staged candidates on channel "${install.channel}"; pass a candidateId`, { candidates: names });
      id = names[0];
    } else if (typeof id !== 'string' || !CANDIDATE_ID_RE.test(id)) {
      return refusal('candidate_not_found', 'invalid candidate id');
    }
    let stat;
    try { stat = lstatSync(stagedDir(root, install, id)); } catch { return refusal('candidate_not_found', `no staged candidate "${id}" on channel "${install.channel}"`); }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return refusal('candidate_not_found', `no staged candidate "${id}" on channel "${install.channel}"`);
    const ms = clockNow();
    if (ms === null) return unavailable('clock');
    const candidate = readCandidate(stagedDir(root, install, id), {
      expectedChannel: install.channel, candidateId: id, trustedKeys, nowMs: ms,
    });
    if (!candidate.ok) return candidate;
    return {
      ok: true, candidateId: id, manifestDigest: candidate.manifestDigest,
      channel: install.channel, version: candidate.manifest.version, signer: candidate.signer,
    };
  };

  /**
   * Apply: verify the consented staged candidate before applyUpdate consumes
   * the token. When there is no readable pending consent (or the supplied
   * candidateId does not match it) the gate defers to the engine's own
   * consent refusal (consent_required / consent_invalid), which still fails
   * closed and writes/installs nothing.
   */
  const verifyApply = ({ root, candidateId } = {}) => {
    if (!configured) return unavailable(configError);
    const consentEntry = readFileEntry(join(root, 'state', 'pending-consent.json'), 256 * 1024);
    if (!consentEntry.ok) return { ok: true, skipped: true };
    let pending;
    try { pending = JSON.parse(consentEntry.bytes.toString('utf8')); } catch { return { ok: true, skipped: true }; }
    if (!pending || pending.schema !== 'shall-update-consent' || pending.schemaVersion !== 1 || typeof pending.candidateId !== 'string') {
      return { ok: true, skipped: true };
    }
    if (candidateId !== undefined && candidateId !== pending.candidateId) return { ok: true, skipped: true };
    const installResult = readInstallState(root);
    if (!installResult.ok) return installResult;
    const install = installResult.install;
    const id = pending.candidateId;
    if (!CANDIDATE_ID_RE.test(id)) return refusal('consent_invalid', 'the pending consent names an invalid candidate');
    let stat;
    try { stat = lstatSync(stagedDir(root, install, id)); } catch { return refusal('candidate_not_found', `no staged candidate "${id}" on channel "${install.channel}"`); }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return refusal('candidate_not_found', `no staged candidate "${id}" on channel "${install.channel}"`);
    const ms = clockNow();
    if (ms === null) return unavailable('clock');
    const candidate = readCandidate(stagedDir(root, install, id), {
      expectedChannel: install.channel, candidateId: id, trustedKeys, nowMs: ms,
    });
    if (!candidate.ok) return candidate;
    return {
      ok: true, candidateId: id, manifestDigest: candidate.manifestDigest,
      channel: install.channel, version: candidate.manifest.version, signer: candidate.signer,
    };
  };

  const gate = {
    get available() { return configured; },
    verifySource(args = {}) {
      const result = verifySource(args);
      if (result.ok) noteEngineSigningGate('check', gate);
      return result;
    },
    verifyPreview(args = {}) {
      const result = verifyPreview(args);
      if (result.ok) noteEngineSigningGate('preview', gate);
      return result;
    },
    verifyApply(args = {}) {
      const result = verifyApply(args);
      if (result.ok) noteEngineSigningGate('apply', gate);
      return result;
    },
  };
  return gate;
}
