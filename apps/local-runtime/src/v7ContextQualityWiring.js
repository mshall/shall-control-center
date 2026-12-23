// V7.1 P1-08 / SW-438 — app.js wiring for the owner-only Context Quality route.
//
// Composition only. `contextQualityRoute.js` owns the HTTP/auth contract,
// `contextQualityAdapter.js` owns persistence mapping and
// `contextQualityRequirements.js` owns the read-only prompt_requirements
// observation. This helper builds the zero-argument readQuality closure that
// app.js registers: the real runtime SQLite file is opened strictly read-only,
// an in-memory test runtime reuses the already-open connection for SELECT-only
// loads, and the app's injected v7Now clock is always passed to the quality
// core (no Date.now fallback, no request-supplied path, owner, workspace or
// observation set).
//
// SW-566-F1 / SW-569: besides the persisted ContextManager state, the reader
// now observes the real persisted prompt_requirements rows. Only the instance
// owner's own prompt-run requirements are authorized; each keeps its persisted
// project scope so it can only affect same-project memory. No requirement
// wording is returned: the adapter derives a contentHash and drops the text.

import {
  buildContextQualityBundle,
  loadPersistedContextState,
  openContextQualitySqliteReadOnly,
} from './contextQualityAdapter.js';
import {
  contextQualityRequirementInputs,
  loadContextQualityRequirements,
} from './contextQualityRequirements.js';
import { registerContextQualityRoute } from './contextQualityRoute.js';

function readContextQualityFromDb(db, options) {
  const loaded = loadPersistedContextState(db);
  const requirementObservation = loadContextQualityRequirements(db);
  return buildContextQualityBundle(
    loaded.document,
    contextQualityRequirementInputs(requirementObservation),
    options,
  );
}

/**
 * Build the readQuality() dependency for createContextQualityRouteHandler.
 * The returned function takes no arguments and reads only server wiring.
 */
export function createV7ContextQualityReader({ databasePath, db, now } = {}) {
  return function readContextQuality() {
    const options = { clock: now };
    if (databasePath === ':memory:') {
      // Tests that boot the runtime in memory cannot reopen a file read-only:
      // loadPersistedContextState and loadContextQualityRequirements issue
      // SELECTs on the already-open handle.
      return readContextQualityFromDb(db, options);
    }
    // Real runtimes: open `{ readOnly: true }` once for both the state read and
    // the requirement read, and never write.
    const readDb = openContextQualitySqliteReadOnly(databasePath);
    try {
      return readContextQualityFromDb(readDb, options);
    } finally {
      try { readDb.close(); } catch { /* already closed */ }
    }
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
