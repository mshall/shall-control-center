// V6.4 §O02 — bounded, read-only macOS host facts probe for resource profiles.
//
// The pure evaluator (packages/shall-product/src/resourceProfiles.js) needs
// power, battery, thermal, cpu, memory, swap and disk facts. sampleResources()
// supplies cpu/memory/swap/disk but not power/battery/thermal. This module
// reads those missing macOS facts and, for callers without a resource sample,
// the remaining required facts as well.
//
// Safety properties:
//   - fixed, absolute executables with fixed argument arrays; never a shell
//     (execFileSync, shell:false) and never caller-controlled command text;
//   - every child process gets a hard timeout (default 1500 ms), a 64 KiB
//     maxBuffer and stdin = /dev/null; the whole probe also has a wall-clock
//     budget so a hung command cannot stall the scheduler for long;
//   - read-only only: `pmset -g batt`, `sysctl -n <numeric keys>`, and a JXA
//     one-liner reading NSProcessInfo.thermalState / isLowPowerModeEnabled.
//     There is no pmset setter, no kill, no sleep, no unload, no mutation;
//   - unavailable / timed-out / unrecognised output OMITS the fact (it is
//     never defaulted to a guessed value), so evaluateResourceProfile() fails
//     safe (missingFacts -> one slot, indexing postponed).
//
// Thermal note: `pmset -g therm` reports CPU speed-limit / warning records,
// not the four-state NSProcessInfo thermal state the evaluator consumes (and
// on many Macs it prints "No thermal warning level has been recorded", which
// is not evidence of "nominal"). We therefore read the documented
// NSProcessInfo.thermalState enum through a bounded `osascript -l JavaScript`
// read, mapping 0..3 to nominal/fair/serious/critical. If that read fails the
// thermal fact is omitted (fail-safe), never guessed from pmset output.

import { execFileSync } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { parseSwapUsage } from '../../../packages/shall-execute/src/resources.js';

export const HOST_FACTS_PROBE_TIMEOUT_MS = 1500;
export const HOST_FACTS_TOTAL_TIMEOUT_MS = 3000;
export const HOST_FACTS_MAX_BUFFER = 64 * 1024;
export const HOST_FACTS_DEFAULT_TTL_MS = 5000;

/** NSProcessInfo.thermalState enum -> evaluator thermal vocabulary. */
export const HOST_FACTS_THERMAL_STATES = Object.freeze(['nominal', 'fair', 'serious', 'critical']);

/** kern.memorystatus_vm_pressure_level (dispatch values) -> evaluator band. */
const MEMORY_PRESSURE_BY_SYSCTL = Object.freeze({ 1: 'normal', 2: 'warning', 4: 'critical' });

/** Fixed JXA read of the two NSProcessInfo facts (no shell, no mutation). */
const PROCESS_INFO_SCRIPT = 'ObjC.import("Foundation"); var p = $.NSProcessInfo.processInfo; JSON.stringify({ thermalState: Number(p.thermalState), lowPowerModeEnabled: Boolean(p.isLowPowerModeEnabled) })';

/** The complete, fixed probe command set (exported so tests can assert it). */
export const HOST_FACTS_PROBE_COMMANDS = Object.freeze({
  battery: Object.freeze({ file: '/usr/bin/pmset', args: Object.freeze(['-g', 'batt']) }),
  processInfo: Object.freeze({
    file: '/usr/bin/osascript',
    args: Object.freeze(['-l', 'JavaScript', '-e', PROCESS_INFO_SCRIPT]),
  }),
  sysctl: Object.freeze({
    file: '/usr/sbin/sysctl',
    args: Object.freeze([
      '-n',
      'hw.ncpu',
      'hw.memsize',
      'vm.loadavg',
      'vm.swapusage',
      'kern.memorystatus_vm_pressure_level',
    ]),
  }),
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function positiveFinite(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeFinite(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function describeProbeError(error) {
  if (!error || typeof error !== 'object') return String(error).slice(0, 200) || 'probe command failed';
  const parts = [];
  if (typeof error.code === 'string' || typeof error.code === 'number') parts.push(String(error.code));
  const message = typeof error.message === 'string' ? error.message.split(/\r?\n/, 1)[0] : '';
  if (message && !parts.includes(message)) parts.push(message);
  return (parts.join(': ') || error.name || 'probe command failed').slice(0, 200);
}

function chargingForState(state) {
  if (state === 'charging' || state === 'finishing charge') return true;
  if (state === 'charged' || state === 'discharging' || state === 'ac attached' || state === 'not charging') return false;
  return undefined;
}

/**
 * Strictly parse `pmset -g batt` output.
 *
 * Returns `{ power?, battery? }` or null when nothing recognisable is present.
 * - AC Power / Battery Power / UPS Power map to power.onAc (+ source).
 * - A `present: true` battery row yields `{ present:true, percent, charging? }`;
 *   `charging` is only set when the state token is one macOS actually prints.
 * - A recognised power-source line with no battery row means a desktop host:
 *   `battery = { present:false }` (a fact, not a guess).
 */
export function parsePmsetBatteryOutput(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const lines = text.split(/\r?\n/);
  let power = null;
  let battery = null;

  const drawing = text.match(/^\s*Now drawing from '([^']+)'\s*$/m);
  if (drawing) {
    const label = drawing[1].trim().toLowerCase();
    if (label === 'ac power') power = { onAc: true, source: 'ac' };
    else if (label === 'battery power') power = { onAc: false, source: 'battery' };
    else if (label === 'ups power') power = { onAc: false, source: 'ups' };
  }

  let presentRows = 0;
  let sawBatteryRow = false;
  for (const line of lines) {
    if (!line.includes('%')) continue;
    if (/battery/i.test(line)) sawBatteryRow = true;
    const match = line.match(/^\s*(.*?)\s+(\d{1,3})%;\s*([^;]+);\s*(.*)$/);
    if (!match) continue;
    const percent = Number(match[2]);
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) continue;
    const state = match[3].trim().toLowerCase();
    const present = /\bpresent:\s*(true|false)\b/i.exec(match[4]);
    if (present && present[1].toLowerCase() === 'false') {
      if (battery === null) battery = { present: false };
      continue;
    }
    if (!present || present[1].toLowerCase() !== 'true') continue;
    presentRows += 1;
    // First present battery row wins (one battery on normal Mac laptops); an
    // earlier explicit `present:false` row must not mask a present battery.
    if (battery !== null && battery.present === true) continue;
    battery = { present: true, percent };
    const charging = chargingForState(state);
    if (charging !== undefined) battery.charging = charging;
  }

  // A recognised power-source line with NO battery row at all is a desktop
  // host. A battery-looking row that failed to parse stays missing (fail-safe).
  if (presentRows === 0 && battery === null && power !== null && !sawBatteryRow) battery = { present: false };
  if (power === null && battery === null) return null;
  const result = {};
  if (power !== null) result.power = power;
  if (battery !== null) result.battery = battery;
  return result;
}

/**
 * Parse the JSON printed by the NSProcessInfo JXA read.
 * Returns `{ thermal?, lowPowerMode? }` or null when the payload is invalid
 * or carries neither recognised value. Out-of-range thermal codes are omitted.
 */
export function parseProcessInfoOutput(text) {
  if (typeof text !== 'string') return null;
  let parsed;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const result = {};
  if (Number.isInteger(parsed.thermalState)
      && parsed.thermalState >= 0 && parsed.thermalState < HOST_FACTS_THERMAL_STATES.length) {
    result.thermal = HOST_FACTS_THERMAL_STATES[parsed.thermalState];
  }
  if (typeof parsed.lowPowerModeEnabled === 'boolean') result.lowPowerMode = parsed.lowPowerModeEnabled;
  else if (typeof parsed.lowPowerMode === 'boolean') result.lowPowerMode = parsed.lowPowerMode;
  if (result.thermal === undefined && result.lowPowerMode === undefined) return null;
  return result;
}

/**
 * Strictly parse the combined `sysctl -n hw.ncpu hw.memsize vm.loadavg
 * vm.swapusage kern.memorystatus_vm_pressure_level` output (five lines).
 * Returns a flat snapshot fragment with only the values that were confirmed,
 * or null when the shape (line count) is unexpected.
 */
export function parseSysctlHostOutput(text) {
  if (typeof text !== 'string') return null;
  const lines = text.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  if (lines.length !== 5) return null;
  const [ncpuLine, memLine, loadLine, swapLine, pressureLine] = lines;
  const result = {};

  if (/^\s*\d+\s*$/.test(ncpuLine)) {
    const cpuCount = Number(ncpuLine.trim());
    if (Number.isSafeInteger(cpuCount) && cpuCount > 0) result.cpuCount = cpuCount;
  }

  if (/^\s*\d+\s*$/.test(memLine)) {
    const totalMemoryBytes = Number(memLine.trim());
    if (Number.isSafeInteger(totalMemoryBytes) && totalMemoryBytes > 0) result.totalMemoryBytes = totalMemoryBytes;
  }

  const load = loadLine.trim().match(/^\{\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*\}$/);
  if (load) {
    const loadAverage1m = Number(load[1]);
    if (Number.isFinite(loadAverage1m) && loadAverage1m >= 0) result.loadAverage1m = loadAverage1m;
  }

  const swap = parseSwapUsage(swapLine);
  if (swap && Number.isFinite(swap.usedBytes) && swap.usedBytes >= 0
      && Number.isFinite(swap.totalBytes) && swap.totalBytes >= 0) {
    result.swapUsedBytes = swap.usedBytes;
    result.swapTotalBytes = swap.totalBytes;
  }

  if (/^\s*\d+\s*$/.test(pressureLine)) {
    const code = Number(pressureLine.trim());
    const level = MEMORY_PRESSURE_BY_SYSCTL[code];
    if (level) {
      result.memoryPressure = {
        level,
        code,
        source: 'kern.memorystatus_vm_pressure_level',
      };
    }
  }

  return Object.keys(result).length > 0 ? result : null;
}

function defaultRunner(file, args, options) {
  return execFileSync(file, args, options);
}

function readDiskFacts(statfs, diskPath) {
  try {
    const stats = statfs(diskPath);
    const blockSize = Number(stats?.bsize);
    const totalBlocks = Number(stats?.blocks);
    const freeBlocks = Number(stats?.bavail ?? stats?.bfree);
    if (!Number.isFinite(blockSize) || blockSize <= 0
        || !Number.isFinite(totalBlocks) || totalBlocks < 0
        || !Number.isFinite(freeBlocks) || freeBlocks < 0) {
      return { error: 'statfs returned invalid block counts' };
    }
    const totalBytes = totalBlocks * blockSize;
    const freeBytes = freeBlocks * blockSize;
    if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes)) {
      return { error: 'statfs returned an invalid byte count' };
    }
    return { diskFreeBytes: freeBytes, diskTotalBytes: totalBytes };
  } catch (error) {
    return { error: describeProbeError(error) };
  }
}

/**
 * Run the bounded, read-only macOS host facts probe once.
 *
 * @param {object} [options]
 * @param {Function} [options.runner]  injectable sync (file, args, opts) => string|Buffer
 * @param {string} [options.platform]  override process.platform (tests)
 * @param {Function|number} [options.now] clock for sampledAt (tests)
 * @param {number} [options.timeoutMs] per-command hard timeout (default 1500)
 * @param {number} [options.totalTimeoutMs] wall-clock budget for the whole probe (default 3000)
 * @param {number} [options.maxBuffer] child stdout cap (default 64 KiB)
 * @param {string} [options.diskPath] path passed to statfs (default process.cwd())
 * @param {Function} [options.statfs] injectable statfsSync replacement (tests)
 * @returns {object} flat snapshot fields that were confirmed, plus
 *   `{ platform, sampledAt, limitations }`. Missing facts are absent (never
 *   null-filled or guessed). Never throws for probe failures.
 */
export function probeHostResourceFacts(options = {}) {
  const opts = isRecord(options) ? options : {};
  const platform = typeof opts.platform === 'string' ? opts.platform : process.platform;
  const runner = typeof opts.runner === 'function' ? opts.runner : defaultRunner;
  const statfs = typeof opts.statfs === 'function' ? opts.statfs : statfsSync;
  const timeoutMs = positiveFinite(opts.timeoutMs, HOST_FACTS_PROBE_TIMEOUT_MS);
  const totalTimeoutMs = positiveFinite(opts.totalTimeoutMs, HOST_FACTS_TOTAL_TIMEOUT_MS);
  const maxBuffer = positiveFinite(opts.maxBuffer, HOST_FACTS_MAX_BUFFER);
  const diskPath = typeof opts.diskPath === 'string' && opts.diskPath ? opts.diskPath : process.cwd();

  const limitations = [];
  const addLimitation = (message) => {
    if (typeof message === 'string' && message && !limitations.includes(message)) limitations.push(message);
  };

  let sampledAt = null;
  try {
    const raw = typeof opts.now === 'function' ? opts.now() : (opts.now !== undefined ? opts.now : Date.now());
    const date = raw instanceof Date ? raw : new Date(raw);
    if (!Number.isNaN(date.getTime())) sampledAt = date.toISOString();
  } catch {
    sampledAt = null;
  }
  if (sampledAt === null) addLimitation('sample time unavailable');

  if (platform !== 'darwin') {
    addLimitation(`host facts probe is macOS-only; skipped on platform ${platform}`);
    return { platform, sampledAt, limitations };
  }

  const startedAt = Date.now();
  const deadline = startedAt + totalTimeoutMs;
  /** Run one fixed command inside the wall-clock budget; null on any failure. */
  const runProbe = (name, command) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      addLimitation(`${name} skipped (probe time budget exhausted)`);
      return null;
    }
    const commandTimeout = Math.max(1, Math.floor(Math.min(timeoutMs, remaining)));
    try {
      const output = runner(command.file, command.args.slice(), {
        encoding: 'utf8',
        timeout: commandTimeout,
        killSignal: 'SIGKILL',
        maxBuffer,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
      if (output && typeof output.then === 'function') {
        try { output.then(() => {}, () => {}); } catch { /* ignore thenable faults */ }
        addLimitation(`${name} runner must be synchronous`);
        return null;
      }
      const text = Buffer.isBuffer(output) ? output.toString('utf8') : (typeof output === 'string' ? output : null);
      if (text === null) {
        addLimitation(`${name} returned non-text output`);
        return null;
      }
      return text;
    } catch (error) {
      addLimitation(`${name} unavailable (${describeProbeError(error)})`);
      return null;
    }
  };

  const facts = {};

  const batteryText = runProbe('pmset -g batt', HOST_FACTS_PROBE_COMMANDS.battery);
  if (batteryText !== null) {
    const parsed = parsePmsetBatteryOutput(batteryText);
    if (parsed === null) addLimitation('pmset -g batt output was not recognized');
    else {
      if (parsed.power) facts.power = parsed.power;
      if (parsed.battery) facts.battery = parsed.battery;
    }
  }

  const processInfoText = runProbe('osascript process info', HOST_FACTS_PROBE_COMMANDS.processInfo);
  if (processInfoText !== null) {
    const parsed = parseProcessInfoOutput(processInfoText);
    if (parsed === null) addLimitation('osascript process info output was not recognized');
    else {
      if (parsed.thermal !== undefined) facts.thermal = parsed.thermal;
      if (parsed.lowPowerMode !== undefined && facts.power) {
        facts.power = { ...facts.power, lowPowerMode: parsed.lowPowerMode };
      }
    }
  }

  const sysctlText = runProbe('sysctl host facts', HOST_FACTS_PROBE_COMMANDS.sysctl);
  if (sysctlText !== null) {
    const parsed = parseSysctlHostOutput(sysctlText);
    if (parsed === null) addLimitation('sysctl host facts output was not recognized');
    else Object.assign(facts, parsed);
  }

  const disk = readDiskFacts(statfs, diskPath);
  if (disk.error) addLimitation(`disk capacity unavailable (${disk.error})`);
  else {
    facts.diskFreeBytes = disk.diskFreeBytes;
    facts.diskTotalBytes = disk.diskTotalBytes;
  }

  return { platform, sampledAt, ...facts, limitations };
}

function extractSnapshotFacts(probe) {
  // Everything except the probe metadata is a flat snapshot field.
  const facts = {};
  const metadata = new Set(['platform', 'sampledAt', 'limitations']);
  for (const [key, value] of Object.entries(probe)) {
    if (!metadata.has(key) && value !== undefined && value !== null) facts[key] = value;
  }
  return facts;
}

/**
 * Create the synchronous host-facts provider consumed by
 * resourceSchedulerAdapter's `facts` option (and compatible with the
 * previous inline hostResourceFacts({ sample }) function in app.js):
 *
 *   const hostResourceFacts = createHostResourceFacts();
 *   createResourceSchedulerProfile({ facts: hostResourceFacts, ... });
 *
 * Semantics:
 *  - Sample-supplied host facts are forwarded unchanged (power/battery/
 *    thermal) together with compilation/loadedModels. If a sample already
 *    carries ANY host fact (power, battery or thermal) it is treated as an
 *    injected/authoritative sample and NO OS probe runs — this preserves the
 *    existing app test seam and partial injected facts stay partial (fail-safe).
 *  - Otherwise, on macOS only, the probe runs and its confirmed snapshot
 *    fields are returned; probed cpu/memory/swap/disk fields supersede the
 *    sampleResources() heuristic values because they come from the real
 *    kernel/statfs reads.
 *  - The probe result is cached for `ttlMs` (default 5000 ms; 0 disables).
 *  - Never throws; probe failures leave facts missing (evaluator fails safe).
 */
export function createHostResourceFacts(options = {}) {
  const opts = isRecord(options) ? options : {};
  const ttlMs = nonNegativeFinite(
    opts.ttlMs !== undefined ? opts.ttlMs : opts.cacheTtlMs,
    HOST_FACTS_DEFAULT_TTL_MS,
  );
  const clock = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const platform = typeof opts.platform === 'string' ? opts.platform : process.platform;
  const probeOptions = {};
  for (const key of ['runner', 'timeoutMs', 'totalTimeoutMs', 'maxBuffer', 'diskPath', 'statfs', 'platform']) {
    if (opts[key] !== undefined) probeOptions[key] = opts[key];
  }

  let cache = null; // { facts, at }

  return function hostResourceFacts(context = {}) {
    const ctx = isRecord(context) ? context : {};
    const sample = isRecord(ctx.sample) ? ctx.sample : null;
    const facts = {};

    if (sample) {
      if (isRecord(sample.power)) facts.power = sample.power;
      if (isRecord(sample.battery)) facts.battery = sample.battery;
      if (typeof sample.thermal === 'string' || isRecord(sample.thermal)) facts.thermal = sample.thermal;
      if (isRecord(sample.compilation)) facts.compilation = sample.compilation;
      if (Array.isArray(sample.loadedModels)) facts.loadedModels = sample.loadedModels;
    }

    const sampleHasHostFacts = Boolean(sample) && (
      isRecord(sample.power)
      || isRecord(sample.battery)
      || typeof sample.thermal === 'string'
      || isRecord(sample.thermal)
    );
    if (sampleHasHostFacts) return facts;
    if (platform !== 'darwin') return facts;

    let nowMs = typeof ctx.now === 'number' && Number.isFinite(ctx.now) ? ctx.now : null;
    if (nowMs === null) {
      try {
        const raw = clock();
        nowMs = typeof raw === 'number' && Number.isFinite(raw) ? raw : Date.now();
      } catch {
        nowMs = Date.now();
      }
    }

    const fresh = cache !== null && ttlMs > 0 && nowMs >= cache.at && nowMs - cache.at < ttlMs;
    if (!fresh) {
      let probe;
      try {
        probe = probeHostResourceFacts({
          ...probeOptions,
          platform,
          now: () => nowMs,
        });
      } catch {
        probe = { limitations: ['host facts probe failed'], platform };
      }
      cache = { facts: extractSnapshotFacts(probe), at: nowMs };
    }

    // Probe fields override the sample's cpu/memory/swap/disk heuristics when
    // the probe actually ran; injected host-fact samples never reach here.
    return { ...facts, ...cache.facts };
  };
}
