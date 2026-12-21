// Additive failover orchestration for role-based routing.
//
// This module composes the EXISTING role routing evidence
// (gatherCandidates + decideForRole) with the pure failover policy helpers in
// failover.js. It is a planning layer only:
//   - it never dispatches work, retries, sleeps, sets timers, or calls a provider;
//   - it never transfers checkpoints or mutates work items;
//   - it writes at most one routing_decisions audit row, and only when the
//     outcome is a value allowed by the routing_decisions CHECK constraint.
//
// Integration note: this module is intentionally NOT imported by app.js,
// index.js, roleRouting.js, the scheduler, or the CLI. The lead must wire it.
// Until then no automatic failover is claimed.
import { randomUUID } from 'node:crypto';
import { gatherCandidates } from './index.js';
import { decideForRole } from './roleRouting.js';
import {
  classifyProviderFailure,
  evaluateFailover,
  recoveryProbe,
  LOCAL_ONLY_CLASSIFICATIONS,
} from './failover.js';

/** The exact decision values accepted by the routing_decisions CHECK constraint. */
export const PERSISTABLE_ROUTING_DECISIONS = Object.freeze([
  'route_local_model',
  'route_provider_cli',
  'queued_handoff',
  'waiting',
]);

const PERSISTABLE_SET = new Set(PERSISTABLE_ROUTING_DECISIONS);
const CLASS_ORDER = ['public', 'internal', 'confidential', 'highly_confidential', 'restricted'];
const LOCAL_ONLY_SET = new Set(LOCAL_ONLY_CLASSIFICATIONS);

function classIndex(classification) {
  const i = CLASS_ORDER.indexOf(classification);
  return i === -1 ? 1 : i; // same fail-safe default as roleRouting.js
}

/**
 * Thin wrapper over classifyProviderFailure for a provider run result.
 * Attaches the provider identity so the returned failure can be passed straight
 * to routeForRoleWithFailover (same-provider guard) and nextRecoveryProbe.
 *
 * @param {string} provider provider identity (e.g. provider kind "claude")
 * @param {{state?:string, exitCode?:number|string, output?:any, signal?:string, now?:number, retryAfterMs?:number}} [result]
 * @returns {{state:string, retryable:boolean, handoffRecommended:boolean, reason:string, retryAfterMs?:number, provider?:string}}
 */
export function classifyRunFailure(provider, result = {}) {
  const r = result && typeof result === 'object' ? result : {};
  const classified = classifyProviderFailure({
    state: r.state,
    exitCode: r.exitCode,
    output: r.output,
    signal: r.signal,
    provider,
    now: r.now,
  });
  const out = { ...classified };
  const failedProvider = typeof provider === 'string' && provider.trim()
    ? provider.trim()
    : (typeof r.provider === 'string' && r.provider.trim() ? r.provider.trim() : null);
  if (failedProvider) out.provider = failedProvider;
  if (Number.isFinite(r.retryAfterMs) && r.retryAfterMs >= 0) out.retryAfterMs = Math.round(r.retryAfterMs);
  return out;
}

/**
 * Next recovery probe for the failed original provider.
 * Delegates all timing math to recoveryProbe: dueAt = now + max(cooldownMs,
 * explicit retryAfterMs). The default cooldown is the documented 5 minutes.
 * This does not schedule anything; it returns one plan value.
 *
 * @param {object} failure classified failure, ideally with `provider`
 * @param {{now:number, cooldownMs?:number}} options `now` is required epoch ms
 */
export function nextRecoveryProbe(failure, { now, cooldownMs } = {}) {
  const policy = {};
  if (cooldownMs !== undefined) policy.cooldownMs = cooldownMs;
  return recoveryProbe({ failure, policy, now });
}

function parsePrefRow(prefRow) {
  return prefRow
    ? prefRow
    : { preferred: null, alternatives: '[]', local_only: 0, routing_mode: 'automatic', min_benchmark: null, max_classification: null };
}

/**
 * Merge caller-supplied candidate evidence for one candidate.
 * Keys may be the candidate key ("local:qwen..." / "cli:kimi-cli") or the
 * provider identity ("ollama-local" / "kimi-cli"); the specific candidate key
 * wins over the provider-wide entry.
 *
 * Accepted shapes:
 *   evidence:   { [key]: { health, currentLoad, quality, benchmarkScore, costClass } }
 *   health:     { [key]: 'available' | { health } }
 *   capacity:   { [key]: { currentLoad, health? } | currentLoad }
 *   benchmarks: { [key]: 0..100 | { quality } }
 *
 * Evidence cannot grant eligibility or change locality: those are derived from
 * the existing routing candidates (gatherCandidates) and stay fail-closed.
 */
function suppliedForCandidate(options, candidate) {
  const out = {};
  const apply = (entry, kind) => {
    if (entry == null) return;
    if (typeof entry === 'string' && (kind === 'health' || kind === 'evidence')) { out.health = entry; return; }
    if (typeof entry === 'number') {
      if (kind === 'benchmarks') out.quality = entry;
      else if (kind === 'capacity') out.currentLoad = entry;
      else if (kind === 'health') out.health = entry;
      return;
    }
    if (typeof entry !== 'object' || Array.isArray(entry)) return;
    if (entry.health !== undefined) out.health = entry.health;
    if (entry.currentLoad !== undefined) out.currentLoad = entry.currentLoad;
    if (entry.quality !== undefined) out.quality = entry.quality;
    if (entry.benchmarkScore !== undefined) out.quality = entry.benchmarkScore;
    if (entry.costClass !== undefined) out.costClass = entry.costClass;
  };
  const keys = [];
  if (candidate.provider) keys.push(candidate.provider);
  if (candidate.key && candidate.key !== candidate.provider) keys.push(candidate.key);
  const maps = [
    ['evidence', options.evidence],
    ['health', options.health],
    ['capacity', options.capacity],
    ['benchmarks', options.benchmarks],
  ];
  for (const [kind, map] of maps) {
    if (!map || typeof map !== 'object') continue;
    for (const key of keys) apply(map[key], kind);
  }
  return out;
}

/**
 * Build the failover evaluator's candidate list from the same live evidence
 * the role router already gathers. Every candidate carries its provenance:
 *   - local_model: provider = its provider kind (usually "ollama-local"),
 *     model = model identifier, costClass default "A", local = true,
 *     quality = displayTotal(model_scores) or null when unbenchmarked;
 *   - provider_cli: provider = provider kind, model = provider kind (the
 *     existing router records no per-CLI model), costClass default "B",
 *     local = false, quality only when a measured benchmark is supplied.
 *
 * `eligible` is derived from existing routing evidence only: qualified/active
 * local models returned by gatherCandidates are eligible; CLI providers need
 * auth_status=authenticated (already filtered) AND unattendedEligible=true.
 * No option can flip eligibility to true.
 */
function buildCandidates(db, options, now) {
  const { localModels, providers } = gatherCandidates(db, { now });
  const kindById = new Map(db.prepare('SELECT id, kind FROM providers').all().map((p) => [p.id, p.kind]));
  const candidates = [];

  for (const m of localModels) {
    const provider = kindById.get(m.provider_id) ?? 'ollama-local';
    const base = {
      key: `local:${m.identifier}`,
      type: 'local_model',
      kind: provider,
      identifier: m.identifier,
      provider,
      model: m.identifier,
      modelId: m.id,
      providerId: m.provider_id ?? null,
      scoreLevel: m.score_level ?? null,
      quality: m.displayTotal ?? null,
      benchmarkScore: m.displayTotal ?? null,
      costClass: 'A',
      local: true,
      locality: 'local',
      eligible: true, // gatherCandidates only returns qualified/active local models
    };
    const supplied = suppliedForCandidate(options, base);
    candidates.push({
      ...base,
      health: supplied.health,
      currentLoad: supplied.currentLoad,
      quality: supplied.quality ?? base.quality,
      benchmarkScore: supplied.quality ?? base.benchmarkScore,
      costClass: supplied.costClass ?? base.costClass,
    });
  }

  for (const p of providers) {
    const base = {
      key: `cli:${p.kind}`,
      type: 'provider_cli',
      kind: p.kind,
      provider: p.kind,
      model: p.kind,
      providerId: p.id,
      method: p.method ?? null,
      quality: null,
      benchmarkScore: null,
      costClass: 'B',
      local: false,
      locality: 'external',
      eligible: p.unattendedEligible === true, // §40 unattended gate, existing evidence
    };
    const supplied = suppliedForCandidate(options, base);
    candidates.push({
      ...base,
      health: supplied.health,
      currentLoad: supplied.currentLoad,
      quality: supplied.quality ?? null,
      benchmarkScore: supplied.quality ?? null,
      costClass: supplied.costClass ?? base.costClass,
    });
  }

  // One candidate per provider identity/model key. Multiple provider rows of
  // the same kind are alternative accounts of one provider; failover policy
  // never rotates accounts, so they collapse into a single candidate. Prefer
  // an unattended-eligible row when the same key appears more than once.
  const byKey = new Map();
  for (const c of candidates) {
    const previous = byKey.get(c.key);
    if (!previous || (!previous.eligible && c.eligible)) byKey.set(c.key, c);
  }
  return [...byKey.values()];
}

function candidateSummary(c) {
  return {
    type: c.type,
    kind: c.kind ?? c.provider,
    provider: c.provider,
    model: c.model,
    ...(c.type === 'local_model' ? { identifier: c.identifier } : {}),
    score: c.score,
    quality: c.quality,
    costClass: c.costClass,
  };
}

function capacityFromCandidate(c, devices) {
  if (c.type === 'local_model') {
    const device = devices.find((d) => d.state === 'online') ?? null;
    return { type: 'local_model', identifier: c.identifier, modelId: c.modelId ?? null, deviceId: device?.id ?? null, score: c.quality };
  }
  return { type: 'provider_cli', kind: c.provider, providerId: c.providerId ?? null };
}

/**
 * Persist a routing_decisions audit row only when the decision value exists in
 * the table's CHECK constraint. Failover/retry plans are returned unpersisted.
 */
function withPersistence(db, workItemId, roleSlug, plan, { persist, alternativesForRow }) {
  const alternatives = alternativesForRow ?? plan.alternatives ?? [];
  if (persist === false) {
    return { ...plan, persisted: false, persistedId: null, persistSkipReason: 'persist:false — plan returned without writing routing_decisions' };
  }
  if (!PERSISTABLE_SET.has(plan.decision)) {
    return {
      ...plan,
      persisted: false,
      persistedId: null,
      persistSkipReason: `decision "${plan.decision}" is not allowed by the routing_decisions CHECK constraint; failover plan returned without persisting`,
    };
  }
  const id = `rd_${randomUUID().slice(0, 8)}`;
  db.prepare(`INSERT INTO routing_decisions (id, work_item_id, decision, capacity_json, rationale_json, alternatives_json)
              VALUES (?,?,?,?,?,?)`)
    .run(id, workItemId, plan.decision, JSON.stringify(plan.capacity ?? {}), JSON.stringify([`role: ${roleSlug}`, ...(plan.rationale ?? [])]), JSON.stringify(alternatives));
  return { ...plan, persisted: true, persistedId: id, persistSkipReason: null };
}

/**
 * Route a work item for a role, composing existing role routing with failover
 * policy on an observed run failure.
 *
 * @param {object} db migrated shall-store database
 * @param {string} workItemId
 * @param {object} options
 * @param {string} options.roleSlug role slug to route for
 * @param {object|null} [options.failure] classified failure (classifyRunFailure output). Omitted => normal role route.
 * @param {number} [options.consecutiveFailures] consecutive ambiguous failures (unknown-state threshold input)
 * @param {boolean} [options.circuitOpen] persisted breaker is open for this provider
 * @param {object} [options.policy] failover policy overrides (classification/localOnly/minQuality can only be made stricter):
 *   allowedCostClasses, minQuality/minBenchmark, loadWeight, unknownFailureThreshold,
 *   cooldownMs, allowFailover (false = explicit "no fallback" policy), now
 * @param {object} [options.health]    caller-supplied live health by candidate key or provider identity
 * @param {object} [options.capacity]  caller-supplied currentLoad (and optionally health) by candidate key or provider identity
 * @param {object} [options.benchmarks] caller-supplied measured 0-100 quality for candidates without a model_scores row
 * @param {object} [options.evidence]  combined per-candidate evidence {health,currentLoad,quality,costClass}
 * @param {boolean} [options.persist=true] write a routing_decisions row when the decision value is allowed
 * @param {string} [options.mode] role routing mode override (as decideForRole)
 * @param {number} [options.now] epoch ms (defaults to Date.now() for failure paths; pass for deterministic tests)
 * @returns {object} plan: see docs/guides/FAILOVER_ROUTING_INTEGRATION.md
 */
export function routeForRoleWithFailover(db, workItemId, options = {}) {
  const { roleSlug, failure = null, policy: rawPolicy = {}, persist = true, mode } = options;
  if (typeof roleSlug !== 'string' || !roleSlug.trim()) throw new TypeError('roleSlug is required');
  const policy = rawPolicy && typeof rawPolicy === 'object' && !Array.isArray(rawPolicy) ? rawPolicy : {};

  // The normal role decision is always computed first: it is the unchanged
  // answer when there is no failure and the `original` evidence when there is.
  const normalOpts = { mode };
  if (options.now !== undefined) normalOpts.now = options.now;
  if (options.allowImplicitHost !== undefined) normalOpts.allowImplicitHost = options.allowImplicitHost;
  const normal = decideForRole(db, workItemId, roleSlug, normalOpts);

  const normalPlan = () => withPersistence(
    db, workItemId, roleSlug,
    { ...normal, chosenRole: roleSlug, preserveWork: true },
    { persist },
  );

  if (!failure) return normalPlan();

  const item = db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId);
  const role = db.prepare('SELECT * FROM agent_roles WHERE slug = ? AND archived = 0').get(roleSlug);
  const prefRow = role ? db.prepare('SELECT * FROM routing_prefs WHERE role_id = ?').get(role.id) : null;
  const pref = parsePrefRow(prefRow);
  const effectiveMode = mode ?? pref.routing_mode ?? 'automatic';
  const now = Number.isFinite(options.now)
    ? options.now
    : (Number.isFinite(policy.now) ? policy.now : Date.now());

  const original = {
    roleSlug,
    decision: normal.decision,
    capacity: normal.capacity ?? {},
    rationale: normal.rationale ?? [],
  };

  const evalFailure = {
    ...failure,
    consecutiveFailures: options.consecutiveFailures ?? failure.consecutiveFailures ?? failure.failures ?? failure.failureCount ?? 0,
    circuitOpen: options.circuitOpen ?? failure.circuitOpen ?? false,
  };

  const recoveryFor = (failed) => {
    const opts = { now };
    if (policy.cooldownMs !== undefined) opts.cooldownMs = policy.cooldownMs;
    return nextRecoveryProbe(failed, opts);
  };

  // Role authorization is a hard gate that failover cannot bypass. If the
  // role may not receive this classification at all, no alternative is tried.
  if (pref.max_classification && classIndex(item.classification) > classIndex(pref.max_classification)) {
    const reason = `role "${roleSlug}" may not receive classification "${item.classification}" (ceiling "${pref.max_classification}"); failover was not evaluated`;
    const stateForPlan = typeof evalFailure.state === 'string' && evalFailure.state.trim()
      ? evalFailure.state.trim().toLowerCase().replace(/[\s-]+/g, '_')
      : classifyProviderFailure(evalFailure).state;
    const plan = {
      decision: 'waiting',
      capacity: {},
      chosenRole: roleSlug,
      role: roleSlug,
      mode: effectiveMode,
      original,
      failureState: stateForPlan,
      rationale: [...normal.rationale, `failover blocked by role ceiling: ${reason}`],
      alternatives: [],
      waiting: { reason, recovery: recoveryFor(evalFailure) },
      preserveWork: true,
    };
    return withPersistence(db, workItemId, roleSlug, plan, { persist });
  }

  const classification = item.classification;
  const prefMin = typeof pref.min_benchmark === 'number' && Number.isFinite(pref.min_benchmark) ? pref.min_benchmark : 0;
  const policyMin = policy.minQuality ?? policy.minBenchmark ?? 0;
  const minQuality = Math.max(prefMin, policyMin);
  const localOnly = LOCAL_ONLY_SET.has(classification) || pref.local_only === 1 || effectiveMode === 'local_only' || policy.localOnly === true;

  const evalPolicy = {
    ...policy,
    classification,             // item classification always wins; caller cannot override
    localOnly,                  // classification / role pref / mode / policy can only add strictness
    minQuality,                 // role pref min_benchmark is a floor on failover quality
    now,
  };

  const candidates = buildCandidates(db, options, now);
  const evaluation = evaluateFailover({ failure: evalFailure, candidates, policy: evalPolicy });

  // A classified "available" state is not a failure: return the normal role plan.
  if (evaluation.failureState === 'available') return normalPlan();

  const rationale = [
    `role failover evaluation for "${roleSlug}" · failure state "${evaluation.failureState}" · classification "${classification}"`,
    ...normal.rationale,
    ...evaluation.rationale,
  ];

  let outcome = evaluation;
  let policyBlocked = null;
  if (policy.allowFailover === false && evaluation.decision === 'failover') {
    policyBlocked = evaluation.candidate;
    const reason = `policy.allowFailover is false: eligible alternative ${evaluation.candidate.provider}/${evaluation.candidate.model} was not selected; work is preserved and waits`;
    outcome = {
      ...evaluation,
      decision: 'waiting',
      originalDecision: 'failover',
      candidate: null,
      reason,
      rationale: [...evaluation.rationale, reason],
      blockedCandidate: candidateSummary(evaluation.candidate),
    };
    rationale.push(reason);
  }

  const failover = { ...outcome, applied: outcome.decision === 'failover' };

  if (outcome.decision === 'failover') {
    const selected = outcome.candidate;
    const devices = gatherCandidates(db, { now }).devices;
    const capacity = capacityFromCandidate(selected, devices);
    const alternatives = outcome.ranked.slice(1).map(candidateSummary);
    const plan = {
      decision: 'failover',
      capacity,
      chosenRole: roleSlug,
      role: roleSlug,
      mode: effectiveMode,
      original,
      failureState: outcome.failureState,
      failover,
      rationale,
      alternatives,
      preserveWork: true,
    };
    // 'failover' is not a routing_decisions CHECK value: withPersistence returns
    // the plan unpersisted and explains why.
    return withPersistence(db, workItemId, roleSlug, plan, { persist });
  }

  // 'waiting' (no eligible alternative / policy forbids fallback) or 'retry'
  // (ambiguous failure below the unknown-failure threshold) preserve the work
  // and carry a recovery probe for the original provider.
  const waiting = { reason: outcome.reason, recovery: recoveryFor(evalFailure) };
  const alternatives = outcome.decision === 'waiting' && outcome.ranked?.length
    ? outcome.ranked.map(candidateSummary)
    : [];
  const plan = {
    decision: outcome.decision,
    capacity: {},
    chosenRole: roleSlug,
    role: roleSlug,
    mode: effectiveMode,
    original,
    failureState: outcome.failureState,
    failover,
    rationale,
    alternatives,
    waiting,
    preserveWork: true,
  };
  const persistedPlan = withPersistence(db, workItemId, roleSlug, plan, { persist, alternativesForRow: alternatives });
  if (policyBlocked) persistedPlan.blockedCandidate = candidateSummary(policyBlocked);
  return persistedPlan;
}
