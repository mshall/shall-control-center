// Vanthor Marketplace — fixture provider adapter (Phase 2 contract test only; NO network).
// Same structural interface an MCP-backed adapter must satisfy: list/get/preview/fetch.

export function createFixtureAdapter(items = []) {
  const byId = new Map(items.map((it) => [it.id, it]));
  return {
    async list({ query = '' } = {}) { const q = String(query).toLowerCase(); return items.filter((it) => !q || String(it.name || '').toLowerCase().includes(q)); },
    async get(id) { return byId.get(id) || null; },
    async preview(id) { const it = byId.get(id); return it ? { id, kind: 'fixture', url: null } : null; },
    async fetch(id) { return byId.has(id) ? { id, cached: false } : null; }, // never downloads in tests
  };
}
