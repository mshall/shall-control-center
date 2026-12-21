// V5 Synthetic Users & Customer Journey Testing — configured personas and
// explicitly synthetic, evidence-bearing journey results.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const SYNTHETIC_EXPERIENCE_LEVELS = ['novice','intermediate','expert'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const stringList = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || v.length > 1000)) throw new Error(`${name} must be an array of strings`);
  return value.map((v) => v.trim()).filter(Boolean);
};
const nonNegInt = (value, name, required = false) => {
  if (value == null && !required) return null;
  const n = Number(value); if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`); return n;
};
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

export class SyntheticUserService {
  constructor(db) { this.db = db; }
  #personaRow(id) { return this.db.prepare('SELECT * FROM synthetic_personas WHERE id = ?').get(id) ?? null; }
  #personaView(row) {
    if (!row) return null;
    return {
      id: row.id, projectId: row.project_id, name: row.name, role: row.role, goals: JSON.parse(row.goals_json || '[]'),
      experienceLevel: row.experience_level, language: row.language, accessibilityNeeds: row.accessibility_needs ?? null,
      device: row.device ?? null, permissions: JSON.parse(row.permissions_json || '[]'), domainKnowledge: row.domain_knowledge ?? null,
      expectedWorkflows: JSON.parse(row.expected_workflows_json || '[]'), expectedOutcomes: JSON.parse(row.expected_outcomes_json || '[]'),
      allowedTestData: row.allowed_test_data ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  createPersona({ projectId, name, role, goals = [], experienceLevel = 'intermediate', language = 'en', accessibilityNeeds = null, device = null, permissions = [], domainKnowledge = null, expectedWorkflows = [], expectedOutcomes = [], allowedTestData = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (!SYNTHETIC_EXPERIENCE_LEVELS.includes(experienceLevel)) throw new Error('invalid experience level');
    const id = `sp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO synthetic_personas (id,project_id,name,role,goals_json,experience_level,language,accessibility_needs,device,permissions_json,domain_knowledge,expected_workflows_json,expected_outcomes_json,allowed_test_data,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, text(name, 'name', 160, true), text(role, 'role', 160, true), JSON.stringify(stringList(goals, 'goals')), experienceLevel, text(language, 'language', 30, true), text(accessibilityNeeds, 'accessibilityNeeds', 2000), text(device, 'device', 160), JSON.stringify(stringList(permissions, 'permissions')), text(domainKnowledge, 'domainKnowledge', 2000), JSON.stringify(stringList(expectedWorkflows, 'expectedWorkflows')), JSON.stringify(stringList(expectedOutcomes, 'expectedOutcomes')), text(allowedTestData, 'allowedTestData', 2000), at, at);
    return this.getPersona(id);
  }
  getPersona(id) { return this.#personaView(this.#personaRow(id)); }
  listPersonas({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    return this.db.prepare('SELECT * FROM synthetic_personas WHERE project_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 300').all(projectId).map((r) => this.#personaView(r));
  }
  #runRow(id) { return this.db.prepare('SELECT * FROM synthetic_journey_runs WHERE id = ?').get(id) ?? null; }
  #runView(row) {
    if (!row) return null;
    const persona = this.#personaRow(row.persona_id);
    return {
      id: row.id, projectId: row.project_id, personaId: row.persona_id, personaName: persona?.name ?? null, personaRole: persona?.role ?? null,
      title: row.title, environment: row.environment, applicationUrl: row.application_url ?? null, status: row.status,
      taskSuccess: row.task_success == null ? null : Boolean(row.task_success), interactions: row.interactions ?? null, durationMs: row.duration_ms ?? null,
      validationFailures: row.validation_failures, navigationIssues: row.navigation_issues, missingFeedback: row.missing_feedback,
      unnecessarySteps: row.unnecessary_steps, recoveryNotes: row.recovery_notes ?? null, accessibilityIssues: row.accessibility_issues ?? null,
      mobileIssues: row.mobile_issues ?? null, missingPermissions: row.missing_permissions ?? null, evidence: row.evidence ?? null,
      notes: row.notes ?? null, recordedBy: row.recorded_by ?? null, recordedAt: row.recorded_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
      labels: { evidenceType: 'synthetic_persona_result', notHumanResearch: true },
    };
  }
  createRun({ projectId, personaId, title, environment = 'synthetic', applicationUrl = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const persona = this.#personaRow(personaId); if (!persona || persona.project_id !== projectId) throw new Error('persona not found in the explicit project');
    const id = `sj_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO synthetic_journey_runs (id,project_id,persona_id,title,environment,application_url,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, personaId, text(title, 'title', 240, true), text(environment, 'environment', 80, true), text(applicationUrl, 'applicationUrl', 2000), 'planned', at, at);
    return this.getRun(id);
  }
  getRun(id) { return this.#runView(this.#runRow(id)); }
  listRuns({ projectId = null, personaId = null, status = null } = {}) {
    let sql = 'SELECT * FROM synthetic_journey_runs WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (personaId) { sql += ' AND persona_id = ?'; args.push(personaId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#runView(r));
  }
  recordResult(runId, { taskSuccess, interactions, durationMs, validationFailures = 0, navigationIssues = 0, missingFeedback = 0, unnecessarySteps = 0, recoveryNotes = null, accessibilityIssues = null, mobileIssues = null, missingPermissions = null, evidence, notes = null, recordedBy = 'owner' } = {}) {
    const row = this.#runRow(runId); if (!row) throw new Error('synthetic journey run not found');
    if (row.status !== 'planned') throw new Error(`journey run is ${row.status}; only planned runs can record a result`);
    if (taskSuccess === undefined) throw new Error('taskSuccess boolean is required');
    const success = bool(taskSuccess) ? 1 : 0;
    const inter = nonNegInt(interactions, 'interactions', true); const dur = nonNegInt(durationMs, 'durationMs', true);
    const vf = nonNegInt(validationFailures, 'validationFailures'); const ni = nonNegInt(navigationIssues, 'navigationIssues');
    const mf = nonNegInt(missingFeedback, 'missingFeedback'); const us = nonNegInt(unnecessarySteps, 'unnecessarySteps');
    const ev = text(evidence, 'evidence', 8000, true); const at = now();
    this.db.prepare(`UPDATE synthetic_journey_runs SET status='completed', task_success=?, interactions=?, duration_ms=?, validation_failures=?, navigation_issues=?, missing_feedback=?, unnecessary_steps=?, recovery_notes=?, accessibility_issues=?, mobile_issues=?, missing_permissions=?, evidence=?, notes=?, recorded_by=?, recorded_at=?, updated_at=? WHERE id=?`).run(success, inter, dur, vf ?? 0, ni ?? 0, mf ?? 0, us ?? 0, text(recoveryNotes, 'recoveryNotes', 4000), text(accessibilityIssues, 'accessibilityIssues', 4000), text(mobileIssues, 'mobileIssues', 4000), text(missingPermissions, 'missingPermissions', 4000), ev, text(notes, 'notes', 4000), recordedBy || 'owner', at, at, runId);
    return this.getRun(runId);
  }
  closeRun(runId, { status, reason } = {}) {
    const row = this.#runRow(runId); if (!row) throw new Error('synthetic journey run not found');
    if (!['failed','cancelled'].includes(status)) throw new Error('status must be failed or cancelled');
    if (row.status !== 'planned') throw new Error(`journey run is ${row.status}; only planned runs can be closed`);
    const why = text(reason, 'reason', 4000, true); const at = now();
    this.db.prepare('UPDATE synthetic_journey_runs SET status=?, notes=COALESCE(?, notes), updated_at=? WHERE id=?').run(status, why, at, runId);
    return this.getRun(runId);
  }
  summary({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const personas = this.listPersonas({ projectId }); const runs = this.listRuns({ projectId }); const completed = runs.filter((r) => r.status === 'completed');
    const successes = completed.filter((r) => r.taskSuccess).length; const failures = completed.filter((r) => r.taskSuccess === false).length;
    const avg = (key) => completed.length ? Math.round((completed.reduce((sum, r) => sum + (r[key] ?? 0), 0) / completed.length) * 10) / 10 : null;
    return {
      projectId, personas: personas.length, totalRuns: runs.length, completedRuns: completed.length, successes, failures,
      plannedRuns: runs.filter((r) => r.status === 'planned').length, closedRuns: runs.filter((r) => ['failed','cancelled'].includes(r.status)).length,
      taskSuccessRate: completed.length ? { numerator: successes, denominator: completed.length, value: successes / completed.length } : null,
      meanInteractions: avg('interactions'), meanDurationMs: avg('durationMs'),
      totalValidationFailures: completed.reduce((n, r) => n + r.validationFailures, 0), totalNavigationIssues: completed.reduce((n, r) => n + r.navigationIssues, 0),
      note: 'Synthetic persona results only; not genuine human usability research or customer feedback. Rates use completed runs as the denominator; small samples limit confidence.',
    };
  }
}
