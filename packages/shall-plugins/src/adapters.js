// shall-plugins / V6.5 — catalog-wide adapter set (40 entries, catalog order).
//
// createCatalogAdapters() returns one validated adapter per catalog entry:
//   * 33 cloud/SaaS adapters (32 declarative HTTP specs + AWS SigV4)
//   * 7 local adapters (Git, Playwright, SQLite, Docker, Kubernetes, Blender, Ollama)
//
// This module is additive; it does not touch the existing registry (index.js).
// Use validateAdapterContract on any adapter and createAdapterRegistry from
// adapter-contract.js to apply enable/permission checks uniformly.

import { CATALOG_ENTRIES, getCatalogEntry } from './catalog.js';
import { createLocalAdapters } from './local-adapters.js';
import { createAwsAdapter, createSaasAdapters } from './saas-adapters.js';
import { SAAS_SPECS } from './saas-providers.js';

const LOCAL_IDS = new Set(['git', 'playwright', 'sqlite', 'docker', 'kubernetes', 'blender', 'ollama']);

/**
 * Build all 40 adapters in catalog order.
 * @param {{ fetchImpl?: Function|null, local?: object[] }} [options]
 *   local — optionally pass custom-constructed local adapters (for tests / binary overrides).
 */
export function createCatalogAdapters({ fetchImpl = null, local = null } = {}) {
  const localAdapters = local ?? createLocalAdapters();
  const saas = createSaasAdapters(SAAS_SPECS, { fetchImpl });
  const aws = createAwsAdapter({ fetchImpl });
  const byId = new Map([...localAdapters, ...saas, aws].map((a) => [a.id, a]));
  const missing = CATALOG_ENTRIES.filter((e) => !byId.has(e.id));
  if (missing.length) throw new Error(`catalog entries have no adapter: ${missing.map((e) => e.id).join(', ')}`);
  return CATALOG_ENTRIES.map((e) => byId.get(e.id));
}

export function getCatalogAdapter(id, options = {}) {
  const entry = getCatalogEntry(id);
  if (!entry) return null;
  return createCatalogAdapters(options).find((a) => a.id === entry.id) ?? null;
}

/** Map adapter ids to catalog verification snapshots and action ids for a handoff matrix. */
export function adapterCoverage(adapters = createCatalogAdapters()) {
  const byId = new Map(adapters.map((a) => [a.id, a]));
  const rows = CATALOG_ENTRIES.map((e) => {
    const a = byId.get(e.id);
    return {
      catalogId: e.catalogId,
      id: e.id,
      name: e.name,
      group: e.group,
      state: e.verification.state,
      label: e.verification.label,
      hasAdapter: Boolean(a),
      actionIds: a ? a.actions.map((x) => x.id) : [],
      catalogActionIds: e.actions.map((x) => x.id),
      adapterActionsCoverCatalog: Boolean(a) && e.actions.every((x) => a.actions.some((y) => y.id === x.id)),
    };
  });
  const byState = {};
  for (const row of rows) byState[row.state] = (byState[row.state] ?? 0) + 1;
  return {
    total: rows.length,
    adapters: byId.size,
    byState,
    rows,
    complete: rows.every((r) => r.hasAdapter && r.adapterActionsCoverCatalog),
  };
}

export { LOCAL_IDS };
