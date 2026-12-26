// shall-product — V3.0 owner-facing product records layered on the single
// authoritative prompt_runs queue/scheduler. This module never schedules or
// executes work itself; it adds conversation, backlog, verified-scope progress
// and owner-action metadata around the existing durable prompt runs.
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
export * from './v4.js';
export * from './proactive.js';
export * from './proactiveWebhook.js';
export * from './proactiveOsNotify.js';
export * from './goals.js';
export * from './missions.js';
export * from './reality.js';
export * from './autopilot.js';
export * from './handoff.js';
export * from './memory.js';
export * from './specs.js';
export * from './contextGraph.js';
export * from './challenger.js';
export * from './templates.js';
export * from './modelEvolution.js';
export * from './health.js';
export * from './variants.js';
export * from './syntheticUsers.js';
export * from './outcomeEconomics.js';
export * from './productIntelligence.js';
export * from './designStudio.js';
export * from './previews.js';
export * from './computeNetwork.js';
export * from './commercialReadiness.js';

export const BACKLOG_SCOPE_TYPES = Object.freeze([
  'owner', 'workspace', 'project', 'repository', 'team', 'agent', 'initiative', 'custom',
]);

export const STATUS_CATEGORIES = Object.freeze({
  in_progress: Object.freeze({ label: 'In Progress', lightSurface: '#E0F2FE', lightAccent: '#38BDF8', lightText: '#075985', darkSurface: '#0c2b3d', darkAccent: '#38BDF8', darkText: '#b9e6ff' }),
  done: Object.freeze({ label: 'Done', lightSurface: '#DCFCE7', lightAccent: '#22C55E', lightText: '#166534', darkSurface: '#0d2a1b', darkAccent: '#22C55E', darkText: '#b8f4cd' }),
  blocked: Object.freeze({ label: 'Blocked', lightSurface: '#FEE2E2', lightAccent: '#EF4444', lightText: '#991B1B', darkSurface: '#331315', darkAccent: '#EF4444', darkText: '#ffc7c7' }),
  pending: Object.freeze({ label: 'Pending', lightSurface: '#F3F4F6', lightAccent: '#9CA3AF', lightText: '#374151', darkSurface: '#25272b', darkAccent: '#9CA3AF', darkText: '#d9dee7' }),
  action_required: Object.freeze({ label: 'Action Required From Me', lightSurface: '#FFEDD5', lightAccent: '#F97316', lightText: '#9A3412', darkSurface: '#3a2212', darkAccent: '#F97316', darkText: '#ffd3b0' }),
});

export const SUPPLEMENTAL_STATUS_LABELS = Object.freeze({
  queued: 'Queued', waiting: 'Waiting for capacity', cancelled: 'Cancelled', failed: 'Failed',
  blocked: 'Blocked', running: 'In progress', completed: 'Done', paused: 'Paused', scheduled: 'Scheduled',
});

function nowIso() { return new Date().toISOString(); }
function newId(prefix) { return `${prefix}_${randomUUID().slice(0, 12)}`; }
function nonEmpty(value, name, max = 500) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  if (value.length > max) throw new Error(`${name} exceeds ${max} characters`);
  return value.trim();
}
function optionalText(value, max = 500) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new Error('expected text value');
  if (value.length > max) throw new Error(`text exceeds ${max} characters`);
  return value;
}
function parseJson(text, fallback) { try { return JSON.parse(text); } catch { return fallback; } }

// ---------------------------------------------------------------------------
// Owner-facing status mapping. Underlying states are preserved in `status`.
// ---------------------------------------------------------------------------
export function ownerCategoryFor(status, openActions = 0) {
  if (openActions > 0 && !['completed', 'cancelled'].includes(status)) return 'action_required';
  if (status === 'running') return 'in_progress';
  if (status === 'completed') return 'done';
  if (status === 'failed' || status === 'blocked') return 'blocked';
  if (status === 'cancelled') return 'cancelled';
  return 'pending';
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------
export class ConversationService {
  constructor(db) { this.db = db; }

  #row(id, projectId) {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ? AND project_id = ?').get(id, projectId);
    return row ?? null;
  }

  #view(row) {
    if (!row) return null;
    const count = this.db.prepare('SELECT COUNT(*) c, MAX(created_at) last FROM prompt_runs WHERE conversation_id = ?').get(row.id);
    return {
      id: row.id, projectId: row.project_id, title: row.title, pinned: Boolean(row.pinned),
      archived: Boolean(row.archived), folder: row.folder ?? null, temporary: Boolean(row.temporary),
      createdAt: row.created_at, updatedAt: row.updated_at, lastMessageAt: row.last_message_at ?? count.last ?? null,
      lastReadAt: row.last_read_at ?? null, deletedAt: row.deleted_at ?? null, messageCount: count.c ?? 0,
    };
  }

  create({ projectId, title = 'New chat', temporary = false, folder = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const id = newId('conv');
    const cleanTitle = title == null || !String(title).trim() ? 'New chat' : String(title).trim().slice(0, 160);
    this.db.prepare('INSERT INTO conversations (id, project_id, title, temporary, folder) VALUES (?,?,?,?,?)')
      .run(id, projectId, cleanTitle, temporary ? 1 : 0, folder ?? null);
    return this.get(id, projectId);
  }

  ensure({ id, projectId, title = 'New chat' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (id) {
      const existing = this.#row(id, projectId);
      if (existing) return this.#view(existing);
      const other = this.db.prepare('SELECT id, project_id FROM conversations WHERE id = ?').get(id);
      if (other && other.project_id !== projectId) throw new Error('conversation belongs to another project');
      this.db.prepare('INSERT INTO conversations (id, project_id, title) VALUES (?,?,?)').run(id, projectId, String(title || 'New chat').slice(0, 160));
      return this.get(id, projectId);
    }
    return this.create({ projectId, title });
  }

  get(id, projectId) { return this.#view(this.#row(id, projectId)); }

  list({ projectId, includeArchived = false, includeDeleted = false, search = null } = {}) {
    if (!projectId) throw new Error('projectId is required');
    let sql = 'SELECT * FROM conversations WHERE project_id = ?';
    const args = [projectId];
    if (!includeDeleted) sql += ' AND deleted_at IS NULL';
    if (!includeArchived) sql += ' AND archived = 0';
    sql += ' ORDER BY pinned DESC, COALESCE(last_message_at, updated_at) DESC';
    let rows = this.db.prepare(sql).all(...args).map((r) => this.#view(r));
    if (search && String(search).trim()) {
      const needle = String(search).trim().toLowerCase();
      const q = `%${needle}%`;
      rows = rows.filter((r) => r.title.toLowerCase().includes(needle)
        || this.db.prepare("SELECT 1 FROM prompt_runs WHERE conversation_id = ? AND (LOWER(prompt_text) LIKE ? OR LOWER(COALESCE(title,'')) LIKE ?) LIMIT 1").get(r.id, q, q));
    }
    return rows;
  }

  update(id, projectId, patch = {}) {
    const row = this.#row(id, projectId);
    if (!row) throw new Error('conversation not found');
    const sets = []; const args = [];
    if (patch.title !== undefined) { sets.push('title = ?'); args.push(nonEmpty(String(patch.title), 'title', 160)); }
    if (patch.pinned !== undefined) { sets.push('pinned = ?'); args.push(patch.pinned ? 1 : 0); }
    if (patch.archived !== undefined) { sets.push('archived = ?'); args.push(patch.archived ? 1 : 0); }
    if (patch.folder !== undefined) { sets.push('folder = ?'); args.push(patch.folder == null ? null : String(patch.folder).slice(0, 80)); }
    if (patch.temporary !== undefined) { sets.push('temporary = ?'); args.push(patch.temporary ? 1 : 0); }
    if (patch.lastReadAt !== undefined) { sets.push('last_read_at = ?'); args.push(patch.lastReadAt == null ? null : String(patch.lastReadAt)); }
    sets.push('updated_at = ?'); args.push(nowIso());
    args.push(id, projectId);
    this.db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...args);
    return this.get(id, projectId);
  }

  delete(id, projectId) {
    const row = this.#row(id, projectId);
    if (!row) throw new Error('conversation not found');
    this.db.prepare('UPDATE conversations SET deleted_at = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(nowIso(), nowIso(), id, projectId);
    return { id, deleted: true, recoverable: true };
  }

  restore(id, projectId) {
    const row = this.#row(id, projectId);
    if (!row) throw new Error('conversation not found');
    this.db.prepare('UPDATE conversations SET deleted_at = NULL, archived = 0, updated_at = ? WHERE id = ? AND project_id = ?').run(nowIso(), id, projectId);
    return this.get(id, projectId);
  }

  markMessage(id, projectId, { titleHint = null } = {}) {
    const at = nowIso();
    const row = this.#row(id, projectId);
    if (!row) throw new Error('conversation not found');
    const sets = ['updated_at = ?', 'last_message_at = ?']; const args = [at, at];
    if (titleHint && row.title === 'New chat') { sets.push('title = ?'); args.push(String(titleHint).trim().slice(0, 100) || 'New chat'); }
    args.push(id, projectId);
    this.db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ? AND project_id = ?`).run(...args);
    return this.get(id, projectId);
  }

  messages(id, projectId, { limit = 200 } = {}) {
    if (!this.#row(id, projectId)) throw new Error('conversation not found');
    const rows = this.db.prepare(
      'SELECT * FROM prompt_runs WHERE conversation_id = ? AND project_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?'
    ).all(id, projectId, Math.max(1, Math.min(500, Number(limit) || 200)));
    return rows.map((r) => ({
      ...r, steps: parseJson(r.steps_json || '[]', []), attachments: [],
    }));
  }
}

// ---------------------------------------------------------------------------
// Named backlogs — metadata over prompt_runs, never a second queue.
// ---------------------------------------------------------------------------
export class BacklogService {
  constructor(db) { this.db = db; }
  #view(row) {
    if (!row) return null;
    const counts = this.db.prepare('SELECT status, COUNT(*) c FROM prompt_runs WHERE backlog_id = ? GROUP BY status').all(row.id);
    return {
      id: row.id, name: row.name, scopeType: row.scope_type, scopeId: row.scope_id ?? null,
      description: row.description ?? null, position: row.position, archivedAt: row.archived_at ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.c])),
      total: counts.reduce((n, c) => n + c.c, 0),
    };
  }
  ensureDefault() {
    this.db.prepare("INSERT OR IGNORE INTO backlogs (id,name,scope_type,scope_id,description,position) VALUES ('bl_general','General','workspace','w_shall','Default backlog for owner instructions',0)").run();
    return 'bl_general';
  }
  create({ name, scopeType = 'workspace', scopeId = null, description = null } = {}) {
    const cleanName = nonEmpty(name, 'name', 120);
    if (!BACKLOG_SCOPE_TYPES.includes(scopeType)) throw new Error(`scopeType must be one of ${BACKLOG_SCOPE_TYPES.join(', ')}`);
    const dup = this.db.prepare("SELECT id FROM backlogs WHERE name = ? AND scope_type = ? AND IFNULL(scope_id,'') = IFNULL(?,'') AND archived_at IS NULL").get(cleanName, scopeType, scopeId);
    if (dup) throw new Error('a backlog with that name already exists in this scope');
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position),0) p FROM backlogs WHERE scope_type = ? AND IFNULL(scope_id,'') = IFNULL(?,'')").get(scopeType, scopeId).p ?? 0) + 1;
    const id = newId('bl');
    const at = nowIso();
    this.db.prepare('INSERT INTO backlogs (id,name,scope_type,scope_id,description,position,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, cleanName, scopeType, scopeId, optionalText(description, 500), pos, at, at);
    return this.get(id);
  }
  get(id) { return this.#view(this.db.prepare('SELECT * FROM backlogs WHERE id = ?').get(id)); }
  list({ scopeType = null, scopeId = null, includeArchived = false } = {}) {
    let sql = 'SELECT * FROM backlogs WHERE 1=1'; const args = [];
    if (scopeType != null) { sql += ' AND scope_type = ?'; args.push(scopeType); }
    if (scopeId != null) { sql += ' AND scope_id = ?'; args.push(scopeId); }
    if (!includeArchived) sql += ' AND archived_at IS NULL';
    sql += ' ORDER BY position ASC, created_at ASC';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  update(id, patch = {}) {
    const row = this.db.prepare('SELECT * FROM backlogs WHERE id = ?').get(id);
    if (!row) throw new Error('backlog not found');
    const sets = []; const args = [];
    if (patch.name !== undefined) { sets.push('name = ?'); args.push(nonEmpty(patch.name, 'name', 120)); }
    if (patch.description !== undefined) { sets.push('description = ?'); args.push(optionalText(patch.description, 500)); }
    if (patch.position !== undefined) { sets.push('position = ?'); args.push(Math.max(0, Number(patch.position) || 0)); }
    if (patch.archived !== undefined) { sets.push('archived_at = ?'); args.push(patch.archived ? nowIso() : null); }
    if (!sets.length) return this.get(id);
    sets.push('updated_at = ?'); args.push(nowIso(), id);
    this.db.prepare(`UPDATE backlogs SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.get(id);
  }
  restore(id) { return this.update(id, { archived: false }); }
  reorder(ids) {
    if (!Array.isArray(ids) || ids.length === 0) throw new Error('ids array is required');
    const run = this.db.prepare('UPDATE backlogs SET position = ?, updated_at = ? WHERE id = ?');
    const at = nowIso();
    this.db.exec('BEGIN IMMEDIATE');
    try { ids.forEach((id, index) => run.run(index, at, id)); this.db.exec('COMMIT'); }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return ids.map((id) => this.get(id));
  }
  delete(id) {
    if (id === 'bl_general') throw new Error('the default General backlog cannot be deleted (archive it instead)');
    const row = this.db.prepare('SELECT id FROM backlogs WHERE id = ?').get(id);
    if (!row) throw new Error('backlog not found');
    this.ensureDefault();
    const moved = this.db.prepare('UPDATE prompt_runs SET backlog_id = ? WHERE backlog_id = ?').run('bl_general', id).changes;
    this.db.prepare('DELETE FROM backlogs WHERE id = ?').run(id);
    return { id, deleted: true, movedPromptsTo: 'bl_general', movedPrompts: moved };
  }
  movePrompt(promptId, backlogId) {
    if (!this.db.prepare('SELECT id FROM prompt_runs WHERE id = ?').get(promptId)) throw new Error('prompt not found');
    const backlog = this.db.prepare('SELECT id, archived_at FROM backlogs WHERE id = ?').get(backlogId);
    if (!backlog) throw new Error('backlog not found');
    if (backlog.archived_at) throw new Error('cannot move a prompt into an archived backlog');
    this.db.prepare('UPDATE prompt_runs SET backlog_id = ?, updated_at = ? WHERE id = ?').run(backlogId, nowIso(), promptId);
    return this.get(backlogId);
  }
  items({ backlogId = null, projectId = null, includeArchived = false, limit = 500 } = {}) {
    let sql = `SELECT p.*, b.name AS backlog_name FROM prompt_runs p LEFT JOIN backlogs b ON b.id = p.backlog_id WHERE 1=1`;
    const args = [];
    if (backlogId) { sql += ' AND p.backlog_id = ?'; args.push(backlogId); }
    if (projectId) { sql += ' AND p.project_id = ?'; args.push(projectId); }
    if (!includeArchived) sql += ' AND (b.archived_at IS NULL OR b.id IS NULL)';
    sql += ' ORDER BY p.position ASC, p.created_at ASC LIMIT ?';
    args.push(Math.max(1, Math.min(2000, Number(limit) || 500)));
    return this.db.prepare(sql).all(...args).map((r) => ({
      id: r.id, title: r.title?.trim() || r.prompt_text.slice(0, 90), promptText: r.prompt_text, projectId: r.project_id,
      backlogId: r.backlog_id, backlogName: r.backlog_name ?? null, parentPromptId: r.parent_prompt_id ?? null,
      conversationId: r.conversation_id ?? null, status: r.status, ownerCategory: ownerCategoryFor(r.status),
      priority: r.priority, position: r.position, mode: r.mode, role: r.role ?? r.requested_role ?? null,
      model: r.model ?? null, provider: r.provider ?? null, scheduledFor: r.scheduled_for ?? null,
      dependencies: parseJson(r.dependencies_json || '[]', []), createdAt: r.created_at, updatedAt: r.updated_at ?? r.completed_at ?? r.created_at,
      version: r.version ?? 1, error: r.error ?? null,
    }));
  }
}

// ---------------------------------------------------------------------------
// Evidence-based progress. Only verified acceptance criteria with evidence
// earn completion credit. No model-reported optimism enters this calculation.
// ---------------------------------------------------------------------------
export class ProgressService {
  constructor(db) { this.db = db; }

  #prompt(promptId, projectId = null) {
    const row = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
    if (!row) throw new Error('prompt not found');
    if (projectId != null && row.project_id !== projectId) throw new Error('prompt not found in the explicit project');
    return row;
  }
  #criterion(id, projectId = null) {
    const row = this.db.prepare('SELECT * FROM acceptance_criteria WHERE id = ?').get(id);
    if (!row) throw new Error('acceptance criterion not found');
    if (projectId != null && row.project_id !== projectId) throw new Error('acceptance criterion not found in the explicit project');
    return row;
  }
  #view(row) {
    return {
      id: row.id, promptId: row.prompt_id, projectId: row.project_id, criterion: row.criterion,
      whyItMatters: row.why_it_matters ?? null, weight: row.weight, baselineWeight: row.baseline_weight,
      status: row.status, evidence: row.evidence ?? null, verifiedBy: row.verified_by ?? null,
      verifiedAt: row.verified_at ?? null, scopeState: row.scope_state, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #event(promptId, criterionId, kind, details = {}) {
    this.db.prepare('INSERT INTO progress_scope_events (id,prompt_id,criterion_id,kind,details_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(newId('pse'), promptId, criterionId ?? null, kind, JSON.stringify(details), nowIso());
  }
  addCriteria(promptId, { projectId = null, criteria = [] } = {}) {
    const prompt = this.#prompt(promptId, projectId);
    if (!Array.isArray(criteria) || criteria.length === 0) throw new Error('criteria array is required');
    const insert = this.db.prepare(
      `INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,why_it_matters,weight,baseline_weight,status,scope_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    );
    const at = nowIso(); const ids = [];
    for (const c of criteria) {
      if (!c || typeof c !== 'object') throw new Error('each criterion must be an object');
      const text = nonEmpty(c.criterion, 'criterion', 500);
      const weight = Number(c.weight ?? 1);
      if (!Number.isFinite(weight) || weight <= 0 || weight > 1000) throw new Error('criterion weight must be between 0 and 1000');
      const id = newId('ac');
      const baseline = c.addedScope === true ? 0 : weight;
      insert.run(id, promptId, prompt.project_id, text, optionalText(c.whyItMatters ?? c.why ?? null, 1000), weight, baseline, 'pending', c.addedScope === true ? 'added' : 'current', at, at);
      this.#event(promptId, id, c.addedScope === true ? 'scope_added' : 'scope_baseline', { criterion: text, weight });
      ids.push(id);
    }
    this.db.prepare('UPDATE prompt_runs SET updated_at = ? WHERE id = ?').run(at, promptId);
    return ids.map((id) => this.#view(this.#criterion(id)));
  }
  listCriteria(promptId, { projectId = null } = {}) {
    this.#prompt(promptId, projectId);
    return this.db.prepare("SELECT * FROM acceptance_criteria WHERE prompt_id = ? ORDER BY created_at ASC, rowid ASC").all(promptId).map((r) => this.#view(r));
  }
  verifyCriterion(criterionId, { projectId = null, evidence, verifiedBy = 'owner' } = {}) {
    const row = this.#criterion(criterionId, projectId);
    if (row.scope_state === 'removed') throw new Error('cannot verify a removed criterion');
    const ev = nonEmpty(evidence, 'evidence', 4000);
    const by = nonEmpty(String(verifiedBy ?? ''), 'verifiedBy', 160);
    const at = nowIso();
    this.db.prepare("UPDATE acceptance_criteria SET status = 'verified', evidence = ?, verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?")
      .run(ev, by, at, at, criterionId);
    this.#event(row.prompt_id, criterionId, 'verified', { evidence: ev, verifiedBy: by });
    return this.#view(this.#criterion(criterionId));
  }
  reopenCriterion(criterionId, { projectId = null, reason = 'reopened by owner' } = {}) {
    const row = this.#criterion(criterionId, projectId);
    const at = nowIso();
    this.db.prepare("UPDATE acceptance_criteria SET status = 'in_progress', evidence = NULL, verified_by = NULL, verified_at = NULL, updated_at = ? WHERE id = ?")
      .run(at, criterionId);
    this.#event(row.prompt_id, criterionId, 'reopened', { reason, previousEvidence: row.evidence ?? null });
    return this.#view(this.#criterion(criterionId));
  }
  removeScope(criterionId, { projectId = null, reason = 'removed from approved scope' } = {}) {
    const row = this.#criterion(criterionId, projectId);
    if (row.scope_state === 'removed') return this.#view(row);
    const at = nowIso();
    this.db.prepare("UPDATE acceptance_criteria SET scope_state = 'removed', updated_at = ? WHERE id = ?").run(at, criterionId);
    this.#event(row.prompt_id, criterionId, 'scope_removed', { reason, weight: row.weight, wasVerified: row.status === 'verified' });
    return this.#view(this.#criterion(criterionId));
  }
  setCriterionWeight(criterionId, { projectId = null, weight, reason = 'weight changed by owner' } = {}) {
    const row = this.#criterion(criterionId, projectId);
    const w = Number(weight);
    if (!Number.isFinite(w) || w <= 0 || w > 1000) throw new Error('criterion weight must be between 0 and 1000');
    const at = nowIso();
    this.db.prepare('UPDATE acceptance_criteria SET weight = ?, updated_at = ? WHERE id = ?').run(w, at, criterionId);
    this.#event(row.prompt_id, criterionId, 'weight_changed', { from: row.weight, to: w, reason });
    return this.#view(this.#criterion(criterionId));
  }
  setStatus(criterionId, { projectId = null, status, reason = null } = {}) {
    const row = this.#criterion(criterionId, projectId);
    if (!['pending','in_progress','verified','failed','blocked'].includes(status)) throw new Error('invalid criterion status');
    if (status === 'verified') throw new Error('verification requires evidence through verifyCriterion');
    const at = nowIso();
    this.db.prepare('UPDATE acceptance_criteria SET status = ?, updated_at = ? WHERE id = ?').run(status, at, criterionId);
    this.#event(row.prompt_id, criterionId, 'status_changed', { from: row.status, to: status, reason });
    return this.#view(this.#criterion(criterionId));
  }
  events(promptId, { projectId = null } = {}) {
    this.#prompt(promptId, projectId);
    return this.db.prepare('SELECT * FROM progress_scope_events WHERE prompt_id = ? ORDER BY created_at ASC, rowid ASC').all(promptId).map((e) => ({
      id: e.id, promptId: e.prompt_id, criterionId: e.criterion_id ?? null, kind: e.kind, details: parseJson(e.details_json, {}), createdAt: e.created_at,
    }));
  }
  summary(promptId, { projectId = null } = {}) {
    const prompt = this.#prompt(promptId, projectId);
    const criteria = this.listCriteria(promptId, { projectId: prompt.project_id });
    const current = criteria.filter((c) => c.scopeState !== 'removed');
    const totalWeight = current.reduce((n, c) => n + Number(c.weight), 0);
    const verifiedWeight = current.filter((c) => c.status === 'verified').reduce((n, c) => n + Number(c.weight), 0);
    const baselineWeight = criteria.reduce((n, c) => n + Number(c.baselineWeight), 0);
    const addedWeight = criteria.filter((c) => c.scopeState === 'added').reduce((n, c) => n + Number(c.weight), 0);
    const removedWeight = criteria.filter((c) => c.scopeState === 'removed').reduce((n, c) => n + Number(c.baselineWeight), 0);
    const measuring = totalWeight > 0;
    const percent = measuring ? Math.round((verifiedWeight / totalWeight) * 10000) / 100 : null;
    const openActions = this.db.prepare("SELECT COUNT(*) c FROM action_items WHERE prompt_id = ? AND status = 'open'").get(promptId).c;
    const category = ownerCategoryFor(prompt.status, openActions);
    return {
      promptId, projectId: prompt.project_id, status: prompt.status, ownerCategory: category,
      label: measuring ? (percent === 100 ? 'Done — all scope verified' : `${percent}% verified`) : 'Assessing scope — progress not yet measurable',
      measuring, percent, totalWeight, verifiedWeight, remainingWeight: totalWeight - verifiedWeight,
      baselineWeight, addedWeight, removedWeight, scopeChanged: addedWeight > 0 || removedWeight > 0,
      criteriaCount: criteria.length, verifiedCount: current.filter((c) => c.status === 'verified').length,
      openActions, criteria, events: this.events(promptId),
    };
  }
  listProgress({ projectId = null, backlogId = null, conversationId = null, categories = null, filters = {} } = {}) {
    let sql = `SELECT p.*, COALESCE((SELECT COUNT(*) FROM action_items a WHERE a.prompt_id = p.id AND a.status='open'),0) AS open_actions
      FROM prompt_runs p WHERE 1=1`;
    const args = [];
    if (projectId) { sql += ' AND p.project_id = ?'; args.push(projectId); }
    if (backlogId) { sql += ' AND p.backlog_id = ?'; args.push(backlogId); }
    if (conversationId) { sql += ' AND p.conversation_id = ?'; args.push(conversationId); }
    sql += ' ORDER BY p.created_at DESC, p.rowid DESC LIMIT 2000';
    let rows = this.db.prepare(sql).all(...args);
    const f = filters;
    if (f.priority) { const v = String(f.priority).toLowerCase(); rows = rows.filter((r) => r.priority === v); }
    if (f.agent) { const q = `%${String(f.agent).toLowerCase()}%`; rows = rows.filter((r) => String(r.role ?? r.requested_role ?? '').toLowerCase().includes(q)); }
    if (f.model) { const q = `%${String(f.model).toLowerCase()}%`; rows = rows.filter((r) => String(r.model ?? '').toLowerCase().includes(q)); }
    if (f.provider) { const q = `%${String(f.provider).toLowerCase()}%`; rows = rows.filter((r) => String(r.provider ?? '').toLowerCase().includes(q)); }
    if (f.q) { const q = String(f.q).toLowerCase(); rows = rows.filter((r) => `${r.title ?? ''} ${r.prompt_text}`.toLowerCase().includes(q)); }
    if (f.from) { rows = rows.filter((r) => String(r.created_at) >= String(f.from)); }
    if (f.to) { rows = rows.filter((r) => String(r.created_at) <= String(f.to)); }
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Propagate child evidence states to parent prompts so a blocked subtask is still discoverable.
    const inherited = new Map(rows.map((r) => [r.id, new Set([ownerCategoryFor(r.status, r.open_actions)])]));
    const visits = new Set();
    const propagate = (row) => {
      if (!row || visits.has(row.id)) return inherited.get(row?.id) ?? new Set();
      visits.add(row.id);
      const set = inherited.get(row.id) ?? new Set([ownerCategoryFor(row.status, row.open_actions)]);
      for (const child of rows.filter((r) => r.parent_prompt_id === row.id)) {
        for (const c of propagate(child)) set.add(c);
      }
      inherited.set(row.id, set);
      return set;
    };
    for (const r of rows) propagate(r);
    const items = [];
    const counts = { all: rows.length, in_progress: 0, done: 0, blocked: 0, pending: 0, action_required: 0, cancelled: 0 };
    for (const r of rows) {
      const set = inherited.get(r.id);
      const cats = [...set];
      for (const c of cats) if (counts[c] !== undefined) counts[c]++;
      const sum = this.summary(r.id, { projectId: r.project_id });
      items.push({
        id: r.id, projectId: r.project_id, title: r.title?.trim() || r.prompt_text.trim().slice(0, 100) || 'Untitled prompt',
        promptText: r.prompt_text, status: r.status, ownerCategory: sum.ownerCategory, categories: cats,
        percent: sum.percent, measuring: sum.measuring, label: sum.label, baselineWeight: sum.baselineWeight,
        totalWeight: sum.totalWeight, verifiedWeight: sum.verifiedWeight, addedWeight: sum.addedWeight, removedWeight: sum.removedWeight,
        scopeChanged: sum.scopeChanged, criteriaCount: sum.criteriaCount, verifiedCount: sum.verifiedCount,
        openActions: sum.openActions, backlogId: r.backlog_id, conversationId: r.conversation_id ?? null,
        parentPromptId: r.parent_prompt_id ?? null, priority: r.priority, mode: r.mode, role: r.role ?? r.requested_role ?? null,
        model: r.model ?? null, provider: r.provider ?? null, scheduledFor: r.scheduled_for ?? null,
        dependencies: parseJson(r.dependencies_json || '[]', []), createdAt: r.created_at,
        updatedAt: r.updated_at ?? r.completed_at ?? r.created_at, startedAt: r.started_at ?? null,
        completedAt: r.completed_at ?? null, error: r.error ?? null, conversationTitle: (() => {
          const c = this.db.prepare('SELECT title FROM conversations WHERE id = ?').get(r.conversation_id);
          return c?.title ?? null;
        })(),
      });
    }
    const wanted = categories == null ? null : (Array.isArray(categories) ? categories : String(categories).split(',').map((v) => v.trim()).filter(Boolean));
    const filtered = wanted && wanted.length && !wanted.includes('all') ? items.filter((i) => wanted.some((c) => i.categories.includes(c))) : items;
    return { prompts: filtered, counts };
  }
}

// ---------------------------------------------------------------------------
// Action Required Center
// ---------------------------------------------------------------------------
export class ActionCenterService {
  constructor(db) { this.db = db; }
  #view(row) {
    if (!row) return null;
    const prompt = row.prompt_id ? this.db.prepare('SELECT title, prompt_text, status FROM prompt_runs WHERE id = ?').get(row.prompt_id) : null;
    return {
      id: row.id, projectId: row.project_id, promptId: row.prompt_id ?? null,
      promptTitle: prompt ? (prompt.title?.trim() || prompt.prompt_text.trim().slice(0, 80)) : null,
      title: row.title, kind: row.kind, detail: row.detail ?? null, requestedBy: row.requested_by ?? null,
      options: parseJson(row.options_json || '[]', []), status: row.status,
      requiresReauthentication: Boolean(row.requires_reauthentication), resolution: parseJson(row.resolution_json || 'null', null),
      createdAt: row.created_at, resolvedAt: row.resolved_at ?? null, resolvedBy: row.resolved_by ?? null,
    };
  }
  create({ projectId, promptId = null, title, kind = 'decision', detail = null, requestedBy = 'agent', options = [], requiresReauthentication = false } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (promptId) {
      const p = this.db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(promptId);
      if (!p || p.project_id !== projectId) throw new Error('prompt not found in the explicit project');
    }
    if (!Array.isArray(options)) throw new Error('options must be an array');
    const id = newId('act');
    this.db.prepare(`INSERT INTO action_items (id,project_id,prompt_id,title,kind,detail,requested_by,options_json,requires_reauthentication) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, projectId, promptId, nonEmpty(title, 'title', 240), nonEmpty(kind, 'kind', 60), optionalText(detail, 4000), optionalText(requestedBy, 120), JSON.stringify(options), requiresReauthentication ? 1 : 0);
    return this.get(id);
  }
  get(id) { return this.#view(this.db.prepare('SELECT * FROM action_items WHERE id = ?').get(id)); }
  list({ projectId = null, status = 'open', promptId = null } = {}) {
    let sql = 'SELECT * FROM action_items WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (promptId) { sql += ' AND prompt_id = ?'; args.push(promptId); }
    if (status && status !== 'all') { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  resolve(id, { status = 'resolved', resolution = null, resolvedBy = 'owner' } = {}) {
    if (!['resolved', 'rejected', 'deferred', 'expired'].includes(status)) throw new Error('invalid action resolution status');
    const row = this.db.prepare('SELECT * FROM action_items WHERE id = ?').get(id);
    if (!row) throw new Error('action item not found');
    if (row.status !== 'open') throw new Error(`action item is already ${row.status}`);
    const at = nowIso();
    this.db.prepare('UPDATE action_items SET status = ?, resolution_json = ?, resolved_at = ?, resolved_by = ? WHERE id = ?')
      .run(status, JSON.stringify({ value: resolution ?? null, note: resolution?.note ?? null }), at, resolvedBy, id);
    if (row.prompt_id) this.db.prepare('UPDATE prompt_runs SET updated_at = ? WHERE id = ?').run(at, row.prompt_id);
    return this.get(id);
  }
  reopen(id) {
    const row = this.db.prepare('SELECT * FROM action_items WHERE id = ?').get(id);
    if (!row) throw new Error('action item not found');
    this.db.prepare("UPDATE action_items SET status = 'open', resolution_json = NULL, resolved_at = NULL, resolved_by = NULL WHERE id = ?").run(id);
    return this.get(id);
  }
  counts({ projectId = null } = {}) {
    const rows = this.db.prepare("SELECT project_id, COUNT(*) c FROM action_items WHERE status = 'open' GROUP BY project_id").all();
    return { open: rows.reduce((n, r) => n + r.c, 0), byProject: Object.fromEntries(rows.map((r) => [r.project_id, r.c])) };
  }
}

// ---------------------------------------------------------------------------
// Prompt content edits preserve history. A running prompt is never silently
// rewritten: the edit is stored as a traceable child follow-up prompt.
// ---------------------------------------------------------------------------
export class PromptRevisionService {
  constructor(db) { this.db = db; }
  #prompt(id, projectId) {
    const row = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    if (!row) throw new Error('prompt not found');
    if (projectId != null && row.project_id !== projectId) throw new Error('prompt not found in the explicit project');
    return row;
  }
  revisions(promptId, { projectId = null } = {}) {
    this.#prompt(promptId, projectId);
    return this.db.prepare('SELECT * FROM prompt_revisions WHERE prompt_id = ? ORDER BY version ASC, rowid ASC').all(promptId).map((r) => ({
      id: r.id, promptId: r.prompt_id, version: r.version, title: r.title, promptText: r.prompt_text, changedBy: r.changed_by, createdAt: r.created_at,
    }));
  }
  edit(promptId, { projectId = null, promptText = null, title = undefined, changedBy = 'owner', conversationId = null } = {}) {
    const row = this.#prompt(promptId, projectId);
    const text = promptText == null ? row.prompt_text : nonEmpty(promptText, 'promptText', 20000);
    if (text === row.prompt_text && (title === undefined || title === row.title)) return { prompt: row, changed: false, followUp: false };
    if (row.status === 'running' || row.status === 'waiting') {
      // Historical instruction is immutable. Append a child follow-up instruction
      // in the same conversation; scheduler will execute it through the same queue.
      const childId = newId('pr');
      const pos = (this.db.prepare("SELECT COALESCE(MAX(position),0) p FROM prompt_runs WHERE project_id = ?").get(row.project_id).p ?? 0) + 1;
      const childConversation = conversationId ?? row.conversation_id ?? null;
      this.db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, title, priority, position, mode, role, requested_role, backlog_id, conversation_id, parent_prompt_id, dependencies_json, context_json, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        childId, row.project_id, text, title === undefined ? null : optionalText(title, 240), row.priority, pos, row.mode, row.role, row.requested_role,
        row.backlog_id ?? 'bl_general', childConversation, promptId, JSON.stringify([promptId]), row.context_json, nowIso(), nowIso(),
      );
      this.db.prepare('INSERT INTO prompt_revisions (id,prompt_id,version,title,prompt_text,changed_by) VALUES (?,?,?,?,?,?)')
        .run(newId('prr'), childId, 1, title ?? null, text, changedBy);
      return { prompt: this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(childId), changed: true, followUp: true };
    }
    if (row.status !== 'queued') throw new Error(`prompt in status ${row.status} cannot be edited; add a follow-up instruction instead`);
    const version = (row.version ?? 1) + 1;
    this.db.prepare('INSERT INTO prompt_revisions (id,prompt_id,version,title,prompt_text,changed_by) VALUES (?,?,?,?,?,?)')
      .run(newId('prr'), promptId, row.version ?? 1, row.title ?? null, row.prompt_text, changedBy);
    this.db.prepare('UPDATE prompt_runs SET prompt_text = ?, title = ?, version = ?, updated_at = ? WHERE id = ?')
      .run(text, title === undefined ? row.title : optionalText(title, 240), version, nowIso(), promptId);
    return { prompt: this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId), changed: true, followUp: false };
  }
}

// ---------------------------------------------------------------------------
// Factual owner briefing. Every statement comes from counted records; there is
// no model-generated progress or completion claim in this service.
// ---------------------------------------------------------------------------
export class BriefingService {
  constructor(db, progress = new ProgressService(db)) { this.db = db; this.progress = progress; }
  summary({ projectId = null, period = 'today', now = new Date() } = {}) {
    const nowDate = now instanceof Date ? now : new Date(now);
    const end = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate;
    let start;
    if (period === 'all') start = new Date('1970-01-01T00:00:00.000Z');
    else if (period === 'week') start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
    else { start = new Date(end); start.setUTCHours(0, 0, 0, 0); period = 'today'; }
    const since = start.toISOString(); const at = end.toISOString();
    const rows = this.db.prepare(`SELECT p.*,
        COALESCE((SELECT COUNT(*) FROM action_items a WHERE a.prompt_id = p.id AND a.status='open'),0) AS open_actions
      FROM prompt_runs p WHERE (? IS NULL OR p.project_id = ?)
        AND (p.created_at >= ? OR COALESCE(p.updated_at, p.created_at) >= ? OR COALESCE(p.completed_at, p.created_at) >= ?)
      ORDER BY COALESCE(p.updated_at, p.completed_at, p.created_at) DESC LIMIT 500`)
      .all(projectId, projectId, since, since, since);
    const item = (r) => {
      const sum = this.progress.summary(r.id, { projectId: r.project_id });
      return {
        id: r.id, projectId: r.project_id, title: r.title?.trim() || r.prompt_text.trim().slice(0, 100),
        promptText: r.prompt_text, status: r.status, ownerCategory: sum.ownerCategory,
        percent: sum.percent, measuring: sum.measuring, label: sum.label,
        verifiedCount: sum.verifiedCount, criteriaCount: sum.criteriaCount, openActions: r.open_actions,
        updatedAt: r.updated_at ?? r.completed_at ?? r.created_at, conversationId: r.conversation_id ?? null,
        scheduledFor: r.scheduled_for ?? null,
      };
    };
    const allItems = rows.map(item);
    const byCategory = (category) => allItems.filter((i) => i.ownerCategory === category);
    const openActions = this.db.prepare(`SELECT * FROM action_items WHERE status = 'open' AND (? IS NULL OR project_id = ?) ORDER BY created_at DESC LIMIT 50`).all(projectId, projectId).map((a) => ({
      id: a.id, projectId: a.project_id, promptId: a.prompt_id ?? null, title: a.title, kind: a.kind,
      detail: a.detail ?? null, requestedBy: a.requested_by ?? null, requiresReauthentication: Boolean(a.requires_reauthentication), createdAt: a.created_at,
    }));
    const counts = {
      total: allItems.length, done: byCategory('done').length, inProgress: byCategory('in_progress').length,
      blocked: byCategory('blocked').length, pending: byCategory('pending').length,
      actionRequired: byCategory('action_required').length, cancelled: byCategory('cancelled').length,
      openActions: openActions.length,
    };
    const scheduled = this.db.prepare(`SELECT p.* FROM prompt_runs p WHERE p.scheduled_for IS NOT NULL AND p.scheduled_for > ? AND p.status IN ('queued','waiting')
      AND (? IS NULL OR p.project_id = ?) ORDER BY p.scheduled_for ASC LIMIT 20`).all(at, projectId, projectId).map((r) => ({
        id: r.id, projectId: r.project_id, title: r.title?.trim() || r.prompt_text.trim().slice(0, 100), scheduledFor: r.scheduled_for, status: r.status,
      }));
    const sinceExact = period === 'all' ? since : since.slice(0, 10);
    const headline = `${counts.done} completed, ${counts.inProgress} in progress, ${counts.blocked} blocked, ${counts.pending} pending, ${counts.openActions} waiting for your decision.`;
    return {
      generatedAt: at, period, since: sinceExact, projectId,
      headline, counts,
      sections: {
        completed: byCategory('done').slice(0, 20), inProgress: [...byCategory('in_progress'), ...byCategory('action_required')].slice(0, 20),
        blocked: byCategory('blocked').slice(0, 20), pending: byCategory('pending').slice(0, 20), actions: openActions, scheduled,
      },
      next: openActions.length ? 'Resolve owner actions or review blocked work.' : counts.blocked ? 'Review blocked work and dependencies.' : scheduled.length ? 'Next scheduled prompt is in the queue.' : 'No owner action is pending.',
      evidencePolicy: 'All numbers are counted from canonical records in the selected period; no AI-generated completion or progress claims.',
    };
  }
}

// ---------------------------------------------------------------------------
// Universal Inbox — normalizes owner decisions from action_items and the
// existing approval store. It does not duplicate or own either record.
// ---------------------------------------------------------------------------
export class InboxService {
  constructor(db, actions = new ActionCenterService(db)) { this.db = db; this.actions = actions; }
  #approvalProject(row) {
    if (row.scope === 'project') return row.scope_id;
    if (row.scope === 'work_item') {
      const wi = this.db.prepare('SELECT project_id FROM work_items WHERE id = ?').get(row.scope_id);
      if (wi) return wi.project_id;
    }
    return null;
  }
  list({ projectId = null, status = 'open' } = {}) {
    const items = [];
    if (status === 'open' || status === 'all') {
      for (const a of this.actions.list({ projectId, status: 'open' })) {
        items.push({
          id: `action:${a.id}`, source: 'action_item', refId: a.id, projectId: a.projectId, promptId: a.promptId,
          promptTitle: a.promptTitle, title: a.title, kind: a.kind, detail: a.detail, requestedBy: a.requestedBy,
          createdAt: a.createdAt, status: a.status, options: a.options, requiresReauthentication: a.requiresReauthentication,
          resolvable: true, resolutionEndpoint: `/api/v1/action-items/${a.id}/resolve`, expiresAt: null,
        });
      }
      const rows = this.db.prepare("SELECT * FROM approvals WHERE status = 'pending' AND expires_at > ? ORDER BY expires_at ASC").all(new Date().toISOString());
      for (const row of rows) {
        const approvalProject = this.#approvalProject(row);
        if (projectId && approvalProject !== projectId) continue;
        let payload = {};
        // The approval store only exposes the payload hash; descriptive details
        // cannot be reconstructed and must not be invented.
        items.push({
          id: `approval:${row.id}`, source: 'approval', refId: row.id, projectId: approvalProject, promptId: null,
          promptTitle: null, title: `Approval required: ${String(row.kind).replaceAll('_', ' ')}`, kind: row.kind,
          detail: `Scoped ${row.scope} approval. Payload is hash-protected; review the originating request before deciding.`,
          requestedBy: row.requested_by ?? null, createdAt: null, status: row.status, options: ['approve', 'reject'],
          requiresReauthentication: false, resolvable: true, resolutionEndpoint: `/api/v1/approvals/${row.id}/decide`,
          expiresAt: row.expires_at, scope: row.scope, scopeId: row.scope_id,
        });
      }
    }
    const bySource = items.reduce((acc, item) => { acc[item.source] = (acc[item.source] ?? 0) + 1; return acc; }, {});
    const byProject = items.reduce((acc, item) => { const key = item.projectId ?? 'unscoped'; acc[key] = (acc[key] ?? 0) + 1; return acc; }, {});
    return { projectId, status, items, counts: { open: items.length, actions: bySource.action_item ?? 0, approvals: bySource.approval ?? 0, bySource, byProject } };
  }
}

export * from './gameStudio.js';

export * from './permissions.js';

export * from './gameBuilds.js';

export * from './mergeTrainMissionView.js';
