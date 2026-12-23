// V7.1 P0-10 / G1 — read-only release-provenance observation adapter.
//
// Maps ONLY observable runtime/package facts into the caller-attestation
// input of packages/shall-product/src/releaseProvenance.js. The pure evaluator
// remains the single owner of status / check / remedy decisions; this module
// owns file reads (fixed paths below a runtime root) and the whitelist mapping
// from route payloads + package metadata into candidate records.
//
// What is actually observed:
//   - the runtime root's package.json version and scripts/shall.mjs VERSION
//     semver literal;
//   - packaged help metadata via helpPackagedProvenance.js (its own source /
//     bundle byte + hash checks) and the packaging layout's package-info.json;
//   - an optional package-manifest.json (bytes SHA-256 + whitelisted claims);
//   - a server-owned runtime-build-info.json (or the trusted createApp
//     runtimeBuildInfo option): version/build/commit/channel/artifactSha256 /
//     packageManifestSha256/buildTime and optional channel placement only;
//   - caller-supplied GET /api/v1/health, /api/v1/runtime/diagnostics and
//     /api/v1/v7/readiness payloads (whitelisted fields only);
//   - caller-supplied /api/v1/updates/status and backup receipts, reported as
//     facts only (never turned into candidate identity or a test receipt);
//   - explicit channel settings, executable path and artifact hash if given.
//
// What is NEVER invented:
//   - build / commit / channel / artifact hash / manifest hash / signing
//     kind / Developer ID / notarization / signature verification are present
//     only when the package metadata or a caller attestation actually carries
//     them. Otherwise they are omitted and the evaluator reports Unknown
//     (candidate_incomplete, signing_state_unknown, ...);
//   - available / tested records and a test receipt are never inferred from
//     update status, backup receipts, health or the package-manifest;
//   - a source checkout has no installed packaged candidate: it is reported as
//     runtimeKind 'source-checkout' and maps to Unknown/Blocked, never Verified.
//
// Read-only: readFileSync only; no writes, no network, no child processes, no
// SQLite, no process/signal inspection, no codesign/notarytool/Gatekeeper,
// no git, no ambient clock. Freshness comes from the caller's injected `now`.
//
// The adapter is NOT wired into app.js, any HTTP route, UI or schema by this
// slice. Integration steps for G1 live in
// docs/implementation/workstreams/v7-p010-release-provenance-adapter.md.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateReleaseProvenance,
  RELEASE_PROVENANCE_STATUSES,
} from '../../../packages/shall-product/src/releaseProvenance.js';
import { inspectHelpPackagingProvenance } from './helpPackagedProvenance.js';
import { observeRuntimeBuildInfo } from './runtimeBuildInfo.js';

export const RELEASE_PROVENANCE_ADAPTER_SCHEMA = 'shall.releaseProvenanceAdapter.v1';
export const RELEASE_PROVENANCE_ADAPTER_VERSION = 1;
export const RELEASE_PROVENANCE_ADAPTER_OBSERVATIONS_SCHEMA = 'shall.releaseProvenanceAdapter.observations.v1';
export const RELEASE_PROVENANCE_ADAPTER_RUNTIME_KINDS = Object.freeze([
  'packaged', 'unverified-package', 'source-checkout',
]);

/** Default runtime root: three levels above this module
 *  (repo checkout root, or <app>/Contents/Resources/runtime when packaged). */
export const RELEASE_PROVENANCE_ADAPTER_DEFAULT_RUNTIME_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..',
);

export const RELEASE_PROVENANCE_ADAPTER_HELP_METADATA_RELATIVE_PATH = 'help/help-package.json';
export const RELEASE_PROVENANCE_ADAPTER_PACKAGE_MANIFEST_RELATIVE_PATH = 'package-manifest.json';

/** Candidate identity fields the evaluator completes before Verified. */
export const RELEASE_PROVENANCE_ADAPTER_IDENTITY_FIELDS = Object.freeze([
  'version', 'build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256',
  'databaseMigrationVersion', 'effectiveFlags', 'signing',
]);

/** Candidate fields the adapter will copy from caller attestations. */
export const RELEASE_PROVENANCE_ADAPTER_CANDIDATE_FIELDS = Object.freeze([
  'version', 'build', 'commit', 'channel', 'artifactSha256', 'packageManifest',
  'packageManifestSha256', 'databaseMigrationVersion', 'databaseMigrationCount', 'effectiveFlags', 'signing',
  'bundleId', 'profileName', 'port', 'executablePath', 'observedAt', 'builtAt',
  'source', 'expectedDatabaseMigrationVersion',
]);

export const RELEASE_PROVENANCE_ADAPTER_LIMITATIONS = Object.freeze([
  'Read-only collector: it reads a small, fixed set of files under the runtime root (package.json, scripts/shall.mjs, help metadata/source/bundle, an optional server-owned runtime-build-info.json and an explicitly supplied package-info/package-manifest path) and maps caller-supplied route payloads. It performs no writes, network requests, process inspection, git/codesign/notarytool/Gatekeeper calls, migrations or updates.',
  'A source checkout has no installed packaged candidate: it is reported as runtimeKind source-checkout. Missing build/commit/channel/artifact/manifest/signing values stay missing and the evaluator reports Unknown or Blocked, never Verified.',
  'Verified packaged help metadata proves only that help/help-package.json agrees with the source and bundle bytes under the runtime root. It is an integrity check (same filesystem, not signed), not a signature, notarization, install or release approval.',
  'Build, commit, channel placement, signing kind, Developer ID, notarization and signature-verification claims come only from the observed runtime-build-info.json (or trusted createApp option), package-info.json / package-manifest.json bytes or explicit caller attestations. teamIdentifier/signerId are copied verbatim from those caller-supplied facts; the adapter does not run codesign, notarytool or Gatekeeper and performs no certificate identity check. A runtime build info is an observation claim, not a signature or install proof.',
  'packageManifestSha256 is the SHA-256 of the package-manifest.json bytes actually read, or the server-owned build-info claim when no manifest file was read. artifactSha256 is mapped only when an explicit artifact hash is supplied, the server-owned build info declares it, or the package manifest declares dmg.sha256; the adapter does not hash an installed app tree or re-hash a DMG.',
  'available and tested records and the test receipt are never inferred from update status, backup receipts, health, diagnostics or package metadata. They must be explicitly supplied as caller attestations; otherwise they remain missing and the evaluator cannot report Verified.',
  'Update status, update backup receipts and staged-candidate counts describe the managed content-update install. They are reported as facts only and never become installed/running/available/tested identity or a test receipt.',
  'No ambient clock: observations are stamped from the injected now/capturedAt, and evaluator freshness uses the caller-supplied now. Stale observations stay stale and become Unknown.',
  'Output is content-free: only whitelisted scalar/enum fields and a short set of enumerable codes are copied; raw payloads, summaries, messages, logs, dataDir paths and arbitrary object keys are dropped.',
  'No release is qualified by this adapter. It does not close G1 on its own (no route/UI wiring) or G2 (no update signing gate). G3 signer/team identity is caller-attested text compared for consistency and against an optional caller-supplied trusted allowlist only; there is no certificate chain, revocation, Authenticode or codesign verification. The pure evaluator models stable|beta|development channel plans from caller attestations; the adapter observes build/commit/channel/artifact identity ONLY from a server-owned runtime build info (fixed file or trusted createApp option) and never verifies the artifact bytes, signing or install, so W378-G4 remains open. A missing build info leaves those fields Unknown.',
]);

export const RELEASE_PROVENANCE_ADAPTER_ERROR_CODES = Object.freeze([
  'release_provenance_adapter/invalid_options',
  'release_provenance_adapter/invalid_now',
  'release_provenance_adapter/invalid_observations',
]);

export class ReleaseProvenanceAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'ReleaseProvenanceAdapterError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const HEX40 = /^[0-9a-f]{40}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
const ZONE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_FLAGS = 200;
const MAX_RECEIPTS = 20;
const MAX_LIST = 50;

function fail(code, message) {
  throw new ReleaseProvenanceAdapterError(code, message);
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function bool(value) {
  return typeof value === 'boolean' ? value : null;
}

const SIGNING_IDENTITY_FIELDS = Object.freeze(['teamIdentifier', 'signerId']);

function normalisedInconsistentFields(value) {
  if (!Array.isArray(value)) return [];
  const fields = [];
  for (const field of value) {
    if (SIGNING_IDENTITY_FIELDS.includes(field) && !fields.includes(field)) fields.push(field);
  }
  return fields;
}

function inconsistentFieldsOf(value) {
  const fields = normalisedInconsistentFields(value);
  return fields.length > 0 ? fields : [...SIGNING_IDENTITY_FIELDS];
}

// Read every documented alias in ONE source and report a contradiction rather
// than collapsing to the first non-empty one. A non-string, empty, over-long or
// conflicting value returns no guessed identity and marks the field
// inconsistent so the evaluator can return Mismatched (never Verified).
function readSigningIdentity(raw) {
  if (!isRecord(raw)) {
    return { teamIdentifier: null, signerId: null, inconsistent: false, inconsistentFields: [] };
  }
  const signing = isRecord(raw.signing) ? raw.signing : null;
  const signer = signing && isRecord(signing.signer) ? signing.signer : null;
  const rawSigner = isRecord(raw.signer) ? raw.signer : null;

  const read = (...values) => {
    const seen = [];
    let malformed = false;
    for (const value of values) {
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') {
        malformed = true;
        continue;
      }
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > 128) {
        malformed = true;
        continue;
      }
      if (!seen.includes(trimmed)) seen.push(trimmed);
    }
    if (malformed || seen.length > 1) return { value: null, inconsistent: true };
    return { value: seen.length === 1 ? seen[0] : null, inconsistent: false };
  };

  const team = read(
    signing?.teamIdentifier, signing?.teamID, signing?.teamId, signing?.signingTeamIdentifier,
    signer?.teamIdentifier, signer?.teamID, signer?.teamId,
    raw.teamIdentifier, raw.teamID, raw.teamId, raw.signingTeamIdentifier,
    rawSigner?.teamIdentifier, rawSigner?.teamID, rawSigner?.teamId,
  );
  const signerIdentity = read(
    signing?.signerId, signing?.signerID, signing?.signerIdentifier,
    signer?.id, signer?.signerId,
    raw.signerId, raw.signerID, raw.signerIdentifier,
    rawSigner?.id, rawSigner?.signerId,
  );
  const inconsistentFields = [];
  if (team.inconsistent) inconsistentFields.push('teamIdentifier');
  if (signerIdentity.inconsistent) inconsistentFields.push('signerId');
  return {
    teamIdentifier: team.value,
    signerId: signerIdentity.value,
    inconsistent: inconsistentFields.length > 0,
    inconsistentFields,
  };
}

function int(value) {
  if (Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function buildValue(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Number.isInteger(value)) return String(value);
  return null;
}

function normaliseCommit(value) {
  const t = text(value);
  return t !== null && HEX40.test(t) ? t.toLowerCase() : null;
}

function normaliseSha256(value) {
  const t = text(value);
  return t !== null && HEX64.test(t) ? t.toLowerCase() : null;
}

function toTimeMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && ZONE_ISO.test(value.trim())) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isoMs(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function isoOrNull(value) {
  return isoMs(toTimeMs(value));
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sortedKeys(value) {
  return Object.keys(value).sort();
}

function stringsOf(value, limit = MAX_LIST) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => typeof entry === 'string' && entry.length <= 120).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Whitelist normalisers (each returns a NEW plain object; never the input)
// ---------------------------------------------------------------------------

function normaliseEffectiveFlags(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  for (const key of sortedKeys(raw)) {
    if (key.length === 0 || key.length > 80) continue;
    if (Object.keys(out).length >= MAX_FLAGS) break;
    out[key] = typeof raw[key] === 'boolean' ? raw[key] : null;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Canonical compact signing shape used by releaseProvenance.normalizeSigning. */
function normaliseSigning(raw) {
  if (!isRecord(raw)) return null;
  const source = isRecord(raw.signing) ? raw.signing : null;
  const fromString = typeof raw.signing === 'string' ? raw.signing : null;
  const kind = text(
    source?.kind ?? source?.mode ?? source?.signing ?? source?.state
    ?? fromString,
  );
  const developerId = bool(source?.developerId ?? source?.developerID ?? raw.developerId);
  const notarized = bool(source?.notarized ?? source?.notarization ?? raw.notarized);
  const verified = bool(
    source?.signatureVerified ?? source?.codesignVerified ?? source?.verified ?? source?.valid
    ?? raw.signatureVerified ?? raw.codesignVerified ?? raw.signingVerified ?? raw.verified,
  );
  const identity = readSigningIdentity(raw);
  const inheritedInconsistent = source?.inconsistent === true || raw.identityInconsistent === true;
  const inconsistent = identity.inconsistent || inheritedInconsistent;
  const inconsistentFields = inconsistent
    ? [...new Set([
      ...identity.inconsistentFields,
      ...(inheritedInconsistent
        ? inconsistentFieldsOf(source?.inconsistentFields ?? raw.identityInconsistentFields)
        : []),
    ])]
    : [];
  if (kind === null && developerId === null && notarized === null && verified === null
    && identity.teamIdentifier === null && identity.signerId === null && !inconsistent) return null;
  const out = { kind, developerId, notarized, verified };
  if (identity.teamIdentifier !== null) out.teamIdentifier = identity.teamIdentifier;
  if (identity.signerId !== null) out.signerId = identity.signerId;
  if (inconsistent) {
    out.inconsistent = true;
    out.inconsistentFields = inconsistentFields;
  }
  return out;
}

function normaliseSource(raw) {
  if (!isRecord(raw)) return null;
  const source = isRecord(raw.source) ? raw.source : null;
  const dirty = bool(source?.dirty ?? source?.trackedDirty ?? raw.sourceDirty ?? raw.sourceTrackedDirty ?? raw.dirty);
  const patched = bool(source?.patched ?? source?.patchApplied ?? raw.sourcePatched ?? raw.patched);
  if (dirty === null && patched === null) return null;
  const out = {};
  if (dirty !== null) out.dirty = dirty;
  if (patched !== null) out.patched = patched;
  return out;
}

// Claim fields a runtime-build-info `packageManifest` may echo (the whitelist
// in runtimeBuildInfo.js). The adapter's manifest projection also carries
// signing/source claims, which a build-info can never carry.
const BUILD_INFO_MANIFEST_CLAIM_FIELDS = Object.freeze([
  'schema', 'version', 'build', 'channel', 'bundleId', 'profileName', 'port',
]);

/** Whitelisted package-manifest claims (no file list, no prose, no paths). */
function normaliseManifestClaims(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  if (Number.isInteger(raw.schema)) out.schema = raw.schema;
  const version = text(raw.version);
  if (version !== null) out.version = version;
  const build = buildValue(raw.build);
  if (build !== null) out.build = build;
  const channel = text(raw.channel);
  if (channel !== null) out.channel = channel;
  const bundleId = text(raw.bundleId);
  if (bundleId !== null) out.bundleId = bundleId;
  const profileName = text(raw.profileName);
  if (profileName !== null) out.profileName = profileName;
  const port = int(raw.port);
  if (port !== null) out.port = port;

  const signing = isRecord(raw.signing) ? raw.signing : null;
  const identity = readSigningIdentity(raw);
  const inheritedInconsistent = signing?.inconsistent === true;
  const inconsistent = identity.inconsistent || inheritedInconsistent;
  const inconsistentFields = inconsistent
    ? [...new Set([
      ...identity.inconsistentFields,
      ...(inheritedInconsistent ? inconsistentFieldsOf(signing?.inconsistentFields) : []),
    ])]
    : [];
  const kind = text(
    signing?.kind ?? signing?.mode ?? signing?.signing
    ?? (typeof raw.signing === 'string' ? raw.signing : null),
  );
  const developerId = bool(signing?.developerId ?? raw.developerId);
  const notarized = bool(signing?.notarized ?? raw.notarized);
  if (kind !== null || developerId !== null || notarized !== null
    || identity.teamIdentifier !== null || identity.signerId !== null || inconsistent) {
    out.signing = {};
    if (kind !== null) out.signing.kind = kind;
    if (developerId !== null) out.signing.developerId = developerId;
    if (notarized !== null) out.signing.notarized = notarized;
    if (identity.teamIdentifier !== null) out.signing.teamIdentifier = identity.teamIdentifier;
    if (identity.signerId !== null) out.signing.signerId = identity.signerId;
    if (inconsistent) {
      out.signing.inconsistent = true;
      out.signing.inconsistentFields = inconsistentFields;
    }
  }

  const source = isRecord(raw.source) ? raw.source : null;
  const commit = normaliseCommit(source?.commit ?? raw.sourceCommit);
  const trackedDirty = bool(source?.trackedDirty ?? source?.dirty ?? raw.sourceTrackedDirty);
  if (commit !== null || trackedDirty !== null) {
    out.source = {};
    if (commit !== null) out.source.commit = commit;
    if (trackedDirty !== null) out.source.trackedDirty = trackedDirty;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalisePackageInfo(raw) {
  if (!isRecord(raw)) return null;
  const signing = typeof raw.signing === 'string'
    ? text(raw.signing)
    : text(raw.signing?.mode ?? raw.signing?.kind ?? raw.signing?.signing);
  const identity = readSigningIdentity(raw);
  const inheritedInconsistent = raw.identityInconsistent === true
    || (isRecord(raw.signing) && raw.signing.inconsistent === true);
  const inconsistent = identity.inconsistent || inheritedInconsistent;
  const inconsistentFields = inconsistent
    ? [...new Set([
      ...identity.inconsistentFields,
      ...(inheritedInconsistent
        ? inconsistentFieldsOf(raw.identityInconsistentFields ?? raw.signing?.inconsistentFields)
        : []),
    ])]
    : [];
  return {
    schema: int(raw.schema),
    product: text(raw.product),
    channel: text(raw.channel),
    appName: text(raw.appName),
    bundleId: text(raw.bundleId),
    version: text(raw.version),
    build: buildValue(raw.build),
    profileName: text(raw.profileName),
    port: int(raw.port),
    sourceCommit: normaliseCommit(raw.sourceCommit),
    sourceBranch: text(raw.sourceBranch),
    sourceTrackedDirty: bool(raw.sourceTrackedDirty),
    staging: bool(raw.staging),
    signing,
    developerId: bool(raw.developerId),
    notarized: bool(raw.notarized),
    codesignVerified: bool(raw.codesignVerified),
    ...(identity.teamIdentifier !== null ? { teamIdentifier: identity.teamIdentifier } : {}),
    ...(identity.signerId !== null ? { signerId: identity.signerId } : {}),
    ...(inconsistent ? { identityInconsistent: true, identityInconsistentFields: inconsistentFields } : {}),
  };
}

function normalisePackageManifest(raw, manifestSha256) {
  if (!isRecord(raw)) return null;
  const signingRaw = isRecord(raw.signing) ? raw.signing : null;
  const identity = readSigningIdentity(raw);
  const inheritedInconsistent = signingRaw?.inconsistent === true;
  const inconsistent = identity.inconsistent || inheritedInconsistent;
  const inconsistentFields = inconsistent
    ? [...new Set([
      ...identity.inconsistentFields,
      ...(inheritedInconsistent ? inconsistentFieldsOf(signingRaw?.inconsistentFields) : []),
    ])]
    : [];
  const signing = (signingRaw || inconsistent) ? {
    kind: text(signingRaw?.mode ?? signingRaw?.kind ?? signingRaw?.signing),
    developerId: bool(signingRaw?.developerId),
    notarized: bool(signingRaw?.notarized),
    ...(identity.teamIdentifier !== null ? { teamIdentifier: identity.teamIdentifier } : {}),
    ...(identity.signerId !== null ? { signerId: identity.signerId } : {}),
    ...(inconsistent ? { inconsistent: true, inconsistentFields } : {}),
  } : null;
  const sourceRaw = isRecord(raw.source) ? raw.source : null;
  const source = sourceRaw ? {
    commit: normaliseCommit(sourceRaw.commit),
    branch: text(sourceRaw.branch),
    trackedDirty: bool(sourceRaw.trackedDirty),
  } : null;
  const verificationRaw = isRecord(raw.verification) ? raw.verification : null;
  const verification = verificationRaw ? {
    codesignVerified: bool(verificationRaw.codesignVerified),
  } : null;
  const dmgRaw = isRecord(raw.dmg) ? raw.dmg : null;
  const dmg = dmgRaw ? {
    file: text(dmgRaw.file),
    sha256: normaliseSha256(dmgRaw.sha256),
    size: int(dmgRaw.size),
  } : null;
  const appRaw = isRecord(raw.app) ? raw.app : null;
  const app = appRaw ? {
    fileCount: int(appRaw.fileCount),
    totalBytes: int(appRaw.totalBytes),
  } : null;
  const helpRaw = isRecord(raw.help) ? raw.help : null;
  const help = helpRaw ? {
    bundleVersion: text(helpRaw.bundleVersion),
    exportDigest: text(helpRaw.exportDigest),
  } : null;
  return {
    schema: Number.isInteger(raw.schema) ? raw.schema : null,
    generator: text(raw.generator),
    generatedAt: isoOrNull(raw.generatedAt),
    channel: text(raw.channel),
    appName: text(raw.appName),
    bundleId: text(raw.bundleId),
    version: text(raw.version),
    build: buildValue(raw.build),
    port: int(raw.port),
    profileName: text(raw.profileName),
    signing,
    stagingOnly: bool(raw.stagingOnly),
    source,
    verification,
    dmg,
    app,
    help,
    sha256: manifestSha256 ?? null,
  };
}

function normaliseHealth(raw) {
  if (!isRecord(raw)) return null;
  return {
    status: text(raw.status),
    app: text(raw.app),
    version: text(raw.version),
    time: isoOrNull(raw.time),
  };
}

function normaliseDiagnostics(raw) {
  if (!isRecord(raw)) return null;
  const checks = Array.isArray(raw.checks) ? raw.checks.filter(isRecord) : [];
  const check = (id) => checks.find((entry) => entry.id === id) ?? null;
  const runtimeVersion = check('runtime_version');
  const database = check('database');
  const bundle = check('bundle');
  const migrationList = Array.isArray(database?.details?.migrations) ? database.details.migrations : null;
  const migrationHead = text(database?.details?.migrationHead)
    ?? (migrationList && typeof migrationList[migrationList.length - 1] === 'string'
      ? text(migrationList[migrationList.length - 1])
      : null);
  return {
    capturedAt: isoOrNull(raw.capturedAt),
    overallStatus: text(raw.overall?.status),
    runtimeVersion: runtimeVersion ? {
      status: text(runtimeVersion.status),
      observedRuntime: text(runtimeVersion.details?.observedRuntime),
      observedPackage: text(runtimeVersion.details?.observedPackage),
    } : null,
    database: database ? {
      status: text(database.status),
      migrations: migrationList ? migrationList.length : int(database.details?.migrations),
      migrationHead,
      ready: bool(database.details?.ready),
    } : null,
    bundle: bundle ? { status: text(bundle.status) } : null,
  };
}

function normaliseReadiness(raw) {
  if (!isRecord(raw)) return null;
  const report = isRecord(raw.readiness) ? raw.readiness : raw;
  const flags = {};
  let count = 0;
  if (Array.isArray(report.provenance)) {
    for (const entry of report.provenance) {
      if (!isRecord(entry)) continue;
      const id = text(entry.id);
      if (id === null || id.length > 80) continue;
      if (count >= MAX_FLAGS) break;
      flags[id] = typeof entry.effectiveValue === 'boolean' ? entry.effectiveValue : null;
      count += 1;
    }
  } else if (isRecord(report.statusByFlag)) {
    for (const id of sortedKeys(report.statusByFlag)) {
      if (id.length === 0 || id.length > 80) continue;
      if (count >= MAX_FLAGS) break;
      const value = report.statusByFlag[id];
      flags[id] = value === 'Enabled' ? true : value === 'Disabled' ? false : null;
      count += 1;
    }
  }
  return { evaluatedAt: isoOrNull(report.evaluatedAt), flags };
}

function normaliseUpdateStatus(raw) {
  if (!isRecord(raw)) return null;
  if (raw.ok !== true) return { ok: false, code: text(raw.code) };
  const staged = isRecord(raw.stagedCandidates) ? raw.stagedCandidates : null;
  let stagedCount = null;
  if (staged) {
    stagedCount = 0;
    for (const key of sortedKeys(staged)) {
      if (Array.isArray(staged[key])) stagedCount += Math.min(staged[key].length, MAX_LIST);
    }
  }
  return {
    ok: true,
    version: text(raw.version),
    channel: text(raw.channel),
    dataSchemaVersion: int(raw.dataSchemaVersion),
    revision: int(raw.revision),
    backupId: text(raw.backupId),
    previousVersion: text(raw.previousVersion),
    installedAt: isoOrNull(raw.installedAt),
    autoInstall: bool(raw.autoInstall),
    pendingConsent: bool(raw.pendingConsent),
    backupCount: Array.isArray(raw.backups) ? Math.min(raw.backups.length, MAX_LIST) : null,
    stagedCandidateCount: stagedCount,
    appBundleSafetyCode: text(raw.appBundleSafety?.code),
  };
}

function normaliseBackupReceipt(raw) {
  if (!isRecord(raw)) return null;
  const bytes = isRecord(raw.bytes) ? raw.bytes : null;
  return {
    schema: text(raw.schema),
    backupId: text(raw.backupId),
    createdAt: isoOrNull(raw.createdAt),
    fromVersion: text(raw.fromVersion),
    fromChannel: text(raw.fromChannel),
    dataSchemaVersion: int(raw.dataSchemaVersion),
    candidateId: text(raw.candidateId),
    toVersion: text(raw.toVersion),
    appBytes: bytes ? int(bytes.app) : null,
    dataBytes: bytes ? int(bytes.data) : null,
    verified: bool(raw.verified),
  };
}

function normaliseBackupReceipts(raw) {
  const list = Array.isArray(raw) ? raw : (isRecord(raw) ? [raw] : []);
  const out = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const receipt = normaliseBackupReceipt(entry);
    if (receipt) out.push(receipt);
    if (out.length >= MAX_RECEIPTS) break;
  }
  return out;
}

function normaliseChannelSettings(raw) {
  if (!isRecord(raw)) return null;
  const out = {
    channel: text(raw.channel),
    appName: text(raw.appName),
    bundleId: text(raw.bundleId),
    profileName: text(raw.profileName),
    port: int(raw.port),
  };
  if (out.channel === null && out.appName === null && out.bundleId === null
    && out.profileName === null && out.port === null) return null;
  return out;
}

function sanitizeCandidatePartial(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  const version = text(raw.version);
  if (version !== null) out.version = version;
  const build = buildValue(raw.build);
  if (build !== null) out.build = build;
  const commit = normaliseCommit(raw.commit);
  if (commit !== null) out.commit = commit;
  const channel = text(raw.channel);
  if (channel !== null) out.channel = channel;
  const artifactSha256 = normaliseSha256(raw.artifactSha256);
  if (artifactSha256 !== null) out.artifactSha256 = artifactSha256;
  const claims = normaliseManifestClaims(raw.packageManifest);
  if (claims !== null) out.packageManifest = claims;
  const manifestSha256 = normaliseSha256(raw.packageManifestSha256);
  if (manifestSha256 !== null) out.packageManifestSha256 = manifestSha256;
  if (typeof raw.databaseMigrationVersion === 'string' && raw.databaseMigrationVersion.trim()) {
    out.databaseMigrationVersion = raw.databaseMigrationVersion.trim();
  } else if (Number.isInteger(raw.databaseMigrationVersion)) {
    out.databaseMigrationVersion = String(raw.databaseMigrationVersion);
  }
  const migrationCount = int(raw.databaseMigrationCount);
  if (migrationCount !== null && migrationCount >= 0) out.databaseMigrationCount = migrationCount;
  const flags = normaliseEffectiveFlags(raw.effectiveFlags);
  if (flags !== null) out.effectiveFlags = flags;
  const signing = normaliseSigning(raw);
  if (signing !== null) out.signing = signing;
  const source = normaliseSource(raw);
  if (source !== null) out.source = source;
  const bundleId = text(raw.bundleId);
  if (bundleId !== null) out.bundleId = bundleId;
  const profileName = text(raw.profileName);
  if (profileName !== null) out.profileName = profileName;
  const port = int(raw.port);
  if (port !== null) out.port = port;
  const executablePath = text(raw.executablePath);
  if (executablePath !== null) out.executablePath = executablePath;
  const observedAt = text(raw.observedAt);
  if (observedAt !== null) out.observedAt = observedAt;
  const builtAt = text(raw.builtAt);
  if (builtAt !== null) out.builtAt = builtAt;
  if (raw.expectedDatabaseMigrationVersion !== undefined && raw.expectedDatabaseMigrationVersion !== null) {
    const expected = buildValue(raw.expectedDatabaseMigrationVersion);
    if (expected !== null) out.expectedDatabaseMigrationVersion = expected;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeTestReceipt(raw) {
  if (!isRecord(raw)) return null;
  const candidate = sanitizeCandidatePartial(raw.candidate);
  const out = {
    id: text(raw.id),
    testedAt: text(raw.testedAt),
    outcome: text(raw.outcome),
  };
  if (candidate !== null) out.candidate = candidate;
  return out;
}

function sanitizeDockPin(raw) {
  if (!isRecord(raw)) return null;
  const out = {
    pinnedExecutablePath: text(raw.pinnedExecutablePath ?? raw.executablePath),
    pinnedBundleId: text(raw.pinnedBundleId ?? raw.bundleId),
  };
  if (out.pinnedExecutablePath === null && out.pinnedBundleId === null) return null;
  return out;
}

function normaliseAttestations(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  for (const role of ['installed', 'running', 'available', 'tested']) {
    const candidate = sanitizeCandidatePartial(raw[role]);
    if (candidate !== null) out[role] = candidate;
  }
  const receipt = sanitizeTestReceipt(raw.testReceipt);
  if (receipt !== null) out.testReceipt = receipt;
  const dockPin = sanitizeDockPin(raw.dockPin);
  if (dockPin !== null) out.dockPin = dockPin;
  return Object.keys(out).length > 0 ? out : null;
}

// ---------------------------------------------------------------------------
// Read-only collection
// ---------------------------------------------------------------------------

function readFileBytes(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  try {
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

function readJsonFile(filePath) {
  const bytes = readFileBytes(filePath);
  if (bytes === null) return { present: false, bytes: null, sha256: null, value: null };
  let value = null;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    value = null;
  }
  return { present: true, bytes, sha256: sha256Hex(bytes), value };
}

function readCliVersion(runtimeRoot) {
  const bytes = readFileBytes(path.join(runtimeRoot, 'scripts', 'shall.mjs'));
  if (bytes === null) return { present: false, version: null };
  const source = bytes.toString('utf8');
  const match = /export\s+const\s+VERSION\s*=\s*['"]([^'"]+)['"]/.exec(source);
  return { present: true, version: match ? match[1].trim() : null };
}

function readPackagedInfoDir(runtimeRoot) {
  // The macOS packaging layout is <app>/Contents/Resources/runtime with
  // <app>/Contents/Resources/package-info.json. A source checkout must never
  // pick up an unrelated ancestor file.
  if (path.basename(runtimeRoot) !== 'runtime') return null;
  const resourcesDir = path.dirname(runtimeRoot);
  if (path.basename(resourcesDir) !== 'Resources') return null;
  return resourcesDir;
}

/**
 * Collect whitelisted observations from the runtime root and caller-supplied
 * route payloads. `now` is the injected clock (ms/Date/zone ISO) and is the
 * only observation timestamp source — no wall-clock fallback exists.
 */
export function collectReleaseProvenanceObservations(options = {}) {
  if (!isRecord(options)) fail('release_provenance_adapter/invalid_options', 'options must be a plain object');
  const nowMs = toTimeMs(options.now);
  if (nowMs === null) {
    fail('release_provenance_adapter/invalid_now', 'now must be epoch ms, a Date or a zone-qualified ISO-8601 string');
  }
  const runtimeRoot = typeof options.runtimeRoot === 'string' && options.runtimeRoot.trim()
    ? path.resolve(options.runtimeRoot)
    : RELEASE_PROVENANCE_ADAPTER_DEFAULT_RUNTIME_ROOT;

  const packageJson = readJsonFile(path.join(runtimeRoot, 'package.json'));
  const packageJsonVersion = isRecord(packageJson.value) && typeof packageJson.value.version === 'string'
    ? packageJson.value.version.trim()
    : null;
  const cli = readCliVersion(runtimeRoot);

  // --- packaged help metadata (its own integrity check) --------------------
  const helpMetadataPath = typeof options.helpMetadataPath === 'string' && options.helpMetadataPath.trim()
    ? path.resolve(options.helpMetadataPath)
    : path.join(runtimeRoot, 'help', 'help-package.json');
  const helpSourcePath = path.join(runtimeRoot, 'docs', 'help', 'shall-help.v1.json');
  const helpBundlePath = path.join(runtimeRoot, 'help', 'help-bundle.json');
  const helpSourceBytes = readFileBytes(helpSourcePath);
  const helpBundleBytes = readFileBytes(helpBundlePath);
  let helpSource = null;
  let helpBundle = null;
  if (helpSourceBytes !== null) {
    try { helpSource = JSON.parse(helpSourceBytes.toString('utf8')); } catch { helpSource = null; }
  }
  if (helpBundleBytes !== null) {
    try { helpBundle = JSON.parse(helpBundleBytes.toString('utf8')); } catch { helpBundle = null; }
  }
  const helpResult = inspectHelpPackagingProvenance({
    metadataPath: helpMetadataPath,
    sourcePath: helpSourcePath,
    sourceBytes: helpSourceBytes,
    source: helpSource,
    bundle: helpBundle,
  });
  const help = {
    metadataPresent: helpResult.metadataFound === true,
    packaged: helpResult.packaged === true && helpResult.verified === true,
    reason: text(helpResult.reason),
    problems: stringsOf(helpResult.problems),
    metadataSha256: normaliseSha256(helpResult.metadataSha256),
    sourceSha256: normaliseSha256(helpResult.sourceSha256),
    bundleSha256: normaliseSha256(helpResult.bundleSha256),
    exportDigest: text(helpResult.bundleExportDigest),
  };

  // --- package-info.json (only in a real packaged layout or explicit path) --
  const resourcesDir = readPackagedInfoDir(runtimeRoot);
  const packageInfoPath = typeof options.packageInfoPath === 'string' && options.packageInfoPath.trim()
    ? path.resolve(options.packageInfoPath)
    : (resourcesDir ? path.join(resourcesDir, 'package-info.json') : null);
  const packageInfoFile = packageInfoPath ? readJsonFile(packageInfoPath) : { present: false, value: null };
  const packageInfo = normalisePackageInfo(packageInfoFile.value);

  // --- optional package-manifest.json --------------------------------------
  const manifestPath = typeof options.packageManifestPath === 'string' && options.packageManifestPath.trim()
    ? path.resolve(options.packageManifestPath)
    : null;
  const manifestFile = manifestPath ? readJsonFile(manifestPath) : { present: false, value: null, sha256: null };
  const packageManifest = normalisePackageManifest(manifestFile.value, manifestFile.sha256 ?? null);

  // --- artifact hash: explicit observation or manifest dmg.sha256 claim ----
  const explicitArtifactSha = normaliseSha256(options.artifactSha256);
  const manifestDmgSha = packageManifest?.dmg?.sha256 ?? null;

  // --- server-owned runtime build observation (SW-549) ---------------------
  // Fixed file below runtimeRoot, or the trusted createApp option. Never
  // request-controlled; absent/invalid => null (Unknown), never defaults.
  const runtimeBuildInfo = observeRuntimeBuildInfo(runtimeRoot, options.runtimeBuildInfo);

  const anyPackagingEvidence = help.metadataPresent || packageInfoFile.present || packageInfo !== null
    || packageManifest !== null || resourcesDir !== null;
  const runtimeKind = help.packaged
    ? 'packaged'
    : (anyPackagingEvidence ? 'unverified-package' : 'source-checkout');

  const observations = {
    schema: RELEASE_PROVENANCE_ADAPTER_OBSERVATIONS_SCHEMA,
    version: 1,
    capturedAt: isoMs(nowMs),
    runtimeKind,
    runtime: {
      root: runtimeRoot,
      packageJsonPresent: packageJson.present,
      packageJsonVersion,
      cliPresent: cli.present,
      cliVersion: cli.version,
    },
    help,
    packageInfo,
    packageManifest,
    packageManifestSha256: manifestFile.sha256 ?? null,
    runtimeBuildInfo,
    artifact: {
      sha256: explicitArtifactSha,
      manifestDmgSha256: manifestDmgSha,
    },
    health: normaliseHealth(options.health),
    diagnostics: normaliseDiagnostics(options.diagnostics),
    readiness: normaliseReadiness(options.readiness),
    updateStatus: normaliseUpdateStatus(options.updateStatus),
    backupReceipts: normaliseBackupReceipts(options.backupReceipts ?? options.backupReceipt),
    channelSettings: normaliseChannelSettings(options.channelSettings),
    executablePath: text(options.executablePath),
    attestations: normaliseAttestations(options.attestations),
  };
  return deepFreeze(observations);
}

// ---------------------------------------------------------------------------
// Mapping observations -> evaluateReleaseProvenance input
// ---------------------------------------------------------------------------

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// schema_migrations.version has no ".sql" suffix; a manifest head may carry
// the filename suffix. Treat those as the same head (and nothing else).
function migrationHeadValue(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/\.sql$/, '') : value;
}

// Compare only the whitelisted build-info claim fields BOTH projections
// declare. The manifest's extra signing/source claims cannot be echoed by a
// build-info (runtimeBuildInfo whitelists them away) and must not become a
// false package_manifest_disagreement (W554-F1). Any overlapping field that
// differs is still a contradiction.
function manifestClaimsConflict(manifestClaims, buildInfoClaims) {
  return BUILD_INFO_MANIFEST_CLAIM_FIELDS.some((field) => (
    Object.hasOwn(manifestClaims, field)
    && Object.hasOwn(buildInfoClaims, field)
    && !sameJson(manifestClaims[field], buildInfoClaims[field])
  ));
}

function combineSigning(packageInfo, manifest, recordContradiction) {
  const fromManifest = isRecord(manifest?.signing) ? manifest.signing : null;
  let signingClaimsInconsistent = false;
  const recordSigningConflict = (extra) => {
    signingClaimsInconsistent = true;
    recordContradiction('signing_claim_conflict', extra);
  };
  const inconsistentFields = [];
  const noteInconsistent = (field) => {
    if (!inconsistentFields.includes(field)) inconsistentFields.push(field);
  };

  // Intra-source contradictions detected by readSigningIdentity are preserved
  // here: report them and never let a clear identity from the other source
  // mask them.
  const infoConflictFields = packageInfo?.identityInconsistent === true
    ? inconsistentFieldsOf(packageInfo?.identityInconsistentFields)
    : [];
  const manifestConflictFields = fromManifest?.inconsistent === true
    ? inconsistentFieldsOf(fromManifest?.inconsistentFields)
    : [];
  for (const field of infoConflictFields) {
    noteInconsistent(field);
    recordSigningConflict({ field, source: 'packageInfo' });
  }
  for (const field of manifestConflictFields) {
    noteInconsistent(field);
    recordSigningConflict({ field, source: 'packageManifest' });
  }

  const manifestKind = text(fromManifest?.kind ?? fromManifest?.mode ?? fromManifest?.signing);
  const infoKind = text(packageInfo?.signing);
  if (manifestKind !== null && infoKind !== null && manifestKind.toLowerCase() !== infoKind.toLowerCase()) {
    recordSigningConflict({ field: 'kind', packageInfo: infoKind, packageManifest: manifestKind });
  }
  const kind = manifestKind ?? infoKind;

  const manifestDeveloperId = bool(fromManifest?.developerId);
  const infoDeveloperId = bool(packageInfo?.developerId);
  if (manifestDeveloperId !== null && infoDeveloperId !== null && manifestDeveloperId !== infoDeveloperId) {
    recordSigningConflict({ field: 'developerId', packageInfo: infoDeveloperId, packageManifest: manifestDeveloperId });
  }
  const developerId = manifestDeveloperId ?? infoDeveloperId;

  const manifestNotarized = bool(fromManifest?.notarized);
  const infoNotarized = bool(packageInfo?.notarized);
  if (manifestNotarized !== null && infoNotarized !== null && manifestNotarized !== infoNotarized) {
    recordSigningConflict({ field: 'notarized', packageInfo: infoNotarized, packageManifest: manifestNotarized });
  }
  const notarized = manifestNotarized ?? infoNotarized;

  const manifestVerified = bool(manifest?.verification?.codesignVerified);
  const infoVerified = bool(packageInfo?.codesignVerified);
  if (manifestVerified !== null && infoVerified !== null && manifestVerified !== infoVerified) {
    recordSigningConflict({ field: 'verified', packageInfo: infoVerified, packageManifest: manifestVerified });
  }
  const verified = manifestVerified ?? infoVerified;

  const manifestTeam = text(fromManifest?.teamIdentifier);
  const infoTeam = text(packageInfo?.teamIdentifier);
  let teamIdentifier = infoConflictFields.includes('teamIdentifier') || manifestConflictFields.includes('teamIdentifier')
    ? null
    : (manifestTeam ?? infoTeam);
  if (manifestTeam !== null && infoTeam !== null && manifestTeam !== infoTeam) {
    recordSigningConflict({ field: 'teamIdentifier', packageInfo: infoTeam, packageManifest: manifestTeam });
    teamIdentifier = null;
    noteInconsistent('teamIdentifier');
  }
  const manifestSigner = text(fromManifest?.signerId);
  const infoSigner = text(packageInfo?.signerId);
  let signerId = infoConflictFields.includes('signerId') || manifestConflictFields.includes('signerId')
    ? null
    : (manifestSigner ?? infoSigner);
  if (manifestSigner !== null && infoSigner !== null && manifestSigner !== infoSigner) {
    recordSigningConflict({ field: 'signerId', packageInfo: infoSigner, packageManifest: manifestSigner });
    signerId = null;
    noteInconsistent('signerId');
  }

  if (kind === null && developerId === null && notarized === null && verified === null
    && teamIdentifier === null && signerId === null && !signingClaimsInconsistent) return null;
  const out = { kind, developerId, notarized, verified };
  if (teamIdentifier !== null) out.teamIdentifier = teamIdentifier;
  if (signerId !== null) out.signerId = signerId;
  if (signingClaimsInconsistent) {
    out.inconsistent = true;
    if (inconsistentFields.length > 0) out.inconsistentFields = inconsistentFields;
  }
  return out;
}

function combineSource(packageInfo, manifest, runtimeBuildInfo, recordContradiction) {
  const infoDirty = bool(packageInfo?.sourceTrackedDirty);
  const manifestDirty = bool(manifest?.source?.trackedDirty);
  const buildInfoDirty = bool(runtimeBuildInfo?.sourceTrackedDirty);
  const distinct = [...new Set([infoDirty, manifestDirty, buildInfoDirty].filter((value) => value !== null))];
  if (distinct.length > 1) {
    const conflict = {};
    if (infoDirty !== null) conflict.packageInfo = { trackedDirty: infoDirty };
    if (manifestDirty !== null) conflict.packageManifest = { trackedDirty: manifestDirty };
    if (buildInfoDirty !== null) conflict.runtimeBuildInfo = { trackedDirty: buildInfoDirty };
    recordContradiction('source_state_conflict', conflict);
  }
  const dirty = infoDirty ?? manifestDirty ?? buildInfoDirty;
  if (dirty === null) return null;
  return { dirty };
}

function applyAttestation(base, extra, role, { capturedAtMs, recordContradiction }) {
  if (!isRecord(extra)) return base;
  const out = base ? { ...cloneJson(base) } : {};
  for (const field of RELEASE_PROVENANCE_ADAPTER_CANDIDATE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(extra, field)) continue;
    const value = extra[field];
    if (value === undefined || value === null) continue;
    if (out[field] === undefined) {
      out[field] = cloneJson(value);
    } else if (!(field === 'databaseMigrationVersion'
      ? migrationHeadValue(out[field]) === migrationHeadValue(value)
      : sameJson(out[field], value))) {
      recordContradiction('attestation_conflict', { role, field });
      // Neither value is trusted: leave the identity field unknown rather
      // than letting the evaluator appear to confirm a contradicted record.
      delete out[field];
    }
  }
  if (out.observedAt === undefined) out.observedAt = isoMs(capturedAtMs);
  return Object.keys(out).length > 0 ? out : null;
}

function computeMissing(input) {
  const missing = { records: [], fields: {} };
  for (const role of ['installed', 'running', 'available', 'tested']) {
    const record = input[role];
    if (!isRecord(record) || Object.keys(record).length === 0) {
      missing.records.push(role);
      continue;
    }
    const fields = [];
    for (const field of RELEASE_PROVENANCE_ADAPTER_IDENTITY_FIELDS) {
      if (field === 'effectiveFlags') {
        const flags = record.effectiveFlags;
        const ok = isRecord(flags) && Object.keys(flags).length > 0
          && Object.values(flags).every((value) => typeof value === 'boolean');
        if (!ok) fields.push(field);
      } else if (field === 'signing') {
        const s = record.signing;
        const ok = isRecord(s) && typeof s.kind === 'string' && s.kind !== 'unknown' && s.kind.length > 0
          && typeof s.developerId === 'boolean' && typeof s.notarized === 'boolean'
          && typeof s.verified === 'boolean';
        if (!ok) fields.push(field);
      } else if (record[field] === undefined || record[field] === null || record[field] === '') {
        fields.push(field);
      }
    }
    if (fields.length > 0) missing.fields[role] = fields;
  }
  if (!isRecord(input.testReceipt)) missing.records.push('testReceipt');
  return missing;
}

/**
 * Pure mapping from collected observations to the releaseProvenance input
 * ({ now, installed?, running?, available?, tested?, testReceipt?, dockPin?, policy? }).
 * `now` is the evaluation clock (defaults to observations.capturedAt, never to
 * the ambient clock). The result is deep-frozen and never mutates observations.
 */
export function mapReleaseProvenanceInput(observations, options = {}) {
  if (!isRecord(observations)) {
    fail('release_provenance_adapter/invalid_observations', 'observations must be a plain object');
  }
  if (!isRecord(options)) fail('release_provenance_adapter/invalid_options', 'options must be a plain object');
  const capturedAtMs = toTimeMs(observations.capturedAt);
  const nowMs = toTimeMs(options.now ?? observations.capturedAt);
  if (nowMs === null) {
    fail('release_provenance_adapter/invalid_now', 'now (or observations.capturedAt) must be a valid zone-qualified timestamp');
  }
  if (capturedAtMs === null) {
    fail('release_provenance_adapter/invalid_observations', 'observations.capturedAt must be a zone-qualified ISO-8601 timestamp');
  }

  const contradictions = [];
  const recordContradiction = (code, extra = {}) => {
    contradictions.push({ code, ...extra });
  };

  const runtime = isRecord(observations.runtime) ? observations.runtime : {};
  const help = isRecord(observations.help) ? observations.help : null;
  const packageInfo = isRecord(observations.packageInfo) ? observations.packageInfo : null;
  const manifest = isRecord(observations.packageManifest) ? observations.packageManifest : null;
  const buildInfo = isRecord(observations.runtimeBuildInfo) ? observations.runtimeBuildInfo : null;
  const health = isRecord(observations.health) ? observations.health : null;
  const diagnostics = isRecord(observations.diagnostics) ? observations.diagnostics : null;
  const readiness = isRecord(observations.readiness) ? observations.readiness : null;
  const channelSettings = isRecord(observations.channelSettings) ? observations.channelSettings : null;
  const artifact = isRecord(observations.artifact) ? observations.artifact : null;
  const attestations = isRecord(observations.attestations) ? observations.attestations : {};

  const runtimeKind = RELEASE_PROVENANCE_ADAPTER_RUNTIME_KINDS.includes(observations.runtimeKind)
    ? observations.runtimeKind
    : (help?.packaged === true ? 'packaged' : 'source-checkout');
  if (runtimeKind === 'unverified-package') {
    recordContradiction('help_packaging_unverified', { reason: help?.reason ?? null });
  }

  // --- version facts across ALL observed sources ---------------------------
  const versionFacts = {
    packageJson: text(runtime.packageJsonVersion),
    cli: text(runtime.cliVersion),
    health: text(health?.version),
    diagnosticsRuntime: text(diagnostics?.runtimeVersion?.observedRuntime),
    diagnosticsPackage: text(diagnostics?.runtimeVersion?.observedPackage),
    packageInfo: text(packageInfo?.version),
    packageManifest: text(manifest?.version),
    runtimeBuildInfo: text(buildInfo?.version),
  };
  const distinctVersions = [...new Set(Object.values(versionFacts).filter((v) => v !== null))];
  if (distinctVersions.length > 1) {
    recordContradiction('version_disagreement', { versions: versionFacts });
  }

  // --- common identity seed (fields other than version) --------------------
  const seed = {};

  // Build and commit: observed disagreement is a contradiction; never
  // silently let one source override another. The server-owned build info is
  // a fallback source, so a missing build info behaves exactly as before.
  const buildFacts = {};
  const buildInfoBuild = buildValue(packageInfo?.build);
  const manifestBuild = buildValue(manifest?.build);
  const runtimeBuildInfoBuild = buildValue(buildInfo?.build);
  if (buildInfoBuild !== null) buildFacts.packageInfo = buildInfoBuild;
  if (manifestBuild !== null) buildFacts.packageManifest = manifestBuild;
  if (runtimeBuildInfoBuild !== null) buildFacts.runtimeBuildInfo = runtimeBuildInfoBuild;
  const distinctBuilds = [...new Set(Object.values(buildFacts))];
  if (distinctBuilds.length > 1) recordContradiction('build_disagreement', { builds: buildFacts });
  const build = buildInfoBuild ?? manifestBuild ?? runtimeBuildInfoBuild;
  if (build !== null) seed.build = build;

  const commitFacts = {};
  const infoCommit = normaliseCommit(packageInfo?.sourceCommit);
  const manifestCommit = normaliseCommit(manifest?.source?.commit);
  const runtimeBuildInfoCommit = normaliseCommit(buildInfo?.commit);
  if (infoCommit !== null) commitFacts.packageInfo = infoCommit;
  if (manifestCommit !== null) commitFacts.packageManifest = manifestCommit;
  if (runtimeBuildInfoCommit !== null) commitFacts.runtimeBuildInfo = runtimeBuildInfoCommit;
  const distinctCommits = [...new Set(Object.values(commitFacts))];
  if (distinctCommits.length > 1) recordContradiction('commit_disagreement', { commits: commitFacts });
  const commit = infoCommit ?? manifestCommit ?? runtimeBuildInfoCommit;
  if (commit !== null) seed.commit = commit;

  const packageChannel = text(packageInfo?.channel) ?? text(manifest?.channel);
  const buildInfoChannel = text(buildInfo?.channel);
  if (packageChannel !== null && buildInfoChannel !== null
    && packageChannel.toLowerCase() !== buildInfoChannel.toLowerCase()) {
    recordContradiction('channel_disagreement', { packageChannel, runtimeBuildInfoChannel: buildInfoChannel });
  }
  const observedChannel = packageChannel ?? buildInfoChannel;
  const settingsChannel = text(channelSettings?.channel);
  if (settingsChannel !== null && observedChannel !== null
    && settingsChannel.toLowerCase() !== observedChannel.toLowerCase()) {
    recordContradiction('channel_settings_channel_mismatch', { packageChannel: observedChannel, settingsChannel });
  }
  const channel = observedChannel ?? settingsChannel;
  if (channel !== null) seed.channel = channel;

  for (const field of ['bundleId', 'profileName']) {
    const observed = text(packageInfo?.[field]) ?? text(manifest?.[field]);
    const fromBuildInfo = text(buildInfo?.[field]);
    if (observed !== null && fromBuildInfo !== null && observed !== fromBuildInfo) {
      recordContradiction('placement_disagreement', { field, observed, runtimeBuildInfo: fromBuildInfo });
    }
    const value = text(channelSettings?.[field]) ?? observed ?? fromBuildInfo;
    if (value !== null) seed[field] = value;
  }
  const observedPort = int(packageInfo?.port) ?? int(manifest?.port);
  const buildInfoPort = int(buildInfo?.port);
  if (observedPort !== null && buildInfoPort !== null && observedPort !== buildInfoPort) {
    recordContradiction('placement_disagreement', { field: 'port', observed: observedPort, runtimeBuildInfo: buildInfoPort });
  }
  const port = int(channelSettings?.port) ?? observedPort ?? buildInfoPort;
  if (port !== null) seed.port = port;

  const explicitArtifact = normaliseSha256(artifact?.sha256);
  const manifestDmg = normaliseSha256(artifact?.manifestDmgSha256);
  const buildInfoArtifact = normaliseSha256(buildInfo?.artifactSha256);
  const artifactFacts = {};
  if (explicitArtifact !== null) artifactFacts.artifactSha256 = explicitArtifact;
  if (manifestDmg !== null) artifactFacts.manifestDmgSha256 = manifestDmg;
  if (buildInfoArtifact !== null) artifactFacts.runtimeBuildInfoArtifactSha256 = buildInfoArtifact;
  if (new Set(Object.values(artifactFacts)).size > 1) {
    recordContradiction('artifact_hash_disagreement', artifactFacts);
  }
  const artifactSha = explicitArtifact ?? manifestDmg ?? buildInfoArtifact;
  if (artifactSha !== null) seed.artifactSha256 = artifactSha;

  const manifestSha = normaliseSha256(observations.packageManifestSha256);
  const buildInfoManifestSha = normaliseSha256(buildInfo?.packageManifestSha256)
    ?? normaliseSha256(buildInfo?.packageManifest?.sha256);
  if (manifestSha !== null && buildInfoManifestSha !== null && manifestSha !== buildInfoManifestSha) {
    recordContradiction('package_manifest_hash_disagreement', {
      packageManifestSha256: manifestSha,
      runtimeBuildInfoPackageManifestSha256: buildInfoManifestSha,
    });
  }
  const effectiveManifestSha = manifestSha ?? buildInfoManifestSha;
  if (effectiveManifestSha !== null) seed.packageManifestSha256 = effectiveManifestSha;

  let claims = manifest ? normaliseManifestClaims(manifest) : null;
  const buildInfoClaims = buildInfo?.packageManifest
    ? normaliseManifestClaims(buildInfo.packageManifest) : null;
  if (claims !== null && buildInfoClaims !== null && manifestClaimsConflict(claims, buildInfoClaims)) {
    recordContradiction('package_manifest_disagreement', {});
  }
  if (claims === null) claims = buildInfoClaims;
  if (claims !== null) seed.packageManifest = claims;

  // The diagnostics `migrations` number is the applied-row COUNT, not the
  // schema_migrations HEAD. Keep them in separate fields: 68 applied rows with
  // head 0069 (0068 unused) is valid and must not compare 68 against 69.
  const migrations = int(diagnostics?.database?.migrations);
  if (migrations !== null && migrations >= 0) seed.databaseMigrationCount = migrations;
  const migrationHead = text(diagnostics?.database?.migrationHead);
  if (migrationHead !== null) seed.databaseMigrationVersion = migrationHead;

  const flags = readiness ? normaliseEffectiveFlags(readiness.flags) : null;
  if (flags !== null) seed.effectiveFlags = flags;

  const signing = combineSigning(packageInfo, manifest, recordContradiction);
  if (signing !== null) seed.signing = signing;

  const source = combineSource(packageInfo, manifest, buildInfo, recordContradiction);
  if (source !== null) seed.source = source;

  const builtAt = isoOrNull(buildInfo?.buildTime) ?? isoOrNull(manifest?.generatedAt);
  if (builtAt !== null) seed.builtAt = builtAt;

  const executablePath = text(observations.executablePath);
  if (executablePath !== null) seed.executablePath = executablePath;

  // --- role records ---------------------------------------------------------
  const installedVersion = text(packageInfo?.version) ?? text(manifest?.version);
  const runningVersion = text(health?.version) ?? text(diagnostics?.runtimeVersion?.observedRuntime);

  let installed = null;
  if (packageInfo !== null || manifest !== null) {
    installed = { ...cloneJson(seed) };
    if (installedVersion !== null) installed.version = installedVersion;
    installed.observedAt = isoMs(capturedAtMs);
  }

  let running = null;
  if (health !== null || diagnostics !== null || readiness !== null) {
    running = { ...cloneJson(seed) };
    if (runningVersion !== null) running.version = runningVersion;
    const times = [health?.time, diagnostics?.capturedAt, readiness?.evaluatedAt]
      .map(toTimeMs).filter((ms) => ms !== null);
    running.observedAt = isoMs(times.length > 0 ? Math.min(...times) : capturedAtMs);
  }

  const context = { capturedAtMs, recordContradiction };
  installed = applyAttestation(installed, attestations.installed, 'installed', context);
  running = applyAttestation(running, attestations.running, 'running', context);
  const available = applyAttestation(null, attestations.available, 'available', context);
  const tested = applyAttestation(null, attestations.tested, 'tested', context);

  // --- evaluator input ------------------------------------------------------
  const input = { now: isoMs(nowMs) };
  if (installed !== null) input.installed = installed;
  if (running !== null) input.running = running;
  if (available !== null) input.available = available;
  if (tested !== null) input.tested = tested;
  if (isRecord(attestations.testReceipt)) input.testReceipt = cloneJson(attestations.testReceipt);
  if (isRecord(attestations.dockPin)) input.dockPin = cloneJson(attestations.dockPin);
  if (options.policy !== undefined) input.policy = cloneJson(options.policy);

  const missing = computeMissing(input);

  const mapped = {
    schema: RELEASE_PROVENANCE_ADAPTER_SCHEMA,
    version: RELEASE_PROVENANCE_ADAPTER_VERSION,
    readOnly: true,
    runtimeKind,
    capturedAt: isoMs(capturedAtMs),
    evaluatedAt: isoMs(nowMs),
    input,
    contradictions,
    missing,
    limitations: [...RELEASE_PROVENANCE_ADAPTER_LIMITATIONS],
  };
  return deepFreeze(mapped);
}

/**
 * Map observations, call evaluateReleaseProvenance and return the adapter's
 * effective verdict. `status`/`verified` at the top level are authoritative:
 * any adapter-observed contradiction the pure evaluator cannot see (e.g.
 * package.json vs package-info version disagreement) caps status at Mismatched
 * and forces verified=false. `report` is the unmodified core evaluator result.
 */
export function evaluateReleaseProvenanceFromObservations(observations, options = {}) {
  const mapped = mapReleaseProvenanceInput(observations, options);
  const report = evaluateReleaseProvenance(mapped.input);
  let status = report.status;
  if (mapped.contradictions.length > 0) {
    const rank = (s) => RELEASE_PROVENANCE_STATUSES.indexOf(s);
    if (rank('Mismatched') > rank(status)) status = 'Mismatched';
  }
  const verified = report.verified === true && mapped.contradictions.length === 0;
  return deepFreeze({
    ...mapped,
    report,
    status,
    verified,
  });
}
