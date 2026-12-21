// V5 Managed Preview / Computer Use — explicit scope, control ownership, manual
// takeover/handover and append-only events. No UI stream/automation claimed.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const PREVIEW_KINDS = ['browser','desktop','mobile_emulator','terminal','code_editor'];
export const PREVIEW_CLASSIFICATIONS = ['project_internal','project_confidential','local_only'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const list = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim() || v.length > 500)) throw new Error(`${name} must be an array of non-empty strings`);
  return [...new Set(value.map((v) => v.trim()))];
};

export class PreviewService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM preview_sessions WHERE id = ?').get(id) ?? null; }
  #events(id) {
    return this.db.prepare('SELECT * FROM preview_events WHERE session_id = ? ORDER BY created_at ASC, rowid ASC').all(id).map((e) => ({
      id: e.id, sessionId: e.session_id, type: e.type, actor: e.actor, detail: JSON.parse(e.detail_json || '{}'), createdAt: e.created_at,
    }));
  }
  #view(row, includeEvents = true) {
    if (!row) return null;
    const out = {
      id: row.id, projectId: row.project_id, title: row.title, previewKind: row.preview_kind, environment: row.environment,
      authorizedApplication: row.authorized_application ?? null, authorizedProfile: row.authorized_profile ?? null,
      authorizedDomains: JSON.parse(row.authorized_domains_json || '[]'), allowedOperations: JSON.parse(row.allowed_operations_json || '[]'),
      dataClassification: row.data_classification, status: row.status, controlOwner: row.control_owner, agentName: row.agent_name ?? null,
      currentOperation: row.current_operation ?? null, startedBy: row.started_by, lastActivityAt: row.last_activity_at,
      endedAt: row.ended_at ?? null, endedReason: row.ended_reason ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
      labels: { recordType: 'preview_control_state', streamingImplemented: false },
    };
    if (includeEvents) out.events = this.#events(row.id);
    return out;
  }
  #event(sessionId, type, actor, detail = {}) {
    this.db.prepare('INSERT INTO preview_events (id,session_id,type,actor,detail_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(`pe_${randomUUID().slice(0, 12)}`, sessionId, type, actor || 'owner', JSON.stringify(detail), now());
  }
  createSession({ projectId, title, previewKind = 'browser', environment = 'synthetic', authorizedApplication = null, authorizedProfile = null, authorizedDomains = [], allowedOperations = [], dataClassification = 'project_confidential', agentName = null, currentOperation = null, startedBy = 'owner' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (!PREVIEW_KINDS.includes(previewKind)) throw new Error('invalid preview kind');
    if (!PREVIEW_CLASSIFICATIONS.includes(dataClassification)) throw new Error('invalid data classification');
    const domains = list(authorizedDomains, 'authorizedDomains'); const ops = list(allowedOperations, 'allowedOperations');
    const app = text(authorizedApplication, 'authorizedApplication', 300); const profile = text(authorizedProfile, 'authorizedProfile', 200);
    if (previewKind === 'browser' && !domains.length) throw new Error('browser preview requires at least one authorized domain');
    if (['desktop','mobile_emulator'].includes(previewKind) && !app) throw new Error(`${previewKind} preview requires authorizedApplication`);
    const id = `ps_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO preview_sessions (id,project_id,title,preview_kind,environment,authorized_application,authorized_profile,authorized_domains_json,allowed_operations_json,data_classification,status,control_owner,agent_name,current_operation,started_by,last_activity_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, text(title, 'title', 240, true), previewKind, text(environment, 'environment', 120, true), app, profile, JSON.stringify(domains), JSON.stringify(ops), dataClassification, 'active', 'agent', text(agentName, 'agentName', 160), text(currentOperation, 'currentOperation', 500), startedBy || 'owner', at, at, at);
    this.#event(id, 'started', startedBy || 'owner', { previewKind, environment, authorizedDomains: domains, authorizedApplication: app, authorizedProfile: profile, dataClassification, agentName });
    return this.getSession(id);
  }
  getSession(id) { return this.#view(this.#row(id), true); }
  listSessions({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM preview_sessions WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY last_activity_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r, false));
  }
  #assertOpen(row) { if (['ended','revoked'].includes(row.status)) throw new Error(`preview session is ${row.status}; control state cannot change`); }
  #touch(id, at) { this.db.prepare('UPDATE preview_sessions SET last_activity_at=?, updated_at=? WHERE id=?').run(at, at, id); }
  takeover(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    this.#assertOpen(row); if (row.status === 'paused') throw new Error('preview session is paused; resume before takeover');
    if (row.control_owner === 'owner') throw new Error('owner already controls this preview');
    const at = now(); this.db.prepare("UPDATE preview_sessions SET status='owner_control', control_owner='owner', current_operation=NULL, last_activity_at=?, updated_at=? WHERE id=?").run(at, at, id);
    this.#event(id, 'owner_takeover', actor || 'owner', { previousAgent: row.agent_name ?? null, agentOperationsBlocked: true });
    return this.getSession(id);
  }
  returnControl(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    this.#assertOpen(row); if (row.status !== 'owner_control' || row.control_owner !== 'owner') throw new Error('owner does not currently hold control');
    const at = now(); this.db.prepare("UPDATE preview_sessions SET status='active', control_owner='agent', last_activity_at=?, updated_at=? WHERE id=?").run(at, at, id);
    this.#event(id, 'returned_control', actor || 'owner', { agentName: row.agent_name ?? null });
    return this.getSession(id);
  }
  pause(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found'); this.#assertOpen(row);
    if (row.status === 'paused') return this.getSession(id);
    this.db.prepare("UPDATE preview_sessions SET status='paused', updated_at=? WHERE id=?").run(now(), id);
    this.#event(id, 'paused', actor || 'owner', { previousStatus: row.status, controlOwner: row.control_owner });
    return this.getSession(id);
  }
  resume(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found'); this.#assertOpen(row);
    if (row.status !== 'paused') throw new Error('preview session is not paused');
    const next = row.control_owner === 'owner' ? 'owner_control' : 'active'; const at = now();
    this.db.prepare('UPDATE preview_sessions SET status=?, last_activity_at=?, updated_at=? WHERE id=?').run(next, at, at, id);
    this.#event(id, 'resumed', actor || 'owner', { controlOwner: row.control_owner, status: next });
    return this.getSession(id);
  }
  addInstruction(id, { instruction, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found'); this.#assertOpen(row);
    if (row.status === 'paused') throw new Error('preview session is paused; resume before sending an instruction');
    const textValue = text(instruction, 'instruction', 4000, true); const at = now();
    this.db.prepare('UPDATE preview_sessions SET current_operation=?, last_activity_at=?, updated_at=? WHERE id=?').run(textValue.slice(0, 500), at, at, id);
    this.#event(id, 'instruction', actor || 'owner', { instruction: textValue, controlOwner: row.control_owner });
    return this.getSession(id);
  }
  end(id, { actor = 'owner', reason = null } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.status === 'ended') return this.getSession(id);
    if (row.status === 'revoked') throw new Error('revoked preview session cannot be ended');
    const at = now(); this.db.prepare("UPDATE preview_sessions SET status='ended', ended_at=?, ended_reason=?, updated_at=? WHERE id=?").run(at, text(reason, 'reason', 1000), at, id);
    this.#event(id, 'ended', actor || 'owner', { reason });
    return this.getSession(id);
  }
  revoke(id, { reason, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.status === 'revoked') return this.getSession(id);
    const why = text(reason, 'reason', 1000, true); const at = now();
    this.db.prepare("UPDATE preview_sessions SET status='revoked', control_owner='owner', ended_at=?, ended_reason=?, updated_at=? WHERE id=?").run(at, why, at, id);
    this.#event(id, 'revoked', actor || 'owner', { reason: why });
    return this.getSession(id);
  }
  assertAgentCanOperate(id, { agent } = {}) {
    const row = this.#row(id); if (!row) throw new Error('preview session not found');
    if (row.status !== 'active' || row.control_owner !== 'agent') throw new Error(`agent cannot operate: session is ${row.status} with control owner ${row.control_owner}`);
    if (!agent || (row.agent_name && row.agent_name !== agent)) throw new Error('agent is not authorized for this preview session');
    return { valid: true, sessionId: id, projectId: row.project_id, agent };
  }
}
