// V7.1 P1-08 / SW-429 — owner-only Context Quality HTTP handler.
//
// Pure/injected transport for the persisted ContextManager -> contextQuality
// adapter. This file is deliberately NOT wired into app.js yet: the Lead owns
// the app.js/auth-gate integration after review.
//
// Hard boundaries:
//   - read-only: the route calls an injected readQuality() with no arguments.
//     By construction it cannot select a workspace, owner, file or database
//     path from the request (query/body/header/params are never read).
//   - owner-only: the verified server authContext is required. Shape-invalid or
//     missing contexts are rejected, and an injected isOwner(authContext) must
//     return strictly true. The response actor is derived only from the
//     verified session principal.
//   - content-free: only the adapter report, provenance, route limitations and
//     pure correction route hints are copied into the response. Extra fields
//     on an injected reader's result are never echoed, and errors return
//     fixed messages/codes only (never raw exception text, paths or SQL).
//   - fail closed: every auth, method, reader and serialization failure yields
//     a structured JSON error and no partial report.
//
// The only exported HTTP surface is GET /api/v1/v7/context/quality. The
// framework-free handler returns { status, headers, body }; the optional
// registerContextQualityRoute helper is a thin Hono adapter for app.js.

import {
  CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA,
  CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA,
  CONTEXT_QUALITY_ADAPTER_SCHEMA,
  CONTEXT_QUALITY_ADAPTER_VERSION,
} from './contextQualityAdapter.js';
import { CONTEXT_QUALITY_SCHEMA } from '../../../packages/shall-product/src/contextQuality.js';

export const CONTEXT_QUALITY_ROUTE_SCHEMA = 'shall.contextQualityRoute.v1';
export const CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA = 'shall.contextQualityRoute.response.v1';
export const CONTEXT_QUALITY_ROUTE_VERSION = 1;
export const CONTEXT_QUALITY_ROUTE_METHOD = 'GET';
export const CONTEXT_QUALITY_ROUTE_PATH = '/api/v1/v7/context/quality';

export const CONTEXT_QUALITY_ROUTE_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  notOwner: 'authz/route-not-wired',
  methodNotAllowed: 'context_quality_route/method_not_allowed',
  stateUnavailable: 'context_quality_route/state_unavailable',
  stateCorrupt: 'context_quality_route/state_corrupt',
  invalidConfiguration: 'context_quality_route/invalid_configuration',
  invalidReaderResult: 'context_quality_route/invalid_reader_result',
  internalError: 'context_quality_route/internal_error',
});

/**
 * Honest limits that accompany every successful report. These are fixed,
 * content-free strings (no ids, dates or persisted values).
 */
export const CONTEXT_QUALITY_ROUTE_LIMITATIONS = Object.freeze([
  'Read-only: this route assesses persisted ContextManager state and never applies corrections, approves, edits, pins, revokes, expires, deletes or rebuilds anything.',
  'Correction routes are pure descriptors (requiresOwnerAction true, autoApply false). The owner must explicitly call the existing context API routes; this route performs no HTTP request.',
  'Only observations supplied by the injected server-side reader are assessed. Request-supplied current requirements, retrieval metadata, coverage, workspace, owner, actor and path fields are ignored.',
  'The report uses metadata and adapter-derived SHA-256 content hashes; raw context title, content, excerpt, tag text and prompt-requirement wording is never copied into the response.',
  'Token estimates, when present, are labelled approximations and never provider token counts. Missing estimates stay unknown (the core may total them as 0).',
  'The persisted state digest is an unkeyed SHA-256 integrity check: it detects accidental corruption or a state change relative to the stored digest, not a writer who can rewrite both state and digest.',
  'A read is one read-only load with no snapshot lock; a concurrent writer may change persisted state before the next request.',
]);

const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const EMPTY_HEADERS = Object.freeze({});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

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
 * Validate the server-derived session context injected by the app's auth gate.
 * Returns the content-free actor on success, or a structured 401 result.
 * `isOwner` is still evaluated by the caller for an otherwise valid context.
 */
function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return {
      error: errorResult(401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authRequired, 'not signed in'),
    };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return {
      error: errorResult(401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || !isNonEmptyString(principal.userId) || !isNonEmptyString(principal.accountId)
    || (principal.status !== undefined && principal.status !== 'active')) {
    return {
      error: errorResult(401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  // A real resolved session carries the same account id as its principal and
  // no revokedAt marker (resolveSession rejects revoked sessions). Inconsistent
  // or revoked-looking contexts fail closed before any owner predicate/read.
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return {
      error: errorResult(401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return {
      error: errorResult(401, CONTEXT_QUALITY_ROUTE_ERROR_CODES.authInvalid, 'invalid authentication context'),
    };
  }
  return {
    actor: Object.freeze({
      source: 'verified_session',
      userId: principal.userId,
      accountId: principal.accountId,
    }),
  };
}

// Persisted-state failures raised by the read-only adapter and the pure
// assessor for values that came from persisted state. Every one is corruption
// of stored context state and fails closed as 503 state_corrupt (never 500).
// `invalid_state_digest` is a malformed stored digest (not 64 lowercase hex);
// `state_digest_mismatch` is a well-formed digest that does not match the
// canonical managerState digest. The core validates persisted entries/scopes
// that the adapter maps without revalidating them, so those entry-shape errors
// on this path are corruption too, not route configuration.
const STATE_CORRUPT_CODES = new Set([
  'context_quality/state_invalid_json',
  'context_quality/state_digest_mismatch',
  'context_quality/invalid_state_digest',
  'context_quality/unsupported_state_schema',
  'context_quality/invalid_state',
  'contextQuality/invalid-entry',
  'contextQuality/duplicate-entry-id',
  'contextQuality/invalid-scope',
]);
const STATE_UNAVAILABLE_CODES = new Set([
  'context_quality/state_not_found',
  'context_quality/sqlite_open_failed',
  'context_quality/sqlite_read_failed',
  'context_quality/requirements_read_failed',
  'context_quality/invalid_db',
  'context_quality/invalid_db_path',
]);
// A corrupt SQLite container surfaces through the adapter as a typed read/open
// failure whose message keeps the driver text ("file is not a database",
// "database disk image is malformed", ...). Inspect that text only for this
// classification; it is never echoed in the response.
const SQLITE_CORRUPTION_MESSAGE = /not a database|database disk image is malformed|malformed database schema|file is encrypted/i;
const CONFIGURATION_CODES = new Set([
  'context_quality/invalid_inputs',
  'context_quality/invalid_options',
  'contextQuality/missing-clock',
  'contextQuality/invalid-input',
  'contextQuality/invalid-options',
  'contextQuality/invalid-coverage',
  'contextQuality/invalid-requirement',
  'contextQuality/invalid-retrieval',
  'contextQuality/duplicate-requirement-id',
  'contextQuality/invalid-correction',
]);

function readFailureResult(error) {
  const code = isRecord(error) || error instanceof Error ? error.code : undefined;
  if (STATE_CORRUPT_CODES.has(code)) {
    return errorResult(503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
      'context quality is unavailable: persisted context state failed validation');
  }
  if (STATE_UNAVAILABLE_CODES.has(code)) {
    if (typeof error?.message === 'string' && SQLITE_CORRUPTION_MESSAGE.test(error.message)) {
      return errorResult(503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt,
        'context quality is unavailable: persisted context state failed validation');
    }
    return errorResult(503, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable,
      'context quality is unavailable: persisted context state could not be read');
  }
  if (CONFIGURATION_CODES.has(code)) {
    return errorResult(500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidConfiguration,
      'context quality route is misconfigured');
  }
  return errorResult(500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError, 'context quality route failed');
}

/**
 * Validate the adapter bundle returned by the injected reader. Rejects a
 * non-adapter or inconsistent shape so this route can never serialize an
 * arbitrary payload supplied by a mis-wired dependency.
 */
function isValidAdapterBundle(bundle) {
  return isRecord(bundle)
    && bundle.schema === CONTEXT_QUALITY_ADAPTER_SCHEMA
    && bundle.version === CONTEXT_QUALITY_ADAPTER_VERSION
    && bundle.readOnly === true
    && bundle.autoApply === false
    && isRecord(bundle.report)
    && bundle.report.schema === CONTEXT_QUALITY_SCHEMA
    && bundle.report.readOnly === true
    && bundle.report.autoApply === false
    && Array.isArray(bundle.report.corrections)
    && isRecord(bundle.provenance)
    && bundle.provenance.schema === CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA
    && Array.isArray(bundle.correctionRoutes)
    && bundle.correctionRoutes.length === bundle.report.corrections.length
    && bundle.correctionRoutes.every((hint) =>
      isRecord(hint) && hint.schema === CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA);
}

/**
 * Create the framework-free Context Quality handler.
 *
 * deps:
 *   readQuality(): adapter bundle | Promise<adapter bundle>
 *     Required. Called with zero arguments for each allowed GET, so no request
 *     field can pick a database path, workspace, owner or observation set.
 *     In app.js wire it to the read-only SQLite adapter with an injected clock.
 *   isOwner(authContext): boolean | Promise<boolean>
 *     Required. Must return strictly true for the DB instance owner. In app.js
 *     wire it to authIsInstanceOwner.
 *
 * The returned handler accepts only { method, authContext } from its caller:
 *   { status, headers, body }
 */
export function createContextQualityRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('context quality route dependencies must be an object');
  const { readQuality, isOwner } = deps;
  if (typeof readQuality !== 'function') throw new TypeError('readQuality must be a function');
  if (typeof isOwner !== 'function') throw new TypeError('isOwner must be a function');

  return async function handleContextQualityRequest(request = {}) {
    try {
      const requestRecord = isRecord(request) ? request : {};
      const auth = validateSessionContext(requestRecord.authContext);
      if (auth.error) return auth.error;

      let owner = false;
      try {
        owner = (await isOwner(requestRecord.authContext)) === true;
      } catch {
        return errorResult(500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError, 'context quality route failed');
      }
      if (!owner) {
        return errorResult(403, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner,
          'context quality is restricted to the instance owner');
      }

      if (requestRecord.method !== CONTEXT_QUALITY_ROUTE_METHOD) {
        return errorResult(405, CONTEXT_QUALITY_ROUTE_ERROR_CODES.methodNotAllowed,
          'method not allowed; use GET', { allow: CONTEXT_QUALITY_ROUTE_METHOD });
      }

      let bundle;
      try {
        bundle = await readQuality();
      } catch (error) {
        return readFailureResult(error);
      }
      if (!isValidAdapterBundle(bundle)) {
        return errorResult(500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidReaderResult,
          'context quality reader returned an invalid result');
      }

      const body = jsonClone({
        schema: CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA,
        version: CONTEXT_QUALITY_ROUTE_VERSION,
        route: {
          method: CONTEXT_QUALITY_ROUTE_METHOD,
          path: CONTEXT_QUALITY_ROUTE_PATH,
        },
        readOnly: true,
        autoApply: false,
        actor: auth.actor,
        adapter: {
          schema: bundle.schema,
          version: bundle.version,
        },
        report: bundle.report,
        provenance: bundle.provenance,
        limitations: CONTEXT_QUALITY_ROUTE_LIMITATIONS,
        correctionRoutes: bundle.correctionRoutes,
      });
      if (body === null) {
        return errorResult(500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.invalidReaderResult,
          'context quality reader returned an invalid result');
      }
      return result(200, body, NO_STORE_HEADERS);
    } catch {
      return errorResult(500, CONTEXT_QUALITY_ROUTE_ERROR_CODES.internalError, 'context quality route failed');
    }
  };
}

/**
 * Thin Hono registration adapter for app.js. Registers `all` (not only get)
 * so an authenticated owner sending another method reaches the handler's
 * explicit 405/Allow: GET response; signed-out/non-owner requests are already
 * rejected by the central auth gate before this handler runs.
 *
 * deps: { readQuality, isOwner } (see createContextQualityRouteHandler).
 * Returns the framework-free handler for reuse/testing.
 */
export function registerContextQualityRoute(app, deps) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerContextQualityRoute requires an app with all(path, handler)');
  }
  const handler = createContextQualityRouteHandler(deps);
  app.all(CONTEXT_QUALITY_ROUTE_PATH, async (c) => {
    const outcome = await handler({
      method: c.req.method,
      authContext: c.get('authContext') ?? null,
    });
    for (const [name, value] of Object.entries(outcome.headers)) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  });
  return handler;
}
