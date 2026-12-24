#!/usr/bin/env node
// Vanthor (formerly Shall Control Center) — user-space operations CLI for the
// local runtime. `shall-control-center` remains a deprecated alias of the
// `vanthor` command (see apps/local-runtime/bin/vanthor.mjs).
//
// Safety model:
// - loopback-only management (127.0.0.1 / localhost / ::1);
// - a mutating command holds an exclusive lock in the run directory;
// - the only PID ever signalled is the one read from our own PID/metadata file
//   after its command line and health have been verified as this checkout's
//   local-runtime server;
// - no broad process-name kills, no process adoption, no secret values printed.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, mkdirSync,
  openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../apps/local-runtime/src/brand.js';
import {
  executeVanthorDataMigration,
  planVanthorDataMigration,
} from '../apps/local-runtime/src/vanthorDataCompat.js';
import {
  displayName,
  envAliases,
  legacyAliasNotice,
  legacyAliases,
  machineId,
  oldName,
  positioning,
  tagline,
  cliVersionText,
  isAcceptedHealthAppName,
  userAgent,
  resolveEnv,
} from '../apps/local-runtime/src/vanthorIdentity.js';

const SCRIPT_FILE = realpathSync(fileURLToPath(import.meta.url));
export const REPO_ROOT = realpathSync(resolve(dirname(SCRIPT_FILE), '..'));
const SERVER_RELATIVE = join('apps', 'local-runtime', 'src', 'server.js');
const SERVER_ENTRY = join(REPO_ROOT, SERVER_RELATIVE);

export const VERSION = '0.1.0';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 3985;
export const PID_FILENAME = 'local-runtime.json';
export const LOCK_FILENAME = 'local-runtime.lock';
export const LOG_FILENAME = 'local-runtime.log';
const DEFAULT_START_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
const MIN_NODE = [22, 5];

export const EXIT_CODES = Object.freeze({
  ok: 0,
  error: 1,
  usage: 2,
  alreadyRunning: 3,
  refused: 4,
});

export class CliError extends Error {
  constructor(exitCode, message, reasonCode = null) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
    this.reasonCode = reasonCode;
  }
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

// ---------------------------------------------------------------------------
// Paths, host, port
// ---------------------------------------------------------------------------

/**
 * Resolve runtime state paths. The platform default matches the server's own
 * data-dir resolver; `VANTHOR_DATA_DIR` is the canonical override and the
 * legacy `SHALL_DATA_DIR` keeps working as a fallback (see vanthorIdentity.js).
 *
 * Precedence for the base of run/log paths:
 *   VANTHOR_STATE_DIR > explicit VANTHOR_DATA_DIR > platform app-support root.
 * An explicit data dir contains run/ and logs/ by default so an isolated data
 * directory also gets an isolated PID file and log.
 *
 * A canonical variable that is present always wins, even when empty: an
 * explicitly empty VANTHOR_DATA_DIR therefore yields the platform default and
 * never falls through to a legacy SHALL_DATA_DIR.
 */
export function resolvePaths(env = process.env) {
  const explicitDataValue = resolveEnv(env, 'DATA_DIR');
  const explicitData = explicitDataValue ? resolve(explicitDataValue) : null;
  const envWithoutData = { ...env };
  delete envWithoutData.SHALL_DATA_DIR;
  delete envWithoutData.VANTHOR_DATA_DIR;
  const defaultSupport = dirname(resolveDataDir(envWithoutData));

  const stateValue = resolveEnv(env, 'STATE_DIR');
  let stateRoot;
  if (stateValue) stateRoot = resolve(stateValue);
  else if (explicitData) stateRoot = explicitData;
  else stateRoot = defaultSupport;

  const runValue = resolveEnv(env, 'RUN_DIR');
  const logValue = resolveEnv(env, 'LOG_DIR');
  const dataDir = explicitData ?? join(stateRoot, 'data');
  const runDir = runValue ? resolve(runValue) : join(stateRoot, 'run');
  const logDir = logValue ? resolve(logValue) : join(stateRoot, 'logs');
  return {
    dataDir,
    stateRoot,
    // Platform app-support root (used only for read-only optional tool lookup).
    supportDir: defaultSupport,
    runDir,
    logDir,
    pidFile: join(runDir, PID_FILENAME),
    lockFile: join(runDir, LOCK_FILENAME),
    logFile: join(logDir, LOG_FILENAME),
  };
}

export function normalizeHost(raw) {
  let host = String(raw ?? '').trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host;
}

export function isLoopbackHost(host) {
  if (host === 'localhost' || host === '::1') return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(host)) return false;
  return host.split('.').every((part) => Number(part) <= 255);
}

export function resolveHost(hostFlag, env = process.env) {
  const envHost = resolveEnv(env, 'HOST');
  const raw = hostFlag ?? (envHost ? envHost : DEFAULT_HOST);
  const host = normalizeHost(raw);
  if (!isLoopbackHost(host)) {
    throw new CliError(EXIT_CODES.usage,
      `Refusing host "${raw}": this operations CLI manages loopback runtimes only (127.0.0.1, localhost, ::1). Remote binding is not managed here.`);
  }
  return host;
}

/**
 * Resolve the preferred port. Precedence:
 *   explicit CLI port > runtime profile SHALL_PORT > env PORT > DEFAULT_PORT (3985).
 * `profilePort` is the already-validated numeric value from the profile file.
 */
export function resolvePort(portFlag, env = process.env, profilePort = undefined) {
  const envPort = env.PORT !== undefined && String(env.PORT).trim() !== '' ? env.PORT : undefined;
  const raw = portFlag !== undefined
    ? portFlag
    : (profilePort !== undefined && profilePort !== null
      ? profilePort
      : (envPort !== undefined ? envPort : DEFAULT_PORT));
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new CliError(EXIT_CODES.usage, `Invalid port "${raw}": expected an integer from 0 to 65535 (0 = OS-assigned).`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new CliError(EXIT_CODES.usage, `Invalid port "${raw}": expected an integer from 0 to 65535 (0 = OS-assigned).`);
  }
  return port;
}

export function baseUrl(host, port) {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `http://${formattedHost}:${port}`;
}

export function launchUrl(host, port) {
  return `${baseUrl(host, port)}/`;
}

function entryFor(repoRoot) {
  return join(repoRoot, SERVER_RELATIVE);
}

// ---------------------------------------------------------------------------
// Runtime profile config — safe KEY=VALUE lines, never evaluated as a shell
// ---------------------------------------------------------------------------
//
// Accepted grammar (one assignment per line; blank lines and lines starting
// with '#' are ignored):
//
//   KEY=value
//   KEY='single quoted value'          (literal; '\'' yields an apostrophe)
//   KEY="double quoted value"          (\" \\ \$ \` escapes only; no expansion)
//   KEY=$'ansi-c quoted value'         (bash printf %q legacy form)
//   KEY=unquoted\ escaped\ value
//   ... followed by optional whitespace and a '#' comment
//
// Values are never run through a shell: `$VAR`, `$(...)`, backticks and glob
// characters stay literal text. Only SHALL_ROOT, SHALL_NODE_BIN and SHALL_PORT
// are recognized; unknown/duplicate keys and malformed lines are rejected with
// bounded reason codes instead of being ignored.

// Legacy name kept for compatibility; resolution accepts VANTHOR_PROFILE_CONFIG
// first and falls back to this SHALL_ name (see resolveProfile / envAliases).
export const PROFILE_CONFIG_ENV = 'SHALL_PROFILE_CONFIG';
export const PROFILE_KEYS = Object.freeze(['SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT']);
const PROFILE_MAX_BYTES = 64 * 1024;
const PROFILE_PATH_CONTROL = /[\u0000-\u001f\u007f]/;

function profileError(message, reasonCode) {
  return new CliError(EXIT_CODES.usage, message, reasonCode);
}

function parseAnsiCQuote(text, quoteIndex, fail) {
  // quoteIndex points at the opening single quote of a $'...' word.
  let i = quoteIndex + 1;
  let out = '';
  // Bash emits non-ASCII bytes as octal/hex escapes in printf %q output.
  // Collect those raw bytes and decode them as UTF-8 together.
  const pendingBytes = [];
  const flushBytes = () => {
    if (pendingBytes.length === 0) return;
    out += Buffer.from(pendingBytes).toString('utf8');
    pendingBytes.length = 0;
  };
  const appendText = (chunk) => { flushBytes(); out += chunk; };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") { flushBytes(); return { value: out, nextIndex: i + 1 }; }
    if (ch !== '\\') { appendText(ch); i++; continue; }
    const escape = text[i + 1];
    if (escape === undefined) throw fail("unterminated $'...' quote.");
    switch (escape) {
      case 'a': appendText('\x07'); i += 2; break;
      case 'b': appendText('\b'); i += 2; break;
      case 'e': case 'E': appendText('\x1b'); i += 2; break;
      case 'f': appendText('\f'); i += 2; break;
      case 'n': appendText('\n'); i += 2; break;
      case 'r': appendText('\r'); i += 2; break;
      case 't': appendText('\t'); i += 2; break;
      case 'v': appendText('\v'); i += 2; break;
      case '\\': appendText('\\'); i += 2; break;
      case "'": appendText("'"); i += 2; break;
      case '"': appendText('"'); i += 2; break;
      case '?': appendText('?'); i += 2; break;
      case 'x': {
        const match = /^[0-9a-fA-F]{1,2}/.exec(text.slice(i + 2));
        if (!match) throw fail("invalid \\x escape in $'...' quote.");
        const byteValue = Number.parseInt(match[0], 16);
        if (byteValue >= 0x80) pendingBytes.push(byteValue);
        else appendText(String.fromCharCode(byteValue));
        i += 2 + match[0].length;
        break;
      }
      case 'u': case 'U': {
        const width = escape === 'u' ? 4 : 8;
        const match = new RegExp(`^[0-9a-fA-F]{1,${width}}`).exec(text.slice(i + 2));
        if (!match) throw fail(`invalid \\${escape} escape in $'...' quote.`);
        const codePoint = Number.parseInt(match[0], 16);
        if (codePoint > 0x10ffff) throw fail("invalid Unicode escape in $'...' quote.");
        appendText(String.fromCodePoint(codePoint));
        i += 2 + match[0].length;
        break;
      }
      case 'c': {
        const control = text[i + 2];
        if (control === undefined) throw fail("invalid \\c escape in $'...' quote.");
        appendText(String.fromCharCode(control.toUpperCase().charCodeAt(0) & 0x1f));
        i += 3;
        break;
      }
      default: {
        if (escape >= '0' && escape <= '7') {
          const match = /^[0-7]{1,3}/.exec(text.slice(i + 1));
          const byteValue = Number.parseInt(match[0], 8) & 0xff;
          if (byteValue >= 0x80) pendingBytes.push(byteValue);
          else appendText(String.fromCharCode(byteValue));
          i += 1 + match[0].length;
        } else {
          // Bash keeps an unrecognized escape as backslash + character.
          appendText(`\\${escape}`);
          i += 2;
        }
      }
    }
  }
  throw fail("unterminated $'...' quote.");
}

function parseProfileValue(text, lineNumber, source) {
  let i = 0;
  let value = '';
  const fail = (why) => profileError(`${source}: line ${lineNumber}: ${why}`, 'profile-syntax');
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      let j = i;
      while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
      if (j >= text.length) { i = j; break; }
      if (text[j] === '#') { i = j; break; }
      throw fail('unexpected text after the value (quote values that contain spaces).');
    }
    if (ch === '$' && text[i + 1] === "'") {
      const parsed = parseAnsiCQuote(text, i + 1, fail);
      value += parsed.value;
      i = parsed.nextIndex;
      continue;
    }
    if (ch === '$' && text[i + 1] === '"') { i++; continue; }
    if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end === -1) throw fail('unterminated single quote.');
      value += text.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      i++;
      let closed = false;
      while (i < text.length) {
        const c = text[i];
        if (c === '"') { closed = true; i++; break; }
        if (c === '\\') {
          const next = text[i + 1];
          if (next === undefined) throw fail('unterminated double quote.');
          if (next === '\\' || next === '"' || next === '$' || next === '`') value += next;
          else value += `\\${next}`;
          i += 2;
          continue;
        }
        value += c;
        i++;
      }
      if (!closed) throw fail('unterminated double quote.');
      continue;
    }
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) throw fail('dangling escape at end of line.');
      value += next;
      i += 2;
      continue;
    }
    value += ch;
    i++;
  }
  return value;
}

/** Parse profile config text. Pure: never touches the filesystem or a shell. */
export function parseProfileConfig(text, { source = 'profile config' } = {}) {
  if (typeof text !== 'string') throw profileError(`${source}: expected UTF-8 text.`, 'profile-syntax');
  if (text.length > PROFILE_MAX_BYTES) {
    throw profileError(`${source}: is larger than ${PROFILE_MAX_BYTES} bytes.`, 'profile-too-large');
  }
  if (text.includes('\0')) throw profileError(`${source}: contains a NUL byte.`, 'profile-syntax');
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const values = Object.create(null);
  const lines = body.split(/\r\n|\n|\r/);
  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    // Trim leading whitespace only: a trailing escaped space is part of a
    // shell-quoted value (bash printf %q emits '\ ' for it).
    const line = lines[index].replace(/^[ \t]+/, '');
    if (!line.trim() || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) {
      throw profileError(`${source}: line ${lineNumber}: expected KEY=VALUE.`, 'profile-syntax');
    }
    const key = line.slice(0, separator);
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
      throw profileError(`${source}: line ${lineNumber}: invalid key syntax.`, 'profile-syntax');
    }
    if (!PROFILE_KEYS.includes(key)) {
      throw profileError(`${source}: line ${lineNumber}: unsupported key ${key} (allowed: ${PROFILE_KEYS.join(', ')}).`, 'profile-unknown-key');
    }
    if (key in values) {
      throw profileError(`${source}: line ${lineNumber}: duplicate key ${key}.`, 'profile-duplicate-key');
    }
    values[key] = parseProfileValue(line.slice(separator + 1), lineNumber, source);
  }
  const keys = PROFILE_KEYS.filter((key) => key in values);
  if (keys.length === 0) {
    throw profileError(`${source}: no supported keys found (allowed: ${PROFILE_KEYS.join(', ')}).`, 'profile-empty');
  }
  const parsed = {};
  for (const key of keys) parsed[key] = values[key];
  return parsed;
}

/** Read and parse a profile config file. Returns its real path and values. */
export function loadProfileConfig(configPath, { cwd = process.cwd() } = {}) {
  const absolute = resolve(cwd, String(configPath));
  let fileStat;
  try {
    fileStat = statSync(absolute);
  } catch (error) {
    throw profileError(`Cannot read profile config ${absolute} (${error.code || 'error'}).`, 'profile-unreadable');
  }
  if (!fileStat.isFile()) {
    throw profileError(`Profile config ${absolute} is not a regular file.`, 'profile-unreadable');
  }
  if (fileStat.size > PROFILE_MAX_BYTES) {
    throw profileError(`Profile config ${absolute} is larger than ${PROFILE_MAX_BYTES} bytes.`, 'profile-too-large');
  }
  let text;
  try {
    text = readFileSync(absolute, 'utf8');
  } catch (error) {
    throw profileError(`Cannot read profile config ${absolute} (${error.code || 'error'}).`, 'profile-unreadable');
  }
  const path = realpathSync(absolute);
  // Resolve relative SHALL_ROOT/SHALL_NODE_BIN values against the config path
  // the caller named (not its symlink target), which is what the operator can
  // compute against. `path` itself is canonical for diagnostics.
  return { path, dir: dirname(absolute), values: parseProfileConfig(text, { source: `profile config ${path}` }) };
}

function profilePathCandidate(raw, configDir, label, reasonCode) {
  if (typeof raw !== 'string' || raw.trim() === '' || PROFILE_PATH_CONTROL.test(raw)) {
    throw profileError(`${label} must be a non-empty path without control characters (absolute, or relative to the profile config directory).`, reasonCode);
  }
  if (raw === '~' || raw.startsWith('~/')) {
    throw profileError(`${label} starts with '~': tilde expansion is never performed; use an absolute path (or a path relative to the profile config directory).`, reasonCode);
  }
  return isAbsolute(raw) ? raw : resolve(configDir, raw);
}

/** Validate SHALL_ROOT: directory + this checkout's local-runtime entry. */
export function resolveProfileRoot(raw, { configDir = process.cwd() } = {}) {
  const candidate = profilePathCandidate(raw, configDir, 'SHALL_ROOT', 'profile-root-invalid');
  let root;
  try {
    root = realpathSync(candidate);
  } catch (error) {
    throw profileError(`SHALL_ROOT is not accessible: ${candidate} (${error.code || 'error'}).`, 'profile-root-invalid');
  }
  let rootStat;
  try {
    rootStat = statSync(root);
  } catch (error) {
    throw profileError(`SHALL_ROOT cannot be inspected: ${root} (${error.code || 'error'}).`, 'profile-root-invalid');
  }
  if (!rootStat.isDirectory()) {
    throw profileError(`SHALL_ROOT is not a directory: ${root}.`, 'profile-root-invalid');
  }
  const entry = entryFor(root);
  let entryStat = null;
  try { entryStat = statSync(entry); } catch { /* missing entry */ }
  if (!entryStat || !entryStat.isFile()) {
    throw profileError(`SHALL_ROOT does not contain the local-runtime entry (${SERVER_RELATIVE}): ${root}.`, 'profile-entry-missing');
  }
  return root;
}

/** Validate SHALL_NODE_BIN: executable file that answers "node --version" >= MIN_NODE. */
export function resolveProfileNodeBin(raw, { configDir = process.cwd() } = {}) {
  const candidate = profilePathCandidate(raw, configDir, 'SHALL_NODE_BIN', 'profile-node-invalid');
  let bin;
  try {
    bin = realpathSync(candidate);
  } catch (error) {
    throw profileError(`SHALL_NODE_BIN is not accessible: ${candidate} (${error.code || 'error'}).`, 'profile-node-invalid');
  }
  let binStat;
  try {
    binStat = statSync(bin);
  } catch (error) {
    throw profileError(`SHALL_NODE_BIN cannot be inspected: ${bin} (${error.code || 'error'}).`, 'profile-node-invalid');
  }
  if (!binStat.isFile()) {
    throw profileError(`SHALL_NODE_BIN is not a regular file: ${bin}.`, 'profile-node-invalid');
  }
  try {
    accessSync(bin, constants.X_OK);
  } catch {
    throw profileError(`SHALL_NODE_BIN is not executable: ${bin}.`, 'profile-node-not-executable');
  }
  let probe;
  try {
    probe = spawnSync(bin, ['--version'], {
      encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    throw profileError(`SHALL_NODE_BIN could not be probed: ${bin} (${error.code || 'error'}).`, 'profile-node-invalid');
  }
  if (probe.error || probe.status !== 0) {
    throw profileError(`SHALL_NODE_BIN did not run "node --version": ${bin}.`, 'profile-node-invalid');
  }
  const match = String(probe.stdout ?? '').trim().match(/^v(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw profileError(`SHALL_NODE_BIN is not a Node.js executable (unexpected --version output): ${bin}.`, 'profile-node-invalid');
  }
  const version = `${match[1]}.${match[2]}.${match[3]}`;
  if (!nodeVersionAtLeast(version, MIN_NODE)) {
    throw profileError(`SHALL_NODE_BIN is Node ${version}; this workspace requires >=${MIN_NODE.join('.')} (${bin}).`, 'profile-node-version');
  }
  return { path: bin, version };
}

/** Validate SHALL_PORT: integer 0..65535 (0 = OS-assigned). */
export function resolveProfilePort(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text) || Number(text) > 65535) {
    throw profileError(`Invalid SHALL_PORT "${raw}": expected an integer from 0 to 65535 (0 = OS-assigned).`, 'profile-port-invalid');
  }
  return Number(text);
}

/**
 * Resolve the active runtime profile, if any. An explicit --profile-config path
 * wins over VANTHOR_PROFILE_CONFIG (legacy fallback: SHALL_PROFILE_CONFIG).
 * Relative SHALL_ROOT / SHALL_NODE_BIN values resolve against the profile
 * config file's directory; '~' is not expanded. The profile file's own keys
 * (SHALL_ROOT, SHALL_NODE_BIN, SHALL_PORT) are a data format and stay legacy.
 */
export function resolveProfile({ profileConfig, env = process.env, cwd = process.cwd() } = {}) {
  const flagValue = typeof profileConfig === 'string' ? profileConfig : undefined;
  const envConfig = resolveEnv(env, 'PROFILE_CONFIG');
  const envValue = typeof envConfig === 'string' && envConfig.trim() !== ''
    ? envConfig
    : undefined;
  const source = flagValue !== undefined ? 'flag' : (envValue !== undefined ? 'env' : null);
  if (source === null) return null;
  const loaded = loadProfileConfig(source === 'flag' ? flagValue : envValue, { cwd });
  const profile = {
    source,
    path: loaded.path,
    keys: PROFILE_KEYS.filter((key) => key in loaded.values),
    repoRoot: null,
    nodePath: null,
    nodeVersion: null,
    port: null,
  };
  if (loaded.values.SHALL_ROOT !== undefined) {
    profile.repoRoot = resolveProfileRoot(loaded.values.SHALL_ROOT, { configDir: loaded.dir });
  }
  if (loaded.values.SHALL_NODE_BIN !== undefined) {
    const node = resolveProfileNodeBin(loaded.values.SHALL_NODE_BIN, { configDir: loaded.dir });
    profile.nodePath = node.path;
    profile.nodeVersion = node.version;
  }
  if (loaded.values.SHALL_PORT !== undefined) {
    profile.port = resolveProfilePort(loaded.values.SHALL_PORT);
  }
  return profile;
}

/** JSON-safe diagnostics for a resolved profile (paths and keys only, no raw text). */
export function profileDiagnostics(profile) {
  if (!profile) return null;
  return {
    source: profile.source,
    path: profile.path,
    keys: [...profile.keys],
    root: profile.repoRoot,
    nodePath: profile.nodePath,
    nodeVersion: profile.nodeVersion,
    port: profile.port,
  };
}

// ---------------------------------------------------------------------------
// PID/port metadata
// ---------------------------------------------------------------------------

function metadataProblem(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'metadata must be a JSON object';
  if (meta.schema !== 1) return 'unsupported metadata schema';
  if (!Number.isInteger(meta.pid) || meta.pid <= 0) return 'pid must be a positive integer';
  if (meta.state !== 'starting' && meta.state !== 'running') return 'state must be "starting" or "running"';
  if (typeof meta.host !== 'string' || !isLoopbackHost(meta.host)) return 'host must be a loopback address';
  if (typeof meta.repoRoot !== 'string' || !isAbsolute(meta.repoRoot)) return 'repoRoot must be an absolute path';
  if (typeof meta.entry !== 'string' || !isAbsolute(meta.entry)) return 'entry must be an absolute path';
  if (meta.entry !== entryFor(meta.repoRoot)) return 'entry does not match repoRoot';
  if (meta.nodePath !== undefined && (typeof meta.nodePath !== 'string' || !isAbsolute(meta.nodePath))) {
    return 'nodePath must be an absolute path';
  }
  if (!Number.isInteger(meta.requestedPort) || meta.requestedPort < 0 || meta.requestedPort > 65535) {
    return 'requestedPort must be an integer from 0 to 65535';
  }
  if (typeof meta.cockpitAutostart !== 'boolean') return 'cockpitAutostart must be a boolean';
  if (typeof meta.startedAt !== 'string' || Number.isNaN(Date.parse(meta.startedAt))) return 'startedAt must be an ISO timestamp';
  if (meta.state === 'starting') {
    if (meta.port !== null) return 'starting metadata must not claim a bound port';
    if (meta.url !== null) return 'starting metadata must not claim a URL';
  } else {
    if (!Number.isInteger(meta.port) || meta.port < 1 || meta.port > 65535) return 'running metadata must have a bound port';
    if (meta.url !== launchUrl(meta.host, meta.port)) return 'url does not match host and port';
  }
  return null;
}

export function validateMetadata(meta) {
  return metadataProblem(meta);
}

/** Atomic write (same-directory temp file + fsync + rename), mode 0600. */
export function writeMetadataAtomic(pidFile, metadata) {
  const problem = metadataProblem(metadata);
  if (problem) throw new CliError(EXIT_CODES.error, `Refusing to write invalid PID metadata: ${problem}`);
  mkdirSync(dirname(pidFile), { recursive: true, mode: 0o700 });
  const tmp = `${pidFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: 'utf8' });
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tmp, 0o600);
    renameSync(tmp, pidFile);
    try {
      const dirFd = openSync(dirname(pidFile), 'r');
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } catch { /* directory fsync is best-effort on platforms that do not support it */ }
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

export function readPidFile(pidFile) {
  let raw;
  try {
    raw = readFileSync(pidFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, metadata: null, error: null };
    return { exists: true, metadata: null, error: `cannot read PID file (${error.code || error.message})` };
  }
  let metadata;
  try {
    metadata = JSON.parse(raw);
  } catch {
    return { exists: true, metadata: null, error: 'PID file is not valid JSON' };
  }
  const problem = metadataProblem(metadata);
  if (problem) return { exists: true, metadata: null, error: problem };
  return { exists: true, metadata, error: null };
}

function removePidFileForPid(pidFile, pid) {
  const info = readPidFile(pidFile);
  if (!info.exists) return { removed: false, alreadyGone: true };
  if (info.error) return { removed: false, error: info.error };
  if (info.metadata.pid !== pid) return { removed: false, changed: true };
  try {
    unlinkSync(pidFile);
    return { removed: true };
  } catch (error) {
    if (error.code === 'ENOENT') return { removed: false, alreadyGone: true };
    return { removed: false, error: error.code || error.message };
  }
}

// ---------------------------------------------------------------------------
// Process identity + health
// ---------------------------------------------------------------------------

function readProcessState(pid) {
  // Linux exposes the state without spawning a helper. The comm field can
  // contain spaces and parentheses, so parse only the fields after the final
  // ")".
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const close = stat.lastIndexOf(')');
      if (close !== -1) {
        const state = stat.slice(close + 1).trim().split(/\s+/)[0];
        if (state) return state;
      }
    } catch { /* fall through to ps */ }
  }
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'stat='], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim().charAt(0) || null;
  } catch {
    return null;
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return false;
  }
  // In a container an orphaned runtime can be reparented to a PID 1 that does
  // not reap it. kill(pid, 0) and ps still see that zombie, but it is dead and
  // can no longer run or act on signals. Treat it as exited so waitForExit
  // succeeds instead of falling into the SIGKILL ownership guard for a zombie.
  const state = readProcessState(pid);
  return state !== 'Z' && state !== 'X' && state !== 'x';
}

export function readProcessCommand(pid) {
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}

/**
 * True only when the command line runs this checkout's server entry as the
 * first argument of a Node executable. The health probe supplies the second,
 * independent identity check for stop/start decisions.
 */
export function isLocalRuntimeCommand(command, repoRoot = REPO_ROOT, nodePath = undefined) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const expected = entryFor(repoRoot);
  const match = command.trimStart().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))\s+/);
  if (!match) return false;
  const executable = match[1] ?? match[2] ?? match[3];
  const exeBase = basename(executable.replaceAll('\\', '/')).toLowerCase();
  const nodeLike = exeBase === 'node' || exeBase === 'nodejs' || exeBase === 'node.exe'
    || (isAbsolute(executable) && resolve(executable) === resolve(process.execPath))
    || (isAbsolute(executable) && typeof nodePath === 'string' && isAbsolute(nodePath)
      && resolve(executable) === resolve(nodePath));
  if (!nodeLike) return false;
  const remainder = command.trimStart().slice(match[0].length).replace(/^["']/, '');
  return remainder === expected
    || remainder.startsWith(`${expected} `)
    || remainder.startsWith(`${expected}\t`)
    || remainder.startsWith(`${expected}"`)
    || remainder.startsWith(`${expected}'`);
}

export async function probeHealth({ host, port, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, fetchImpl = fetch }) {
  const url = `${baseUrl(host, port)}/api/v1/health`;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { accept: 'application/json', 'user-agent': userAgent(VERSION, 'operations-cli') },
      signal: AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs))),
    });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const body = await res.json();
    // Accept the canonical Vanthor family (Vanthor, Vanthor Dev, Vanthor Beta)
    // and the legacy Shall Control Center family during the upgrade. The last
    // legacy literal is kept exactly once because the macOS packaging helper
    // rewrites it for the Development channel; it is redundant with the
    // allowlist but preserves that packaging contract.
    if (!body || body.status !== 'ok' || (!isAcceptedHealthAppName(body.app) && body.app !== 'Shall Control Center')) {
      return { ok: false, reason: 'unexpected health payload' };
    }
    return { ok: true, version: typeof body.version === 'string' ? body.version : null };
  } catch (error) {
    const code = error?.cause?.code || error?.code;
    const reason = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? 'timeout'
      : (code || 'request failed');
    return { ok: false, reason };
  }
}

// ---------------------------------------------------------------------------
// Exclusive operations lock
// ---------------------------------------------------------------------------

function acquireLock(paths) {
  mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
  const lockPath = paths.lockFile;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      return {
        path: lockPath,
        release() {
          try {
            const owner = JSON.parse(readFileSync(lockPath, 'utf8'));
            if (owner.pid === process.pid) unlinkSync(lockPath);
          } catch { /* lock already gone */ }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw new CliError(EXIT_CODES.refused, `Cannot create operations lock ${lockPath}: ${error.code || error.message}`);
      }
      let owner = null;
      try { owner = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { owner = null; }
      if (owner && Number.isInteger(owner.pid) && owner.pid > 0) {
        if (isPidAlive(owner.pid)) {
          throw new CliError(EXIT_CODES.refused,
            `Another ${displayName} command is already in progress (pid ${owner.pid}); retry when it finishes.`);
        }
        try { unlinkSync(lockPath); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        continue;
      }
      let ageMs = 0;
      try { ageMs = Date.now() - statSync(lockPath).mtimeMs; } catch { /* vanished */ }
      if (ageMs < 5000) {
        throw new CliError(EXIT_CODES.refused,
          `Another ${displayName} command appears to be starting (lock file ${lockPath}); retry shortly.`);
      }
      try { unlinkSync(lockPath); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
  }
  throw new CliError(EXIT_CODES.refused, `Could not acquire the operations lock at ${lockPath}.`);
}

async function withLock(paths, fn) {
  const lock = acquireLock(paths);
  try { return await fn(); } finally { lock.release(); }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(100);
  }
  return !isPidAlive(pid);
}

async function terminateSpawnedChild(pid, timeoutMs = 5000) {
  if (!isPidAlive(pid)) return;
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  if (await waitForExit(pid, timeoutMs)) return;
  // This PID was created by this invocation moments ago and is still our
  // unreaped child; it is safe to escalate on the exact pid.
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  await waitForExit(pid, 2000);
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export async function getRuntimeStatus({
  paths = resolvePaths(),
  repoRoot = REPO_ROOT,
  fetchImpl = fetch,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  const base = {
    pidFile: paths.pidFile,
    root: repoRoot,
    repoRoot,
    running: false,
    state: 'not-managed',
    pid: null,
    port: null,
    host: null,
    url: null,
  };
  const info = readPidFile(paths.pidFile);
  if (!info.exists) {
    return { ...base, reasonCode: 'no-pid-file', reason: 'no PID file' };
  }
  if (info.error) {
    return { ...base, state: 'invalid', reasonCode: 'invalid-metadata', reason: info.error };
  }
  const meta = info.metadata;
  const fromMeta = {
    ...base,
    state: 'stale',
    pid: meta.pid,
    port: meta.port,
    host: meta.host,
    url: meta.url,
  };
  if (meta.repoRoot !== repoRoot || meta.entry !== entryFor(repoRoot)) {
    return { ...fromMeta, reasonCode: 'metadata-mismatch', reason: 'PID file belongs to a different repository or entry path' };
  }
  if (!isPidAlive(meta.pid)) {
    return { ...fromMeta, reasonCode: 'not-running', reason: `PID ${meta.pid} is not running` };
  }
  if (!isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot, meta.nodePath)) {
    return { ...fromMeta, reasonCode: 'command-mismatch', reason: `PID ${meta.pid} is alive, but its command is not this local-runtime server` };
  }
  if (meta.port === null) {
    return { ...fromMeta, state: 'starting', reasonCode: 'not-ready', reason: 'managed process is alive but has not recorded a bound port yet' };
  }
  const health = await probeHealth({ host: meta.host, port: meta.port, timeoutMs: probeTimeoutMs, fetchImpl });
  if (!health.ok) {
    return { ...fromMeta, state: 'unhealthy', reasonCode: 'health-failed', reason: `process is alive but health check failed (${health.reason})` };
  }
  return { ...fromMeta, state: 'running', running: true, health: { ok: true, version: health.version ?? null } };
}

function statusResult(status) {
  const code = status.state === 'running' ? EXIT_CODES.ok : EXIT_CODES.error;
  const json = { ok: code === 0, command: 'status', code, ...status };
  let text;
  if (status.state === 'running') {
    text = [
      `${displayName}: running (healthy)`,
      `  pid: ${status.pid}`,
      `  url: ${status.url}`,
      `  pid file: ${status.pidFile}`,
      `  health: ok${status.health?.version ? ` (version ${status.health.version})` : ''}`,
    ].join('\n');
  } else if (status.state === 'not-managed') {
    text = `${displayName}: not managed (no PID file at ${status.pidFile})`;
  } else {
    text = [
      `${displayName}: ${status.state} - ${status.reason}`,
      `  pid file: ${status.pidFile}`,
      ...(status.pid ? [`  pid: ${status.pid}`] : []),
      ...(status.url ? [`  expected url: ${status.url}`] : []),
    ].join('\n');
  }
  return { code, stream: 'stdout', text, json };
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function readLogSlice(logFile, offset) {
  try {
    const fd = openSync(logFile, 'r');
    try {
      const size = fstatSync(fd).size;
      let start = offset > size ? 0 : offset;
      if (size - start > 256 * 1024) start = Math.max(0, size - 256 * 1024);
      const length = size - start;
      if (length <= 0) return '';
      const buffer = Buffer.alloc(length);
      readSync(fd, buffer, 0, length, start);
      return buffer.toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}

export function parsePortFromServerLog(text) {
  let found = null;
  for (const line of String(text).split(/\r?\n/)) {
    // Runtime logs already written by older builds say "Shall Control Center";
    // newer ones say "Vanthor". Both are the same local-runtime startup line.
    if ((!line.includes(displayName) && !line.includes(oldName)) || !line.includes('(bound ')) continue;
    const match = line.match(/https?:\/\/\S+:(\d+)\//);
    if (match) found = Number(match[1]);
  }
  return found;
}

function failureResult(command, code, text, json) {
  return { code, stream: 'stderr', text, json: { ok: false, command, code, ...json } };
}

function checkTimeout(timeoutMs, flagName = '--timeout') {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300_000) {
    throw new CliError(EXIT_CODES.usage, `Invalid ${flagName}: expected an integer from 100 to 300000 milliseconds.`);
  }
}

/**
 * Fail closed before creating anything when the data/run/log directories are
 * unusable (for example, a path that is a regular file or is not writable).
 * Read-only commands (status/logs/doctor) do not call this.
 */
export function validateRuntimePaths(paths) {
  const targets = [['data', paths.dataDir], ['run', paths.runDir], ['log', paths.logDir]];
  for (const [name, dir] of targets) {
    const inspected = inspectWritableDirectory(dir);
    if (!inspected.ok) {
      throw new CliError(EXIT_CODES.usage,
        `Invalid ${name} directory ${dir}: ${inspected.detail}`,
        `invalid-${name}-dir`);
    }
  }
}

async function startCore({
  env, paths, repoRoot, port, host, timeoutMs, cockpitAutostart, fetchImpl, nodePath = process.execPath,
}) {
  const entry = entryFor(repoRoot);
  if (!existsSync(entry)) {
    throw new CliError(EXIT_CODES.error, `Cannot start: runtime entry not found at ${entry}`);
  }

  const existing = readPidFile(paths.pidFile);
  let replacedStalePid = null;
  if (existing.error) {
    return failureResult('start', EXIT_CODES.refused,
      `Refusing to start: PID file ${paths.pidFile} is invalid (${existing.error}). Inspect or remove it manually; no process was signaled.`,
      {
        state: 'invalid', reasonCode: 'invalid-metadata', reason: existing.error, pidFile: paths.pidFile,
        requestedPort: port, root: repoRoot, repoRoot,
      });
  }
  if (existing.exists) {
    const meta = existing.metadata;
    if (meta.repoRoot !== repoRoot || meta.entry !== entry) {
      return failureResult('start', EXIT_CODES.refused,
        `Refusing to start: PID file ${paths.pidFile} belongs to a different repository or entry (${meta.entry}).${meta.port !== null ? ` Its recorded endpoint is ${meta.url} (port ${meta.port}).` : ''} Inspect it manually; no process was signaled.`,
        {
          state: 'refused', reasonCode: 'metadata-mismatch', reason: 'PID file belongs to a different repository or entry path',
          pid: meta.pid, pidFile: paths.pidFile, requestedPort: port,
          port: meta.port, actualPort: meta.port, host: meta.host, url: meta.url,
          root: repoRoot, repoRoot, recordedRoot: meta.repoRoot, recordedEntry: meta.entry,
        });
    }
    if (isPidAlive(meta.pid)) {
      if (!isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot, meta.nodePath)) {
        return failureResult('start', EXIT_CODES.refused,
          `Refusing to start: PID file references live PID ${meta.pid}, whose command is not this local-runtime server. No signal was sent; inspect/remove ${paths.pidFile} manually.`,
          {
            state: 'refused', reasonCode: 'command-mismatch', reason: 'PID file references a live process that is not this local-runtime server',
            pid: meta.pid, pidFile: paths.pidFile, requestedPort: port,
            port: meta.port, actualPort: meta.port, host: meta.host, url: meta.url,
            root: repoRoot, repoRoot,
          });
      }
      const health = meta.port === null
        ? { ok: false, reason: 'metadata has no bound port yet' }
        : await probeHealth({ host: meta.host, port: meta.port, timeoutMs: DEFAULT_PROBE_TIMEOUT_MS, fetchImpl });
      if (health.ok) {
        const url = launchUrl(meta.host, meta.port);
        return {
          code: EXIT_CODES.alreadyRunning,
          stream: 'stderr',
          text: `${displayName} is already running (pid ${meta.pid}) at ${url}. Refusing to start a second managed instance.`,
          json: {
            ok: false, command: 'start', code: EXIT_CODES.alreadyRunning, state: 'running', alreadyRunning: true,
            reused: true, pid: meta.pid, port: meta.port, actualPort: meta.port, requestedPort: port,
            host: meta.host, url, root: repoRoot, repoRoot, pidFile: paths.pidFile, reasonCode: 'already-running',
          },
        };
      }
      return failureResult('start', EXIT_CODES.refused,
        `Refusing to start: managed process pid ${meta.pid} is alive but health did not match its metadata (${health.reason}). Refusing to start a second instance; run status/logs or stop it first.`,
        {
          state: 'unhealthy', alreadyRunning: false, reasonCode: 'existing-unhealthy', reason: health.reason,
          pid: meta.pid, port: meta.port, actualPort: meta.port, requestedPort: port,
          host: meta.host, url: meta.url, root: repoRoot, repoRoot, pidFile: paths.pidFile,
        });
    }
    replacedStalePid = meta.pid;
  }

  mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.logDir, { recursive: true, mode: 0o700 });
  let logFd;
  try {
    logFd = openSync(paths.logFile, 'a', 0o600);
    try { chmodSync(paths.logFile, 0o600); } catch { /* best effort */ }
  } catch (error) {
    throw new CliError(EXIT_CODES.error, `Cannot open runtime log ${paths.logFile}: ${error.code || error.message}`);
  }
  let logOffset = 0;
  try { logOffset = fstatSync(logFd).size; } catch { logOffset = 0; }

  const childEnv = {
    ...env,
    SHALL_DATA_DIR: paths.dataDir,
    SHALL_HOST: host,
    SHALL_COCKPIT_AUTOSTART: cockpitAutostart ? '1' : '0',
    PORT: String(port),
  };

  let child;
  try {
    child = spawn(nodePath, [entry, '--port', String(port)], {
      cwd: repoRoot,
      env: childEnv,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
  } catch (error) {
    try { closeSync(logFd); } catch { /* ignore */ }
    throw new CliError(EXIT_CODES.error, `Could not spawn local runtime: ${error.message}`);
  }
  try { closeSync(logFd); } catch { /* ignore */ }

  let spawnError = null;
  let exitInfo = null;
  child.once('error', (error) => { spawnError = error; });
  child.once('exit', (code, signal) => { exitInfo = { code, signal }; });

  if (!child.pid) {
    await sleep(50);
    throw new CliError(EXIT_CODES.error, `Could not spawn local runtime: ${spawnError?.message ?? 'spawn returned no pid'}`);
  }

  const startedAt = new Date().toISOString();
  const metadata = {
    schema: 1,
    pid: child.pid,
    port: null,
    requestedPort: port,
    host,
    url: null,
    repoRoot,
    entry,
    state: 'starting',
    startedAt,
    cockpitAutostart: Boolean(cockpitAutostart),
    nodePath,
  };

  try {
    writeMetadataAtomic(paths.pidFile, metadata);
  } catch (error) {
    await terminateSpawnedChild(child.pid, 5000);
    try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }
    throw new CliError(EXIT_CODES.error,
      `Could not write PID metadata ${paths.pidFile}: ${error.message}. The spawned runtime was terminated.`);
  }

  let actualPort = null;
  let health = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exitInfo) break;
    if (!isPidAlive(child.pid)) {
      await sleep(25);
      if (exitInfo) break;
    }
    if (actualPort === null) {
      const parsed = parsePortFromServerLog(readLogSlice(paths.logFile, logOffset));
      if (parsed !== null) actualPort = parsed;
    }
    if (actualPort !== null) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const probe = await probeHealth({
        host, port: actualPort, fetchImpl,
        timeoutMs: Math.max(100, Math.min(1000, remaining)),
      });
      if (probe.ok) { health = probe; break; }
    }
    await sleep(100);
  }

  if (!health) {
    const earlyExit = exitInfo;
    await terminateSpawnedChild(child.pid, 5000);
    const removal = removePidFileForPid(paths.pidFile, child.pid);
    try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }
    const why = earlyExit
      ? `Runtime exited during startup (code ${earlyExit.code ?? 'none'}${earlyExit.signal ? `, signal ${earlyExit.signal}` : ''}).`
      : `Runtime did not become healthy within ${timeoutMs}ms.`;
    return failureResult('start', EXIT_CODES.error,
      `${why} See log: ${paths.logFile}`,
      {
        state: 'failed', reasonCode: earlyExit ? 'exited-during-start' : 'start-timeout',
        logFile: paths.logFile, pidFile: paths.pidFile, pidFileRemoved: Boolean(removal.removed || removal.alreadyGone),
        pid: child.pid, port: actualPort, requestedPort: port, root: repoRoot, repoRoot, nodePath,
      });
  }

  const url = launchUrl(host, actualPort);
  const finalMetadata = {
    ...metadata,
    port: actualPort,
    url,
    state: 'running',
    readyAt: new Date().toISOString(),
  };
  try {
    writeMetadataAtomic(paths.pidFile, finalMetadata);
  } catch (error) {
    await terminateSpawnedChild(child.pid, 5000);
    removePidFileForPid(paths.pidFile, child.pid);
    try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }
    throw new CliError(EXIT_CODES.error,
      `Could not finalize PID metadata ${paths.pidFile}: ${error.message}. The spawned runtime was terminated.`);
  }

  try { child.removeAllListeners(); child.unref(); } catch { /* ignore */ }

  const lines = [];
  if (replacedStalePid !== null) lines.push(`Replaced stale PID file from pid ${replacedStalePid} (process was not running).`);
  lines.push(`${displayName} started (pid ${child.pid}).`);
  lines.push(`Launch URL: ${url}`);
  if (port === 0) lines.push(`OS-assigned port: ${actualPort}.`);
  else if (actualPort !== port) lines.push(`Requested port ${port} was busy; the runtime selected ${actualPort} (nothing was terminated).`);
  lines.push(`PID file: ${paths.pidFile} (mode 0600)`);
  lines.push(`Log file: ${paths.logFile}`);

  return {
    code: EXIT_CODES.ok,
    stream: 'stdout',
    text: lines.join('\n'),
    json: {
      ok: true, command: 'start', code: EXIT_CODES.ok, state: 'running',
      pid: child.pid, port: actualPort, actualPort, requestedPort: port, host, url,
      root: repoRoot, repoRoot, nodePath,
      pidFile: paths.pidFile, logFile: paths.logFile,
      cockpitAutostart: Boolean(cockpitAutostart), startedAt,
      stalePidReplaced: replacedStalePid,
    },
  };
}

export async function startRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  port, host, profilePort, timeoutMs = DEFAULT_START_TIMEOUT_MS, cockpitAutostart = false,
  fetchImpl = fetch, nodePath = process.execPath,
} = {}) {
  const resolvedPort = resolvePort(port, env, profilePort);
  const resolvedHost = host === undefined ? resolveHost(undefined, env) : normalizeHost(host);
  if (!isLoopbackHost(resolvedHost)) {
    throw new CliError(EXIT_CODES.usage, `Refusing host "${resolvedHost}": only loopback hosts are managed.`);
  }
  if (typeof nodePath !== 'string' || !isAbsolute(nodePath)) {
    throw new CliError(EXIT_CODES.usage, `Invalid node executable path "${nodePath}": expected an absolute path.`, 'invalid-node-path');
  }
  checkTimeout(timeoutMs);
  validateRuntimePaths(paths);
  return withLock(paths, () => startCore({
    env, paths, repoRoot, port: resolvedPort, host: resolvedHost,
    timeoutMs, cockpitAutostart: Boolean(cockpitAutostart), fetchImpl, nodePath,
  }));
}

// ---------------------------------------------------------------------------
// Stop
// ---------------------------------------------------------------------------

async function stopCore({
  paths, repoRoot, timeoutMs, force = false, fetchImpl = fetch,
}) {
  const info = readPidFile(paths.pidFile);
  if (!info.exists) {
    return {
      code: EXIT_CODES.ok,
      stream: 'stdout',
      text: `${displayName} is not managed (no PID file at ${paths.pidFile}); nothing to stop.`,
      json: {
        ok: true, command: 'stop', code: EXIT_CODES.ok, state: 'not-managed',
        stopped: false, removedStale: false, pidFile: paths.pidFile, reasonCode: 'no-pid-file',
      },
    };
  }
  if (info.error) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop: PID file ${paths.pidFile} is invalid (${info.error}). No process was signaled; inspect/remove it manually.`,
      { state: 'invalid', reasonCode: 'invalid-metadata', reason: info.error, pidFile: paths.pidFile });
  }
  const meta = info.metadata;
  const entry = entryFor(repoRoot);
  if (meta.repoRoot !== repoRoot || meta.entry !== entry) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop PID ${meta.pid}: PID file metadata belongs to a different repository or entry. No signal was sent; PID file left at ${paths.pidFile}.`,
      {
        state: 'refused', reasonCode: 'metadata-mismatch', reason: 'PID file belongs to a different repository or entry path',
        pid: meta.pid, pidFile: paths.pidFile, port: meta.port, host: meta.host, url: meta.url,
        root: repoRoot, repoRoot, recordedRoot: meta.repoRoot,
      });
  }
  if (!isPidAlive(meta.pid)) {
    const removal = removePidFileForPid(paths.pidFile, meta.pid);
    if (removal.removed || removal.alreadyGone) {
      return {
        code: EXIT_CODES.ok,
        stream: 'stdout',
        text: `Managed process is not running (stale PID file for pid ${meta.pid}); removed stale PID file.`,
        json: {
          ok: true, command: 'stop', code: EXIT_CODES.ok, state: 'stale-removed',
          stopped: false, removedStale: true, pid: meta.pid, pidFile: paths.pidFile, removedPidFile: true,
        },
      };
    }
    return failureResult('stop', EXIT_CODES.error,
      `Managed process is not running, but the stale PID file ${paths.pidFile} could not be removed (${removal.error || 'it changed'}).`,
      { state: 'stale-removal-failed', stopped: false, pid: meta.pid, pidFile: paths.pidFile, reasonCode: 'pidfile-removal-failed', reason: removal.error || 'PID file changed' });
  }
  if (!isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot, meta.nodePath)) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop PID ${meta.pid}: its command line is not this local-runtime server. No signal was sent; PID file left at ${paths.pidFile}.`,
      { state: 'refused', reasonCode: 'command-mismatch', reason: 'PID is alive but its command is not this local-runtime server', pid: meta.pid, pidFile: paths.pidFile });
  }

  const health = meta.port === null
    ? { ok: false, reason: 'metadata has no bound port yet' }
    : await probeHealth({ host: meta.host, port: meta.port, timeoutMs: DEFAULT_PROBE_TIMEOUT_MS, fetchImpl });
  if (!health.ok && !force) {
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to stop PID ${meta.pid}: health check did not match PID metadata (${health.reason}). No signal was sent. If you have confirmed this is your runtime, retry with --force (still command- and metadata-verified, never a broad kill).`,
      {
        state: 'refused', reasonCode: 'health-failed', reason: health.reason,
        pid: meta.pid, port: meta.port, host: meta.host, url: meta.url,
        pidFile: paths.pidFile, healthVerified: false,
      });
  }

  let alreadyGone = false;
  const current = readPidFile(paths.pidFile);
  if (!isPidAlive(meta.pid)) {
    alreadyGone = true;
  } else if (!current.exists || current.error || current.metadata.pid !== meta.pid
    || !isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot, meta.nodePath)) {
    // Re-check after the health probe so a process that exited and a PID that
    // was reused in the meantime cannot receive the signal.
    return failureResult('stop', EXIT_CODES.refused,
      `Refusing to signal PID ${meta.pid}: ownership could not be re-verified after the health probe. No signal was sent; PID file left at ${paths.pidFile}.`,
      { state: 'refused', reasonCode: 'reverify-failed', reason: 'PID could not be re-verified before SIGTERM', pid: meta.pid, pidFile: paths.pidFile });
  } else {
    try {
      process.kill(meta.pid, 'SIGTERM');
    } catch (error) {
      if (error.code === 'ESRCH') alreadyGone = true;
      else {
        return failureResult('stop', EXIT_CODES.refused,
          `Could not send SIGTERM to PID ${meta.pid}: ${error.code || error.message}. PID file left at ${paths.pidFile}.`,
          { state: 'failed', reasonCode: 'signal-failed', reason: error.code || error.message, pid: meta.pid, pidFile: paths.pidFile });
      }
    }
  }

  let exited = alreadyGone || await waitForExit(meta.pid, timeoutMs);
  let hardKilled = false;

  if (!exited) {
    // SIGKILL is allowed only while the same PID still passes the command and
    // metadata ownership checks. A reused or foreign PID is never force-killed.
    const again = readPidFile(paths.pidFile);
    const stillOurs = again.exists && !again.error
      && again.metadata.pid === meta.pid
      && again.metadata.repoRoot === repoRoot
      && again.metadata.entry === entry
      && isLocalRuntimeCommand(readProcessCommand(meta.pid), repoRoot, again.metadata.nodePath);
    if (!stillOurs) {
      return failureResult('stop', EXIT_CODES.refused,
        `PID ${meta.pid} did not exit after SIGTERM and could not be re-verified as this local-runtime server; refusing SIGKILL. Inspect manually; PID file left at ${paths.pidFile}.`,
        { state: 'refused', reasonCode: 'reverify-failed', reason: 'PID could not be re-verified before SIGKILL', pid: meta.pid, pidFile: paths.pidFile });
    }
    try {
      process.kill(meta.pid, 'SIGKILL');
      hardKilled = true;
    } catch (error) {
      if (error.code === 'ESRCH') exited = true;
      else {
        return failureResult('stop', EXIT_CODES.error,
          `Could not send SIGKILL to PID ${meta.pid}: ${error.code || error.message}. PID file left at ${paths.pidFile}.`,
          { state: 'failed', reasonCode: 'signal-failed', reason: error.code || error.message, pid: meta.pid, pidFile: paths.pidFile });
      }
    }
    if (!exited) exited = await waitForExit(meta.pid, 2000);
  }

  if (!exited) {
    return failureResult('stop', EXIT_CODES.error,
      `PID ${meta.pid} is still alive after SIGKILL. PID file left at ${paths.pidFile}.`,
      { state: 'failed', reasonCode: 'still-running', reason: 'process did not exit after SIGKILL', pid: meta.pid, pidFile: paths.pidFile });
  }

  const removal = removePidFileForPid(paths.pidFile, meta.pid);
  if (!removal.removed && !removal.alreadyGone) {
    return failureResult('stop', EXIT_CODES.error,
      `Stopped PID ${meta.pid}, but could not remove PID file ${paths.pidFile} (${removal.error || 'it changed'}).`,
      { state: 'stopped-pidfile-remains', stopped: true, pid: meta.pid, pidFile: paths.pidFile, removedPidFile: false, reasonCode: 'pidfile-removal-failed', reason: removal.error || 'PID file changed' });
  }

  const forced = !health.ok;
  let text = `${displayName} stopped (pid ${meta.pid}${hardKilled ? '; SIGTERM timed out, SIGKILL sent to verified pid' : ''}).`;
  if (forced) text += ' Stopped with --force after health verification failed.';
  if (alreadyGone) text = `Managed process pid ${meta.pid} was already gone; removed PID file.`;

  return {
    code: EXIT_CODES.ok,
    stream: 'stdout',
    text,
    json: {
      ok: true, command: 'stop', code: EXIT_CODES.ok, state: 'stopped', stopped: true,
      pid: meta.pid, port: meta.port, host: meta.host, url: meta.url,
      pidFile: paths.pidFile, removedPidFile: true, forced,
      healthVerified: Boolean(health.ok), hardKilled,
    },
  };
}

export async function stopRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  timeoutMs = DEFAULT_STOP_TIMEOUT_MS, force = false, fetchImpl = fetch,
} = {}) {
  void env;
  checkTimeout(timeoutMs);
  return withLock(paths, () => stopCore({ paths, repoRoot, timeoutMs, force: Boolean(force), fetchImpl }));
}

// ---------------------------------------------------------------------------
// Restart
// ---------------------------------------------------------------------------

export async function restartRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  port, host, profilePort, timeoutMs, startTimeoutMs, stopTimeoutMs,
  force = false, cockpitAutostart = false, fetchImpl = fetch, nodePath = process.execPath,
} = {}) {
  const resolvedPort = resolvePort(port, env, profilePort);
  const resolvedHost = host === undefined ? resolveHost(undefined, env) : normalizeHost(host);
  if (!isLoopbackHost(resolvedHost)) {
    throw new CliError(EXIT_CODES.usage, `Refusing host "${resolvedHost}": only loopback hosts are managed.`);
  }
  if (typeof nodePath !== 'string' || !isAbsolute(nodePath)) {
    throw new CliError(EXIT_CODES.usage, `Invalid node executable path "${nodePath}": expected an absolute path.`, 'invalid-node-path');
  }
  const startTimeout = startTimeoutMs ?? timeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const stopTimeout = stopTimeoutMs ?? timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  checkTimeout(startTimeout);
  checkTimeout(stopTimeout);
  validateRuntimePaths(paths);

  return withLock(paths, async () => {
    const stopResult = await stopCore({ paths, repoRoot, timeoutMs: stopTimeout, force: Boolean(force), fetchImpl });
    if (stopResult.code !== EXIT_CODES.ok) {
      return { ...stopResult, json: { ...stopResult.json, command: 'restart', restartStopped: false } };
    }
    const stoppedPid = stopResult.json.pid ?? null;
    const startResult = await startCore({
      env, paths, repoRoot, port: resolvedPort, host: resolvedHost,
      timeoutMs: startTimeout, cockpitAutostart: Boolean(cockpitAutostart), fetchImpl, nodePath,
    });
    return {
      ...startResult,
      text: startResult.code === EXIT_CODES.ok ? `Restart complete.\n${startResult.text}` : startResult.text,
      json: { ...startResult.json, command: 'restart', restartedFrom: stoppedPid },
    };
  });
}

// ---------------------------------------------------------------------------
// Doctor (strictly read-only + optional provider presence)
// ---------------------------------------------------------------------------

export function inspectWritableDirectory(dir) {
  let current = dir;
  let first = true;
  for (let guard = 0; guard < 100; guard++) {
    try {
      const st = statSync(current);
      if (!st.isDirectory()) {
        return {
          ok: false, exists: first, writable: false,
          detail: first ? `exists but is not a directory: ${dir}` : `missing; nearest existing parent ${current} is not a directory`,
        };
      }
      try {
        accessSync(current, constants.W_OK | constants.X_OK);
        return {
          ok: true, exists: first, writable: true,
          detail: first ? `exists and is writable: ${dir}` : `missing; will be created on start (writable parent: ${current})`,
        };
      } catch {
        return {
          ok: false, exists: first, writable: false,
          detail: first ? `exists but is not writable: ${dir}` : `missing; parent ${current} is not writable`,
        };
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
        return { ok: false, exists: false, writable: false, detail: `cannot inspect ${current}: ${error.code || error.message}` };
      }
    }
    first = false;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return { ok: false, exists: false, writable: false, detail: `missing and no writable parent found: ${dir}` };
}

function portAvailability(host, port) {
  return new Promise((resolvePromise) => {
    const srv = createServer();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    srv.unref();
    srv.once('error', (error) => finish({ free: false, code: error.code || 'ERROR' }));
    srv.listen({ port, host, exclusive: true }, () => {
      srv.close(() => finish({ free: true }));
    });
  });
}

function findExecutableOnPath(name, { env, home, supportDir }) {
  const dirs = [
    ...String(env.PATH ?? '').split(delimiter).filter(Boolean),
    join(home, '.local', 'bin'),
    join(home, '.kimi-code', 'bin'),
    join(home, '.local', 'share', 'cursor-agent', 'current'),
    join(supportDir, 'tools', 'bin'),
    join(supportDir, 'tools', 'ollama'),
  ];
  const seen = new Set();
  for (const dir of dirs) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const candidate = join(dir, name);
    try {
      const st = statSync(candidate);
      if (!st.isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* not here */ }
  }
  return null;
}

function nodeVersionAtLeast(version, minimum) {
  const parts = String(version).split('.').map((part) => Number.parseInt(part, 10));
  if (!Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return false;
  return parts[0] > minimum[0] || (parts[0] === minimum[0] && parts[1] >= minimum[1]);
}

function processInspectionAvailable() {
  try {
    const result = spawnSync('ps', ['-p', String(process.pid), '-o', 'command='], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return result.status === 0 && !result.error && Boolean(String(result.stdout ?? '').trim());
  } catch {
    return false;
  }
}

const OPTIONAL_PROVIDERS = ['ollama', 'codex', 'claude', 'cursor-agent', 'kimi', 'opencode'];

export async function doctorRuntime({
  env = process.env, paths = resolvePaths(env), repoRoot = REPO_ROOT,
  port, host, profilePort, profile = null, fetchImpl = fetch,
} = {}) {
  const resolvedPort = resolvePort(port, env, profilePort);
  const resolvedHost = host === undefined ? resolveHost(undefined, env) : normalizeHost(host);
  const checks = [];
  const add = (name, status, basic, detail, extra = {}) => {
    checks.push({ name, status, basic, detail, ...extra });
  };

  const nodeOk = nodeVersionAtLeast(process.versions.node, MIN_NODE);
  add('node', nodeOk ? 'ok' : 'fail', true,
    `${process.version} (requires >=${MIN_NODE.join('.')} for the workspace)`);

  const entry = entryFor(repoRoot);
  let entryOk = false;
  try { entryOk = statSync(entry).isFile(); } catch { entryOk = false; }
  add('repo-entry', entryOk ? 'ok' : 'fail', true,
    entryOk ? `found ${entry}` : `missing runtime entry: ${entry}`);

  const psOk = processInspectionAvailable();
  add('process-inspection', psOk ? 'ok' : 'fail', true,
    psOk ? 'ps can read process command lines' : 'ps is unavailable; safe PID verification is not possible on this platform');

  for (const [name, dir] of [['data-dir', paths.dataDir], ['run-dir', paths.runDir], ['log-dir', paths.logDir]]) {
    const inspected = inspectWritableDirectory(dir);
    add(name, inspected.ok ? 'ok' : 'fail', true, inspected.detail,
      { exists: inspected.exists, writable: inspected.writable });
  }

  const status = await getRuntimeStatus({ paths, repoRoot, fetchImpl });

  if (resolvedPort === 0) {
    add('port', 'ok', true, '0 = OS-assigned; no fixed port to check');
  } else {
    const probe = await portAvailability(resolvedHost, resolvedPort);
    if (probe.free) {
      add('port', 'ok', true, `${resolvedHost}:${resolvedPort} is available`);
    } else if (probe.code === 'EADDRINUSE'
      && status.state === 'running' && status.host === resolvedHost && status.port === resolvedPort) {
      add('port', 'ok', true, `${resolvedHost}:${resolvedPort} is in use by verified managed runtime (pid ${status.pid})`);
    } else {
      add('port', 'fail', true,
        probe.code === 'EADDRINUSE'
          ? `${resolvedHost}:${resolvedPort} is unavailable (in use by another process)`
          : `${resolvedHost}:${resolvedPort} cannot be bound (${probe.code})`);
    }
  }

  if (status.state === 'not-managed') {
    add('pid-file', 'ok', true, `not managed (no PID file at ${paths.pidFile})`);
  } else if (status.state === 'running') {
    add('pid-file', 'ok', true, `running (pid ${status.pid}, ${status.url})`);
  } else if (status.state === 'stale' && status.reasonCode === 'not-running') {
    add('pid-file', 'warn', true, `stale PID file: ${status.reason}; start will replace it and stop will clear it`);
  } else {
    add('pid-file', 'fail', true, `${status.state}: ${status.reason}`);
  }

  const home = homedir();
  for (const name of OPTIONAL_PROVIDERS) {
    const found = findExecutableOnPath(name, { env, home, supportDir: paths.supportDir });
    add(`optional:provider:${name}`, found ? 'ok' : 'info', false,
      found ? `found at ${found}` : 'not found on PATH or in documented app-support tool directories',
      { optional: true, present: Boolean(found) });
  }

  const failed = checks.filter((check) => check.basic && check.status === 'fail');
  const warned = checks.filter((check) => check.status === 'warn');
  const okCount = checks.filter((check) => check.status === 'ok').length;
  const infoCount = checks.filter((check) => check.status === 'info').length;
  const ok = failed.length === 0;
  const code = ok ? EXIT_CODES.ok : EXIT_CODES.error;
  const lines = [`${displayName} doctor (read-only)`];
  for (const check of checks) lines.push(`[${check.status}] ${check.name}: ${check.detail}`);
  lines.push(`Summary: ${ok ? 'OK' : 'FAILED'} - ${failed.length} basic failure(s), ${warned.length} warning(s), ${infoCount} optional item(s) not found`);

  return {
    code,
    stream: 'stdout',
    text: lines.join('\n'),
    json: {
      ok, command: 'doctor', code, readOnly: true,
      host: resolvedHost, port: resolvedPort, root: repoRoot, repoRoot,
      profile: profileDiagnostics(profile),
      paths: {
        dataDir: paths.dataDir, runDir: paths.runDir, logDir: paths.logDir,
        pidFile: paths.pidFile, logFile: paths.logFile,
      },
      checks,
      summary: { ok: okCount, warn: warned.length, fail: failed.length, info: infoCount },
    },
  };
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

const SECRET_ENV_NAME = /(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL)/i;

export function redactSecrets(text, env = process.env) {
  let out = String(text);
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.length < 4 || !SECRET_ENV_NAME.test(key)) continue;
    out = out.split(value).join('[redacted]');
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  return out;
}

export function readLogsRuntime({ env = process.env, paths = resolvePaths(env), lines = 50 } = {}) {
  let text;
  try {
    const st = statSync(paths.logFile);
    if (!st.isFile()) throw new CliError(EXIT_CODES.error, `Log path is not a regular file: ${paths.logFile}`);
    const maxBytes = 2 * 1024 * 1024;
    const start = Math.max(0, st.size - maxBytes);
    const length = st.size - start;
    const buffer = Buffer.alloc(length);
    const fd = openSync(paths.logFile, 'r');
    try { readSync(fd, buffer, 0, length, start); } finally { closeSync(fd); }
    text = buffer.toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      if (firstNewline >= 0) text = text.slice(firstNewline + 1);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error.code === 'ENOENT') {
      return {
        code: EXIT_CODES.ok,
        stream: 'stdout',
        text: `No log file yet at ${paths.logFile}.`,
        json: { ok: true, command: 'logs', code: EXIT_CODES.ok, state: 'no-log', logFile: paths.logFile, lines: [], reasonCode: 'no-log-file' },
      };
    }
    throw new CliError(EXIT_CODES.error, `Cannot read log file ${paths.logFile}: ${error.code || error.message}`);
  }

  const all = text.split(/\r?\n/);
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  const selected = lines === 0 ? [] : all.slice(-lines);
  const redacted = selected.map((line) => redactSecrets(line, env));
  const output = redacted.length > 0 ? redacted.join('\n') : `(no log lines to show; ${paths.logFile})`;
  return {
    code: EXIT_CODES.ok,
    stream: 'stdout',
    text: output,
    json: { ok: true, command: 'logs', code: EXIT_CODES.ok, logFile: paths.logFile, lines: redacted },
  };
}

// ---------------------------------------------------------------------------
// Argument parsing + help
// ---------------------------------------------------------------------------

const MIGRATION_COMMAND = 'migrate-data';
const KNOWN_COMMANDS = ['status', 'start', 'stop', 'restart', 'doctor', 'logs', MIGRATION_COMMAND, 'help'];
const PATH_CONTROL = /[\u0000-\u001f\u007f]/;

function requireValue(argv, index, flag) {
  if (index + 1 >= argv.length) throw new CliError(EXIT_CODES.usage, `${flag} requires a value`);
  return argv[index + 1];
}

function parseIntegerValue(value, flag, min, max) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw new CliError(EXIT_CODES.usage, `Invalid ${flag} "${value}": expected an integer from ${min} to ${max}.`);
  const number = Number(text);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new CliError(EXIT_CODES.usage, `Invalid ${flag} "${value}": expected an integer from ${min} to ${max}.`);
  }
  return number;
}

export function parseArgv(argv = []) {
  const out = {
    positionals: [],
    help: false,
    version: false,
    json: false,
    cockpitAutostart: false,
    force: false,
    port: undefined,
    host: undefined,
    timeoutMs: undefined,
    lines: undefined,
    profileConfig: undefined,
    plan: false,
    apply: false,
    yes: false,
    source: undefined,
    target: undefined,
  };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--help' || arg === '-h') { out.help = true; i++; continue; }
    if (arg === '--version') { out.version = true; i++; continue; }
    if (arg === '--json') { out.json = true; i++; continue; }
    if (arg === '--cockpit-autostart') { out.cockpitAutostart = true; i++; continue; }
    if (arg === '--force') { out.force = true; i++; continue; }
    if (arg === '--plan') { out.plan = true; i++; continue; }
    if (arg === '--apply') { out.apply = true; i++; continue; }
    if (arg === '--yes') { out.yes = true; i++; continue; }
    if (arg === '--source' || arg.startsWith('--source=')) {
      const value = arg === '--source' ? requireValue(argv, i, '--source') : arg.slice('--source='.length);
      if (!value.trim() || value.startsWith('-')) {
        throw new CliError(EXIT_CODES.usage, '--source requires a non-empty absolute directory path');
      }
      out.source = value;
      i += arg === '--source' ? 2 : 1;
      continue;
    }
    if (arg === '--target' || arg.startsWith('--target=')) {
      const value = arg === '--target' ? requireValue(argv, i, '--target') : arg.slice('--target='.length);
      if (!value.trim() || value.startsWith('-')) {
        throw new CliError(EXIT_CODES.usage, '--target requires a non-empty absolute directory path');
      }
      out.target = value;
      i += arg === '--target' ? 2 : 1;
      continue;
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? requireValue(argv, i, '--port') : arg.slice('--port='.length);
      out.port = parseIntegerValue(value, '--port', 0, 65535);
      i += arg === '--port' ? 2 : 1;
      continue;
    }
    if (arg === '--host' || arg.startsWith('--host=')) {
      const value = arg === '--host' ? requireValue(argv, i, '--host') : arg.slice('--host='.length);
      if (!value.trim()) throw new CliError(EXIT_CODES.usage, '--host requires a non-empty value');
      out.host = value;
      i += arg === '--host' ? 2 : 1;
      continue;
    }
    if (arg === '--profile-config' || arg.startsWith('--profile-config=')) {
      const value = arg === '--profile-config' ? requireValue(argv, i, '--profile-config') : arg.slice('--profile-config='.length);
      if (!value.trim()) throw new CliError(EXIT_CODES.usage, '--profile-config requires a non-empty path');
      out.profileConfig = value;
      i += arg === '--profile-config' ? 2 : 1;
      continue;
    }
    if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      const value = arg === '--timeout' ? requireValue(argv, i, '--timeout') : arg.slice('--timeout='.length);
      out.timeoutMs = parseIntegerValue(value, '--timeout', 100, 300_000);
      i += arg === '--timeout' ? 2 : 1;
      continue;
    }
    if (arg === '--lines' || arg.startsWith('--lines=')) {
      const value = arg === '--lines' ? requireValue(argv, i, '--lines') : arg.slice('--lines='.length);
      out.lines = parseIntegerValue(value, '--lines', 0, 10_000);
      i += arg === '--lines' ? 2 : 1;
      continue;
    }
    if (arg.startsWith('-')) throw new CliError(EXIT_CODES.usage, `Unknown option: ${arg}`);
    out.positionals.push(arg);
    i++;
  }

  out.command = out.positionals[0];
  if (out.positionals.length > 2) {
    throw new CliError(EXIT_CODES.usage, `Unexpected extra argument: ${out.positionals[2]}`);
  }
  if (out.command && !KNOWN_COMMANDS.includes(out.command)) {
    throw new CliError(EXIT_CODES.usage, `Unknown command: ${out.command}`);
  }
  if (out.command && out.command !== 'help' && out.positionals.length > 1) {
    throw new CliError(EXIT_CODES.usage, `Unexpected extra argument: ${out.positionals[1]}`);
  }
  return out;
}

function validateCommandFlags(parsed) {
  if (parsed.command !== MIGRATION_COMMAND) {
    for (const [field, flag] of [['plan', '--plan'], ['apply', '--apply'], ['yes', '--yes'], ['source', '--source'], ['target', '--target']]) {
      if (parsed[field] !== false && parsed[field] !== undefined) {
        throw new CliError(EXIT_CODES.usage, `${flag} is only valid with the ${MIGRATION_COMMAND} command.`);
      }
    }
  }
  if (parsed.command !== 'logs' && parsed.lines !== undefined) {
    throw new CliError(EXIT_CODES.usage, '--lines is only valid with the logs command.');
  }
  if (!['start', 'restart'].includes(parsed.command) && parsed.cockpitAutostart) {
    throw new CliError(EXIT_CODES.usage, '--cockpit-autostart is only valid with start or restart.');
  }
  if (!['stop', 'restart'].includes(parsed.command) && parsed.force) {
    throw new CliError(EXIT_CODES.usage, '--force is only valid with stop or restart.');
  }
  if (!['start', 'stop', 'restart'].includes(parsed.command) && parsed.timeoutMs !== undefined) {
    throw new CliError(EXIT_CODES.usage, '--timeout is only valid with start, stop, or restart.');
  }
  if (parsed.command === 'help' && parsed.positionals[1] && !KNOWN_COMMANDS.includes(parsed.positionals[1])) {
    throw new CliError(EXIT_CODES.usage, `Unknown help topic: ${parsed.positionals[1]}`);
  }
  if (parsed.command !== MIGRATION_COMMAND) return;

  for (const [present, flag] of [
    [parsed.port !== undefined, '--port'],
    [parsed.host !== undefined, '--host'],
    [parsed.profileConfig !== undefined, '--profile-config'],
  ]) {
    if (present) throw new CliError(EXIT_CODES.usage, `${flag} is not valid with the ${MIGRATION_COMMAND} command.`);
  }
  if (parsed.plan && parsed.apply) {
    throw new CliError(EXIT_CODES.usage, 'Choose either --plan or --apply, not both; no files were written.');
  }
  if (parsed.yes && !parsed.apply) {
    throw new CliError(EXIT_CODES.usage, '--yes is only valid together with --apply; no files were written.');
  }
  const hasSource = parsed.source !== undefined;
  const hasTarget = parsed.target !== undefined;
  if (hasSource !== hasTarget) {
    throw new CliError(EXIT_CODES.usage, '--source and --target must be supplied together; explicit and default paths are never mixed; no files were written.');
  }
  if (parsed.apply && !(hasSource && hasTarget)) {
    throw new CliError(EXIT_CODES.usage, '--apply requires explicit --source <absolute-dir> and --target <absolute-dir>; default paths are never used for --apply; no files were written.');
  }
  if (hasSource) {
    for (const [flag, value] of [['--source', parsed.source], ['--target', parsed.target]]) {
      if (PATH_CONTROL.test(value)) {
        throw new CliError(EXIT_CODES.usage, `${flag} contains control characters; no files were written.`);
      }
      if (!isAbsolute(value)) {
        throw new CliError(EXIT_CODES.usage, `${flag} must be an absolute directory path (tilde and relative paths are not expanded); no files were written.`);
      }
    }
  }
  if (parsed.apply && !parsed.yes) {
    throw new CliError(EXIT_CODES.usage,
      '--apply requires explicit confirmation: add --yes after reviewing a read-only --plan. No files were written.',
      'migration-confirmation-required');
  }
}

const envDoc = (suffix) => envAliases(suffix).join(' or ');

const GLOBAL_HELP = `${displayName} operations CLI
${tagline}
${positioning}

Usage:
  ${machineId} <command> [options]
  ${machineId} --help
  ${machineId} help [command]

Commands:
  status              Show managed runtime state (exit 0 only when running and healthy)
  start               Start a detached local runtime and wait for its health check
  stop                Stop the managed runtime (SIGTERM, then SIGKILL after timeout)
  restart             stop followed by start, under one lock
  doctor              Read-only environment diagnostics (exit 0 when basic checks pass)
  logs                Print recent lines from the runtime log (best-effort secret redaction)
  migrate-data        Explicit opt-in legacy data migration (read-only plan by default)
  help [command]      Show this help or command-specific help

Options:
  --port <n>            Preferred port; 0 lets the OS choose. Precedence: --port >
                        profile SHALL_PORT > $PORT > 3985
  --host <loopback>     Loopback host to bind (default: $VANTHOR_HOST, then
                        $SHALL_HOST, then 127.0.0.1)
  --profile-config <path>
                        Runtime profile file (default: $VANTHOR_PROFILE_CONFIG,
                        then $SHALL_PROFILE_CONFIG)
  --timeout <ms>        Health-wait / stop timeout in ms (defaults: 30000 start, 10000 stop)
  --cockpit-autostart   Allow the runtime to auto-start the Cezar cockpit (default: off)
  --force               stop/restart: allow stopping a command+metadata verified PID
                        even when its health probe fails (never bypasses PID checks)
  --lines <n>           logs: trailing line count (default 50, 0..10000)
  --json                Machine-readable output on stdout (never dumps environment)
  --version             Print the CLI version
  -h, --help            Show help

Data migration (explicit opt-in; never started automatically):
  ${machineId} migrate-data [--plan | --apply --yes] [--source <absolute-dir> --target <absolute-dir>] [--json]
  A read-only plan is the default (same as --plan). --apply requires explicit
  --source and --target plus --yes; default paths are never used for --apply.
  The legacy source is preserved; secret-named entries are excluded; symlinks,
  special files, traversal-shaped paths and foreign targets are refused.
  No backup is created by this command (use the backup tool independently);
  --force is never accepted for migrate-data.
  Guide: docs/implementation/workstreams/vanthor-data-cli.md

Paths:
  Defaults on macOS (unchanged for compatibility):
    data     ~/Library/Application Support/shall-control-center/data
    PID file ~/Library/Application Support/shall-control-center/run/local-runtime.json
    log      ~/Library/Application Support/shall-control-center/logs/local-runtime.log
  Overrides (VANTHOR_* is canonical; SHALL_* keeps working as fallback):
    ${envDoc('DATA_DIR')}   data directory
    ${envDoc('STATE_DIR')}  base for data/run/logs when DATA_DIR is not set
    ${envDoc('RUN_DIR')}    explicit run directory (PID + lock files)
    ${envDoc('LOG_DIR')}    explicit log directory
  A canonical variable that is present always wins, even when it is empty;
  legacy fallback applies only when the canonical variable is absent. An
  explicit data dir keeps run/ and logs/ inside it unless STATE_DIR, RUN_DIR,
  or LOG_DIR overrides them.
  Only these CLI configuration variables are aliased. Other SHALL_* names
  (Keychain channel, profile name, channel, OAuth client settings, API
  tokens and other secrets) stay legacy-only.

Compatibility:
  ${legacyAliasNotice()}
  The legacy command runs the same launcher and command set. ${legacyAliases.packageScope}
  package scopes and the legacy ${legacyAliases.envPrefix}* prefix stay accepted; they are not
  renamed in this release.

Profile config:
  One KEY=VALUE per line; allowed keys: SHALL_ROOT, SHALL_NODE_BIN, SHALL_PORT.
  Shell-style quoting is supported ('literal', "double", $'ansi-c', backslash
  escapes); values are parsed, never evaluated or expanded. Blank lines and
  lines starting with '#' are ignored; a trailing comment needs whitespace first.
  SHALL_ROOT is the repository root and must contain
  apps/local-runtime/src/server.js. SHALL_NODE_BIN is an executable Node.js
  (>=${MIN_NODE.join('.')}) path; SHALL_PORT an integer 0..65535 (0 = OS-assigned).
  Relative SHALL_ROOT / SHALL_NODE_BIN values resolve against the config file
  directory ('~' is not expanded). Validation failures exit 2 with a bounded
  reasonCode. The profile applies to every command; use the same profile for
  status/stop/restart when it selects a non-default SHALL_ROOT. The profile is
  configuration, not a secret store (mode 0644 is expected).

Exit codes: 0 ok; 1 not running/check failed; 2 usage; 3 already running; 4 refused
Safety: loopback-only management; only the verified PID from our own PID file is
signalled. Servers started outside this CLI are never adopted or killed.
Full guide: docs/guides/OPERATIONS_CLI.md`;

const COMMAND_HELP = {
  status: `Usage: vanthor status [--profile-config <path>] [--json]

Read the managed PID/metadata file, verify that the PID is alive, that its command
line is this checkout's local-runtime server, and probe /api/v1/health.
Exit 0 only when the managed runtime is running and healthy; otherwise exit 1.
Status never creates or edits files and never signals a process.
--json emits the same facts as one JSON object on stdout.`,
  start: `Usage: vanthor start [--port <n>] [--host <loopback>] [--profile-config <path>] [--timeout <ms>] [--cockpit-autostart] [--json]

Refuses to start if a managed instance is already alive and healthy (exit 3), or
if the PID file/process cannot be verified (exit 4). The spawned runtime is
detached, runs "node apps/local-runtime/src/server.js --port <n>" from this
checkout, inherits the caller environment, and has SHALL_COCKPIT_AUTOSTART=0
unless --cockpit-autostart is passed. Output and errors are appended to the log.

PID/port metadata is written atomically (mode 0600) as state "starting", then
updated with the actual bound port after the health check succeeds. If the
requested port is busy the server selects a later free port and the CLI reports
the actual launch URL. On timeout or startup exit, only the freshly spawned PID
is terminated and its metadata is removed.
--json emits {ok, pid, port, requestedPort, host, url, pidFile, logFile, ...}.

--profile-config <path> (or VANTHOR_PROFILE_CONFIG; legacy SHALL_PROFILE_CONFIG)
selects SHALL_ROOT, SHALL_NODE_BIN
and SHALL_PORT from a parsed KEY=VALUE file. Port precedence is explicit --port,
then profile SHALL_PORT, then $PORT, then 3985. An already-running verified
managed instance on the same data profile is never duplicated: start exits 3 and
reports its actual port/url even if a different preferred port was requested.
--json includes state, pid, port, actualPort, requestedPort, root/repoRoot and
profile diagnostics.`,
  stop: `Usage: vanthor stop [--profile-config <path>] [--timeout <ms>] [--force] [--json]

Stops only the PID listed in this run directory's PID file after verifying:
  1. metadata belongs to this checkout's local-runtime entry;
  2. the live process command line runs this checkout's server;
  3. /api/v1/health matches the recorded host/port (unless --force).
--force skips only the health requirement; command and metadata checks remain.
SIGTERM is sent first. After the timeout (default 10000 ms) SIGKILL is sent to
the same PID only if it still passes the command and metadata checks. The PID
file is removed only after the process is confirmed gone. No broad pkill.
With no PID file, stop reports "not managed" and exits 0; a dead-PID stale file
is removed. A file that references a live, non-runtime PID is left untouched
and stop exits 4.`,
  restart: `Usage: vanthor restart [--port <n>] [--host <loopback>] [--profile-config <path>] [--timeout <ms>] [--cockpit-autostart] [--force] [--json]

Runs stop then start while holding the operations lock. The port comes from
--port, the profile SHALL_PORT, $PORT, or the default 3985 (not from the previous instance's metadata),
so a restart after a port-conflict fallback returns to the preferred port when
it is free. --force applies only to the stop half; --timeout applies to both
halves when separate start/stop timeouts are not supplied. If stop is refused,
start is not attempted.`,
  doctor: `Usage: vanthor doctor [--port <n>] [--host <loopback>] [--profile-config <path>] [--json]

Strictly read-only. Checks the Node version, local-runtime entry presence, ps
availability, data/run/log directory usability (no directories are created),
preferred port availability, PID-file state, and optional provider CLIs
(ollama, codex, claude, cursor-agent, kimi, opencode) on PATH and documented
app-support tool directories. Optional providers never affect the exit code.
Exit 0 when all basic checks are ok, otherwise exit 1.`,
  logs: `Usage: vanthor logs [--profile-config <path>] [--lines <n>] [--json]

Print trailing lines from the runtime log (default 50, max 10000). Missing log
file is reported without error. Values of secret-named environment variables
and Bearer tokens are redacted from printed lines as a best-effort safeguard;
the log file itself is not encrypted and should still be reviewed before sharing.`,
  'migrate-data': `Usage: vanthor migrate-data [--plan | --apply --yes] [--source <absolute-dir> --target <absolute-dir>] [--json]

Explicit opt-in migration of the legacy data directory into the canonical
Vanthor data directory, using the reviewed vanthor.data-compat helper.
This command never runs automatically and normal CLI commands never invoke it.

  (no mode flag)   Read-only plan. Same as --plan. Prints status, paths, planId,
                   counts, excluded/blocked paths and no secret contents.
  --plan           Read-only plan explicitly. Never creates, writes or deletes.
  --apply --yes    Copy the planned safe entries into staging, verify size +
                   sha256 + mode, re-verify the legacy source, then atomically
                   rename staging onto an absent or empty target.
  --source <dir>   Explicit absolute legacy source directory. With --plan it
                   must be paired with --target; --apply requires both.
  --target <dir>   Explicit absolute canonical target directory (absent or empty,
                   or already exactly matching the plan for an idempotent no-op).
  --json           One machine-readable JSON object on stdout; never includes
                   env values or file contents.

Safety:
  - --apply requires both explicit paths and --yes. Missing confirmation is
    refused as usage (exit 2) before any plan or write. No --use-default-paths,
    --overwrite or --force option exists for this command.
  - The legacy source is never modified, renamed or deleted. Secret-named paths
    (existing shall-backup denylist) are excluded before being read.
  - Symlinks, special files, traversal-shaped relative paths, overlapping
    source/target, non-empty foreign targets and unsafe work files are refused.
  - A journal and staging directory beside the target make partial runs
    resumable; a live lock is refused; a stale lock is reclaimed only when its
    recorded PID is no longer alive. Helper error codes are reported verbatim.
  - This command creates no backup. Back up separately first (see
    docs/guides/BACKUP_AND_RECOVERY.md). It touches no Keychain, OAuth, bundle
    identifier, signing, network or default data-dir setting.

Exit codes: 0 plan produced or apply ok (check status; already-migrated is a
no-op); 1 execution failed/resumable (see phase, journalPath, detailCode);
2 usage/argument refusal; 4 refused/blocked/locked (see code, blocked, lockPath).
JSON includes exitCode, mode, status, helper code/schema/version and the plan or
execution summary. Run "vanthor migrate-data --plan --json" for the full manifest.`,
  help: 'Usage: vanthor help [command]\n\nShow global help or help for start, stop, restart, status, doctor, logs, migrate-data, or help.',
};

export function formatHelp(command) {
  if (command && COMMAND_HELP[command]) {
    const guide = command === MIGRATION_COMMAND
      ? 'docs/implementation/workstreams/vanthor-data-cli.md'
      : 'docs/guides/OPERATIONS_CLI.md';
    return `${COMMAND_HELP[command]}\n\nFull guide: ${guide}`;
  }
  return GLOBAL_HELP;
}

// ---------------------------------------------------------------------------
// Explicit opt-in data migration (vanthor migrate-data)
//
// Only this command calls vanthorDataCompat.js. Startup and every other CLI
// command stay on the existing data-dir/data-flow path. All filesystem
// decisions, safety checks and verification live in the reviewed helper; this
// layer validates flags, maps helper results to exit codes, and emits
// structured non-secret JSON or a bounded human summary.
// ---------------------------------------------------------------------------

const MIGRATION_COUNT_KEYS = Object.freeze([
  'entries', 'directories', 'files', 'bytes', 'copied', 'verifiedExisting', 'excluded', 'blocked',
]);
const MIGRATION_LIST_LIMIT = 20;
const JOURNALLED_REFUSAL_CODES = new Set([
  'ERR_JOURNAL_CORRUPT', 'ERR_JOURNAL_MISMATCH', 'ERR_STAGING_CONFLICT', 'ERR_STAGING_UNSAFE',
]);

function migrationCounts(counts) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return undefined;
  const out = {};
  for (const key of MIGRATION_COUNT_KEYS) {
    const value = counts[key];
    if (Number.isSafeInteger(value) && value >= 0) out[key] = value;
  }
  return out;
}

function migrationEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.map((entry) => {
    const out = { path: entry.path, type: entry.type, mode: entry.mode };
    if (entry.type === 'file') {
      out.size = entry.size;
      out.sha256 = entry.sha256;
    }
    return out;
  });
}

function migrationExcluded(excluded) {
  if (!Array.isArray(excluded)) return [];
  return excluded.map((entry) => ({ path: entry.path, rule: entry.rule }));
}

function migrationBlocked(blocked) {
  if (!Array.isArray(blocked)) return [];
  return blocked.map((entry) => {
    const out = { path: entry.path, code: entry.code };
    if (typeof entry.reason === 'string') out.reason = entry.reason;
    return out;
  });
}

function migrationIssues(issues) {
  if (!Array.isArray(issues)) return [];
  return issues.map((issue) => ({ path: issue.path, code: issue.code }));
}

function migrationPlanExitCode(plan) {
  return plan.status === 'blocked' ? EXIT_CODES.refused : EXIT_CODES.ok;
}

function migrationApplyExitCode(execution) {
  if (execution.ok === true) return EXIT_CODES.ok;
  return execution.status === 'failed' ? EXIT_CODES.error : EXIT_CODES.refused;
}

function migrationPlanJson(plan, exitCode) {
  const json = {
    ok: plan.status !== 'blocked',
    command: MIGRATION_COMMAND,
    mode: 'plan',
    applied: false,
    exitCode,
    cliVersion: VERSION,
    schema: plan.schema,
    version: plan.version,
    status: plan.status,
    code: plan.code ?? null,
    generatedAt: plan.generatedAt,
    sourceKind: plan.sourceKind,
    sourceDir: plan.sourceDir,
    targetDir: plan.targetDir,
    targetState: plan.targetState,
    counts: migrationCounts(plan.counts) ?? {},
    entries: migrationEntries(plan.entries),
    excluded: migrationExcluded(plan.excluded),
    blocked: migrationBlocked(plan.blocked),
  };
  if (typeof plan.planId === 'string') json.planId = plan.planId;
  if (typeof plan.note === 'string') json.note = plan.note;
  if (typeof plan.dataDir === 'string') json.dataDir = plan.dataDir;
  if (typeof plan.dataDirSource === 'string') json.dataDirSource = plan.dataDirSource;
  return json;
}

function migrationExecutionJson(execution, plan, exitCode) {
  const json = {
    ok: execution.ok === true,
    command: MIGRATION_COMMAND,
    mode: 'apply',
    applied: execution.migrated === true,
    exitCode,
    cliVersion: VERSION,
    schema: execution.schema,
    version: execution.version,
    status: execution.status,
    code: execution.code ?? null,
    planId: execution.planId ?? plan.planId ?? null,
    sourceDir: typeof execution.sourceDir === 'string' ? execution.sourceDir : plan.sourceDir,
    targetDir: typeof execution.targetDir === 'string' ? execution.targetDir : plan.targetDir,
    migrated: execution.migrated === true,
    plan: {
      status: plan.status,
      planId: plan.planId ?? null,
      targetState: plan.targetState,
      counts: migrationCounts(plan.counts) ?? {},
    },
  };
  if (Object.prototype.hasOwnProperty.call(execution, 'verified')) json.verified = execution.verified === true;
  if (Object.prototype.hasOwnProperty.call(execution, 'resumable')) json.resumable = execution.resumable === true;
  if (typeof execution.phase === 'string') json.phase = execution.phase;
  if (typeof execution.detailCode === 'string') json.detailCode = execution.detailCode;
  if (execution.counts) json.counts = migrationCounts(execution.counts) ?? {};
  if (typeof execution.lockPath === 'string') json.lockPath = execution.lockPath;
  if (typeof execution.journalPath === 'string') json.journalPath = execution.journalPath;
  if (typeof execution.dataDir === 'string') json.dataDir = execution.dataDir;
  if (Array.isArray(execution.excluded)) json.excluded = migrationExcluded(execution.excluded);
  if (Array.isArray(execution.blocked)) json.blocked = migrationBlocked(execution.blocked);
  if (Array.isArray(execution.issues)) json.issues = migrationIssues(execution.issues);
  return json;
}

function displayValue(value) {
  return JSON.stringify(String(value ?? ''));
}

function appendMigrationList(lines, heading, items, formatItem) {
  if (!Array.isArray(items) || items.length === 0) return;
  lines.push(`${heading} (${items.length}):`);
  for (const item of items.slice(0, MIGRATION_LIST_LIMIT)) lines.push(`  - ${formatItem(item)}`);
  if (items.length > MIGRATION_LIST_LIMIT) {
    lines.push(`  ... and ${items.length - MIGRATION_LIST_LIMIT} more (use --json for the full list)`);
  }
}

function appendMigrationCounts(lines, counts, keys) {
  if (!counts) return;
  const pairs = keys.filter((key) => Number.isSafeInteger(counts[key]) && counts[key] >= 0)
    .map((key) => `${key}=${counts[key]}`);
  if (pairs.length > 0) lines.push(`counts: ${pairs.join(', ')}`);
}

function formatMigrationPlan(plan) {
  const lines = [
    `${displayName} migrate-data — read-only plan (CLI ${VERSION}, data-compat v${plan.version})`,
    `status: ${plan.status}`,
  ];
  if (plan.code) lines.push(`code: ${plan.code}`);
  lines.push(`source: ${displayValue(plan.sourceDir)} (${plan.sourceKind})`);
  lines.push(`target: ${displayValue(plan.targetDir)} (state: ${plan.targetState})`);
  if (typeof plan.dataDir === 'string') {
    lines.push(`explicit data dir: ${displayValue(plan.dataDir)} (source: ${plan.dataDirSource ?? 'unknown'})`);
  }
  if (typeof plan.planId === 'string') lines.push(`planId: ${plan.planId}`);
  if (typeof plan.generatedAt === 'string') lines.push(`generatedAt: ${plan.generatedAt}`);
  appendMigrationCounts(lines, plan.counts, ['files', 'directories', 'bytes', 'excluded', 'blocked']);
  if (typeof plan.note === 'string') lines.push(`note: ${plan.note}`);
  appendMigrationList(lines, 'Excluded secret-named paths (never read; not copied)', plan.excluded,
    (entry) => `${displayValue(entry.path)} (${entry.rule})`);
  appendMigrationList(lines, 'Blocked entries', plan.blocked,
    (entry) => `${displayValue(entry.path)} (${entry.code}${entry.reason ? `: ${entry.reason}` : ''})`);
  if (plan.status === 'ready') {
    lines.push('next: review this plan, then re-run with --apply --source <dir> --target <dir> --yes; add --json for the full manifest.');
  } else if (plan.status === 'blocked') {
    lines.push('result: no files were written by this read-only plan.');
  } else if (plan.status === 'explicit-data-dir-in-use') {
    lines.push('result: no files were written. Pass explicit --source and --target to plan a migration for an overridden data dir.');
  } else {
    lines.push('result: nothing to migrate; no files were written.');
  }
  return lines.join('\n');
}

function formatMigrationExecution(execution, plan) {
  const lines = [
    `${displayName} migrate-data — apply (CLI ${VERSION}, data-compat v${execution.version})`,
    `status: ${execution.status}`,
  ];
  if (execution.code) lines.push(`code: ${execution.code}`);
  if (typeof execution.detailCode === 'string') lines.push(`detailCode: ${execution.detailCode}`);
  if (typeof execution.phase === 'string') lines.push(`phase: ${execution.phase}`);
  if (Object.prototype.hasOwnProperty.call(execution, 'resumable')) lines.push(`resumable: ${execution.resumable === true}`);
  if (typeof execution.planId === 'string') lines.push(`planId: ${execution.planId}`);
  lines.push(`source: ${displayValue(execution.sourceDir ?? plan.sourceDir)}`);
  lines.push(`target: ${displayValue(execution.targetDir ?? plan.targetDir)}`);
  if (typeof execution.lockPath === 'string') lines.push(`lock: ${displayValue(execution.lockPath)}`);
  if (typeof execution.journalPath === 'string') lines.push(`journal: ${displayValue(execution.journalPath)}`);

  if (execution.ok === true) {
    if (execution.migrated === true) {
      lines.push('result: verified copy committed; legacy source left untouched.');
    } else if (execution.status === 'already-migrated') {
      lines.push('result: target already matches the plan; nothing copied (idempotent no-op).');
    } else if (execution.status === 'no-safe-entries') {
      lines.push('result: no safe non-secret entries were found; nothing migrated and the legacy source left untouched.');
    } else if (execution.status === 'no-legacy-source') {
      lines.push('result: no legacy source was found; nothing migrated.');
    } else {
      lines.push('result: nothing was copied.');
    }
    if (Object.prototype.hasOwnProperty.call(execution, 'verified')) lines.push(`verified: ${execution.verified === true}`);
  } else {
    lines.push('result: migration not committed.');
  }
  appendMigrationCounts(lines, execution.counts,
    ['entries', 'files', 'directories', 'bytes', 'copied', 'verifiedExisting', 'excluded']);
  appendMigrationList(lines, 'Blocked entries', execution.blocked,
    (entry) => `${displayValue(entry.path)} (${entry.code})`);
  appendMigrationList(lines, 'Verification issues', execution.issues,
    (entry) => `${displayValue(entry.path)} (${entry.code})`);

  if (execution.ok !== true) {
    if (execution.status === 'locked') {
      lines.push('next: another migration may hold the lock, or the lock records a live PID. Wait for it to finish, then retry; a stale lock is reclaimed only when its recorded PID is dead.');
    } else if (execution.resumable === true) {
      lines.push('next: partial staging/journal work is preserved. Fix the reported condition and re-run the same --apply --source <dir> --target <dir> --yes command to resume; do not delete the journal or staging directory.');
    } else if (JOURNALLED_REFUSAL_CODES.has(execution.code)) {
      lines.push('next: helper work files beside the target were left in place and the legacy source was not modified. Inspect them before retrying; use --plan --json for current state.');
    } else {
      lines.push('next: the legacy source was not modified. Review the helper code above; use --plan --json for current state before retrying.');
    }
  }
  return lines.join('\n');
}

function runMigrateDataCommand(parsed, { env }) {
  const explicit = parsed.source !== undefined;
  const plan = planVanthorDataMigration(explicit
    ? { env, sourceDir: parsed.source, targetDir: parsed.target }
    : { env });
  if (!parsed.apply) {
    const exitCode = migrationPlanExitCode(plan);
    return {
      code: exitCode,
      json: migrationPlanJson(plan, exitCode),
      text: formatMigrationPlan(plan),
      stream: exitCode === EXIT_CODES.ok ? 'stdout' : 'stderr',
    };
  }
  const execution = executeVanthorDataMigration(plan);
  const exitCode = migrationApplyExitCode(execution);
  return {
    code: exitCode,
    json: migrationExecutionJson(execution, plan, exitCode),
    text: formatMigrationExecution(execution, plan),
    stream: exitCode === EXIT_CODES.ok ? 'stdout' : 'stderr',
  };
}

// ---------------------------------------------------------------------------
// CLI orchestration
// ---------------------------------------------------------------------------

function emitError(error, { wantsJson, stdout, stderr, command = null, includeHelp = false }) {
  const code = error instanceof CliError ? error.exitCode : EXIT_CODES.error;
  const message = error?.message ?? String(error);
  const reasonCode = error instanceof CliError && error.reasonCode ? error.reasonCode : undefined;
  if (wantsJson) {
    const payload = { ok: false, command, code, error: message };
    if (reasonCode) payload.reasonCode = reasonCode;
    stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    stderr.write(`${machineId}: ${message}\n`);
    if (includeHelp) stderr.write(`Run '${machineId} --help' for usage.\n`);
  }
  return code;
}

export async function runCli(
  argv = process.argv.slice(2),
  { env = process.env, stdout = process.stdout, stderr = process.stderr, repoRoot: defaultRepoRoot = REPO_ROOT, fetchImpl = fetch } = {},
) {
  const wantsJson = argv.includes('--json');
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, includeHelp: true });
  }

  if (parsed.version && !parsed.command) {
    stdout.write(`${cliVersionText(VERSION)}\n`);
    return EXIT_CODES.ok;
  }
  if (parsed.help) {
    if (parsed.command === 'help') {
      const target = parsed.positionals[1];
      if (target && !KNOWN_COMMANDS.includes(target)) {
        return emitError(new CliError(EXIT_CODES.usage, `Unknown help topic: ${target}`), { wantsJson, stdout, stderr, includeHelp: true });
      }
      stdout.write(`${formatHelp(target)}\n`);
      return EXIT_CODES.ok;
    }
    stdout.write(`${formatHelp(parsed.command)}\n`);
    return EXIT_CODES.ok;
  }
  if (!parsed.command) {
    if (wantsJson) {
      stdout.write(`${JSON.stringify({ ok: false, command: null, code: EXIT_CODES.usage, error: 'missing command' })}\n`);
    } else {
      stderr.write(`${machineId}: missing command\n\n`);
      stderr.write(`${GLOBAL_HELP}\n`);
    }
    return EXIT_CODES.usage;
  }
  if (parsed.command === 'help') {
    const target = parsed.positionals[1];
    stdout.write(`${formatHelp(target)}\n`);
    return EXIT_CODES.ok;
  }

  try {
    validateCommandFlags(parsed);
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, command: parsed.command, includeHelp: true });
  }

  if (parsed.command === MIGRATION_COMMAND) {
    let result;
    try {
      // Deliberately before resolveProfile/resolvePaths: migration uses only
      // the helper's explicit source/target (or its read-only default plan)
      // and never touches the normal runtime state paths, lock or data dir.
      result = runMigrateDataCommand(parsed, { env });
    } catch (error) {
      return emitError(error, { wantsJson, stdout, stderr, command: parsed.command });
    }
    if (parsed.json) {
      stdout.write(`${JSON.stringify(result.json)}\n`);
    } else if (result.text) {
      const stream = result.stream === 'stderr' ? stderr : stdout;
      stream.write(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
    }
    return result.code;
  }

  let paths;
  let host;
  let port;
  let profile = null;
  let repoRoot = defaultRepoRoot;
  let nodePath = process.execPath;
  try {
    profile = resolveProfile({ profileConfig: parsed.profileConfig, env });
    if (profile?.repoRoot) repoRoot = profile.repoRoot;
    if (profile?.nodePath) nodePath = profile.nodePath;
    paths = resolvePaths(env);
    host = resolveHost(parsed.host, env);
    port = resolvePort(parsed.port, env, profile?.port ?? undefined);
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, command: parsed.command, includeHelp: true });
  }

  let result;
  try {
    switch (parsed.command) {
      case 'status': {
        const status = await getRuntimeStatus({ paths, repoRoot, fetchImpl });
        result = statusResult(status);
        break;
      }
      case 'start': {
        result = await startRuntime({
          env, paths, repoRoot, port, host,
          timeoutMs: parsed.timeoutMs ?? DEFAULT_START_TIMEOUT_MS,
          cockpitAutostart: parsed.cockpitAutostart,
          fetchImpl, nodePath,
        });
        break;
      }
      case 'stop': {
        result = await stopRuntime({
          env, paths, repoRoot,
          timeoutMs: parsed.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
          force: parsed.force,
          fetchImpl,
        });
        break;
      }
      case 'restart': {
        result = await restartRuntime({
          env, paths, repoRoot, port, host,
          startTimeoutMs: parsed.timeoutMs ?? DEFAULT_START_TIMEOUT_MS,
          stopTimeoutMs: parsed.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
          force: parsed.force,
          cockpitAutostart: parsed.cockpitAutostart,
          fetchImpl, nodePath,
        });
        break;
      }
      case 'doctor': {
        result = await doctorRuntime({ env, paths, repoRoot, port, host, profile, fetchImpl });
        break;
      }
      case 'logs': {
        result = readLogsRuntime({ env, paths, lines: parsed.lines ?? 50 });
        break;
      }
      default:
        throw new CliError(EXIT_CODES.usage, `Unknown command: ${parsed.command}`);
    }
  } catch (error) {
    return emitError(error, { wantsJson, stdout, stderr, command: parsed.command });
  }

  if (result && result.json && typeof result.json === 'object') {
    result.json.profile = profileDiagnostics(profile);
  }

  if (parsed.json) {
    stdout.write(`${JSON.stringify(result.json)}\n`);
  } else if (result.text) {
    const stream = result.stream === 'stderr' ? stderr : stdout;
    stream.write(result.text.endsWith('\n') ? result.text : `${result.text}\n`);
  }
  return result.code;
}

const INVOKED_DIRECTLY = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === SCRIPT_FILE;
  } catch {
    return false;
  }
})();

if (INVOKED_DIRECTLY) {
  runCli(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`${machineId}: ${error?.message ?? String(error)}\n`);
      process.exitCode = EXIT_CODES.error;
    });
}
