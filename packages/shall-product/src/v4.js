// V4 governance services: prompt requirement traceability, strategic objectives
// and independent verification. They add metadata and evidence around the one
// prompt/work-item store; none of them execute or schedule work themselves.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const idOf = (prefix) => `${prefix}_${randomUUID().slice(0, 12)}`;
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

export class TraceabilityService {
  constructor(db) { this.db = db; }
  #prompt(promptId, projectId = null) {
    const row = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
    if (!row) throw new Error('prompt not found');
    if (projectId != null && row.project_id !== projectId) throw new Error('prompt not found in the explicit project');
    return row;
  }
  #view(row) {
    return {
      id: row.id, promptId: row.prompt_id, projectId: row.project_id, requirementKey: row.requirement_key,
      wording: row.wording, humanReadable: row.human_readable ?? null, sourceVersion: row.source_version,
      status: row.status, assignedAgent: row.assigned_agent ?? null, files: parse(row.files_json, []),
      commits: parse(row.commits_json, []), tests: parse(row.tests_json, []), evidence: row.evidence ?? null,
      verifiedBy: row.verified_by ?? null, verifiedAt: row.verified_at ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  addRequirements(promptId, { projectId = null, requirements = [] } = {}) {
    const prompt = this.#prompt(promptId, projectId);
    if (!Array.isArray(requirements) || requirements.length === 0 || requirements.length > 200) throw new Error('requirements must be an array of 1–200 items');
    const used = new Set(this.db.prepare('SELECT requirement_key FROM prompt_requirements WHERE prompt_id = ?').all(promptId).map((r) => r.requirement_key));
    let next = 1; const at = now(); const ids = [];
    for (const item of requirements) {
      const obj = typeof item === 'string' ? { wording: item } : item;
      if (!obj || typeof obj !== 'object') throw new Error('each requirement must be a string or object');
      const wording = text(obj.wording, 'requirement wording', 4000, true);
      const human = text(obj.humanReadable ?? obj.human_readable ?? null, 'humanReadable', 1000);
      let key = obj.key ? String(obj.key) : null;
      if (key && !/^[A-Za-z0-9_.:-]{1,40}$/.test(key)) throw new Error('requirement key is invalid');
      if (!key) { while (used.has(`R${next}`)) next++; key = `R${next}`; }
      if (used.has(key)) throw new Error(`duplicate requirement key ${key}`);
      used.add(key);
      const id = idOf('req');
      this.db.prepare(`INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,human_readable,source_version,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'pending',?,?)`).run(id, promptId, prompt.project_id, key, wording, human, prompt.version ?? 1, at, at);
      ids.push(id);
    }
    return ids.map((id) => this.#view(this.db.prepare('SELECT * FROM prompt_requirements WHERE id = ?').get(id)));
  }
  list({ projectId = null, promptId = null, status = null } = {}) {
    let sql = `SELECT r.*, p.version AS prompt_version, p.title AS prompt_title, p.prompt_text
      FROM prompt_requirements r JOIN prompt_runs p ON p.id = r.prompt_id WHERE 1=1`;
    const args = [];
    if (projectId) { sql += ' AND r.project_id = ?'; args.push(projectId); }
    if (promptId) { sql += ' AND r.prompt_id = ?'; args.push(promptId); }
    if (status) { sql += ' AND r.status = ?'; args.push(status); }
    sql += ' ORDER BY r.created_at ASC, r.rowid ASC LIMIT 2000';
    return this.db.prepare(sql).all(...args).map((r) => ({ ...this.#view(r), promptVersion: r.prompt_version ?? null, promptTitle: r.prompt_title?.trim() || r.prompt_text.trim().slice(0, 100) }));
  }
  update(id, { projectId = null, status, assignedAgent, files, commits, tests, evidence, verifiedBy, humanReadable } = {}) {
    const row = this.db.prepare('SELECT * FROM prompt_requirements WHERE id = ?').get(id);
    if (!row) throw new Error('requirement not found');
    if (projectId != null && row.project_id !== projectId) throw new Error('requirement not found in the explicit project');
    const allowed = ['pending','implemented','tested','verified','blocked','superseded'];
    const nextStatus = status ?? row.status;
    if (!allowed.includes(nextStatus)) throw new Error('invalid requirement status');
    const nextEvidence = evidence === undefined ? row.evidence : text(evidence, 'evidence', 8000);
    const nextTests = tests === undefined ? parse(row.tests_json, []) : stringList(tests, 'tests');
    const nextVerifiedBy = verifiedBy === undefined ? row.verified_by : text(verifiedBy, 'verifiedBy', 160);
    if ((nextStatus === 'tested' || nextStatus === 'verified') && !nextEvidence && nextTests.length === 0) throw new Error('tested/verified requirements need tests or evidence');
    if (nextStatus === 'verified' && (!nextEvidence || !nextVerifiedBy)) throw new Error('verified requirements need evidence and an independent verifiedBy');
    const at = now();
    this.db.prepare(`UPDATE prompt_requirements SET status=?, assigned_agent=?, files_json=?, commits_json=?, tests_json=?, evidence=?, verified_by=?, verified_at=?, human_readable=COALESCE(?, human_readable), updated_at=? WHERE id=?`).run(
      nextStatus, assignedAgent === undefined ? row.assigned_agent : text(assignedAgent, 'assignedAgent', 160),
      JSON.stringify(files === undefined ? parse(row.files_json, []) : stringList(files, 'files')),
      JSON.stringify(commits === undefined ? parse(row.commits_json, []) : stringList(commits, 'commits')),
      JSON.stringify(nextTests), nextEvidence, nextVerifiedBy, nextStatus === 'verified' ? at : row.verified_at, humanReadable === undefined ? null : text(humanReadable, 'humanReadable', 1000), at, id,
    );
    return this.#view(this.db.prepare('SELECT * FROM prompt_requirements WHERE id = ?').get(id));
  }
  matrix({ projectId = null, promptId = null } = {}) {
    const rows = this.list({ projectId, promptId });
    const counts = { total: rows.length, pending: 0, implemented: 0, tested: 0, verified: 0, blocked: 0, superseded: 0 };
    for (const r of rows) counts[r.status]++;
    const unverified = rows.filter((r) => !['verified','superseded'].includes(r.status));
    const missingTests = rows.filter((r) => r.status === 'implemented' && r.tests.length === 0);
    return { rows, counts, unverified, missingTests };
  }
}

export class ObjectiveService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM objectives WHERE id = ?').get(id) ?? null; }
  #view(row) {
    if (!row) return null;
    const milestones = this.db.prepare('SELECT * FROM objective_milestones WHERE objective_id = ? ORDER BY position ASC, rowid ASC').all(row.id).map((m) => ({
      id: m.id, title: m.title, status: m.status, dueAt: m.due_at ?? null, evidence: m.evidence ?? null, position: m.position, updatedAt: m.updated_at,
    }));
    return {
      id: row.id, projectId: row.project_id ?? null, title: row.title, businessJustification: row.business_justification ?? null,
      scope: row.scope ?? null, exclusions: row.exclusions ?? null, successCriteria: parse(row.success_criteria_json, []),
      owner: row.owner ?? null, dependencies: parse(row.dependencies_json, []), riskAssessment: row.risk_assessment ?? null,
      budget: row.budget ?? null, deadline: row.deadline ?? null, status: row.status, evidence: row.evidence ?? null,
      milestones, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  create({ projectId = null, title, businessJustification = null, scope = null, exclusions = null, successCriteria = [], owner = null, dependencies = [], riskAssessment = null, budget = null, deadline = null } = {}) {
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const id = idOf('obj'); const at = now();
    this.db.prepare(`INSERT INTO objectives (id,project_id,title,business_justification,scope,exclusions,success_criteria_json,owner,dependencies_json,risk_assessment,budget,deadline,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?)`).run(
      id, projectId, text(title, 'title', 240, true), text(businessJustification, 'businessJustification', 4000), text(scope, 'scope', 4000),
      text(exclusions, 'exclusions', 4000), JSON.stringify(stringList(successCriteria, 'successCriteria')), text(owner, 'owner', 160),
      JSON.stringify(stringList(dependencies, 'dependencies')), text(riskAssessment, 'riskAssessment', 2000), text(budget, 'budget', 200), text(deadline, 'deadline', 60), at, at,
    );
    return this.get(id);
  }
  get(id) { return this.#view(this.#row(id)); }
  list({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM objectives WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'blocked\' THEN 1 WHEN \'draft\' THEN 2 ELSE 3 END, updated_at DESC';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  update(id, patch = {}) {
    const row = this.#row(id); if (!row) throw new Error('objective not found');
    const sets = []; const args = [];
    const fields = { title: ['title', 240, true], businessJustification: ['business_justification', 4000], scope: ['scope', 4000], exclusions: ['exclusions', 4000], owner: ['owner', 160], riskAssessment: ['risk_assessment', 2000], budget: ['budget', 200], deadline: ['deadline', 60], evidence: ['evidence', 8000] };
    for (const [key, [col, max, required]] of Object.entries(fields)) if (patch[key] !== undefined) { sets.push(`${col} = ?`); args.push(text(patch[key], key, max, required)); }
    if (patch.successCriteria !== undefined) { sets.push('success_criteria_json = ?'); args.push(JSON.stringify(stringList(patch.successCriteria, 'successCriteria'))); }
    if (patch.dependencies !== undefined) { sets.push('dependencies_json = ?'); args.push(JSON.stringify(stringList(patch.dependencies, 'dependencies'))); }
    if (patch.status !== undefined) {
      if (!['draft','active','blocked','completed','cancelled'].includes(patch.status)) throw new Error('invalid objective status');
      sets.push('status = ?'); args.push(patch.status);
      // Keep the V5 mission lifecycle aligned when the legacy objective route is used.
      sets.push('mission_status = ?'); args.push(patch.status);
    }
    if (patch.status === 'completed' && !(patch.evidence ?? row.evidence)) throw new Error('completing an objective requires evidence');
    if (!sets.length) return this.get(id);
    sets.push('updated_at = ?'); args.push(now(), id);
    this.db.prepare(`UPDATE objectives SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.get(id);
  }
  addMilestone(objectiveId, { title, dueAt = null } = {}) {
    if (!this.#row(objectiveId)) throw new Error('objective not found');
    const id = idOf('ms'); const at = now();
    const position = (this.db.prepare('SELECT COALESCE(MAX(position),-1) p FROM objective_milestones WHERE objective_id = ?').get(objectiveId).p ?? -1) + 1;
    this.db.prepare('INSERT INTO objective_milestones (id,objective_id,title,due_at,position,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, objectiveId, text(title, 'title', 240, true), text(dueAt, 'dueAt', 60), position, at, at);
    return this.get(objectiveId);
  }
  updateMilestone(id, { title, status, dueAt, evidence } = {}) {
    const row = this.db.prepare('SELECT * FROM objective_milestones WHERE id = ?').get(id);
    if (!row) throw new Error('milestone not found');
    if (status !== undefined && !['pending','in_progress','blocked','done','cancelled'].includes(status)) throw new Error('invalid milestone status');
    if (status === 'done' && !(evidence ?? row.evidence)) throw new Error('done milestones require evidence');
    this.db.prepare('UPDATE objective_milestones SET title=COALESCE(?,title), status=COALESCE(?,status), due_at=COALESCE(?,due_at), evidence=COALESCE(?,evidence), updated_at=? WHERE id=?')
      .run(text(title, 'title', 240), status ?? null, text(dueAt, 'dueAt', 60), text(evidence, 'evidence', 4000), now(), id);
    return this.get(row.objective_id);
  }
}

export class VerificationService {
  constructor(db) { this.db = db; }
  #run(id) { return this.db.prepare('SELECT * FROM verification_runs WHERE id = ?').get(id) ?? null; }
  #finding(id) { return this.db.prepare('SELECT * FROM verification_findings WHERE id = ?').get(id) ?? null; }
  #findingView(row) {
    return {
      id: row.id, runId: row.run_id, severity: row.severity, title: row.title, detail: row.detail ?? null,
      reproducibleEvidence: row.reproducible_evidence ?? null, status: row.status, correctivePromptId: row.corrective_prompt_id ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #runView(row) {
    if (!row) return null;
    const findings = this.db.prepare('SELECT * FROM verification_findings WHERE run_id = ? ORDER BY CASE severity WHEN \'critical\' THEN 0 WHEN \'high\' THEN 1 WHEN \'medium\' THEN 2 ELSE 3 END, created_at ASC').all(row.id).map((f) => this.#findingView(f));
    return {
      id: row.id, projectId: row.project_id, promptId: row.prompt_id ?? null, title: row.title, scope: row.scope ?? null,
      status: row.status, reviewer: row.reviewer ?? null, independenceConfirmed: Boolean(row.independence_confirmed),
      summary: row.summary ?? null, findings, openFindings: findings.filter((f) => f.status === 'open').length,
      createdAt: row.created_at, completedAt: row.completed_at ?? null, updatedAt: row.updated_at,
    };
  }
  createRun({ projectId, promptId = null, title, scope = null, reviewer = null, independenceConfirmed = false } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (promptId) { const p = this.db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(promptId); if (!p || p.project_id !== projectId) throw new Error('prompt not found in the explicit project'); }
    const id = idOf('vr'); const at = now();
    this.db.prepare(`INSERT INTO verification_runs (id,project_id,prompt_id,title,scope,status,reviewer,independence_confirmed,created_at,updated_at)
      VALUES (?,?,?,?,?,'open',?,?,?,?)`).run(id, projectId, promptId, text(title, 'title', 240, true), text(scope, 'scope', 2000), text(reviewer, 'reviewer', 160), independenceConfirmed ? 1 : 0, at, at);
    return this.getRun(id);
  }
  getRun(id) { return this.#runView(this.#run(id)); }
  listRuns({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM verification_runs WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#runView(r));
  }
  addFinding(runId, { severity = 'medium', title, detail = null, reproducibleEvidence } = {}) {
    const run = this.#run(runId); if (!run) throw new Error('verification run not found');
    if (!['low','medium','high','critical'].includes(severity)) throw new Error('invalid severity');
    if (!reproducibleEvidence || !String(reproducibleEvidence).trim()) throw new Error('reproducible evidence is required for a finding');
    const id = idOf('vf'); const at = now();
    this.db.prepare('INSERT INTO verification_findings (id,run_id,severity,title,detail,reproducible_evidence,status,created_at,updated_at) VALUES (?,?,?,?,?,?,\'open\',?,?)')
      .run(id, runId, severity, text(title, 'title', 240, true), text(detail, 'detail', 4000), text(reproducibleEvidence, 'reproducibleEvidence', 8000), at, at);
    return this.#findingView(this.#finding(id));
  }
  updateFinding(id, { status, correctivePromptId = null } = {}) {
    const row = this.#finding(id); if (!row) throw new Error('finding not found');
    if (!['open','fixed','verified','accepted_risk'].includes(status)) throw new Error('invalid finding status');
    const corrective = correctivePromptId ?? row.corrective_prompt_id;
    if (status === 'fixed' && !corrective) throw new Error('fixed findings require a corrective prompt id');
    if (corrective) { const p = this.db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(corrective); const run = this.#run(row.run_id); if (!p || p.project_id !== run.project_id) throw new Error('corrective prompt not found in the explicit project'); }
    this.db.prepare('UPDATE verification_findings SET status=?, corrective_prompt_id=?, updated_at=? WHERE id=?').run(status, corrective, now(), id);
    return this.#findingView(this.#finding(id));
  }
  completeRun(id, { summary = null, reviewer = null, independenceConfirmed = false } = {}) {
    const run = this.#run(id); if (!run) throw new Error('verification run not found');
    const nextReviewer = reviewer ?? run.reviewer; if (!nextReviewer) throw new Error('reviewer is required to complete verification');
    if (independenceConfirmed !== true && !run.independence_confirmed) throw new Error('independence confirmation is required to complete verification');
    const open = this.db.prepare("SELECT COUNT(*) c FROM verification_findings WHERE run_id = ? AND status NOT IN ('verified','accepted_risk')").get(id).c;
    if (open > 0) throw new Error(`${open} open finding(s) must be fixed and verified before completion`);
    const at = now();
    this.db.prepare("UPDATE verification_runs SET status='completed', reviewer=?, independence_confirmed=1, summary=?, completed_at=?, updated_at=? WHERE id=?").run(nextReviewer, text(summary, 'summary', 4000), at, at, id);
    return this.getRun(id);
  }
  cancelRun(id) {
    if (!this.#run(id)) throw new Error('verification run not found');
    this.db.prepare("UPDATE verification_runs SET status='cancelled', updated_at=? WHERE id=?").run(now(), id);
    return this.getRun(id);
  }
  readiness({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const runs = this.listRuns({ projectId });
    const completed = runs.filter((r) => r.status === 'completed' && r.independenceConfirmed);
    const allFindings = runs.flatMap((r) => r.findings);
    const open = allFindings.filter((f) => f.status === 'open');
    const awaitingVerification = allFindings.filter((f) => f.status === 'fixed');
    const verified = allFindings.filter((f) => f.status === 'verified');
    const criteria = this.db.prepare("SELECT status, COUNT(*) c FROM acceptance_criteria WHERE project_id = ? AND scope_state <> 'removed' GROUP BY status").all(projectId);
    const criteriaCounts = Object.fromEntries(criteria.map((c) => [c.status, c.c]));
    const ready = open.length === 0 && awaitingVerification.length === 0 && completed.length > 0 && (criteriaCounts.pending ?? 0) === 0 && (criteriaCounts.failed ?? 0) === 0 && (criteriaCounts.blocked ?? 0) === 0;
    const reasons = [];
    if (!completed.length) reasons.push('no completed independent verification run');
    if (open.length) reasons.push(`${open.length} open finding(s)`);
    if (awaitingVerification.length) reasons.push(`${awaitingVerification.length} fixed finding(s) awaiting independent verification`);
    if (criteriaCounts.pending) reasons.push(`${criteriaCounts.pending} pending acceptance criterion/criteria`);
    if (criteriaCounts.failed) reasons.push(`${criteriaCounts.failed} failed acceptance criterion/criteria`);
    if (criteriaCounts.blocked) reasons.push(`${criteriaCounts.blocked} blocked acceptance criterion/criteria`);
    return {
      projectId, ready, reasons,
      metrics: { runsTotal: runs.length, runsCompleted: completed.length, findingsTotal: allFindings.length, findingsOpen: open.length, findingsAwaitingVerification: awaitingVerification.length, findingsVerified: verified.length, findingsAcceptedRisk: allFindings.filter((f) => f.status === 'accepted_risk').length, acceptanceCriteria: criteriaCounts },
      openFindings: open, completedRuns: completed.map((r) => ({ id: r.id, title: r.title, reviewer: r.reviewer, completedAt: r.completedAt })),
      evidencePolicy: 'Readiness is a boolean over recorded runs, findings and acceptance criteria; no arbitrary score is calculated.',
    };
  }
}
