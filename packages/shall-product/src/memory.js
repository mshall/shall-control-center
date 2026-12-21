// V5 Personal AI Memory — owner-approved, scoped preferences with provenance.
// Inferred/historical entries stay proposed until explicit owner approval.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const SCOPES = ['personal','global_engineering','organization','workspace','project','repository','agent','role','conversation','temporary_session'];
const KINDS = ['explicit_owner_instruction','approved_preference','inferred_preference','historical_observation','temporary_context'];
const STATUSES = ['proposed','approved','rejected','expired','deleted'];
const GLOBAL_ONLY = ['personal','global_engineering','organization','workspace'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

export class MemoryService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM memory_entries WHERE id = ?').get(id) ?? null; }
  #view(row, includeVersions = false) {
    if (!row) return null;
    const out = {
      id: row.id, projectId: row.project_id ?? null, scope: row.scope, scopeRef: row.scope_ref ?? null,
      title: row.title, content: row.content, kind: row.kind, status: row.status, pinned: Boolean(row.pinned),
      expiresAt: row.expires_at ?? null, source: row.source ?? null, sourceRef: row.source_ref ?? null,
      createdBy: row.created_by, approvedBy: row.approved_by ?? null, approvedAt: row.approved_at ?? null,
      rejectionReason: row.rejection_reason ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (includeVersions) out.versions = this.versions(row.id);
    return out;
  }
  #version(row, changedBy = 'owner', reason = null) {
    const version = (this.db.prepare('SELECT COALESCE(MAX(version),0) v FROM memory_versions WHERE memory_id = ?').get(row.id).v ?? 0) + 1;
    this.db.prepare(`INSERT INTO memory_versions (id,memory_id,version,title,content,kind,status,pinned,expires_at,changed_by,change_reason,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(`mv_${randomUUID().slice(0, 12)}`, row.id, version, row.title, row.content, row.kind, row.status, row.pinned, row.expires_at, changedBy || 'owner', reason, now());
  }
  #expireDue() {
    const at = now();
    const due = this.db.prepare("SELECT * FROM memory_entries WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at <= ?").all(at);
    for (const row of due) {
      this.db.prepare("UPDATE memory_entries SET status='expired', updated_at=? WHERE id=?").run(at, row.id);
      this.#version(this.#row(row.id), 'system:expiry', 'Memory expired at its configured time');
    }
  }
  versions(id) {
    if (!this.#row(id)) throw new Error('memory not found');
    return this.db.prepare('SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY version ASC').all(id).map((v) => ({
      id: v.id, memoryId: v.memory_id, version: v.version, title: v.title, content: v.content, kind: v.kind, status: v.status,
      pinned: Boolean(v.pinned), expiresAt: v.expires_at ?? null, changedBy: v.changed_by, changeReason: v.change_reason ?? null, createdAt: v.created_at,
    }));
  }
  create({ projectId = null, scope = 'project', scopeRef = null, title, content, kind = 'explicit_owner_instruction', pinned = false, expiresAt = null, source = null, sourceRef = null, createdBy = 'owner' } = {}) {
    if (!SCOPES.includes(scope)) throw new Error('invalid memory scope');
    if (!KINDS.includes(kind)) throw new Error('invalid memory kind');
    if (scope === 'project' && !projectId) throw new Error('project-scoped memory requires projectId');
    if (GLOBAL_ONLY.includes(scope) && projectId) throw new Error(`${scope} memory must not be project-scoped`);
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    let expires = null;
    if (expiresAt != null) {
      const ms = Date.parse(expiresAt); if (!Number.isFinite(ms) || ms <= Date.now()) throw new Error('expiresAt must be a future ISO timestamp');
      expires = new Date(ms).toISOString();
    }
    if (kind === 'temporary_context' && !expires) throw new Error('temporary_context requires expiresAt');
    const ownerActor = createdBy === 'owner';
    let status = 'proposed';
    if (kind === 'explicit_owner_instruction' && ownerActor) status = 'approved';
    else if (kind === 'approved_preference' && ownerActor) status = 'approved';
    else if (kind === 'temporary_context' && ownerActor) status = 'approved';
    if (kind === 'temporary_context' && !expires) throw new Error('temporary_context requires expiresAt');
    const id = `mem_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO memory_entries (id,project_id,scope,scope_ref,title,content,kind,status,pinned,expires_at,source,source_ref,created_by,approved_by,approved_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, scope, text(scopeRef, 'scopeRef', 200), text(title, 'title', 240, true), text(content, 'content', 6000, true), kind, status, pinned ? 1 : 0, expires, text(source, 'source', 240), text(sourceRef, 'sourceRef', 1000), createdBy || 'owner', status === 'approved' ? (createdBy || 'owner') : null, status === 'approved' ? at : null, at, at);
    this.#version(this.#row(id), createdBy || 'owner', 'created');
    return this.get(id);
  }
  get(id, { includeVersions = true } = {}) { this.#expireDue(); return this.#view(this.#row(id), includeVersions); }
  list({ projectId = null, scope = null, status = null, kind = null, pinned = null, includeDeleted = false } = {}) {
    this.#expireDue();
    let sql = 'SELECT * FROM memory_entries WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (scope) { sql += ' AND scope = ?'; args.push(scope); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    else if (!includeDeleted) sql += " AND status <> 'deleted'";
    if (kind) { sql += ' AND kind = ?'; args.push(kind); }
    if (pinned !== null) { sql += ' AND pinned = ?'; args.push(pinned ? 1 : 0); }
    sql += ' ORDER BY pinned DESC, updated_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  update(id, patch = {}, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status === 'deleted') throw new Error('deleted memory cannot be edited');
    const sets = []; const args = [];
    for (const [key, col, max] of [['title','title',240],['content','content',6000],['scopeRef','scope_ref',200],['source','source',240],['sourceRef','source_ref',1000]]) if (patch[key] !== undefined) { sets.push(`${col} = ?`); args.push(text(patch[key], key, max, key === 'title' || key === 'content')); }
    let nextKind = row.kind; let nextStatus = row.status; let nextExpires = row.expires_at;
    if (patch.kind !== undefined) {
      if (!KINDS.includes(patch.kind)) throw new Error('invalid memory kind');
      nextKind = patch.kind;
      if (['inferred_preference','historical_observation'].includes(nextKind)) { nextStatus = 'proposed'; sets.push('approved_by = NULL', 'approved_at = NULL'); }
    }
    if (patch.expiresAt !== undefined) {
      if (patch.expiresAt === null) nextExpires = null;
      else { const ms = Date.parse(patch.expiresAt); if (!Number.isFinite(ms) || ms <= Date.now()) throw new Error('expiresAt must be a future ISO timestamp'); nextExpires = new Date(ms).toISOString(); }
      sets.push('expires_at = ?'); args.push(nextExpires);
    }
    if (nextKind === 'temporary_context' && !nextExpires) throw new Error('temporary_context requires expiresAt');
    if (patch.pinned !== undefined) { sets.push('pinned = ?'); args.push(patch.pinned ? 1 : 0); }
    if (sets.length) {
      sets.push('kind = ?', 'status = ?', 'updated_at = ?'); args.push(nextKind, nextStatus, now(), id);
      this.db.prepare(`UPDATE memory_entries SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      this.#version(this.#row(id), actor, 'owner edit');
    }
    return this.get(id);
  }
  approve(id, { actor = 'owner', reason = 'Owner approved memory' } = {}) {
    this.#expireDue(); const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status !== 'proposed') throw new Error(`memory is ${row.status}; only proposed memory can be approved`);
    const at = now();
    this.db.prepare("UPDATE memory_entries SET status='approved', approved_by=?, approved_at=?, rejection_reason=NULL, updated_at=? WHERE id=?").run(actor || 'owner', at, at, id);
    this.#version(this.#row(id), actor || 'owner', reason); return this.get(id);
  }
  reject(id, { actor = 'owner', reason } = {}) {
    const why = text(reason, 'reason', 2000, true);
    const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status !== 'proposed') throw new Error(`memory is ${row.status}; only proposed memory can be rejected`);
    this.db.prepare("UPDATE memory_entries SET status='rejected', rejection_reason=?, updated_at=? WHERE id=?").run(why, now(), id);
    this.#version(this.#row(id), actor || 'owner', why); return this.get(id);
  }
  delete(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status === 'deleted') return this.get(id);
    this.db.prepare("UPDATE memory_entries SET status='deleted', pinned=0, updated_at=? WHERE id=?").run(now(), id);
    this.#version(this.#row(id), actor || 'owner', 'soft deleted by owner'); return this.get(id);
  }
  resolve({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    this.#expireDue();
    return this.db.prepare(`SELECT * FROM memory_entries WHERE status = 'approved' AND (project_id = ? OR (project_id IS NULL AND scope = 'global_engineering')) ORDER BY pinned DESC, updated_at DESC`).all(projectId).map((r) => this.#view(r));
  }
  summary({ projectId = null } = {}) {
    const rows = this.list({ projectId, includeDeleted: true });
    const byStatus = {}; const byKind = {}; const byScope = {};
    for (const r of rows) { byStatus[r.status] = (byStatus[r.status] ?? 0) + 1; byKind[r.kind] = (byKind[r.kind] ?? 0) + 1; byScope[r.scope] = (byScope[r.scope] ?? 0) + 1; }
    return { total: rows.length, byStatus, byKind, byScope, pendingApproval: byStatus.proposed ?? 0, pinned: rows.filter((r) => r.pinned && r.status === 'approved').length };
  }
}

export const MEMORY_SCOPES = SCOPES;
export const MEMORY_KINDS = KINDS;
