// V5 Engineering Cost per Outcome — verified outcome events and classed usage
// facts. No fabricated costs, no arbitrary subscription allocation.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parseDate = (value, name) => { const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO timestamp`); return new Date(ms).toISOString(); };
export const OUTCOME_TYPES = ['verified_feature','corrected_defect','successful_pull_request','completed_user_journey','verified_requirement'];
export const COST_CLASSES = ['actual_billed','existing_subscription','allocated_subscription','incremental_spend','local_estimated','unavailable'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const nonNeg = (value, name, required = false) => {
  if (value == null && !required) return null;
  const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`); return n;
};
const nonNegInt = (value, name, required = false) => {
  if (value == null && !required) return null;
  const n = Number(value); if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`); return n;
};

export class OutcomeEconomicsService {
  constructor(db) { this.db = db; }
  #validateProject(projectId) { if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found'); }
  #prompt(promptId, projectId) {
    if (!promptId) return null;
    const p = this.db.prepare('SELECT id, project_id FROM prompt_runs WHERE id = ?').get(promptId);
    if (!p || p.project_id !== projectId) throw new Error('prompt not found in the explicit project');
    return p;
  }
  #outcomeView(r) { return { id: r.id, projectId: r.project_id, promptId: r.prompt_id ?? null, outcomeType: r.outcome_type, agent: r.agent ?? null, provider: r.provider ?? null, model: r.model ?? null, role: r.role ?? null, taskType: r.task_type ?? null, evidence: r.evidence, verifiedBy: r.verified_by, occurredAt: r.occurred_at, createdBy: r.created_by, createdAt: r.created_at }; }
  #usageView(r) { return { id: r.id, projectId: r.project_id, promptId: r.prompt_id ?? null, agent: r.agent ?? null, provider: r.provider ?? null, model: r.model ?? null, role: r.role ?? null, taskType: r.task_type ?? null, costClass: r.cost_class, amountUsd: r.amount_usd ?? null, allocationMethod: r.allocation_method ?? null, tokensInput: r.tokens_input ?? null, tokensOutput: r.tokens_output ?? null, durationMs: r.duration_ms ?? null, retryCount: r.retry_count, evidence: r.evidence, recordedAt: r.recorded_at, createdBy: r.created_by, createdAt: r.created_at }; }
  recordOutcome({ projectId, promptId = null, outcomeType, agent = null, provider = null, model = null, role = null, taskType = null, evidence, verifiedBy, occurredAt = null } = {}) {
    this.#validateProject(projectId); this.#prompt(promptId, projectId);
    if (!OUTCOME_TYPES.includes(outcomeType)) throw new Error('invalid outcome type');
    const ev = text(evidence, 'evidence', 8000, true); const verifier = text(verifiedBy, 'verifiedBy', 160, true);
    const at = occurredAt == null ? now() : parseDate(occurredAt, 'occurredAt'); const id = `oe_${randomUUID().slice(0, 12)}`;
    this.db.prepare('INSERT INTO outcome_events (id,project_id,prompt_id,outcome_type,agent,provider,model,role,task_type,evidence,verified_by,occurred_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, promptId, outcomeType, text(agent, 'agent', 160), text(provider, 'provider', 160), text(model, 'model', 200), text(role, 'role', 160), text(taskType, 'taskType', 160), ev, verifier, at, now());
    return this.#outcomeView(this.db.prepare('SELECT * FROM outcome_events WHERE id = ?').get(id));
  }
  listOutcomes({ projectId = null, from = null, to = null } = {}) {
    if (projectId) this.#validateProject(projectId);
    let sql = 'SELECT * FROM outcome_events WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (from) { sql += ' AND occurred_at >= ?'; args.push(parseDate(from, 'from')); }
    if (to) { sql += ' AND occurred_at <= ?'; args.push(parseDate(to, 'to')); }
    sql += ' ORDER BY occurred_at DESC, rowid DESC LIMIT 1000';
    return this.db.prepare(sql).all(...args).map((r) => this.#outcomeView(r));
  }
  recordUsage({ projectId, promptId = null, agent = null, provider = null, model = null, role = null, taskType = null, costClass, amountUsd = undefined, allocationMethod = null, tokensInput = null, tokensOutput = null, durationMs = null, retryCount = 0, evidence, recordedAt = null } = {}) {
    this.#validateProject(projectId); this.#prompt(promptId, projectId);
    if (!COST_CLASSES.includes(costClass)) throw new Error('invalid cost class');
    let amount = null;
    if (costClass === 'unavailable') { if (amountUsd !== undefined && amountUsd !== null) throw new Error('unavailable cost class must not include an amountUsd'); }
    else { amount = nonNeg(amountUsd, 'amountUsd', true); }
    const allocation = text(allocationMethod, 'allocationMethod', 1000);
    if (costClass === 'allocated_subscription' && !allocation) throw new Error('allocated_subscription requires an explicit allocationMethod');
    const ev = text(evidence, 'evidence', 8000, true);
    const recorded = recordedAt == null ? now() : parseDate(recordedAt, 'recordedAt');
    const id = `ru_${randomUUID().slice(0, 12)}`;
    this.db.prepare('INSERT INTO resource_usage (id,project_id,prompt_id,agent,provider,model,role,task_type,cost_class,amount_usd,allocation_method,tokens_input,tokens_output,duration_ms,retry_count,evidence,recorded_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, promptId, text(agent, 'agent', 160), text(provider, 'provider', 160), text(model, 'model', 200), text(role, 'role', 160), text(taskType, 'taskType', 160), costClass, amount, allocation, nonNegInt(tokensInput, 'tokensInput'), nonNegInt(tokensOutput, 'tokensOutput'), nonNegInt(durationMs, 'durationMs'), nonNegInt(retryCount, 'retryCount') ?? 0, ev, recorded, now());
    return this.#usageView(this.db.prepare('SELECT * FROM resource_usage WHERE id = ?').get(id));
  }
  listUsage({ projectId = null, costClass = null, from = null, to = null } = {}) {
    if (projectId) this.#validateProject(projectId);
    let sql = 'SELECT * FROM resource_usage WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (costClass) { sql += ' AND cost_class = ?'; args.push(costClass); }
    if (from) { sql += ' AND recorded_at >= ?'; args.push(parseDate(from, 'from')); }
    if (to) { sql += ' AND recorded_at <= ?'; args.push(parseDate(to, 'to')); }
    sql += ' ORDER BY recorded_at DESC, rowid DESC LIMIT 1000';
    return this.db.prepare(sql).all(...args).map((r) => this.#usageView(r));
  }
  analytics({ projectId, from = null, to = null } = {}) {
    this.#validateProject(projectId);
    const outcomes = this.listOutcomes({ projectId, from, to }); const usage = this.listUsage({ projectId, from, to });
    const byType = {}; const byAgent = {}; for (const o of outcomes) { byType[o.outcomeType] = (byType[o.outcomeType] ?? 0) + 1; const key = o.agent || 'unattributed'; byAgent[key] = (byAgent[key] ?? 0) + 1; }
    const byCostClass = {}; for (const cls of COST_CLASSES) { const rows = usage.filter((u) => u.costClass === cls); byCostClass[cls] = { count: rows.length, amountUsd: cls === 'unavailable' ? null : Math.round(rows.reduce((n, u) => n + (u.amountUsd ?? 0), 0) * 1e6) / 1e6 }; }
    const paidCost = Math.round(((byCostClass.actual_billed.amountUsd ?? 0) + (byCostClass.incremental_spend.amountUsd ?? 0)) * 1e6) / 1e6;
    const totalRetries = usage.reduce((n, u) => n + u.retryCount, 0);
    const totalInput = usage.reduce((n, u) => n + (u.tokensInput ?? 0), 0); const totalOutput = usage.reduce((n, u) => n + (u.tokensOutput ?? 0), 0);
    const missingTokenRecords = usage.filter((u) => u.tokensInput == null && u.tokensOutput == null).length;
    return {
      projectId, from, to, generatedAt: now(),
      outcomes: { totalVerified: outcomes.length, byType, byAgent },
      usage: { records: usage.length, byCostClass, totalRetries, averageRetriesPerRecord: usage.length ? Math.round((totalRetries / usage.length) * 100) / 100 : null, tokensInput: totalInput, tokensOutput: totalOutput, recordsWithoutTokenCounts: missingTokenRecords },
      paidCostPerVerifiedOutcome: outcomes.length ? Math.round((paidCost / outcomes.length) * 1e6) / 1e6 : null,
      paidCostBasis: 'Only actual_billed + incremental_spend are divided by verified outcomes. Existing subscription fees, allocated subscription estimates and local estimates are reported separately and never presented as incremental spend.',
      dataLimitations: { unavailableCostRecords: byCostClass.unavailable.count, recordsWithoutTokenCounts: missingTokenRecords, note: 'Missing/unavailable cost data is never fabricated or estimated to fill gaps. Outcomes are counted only from explicitly verified outcome events with evidence.' },
    };
  }
}
