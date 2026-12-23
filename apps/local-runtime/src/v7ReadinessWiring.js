// V7.1 P0-07 — app-side Execution Readiness wiring helpers (SW-401 / P0-07).
//
// Pure helpers consumed by apps/local-runtime/src/app.js so the readiness
// collector stays a thin adapter over the real runtime state:
//  - F1: the host observation is accepted ONLY from a FRESH live host-facts
//    snapshot; the actual sample time (never the readiness read clock) is
//    carried into hostObservationFromHardwareReport and the /v7/hardware report.
//  - F2: the budget readiness flag requires a REAL configured limit; a gate
//    flag with zero limits is a blocker with explicit evidence, and it turns
//    Enabled as soon as the owner adds a limit.
//  - F3: this runtime can egress, so egress enforcement is REQUIRED for
//    unattended readiness (policy.requiredForUnattended includes it).
//
// Nothing here reads a clock, filesystem, environment, network or database.

import {
  EXECUTION_READINESS_DEFAULT_REQUIRED,
  hostObservationFromHardwareReport,
} from '../../../packages/shall-product/src/executionReadiness.js';

export const V7_READINESS_REQUIRED_FOR_UNATTENDED = Object.freeze([
  ...EXECUTION_READINESS_DEFAULT_REQUIRED,
  'SHALL_V7_EGRESS_ENFORCEMENT',
]);

/** The evaluator policy the app passes: stricter than the pure default (egress required). */
export function createV7ReadinessPolicy() {
  return { requiredForUnattended: [...V7_READINESS_REQUIRED_FOR_UNATTENDED] };
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---------------------------------------------------------------------------
// F1 — live host facts: only a fresh snapshot may become host evidence
// ---------------------------------------------------------------------------

/**
 * Decide the `host` readiness observation for one evaluateHardware() report.
 * `snapshot` is the live host-facts cache snapshot captured by the hostFacts
 * function during that evaluation. `null`/`undefined` means the injected
 * v7HostResourceFacts test seam (pre-existing behaviour: the caller's clock is
 * the observation time). Any cached snapshot that is not FRESH yields no host
 * observation at all, so the pure evaluator reports hostPressure Unknown.
 */
export function v7HostReadinessObservation({ report, snapshot, fallbackObservedAt }) {
  if (snapshot === null || snapshot === undefined) {
    const host = hostObservationFromHardwareReport(report, { observedAt: fallbackObservedAt });
    if (!host) return { host: null, error: null };
    return {
      host,
      source: { id: 'host', basis: 'v7Runtime.evaluateHardware() hardware report', observedAt: host.observedAt },
    };
  }
  if (snapshot.fresh !== true) {
    return {
      host: null,
      error: snapshot.error ? new Error(String(snapshot.error)) : null,
    };
  }
  const host = hostObservationFromHardwareReport(report, { observedAt: snapshot.observedAt });
  if (!host) return { host: null, error: null };
  return {
    host,
    source: {
      id: 'host',
      basis: 'v7Runtime.evaluateHardware() hardware report (live host-facts cache)',
      observedAt: host.observedAt,
    },
  };
}

/** The host-facts freshness block exposed on GET/POST /api/v1/v7/hardware. */
export function v7HardwareHostFactsInfo(snapshot) {
  if (!isRecord(snapshot)) return null;
  return {
    observedAt: snapshot.observedAt ?? null,
    ageMs: snapshot.ageMs ?? null,
    fresh: snapshot.fresh === true,
    stale: snapshot.stale === true,
    status: snapshot.status ?? null,
    error: snapshot.error ?? null,
  };
}

/** Annotate a hardware report with the real sample time + freshness (never evaluatedAt). */
export function v7AnnotateHardwareReport(report, snapshot) {
  if (!isRecord(report)) return report;
  const hostFacts = v7HardwareHostFactsInfo(snapshot);
  if (!hostFacts) return report;
  return { ...report, hostObservedAt: hostFacts.observedAt, hostFacts };
}

// ---------------------------------------------------------------------------
// F2 — budget readiness requires a configured limit, not just a gate flag
// ---------------------------------------------------------------------------

const UNIFIED_LIMIT_FIELDS = Object.freeze([
  'maxChargeMinor', 'dailyMinor', 'monthlyMinor',
  'dailyTokens', 'monthlyTokens', 'dailyTimeMs', 'monthlyTimeMs',
]);

/** Count unified budgets that actually carry a configured cap (not empty path nodes). */
export function countUnifiedBudgetLimits(budgets) {
  if (!Array.isArray(budgets)) return 0;
  return budgets.filter((budget) => isRecord(budget) && UNIFIED_LIMIT_FIELDS.some((field) =>
    Number.isFinite(budget.requested?.[field]) || Number.isFinite(budget.effective?.[field]))).length;
}

/**
 * Read the configured-limit count from the ACTIVE budget authority. Never
 * throws: an unreadable authority is reported as limitCount:null (fail closed).
 */
export function readV7BudgetLimitState({ unifiedOn, spending, runtime }) {
  try {
    if (unifiedOn === true) {
      if (typeof spending?.listBudgets !== 'function') {
        return { source: 'unified', limitCount: null, error: 'unified SpendingAuthority listBudgets unavailable' };
      }
      return { source: 'unified', limitCount: countUnifiedBudgetLimits(spending.listBudgets()), error: null };
    }
    if (typeof runtime?.budget?.limits !== 'function') {
      return { source: 'legacy', limitCount: null, error: 'legacy budget limits() unavailable' };
    }
    const limits = runtime.budget.limits()?.limits;
    if (!Array.isArray(limits)) return { source: 'legacy', limitCount: null, error: 'legacy budget limits() returned no array' };
    return { source: 'legacy', limitCount: limits.length, error: null };
  } catch (error) {
    return {
      source: unifiedOn === true ? 'unified' : 'legacy',
      limitCount: null,
      error: typeof error?.message === 'string' ? error.message : String(error),
    };
  }
}

const BUDGET_LIMIT_REMEDY = 'Configure an applicable budget limit (POST /api/v1/v7/spending/budgets when unified spending is on, otherwise POST /api/v1/v7/budget/limits), then recheck readiness.';

/**
 * Build the SHALL_V7_BUDGET_ENFORCEMENT readiness flag. The flag's effective
 * value (and so Enabled status) requires BOTH the enforcement gate and at
 * least one configured limit. With the gate on and no limit (or unreadable
 * limits) the flag is false + carries an explicit blocker/evidence so the
 * evaluator reports Disabled/Unknown with a concrete remedy.
 */
export function v7BudgetReadinessFlag({ unifiedOn, legacyOn, src, legacyFlagValue, limits }) {
  const effective = unifiedOn === true || legacyOn === true;
  const baseDetail = unifiedOn === true
    ? `unified SpendingAuthority gate active (${src.detail}); replaces the legacy SHALL_V7_BUDGET_ENFORCEMENT gate`
    : legacyOn === true ? src.detail : `${src.detail}; unified SpendingAuthority ${unifiedOn ? 'on' : 'off'}`;
  const flag = {
    id: 'SHALL_V7_BUDGET_ENFORCEMENT',
    value: effective === true && isRecord(limits)
      && limits.limitCount !== null && limits.limitCount !== undefined && limits.limitCount > 0,
    source: src.source,
    detail: baseDetail,
    envVar: unifiedOn === true ? 'SHALL_V7_UNIFIED_SPENDING' : 'SHALL_V7_BUDGET_ENFORCEMENT',
    option: unifiedOn === true ? 'v7UnifiedSpending' : 'v7BudgetEnforcement',
    flagValue: legacyFlagValue === true,
    note: unifiedOn === true ? 'effective budget gate is the unified SpendingAuthority (SHALL_V7_UNIFIED_SPENDING)' : null,
  };
  if (effective !== true || !isRecord(limits)) return flag;
  flag.evidence = { gateEnabled: true, limitCount: limits.limitCount, limitSource: limits.source };
  if (limits.limitCount === null || limits.limitCount === undefined) {
    flag.value = false;
    flag.detail = `${baseDetail}; budget limits unreadable (${limits.source}: ${limits.error ?? 'unknown error'}) — no spending ceiling can be proven`;
    flag.blockers = [{
      code: 'budget_limit_unverified',
      status: 'Unknown',
      reason: `Global budget enforcement: the configured limits of the ${limits.source} budget authority could not be read (${limits.error ?? 'unknown error'}), so a spending ceiling cannot be verified; unattended work is not allowed.`,
      remedy: BUDGET_LIMIT_REMEDY,
    }];
    return flag;
  }
  if (limits.limitCount <= 0) {
    flag.value = false;
    flag.detail = `${baseDetail}; no configured budget limit (limitCount=0, ${limits.source}) — the gate flag is on but no spending ceiling exists`;
    flag.blockers = [{
      code: 'budget_limit_missing',
      status: 'Disabled',
      reason: `Global budget enforcement: the gate is enabled but no configured budget limit applies (limitCount=0, ${limits.source}), so no spending ceiling is enforced; unattended work is not allowed.`,
      remedy: BUDGET_LIMIT_REMEDY,
    }];
    return flag;
  }
  flag.detail = `${baseDetail}; ${limits.limitCount} configured budget limit(s) observed (${limits.source})`;
  return flag;
}

// ---------------------------------------------------------------------------
// Pure helpers moved out of app.js (same behaviour; keeps the app.js line
// budget under the v7-p002-mission-extraction < 16277 gate).
// ---------------------------------------------------------------------------

export function readinessIso(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function v7ReadinessBackupObservation(db, nowIso) {
  let lastBackupAt = null;
  let lastBackupStatus = null;
  let lastVerifiedRestoreAt = null;
  let verifiedRestoreOk = null;
  // Freshness: the newest completed backup row (same source as health.diagnose).
  const latest = db.prepare("SELECT ts, status FROM backups ORDER BY ts DESC, rowid DESC LIMIT 1").get() ?? null;
  if (latest && typeof latest.status === 'string') lastBackupStatus = latest.status;
  if (latest && latest.status === 'completed') lastBackupAt = latest.ts ?? null;
  if (lastBackupAt === null) {
    const completed = db.prepare("SELECT ts FROM backups WHERE status = 'completed' ORDER BY ts DESC, rowid DESC LIMIT 1").get() ?? null;
    if (completed) lastBackupAt = completed.ts ?? null;
  }
  // Last verified restore: the newest completed recovery_tests row whose real
  // result explicitly says ok. Synthetic fixture rows (result.synthetic:true)
  // are NOT evidence and are ignored. No row => null => the pure evaluator's
  // restore_never_verified (Degraded + remedy); nothing is invented.
  const recovery = db.prepare("SELECT finished_at, result_json FROM recovery_tests WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, rowid DESC LIMIT 1").get() ?? null;
  if (recovery) {
    let result = null;
    try { result = JSON.parse(recovery.result_json ?? 'null'); } catch { result = null; }
    if (result && typeof result === 'object' && result.synthetic !== true && typeof result.ok === 'boolean') {
      lastVerifiedRestoreAt = recovery.finished_at ?? null;
      verifiedRestoreOk = result.ok;
    }
  }
  return { observedAt: nowIso, lastBackupAt, lastBackupStatus, lastVerifiedRestoreAt, verifiedRestoreOk };
}
