// Owner-defined compatible agent adapters loaded from ONE explicitly configured
// local JSON file. Nothing here scans directories, reads credentials, runs a
// command or enables an agent: this module only reads and validates data, and
// returns adapter objects in the same shape that discovery.js already consumes.
//
// Integration is intentionally NOT done in this file. The lead owns the wiring
// of loadCustomAdapters()/mergeCustomAdapters() into the discovery path, the
// package exports and any UI. See docs/guides/CUSTOM_AGENT_ADAPTERS.md.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { KNOWN_AGENT_ADAPTERS } from './discovery.js';

/** Environment variable that points at the single explicit adapter config file. */
export const CUSTOM_ADAPTERS_ENV = 'SHALL_AGENT_ADAPTERS_FILE';
/** Hard upper bound for the config file size. */
export const MAX_CUSTOM_ADAPTERS_FILE_BYTES = 256 * 1024;
/** Hard upper bound for the number of custom adapters in one file. */
export const MAX_CUSTOM_ADAPTERS = 32;
/** Hard upper bound for a single compiled regular-expression source. */
export const MAX_CUSTOM_ADAPTER_REGEX_LENGTH = 200;
/** Adapter key format shared with the built-in catalogue. */
export const CUSTOM_ADAPTER_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;

const NAME_MAX = 120;
const ICON_MAX = 8;
const TOKEN_MAX = 40;
const REQUIRED_CONFIG_MAX = 500;
const CAPABILITIES_MAX = 16;
const EXECUTION_MODES_MAX = 8;
const BINARIES_MAX = 8;
const APP_NAMES_MAX = 8;
const EXTRA_DIRS_MAX = 8;
const ARGS_MAX = 16;
const ARG_MAX = 300;
const APP_NAME_MAX = 120;
const ENDPOINT_MAX = 400;
const COMMAND_MAX = 400;

const TOKEN_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const BARE_COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;
const APP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._+-]*\.app$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const CREDENTIAL_FIELD_RE = /(token|secret|passw|cookie|credential|api[-_]?key|authorization|bearer|session|^env$|envvars?)/i;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const REQUIRED_ADAPTER_FIELDS = Object.freeze([
  'key', 'name', 'vendor', 'category', 'costCategory', 'localOrRemote', 'capabilities', 'executionModes',
]);
const ALLOWED_ADAPTER_FIELDS = Object.freeze([
  ...REQUIRED_ADAPTER_FIELDS,
  'icon', 'binaries', 'appNames', 'moduleCheck', 'authProbe', 'localEndpoint',
  'healthWhenInstalled', 'authWhenInstalled', 'requiredConfig',
]);

/** Thrown for every invalid custom-adapter configuration; `.code` is stable. */
export class CustomAdapterConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CustomAdapterConfigError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new CustomAdapterConfigError(code, message);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControl(value) {
  return CONTROL_RE.test(value);
}

function assertAllowedKeys(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (allowed.includes(key)) continue;
    if (CREDENTIAL_FIELD_RE.test(key)) {
      fail('custom-adapters/credential-field',
        `${where}: credential field '${key}' is not allowed; custom adapter files must not carry tokens, cookies, env or API keys`);
    }
    fail('custom-adapters/unknown-field', `${where}: unknown field '${key}' is not allowed (allowed: ${allowed.join(', ')})`);
  }
}

function boundedString(value, label, { min = 1, max, pattern, hint } = {}) {
  if (typeof value !== 'string') fail('custom-adapters/invalid-value', `${label} must be a string`);
  if (value.length < min || value.length > max) {
    fail('custom-adapters/invalid-value', `${label} must be between ${min} and ${max} characters`);
  }
  if (hasControl(value)) fail('custom-adapters/invalid-value', `${label} must not contain NUL or control characters`);
  if (min > 0 && !value.trim()) fail('custom-adapters/invalid-value', `${label} must not be blank`);
  if (pattern && !pattern.test(value)) fail('custom-adapters/invalid-value', `${label} ${hint ?? 'has an invalid format'}`);
  return value;
}

function boundedToken(value, label) {
  return boundedString(value, label, {
    min: 1, max: TOKEN_MAX, pattern: TOKEN_RE,
    hint: 'must be a lowercase token starting with a letter (a-z, 0-9, "-" or "_"; max 40 chars)',
  });
}

function boundedStringArray(value, label, { min = 0, max, itemMax }) {
  if (!Array.isArray(value)) fail('custom-adapters/invalid-value', `${label} must be an array of strings`);
  if (value.length < min || value.length > max) {
    fail('custom-adapters/invalid-value', `${label} must contain between ${min} and ${max} entries`);
  }
  return value.map((item, index) => boundedString(item, `${label}[${index}]`, { min: 0, max: itemMax }));
}

function tokenArray(value, label, { max }) {
  if (!Array.isArray(value)) fail('custom-adapters/invalid-value', `${label} must be an array of strings`);
  if (value.length < 1 || value.length > max) {
    fail('custom-adapters/invalid-value', `${label} must contain between 1 and ${max} entries`);
  }
  const seen = new Set();
  return value.map((item, index) => {
    const text = boundedToken(item, `${label}[${index}]`);
    if (seen.has(text)) fail('custom-adapters/invalid-value', `${label} must not contain duplicate entry '${text}'`);
    seen.add(text);
    return text;
  });
}

/**
 * A command is either a bare executable name or (where the discovery code can
 * use it) an absolute path. Relative paths, shell text and arguments embedded
 * in the command string are always rejected: args travel only in string arrays.
 */
function parseCommand(value, label, { allowAbsolute }) {
  boundedString(value, label, { min: 1, max: COMMAND_MAX });
  if (!value.includes('/')) {
    if (!BARE_COMMAND_RE.test(value)) {
      fail('custom-adapters/invalid-command',
        `${label} must be a bare executable name using only letters, digits, ".", "_", "+" or "-" (or an absolute path where allowed)`);
    }
    return { kind: 'bare', value, name: value };
  }
  if (!allowAbsolute) {
    fail('custom-adapters/invalid-command',
      `${label} must be a bare command name found on PATH; absolute paths are not supported for this probe by the current discovery resolver`);
  }
  if (!isAbsolute(value)) {
    fail('custom-adapters/invalid-command', `${label} must be a bare command name or an absolute path (relative paths are not allowed)`);
  }
  const resolved = resolve(value);
  if (resolved.length > COMMAND_MAX) fail('custom-adapters/invalid-command', `${label} is too long after resolution`);
  const name = basename(resolved);
  if (!name || name === '.' || name === '..' || !BARE_COMMAND_RE.test(name)) {
    fail('custom-adapters/invalid-command',
      `${label} must resolve to an executable with a simple file name (letters, digits, ".", "_", "+" or "-")`);
  }
  return { kind: 'absolute', value: resolved, name, dir: dirname(resolved) };
}

function parseExtraDirs(value, label) {
  if (!Array.isArray(value)) fail('custom-adapters/invalid-value', `${label} must be an array of directories`);
  if (value.length > EXTRA_DIRS_MAX) fail('custom-adapters/invalid-value', `${label} must contain at most ${EXTRA_DIRS_MAX} entries`);
  return value.map((entry, index) => {
    const dir = boundedString(entry, `${label}[${index}]`, { min: 1, max: COMMAND_MAX });
    if (dir.startsWith('~/')) {
      if (dir.split('/').includes('..')) fail('custom-adapters/invalid-command', `${label}[${index}] must not contain ".." path segments`);
      return dir;
    }
    if (!isAbsolute(dir)) {
      fail('custom-adapters/invalid-command', `${label}[${index}] must be an absolute directory or start with "~/"`);
    }
    if (dir.split('/').includes('..')) fail('custom-adapters/invalid-command', `${label}[${index}] must not contain ".." path segments`);
    return dir;
  });
}

function parseBinaries(value, where) {
  if (!Array.isArray(value)) fail('custom-adapters/invalid-value', `${where}: field 'binaries' must be an array`);
  if (value.length < 1 || value.length > BINARIES_MAX) {
    fail('custom-adapters/invalid-value', `${where}: field 'binaries' must contain between 1 and ${BINARIES_MAX} entries`);
  }
  return value.map((entry, index) => {
    const field = (suffix = '') => `${where} field 'binaries[${index}]${suffix}'`;
    if (!isPlainObject(entry)) fail('custom-adapters/invalid-value', `${field()} must be an object`);
    assertAllowedKeys(entry, ['name', 'versionArgs', 'extraDirs'], field());
    if (entry.name === undefined) fail('custom-adapters/invalid-value', `${field('.name')} is required`);
    const command = parseCommand(entry.name, field('.name'), { allowAbsolute: true });
    const versionArgs = entry.versionArgs === undefined
      ? [] : boundedStringArray(entry.versionArgs, field('.versionArgs'), { min: 0, max: ARGS_MAX, itemMax: ARG_MAX });
    const extraDirs = entry.extraDirs === undefined ? undefined : parseExtraDirs(entry.extraDirs, field('.extraDirs'));
    if (command.kind === 'absolute') {
      // discovery.js resolves binaries through findExecutable(), which rejects
      // names containing "/". Normalize an absolute binary path to its basename
      // plus its directory in extraDirs so the existing resolver can use it.
      const dirs = [];
      for (const dir of [command.dir, ...(extraDirs ?? [])]) if (!dirs.includes(dir)) dirs.push(dir);
      return { name: command.name, versionArgs, extraDirs: dirs };
    }
    const out = { name: command.name, versionArgs };
    if (extraDirs !== undefined) out.extraDirs = extraDirs;
    return out;
  });
}

function parseAppNames(value, where) {
  if (!Array.isArray(value)) fail('custom-adapters/invalid-value', `${where}: field 'appNames' must be an array`);
  if (value.length < 1 || value.length > APP_NAMES_MAX) {
    fail('custom-adapters/invalid-value', `${where}: field 'appNames' must contain between 1 and ${APP_NAMES_MAX} entries`);
  }
  return value.map((name, index) => boundedString(name, `${where} field 'appNames[${index}]'`, {
    min: 1, max: APP_NAME_MAX, pattern: APP_NAME_RE,
    hint: 'must be a macOS bundle name ending in ".app" with no path separators',
  }));
}

function compileRegex(source, flags, label) {
  boundedString(source, label, { min: 1, max: MAX_CUSTOM_ADAPTER_REGEX_LENGTH });
  let flagString = '';
  if (flags !== undefined) {
    if (typeof flags !== 'string' || !/^[ims]{0,3}$/.test(flags) || new Set(flags).size !== flags.length) {
      fail('custom-adapters/invalid-regex', `${label} flags must be a string of unique flag characters from "ims"`);
    }
    flagString = flags;
  }
  try {
    return new RegExp(source, flagString);
  } catch (error) {
    return fail('custom-adapters/invalid-regex', `${label} is not a valid regular expression: ${error.message}`);
  }
}

function parseAuthProbe(value, where) {
  const field = (suffix = '') => `${where} field 'authProbe${suffix}'`;
  if (!isPlainObject(value)) fail('custom-adapters/invalid-value', `${field()} must be an object`);
  assertAllowedKeys(value, ['cmd', 'args', 'match', 'negate', 'flags'], field());
  if (value.cmd === undefined) fail('custom-adapters/invalid-value', `${field('.cmd')} is required`);
  // discovery.js passes authProbe.cmd to findExecutable(), which throws on any
  // command containing "/", so only a bare name can work there today.
  const command = parseCommand(value.cmd, field('.cmd'), { allowAbsolute: false });
  const args = value.args === undefined
    ? [] : boundedStringArray(value.args, field('.args'), { min: 0, max: ARGS_MAX, itemMax: ARG_MAX });
  if (value.match === undefined) fail('custom-adapters/invalid-value', `${field('.match')} is required`);
  const match = compileRegex(value.match, value.flags, field('.match'));
  const probe = { cmd: command.name, args, match };
  if (value.negate !== undefined) probe.negate = compileRegex(value.negate, value.flags, field('.negate'));
  return probe;
}

function parseModuleCheck(value, where) {
  const field = (suffix = '') => `${where} field 'moduleCheck${suffix}'`;
  if (!isPlainObject(value)) fail('custom-adapters/invalid-value', `${field()} must be an object`);
  assertAllowedKeys(value, ['cmd', 'args', 'match', 'flags'], field());
  if (value.cmd === undefined) fail('custom-adapters/invalid-value', `${field('.cmd')} is required`);
  // discovery.js runs moduleCheck.cmd directly, so a bare name or absolute path both work.
  const command = parseCommand(value.cmd, field('.cmd'), { allowAbsolute: true });
  const args = value.args === undefined
    ? [] : boundedStringArray(value.args, field('.args'), { min: 0, max: ARGS_MAX, itemMax: ARG_MAX });
  if (value.match === undefined) fail('custom-adapters/invalid-value', `${field('.match')} is required`);
  const match = compileRegex(value.match, value.flags, field('.match'));
  return { cmd: command.value, args, match };
}

function parseLocalEndpoint(value, label) {
  boundedString(value, label, { min: 1, max: ENDPOINT_MAX });
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('custom-adapters/invalid-endpoint', `${label} must be a valid http(s) loopback URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail('custom-adapters/invalid-endpoint', `${label} must use http: or https:`);
  }
  if (url.username || url.password) {
    fail('custom-adapters/invalid-endpoint', `${label} must not embed credentials`);
  }
  if (url.search || url.hash) {
    fail('custom-adapters/invalid-endpoint', `${label} must not contain a query string or fragment`);
  }
  const host = url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    fail('custom-adapters/invalid-endpoint',
      `${label} hostname '${url.hostname}' is not a loopback host (allowed: 127.0.0.1, localhost, [::1])`);
  }
  return value;
}

function parseAdapter(raw, index) {
  const anonymousWhere = `adapter #${index + 1}`;
  if (!isPlainObject(raw)) fail('custom-adapters/invalid-value', `${anonymousWhere} must be an object`);
  if (raw.key === undefined) fail('custom-adapters/invalid-key', `${anonymousWhere} is missing required field 'key'`);
  if (typeof raw.key !== 'string' || !CUSTOM_ADAPTER_KEY_PATTERN.test(raw.key)) {
    fail('custom-adapters/invalid-key',
      `${anonymousWhere} field 'key' must match ${String(CUSTOM_ADAPTER_KEY_PATTERN)} (2-40 lowercase letters, digits or hyphens, starting with a letter or digit)`);
  }
  const key = raw.key;
  const where = `adapter #${index + 1} (key '${key}')`;
  assertAllowedKeys(raw, ALLOWED_ADAPTER_FIELDS, where);
  for (const field of REQUIRED_ADAPTER_FIELDS) {
    if (raw[field] === undefined) fail('custom-adapters/invalid-value', `${where} is missing required field '${field}'`);
  }
  const adapter = {
    key,
    name: boundedString(raw.name, `${where} field 'name'`, { min: 1, max: NAME_MAX }),
    vendor: boundedString(raw.vendor, `${where} field 'vendor'`, { min: 1, max: NAME_MAX }),
    category: boundedToken(raw.category, `${where} field 'category'`),
    costCategory: boundedToken(raw.costCategory, `${where} field 'costCategory'`),
    localOrRemote: boundedToken(raw.localOrRemote, `${where} field 'localOrRemote'`),
    capabilities: tokenArray(raw.capabilities, `${where} field 'capabilities'`, { max: CAPABILITIES_MAX }),
    executionModes: tokenArray(raw.executionModes, `${where} field 'executionModes'`, { max: EXECUTION_MODES_MAX }),
  };
  if (raw.icon !== undefined) adapter.icon = boundedString(raw.icon, `${where} field 'icon'`, { min: 1, max: ICON_MAX });
  if (raw.binaries !== undefined) adapter.binaries = parseBinaries(raw.binaries, where);
  if (raw.appNames !== undefined) adapter.appNames = parseAppNames(raw.appNames, where);
  if (raw.moduleCheck !== undefined) adapter.moduleCheck = parseModuleCheck(raw.moduleCheck, where);
  if (raw.authProbe !== undefined) adapter.authProbe = parseAuthProbe(raw.authProbe, where);
  if (raw.localEndpoint !== undefined) adapter.localEndpoint = parseLocalEndpoint(raw.localEndpoint, `${where} field 'localEndpoint'`);
  if (raw.healthWhenInstalled !== undefined) adapter.healthWhenInstalled = boundedToken(raw.healthWhenInstalled, `${where} field 'healthWhenInstalled'`);
  if (raw.authWhenInstalled !== undefined) adapter.authWhenInstalled = boundedToken(raw.authWhenInstalled, `${where} field 'authWhenInstalled'`);
  if (raw.requiredConfig !== undefined) adapter.requiredConfig = boundedString(raw.requiredConfig, `${where} field 'requiredConfig'`, { min: 1, max: REQUIRED_CONFIG_MAX });
  return adapter;
}

function parseConfig(parsed) {
  let rawAdapters;
  if (Array.isArray(parsed)) {
    rawAdapters = parsed;
  } else if (isPlainObject(parsed)) {
    assertAllowedKeys(parsed, ['version', 'adapters'], 'config');
    if (parsed.version !== 1) fail('custom-adapters/invalid-schema', 'config.version must be the number 1');
    if (!Array.isArray(parsed.adapters)) fail('custom-adapters/invalid-schema', 'config.adapters must be an array');
    rawAdapters = parsed.adapters;
  } else {
    fail('custom-adapters/invalid-schema', 'config must be a JSON object {"version": 1, "adapters": [...]} or an array of adapters');
  }
  if (rawAdapters.length > MAX_CUSTOM_ADAPTERS) {
    fail('custom-adapters/invalid-schema', `config must contain at most ${MAX_CUSTOM_ADAPTERS} adapters (got ${rawAdapters.length})`);
  }
  const firstIndexByKey = new Map();
  const adapters = rawAdapters.map((raw, index) => {
    const adapter = parseAdapter(raw, index);
    if (firstIndexByKey.has(adapter.key)) {
      fail('custom-adapters/duplicate-key',
        `duplicate adapter key '${adapter.key}' (adapter #${firstIndexByKey.get(adapter.key) + 1} and adapter #${index + 1})`);
    }
    firstIndexByKey.set(adapter.key, index);
    return adapter;
  });
  return adapters;
}

function normalizeKnownKeys(knownKeys) {
  const source = knownKeys === undefined ? KNOWN_AGENT_ADAPTERS : knownKeys;
  if (source === null || typeof source === 'string' || typeof source?.[Symbol.iterator] !== 'function') {
    fail('custom-adapters/invalid-argument',
      'knownKeys must be an iterable of adapter key strings (or adapter objects with a key), e.g. KNOWN_AGENT_ADAPTERS');
  }
  const keys = new Set();
  for (const entry of source) {
    const key = typeof entry === 'string' ? entry : entry?.key;
    if (typeof key !== 'string' || !key) {
      fail('custom-adapters/invalid-argument', 'knownKeys entries must be non-empty key strings or adapter objects with a key');
    }
    keys.add(key);
  }
  return keys;
}

function expandHome(filePath) {
  if (filePath === '~') return homedir();
  if (filePath.startsWith('~/')) return join(homedir(), filePath.slice(2));
  return filePath;
}

function readConfigFile(resolvedPath) {
  const prefix = `custom agent adapters file '${resolvedPath}'`;
  let stats;
  try {
    stats = lstatSync(resolvedPath);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') fail('custom-adapters/not-found', `${prefix} was not found`);
    fail('custom-adapters/unreadable', `${prefix} cannot be inspected: ${error.message}`);
  }
  if (stats.isSymbolicLink()) {
    fail('custom-adapters/symlink', `${prefix} is a symbolic link; symlinked config files are refused — pass the real file path`);
  }
  if (!stats.isFile()) fail('custom-adapters/not-regular-file', `${prefix} must be a regular file`);
  if (stats.size > MAX_CUSTOM_ADAPTERS_FILE_BYTES) {
    fail('custom-adapters/too-large', `${prefix} exceeds the ${MAX_CUSTOM_ADAPTERS_FILE_BYTES}-byte limit (got ${stats.size} bytes)`);
  }
  let fd;
  try {
    fd = openSync(resolvedPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  } catch (error) {
    if (error.code === 'ELOOP') {
      fail('custom-adapters/symlink', `${prefix} is a symbolic link; symlinked config files are refused — pass the real file path`);
    }
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') fail('custom-adapters/not-found', `${prefix} was not found`);
    fail('custom-adapters/unreadable', `${prefix} could not be opened: ${error.message}`);
  }
  try {
    const fstats = fstatSync(fd);
    if (!fstats.isFile()) fail('custom-adapters/not-regular-file', `${prefix} must be a regular file`);
    if (fstats.size > MAX_CUSTOM_ADAPTERS_FILE_BYTES) {
      fail('custom-adapters/too-large', `${prefix} exceeds the ${MAX_CUSTOM_ADAPTERS_FILE_BYTES}-byte limit (got ${fstats.size} bytes)`);
    }
    const chunks = [];
    let total = 0;
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      total += read;
      if (total > MAX_CUSTOM_ADAPTERS_FILE_BYTES) {
        fail('custom-adapters/too-large', `${prefix} exceeds the ${MAX_CUSTOM_ADAPTERS_FILE_BYTES}-byte limit`);
      }
      chunks.push(Buffer.from(buffer.subarray(0, read)));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    if (error instanceof CustomAdapterConfigError) throw error;
    return fail('custom-adapters/unreadable', `${prefix} could not be read: ${error.message}`);
  } finally {
    closeSync(fd);
  }
}

function decodeAndParse(buffer, resolvedPath) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    fail('custom-adapters/invalid-json', `custom agent adapters file '${resolvedPath}' is not valid UTF-8 text`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch (error) {
    return fail('custom-adapters/invalid-json', `custom agent adapters file '${resolvedPath}' is not valid JSON: ${error.message}`);
  }
}

/**
 * Load and validate owner-defined adapters from one explicitly configured file.
 *
 * - `filePath` wins when given; otherwise `env.SHALL_AGENT_ADAPTERS_FILE` is used.
 * - When neither is set (or the env value is blank) the result is `[]`.
 * - A leading `~/` is expanded. Symlinked config files are refused.
 * - Every error throws `CustomAdapterConfigError`; no partial result is ever returned.
 *
 * @param {{filePath?: string, env?: Record<string, string|undefined>, knownKeys?: Iterable<string|{key:string}>}} [options]
 * @returns {object[]} adapter objects shaped for discovery.js (regex fields are RegExp)
 */
export function loadCustomAdapters({ filePath, env = process.env, knownKeys } = {}) {
  let candidate;
  if (filePath !== undefined && filePath !== null) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      fail('custom-adapters/invalid-path', 'filePath must be a non-empty string');
    }
    candidate = filePath;
  } else {
    const envValue = env === null || env === undefined ? undefined : env[CUSTOM_ADAPTERS_ENV];
    if (envValue === undefined || envValue === null) return [];
    if (typeof envValue !== 'string') fail('custom-adapters/invalid-path', `environment variable ${CUSTOM_ADAPTERS_ENV} must be a string path`);
    if (!envValue.trim()) return [];
    candidate = envValue.trim();
  }
  if (candidate.includes('\0')) fail('custom-adapters/invalid-path', 'adapter config path must not contain NUL');
  const resolvedPath = resolve(expandHome(candidate));
  const known = normalizeKnownKeys(knownKeys);

  const parsed = decodeAndParse(readConfigFile(resolvedPath), resolvedPath);
  let adapters;
  try {
    adapters = parseConfig(parsed);
  } catch (error) {
    if (error instanceof CustomAdapterConfigError) {
      throw new CustomAdapterConfigError(error.code, `custom agent adapters file '${resolvedPath}': ${error.message}`);
    }
    throw error;
  }
  for (let index = 0; index < adapters.length; index += 1) {
    const adapter = adapters[index];
    if (known.has(adapter.key)) {
      fail('custom-adapters/duplicate-key',
        `custom agent adapters file '${resolvedPath}': adapter #${index + 1} key '${adapter.key}' collides with a known adapter key`);
    }
  }
  return adapters;
}

/**
 * Combine a known adapter list with loaded custom adapters, rejecting any
 * duplicate key across or within either list. Inputs are not mutated.
 */
export function mergeCustomAdapters(known, custom) {
  if (!Array.isArray(known)) fail('custom-adapters/invalid-argument', 'known must be an array of adapters');
  if (!Array.isArray(custom)) fail('custom-adapters/invalid-argument', 'custom must be an array of adapters');
  const seen = new Map();
  const combined = [];
  for (const [group, list] of [['known', known], ['custom', custom]]) {
    list.forEach((adapter, index) => {
      if (!isPlainObject(adapter) || typeof adapter.key !== 'string' || !adapter.key) {
        fail('custom-adapters/invalid-argument', `${group}[${index}] must be an adapter object with a non-empty string key`);
      }
      if (seen.has(adapter.key)) {
        fail('custom-adapters/duplicate-key',
          `duplicate adapter key '${adapter.key}' (${seen.get(adapter.key)} and ${group}[${index}])`);
      }
      seen.set(adapter.key, `${group}[${index}]`);
      combined.push(adapter);
    });
  }
  return combined;
}

/**
 * JSON-safe summary of loaded custom adapters for UI/logging. Regex objects are
 * rendered as their source strings, so the result can be serialized directly.
 */
export function describeCustomAdapterConfig(custom = []) {
  if (!Array.isArray(custom)) {
    fail('custom-adapters/invalid-argument', 'describeCustomAdapterConfig expects an array of loaded custom adapters');
  }
  const source = (value) => (value instanceof RegExp ? value.source : (typeof value === 'string' ? value : null));
  const flags = (value) => (value instanceof RegExp ? value.flags : '');
  return {
    count: custom.length,
    adapters: custom.map((adapter) => ({
      key: adapter.key ?? null,
      name: adapter.name ?? null,
      vendor: adapter.vendor ?? null,
      icon: adapter.icon ?? null,
      category: adapter.category ?? null,
      costCategory: adapter.costCategory ?? null,
      localOrRemote: adapter.localOrRemote ?? null,
      capabilities: [...(adapter.capabilities ?? [])],
      executionModes: [...(adapter.executionModes ?? [])],
      binaries: (adapter.binaries ?? []).map((binary) => ({
        name: binary.name,
        versionArgs: [...(binary.versionArgs ?? [])],
        extraDirs: [...(binary.extraDirs ?? [])],
      })),
      appNames: [...(adapter.appNames ?? [])],
      authProbe: adapter.authProbe ? {
        cmd: adapter.authProbe.cmd,
        args: [...(adapter.authProbe.args ?? [])],
        match: source(adapter.authProbe.match),
        negate: adapter.authProbe.negate === undefined ? null : source(adapter.authProbe.negate),
        flags: flags(adapter.authProbe.match),
      } : null,
      moduleCheck: adapter.moduleCheck ? {
        cmd: adapter.moduleCheck.cmd,
        args: [...(adapter.moduleCheck.args ?? [])],
        match: source(adapter.moduleCheck.match),
        flags: flags(adapter.moduleCheck.match),
      } : null,
      localEndpoint: adapter.localEndpoint ?? null,
      healthWhenInstalled: adapter.healthWhenInstalled ?? null,
      authWhenInstalled: adapter.authWhenInstalled ?? null,
      requiredConfig: adapter.requiredConfig ?? null,
    })),
  };
}
