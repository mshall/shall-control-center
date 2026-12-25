// E4-SLICE — owner-only GET /api/v1/v7/owner-readiness/diagnostics.
//
// Task POWER-SLICE · tree tree-5b69afa374319480 · objective POWER-RECOVERY STEER.
//
// The existing owner-only GET /api/v1/v7/power-recovery/readiness already
// exposes the pure power-readiness verdict, checks, capability reason codes,
// powerState, relay and per-model matrix, so no second power route is added.
// This module is the E4 pivot: a bounded, fixed-code advisory projection of
// the ALREADY-COMPOSED owner readiness report summary that the existing owner
// qualification evidence reader returns.
//
// What is new and not already exposed: for each fixed blocker code emitted by
// the ownerReadinessReport composer (missing:build, missing:tests,
// scope_missing:*, open_blocking_defects, ...) the owner gets a fixed
// explanation and a fixed safe next step, without any defect title/detail,
// resolution note, run id or other free text. The route adds no owner
// readiness facts and changes no verdict.
//
// Safety contract
// - GET only through the central owner auth gate (signed-out 401, signed-in
//   non-owner 403, instance owner 200). No second auth path is added and no
//   query, body or header can select an owner, tenant, path or clock.
// - Reads only through the existing createV7QualificationEvidenceReader (the
//   same verified composition behind GET /api/v1/v7/qualification/evidence):
//   SELECT only, no write helper, no DDL, no file, no network, no child
//   process, no timer, no randomness. A request never writes or repairs a row.
// - Nothing is executed: no qualification plan, tick, defect, resolve, help
//   coverage run, test, performance measurement, build, sign or approval.
// - Content-free: every blocker explanation is fixed catalogue text keyed by a
//   fixed composer blocker code; no raw report message, defect title/detail,
//   resolution, scope label, build id, run id, raw DB/parser error or digest is
//   copied into the response. Unknown blocker codes keep only the safe code.
// - Strict query: only a single optional `limit` (integer 1..50, default 20) is
//   accepted; every unknown key, duplicate key or malformed value answers 400
//   with a fixed code. `limit` caps blockerDiagnostics and the recommendations
//   derived from it; counts stay exact and truncated/truncatedLists say so.
// - Deterministic: the injected clock/evaluatedAt is the only time source and
//   the same persisted state + clock + limit produce identical JSON.

import { createV7QualificationEvidenceReader } from './v7QualificationWiring.js';

export const OWNER_READINESS_DIAGNOSTICS_SCHEMA = 'shall.ownerReadinessDiagnostics.v1';
export const OWNER_READINESS_DIAGNOSTICS_VERSION = 1;
export const OWNER_READINESS_DIAGNOSTICS_PATH = '/api/v1/v7/owner-readiness/diagnostics';
export const OWNER_READINESS_DIAGNOSTICS_METHOD = 'GET';
export const OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT = 20;
export const OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT = 50;

export const OWNER_READINESS_DIAGNOSTICS_ERROR_CODES = Object.freeze({
  invalidQuery: 'owner_readiness_diagnostics/invalid_query',
  invalidLimit: 'owner_readiness_diagnostics/invalid_limit',
  unavailable: 'owner_readiness_diagnostics/unavailable',
});

const QUERY_ERROR_MESSAGES = Object.freeze({
  [OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery]: 'query may contain only a single optional limit parameter',
  [OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidLimit]: `limit must be an integer from 1 to ${OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT}`,
  [OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.unavailable]: 'owner readiness diagnostics unavailable',
});

/**
 * Fixed catalogue keyed by the ownerReadinessReport composer's blocker codes.
 * Every string is a fixed literal: nothing here interpolates persisted facts.
 * `automaticAction` is always 'none' — these are advisory words only.
 */
export const OWNER_READINESS_BLOCKER_CATALOG = Object.freeze({
  'missing:build': Object.freeze({
    area: 'build',
    field: 'build',
    title: 'Build identity, artifact digest and signing evidence are missing',
    explanation: 'The owner readiness report requires the candidate build record (candidate id, source revision, artifact digest and signing state). The persisted v7.1 qualification state does not contain it, so the report shows the field as pending / unknown instead of inventing one.',
    nextSafeStep: 'When a real signed candidate exists, record its build facts server-side for the owner readiness report; this endpoint never builds, signs or invents a candidate.',
  }),
  'missing:provenance': Object.freeze({
    area: 'provenance',
    field: 'provenance',
    title: 'Release provenance summary is missing',
    explanation: 'The owner readiness report requires the release provenance summary (exact candidate match and verified test receipt). No such summary is persisted in the v7.1 qualification state, so it stays missing.',
    nextSafeStep: 'Record the provenance facts of an actual candidate server-side when they exist; this endpoint runs no release check and grants no provenance verdict.',
  }),
  'missing:tests': Object.freeze({
    area: 'tests',
    field: 'tests',
    title: 'Recorded test totals are missing',
    explanation: 'The owner readiness report needs recorded total, passed, failed and skipped counts. No test totals are persisted in the v7.1 qualification state; this endpoint runs no tests and measures nothing.',
    nextSafeStep: 'Record the totals of a real completed test run server-side when they exist; this endpoint does not run, rerun or count tests.',
  }),
  'missing:help.coverage': Object.freeze({
    area: 'help',
    field: 'help.coverage',
    title: 'Help coverage report is missing',
    explanation: 'The owner readiness report requires help coverage totals (screens and actions checked). The persisted v7.1 qualification state does not hold them.',
    nextSafeStep: 'Record a real help coverage report server-side when one is produced; this endpoint runs no coverage check and reads no help bundle.',
  }),
  'missing:help.search': Object.freeze({
    area: 'help',
    field: 'help.search',
    title: 'Help search benchmark is missing',
    explanation: 'The owner readiness report requires the help search benchmark (top-1/top-3 rates, critical hits and review state). It is not persisted in the v7.1 qualification state.',
    nextSafeStep: 'Record a real reviewed help search benchmark server-side when it exists; this endpoint runs no benchmark and claims no help review.',
  }),
  'missing:performance': Object.freeze({
    area: 'performance',
    field: 'performance',
    title: 'Performance evidence is missing',
    explanation: 'The owner readiness report requires a performance evidence verdict over measured contexts. No such measurement is persisted in the v7.1 qualification state.',
    nextSafeStep: 'Record a real completed performance evidence summary server-side when it exists; this endpoint measures nothing and sets no performance verdict.',
  }),
  'missing:scopeVerdicts': Object.freeze({
    area: 'scope',
    field: 'scopeVerdicts',
    title: 'Declared scope verdicts are missing',
    explanation: 'The owner readiness report requires explicit sandbox and general scope verdicts from the supplied evidence. No scope verdicts are persisted in the v7.1 qualification state, so the composite verdict stays NO-GO.',
    nextSafeStep: 'Record owner-reviewed scope verdicts server-side when the evidence exists; this endpoint never derives a scope verdict or approves a scope.',
  }),
  'missing:scope:sandbox': Object.freeze({
    area: 'scope',
    field: 'scope:sandbox',
    title: 'Sandbox scope verdict is missing',
    explanation: 'No sandbox scope verdict is present in the supplied evidence. The composer does not infer one; its absence blocks GO for the composite verdict.',
    nextSafeStep: 'Supply an owner-reviewed sandbox scope verdict server-side when the evidence exists; this endpoint never approves a scope.',
  }),
  'missing:scope:general': Object.freeze({
    area: 'scope',
    field: 'scope:general',
    title: 'General scope verdict is missing',
    explanation: 'No general scope verdict is present in the supplied evidence. The composer does not infer one; its absence blocks GO for the composite verdict.',
    nextSafeStep: 'Supply an owner-reviewed general scope verdict server-side when the evidence exists; this endpoint never approves a scope.',
  }),
  'scope_missing:sandbox': Object.freeze({
    area: 'scope',
    field: 'scope:sandbox',
    title: 'Sandbox scope is missing its verdict',
    explanation: 'The composer reports that the sandbox scope has no verdict from the supplied evidence, so the composite verdict is capped at NO-GO.',
    nextSafeStep: 'Provide an owner-reviewed sandbox scope verdict server-side when the evidence exists; this endpoint never approves a scope.',
  }),
  'scope_missing:general': Object.freeze({
    area: 'scope',
    field: 'scope:general',
    title: 'General scope is missing its verdict',
    explanation: 'The composer reports that the general scope has no verdict from the supplied evidence, so the composite verdict is capped at NO-GO.',
    nextSafeStep: 'Provide an owner-reviewed general scope verdict server-side when the evidence exists; this endpoint never approves a scope.',
  }),
  'missing:nextDecisions': Object.freeze({
    area: 'owner_decisions',
    field: 'nextDecisions',
    title: 'Owner next decisions are missing',
    explanation: 'The report requires the list of decisions that remain for the owner. The persisted v7.1 qualification state does not hold such free text, so nothing is invented.',
    nextSafeStep: 'Record the owner decisions explicitly in the handover when they are agreed; this endpoint never creates or approves a decision.',
  }),
  'missing:safeActions': Object.freeze({
    area: 'owner_decisions',
    field: 'safeActions',
    title: 'Safe actions list is missing',
    explanation: 'The report requires the list of safe actions the owner may take. The persisted v7.1 qualification state does not hold it.',
    nextSafeStep: 'Record the agreed safe actions explicitly in the handover; this endpoint executes and approves nothing.',
  }),
  'missing:prohibitedActions': Object.freeze({
    area: 'owner_decisions',
    field: 'prohibitedActions',
    title: 'Prohibited actions list is missing',
    explanation: 'The report requires the list of actions the owner must not take. The persisted v7.1 qualification state does not hold it.',
    nextSafeStep: 'Record the prohibited actions explicitly in the handover; this endpoint executes nothing and authorizes nothing.',
  }),
  'missing:ownerActions': Object.freeze({
    area: 'owner_decisions',
    field: 'ownerActions',
    title: 'Owner actions list is missing',
    explanation: 'The report requires the list of actions that remain for the owner. The persisted v7.1 qualification state does not hold it.',
    nextSafeStep: 'Record the remaining owner actions explicitly in the handover; this endpoint performs none of them.',
  }),
  'missing:rollback': Object.freeze({
    area: 'rollback',
    field: 'rollback',
    title: 'Rollback procedure is missing',
    explanation: 'The report requires a rollback procedure. No rollback steps are persisted in the v7.1 qualification state.',
    nextSafeStep: 'Record the verified rollback procedure in the handover; this endpoint performs no rollback, restore or recovery action.',
  }),
  'missing:evidencePaths': Object.freeze({
    area: 'evidence',
    field: 'evidencePaths',
    title: 'Evidence index paths are missing',
    explanation: 'The report requires the repository-relative evidence index. The persisted v7.1 qualification state does not hold evidence paths.',
    nextSafeStep: 'Record real repository-relative evidence paths in the handover when they exist; this endpoint reads no files and opens no evidence.',
  }),
  'open_blocking_defects': Object.freeze({
    area: 'defects',
    field: null,
    title: 'Open critical or high severity qualification defects block GO',
    explanation: 'The persisted qualification state records at least one open critical or high severity defect. The owner readiness composer caps the verdict at NO-GO until those defects are resolved. No defect title, detail or resolution note is copied here.',
    nextSafeStep: 'Review and resolve the recorded defects through the existing owner-only qualification defect route (POST /api/v1/v7/qualification/defects/resolve); this endpoint only reports the blocker and resolves nothing.',
  }),
});

const UNCLASSIFIED_TITLE = 'Other fixed owner-readiness blocker';
const UNCLASSIFIED_EXPLANATION = 'The composed owner readiness report emits an additional fixed blocker code that this diagnostic catalogue does not describe. Only the fixed code is copied; no raw report message, database text or user text is reproduced.';
const UNCLASSIFIED_NEXT_STEP = 'Review the owner-only GET /api/v1/v7/qualification/evidence summary for this blocker code; this endpoint changes nothing.';

/** Fixed, content-free limits returned with every successful report. */
export const OWNER_READINESS_DIAGNOSTICS_LIMITATIONS = Object.freeze([
  'Read-only advisory projection of the verified persisted v7.1 qualification state via the existing owner qualification evidence reader: it writes nothing, executes nothing and triggers no qualification, defect, review or other action.',
  'It adds no owner readiness facts: only the existing composer summary (verdict, counts, fixed blocker and missing codes, qualification days and defect counts) is re-projected; no defect title, detail, resolution note, run id or free text is copied.',
  'Each blocker explanation and next safe step is fixed catalogue text keyed by a fixed composer blocker code; an unknown blocker code keeps only the safe code and a generic advisory entry. automaticAction is none everywhere.',
  'The persisted v7.1 qualification state holds only elapsed qualification days and defect severity/status. Build, provenance, test totals, help coverage/search, performance, scope verdicts, decisions, actions, rollback and evidence paths remain missing, so the composed verdict stays NO-GO; nothing is invented.',
  'Blocker counts are exact; blockerDiagnostics is capped by limit while counters stay exact and truncated/truncatedLists say when the list was cut. recommendedOwnerActions is derived only from the returned diagnostics.',
  'This is not a pass verdict, qualification, review, approval or release GO. The existing owner-only GET /api/v1/v7/qualification/evidence remains the authoritative full evidence surface; no Kiorly access is authorized.',
  'The existing owner-only GET /api/v1/v7/power-recovery/readiness remains the separate authoritative power-recovery surface; this route never probes hardware, power, battery or network and never performs a power action.',
]);

const SAFE_CODE_RE = /^[A-Za-z0-9_.:@-]{1,160}$/;
const STATUSES = Object.freeze(['not_run', 'blocked', 'pass']);
const VERDICTS = Object.freeze(['NO-GO', 'LIMITED', 'GO']);
const DEFECT_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeCode = (value) => (typeof value === 'string' && SAFE_CODE_RE.test(value) ? value : null);
const nonNegInt = (value, fallback = 0) => (Number.isInteger(value) && value >= 0 ? value : fallback);
const finiteOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function isoOrNull(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function safeCodeList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  for (const item of value) {
    const code = safeCode(item);
    if (code !== null) seen.add(code);
  }
  return [...seen];
}

function normalizedVerdict(value) {
  return typeof value === 'string' && VERDICTS.includes(value) ? value : null;
}

function normalizeDefectCounts(value) {
  const source = isRecord(value) ? value : {};
  const out = {};
  for (const severity of DEFECT_SEVERITIES) out[severity] = nonNegInt(source[severity], 0);
  return out;
}

function normalizeDefects(value) {
  if (!isRecord(value)) return null;
  return {
    present: value.present === true,
    source: safeCode(value.source),
    recordsReported: nonNegInt(value.recordsReported, 0),
    open: normalizeDefectCounts(value.open),
    closed: normalizeDefectCounts(value.closed),
    unknownSeverity: nonNegInt(value.unknownSeverity, 0),
    unknownStatus: nonNegInt(value.unknownStatus, 0),
    complete: value.complete === true,
  };
}

function normalizeQualification(value) {
  if (!isRecord(value)) return null;
  return {
    present: value.present === true,
    elapsedDays: finiteOrNull(value.elapsedDays),
    requiredDays: finiteOrNull(value.requiredDays),
    met: value.met === true,
  };
}

/**
 * Parse the optional `?limit=` value (a single URLSearchParams value).
 * Returns null for every malformed or out-of-range value; an absent value
 * uses the default.
 */
export function parseOwnerReadinessDiagnosticsLimit(raw) {
  if (raw === undefined) return OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT) return null;
  return value;
}

function assertLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT) {
    throw new RangeError(`limit must be an integer from 1 to ${OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT}`);
  }
}

/**
 * Strict query validation. Only one `limit` parameter is accepted; any other
 * key, a duplicated key or a malformed value is rejected with a fixed code.
 */
export function parseOwnerReadinessDiagnosticsQuery(searchParams) {
  if (!searchParams || typeof searchParams.keys !== 'function' || typeof searchParams.getAll !== 'function') {
    return { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery };
  }
  const keys = [...searchParams.keys()];
  if (keys.some((key) => key !== 'limit')) {
    return { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery };
  }
  const limitValues = searchParams.getAll('limit');
  if (limitValues.length > 1) {
    return { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery };
  }
  const limit = parseOwnerReadinessDiagnosticsLimit(limitValues.length === 1 ? limitValues[0] : undefined);
  if (limit === null) return { ok: false, code: OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidLimit };
  return { ok: true, limit };
}

/**
 * Build the bounded, fixed-code advisory projection from the existing owner
 * qualification evidence bundle. Pure: every output object is fresh and no
 * input object is mutated.
 *
 * `evidence.ownerReadiness` is the compact, content-free summary produced by
 * the existing evidence reader. Only fixed ASCII codes and non-negative
 * integer/boolean fields are read; every free-text field is ignored.
 */
export function buildOwnerReadinessDiagnostics({ evidence, now, limit = OWNER_READINESS_DIAGNOSTICS_DEFAULT_LIMIT } = {}) {
  if (!Number.isFinite(now) || now < 0) {
    throw new TypeError('now must be a finite non-negative epoch-ms timestamp');
  }
  assertLimit(limit);
  if (!isRecord(evidence) || !isRecord(evidence.ownerReadiness)) {
    throw new TypeError('evidence.ownerReadiness must be the owner qualification evidence summary');
  }
  const owner = evidence.ownerReadiness;
  const source = isRecord(owner.source) ? owner.source : {};
  const ownerStatus = STATUSES.includes(owner.status) ? owner.status : 'blocked';
  const verdict = normalizedVerdict(owner.verdict);

  const rawReport = isRecord(owner.report) ? owner.report : null;
  const reportVerified = rawReport !== null && rawReport.reportVerified === true;
  const blockerCodes = reportVerified ? safeCodeList(rawReport.blockerCodes) : [];
  const blockerCount = reportVerified ? nonNegInt(rawReport.blockerCount, blockerCodes.length) : 0;

  const report = rawReport === null ? null : {
    reportId: safeCode(rawReport.reportId),
    asOf: isoOrNull(rawReport.asOf),
    verdict: normalizedVerdict(rawReport.verdict),
    status: safeCode(rawReport.reportStatus),
    reportVerified,
    blockerCount,
    blockerCodes,
    missingCount: reportVerified ? nonNegInt(rawReport.missingCount, 0) : 0,
    missing: reportVerified ? safeCodeList(rawReport.missing) : [],
    issueCount: reportVerified ? nonNegInt(rawReport.issueCount, 0) : 0,
    limitationCount: reportVerified ? nonNegInt(rawReport.limitationCount, 0) : 0,
    qualification: normalizeQualification(rawReport.qualification),
    defects: normalizeDefects(rawReport.defects),
  };

  const allDiagnostics = blockerCodes.map((code) => {
    const entry = OWNER_READINESS_BLOCKER_CATALOG[code];
    if (!entry) {
      return {
        code,
        area: 'other',
        field: null,
        title: UNCLASSIFIED_TITLE,
        explanation: UNCLASSIFIED_EXPLANATION,
        nextSafeStep: UNCLASSIFIED_NEXT_STEP,
        automaticAction: 'none',
      };
    }
    return {
      code,
      area: entry.area,
      field: entry.field,
      title: entry.title,
      explanation: entry.explanation,
      nextSafeStep: entry.nextSafeStep,
      automaticAction: 'none',
    };
  });

  const blockerDiagnostics = allDiagnostics.slice(0, limit);
  const truncated = blockerDiagnostics.length < allDiagnostics.length;

  const seenActions = new Set();
  const recommendedOwnerActions = [];
  for (const diagnostic of blockerDiagnostics) {
    if (seenActions.has(diagnostic.nextSafeStep)) continue;
    seenActions.add(diagnostic.nextSafeStep);
    recommendedOwnerActions.push({
      code: diagnostic.code,
      area: diagnostic.area,
      text: diagnostic.nextSafeStep,
      automatic: false,
    });
  }

  return {
    schema: OWNER_READINESS_DIAGNOSTICS_SCHEMA,
    version: OWNER_READINESS_DIAGNOSTICS_VERSION,
    route: { method: OWNER_READINESS_DIAGNOSTICS_METHOD, path: OWNER_READINESS_DIAGNOSTICS_PATH },
    readOnly: true,
    advisoryOnly: true,
    actionsAvailable: false,
    automaticActions: [],
    asOf: new Date(now).toISOString(),
    nowMs: now,
    limits: {
      limit,
      maxLimit: OWNER_READINESS_DIAGNOSTICS_MAX_LIMIT,
      blockerCount,
      returnedBlockerCount: blockerDiagnostics.length,
      truncated,
      truncatedLists: truncated ? ['blockerDiagnostics'] : [],
    },
    state: {
      wired: owner.wired === true,
      status: ownerStatus,
      statusReasons: safeCodeList(owner.statusReasons),
      verdict,
      reportVerified,
      statePresent: source.statePresent === true,
      planCount: nonNegInt(source.planCount, 0),
      qualificationDays: finiteOrNull(owner.qualificationDays),
      defectRecordCount: nonNegInt(owner.defectRecordCount, 0),
      corruptionReason: safeCode(owner.corruptionReason),
      stateKey: safeCode(source.key),
      stateSchema: safeCode(source.schema),
    },
    verdict,
    report,
    blockerDiagnostics,
    recommendedOwnerActions,
    limitations: OWNER_READINESS_DIAGNOSTICS_LIMITATIONS,
  };
}

/**
 * Register the owner-only, GET-only owner-readiness diagnostics route.
 *
 * The central auth gate already answers 401 for signed-out callers and 403
 * for a signed-in non-owner on /api/v1/v7/* paths that fall through to its
 * instance-owner branch; this module adds no auth bypass and reads no
 * caller-supplied actor/owner/tenant/clock. No other HTTP method is
 * registered, so the router answers 404 for every non-GET HTTP method.
 */
export function registerV7OwnerReadinessDiagnosticsRoute(app, {
  db,
  now = () => Date.now(),
} = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('db is required');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  const readEvidence = createV7QualificationEvidenceReader({ db, now });

  app.get(OWNER_READINESS_DIAGNOSTICS_PATH, (c) => {
    c.header('cache-control', 'no-store');
    const fail = (status, code) => c.json({ error: QUERY_ERROR_MESSAGES[code], code }, status);
    try {
      let searchParams;
      try { searchParams = new URL(c.req.url).searchParams; } catch { return fail(400, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.invalidQuery); }
      const parsed = parseOwnerReadinessDiagnosticsQuery(searchParams);
      if (!parsed.ok) return fail(400, parsed.code);

      let evidence;
      try { evidence = readEvidence(); } catch { return fail(500, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.unavailable); }
      if (!isRecord(evidence)) return fail(500, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.unavailable);
      const nowMs = isoOrNull(evidence.evaluatedAt) === null ? NaN : Date.parse(evidence.evaluatedAt);
      if (!Number.isFinite(nowMs) || nowMs < 0) return fail(500, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.unavailable);

      return c.json(buildOwnerReadinessDiagnostics({ evidence, now: nowMs, limit: parsed.limit }));
    } catch {
      return fail(500, OWNER_READINESS_DIAGNOSTICS_ERROR_CODES.unavailable);
    }
  });
}
