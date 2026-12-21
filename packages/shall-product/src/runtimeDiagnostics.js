// Shall Control Center — V6.3 Diagnose Shall: pure runtime diagnostics evaluator.
//
// This module is intentionally dependency-free and performs no I/O: no
// filesystem, network, process, clock or environment access. A host collector
// gathers a JSON-safe snapshot (expected authority + observed facts) and this
// evaluator turns it into one structured, deterministic, whitelisted report.
//
// Safety properties:
// - An HTTP 200 is never treated as identity: loopback URL, JSON health shape,
//   app name, version, status and data profile are all checked separately.
// - Unrelated fields in the snapshot are never copied into the report. Raw
//   HTTP bodies, command lines, environment variables, logs, prompts, repo
//   contents and secrets cannot leak through the report.
// - Missing or unreadable observations become "untested", never a guessed pass.
// - Remediation is static, manual and non-destructive; nothing is repaired here.
//
// Snapshot contract (schemaVersion 1):
//
// {
//   schemaVersion: 1,
//   capturedAt: '<ISO-8601 with timezone>',
//   expected: {
//     appName?, runtimeVersion?, repoRoot, entry?, dataDir, stateDir?,
//     profile: { id, host, port }, expectRunning? (default true),
//     node?: { minimum?, executable? },
//     dependencies?: [{ name, version }],
//     bundle?: { root, entries: [{ role, path, minBytes?, sha256? }],
//                bundleId?, executableName? },
//     database?: { path?, requiredMigrations?: string[], minimumMigrations? },
//     startup?: { loginItem?: 'any'|'enabled'|'disabled'|'not_registered',
//                 allowedItemIds?: string[], requiredItemIds?: string[] },
//     recovery?: { windowMs?, crashThreshold? },
//   },
//   observed: {
//     runtime?: {
//       metadata?: { exists, valid?, pid?, state?, host?, port?, repoRoot?,
//                    entry?, requestedPort?, startedAt? },
//       process?: { pid?, alive?, argv?: string[], command?: string,
//                   commandMatches?: boolean },
//       profile?: { id?, host?, port?, dataDir?, stateDir? },
//       lock?: { exists, ownerPid?, ownerAlive?, stale?, createdAt? },
//     },
//     version?: { runtime?, packageVersion? },
//     node?: { version? },
//     dependencies?: [{ name, version, present? }],
//     port?: { host?, port?, availability: 'available'|'in_use'|'denied'|'error'|'unknown',
//              listeners?: [{ pid?, address?, port? }], error? },
//     bundle?: { root?, exists?, entries?: [{ role, path?, exists?, readable?,
//                bytes?, sha256? }], info?: { bundleId?, executableName?, iconFile? },
//                config?: { exists?, readable?, values?: { SHALL_ROOT?, SHALL_NODE_BIN?,
//                SHALL_PORT? } } },
//     endpoint?: { url?, reachable?, httpStatus?, redirected?, contentType?,
//                  body?, dataProfile?: { id?, dataDir? } },
//     database?: { path?, exists?, readable?, integrity?, readiness?: { ready?, migrations? } },
//     startup?: { platform?, loginItem?: { status?, enabled?, registered? },
//                 items?: [{ id?, kind?, enabled?, stale? }], signInVerified? },
//     recovery?: { crashes?: [{ at }|string], state?, attempts?, maxAttempts?,
//                  lastRecovery?: { result? } },
//     instances?: { runtimes?: [{ pid, alive?, isRuntimeCommand?, verified?,
//                                repoRoot?, profileId?, port? }],
//                   schedulers?: [{ runtimePid?, active?, started?,
//                                   authoritative? }] },
//   },
// }
//
// All observations are optional: anything absent (or malformed at a nested
// level) makes the affected check "untested" instead of failing or guessing.

export const RUNTIME_DIAGNOSTICS_SCHEMA_VERSION = 1;
export const RUNTIME_DIAGNOSTICS_KIND = 'shall.runtime-diagnostics';

export const CHECK_STATUSES = Object.freeze(['pass', 'warn', 'fail', 'untested']);
export const OVERALL_STATUSES = Object.freeze(['ready', 'needs_attention', 'untested']);
export const OVERALL_LABELS = Object.freeze({
  ready: 'Ready',
  needs_attention: 'Needs attention',
  untested: 'Untested',
});

export const CHECK_IDS = Object.freeze([
  'runtime_ownership',
  'runtime_version',
  'node_dependencies',
  'port',
  'bundle',
  'endpoint_identity',
  'database',
  'startup_login',
  'crash_recovery',
  'single_runtime_scheduler',
]);

export const CHECK_TITLES = Object.freeze({
  runtime_ownership: 'Runtime ownership and profile identity',
  runtime_version: 'Runtime version',
  node_dependencies: 'Node.js and dependencies',
  port: 'Port availability and conflicts',
  bundle: 'Bundle resources, icon and config',
  endpoint_identity: 'Endpoint identity and health',
  database: 'Database readiness',
  startup_login: 'Startup items and login registration',
  crash_recovery: 'Crash loops and recovery state',
  single_runtime_scheduler: 'Single runtime and scheduler',
});

export const MIN_NODE_VERSION = '22.5.0';
export const DEFAULT_RECOVERY_WINDOW_MS = 5 * 60 * 1000;
export const DEFAULT_CRASH_THRESHOLD = 3;

export const RUNTIME_DIAGNOSTICS_LIMITS = Object.freeze([
  'Read-only: this report evaluates a caller-provided snapshot. It performs no live probes, filesystem reads, network requests, process signals or repairs.',
  'Identity: an HTTP 200 is never proof by itself. Loopback URL, JSON health shape, app name, version, status, data profile, PID ownership and profile identity are checked separately.',
  'Privacy: only whitelisted, bounded facts are copied into the report. Raw HTTP bodies, command lines, environment variables, logs, prompts, repository contents and secrets never are.',
  'Launch at Login: the check reports observed registration only. An actual post-sign-in launch is a separate manual verification and is never inferred here.',
  'Scope: results reflect the snapshot captured at the reported time. Missing, malformed or unreadable observations are Untested, never a guessed Ready.',
]);

const MAX_REPORT_BYTES = 64 * 1024;
const MAX_SNAPSHOT_ERRORS = 20;
const MAX_TEXT = 500;
const MAX_PATH_LENGTH = 2048;
const PATH_CONTROL = /[\u0000-\u001f\u007f]/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const FORBIDDEN_REPORT_KEYS = new Set([
  'body', 'rawbody', 'token', 'secret', 'password', 'passphrase', 'prompt', 'prompts',
  'content', 'contents', 'env', 'environment', 'command', 'argv', 'headers', 'cookie',
  'cookies', 'authorization', 'logs', 'log', 'apikey', 'api_key',
]);

export class RuntimeDiagnosticsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RuntimeDiagnosticsError';
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Small value helpers (no I/O, no ambient state)
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInt(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

function nonNegativeInt(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function toPort(value) {
  if (Number.isInteger(value) && value >= 1 && value <= 65535) return value;
  if (typeof value === 'string' && /^\d{1,5}$/.test(value.trim())) {
    const n = Number(value.trim());
    if (n >= 1 && n <= 65535) return n;
  }
  return null;
}

function parseIsoTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64 || !ISO_TIMESTAMP.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function safeLabel(value, max = 80) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || !/^[A-Za-z0-9@][A-Za-z0-9@._:/-]*$/.test(trimmed)) return null;
  return trimmed;
}

function safeHost(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64 || !/^[A-Za-z0-9.:\-[\]]+$/.test(trimmed)) return null;
  return trimmed;
}

function boundText(value, max = MAX_TEXT) {
  return String(value).slice(0, max);
}

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const m = /^v?(\d{1,4})\.(\d{1,4})(?:\.(\d{1,4}))?(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]{1,40})?$/.exec(value.trim());
  if (!m) return null;
  const major = Number(m[1]); const minor = Number(m[2]); const patch = Number(m[3] ?? '0');
  return {
    canonical: `${major}.${minor}.${patch}${m[4] ? `-${m[4]}` : ''}`,
    major, minor, patch, prerelease: m[4] ?? null,
  };
}

function compareVersions(a, b) {
  for (const part of ['major', 'minor', 'patch']) {
    if (a[part] !== b[part]) return a[part] < b[part] ? -1 : 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : a.prerelease > b.prerelease ? 1 : 0;
}

function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1') return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(h)) return false;
  return h.split('.').every((part) => Number(part) <= 255);
}

function isLoopbackAddress(address) {
  if (typeof address !== 'string') return true; // not reported: nothing to flag
  const a = address.trim().replace(/^\[|\]$/g, '');
  if (a === 'localhost' || a === '::1') return true;
  if (/^::ffff:127(?:\.\d{1,3}){3}$/i.test(a)) return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(a)) return false;
  return a.split('.').every((part) => Number(part) <= 255);
}

// ---------------------------------------------------------------------------
// Path handling: spaces/Unicode are valid; absolute and canonicalized for
// comparison. NFC normalization makes macOS NFD/NFC spellings compare equal.
// ---------------------------------------------------------------------------

function makePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) return null;
  if (PATH_CONTROL.test(value)) return null;
  const nfc = value.normalize('NFC');
  const windows = /^[A-Za-z]:[\\/]/.test(nfc) || nfc.startsWith('\\\\');
  if (windows) {
    if (nfc.startsWith('\\\\')) {
      const rest = nfc.slice(2).split(/[\\/]+/).filter(Boolean);
      if (rest.length < 2) return null;
      const server = rest.shift(); const share = rest.shift();
      const stack = [];
      for (const seg of rest) {
        if (!seg || seg === '.') continue;
        if (seg === '..') { if (!stack.length) return null; stack.pop(); continue; }
        stack.push(seg);
      }
      const display = `\\\\${server}\\${share}${stack.length ? `\\${stack.join('\\')}` : ''}`;
      return { key: display.toLowerCase(), display, kind: 'windows' };
    }
    const drive = nfc.slice(0, 2).toLowerCase();
    const stack = [];
    for (const seg of nfc.slice(2).split(/[\\/]+/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (!stack.length) return null; stack.pop(); continue; }
      stack.push(seg);
    }
    const display = `${drive}${stack.length ? `\\${stack.join('\\')}` : '\\'}`;
    return { key: display.toLowerCase(), display, kind: 'windows' };
  }
  if (!nfc.startsWith('/')) return null;
  const stack = [];
  for (const seg of nfc.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!stack.length) return null; stack.pop(); continue; }
    stack.push(seg);
  }
  const display = `/${stack.join('/')}`;
  return { key: display, display, kind: 'posix' };
}

/** Resolve a relative child inside base; returns null for escapes/invalid paths. */
function resolveChildPath(base, relative) {
  if (!base || typeof relative !== 'string' || relative.length === 0 || relative.length > MAX_PATH_LENGTH) return null;
  if (PATH_CONTROL.test(relative)) return null;
  if (relative.startsWith('/') || /^[A-Za-z]:[\\/]/.test(relative) || relative.startsWith('\\\\')) return null;
  const sep = base.kind === 'windows' ? '\\' : '/';
  const relativeText = base.kind === 'windows' ? relative.replace(/\//g, '\\') : relative;
  const child = makePath(`${base.display}${sep}${relativeText}`);
  if (!child || child.key === base.key) return null;
  const prefix = base.key === '/' ? '/' : `${base.key}${base.kind === 'windows' ? '\\' : '/'}`;
  if (!child.key.startsWith(prefix)) return null;
  return child;
}

function expectedEntryPath(expected, repoPath) {
  if (typeof expected.entry === 'string' && expected.entry.length > 0) {
    if (expected.entry.startsWith('/') || /^[A-Za-z]:[\\/]/.test(expected.entry)) return makePath(expected.entry);
    return repoPath ? resolveChildPath(repoPath, expected.entry) : null;
  }
  return repoPath ? resolveChildPath(repoPath, 'apps/local-runtime/src/server.js') : null;
}

function basenameText(value) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFC').replace(/[\\/]+$/, '');
  const idx = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  const base = (idx === -1 ? text : text.slice(idx + 1)).trim();
  return base || null;
}

// ---------------------------------------------------------------------------
// Process command ownership (pure equivalent of the CLI's command check)
// ---------------------------------------------------------------------------

function tokenizeCommand(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 8192) return null;
  const tokens = [];
  let current = ''; let started = false; let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === quote) { quote = null; continue; }
      if (quote === '"' && ch === '\\' && i + 1 < text.length) { current += text[i + 1]; i += 1; continue; }
      current += ch; continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (ch === '\\' && i + 1 < text.length) { current += text[i + 1]; i += 1; started = true; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (started) { tokens.push(current); current = ''; started = false; }
      continue;
    }
    current += ch; started = true;
  }
  if (quote !== null) return null;
  if (started) tokens.push(current);
  return tokens.length ? tokens : null;
}

function nodeLikeExecutable(token) {
  if (typeof token !== 'string' || !token) return false;
  const idx = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'));
  const base = (idx === -1 ? token : token.slice(idx + 1)).toLowerCase();
  return base === 'node' || base === 'nodejs' || base === 'node.exe';
}

/**
 * Returns true/false when a command can be checked, null when it cannot be
 * read. A command is owned only when a node-like executable runs the expected
 * server entry as its first positional argument (options before it allowed).
 */
function commandOwnsEntry(processObs, expectedEntry) {
  if (!expectedEntry || !isPlainObject(processObs)) return null;
  let tokens = null;
  if (Array.isArray(processObs.argv) && processObs.argv.every((part) => typeof part === 'string')) {
    tokens = processObs.argv.length ? [...processObs.argv] : null;
  } else if (typeof processObs.command === 'string' && processObs.command.length > 0) {
    tokens = tokenizeCommand(processObs.command);
  }
  if (!tokens || !nodeLikeExecutable(tokens[0])) return tokens ? false : null;
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.length > 1 && token.startsWith('-')) continue;
    const candidate = makePath(token);
    return candidate !== null && candidate.key === expectedEntry.key;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Static safe remediation (manual, non-destructive; no snapshot text spliced)
// ---------------------------------------------------------------------------

const REMEDIATION_GROUPS = [
  {
    code: 'start-managed-runtime',
    summary: 'Start or verify the one managed runtime for this profile.',
    steps: [
      'Run `node scripts/shall.mjs status --json` to confirm whether the runtime is running and healthy; this is read-only.',
      'If it is not running, start it once with `node scripts/shall.mjs start` or reopen the installed Shall app from its icon.',
      'Re-run Diagnose Shall after health is ok; do not start a second runtime or kill processes by PID.',
    ],
    issues: ['runtime-not-running', 'not-listening', 'endpoint-unreachable'],
  },
  {
    code: 'verify-ownership',
    summary: 'Verify runtime ownership with the operations CLI; never kill or adopt a process by PID alone.',
    steps: [
      'Run `node scripts/shall.mjs status --json` and read its ownership result: PID metadata, live command line and health identity.',
      'If metadata is stale or invalid, run `node scripts/shall.mjs stop` (it removes metadata only for a confirmed dead PID) and start once from the installed app or `node scripts/shall.mjs start`.',
      'If the checkout, entry or host is unexpected, reopen the app for the intended profile; do not edit PID metadata by hand.',
    ],
    issues: [
      'metadata-invalid', 'metadata-path-invalid', 'metadata-unobserved', 'stale-pid', 'pid-mismatch',
      'command-mismatch', 'command-unobserved', 'process-unobserved', 'checkout-mismatch', 'entry-mismatch',
      'non-loopback-host', 'repo-expectation-invalid', 'entry-expectation-invalid', 'runtime-unobserved',
    ],
  },
  {
    code: 'wait-for-startup',
    summary: 'Wait for the runtime to finish starting, then diagnose again.',
    steps: [
      'Run `node scripts/shall.mjs status --json` and wait until it reports running and healthy.',
      'Re-run Diagnose Shall; do not start another runtime while this one is starting.',
    ],
    issues: ['runtime-starting'],
  },
  {
    code: 'stop-unmanaged-runtime',
    summary: 'A runtime is alive without verifiable CLI metadata; do not trust or duplicate it.',
    steps: [
      'Quit that instance from its own menu or app window; diagnostics does not signal processes.',
      'Launch the installed Shall app once (or run `node scripts/shall.mjs start`) so the managed runtime owns the profile.',
      'Re-run diagnostics only after the managed runtime is the single live runtime.',
    ],
    issues: ['unmanaged-runtime'],
  },
  {
    code: 'align-profile',
    summary: 'Make the active profile identity (id, loopback host, port, data directory) match the intended profile.',
    steps: [
      'Select the intended runtime profile in the app, or pass its expected id, loopback host, port and data directory to the collector.',
      'If a profile value was edited, restart the runtime from the installed app so metadata and endpoint pick it up.',
      'Never repoint a profile at another data directory while work is running; preserve existing data.',
    ],
    issues: [
      'profile-unobserved', 'profile-expectation-missing', 'profile-incomplete', 'profile-id-mismatch',
      'profile-host-mismatch', 'profile-port-mismatch', 'profile-data-dir-mismatch',
      'profile-state-dir-mismatch', 'port-drift', 'data-expectation-invalid', 'state-expectation-invalid',
    ],
  },
  {
    code: 'wait-for-lock',
    summary: 'Another shall operation holds the lock; wait for it to finish.',
    steps: [
      'Wait for the active shall command to finish; do not delete its lock file.',
      'Run `node scripts/shall.mjs status --json` to confirm it completed, then re-run diagnostics.',
    ],
    issues: ['lock-busy'],
  },
  {
    code: 'clear-stale-lock',
    summary: 'A stale operations lock should be cleared by the CLI, not by hand.',
    steps: [
      'Re-run the operation; the operations CLI removes a lock whose owning process is confirmed dead.',
      'If a lock remains while no shall command is running, run `node scripts/shall.mjs status --json` and then stop/start via the CLI.',
    ],
    issues: ['stale-lock', 'lock-unobserved'],
  },
  {
    code: 'resolve-port-conflict',
    summary: 'Resolve the port conflict without killing unrelated processes.',
    steps: [
      'Inspect the holder with `lsof -nP -iTCP:<port> -sTCP:LISTEN`; do not kill a process you do not own.',
      'Point Shall at another free loopback port in its profile, or close the unrelated application.',
      'Restart only the managed runtime from the installed app (or `node scripts/shall.mjs restart --port <port>`), then re-run diagnostics.',
    ],
    issues: ['port-conflict', 'port-holder-unknown', 'port-in-use-unidentified', 'non-loopback-listener', 'non-loopback-port-host'],
  },
  {
    code: 'fix-port-permission',
    summary: 'The configured port cannot be used safely.',
    steps: [
      'Choose a non-privileged loopback port (1024 or above) in the profile, or free the port you own.',
      'Restart the managed runtime from the installed app, then re-run diagnostics.',
    ],
    issues: ['port-permission', 'port-error'],
  },
  {
    code: 'collect-port-state',
    summary: 'Port availability for the active profile was not fully observed.',
    steps: [
      'Re-collect the port observation for the active profile loopback host and port.',
      'Start or stop the runtime only through the installed app or the operations CLI, then re-run diagnostics.',
    ],
    issues: ['port-unobserved', 'port-expectation-missing'],
  },
  {
    code: 'match-runtime-version',
    summary: 'Make the running runtime match the version installed for this profile.',
    steps: [
      'Quit every running Shall instance from the menu bar, then reopen the installed app once.',
      'Confirm the expected version comes from the installed package metadata; do not claim version readiness from a stale process.',
      'Re-run diagnostics; if it persists, reinstall the staged bundle.',
    ],
    issues: ['version-mismatch', 'package-version-mismatch', 'version-invalid', 'version-expectation-missing'],
  },
  {
    code: 'collect-version',
    summary: 'The runtime version was not observed.',
    steps: [
      'Re-collect the health endpoint version and the installed package version for this profile.',
      'Re-run diagnostics; missing observations stay Untested rather than passing.',
    ],
    issues: ['version-unobserved', 'runtime-version-unobserved'],
  },
  {
    code: 'upgrade-node',
    summary: 'Use a supported Node.js version for the runtime.',
    steps: [
      'Install Node.js 22.5.0 or newer from the official installer or a version manager, and point SHALL_NODE_BIN at it.',
      'Confirm `node --version`, reopen the installed app, then re-run diagnostics.',
    ],
    issues: ['node-too-old', 'node-version-invalid', 'node-expectation-invalid', 'node-unobserved'],
  },
  {
    code: 'restore-dependencies',
    summary: 'Restore the workspace dependencies from the checkout lockfile.',
    steps: [
      'From the checkout run `npm install` (workspace install only), then restart the runtime from the installed app.',
      'Do not hand-edit package-lock.json; confirm installed versions match the expected dependencies.',
      'Re-run diagnostics.',
    ],
    issues: [
      'dependency-missing', 'dependency-version-invalid', 'dependency-version-mismatch',
      'dependencies-unobserved', 'dependency-expectation-invalid',
    ],
  },
  {
    code: 'recollect-bundle',
    summary: 'Collect the installed bundle facts; a source checkout cannot prove bundle readiness.',
    steps: [
      'Run diagnostics from the installed app bundle and collect its resources, icon, identity and runtime-config.',
      'Expectations for the bundle root and required entries must be supplied by the collector; missing facts stay Untested.',
    ],
    issues: [
      'bundle-expectation-missing', 'bundle-unobserved', 'bundle-entries-unobserved', 'bundle-info-unobserved',
      'bundle-size-unobserved', 'bundle-hash-unobserved', 'icon-not-declared', 'bundle-expectation-invalid',
    ],
  },
  {
    code: 'repair-bundle',
    summary: 'Reinstall the staged app bundle after preserving profile data.',
    steps: [
      'Preserve the profile data directory and any existing backup, then reinstall the staged bundle with the repository installer; do not hand-edit bundle resources.',
      'If runtime-config points at another checkout or port, reinstall with the intended profile or update the config deliberately.',
      'Restart from the installed app and re-run diagnostics.',
    ],
    issues: [
      'bundle-missing', 'bundle-root-mismatch', 'bundle-entry-missing', 'bundle-entry-path-mismatch',
      'bundle-entry-unreadable', 'bundle-entry-empty', 'bundle-entry-too-small', 'bundle-entry-modified',
      'bundle-identity-mismatch', 'icon-invalid', 'icon-reference-mismatch', 'config-missing',
      'config-unreadable', 'config-root-mismatch', 'config-port-mismatch', 'config-node-bin-invalid',
      'config-node-bin-mismatch', 'config-unobserved', 'config-root-unreported', 'config-port-unreported',
      'config-node-bin-unreported',
    ],
  },
  {
    code: 'fix-invalid-path',
    summary: 'Correct the configured path; absolute paths with spaces and Unicode are supported.',
    steps: [
      'Use an absolute, control-character-free path for the bundle, entry or profile location; keep relative bundle entries inside the bundle root.',
      'Do not strip spaces or Unicode from valid paths; fix the value instead.',
      'Restart from the installed app and re-run diagnostics.',
    ],
    issues: ['invalid-path'],
  },
  {
    code: 'verify-endpoint-identity',
    summary: 'Do not trust an HTTP 200 alone; verify the endpoint is Shall and matches this profile.',
    steps: [
      'Use the loopback `/api/v1/health` URL for this profile and verify app, version, status and data profile, not just the HTTP status.',
      'If the responder is foreign, redirected or unhealthy, find its listener (`lsof -nP -iTCP:<port> -sTCP:LISTEN`), leave processes you do not own alone, and choose another loopback port in the profile.',
      'Restart the managed runtime from the installed app, then re-run diagnostics.',
    ],
    issues: [
      'invalid-url', 'endpoint-unobserved', 'endpoint-url-unobserved', 'endpoint-port-mismatch', 'endpoint-path-unexpected',
      'endpoint-redirect', 'endpoint-status-unobserved', 'endpoint-http-error', 'foreign-service',
      'endpoint-unhealthy', 'endpoint-version-missing', 'endpoint-version-mismatch',
      'endpoint-version-unchecked',
    ],
  },
  {
    code: 'verify-endpoint-profile',
    summary: 'Prove the endpoint serves this profile; an identity match without a data profile is partial.',
    steps: [
      'Reopen the app for the intended profile so the endpoint and runtime share the same data directory.',
      'If this runtime build does not report a data profile on the health endpoint, treat endpoint identity as partial and rely on CLI ownership checks.',
      'Never change data directories while work is running; re-run diagnostics after a clean restart.',
    ],
    issues: ['endpoint-profile-mismatch', 'endpoint-profile-unreported', 'endpoint-profile-incomplete'],
  },
  {
    code: 'recover-database',
    summary: 'Stop new work and protect the database before any recovery.',
    steps: [
      'Stop new work; do not delete, recreate or replace the database over existing data.',
      'Confirm the profile data directory and database path; restore the newest verified backup with the repository recovery procedure.',
      'Re-run diagnostics after the database opens and SQLite integrity_check reports ok.',
    ],
    issues: [
      'database-missing', 'database-unreadable', 'database-integrity', 'database-path-mismatch',
      'database-path-unobserved', 'database-path-invalid', 'database-unobserved',
    ],
  },
  {
    code: 'finish-database-migrations',
    summary: 'Let the runtime finish its migrations; do not create tables by hand.',
    steps: [
      'Start the runtime once from the installed app so pending migrations can apply; watch startup rather than editing schema_migrations.',
      'If readiness stays false or required migrations stay missing, restore a verified backup and report the migration log.',
      'Re-run diagnostics after readiness reports true.',
    ],
    issues: [
      'database-not-ready', 'database-migrations-missing', 'database-migrations-unobserved',
      'database-readiness-unobserved',
    ],
  },
  {
    code: 'align-login-item',
    summary: 'Make Launch at Login registration match the in-app preference, then verify with a real sign-in.',
    steps: [
      'Open System Settings → General → Login Items and enable, disable or approve Shall Control Center to match the Startup & Background preference.',
      'Registration status alone does not prove login launch; sign out and back in once to verify it.',
    ],
    issues: ['login-item-mismatch', 'login-item-approval', 'startup-preference-invalid'],
  },
  {
    code: 'cleanup-startup-items',
    summary: 'Keep one login-item registration and remove stale or unexpected startup entries.',
    steps: [
      'Open System Settings → General → Login Items and remove duplicate or stale entries, keeping one entry for the installed app.',
      'Enable any required entry in the app Startup & Background settings, then confirm after a real sign-in.',
    ],
    issues: [
      'duplicate-login-items', 'stale-startup-item', 'unexpected-startup-item', 'startup-item-missing',
    ],
  },
  {
    code: 'collect-startup-status',
    summary: 'Login-item registration can only be confirmed on macOS with a real observation.',
    steps: [
      'Collect the actual macOS login-item registration status (not an assumption) and re-run diagnostics.',
      'Actual post-sign-in launch remains a separate manual verification until observed.',
    ],
    issues: [
      'startup-unobserved', 'platform-unobserved', 'platform-unsupported', 'login-item-unobserved',
      'login-item-unknown', 'startup-items-unobserved',
    ],
  },
  {
    code: 'stabilize-recovery',
    summary: 'Do not loop-restart the runtime; understand the crash before starting again.',
    steps: [
      'Inspect the redacted crash reason in the app diagnostics or logs; fix or roll back the last change first.',
      'Keep automatic recovery paused until the cause is understood; start once from the installed app and re-run diagnostics.',
      'If recovery attempts are exhausted, use an explicit recovery action or backup restore instead of restart loops.',
    ],
    issues: [
      'crash-loop', 'recent-crashes', 'recovery-in-progress', 'recovery-failed', 'recovery-state-unknown',
      'recovery-state-unobserved', 'recovery-exhausted', 'last-recovery-failed', 'recovery-disabled',
      'crash-history-invalid', 'crash-history-unobserved', 'recovery-unobserved',
    ],
  },
  {
    code: 'remove-duplicate-runtime',
    summary: 'Keep exactly one authoritative runtime for this profile; do not kill PIDs blindly.',
    steps: [
      'Quit extra Shall windows or runtimes (including old checkouts) from their own menu; keep only the installed app runtime.',
      'Run `node scripts/shall.mjs status --json` to confirm metadata matches the single live runtime.',
      'Re-run diagnostics; if a duplicate persists, quit all Shall apps and reopen the installed app once.',
    ],
    issues: ['duplicate-runtime', 'runtime-pid-mismatch'],
  },
  {
    code: 'remove-duplicate-scheduler',
    summary: 'Let the single runtime start exactly one authoritative scheduler.',
    steps: [
      'Quit all Shall runtimes, then reopen the installed app once so its runtime starts one scheduler.',
      'Confirm background work is enabled in Settings → General → Startup & Background and that the scheduler reports the verified runtime PID.',
      'Do not start a second task engine or edit scheduler state by hand; re-run diagnostics afterwards.',
    ],
    issues: [
      'instances-unobserved', 'runtime-inventory-unobserved', 'runtime-inventory-empty', 'scheduler-inventory-unobserved',
      'no-active-scheduler', 'duplicate-schedulers', 'non-authoritative-scheduler', 'scheduler-owner-unknown',
      'scheduler-runtime-mismatch', 'runtime-pid-unobserved',
    ],
  },
];

const FALLBACK_REMEDIATION = Object.freeze({
  code: 'review-diagnostics',
  summary: 'Review this check, re-collect the snapshot and re-run Diagnose Shall.',
  steps: Object.freeze([
    'Read the check summary and collect any missing observations.',
    'If the problem persists, resolve it manually using the repository recovery guide; nothing is repaired automatically.',
  ]),
});

const REMEDIATION_BY_CODE = new Map();
for (const group of REMEDIATION_GROUPS) {
  const template = Object.freeze({
    code: group.code,
    summary: group.summary,
    steps: Object.freeze([...group.steps]),
  });
  for (const issueCode of group.issues) REMEDIATION_BY_CODE.set(issueCode, template);
}

function buildRemediation(issue) {
  const template = REMEDIATION_BY_CODE.get(issue.code) ?? FALLBACK_REMEDIATION;
  return {
    code: template.code,
    summary: template.summary,
    steps: [...template.steps],
    automatic: false,
    forIssue: issue.code,
  };
}

// ---------------------------------------------------------------------------
// Check assembly
// ---------------------------------------------------------------------------

function finishCheck(id, issues, details, passSummary) {
  const rank = { fail: 3, warn: 2, unknown: 1 };
  let worst = null;
  for (const issue of issues) {
    if (worst === null || rank[issue.severity] > rank[worst.severity]) worst = issue;
  }
  const status = worst === null ? 'pass'
    : worst.severity === 'fail' ? 'fail'
      : worst.severity === 'warn' ? 'warn'
        : 'untested';
  const reportDetails = { ...details };
  if (issues.length > 0) reportDetails.codes = issues.map((issue) => issue.code);
  return {
    id,
    title: CHECK_TITLES[id],
    status,
    summary: boundText(worst === null ? passSummary : worst.message, MAX_TEXT),
    details: reportDetails,
    remediation: status === 'pass' ? null : buildRemediation(worst),
  };
}

function issueSink() {
  const issues = [];
  return {
    issues,
    fail(code, message) { issues.push({ severity: 'fail', code, message }); },
    warn(code, message) { issues.push({ severity: 'warn', code, message }); },
    unknown(code, message) { issues.push({ severity: 'unknown', code, message }); },
  };
}

// ---------------------------------------------------------------------------
// 1. Runtime ownership, PID/lock freshness and profile identity
// ---------------------------------------------------------------------------

function checkRuntimeOwnership(facts) {
  const { observed, expected, expectRunning } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const details = {
    expectRunning,
    metadataState: 'unavailable',
    metadataPid: null,
    entryMatches: null,
    processAlive: null,
    commandOwned: null,
    profileMatches: null,
    repoRootMatches: null,
    dataDirMatches: null,
    lockExists: false,
    lockStale: false,
    lockBusy: false,
  };
  const runtime = isPlainObject(observed.runtime) ? observed.runtime : null;
  if (!runtime) {
    unknown('runtime-unobserved', 'Runtime ownership facts were not collected.');
    return finishCheck('runtime_ownership', issues, details, '');
  }
  const expectedRepo = makePath(expected.repoRoot);
  const expectedEntry = expectedEntryPath(expected, expectedRepo);
  const expectedProfile = isPlainObject(expected.profile) ? expected.profile : null;
  const expectedProfilePort = expectedProfile ? toPort(expectedProfile.port) : null;
  let metadataState = 'unavailable';
  let metadataPid = null;

  const meta = isPlainObject(runtime.metadata) ? runtime.metadata : null;
  if (!meta) {
    unknown('metadata-unobserved', 'Runtime PID metadata was not collected.');
  } else if (meta.exists === false) {
    metadataState = 'missing';
    if (expectRunning) fail('runtime-not-running', 'No managed runtime metadata exists; the runtime is not running under the operations CLI.');
  } else if (meta.exists !== true) {
    unknown('metadata-unobserved', 'Runtime PID metadata presence was not reported.');
  } else if (meta.valid === false) {
    metadataState = 'invalid';
    fail('metadata-invalid', 'The runtime PID metadata is invalid and cannot prove runtime ownership.');
  } else {
    metadataPid = positiveInt(meta.pid);
    const state = meta.state === 'running' || meta.state === 'starting' ? meta.state : null;
    if (metadataPid === null || state === null) {
      metadataState = 'invalid';
      fail('metadata-invalid', 'The runtime PID metadata is missing its process id or state.');
    } else {
      metadataState = state;
      if (state === 'starting') warn('runtime-starting', 'The runtime is still starting; re-run diagnostics when startup completes.');
      const metaRepo = makePath(meta.repoRoot);
      if (expectedRepo === null) {
        fail('invalid-path', 'The expected checkout path is missing or not a valid absolute path.');
      } else if (metaRepo === null) {
        fail('metadata-invalid', 'The runtime metadata does not contain a valid absolute checkout path.');
      } else if (metaRepo.key !== expectedRepo.key) {
        details.repoRootMatches = false;
        fail('checkout-mismatch', 'The runtime metadata points at a different checkout than this profile expects.');
      } else {
        details.repoRootMatches = true;
      }
      const metaEntry = makePath(meta.entry);
      if (expectedEntry === null) {
        if (expectedRepo !== null) fail('invalid-path', 'The expected local-runtime entry path could not be derived from the expected checkout path.');
      } else if (metaEntry === null) {
        fail('metadata-invalid', 'The runtime metadata does not contain a valid absolute entry path.');
      } else if (metaEntry.key !== expectedEntry.key) {
        details.entryMatches = false;
        fail('entry-mismatch', "The runtime metadata entry is not this checkout's local-runtime server.");
      } else {
        details.entryMatches = true;
      }
      const metaHost = safeHost(meta.host);
      if (metaHost === null) fail('metadata-invalid', 'The runtime metadata does not report a valid host.');
      else if (!isLoopbackHost(metaHost)) fail('non-loopback-host', 'The runtime metadata host is not a loopback address.');
      const metaPort = toPort(meta.port);
      if (metaPort === null) fail('metadata-invalid', 'The runtime metadata does not report a valid bound port.');
      else if (expectedProfilePort !== null && metaPort !== expectedProfilePort) {
        warn('port-drift', `The runtime metadata reports port ${metaPort}, not the configured profile port ${expectedProfilePort}.`);
      }
    }
  }
  details.metadataState = metadataState;
  details.metadataPid = metadataPid;

  const proc = isPlainObject(runtime.process) ? runtime.process : null;
  if (!proc) {
    if (metadataPid !== null || (expectRunning && metadataState !== 'missing')) {
      unknown('process-unobserved', 'The live runtime process was not observed; ownership cannot be verified.');
    }
  } else {
    const procPid = positiveInt(proc.pid);
    if (typeof proc.alive === 'boolean') details.processAlive = proc.alive;
    if (details.processAlive === false) {
      fail('stale-pid', `Process ${metadataPid ?? procPid ?? 'unknown'} from runtime metadata is not alive; the PID file is stale.`);
    } else if (details.processAlive === null) {
      unknown('process-unobserved', 'Liveness of the runtime process was not observed.');
    }
    if (procPid === null) unknown('process-unobserved', 'The observed runtime process id is missing or invalid.');
    else if (metadataPid !== null && procPid !== metadataPid) fail('pid-mismatch', 'The observed process does not match the PID recorded in runtime metadata.');
    const derived = commandOwnsEntry(proc, expectedEntry);
    let owned = derived;
    if (owned === null && typeof proc.commandMatches === 'boolean') owned = proc.commandMatches;
    details.commandOwned = owned;
    if (owned === false) fail('command-mismatch', "The live process command does not match this checkout's local-runtime entry; ownership is not verified.");
    else if (owned === null) unknown('command-unobserved', 'The live process command line was not collected; ownership cannot be verified.');
    if (metadataState === 'missing' && details.processAlive === true) {
      fail('unmanaged-runtime', 'A runtime process is alive but no managed PID metadata exists for this profile.');
    }
  }

  const profile = isPlainObject(runtime.profile) ? runtime.profile : null;
  if (!profile) {
    unknown('profile-unobserved', 'The active runtime profile was not collected.');
  } else if (!expectedProfile) {
    unknown('profile-expectation-missing', 'Expected profile identity (id, loopback host, port) was not provided.');
  } else {
    let profileOk = true;
    const miss = () => { if (profileOk !== false) profileOk = null; };
    const expId = safeLabel(expectedProfile.id);
    const obsId = safeLabel(profile.id);
    if (!expId) { unknown('profile-expectation-missing', 'The expected profile id is missing or invalid.'); miss(); }
    else if (!obsId) { unknown('profile-incomplete', 'The active runtime profile id is missing or invalid.'); miss(); }
    else if (obsId !== expId) { profileOk = false; fail('profile-id-mismatch', `The active runtime profile id is "${obsId}", not the expected "${expId}".`); }

    const expHost = safeHost(expectedProfile.host);
    const obsHost = safeHost(profile.host);
    if (!expHost) { unknown('profile-expectation-missing', 'The expected profile host is missing or invalid.'); miss(); }
    else if (!obsHost) { unknown('profile-incomplete', 'The active runtime profile host is missing or invalid.'); miss(); }
    else if (!isLoopbackHost(obsHost)) { profileOk = false; fail('non-loopback-host', 'The active runtime profile host is not a loopback address.'); }
    else if (obsHost.toLowerCase() !== expHost.toLowerCase()) { profileOk = false; fail('profile-host-mismatch', `The active profile host "${obsHost}" does not match the expected "${expHost}".`); }

    const expPort = toPort(expectedProfile.port);
    const obsPort = toPort(profile.port);
    if (expPort === null) { unknown('profile-expectation-missing', 'The expected profile port is missing or invalid.'); miss(); }
    else if (obsPort === null) { unknown('profile-incomplete', 'The active runtime profile port is missing or invalid.'); miss(); }
    else if (obsPort !== expPort) { profileOk = false; fail('profile-port-mismatch', `The active runtime profile port ${obsPort} does not match the expected port ${expPort}.`); }

    const expData = makePath(expected.dataDir);
    const obsData = makePath(profile.dataDir);
    if (expData === null) { fail('invalid-path', 'The expected data directory is missing or not a valid absolute path.'); miss(); }
    else if (obsData === null) { unknown('profile-incomplete', 'The active runtime profile data directory is missing or invalid.'); miss(); }
    else if (expData.key !== obsData.key) { profileOk = false; details.dataDirMatches = false; fail('profile-data-dir-mismatch', 'The active runtime profile uses a different data directory than expected.'); }
    else details.dataDirMatches = true;

    if (typeof expected.stateDir === 'string' && expected.stateDir !== '') {
      const expState = makePath(expected.stateDir);
      const obsState = makePath(profile.stateDir);
      if (expState === null) { fail('invalid-path', 'The expected state directory is not a valid absolute path.'); miss(); }
      else if (obsState === null) { unknown('profile-incomplete', 'The active runtime profile state directory is missing or invalid.'); miss(); }
      else if (expState.key !== obsState.key) { profileOk = false; fail('profile-state-dir-mismatch', 'The active runtime profile uses a different state directory than expected.'); }
    }
    details.profileMatches = profileOk;
  }

  const lock = isPlainObject(runtime.lock) ? runtime.lock : null;
  if (!lock) {
    unknown('lock-unobserved', 'Operations lock state was not collected.');
  } else if (lock.exists === false) {
    details.lockExists = false;
  } else if (lock.exists === true) {
    details.lockExists = true;
    const ownerPid = positiveInt(lock.ownerPid);
    const stale = lock.stale === true || lock.ownerAlive === false;
    const busy = lock.ownerAlive === true && !stale;
    if (stale) {
      details.lockStale = true;
      warn('stale-lock', `A stale operations lock remains${ownerPid ? ` (pid ${ownerPid})` : ''}; the next shall command removes it automatically.`);
    } else if (busy) {
      details.lockBusy = true;
      warn('lock-busy', `Another shall command holds the operations lock${ownerPid ? ` (pid ${ownerPid})` : ''}; wait for it to finish, then re-run diagnostics.`);
    } else {
      const createdAt = parseIsoTimestamp(lock.createdAt);
      if (createdAt !== null && facts.capturedAtMs - createdAt >= 5000) {
        details.lockStale = true;
        warn('stale-lock', `A stale operations lock remains${ownerPid ? ` (pid ${ownerPid})` : ''}; the next shall command removes it automatically.`);
      } else {
        unknown('lock-unobserved', 'The operations lock exists but its owner or age could not be determined; retry shortly.');
      }
    }
  } else {
    unknown('lock-unobserved', 'Operations lock presence was not reported.');
  }

  const passSummary = expectRunning || metadataState !== 'missing'
    ? 'Runtime ownership and profile identity match this checkout.'
    : 'No running runtime was expected; metadata and lock are clean for this profile.';
  return finishCheck('runtime_ownership', issues, details, passSummary);
}

// ---------------------------------------------------------------------------
// 2. Runtime version
// ---------------------------------------------------------------------------

function checkRuntimeVersion(facts) {
  const { observed, expected } = facts;
  const { issues, warn, unknown } = issueSink();
  const version = isPlainObject(observed.version) ? observed.version : null;
  const expectedVersion = parseVersion(expected.runtimeVersion);
  const observedRuntime = version ? parseVersion(version.runtime) : null;
  const observedPackage = version ? parseVersion(version.packageVersion) : null;
  const details = {
    expected: expectedVersion?.canonical ?? null,
    observedRuntime: observedRuntime?.canonical ?? null,
    observedPackage: observedPackage?.canonical ?? null,
    match: null,
  };
  if (!expectedVersion) {
    unknown('version-expectation-missing', 'The expected runtime version is missing or not a valid version.');
    return finishCheck('runtime_version', issues, details, '');
  }
  if (!version) {
    unknown('version-unobserved', 'The running runtime version was not collected.');
    return finishCheck('runtime_version', issues, details, '');
  }
  if ((version.runtime !== undefined && version.runtime !== null && !observedRuntime)
    || (version.packageVersion !== undefined && version.packageVersion !== null && !observedPackage)) {
    warn('version-invalid', 'An observed runtime version is not a valid version string.');
  }
  if (!observedRuntime && !observedPackage) {
    unknown('version-unobserved', 'The running runtime version was not collected.');
    return finishCheck('runtime_version', issues, details, '');
  }
  let match = true;
  if (observedRuntime && observedRuntime.canonical !== expectedVersion.canonical) {
    match = false;
    warn('version-mismatch', `The running runtime reports version ${observedRuntime.canonical}, but ${expectedVersion.canonical} is expected.`);
  }
  if (observedPackage && observedPackage.canonical !== expectedVersion.canonical) {
    match = false;
    warn('package-version-mismatch', `The installed package version is ${observedPackage.canonical}, but ${expectedVersion.canonical} is expected.`);
  }
  if (observedRuntime) {
    details.match = match;
  } else {
    match = false;
    unknown('runtime-version-unobserved', `The installed package version is ${observedPackage.canonical}, but the running runtime did not report its version.`);
  }
  return finishCheck('runtime_version', issues, details, `The running runtime reports the expected version ${expectedVersion.canonical}.`);
}

// ---------------------------------------------------------------------------
// 3. Node.js and dependencies
// ---------------------------------------------------------------------------

function checkNodeDependencies(facts) {
  const { observed, expected } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const expectedNode = isPlainObject(expected.node) ? expected.node : null;
  const minimum = parseVersion(expectedNode?.minimum ?? MIN_NODE_VERSION);
  const nodeObs = isPlainObject(observed.node) ? observed.node : null;
  const observedNode = nodeObs ? parseVersion(nodeObs.version) : null;
  const details = {
    node: {
      required: minimum?.canonical ?? null,
      observed: observedNode?.canonical ?? null,
      ok: null,
    },
    dependencies: { checked: 0, ok: 0, missing: [], mismatched: [] },
  };
  if (minimum === null) {
    unknown('node-expectation-invalid', 'The expected minimum Node.js version is missing or invalid.');
  } else if (!nodeObs) {
    unknown('node-unobserved', 'The Node.js version was not collected.');
  } else if (observedNode === null) {
    warn('node-version-invalid', 'The observed Node.js version is not a valid version string.');
  } else if (compareVersions(observedNode, minimum) < 0) {
    details.node.ok = false;
    fail('node-too-old', `Node.js ${observedNode.canonical} is older than the required ${minimum.canonical}.`);
  } else {
    details.node.ok = true;
  }

  const expectedDeps = Array.isArray(expected.dependencies) ? expected.dependencies : [];
  const parsedExpected = [];
  for (const dep of expectedDeps) {
    if (!isPlainObject(dep)) { unknown('dependency-expectation-invalid', 'A dependency expectation entry is malformed.'); continue; }
    const name = safeLabel(dep.name, 120);
    const parsed = parseVersion(dep.version);
    if (!name || !parsed) { unknown('dependency-expectation-invalid', 'A dependency expectation is missing a valid name or version.'); continue; }
    parsedExpected.push({ name, version: parsed });
  }
  if (parsedExpected.length > 0) {
    const observedDeps = Array.isArray(observed.dependencies) ? observed.dependencies : null;
    if (!observedDeps) {
      unknown('dependencies-unobserved', 'The installed dependency versions were not collected.');
    } else {
      for (const dep of parsedExpected) {
        details.dependencies.checked += 1;
        const found = observedDeps.find((entry) => isPlainObject(entry) && entry.name === dep.name);
        if (!found || found.present === false) {
          fail('dependency-missing', `Required dependency ${dep.name} is not installed.`);
          details.dependencies.missing.push(dep.name);
          continue;
        }
        const installed = parseVersion(found.version);
        if (installed === null) {
          unknown('dependency-version-invalid', `The installed version of ${dep.name} could not be read.`);
        } else if (installed.canonical !== dep.version.canonical) {
          warn('dependency-version-mismatch', `Dependency ${dep.name} is ${installed.canonical}, but ${dep.version.canonical} is expected.`);
          details.dependencies.mismatched.push(dep.name);
        } else {
          details.dependencies.ok += 1;
        }
      }
    }
  }
  const dependencySummary = parsedExpected.length > 0
    ? ` and ${details.dependencies.ok}/${parsedExpected.length} dependencies`
    : '';
  return finishCheck('node_dependencies', issues, details, `Node.js ${details.node.observed ?? minimum?.canonical ?? 'unknown'} meets the requirement${dependencySummary} match.`);
}

// ---------------------------------------------------------------------------
// 4. Port availability / conflicts
// ---------------------------------------------------------------------------

function checkPort(facts) {
  const { observed, expected, expectRunning } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const expectedProfile = isPlainObject(expected.profile) ? expected.profile : null;
  const configuredPort = expectedProfile ? toPort(expectedProfile.port) : null;
  const portObs = isPlainObject(observed.port) ? observed.port : null;
  const details = {
    host: null,
    port: null,
    configuredPort,
    availability: 'unknown',
    ownedByRuntime: null,
    conflict: false,
    listenerCount: 0,
  };
  if (!portObs) {
    unknown('port-unobserved', 'Port availability was not collected.');
    return finishCheck('port', issues, details, '');
  }
  if (configuredPort === null) unknown('port-expectation-missing', 'The expected profile port is missing or invalid.');
  const rawHost = typeof portObs.host === 'string' && portObs.host.trim() ? portObs.host.trim()
    : (typeof expectedProfile?.host === 'string' ? expectedProfile.host.trim() : null);
  const host = safeHost(rawHost);
  details.host = host;
  if (host === null) unknown('port-unobserved', 'The port observation did not report a valid host.');
  else if (!isLoopbackHost(host)) fail('non-loopback-port-host', 'The observed port host is not a loopback address.');
  const port = toPort(portObs.port) ?? (portObs.port === undefined || portObs.port === null ? configuredPort : null);
  details.port = port;
  if (port === null) {
    unknown('port-unobserved', 'The observed port number is missing or invalid.');
    return finishCheck('port', issues, details, '');
  }
  if (configuredPort !== null && port !== configuredPort) {
    warn('port-drift', `Diagnostics checked port ${port}, but the active profile is configured for ${configuredPort}.`);
  }
  const availability = typeof portObs.availability === 'string' ? portObs.availability : 'unknown';
  details.availability = ['available', 'in_use', 'denied', 'error'].includes(availability) ? availability : 'unknown';
  const listeners = Array.isArray(portObs.listeners)
    ? portObs.listeners.filter((entry) => {
      if (!isPlainObject(entry)) return false;
      const entryPort = toPort(entry.port);
      return entryPort === null || entryPort === port;
    })
    : [];
  details.listenerCount = listeners.length;
  const runtimePid = facts.runtimePid;

  if (availability === 'in_use') {
    const matching = runtimePid !== null && listeners.some((entry) => positiveInt(entry.pid) === runtimePid);
    if (matching) {
      details.ownedByRuntime = true;
      const nonLoopback = listeners.find((entry) => typeof entry.address === 'string' && !isLoopbackAddress(entry.address));
      if (nonLoopback) warn('non-loopback-listener', 'The runtime listener is bound to a non-loopback address.');
    } else {
      details.ownedByRuntime = false;
      details.conflict = true;
      const otherPid = listeners.map((entry) => positiveInt(entry.pid)).find((pid) => pid !== null) ?? null;
      if (listeners.length === 0) {
        fail('port-in-use-unidentified', `Port ${port} is in use, but no listener was identified.`);
      } else if (otherPid === null) {
        fail('port-holder-unknown', `Port ${port} is in use, but the listener's process could not be identified.`);
      } else if (runtimePid !== null) {
        fail('port-conflict', `Port ${port} is held by another process (pid ${otherPid}), not the managed runtime (pid ${runtimePid}).`);
      } else {
        fail('port-conflict', `Port ${port} is held by another process (pid ${otherPid}); no verified runtime owns it.`);
      }
    }
  } else if (availability === 'available') {
    details.ownedByRuntime = false;
    if (expectRunning) fail('not-listening', `Port ${port} is free; the managed runtime is expected to be listening.`);
  } else if (availability === 'denied') {
    fail('port-permission', `The process is not permitted to bind port ${port}.`);
  } else if (availability === 'error') {
    fail('port-error', `Port ${port} could not be checked (the observation reported an error).`);
  } else {
    unknown('port-unobserved', 'Port availability was not reported.');
  }
  const portError = typeof portObs.error === 'string' && portObs.error ? portObs.error : null;
  if (portError === 'EACCES' && availability !== 'denied') fail('port-permission', `The process is not permitted to bind port ${port}.`);
  const passSummary = details.ownedByRuntime === true
    ? `Port ${port} is in use by the verified runtime (pid ${runtimePid}).`
    : `Port ${port} is free and no runtime is expected.`;
  return finishCheck('port', issues, details, passSummary);
}

// ---------------------------------------------------------------------------
// 5. Bundle resources, icon and runtime-config
// ---------------------------------------------------------------------------

function checkBundle(facts) {
  const { observed, expected } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const details = {
    rootMatches: null,
    entriesChecked: 0,
    entriesMissing: [],
    entriesUnreadable: [],
    entriesModified: [],
    iconOk: null,
    identityMatches: null,
    configReadable: null,
    configRootMatches: null,
    configPortMatches: null,
    configNodeBinValid: null,
  };
  const expectedBundle = isPlainObject(expected.bundle) ? expected.bundle : null;
  if (!expectedBundle) {
    unknown('bundle-expectation-missing', 'No installed bundle expectations were provided; a source checkout cannot prove installed bundle resources.');
    return finishCheck('bundle', issues, details, '');
  }
  const expectedRoot = makePath(expectedBundle.root);
  if (expectedRoot === null) {
    fail('invalid-path', 'The expected bundle root is not a valid absolute path.');
    return finishCheck('bundle', issues, details, '');
  }
  const bundleObs = isPlainObject(observed.bundle) ? observed.bundle : null;
  if (!bundleObs) {
    unknown('bundle-unobserved', 'Installed bundle resources were not collected.');
    return finishCheck('bundle', issues, details, '');
  }
  if (bundleObs.exists === false) fail('bundle-missing', 'The expected app bundle does not exist at the inspected path.');
  else if (bundleObs.exists !== true) unknown('bundle-unobserved', 'Bundle presence was not reported.');
  const observedRoot = bundleObs.root === undefined || bundleObs.root === null ? null : makePath(bundleObs.root);
  if (bundleObs.root !== undefined && bundleObs.root !== null && observedRoot === null) {
    fail('invalid-path', 'The observed bundle root is not a valid absolute path.');
  } else if (observedRoot === null) {
    unknown('bundle-unobserved', 'The inspected bundle root was not reported.');
  } else if (observedRoot.key !== expectedRoot.key) {
    details.rootMatches = false;
    fail('bundle-root-mismatch', 'The inspected app bundle is not at the expected bundle path.');
  } else {
    details.rootMatches = true;
  }

  const observedEntries = Array.isArray(bundleObs.entries) ? bundleObs.entries.filter(isPlainObject) : null;
  const expectedEntries = Array.isArray(expectedBundle.entries) ? expectedBundle.entries : null;
  if (expectedEntries === null) unknown('bundle-expectation-invalid', 'Bundle required entries were not declared.');
  if (observedEntries === null) unknown('bundle-entries-unobserved', 'Bundle entry observations were not collected.');
  let expectedIconRelative = null;
  const mark = (list, value) => { if (!list.includes(value)) list.push(value); };
  if (expectedEntries && observedEntries) {
    const limit = Math.min(expectedEntries.length, 64);
    for (let i = 0; i < limit; i += 1) {
      const entry = expectedEntries[i];
      if (!isPlainObject(entry)) { unknown('bundle-expectation-invalid', 'A bundle expectation entry is malformed.'); continue; }
      const role = safeLabel(entry.role) ?? `entry-${i + 1}`;
      const resolved = resolveChildPath(expectedRoot, entry.path);
      if (resolved === null) {
        fail('invalid-path', `Bundle entry ${role} does not resolve to a path inside the expected bundle.`);
        continue;
      }
      details.entriesChecked += 1;
      if (role === 'icon') expectedIconRelative = typeof entry.path === 'string' ? entry.path : '';
      const match = observedEntries.find((candidate) => safeLabel(candidate.role) === role);
      if (!match) {
        fail('bundle-entry-missing', `Bundle entry ${role} was not found.`);
        mark(details.entriesMissing, role);
        continue;
      }
      const observedPath = match.path === undefined || match.path === null ? null : makePath(match.path);
      if (match.path !== undefined && match.path !== null && observedPath === null) {
        fail('invalid-path', `Bundle entry ${role} reports an invalid path.`);
        continue;
      }
      if (observedPath !== null && observedPath.key !== resolved.key) {
        fail('bundle-entry-path-mismatch', `Bundle entry ${role} is at a different path than expected.`);
        mark(details.entriesModified, role);
      }
      if (match.exists === false) {
        fail('bundle-entry-missing', `Bundle entry ${role} is missing.`);
        mark(details.entriesMissing, role);
        continue;
      }
      if (match.readable === false) {
        fail('bundle-entry-unreadable', `Bundle entry ${role} is not readable.`);
        mark(details.entriesUnreadable, role);
        continue;
      }
      const minBytes = nonNegativeInt(entry.minBytes);
      if (minBytes !== null) {
        const bytes = nonNegativeInt(match.bytes);
        if (bytes === null) unknown('bundle-size-unobserved', `The size of bundle entry ${role} was not collected.`);
        else if (bytes < minBytes) {
          fail('bundle-entry-too-small', `Bundle entry ${role} is smaller than the expected minimum size.`);
          mark(details.entriesModified, role);
        }
      } else if (match.bytes === 0) {
        fail('bundle-entry-empty', `Bundle entry ${role} is empty.`);
        mark(details.entriesModified, role);
      }
      if (typeof entry.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(entry.sha256)) {
        const expectedHash = entry.sha256.toLowerCase();
        const observedHash = typeof match.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(match.sha256) ? match.sha256.toLowerCase() : null;
        if (observedHash === null) unknown('bundle-hash-unobserved', `The content hash of bundle entry ${role} was not collected.`);
        else if (observedHash !== expectedHash) {
          fail('bundle-entry-modified', `Bundle entry ${role} does not match its expected content hash.`);
          mark(details.entriesModified, role);
        }
      }
    }
  }

  if (observedEntries) {
    const iconObs = observedEntries.find((entry) => safeLabel(entry.role) === 'icon');
    if (expectedIconRelative === null) {
      if (!iconObs) warn('icon-not-declared', 'No app icon entry was declared or observed in the bundle.');
      else if (iconObs.exists === false || iconObs.readable === false || nonNegativeInt(iconObs.bytes) === 0) {
        fail('icon-invalid', 'The observed app icon is missing, unreadable or empty.');
        details.iconOk = false;
      } else details.iconOk = true;
    } else if (iconObs) {
      details.iconOk = iconObs.exists !== false && iconObs.readable !== false && nonNegativeInt(iconObs.bytes) !== 0;
    }
  }
  const info = isPlainObject(bundleObs.info) ? bundleObs.info : null;
  const expectedBundleId = safeLabel(expectedBundle.bundleId);
  const expectedExeName = safeLabel(expectedBundle.executableName);
  if (expectedBundleId || expectedExeName) {
    if (!info) {
      unknown('bundle-info-unobserved', 'Installed bundle identity fields were not collected.');
    } else {
      let identity = true; let incomplete = false;
      if (expectedBundleId) {
        if (typeof info.bundleId !== 'string' || !info.bundleId.trim()) { incomplete = true; unknown('bundle-info-unobserved', 'The bundle identifier was not reported by the inspected bundle.'); }
        else if (info.bundleId.trim() !== expectedBundleId) { identity = false; fail('bundle-identity-mismatch', `The installed bundle identifier is not ${expectedBundleId}.`); }
      }
      if (expectedExeName) {
        if (typeof info.executableName !== 'string' || !info.executableName.trim()) { incomplete = true; unknown('bundle-info-unobserved', 'The bundle executable name was not reported by the inspected bundle.'); }
        else if (info.executableName.trim() !== expectedExeName) { identity = false; fail('bundle-identity-mismatch', `The installed bundle executable is not named ${expectedExeName}.`); }
      }
      details.identityMatches = identity && !incomplete ? true : (identity ? null : false);
    }
  }
  if (info && typeof info.iconFile === 'string' && expectedIconRelative) {
    const declared = basenameText(info.iconFile);
    const wanted = basenameText(expectedIconRelative);
    if (declared && wanted && declared !== wanted) warn('icon-reference-mismatch', 'The bundle Info.plist references a different icon file than the declared icon entry.');
  }

  const config = isPlainObject(bundleObs.config) ? bundleObs.config : null;
  const configExpected = Boolean(expectedEntries && expectedEntries.some((entry) => isPlainObject(entry) && safeLabel(entry.role) === 'config'));
  if (!config) {
    if (configExpected) unknown('config-unobserved', 'The bundle runtime-config was not collected.');
  } else if (config.exists === false) {
    details.configReadable = false;
    fail('config-missing', 'The bundle runtime-config is missing.');
  } else if (config.readable === false) {
    details.configReadable = false;
    fail('config-unreadable', 'The bundle runtime-config is not readable.');
  } else {
    details.configReadable = true;
    const values = isPlainObject(config.values) ? config.values : null;
    if (!values) {
      unknown('config-unobserved', 'The bundle runtime-config values were not collected.');
    } else {
      const expectedRepo = makePath(expected.repoRoot);
      const configRoot = makePath(values.SHALL_ROOT);
      if (values.SHALL_ROOT === undefined || values.SHALL_ROOT === null || values.SHALL_ROOT === '') {
        unknown('config-root-unreported', 'The bundle runtime-config does not declare SHALL_ROOT.');
      } else if (configRoot === null) {
        details.configRootMatches = false;
        fail('invalid-path', 'The bundle runtime-config SHALL_ROOT is not a valid absolute path.');
      } else if (expectedRepo === null) {
        details.configRootMatches = false;
        fail('invalid-path', 'The expected checkout path is missing or not a valid absolute path.');
      } else if (configRoot.key !== expectedRepo.key) {
        details.configRootMatches = false;
        fail('config-root-mismatch', 'The bundle runtime-config points at a different checkout than this profile expects.');
      } else details.configRootMatches = true;

      const configuredPort = isPlainObject(expected.profile) ? toPort(expected.profile.port) : null;
      const configPort = toPort(values.SHALL_PORT);
      if (values.SHALL_PORT === undefined || values.SHALL_PORT === null || values.SHALL_PORT === '') {
        unknown('config-port-unreported', 'The bundle runtime-config does not declare SHALL_PORT.');
      } else if (configPort === null) {
        details.configPortMatches = false;
        fail('config-port-mismatch', 'The bundle runtime-config SHALL_PORT is not a valid port.');
      } else if (configuredPort === null) {
        unknown('port-expectation-missing', 'The expected profile port is missing or invalid.');
      } else if (configPort !== configuredPort) {
        details.configPortMatches = false;
        fail('config-port-mismatch', `The bundle runtime-config uses port ${configPort}, not the expected profile port ${configuredPort}.`);
      } else details.configPortMatches = true;

      const rawNodeBin = values.SHALL_NODE_BIN;
      if (rawNodeBin === undefined || rawNodeBin === null || rawNodeBin === '') {
        unknown('config-node-bin-unreported', 'The bundle runtime-config does not declare SHALL_NODE_BIN.');
      } else {
        const nodeBin = makePath(rawNodeBin);
        const expectedNodeBin = isPlainObject(expected.node) && typeof expected.node.executable === 'string' ? makePath(expected.node.executable) : null;
        if (nodeBin === null) {
          details.configNodeBinValid = false;
          fail('invalid-path', 'The bundle runtime-config SHALL_NODE_BIN is not a valid absolute path.');
        } else if (expectedNodeBin !== null && expectedNodeBin.key !== nodeBin.key) {
          details.configNodeBinValid = false;
          fail('config-node-bin-mismatch', 'The bundle runtime-config SHALL_NODE_BIN differs from the expected Node executable.');
        } else details.configNodeBinValid = true;
      }
    }
  }
  return finishCheck('bundle', issues, details, 'Declared bundle resources, icon, identity and runtime-config values match.');
}

// ---------------------------------------------------------------------------
// 6. Endpoint identity and health (HTTP 200 from a foreign service is a fail)
// ---------------------------------------------------------------------------

function parseHealthUrl(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) return { ok: false };
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) return { ok: false };
  let url;
  try { url = new URL(raw); } catch { return { ok: false }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false };
  if (url.username !== '' || url.password !== '') return { ok: false };
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!isLoopbackHost(hostname)) return { ok: false };
  const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false };
  return { ok: true, url: url.href, port, pathname: url.pathname };
}

function checkEndpoint(facts) {
  const { observed, expected } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const details = {
    url: null,
    reachable: null,
    httpStatus: null,
    appMatches: null,
    versionMatches: null,
    statusOk: null,
    dataProfile: 'unknown',
  };
  const endpoint = isPlainObject(observed.endpoint) ? observed.endpoint : null;
  if (!endpoint) {
    unknown('endpoint-unobserved', 'Endpoint health identity was not collected.');
    return finishCheck('endpoint_identity', issues, details, '');
  }
  if (endpoint.url === undefined || endpoint.url === null) unknown('endpoint-url-unobserved', 'The endpoint URL was not reported.');
  else {
    const urlInfo = parseHealthUrl(endpoint.url);
    if (!urlInfo.ok) {
      fail('invalid-url', 'The endpoint URL is malformed, contains credentials, or is not a loopback http(s) URL.');
    } else {
      details.url = urlInfo.url;
      const observedPort = isPlainObject(observed.port) ? toPort(observed.port.port) : null;
      const expectedPort = isPlainObject(expected.profile) ? toPort(expected.profile.port) : null;
      const knownPort = observedPort ?? expectedPort;
      if (knownPort !== null && urlInfo.port !== knownPort) {
        warn('endpoint-port-mismatch', `The health endpoint URL uses port ${urlInfo.port}, not the profile port ${knownPort}.`);
      }
      if (urlInfo.pathname !== '/api/v1/health' && urlInfo.pathname !== '/api/v1/health/') {
        warn('endpoint-path-unexpected', 'The health endpoint URL does not use the /api/v1/health path.');
      }
    }
  }
  // A reported HTTP status implies reachability; both fields together still
  // mean "reachable but maybe not healthy". No status and no reachability
  // flag is an unobserved fact, not a guessed pass.
  const reachable = endpoint.reachable === true ? true
    : endpoint.reachable === false ? false
      : (Number.isInteger(endpoint.httpStatus) ? true : null);
  if (reachable === false) fail('endpoint-unreachable', 'The runtime health endpoint could not be reached on its loopback address.');
  else if (reachable === null) unknown('endpoint-status-unobserved', 'Whether the health endpoint was reachable was not reported.');
  details.reachable = reachable;
  if (endpoint.redirected === true) fail('endpoint-redirect', 'The health endpoint redirected; an identity response from another location is not trusted.');
  if (reachable === false) return finishCheck('endpoint_identity', issues, details, '');

  const status = Number.isInteger(endpoint.httpStatus) ? endpoint.httpStatus : null;
  details.httpStatus = status;
  if (status === null) {
    unknown('endpoint-status-unobserved', 'The HTTP status of the health endpoint was not reported.');
    return finishCheck('endpoint_identity', issues, details, '');
  }
  if (status < 200 || status >= 300) {
    fail('endpoint-http-error', `The health endpoint returned HTTP ${status}.`);
    return finishCheck('endpoint_identity', issues, details, '');
  }
  const body = isPlainObject(endpoint.body) ? endpoint.body : null;
  if (!body) {
    fail('foreign-service', 'The endpoint returned HTTP success but not a Shall Control Center JSON health document; treat it as an unrelated service.');
    return finishCheck('endpoint_identity', issues, details, '');
  }
  const rawAppName = typeof expected.appName === 'string' ? expected.appName.trim() : '';
  const expectedAppName = rawAppName || 'Shall Control Center';
  const displayAppName = rawAppName && rawAppName.length <= 80 && !PATH_CONTROL.test(rawAppName) ? rawAppName : 'Shall Control Center';
  const appMatches = typeof body.app === 'string' && body.app === expectedAppName;
  details.appMatches = appMatches;
  if (!appMatches) fail('foreign-service', 'The endpoint answered with HTTP success but its application identity is not Shall Control Center; treat the service on this port as unrelated.');
  const statusOk = body.status === 'ok';
  details.statusOk = statusOk;
  if (!statusOk) fail('endpoint-unhealthy', 'The health endpoint reports that the runtime is not ok.');

  const expectedVersion = parseVersion(expected.runtimeVersion);
  const observedVersion = parseVersion(body.version);
  if (body.version === undefined || body.version === null || observedVersion === null) {
    warn('endpoint-version-missing', 'The health endpoint did not report a readable runtime version.');
  } else if (expectedVersion === null) {
    unknown('endpoint-version-unchecked', 'The expected runtime version is missing or invalid, so the endpoint version cannot be compared.');
  } else if (observedVersion.canonical !== expectedVersion.canonical) {
    details.versionMatches = false;
    warn('endpoint-version-mismatch', `The health endpoint reports version ${observedVersion.canonical}, not the expected ${expectedVersion.canonical}.`);
  } else details.versionMatches = true;

  const profile = isPlainObject(endpoint.dataProfile) ? endpoint.dataProfile : (isPlainObject(body.dataProfile) ? body.dataProfile : null);
  if (!profile) {
    warn('endpoint-profile-unreported', 'The health endpoint did not report its data profile; endpoint identity is only partially verified.');
  } else {
    const expectedId = isPlainObject(expected.profile) ? safeLabel(expected.profile.id) : null;
    const expectedData = makePath(expected.dataDir);
    const profileId = safeLabel(profile.id ?? profile.profileId);
    let mismatch = false; let incomplete = false; let compared = 0;
    if (expectedId !== null) {
      compared += 1;
      if (profileId === null) incomplete = true;
      else if (profileId !== expectedId) mismatch = true;
    }
    if (expectedData !== null) {
      compared += 1;
      if (profile.dataDir === undefined || profile.dataDir === null) incomplete = true;
      else {
        const profileData = makePath(profile.dataDir);
        if (profileData === null) incomplete = true;
        else if (profileData.key !== expectedData.key) mismatch = true;
      }
    }
    if (compared === 0) {
      unknown('profile-expectation-missing', 'Expected profile id or data directory was not provided to compare with the endpoint data profile.');
    } else if (mismatch) {
      details.dataProfile = 'mismatch';
      fail('endpoint-profile-mismatch', 'The health endpoint serves a different data profile than expected (id or data directory differs).');
    } else if (incomplete) {
      details.dataProfile = 'incomplete';
      unknown('endpoint-profile-incomplete', 'The health endpoint data profile is missing its id or data directory; it cannot be matched to the expected profile.');
    } else details.dataProfile = 'match';
  }
  const versionText = observedVersion ? ` ${observedVersion.canonical}` : '';
  const passSummary = `The health endpoint identifies ${displayAppName}${versionText} with the expected data profile on loopback.`;
  return finishCheck('endpoint_identity', issues, details, passSummary);
}

// ---------------------------------------------------------------------------
// 7. Database readiness
// ---------------------------------------------------------------------------

function checkDatabase(facts) {
  const { observed, expected } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const database = isPlainObject(observed.database) ? observed.database : null;
  const expectedDb = isPlainObject(expected.database) ? expected.database : null;
  const dataDir = makePath(expected.dataDir);
  let expectedPath = null;
  if (expectedDb && expectedDb.path !== undefined && expectedDb.path !== null) {
    if (typeof expectedDb.path === 'string' && (expectedDb.path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(expectedDb.path) || expectedDb.path.startsWith('\\\\'))) {
      expectedPath = makePath(expectedDb.path);
    } else if (dataDir !== null) {
      expectedPath = resolveChildPath(dataDir, expectedDb.path);
    }
    if (expectedPath === null) fail('invalid-path', 'The expected database path is missing or invalid.');
  } else if (dataDir !== null) {
    expectedPath = resolveChildPath(dataDir, 'shall-control-center.db');
  }
  const requiredRaw = Array.isArray(expectedDb?.requiredMigrations) ? expectedDb.requiredMigrations : [];
  const requiredMigrations = requiredRaw.map((entry) => safeLabel(entry, 160)).filter(Boolean);
  const minimumMigrations = nonNegativeInt(expectedDb?.minimumMigrations) ?? 1;
  const details = {
    pathMatches: null,
    exists: null,
    readable: null,
    integrityOk: null,
    ready: null,
    migrations: null,
    requiredMigrationsMissing: [],
  };
  if (!database) {
    unknown('database-unobserved', 'Database readiness was not collected.');
    return finishCheck('database', issues, details, '');
  }
  const observedPath = database.path === undefined || database.path === null ? null : makePath(database.path);
  if (database.path === undefined || database.path === null) {
    unknown('database-path-unobserved', 'The database path was not reported.');
  } else if (observedPath === null) {
    fail('invalid-path', 'The observed database path is not a valid absolute path.');
  } else if (expectedPath !== null) {
    if (observedPath.key !== expectedPath.key) {
      details.pathMatches = false;
      fail('database-path-mismatch', 'The observed database is not the database for the active profile data directory.');
    } else details.pathMatches = true;
  }
  if (database.exists === false) { details.exists = false; fail('database-missing', 'The runtime database file does not exist.'); }
  else if (database.exists === true) details.exists = true;
  else unknown('database-unobserved', 'Database presence was not reported.');
  if (database.readable === false) { details.readable = false; fail('database-unreadable', 'The runtime database file is not readable.'); }
  else if (database.readable === true) details.readable = true;
  else if (database.exists === true) unknown('database-unobserved', 'Database readability was not reported.');
  if (typeof database.integrity === 'string') {
    if (database.integrity.trim().toLowerCase() === 'ok') details.integrityOk = true;
    else { details.integrityOk = false; fail('database-integrity', 'SQLite integrity_check did not report ok; stop new work and restore from a verified backup.'); }
  } else unknown('database-unobserved', 'Database integrity was not reported.');
  const readiness = isPlainObject(database.readiness) ? database.readiness : null;
  if (!readiness) {
    unknown('database-readiness-unobserved', 'Database readiness was not reported.');
  } else {
    if (readiness.ready === true) details.ready = true;
    else if (readiness.ready === false) { details.ready = false; fail('database-not-ready', 'The runtime database reports that it is not ready.'); }
    else unknown('database-readiness-unobserved', 'Database ready state was not reported.');
    const migrations = Array.isArray(readiness.migrations) ? readiness.migrations : null;
    if (!migrations) {
      unknown('database-migrations-unobserved', 'Applied database migrations were not reported.');
    } else {
      const applied = new Set(migrations.filter((entry) => typeof entry === 'string'));
      details.migrations = migrations.length;
      if (migrations.length < minimumMigrations) {
        fail('database-migrations-missing', `Only ${migrations.length} migration(s) are applied; at least ${minimumMigrations} are expected.`);
      }
      for (const required of requiredMigrations) {
        if (!applied.has(required)) details.requiredMigrationsMissing.push(required);
      }
      if (details.requiredMigrationsMissing.length > 0) {
        fail('database-migrations-missing', `Required migrations are not applied: ${details.requiredMigrationsMissing.join(', ')}.`);
      }
    }
  }
  return finishCheck('database', issues, details, `Database is readable, integrity is ok, and ${details.migrations ?? 'the'} migration(s) are applied.`);
}

// ---------------------------------------------------------------------------
// 8. Startup items / login registration
// ---------------------------------------------------------------------------

function normalizeLoginStatus(login) {
  if (typeof login.status === 'string') {
    const s = login.status.trim().toLowerCase().replace(/-/g, '_');
    if (s === 'enabled' || s === 'disabled' || s === 'not_registered' || s === 'requires_approval' || s === 'unavailable' || s === 'unknown') return s;
  }
  if (login.enabled === true) return 'enabled';
  if (login.enabled === false) return 'disabled';
  if (login.registered === false) return 'not_registered';
  return 'unknown';
}

function checkStartupLogin(facts) {
  const { observed, expected } = facts;
  const { issues, warn, unknown } = issueSink();
  const startup = isPlainObject(observed.startup) ? observed.startup : null;
  const expectedStartup = isPlainObject(expected.startup) ? expected.startup : {};
  const rawPreference = expectedStartup.loginItem;
  const preferences = ['any', 'enabled', 'disabled', 'not_registered'];
  const preference = preferences.includes(rawPreference) ? rawPreference : 'any';
  const details = {
    platformSupported: null,
    loginItemStatus: 'unknown',
    preference,
    matches: null,
    enabledLoginItems: 0,
    duplicateLoginItems: 0,
    signInVerified: false,
    staleItemIds: [],
    unexpectedItemIds: [],
    missingItemIds: [],
  };
  if (!startup) {
    unknown('startup-unobserved', 'Startup item and login registration status was not collected.');
    return finishCheck('startup_login', issues, details, '');
  }
  if (rawPreference !== undefined && !preferences.includes(rawPreference)) {
    unknown('startup-preference-invalid', 'The configured Launch at Login preference is not a recognized value.');
  }
  const platform = typeof startup.platform === 'string' ? startup.platform : null;
  if (platform === 'darwin') details.platformSupported = true;
  else if (platform === null) unknown('platform-unobserved', 'The platform was not reported; login-item registration applies to macOS.');
  else { details.platformSupported = false; unknown('platform-unsupported', 'Login-item registration checks apply to the macOS app only.'); }

  const login = isPlainObject(startup.loginItem) ? startup.loginItem : null;
  if (!login) {
    unknown('login-item-unobserved', 'Launch at Login registration status was not collected.');
  } else {
    const loginStatus = normalizeLoginStatus(login);
    details.loginItemStatus = loginStatus;
    if (loginStatus === 'requires_approval') {
      warn('login-item-approval', 'macOS requires the owner to approve the login item in System Settings → General → Login Items.');
    } else if (loginStatus === 'unknown' || loginStatus === 'unavailable') {
      unknown('login-item-unknown', 'Launch at Login registration status could not be read.');
    } else {
      let matches = true;
      if (preference === 'enabled') matches = loginStatus === 'enabled';
      else if (preference === 'disabled') matches = loginStatus === 'disabled' || loginStatus === 'not_registered';
      else if (preference === 'not_registered') matches = loginStatus === 'not_registered';
      details.matches = matches;
      if (!matches) warn('login-item-mismatch', `Launch at Login registration is ${loginStatus}, which does not match the configured preference (${preference}).`);
    }
  }
  details.signInVerified = startup.signInVerified === true || (login !== null && login.signInVerified === true);

  const items = Array.isArray(startup.items) ? startup.items.filter(isPlainObject) : null;
  const allowed = Array.isArray(expectedStartup.allowedItemIds) ? expectedStartup.allowedItemIds.map((id) => safeLabel(id)).filter(Boolean) : null;
  const required = Array.isArray(expectedStartup.requiredItemIds) ? expectedStartup.requiredItemIds.map((id) => safeLabel(id)).filter(Boolean) : null;
  if (!items) {
    if (allowed || required) unknown('startup-items-unobserved', 'Startup item entries were not collected.');
  } else {
    const enabledItems = items.filter((item) => item.enabled === true);
    const loginItems = enabledItems.filter((item) => item.kind === 'login-item');
    details.enabledLoginItems = loginItems.length;
    details.duplicateLoginItems = Math.max(0, loginItems.length - 1);
    if (loginItems.length > 1) warn('duplicate-login-items', 'Multiple enabled launch-at-login registrations were reported; keep exactly one for the installed app.');
    const enabledIds = new Set(enabledItems.map((item) => safeLabel(item.id)).filter(Boolean));
    for (const item of enabledItems) {
      if (item.stale === true) {
        const id = safeLabel(item.id);
        if (id && !details.staleItemIds.includes(id)) details.staleItemIds.push(id);
      }
    }
    if (details.staleItemIds.length > 0) warn('stale-startup-item', 'A stale startup item is still enabled; remove old registrations and keep one entry for the installed app.');
    if (allowed) {
      for (const id of enabledIds) {
        if (!allowed.includes(id)) details.unexpectedItemIds.push(id);
      }
      if (details.unexpectedItemIds.length > 0) warn('unexpected-startup-item', 'An enabled startup item is not in the expected allowlist.');
    }
    if (required) {
      for (const id of required) if (!enabledIds.has(id)) details.missingItemIds.push(id);
      if (details.missingItemIds.length > 0) warn('startup-item-missing', 'A required startup item is not enabled.');
    }
  }
  const passSummary = details.signInVerified
    ? `Launch at Login registration (${details.loginItemStatus}) matches the configured preference (${preference}); a post-sign-in launch was recorded in this snapshot.`
    : `Launch at Login registration (${details.loginItemStatus}) matches the configured preference (${preference}); an actual post-sign-in launch is not verified by this snapshot.`;
  return finishCheck('startup_login', issues, details, passSummary);
}

// ---------------------------------------------------------------------------
// 9. Crash loops / recovery state
// ---------------------------------------------------------------------------

function checkCrashRecovery(facts) {
  const { observed, expected, capturedAtMs } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const recovery = isPlainObject(observed.recovery) ? observed.recovery : null;
  const expectedRecovery = isPlainObject(expected.recovery) ? expected.recovery : {};
  const windowMs = positiveInt(expectedRecovery.windowMs) ?? DEFAULT_RECOVERY_WINDOW_MS;
  const crashThreshold = positiveInt(expectedRecovery.crashThreshold) ?? DEFAULT_CRASH_THRESHOLD;
  const details = {
    windowMs,
    crashThreshold,
    recentCrashes: null,
    crashLoop: null,
    recoveryState: 'unknown',
    attempts: null,
    maxAttempts: null,
    recoveryExhausted: null,
  };
  if (!recovery) {
    unknown('recovery-unobserved', 'Crash history and recovery state were not collected.');
    return finishCheck('crash_recovery', issues, details, '');
  }
  let recent = null;
  if (!Array.isArray(recovery.crashes)) {
    unknown('crash-history-unobserved', 'Crash history was not collected.');
  } else {
    recent = 0; let invalid = 0;
    const lowerBound = capturedAtMs - windowMs;
    for (const crash of recovery.crashes) {
      const at = typeof crash === 'string' ? parseIsoTimestamp(crash)
        : (isPlainObject(crash) ? parseIsoTimestamp(crash.at) : null);
      if (at === null) { invalid += 1; continue; }
      if (at <= capturedAtMs && at >= lowerBound) recent += 1;
    }
    details.recentCrashes = recent;
    if (invalid > 0) unknown('crash-history-invalid', 'Some crash history entries could not be read.');
    const crashLoop = recent >= crashThreshold;
    details.crashLoop = crashLoop;
    if (crashLoop) {
      fail('crash-loop', `${recent} crash(es) were recorded within ${windowMs} ms; the runtime appears to be in a crash loop (threshold ${crashThreshold}).`);
    } else if (recent > 0) {
      warn('recent-crashes', `${recent} crash(es) were recorded within the last ${windowMs} ms.`);
    }
  }
  const state = typeof recovery.state === 'string' ? recovery.state : null;
  if (state === null) unknown('recovery-state-unobserved', 'Recovery state was not reported.');
  else if (['idle', 'disabled', 'recovering', 'backoff', 'failed'].includes(state)) {
    details.recoveryState = state;
    if (state === 'recovering' || state === 'backoff') warn('recovery-in-progress', 'Automatic recovery is in progress; wait for it to settle before starting anything.');
    else if (state === 'failed') fail('recovery-failed', 'Automatic recovery reported a failed state.');
    else if (state === 'disabled' && recent !== null && recent > 0) warn('recovery-disabled', 'A crash was recorded while automatic recovery is disabled.');
  } else unknown('recovery-state-unknown', 'Recovery state is not a recognized value.');
  const attempts = nonNegativeInt(recovery.attempts);
  const maxAttempts = positiveInt(recovery.maxAttempts);
  details.attempts = attempts;
  details.maxAttempts = maxAttempts;
  if (attempts !== null && maxAttempts !== null) {
    const exhausted = attempts >= maxAttempts;
    details.recoveryExhausted = exhausted;
    if (exhausted) fail('recovery-exhausted', `Automatic recovery has used ${attempts} of ${maxAttempts} attempts.`);
  }
  const lastRecovery = isPlainObject(recovery.lastRecovery) ? recovery.lastRecovery : null;
  if (lastRecovery && lastRecovery.result === 'failed') fail('last-recovery-failed', 'The last automatic recovery attempt failed.');
  return finishCheck('crash_recovery', issues, details, `No crash loop detected (${details.recentCrashes ?? 0} crash(es) in the window); recovery state is ${details.recoveryState}.`);
}

// ---------------------------------------------------------------------------
// 10. Duplicate runtimes / schedulers
// ---------------------------------------------------------------------------

function checkSingleRuntimeScheduler(facts) {
  const { observed, expectRunning, runtimePid } = facts;
  const { issues, fail, warn, unknown } = issueSink();
  const instances = isPlainObject(observed.instances) ? observed.instances : null;
  const details = {
    liveRuntimes: null,
    duplicateRuntimes: 0,
    activeSchedulers: null,
    schedulerOwnedByRuntime: null,
    authoritativeRuntimePid: runtimePid,
  };
  if (!instances) {
    unknown('instances-unobserved', 'Runtime and scheduler instance inventory was not collected.');
    return finishCheck('single_runtime_scheduler', issues, details, '');
  }
  if (!Array.isArray(instances.runtimes)) {
    unknown('runtime-inventory-unobserved', 'The live runtime inventory was not collected.');
  } else {
    const byPid = new Map();
    for (const entry of instances.runtimes) {
      if (!isPlainObject(entry)) continue;
      const pid = positiveInt(entry.pid);
      if (pid === null) continue;
      if (entry.alive === false) continue;
      if (entry.isRuntimeCommand !== true && entry.verified !== true) continue;
      if (!byPid.has(pid)) byPid.set(pid, entry);
    }
    details.liveRuntimes = byPid.size;
    const pids = [...byPid.keys()].sort((a, b) => a - b);
    if (byPid.size === 0) {
      if (expectRunning) unknown('runtime-inventory-empty', 'No live Shall runtime was listed; duplicate runtime detection is untested.');
    } else if (byPid.size > 1) {
      details.duplicateRuntimes = byPid.size - 1;
      fail('duplicate-runtime', `${byPid.size} live Shall local runtimes were reported; only one authoritative runtime is allowed.`);
    } else if (runtimePid !== null && pids[0] !== runtimePid) {
      warn('runtime-pid-mismatch', 'The live runtime process does not match the recorded runtime metadata PID.');
    }
  }
  if (!Array.isArray(instances.schedulers)) {
    unknown('scheduler-inventory-unobserved', 'The scheduler inventory was not collected.');
  } else {
    const active = instances.schedulers.filter((entry) => isPlainObject(entry)
      && (entry.active === true || (entry.active === undefined && entry.started === true)));
    details.activeSchedulers = active.length;
    if (active.length === 0) {
      if (expectRunning) warn('no-active-scheduler', 'No active scheduler was reported; background work would not progress.');
    } else if (active.length > 1) {
      fail('duplicate-schedulers', `${active.length} active schedulers were reported; only one authoritative scheduler is allowed.`);
    } else {
      const scheduler = active[0];
      if (scheduler.authoritative === false) warn('non-authoritative-scheduler', 'The only active scheduler is not marked as the authoritative scheduler.');
      const ownerPid = positiveInt(scheduler.runtimePid);
      if (ownerPid === null) {
        warn('scheduler-owner-unknown', 'The active scheduler does not report which runtime process owns it.');
      } else if (runtimePid !== null) {
        if (ownerPid === runtimePid) details.schedulerOwnedByRuntime = true;
        else {
          details.schedulerOwnedByRuntime = false;
          fail('scheduler-runtime-mismatch', 'The active scheduler belongs to a different runtime process than the verified runtime.');
        }
      } else unknown('runtime-pid-unobserved', 'No verified runtime process id was available to compare with the active scheduler owner.');
    }
  }
  return finishCheck('single_runtime_scheduler', issues, details, 'Exactly one verified runtime and one authoritative scheduler were reported.');
}

// ---------------------------------------------------------------------------
// Snapshot validation + evaluation
// ---------------------------------------------------------------------------

export function validateRuntimeSnapshot(snapshot) {
  const errors = [];
  const add = (path, code, message) => errors.push({ path, code, message });
  if (!isPlainObject(snapshot)) {
    add('$', 'invalid-type', 'Snapshot must be a JSON object.');
    return { valid: false, errors };
  }
  if (snapshot.schemaVersion !== RUNTIME_DIAGNOSTICS_SCHEMA_VERSION) {
    add('schemaVersion', 'unsupported-schema', `Snapshot schemaVersion must be ${RUNTIME_DIAGNOSTICS_SCHEMA_VERSION}.`);
  }
  if (parseIsoTimestamp(snapshot.capturedAt) === null) {
    add('capturedAt', 'invalid-timestamp', 'capturedAt must be an ISO-8601 timestamp with a timezone.');
  }
  if (snapshot.expected !== undefined && !isPlainObject(snapshot.expected)) {
    add('expected', 'invalid-type', 'expected must be an object when present.');
  } else if (isPlainObject(snapshot.expected) && snapshot.expected.expectRunning !== undefined && typeof snapshot.expected.expectRunning !== 'boolean') {
    add('expected.expectRunning', 'invalid-type', 'expectRunning must be a boolean when present.');
  }
  if (snapshot.observed !== undefined && !isPlainObject(snapshot.observed)) {
    add('observed', 'invalid-type', 'observed must be an object when present.');
  }
  return { valid: errors.length === 0, errors: errors.slice(0, MAX_SNAPSHOT_ERRORS) };
}

function deriveOverall(counts) {
  if (counts.fail > 0 || counts.warn > 0) return 'needs_attention';
  if (counts.untested > 0) return 'untested';
  return 'ready';
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/**
 * Evaluate a captured snapshot. Pure and deterministic: the same snapshot
 * always yields the same deep-frozen report.
 */
export function evaluateRuntimeDiagnostics(snapshot) {
  const validation = validateRuntimeSnapshot(snapshot);
  if (!validation.valid) {
    throw new RuntimeDiagnosticsError(
      'diagnostics/invalid-snapshot',
      'Runtime diagnostics snapshot is invalid; no report was produced.',
      { errors: validation.errors },
    );
  }
  const expected = isPlainObject(snapshot.expected) ? snapshot.expected : {};
  const observed = isPlainObject(snapshot.observed) ? snapshot.observed : {};
  const runtime = isPlainObject(observed.runtime) ? observed.runtime : null;
  const processObs = runtime && isPlainObject(runtime.process) ? runtime.process : null;
  const metadataObs = runtime && isPlainObject(runtime.metadata) ? runtime.metadata : null;
  const runtimePid = positiveInt(processObs?.pid) ?? positiveInt(metadataObs?.pid) ?? null;
  const facts = {
    expected,
    observed,
    capturedAtMs: parseIsoTimestamp(snapshot.capturedAt),
    runtimePid,
    expectRunning: expected.expectRunning !== false,
  };
  const checks = [
    checkRuntimeOwnership(facts),
    checkRuntimeVersion(facts),
    checkNodeDependencies(facts),
    checkPort(facts),
    checkBundle(facts),
    checkEndpoint(facts),
    checkDatabase(facts),
    checkStartupLogin(facts),
    checkCrashRecovery(facts),
    checkSingleRuntimeScheduler(facts),
  ];
  const counts = { pass: 0, warn: 0, fail: 0, untested: 0, total: checks.length };
  for (const check of checks) counts[check.status] += 1;
  const status = deriveOverall(counts);
  let summary;
  if (status === 'ready') summary = `All ${counts.total} checks passed for the captured snapshot.`;
  else if (status === 'needs_attention') summary = `${counts.fail} failed, ${counts.warn} warned and ${counts.untested} untested (${counts.pass} passed).`;
  else summary = `${counts.untested} of ${counts.total} checks could not be tested; no failures were found (${counts.pass} passed).`;
  const report = {
    schemaVersion: RUNTIME_DIAGNOSTICS_SCHEMA_VERSION,
    kind: RUNTIME_DIAGNOSTICS_KIND,
    capturedAt: snapshot.capturedAt,
    overall: { status, label: OVERALL_LABELS[status], summary },
    counts,
    checks,
    limits: RUNTIME_DIAGNOSTICS_LIMITS,
  };
  return deepFreeze(report);
}

// ---------------------------------------------------------------------------
// Report validation / serialization
// ---------------------------------------------------------------------------

function collectJsonProblems(value, path, problems, state, depth) {
  state.nodes += 1;
  if (state.nodes > 5000) { problems.push({ path, code: 'too-large', message: 'Report contains too many values.' }); return; }
  if (depth > 12) { problems.push({ path, code: 'too-deep', message: 'Report exceeds the maximum nesting depth.' }); return; }
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (value.length > 2048) problems.push({ path, code: 'string-too-long', message: 'Report string exceeds the maximum length.' });
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) problems.push({ path, code: 'non-finite-number', message: 'Report number must be finite.' });
    return;
  }
  if (typeof value !== 'object') { problems.push({ path, code: 'not-json', message: 'Report contains a value that is not JSON-serializable.' }); return; }
  if (state.seen.has(value)) { problems.push({ path, code: 'cycle', message: 'Report contains a cycle.' }); return; }
  state.seen.add(value);
  if (Array.isArray(value)) {
    if (value.length > 200) problems.push({ path, code: 'array-too-long', message: 'Report array exceeds the maximum length.' });
    for (let i = 0; i < value.length; i += 1) collectJsonProblems(value[i], `${path}[${i}]`, problems, state, depth + 1);
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) problems.push({ path, code: 'not-plain-object', message: 'Report contains a non-plain object.' });
    const keys = Object.keys(value);
    if (keys.length > 200) problems.push({ path, code: 'object-too-large', message: 'Report object has too many keys.' });
    for (const key of keys) {
      if (key.length > 100) problems.push({ path, code: 'key-too-long', message: 'Report key exceeds the maximum length.' });
      if (FORBIDDEN_REPORT_KEYS.has(key.toLowerCase())) problems.push({ path, code: 'forbidden-key', message: 'Report contains a key reserved for raw sensitive data.' });
      collectJsonProblems(value[key], `${path}.${key}`, problems, state, depth + 1);
    }
  }
  state.seen.delete(value);
}

export function validateRuntimeDiagnosticsReport(report) {
  const errors = [];
  const add = (path, code, message) => errors.push({ path, code, message });
  if (!isPlainObject(report)) {
    add('$', 'invalid-type', 'Report must be a JSON object.');
    return { valid: false, errors };
  }
  if (report.schemaVersion !== RUNTIME_DIAGNOSTICS_SCHEMA_VERSION) add('schemaVersion', 'unsupported-schema', 'Report schemaVersion must be 1.');
  if (report.kind !== RUNTIME_DIAGNOSTICS_KIND) add('kind', 'wrong-kind', 'Report kind must be shall.runtime-diagnostics.');
  if (parseIsoTimestamp(report.capturedAt) === null) add('capturedAt', 'invalid-timestamp', 'capturedAt must be an ISO-8601 timestamp with a timezone.');
  const overall = isPlainObject(report.overall) ? report.overall : null;
  if (!overall) add('overall', 'missing-field', 'overall is required.');
  else {
    if (!OVERALL_STATUSES.includes(overall.status)) add('overall.status', 'invalid-enum', 'overall.status is not a recognized value.');
    if (overall.label !== OVERALL_LABELS[overall.status]) add('overall.label', 'wrong-label', 'overall.label must match overall.status.');
    if (typeof overall.summary !== 'string' || overall.summary.length === 0 || overall.summary.length > MAX_TEXT) add('overall.summary', 'invalid-text', 'overall.summary must be a short non-empty string.');
  }
  const counts = isPlainObject(report.counts) ? report.counts : null;
  if (!counts) add('counts', 'missing-field', 'counts is required.');
  else {
    for (const key of ['pass', 'warn', 'fail', 'untested', 'total']) {
      if (!Number.isInteger(counts[key]) || counts[key] < 0) add(`counts.${key}`, 'invalid-count', `counts.${key} must be a non-negative integer.`);
    }
  }
  const checks = Array.isArray(report.checks) ? report.checks : null;
  if (!checks) {
    add('checks', 'missing-field', 'checks must be an array.');
  } else {
    if (checks.length !== CHECK_IDS.length) add('checks', 'wrong-check-count', `Report must contain exactly ${CHECK_IDS.length} checks.`);
    const seen = new Set();
    for (let i = 0; i < checks.length; i += 1) {
      const check = checks[i]; const base = `checks[${i}]`;
      if (!isPlainObject(check)) { add(base, 'invalid-type', 'Each check must be an object.'); continue; }
      if (!CHECK_IDS.includes(check.id)) add(`${base}.id`, 'unknown-check', 'Check id is not recognized.');
      else if (check.id !== CHECK_IDS[i]) add(`${base}.id`, 'wrong-order', 'Checks must be in canonical order.');
      if (seen.has(check.id)) add(`${base}.id`, 'duplicate-check', 'Check ids must be unique.');
      seen.add(check.id);
      if (check.title !== CHECK_TITLES[check.id]) add(`${base}.title`, 'wrong-title', 'Check title must match the canonical title.');
      if (!CHECK_STATUSES.includes(check.status)) add(`${base}.status`, 'invalid-enum', 'Check status is not recognized.');
      if (typeof check.summary !== 'string' || check.summary.length === 0 || check.summary.length > MAX_TEXT) add(`${base}.summary`, 'invalid-text', 'Check summary must be a short non-empty string.');
      if (!isPlainObject(check.details)) add(`${base}.details`, 'invalid-type', 'Check details must be an object.');
      if (check.status === 'pass') {
        if (check.remediation !== null && check.remediation !== undefined) add(`${base}.remediation`, 'unexpected-remediation', 'A passing check must not carry remediation.');
      } else if (!isPlainObject(check.remediation)) {
        add(`${base}.remediation`, 'missing-remediation', 'A non-passing check must carry safe remediation.');
      } else {
        const r = check.remediation;
        if (typeof r.code !== 'string' || !r.code) add(`${base}.remediation.code`, 'invalid-text', 'Remediation needs a stable code.');
        if (typeof r.summary !== 'string' || !r.summary || r.summary.length > 400) add(`${base}.remediation.summary`, 'invalid-text', 'Remediation needs a short summary.');
        if (!Array.isArray(r.steps) || r.steps.length === 0 || r.steps.length > 8 || r.steps.some((step) => typeof step !== 'string' || !step || step.length > 600)) {
          add(`${base}.remediation.steps`, 'invalid-steps', 'Remediation steps must be 1-8 short strings.');
        }
        if (r.automatic !== false) add(`${base}.remediation.automatic`, 'unsafe-remediation', 'Remediation must be manual (automatic: false).');
      }
    }
    if (counts && Number.isInteger(counts.total)) {
      if (counts.total !== checks.length) add('counts.total', 'count-mismatch', 'counts.total must equal the number of checks.');
      for (const key of ['pass', 'warn', 'fail', 'untested']) {
        const actual = checks.filter((check) => isPlainObject(check) && check.status === key).length;
        if (counts[key] !== actual) add(`counts.${key}`, 'count-mismatch', `counts.${key} does not match the checks.`);
      }
      const expectedOverall = deriveOverall(counts);
      if (overall && overall.status !== expectedOverall) add('overall.status', 'overall-mismatch', 'overall.status does not match the check counts.');
    }
  }
  if (!Array.isArray(report.limits) || report.limits.length === 0 || report.limits.length > 12
    || report.limits.some((line) => typeof line !== 'string' || !line || line.length > 600)) {
    add('limits', 'invalid-limits', 'limits must be a short non-empty array of strings.');
  }
  const problems = [];
  collectJsonProblems(report, '$', problems, { nodes: 0, seen: new Set() }, 0);
  for (const problem of problems) add(problem.path, problem.code, problem.message);
  return { valid: errors.length === 0, errors: errors.slice(0, MAX_SNAPSHOT_ERRORS) };
}

/**
 * Validate and serialize a report. Throws RuntimeDiagnosticsError instead of
 * emitting an invalid or unsafe document.
 */
export function serializeRuntimeDiagnostics(report) {
  const validation = validateRuntimeDiagnosticsReport(report);
  if (!validation.valid) {
    throw new RuntimeDiagnosticsError(
      'diagnostics/invalid-report',
      'Runtime diagnostics report failed validation and was not serialized.',
      { errors: validation.errors },
    );
  }
  const json = JSON.stringify(report);
  if (json.length > MAX_REPORT_BYTES) {
    throw new RuntimeDiagnosticsError('diagnostics/report-too-large', 'Runtime diagnostics report exceeds the serialization size limit.', { bytes: json.length });
  }
  let parsed;
  try { parsed = JSON.parse(json); } catch {
    throw new RuntimeDiagnosticsError('diagnostics/invalid-report', 'Runtime diagnostics report could not be serialized to JSON.');
  }
  const roundTrip = validateRuntimeDiagnosticsReport(parsed);
  if (!roundTrip.valid) {
    throw new RuntimeDiagnosticsError('diagnostics/invalid-report', 'Runtime diagnostics report failed validation after serialization.', { errors: roundTrip.errors });
  }
  return json;
}

/** Parse a serialized report and validate its structure before returning it. */
export function parseRuntimeDiagnostics(json) {
  if (typeof json !== 'string' || json.length > MAX_REPORT_BYTES) {
    throw new RuntimeDiagnosticsError('diagnostics/invalid-report', 'Runtime diagnostics JSON must be a bounded string.');
  }
  let parsed;
  try { parsed = JSON.parse(json); } catch {
    throw new RuntimeDiagnosticsError('diagnostics/invalid-report', 'Runtime diagnostics JSON is not valid JSON.');
  }
  const validation = validateRuntimeDiagnosticsReport(parsed);
  if (!validation.valid) {
    throw new RuntimeDiagnosticsError('diagnostics/invalid-report', 'Runtime diagnostics JSON failed report validation.', { errors: validation.errors });
  }
  return deepFreeze(parsed);
}
