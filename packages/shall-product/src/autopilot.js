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

// Owner-authorized corrective plan queueing. This is the only "execution"
// Prompt Autopilot performs: an explicit owner supplies the run and the exact
// gap ids they authorize, and bounded read-only (`mode = 'plan'`) corrective
// prompt records are queued. No provider spend, no work item, no code change,
// no automatic remediation and no automatic verification happen here. The
// queued prompts are ordinary prompt_runs rows picked up by the existing
// scheduler; because mode is 'plan' the runtime answers them read-only without
// creating engineering work or falling back to a metered provider.
const PRIORITY_BY_SEVERITY = Object.freeze({ critical: 'critical', high: 'high', medium: 'medium', low: 'low' });
const AUTOPILOT_PROMPT_PREFIX = 'pr_ap_';
const EXECUTION_ACTION = 'autopilot.execution';
const STEP_QUEUED_ACTION = 'autopilot.step_queued';
const STEP_FAILED_ACTION = 'autopilot.step_failed';
const STEP_CANCELLED_ACTION = 'autopilot.step_cancelled';
const MAX_STEPS_PER_EXECUTION = 10;
const PROMPT_TEXT_MAX = 20000;
const TITLE_MAX = 240;
const inTransaction = (db, fn) => {
  if (typeof db.isTransaction === 'boolean' && db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (error) { try { db.exec('ROLLBACK'); } catch { /* no active transaction */ } throw error; }
};

export class AutopilotService {
  constructor(db, { now: clock = null } = {}) {
    this.db = db;
    this.clock = typeof clock === 'function'
      ? () => { const value = clock(); const date = value instanceof Date ? value : new Date(value); if (Number.isNaN(date.getTime())) throw new Error('now() must return a valid date'); return date; }
      : () => new Date();
  }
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
    const at = now();
    inTransaction(this.db, () => {
      this.db.prepare("UPDATE autopilot_runs SET status='stopped', stopped_reason=?, updated_at=? WHERE id=?").run(why, at, id);
      this.#cancelQueuedSteps(id, why, at);
    });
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
  // -------------------------------------------------------------------------
  // Owner-authorized, bounded, idempotent corrective plan queueing.
  // -------------------------------------------------------------------------
  #assertOwner(projectId, authorizedBy) {
    if (typeof authorizedBy !== 'string' || !authorizedBy.trim() || authorizedBy.length > 160) throw new Error('authorizedBy must be an owner user id');
    const user = this.db.prepare('SELECT id, tenant_id, role, status FROM users WHERE id = ?').get(authorizedBy.trim());
    if (!user) throw new Error('authorizedBy user not found');
    if (user.status !== 'active') throw new Error('authorizedBy user is not active');
    const org = this.db.prepare('SELECT o.id, o.tenant_id FROM projects p JOIN workspaces w ON w.id = p.workspace_id JOIN organizations o ON o.id = w.org_id WHERE p.id = ?').get(projectId);
    if (!org) throw new Error('project organization not found');
    if (user.tenant_id !== org.tenant_id) throw new Error('owner authorization required: user is not in the project tenant');
    const member = this.db.prepare('SELECT org_role FROM org_members WHERE org_id = ? AND user_id = ?').get(org.id, user.id);
    if (user.role !== 'org_owner' && member?.org_role !== 'org_owner') throw new Error('owner authorization required: user is not an owner of this project organization');
    return { id: user.id, role: 'org_owner' };
  }
  #authorizedGapIds(run, value) {
    if (!Array.isArray(value) || value.length === 0) throw new Error('authorizedGapIds must be a non-empty array of gap ids authorized by the owner');
    const byId = new Map(run.gaps.map((g) => [g.id, g]));
    const ids = [];
    for (const raw of value) {
      if (typeof raw !== 'string' || !raw.trim() || raw.length > 160) throw new Error('authorizedGapIds entries must be non-empty text of at most 160 characters');
      const id = raw.trim();
      if (!byId.has(id)) throw new Error(`gap ${id} does not belong to this autopilot run`);
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  #queuedStepCount(runId) {
    const row = this.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE json_valid(metadata_json) AND json_extract(metadata_json, '$.autopilot.runId') = ?").get(runId);
    return Number(row?.c ?? 0);
  }
  #correctivePromptText(run, gap) {
    const source = `${gap.sourceType}:${gap.sourceId}${gap.requirementKey ? ` (${gap.requirementKey})` : ''}`;
    return [
      'Prompt Autopilot corrective plan — read-only, $0, no automatic remediation.',
      `Autopilot run: ${run.id} · gap: ${gap.id} (${gap.gapType}, ${gap.severity})`,
      `Source: ${source}`,
      `Gap: ${gap.description}`,
      `Recorded evidence: ${gap.evidence || 'none recorded'}`,
      `Project: ${run.projectId}${gap.promptId ? ` · original prompt: ${gap.promptId}` : ''}`,
      'Scope constraints:',
      '- Preserve the original requirement identity and owner-approved scope; do not add requirements.',
      '- Plan only: no additional spending (maxSpendUsd = 0), no paid providers and no code changes in this step.',
      '- Prepare a bounded correction for this specific gap, naming the files or tests to add and the independent verification evidence required.',
      '- Stop if no measurable progress is possible, owner input is needed, or a configured limit is reached.',
      'Independent verification with recorded evidence is required before this gap can be marked verified.',
    ].join('\n').slice(0, PROMPT_TEXT_MAX);
  }
  #recordExecution(record) {
    this.db.prepare('INSERT INTO audit_events (id, ts, user_id, project_id, action, payload_json) VALUES (?,?,?,?,?,?)')
      .run(record.executionId, record.finishedAt, record.authorizedBy ?? null, record.projectId, EXECUTION_ACTION, JSON.stringify(record));
  }
  #tallyDecisions(record) {
    const counts = { examined: record.decisions.length, queued: 0, previewed: 0, skipped: 0, failed: 0, alreadyQueued: 0 };
    for (const d of record.decisions) {
      if (d.outcome === 'queued') counts.queued++;
      else if (d.outcome === 'preview') counts.previewed++;
      else if (d.outcome === 'failed') counts.failed++;
      else if (d.outcome === 'skipped') { counts.skipped++; if (d.reasonCode === 'already_queued') counts.alreadyQueued++; }
    }
    record.counts = counts;
    record.status = counts.failed > 0 ? ((counts.queued + counts.previewed) > 0 ? 'partial' : 'failed') : 'completed';
  }
  #queueStep({ run, gap, at, promptId, executionId, authorizedBy }) {
    const stepKey = `apx_step_${gap.id}`;
    try {
      const result = inTransaction(this.db, () => {
        if (this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(stepKey)) return { duplicate: true };
        const existing = this.db.prepare('SELECT id, status FROM prompt_runs WHERE id = ?').get(promptId);
        if (existing) return { duplicate: true };
        const source = gap.promptId ? this.db.prepare('SELECT backlog_id FROM prompt_runs WHERE id = ?').get(gap.promptId) : null;
        const backlogId = source?.backlog_id ?? (this.db.prepare("SELECT id FROM backlogs WHERE id = 'bl_general'").get() ? 'bl_general' : null);
        const position = Number(this.db.prepare('SELECT COALESCE(MAX(position), 0) p FROM prompt_runs WHERE project_id = ?').get(run.projectId)?.p ?? 0) + 1;
        const promptText = this.#correctivePromptText(run, gap);
        const title = `Autopilot correction: ${gap.description}`.slice(0, TITLE_MAX);
        const metadata = {
          autopilot: {
            kind: 'corrective_plan_step', runId: run.id, gapId: gap.id, gapType: gap.gapType, severity: gap.severity,
            sourceType: gap.sourceType, sourceId: gap.sourceId, requirementKey: gap.requirementKey ?? null, promptId: gap.promptId ?? null,
            executionId, authorizedBy, planOnly: true, maxSpendUsd: 0, idempotencyKey: stepKey,
          },
        };
        this.db.prepare(`INSERT INTO prompt_runs
          (id, project_id, prompt_text, title, priority, status, mode, position, backlog_id, metadata_json, created_at, updated_at)
          VALUES (?,?,?,?,?,'queued','plan',?,?,?,?,?)`)
          .run(promptId, run.projectId, promptText, title, PRIORITY_BY_SEVERITY[gap.severity] ?? 'medium', position, backlogId, JSON.stringify(metadata), at, at);
        const linked = this.db.prepare("UPDATE autopilot_gaps SET corrective_prompt_id = ?, updated_at = ? WHERE id = ? AND status = 'open' AND corrective_prompt_id IS NULL").run(promptId, at, gap.id);
        if (Number(linked.changes ?? 0) !== 1) throw new Error('gap is no longer open for corrective queueing');
        this.db.prepare('INSERT INTO audit_events (id, ts, user_id, project_id, action, payload_json) VALUES (?,?,?,?,?,?)').run(
          stepKey, at, authorizedBy, run.projectId, STEP_QUEUED_ACTION,
          JSON.stringify({
            outcome: 'queued', executionId, autopilotRunId: run.id, gapId: gap.id, gapType: gap.gapType, severity: gap.severity,
            sourceType: gap.sourceType, sourceId: gap.sourceId, requirementKey: gap.requirementKey ?? null,
            promptId, promptStatus: 'queued', promptMode: 'plan', maxSpendUsd: 0, evidence: gap.evidence ?? null,
            reasonCode: 'queued_for_plan',
            reason: 'Owner-authorized $0 read-only corrective plan prompt queued; no remediation, code change or spending performed.',
            authorizedBy, queuedAt: at,
          }),
        );
        return { duplicate: false };
      });
      if (result.duplicate) return { outcome: 'skipped', reasonCode: 'already_queued', reason: 'An autopilot corrective prompt already exists for this gap; deduplicated.', promptId: null, error: null };
      return { outcome: 'queued', reasonCode: 'queued_for_plan', reason: 'Queued a read-only $0 corrective plan prompt.', promptId, error: null };
    } catch (error) {
      const message = String(error?.message ?? error ?? 'queue failed').slice(0, 500);
      try {
        this.db.prepare('INSERT INTO audit_events (id, ts, user_id, project_id, action, payload_json) VALUES (?,?,?,?,?,?)').run(
          `apx_fail_${randomUUID().slice(0, 12)}`, at, authorizedBy, run.projectId, STEP_FAILED_ACTION,
          JSON.stringify({
            outcome: 'failed', executionId, autopilotRunId: run.id, gapId: gap.id, gapType: gap.gapType, severity: gap.severity,
            sourceType: gap.sourceType, sourceId: gap.sourceId, requirementKey: gap.requirementKey ?? null, promptId: null,
            evidence: gap.evidence ?? null, reasonCode: 'queue_failed', reason: message, error: message, authorizedBy, failedAt: at,
          }),
        );
      } catch { /* the failed decision is still returned to the caller */ }
      return { outcome: 'failed', reasonCode: 'queue_failed', reason: message, promptId: null, error: message };
    }
  }
  #cancelQueuedSteps(runId, why, at) {
    const rows = this.db.prepare(`SELECT id, status, project_id FROM prompt_runs
      WHERE json_valid(metadata_json) AND json_extract(metadata_json, '$.autopilot.runId') = ? AND status IN ('queued','waiting','running')`).all(runId);
    for (const row of rows) {
      const reason = `Prompt Autopilot run ${runId} stopped: ${why}`.slice(0, 2000);
      if (row.status === 'running') {
        this.db.prepare("UPDATE prompt_runs SET cancel_requested = 1, cancel_reason = ?, updated_at = ? WHERE id = ? AND status = 'running'").run(reason, at, row.id);
      } else {
        this.db.prepare(`UPDATE prompt_runs SET status = 'cancelled', cancel_requested = 1, cancel_reason = ?, completed_at = ?, updated_at = ?,
          lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL WHERE id = ? AND status IN ('queued','waiting')`).run(reason, at, at, row.id);
      }
      try {
        this.db.prepare('INSERT OR IGNORE INTO audit_events (id, ts, user_id, project_id, action, payload_json) VALUES (?,?,?,?,?,?)').run(
          `apx_cancel_${row.id}`, at, null, row.project_id, STEP_CANCELLED_ACTION,
          JSON.stringify({ outcome: row.status === 'running' ? 'cancel_requested' : 'cancelled', autopilotRunId: runId, promptId: row.id, promptStatusBefore: row.status, reason, stoppedReason: why, cancelledAt: at }),
        );
      } catch { /* cancellation itself must not fail on audit */ }
    }
    return rows.length;
  }
  /**
   * Explicit owner-authorized queueing of bounded, $0, read-only corrective
   * plan prompts for the named gaps. `authorizedBy` must be an active owner of
   * the project's organization and `authorizedGapIds` must be a non-empty
   * subset of this run's gaps. `dryRun` previews gates/budget without writes.
   */
  executePlan(runId, { authorizedBy, authorizedGapIds, projectId = null, maxSteps = null, dryRun = false, maxSpendUsd } = {}) {
    if (typeof runId !== 'string' || !runId.trim()) throw new Error('runId is required');
    const run = this.getRun(runId);
    if (!run) throw new Error('autopilot run not found');
    if (projectId != null && run.projectId !== projectId) throw new Error('autopilot run not found in the explicit project');
    const owner = this.#assertOwner(run.projectId, authorizedBy);
    const gapIds = this.#authorizedGapIds(run, authorizedGapIds);
    if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
    if (maxSpendUsd !== undefined && Number(maxSpendUsd) !== 0) throw new Error('autopilot cannot authorize additional spending; maxSpendUsd must be 0');
    // A run row written outside analyze() may carry an empty/partial config;
    // fall back to the validated defaults instead of letting a missing key
    // bypass the cycle or duration budget.
    const maxCorrectionCycles = Number.isInteger(run.config.maxCorrectionCycles) && run.config.maxCorrectionCycles >= 0
      ? Math.min(run.config.maxCorrectionCycles, 10) : DEFAULT_AUTOPILOT_CONFIG.maxCorrectionCycles;
    const maxDurationMinutes = Number.isInteger(run.config.maxDurationMinutes) && run.config.maxDurationMinutes >= 1
      ? run.config.maxDurationMinutes : DEFAULT_AUTOPILOT_CONFIG.maxDurationMinutes;
    const alreadyQueued = this.#queuedStepCount(run.id);
    const remaining = Math.max(0, maxCorrectionCycles - alreadyQueued);
    let stepLimit = remaining;
    if (maxSteps !== null && maxSteps !== undefined) {
      if (!Number.isInteger(maxSteps) || maxSteps < 0 || maxSteps > MAX_STEPS_PER_EXECUTION) throw new Error(`maxSteps must be an integer between 0 and ${MAX_STEPS_PER_EXECUTION}`);
      stepLimit = Math.min(maxSteps, remaining);
    }
    const started = this.clock();
    const startedAt = started.toISOString();
    const createdAtMs = Date.parse(run.createdAt);
    const deadlineMs = Number.isFinite(createdAtMs) ? createdAtMs + maxDurationMinutes * 60000 : NaN;
    const withinDuration = Number.isFinite(deadlineMs) && started.getTime() <= deadlineMs;
    const executionId = `apx_${randomUUID().slice(0, 12)}`;
    const record = {
      executionId, autopilotRunId: run.id, projectId: run.projectId, actor: owner.id, authorizedBy: owner.id, dryRun,
      authorizedGapIds: gapIds, status: 'completed', error: null, maxSpendUsd: 0,
      budget: {
        maxCorrectionCycles, alreadyQueued, remainingCorrectionCycles: remaining,
        maxSteps: stepLimit, maxDurationMinutes,
        durationDeadline: Number.isFinite(deadlineMs) ? new Date(deadlineMs).toISOString() : null,
        requiredImprovementPercent: run.config.requiredImprovementPercent ?? DEFAULT_AUTOPILOT_CONFIG.requiredImprovementPercent,
        repeatedFailureThreshold: run.config.repeatedFailureThreshold ?? DEFAULT_AUTOPILOT_CONFIG.repeatedFailureThreshold,
      },
      counts: { examined: 0, queued: 0, previewed: 0, skipped: 0, failed: 0, alreadyQueued: 0 },
      decisions: [], startedAt, finishedAt: null,
      guarantees: ['read-only plan prompt (mode=plan) only', 'no additional spending (maxSpendUsd=0)', 'no work item, code change, automatic remediation or automatic verification'],
    };
    const gapById = new Map(run.gaps.map((g) => [g.id, g]));
    let attempts = 0;
    let projectedQueued = alreadyQueued;
    try {
      for (const gapId of gapIds) {
        const gap = gapById.get(gapId);
        const promptId = `${AUTOPILOT_PROMPT_PREFIX}${gap.id}`;
        const base = { gapId: gap.id, gapType: gap.gapType, severity: gap.severity, sourceType: gap.sourceType, sourceId: gap.sourceId, requirementKey: gap.requirementKey ?? null };
        const skip = (reasonCode, reason, extra = {}) => record.decisions.push({ ...base, outcome: 'skipped', reasonCode, reason, promptId: null, error: null, ...extra });
        if (run.status === 'stopped') { skip('run_stopped', `Autopilot run is stopped: ${run.stoppedReason || 'no reason recorded'}.`); continue; }
        if (run.status === 'verified') { skip('run_verified', 'Autopilot run is already verified; no corrective work is outstanding.'); continue; }
        if (gap.status !== 'open') { skip('gap_not_open', `Gap status is ${gap.status}; only open gaps are eligible for queueing.`, { promptId: gap.correctivePromptId ?? null }); continue; }
        if (gap.correctivePromptId) { skip('already_queued', 'Gap already links a corrective prompt; deduplicated.', { promptId: gap.correctivePromptId }); continue; }
        const existingPrompt = this.db.prepare('SELECT id, status FROM prompt_runs WHERE id = ?').get(promptId);
        const existingStep = this.db.prepare('SELECT id FROM audit_events WHERE id = ?').get(`apx_step_${gap.id}`);
        if (existingPrompt || existingStep) { skip('already_queued', 'An autopilot corrective prompt already exists for this gap; deduplicated.', { promptId: existingPrompt?.id ?? promptId }); continue; }
        if (projectedQueued >= maxCorrectionCycles) { skip('cycle_budget_exhausted', `maxCorrectionCycles=${maxCorrectionCycles} reached (${projectedQueued} corrective step(s) already queued).`); continue; }
        if (!withinDuration) { skip('duration_limit_reached', `maxDurationMinutes=${maxDurationMinutes} elapsed since run creation (${run.createdAt}).`); continue; }
        if (attempts >= stepLimit) { skip('run_limit_reached', `Run limit maxSteps=${stepLimit} reached.`); continue; }
        attempts++;
        if (dryRun) {
          projectedQueued++;
          record.decisions.push({ ...base, outcome: 'preview', reasonCode: 'dry_run', reason: `Dry run: a read-only $0 plan prompt ${promptId} would be queued.`, promptId: null, error: null });
          continue;
        }
        const result = this.#queueStep({ run, gap, at: startedAt, promptId, executionId, authorizedBy: owner.id });
        if (result.outcome === 'queued') {
          projectedQueued++;
          record.decisions.push({ ...base, ...result });
        } else {
          attempts = Math.max(0, attempts - 1);
          record.decisions.push({ ...base, ...result });
        }
      }
      record.finishedAt = this.clock().toISOString();
      this.#tallyDecisions(record);
      if (!dryRun) this.#recordExecution(record);
      return record;
    } catch (error) {
      record.finishedAt = this.clock().toISOString();
      record.status = 'failed';
      record.error = String(error?.message ?? error ?? 'autopilot execution failed').slice(0, 500);
      record.counts.examined = record.decisions.length;
      if (!dryRun) { try { this.#recordExecution(record); } catch { /* run status is still returned */ } }
      return record;
    }
  }
  listExecutions({ runId = null, limit = 20 } = {}) {
    const cap = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 20;
    const rows = this.db.prepare('SELECT id, ts, user_id, project_id, payload_json FROM audit_events WHERE action = ? ORDER BY ts DESC, rowid DESC').all(EXECUTION_ACTION);
    const out = [];
    for (const row of rows) {
      const payload = parse(row.payload_json, {});
      if (runId && payload.autopilotRunId !== runId) continue;
      out.push({ id: row.id, ts: row.ts, userId: row.user_id ?? null, ...payload });
      if (out.length >= cap) break;
    }
    return out;
  }
  listSteps({ runId = null, gapId = null, outcome = null, limit = 100 } = {}) {
    const cap = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 500) : 100;
    const rows = this.db.prepare('SELECT id, ts, user_id, project_id, payload_json FROM audit_events WHERE action IN (?,?,?) ORDER BY ts DESC, rowid DESC').all(STEP_QUEUED_ACTION, STEP_FAILED_ACTION, STEP_CANCELLED_ACTION);
    const out = [];
    for (const row of rows) {
      const payload = parse(row.payload_json, {});
      if (runId && payload.autopilotRunId !== runId) continue;
      if (gapId && payload.gapId !== gapId) continue;
      if (outcome && payload.outcome !== outcome) continue;
      out.push({ id: row.id, ts: row.ts, userId: row.user_id ?? null, ...payload });
      if (out.length >= cap) break;
    }
    return out;
  }
  summary({ projectId = null } = {}) {
    const runs = this.list({ projectId });
    const byStatus = {}; for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    const gaps = runs.flatMap((r) => r.gaps);
    const bySeverity = {}; for (const g of gaps.filter((g) => ['open','drafted','corrected'].includes(g.status))) bySeverity[g.severity] = (bySeverity[g.severity] ?? 0) + 1;
    return { totalRuns: runs.length, byStatus, openGaps: gaps.filter((g) => ['open','drafted','corrected'].includes(g.status)).length, bySeverity };
  }
}
