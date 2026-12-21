// V5 Prompt Autopilot — evidence-based gap detection and bounded corrective
// planning over canonical prompt requirements and acceptance criteria.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const int = (value, name, min, max) => {
  const n = Number(value); if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer between ${min} and ${max}`); return n;
};
export const DEFAULT_AUTOPILOT_CONFIG = Object.freeze({ maxCorrectionCycles: 2, maxDurationMinutes: 60, maxSpendUsd: 0, requiredImprovementPercent: 10, repeatedFailureThreshold: 2 });
const validateConfig = (config = {}) => {
  const c = { ...DEFAULT_AUTOPILOT_CONFIG };
  if (config == null || typeof config !== 'object' || Array.isArray(config)) throw new Error('config must be an object');
  if (config.maxCorrectionCycles !== undefined) c.maxCorrectionCycles = int(config.maxCorrectionCycles, 'maxCorrectionCycles', 0, 10);
  if (config.maxDurationMinutes !== undefined) c.maxDurationMinutes = int(config.maxDurationMinutes, 'maxDurationMinutes', 1, 10080);
  if (config.requiredImprovementPercent !== undefined) c.requiredImprovementPercent = Number(config.requiredImprovementPercent);
  if (!Number.isFinite(c.requiredImprovementPercent) || c.requiredImprovementPercent <= 0 || c.requiredImprovementPercent > 100) throw new Error('requiredImprovementPercent must be between 0 and 100');
  if (config.repeatedFailureThreshold !== undefined) c.repeatedFailureThreshold = int(config.repeatedFailureThreshold, 'repeatedFailureThreshold', 1, 10);
  if (config.maxSpendUsd !== undefined && Number(config.maxSpendUsd) !== 0) throw new Error('autopilot cannot authorize additional spending; maxSpendUsd must be 0');
  c.maxSpendUsd = 0;
  return c;
};

export class AutopilotService {
  constructor(db) { this.db = db; }
  #runRow(id) { return this.db.prepare('SELECT * FROM autopilot_runs WHERE id = ?').get(id) ?? null; }
  #gapView(row) {
    return {
      id: row.id, runId: row.run_id, promptId: row.prompt_id ?? null, projectId: row.project_id,
      sourceType: row.source_type, sourceId: row.source_id, requirementKey: row.requirement_key ?? null,
      gapType: row.gap_type, severity: row.severity, description: row.description, evidence: row.evidence ?? null,
      status: row.status, correctivePromptId: row.corrective_prompt_id ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #runView(row) {
    if (!row) return null;
    const gaps = this.db.prepare("SELECT * FROM autopilot_gaps WHERE run_id = ? ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, created_at ASC").all(row.id).map((g) => this.#gapView(g));
    const config = parse(row.config_json, {});
    return {
      id: row.id, projectId: row.project_id, promptId: row.prompt_id ?? null, scope: row.scope, status: row.status, cycle: row.cycle,
      config, gapCount: row.gap_count, openGapCount: gaps.filter((g) => ['open','drafted','corrected'].includes(g.status)).length,
      gaps, stoppedReason: row.stopped_reason ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  getRun(id) { return this.#runView(this.#runRow(id)); }
  list({ projectId = null, promptId = null, status = null } = {}) {
    let sql = 'SELECT * FROM autopilot_runs WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (promptId) { sql += ' AND prompt_id = ?'; args.push(promptId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC LIMIT 200';
    return this.db.prepare(sql).all(...args).map((r) => this.#runView(r));
  }
  analyze({ projectId = null, promptId = null, config = {} } = {}) {
    if (!projectId && !promptId) throw new Error('projectId or promptId is required');
    const safeConfig = validateConfig(config);
    let prompts;
    if (promptId) {
      const prompt = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
      if (!prompt) throw new Error('prompt not found');
      if (projectId && prompt.project_id !== projectId) throw new Error('prompt not found in the explicit project');
      projectId = prompt.project_id; prompts = [prompt];
    } else {
      if (!this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
      prompts = this.db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 200').all(projectId);
      if (!prompts.length) throw new Error('no prompts found in scope');
    }
    const gaps = []; const seen = new Set();
    const add = (prompt, g) => {
      const key = `${g.sourceType}:${g.sourceId}:${g.gapType}`;
      if (seen.has(key)) return; seen.add(key);
      gaps.push({ ...g, promptId: prompt.id, projectId: prompt.project_id });
    };
    for (const prompt of prompts) {
      if (['failed','blocked','cancelled','waiting'].includes(prompt.status)) {
        add(prompt, { sourceType: 'prompt', sourceId: prompt.id, gapType: `prompt_${prompt.status}`, severity: prompt.status === 'failed' ? 'high' : 'medium', description: `Prompt is ${prompt.status}: ${prompt.error || prompt.title || prompt.prompt_text.slice(0, 120)}`, evidence: prompt.error ?? null });
      }
      const criteria = this.db.prepare("SELECT * FROM acceptance_criteria WHERE prompt_id = ? AND scope_state <> 'removed' ORDER BY created_at ASC").all(prompt.id);
      for (const c of criteria) {
        if (c.status !== 'verified') add(prompt, { sourceType: 'acceptance_criterion', sourceId: c.id, gapType: `criterion_${c.status}`, severity: ['failed','blocked'].includes(c.status) ? 'high' : 'medium', description: `Acceptance criterion ${c.status}: ${c.criterion}`, evidence: c.evidence ?? null });
        else if (!c.evidence || !c.verified_by) add(prompt, { sourceType: 'acceptance_criterion', sourceId: c.id, gapType: 'verified_without_evidence', severity: 'high', description: `Acceptance criterion marked verified without evidence/verifier: ${c.criterion}`, evidence: c.evidence ?? null });
      }
      const requirements = this.db.prepare('SELECT * FROM prompt_requirements WHERE prompt_id = ? ORDER BY created_at ASC').all(prompt.id);
      for (const r of requirements) {
        if (r.status === 'superseded') continue;
        const tests = parse(r.tests_json, []);
        if (r.status === 'blocked') add(prompt, { sourceType: 'prompt_requirement', sourceId: r.id, requirementKey: r.requirement_key, gapType: 'blocked_requirement', severity: 'high', description: `Blocked requirement ${r.requirement_key}: ${r.wording}`, evidence: r.evidence ?? null });
        else if (r.status === 'pending') add(prompt, { sourceType: 'prompt_requirement', sourceId: r.id, requirementKey: r.requirement_key, gapType: 'unimplemented_requirement', severity: 'medium', description: `Requirement ${r.requirement_key} is still pending: ${r.wording}`, evidence: r.evidence ?? null });
        else if (r.status === 'implemented' && tests.length === 0) add(prompt, { sourceType: 'prompt_requirement', sourceId: r.id, requirementKey: r.requirement_key, gapType: 'missing_tests', severity: 'high', description: `Requirement ${r.requirement_key} is marked implemented but has no test evidence: ${r.wording}`, evidence: r.evidence ?? null });
        else if (['implemented','tested'].includes(r.status)) add(prompt, { sourceType: 'prompt_requirement', sourceId: r.id, requirementKey: r.requirement_key, gapType: 'unverified_requirement', severity: 'medium', description: `Requirement ${r.requirement_key} is ${r.status} but not independently verified: ${r.wording}`, evidence: r.evidence ?? null });
        else if (r.status === 'verified' && (!r.evidence || !r.verified_by)) add(prompt, { sourceType: 'prompt_requirement', sourceId: r.id, requirementKey: r.requirement_key, gapType: 'verified_without_evidence', severity: 'high', description: `Requirement ${r.requirement_key} is marked verified without evidence/independent verifier.`, evidence: r.evidence ?? null });
      }
      if (prompt.status === 'completed' && criteria.length === 0 && requirements.length === 0) add(prompt, { sourceType: 'prompt', sourceId: prompt.id, gapType: 'missing_acceptance_definition', severity: 'high', description: `Prompt is completed but has no acceptance criteria or requirement records to verify: ${prompt.title || prompt.prompt_text.slice(0, 120)}`, evidence: null });
    }
    const id = `au_${randomUUID().slice(0, 12)}`; const at = now();
    const status = gaps.length ? 'open' : 'verified';
    this.db.prepare('INSERT INTO autopilot_runs (id,project_id,prompt_id,scope,status,cycle,config_json,gap_count,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, promptId || null, promptId ? 'prompt' : 'project', status, 1, JSON.stringify(safeConfig), gaps.length, at, at);
    const insert = this.db.prepare(`INSERT INTO autopilot_gaps (id,run_id,prompt_id,project_id,source_type,source_id,requirement_key,gap_type,severity,description,evidence,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'open',?,?)`);
    for (const g of gaps) insert.run(`ag_${randomUUID().slice(0, 12)}`, id, g.promptId, g.projectId, g.sourceType, g.sourceId, g.requirementKey ?? null, g.gapType, g.severity, g.description, g.evidence ?? null, at, at);
    return this.getRun(id);
  }
  #recomputeRun(runId) {
    const gaps = this.db.prepare('SELECT status FROM autopilot_gaps WHERE run_id = ?').all(runId);
    const run = this.#runRow(runId); if (!run) return;
    let status = 'open';
    if (gaps.length && gaps.every((g) => ['verified','dismissed'].includes(g.status))) status = 'verified';
    else if (gaps.some((g) => g.status === 'corrected')) status = 'verifying';
    else if (gaps.some((g) => g.status === 'drafted')) status = 'drafted';
    this.db.prepare('UPDATE autopilot_runs SET status=?, updated_at=? WHERE id=?').run(status, now(), runId);
  }
  updateGap(gapId, { status, evidence = null, correctivePromptId = null, projectId = null } = {}) {
    const row = this.db.prepare('SELECT * FROM autopilot_gaps WHERE id = ?').get(gapId);
    if (!row) throw new Error('gap not found');
    if (projectId && row.project_id !== projectId) throw new Error('gap not found in the explicit project');
    if (!['open','drafted','corrected','verified','dismissed'].includes(status)) throw new Error('invalid gap status');
    const promptId = correctivePromptId ?? row.corrective_prompt_id;
    if (status === 'corrected') {
      if (!promptId) throw new Error('corrected gap requires a corrective prompt id');
      const p = this.db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(promptId);
      if (!p || p.project_id !== row.project_id) throw new Error('corrective prompt not found in the explicit project');
    }
    const ev = evidence !== null ? text(evidence, 'evidence', 8000) : row.evidence;
    if (status === 'verified' && !ev) throw new Error('verified gap requires evidence');
    const run = this.#runRow(row.run_id);
    if (run?.status === 'stopped') throw new Error('autopilot run is stopped');
    this.db.prepare('UPDATE autopilot_gaps SET status=?, evidence=?, corrective_prompt_id=?, updated_at=? WHERE id=?').run(status, ev, promptId, now(), gapId);
    this.#recomputeRun(row.run_id);
    return this.#gapView(this.db.prepare('SELECT * FROM autopilot_gaps WHERE id = ?').get(gapId));
  }
  stopRun(id, { reason } = {}) {
    const why = text(reason, 'reason', 2000, true);
    if (!this.#runRow(id)) throw new Error('autopilot run not found');
    this.db.prepare("UPDATE autopilot_runs SET status='stopped', stopped_reason=?, updated_at=? WHERE id=?").run(why, now(), id);
    return this.getRun(id);
  }
  plan(id) {
    const run = this.getRun(id); if (!run) throw new Error('autopilot run not found');
    const open = run.gaps.filter((g) => ['open','drafted','corrected'].includes(g.status));
    return {
      runId: run.id, projectId: run.projectId, promptId: run.promptId, cycle: run.cycle, config: run.config,
      correctivePlan: {
        objective: `Close ${open.length} evidence-based gap(s) for this prompt scope without extending owner-approved requirements.`,
        gapIds: open.map((g) => g.id),
        requirements: open.map((g) => ({ gapId: g.id, promptId: g.promptId, severity: g.severity, description: g.description, sourceType: g.sourceType, sourceId: g.sourceId })),
        constraints: ['Preserve original requirement identity and approved scope', 'No additional spending', 'Independent verification required for verified gaps', 'Stop when no measurable progress, owner input needed, or cycle/time limit reached'],
        maxCorrectionCycles: run.config.maxCorrectionCycles, maxDurationMinutes: run.config.maxDurationMinutes,
        maxSpendUsd: 0, requiredImprovementPercent: run.config.requiredImprovementPercent, independentVerificationRequired: true,
        executionStatus: 'plan_only_not_executed',
      },
    };
  }
  summary({ projectId = null } = {}) {
    const runs = this.list({ projectId });
    const byStatus = {}; for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const gaps = runs.flatMap((r) => r.gaps);
    const bySeverity = {}; for (const g of gaps.filter((g) => ['open','drafted','corrected'].includes(g.status))) bySeverity[g.severity] = (bySeverity[g.severity] ?? 0) + 1;
    return { totalRuns: runs.length, byStatus, openGaps: gaps.filter((g) => ['open','drafted','corrected'].includes(g.status)).length, bySeverity };
  }
}
