// Durable prompt scheduler backed by the canonical store.
//
// This replaces the previous process-local array + single worker. Claims are
// atomic rows in prompt_runs, protected by owner leases and heartbeats. It
// supports bounded concurrency, per-project limits, least-recently-served
// project fairness inside a priority band, cancellation, and crash recovery.
//
// Cezar remains the authoritative upstream engineering/task engine. Prompt
// runs are the chat-to-execution bridge and share the same work_items and
// checkpoints; this scheduler never creates a second task store.

import { randomUUID } from 'node:crypto';
import { sampleResources, recommendConcurrency } from './resources.js';
// V6.5 §O02 resource-profile wiring. The pure evaluator is imported directly
// (like the product-layer services in app.js); it has no I/O and never touches
// process, sleep or security state. It returns limits; this scheduler only
// applies the concurrency ceiling.
import { evaluateResourceProfile } from '../../shall-product/src/resourceProfiles.js';
// V7.1 P0 archive boundary: the authoritative claim query must never pick a
// prompt whose project/workspace/conversation (or owner-scoped tree folder) is
// archived. The canonical project/conversation filters stay in SQL below; the
// workspace-lifecycle and overlay-ancestor checks use the shared DB reader.
import {
  promptDestinationArchiveState, promptInitiatingUserId,
} from '../../shall-product/src/promptDestinationArchive.js';
// V6.5 local tools: the persisted per-prompt tool selection lives in
// prompt_runs.metadata_json. It is parsed here (pure, no I/O) and handed to
// the worker in its execution context; enforcement happens inside the worker.
import { toolPolicyFromMetadata } from './toolPolicy.js';

const PRIORITY = { critical: 0, high: 1, medium: 2, low: 3 };
const TERMINAL = new Set(['completed', 'failed', 'blocked', 'waiting', 'cancelled']);
const PAUSED_REASONS = new Set(['shutdown']);
const DEFAULT_RESOURCE_SAMPLE_INTERVAL_MS = 5_000;
// Probing the machine can invoke bounded OS commands. Never let a misconfigured
// interval turn the scheduler into a tight sampling loop.
const MIN_RESOURCE_SAMPLE_INTERVAL_MS = 1_000;
const RESOURCE_LIMIT_ALIASES = [
  ['reserveBytes', 'memoryReserveBytes'],
  ['perRunBytes', 'memoryPerRunBytes'],
  ['perModelBytes', 'memoryPerActiveModelBytes'],
];
// V6.4 §O02 idle-model release consumer controls. A successful report with
// release ids can request an injected releaser; the same id set is not retried
// before its cooldown, and a completed release is not repeated in a tight loop.
const MODEL_RELEASE_SUCCESS_MIN_INTERVAL_MS = 1_000;
const MODEL_RELEASE_SKIP_MIN_INTERVAL_MS = 30_000;
const MODEL_RELEASE_ERROR_FALLBACK_MS = 30_000;
const MODEL_RELEASE_MAX_REPORTED_ERRORS = 20;

function iso(ts) { return new Date(ts).toISOString(); }
function addMs(now, ms) { return new Date(now + ms).toISOString(); }

/** Compare evaluator states ignoring the informational `updatedAt` stamp so a
 *  persistence callback is only invoked when cooldown/hysteresis content moved. */
function comparableProfileState(state) {
  if (!state || typeof state !== 'object') return null;
  const copy = { ...state };
  delete copy.updatedAt;
  return JSON.stringify(copy);
}

function describeResourceError(error) {
  try {
    const raw = error && typeof error === 'object' && typeof error.message === 'string'
      ? error.message
      : String(error);
    const firstLine = raw.split(/\r?\n/, 1)[0].trim();
    return (firstLine || 'unknown error').slice(0, 240);
  } catch {
    return 'unknown error';
  }
}

function resourceStringList(value) {
  if (typeof value === 'string') return value ? [value] : [];
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string' && item);
  return [];
}

/** Unique, non-empty model ids in report order (the evaluator already sorts). */
function resourceIdList(value) {
  const ids = [];
  if (!Array.isArray(value)) return ids;
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function modelReleaseErrorList(value) {
  const errors = [];
  if (!Array.isArray(value)) return errors;
  for (const item of value.slice(0, MODEL_RELEASE_MAX_REPORTED_ERRORS)) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id ? item.id.slice(0, 200) : null;
    const error = describeResourceError(item.error).slice(0, 240);
    errors.push({ id, error });
  }
  return errors;
}

function emptyModelReleaseState(configured = false) {
  return {
    configured,
    inFlight: false,
    attempts: 0,
    completed: 0,
    failed: 0,
    lastAttemptAt: null,
    lastCompletedAt: null,
    lastRequestedKey: null,
    lastRequestedIds: [],
    lastReleasedIds: [],
    lastSkippedIds: [],
    lastErrors: [],
    lastError: null,
    nextAttemptAt: null,
  };
}

function normalizeResourceLimits(raw) {
  const limits = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  for (const [alias, canonical] of RESOURCE_LIMIT_ALIASES) {
    if (limits[canonical] === undefined && limits[alias] !== undefined) limits[canonical] = limits[alias];
    delete limits[alias];
  }
  return limits;
}

/** Hard ceilings declared by `limits.max` / `limits.maxConcurrency`, mirroring
 *  the invalid-value rule in resources.js: an invalid hard limit means 1. */
function explicitHardCeiling(limits) {
  let ceiling = Infinity;
  for (const key of ['max', 'maxConcurrency']) {
    const value = limits[key];
    if (value === undefined) continue;
    if (Number.isInteger(value) && value >= 0) ceiling = Math.min(ceiling, value);
    else ceiling = Math.min(ceiling, 1);
  }
  return ceiling;
}

export class DurablePromptScheduler {
  constructor({
    db, worker, concurrency = 2, perProjectConcurrency = 1, pollMs = 500,
    leaseMs = 15_000, heartbeatMs = Math.min(5_000, Math.max(500, Math.floor(leaseMs / 3))),
    monitorMs = 250, ownerId = `worker_${process.pid}_${randomUUID().slice(0, 8)}`, now = () => Date.now(),
    resourcePolicy, resourceProfile,
  }) {
    if (!db || typeof worker !== 'function') throw new Error('DurablePromptScheduler requires db and worker');
    this.db = db;
    this.worker = worker;
    this.concurrency = Math.max(1, concurrency);
    this.perProjectConcurrency = Math.max(1, perProjectConcurrency);
    this.pollMs = pollMs;
    this.leaseMs = leaseMs;
    this.heartbeatMs = heartbeatMs;
    this.monitorMs = monitorMs;
    this.ownerId = ownerId;
    this.now = now;
    this.active = new Map();
    this.started = false;
    this.stopping = false;
    this.timer = null;
    this.idleWaiters = [];
    this.resource = {
      policy: null,
      configRisks: [],
      lastSampleAt: null,
      sampleCount: 0,
      sample: null,
      lastError: null,
      clockError: null,
      recommendation: null,
      effectiveConcurrency: this.concurrency,
      extraReasons: [],
      extraRisks: [],
      activeModelsResolved: 0,
    };
    this.resourceProfile = {
      config: null,
      risks: [],
      evaluationCount: 0,
      lastError: null,
      report: null,
      state: null,
      profileCap: null,
      cpuShareCap: null,
      effectiveCap: null,
      modelRelease: emptyModelReleaseState(false),
    };
    this.#installResourcePolicy(resourcePolicy);
    this.#installResourceProfile(resourceProfile);
  }

  start() {
    if (this.started) return this;
    this.started = true;
    this.stopping = false;
    // Sample afresh on every start; a sample taken before a stop may be stale.
    if (this.resource.policy) this.resource.lastSampleAt = null;
    this.recoverExpired();
    this.kick();
    return this;
  }

  /**
   * Install, replace, or disable (null / {enabled:false}) the resource policy.
   * Sampling state is reset; the next tick re-samples before claiming.
   * Never samples synchronously from this method (so it is safe after stop).
   */
  setResourcePolicy(resourcePolicy) {
    this.#installResourcePolicy(resourcePolicy);
    if (this.started && !this.stopping) this.kick();
    return this.resourceStatus();
  }

  /**
   * Install, replace, or disable (null / {enabled:false}) the resource-profile
   * evaluator. The evaluator is pure and caller-supplied-snapshot driven; this
   * scheduler only applies its concurrency ceiling (never raises) and surfaces
   * its CPU-share / indexing / model-runtime hints through resourceStatus().
   * State (cooldown + hysteresis) can be seeded with `state` and persisted via
   * `onState(nextState, report)`.
   */
  setResourceProfile(resourceProfile) {
    this.#installResourceProfile(resourceProfile);
    if (this.started && !this.stopping) this.kick();
    return this.resourceStatus();
  }

  /** True when the active resource profile says to postpone NEW indexing work. */
  indexingPostponed() {
    return Boolean(this.resourceProfile.report?.limits?.postponeIndexing);
  }

  #installResourcePolicy(raw) {
    const { policy, risks } = this.#normalizeResourcePolicy(raw);
    this.resource = {
      policy,
      configRisks: risks,
      lastSampleAt: null,
      sampleCount: 0,
      sample: null,
      lastError: null,
      clockError: null,
      recommendation: null,
      effectiveConcurrency: policy || this.resourceProfile?.config
        ? Math.min(this.concurrency, 1)
        : this.concurrency,
      extraReasons: [],
      extraRisks: [],
      activeModelsResolved: 0,
    };
    if (policy) {
      this.#audit('scheduler.resource_policy_applied', {
        enabled: true,
        profile: String(policy.profile),
        sampleIntervalMs: policy.sampleIntervalMs,
        hardCeiling: policy.hardCeiling,
        configRisks: risks.slice(0, 10),
      });
    }
  }

  #installResourceProfile(raw) {
    const { config, risks } = this.#normalizeResourceProfile(raw);
    this.resourceProfile = {
      config,
      risks,
      evaluationCount: 0,
      lastError: null,
      report: null,
      state: config?.state ?? null,
      profileCap: null,
      cpuShareCap: null,
      effectiveCap: null,
      modelRelease: emptyModelReleaseState(Boolean(config?.releaseIdleModels)),
    };
    if (config) {
      // Fail safe until the first evaluation: no more than one new claim.
      this.resource.effectiveConcurrency = Math.min(this.resource.effectiveConcurrency, 1);
      this.#audit('scheduler.resource_profile_applied', {
        enabled: true,
        profile: config.profile === undefined ? null : String(config.profile),
        seededState: Boolean(config.state),
        hasPersistence: typeof config.onState === 'function',
      });
    }
  }

  #normalizeResourceProfile(raw) {
    const risks = [];
    if (raw === undefined || raw === null || raw === false) return { config: null, risks: [] };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      risks.push('resourceProfile must be an object; resource-profile evaluation is disabled.');
      return { config: null, risks };
    }
    // Explicit opt-in, mirroring resourcePolicy.enabled.
    if (raw.enabled !== true) return { config: null, risks: [] };
    for (const risk of resourceStringList(raw.risks)) {
      if (!risks.includes(risk)) risks.push(risk);
    }

    let evaluate = raw.evaluate;
    if (evaluate === undefined) evaluate = evaluateResourceProfile;
    else if (typeof evaluate !== 'function') {
      risks.push('resourceProfile.evaluate must be a function; using the built-in evaluateResourceProfile.');
      evaluate = evaluateResourceProfile;
    }

    let snapshot = raw.snapshot;
    if (snapshot !== undefined && typeof snapshot !== 'function'
        && (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot))) {
      risks.push('resourceProfile.snapshot must be an object or function; using an empty snapshot (fail-safe: one slot).');
      snapshot = undefined;
    }

    let onState = raw.onState;
    if (onState !== undefined && typeof onState !== 'function') {
      risks.push('resourceProfile.onState must be a function; state persistence is disabled.');
      onState = undefined;
    }
    let clock = raw.clock;
    if (clock !== undefined && typeof clock !== 'function') {
      risks.push('resourceProfile.clock must be a function; using the resource-policy clock (or the scheduler clock).');
      clock = undefined;
    }
    let releaseIdleModels = raw.releaseIdleModels;
    if (releaseIdleModels !== undefined && typeof releaseIdleModels !== 'function') {
      risks.push('resourceProfile.releaseIdleModels must be a function; idle-model release is disabled.');
      releaseIdleModels = undefined;
    }

    return {
      risks,
      config: {
        enabled: true,
        profile: raw.profile,
        snapshot,
        evaluate,
        state: raw.state === undefined ? null : raw.state,
        onState,
        clock,
        customPolicy: raw.customPolicy,
        thresholds: raw.thresholds,
        keepAwake: raw.keepAwake,
        releaseIdleModels,
      },
    };
  }

  #normalizeResourcePolicy(raw) {
    const risks = [];
    if (raw === undefined || raw === null || raw === false) return { policy: null, risks: [] };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      risks.push('resourcePolicy must be an object; resource awareness is disabled.');
      return { policy: null, risks };
    }
    // Opt-in is explicit: only `{ enabled: true }` changes scheduling behavior.
    if (raw.enabled !== true) return { policy: null, risks: [] };

    let sampleIntervalMs = raw.sampleIntervalMs;
    if (sampleIntervalMs === undefined) {
      sampleIntervalMs = DEFAULT_RESOURCE_SAMPLE_INTERVAL_MS;
    } else if (typeof sampleIntervalMs !== 'number' || !Number.isFinite(sampleIntervalMs) || sampleIntervalMs < 0) {
      risks.push(`resourcePolicy.sampleIntervalMs is invalid; using ${DEFAULT_RESOURCE_SAMPLE_INTERVAL_MS}ms.`);
      sampleIntervalMs = DEFAULT_RESOURCE_SAMPLE_INTERVAL_MS;
    } else if (sampleIntervalMs < MIN_RESOURCE_SAMPLE_INTERVAL_MS) {
      risks.push(`resourcePolicy.sampleIntervalMs ${sampleIntervalMs}ms is below the ${MIN_RESOURCE_SAMPLE_INTERVAL_MS}ms minimum; clamped.`);
      sampleIntervalMs = MIN_RESOURCE_SAMPLE_INTERVAL_MS;
    }

    const defaultSampler = ({ now, previousSample } = {}) => sampleResources({
      now: typeof now === 'number' && Number.isFinite(now) ? () => now : undefined,
      previousSwapUsedBytes: previousSample && Number.isFinite(previousSample.swapUsedBytes)
        ? previousSample.swapUsedBytes
        : undefined,
    });
    let sampler = defaultSampler;
    if (raw.sampler !== undefined) {
      if (typeof raw.sampler === 'function' && raw.sampler !== sampleResources) sampler = raw.sampler;
      else if (typeof raw.sampler !== 'function') {
        risks.push('resourcePolicy.sampler must be a function; using the built-in sampleResources sampler.');
      }
    }

    let clock = raw.clock;
    if (clock === undefined) clock = this.now;
    else if (typeof clock !== 'function') {
      risks.push('resourcePolicy.clock must be a function; using the scheduler clock.');
      clock = this.now;
    }

    let activeLocalModels = raw.activeLocalModels;
    if (activeLocalModels === undefined) activeLocalModels = 0;
    else if (typeof activeLocalModels !== 'number' && typeof activeLocalModels !== 'function') {
      risks.push('resourcePolicy.activeLocalModels must be a number or function; treating it as unknown.');
    }

    let policyFn = null;
    if (raw.policy !== undefined && raw.policy !== null) {
      if (typeof raw.policy === 'function') policyFn = raw.policy;
      else risks.push('resourcePolicy.policy must be a function; ignoring the custom policy.');
    }

    let limitsSource = raw.limits;
    if (limitsSource !== undefined
        && (limitsSource === null || typeof limitsSource !== 'object' || Array.isArray(limitsSource))) {
      risks.push('resourcePolicy.limits must be an object; using the recommendation defaults.');
      limitsSource = {};
    }
    const mergedLimits = { ...(limitsSource ?? {}) };
    for (const [alias] of RESOURCE_LIMIT_ALIASES) {
      if (mergedLimits[alias] === undefined && raw[alias] !== undefined) mergedLimits[alias] = raw[alias];
    }
    const limits = normalizeResourceLimits(mergedLimits);
    const hardCeiling = Math.max(0, Math.min(this.concurrency, explicitHardCeiling(limits)));
    return {
      risks,
      policy: {
        profile: raw.profile === undefined ? 'balanced' : raw.profile,
        limits,
        sampleIntervalMs,
        sampler,
        clock,
        activeLocalModels,
        policyFn,
        hardCeiling,
      },
    };
  }

  /**
   * Reconcile stale queue state after a crash or restart. Every statement is a
   * conditional state transition, so calling this repeatedly (or concurrently
   * with another scheduler) is idempotent and never claims work by itself.
   *
   * - tombstoned queued/waiting rows are deleted-queue tombstones that lost a
   *   status transition; they are closed instead of being left claimable.
   * - queued rows already flagged for cancellation become cancelled.
   * - expired running leases are requeued only when cancellation was not
   *   requested and the row is not tombstoned; cancelled rows are closed
   *   rather than resurrected.
   * - queued/waiting rows cannot own a live lease, so leftover lease fields
   *   from a crashed writer are cleared (this also unblocks queue edits which
   *   treat any lease_owner as claimed).
   * - a pending send-now-next marker on a terminal/cancelled/tombstoned row is
   *   stale and removed. Markers on queued/waiting rows are kept: the claim
   *   ordering below honours them after a restart and clears them on claim.
   *
   * Returns the number of running rows requeued (existing API).
   */
  recoverExpired() {
    const nowIso = iso(this.now());
    const tombstonePresent = `(CASE WHEN json_valid(COALESCE(metadata_json,'{}'))
      THEN json_extract(COALESCE(metadata_json,'{}'), '$.tombstone') END IS NOT NULL)`;
    // A tombstone without a matching cancelled status is an inconsistent
    // delete; it must never become claimable again.
    this.db.prepare(`UPDATE prompt_runs
      SET status = 'cancelled', cancel_requested = 1,
          cancel_reason = COALESCE(cancel_reason, 'queue_deleted'),
          completed_at = COALESCE(completed_at, ?), updated_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
      WHERE status IN ('queued', 'waiting') AND ${tombstonePresent}`).run(nowIso, nowIso);
    this.db.prepare(`UPDATE prompt_runs
      SET status = 'cancelled', completed_at = COALESCE(completed_at, ?), updated_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
      WHERE status = 'queued' AND cancel_requested = 1`).run(nowIso, nowIso);
    // An expired owner that was already asked to cancel (or whose row was
    // tombstoned) is finished as cancelled; requeueing it would resurrect
    // cancelled work for one more dispatch window.
    this.db.prepare(`UPDATE prompt_runs
      SET status = 'cancelled', cancel_requested = 1,
          cancel_reason = COALESCE(cancel_reason, CASE WHEN ${tombstonePresent} THEN 'queue_deleted' END),
          completed_at = COALESCE(completed_at, ?), updated_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
      WHERE status = 'running'
        AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
        AND (cancel_requested = 1 OR ${tombstonePresent})`).run(nowIso, nowIso, nowIso);
    const recovered = this.db.prepare(`UPDATE prompt_runs
      SET status = 'queued', completed_at = NULL,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
      WHERE status = 'running'
        AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
        AND cancel_requested = 0 AND NOT ${tombstonePresent}`).run(nowIso, nowIso);
    // A queued/waiting row is not owned by an in-flight worker. Clearing a
    // stale lease is safe and idempotent; a real running row is never touched.
    this.db.prepare(`UPDATE prompt_runs
      SET lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
      WHERE status IN ('queued', 'waiting')
        AND (lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL)`).run(nowIso);
    // Pending "next" intent is only meaningful for queueable rows. Remove it
    // from terminal/cancelled/tombstoned history so a later restore or reuse
    // cannot inherit a stale priority jump.
    this.db.prepare(`UPDATE prompt_runs
      SET metadata_json = json_remove(metadata_json, '$.sendNowNext'), updated_at = ?
      WHERE CASE WHEN json_valid(COALESCE(metadata_json,'{}'))
                   THEN json_extract(metadata_json, '$.sendNowNext') END IS NOT NULL
        AND (status NOT IN ('queued', 'waiting') OR cancel_requested = 1 OR ${tombstonePresent})`).run(nowIso);
    return Number(recovered.changes ?? 0);
  }

  kick() {
    if (!this.started || this.stopping || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, 0);
    this.timer.unref?.();
  }

  tick() {
    if (!this.started || this.stopping) return;
    try {
      // The resource gate is re-evaluated for every claim, so a task starting or
      // finishing is reflected immediately from the cached sample. Sampling
      // itself only happens at the bounded sampleIntervalMs cadence (and only
      // while the scheduler is running).
      while (true) {
        const limit = this.#evaluateResourceLimit();
        // `!(active < limit)` also preserves the pre-existing behaviour for a
        // non-numeric concurrency (NaN): no claims.
        if (!(this.active.size < limit)) break;
        const run = this.#claimNext();
        if (!run) break;
        this.#launch(run);
      }
    } catch (error) {
      // A scheduler fault must not crash the HTTP process. It is left visible
      // in the audit log and retried on the next poll.
      this.#audit('scheduler.tick_failed', { error: error instanceof Error ? error.message : String(error) });
    }
    this.#settleIdleWaiters();
    if (!this.stopping && this.active.size < this.concurrency) this.#scheduleNextPoll();
  }

  /**
   * Evaluate the resource gate and return the concurrency ceiling in force for
   * the next claim. Sampling is synchronous and bounded by sampleIntervalMs;
   * every failure path degrades to a conservative cap of one (or zero when an
   * explicit hard limit says zero) and records a visible risk.
   */
  #evaluateResourceLimit() {
    const state = this.resource;
    const policy = state.policy;
    state.activeModelsResolved = 0;
    // The resource-profile gate is evaluated at most once per gate evaluation
    // and always applied on top of whatever the resource policy recommends. It
    // can only lower the ceiling (never raise it) and it never aborts work.
    let profileGateEvaluated = false;
    let profileGate = null;
    const apply = (value, recommendation) => {
      if (!profileGateEvaluated) {
        profileGateEvaluated = true;
        profileGate = this.#evaluateResourceProfileGate();
      }
      return this.#applyEffectiveConcurrency(this.#applyProfileGate(value, profileGate), recommendation);
    };
    if (!policy) return apply(this.concurrency, null);

    state.extraReasons = [];
    state.extraRisks = [];
    state.clockError = null;

    let nowMs = null;
    try {
      const read = policy.clock();
      if (typeof read === 'number' && Number.isFinite(read)) nowMs = read;
      else state.clockError = `resourcePolicy.clock returned ${String(read)}`;
    } catch (error) {
      state.clockError = `resourcePolicy.clock threw (${describeResourceError(error)})`;
    }
    if (nowMs === null) {
      state.recommendation = null;
      const holdAt = Math.min(this.concurrency, 1);
      state.extraRisks.push(`${state.clockError}; holding concurrency at ${holdAt}.`);
      return apply(holdAt, null);
    }

    const last = state.lastSampleAt;
    const interval = policy.sampleIntervalMs;
    if (last === null || nowMs < last || nowMs - last >= interval) {
      this.#sampleResources(policy, nowMs);
    }

    if (!state.sample) {
      const holdAt = Math.min(this.concurrency, 1);
      state.recommendation = null;
      const why = state.lastError
        ? `Resource sampler failed (${state.lastError}); holding concurrency at ${holdAt}.`
        : `No resource sample is available; holding concurrency at ${holdAt}.`;
      if (!state.extraRisks.includes(why)) state.extraRisks.push(why);
      return apply(holdAt, null);
    }

    let activeLocalModels = policy.activeLocalModels;
    if (typeof activeLocalModels === 'function') {
      try {
        activeLocalModels = activeLocalModels({ active: this.active.size, scheduler: this });
      } catch (error) {
        activeLocalModels = null;
        state.extraRisks.push(`resourcePolicy.activeLocalModels threw (${describeResourceError(error)}); holding concurrency at 1.`);
      }
    }
    state.activeModelsResolved = activeLocalModels;

    let recommendation = null;
    try {
      recommendation = recommendConcurrency({
        resources: state.sample,
        profile: policy.profile,
        limits: policy.limits,
        activeLocalModels,
        currentConcurrency: state.effectiveConcurrency,
      });
    } catch (error) {
      state.recommendation = null;
      const holdAt = Math.min(this.concurrency, 1);
      state.extraRisks.push(`Resource recommendation failed (${describeResourceError(error)}); holding concurrency at ${holdAt}.`);
      return apply(holdAt, null);
    }
    state.recommendation = recommendation;

    // Default: follow the recommendation, bounded by the configured hard
    // ceiling. An operator-supplied policy may adjust this, but it can never
    // leave [0, hardCeiling] where hardCeiling <= configured concurrency and
    // any limits.max / limits.maxConcurrency.
    let effective = Math.min(this.concurrency, recommendation.concurrency);
    if (policy.policyFn) {
      try {
        const requested = policy.policyFn({
          recommendation,
          resources: state.sample,
          active: this.active.size,
          currentConcurrency: state.effectiveConcurrency,
          configuredConcurrency: this.concurrency,
          ceiling: policy.hardCeiling,
          now: nowMs,
          sampleIntervalMs: interval,
          lastSampleAt: state.lastSampleAt,
          sampleCount: state.sampleCount,
          scheduler: this,
        });
        let value = requested;
        let reasons = [];
        let risks = [];
        if (requested && typeof requested === 'object' && !Array.isArray(requested)) {
          value = requested.concurrency;
          reasons = resourceStringList(requested.reason ?? requested.reasons);
          risks = resourceStringList(requested.risks ?? requested.risk);
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new Error('policy must return a non-negative finite number or { concurrency }');
        }
        value = Math.trunc(value);
        if (value > policy.hardCeiling) {
          risks = [...risks, `resourcePolicy.policy requested ${value}, above the hard ceiling ${policy.hardCeiling}; clamped.`];
          value = policy.hardCeiling;
        }
        state.extraReasons.push(...reasons.slice(0, 20));
        state.extraRisks.push(...risks.slice(0, 20));
        effective = value;
      } catch (error) {
        state.extraRisks.push(`resourcePolicy.policy failed (${describeResourceError(error)}); using the raw recommendation.`);
        effective = Math.min(this.concurrency, recommendation.concurrency);
      }
    }
    return apply(effective, recommendation);
  }

  /**
   * Evaluate the optional resource-profile evaluator with the caller-supplied
   * snapshot and the previous hysteresis state. Never throws; any failure holds
   * new claims at one concurrency and records a visible risk.
   *
   * The returned ceiling is min(profile maxConcurrency, CPU-share headroom for
   * that profile's cpuShare). The CPU-share ceiling mirrors the headroom rule in
   * resources.js (`recommendConcurrency`) so a tighter `limits.cpuShare` from
   * the evaluator still reduces claims even when `maxConcurrency` is high.
   */
  #evaluateResourceProfileGate() {
    const rp = this.resourceProfile;
    const config = rp.config;
    if (!config) return { enabled: false, cap: null };
    rp.evaluationCount += 1;

    const failed = (message, extra = {}) => {
      rp.lastError = message;
      rp.profileCap = 1;
      rp.cpuShareCap = null;
      rp.effectiveCap = 1;
      if (!rp.risks.includes(message)) rp.risks.push(message);
      this.#audit('scheduler.resource_profile_evaluation_failed', { error: message, evaluation: rp.evaluationCount, ...extra });
      return {
        enabled: true,
        cap: 1,
        profileCap: 1,
        cpuShareCap: null,
        report: rp.report,
        error: message,
      };
    };

    let nowMs = null;
    try {
      const clock = config.clock ?? this.resource.policy?.clock ?? this.now;
      const read = clock();
      if (typeof read === 'number' && Number.isFinite(read)) nowMs = read;
    } catch (error) {
      return failed(`resourceProfile.clock threw (${describeResourceError(error)}); holding concurrency at 1.`);
    }
    if (nowMs === null) {
      return failed('resourceProfile clock returned an invalid value; holding concurrency at 1.');
    }

    let snapshot;
    try {
      snapshot = typeof config.snapshot === 'function'
        ? config.snapshot({ now: nowMs, sample: this.resource.sample, active: this.active.size, scheduler: this })
        : (config.snapshot ?? {});
      if (snapshot && typeof snapshot.then === 'function') {
        try { snapshot.then(() => {}, () => {}); } catch { /* ignore thenable faults */ }
        throw new Error('resourceProfile.snapshot must be synchronous (it returned a Promise)');
      }
    } catch (error) {
      return failed(`resourceProfile.snapshot failed (${describeResourceError(error)}); holding concurrency at 1.`);
    }

    let report;
    try {
      const options = { now: nowMs };
      if (config.profile !== undefined) options.profile = config.profile;
      if (rp.state !== null && rp.state !== undefined) options.state = rp.state;
      if (config.customPolicy !== undefined) options.customPolicy = config.customPolicy;
      if (config.thresholds !== undefined) options.thresholds = config.thresholds;
      if (config.keepAwake !== undefined) options.keepAwake = config.keepAwake;
      report = config.evaluate(snapshot, options);
    } catch (error) {
      return failed(`resource profile evaluation failed (${describeResourceError(error)}); holding concurrency at 1.`);
    }
    if (!report || typeof report !== 'object' || !report.limits
        || !Number.isInteger(report.limits.maxConcurrency) || report.limits.maxConcurrency < 0) {
      return failed('resource profile evaluation returned an invalid report; holding concurrency at 1.');
    }

    rp.lastError = null;
    const previousJson = comparableProfileState(rp.state);
    if (report.state && typeof report.state === 'object') {
      rp.state = report.state;
      if (typeof config.onState === 'function' && comparableProfileState(report.state) !== previousJson) {
        try {
          config.onState(report.state, report);
        } catch (error) {
          const message = `resourceProfile.onState failed (${describeResourceError(error)}); state persistence was skipped.`;
          if (!rp.risks.includes(message)) rp.risks.push(message);
          this.#audit('scheduler.resource_profile_state_failed', { error: describeResourceError(error) });
        }
      }
    }
    rp.report = report;

    const profileCap = Math.max(0, Math.trunc(report.limits.maxConcurrency));
    const cpuShare = report.limits.cpuShare;
    const cpu = report.facts?.cpu;
    const activeModels = this.resource.activeModelsResolved;
    let cpuShareCap = null;
    if (Number.isFinite(cpuShare) && cpuShare > 0
        && cpu && Number.isInteger(cpu.count) && cpu.count > 0
        && typeof cpu.loadAverage1m === 'number' && Number.isFinite(cpu.loadAverage1m) && cpu.loadAverage1m >= 0
        && Number.isInteger(activeModels) && activeModels >= 0) {
      const headroom = cpu.count * cpuShare - cpu.loadAverage1m - activeModels;
      cpuShareCap = headroom >= 1 ? Math.floor(headroom) : 1;
    }
    const cap = cpuShareCap === null ? profileCap : Math.min(profileCap, cpuShareCap);
    rp.profileCap = profileCap;
    rp.cpuShareCap = cpuShareCap;
    rp.effectiveCap = cap;
    // V6.4 §O02: the report is valid and stored. Ask the injected idle-model
    // releaser about exactly the ids the evaluator returned. This is fire-and-
    // forget (failures are recorded, never thrown into the claim loop).
    this.#requestIdleModelRelease(report, nowMs);
    return { enabled: true, cap, profileCap, cpuShareCap, report };
  }

  /**
   * Invoke the optional injected idle-model releaser for exactly the report's
   * releaseIdleModelIds. The scheduler never calls a model runtime itself. Only
   * a successful evaluation reaches this method; evaluation failures never
   * trigger a release. Async resolution/rejection, callback faults and malformed
   * results are recorded (ids/errors/audit only) and never break scheduling.
   */
  #requestIdleModelRelease(report, nowMs) {
    const rp = this.resourceProfile;
    const config = rp.config;
    const mr = rp.modelRelease;
    if (!mr || !config || typeof config.releaseIdleModels !== 'function') return;
    if (this.stopping) return;
    const ids = resourceIdList(
      report?.modelRuntime?.releaseIdleModelIds
        ?? report?.releaseIdleModels
        ?? report?.integration?.modelRuntime?.releaseIdleModelIds,
    );
    if (ids.length === 0) {
      mr.lastRequestedKey = null;
      mr.nextAttemptAt = null;
      return;
    }
    if (mr.inFlight) return;
    const key = ids.join('\u0000');
    if (mr.lastRequestedKey === key && mr.nextAttemptAt !== null && nowMs < mr.nextAttemptAt) return;

    mr.inFlight = true;
    mr.attempts += 1;
    mr.lastAttemptAt = nowMs;
    mr.lastRequestedKey = key;
    mr.lastRequestedIds = [...ids];
    mr.nextAttemptAt = null;
    this.#audit('scheduler.idle_model_release_requested', { ids });

    const captured = mr;
    let result;
    try {
      result = config.releaseIdleModels(ids, report, { now: nowMs, scheduler: this });
    } catch (error) {
      this.#finishIdleModelRelease(captured, null, error, ids, nowMs);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(
        (value) => this.#finishIdleModelRelease(captured, value, null, ids, nowMs),
        (error) => this.#finishIdleModelRelease(captured, null, error, ids, nowMs),
      );
    } else {
      this.#finishIdleModelRelease(captured, result, null, ids, nowMs);
    }
  }

  #finishIdleModelRelease(captured, result, error, requestedIds, nowMs) {
    // A setResourceProfile() call may have replaced the state while the
    // releaser was in flight. Never write a stale result into the new state.
    if (!captured || this.resourceProfile.modelRelease !== captured) return;
    captured.inFlight = false;
    captured.lastCompletedAt = nowMs;
    if (error) {
      const message = describeResourceError(error).slice(0, 240);
      captured.failed += 1;
      captured.lastError = message;
      captured.lastErrors = [{ id: null, error: message }];
      captured.lastReleasedIds = [];
      captured.lastSkippedIds = [];
      captured.nextAttemptAt = nowMs + MODEL_RELEASE_ERROR_FALLBACK_MS;
      this.#audit('scheduler.idle_model_release_failed', { ids: requestedIds, error: message });
      return;
    }
    const view = result && typeof result === 'object' ? result : {};
    const released = resourceIdList(view.releasedIds);
    const skipped = view.skipped;
    const skippedIds = [];
    if (Array.isArray(skipped)) {
      for (const item of skipped) {
        const id = typeof item === 'string' ? item : item && typeof item === 'object' && typeof item.id === 'string' ? item.id : null;
        if (id && !skippedIds.includes(id)) skippedIds.push(id);
      }
    }
    const errors = modelReleaseErrorList(view.errors);
    captured.completed += 1;
    captured.lastReleasedIds = released;
    captured.lastSkippedIds = skippedIds;
    captured.lastErrors = errors;
    captured.lastError = errors.length > 0
      ? errors.map((item) => `${item.id ?? 'release'}: ${item.error}`).join('; ').slice(0, 480)
      : null;
    const candidate = typeof view.nextAttemptAt === 'number' && Number.isFinite(view.nextAttemptAt)
      ? Math.max(nowMs, Math.floor(view.nextAttemptAt))
      : null;
    if (candidate !== null) {
      captured.nextAttemptAt = candidate;
    } else if (errors.length > 0) {
      captured.nextAttemptAt = nowMs + MODEL_RELEASE_ERROR_FALLBACK_MS;
    } else if (released.length > 0) {
      captured.nextAttemptAt = nowMs + MODEL_RELEASE_SUCCESS_MIN_INTERVAL_MS;
    } else {
      captured.nextAttemptAt = nowMs + MODEL_RELEASE_SKIP_MIN_INTERVAL_MS;
    }
    if (errors.length > 0) captured.failed += 1;
    this.#audit('scheduler.idle_model_release_completed', {
      ids: requestedIds,
      releasedIds: released,
      skippedIds,
      errors,
    });
  }

  #applyProfileGate(value, gate) {
    if (!gate || gate.enabled !== true || !Number.isFinite(gate.cap)) return value;
    if (typeof value !== 'number' || !Number.isFinite(value)) return value;
    return Math.min(value, gate.cap);
  }

  #sampleResources(policy, nowMs) {
    const state = this.resource;
    state.sampleCount += 1;
    const previousSample = state.sample;
    try {
      const result = policy.sampler({
        now: nowMs,
        previousSample,
        sampleCount: state.sampleCount,
        scheduler: this,
      });
      if (result && typeof result.then === 'function') {
        // Samplers must be synchronous. Attach a rejection handler so a broken
        // async sampler can neither hang the tick nor become unhandled.
        try { result.then(() => {}, () => {}); } catch { /* ignore thenable faults */ }
        throw new Error('resource sampler must be synchronous (it returned a Promise)');
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new Error('resource sampler did not return a resource sample object');
      }
      state.sample = result;
      state.lastError = null;
    } catch (error) {
      state.sample = null;
      state.lastError = describeResourceError(error);
      this.#audit('scheduler.resource_sample_failed', { error: state.lastError, sampleCount: state.sampleCount });
    }
    // Measure cadence from when sampling finished so a slow sampler cannot make
    // the following tick sample again immediately.
    let finishedAt = nowMs;
    try {
      const read = policy.clock();
      if (typeof read === 'number' && Number.isFinite(read)) finishedAt = Math.max(nowMs, read);
    } catch { /* the next evaluation records the clock failure */ }
    state.lastSampleAt = finishedAt;
  }

  #applyEffectiveConcurrency(value, recommendation) {
    const state = this.resource;
    let next = value;
    if (typeof next !== 'number' || !Number.isFinite(next)) next = this.concurrency;
    next = Math.max(0, Math.min(this.concurrency, Math.trunc(next)));
    const previous = state.effectiveConcurrency;
    state.effectiveConcurrency = next;
    if (next !== previous) {
      this.#audit('scheduler.resource_cap_changed', {
        from: previous,
        to: next,
        recommended: recommendation ? recommendation.concurrency : null,
        profile: recommendation ? recommendation.profile : null,
        resourceProfile: this.resourceProfile.report ? this.resourceProfile.report.effectiveProfile : null,
        resourceProfileCap: this.resourceProfile.effectiveCap,
        cpuShareCap: this.resourceProfile.cpuShareCap,
        active: this.active.size,
        sampleCount: state.sampleCount,
        risks: recommendation ? recommendation.risks.slice(0, 6) : state.extraRisks.slice(0, 6),
      });
    }
    return next;
  }

  /**
   * Read-only resource/scheduling status for UI and diagnostics. Never samples
   * and never throws: it reports the cached sample, the recommendation, the
   * effective cap and the reasons/risks behind it.
   */
  resourceStatus() {
    const state = this.resource;
    const policy = state.policy;
    let queued = null;
    try {
      queued = Number(this.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'queued'").get().c);
    } catch { /* status must never throw */ }

    const recommendation = state.recommendation;
    const rp = this.resourceProfile;
    const rpReport = rp.report;
    const profileEnabled = Boolean(rp.config);
    const reasonsList = [...(recommendation?.reason ?? []), ...state.extraReasons];
    const risksList = [
      ...(recommendation?.risks ?? []), ...state.configRisks, ...state.extraRisks,
      ...(profileEnabled ? rp.risks : []),
    ];

    let clockNow = null;
    let clockFailed = false;
    if (policy) {
      try {
        const read = policy.clock();
        if (typeof read === 'number' && Number.isFinite(read)) clockNow = read;
        else clockFailed = true;
      } catch { clockFailed = true; }
    }
    const last = state.lastSampleAt;
    const stale = Boolean(policy)
      && (last === null || clockNow === null || clockNow < last || clockNow - last >= policy.sampleIntervalMs);
    const degraded = (Boolean(policy)
      && (state.lastError !== null || state.clockError !== null || clockFailed))
      || (profileEnabled && rp.lastError !== null);
    const profile = policy
      ? (recommendation?.profile
        ?? (typeof policy.profile === 'string' ? policy.profile : String(policy.profile ?? 'balanced')))
      : null;

    return {
      enabled: Boolean(policy) || profileEnabled,
      profile,
      configuredConcurrency: this.concurrency,
      ceiling: policy ? policy.hardCeiling : this.concurrency,
      effectiveConcurrency: state.effectiveConcurrency,
      recommendedConcurrency: recommendation ? recommendation.concurrency : null,
      perProjectConcurrency: this.perProjectConcurrency,
      active: this.active.size,
      queued,
      sampling: Boolean(policy) && this.started && !this.stopping,
      sampleIntervalMs: policy ? policy.sampleIntervalMs : null,
      sampleCount: state.sampleCount,
      lastSampleClockMs: last,
      nextSampleAtMs: policy && last !== null ? last + policy.sampleIntervalMs : null,
      sampledAt: state.sample && typeof state.sample.sampledAt === 'string' ? state.sample.sampledAt : null,
      stale,
      degraded,
      throttled: (Boolean(policy) || profileEnabled) && state.effectiveConcurrency < this.concurrency,
      paused: (Boolean(policy) || profileEnabled) && state.effectiveConcurrency === 0,
      lastError: state.lastError
        ?? state.clockError
        ?? (clockFailed ? 'resourcePolicy.clock failed or returned an invalid value' : null)
        ?? rp.lastError,
      reasons: reasonsList,
      risks: risksList,
      resources: state.sample,
      // V6.5 §O02: pure resource-profile evaluator output, applied as an
      // additional ceiling on top of the resource-policy recommendation.
      resourceProfile: {
        enabled: profileEnabled,
        requestedProfile: rpReport ? rpReport.requestedProfile : null,
        effectiveProfile: rpReport ? rpReport.effectiveProfile : null,
        autoDowngraded: rpReport ? Boolean(rpReport.autoDowngraded) : null,
        profileCap: rp.profileCap,
        cpuShareCap: rp.cpuShareCap,
        effectiveCap: rp.effectiveCap,
        limits: rpReport ? { ...rpReport.limits } : null,
        indexingPostpone: rpReport ? Boolean(rpReport.limits.postponeIndexing) : null,
        maxLoadedModels: rpReport ? rpReport.limits.maxLoadedModels : null,
        releaseIdleModelIds: rpReport?.modelRuntime
          ? [...rpReport.modelRuntime.releaseIdleModelIds]
          : [],
        modelRuntime: rpReport ? rpReport.modelRuntime : null,
        // V6.4 §O02: ids/errors/audit only. The injected releaser's outcome for
        // the model ids the evaluator returned; never a copy of the report.
        modelRelease: {
          configured: Boolean(rp.modelRelease.configured),
          inFlight: Boolean(rp.modelRelease.inFlight),
          attempts: rp.modelRelease.attempts,
          completed: rp.modelRelease.completed,
          failed: rp.modelRelease.failed,
          lastAttemptAt: rp.modelRelease.lastAttemptAt,
          lastCompletedAt: rp.modelRelease.lastCompletedAt,
          lastRequestedIds: [...rp.modelRelease.lastRequestedIds],
          lastReleasedIds: [...rp.modelRelease.lastReleasedIds],
          lastSkippedIds: [...rp.modelRelease.lastSkippedIds],
          lastErrors: rp.modelRelease.lastErrors.map((item) => ({ ...item })),
          lastError: rp.modelRelease.lastError,
          nextAttemptAt: rp.modelRelease.nextAttemptAt,
        },
        transition: rpReport?.transition ?? null,
        pressure: rpReport?.pressure ? {
          level: rpReport.pressure.level,
          reasonCodes: resourceStringList(rpReport.pressure.reasonCodes),
          reasons: Array.isArray(rpReport.pressure.reasons)
            ? rpReport.pressure.reasons.map((reason) => ({ ...reason }))
            : [],
        } : null,
        missingFacts: resourceStringList(rpReport?.missingFacts),
        invalidFacts: resourceStringList(rpReport?.invalidFacts),
        evaluationCount: rp.evaluationCount,
        lastError: rp.lastError,
        risks: [...rp.risks],
        state: rp.state,
        report: rpReport,
      },
    };
  }

  /** Lightweight scheduler snapshot including the resource status for UI use. */
  snapshot() {
    return {
      started: this.started,
      stopping: this.stopping,
      active: this.active.size,
      concurrency: this.concurrency,
      effectiveConcurrency: this.resource.effectiveConcurrency,
      perProjectConcurrency: this.perProjectConcurrency,
      pollMs: this.pollMs,
      resource: this.resourceStatus(),
    };
  }

  #scheduleNextPoll() {
    if (!this.started || this.stopping || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, this.pollMs);
    this.timer.unref?.();
  }

  #claimNext() {
    const now = this.now();
    const nowIso = iso(now);
    const leaseIso = addMs(now, this.leaseMs);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Least-recently-served project first inside each priority band. The
      // per-project running count gate prevents one project monopolizing slots.
      // `sendNowGroom` is a synchronous send-now claim in progress (higher
      // precedence than every queued item, including pending "next"). A
      // `sendNowNext` marker is the durable POST /prompts/:id/send-now
      // (onBusy:'next') intent already persisted in prompt_runs.metadata_json.
      // Honouring it here makes "claim next when the lane frees" survive a
      // process restart even when no in-memory watcher was re-armed. Multiple
      // pending next markers are served in the order they were armed, then by
      // the normal priority/fairness/insertion order. A tombstoned row is
      // never claimed even if a stale writer left it in the queued state.
      const candidates = this.db.prepare(`
        SELECT r.id, r.project_id, r.conversation_id, r.context_json FROM prompt_runs r
        JOIN projects p ON p.id = r.project_id
        WHERE r.status = 'queued' AND r.cancel_requested = 0
          AND r.lease_owner IS NULL
          AND p.status NOT IN ('archived', 'deleted', 'revoked')
          AND (r.scheduled_for IS NULL OR r.scheduled_for <= ?)
          AND NOT (CASE WHEN json_valid(COALESCE(r.metadata_json,'{}'))
                        THEN json_extract(COALESCE(r.metadata_json,'{}'), '$.tombstone') END IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM json_each(r.dependencies_json) dep
            JOIN prompt_runs d ON d.id = dep.value
            WHERE d.status NOT IN ('completed','cancelled')
          )
          AND (SELECT COUNT(*) FROM prompt_runs a
               WHERE a.project_id = r.project_id AND a.status = 'running'
                 AND a.lease_expires_at IS NOT NULL AND a.lease_expires_at > ?) < ?
          AND NOT EXISTS (
            SELECT 1 FROM conversations c
            WHERE c.id = r.conversation_id AND c.archived = 1
          )
        ORDER BY
          CASE
            WHEN CASE WHEN json_valid(COALESCE(r.metadata_json,'{}'))
                        THEN json_extract(COALESCE(r.metadata_json,'{}'), '$.sendNowGroom') END IS NOT NULL THEN 0
            WHEN CASE WHEN json_valid(COALESCE(r.metadata_json,'{}'))
                        THEN json_extract(COALESCE(r.metadata_json,'{}'), '$.sendNowNext') END IS NOT NULL THEN 1
            ELSE 2
          END,
          COALESCE(CASE WHEN json_valid(COALESCE(r.metadata_json,'{}'))
            THEN json_extract(COALESCE(r.metadata_json,'{}'), '$.sendNowNext.at') END, ''),
          CASE r.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
          COALESCE(p.queue_last_dispatched_at, '') ASC,
          r.created_at ASC, r.rowid ASC
      `).all(nowIso, nowIso, this.perProjectConcurrency);
      // Workspace-lifecycle archives and owner-scoped archived ancestor folders
      // are not canonical project columns. Keep those rows queued but never
      // claim them while the destination stays archived; a lower eligible row
      // in the same ordering may still run.
      let candidate = null;
      for (const row of candidates) {
        const archiveState = promptDestinationArchiveState(this.db, {
          projectId: row.project_id,
          conversationId: row.conversation_id ?? null,
          actorId: promptInitiatingUserId(row.context_json),
        });
        if (!archiveState.archived) { candidate = row; break; }
      }
      if (!candidate) {
        this.db.exec('COMMIT');
        return null;
      }
      // Clearing the pending-next marker in the same atomic UPDATE as the
      // claim means a crash can never leave a claimed row with stale "next"
      // intent, and the goal-aware worker's own clear becomes a no-op.
      const claimed = this.db.prepare(`UPDATE prompt_runs SET
          status = 'running', lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
          started_at = COALESCE(started_at, ?), attempts = attempts + 1, updated_at = ?,
          metadata_json = CASE
            WHEN json_valid(COALESCE(metadata_json,'{}')) THEN
              CASE WHEN json_extract(COALESCE(metadata_json,'{}'), '$.sendNowNext') IS NOT NULL
                THEN json_remove(COALESCE(metadata_json,'{}'), '$.sendNowNext')
                ELSE metadata_json END
            ELSE metadata_json
          END
        WHERE id = ? AND status = 'queued' AND cancel_requested = 0 AND lease_owner IS NULL`).run(
        this.ownerId, leaseIso, nowIso, nowIso, nowIso, candidate.id,
      );
      if (Number(claimed.changes ?? 0) !== 1) { this.db.exec('ROLLBACK'); return null; }
      this.db.prepare('UPDATE projects SET queue_last_dispatched_at = ? WHERE id = ?').run(nowIso, candidate.project_id);
      this.db.exec('COMMIT');
      return this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(candidate.id);
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  #audit(action, payload) {
    try {
      this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
        .run(`ae_${randomUUID().slice(0, 8)}`, action, JSON.stringify(payload));
    } catch { /* audit must not break scheduling */ }
  }

  #launch(run) {
    const controller = new AbortController();
    const entry = { run, controller, promise: null, cancelObserved: false, lostLease: false };
    this.active.set(run.id, entry);
    const hb = setInterval(() => this.#heartbeat(run.id, entry), this.heartbeatMs);
    const monitor = setInterval(() => this.#monitor(run.id, entry), this.monitorMs);
    hb.unref?.(); monitor.unref?.();
    entry.heartbeatTimer = hb;
    entry.monitorTimer = monitor;
    // V6.5 local tools: pass the prompt's persisted tool selection (allow-list
    // + workspace/project/agent restrictions) into the worker execution
    // context. `allowedTools` is null for legacy prompts (no selection was
    // ever recorded) and an array otherwise — [] is an explicit deny-all.
    const toolPolicy = toolPolicyFromMetadata(run?.metadata_json);
    entry.promise = (async () => {
      let outcome;
      try {
        const result = await this.worker(run, {
          signal: controller.signal, scheduler: this, ownerId: this.ownerId,
          toolPolicy,
          allowedTools: toolPolicy.allowedTools,
          toolRestrictions: toolPolicy.restrictions,
          toolSelectionEnforced: toolPolicy.enforced === true,
        });
        if (controller.signal.aborted) {
          const reason = String(controller.signal.reason ?? '');
          outcome = { status: PAUSED_REASONS.has(reason) ? 'paused' : 'cancelled', error: PAUSED_REASONS.has(reason) ? null : (reason || 'cancelled') };
        } else if (result && typeof result === 'object') {
          outcome = result;
        } else {
          outcome = { status: 'completed' };
        }
      } catch (error) {
        if (controller.signal.aborted) {
          const reason = String(controller.signal.reason ?? '');
          outcome = { status: PAUSED_REASONS.has(reason) ? 'paused' : 'cancelled', error: PAUSED_REASONS.has(reason) ? null : (reason || 'cancelled') };
        } else {
          outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
        }
      } finally {
        clearInterval(hb); clearInterval(monitor);
      }
      this.#finalize(run.id, outcome, entry);
      this.active.delete(run.id);
      this.#settleIdleWaiters();
      this.kick();
    })();
  }

  #heartbeat(runId, entry) {
    if (entry.controller.signal.aborted) return;
    const now = this.now();
    try {
      const r = this.db.prepare(`UPDATE prompt_runs SET lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
        WHERE id = ? AND status = 'running' AND lease_owner = ?`).run(
        addMs(now, this.leaseMs), iso(now), iso(now), runId, this.ownerId,
      );
      if (Number(r.changes ?? 0) !== 1) {
        entry.lostLease = true;
        entry.controller.abort('lease-lost');
      }
    } catch { /* next monitor tick will try again */ }
  }

  #monitor(runId, entry) {
    if (entry.controller.signal.aborted) return;
    try {
      const row = this.db.prepare('SELECT status, cancel_requested, lease_owner FROM prompt_runs WHERE id = ?').get(runId);
      if (!row || row.status !== 'running' || row.lease_owner !== this.ownerId) {
        entry.lostLease = true;
        entry.controller.abort('lease-lost');
      } else if (row.cancel_requested) {
        entry.cancelObserved = true;
        entry.controller.abort('cancelled');
      }
    } catch { /* database busy; retry next tick */ }
  }

  #finalize(runId, outcome, entry) {
    const current = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId);
    if (!current) return;
    // A cancelled token must not be overwritten by a late success. Only the
    // lease owner that still holds a running row may finalize it.
    if (current.status !== 'running' || current.lease_owner !== this.ownerId) return;
    if (current.cancel_requested) outcome = { ...outcome, status: 'cancelled', error: outcome.error ?? current.cancel_reason ?? 'cancelled by owner' };
    if (entry.lostLease && !current.cancel_requested) return;
    const nowIso = iso(this.now());
    const status = PAUSED_REASONS.has(outcome.status) || outcome.status === 'paused' ? 'queued' : outcome.status;
    if (!['completed', 'failed', 'blocked', 'waiting', 'cancelled', 'queued'].includes(status)) {
      outcome = { ...outcome, status: 'failed', error: `invalid worker outcome: ${String(outcome.status)}` };
    }
    const finalStatus = status === 'queued' ? 'queued' : outcome.status;
    this.db.prepare(`UPDATE prompt_runs SET
        status = ?, output_text = COALESCE(?, output_text), provider = COALESCE(?, provider),
        model = COALESCE(?, model), error = ?, capacity_json = COALESCE(?, capacity_json),
        completed_at = CASE WHEN ? IN ('queued','waiting') THEN NULL ELSE COALESCE(completed_at, ?) END,
        lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'running' AND lease_owner = ?`).run(
      finalStatus, outcome.output ?? null, outcome.provider ?? null, outcome.model ?? null,
      outcome.error ?? null, outcome.capacity ? JSON.stringify(outcome.capacity) : null,
      finalStatus, nowIso, nowIso, runId, this.ownerId,
    );
  }

  /**
   * Request cancellation. Queued and waiting rows become cancelled immediately;
   * a running/starting row is flagged and its in-flight worker is aborted.
   */
  cancel(id, reason = 'cancelled by owner') {
    const row = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    if (!row) return { found: false };
    const nowIso = iso(this.now());
    if (['cancelled', 'completed', 'failed', 'blocked'].includes(row.status)) {
      return { found: true, changed: false, status: row.status };
    }
    if (row.status === 'queued' || row.status === 'waiting') {
      const r = this.db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = ?,
          completed_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL
        WHERE id = ? AND status = ?`).run(reason, nowIso, nowIso, id, row.status);
      return { found: true, changed: Number(r.changes ?? 0) > 0, status: 'cancelled' };
    }
    if (row.status === 'running') {
      this.db.prepare('UPDATE prompt_runs SET cancel_requested = 1, cancel_reason = ?, updated_at = ? WHERE id = ?').run(reason, nowIso, id);
      const entry = this.active.get(id);
      if (entry) {
        entry.cancelObserved = true;
        entry.controller.abort('cancelled');
      }
      return { found: true, changed: true, status: 'running', cancelling: true };
    }
    return { found: true, changed: false, status: row.status };
  }

  settle() {
    return Promise.allSettled([...this.active.values()].map((entry) => entry.promise));
  }

  async whenIdle({ timeoutMs = 10_000 } = {}) {
    const started = Date.now();
    while (true) {
      const pending = this.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status IN ('queued','running')").get().c;
      if (pending === 0 && this.active.size === 0) return true;
      if (Date.now() - started > timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  #settleIdleWaiters() {
    if (this.active.size !== 0) return;
    for (const waiter of this.idleWaiters.splice(0)) waiter();
  }

  /** Graceful shutdown: abort active work with the "shutdown" reason so the
   * scheduler can return it to queued for recovery, then wait for settlement. */
  async stop({ timeoutMs = 5_000 } = {}) {
    this.stopping = true;
    this.started = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    for (const entry of this.active.values()) entry.controller.abort('shutdown');
    // V7 E3 fix: the losing timer in the settle-vs-timeout race used to stay
    // armed for the whole timeoutMs after stop() returned (observed as a
    // residual Timeout in process.getActiveResourcesInfo()). Keep a handle and
    // always clear it once the race is decided.
    let timeoutTimer = null;
    const timeout = new Promise((resolve) => {
      timeoutTimer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      const settled = await Promise.race([this.settle().then(() => true), timeout]);
      return { settled, active: this.active.size };
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
    }
  }
}

export { PRIORITY, TERMINAL };
