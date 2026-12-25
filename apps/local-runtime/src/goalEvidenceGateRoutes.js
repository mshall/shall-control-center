// IMM-02 — owner-only goal evidence-gate / verification-dossier producer routes.
//
//   POST /api/v1/goals/:id/evidence-gate/produce  -> produceGoalEvidenceGate
//   POST /api/v1/goals/:id/dossier/produce        -> produceGoalVerificationDossier
//
// These routes are the missing producer seam for the governed goal evidence
// gate: GoalService.complete enforces a persisted, sealed goal evidence-gate
// bundle for the CURRENT goal revision. The producer is strictly instance-owner
// only (central owner auth gate + re-check here), derives the actor from the
// verified session (never from the request body), binds the sealed bundle to
// the immutable goal revision (number + content hash) and never manufactures
// attestations/reviews: callers supply every record, and identities that would
// let the owner/agent self-review are refused before the pure gate.
//
// Honest boundaries (same as goalEvidenceGate.js / verificationDossier.js):
//   - reviewerId/implementerId are asserted identity strings. This route
//     requires a reviewerId to name an existing ACTIVE user distinct from the
//     caller and every implementer, but it is not a cryptographic signature and
//     a local owner with DB access is still the trust boundary;
//   - the pure evidenceGate re-evaluates freshness, thresholds, candidate
//     source/dependency binding and independent-review outcomes. A blocked
//     verdict is returned honestly (200 with verdict:"blocked"); only a real
//     pass verdict can ever satisfy GoalService.complete;
//   - no migration: the producer writes the existing goal.evidenceGate.v1.<id>
//     and goal.evidenceDossier.v1.<id> workforce_settings rows only;
//   - error bodies are fixed content-free code/message pairs: never echo raw
//     request values, gate messages or criterion text.

import {
  GOAL_EVIDENCE_DOSSIER_ARTIFACT_SCHEMA,
  GOAL_EVIDENCE_GATE_CODES,
  GoalEvidenceGateError,
  evaluateGoalEvidenceGateForCompletion,
  produceGoalEvidenceGate,
  produceGoalVerificationDossier,
  readGoalEvidenceGateBundle,
  normalizeGoalEvidenceIdentity,
} from '../../../packages/shall-product/src/goalEvidenceGate.js';

export const GOAL_EVIDENCE_GATE_PRODUCE_PATH = '/api/v1/goals/:id/evidence-gate/produce';
export const GOAL_DOSSIER_PRODUCE_PATH = '/api/v1/goals/:id/dossier/produce';

export const GOAL_EVIDENCE_GATE_ROUTE_CODES = Object.freeze({
  authRequired: 'goals/evidence-gate-auth-required',
  ownerOnly: 'goals/evidence-gate-owner-only',
  invalidBody: 'goals/evidence-gate-invalid-body',
  invalidField: 'goals/evidence-gate-invalid-body-field',
  invalidRequest: 'goals/evidence-gate-invalid',
  stale: GOAL_EVIDENCE_GATE_CODES.stale,
  required: GOAL_EVIDENCE_GATE_CODES.required,
  blocked: GOAL_EVIDENCE_GATE_CODES.blocked,
  reviewerNotIndependent: 'goals/evidence-gate-reviewer-not-independent',
  reviewerUnknown: 'goals/evidence-gate-reviewer-unknown',
  producerFailed: 'goals/evidence-gate-producer-failed',
});

const FIXED = Object.freeze({
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.authRequired]: { status: 401, error: 'authentication is required' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.ownerOnly]: { status: 403, error: 'only the instance owner may produce goal evidence gate artifacts' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidBody]: { status: 400, error: 'a JSON object body is required' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField]: { status: 400, error: 'the body contains an unsupported or malformed field' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest]: { status: 400, error: 'the goal evidence gate input is invalid' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.stale]: { status: 409, error: 'the goal revision no longer matches the sealed evidence gate binding' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.required]: { status: 409, error: 'a sealed goal evidence gate bundle is required' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.blocked]: { status: 409, error: 'the goal evidence gate is blocked' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.reviewerNotIndependent]: { status: 403, error: 'a reviewer must be independent of the owner and of every implementer' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.reviewerUnknown]: { status: 400, error: 'a reviewer must be an existing active user' },
  [GOAL_EVIDENCE_GATE_ROUTE_CODES.producerFailed]: { status: 500, error: 'the goal evidence gate producer failed' },
  'goals/not-found': { status: 404, error: 'goal not found' },
  'goals/forbidden': { status: 403, error: 'goal access denied' },
});

const EVIDENCE_GATE_BODY_KEYS = new Set([
  'expectedRevision', 'planInput', 'candidate', 'currentBinding', 'evidence', 'reviews', 'waivers', 'gateId', 'sealedAt',
]);
const DOSSIER_BODY_KEYS = new Set([
  'expectedRevision', 'scopes', 'dossierId', 'attestations', 'defects', 'priorFindings', 'priorGates', 'maxAgeMs',
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const isPlainArray = Array.isArray;

function fixedError(c, code, fallback = GOAL_EVIDENCE_GATE_ROUTE_CODES.producerFailed) {
  const entry = FIXED[code] ?? FIXED[fallback];
  return c.json({ error: entry.error, code: FIXED[code] ? code : fallback }, entry.status);
}

function normaliseNow(now) {
  const value = typeof now === 'function' ? now() : now;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  throw new TypeError('goal evidence gate producer clock is invalid');
}

/** Strict top-level shape check for a producer body; never echoes field names. */
function validateTopLevel(body, allowedKeys) {
  if (!isRecord(body)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidBody;
  for (const key of Object.keys(body)) if (!allowedKeys.has(key)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  if (!Number.isInteger(body.expectedRevision) || body.expectedRevision < 1) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  return null;
}

function validateEvidenceGateBody(body) {
  const error = validateTopLevel(body, EVIDENCE_GATE_BODY_KEYS);
  if (error) return error;
  if (!isRecord(body.planInput) || !isRecord(body.candidate) || !isRecord(body.currentBinding)) {
    return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  }
  for (const key of ['evidence', 'reviews', 'waivers']) {
    if (body[key] !== undefined && !isPlainArray(body[key])) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  }
  if (body.gateId !== undefined && !isNonEmptyString(body.gateId)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  if (body.sealedAt !== undefined) {
    const ms = typeof body.sealedAt === 'number' ? body.sealedAt : Date.parse(String(body.sealedAt));
    if (!Number.isFinite(ms)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  }
  return null;
}

function validateDossierBody(body) {
  const error = validateTopLevel(body, DOSSIER_BODY_KEYS);
  if (error) return error;
  for (const key of ['scopes', 'attestations', 'defects', 'priorFindings', 'priorGates']) {
    if (body[key] !== undefined && !isPlainArray(body[key])) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  }
  if (body.dossierId !== undefined && !isNonEmptyString(body.dossierId)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  if (body.maxAgeMs !== undefined && (!Number.isInteger(body.maxAgeMs) || body.maxAgeMs <= 0)) {
    return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField;
  }
  return null;
}

/**
 * Reviewer identity guard. An owner/agent producer may not name itself (or an
 * implementer) as an independent reviewer, and a reviewerId must resolve to an
 * existing active user when that lookup is available. Pure evidenceGate/
 * verificationDossier independence rules remain the final authority.
 */
function reviewerIdentityProblem({ evidence, reviews, attestations, actorId, goalOwnerUserId, userIsActive }) {
  const implementers = new Set();
  for (const record of Array.isArray(evidence) ? evidence : []) {
    if (isRecord(record) && isNonEmptyString(record.implementerId)) implementers.add(normalizeGoalEvidenceIdentity(record.implementerId));
  }
  const forbidden = new Set([actorId, goalOwnerUserId].filter(isNonEmptyString).map(normalizeGoalEvidenceIdentity));
  const check = (reviewerId) => {
    if (!isNonEmptyString(reviewerId)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.reviewerNotIndependent;
    const normalized = normalizeGoalEvidenceIdentity(reviewerId);
    if (forbidden.has(normalized) || implementers.has(normalized)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.reviewerNotIndependent;
    if (typeof userIsActive === 'function' && userIsActive(reviewerId) !== true) return GOAL_EVIDENCE_GATE_ROUTE_CODES.reviewerUnknown;
    return null;
  };
  for (const review of Array.isArray(reviews) ? reviews : []) {
    if (!isRecord(review)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest;
    const problem = check(review.reviewerId);
    if (problem) return problem;
  }
  for (const attestation of Array.isArray(attestations) ? attestations : []) {
    if (!isRecord(attestation)) return GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest;
    const problem = check(attestation.reviewerId);
    if (problem) return problem;
  }
  return null;
}

function fixedErrorFromException(c, error) {
  if (error instanceof GoalEvidenceGateError || error?.name === 'GoalEvidenceGateError') {
    const code = typeof error.code === 'string' && FIXED[error.code] ? error.code
      : (typeof error.code === 'string' && Object.values(GOAL_EVIDENCE_GATE_ROUTE_CODES).includes(error.code)
        ? error.code : GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest);
    return fixedError(c, code);
  }
  const code = typeof error?.code === 'string' ? error.code : null;
  if (code === 'goals/not-found' || code === 'goals/forbidden') return fixedError(c, code);
  // Pure evidenceGate / verificationDossier validation errors (fixed code
  // namespace) are a 400 invalid producer request; never echo their message.
  if (typeof code === 'string' && (code.startsWith('evidenceGate/') || code.startsWith('verificationDossier/'))) {
    return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest);
  }
  return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.producerFailed);
}

export function registerGoalEvidenceGateRoutes(app, deps = {}) {
  const { db, goals, actorFor, isInstanceOwner, authGateEnabled, now = () => Date.now() } = deps;
  if (!app || typeof app.post !== 'function') throw new TypeError('registerGoalEvidenceGateRoutes requires a Hono app');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('registerGoalEvidenceGateRoutes requires the canonical SQLite store');
  if (!goals || typeof goals.get !== 'function') throw new TypeError('registerGoalEvidenceGateRoutes requires the GoalService');
  if (typeof actorFor !== 'function' || typeof isInstanceOwner !== 'function') {
    throw new TypeError('registerGoalEvidenceGateRoutes requires actorFor and isInstanceOwner');
  }

  const actor = (c) => actorFor(c);
  const canCreate = (c) => {
    const authContext = c.get('authContext') ?? null;
    const gateEnabled = typeof authGateEnabled === 'function' ? authGateEnabled() === true : Boolean(authContext);
    if (gateEnabled && authContext === null) return { ok: false, code: GOAL_EVIDENCE_GATE_ROUTE_CODES.authRequired };
    if (authContext !== null && isInstanceOwner(authContext) !== true) {
      return { ok: false, code: GOAL_EVIDENCE_GATE_ROUTE_CODES.ownerOnly };
    }
    return { ok: true };
  };
  const userIsActive = (userId) => {
    try {
      return Boolean(db.prepare("SELECT 1 AS present FROM users WHERE id = ? AND status = 'active'").get(userId));
    } catch { return false; }
  };
  const readGoalAtRevision = ({ c, body }) => {
    const actorId = actor(c);
    if (!isNonEmptyString(actorId)) return { error: GOAL_EVIDENCE_GATE_ROUTE_CODES.authRequired };
    let goal;
    try { goal = goals.get({ goalId: c.req.param('id'), actorId }); }
    catch (error) { return { error: typeof error?.code === 'string' ? error.code : GOAL_EVIDENCE_GATE_ROUTE_CODES.producerFailed }; }
    if (goal.revision?.number !== body.expectedRevision) return { error: GOAL_EVIDENCE_GATE_ROUTE_CODES.stale };
    return { goal, actorId };
  };

  app.post(GOAL_EVIDENCE_GATE_PRODUCE_PATH, async (c) => {
    const authz = canCreate(c);
    if (!authz.ok) return fixedError(c, authz.code);
    let body;
    try { body = await c.req.json(); } catch { return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidBody); }
    const shape = validateEvidenceGateBody(body);
    if (shape) return fixedError(c, shape);
    const current = readGoalAtRevision({ c, body });
    if (current.error) return fixedError(c, current.error);
    const { goal, actorId } = current;

    const independence = reviewerIdentityProblem({
      evidence: body.evidence ?? [], reviews: body.reviews ?? [], actorId, goalOwnerUserId: goal.ownerUserId, userIsActive,
    });
    if (independence) return fixedError(c, independence);

    let serverNowMs;
    try { serverNowMs = normaliseNow(now); } catch { return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.producerFailed); }
    // The seal/predeclare clock is an optional caller-declared timestamp (it
    // must not be in the future); the evaluation clock is ALWAYS server now.
    // With no sealedAt the plan is sealed and evaluated at the same server
    // instant, so only a future-dispatch plan (honestly blocked at evaluation)
    // can be recorded — pass sealedAt when an earlier real seal time exists.
    let sealedAtMs = serverNowMs;
    if (body.sealedAt !== undefined) {
      sealedAtMs = typeof body.sealedAt === 'number' ? body.sealedAt : Date.parse(String(body.sealedAt));
      if (!Number.isFinite(sealedAtMs) || sealedAtMs > serverNowMs) {
        return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidField);
      }
    }
    try {
      const produced = produceGoalEvidenceGate({
        db, goal, now: sealedAtMs, evaluatedAt: serverNowMs,
        planInput: body.planInput, candidate: body.candidate, currentBinding: body.currentBinding,
        evidence: body.evidence ?? [], reviews: body.reviews ?? [], waivers: body.waivers ?? [],
        persist: true, ...(body.gateId !== undefined ? { gateId: body.gateId } : {}),
      });
      return c.json({
        schema: 'shall.goalEvidenceGate.production.v1',
        goalId: produced.goalId,
        goalRevision: goal.revision.number,
        goalContentHash: goal.revision.contentHash,
        verdict: produced.verdict,
        plan: produced.plan,
        report: produced.report,
        bundle: produced.bundle,
        persisted: produced.persisted,
        producedBy: actorId,
      });
    } catch (error) { return fixedErrorFromException(c, error); }
  });

  app.post(GOAL_DOSSIER_PRODUCE_PATH, async (c) => {
    const authz = canCreate(c);
    if (!authz.ok) return fixedError(c, authz.code);
    let body;
    try { body = await c.req.json(); } catch { return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidBody); }
    const shape = validateDossierBody(body);
    if (shape) return fixedError(c, shape);
    const current = readGoalAtRevision({ c, body });
    if (current.error) return fixedError(c, current.error);
    const { goal, actorId } = current;

    const loaded = readGoalEvidenceGateBundle(db, goal.id);
    if (loaded.unavailable) return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest);
    if (loaded.corrupt) return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest);
    if (!loaded.found) return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.required);
    const bundle = loaded.bundle;

    const independence = reviewerIdentityProblem({
      evidence: bundle?.evidence ?? [], attestations: body.attestations ?? [], actorId,
      goalOwnerUserId: goal.ownerUserId, userIsActive,
    });
    if (independence) return fixedError(c, independence);

    let nowMs;
    try { nowMs = normaliseNow(now); } catch { return fixedError(c, GOAL_EVIDENCE_GATE_ROUTE_CODES.producerFailed); }
    const evaluated = evaluateGoalEvidenceGateForCompletion({
      bundle, goalId: goal.id, goalRevision: goal.revision.number,
      goalContentHash: goal.revision.contentHash, acceptanceCriteria: goal.acceptanceCriteria, now: nowMs,
    });
    if (evaluated.ok !== true && !isRecord(evaluated.report)) {
      const code = evaluated.code === GOAL_EVIDENCE_GATE_CODES.stale ? GOAL_EVIDENCE_GATE_ROUTE_CODES.stale
        : (evaluated.code === GOAL_EVIDENCE_GATE_CODES.required ? GOAL_EVIDENCE_GATE_ROUTE_CODES.required
          : GOAL_EVIDENCE_GATE_ROUTE_CODES.invalidRequest);
      return fixedError(c, code);
    }
    try {
      const artifact = produceGoalVerificationDossier({
        goal, bundle, report: evaluated.report, now: nowMs,
        ...(body.scopes !== undefined ? { scopes: body.scopes } : {}),
        ...(body.dossierId !== undefined ? { dossierId: body.dossierId } : {}),
        attestations: body.attestations ?? [], defects: body.defects ?? [],
        priorFindings: body.priorFindings ?? [], priorGates: body.priorGates ?? [],
        ...(body.maxAgeMs !== undefined ? { maxAgeMs: body.maxAgeMs } : {}),
        persist: true, db,
      });
      return c.json({
        schema: 'shall.goalEvidenceDossier.production.v1',
        goalId: goal.id,
        goalRevision: goal.revision.number,
        goalContentHash: goal.revision.contentHash,
        gateVerdict: isRecord(evaluated.report) ? evaluated.report.verdict ?? null : null,
        verdict: artifact.verdict,
        reportVerified: artifact.reportVerified === true,
        plan: artifact.plan,
        report: artifact.report,
        dossier: artifact,
        producedBy: actorId,
      });
    } catch (error) { return fixedErrorFromException(c, error); }
  });

  return app;
}

export const GOAL_EVIDENCE_GATE_PRODUCER_SCHEMAS = Object.freeze({
  production: 'shall.goalEvidenceGate.production.v1',
  dossierProduction: 'shall.goalEvidenceDossier.production.v1',
  dossierArtifact: GOAL_EVIDENCE_DOSSIER_ARTIFACT_SCHEMA,
});
