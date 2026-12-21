// V6.4 §8 — pure policy for the safe local update workflow.
//
// This module is deliberately pure: no filesystem, no network, no timers and no
// child processes. The filesystem staging / backup / rollback engine lives in
// `scripts/shall-updates.mjs` and imports these rules so the same validation is
// used by the CLI, future API wiring and tests.
//
// Security boundary (honest): there is no trusted distribution infrastructure.
// Manifests are plain local files, the SHA-256 checks prove the candidate bytes
// match the manifest, and the consent token is a keyless accident-guard bound to
// one staged candidate + one install revision. None of this is a signature or an
// authentication boundary: anyone who can write the local install directory can
// also write its state. The real boundaries are: local-only sources, explicit
// consent, strict schema/target allow-lists, staged backups and rollback.

import { createHash } from 'node:crypto';
import { extname } from 'node:path';

export const UPDATE_MANIFEST_SCHEMA = 'shall-update-manifest';
export const UPDATE_MANIFEST_SCHEMA_VERSION = 1;
export const UPDATE_INSTALL_SCHEMA = 'shall-update-install';
export const UPDATE_INSTALL_SCHEMA_VERSION = 1;

export const UPDATE_CHANNELS = Object.freeze(['stable', 'beta', 'development']);
export const DEFAULT_CHANNEL = 'stable';

// There is no automatic-install code path anywhere in the workflow. The install
// state stores `autoInstall: false` literally and any other value is rejected.
export const AUTO_INSTALL_SUPPORTED = false;

export const UPDATE_LIMITS = Object.freeze({
  manifestBytes: 256 * 1024,
  artifacts: 200,
  artifactBytes: 32 * 1024 * 1024,
  totalPayloadBytes: 128 * 1024 * 1024,
  notesChars: 4000,
  pathChars: 240,
});

// Payload bundles are application content, never installers or host binaries.
// The updater writes these with mode 0644 and never executes them.
export const PAYLOAD_EXTENSIONS = Object.freeze([
  '.js', '.mjs', '.cjs', '.json', '.map', '.md', '.txt', '.css', '.html', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico',
]);

export const MAX_AUDIT_ENTRIES = 200;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
export const CONSENT_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_DISK_RESERVE_BYTES = 32 * 1024 * 1024;

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isString(value) {
  return typeof value === 'string';
}

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function exactKeys(value, required, optional = []) {
  if (!isPlainObject(value)) return ['must be a plain JSON object'];
  const allowed = new Set([...required, ...optional]);
  const problems = [];
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) problems.push(`unexpected field "${key}"`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) problems.push(`missing field "${key}"`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Semver
// ---------------------------------------------------------------------------

export function parseSemver(value) {
  if (!isString(value)) return null;
  const match = SEMVER_RE.exec(value);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

export function isSemver(value) {
  return parseSemver(value) !== null;
}

/** Standard semver precedence, ignoring build metadata. Throws on invalid input. */
export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) throw new TypeError('compareSemver requires two valid semver strings');
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  const leftPre = left.prerelease;
  const rightPre = right.prerelease;
  if (leftPre.length === 0 && rightPre.length === 0) return 0;
  if (leftPre.length === 0) return 1;
  if (rightPre.length === 0) return -1;
  const length = Math.max(leftPre.length, rightPre.length);
  for (let index = 0; index < length; index += 1) {
    const one = leftPre[index];
    const two = rightPre[index];
    if (one === undefined) return -1;
    if (two === undefined) return 1;
    if (one === two) continue;
    const oneNumeric = /^\d+$/.test(one);
    const twoNumeric = /^\d+$/.test(two);
    if (oneNumeric && twoNumeric) return Number(one) < Number(two) ? -1 : 1;
    if (oneNumeric) return -1;
    if (twoNumeric) return 1;
    return one < two ? -1 : 1;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** A manifest-controlled POSIX relative path: no traversal, no hidden parts, ASCII only. */
export function isSafeRelativePath(value) {
  if (!isString(value) || value.length === 0 || value.length > UPDATE_LIMITS.pathChars) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  const segments = value.split('/');
  if (segments.length === 0 || segments.length > 16) return false;
  for (const segment of segments) {
    if (!PATH_SEGMENT_RE.test(segment)) return false;
    if (segment === '.' || segment === '..') return false;
  }
  return true;
}

/** A candidate target is a safe path under the managed app directory with an allowed content extension. */
export function isSafeTargetPath(value) {
  if (!isSafeRelativePath(value)) return false;
  return PAYLOAD_EXTENSIONS.includes(extname(value).toLowerCase());
}

export function isSemverOrNull(value) {
  return value === null || isSemver(value);
}

// ---------------------------------------------------------------------------
// Manifest validation
// ---------------------------------------------------------------------------

/**
 * Strictly validate a decoded manifest. Unknown fields are rejected rather than
 * ignored: a manifest that wants a capability we do not model (install scripts,
 * URLs, executable targets, hooks) must fail closed.
 *
 * @returns {{ok: boolean, errors: Array<{code: string, field?: string, message: string}>, manifest?: object}}
 */
export function validateUpdateManifest(raw) {
  const errors = [];
  const add = (code, message, field) => errors.push(field ? { code, field, message } : { code, message });
  const top = exactKeys(raw, ['schema', 'schemaVersion', 'channel', 'version', 'compatibility', 'artifacts'], ['releasedAt', 'notes']);
  for (const problem of top) add('manifest_schema_invalid', `manifest ${problem}`);
  if (!isPlainObject(raw)) return { ok: false, errors };

  if (raw.schema !== UPDATE_MANIFEST_SCHEMA) add('manifest_schema_invalid', `schema must be "${UPDATE_MANIFEST_SCHEMA}"`, 'schema');
  if (raw.schemaVersion !== UPDATE_MANIFEST_SCHEMA_VERSION) {
    add('unsupported_schema_version', `schemaVersion must be ${UPDATE_MANIFEST_SCHEMA_VERSION}`, 'schemaVersion');
  }
  if (!UPDATE_CHANNELS.includes(raw.channel)) add('invalid_channel', `channel must be one of ${UPDATE_CHANNELS.join(', ')}`, 'channel');
  if (!isSemver(raw.version) || raw.version.length > 64) add('invalid_version', 'version must be a semver string (MAJOR.MINOR.PATCH[-pre][+build], at most 64 characters)', 'version');
  if (raw.releasedAt !== undefined && !(isString(raw.releasedAt) && ISO_RE.test(raw.releasedAt) && new Date(raw.releasedAt).toISOString() === raw.releasedAt)) {
    add('invalid_released_at', 'releasedAt must be a canonical UTC ISO timestamp', 'releasedAt');
  }
  if (raw.notes !== undefined && !(isString(raw.notes) && raw.notes.length <= UPDATE_LIMITS.notesChars)) {
    add('invalid_notes', `notes must be a string of at most ${UPDATE_LIMITS.notesChars} characters`, 'notes');
  }

  const compatibility = raw.compatibility;
  const compatibilityProblems = exactKeys(compatibility, ['minVersion', 'maxVersion', 'allowDowngrade', 'dataSchema']);
  for (const problem of compatibilityProblems) add('manifest_schema_invalid', `compatibility ${problem}`, 'compatibility');
  if (isPlainObject(compatibility)) {
    if (!isSemver(compatibility.minVersion)) add('invalid_compatibility', 'compatibility.minVersion must be semver', 'compatibility.minVersion');
    if (!isSemverOrNull(compatibility.maxVersion)) add('invalid_compatibility', 'compatibility.maxVersion must be semver or null', 'compatibility.maxVersion');
    if (typeof compatibility.allowDowngrade !== 'boolean') add('invalid_compatibility', 'compatibility.allowDowngrade must be a boolean', 'compatibility.allowDowngrade');
    if (!isPlainObject(compatibility.dataSchema)) {
      add('invalid_compatibility', 'compatibility.dataSchema must be {from, to}', 'compatibility.dataSchema');
    } else {
      for (const problem of exactKeys(compatibility.dataSchema, ['from', 'to'])) {
        add('manifest_schema_invalid', `compatibility.dataSchema ${problem}`, 'compatibility.dataSchema');
      }
      const { from, to } = compatibility.dataSchema;
      if (!(Number.isInteger(from) && from >= 1) || !(Number.isInteger(to) && to >= 1)) {
        add('invalid_compatibility', 'compatibility.dataSchema from/to must be integers >= 1', 'compatibility.dataSchema');
      } else if (to < from) {
        add('invalid_compatibility', 'compatibility.dataSchema.to cannot be lower than from (data schema never decreases)', 'compatibility.dataSchema');
      }
    }
  }

  if (!Array.isArray(raw.artifacts) || raw.artifacts.length === 0) {
    add('invalid_artifacts', 'artifacts must be a non-empty array', 'artifacts');
  } else if (raw.artifacts.length > UPDATE_LIMITS.artifacts) {
    add('too_many_artifacts', `at most ${UPDATE_LIMITS.artifacts} artifacts are allowed`, 'artifacts');
  } else {
    const paths = new Set();
    const targets = new Set();
    let total = 0;
    raw.artifacts.forEach((artifact, index) => {
      const field = `artifacts[${index}]`;
      for (const problem of exactKeys(artifact, ['path', 'target', 'sha256', 'bytes'])) {
        add('manifest_schema_invalid', `${field} ${problem}`, field);
      }
      if (!isPlainObject(artifact)) return;
      if (!isSafeRelativePath(artifact.path)) add('unsafe_artifact_path', `${field}.path must be a clean relative path`, `${field}.path`);
      if (!isSafeTargetPath(artifact.target)) {
        add('unsafe_artifact_target', `${field}.target must be a clean relative path under the managed app with an allowed content extension (${PAYLOAD_EXTENSIONS.join(' ')})`, `${field}.target`);
      }
      if (!isString(artifact.sha256) || !SHA256_RE.test(artifact.sha256)) add('invalid_sha256', `${field}.sha256 must be 64 lowercase hex characters`, `${field}.sha256`);
      if (!(Number.isInteger(artifact.bytes) && artifact.bytes > 0)) {
        add('invalid_artifact_bytes', `${field}.bytes must be a positive integer`, `${field}.bytes`);
      } else {
        if (artifact.bytes > UPDATE_LIMITS.artifactBytes) add('artifact_too_large', `${field}.bytes exceeds ${UPDATE_LIMITS.artifactBytes}`, `${field}.bytes`);
        total += artifact.bytes;
      }
      if (isString(artifact.path)) {
        if (paths.has(artifact.path)) add('duplicate_artifact_path', `${field}.path is duplicated`, `${field}.path`);
        paths.add(artifact.path);
      }
      if (isString(artifact.target)) {
        if (targets.has(artifact.target)) add('duplicate_artifact_target', `${field}.target is duplicated`, `${field}.target`);
        targets.add(artifact.target);
      }
    });
    if (total > UPDATE_LIMITS.totalPayloadBytes) add('payload_too_large', `total payload exceeds ${UPDATE_LIMITS.totalPayloadBytes} bytes`, 'artifacts');
  }

  return errors.length === 0 ? { ok: true, errors: [], manifest: raw } : { ok: false, errors };
}

/** Validate the persisted managed-install state (state/install.json). */
export function validateInstallState(raw) {
  const errors = [];
  const add = (code, message, field) => errors.push(field ? { code, field, message } : { code, message });
  for (const problem of exactKeys(raw, [
    'schema', 'schemaVersion', 'installId', 'version', 'channel', 'dataSchemaVersion',
    'autoInstall', 'revision', 'installedAt', 'files', 'backupId', 'previousVersion',
  ])) add('state_corrupt', `install state ${problem}`);
  if (!isPlainObject(raw)) return { ok: false, errors };
  if (raw.schema !== UPDATE_INSTALL_SCHEMA) add('state_corrupt', 'install state schema is not recognised', 'schema');
  if (raw.schemaVersion !== UPDATE_INSTALL_SCHEMA_VERSION) add('state_corrupt', 'install state schemaVersion is not supported', 'schemaVersion');
  if (!isString(raw.installId) || raw.installId.length < 8 || raw.installId.length > 100) add('state_corrupt', 'installId is invalid', 'installId');
  if (!isSemver(raw.version)) add('state_corrupt', 'version is invalid', 'version');
  if (!UPDATE_CHANNELS.includes(raw.channel)) add('state_corrupt', 'channel is invalid', 'channel');
  if (!(Number.isInteger(raw.dataSchemaVersion) && raw.dataSchemaVersion >= 1)) add('state_corrupt', 'dataSchemaVersion is invalid', 'dataSchemaVersion');
  if (raw.autoInstall !== false) add('auto_install_not_supported', 'autoInstall must be false; automatic installation is not supported', 'autoInstall');
  if (!isNonNegativeInteger(raw.revision)) add('state_corrupt', 'revision is invalid', 'revision');
  if (!isString(raw.installedAt) || !ISO_RE.test(raw.installedAt)) add('state_corrupt', 'installedAt is invalid', 'installedAt');
  if (!Array.isArray(raw.files)) add('state_corrupt', 'files must be an array', 'files');
  if (!(raw.backupId === null || (isString(raw.backupId) && /^backup-[0-9a-f]{12}$/.test(raw.backupId)))) add('state_corrupt', 'backupId is invalid', 'backupId');
  if (!(raw.previousVersion === null || isSemver(raw.previousVersion))) add('state_corrupt', 'previousVersion is invalid', 'previousVersion');
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors };
}

/**
 * Compatibility policy: forward updates need the current version inside the
 * declared range; downgrades are refused unless the manifest explicitly opts in
 * (allowDowngrade: true) AND the current version is inside the same range. The
 * current data schema must always equal compatibility.dataSchema.from.
 */
export function evaluateCompatibility({ manifest, currentVersion, dataSchemaVersion }) {
  if (!isSemver(currentVersion)) return { ok: false, code: 'invalid_current_version', message: 'current version is not semver' };
  if (!manifest || !isSemver(manifest.version)) return { ok: false, code: 'invalid_version', message: 'candidate version is not semver' };
  if (!isPlainObject(manifest.compatibility)) return { ok: false, code: 'incompatible_manifest', message: 'candidate compatibility block is missing' };
  const cmp = compareSemver(manifest.version, currentVersion);
  if (cmp === 0) return { ok: false, kind: 'same', code: 'no_change', message: `already at version ${currentVersion}` };
  const kind = cmp > 0 ? 'upgrade' : 'downgrade';
  const { minVersion, maxVersion, allowDowngrade, dataSchema } = manifest.compatibility;
  if (compareSemver(currentVersion, minVersion) < 0) {
    return { ok: false, kind, code: 'incompatible_current_version', message: `current version ${currentVersion} is below the supported minimum ${minVersion}` };
  }
  if (maxVersion !== null && compareSemver(currentVersion, maxVersion) > 0) {
    return { ok: false, kind, code: 'incompatible_current_version', message: `current version ${currentVersion} is above the supported maximum ${maxVersion}` };
  }
  if (kind === 'downgrade' && allowDowngrade !== true) {
    return { ok: false, kind, code: 'downgrade_not_allowed', message: `candidate ${manifest.version} is older than ${currentVersion} and the manifest does not explicitly allow downgrade` };
  }
  if (!isPlainObject(dataSchema) || dataSchema.from !== dataSchemaVersion) {
    return { ok: false, kind, code: 'data_schema_incompatible', message: `candidate expects data schema ${dataSchema?.from}, current data schema is ${dataSchemaVersion}` };
  }
  return {
    ok: true,
    kind,
    fromVersion: currentVersion,
    toVersion: manifest.version,
    fromDataSchema: dataSchemaVersion,
    toDataSchema: dataSchema.to,
    downgradeAllowed: kind === 'downgrade' && allowDowngrade === true,
  };
}

// ---------------------------------------------------------------------------
// Consent token (keyless accident-guard, NOT authentication)
// ---------------------------------------------------------------------------

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Bind one consent token to a nonce, the install identity/revision, the staged
 * candidate manifest digest, the backup id and the expiry. Any preview/apply
 * state change (different candidate, install revision, backup plan or expiry)
 * yields a different token.
 */
export function computeConsentToken({
  nonce, installId, revision, candidateId, manifestDigest, backupId, expiresAt,
}) {
  const payload = canonicalJson({
    v: 1, nonce, installId, revision, candidateId, manifestDigest, backupId, expiresAt,
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function makeCandidateId(version, manifestDigest) {
  return `${version}-${manifestDigest.slice(0, 12)}`;
}

// ---------------------------------------------------------------------------
// Bounded audit + failed-attempt budget
// ---------------------------------------------------------------------------

/** Append one audit entry, keeping only the newest `max` entries. */
export function appendAuditEntry(entries, entry, max = MAX_AUDIT_ENTRIES) {
  const bounded = isNonNegativeInteger(max) && max > 0 ? max : MAX_AUDIT_ENTRIES;
  const source = Array.isArray(entries) ? entries : [];
  const next = source.concat([entry]);
  return next.length > bounded ? next.slice(next.length - bounded) : next;
}

/**
 * Count recent failed apply attempts for a candidate, scanning backwards until
 * a successful apply/rollback or the cooldown window ends.
 *
 * @returns {{blocked: boolean, failures: number, retryAfter: string | null}}
 */
export function failureBudget(entries, { candidateId, nowMs, maxFailures = MAX_CONSECUTIVE_FAILURES, cooldownMs = FAILURE_COOLDOWN_MS }) {
  if (!Array.isArray(entries)) return { blocked: false, failures: 0, retryAfter: null };
  let failures = 0;
  let lastFailureMs = null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!isPlainObject(entry)) continue;
    const entryMs = Date.parse(entry.at);
    if (Number.isFinite(entryMs) && Number.isFinite(nowMs) && nowMs - entryMs >= cooldownMs) break;
    if (entry.action === 'apply' && entry.outcome === 'success') break;
    if (entry.action === 'rollback' && entry.outcome === 'success') break;
    // In-process failures are recorded as an `apply`/`failed` entry. A crash
    // leaves no such entry, so crash recovery marks its `recovery` entry with
    // failedAttempt: true — each attempt is counted exactly once.
    const failedAttempt = (entry.action === 'apply' && entry.outcome === 'failed')
      || (entry.action === 'recovery' && entry.outcome === 'rolled_back' && entry.failedAttempt === true);
    if (failedAttempt && entry.candidateId === candidateId) {
      failures += 1;
      if (lastFailureMs === null && Number.isFinite(entryMs)) lastFailureMs = entryMs;
    }
  }
  if (failures < maxFailures) return { blocked: false, failures, retryAfter: null };
  const retryAfter = Number.isFinite(lastFailureMs) ? new Date(lastFailureMs + cooldownMs).toISOString() : null;
  if (retryAfter !== null && Number.isFinite(nowMs) && nowMs >= Date.parse(retryAfter)) {
    return { blocked: false, failures, retryAfter: null };
  }
  return { blocked: true, failures, retryAfter };
}

// ---------------------------------------------------------------------------
// Gate evaluation (pure assembly; the filesystem engine supplies the numbers)
// ---------------------------------------------------------------------------

/**
 * Build the preview gates from already-observed facts. The script adds the
 * candidate-integrity gate and computes the real filesystem numbers.
 *
 * @returns {{gates: Array<object>, blockers: Array<object>, ok: boolean}}
 */
export function buildPreviewGates({
  activeTasks,
  diskAvailableBytes,
  diskRequiredBytes,
  reserveBytes,
  backupBytes,
  payloadBytes,
  compatibility,
  backup,
}) {
  const gates = [];
  const blockers = [];
  const block = (gate, code, message) => blockers.push({ gate, code, message });

  // Compatibility gate.
  if (compatibility && compatibility.ok) {
    gates.push({ id: 'compatibility', ok: true, detail: { kind: compatibility.kind, fromVersion: compatibility.fromVersion, toVersion: compatibility.toVersion } });
  } else {
    const code = compatibility?.code ?? 'incompatible_manifest';
    const message = compatibility?.message ?? 'candidate is not compatible with the installed version';
    gates.push({ id: 'compatibility', ok: false, code, detail: { message } });
    block('compatibility', code, message);
  }

  // Active-task gate: an unknown count is never treated as zero.
  if (Number.isInteger(activeTasks) && activeTasks >= 0) {
    const ok = activeTasks === 0;
    gates.push({ id: 'activeTasks', ok, ...(ok ? {} : { code: 'active_tasks_running' }), detail: { activeTasks } });
    if (!ok) block('activeTasks', 'active_tasks_running', `${activeTasks} active task(s) must finish before the update can be previewed as ready`);
  } else {
    gates.push({ id: 'activeTasks', ok: false, code: 'active_tasks_unknown', detail: { activeTasks: null } });
    block('activeTasks', 'active_tasks_unknown', 'the active-task count is unknown; pass a verified count of 0 to continue');
  }

  // Disk gate.
  const numbersOk = Number.isFinite(diskAvailableBytes) && Number.isFinite(diskRequiredBytes) && diskAvailableBytes >= 0 && diskRequiredBytes >= 0;
  if (numbersOk && diskAvailableBytes >= diskRequiredBytes) {
    gates.push({ id: 'disk', ok: true, detail: { availableBytes: diskAvailableBytes, requiredBytes: diskRequiredBytes } });
  } else {
    const code = numbersOk ? 'insufficient_disk' : 'disk_unknown';
    const message = numbersOk
      ? `need ${diskRequiredBytes} bytes free, ${diskAvailableBytes} available`
      : 'free disk space could not be measured';
    gates.push({ id: 'disk', ok: false, code, detail: { availableBytes: diskAvailableBytes ?? null, requiredBytes: diskRequiredBytes ?? null } });
    block('disk', code, message);
  }

  // Backup gate: a verified backup plan must include both the app and owner data.
  if (backup && backup.ok === true && Number.isFinite(backupBytes) && Array.isArray(backup.includes) && backup.includes.includes('app') && backup.includes.includes('data')) {
    gates.push({ id: 'backup', ok: true, detail: { backupId: backup.backupId ?? null, bytes: backupBytes, includes: backup.includes } });
  } else {
    const code = backup?.code ?? 'backup_unavailable';
    const message = backup?.message ?? 'a complete backup of the app and owner data cannot be prepared';
    gates.push({ id: 'backup', ok: false, code, detail: { message } });
    block('backup', code, message);
  }

  return {
    ok: blockers.length === 0,
    gates,
    blockers,
    estimate: { payloadBytes: payloadBytes ?? null, backupBytes: backupBytes ?? null, reserveBytes: reserveBytes ?? null, diskRequiredBytes: diskRequiredBytes ?? null },
  };
}

/** Human-readable, bounded one-line audit summary (no tokens or file contents). */
export function summarizeAudit(entries, limit = 5) {
  if (!Array.isArray(entries)) return [];
  return entries.slice(-Math.max(0, limit)).map((entry) => ({
    at: entry.at, action: entry.action, outcome: entry.outcome, code: entry.code ?? null,
    fromVersion: entry.fromVersion ?? null, toVersion: entry.toVersion ?? null,
    candidateId: entry.candidateId ?? null,
  }));
}
