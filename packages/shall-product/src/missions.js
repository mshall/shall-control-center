// V5 Missions — lifecycle and immutable change history over the existing
// objectives register. A mission is not a second strategic objective store.
// V5 gap increment: an owner-authorized, $0-bounded execution ledger
// (step queueing/decomposition, idempotent assignments, evidence gates,
// stop/escalation recording) projected from the same append-only event log.
// This ledger records state only: it never runs an agent, tool or paid provider.
import { createHash, randomUUID } from 'node:crypto';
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
const EXECUTION_PLAN_STATUSES = ['planning','ready','active','monitoring'];
const EXECUTION_WORK_STATUSES = ['active','monitoring'];
const EXECUTION_VERIFY_STATUSES = ['active','monitoring','reviewing'];
export const MISSION_EXECUTION_DEFAULTS = Object.freeze({ maxSpendUsd: 0, maxSteps: 25, maxActiveSteps: 2, maxCorrectionCycles: 2 });
const EXECUTION_LIMIT_BOUNDS = { maxSteps: [1, 100], maxActiveSteps: [1, 10], maxCorrectionCycles: [0, 10] };
const STEP_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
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
const integerInRange = (value, name, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  return value;
};
const assertZeroSpend = (value, name) => {
  if (value == null) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value !== 0) throw new Error(`${name} must be 0; mission execution cannot authorize additional spending or record paid spend`);
  return 0;
};
const hashRequest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const inTransaction = (db, work) => {
  if (typeof db.isTransaction === 'boolean' && db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { try { db.exec('ROLLBACK'); } catch { /* no active transaction */ } throw error; }
};

export class MissionService {
  constructor(db) { this.db = db; this.objectives = new ObjectiveService(db); }
  #row(id) { return this.db.prepare('SELECT * FROM objectives WHERE id = ?').get(id) ?? null; }
  #event(objectiveId, type, summary, detail = {}, actor = 'owner') {
    this.db.prepare('INSERT INTO mission_events (id,objective_id,type,summary,detail_json,actor,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(`me_${randomUUID().slice(0, 12)}`, objectiveId, type, summary, JSON.stringify(detail), actor || 'owner', now());
  }
  #events(objectiveId) {
    return this.db.prepare('SELECT * FROM mission_events WHERE objective_id = ? ORDER BY created_at ASC, rowid ASC').all(objectiveId).map((e) => ({
      id: e.id, objectiveId: e.objective_id, type: e.type, summary: e.summary, detail: parse(e.detail_json, {}), actor: e.actor, createdAt: e.created_at,
    }));
  }
  history(id) {
    if (!this.#row(id)) throw new Error('mission not found');
    return this.#events(id);
  }
  #ownerActor(row) { return (row.owner ?? '').trim() || 'owner'; }
  #workforce(row) { const w = parse(row.workforce_json, []); return Array.isArray(w) ? w : []; }
  #assertOwner(row, actor, action) {
    const owner = this.#ownerActor(row);
    if (actor !== owner) throw new Error(`${action} requires the mission owner (${owner})`);
  }
  #assertParticipant(row, actor, action) {
    if (actor !== this.#ownerActor(row) && !this.#workforce(row).includes(actor)) throw new Error(`${action} requires the mission owner or a declared workforce member`);
  }
  #requestAlreadyHandled(id, key, fingerprint) {
    if (!key) return false;
    const used = this.#events(id).find((e) => e.detail && typeof e.detail === 'object' && e.detail.idempotencyKey === key);
    if (!used) return false;
    if (used.detail.requestFingerprint !== fingerprint) throw new Error(`idempotencyKey "${key}" was already used for a different request`);
    return true;
  }
  #seal(detail, key, fingerprint) { if (key) { detail.idempotencyKey = key; detail.requestFingerprint = fingerprint; } return detail; }
  #project(row) { return this.#executionProjection(row, this.#events(row.id)); }
  #assertAuthorized(execution, authorizationId) {
    if (!execution.authorization) throw new Error('mission execution is not owner-authorized; authorizeExecution is required');
    if (!authorizationId || authorizationId !== execution.authorization.id) throw new Error('authorizationId does not match the active mission execution authorization');
  }
  #assertNotStopped(execution) {
    if (execution.stop) throw new Error(`mission execution is stopped (${execution.stop.condition}); no further execution changes are accepted`);
  }
  #effectiveLimits(row, grantLimits) {
    const limits = { ...MISSION_EXECUTION_DEFAULTS, ...(grantLimits ?? {}) };
    limits.maxSpendUsd = 0;
    const missionLimits = parse(row.resource_limits_json, {});
    if (missionLimits && typeof missionLimits === 'object' && !Array.isArray(missionLimits)) {
      for (const [key, [min, max]] of Object.entries(EXECUTION_LIMIT_BOUNDS)) {
        const value = missionLimits[key];
        if (Number.isInteger(value) && value >= min && value <= max) limits[key] = Math.min(limits[key], value);
      }
    }
    return limits;
  }
  // Fold owner-authorized execution events from the existing append-only
  // mission_events stream. No second table is introduced; event types stay
  // inside the 0019 CHECK constraint and detail.kind names the execution step.
  #executionProjection(row, events) {
    let authorization = null;
    let stop = null;
    const stepMap = new Map();
    const escalations = [];
    const escalationById = new Map();
    for (const event of events) {
      const d = event.detail && typeof event.detail === 'object' ? event.detail : {};
      if (d.kind === 'execution_authorized') {
        authorization = d.authorization ? { ...d.authorization, limits: { ...(d.authorization.limits ?? {}) } } : null;
      } else if (d.kind === 'steps_queued') {
        for (const step of d.steps ?? []) {
          if (!step?.key || stepMap.has(step.key)) continue;
          stepMap.set(step.key, {
            key: step.key, id: step.key, title: step.title, description: step.description ?? null,
            dependsOn: [...(step.dependsOn ?? [])], order: stepMap.size, status: 'queued',
            assignee: null, assignedBy: null, assignedAt: null, attempts: 0, corrections: 0,
            startedAt: null, submittedAt: null, verifiedAt: null, submission: null, verification: null,
            lastRejection: null, blockedReason: null, blockedAt: null, escalationId: null,
            createdAt: event.createdAt, updatedAt: event.createdAt,
          });
        }
      } else if (d.kind === 'step_assigned') {
        const step = stepMap.get(d.stepKey); if (!step) continue;
        step.assignee = d.assignee; step.assignedBy = event.actor; step.assignedAt = event.createdAt;
        if (step.status === 'queued') step.status = 'assigned';
        step.updatedAt = event.createdAt;
      } else if (d.kind === 'step_started') {
        const step = stepMap.get(d.stepKey); if (!step) continue;
        step.status = 'in_progress'; step.attempts += 1; step.startedAt = event.createdAt; step.updatedAt = event.createdAt;
      } else if (d.kind === 'step_submitted') {
        const step = stepMap.get(d.stepKey); if (!step) continue;
        step.status = 'submitted'; step.submittedAt = event.createdAt;
        step.submission = { evidence: d.evidence, summary: d.summary ?? null, submittedBy: event.actor, submittedAt: event.createdAt };
        step.updatedAt = event.createdAt;
      } else if (d.kind === 'step_verified') {
        const step = stepMap.get(d.stepKey); if (!step) continue;
        step.status = 'verified'; step.verifiedAt = event.createdAt; step.blockedReason = null;
        step.verification = { accepted: true, verifiedBy: event.actor, verifiedAt: event.createdAt, evidence: d.evidence ?? null, note: d.note ?? null };
        step.updatedAt = event.createdAt;
      } else if (d.kind === 'step_rejected') {
        const step = stepMap.get(d.stepKey); if (!step) continue;
        step.corrections += 1; step.status = 'assigned'; step.verifiedAt = null; step.blockedReason = null;
        step.lastRejection = { evidence: d.evidence ?? null, note: d.note ?? null, rejectedBy: event.actor, rejectedAt: event.createdAt, cycle: step.corrections };
        step.updatedAt = event.createdAt;
      } else if (d.kind === 'step_blocked') {
        const step = stepMap.get(d.stepKey); if (!step) continue;
        step.status = 'blocked'; step.blockedReason = d.blockedReason ?? 'blocked'; step.blockedAt = event.createdAt; step.updatedAt = event.createdAt;
      } else if (d.kind === 'escalation_recorded') {
        const record = {
          id: d.escalationId, stepKey: d.stepKey ?? null, condition: d.condition ?? 'owner_attention', reason: d.reason,
          previousStatus: d.previousStatus ?? null, raisedBy: event.actor, raisedAt: event.createdAt, source: d.source ?? 'manual',
          status: 'open', resolution: null, resolvedBy: null, resolvedAt: null,
        };
        escalations.push(record); escalationById.set(record.id, record);
        const step = record.stepKey ? stepMap.get(record.stepKey) : null;
        if (step) {
          step.escalationId = record.id;
          if (d.blockStep === true) { step.status = 'blocked'; step.blockedReason = 'escalated'; step.blockedAt = event.createdAt; }
          step.updatedAt = event.createdAt;
        }
      } else if (d.kind === 'escalation_resolved') {
        const record = escalationById.get(d.escalationId);
        if (!record) continue;
        record.status = 'resolved'; record.resolution = d.resolution; record.resolvedBy = event.actor; record.resolvedAt = event.createdAt;
        if (record.stepKey) {
          const step = stepMap.get(record.stepKey);
          if (step && step.escalationId === record.id) {
            step.escalationId = null;
            if (step.status === 'blocked' && step.blockedReason === 'escalated') {
              step.status = record.previousStatus && !['blocked','verified'].includes(record.previousStatus) ? record.previousStatus : 'assigned';
              step.blockedReason = null; step.blockedAt = null;
            }
            step.updatedAt = event.createdAt;
          }
        }
      } else if (d.kind === 'execution_stopped') {
        stop = { id: d.stopId, condition: d.condition, reason: d.reason, stoppedBy: event.actor, stoppedAt: event.createdAt };
      }
    }
    const steps = [...stepMap.values()].map((step) => ({
      ...step, dependsOn: [...step.dependsOn],
      submission: step.submission ? { ...step.submission } : null,
      verification: step.verification ? { ...step.verification } : null,
      lastRejection: step.lastRejection ? { ...step.lastRejection } : null,
    }));
    if (stop) {
      for (const step of steps) {
        if (step.status === 'verified') continue;
        if (step.status !== 'blocked') { step.haltedFrom = step.status; step.status = 'blocked'; step.blockedReason = 'execution_stopped'; step.blockedAt = stop.stoppedAt; step.updatedAt = stop.stoppedAt; }
      }
    }
    const counts = { total: steps.length, queued: 0, assigned: 0, in_progress: 0, submitted: 0, verified: 0, blocked: 0 };
    for (const step of steps) counts[step.status] = (counts[step.status] ?? 0) + 1;
    const missionStatus = row.mission_status;
    const limits = authorization ? this.#effectiveLimits(row, authorization.limits) : null;
    let state = 'not_authorized';
    if (authorization) {
      if (stop) state = 'stopped';
      else if (EXECUTION_WORK_STATUSES.includes(missionStatus)) state = 'active';
      else if (missionStatus === 'reviewing') state = 'reviewing';
      else if (['planning','ready'].includes(missionStatus)) state = 'awaiting_activation';
      else state = 'inactive';
    }
    const canPlan = !!authorization && !stop && EXECUTION_PLAN_STATUSES.includes(missionStatus);
    const canExecute = !!authorization && !stop && EXECUTION_WORK_STATUSES.includes(missionStatus);
    const canVerify = !!authorization && !stop && EXECUTION_VERIFY_STATUSES.includes(missionStatus);
    const verifiedKeys = new Set(steps.filter((s) => s.status === 'verified').map((s) => s.key));
    const openStepEscalations = new Set(escalations.filter((e) => e.status === 'open' && e.stepKey).map((e) => e.stepKey));
    const readyStepKeys = canExecute ? steps.filter((s) => ['queued','assigned'].includes(s.status) && !openStepEscalations.has(s.key) && s.dependsOn.every((key) => verifiedKeys.has(key))).map((s) => s.key) : [];
    const activeStepKeys = steps.filter((s) => ['in_progress','submitted'].includes(s.status)).map((s) => s.key);
    return {
      authorized: !!authorization, authorization, limits, state, canPlan, canExecute, canVerify, stop,
      steps, counts, activeStepKeys, readyStepKeys, escalations, openEscalations: escalations.filter((e) => e.status === 'open'),
      spend: { maxSpendUsd: 0, actualSpendUsd: 0 },
    };
  }
  #view(row, includeHistory = false, includeMilestones = true) {
    if (!row) return null;
    const base = includeMilestones ? this.objectives.get(row.id) : null;
    const events = this.#events(row.id);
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
      milestones: base?.milestones ?? [], execution: this.#executionProjection(row, events), createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (includeHistory) view.history = events;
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

  // ---- Owner-authorized, $0-bounded execution ledger (state projection only) ----
  // Every mutation below requires the recorded owner authorization id (except
  // authorizing itself, stopping and resolving escalations, which are owner-only).
  // No worker is scheduled and no tool/provider is called by this service.
  execution(id) {
    const row = this.#row(id); if (!row) return null;
    return this.#project(row);
  }
  authorizeExecution(id, { actor = 'owner', note = null, limits = {}, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeNote = text(note, 'note', 2000);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const rawLimits = plainObject(limits, 'limits', 1000);
      const allowed = new Set(['maxSpendUsd', ...Object.keys(EXECUTION_LIMIT_BOUNDS)]);
      for (const key of Object.keys(rawLimits)) if (!allowed.has(key)) throw new Error(`unknown execution limit: ${key}`);
      const requested = {};
      if (rawLimits.maxSpendUsd !== undefined) requested.maxSpendUsd = assertZeroSpend(rawLimits.maxSpendUsd, 'maxSpendUsd');
      for (const [key, [min, max]] of Object.entries(EXECUTION_LIMIT_BOUNDS)) if (rawLimits[key] !== undefined) requested[key] = integerInRange(rawLimits[key], key, min, max);
      const limitRequest = {};
      for (const key of ['maxSpendUsd','maxSteps','maxActiveSteps','maxCorrectionCycles']) if (requested[key] !== undefined) limitRequest[key] = requested[key];
      const fingerprint = hashRequest({ op: 'authorizeExecution', actor: safeActor, note: safeNote, limits: limitRequest });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      this.#assertOwner(row, safeActor, 'Authorizing mission execution');
      if (!EXECUTION_PLAN_STATUSES.includes(row.mission_status)) throw new Error(`cannot authorize execution while mission is ${row.mission_status}`);
      const execution = this.#project(row);
      this.#assertNotStopped(execution);
      if (execution.authorization) throw new Error('mission execution is already owner-authorized; limits cannot be silently replaced');
      const effective = { ...MISSION_EXECUTION_DEFAULTS };
      const missionLimits = parse(row.resource_limits_json, {});
      if (missionLimits && typeof missionLimits === 'object' && !Array.isArray(missionLimits)) {
        for (const [key, [min, max]] of Object.entries(EXECUTION_LIMIT_BOUNDS)) {
          if (missionLimits[key] !== undefined) effective[key] = integerInRange(missionLimits[key], `mission resourceLimits.${key}`, min, max);
        }
      }
      for (const [key, value] of Object.entries(requested)) {
        if (key === 'maxSpendUsd') continue;
        if (value > effective[key]) throw new Error(`${key} cannot exceed the effective resource limit (${effective[key]})`);
        effective[key] = value;
      }
      effective.maxSpendUsd = 0;
      const at = now(); const authorizationId = `ma_${randomUUID().slice(0, 12)}`;
      const authorization = { id: authorizationId, authorizedBy: safeActor, authorizedAt: at, note: safeNote, limits: effective };
      const detail = this.#seal({ kind: 'execution_authorized', execution: true, authorizationId, authorization }, safeKey, fingerprint);
      this.#event(id, 'plan_changed', `Execution authorized by ${safeActor}: $0 spend, up to ${effective.maxSteps} step(s), ${effective.maxActiveSteps} active step(s), ${effective.maxCorrectionCycles} rejected submission(s) per step.`, detail, safeActor);
      return this.get(id);
    });
  }
  queueSteps(id, { steps, actor = 'owner', authorizationId = null, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      if (!Array.isArray(steps) || !steps.length) throw new Error('steps must be a non-empty array');
      if (steps.length > EXECUTION_LIMIT_BOUNDS.maxSteps[1]) throw new Error(`steps must contain at most ${EXECUTION_LIMIT_BOUNDS.maxSteps[1]} entries per call`);
      const normalized = steps.map((step, index) => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) throw new Error(`steps[${index}] must be an object`);
        const key = text(step.key, `steps[${index}].key`, 64, true);
        if (!STEP_KEY_PATTERN.test(key)) throw new Error(`steps[${index}].key must start with a letter or digit and contain only letters, digits, dot, underscore or dash`);
        const title = text(step.title, `steps[${index}].title`, 240, true);
        const description = text(step.description, `steps[${index}].description`, 1000);
        const dependsOn = stringList(step.dependsOn, `steps[${index}].dependsOn`, 20);
        const estimatedCostUsd = assertZeroSpend(step.estimatedCostUsd, `steps[${index}].estimatedCostUsd`);
        return { key, title, description, dependsOn, estimatedCostUsd };
      });
      const fingerprint = hashRequest({ op: 'queueSteps', actor: safeActor, steps: normalized });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      this.#assertOwner(row, safeActor, 'Queueing mission steps');
      const execution = this.#project(row);
      this.#assertAuthorized(execution, authorizationId);
      this.#assertNotStopped(execution);
      if (!EXECUTION_PLAN_STATUSES.includes(row.mission_status)) throw new Error(`cannot queue steps while mission is ${row.mission_status}`);
      const limits = execution.limits;
      const existing = new Map(execution.steps.map((s) => [s.key, s]));
      const batchKeys = new Set();
      for (const step of normalized) {
        if (batchKeys.has(step.key)) throw new Error(`duplicate step key "${step.key}" in this request`);
        batchKeys.add(step.key);
        if (existing.has(step.key)) throw new Error(`step key "${step.key}" already exists on this mission`);
      }
      if (execution.steps.length + normalized.length > limits.maxSteps) throw new Error(`step limit ${limits.maxSteps} would be exceeded (${execution.steps.length} existing, ${normalized.length} requested)`);
      const known = new Set([...existing.keys(), ...batchKeys]);
      for (const step of normalized) {
        for (const dep of step.dependsOn) {
          if (dep === step.key) throw new Error(`step "${step.key}" cannot depend on itself`);
          if (!known.has(dep)) throw new Error(`unknown dependency "${dep}" for step "${step.key}"`);
        }
      }
      const graph = new Map();
      for (const step of existing.values()) graph.set(step.key, step.dependsOn);
      for (const step of normalized) graph.set(step.key, step.dependsOn);
      const visiting = new Set(); const complete = new Set();
      const hasCycle = (key) => {
        if (complete.has(key)) return false;
        if (visiting.has(key)) return true;
        visiting.add(key);
        for (const dep of graph.get(key) ?? []) if (hasCycle(dep)) return true;
        visiting.delete(key); complete.add(key); return false;
      };
      for (const key of graph.keys()) if (hasCycle(key)) throw new Error('step dependencies contain a cycle');
      const detail = this.#seal({ kind: 'steps_queued', execution: true, authorizationId: execution.authorization.id, steps: normalized }, safeKey, fingerprint);
      this.#event(id, 'plan_changed', `Queued ${normalized.length} owner-authorized step(s): ${normalized.map((s) => s.key).join(', ')}.`, detail, safeActor);
      return this.get(id);
    });
  }
  assignStep(id, stepKey, { assignee, actor = 'owner', authorizationId = null, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const key = text(stepKey, 'stepKey', 64, true);
      const worker = text(assignee, 'assignee', 160, true);
      const fingerprint = hashRequest({ op: 'assignStep', actor: safeActor, stepKey: key, assignee: worker });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      this.#assertOwner(row, safeActor, 'Assigning mission steps');
      const execution = this.#project(row);
      this.#assertAuthorized(execution, authorizationId);
      this.#assertNotStopped(execution);
      if (!EXECUTION_PLAN_STATUSES.includes(row.mission_status)) throw new Error(`cannot assign steps while mission is ${row.mission_status}`);
      const step = execution.steps.find((s) => s.key === key);
      if (!step) throw new Error(`step "${key}" not found`);
      if (step.assignee === worker) return this.get(id);
      if (step.assignee) throw new Error(`step "${key}" is already assigned to "${step.assignee}"`);
      if (step.status !== 'queued') throw new Error(`cannot assign step "${key}" in status "${step.status}"`);
      if (!this.#workforce(row).includes(worker)) throw new Error(`assignee "${worker}" must be declared in mission.workforce`);
      const detail = this.#seal({ kind: 'step_assigned', execution: true, authorizationId: execution.authorization.id, stepKey: key, assignee: worker }, safeKey, fingerprint);
      this.#event(id, 'plan_changed', `Step "${key}" assigned to ${worker}.`, detail, safeActor);
      return this.get(id);
    });
  }
  startStep(id, stepKey, { actor, authorizationId = null, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const key = text(stepKey, 'stepKey', 64, true);
      const fingerprint = hashRequest({ op: 'startStep', actor: safeActor, stepKey: key });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      const execution = this.#project(row);
      this.#assertAuthorized(execution, authorizationId);
      this.#assertNotStopped(execution);
      if (!EXECUTION_WORK_STATUSES.includes(row.mission_status)) throw new Error(`cannot start steps while mission is ${row.mission_status}`);
      const step = execution.steps.find((s) => s.key === key);
      if (!step) throw new Error(`step "${key}" not found`);
      if (!step.assignee) throw new Error(`step "${key}" must be assigned before it can start`);
      if (step.assignee !== safeActor) throw new Error(`only the assigned worker (${step.assignee}) may start step "${key}"`);
      const openEscalation = execution.escalations.find((e) => e.status === 'open' && e.stepKey === key);
      if (openEscalation) throw new Error(`step "${key}" has an open escalation (${openEscalation.id}); resolve it before starting`);
      if (step.status === 'in_progress') return this.get(id);
      if (step.status !== 'assigned') throw new Error(`cannot start step "${key}" in status "${step.status}"`);
      if (!this.#workforce(row).includes(safeActor)) throw new Error(`assignee "${safeActor}" is no longer declared in mission.workforce`);
      const unverified = step.dependsOn.filter((dep) => !execution.steps.some((s) => s.key === dep && s.status === 'verified'));
      if (unverified.length) throw new Error(`step "${key}" dependencies are not verified: ${unverified.join(', ')}`);
      if (execution.activeStepKeys.length >= execution.limits.maxActiveSteps) throw new Error(`active step limit ${execution.limits.maxActiveSteps} reached; wait for a step to finish`);
      const detail = this.#seal({ kind: 'step_started', execution: true, authorizationId: execution.authorization.id, stepKey: key, attempt: step.attempts + 1 }, safeKey, fingerprint);
      this.#event(id, 'state_changed', `Step "${key}" started by ${safeActor} (attempt ${step.attempts + 1}).`, detail, safeActor);
      return this.get(id);
    });
  }
  submitStep(id, stepKey, { evidence, summary = null, actualCostUsd = 0, actor, authorizationId = null, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const key = text(stepKey, 'stepKey', 64, true);
      if (evidence == null || typeof evidence !== 'string' || !evidence.trim()) throw new Error('submitting a step requires evidence');
      const safeEvidence = text(evidence, 'evidence', 8000, true);
      const safeSummary = text(summary, 'summary', 2000);
      const cost = assertZeroSpend(actualCostUsd, 'actualCostUsd');
      const fingerprint = hashRequest({ op: 'submitStep', actor: safeActor, stepKey: key, evidence: safeEvidence, summary: safeSummary, actualCostUsd: cost });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      const execution = this.#project(row);
      this.#assertAuthorized(execution, authorizationId);
      this.#assertNotStopped(execution);
      if (!EXECUTION_WORK_STATUSES.includes(row.mission_status)) throw new Error(`cannot submit steps while mission is ${row.mission_status}`);
      const step = execution.steps.find((s) => s.key === key);
      if (!step) throw new Error(`step "${key}" not found`);
      if (!step.assignee) throw new Error(`step "${key}" is not assigned`);
      if (step.assignee !== safeActor) throw new Error(`only the assigned worker (${step.assignee}) may submit step "${key}"`);
      if (step.status === 'submitted') throw new Error(`step "${key}" is already submitted and awaiting verification`);
      if (step.status !== 'in_progress') throw new Error(`cannot submit step "${key}" in status "${step.status}"`);
      if (!this.#workforce(row).includes(safeActor)) throw new Error(`assignee "${safeActor}" is no longer declared in mission.workforce`);
      const detail = this.#seal({ kind: 'step_submitted', execution: true, authorizationId: execution.authorization.id, stepKey: key, evidence: safeEvidence, summary: safeSummary, actualCostUsd: 0, attempt: step.attempts }, safeKey, fingerprint);
      this.#event(id, 'state_changed', `Step "${key}" submitted for independent verification by ${safeActor}.`, detail, safeActor);
      return this.get(id);
    });
  }
  verifyStep(id, stepKey, { decision = 'accept', evidence = null, note = null, actor = 'owner', authorizationId = null, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      if (!['accept','reject'].includes(decision)) throw new Error('decision must be accept or reject');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const key = text(stepKey, 'stepKey', 64, true);
      const safeEvidence = text(evidence, 'evidence', 8000);
      const safeNote = text(note, 'note', 2000);
      if (decision === 'accept' && !safeEvidence) throw new Error('accepting a verified step requires independent evidence');
      if (decision === 'reject' && !safeEvidence && !safeNote) throw new Error('rejecting a step requires a note or evidence');
      const fingerprint = hashRequest({ op: 'verifyStep', actor: safeActor, stepKey: key, decision, evidence: safeEvidence, note: safeNote });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      const execution = this.#project(row);
      this.#assertAuthorized(execution, authorizationId);
      this.#assertNotStopped(execution);
      if (!EXECUTION_VERIFY_STATUSES.includes(row.mission_status)) throw new Error(`cannot verify steps while mission is ${row.mission_status}`);
      this.#assertParticipant(row, safeActor, 'Verifying mission steps');
      const step = execution.steps.find((s) => s.key === key);
      if (!step) throw new Error(`step "${key}" not found`);
      if (step.status === 'verified') throw new Error(`step "${key}" is already verified`);
      if (step.status !== 'submitted') throw new Error(`cannot verify step "${key}" in status "${step.status}"`);
      if (step.assignee === safeActor) throw new Error(`independent verification required: assignee "${safeActor}" cannot verify step "${key}"`);
      const authorization = execution.authorization.id;
      if (decision === 'accept') {
        const detail = this.#seal({ kind: 'step_verified', execution: true, authorizationId: authorization, stepKey: key, decision: 'accept', evidence: safeEvidence, note: safeNote, attempt: step.attempts }, safeKey, fingerprint);
        this.#event(id, 'state_changed', `Step "${key}" verified by ${safeActor}.`, detail, safeActor);
      } else {
        const cycle = step.corrections + 1;
        const maxCycles = execution.limits.maxCorrectionCycles;
        const rejectDetail = this.#seal({ kind: 'step_rejected', execution: true, authorizationId: authorization, stepKey: key, decision: 'reject', evidence: safeEvidence, note: safeNote, cycle, attempt: step.attempts }, safeKey, fingerprint);
        this.#event(id, 'state_changed', `Verification of step "${key}" rejected by ${safeActor} (rejected submission ${cycle} of ${maxCycles}).`, rejectDetail, safeActor);
        if (cycle >= maxCycles) {
          this.#event(id, 'state_changed', `Step "${key}" blocked: correction cycle limit (${maxCycles}) reached.`, {
            kind: 'step_blocked', execution: true, authorizationId: authorization, stepKey: key,
            blockedReason: 'correction_cycle_limit', correctionCycles: cycle, maxCorrectionCycles: maxCycles,
          }, safeActor);
          const escalationId = `esc_${randomUUID().slice(0, 12)}`;
          this.#event(id, 'note', `Escalation recorded for step "${key}": correction cycle limit reached.`, {
            kind: 'escalation_recorded', execution: true, authorizationId: authorization, escalationId,
            stepKey: key, condition: 'correction_cycle_limit',
            reason: `Step "${key}" reached the correction cycle limit of ${maxCycles} rejected submission(s).`,
            source: 'correction_cycle_limit', raisedBy: 'system', previousStatus: null, blockStep: false,
          }, 'system');
        }
      }
      return this.get(id);
    });
  }
  stopExecution(id, { condition, reason, actor = 'owner', idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const safeCondition = text(condition, 'condition', 200, true);
      const safeReason = text(reason, 'reason', 2000, true);
      const fingerprint = hashRequest({ op: 'stopExecution', actor: safeActor, condition: safeCondition, reason: safeReason });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      this.#assertOwner(row, safeActor, 'Stopping mission execution');
      if (['completed','cancelled'].includes(row.mission_status)) throw new Error(`cannot stop execution for a ${row.mission_status} mission`);
      const execution = this.#project(row);
      if (execution.stop) return this.get(id);
      const stopId = `ms_${randomUUID().slice(0, 12)}`;
      const detail = this.#seal({ kind: 'execution_stopped', execution: true, stopId, condition: safeCondition, reason: safeReason }, safeKey, fingerprint);
      this.#event(id, 'note', `Execution stopped: ${safeCondition}. ${safeReason}`, detail, safeActor);
      return this.get(id);
    });
  }
  escalateExecution(id, { reason, condition = 'owner_attention', stepKey = null, actor = 'owner', authorizationId = null, idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const safeReason = text(reason, 'reason', 2000, true);
      const safeCondition = text(condition, 'condition', 200, true);
      const safeStepKey = stepKey == null ? null : text(stepKey, 'stepKey', 64, true);
      const fingerprint = hashRequest({ op: 'escalateExecution', actor: safeActor, reason: safeReason, condition: safeCondition, stepKey: safeStepKey });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      const execution = this.#project(row);
      this.#assertAuthorized(execution, authorizationId);
      this.#assertNotStopped(execution);
      if (['completed','cancelled'].includes(row.mission_status)) throw new Error(`cannot escalate execution while mission is ${row.mission_status}`);
      this.#assertParticipant(row, safeActor, 'Escalating mission execution');
      let step = null;
      if (safeStepKey) {
        step = execution.steps.find((s) => s.key === safeStepKey);
        if (!step) throw new Error(`step "${safeStepKey}" not found`);
        if (['verified','blocked'].includes(step.status)) throw new Error(`cannot escalate step "${safeStepKey}" in status "${step.status}"`);
      }
      const escalationId = `esc_${randomUUID().slice(0, 12)}`;
      const detail = this.#seal({
        kind: 'escalation_recorded', execution: true, authorizationId: execution.authorization.id, escalationId,
        stepKey: safeStepKey, condition: safeCondition, reason: safeReason, source: 'manual',
        blockStep: !!safeStepKey, previousStatus: step ? step.status : null,
      }, safeKey, fingerprint);
      this.#event(id, 'note', `Escalation recorded${safeStepKey ? ` for step "${safeStepKey}"` : ''}: ${safeCondition}. ${safeReason}`, detail, safeActor);
      return this.get(id);
    });
  }
  resolveEscalation(id, { escalationId, resolution, actor = 'owner', idempotencyKey = null } = {}) {
    return inTransaction(this.db, () => {
      const row = this.#row(id); if (!row) throw new Error('mission not found');
      const safeActor = text(actor, 'actor', 120, true);
      const safeKey = text(idempotencyKey, 'idempotencyKey', 120);
      const safeEscalationId = text(escalationId, 'escalationId', 80, true);
      const safeResolution = text(resolution, 'resolution', 2000, true);
      const fingerprint = hashRequest({ op: 'resolveEscalation', actor: safeActor, escalationId: safeEscalationId, resolution: safeResolution });
      if (this.#requestAlreadyHandled(id, safeKey, fingerprint)) return this.get(id);
      this.#assertOwner(row, safeActor, 'Resolving mission escalations');
      const execution = this.#project(row);
      this.#assertNotStopped(execution);
      if (['completed','cancelled'].includes(row.mission_status)) throw new Error(`cannot resolve escalations while mission is ${row.mission_status}`);
      const record = execution.escalations.find((e) => e.id === safeEscalationId);
      if (!record) throw new Error(`escalation "${safeEscalationId}" not found`);
      if (record.status !== 'open') throw new Error(`escalation "${safeEscalationId}" is already resolved`);
      const detail = this.#seal({ kind: 'escalation_resolved', execution: true, escalationId: safeEscalationId, resolution: safeResolution }, safeKey, fingerprint);
      this.#event(id, 'note', `Escalation ${safeEscalationId} resolved by ${safeActor}. ${safeResolution}`, detail, safeActor);
      return this.get(id);
    });
  }
}

export const MISSION_LIFECYCLE = LIFECYCLE;
export const MISSION_TRANSITIONS = TRANSITIONS;
