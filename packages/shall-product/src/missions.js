// V5 Missions — lifecycle and immutable change history over the existing
// objectives register. A mission is not a second strategic objective store.
import { randomUUID } from 'node:crypto';
import { ObjectiveService } from './v4.js';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const LIFECYCLE = ['draft','assessing','planning','ready','active','monitoring','waiting','blocked','reviewing','verified','completed','suspended','cancelled'];
const AUTONOMY = ['L0','L1','L2','L3','L4','L5','L6'];
const TRANSITIONS = {
  draft: ['assessing','planning','cancelled'],
  assessing: ['planning','draft','blocked','cancelled'],
  planning: ['ready','assessing','blocked','cancelled'],
  ready: ['active','planning','blocked','cancelled'],
  active: ['monitoring','reviewing','waiting','blocked','suspended','cancelled'],
  monitoring: ['active','reviewing','waiting','blocked','suspended','cancelled'],
  waiting: ['active','monitoring','blocked','suspended','cancelled'],
  blocked: ['active','planning','waiting','suspended','cancelled'],
  reviewing: ['verified','active','blocked'],
  verified: ['completed','reviewing'],
  completed: [],
  suspended: ['active','planning','cancelled'],
  cancelled: [],
};
const STATUS_SYNC = { draft:'draft', assessing:'draft', planning:'draft', ready:'draft', active:'active', monitoring:'active', waiting:'active', reviewing:'active', verified:'completed', completed:'completed', blocked:'blocked', suspended:'blocked', cancelled:'cancelled' };
const CORE_KEYS = ['title','businessJustification','scope','exclusions','successCriteria','owner','dependencies','riskAssessment','budget','deadline','evidence'];
const MISSION_COLUMNS = {
  baseline: ['baseline', 'text'], currentState: ['current_state', 'text'], targetState: ['target_state', 'text'],
  autonomyLevel: ['autonomy_level', 'autonomy'], workforce: ['workforce_json', 'list'],
  authorizedWorkspaces: ['authorized_workspaces_json', 'list'], authorizedRepositories: ['authorized_repositories_json', 'list'],
  riskAppetite: ['risk_appetite', 'text'], verificationPolicy: ['verification_policy', 'text'],
  stopConditions: ['stop_conditions', 'text'], escalationPolicy: ['escalation_policy', 'text'],
  resourceLimits: ['resource_limits_json', 'object'],
};
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const stringList = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim())) throw new Error(`${name} must be an array of non-empty strings`);
  return [...new Set(value.map((v) => v.trim()))];
};
const plainObject = (value, name, max = 4000) => {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be a JSON object`);
  const s = JSON.stringify(value); if (s.length > max) throw new Error(`${name} must serialize to at most ${max} characters`);
  return JSON.parse(s);
};

export class MissionService {
  constructor(db) { this.db = db; this.objectives = new ObjectiveService(db); }
  #row(id) { return this.db.prepare('SELECT * FROM objectives WHERE id = ?').get(id) ?? null; }
  #event(objectiveId, type, summary, detail = {}, actor = 'owner') {
    this.db.prepare('INSERT INTO mission_events (id,objective_id,type,summary,detail_json,actor,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(`me_${randomUUID().slice(0, 12)}`, objectiveId, type, summary, JSON.stringify(detail), actor || 'owner', now());
  }
  history(id) {
    if (!this.#row(id)) throw new Error('mission not found');
    return this.db.prepare('SELECT * FROM mission_events WHERE objective_id = ? ORDER BY created_at ASC, rowid ASC').all(id).map((e) => ({
      id: e.id, objectiveId: e.objective_id, type: e.type, summary: e.summary, detail: parse(e.detail_json, {}), actor: e.actor, createdAt: e.created_at,
    }));
  }
  #view(row, includeHistory = false, includeMilestones = true) {
    if (!row) return null;
    const base = includeMilestones ? this.objectives.get(row.id) : null;
    const view = {
      id: row.id, projectId: row.project_id ?? null, title: row.title, businessJustification: row.business_justification ?? null,
      scope: row.scope ?? null, exclusions: row.exclusions ?? null, successCriteria: parse(row.success_criteria_json, []),
      owner: row.owner ?? null, dependencies: parse(row.dependencies_json, []), riskAssessment: row.risk_assessment ?? null,
      budget: row.budget ?? null, deadline: row.deadline ?? null, status: row.status, evidence: row.evidence ?? null,
      missionStatus: row.mission_status, baseline: row.baseline ?? null, currentState: row.current_state ?? null,
      targetState: row.target_state ?? null, autonomyLevel: row.autonomy_level, workforce: parse(row.workforce_json, []),
      authorizedWorkspaces: parse(row.authorized_workspaces_json, []), authorizedRepositories: parse(row.authorized_repositories_json, []),
      riskAppetite: row.risk_appetite ?? null, verificationPolicy: row.verification_policy ?? null,
      stopConditions: row.stop_conditions ?? null, escalationPolicy: row.escalation_policy ?? null,
      resourceLimits: parse(row.resource_limits_json, {}), lastPlannedAt: row.last_planned_at ?? null,
      milestones: base?.milestones ?? [], createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (includeHistory) view.history = this.history(row.id);
    return view;
  }
  get(id, { includeHistory = true } = {}) { return this.#view(this.#row(id), includeHistory, true); }
  list({ projectId = null, missionStatus = null, status = null } = {}) {
    let sql = 'SELECT id FROM objectives WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (missionStatus) { sql += ' AND mission_status = ?'; args.push(missionStatus); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += " ORDER BY CASE mission_status WHEN 'active' THEN 0 WHEN 'blocked' THEN 1 WHEN 'reviewing' THEN 2 WHEN 'ready' THEN 3 ELSE 4 END, updated_at DESC LIMIT 500";
    return this.db.prepare(sql).all(...args).map((r) => this.#view(this.#row(r.id), true, true));
  }
  create(payload = {}) {
    const core = {};
    for (const key of CORE_KEYS) if (payload[key] !== undefined) core[key] = payload[key];
    if (!core.title) throw new Error('title must be text of at most 240 characters');
    const base = this.objectives.create({ ...core, projectId: payload.projectId ?? null });
    const mission = this.#missionPatch(payload);
    if (Object.keys(mission).length) this.#applyMissionColumns(base.id, mission);
    if (payload.replanNote) throw new Error('replanNote is not valid on creation');
    this.#event(base.id, 'created', `Mission created in draft with autonomy ${mission.autonomyLevel?.value ?? 'L1'}.`, {
      missionStatus: 'draft', autonomyLevel: mission.autonomyLevel?.value ?? 'L1', scope: payload.scope ?? null, exclusions: payload.exclusions ?? null,
      successCriteria: payload.successCriteria ?? [],
    }, payload.actor ?? 'owner');
    return this.get(base.id);
  }
  #missionPatch(patch) {
    const out = {};
    for (const [key, [column, kind]] of Object.entries(MISSION_COLUMNS)) {
      if (patch[key] === undefined) continue;
      if (kind === 'text') out[key] = { column, value: text(patch[key], key, key === 'verificationPolicy' || key === 'stopConditions' || key === 'escalationPolicy' || key === 'riskAppetite' ? 3000 : 5000) };
      else if (kind === 'autonomy') { if (!AUTONOMY.includes(patch[key])) throw new Error('autonomyLevel must be one of L0…L6'); out[key] = { column, value: patch[key] }; }
      else if (kind === 'list') out[key] = { column, value: stringList(patch[key], key) };
      else if (kind === 'object') out[key] = { column, value: plainObject(patch[key], key) };
    }
    return out;
  }
  #applyMissionColumns(id, patch) {
    const keys = Object.keys(patch); if (!keys.length) return;
    const sets = []; const args = [];
    for (const key of keys) {
      const { column, value } = patch[key]; sets.push(`${column} = ?`);
      args.push(typeof value === 'string' ? value : JSON.stringify(value));
    }
    sets.push('updated_at = ?'); args.push(now(), id);
    this.db.prepare(`UPDATE objectives SET ${sets.join(', ')} WHERE id = ?`).run(...args);
  }
  #assertEditable(row) {
    if (['completed','cancelled'].includes(row.mission_status)) throw new Error(`mission is ${row.mission_status}; create a new mission or keep history immutable`);
  }
  update(id, patch = {}, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('mission not found');
    this.#assertEditable(row);
    if (patch.status !== undefined || patch.missionStatus !== undefined) throw new Error('use the mission transition or replan endpoint to change lifecycle state');
    if (patch.replanNote !== undefined || patch.reason !== undefined) throw new Error('use the replan endpoint for approved scope changes with a reason');
    const core = {};
    for (const key of CORE_KEYS) if (patch[key] !== undefined) core[key] = patch[key];
    const mission = this.#missionPatch(patch);
    if (!Object.keys(core).length && !Object.keys(mission).length) return this.get(id);
    const before = this.#view(row, false, false);
    if (Object.keys(core).length) this.objectives.update(id, core);
    if (Object.keys(mission).length) this.#applyMissionColumns(id, mission);
    const afterRow = this.#row(id); const after = this.#view(afterRow, false, false);
    const changed = [];
    for (const key of [...CORE_KEYS, ...Object.keys(MISSION_COLUMNS)]) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changed.push(key);
    }
    if (changed.length) {
      let type = 'updated';
      if (changed.includes('successCriteria')) type = 'requirement_changed';
      else if (changed.includes('scope') || changed.includes('exclusions')) type = 'scope_changed';
      else if (changed.some((k) => ['baseline','currentState','targetState'].includes(k))) type = 'state_changed';
      else if (changed.some((k) => Object.keys(MISSION_COLUMNS).includes(k))) type = 'plan_changed';
      const detail = { changedFields: changed, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) };
      this.#event(id, type, `Mission ${type.replaceAll('_', ' ')}: ${changed.join(', ')}.`, detail, actor);
    }
    return this.get(id);
  }
  transition(id, { to, note = null, evidence = null, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('mission not found');
    if (!LIFECYCLE.includes(to)) throw new Error(`invalid mission status: ${to}`);
    const from = row.mission_status;
    if (!TRANSITIONS[from]?.includes(to)) throw new Error(`invalid mission transition ${from} → ${to}`);
    if (to === 'verified' || to === 'completed') { if (!evidence || !String(evidence).trim()) throw new Error(`${to} requires evidence`); }
    if (['blocked','suspended','cancelled'].includes(to) && !note && !evidence) throw new Error(`${to} requires a reason (note or evidence)`);
    const safeNote = text(note, 'note', 2000); const safeEvidence = text(evidence, 'evidence', 8000);
    const at = now();
    this.db.prepare('UPDATE objectives SET mission_status = ?, status = ?, evidence = COALESCE(?, evidence), updated_at = ? WHERE id = ?')
      .run(to, STATUS_SYNC[to], safeEvidence, at, id);
    this.#event(id, 'status_changed', `Mission ${from} → ${to}.${safeNote ? ' ' + safeNote : ''}`, { from, to, note: safeNote, evidence: safeEvidence }, actor);
    return this.get(id);
  }
  replan(id, { reason, changes = {}, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('mission not found');
    this.#assertEditable(row);
    const safeReason = text(reason, 'reason', 2000, true);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw new Error('changes must be a non-empty object');
    const updated = this.update(id, changes, { actor });
    const beforeRow = row; // captured before update for replan context
    this.#event(id, 'replanned', `Replanned: ${safeReason}`, {
      reason: safeReason, changedFields: Object.keys(changes),
      before: { missionStatus: beforeRow.mission_status, scope: beforeRow.scope, exclusions: beforeRow.exclusions, successCriteria: parse(beforeRow.success_criteria_json, []), baseline: beforeRow.baseline, targetState: beforeRow.target_state },
      after: { missionStatus: updated.missionStatus, scope: updated.scope, exclusions: updated.exclusions, successCriteria: updated.successCriteria, baseline: updated.baseline, targetState: updated.targetState },
    }, actor);
    return this.get(id);
  }
}

export const MISSION_LIFECYCLE = LIFECYCLE;
export const MISSION_TRANSITIONS = TRANSITIONS;
