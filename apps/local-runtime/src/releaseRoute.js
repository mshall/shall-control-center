// V7.1 P0-10 / G1 (SW-428) — owner-only, read-only release provenance route.
//
// This module is composition only: it collects SERVER-derived observations
// (the running health identity, the applied database migration count, the
// last in-memory readiness snapshot and the source/runtime root) and hands
// them to releaseProvenanceAdapter.js, which maps and evaluates them with the
// pure releaseProvenance core.
//
// It never accepts a request-supplied path, clock, candidate, attestation,
// manifest, receipt or channel. It performs no network request, starts no
// child process, and writes no file (no check()/recheck() call: the readiness
// history wrapper records a new row for each of those). A missing observation
// stays missing — a source checkout is Unknown, never Verified.
import {
  collectReleaseProvenanceObservations,
  evaluateReleaseProvenanceFromObservations,
} from './releaseProvenanceAdapter.js';

export const RELEASE_PROVENANCE_ROUTE_PATH = '/api/v1/v7/release/provenance';
export const RELEASE_PROVENANCE_ROUTE_SCHEMA = 'shall.releaseProvenanceRoute.v1';
export const RELEASE_PROVENANCE_ROUTE_VERSION = 1;
export const RELEASE_PROVENANCE_ROUTE_METHODS = Object.freeze(['GET', 'HEAD']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' && value.length > 0 ? value : null);

/** Accept only an explicit server clock: a Date or a zone-qualified ISO string. */
function clockIso(value) {
  const raw = typeof value === 'function' ? value() : value;
  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) throw new TypeError('release provenance clock is invalid');
    return raw.toISOString();
  }
  if (typeof raw !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/i.test(raw.trim())) {
    throw new TypeError('release provenance clock must be a Date or zone-qualified ISO-8601 string');
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new TypeError('release provenance clock is invalid');
  return new Date(ms).toISOString();
}

function readSource(source) {
  try { return { ok: true, value: typeof source === 'function' ? source() : source }; }
  catch { return { ok: false, value: null }; }
}

// health is projected to the whitelist before it reaches the adapter: the
// runtime health identity carries a dataDir, which must never leave this
// process through a provenance response.
function healthObservation(raw, nowIso) {
  if (!isRecord(raw)) return null;
  const status = text(raw.status);
  const app = text(raw.app);
  const version = text(raw.version);
  if (status === null && app === null && version === null) return null;
  return {
    ...(status !== null ? { status } : {}),
    ...(app !== null ? { app } : {}),
    ...(version !== null ? { version } : {}),
    time: nowIso,
  };
}

// The adapter only reads capturedAt plus the runtime_version/database checks'
// details. Build that shape from real in-process reads: the applied migration
// rows (db.prepare(...).all() — read-only) and the runtime/package constants.
function diagnosticsObservation({ nowIso, database, runtimeVersion, packageVersion }) {
  const checks = [];
  const observedRuntime = text(runtimeVersion);
  const observedPackage = text(packageVersion);
  if (observedRuntime !== null || observedPackage !== null) {
    checks.push({
      id: 'runtime_version',
      details: {
        ...(observedRuntime !== null ? { observedRuntime } : {}),
        ...(observedPackage !== null ? { observedPackage } : {}),
      },
    });
  }
  if (isRecord(database) && Array.isArray(database.migrations)) {
    checks.push({
      id: 'database',
      details: { migrations: database.migrations.length, ready: database.ready === true },
    });
  }
  if (checks.length === 0) return null;
  return { capturedAt: nowIso, checks };
}

function projectCheck(check) {
  if (!isRecord(check)) return null;
  const remedy = isRecord(check.remedy)
    ? { code: text(check.remedy.code), message: text(check.remedy.message) }
    : null;
  const findings = Array.isArray(check.findings)
    ? check.findings.slice(0, 64).map((finding) => {
      if (!isRecord(finding)) return null;
      return {
        code: text(finding.code),
        status: text(finding.status),
        message: text(finding.message),
        ...(typeof finding.role === 'string' ? { role: finding.role } : {}),
        ...(Array.isArray(finding.fields)
          ? { fields: finding.fields.filter((field) => typeof field === 'string').slice(0, 32) }
          : {}),
      };
    }).filter(Boolean)
    : [];
  return {
    id: text(check.id),
    label: text(check.label),
    status: text(check.status),
    ok: check.ok === true,
    reasonCode: text(check.reasonCode),
    reason: text(check.reason),
    remedy,
    findings,
  };
}

// Deliberately drops every free-form `evidence` block (it can carry placement
// paths and raw candidate summaries) and the raw evaluator input/observations.
function projectEvaluation(evaluation) {
  const report = isRecord(evaluation?.report) ? evaluation.report : {};
  const checks = Array.isArray(report.checks) ? report.checks.map(projectCheck).filter(Boolean) : [];
  const remedies = Array.isArray(report.remedies)
    ? report.remedies.slice(0, 64).map((remedy) => ({
      checkId: text(remedy?.checkId),
      code: text(remedy?.code),
      message: text(remedy?.message),
    }))
    : [];
  const limitations = Array.isArray(evaluation?.limitations)
    ? evaluation.limitations.filter((entry) => typeof entry === 'string').slice(0, 64)
    : [];
  return {
    schema: RELEASE_PROVENANCE_ROUTE_SCHEMA,
    version: RELEASE_PROVENANCE_ROUTE_VERSION,
    readOnly: true,
    runtimeKind: evaluation?.runtimeKind ?? null,
    capturedAt: evaluation?.capturedAt ?? null,
    evaluatedAt: evaluation?.evaluatedAt ?? null,
    // Authoritative effective verdict (adapter contradictions cap the status).
    status: evaluation?.status ?? 'Unknown',
    verified: evaluation?.verified === true,
    contradictions: Array.isArray(evaluation?.contradictions) ? evaluation.contradictions : [],
    missing: isRecord(evaluation?.missing) ? evaluation.missing : { records: [], fields: {} },
    report: {
      schema: report.schema ?? null,
      version: report.version ?? null,
      evaluatedAt: report.evaluatedAt ?? null,
      status: report.status ?? null,
      verified: report.verified === true,
      exactCandidateMatch: report.exactCandidateMatch === true,
      testReceiptVerified: report.testReceiptVerified === true,
      checks,
      remedies,
    },
    limitations,
  };
}

/**
 * Build the response payload from server-derived dependencies only.
 *
 * deps: {
 *   now: () => zone-qualified ISO string (required),
 *   runtimeRoot: string (required; server-derived source/runtime root),
 *   health?: () => health body,                // dataDir is dropped here
 *   databaseReadiness?: () => { ready, migrations: [...] },
 *   readinessLatest?: () => readiness snapshot | null, // read-only in-memory latest()
 *   runtimeVersion?: string, packageVersion?: string,
 * }
 *
 * Any error (bad clock, adapter/evaluator throw) propagates to the handler,
 * which answers a content-free 503 instead of a guessed status.
 */
export function buildReleaseProvenanceResponse(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('release provenance dependencies must be an object');
  const nowIso = clockIso(deps.now);
  const runtimeRoot = typeof deps.runtimeRoot === 'string' && deps.runtimeRoot.trim()
    ? deps.runtimeRoot.trim() : null;
  if (runtimeRoot === null) throw new TypeError('release provenance requires a server-derived runtimeRoot');

  const health = healthObservation(readSource(deps.health).value, nowIso);
  const diagnostics = diagnosticsObservation({
    nowIso,
    database: readSource(deps.databaseReadiness).value,
    runtimeVersion: deps.runtimeVersion,
    packageVersion: deps.packageVersion,
  });
  const latest = readSource(deps.readinessLatest).value;
  const readiness = isRecord(latest) ? { readiness: latest } : null;

  const observations = collectReleaseProvenanceObservations({
    now: nowIso,
    runtimeRoot,
    ...(health !== null ? { health } : {}),
    ...(diagnostics !== null ? { diagnostics } : {}),
    ...(readiness !== null ? { readiness } : {}),
  });
  const evaluation = evaluateReleaseProvenanceFromObservations(observations, { now: nowIso });
  return projectEvaluation(evaluation);
}

/** Hono handler. Only GET/HEAD are read; every other method is a 405 no-op. */
export function createReleaseProvenanceRouteHandler(deps = {}) {
  return (c) => {
    const method = String(c.req.method ?? '').toUpperCase();
    c.header('cache-control', 'no-store');
    if (!RELEASE_PROVENANCE_ROUTE_METHODS.includes(method)) {
      c.header('allow', RELEASE_PROVENANCE_ROUTE_METHODS.join(', '));
      return c.json({
        error: 'method not allowed',
        code: 'release_provenance_route/method_not_allowed',
        readOnly: true,
      }, 405);
    }
    try {
      const body = buildReleaseProvenanceResponse(deps);
      if (method === 'HEAD') return c.body(null, 200);
      return c.json(body, 200);
    } catch {
      // Never echo the error message/stack: it could carry a filesystem path.
      return c.json({
        error: 'release provenance is unavailable',
        code: 'release_provenance_route/unavailable',
        readOnly: true,
      }, 503);
    }
  };
}

/** Register the single route (all methods reach the handler; only GET/HEAD read). */
export function registerReleaseProvenanceRoute(app, deps = {}) {
  if (!app || typeof app.all !== 'function' || typeof app.get !== 'function') {
    throw new TypeError('registerReleaseProvenanceRoute requires a Hono app');
  }
  app.all(RELEASE_PROVENANCE_ROUTE_PATH, createReleaseProvenanceRouteHandler(deps));
  return app;
}
