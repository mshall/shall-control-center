// Per-execution OS environment isolation (V6.4 A09, remaining slice).
//
// `buildExecutionEnvironment(context, options)` is a pure policy function: it
// derives a child-process environment from an explicit base environment and
// the immutable execution context, without touching process state.
//
// Modes:
//   isolated (default) — allow-list only non-credential variables. HOME,
//     TMPDIR/TMP/TEMP and the XDG directories point at deterministic
//     per-execution directories under `tempRoot`; PATH is restricted to
//     trusted system directories. SHALL_*, provider credentials, shell
//     startup hooks (BASH_ENV/ENV/ZDOTDIR/NODE_OPTIONS), SSH agents, cloud
//     credentials and owner-home paths are never inherited.
//   legacy — explicit owner-only compatibility mode used by the runtime for
//     the verified instance owner and the auth-unconfigured legacy runtime.
//     It returns an exact copy of the base environment.
//
// An 'isolated' result must be passed to `ensureExecutionEnvironment()` before
// spawning so HOME/TMPDIR exist with owner-only permissions.
//
// Nothing in this module logs. The returned object contains environment
// values and must never be serialized into prompts, checkpoints, audit events
// or responses.

import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const EXECUTION_ENVIRONMENT_MODES = Object.freeze(['isolated', 'legacy']);

// Non-credential locale/terminal hints safe to inherit. Every other name is
// dropped in isolated mode (the list is an allow-list, not a credential-name
// block-list).
const SAFE_INHERIT_KEYS = Object.freeze([
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES',
  'TZ', 'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR',
]);

// Windows needs these to start processes at all; they contain no credentials.
const SAFE_WINDOWS_KEYS = Object.freeze([
  'SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
]);

// Only trusted system locations survive PATH sanitization on POSIX. User
// home directories (including the runtime owner's) are excluded by design.
const SAFE_POSIX_PATH_PREFIXES = Object.freeze([
  '/usr/local', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  '/opt/homebrew', '/opt/local', '/Library', '/System',
  '/nix/store', '/var/run',
]);

const FALLBACK_POSIX_PATH = Object.freeze([
  '/usr/local/bin', '/usr/local/sbin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
]);

function isWithinHome(entry, home, platform) {
  if (!home) return false;
  const h = home.replace(/[\\/]+$/, '');
  if (!h) return false;
  if (platform === 'win32') {
    const lowerEntry = entry.toLowerCase();
    const lowerHome = h.toLowerCase();
    return lowerEntry === lowerHome || lowerEntry.startsWith(`${lowerHome}\\`) || lowerEntry.startsWith(`${lowerHome}/`);
  }
  return entry === h || entry.startsWith(`${h}/`);
}

function sanitizePath(rawPath, { home, platform }) {
  const out = [];
  const push = (entry) => { if (entry && !out.includes(entry)) out.push(entry); };
  const raw = typeof rawPath === 'string' ? rawPath : '';
  const parts = raw.split(platform === 'win32' ? ';' : ':');
  for (const part of parts) {
    const entry = part.trim();
    if (!entry || entry.includes('\0') || entry.split(/[\\/]+/).includes('..')) continue;
    if (platform === 'win32') {
      if (!/^[A-Za-z]:[\\/]/.test(entry)) continue;
      if (isWithinHome(entry, home, platform)) continue;
      push(entry);
      continue;
    }
    if (!entry.startsWith('/')) continue;
    if (isWithinHome(entry, home, platform)) continue;
    const allowed = SAFE_POSIX_PATH_PREFIXES.some((prefix) => entry === prefix || entry.startsWith(`${prefix}/`));
    if (!allowed) continue;
    push(entry);
  }
  // The runtime's own node binary directory is trusted (nvm/volta etc. may
  // live below the owner home); include it so node-based tests still resolve.
  const execDir = dirname(process.execPath);
  if (execDir && !execDir.includes('\0') && (platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(execDir) : execDir.startsWith('/'))) {
    push(execDir);
  }
  if (platform === 'win32') {
    push('C:\\Windows\\System32');
    push('C:\\Windows');
  } else {
    for (const entry of FALLBACK_POSIX_PATH) push(entry);
  }
  return out.join(platform === 'win32' ? ';' : ':');
}

function digestFor(context) {
  return createHash('sha256')
    .update(`${context.projectId ?? ''}\0${context.executionId}\0${context.contextHash ?? ''}`)
    .digest('hex')
    .slice(0, 24);
}

/**
 * Build the child-process environment for one immutable execution context.
 *
 * @param {object} context immutable execution context (`executionId` required)
 * @param {object} [options]
 * @param {Record<string,string|undefined>} [options.baseEnv] explicit parent env (default process.env)
 * @param {'isolated'|'legacy'} [options.mode] default 'isolated'
 * @param {string} [options.tempRoot] parent of per-execution HOME/TMPDIR (default os.tmpdir())
 * @param {NodeJS.Platform} [options.platform] default process.platform
 * @returns {{mode:'isolated'|'legacy', env:Record<string,string>, home:string|null, tmp:string|null, digest:string|null}}
 */
export function buildExecutionEnvironment(context, {
  baseEnv = process.env,
  mode = 'isolated',
  tempRoot = tmpdir(),
  platform = process.platform,
} = {}) {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    throw new TypeError('buildExecutionEnvironment requires an execution context object');
  }
  if (typeof context.executionId !== 'string' || !context.executionId.trim()) {
    throw new TypeError('buildExecutionEnvironment requires context.executionId');
  }
  if (!EXECUTION_ENVIRONMENT_MODES.includes(mode)) {
    throw new TypeError(`unknown execution environment mode '${String(mode)}'`);
  }
  const source = baseEnv && typeof baseEnv === 'object' ? baseEnv : {};

  if (mode === 'legacy') {
    // Explicit owner-only compatibility: exact copy of the parent environment.
    const env = {};
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string') env[key] = value;
    }
    return {
      mode,
      env,
      home: typeof source.HOME === 'string' && source.HOME ? source.HOME : null,
      tmp: typeof source.TMPDIR === 'string' && source.TMPDIR ? source.TMPDIR : null,
      digest: null,
    };
  }

  const root = resolve(typeof tempRoot === 'string' && tempRoot ? tempRoot : tmpdir());
  const digest = digestFor(context);
  const base = join(root, `exec-${digest}`);
  const home = join(base, 'home');
  const tmp = join(base, 'tmp');

  const env = {};
  for (const key of SAFE_INHERIT_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('\0')) env[key] = value;
  }
  if (platform === 'win32') {
    for (const key of SAFE_WINDOWS_KEYS) {
      const value = source[key];
      if (typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0')) env[key] = value;
    }
  }

  env.PATH = sanitizePath(source.PATH, { home: typeof source.HOME === 'string' ? source.HOME : null, platform });
  env.HOME = home;
  env.USERPROFILE = home;
  env.TMPDIR = tmp;
  env.TMP = tmp;
  env.TEMP = tmp;
  // Isolate per-user tool state/config so a child never reads the owner's
  // XDG/shell/provider config directories.
  env.XDG_CONFIG_HOME = join(home, '.config');
  env.XDG_CACHE_HOME = join(home, '.cache');
  env.XDG_DATA_HOME = join(home, '.local', 'share');
  env.XDG_STATE_HOME = join(home, '.local', 'state');
  env.CI = '1';
  env.NPM_CONFIG_FUND = 'false';
  env.NPM_CONFIG_AUDIT = 'false';
  // Git must not pick up owner config, credential helpers or prompts.
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(home, '.gitconfig');

  return { mode, env, home, tmp, digest };
}

/**
 * Create the per-execution HOME/TMPDIR of an 'isolated' environment with
 * owner-only permissions. No-op for 'legacy'. Safe to call repeatedly.
 */
export function ensureExecutionEnvironment(environment) {
  if (!environment || environment.mode !== 'isolated') return environment;
  if (typeof environment.home !== 'string' || typeof environment.tmp !== 'string') {
    throw new TypeError('isolated execution environment is missing home/tmp paths');
  }
  mkdirSync(environment.home, { recursive: true, mode: 0o700 });
  mkdirSync(environment.tmp, { recursive: true, mode: 0o700 });
  try { chmodSync(environment.home, 0o700); chmodSync(environment.tmp, 0o700); } catch { /* best effort on platforms without chmod */ }
  return environment;
}
