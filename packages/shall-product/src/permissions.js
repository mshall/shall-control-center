// V6 permission engine — maps the three owner-visible modes to explicit
// backend authority. Auto keeps policy-bounded behavior; Manual is read/plan
// only; Full Admin Access requires an explicit, scoped, expiring owner grant
// that the runtime checks again before execution.
import { randomUUID } from 'node:crypto';

const nowIso = (d) => d.toISOString();
const parse = (v, fallback) => { try { return JSON.parse(v); } catch { return fallback; } };
export const V6_PERMISSION_MODES = ['auto', 'manual', 'full_admin'];
export const V6_GRANT_SCOPE_TYPES = ['task', 'conversation', 'session', 'mission', 'window', 'project_policy'];
export const V6_PERMISSION_META = Object.freeze({
  auto: Object.freeze({ mode: 'auto', label: 'Auto', autonomyLevel: 'L3_POLICY_BOUNDED', defaultProfile: null, stateChanging: true, requiresGrant: false }),
  manual: Object.freeze({ mode: 'manual', label: 'Manual', autonomyLevel: 'L1_PLAN_READ_PROPOSE', defaultProfile: 'read-only', stateChanging: false, requiresGrant: false }),
  full_admin: Object.freeze({ mode: 'full_admin', label: 'Full Admin Access', autonomyLevel: 'L4_EXPLICIT_OWNER_GRANT', defaultProfile: 'owner-authorized', stateChanging: true, requiresGrant: true }),
});
export class PermissionError extends Error {
  constructor(code, message) { super(message); this.name = 'PermissionError'; this.code = code; }
}
const text = (value, name, max = 400, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new PermissionError('permission/invalid', `${name} must be text of at most ${max} characters`);
  return value.trim();
};
const posInt = (value, name, fallback, min, max) => {
  if (value == null) return fallback;
  const n = Number(value); if (!Number.isInteger(n) || n < min || n > max) throw new PermissionError('permission/invalid', `${name} must be an integer between ${min} and ${max}`);
  return n;
};

export class PermissionService {
  constructor(db, { now = () => new Date() } = {}) { this.db = db; this.now = now; }
  #user(userId) { if (!userId || !this.db.prepare('SELECT id FROM users WHERE id = ?').get(userId)) throw new PermissionError('permission/user-not-found', 'user not found'); return userId; }
  #project(projectId) { if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new PermissionError('permission/project-not-found', 'project not found'); return projectId; }
  #grantRow(id) { return this.db.prepare('SELECT * FROM permission_grants WHERE id = ?').get(id) ?? null; }
  #status(row) { if (row.revoked_at) return 'revoked'; if (Date.parse(row.expires_at) <= this.now().getTime()) return 'expired'; return 'active'; }
  #view(row) { if (!row) return null; const status = this.#status(row); return { id: row.id, userId: row.user_id, projectId: row.project_id, mode: row.mode, scopeType: row.scope_type, scopeId: row.scope_id ?? null, ttlSeconds: row.ttl_seconds, metadata: parse(row.metadata_json, {}), status, active: status === 'active', createdAt: row.created_at, expiresAt: row.expires_at, revokedAt: row.revoked_at ?? null, revokedReason: row.revoked_reason ?? null }; }
  #event(grantId, userId, type, detail = {}) { this.db.prepare('INSERT INTO permission_events (id,grant_id,user_id,event_type,detail_json,created_at) VALUES (?,?,?,?,?,?)').run(`pe_${randomUUID().slice(0, 12)}`, grantId ?? null, userId ?? null, type, JSON.stringify(detail), nowIso(this.now())); }
  createGrant({ userId, projectId, mode = 'full_admin', scopeType = 'session', scopeId = null, ttlSeconds = 3600, metadata = {} } = {}) {
    this.#user(userId); this.#project(projectId);
    if (mode !== 'full_admin') throw new PermissionError('permission/mode-not-grantable', 'only Full Admin Access uses explicit grants');
    if (!V6_GRANT_SCOPE_TYPES.includes(scopeType)) throw new PermissionError('permission/invalid-scope', `scopeType must be one of ${V6_GRANT_SCOPE_TYPES.join(', ')}`);
    if (metadata == null || typeof metadata !== 'object' || Array.isArray(metadata)) throw new PermissionError('permission/invalid', 'metadata must be an object');
    const ttl = posInt(ttlSeconds, 'ttlSeconds', 3600, 60, 2592000); const cleanScopeId = text(scopeId, 'scopeId', 160);
    const at = this.now(); const id = `pg_${randomUUID().slice(0, 12)}`; const expires = new Date(at.getTime() + ttl * 1000).toISOString();
    this.db.prepare('INSERT INTO permission_grants (id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, userId, projectId, mode, scopeType, cleanScopeId, ttl, JSON.stringify(metadata), nowIso(at), expires);
    this.#event(id, userId, 'grant_created', { projectId, scopeType, scopeId: cleanScopeId, ttlSeconds: ttl, expiresAt: expires });
    return this.getGrant(id);
  }
  getGrant(id) { return this.#view(this.#grantRow(id)); }
  listGrants({ projectId = null, userId = null, includeInactive = false } = {}) {
    let sql = 'SELECT * FROM permission_grants WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (userId) { sql += ' AND user_id = ?'; args.push(userId); }
    sql += ' ORDER BY created_at DESC, rowid DESC LIMIT 200';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r)).filter((g) => includeInactive || g.active);
  }
  activeGrant({ projectId, userId, grantId = null } = {}) {
    this.#user(userId); this.#project(projectId);
    if (grantId) { const g = this.getGrant(grantId); if (!g || g.userId !== userId || g.projectId !== projectId || g.mode !== 'full_admin') return null; return g.active ? g : null; }
    return this.listGrants({ projectId, userId }).find((g) => g.mode === 'full_admin') ?? null;
  }
  resolvePromptPermission({ projectId, userId, permissionMode = 'auto', permissionGrantId = null } = {}) {
    this.#user(userId); this.#project(projectId);
    const mode = permissionMode == null ? 'auto' : String(permissionMode);
    if (!V6_PERMISSION_MODES.includes(mode)) throw new PermissionError('permission/invalid-mode', `permissionMode must be one of ${V6_PERMISSION_MODES.join(', ')}`);
    const meta = V6_PERMISSION_META[mode];
    if (mode === 'auto') return { ...meta, permissionProfile: null, grant: null, allowed: true };
    if (mode === 'manual') return { ...meta, permissionProfile: 'read-only', grant: null, allowed: true };
    if (!permissionGrantId) throw new PermissionError('permission/grant-required', 'Full Admin Access requires an explicit active owner grant');
    const grant = this.getGrant(permissionGrantId); if (!grant || grant.userId !== userId || grant.projectId !== projectId || grant.mode !== 'full_admin') throw new PermissionError('permission/grant-invalid', 'Full Admin Access grant does not belong to this user and project');
    if (!grant.active) throw new PermissionError('permission/grant-inactive', `Full Admin Access grant is ${grant.status}`);
    return { ...meta, permissionProfile: 'owner-authorized', grant, allowed: true };
  }
  revokeGrant(id, { reason = 'owner revoked', userId = null } = {}) {
    const row = this.#grantRow(id); if (!row) throw new PermissionError('permission/grant-not-found', 'permission grant not found');
    if (userId && row.user_id !== userId) throw new PermissionError('permission/grant-not-found', 'permission grant not found');
    if (!row.revoked_at) { const at = nowIso(this.now()); const why = text(reason, 'reason', 400) || 'owner revoked'; this.db.prepare('UPDATE permission_grants SET revoked_at=?, revoked_reason=? WHERE id=?').run(at, why, id); this.#event(id, row.user_id, 'grant_revoked', { reason: why }); }
    return this.getGrant(id);
  }
  revokeAll({ projectId = null, userId = null, reason = 'owner emergency stop' } = {}) {
    const rows = this.listGrants({ projectId, userId }).filter((g) => g.mode === 'full_admin'); let revoked = 0;
    for (const g of rows) { const r = this.revokeGrant(g.id, { reason, userId }); if (r.revokedAt) revoked++; }
    return { revoked };
  }
  effective({ projectId, userId } = {}) { this.#user(userId); this.#project(projectId); return { modes: V6_PERMISSION_MODES.map((m) => ({ ...V6_PERMISSION_META[m] })), activeGrants: this.listGrants({ projectId, userId }), note: 'Auto is policy-bounded; Manual is read/plan/proposal only; Full Admin Access needs an explicit scoped owner grant and is rechecked before execution.' }; }
  events({ projectId = null, userId = null, limit = 100 } = {}) {
    let sql = 'SELECT * FROM permission_events WHERE 1=1'; const args = [];
    if (userId) { sql += ' AND user_id = ?'; args.push(userId); }
    sql += ' ORDER BY created_at DESC, rowid DESC LIMIT ?'; args.push(Math.max(1, Math.min(500, Number(limit) || 100)));
    const rows = this.db.prepare(sql).all(...args);
    return rows.filter((e) => { if (!projectId) return true; const g = e.grant_id ? this.#grantRow(e.grant_id) : null; if (g) return g.project_id === projectId; return parse(e.detail_json, {}).projectId === projectId; }).map((e) => ({ id: e.id, grantId: e.grant_id ?? null, userId: e.user_id ?? null, eventType: e.event_type, detail: parse(e.detail_json, {}), createdAt: e.created_at }));
  }
}
