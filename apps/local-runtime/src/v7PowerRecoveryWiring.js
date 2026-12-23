// V10 POWER-RECOVERY — owner-only READ-ONLY HTTP wiring (PWR-01/03/05/09).
//
// This module is the thin, deliberately inert transport around the pure
// `packages/shall-product/src/powerRecovery.js` model:
//   GET /api/v1/v7/power-recovery/readiness   (owner session only, GET only)
//
// Hard boundaries:
//   * READ-ONLY. There is no POST/execute route, no wake / AC / lock / sleep /
//     restart / shutdown action, no scheduler and no persistence. The handler
//     only evaluates and returns data.
//   * FACTS ARE SERVER-OWNED. The only input is the trusted createApp option
//     `powerRecoveryInput` (absent by default => evaluatePowerReadiness({})
//     returns the honest all-untested report and derivePowerState({}) returns
//     unreachable/no_fresh_evidence). Request query strings, headers, params
//     and bodies are never read. `readReport()` takes zero arguments.
//   * NO PROBES. This module imports no OS, network, device or battery helper
//     and starts no process. `probesPerformed` stays false; the pure model's
//     `syntheticOnly: true` is preserved. Evaluated facts are only what the
//     trusted server caller injected.
//   * OWNER-ONLY. The central app auth gate already answers 401 for a signed-out
//     caller and 403 for a signed-in non-owner; the handler re-validates the
//     verified session context and requires isOwner(authContext) === true.
//   * SYSTEM CLOCK ONLY. `now` comes from the server (createApp v7Now); no
//     request field can move the clock.
//   * NO HELP/QUALIFICATION/RESTORE/ACCOUNT RICH/TREE changes: this file only
//     reports what the pure model computed.
//
// PWR-01 readiness, PWR-03 checks, PWR-05 power states + relay, PWR-09 matrix.

import {
  buildPowerRecoveryMatrix,
  derivePowerState,
  evaluatePowerReadiness,
  normalizePowerRecoveryEvidence,
  POWER_RECOVERY_LIMITS,
  POWER_RECOVERY_MATRIX_SCHEMA,
  POWER_RECOVERY_MODELS,
  POWER_RECOVERY_READINESS_SCHEMA,
  POWER_RECOVERY_STATES,
  POWER_RECOVERY_STATE_SCHEMA,
  POWER_RECOVERY_VERSION,
} from '../../../packages/shall-product/src/powerRecovery.js';

export const POWER_RECOVERY_ROUTE_PATH = '/api/v1/v7/power-recovery/readiness';
export const POWER_RECOVERY_ROUTE_SCHEMA = 'shall.powerRecoveryWiring.route.v1';
export const POWER_RECOVERY_ROUTE_VERSION = 1;
export const POWER_RECOVERY_ROUTE_METHOD = 'GET';

export const POWER_RECOVERY_ROUTE_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  notOwner: 'authz/route-not-wired',
  methodNotAllowed: 'powerRecoveryRoute/method_not_allowed',
  invalidConfiguration: 'powerRecoveryRoute/invalid_configuration',
  invalidReaderResult: 'powerRecoveryRoute/invalid_reader_result',
  internalError: 'powerRecoveryRoute/internal_error',
});

/**
 * Fixed, content-free limits returned with every successful report. None of
 * these strings contains a path, an id, a date or an injected fact.
 */
export const POWER_RECOVERY_ROUTE_LIMITATIONS = Object.freeze([
  'Read-only: this route evaluates server-injected facts only. It never probes the OS, network, devices, battery, relay or hardware, and never spawns a process.',
  'No power action is exposed in this slice: there is no wake, AC restore, keep-awake, lock, sleep, restart or shutdown endpoint or button.',
  'Request query strings, headers, params and bodies never supply facts. Only the server-owned createApp option powerRecoveryInput is evaluated; absent input stays untested.',
  'Synthetic or test fixtures never promote real hardware. Every model (including Intel MacBookPro16,1) stays untested until matching real hardware evidence is injected server-side.',
  'Power state is derived by the pure state evaluator from injected observations; without facts the state is unreachable with unknown confidence, never ready.',
  'Wake-on-LAN is not a cold boot; no step guarantees boot and no successful real power action is claimed.',
  'The per-model matrix is 5 models x 14 scenarios = 70 rows; missing timings and data-loss facts remain null.',
  'The report is a live snapshot computed per request from trusted input; this route persists nothing.',
]);

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const EMPTY_HEADERS = Object.freeze({});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

function result(status, body, headers = EMPTY_HEADERS) {
  return { status, headers, body };
}

function errorResult(status, code, message, headers = EMPTY_HEADERS) {
  return result(status, { error: message, code }, { ...NO_STORE_HEADERS, ...headers });
}

function jsonClone(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Resolve the trusted server-owned input. There is no request path here:
 * `powerRecoveryInput` is whatever createApp was given (undefined/null by
 * default), or optionally a synchronous zero-argument factory returning it.
 * Non-object values are rejected (configuration error), never coerced.
 */
export function resolvePowerRecoveryInput(powerRecoveryInput) {
  if (powerRecoveryInput === undefined || powerRecoveryInput === null) {
    return { input: {}, provided: false };
  }
  const value = typeof powerRecoveryInput === 'function' ? powerRecoveryInput() : powerRecoveryInput;
  if (value === undefined || value === null) return { input: {}, provided: false };
  if (!isRecord(value) || typeof value.then === 'function') {
    const error = new TypeError('powerRecoveryInput must be a plain object or a synchronous zero-argument factory');
    error.code = 'powerRecoveryRoute/invalid_input';
    throw error;
  }
  return { input: value, provided: true };
}

/**
 * Build the complete read-only report bundle from the trusted input and the
 * server clock. Pure: every output object is fresh; the input is not mutated.
 *
 * `powerRecoveryInput` shape (all optional, all server-injected):
 *   { modelId, facts, evidence, observation }
 *     modelId/facts/evidence -> evaluatePowerReadiness
 *     evidence               -> buildPowerRecoveryMatrix (rows need caseId)
 *     observation            -> derivePowerState
 * `evidence` may be an array or one evidence object: both evaluators use the
 * same pure normalizer, so readiness and the matrix always see the same list.
 */
export function buildPowerRecoveryReport({ powerRecoveryInput = null, now } = {}) {
  if (!isFiniteNumber(now)) {
    const error = new TypeError('the server clock must supply a finite epoch-ms timestamp');
    error.code = 'powerRecoveryRoute/invalid_clock';
    throw error;
  }
  const resolved = resolvePowerRecoveryInput(powerRecoveryInput);
  const input = resolved.input;
  const evidence = normalizePowerRecoveryEvidence(input.evidence);
  const readiness = evaluatePowerReadiness(input, { now, language: 'en' });
  const powerState = derivePowerState(isRecord(input.observation) ? input.observation : {}, { now });
  const matrix = buildPowerRecoveryMatrix({ evidence });
  const matrixSummaryByModel = new Map(matrix.models.map((summary) => [summary.modelId, summary]));
  const models = POWER_RECOVERY_MODELS.map((model) => {
    const summary = matrixSummaryByModel.get(model.id) ?? null;
    return {
      id: model.id,
      label: model.label,
      platform: model.platform,
      architecture: model.architecture,
      modelIdentifier: model.modelIdentifier,
      role: model.role,
      buildRequirement: model.buildRequirement,
      testRequirement: model.testRequirement,
      startupBehaviorIsolation: model.startupBehaviorIsolation,
      inheritsAppleSiliconStartupBehavior: model.inheritsAppleSiliconStartupBehavior === true,
      status: summary ? summary.status : 'untested',
      supported: summary ? summary.supported : 0,
      unsupported: summary ? summary.unsupported : 0,
      untested: summary ? summary.untested : 0,
      total: summary ? summary.total : 0,
    };
  });
  return {
    schema: POWER_RECOVERY_ROUTE_SCHEMA,
    version: POWER_RECOVERY_ROUTE_VERSION,
    readOnly: true,
    actionsAvailable: false,
    syntheticOnly: true,
    probesPerformed: false,
    asOf: readiness.asOf,
    provenance: {
      source: resolved.provided ? 'server_injected' : 'absent_default',
      provided: resolved.provided,
      requestDerived: false,
      probesPerformed: false,
    },
    verdict: readiness.verdict,
    readiness,
    powerState,
    power: readiness.power,
    relay: readiness.relay,
    matrix,
    models,
    states: POWER_RECOVERY_STATES,
    limits: POWER_RECOVERY_LIMITS,
    limitations: POWER_RECOVERY_ROUTE_LIMITATIONS,
  };
}

/**
 * Validate the server-derived session context injected by the app auth gate.
 * Returns a content-free actor on success, or a structured 401 result.
 */
function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return { error: errorResult(401, POWER_RECOVERY_ROUTE_ERROR_CODES.authRequired, 'not signed in') };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return { error: errorResult(401, POWER_RECOVERY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)
    || (principal.status !== undefined && principal.status !== 'active')) {
    return { error: errorResult(401, POWER_RECOVERY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return { error: errorResult(401, POWER_RECOVERY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return { error: errorResult(401, POWER_RECOVERY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context') };
  }
  return {
    actor: Object.freeze({
      source: 'verified_session',
      userId: principal.userId,
      accountId: principal.accountId,
    }),
  };
}

/** Reject an injected reader that did not return a well-formed read-only bundle. */
function isValidReport(report) {
  if (!isRecord(report)) return false;
  if (report.schema !== POWER_RECOVERY_ROUTE_SCHEMA || report.version !== POWER_RECOVERY_ROUTE_VERSION) return false;
  if (report.readOnly !== true || report.actionsAvailable !== false) return false;
  if (report.syntheticOnly !== true || report.probesPerformed !== false) return false;
  const readiness = report.readiness;
  if (!isRecord(readiness) || readiness.schema !== POWER_RECOVERY_READINESS_SCHEMA
    || readiness.version !== POWER_RECOVERY_VERSION) return false;
  if (typeof readiness.verdict !== 'string' || !Array.isArray(readiness.checks)
    || !Array.isArray(readiness.capabilities)) return false;
  const powerState = report.powerState;
  if (!isRecord(powerState) || powerState.schema !== POWER_RECOVERY_STATE_SCHEMA
    || typeof powerState.state !== 'string') return false;
  const matrix = report.matrix;
  if (!isRecord(matrix) || matrix.schema !== POWER_RECOVERY_MATRIX_SCHEMA
    || !Array.isArray(matrix.rows) || !Array.isArray(matrix.models)) return false;
  if (!Array.isArray(report.models) || !Array.isArray(report.states)) return false;
  if (!isRecord(report.limits) || !Array.isArray(report.limitations)) return false;
  if (!isRecord(report.provenance) || typeof report.provenance.source !== 'string') return false;
  return true;
}

/**
 * Framework-free handler for GET /api/v1/v7/power-recovery/readiness.
 *
 * deps.readReport(): report bundle. Called with ZERO arguments on each allowed
 *   GET so no request field can select facts, a clock, a path or an owner.
 * deps.isOwner(authContext): the app's authIsInstanceOwner predicate.
 *
 * The returned handler accepts only { method, authContext } from its caller and
 * returns { status, headers, body }. Everything else is ignored.
 */
export function createPowerRecoveryRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('power recovery route dependencies must be an object');
  const { readReport, isOwner } = deps;
  if (typeof readReport !== 'function') throw new TypeError('readReport must be a function');
  if (typeof isOwner !== 'function') throw new TypeError('isOwner must be a function');

  return async function handlePowerRecoveryRequest(request = {}) {
    try {
      const requestRecord = isRecord(request) ? request : {};
      const auth = validateSessionContext(requestRecord.authContext);
      if (auth.error) return auth.error;

      let owner = false;
      try {
        owner = (await isOwner(requestRecord.authContext)) === true;
      } catch {
        return errorResult(500, POWER_RECOVERY_ROUTE_ERROR_CODES.internalError, 'power recovery route failed');
      }
      if (!owner) {
        return errorResult(403, POWER_RECOVERY_ROUTE_ERROR_CODES.notOwner,
          'power recovery is restricted to the instance owner');
      }

      if (requestRecord.method !== POWER_RECOVERY_ROUTE_METHOD) {
        return errorResult(405, POWER_RECOVERY_ROUTE_ERROR_CODES.methodNotAllowed,
          'method not allowed; use GET', { allow: POWER_RECOVERY_ROUTE_METHOD });
      }

      let report;
      try {
        report = await readReport();
      } catch (error) {
        const code = isRecord(error) || error instanceof Error ? error.code : undefined;
        if (code === 'powerRecoveryRoute/invalid_input'
          || code === 'powerRecoveryRoute/invalid_clock'
          || (typeof code === 'string' && code.startsWith('powerRecovery/'))) {
          return errorResult(500, POWER_RECOVERY_ROUTE_ERROR_CODES.invalidConfiguration,
            'power recovery route is misconfigured');
        }
        return errorResult(500, POWER_RECOVERY_ROUTE_ERROR_CODES.internalError, 'power recovery route failed');
      }
      if (!isValidReport(report)) {
        return errorResult(500, POWER_RECOVERY_ROUTE_ERROR_CODES.invalidReaderResult,
          'power recovery reader returned an invalid result');
      }

      const body = jsonClone({
        ...report,
        route: {
          method: POWER_RECOVERY_ROUTE_METHOD,
          path: POWER_RECOVERY_ROUTE_PATH,
        },
        actor: auth.actor,
      });
      if (body === null) {
        return errorResult(500, POWER_RECOVERY_ROUTE_ERROR_CODES.invalidReaderResult,
          'power recovery reader returned an invalid result');
      }
      return result(200, body, NO_STORE_HEADERS);
    } catch {
      return errorResult(500, POWER_RECOVERY_ROUTE_ERROR_CODES.internalError, 'power recovery route failed');
    }
  };
}

/**
 * Thin Hono adapter. Registers `all` (not only get) so an authenticated owner's
 * non-GET reaches the explicit 405 + Allow: GET; signed-out callers (401) and
 * signed-in non-owners (403) are rejected by the central auth gate first. The
 * handler re-checks the same isOwner predicate for defence in depth.
 */
export function registerV7PowerRecoveryRoute(app, { powerRecoveryInput = null, now, isOwner } = {}) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerV7PowerRecoveryRoute requires an app with all(path, handler)');
  }
  const readReport = () => buildPowerRecoveryReport({
    powerRecoveryInput,
    now: typeof now === 'function' ? now() : now,
  });
  const handler = createPowerRecoveryRouteHandler({ readReport, isOwner });
  app.all(POWER_RECOVERY_ROUTE_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}
