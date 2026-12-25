#!/usr/bin/env node
// User-level launchd service manager for the controller-side remote worker.
//
//   install    write ~/Library/LaunchAgents/com.vanthor.remote-worker.plist and
//              bootstrap it into gui/<uid> (no sudo, no system domain)
//   status     plist + launchctl state + worker state/heartbeat + halt sentinel
//   uninstall  bootout the label and remove the plist (state/logs are kept)
//   resume     clear the corruption halt sentinel and kickstart a loaded job
//   plist      print the generated LaunchAgent XML (no side effects)
//
// Everything is absolute: ProgramArguments[0] is the absolute node binary,
// ProgramArguments[1] the absolute worker script path. The plist contains no
// token (the worker reads its 0600 token file by node name at runtime).
//
// Test-only knobs: --label / --plist-dir / --logs-dir / --state-dir let tests
// build and unload a temp-label plist, and --skip-launchctl stages files only.
// A permanent install must use the defaults after this branch is merged.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RemoteWorkerStateError } from '../../packages/shall-product/src/remoteWorkerState.js';
import { RemoteWorkerStore, defaultRemoteWorkerStateDir } from './vanthor-remote-worker-store.mjs';
import {
  DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS,
  DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS,
  DEFAULT_DAEMON_INTERVAL_MS,
  clearDaemonHalt,
  readDaemonHalt,
} from './vanthor-remote-worker-daemon.mjs';
import { DEFAULT_LOG_KEEP, DEFAULT_LOG_MAX_BYTES } from './vanthor-remote-worker-log.mjs';

export const SERVICE_LABEL = 'com.vanthor.remote-worker';
export const SERVICE_SCHEMA = 'shall.remote-worker.service.v1';
export const DEFAULT_SERVICE_NODE_NAME = 'vanthor-intel-worker';
export const DEFAULT_API_URL = 'http://127.0.0.1:3996';
export const DEFAULT_THROTTLE_SECONDS = 60;
export const DEFAULT_SERVICE_INTERVAL_MS = DEFAULT_DAEMON_INTERVAL_MS;
export const SERVICE_ENV_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
export const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../..');
export const WORKER_SCRIPT_PATH = path.join(HERE, 'vanthor-remote-worker.mjs');

export class ServiceError extends Error {
  constructor(message, code = 'service-error') {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
  }
}

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : 0);
const isInt = (value) => Number.isInteger(value);

function expandLocalPath(value) {
  if (typeof value !== 'string') return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function absolutize(value, fallback, name) {
  const raw = value == null ? fallback : value;
  if (typeof raw !== 'string' || raw.length === 0) throw new ServiceError(`${name} must be a non-empty path`);
  const expanded = expandLocalPath(raw);
  if (!path.isAbsolute(expanded)) throw new ServiceError(`${name} must be an absolute path: ${raw}`);
  const resolved = path.resolve(expanded);
  if (/[\u0000-\u001f\u007f]/u.test(resolved)) throw new ServiceError(`${name} must not contain control characters`);
  return resolved;
}

function assertPlain(value, name, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) throw new ServiceError(`${name} must be text`);
  if (/[\u0000-\u001f\u007f]/u.test(value)) throw new ServiceError(`${name} must not contain control characters`);
  return value;
}

function assertInt(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!isInt(value) || value < min || value > max) throw new ServiceError(`${name} must be an integer within ${min}..${max}`);
  return value;
}

/** Escape text for an XML element body (plist <string>, <key>). */
export function escapeXmlText(value) {
  return String(value)
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

/**
 * Normalise service options into an absolute config. Pure (no filesystem
 * writes, no launchctl). Throws ServiceError on invalid input.
 */
export function buildServiceConfig(input = {}) {
  const home = os.homedir();
  const uid = isInt(input.uid) ? input.uid : currentUid();
  const label = input.label ?? SERVICE_LABEL;
  if (typeof label !== 'string' || !LABEL_RE.test(label)) {
    throw new ServiceError('label must match ^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$');
  }
  if (/^\.|\.\./u.test(label)) throw new ServiceError('label must not contain path traversal');
  const nodeName = input.nodeName ?? DEFAULT_SERVICE_NODE_NAME;
  if (typeof nodeName !== 'string' || !/^[A-Za-z0-9._-]{1,90}$/u.test(nodeName)) throw new ServiceError('nodeName is invalid');

  const plistDir = absolutize(input.plistDir, path.join(home, 'Library', 'LaunchAgents'), 'plistDir');
  const logsDir = absolutize(
    input.logsDir,
    path.join(home, 'Library', 'Application Support', 'shall-control-center-dev', 'remote-workers', 'logs'),
    'logsDir',
  );
  const stateDir = absolutize(input.stateDir, defaultRemoteWorkerStateDir(nodeName, home), 'stateDir');
  const plistPath = absolutize(input.plistPath, path.join(plistDir, `${label}.plist`), 'plistPath');
  if (!plistPath.endsWith('.plist')) throw new ServiceError('plistPath must end with .plist');

  const nodePath = absolutize(input.nodePath ?? input.nodeBin, process.execPath, 'nodePath');
  const scriptPath = absolutize(input.scriptPath, WORKER_SCRIPT_PATH, 'scriptPath');
  const workingDir = absolutize(input.workingDir, REPO_ROOT, 'workingDir');
  const tokenFile = input.tokenFile == null ? null : absolutize(input.tokenFile, null, 'tokenFile');

  const intervalMs = assertInt(input.intervalMs ?? DEFAULT_SERVICE_INTERVAL_MS, 'intervalMs', { min: 1000, max: 3600000 });
  const throttleSeconds = assertInt(input.throttleSeconds ?? DEFAULT_THROTTLE_SECONDS, 'throttleSeconds', { min: 10, max: 3600 });
  const logMaxBytes = assertInt(input.logMaxBytes ?? DEFAULT_LOG_MAX_BYTES, 'logMaxBytes', { min: 1024, max: 1024 * 1024 * 1024 });
  const logKeep = assertInt(input.logKeep ?? DEFAULT_LOG_KEEP, 'logKeep', { min: 0, max: 50 });
  const cooldownMs = assertInt(input.cooldownMs ?? DEFAULT_DAEMON_EXHAUSTED_COOLDOWN_MS, 'cooldownMs', { min: 0, max: 86400000 });
  const maxErrorBackoffMs = assertInt(
    input.maxErrorBackoffMs ?? DEFAULT_DAEMON_ERROR_BACKOFF_MAX_MS, 'maxErrorBackoffMs', { min: intervalMs, max: 86400000 },
  );

  const apiUrl = assertPlain(input.apiUrl ?? process.env.SHALL_LOCAL_API_URL ?? DEFAULT_API_URL, 'apiUrl');
  let parsedUrl;
  try { parsedUrl = new URL(apiUrl); } catch { throw new ServiceError('apiUrl must be a URL, e.g. http://127.0.0.1:3996'); }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new ServiceError('apiUrl must use http or https');
  if (parsedUrl.username || parsedUrl.password) throw new ServiceError('apiUrl must not embed credentials');

  const domain = input.domain ?? `gui/${uid}`;
  if (typeof domain !== 'string' || !/^(?:gui|user)\/\d+$/u.test(domain)) throw new ServiceError('domain must look like gui/<uid>');

  const heartbeatOnly = input.driveJobs === true ? false : (input.heartbeatOnly ?? true) === true;

  return {
    schema: SERVICE_SCHEMA,
    label,
    uid,
    domain,
    nodeName,
    nodePath,
    scriptPath,
    workingDir,
    stateDir,
    logsDir,
    plistDir,
    plistPath,
    tokenFile,
    apiUrl: apiUrl.replace(/\/+$/u, ''),
    intervalMs,
    throttleSeconds,
    logMaxBytes,
    logKeep,
    cooldownMs,
    maxErrorBackoffMs,
    heartbeatOnly,
    logFile: path.join(logsDir, 'worker.log'),
    stdoutLogPath: path.join(logsDir, 'launchd.out.log'),
    stderrLogPath: path.join(logsDir, 'launchd.err.log'),
    envPath: SERVICE_ENV_PATH,
    home,
  };
}

/** The exact argv launchd runs: absolute node, absolute script, daemon flags. */
export function programArguments(config) {
  const args = [config.nodePath, config.scriptPath, 'daemon'];
  if (config.heartbeatOnly) args.push('--heartbeat-only');
  args.push(
    '--state-dir', config.stateDir,
    '--daemon-interval-ms', String(config.intervalMs),
    '--api-url', config.apiUrl,
    '--log-file', config.logFile,
    '--log-max-bytes', String(config.logMaxBytes),
    '--log-keep', String(config.logKeep),
    '--daemon-exhausted-cooldown-ms', String(config.cooldownMs),
    '--daemon-error-backoff-max-ms', String(config.maxErrorBackoffMs),
  );
  if (config.tokenFile) args.push('--token-file', config.tokenFile);
  return args;
}

function xmlString(value, name, { allowEmpty = false } = {}) {
  assertPlain(value, name, { allowEmpty });
  return `\t\t<string>${escapeXmlText(value)}</string>`;
}

/**
 * Render the LaunchAgent plist. RunAtLoad true; KeepAlive only on non-zero
 * exit (SuccessfulExit=false) with ThrottleInterval so launchd restarts a
 * crashed/operator-blocked daemon at most once per throttle window, but stops
 * when the daemon exits 0 (SIGTERM-free clean stop or the corruption halt).
 */
export function buildLaunchAgentPlist(configInput) {
  const config = configInput?.schema === SERVICE_SCHEMA ? configInput : buildServiceConfig(configInput);
  const args = programArguments(config);
  if (!path.isAbsolute(args[0]) || !path.isAbsolute(args[1])) {
    throw new ServiceError('ProgramArguments[0] (node) and ProgramArguments[1] (worker script) must be absolute paths');
  }
  for (const [index, arg] of args.entries()) {
    if (typeof arg !== 'string' || arg.length === 0) throw new ServiceError(`ProgramArguments[${index}] must be non-empty text`);
    if (/[\u0000-\u001f\u007f]/u.test(arg)) throw new ServiceError(`ProgramArguments[${index}] must not contain control characters`);
  }
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">');
  lines.push('<plist version="1.0">');
  lines.push('<dict>');
  lines.push('\t<key>Label</key>');
  lines.push(`\t<string>${escapeXmlText(config.label)}</string>`);
  lines.push('\t<key>ProgramArguments</key>');
  lines.push('\t<array>');
  for (const arg of args) lines.push(xmlString(arg, 'ProgramArguments entry'));
  lines.push('\t</array>');
  lines.push('\t<key>WorkingDirectory</key>');
  lines.push(xmlString(config.workingDir, 'WorkingDirectory'));
  lines.push('\t<key>RunAtLoad</key>');
  lines.push('\t<true/>');
  lines.push('\t<key>KeepAlive</key>');
  lines.push('\t<dict>');
  lines.push('\t\t<key>SuccessfulExit</key>');
  lines.push('\t\t<false/>');
  lines.push('\t</dict>');
  lines.push('\t<key>ThrottleInterval</key>');
  lines.push(`\t<integer>${config.throttleSeconds}</integer>`);
  lines.push('\t<key>ProcessType</key>');
  lines.push('\t<string>Background</string>');
  lines.push('\t<key>StandardOutPath</key>');
  lines.push(xmlString(config.stdoutLogPath, 'StandardOutPath'));
  lines.push('\t<key>StandardErrorPath</key>');
  lines.push(xmlString(config.stderrLogPath, 'StandardErrorPath'));
  lines.push('\t<key>EnvironmentVariables</key>');
  lines.push('\t<dict>');
  lines.push('\t\t<key>HOME</key>');
  lines.push(`\t\t<string>${escapeXmlText(config.home)}</string>`);
  lines.push('\t\t<key>PATH</key>');
  lines.push(`\t\t<string>${escapeXmlText(config.envPath)}</string>`);
  lines.push('\t</dict>');
  lines.push('</dict>');
  lines.push('</plist>');
  return `${lines.join('\n')}\n`;
}

// --- launchctl helpers -------------------------------------------------------

export function defaultLaunchctl(args) {
  const result = spawnSync('launchctl', args, { encoding: 'utf8' });
  return {
    status: typeof result.status === 'number' ? result.status : null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
  };
}

function syncSleep(ms) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(wait, 0, 0, Math.max(0, ms));
}

function launchctlOutcome(result) {
  return {
    status: result?.status ?? null,
    stderr: String(result?.stderr ?? result?.error ?? '').trim().slice(0, 400),
  };
}

/** Parse the handful of scalars we surface from `launchctl print`. */
export function parseLaunchctlPrint(stdout) {
  const text = String(stdout ?? '');
  const pick = (re) => { const m = text.match(re); return m ? m[1].trim() : null; };
  const state = pick(/^\s*state\s*=\s*(.+)$/mu);
  const pidRaw = pick(/^\s*pid\s*=\s*(\d+)\s*$/mu);
  const exitRaw = pick(/^\s*last exit code\s*=\s*(-?\d+)\s*$/mu);
  const runsRaw = pick(/^\s*runs\s*=\s*(\d+)\s*$/mu);
  return {
    state,
    pid: pidRaw == null ? null : Number(pidRaw),
    lastExitCode: exitRaw == null ? null : Number(exitRaw),
    runs: runsRaw == null ? null : Number(runsRaw),
  };
}

function plutilLint(plistPath) {
  const result = spawnSync('plutil', ['-lint', plistPath], { encoding: 'utf8' });
  return {
    status: typeof result.status === 'number' ? result.status : null,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? result.error?.message ?? '').trim(),
  };
}

function readLockPid(stateDir, name) {
  const file = path.join(stateDir, name);
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return { file, pid: null, alive: false };
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch (error) { alive = error.code === 'EPERM'; }
    return { file, pid, alive };
  } catch { return { file, pid: null, alive: false }; }
}

function logFileInfo(file) {
  try { const stat = fs.statSync(file); return { path: file, exists: true, size: stat.size, mode: (stat.mode & 0o777).toString(8) }; }
  catch { return { path: file, exists: false, size: null, mode: null }; }
}

// --- service commands -------------------------------------------------------

/**
 * Install (or re-install) the LaunchAgent. Validates state first (fail closed:
 * a corrupt state is never given a service and its bytes are untouched), clears
 * a stale corruption halt sentinel, writes the plist, lints it with plutil and
 * bootstraps gui/<uid>/<label>. No sudo.
 */
export function installService(configInput, deps = {}) {
  const config = configInput?.schema === SERVICE_SCHEMA ? configInput : buildServiceConfig(configInput);
  const launchctl = deps.launchctl ?? defaultLaunchctl;
  const skipLaunchctl = deps.skipLaunchctl === true;

  const store = new RemoteWorkerStore({ dir: config.stateDir });
  if (!store.exists()) throw new ServiceError(`no remote-worker state at ${store.statePath}; run the worker "init" first`);
  store.load(); // RemoteWorkerStateError('corrupt-state'|'secret-material') propagates -> exit 5

  fs.mkdirSync(config.plistDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(config.logsDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(config.workingDir)) throw new ServiceError(`working directory does not exist: ${config.workingDir}`);

  const clearedHalt = clearDaemonHalt(config.stateDir);

  const plistText = buildLaunchAgentPlist(config);
  const tmp = path.join(config.plistDir, `.${path.basename(config.plistPath)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, plistText, { encoding: 'utf8', mode: 0o644 });
  fs.renameSync(tmp, config.plistPath);
  try { fs.chmodSync(config.plistPath, 0o644); } catch { /* best effort */ }

  const lint = plutilLint(config.plistPath);
  if (lint.status !== 0) {
    throw new ServiceError(`plutil -lint rejected ${config.plistPath}: ${lint.stderr || lint.stdout || 'unknown error'}`);
  }

  let loaded = false;
  let bootout = null;
  let bootstrap = null;
  if (!skipLaunchctl) {
    const target = `${config.domain}/${config.label}`;
    bootout = launchctlOutcome(launchctl(['bootout', target])); // idempotent; may say "not loaded"
    let last = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      last = launchctl(['bootstrap', config.domain, config.plistPath]);
      if (last.status === 0) break;
      syncSleep(200 * (attempt + 1));
    }
    bootstrap = launchctlOutcome(last);
    if (last.status !== 0) {
      throw new ServiceError(`launchctl bootstrap failed for ${target}: ${bootstrap.stderr || 'unknown error'}`);
    }
    const printed = launchctl(['print', target]);
    loaded = printed.status === 0;
  }

  return {
    schema: SERVICE_SCHEMA,
    ok: true,
    action: 'install',
    label: config.label,
    domain: config.domain,
    plistPath: config.plistPath,
    logsDir: config.logsDir,
    stateDir: config.stateDir,
    heartbeatOnly: config.heartbeatOnly,
    launchctlUsed: !skipLaunchctl,
    loaded,
    clearedHalt,
    bootstrapped: !skipLaunchctl && bootstrap?.status === 0,
    bootoutPrevious: bootout,
    bootstrap,
    plistLint: lint.status === 0 ? 'ok' : 'failed',
    logFile: config.logFile,
  };
}

/** Unload and remove the plist. State and logs are intentionally kept. */
export function uninstallService(configInput, deps = {}) {
  const config = configInput?.schema === SERVICE_SCHEMA ? configInput : buildServiceConfig(configInput);
  const launchctl = deps.launchctl ?? defaultLaunchctl;
  const skipLaunchctl = deps.skipLaunchctl === true;
  const target = `${config.domain}/${config.label}`;

  let bootout = null;
  let loadedAfter = null;
  if (!skipLaunchctl) {
    bootout = launchctlOutcome(launchctl(['bootout', target]));
    const printed = launchctl(['print', target]);
    loadedAfter = printed.status === 0;
    if (loadedAfter) {
      throw new ServiceError(`launchctl bootout did not unload ${target}: ${bootout.stderr || 'still loaded'}`);
    }
  }

  let removedPlist = false;
  if (fs.existsSync(config.plistPath)) {
    fs.rmSync(config.plistPath, { force: true });
    removedPlist = true;
  }
  return {
    schema: SERVICE_SCHEMA,
    ok: true,
    action: 'uninstall',
    label: config.label,
    domain: config.domain,
    plistPath: config.plistPath,
    removedPlist,
    launchctlUsed: !skipLaunchctl,
    unloaded: !skipLaunchctl && loadedAfter === false,
    loadedAfter,
    bootout,
  };
}

/** Status: launchctl + plist + worker state summary + halt sentinel + logs. */
export function serviceStatus(configInput, deps = {}) {
  const config = configInput?.schema === SERVICE_SCHEMA ? configInput : buildServiceConfig(configInput);
  const launchctl = deps.launchctl ?? defaultLaunchctl;
  const target = `${config.domain}/${config.label}`;
  const printed = launchctl(['print', target]);
  const loaded = printed.status === 0;
  const parsed = loaded ? parseLaunchctlPrint(printed.stdout) : { state: null, pid: null, lastExitCode: null, runs: null };

  const store = new RemoteWorkerStore({ dir: config.stateDir });
  let worker = { exists: false };
  if (store.exists()) {
    try {
      const state = store.load();
      worker = {
        exists: true,
        valid: true,
        status: state.status,
        activeJobId: state.activeJobId,
        updatedAt: state.updatedAt,
        connection: {
          state: state.connection.state,
          consecutiveFailures: state.connection.consecutiveFailures,
          lastProbeAt: state.connection.lastProbeAt,
          nextAttemptAt: state.connection.nextAttemptAt,
          lastFailureKind: state.connection.lastFailure?.kind ?? null,
        },
        heartbeat: {
          state: state.heartbeat.state,
          lastVerifiedAt: state.heartbeat.lastVerifiedAt,
          lastHeartbeatAt: state.heartbeat.lastHeartbeatAt,
          intervalMs: state.heartbeat.intervalMs,
          ttlMs: state.heartbeat.ttlMs,
        },
        activeJob: (() => {
          const job = state.activeJobId ? state.jobs.find((candidate) => candidate.id === state.activeJobId) : null;
          return job ? { id: job.id, status: job.status, attempts: job.attempts, maxAttempts: job.maxAttempts, needsReconciliation: job.needsReconciliation } : null;
        })(),
      };
    } catch (error) {
      worker = { exists: true, valid: false, errorCode: error.code ?? 'error', error: error.message };
    }
  }

  const halt = readDaemonHalt(config.stateDir);
  return {
    schema: SERVICE_SCHEMA,
    action: 'status',
    label: config.label,
    target,
    plistPath: config.plistPath,
    plistExists: fs.existsSync(config.plistPath),
    loaded,
    launchctl: {
      state: parsed.state,
      pid: parsed.pid,
      lastExitCode: parsed.lastExitCode,
      runs: parsed.runs,
      printError: loaded ? null : (printed.stderr || printed.error || '').trim().slice(0, 200),
    },
    heartbeatOnly: config.heartbeatOnly,
    intervalMs: config.intervalMs,
    stateDir: config.stateDir,
    logsDir: config.logsDir,
    logFile: config.logFile,
    halt,
    halted: Boolean(halt),
    daemonLock: readLockPid(config.stateDir, 'daemon.lock'),
    controllerLock: readLockPid(config.stateDir, 'controller.lock'),
    logs: [config.logFile, `${config.logFile}.1`, `${config.logFile}.2`, config.stdoutLogPath, config.stderrLogPath].map(logFileInfo),
    worker,
  };
}

/**
 * Clear the corruption halt sentinel after the operator repaired state, then
 * kickstart the loaded job. Validates the state first (corrupt -> throws).
 */
export function resumeService(configInput, deps = {}) {
  const config = configInput?.schema === SERVICE_SCHEMA ? configInput : buildServiceConfig(configInput);
  const launchctl = deps.launchctl ?? defaultLaunchctl;
  const skipLaunchctl = deps.skipLaunchctl === true;

  const store = new RemoteWorkerStore({ dir: config.stateDir });
  if (!store.exists()) throw new ServiceError(`no remote-worker state at ${store.statePath}`);
  store.load();

  const target = `${config.domain}/${config.label}`;
  let kickstart = null;
  if (!skipLaunchctl) {
    const printed = launchctl(['print', target]);
    if (printed.status !== 0) throw new ServiceError(`service ${target} is not loaded; run "install" instead`);
    kickstart = launchctl(['kickstart', '-k', target]);
    if (kickstart.status !== 0) throw new ServiceError(`launchctl kickstart failed: ${(kickstart.stderr || kickstart.error || '').trim()}`);
  }
  const clearedHalt = clearDaemonHalt(config.stateDir);
  return {
    schema: SERVICE_SCHEMA,
    ok: true,
    action: 'resume',
    label: config.label,
    target,
    clearedHalt,
    launchctlUsed: !skipLaunchctl,
    kickstarted: !skipLaunchctl && kickstart?.status === 0,
  };
}

// --- CLI --------------------------------------------------------------------

const BOOLEAN_FLAGS = new Set(['help', 'json', 'skip-launchctl', 'drive-jobs']);

const HELP = `Vanthor remote worker user-level launchd service (no sudo)

Commands:
  plist       print the generated LaunchAgent XML (no side effects)
  install     validate state, write the plist, bootstrap gui/<uid>/<label>
  status      launchctl + plist + worker state/heartbeat + halt marker + logs
  uninstall   bootout the label and remove the plist (state/logs kept)
  resume      clear the corruption halt marker and kickstart the loaded job

Defaults:
  label        ${SERVICE_LABEL}
  plist        ~/Library/LaunchAgents/${SERVICE_LABEL}.plist
  logs         ~/Library/Application Support/shall-control-center-dev/remote-workers/logs/
  state        ~/Library/Application Support/shall-control-center-dev/remote-workers/${DEFAULT_SERVICE_NODE_NAME}/
  keepalive    KeepAlive { SuccessfulExit: false } + ThrottleInterval ${DEFAULT_THROTTLE_SECONDS}
  daemon       --heartbeat-only (default) --daemon-interval-ms ${DEFAULT_SERVICE_INTERVAL_MS}

Options: [--label <label>] [--plist-dir <abs dir>] [--plist-path <abs file>]
         [--logs-dir <abs dir>] [--state-dir <abs dir>] [--node-name <name>]
         [--api-url <url>] [--interval-ms N] [--node-bin <abs node>]
         [--script-path <abs worker.mjs>] [--working-dir <abs dir>]
         [--token-file <abs 0600 file>] [--throttle-seconds N]
         [--log-max-bytes N] [--log-keep N] [--cooldown-ms N]
         [--error-backoff-max-ms N] [--domain gui/<uid>]
         [--drive-jobs]   (opt IN to driving jobs; default is heartbeat-only)
         [--skip-launchctl]  (test/staging: write or remove files only)

Exit codes: 0 ok; 2 usage; 5 corrupt/secret state (fail closed); 1 service
            error (launchctl/plutil); 6 other.
`;

class ServiceUsageError extends Error {}

function parseArgv(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { opts._.push(arg); continue; }
    const eq = arg.indexOf('=');
    const raw = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const key = raw.replace(/-([a-z0-9])/gu, (_, c) => c.toUpperCase());
    if (BOOLEAN_FLAGS.has(raw)) {
      opts[key] = eq >= 0 ? !['0', 'false', 'no'].includes(arg.slice(eq + 1).toLowerCase()) : true;
      continue;
    }
    let value;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value == null || value.startsWith('--')) throw new ServiceUsageError(`--${raw} needs a value`);
      i += 1;
    }
    opts[key] = value;
  }
  return opts;
}

function intOption(opts, key, name) {
  if (opts[key] == null) return undefined;
  const value = Number(opts[key]);
  if (!Number.isInteger(value)) throw new ServiceUsageError(`--${name} must be an integer`);
  return value;
}

export function configFromArgv(opts) {
  return buildServiceConfig({
    label: opts.label,
    plistDir: opts.plistDir,
    plistPath: opts.plistPath,
    logsDir: opts.logsDir,
    stateDir: opts.stateDir,
    nodeName: opts.nodeName,
    apiUrl: opts.apiUrl,
    intervalMs: intOption(opts, 'intervalMs', 'interval-ms'),
    nodePath: opts.nodeBin,
    scriptPath: opts.scriptPath,
    workingDir: opts.workingDir,
    tokenFile: opts.tokenFile,
    throttleSeconds: intOption(opts, 'throttleSeconds', 'throttle-seconds'),
    logMaxBytes: intOption(opts, 'logMaxBytes', 'log-max-bytes'),
    logKeep: intOption(opts, 'logKeep', 'log-keep'),
    cooldownMs: intOption(opts, 'cooldownMs', 'cooldown-ms'),
    maxErrorBackoffMs: intOption(opts, 'errorBackoffMaxMs', 'error-backoff-max-ms'),
    domain: opts.domain,
    driveJobs: opts.driveJobs === true,
  });
}

const writeJson = (value) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parseArgv(argv); } catch (error) { process.stderr.write(`${error.message}\n`); return 2; }
  if (opts.help || opts._.length === 0) {
    process.stdout.write(opts.help ? HELP : `${HELP}\n`);
    return opts.help ? 0 : 2;
  }
  const command = opts._[0];
  try {
    const config = configFromArgv(opts);
    const deps = { skipLaunchctl: opts.skipLaunchctl === true };
    switch (command) {
      case 'plist':
        process.stdout.write(buildLaunchAgentPlist(config));
        return 0;
      case 'install': {
        const result = installService(config, deps);
        writeJson(result);
        return result.ok ? 0 : 1;
      }
      case 'status': {
        const result = serviceStatus(config, deps);
        writeJson(result);
        return 0;
      }
      case 'uninstall': {
        const result = uninstallService(config, deps);
        writeJson(result);
        return result.ok ? 0 : 1;
      }
      case 'resume': {
        const result = resumeService(config, deps);
        writeJson(result);
        return result.ok ? 0 : 1;
      }
      default:
        throw new ServiceUsageError(`unknown command: ${command}`);
    }
  } catch (error) {
    if (error instanceof ServiceUsageError) { process.stderr.write(`${error.message}\n`); return 2; }
    if (error instanceof RemoteWorkerStateError) {
      process.stderr.write(`[${error.code}] ${error.message}\n`);
      return error.code === 'corrupt-state' || error.code === 'secret-material' ? 5 : 6;
    }
    if (error instanceof ServiceError) {
      process.stderr.write(`[${error.code}] ${error.message}\n`);
      return 1;
    }
    process.stderr.write(`error: ${error?.message ?? String(error)}\n`);
    return 6;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code)).catch((error) => {
    process.stderr.write(`fatal: ${error?.message ?? String(error)}\n`);
    process.exit(6);
  });
}
