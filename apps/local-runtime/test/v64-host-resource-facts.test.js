// V6.4 §O02 — macOS host resource facts probe (bounded, read-only, fail-safe).
//
// Fixtures cover real macOS command output shapes (pmset -g batt, the
// NSProcessInfo JXA JSON, combined sysctl -n output) plus unavailable /
// timeout / malformed outputs. Child processes are always a fake runner:
// these tests NEVER execute the real probes. Only the evidence JSON recorded
// a separate live read-only probe on this Mac.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOST_FACTS_DEFAULT_TTL_MS,
  HOST_FACTS_MAX_BUFFER,
  HOST_FACTS_PROBE_COMMANDS,
  HOST_FACTS_PROBE_TIMEOUT_MS,
  HOST_FACTS_THERMAL_STATES,
  HOST_FACTS_TOTAL_TIMEOUT_MS,
  createHostResourceFacts,
  parsePmsetBatteryOutput,
  parseProcessInfoOutput,
  parseSysctlHostOutput,
  probeHostResourceFacts,
} from '../src/hostResourceFacts.js';
import { evaluateResourceProfile } from '../../../packages/shall-product/src/resourceProfiles.js';
import { createResourceSchedulerProfile } from '../src/resourceSchedulerAdapter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXED_NOW = 1_700_000_000_000; // 2023-11-14T22:13:20.000Z
const FIXED_ISO = new Date(FIXED_NOW).toISOString();
const GIB = 1024 ** 3;

// Real macOS output shapes (synthetic identifiers / values).
const AC_CHARGING = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123456789)\t42%; charging; 0:58 remaining present: true";
const AC_CHARGED = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123456789)\t100%; charged; 0:00 remaining present: true";
const BATTERY_DISCHARGING = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123456789)\t19%; discharging; 2:14 remaining present: true";
const DESKTOP_AC = "Now drawing from 'AC Power'\n";

const processInfo = (thermalState, lowPowerModeEnabled = false) => JSON.stringify({ thermalState, lowPowerModeEnabled });
const SYSCTL_OK = [
  '18',
  '68719476736',
  '{ 8.02 10.98 11.74 }',
  'total = 9216.00M  used = 7693.19M  free = 1522.81M  (encrypted)',
  '1',
].join('\n');

const statfsOk = () => ({ bsize: 4096, blocks: 250_000_000, bavail: 100_000_000, bfree: 100_000_000 });
const EXPECTED_DISK_TOTAL = 250_000_000 * 4096;
const EXPECTED_DISK_FREE = 100_000_000 * 4096;

/** Build a fake tool runner keyed by absolute executable path. */
function fakeTools(overrides = {}) {
  const outputs = {
    '/usr/bin/pmset': AC_CHARGING,
    '/usr/bin/osascript': processInfo(0),
    '/usr/sbin/sysctl': SYSCTL_OK,
    ...overrides,
  };
  const calls = [];
  const runner = (file, args, options) => {
    calls.push({ file, args: [...args], options });
    const output = outputs[file];
    if (output instanceof Error) throw output;
    if (typeof output === 'function') return output(args, options);
    if (output === undefined) throw Object.assign(new Error(`fake tool missing: ${file}`), { code: 'ENOENT' });
    return output;
  };
  return { runner, calls, outputs };
}

function probeWith(overrides = {}, statfs = statfsOk) {
  const tools = fakeTools(overrides);
  const result = probeHostResourceFacts({
    runner: tools.runner,
    statfs,
    platform: 'darwin',
    now: () => FIXED_NOW,
    diskPath: '/fake/disk',
  });
  return { result, ...tools };
}

function failResult(result) {
  const factKeys = Object.keys(result).filter((key) => !['platform', 'sampledAt', 'limitations'].includes(key));
  return factKeys;
}

// ---------------------------------------------------------------------------
// Strict parsers
// ---------------------------------------------------------------------------

test('parsePmsetBatteryOutput: AC charging, charged, and battery discharging outputs', () => {
  const charging = parsePmsetBatteryOutput(AC_CHARGING);
  assert.deepEqual(charging.power, { onAc: true, source: 'ac' });
  assert.deepEqual(charging.battery, { present: true, percent: 42, charging: true });

  const charged = parsePmsetBatteryOutput(AC_CHARGED);
  assert.deepEqual(charged.power, { onAc: true, source: 'ac' });
  assert.deepEqual(charged.battery, { present: true, percent: 100, charging: false });

  const discharging = parsePmsetBatteryOutput(BATTERY_DISCHARGING);
  assert.deepEqual(discharging.power, { onAc: false, source: 'battery' });
  assert.deepEqual(discharging.battery, { present: true, percent: 19, charging: false });
});

test('parsePmsetBatteryOutput: desktop host with no battery row is known present:false; unknown output is null', () => {
  const desktop = parsePmsetBatteryOutput(DESKTOP_AC);
  assert.deepEqual(desktop.power, { onAc: true, source: 'ac' });
  assert.deepEqual(desktop.battery, { present: false });

  const absentRow = parsePmsetBatteryOutput(
    "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t50%; charged; 0:00 remaining present: false",
  );
  assert.deepEqual(absentRow.battery, { present: false });

  assert.equal(parsePmsetBatteryOutput('not pmset output'), null);
  assert.equal(parsePmsetBatteryOutput(''), null);
  assert.equal(parsePmsetBatteryOutput(null), null);
  assert.equal(parsePmsetBatteryOutput(undefined), null);
  // Unknown drawing source with no battery row must not become onAc:true.
  assert.equal(parsePmsetBatteryOutput("Now drawing from 'Solar Power'"), null);
});

test('parsePmsetBatteryOutput: a malformed battery row is omitted (never degraded into present:false)', () => {
  const parsed = parsePmsetBatteryOutput(
    "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t42% charged; 0:00 remaining present: true",
  );
  assert.deepEqual(parsed.power, { onAc: true, source: 'ac' });
  assert.equal('battery' in parsed, false);

  // An unknown state token keeps percent/present but omits the charging flag.
  const unknownState = parsePmsetBatteryOutput(
    "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t77%; calibration; 0:00 remaining present: true",
  );
  assert.deepEqual(unknownState.battery, { present: true, percent: 77 });
  assert.equal('charging' in unknownState.battery, false);
});

test('parseProcessInfoOutput: NSProcessInfo thermal codes map strictly to nominal/fair/serious/critical', () => {
  assert.deepEqual(HOST_FACTS_THERMAL_STATES, ['nominal', 'fair', 'serious', 'critical']);
  for (let code = 0; code < 4; code += 1) {
    const parsed = parseProcessInfoOutput(processInfo(code, false));
    assert.equal(parsed.thermal, HOST_FACTS_THERMAL_STATES[code]);
    assert.equal(parsed.lowPowerMode, false);
  }
  assert.deepEqual(parseProcessInfoOutput(processInfo(1, true)), { thermal: 'fair', lowPowerMode: true });
  assert.deepEqual(parseProcessInfoOutput('{"thermalState":2}'), { thermal: 'serious' });
  assert.deepEqual(parseProcessInfoOutput('{"thermalState":3}'), { thermal: 'critical' });

  // Out-of-range codes are omitted; an unknown value is never mapped to nominal.
  const outOfRange = parseProcessInfoOutput('{"thermalState":4,"lowPowerModeEnabled":true}');
  assert.deepEqual(outOfRange, { lowPowerMode: true });
  assert.equal('thermal' in outOfRange, false);

  assert.equal(parseProcessInfoOutput('{"thermalState":2}').thermal, 'serious');
  assert.equal(parseProcessInfoOutput('{"thermalState":2}').lowPowerMode, undefined);

  for (const bad of ['not json', '', '[]', 'null', '{"thermalState":"2"}', '{"thermalState":2.5}', '{"lowPowerModeEnabled":"true"}', '{}']) {
    assert.equal(parseProcessInfoOutput(bad), null, `expected null for ${bad}`);
  }
  assert.equal(parseProcessInfoOutput(null), null);
});

test('parseSysctlHostOutput: cpuCount, loadAverage, memory size, swap and kernel memory pressure', () => {
  const parsed = parseSysctlHostOutput(SYSCTL_OK);
  assert.equal(parsed.cpuCount, 18);
  assert.equal(parsed.totalMemoryBytes, 68719476736);
  assert.equal(parsed.loadAverage1m, 8.02);
  assert.equal(parsed.swapUsedBytes, 7693.19 * 1024 ** 2);
  assert.equal(parsed.swapTotalBytes, 9216 * 1024 ** 2);
  assert.deepEqual(parsed.memoryPressure, {
    level: 'normal',
    code: 1,
    source: 'kern.memorystatus_vm_pressure_level',
  });

  const withPressure = (code) => parseSysctlHostOutput(SYSCTL_OK.replace(/\n1$/, `\n${code}`));
  assert.equal(withPressure(2).memoryPressure.level, 'warning');
  assert.equal(withPressure(4).memoryPressure.level, 'critical');
  assert.equal('memoryPressure' in withPressure(3), false);
  assert.equal('memoryPressure' in withPressure(0), false);

  // Wrong shape (four lines) or all-invalid values -> null (nothing guessed).
  assert.equal(parseSysctlHostOutput(SYSCTL_OK.split('\n').slice(0, 4).join('\n')), null);
  assert.equal(parseSysctlHostOutput('a\nb\nc\nd\ne'), null);
  assert.equal(parseSysctlHostOutput(''), null);
  assert.equal(parseSysctlHostOutput(null), null);

  // Partially invalid lines drop only the affected field.
  const partial = parseSysctlHostOutput([
    '0',
    '68719476736',
    '8.02 10.98 11.74',
    'total = 9216.00M  used = 7693.19M  free = 1522.81M  (encrypted)',
    '99',
  ].join('\n'));
  assert.ok(partial, 'swap remains a confirmed field');
  assert.equal('cpuCount' in partial, false);
  assert.equal('loadAverage1m' in partial, false);
  assert.equal('memoryPressure' in partial, false);
  assert.equal(partial.swapTotalBytes, 9216 * 1024 ** 2);
});

// ---------------------------------------------------------------------------
// Probe command surface + happy path
// ---------------------------------------------------------------------------

test('probeHostResourceFacts: fixed absolute commands, no shell, bounded options, confirmed facts only', () => {
  for (const key of ['battery', 'processInfo', 'sysctl']) {
    const command = HOST_FACTS_PROBE_COMMANDS[key];
    assert.ok(Object.isFrozen(command), `${key} command frozen`);
    assert.ok(Object.isFrozen(command.args), `${key} args frozen`);
    assert.match(command.file, /^\/usr\/(bin|sbin)\/[a-z]+$/);
  }
  assert.deepEqual([...HOST_FACTS_PROBE_COMMANDS.battery.args], ['-g', 'batt']);
  assert.equal(HOST_FACTS_PROBE_COMMANDS.processInfo.file, '/usr/bin/osascript');
  assert.deepEqual(HOST_FACTS_PROBE_COMMANDS.processInfo.args.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.equal(HOST_FACTS_PROBE_COMMANDS.sysctl.file, '/usr/sbin/sysctl');
  assert.deepEqual(HOST_FACTS_PROBE_COMMANDS.sysctl.args.slice(0, 2), ['-n', 'hw.ncpu']);
  assert.ok(HOST_FACTS_PROBE_COMMANDS.sysctl.args.includes('vm.loadavg'));
  assert.ok(HOST_FACTS_PROBE_COMMANDS.sysctl.args.includes('vm.swapusage'));
  assert.ok(HOST_FACTS_PROBE_COMMANDS.sysctl.args.includes('kern.memorystatus_vm_pressure_level'));

  const { result, calls } = probeWith();
  assert.equal(result.platform, 'darwin');
  assert.equal(result.sampledAt, FIXED_ISO);
  assert.deepEqual(result.power, { onAc: true, source: 'ac', lowPowerMode: false });
  assert.deepEqual(result.battery, { present: true, percent: 42, charging: true });
  assert.equal(result.thermal, 'nominal');
  assert.equal(result.cpuCount, 18);
  assert.equal(result.totalMemoryBytes, 68719476736);
  assert.equal(result.loadAverage1m, 8.02);
  assert.equal(result.swapUsedBytes, 7693.19 * 1024 ** 2);
  assert.equal(result.swapTotalBytes, 9216 * 1024 ** 2);
  assert.deepEqual(result.memoryPressure, { level: 'normal', code: 1, source: 'kern.memorystatus_vm_pressure_level' });
  assert.equal(result.diskFreeBytes, EXPECTED_DISK_FREE);
  assert.equal(result.diskTotalBytes, EXPECTED_DISK_TOTAL);
  assert.deepEqual(result.limitations, []);

  assert.deepEqual(calls.map((call) => call.file), ['/usr/bin/pmset', '/usr/bin/osascript', '/usr/sbin/sysctl']);
  for (const call of calls) {
    assert.ok(call.file.startsWith('/usr/'), 'absolute tool path');
    assert.equal(call.options.shell, false, 'never runs through a shell');
    assert.equal(call.options.killSignal, 'SIGKILL');
    assert.equal(call.options.encoding, 'utf8');
    assert.equal(call.options.maxBuffer, HOST_FACTS_MAX_BUFFER);
    assert.deepEqual(call.options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.ok(call.options.timeout > 0);
    assert.ok(call.options.timeout <= HOST_FACTS_PROBE_TIMEOUT_MS, 'per-command timeout is bounded');
  }
  assert.deepEqual(calls[0].args, ['-g', 'batt']);
  assert.ok(calls[2].args.includes('hw.ncpu'));
  assert.ok(!calls.flatMap((call) => call.args).join(' ').includes('sh -c'), 'no shell strings');

  // timeoutMs override is honoured, the default total budget is bounded.
  const custom = fakeTools();
  probeHostResourceFacts({ runner: custom.runner, statfs: statfsOk, platform: 'darwin', now: () => FIXED_NOW, timeoutMs: 10 });
  for (const call of custom.calls) assert.equal(call.options.timeout, 10);
  assert.ok(HOST_FACTS_TOTAL_TIMEOUT_MS >= HOST_FACTS_PROBE_TIMEOUT_MS);
  assert.ok(HOST_FACTS_DEFAULT_TTL_MS > 0);
});

test('probeHostResourceFacts: per-tool timeout/unavailability omits only that tool\'s facts (no guessing)', () => {
  const timeout = Object.assign(new Error('spawnSync /usr/sbin/sysctl ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const { result: sysctlFailed } = probeWith({ '/usr/sbin/sysctl': timeout });
  assert.deepEqual(sysctlFailed.power, { onAc: true, source: 'ac', lowPowerMode: false });
  assert.equal(sysctlFailed.thermal, 'nominal');
  for (const key of ['cpuCount', 'totalMemoryBytes', 'loadAverage1m', 'swapUsedBytes', 'swapTotalBytes', 'memoryPressure']) {
    assert.equal(key in sysctlFailed, false, `${key} must stay missing after a sysctl timeout`);
  }
  assert.ok(sysctlFailed.limitations.some((line) => line.includes('sysctl') && line.includes('ETIMEDOUT')));
  assert.equal(sysctlFailed.diskFreeBytes, EXPECTED_DISK_FREE, 'disk probe is independent');

  const { result: pmsetFailed } = probeWith({ '/usr/bin/pmset': Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) });
  assert.equal('power' in pmsetFailed, false);
  assert.equal('battery' in pmsetFailed, false);
  // lowPowerMode alone (no onAc) is not a valid power fact.
  assert.equal('power' in pmsetFailed, false);
  assert.equal(pmsetFailed.thermal, 'nominal');
  assert.equal(pmsetFailed.cpuCount, 18);
  assert.ok(pmsetFailed.limitations.some((line) => line.includes('pmset')));

  const { result: processInfoFailed } = probeWith({ '/usr/bin/osascript': new Error('osascript failed') });
  assert.equal('thermal' in processInfoFailed, false);
  assert.deepEqual(processInfoFailed.power, { onAc: true, source: 'ac' }, 'missing lowPowerMode is omitted, not invented');
  assert.equal(processInfoFailed.battery.percent, 42);
  assert.ok(processInfoFailed.limitations.some((line) => line.includes('osascript')));

  const { result: diskFailed } = probeWith({}, () => { throw new Error('statfs failed'); });
  assert.equal('diskFreeBytes' in diskFailed, false);
  assert.equal('diskTotalBytes' in diskFailed, false);
  assert.ok(diskFailed.limitations.some((line) => line.includes('disk capacity')));

  const { result: allFailed } = probeWith({
    '/usr/bin/pmset': new Error('pmset timeout'),
    '/usr/bin/osascript': new Error('osascript timeout'),
    '/usr/sbin/sysctl': new Error('sysctl timeout'),
  }, () => { throw new Error('statfs timeout'); });
  assert.deepEqual(failResult(allFailed), [], 'every fact omitted -> evaluator fails safe');
  assert.ok(allFailed.limitations.length >= 4);
});

test('probeHostResourceFacts: unrecognised command output is omitted with a limitation (not guessed)', () => {
  const { result } = probeWith({
    '/usr/bin/pmset': 'garbage that is not pmset output',
    '/usr/bin/osascript': '{"thermalState": 99}',
    '/usr/sbin/sysctl': 'only\nfour\nlines\nhere',
  });
  assert.deepEqual(failResult(result), ['diskFreeBytes', 'diskTotalBytes']);
  assert.ok(result.limitations.includes('pmset -g batt output was not recognized'));
  assert.ok(result.limitations.includes('osascript process info output was not recognized'));
  assert.ok(result.limitations.includes('sysctl host facts output was not recognized'));
});

test('probeHostResourceFacts: non-macOS platform never runs a command and yields no facts', () => {
  let called = 0;
  const result = probeHostResourceFacts({
    runner: () => { called += 1; throw new Error('must not run'); },
    statfs: () => { called += 1; throw new Error('must not run'); },
    platform: 'linux',
    now: () => FIXED_NOW,
  });
  assert.equal(called, 0);
  assert.deepEqual(failResult(result), []);
  assert.equal(result.platform, 'linux');
  assert.ok(result.limitations.some((line) => line.includes('macOS-only')));
});

test('probeHostResourceFacts: non-text and thenable runner results degrade without throwing', async () => {
  const undefinedOut = probeHostResourceFacts({
    runner: () => undefined,
    statfs: statfsOk,
    platform: 'darwin',
    now: () => FIXED_NOW,
  });
  assert.deepEqual(failResult(undefinedOut), ['diskFreeBytes', 'diskTotalBytes']);
  assert.equal(undefinedOut.limitations.filter((line) => line.includes('non-text output')).length, 3);

  let rejected;
  const thenable = probeHostResourceFacts({
    runner: () => new Promise((resolve) => { rejected = resolve; }),
    statfs: () => { throw new Error('statfs failed'); },
    platform: 'darwin',
    now: () => FIXED_NOW,
  });
  assert.deepEqual(failResult(thenable), []);
  assert.ok(thenable.limitations.some((line) => line.includes('must be synchronous')));
  rejected('');
  await Promise.resolve();
});

// ---------------------------------------------------------------------------
// Provider: sample forwarding, probing, caching, evaluator/adapter composition
// ---------------------------------------------------------------------------

function flatSample(overrides = {}) {
  return {
    sampledAt: FIXED_ISO,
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
    thermal: null,
    thermalReason: 'thermal state is not sampled by this module; a verified platform probe is required',
    limitations: [],
    ...overrides,
  };
}

function sampleHostFacts(overrides = {}) {
  return {
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: true },
    thermal: 'nominal',
    compilation: { active: false, queued: 0, owner: 'other' },
    loadedModels: [],
    ...overrides,
  };
}

test('createHostResourceFacts: sample-supplied host facts are forwarded unchanged and no probe runs', () => {
  let calls = 0;
  const provider = createHostResourceFacts({
    runner: () => { calls += 1; throw new Error('must not probe an injected sample'); },
    statfs: () => { calls += 1; throw new Error('must not probe an injected sample'); },
    now: () => FIXED_NOW,
  });
  const sample = { ...flatSample(), ...sampleHostFacts({ thermal: 'serious' }) };
  const facts = provider({ sample, now: FIXED_NOW });
  assert.equal(calls, 0);
  assert.deepEqual(facts.power, sample.power);
  assert.deepEqual(facts.battery, sample.battery);
  assert.equal(facts.thermal, 'serious');
  assert.deepEqual(facts.compilation, sample.compilation);
  assert.deepEqual(facts.loadedModels, []);
  assert.equal('cpuCount' in facts, false, 'the adapter already has sampleResources() cpu facts');
  assert.equal('limitations' in facts, false);

  // Removing thermal from an injected host-facts sample leaves it missing
  // (the existing fail-safe expectation); it is never filled from the live OS.
  const withoutThermal = { ...flatSample(), power: { onAc: true, lowPowerMode: false }, battery: { present: true, percent: 80 } };
  const partial = provider({ sample: withoutThermal, now: FIXED_NOW });
  assert.equal('thermal' in partial, false);
  assert.deepEqual(partial.power, withoutThermal.power);
  assert.equal(calls, 0);
});

test('createHostResourceFacts: a sampleResources-shaped sample is completed by the probe (exact snapshot fields)', () => {
  const tools = fakeTools();
  const provider = createHostResourceFacts({
    runner: tools.runner,
    statfs: statfsOk,
    platform: 'darwin',
    ttlMs: 0,
    now: () => FIXED_NOW,
  });
  const sample = flatSample(); // thermal:null, no power/battery
  const facts = provider({ sample, now: FIXED_NOW });

  assert.deepEqual(Object.keys(facts).sort(), [
    'battery', 'cpuCount', 'diskFreeBytes', 'diskTotalBytes', 'loadAverage1m', 'memoryPressure',
    'power', 'swapTotalBytes', 'swapUsedBytes', 'thermal', 'totalMemoryBytes',
  ]);
  assert.deepEqual(facts.power, { onAc: true, source: 'ac', lowPowerMode: false });
  assert.deepEqual(facts.battery, { present: true, percent: 42, charging: true });
  assert.equal(facts.thermal, 'nominal');
  assert.equal(facts.cpuCount, 18);
  assert.equal(facts.loadAverage1m, 8.02);
  assert.equal(facts.memoryPressure.level, 'normal');
  assert.equal(facts.swapTotalBytes, 9216 * 1024 ** 2);
  assert.equal(facts.diskTotalBytes, EXPECTED_DISK_TOTAL);
  assert.equal('limitations' in facts, false);
  assert.equal('sampledAt' in facts, false);

  // Adapter-style composition: sample base + host facts -> evaluator snapshot.
  const snapshot = { ...sample, ...facts };
  const report = evaluateResourceProfile(snapshot, { now: FIXED_ISO, profile: 'balanced' });
  assert.equal(report.factsComplete, true);
  assert.deepEqual(report.missingFacts, []);
  assert.deepEqual(report.invalidFacts, []);
  assert.equal(report.facts.power.onAc, true);
  assert.equal(report.facts.power.lowPowerMode, false);
  assert.equal(report.facts.battery.percent, 42);
  assert.equal(report.facts.thermal, 'nominal');
  assert.equal(report.facts.cpu.count, 18);
  assert.equal(report.facts.memory.pressure, 'normal');
  assert.equal(report.limits.maxConcurrency, 2, 'balanced + nominal AC snapshot stays at 2');

  // Kernel memory pressure warning is a real fact and tightens balanced to 1.
  const warningTools = fakeTools({ '/usr/sbin/sysctl': SYSCTL_OK.replace(/\n1$/, '\n2') });
  const warningProvider = createHostResourceFacts({
    runner: warningTools.runner,
    statfs: statfsOk,
    platform: 'darwin',
    ttlMs: 0,
    now: () => FIXED_NOW,
  });
  const warningFacts = warningProvider({ sample: flatSample(), now: FIXED_NOW });
  assert.equal(warningFacts.memoryPressure.level, 'warning');
  const warningReport = evaluateResourceProfile({ ...sample, ...warningFacts }, { now: FIXED_ISO, profile: 'balanced' });
  assert.deepEqual(warningReport.missingFacts, []);
  assert.equal(warningReport.limits.maxConcurrency, 1);
  assert.ok(warningReport.pressure.reasonCodes.includes('memory-warning'));
});

test('createHostResourceFacts: TTL cache reuses the probe within the window, refreshes after it, ttlMs 0 disables', () => {
  const tools = fakeTools();
  const provider = createHostResourceFacts({
    runner: tools.runner,
    statfs: statfsOk,
    platform: 'darwin',
    ttlMs: 5000,
    now: () => FIXED_NOW,
  });
  const sample = flatSample();

  const first = provider({ sample, now: 10_000 });
  assert.equal(tools.calls.length, 3);
  const second = provider({ sample, now: 14_999 });
  assert.equal(tools.calls.length, 3, 'within the TTL window the cached result is reused');
  assert.deepEqual(second.power, first.power);
  assert.equal(second.thermal, 'nominal');

  provider({ sample, now: 15_000 });
  assert.equal(tools.calls.length, 6, 'at the TTL boundary the probe is refreshed');

  const alwaysOn = fakeTools();
  const uncached = createHostResourceFacts({
    runner: alwaysOn.runner,
    statfs: statfsOk,
    platform: 'darwin',
    ttlMs: 0,
    now: () => FIXED_NOW,
  });
  uncached({ sample, now: 10_000 });
  uncached({ sample, now: 10_001 });
  assert.equal(alwaysOn.calls.length, 6, 'ttlMs 0 probes on every call');
});

test('createResourceSchedulerProfile + provider: synchronous snapshot is complete on success, fails safe on probe failure', () => {
  const tools = fakeTools();
  const provider = createHostResourceFacts({
    runner: tools.runner,
    statfs: statfsOk,
    platform: 'darwin',
    ttlMs: 0,
    now: () => FIXED_NOW,
  });
  const option = createResourceSchedulerProfile({
    statePath: null,
    profile: 'balanced',
    collect: () => flatSample(),
    facts: provider,
  });
  assert.equal(typeof option.snapshot, 'function');
  const snapshot = option.snapshot({ now: FIXED_NOW });
  assert.ok(snapshot.power && snapshot.battery && typeof snapshot.thermal === 'string');
  assert.equal(snapshot.power.onAc, true);
  assert.equal(snapshot.thermal, 'nominal');

  const report = evaluateResourceProfile(snapshot, { now: FIXED_ISO, profile: 'balanced' });
  assert.deepEqual(report.missingFacts, []);
  assert.equal(report.factsComplete, true);
  assert.equal(report.limits.maxConcurrency, 2);

  // All probes fail: nothing is guessed, the evaluator holds at one slot.
  const failingProvider = createHostResourceFacts({
    runner: () => { throw Object.assign(new Error('probe timeout'), { code: 'ETIMEDOUT' }); },
    statfs: () => { throw new Error('statfs failed'); },
    platform: 'darwin',
    ttlMs: 0,
    now: () => FIXED_NOW,
  });
  const failingOption = createResourceSchedulerProfile({
    statePath: null,
    profile: 'balanced',
    collect: () => flatSample(),
    facts: failingProvider,
  });
  const failingSnapshot = failingOption.snapshot({ now: FIXED_NOW });
  assert.equal(failingSnapshot.power ?? null, null);
  assert.equal(failingSnapshot.battery ?? null, null);
  assert.equal(failingSnapshot.thermal ?? null, null);
  const failingReport = evaluateResourceProfile(failingSnapshot, { now: FIXED_ISO, profile: 'balanced' });
  for (const fact of ['power', 'battery', 'thermal']) {
    assert.ok(failingReport.missingFacts.includes(fact), `${fact} must be missing when the probe fails`);
  }
  assert.equal(failingReport.limits.maxConcurrency, 1);
  assert.equal(failingReport.limits.postponeIndexing, true);
});

// ---------------------------------------------------------------------------
// Safety / source scan
// ---------------------------------------------------------------------------

test('safety scan: source uses execFileSync only (no shell/eval/spawn) and only fixed /usr paths', () => {
  const source = readFileSync(join(HERE, '..', 'src', 'hostResourceFacts.js'), 'utf8');
  const code = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

  assert.ok(code.includes("from 'node:child_process'"));
  assert.ok(code.includes('execFileSync'));
  assert.ok(!/\bshell\s*:\s*true\b/.test(code), 'never enables a shell');
  assert.ok(!/\/bin\/sh|\/bin\/bash/.test(code), 'no shell binary');
  assert.ok(!/\bspawn(Sync)?\s*\(/.test(code), 'no spawn');
  assert.ok(!/\bexecFile\s*\(/.test(code), 'execFileSync only (synchronous, argv array)');
  assert.ok(!/\beval\s*\(|new Function\s*\(/.test(code), 'no dynamic code');
  assert.ok(!/process\.kill\s*\(/.test(code), 'never kills a process');
  const killSignals = [...code.matchAll(/killSignal\s*:\s*['"]([A-Z]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual(killSignals, ['SIGKILL'], 'only the bounded child is killed with SIGKILL');
  // Every absolute executable path mentioned in code is one of the three fixed tools.
  const paths = [...code.matchAll(/'(\/usr\/[^']+)'/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(paths)].sort(), ['/usr/bin/osascript', '/usr/bin/pmset', '/usr/sbin/sysctl']);
  // The fixed tool table is frozen; command arguments are never built from caller input.
  assert.ok(Object.isFrozen(HOST_FACTS_PROBE_COMMANDS));
  assert.ok(Object.isFrozen(HOST_FACTS_PROBE_COMMANDS.sysctl.args));
});
