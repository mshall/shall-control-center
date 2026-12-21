import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  evaluateResourceProfile,
  assertResourceProfileState,
  parseResourceProfileState,
  ResourceProfileError,
  RESOURCE_PROFILE_IDS,
  RESOURCE_PROFILES,
  RESOURCE_PROFILE_LABELS,
  RESOURCE_PROFILE_THRESHOLDS,
  RESOURCE_PROFILE_LIMITS,
  RESOURCE_PROFILE_CUSTOM_DEFAULTS,
  RESOURCE_PROFILE_POLICY,
  RESOURCE_PROFILE_REPORT_FORMAT,
  RESOURCE_PROFILE_REPORT_VERSION,
  RESOURCE_PROFILE_STATE_FORMAT,
  RESOURCE_PROFILE_STATE_VERSION,
} from '../src/resourceProfiles.js';

const NOW = '2026-12-21T18:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const MINUTE = 60_000;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const at = (seconds) => new Date(NOW_MS + seconds * 1000).toISOString();

function snapshot(overrides = {}) {
  return {
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: false },
    thermal: 'nominal',
    cpu: { count: 8, loadAverage1m: 1 },
    memory: { pressure: 'normal' },
    swap: { usedBytes: 0, totalBytes: 0 },
    disk: { freeBytes: 500 * GIB, totalBytes: 1000 * GIB },
    compilation: { active: false },
    loadedModels: [],
    ...overrides,
  };
}

function onBatterySnapshot(percent, extra = {}) {
  return snapshot({
    power: { onAc: false, lowPowerMode: false, ...(extra.power || {}) },
    battery: { present: true, percent, charging: false, ...(extra.battery || {}) },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'power' && key !== 'battery')),
  });
}

function roundTrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ResourceProfileError, `expected ResourceProfileError, got ${error}`);
    assert.equal(error.name, 'ResourceProfileError');
    assert.equal(error.code, code);
    return true;
  });
}

const BASE_PRESETS = {
  battery_saver: { maxConcurrency: 1, cpuShare: 0.25, maxLoadedModels: 0, modelIdleMs: 10 * MINUTE, deferred: true },
  quiet: { maxConcurrency: 1, cpuShare: 0.25, maxLoadedModels: 1, modelIdleMs: 30 * MINUTE, deferred: true },
  balanced: { maxConcurrency: 2, cpuShare: 0.5, maxLoadedModels: 2, modelIdleMs: 60 * MINUTE, deferred: false },
  performance: { maxConcurrency: 4, cpuShare: 0.75, maxLoadedModels: 4, modelIdleMs: 120 * MINUTE, deferred: false },
  game_development: { maxConcurrency: 3, cpuShare: 0.65, maxLoadedModels: 3, modelIdleMs: 60 * MINUTE, deferred: true },
  night_shift: { maxConcurrency: 1, cpuShare: 0.3, maxLoadedModels: 1, modelIdleMs: 30 * MINUTE, deferred: true },
  travel_mode: { maxConcurrency: 1, cpuShare: 0.35, maxLoadedModels: 2, modelIdleMs: 60 * MINUTE, deferred: true },
  custom: { maxConcurrency: 2, cpuShare: 0.5, maxLoadedModels: 2, modelIdleMs: 60 * MINUTE, deferred: false },
};

test('catalog: eight frozen profiles with distinct presets, confirmed by a nominal evaluation each', () => {
  assert.deepEqual([...RESOURCE_PROFILE_IDS], [
    'battery_saver', 'quiet', 'balanced', 'performance',
    'game_development', 'night_shift', 'travel_mode', 'custom',
  ]);
  assert.deepEqual(RESOURCE_PROFILE_IDS.map((id) => RESOURCE_PROFILE_LABELS[id]), [
    'Battery Saver', 'Quiet', 'Balanced', 'Performance',
    'Game Development', 'Night Shift', 'Travel Mode', 'Custom',
  ]);
  assert.ok(Object.isFrozen(RESOURCE_PROFILES));
  assert.ok(Object.isFrozen(RESOURCE_PROFILE_IDS));
  assert.ok(Object.isFrozen(RESOURCE_PROFILE_LABELS));
  for (const id of RESOURCE_PROFILE_IDS) {
    assert.ok(Object.isFrozen(RESOURCE_PROFILES[id]));
    assert.ok(Object.isFrozen(RESOURCE_PROFILES[id].uiHints));
    assert.equal(RESOURCE_PROFILES[id].id, id);
    assert.equal(RESOURCE_PROFILES[id].label, RESOURCE_PROFILE_LABELS[id]);
  }
  assert.deepEqual({
    maxConcurrency: RESOURCE_PROFILES.custom.maxConcurrency,
    cpuShare: RESOURCE_PROFILES.custom.cpuShare,
    maxLoadedModels: RESOURCE_PROFILES.custom.maxLoadedModels,
    indexing: RESOURCE_PROFILES.custom.indexing,
    modelIdleMs: RESOURCE_PROFILES.custom.modelIdleMs,
  }, { ...RESOURCE_PROFILE_CUSTOM_DEFAULTS });
  assert.throws(() => { RESOURCE_PROFILES.balanced.maxConcurrency = 99; });

  for (const id of RESOURCE_PROFILE_IDS) {
    const preset = BASE_PRESETS[id];
    const report = evaluateResourceProfile(snapshot(), { now: NOW, profile: id });
    assert.equal(report.format, RESOURCE_PROFILE_REPORT_FORMAT);
    assert.equal(report.version, RESOURCE_PROFILE_REPORT_VERSION);
    assert.equal(report.requestedProfile, id);
    assert.equal(report.effectiveProfile, id);
    assert.equal(report.autoDowngraded, false);
    assert.equal(report.profile.id, id);
    assert.equal(report.profile.label, RESOURCE_PROFILE_LABELS[id]);
    assert.deepEqual(report.limits, {
      maxConcurrency: preset.maxConcurrency,
      cpuShare: preset.cpuShare,
      maxLoadedModels: preset.maxLoadedModels,
      postponeIndexing: preset.deferred,
    });
    assert.equal(report.indexing.postpone, preset.deferred);
    assert.equal(report.modelRuntime.modelIdleMs, preset.modelIdleMs);
    assert.equal(report.factsComplete, true);
    assert.deepEqual(report.missingFacts, []);
    assert.deepEqual(report.invalidFacts, []);
    assert.equal(report.pressure.level, 'nominal');
    assert.equal(report.transition.type, 'initial');
    assert.equal(report.transition.changed, false);
    assert.deepEqual(roundTrip(report), report);
  }
  // Profile-specific UI hints exist but are hints only.
  assert.equal(RESOURCE_PROFILES.night_shift.uiHints.suggestWarmDisplay, true);
  assert.equal(RESOURCE_PROFILES.night_shift.uiHints.reduceMotion, true);
  assert.equal(RESOURCE_PROFILES.balanced.uiHints.suggestWarmDisplay, false);
});

test('missing facts fail safe: every profile is held at one slot, indexing postponed, keep-awake off', () => {
  const empty = evaluateResourceProfile({}, { now: NOW });
  assert.equal(empty.requestedProfile, 'balanced');
  assert.equal(empty.factsComplete, false);
  assert.deepEqual(empty.missingFacts, ['power', 'battery', 'thermal', 'cpu', 'memory', 'swap', 'disk']);
  assert.deepEqual(empty.invalidFacts, []);
  assert.equal(empty.limits.maxConcurrency, 1);
  assert.ok(empty.limits.cpuShare <= 0.25);
  assert.equal(empty.limits.postponeIndexing, true);
  assert.equal(empty.indexing.postpone, true);
  assert.equal(empty.pressure.level, 'constrained');
  assert.ok(empty.pressure.reasonCodes.includes('missing-facts'));
  assert.ok(empty.pressure.reasonCodes.includes('facts-incomplete') === false);
  assert.ok(empty.pressure.reasons.some((reason) => reason.code === 'missing-facts'));
  assert.deepEqual(empty.releaseIdleModels, []);
  assert.equal(empty.keepAwake.active, false);
  assert.equal(empty.keepAwake.reason, 'not-requested');
  assert.equal(empty.keepAwake.expiresAt, null);
  assert.equal(empty.transition.type, 'initial');
  assert.deepEqual(roundTrip(empty), empty);

  for (const id of RESOURCE_PROFILE_IDS) {
    const report = evaluateResourceProfile({}, { now: NOW, profile: id, keepAwake: true });
    assert.equal(report.effectiveProfile, id, `${id} keeps its own profile on missing facts`);
    assert.equal(report.limits.maxConcurrency, 1, `${id} cannot exceed one slot without facts`);
    assert.equal(report.limits.postponeIndexing, true, `${id} postpones indexing without facts`);
    assert.equal(report.factsComplete, false);
    assert.equal(report.keepAwake.active, false, `${id} cannot enable keep-awake without facts`);
    assert.equal(report.keepAwake.reason, id === 'travel_mode' ? 'ac-power-unknown' : 'profile-not-travel-mode');
    assert.equal(report.keepAwake.expiresAt, null);
    assert.deepEqual(report.releaseIdleModels, []);
  }

  // A partially-missing snapshot still fails safe and names the missing facts.
  const partial = snapshot();
  delete partial.thermal;
  delete partial.swap;
  const report = evaluateResourceProfile(partial, { now: NOW, profile: 'performance' });
  assert.deepEqual(report.missingFacts, ['thermal', 'swap']);
  assert.equal(report.factsComplete, false);
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.limits.postponeIndexing, true);
  assert.ok(report.pressure.reasonCodes.includes('missing-facts'));
});

test('malformed facts never throw and never unlock: invalid facts are reported and held at one slot', () => {
  const garbage = {
    power: { onAc: 'yes', lowPowerMode: 1 },
    battery: { present: true, percent: 250, charging: 'no' },
    thermal: 'hot',
    cpu: { count: 0, loadAverage1m: -1 },
    memory: { pressure: 'panic' },
    swap: { usedBytes: -1, totalBytes: 'lots' },
    disk: { freeBytes: 'huge', totalBytes: 0 },
    compilation: { active: 'yes' },
    loadedModels: 'not-a-list',
  };
  const report = evaluateResourceProfile(garbage, { now: NOW, profile: 'performance' });
  assert.equal(report.factsComplete, false);
  assert.deepEqual(report.missingFacts, ['power', 'battery', 'thermal', 'cpu', 'memory', 'swap', 'disk']);
  assert.deepEqual(report.invalidFacts, ['power', 'battery', 'thermal', 'cpu', 'memory', 'swap', 'disk']);
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.limits.postponeIndexing, true);
  assert.equal(report.pressure.level, 'constrained');
  assert.deepEqual(report.facts.loadedModels, []);
  assert.deepEqual(report.releaseIdleModels, []);
  assert.deepEqual(roundTrip(report), report);

  // Out-of-range battery and impossible swap facts alone do not grant capacity.
  const badBattery = evaluateResourceProfile(snapshot({ battery: { present: true, percent: 101, charging: false } }), { now: NOW, profile: 'performance' });
  assert.ok(badBattery.missingFacts.includes('battery'));
  assert.deepEqual(badBattery.invalidFacts, ['battery']);
  assert.equal(badBattery.limits.maxConcurrency, 1);

  const badSwap = evaluateResourceProfile(snapshot({ swap: { usedBytes: 10, totalBytes: 0 } }), { now: NOW, profile: 'performance' });
  assert.ok(badSwap.missingFacts.includes('swap'));
  assert.deepEqual(badSwap.invalidFacts, ['swap']);
  assert.equal(badSwap.limits.maxConcurrency, 1);

  // A malformed loaded-models entry is ignored and can never be released.
  const mixedModels = evaluateResourceProfile(snapshot({
    thermal: 'serious',
    loadedModels: [null, {}, { id: 'owned-a', owner: 'shall', idle: true }, { id: 'x', owner: 'shall', idle: true }, { id: 'x', owner: 'other', idle: true }],
  }), { now: NOW, profile: 'performance' });
  assert.deepEqual(mixedModels.releaseIdleModels, ['owned-a', 'x']);
  assert.deepEqual(mixedModels.facts.loadedModels.map((model) => model.id), ['owned-a', 'x']);
});

test('power and battery: on-battery caps, low battery auto-selects Battery Saver, recovery is hysteretic', () => {
  const onBattery = evaluateResourceProfile(onBatterySnapshot(80), { now: NOW, profile: 'performance' });
  assert.equal(onBattery.effectiveProfile, 'performance');
  assert.equal(onBattery.autoDowngraded, false);
  assert.equal(onBattery.limits.maxConcurrency, RESOURCE_PROFILE_THRESHOLDS.onBatteryMaxConcurrency);
  assert.equal(onBattery.limits.maxConcurrency, 2);
  assert.equal(onBattery.limits.cpuShare, 0.5);
  assert.ok(onBattery.pressure.reasonCodes.includes('on-battery'));
  assert.equal(onBattery.pressure.level, 'caution');

  const low = evaluateResourceProfile(onBatterySnapshot(15), { now: NOW, profile: 'performance' });
  assert.equal(low.requestedProfile, 'performance');
  assert.equal(low.effectiveProfile, 'battery_saver');
  assert.equal(low.autoDowngraded, true);
  assert.deepEqual(low.limits, { maxConcurrency: 1, cpuShare: 0.25, maxLoadedModels: 0, postponeIndexing: true });
  assert.equal(low.indexing.postpone, true);
  assert.equal(low.pressure.level, 'constrained');
  assert.ok(low.pressure.reasonCodes.includes('low-battery'));
  assert.ok(low.pressure.reasonCodes.includes('on-battery'));

  const lowPowerMode = evaluateResourceProfile(snapshot({ power: { onAc: true, lowPowerMode: true } }), { now: NOW, profile: 'performance' });
  assert.equal(lowPowerMode.effectiveProfile, 'battery_saver');
  assert.equal(lowPowerMode.limits.maxConcurrency, 1);
  assert.ok(lowPowerMode.pressure.reasonCodes.includes('low-power-mode'));
  assert.equal(lowPowerMode.pressure.level, 'constrained');

  // Hysteresis band: 25% on battery is above the enter threshold (20) but below
  // the exit threshold (30), so the saver stays active without any new trigger.
  let report = low;
  report = evaluateResourceProfile(onBatterySnapshot(25), { now: at(60), profile: 'performance', state: low.state });
  assert.equal(report.effectiveProfile, 'battery_saver');
  assert.equal(report.transition.type, 'none');
  assert.equal(report.limits.maxConcurrency, 1);

  // 35% satisfies the exit threshold, but relaxation waits for the sustain window.
  report = evaluateResourceProfile(onBatterySnapshot(35), { now: at(120), profile: 'performance', state: report.state });
  assert.equal(report.effectiveProfile, 'battery_saver');
  assert.equal(report.transition.type, 'hold');
  assert.equal(report.transition.held, true);
  assert.ok(report.transition.heldReasons.includes('sustain-window'));
  assert.equal(report.transition.pendingSince, at(120));
  assert.equal(report.transition.pendingEffectiveProfile, 'performance');
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.state.batterySaver, true);

  // After the full sustain window the saver exits and the on-battery cap applies.
  report = evaluateResourceProfile(onBatterySnapshot(35), { now: at(240), profile: 'performance', state: report.state });
  assert.equal(report.effectiveProfile, 'performance');
  assert.equal(report.transition.type, 'relax');
  assert.equal(report.transition.changed, true);
  assert.equal(report.limits.maxConcurrency, 2);
  assert.equal(report.limits.cpuShare, 0.5);
  assert.equal(report.state.batterySaver, false);

  // Plugging in to AC also recovers through the same dwell, not instantly.
  let plugged = evaluateResourceProfile(snapshot(), { now: at(1), profile: 'performance', state: low.state });
  assert.equal(plugged.transition.type, 'hold');
  assert.equal(plugged.effectiveProfile, 'battery_saver');
  plugged = evaluateResourceProfile(snapshot(), { now: at(200), profile: 'performance', state: plugged.state });
  assert.equal(plugged.transition.type, 'relax');
  assert.equal(plugged.effectiveProfile, 'performance');
  assert.deepEqual(plugged.limits, { maxConcurrency: 4, cpuShare: 0.75, maxLoadedModels: 4, postponeIndexing: false });

  // An explicitly requested Battery Saver is never auto-exited.
  let explicit = evaluateResourceProfile(onBatterySnapshot(15), { now: NOW, profile: 'battery_saver' });
  explicit = evaluateResourceProfile(snapshot(), { now: at(600), profile: 'battery_saver', state: explicit.state });
  assert.equal(explicit.effectiveProfile, 'battery_saver');
  assert.equal(explicit.transition.type, 'none');
  assert.equal(explicit.limits.maxConcurrency, 1);
});

test('thermal, memory, CPU, swap, disk and compilation constraints cap heavy work without killing it', () => {
  const perf = (overrides) => evaluateResourceProfile(snapshot(overrides), { now: NOW, profile: 'performance' });

  const fair = perf({ thermal: 'fair' });
  assert.equal(fair.limits.maxConcurrency, 2);
  assert.equal(fair.limits.postponeIndexing, false);
  assert.equal(fair.pressure.level, 'caution');
  assert.ok(fair.pressure.reasonCodes.includes('thermal-fair'));

  const serious = perf({ thermal: 'serious' });
  assert.equal(serious.limits.maxConcurrency, 1);
  assert.equal(serious.limits.maxLoadedModels, 0);
  assert.equal(serious.limits.postponeIndexing, true);
  assert.equal(serious.pressure.level, 'constrained');
  assert.ok(serious.pressure.reasonCodes.includes('thermal-serious'));

  const critical = perf({ thermal: 'critical' });
  assert.equal(critical.limits.maxConcurrency, 1);
  assert.equal(critical.limits.maxLoadedModels, 0);
  assert.equal(critical.limits.postponeIndexing, true);
  assert.equal(critical.pressure.level, 'critical');

  const memWarning = perf({ memory: { pressure: 'warning' } });
  assert.equal(memWarning.limits.maxConcurrency, 2);
  assert.equal(memWarning.pressure.level, 'caution');
  assert.ok(memWarning.pressure.reasonCodes.includes('memory-warning'));

  const memCritical = perf({ memory: { pressure: 'critical' } });
  assert.equal(memCritical.limits.maxConcurrency, 1);
  assert.equal(memCritical.limits.maxLoadedModels, 0);
  assert.equal(memCritical.limits.postponeIndexing, true);
  assert.equal(memCritical.pressure.level, 'critical');

  // CPU: 7.2 / 8 = 0.9 per core (caution) halves 4 -> 2; 12 / 8 = 1.5 is critical -> 1.
  const cpuCaution = perf({ cpu: { count: 8, loadAverage1m: 7.2 } });
  assert.equal(cpuCaution.limits.maxConcurrency, 2);
  assert.ok(cpuCaution.pressure.reasonCodes.includes('cpu-load-caution'));
  const cpuCritical = perf({ cpu: { count: 8, loadAverage1m: 12 } });
  assert.equal(cpuCritical.limits.maxConcurrency, 1);
  assert.ok(cpuCritical.pressure.reasonCodes.includes('cpu-load-critical'));

  const swapHigh = perf({ swap: { usedBytes: 90, totalBytes: 100 } });
  assert.equal(swapHigh.limits.maxConcurrency, 1);
  assert.ok(swapHigh.pressure.reasonCodes.includes('swap-used-high'));
  assert.equal(swapHigh.limits.postponeIndexing, true);

  const swapGrowth = perf({ swap: { usedBytes: 0, totalBytes: 0, growthBytes: 600 * MIB } });
  assert.equal(swapGrowth.limits.maxConcurrency, 1);
  assert.ok(swapGrowth.pressure.reasonCodes.includes('swap-growth-high'));

  const diskLow = perf({ disk: { freeBytes: 1 * GIB, totalBytes: 100 * GIB } });
  assert.equal(diskLow.limits.maxConcurrency, 1);
  assert.equal(diskLow.limits.postponeIndexing, true);
  assert.ok(diskLow.pressure.reasonCodes.includes('disk-low'));

  const compiling = perf({ compilation: { active: true, queued: 0, owner: 'shall' } });
  assert.equal(compiling.limits.maxConcurrency, 1);
  assert.equal(compiling.limits.postponeIndexing, true);
  assert.ok(compiling.pressure.reasonCodes.includes('compilation-active'));

  const queued = perf({ compilation: { active: false, queued: 2, owner: 'shall' } });
  assert.equal(queued.limits.maxConcurrency, 1);
  assert.equal(queued.limits.postponeIndexing, true);

  // Game Development keeps its profile label but compiling still caps heavy work.
  const game = evaluateResourceProfile(snapshot({ compilation: { active: true } }), { now: NOW, profile: 'game_development' });
  assert.equal(game.effectiveProfile, 'game_development');
  assert.equal(game.limits.maxConcurrency, 1);
  assert.equal(game.indexing.postpone, true);

  // A facts-complete low-power snapshot must never fall below one slot.
  for (const constraints of [{ thermal: 'serious' }, { memory: { pressure: 'critical' } }, { thermal: 'critical' }, { cpu: { count: 8, loadAverage1m: 99 } }, { thermal: 'fair', memory: { pressure: 'warning' }, disk: { freeBytes: 1 } }]) {
    const report = perf(constraints);
    assert.ok(report.limits.maxConcurrency >= 1);
    assert.ok(Number.isInteger(report.limits.maxConcurrency));
  }
});

test('hysteresis: tightening is immediate; relaxation needs a sustained target AND the cooldown', () => {
  // Start at Performance (4), then thermal serious tightens in the very next evaluation.
  let report = evaluateResourceProfile(snapshot(), { now: at(0), profile: 'performance' });
  assert.equal(report.limits.maxConcurrency, 4);
  report = evaluateResourceProfile(snapshot({ thermal: 'serious' }), { now: at(1), profile: 'performance', state: report.state });
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.transition.type, 'tighten');
  assert.equal(report.transition.changed, true);
  assert.equal(report.transition.direction, 'tighten');
  assert.equal(report.transition.previousEffectiveProfile, 'performance');

  // First recovery reading at t=10: cooldown (until 61) and the sustain window both block.
  report = evaluateResourceProfile(snapshot(), { now: at(10), profile: 'performance', state: report.state });
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.transition.type, 'hold');
  assert.equal(report.transition.held, true);
  assert.equal(report.transition.changed, false);
  assert.equal(report.transition.direction, 'none');
  assert.deepEqual(report.transition.heldReasons, ['cooldown', 'sustain-window']);
  assert.equal(report.transition.pendingSince, at(10));
  assert.equal(report.state.pending.since, at(10));
  assert.equal(report.state.pending.effectiveProfile, 'performance');

  // At t=61 the cooldown is over but the target has only been sustained for 51 s.
  report = evaluateResourceProfile(snapshot(), { now: at(61), profile: 'performance', state: report.state });
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.transition.type, 'hold');
  assert.deepEqual(report.transition.heldReasons, ['sustain-window']);
  assert.equal(report.transition.pendingSince, at(10));

  // At t=130 the target has been sustained for 120 s: relax to the full preset.
  report = evaluateResourceProfile(snapshot(), { now: at(130), profile: 'performance', state: report.state });
  assert.equal(report.limits.maxConcurrency, 4);
  assert.equal(report.limits.maxLoadedModels, 4);
  assert.equal(report.limits.postponeIndexing, false);
  assert.equal(report.transition.type, 'relax');
  assert.equal(report.transition.changed, true);
  assert.equal(report.transition.direction, 'relax');
  assert.equal(report.state.pending, null);
  assert.equal(report.state.cooldownUntil, at(190));

  // Flapping readings (serious -> nominal -> serious ...) never produce an upward step.
  let state = null;
  const sequence = [
    [0, 'serious'], [10, 'nominal'], [20, 'serious'], [50, 'nominal'],
    [100, 'serious'], [110, 'nominal'], [200, 'nominal'], [240, 'nominal'],
  ];
  const observed = [];
  for (const [seconds, thermal] of sequence) {
    const next = evaluateResourceProfile(snapshot({ thermal }), {
      now: at(seconds), profile: 'performance', ...(state ? { state } : {}),
    });
    state = next.state;
    observed.push({ seconds, limits: next.limits.maxConcurrency, type: next.transition.type });
  }
  assert.deepEqual(observed.map((entry) => entry.limits), [1, 1, 1, 1, 1, 1, 1, 4]);
  assert.equal(observed[observed.length - 1].type, 'relax');
  assert.equal(observed.filter((entry) => entry.type === 'relax').length, 1);

  // A different recovery target restarts the sustain window.
  let pending = evaluateResourceProfile(snapshot({ thermal: 'serious' }), { now: at(0), profile: 'performance' });
  pending = evaluateResourceProfile(snapshot(), { now: at(10), profile: 'performance', state: pending.state });
  assert.equal(pending.transition.pendingSince, at(10));
  const pendingLimits = pending.transition.pendingLimits.maxConcurrency;
  assert.equal(pendingLimits, 4);
  pending = evaluateResourceProfile(snapshot({ memory: { pressure: 'warning' } }), { now: at(50), profile: 'performance', state: pending.state });
  assert.equal(pending.limits.maxConcurrency, 1);
  assert.equal(pending.transition.type, 'hold');
  assert.equal(pending.transition.pendingSince, at(50));
  assert.equal(pending.transition.pendingLimits.maxConcurrency, 2);
  pending = evaluateResourceProfile(snapshot(), { now: at(100), profile: 'performance', state: pending.state });
  assert.equal(pending.transition.pendingSince, at(100));
  pending = evaluateResourceProfile(snapshot(), { now: at(200), profile: 'performance', state: pending.state });
  assert.equal(pending.transition.type, 'hold');
  assert.equal(pending.limits.maxConcurrency, 1);
  pending = evaluateResourceProfile(snapshot(), { now: at(221), profile: 'performance', state: pending.state });
  assert.equal(pending.transition.type, 'relax');
  assert.equal(pending.limits.maxConcurrency, 4);

  // Cooldown alone can block a qualified relaxation when the sustain window is zero.
  const thresholds = { cooldownMs: 600_000, relaxSustainMs: 0 };
  let cooled = evaluateResourceProfile(snapshot({ thermal: 'serious' }), { now: at(0), profile: 'performance', thresholds });
  cooled = evaluateResourceProfile(snapshot(), { now: at(300), profile: 'performance', thresholds, state: cooled.state });
  assert.equal(cooled.transition.type, 'hold');
  assert.deepEqual(cooled.transition.heldReasons, ['cooldown']);
  assert.equal(cooled.limits.maxConcurrency, 1);
  assert.equal(cooled.transition.cooldownRemainingMs, 600_000 - 300_000);
  cooled = evaluateResourceProfile(snapshot(), { now: at(600), profile: 'performance', thresholds, state: cooled.state });
  assert.equal(cooled.transition.type, 'relax');
  assert.equal(cooled.limits.maxConcurrency, 4);

  // An explicit user profile change is applied immediately (still with safety caps).
  let switched = evaluateResourceProfile(snapshot({ thermal: 'serious' }), { now: at(0), profile: 'performance' });
  switched = evaluateResourceProfile(snapshot(), { now: at(5), profile: 'balanced', state: switched.state });
  assert.equal(switched.transition.type, 'user-profile-change');
  assert.equal(switched.transition.changed, true);
  assert.equal(switched.transition.previousEffectiveProfile, 'performance');
  assert.equal(switched.effectiveProfile, 'balanced');
  assert.equal(switched.limits.maxConcurrency, 2);
  assert.equal(switched.requestedProfile, 'balanced');
  assert.ok(switched.transition.reasonCodes.includes('user-profile-change'));
});

test('loaded models: only idle, unpinned, unbusy, Shall-owned models are released, oldest first', () => {
  const models = [
    { id: 'owned-idle-old', owner: 'shall', idleMs: 300 * MINUTE },
    { id: 'owned-idle-new', owner: 'shall', idle: true, idleMs: 2 * MINUTE },
    { id: 'owned-by-time', owner: 'shall', lastUsedAt: new Date(NOW_MS - 180 * MINUTE).toISOString() },
    { id: 'owned-busy', owner: 'shall', busy: true, idle: true },
    { id: 'owned-pinned', owner: 'shall', pinned: true, idle: true },
    { id: 'owned-active', owner: 'shall', idle: false },
    { id: 'other-idle', owner: 'other', idle: true },
    { id: 'unknown-idle', idle: true },
  ];
  const report = evaluateResourceProfile(snapshot({ loadedModels: models }), { now: NOW, profile: 'balanced' });
  assert.equal(report.modelRuntime.observedModels, 8);
  assert.equal(report.modelRuntime.ownedModels, 6);
  assert.equal(report.modelRuntime.idleOwnedModels, 3);
  assert.equal(report.modelRuntime.releaseCount, 3);
  assert.deepEqual(report.releaseIdleModels, ['owned-idle-old', 'owned-by-time', 'owned-idle-new']);
  assert.deepEqual(report.modelRuntime.releaseIdleModelIds, report.releaseIdleModels);
  assert.deepEqual(report.integration.modelRuntime.releaseIdleModelIds, report.releaseIdleModels);
  for (const forbidden of ['owned-busy', 'owned-pinned', 'owned-active', 'other-idle', 'unknown-idle']) {
    assert.equal(report.releaseIdleModels.includes(forbidden), false, `${forbidden} must never be released`);
  }

  // Budget is respected: Quiet allows one warm model, so only the oldest idle owned model goes.
  const quiet = evaluateResourceProfile(snapshot({
    loadedModels: [
      { id: 'owned-idle-old', owner: 'shall', idleMs: 300 * MINUTE },
      { id: 'owned-idle-new', owner: 'shall', idle: true, idleMs: 2 * MINUTE },
    ],
  }), { now: NOW, profile: 'quiet' });
  assert.deepEqual(quiet.releaseIdleModels, ['owned-idle-old']);
  assert.equal(quiet.modelRuntime.releaseCount, 1);

  // Balanced keeps two warm models: with two idle owned models nothing is released.
  const withinBudget = evaluateResourceProfile(snapshot({
    loadedModels: [
      { id: 'owned-idle-old', owner: 'shall', idleMs: 300 * MINUTE },
      { id: 'owned-idle-new', owner: 'shall', idle: true, idleMs: 2 * MINUTE },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.deepEqual(withinBudget.releaseIdleModels, []);
  assert.equal(withinBudget.modelRuntime.releaseCount, 0);

  // A pinned model occupies budget but is never released; other idle owned models make room.
  const pinnedBudget = evaluateResourceProfile(snapshot({
    loadedModels: [
      { id: 'pinned-one', owner: 'shall', pinned: true, idle: true },
      { id: 'idle-one', owner: 'shall', idle: true },
      { id: 'idle-two', owner: 'shall', idleMs: 5 * 60 * MINUTE },
    ],
  }), { now: NOW, profile: 'quiet' });
  assert.deepEqual(pinnedBudget.releaseIdleModels, ['idle-two', 'idle-one']);

  // Low battery (Battery Saver) drops its warm-model budget to zero: all proven idle owned go.
  const low = evaluateResourceProfile(onBatterySnapshot(10, { loadedModels: models }), { now: NOW, profile: 'performance' });
  assert.equal(low.effectiveProfile, 'battery_saver');
  assert.equal(low.limits.maxLoadedModels, 0);
  assert.deepEqual(low.releaseIdleModels, ['owned-idle-old', 'owned-by-time', 'owned-idle-new']);

  // Thermal serious / memory critical likewise release only idle owned models.
  const thermal = evaluateResourceProfile(snapshot({ thermal: 'serious', loadedModels: models }), { now: NOW, profile: 'performance' });
  assert.equal(thermal.limits.maxLoadedModels, 0);
  assert.deepEqual(thermal.releaseIdleModels, ['owned-idle-old', 'owned-by-time', 'owned-idle-new']);

  // A busy / unpinned model with no idle proof is not released even when the budget is zero.
  const unproven = evaluateResourceProfile(snapshot({
    thermal: 'serious',
    loadedModels: [{ id: 'owned-no-proof', owner: 'shall' }, { id: 'owned-future', owner: 'shall', lastUsedAt: at(3_600) }],
  }), { now: NOW, profile: 'performance' });
  assert.deepEqual(unproven.releaseIdleModels, []);
  assert.equal(unproven.modelRuntime.idleOwnedModels, 0);

  // Missing or empty loadedModels is harmless.
  const noModels = evaluateResourceProfile(snapshot({ loadedModels: undefined }), { now: NOW, profile: 'battery_saver' });
  assert.deepEqual(noModels.releaseIdleModels, []);
  assert.equal(noModels.modelRuntime.observedModels, 0);
});

test('Travel Mode keep-awake: explicit opt-in only, AC only, time limited and reversible', () => {
  const travel = (options = {}) => evaluateResourceProfile(snapshot(), { now: NOW, profile: 'travel_mode', ...options });

  const off = travel();
  assert.equal(off.keepAwake.requested, false);
  assert.equal(off.keepAwake.active, false);
  assert.equal(off.keepAwake.reason, 'not-requested');
  assert.equal(off.keepAwake.expiresAt, null);
  assert.equal(off.keepAwake.onAcOnly, true);
  assert.equal(off.keepAwake.explicitOptInRequired, true);
  assert.equal(off.keepAwake.restoresPriorSleepBehavior, true);
  assert.deepEqual(off.keepAwake.restoreOn, ['manual-stop', 'expiry', 'ac-power-lost', 'profile-change', 'error']);
  assert.equal(off.state.keepAwake, null);

  const outside = evaluateResourceProfile(snapshot(), { now: NOW, profile: 'balanced', keepAwake: { enabled: true, minutes: 30 } });
  assert.equal(outside.keepAwake.active, false);
  assert.equal(outside.keepAwake.reason, 'profile-not-travel-mode');
  assert.equal(outside.state.keepAwake, null);

  const batteryOptIn = evaluateResourceProfile(onBatterySnapshot(80), { now: NOW, profile: 'travel_mode', keepAwake: { enabled: true, minutes: 30 } });
  assert.equal(batteryOptIn.keepAwake.active, false);
  assert.equal(batteryOptIn.keepAwake.reason, 'ac-power-required');
  assert.equal(batteryOptIn.state.keepAwake, null);

  const unknownPower = snapshot();
  delete unknownPower.power;
  const unknownOptIn = evaluateResourceProfile(unknownPower, { now: NOW, profile: 'travel_mode', keepAwake: { enabled: true, minutes: 30 } });
  assert.equal(unknownOptIn.keepAwake.active, false);
  assert.equal(unknownOptIn.keepAwake.reason, 'ac-power-unknown');
  assert.equal(unknownOptIn.state.keepAwake, null);

  const started = travel({ keepAwake: { enabled: true, minutes: 30 } });
  assert.equal(started.keepAwake.requested, true);
  assert.equal(started.keepAwake.active, true);
  assert.equal(started.keepAwake.reason, 'started');
  assert.equal(started.keepAwake.durationMinutes, 30);
  assert.equal(started.keepAwake.startedAt, NOW);
  assert.equal(started.keepAwake.expiresAt, at(30 * 60));
  assert.equal(started.state.keepAwake.expiresAt, at(30 * 60));
  assert.deepEqual(roundTrip(started), started);

  // The opt-in window is persisted through state; no option is needed to continue it.
  let continued = evaluateResourceProfile(snapshot(), { now: at(600), profile: 'travel_mode', state: started.state });
  assert.equal(continued.keepAwake.active, true);
  assert.equal(continued.keepAwake.reason, 'active');
  assert.equal(continued.keepAwake.expiresAt, at(30 * 60));
  assert.equal(continued.keepAwake.startedAt, NOW);

  // Re-requesting extends from the new start with the new explicit duration.
  const renewed = evaluateResourceProfile(snapshot(), { now: at(600), profile: 'travel_mode', state: started.state, keepAwake: { enabled: true, minutes: 60 } });
  assert.equal(renewed.keepAwake.active, true);
  assert.equal(renewed.keepAwake.reason, 'started');
  assert.equal(renewed.keepAwake.expiresAt, at(600 + 3600));
  assert.equal(renewed.keepAwake.durationMinutes, 60);

  // Explicit stop releases immediately.
  const stopped = evaluateResourceProfile(snapshot(), { now: at(700), profile: 'travel_mode', state: started.state, keepAwake: false });
  assert.equal(stopped.keepAwake.active, false);
  assert.equal(stopped.keepAwake.reason, 'stopped');
  assert.equal(stopped.keepAwake.expiresAt, null);
  assert.equal(stopped.state.keepAwake, null);

  // Expiry is judged against the injected clock and clears the window.
  const expired = evaluateResourceProfile(snapshot(), { now: at(30 * 60), profile: 'travel_mode', state: started.state });
  assert.equal(expired.keepAwake.active, false);
  assert.equal(expired.keepAwake.reason, 'expired');
  assert.equal(expired.keepAwake.expiresAt, null);
  assert.equal(expired.state.keepAwake, null);

  // AC loss releases the window and restores prior sleep behaviour.
  const acLost = evaluateResourceProfile(onBatterySnapshot(80), { now: at(600), profile: 'travel_mode', state: started.state });
  assert.equal(acLost.keepAwake.active, false);
  assert.equal(acLost.keepAwake.reason, 'ac-power-lost');
  assert.equal(acLost.state.keepAwake, null);
  assert.equal(acLost.keepAwake.restoresPriorSleepBehavior, true);

  // Unknown power also fails safe and releases the assertion.
  const powerGone = snapshot();
  delete powerGone.power;
  const powerUnknown = evaluateResourceProfile(powerGone, { now: at(600), profile: 'travel_mode', state: started.state });
  assert.equal(powerUnknown.keepAwake.active, false);
  assert.equal(powerUnknown.keepAwake.reason, 'ac-power-unknown');
  assert.equal(powerUnknown.state.keepAwake, null);

  // Leaving Travel Mode releases the assertion too.
  const profileChanged = evaluateResourceProfile(snapshot(), { now: at(600), profile: 'balanced', state: started.state });
  assert.equal(profileChanged.keepAwake.active, false);
  assert.equal(profileChanged.keepAwake.reason, 'profile-changed');
  assert.equal(profileChanged.state.keepAwake, null);

  // true is the shorthand opt-in with the bounded default duration (60 min).
  const shorthand = travel({ keepAwake: true });
  assert.equal(shorthand.keepAwake.active, true);
  assert.equal(shorthand.keepAwake.durationMinutes, 60);
  assert.equal(shorthand.keepAwake.expiresAt, at(3600));

  // Invalid durations and ambiguous opt-ins are rejected.
  for (const bad of [
    { enabled: true, minutes: 0 },
    { enabled: true, minutes: 241 },
    { enabled: true, minutes: 1.5 },
    { enabled: true, minutes: '30' },
    { minutes: 30 },
    { enabled: 'yes' },
  ]) {
    expectCode(() => travel({ keepAwake: bad }), 'resource-profile/invalid-input');
  }
  expectCode(() => travel({ keepAwake: 'yes' }), 'resource-profile/invalid-input');
});

test('policy: never kills processes, disables sleep or changes security; module has no I/O or OS imports', () => {
  for (const key of [
    'neverKillsProcesses', 'neverKillsUnrelatedApps', 'neverDisablesSystemSleep',
    'neverChangesSecuritySettings', 'neverMutatesSystemSettings', 'onlyReleasesIdleOwnedModels',
    'reductionsApplyImmediately', 'relaxationsRequireCooldownAndSustainedRecovery',
    'keepAwakeRequiresExplicitOptInAndConfirmedAc', 'keepAwakeIsTimeLimitedAndReversible', 'missingFactsFailSafe',
  ]) {
    assert.equal(RESOURCE_PROFILE_POLICY[key], true, `${key} must be guaranteed`);
  }
  const report = evaluateResourceProfile(snapshot(), { now: NOW, profile: 'balanced' });
  assert.deepEqual(report.policy, { ...RESOURCE_PROFILE_POLICY });

  const src = readFileSync(new URL('../src/resourceProfiles.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false, 'module must not import anything');
  assert.equal(/child_process|process\.kill|execFile|spawnSync|\.kill\s*\(/.test(src), false, 'module must not kill or exec');
  assert.equal(/writeFile|fetch\s*\(|pmset|caffeinate|osascript|networksetup|childProcess/.test(src), false, 'module must not probe or mutate the OS');
  assert.equal(/Date\.now\s*\(/.test(src.replace('if (options.now === undefined) return Date.now();', '')), false, 'clock comes only from injected options.now (or explicit default)');

  // Release list can only ever contain Shall-owned idle model ids.
  const models = [
    { id: 'owned-a', owner: 'shall', idle: true },
    { id: 'other-a', owner: 'other', idle: true },
    { id: 'unknown-a', idle: true },
  ];
  const withModels = evaluateResourceProfile(snapshot({ thermal: 'critical', loadedModels: models }), { now: NOW, profile: 'performance' });
  assert.deepEqual(withModels.releaseIdleModels, ['owned-a']);
  assert.equal(withModels.policy.neverKillsProcesses, true);
  assert.equal(withModels.policy.neverDisablesSystemSleep, true);
  assert.equal(withModels.policy.neverChangesSecuritySettings, true);
});

test('integration hints mirror the applied limits and profile aliases resolve to canonical ids', () => {
  const report = evaluateResourceProfile(snapshot({ loadedModels: [{ id: 'm', owner: 'shall', idle: true }] }), { now: NOW, profile: 'performance' });
  assert.deepEqual(report.integration.scheduler, {
    maxConcurrency: report.limits.maxConcurrency,
    cpuShare: report.limits.cpuShare,
    postponeIndexing: report.limits.postponeIndexing,
  });
  assert.deepEqual(report.integration.modelRuntime.releaseIdleModelIds, report.releaseIdleModels);
  assert.equal(report.integration.modelRuntime.maxLoadedModels, report.limits.maxLoadedModels);
  assert.equal(report.integration.modelRuntime.modelIdleMs, report.modelRuntime.modelIdleMs);
  assert.equal(report.integration.indexing.postpone, report.indexing.postpone);
  assert.equal(typeof report.integration.note, 'string');
  assert.notEqual(report.integration.note, '');

  const aliases = {
    'Battery Saver': 'battery_saver',
    'battery-saver': 'battery_saver',
    batterySaver: 'battery_saver',
    'Game Development': 'game_development',
    'game-development': 'game_development',
    'Night Shift': 'night_shift',
    'Travel Mode': 'travel_mode',
    travelMode: 'travel_mode',
    'Custom': 'custom',
  };
  for (const [alias, canonical] of Object.entries(aliases)) {
    const resolved = evaluateResourceProfile(snapshot(), { now: NOW, profile: alias });
    assert.equal(resolved.requestedProfile, canonical, `${alias} -> ${canonical}`);
    assert.equal(resolved.state.requestedProfile, canonical);
  }
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, profile: 'turbo' }), 'resource-profile/invalid-profile');
});

test('Custom profile: validated customPolicy, persisted state, explicit change is immediate', () => {
  const defaults = evaluateResourceProfile(snapshot(), { now: NOW, profile: 'custom' });
  assert.deepEqual(defaults.limits, {
    maxConcurrency: RESOURCE_PROFILE_CUSTOM_DEFAULTS.maxConcurrency,
    cpuShare: RESOURCE_PROFILE_CUSTOM_DEFAULTS.cpuShare,
    maxLoadedModels: RESOURCE_PROFILE_CUSTOM_DEFAULTS.maxLoadedModels,
    postponeIndexing: false,
  });
  assert.equal(defaults.profile.id, 'custom');
  assert.equal(defaults.profile.label, 'Custom');

  const custom = evaluateResourceProfile(snapshot(), {
    now: NOW,
    profile: 'custom',
    customPolicy: { maxConcurrency: 5, cpuShare: 0.6, maxLoadedModels: 3, indexing: 'deferred', modelIdleMs: 5 * MINUTE },
  });
  assert.equal(custom.effectiveProfile, 'custom');
  assert.deepEqual(custom.limits, { maxConcurrency: 5, cpuShare: 0.6, maxLoadedModels: 3, postponeIndexing: true });
  assert.equal(custom.indexing.postpone, true);
  assert.equal(custom.modelRuntime.modelIdleMs, 5 * MINUTE);

  // State remembers the custom policy when the next call omits it.
  const persisted = evaluateResourceProfile(snapshot(), { now: at(60), state: custom.state });
  assert.equal(persisted.requestedProfile, 'custom');
  assert.equal(persisted.limits.maxConcurrency, 5);
  assert.equal(persisted.limits.cpuShare, 0.6);
  assert.equal(persisted.modelRuntime.modelIdleMs, 5 * MINUTE);
  assert.equal(persisted.transition.type, 'none');

  // Changing the Custom policy is explicit user intent: applied immediately.
  const constrained = evaluateResourceProfile(snapshot({ thermal: 'serious' }), {
    now: at(0), profile: 'custom', customPolicy: { maxConcurrency: 5, cpuShare: 0.6 },
  });
  assert.equal(constrained.limits.maxConcurrency, 1);
  const raised = evaluateResourceProfile(snapshot(), {
    now: at(5), state: constrained.state, customPolicy: { maxConcurrency: 6, cpuShare: 0.6 },
  });
  assert.equal(raised.transition.type, 'user-profile-change');
  assert.equal(raised.transition.changed, true);
  assert.equal(raised.limits.maxConcurrency, 6);
  assert.equal(raised.state.customPolicy.maxConcurrency, 6);

  // Safety caps still apply to Custom.
  const constrainedCustom = evaluateResourceProfile(snapshot({ memory: { pressure: 'critical' } }), {
    now: NOW, profile: 'custom', customPolicy: { maxConcurrency: 8, cpuShare: 0.9, maxLoadedModels: 4 },
  });
  assert.equal(constrainedCustom.limits.maxConcurrency, 1);
  assert.equal(constrainedCustom.limits.maxLoadedModels, 0);

  for (const bad of [
    { maxConcurrency: 0 },
    { maxConcurrency: 17 },
    { maxConcurrency: 1.5 },
    { cpuShare: 0 },
    { cpuShare: 1.1 },
    { indexing: 'later' },
    { maxLoadedModels: -1 },
    { modelIdleMs: -5 },
    { unknownKey: true },
  ]) {
    expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, profile: 'custom', customPolicy: bad }), 'resource-profile/invalid-custom-policy');
  }
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, profile: 'custom', customPolicy: 'fast' }), 'resource-profile/invalid-custom-policy');
});

test('deterministic and pure: frozen inputs, clock forms, JSON round-trip, previous state untouched', () => {
  const input = deepFreeze(snapshot({
    loadedModels: [{ id: 'owned-a', owner: 'shall', idle: true }, { id: 'other-a', owner: 'other', idle: true }],
  }));
  const options = deepFreeze({ now: NOW, profile: 'performance' });
  const first = evaluateResourceProfile(input, options);
  const second = evaluateResourceProfile(input, options);
  assert.deepEqual(first, second);
  assert.deepEqual(roundTrip(first), first);

  assert.deepEqual(
    evaluateResourceProfile(input, { now: NOW, profile: 'performance' }),
    evaluateResourceProfile(input, { now: NOW_MS, profile: 'performance' }),
  );
  assert.deepEqual(
    evaluateResourceProfile(input, { now: NOW, profile: 'performance' }),
    evaluateResourceProfile(input, { now: new Date(NOW_MS), profile: 'performance' }),
  );
  assert.deepEqual(objectKeyOrder(first), objectKeyOrder(evaluateResourceProfile(input, { now: NOW_MS, profile: 'performance' })));

  assert.ok(Object.isFrozen(input));
  assert.ok(Object.isFrozen(options));
  const state = deepFreeze(first.state);
  const before = JSON.stringify(state);
  const next = evaluateResourceProfile(input, { now: at(10), profile: 'performance', state });
  assert.equal(JSON.stringify(state), before, 'previous state must not be mutated');
  assert.equal(next.state.updatedAt, at(10));
  assert.equal(next.transition.type, 'none');
  assert.deepEqual(roundTrip(next), next);

  // A JSON round-tripped state behaves exactly like the original object.
  const fromJson = evaluateResourceProfile(input, { now: at(10), profile: 'performance', state: JSON.parse(JSON.stringify(state)) });
  assert.deepEqual(fromJson, next);
  assert.equal(next.generatedAt, at(10));

  // The evaluator is deterministic across runs even when state is omitted again.
  const emptyAgain = evaluateResourceProfile({}, { now: NOW });
  assert.deepEqual(emptyAgain, evaluateResourceProfile({}, { now: NOW }));
});

function objectKeyOrder(value) {
  if (Array.isArray(value)) return value.map(objectKeyOrder);
  if (value && typeof value === 'object') {
    return Object.keys(value).map((key) => [key, objectKeyOrder(value[key])]);
  }
  return value;
}

test('state validation: round-trips valid state and rejects tampered state or invalid arguments by code', () => {
  const report = evaluateResourceProfile(snapshot({ thermal: 'serious' }), { now: NOW, profile: 'performance' });
  assert.equal(report.state.format, RESOURCE_PROFILE_STATE_FORMAT);
  assert.equal(report.state.version, RESOURCE_PROFILE_STATE_VERSION);
  assert.equal(assertResourceProfileState(report.state), report.state);
  assert.deepEqual(parseResourceProfileState(JSON.stringify(report.state)), report.state);

  const tampered = [
    { ...report.state, format: 'other' },
    { ...report.state, version: 2 },
    { ...report.state, requestedProfile: 'turbo' },
    { ...report.state, effectiveProfile: 'turbo' },
    { ...report.state, batterySaver: 'yes' },
    { ...report.state, limits: { ...report.state.limits, maxConcurrency: 0 } },
    { ...report.state, limits: { ...report.state.limits, cpuShare: 0 } },
    { ...report.state, limits: { ...report.state.limits, maxLoadedModels: -1 } },
    { ...report.state, limits: { ...report.state.limits, postponeIndexing: 'no' } },
    { ...report.state, customPolicy: null },
    { ...report.state, changedAt: 'not-a-date' },
    { ...report.state, cooldownUntil: 'not-a-date' },
    { ...report.state, updatedAt: null },
    { ...report.state, pending: { since: 'nope', effectiveProfile: 'performance', limits: report.state.limits } },
    { ...report.state, pending: { since: NOW, effectiveProfile: 'turbo', limits: report.state.limits } },
    { ...report.state, pending: { since: NOW, effectiveProfile: 'performance', limits: { ...report.state.limits, maxConcurrency: 0 } } },
    { ...report.state, keepAwake: { startedAt: NOW, expiresAt: 'nope', durationMinutes: 30 } },
    { ...report.state, keepAwake: { startedAt: NOW, expiresAt: at(1800), durationMinutes: 900 } },
  ];
  for (const bad of tampered) {
    expectCode(() => assertResourceProfileState(bad), 'resource-profile/invalid-state');
    expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, state: bad }), 'resource-profile/invalid-state');
  }
  for (const bad of [null, {}, 'state', [], 5]) {
    expectCode(() => assertResourceProfileState(bad), 'resource-profile/invalid-state');
  }
  expectCode(() => parseResourceProfileState('{'), 'resource-profile/invalid-state');
  expectCode(() => parseResourceProfileState('{}'), 'resource-profile/invalid-state');
  expectCode(() => parseResourceProfileState(42), 'resource-profile/invalid-state');

  // A valid pending object is accepted.
  const holding = evaluateResourceProfile(snapshot(), { now: at(10), profile: 'performance', state: report.state });
  assert.equal(holding.state.pending !== null, true);
  assert.equal(assertResourceProfileState(holding.state), holding.state);

  expectCode(() => evaluateResourceProfile(null, { now: NOW }), 'resource-profile/invalid-input');
  expectCode(() => evaluateResourceProfile([], { now: NOW }), 'resource-profile/invalid-input');
  expectCode(() => evaluateResourceProfile(snapshot(), null), 'resource-profile/invalid-input');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: 'not-a-time' }), 'resource-profile/invalid-input');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, profile: 'nope' }), 'resource-profile/invalid-profile');
});

test('threshold overrides move boundaries, validate strictly and allow zero cooldown/sustain', () => {
  const battery = onBatterySnapshot(35);
  const normal = evaluateResourceProfile(battery, { now: NOW, profile: 'performance' });
  assert.equal(normal.effectiveProfile, 'performance');
  const stricter = evaluateResourceProfile(battery, {
    now: NOW, profile: 'performance',
    thresholds: { lowBatteryEnterPercent: 40, lowBatteryExitPercent: 50 },
  });
  assert.equal(stricter.effectiveProfile, 'battery_saver');
  assert.equal(stricter.autoDowngraded, true);

  const batteryCap = evaluateResourceProfile(onBatterySnapshot(80), {
    now: NOW, profile: 'performance', thresholds: { onBatteryMaxConcurrency: 1 },
  });
  assert.equal(batteryCap.limits.maxConcurrency, 1);

  const cpu = evaluateResourceProfile(snapshot({ cpu: { count: 8, loadAverage1m: 6 } }), {
    now: NOW, profile: 'performance', thresholds: { cpuLoadPerCoreCaution: 0.5 },
  });
  assert.equal(cpu.limits.maxConcurrency, 2);
  assert.ok(cpu.pressure.reasonCodes.includes('cpu-load-caution'));

  const disk = evaluateResourceProfile(snapshot({ disk: { freeBytes: 20 * GIB, totalBytes: 1000 * GIB } }), {
    now: NOW, profile: 'performance', thresholds: { minDiskFreeBytes: 30 * GIB },
  });
  assert.equal(disk.limits.maxConcurrency, 1);
  assert.ok(disk.pressure.reasonCodes.includes('disk-low'));

  const thresholds = { cooldownMs: 0, relaxSustainMs: 0 };
  let relaxed = evaluateResourceProfile(snapshot({ thermal: 'serious' }), { now: at(0), profile: 'performance', thresholds });
  relaxed = evaluateResourceProfile(snapshot(), { now: at(1), profile: 'performance', thresholds, state: relaxed.state });
  assert.equal(relaxed.transition.type, 'relax');
  assert.equal(relaxed.limits.maxConcurrency, 4);

  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: { unknown: 1 } }), 'resource-profile/invalid-thresholds');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: { lowBatteryEnterPercent: 101 } }), 'resource-profile/invalid-thresholds');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: { lowBatteryEnterPercent: 40, lowBatteryExitPercent: 30 } }), 'resource-profile/invalid-thresholds');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: { cpuLoadPerCoreCaution: 2, cpuLoadPerCoreCritical: 1 } }), 'resource-profile/invalid-thresholds');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: { cooldownMs: -1 } }), 'resource-profile/invalid-thresholds');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: { onBatteryMaxConcurrency: 0 } }), 'resource-profile/invalid-thresholds');
  expectCode(() => evaluateResourceProfile(snapshot(), { now: NOW, thresholds: null }), 'resource-profile/invalid-thresholds');
});

test('fact aliases from sampleResources() normalise to the same decision as the nested contract', () => {
  const flat = {
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: false },
    thermal: { state: 'serious' },
    cpuCount: 8,
    loadAverage1m: 12,
    memoryPressure: { level: 'warning', freePercent: 20 },
    swapUsedBytes: 90,
    swapTotalBytes: 100,
    swapGrowthBytes: 1,
    diskFreeBytes: 1 * GIB,
    diskTotalBytes: 100 * GIB,
  };
  const report = evaluateResourceProfile(flat, { now: NOW, profile: 'performance' });
  assert.equal(report.facts.thermal, 'serious');
  assert.equal(report.facts.memory.pressure, 'warning');
  assert.equal(report.facts.cpu.count, 8);
  assert.equal(report.facts.cpu.loadAverage1m, 12);
  assert.equal(report.facts.swap.totalBytes, 100);
  assert.equal(report.facts.disk.totalBytes, 100 * GIB);
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.limits.postponeIndexing, true);

  // `power.source` is an accepted alias for onAc.
  const source = evaluateResourceProfile(snapshot({ power: { source: 'battery' }, battery: { present: true, percent: 90, charging: false } }), { now: NOW, profile: 'balanced' });
  assert.equal(source.facts.power.onAc, false);
  assert.equal(source.limits.maxConcurrency, 2);
  assert.ok(source.pressure.reasonCodes.includes('on-battery'));
});

test('matrix: limits stay within profile bounds, floors hold, and released ids are always owned+idle', () => {
  const scenarios = [
    ['nominal', snapshot()],
    ['empty', {}],
    ['battery low', onBatterySnapshot(12)],
    ['thermal serious', snapshot({ thermal: 'serious' })],
    ['thermal critical', snapshot({ thermal: 'critical' })],
    ['memory critical', snapshot({ memory: { pressure: 'critical' } })],
    ['cpu critical', snapshot({ cpu: { count: 4, loadAverage1m: 9 } })],
    ['disk low', snapshot({ disk: { freeBytes: GIB, totalBytes: 100 * GIB } })],
    ['compiling', snapshot({ compilation: { active: true } })],
    ['fragile models', snapshot({ thermal: 'critical', loadedModels: [{ id: 'm1', owner: 'shall', idle: true }, { id: 'm2', owner: 'other', idle: true }] })],
  ];
  const validProfileIds = new Set(RESOURCE_PROFILE_IDS);
  for (const [name, facts] of scenarios) {
    for (const id of RESOURCE_PROFILE_IDS) {
      const report = evaluateResourceProfile(facts, { now: NOW, profile: id });
      assert.equal(validProfileIds.has(report.effectiveProfile), true, `${name}/${id}: effective profile is known`);
      assert.equal(validProfileIds.has(report.requestedProfile), true, `${name}/${id}: requested profile is known`);
      assert.ok(Number.isInteger(report.limits.maxConcurrency));
      assert.ok(report.limits.maxConcurrency >= 1, `${name}/${id}: never below one slot`);
      assert.ok(report.limits.maxConcurrency <= RESOURCE_PROFILES[id].maxConcurrency, `${name}/${id}: never above the preset`);
      assert.ok(report.limits.cpuShare > 0 && report.limits.cpuShare <= 1);
      assert.ok(report.limits.maxLoadedModels >= 0 && report.limits.maxLoadedModels <= RESOURCE_PROFILES[id].maxLoadedModels);
      assert.equal(typeof report.limits.postponeIndexing, 'boolean');
      if (!report.factsComplete) assert.equal(report.limits.maxConcurrency, 1, `${name}/${id}: missing facts keep one slot`);
      for (const modelId of report.releaseIdleModels) {
        const model = report.facts.loadedModels.find((entry) => entry.id === modelId);
        assert.ok(model, `${name}/${id}: released model exists in facts`);
        assert.equal(model.owner, 'shall', `${name}/${id}: only Shall-owned models are released`);
        assert.equal(model.pinned, false);
        assert.equal(model.busy, false);
        assert.notEqual(model.idle, false);
      }
      assert.equal(report.integration.scheduler.maxConcurrency, report.limits.maxConcurrency);
      assert.deepEqual(report.integration.modelRuntime.releaseIdleModelIds, report.releaseIdleModels);
      assert.deepEqual(roundTrip(report), report);
      assert.equal(assertResourceProfileState(report.state), report.state);
      assert.equal(report.keepAwake.active, false, `${name}/${id}: no keep-awake without opt-in`);
    }
  }
});
