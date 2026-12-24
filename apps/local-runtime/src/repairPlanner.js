// Vanthor — V6.4 O03: pure "safe repair planner" for diagnostics.
//
// This module is intentionally dependency-free and performs no I/O: no
// filesystem, network, process, clock or environment access. A host collector
// hands it known diagnostic issue codes, approved root directories and
// read-only observations; the planner returns one deterministic, bounded,
// redacted repair plan (preview) or a fail-closed refusal.
//
// Safety properties:
// - Nothing is applied here. A plan is a description an executor may use only
//   when `status === 'ready'` (which requires a confirmation bound to the plan
//   fingerprint, plus a verified backup attestation for destructive actions).
// - Allow-listed action kinds only: remove stale PID metadata, remove a stale
//   operations lock, rotate an oversized log, prune expired cache/temp files,
//   create a missing root directory, and manual restart/repair guidance.
// - Owner databases, backups, credentials/security files, unknown files,
//   directories when a file was expected, symlinks and anything outside the
//   approved roots are never targets. Unknown issue codes fail closed.
// - Every path must be inside an approved root **and** its observed realpath
//   must be inside that root's realpath; the report only ever names a target
//   by `{ root, relativePath }` (never an absolute path).
// - Reports never copy raw issue text, observation messages, command lines,
//   environment, file contents, tokens or secrets. Unknown issue codes are
//   not echoed at all.
// - Input arrays are bounded; output is bounded by `policy.maxActions`.
//
// Input contract (schemaVersion 1):
//
// {
//   generatedAt: '<ISO-8601 with timezone>',        // required, deterministic
//   issues: ['stale-pid', { code: 'log-oversized' }] // known codes only
//           | issuesFromDiagnostics(runtimeDiagnosticsReport),
//   approvedRoots: {
//     dataDir?: '/abs' | { path, realPath }, backupDir?, runDir?, logDir?,
//     cacheDir?, tempDir?,
//   },
//   policy?: Partial<typeof DEFAULT_REPAIR_POLICY>,
//   observations: {
//     pidMetadata?: { path, realPath, exists, isSymlink, isFile, bytes,
//                     schemaVersion, pid, state, pidAlive },
//     lockFile?: { path, realPath, exists, isSymlink, isFile, bytes,
//                  ownerPid, ownerAlive, createdAt? },
//     logs?: [{ path, realPath, exists, isSymlink, isFile, bytes }],
//     cacheEntries?: [{ path, realPath, exists, isSymlink, isFile, bytes,
//                       mtimeMs }],
//     tempEntries?: [{ path, realPath, exists, isSymlink, isFile, bytes,
//                     mtimeMs }],
//     directories?: [{ root: 'runDir'|'logDir'|'cacheDir'|'tempDir'|
//                            'dataDir'|'backupDir',
//                      exists, isDirectory, isSymlink, parentExists?,
//                      parentIsSymlink?, parentRealPath?, writable? }],
//     backupDir?: { path, realPath, exists, isDirectory, isSymlink, writable },
//   },
//   appliedActionKeys?: ['<64-hex idempotencyKey>', ...],  // prior ledger
//   approval?: {
//     planFingerprint: '<64 hex from the preview plan>',
//     confirmedAt: '<ISO-8601 with timezone>', confirmedBy: '<safe label>',
//     backup?: { planFingerprint, verifiedAt, verified: true },
//   },
// }
//
// All observations are optional. Missing/invalid observations make the
// affected action blocked (or refused for unsafe paths) — never a guessed
// success. Approved roots must be absolute, normalised POSIX paths with
// depth >= 2 and must not overlap one another (path or realPath). A string
// root is treated as a host-attested canonical path (realPath === path).
//
// Report: { schemaVersion, kind: 'shall.repair-plan', generatedAt, status,
//   canApply, fingerprint, summary, counts, apply, approval, blockedReasons,
//   refusalReasons, issues, actions, bounded, limits } — deep-frozen.

export const REPAIR_PLAN_SCHEMA_VERSION = 1;
export const REPAIR_PLAN_KIND = 'shall.repair-plan';

export const PLAN_STATUSES = Object.freeze(['preview', 'ready', 'blocked', 'refused', 'manual', 'no-op']);
export const ACTION_STATES = Object.freeze(['ready', 'needs-confirmation', 'blocked', 'refused', 'no-op', 'manual']);
export const ISSUE_OUTCOMES = Object.freeze(['planned', 'partial', 'manual', 'no-op', 'blocked', 'refused']);

export const APPROVED_ROOT_KEYS = Object.freeze(['dataDir', 'backupDir', 'runDir', 'logDir', 'cacheDir', 'tempDir']);

export class RepairPlannerError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'RepairPlannerError';
    this.code = code;
    this.details = details;
  }
}

export const DEFAULT_REPAIR_POLICY = Object.freeze({
  maxActions: 16,
  maxLogRotations: 4,
  logMaxBytes: 5 * 1024 * 1024,
  maxCleanupEntries: 8,
  maxCleanupBytes: 64 * 1024 * 1024,
  cacheMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  tempMaxAgeMs: 24 * 60 * 60 * 1000,
  approvalTtlMs: 30 * 60 * 1000,
  maxPathLength: 1024,
});

export const REPAIR_PLANNER_LIMITS = Object.freeze([
  'Plan only: this planner is pure and performs no filesystem, network, process, clock or environment access; nothing is applied by it.',
  'Allow-listed repairs only: stale PID metadata, stale operations lock, oversized log rotation, expired cache/temp file pruning, missing root directory creation and manual restart/repair guidance.',
  'Owner data is never a target: databases, backups, credentials and security files, symlinks, non-regular files and anything outside the approved roots are refused; unknown issues fail closed.',
  'Every mutation needs explicit owner confirmation bound to the plan fingerprint; every destructive action also needs a verified backup attestation for the same fingerprint.',
  'Reports contain no absolute paths, raw issue or observation text, file contents, command lines, tokens or secrets; a target is named only by approved root key plus a sanitized relative path.',
  'The executor must re-check realpath, symlink, existence and liveness preconditions at apply time; the planner does not make application TOCTOU-safe.',
  'Approved roots must be absolute POSIX paths of depth >= 2 and must not overlap; a string root is treated as the host-attested realpath.',
]);

// ---------------------------------------------------------------------------
// Static action / issue allow-lists and manual guidance
// ---------------------------------------------------------------------------

const ACTION_SPECS = Object.freeze({
  'remove-stale-pid': Object.freeze({ title: 'Remove stale PID metadata', mutation: true, reversible: true, requiresConfirmation: true, requiresBackup: true }),
  'remove-stale-lock': Object.freeze({ title: 'Remove stale operations lock', mutation: true, reversible: true, requiresConfirmation: true, requiresBackup: true }),
  'rotate-log': Object.freeze({ title: 'Rotate an oversized runtime log', mutation: true, reversible: true, requiresConfirmation: true, requiresBackup: false }),
  'prune-cache': Object.freeze({ title: 'Prune an expired cache file', mutation: true, reversible: true, requiresConfirmation: true, requiresBackup: true }),
  'prune-temp': Object.freeze({ title: 'Prune an expired temp file', mutation: true, reversible: true, requiresConfirmation: true, requiresBackup: true }),
  'create-directory': Object.freeze({ title: 'Create a missing runtime directory', mutation: true, reversible: true, requiresConfirmation: true, requiresBackup: false }),
  'manual-guidance': Object.freeze({ title: 'Manual guidance', mutation: false, reversible: false, requiresConfirmation: false, requiresBackup: false }),
});

export const REPAIR_ACTION_KINDS = Object.freeze(Object.keys(ACTION_SPECS));

const GUIDANCE = Object.freeze({
  'restart-runtime': Object.freeze({
    title: 'Restart the managed runtime through the app or CLI',
    summary: 'A clean restart is required; this planner never signals, stops or starts a process.',
    steps: Object.freeze([
      'Save any active work, then quit Vanthor from its own menu (do not kill a process by PID).',
      'Reopen the installed app once, or use the operations CLI restart for this profile.',
      'Run the read-only CLI status check, then re-run Diagnose Vanthor to confirm the issue is gone.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'runtime-healthy', description: 'The managed runtime reports healthy for this profile after the restart.', expect: 'runtime-healthy' }),
      Object.freeze({ id: 'single-runtime', description: 'Exactly one managed runtime owns the profile; no duplicate was started.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'start-runtime': Object.freeze({
    title: 'Start the one managed runtime for this profile',
    summary: 'No managed runtime is running; start it once from the installed app or the operations CLI.',
    steps: Object.freeze([
      'Run the read-only operations CLI status check to confirm the runtime is not running.',
      'Open the installed Vanthor app once (or start once with the operations CLI) — do not start a second runtime.',
      'Re-run Diagnose Vanthor to confirm health and ownership.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'runtime-healthy', description: 'The single managed runtime reports healthy for this profile.', expect: 'runtime-healthy' }),
    ]),
  }),
  'wait-for-startup': Object.freeze({
    title: 'Wait for the runtime to finish starting',
    summary: 'The runtime is still starting; wait and diagnose again instead of starting another runtime.',
    steps: Object.freeze([
      'Wait until the operations CLI status reports running and healthy.',
      'Re-run Diagnose Vanthor; do not start a second runtime while this one is starting.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'runtime-healthy', description: 'The managed runtime reaches the running/healthy state.', expect: 'runtime-healthy' }),
    ]),
  }),
  'choose-loopback-port': Object.freeze({
    title: 'Resolve the loopback port conflict without killing other processes',
    summary: 'Another listener holds the configured loopback port; choose a free loopback port or close the app you own.',
    steps: Object.freeze([
      'Inspect the port holder with the read-only system listener command; never kill a process you do not own.',
      'Select another free loopback port in this profile, or close the unrelated application you own.',
      'Restart only the managed runtime through the installed app or operations CLI, then re-run diagnostics.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'port-owned', description: 'The configured loopback port is owned by the verified managed runtime.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'quit-extra-runtimes': Object.freeze({
    title: 'Quit extra runtimes and keep one managed runtime',
    summary: 'More than one runtime or scheduler appears to be alive; quit the extra instances from their own menus.',
    steps: Object.freeze([
      'Quit extra Vanthor windows or old-checkout runtimes from their own menus; never kill PIDs blindly.',
      'Confirm with the read-only operations CLI status that one managed runtime owns this profile.',
      'Re-run Diagnose Vanthor; if a duplicate persists, quit all Vanthor apps and reopen the installed app once.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'single-runtime', description: 'Exactly one live runtime and one authoritative scheduler own this profile.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'stabilize-recovery': Object.freeze({
    title: 'Stabilize crash recovery before starting again',
    summary: 'Crashes or failed recovery were reported; do not loop-restart the runtime.',
    steps: Object.freeze([
      'Read the redacted crash reason in diagnostics or the app logs; fix or roll back the last change first.',
      'Keep automatic recovery paused until the cause is understood; start once from the installed app.',
      'If recovery attempts are exhausted, use an explicit recovery action or restore a verified backup.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'recovery-stable', description: 'Recovery reports idle/failed-free with no new crash in the window.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'reinstall-bundle': Object.freeze({
    title: 'Reinstall the staged app bundle after preserving profile data',
    summary: 'Installed bundle resources are missing or modified; reinstall rather than hand-editing the bundle.',
    steps: Object.freeze([
      'Preserve the profile data directory and any verified backup; do not delete owner data.',
      'Reinstall the staged bundle using the repository installer; do not hand-edit bundle resources.',
      'Restart from the installed app and re-run diagnostics.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'bundle-restored', description: 'Bundle resources and identity match this installed release again.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'protect-database': Object.freeze({
    title: 'Protect the database and recover manually',
    summary: 'The database failed integrity/readiness checks; the planner will never delete, recreate or replace it.',
    steps: Object.freeze([
      'Stop new work; do not delete, recreate or replace the database over existing data.',
      'Confirm the profile data directory and database path; restore the newest verified backup with the repository recovery procedure.',
      'Re-run diagnostics after the database opens and its integrity check reports ok.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'database-integrity', description: 'Database integrity and readiness pass on a fresh diagnostic run.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'restore-dependencies': Object.freeze({
    title: 'Restore workspace dependencies from the lockfile',
    summary: 'A required dependency is missing; install from the lockfile and restart the runtime.',
    steps: Object.freeze([
      'From the checkout run the workspace install command; do not hand-edit the lockfile.',
      'Restart the runtime from the installed app and re-run diagnostics.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'dependencies-present', description: 'Required dependencies are present at the expected versions.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'wait-for-lock': Object.freeze({
    title: 'Wait for the active operations lock to finish',
    summary: 'Another Vanthor operation holds the lock; wait for it to finish rather than deleting the lock.',
    steps: Object.freeze([
      'Wait for the active Vanthor command to finish; do not delete its lock file by hand.',
      'Run the read-only CLI status check to confirm it completed, then re-run diagnostics.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'lock-clear', description: 'The operations lock is absent or owned by a live operation that has finished.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'align-login-item': Object.freeze({
    title: 'Align Launch at Login registration with the in-app preference',
    summary: 'Startup/login registration does not match the preference; change it in System Settings and verify after a real sign-in.',
    steps: Object.freeze([
      'Open System Settings → General → Login Items and enable, disable or approve Vanthor to match the Startup & Background preference.',
      'Registration alone does not prove login launch; sign out and back in once to verify.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'login-item-matches', description: 'Observed login-item state matches the preference after a real sign-in.', expect: 'manual-check-confirmed' }),
    ]),
  }),
  'verify-runtime-ownership': Object.freeze({
    title: 'Verify runtime ownership with the operations CLI',
    summary: 'Runtime metadata is invalid or unreadable; never kill or adopt a process by PID alone and do not hand-edit metadata.',
    steps: Object.freeze([
      'Run the read-only operations CLI status check and read its ownership result.',
      'If metadata is stale or invalid, stop and start once through the installed app or operations CLI.',
      'Re-run Diagnose Vanthor; do not edit PID metadata by hand.',
    ]),
    verification: Object.freeze([
      Object.freeze({ id: 'runtime-healthy', description: 'Diagnostics reports valid ownership for the one managed runtime.', expect: 'runtime-healthy' }),
    ]),
  }),
});

export const MANUAL_GUIDANCE_KEYS = Object.freeze(Object.keys(GUIDANCE));

const ISSUE_RECIPES = Object.freeze({
  'stale-pid': Object.freeze({ action: 'remove-stale-pid' }),
  'stale-lock': Object.freeze({ action: 'remove-stale-lock' }),
  'log-oversized': Object.freeze({ action: 'rotate-log' }),
  'cache-expired': Object.freeze({ action: 'prune-cache' }),
  'cache-oversized': Object.freeze({ action: 'prune-cache' }),
  'temp-expired': Object.freeze({ action: 'prune-temp' }),
  'temp-oversized': Object.freeze({ action: 'prune-temp' }),
  'missing-directory': Object.freeze({ action: 'create-directory' }),
  'version-mismatch': Object.freeze({ guidance: 'restart-runtime' }),
  'restart-required': Object.freeze({ guidance: 'restart-runtime' }),
  'runtime-not-running': Object.freeze({ guidance: 'start-runtime' }),
  'runtime-starting': Object.freeze({ guidance: 'wait-for-startup' }),
  'port-conflict': Object.freeze({ guidance: 'choose-loopback-port' }),
  'duplicate-runtime': Object.freeze({ guidance: 'quit-extra-runtimes' }),
  'duplicate-schedulers': Object.freeze({ guidance: 'quit-extra-runtimes' }),
  'crash-loop': Object.freeze({ guidance: 'stabilize-recovery' }),
  'bundle-missing': Object.freeze({ guidance: 'reinstall-bundle' }),
  'database-integrity': Object.freeze({ guidance: 'protect-database' }),
  'dependency-missing': Object.freeze({ guidance: 'restore-dependencies' }),
  'lock-busy': Object.freeze({ guidance: 'wait-for-lock' }),
  'login-item-mismatch': Object.freeze({ guidance: 'align-login-item' }),
  'metadata-invalid': Object.freeze({ guidance: 'verify-runtime-ownership' }),
});

export const REPAIR_ISSUE_RECIPES = ISSUE_RECIPES;
export const REPAIR_ISSUE_CODES = Object.freeze(Object.keys(ISSUE_RECIPES));

// Static, safe human text for every reason code the planner can emit.
const REASON_TEXT = Object.freeze({
  'awaiting-confirmation': 'All preconditions are satisfied; explicit owner confirmation is required before any change.',
  'approved': 'All preconditions are satisfied and the confirmation (with any required backup attestation) matches this plan.',
  'already-absent': 'The target is already absent; nothing remains to do.',
  'already-exists': 'The directory already exists; nothing remains to do.',
  'already-applied': 'The action ledger records this exact action as already applied; it is skipped.',
  'below-threshold': 'The measured size is at or below the configured threshold; no rotation or cleanup is needed.',
  'not-expired': 'The entry has not reached the configured age; no cleanup is needed.',
  'already-clean': 'No eligible entries were observed; nothing needs pruning.',
  'manual-only': 'This is manual guidance only; the planner has no automatic action for it.',
  'observation-missing': 'A required observation was not supplied; this action is blocked rather than guessed.',
  'observation-invalid': 'A supplied observation is malformed or contradictory; this action is blocked.',
  'observation-too-large': 'The supplied observation list exceeds the planner bound; narrow it and plan again.',
  'symlink-not-allowed': 'The target (or its parent) is a symbolic link; symlinks are never followed or removed.',
  'symlink-escape': 'The observed realpath of the target is outside the approved root realpath; refused.',
  'outside-approved-root': 'The target path is outside its approved root; refused.',
  'unexpected-target': 'The target is not the allow-listed file or root for this repair; refused.',
  'path-invalid': 'The observed path is not a safe absolute POSIX path; refused.',
  'path-traversal': 'The observed path contains a parent-directory segment; refused.',
  'not-regular-file': 'The target is not a regular file; recursive or directory deletion is not planned.',
  'not-a-directory': 'The expected directory path exists but is not a directory; blocked.',
  'protected-target': 'The target name looks like an owner database, backup, credential or security file; refused.',
  'not-allowlisted-log': 'Only direct-child, allow-listed .log files under the approved log root may be rotated.',
  'metadata-invalid': 'The metadata/lock contents are not a valid known shape; refused to delete an unknown file.',
  'liveness-unobserved': 'Process liveness for the recorded owner was not observed; cannot prove the file is stale.',
  'pid-alive': 'The PID recorded in the metadata is still alive; the metadata is not stale.',
  'lock-owner-alive': 'The lock owner process is still alive; the lock is not stale.',
  'archive-exists': 'The rotation archive slot already exists; refusing to overwrite it.',
  'parent-missing': 'The parent directory does not exist; recursive directory creation is not planned.',
  'parent-symlink': 'The parent directory is a symbolic link; directory creation is refused.',
  'not-writable': 'The parent directory is not reported writable; blocked.',
  'backup-unavailable': 'The approved backup root is missing, unobserved, not a writable real directory, or not realpath-safe; blocked.',
  'backup-required': 'A destructive action requires a verified backup attestation bound to this plan fingerprint.',
  'backup-mismatch': 'The backup attestation does not match this plan fingerprint.',
  'backup-invalid': 'The backup attestation is malformed, not verified, or its time is outside the plan window.',
  'approval-invalid': 'The supplied approval is malformed; refused to treat it as confirmation.',
  'approval-mismatch': 'The supplied approval does not match this plan fingerprint.',
  'approval-expired': 'The confirmation is older than the approval TTL for this plan.',
  'approval-predates-plan': 'The confirmation timestamp predates this plan; refused.',
  'unknown-fault': 'An unknown fault code was supplied; fail closed and apply nothing.',
  'invalid-issue': 'An issue entry was malformed; fail closed and apply nothing.',
  'approved-root-missing': 'The approved root required for this action was not supplied; blocked.',
  'approved-root-invalid': 'An approved root is missing, relative, overly broad or malformed; refused.',
  'approved-roots-overlap': 'Approved roots overlap one another; refuse to plan until they are disjoint.',
  'root-too-broad': 'An approved root is the filesystem root or otherwise too broad; refused.',
  'budget-exceeded': 'The bounded action/cleanup budget was reached; remaining candidates were not planned.',
  'input-too-large': 'Input exceeded a planner bound; nothing was planned.',
  'truncated': 'The plan omitted further candidates because a bound was reached.',
});

const VERIFY_EXPECTS = Object.freeze([
  'file-absent', 'file-exists', 'log-archive-exists', 'directory-exists', 'directory-empty',
  'cache-entry-absent', 'runtime-healthy', 'manual-check-confirmed', 'no-process-signal',
]);

const FORBIDDEN_REPORT_KEYS = new Set([
  'token', 'secret', 'password', 'passwd', 'credential', 'credentials', 'cookie', 'cookies',
  'authorization', 'env', 'argv', 'command', 'body', 'headers', 'contents', 'content',
  'prompt', 'prompts', 'apikey', 'api_key', 'stack', 'raw', 'source', 'excerpt', 'log',
]);

const SECRET_NAME_RE = /(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|[A-Fa-f0-9]{32,}|Bearer\s+\S+)/;
const PROTECTED_NAME_RE = /(^|[._-])(backup|backups|bak|restore|credential|credentials|secret|secrets|token|tokens|password|passwd|keychain|keychain-db|private[-_]?key|id_rsa|id_ed25519|authorized_keys|known_hosts|auth|authentication|session|sessions|cookie|cookies|oauth|passkey)([._-]|$)/i;
const PROTECTED_EXT_RE = /\.(db|sqlite|sqlite3|sqlitedb|db-wal|db-shm|db-journal|pem|key|p12|pfx|jks|keystore|keychain|keychain-db|env)$/i;

// ---------------------------------------------------------------------------
// Small pure utilities
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isSafeToken(value, maxLength = 64) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && /^[a-z0-9][a-z0-9._-]*$/.test(value);
}

function isSafeLabel(value, maxLength = 64) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && /^[A-Za-z0-9][A-Za-z0-9 ._@-]*$/.test(value) && !/ {2,}/.test(value);
}

function isIsoTimestamp(value) {
  if (typeof value !== 'string' || value.length < 20 || value.length > 40) return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

function stableStringify(value) {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item === undefined ? null : item)).join(',')}]`;
  if (kind === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return 'null';
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

function utf8Bytes(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.codePointAt(i);
    if (code > 0xffff) i += 1;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(out);
}

function utf8Length(text) {
  return utf8Bytes(text).length;
}

// Browser-safe SHA-256 (TextEncoder + Uint32Array only).
function sha256Hex(text) {
  const bytes = utf8Bytes(text);
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;
  const view = new DataView(buffer.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  let h0 = 0x6a09e667; let h1 = 0xbb67ae85; let h2 = 0x3c6ef372; let h3 = 0xa54ff53a;
  let h4 = 0x510e527f; let h5 = 0x9b05688c; let h6 = 0x1f83d9ab; let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3; let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((part) => part.toString(16).padStart(8, '0')).join('');
}

// ---------------------------------------------------------------------------
// Path handling (POSIX-only, lexical; realpath containment is supplied by the
// host collector as an observation and checked separately)
// ---------------------------------------------------------------------------

function normalizeAbsolutePath(value, maxLength) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) return { ok: false, reason: 'path-invalid' };
  if (/[\u0000-\u001F\u007F]/.test(value)) return { ok: false, reason: 'path-invalid' };
  if (value.includes('\\')) return { ok: false, reason: 'path-invalid' };
  if (!value.startsWith('/')) return { ok: false, reason: 'path-invalid' };
  const parts = value.normalize('NFC').split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') return { ok: false, reason: 'path-traversal' };
    out.push(part);
  }
  return { ok: true, path: `/${out.join('/')}`, depth: out.length };
}

function isInside(child, root) {
  if (typeof child !== 'string' || typeof root !== 'string') return false;
  if (child === root) return true;
  return child.startsWith(root === '/' ? '/' : `${root}/`);
}

function relativeTo(child, root) {
  if (child === root) return '';
  return child.slice(root.length + 1);
}

function dirnameOf(absolutePath) {
  const index = absolutePath.lastIndexOf('/');
  return index <= 0 ? '/' : absolutePath.slice(0, index);
}

function validateRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 600) return false;
  if (/[\u0000-\u001F\u007F\\]/.test(relativePath)) return false;
  const parts = relativePath.normalize('NFC').split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return false;
    if (part.length > 200) return false;
    if (!/^[\p{L}\p{N}._@()+,-][\p{L}\p{N} ._@()+,-]*$/u.test(part)) return false;
  }
  return true;
}

function isProtectedPath(relativePath) {
  const parts = relativePath.toLowerCase().split('/');
  for (const part of parts) {
    if (part === '.env' || part.startsWith('.env.')) return true;
    if (PROTECTED_NAME_RE.test(part)) return true;
    if (PROTECTED_EXT_RE.test(part)) return true;
  }
  return false;
}

function isSecretLikePath(relativePath) {
  return SECRET_NAME_RE.test(relativePath);
}

function displayRelative(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) return null;
  if (!validateRelativePath(relativePath) || isSecretLikePath(relativePath)) return null;
  return relativePath;
}

// ---------------------------------------------------------------------------
// Redaction helpers (defence in depth for free-form text; plan fields are
// whitelisted by construction, so raw input text never reaches the report)
// ---------------------------------------------------------------------------

export function redactText(value) {
  if (typeof value !== 'string') return '';
  let text = value.normalize('NFC').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [redacted]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted]');
  text = text.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  text = text.replace(/\bgh[pousr]_[A-Za-z0-9]{10,}\b/g, '[redacted]');
  text = text.replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]');
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]');
  text = text.replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]');
  text = text.replace(/\b(?:token|secret|password|passwd|api[_-]?key|authorization|credential)\b\s*[:=]\s*\S+/gi, '[redacted]');
  text = text.replace(/(?:\/Users\/|\/home\/|\/private\/var\/folders\/|\/var\/folders\/)[^\s"'`<>]+/g, '[redacted-path]');
  text = text.replace(/\b[A-Za-z]:\\Users\\[^\s"'`<>]+/gi, '[redacted-path]');
  if (text.length > 500) text = `${text.slice(0, 497)}...`;
  return text;
}

// ---------------------------------------------------------------------------
// Policy and approved-root validation
// ---------------------------------------------------------------------------

const POLICY_KEYS = Object.keys(DEFAULT_REPAIR_POLICY);

function resolvePolicy(raw) {
  if (raw === undefined || raw === null) return { ...DEFAULT_REPAIR_POLICY };
  if (!isPlainObject(raw)) throw new RepairPlannerError('repair/invalid-input', 'policy must be a plain object.');
  const policy = { ...DEFAULT_REPAIR_POLICY };
  for (const key of POLICY_KEYS) {
    if (raw[key] === undefined) continue;
    if (!isFiniteNumber(raw[key]) || raw[key] < 1) {
      throw new RepairPlannerError('repair/invalid-input', `policy.${key} must be a positive finite number.`, { path: `policy.${key}` });
    }
    policy[key] = raw[key];
  }
  return policy;
}

function parseApprovedRoots(raw, policy) {
  const roots = {};
  const reasons = [];
  if (!isPlainObject(raw)) return { ok: false, roots, reasons: ['approved-root-invalid'] };
  for (const key of APPROVED_ROOT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) continue;
    const value = raw[key];
    let rootPathRaw; let realPathRaw;
    if (typeof value === 'string') { rootPathRaw = value; realPathRaw = value; }
    else if (isPlainObject(value)) { rootPathRaw = value.path; realPathRaw = value.realPath; }
    else { reasons.push('approved-root-invalid'); continue; }
    const pathInfo = normalizeAbsolutePath(rootPathRaw, policy.maxPathLength);
    if (!pathInfo.ok) { reasons.push(pathInfo.reason === 'path-traversal' ? 'path-traversal' : 'approved-root-invalid'); continue; }
    if (pathInfo.depth < 2) { reasons.push('root-too-broad'); continue; }
    if (typeof realPathRaw !== 'string') { reasons.push('approved-root-invalid'); continue; }
    const realInfo = normalizeAbsolutePath(realPathRaw, policy.maxPathLength);
    if (!realInfo.ok) { reasons.push(realInfo.reason === 'path-traversal' ? 'path-traversal' : 'approved-root-invalid'); continue; }
    if (realInfo.depth < 2) { reasons.push('root-too-broad'); continue; }
    roots[key] = { path: pathInfo.path, realPath: realInfo.path };
  }
  const keys = Object.keys(roots);
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      const left = roots[keys[i]];
      const right = roots[keys[j]];
      const overlap = isInside(left.path, right.path) || isInside(right.path, left.path)
        || isInside(left.realPath, right.realPath) || isInside(right.realPath, left.realPath);
      if (overlap && !reasons.includes('approved-roots-overlap')) reasons.push('approved-roots-overlap');
    }
  }
  const unique = [...new Set(reasons)];
  return { ok: unique.length === 0, roots, reasons: unique };
}

// ---------------------------------------------------------------------------
// Action construction helpers
// ---------------------------------------------------------------------------

function newAction(kind, target) {
  const spec = ACTION_SPECS[kind];
  return {
    id: '',
    kind,
    title: spec.title,
    mutation: spec.mutation,
    reversible: spec.reversible,
    state: 'blocked',
    reason: 'observation-missing',
    reasonText: REASON_TEXT['observation-missing'],
    target,
    preconditions: [],
    requires: { confirmation: spec.requiresConfirmation, backup: spec.requiresBackup },
    backup: null,
    steps: [],
    verification: [],
    rollback: { available: false, description: 'No rollback is described for this action.' },
    idempotencyKey: null,
  };
}

function setActionState(action, state, reason) {
  action.state = state;
  action.reason = reason;
  action.reasonText = REASON_TEXT[reason] ?? 'See the reason code.';
  return action;
}

function check(action, id, passed, value) {
  const precondition = { id, passed: passed === true };
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 200)) {
    precondition.value = value;
  }
  action.preconditions.push(precondition);
  return precondition.passed;
}

function addAction(ctx, issue, action) {
  if (ctx.actions.length >= ctx.policy.maxActions) {
    ctx.truncated = true;
    return false;
  }
  action.id = `a${ctx.actions.length + 1}`;
  ctx.actions.push(action);
  issue.actionIds.push(action.id);
  return true;
}

function finishSingle(ctx, issue, action, state, reason) {
  setActionState(action, state, reason);
  if (!addAction(ctx, issue, action)) return { outcome: 'blocked', reason: 'budget-exceeded' };
  if (state === 'needs-confirmation') return { outcome: 'planned', reason: 'awaiting-confirmation' };
  if (state === 'manual') return { outcome: 'manual', reason: 'manual-only' };
  return { outcome: state, reason };
}

function backupPlanRequired(key, relativePath) {
  const slash = relativePath.lastIndexOf('/');
  const dir = slash === -1 ? '' : relativePath.slice(0, slash);
  const base = slash === -1 ? relativePath : relativePath.slice(slash + 1);
  const prefix = `repairs/${key.slice(0, 12)}${dir ? `/${dir}` : ''}`;
  return {
    required: true,
    root: 'backupDir',
    relativePath: `${prefix}/${base}.bak`,
    note: 'Copy the original file into the approved backup root before the destructive step and verify the copy by byte size before deleting or replacing anything.',
  };
}

function backupPlanNotRequired(note) {
  return { required: false, root: null, relativePath: null, note };
}

// Returns null when the shared backup root is observed ready, else a reason.
function checkBackupReady(ctx, action) {
  const root = ctx.roots.backupDir;
  if (!root) { check(action, 'backup-root-approved', false); return 'approved-root-missing'; }
  check(action, 'backup-root-approved', true);
  const obs = ctx.observations.backupDir;
  if (!isPlainObject(obs)) { check(action, 'backup-root-ready', false); return 'backup-unavailable'; }
  const pathInfo = normalizeAbsolutePath(obs.path, ctx.policy.maxPathLength);
  const realInfo = normalizeAbsolutePath(obs.realPath, ctx.policy.maxPathLength);
  const checks = [
    ['backup-path-matches-root', pathInfo.ok && pathInfo.path === root.path],
    ['backup-realpath-inside-root', realInfo.ok && isInside(realInfo.path, root.realPath)],
    ['backup-not-symlink', obs.isSymlink === false],
    ['backup-exists', obs.exists === true],
    ['backup-is-directory', obs.isDirectory === true],
    ['backup-writable', obs.writable === true],
  ];
  let ok = true;
  for (const [id, passed] of checks) { if (!check(action, id, passed)) ok = false; }
  return ok ? null : 'backup-unavailable';
}

function summarizeBatch(added, options) {
  const stateOf = (state) => added.filter((action) => action.state === state);
  const refused = stateOf('refused');
  if (refused.length) return { outcome: 'refused', reason: refused[0].reason };
  const blocked = stateOf('blocked');
  if (blocked.length) return { outcome: 'blocked', reason: blocked[0].reason };
  const proposed = [...stateOf('needs-confirmation'), ...stateOf('ready')];
  if (proposed.length) {
    if (options.truncated) return { outcome: 'partial', reason: 'budget-exceeded' };
    return { outcome: 'planned', reason: 'awaiting-confirmation' };
  }
  if (options.truncated) return { outcome: 'blocked', reason: 'budget-exceeded' };
  const noop = stateOf('no-op');
  if (noop.length) return { outcome: 'no-op', reason: noop[0].reason };
  return { outcome: 'no-op', reason: options.noopReason ?? options.emptyReason ?? 'already-clean' };
}

// Classify an observed absolute path against a root. Pushes shared
// preconditions and returns a decision when the path is unsafe/invalid.
function classifyPath(ctx, action, obs, root, relativePathTarget) {
  const pathInfo = normalizeAbsolutePath(obs.path, ctx.policy.maxPathLength);
  if (!pathInfo.ok) {
    setActionState(action, 'refused', pathInfo.reason);
    return { done: true, reason: pathInfo.reason };
  }
  const inside = isInside(pathInfo.path, root.path);
  check(action, 'inside-approved-root', inside);
  if (!inside) {
    setActionState(action, 'refused', 'outside-approved-root');
    return { done: true, reason: 'outside-approved-root' };
  }
  const relativePath = relativeTo(pathInfo.path, root.path);
  if (relativePath === '' || !validateRelativePath(relativePath) || isSecretLikePath(relativePath)) {
    setActionState(action, 'refused', 'path-invalid');
    return { done: true, reason: 'path-invalid' };
  }
  action.target.relativePath = relativePath;
  if (relativePathTarget && !relativePathTarget(relativePath)) return { done: 'relative-path-checked' };
  if (typeof obs.realPath !== 'string') {
    check(action, 'realpath-inside-root', false);
    setActionState(action, 'refused', 'realpath-unobserved');
    return { done: true, reason: 'realpath-unobserved' };
  }
  const realInfo = normalizeAbsolutePath(obs.realPath, ctx.policy.maxPathLength);
  const realInside = realInfo.ok && isInside(realInfo.path, root.realPath);
  check(action, 'realpath-inside-root', realInside);
  if (!realInside) {
    setActionState(action, 'refused', 'symlink-escape');
    return { done: true, reason: 'symlink-escape' };
  }
  const notSymlink = obs.isSymlink === false;
  check(action, 'not-symlink', notSymlink);
  if (!notSymlink) {
    setActionState(action, 'refused', 'symlink-not-allowed');
    return { done: true, reason: 'symlink-not-allowed' };
  }
  return { done: false, relativePath };
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

function buildStalePid(ctx, issue) {
  const root = ctx.roots.runDir;
  if (!root) return { outcome: 'blocked', reason: 'approved-root-missing' };
  const obs = ctx.observations.pidMetadata;
  if (!isPlainObject(obs)) return { outcome: 'blocked', reason: 'observation-missing' };
  const action = newAction('remove-stale-pid', { root: 'runDir', relativePath: null });
  const finished = (state, reason) => finishSingle(ctx, issue, action, state, reason);

  const classified = classifyPath(ctx, action, obs, root);
  if (classified.done) {
    if (classified.reason === 'path-invalid' || classified.reason === 'path-traversal') action.target.relativePath = null;
    return finished('refused', classified.reason);
  }
  const relativePath = classified.relativePath;
  if (relativePath !== 'local-runtime.json') return finished('refused', 'unexpected-target');
  if (isProtectedPath(relativePath)) return finished('refused', 'protected-target');

  if (obs.exists === false) { check(action, 'exists', false); return finished('no-op', 'already-absent'); }
  if (obs.exists !== true) { check(action, 'exists', false); return finished('blocked', 'observation-invalid'); }
  check(action, 'exists', true);

  const pidKnown = Number.isInteger(obs.pid) && obs.pid > 0;
  const key = sha256Hex(['remove-stale-pid', 'runDir', relativePath, `pid:${pidKnown ? obs.pid : 'unknown'}`].join('\n'));
  action.idempotencyKey = key;
  if (ctx.ledger.has(key)) return finished('no-op', 'already-applied');

  if (!check(action, 'regular-file', obs.isFile === true)) return finished('blocked', 'not-regular-file');
  const metadataOk = obs.schemaVersion === 1 && pidKnown && (obs.state === 'starting' || obs.state === 'running');
  if (!check(action, 'metadata-valid', metadataOk)) return finished('blocked', 'metadata-invalid');
  const aliveCheck = check(action, 'pid-not-alive', obs.pidAlive === false);
  if (obs.pidAlive === true) return finished('blocked', 'pid-alive');
  if (!aliveCheck) return finished('blocked', 'liveness-unobserved');

  action.backup = backupPlanRequired(key, relativePath);
  const backupProblem = checkBackupReady(ctx, action);
  if (backupProblem) return finished('blocked', backupProblem);

  action.steps = [
    `Back up the stale PID metadata file to the approved backup path (${action.backup.relativePath}) and verify the copy.`,
    'Delete only that single metadata file inside the approved run root.',
    'Do not signal, stop or restart any process; the runtime or operations CLI rewrites metadata on its next start.',
  ];
  action.verification = [
    { id: 'pid-metadata-absent', description: 'The PID metadata file is absent at the approved run path.', expect: 'file-absent' },
    { id: 'backup-exists', description: 'The backup copy exists under the approved backup root.', expect: 'file-exists' },
    { id: 'no-process-signalled', description: 'No process was killed or restarted by this action.', expect: 'no-process-signal' },
  ];
  action.rollback = { available: true, description: 'Restore the metadata file from its approved backup copy if the removal was wrong.' };
  return finished('needs-confirmation', 'awaiting-confirmation');
}

function buildStaleLock(ctx, issue) {
  const root = ctx.roots.runDir;
  if (!root) return { outcome: 'blocked', reason: 'approved-root-missing' };
  const obs = ctx.observations.lockFile;
  if (!isPlainObject(obs)) return { outcome: 'blocked', reason: 'observation-missing' };
  const action = newAction('remove-stale-lock', { root: 'runDir', relativePath: null });
  const finished = (state, reason) => finishSingle(ctx, issue, action, state, reason);

  const classified = classifyPath(ctx, action, obs, root);
  if (classified.done) {
    if (classified.reason === 'path-invalid' || classified.reason === 'path-traversal') action.target.relativePath = null;
    return finished('refused', classified.reason);
  }
  const relativePath = classified.relativePath;
  if (relativePath !== 'local-runtime.lock') return finished('refused', 'unexpected-target');
  if (isProtectedPath(relativePath)) return finished('refused', 'protected-target');

  if (obs.exists === false) { check(action, 'exists', false); return finished('no-op', 'already-absent'); }
  if (obs.exists !== true) { check(action, 'exists', false); return finished('blocked', 'observation-invalid'); }
  check(action, 'exists', true);

  const ownerKnown = Number.isInteger(obs.ownerPid) && obs.ownerPid > 0;
  const key = sha256Hex(['remove-stale-lock', 'runDir', relativePath, `owner:${ownerKnown ? obs.ownerPid : 'unknown'}`].join('\n'));
  action.idempotencyKey = key;
  if (ctx.ledger.has(key)) return finished('no-op', 'already-applied');

  if (!check(action, 'regular-file', obs.isFile === true)) return finished('blocked', 'not-regular-file');
  if (!check(action, 'metadata-valid', ownerKnown)) return finished('blocked', 'metadata-invalid');
  const aliveCheck = check(action, 'lock-owner-not-alive', obs.ownerAlive === false);
  if (obs.ownerAlive === true) return finished('blocked', 'lock-owner-alive');
  if (!aliveCheck) return finished('blocked', 'liveness-unobserved');

  action.backup = backupPlanRequired(key, relativePath);
  const backupProblem = checkBackupReady(ctx, action);
  if (backupProblem) return finished('blocked', backupProblem);

  action.steps = [
    `Back up the stale operations lock file to the approved backup path (${action.backup.relativePath}) and verify the copy.`,
    'Delete only that single lock file inside the approved run root.',
    'Do not delete a lock while its owner is alive; re-run diagnostics before starting any operation.',
  ];
  action.verification = [
    { id: 'lock-file-absent', description: 'The operations lock file is absent at the approved run path.', expect: 'file-absent' },
    { id: 'backup-exists', description: 'The backup copy exists under the approved backup root.', expect: 'file-exists' },
    { id: 'owner-not-alive', description: 'The recorded lock owner was confirmed not alive before removal.', expect: 'no-process-signal' },
  ];
  action.rollback = { available: true, description: 'Restore the lock file from its approved backup copy if the removal was wrong.' };
  return finished('needs-confirmation', 'awaiting-confirmation');
}

const LOG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.log$/;

function buildRotateLogs(ctx, issue) {
  const root = ctx.roots.logDir;
  if (!root) return { outcome: 'blocked', reason: 'approved-root-missing' };
  const logs = ctx.observations.logs;
  if (!Array.isArray(logs)) return { outcome: 'blocked', reason: 'observation-missing' };
  if (logs.length > 256) return { outcome: 'blocked', reason: 'observation-too-large' };

  const added = [];
  let truncated = false;
  let firstNoop = null;
  let rotations = 0;
  const maxRotations = ctx.policy.maxLogRotations;
  const existingPaths = new Set();
  for (const entry of logs) {
    if (!isPlainObject(entry) || typeof entry.path !== 'string') continue;
    const info = normalizeAbsolutePath(entry.path, ctx.policy.maxPathLength);
    if (info.ok && entry.exists !== false) existingPaths.add(info.path);
  }
  const ordered = logs.map((entry, index) => ({ entry, index })).sort((left, right) => {
    const leftPath = isPlainObject(left.entry) && typeof left.entry.path === 'string' ? left.entry.path : '';
    const rightPath = isPlainObject(right.entry) && typeof right.entry.path === 'string' ? right.entry.path : '';
    if (leftPath < rightPath) return -1;
    if (leftPath > rightPath) return 1;
    return left.index - right.index;
  });

  for (const { entry: obs } of ordered) {
    if (ctx.actions.length >= ctx.policy.maxActions) { truncated = true; break; }
    const action = newAction('rotate-log', { root: 'logDir', relativePath: null });
    const attempt = (state, reason) => {
      setActionState(action, state, reason);
      if (!addAction(ctx, issue, action)) { ctx.truncated = true; truncated = true; return null; }
      added.push(action);
      return action;
    };
    if (!isPlainObject(obs)) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    const classified = classifyPath(ctx, action, obs, root);
    if (classified.done) {
      if (!attempt('refused', classified.reason)) break;
      continue;
    }
    const relativePath = classified.relativePath;
    // Existing rotation archives are inventory context only, never candidates.
    if (!relativePath.includes('/') && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.log\.\d+$/.test(relativePath)) continue;
    const nameOk = !relativePath.includes('/') && LOG_NAME_RE.test(relativePath);
    if (!check(action, 'allowlisted-log-name', nameOk)) { if (!attempt('refused', 'not-allowlisted-log')) break; continue; }
    if (isProtectedPath(relativePath)) { if (!attempt('refused', 'protected-target')) break; continue; }

    if (obs.exists === false) continue; // inventory entry with nothing present
    if (obs.exists !== true) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    check(action, 'exists', true);
    if (!Number.isFinite(obs.bytes) || obs.bytes < 0) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    if (!check(action, 'regular-file', obs.isFile === true)) { if (!attempt('blocked', 'not-regular-file')) break; continue; }

    const key = sha256Hex(['rotate-log', 'logDir', relativePath].join('\n'));
    action.idempotencyKey = key;
    if (ctx.ledger.has(key)) { firstNoop = firstNoop ?? 'already-applied'; continue; }

    const archiveRelative = `${relativePath}.1`;
    const archiveAbsolute = `${root.path}/${archiveRelative}`;
    const over = Number.isFinite(obs.bytes) && obs.bytes > ctx.policy.logMaxBytes;
    check(action, 'size-over-threshold', over, obs.bytes);
    if (!over) { firstNoop = firstNoop ?? 'below-threshold'; continue; }
    const archiveFree = !existingPaths.has(archiveAbsolute);
    check(action, 'archive-slot-free', archiveFree);
    if (!archiveFree) { if (!attempt('blocked', 'archive-exists')) break; continue; }
    if (rotations >= maxRotations) { truncated = true; ctx.truncated = true; break; }

    action.backup = backupPlanNotRequired(`Rotation only renames the log within the approved log root; the original bytes stay in the archive at ${archiveRelative}.`);
    action.steps = [
      `Rename this log file to ${archiveRelative} inside the approved log root; never read or copy log contents.`,
      'Keep the archive for the retention window; do not delete logs outside this plan.',
      'Let the runtime reopen its log, then confirm the original path is recreated.',
    ];
    action.verification = [
      { id: 'log-archive-exists', description: 'The archive exists beside the original log at the expected sibling path.', expect: 'log-archive-exists' },
      { id: 'log-original-rotated', description: 'The original log path is recreated or absent after rotation.', expect: 'file-absent' },
    ];
    action.rollback = { available: true, description: 'Rename the archive back to the original log path if the runtime has not written a new log.' };
    if (attempt('needs-confirmation', 'awaiting-confirmation')) rotations += 1;
    else break;
  }

  if (truncated) ctx.truncated = true;
  return summarizeBatch(added, { truncated: truncated || ctx.truncated, noopReason: firstNoop ?? undefined });
}

function buildPruneEntries(ctx, issue, kind) {
  const isCache = kind === 'prune-cache';
  const rootKey = isCache ? 'cacheDir' : 'tempDir';
  const obsKey = isCache ? 'cacheEntries' : 'tempEntries';
  const maxAgeMs = isCache ? ctx.policy.cacheMaxAgeMs : ctx.policy.tempMaxAgeMs;
  const root = ctx.roots[rootKey];
  if (!root) return { outcome: 'blocked', reason: 'approved-root-missing' };
  const entries = ctx.observations[obsKey];
  if (!Array.isArray(entries)) return { outcome: 'blocked', reason: 'observation-missing' };
  if (entries.length > 512) return { outcome: 'blocked', reason: 'observation-too-large' };
  if (entries.length === 0) return { outcome: 'no-op', reason: 'already-clean' };

  const added = [];
  let truncated = false;
  let firstNoop = null;
  const cutoff = ctx.generatedAtMs - maxAgeMs;
  const ordered = entries.map((entry, index) => ({ entry, index })).sort((left, right) => {
    const leftM = isPlainObject(left.entry) && isFiniteNumber(left.entry.mtimeMs) ? left.entry.mtimeMs : Infinity;
    const rightM = isPlainObject(right.entry) && isFiniteNumber(right.entry.mtimeMs) ? right.entry.mtimeMs : Infinity;
    if (leftM !== rightM) return leftM < rightM ? -1 : 1;
    const leftPath = isPlainObject(left.entry) && typeof left.entry.path === 'string' ? left.entry.path : '';
    const rightPath = isPlainObject(right.entry) && typeof right.entry.path === 'string' ? right.entry.path : '';
    if (leftPath < rightPath) return -1;
    if (leftPath > rightPath) return 1;
    return left.index - right.index;
  });

  for (const { entry: obs } of ordered) {
    if (ctx.actions.length >= ctx.policy.maxActions) { truncated = true; break; }
    const action = newAction(kind, { root: rootKey, relativePath: null });
    const attempt = (state, reason) => {
      setActionState(action, state, reason);
      if (!addAction(ctx, issue, action)) { ctx.truncated = true; truncated = true; return null; }
      added.push(action);
      return action;
    };
    if (!isPlainObject(obs)) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    const classified = classifyPath(ctx, action, obs, root);
    if (classified.done) {
      if (!attempt('refused', classified.reason)) break;
      continue;
    }
    const relativePath = classified.relativePath;
    if (isProtectedPath(relativePath)) { if (!attempt('refused', 'protected-target')) break; continue; }

    if (obs.exists === false) continue;
    if (obs.exists !== true) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    check(action, 'exists', true);
    if (!Number.isFinite(obs.bytes) || obs.bytes < 0) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    if (!check(action, 'regular-file', obs.isFile === true)) { if (!attempt('blocked', 'not-regular-file')) break; continue; }

    const mtimeValid = isFiniteNumber(obs.mtimeMs) && obs.mtimeMs > 0;
    if (!check(action, 'mtime-observed', mtimeValid)) { if (!attempt('blocked', 'observation-invalid')) break; continue; }

    const key = sha256Hex([kind, rootKey, relativePath, `mtime:${obs.mtimeMs}`, `bytes:${obs.bytes}`].join('\n'));
    action.idempotencyKey = key;
    if (ctx.ledger.has(key)) { firstNoop = firstNoop ?? 'already-applied'; continue; }

    const ageMs = ctx.generatedAtMs - obs.mtimeMs;
    const expired = obs.mtimeMs <= cutoff;
    check(action, 'older-than-max-age', expired, ageMs);
    if (!expired) { firstNoop = firstNoop ?? 'not-expired'; continue; }

    if (ctx.cleanup.entries >= ctx.policy.maxCleanupEntries || ctx.cleanup.bytes + obs.bytes > ctx.policy.maxCleanupBytes) {
      truncated = true;
      ctx.truncated = true;
      break;
    }

    action.backup = backupPlanRequired(key, relativePath);
    const backupProblem = checkBackupReady(ctx, action);
    if (backupProblem) { if (!attempt('blocked', backupProblem)) break; continue; }

    action.steps = [
      `Copy this file to its approved backup path (${action.backup.relativePath}) and verify the copy by byte size before deleting anything.`,
      'Delete only this single regular file inside the approved root; never recurse into directories.',
      'Do not touch owner databases, backups, credentials, symlinks or unknown files.',
    ];
    action.verification = [
      { id: 'entry-absent', description: 'The pruned file is absent at its approved path.', expect: 'cache-entry-absent' },
      { id: 'backup-exists', description: 'The backup copy exists under the approved backup root.', expect: 'file-exists' },
    ];
    action.rollback = { available: true, description: 'Restore this file from its approved backup copy if the deletion was wrong.' };
    if (attempt('needs-confirmation', 'awaiting-confirmation')) {
      ctx.cleanup.entries += 1;
      ctx.cleanup.bytes += obs.bytes;
    } else break;
  }

  if (truncated) ctx.truncated = true;
  return summarizeBatch(added, { truncated: truncated || ctx.truncated, noopReason: firstNoop ?? undefined });
}

function buildCreateDirectories(ctx, issue) {
  const dirs = ctx.observations.directories;
  if (!Array.isArray(dirs)) return { outcome: 'blocked', reason: 'observation-missing' };
  if (dirs.length > 64) return { outcome: 'blocked', reason: 'observation-too-large' };
  if (dirs.length === 0) return { outcome: 'no-op', reason: 'already-clean' };

  const added = [];
  let truncated = false;
  let firstNoop = null;
  const seenRoots = new Set();
  const ordered = dirs.map((entry, index) => ({ entry, index })).sort((left, right) => {
    const leftKey = isPlainObject(left.entry) && typeof left.entry.root === 'string' ? left.entry.root : '';
    const rightKey = isPlainObject(right.entry) && typeof right.entry.root === 'string' ? right.entry.root : '';
    if (leftKey < rightKey) return -1;
    if (leftKey > rightKey) return 1;
    return left.index - right.index;
  });

  for (const { entry: obs } of ordered) {
    if (ctx.actions.length >= ctx.policy.maxActions) { truncated = true; break; }
    const action = newAction('create-directory', null);
    const attempt = (state, reason) => {
      setActionState(action, state, reason);
      if (!addAction(ctx, issue, action)) { ctx.truncated = true; truncated = true; return null; }
      added.push(action);
      return action;
    };
    if (!isPlainObject(obs)) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    const rootKey = obs.root;
    if (typeof rootKey !== 'string' || !APPROVED_ROOT_KEYS.includes(rootKey)) {
      if (!attempt('refused', 'unexpected-target')) break;
      continue;
    }
    if (seenRoots.has(rootKey)) continue;
    seenRoots.add(rootKey);
    action.target = { root: rootKey, relativePath: '' };
    const root = ctx.roots[rootKey];
    if (!root) { if (!attempt('blocked', 'approved-root-missing')) break; continue; }

    if (obs.exists === true) {
      check(action, 'exists', true);
      if (obs.isSymlink === true) { if (!attempt('refused', 'symlink-not-allowed')) break; continue; }
      if (!check(action, 'is-directory', obs.isDirectory === true)) { if (!attempt('blocked', 'not-a-directory')) break; continue; }
      firstNoop = firstNoop ?? 'already-exists';
      continue;
    }
    if (obs.exists !== false) { if (!attempt('blocked', 'observation-invalid')) break; continue; }
    if (obs.isSymlink === true) { if (!attempt('refused', 'symlink-not-allowed')) break; continue; }

    const key = sha256Hex(['create-directory', rootKey, ''].join('\n'));
    action.idempotencyKey = key;
    if (ctx.ledger.has(key)) { firstNoop = firstNoop ?? 'already-applied'; continue; }

    if (!check(action, 'parent-exists', obs.parentExists === true)) { if (!attempt('blocked', 'parent-missing')) break; continue; }
    if (obs.parentIsSymlink === true) { if (!attempt('refused', 'parent-symlink')) break; continue; }
    const expectedParent = dirnameOf(root.realPath);
    const parentReal = normalizeAbsolutePath(obs.parentRealPath, ctx.policy.maxPathLength);
    const parentRealOk = parentReal.ok && parentReal.path === expectedParent;
    if (!check(action, 'parent-realpath-matches', parentRealOk)) {
      if (!attempt('refused', typeof obs.parentRealPath === 'string' ? 'symlink-escape' : 'realpath-unobserved')) break;
      continue;
    }
    if (!check(action, 'parent-writable', obs.writable === true)) { if (!attempt('blocked', 'not-writable')) break; continue; }

    action.backup = backupPlanNotRequired('Creating a new empty directory does not replace or delete any existing file; no backup is required.');
    action.steps = [
      `Create only the missing root directory for ${rootKey} with a single non-recursive mkdir.`,
      'Do not create parent directories, change permissions/ownership, or copy anything into the new directory.',
      'If the path already exists by apply time, treat the action as a no-op.',
    ];
    action.verification = [
      { id: 'directory-exists', description: 'The approved root directory now exists and is a directory (not a symlink).', expect: 'directory-exists' },
    ];
    action.rollback = { available: true, description: 'Remove the directory only if this plan created it and it is still empty.' };
    if (!attempt('needs-confirmation', 'awaiting-confirmation')) break;
  }

  if (truncated) ctx.truncated = true;
  return summarizeBatch(added, { truncated: truncated || ctx.truncated, noopReason: firstNoop ?? undefined });
}

function buildManualGuidance(ctx, issue, guidanceKey) {
  const guidance = GUIDANCE[guidanceKey];
  if (!guidance) return { outcome: 'refused', reason: 'unknown-fault' };
  const action = newAction('manual-guidance', null);
  action.title = guidance.title;
  action.guidance = guidanceKey;
  action.steps = [...guidance.steps];
  action.verification = guidance.verification.map((item) => ({ ...item }));
  action.reason = 'manual-only';
  action.reasonText = guidance.summary;
  action.reversible = false;
  action.idempotencyKey = null;
  action.backup = null;
  action.rollback = { available: false, description: 'Manual guidance only: this plan changes nothing. Recovery depends on the host action you take.' };
  return finishSingle(ctx, issue, action, 'manual', 'manual-only');
}

function buildForIssue(ctx, issue, issueCode) {
  const recipe = ISSUE_RECIPES[issueCode];
  if (!recipe) return { outcome: 'refused', reason: 'unknown-fault' };
  if (recipe.action === 'remove-stale-pid') return buildStalePid(ctx, issue);
  if (recipe.action === 'remove-stale-lock') return buildStaleLock(ctx, issue);
  if (recipe.action === 'rotate-log') return buildRotateLogs(ctx, issue);
  if (recipe.action === 'prune-cache') return buildPruneEntries(ctx, issue, 'prune-cache');
  if (recipe.action === 'prune-temp') return buildPruneEntries(ctx, issue, 'prune-temp');
  if (recipe.action === 'create-directory') return buildCreateDirectories(ctx, issue);
  if (recipe.guidance) return buildManualGuidance(ctx, issue, recipe.guidance);
  return { outcome: 'refused', reason: 'unknown-fault' };
}

// ---------------------------------------------------------------------------
// Fingerprint and approval
// ---------------------------------------------------------------------------

function buildFingerprintCore(issues, actions, policy, bounded) {
  return {
    schemaVersion: REPAIR_PLAN_SCHEMA_VERSION,
    issues: issues.map((issue) => ({
      code: issue.code,
      known: issue.known,
      outcome: issue.outcome,
      reason: issue.reason,
      occurrences: issue.occurrences,
      actionIds: [...issue.actionIds],
    })),
    actions: actions.map((action) => ({
      id: action.id,
      kind: action.kind,
      target: action.target ? { root: action.target.root, relativePath: action.target.relativePath } : null,
      state: action.state === 'ready' ? 'needs-confirmation' : action.state,
      preconditions: action.preconditions.map((item) => ({ id: item.id, passed: item.passed })),
      requires: { ...action.requires },
      backup: action.backup ? { ...action.backup } : null,
      idempotencyKey: action.idempotencyKey,
      guidance: action.guidance ?? null,
      steps: [...action.steps],
      verification: action.verification.map((item) => ({ ...item })),
      rollback: { ...action.rollback },
    })),
    policy: { ...policy },
    bounded: { ...bounded },
  };
}

// ---------------------------------------------------------------------------
// Public planner
// ---------------------------------------------------------------------------

const MAX_INPUT_ISSUES = 256;
const MAX_LEDGER_KEYS = 256;
const MAX_PLAN_BYTES = 96 * 1024;

function buildSummary(status, counts) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (status === 'ready') return `${plural(counts.ready, 'safe repair action')} confirmed for application; the planner itself changed nothing.`;
  if (status === 'preview') return `${plural(counts.needsConfirmation, 'safe repair action')} proposed; explicit owner confirmation and any required backup are still needed before anything is applied.`;
  if (status === 'blocked') return `Repair plan blocked by a precondition, missing observation or approval/backup issue; no action may be applied until it is resolved.`;
  if (status === 'refused') return 'Repair plan refused: unknown fault, unsafe target or invalid approved roots. Fail closed: do not apply any action.';
  if (status === 'manual') return 'No automatic mutation is proposed; follow the manual guidance and re-run diagnostics.';
  return 'Nothing to repair: no safe mutation is needed for the supplied issues and observations.';
}

function applyReasonForStatus(status) {
  if (status === 'ready') return 'approved';
  if (status === 'preview') return 'awaiting-confirmation';
  if (status === 'manual') return 'manual-only';
  return status;
}

export function planRepairs(input) {
  if (!isPlainObject(input)) throw new RepairPlannerError('repair/invalid-input', 'Repair planner input must be a plain object.');
  if (!isIsoTimestamp(input.generatedAt)) throw new RepairPlannerError('repair/invalid-input', 'generatedAt must be an ISO-8601 timestamp with a timezone.');
  if (!Array.isArray(input.issues)) throw new RepairPlannerError('repair/invalid-input', 'issues must be an array of issue codes or { code } objects.');
  if (input.issues.length > MAX_INPUT_ISSUES) throw new RepairPlannerError('repair/invalid-input', `issues exceeds the input bound of ${MAX_INPUT_ISSUES} entries.`);
  const generatedAt = input.generatedAt;
  const generatedAtMs = Date.parse(generatedAt);
  const policy = resolvePolicy(input.policy);
  let appliedKeys = [];
  if (input.appliedActionKeys !== undefined) {
    if (!Array.isArray(input.appliedActionKeys) || input.appliedActionKeys.length > MAX_LEDGER_KEYS
      || !input.appliedActionKeys.every((key) => typeof key === 'string' && key.length > 0 && key.length <= 128)) {
      throw new RepairPlannerError('repair/invalid-input', 'appliedActionKeys must be an array of at most 256 idempotency keys.');
    }
    appliedKeys = input.appliedActionKeys;
  }
  const ledger = new Set(appliedKeys);
  const observations = isPlainObject(input.observations) ? input.observations : {};

  // Normalise the supplied issue list. Unknown codes are counted, never echoed.
  const knownCounts = new Map();
  let unknownCount = 0;
  let invalidCount = 0;
  for (const raw of input.issues) {
    let code = null;
    if (typeof raw === 'string') code = raw;
    else if (isPlainObject(raw) && typeof raw.code === 'string') code = raw.code;
    else { invalidCount += 1; continue; }
    if (Object.prototype.hasOwnProperty.call(ISSUE_RECIPES, code)) knownCounts.set(code, (knownCounts.get(code) ?? 0) + 1);
    else unknownCount += 1;
  }

  const issues = [];
  const knownCodes = [...knownCounts.keys()].sort();
  for (const code of knownCodes) {
    issues.push({
      code,
      known: true,
      outcome: 'blocked',
      reason: 'observation-missing',
      occurrences: knownCounts.get(code),
      actionIds: [],
    });
  }
  if (unknownCount > 0) issues.push({ code: 'unknown', known: false, outcome: 'refused', reason: 'unknown-fault', occurrences: unknownCount, actionIds: [] });
  if (invalidCount > 0) issues.push({ code: 'unknown', known: false, outcome: 'refused', reason: 'invalid-issue', occurrences: invalidCount, actionIds: [] });

  const rootInfo = parseApprovedRoots(input.approvedRoots, policy);
  const ctx = {
    generatedAtMs,
    policy,
    roots: rootInfo.ok ? rootInfo.roots : {},
    observations,
    ledger,
    actions: [],
    truncated: false,
    cleanup: { entries: 0, bytes: 0 },
  };

  const extraRefusalReasons = [];
  const extraBlockedReasons = [];
  if (!rootInfo.ok) {
    for (const reason of rootInfo.reasons) extraRefusalReasons.push(reason);
    for (const issue of issues) {
      if (issue.outcome === 'planned' || issue.outcome === 'manual' || issue.outcome === 'no-op' || issue.outcome === 'blocked') {
        if (issue.known) { issue.outcome = 'refused'; issue.reason = rootInfo.reasons[0] ?? 'approved-root-invalid'; }
      }
    }
  } else {
    // Several issue codes can share one recipe (e.g. cache-expired and
    // cache-oversized): run the recipe once per recipe key and share its result.
    const groups = new Map();
    for (const issue of issues) {
      if (!issue.known) continue;
      const recipe = ISSUE_RECIPES[issue.code];
      const key = recipe.action ? `action:${recipe.action}` : `guidance:${recipe.guidance}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(issue);
    }
    for (const group of groups.values()) {
      const primary = group[0];
      const result = buildForIssue(ctx, primary, primary.code);
      primary.outcome = result.outcome;
      primary.reason = result.reason;
      for (const other of group.slice(1)) {
        other.outcome = result.outcome;
        other.reason = result.reason;
        other.actionIds = [...primary.actionIds];
      }
    }
  }

  const rotationPlanned = ctx.actions.filter((action) => action.kind === 'rotate-log' && action.state === 'needs-confirmation');
  const bounded = {
    maxActions: policy.maxActions,
    actions: ctx.actions.length,
    maxLogRotations: policy.maxLogRotations,
    logRotations: rotationPlanned.length,
    maxCleanupEntries: policy.maxCleanupEntries,
    cleanupEntries: ctx.cleanup.entries,
    maxCleanupBytes: policy.maxCleanupBytes,
    cleanupBytes: ctx.cleanup.bytes,
    truncated: ctx.truncated,
  };

  const fingerprintCore = buildFingerprintCore(issues, ctx.actions, policy, bounded);
  const fingerprint = sha256Hex(stableStringify(fingerprintCore));

  // Base refusal/blocked reasons (before approval): a confirmation may only
  // promote actions to "ready" when the rest of the plan is clean.
  const refusalReasons = [];
  const blockedReasons = [];
  const pushUnique = (list, reason) => { if (reason && !list.includes(reason)) list.push(reason); };
  for (const reason of extraRefusalReasons) pushUnique(refusalReasons, reason);
  for (const reason of extraBlockedReasons) pushUnique(blockedReasons, reason);
  for (const issue of issues) {
    if (issue.outcome === 'refused') pushUnique(refusalReasons, issue.reason);
    if (issue.outcome === 'blocked' || issue.outcome === 'partial') pushUnique(blockedReasons, issue.reason);
  }
  for (const action of ctx.actions) {
    if (action.state === 'refused') pushUnique(refusalReasons, action.reason);
    if (action.state === 'blocked') pushUnique(blockedReasons, action.reason);
  }
  if (ctx.truncated) pushUnique(blockedReasons, 'budget-exceeded');

  // Approval (confirmation + backup attestation) is bound to the fingerprint.
  const approval = {
    required: false,
    confirmed: false,
    backupRequired: false,
    backupVerified: false,
    confirmedBy: null,
    confirmedAt: null,
  };
  let approvalProblem = null;
  const proposedMutations = ctx.actions.filter((action) => action.mutation && action.state === 'needs-confirmation');
  approval.required = proposedMutations.length > 0;
  approval.backupRequired = proposedMutations.some((action) => action.requires.backup);
  if (!approval.backupRequired) approval.backupVerified = true;

  const rawApproval = input.approval;
  let approvalValid = false;
  let backupOk = !approval.backupRequired;
  if (approval.required && rawApproval !== undefined && rawApproval !== null) {
    if (!isPlainObject(rawApproval)) {
      approvalProblem = 'approval-invalid';
    } else if (rawApproval.planFingerprint !== fingerprint) {
      approvalProblem = 'approval-mismatch';
    } else if (!isIsoTimestamp(rawApproval.confirmedAt)) {
      approvalProblem = 'approval-invalid';
    } else {
      const confirmedAtMs = Date.parse(rawApproval.confirmedAt);
      if (confirmedAtMs < generatedAtMs) approvalProblem = 'approval-predates-plan';
      else if (confirmedAtMs - generatedAtMs > policy.approvalTtlMs) approvalProblem = 'approval-expired';
      else if (!isSafeLabel(rawApproval.confirmedBy)) approvalProblem = 'approval-invalid';
      else if (approval.backupRequired) {
        const backup = rawApproval.backup;
        if (!isPlainObject(backup)) approvalProblem = 'backup-required';
        else if (backup.planFingerprint !== fingerprint) approvalProblem = 'backup-mismatch';
        else if (backup.verified !== true) approvalProblem = 'backup-invalid';
        else if (!isIsoTimestamp(backup.verifiedAt)) approvalProblem = 'backup-invalid';
        else {
          const verifiedAtMs = Date.parse(backup.verifiedAt);
          if (verifiedAtMs < generatedAtMs || verifiedAtMs > confirmedAtMs) approvalProblem = 'backup-invalid';
          else {
            approvalValid = true;
            backupOk = true;
            approval.confirmed = true;
            approval.confirmedBy = rawApproval.confirmedBy;
            approval.confirmedAt = rawApproval.confirmedAt;
          }
        }
      } else {
        approvalValid = true;
        approval.confirmed = true;
        approval.confirmedBy = rawApproval.confirmedBy;
        approval.confirmedAt = rawApproval.confirmedAt;
      }
    }
    if (approvalProblem) {
      pushUnique(blockedReasons, approvalProblem);
      if (approval.backupRequired && approvalProblem === 'backup-required') backupOk = false;
    }
  }
  if (approval.backupRequired) approval.backupVerified = approvalValid && backupOk;
  else approval.backupVerified = true;

  // Promote only when nothing else refuses/blocks the plan. This keeps
  // `action.state === 'ready'` equivalent to "the plan itself is ready".
  if (approvalValid && refusalReasons.length === 0 && blockedReasons.length === 0) {
    for (const action of ctx.actions) {
      if (action.state === 'needs-confirmation') setActionState(action, 'ready', 'approved');
    }
  } else if (approvalValid && (refusalReasons.length > 0 || blockedReasons.length > 0)) {
    approval.confirmed = false;
    approval.confirmedBy = null;
    approval.confirmedAt = null;
    approval.backupVerified = false;
  }

  let status;
  if (refusalReasons.length > 0) status = 'refused';
  else if (blockedReasons.length > 0) status = 'blocked';
  else if (ctx.actions.some((action) => action.state === 'needs-confirmation')) status = 'preview';
  else if (ctx.actions.some((action) => action.state === 'ready')) status = 'ready';
  else if (ctx.actions.some((action) => action.state === 'manual')) status = 'manual';
  else status = 'no-op';

  const counts = {
    issues: issues.length,
    knownIssues: issues.filter((issue) => issue.known).length,
    unknownIssues: issues.filter((issue) => !issue.known).length,
    actions: ctx.actions.length,
    mutations: ctx.actions.filter((action) => action.mutation).length,
    ready: ctx.actions.filter((action) => action.state === 'ready').length,
    needsConfirmation: ctx.actions.filter((action) => action.state === 'needs-confirmation').length,
    blocked: ctx.actions.filter((action) => action.state === 'blocked').length,
    refused: ctx.actions.filter((action) => action.state === 'refused').length,
    noOp: ctx.actions.filter((action) => action.state === 'no-op').length,
    manual: ctx.actions.filter((action) => action.state === 'manual').length,
  };

  const plan = {
    schemaVersion: REPAIR_PLAN_SCHEMA_VERSION,
    kind: REPAIR_PLAN_KIND,
    generatedAt,
    status,
    canApply: status === 'ready',
    fingerprint,
    summary: buildSummary(status, counts),
    counts,
    apply: { allowed: status === 'ready', reason: applyReasonForStatus(status) },
    approval,
    blockedReasons,
    refusalReasons,
    issues,
    actions: ctx.actions,
    bounded,
    limits: [...REPAIR_PLANNER_LIMITS],
  };
  return deepFreeze(plan);
}

// Convenience: flatten a runtime diagnostics report (or any object with
// checks[].details.codes) into planner issue entries. Never throws.
export function issuesFromDiagnostics(report) {
  const issues = [];
  if (!isPlainObject(report) || !Array.isArray(report.checks)) return issues;
  for (const check of report.checks) {
    if (!isPlainObject(check) || !isPlainObject(check.details) || !Array.isArray(check.details.codes)) continue;
    for (const code of check.details.codes) {
      if (typeof code === 'string' && code.length > 0 && code.length <= 80) issues.push({ code });
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Report validation / serialization
// ---------------------------------------------------------------------------

const PLAN_KEYS = Object.freeze([
  'schemaVersion', 'kind', 'generatedAt', 'status', 'canApply', 'fingerprint', 'summary', 'counts',
  'apply', 'approval', 'blockedReasons', 'refusalReasons', 'issues', 'actions', 'bounded', 'limits',
]);
const COUNT_KEYS = Object.freeze([
  'issues', 'knownIssues', 'unknownIssues', 'actions', 'mutations', 'ready', 'needsConfirmation',
  'blocked', 'refused', 'noOp', 'manual',
]);
const ACTION_KEYS = Object.freeze([
  'id', 'kind', 'title', 'guidance', 'mutation', 'reversible', 'state', 'reason', 'reasonText', 'target',
  'preconditions', 'requires', 'backup', 'steps', 'verification', 'rollback', 'idempotencyKey',
]);

function hasForbiddenContent(text) {
  if (/(?:\/Users\/|\/home\/|\/private\/var\/folders\/|\/var\/folders\/)/.test(text)) return true;
  if (/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})\b/.test(text)) return true;
  if (/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/.test(text)) return true;
  return false;
}

function walkReportJson(value, path, state, add) {
  if (state.problems >= 20) return;
  if (value === null) return;
  const kind = typeof value;
  if (kind === 'string') {
    if (value.length > 2048) add(path, 'string-too-long', 'Plan string exceeds the maximum length.');
    if (hasForbiddenContent(value)) add(path, 'sensitive-content', 'Plan string contains an absolute home path or a secret-like token.');
    return;
  }
  if (kind === 'number') { if (!Number.isFinite(value)) add(path, 'non-finite-number', 'Plan number must be finite.'); return; }
  if (kind === 'boolean') return;
  if (kind !== 'object') { add(path, 'not-json', 'Plan contains a value that is not JSON-serializable.'); return; }
  if (state.seen.has(value)) { add(path, 'cycle', 'Plan contains a cycle.'); return; }
  state.seen.add(value);
  state.depth += 1;
  if (state.depth > 14) add(path, 'too-deep', 'Plan exceeds the maximum nesting depth.');
  if (Array.isArray(value)) {
    if (value.length > 256) add(path, 'array-too-large', 'Plan array exceeds the maximum length.');
    state.nodes += value.length;
    for (let i = 0; i < value.length && state.problems < 20; i += 1) walkReportJson(value[i], `${path}[${i}]`, state, add);
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) { add(path, 'not-plain-object', 'Plan contains a non-plain object.'); state.seen.delete(value); state.depth -= 1; return; }
    const keys = Object.keys(value);
    if (keys.length > 80) add(path, 'object-too-large', 'Plan object has too many keys.');
    state.nodes += keys.length;
    for (const key of keys) {
      if (state.problems >= 20) break;
      if (key.length > 100) add(`${path}.${key}`, 'key-too-long', 'Plan key exceeds the maximum length.');
      if (FORBIDDEN_REPORT_KEYS.has(key.toLowerCase())) add(`${path}.${key}`, 'forbidden-key', 'Plan contains a key reserved for raw sensitive data.');
      walkReportJson(value[key], `${path}.${key}`, state, add);
    }
  }
  state.depth -= 1;
  state.seen.delete(value);
}

function isSafeRelativeTarget(value) {
  return value === '' || validateRelativePath(value);
}

export function validateRepairPlan(plan) {
  const errors = [];
  const add = (path, code, message) => { if (errors.length < 20) errors.push({ path, code, message }); };
  const state = { problems: 0, seen: new Set(), depth: 0, nodes: 0 };
  const addWalk = (path, code, message) => { state.problems += 1; add(path, code, message); };
  if (!isPlainObject(plan)) { add('$', 'not-object', 'Repair plan must be a plain object.'); return { valid: false, errors }; }
  walkReportJson(plan, '$', state, addWalk);

  if (plan.schemaVersion !== REPAIR_PLAN_SCHEMA_VERSION) add('$.schemaVersion', 'invalid', 'Unexpected schema version.');
  if (plan.kind !== REPAIR_PLAN_KIND) add('$.kind', 'invalid', 'Unexpected plan kind.');
  if (!isIsoTimestamp(plan.generatedAt)) add('$.generatedAt', 'invalid', 'generatedAt must be an ISO-8601 timestamp with timezone.');
  if (!PLAN_STATUSES.includes(plan.status)) add('$.status', 'invalid', 'Unknown plan status.');
  if (plan.canApply !== (plan.status === 'ready')) add('$.canApply', 'inconsistent', 'canApply must be true only when status is ready.');
  if (typeof plan.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(plan.fingerprint)) add('$.fingerprint', 'invalid', 'fingerprint must be 64 lowercase hex characters.');
  if (typeof plan.summary !== 'string' || plan.summary.length === 0 || plan.summary.length > 500) add('$.summary', 'invalid', 'summary is missing or too long.');

  if (!isPlainObject(plan.counts)) add('$.counts', 'invalid', 'counts must be an object.');
  else {
    for (const key of COUNT_KEYS) {
      if (!Number.isInteger(plan.counts[key]) || plan.counts[key] < 0) add(`$.counts.${key}`, 'invalid', 'Counts must be non-negative integers.');
    }
  }
  if (!Array.isArray(plan.issues)) add('$.issues', 'invalid', 'issues must be an array.');
  if (!Array.isArray(plan.actions)) add('$.actions', 'invalid', 'actions must be an array.');
  if (!Array.isArray(plan.limits) || plan.limits.length === 0 || plan.limits.length > 16) add('$.limits', 'invalid', 'limits must be a non-empty bounded array.');

  const actions = Array.isArray(plan.actions) ? plan.actions : [];
  const issues = Array.isArray(plan.issues) ? plan.issues : [];
  const actionIds = new Set();

  if (actions.length > 64) add('$.actions', 'too-large', 'Plan has too many actions.');
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    const path = `$.actions[${i}]`;
    if (!isPlainObject(action)) { add(path, 'invalid', 'Action must be a plain object.'); continue; }
    const unknownKeys = Object.keys(action).filter((key) => !ACTION_KEYS.includes(key));
    if (unknownKeys.length) add(path, 'unknown-field', `Action has unknown fields: ${unknownKeys.join(', ')}.`);
    if (action.id !== `a${i + 1}`) add(`${path}.id`, 'invalid', 'Action ids must be sequential aN.');
    else actionIds.add(action.id);
    const spec = ACTION_SPECS[action.kind];
    if (!spec) { add(`${path}.kind`, 'invalid', 'Unknown action kind.'); continue; }
    if (typeof action.title !== 'string' || action.title.length === 0 || action.title.length > 140) add(`${path}.title`, 'invalid', 'Action title is invalid.');
    if (action.mutation !== spec.mutation) add(`${path}.mutation`, 'inconsistent', 'mutation must match the action spec.');
    if (action.reversible !== spec.reversible) add(`${path}.reversible`, 'inconsistent', 'reversible must match the action spec.');
    if (!ACTION_STATES.includes(action.state)) add(`${path}.state`, 'invalid', 'Unknown action state.');
    if (!isSafeToken(action.reason)) add(`${path}.reason`, 'invalid', 'reason must be a safe token.');
    if (typeof action.reasonText !== 'string' || action.reasonText.length === 0 || action.reasonText.length > 400) add(`${path}.reasonText`, 'invalid', 'reasonText is invalid.');
    if (!isPlainObject(action.preconditions) && !Array.isArray(action.preconditions)) add(`${path}.preconditions`, 'invalid', 'preconditions must be an array.');
    if (Array.isArray(action.preconditions)) {
      if (action.preconditions.length > 24) add(`${path}.preconditions`, 'too-large', 'Too many preconditions.');
      for (let p = 0; p < action.preconditions.length; p += 1) {
        const pre = action.preconditions[p];
        if (!isPlainObject(pre) || !isSafeToken(pre.id) || typeof pre.passed !== 'boolean'
          || (pre.value !== undefined && !(typeof pre.value === 'boolean' || (typeof pre.value === 'number' && Number.isFinite(pre.value)) || (typeof pre.value === 'string' && pre.value.length <= 200)))) {
          add(`${path}.preconditions[${p}]`, 'invalid', 'Malformed precondition.');
        }
      }
    }
    if (!isPlainObject(action.requires) || action.requires.confirmation !== spec.requiresConfirmation || action.requires.backup !== spec.requiresBackup) {
      add(`${path}.requires`, 'inconsistent', 'requires flags must match the action spec.');
    }
    if (action.kind === 'manual-guidance') {
      if (action.state !== 'manual') add(`${path}.state`, 'inconsistent', 'Manual guidance actions must have state manual.');
      if (action.target !== null) add(`${path}.target`, 'inconsistent', 'Manual guidance must not have a target.');
      if (action.backup !== null) add(`${path}.backup`, 'inconsistent', 'Manual guidance must not have a backup plan.');
      if (action.idempotencyKey !== null) add(`${path}.idempotencyKey`, 'inconsistent', 'Manual guidance must not have an idempotency key.');
      if (!MANUAL_GUIDANCE_KEYS.includes(action.guidance)) add(`${path}.guidance`, 'invalid', 'Unknown manual guidance key.');
    } else {
      const executable = action.state === 'needs-confirmation' || action.state === 'ready';
      if (action.state === 'manual') add(`${path}.state`, 'inconsistent', 'Only manual guidance may use state manual.');
      if (action.idempotencyKey !== null && (typeof action.idempotencyKey !== 'string' || !/^[0-9a-f]{64}$/.test(action.idempotencyKey))) add(`${path}.idempotencyKey`, 'invalid', 'idempotencyKey must be null or 64 lowercase hex characters.');
      if (executable && action.idempotencyKey === null) add(`${path}.idempotencyKey`, 'invalid', 'Proposed actions need a 64-hex idempotency key.');
      if (action.target === null) {
        if (action.state !== 'blocked' && action.state !== 'refused') add(`${path}.target`, 'invalid', 'Only blocked/refused actions may have no resolved target.');
      } else if (!isPlainObject(action.target) || !APPROVED_ROOT_KEYS.includes(action.target.root)) add(`${path}.target`, 'invalid', 'Action target root is invalid.');
      else if (!(action.target.relativePath === null || isSafeRelativeTarget(action.target.relativePath))) add(`${path}.target.relativePath`, 'invalid', 'Action target relativePath is invalid.');
      if (isPlainObject(action.target) && action.target.relativePath === null && (action.state === 'needs-confirmation' || action.state === 'ready' || action.state === 'no-op')) {
        add(`${path}.target.relativePath`, 'inconsistent', 'Proposed/no-op actions need a resolved relative target.');
      }
      const backupPresent = action.backup !== null && action.backup !== undefined;
      if (executable && !backupPresent) add(`${path}.backup`, 'inconsistent', 'Proposed actions need a backup plan object (required or explicitly not required).');
      if (backupPresent) {
        if (!isPlainObject(action.backup) || action.backup.required !== spec.requiresBackup) add(`${path}.backup`, 'inconsistent', 'backup plan must match the action spec.');
        else {
          if (action.backup.required === true) {
            if (action.backup.root !== 'backupDir' || !validateRelativePath(action.backup.relativePath)) add(`${path}.backup`, 'invalid', 'Required backup must target the approved backup root with a safe relative path.');
          } else if (action.backup.root !== null || action.backup.relativePath !== null) add(`${path}.backup`, 'invalid', 'Non-required backup must not name a target.');
          if (typeof action.backup.note !== 'string' || action.backup.note.length === 0 || action.backup.note.length > 400) add(`${path}.backup.note`, 'invalid', 'Backup note is invalid.');
        }
      }
      if (executable && Array.isArray(action.preconditions)
        && action.preconditions.some((pre) => isPlainObject(pre) && pre.passed !== true)) {
        add(`${path}.state`, 'inconsistent', 'Only actions whose preconditions all passed may be proposed/ready.');
      }
      if (executable && spec.reversible === true && action.rollback?.available !== true) add(`${path}.rollback`, 'inconsistent', 'A proposed reversible action must describe its rollback.');
      if (action.state === 'ready') {
        if (action.mutation !== true || action.requires?.confirmation !== true) add(`${path}.state`, 'inconsistent', 'Only confirmed mutations may be ready.');
        if (!isPlainObject(plan.approval) || plan.approval.confirmed !== true) add(`${path}.state`, 'inconsistent', 'A ready action requires a confirmed approval.');
        if (action.requires?.backup === true && (plan.approval?.backupVerified !== true)) add(`${path}.state`, 'inconsistent', 'A ready destructive action requires verified backup.');
      }
    }
    if (!Array.isArray(action.steps) || action.steps.length > 12 || action.steps.some((step) => typeof step !== 'string' || step.length === 0 || step.length > 400)) {
      add(`${path}.steps`, 'invalid', 'steps must be a bounded array of non-empty strings.');
    }
    if (!Array.isArray(action.verification) || action.verification.length > 12) add(`${path}.verification`, 'invalid', 'verification must be a bounded array.');
    else {
      for (let v = 0; v < action.verification.length; v += 1) {
        const item = action.verification[v];
        if (!isPlainObject(item) || !isSafeToken(item.id) || typeof item.description !== 'string' || item.description.length === 0 || item.description.length > 400 || !VERIFY_EXPECTS.includes(item.expect)) {
          add(`${path}.verification[${v}]`, 'invalid', 'Malformed verification check.');
        }
      }
    }
    if (!isPlainObject(action.rollback) || typeof action.rollback.available !== 'boolean' || typeof action.rollback.description !== 'string' || action.rollback.description.length === 0 || action.rollback.description.length > 400) {
      add(`${path}.rollback`, 'invalid', 'rollback is malformed.');
    } else if (action.rollback.available === true && action.reversible !== true) add(`${path}.rollback`, 'inconsistent', 'Rollback unavailable for an irreversible action.');
  }

  for (let i = 0; i < issues.length; i += 1) {
    const issue = issues[i];
    const path = `$.issues[${i}]`;
    if (!isPlainObject(issue)) { add(path, 'invalid', 'Issue entry must be a plain object.'); continue; }
    if (issue.known === true) {
      if (!REPAIR_ISSUE_CODES.includes(issue.code)) add(`${path}.code`, 'invalid', 'Known issue code is not in the allow-list.');
    } else if (issue.known === false) {
      if (issue.code !== 'unknown') add(`${path}.code`, 'invalid', 'Unknown issue codes must not be echoed.');
    } else add(`${path}.known`, 'invalid', 'known must be a boolean.');
    if (!ISSUE_OUTCOMES.includes(issue.outcome)) add(`${path}.outcome`, 'invalid', 'Unknown issue outcome.');
    if (!isSafeToken(issue.reason)) add(`${path}.reason`, 'invalid', 'Issue reason must be a safe token.');
    if (!Number.isInteger(issue.occurrences) || issue.occurrences < 1) add(`${path}.occurrences`, 'invalid', 'occurrences must be a positive integer.');
    if (!Array.isArray(issue.actionIds) || issue.actionIds.some((id) => !actionIds.has(id))) add(`${path}.actionIds`, 'invalid', 'Issue actionIds must reference existing actions.');
  }

  if (isPlainObject(plan.counts) && Array.isArray(plan.actions)) {
    const states = { ready: 0, 'needs-confirmation': 0, blocked: 0, refused: 0, 'no-op': 0, manual: 0 };
    for (const action of actions) if (isPlainObject(action) && action.state in states) states[action.state] += 1;
    if (plan.counts.actions !== actions.length) add('$.counts.actions', 'inconsistent', 'counts.actions must equal actions.length.');
    if (plan.counts.mutations !== actions.filter((a) => isPlainObject(a) && a.mutation === true).length) add('$.counts.mutations', 'inconsistent', 'counts.mutations is inconsistent.');
    if (plan.counts.ready !== states.ready) add('$.counts.ready', 'inconsistent', 'counts.ready is inconsistent.');
    if (plan.counts.needsConfirmation !== states['needs-confirmation']) add('$.counts.needsConfirmation', 'inconsistent', 'counts.needsConfirmation is inconsistent.');
    if (plan.counts.blocked !== states.blocked) add('$.counts.blocked', 'inconsistent', 'counts.blocked is inconsistent.');
    if (plan.counts.refused !== states.refused) add('$.counts.refused', 'inconsistent', 'counts.refused is inconsistent.');
    if (plan.counts.noOp !== states['no-op']) add('$.counts.noOp', 'inconsistent', 'counts.noOp is inconsistent.');
    if (plan.counts.manual !== states.manual) add('$.counts.manual', 'inconsistent', 'counts.manual is inconsistent.');
    if (plan.counts.issues !== issues.length) add('$.counts.issues', 'inconsistent', 'counts.issues must equal issues.length.');
    if (plan.counts.knownIssues !== issues.filter((i) => isPlainObject(i) && i.known === true).length) add('$.counts.knownIssues', 'inconsistent', 'counts.knownIssues is inconsistent.');
    if (plan.counts.unknownIssues !== issues.filter((i) => isPlainObject(i) && i.known === false).length) add('$.counts.unknownIssues', 'inconsistent', 'counts.unknownIssues is inconsistent.');
    if (plan.counts.knownIssues + plan.counts.unknownIssues !== plan.counts.issues) add('$.counts', 'inconsistent', 'Known and unknown issue counts must sum to issues.');
  }

  if (!isPlainObject(plan.apply) || typeof plan.apply.allowed !== 'boolean' || !isSafeToken(plan.apply.reason)) add('$.apply', 'invalid', 'apply is malformed.');
  else if (plan.apply.allowed !== (plan.status === 'ready')) add('$.apply.allowed', 'inconsistent', 'apply.allowed must be true only when the status is ready.');

  if (!isPlainObject(plan.approval)) add('$.approval', 'invalid', 'approval must be an object.');
  else {
    for (const key of ['required', 'confirmed', 'backupRequired', 'backupVerified']) {
      if (typeof plan.approval[key] !== 'boolean') add(`$.approval.${key}`, 'invalid', `${key} must be a boolean.`);
    }
    if (plan.approval.confirmed === true) {
      if (!isSafeLabel(plan.approval.confirmedBy) || !isIsoTimestamp(plan.approval.confirmedAt)) add('$.approval', 'invalid', 'A confirmed approval must name who and when.');
    } else if (plan.approval.confirmedBy !== null || plan.approval.confirmedAt !== null) add('$.approval', 'inconsistent', 'Unconfirmed approval must not name who/when.');
    if (plan.approval.confirmed === true && plan.approval.required === false) add('$.approval.confirmed', 'inconsistent', 'Nothing required confirmation.');
    if (actions.some((a) => isPlainObject(a) && a.state === 'ready') && plan.approval.confirmed !== true) add('$.approval.confirmed', 'inconsistent', 'Ready actions need a confirmed approval.');
  }

  for (const key of ['blockedReasons', 'refusalReasons']) {
    const list = plan[key];
    if (!Array.isArray(list) || list.length > 16 || list.some((reason) => !isSafeToken(reason))) add(`$.${key}`, 'invalid', `${key} must be a bounded array of safe tokens.`);
  }

  if (!isPlainObject(plan.bounded)) add('$.bounded', 'invalid', 'bounded must be an object.');
  else {
    for (const key of ['maxActions', 'actions', 'maxLogRotations', 'logRotations', 'maxCleanupEntries', 'cleanupEntries', 'maxCleanupBytes', 'cleanupBytes']) {
      if (!Number.isInteger(plan.bounded[key]) || plan.bounded[key] < 0) add(`$.bounded.${key}`, 'invalid', 'bounded counters must be non-negative integers.');
    }
    if (typeof plan.bounded.truncated !== 'boolean') add('$.bounded.truncated', 'invalid', 'bounded.truncated must be a boolean.');
    if (Number.isInteger(plan.bounded.actions) && plan.bounded.actions !== actions.length) add('$.bounded.actions', 'inconsistent', 'bounded.actions must equal actions.length.');
    if (Number.isInteger(plan.bounded.actions) && Number.isInteger(plan.bounded.maxActions) && plan.bounded.actions > plan.bounded.maxActions) add('$.bounded.actions', 'inconsistent', 'Plan exceeds its action bound.');
    if (Number.isInteger(plan.bounded.logRotations) && Number.isInteger(plan.bounded.maxLogRotations) && plan.bounded.logRotations > plan.bounded.maxLogRotations) add('$.bounded.logRotations', 'inconsistent', 'Plan exceeds its log rotation bound.');
    if (Number.isInteger(plan.bounded.cleanupEntries) && Number.isInteger(plan.bounded.maxCleanupEntries) && plan.bounded.cleanupEntries > plan.bounded.maxCleanupEntries) add('$.bounded.cleanupEntries', 'inconsistent', 'Plan exceeds its cleanup entry bound.');
    if (Number.isFinite(plan.bounded.cleanupBytes) && Number.isFinite(plan.bounded.maxCleanupBytes) && plan.bounded.cleanupBytes > plan.bounded.maxCleanupBytes) add('$.bounded.cleanupBytes', 'inconsistent', 'Plan exceeds its cleanup byte bound.');
  }

  if (isPlainObject(plan)) {
    const unknownTop = Object.keys(plan).filter((key) => !PLAN_KEYS.includes(key));
    if (unknownTop.length) add('$', 'unknown-field', `Plan has unknown fields: ${unknownTop.join(', ')}.`);
  }

  return { valid: errors.length === 0, errors };
}

export function serializeRepairPlan(plan) {
  const check = validateRepairPlan(plan);
  if (!check.valid) throw new RepairPlannerError('repair/invalid-plan', 'Repair plan failed validation.', { errors: check.errors });
  const json = JSON.stringify(plan);
  if (utf8Length(json) > MAX_PLAN_BYTES) throw new RepairPlannerError('repair/plan-too-large', 'Repair plan exceeds the serialized size bound.');
  let reparsed;
  try { reparsed = JSON.parse(json); } catch { throw new RepairPlannerError('repair/invalid-plan', 'Repair plan could not be re-parsed.'); }
  const again = validateRepairPlan(reparsed);
  if (!again.valid) throw new RepairPlannerError('repair/invalid-plan', 'Repair plan failed validation after serialization.', { errors: again.errors });
  return json;
}

export function parseRepairPlan(json) {
  if (typeof json !== 'string') throw new RepairPlannerError('repair/invalid-plan', 'Serialized repair plan must be a string.');
  if (utf8Length(json) > MAX_PLAN_BYTES) throw new RepairPlannerError('repair/plan-too-large', 'Repair plan exceeds the serialized size bound.');
  let parsed;
  try { parsed = JSON.parse(json); } catch { throw new RepairPlannerError('repair/invalid-plan', 'Serialized repair plan is not valid JSON.'); }
  const check = validateRepairPlan(parsed);
  if (!check.valid) throw new RepairPlannerError('repair/invalid-plan', 'Parsed repair plan failed validation.', { errors: check.errors });
  return deepFreeze(parsed);
}

// Redacted plain-text rendering (UI/CLI). Validates first; never interpolates
// anything except already-sanitized plan fields.
export function formatRepairPlan(plan) {
  const check = validateRepairPlan(plan);
  if (!check.valid) throw new RepairPlannerError('repair/invalid-plan', 'Repair plan failed validation.', { errors: check.errors });
  const lines = [];
  lines.push(`Repair plan — ${plan.status}`);
  lines.push(`Generated: ${plan.generatedAt}`);
  lines.push(plan.summary);
  lines.push(`Apply allowed: ${plan.canApply ? 'yes' : 'no'} (${plan.apply.reason})`);
  lines.push(`Fingerprint: ${plan.fingerprint}`);
  lines.push('Issues:');
  if (plan.issues.length === 0) lines.push('- none supplied');
  for (const issue of plan.issues) lines.push(`- ${issue.code} ×${issue.occurrences}: ${issue.outcome} (${issue.reason})`);
  lines.push('Actions:');
  if (plan.actions.length === 0) lines.push('- none');
  for (const action of plan.actions) {
    lines.push(`- [${action.state}] ${action.title}: ${action.reasonText}`);
    if (action.target) lines.push(`  target: ${action.target.root}${action.target.relativePath ? `/${action.target.relativePath}` : ''}`);
    for (const step of action.steps) lines.push(`  step: ${step}`);
    for (const item of action.verification) lines.push(`  verify: ${item.description}`);
    lines.push(`  rollback: ${action.rollback.description}`);
  }
  lines.push(`Blocked reasons: ${plan.blockedReasons.length ? plan.blockedReasons.join(', ') : 'none'}`);
  lines.push(`Refusal reasons: ${plan.refusalReasons.length ? plan.refusalReasons.join(', ') : 'none'}`);
  lines.push('Limits:');
  for (const limit of plan.limits) lines.push(`- ${limit}`);
  return lines.join('\n');
}
