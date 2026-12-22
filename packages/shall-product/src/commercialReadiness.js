// V5 Commercial Readiness — edition templates, plan assignment and feature
// entitlement bookkeeping. No payments, invoices or license-key enforcement.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const COMMERCIAL_FEATURES = ['adaptive_workspace','proactive_intelligence','missions','reality_engine','autopilot','session_handoff','personal_memory','smart_specs','context_graph','challenger','startup_templates','model_evolution','operational_trust','variants','synthetic_journeys','outcome_economics','product_intelligence','design_studio','managed_previews','compute_network','team_collaboration','self_hosted_deployment'];
export const EDITION_TEMPLATES = [
  { key: 'personal', name: 'Personal', description: 'Local-first individual workspace', licenseModel: 'free', seatLimit: 1, includedFeatures: ['adaptive_workspace','proactive_intelligence','missions','reality_engine','autopilot','personal_memory','smart_specs','outcome_economics','design_studio'], limits: {} },
  { key: 'founder', name: 'Founder', description: 'Single-operator full product workspace', licenseModel: 'subscription', seatLimit: 1, includedFeatures: ['adaptive_workspace','proactive_intelligence','missions','reality_engine','autopilot','session_handoff','personal_memory','smart_specs','context_graph','challenger','startup_templates','model_evolution','operational_trust','variants','synthetic_journeys','outcome_economics','product_intelligence','design_studio','managed_previews'], limits: {} },
  { key: 'team', name: 'Team', description: 'Small team with shared workspace and distributed compute', licenseModel: 'subscription', seatLimit: 10, includedFeatures: ['adaptive_workspace','proactive_intelligence','missions','reality_engine','autopilot','session_handoff','personal_memory','smart_specs','context_graph','challenger','startup_templates','model_evolution','operational_trust','variants','synthetic_journeys','outcome_economics','product_intelligence','design_studio','managed_previews','compute_network','team_collaboration'], limits: {} },
  { key: 'enterprise', name: 'Enterprise', description: 'Unlimited seats and all capabilities', licenseModel: 'subscription', seatLimit: null, includedFeatures: [...COMMERCIAL_FEATURES], limits: {} },
  { key: 'self_hosted', name: 'Self-hosted', description: 'Self-hosted deployment with all capabilities', licenseModel: 'self_hosted', seatLimit: null, includedFeatures: [...COMMERCIAL_FEATURES], limits: {} },
];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const date = (value, name) => { if (value == null) return null; const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO timestamp`); return new Date(ms).toISOString(); };
const features = (value) => { if (value == null) return []; if (!Array.isArray(value) || value.length > COMMERCIAL_FEATURES.length || value.some((v) => !COMMERCIAL_FEATURES.includes(v))) throw new Error('includedFeatures must contain known feature keys'); return [...new Set(value)]; };

export class CommercialReadinessService {
  constructor(db) { this.db = db; }
  #tenant(tenantId) { if (!tenantId || !this.db.prepare('SELECT id FROM tenants WHERE id = ?').get(tenantId)) throw new Error('tenant not found'); }
  templateList() { return EDITION_TEMPLATES.map((t) => ({ ...t, includedFeatures: [...t.includedFeatures] })); }
  #editionRow(id) { return this.db.prepare('SELECT * FROM commercial_editions WHERE id = ?').get(id) ?? null; }
  #editionView(r) { if (!r) return null; return { id: r.id, tenantId: r.tenant_id, key: r.key, name: r.name, description: r.description ?? null, licenseModel: r.license_model, seatLimit: r.seat_limit ?? null, includedFeatures: JSON.parse(r.included_features_json || '[]'), limits: JSON.parse(r.limits_json || '{}'), status: r.status, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at }; }
  createEdition({ tenantId, key, name, description = null, licenseModel = 'subscription', seatLimit = null, includedFeatures = [], limits = {}, actor = 'owner' } = {}) {
    this.#tenant(tenantId);
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(key ?? '')) throw new Error('edition key must be 2–64 lowercase letters, digits, dashes or underscores');
    if (!['free','subscription','one_time','self_hosted','internal'].includes(licenseModel)) throw new Error('invalid license model');
    if (seatLimit != null && (!Number.isInteger(Number(seatLimit)) || Number(seatLimit) <= 0)) throw new Error('seatLimit must be a positive integer or null');
    if (limits == null || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('limits must be an object');
    // V6.4 A05 actor-template: `actor` is the verified principal text when a
    // route passes it (the route ignores any body value). Defaults to the
    // legacy 'owner' sentinel for unconfigured/legacy callers.
    const createdBy = actorText(actor);
    const id = `ce_${randomUUID().slice(0, 12)}`; const at = now();
    try { this.db.prepare('INSERT INTO commercial_editions (id,tenant_id,key,name,description,license_model,seat_limit,included_features_json,limits_json,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, tenantId, key, text(name, 'name', 160, true), text(description, 'description', 2000), licenseModel, seatLimit == null ? null : Number(seatLimit), JSON.stringify(features(includedFeatures)), JSON.stringify(limits), 'active', createdBy, at, at); }
    catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('edition key already exists for this tenant'); throw error; }
    this.#event(tenantId, 'edition_created', createdBy, { editionId: id, key, licenseModel, seatLimit, includedFeatures: features(includedFeatures) });
    return this.getEdition(id);
  }
  getEdition(id) { return this.#editionView(this.#editionRow(id)); }
  listEditions({ tenantId } = {}) { this.#tenant(tenantId); return this.db.prepare('SELECT * FROM commercial_editions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100').all(tenantId).map((r) => this.#editionView(r)); }
  #event(tenantId, type, actor, detail = {}) { this.db.prepare('INSERT INTO commercial_events (id,tenant_id,type,actor,detail_json,created_at) VALUES (?,?,?,?,?,?)').run(`cme_${randomUUID().slice(0, 12)}`, tenantId, type, actor || 'owner', JSON.stringify(detail), now()); }
  assignPlan({ tenantId, editionId, assignedBy = 'owner', note = null } = {}) {
    this.#tenant(tenantId); const edition = this.#editionRow(editionId); if (!edition || edition.tenant_id !== tenantId) throw new Error('edition not found for this tenant');
    if (edition.status !== 'active') throw new Error('archived edition cannot be assigned');
    const at = now(); this.db.prepare('INSERT INTO tenant_plans (tenant_id,edition_id,status,assigned_by,assigned_at,note,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET edition_id=excluded.edition_id, status=\'active\', assigned_by=excluded.assigned_by, assigned_at=excluded.assigned_at, note=excluded.note, updated_at=excluded.updated_at').run(tenantId, editionId, 'active', actorText(assignedBy), at, text(note, 'note', 2000), at);
    this.#event(tenantId, 'plan_assigned', assignedBy || 'owner', { editionId, key: edition.key, seatLimit: edition.seat_limit ?? null });
    return this.getPlan(tenantId);
  }
  getPlan(tenantId) {
    this.#tenant(tenantId); const r = this.db.prepare('SELECT p.*, e.key edition_key, e.name edition_name, e.license_model, e.seat_limit, e.included_features_json FROM tenant_plans p JOIN commercial_editions e ON e.id = p.edition_id WHERE p.tenant_id = ?').get(tenantId);
    if (!r) return null;
    return { tenantId, editionId: r.edition_id, editionKey: r.edition_key, editionName: r.edition_name, licenseModel: r.license_model, seatLimit: r.seat_limit ?? null, status: r.status, assignedBy: r.assigned_by, assignedAt: r.assigned_at, note: r.note ?? null, updatedAt: r.updated_at };
  }
  #overrideRows(tenantId) { return this.db.prepare('SELECT * FROM feature_overrides WHERE tenant_id = ? ORDER BY feature_key').all(tenantId).map((o) => ({ id: o.id, tenantId: o.tenant_id, featureKey: o.feature_key, enabled: !!o.enabled, limitValue: o.limit_value ?? null, source: o.source, expiresAt: o.expires_at ?? null, createdBy: o.created_by, createdAt: o.created_at, updatedAt: o.updated_at })); }
  setOverride({ tenantId, featureKey, enabled, limitValue = null, source = 'manual_override', expiresAt = null, actor = 'owner' } = {}) {
    this.#tenant(tenantId); if (!COMMERCIAL_FEATURES.includes(featureKey)) throw new Error('unknown feature key');
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    if (limitValue != null && (!Number.isInteger(Number(limitValue)) || Number(limitValue) < 0)) throw new Error('limitValue must be a non-negative integer or null');
    if (!['manual_override','trial','contract'].includes(source)) throw new Error('invalid override source');
    const expiry = date(expiresAt, 'expiresAt'); const at = now();
    const existing = this.db.prepare('SELECT id FROM feature_overrides WHERE tenant_id = ? AND feature_key = ?').get(tenantId, featureKey);
    if (existing) this.db.prepare('UPDATE feature_overrides SET enabled=?, limit_value=?, source=?, expires_at=?, updated_at=?, created_by=? WHERE id=?').run(enabled ? 1 : 0, limitValue == null ? null : Number(limitValue), source, expiry, at, actor || 'owner', existing.id);
    else this.db.prepare('INSERT INTO feature_overrides (id,tenant_id,feature_key,enabled,limit_value,source,expires_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`fo_${randomUUID().slice(0, 12)}`, tenantId, featureKey, enabled ? 1 : 0, limitValue == null ? null : Number(limitValue), source, expiry, actor || 'owner', at, at);
    this.#event(tenantId, 'override_set', actor || 'owner', { featureKey, enabled, limitValue: limitValue ?? null, source, expiresAt: expiry });
    return this.getPlanFeature(tenantId, featureKey);
  }
  clearOverride({ tenantId, featureKey, actor = 'owner' } = {}) {
    this.#tenant(tenantId); if (!COMMERCIAL_FEATURES.includes(featureKey)) throw new Error('unknown feature key');
    const changed = this.db.prepare('DELETE FROM feature_overrides WHERE tenant_id = ? AND feature_key = ?').run(tenantId, featureKey).changes;
    if (changed) this.#event(tenantId, 'override_cleared', actor || 'owner', { featureKey });
    return this.getPlanFeature(tenantId, featureKey);
  }
  getPlanFeature(tenantId, featureKey) {
    this.#tenant(tenantId); if (!COMMERCIAL_FEATURES.includes(featureKey)) throw new Error('unknown feature key');
    const plan = this.getPlan(tenantId);
    if (!plan) return { featureKey, allowed: false, source: 'none', reason: 'no plan assigned', planStatus: null };
    if (plan.status !== 'active') return { featureKey, allowed: false, source: 'none', reason: `plan is ${plan.status}`, planStatus: plan.status };
    const edition = this.#editionRow(plan.editionId); const defaultAllowed = JSON.parse(edition.included_features_json || '[]').includes(featureKey);
    const override = this.db.prepare('SELECT * FROM feature_overrides WHERE tenant_id = ? AND feature_key = ?').get(tenantId, featureKey);
    const activeOverride = override && (!override.expires_at || Date.parse(override.expires_at) >= Date.now());
    return { featureKey, allowed: activeOverride ? !!override.enabled : defaultAllowed, source: activeOverride ? override.source : 'edition_default', reason: activeOverride ? 'active override' : 'edition default', planStatus: plan.status, editionKey: plan.editionKey, limitValue: activeOverride ? (override.limit_value ?? null) : null, overrideExpiresAt: activeOverride ? (override.expires_at ?? null) : null };
  }
  overview({ tenantId } = {}) {
    this.#tenant(tenantId); const plan = this.getPlan(tenantId); const editions = this.listEditions({ tenantId }); const overrides = this.#overrideRows(tenantId);
    return { tenantId, plan, editions: editions.length, editionsList: editions, overrides, features: COMMERCIAL_FEATURES.map((key) => this.getPlanFeature(tenantId, key)), events: this.listEvents({ tenantId }), note: 'Entitlement bookkeeping only: no payment/invoice/tax processing, license-key security or global endpoint enforcement is claimed. Feature checks are explicit helpers for future edition gating.' };
  }
  listEvents({ tenantId } = {}) { this.#tenant(tenantId); return this.db.prepare('SELECT * FROM commercial_events WHERE tenant_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 500').all(tenantId).map((e) => ({ id: e.id, tenantId: e.tenant_id, type: e.type, actor: e.actor, detail: JSON.parse(e.detail_json || '{}'), createdAt: e.created_at })); }
}
const actorText = (v) => text(v, 'assignedBy', 160) || 'owner';
