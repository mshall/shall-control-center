// Machine resource sampling and pure concurrency recommendations.
//
// This module is deliberately standalone: it does not import the scheduler and
// nothing in the runtime calls it yet. sampleResources() performs bounded,
// read-only probes; recommendConcurrency() is pure and works only from the
// supplied sample. No model file sizes are treated as runtime memory.

import { execFileSync } from 'node:child_process';
import { statfsSync } from 'node:fs';
import os from 'node:os';

export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;

const COMMAND_TIMEOUT_MS = 1500;
const COMMAND_MAX_BUFFER = 64 * 1024;

// Profile caps are deliberately modest. A CPU share below 100% leaves room for
// the UI, databases, and the operating system rather than consuming every core.
export const RESOURCE_PROFILES = Object.freeze({
  quiet: Object.freeze({ maxConcurrency: 1, cpuShare: 0.25 }),
  balanced: Object.freeze({ maxConcurrency: 2, cpuShare: 0.5 }),
  performance: Object.freeze({ maxConcurrency: 4, cpuShare: 0.75 }),
  maximum_throughput: Object.freeze({ maxConcurrency: 8, cpuShare: 1 }),
  custom: Object.freeze({ maxConcurrency: null, cpuShare: 0.5 }),
});

export const RESOURCE_POLICY_DEFAULTS = Object.freeze({
  memoryReserveBytes: 16 * GIB,
  memoryPerRunBytes: 4 * GIB,
  memoryPerActiveModelBytes: 8 * GIB,
  minDiskFreeBytes: 10 * GIB,
  minDiskFreePercent: 10,
  maxSwapUsedPercent: 85,
  maxSwapGrowthBytes: 512 * MIB,
});

export const MEMORY_PRESSURE_THRESHOLDS = Object.freeze({
  warningFreePercent: 25,
  criticalFreePercent: 10,
});

const PRESSURE_RANK = Object.freeze({ normal: 0, warning: 1, critical: 2 });

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeFinite(value) {
  return isFiniteNumber(value) && value >= 0;
}

function isPositiveFinite(value) {
  return isFiniteNumber(value) && value > 0;
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function describeError(error) {
  let text;
  if (error && typeof error === 'object') {
    const code = typeof error.code === 'string' ? error.code : null;
    const raw = typeof error.message === 'string' ? error.message : String(error);
    const message = raw.split(/\r?\n/, 1)[0];
    text = code && !message.includes(code) ? `${code}: ${message}` : message;
  } else {
    text = String(error);
  }
  return text.slice(0, 240) || 'unknown error';
}

function bytesLabel(bytes) {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

/** Return the policy pressure band for a system-reported free-memory percentage. */
export function memoryPressureLevelForFreePercent(freePercent) {
  if (!isFiniteNumber(freePercent)) return null;
  const percent = clamp(freePercent, 0, 100);
  if (percent < MEMORY_PRESSURE_THRESHOLDS.criticalFreePercent) return 'critical';
  if (percent < MEMORY_PRESSURE_THRESHOLDS.warningFreePercent) return 'warning';
  return 'normal';
}

/** Parse `memory_pressure -Q` output. Unknown or unparseable output returns null. */
export function parseMemoryPressure(text) {
  if (typeof text !== 'string') return null;
  const percentMatch = text.match(/System-wide memory free percentage:\s*([0-9]+(?:\.[0-9]+)?)\s*%/i);
  let freePercent = percentMatch ? Number(percentMatch[1]) : null;
  if (freePercent !== null && (!isFiniteNumber(freePercent) || freePercent < 0 || freePercent > 100)) {
    freePercent = null;
  }

  const statusMatch = text.match(/(?:Memory pressure status|System-wide memory pressure status)\s*:\s*(normal|warning|critical|high)\b/i);
  let level = statusMatch ? statusMatch[1].toLowerCase() : null;
  if (level === 'high') level = 'warning';

  const fromPercent = memoryPressureLevelForFreePercent(freePercent);
  if (fromPercent && (!level || PRESSURE_RANK[fromPercent] > PRESSURE_RANK[level])) {
    level = fromPercent;
  }
  if (!level) return null;
  return { freePercent, level, source: 'memory_pressure' };
}

/**
 * Parse `vm_stat`. The reclaimable estimate is free + inactive + speculative
 * pages and is intentionally named as an estimate, not as measured free RAM.
 */
export function parseVMStat(text) {
  if (typeof text !== 'string') return null;
  const header = text.match(/page size of\s+([0-9]+)\s+bytes/i);
  if (!header) return null;
  const pageSizeBytes = Number(header[1]);
  if (!isPositiveFinite(pageSizeBytes)) return null;

  const pages = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*"?([^":]+?)"?:\s+([0-9]+)\.?\s*$/);
    if (match && !pages.has(match[1].trim())) pages.set(match[1].trim(), Number(match[2]));
  }
  const pageCount = (name) => {
    const value = pages.get(name);
    return isNonNegativeFinite(value) ? value : null;
  };
  const freePages = pageCount('Pages free');
  const inactivePages = pageCount('Pages inactive');
  const speculativePages = pageCount('Pages speculative');
  if (freePages === null || inactivePages === null || speculativePages === null) return null;

  const toBytes = (count) => count * pageSizeBytes;
  const result = {
    pageSizeBytes,
    freeBytes: toBytes(freePages),
    inactiveBytes: toBytes(inactivePages),
    speculativeBytes: toBytes(speculativePages),
    reclaimableBytes: toBytes(freePages + inactivePages + speculativePages),
  };
  return Object.values(result).every(isNonNegativeFinite) ? result : null;
}

/**
 * Estimate a pressure band from vm_stat when memory_pressure is unavailable.
 * The result keeps its source visible so callers do not mistake it for an OS
 * pressure verdict. totalMemoryBytes is required to compute a percentage.
 */
export function memoryPressureFromVMStat(vmStatText, totalMemoryBytes) {
  if (!isPositiveFinite(totalMemoryBytes)) return null;
  const vmStat = parseVMStat(vmStatText);
  if (!vmStat) return null;
  const freePercent = clamp((Math.min(vmStat.reclaimableBytes, totalMemoryBytes) / totalMemoryBytes) * 100, 0, 100);
  return {
    freePercent: Math.round(freePercent * 100) / 100,
    level: memoryPressureLevelForFreePercent(freePercent),
    source: 'vm_stat',
  };
}

function parseNamedSize(text, name) {
  const match = text.match(new RegExp(`\\b${name}\\s*=\\s*([0-9]+(?:\\.[0-9]+)?)\\s*([KMGTP]?)i?B?`, 'i'));
  if (!match) return null;
  const amount = Number(match[1]);
  if (!isNonNegativeFinite(amount)) return null;
  const factors = {
    '': 1,
    K: 1024,
    M: 1024 ** 2,
    G: 1024 ** 3,
    T: 1024 ** 4,
    P: 1024 ** 5,
  };
  const unit = match[2].toUpperCase();
  const bytes = amount * factors[unit];
  return isNonNegativeFinite(bytes) ? bytes : null;
}

/** Parse `sysctl vm.swapusage` output. Unknown or unparseable output returns null. */
export function parseSwapUsage(text) {
  if (typeof text !== 'string') return null;
  const totalBytes = parseNamedSize(text, 'total');
  const usedBytes = parseNamedSize(text, 'used');
  if (totalBytes === null || usedBytes === null) return null;
  const freeBytes = parseNamedSize(text, 'free');
  return { totalBytes, usedBytes, freeBytes };
}

function runTelemetryCommand(exec, file, args) {
  try {
    const output = exec(file, args, {
      encoding: 'utf8',
      timeout: COMMAND_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: COMMAND_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (typeof output === 'string') return { text: output, error: null };
    if (Buffer.isBuffer(output)) return { text: output.toString('utf8'), error: null };
    return { text: null, error: 'unexpected non-text output' };
  } catch (error) {
    return { text: null, error: describeError(error) };
  }
}

/**
 * Sample local machine resources without a shell, elevation, or mutations.
 * Any failed probe degrades its field to null and records a limitation.
 * This function never throws for probe failures.
 *
 * Optional test/consumer hooks: statfs(path) and memoryUsage().
 * previousSwapUsedBytes, or previous.swapUsedBytes, enables a growth delta.
 */
export function sampleResources(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const exec = typeof opts.exec === 'function' ? opts.exec : execFileSync;
  const osInfo = opts.osInfo && typeof opts.osInfo === 'object' ? opts.osInfo : os;
  const statfs = typeof opts.statfs === 'function' ? opts.statfs : statfsSync;
  const memoryUsage = typeof opts.memoryUsage === 'function' ? opts.memoryUsage : () => process.memoryUsage();
  const limitations = [];

  const addLimitation = (message) => {
    if (typeof message === 'string' && message && !limitations.includes(message)) limitations.push(message);
  };

  let sampledAt = null;
  try {
    const timestamp = now();
    const date = timestamp instanceof Date ? new Date(timestamp.getTime()) : new Date(timestamp);
    if (Number.isNaN(date.getTime())) throw new Error('now() returned an invalid timestamp');
    sampledAt = date.toISOString();
  } catch (error) {
    addLimitation(`sample time unavailable (${describeError(error)})`);
  }

  let cpuCount = null;
  try {
    const cpus = typeof osInfo.cpus === 'function' ? osInfo.cpus() : null;
    if (Array.isArray(cpus) && cpus.length > 0) cpuCount = cpus.length;
    else addLimitation('CPU count unavailable (osInfo.cpus() returned no CPUs)');
  } catch (error) {
    addLimitation(`CPU count unavailable (${describeError(error)})`);
  }

  let loadAverage1m = null;
  try {
    const loads = typeof osInfo.loadavg === 'function' ? osInfo.loadavg() : null;
    if (Array.isArray(loads) && isNonNegativeFinite(loads[0])) loadAverage1m = loads[0];
    else addLimitation('load average unavailable (osInfo.loadavg() returned no 1m value)');
  } catch (error) {
    addLimitation(`load average unavailable (${describeError(error)})`);
  }

  const readOsSize = (method, label) => {
    try {
      const value = typeof osInfo[method] === 'function' ? osInfo[method]() : null;
      if (isNonNegativeFinite(value)) return value;
      addLimitation(`${label} unavailable (osInfo.${method}() returned an invalid value)`);
    } catch (error) {
      addLimitation(`${label} unavailable (${describeError(error)})`);
    }
    return null;
  };
  const totalMemoryBytes = readOsSize('totalmem', 'total memory');
  const freeMemoryBytes = readOsSize('freemem', 'free memory');

  let uptimeSeconds = null;
  try {
    const value = typeof osInfo.uptime === 'function' ? osInfo.uptime() : null;
    if (isNonNegativeFinite(value)) uptimeSeconds = value;
    else addLimitation('uptime unavailable (osInfo.uptime() returned an invalid value)');
  } catch (error) {
    addLimitation(`uptime unavailable (${describeError(error)})`);
  }

  let processRssBytes = null;
  try {
    const usage = memoryUsage();
    if (usage && isNonNegativeFinite(usage.rss)) processRssBytes = usage.rss;
    else addLimitation('process RSS unavailable (memoryUsage() returned no rss value)');
  } catch (error) {
    addLimitation(`process RSS unavailable (${describeError(error)})`);
  }

  let diskFreeBytes = null;
  let diskTotalBytes = null;
  try {
    const diskPath = typeof opts.diskPath === 'string' && opts.diskPath ? opts.diskPath : process.cwd();
    const stats = statfs(diskPath);
    const blockSize = Number(stats?.bsize);
    const totalBlocks = Number(stats?.blocks);
    const freeBlocks = Number(stats?.bavail ?? stats?.bfree);
    const total = totalBlocks * blockSize;
    const free = freeBlocks * blockSize;
    if (isPositiveFinite(blockSize) && isNonNegativeFinite(totalBlocks)
        && isNonNegativeFinite(freeBlocks) && isNonNegativeFinite(total) && isNonNegativeFinite(free)) {
      diskTotalBytes = total;
      diskFreeBytes = free;
    } else {
      addLimitation('disk capacity unavailable (statfs returned invalid block counts)');
    }
  } catch (error) {
    addLimitation(`disk capacity unavailable (${describeError(error)})`);
  }

  let platform = null;
  try {
    platform = typeof osInfo.platform === 'function' ? osInfo.platform() : osInfo.platform;
    if (typeof platform !== 'string' || !platform) {
      platform = null;
      addLimitation('platform unavailable (osInfo.platform returned no value)');
    }
  } catch (error) {
    addLimitation(`platform unavailable (${describeError(error)})`);
  }

  let memoryPressure = null;
  let memoryPressureReason = null;
  let availableMemoryBytes = null;
  let swapUsedBytes = null;
  let swapTotalBytes = null;
  let swapGrowthBytes = null;
  let swapReason = null;

  if (platform === 'darwin') {
    const pressureErrors = [];

    const pressureResult = runTelemetryCommand(exec, '/usr/bin/memory_pressure', ['-Q']);
    if (pressureResult.text !== null) {
      const parsed = parseMemoryPressure(pressureResult.text);
      if (parsed) memoryPressure = parsed;
      else pressureErrors.push('memory_pressure output was not recognized');
    } else {
      pressureErrors.push(`memory_pressure failed (${pressureResult.error})`);
    }

    let vmStat = null;
    let vmStatError = null;
    const vmStatResult = runTelemetryCommand(exec, '/usr/bin/vm_stat', []);
    if (vmStatResult.text !== null) {
      vmStat = parseVMStat(vmStatResult.text);
      if (!vmStat) vmStatError = 'vm_stat output was not recognized';
    } else {
      vmStatError = `vm_stat failed (${vmStatResult.error})`;
    }
    if (vmStat) {
      availableMemoryBytes = isPositiveFinite(totalMemoryBytes)
        ? Math.min(totalMemoryBytes, vmStat.reclaimableBytes)
        : vmStat.reclaimableBytes;
    }

    if (!memoryPressure && vmStat && isPositiveFinite(totalMemoryBytes)) {
      memoryPressure = memoryPressureFromVMStat(vmStatResult.text, totalMemoryBytes);
    }

    if (memoryPressure) {
      if (memoryPressure.source === 'vm_stat') {
        memoryPressureReason = pressureErrors.join('; ') || 'memory_pressure output was unavailable';
        addLimitation(`memory pressure estimated from vm_stat (${memoryPressureReason})`);
      }
    } else {
      const reasons = [...pressureErrors];
      if (!vmStat && vmStatError) reasons.push(vmStatError);
      else if (vmStat && !isPositiveFinite(totalMemoryBytes)) {
        reasons.push('total memory unavailable for vm_stat estimate');
      }
      memoryPressureReason = reasons.join('; ') || 'memory pressure unavailable';
      addLimitation(`memory pressure unavailable: ${memoryPressureReason}`);
    }
    if (!vmStat) addLimitation(`available memory estimate unavailable: ${vmStatError || 'vm_stat failed'}`);

    const swapResult = runTelemetryCommand(exec, '/usr/sbin/sysctl', ['vm.swapusage']);
    if (swapResult.text !== null) {
      const parsedSwap = parseSwapUsage(swapResult.text);
      if (parsedSwap) {
        swapUsedBytes = parsedSwap.usedBytes;
        swapTotalBytes = parsedSwap.totalBytes;
        const previous = isNonNegativeFinite(opts.previousSwapUsedBytes)
          ? opts.previousSwapUsedBytes
          : (isNonNegativeFinite(opts.previous?.swapUsedBytes) ? opts.previous.swapUsedBytes : null);
        if (previous !== null) swapGrowthBytes = swapUsedBytes - previous;
      } else {
        swapReason = 'sysctl vm.swapusage output was not recognized';
      }
    } else {
      swapReason = `sysctl vm.swapusage failed (${swapResult.error})`;
    }
    if (swapReason) addLimitation(`swap usage unavailable: ${swapReason}`);
  } else {
    const platformLabel = platform ?? 'unknown';
    memoryPressureReason = `memory pressure sampling is unsupported on platform ${platformLabel} (macOS only)`;
    swapReason = `swap usage sampling is unsupported on platform ${platformLabel} (macOS only)`;
    addLimitation(`memory pressure unavailable: ${memoryPressureReason}`);
    addLimitation(`swap usage unavailable: ${swapReason}`);
  }

  const thermal = null;
  const thermalReason = 'thermal state is not sampled by this module; a verified platform probe is required';
  addLimitation(`thermal state unavailable: ${thermalReason}`);

  return {
    sampledAt,
    cpuCount,
    loadAverage1m,
    totalMemoryBytes,
    freeMemoryBytes,
    availableMemoryBytes,
    memoryPressure,
    memoryPressureReason,
    swapUsedBytes,
    swapTotalBytes,
    swapGrowthBytes,
    swapReason,
    diskFreeBytes,
    diskTotalBytes,
    processRssBytes,
    uptimeSeconds,
    thermal,
    thermalReason,
    limitations,
  };
}

function readByteLimit(rawLimits, key, fallback, risks, { allowZero = true } = {}) {
  const value = rawLimits[key];
  if (value === undefined) return fallback;
  const valid = allowZero ? isNonNegativeFinite(value) : isPositiveFinite(value);
  if (valid) return value;
  risks.push(`limits.${key} is invalid; using the conservative default ${bytesLabel(fallback)}.`);
  return fallback;
}

function readPercentLimit(rawLimits, key, fallback, risks, { allowZero = true } = {}) {
  const value = rawLimits[key];
  if (value === undefined) return fallback;
  const valid = isFiniteNumber(value) && value <= 100 && (allowZero ? value >= 0 : value > 0);
  if (valid) return value;
  risks.push(`limits.${key} is invalid; using the conservative default ${fallback}%.`);
  return fallback;
}

/**
 * Return a safe maximum concurrency for the supplied resource sample.
 *
 * The result is a ceiling, not an automatic ramp: currentConcurrency is only
 * compared for the explanation. Unknown required safety signals hold the
 * recommendation at 1; limits.max (or limits.maxConcurrency) is a hard ceiling
 * that may be 0 to mean "do not start new work".
 */
export function recommendConcurrency(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const resources = opts.resources && typeof opts.resources === 'object' ? opts.resources : {};
  const rawLimits = opts.limits && typeof opts.limits === 'object' ? opts.limits : {};
  const reason = [];
  const risks = [];

  let profile = 'balanced';
  if (opts.profile !== undefined) {
    profile = typeof opts.profile === 'string' ? opts.profile.trim().toLowerCase() : '';
  }
  if (!Object.hasOwn(RESOURCE_PROFILES, profile)) {
    risks.push(`Unknown profile ${String(opts.profile)}; using quiet.`);
    profile = 'quiet';
  }

  const memoryReserveBytes = readByteLimit(rawLimits, 'memoryReserveBytes', RESOURCE_POLICY_DEFAULTS.memoryReserveBytes, risks);
  const memoryPerRunBytes = readByteLimit(rawLimits, 'memoryPerRunBytes', RESOURCE_POLICY_DEFAULTS.memoryPerRunBytes, risks, { allowZero: false });
  const memoryPerActiveModelBytes = readByteLimit(rawLimits, 'memoryPerActiveModelBytes', RESOURCE_POLICY_DEFAULTS.memoryPerActiveModelBytes, risks);
  const minDiskFreeBytes = readByteLimit(rawLimits, 'minDiskFreeBytes', RESOURCE_POLICY_DEFAULTS.minDiskFreeBytes, risks);
  const minDiskFreePercent = readPercentLimit(rawLimits, 'minDiskFreePercent', RESOURCE_POLICY_DEFAULTS.minDiskFreePercent, risks);
  const maxSwapUsedPercent = readPercentLimit(rawLimits, 'maxSwapUsedPercent', RESOURCE_POLICY_DEFAULTS.maxSwapUsedPercent, risks);
  const maxSwapGrowthBytes = readByteLimit(rawLimits, 'maxSwapGrowthBytes', RESOURCE_POLICY_DEFAULTS.maxSwapGrowthBytes, risks);

  let profileCap;
  let cpuShare;
  if (profile === 'custom') {
    const customCap = rawLimits.customMaxConcurrency;
    if (customCap === undefined) {
      if (isNonNegativeInteger(rawLimits.max)) {
        profileCap = rawLimits.max;
      } else if (isNonNegativeInteger(rawLimits.maxConcurrency)) {
        profileCap = rawLimits.maxConcurrency;
      } else {
        profileCap = 1;
        risks.push('custom profile has no valid customMaxConcurrency or max; using 1.');
      }
    } else if (isNonNegativeInteger(customCap)) {
      profileCap = customCap;
    } else {
      profileCap = 1;
      risks.push('limits.customMaxConcurrency is invalid; using 1.');
    }
    cpuShare = rawLimits.cpuShare;
    if (!isFiniteNumber(cpuShare) || cpuShare <= 0 || cpuShare > 1) {
      if (cpuShare !== undefined) risks.push('limits.cpuShare must be in (0, 1]; using 0.5.');
      cpuShare = RESOURCE_PROFILES.custom.cpuShare;
    }
  } else {
    profileCap = RESOURCE_PROFILES[profile].maxConcurrency;
    cpuShare = RESOURCE_PROFILES[profile].cpuShare;
  }

  let hardMax = Infinity;
  for (const key of ['max', 'maxConcurrency']) {
    const value = rawLimits[key];
    if (value === undefined) continue;
    if (isNonNegativeInteger(value)) {
      hardMax = Math.min(hardMax, value);
    } else {
      hardMax = Math.min(hardMax, 1);
      risks.push(`limits.${key} is invalid; holding concurrency at 1.`);
    }
  }

  let activeLocalModels = opts.activeLocalModels === undefined ? 0 : opts.activeLocalModels;
  if (!isNonNegativeInteger(activeLocalModels)) {
    risks.push('activeLocalModels is unknown or invalid; holding concurrency at 1.');
    activeLocalModels = null;
  }

  let cap = profileCap;
  const capAt = (limit, why) => {
    const next = Math.min(cap, limit);
    if (next < cap) {
      cap = next;
      reason.push(why(cap));
    }
    return cap;
  };

  reason.push(`Profile ${profile} caps concurrency at ${profileCap}.`);
  if (activeLocalModels === null) {
    capAt(1, () => 'Active local model count unknown: holding at 1.');
  }

  const cpuCount = resources.cpuCount;
  const loadAverage1m = resources.loadAverage1m;
  if (!isPositiveInteger(cpuCount)) {
    risks.push('CPU count is unknown or invalid; holding concurrency at 1.');
    capAt(1, () => 'CPU count unknown: holding at 1.');
  } else if (!isNonNegativeFinite(loadAverage1m)) {
    risks.push('Load average (1m) is unknown or invalid; holding concurrency at 1.');
    capAt(1, () => 'Load average unknown: holding at 1.');
  } else if (activeLocalModels !== null) {
    // Each active local model reserves one CPU-equivalent, independent of its
    // on-disk file size. This is a planning rule, not a measurement.
    const cpuHeadroom = cpuCount * cpuShare - loadAverage1m - activeLocalModels;
    const cpuCap = cpuHeadroom >= 1 ? Math.floor(cpuHeadroom) : 1;
    if (cpuHeadroom < 1) {
      risks.push(`CPU headroom is ${cpuHeadroom.toFixed(2)} slots; holding concurrency at 1.`);
    }
    reason.push(`CPU headroom cap: ${cpuCap} (${cpuCount} CPUs x ${Math.round(cpuShare * 100)}% share, load ${loadAverage1m}, ${activeLocalModels} active local model(s)).`);
    capAt(cpuCap, () => `CPU cap: ${cap}.`);
  }

  const totalMemoryBytes = isPositiveFinite(resources.totalMemoryBytes) ? resources.totalMemoryBytes : null;
  let availableMemoryBytes = isNonNegativeFinite(resources.availableMemoryBytes) ? resources.availableMemoryBytes : null;
  let availabilityLabel = 'available';
  if (availableMemoryBytes === null && isNonNegativeFinite(resources.freeMemoryBytes)) {
    availableMemoryBytes = resources.freeMemoryBytes;
    availabilityLabel = 'free';
    risks.push('Available memory estimate is missing; using raw free memory for the reserve calculation.');
  }

  if (totalMemoryBytes === null) {
    risks.push('Total memory is unknown or invalid; holding concurrency at 1.');
    capAt(1, () => 'Total memory unknown: holding at 1.');
  } else if (availableMemoryBytes === null) {
    risks.push('Available/free memory is unknown or invalid; holding concurrency at 1.');
    capAt(1, () => 'Available memory unknown: holding at 1.');
  } else {
    const effectiveAvailable = Math.min(availableMemoryBytes, totalMemoryBytes);
    const activeModelReserve = (activeLocalModels ?? 0) * memoryPerActiveModelBytes;
    const memoryHeadroom = effectiveAvailable - memoryReserveBytes - activeModelReserve;
    const memoryCap = memoryHeadroom >= memoryPerRunBytes ? Math.floor(memoryHeadroom / memoryPerRunBytes) : 1;
    if (memoryHeadroom < memoryPerRunBytes) {
      risks.push(`Memory headroom after reserves is ${bytesLabel(Math.max(0, memoryHeadroom))}; that is below one ${bytesLabel(memoryPerRunBytes)} planning run. Holding concurrency at 1.`);
    }
    reason.push(`Memory cap: ${memoryCap} (${bytesLabel(effectiveAvailable)} ${availabilityLabel} - ${bytesLabel(memoryReserveBytes)} reserve - ${bytesLabel(activeModelReserve)} active-model reserve, at ${bytesLabel(memoryPerRunBytes)} per run).`);
    capAt(memoryCap, () => `Memory reserve cap: ${cap}.`);
  }

  const pressure = resources.memoryPressure;
  if (!pressure || typeof pressure !== 'object') {
    risks.push('Memory pressure is unknown or unavailable; holding concurrency at 1.');
    capAt(1, () => 'Memory pressure unknown: holding at 1.');
  } else {
    let level = Object.hasOwn(PRESSURE_RANK, pressure.level) ? pressure.level : null;
    const freePercent = isFiniteNumber(pressure.freePercent) && pressure.freePercent >= 0 && pressure.freePercent <= 100
      ? pressure.freePercent
      : null;
    const derived = memoryPressureLevelForFreePercent(freePercent);
    if (derived && (!level || PRESSURE_RANK[derived] > PRESSURE_RANK[level])) level = derived;

    if (!level) {
      risks.push('Memory pressure has no recognized level or free percentage; holding concurrency at 1.');
      capAt(1, () => 'Memory pressure unknown: holding at 1.');
    } else if (level === 'critical') {
      risks.push('Memory pressure is critical; holding concurrency at 1.');
      capAt(1, () => 'Memory pressure critical: holding at 1.');
    } else if (level === 'warning') {
      risks.push('Memory pressure is warning; reducing the current cap by half.');
      const reduced = Math.max(1, Math.floor(cap / 2));
      if (reduced < cap) {
        cap = reduced;
        reason.push(`Memory pressure warning: cap reduced to ${cap}.`);
      } else {
        reason.push('Memory pressure warning: no reduction below 1.');
      }
    } else {
      reason.push(`Memory pressure normal${freePercent === null ? '' : ` (${freePercent}% free)`}: no reduction.`);
    }
  }

  const swapUsedBytes = isNonNegativeFinite(resources.swapUsedBytes) ? resources.swapUsedBytes : null;
  const swapTotalBytes = isNonNegativeFinite(resources.swapTotalBytes) ? resources.swapTotalBytes : null;
  if (swapUsedBytes === null || swapTotalBytes === null) {
    risks.push('Swap usage is unknown or unavailable; holding concurrency at 1.');
    capAt(1, () => 'Swap usage unknown: holding at 1.');
  } else if (swapTotalBytes === 0) {
    if (swapUsedBytes > 0) {
      risks.push('Swap usage is inconsistent (used bytes exceed a zero total); holding concurrency at 1.');
      capAt(1, () => 'Inconsistent swap usage: holding at 1.');
    } else {
      reason.push('Swap is not configured (0 of 0 bytes used): no reduction.');
    }
  } else {
    const usedPercent = (swapUsedBytes / swapTotalBytes) * 100;
    if (swapUsedBytes > swapTotalBytes || usedPercent >= maxSwapUsedPercent) {
      risks.push(`Swap usage is ${usedPercent.toFixed(1)}% (threshold ${maxSwapUsedPercent}%); holding concurrency at 1.`);
      capAt(1, () => 'High swap usage: holding at 1.');
    } else {
      reason.push(`Swap usage is ${usedPercent.toFixed(1)}% (threshold ${maxSwapUsedPercent}%): no reduction.`);
    }

    const growth = resources.swapGrowthBytes;
    if (growth === undefined || growth === null) {
      risks.push('Swap growth is unknown (no prior reading); the current-usage rule is still applied.');
    } else if (!isFiniteNumber(growth)) {
      risks.push('Swap growth is invalid; holding concurrency at 1.');
      capAt(1, () => 'Swap growth unknown: holding at 1.');
    } else if (growth > maxSwapGrowthBytes) {
      risks.push(`Swap grew by ${bytesLabel(growth)} since the prior sample (threshold ${bytesLabel(maxSwapGrowthBytes)}); holding concurrency at 1.`);
      capAt(1, () => 'Swap growth: holding at 1.');
    } else {
      reason.push(`Swap growth is ${bytesLabel(Math.max(0, growth))} (threshold ${bytesLabel(maxSwapGrowthBytes)}): no reduction.`);
    }
  }

  const diskTotalBytes = isPositiveFinite(resources.diskTotalBytes) ? resources.diskTotalBytes : null;
  const diskFreeBytes = isNonNegativeFinite(resources.diskFreeBytes) ? resources.diskFreeBytes : null;
  if (diskTotalBytes === null || diskFreeBytes === null) {
    risks.push('Disk free/total capacity is unknown or invalid; holding concurrency at 1.');
    capAt(1, () => 'Disk capacity unknown: holding at 1.');
  } else {
    const freePercent = (Math.min(diskFreeBytes, diskTotalBytes) / diskTotalBytes) * 100;
    if (diskFreeBytes < minDiskFreeBytes || freePercent < minDiskFreePercent) {
      risks.push(`Disk free is ${bytesLabel(diskFreeBytes)} (${freePercent.toFixed(1)}%), below the ${bytesLabel(minDiskFreeBytes)} / ${minDiskFreePercent}% threshold; holding concurrency at 1.`);
      capAt(1, () => 'Low disk: holding at 1.');
    } else {
      reason.push(`Disk free is ${bytesLabel(diskFreeBytes)} (${freePercent.toFixed(1)}%), above thresholds: no reduction.`);
    }
  }

  const thermal = resources.thermal;
  const thermalState = typeof thermal === 'string'
    ? thermal
    : (thermal && typeof thermal === 'object' ? thermal.state : null);
  if (thermalState === 'nominal') {
    reason.push('Thermal state nominal: no reduction.');
  } else if (thermalState === 'fair' || thermalState === 'serious' || thermalState === 'critical') {
    risks.push(`Thermal state is ${thermalState}; holding concurrency at 1.`);
    capAt(1, () => `Thermal state ${thermalState}: holding at 1.`);
  } else {
    risks.push('Thermal state is unavailable or unknown; holding concurrency at 1.');
    capAt(1, () => 'Thermal state unavailable: holding at 1.');
  }

  if (hardMax !== Infinity) {
    reason.push(`Hard limit: ${hardMax}.`);
  }
  const concurrency = Math.max(0, Math.min(cap, hardMax));
  if (concurrency !== cap) {
    reason.push(`Hard maximum caps the recommendation at ${hardMax}.`);
  }
  reason.push(`Recommended concurrency ${concurrency} for profile ${profile}.`);

  const current = opts.currentConcurrency === undefined ? 1 : opts.currentConcurrency;
  if (!isNonNegativeInteger(current)) {
    risks.push('currentConcurrency is invalid; it was not compared with the recommendation.');
  } else if (concurrency < current) {
    reason.push(`Reduce concurrency from ${current} to ${concurrency}.`);
  } else if (concurrency > current) {
    reason.push(`Capacity permits an increase from ${current} to ${concurrency}; this is a ceiling, not an automatic ramp.`);
  } else {
    reason.push(`Recommended concurrency matches the current value ${current}.`);
  }

  return { concurrency, reason, risks, profile };
}
