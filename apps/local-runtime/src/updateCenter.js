// Shall Control Center — V6.4 §8 Settings → Updates & Versions UI (pure, browser-safe).
//
// This module has no imports, no I/O, no network, no timers and no DOM access.
// It can be imported by the local runtime, the browser client (served as a
// module) and tests. All runtime interaction is injected through data adapters;
// nothing here downloads, installs, rolls back or mutates an install by itself.
//
// Security invariants:
//  - every dynamic value is HTML-escaped before it reaches a markup template;
//  - the one-time consent token is held only in state.consent, is never rendered,
//    never written to data-* attributes and never included by getPublicState() /
//    stripSecrets(); token-like 64-hex strings in free text are redacted too;
//  - automatic installation is never offered (mirrors AUTO_INSTALL_SUPPORTED
//    === false in the update policy): the UI always reports it as disabled.
//
// Adapter contract (all optional; a missing adapter fails visibly, never silently):
//   getStatus()                      -> getStatus() shape
//   checkNow({channel})              -> checkForUpdate() shape (+ optional notes /
//                                       compatibility / releasedAt enrichment)
//   previewUpdate({candidateId, activeTasks}) -> previewUpdate() shape
//   applyUpdate({candidateId, consentToken, activeTasks}) -> applyUpdate() shape
//   rollbackUpdate({backupId, confirm})       -> rollbackUpdate() shape
//   setChannel({channel})            -> setChannel() shape
//   getActiveTasks()                 -> integer >= 0, or null/undefined when unknown
//   now()                            -> Date | epoch ms | ISO string
//
// The UI never guesses an active-task count: an unknown count is "not idle".

export const UPDATE_CENTER_SECTION = Object.freeze({
  id: 'updates-versions',
  title: 'Updates & Versions',
  description: 'Installed version and channel, local update checks, gated preview, explicit consent and rollback.',
  aliases: ['updates', 'versions', 'update', 'update-center', 'updates-and-versions', 'release-channel'],
  keywords: ['update', 'upgrade', 'rollback', 'channel', 'stable', 'beta', 'development', 'version', 'backup', 'consent', 'changelog'],
});

export const UPDATE_CENTER_CHANNELS = Object.freeze(['stable', 'beta', 'development']);
export const UPDATE_CHANNEL_LABELS = Object.freeze({ stable: 'Stable', beta: 'Beta', development: 'Development' });
export const UPDATE_CENTER_AUTO_INSTALL_SUPPORTED = false;

// V6.4 §8 D08 — the shipped content updater refuses macOS app-bundle shapes
// (guard `appBundleSafety`, code `unsupported_app_bundle`): there is no signed
// app-bundle updater in this build. This exact owner-facing sentence must stay
// byte-identical to what the Settings → Updates & Versions UI shows.
export const APP_BUNDLE_DISABLED_STATEMENT = 'App bundle updates are disabled in this build — a signed app-bundle updater is required';
export const APP_BUNDLE_REQUIRED_CAPABILITY = 'signed_app_bundle_updater';

// Registry-compatible descriptors for the lead to paste into settingsRegistry.js.
// Nothing here is registered automatically (settingsRegistry.js is out of scope).
export const UPDATE_CENTER_SETTINGS_SECTION = Object.freeze({
  id: 'updates-versions',
  title: 'Updates & Versions',
  description: 'Installed version and channel, local update checks, gated preview, explicit consent and rollback.',
  aliases: ['updates', 'versions', 'update', 'update-center', 'updates-and-versions', 'release-channel'],
  keywords: ['update', 'upgrade', 'rollback', 'channel', 'stable', 'beta', 'development', 'version', 'backup', 'consent', 'changelog'],
});

export const UPDATE_CENTER_SETTINGS_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'updates.channel',
    sectionId: 'updates-versions',
    label: 'Update channel',
    description: 'Follow Stable, Beta or Development candidates. Changing the channel drops any pending preview consent and never installs anything.',
    type: 'enum',
    options: Object.freeze([
      Object.freeze({ value: 'stable', label: 'Stable' }),
      Object.freeze({ value: 'beta', label: 'Beta' }),
      Object.freeze({ value: 'development', label: 'Development' }),
    ]),
    defaultValue: 'stable',
    allowedScopes: Object.freeze(['owner']),
    status: 'proposed',
    sources: Object.freeze([Object.freeze({ type: 'runtime', endpoint: 'update-status' })]),
    keywords: Object.freeze(['update', 'channel', 'stable', 'beta', 'development', 'release']),
    aliases: Object.freeze(['update-channel', 'updates.channel', 'release-channel']),
  }),
]);

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asObject = (value) => (isPlainObject(value) ? value : null);

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

function clampString(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function toFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Convert Date | epoch ms | ISO string to epoch ms (NaN when invalid). */
export function toTimeMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim()) return Date.parse(value);
  return NaN;
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape a value for HTML text and double/single-quoted attribute contexts. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/**
 * Redact the known consent token plus any token-like 64-hex value from free
 * text (server messages, notes, audit fields) before it is rendered or logged.
 */
export function redactSecrets(value, secrets = []) {
  let text = String(value ?? '');
  const list = Array.isArray(secrets) ? secrets : [secrets];
  for (const secret of list) {
    if (typeof secret === 'string' && secret.length >= 16) text = text.split(secret).join('[consent token hidden]');
  }
  return text.replace(/\b[0-9a-fA-F]{64}\b/g, '[digest hidden]');
}

/** Binary byte units with one decimal for non-integers; "unknown" when absent. */
export function formatBytes(bytes) {
  const value = toFinite(bytes);
  if (value === null) return 'unknown';
  if (value === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const scaled = value / 1024 ** exponent;
  const digits = exponent === 0 || Number.isInteger(scaled) ? 0 : 1;
  return `${scaled.toFixed(digits)} ${units[exponent]}`;
}

/** Deterministic UTC timestamp (no locale or local-timezone dependence). */
export function formatTimestamp(value) {
  const ms = toTimeMs(value);
  if (!Number.isFinite(ms)) return 'unknown time';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function channelLabel(channel) {
  return UPDATE_CHANNEL_LABELS[channel] ?? (channel ? String(channel) : 'Unknown');
}

function shortId(value, max = 14) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function titleCaseCode(code) {
  return String(code ?? '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()) || 'Blocked';
}

/** Changelog/notes may be a string (newline or bullet separated) or an array. */
export function normalizeChangelog(value) {
  const items = [];
  const push = (raw) => {
    const text = String(raw ?? '').replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
    if (text) items.push(clampString(text, 2000));
  };
  if (Array.isArray(value)) value.forEach(push);
  else if (typeof value === 'string') value.split(/\r?\n/).forEach(push);
  return items.slice(0, 30);
}

// ---------------------------------------------------------------------------
// Update code guidance (bounded, human copy; server messages stay secondary)
// ---------------------------------------------------------------------------

const CODE_HELP = Object.freeze({
  no_change: 'This version is already installed on this channel.',
  downgrade_not_allowed: 'This candidate is older than the installed version and the manifest does not allow a downgrade.',
  incompatible_current_version: 'This candidate does not support the installed version.',
  data_schema_incompatible: 'This candidate expects a different data schema than this install has.',
  incompatible_manifest: 'The candidate manifest has no valid compatibility block.',
  channel_mismatch: 'This candidate belongs to a different update channel than the install follows.',
  manifest_schema_invalid: 'The candidate manifest is invalid.',
  manifest_invalid: 'The candidate manifest is invalid.',
  manifest_invalid_json: 'The candidate manifest is not valid JSON.',
  manifest_too_large: 'The candidate manifest is larger than the allowed limit.',
  manifest_missing: 'The candidate manifest file is missing.',
  unsupported_schema_version: 'The candidate manifest uses an unsupported schema version.',
  artifact_sha256_mismatch: 'A candidate artifact does not match its declared SHA-256.',
  artifact_size_mismatch: 'A candidate artifact does not match its declared size.',
  artifact_missing: 'A candidate artifact is missing from the source.',
  artifact_not_regular_file: 'A candidate artifact is not a regular file.',
  artifact_executable: 'A candidate artifact carries executable permission bits and was refused.',
  artifact_too_large: 'A candidate artifact is larger than the allowed limit.',
  payload_too_large: 'The candidate payload is larger than the allowed limit.',
  unsafe_artifact_target: 'A candidate artifact target path is unsafe or uses a disallowed extension.',
  unsafe_artifact_path: 'A candidate artifact source path is unsafe.',
  unsupported_app_bundle: `${APP_BUNDLE_DISABLED_STATEMENT}. This content updater cannot verify or re-sign a macOS app bundle, so the update was refused before consent or any file change.`,
  duplicate_artifact_target: 'Two candidate artifacts target the same path.',
  duplicate_artifact_path: 'Two candidate artifacts use the same source path.',
  too_many_artifacts: 'The candidate lists too many artifacts.',
  invalid_notes: 'The candidate changelog is invalid or too long.',
  candidate_not_found: 'No staged candidate matches the selected id on this channel.',
  candidate_ambiguous: 'More than one staged candidate exists; choose one explicitly.',
  candidate_id_mismatch: 'The staged candidate id does not match the manifest.',
  candidate_integrity_failed: 'The staged candidate no longer matches the previewed bytes. Preview again.',
  staged_artifact_mismatch: 'The staged artifact changed after it was verified.',
  no_staged_candidate: 'No staged candidate is available. Run Check now first.',
  consent_required: 'A one-time preview consent token is required. Preview the update, then confirm the install.',
  consent_invalid: 'The consent token was rejected because it does not match the pending preview. Preview again.',
  consent_stale: 'The install changed after the preview, so the consent is stale. Preview again.',
  consent_expired: 'The preview consent expired. Preview again for a fresh one-time token.',
  active_tasks_unknown: 'The active-task count is unknown. A verified count of 0 is required; unknown is never treated as idle.',
  active_tasks_running: 'Active tasks are still running. Wait until they finish, then preview again.',
  insufficient_disk: 'There is not enough free disk space for the backup, payload and reserve.',
  disk_unknown: 'The free disk space could not be measured.',
  backup_unavailable: 'A complete backup of the app and owner data cannot be prepared.',
  unsupported_symlink: 'A symlink exists where the backup expects regular files.',
  unsupported_file_type: 'A special file exists where the backup expects regular files.',
  backup_corrupt: 'The backup does not match its verified inventory.',
  backup_not_found: 'The recorded backup could not be found.',
  backup_verify_failed: 'The backup could not be verified.',
  backup_failed: 'The backup could not be written.',
  too_many_failures: 'Too many recent failed attempts for this candidate. Wait for the retry time or choose another candidate.',
  apply_failed_rolled_back: 'The update failed and was rolled back automatically. The previous app version and owner data are intact.',
  rollback_failed: 'The update failed and the automatic rollback could not complete. A recovery journal is kept for the next command.',
  rollback_confirmation_required: 'Rollback requires explicit confirmation.',
  incompatible_downgrade: 'Rollback was refused because the current data schema differs from the backup. The backup is kept for manual recovery.',
  already_at_backup_version: 'The app already matches the backup version.',
  no_backup: 'No backup is recorded for this install.',
  update_in_progress: 'Another update or recovery is in progress. Wait and try again.',
  lock_failed: 'The update lock could not be acquired. Wait and try again.',
  recovery_failed: 'An interrupted update could not be recovered. The journal is kept for inspection.',
  interrupted_update_recovered: 'An interrupted update was recovered; the previous app was restored.',
  auto_install_not_supported: 'Automatic installation is not supported. Updates must be previewed and explicitly confirmed.',
  state_corrupt: 'The update state is unreadable and was refused.',
  not_initialized: 'This install has no update state yet. Updates are not available.',
  installed_verify_failed: 'The installed files failed post-update verification; the update was rolled back.',
  restore_verify_failed: 'Restored files failed verification.',
  invalid_source: 'The local candidate source is invalid or missing.',
  invalid_channel: 'That update channel is not supported.',
  invalid_current_version: 'The installed version is not valid semver.',
  invalid_version: 'The candidate version is not valid semver.',
  journal_corrupt: 'The update journal is unreadable; recovery cannot continue.',
  'adapter_missing': 'The runtime does not expose this update operation yet.',
  unexpected_error: 'The update operation did not finish.',
});

/** Human guidance for a runtime code. Never echoes a token or raw payload. */
export function explainUpdateCode(code) {
  const key = firstString(code);
  if (key && CODE_HELP[key]) return CODE_HELP[key];
  return 'The update operation refused to continue. Check the code and the runtime message.';
}

// ---------------------------------------------------------------------------
// Gate and blocker descriptions
// ---------------------------------------------------------------------------

const GATE_LABELS = Object.freeze({
  candidate: 'Staged candidate',
  compatibility: 'Compatibility',
  activeTasks: 'Active tasks',
  disk: 'Disk space',
  backup: 'Backup',
  failureBudget: 'Failed-attempt limit',
  appBundleSafety: 'App bundle safety',
});

/** Normalise one preview gate and give it an accessible summary sentence. */
export function describeGate(rawGate) {
  const gate = asObject(rawGate) ?? {};
  const id = firstString(gate.id) ?? 'gate';
  const ok = gate.ok === true;
  const code = firstString(gate.code);
  const detail = asObject(gate.detail) ?? {};
  let summary;
  if (id === 'candidate') {
    summary = ok
      ? `The staged copy is verified${Number.isInteger(detail.artifacts) ? ` (${detail.artifacts} artifact${detail.artifacts === 1 ? '' : 's'}, ${formatBytes(detail.payloadBytes)})` : ''}.`
      : `The staged copy could not be verified${code ? ` (${code})` : ''}.`;
  } else if (id === 'compatibility') {
    if (ok) {
      const from = firstString(detail.fromVersion);
      const to = firstString(detail.toVersion);
      summary = from && to
        ? `${detail.kind === 'downgrade' ? 'Downgrade' : 'Upgrade'} ${from} → ${to}`
        : 'Compatible with the installed version.';
    } else {
      summary = firstString(detail.message) ?? explainUpdateCode(code);
    }
  } else if (id === 'activeTasks') {
    if (ok) summary = 'No active tasks (verified 0).';
    else if (code === 'active_tasks_unknown') summary = 'Active-task count unknown — a verified 0 is required.';
    else if (Number.isInteger(detail.activeTasks)) summary = `${detail.activeTasks} active task(s) running — wait until zero.`;
    else summary = 'Active tasks are running — wait until zero.';
  } else if (id === 'disk') {
    const available = toFinite(detail.availableBytes);
    const required = toFinite(detail.requiredBytes);
    const numbers = available !== null && required !== null;
    if (ok) summary = numbers ? `${formatBytes(required)} required, ${formatBytes(available)} available.` : 'Disk space check passed.';
    else if (numbers) summary = `Not enough disk space: ${formatBytes(required)} required, ${formatBytes(available)} available.`;
    else summary = 'Free disk space could not be measured.';
  } else if (id === 'backup') {
    if (ok) {
      summary = `App + owner data backup${detail.backupId ? ` (${detail.backupId})` : ''} will be verified before install${detail.bytes !== undefined ? ` — ${formatBytes(detail.bytes)}` : ''}.`;
    } else {
      summary = `A verified app + owner data backup cannot be prepared${firstString(detail.message) ? `: ${firstString(detail.message)}` : ''}.`;
    }
  } else if (id === 'failureBudget') {
    summary = ok
      ? 'No failed-attempt limit is active.'
      : `Recent failed attempts block updates${firstString(detail.retryAfter) ? ` until ${formatTimestamp(detail.retryAfter)}` : ''}.`;
  } else if (id === 'appBundleSafety') {
    summary = ok
      ? 'No app bundle markers were found; plain content updates remain available.'
      : `${APP_BUNDLE_DISABLED_STATEMENT}. Preview and install are refused before consent or any file change.`;
  } else {
    summary = ok ? 'Passed.' : (explainUpdateCode(code) ?? 'Blocked.');
  }
  return { id, ok, code, detail, label: GATE_LABELS[id] ?? titleCaseCode(id), summary, message: firstString(gate.message) };
}

/** Classify a blocker/report code into the UI's stable blocker kinds. */
export function blockerKind(code, gate) {
  const c = String(code ?? '');
  const g = String(gate ?? '');
  if (c === 'unsupported_app_bundle' || g === 'appBundleSafety') return 'app-bundle';
  if (c === 'data_schema_incompatible' || c === 'invalid_data_schema_version' || c === 'data_schema_mismatch') return 'schema';
  if (c === 'active_tasks_unknown' || c === 'active_tasks_running' || g === 'activeTasks') return 'active-task';
  if (c === 'insufficient_disk' || c === 'disk_unknown' || g === 'disk') return 'disk';
  if (['backup_unavailable', 'backup_failed', 'backup_corrupt', 'backup_not_found', 'backup_verify_failed', 'unsupported_symlink', 'unsupported_file_type'].includes(c) || g === 'backup') return 'backup';
  if (c === 'too_many_failures' || g === 'failureBudget') return 'failure-budget';
  if (['candidate_integrity_failed', 'candidate_not_found', 'candidate_ambiguous', 'no_staged_candidate', 'staged_artifact_mismatch', 'candidate_id_mismatch'].includes(c) || g === 'candidate') return 'candidate';
  if (c === 'channel_mismatch' || c === 'invalid_channel' || g === 'channel') return 'channel';
  if (c.startsWith('consent_')) return 'consent';
  if (['incompatible_current_version', 'downgrade_not_allowed', 'incompatible_downgrade', 'incompatible_manifest', 'invalid_version', 'invalid_current_version', 'no_change', 'unsupported_schema_version', 'manifest_schema_invalid', 'invalid_compatibility'].includes(c)) return 'compatibility';
  return 'other';
}

const BLOCKER_TITLES = Object.freeze({
  'active-task': 'Active tasks',
  disk: 'Disk space',
  schema: 'Data schema',
  compatibility: 'Compatibility',
  backup: 'Backup',
  candidate: 'Staged candidate',
  'failure-budget': 'Failed-attempt limit',
  channel: 'Update channel',
  consent: 'Preview consent',
  'app-bundle': 'App bundle updates are disabled in this build',
  other: 'Update blocked',
});

const BLOCKER_REMEDIES = Object.freeze({
  'active-task': 'Finish or pause running tasks, re-check the active-task count, then preview again. An unknown count never counts as idle.',
  disk: 'Free disk space, then preview again. The backup needs room for the app, owner data, the staged payload and the reserve.',
  schema: 'This candidate expects a different data schema. Do not force it: rollback across a schema change is refused, so keep a manual backup and follow the migration notes before continuing.',
  compatibility: 'Use a candidate whose version range matches the installed version, or check the channel for another release.',
  backup: 'A complete backup of the app + owner data must be possible. Fix the reported files (for example symlinks or special files), then preview again.',
  candidate: 'Run Check now to stage and re-verify the candidate, then preview again.',
  'failure-budget': 'Too many recent failed attempts for this candidate. Wait until the retry time or try a different candidate.',
  channel: 'Switch to the matching channel (or check the candidate for the current channel), then check again. A channel switch drops pending consent.',
  consent: 'Preview again to issue a fresh one-time consent token, then confirm the install while idle.',
  'app-bundle': 'This build has no signed app-bundle updater. Use a plain content install root for the generic check/preview/install flow. To move the app to a new build, open the app bundle and update or reinstall it with a signed app-bundle updater, then restart it manually. Nothing was installed.',
  other: 'Resolve the reported blocker, then preview again. Nothing has been installed.',
});

/** Normalise a blocker into { gate, code, kind, title, message, remedy }. */
export function describeBlocker(rawBlocker) {
  const blocker = asObject(rawBlocker) ?? {};
  const code = firstString(blocker.code) ?? 'blocked';
  const gate = firstString(blocker.gate) ?? 'preview';
  const kind = blockerKind(code, gate);
  let title = BLOCKER_TITLES[kind] ?? 'Update blocked';
  if (kind === 'active-task') title = code === 'active_tasks_unknown' ? 'Active-task count not verified' : 'Active tasks are running';
  else if (kind === 'schema') title = 'Data schema mismatch';
  else if (kind === 'failure-budget') title = code === 'too_many_failures' ? 'Failed-attempt limit reached' : title;
  const message = firstString(blocker.message) ?? explainUpdateCode(code);
  const out = {
    gate, code, kind, title, message,
    remedy: BLOCKER_REMEDIES[kind] ?? BLOCKER_REMEDIES.other,
    retryAfter: firstString(blocker.retryAfter),
  };
  if (kind === 'app-bundle') {
    out.safety = normalizeAppBundleSafety(blocker.safety ?? blocker.appBundleSafety)
      ?? normalizeAppBundleSafety({ ...blocker, ok: false, code });
  }
  return out;
}

// ---------------------------------------------------------------------------
// macOS app-bundle safety gate (V6.4 §8 D08)
//
// The engine refuses bundle-shaped managed trees/roots and bundle-target
// candidates with code `unsupported_app_bundle` (gate id `appBundleSafety`,
// requiredCapability `signed_app_bundle_updater`). A runtime may also report
// that block in updates status via `appBundleSafety`, `gates[]`, `blockers[]`
// or a top-level `code`. All shapes normalise to one bounded display object;
// every string is control-character-stripped here and HTML-escaped at render.
// ---------------------------------------------------------------------------

function safeAppBundleText(value, max = 400) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return cleaned ? clampString(cleaned, max) : null;
}

/** Normalise an `appBundleSafety` gate/blocker/status object for display. */
export function normalizeAppBundleSafety(raw) {
  let source = raw;
  if (typeof raw === 'string' && raw.trim()) source = { ok: false, code: raw.trim() };
  const safety = asObject(source);
  if (!safety) return null;
  const ok = safety.ok === true;
  return {
    ok,
    code: safeAppBundleText(safety.code, 120) ?? (ok ? null : 'unsupported_app_bundle'),
    scope: safeAppBundleText(safety.scope, 120),
    reason: safeAppBundleText(safety.reason, 120),
    path: safeAppBundleText(safety.path, 300),
    target: safeAppBundleText(safety.target, 300),
    requiredCapability: safeAppBundleText(safety.requiredCapability, 120) ?? (ok ? null : APP_BUNDLE_REQUIRED_CAPABILITY),
    message: safeAppBundleText(safety.message, 1200),
  };
}

/**
 * Find a blocking app-bundle safety signal in a status/preview/check shape.
 * Returns the normalised blocked safety, or null when the shape is plain
 * (explicitly `ok:true` safety objects are treated as not blocked).
 */
function findBlockedAppBundleSafety(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.appBundleSafety === false) return normalizeAppBundleSafety({ ok: false, code: 'unsupported_app_bundle' });
  if (raw.appBundleSafety !== undefined && raw.appBundleSafety !== null) {
    const direct = normalizeAppBundleSafety(raw.appBundleSafety);
    if (direct && direct.ok !== true) return direct;
    if (direct && direct.ok === true) return null;
  }
  const gates = Array.isArray(raw.gates) ? raw.gates.filter(isPlainObject) : [];
  for (const gate of gates) {
    if (firstString(gate.id) !== 'appBundleSafety' || gate.ok === true) continue;
    return normalizeAppBundleSafety({ ...gate, ok: false });
  }
  const blockers = Array.isArray(raw.blockers) ? raw.blockers.filter(isPlainObject) : [];
  for (const blocker of blockers) {
    if (firstString(blocker.gate) !== 'appBundleSafety' && firstString(blocker.code) !== 'unsupported_app_bundle') continue;
    const inner = asObject(blocker.appBundleSafety) ?? {};
    return normalizeAppBundleSafety({
      ...inner, ...blocker, ok: false,
      code: firstString(blocker.code, inner.code) ?? 'unsupported_app_bundle',
    });
  }
  if (firstString(raw.code) === 'unsupported_app_bundle') {
    return normalizeAppBundleSafety({ ...raw, ok: false });
  }
  return null;
}

// ---------------------------------------------------------------------------
// Normalisers (tolerant of extra fields; unknown values stay null / honest)
// ---------------------------------------------------------------------------

function normalizeCompatibility(value) {
  const c = asObject(value);
  if (!c) return null;
  const schema = asObject(c.dataSchema) ?? {};
  const from = Number.isInteger(schema.from) ? schema.from : (Number.isInteger(c.fromDataSchema) ? c.fromDataSchema : null);
  const to = Number.isInteger(schema.to) ? schema.to : (Number.isInteger(c.toDataSchema) ? c.toDataSchema : null);
  return {
    minVersion: firstString(c.minVersion),
    maxVersion: c.maxVersion === null ? null : firstString(c.maxVersion),
    allowDowngrade: c.allowDowngrade === true,
    dataSchemaFrom: from,
    dataSchemaTo: to,
    kind: firstString(c.kind),
    ok: typeof c.ok === 'boolean' ? c.ok : null,
    code: firstString(c.code),
    message: firstString(c.message),
  };
}

/**
 * Normalise checkForUpdate() and accept optional enrichment from the adapter:
 * notes/changelog, compatibility, releasedAt, manifest/candidate objects.
 * The engine's plain result (version, kind, totalBytes, artifacts count,
 * staged, autoInstall) is fully supported; unreported details stay null and the
 * UI says so instead of inventing them.
 */
export function normalizeCheckResult(raw) {
  if (!isPlainObject(raw)) return null;
  const candidate = asObject(raw.candidate) ?? {};
  const manifest = asObject(raw.manifest) ?? asObject(candidate.manifest) ?? {};
  const compatRaw = raw.compatibility ?? candidate.compatibility ?? manifest.compatibility ?? null;
  const notes = raw.notes ?? raw.changelog ?? raw.releaseNotes ?? raw.whatsNew
    ?? candidate.notes ?? candidate.changelog ?? manifest.notes ?? manifest.changelog ?? null;
  const rawBytes = raw.totalBytes ?? raw.sizeBytes ?? raw.bytes ?? raw.size ?? candidate.totalBytes ?? candidate.sizeBytes ?? null;
  let artifacts = null;
  if (Array.isArray(raw.artifacts)) artifacts = raw.artifacts.length;
  else if (Number.isInteger(raw.artifacts)) artifacts = raw.artifacts;
  else if (Number.isInteger(candidate.artifacts)) artifacts = candidate.artifacts;
  else if (Array.isArray(manifest.artifacts)) artifacts = manifest.artifacts.length;
  return {
    ok: raw.ok === true,
    available: raw.available === true,
    code: firstString(raw.code),
    message: firstString(raw.message),
    candidateId: firstString(raw.candidateId, raw.id, candidate.candidateId, candidate.id),
    channel: firstString(raw.channel, candidate.channel, manifest.channel),
    version: firstString(raw.version, raw.toVersion, candidate.version, manifest.version),
    fromVersion: firstString(raw.fromVersion, candidate.fromVersion),
    kind: firstString(raw.kind, candidate.kind, asObject(compatRaw)?.kind),
    manifestDigest: firstString(raw.manifestDigest, candidate.manifestDigest),
    artifacts,
    totalBytes: toFinite(rawBytes),
    staged: raw.staged === true || candidate.staged === true,
    autoInstall: raw.autoInstall === true,
    changelog: normalizeChangelog(notes),
    compatibility: normalizeCompatibility(compatRaw),
    releasedAt: firstString(raw.releasedAt, candidate.releasedAt, manifest.releasedAt),
    recovery: asObject(raw.recovery),
  };
}

/** Normalise one audit summary entry; strings are bounded at render time. */
export function normalizeAuditEntry(entry) {
  if (!isPlainObject(entry)) return null;
  const action = firstString(entry.action);
  if (!action) return null;
  return {
    at: firstString(entry.at),
    action,
    outcome: firstString(entry.outcome) ?? 'unknown',
    code: firstString(entry.code),
    fromVersion: firstString(entry.fromVersion),
    toVersion: firstString(entry.toVersion),
    candidateId: firstString(entry.candidateId),
    backupId: firstString(entry.backupId),
  };
}

/** Normalise getStatus(); returns null unless the runtime answered ok:true. */
export function normalizeStatus(raw) {
  if (!isPlainObject(raw) || raw.ok !== true) return null;
  const staged = {};
  if (isPlainObject(raw.stagedCandidates)) {
    for (const [channel, list] of Object.entries(raw.stagedCandidates)) {
      if (Array.isArray(list)) staged[channel] = list.filter((id) => typeof id === 'string');
    }
  }
  for (const channel of UPDATE_CENTER_CHANNELS) if (!Array.isArray(staged[channel])) staged[channel] = [];
  const recentRaw = Array.isArray(raw.audit?.recent) ? raw.audit.recent : (Array.isArray(raw.audit) ? raw.audit : []);
  const audit = recentRaw.map(normalizeAuditEntry).filter(Boolean).slice(-20);
  return {
    ok: true,
    installId: firstString(raw.installId),
    version: firstString(raw.version),
    channel: firstString(raw.channel),
    dataSchemaVersion: Number.isInteger(raw.dataSchemaVersion) ? raw.dataSchemaVersion : null,
    revision: Number.isInteger(raw.revision) ? raw.revision : null,
    autoInstall: raw.autoInstall === true,
    backupId: firstString(raw.backupId),
    previousVersion: firstString(raw.previousVersion),
    installedAt: firstString(raw.installedAt),
    stagedCandidates: staged,
    backups: Array.isArray(raw.backups) ? raw.backups.filter((id) => typeof id === 'string') : [],
    pendingConsent: raw.pendingConsent === true,
    audit: {
      count: Number.isInteger(raw.audit?.count) ? raw.audit.count : (Array.isArray(raw.audit) ? raw.audit.length : audit.length),
      recent: audit,
    },
    recovery: asObject(raw.recovery),
    appBundleSafety: findBlockedAppBundleSafety(raw),
  };
}

function normalizeEstimate(raw) {
  const e = asObject(raw);
  if (!e) return null;
  return {
    payloadBytes: toFinite(e.payloadBytes),
    backupBytes: toFinite(e.backupBytes),
    reserveBytes: toFinite(e.reserveBytes),
    diskRequiredBytes: toFinite(e.diskRequiredBytes),
  };
}

function normalizeBackup(raw) {
  const b = asObject(raw);
  if (!b) return null;
  return {
    backupId: firstString(b.backupId),
    includes: Array.isArray(b.includes) ? b.includes.filter((item) => typeof item === 'string') : [],
    bytes: toFinite(b.bytes),
    dataInventoryEntries: Number.isInteger(b.dataInventoryEntries) ? b.dataInventoryEntries : null,
  };
}

/** Normalise previewUpdate() with gates, blockers and backup/consent metadata. */
export function normalizePreviewResult(raw) {
  if (!isPlainObject(raw)) return null;
  const ok = raw.ok === true;
  const appBundleSafety = findBlockedAppBundleSafety(raw);
  const gates = Array.isArray(raw.gates) ? raw.gates.filter(isPlainObject).map(describeGate) : [];
  let blockers = Array.isArray(raw.blockers) ? raw.blockers.filter(isPlainObject).map(describeBlocker) : [];
  if (!blockers.length) {
    for (const gate of gates) {
      if (!gate.ok) blockers.push(describeBlocker({ gate: gate.id, code: gate.code ?? 'blocked', message: gate.message ?? gate.summary }));
    }
  }
  if (!blockers.length && !ok) blockers.push(describeBlocker({ gate: 'preview', code: raw.code ?? 'blocked', message: raw.message }));
  if (appBundleSafety) {
    blockers = blockers.map((blocker) => (blocker.kind === 'app-bundle' ? { ...blocker, safety: appBundleSafety } : blocker));
  }
  return {
    ok,
    code: firstString(raw.code),
    message: firstString(raw.message),
    candidateId: firstString(raw.candidateId),
    channel: firstString(raw.channel),
    fromVersion: firstString(raw.fromVersion),
    toVersion: firstString(raw.toVersion),
    kind: firstString(raw.kind),
    gates,
    blockers,
    estimate: normalizeEstimate(raw.estimate),
    backup: normalizeBackup(raw.backup),
    consentExpiresAt: firstString(raw.consent?.expiresAt),
    retryAfter: firstString(raw.retryAfter),
    failures: Number.isInteger(raw.failures) ? raw.failures : null,
    recovery: asObject(raw.recovery),
    autoInstall: raw.autoInstall === true,
    appBundleSafety,
  };
}

// ---------------------------------------------------------------------------
// Last-result summaries (pure, used by the reducer and exported for hosts)
// ---------------------------------------------------------------------------

export const UPDATE_CENTER_ACTION_LABELS = Object.freeze({
  refresh: 'Refresh status',
  check: 'Check now',
  preview: 'Preview update',
  apply: 'Install update',
  rollback: 'Rollback',
  channel: 'Channel change',
});

/** One-time consent token outcome for an apply attempt. */
export function applyConsentResult(ok, code) {
  if (ok === true) return 'accepted';
  switch (code) {
    case 'consent_required': return 'required';
    case 'consent_invalid': return 'invalid';
    case 'consent_stale': return 'stale';
    case 'consent_expired': return 'expired';
    default: return null;
  }
}

export function consentResultLabel(result) {
  switch (result) {
    case 'accepted': return 'accepted — one-time token consumed';
    case 'required': return 'required — preview first';
    case 'invalid': return 'rejected — the token did not match the pending preview';
    case 'stale': return 'stale — the install changed; preview again';
    case 'expired': return 'expired — preview again';
    default: return 'not applicable';
  }
}

/**
 * Build the display-ready last result for one operation. `message` is our
 * bounded guidance copy; `detail` keeps the runtime message (escaped/redacted
 * at render). Never contains a consent token.
 */
export function buildLastResult(action, rawResult, at) {
  const result = asObject(rawResult) ?? {};
  const ok = result.ok === true;
  const code = firstString(result.code);
  const entry = {
    action,
    ok,
    outcome: ok ? 'success' : 'failed',
    code: code ?? null,
    title: '',
    message: '',
    detail: firstString(result.message),
    at: firstString(at),
    fromVersion: firstString(result.fromVersion),
    toVersion: firstString(result.toVersion),
    candidateId: firstString(result.candidateId),
    backupId: firstString(result.backupId),
    cause: firstString(result.cause),
    rolledBack: result.rolledBack === true,
    consentResult: null,
    retryAfter: firstString(result.retryAfter),
  };
  if (action === 'check') {
    if (ok && result.available === true) {
      entry.outcome = 'success';
      entry.title = `Update available — ${result.version ?? 'candidate'} is staged`;
      entry.message = `Candidate ${result.candidateId ?? 'unknown'} for ${channelLabel(result.channel)} is verified and staged. Nothing is installed.`;
    } else if (ok) {
      entry.outcome = 'unavailable';
      entry.title = 'No update available';
      entry.message = explainUpdateCode(code);
    } else {
      entry.outcome = 'failed';
      entry.title = 'Update check failed';
      entry.message = explainUpdateCode(code);
    }
  } else if (action === 'preview') {
    if (ok) {
      entry.outcome = 'success';
      entry.title = 'Preview ready — consent token issued';
      entry.message = `Review the gates, then confirm the install while idle. The one-time consent token expires at ${formatTimestamp(result.consent?.expiresAt)} and is not shown.`;
    } else {
      entry.outcome = 'blocked';
      if (code === 'unsupported_app_bundle') {
        entry.title = 'App bundle updates are disabled in this build';
        entry.message = explainUpdateCode(code);
      } else {
        entry.title = 'Preview blocked';
        const firstBlocker = Array.isArray(result.blockers) ? result.blockers[0] : null;
        entry.message = firstBlocker
          ? `The update is blocked: ${firstString(firstBlocker.message) ?? explainUpdateCode(code)}`
          : explainUpdateCode(code);
      }
      if (firstString(result.retryAfter)) entry.message += ` Retry after ${formatTimestamp(result.retryAfter)}.`;
    }
  } else if (action === 'apply') {
    entry.consentResult = applyConsentResult(ok, code);
    if (ok) {
      entry.outcome = 'success';
      entry.title = 'Update installed';
      entry.message = `Version ${result.fromVersion ?? 'previous'} → ${result.toVersion ?? 'new'} installed. The one-time consent token was consumed; a verified backup of the app and owner data is recorded.`;
    } else if (code === 'apply_failed_rolled_back') {
      entry.outcome = 'failed';
      entry.title = 'Update failed and was rolled back';
      entry.message = `The update failed and was rolled back automatically. Version ${result.fromVersion ?? 'previous'} and owner data are intact.${result.cause ? ` Cause: ${result.cause}.` : ''}`;
    } else if (code === 'rollback_failed') {
      entry.outcome = 'failed';
      entry.title = 'Update failed — automatic rollback could not complete';
      entry.message = explainUpdateCode(code);
    } else if (code === 'too_many_failures') {
      entry.outcome = 'blocked';
      entry.title = 'Update paused — too many failed attempts';
      entry.message = explainUpdateCode(code) + (firstString(result.retryAfter) ? ` Retry after ${formatTimestamp(result.retryAfter)}.` : '');
    } else if (code === 'insufficient_disk' || code === 'disk_unknown') {
      entry.outcome = 'blocked';
      entry.title = 'Update blocked — disk space';
      entry.message = explainUpdateCode(code);
    } else if (code === 'active_tasks_unknown' || code === 'active_tasks_running') {
      entry.outcome = 'blocked';
      entry.title = 'Update blocked — active tasks';
      entry.message = explainUpdateCode(code);
    } else if (code === 'unsupported_app_bundle') {
      entry.outcome = 'blocked';
      entry.title = 'App bundle updates are disabled in this build';
      entry.message = explainUpdateCode(code);
    } else if (code && code.startsWith('consent_')) {
      entry.outcome = 'blocked';
      entry.title = 'Consent token not accepted';
      entry.message = explainUpdateCode(code);
    } else {
      entry.outcome = 'failed';
      entry.title = 'Update failed';
      entry.message = explainUpdateCode(code);
    }
  } else if (action === 'rollback') {
    if (ok) {
      entry.outcome = 'success';
      entry.title = 'Rollback complete';
      entry.message = `Restored version ${result.toVersion ?? 'previous'}. Live owner data was preserved and the backup is kept.`;
    } else if (code === 'incompatible_downgrade') {
      entry.outcome = 'blocked';
      entry.title = 'Rollback refused — data schema changed';
      entry.message = explainUpdateCode(code);
    } else if (code === 'rollback_confirmation_required') {
      entry.outcome = 'blocked';
      entry.title = 'Rollback needs explicit confirmation';
      entry.message = explainUpdateCode(code);
    } else if (['no_backup', 'backup_not_found', 'backup_corrupt', 'already_at_backup_version'].includes(code)) {
      entry.outcome = 'blocked';
      entry.title = 'Rollback unavailable';
      entry.message = explainUpdateCode(code);
    } else {
      entry.outcome = 'failed';
      entry.title = 'Rollback failed';
      entry.message = explainUpdateCode(code);
    }
  } else if (action === 'channel') {
    if (ok && result.changed === true) {
      entry.outcome = 'success';
      entry.title = `Channel switched to ${channelLabel(result.channel)}`;
      entry.message = `Previous channel: ${channelLabel(result.previousChannel)}. Pending preview consent was dropped and no candidate from the old channel is used. Run Check now on the new channel.`;
    } else if (ok) {
      entry.outcome = 'info';
      entry.title = `Channel unchanged — ${channelLabel(result.channel)}`;
      entry.message = 'This install already follows that channel.';
    } else {
      entry.outcome = 'failed';
      entry.title = 'Channel change failed';
      entry.message = explainUpdateCode(code);
    }
  } else {
    entry.title = ok ? 'Done' : 'Failed';
    entry.message = ok ? '' : explainUpdateCode(code);
  }
  return entry;
}

// ---------------------------------------------------------------------------
// State + pure transitions
// ---------------------------------------------------------------------------

export function createUpdateCenterState(initial = {}) {
  const base = {
    status: null,
    statusAt: null,
    check: null,
    checkAt: null,
    preview: null,
    previewAt: null,
    consent: null, // { token, expiresAt } — SENSITIVE, never rendered
    candidateId: null,
    activeTasks: null, // verified integer >= 0, or null (unknown)
    activeTasksAt: null,
    confirm: null, // 'install' | 'rollback' | null
    deferred: false, // "Install later" (in-memory; staged candidate stays in the runtime)
    rollback: null,
    rollbackAt: null,
    lastResult: null,
    error: null,
    notice: null,
    busy: null,
  };
  return { ...base, ...(isPlainObject(initial) ? initial : {}) };
}

/** Remove any install-time consent token from a preview result before storing it. */
function withoutPreviewToken(result) {
  if (!isPlainObject(result)) return result;
  const consent = asObject(result.consent);
  return {
    ...result,
    consent: consent
      ? { required: consent.required === true, expiresAt: firstString(consent.expiresAt) }
      : result.consent ?? null,
  };
}

function statusUnavailableError(result, at, action = 'refresh') {
  const source = asObject(result) ?? {};
  return {
    action,
    code: firstString(source.code) ?? 'status_unavailable',
    message: firstString(source.message) ?? 'The runtime did not return update status.',
    at,
  };
}

/**
 * Pure reducer. Events:
 *   action/begin {action} | action/error {action, error, at}
 *   status/loaded {result, at} | channel/loaded {result, at}
 *   check/loaded {result, at} | preview/loaded {result, at}
 *   apply/loaded {result, at} | rollback/loaded {result, at}
 *   tasks/set {activeTasks, at} | confirm/set {value} | defer | resume
 *   notice/dismiss | error/clear | reset
 */
export function updateCenterReducer(state, event) {
  const s = isPlainObject(state) ? state : createUpdateCenterState();
  const e = asObject(event) ?? {};
  // Hosts and the controller pass `at` as epoch ms (now()); reducer timestamps
  // are stored as ISO strings so formatTimestamp can render them. Unknown or
  // non-time values stay null and render as "unknown time".
  const atMs = toTimeMs(e.at);
  const at = Number.isFinite(atMs) ? new Date(atMs).toISOString() : (firstString(e.at) ?? null);
  switch (e.type) {
    case 'reset':
      return createUpdateCenterState();
    case 'action/begin':
      return { ...s, busy: firstString(e.action) ?? 'action', error: null };
    case 'action/error': {
      const error = asObject(e.error) ?? {};
      return {
        ...s,
        busy: null,
        error: {
          action: firstString(e.action) ?? 'action',
          code: firstString(error.code) ?? 'unexpected_error',
          message: firstString(error.message) ?? String(e.error ?? 'Unknown error'),
          at,
        },
      };
    }
    case 'error/clear':
      return { ...s, error: null };
    case 'notice/dismiss':
      return { ...s, notice: null };
    case 'status/loaded': {
      const result = asObject(e.result);
      if (!result || result.ok !== true) {
        return { ...s, busy: null, error: statusUnavailableError(e.result, at, e.action ?? 'refresh') };
      }
      const previous = asObject(s.status);
      const changed = !!previous && previous.ok === true && (
        (firstString(previous.installId) ?? null) !== (firstString(result.installId) ?? null)
        || (Number.isInteger(previous.revision) ? previous.revision : null) !== (Number.isInteger(result.revision) ? result.revision : null)
      );
      if (changed && (s.consent || s.preview)) {
        return {
          ...s,
          busy: null,
          error: null,
          status: result,
          statusAt: at,
          preview: null,
          previewAt: null,
          consent: null,
          confirm: null,
          deferred: false,
          notice: 'The install changed since the preview. Preview again for a fresh one-time consent token.',
        };
      }
      return { ...s, busy: null, error: null, status: result, statusAt: at };
    }
    case 'tasks/set': {
      const value = Number.isInteger(e.activeTasks) && e.activeTasks >= 0 ? e.activeTasks : null;
      return { ...s, activeTasks: value, activeTasksAt: at };
    }
    case 'confirm/set': {
      const value = e.value === 'install' || e.value === 'rollback' ? e.value : null;
      if (value === 'install') {
        // The app-bundle safety guard blocks install/apply outright, even if a
        // ready preview was captured before the status learned about it.
        if (findBlockedAppBundleSafety(s.status) || findBlockedAppBundleSafety(s.preview)) return s;
        if (!(isPlainObject(s.preview) && s.preview.ok === true) || !effectiveConsentOf(s) || s.deferred === true) return s;
      }
      if (value === 'rollback') {
        if (!(isPlainObject(s.status) && s.status.ok === true && typeof s.status.backupId === 'string' && s.status.backupId.length > 0)) return s;
      }
      return { ...s, confirm: value };
    }
    case 'defer': {
      if (!(isPlainObject(s.preview) && s.preview.ok === true) || !effectiveConsentOf(s)) return s;
      return {
        ...s,
        deferred: true,
        confirm: null,
        notice: 'Install later: the staged candidate is kept. Nothing is installed until you confirm while idle.',
      };
    }
    case 'resume': {
      if (!(isPlainObject(s.preview) && s.preview.ok === true) || s.deferred !== true) return s;
      return { ...s, deferred: false, notice: null };
    }
    case 'check/loaded': {
      const result = asObject(e.result);
      const lastResult = buildLastResult('check', result, at);
      return {
        ...s,
        busy: null,
        error: null,
        check: result,
        checkAt: at,
        candidateId: result && result.ok === true && result.available === true ? firstString(result.candidateId, s.candidateId) : null,
        preview: null,
        previewAt: null,
        consent: null,
        confirm: null,
        deferred: false,
        lastResult,
      };
    }
    case 'preview/loaded': {
      const result = asObject(e.result);
      const ok = !!result && result.ok === true;
      const consentRaw = asObject(result?.consent);
      const consent = ok && consentRaw && consentRaw.required === true && typeof consentRaw.token === 'string' && consentRaw.token.length > 0
        ? { token: consentRaw.token, expiresAt: firstString(consentRaw.expiresAt) }
        : null;
      return {
        ...s,
        busy: null,
        error: null,
        preview: withoutPreviewToken(result),
        previewAt: at,
        consent,
        candidateId: firstString(result?.candidateId, s.candidateId),
        confirm: null,
        deferred: false,
        lastResult: buildLastResult('preview', result, at),
      };
    }
    case 'apply/loaded': {
      const result = asObject(e.result);
      const ok = !!result && result.ok === true;
      const next = {
        ...s,
        busy: null,
        error: null,
        preview: null,
        previewAt: null,
        consent: null,
        confirm: null,
        deferred: false,
        lastResult: buildLastResult('apply', result, at),
      };
      if (ok) {
        next.check = null;
        next.checkAt = null;
        if (isPlainObject(next.status) && next.status.ok === true) {
          next.status = {
            ...next.status,
            version: firstString(result.toVersion, next.status.version),
            dataSchemaVersion: Number.isInteger(result.dataSchemaVersion) ? result.dataSchemaVersion : next.status.dataSchemaVersion,
            revision: Number.isInteger(result.revision) ? result.revision : next.status.revision,
            backupId: firstString(result.backupId, next.status.backupId),
            previousVersion: firstString(result.fromVersion, next.status.previousVersion),
          };
        }
      }
      return next;
    }
    case 'rollback/loaded': {
      const result = asObject(e.result);
      const ok = !!result && result.ok === true;
      const next = {
        ...s,
        busy: null,
        error: null,
        rollback: result,
        rollbackAt: at,
        confirm: null,
        lastResult: buildLastResult('rollback', result, at),
      };
      if (ok) {
        next.preview = null;
        next.previewAt = null;
        next.consent = null;
        next.confirm = null;
        next.deferred = false;
        next.check = null;
        next.checkAt = null;
        next.candidateId = null;
        if (isPlainObject(next.status) && next.status.ok === true) {
          next.status = {
            ...next.status,
            version: firstString(result.toVersion, next.status.version),
            dataSchemaVersion: Number.isInteger(result.dataSchemaVersion) ? result.dataSchemaVersion : next.status.dataSchemaVersion,
            revision: Number.isInteger(result.revision) ? result.revision : next.status.revision,
            backupId: null,
            previousVersion: firstString(result.fromVersion, next.status.previousVersion),
          };
        }
      }
      return next;
    }
    case 'channel/loaded': {
      const result = asObject(e.result);
      const ok = !!result && result.ok === true;
      const changed = ok && result.changed === true;
      const next = {
        ...s,
        busy: null,
        error: null,
        lastResult: buildLastResult('channel', result, at),
      };
      if (ok) {
        if (isPlainObject(next.status) && next.status.ok === true) {
          next.status = {
            ...next.status,
            channel: firstString(result.channel, next.status.channel),
            revision: Number.isInteger(result.revision) ? result.revision : next.status.revision,
          };
        }
        if (changed) {
          next.preview = null;
          next.previewAt = null;
          next.consent = null;
          next.confirm = null;
          next.deferred = false;
          next.check = null;
          next.checkAt = null;
          next.candidateId = null;
          next.notice = 'Channel changed. Any pending preview consent was dropped; run Check now on the new channel.';
        }
      }
      return next;
    }
    default:
      return s;
  }
}

/**
 * Keyboard contract for the card: Escape cancels an open confirmation.
 * Enter/Space on the focused native <button> stay the browser's own behaviour.
 */
export function handleUpdateCenterKey(state, key) {
  const s = isPlainObject(state) ? state : null;
  if (!s) return state;
  if (key === 'Escape' && (s.confirm === 'install' || s.confirm === 'rollback')) {
    return updateCenterReducer(s, { type: 'confirm/set', value: null });
  }
  return state;
}

/** Deep-clone state for display, removing token fields and scrubbing tokens in text. */
export function stripSecrets(value) {
  const secrets = new Set();
  const collect = (node, key) => {
    if (typeof node === 'string') {
      if (key && /^(?:token|consentToken|nonce)$/i.test(key) && node.length >= 8) secrets.add(node);
      return;
    }
    if (Array.isArray(node)) { node.forEach((item) => collect(item, key)); return; }
    if (!isPlainObject(node)) return;
    for (const [childKey, child] of Object.entries(node)) collect(child, childKey);
  };
  collect(value, null);
  const clone = (node) => {
    if (typeof node === 'string') {
      let text = node;
      for (const secret of secrets) text = text.split(secret).join('[consent token hidden]');
      return text;
    }
    if (Array.isArray(node)) return node.map(clone);
    if (!isPlainObject(node)) return node;
    const out = {};
    for (const [key, child] of Object.entries(node)) {
      if (/^(?:token|consentToken|nonce)$/i.test(key)) continue;
      out[key] = clone(child);
    }
    return out;
  };
  return clone(value);
}

// ---------------------------------------------------------------------------
// View model (all enable/disable decisions live here)
// ---------------------------------------------------------------------------

export function selectUpdateCenter(state, options = {}) {
  const s = isPlainObject(state) ? state : {};
  const opts = isPlainObject(options) ? options : {};
  let nowMs = toTimeMs(opts.now);
  if (!Number.isFinite(nowMs)) nowMs = Date.now();
  const status = s.status && s.status.ok === true ? normalizeStatus(s.status) : null;
  const check = s.check ? normalizeCheckResult(s.check) : null;
  const preview = s.preview ? normalizePreviewResult(s.preview) : null;
  // V6.4 §8 D08: either the runtime's status or a refused preview tells us the
  // app-bundle safety gate blocked updates. Preview is the more specific fact.
  const statusAppBundle = status?.appBundleSafety && status.appBundleSafety.ok !== true ? status.appBundleSafety : null;
  const previewAppBundle = preview?.appBundleSafety && preview.appBundleSafety.ok !== true ? preview.appBundleSafety : null;
  const appBundleSafety = previewAppBundle ?? statusAppBundle ?? null;
  const appBundleBlocked = !!appBundleSafety;
  const appBundleSource = previewAppBundle ? 'preview' : (statusAppBundle ? 'status' : null);
  const rawActive = opts.activeTasks !== undefined ? opts.activeTasks : s.activeTasks;
  const activeTasks = Number.isInteger(rawActive) && rawActive >= 0 ? rawActive : null;
  // Accept either reducer state (state.consent) or raw engine-shaped state
  // ({ status, check, preview } where preview.consent carries the token).
  const effectiveConsent = effectiveConsentOf(s);
  const consentToken = effectiveConsent ? effectiveConsent.token : null;
  const consentPresent = !!consentToken;
  const consentExpiresAt = consentPresent ? (firstString(effectiveConsent.expiresAt) ?? null) : null;
  const consentExpiresMs = toTimeMs(consentExpiresAt ?? NaN);
  const consentExpired = consentPresent ? !(Number.isFinite(consentExpiresMs) && nowMs < consentExpiresMs) : false;
  const consentValid = consentPresent && !consentExpired;
  const previewOk = !!(preview && preview.ok === true);
  const previewReady = previewOk && consentValid && !appBundleBlocked;
  const deferred = s.deferred === true;
  const candidate = check && check.ok === true && check.available === true ? check : null;
  const busy = typeof s.busy === 'string' && s.busy ? s.busy : null;
  const backupId = status?.backupId ?? null;
  const rollbackAvailable = typeof backupId === 'string' && backupId.length > 0;
  const consentUsable = consentPresent && !consentExpired;
  const previewStatus = appBundleBlocked
    ? 'blocked'
    : (!preview ? 'idle' : (previewOk ? (deferred ? 'deferred' : (consentUsable ? 'ready' : 'expired')) : 'blocked'));
  const confirm = s.confirm === 'install' || s.confirm === 'rollback' ? s.confirm : null;

  // The preview response's activeTasks gate is a snapshot from preview time.
  // When a newer server-derived count is known (the controller re-reads it when
  // the owner presses Install update now), show that gate from the current
  // count so the gate list cannot say "verified 0" next to a blocked
  // confirmation. Only a ready preview is re-labelled: a blocked preview keeps
  // the gates that explain why that preview attempt was refused.
  let previewGates = preview ? preview.gates : [];
  if (previewOk && preview.gates.some((gate) => gate.id === 'activeTasks')) {
    const activeOk = activeTasks === 0;
    const activeCode = activeOk ? null : (activeTasks === null ? 'active_tasks_unknown' : 'active_tasks_running');
    previewGates = preview.gates.map((gate) => (gate.id === 'activeTasks'
      ? describeGate({ id: 'activeTasks', ok: activeOk, ...(activeCode ? { code: activeCode } : {}), detail: { activeTasks } })
      : gate));
  }

  let installBlock = null;
  if (!busy && confirm === 'install' && !deferred) {
    if (appBundleBlocked) {
      installBlock = { code: 'unsupported_app_bundle', kind: 'app-bundle', message: `${APP_BUNDLE_DISABLED_STATEMENT}.` };
    } else if (previewOk) {
      if (!consentPresent) installBlock = { code: 'consent_required', kind: 'consent', message: 'Preview again to issue a fresh one-time consent token.' };
      else if (consentExpired) installBlock = { code: 'consent_expired', kind: 'consent', message: `The preview consent expired at ${formatTimestamp(consentExpiresAt)}. Preview again to issue a fresh token.` };
      else if (activeTasks === null) installBlock = { code: 'active_tasks_unknown', kind: 'active-task', message: 'Active tasks were not verified. The update stays disabled until the count is a verified 0.' };
      else if (activeTasks > 0) installBlock = { code: 'active_tasks_running', kind: 'active-task', message: `${activeTasks} active task(s) are running. Update when idle: wait for them to finish, then preview again.` };
    }
  }

  const stagedByChannel = status?.stagedCandidates ?? null;
  const currentStaged = status?.channel ? (stagedByChannel?.[status.channel] ?? []) : [];
  const canInstall = !!(previewReady && !deferred && confirm === 'install' && activeTasks === 0 && !busy && !appBundleBlocked);

  const view = {
    now: nowMs,
    installed: {
      known: !!(status && status.version),
      version: status?.version ?? null,
      channel: status?.channel ?? null,
      channelLabel: channelLabel(status?.channel),
      channelSupported: !!status?.channel && UPDATE_CENTER_CHANNELS.includes(status.channel),
      dataSchemaVersion: status?.dataSchemaVersion ?? null,
      revision: status?.revision ?? null,
      installedAt: status?.installedAt ?? null,
      installId: status?.installId ?? null,
      previousVersion: status?.previousVersion ?? null,
      backupId,
      runtimeReportedAutoInstall: status?.autoInstall === true,
    },
    automaticInstall: { supported: UPDATE_CENTER_AUTO_INSTALL_SUPPORTED, enabled: false, label: 'Disabled — not supported' },
    appBundle: {
      disabled: appBundleBlocked,
      source: appBundleSource,
      statement: APP_BUNDLE_DISABLED_STATEMENT,
      safety: appBundleSafety,
    },
    channels: UPDATE_CENTER_CHANNELS.map((id) => ({
      id, label: channelLabel(id), current: status?.channel === id,
      disabled: !!busy || !status || !UPDATE_CENTER_CHANNELS.includes(status?.channel ?? ''),
    })),
    check: {
      ran: !!s.check, ok: !!(check && check.ok === true), available: !!(check && check.ok === true && check.available === true),
      code: check?.code ?? null, candidate,
    },
    staged: status ? {
      byChannel: stagedByChannel,
      current: currentStaged,
      pendingConsent: !!(status.pendingConsent || previewOk || consentPresent),
      backups: status.backups,
    } : null,
    preview: preview ? {
      ...preview,
      gates: previewGates,
      blockers: preview.blockers,
      consent: { present: consentPresent, expiresAt: consentExpiresAt, expired: consentExpired, hidden: true },
    } : null,
    previewStatus,
    activeTasks: { known: activeTasks !== null, value: activeTasks, idle: activeTasks === 0 },
    confirm,
    deferred,
    install: {
      ready: previewReady,
      confirmationOpen: !!(confirm === 'install' && previewReady && !deferred && previewStatus === 'ready'),
      canConfirm: canInstall,
      blocked: installBlock,
    },
    rollback: {
      available: rollbackAvailable,
      backupId,
      previousVersion: status?.previousVersion ?? null,
      confirmationOpen: !!(confirm === 'rollback' && rollbackAvailable),
      canConfirm: !!(rollbackAvailable && confirm === 'rollback' && !busy),
    },
    audit: status?.audit?.recent ?? [],
    auditCount: status?.audit?.count ?? 0,
    recovery: status?.recovery ?? preview?.recovery ?? check?.recovery ?? null,
    lastResult: isPlainObject(s.lastResult) ? s.lastResult : null,
    error: isPlainObject(s.error) ? s.error : null,
    notice: firstString(s.notice),
    busy,
    actions: {
      refresh: !busy,
      // A status-level app-bundle block disables Check too; a refused preview
      // leaves Check available so the owner can re-check after fixing the tree.
      check: !busy && !!(status && status.version) && !statusAppBundle,
      preview: !busy && !!candidate && !appBundleBlocked,
      askInstall: !busy && previewReady && !deferred && previewStatus === 'ready' && confirm !== 'install' && !appBundleBlocked,
      askRollback: !busy && rollbackAvailable && confirm !== 'rollback',
      apply: canInstall,
      rollback: !busy && rollbackAvailable && confirm === 'rollback',
      defer: !busy && previewReady && !appBundleBlocked,
      resume: !busy && deferred && previewOk && consentValid && !appBundleBlocked,
      taskRetry: !busy && previewOk && consentValid && !appBundleBlocked,
      channel: !busy && !!status,
    },
  };
  const secrets = [effectiveConsent?.token, s.consent?.token, s.preview?.consent?.token].filter((token) => typeof token === 'string' && token.length >= 16);
  return scrubValue(view, secrets);
}

/** The active consent object from reducer state or a raw engine preview result. */
function effectiveConsentOf(state) {
  if (!isPlainObject(state)) return null;
  const direct = isPlainObject(state.consent) && typeof state.consent.token === 'string' && state.consent.token.length > 0 ? state.consent : null;
  if (direct) return direct;
  const fromPreview = isPlainObject(state.preview?.consent) && typeof state.preview.consent.token === 'string' && state.preview.consent.token.length > 0 ? state.preview.consent : null;
  return fromPreview;
}

/** Recursively replace known secrets inside strings of a derived view. */
function scrubValue(value, secrets) {
  if (!Array.isArray(secrets) || secrets.length === 0) return value;
  const walk = (node) => {
    if (typeof node === 'string') {
      let text = node;
      for (const secret of secrets) text = text.split(secret).join('[consent token hidden]');
      return text;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (!isPlainObject(node)) return node;
    const out = {};
    for (const [key, child] of Object.entries(node)) out[key] = walk(child);
    return out;
  };
  return walk(value);
}

// ---------------------------------------------------------------------------
// HTML rendering — every dynamic value goes through txt()/attr() (escaped +
// token-redacted). Static markup is the only unescaped content.
// ---------------------------------------------------------------------------

export const UPDATE_CENTER_STYLES = `
.update-center{display:grid;gap:12px;min-width:0;color:inherit;background:inherit}
.update-center *{box-sizing:border-box}
.update-center h3{margin:0}
.update-center h4{margin:0 0 6px;font-size:13.5px}
.update-center h5{margin:10px 0 4px;font-size:12px}
.update-center p{margin:4px 0;color:var(--muted,inherit)}
.update-center strong{color:inherit}
.update-center ul,.update-center ol{padding-left:20px;margin:6px 0}
.update-center li{margin:4px 0;overflow-wrap:anywhere}
.update-center code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;overflow-wrap:anywhere}
.update-center__panel{border:1px solid var(--line,rgba(127,127,127,.3));border-radius:12px;padding:12px 14px;background:transparent;color:inherit;min-width:0}
.update-center__row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.update-center__facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px 14px;margin:8px 0 0}
.update-center__facts>div{min-width:0}
.update-center dt{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted,inherit)}
.update-center dd{margin:2px 0 0;overflow-wrap:anywhere}
.update-center__warning{border-left:3px solid var(--accent,currentColor);border-radius:6px;padding:8px 10px;background:rgba(127,127,127,.08);color:inherit}
.update-center__blocker{border-left:3px solid var(--danger,var(--accent,currentColor));padding-left:10px;margin:8px 0}
.update-center__notice{margin:0;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,.08);color:inherit}
.update-center button:focus-visible,.update-center [tabindex]:focus-visible{outline:2px solid var(--accent,currentColor);outline-offset:2px}
.update-center button[disabled]{opacity:.55;cursor:not-allowed}
.update-center__sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.update-center__channels{border:0;padding:0;margin:0;min-width:0}
.update-center__channels legend{font-weight:650;padding:0;margin-bottom:4px}
@media (max-width:560px){.update-center__facts{grid-template-columns:repeat(2,minmax(0,1fr))}.update-center__panel{padding:10px}}
`.trim();

export function renderUpdateCenterStyles() {
  return UPDATE_CENTER_STYLES;
}

function renderGatesList(ctx, gates) {
  if (!Array.isArray(gates) || gates.length === 0) return '';
  const items = gates.map((gate) => {
    const ok = gate.ok === true;
    const code = gate.code ? ` <code>${ctx.txt(gate.code)}</code>` : '';
    return `<li data-update-gate="${ctx.attr(gate.id)}" data-update-gate-ok="${ok ? 'true' : 'false'}"><span aria-hidden="true">${ok ? '✓' : '✗'}</span><span class="update-center__sr">${ok ? 'Passed' : 'Blocked'}: </span><strong>${ctx.txt(gate.label)}</strong> — ${ctx.txt(gate.summary)}${code}</li>`;
  }).join('');
  return `<ul class="update-center__gates" data-update-gates aria-label="Preview gates">${items}</ul>`;
}

function appBundleFactsHtml(ctx, safety) {
  if (!safety) return '';
  const rows = [];
  const add = (label, value) => {
    if (value) rows.push(`<div><dt>${ctx.txt(label)}</dt><dd><code>${ctx.txt(value)}</code></dd></div>`);
  };
  add('Scope', safety.scope);
  add('Reason', safety.reason);
  add('Path', safety.path);
  if (safety.target && safety.target !== safety.path) add('Target', safety.target);
  add('Required capability', safety.requiredCapability);
  return rows.length ? `<dl class="update-center__facts" data-update-app-bundle-details>${rows.join('')}</dl>` : '';
}

function renderBlockersList(ctx, blockers) {
  if (!Array.isArray(blockers) || blockers.length === 0) return '';
  const items = blockers.map((blocker) => {
    const safety = blocker.kind === 'app-bundle' ? appBundleFactsHtml(ctx, blocker.safety) : '';
    return `<li class="update-center__blocker" data-update-blocker="${ctx.attr(blocker.kind)}" data-update-blocker-gate="${ctx.attr(blocker.gate)}" data-update-code="${ctx.attr(blocker.code)}"><strong>${ctx.txt(blocker.title)}</strong><p>${ctx.txt(blocker.message)}</p>${safety}<p class="muted small">${ctx.txt(blocker.remedy)}</p></li>`;
  }).join('');
  return `<ul class="update-center__blockers" data-update-blockers aria-label="Update blockers">${items}</ul>`;
}

/**
 * V6.4 §8 D08: the honest app-bundle safety banner. Shown when updates status
 * reports appBundleSafety or a preview was refused `unsupported_app_bundle`.
 * Reason/path/target values are bounded by normalizeAppBundleSafety and escaped
 * through txt(); the guidance says plainly that nothing was installed.
 */
function renderAppBundleBlock(ctx) {
  const { view, txt, attr } = ctx;
  if (!view.appBundle.disabled) return '';
  const safety = view.appBundle.safety ?? {};
  const message = safety.message ?? explainUpdateCode('unsupported_app_bundle');
  return `<div class="update-center__panel update-center__warning" role="alert" data-update-app-bundle="disabled" data-update-app-bundle-source="${attr(view.appBundle.source ?? 'status')}" data-update-code="${attr(safety.code ?? 'unsupported_app_bundle')}">
    <h4 data-update-app-bundle-title>${txt(APP_BUNDLE_DISABLED_STATEMENT)}</h4>
    <p data-update-app-bundle-message>${txt(message)}</p>
    ${appBundleFactsHtml(ctx, safety)}
    <p class="muted small" data-update-app-bundle-guidance>This bundled updater only handles plain content files; it cannot verify, replace or re-sign a macOS app-bundle code signature. Preview and install are disabled for this install and no consent or apply request is sent. The generic check/preview/install flow stays available for plain (non-bundle) install roots. To move to a new build, open the app bundle and update or reinstall it with a signed app-bundle updater, then restart the app manually.</p>
  </div>`;
}

function renderInstalledBlock(ctx) {
  const { view, txt, attr } = ctx;
  const installed = view.installed;
  if (!installed.known) {
    return `<div class="update-center__panel" data-update-installed data-update-installed-known="false">
      <h4>Installed version</h4>
      <p>No installed version has been reported yet. Refresh status to load this install; updates stay unavailable until the version and channel are known.</p>
    </div>`;
  }
  const facts = [
    ['Version', `<dd data-update-installed-version>${txt(installed.version)}</dd>`],
    ['Channel', `<dd data-update-installed-channel="${attr(installed.channel ?? '')}">${txt(installed.channelLabel)}</dd>`],
    ['Data schema', `<dd data-update-data-schema>${installed.dataSchemaVersion === null ? 'not reported' : txt(String(installed.dataSchemaVersion))}</dd>`],
    ['Revision', `<dd data-update-revision>${installed.revision === null ? 'not reported' : txt(String(installed.revision))}</dd>`],
  ];
  if (installed.installedAt) facts.push(['Installed at', `<dd>${txt(formatTimestamp(installed.installedAt))}</dd>`]);
  return `<div class="update-center__panel" data-update-installed data-update-installed-known="true">
    <h4>Installed version</h4>
    <dl class="update-center__facts">${facts.map(([label, dd]) => `<div><dt>${txt(label)}</dt>${dd}</div>`).join('')}</dl>
  </div>`;
}

function renderChannelBlock(ctx) {
  const { view, txt, attr, s, id } = ctx;
  const installed = view.installed;
  const buttons = UPDATE_CENTER_CHANNELS.map((channel) => {
    const label = channelLabel(channel);
    const current = installed.channel === channel;
    const disabled = view.channels.find((item) => item.id === channel)?.disabled === true;
    return `<button type="button" class="btn${current ? ' primary' : ''}" data-update-action="channel" data-channel="${attr(channel)}" aria-pressed="${current ? 'true' : 'false'}"${disabled ? ' disabled' : ''}>${txt(label)}</button>`;
  }).join('');
  const unknown = installed.known && !installed.channelSupported
    ? `<p role="alert" data-update-channel-unknown>This install reports an unrecognised channel <code>${txt(installed.channel ?? '')}</code>. Channel switching is disabled until the runtime reports Stable, Beta or Development.</p>`
    : '';
  return `<fieldset class="update-center__channels" data-update-channels>
    <legend>Update channel</legend>
    <div class="update-center__row">${buttons}</div>
    <p class="muted small" id="${id}-channel-hint">Changing channel drops any pending preview consent and never installs anything. A candidate must match the followed channel.</p>
    ${unknown}
  </fieldset>`;
}

function renderCheckControls(ctx) {
  const { view, txt, id } = ctx;
  const busy = view.busy;
  const checkDisabled = !view.actions.check;
  const refreshDisabled = !view.actions.refresh;
  const hint = view.appBundle.disabled
    ? `${APP_BUNDLE_DISABLED_STATEMENT}. Preview and install are unavailable for this install.`
    : 'Checks a local candidate for this channel. No network download; nothing installs without preview and explicit consent.';
  return `<div class="update-center__row" data-update-check-controls>
    <button type="button" class="btn primary" data-update-action="check" id="${id}-check" aria-describedby="${id}-check-hint"${checkDisabled ? ' disabled aria-disabled="true"' : ''}>${txt(busy === 'check' ? 'Checking…' : 'Check now')}</button>
    <button type="button" class="btn" data-update-action="refresh"${refreshDisabled ? ' disabled aria-disabled="true"' : ''}>${txt(busy === 'refresh' ? 'Refreshing…' : 'Refresh status')}</button>
    <span class="muted small" id="${id}-check-hint">${txt(hint)}</span>
  </div>`;
}

function compatibilityText(check, installed) {
  const c = check?.compatibility;
  const kindLabel = check?.kind === 'downgrade' ? 'Downgrade' : check?.kind === 'upgrade' ? 'Upgrade' : check?.kind === 'same' ? 'Same version' : null;
  const from = check?.fromVersion ?? installed?.version ?? null;
  const to = check?.version ?? null;
  const parts = [];
  if (kindLabel && from && to && from !== to) parts.push(`${kindLabel} ${from} → ${to}`);
  else if (kindLabel) parts.push(kindLabel);
  if (c) {
    if (c.minVersion) parts.push(`minimum installed version ${c.minVersion}`);
    if (c.maxVersion) parts.push(`maximum installed version ${c.maxVersion}`);
    if (c.allowDowngrade === true && check?.kind === 'downgrade') parts.push('downgrade explicitly allowed');
    else if (c.allowDowngrade === false) parts.push('downgrades not allowed');
    if (c.dataSchemaFrom !== null || c.dataSchemaTo !== null) {
      parts.push(`data schema ${c.dataSchemaFrom ?? '?'} → ${c.dataSchemaTo ?? '?'}${c.dataSchemaFrom !== null && c.dataSchemaTo !== null && c.dataSchemaFrom !== c.dataSchemaTo ? ' (rollback across this change is refused)' : ''}`);
    }
  }
  if (!parts.length) return 'Compatibility details were not reported. Preview re-checks the version, data schema and backup gates against this install.';
  return parts.join(' · ');
}

function renderCheckResult(ctx) {
  const { s, view, txt, attr, id } = ctx;
  if (!view.check.ran) {
    return `<p class="muted small" data-update-check="idle">No update check has been run in this session. Check now validates a local candidate for this channel.</p>`;
  }
  const check = view.check.candidate ?? normalizeCheckResult(s.check);
  if (!check) return '';
  if (!check.ok) {
    const help = explainUpdateCode(check.code);
    return `<div class="update-center__panel update-center__warning" role="alert" data-update-check="failed" data-update-code="${attr(check.code ?? 'error')}">
      <h4>Update check failed</h4>
      <p>${txt(help)}</p>
      ${check.message ? `<p class="muted small">Runtime message: ${txt(check.message)}</p>` : ''}
      <p class="muted small">Code: <code>${txt(check.code ?? 'unknown')}</code> · Nothing was staged or installed.</p>
    </div>`;
  }
  if (check.available !== true) {
    return `<div class="update-center__panel" role="status" data-update-check="unavailable" data-update-code="${attr(check.code ?? 'unavailable')}">
      <h4>No update available${check.version ? ` — ${txt(check.version)}` : ''}</h4>
      <p>${txt(explainUpdateCode(check.code))}</p>
      ${check.message ? `<p class="muted small">Runtime message: ${txt(check.message)}</p>` : ''}
      <p class="muted small">Code: <code>${txt(check.code ?? 'unavailable')}</code> · Nothing was staged or installed.</p>
    </div>`;
  }
  const c = normalizeCheckResult(s.check);
  const installed = view.installed;
  const kind = c.kind === 'downgrade' ? 'Downgrade' : c.kind === 'upgrade' ? 'Upgrade' : c.kind === 'same' ? 'Same version' : 'Update';
  const size = c.totalBytes !== null
    ? `${formatBytes(c.totalBytes)}${c.artifacts !== null ? ` · ${c.artifacts} artifact${c.artifacts === 1 ? '' : 's'}` : ''}`
    : (c.artifacts !== null ? `size not reported · ${c.artifacts} artifact${c.artifacts === 1 ? '' : 's'}` : 'size not reported');
  const changelog = c.changelog.length
    ? `<ul data-update-changelog>${c.changelog.map((line) => `<li>${txt(line)}</li>`).join('')}</ul>`
    : `<p class="muted small" data-update-changelog="empty">No changelog was provided with this candidate.</p>`;
  const previewDisabled = !view.actions.preview;
  const previewHint = view.appBundle.disabled
    ? `${APP_BUNDLE_DISABLED_STATEMENT}. Preview and install are disabled for this install; nothing was installed.`
    : 'Preview verifies the staged candidate, checks compatibility, active tasks, disk and backup, and issues a one-time consent token. Nothing is installed.';
  return `<div class="update-center__panel" data-update-candidate="${attr(c.candidateId ?? '')}" data-update-available="true">
    <div class="update-center__row">
      <h4>Update available — version ${txt(c.version ?? 'unknown')}</h4>
      <span class="badge" data-update-kind="${attr(c.kind ?? '')}">${txt(kind)}</span>
      <span class="badge" data-update-staged="${c.staged ? 'true' : 'false'}">${txt(c.staged ? 'Staged and verified' : 'Not staged')}</span>
    </div>
    <dl class="update-center__facts">
      <div><dt>Installed version</dt><dd>${txt(installed.version ?? c.fromVersion ?? 'unknown')}</dd></div>
      <div><dt>Available version</dt><dd data-update-available-version>${txt(c.version ?? 'unknown')}</dd></div>
      <div><dt>Channel</dt><dd>${txt(channelLabel(c.channel ?? installed.channel))}</dd></div>
      <div><dt>Update size</dt><dd data-update-size>${txt(size)}</dd></div>
      <div><dt>Released</dt><dd>${txt(c.releasedAt ? formatTimestamp(c.releasedAt) : 'not reported')}</dd></div>
      <div><dt>Compatibility</dt><dd data-update-compatibility>${txt(compatibilityText(c, installed))}</dd></div>
      <div><dt>Staged candidate</dt><dd data-update-candidate-id><code>${txt(c.candidateId ?? 'not reported')}</code></dd></div>
      <div><dt>Automatic install</dt><dd>Disabled — not supported</dd></div>
    </dl>
    <h5>Changelog</h5>
    ${changelog}
    <div class="update-center__row">
      <button type="button" class="btn primary" data-update-action="preview" data-candidate="${attr(c.candidateId ?? '')}" aria-describedby="${id}-preview-hint"${previewDisabled ? ' disabled aria-disabled="true"' : ''}>${txt(view.busy === 'preview' ? 'Previewing…' : 'Preview update')}</button>
      <span class="muted small" id="${id}-preview-hint">${txt(previewHint)}</span>
    </div>
  </div>`;
}

function renderStagedBlock(ctx) {
  const { view, txt, attr } = ctx;
  if (!view.staged) {
    return `<div class="update-center__panel" data-update-staged-candidates data-update-staged-known="false">
      <h4>Staged candidates</h4>
      <p class="muted small">Staged candidate status is unavailable until the runtime reports this install.</p>
    </div>`;
  }
  const entries = Object.entries(view.staged.byChannel ?? {});
  const list = entries.length
    ? `<ul data-update-staged-list>${entries.map(([channel, ids]) => `<li data-update-staged-channel="${attr(channel)}"><strong>${txt(channelLabel(channel))}:</strong> ${ids.length ? ids.map((cid) => `<code>${txt(shortId(cid))}</code>`).join(', ') : 'none'}</li>`).join('')}</ul>`
    : `<p class="muted small">No staged candidates reported.</p>`;
  return `<div class="update-center__panel" data-update-staged-candidates data-update-staged-known="true">
    <h4>Staged candidates</h4>
    ${list}
    <p class="muted small">Staged candidates are validated copies kept by the runtime for preview. They are not installed.</p>
    <p class="muted small" data-update-pending-consent="${view.staged.pendingConsent ? 'true' : 'false'}">${txt(view.staged.pendingConsent ? 'A preview consent is pending; the token is held privately and never shown.' : 'No preview consent is pending.')}</p>
  </div>`;
}

function renderIdleState(ctx) {
  const active = ctx.view.activeTasks;
  if (active.idle) {
    return `<p class="muted small" data-update-idle-state="idle">No active tasks are running — update when idle is available.</p>`;
  }
  if (active.known) {
    return `<p class="update-center__warning" data-update-idle-state="busy">${ctx.txt(`${active.value} active task(s) are running. Update when idle: wait for them to finish, then preview again.`)}</p>`;
  }
  return `<p class="update-center__warning" data-update-idle-state="unknown">Active-task count not verified. Update when idle stays disabled until the count is a verified 0.</p>`;
}

function renderPreviewBlock(ctx) {
  const { view, s, txt, attr, id } = ctx;
  const preview = view.preview;
  if (!preview) return '';
  const busy = view.busy;
  if (view.appBundle.disabled && preview.ok === true) {
    // A ready preview was held when the status learned that this install is an
    // app bundle: never show "Ready to install". Replace it with the refusal.
    const gates = renderGatesList(ctx, preview.gates);
    return `<div class="update-center__panel update-center__warning" role="alert" data-update-preview="blocked" data-update-code="${attr(view.appBundle.safety?.code ?? 'unsupported_app_bundle')}">
      <h4>${txt(APP_BUNDLE_DISABLED_STATEMENT)}</h4>
      <p>${txt('Preview and install are disabled for this install. Nothing was installed and no consent token is valid.')}</p>
      ${gates ? `<h5>Preview gates</h5>${gates}` : ''}
    </div>`;
  }
  if (preview.ok !== true) {
    const candidateId = preview.candidateId ?? view.check.candidate?.candidateId ?? '';
    const retry = preview.retryAfter ? ` Retry after ${formatTimestamp(preview.retryAfter)}.` : '';
    const gates = renderGatesList(ctx, preview.gates);
    const previewAgainDisabled = !view.actions.preview;
    const blockedHint = view.appBundle.disabled
      ? 'Preview is disabled for this install — a signed app-bundle updater is required. Nothing was installed.'
      : 'Fix the blockers above, then preview again. Nothing was installed.';
    return `<div class="update-center__panel update-center__warning" role="alert" data-update-preview="blocked" data-update-code="${attr(preview.code ?? 'blocked')}">
      <h4>${txt(view.appBundle.disabled ? 'App bundle updates are disabled in this build' : 'Update blocked')}</h4>
      <p>${txt(explainUpdateCode(preview.code))}${txt(retry)}</p>
      ${renderBlockersList(ctx, preview.blockers)}
      ${gates ? `<h5>Preview gates</h5>${gates}` : ''}
      <div class="update-center__row">
        <button type="button" class="btn" data-update-action="preview" data-candidate="${attr(candidateId)}"${previewAgainDisabled ? ' disabled aria-disabled="true"' : ''}>${txt(busy === 'preview' ? 'Previewing…' : 'Preview again')}</button>
        <span class="muted small">${txt(blockedHint)}</span>
      </div>
    </div>`;
  }
  const gates = renderGatesList(ctx, preview.gates);
  const estimate = preview.estimate;
  const estimateRows = estimate ? [
    ['Payload', estimate.payloadBytes], ['Backup (app + data)', estimate.backupBytes], ['Reserve', estimate.reserveBytes], ['Disk required', estimate.diskRequiredBytes],
  ].filter(([, value]) => value !== null).map(([label, value]) => `<div><dt>${txt(label)}</dt><dd>${txt(formatBytes(value))}</dd></div>`).join('') : '';
  const backup = preview.backup;
  const backupText = backup && (backup.backupId || backup.bytes !== null)
    ? `Verified backup plan: <code>${txt(backup.backupId ?? 'id pending')}</code>${backup.bytes !== null ? ` — ${txt(formatBytes(backup.bytes))}` : ''}${backup.includes.length ? ` · includes ${txt(backup.includes.join(' + '))}` : ''}.`
    : 'The preview did not report a backup plan.';
  const consentPresent = preview.consent?.present === true;
  const consentExpired = consentPresent && preview.consent?.expired === true;
  const consentBroken = !consentPresent || consentExpired;
  const consentText = consentBroken
    ? (consentPresent
      ? `The one-time consent token expired at ${formatTimestamp(preview.consent?.expiresAt)}. Preview again to issue a fresh token and re-check every gate. Nothing was installed.`
      : 'No usable preview consent is held. Preview again to issue a fresh one-time token and re-check every gate. Nothing was installed.')
    : `One-time consent token issued and held in memory. It is not shown here and is not written into this markup. It expires at ${formatTimestamp(preview.consent?.expiresAt)}.`;
  const gatesHtml = gates ? `<h5>Preview gates</h5>${gates}` : `<p class="muted small">The runtime did not report individual gates.</p>`;
  const estimateHtml = estimateRows ? `<h5>Size estimate</h5><dl class="update-center__facts" data-update-estimate>${estimateRows}</dl>` : '';
  const activeTasksBlocked = view.install.ready && !view.activeTasks.idle;
  const readyHeader = s.deferred === true
    ? 'Update deferred — install later'
    : consentBroken
      ? (consentPresent ? 'Preview consent expired' : 'Preview consent missing')
      : activeTasksBlocked
        ? (view.activeTasks.known ? 'Install blocked — active tasks are running' : 'Install blocked — active-task count not verified')
        : 'Ready to install';

  let actionHtml = '';
  const candidateId = preview.candidateId ?? view.check.candidate?.candidateId ?? '';
  const previewAgainDisabled = !view.actions.preview;
  if (consentBroken && s.deferred !== true) {
    actionHtml = `<div class="update-center__row"><button type="button" class="btn primary" data-update-action="preview" data-candidate="${attr(candidateId)}"${previewAgainDisabled ? ' disabled aria-disabled="true"' : ''}>Preview again</button><span class="muted small">Every gate is re-checked and a fresh consent token is issued.</span></div>`;
  } else if (s.deferred === true) {
    actionHtml = `<div class="update-center__row">
      ${consentBroken
        ? ''
        : `<button type="button" class="btn primary" data-update-action="resume"${busy ? ' disabled aria-disabled="true"' : ''}>Resume install preview</button>`}
      <button type="button" class="btn" data-update-action="preview" data-candidate="${attr(candidateId)}"${previewAgainDisabled ? ' disabled aria-disabled="true"' : ''}>Preview again</button>
      <span class="muted small">Install later keeps the staged candidate on this install. Nothing is installed until you confirm while idle.</span>
    </div>`;
  } else if (view.confirm === 'install' && view.install.confirmationOpen) {
    const blocked = view.install.blocked;
    // The idle-state paragraph above already carries the full active-task
    // sentence (and the data-update-idle-state hook). Keep this alert's copy
    // distinct instead of rendering the same busy sentence twice.
    const blockedMessage = blocked && blocked.kind === 'active-task'
      ? (blocked.code === 'active_tasks_unknown'
        ? 'The install control stays disabled until the active-task count is verified.'
        : 'The install control stays disabled until every active task has finished.')
      : blocked?.message;
    const blockedHtml = blocked
      ? `<p class="update-center__warning" role="alert" data-update-install-blocked="${attr(blocked.kind)}" data-update-install-blocked-code="${attr(blocked.code)}">${txt(blockedMessage)}</p>`
      : `<p class="muted small" data-update-install-blocked="none">No active tasks (verified 0) and the consent is valid.</p>`;
    actionHtml = `<div class="update-center__panel" role="group" aria-labelledby="${id}-confirm-title" data-update-confirm="install">
      <h4 id="${id}-confirm-title">Confirm update to ${txt(preview.toVersion ?? 'the available version')}</h4>
      <p>Install version ${txt(preview.toVersion ?? '')} now? Shall backs up the app and owner data first, then applies the staged candidate. Live owner data is not replaced. The one-time consent token is used once.</p>
      <p class="update-center__warning" data-update-rollback-warning>Rollback warning: rollback restores the previous app and keeps live owner data. It is refused if the update changed the data schema — the backup then stays for manual recovery. Rollback is never automatic.</p>
      ${renderIdleState(ctx)}
      ${blockedHtml}
      <div class="update-center__row">
        <button type="button" class="btn primary" data-update-action="apply" aria-describedby="${id}-idle-hint"${view.actions.apply ? '' : ' disabled aria-disabled="true"'}>${txt(busy === 'apply' ? 'Installing…' : 'Install update now')}</button>
        <button type="button" class="btn" data-update-action="cancel-confirm"${busy ? ' disabled aria-disabled="true"' : ''}>Cancel</button>
        <button type="button" class="btn" data-update-action="later"${busy ? ' disabled aria-disabled="true"' : ''}>Install later</button>
      </div>
      <p class="muted small" id="${id}-idle-hint">Update when idle: the install button stays disabled unless active tasks are a verified 0 and the consent is valid. Escape cancels this confirmation.</p>
    </div>`;
  } else {
    actionHtml = `${renderIdleState(ctx)}
    <div class="update-center__row">
      <button type="button" class="btn primary" data-update-action="ask-install"${view.actions.askInstall ? '' : ' disabled aria-disabled="true"'}>Install update…</button>
      <button type="button" class="btn" data-update-action="later"${view.actions.defer ? '' : ' disabled aria-disabled="true"'}>Install later</button>
      <button type="button" class="btn" data-update-action="preview" data-candidate="${attr(candidateId)}"${previewAgainDisabled ? ' disabled aria-disabled="true"' : ''}>Preview again</button>
    </div>`;
  }

  return `<div class="update-center__panel" data-update-preview="${attr(view.previewStatus)}" data-update-consent="${consentBroken ? 'expired' : 'hidden'}">
    <h4>${txt(readyHeader)} — version ${txt(preview.toVersion ?? 'available')}</h4>
    ${gatesHtml}
    ${estimateHtml}
    <p data-update-backup-plan>${backupText}</p>
    <div class="update-center__consent" data-update-consent-hidden="true">
      <h5>Explicit consent</h5>
      <p>${txt(consentText)}</p>
      <p class="muted small">Preview does not install anything. Installing consumes this token once; a new preview, channel change or install change invalidates it.</p>
    </div>
    ${s.deferred === true ? renderIdleState(ctx) : ''}
    ${actionHtml}
  </div>`;
}

function renderRollbackBlock(ctx) {
  const { view, txt, attr, id } = ctx;
  const busy = view.busy;
  const warning = 'Rollback restores the previous app and keeps live owner data. It never deletes or merges data written after the update. If the update changed the data schema, rollback is refused and the backup stays for manual recovery. Rollback is never automatic.';
  if (!view.rollback.available) {
    return `<div class="update-center__panel" data-update-rollback data-update-rollback-available="false">
      <h4>Rollback</h4>
      <p class="update-center__warning" data-update-rollback-warning>${txt(warning)}</p>
      <p class="muted small">Rollback is unavailable: this install has no recorded backup. A verified backup is created only when an update is applied.</p>
    </div>`;
  }
  const confirmHtml = view.rollback.confirmationOpen
    ? `<div class="update-center__panel" role="group" aria-labelledby="${id}-rollback-confirm-title" data-update-confirm="rollback">
        <h5 id="${id}-rollback-confirm-title">Confirm rollback to ${txt(view.rollback.previousVersion ?? 'the backup version')}</h5>
        <p>Restore the app from backup <code>${txt(view.rollback.backupId ?? '')}</code>? Live owner data is not replaced or deleted. The backup is kept after rollback. This is an explicit owner action.</p>
        <div class="update-center__row">
          <button type="button" class="btn primary" data-update-action="rollback"${view.actions.rollback ? '' : ' disabled aria-disabled="true"'}>${txt(busy === 'rollback' ? 'Rolling back…' : 'Confirm rollback')}</button>
          <button type="button" class="btn" data-update-action="cancel-confirm"${busy ? ' disabled aria-disabled="true"' : ''}>Cancel</button>
        </div>
      </div>`
    : `<div class="update-center__row"><button type="button" class="btn" data-update-action="ask-rollback"${view.actions.askRollback ? '' : ' disabled aria-disabled="true"'}>Roll back…</button><span class="muted small">You will be asked to confirm. Nothing rolls back automatically.</span></div>`;
  return `<div class="update-center__panel" data-update-rollback data-update-rollback-available="true">
    <h4>Rollback</h4>
    <p class="update-center__warning" data-update-rollback-warning>${txt(warning)}</p>
    <p class="muted small">Previous version: <strong>${txt(view.rollback.previousVersion ?? 'not reported')}</strong> · Backup: <code>${txt(view.rollback.backupId ?? '')}</code></p>
    ${confirmHtml}
  </div>`;
}

function renderLastResultBlock(ctx) {
  const { view, txt, attr } = ctx;
  const result = view.lastResult;
  if (!result) {
    const latest = view.audit.length ? view.audit[view.audit.length - 1] : null;
    const latestText = latest
      ? `No action has been run in this session. Latest recorded audit entry: ${latest.action} — ${latest.outcome}${latest.code ? ` (${latest.code})` : ''} · ${formatTimestamp(latest.at)}.`
      : 'No update action has been run in this session.';
    return `<div class="update-center__panel" data-update-last-result="none" role="status" aria-live="polite">
      <h4>Last result</h4>
      <p class="muted small">${txt(latestText)}</p>
    </div>`;
  }
  const action = firstString(result.action) ?? 'action';
  const outcome = firstString(result.outcome) ?? (result.ok === true ? 'success' : 'failed');
  const failed = result.ok !== true;
  const title = txt(result.title ?? (result.ok === true ? 'Done' : 'Failed'));
  const message = result.message ? `<p>${txt(result.message)}</p>` : '';
  const alert = failed
    ? `<div class="update-center__warning" role="alert" data-update-result-error data-update-code="${attr(result.code ?? 'error')}"><strong>${title}</strong>${message}<p class="muted small">Code: <code>${txt(result.code ?? 'error')}</code>${result.cause ? ` · Cause: <code>${txt(result.cause)}</code>` : ''}</p></div>`
    : `<p><strong>${title}</strong> <time class="muted small">${txt(formatTimestamp(result.at))}</time></p>${message}`;
  const extras = [];
  if (result.fromVersion || result.toVersion) extras.push(`<div><dt>Version</dt><dd>${txt(`${result.fromVersion ?? '?'} → ${result.toVersion ?? '?'}`)}</dd></div>`);
  if (result.candidateId) extras.push(`<div><dt>Candidate</dt><dd><code>${txt(result.candidateId)}</code></dd></div>`);
  if (result.backupId) extras.push(`<div><dt>Backup</dt><dd><code>${txt(result.backupId)}</code></dd></div>`);
  if (action === 'apply') {
    extras.push(`<div><dt>Consent token</dt><dd data-update-consent-result="${attr(result.consentResult ?? 'none')}">${txt(consentResultLabel(result.consentResult))}</dd></div>`);
  }
  const detail = result.detail && result.detail !== result.title
    ? `<p class="muted small">Runtime message: ${txt(result.detail)}</p>` : '';
  return `<div class="update-center__panel" data-update-last-result="${attr(action)}" data-update-outcome="${attr(outcome)}" role="status" aria-live="polite">
    <h4>Last result — ${txt(UPDATE_CENTER_ACTION_LABELS[action] ?? action)}</h4>
    ${alert}
    ${extras.length ? `<dl class="update-center__facts">${extras.join('')}</dl>` : ''}
    ${detail}
  </div>`;
}

function renderAuditBlock(ctx) {
  const { view, txt, attr } = ctx;
  const entries = view.audit;
  const rows = entries.map((entry) => `<li data-update-audit-entry="${attr(entry.action)}">
      <time>${txt(formatTimestamp(entry.at))}</time> · <strong>${txt(entry.action)}</strong> — ${txt(entry.outcome)}${entry.code ? ` (<code>${txt(entry.code)}</code>)` : ''}${entry.fromVersion || entry.toVersion ? ` · ${txt(entry.fromVersion ?? '?')} → ${txt(entry.toVersion ?? '?')}` : ''}${entry.candidateId ? ` · <code>${txt(shortId(entry.candidateId))}</code>` : ''}
    </li>`).join('');
  return `<div class="update-center__panel" data-update-audit data-update-audit-count="${attr(String(view.auditCount))}">
    <h4>Recent update activity</h4>
    ${entries.length ? `<ol class="update-center__audit">${rows}</ol>${view.auditCount > entries.length ? `<p class="muted small">Showing the newest ${entries.length} of ${view.auditCount} recorded entries.</p>` : ''}` : '<p class="muted small">No update activity has been recorded yet.</p>'}
  </div>`;
}

function renderAutoInstallBlock(ctx) {
  const { txt } = ctx;
  return `<div class="update-center__panel update-center__auto-install" data-update-auto-install="disabled" aria-disabled="true">
    <h4>Automatic installation</h4>
    <p><strong>Disabled — automatic installation is not supported.</strong></p>
    <p class="muted small">${txt('There is no toggle. Updates are only installed after a preview, a verified idle state and an explicit one-time consent token. Shipped builds never install in the background.')}</p>
  </div>`;
}

/**
 * Render the full Settings → Updates & Versions card as escaped HTML.
 * options: { now, activeTasks, id = 'v3-updates-card', includeStyles = true }
 * The returned markup never contains the consent token.
 */
export function renderUpdateCenter(state, options = {}) {
  const s = isPlainObject(state) ? state : createUpdateCenterState();
  const opts = isPlainObject(options) ? options : {};
  const view = selectUpdateCenter(s, opts);
  const rawId = typeof opts.id === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(opts.id) ? opts.id : 'v3-updates-card';
  const id = rawId;
  const secrets = [];
  const consent = effectiveConsentOf(s);
  if (consent) secrets.push(consent.token);
  if (typeof s.consent?.token === 'string') secrets.push(s.consent.token);
  if (typeof s.preview?.consent?.token === 'string') secrets.push(s.preview.consent.token);
  const txt = (value, max = 4000) => escapeHtml(clampString(redactSecrets(value, secrets), max));
  const attr = (value) => escapeHtml(redactSecrets(value, secrets));
  const ctx = { s, view, id, txt, attr };

  const busy = view.busy;
  let phase = 'idle';
  if (busy) {
    phase = ({ check: 'checking', preview: 'previewing', apply: 'installing', rollback: 'rolling-back', channel: 'switching-channel', refresh: 'refreshing' })[busy] ?? 'busy';
  } else if (view.previewStatus === 'blocked') phase = 'blocked';
  else if (view.previewStatus === 'expired') phase = 'expired';
  else if (view.previewStatus === 'deferred') phase = 'deferred';
  else if (view.previewStatus === 'ready') phase = 'ready';
  else if (view.check.available) phase = 'available';
  else if (view.error) phase = 'error';
  else if (view.lastResult && view.lastResult.ok === false) phase = 'failed';

  const error = view.error
    ? `<div class="update-center__warning" role="alert" data-update-error data-update-error-code="${attr(view.error.code ?? 'error')}"><strong>${txt(`Could not complete: ${UPDATE_CENTER_ACTION_LABELS[view.error.action] ?? view.error.action ?? 'update action'}`)}</strong><p>${txt(view.error.message ?? '')}</p><p class="muted small">Code: <code>${txt(view.error.code ?? 'error')}</code>${view.error.at ? ` · ${txt(formatTimestamp(view.error.at))}` : ''}</p></div>`
    : '';
  const notice = view.notice
    ? `<p class="update-center__notice" role="status" data-update-notice>${txt(view.notice)}</p>`
    : '';
  const recovery = view.recovery && view.recovery.recovered === true
    ? `<p class="update-center__notice" role="status" data-update-recovery>${txt(`Recovered an interrupted update before loading${view.recovery.version ? `: version ${view.recovery.version} restored` : ''}.`)}</p>`
    : '';
  const autoWarning = view.installed.runtimeReportedAutoInstall
    ? `<p class="update-center__warning" role="alert" data-update-auto-install-warning>${txt('The runtime reported autoInstall:true. Automatic installation is not supported and stays disabled here; preview and explicit consent are still required.')}</p>`
    : '';

  return `<section class="card setting-card update-center" id="${id}" tabindex="-1" data-update-center data-update-phase="${attr(phase)}" data-update-app-bundle-disabled="${view.appBundle.disabled ? 'true' : 'false'}" aria-labelledby="${id}-title" aria-busy="${busy ? 'true' : 'false'}">${opts.includeStyles === false ? '' : `<style>${UPDATE_CENTER_STYLES}</style>`}
  <header>
    <h3 id="${id}-title">Updates &amp; Versions</h3>
    <p>Local, verified update candidates with explicit consent. Nothing is downloaded or installed automatically.</p>
  </header>
  ${renderAppBundleBlock(ctx)}
  ${error}
  ${notice}
  ${recovery}
  ${autoWarning}
  ${renderInstalledBlock(ctx)}
  ${renderChannelBlock(ctx)}
  ${renderCheckControls(ctx)}
  ${renderCheckResult(ctx)}
  ${renderStagedBlock(ctx)}
  ${renderPreviewBlock(ctx)}
  ${renderRollbackBlock(ctx)}
  ${renderLastResultBlock(ctx)}
  ${renderAuditBlock(ctx)}
  ${renderAutoInstallBlock(ctx)}
</section>`;
}

// ---------------------------------------------------------------------------
// Controller — optional wiring of the pure state machine to injected adapters
// ---------------------------------------------------------------------------

const ADAPTER_ALIASES = Object.freeze({
  getStatus: ['getStatus', 'status'],
  checkNow: ['checkNow', 'check', 'checkForUpdate'],
  previewUpdate: ['previewUpdate', 'preview'],
  applyUpdate: ['applyUpdate', 'apply'],
  rollbackUpdate: ['rollbackUpdate', 'rollback'],
  setChannel: ['setChannel', 'channel'],
  getActiveTasks: ['getActiveTasks', 'activeTasks'],
  now: ['now', 'nowMs'],
});

/**
 * Create a controller bound to data adapters (flat options or `adapters`).
 * It never logs, never touches the DOM and never persists the consent token.
 */
export function createUpdateCenterController(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const adapters = isPlainObject(opts.adapters) ? opts.adapters : {};
  const resolve = (name) => {
    for (const alias of ADAPTER_ALIASES[name] ?? [name]) {
      if (typeof adapters[alias] === 'function') return adapters[alias];
      if (typeof opts[alias] === 'function') return opts[alias];
    }
    return null;
  };
  const a = {
    getStatus: resolve('getStatus'),
    checkNow: resolve('checkNow'),
    previewUpdate: resolve('previewUpdate'),
    applyUpdate: resolve('applyUpdate'),
    rollbackUpdate: resolve('rollbackUpdate'),
    setChannel: resolve('setChannel'),
    getActiveTasks: resolve('getActiveTasks'),
    now: resolve('now'),
  };
  const now = () => {
    const value = a.now ? a.now() : Date.now();
    const ms = toTimeMs(value);
    return Number.isFinite(ms) ? ms : Date.now();
  };
  let state = createUpdateCenterState(opts.initialState);
  const listeners = new Set();
  const emit = () => {
    const snapshot = getPublicState();
    for (const listener of [...listeners]) {
      try { listener(snapshot); } catch { /* listener errors never break update state */ }
    }
  };
  const dispatch = (event) => {
    state = updateCenterReducer(state, event);
    emit();
    return state;
  };
  const getState = () => state;
  const getPublicState = () => stripSecrets(state);

  const adapterError = (name) => {
    const error = new Error(`Update center adapter "${name}" is not configured.`);
    error.code = 'adapter_missing';
    return error;
  };

  async function invoke(action, call) {
    dispatch({ type: 'action/begin', action });
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      const payload = {
        code: firstString(error?.code) ?? 'unexpected_error',
        message: firstString(error?.message) ?? String(error ?? 'Unknown error'),
      };
      dispatch({ type: 'action/error', action, error: payload, at: now() });
      return { ok: false, error: payload };
    }
  }
  function requireFn(name) {
    if (typeof a[name] !== 'function') throw adapterError(name);
    return a[name];
  }

  async function refresh() {
    const result = await invoke('refresh', () => requireFn('getStatus')());
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, thrown: true };
    dispatch({ type: 'status/loaded', result: result.value, at: now() });
    return result.value;
  }

  // V6.4 §8 D08: a local refusal before any adapter call. Nothing is POSTed for
  // preview/apply while the app-bundle safety gate blocks this install.
  function refuseAppBundleLocal(action) {
    const payload = { code: 'unsupported_app_bundle', message: explainUpdateCode('unsupported_app_bundle') };
    dispatch({ type: 'action/error', action, error: payload, at: now() });
    return { ok: false, code: payload.code, message: payload.message, thrown: true };
  }

  async function checkNow() {
    const currentView = selectUpdateCenter(state, { now: now() });
    if (currentView.appBundle.disabled && currentView.appBundle.source === 'status') return refuseAppBundleLocal('check');
    const result = await invoke('check', () => requireFn('checkNow')({ channel: state.status?.channel ?? null }));
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, thrown: true };
    dispatch({ type: 'check/loaded', result: result.value, at: now() });
    await refresh();
    return result.value;
  }

  async function resolveActiveTasks() {
    if (typeof a.getActiveTasks !== 'function') return Number.isInteger(state.activeTasks) && state.activeTasks >= 0 ? state.activeTasks : null;
    try {
      const raw = await a.getActiveTasks();
      let value = null;
      if (Number.isInteger(raw) && raw >= 0) value = raw;
      else if (isPlainObject(raw) && Number.isInteger(raw.activeTasks) && raw.activeTasks >= 0) value = raw.activeTasks;
      dispatch({ type: 'tasks/set', activeTasks: value, at: now() });
      return value;
    } catch {
      dispatch({ type: 'tasks/set', activeTasks: null, at: now() });
      return null;
    }
  }

  function setActiveTasks(value) {
    dispatch({ type: 'tasks/set', activeTasks: Number.isInteger(value) && value >= 0 ? value : null, at: now() });
  }

  async function preview(candidateId) {
    if (selectUpdateCenter(state, { now: now() }).appBundle.disabled) return refuseAppBundleLocal('preview');
    const chosen = firstString(candidateId, state.candidateId, state.check?.candidateId) ?? state.candidateId ?? state.check?.candidateId ?? null;
    const activeTasks = await resolveActiveTasks();
    const result = await invoke('preview', () => requireFn('previewUpdate')({
      candidateId: chosen ?? undefined,
      activeTasks: activeTasks === null ? undefined : activeTasks,
    }));
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, thrown: true };
    dispatch({ type: 'preview/loaded', result: result.value, at: now() });
    await refresh();
    return result.value;
  }

  async function applyUpdate() {
    if (selectUpdateCenter(state, { now: now() }).appBundle.disabled) return refuseAppBundleLocal('apply');
    const previewState = state.preview;
    const consent = state.consent;
    if (!isPlainObject(previewState) || previewState.ok !== true || !consent || typeof consent.token !== 'string'
      || state.confirm !== 'install' || state.deferred === true) {
      const payload = { code: 'consent_required', message: 'Preview the update and confirm the install before applying.' };
      dispatch({ type: 'action/error', action: 'apply', error: payload, at: now() });
      return { ok: false, code: payload.code, message: payload.message, thrown: true };
    }
    const expiresMs = toTimeMs(consent.expiresAt ?? NaN);
    if (!(Number.isFinite(expiresMs) && now() < expiresMs)) {
      const expired = { ok: false, code: 'consent_expired', message: 'the preview consent expired; run preview again', candidateId: previewState.candidateId, toVersion: previewState.toVersion };
      dispatch({ type: 'apply/loaded', result: expired, at: now() });
      await refresh();
      return expired;
    }
    const activeTasks = await resolveActiveTasks();
    if (activeTasks !== 0) {
      const code = activeTasks === null ? 'active_tasks_unknown' : 'active_tasks_running';
      const payload = { code, message: explainUpdateCode(code) };
      dispatch({ type: 'action/error', action: 'apply', error: payload, at: now() });
      return { ok: false, code, message: payload.message, thrown: true };
    }
    const candidateId = firstString(previewState.candidateId, state.candidateId);
    const result = await invoke('apply', () => requireFn('applyUpdate')({
      candidateId, consentToken: consent.token, activeTasks,
    }));
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, thrown: true };
    dispatch({ type: 'apply/loaded', result: result.value, at: now() });
    await refresh();
    return result.value;
  }

  async function rollback(backupId) {
    if (state.confirm !== 'rollback') {
      const payload = { code: 'rollback_confirmation_required', message: explainUpdateCode('rollback_confirmation_required') };
      dispatch({ type: 'action/error', action: 'rollback', error: payload, at: now() });
      return { ok: false, code: payload.code, message: payload.message, thrown: true };
    }
    const id = backupId ?? state.status?.backupId ?? null;
    const result = await invoke('rollback', () => requireFn('rollbackUpdate')({
      backupId: id ?? undefined, confirm: true,
    }));
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, thrown: true };
    dispatch({ type: 'rollback/loaded', result: result.value, at: now() });
    await refresh();
    return result.value;
  }

  async function setChannel(channel) {
    if (!UPDATE_CENTER_CHANNELS.includes(channel)) {
      const payload = { code: 'invalid_channel', message: explainUpdateCode('invalid_channel') };
      dispatch({ type: 'action/error', action: 'channel', error: payload, at: now() });
      return { ok: false, code: payload.code, message: payload.message, thrown: true };
    }
    const result = await invoke('channel', () => requireFn('setChannel')({ channel }));
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message, thrown: true };
    dispatch({ type: 'channel/loaded', result: result.value, at: now() });
    await refresh();
    return result.value;
  }

  const confirmInstall = () => dispatch({ type: 'confirm/set', value: 'install' });
  const confirmRollback = () => dispatch({ type: 'confirm/set', value: 'rollback' });
  const cancelConfirm = () => dispatch({ type: 'confirm/set', value: null });
  const installLater = () => dispatch({ type: 'defer' });
  const resumeInstall = () => dispatch({ type: 'resume' });
  const dismissNotice = () => dispatch({ type: 'notice/dismiss' });
  const clearError = () => dispatch({ type: 'error/clear' });

  function handleKey(key) {
    const next = handleUpdateCenterKey(state, key);
    if (next !== state) dispatch({ type: 'confirm/set', value: null });
    return next !== state;
  }

  async function perform(action, payload = {}) {
    switch (action) {
      case 'refresh': return refresh();
      case 'check': return checkNow();
      case 'preview': return preview(isPlainObject(payload) ? payload.candidateId : payload);
      case 'ask-install': confirmInstall(); return state;
      case 'apply': return applyUpdate();
      case 'cancel-confirm': cancelConfirm(); return state;
      case 'later': installLater(); return state;
      case 'resume': resumeInstall(); return state;
      case 'ask-rollback': confirmRollback(); return state;
      case 'rollback': return rollback(isPlainObject(payload) ? payload.backupId : undefined);
      case 'channel': return setChannel(isPlainObject(payload) ? payload.channel : payload);
      default: return { ok: false, code: 'unknown_action', message: `Unknown update action: ${String(action)}` };
    }
  }

  return {
    getState,
    getPublicState,
    getView: (extra = {}) => selectUpdateCenter(state, { ...extra, now: extra.now ?? now() }),
    render: (extra = {}) => renderUpdateCenter(state, { now: now(), ...extra }),
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh, checkNow, preview, applyUpdate, rollback, setChannel,
    confirmInstall, confirmRollback, cancelConfirm, installLater, resumeInstall,
    setActiveTasks, resolveActiveTasks, handleKey, perform, dismissNotice, clearError,
    destroy() { listeners.clear(); },
  };
}
