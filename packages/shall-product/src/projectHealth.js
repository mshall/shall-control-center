/**
 * V7.1 P1-08 — pure deterministic project health evaluator.
 *
 * A data-in / data-out decision core for a single authorized project snapshot.
 * The caller supplies the evidence the host actually observed (CI runs, check
 * results, risk register, delivery records, dependency inventory, owners,
 * coverage, security posture) and an injected clock (`options.now` or
 * `options.clock`). The evaluator returns ONE deeply frozen canonical DTO:
 * health status, severity, severity trend, unhealthy reasons, next actions and
 * the accountable owner, plus per-dimension detail, freshness and a digest.
 *
 * Hard honesty rules enforced here:
 *   - `healthy` requires fresh, present evidence in every dimension and zero
 *     warnings. It is NEVER returned when a mandatory CI run or mandatory check
 *     failed, an open critical risk exists, security evidence is stale/failing,
 *     an owner is missing, a dependency has a critical vulnerability, mandatory
 *     evidence is unknown/undated, or any warning is present.
 *   - Missing evidence is `unknown`, never healthy. `undefined`/`null` for a
 *     section means "not supplied"; an explicit empty array means "supplied and
 *     there are none". The two are deliberately different.
 *   - Stale evidence is flagged in `freshness.staleEvidence` and produces a
 *     reason. Only the current (latest-per-workflow) CI runs count.
 *   - There is no wall clock, filesystem, network, timer, randomness or process
 *     access. The only import is node:crypto for SHA-256. Inputs are never
 *     mutated.
 *   - Every free-text field copied into the DTO is redacted and bounded first.
 *   - A next action is a descriptor only: nothing is executed, nothing is
 *     mutated, nothing is granted.
 *
 * Precedence for the overall status:
 *   blocker reason -> `unhealthy`
 *   else unknown reason -> `unknown`
 *   else warning reason -> `degraded`
 *   else -> `healthy`
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-08
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md V7-C3-01..04
 *   docs/implementation/workstreams/v71-p108-project-graph.md
 *   docs/implementation/workstreams/v71-p108-project-health.md
 *
 * Import:
 *   import { evaluateProjectHealth } from '@shall/shall-product/src/projectHealth.js';
 */

import { createHash } from 'node:crypto';

export const PROJECT_HEALTH_SCHEMA = 'shall.projectHealth.v1';
export const PROJECT_HEALTH_VERSION = 1;
export const PROJECT_HEALTH_KIND = 'shall.project-health';
export const PROJECT_HEALTH_REDACTED = '[REDACTED]';

export const PROJECT_HEALTH_STATUSES = Object.freeze(['healthy', 'degraded', 'unknown', 'unhealthy']);
/** 0 is the best state; used for trend comparison only. */
export const PROJECT_HEALTH_STATUS_RANK = Object.freeze({ healthy: 0, degraded: 1, unknown: 2, unhealthy: 3 });

export const PROJECT_HEALTH_SEVERITIES = Object.freeze(['none', 'low', 'medium', 'high', 'critical', 'unknown']);
export const PROJECT_HEALTH_SEVERITY_RANK = Object.freeze({
  none: 0,
  low: 1,
  medium: 2,
  unknown: 2,
  high: 3,
  critical: 4,
});

export const PROJECT_HEALTH_TREND_DIRECTIONS = Object.freeze(['improving', 'stable', 'declining', 'unknown']);
export const PROJECT_HEALTH_DIMENSIONS = Object.freeze([
  'ci',
  'checks',
  'risks',
  'delivery',
  'dependencies',
  'ownership',
  'coverage',
  'security',
]);
export const PROJECT_HEALTH_REASON_CLASSIFICATIONS = Object.freeze(['blocker', 'unknown', 'warning']);
export const PROJECT_HEALTH_REASON_CLASSIFICATION_RANK = Object.freeze({ blocker: 0, unknown: 1, warning: 2 });

/** Read-only descriptor boundaries. No capability to act is granted. */
export const PROJECT_HEALTH_ACCESS = Object.freeze({
  readOnly: true,
  automatic: false,
  executesActions: false,
  mutatesProject: false,
  grantsAuthorization: false,
  actionDescriptorsOnly: true,
  requiresOwnerAction: true,
});

export const DEFAULT_PROJECT_HEALTH_POLICY = Object.freeze({
  staleAfterHours: 24,
  securityStaleAfterHours: 24,
  dependencyStaleAfterHours: 168,
  deliveryWindowDays: 14,
  minimumCoveragePercent: 70,
});

export const PROJECT_HEALTH_POLICY_FIELDS = Object.freeze([
  'staleAfterHours',
  'securityStaleAfterHours',
  'dependencyStaleAfterHours',
  'deliveryWindowDays',
  'minimumCoveragePercent',
]);

export class ProjectHealthError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'ProjectHealthError';
    this.code = code;
  }
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_TEXT = 240;
const MAX_ID = 160;
const REDACT_INPUT_CAP = 4000;
const REDACTED = PROJECT_HEALTH_REDACTED;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;

function fail(code, message) {
  throw new ProjectHealthError(code, message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function timeMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function firstTime(...values) {
  for (const value of values) {
    const ms = timeMs(value);
    if (ms !== null) return ms;
  }
  return null;
}

function iso(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

function roundAgeHours(ageMs) {
  return Math.round((ageMs / HOUR_MS) * 100) / 100;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (type === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return 'null';
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Redaction (display safeguard; inputs are still untrusted caller data)
// ---------------------------------------------------------------------------

/**
 * Redact credential-shaped text and bound its length. Returns a single-line
 * string. Handles PEM blocks, URL userinfo/query/fragment, Bearer/Basic values,
 * sensitive key=value pairs, well-known token prefixes and JWTs.
 *
 * @param {unknown} value
 * @param {number} [maxLength]
 * @param {string[]} [markers] additional literal markers to scrub
 * @returns {string}
 */
export function redactSecrets(value, maxLength = 500, markers = []) {
  if (typeof value !== 'string') return '';
  let s = value.slice(0, REDACT_INPUT_CAP);
  if (Array.isArray(markers)) {
    for (const marker of markers) {
      if (typeof marker === 'string' && marker.length > 0) s = s.split(marker).join(REDACTED);
    }
  }
  s = s.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    REDACTED,
  );
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/\b([a-z][a-z0-9+.-]*):\/\/([^\s/@]+)@/gi, '$1://[REDACTED]@');
  s = s.replace(/\b(https?:\/\/[^\s?#)]+)[?#][^\s)]*/gi, '$1 [link details omitted]');
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=\-]+/gi, '$1 [REDACTED]');
  s = s.replace(
    /\b(access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|x-api-key|secret|password|passwd|pwd|passphrase|authorization|cookie|private[_-]?key|credential|token)\b["']?\s*[:=]\s*["']?[^\s"',;&]+/gi,
    '$1=[REDACTED]',
  );
  s = s.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|glpat-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-(?:proj-)?[A-Za-z0-9_-]{12,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,})\b/g,
    REDACTED,
  );
  s = s.replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, REDACTED);
  s = s.replace(
    /\b(?=[A-Za-z0-9_\-+=]{32,}\b)(?=[A-Za-z0-9_\-+=]*[A-Za-z])(?=[A-Za-z0-9_\-+=]*[0-9])[A-Za-z0-9_\-+=]{32,}\b/g,
    REDACTED,
  );
  s = s.replace(/\s+/g, ' ').trim();
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 500;
  if (s.length > limit) s = `${s.slice(0, Math.max(0, limit - 1))}…`;
  return s;
}

function safeText(ctx, value, max = MAX_TEXT) {
  if (typeof value !== 'string') return '';
  const collapsed = value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  const out = redactSecrets(value, max, ctx.markers);
  if (out.includes(REDACTED) && !collapsed.includes(REDACTED)) ctx.redaction.redactedValues += 1;
  return out;
}

function safeId(ctx, value, fallback) {
  const cleaned = safeText(ctx, value, MAX_ID);
  return cleaned || fallback;
}

function safeOptionalText(ctx, value, max = MAX_TEXT) {
  const text = safeText(ctx, value, max);
  return text || null;
}

// ---------------------------------------------------------------------------
// Reason catalog (static; the only place messages/actions are defined)
// ---------------------------------------------------------------------------

const REASON_DEFINITIONS = [
  // CI
  ['mandatory_ci_failed', 'ci', 'blocker', 'high',
    'A mandatory CI workflow is failing in its latest run.',
    'Restore the failing mandatory CI workflow to green, then re-evaluate.'],
  ['optional_ci_failed', 'ci', 'warning', 'medium',
    'An optional CI workflow is failing in its latest run.',
    'Fix the failing optional CI workflow or confirm it is informational.'],
  ['mandatory_ci_pending', 'ci', 'unknown', 'unknown',
    'A mandatory CI workflow has no completed passing result (pending, running, cancelled, skipped or missing).',
    'Wait for the mandatory CI workflow to finish or run it, then re-evaluate with a final result.'],
  ['optional_ci_pending', 'ci', 'warning', 'low',
    'An optional CI workflow has no completed passing result.',
    'Let the optional CI workflow finish or confirm it is informational.'],
  ['ci_status_unknown', 'ci', 'unknown', 'unknown',
    'A mandatory CI workflow has an unrecognized outcome.',
    'Record the final outcome of the mandatory CI workflow and re-evaluate.'],
  ['ci_evidence_missing', 'ci', 'unknown', 'unknown',
    'No CI run evidence was supplied.',
    'Supply the latest CI runs with workflow names, outcomes and timestamps.'],
  ['ci_evidence_stale', 'ci', 'warning', 'medium',
    'CI evidence is older than the CI freshness window.',
    'Re-run or refresh the CI evidence, then re-evaluate.'],
  ['ci_evidence_undated', 'ci', 'unknown', 'unknown',
    'CI evidence has no usable observation timestamp.',
    'Provide a valid completion timestamp for the current CI runs.'],
  ['ci_timestamp_future', 'ci', 'unknown', 'unknown',
    'CI evidence is dated in the future relative to the evaluation clock.',
    'Correct the CI evidence timestamp or the evaluation clock, then re-evaluate.'],
  // checks
  ['mandatory_check_failed', 'checks', 'blocker', 'high',
    'A mandatory check is failing.',
    'Fix every failing mandatory check shown in the evidence, then re-evaluate.'],
  ['optional_check_failed', 'checks', 'warning', 'medium',
    'An optional check is failing.',
    'Fix the failing optional check or confirm it is informational.'],
  ['mandatory_check_pending', 'checks', 'unknown', 'unknown',
    'A mandatory check has no completed passing result.',
    'Complete or re-run the mandatory check, then re-evaluate.'],
  ['optional_check_pending', 'checks', 'warning', 'low',
    'An optional check has no completed passing result.',
    'Complete the optional check or confirm it is informational.'],
  ['check_status_unknown', 'checks', 'unknown', 'unknown',
    'A mandatory check has an unrecognized outcome.',
    'Record the outcome of the mandatory check and re-evaluate.'],
  ['checks_evidence_missing', 'checks', 'unknown', 'unknown',
    'No check evidence was supplied.',
    'Supply the latest check results (or an explicit empty list when none exist).'],
  ['check_evidence_stale', 'checks', 'warning', 'medium',
    'Check evidence is older than the check freshness window.',
    'Re-run or refresh the checks, then re-evaluate.'],
  ['check_evidence_undated', 'checks', 'unknown', 'unknown',
    'Check evidence has no usable observation timestamp.',
    'Provide a valid observation timestamp for the checks.'],
  ['check_timestamp_future', 'checks', 'unknown', 'unknown',
    'Check evidence is dated in the future relative to the evaluation clock.',
    'Correct the check timestamp or the evaluation clock, then re-evaluate.'],
  // risks
  ['critical_risk_open', 'risks', 'blocker', 'critical',
    'An open risk is rated critical.',
    'Mitigate or close every open critical risk, then re-evaluate.'],
  ['high_risk_open', 'risks', 'warning', 'high',
    'An open risk is rated high.',
    'Mitigate or close the open high risks and assign an owner.'],
  ['medium_risk_open', 'risks', 'warning', 'medium',
    'An open risk is rated medium.',
    'Track the open medium risks with an owner and due date.'],
  ['low_risk_open', 'risks', 'warning', 'low',
    'An open risk is rated low.',
    'Track the open low risks to closure.'],
  ['risk_severity_unknown', 'risks', 'unknown', 'unknown',
    'An open risk has no recognized severity.',
    'Classify the open risk severity, then re-evaluate.'],
  ['risk_overdue', 'risks', 'warning', 'medium',
    'An open risk is past its due date.',
    'Review or close the overdue risk with its owner.'],
  ['risk_owner_missing', 'risks', 'warning', 'medium',
    'An open critical or high risk has no owner.',
    'Assign an owner to the open critical and high risks.'],
  ['risk_evidence_missing', 'risks', 'unknown', 'unknown',
    'No risk register evidence was supplied.',
    'Supply the risk register (or an explicit empty list when no risks are known).'],
  // delivery
  ['delivery_evidence_missing', 'delivery', 'unknown', 'unknown',
    'No delivery evidence was supplied.',
    'Supply recent delivery records with outcomes and timestamps.'],
  ['delivery_evidence_undated', 'delivery', 'unknown', 'unknown',
    'Delivery evidence has no usable timestamp.',
    'Provide a completion timestamp for the delivery records.'],
  ['delivery_timestamp_future', 'delivery', 'unknown', 'unknown',
    'Delivery evidence is dated in the future relative to the evaluation clock.',
    'Correct the delivery timestamp or the evaluation clock, then re-evaluate.'],
  ['no_recent_delivery', 'delivery', 'warning', 'medium',
    'No delivery was recorded inside the delivery window.',
    'Deliver a verified change inside the delivery window or confirm the project is intentionally dormant.'],
  ['recent_delivery_failed', 'delivery', 'warning', 'high',
    'A delivery inside the delivery window failed or was rolled back.',
    'Investigate the failed delivery and roll back or re-deliver safely.'],
  ['delivery_status_unknown', 'delivery', 'unknown', 'unknown',
    'A delivery has an unrecognized outcome.',
    'Record the final delivery outcome, then re-evaluate.'],
  // dependencies
  ['dependency_critical_vulnerability', 'dependencies', 'blocker', 'critical',
    'A dependency has a known critical vulnerability.',
    'Remediate or upgrade the dependency with a critical vulnerability before proceeding.'],
  ['dependency_high_vulnerability', 'dependencies', 'warning', 'high',
    'A dependency has a known high vulnerability.',
    'Remediate or upgrade the dependency with a high vulnerability.'],
  ['dependency_vulnerabilities_open', 'dependencies', 'warning', 'medium',
    'A dependency has known vulnerabilities.',
    'Address the known dependency vulnerabilities and re-check.'],
  ['dependency_evidence_stale', 'dependencies', 'warning', 'medium',
    'Dependency evidence is stale or older than the dependency freshness window.',
    'Refresh the dependency inventory and vulnerability check, then re-evaluate.'],
  ['dependency_outdated', 'dependencies', 'warning', 'low',
    'A dependency is outdated.',
    'Plan an upgrade for the outdated dependency.'],
  ['dependency_evidence_missing', 'dependencies', 'unknown', 'unknown',
    'No dependency evidence was supplied.',
    'Supply the dependency inventory with version, vulnerability and check timestamp data.'],
  ['dependency_evidence_undated', 'dependencies', 'unknown', 'unknown',
    'A dependency has no usable last-checked timestamp.',
    'Provide lastCheckedAt for every dependency.'],
  ['dependency_timestamp_future', 'dependencies', 'unknown', 'unknown',
    'Dependency evidence is dated in the future relative to the evaluation clock.',
    'Correct the dependency timestamp or the evaluation clock, then re-evaluate.'],
  // ownership
  ['owner_missing', 'ownership', 'blocker', 'high',
    'No active accountable project owner is recorded.',
    'Assign an accountable owner for the project and record it in the ownership evidence.'],
  // coverage
  ['coverage_missing', 'coverage', 'unknown', 'unknown',
    'No coverage evidence was supplied.',
    'Measure coverage and supply the percentage with an observation timestamp.'],
  ['coverage_invalid', 'coverage', 'unknown', 'unknown',
    'Coverage evidence is not a percentage between 0 and 100.',
    'Correct the coverage percentage and re-evaluate.'],
  ['coverage_below_target', 'coverage', 'warning', 'medium',
    'Coverage is below the configured target.',
    'Raise coverage to the configured target or record an owner-approved exception.'],
  ['coverage_evidence_stale', 'coverage', 'warning', 'medium',
    'Coverage evidence is older than the coverage freshness window.',
    'Re-measure coverage, then re-evaluate.'],
  ['coverage_evidence_undated', 'coverage', 'unknown', 'unknown',
    'Coverage evidence has no usable observation timestamp.',
    'Provide a valid observation timestamp for the coverage measurement.'],
  ['coverage_timestamp_future', 'coverage', 'unknown', 'unknown',
    'Coverage evidence is dated in the future relative to the evaluation clock.',
    'Correct the coverage timestamp or the evaluation clock, then re-evaluate.'],
  // security
  ['security_posture_failing', 'security', 'blocker', 'critical',
    'The security posture is failing.',
    'Resolve the failing security posture before claiming the project is healthy.'],
  ['security_critical_findings', 'security', 'blocker', 'critical',
    'Security posture reports open critical findings.',
    'Remediate the open critical security findings and re-scan.'],
  ['security_high_findings', 'security', 'warning', 'high',
    'Security posture reports open high findings.',
    'Remediate the open high security findings.'],
  ['security_posture_degraded', 'security', 'warning', 'medium',
    'The security posture needs attention.',
    'Review the security posture findings and restore a passing posture.'],
  ['security_evidence_stale', 'security', 'blocker', 'high',
    'Security posture evidence is stale or older than the security freshness window.',
    'Re-run the security scan and re-evaluate; stale security evidence cannot support a healthy status.'],
  ['security_evidence_missing', 'security', 'unknown', 'unknown',
    'No security posture evidence was supplied.',
    'Supply a fresh security posture result with an observation timestamp.'],
  ['security_evidence_undated', 'security', 'unknown', 'unknown',
    'Security posture evidence has no usable observation timestamp.',
    'Provide a valid observation timestamp for the security scan.'],
  ['security_timestamp_future', 'security', 'unknown', 'unknown',
    'Security posture evidence is dated in the future relative to the evaluation clock.',
    'Correct the security evidence timestamp or the evaluation clock, then re-evaluate.'],
  ['security_posture_unknown', 'security', 'unknown', 'unknown',
    'The security posture is unknown or unrecognized.',
    'Record the security posture (passing, attention or failing) and re-evaluate.'],
  ['secret_scan_failed', 'security', 'blocker', 'high',
    'The secret scan is failing.',
    'Remove the exposed secret, rotate it and re-run the secret scan before proceeding.'],
  ['secret_scan_unknown', 'security', 'unknown', 'unknown',
    'The secret scan status is unknown.',
    'Run the secret scan or record its outcome, then re-evaluate.'],
];

export const PROJECT_HEALTH_REASON_CATALOG = deepFreeze(
  Object.fromEntries(
    REASON_DEFINITIONS.map(([code, category, classification, severity, message, action]) => [
      code,
      { code, category, classification, severity, message, action },
    ]),
  ),
);

// ---------------------------------------------------------------------------
// Outcome normalization
// ---------------------------------------------------------------------------

const PASSED = new Set(['success', 'succeeded', 'passed', 'passing', 'pass', 'green', 'ok', 'clean']);
const FAILED = new Set([
  'failure', 'failed', 'failing', 'fail', 'timed_out', 'timeout', 'action_required',
  'startup_failure', 'error', 'errored', 'broken', 'red',
]);
const PENDING = new Set([
  'pending', 'queued', 'in_progress', 'inprogress', 'running', 'waiting',
  'requested', 'waiting_for_approval', 'cancelled', 'canceled',
]);
const SKIPPED = new Set(['skipped', 'neutral', 'not_applicable', 'n/a', 'na']);

function normalizeOutcome(raw, keys = ['conclusion', 'result', 'outcome', 'status', 'state']) {
  if (!isRecord(raw)) return 'unknown';
  for (const key of keys) {
    const value = raw[key];
    if (typeof value !== 'string' || value.trim() === '') continue;
    const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (FAILED.has(normalized)) return 'failed';
    if (PASSED.has(normalized)) return 'passed';
    if (SKIPPED.has(normalized)) return 'skipped';
    if (PENDING.has(normalized)) return 'pending';
  }
  return 'unknown';
}

const RISK_SEVERITY_ALIASES = Object.freeze({
  critical: 'critical',
  blocker: 'critical',
  sev0: 'critical',
  sev1: 'critical',
  p0: 'critical',
  high: 'high',
  sev2: 'high',
  p1: 'high',
  medium: 'medium',
  moderate: 'medium',
  sev3: 'medium',
  p2: 'medium',
  low: 'low',
  minor: 'low',
  sev4: 'low',
  p3: 'low',
});

function normalizeRiskSeverity(value) {
  if (typeof value !== 'string') return 'unknown';
  return RISK_SEVERITY_ALIASES[value.trim().toLowerCase()] ?? 'unknown';
}

const CLOSED_RISK_STATUSES = new Set([
  'closed', 'resolved', 'mitigated', 'fixed', 'done', 'accepted', 'dismissed',
  'wont_fix', 'won_t_fix', 'risk_accepted', 'not_applicable',
]);

function isRiskOpen(raw) {
  const value = raw.status ?? raw.state ?? 'open';
  if (typeof value !== 'string' || value.trim() === '') return true;
  return !CLOSED_RISK_STATUSES.has(value.trim().toLowerCase().replace(/[\s-]+/g, '_'));
}

const SECURITY_POSTURE_ALIASES = Object.freeze({
  passing: 'passing',
  pass: 'passing',
  passed: 'passing',
  healthy: 'passing',
  ok: 'passing',
  clean: 'passing',
  green: 'passing',
  failing: 'failing',
  fail: 'failing',
  failed: 'failing',
  unhealthy: 'failing',
  broken: 'failing',
  red: 'failing',
  attention: 'attention',
  degraded: 'attention',
  warning: 'attention',
  warn: 'attention',
  at_risk: 'attention',
  unknown: 'unknown',
});

function normalizePosture(value) {
  if (typeof value !== 'string') return 'unknown';
  return SECURITY_POSTURE_ALIASES[value.trim().toLowerCase().replace(/[\s-]+/g, '_')] ?? 'unknown';
}

// ---------------------------------------------------------------------------
// Clock, policy, options
// ---------------------------------------------------------------------------

function resolveNow(options) {
  let value;
  if (options.now !== undefined) value = options.now;
  else if (options.clock !== undefined) {
    if (typeof options.clock !== 'function') fail('invalid_clock', 'options.clock must be a function');
    try {
      value = options.clock();
    } catch {
      fail('invalid_clock', 'options.clock threw');
    }
  } else {
    fail('missing_clock', 'an injected clock is required: pass options.now or options.clock');
  }
  const ms = timeMs(value);
  if (ms === null || !Number.isFinite(ms)) fail('invalid_clock', 'injected clock must resolve to a valid timestamp');
  return ms;
}

function resolvePolicy(options) {
  if (options.policy !== undefined && options.policy !== null && !isRecord(options.policy)) {
    fail('invalid_policy', 'options.policy must be an object');
  }
  const policy = {};
  for (const field of PROJECT_HEALTH_POLICY_FIELDS) {
    const raw = options.policy?.[field] ?? options[field];
    if (raw === undefined || raw === null) {
      policy[field] = DEFAULT_PROJECT_HEALTH_POLICY[field];
      continue;
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      fail('invalid_policy', `${field} must be a non-negative finite number`);
    }
    if (field === 'minimumCoveragePercent' && raw > 100) {
      fail('invalid_policy', 'minimumCoveragePercent must be between 0 and 100');
    }
    policy[field] = raw;
  }
  return policy;
}

function normalizeMarkers(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail('invalid_options', 'options.sensitiveMarkers must be an array of strings');
  const out = [];
  for (const marker of raw) {
    if (typeof marker !== 'string' || marker.length === 0) {
      fail('invalid_options', 'options.sensitiveMarkers must contain non-empty strings');
    }
    if (!out.includes(marker)) out.push(marker);
  }
  return out;
}

function validatePrevious(previous) {
  if (previous === undefined || previous === null) return null;
  if (!isRecord(previous)) fail('invalid_previous', 'options.previous must be a prior project health snapshot');
  if (!PROJECT_HEALTH_STATUSES.includes(previous.status)) fail('invalid_previous', 'previous.status is invalid');
  if (!PROJECT_HEALTH_SEVERITIES.includes(previous.severity)) fail('invalid_previous', 'previous.severity is invalid');
  if (previous.digest !== undefined) {
    if (typeof previous.digest !== 'string' || previous.schema !== PROJECT_HEALTH_SCHEMA) {
      fail('invalid_previous', 'previous.digest requires a project health snapshot');
    }
    let computed;
    try {
      computed = digestProjectHealth(previous);
    } catch {
      fail('invalid_previous', 'previous snapshot is not a valid project health DTO');
    }
    if (computed !== previous.digest) fail('previous_digest_mismatch', 'previous snapshot digest does not match its contents');
  }
  if (previous.reasons !== undefined && !Array.isArray(previous.reasons)) {
    fail('invalid_previous', 'previous.reasons must be an array');
  }
  return previous;
}

// ---------------------------------------------------------------------------
// Context and collectors
// ---------------------------------------------------------------------------

function createContext(nowMs, policy, markers) {
  return {
    nowMs,
    policy,
    markers,
    redaction: { redactedValues: 0 },
    freshness: { staleEvidence: [], undatedEvidence: [], futureEvidence: [], freshCount: 0 },
    reasonMap: new Map(),
    owners: { all: [], active: [], primary: null },
  };
}

function addReason(ctx, code, evidenceId, ownerRecord) {
  const def = PROJECT_HEALTH_REASON_CATALOG[code];
  if (!def) fail('invalid_input', `unknown reason code ${code}`);
  let entry = ctx.reasonMap.get(code);
  if (!entry) {
    entry = { code, ids: new Set(), owners: [] };
    ctx.reasonMap.set(code, entry);
  }
  if (typeof evidenceId === 'string' && evidenceId) entry.ids.add(evidenceId);
  if (ownerRecord) entry.owners.push(ownerRecord);
}

/**
 * Classify one timestamped piece of evidence against the injected clock.
 * Registers it in the freshness audit buckets (when register is true).
 */
function freshnessOf(ctx, category, id, observedMs, thresholdMs, options = {}) {
  const register = options.register !== false;
  const registerStale = options.registerStale !== false;
  const explicitStale = options.explicitStale === true;
  if (observedMs === null || observedMs === undefined) {
    const result = { observedAt: null, ageHours: null, freshness: 'undated' };
    if (register) ctx.freshness.undatedEvidence.push({ category, id, observedAt: null, ageHours: null, reason: 'timestamp_missing_or_invalid' });
    return result;
  }
  if (observedMs > ctx.nowMs) {
    const result = { observedAt: iso(observedMs), ageHours: null, freshness: 'future' };
    if (register) ctx.freshness.futureEvidence.push({ category, id, observedAt: iso(observedMs), ageHours: null, reason: 'timestamp_in_future' });
    return result;
  }
  const ageMs = ctx.nowMs - observedMs;
  const staleByAge = ageMs > thresholdMs;
  const stale = explicitStale || staleByAge;
  const result = { observedAt: iso(observedMs), ageHours: roundAgeHours(ageMs), freshness: stale ? 'stale' : 'fresh' };
  if (stale && register) {
    if (registerStale) {
      ctx.freshness.staleEvidence.push({
        category,
        id,
        observedAt: iso(observedMs),
        ageHours: roundAgeHours(ageMs),
        reason: explicitStale && !staleByAge ? 'caller_marked_stale' : 'evidence_older_than_policy',
      });
    }
  } else if (!stale && register) {
    ctx.freshness.freshCount += 1;
  }
  return result;
}

function freshnessReasonFor(ctx, category, id, freshness, ownerRecord, codeMap) {
  const mapping = codeMap ?? {};
  if (freshness === 'stale' && mapping.stale) addReason(ctx, mapping.stale, id, ownerRecord);
  else if (freshness === 'undated' && mapping.undated) addReason(ctx, mapping.undated, id, ownerRecord);
  else if (freshness === 'future' && mapping.future) addReason(ctx, mapping.future, id, ownerRecord);
}

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

function parseOwnerRecord(ctx, raw, options = {}) {
  let source = null;
  if (typeof raw === 'string') source = { name: raw };
  else if (isRecord(raw)) source = raw;
  else return null;
  const shorthand = options.shorthand === true;
  const nameRaw = source.name ?? source.displayName ?? source.owner ?? source.id ?? source.login;
  const name = safeText(ctx, nameRaw, 120);
  if (!name) return null;
  const idRaw = source.id ?? source.ownerId ?? null;
  const id = idRaw === null || idRaw === undefined ? null : safeText(ctx, String(idRaw), 120) || null;
  const roleRaw = source.role ?? source.kind ?? null;
  const role = roleRaw === null || roleRaw === undefined ? (shorthand ? 'owner' : null) : safeText(ctx, String(roleRaw), 60) || null;
  const active = source.active === false ? false : true;
  const primary = shorthand || source.primary === true;
  return { id: id || null, name, role: role || null, primary, active };
}

function ownerRef(record) {
  if (!record) return null;
  return { id: record.id ?? null, name: record.name, role: record.role ?? null };
}

function ownerKey(record) {
  return `${record.id ?? ''}\u0000${record.name}`;
}

function normalizeOwners(ctx, input) {
  const candidates = [];
  if (input.owner !== undefined && input.owner !== null) candidates.push({ raw: input.owner, shorthand: true });
  if (input.owners !== undefined && input.owners !== null) {
    if (!Array.isArray(input.owners)) fail('invalid_input', 'owners must be an array');
    for (const raw of input.owners) candidates.push({ raw, shorthand: false });
  }
  const byKey = new Map();
  for (const candidate of candidates) {
    const record = parseOwnerRecord(ctx, candidate.raw, { shorthand: candidate.shorthand });
    if (!record) continue;
    const key = ownerKey(record);
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, { ...record });
    else if (record.primary || record.active) {
      existing.primary = existing.primary || record.primary;
      existing.active = existing.active || record.active;
    }
  }
  const all = [...byKey.values()].sort((a, b) => cmpStr(a.name, b.name) || cmpStr(a.id ?? '', b.id ?? ''));
  const active = all.filter((record) => record.active);
  let primary = active.find((record) => record.primary) ?? null;
  if (!primary) {
    const rolePriority = ['owner', 'accountable', 'lead', 'maintainer'];
    for (const role of rolePriority) {
      primary = active.find((record) => (record.role ?? '').toLowerCase() === role) ?? null;
      if (primary) break;
    }
  }
  if (!primary) primary = active[0] ?? null;
  ctx.owners = { all, active, primary };
  return ctx.owners;
}

// ---------------------------------------------------------------------------
// Dimension evaluators
// ---------------------------------------------------------------------------

function bump(obj, key) {
  obj[key] = (obj[key] ?? 0) + 1;
}

function evaluateCi(ctx, input) {
  const detail = {
    runs: [],
    latestWorkflowRuns: [],
    counts: {
      runs: 0,
      workflows: 0,
      currentRuns: 0,
      failedMandatory: 0,
      failedOptional: 0,
      pendingMandatory: 0,
      pendingOptional: 0,
      unknownMandatory: 0,
      stale: 0,
      undated: 0,
      future: 0,
      superseded: 0,
    },
    failingMandatoryRunIds: [],
    staleRunIds: [],
  };
  const section = input.ci;
  if (section === undefined || section === null) {
    addReason(ctx, 'ci_evidence_missing');
    return detail;
  }
  let rawRuns;
  let sectionObservedMs = null;
  if (Array.isArray(section)) rawRuns = section;
  else if (isRecord(section)) {
    const list = section.runs ?? section.workflows ?? section.items ?? [];
    if (!Array.isArray(list)) fail('invalid_input', 'ci.runs must be an array');
    rawRuns = list;
    sectionObservedMs = firstTime(section.observedAt, section.collectedAt, section.fetchedAt);
  } else {
    fail('invalid_input', 'ci must be an array or an object with runs');
  }
  if (rawRuns.length === 0) {
    addReason(ctx, 'ci_evidence_missing');
    return detail;
  }

  const runs = rawRuns.map((raw, index) => {
    if (!isRecord(raw)) fail('invalid_input', 'each ci run must be an object');
    const workflow = safeText(ctx, raw.workflow ?? raw.name ?? raw.pipeline ?? raw.workflowName ?? '', 120) || 'default';
    const id = safeId(ctx, raw.id ?? raw.runId ?? raw.name ?? raw.workflow, `ci-${index + 1}`);
    const ownerRecord = parseOwnerRecord(ctx, raw.owner ?? raw.ownerId ?? raw.assignee ?? null);
    const observedMs = firstTime(
      raw.completedAt, raw.finishedAt, raw.observedAt, raw.updatedAt, raw.startedAt, sectionObservedMs,
    );
    return {
      id,
      workflow,
      mandatory: raw.mandatory !== false,
      outcome: normalizeOutcome(raw),
      current: false,
      observedAt: iso(observedMs),
      ageHours: null,
      freshness: 'undated',
      stale: false,
      url: safeOptionalText(ctx, raw.url, 300),
      owner: ownerRef(ownerRecord),
      _ms: observedMs,
      _owner: ownerRecord,
    };
  });

  runs.sort((a, b) => cmpStr(a.workflow, b.workflow)
    || ((a._ms ?? -Infinity) - (b._ms ?? -Infinity))
    || cmpStr(a.id, b.id));

  const latestByWorkflow = new Map();
  for (const run of runs) {
    const existing = latestByWorkflow.get(run.workflow);
    if (!existing) {
      latestByWorkflow.set(run.workflow, run);
      continue;
    }
    const aMs = run._ms ?? -Infinity;
    const bMs = existing._ms ?? -Infinity;
    if (aMs > bMs || (aMs === bMs && cmpStr(run.id, existing.id) > 0)) latestByWorkflow.set(run.workflow, run);
  }
  for (const run of runs) run.current = latestByWorkflow.get(run.workflow) === run;

  detail.counts.runs = runs.length;
  detail.counts.workflows = latestByWorkflow.size;

  for (const run of runs) {
    const thresholdMs = ctx.policy.staleAfterHours * HOUR_MS;
    const freshness = freshnessOf(ctx, 'ci', run.id, run._ms, thresholdMs, { register: run.current });
    run.observedAt = freshness.observedAt;
    run.ageHours = freshness.ageHours;
    run.freshness = freshness.freshness;
    run.stale = freshness.freshness === 'stale';
    if (!run.current) {
      detail.counts.superseded += 1;
      continue;
    }
    detail.counts.currentRuns += 1;
    if (run.stale) detail.counts.stale += 1;
    if (run.freshness === 'undated') detail.counts.undated += 1;
    if (run.freshness === 'future') detail.counts.future += 1;
    freshnessReasonFor(ctx, 'ci', run.id, run.freshness, run._owner, {
      stale: 'ci_evidence_stale',
      undated: 'ci_evidence_undated',
      future: 'ci_timestamp_future',
    });
    if (run.outcome === 'failed') {
      if (run.mandatory) {
        detail.counts.failedMandatory += 1;
        detail.failingMandatoryRunIds.push(run.id);
        addReason(ctx, 'mandatory_ci_failed', run.id, run._owner);
      } else {
        detail.counts.failedOptional += 1;
        addReason(ctx, 'optional_ci_failed', run.id, run._owner);
      }
    } else if (run.outcome === 'pending' || run.outcome === 'skipped') {
      if (run.mandatory) {
        detail.counts.pendingMandatory += 1;
        addReason(ctx, 'mandatory_ci_pending', run.id, run._owner);
      } else {
        detail.counts.pendingOptional += 1;
        addReason(ctx, 'optional_ci_pending', run.id, run._owner);
      }
    } else if (run.outcome === 'unknown') {
      if (run.mandatory) {
        detail.counts.unknownMandatory += 1;
        addReason(ctx, 'ci_status_unknown', run.id, run._owner);
      } else {
        detail.counts.pendingOptional += 1;
        addReason(ctx, 'optional_ci_pending', run.id, run._owner);
      }
    }
  }

  detail.runs = runs.map(({ _ms, _owner, ...rest }) => rest);
  detail.latestWorkflowRuns = [...latestByWorkflow.values()]
    .sort((a, b) => cmpStr(a.workflow, b.workflow))
    .map((run) => ({
      workflow: run.workflow,
      runId: run.id,
      mandatory: run.mandatory,
      outcome: run.outcome,
      observedAt: run.observedAt,
      freshness: run.freshness,
    }));
  detail.failingMandatoryRunIds.sort(cmpStr);
  detail.staleRunIds = detail.runs.filter((run) => run.current && run.stale).map((run) => run.id).sort(cmpStr);
  return detail;
}

function evaluateChecks(ctx, input) {
  const detail = {
    checks: [],
    counts: {
      checks: 0,
      failedMandatory: 0,
      failedOptional: 0,
      pendingMandatory: 0,
      pendingOptional: 0,
      unknownMandatory: 0,
      stale: 0,
      undated: 0,
      future: 0,
    },
    failingMandatoryCheckIds: [],
    failingCheckIds: [],
  };
  const rawSection = input.checks;
  if (rawSection === undefined || rawSection === null) {
    addReason(ctx, 'checks_evidence_missing');
    return detail;
  }
  let rawChecks;
  let sectionObservedMs = null;
  if (Array.isArray(rawSection)) rawChecks = rawSection;
  else if (isRecord(rawSection)) {
    const list = rawSection.checks ?? rawSection.items ?? [];
    if (!Array.isArray(list)) fail('invalid_input', 'checks.checks must be an array');
    rawChecks = list;
    sectionObservedMs = firstTime(rawSection.observedAt, rawSection.collectedAt);
  } else {
    fail('invalid_input', 'checks must be an array or an object with checks');
  }

  const checks = rawChecks.map((raw, index) => {
    if (!isRecord(raw)) fail('invalid_input', 'each check must be an object');
    const id = safeId(ctx, raw.id ?? raw.checkId ?? raw.name, `check-${index + 1}`);
    const name = safeText(ctx, raw.name ?? raw.check ?? raw.title ?? '', 160) || id;
    const ownerRecord = parseOwnerRecord(ctx, raw.owner ?? raw.ownerId ?? raw.assignee ?? null);
    const observedMs = firstTime(
      raw.completedAt, raw.finishedAt, raw.observedAt, raw.updatedAt, raw.startedAt, sectionObservedMs,
    );
    const outcome = normalizeOutcome(raw);
    const mandatory = raw.mandatory !== false;
    const freshness = freshnessOf(ctx, 'checks', id, observedMs, ctx.policy.staleAfterHours * HOUR_MS);
    return {
      id,
      name,
      mandatory,
      outcome,
      observedAt: freshness.observedAt,
      ageHours: freshness.ageHours,
      freshness: freshness.freshness,
      stale: freshness.freshness === 'stale',
      url: safeOptionalText(ctx, raw.url, 300),
      owner: ownerRef(ownerRecord),
      _owner: ownerRecord,
    };
  });
  checks.sort((a, b) => cmpStr(a.id, b.id));

  detail.counts.checks = checks.length;
  for (const check of checks) {
    if (check.stale) detail.counts.stale += 1;
    if (check.freshness === 'undated') detail.counts.undated += 1;
    if (check.freshness === 'future') detail.counts.future += 1;
    freshnessReasonFor(ctx, 'checks', check.id, check.freshness, check._owner, {
      stale: 'check_evidence_stale',
      undated: 'check_evidence_undated',
      future: 'check_timestamp_future',
    });
    if (check.outcome === 'failed') {
      detail.failingCheckIds.push(check.id);
      if (check.mandatory) {
        detail.counts.failedMandatory += 1;
        detail.failingMandatoryCheckIds.push(check.id);
        addReason(ctx, 'mandatory_check_failed', check.id, check._owner);
      } else {
        detail.counts.failedOptional += 1;
        addReason(ctx, 'optional_check_failed', check.id, check._owner);
      }
    } else if (check.outcome === 'pending' || check.outcome === 'skipped') {
      if (check.mandatory) {
        detail.counts.pendingMandatory += 1;
        addReason(ctx, 'mandatory_check_pending', check.id, check._owner);
      } else {
        detail.counts.pendingOptional += 1;
        addReason(ctx, 'optional_check_pending', check.id, check._owner);
      }
    } else if (check.outcome === 'unknown') {
      if (check.mandatory) {
        detail.counts.unknownMandatory += 1;
        addReason(ctx, 'check_status_unknown', check.id, check._owner);
      } else {
        detail.counts.pendingOptional += 1;
        addReason(ctx, 'optional_check_pending', check.id, check._owner);
      }
    }
  }
  detail.checks = checks.map(({ _owner, ...rest }) => rest);
  detail.failingMandatoryCheckIds.sort(cmpStr);
  detail.failingCheckIds.sort(cmpStr);
  return detail;
}

function evaluateRisks(ctx, input) {
  const detail = {
    risks: [],
    counts: {
      total: 0,
      open: 0,
      closed: 0,
      openCritical: 0,
      openHigh: 0,
      openMedium: 0,
      openLow: 0,
      openUnknownSeverity: 0,
      overdueOpen: 0,
      ownerlessOpen: 0,
    },
    openRiskIds: [],
    openCriticalRiskIds: [],
    overdueRiskIds: [],
  };
  const rawSection = input.risks;
  if (rawSection === undefined || rawSection === null) {
    addReason(ctx, 'risk_evidence_missing');
    return detail;
  }
  let rawRisks;
  if (Array.isArray(rawSection)) rawRisks = rawSection;
  else if (isRecord(rawSection)) {
    const list = rawSection.risks ?? rawSection.items ?? [];
    if (!Array.isArray(list)) fail('invalid_input', 'risks.risks must be an array');
    rawRisks = list;
  } else {
    fail('invalid_input', 'risks must be an array or an object with risks');
  }

  const risks = rawRisks.map((raw, index) => {
    if (!isRecord(raw)) fail('invalid_input', 'each risk must be an object');
    const id = safeId(ctx, raw.id ?? raw.riskId ?? raw.key, `risk-${index + 1}`);
    const title = safeText(ctx, raw.title ?? raw.name ?? raw.summary ?? '', 200) || id;
    const severity = normalizeRiskSeverity(raw.severity ?? raw.level ?? null);
    const open = isRiskOpen(raw);
    const status = safeText(ctx, raw.status ?? raw.state ?? 'open', 60) || 'open';
    const ownerRecord = parseOwnerRecord(ctx, raw.owner ?? raw.ownerId ?? raw.assignee ?? null);
    const dueMs = timeMs(raw.dueAt ?? raw.dueDate ?? null);
    const openedMs = timeMs(raw.openedAt ?? raw.createdAt ?? null);
    return {
      id,
      title,
      severity,
      status,
      open,
      owner: ownerRef(ownerRecord),
      dueAt: iso(dueMs),
      openedAt: iso(openedMs),
      overdue: open && dueMs !== null && dueMs < ctx.nowMs,
      url: safeOptionalText(ctx, raw.url, 300),
      _owner: ownerRecord,
    };
  });

  const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, unknown: 4 };
  risks.sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9) || cmpStr(a.id, b.id));

  detail.counts.total = risks.length;
  for (const risk of risks) {
    if (!risk.open) {
      detail.counts.closed += 1;
      continue;
    }
    detail.counts.open += 1;
    detail.openRiskIds.push(risk.id);
    if (!risk.owner) detail.counts.ownerlessOpen += 1;
    if (risk.overdue) {
      detail.counts.overdueOpen += 1;
      detail.overdueRiskIds.push(risk.id);
      addReason(ctx, 'risk_overdue', risk.id, risk._owner);
    }
    if (risk.severity === 'critical') {
      detail.counts.openCritical += 1;
      detail.openCriticalRiskIds.push(risk.id);
      addReason(ctx, 'critical_risk_open', risk.id, risk._owner);
    } else if (risk.severity === 'high') {
      detail.counts.openHigh += 1;
      addReason(ctx, 'high_risk_open', risk.id, risk._owner);
    } else if (risk.severity === 'medium') {
      detail.counts.openMedium += 1;
      addReason(ctx, 'medium_risk_open', risk.id, risk._owner);
    } else if (risk.severity === 'low') {
      detail.counts.openLow += 1;
      addReason(ctx, 'low_risk_open', risk.id, risk._owner);
    } else {
      detail.counts.openUnknownSeverity += 1;
      addReason(ctx, 'risk_severity_unknown', risk.id, risk._owner);
    }
    if (!risk.owner && (risk.severity === 'critical' || risk.severity === 'high')) {
      addReason(ctx, 'risk_owner_missing', risk.id, null);
    }
  }

  detail.risks = risks.map(({ _owner, ...rest }) => rest);
  detail.openRiskIds.sort(cmpStr);
  detail.openCriticalRiskIds.sort(cmpStr);
  detail.overdueRiskIds.sort(cmpStr);
  return detail;
}

function evaluateDelivery(ctx, input) {
  const windowMs = ctx.policy.deliveryWindowDays * DAY_MS;
  const detail = {
    deliveries: [],
    counts: {
      deliveries: 0,
      recent: 0,
      recentSucceeded: 0,
      recentFailed: 0,
      recentPending: 0,
      recentUnknown: 0,
      undated: 0,
      future: 0,
      olderThanWindow: 0,
    },
    windowDays: ctx.policy.deliveryWindowDays,
    windowStart: iso(ctx.nowMs - windowMs),
    lastSuccessfulDeliveryAt: null,
    latestDeliveryAt: null,
  };
  const section = input.delivery ?? input.deliveries;
  if (section === undefined || section === null) {
    addReason(ctx, 'delivery_evidence_missing');
    return detail;
  }
  let rawDeliveries;
  let sectionObservedMs = null;
  if (Array.isArray(section)) rawDeliveries = section;
  else if (isRecord(section)) {
    const list = section.deliveries ?? section.items ?? [];
    if (!Array.isArray(list)) fail('invalid_input', 'delivery.deliveries must be an array');
    rawDeliveries = list;
    sectionObservedMs = firstTime(section.observedAt, section.collectedAt);
  } else {
    fail('invalid_input', 'delivery must be an array or an object with deliveries');
  }

  const deliveries = rawDeliveries.map((raw, index) => {
    if (!isRecord(raw)) fail('invalid_input', 'each delivery must be an object');
    const id = safeId(ctx, raw.id ?? raw.deliveryId ?? raw.deploymentId ?? raw.version, `delivery-${index + 1}`);
    const outcome = normalizeOutcome(raw, ['conclusion', 'result', 'outcome', 'status', 'state']);
    const observedMs = firstTime(
      raw.completedAt, raw.deployedAt, raw.deliveredAt, raw.finishedAt, raw.observedAt, raw.startedAt, raw.createdAt,
      sectionObservedMs,
    );
    const ownerRecord = parseOwnerRecord(ctx, raw.owner ?? raw.ownerId ?? raw.actor ?? null);
    return {
      id,
      version: safeOptionalText(ctx, raw.version ?? raw.tag ?? null, 120),
      outcome,
      observedAt: iso(observedMs),
      recent: false,
      url: safeOptionalText(ctx, raw.url, 300),
      owner: ownerRef(ownerRecord),
      _ms: observedMs,
      _owner: ownerRecord,
    };
  });
  deliveries.sort((a, b) => ((b._ms ?? -Infinity) - (a._ms ?? -Infinity)) || cmpStr(a.id, b.id));

  let validDated = 0;
  let lastSuccessMs = null;
  let latestMs = null;
  for (const delivery of deliveries) {
    const ms = delivery._ms;
    if (ms === null) {
      detail.counts.undated += 1;
      ctx.freshness.undatedEvidence.push({
        category: 'delivery',
        id: delivery.id,
        observedAt: null,
        ageHours: null,
        reason: 'timestamp_missing_or_invalid',
      });
      addReason(ctx, 'delivery_evidence_undated', delivery.id, delivery._owner);
      continue;
    }
    if (ms > ctx.nowMs) {
      detail.counts.future += 1;
      ctx.freshness.futureEvidence.push({
        category: 'delivery',
        id: delivery.id,
        observedAt: iso(ms),
        ageHours: null,
        reason: 'timestamp_in_future',
      });
      addReason(ctx, 'delivery_timestamp_future', delivery.id, delivery._owner);
      continue;
    }
    validDated += 1;
    latestMs = latestMs === null ? ms : Math.max(latestMs, ms);
    if (delivery.outcome === 'passed' || delivery.outcome === 'failed' || delivery.outcome === 'pending') {
      if (delivery.outcome === 'passed') lastSuccessMs = lastSuccessMs === null ? ms : Math.max(lastSuccessMs, ms);
    }
    const recent = ctx.nowMs - ms <= windowMs;
    delivery.recent = recent;
    if (!recent) {
      detail.counts.olderThanWindow += 1;
      continue;
    }
    detail.counts.recent += 1;
    if (delivery.outcome === 'passed') {
      detail.counts.recentSucceeded += 1;
    } else if (delivery.outcome === 'failed') {
      detail.counts.recentFailed += 1;
      addReason(ctx, 'recent_delivery_failed', delivery.id, delivery._owner);
    } else if (delivery.outcome === 'pending') {
      detail.counts.recentPending += 1;
    } else if (delivery.outcome === 'skipped') {
      // A skipped delivery is neither a success nor a failure.
    } else {
      detail.counts.recentUnknown += 1;
      addReason(ctx, 'delivery_status_unknown', delivery.id, delivery._owner);
    }
  }
  detail.counts.deliveries = deliveries.length;
  if (deliveries.length === 0 || (validDated > 0 && detail.counts.recent === 0)) {
    addReason(ctx, 'no_recent_delivery');
  }
  detail.lastSuccessfulDeliveryAt = iso(lastSuccessMs);
  detail.latestDeliveryAt = iso(latestMs);
  detail.deliveries = deliveries.map(({ _ms, _owner, ...rest }) => rest);
  return detail;
}

function evaluateDependencies(ctx, input) {
  const detail = {
    dependencies: [],
    counts: {
      dependencies: 0,
      stale: 0,
      outdated: 0,
      undated: 0,
      future: 0,
      vulnerable: 0,
      criticalVulnerabilities: 0,
      highVulnerabilities: 0,
      totalVulnerabilities: 0,
    },
    staleDependencyIds: [],
    outdatedDependencyIds: [],
    vulnerableDependencyIds: [],
  };
  if (input.dependencies === undefined || input.dependencies === null) {
    addReason(ctx, 'dependency_evidence_missing');
    return detail;
  }
  if (!Array.isArray(input.dependencies)) fail('invalid_input', 'dependencies must be an array');

  const deps = input.dependencies.map((raw, index) => {
    if (!isRecord(raw)) fail('invalid_input', 'each dependency must be an object');
    const id = safeId(ctx, raw.id ?? raw.name ?? raw.package ?? raw.packageId, `dependency-${index + 1}`);
    const name = safeText(ctx, raw.name ?? raw.package ?? raw.packageName ?? '', 160) || id;
    const version = safeOptionalText(ctx, raw.version ?? raw.current ?? raw.installedVersion ?? null, 120);
    const latestVersion = safeOptionalText(ctx, raw.latestVersion ?? raw.latest ?? raw.availableVersion ?? null, 120);
    const ownerRecord = parseOwnerRecord(ctx, raw.owner ?? raw.ownerId ?? raw.team ?? null);

    let critical = 0;
    let high = 0;
    let total = 0;
    const rawVuln = raw.vulnerabilities ?? raw.vulnerability ?? null;
    if (typeof rawVuln === 'number' && Number.isFinite(rawVuln) && rawVuln > 0) total = Math.floor(rawVuln);
    else if (isRecord(rawVuln)) {
      const c = Number(rawVuln.critical ?? rawVuln.criticalCount ?? 0);
      const h = Number(rawVuln.high ?? rawVuln.highCount ?? 0);
      critical = Number.isFinite(c) && c > 0 ? Math.floor(c) : 0;
      high = Number.isFinite(h) && h > 0 ? Math.floor(h) : 0;
      const t = Number(rawVuln.total ?? rawVuln.count ?? rawVuln.totalCount ?? NaN);
      total = Number.isFinite(t) && t > 0 ? Math.floor(t) : critical + high;
    }
    if (typeof raw.criticalVulnerabilities === 'number' && raw.criticalVulnerabilities > 0) {
      critical = Math.floor(raw.criticalVulnerabilities);
    }
    if (typeof raw.highVulnerabilities === 'number' && raw.highVulnerabilities > 0) {
      high = Math.floor(raw.highVulnerabilities);
    }
    if (critical + high > total) total = critical + high;

    const observedMs = firstTime(
      raw.lastCheckedAt, raw.checkedAt, raw.observedAt, raw.validatedAt, raw.updatedAt, raw.auditedAt,
    );
    const explicitStale = raw.stale === true;
    const freshness = freshnessOf(ctx, 'dependencies', id, observedMs, ctx.policy.dependencyStaleAfterHours * HOUR_MS, {
      explicitStale,
    });
    const outdated = raw.outdated === true
      || raw.updateAvailable === true
      || (version !== null && latestVersion !== null && version !== latestVersion);

    return {
      id,
      name,
      version,
      latestVersion,
      outdated,
      stale: freshness.freshness === 'stale',
      freshness: freshness.freshness,
      observedAt: freshness.observedAt,
      ageHours: freshness.ageHours,
      vulnerabilities: { critical, high, total },
      url: safeOptionalText(ctx, raw.url, 300),
      owner: ownerRef(ownerRecord),
      _owner: ownerRecord,
    };
  });
  deps.sort((a, b) => cmpStr(a.id, b.id));

  detail.counts.dependencies = deps.length;
  for (const dep of deps) {
    if (dep.stale) {
      detail.counts.stale += 1;
      detail.staleDependencyIds.push(dep.id);
    }
    if (dep.freshness === 'undated') detail.counts.undated += 1;
    if (dep.freshness === 'future') detail.counts.future += 1;
    if (dep.outdated) {
      detail.counts.outdated += 1;
      detail.outdatedDependencyIds.push(dep.id);
      addReason(ctx, 'dependency_outdated', dep.id, dep._owner);
    }
    const vulns = dep.vulnerabilities;
    if (vulns.total > 0) {
      detail.counts.vulnerable += 1;
      detail.vulnerableDependencyIds.push(dep.id);
      detail.counts.criticalVulnerabilities += vulns.critical;
      detail.counts.highVulnerabilities += vulns.high;
      detail.counts.totalVulnerabilities += vulns.total;
      if (vulns.critical > 0) addReason(ctx, 'dependency_critical_vulnerability', dep.id, dep._owner);
      if (vulns.high > 0) addReason(ctx, 'dependency_high_vulnerability', dep.id, dep._owner);
      if (vulns.critical === 0 && vulns.high === 0) addReason(ctx, 'dependency_vulnerabilities_open', dep.id, dep._owner);
    }
    freshnessReasonFor(ctx, 'dependencies', dep.id, dep.freshness, dep._owner, {
      stale: 'dependency_evidence_stale',
      undated: 'dependency_evidence_undated',
      future: 'dependency_timestamp_future',
    });
  }
  detail.dependencies = deps.map(({ _owner, ...rest }) => rest);
  detail.staleDependencyIds.sort(cmpStr);
  detail.outdatedDependencyIds.sort(cmpStr);
  detail.vulnerableDependencyIds.sort(cmpStr);
  return detail;
}

function evaluateOwnership(ctx) {
  const { all, active, primary } = ctx.owners;
  const detail = {
    owners: all.map((record) => ({ ...ownerRef(record), primary: record.primary, active: record.active })),
    activeOwnerCount: active.length,
    primaryOwner: ownerRef(primary),
    missing: active.length === 0,
  };
  if (active.length === 0) addReason(ctx, 'owner_missing', null, null);
  return detail;
}

function evaluateCoverage(ctx, input) {
  const detail = {
    percent: null,
    targetPercent: ctx.policy.minimumCoveragePercent,
    observedAt: null,
    ageHours: null,
    freshness: null,
    stale: false,
    belowTarget: false,
  };
  const raw = input.coverage;
  if (raw === undefined || raw === null) {
    addReason(ctx, 'coverage_missing');
    return detail;
  }
  let percentRaw;
  let observedMs = null;
  let explicitStale = false;
  if (typeof raw === 'number') {
    percentRaw = raw;
  } else if (isRecord(raw)) {
    percentRaw = raw.percent ?? raw.linePercent ?? raw.linesPercent ?? raw.lines ?? raw.value;
    if (typeof percentRaw === 'string' && percentRaw.trim() !== '') percentRaw = Number(percentRaw);
    observedMs = firstTime(raw.observedAt, raw.measuredAt, raw.recordedAt, raw.updatedAt, raw.generatedAt);
    explicitStale = raw.stale === true;
  } else {
    fail('invalid_input', 'coverage must be a number or an object');
  }
  if (typeof percentRaw !== 'number' || !Number.isFinite(percentRaw) || percentRaw < 0 || percentRaw > 100) {
    addReason(ctx, 'coverage_invalid');
    return detail;
  }
  const freshness = freshnessOf(ctx, 'coverage', 'coverage', observedMs, ctx.policy.staleAfterHours * HOUR_MS, { explicitStale });
  detail.percent = percentRaw;
  detail.observedAt = freshness.observedAt;
  detail.ageHours = freshness.ageHours;
  detail.freshness = freshness.freshness;
  detail.stale = freshness.freshness === 'stale';
  detail.belowTarget = percentRaw < ctx.policy.minimumCoveragePercent;
  if (detail.belowTarget) addReason(ctx, 'coverage_below_target');
  freshnessReasonFor(ctx, 'coverage', 'coverage', freshness.freshness, null, {
    stale: 'coverage_evidence_stale',
    undated: 'coverage_evidence_undated',
    future: 'coverage_timestamp_future',
  });
  return detail;
}

function toCount(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

function evaluateSecurity(ctx, input) {
  const detail = {
    posture: 'unknown',
    criticalFindings: 0,
    highFindings: 0,
    observedAt: null,
    ageHours: null,
    freshness: null,
    stale: false,
    secretScan: null,
  };
  const raw = input.security;
  if (raw === undefined || raw === null) {
    addReason(ctx, 'security_evidence_missing');
    return detail;
  }
  if (!isRecord(raw)) fail('invalid_input', 'security must be an object');

  const posture = normalizePosture(raw.posture ?? raw.status ?? raw.state ?? raw.result ?? null);
  const criticalFindings = toCount(raw.criticalFindings ?? raw.critical ?? 0);
  const highFindings = toCount(raw.highFindings ?? raw.high ?? 0);
  const observedMs = firstTime(
    raw.observedAt, raw.scannedAt, raw.completedAt, raw.lastScanAt, raw.updatedAt, raw.checkedAt,
  );
  const freshness = freshnessOf(ctx, 'security', 'security', observedMs, ctx.policy.securityStaleAfterHours * HOUR_MS, {
    explicitStale: raw.stale === true,
  });
  detail.posture = posture;
  detail.criticalFindings = criticalFindings;
  detail.highFindings = highFindings;
  detail.observedAt = freshness.observedAt;
  detail.ageHours = freshness.ageHours;
  detail.freshness = freshness.freshness;
  detail.stale = freshness.freshness === 'stale';

  if (posture === 'failing') addReason(ctx, 'security_posture_failing');
  else if (posture === 'attention') addReason(ctx, 'security_posture_degraded');
  else if (posture === 'unknown') addReason(ctx, 'security_posture_unknown');
  if (criticalFindings > 0) addReason(ctx, 'security_critical_findings');
  if (highFindings > 0) addReason(ctx, 'security_high_findings');
  freshnessReasonFor(ctx, 'security', 'security', freshness.freshness, null, {
    stale: 'security_evidence_stale',
    undated: 'security_evidence_undated',
    future: 'security_timestamp_future',
  });

  let secretScan = null;
  const rawSecretScan = raw.secretScan ?? raw.secretScanStatus ?? null;
  if (rawSecretScan !== null && rawSecretScan !== undefined) {
    let secretOutcome = 'unknown';
    if (typeof rawSecretScan === 'string') secretOutcome = normalizeOutcome({ status: rawSecretScan });
    else if (isRecord(rawSecretScan)) {
      secretOutcome = normalizeOutcome(rawSecretScan, ['conclusion', 'result', 'outcome', 'status', 'state']);
    }
    if (secretOutcome === 'failed') addReason(ctx, 'secret_scan_failed');
    else if (secretOutcome !== 'passed') addReason(ctx, 'secret_scan_unknown');
    secretScan = { outcome: secretOutcome };
  }
  detail.secretScan = secretScan;
  return detail;
}

// ---------------------------------------------------------------------------
// Finalize
// ---------------------------------------------------------------------------

function finalizeReasons(ctx) {
  const reasons = [];
  for (const [code, entry] of ctx.reasonMap) {
    const def = PROJECT_HEALTH_REASON_CATALOG[code];
    const owner = entry.owners[0] ?? ctx.owners.primary ?? null;
    reasons.push({
      code,
      category: def.category,
      classification: def.classification,
      severity: def.severity,
      message: def.message,
      evidenceIds: [...entry.ids].sort(cmpStr),
      owner: ownerRef(owner),
    });
  }
  reasons.sort((a, b) => PROJECT_HEALTH_REASON_CLASSIFICATION_RANK[a.classification]
    - PROJECT_HEALTH_REASON_CLASSIFICATION_RANK[b.classification]
    || PROJECT_HEALTH_SEVERITY_RANK[b.severity] - PROJECT_HEALTH_SEVERITY_RANK[a.severity]
    || cmpStr(a.code, b.code));
  return reasons;
}

function maxSeverity(reasons) {
  let best = 'none';
  let bestRank = 0;
  for (const reason of reasons) {
    const rank = PROJECT_HEALTH_SEVERITY_RANK[reason.severity] ?? 0;
    if (rank > bestRank) {
      best = reason.severity;
      bestRank = rank;
    }
  }
  return best;
}

function finalizeDimension(detail, category, reasons) {
  const own = reasons.filter((reason) => reason.category === category);
  const blockers = own.filter((reason) => reason.classification === 'blocker');
  const unknowns = own.filter((reason) => reason.classification === 'unknown');
  const warnings = own.filter((reason) => reason.classification === 'warning');
  let status;
  if (blockers.length > 0) status = 'unhealthy';
  else if (unknowns.length > 0) status = 'unknown';
  else if (warnings.length > 0) status = 'degraded';
  else status = 'healthy';
  let severity;
  if (status === 'healthy') severity = 'none';
  else if (status === 'unknown') severity = 'unknown';
  else if (status === 'unhealthy') severity = maxSeverity(blockers);
  else severity = maxSeverity(warnings);
  return {
    status,
    severity,
    reasonCodes: own.map((reason) => reason.code),
    blockerCount: blockers.length,
    unknownCount: unknowns.length,
    warningCount: warnings.length,
    ...detail,
  };
}

function finalizeFreshness(ctx) {
  const sortEntries = (entries) => [...entries].sort((a, b) => cmpStr(a.category, b.category) || cmpStr(a.id, b.id));
  const staleEvidence = sortEntries(ctx.freshness.staleEvidence);
  const undatedEvidence = sortEntries(ctx.freshness.undatedEvidence);
  const futureEvidence = sortEntries(ctx.freshness.futureEvidence);
  let state = 'fresh';
  if (staleEvidence.length > 0 || futureEvidence.length > 0) state = 'stale';
  else if (undatedEvidence.length > 0 || ctx.freshness.freshCount === 0) state = 'unknown';
  return {
    evaluatedAt: iso(ctx.nowMs),
    thresholds: {
      staleAfterHours: ctx.policy.staleAfterHours,
      securityStaleAfterHours: ctx.policy.securityStaleAfterHours,
      dependencyStaleAfterHours: ctx.policy.dependencyStaleAfterHours,
      deliveryWindowDays: ctx.policy.deliveryWindowDays,
    },
    staleEvidence,
    undatedEvidence,
    futureEvidence,
    staleCount: staleEvidence.length,
    undatedCount: undatedEvidence.length,
    futureCount: futureEvidence.length,
    freshEvidenceCount: ctx.freshness.freshCount,
    state,
  };
}

function extractPreviousReasonCodes(previous) {
  const codes = new Set();
  if (Array.isArray(previous.reasons)) {
    for (const reason of previous.reasons) {
      if (isRecord(reason) && typeof reason.code === 'string') codes.add(reason.code);
    }
  } else if (Array.isArray(previous.reasonCodes)) {
    for (const code of previous.reasonCodes) if (typeof code === 'string') codes.add(code);
  }
  return codes;
}

function computeTrend(previous, status, severity, reasons) {
  if (!previous) {
    return {
      direction: 'unknown',
      comparable: false,
      previous: null,
      statusChanged: false,
      severityChanged: false,
      severityDelta: null,
      addedReasonCodes: [],
      resolvedReasonCodes: [],
    };
  }
  const statusDelta = PROJECT_HEALTH_STATUS_RANK[status] - PROJECT_HEALTH_STATUS_RANK[previous.status];
  let direction;
  if (statusDelta !== 0) direction = statusDelta < 0 ? 'improving' : 'declining';
  else {
    const severityDelta = PROJECT_HEALTH_SEVERITY_RANK[severity] - PROJECT_HEALTH_SEVERITY_RANK[previous.severity];
    direction = severityDelta < 0 ? 'improving' : severityDelta > 0 ? 'declining' : 'stable';
  }
  const previousCodes = extractPreviousReasonCodes(previous);
  const currentCodes = new Set(reasons.map((reason) => reason.code));
  const addedReasonCodes = [...currentCodes].filter((code) => !previousCodes.has(code)).sort(cmpStr);
  const resolvedReasonCodes = [...previousCodes].filter((code) => !currentCodes.has(code)).sort(cmpStr);
  return {
    direction,
    comparable: true,
    previous: {
      status: previous.status,
      severity: previous.severity,
      evaluatedAt: typeof previous.evaluatedAt === 'string' ? previous.evaluatedAt : null,
    },
    statusChanged: previous.status !== status,
    severityChanged: previous.severity !== severity,
    severityDelta: PROJECT_HEALTH_SEVERITY_RANK[severity] - PROJECT_HEALTH_SEVERITY_RANK[previous.severity],
    addedReasonCodes,
    resolvedReasonCodes,
  };
}

function normalizeProject(ctx, input) {
  let source = null;
  if (typeof input.project === 'string') source = { name: input.project };
  else if (isRecord(input.project)) source = input.project;
  else if (input.project !== undefined && input.project !== null) fail('invalid_input', 'project must be an object or a string');
  if (!source) return { id: null, name: null, repository: null, defaultBranch: null };
  return {
    id: safeOptionalText(ctx, source.id ?? source.projectId ?? null, MAX_ID),
    name: safeOptionalText(ctx, source.name ?? source.title ?? null, MAX_ID),
    repository: safeOptionalText(ctx, source.repository ?? source.repo ?? null, MAX_ID),
    defaultBranch: safeOptionalText(ctx, source.defaultBranch ?? source.branch ?? null, MAX_ID),
  };
}

/**
 * Compute the canonical SHA-256 digest of a project health DTO (the `digest`
 * field itself is excluded).
 *
 * @param {object} health
 * @returns {string} 64 lowercase hex characters
 */
export function digestProjectHealth(health) {
  if (!isRecord(health) || health.schema !== PROJECT_HEALTH_SCHEMA) {
    fail('invalid_health', 'health must be a project health DTO');
  }
  const { digest: _digest, ...rest } = health;
  return sha256Hex(canonicalJson(rest));
}

/**
 * Evaluate one project health snapshot.
 *
 * @param {object} input evidence sections (ci, checks, risks, delivery, dependencies, owners, coverage, security)
 * @param {object} [options]
 * @param {string|number|Date} [options.now] injected evaluation time
 * @param {Function} [options.clock] alternative injected clock returning a Date/number/string
 * @param {object} [options.policy] overrides for DEFAULT_PROJECT_HEALTH_POLICY
 * @param {object} [options.previous] prior snapshot used to compute the severity trend
 * @param {string[]} [options.sensitiveMarkers] literal markers to redact from free text
 * @returns {object} deeply frozen project health DTO
 */
export function evaluateProjectHealth(input, options = {}) {
  if (!isRecord(input)) fail('invalid_input', 'project health input must be an object');
  if (!isRecord(options)) fail('invalid_options', 'options must be an object');
  const nowMs = resolveNow(options);
  const policy = resolvePolicy(options);
  const previous = validatePrevious(options.previous);
  const markers = normalizeMarkers(options.sensitiveMarkers);
  const ctx = createContext(nowMs, policy, markers);

  const project = normalizeProject(ctx, input);
  normalizeOwners(ctx, input);

  const ci = evaluateCi(ctx, input);
  const checks = evaluateChecks(ctx, input);
  const risks = evaluateRisks(ctx, input);
  const delivery = evaluateDelivery(ctx, input);
  const dependencies = evaluateDependencies(ctx, input);
  const ownership = evaluateOwnership(ctx);
  const coverage = evaluateCoverage(ctx, input);
  const security = evaluateSecurity(ctx, input);

  const reasons = finalizeReasons(ctx);
  const unhealthyReasons = reasons.filter((reason) => reason.classification === 'blocker');
  const unknownReasons = reasons.filter((reason) => reason.classification === 'unknown');
  const warningReasons = reasons.filter((reason) => reason.classification === 'warning');

  let status = 'healthy';
  if (unhealthyReasons.length > 0) status = 'unhealthy';
  else if (unknownReasons.length > 0) status = 'unknown';
  else if (warningReasons.length > 0) status = 'degraded';

  let severity;
  if (status === 'healthy') severity = 'none';
  else if (status === 'unknown') severity = 'unknown';
  else if (status === 'unhealthy') severity = maxSeverity(unhealthyReasons);
  else severity = maxSeverity(warningReasons);

  const dimensions = {
    ci: finalizeDimension(ci, 'ci', reasons),
    checks: finalizeDimension(checks, 'checks', reasons),
    risks: finalizeDimension(risks, 'risks', reasons),
    delivery: finalizeDimension(delivery, 'delivery', reasons),
    dependencies: finalizeDimension(dependencies, 'dependencies', reasons),
    ownership: finalizeDimension(ownership, 'ownership', reasons),
    coverage: finalizeDimension(coverage, 'coverage', reasons),
    security: finalizeDimension(security, 'security', reasons),
  };

  const freshness = finalizeFreshness(ctx);
  const primaryOwner = ctx.owners.primary ? ownerRef(ctx.owners.primary) : null;

  const nextActions = reasons.map((reason) => ({
    id: `action:${reason.code}`,
    code: reason.code,
    category: reason.category,
    priority: reason.severity,
    action: PROJECT_HEALTH_REASON_CATALOG[reason.code].action,
    reasonCodes: [reason.code],
    evidenceIds: [...reason.evidenceIds],
    owner: reason.owner,
  }));

  const summary = {
    reasonCount: reasons.length,
    blockerCount: unhealthyReasons.length,
    unknownCount: unknownReasons.length,
    warningCount: warningReasons.length,
    failingMandatoryCiCount: dimensions.ci.counts.failedMandatory,
    failingMandatoryCheckCount: dimensions.checks.counts.failedMandatory,
    openRiskCount: dimensions.risks.counts.open,
    openCriticalRiskCount: dimensions.risks.counts.openCritical,
    staleDependencyCount: dimensions.dependencies.counts.stale,
    staleEvidenceCount: freshness.staleCount,
    undatedEvidenceCount: freshness.undatedCount,
    futureEvidenceCount: freshness.futureCount,
    activeOwnerCount: dimensions.ownership.activeOwnerCount,
    coveragePercent: dimensions.coverage.percent,
    latestDeliveryAt: dimensions.delivery.latestDeliveryAt,
  };

  const health = {
    schema: PROJECT_HEALTH_SCHEMA,
    version: PROJECT_HEALTH_VERSION,
    kind: PROJECT_HEALTH_KIND,
    evaluatedAt: iso(nowMs),
    project,
    policy,
    status,
    severity,
    healthy: status === 'healthy',
    trend: computeTrend(previous, status, severity, reasons),
    owner: primaryOwner,
    summary,
    reasons,
    unhealthyReasons,
    unknownReasons,
    warningReasons,
    nextActions,
    dimensions,
    freshness,
    redaction: { applied: ctx.redaction.redactedValues > 0, redactedValues: ctx.redaction.redactedValues },
    access: PROJECT_HEALTH_ACCESS,
    digest: null,
  };
  health.digest = digestProjectHealth(health);
  return deepFreeze(health);
}
