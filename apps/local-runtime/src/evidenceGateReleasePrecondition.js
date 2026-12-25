// IMM-02 — release / delivery evidence-gate precondition helper.
//
// Route-independent, read-only. It REUSES the existing evidenceGate core by
// re-evaluating persisted goal evidence-gate bundles (the same bundles
// GoalService.complete enforces) at the caller's clock. It is the precondition
// the release / delivery evaluation should consult before reporting a release
// or delivery as allowed:
//
//   const gate = evaluateReleaseEvidenceGatePrecondition({ db, now });
//   if (!gate.allowed) // refuse / report blocked with gate.blockers
//
// It writes nothing, executes no test and never trusts a stored verdict.
// It is deliberately NOT imported by app.js/releaseRoute.js in this change
// (exclusive-file scope); the exact hook for the Lead is reported in the
// handoff. Until that hook lands this is an exported service precondition,
// not a route-enforced gate.
//
// Honest boundary: bundles and their digests are unkeyed SHA-256 over
// caller-recorded data; a local writer who rewrites the KV row and recomputes
// every digest is not detected. Identity is a recorded string, not a signature.

import {
  GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA,
  GOAL_EVIDENCE_GATE_BUNDLE_VERSION,
  GOAL_EVIDENCE_GATE_KEY_PREFIX,
} from '../../../packages/shall-product/src/goalEvidenceGate.js';
import { evaluateEvidenceGate } from '../../../packages/shall-product/src/evidenceGate.js';

export const RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA = 'shall.releaseEvidenceGatePrecondition.v1';
export const RELEASE_EVIDENCE_GATE_PRECONDITION_VERSION = 1;
export const RELEASE_EVIDENCE_GATE_CODES = Object.freeze({
  required: 'release/evidence-gate-required',
  blocked: 'release/evidence-gate-blocked',
  invalid: 'release/evidence-gate-invalid',
  sourceMismatch: 'release/evidence-gate-source-mismatch',
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeNow(now) {
  const ms = typeof now === 'number' ? now
    : (now instanceof Date ? now.getTime() : (typeof now === 'string' ? Date.parse(now) : NaN));
  if (!Number.isFinite(ms)) throw new TypeError('now must be a finite epoch-ms number, Date or ISO timestamp');
  return ms;
}

/**
 * Read every persisted goal evidenceGate bundle from the existing
 * workforce_settings KV table (one SELECT, no writes).
 * Returns { bundles: [{goalId, bundle}], unavailable, corruptKeys }.
 */
export function loadGoalEvidenceGateBundles(db) {
  if (!db || typeof db.prepare !== 'function') {
    return { bundles: [], unavailable: true, corruptKeys: [], reason: 'no_store' };
  }
  let rows;
  try {
    rows = db.prepare('SELECT key, value_json FROM workforce_settings WHERE key LIKE ? ORDER BY key ASC')
      .all(`${GOAL_EVIDENCE_GATE_KEY_PREFIX}%`);
  } catch (error) {
    return { bundles: [], unavailable: true, corruptKeys: [], reason: String(error?.code ?? 'state_unreadable') };
  }
  const bundles = [];
  const corruptKeys = [];
  for (const row of rows ?? []) {
    const goalId = String(row.key).slice(GOAL_EVIDENCE_GATE_KEY_PREFIX.length);
    try {
      const bundle = JSON.parse(row.value_json);
      bundles.push({ goalId, bundle });
    } catch {
      corruptKeys.push(goalId);
    }
  }
  return { bundles, unavailable: false, corruptKeys };
}

/**
 * Evaluate the release / delivery evidence-gate precondition.
 *
 * A release/delivery is allowed only when at least one persisted sealed
 * evidenceGate bundle evaluates to verdict "pass" at `now` AND (when
 * expectedSourceDigest is supplied) that passing report is bound to the exact
 * candidate source digest. Target-matching bundles that are blocked are
 * reported explicitly; a matching bundle that is blocked never falls back to
 * another passing bundle.
 *
 * @param {object} input
 * @param {object} [input.db] SQLite handle with workforce_settings
 * @param {Array<{goalId:string,bundle:object}>} [input.gateBundles] injected alternative
 * @param {string} [input.goalId] restrict to one goal's bundle
 * @param {string} [input.expectedSourceDigest] exact candidate source digest
 * @param {number|string|Date} input.now injected clock
 */
export function evaluateReleaseEvidenceGatePrecondition({
  db = null, gateBundles = undefined, goalId = undefined, expectedSourceDigest = undefined, now,
} = {}) {
  const nowMs = normalizeNow(now);
  let entries;
  let corruptKeys = [];
  if (gateBundles !== undefined) {
    if (!Array.isArray(gateBundles)) throw new TypeError('gateBundles must be an array');
    entries = gateBundles;
  } else {
    const loaded = loadGoalEvidenceGateBundles(db);
    if (loaded.unavailable) {
      return {
        schema: RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA, version: RELEASE_EVIDENCE_GATE_PRECONDITION_VERSION,
        allowed: false, verdict: 'blocked', evaluatedAt: nowMs,
        code: RELEASE_EVIDENCE_GATE_CODES.invalid, reason: 'goal evidence gate state is unreadable',
        blockers: [{ code: RELEASE_EVIDENCE_GATE_CODES.invalid, reason: 'goal evidence gate state is unreadable' }],
        evaluated: [], corrupted: [],
      };
    }
    entries = loaded.bundles;
    corruptKeys = loaded.corruptKeys ?? [];
  }
  if (goalId !== undefined) entries = entries.filter((entry) => entry?.goalId === goalId);

  const evaluated = [];
  for (const entry of entries) {
    const entryGoalId = entry?.goalId ?? null;
    const bundle = entry?.bundle;
    let verdict = 'invalid';
    let reportDigest = null;
    let planDigest = null;
    let sourceDigest = null;
    let blockerCodes = [];
    let reason = null;
    if (!isRecord(bundle) || bundle.schema !== GOAL_EVIDENCE_GATE_BUNDLE_SCHEMA
      || bundle.version !== GOAL_EVIDENCE_GATE_BUNDLE_VERSION || !isRecord(bundle.plan)
      || !isRecord(bundle.candidate) || !isRecord(bundle.currentBinding)) {
      reason = RELEASE_EVIDENCE_GATE_CODES.invalid;
    } else {
      try {
        const report = evaluateEvidenceGate({
          plan: bundle.plan, evidence: bundle.evidence ?? [], reviews: bundle.reviews ?? [], waivers: bundle.waivers ?? [],
          candidate: bundle.candidate, currentBinding: bundle.currentBinding,
        }, { now: nowMs });
        verdict = report.verdict;
        reportDigest = report.reportDigest;
        planDigest = report.planDigest;
        sourceDigest = report.candidate.sourceDigest;
        blockerCodes = [...new Set(report.blockers.map((blocker) => blocker.code))].sort().slice(0, 50);
        if (verdict !== 'pass') reason = RELEASE_EVIDENCE_GATE_CODES.blocked;
      } catch (error) {
        verdict = 'invalid';
        reason = RELEASE_EVIDENCE_GATE_CODES.invalid;
        blockerCodes = [typeof error?.code === 'string' ? error.code : 'evidenceGate_error'];
      }
    }
    evaluated.push({ goalId: entryGoalId, verdict, reportDigest, planDigest, sourceDigest, blockerCodes, reason });
  }

  if (evaluated.length === 0 && corruptKeys.length === 0) {
    return {
      schema: RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA, version: RELEASE_EVIDENCE_GATE_PRECONDITION_VERSION,
      allowed: false, verdict: 'blocked', evaluatedAt: nowMs,
      code: RELEASE_EVIDENCE_GATE_CODES.required, reason: 'no sealed goal evidence gate bundle exists',
      blockers: [{ code: RELEASE_EVIDENCE_GATE_CODES.required, reason: 'no sealed goal evidence gate bundle exists' }],
      evaluated, corrupted: [],
    };
  }

  // When an exact candidate digest is supplied, only bundles bound to that
  // source can satisfy the release; a passing bundle for another candidate is
  // a mismatch, not a pass.
  const scoped = expectedSourceDigest === undefined
    ? evaluated
    : evaluated.filter((entry) => entry.sourceDigest === expectedSourceDigest);
  const passing = scoped.filter((entry) => entry.verdict === 'pass');
  const corruptBlockers = corruptKeys.map((key) => ({ code: RELEASE_EVIDENCE_GATE_CODES.invalid, goalId: key }));

  if (passing.length > 0 && corruptKeys.length === 0) {
    return {
      schema: RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA, version: RELEASE_EVIDENCE_GATE_PRECONDITION_VERSION,
      allowed: true, verdict: 'pass', evaluatedAt: nowMs,
      code: null, reason: null, blockers: [], evaluated, corrupted: corruptKeys,
      passingGoalIds: passing.map((entry) => entry.goalId),
    };
  }

  let code;
  let blockers = [];
  if (corruptKeys.length > 0) {
    code = RELEASE_EVIDENCE_GATE_CODES.invalid;
    blockers = corruptBlockers;
  } else if (expectedSourceDigest !== undefined && scoped.length === 0 && evaluated.length > 0) {
    code = RELEASE_EVIDENCE_GATE_CODES.sourceMismatch;
    blockers = [{ code, reason: 'no evidence gate bundle is bound to the expected candidate source digest' }];
  } else {
    code = RELEASE_EVIDENCE_GATE_CODES.blocked;
    for (const entry of scoped.filter((item) => item.verdict !== 'pass')) {
      for (const blockerCode of entry.blockerCodes) blockers.push({ code: code, detail: blockerCode, goalId: entry.goalId });
    }
    if (blockers.length === 0) blockers = [{ code, reason: 'no evidence gate evaluation returned pass' }];
  }
  return {
    schema: RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA, version: RELEASE_EVIDENCE_GATE_PRECONDITION_VERSION,
    allowed: false, verdict: 'blocked', evaluatedAt: nowMs,
    code, reason: 'release / delivery evidence gate is not satisfied',
    blockers, evaluated, corrupted: corruptKeys,
  };
}
