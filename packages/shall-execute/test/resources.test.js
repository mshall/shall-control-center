import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GIB,
  MIB,
  sampleResources,
  recommendConcurrency,
  parseMemoryPressure,
  parseVMStat,
  memoryPressureFromVMStat,
  memoryPressureLevelForFreePercent,
  parseSwapUsage,
} from '../src/resources.js';

const VM_STAT_OUTPUT = [
  'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
  'Pages free:                               1024.',
  'Pages active:                            12000.',
  'Pages inactive:                         120000.',
  'Pages speculative:                        2048.',
  'Pages wired down:                         6000.',
  '"Translation faults":                    1234.',
].join('\n');
const VM_STAT_RECLAIMABLE = (1024 + 120000 + 2048) * 16384;
const MEMORY_PRESSURE_OUTPUT = [
  'The system has 68719476736 (4194304 pages with a page size of 16384).',
  'System-wide memory free percentage: 58%',
  '',
].join('\n');
const SWAP_OUTPUT = 'vm.swapusage: total = 13312.00M  used = 4096.00M  free = 9216.00M  (encrypted)\n';

function healthyResources(overrides = {}) {
  return {
    cpuCount: 8,
    loadAverage1m: 0.25,
    totalMemoryBytes: 64 * GIB,
    freeMemoryBytes: 20 * GIB,
    availableMemoryBytes: 40 * GIB,
    memoryPressure: { level: 'normal', freePercent: 60, source: 'fixture' },
    swapUsedBytes: 1 * GIB,
    swapTotalBytes: 8 * GIB,
    swapGrowthBytes: 0,
    diskFreeBytes: 200 * GIB,
    diskTotalBytes: 1000 * GIB,
    thermal: { state: 'nominal' },
    ...overrides,
  };
}

test('parseMemoryPressure reads memory_pressure -Q and derives policy levels', () => {
  assert.deepEqual(parseMemoryPressure(MEMORY_PRESSURE_OUTPUT), {
    freePercent: 58,
    level: 'normal',
    source: 'memory_pressure',
  });
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 25%').level, 'normal');
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 24.9%').level, 'warning');
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 10%').level, 'warning');
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 9.9%').level, 'critical');
  assert.deepEqual(
    parseMemoryPressure('Memory pressure status: critical\nSystem-wide memory free percentage: 80%'),
    { freePercent: 80, level: 'critical', source: 'memory_pressure' },
  );
  assert.deepEqual(
    parseMemoryPressure('Memory pressure status: normal'),
    { freePercent: null, level: 'normal', source: 'memory_pressure' },
  );
  assert.equal(parseMemoryPressure('System-wide memory free percentage: 150%'), null);
  assert.equal(parseMemoryPressure('unrecognized'), null);
  assert.equal(parseMemoryPressure(null), null);
  assert.equal(memoryPressureLevelForFreePercent(Number.NaN), null);
});

test('parseVMStat reads page size and reclaimable estimate; rejects incomplete data', () => {
  const parsed = parseVMStat(VM_STAT_OUTPUT);
  assert.equal(parsed.pageSizeBytes, 16384);
  assert.equal(parsed.freeBytes, 1024 * 16384);
  assert.equal(parsed.inactiveBytes, 120000 * 16384);
  assert.equal(parsed.speculativeBytes, 2048 * 16384);
  assert.equal(parsed.reclaimableBytes, VM_STAT_RECLAIMABLE);

  assert.equal(parseVMStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10.'), null);
  assert.equal(parseVMStat('Pages free: 10.\nPages inactive: 20.\nPages speculative: 30.'), null);
  assert.equal(parseVMStat(null), null);
});

test('memoryPressureFromVMStat flags its source and needs total memory', () => {
  const total = 8 * GIB;
  const estimated = memoryPressureFromVMStat(VM_STAT_OUTPUT, total);
  const expectedPercent = Math.round(((VM_STAT_RECLAIMABLE / total) * 100) * 100) / 100;
  assert.deepEqual(estimated, {
    freePercent: expectedPercent,
    level: memoryPressureLevelForFreePercent(expectedPercent),
    source: 'vm_stat',
  });
  assert.equal(estimated.level, 'warning');
  assert.equal(memoryPressureFromVMStat(VM_STAT_OUTPUT, 0), null);
  assert.equal(memoryPressureFromVMStat('bad', total), null);
});

test('parseSwapUsage parses sysctl vm.swapusage byte units', () => {
  assert.deepEqual(parseSwapUsage(SWAP_OUTPUT), {
    totalBytes: 13312 * MIB,
    usedBytes: 4096 * MIB,
    freeBytes: 9216 * MIB,
  });
  assert.deepEqual(parseSwapUsage('total = 2G used = 512M free = 1.5G'), {
    totalBytes: 2 * GIB,
    usedBytes: 512 * MIB,
    freeBytes: 1.5 * GIB,
  });
  assert.equal(parseSwapUsage('total = 2G'), null);
  assert.equal(parseSwapUsage('not swap output'), null);
  assert.equal(parseSwapUsage(null), null);
});

test('sampleResources collects the macOS fields with bounded argv-only commands', () => {
  const calls = [];
  const exec = (file, args, options) => {
    calls.push({ file, args, options });
    if (file === '/usr/bin/memory_pressure') return MEMORY_PRESSURE_OUTPUT;
    if (file === '/usr/bin/vm_stat') return VM_STAT_OUTPUT;
    if (file === '/usr/sbin/sysctl') return SWAP_OUTPUT;
    throw new Error(`unexpected executable ${file}`);
  };
  const osInfo = {
    platform: () => 'darwin',
    cpus: () => new Array(10).fill({}),
    loadavg: () => [0.75, 0.5, 0.25],
    totalmem: () => 64 * GIB,
    freemem: () => 2 * GIB,
    uptime: () => 12345.5,
  };
  const statfs = () => ({ bsize: 4096, blocks: 250_000_000, bavail: 50_000_000 });
  const sample = sampleResources({
    now: () => 1_700_000_000_000,
    exec,
    osInfo,
    statfs,
    memoryUsage: () => ({ rss: 123_456_789 }),
    previousSwapUsedBytes: 2 * GIB,
  });

  assert.equal(sample.sampledAt, '2023-11-14T22:13:20.000Z');
  assert.equal(sample.cpuCount, 10);
  assert.equal(sample.loadAverage1m, 0.75);
  assert.equal(sample.totalMemoryBytes, 64 * GIB);
  assert.equal(sample.freeMemoryBytes, 2 * GIB);
  assert.equal(sample.availableMemoryBytes, VM_STAT_RECLAIMABLE);
  assert.deepEqual(sample.memoryPressure, { freePercent: 58, level: 'normal', source: 'memory_pressure' });
  assert.equal(sample.memoryPressureReason, null);
  assert.equal(sample.swapUsedBytes, 4 * GIB);
  assert.equal(sample.swapTotalBytes, 13312 * MIB);
  assert.equal(sample.swapGrowthBytes, 2 * GIB);
  assert.equal(sample.swapReason, null);
  assert.equal(sample.diskFreeBytes, 50_000_000 * 4096);
  assert.equal(sample.diskTotalBytes, 250_000_000 * 4096);
  assert.equal(sample.processRssBytes, 123_456_789);
  assert.equal(sample.uptimeSeconds, 12345.5);
  assert.equal(sample.thermal, null);
  assert.match(sample.thermalReason, /not sampled/);
  assert.deepEqual(sample.limitations.length, 1);
  assert.match(sample.limitations[0], /thermal state unavailable/);

  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => [call.file, call.args]), [
    ['/usr/bin/memory_pressure', ['-Q']],
    ['/usr/bin/vm_stat', []],
    ['/usr/sbin/sysctl', ['vm.swapusage']],
  ]);
  for (const call of calls) {
    assert.equal(call.options.timeout, 1500);
    assert.equal(call.options.encoding, 'utf8');
    assert.equal(call.options.killSignal, 'SIGKILL');
    assert.ok(call.options.maxBuffer > 0);
    assert.equal(call.options.shell, undefined);
  }
});

test('sampleResources degrades every failed probe to null with limitations and never throws', () => {
  const fail = (message) => () => { throw Object.assign(new Error(message), { code: 'ETIMEDOUT' }); };
  const osInfo = {
    platform: () => 'darwin',
    cpus: fail('cpus failed'),
    loadavg: fail('loadavg failed'),
    totalmem: fail('totalmem failed'),
    freemem: fail('freemem failed'),
    uptime: fail('uptime failed'),
  };
  const sample = sampleResources({
    now: () => { throw new Error('clock failed'); },
    osInfo,
    exec: () => { throw Object.assign(new Error('probe timed out'), { code: 'ETIMEDOUT' }); },
    statfs: () => { throw new Error('statfs denied'); },
    memoryUsage: () => { throw new Error('rss failed'); },
  });

  assert.equal(sample.sampledAt, null);
  for (const key of [
    'cpuCount', 'loadAverage1m', 'totalMemoryBytes', 'freeMemoryBytes', 'availableMemoryBytes',
    'memoryPressure', 'swapUsedBytes', 'swapTotalBytes', 'swapGrowthBytes', 'diskFreeBytes',
    'diskTotalBytes', 'processRssBytes', 'uptimeSeconds', 'thermal',
  ]) {
    assert.equal(sample[key], null, key);
  }
  assert.match(sample.memoryPressureReason, /memory_pressure failed \(ETIMEDOUT: probe timed out\)/);
  assert.match(sample.memoryPressureReason, /vm_stat failed/);
  assert.match(sample.swapReason, /sysctl vm.swapusage failed/);
  assert.ok(sample.thermalReason);
  for (const pattern of [
    /sample time unavailable/, /CPU count unavailable/, /load average unavailable/,
    /total memory unavailable/, /free memory unavailable/, /uptime unavailable/,
    /process RSS unavailable/, /disk capacity unavailable/, /memory pressure unavailable/,
    /available memory estimate unavailable/, /swap usage unavailable/, /thermal state unavailable/,
  ]) {
    assert.ok(sample.limitations.some((item) => pattern.test(item)), String(pattern));
  }
});

test('sampleResources falls back to vm_stat pressure and reports the failed primary probe', () => {
  const exec = (file) => {
    if (file === '/usr/bin/memory_pressure') throw new Error('helper not permitted');
    if (file === '/usr/bin/vm_stat') return VM_STAT_OUTPUT;
    if (file === '/usr/sbin/sysctl') return SWAP_OUTPUT;
    throw new Error(`unexpected ${file}`);
  };
  const osInfo = {
    platform: () => 'darwin',
    cpus: () => new Array(4).fill({}),
    loadavg: () => [0.1, 0.2, 0.3],
    totalmem: () => 8 * GIB,
    freemem: () => 1 * GIB,
    uptime: () => 10,
  };
  const sample = sampleResources({
    exec,
    osInfo,
    statfs: () => ({ bsize: 4096, blocks: 1000, bavail: 500 }),
    memoryUsage: () => ({ rss: 42 }),
  });
  assert.equal(sample.memoryPressure.source, 'vm_stat');
  assert.equal(sample.memoryPressure.level, 'warning');
  assert.match(sample.memoryPressureReason, /memory_pressure failed/);
  assert.ok(sample.limitations.some((item) => /memory pressure estimated from vm_stat/.test(item)));
  assert.equal(sample.availableMemoryBytes, VM_STAT_RECLAIMABLE);
  assert.equal(sample.swapGrowthBytes, null);
});

test('sampleResources skips macOS-only commands on other platforms and records why', () => {
  let execCalls = 0;
  const osInfo = {
    platform: () => 'linux',
    cpus: () => new Array(4).fill({}),
    loadavg: () => [0.1, 0.2, 0.3],
    totalmem: () => 16 * GIB,
    freemem: () => 8 * GIB,
    uptime: () => 10,
  };
  const sample = sampleResources({
    exec: () => { execCalls += 1; return ''; },
    osInfo,
    statfs: () => ({ bsize: 4096, blocks: 10_000, bavail: 5_000 }),
    memoryUsage: () => ({ rss: 42 }),
    now: () => 0,
  });
  assert.equal(execCalls, 0);
  assert.equal(sample.memoryPressure, null);
  assert.match(sample.memoryPressureReason, /unsupported on platform linux/);
  assert.equal(sample.swapUsedBytes, null);
  assert.match(sample.swapReason, /unsupported on platform linux/);
  assert.ok(sample.diskFreeBytes > 0);
  assert.equal(sample.sampledAt, '1970-01-01T00:00:00.000Z');
});

test('sampleResources treats malformed probe text as unavailable rather than guessing', () => {
  const sample = sampleResources({
    exec: () => 'garbage output',
    osInfo: {
      platform: () => 'darwin',
      cpus: () => new Array(2).fill({}),
      loadavg: () => [0, 0, 0],
      totalmem: () => 8 * GIB,
      freemem: () => 2 * GIB,
      uptime: () => 1,
    },
    statfs: () => ({ bsize: 4096, blocks: 0, bavail: 0 }),
    memoryUsage: () => ({ rss: 0 }),
  });
  assert.equal(sample.memoryPressure, null);
  assert.match(sample.memoryPressureReason, /not recognized/);
  assert.equal(sample.availableMemoryBytes, null);
  assert.equal(sample.swapUsedBytes, null);
  assert.match(sample.swapReason, /not recognized/);
  assert.equal(sample.diskTotalBytes, 0);
  assert.equal(sample.diskFreeBytes, 0);
  assert.ok(sample.limitations.some((item) => /swap usage unavailable/.test(item)));
});

test('balanced profile on a healthy machine recommends 2 and is deterministic/pure', () => {
  const resources = healthyResources();
  const limits = { max: 8 };
  const resourcesCopy = structuredClone(resources);
  const limitsCopy = structuredClone(limits);
  const first = recommendConcurrency({ resources, limits });
  const second = recommendConcurrency({ resources, limits });
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(first).sort(), ['concurrency', 'profile', 'reason', 'risks']);
  assert.equal(first.concurrency, 2);
  assert.equal(first.profile, 'balanced');
  assert.deepEqual(first.risks, []);
  assert.ok(first.reason.length > 0);
  assert.deepEqual(resources, resourcesCopy);
  assert.deepEqual(limits, limitsCopy);
});

test('profiles choose distinct caps on the same healthy sample', () => {
  const resources = healthyResources();
  const cases = [
    ['quiet', undefined, 1],
    ['balanced', undefined, 2],
    ['performance', undefined, 4],
    ['maximum_throughput', undefined, 6],
    ['custom', { customMaxConcurrency: 10, cpuShare: 0.75 }, 5],
    [' Performance ', undefined, 4],
  ];
  for (const [profile, limits, expected] of cases) {
    const result = recommendConcurrency({ resources, profile, limits });
    assert.equal(result.concurrency, expected, profile);
  }
  assert.equal(recommendConcurrency({ resources, profile: ' Performance ' }).profile, 'performance');
  const custom = recommendConcurrency({ resources, profile: 'custom', limits: { customMaxConcurrency: 10, cpuShare: 0.75 } });
  assert.equal(custom.profile, 'custom');
  assert.ok(custom.reason.some((item) => /CPU headroom cap: 5/.test(item)));
});

test('limits.max, limits.maxConcurrency, and profile caps are never exceeded', () => {
  const resources = healthyResources();
  assert.equal(recommendConcurrency({ resources, profile: 'performance', limits: { max: 3 } }).concurrency, 3);
  assert.equal(recommendConcurrency({ resources, profile: 'maximum_throughput', limits: { max: 2 } }).concurrency, 2);
  assert.equal(recommendConcurrency({ resources, profile: 'quiet', limits: { max: 9 } }).concurrency, 1);
  assert.equal(recommendConcurrency({ resources, profile: 'performance', limits: { max: 0 } }).concurrency, 0);
  assert.equal(recommendConcurrency({ resources, profile: 'performance', limits: { maxConcurrency: 2 } }).concurrency, 2);
  assert.equal(recommendConcurrency({ resources, profile: 'performance', limits: { max: 3, maxConcurrency: 4 } }).concurrency, 3);
  assert.equal(recommendConcurrency({ resources, profile: 'custom', limits: { customMaxConcurrency: 9, max: 4, cpuShare: 0.75 } }).concurrency, 4);

  const capped = recommendConcurrency({ resources, profile: 'performance', limits: { max: 3 } });
  assert.ok(capped.reason.some((item) => /Hard maximum caps/.test(item)));
  const invalid = recommendConcurrency({ resources, profile: 'performance', limits: { max: -1 } });
  assert.equal(invalid.concurrency, 1);
  assert.ok(invalid.risks.some((item) => /limits\.max is invalid/.test(item)));
});

test('low available memory, reserve, and per-run assumptions cap concurrency', () => {
  const low = recommendConcurrency({
    resources: healthyResources({ availableMemoryBytes: 18 * GIB }),
    profile: 'performance',
  });
  assert.equal(low.concurrency, 1);
  assert.ok(low.risks.some((item) => /Memory headroom after reserves/.test(item)));
  assert.ok(low.reason.some((item) => /Memory reserve cap: 1/.test(item)));

  const fallback = recommendConcurrency({
    resources: healthyResources({ availableMemoryBytes: null, freeMemoryBytes: 17 * GIB }),
    profile: 'performance',
  });
  assert.equal(fallback.concurrency, 1);
  assert.ok(fallback.risks.some((item) => /using raw free memory/.test(item)));

  const configuredReserve = recommendConcurrency({
    resources: healthyResources({ totalMemoryBytes: 32 * GIB, availableMemoryBytes: 24 * GIB }),
    profile: 'balanced',
    limits: { memoryReserveBytes: 20 * GIB },
  });
  assert.equal(configuredReserve.concurrency, 1);
  const defaultReserve = recommendConcurrency({
    resources: healthyResources({ totalMemoryBytes: 32 * GIB, availableMemoryBytes: 24 * GIB }),
    profile: 'balanced',
  });
  assert.equal(defaultReserve.concurrency, 2);

  const largerRuns = recommendConcurrency({
    resources: healthyResources(),
    profile: 'performance',
    limits: { memoryPerRunBytes: 8 * GIB },
  });
  assert.equal(largerRuns.concurrency, 3);
});

test('memory pressure warning halves the cap and critical pressure holds at 1', () => {
  const warning = recommendConcurrency({
    resources: healthyResources({ memoryPressure: { level: 'warning', freePercent: 15 } }),
    profile: 'performance',
  });
  assert.equal(warning.concurrency, 2);
  assert.ok(warning.risks.some((item) => /pressure is warning/.test(item)));

  const warningFromPercent = recommendConcurrency({
    resources: healthyResources({ memoryPressure: { level: 'normal', freePercent: 5 } }),
    profile: 'performance',
  });
  assert.equal(warningFromPercent.concurrency, 1);
  assert.ok(warningFromPercent.risks.some((item) => /critical/.test(item)));

  const critical = recommendConcurrency({
    resources: healthyResources({ memoryPressure: { level: 'critical', freePercent: 60 } }),
    profile: 'performance',
  });
  assert.equal(critical.concurrency, 1);
  assert.ok(critical.risks.some((item) => /critical/.test(item)));
});

test('swap growth, high swap use, and unknown swap all reduce or hold concurrency', () => {
  const growth = recommendConcurrency({
    resources: healthyResources({ swapGrowthBytes: 1 * GIB }),
    profile: 'performance',
  });
  assert.equal(growth.concurrency, 1);
  assert.ok(growth.risks.some((item) => /Swap grew/.test(item)));

  const highUse = recommendConcurrency({
    resources: healthyResources({ swapUsedBytes: 7 * GIB, swapTotalBytes: 8 * GIB }),
    profile: 'performance',
  });
  assert.equal(highUse.concurrency, 1);
  assert.ok(highUse.risks.some((item) => /Swap usage is 87\.5%/.test(item)));

  const missing = recommendConcurrency({
    resources: healthyResources({ swapUsedBytes: null, swapTotalBytes: null }),
    profile: 'performance',
  });
  assert.equal(missing.concurrency, 1);
  assert.ok(missing.risks.some((item) => /Swap usage is unknown/.test(item)));

  const relaxed = recommendConcurrency({
    resources: healthyResources({ swapGrowthBytes: 1 * GIB, swapUsedBytes: 7 * GIB, swapTotalBytes: 8 * GIB }),
    profile: 'performance',
    limits: { maxSwapGrowthBytes: 2 * GIB, maxSwapUsedPercent: 90 },
  });
  assert.equal(relaxed.concurrency, 4);

  const noGrowth = recommendConcurrency({
    resources: healthyResources({ swapGrowthBytes: null }),
    profile: 'performance',
  });
  assert.equal(noGrowth.concurrency, 4);
  assert.ok(noGrowth.risks.some((item) => /Swap growth is unknown/.test(item)));
});

test('low or unknown disk holds concurrency at 1 and thresholds are configurable', () => {
  const lowAbsolute = recommendConcurrency({
    resources: healthyResources({ diskFreeBytes: 5 * GIB, diskTotalBytes: 1000 * GIB }),
    profile: 'performance',
  });
  assert.equal(lowAbsolute.concurrency, 1);
  assert.ok(lowAbsolute.risks.some((item) => /below the/.test(item)));

  const lowPercent = recommendConcurrency({
    resources: healthyResources({ diskFreeBytes: 20 * GIB, diskTotalBytes: 500 * GIB }),
    profile: 'performance',
  });
  assert.equal(lowPercent.concurrency, 1);

  const overridden = recommendConcurrency({
    resources: healthyResources({ diskFreeBytes: 20 * GIB, diskTotalBytes: 500 * GIB }),
    profile: 'performance',
    limits: { minDiskFreeBytes: 4 * GIB, minDiskFreePercent: 2 },
  });
  assert.equal(overridden.concurrency, 4);

  const unknown = recommendConcurrency({
    resources: healthyResources({ diskFreeBytes: null, diskTotalBytes: null }),
    profile: 'performance',
  });
  assert.equal(unknown.concurrency, 1);
  assert.ok(unknown.risks.some((item) => /Disk free\/total capacity is unknown/.test(item)));
});

test('unknown thermal state and non-nominal thermal states reduce concurrency', () => {
  for (const thermal of [null, undefined, 'fair', { state: 'serious' }]) {
    const result = recommendConcurrency({
      resources: healthyResources({ thermal }),
      profile: 'performance',
    });
    assert.equal(result.concurrency, 1, JSON.stringify(thermal));
    assert.ok(result.risks.some((item) => /Thermal state/.test(item)));
  }
  const stringNominal = recommendConcurrency({
    resources: healthyResources({ thermal: 'nominal' }),
    profile: 'performance',
  });
  assert.equal(stringNominal.concurrency, 4);
  assert.ok(stringNominal.reason.some((item) => /Thermal state nominal/.test(item)));
});

test('active local models reserve CPU and memory without using model file sizes', () => {
  const twoModels = recommendConcurrency({
    resources: healthyResources(),
    profile: 'performance',
    activeLocalModels: 2,
  });
  assert.equal(twoModels.concurrency, 2);
  assert.ok(twoModels.reason.some((item) => /2 active local model\(s\)/.test(item)));
  assert.ok(twoModels.reason.some((item) => /16\.0 GiB active-model reserve/.test(item)));

  const cheaperModels = recommendConcurrency({
    resources: healthyResources(),
    profile: 'performance',
    activeLocalModels: 2,
    limits: { memoryPerActiveModelBytes: 4 * GIB },
  });
  assert.equal(cheaperModels.concurrency, 3);

  const unknownCount = recommendConcurrency({
    resources: healthyResources(),
    profile: 'performance',
    activeLocalModels: -1,
  });
  assert.equal(unknownCount.concurrency, 1);
  assert.ok(unknownCount.risks.some((item) => /activeLocalModels/.test(item)));
});

test('CPU load and unknown safety inputs are conservative', () => {
  const loaded = recommendConcurrency({
    resources: healthyResources({ loadAverage1m: 7.9 }),
    profile: 'performance',
  });
  assert.equal(loaded.concurrency, 1);
  assert.ok(loaded.risks.some((item) => /CPU headroom/.test(item)));

  const unknownLoad = recommendConcurrency({
    resources: healthyResources({ loadAverage1m: null }),
    profile: 'performance',
  });
  assert.equal(unknownLoad.concurrency, 1);
  assert.ok(unknownLoad.risks.some((item) => /Load average/.test(item)));

  const smallCpu = recommendConcurrency({
    resources: healthyResources({ cpuCount: 2 }),
    profile: 'balanced',
  });
  assert.equal(smallCpu.concurrency, 1);

  const empty = recommendConcurrency();
  assert.equal(empty.concurrency, 1);
  assert.ok(empty.risks.length >= 5);
  assert.ok(empty.reason.some((item) => /Recommended concurrency 1/.test(item)));

  const malformed = recommendConcurrency({
    resources: { ...healthyResources(), cpuCount: '8', totalMemoryBytes: -1, memoryPressure: 'normal' },
    limits: {
      memoryPerRunBytes: 0,
      memoryReserveBytes: -1,
      minDiskFreePercent: 200,
      maxSwapGrowthBytes: Number.NaN,
    },
  });
  assert.equal(malformed.concurrency, 1);
  assert.ok(malformed.risks.some((item) => /memoryPerRunBytes is invalid/.test(item)));
  assert.ok(malformed.risks.some((item) => /CPU count is unknown or invalid/.test(item)));
});

test('unknown profiles fall back to quiet and output the normalized profile', () => {
  const result = recommendConcurrency({ resources: healthyResources(), profile: 'turbo' });
  assert.equal(result.concurrency, 1);
  assert.equal(result.profile, 'quiet');
  assert.ok(result.risks.some((item) => /Unknown profile turbo/.test(item)));

  const nonString = recommendConcurrency({ resources: healthyResources(), profile: 7 });
  assert.equal(nonString.profile, 'quiet');
  assert.equal(nonString.concurrency, 1);

  const customNoCap = recommendConcurrency({ resources: healthyResources(), profile: 'custom' });
  assert.equal(customNoCap.concurrency, 1);
  assert.ok(customNoCap.risks.some((item) => /custom profile has no valid/.test(item)));
});

test('currentConcurrency is compared but does not silently ramp the recommendation', () => {
  const reduce = recommendConcurrency({
    resources: healthyResources(),
    profile: 'balanced',
    currentConcurrency: 4,
  });
  assert.equal(reduce.concurrency, 2);
  assert.ok(reduce.reason.some((item) => /Reduce concurrency from 4 to 2/.test(item)));

  const increase = recommendConcurrency({
    resources: healthyResources(),
    profile: 'balanced',
    currentConcurrency: 1,
  });
  assert.equal(increase.concurrency, 2);
  assert.ok(increase.reason.some((item) => /Capacity permits an increase from 1 to 2/.test(item)));

  const same = recommendConcurrency({
    resources: healthyResources(),
    profile: 'balanced',
    currentConcurrency: 2,
  });
  assert.equal(same.concurrency, 2);
  assert.ok(same.reason.some((item) => /matches the current value 2/.test(item)));

  const invalid = recommendConcurrency({
    resources: healthyResources(),
    profile: 'balanced',
    currentConcurrency: 'two',
  });
  assert.equal(invalid.concurrency, 2);
  assert.ok(invalid.risks.some((item) => /currentConcurrency is invalid/.test(item)));
});
