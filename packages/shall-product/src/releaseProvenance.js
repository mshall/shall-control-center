/**
 * V7.1 P0-10 / R01 — pure deterministic release provenance evaluator.
 *
 * Scope: turn caller-supplied attestations about four candidate records
 * (installed, running, available, tested) plus a test receipt into ONE honest
 * release-provenance status with remedies.
 *
 * This module has NO imports. It never reads files/processes/SQLite/HTTP,
 * never talks to codesign/notarytool/Gatekeeper, never reads a clock and never
 * mutates its inputs. Every time value comes from the explicit `now` or an
 * injected `clock`; every fact is a caller attestation.
 *
 * Status meanings (worst wins: Blocked > Mismatched > Unknown > Limited > Verified):
 *   Blocked    — a definitive unsafe condition (failed test, invalid signature,
 *                downgrade, database rollback). Stop and follow the remedy.
 *   Mismatched — supplied evidence contradicts the candidate (installed !=
 *                running, wrong channel placement, dirty/patched source, digest
 *                or manifest mismatch, receipt for another candidate).
 *   Unknown    — the fact is missing, malformed, stale or unobserved. Never
 *                guessed, never treated as Verified.
 *   Limited    — internally consistent, but not fully release-qualified:
 *                ad-hoc signature, missing notarization, an available
 *                upgrade awaiting exact-candidate smoke/migration.
 *   Verified   — installed == running == available == tested == receipt
 *                candidate, the receipt passed and is fresh, the channel
 *                placement is exact, the source is clean, flags are known,
 *                the database migration matches, and signing is verified
 *                Developer ID + notarized.
 *
 * A `Verified` result is intentionally hard to earn. It is provenance for the
 * supplied attestations, NOT independent review, NOT a live packaged UI smoke
 * and NOT a release GO (R01/R07).
 *
 * Inputs and API are documented in
 * docs/implementation/workstreams/v71-p010-release-provenance.md.
 */

export const RELEASE_PROVENANCE_SCHEMA = 'shall.releaseProvenance.report.v1';
export const RELEASE_PROVENANCE_VERSION = 1;

export const RELEASE_PROVENANCE_STATUSES = Object.freeze([
  'Verified', 'Limited', 'Unknown', 'Mismatched', 'Blocked',
]);

export const RELEASE_PROVENANCE_ROLES = Object.freeze([
  'installed', 'running', 'available', 'tested',
]);

export const RELEASE_PROVENANCE_CHECK_IDS = Object.freeze([
  'observations', 'identity', 'testReceipt', 'channelIsolation',
  'database', 'source', 'signing', 'update', 'dockPin',
]);

export const RELEASE_CHANNELS = Object.freeze(['stable', 'beta', 'development']);

/**
 * Channel isolation is data. Stable and development mirror the real V6.4
 * packaging plan (scripts/v64-package-helpers.mjs CHANNELS):
 *   stable:      com.shall.controlcenter.personal / shall-control-center / 3995
 *   development: com.shall.controlcenter.dev      / shall-control-center-dev / 3996
 *   beta:        com.shall.controlcenter.beta     / shall-control-center-beta / 3999
 *
 * The update center accepts stable|beta|development, so the evaluator models
 * all three. Beta has its own bundle/profile/port and never shares another
 * channel's placement. These values are the release-provenance channel model,
 * not an observation: the V6.4 packaging helpers do not yet build a beta
 * artifact and no runtime route reports its own channel/build/commit.
 */
export const RELEASE_CHANNEL_PLAN = Object.freeze({
  stable: Object.freeze({
    channel: 'stable',
    appName: 'Shall Control Center',
    bundleId: 'com.shall.controlcenter.personal',
    profileName: 'shall-control-center',
    port: 3995,
  }),
  development: Object.freeze({
    channel: 'development',
    appName: 'Shall Control Center Dev',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
  }),
  beta: Object.freeze({
    channel: 'beta',
    appName: 'Shall Control Center Beta',
    bundleId: 'com.shall.controlcenter.beta',
    profileName: 'shall-control-center-beta',
    port: 3999,
  }),
});

export const RELEASE_SIGNING_KINDS = Object.freeze([
  'developer-id', 'ad-hoc', 'unsigned', 'unknown',
]);

export const RELEASE_PROVENANCE_POLICY_DEFAULTS = Object.freeze({
  maxObservationAgeMs: 5 * 60_000,
  maxTestReceiptAgeMs: 7 * 24 * 60 * 60_000,
  futureSkewMs: 60_000,
  requiredFlags: Object.freeze([]),
  channelPlan: null,
  trustedTeamIdentifiers: null,
  trustedSignerIds: null,
});

export const RELEASE_PROVENANCE_LIMITS = Object.freeze([
  'Pure evaluator of caller-supplied attestations: no filesystem, process, database, network, codesign, notary or Gatekeeper access.',
  'Hashes, commits, manifests, flags, migration versions, signing and Dock-pin facts are trusted as supplied; contradictions are detected only when two supplied records disagree. A migration head (schema_migrations.version) is compared canonically and separately from the applied-row count; the evaluator does not read the migration directory, so an uncontradicted head name is trusted as supplied.',
  'Verified is provenance for these attestations, not a live packaged UI smoke, not independent review and not a release GO (R01/R07).',
  'An available upgrade is not the installed candidate: it is reported Limited/Blocked/Unknown until an exact-candidate packaged smoke and explicit update path succeed.',
  'Signing models macOS Developer ID / ad-hoc / notarization plus caller-attested teamIdentifier/signerId identity; no certificate chain, revocation, timestamp, codesign, notarytool or Gatekeeper verification is performed and Windows Authenticode is not evaluated.',
  'Signer team/signer identifiers are caller-attested strings; policy.trustedTeamIdentifiers/trustedSignerIds is an optional caller-injected allowlist (not a certificate authority). A matching identifier proves only that the attestation matches that allowlist.',
  'The Dock recommendation is the exact installed executable path. Symlink targets and actual Dock contents are not observed; an optional dockPin attestation is compared verbatim.',
  'The beta channel placement is a declared channel model only: the V6.4 packaging helpers do not yet build a beta artifact and no producer emits a runtime-build-info record. A server-owned runtime-build-info observation (trusted createApp option or the fixed file below the runtime root) can supply the running build/commit/channel/artifact/manifest/build-time, but it is an unsigned declaration only: it is not produced by the packaging pipeline and verifies no real artifact bytes, build output, signing or install. Every channel/placement value it does not observe remains a caller attestation (W378-G4 open; partial).',
]);

export class ReleaseProvenanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReleaseProvenanceError';
    this.code = code;
  }
}

const STATUS_RANK = Object.freeze({
  Verified: 0,
  Limited: 1,
  Unknown: 2,
  Mismatched: 3,
  Blocked: 4,
});

const IDENTITY_FIELDS = Object.freeze([
  'version',
  'build',
  'commit',
  'channel',
  'artifactSha256',
  'packageManifestSha256',
  'databaseMigrationVersion',
  'databaseMigrationCount',
  'effectiveFlags',
  'signing',
]);

const HEX40 = /^[0-9a-f]{40}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
const ZONE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function ownBoolean(...values) {
  for (const value of values) if (typeof value === 'boolean') return value;
  return null;
}

function ownText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function ownInteger(...values) {
  for (const value of values) {
    if (Number.isInteger(value)) return value;
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  }
  return null;
}

function ownPort(...values) {
  const port = ownInteger(...values);
  return port !== null && port >= 1 && port <= 65535 ? port : null;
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

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function worstStatus(statuses) {
  let worst = 'Verified';
  for (const status of statuses) {
    if ((STATUS_RANK[status] ?? -1) > (STATUS_RANK[worst] ?? -1)) worst = status;
  }
  return worst;
}

function normalizeChannel(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const key = value.trim().toLowerCase();
  if (key === 'dev') return 'development';
  if (key === 'development' || key === 'stable' || key === 'beta') return key;
  return null;
}

function normalizeCommit(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return HEX40.test(text) ? text.toLowerCase() : null;
}

function normalizeSha256(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return HEX64.test(text) ? text.toLowerCase() : null;
}

function normalizeBuild(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Number.isInteger(value)) return String(value);
  return null;
}

// A migration HEAD is a schema_migrations.version (for example
// "0069_v10_account_security"), not the number of applied rows. The runner
// stores the filename without its ".sql" suffix, while manifests may carry the
// suffix; strip it and fold case so the same migration compares equal.
function canonicalMigrationHead(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  return text.toLowerCase().replace(/\.sql$/i, '');
}

function normalizeMigration(value) {
  const raw = normalizeBuild(value);
  if (raw === null) return { value: null, ordinal: null, key: null };
  const match = /^(\d+)/.exec(raw);
  return {
    value: raw,
    ordinal: match ? Number(match[1]) : null,
    key: `migration:${canonicalMigrationHead(raw)}`,
  };
}

// Applied-row COUNT from the database diagnostics. It is a separate identity
// fact from the head ordinal: migration 0068 is unused, so 68 applied rows end
// at head 0069. Counts compare with counts; heads compare with heads.
function normalizeMigrationCount(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!/^\d+$/.test(text)) return null;
    return Number(text);
  }
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function migrationIdentityDiff(left, right) {
  const fields = [];
  if (left.databaseMigrationKey !== null && right.databaseMigrationKey !== null
    && left.databaseMigrationKey !== right.databaseMigrationKey) {
    fields.push('databaseMigrationVersion');
  }
  if (left.databaseMigrationCount !== null && right.databaseMigrationCount !== null
    && left.databaseMigrationCount !== right.databaseMigrationCount) {
    fields.push('databaseMigrationCount');
  }
  return fields;
}

// A signer identity is caller-attested text. It is not a certificate chain;
// it is only useful for consistency comparison and an optional trusted-set
// allowlist. Missing values stay null (unknown, never invented); malformed or
// conflicting aliases poison the signing claim instead of being guessed.
function readSigningIdentity(...values) {
  const seen = [];
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return { value: null, invalid: true };
    const text = value.trim();
    if (!text || text.length > 128) return { value: null, invalid: true };
    if (!seen.includes(text)) seen.push(text);
  }
  if (seen.length > 1) return { value: null, invalid: true };
  return { value: seen.length === 1 ? seen[0] : null, invalid: false };
}

function serializeFlags(flags) {
  const out = {};
  for (const key of Object.keys(flags).sort()) out[key] = flags[key];
  return JSON.stringify(out);
}

function normalizeFlags(value) {
  if (!isRecord(value)) {
    return { values: null, unknownKeys: [], complete: false };
  }
  const values = {};
  const unknownKeys = [];
  for (const key of Object.keys(value).sort()) {
    if (typeof value[key] === 'boolean') values[key] = value[key];
    else unknownKeys.push(key);
  }
  unknownKeys.sort();
  return {
    values,
    unknownKeys,
    complete: unknownKeys.length === 0,
  };
}

function normalizeSigning(raw) {
  const source = raw && isRecord(raw.signing) ? raw.signing : null;
  const sourceText = raw && typeof raw.signing === 'string' ? raw.signing : null;
  const sourceSigner = source && isRecord(source.signer) ? source.signer : null;
  const rawSigner = raw && isRecord(raw.signer) ? raw.signer : null;
  // An adapter that observed conflicting aliases or malformed identity values
  // passes an explicit contradiction marker instead of picking a first alias.
  // Honour it: a contradicted identity claim is Mismatched, never clean.
  const declaredInconsistent = source?.inconsistent === true || raw?.identityInconsistent === true;
  let kindRaw = null;
  let developerIdRaw = null;
  let notarizedRaw = null;
  let verifiedRaw = null;
  if (source) {
    kindRaw = source.kind ?? source.mode ?? source.signing ?? source.state ?? null;
    developerIdRaw = source.developerId ?? source.developerID ?? raw.developerId ?? null;
    notarizedRaw = source.notarized ?? source.notarization ?? raw.notarized ?? null;
    verifiedRaw = source.signatureVerified ?? source.codesignVerified ?? source.verified ?? source.valid
      ?? raw.signatureVerified ?? raw.codesignVerified ?? raw.signingVerified ?? null;
  } else if (sourceText) {
    kindRaw = sourceText;
    developerIdRaw = raw.developerId ?? null;
    notarizedRaw = raw.notarized ?? null;
    verifiedRaw = raw.signatureVerified ?? raw.codesignVerified ?? raw.signingVerified ?? null;
  }

  const teamIdentity = readSigningIdentity(
    source?.teamIdentifier, source?.teamID, source?.teamId, source?.signingTeamIdentifier,
    sourceSigner?.teamIdentifier, sourceSigner?.teamID, sourceSigner?.teamId,
    raw?.teamIdentifier, raw?.teamID, raw?.teamId, raw?.signingTeamIdentifier,
    rawSigner?.teamIdentifier, rawSigner?.teamID, rawSigner?.teamId,
  );
  const signerIdentity = readSigningIdentity(
    source?.signerId, source?.signerID, source?.signerIdentifier,
    sourceSigner?.id, sourceSigner?.signerId,
    raw?.signerId, raw?.signerID, raw?.signerIdentifier,
    rawSigner?.id, rawSigner?.signerId,
  );

  let kind = null;
  if (typeof kindRaw === 'string') {
    const key = kindRaw.trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (key === 'ad-hoc' || key === 'adhoc') kind = 'ad-hoc';
    else if (key === 'developer-id' || key === 'developerid' || key === 'developer') kind = 'developer-id';
    else if (key === 'unsigned' || key === 'none') kind = 'unsigned';
    else if (key === 'unknown') kind = 'unknown';
  }

  let developerId = typeof developerIdRaw === 'boolean' ? developerIdRaw : null;
  if (developerId === null) {
    if (kind === 'developer-id') developerId = true;
    else if (kind === 'ad-hoc' || kind === 'unsigned') developerId = false;
  }
  const notarized = typeof notarizedRaw === 'boolean' ? notarizedRaw : null;
  const verified = typeof verifiedRaw === 'boolean' ? verifiedRaw : null;

  let inconsistent = null;
  if (kind === 'developer-id' && developerId === false) inconsistent = 'developer-id signing with developerId:false';
  if ((kind === 'ad-hoc' || kind === 'unsigned') && developerId === true) inconsistent = `${kind} signing with developerId:true`;
  if ((kind === 'ad-hoc' || kind === 'unsigned') && notarized === true) inconsistent = `${kind} signing cannot be notarized`;
  if (kind === 'unknown' && (developerId === true || notarized === true)) inconsistent = 'unknown signing state with Developer ID/notarization claims';
  if (teamIdentity.invalid) inconsistent = inconsistent ?? 'teamIdentifier is empty, too long or conflicting';
  if (signerIdentity.invalid) inconsistent = inconsistent ?? 'signerId is empty, too long or conflicting';
  if (declaredInconsistent) inconsistent = inconsistent ?? 'signing identity claims are internally inconsistent';

  const complete = Boolean(kind && kind !== 'unknown' && developerId !== null && notarized !== null && verified !== null && !inconsistent);
  return {
    kind,
    developerId,
    notarized,
    verified,
    teamIdentifier: teamIdentity.value,
    signerId: signerIdentity.value,
    complete,
    inconsistent,
  };
}

function signingKey(signing) {
  if (!signing || !signing.complete) return null;
  return JSON.stringify({
    kind: signing.kind,
    developerId: signing.developerId,
    notarized: signing.notarized,
    verified: signing.verified,
    teamIdentifier: signing.teamIdentifier,
    signerId: signing.signerId,
  });
}

function signingSummary(signing) {
  if (signing === null) return null;
  const summary = {
    kind: signing.kind,
    developerId: signing.developerId,
    notarized: signing.notarized,
    verified: signing.verified,
  };
  if (signing.teamIdentifier !== null) summary.teamIdentifier = signing.teamIdentifier;
  if (signing.signerId !== null) summary.signerId = signing.signerId;
  return summary;
}

function makeIssue(code, status, message, remedy, extra = {}) {
  return { code, status, message, remedy, ...extra };
}

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER.exec(value.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareVersions(a, b) {
  for (const part of ['major', 'minor', 'patch']) {
    if (a[part] !== b[part]) return a[part] < b[part] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i += 1) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

const POLICY_KEYS = new Set(Object.keys(RELEASE_PROVENANCE_POLICY_DEFAULTS));

function buildChannelPlan(override) {
  const plan = {};
  for (const channel of RELEASE_CHANNELS) {
    plan[channel] = {
      channel,
      appName: RELEASE_CHANNEL_PLAN[channel].appName,
      bundleId: RELEASE_CHANNEL_PLAN[channel].bundleId,
      profileName: RELEASE_CHANNEL_PLAN[channel].profileName,
      port: RELEASE_CHANNEL_PLAN[channel].port,
    };
  }
  if (override === null || override === undefined) return plan;
  if (!isRecord(override)) {
    throw new ReleaseProvenanceError('release-provenance/invalid-policy', 'policy.channelPlan must be a plain object');
  }
  for (const [channel, values] of Object.entries(override)) {
    if (!RELEASE_CHANNELS.includes(channel)) {
      throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan has unknown channel: ${channel}`);
    }
    if (!isRecord(values)) {
      throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan.${channel} must be a plain object`);
    }
    const allowed = new Set(['bundleId', 'profileName', 'port', 'appName']);
    for (const key of Object.keys(values)) {
      if (!allowed.has(key)) {
        throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan.${channel}.${key} is not a channel plan field`);
      }
    }
    if (values.bundleId !== undefined) {
      if (typeof values.bundleId !== 'string' || !values.bundleId.trim()) {
        throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan.${channel}.bundleId must be a non-empty string`);
      }
      plan[channel].bundleId = values.bundleId.trim();
    }
    if (values.profileName !== undefined) {
      if (typeof values.profileName !== 'string' || !values.profileName.trim()) {
        throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan.${channel}.profileName must be a non-empty string`);
      }
      plan[channel].profileName = values.profileName.trim();
    }
    if (values.appName !== undefined) {
      if (typeof values.appName !== 'string' || !values.appName.trim()) {
        throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan.${channel}.appName must be a non-empty string`);
      }
      plan[channel].appName = values.appName.trim();
    }
    if (values.port !== undefined) {
      if (!Number.isInteger(values.port) || values.port < 1 || values.port > 65535) {
        throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.channelPlan.${channel}.port must be an integer 1..65535`);
      }
      plan[channel].port = values.port;
    }
  }
  // Channels must never share a bundle id, profile directory or port. A
  // colliding plan is rejected at policy time rather than silently relying on
  // an attestation pair to surface the collision later.
  for (const field of ['bundleId', 'profileName', 'port']) {
    const owners = new Map();
    for (const channel of RELEASE_CHANNELS) {
      const value = plan[channel][field];
      const key = String(value).trim().toLowerCase();
      if (owners.has(key)) {
        throw new ReleaseProvenanceError(
          'release-provenance/invalid-policy',
          `policy.channelPlan ${field} ${JSON.stringify(value)} is shared by ${owners.get(key)} and ${channel}; each channel needs a distinct ${field}`,
        );
      }
      owners.set(key, channel);
    }
  }
  return plan;
}

function normalizePolicy(policy) {
  if (policy === undefined) policy = {};
  if (!isRecord(policy)) {
    throw new ReleaseProvenanceError('release-provenance/invalid-policy', 'policy must be a plain object');
  }
  for (const key of Object.keys(policy)) {
    if (!POLICY_KEYS.has(key)) {
      throw new ReleaseProvenanceError('release-provenance/invalid-policy', `unknown policy field: ${key}`);
    }
  }
  const out = {
    maxObservationAgeMs: policy.maxObservationAgeMs ?? RELEASE_PROVENANCE_POLICY_DEFAULTS.maxObservationAgeMs,
    maxTestReceiptAgeMs: policy.maxTestReceiptAgeMs ?? RELEASE_PROVENANCE_POLICY_DEFAULTS.maxTestReceiptAgeMs,
    futureSkewMs: policy.futureSkewMs ?? RELEASE_PROVENANCE_POLICY_DEFAULTS.futureSkewMs,
    requiredFlags: policy.requiredFlags ?? RELEASE_PROVENANCE_POLICY_DEFAULTS.requiredFlags,
  };
  for (const key of ['maxObservationAgeMs', 'maxTestReceiptAgeMs', 'futureSkewMs']) {
    if (!Number.isFinite(out[key]) || out[key] < 0) {
      throw new ReleaseProvenanceError('release-provenance/invalid-policy', `policy.${key} must be a non-negative finite number`);
    }
  }
  if (!Array.isArray(out.requiredFlags) || out.requiredFlags.some((flag) => typeof flag !== 'string' || !flag.trim())) {
    throw new ReleaseProvenanceError('release-provenance/invalid-policy', 'policy.requiredFlags must be an array of non-empty strings');
  }
  out.requiredFlags = Object.freeze([...new Set(out.requiredFlags)].sort());
  out.channelPlan = buildChannelPlan(policy.channelPlan);
  out.trustedTeamIdentifiers = normalizeTrustedIdentityList(
    policy.trustedTeamIdentifiers, 'trustedTeamIdentifiers',
  );
  out.trustedSignerIds = normalizeTrustedIdentityList(
    policy.trustedSignerIds, 'trustedSignerIds',
  );
  return out;
}

function normalizeTrustedIdentityList(value, field) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)
    || value.some((entry) => typeof entry !== 'string' || !entry.trim() || entry.trim().length > 128)) {
    throw new ReleaseProvenanceError(
      'release-provenance/invalid-policy',
      `policy.${field} must be null or an array of non-empty strings (max 128 chars)`,
    );
  }
  return Object.freeze([...new Set(value.map((entry) => entry.trim()))].sort());
}

// ---------------------------------------------------------------------------
// Candidate record normalization
// ---------------------------------------------------------------------------

function readManifest(raw) {
  const source = raw.packageManifest;
  let manifest = null;
  let sha = null;
  if (isRecord(source)) {
    manifest = source;
    sha = normalizeSha256(source.sha256) ?? normalizeSha256(raw.packageManifestSha256);
  } else if (typeof source === 'string') {
    sha = normalizeSha256(source);
  } else if (source === undefined || source === null) {
    sha = normalizeSha256(raw.packageManifestSha256);
  }
  return { manifest, sha };
}

function readSource(raw, manifest) {
  const source = isRecord(raw.source) ? raw.source : null;
  const manifestSource = isRecord(manifest?.source) ? manifest.source : null;
  const dirty = ownBoolean(
    source?.dirty, source?.trackedDirty, raw.sourceDirty, raw.sourceTrackedDirty,
    raw.trackedDirty, raw.dirty, manifestSource?.trackedDirty,
  );
  const patched = ownBoolean(source?.patched, source?.patchApplied, raw.sourcePatched, raw.patched);
  return {
    dirty,
    patched,
    complete: dirty !== null,
    manifestDirty: ownBoolean(manifestSource?.trackedDirty),
  };
}

function describeCandidate(raw, role, policy) {
  const candidate = {
    role,
    present: isRecord(raw),
    raw,
    version: null,
    build: null,
    commit: null,
    channel: null,
    channelRaw: null,
    artifactSha256: null,
    packageManifestSha256: null,
    manifest: null,
    databaseMigrationVersion: null,
    databaseMigrationOrdinal: null,
    databaseMigrationKey: null,
    databaseMigrationCount: null,
    expectedDatabaseMigrationVersion: null,
    expectedDatabaseMigrationKey: null,
    effectiveFlags: null,
    effectiveFlagsComplete: false,
    effectiveFlagUnknownKeys: [],
    signing: null,
    signingComplete: false,
    bundleId: null,
    profileName: null,
    port: null,
    executablePath: null,
    observedAtMs: null,
    builtAtMs: null,
    builtAtInvalid: false,
    source: { dirty: null, patched: null, complete: false, manifestDirty: null },
    missingIdentityFields: [],
    missingPlacementFields: [],
    identityComplete: false,
    issues: {
      identity: [],
      observations: [],
      testReceipt: [],
      channel: [],
      database: [],
      source: [],
      signing: [],
      update: [],
    },
  };
  if (!candidate.present) return candidate;

  candidate.version = ownText(raw.version);
  candidate.build = normalizeBuild(raw.build);
  candidate.commit = normalizeCommit(raw.commit);
  candidate.channelRaw = typeof raw.channel === 'string' ? raw.channel : null;
  candidate.channel = normalizeChannel(raw.channel);
  candidate.artifactSha256 = normalizeSha256(raw.artifactSha256);
  const manifestInfo = readManifest(raw);
  candidate.manifest = manifestInfo.manifest;
  candidate.packageManifestSha256 = manifestInfo.sha;
  const migration = normalizeMigration(raw.databaseMigrationVersion);
  candidate.databaseMigrationVersion = migration.value;
  candidate.databaseMigrationOrdinal = migration.ordinal;
  candidate.databaseMigrationKey = migration.key;
  candidate.databaseMigrationCount = normalizeMigrationCount(raw.databaseMigrationCount);
  const expectedMigration = normalizeMigration(
    raw.expectedDatabaseMigrationVersion ?? raw.databaseMigrationExpected,
  );
  candidate.expectedDatabaseMigrationVersion = expectedMigration.value;
  candidate.expectedDatabaseMigrationKey = expectedMigration.key;
  candidate.bundleId = ownText(raw.bundleId);
  candidate.profileName = ownText(raw.profileName);
  candidate.port = ownPort(raw.port);
  candidate.executablePath = ownText(raw.executablePath);
  candidate.observedAtMs = toTimeMs(raw.observedAt);
  if (raw.builtAt !== undefined && raw.builtAt !== null) {
    candidate.builtAtMs = toTimeMs(raw.builtAt);
    candidate.builtAtInvalid = candidate.builtAtMs === null;
  }
  candidate.source = readSource(raw, candidate.manifest);

  const flags = normalizeFlags(raw.effectiveFlags);
  candidate.effectiveFlags = flags.values;
  candidate.effectiveFlagsComplete = flags.complete;
  candidate.effectiveFlagUnknownKeys = flags.unknownKeys;

  candidate.signing = normalizeSigning(raw);
  candidate.signingComplete = candidate.signing.complete;
  if (candidate.signing.inconsistent) {
    candidate.issues.identity.push(makeIssue(
      'signing_claim_inconsistent',
      'Mismatched',
      `${role} signing claims conflict: ${candidate.signing.inconsistent}.`,
      `Re-read ${role} codesign/notary evidence and correct the conflicting signing fields.`,
      { role, fields: ['signing'] },
    ));
  }

  // ---- field completeness (one finding per role, not per field) ----------
  const missingIdentity = [];
  if (candidate.version === null) missingIdentity.push('version');
  if (candidate.build === null) missingIdentity.push('build');
  if (candidate.commit === null) missingIdentity.push('commit');
  if (candidate.channel === null) missingIdentity.push('channel');
  if (candidate.artifactSha256 === null) missingIdentity.push('artifactSha256');
  if (candidate.packageManifestSha256 === null) missingIdentity.push('packageManifest.sha256');
  if (candidate.databaseMigrationVersion === null) missingIdentity.push('databaseMigrationVersion');
  if (!candidate.effectiveFlagsComplete) missingIdentity.push('effectiveFlags');
  if (!candidate.signingComplete) missingIdentity.push('signing');
  candidate.missingIdentityFields = missingIdentity;
  candidate.identityComplete = missingIdentity.length === 0;
  if (missingIdentity.length > 0) {
    candidate.issues.identity.push(makeIssue(
      'candidate_incomplete',
      'Unknown',
      `${role} candidate is missing or has invalid identity field(s): ${missingIdentity.join(', ')}.`,
      `Supply complete attested ${role} identity fields (full commit SHA, artifact and manifest SHA-256, database migration, effective flags, signing state).`,
      { role, fields: [...missingIdentity] },
    ));
  }
  if (candidate.effectiveFlagUnknownKeys.length > 0) {
    candidate.issues.identity.push(makeIssue(
      'effective_flag_unknown',
      'Unknown',
      `${role} effective flag(s) are unknown (not boolean): ${candidate.effectiveFlagUnknownKeys.join(', ')}.`,
      `Read the effective value of ${candidate.effectiveFlagUnknownKeys.join(', ')} from the running configuration; unknown is not OFF.`,
      { role, fields: [...candidate.effectiveFlagUnknownKeys] },
    ));
  }
  if (Array.isArray(policy.requiredFlags)) {
    for (const flag of policy.requiredFlags) {
      if (candidate.effectiveFlags === null || typeof candidate.effectiveFlags[flag] !== 'boolean') {
        candidate.issues.identity.push(makeIssue(
          'required_effective_flag_unknown',
          'Unknown',
          `${role} is missing the required effective flag ${flag}.`,
          `Observe the effective value of ${flag}; do not assume it is enabled by default.`,
          { role, fields: [flag] },
        ));
      }
    }
  }

  const missingPlacement = [];
  if (candidate.bundleId === null) missingPlacement.push('bundleId');
  if (candidate.profileName === null) missingPlacement.push('profileName');
  if (candidate.port === null) missingPlacement.push('port');
  if ((role === 'installed' || role === 'running') && candidate.executablePath === null) {
    missingPlacement.push('executablePath');
  }
  candidate.missingPlacementFields = missingPlacement;
  if (missingPlacement.length > 0) {
    candidate.issues.channel.push(makeIssue(
      'placement_incomplete',
      'Unknown',
      `${role} channel placement is incomplete: ${missingPlacement.join(', ')}.`,
      `Attest ${role} ${missingPlacement.join(', ')} so its channel bundle, profile and port can be checked.`,
      { role, fields: [...missingPlacement] },
    ));
  }
  if (candidate.channelRaw !== null && candidate.channel === null) {
    candidate.issues.channel.push(makeIssue(
      'channel_unsupported',
      'Mismatched',
      `${role} declares unsupported channel "${candidate.channelRaw}".`,
      'Use the bundle, profile and port of the channel you run (Stable, Beta or Development); do not mix channels.',
      { role, field: 'channel' },
    ));
  }

  if (candidate.source.dirty === true || candidate.source.patched === true) {
    if (candidate.source.dirty === true) {
      candidate.issues.source.push(makeIssue(
        'source_dirty',
        'Mismatched',
        `${role} was built from a tracked-dirty source tree.`,
        'Rebuild from a clean committed source tree, then obtain a fresh exact-candidate test receipt.',
        { role, field: 'source.dirty' },
      ));
    }
    if (candidate.source.patched === true) {
      candidate.issues.source.push(makeIssue(
        'source_patched',
        'Mismatched',
        `${role} has source patches that are not the committed candidate.`,
        'Remove or commit the patches, rebuild from the committed source, and re-observe installed/running identity.',
        { role, field: 'source.patched' },
      ));
    }
  } else if (candidate.source.dirty === null) {
    candidate.issues.source.push(makeIssue(
      'source_state_unknown',
      'Unknown',
      `${role} source cleanliness is unknown.`,
      `Attest ${role}.source.dirty (false for a clean build) before treating this candidate as verified.`,
      { role, field: 'source.dirty' },
    ));
  }

  if (candidate.observedAtMs === null) {
    candidate.issues.observations.push(makeIssue(
      'observation_time_missing_or_invalid',
      'Unknown',
      `${role}.observedAt is missing or not a zone-qualified ISO-8601 timestamp.`,
      `Capture ${role} again with a valid observedAt and the injected clock.`,
      { role, field: 'observedAt' },
    ));
  }
  if (candidate.builtAtInvalid) {
    candidate.issues.testReceipt.push(makeIssue(
      'candidate_build_time_invalid',
      'Unknown',
      `${role}.builtAt is not a valid zone-qualified ISO-8601 timestamp.`,
      `Supply a valid ${role}.builtAt or omit it; do not use a guessed build time.`,
      { role, field: 'builtAt' },
    ));
  }

  // ---- optional package-manifest claims (existing V6.4 shape) -----------
  const manifest = candidate.manifest;
  if (manifest) {
    const mismatch = (code, field, expected, actual) => candidate.issues.identity.push(makeIssue(
      code,
      'Mismatched',
      `${role} package manifest ${field} (${JSON.stringify(actual)}) does not match the candidate (${JSON.stringify(expected)}).`,
      'Do not trust this artifact: regenerate the package manifest from the committed build and re-attest installed/running hashes.',
      { role, field, expected, actual },
    ));

    if (manifest.schema !== undefined && manifest.schema !== 1) {
      mismatch('manifest_schema_mismatch', 'schema', 1, manifest.schema);
    }
    const manifestChannel = normalizeChannel(manifest.channel);
    if (manifestChannel !== null && candidate.channel !== null && manifestChannel !== candidate.channel) {
      mismatch('manifest_channel_mismatch', 'channel', candidate.channel, manifestChannel);
    }
    const manifestVersion = ownText(manifest.version);
    if (manifestVersion !== null && candidate.version !== null && manifestVersion !== candidate.version) {
      mismatch('manifest_version_mismatch', 'version', candidate.version, manifestVersion);
    }
    const manifestBuild = normalizeBuild(manifest.build);
    if (manifestBuild !== null && candidate.build !== null && manifestBuild !== candidate.build) {
      mismatch('manifest_build_mismatch', 'build', candidate.build, manifestBuild);
    }
    if (manifest.bundleId !== undefined && candidate.bundleId !== null) {
      const value = ownText(manifest.bundleId);
      if (value !== null && value !== candidate.bundleId) mismatch('manifest_bundle_id_mismatch', 'bundleId', candidate.bundleId, value);
    }
    if (manifest.profileName !== undefined && candidate.profileName !== null) {
      const value = ownText(manifest.profileName);
      if (value !== null && value !== candidate.profileName) mismatch('manifest_profile_mismatch', 'profileName', candidate.profileName, value);
    }
    if (manifest.port !== undefined && candidate.port !== null) {
      const value = ownPort(manifest.port);
      if (value !== null && value !== candidate.port) mismatch('manifest_port_mismatch', 'port', candidate.port, value);
    }
    const manifestCommit = normalizeCommit(manifest.source?.commit);
    if (manifestCommit !== null && candidate.commit !== null && manifestCommit !== candidate.commit) {
      mismatch('manifest_commit_mismatch', 'source.commit', candidate.commit, manifestCommit);
    }
    if (manifest.source?.trackedDirty === true && candidate.source.dirty === false) {
      mismatch('manifest_source_conflict', 'source.trackedDirty', false, true);
    }
    if (isRecord(manifest.signing) || typeof manifest.signing === 'string') {
      const manifestSigning = normalizeSigning(manifest);
      if (manifestSigning.inconsistent) {
        candidate.issues.identity.push(makeIssue(
          'manifest_signing_mismatch',
          'Mismatched',
          `${role} package manifest signing claims conflict: ${manifestSigning.inconsistent}.`,
          'Do not trust this artifact: regenerate the package manifest from one consistent signing identity and re-attest the candidate.',
          { role, field: 'signing', fields: ['signing'] },
        ));
      } else if (candidate.signing && candidate.signingComplete
        && (manifestSigning.kind !== null || manifestSigning.teamIdentifier !== null || manifestSigning.signerId !== null)) {
        const comparisons = [
          ['kind', candidate.signing.kind, manifestSigning.kind],
          ['developerId', candidate.signing.developerId, manifestSigning.developerId],
          ['notarized', candidate.signing.notarized, manifestSigning.notarized],
          ['teamIdentifier', candidate.signing.teamIdentifier, manifestSigning.teamIdentifier],
          ['signerId', candidate.signing.signerId, manifestSigning.signerId],
        ];
        for (const [field, expected, actual] of comparisons) {
          if (actual !== null && expected !== actual) {
            mismatch('manifest_signing_mismatch', `signing.${field}`, expected, actual);
          }
        }
      }
    }

    const listedFiles = Array.isArray(manifest.files)
      ? manifest.files
      : (Array.isArray(manifest.app?.files) ? manifest.app.files : null);
    const declaredCount = ownInteger(manifest.fileCount, manifest.app?.fileCount);
    if (listedFiles && declaredCount !== null && declaredCount !== listedFiles.length) {
      mismatch('manifest_file_count_mismatch', 'fileCount', listedFiles.length, declaredCount);
    }
    const declaredBytes = ownInteger(manifest.totalBytes, manifest.app?.totalBytes);
    if (listedFiles && declaredBytes !== null && listedFiles.every((entry) => Number.isInteger(entry?.size))) {
      const sum = listedFiles.reduce((total, entry) => total + entry.size, 0);
      if (sum !== declaredBytes) mismatch('manifest_total_bytes_mismatch', 'totalBytes', sum, declaredBytes);
    }
  }

  return candidate;
}

function identityValue(candidate, field) {
  switch (field) {
    case 'effectiveFlags':
      return candidate.effectiveFlagsComplete ? serializeFlags(candidate.effectiveFlags) : null;
    case 'signing':
      return signingKey(candidate.signing);
    case 'databaseMigrationVersion':
      return candidate.databaseMigrationKey;
    default:
      return candidate[field];
  }
}

function identityDiff(left, right) {
  const fields = [];
  for (const field of IDENTITY_FIELDS) {
    const a = identityValue(left, field);
    const b = identityValue(right, field);
    if (a !== null && b !== null && a !== b) fields.push(field);
  }
  return fields;
}

function candidateSummary(candidate) {
  if (!candidate || !candidate.present) return null;
  return {
    version: candidate.version,
    build: candidate.build,
    commit: candidate.commit,
    channel: candidate.channel,
    artifactSha256: candidate.artifactSha256,
    packageManifestSha256: candidate.packageManifestSha256,
    databaseMigrationVersion: candidate.databaseMigrationVersion,
    databaseMigrationOrdinal: candidate.databaseMigrationOrdinal,
    databaseMigrationCount: candidate.databaseMigrationCount,
    effectiveFlags: candidate.effectiveFlags === null ? null : { ...candidate.effectiveFlags },
    effectiveFlagUnknownKeys: [...candidate.effectiveFlagUnknownKeys],
    signing: signingSummary(candidate.signing),
    bundleId: candidate.bundleId,
    profileName: candidate.profileName,
    port: candidate.port,
    executablePath: candidate.executablePath,
    observedAt: iso(candidate.observedAtMs),
    builtAt: iso(candidate.builtAtMs),
    source: {
      dirty: candidate.source.dirty,
      patched: candidate.source.patched,
    },
    identityComplete: candidate.identityComplete,
  };
}

function buildCheck(id, label, issues, evidence, passReason) {
  if (issues.length === 0) {
    return {
      id,
      label,
      status: 'Verified',
      ok: true,
      reasonCode: null,
      reason: passReason,
      remedy: null,
      findings: [],
      evidence,
    };
  }
  const status = worstStatus(issues.map((issue) => issue.status));
  const primary = issues.find((issue) => issue.status === status) ?? issues[0];
  return {
    id,
    label,
    status,
    ok: status === 'Verified',
    reasonCode: primary.code,
    reason: primary.message,
    remedy: { code: primary.code, message: primary.remedy },
    findings: issues.map((issue) => ({
      code: issue.code,
      status: issue.status,
      message: issue.message,
      ...(issue.role !== undefined ? { role: issue.role } : {}),
      ...(issue.fields !== undefined ? { fields: [...issue.fields] } : {}),
    })),
    evidence,
  };
}

// ---------------------------------------------------------------------------
// Signing assessment (shared by installed signing check and available update)
// ---------------------------------------------------------------------------

function signingIdentityTrustIssues(signing, role, codePrefix, policy) {
  const issues = [];
  const trustedTeams = policy?.trustedTeamIdentifiers ?? null;
  if (trustedTeams !== null) {
    if (signing.teamIdentifier === null) {
      issues.push(makeIssue(
        `${codePrefix}signing_team_identity_unknown`,
        'Unknown',
        `${role} has no attested Developer ID teamIdentifier; policy.trustedTeamIdentifiers cannot be satisfied.`,
        `Attest the ${role} Developer ID teamIdentifier from caller codesign evidence (this evaluator does not read a certificate chain) and re-evaluate.`,
        { role, field: 'signing.teamIdentifier' },
      ));
    } else if (!trustedTeams.includes(signing.teamIdentifier)) {
      issues.push(makeIssue(
        `${codePrefix}signing_team_untrusted`,
        'Mismatched',
        `${role} Developer ID teamIdentifier ${JSON.stringify(signing.teamIdentifier)} is not in the caller-supplied trusted team set.`,
        `Only ship ${role} builds signed by a trusted team (${trustedTeams.join(', ') || 'none configured'}); re-sign the exact artifact, verify it and re-run the receipt.`,
        { role, field: 'signing.teamIdentifier', teamIdentifier: signing.teamIdentifier },
      ));
    }
  }
  const trustedSigners = policy?.trustedSignerIds ?? null;
  if (trustedSigners !== null) {
    if (signing.signerId === null) {
      issues.push(makeIssue(
        `${codePrefix}signing_signer_identity_unknown`,
        'Unknown',
        `${role} has no attested signerId; policy.trustedSignerIds cannot be satisfied.`,
        `Attest the ${role} signerId from caller codesign evidence (this evaluator does not read a certificate chain) and re-evaluate.`,
        { role, field: 'signing.signerId' },
      ));
    } else if (!trustedSigners.includes(signing.signerId)) {
      issues.push(makeIssue(
        `${codePrefix}signing_signer_untrusted`,
        'Mismatched',
        `${role} signerId ${JSON.stringify(signing.signerId)} is not in the caller-supplied trusted signer set.`,
        `Only ship ${role} builds signed by a trusted signer (${trustedSigners.join(', ') || 'none configured'}); re-sign the exact artifact, verify it and re-run the receipt.`,
        { role, field: 'signing.signerId', signerId: signing.signerId },
      ));
    }
  }
  return issues;
}

function assessSigning(candidate, role, codePrefix = '', policy = null) {
  const issues = [];
  if (!candidate || !candidate.present || !candidate.signing) {
    issues.push(makeIssue(
      `${codePrefix}signing_state_unknown`,
      'Unknown',
      `${role} signing state is not attested.`,
      `Attest ${role} signature kind, signature verification, Developer ID and notarization before claiming release provenance.`,
      { role },
    ));
    return issues;
  }
  const signing = candidate.signing;
  if (signing.inconsistent) {
    issues.push(makeIssue(
      `${codePrefix}signing_claim_inconsistent`,
      'Mismatched',
      `${role} signing claims conflict: ${signing.inconsistent}.`,
      `Re-read ${role} codesign/notary evidence and correct the conflicting signing fields.`,
      { role },
    ));
    return issues;
  }
  if (signing.kind === null || signing.kind === 'unknown') {
    issues.push(makeIssue(
      `${codePrefix}signing_state_unknown`,
      'Unknown',
      `${role} signing kind is unknown.`,
      `Attest ${role} signing as Developer ID or ad-hoc; an unknown state is never release-verified.`,
      { role },
    ));
    return issues;
  }
  if (signing.kind === 'unsigned') {
    issues.push(makeIssue(
      `${codePrefix}signing_unsigned`,
      'Blocked',
      `${role} is unsigned.`,
      `Sign ${role} with a Developer ID certificate, verify the signature, notarize and staple it, then rebuild the test receipt.`,
      { role },
    ));
    return issues;
  }
  if (signing.verified === false) {
    issues.push(makeIssue(
      `${codePrefix}signing_signature_invalid`,
      'Blocked',
      `${role} signature verification failed.`,
      `Do not run or ship ${role}: re-sign with a valid Developer ID certificate and re-verify the exact artifact.`,
      { role },
    ));
    return issues;
  }
  if (signing.verified === null) {
    issues.push(makeIssue(
      `${codePrefix}signing_signature_unverified`,
      'Unknown',
      `${role} signature has not been verified.`,
      `Run codesign verification against the exact ${role} artifact and attest the result.`,
      { role },
    ));
    return issues;
  }
  if (signing.kind === 'ad-hoc') {
    issues.push(makeIssue(
      `${codePrefix}signing_ad_hoc`,
      'Limited',
      `${role} is ad-hoc signed (not Developer ID signed and not notarized).`,
      `Ad-hoc builds are local development only. For a verified release use a Developer ID-signed, notarized and stapled build, then obtain a fresh test receipt.`,
      { role },
    ));
    return issues;
  }
  if (signing.kind === 'developer-id') {
    if (signing.developerId !== true) {
      issues.push(makeIssue(
        `${codePrefix}signing_claim_inconsistent`,
        'Mismatched',
        `${role} claims developer-id signing without Developer ID identity.`,
        `Re-check ${role} codesign authority/team and correct the signing attestation.`,
        { role },
      ));
    }
    for (const issue of signingIdentityTrustIssues(signing, role, codePrefix, policy)) issues.push(issue);
    if (signing.notarized === null) {
      issues.push(makeIssue(
        `${codePrefix}signing_notarization_unknown`,
        'Unknown',
        `${role} notarization state is unknown.`,
        `Attest notarization for the Developer ID-signed ${role} artifact (notary acceptance and stapled ticket).`,
        { role },
      ));
    } else if (signing.notarized === false) {
      issues.push(makeIssue(
        `${codePrefix}signing_notarization_missing`,
        'Limited',
        `${role} is Developer ID signed but not notarized.`,
        `Submit the exact ${role} artifact for notarization, staple the ticket, verify Gatekeeper, then obtain a fresh test receipt.`,
        { role },
      ));
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Main evaluator
// ---------------------------------------------------------------------------

export function evaluateReleaseProvenance(input) {
  if (!isRecord(input)) {
    throw new ReleaseProvenanceError('release-provenance/invalid-input', 'input must be a plain object');
  }
  const nowMs = toTimeMs(input.now);
  if (nowMs === null) {
    throw new ReleaseProvenanceError(
      'release-provenance/invalid-now',
      'input.now must be epoch ms, a Date, or a zone-qualified ISO-8601 string',
    );
  }
  const policy = normalizePolicy(input.policy);
  const rawReceipt = input.testReceipt;
  const receiptPresent = isRecord(rawReceipt);
  const receiptCandidateRaw = receiptPresent ? rawReceipt.candidate : null;

  const candidates = {};
  for (const role of RELEASE_PROVENANCE_ROLES) {
    candidates[role] = describeCandidate(input[role], role, policy);
  }
  const receiptCandidate = describeCandidate(receiptCandidateRaw, 'testReceipt.candidate', policy);

  // ---- observations ------------------------------------------------------
  const observationIssues = [];
  for (const role of RELEASE_PROVENANCE_ROLES) {
    const candidate = candidates[role];
    if (!candidate.present) {
      observationIssues.push(makeIssue(
        'observation_missing',
        'Unknown',
        `No ${role} record was supplied.`,
        `Capture the ${role} candidate identity, channel placement, source state and observedAt; do not infer it from another record.`,
        { role },
      ));
      continue;
    }
    for (const issue of candidate.issues.observations) observationIssues.push(issue);
    if (candidate.observedAtMs !== null) {
      const ageMs = nowMs - candidate.observedAtMs;
      if (candidate.observedAtMs > nowMs + policy.futureSkewMs) {
        observationIssues.push(makeIssue(
          'observation_from_future',
          'Unknown',
          `${role}.observedAt is in the future by ${candidate.observedAtMs - nowMs} ms beyond allowed skew.`,
          `Re-capture ${role} with the injected clock; a future observation is not evidence.`,
          { role },
        ));
      } else if (ageMs > policy.maxObservationAgeMs) {
        observationIssues.push(makeIssue(
          'observation_stale',
          'Unknown',
          `${role} observation is ${ageMs} ms old, beyond maxObservationAgeMs=${policy.maxObservationAgeMs}.`,
          `Re-observe ${role} and evaluate again now; stale records are not current provenance.`,
          { role },
        ));
      }
    }
  }
  const observationsCheck = buildCheck(
    'observations',
    'Fresh installed, running, available and tested records',
    observationIssues,
    {
      evaluatedAt: iso(nowMs),
      observed: Object.fromEntries(RELEASE_PROVENANCE_ROLES.map((role) => [role, iso(candidates[role].observedAtMs)])),
      maxObservationAgeMs: policy.maxObservationAgeMs,
      futureSkewMs: policy.futureSkewMs,
    },
    'All four records were observed within the allowed freshness window.',
  );

  // ---- test receipt ------------------------------------------------------
  const receiptIssues = [];
  let receiptOutcome = null;
  let receiptId = null;
  let receiptTestedAtMs = null;
  let receiptAgeMs = null;
  if (!receiptPresent) {
    receiptIssues.push(makeIssue(
      'test_receipt_missing',
      'Unknown',
      'No test receipt was supplied.',
      'Run the exact installed candidate through its qualified tests and supply the passed receipt (id, testedAt, outcome, candidate).',
      {},
    ));
  } else {
    receiptId = ownText(rawReceipt.id);
    receiptOutcome = typeof rawReceipt.outcome === 'string' ? rawReceipt.outcome.trim().toLowerCase() : null;
    receiptTestedAtMs = toTimeMs(rawReceipt.testedAt);
    if (receiptId === null) {
      receiptIssues.push(makeIssue(
        'test_receipt_id_missing',
        'Unknown',
        'The test receipt has no id.',
        'Record a verifiable test receipt id tied to the exact candidate run.',
        {},
      ));
    }
    if (!isRecord(rawReceipt.candidate)) {
      receiptIssues.push(makeIssue(
        'test_receipt_candidate_missing',
        'Unknown',
        'The test receipt does not identify the tested candidate.',
        'Attach the exact tested candidate identity (version, build, commit, channel, artifact SHA-256, manifest, migration, flags, signing) to the receipt.',
        {},
      ));
    }
    if (receiptTestedAtMs === null) {
      receiptIssues.push(makeIssue(
        'test_receipt_time_missing_or_invalid',
        'Unknown',
        'testReceipt.testedAt is missing or not a zone-qualified ISO-8601 timestamp.',
        'Capture the exact test run time and re-evaluate with the injected clock.',
        {},
      ));
    } else {
      receiptAgeMs = nowMs - receiptTestedAtMs;
      if (receiptTestedAtMs > nowMs + policy.futureSkewMs) {
        receiptIssues.push(makeIssue(
          'test_receipt_from_future',
          'Unknown',
          'The test receipt timestamp is in the future beyond allowed clock skew.',
          'Use a real past/current test run time; a future receipt is not evidence.',
          {},
        ));
      } else if (receiptAgeMs > policy.maxTestReceiptAgeMs) {
        receiptIssues.push(makeIssue(
          'test_receipt_stale',
          'Unknown',
          `The test receipt is ${receiptAgeMs} ms old, beyond maxTestReceiptAgeMs=${policy.maxTestReceiptAgeMs}.`,
          'Re-run the exact-candidate tests now and attach the fresh passed receipt; old green results are not current provenance.',
          {},
        ));
      }
      const builtTimes = [
        ['installed', candidates.installed.builtAtMs],
        ['running', candidates.running.builtAtMs],
        ['tested', candidates.tested.builtAtMs],
        ['testReceipt.candidate', receiptCandidate.builtAtMs],
      ];
      for (const [role, builtAtMs] of builtTimes) {
        if (builtAtMs !== null && receiptTestedAtMs < builtAtMs) {
          receiptIssues.push(makeIssue(
            'test_receipt_predates_candidate',
            'Mismatched',
            `The test receipt (${iso(receiptTestedAtMs)}) predates the ${role} candidate build (${iso(builtAtMs)}).`,
            'Re-test the rebuilt candidate; a receipt from before the build cannot attest it.',
            { role },
          ));
        }
      }
    }
    if (receiptOutcome === null) {
      receiptIssues.push(makeIssue(
        'test_receipt_outcome_missing',
        'Unknown',
        'testReceipt.outcome is missing.',
        'Record the test outcome; only a passed exact-candidate receipt can support Verified.',
        {},
      ));
    } else if (receiptOutcome === 'failed' || receiptOutcome === 'error') {
      receiptIssues.push(makeIssue(
        'test_receipt_failed',
        'Blocked',
        `The exact-candidate test outcome is ${receiptOutcome}.`,
        'Do not ship this artifact. Fix the failure, rebuild, retest and attach a passed receipt.',
        {},
      ));
    } else if (receiptOutcome !== 'passed') {
      receiptIssues.push(makeIssue(
        'test_receipt_not_passed',
        'Unknown',
        `The test receipt outcome is ${receiptOutcome}, not passed.`,
        'A skipped or otherwise non-passed test is not a pass. Run the required exact-candidate tests and attach a passed receipt.',
        {},
      ));
    }
  }
  const testReceiptCheck = buildCheck(
    'testReceipt',
    'Fresh passed test receipt for the exact candidate',
    receiptIssues,
    {
      present: receiptPresent,
      id: receiptId,
      outcome: receiptOutcome,
      testedAt: iso(receiptTestedAtMs),
      ageMs: receiptAgeMs,
      maxTestReceiptAgeMs: policy.maxTestReceiptAgeMs,
      futureSkewMs: policy.futureSkewMs,
      candidateComplete: receiptCandidate.identityComplete,
    },
    'A fresh passed test receipt with an identified candidate is present.',
  );

  // ---- identity ----------------------------------------------------------
  const identityIssues = [];
  for (const issue of candidates.installed.issues.identity) identityIssues.push(issue);
  for (const issue of candidates.running.issues.identity) identityIssues.push(issue);
  for (const issue of candidates.tested.issues.identity) identityIssues.push(issue);
  for (const issue of receiptCandidate.issues.identity) identityIssues.push(issue);
  // An available candidate is not expected to equal installed, but its
  // identity must itself be complete before its compatibility is judged.
  for (const issue of candidates.available.issues.identity) identityIssues.push(issue);

  function addPairDiff(leftCandidate, rightCandidate, leftRole, rightRole, code) {
    if (!leftCandidate.present || !rightCandidate.present) return;
    const fields = identityDiff(leftCandidate, rightCandidate);
    if (fields.length === 0) return;
    identityIssues.push(makeIssue(
      code,
      'Mismatched',
      `${leftRole} and ${rightRole} candidate identities differ: ${fields.join(', ')}.`,
      `Re-observe ${leftRole} and ${rightRole}; ensure the exact same artifact is installed, running and tested. Never silently replace the pinned production build.`,
      { role: rightRole, fields },
    ));
  }
  addPairDiff(candidates.installed, candidates.running, 'installed', 'running', 'installed_running_mismatch');
  addPairDiff(candidates.installed, candidates.tested, 'installed', 'tested', 'installed_tested_mismatch');
  addPairDiff(candidates.installed, receiptCandidate, 'installed', 'testReceipt.candidate', 'installed_receipt_candidate_mismatch');
  addPairDiff(candidates.tested, receiptCandidate, 'tested', 'testReceipt.candidate', 'tested_receipt_candidate_mismatch');

  const allIdentityComplete = [
    candidates.installed, candidates.running, candidates.available, candidates.tested, receiptCandidate,
  ].every((candidate) => candidate.present && candidate.identityComplete);
  const allRolesMatchInstalled = allIdentityComplete
    && identityDiff(candidates.installed, candidates.running).length === 0
    && identityDiff(candidates.installed, candidates.available).length === 0
    && identityDiff(candidates.installed, candidates.tested).length === 0
    && identityDiff(candidates.installed, receiptCandidate).length === 0;

  const identityCheck = buildCheck(
    'identity',
    'Exact candidate identity (installed, running, tested, receipt)',
    identityIssues,
    {
      fields: [...IDENTITY_FIELDS],
      differences: {
        'installed→running': identityDiff(candidates.installed, candidates.running),
        'installed→tested': identityDiff(candidates.installed, candidates.tested),
        'installed→receipt': identityDiff(candidates.installed, receiptCandidate),
        'installed→available': identityDiff(candidates.installed, candidates.available),
        'tested→receipt': identityDiff(candidates.tested, receiptCandidate),
      },
      allRolesMatchInstalled,
    },
    'Installed, running, tested and test-receipt candidate identities match exactly.',
  );

  // ---- channel isolation -------------------------------------------------
  const channelIssues = [];
  for (const role of RELEASE_PROVENANCE_ROLES) {
    const candidate = candidates[role];
    if (!candidate.present) continue;
    for (const issue of candidate.issues.channel) channelIssues.push(issue);
    if (!candidate.channel) continue;
    const plan = policy.channelPlan[candidate.channel];
    if (!plan) continue;
    if (candidate.bundleId !== null && candidate.bundleId !== plan.bundleId) {
      channelIssues.push(makeIssue(
        'bundle_id_channel_mismatch',
        'Mismatched',
        `${role} bundleId ${candidate.bundleId} does not belong to the ${candidate.channel} channel (${plan.bundleId}).`,
        `Launch the installed ${candidate.channel} bundle ${plan.bundleId}; never mix Stable, Beta and Development bundles, profiles or ports.`,
        { role, field: 'bundleId' },
      ));
    }
    if (candidate.profileName !== null && candidate.profileName !== plan.profileName) {
      channelIssues.push(makeIssue(
        'profile_channel_mismatch',
        'Mismatched',
        `${role} profile ${candidate.profileName} does not belong to the ${candidate.channel} channel (${plan.profileName}).`,
        `Use the ${candidate.channel} profile ${plan.profileName}; do not point a channel at another channel's state directory.`,
        { role, field: 'profileName' },
      ));
    }
    if (candidate.port !== null && candidate.port !== plan.port) {
      channelIssues.push(makeIssue(
        'port_channel_mismatch',
        'Mismatched',
        `${role} port ${candidate.port} does not belong to the ${candidate.channel} channel (${plan.port}).`,
        `Use the ${candidate.channel} loopback port ${plan.port}; do not reuse or collide with another channel's port.`,
        { role, field: 'port' },
      ));
    }
  }

  if (candidates.installed.present && candidates.running.present) {
    const left = candidates.installed;
    const right = candidates.running;
    if (left.executablePath !== null && right.executablePath !== null && left.executablePath !== right.executablePath) {
      channelIssues.push(makeIssue(
        'running_executable_path_mismatch',
        'Mismatched',
        `running executable ${right.executablePath} is not the installed executable ${left.executablePath}.`,
        `Quit the stray runtime and launch the pinned installed executable ${left.executablePath}; verify the Dock pin points at it.`,
        { role: 'running', field: 'executablePath' },
      ));
    }
    for (const field of ['bundleId', 'profileName', 'port']) {
      const a = left[field];
      const b = right[field];
      if (a !== null && b !== null && a !== b) {
        channelIssues.push(makeIssue(
          'installed_running_placement_mismatch',
          'Mismatched',
          `installed and running ${field} differ (${a} vs ${b}).`,
          `Restart the installed ${left.channel ?? 'matching'} bundle with its own profile and port; do not reuse another channel's placement.`,
          { role: 'running', fields: [field] },
        ));
      }
    }
  }

  const usage = new Map();
  for (const role of RELEASE_PROVENANCE_ROLES) {
    const candidate = candidates[role];
    if (!candidate.present || !candidate.channel) continue;
    for (const field of ['bundleId', 'profileName', 'port']) {
      const value = candidate[field];
      if (value === null || value === undefined) continue;
      const key = `${field}:${value}`;
      if (!usage.has(key)) usage.set(key, new Map());
      const channels = usage.get(key);
      if (!channels.has(candidate.channel)) channels.set(candidate.channel, []);
      channels.get(candidate.channel).push(role);
    }
  }
  for (const [key, channels] of usage) {
    if (channels.size < 2) continue;
    const [field] = key.split(':');
    const sharedBy = [...channels.entries()].flatMap(([channel, roles]) => roles.map((role) => ({ role, channel })));
    channelIssues.push(makeIssue(
      'cross_channel_collision',
      'Mismatched',
      `${field} is shared across channels: ${sharedBy.map((entry) => `${entry.role}(${entry.channel})`).join(', ')}.`,
      `Give every channel distinct bundle IDs, profile directories and ports (${
        RELEASE_CHANNELS.map((channel) => {
          const plan = policy.channelPlan[channel];
          return `${channel} ${plan.bundleId}/${plan.profileName}/${plan.port}`;
        }).join('; ')
      }).`,
      { role: 'multiple', field },
    ));
  }

  const channelCheck = buildCheck(
    'channelIsolation',
    'Channel bundle, profile, port and executable isolation (Stable, Beta, Development)',
    channelIssues,
    {
      channelPlan: Object.fromEntries(RELEASE_CHANNELS.map((channel) => [
        channel, { ...policy.channelPlan[channel] },
      ])),
      placements: Object.fromEntries(RELEASE_PROVENANCE_ROLES.map((role) => {
        const c = candidates[role];
        return [role, {
          channel: c.channel,
          bundleId: c.bundleId,
          profileName: c.profileName,
          port: c.port,
          executablePath: c.executablePath,
        }];
      })),
    },
    'Each channel uses its own bundle ID, profile and port; running uses the installed executable.',
  );

  // ---- database migration ------------------------------------------------
  const databaseIssues = [];
  const databaseRoles = [
    ['installed', candidates.installed],
    ['running', candidates.running],
    ['tested', candidates.tested],
    ['testReceipt.candidate', receiptCandidate],
  ];
  for (const [role, candidate] of databaseRoles) {
    if (!candidate.present) continue;
    if (candidate.databaseMigrationVersion === null) {
      databaseIssues.push(makeIssue(
        'database_migration_missing',
        'Unknown',
        `${role} database migration version is not attested.`,
        `Observe the ${role} database migration head (schema_migrations.version) and attest it.`,
        { role },
      ));
      continue;
    }
    if (candidate.expectedDatabaseMigrationVersion !== null
      && candidate.expectedDatabaseMigrationKey !== candidate.databaseMigrationKey) {
      databaseIssues.push(makeIssue(
        'database_schema_mismatch',
        'Mismatched',
        `${role} database migration ${candidate.databaseMigrationVersion} does not match the artifact's expected migration ${candidate.expectedDatabaseMigrationVersion}.`,
        `Migrate or restore the database to the migration required by the installed artifact before running; back up first.`,
        { role, fields: ['databaseMigrationVersion', 'expectedDatabaseMigrationVersion'] },
      ));
    }
    if (candidate.databaseMigrationCount !== null && candidate.databaseMigrationOrdinal !== null
      && (candidate.databaseMigrationCount > candidate.databaseMigrationOrdinal
        || (candidate.databaseMigrationOrdinal > 0 && candidate.databaseMigrationCount === 0))) {
      databaseIssues.push(makeIssue(
        'database_migration_count_inconsistent',
        'Mismatched',
        `${role} applied migration count ${candidate.databaseMigrationCount} is inconsistent with migration head ${candidate.databaseMigrationVersion} (ordinal ${candidate.databaseMigrationOrdinal}).`,
        'Re-read schema_migrations: the applied-row count cannot exceed the head ordinal and cannot be zero when a head is reported.',
        { role, fields: ['databaseMigrationVersion', 'databaseMigrationCount'] },
      ));
    }
  }
  for (const [otherRole, other] of databaseRoles.slice(1)) {
    if (!candidates.installed.present || !other.present) continue;
    const differs = migrationIdentityDiff(candidates.installed, other);
    if (differs.length > 0) {
      const headDiffers = differs.includes('databaseMigrationVersion');
      databaseIssues.push(makeIssue(
        'database_migration_mismatch',
        'Mismatched',
        headDiffers
          ? `installed database migration ${candidates.installed.databaseMigrationVersion} differs from ${otherRole} ${other.databaseMigrationVersion}.`
          : `installed applied migration count ${candidates.installed.databaseMigrationCount} differs from ${otherRole} ${other.databaseMigrationCount} for the same migration head ${candidates.installed.databaseMigrationVersion}.`,
        `Do not run the mismatched database. Back it up and migrate to the installed candidate's expected migration, or restore the matching backup; never silently downgrade.`,
        { role: otherRole, fields: differs },
      ));
    }
  }
  const databaseCheck = buildCheck(
    'database',
    'Database migration matches the installed and tested candidate',
    databaseIssues,
    {
      installed: candidates.installed.databaseMigrationVersion,
      running: candidates.running.databaseMigrationVersion,
      tested: candidates.tested.databaseMigrationVersion,
      receipt: receiptCandidate.databaseMigrationVersion,
    },
    'Installed, running and tested candidates use the same database migration version.',
  );

  // ---- source ------------------------------------------------------------
  const sourceIssues = [];
  for (const role of RELEASE_PROVENANCE_ROLES) {
    const candidate = candidates[role];
    if (!candidate.present) continue;
    for (const issue of candidate.issues.source) sourceIssues.push(issue);
  }
  const sourceCheck = buildCheck(
    'source',
    'Clean committed source (no dirty tree or patches)',
    sourceIssues,
    Object.fromEntries(RELEASE_PROVENANCE_ROLES.map((role) => {
      const c = candidates[role];
      return [role, { dirty: c.source.dirty, patched: c.source.patched }];
    })),
    'All records attest a clean source tree with no uncommitted patches.',
  );

  // ---- signing (installed) ----------------------------------------------
  const signingIssues = assessSigning(candidates.installed, 'installed', '', policy);
  const signingCheck = buildCheck(
    'signing',
    'Developer ID signature verified and notarized',
    signingIssues,
    signingSummary(candidates.installed.signing),
    'Installed candidate is Developer ID signed, signature verified and notarized.',
  );

  // ---- update compatibility ---------------------------------------------
  const updateIssues = [];
  const updateEvidence = {
    kind: 'unknown',
    installedVersion: candidates.installed.version,
    availableVersion: candidates.available.version,
    matchesInstalled: false,
    requiresForwardMigration: false,
    databaseCompatible: null,
    availableSignature: signingSummary(candidates.available.signing),
  };
  if (!candidates.available.present) {
    updateIssues.push(makeIssue(
      'available_missing',
      'Unknown',
      'No available candidate record was supplied.',
      'Read the available release candidate from the update channel; do not infer availability from the installed build.',
      {},
    ));
  } else {
    const installedC = candidates.installed;
    const availableC = candidates.available;
    if (availableC.channel !== null && installedC.channel !== null && availableC.channel !== installedC.channel) {
      updateIssues.push(makeIssue(
        'available_channel_mismatch',
        'Mismatched',
        `available candidate is on the ${availableC.channel} channel but installed is ${installedC.channel}.`,
        'Do not update across channels in place. Install the other channel as its own app bundle with its own profile and port.',
        { role: 'available' },
      ));
      updateEvidence.kind = 'channel_change';
    } else if (availableC.identityComplete && installedC.identityComplete) {
      const diff = identityDiff(installedC, availableC);
      if (installedC.signing && availableC.signing
        && installedC.signing.complete && availableC.signing.complete) {
        for (const field of ['teamIdentifier', 'signerId']) {
          const installedValue = installedC.signing[field];
          const availableValue = availableC.signing[field];
          if (installedValue !== null && availableValue !== null && installedValue !== availableValue) {
            updateIssues.push(makeIssue(
              'available_signing_identity_mismatch',
              'Mismatched',
              `available ${field} ${JSON.stringify(availableValue)} differs from installed ${field} ${JSON.stringify(installedValue)}.`,
              `Do not install a build signed by a different ${field}; obtain a candidate signed by the same trusted identity as the installed app, then re-test it.`,
              { role: 'available', fields: [`signing.${field}`], installed: installedValue, available: availableValue },
            ));
          } else if (installedValue !== null && availableValue === null) {
            updateIssues.push(makeIssue(
              'available_signing_identity_unknown',
              'Unknown',
              `available signing does not attest ${field}; it cannot be shown to match installed ${field} ${JSON.stringify(installedValue)}.`,
              `Attest the available candidate's ${field} from caller codesign evidence and re-evaluate the upgrade.`,
              { role: 'available', fields: [`signing.${field}`] },
            ));
          }
        }
      }
      if (diff.length === 0) {
        updateEvidence.kind = 'up_to_date';
        updateEvidence.matchesInstalled = true;
      } else {
        const installedVersion = parseVersion(installedC.version);
        const availableVersion = parseVersion(availableC.version);
        if (installedVersion === null || availableVersion === null) {
          updateIssues.push(makeIssue(
            'available_version_invalid',
            'Unknown',
            `Cannot compare versions "${installedC.version}" and "${availableC.version}" as numeric semver.`,
            'Attest full numeric semantic versions for installed and available candidates; do not guess update direction.',
            {},
          ));
        } else {
          const comparison = compareVersions(availableVersion, installedVersion);
          if (comparison < 0) {
            updateEvidence.kind = 'downgrade';
            updateIssues.push(makeIssue(
              'downgrade_not_safe',
              'Blocked',
              `available ${availableC.version} is older than installed ${installedC.version}.`,
              'Do not install a downgrade over the pinned production build. Only an explicit signed rollback with backup restore and matching older schema is allowed.',
              { role: 'available' },
            ));
          } else if (comparison === 0) {
            updateEvidence.kind = 'same_version_different_artifact';
            updateIssues.push(makeIssue(
              'same_version_different_artifact',
              'Mismatched',
              `available ${availableC.version} has the same version as installed but a different candidate identity.`,
              'Do not replace an installed artifact with a same-version rebuild. Freeze one immutable candidate and bump version/build before publishing.',
              { role: 'available', fields: diff },
            ));
          } else {
            updateEvidence.kind = 'upgrade';
            const installedOrdinal = installedC.databaseMigrationOrdinal;
            const availableOrdinal = availableC.databaseMigrationOrdinal;
            if (installedOrdinal === null || availableOrdinal === null) {
              updateIssues.push(makeIssue(
                'available_database_migration_unknown',
                'Unknown',
                'The database migration ordering for the available upgrade cannot be determined.',
                'Attest numeric migration versions for installed and available candidates before approving an upgrade.',
                { role: 'available' },
              ));
              updateEvidence.databaseCompatible = null;
            } else if (availableOrdinal < installedOrdinal) {
              updateEvidence.databaseCompatible = false;
              updateIssues.push(makeIssue(
                'database_downgrade_not_safe',
                'Blocked',
                `available candidate requires database migration ${availableC.databaseMigrationVersion} but installed data is at ${installedC.databaseMigrationVersion}.`,
                'Do not install a build whose database migration is older than the current data. Keep the installed version or use an explicit rollback procedure that restores a compatible backup.',
                { role: 'available' },
              ));
            } else if (availableOrdinal > installedOrdinal) {
              updateEvidence.requiresForwardMigration = true;
              updateEvidence.databaseCompatible = true;
            } else {
              updateEvidence.databaseCompatible = true;
            }
            if (availableOrdinal !== null && availableOrdinal >= installedOrdinal) {
              const availableSigningIssues = assessSigning(availableC, 'available', 'available_', policy);
              for (const issue of availableSigningIssues) updateIssues.push(issue);
              updateIssues.push(makeIssue(
                'upgrade_requires_exact_candidate_test',
                'Limited',
                updateEvidence.requiresForwardMigration
                  ? `An upgrade to ${availableC.version} is available but requires a forward database migration and exact-candidate packaged UI smoke before install.`
                  : `An upgrade to ${availableC.version} is available but is not the installed/tested candidate.`,
                'Back up first (and migrate forward only if required), then run the exact available candidate through its packaged UI smoke and update receipt; install explicitly, never silently replace the pinned production build.',
                { role: 'available' },
              ));
            }
          }
        }
      }
    } else if (!availableC.identityComplete) {
      updateIssues.push(makeIssue(
        'available_identity_incomplete',
        'Unknown',
        'The available candidate identity is incomplete, so update compatibility cannot be assessed.',
        'Attest the available candidate version, build, commit, channel, hashes, migration, flags and signing.',
        { role: 'available' },
      ));
    } else {
      updateIssues.push(makeIssue(
        'installed_identity_incomplete_for_update',
        'Unknown',
        'The installed candidate identity is incomplete, so update compatibility cannot be assessed.',
        'Re-observe the complete installed candidate identity before comparing it with the available release.',
        { role: 'installed' },
      ));
    }
  }
  const updateCheck = buildCheck(
    'update',
    'Safe update / migration / downgrade compatibility',
    updateIssues,
    updateEvidence,
    'No newer or different candidate is offered; installed candidate is the available candidate.',
  );

  // ---- pinned Dock executable recommendation ----------------------------
  const installedExecutable = candidates.installed.executablePath;
  const dockPinReport = {
    state: 'not_attested',
    recommendedExecutablePath: installedExecutable,
    recommendedBundleId: candidates.installed.bundleId,
    pinnedExecutablePath: null,
    pinnedBundleId: null,
    recommendation: installedExecutable !== null && candidates.installed.bundleId !== null
      ? `Pin exactly "${installedExecutable}" for ${candidates.installed.channel ?? 'the installed'} channel (${candidates.installed.bundleId}); do not pin another channel, a staging build or the bundled Node runtime.`
      : 'Cannot recommend a Dock executable until installed.executablePath and installed.bundleId are attested.',
  };
  let dockPinCheck = null;
  if (input.dockPin !== undefined && input.dockPin !== null) {
    const dockIssues = [];
    const dock = isRecord(input.dockPin) ? input.dockPin : null;
    const pinnedPath = ownText(dock?.pinnedExecutablePath, dock?.executablePath);
    const pinnedBundleId = ownText(dock?.pinnedBundleId, dock?.bundleId);
    dockPinReport.pinnedExecutablePath = pinnedPath;
    dockPinReport.pinnedBundleId = pinnedBundleId;
    if (dock === null) {
      dockIssues.push(makeIssue(
        'dock_pin_invalid',
        'Unknown',
        'dockPin attestation is not a plain object.',
        'Attest the actual pinned Dock executable path (and optional bundle id), or omit dockPin to receive only the recommendation.',
        {},
      ));
      dockPinReport.state = 'unknown';
    } else if (pinnedPath === null) {
      dockIssues.push(makeIssue(
        'dock_pin_path_missing',
        'Unknown',
        'dockPin.pinnedExecutablePath is missing.',
        `Read the actual pinned Dock executable and compare it with "${installedExecutable ?? 'the installed executable'}".`,
        {},
      ));
      dockPinReport.state = 'unknown';
    } else if (installedExecutable === null || candidates.installed.bundleId === null) {
      dockIssues.push(makeIssue(
        'dock_pin_unverifiable',
        'Unknown',
        'The installed executable path or bundle id is missing, so the pinned Dock executable cannot be checked.',
        'Attest installed.executablePath and installed.bundleId first, then re-read the pinned Dock item.',
        {},
      ));
      dockPinReport.state = 'unknown';
    } else if (pinnedPath !== installedExecutable) {
      dockIssues.push(makeIssue(
        'dock_pin_mismatch',
        'Mismatched',
        `Pinned Dock executable is "${pinnedPath}", not the installed executable "${installedExecutable}".`,
        `Re-pin the Dock to exactly "${installedExecutable}" (${candidates.installed.bundleId}); remove pins to other channels or the runtime node binary.`,
        { fields: ['pinnedExecutablePath'] },
      ));
      dockPinReport.state = 'mismatch';
    } else if (pinnedBundleId !== null && pinnedBundleId !== candidates.installed.bundleId) {
      dockIssues.push(makeIssue(
        'dock_pin_bundle_mismatch',
        'Mismatched',
        `Pinned Dock bundle id is "${pinnedBundleId}", not the installed bundle id "${candidates.installed.bundleId}".`,
        `Re-pin the Dock from the installed ${candidates.installed.channel ?? ''} app bundle (${candidates.installed.bundleId}).`,
        { fields: ['pinnedBundleId'] },
      ));
      dockPinReport.state = 'mismatch';
    } else {
      dockPinReport.state = 'match';
    }
    dockPinCheck = buildCheck(
      'dockPin',
      'Pinned Dock executable matches the installed executable',
      dockIssues,
      {
        pinnedExecutablePath: pinnedPath,
        recommendedExecutablePath: installedExecutable,
        pinnedBundleId,
        recommendedBundleId: candidates.installed.bundleId,
      },
      'Pinned Dock executable matches the installed executable.',
    );
  }

  // ---- aggregate ---------------------------------------------------------
  const checks = [
    observationsCheck,
    identityCheck,
    testReceiptCheck,
    channelCheck,
    databaseCheck,
    sourceCheck,
    signingCheck,
    updateCheck,
  ];
  if (dockPinCheck) checks.push(dockPinCheck);

  const status = worstStatus(checks.map((check) => check.status));
  const receiptCandidateMatches = candidates.installed.present
    && candidates.tested.present
    && candidates.installed.identityComplete
    && candidates.tested.identityComplete
    && identityDiff(candidates.installed, candidates.tested).length === 0
    && identityDiff(candidates.installed, receiptCandidate).length === 0
    && identityDiff(candidates.tested, receiptCandidate).length === 0;
  const receiptVerified = testReceiptCheck.status === 'Verified'
    && receiptPresent
    && receiptOutcome === 'passed'
    && receiptId !== null
    && receiptTestedAtMs !== null
    && isRecord(receiptCandidateRaw)
    && receiptCandidate.identityComplete
    && receiptCandidateMatches;
  // A defensive double check: never let a future refactor turn Verified on
  // without an exact identity match and a fresh passed receipt.
  const verified = status === 'Verified' && allRolesMatchInstalled && receiptVerified;
  const remedies = checks
    .filter((check) => check.status !== 'Verified' && check.remedy !== null)
    .map((check) => ({
      checkId: check.id,
      code: check.remedy.code,
      message: check.remedy.message,
    }));

  const report = {
    schema: RELEASE_PROVENANCE_SCHEMA,
    version: RELEASE_PROVENANCE_VERSION,
    evaluatedAt: iso(nowMs),
    evaluatedAtMs: nowMs,
    status,
    verified,
    exactCandidateMatch: allRolesMatchInstalled,
    testReceiptVerified: receiptVerified,
    candidate: candidateSummary(candidates.installed),
    roles: Object.fromEntries(RELEASE_PROVENANCE_ROLES.map((role) => [role, candidateSummary(candidates[role])])),
    testReceipt: {
      present: receiptPresent,
      id: receiptId,
      outcome: receiptOutcome,
      testedAt: iso(receiptTestedAtMs),
      ageMs: receiptAgeMs,
      maxTestReceiptAgeMs: policy.maxTestReceiptAgeMs,
      candidate: candidateSummary(receiptCandidate),
      verified: receiptVerified,
    },
    update: updateEvidence,
    dockPin: dockPinReport,
    checks,
    remedies,
    policy: {
      maxObservationAgeMs: policy.maxObservationAgeMs,
      maxTestReceiptAgeMs: policy.maxTestReceiptAgeMs,
      futureSkewMs: policy.futureSkewMs,
      requiredFlags: [...policy.requiredFlags],
      trustedTeamIdentifiers: policy.trustedTeamIdentifiers === null ? null : [...policy.trustedTeamIdentifiers],
      trustedSignerIds: policy.trustedSignerIds === null ? null : [...policy.trustedSignerIds],
      channelPlan: Object.fromEntries(RELEASE_CHANNELS.map((channel) => [
        channel, { ...policy.channelPlan[channel] },
      ])),
    },
    limitations: [...RELEASE_PROVENANCE_LIMITS],
  };
  return deepFreeze(report);
}

/**
 * Optional injected-clock wrapper. `clock` is called exactly once per
 * `evaluate`; no wall-clock fallback exists. Attestations are passed straight
 * through and never merged with ambient state.
 */
export function createReleaseProvenanceEvaluator(options = {}) {
  if (!isRecord(options)) {
    throw new ReleaseProvenanceError('release-provenance/invalid-options', 'options must be a plain object');
  }
  if (typeof options.clock !== 'function') {
    throw new ReleaseProvenanceError('release-provenance/invalid-clock', 'options.clock must be a function returning epoch ms, Date or a zone-qualified ISO-8601 string');
  }
  const fixedPolicy = options.policy;
  return Object.freeze({
    schema: RELEASE_PROVENANCE_SCHEMA,
    evaluate(attestations = {}) {
      if (!isRecord(attestations)) {
        throw new ReleaseProvenanceError('release-provenance/invalid-input', 'attestations must be a plain object');
      }
      if (attestations.now !== undefined) {
        throw new ReleaseProvenanceError('release-provenance/clock-conflict', 'attestations.now is owned by the injected clock');
      }
      if (fixedPolicy !== undefined && attestations.policy !== undefined) {
        throw new ReleaseProvenanceError('release-provenance/policy-conflict', 'attestations.policy is owned by the evaluator');
      }
      const now = options.clock();
      return evaluateReleaseProvenance({
        ...attestations,
        now,
        ...(fixedPolicy !== undefined ? { policy: fixedPolicy } : {}),
      });
    },
  });
}
