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
//
// SW-443 fail-closed hardening (SW-435 F1/F2):
//   - the HTTP handler requires an OBSERVABLE runtime root: the adapter must
//     have read package.json's version and scripts/shall.mjs's VERSION under
//     it. A nonexistent, empty, non-directory or unobservable root answers the
//     same content-free 503 as any other unusable dependency (never a 200
//     Unknown with vacuous per-check Verified rows);
//   - an observation source that throws (health, databaseReadiness,
//     readinessLatest, or a property getter) propagates to that 503 instead of
//     being swallowed into a missing observation.
import {
  collectReleaseProvenanceObservations,
  evaluateReleaseProvenanceFromObservations,
} from './releaseProvenanceAdapter.js';
import {
  RELEASE_EVIDENCE_GATE_CODES,
  evaluateReleaseEvidenceGatePrecondition,
} from './evidenceGateReleasePrecondition.js';

export const RELEASE_PROVENANCE_ROUTE_PATH = '/api/v1/v7/release/provenance';
export const RELEASE_EVIDENCE_GATE_POLICY_ENV = 'SHALL_V7_RELEASE_EVIDENCE_GATE_MODE';
export const RELEASE_EVIDENCE_GATE_POLICIES = Object.freeze(['governed', 'compat']);
export const RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA = 'shall.releaseEvidenceGate.v1';
export const RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA_UNAVAILABLE = 'release/evidence-gate-source-unavailable';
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

/**
 * IMM-02 release evidence-gate policy (governed by DEFAULT, explicit legacy
 * compat opt-out via option / SHALL_V7_RELEASE_EVIDENCE_GATE_MODE=compat).
 * Governed re-evaluates the persisted goal evidenceGate bundles at this
 * request's server clock and binds them to the running build/source digest
 * BEFORE any release verdict is reported. Compat keeps the pre-IMM-02
 * read-only provenance behaviour for legacy callers/tests only.
 */
export function resolveReleaseEvidenceGatePolicy(explicit, env = process.env) {
  const raw = explicit === undefined || explicit === null || explicit === ''
    ? env?.[RELEASE_EVIDENCE_GATE_POLICY_ENV] : explicit;
  if (raw === undefined || raw === null || raw === '') return 'governed';
  const value = String(raw).trim().toLowerCase();
  if (!RELEASE_EVIDENCE_GATE_POLICIES.includes(value)) {
    throw new TypeError('releaseEvidenceGateMode must be governed or compat');
  }
  return value;
}

/**
 * The running build/source digest the release precondition is bound to:
 * `sha256:<artifactSha256>` when the trusted runtime build-info record
 * carries an artifact hash, else `commit:<commit>` when it carries a full
 * 40-hex commit. No trusted build-info -> null (governed fails closed).
 * It is a server-derived observation, never a request value.
 */
export function releaseEvidenceSourceDigest(observations) {
  if (!isRecord(observations)) return null;
  const build = isRecord(observations.runtimeBuildInfo)
    ? observations.runtimeBuildInfo
    : (isRecord(observations.build) ? observations.build : null);
  if (build === null) return null;
  const artifact = text(build.artifactSha256);
  if (artifact !== null && /^[0-9a-f]{64}$/i.test(artifact)) return `sha256:${artifact.toLowerCase()}`;
  const commit = text(build.commit);
  if (commit !== null && /^[0-9a-f]{40}$/i.test(commit)) return `commit:${commit.toLowerCase()}`;
  return null;
}

function releaseEvidenceGateView(result, { expectedSourceDigest, nowIso }) {
  const allowed = result?.allowed === true;
  const blockers = Array.isArray(result?.blockers) ? result.blockers : [];
  return {
    schema: RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA,
    policy: 'governed',
    allowed,
    // The evidence gate precondition alone never makes a release ready; the
    // independent provenance evaluation (signing/receipt/identity) still rules.
    releaseReady: false,
    verdict: allowed ? 'pass' : 'blocked',
    code: allowed ? null : (typeof result?.code === 'string' ? result.code : RELEASE_EVIDENCE_GATE_CODES.blocked),
    reason: allowed ? null : 'release evidence gate is not satisfied',
    expectedSourceDigest: expectedSourceDigest ?? null,
    evaluatedAt: nowIso,
    ...(allowed
      ? { passingGoalIds: Array.isArray(result?.passingGoalIds) ? result.passingGoalIds.slice(0, 32) : [] }
      : {
        blockerCodes: [...new Set(blockers.map((blocker) => blocker?.code).filter((code) => typeof code === 'string'))].slice(0, 50),
      }),
  };
}

/** Force the reported verdict to Blocked; never Verified/release-ready. */
function applyReleaseEvidenceGate(projected, gateView) {
  if (gateView.allowed === true) return { ...projected, evidenceGate: gateView };
  const report = isRecord(projected?.report) ? projected.report : {};
  return {
    ...projected,
    status: 'Blocked',
    verified: false,
    report: { ...report, status: 'Blocked', verified: false },
    evidenceGate: gateView,
  };
}

// Observation sources are read directly: a throw from health,
// databaseReadiness, readinessLatest or a property getter must reach the
// handler's content-free 503 instead of silently becoming a missing fact.
function readSource(source) {
  return typeof source === 'function' ? source() : source;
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
    // database.migrations is the applied schema_migrations.version list from
    // the real runtime read. Its length is the applied-row COUNT; its last
    // entry is the migration HEAD (e.g. 0069_v10_account_security with 68
    // rows applied because 0068 is unused). They are different facts.
    const migrationHead = text(database.migrations[database.migrations.length - 1]);
    checks.push({
      id: 'database',
      details: {
        migrations: database.migrations.length,
        ...(migrationHead !== null ? { migrationHead } : {}),
        ready: database.ready === true,
      },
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

// Whitelisted evidence that a server-owned build-info was actually observed.
// Values only: no runtime root, no path, no raw record object and no signing
// claim (signing stays Unknown without observed signing evidence). Null when
// no real build-info exists so the response never fabricates a default.
function projectObservedBuild(observations) {
  const build = isRecord(observations?.runtimeBuildInfo) ? observations.runtimeBuildInfo : null;
  if (build === null) return null;
  const out = { observed: true, source: text(build.source) };
  for (const field of ['version', 'build', 'commit', 'channel', 'artifactSha256',
    'packageManifestSha256', 'buildTime', 'appName', 'bundleId', 'profileName']) {
    const value = text(build[field]);
    if (value !== null) out[field] = value;
  }
  if (Number.isInteger(build.port)) out.port = build.port;
  if (typeof build.sourceTrackedDirty === 'boolean') out.sourceTrackedDirty = build.sourceTrackedDirty;
  if (isRecord(build.packageManifest)) {
    const claims = {};
    if (Number.isInteger(build.packageManifest.schema)) claims.schema = build.packageManifest.schema;
    for (const field of ['version', 'build', 'channel', 'bundleId', 'profileName']) {
      const value = text(build.packageManifest[field]);
      if (value !== null) claims[field] = value;
    }
    if (Number.isInteger(build.packageManifest.port)) claims.port = build.packageManifest.port;
    if (Object.keys(claims).length > 0) out.packageManifest = claims;
  }
  return out;
}

// Deliberately drops every free-form `evidence` block (it can carry placement
// paths and raw candidate summaries) and the raw evaluator input/observations.
function projectEvaluation(evaluation, observations) {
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
    observedBuild: projectObservedBuild(observations),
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
 *   runtimeBuildInfo?: trusted server-owned build-info record (createApp option; never a request value),
 * }
 *
 * Any error (bad clock, adapter/evaluator throw, or a throwing observation
 * source) propagates to the handler, which answers a content-free 503 instead
 * of a guessed status.
 *
 * Direct helper callers keep the pure projection contract: this function does
 * not itself require the root to be observable. The HTTP handler (the only
 * production caller) passes `requireObservableRoot` and answers 503 when the
 * adapter could not read a runtime version from the root.
 */
export function buildReleaseProvenanceResponse(deps = {}) {
  return buildReleaseProvenanceResponseInternal(deps, false);
}

function buildReleaseProvenanceResponseInternal(deps, requireObservableRoot) {
  if (!isRecord(deps)) throw new TypeError('release provenance dependencies must be an object');
  const nowIso = clockIso(deps.now);
  const runtimeRoot = typeof deps.runtimeRoot === 'string' && deps.runtimeRoot.trim()
    ? deps.runtimeRoot.trim() : null;
  if (runtimeRoot === null) throw new TypeError('release provenance requires a server-derived runtimeRoot');

  const health = healthObservation(readSource(deps.health), nowIso);
  const diagnostics = diagnosticsObservation({
    nowIso,
    database: readSource(deps.databaseReadiness),
    runtimeVersion: deps.runtimeVersion,
    packageVersion: deps.packageVersion,
  });
  const latest = readSource(deps.readinessLatest);
  const readiness = isRecord(latest) ? { readiness: latest } : null;

  const observations = collectReleaseProvenanceObservations({
    now: nowIso,
    runtimeRoot,
    ...(deps.runtimeBuildInfo !== undefined ? { runtimeBuildInfo: deps.runtimeBuildInfo } : {}),
    ...(health !== null ? { health } : {}),
    ...(diagnostics !== null ? { diagnostics } : {}),
    ...(readiness !== null ? { readiness } : {}),
  });
  return finishReleaseProvenanceResponse(observations, nowIso, requireObservableRoot, {
    db: deps.db ?? null,
    evidenceGatePolicy: deps.releaseEvidenceGateMode,
  });
}

// A root the adapter could not observe is not a source checkout: with no
// package.json version and no scripts/shall.mjs VERSION the response would be
// a 200 Unknown (and four vacuously Verified sub-checks in a minimal-deps
// composition). The HTTP route refuses it with the same content-free 503.
function assertObservableRuntimeRoot(observations) {
  const runtime = isRecord(observations) && isRecord(observations.runtime)
    ? observations.runtime : null;
  const observable = runtime !== null
    && runtime.packageJsonPresent === true
    && typeof runtime.packageJsonVersion === 'string' && runtime.packageJsonVersion.length > 0
    && runtime.cliPresent === true
    && typeof runtime.cliVersion === 'string' && runtime.cliVersion.length > 0;
  if (!observable) throw new TypeError('release provenance runtime root is not observable');
}

function finishReleaseProvenanceResponse(observations, nowIso, requireObservableRoot, gateDeps = null) {
  if (requireObservableRoot) assertObservableRuntimeRoot(observations);
  const evaluation = evaluateReleaseProvenanceFromObservations(observations, { now: nowIso });
  const projected = projectEvaluation(evaluation, observations);
  // IMM-02 governed release evidence-gate precondition. Legacy callers with no
  // server db handle (pure helper use) keep the read-only projection contract;
  // the HTTP route registered by app.js always passes the canonical store.
  const gateDb = isRecord(gateDeps) ? gateDeps.db : null;
  if (!gateDb) return projected;
  const policy = resolveReleaseEvidenceGatePolicy(isRecord(gateDeps) ? gateDeps.evidenceGatePolicy : undefined);
  if (policy === 'compat') return projected;
  const expectedSourceDigest = releaseEvidenceSourceDigest(observations);
  // Fail closed when the running build has no usable source binding: a pass
  // bound to some other candidate can never satisfy THIS release.
  const gateResult = expectedSourceDigest === null
    ? {
      allowed: false, verdict: 'blocked', code: RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA_UNAVAILABLE,
      reason: 'the running build/source digest is unavailable',
      blockers: [{ code: RELEASE_EVIDENCE_GATE_ROUTE_SCHEMA_UNAVAILABLE, reason: 'the running build/source digest is unavailable' }],
      evaluated: [], corrupted: [],
    }
    : evaluateReleaseEvidenceGatePrecondition({ db: gateDb, now: Date.parse(nowIso), expectedSourceDigest });
  const gateView = releaseEvidenceGateView(gateResult, { expectedSourceDigest, nowIso });
  return applyReleaseEvidenceGate(projected, gateView);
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
      const body = buildReleaseProvenanceResponseInternal(deps, true);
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
