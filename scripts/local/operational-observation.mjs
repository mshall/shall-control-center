#!/usr/bin/env node
//
// D-03 development operational observation collector.
//
// Read-only local collector for the running Vanthor Dev app. It writes only
// its own evidence directory outside the repository. It never calls an
// authenticated app route, reads prompts/messages, or changes app state.
//
// Evidence vocabulary: OBSERVED means a direct signal was captured (not a
// health pass); PARTIAL means only some signal exists; NOT_EXERCISED means
// the relevant tables/features have no activity; UNAVAILABLE means there is
// no suitable telemetry or a probe could not be completed; ERROR is a failed
// collector probe. Empty telemetry is never counted as reliability success.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SAMPLE_SCHEMA = 'shall.operationalObservation.sample.v1';
export const SUMMARY_SCHEMA = 'shall.operationalObservation.summary.v1';
export const OBSERVATION_LABEL = 'DEVELOPMENT_OBSERVATION_NOT_FORMAL_RC_QUALIFICATION';
export const FIELD_IDS = [
  'application_uptime',
  'active_usage_periods',
  'agent_execution_reliability',
  'agent_recovery',
  'session_recovery',
  'queue_persistence',
  'goal_persistence',
  'application_crashes',
  'memory_consumption',
  'cpu_consumption',
  'disk_consumption',
  'worktree_growth',
  'model_routing_failures',
  'device_connectivity',
  'remote_execution_reliability',
  'approval_enforcement',
  'recovery_drill_outcomes',
  'data_integrity',
  'security_incidents',
];

const HOME = os.homedir();
const DEV_PROFILE = 'shall-control-center-dev';
const DEFAULT_PROFILE_DIR = path.join(HOME, 'Library', 'Application Support', DEV_PROFILE);
const DEFAULT_EVIDENCE_DIR = path.join(DEFAULT_PROFILE_DIR, 'operational-observation');
const DEFAULT_DATA_DIR = path.join(DEFAULT_PROFILE_DIR, 'data');
const CANONICAL_APP_FILE_NAME = 'Vanthor Dev.app';
const LEGACY_APP_FILE_NAME = 'Shall Control Center Dev.app';
const CANONICAL_APP_PATH = path.join(HOME, 'Applications', CANONICAL_APP_FILE_NAME);
const LEGACY_APP_PATH = path.join(HOME, 'Applications', LEGACY_APP_FILE_NAME);
// Prefer the canonical Vanthor Dev bundle; while a machine has not migrated yet
// (legacy filename still installed) keep observing the same app at its alias.
const DEFAULT_APP_PATH = fs.existsSync(CANONICAL_APP_PATH)
  ? CANONICAL_APP_PATH
  : (fs.existsSync(LEGACY_APP_PATH) ? LEGACY_APP_PATH : CANONICAL_APP_PATH);
const DIAGNOSTIC_REPORTS_DIR = path.join(HOME, 'Library', 'Logs', 'DiagnosticReports');
const SQLITE_TIMEOUT_MS = 8000;
const MIN_INTERVAL_SECONDS = 0.05;

const FORMAL_QUALIFICATION = Object.freeze({
  started: false,
  candidateFrozen: false,
  daysObserved: 0,
  note: 'NOT formal 14-day release-candidate qualification. Development observation only; formal qualification must start later on an identified stable, frozen RC.',
});

function usage() {
  return [
    'Usage: node scripts/local/operational-observation.mjs [options]',
    '',
    'Collect read-only development observation samples from the running Vanthor Dev app.',
    'Default action: capture one sample and exit. No network except loopback GET /api/v1/health.',
    '',
    '  --once                     capture one sample and exit (default)',
    '  --count <n>                capture n samples then exit (alias: --samples)',
    '  --loop                     keep sampling until SIGINT/SIGTERM',
    '  --interval <seconds>       delay between samples (default 60; use 5-15 for a baseline burst)',
    '  --port <port>              loopback Dev health port (default 3996)',
    '  --data-dir <path>          Dev SQLite data directory (default profile data dir)',
    '  --app-path <path>          packaged Dev app bundle (default ~/Applications/Vanthor Dev.app; legacy ~/Applications/Shall Control Center Dev.app alias accepted)',
    '  --evidence-dir <path>      append-only evidence directory (default profile operational-observation dir)',
    '  --repo <path>              repository/worktree for read-only `git worktree list` (default cwd)',
    '  --observed-at <iso>        TEST ONLY: deterministic sample id for idempotence checks',
    '  --help                     show this text',
    '',
    'Examples:',
    '  node scripts/local/operational-observation.mjs --once',
    '  node scripts/local/operational-observation.mjs --count 3 --interval 10',
    '  node scripts/local/operational-observation.mjs --loop --interval 60',
    '',
    'The collector does not install launchd/system services, send network requests off loopback,',
    'read credentials/tokens/runtime config, or modify the app database or runtime files.',
  ].join('\n');
}

function parseArgs(argv) {
  const cfg = {
    once: false,
    loop: false,
    count: null,
    intervalSeconds: 60,
    port: 3996,
    dataDir: DEFAULT_DATA_DIR,
    evidenceDir: DEFAULT_EVIDENCE_DIR,
    appPath: DEFAULT_APP_PATH,
    repo: process.cwd(),
    observedAt: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const need = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === '--once') cfg.once = true;
    else if (arg === '--loop') cfg.loop = true;
    else if (arg === '--help' || arg === '-h') cfg.help = true;
    else if (arg === '--count' || arg === '--samples') cfg.count = Number(need());
    else if (arg === '--interval') cfg.intervalSeconds = Number(need());
    else if (arg === '--port') cfg.port = Number(need());
    else if (arg === '--data-dir') cfg.dataDir = path.resolve(need());
    else if (arg === '--evidence-dir') cfg.evidenceDir = path.resolve(need());
    else if (arg === '--app-path') cfg.appPath = path.resolve(need());
    else if (arg === '--repo') cfg.repo = path.resolve(need());
    else if (arg === '--observed-at') cfg.observedAt = need();
    else throw new Error(`unknown option: ${arg}`);
  }
  if (cfg.help) return cfg;
  if (cfg.once && cfg.loop) throw new Error('--once and --loop are mutually exclusive');
  if (cfg.once && cfg.count !== null && cfg.count !== 1) throw new Error('--once cannot be combined with --count other than 1');
  if (!cfg.loop && cfg.count === null) cfg.count = 1;
  if (cfg.loop && cfg.count !== null) throw new Error('--loop cannot be combined with --count');
  if (!cfg.loop && (!Number.isInteger(cfg.count) || cfg.count < 1 || cfg.count > 100000)) throw new Error('--count must be a positive integer');
  if (!Number.isFinite(cfg.intervalSeconds) || cfg.intervalSeconds < MIN_INTERVAL_SECONDS) throw new Error(`--interval must be >= ${MIN_INTERVAL_SECONDS} seconds`);
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error('--port must be an integer 1..65535');
  if (cfg.observedAt !== null) {
    const ms = Date.parse(cfg.observedAt);
    if (!Number.isFinite(ms)) throw new Error('--observed-at must be a valid ISO timestamp');
    cfg.observedAt = new Date(ms).toISOString();
    if (cfg.loop || cfg.count !== 1) throw new Error('--observed-at is only supported with a single sample');
  }
  cfg.host = '127.0.0.1';
  cfg.healthPath = '/api/v1/health';
  return cfg;
}

function safeError(error) {
  if (!error) return 'unknown-error';
  const code = error.code || error.errno;
  const message = String(error.message || error).split('\n')[0].slice(0, 220);
  return code && !message.includes(String(code)) ? `${code}: ${message}` : message;
}

function run(command, args, { timeoutMs = 8000 } = {}) {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    errorCode: res.error?.code || null,
    timedOut: res.error?.code === 'ETIMEDOUT' || res.signal === 'SIGTERM',
  };
}

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function msNumber(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function one(rows) {
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

function countMap(rows) {
  if (!Array.isArray(rows)) return null;
  const out = {};
  for (const row of rows) {
    const key = row.key === null || row.key === undefined ? '(null)' : String(row.key);
    out[key] = Number(row.n) || 0;
  }
  return out;
}

function sha256File(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

function parsePsClock(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  if (!s) return null;
  let days = 0;
  const dash = s.indexOf('-');
  if (dash > 0) {
    const d = Number(s.slice(0, dash));
    if (!Number.isFinite(d)) return null;
    days = d;
    s = s.slice(dash + 1);
  }
  const parts = s.split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (parts.length === 3) {
    [hours, minutes, seconds] = nums;
  } else {
    [minutes, seconds] = nums;
  }
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

function parseElapsed(text) {
  return parsePsClock(text);
}

function getPsInstance(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const res = run('ps', ['-p', String(pid), '-o', 'pid=,ppid=,etime=,time=,%cpu=,rss=']);
  if (!res.ok) return null;
  const line = res.stdout.trim();
  if (!line) return null;
  const parts = line.split(/\s+/);
  if (parts.length < 6) return null;
  const [rawPid, rawPpid, rawElapsed, rawCpuTime, rawCpuPercent, rawRss] = parts;
  const elapsedSeconds = parseElapsed(rawElapsed);
  const cpuSeconds = parsePsClock(rawCpuTime);
  const actualPid = Number(rawPid);
  if (!Number.isInteger(actualPid) || elapsedSeconds === null) return null;
  const nowMs = Date.now();
  const rssBytes = Number(rawRss) * 1024;
  const vsz = null;
  const startedAtMs = Math.round((nowMs - elapsedSeconds * 1000) / 1000) * 1000;
  return {
    pid: actualPid,
    ppid: Number(rawPpid) || null,
    elapsedSeconds: round(elapsedSeconds, 3),
    startedAt: new Date(startedAtMs).toISOString(),
    cpuSeconds: cpuSeconds === null ? null : round(cpuSeconds, 3),
    psCpuPercent: Number.isFinite(Number(rawCpuPercent)) ? Number(rawCpuPercent) : null,
    rssBytes: Number.isFinite(rssBytes) && rssBytes >= 0 ? rssBytes : null,
    vszBytes: vsz,
  };
}

function findListenerPids(port) {
  const res = run('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
  if (!res.ok) return null;
  const pids = [...new Set(res.stdout.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  return pids;
}

function findAppPids(cfg) {
  const listenerPids = findListenerPids(cfg.port) || [];
  const res = run('ps', ['-axo', 'pid=,command=']);
  const runtime = new Set(listenerPids);
  const host = new Set();
  if (res.ok) {
    // Accept both the canonical Vanthor Dev.app and its legacy installed alias
    // so a transition machine is observed consistently; stable process/host
    // names and data paths are unchanged.
    const appPaths = [cfg.appPath];
    const appDirectory = path.dirname(cfg.appPath);
    const appBaseName = path.basename(cfg.appPath);
    if (appBaseName === CANONICAL_APP_FILE_NAME) appPaths.push(path.join(appDirectory, LEGACY_APP_FILE_NAME));
    else if (appBaseName === LEGACY_APP_FILE_NAME) appPaths.push(path.join(appDirectory, CANONICAL_APP_FILE_NAME));
    const hostNeedles = appPaths.map((appPath) => `${appPath}/Contents/MacOS/ShallHost`);
    const runtimeNeedles = appPaths.map((appPath) => `${appPath}/Contents/Helpers/node`);
    for (const line of res.stdout.split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      const command = m[2];
      if (hostNeedles.some((needle) => command.includes(needle))) host.add(pid);
      if (runtimeNeedles.some((needle) => command.includes(needle)) && command.includes(`--port ${cfg.port}`)) runtime.add(pid);
    }
  }
  return { hostPids: [...host], runtimePids: [...runtime], listenerPids, psReadable: res.ok };
}

function collectProcesses(cfg, observedAt) {
  const roles = { host: [], runtime: [] };
  const lookup = findAppPids(cfg);
  for (const pid of [...new Set(lookup.hostPids)].sort((a, b) => a - b)) {
    const inst = getPsInstance(pid);
    if (inst) roles.host.push(inst);
  }
  for (const pid of [...new Set(lookup.runtimePids)].sort((a, b) => a - b)) {
    const inst = getPsInstance(pid);
    if (inst) roles.runtime.push(inst);
  }
  const pickPrimary = (instances) => instances.slice().sort((a, b) => {
    const delta = (b.elapsedSeconds || 0) - (a.elapsedSeconds || 0);
    return delta !== 0 ? delta : a.pid - b.pid;
  })[0] || null;
  const hostPrimary = pickPrimary(roles.host);
  const runtimePrimary = pickPrimary(roles.runtime);
  const hostRss = roles.host.reduce((sum, x) => sum + (x.rssBytes || 0), 0);
  const runtimeRss = roles.runtime.reduce((sum, x) => sum + (x.rssBytes || 0), 0);
  const haveAny = roles.host.length + roles.runtime.length > 0;
  return {
    observedAt,
    lookup: {
      port: cfg.port,
      portListenerPidsFound: roles.runtime.filter((x) => lookup.listenerPids.includes(x.pid)).length,
      psReadable: lookup.psReadable,
    },
    host: { count: roles.host.length, instances: roles.host, primary: hostPrimary },
    runtime: { count: roles.runtime.length, instances: roles.runtime, primary: runtimePrimary },
    combinedRssBytes: haveAny ? hostRss + runtimeRss : null,
    rssNote: 'Sum of process RSS values; shared pages may be counted more than once. Not a physical-footprint total.',
  };
}

function probeHealth(cfg) {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve({ ...value, latencyMs: round(performance.now() - started, 2) });
    };
    const req = http.get({
      host: cfg.host,
      port: cfg.port,
      path: cfg.healthPath,
      method: 'GET',
      headers: { accept: 'application/json' },
      timeout: 4000,
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 32768) {
          req.destroy();
          done({ reachable: false, httpStatus: res.statusCode, errorCode: 'HEALTH_BODY_TOO_LARGE' });
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* keep null */ }
        if (res.statusCode !== 200 || !parsed || typeof parsed !== 'object') {
          done({ reachable: res.statusCode === 200, httpStatus: res.statusCode, errorCode: parsed ? 'HEALTH_STATUS_NOT_200' : 'HEALTH_INVALID_JSON' });
          return;
        }
        done({
          reachable: true,
          httpStatus: res.statusCode,
          status: typeof parsed.status === 'string' ? parsed.status : null,
          app: typeof parsed.app === 'string' ? parsed.app : null,
          version: typeof parsed.version === 'string' ? parsed.version : null,
          profileId: typeof parsed.dataProfile?.id === 'string' ? parsed.dataProfile.id : null,
          serverTime: typeof parsed.time === 'string' ? parsed.time : null,
        });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      done({ reachable: false, errorCode: 'HEALTH_TIMEOUT' });
    });
    req.on('error', (error) => done({ reachable: false, errorCode: error.code || 'HEALTH_REQUEST_FAILED' }));
  });
}

function readCandidate(cfg) {
  const packageInfoPath = path.join(cfg.appPath, 'Contents', 'Resources', 'package-info.json');
  const info = {
    source: 'Contents/Resources/package-info.json',
    available: false,
    observedAt: new Date().toISOString(),
    status: 'UNAVAILABLE',
    note: 'Packaged app metadata only; source-tracked dirty, signing, notarization and developerId are metadata claims, not re-verified here.',
  };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(packageInfoPath, 'utf8'));
  } catch (error) {
    info.errorCode = safeError(error);
    return info;
  }
  const pick = (key) => (typeof parsed[key] === 'string' || typeof parsed[key] === 'number' || typeof parsed[key] === 'boolean') ? parsed[key] : null;
  info.available = true;
  info.status = 'OBSERVED';
  info.appName = pick('appName');
  info.product = pick('product');
  info.channel = pick('channel');
  info.bundleId = pick('bundleId');
  info.version = pick('version');
  info.build = pick('build') === null ? null : String(pick('build'));
  info.sourceCommit = pick('sourceCommit');
  info.sourceCommitShort = typeof info.sourceCommit === 'string' ? info.sourceCommit.slice(0, 12) : null;
  info.sourceBranch = pick('sourceBranch');
  info.sourceTrackedDirty = typeof parsed.sourceTrackedDirty === 'boolean' ? parsed.sourceTrackedDirty : null;
  info.bundledNodeVersion = pick('bundledNodeVersion');
  info.bundledNodePlatform = pick('bundledNodePlatform');
  info.profileName = pick('profileName');
  info.port = pick('port');
  info.staging = typeof parsed.staging === 'boolean' ? parsed.staging : null;
  info.signing = pick('signing');
  info.notarized = typeof parsed.notarized === 'boolean' ? parsed.notarized : null;
  info.developerId = typeof parsed.developerId === 'boolean' ? parsed.developerId : null;
  info.packageInfoSha256 = sha256File(packageInfoPath);
  try { info.packageInfoMtime = fs.statSync(packageInfoPath).mtime.toISOString(); } catch { info.packageInfoMtime = null; }
  info.identityFormatValid = typeof info.sourceCommit === 'string' && /^[0-9a-f]{40}$/i.test(info.sourceCommit) && !!info.build && !!info.version;
  return info;
}

function collectEnvironment() {
  const sw = run('sw_vers', ['-productVersion']);
  const swBuild = run('sw_vers', ['-buildVersion']);
  const model = run('sysctl', ['-n', 'hw.model']);
  const cpu = os.cpus()?.[0]?.model || null;
  let timeZone = null;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* optional */ }
  return {
    platform: process.platform,
    arch: process.arch,
    osVersion: sw.ok ? sw.stdout.trim() : os.release(),
    osBuild: swBuild.ok ? swBuild.stdout.trim() : null,
    machineModel: model.ok ? model.stdout.trim() : null,
    cpuModel: cpu ? cpu.trim() : null,
    timeZone,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    collectorNodeVersion: process.version,
    loadAverage: os.loadavg().map((n) => round(n, 3)),
  };
}

function dirBytes(dir) {
  try {
    if (!fs.existsSync(dir)) return { exists: false, bytes: null, errorCode: null };
    const res = run('du', ['-sk', dir], { timeoutMs: 8000 });
    if (!res.ok) return { exists: true, bytes: null, errorCode: res.errorCode || 'DU_FAILED' };
    const n = Number(res.stdout.trim().split(/\s+/)[0]);
    return { exists: true, bytes: Number.isFinite(n) && n >= 0 ? n * 1024 : null, errorCode: Number.isFinite(n) ? null : 'DU_PARSE_FAILED' };
  } catch (error) {
    return { exists: false, bytes: null, errorCode: safeError(error) };
  }
}

function collectDisk(cfg) {
  const out = {
    observedAt: new Date().toISOString(),
    method: 'df -Pk (volume) + du -sk (limited directories)',
    volume: null,
    directories: {},
    errors: [],
  };
  try {
    const res = run('df', ['-Pk', cfg.dataDir]);
    if (!res.ok) {
      out.errors.push({ probe: 'df', error: res.errorCode || 'DF_FAILED' });
    } else {
      const lines = res.stdout.split('\n').map((x) => x.trim()).filter(Boolean);
      const cols = (lines[lines.length - 1] || '').split(/\s+/);
      if (cols.length >= 5) {
        const totalKb = Number(cols[1]);
        const usedKb = Number(cols[2]);
        const availKb = Number(cols[3]);
        const cap = Number(String(cols[4]).replace('%', ''));
        if ([totalKb, usedKb, availKb, cap].every(Number.isFinite)) {
          const totalBytes = totalKb * 1024;
          out.volume = {
            totalBytes,
            usedBytes: usedKb * 1024,
            availableBytes: availKb * 1024,
            usedPercent: round((usedKb / (usedKb + availKb)) * 100, 2),
            usedOverTotalPercent: round((usedKb / totalKb) * 100, 2),
            dfCapacityPercent: cap,
          };
        } else {
          out.errors.push({ probe: 'df_parse', error: 'DF_PARSE_FAILED' });
        }
      } else {
        out.errors.push({ probe: 'df_parse', error: 'DF_UNEXPECTED_OUTPUT' });
      }
    }
  } catch (error) {
    out.errors.push({ probe: 'df', error: safeError(error) });
  }
  const dirs = {
    dataDir: cfg.dataDir,
    logsDir: path.join(path.dirname(cfg.dataDir), 'logs'),
    runDir: path.join(path.dirname(cfg.dataDir), 'run'),
    appBundle: cfg.appPath,
    evidenceDir: cfg.evidenceDir,
  };
  for (const [label, dir] of Object.entries(dirs)) {
    const measured = dirBytes(dir);
    out.directories[label] = measured;
    if (measured.errorCode) out.errors.push({ probe: `du_${label}`, error: measured.errorCode });
  }
  if (!out.volume && out.errors.length === 0) out.errors.push({ probe: 'df', error: 'VOLUME_UNAVAILABLE' });
  return out;
}

function collectWorktrees(repoCwd) {
  const res = run('git', ['-C', repoCwd, 'worktree', 'list', '--porcelain'], { timeoutMs: 10000 });
  if (!res.ok) {
    return {
      available: false,
      errorCode: res.errorCode || 'GIT_WORKTREE_LIST_FAILED',
      registeredWorktrees: null,
      countsNote: 'git worktree list --porcelain failed; no worktree count available.',
    };
  }
  const blocks = res.stdout.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const records = blocks.map((block) => {
    const fields = block.split('\n');
    const get = (prefix) => fields.find((x) => x.startsWith(prefix)) || null;
    return {
      path: get('worktree ') ? get('worktree ').slice('worktree '.length) : null,
      bare: Boolean(get('bare')),
      detached: Boolean(get('detached')),
      branch: Boolean(get('branch ')),
      locked: Boolean(get('locked')),
      prunable: Boolean(get('prunable')),
    };
  });
  let worktreeDirectoryEntries = null;
  let underWorktreeDirectory = null;
  let directoryError = null;
  try {
    const common = run('git', ['-C', repoCwd, 'rev-parse', '--git-common-dir'], { timeoutMs: 5000 });
    if (common.ok && common.stdout.trim()) {
      const commonAbs = path.resolve(repoCwd, common.stdout.trim());
      const repoRoot = path.basename(commonAbs) === '.git' ? path.dirname(commonAbs) : null;
      if (repoRoot) {
        const wtDir = path.join(repoRoot, '.worktrees');
        try {
          worktreeDirectoryEntries = fs.readdirSync(wtDir, { withFileTypes: true }).length;
          underWorktreeDirectory = records.filter((r) => r.path && path.resolve(r.path).startsWith(`${wtDir}${path.sep}`)).length;
        } catch (error) {
          directoryError = safeError(error);
        }
      }
    }
  } catch (error) {
    directoryError = safeError(error);
  }
  return {
    available: true,
    registeredWorktrees: records.length,
    branchWorktrees: records.filter((r) => r.branch).length,
    detachedWorktrees: records.filter((r) => r.detached).length,
    bareWorktrees: records.filter((r) => r.bare).length,
    lockedWorktrees: records.filter((r) => r.locked).length,
    prunableWorktrees: records.filter((r) => r.prunable).length,
    underRepoWorktreesDirectory: underWorktreeDirectory,
    worktreeDirectoryEntries,
    worktreeDirectoryError: directoryError,
    bytes: null,
    measurement: 'registered worktree count and direct .worktrees directory entry count; no recursive byte scan',
    bytesNote: 'Worktree byte size is intentionally not measured each sample: recursive du over the worktree tree is expensive. Track count growth across samples; volume/disk usage is separate.',
  };
}

function collectCrashDiagnostics(sinceMs) {
  const out = {
    available: false,
    directoryLabel: '~/Library/Logs/DiagnosticReports',
    scope: 'top-level *.ips/*.crash metadata only',
    candidatePrefixes: ['node', 'ShallHost', 'Vanthor', 'controlcenter'],
    since: sinceMs === null ? null : new Date(sinceMs).toISOString(),
    totalReportsSince: null,
    candidateReportsSince: null,
    latestCandidateReportAt: null,
    attribution: 'Filename + mtime heuristic only. A node report may be unrelated; a candidate report is not proven to be this app. No report content is read.',
  };
  let names;
  try {
    names = fs.readdirSync(DIAGNOSTIC_REPORTS_DIR);
    out.available = true;
  } catch (error) {
    out.errorCode = safeError(error);
    return out;
  }
  if (sinceMs === null) {
    out.note = 'Application process start unavailable, so crash reports cannot be limited to the current run.';
    return out;
  }
  let total = 0;
  let candidates = 0;
  let latest = 0;
  const candidateRe = /^(node|ShallHost|Vanthor|controlcenter|com\.shall\.controlcenter|shall-control-center)/i;
  for (const name of names) {
    if (!/\.(ips|crash)$/i.test(name)) continue;
    let stat;
    try { stat = fs.statSync(path.join(DIAGNOSTIC_REPORTS_DIR, name)); } catch { continue; }
    if (!stat.isFile() || stat.mtimeMs < sinceMs) continue;
    total += 1;
    if (candidateRe.test(name)) {
      candidates += 1;
      latest = Math.max(latest, stat.mtimeMs);
    }
  }
  out.totalReportsSince = total;
  out.candidateReportsSince = candidates;
  out.latestCandidateReportAt = latest > 0 ? new Date(latest).toISOString() : null;
  return out;
}

function sqliteJson(dbPath, sql) {
  const res = spawnSync('sqlite3', ['-readonly', '-json', dbPath, sql], {
    encoding: 'utf8',
    timeout: SQLITE_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error) throw new Error(res.error.code || 'SQLITE_SPAWN_ERROR');
  if (res.status !== 0) {
    const first = String(res.stderr || 'sqlite3 failed').split('\n')[0].slice(0, 180);
    throw new Error(first || `SQLITE_EXIT_${res.status}`);
  }
  const text = String(res.stdout || '').trim();
  if (!text) return [];
  return JSON.parse(text);
}

function fileStatOrNull(file) {
  try {
    const stat = fs.statSync(file);
    return { bytes: stat.size, mtime: stat.mtime.toISOString() };
  } catch {
    return null;
  }
}

function readSqlite(dbPath) {
  const errors = [];
  const probe = (name, sql) => {
    try { return sqliteJson(dbPath, sql); } catch (error) {
      errors.push({ probe: name, error: safeError(error) });
      return null;
    }
  };
  const summaryRow = (name, sql) => probe(name, sql);
  const countValue = (name, table) => {
    const rows = probe(name, `SELECT count(*) AS total FROM "${table}"`);
    return rows === null ? null : Number(one(rows)?.total) || 0;
  };
  const mapOf = (name, sql) => countMap(probe(name, sql));

  const goalsRows = summaryRow('goals_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(updated_at) AS last_updated_at, max(completed_at) AS last_completed_at FROM goals');
  const workItemRows = summaryRow('work_items_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(started_at) AS last_started_at, max(completed_at) AS last_completed_at FROM work_items');
  const promptRows = summaryRow('prompt_runs_summary', "SELECT count(*) AS total, sum(CASE WHEN attempts > 1 THEN 1 ELSE 0 END) AS retried_runs, max(attempts) AS max_attempts, sum(CASE WHEN error IS NOT NULL AND trim(error) <> '' THEN 1 ELSE 0 END) AS runs_with_error, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(updated_at) AS last_updated_at, max(completed_at) AS last_completed_at, sum(CASE WHEN lease_expires_at IS NOT NULL THEN 1 ELSE 0 END) AS leased_runs FROM prompt_runs");
  const scheduleRows = summaryRow('schedules_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(updated_at) AS last_updated_at FROM schedules');
  const scheduleRunRows = summaryRow('schedule_runs_summary', "SELECT count(*) AS total, sum(CASE WHEN error IS NOT NULL AND trim(error) <> '' THEN 1 ELSE 0 END) AS runs_with_error, min(queued_at) AS first_queued_at, max(finished_at) AS last_finished_at, sum(CASE WHEN requires_approval = 1 THEN 1 ELSE 0 END) AS requires_approval FROM schedule_runs");
  const approvalsRows = summaryRow('approvals_summary', 'SELECT count(*) AS total, min(decided_at) AS first_decided_at, max(decided_at) AS last_decided_at, max(expires_at) AS last_expires_at FROM approvals');
  const permissionEventRows = summaryRow('permission_events_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at FROM permission_events');
  const routingRows = summaryRow('routing_decisions_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at FROM routing_decisions');
  const agentEventRows = summaryRow('agent_events_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at FROM agent_events');
  const handoffRows = summaryRow('agent_handoffs_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(updated_at) AS last_updated_at FROM agent_handoffs');
  const assignmentRows = summaryRow('agent_assignments_summary', 'SELECT count(*) AS total, max(assigned_at) AS last_assigned_at FROM agent_assignments');
  const devicesRows = summaryRow('devices_summary', "SELECT count(*) AS total, sum(CASE WHEN last_heartbeat_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes') THEN 1 ELSE 0 END) AS heartbeat_last_15m, min(enrolled_at) AS first_enrolled_at, max(enrolled_at) AS last_enrolled_at, max(last_heartbeat_at) AS max_heartbeat_at FROM devices");
  const telemetryRows = summaryRow('device_telemetry_summary', "SELECT count(*) AS total, min(ts) AS first_at, max(ts) AS last_at, sum(CASE WHEN ts >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes') THEN 1 ELSE 0 END) AS last_15m FROM device_telemetry");
  const remoteRows = summaryRow('remote_sessions_summary', 'SELECT count(*) AS total, sum(revoked_at IS NOT NULL) AS revoked, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(last_seen_at) AS max_last_seen_at, max(expires_at) AS max_expires_at FROM remote_sessions');
  const conversationRows = summaryRow('conversations_summary', 'SELECT count(*) AS total, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(last_message_at) AS last_message_at FROM conversations');
  const sessionRows = summaryRow('sessions_summary', 'SELECT count(*) AS total, sum(revoked_at IS NOT NULL) AS revoked, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(expires_at) AS max_expires_at FROM sessions');
  const recoveryRows = summaryRow('recovery_tests_summary', 'SELECT count(*) AS total, sum(finished_at IS NOT NULL) AS completed, sum(finished_at IS NULL) AS unfinished, min(started_at) AS first_started_at, max(finished_at) AS last_finished_at FROM recovery_tests');
  const accountRows = summaryRow('account_sessions_summary', "SELECT count(*) AS total, sum(revoked_at IS NOT NULL) AS revoked, sum(created_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')) AS created_last_15m, sum(last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')) AS last_seen_last_15m, min(created_at) AS first_created_at, max(created_at) AS last_created_at, max(last_seen_at) AS max_last_seen_at FROM shall_account_sessions");
  const proactiveRows = summaryRow('proactive_scan_runs_summary', 'SELECT count(*) AS total, min(started_at) AS first_started_at, max(started_at) AS last_started_at, max(finished_at) AS last_finished_at FROM proactive_scan_runs');
  const migrationsRows = summaryRow('schema_migrations_summary', 'SELECT count(*) AS total, max(version) AS latest_version FROM schema_migrations');

  const promptByStatus = mapOf('prompt_runs_by_status', 'SELECT status AS key, count(*) AS n FROM prompt_runs GROUP BY status ORDER BY status');
  const scheduleByState = mapOf('schedules_by_state', 'SELECT state AS key, count(*) AS n FROM schedules GROUP BY state ORDER BY state');
  const scheduleRunByStatus = mapOf('schedule_runs_by_status', 'SELECT status AS key, count(*) AS n FROM schedule_runs GROUP BY status ORDER BY status');
  const occurrenceByStatus = mapOf('schedule_occurrences_by_status', 'SELECT status AS key, count(*) AS n FROM schedule_occurrences GROUP BY status ORDER BY status');
  const approvalByStatus = mapOf('approvals_by_status', 'SELECT status AS key, count(*) AS n FROM approvals GROUP BY status ORDER BY status');
  const permissionByType = mapOf('permission_events_by_type', 'SELECT event_type AS key, count(*) AS n FROM permission_events GROUP BY event_type ORDER BY event_type');
  const routingByDecision = mapOf('routing_decisions_by_decision', 'SELECT decision AS key, count(*) AS n FROM routing_decisions GROUP BY decision ORDER BY decision');
  const agentEventByType = mapOf('agent_events_by_type', 'SELECT type AS key, count(*) AS n FROM agent_events GROUP BY type ORDER BY type');
  const handoffByStatus = mapOf('agent_handoffs_by_status', 'SELECT status AS key, count(*) AS n FROM agent_handoffs GROUP BY status ORDER BY status');
  const assignmentByStatus = mapOf('agent_assignments_by_status', 'SELECT status AS key, count(*) AS n FROM agent_assignments GROUP BY status ORDER BY status');
  const deviceByState = mapOf('devices_by_state', 'SELECT state AS key, count(*) AS n FROM devices GROUP BY state ORDER BY state');
  const proactiveByStatus = mapOf('proactive_scan_runs_by_status', 'SELECT status AS key, count(*) AS n FROM proactive_scan_runs GROUP BY status ORDER BY status');
  const revokedReason = mapOf('account_sessions_revoked_reason', "SELECT COALESCE(revoked_reason,'(active)') AS key, count(*) AS n FROM shall_account_sessions GROUP BY COALESCE(revoked_reason,'(active)') ORDER BY 1");
  const lifecycleCounts = mapOf('security_state_by_lifecycle', 'SELECT lifecycle_state AS key, count(*) AS n FROM shall_account_security_state GROUP BY lifecycle_state ORDER BY lifecycle_state');

  const integrityRows = probe('sqlite_integrity_check', 'PRAGMA integrity_check(1)');
  const integrityValue = integrityRows ? (one(integrityRows)?.integrity_check ?? null) : null;
  const fkRows = probe('sqlite_foreign_key_check', 'PRAGMA foreign_key_check');
  const journalRows = probe('sqlite_journal_mode', 'PRAGMA journal_mode');
  const pageRows = probe('sqlite_page_count', 'PRAGMA page_count');
  const freeRows = probe('sqlite_freelist_count', 'PRAGMA freelist_count');

  const buckets = probe('account_session_minute_buckets_24h', "SELECT substr(created_at,1,16) AS minute, count(*) AS n FROM shall_account_sessions WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours') GROUP BY substr(created_at,1,16) ORDER BY minute");
  let activityProxy = null;
  if (buckets !== null && accountRows !== null) {
    const minutes = buckets.map((r) => Date.parse(`${r.minute}:00Z`)).filter(Number.isFinite).sort((a, b) => a - b);
    const periods = [];
    let cur = 0;
    let prev = null;
    for (const m of minutes) {
      if (prev !== null && m - prev <= 60_000) cur += 1;
      else { if (cur > 0) periods.push(cur); cur = 1; }
      prev = m;
    }
    if (cur > 0) periods.push(cur);
    const last = minutes.length ? minutes[minutes.length - 1] : null;
    const lastRun = periods.length ? periods[periods.length - 1] : 0;
    const current = last !== null && Date.now() - last <= 5 * 60_000 ? lastRun : 0;
    const a = accountRows[0] || {};
    activityProxy = {
      available: true,
      method: 'auth-session request timestamps (created_at minute buckets, 24h lookback)',
      interpretation: 'Request-activity proxy only: these rows are legacy emergency-route per-request auth sessions, not proof of human attention or of user prompts. Do not count as formal qualification.',
      humanUsageProven: false,
      lookbackHours: 24,
      activeMinutes: minutes.length,
      activePeriods: periods.length,
      longestActivePeriodMinutes: periods.length ? Math.max(...periods) : 0,
      currentActivePeriodMinutes: current,
      firstBucketAt: minutes.length ? new Date(minutes[0]).toISOString() : null,
      lastBucketAt: minutes.length ? new Date(last).toISOString() : null,
      requestActivityObservedInLast15m: (Number(a.created_last_15m) || 0) > 0,
      sessionsCreatedLast15m: accountRows ? Number(a.created_last_15m) || 0 : null,
      sessionsLastSeenLast15m: accountRows ? Number(a.last_seen_last_15m) || 0 : null,
      sessionRecordsTotal: accountRows ? Number(a.total) || 0 : null,
      sessionRecordsRevoked: accountRows ? Number(a.revoked) || 0 : null,
      latestSessionCreatedAt: a.last_created_at ?? null,
      latestSessionLastSeenAt: a.max_last_seen_at ?? null,
      byRevokedReason: revokedReason,
    };
  } else {
    activityProxy = {
      available: false,
      humanUsageProven: false,
      error: 'session activity query failed',
      activeMinutes: null,
      activePeriods: null,
    };
  }

  const recovery = (() => {
    if (recoveryRows === null) return { total: null, outcome: 'UNAVAILABLE' };
    const total = Number(recoveryRows[0]?.total) || 0;
    const out = {
      total,
      completed: Number(recoveryRows[0]?.completed) || 0,
      unfinished: Number(recoveryRows[0]?.unfinished) || 0,
      firstStartedAt: recoveryRows[0]?.first_started_at ?? null,
      lastFinishedAt: recoveryRows[0]?.last_finished_at ?? null,
      ok: 0,
      failed: 0,
      synthetic: 0,
      invalid: 0,
      scanned: 0,
      scanTruncated: false,
    };
    if (total === 0) return out;
    const rows = probe('recovery_tests_classification', 'SELECT finished_at, result_json FROM recovery_tests ORDER BY COALESCE(finished_at, started_at) DESC, rowid DESC LIMIT 5000');
    if (rows === null) return out;
    out.scanned = rows.length;
    out.scanTruncated = total > rows.length;
    for (const row of rows) {
      let parsed = null;
      try { parsed = JSON.parse(row.result_json); } catch { /* invalid */ }
      const valid = parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean';
      const synthetic = parsed && typeof parsed === 'object' && parsed.synthetic === true;
      if (synthetic) out.synthetic += 1;
      if (!valid) { out.invalid += 1; continue; }
      if (!synthetic && row.finished_at && parsed.ok === true) out.ok += 1;
      if (!synthetic && row.finished_at && parsed.ok === false) out.failed += 1;
    }
    return out;
  })();

  return {
    dbFile: fileStatOrNull(dbPath),
    walFile: fileStatOrNull(`${dbPath}-wal`),
    shmFile: fileStatOrNull(`${dbPath}-shm`),
    journalMode: journalRows ? one(journalRows)?.journal_mode ?? null : null,
    pageCount: pageRows ? msNumber(one(pageRows)?.page_count) : null,
    freelistCount: freeRows ? msNumber(one(freeRows)?.freelist_count) : null,
    checks: {
      integrityCheck: integrityValue,
      integrityOk: integrityValue === 'ok',
      foreignKeyViolations: fkRows === null ? null : fkRows.length,
    },
    tables: {
      goals: {
        total: goalsRows === null ? null : Number(goalsRows[0]?.total) || 0,
        firstCreatedAt: goalsRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: goalsRows?.[0]?.last_created_at ?? null,
        lastUpdatedAt: goalsRows?.[0]?.last_updated_at ?? null,
        lastCompletedAt: goalsRows?.[0]?.last_completed_at ?? null,
        byState: mapOf('goals_by_state', 'SELECT state AS key, count(*) AS n FROM goals GROUP BY state ORDER BY state'),
      },
      goalRevisions: { total: countValue('goal_revisions_count', 'goal_revisions') },
      goalEvents: { total: countValue('goal_events_count', 'goal_events') },
      goalCheckpointEvents: { total: countValue('goal_checkpoint_events_count', 'goal_checkpoint_events') },
      goalApprovals: { total: countValue('goal_approvals_count', 'goal_approvals') },
      workItems: {
        total: workItemRows === null ? null : Number(workItemRows[0]?.total) || 0,
        firstCreatedAt: workItemRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: workItemRows?.[0]?.last_created_at ?? null,
        lastStartedAt: workItemRows?.[0]?.last_started_at ?? null,
        lastCompletedAt: workItemRows?.[0]?.last_completed_at ?? null,
        byStage: mapOf('work_items_by_stage', 'SELECT stage AS key, count(*) AS n FROM work_items GROUP BY stage ORDER BY stage'),
      },
      promptRuns: {
        total: promptRows === null ? null : Number(promptRows[0]?.total) || 0,
        retriedRuns: promptRows === null ? null : Number(promptRows[0]?.retried_runs) || 0,
        maxAttempts: promptRows === null ? null : msNumber(promptRows[0]?.max_attempts),
        runsWithError: promptRows === null ? null : Number(promptRows[0]?.runs_with_error) || 0,
        leasedRuns: promptRows === null ? null : Number(promptRows[0]?.leased_runs) || 0,
        firstCreatedAt: promptRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: promptRows?.[0]?.last_created_at ?? null,
        lastUpdatedAt: promptRows?.[0]?.last_updated_at ?? null,
        lastCompletedAt: promptRows?.[0]?.last_completed_at ?? null,
        byStatus: promptByStatus,
      },
      schedules: {
        total: scheduleRows === null ? null : Number(scheduleRows[0]?.total) || 0,
        firstCreatedAt: scheduleRows?.[0]?.first_created_at ?? null,
        lastUpdatedAt: scheduleRows?.[0]?.last_updated_at ?? null,
        byState: scheduleByState,
      },
      scheduleRuns: {
        total: scheduleRunRows === null ? null : Number(scheduleRunRows[0]?.total) || 0,
        runsWithError: scheduleRunRows === null ? null : Number(scheduleRunRows[0]?.runs_with_error) || 0,
        requiresApproval: scheduleRunRows === null ? null : Number(scheduleRunRows[0]?.requires_approval) || 0,
        firstQueuedAt: scheduleRunRows?.[0]?.first_queued_at ?? null,
        lastFinishedAt: scheduleRunRows?.[0]?.last_finished_at ?? null,
        byStatus: scheduleRunByStatus,
      },
      scheduleOccurrences: {
        total: countValue('schedule_occurrences_count', 'schedule_occurrences'),
        byStatus: occurrenceByStatus,
      },
      approvals: {
        total: approvalsRows === null ? null : Number(approvalsRows[0]?.total) || 0,
        firstDecidedAt: approvalsRows?.[0]?.first_decided_at ?? null,
        lastDecidedAt: approvalsRows?.[0]?.last_decided_at ?? null,
        lastExpiresAt: approvalsRows?.[0]?.last_expires_at ?? null,
        byStatus: approvalByStatus,
      },
      permissionEvents: {
        total: permissionEventRows === null ? null : Number(permissionEventRows[0]?.total) || 0,
        firstCreatedAt: permissionEventRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: permissionEventRows?.[0]?.last_created_at ?? null,
        byType: permissionByType,
      },
      permissionGrants: { total: countValue('permission_grants_count', 'permission_grants') },
      permissionProposals: { total: countValue('permission_proposals_count', 'permission_proposals') },
      routingDecisions: {
        total: routingRows === null ? null : Number(routingRows[0]?.total) || 0,
        firstCreatedAt: routingRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: routingRows?.[0]?.last_created_at ?? null,
        byDecision: routingByDecision,
      },
      agentEvents: {
        total: agentEventRows === null ? null : Number(agentEventRows[0]?.total) || 0,
        firstCreatedAt: agentEventRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: agentEventRows?.[0]?.last_created_at ?? null,
        byType: agentEventByType,
      },
      agentHandoffs: {
        total: handoffRows === null ? null : Number(handoffRows[0]?.total) || 0,
        firstCreatedAt: handoffRows?.[0]?.first_created_at ?? null,
        lastUpdatedAt: handoffRows?.[0]?.last_updated_at ?? null,
        byStatus: handoffByStatus,
      },
      agentAssignments: {
        total: assignmentRows === null ? null : Number(assignmentRows[0]?.total) || 0,
        lastAssignedAt: assignmentRows?.[0]?.last_assigned_at ?? null,
        byStatus: assignmentByStatus,
      },
      devices: {
        total: devicesRows === null ? null : Number(devicesRows[0]?.total) || 0,
        heartbeatLast15m: devicesRows === null ? null : Number(devicesRows[0]?.heartbeat_last_15m) || 0,
        maxHeartbeatAt: devicesRows?.[0]?.max_heartbeat_at ?? null,
        byState: deviceByState,
      },
      deviceTelemetry: {
        total: telemetryRows === null ? null : Number(telemetryRows[0]?.total) || 0,
        last15m: telemetryRows === null ? null : Number(telemetryRows[0]?.last_15m) || 0,
        firstAt: telemetryRows?.[0]?.first_at ?? null,
        lastAt: telemetryRows?.[0]?.last_at ?? null,
      },
      remoteSessions: {
        total: remoteRows === null ? null : Number(remoteRows[0]?.total) || 0,
        revoked: remoteRows === null ? null : Number(remoteRows[0]?.revoked) || 0,
        firstCreatedAt: remoteRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: remoteRows?.[0]?.last_created_at ?? null,
        maxLastSeenAt: remoteRows?.[0]?.max_last_seen_at ?? null,
        maxExpiresAt: remoteRows?.[0]?.max_expires_at ?? null,
      },
      projectDevices: { total: countValue('project_devices_count', 'project_devices') },
      conversations: {
        total: conversationRows === null ? null : Number(conversationRows[0]?.total) || 0,
        firstCreatedAt: conversationRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: conversationRows?.[0]?.last_created_at ?? null,
        lastMessageAt: conversationRows?.[0]?.last_message_at ?? null,
      },
      sessions: {
        total: sessionRows === null ? null : Number(sessionRows[0]?.total) || 0,
        revoked: sessionRows === null ? null : Number(sessionRows[0]?.revoked) || 0,
        firstCreatedAt: sessionRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: sessionRows?.[0]?.last_created_at ?? null,
        maxExpiresAt: sessionRows?.[0]?.max_expires_at ?? null,
      },
      recoveryTests: recovery,
      schemaMigrations: {
        total: migrationsRows === null ? null : Number(migrationsRows[0]?.total) || 0,
        latestVersion: migrationsRows?.[0]?.latest_version ?? null,
      },
      accountSessions: {
        total: accountRows === null ? null : Number(accountRows[0]?.total) || 0,
        revoked: accountRows === null ? null : Number(accountRows[0]?.revoked) || 0,
        createdLast15m: accountRows === null ? null : Number(accountRows[0]?.created_last_15m) || 0,
        lastSeenLast15m: accountRows === null ? null : Number(accountRows[0]?.last_seen_last_15m) || 0,
        firstCreatedAt: accountRows?.[0]?.first_created_at ?? null,
        lastCreatedAt: accountRows?.[0]?.last_created_at ?? null,
        maxLastSeenAt: accountRows?.[0]?.max_last_seen_at ?? null,
        byRevokedReason: revokedReason,
      },
      proactiveScanRuns: {
        total: proactiveRows === null ? null : Number(proactiveRows[0]?.total) || 0,
        firstStartedAt: proactiveRows?.[0]?.first_started_at ?? null,
        lastStartedAt: proactiveRows?.[0]?.last_started_at ?? null,
        lastFinishedAt: proactiveRows?.[0]?.last_finished_at ?? null,
        byStatus: proactiveByStatus,
      },
      auditEvents: { total: countValue('audit_events_count', 'audit_events') },
      accountSecurityAudit: { total: countValue('account_security_audit_count', 'shall_account_security_audit') },
      accountSecurityState: { byLifecycle: lifecycleCounts },
      emergencyStops: { total: countValue('emergency_stops_count', 'emergency_stops') },
      emergencyStopEvents: { total: countValue('emergency_stop_events_count', 'emergency_stop_events') },
    },
    activityProxy,
    security: {
      observedIncidentCount: 0,
      coverage: 'No dedicated security-incident table/classifier in this collector. Related log counts are reported; no incident record is invented. Absence of an observed record is not proof that no incident occurred.',
      relatedLogRows: {
        auditEvents: countValue('audit_events_security_count', 'audit_events'),
        accountSecurityAudit: countValue('account_security_audit_security_count', 'shall_account_security_audit'),
        permissionEvents: permissionEventRows === null ? null : Number(permissionEventRows[0]?.total) || 0,
        emergencyStops: countValue('emergency_stops_security_count', 'emergency_stops'),
        emergencyStopEvents: countValue('emergency_stop_events_security_count', 'emergency_stop_events'),
      },
    },
    errors,
  };
}

function field(id, status, note) {
  return { id, status, note };
}

function deriveFields(sample) {
  const { health, candidate, processes, disk, worktrees, crashDiagnostics, sqlite } = sample;
  const out = [];
  const rt = processes.runtime.primary;
  const host = processes.host.primary;
  const t = sqlite.tables;
  const failed = (probe) => sqlite.errors.some((e) => e.probe === probe);

  {
    let status = 'UNAVAILABLE';
    if (rt || host) status = health.reachable ? 'OBSERVED' : 'PARTIAL';
    const parts = [];
    if (rt) parts.push(`runtime elapsed ${rt.elapsedSeconds}s`);
    if (host) parts.push(`host elapsed ${host.elapsedSeconds}s`);
    if (!parts.length) parts.push('no matching process found');
    if (health.reachable) parts.push(`health ${health.status || 'unknown'}`);
    else parts.push(`health unreachable (${health.errorCode || 'unknown'})`);
    out.push(field('application_uptime', status, parts.join('; ')));
  }
  {
    const a = sqlite.activityProxy;
    if (!a?.available) out.push(field('active_usage_periods', 'UNAVAILABLE', 'auth-session activity-proxy query unavailable'));
    else if ((a.activeMinutes || 0) > 0 || (a.sessionsCreatedLast15m || 0) > 0) {
      out.push(field('active_usage_periods', 'PARTIAL', `request-activity proxy: ${a.activeMinutes} active minutes / ${a.activePeriods} periods in 24h (current ${a.currentActivePeriodMinutes}m); ${a.sessionsCreatedLast15m} auth-session records in last 15m. Human usage NOT proven; not qualification time.`));
    } else out.push(field('active_usage_periods', 'NOT_EXERCISED', 'no request-activity proxy rows in the last 24h'));
  }
  {
    const pr = t.promptRuns.total;
    const ae = t.agentEvents.total;
    const aa = t.agentAssignments.total;
    if (pr === null || ae === null || aa === null) out.push(field('agent_execution_reliability', 'ERROR', 'agent execution aggregate query failed'));
    else if (pr + ae + aa === 0) out.push(field('agent_execution_reliability', 'NOT_EXERCISED', '0 prompt_runs, 0 agent_events, 0 agent_assignments; no execution outcome to assess'));
    else out.push(field('agent_execution_reliability', 'OBSERVED', `prompt_runs=${pr}, agent_events=${ae}, agent_assignments=${aa}; counts only, no content; inspect status distribution in sqlite.tables`));
  }
  {
    const pr = t.promptRuns;
    if (pr.total === null) out.push(field('agent_recovery', 'ERROR', 'prompt_runs summary unavailable'));
    else if (pr.total === 0) out.push(field('agent_recovery', 'NOT_EXERCISED', '0 prompt_runs/retries; no recovery outcome exists to assess'));
    else out.push(field('agent_recovery', 'PARTIAL', `retriedRuns=${pr.retriedRuns}, maxAttempts=${pr.maxAttempts}, runsWithError=${pr.runsWithError}; no dedicated recovery-outcome telemetry`));
  }
  {
    const s = t.sessions.total;
    const c = t.conversations.total;
    out.push(field('session_recovery', 'UNAVAILABLE', `No dedicated session-recovery telemetry; sessions=${s ?? 'unknown'}, conversations=${c ?? 'unknown'} (not recovery evidence). Auth-session churn is not session recovery.`));
  }
  {
    const pr = t.promptRuns.total;
    const sr = t.scheduleRuns.total;
    if (pr === null || sr === null) out.push(field('queue_persistence', 'ERROR', 'queue summary query failed'));
    else if (pr + sr === 0) out.push(field('queue_persistence', 'NOT_EXERCISED', '0 prompt_runs and 0 schedule_runs; queue persistence not exercised'));
    else out.push(field('queue_persistence', 'PARTIAL', `prompt_runs=${pr}, schedule_runs=${sr} rows present in durable tables; single-sample counts do not prove survival across restart`));
  }
  {
    const g = t.goals.total;
    if (g === null) out.push(field('goal_persistence', 'ERROR', 'goals summary unavailable'));
    else if (g === 0) out.push(field('goal_persistence', 'NOT_EXERCISED', '0 goals recorded; goal persistence not exercised; this is not a success'));
    else out.push(field('goal_persistence', 'PARTIAL', `${g} goal rows present; restart/read-back persistence not established by one sample`));
  }
  {
    if (!crashDiagnostics.available) out.push(field('application_crashes', 'UNAVAILABLE', `DiagnosticReports scan unavailable (${crashDiagnostics.errorCode || 'unknown'})`));
    else if (crashDiagnostics.candidateReportsSince === null || crashDiagnostics.candidateReportsSince === undefined) out.push(field('application_crashes', 'UNAVAILABLE', 'process start unavailable; crash reports cannot be limited to this run'));
    else if (crashDiagnostics.candidateReportsSince > 0) out.push(field('application_crashes', 'OBSERVED', `${crashDiagnostics.candidateReportsSince} candidate diagnostic report(s) since process start (filename/mtime heuristic; attribution unverified; no report content read)`));
    else out.push(field('application_crashes', 'PARTIAL', '0 candidate DiagnosticReports since process start; absence from heuristic scan is not proof; compare process IDs/uptime across samples for restarts'));
  }
  {
    const mem = processes.combinedRssBytes;
    if (mem === null) out.push(field('memory_consumption', 'UNAVAILABLE', 'no matching process RSS available'));
    else out.push(field('memory_consumption', 'OBSERVED', `host RSS=${processes.host.primary?.rssBytes ?? 'n/a'} B, runtime RSS=${processes.runtime.primary?.rssBytes ?? 'n/a'} B, sum=${mem} B (shared pages may double-count)`));
  }
  {
    const c = rt?.cpuSeconds ?? host?.cpuSeconds;
    if (c === null || c === undefined) out.push(field('cpu_consumption', 'UNAVAILABLE', 'no matching process CPU time available'));
    else out.push(field('cpu_consumption', 'OBSERVED', `host cpuSeconds=${host?.cpuSeconds ?? 'n/a'}, runtime cpuSeconds=${rt?.cpuSeconds ?? 'n/a'}; ps %cpu host=${host?.psCpuPercent ?? 'n/a'}, runtime=${rt?.psCpuPercent ?? 'n/a'}; interval deltas appear from the second sample`));
  }
  {
    const v = disk.volume;
    if (!v) out.push(field('disk_consumption', 'ERROR', `volume usage unavailable (${disk.errors.map((e) => e.error).join(', ') || 'unknown'})`));
    else out.push(field('disk_consumption', 'OBSERVED', `volume used=${v.usedPercent}% (${v.usedBytes}B/${v.totalBytes}B), available=${v.availableBytes}B; dataDir=${disk.directories.dataDir?.bytes ?? 'n/a'}B, evidenceDir=${disk.directories.evidenceDir?.bytes ?? 'n/a'}B`));
  }
  {
    if (!worktrees.available) out.push(field('worktree_growth', 'UNAVAILABLE', `git worktree list failed (${worktrees.errorCode || 'unknown'})`));
    else out.push(field('worktree_growth', 'PARTIAL', `registeredWorktrees=${worktrees.registeredWorktrees}, .worktrees entries=${worktrees.worktreeDirectoryEntries ?? 'n/a'}; count growth only, worktree bytes not measured`));
  }
  {
    const r = t.routingDecisions;
    if (r.total === null) out.push(field('model_routing_failures', 'ERROR', 'routing_decisions summary unavailable'));
    else if (r.total === 0) out.push(field('model_routing_failures', 'NOT_EXERCISED', '0 routing_decisions; no routing outcome to assess'));
    else out.push(field('model_routing_failures', 'PARTIAL', `${r.total} routing_decisions rows; decision values do not explicitly encode failure, so failure count stays null; inspect distribution only`));
  }
  {
    const d = t.devices;
    if (d.total === null) out.push(field('device_connectivity', 'ERROR', 'devices summary unavailable'));
    else if (d.total === 0) out.push(field('device_connectivity', 'NOT_EXERCISED', '0 paired devices and 0 heartbeats; connectivity not exercised'));
    else out.push(field('device_connectivity', 'PARTIAL', `devices=${d.total}, heartbeatLast15m=${d.heartbeatLast15m}, telemetryRows=${t.deviceTelemetry.total}; no independent remote connectivity probe`));
  }
  {
    const rs = t.remoteSessions.total;
    const aa = t.agentAssignments.total;
    const dv = t.devices.total;
    if (rs === null || aa === null || dv === null) out.push(field('remote_execution_reliability', 'ERROR', 'remote execution summary unavailable'));
    else if (rs + aa + dv === 0) out.push(field('remote_execution_reliability', 'NOT_EXERCISED', '0 remote_sessions, 0 agent_assignments, 0 devices; no remote execution outcome to assess'));
    else out.push(field('remote_execution_reliability', 'PARTIAL', `remote_sessions=${rs}, agent_assignments=${aa}, devices=${dv}; no independent success/failure probe`));
  }
  {
    const ap = t.approvals.total;
    const pe = t.permissionEvents.total;
    const ga = t.goalApprovals.total;
    if (ap === null || pe === null || ga === null) out.push(field('approval_enforcement', 'ERROR', 'approval summary unavailable'));
    else if (ap + pe + ga === 0) out.push(field('approval_enforcement', 'NOT_EXERCISED', '0 approvals, 0 permission_events, 0 goal_approvals; enforcement not exercised'));
    else out.push(field('approval_enforcement', 'PARTIAL', `approvals=${ap}, permission_events=${pe}, goal_approvals=${ga}; recorded decisions are not independent proof of enforcement`));
  }
  {
    const r = t.recoveryTests;
    if (r.total === null) out.push(field('recovery_drill_outcomes', 'ERROR', 'recovery_tests summary unavailable'));
    else if (r.total === 0) out.push(field('recovery_drill_outcomes', 'NOT_EXERCISED', '0 recovery_tests rows; no recovery drill outcome recorded'));
    else out.push(field('recovery_drill_outcomes', 'OBSERVED', `total=${r.total}, completed=${r.completed}, ok=${r.ok}, failed=${r.failed}, synthetic=${r.synthetic}, invalid=${r.invalid}${r.scanTruncated ? ', scan truncated' : ''}`));
  }
  {
    const c = sqlite.checks;
    if (c.integrityCheck === null || c.foreignKeyViolations === null) out.push(field('data_integrity', 'ERROR', 'SQLite integrity/foreign-key probe unavailable'));
    else out.push(field('data_integrity', 'OBSERVED', `PRAGMA integrity_check=${c.integrityCheck}; foreignKeyViolationRows=${c.foreignKeyViolations}; structural SQLite checks only, not logical or restore integrity`));
  }
  {
    out.push(field('security_incidents', 'UNAVAILABLE', `observedIncidentCount=${sqlite.security.observedIncidentCount} from available telemetry; no dedicated incident feed/classifier, so 0 observed is not a clean bill`));
  }
  return out;
}

async function collectSample(cfg, observedAt) {
  const health = await probeHealth(cfg);
  const candidate = readCandidate(cfg);
  const processes = collectProcesses(cfg, observedAt);
  const environment = collectEnvironment();
  const disk = collectDisk(cfg);
  const worktrees = collectWorktrees(cfg.repo);
  let earliestStartMs = null;
  for (const inst of [...processes.host.instances, ...processes.runtime.instances]) {
    const ms = Date.parse(inst.startedAt);
    if (Number.isFinite(ms) && (earliestStartMs === null || ms < earliestStartMs)) earliestStartMs = ms;
  }
  const crashDiagnostics = collectCrashDiagnostics(earliestStartMs);
  const sqlite = readSqlite(path.join(cfg.dataDir, 'shall-control-center.db'));

  health.checks = {
    appMatchesCandidate: candidate.appName && typeof health.app === 'string' ? health.app === candidate.appName : null,
    versionMatchesCandidate: candidate.version && typeof health.version === 'string' ? health.version === candidate.version : null,
    profileIdMatchesDataDirBasename: health.profileId ? health.profileId === path.basename(cfg.dataDir) : null,
    healthStatusOk: health.reachable ? health.status === 'ok' : null,
  };

  const sample = {
    schema: SAMPLE_SCHEMA,
    sampleId: observedAt,
    observedAt,
    observationLabel: OBSERVATION_LABEL,
    observationKind: 'development-observation',
    formalQualification: { ...FORMAL_QUALIFICATION },
    scope: {
      profile: DEV_PROFILE,
      target: 'currently running Vanthor Dev app',
      healthEndpoint: `loopback GET 127.0.0.1:${cfg.port}${cfg.healthPath} (unauthenticated)`,
      databaseAccess: 'sqlite3 -readonly; aggregate counts/timestamps/status distributions only',
      crashDiagnostics: 'filename/mtime metadata only; no report content read',
      excluded: ['prompts/messages and user content', 'credentials/tokens/Keychain/runtime-config', 'external network', 'writes to app DB or app state'],
    },
    environment,
    candidate,
    health,
    processes,
    disk,
    worktrees,
    crashDiagnostics,
    sqlite,
  };
  sample.fields = deriveFields(sample);
  return sample;
}

export function createEmptySummary() {
  return {
    schema: SUMMARY_SCHEMA,
    observationLabel: OBSERVATION_LABEL,
    observationKind: 'development-observation',
    formalQualification: { ...FORMAL_QUALIFICATION },
    sampleCount: 0,
    observationStart: null,
    lastObservedAt: null,
    elapsedObservationSeconds: null,
    candidate: null,
    environment: null,
    latestHealth: null,
    health: { reachableSamples: 0, unreachableSamples: 0, currentReachableStreak: 0, longestReachableStreak: 0, lastUnreachableAt: null },
    uptime: null,
    processRestartsObserved: 0,
    lastRestartObservedAt: null,
    lastRuntimePid: null,
    lastHostPid: null,
    runtimeAbsentSamples: 0,
    memory: null,
    cpu: null,
    disk: null,
    worktrees: null,
    activeUsageProxy: null,
    crashes: null,
    dataIntegrity: null,
    latestFields: [],
    latestFieldStatusCounts: {},
    attentionSignals: [],
    journal: { samplesFile: 'samples.jsonl', summaryFile: 'summary.json', appendOnly: true, idempotencyKey: 'sampleId (observedAt UTC ISO)' },
  };
}

function inc(map, key) {
  map[key] = (map[key] || 0) + 1;
}

function maxNullable(a, b) {
  if (a === null || a === undefined) return b ?? null;
  if (b === null || b === undefined) return a;
  return Math.max(a, b);
}

function minNullable(a, b) {
  if (a === null || a === undefined) return b ?? null;
  if (b === null || b === undefined) return a;
  return Math.min(a, b);
}

function primaryInstance(section) {
  return section?.primary || section?.instances?.slice().sort((a, b) => (b.elapsedSeconds || 0) - (a.elapsedSeconds || 0))[0] || null;
}

function intervalCpuPercent(prev, curr) {
  if (!prev || !curr) return null;
  if (prev.pid !== curr.pid) return null;
  if (prev.cpuSeconds === null || curr.cpuSeconds === null) return null;
  const prevMs = Date.parse(prev.sampleObservedAt);
  const currMs = Date.parse(curr.sampleObservedAt);
  const deltaCpu = curr.cpuSeconds - prev.cpuSeconds;
  const deltaMs = currMs - prevMs;
  if (!Number.isFinite(deltaCpu) || !Number.isFinite(deltaMs) || deltaCpu < 0 || deltaMs <= 0) return null;
  return round((deltaCpu / (deltaMs / 1000)) * 100, 2);
}

/**
 * Add a sample to an in-memory summary. Exported for local verification with
 * synthetic objects; the CLI is the supported collection path.
 */
export function updateSummary(summary, previousSample, sample) {
  if (!summary || !sample) throw new Error('summary and sample are required');
  if (sample.schema !== SAMPLE_SCHEMA) throw new Error('unknown sample schema');
  const prev = previousSample;
  if (summary.sampleCount === 0) summary.observationStart = sample.observedAt;
  summary.sampleCount += 1;
  summary.lastObservedAt = sample.observedAt;
  const elapsed = (Date.parse(sample.observedAt) - Date.parse(summary.observationStart)) / 1000;
  summary.elapsedObservationSeconds = Number.isFinite(elapsed) ? round(elapsed, 3) : null;
  summary.candidate = sample.candidate;
  summary.environment = sample.environment;
  summary.latestHealth = sample.health;

  if (sample.health?.reachable) {
    summary.health.reachableSamples += 1;
    summary.health.currentReachableStreak += 1;
    summary.health.longestReachableStreak = Math.max(summary.health.longestReachableStreak, summary.health.currentReachableStreak);
  } else {
    summary.health.unreachableSamples += 1;
    summary.health.currentReachableStreak = 0;
    summary.health.lastUnreachableAt = sample.observedAt;
  }

  const rt = primaryInstance(sample.processes?.runtime);
  const host = primaryInstance(sample.processes?.host);
  summary.uptime = {
    runtimeSeconds: rt?.elapsedSeconds ?? null,
    hostSeconds: host?.elapsedSeconds ?? null,
    runtimeStartedAt: rt?.startedAt ?? null,
    hostStartedAt: host?.startedAt ?? null,
    runtimeInstanceCount: sample.processes?.runtime?.count ?? null,
    hostInstanceCount: sample.processes?.host?.count ?? null,
  };
  const prt = prev ? primaryInstance(prev.processes?.runtime) : null;
  const phost = prev ? primaryInstance(prev.processes?.host) : null;
  if (summary.lastRuntimePid !== null && rt && summary.lastRuntimePid !== rt.pid) {
    summary.processRestartsObserved += 1;
    summary.lastRestartObservedAt = sample.observedAt;
  }
  if (rt) summary.lastRuntimePid = rt.pid;
  if (host) summary.lastHostPid = host.pid;
  if (!rt) summary.runtimeAbsentSamples += 1;

  if (!summary.memory) {
    summary.memory = { latestHostRssBytes: null, latestRuntimeRssBytes: null, latestCombinedRssBytes: null, peakHostRssBytes: null, peakRuntimeRssBytes: null, peakCombinedRssBytes: null };
  }
  summary.memory.latestHostRssBytes = host?.rssBytes ?? null;
  summary.memory.latestRuntimeRssBytes = rt?.rssBytes ?? null;
  summary.memory.latestCombinedRssBytes = sample.processes?.combinedRssBytes ?? null;
  summary.memory.peakHostRssBytes = maxNullable(summary.memory.peakHostRssBytes, host?.rssBytes ?? null);
  summary.memory.peakRuntimeRssBytes = maxNullable(summary.memory.peakRuntimeRssBytes, rt?.rssBytes ?? null);
  summary.memory.peakCombinedRssBytes = maxNullable(summary.memory.peakCombinedRssBytes, sample.processes?.combinedRssBytes ?? null);

  if (!summary.cpu) {
    summary.cpu = {
      latestHostCpuSeconds: null, latestRuntimeCpuSeconds: null,
      latestHostPsCpuPercent: null, latestRuntimePsCpuPercent: null,
      latestHostIntervalCpuPercent: null, latestRuntimeIntervalCpuPercent: null, latestCombinedIntervalCpuPercent: null,
      peakHostIntervalCpuPercent: null, peakRuntimeIntervalCpuPercent: null, peakCombinedIntervalCpuPercent: null,
    };
  }
  const hostPrevForCpu = phost ? { ...phost, sampleObservedAt: prev.observedAt } : null;
  const rtPrevForCpu = prt ? { ...prt, sampleObservedAt: prev.observedAt } : null;
  const hostInterval = intervalCpuPercent(hostPrevForCpu, host ? { ...host, sampleObservedAt: sample.observedAt } : null);
  const rtInterval = intervalCpuPercent(rtPrevForCpu, rt ? { ...rt, sampleObservedAt: sample.observedAt } : null);
  summary.cpu.latestHostCpuSeconds = host?.cpuSeconds ?? null;
  summary.cpu.latestRuntimeCpuSeconds = rt?.cpuSeconds ?? null;
  summary.cpu.latestHostPsCpuPercent = host?.psCpuPercent ?? null;
  summary.cpu.latestRuntimePsCpuPercent = rt?.psCpuPercent ?? null;
  summary.cpu.latestHostIntervalCpuPercent = hostInterval;
  summary.cpu.latestRuntimeIntervalCpuPercent = rtInterval;
  summary.cpu.latestCombinedIntervalCpuPercent = hostInterval !== null || rtInterval !== null ? round((hostInterval || 0) + (rtInterval || 0), 2) : null;
  summary.cpu.peakHostIntervalCpuPercent = maxNullable(summary.cpu.peakHostIntervalCpuPercent, hostInterval);
  summary.cpu.peakRuntimeIntervalCpuPercent = maxNullable(summary.cpu.peakRuntimeIntervalCpuPercent, rtInterval);
  summary.cpu.peakCombinedIntervalCpuPercent = maxNullable(summary.cpu.peakCombinedIntervalCpuPercent, summary.cpu.latestCombinedIntervalCpuPercent);

  if (!summary.disk) {
    summary.disk = { firstUsedPercent: null, latestUsedPercent: null, peakUsedPercent: null, latestAvailableBytes: null, minAvailableBytes: null, latestUsedBytes: null, peakUsedBytes: null, latestDirectories: null };
  }
  const v = sample.disk?.volume;
  if (v) {
    if (summary.disk.firstUsedPercent === null) summary.disk.firstUsedPercent = v.usedPercent;
    summary.disk.latestUsedPercent = v.usedPercent;
    summary.disk.peakUsedPercent = maxNullable(summary.disk.peakUsedPercent, v.usedPercent);
    summary.disk.latestAvailableBytes = v.availableBytes;
    summary.disk.minAvailableBytes = minNullable(summary.disk.minAvailableBytes, v.availableBytes);
    summary.disk.latestUsedBytes = v.usedBytes;
    summary.disk.peakUsedBytes = maxNullable(summary.disk.peakUsedBytes, v.usedBytes);
  }
  summary.disk.latestDirectories = sample.disk?.directories || null;

  const wt = sample.worktrees || {};
  if (!summary.worktrees) {
    summary.worktrees = { firstRegisteredWorktrees: null, latestRegisteredWorktrees: null, deltaRegisteredWorktrees: null, peakRegisteredWorktrees: null, firstWorktreeDirectoryEntries: null, latestWorktreeDirectoryEntries: null, deltaWorktreeDirectoryEntries: null };
  }
  if (wt.available) {
    if (summary.worktrees.firstRegisteredWorktrees === null) summary.worktrees.firstRegisteredWorktrees = wt.registeredWorktrees;
    summary.worktrees.latestRegisteredWorktrees = wt.registeredWorktrees;
    if (summary.worktrees.firstRegisteredWorktrees !== null) summary.worktrees.deltaRegisteredWorktrees = wt.registeredWorktrees - summary.worktrees.firstRegisteredWorktrees;
    summary.worktrees.peakRegisteredWorktrees = maxNullable(summary.worktrees.peakRegisteredWorktrees, wt.registeredWorktrees);
    if (wt.worktreeDirectoryEntries !== null && wt.worktreeDirectoryEntries !== undefined) {
      if (summary.worktrees.firstWorktreeDirectoryEntries === null) summary.worktrees.firstWorktreeDirectoryEntries = wt.worktreeDirectoryEntries;
      summary.worktrees.latestWorktreeDirectoryEntries = wt.worktreeDirectoryEntries;
      summary.worktrees.deltaWorktreeDirectoryEntries = wt.worktreeDirectoryEntries - summary.worktrees.firstWorktreeDirectoryEntries;
    }
  }

  summary.activeUsageProxy = sample.sqlite?.activityProxy || null;
  summary.crashes = {
    latestCandidateReportsSince: sample.crashDiagnostics?.candidateReportsSince ?? null,
    peakCandidateReportsSince: maxNullable(summary.crashes?.peakCandidateReportsSince, sample.crashDiagnostics?.candidateReportsSince ?? null),
    latestTotalReportsSince: sample.crashDiagnostics?.totalReportsSince ?? null,
  };
  summary.dataIntegrity = {
    latestIntegrityCheck: sample.sqlite?.checks?.integrityCheck ?? null,
    latestForeignKeyViolations: sample.sqlite?.checks?.foreignKeyViolations ?? null,
    sqliteErrorCount: sample.sqlite?.errors?.length ?? null,
  };
  summary.latestFields = sample.fields;
  summary.latestFieldStatusCounts = {};
  for (const f of sample.fields) inc(summary.latestFieldStatusCounts, f.status);

  const signals = [];
  if (sample.health?.reachable === false) signals.push({ id: 'health_unreachable', value: sample.health.errorCode || 'unreachable' });
  if (sample.health?.checks?.appMatchesCandidate === false) signals.push({ id: 'health_app_mismatch', value: sample.health.app });
  if (sample.health?.checks?.versionMatchesCandidate === false) signals.push({ id: 'health_version_mismatch', value: sample.health.version });
  if (v && v.usedPercent >= 90) signals.push({ id: 'disk_used_percent_high', value: v.usedPercent, availableBytes: v.availableBytes, thresholdPercent: 90 });
  if (sample.crashDiagnostics?.candidateReportsSince > 0) signals.push({ id: 'candidate_crash_reports_since_process_start', value: sample.crashDiagnostics.candidateReportsSince });
  if (sample.processes.runtime.count !== 1 || sample.processes.host.count !== 1) signals.push({ id: 'app_process_count_not_one', runtime: sample.processes.runtime.count, host: sample.processes.host.count });
  if (sample.sqlite?.checks?.integrityOk !== true || (sample.sqlite?.checks?.foreignKeyViolations ?? 0) > 0) signals.push({ id: 'sqlite_integrity_attention', integrity: sample.sqlite?.checks?.integrityCheck ?? null, foreignKeyViolations: sample.sqlite?.checks?.foreignKeyViolations ?? null });
  if (sample.candidate?.available && sample.candidate?.identityFormatValid !== true) signals.push({ id: 'candidate_identity_incomplete' });
  summary.attentionSignals = signals;
  return summary;
}

function readLastByte(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.size) return null;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(1);
      fs.readSync(fd, buf, 0, 1, stat.size - 1);
      return buf[0];
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

export function loadJournal(evidenceDir) {
  const samplesPath = path.join(evidenceDir, 'samples.jsonl');
  const summary = createEmptySummary();
  const seen = new Set();
  let lastSample = null;
  let invalidLines = 0;
  let duplicateLines = 0;
  if (fs.existsSync(samplesPath)) {
    const text = fs.readFileSync(samplesPath, 'utf8');
    for (const rawLine of text.split('\n')) {
      if (!rawLine.trim()) continue;
      let sample;
      try { sample = JSON.parse(rawLine); } catch { invalidLines += 1; continue; }
      if (!sample || sample.schema !== SAMPLE_SCHEMA || typeof sample.sampleId !== 'string') { invalidLines += 1; continue; }
      if (seen.has(sample.sampleId)) { duplicateLines += 1; continue; }
      seen.add(sample.sampleId);
      updateSummary(summary, lastSample, sample);
      lastSample = sample;
    }
  }
  return { seen, summary, lastSample, invalidLines, duplicateLines };
}

export function writeSummary(evidenceDir, summary) {
  const target = path.join(evidenceDir, 'summary.json');
  const tmp = path.join(evidenceDir, `.summary.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, target);
}

export function appendSample(evidenceDir, state, sample) {
  const samplesPath = path.join(evidenceDir, 'samples.jsonl');
  if (state.seen.has(sample.sampleId)) return { appended: false, duplicate: true };
  const lastByte = readLastByte(samplesPath);
  const prefix = lastByte !== null && lastByte !== 10 ? '\n' : '';
  const fd = fs.openSync(samplesPath, 'a', 0o600);
  try {
    fs.writeSync(fd, `${prefix}${JSON.stringify(sample)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  state.seen.add(sample.sampleId);
  updateSummary(state.summary, state.lastSample, sample);
  state.lastSample = sample;
  writeSummary(evidenceDir, state.summary);
  return { appended: true, duplicate: false };
}

function acquireLock(evidenceDir) {
  const lockPath = path.join(evidenceDir, 'collector.lock');
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try { fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() })}\n`); } finally { fs.closeSync(fd); }
      return {
        lockPath,
        release() {
          try {
            const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            if (cur.token === token) fs.unlinkSync(lockPath);
          } catch { /* best effort */ }
        },
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { /* stale malformed lock */ }
      const pid = Number(holder?.pid);
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); alive = true; } catch (e) { alive = e?.code === 'EPERM'; }
      }
      if (alive) throw new Error(`another collector appears active (pid ${pid}); lock: ${lockPath}`);
      try { fs.unlinkSync(lockPath); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    }
  }
  throw new Error('could not acquire collector lock');
}

function conciseResult(sample) {
  const health = sample.health.reachable ? `health=${sample.health.status || 'ok'}` : `health=UNREACHABLE(${sample.health.errorCode || 'unknown'})`;
  const rt = sample.processes.runtime.primary;
  const host = sample.processes.host.primary;
  const disk = sample.disk.volume ? `${sample.disk.volume.usedPercent}% used/${sample.disk.volume.availableBytes}B free` : 'disk unavailable';
  const fieldCounts = sample.fields.map((f) => f.status).reduce((m, s) => { m[s] = (m[s] || 0) + 1; return m; }, {});
  return `sample=${sample.sampleId} ${health} app=${sample.candidate.appName || '?'} ${sample.candidate.version || '?'} build=${sample.candidate.build || '?'} commit=${sample.candidate.sourceCommitShort || '?'} runtime=${rt?.pid || '-'} host=${host?.pid || '-'} rssSum=${sample.processes.combinedRssBytes ?? 'n/a'}B worktrees=${sample.worktrees.registeredWorktrees ?? 'n/a'} disk=${disk} fields=${JSON.stringify(fieldCounts)}`;
}

function wait(ms, state) {
  return new Promise((resolve) => {
    if (state.stop) { resolve(); return; }
    const done = () => { state.wake = null; clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, ms);
    state.wake = done;
  });
}

async function main(argv) {
  let cfg;
  try { cfg = parseArgs(argv); } catch (error) {
    process.stderr.write(`[operational-observation] ${safeError(error)}\n\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }
  if (cfg.help) { process.stdout.write(`${usage()}\n`); return; }
  fs.mkdirSync(cfg.evidenceDir, { recursive: true, mode: 0o700 });
  let lock;
  try { lock = acquireLock(cfg.evidenceDir); } catch (error) {
    process.stderr.write(`[operational-observation] ${safeError(error)}\n`);
    process.exitCode = 2;
    return;
  }
  const stopState = { stop: false, wake: null };
  const onStop = () => { stopState.stop = true; if (stopState.wake) stopState.wake(); };
  process.once('SIGINT', onStop);
  process.once('SIGTERM', onStop);
  try {
    const state = loadJournal(cfg.evidenceDir);
    if (state.invalidLines > 0) process.stderr.write(`[operational-observation] warning: ignored ${state.invalidLines} invalid journal line(s)\n`);
    if (state.duplicateLines > 0) process.stderr.write(`[operational-observation] warning: ignored ${state.duplicateLines} duplicate journal sample id(s)\n`);
    writeSummary(cfg.evidenceDir, state.summary);
    const planned = cfg.loop ? Infinity : cfg.count;
    const label = cfg.loop ? 'loop' : `${cfg.count} sample(s)`;
    process.stdout.write(`[operational-observation] ${OBSERVATION_LABEL}; ${label}; interval=${cfg.intervalSeconds}s; journal=${path.join(cfg.evidenceDir, 'samples.jsonl')}; existing=${state.summary.sampleCount}\n`);
    let captured = 0;
    while (captured < planned && !stopState.stop) {
      const sampleId = cfg.observedAt || new Date().toISOString();
      if (state.seen.has(sampleId)) {
        process.stdout.write(`[operational-observation] duplicate sample id ignored: ${sampleId}\n`);
        if (cfg.observedAt) break;
      } else {
        const sample = await collectSample(cfg, sampleId);
        const result = appendSample(cfg.evidenceDir, state, sample);
        if (!result.appended) {
          process.stdout.write(`[operational-observation] duplicate sample id ignored: ${sampleId}\n`);
        } else {
          process.stdout.write(`[operational-observation] ${conciseResult(sample)}\n`);
        }
      }
      captured += 1;
      if (captured >= planned || stopState.stop) break;
      await wait(cfg.intervalSeconds * 1000, stopState);
    }
    process.stdout.write(`[operational-observation] stopped; samples=${state.summary.sampleCount}; summary=${path.join(cfg.evidenceDir, 'summary.json')}\n`);
  } finally {
    process.removeListener('SIGINT', onStop);
    process.removeListener('SIGTERM', onStop);
    lock.release();
  }
}

const __filename = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`[operational-observation] fatal: ${safeError(error)}\n`);
    process.exitCode = 1;
  });
}
