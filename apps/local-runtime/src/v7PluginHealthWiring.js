// V7.1 P1-06 / SW-521 — app.js wiring for the owner-only read-only plugin
// health route.
//
// Composition only. pluginHealthRoute.js owns the HTTP/auth/scope contract and
// pluginHealthAdapter.js owns the read-only source mapping. This helper builds
// app.js's runtime source collector from the existing closures:
//   - installed plugin rows (PluginService.list(): SELECT only);
//   - the in-memory scoped connection lifecycle registry
//     (lifecycle.listConnections(): a pure read, never reconcileWithVault);
//   - the provider-flow snapshot (pluginConnectionProviderStatus(scope));
//   - the 40-entry merged catalog (adapter default: CATALOG_ENTRIES);
//   - any health result ALREADY present in the bounded adapter cache
//     (pluginHealthCache) — this helper never triggers a probe, so it never
//     spawns and never touches the network;
//   - explicit live-evidence receipts. Default: the dated catalog snapshot
//     (5/40 as of CATALOG_AS_OF, not a fresh vendor measurement). Tests may
//     inject an explicit receipt list through app's pluginHealthReceipts seam;
//     an empty list is honoured as 0/40 Unknown.
//
// Nothing here writes, persists, reconciles the vault or reads a request
// field other than the optional workspaceId handed to the existing server-side
// pluginConnectionScope resolver.

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { liveReceiptsFromCatalogSnapshot } from '../../../packages/shall-product/src/pluginHealth.js';
import { registerPluginHealthRoute } from './pluginHealthRoute.js';

/** The ONLY request query field the plugin health wiring reads. */
export const V7_PLUGIN_HEALTH_QUERY_KEYS = Object.freeze(['workspaceId']);

function healthRecordsFromCache(healthCache, pluginRows) {
  const records = {};
  if (!healthCache || typeof healthCache.entries !== 'function') return records;
  for (const [id, cached] of healthCache) {
    if (typeof id !== 'string' || !id) continue;
    if (!cached || typeof cached.atMs !== 'number' || !Number.isFinite(cached.atMs)) continue;
    const row = pluginRows.get(id) ?? null;
    records[id] = {
      enabled: row ? row.enabled === true : false,
      installed: Boolean(row),
      health: cached.envelope ?? null,
      checkedAt: new Date(cached.atMs).toISOString(),
    };
  }
  return records;
}

/**
 * Build the read-only collectSources(scope) dependency from runtime closures.
 * A source that cannot be read stays absent (honest Unknown). No fallback
 * invents a connection, a health result or a receipt.
 */
export function createV7PluginHealthSourceCollector(deps = {}) {
  if (!deps || typeof deps !== 'object' || Array.isArray(deps)) {
    throw new TypeError('createV7PluginHealthSourceCollector requires an options object');
  }
  const { connections, providerStatus, pluginRows, healthCache = null } = deps;
  if (!pluginRows || typeof pluginRows.list !== 'function' || typeof pluginRows.get !== 'function') {
    throw new TypeError('plugin health wiring requires pluginRows.list()/get()');
  }
  if (typeof providerStatus !== 'function') {
    throw new TypeError('plugin health wiring requires providerStatus(scope)');
  }
  const receipts = deps.receipts === undefined || deps.receipts === null
    ? liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES)
    : deps.receipts;
  if (!Array.isArray(receipts)) {
    throw new TypeError('plugin health wiring receipts must be an array when provided');
  }

  return function collectPluginHealthSources(scope) {
    if (!scope || typeof scope.userKey !== 'string' || typeof scope.workspaceId !== 'string') {
      throw new TypeError('plugin health wiring requires a validated { userKey, workspaceId } scope');
    }
    const connectionRecords = [];
    if (connections && typeof connections.values === 'function') {
      for (const entry of connections.values()) {
        if (!entry || entry.userKey !== scope.userKey || entry.workspaceId !== scope.workspaceId) continue;
        if (typeof entry.providerId !== 'string' || !entry.providerId) continue;
        const lifecycle = entry.lifecycle;
        if (!lifecycle || typeof lifecycle.listConnections !== 'function') continue;
        connectionRecords.push(...lifecycle.listConnections({
          userKey: scope.userKey,
          workspaceId: scope.workspaceId,
          providerId: entry.providerId,
          includeDisconnected: true,
        }));
      }
    }
    const health = healthRecordsFromCache(healthCache, pluginRows);
    const sources = {
      installed: { plugins: pluginRows.list().map((row) => ({ id: row.id, enabled: row.enabled === true })) },
      connections: connectionRecords,
      providers: providerStatus(scope),
      receipts,
    };
    if (Object.keys(health).length > 0) sources.health = { records: health };
    return sources;
  };
}

/**
 * Register GET /api/v1/plugins/health (and the explicit 405 for every other
 * method) BEFORE the generic GET /api/v1/plugins/:id route. app.js calls this
 * immediately before that catch-all.
 *
 * The resolver is called with the server-derived connection scope plus ONLY
 * the optional `workspaceId` query value. Request `userKey`/`ownerId`/
 * `accountId` fields are never read, and the handler still requires the
 * resolved scope.userKey to equal the authenticated principal userId.
 */
export function registerV7PluginHealthRoute(app, deps = {}) {
  if (!deps || typeof deps !== 'object' || Array.isArray(deps)) {
    throw new TypeError('registerV7PluginHealthRoute requires an options object');
  }
  if (typeof deps.resolveScope !== 'function') {
    throw new TypeError('registerV7PluginHealthRoute requires resolveScope(c, workspaceId)');
  }
  return registerPluginHealthRoute(app, {
    getAuthContext: deps.getAuthContext,
    isInstanceOwner: deps.isInstanceOwner,
    resolveScope: (c) => deps.resolveScope(c, c.req.query('workspaceId')),
    collectSources: createV7PluginHealthSourceCollector(deps),
    now: deps.now,
    ...(deps.buildBundle ? { buildBundle: deps.buildBundle } : {}),
  });
}
