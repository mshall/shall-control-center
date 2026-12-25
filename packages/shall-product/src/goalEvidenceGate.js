// IMM-02 — enforced independent evidence gate for goal completion.
//
// This module is the bridge between a persisted Goal and the existing pure
// evidenceGate / verificationDossier cores. It does NOT add a new verification
// engine or a new table:
//
//   * a *goal evidence gate bundle* is ONE workforce_settings KV row
//     (`goal.evidenceGate.v1.<goalId>`) holding the already-existing
//     evidenceGate input shape (sealed plan, evidence records, reviews, waivers,
//     candidate, currentBinding) plus the goal revision binding;
//   * production goes through `predeclareEvidencePlan` + `evaluateEvidenceGate`;
//     GoalService.complete re-evaluates the persisted bundle at completion time
//     (never trusts a stored verdict), so stale evidence / expired waivers /
//     revised goals block;
//   * a *goal verification dossier artifact* is produced with the existing
//     `predeclareVerificationDossierPlan` + `evaluateVerificationDossier`
//     cores from the sealed gate plan's domains and results. Attestations are
//     NEVER invented: when the caller supplies none the dossier honestly
//     reports NO-GO / pending review;
//   * the goal gate is fail-closed: without a sealed plan bundle a governed
//     goal cannot complete.
//
// Honest boundaries (see capability-gap audit A §11):
//   - identities are caller-supplied strings (the HTTP layer derives them from
//     the verified session principal, but this module does not authenticate);
//   - digests are unkeyed SHA-256: a local writer with DB access who rewrites
//     the bundle and recomputes every digest is not detected;
//   - no test is executed here; evidence records remain claims until a real
//     independent reviewer records them.
//
// Policy modes (GoalService `evidenceGatePolicy` option, or the
// SHALL_GOAL_EVIDENCE_GATE_MODE env var):
//   governed (DEFAULT) — every goal completion with acceptance criteria needs
//                        a passing sealed gate bundle for the current revision;
//                        same-actor criterion verification is refused.
//   compat             — explicit legacy mode for old callers/tests only: the
//                        pre-IMM-02 behaviour (no gate, no separation check).
//                        It is never selected implicitly.

import { createHash } from 'node:crypto';

import {
  EVIDENCE_GATE_DOMAINS,
  EVIDENCE_GATE_VERSION,
  canonicalJson,
  evaluateEvidenceGate,
  predeclareEvidencePlan,
} from './evidenceGate.js';
import {
  VERIFICATION_DOSSIER_AREAS,
  VERIFICATION_DOSSIER_VERSION,
  evaluateVerificationDossier,
  predeclareVerificationDossierPlan,
  verifyVerificationDossierReport,
} from './verificationDossier.js';

export const GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA = 'shall.goalEvidenceGate.bundle.v1';
export const GOAL_EVIDENCE_GATE_BUNDLE_VERSION = 1;
export const GOAL_EVIDENCE_GATE_KEY_PREFIX = 'goal.evidenceGate.v1.';
export const GOAL_EVIDENCE_GATE_CRITERION_PREFIX = 'goal:';
export const GOAL_EVIDENCE_GATE_POLICIES = Object.freeze(['governed', 'compat']);
export const GOAL_EVIDENCE_GATE_POLICY_ENV = 'SHALL_GOAL_EVIDENCE_GATE_MODE';
export const GOAL_EVIDENCE_GATE_DEFAULT_POLICY = 'governed';

export const GOAL_EVIDENCE_DOSSIER_ARTIFACT_SCHEMA = 'shall.goalEvidenceDossier.artifact.v1';
export const GOAL_EVIDENCE_DOSSIER_KEY_PREFIX = 'goal.evidenceDossier.v1.';

/** Fixed error codes (stable contract used by GoalService.complete / verifyCriterion). */
export const GOAL_EVIDENCE_GATE_CODES = Object.freeze({
  required: 'goals/evidence-gate-required',
  invalid: 'goals/evidence-gate-invalid',
  stale: 'goals/evidence-gate-stale',
  blocked: 'goals/evidence-gate-blocked',
  selfVerification: 'goals/self-verification-rejected',
});

export class GoalEvidenceGateError extends Error {
  constructor(code, message, details = {}) {
    super(message ?? code);
    this.name = 'GoalEvidenceGateError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const clone = (value) => JSON.parse(JSON.stringify(value));
const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Same identity normalization the pure evidenceGate uses for self-review. */
export function normalizeGoalEvidenceIdentity(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Canonical gate criterion id for a goal acceptance criterion. */
export function goalEvidenceCriterionId(criterionId) {
  return `${GOAL_EVIDENCE_GATE_CRITERION_PREFIX}${criterionId}`;
}

/** Key of the single persisted bundle row for a goal. */
export function goalEvidenceGateKey(goalId) {
  return `${GOAL_EVIDENCE_GATE_KEY_PREFIX}${goalId}`;
}

/** Key of the produced dossier artifact row for a goal. */
export function goalEvidenceDossierKey(goalId) {
  return `${GOAL_EVIDENCE_DOSSIER_KEY_PREFIX}${goalId}`;
}

/** Resolve the effective policy: explicit option -> env -> governed (fail closed). */
export function resolveGoalEvidenceGatePolicy(explicit, env = process.env) {
  const raw = explicit === undefined || explicit === null ? env?.[GOAL_EVIDENCE_GATE_POLICY_ENV] : explicit;
  if (raw === undefined || raw === null || raw === '') return GOAL_EVIDENCE_GATE_DEFAULT_POLICY;
  const value = String(raw).trim().toLowerCase();
  if (!GOAL_EVIDENCE_GATE_POLICIES.includes(value)) {
    throw new GoalEvidenceGateError(
      'goals/invalid-evidence-gate-policy',
      `evidenceGatePolicy must be one of ${GOAL_EVIDENCE_GATE_POLICIES.join(', ')}`,
      { policy: String(raw) },
    );
  }
  return value;
}

function normalizeNow(now) {
  let ms;
  if (typeof now === 'number') ms = now;
  else if (typeof now === 'string') ms = Date.parse(now);
  else if (now instanceof Date) ms = now.getTime();
  else ms = NaN;
  if (!Number.isFinite(ms)) throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'now must be a finite epoch-ms number, Date or ISO timestamp');
  return ms;
}

function iso(ms) { return new Date(ms).toISOString(); }

/**
 * Read the persisted goal gate bundle (read-only SELECT).
 * Missing row / missing table -> { found:false }. Malformed JSON ->
 * { found:true, corrupt:true } (callers fail closed).
 */
export function readGoalEvidenceGateBundle(db, goalId) {
  if (!db || typeof db.prepare !== 'function') {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a store handle is required to read a goal evidence gate bundle');
  }
  let row;
  try {
    row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(goalEvidenceGateKey(goalId)) ?? null;
  } catch (error) {
    return { found: false, bundle: null, corrupt: false, unavailable: true, reason: String(error?.code ?? 'state-unreadable') };
  }
  if (!row) return { found: false, bundle: null, corrupt: false };
  try {
    const bundle = JSON.parse(row.value_json);
    return { found: true, bundle, corrupt: false };
  } catch {
    return { found: true, bundle: null, corrupt: true };
  }
}

/** Persist the sealed bundle row (unchanged existing KV table, no migration). */
export function writeGoalEvidenceGateBundle(db, bundle, { now } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a store handle is required to persist a goal evidence gate bundle');
  }
  if (!isRecord(bundle) || bundle.schema !== GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA
    || bundle.version !== GOAL_EVIDENCE_GATE_BUNDLE_VERSION || !isNonEmptyString(bundle.goalId)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a goal evidence gate bundle needs schema, version and goalId');
  }
  const at = now === undefined ? iso(Date.now()) : iso(normalizeNow(now));
  db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(goalEvidenceGateKey(bundle.goalId), canonicalJson(bundle), at);
  return { key: goalEvidenceGateKey(bundle.goalId), updatedAt: at };
}

/** Persist the dossier artifact row (unchanged existing KV table). */
export function writeGoalEvidenceDossier(db, artifact, { now } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a store handle is required to persist a goal dossier artifact');
  }
  if (!isRecord(artifact) || artifact.schema !== GOAL_EVIDENCE_DOSSIER_ARTIFACT_SCHEMA
    || !isNonEmptyString(artifact.goalId)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a goal dossier artifact needs schema and goalId');
  }
  const at = now === undefined ? iso(Date.now()) : iso(normalizeNow(now));
  db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(goalEvidenceDossierKey(artifact.goalId), canonicalJson(artifact), at);
  return { key: goalEvidenceDossierKey(artifact.goalId), updatedAt: at };
}

/** Extract the goal acceptance criteria ids from a GoalService view or raw content. */
function goalCriteriaIds(goal) {
  if (!isRecord(goal) || !Array.isArray(goal.acceptanceCriteria)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a goal view with acceptanceCriteria is required');
  }
  return goal.acceptanceCriteria.map((criterion) => criterion.id);
}

/**
 * Seal a goal evidenceGate plan from caller-declared criteria and map each
 * criterion id to the goal criterion it covers (`goal:<criterionId>`).
 * The plan must cover exactly the goal's current acceptance criteria.
 */
export function sealGoalEvidenceGatePlan({ goal, now, planInput } = {}) {
  const nowMs = normalizeNow(now);
  if (!isRecord(planInput) || !Array.isArray(planInput.criteria) || planInput.criteria.length === 0) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'planInput.criteria must be a non-empty array of evidenceGate criteria');
  }
  const goalIds = goalCriteriaIds(goal);
  if (goalIds.length === 0) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a goal without acceptance criteria cannot seal an evidence gate plan');
  }
  const seen = new Set();
  const criteria = planInput.criteria.map((criterion, index) => {
    if (!isRecord(criterion)) throw new GoalEvidenceGateError('goals/evidence-gate-invalid', `planInput.criteria[${index}] must be an object`);
    const sourceId = String(criterion.id ?? '');
    if (!goalIds.includes(sourceId)) {
      throw new GoalEvidenceGateError('goals/evidence-gate-invalid', `plan criterion "${sourceId}" does not map to a current goal acceptance criterion`);
    }
    if (seen.has(sourceId)) throw new GoalEvidenceGateError('goals/evidence-gate-invalid', `plan criteria repeat goal criterion "${sourceId}"`);
    seen.add(sourceId);
    return { ...criterion, id: goalEvidenceCriterionId(sourceId) };
  });
  const missing = goalIds.filter((id) => !seen.has(id));
  if (missing.length > 0) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', `the sealed plan must cover every goal acceptance criterion; missing: ${missing.join(', ')}`, { missing });
  }
  const { criteria: _ignored, ...rest } = planInput;
  const plan = predeclareEvidencePlan({ ...rest, criteria }, { now: nowMs });
  return plan;
}

/**
 * Producer: seal the plan, evaluate the existing evidenceGate against the exact
 * candidate/binding and (when `persist !== false`) store the bundle in the
 * existing workforce_settings KV row so GoalService.complete can re-evaluate it.
 *
 * Evidence records / reviews / waivers / candidate / currentBinding keep the
 * exact evidenceGate input shapes — no new evidence schema is introduced.
 */
export function produceGoalEvidenceGate({
  db = null, goal, now, evaluatedAt = undefined, planInput, candidate, currentBinding,
  evidence = [], reviews = [], waivers = [], persist = true, gateId = undefined,
} = {}) {
  const nowMs = normalizeNow(now);
  const evaluatedMs = evaluatedAt === undefined ? nowMs : normalizeNow(evaluatedAt);
  if (evaluatedMs < nowMs) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'evaluatedAt must not precede the plan predeclaration time');
  }
  if (!isRecord(goal) || !isNonEmptyString(goal.id) || !isRecord(goal.revision) || !isNonEmptyString(goal.revision.contentHash)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'goal must be a GoalService view (id + revision.contentHash + acceptanceCriteria)');
  }
  if (!Number.isInteger(goal.revision.number)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'goal.revision.number must be an integer');
  }
  const input = { ...planInput };
  if (gateId !== undefined) input.gateId = gateId;
  if (input.gateId === undefined) input.gateId = `goal-evidence:${goal.id}:r${goal.revision.number}`;
  const plan = sealGoalEvidenceGatePlan({ goal, now: nowMs, planInput: input });
  const evaluationInput = { plan, evidence, reviews, waivers, candidate, currentBinding };
  const report = evaluateEvidenceGate(evaluationInput, { now: evaluatedMs });
  const bundle = {
    schema: GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA,
    version: GOAL_EVIDENCE_GATE_BUNDLE_VERSION,
    goalId: goal.id,
    goalRevision: goal.revision.number,
    goalContentHash: goal.revision.contentHash,
    sealedAt: iso(nowMs),
    plan,
    evidence: clone(evidence ?? []),
    reviews: clone(reviews ?? []),
    waivers: clone(waivers ?? []),
    candidate: clone(candidate),
    currentBinding: clone(currentBinding),
  };
  let persisted = null;
  if (persist) {
    persisted = writeGoalEvidenceGateBundle(db, bundle, { now: nowMs });
  }
  return { bundle, plan, report, verdict: report.verdict, goalId: goal.id, persisted };
}

/**
 * Re-evaluate the persisted bundle for a goal completion decision. Never
 * trusts a stored verdict; always calls the pure evidenceGate at `now`.
 * Returns a result object (no throw on bad bundle data — fail closed).
 */
export function evaluateGoalEvidenceGateForCompletion({
  bundle, goalId, goalRevision, goalContentHash, acceptanceCriteria, now,
} = {}) {
  const nowMs = normalizeNow(now);
  const invalid = (code, message, details = {}) => ({ ok: false, code, message, details });
  if (!isRecord(bundle)) {
    return invalid(GOAL_EVIDENCE_GATE_CODES.invalid, 'persisted goal evidence gate bundle is not an object');
  }
  if (bundle.schema !== GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA || bundle.version !== GOAL_EVIDENCE_GATE_BUNDLE_VERSION) {
    return invalid(GOAL_EVIDENCE_GATE_CODES.invalid, 'persisted goal evidence gate bundle has an unsupported schema/version');
  }
  if (bundle.goalId !== goalId || bundle.goalRevision !== goalRevision || bundle.goalContentHash !== goalContentHash) {
    return invalid(GOAL_EVIDENCE_GATE_CODES.stale, 'the persisted evidence gate bundle is bound to a different goal revision; re-seal it against the current revision', {
      bundleGoalId: bundle.goalId ?? null, bundleGoalRevision: bundle.goalRevision ?? null,
      bundleGoalContentHash: bundle.goalContentHash ?? null,
    });
  }
  if (!isRecord(bundle.plan) || !Array.isArray(bundle.plan.criteria)) {
    return invalid(GOAL_EVIDENCE_GATE_CODES.invalid, 'the persisted evidence gate bundle has no sealed plan');
  }
  // The sealed plan must cover every current goal acceptance criterion.
  const planIds = new Set(bundle.plan.criteria.map((criterion) => criterion?.id));
  const missing = (acceptanceCriteria ?? []).map((criterion) => goalEvidenceCriterionId(criterion.id)).filter((id) => !planIds.has(id));
  if (missing.length > 0) {
    return invalid(GOAL_EVIDENCE_GATE_CODES.invalid, 'the sealed evidence gate plan does not cover every current goal acceptance criterion', { missing });
  }
  let report;
  try {
    report = evaluateEvidenceGate({
      plan: bundle.plan,
      evidence: bundle.evidence ?? [],
      reviews: bundle.reviews ?? [],
      waivers: bundle.waivers ?? [],
      candidate: bundle.candidate,
      currentBinding: bundle.currentBinding,
    }, { now: nowMs });
  } catch (error) {
    return invalid(GOAL_EVIDENCE_GATE_CODES.invalid, `the persisted evidence gate bundle could not be evaluated: ${error?.code ?? error?.message ?? 'invalid'}`, {
      reason: typeof error?.code === 'string' ? error.code : 'invalid',
    });
  }
  if (report.verdict !== 'pass') {
    const blockerCodes = [...new Set(report.blockers.map((blocker) => blocker.code))].sort();
    return {
      ok: false,
      code: GOAL_EVIDENCE_GATE_CODES.blocked,
      message: `independent evidence gate is blocked (${report.blockers.length} blocker(s))`,
      details: {
        verdict: report.verdict,
        gateId: report.gateId,
        planDigest: report.planDigest,
        reportDigest: report.reportDigest,
        blockerCount: report.blockers.length,
        blockerCodes,
        scannedAt: nowMs,
      },
      report,
    };
  }
  return { ok: true, report, plan: bundle.plan };
}

const GATE_DOMAIN_TO_DOSSIER_AREA = Object.freeze({
  correctness: 'functional',
  architecture: 'architecture',
  security: 'security',
  performance: 'performance',
  accessibility: 'accessibility',
  ui: 'ui',
  data: 'data',
  ai: 'ai',
  cost: 'cost',
  recovery: 'recovery',
});

/**
 * Producer for a verification dossier artifact from the sealed goal gate.
 * Uses the existing verificationDossier core; it maps gate domains to dossier
 * areas, emits one honest area evidence record per scope and passes through
 * caller-supplied attestations/defects/prior records. It never fabricates an
 * independent attestation: with none supplied the dossier reports NO-GO.
 */
export function produceGoalVerificationDossier({
  goal, bundle, report, now, scopes = undefined, dossierId = undefined,
  attestations = [], defects = [], priorFindings = [], priorGates = [],
  candidate: candidateOverride = undefined, maxAgeMs = undefined, persist = false, db = null,
} = {}) {
  const nowMs = normalizeNow(now);
  if (!isRecord(goal) || !isNonEmptyString(goal.id)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'goal is required');
  }
  if (!isRecord(bundle) || !isRecord(bundle.plan) || !isRecord(bundle.candidate) || !isRecord(bundle.currentBinding)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'a sealed goal evidence gate bundle is required');
  }
  if (!isRecord(report) || !Array.isArray(report.criteria)) {
    throw new GoalEvidenceGateError('goals/evidence-gate-invalid', 'the gate evaluation report is required');
  }
  const planScopes = scopes ?? [{ kind: 'capability', capabilityId: `goal-${goal.id}`.slice(0, 120), label: `Goal verification ${goal.id}`.slice(0, 240) }];
  const policy = maxAgeMs === undefined ? undefined : { maxAgeMs };
  const dossierPlan = predeclareVerificationDossierPlan({
    ...(dossierId === undefined ? { dossierId: `goal-dossier:${goal.id}` } : { dossierId }),
    scopes: planScopes,
    ...(policy === undefined ? {} : { policy }),
  }, { now: nowMs });

  const evidenceRecords = Array.isArray(bundle.evidence) ? bundle.evidence : [];
  const timeMs = (value) => (typeof value === 'number' ? value : (value instanceof Date ? value.getTime() : Date.parse(value)));
  const observedTimes = evidenceRecords.map((record) => timeMs(record?.observedAt)).filter((value) => Number.isFinite(value));
  const builtAt = candidateOverride?.builtAt !== undefined
    ? candidateOverride.builtAt
    : (observedTimes.length > 0 ? Math.min(...observedTimes) : nowMs);
  const implementerIds = [...new Set(evidenceRecords.map((record) => record?.implementerId).filter(isNonEmptyString))];
  if (implementerIds.length === 0) implementerIds.push('unattributed');
  const bindingDigest = `sha256:${sha256Hex(canonicalJson({
    sourceDigest: bundle.currentBinding.sourceDigest,
    candidateId: bundle.candidate.id ?? null,
    integrationId: bundle.candidate.integrationId ?? null,
  }))}`;
  const buildId = isNonEmptyString(bundle.candidate.integrationId) ? bundle.candidate.integrationId : String(bundle.candidate.id ?? goal.id);
  const candidate = candidateOverride === undefined ? {
    candidateId: String(bundle.candidate.id ?? goal.id),
    buildId,
    buildHash: bindingDigest,
    builtAt,
    implementerIds,
    sourceRevision: String(bundle.currentBinding.sourceDigest ?? '').slice(0, 300) || undefined,
  } : candidateOverride;

  const criteriaByArea = new Map(VERIFICATION_DOSSIER_AREAS.map((area) => [area, []]));
  for (const result of report.criteria) {
    const area = GATE_DOMAIN_TO_DOSSIER_AREA[result.domain] ?? null;
    if (area !== null && criteriaByArea.has(area)) criteriaByArea.get(area).push(result);
  }
  const evidence = [];
  for (const scope of dossierPlan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      const areaCriteria = criteriaByArea.get(area);
      const verified = areaCriteria.filter((criterion) => criterion.verified === true);
      const status = areaCriteria.length === 0 ? 'skipped' : (verified.length === areaCriteria.length ? 'passed' : 'failed');
      const areaTimes = areaCriteria.map((criterion) => timeMs(criterion.evidence?.observedAt ?? report.evaluatedAt)).filter(Number.isFinite);
      const observedAt = areaTimes.length === 0 ? nowMs : Math.max(...areaTimes);
      const evidenceRecord = {
        evidenceId: `goal-dossier:${goal.id}:${scope.scopeId}:${area}`.slice(0, 200),
        scopeId: scope.scopeId,
        area,
        candidateId: candidate.candidateId,
        buildId: candidate.buildId,
        buildHash: candidate.buildHash,
        status,
        observedAt: Math.min(observedAt, nowMs),
        evidenceRefs: areaCriteria.length === 0
          ? ['gate:no-declared-criterion']
          : areaCriteria.map((criterion) => `evidenceGate:${criterion.id}`).sort(),
        checks: areaCriteria.length === 0 ? null : areaCriteria
          .map((criterion) => ({ checkId: String(criterion.id).slice(0, 200), status: criterion.verified === true ? 'passed' : 'failed' }))
          .sort((a, b) => (a.checkId < b.checkId ? -1 : a.checkId > b.checkId ? 1 : 0)),
      };
      evidence.push(evidenceRecord);
    }
  }
  const input = { plan: dossierPlan, candidate, evidence, attestations, defects, priorFindings, priorGates };
  const dossierReport = evaluateVerificationDossier(input, { now: nowMs });
  const verifiedReport = verifyVerificationDossierReport(dossierReport);
  const reportValid = verifiedReport.valid === true;
  const artifact = {
    schema: GOAL_EVIDENCE_DOSSIER_ARTIFACT_SCHEMA,
    version: 1,
    goalId: goal.id,
    goalContentHash: goal.revision?.contentHash ?? bundle.goalContentHash ?? null,
    gatePlanDigest: bundle.plan.planDigest ?? null,
    gateReportDigest: report.reportDigest ?? null,
    generatedAt: iso(nowMs),
    plan: dossierPlan,
    input,
    report: dossierReport,
    verdict: dossierReport.verdict,
    reportVerified: reportValid === true,
  };
  let persisted = null;
  if (persist) persisted = writeGoalEvidenceDossier(db, artifact, { now: nowMs });
  return persisted === null ? artifact : { ...artifact, persisted };
}

export { EVIDENCE_GATE_DOMAINS, EVIDENCE_GATE_VERSION, VERIFICATION_DOSSIER_VERSION };
