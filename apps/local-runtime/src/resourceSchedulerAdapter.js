// V6.5 §O02 — resource-profile → scheduler adapter (local-runtime host helper).
//
// Builds the `resourceProfile` option consumed by DurablePromptScheduler from:
//   - a host resource sample (the existing sampleResources() unless injected),
//   - host facts the sampler does not cover (power, battery, thermal,
//     compilation, loadedModels) supplied by the host through `facts`,
//   - the pure evaluateResourceProfile() evaluator from shall-product,
//   - a small JSON state file for cooldown/hysteresis persistence across restarts.
//
// `collect` and `facts` are injection points: this module NEVER probes the OS
// on its own and tests never touch real power/thermal state. In production the
// host passes a read-only real probe for power/battery/thermal; when a fact is
// missing the evaluator itself fails safe (one slot, indexing postponed).
//
// This adapter never kills a process, unloads a model or sleeps. It returns
// scheduler limits only. Model-release ids and the indexing-postpone flag are
// surfaced through scheduler.resourceStatus().resourceProfile for the owning
// model runtime / indexing worker to apply.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sampleResources } from '@shall/shall-execute';
import {
  evaluateResourceProfile,
  parseResourceProfileState,
} from '../../../packages/shall-product/src/resourceProfiles.js';

export const RESOURCE_PROFILE_SCHEDULER_STATE_FILE = 'resource-profile-state.json';
const DEFAULT_SAMPLE_INTERVAL_MS = 5_000;
const DEFAULT_FACTS_INTERVAL_MS = 5_000;

export function resourceProfileStatePath(dataDir) {
  return join(dataDir, RESOURCE_PROFILE_SCHEDULER_STATE_FILE);
}

function describeError(error) {
  try {
    return error && typeof error.message === 'string' ? error.message.slice(0, 240) : String(error);
  } catch {
    return 'unknown error';
  }
}

/** State equality independent of the informational `updatedAt` stamp, so the
 *  state file is only rewritten when cooldown/hysteresis content really moved. */
function stateDigest(state) {
  if (!state || typeof state !== 'object') return null;
  const copy = { ...state };
  delete copy.updatedAt;
  return JSON.stringify(copy);
}

/**
 * Create the `resourceProfile` option for DurablePromptScheduler.
 *
 * @param {object} [options]
 * @param {string} [options.profile]  requested profile id/label (evaluator resolves aliases)
 * @param {object} [options.state]    previously persisted report.state (overrides the file)
 * @param {string} [options.dataDir]  persist state beside runtime data (default file name below)
 * @param {string} [options.statePath] explicit state file path (or pass null to disable)
 * @param {Function|object} [options.facts] host facts: power, battery, thermal, compilation, loadedModels
 * @param {Function} [options.collect] sample provider override for sampleResources()
 * @param {number} [options.sampleIntervalMs] reuse cadence for `collect` when no scheduler sample exists
 * @param {number} [options.factsIntervalMs] reuse cadence for `facts`
 * @param {object} [options.customPolicy] forwarded to the evaluator (profile 'custom')
 * @param {object} [options.thresholds]   forwarded to the evaluator
 * @param {object|boolean} [options.keepAwake] forwarded to the evaluator (explicit opt-in only)
 * @param {Function} [options.evaluate] evaluator override (tests / embedding); default evaluateResourceProfile
 */
export function createResourceSchedulerProfile(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const risks = [];

  let statePath = opts.statePath;
  if (statePath === undefined && typeof opts.dataDir === 'string' && opts.dataDir) {
    statePath = resourceProfileStatePath(opts.dataDir);
  }
  if (statePath !== undefined && statePath !== null
      && (typeof statePath !== 'string' || statePath.length === 0)) {
    risks.push('resourceSchedulerProfile.statePath is invalid; state persistence is disabled.');
    statePath = null;
  }
  if (statePath === null) statePath = undefined;

  let state = opts.state && typeof opts.state === 'object' ? opts.state : null;
  if (state === null && typeof statePath === 'string') {
    try {
      state = parseResourceProfileState(readFileSync(statePath, 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        risks.push(`Persisted resource profile state at ${statePath} could not be restored (${describeError(error)}); starting fresh (the evaluator holds at one slot until it re-learns).`);
      }
      state = null;
    }
  }

  const collect = typeof opts.collect === 'function'
    ? opts.collect
    : ({ now, previousSample }) => sampleResources({
        now: () => now,
        previousSwapUsedBytes: Number.isFinite(previousSample?.swapUsedBytes)
          ? previousSample.swapUsedBytes
          : undefined,
      });

  let factsProvider = opts.facts ?? opts.hostFacts;
  if (factsProvider !== undefined && factsProvider !== null && typeof factsProvider !== 'function'
      && (typeof factsProvider !== 'object' || Array.isArray(factsProvider))) {
    risks.push('resourceSchedulerProfile.facts must be an object or function; host facts are treated as missing (fail-safe).');
    factsProvider = undefined;
  }
  if (factsProvider === null) factsProvider = undefined;

  const sampleIntervalMs = Number.isFinite(opts.sampleIntervalMs) && opts.sampleIntervalMs >= 0
    ? opts.sampleIntervalMs
    : DEFAULT_SAMPLE_INTERVAL_MS;
  const factsIntervalMs = Number.isFinite(opts.factsIntervalMs) && opts.factsIntervalMs >= 0
    ? opts.factsIntervalMs
    : DEFAULT_FACTS_INTERVAL_MS;

  let lastCollected = null;
  let lastCollectedAt = null;
  let cachedFacts = { at: null, sample: null, value: null };

  // Snapshot provider called by the scheduler (synchronously, once per gate).
  const snapshot = (ctx = {}) => {
    const now = typeof ctx.now === 'number' && Number.isFinite(ctx.now) ? ctx.now : Date.now();

    let base;
    if (ctx.sample && typeof ctx.sample === 'object') {
      base = ctx.sample;
    } else if (lastCollected && lastCollectedAt !== null && sampleIntervalMs > 0
        && now >= lastCollectedAt && now - lastCollectedAt < sampleIntervalMs) {
      base = lastCollected;
    } else {
      const sampled = collect({ now, previousSample: lastCollected, scheduler: ctx.scheduler });
      if (sampled && typeof sampled.then === 'function') {
        try { sampled.then(() => {}, () => {}); } catch { /* ignore thenable faults */ }
        throw new Error('resource profile sample collector must be synchronous');
      }
      if (!sampled || typeof sampled !== 'object' || Array.isArray(sampled)) {
        throw new Error('resource profile sample collector did not return an object');
      }
      lastCollected = sampled;
      lastCollectedAt = now;
      base = sampled;
    }

    let extra;
    const reuseFacts = cachedFacts.at !== null && (
      cachedFacts.sample === base
      || (factsIntervalMs > 0 && now >= cachedFacts.at && now - cachedFacts.at < factsIntervalMs)
    );
    if (reuseFacts) {
      extra = cachedFacts.value;
    } else {
      extra = typeof factsProvider === 'function'
        ? factsProvider({ now, sample: base, scheduler: ctx.scheduler })
        : (factsProvider ?? {});
      if (extra && typeof extra.then === 'function') {
        try { extra.then(() => {}, () => {}); } catch { /* ignore thenable faults */ }
        throw new Error('resource profile facts provider must be synchronous');
      }
      if (extra === null || typeof extra !== 'object' || Array.isArray(extra)) {
        throw new Error('resource profile facts provider must return an object');
      }
      cachedFacts = { at: now, sample: base, value: extra };
    }
    return { ...base, ...extra };
  };

  let lastDigest = stateDigest(state);
  const onState = (nextState) => {
    const digest = stateDigest(nextState);
    if (digest === lastDigest) return;
    lastDigest = digest;
    if (typeof statePath !== 'string') return;
    mkdirSync(dirname(statePath), { recursive: true });
    const tmp = `${statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(nextState)}\n`, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, statePath);
  };

  const option = {
    enabled: true,
    profile: opts.profile,
    snapshot,
    state,
    onState,
    risks,
    evaluate: typeof opts.evaluate === 'function' ? opts.evaluate : evaluateResourceProfile,
  };
  if (opts.evaluate !== undefined && typeof opts.evaluate !== 'function') {
    risks.push('resourceSchedulerProfile.evaluate must be a function; using evaluateResourceProfile.');
  }
  if (opts.customPolicy !== undefined) option.customPolicy = opts.customPolicy;
  if (opts.thresholds !== undefined) option.thresholds = opts.thresholds;
  if (opts.keepAwake !== undefined) option.keepAwake = opts.keepAwake;
  return option;
}
