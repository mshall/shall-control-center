// V7.1 P1-06 / SW-432 — owner-only GET /api/v1/plugins/health route handler.
//
// UNWIRED IN THIS SLICE. app.js is owned by w428; this module is the additive
// route-handler seam the integrator registers (see
// docs/implementation/workstreams/v7-p106-plugin-health-route.md). It never
// imports app.js and it does not read app state on its own: every runtime fact
// arrives through injected dependencies.
//
// What this module owns:
//   - the GET-only HTTP contract for /api/v1/plugins/health;
//   - the server-side owner gate (signed-out -> 401, non-owner -> 403);
//   - the server-derived scope gate (scope must match the authenticated
//     principal user id; a request-supplied userKey/ownerId is never read);
//   - one injected clock read per request, passed explicitly to the adapter;
//   - the read-only call to buildPluginHealthBundle(sources, { now }) from
//     pluginHealthAdapter.js (never a probe, never a write, never a network
//     call);
//   - the wire projection: the 40-row evaluator report with per-row
//     implementation/state/liveVerification evidence, recursively stripped of
//     filesystem-looking paths and credential-shaped text;
//   - fail-closed generic errors and cache-control: no-store on every reply.
//
// Injection contract (createPluginHealthRouteHandler / registerPluginHealthRoute):
//   getAuthContext?(c)  -> authContext | null   (default: c.get('authContext'))
//   isInstanceOwner(ctx)-> boolean              (required; e.g. authIsInstanceOwner)
//   resolveScope(c, ctx)-> { ok: true, scope: { userKey, workspaceId } }
//                        | { ok: false, status?, code?, message? }  (required;
//                          e.g. (c) => pluginConnectionScope(c, c.req.query('workspaceId')))
//   collectSources(scope)-> sources              (required; read-only; e.g.
//                          pluginHealthAdapter.loadPluginHealthSources(...) or
//                          the in-memory connections/providers + bounded local
//                          health-probe cache + installed list + explicit
//                          receipts)
//   now                  -> ISO string | epoch ms | Date, or a zero-arg
//                          function returning one (required; called ONCE per
//                          successful request, never on auth/scope denials)
//   buildBundle?(sources, { now })             (optional; defaults to the real
//                          buildPluginHealthBundle; tests may throw from it)
//
// The handler is synchronous-safe (await is used for injected async pieces) and
// returns standard Hono responses. No ambient clock, environment, network,
// filesystem, spawn or random source is used here.

import { buildPluginHealthBundle } from './pluginHealthAdapter.js';
import { redactSecrets } from '../../../packages/shall-product/src/pluginHealth.js';

export const PLUGIN_HEALTH_ROUTE_PATH = '/api/v1/plugins/health';
export const PLUGIN_HEALTH_ROUTE_METHOD = 'GET';
export const PLUGIN_HEALTH_ROUTE_SCHEMA = 'shall.pluginHealthRoute.v1';
export const PLUGIN_HEALTH_ROUTE_VERSION = 1;
export const PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA = 'shall.pluginHealthRoute.error.v1';

/** Honesty notes that are always appended to the adapter's limitations. */
export const PLUGIN_HEALTH_ROUTE_LIMITATIONS = Object.freeze([
  'This route never trusts a request-supplied userKey/ownerId: it calls the injected server-side scope resolver, requires scope.userKey to equal the authenticated principal userId, and echoes only the validated workspaceId.',
  'The response is a wire projection of the adapter bundle: report rows, canonical state, provenance and limitations are recursively stripped of filesystem-looking paths and credential-shaped text. Raw sources, config, tokens and unrecognised fields are never copied into the reply.',
  'The handler does not run local probes or read the vault: the injected read-only collectSources(scope) is the only source of health, installed, connection, provider and live-receipt facts. Omitted receipts stay 0/40 Unknown; a dated catalog snapshot is not a fresh live measurement.',
  'Non-GET methods, signed-out/non-owner/malformed authentication and unavailable/mismatched scopes fail closed with no-store JSON. Unexpected collector or adapter failures return one generic 500 without error text or stack details.',
]);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function errorBody(code, error) {
  return {
    ok: false,
    schema: PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
    version: PLUGIN_HEALTH_ROUTE_VERSION,
    readOnly: true,
    code,
    error,
  };
}

function respondJson(c, status, payload, extraHeaders = null) {
  c.header('cache-control', 'no-store');
  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) c.header(name, value);
  }
  return c.json(payload, status);
}

// ---------------------------------------------------------------------------
// Path / secret scrubbing for the wire projection
// ---------------------------------------------------------------------------

const UNIX_PATH_ROOTS = 'Users|home|private|var|tmp|etc|opt|mnt|Volumes|Applications|Library|usr|bin|sbin|root|proc|dev|run|System';
const UNIX_ABS_PATH_RE = new RegExp(`(^|[\\s("'\`=])\\/(?:${UNIX_PATH_ROOTS})\\/[^\\s"'\`<>)]*`, 'g');
const HOME_PATH_RE = /(^|[\s("'`=])~\/[^\s"'`<>)]*/g;
const WINDOWS_PATH_RE = /\b[A-Za-z]:[\\/][^\s"'`<>|]+/g;
const FILE_URL_RE = /file:\/\/[^\s"'`<>]+/gi;
const RELATIVE_FILE_PATH_RE = /(^|[\s("'`=])(?:[\w.@-]+\/)+[\w.@-]+\.(?:js|mjs|cjs|ts|tsx|jsx|json|sqlite3?|db|env|pem|key|crt|log|txt|md|ya?ml)\b/g;

/** Replace filesystem-looking paths with a fixed marker, keeping the prefix. */
export function stripLocalPaths(value) {
  if (typeof value !== 'string' || !value) return typeof value === 'string' ? value : '';
  let s = value;
  s = s.replace(FILE_URL_RE, '[path redacted]');
  s = s.replace(WINDOWS_PATH_RE, '[path redacted]');
  s = s.replace(UNIX_ABS_PATH_RE, (_match, prefix) => `${prefix}[path redacted]`);
  s = s.replace(HOME_PATH_RE, (_match, prefix) => `${prefix}[path redacted]`);
  s = s.replace(RELATIVE_FILE_PATH_RE, (_match, prefix) => `${prefix}[path redacted]`);
  return s;
}

const MAX_WIRE_STRING = 4000;

/** Path-strip + the shared credential redactor, bounded. */
export function scrubWireText(value) {
  if (typeof value !== 'string') return '';
  return redactSecrets(stripLocalPaths(value), MAX_WIRE_STRING);
}

/**
 * Deep, JSON-safe copy with every string path-stripped and secret-redacted.
 * Only plain data is copied; functions/symbols/bigints/undefined are dropped
 * and non-finite numbers become null.
 */
export function scrubWireValue(value) {
  if (typeof value === 'string') return scrubWireText(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => scrubWireValue(item));
  if (isRecord(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = scrubWireValue(item);
    }
    return out;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Wire response projection
// ---------------------------------------------------------------------------

function adapterIdentityOf(bundle) {
  return {
    schema: typeof bundle.schema === 'string' ? scrubWireText(bundle.schema) : null,
    version: typeof bundle.version === 'number' ? bundle.version : null,
  };
}

/**
 * Project the adapter bundle into the HTTP reply. Exactly the adapter report
 * (40 rows for the real catalog, including per-row implementation, state and
 * liveVerification), canonical connection state, provenance and limitations are
 * kept; redundant/missing keys are simply absent, never invented.
 */
export function buildPluginHealthWireResponse(bundle, scope) {
  if (!isRecord(bundle) || !isRecord(bundle.report) || !Array.isArray(bundle.report.rows)) {
    throw new TypeError('plugin health adapter bundle has no report rows');
  }
  const report = bundle.report;
  if (typeof report.asOf !== 'string' || !report.asOf) {
    throw new TypeError('plugin health adapter report has no asOf instant');
  }
  const limitations = [
    ...(Array.isArray(bundle.limitations) ? bundle.limitations : []),
    ...PLUGIN_HEALTH_ROUTE_LIMITATIONS,
  ];
  const payload = {
    ok: true,
    schema: PLUGIN_HEALTH_ROUTE_SCHEMA,
    version: PLUGIN_HEALTH_ROUTE_VERSION,
    readOnly: bundle.readOnly === true,
    // Trusted server-side echoes cross the same wire scrubbing boundary as
    // every other string. A poisoned resolver scope or injected bundle must
    // not put a token/path on the reply through a field copied before the
    // recursive scrub below. Valid ISO instants and workspace ids are
    // unchanged by scrubWireText; a non-ISO asOf from an injected bundle is
    // scrubbed rather than rewritten or promoted to a validated timestamp.
    asOf: scrubWireText(report.asOf),
    scope: { workspaceId: scrubWireText(scope.workspaceId) },
    adapter: adapterIdentityOf(bundle),
    report: scrubWireValue(report),
    provenance: scrubWireValue(bundle.provenance ?? null),
    limitations: scrubWireValue(limitations),
  };
  if (bundle.canonical !== undefined) payload.canonical = scrubWireValue(bundle.canonical);
  return payload;
}

// ---------------------------------------------------------------------------
// Handler factory / registration
// ---------------------------------------------------------------------------

function defaultGetAuthContext(c) {
  if (!c || typeof c.get !== 'function') return null;
  return c.get('authContext') ?? null;
}

function resolvePrincipalUserId(authContext) {
  if (!isRecord(authContext) || !isRecord(authContext.principal)) return '';
  const userId = authContext.principal.userId;
  return typeof userId === 'string' ? userId.trim() : '';
}

function safeErrorCode(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!/^[A-Za-z][A-Za-z0-9/_.:-]{0,79}$/.test(trimmed)) return fallback;
  return trimmed;
}

function scopeFailureStatus(value) {
  if (Number.isInteger(value) && value >= 400 && value <= 499) return value;
  return 403;
}

function safeMessage(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const scrubbed = scrubWireText(value.trim());
  return scrubbed || fallback;
}

/**
 * Build the Hono GET handler from injected dependencies. Validation happens
 * at construction time so a half-wired (e.g. no owner check) registration
 * throws instead of silently opening the route.
 */
export function createPluginHealthRouteHandler(deps = {}) {
  if (!isRecord(deps)) {
    throw new TypeError('createPluginHealthRouteHandler requires an options object');
  }
  const getAuthContext = deps.getAuthContext === undefined
    ? defaultGetAuthContext
    : deps.getAuthContext;
  const { isInstanceOwner, resolveScope, collectSources } = deps;
  const buildBundle = deps.buildBundle ?? buildPluginHealthBundle;
  if (typeof getAuthContext !== 'function') throw new TypeError('plugin health route requires deps.getAuthContext(c)');
  if (typeof isInstanceOwner !== 'function') throw new TypeError('plugin health route requires deps.isInstanceOwner(authContext)');
  if (typeof resolveScope !== 'function') throw new TypeError('plugin health route requires deps.resolveScope(c, authContext)');
  if (typeof collectSources !== 'function') throw new TypeError('plugin health route requires deps.collectSources(scope)');
  if (typeof buildBundle !== 'function') throw new TypeError('plugin health route deps.buildBundle must be a function when provided');
  if (!Object.prototype.hasOwnProperty.call(deps, 'now') || deps.now === undefined) {
    throw new TypeError('plugin health route requires an explicit deps.now clock (value or function)');
  }
  const nowSource = deps.now;
  const nowKind = typeof nowSource;
  if (!(nowKind === 'function' || nowKind === 'string' || nowKind === 'number' || nowSource instanceof Date)) {
    throw new TypeError('plugin health route deps.now must be a date/time value or a function returning one');
  }

  return async function pluginHealthRouteHandler(c) {
    // GET only. No auth/source/clock work happens for another method.
    const method = c && c.req && typeof c.req.method === 'string'
      ? c.req.method.toUpperCase()
      : '';
    if (method !== PLUGIN_HEALTH_ROUTE_METHOD) {
      return respondJson(
        c,
        405,
        errorBody('method_not_allowed', 'plugin health supports GET only'),
        { allow: PLUGIN_HEALTH_ROUTE_METHOD },
      );
    }

    try {
      let authContext = null;
      try {
        authContext = getAuthContext(c);
      } catch {
        authContext = null;
      }

      // Signed-out / missing / malformed session: reject before any work.
      const principalUserId = resolvePrincipalUserId(authContext);
      if (!principalUserId) {
        return respondJson(c, 401, errorBody('auth/not-signed-in', 'not signed in'));
      }

      // Owner gate: only a literal boolean true from the injected server-side
      // owner check passes. A throw or another truthy value is denied.
      let owner = false;
      try {
        owner = isInstanceOwner(authContext) === true;
      } catch {
        owner = false;
      }
      if (!owner) {
        return respondJson(c, 403, errorBody(
          'authz/route-not-wired',
          'plugin health is restricted to the instance owner',
        ));
      }

      // Server-derived scope. Any failure returned by the resolver is mirrored
      // with no-store; a malformed/missing scope or a foreign userKey fails
      // closed with 403. The request's userKey/ownerId is never consulted.
      let resolved;
      try {
        resolved = await resolveScope(c, authContext);
      } catch {
        return respondJson(c, 500, errorBody('plugin_health_failed', 'plugin health could not be evaluated'));
      }
      if (!isRecord(resolved) || resolved.ok !== true) {
        const status = scopeFailureStatus(resolved && resolved.status);
        const code = safeErrorCode(resolved && resolved.code, 'authz/forbidden');
        const message = safeMessage(
          resolved && resolved.message,
          'server-derived plugin health scope is unavailable',
        );
        return respondJson(c, status, errorBody(scrubWireText(code), message));
      }
      const scope = resolved.scope;
      const userKey = isRecord(scope) && typeof scope.userKey === 'string' ? scope.userKey.trim() : '';
      const workspaceId = isRecord(scope) && typeof scope.workspaceId === 'string' ? scope.workspaceId.trim() : '';
      if (!userKey || !workspaceId || userKey !== principalUserId) {
        return respondJson(c, 403, errorBody(
          'authz/forbidden',
          'server-derived plugin health scope does not match the authenticated owner',
        ));
      }

      // One injected clock read per successful request. The same instant is
      // handed to the adapter (which also derives canonical connection state).
      const nowValue = nowKind === 'function' ? await nowSource() : nowSource;

      // Injected read-only source collection for exactly the validated scope.
      const sources = await collectSources({ userKey, workspaceId });
      if (!isRecord(sources)) throw new TypeError('plugin health sources must be a plain object');

      // Read-only evaluation: no writer/probe path is reachable here.
      const bundle = await buildBundle(sources, { now: nowValue });

      const payload = buildPluginHealthWireResponse(bundle, { workspaceId });
      return respondJson(c, 200, payload);
    } catch {
      // Fail closed: never echo raw error text, stack, path, token or record.
      return respondJson(c, 500, errorBody(
        'plugin_health_failed',
        'plugin health could not be evaluated',
      ));
    }
  };
}

/**
 * Register the route on a Hono-like app. MUST be called before the
 * `GET /api/v1/plugins/:id` catch-all route (see the workstream doc): Hono
 * matches in registration order, so a later registration is shadowed by :id.
 *
 * app.get is always used. When the app also exposes app.all (Hono does), the
 * same handler is bound there so a non-GET request gets an explicit 405
 * (Allow: GET) instead of a generic 404; the handler never evaluates another
 * method. Returns the handler for direct-call tests.
 */
export function registerPluginHealthRoute(app, deps) {
  if (!app || typeof app.get !== 'function') {
    throw new TypeError('registerPluginHealthRoute requires a Hono app with app.get');
  }
  const handler = createPluginHealthRouteHandler(deps);
  app.get(PLUGIN_HEALTH_ROUTE_PATH, handler);
  if (typeof app.all === 'function') app.all(PLUGIN_HEALTH_ROUTE_PATH, handler);
  return handler;
}
