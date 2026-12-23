// V7.1 P1-08 / SW-438 — app.js wiring for the owner-only Context Quality route.
//
// Composition only. `contextQualityRoute.js` owns the HTTP/auth contract and
// `contextQualityAdapter.js` owns persistence mapping. This helper builds the
// zero-argument readQuality closure that app.js registers: the real runtime
// SQLite file is opened strictly read-only, an in-memory test runtime reuses
// the already-open connection for a SELECT-only load, and the app's injected
// v7Now clock is always passed to the quality core (no Date.now fallback, no
// request-supplied path, owner, workspace or observation set).

import {
  assessContextQualityFromSqlite,
  buildContextQualityBundle,
  loadPersistedContextState,
} from './contextQualityAdapter.js';
import { registerContextQualityRoute } from './contextQualityRoute.js';

/**
 * Build the readQuality() dependency for createContextQualityRouteHandler.
 * The returned function takes no arguments and reads only server wiring.
 */
export function createV7ContextQualityReader({ databasePath, db, now } = {}) {
  return function readContextQuality() {
    const options = { clock: now };
    if (databasePath === ':memory:') {
      // Tests that boot the runtime in memory cannot reopen a file read-only:
      // loadPersistedContextState issues one SELECT on the already-open handle.
      const loaded = loadPersistedContextState(db);
      return buildContextQualityBundle(loaded.document, {}, options);
    }
    // Real runtimes: the adapter opens `{ readOnly: true }` and never writes.
    return assessContextQualityFromSqlite(databasePath, {}, options);
  };
}

/**
 * Register GET/HEAD /api/v1/v7/context/quality on an app whose central auth
 * gate already ran. `app.all` is registered by the route module so an
 * authenticated owner's non-GET reaches its explicit 405 handler.
 */
export function registerV7ContextQualityRoute(app, { databasePath, db, now, isOwner } = {}) {
  return registerContextQualityRoute(app, {
    readQuality: createV7ContextQualityReader({ databasePath, db, now }),
    isOwner,
  });
}
