// Vanthor Marketplace — Phase 2 provider adapter layer (directive 2026-12-24).
// Structural interface only: NO network calls here. An adapter is contributed by the DSH
// MCP session/owner; this module records the six verified providers and enforces the shape.
// source_provider stays an open string in the schema so future providers need no change.

export const PROVIDER_IDS = Object.freeze(['21st', 'ui8', 'horizonx', 'uberdesigner', 'spline', 'forge-ui8']);

export const PROVIDER_KINDS = Object.freeze(['ui_components', 'design_assets', 'effects', 'site_templates', '3d', 'react_projects']);

const ADAPTER_METHODS = ['list', 'get', 'preview', 'fetch'];

/** Very small structural check — throws when a method is missing. */
export function assertAdapter(providerId, adapter) {
  if (!PROVIDER_IDS.includes(providerId) && !String(providerId).trim()) throw new Error('providerId is required');
  if (!adapter || typeof adapter !== 'object') throw new Error('adapter must be an object');
  for (const m of ADAPTER_METHODS) if (typeof adapter[m] !== 'function') throw new Error(`adapter ${providerId} is missing ${m}()`);
  return adapter;
}

const DESCRIPTORS = Object.freeze({
  '21st': { id: '21st', label: '21st.dev', kinds: ['ui_components'], needsAuth: true, notes: 'production React/shadcn UI — find/show/check; on-demand tools' },
  ui8: { id: 'ui8', label: 'UI8', kinds: ['design_assets'], needsAuth: true, notes: 'premium UI kits, design references, RAW photography, Electric controls' },
  horizonx: { id: 'horizonx', label: 'HorizonX', kinds: ['effects'], needsAuth: true, notes: 'animated components, shaders, textures, mockups, cursors' },
  uberdesigner: { id: 'uberdesigner', label: 'UberDesigner', kinds: ['site_templates'], needsAuth: true, notes: 'finished website/app templates, brand kit, UI morph' },
  spline: { id: 'spline', label: 'Spline', kinds: ['3d'], needsAuth: true, notes: '3D scenes and Hana 2D frames' },
  'forge-ui8': { id: 'forge-ui8', label: 'Forge by UI8', kinds: ['react_projects'], needsAuth: true, notes: 'hosted React projects and skills' },
});

/** Read-only — no provider I/O, no downloads. */
export function listProviders() {
  return Object.fromEntries(Object.entries(DESCRIPTORS).map(([k, v]) => [k, { ...v }]));
}

export function getProvider(id) {
  const d = DESCRIPTORS[id];
  return d ? { ...d } : null;
}

/** Registered adapter instances. No default adapters: the DSH MCP session owns them. */
export class ProviderRegistry {
  constructor() { this.adapters = new Map(); this.quotas = new Map(); }
  register(providerId, adapter) {
    if (!PROVIDER_IDS.includes(providerId)) throw new Error(`unknown provider: ${providerId}`);
    assertAdapter(providerId, adapter);
    this.adapters.set(providerId, adapter);
    return this;
  }
  get(providerId) { return this.adapters.get(providerId) || null; }
  list() { return [...this.adapters.keys()]; }
  /** Record a quota reading reported by the provider (no call made here). */
  noteQuota(providerId, quota) { this.quotas.set(providerId, { ...quota, notedAt: new Date().toISOString() }); }
  quota(providerId) { return this.quotas.get(providerId) || null; }
}
