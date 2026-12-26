// V5 Engineering Cost per Outcome — verified outcome events and classed usage
// facts. No fabricated costs, no arbitrary subscription allocation.
import { randomUUID, createHash } from 'node:crypto';

const now = () => new Date().toISOString();
const parseDate = (value, name) => { const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO timestamp`); return new Date(ms).toISOString(); };
export const OUTCOME_TYPES = ['verified_feature','corrected_defect','successful_pull_request','completed_user_journey','verified_requirement'];
export const COST_CLASSES = ['actual_billed','existing_subscription','allocated_subscription','incremental_spend','local_estimated','unavailable'];
export const CAPTURE_SOURCE_KINDS = ['provider_usage_export','provider_invoice','owner_statement'];
export const MAX_CAPTURE_ROWS = 2000;
const CAPTURE_ENVELOPE = 'shall_outcome_capture_v1';
const PAID_COST_CLASSES = new Set(['actual_billed', 'incremental_spend']);
// listUsage/analytics/joins read at most the latest 1000 usable rows, as they
// always have. The tolerant reader explains that bound in usageCoverage.
const USAGE_READ_LIMIT = 1000;
const USAGE_INTEGER_COLUMNS = Object.freeze(['tokens_input', 'tokens_output', 'duration_ms', 'retry_count']);
const SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_INTEGER_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const USAGE_COVERAGE_NOTE = 'usageCoverage describes every resource_usage row matched by the request filters (project, createdBy, costClass, recorded_at from/to), read without the 1000-row cap. totalRows = usableRows + invalidRows. invalidRows are legacy rows whose numeric fields cannot be represented as exact non-negative safe integers (or whose cost class/amount cannot be aggregated safely); they are excluded from every usage, analytics and joins aggregate and their raw values are never echoed. includedRows = usage records returned in this response (most recent first, at most maxRows usable rows); truncated = usableRows > includedRows. When invalidRows > 0 or truncated is true the usage-derived figures are partial: they cover the included usable rows only.';

// A legacy resource_usage row may predate the safe-integer write guard, or be
// inserted directly by SQL (2^53, a huge REAL, text or a fractional number).
// One unreadable row must never brick a project's usage/analytics/joins read;
// it is excluded from every aggregate and counted in usageCoverage.invalidRows.
const usageRowIsUsable = (row) => {
  for (const column of USAGE_INTEGER_COLUMNS) {
    const value = row[column];
    if (value == null) {
      // retry_count is NOT NULL in the schema; a null there is a malformed row.
      if (column === 'retry_count') return false;
      continue;
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return false;
  }
  if (!COST_CLASSES.includes(row.cost_class)) return false;
  const amount = row.amount_usd;
  if (amount != null) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return false;
    // Reject amounts whose micro-USD conversion overflows to Infinity; every
    // returned aggregate must stay a finite number.
    if (!Number.isFinite(toMicros(amount))) return false;
  }
  return true;
};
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
  const n = Number(value); if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`); return n;
};
const round6 = (value) => Math.round((value + Number.EPSILON) * 1e6) / 1e6;
const toMicros = (value) => Math.round((value + Number.EPSILON) * 1e6);
const fromMicros = (value) => value / 1e6;
const ratio6 = (numerator, denominator) => (denominator > 0 ? round6(numerator / denominator) : null);
const compareNullable = (a, b) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
};
const currencyCode = (value, name = 'currency') => {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value.trim())) throw new Error(`${name} must be a three-letter ISO 4217 code`);
  return value.trim().toUpperCase();
};
const optionalHttpUrl = (value, name) => {
  if (value == null) return null;
  if (typeof value !== 'string') throw new Error(`${name} must be an absolute http(s) URL`);
  const raw = value.trim(); if (!raw) return null;
  if (raw.length > 2000) throw new Error(`${name} must be text of at most 2000 characters`);
  let parsed; try { parsed = new URL(raw); } catch { throw new Error(`${name} must be an absolute http(s) URL`); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(`${name} must be an absolute http(s) URL`);
  return raw;
};
const transitionMs = (value) => {
  if (value == null) return NaN;
  let s = String(value).trim(); if (!s) return NaN;
  if (!s.includes('T')) s = s.replace(' ', 'T');
  if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(s)) s += 'Z';
  return Date.parse(s);
};
const manualProvenance = () => ({ mode: 'manual', captured: false, sourceKind: null, sourceReference: null, sourceUrl: null, lineRef: null, currency: null, sourceAmount: null, amountUsd: null, converted: false, conversionEvidence: null, capturedAt: null });
const decodeUsageEvidence = (row) => {
  if (row.created_by !== 'capture') return { evidence: row.evidence, provenance: manualProvenance() };
  let env = null;
  try { const parsed = JSON.parse(row.evidence); if (parsed && parsed.__shallOutcomeCapture === CAPTURE_ENVELOPE) env = parsed; } catch { /* opaque capture evidence */ }
  if (!env) return { evidence: row.evidence, provenance: { ...manualProvenance(), mode: 'captured', captured: true } };
  return {
    evidence: env.note ?? '',
    provenance: {
      mode: 'captured', captured: true, sourceKind: env.sourceKind ?? null, sourceReference: env.sourceReference ?? null, sourceUrl: env.sourceUrl ?? null,
      lineRef: env.lineRef ?? null, currency: env.currency ?? null, sourceAmount: env.sourceAmount ?? null, amountUsd: env.amountUsd ?? null,
      converted: Boolean(env.currency && env.currency !== 'USD'), conversionEvidence: env.conversionEvidence ?? null, capturedAt: env.capturedAt ?? null,
    },
  };
};
const sameCapturedRow = (view, prepared) => {
  const p = view.provenance;
  return view.createdBy === 'capture' && view.projectId === prepared.projectId && view.promptId === prepared.promptId
    && view.agent === prepared.agent && view.provider === prepared.provider && view.model === prepared.model
    && view.role === prepared.role && view.taskType === prepared.taskType && view.costClass === prepared.costClass
    && view.amountUsd === prepared.amountUsd && view.allocationMethod === prepared.allocationMethod
    && view.tokensInput === prepared.tokensInput && view.tokensOutput === prepared.tokensOutput
    && view.durationMs === prepared.durationMs && view.retryCount === prepared.retryCount
    && view.evidence === prepared.note && view.recordedAt === prepared.recordedAt
    && p.sourceKind === prepared.sourceKind && p.sourceReference === prepared.sourceReference && p.sourceUrl === prepared.sourceUrl
    && p.lineRef === prepared.lineRef && p.currency === prepared.currency && p.sourceAmount === prepared.sourceAmount
    && p.amountUsd === prepared.amountUsd && (p.conversionEvidence ?? null) === prepared.conversionEvidence;
};
const EMPTY_MISSING = () => ({ noPrompt: 0, promptNotFoundInProject: 0, promptWithoutWorkItem: 0, workItemUnavailable: 0, total: 0 });
const COHORT_KEYS = ['first_pass', 'rework', 'awaiting_completion_evidence', 'unlinked'];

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
  #usageView(r) { const decoded = decodeUsageEvidence(r); return { id: r.id, projectId: r.project_id, promptId: r.prompt_id ?? null, agent: r.agent ?? null, provider: r.provider ?? null, model: r.model ?? null, role: r.role ?? null, taskType: r.task_type ?? null, costClass: r.cost_class, amountUsd: r.amount_usd ?? null, allocationMethod: r.allocation_method ?? null, tokensInput: r.tokens_input ?? null, tokensOutput: r.tokens_output ?? null, durationMs: r.duration_ms ?? null, retryCount: r.retry_count, evidence: decoded.evidence, provenance: decoded.provenance, recordedAt: r.recorded_at, createdBy: r.created_by, createdAt: r.created_at }; }
  recordOutcome({ projectId, promptId = null, outcomeType, agent = null, provider = null, model = null, role = null, taskType = null, evidence, verifiedBy, occurredAt = null, createdBy = 'owner' } = {}) {
    this.#validateProject(projectId); this.#prompt(promptId, projectId);
    if (!OUTCOME_TYPES.includes(outcomeType)) throw new Error('invalid outcome type');
    const ev = text(evidence, 'evidence', 8000, true); const verifier = text(verifiedBy, 'verifiedBy', 160, true);
    // V6.4 A05 actor-template: route passes the verified principal text
    // (instance owner keeps the legacy 'owner' sentinel). Legacy callers keep
    // the previous 'owner' default.
    const by = text(createdBy, 'createdBy', 160) || 'owner';
    const at = occurredAt == null ? now() : parseDate(occurredAt, 'occurredAt'); const id = `oe_${randomUUID().slice(0, 12)}`;
    this.db.prepare('INSERT INTO outcome_events (id,project_id,prompt_id,outcome_type,agent,provider,model,role,task_type,evidence,verified_by,occurred_at,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, promptId, outcomeType, text(agent, 'agent', 160), text(provider, 'provider', 160), text(model, 'model', 200), text(role, 'role', 160), text(taskType, 'taskType', 160), ev, verifier, at, by, now());
    return this.#outcomeView(this.db.prepare('SELECT * FROM outcome_events WHERE id = ?').get(id));
  }
  listOutcomes({ projectId = null, from = null, to = null, createdBy = null } = {}) {
    if (projectId) this.#validateProject(projectId);
    let sql = 'SELECT * FROM outcome_events WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    // Optional exact attribution filter (SQL, before LIMIT 1000) used by the
    // session-scoped unscoped list in auth mode. Never a substitute for the
    // project predicate when an explicit projectId is named.
    if (createdBy) { sql += ' AND created_by = ?'; args.push(createdBy); }
    if (from) { sql += ' AND occurred_at >= ?'; args.push(parseDate(from, 'from')); }
    if (to) { sql += ' AND occurred_at <= ?'; args.push(parseDate(to, 'to')); }
    sql += ' ORDER BY occurred_at DESC, rowid DESC LIMIT 1000';
    return this.db.prepare(sql).all(...args).map((r) => this.#outcomeView(r));
  }
  recordUsage({ projectId, promptId = null, agent = null, provider = null, model = null, role = null, taskType = null, costClass, amountUsd = undefined, allocationMethod = null, tokensInput = null, tokensOutput = null, durationMs = null, retryCount = 0, evidence, recordedAt = null, createdBy = 'owner', idempotencyKey = null } = {}) {
    this.#validateProject(projectId); this.#prompt(promptId, projectId);
    if (!COST_CLASSES.includes(costClass)) throw new Error('invalid cost class');
    let amount = null;
    if (costClass === 'unavailable') { if (amountUsd !== undefined && amountUsd !== null) throw new Error('unavailable cost class must not include an amountUsd'); }
    else { amount = nonNeg(amountUsd, 'amountUsd', true); }
    const allocation = text(allocationMethod, 'allocationMethod', 1000);
    if (costClass === 'allocated_subscription' && !allocation) throw new Error('allocated_subscription requires an explicit allocationMethod');
    const ev = text(evidence, 'evidence', 8000, true);
    const recorded = recordedAt == null ? now() : parseDate(recordedAt, 'recordedAt');
    const by = text(createdBy, 'createdBy', 160) || 'owner';
    // W872: optional caller-supplied idempotency key. Absent => the historical
    // random id. Present => a deterministic primary key scoped to the project:
    // replaying the same usage facts returns the existing row (no duplicate),
    // while conflicting facts for the same key fail loudly without writing.
    const idem = text(idempotencyKey, 'idempotencyKey', 400);
    const id = idem === null
      ? `ru_${randomUUID().slice(0, 12)}`
      : `ru_${createHash('sha256').update(['shall-outcome-record-usage-v1', projectId, idem].join('\u0000')).digest('hex').slice(0, 24)}`;
    // Validate every argument before opening the savepoint / touching the DB.
    // nonNegInt uses Number.isSafeInteger so an unsafe integer (2^53) is a 400
    // before any write, never a committed row that can no longer be read back
    // as a JavaScript number.
    const agentText = text(agent, 'agent', 160);
    const providerText = text(provider, 'provider', 160);
    const modelText = text(model, 'model', 200);
    const roleText = text(role, 'role', 160);
    const taskTypeText = text(taskType, 'taskType', 160);
    const tokensInputValue = nonNegInt(tokensInput, 'tokensInput');
    const tokensOutputValue = nonNegInt(tokensOutput, 'tokensOutput');
    const durationValue = nonNegInt(durationMs, 'durationMs');
    const retryValue = nonNegInt(retryCount, 'retryCount') ?? 0;
    if (idem !== null) {
      // Tolerant lookup: the deterministic id could name a legacy row poisoned
      // by direct SQL. Never overwrite it and never 500 on raw BigInt values.
      const priorRead = this.#readUsageRows('SELECT * FROM resource_usage WHERE id = ?', [id]);
      const prior = priorRead.rows[0];
      if (priorRead.unrepresentableRows > 0 || (prior && !usageRowIsUsable(prior))) {
        throw new Error('usage already recorded with unreadable values for this idempotency key');
      }
      if (prior) {
        const sameFacts = prior.project_id === projectId && (prior.prompt_id ?? null) === (promptId ?? null)
          && (prior.agent ?? null) === agentText && (prior.provider ?? null) === providerText
          && (prior.model ?? null) === modelText && (prior.role ?? null) === roleText
          && (prior.task_type ?? null) === taskTypeText && prior.cost_class === costClass
          && (prior.amount_usd ?? null) === amount && (prior.allocation_method ?? null) === allocation
          && (prior.tokens_input ?? null) === tokensInputValue && (prior.tokens_output ?? null) === tokensOutputValue
          && (prior.duration_ms ?? null) === durationValue && prior.retry_count === retryValue
          && prior.evidence === ev && prior.created_by === by;
        // recordedAt/createdAt are not usage facts: a replay of the same key
        // with the same facts is idempotent even if the retry clock advanced.
        if (!sameFacts) throw new Error('usage already recorded with different values for this idempotency key');
        return this.#usageView(prior);
      }
    }
    const createdAt = now();
    this.db.exec('SAVEPOINT shall_outcome_record_usage');
    try {
      this.db.prepare('INSERT INTO resource_usage (id,project_id,prompt_id,agent,provider,model,role,task_type,cost_class,amount_usd,allocation_method,tokens_input,tokens_output,duration_ms,retry_count,evidence,recorded_at,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, projectId, promptId, agentText, providerText, modelText, roleText, taskTypeText, costClass, amount, allocation, tokensInputValue, tokensOutputValue, durationValue, retryValue, ev, recorded, by, createdAt);
      const view = this.#usageView(this.db.prepare('SELECT * FROM resource_usage WHERE id = ?').get(id));
      this.db.exec('RELEASE shall_outcome_record_usage');
      return view;
    } catch (error) {
      // Insert + read-back are one unit: a read-back failure must not leave an
      // orphan row behind, and an error after RELEASE is not rolled back.
      try {
        this.db.exec('ROLLBACK TO shall_outcome_record_usage');
        this.db.exec('RELEASE shall_outcome_record_usage');
      } catch { /* rethrow the original error */ }
      throw error;
    }
  }
  // SQLite INTEGER columns are read as BigInt so one legacy value outside the
  // safe JS number range (e.g. tokens_input = 2^53) is counted and skipped per
  // row instead of throwing while node:sqlite materialises the whole result.
  // Within-range integers become ordinary numbers again; REAL/TEXT values stay
  // as handed back and are rejected by usageRowIsUsable when malformed.
  #readUsageRows(sql, args) {
    const statement = this.db.prepare(sql);
    if (typeof statement.setReadBigInts !== 'function') {
      // Older drivers: keep the historical all-or-nothing read.
      return { rows: statement.all(...args), unrepresentableRows: 0 };
    }
    statement.setReadBigInts(true);
    const rawRows = statement.all(...args);
    const rows = [];
    let unrepresentableRows = 0;
    for (const raw of rawRows) {
      let representable = true;
      const row = {};
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value !== 'bigint') { row[key] = value; continue; }
        if (value > SAFE_INTEGER_BIGINT || value < MIN_SAFE_INTEGER_BIGINT) { representable = false; break; }
        row[key] = Number(value);
      }
      if (!representable) { unrepresentableRows += 1; continue; }
      rows.push(row);
    }
    return { rows, unrepresentableRows };
  }
  listUsageWithCoverage({ projectId = null, costClass = null, from = null, to = null, createdBy = null } = {}) {
    if (projectId) this.#validateProject(projectId);
    let sql = 'SELECT * FROM resource_usage WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (createdBy) { sql += ' AND created_by = ?'; args.push(createdBy); }
    if (costClass) { sql += ' AND cost_class = ?'; args.push(costClass); }
    if (from) { sql += ' AND recorded_at >= ?'; args.push(parseDate(from, 'from')); }
    if (to) { sql += ' AND recorded_at <= ?'; args.push(parseDate(to, 'to')); }
    sql += ' ORDER BY recorded_at DESC, rowid DESC';
    const { rows, unrepresentableRows } = this.#readUsageRows(sql, args);
    let invalidRows = unrepresentableRows;
    const usableRows = [];
    for (const row of rows) {
      if (!usageRowIsUsable(row)) { invalidRows += 1; continue; }
      usableRows.push(row);
    }
    // Apply the historical 1000-row cap after excluding invalid rows so an
    // unreadable legacy row can never consume a usable slot.
    const usage = usableRows.slice(0, USAGE_READ_LIMIT).map((r) => this.#usageView(r));
    const usableCount = usableRows.length;
    const truncated = usableCount > usage.length;
    const warnings = [];
    if (invalidRows > 0) warnings.push(`${invalidRows} resource_usage row(s) matched this scope but could not be normalized (unsafe or malformed numeric values) and are excluded from usage, analytics and joins totals (usageCoverage.invalidRows). Returned totals are partial and cover usable rows only. Raw values are not echoed.`);
    if (truncated) warnings.push(`${usableCount} usable resource_usage row(s) matched this scope; only the latest ${usage.length} are included (usageCoverage.maxRows=${USAGE_READ_LIMIT}, truncated=true). Usage-derived figures cover the included rows only.`);
    const usageCoverage = {
      table: 'resource_usage',
      totalRows: usableCount + invalidRows,
      usableRows: usableCount,
      invalidRows,
      includedRows: usage.length,
      maxRows: USAGE_READ_LIMIT,
      truncated,
      partial: invalidRows > 0 || truncated,
      warnings,
      note: USAGE_COVERAGE_NOTE,
    };
    return { projectId, usage, usageCoverage };
  }
  listUsage(options = {}) {
    return this.listUsageWithCoverage(options).usage;
  }
  #prepareCapturedRow(row, index, ctx) {
    const prefix = `rows[${index}]`;
    if (row == null || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${prefix} must be an object`);
    const allowed = new Set(['lineRef','promptId','agent','provider','model','role','taskType','costClass','amount','amountUsd','allocationMethod','tokensInput','tokensOutput','durationMs','retryCount','evidence','recordedAt','conversionEvidence']);
    for (const key of Object.keys(row)) if (!allowed.has(key)) throw new Error(`${prefix} has unknown field "${key}"`);
    const lineRef = text(row.lineRef, `${prefix}.lineRef`, 240, true);
    const promptId = text(row.promptId, `${prefix}.promptId`, 200);
    this.#prompt(promptId, ctx.projectId);
    if (!COST_CLASSES.includes(row.costClass)) throw new Error(`${prefix}: invalid cost class`);
    const allocationMethod = text(row.allocationMethod, `${prefix}.allocationMethod`, 1000);
    if (row.costClass === 'allocated_subscription' && !allocationMethod) throw new Error('allocated_subscription requires an explicit allocationMethod');
    const tokensInput = nonNegInt(row.tokensInput, `${prefix}.tokensInput`);
    const tokensOutput = nonNegInt(row.tokensOutput, `${prefix}.tokensOutput`);
    const durationMs = nonNegInt(row.durationMs, `${prefix}.durationMs`);
    const retryCount = nonNegInt(row.retryCount, `${prefix}.retryCount`) ?? 0;
    const note = row.evidence == null ? ctx.batchEvidence : text(row.evidence, `${prefix}.evidence`, 8000, true);
    const recordedAt = row.recordedAt == null ? ctx.batchRecordedAt : parseDate(row.recordedAt, `${prefix}.recordedAt`);
    let amountUsd = null, sourceAmount = null, isoCurrency = null, conversionEvidence = null;
    if (row.costClass === 'unavailable') {
      if (row.amount != null || row.amountUsd != null || row.conversionEvidence != null) throw new Error(`${prefix}: unavailable cost class must not include an amount`);
    } else {
      if (ctx.currency == null) throw new Error(`currency is required when capturing ${prefix}.amount`);
      sourceAmount = nonNeg(row.amount, `${prefix}.amount`, true);
      isoCurrency = ctx.currency;
      if (ctx.currency === 'USD') {
        if (row.amountUsd != null) { const supplied = nonNeg(row.amountUsd, `${prefix}.amountUsd`, true); if (Math.abs(supplied - sourceAmount) > 1e-9) throw new Error(`${prefix}.amountUsd must equal amount for USD captures`); }
        amountUsd = sourceAmount;
      } else {
        if (row.amountUsd == null) throw new Error(`${prefix}.amountUsd is required for ${ctx.currency} captures; exchange-rate conversion must be supplied explicitly`);
        amountUsd = nonNeg(row.amountUsd, `${prefix}.amountUsd`, true);
        conversionEvidence = text(row.conversionEvidence, `${prefix}.conversionEvidence`, 2000, true);
      }
    }
    const evidence = JSON.stringify({ __shallOutcomeCapture: CAPTURE_ENVELOPE, note, sourceKind: ctx.sourceKind, sourceReference: ctx.sourceReference, sourceUrl: ctx.sourceUrl, lineRef, currency: isoCurrency, sourceAmount, amountUsd, conversionEvidence, capturedAt: ctx.capturedAt });
    const id = `ru_${createHash('sha256').update(['shall-outcome-capture-v1', ctx.projectId, ctx.sourceKind, ctx.sourceReference, lineRef].join('\u0000')).digest('hex').slice(0, 20)}`;
    return {
      id, projectId: ctx.projectId, promptId, agent: text(row.agent, `${prefix}.agent`, 160), provider: text(row.provider, `${prefix}.provider`, 160),
      model: text(row.model, `${prefix}.model`, 200), role: text(row.role, `${prefix}.role`, 160), taskType: text(row.taskType, `${prefix}.taskType`, 160),
      costClass: row.costClass, amountUsd, allocationMethod, tokensInput, tokensOutput, durationMs, retryCount, note, recordedAt, evidence,
      sourceKind: ctx.sourceKind, sourceReference: ctx.sourceReference, sourceUrl: ctx.sourceUrl, lineRef, currency: isoCurrency,
      sourceAmount, conversionEvidence, capturedAt: ctx.capturedAt,
    };
  }
  captureUsageBatch({ projectId, sourceKind, sourceReference, sourceUrl = null, evidence, currency = null, capturedAt = null, recordedAt = null, rows = [] } = {}) {
    this.#validateProject(projectId);
    if (!CAPTURE_SOURCE_KINDS.includes(sourceKind)) throw new Error('invalid capture sourceKind');
    const sourceRef = text(sourceReference, 'sourceReference', 400, true);
    const url = optionalHttpUrl(sourceUrl, 'sourceUrl');
    const batchEvidence = text(evidence, 'evidence', 8000, true);
    const captured = capturedAt == null ? now() : parseDate(capturedAt, 'capturedAt');
    const recorded = recordedAt == null ? captured : parseDate(recordedAt, 'recordedAt');
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('rows must be a non-empty array');
    if (rows.length > MAX_CAPTURE_ROWS) throw new Error(`rows must contain at most ${MAX_CAPTURE_ROWS} entries`);
    const batchCurrency = currencyCode(currency);
    const ctx = { projectId, sourceKind, sourceReference: sourceRef, sourceUrl: url, currency: batchCurrency, capturedAt: captured, batchRecordedAt: recorded, batchEvidence };
    const prepared = []; const existing = []; const orderedIds = []; const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const p = this.#prepareCapturedRow(rows[i], i, ctx);
      if (seen.has(p.lineRef)) throw new Error(`duplicate lineRef within capture batch: ${p.lineRef}`);
      seen.add(p.lineRef);
      // Tolerant prior lookup: the deterministic capture id could name a legacy
      // row poisoned by direct SQL. Never 500 and never overwrite; report a
      // fixed conflict instead so the owner can inspect the legacy row.
      const priorRead = this.#readUsageRows('SELECT * FROM resource_usage WHERE id = ?', [p.id]);
      const prior = priorRead.rows[0];
      if (priorRead.unrepresentableRows > 0 || (prior && !usageRowIsUsable(prior))) {
        throw new Error(`capture line already recorded with unreadable legacy values: ${sourceKind}/${sourceRef}/${p.lineRef}`);
      }
      if (prior) {
        if (!sameCapturedRow(this.#usageView(prior), p)) throw new Error(`capture line already recorded with different values: ${sourceKind}/${sourceRef}/${p.lineRef}`);
        existing.push(p.id);
      } else prepared.push(p);
      orderedIds.push(p.id);
    }
    const insert = this.db.prepare('INSERT INTO resource_usage (id,project_id,prompt_id,agent,provider,model,role,task_type,cost_class,amount_usd,allocation_method,tokens_input,tokens_output,duration_ms,retry_count,evidence,recorded_at,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const createdAt = now();
    if (prepared.length) {
      this.db.exec('SAVEPOINT shall_outcome_capture_batch');
      try {
        for (const p of prepared) insert.run(p.id, p.projectId, p.promptId, p.agent, p.provider, p.model, p.role, p.taskType, p.costClass, p.amountUsd, p.allocationMethod, p.tokensInput, p.tokensOutput, p.durationMs, p.retryCount, p.evidence, p.recordedAt, 'capture', createdAt);
        this.db.exec('RELEASE shall_outcome_capture_batch');
      } catch (error) { this.db.exec('ROLLBACK TO shall_outcome_capture_batch'); this.db.exec('RELEASE shall_outcome_capture_batch'); throw error; }
    }
    const select = this.db.prepare('SELECT * FROM resource_usage WHERE id = ?');
    return { projectId, sourceKind, sourceReference: sourceRef, sourceUrl: url, currency: batchCurrency, capturedAt: captured, insertedCount: prepared.length, existingCount: existing.length, records: orderedIds.map((id) => this.#usageView(select.get(id))) };
  }
  #provenanceSummary(usage) {
    const summary = { manualRecords: 0, capturedRecords: 0, capturedBySourceKind: {}, manualPaidCostUsd: 0, capturedPaidCostUsd: 0 };
    let manualPaid = 0; let capturedPaid = 0;
    for (const u of usage) {
      const captured = u.provenance?.mode === 'captured';
      if (captured) { summary.capturedRecords += 1; const kind = u.provenance.sourceKind ?? 'unknown'; summary.capturedBySourceKind[kind] = (summary.capturedBySourceKind[kind] ?? 0) + 1; }
      else summary.manualRecords += 1;
      if (PAID_COST_CLASSES.has(u.costClass)) { if (captured) capturedPaid += toMicros(u.amountUsd ?? 0); else manualPaid += toMicros(u.amountUsd ?? 0); }
    }
    summary.manualPaidCostUsd = fromMicros(manualPaid); summary.capturedPaidCostUsd = fromMicros(capturedPaid);
    summary.note = 'manual = entered through recordUsage/owner UI; captured = imported through captureUsageBatch with sourceKind, sourceReference and lineRef. Paid amounts are actual_billed + incremental_spend only.';
    return summary;
  }
  #attributionGroups(outcomes, usage, fields) {
    const emptyUsage = () => ({ records: 0, tokensInput: 0, tokensOutput: 0, recordsWithoutTokenCounts: 0, totalRetries: 0, paidMicros: 0, paidUsageRecords: 0, byCostClass: Object.fromEntries(COST_CLASSES.map((c) => [c, { count: 0, micros: 0 }])), manualRecords: 0, capturedRecords: 0, capturedBySourceKind: {}, manualPaidMicros: 0, capturedPaidMicros: 0 });
    const groups = new Map();
    const entryOf = (row) => {
      const key = JSON.stringify(fields.map((f) => row[f] ?? null));
      let g = groups.get(key);
      if (!g) { g = { identity: Object.fromEntries(fields.map((f) => [f, row[f] ?? null])), outcomes: 0, u: emptyUsage() }; groups.set(key, g); }
      return g;
    };
    for (const o of outcomes) entryOf(o).outcomes += 1;
    for (const r of usage) {
      const u = entryOf(r).u;
      u.records += 1; u.tokensInput += r.tokensInput ?? 0; u.tokensOutput += r.tokensOutput ?? 0;
      if (r.tokensInput == null && r.tokensOutput == null) u.recordsWithoutTokenCounts += 1;
      u.totalRetries += r.retryCount ?? 0;
      const cls = u.byCostClass[r.costClass];
      if (cls) { cls.count += 1; if (r.costClass !== 'unavailable') cls.micros += toMicros(r.amountUsd ?? 0); }
      const captured = r.provenance?.mode === 'captured';
      if (captured) { u.capturedRecords += 1; const kind = r.provenance.sourceKind ?? 'unknown'; u.capturedBySourceKind[kind] = (u.capturedBySourceKind[kind] ?? 0) + 1; }
      else u.manualRecords += 1;
      if (PAID_COST_CLASSES.has(r.costClass)) {
        const m = toMicros(r.amountUsd ?? 0); u.paidMicros += m; u.paidUsageRecords += 1;
        if (captured) u.capturedPaidMicros += m; else u.manualPaidMicros += m;
      }
    }
    const entries = [...groups.values()].sort((a, b) => { for (const f of fields) { const c = compareNullable(a.identity[f], b.identity[f]); if (c) return c; } return 0; });
    return entries.map(({ identity, outcomes: outcomeCount, u }) => ({
      ...identity,
      outcomes: outcomeCount,
      usageRecords: u.records,
      tokensInput: u.tokensInput,
      tokensOutput: u.tokensOutput,
      totalTokens: u.tokensInput + u.tokensOutput,
      recordsWithoutTokenCounts: u.recordsWithoutTokenCounts,
      totalRetries: u.totalRetries,
      averageRetriesPerRecord: u.records ? Math.round((u.totalRetries / u.records) * 100) / 100 : null,
      paidCostUsd: fromMicros(u.paidMicros),
      paidUsageRecords: u.paidUsageRecords,
      paidCostPerVerifiedOutcome: outcomeCount > 0 && u.paidUsageRecords > 0 ? round6(fromMicros(u.paidMicros) / outcomeCount) : null,
      byCostClass: Object.fromEntries(COST_CLASSES.map((c) => [c, { count: u.byCostClass[c].count, amountUsd: c === 'unavailable' ? null : fromMicros(u.byCostClass[c].micros) }])),
      provenance: { manualRecords: u.manualRecords, capturedRecords: u.capturedRecords, capturedBySourceKind: u.capturedBySourceKind, manualPaidCostUsd: fromMicros(u.manualPaidMicros), capturedPaidCostUsd: fromMicros(u.capturedPaidMicros) },
    }));
  }
  #workflowJoin(projectId, outcomes, usage) {
    const prompts = new Map(this.db.prepare('SELECT id, work_item_id FROM prompt_runs WHERE project_id = ?').all(projectId).map((r) => [r.id, r.work_item_id ?? null]));
    const activeItems = new Map(this.db.prepare('SELECT id, title, kind, stage FROM work_items WHERE project_id = ? AND deleted_at IS NULL').all(projectId).map((r) => [r.id, r]));
    const transitionsByItem = new Map();
    for (const t of this.db.prepare('SELECT rowid AS rid, work_item_id, from_stage, to_stage, ts FROM stage_transitions WHERE work_item_id IN (SELECT id FROM work_items WHERE project_id = ?)').all(projectId)) {
      if (!activeItems.has(t.work_item_id)) continue;
      let list = transitionsByItem.get(t.work_item_id); if (!list) { list = []; transitionsByItem.set(t.work_item_id, list); } list.push(t);
    }
    const classification = new Map(); const itemMeta = new Map();
    for (const id of activeItems.keys()) {
      const list = (transitionsByItem.get(id) ?? []).map((t) => ({ ...t, ms: transitionMs(t.ts) })).sort((a, b) => {
        const am = Number.isFinite(a.ms) ? a.ms : Number.MAX_SAFE_INTEGER; const bm = Number.isFinite(b.ms) ? b.ms : Number.MAX_SAFE_INTEGER;
        return am - bm || a.rid - b.rid;
      });
      let firstDone = -1; for (let i = 0; i < list.length; i += 1) if (list[i].to_stage === 'done') { firstDone = i; break; }
      let reworkEvents = 0; if (firstDone >= 0) for (let i = firstDone + 1; i < list.length; i += 1) if (list[i].to_stage === 'reopened' || list[i].to_stage === 'failed') reworkEvents += 1;
      const cls = firstDone < 0 ? 'awaiting_completion_evidence' : reworkEvents > 0 ? 'rework' : 'first_pass';
      classification.set(id, cls); itemMeta.set(id, { firstDoneAt: firstDone >= 0 ? (list[firstDone].ts ?? null) : null, reworkEvents });
    }
    const missing = { outcomes: EMPTY_MISSING(), usage: EMPTY_MISSING() };
    const unlinked = (promptId, bucket) => {
      if (promptId == null) { bucket.noPrompt += 1; bucket.total += 1; return null; }
      if (!prompts.has(promptId)) { bucket.promptNotFoundInProject += 1; bucket.total += 1; return null; }
      const itemId = prompts.get(promptId);
      if (!itemId) { bucket.promptWithoutWorkItem += 1; bucket.total += 1; return null; }
      if (!activeItems.has(itemId)) { bucket.workItemUnavailable += 1; bucket.total += 1; return null; }
      return itemId;
    };
    const stats = new Map();
    const statFor = (id) => { let s = stats.get(id); if (!s) { s = { outcomes: 0, usageRecords: 0, tokensInput: 0, tokensOutput: 0, paidMicros: 0, paidUsageRecords: 0 }; stats.set(id, s); } return s; };
    const rawCohorts = new Map(COHORT_KEYS.map((c) => [c, { outcomes: 0, workItems: 0, usageRecords: 0, tokensInput: 0, tokensOutput: 0, paidMicros: 0, paidUsageRecords: 0 }]));
    const addUsage = (cohort, u) => {
      cohort.usageRecords += 1; cohort.tokensInput += u.tokensInput ?? 0; cohort.tokensOutput += u.tokensOutput ?? 0;
      if (PAID_COST_CLASSES.has(u.costClass)) { const m = toMicros(u.amountUsd ?? 0); cohort.paidMicros += m; cohort.paidUsageRecords += 1; return m; }
      return 0;
    };
    for (const o of outcomes) {
      const itemId = unlinked(o.promptId, missing.outcomes); const key = itemId ? classification.get(itemId) : 'unlinked';
      rawCohorts.get(key).outcomes += 1; if (itemId) statFor(itemId).outcomes += 1;
    }
    for (const u of usage) {
      const itemId = unlinked(u.promptId, missing.usage); const key = itemId ? classification.get(itemId) : 'unlinked';
      const paid = addUsage(rawCohorts.get(key), u);
      if (itemId) {
        const s = statFor(itemId); s.usageRecords += 1; s.tokensInput += u.tokensInput ?? 0; s.tokensOutput += u.tokensOutput ?? 0;
        if (PAID_COST_CLASSES.has(u.costClass)) { s.paidMicros += paid; s.paidUsageRecords += 1; }
      }
    }
    for (const id of stats.keys()) rawCohorts.get(classification.get(id)).workItems += 1;
    const cohort = (raw) => ({ outcomes: raw.outcomes, workItems: raw.workItems, usageRecords: raw.usageRecords, tokensInput: raw.tokensInput, tokensOutput: raw.tokensOutput, totalTokens: raw.tokensInput + raw.tokensOutput, paidCostUsd: fromMicros(raw.paidMicros), paidUsageRecords: raw.paidUsageRecords, paidCostPerVerifiedOutcome: raw.outcomes > 0 && raw.paidUsageRecords > 0 ? round6(fromMicros(raw.paidMicros) / raw.outcomes) : null });
    const cohorts = {}; for (const key of COHORT_KEYS) cohorts[key] = cohort(rawCohorts.get(key));
    const items = [...stats.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((id) => {
      const item = activeItems.get(id); const meta = itemMeta.get(id); const s = stats.get(id); const cls = classification.get(id);
      return {
        workItemId: id, title: item.title, kind: item.kind, stage: item.stage, classification: cls, firstPass: cls === 'first_pass',
        firstDoneAt: meta.firstDoneAt, reworkEvents: meta.reworkEvents, outcomes: s.outcomes, usageRecords: s.usageRecords,
        tokensInput: s.tokensInput, tokensOutput: s.tokensOutput, totalTokens: s.tokensInput + s.tokensOutput,
        paidCostUsd: fromMicros(s.paidMicros), paidUsageRecords: s.paidUsageRecords,
        paidCostPerVerifiedOutcome: s.outcomes > 0 && s.paidUsageRecords > 0 ? round6(fromMicros(s.paidMicros) / s.outcomes) : null,
      };
    });
    const outcomeCohort = (key) => rawCohorts.get(key).outcomes; const itemCohort = (key) => rawCohorts.get(key).workItems;
    return {
      basis: 'Outcome events and usage records resolve through prompt_runs.work_item_id to non-deleted work_items in the same project. first_pass = the linked work item has a done transition and no reopened or failed transition after its first done; rework = at least one reopened or failed transition after its first done; awaiting_completion_evidence = linked work item with no done transition. Unlinked outcomes (no prompt, no work item, or unavailable work item) are excluded from first-pass rates and reported under missing. Time windows filter outcomes by occurred_at and usage by recorded_at; work-item state is current, not as-of the window end.',
      outcomes: {
        total: outcomes.length, linked: outcomeCohort('first_pass') + outcomeCohort('rework') + outcomeCohort('awaiting_completion_evidence'), unlinked: outcomeCohort('unlinked'),
        firstPass: outcomeCohort('first_pass'), rework: outcomeCohort('rework'), awaitingCompletionEvidence: outcomeCohort('awaiting_completion_evidence'),
        firstPassRate: ratio6(outcomeCohort('first_pass'), outcomeCohort('first_pass') + outcomeCohort('rework')),
        firstPassRateDenominator: outcomeCohort('first_pass') + outcomeCohort('rework'),
      },
      workItems: {
        total: stats.size, firstPass: itemCohort('first_pass'), rework: itemCohort('rework'), awaitingCompletionEvidence: itemCohort('awaiting_completion_evidence'),
        firstPassRate: ratio6(itemCohort('first_pass'), itemCohort('first_pass') + itemCohort('rework')),
        firstPassRateDenominator: itemCohort('first_pass') + itemCohort('rework'),
      },
      cohorts, items, missing,
    };
  }
  #buildJoins(projectId, outcomes, usage) {
    return {
      attribution: {
        byProvider: this.#attributionGroups(outcomes, usage, ['provider']),
        byModel: this.#attributionGroups(outcomes, usage, ['provider', 'model']),
        basis: 'Grouped by recorded provider/model attribution strings. Outcome counts and usage facts are aggregated independently by the same key; they are not a causal or one-to-one join. Paid cost includes actual_billed + incremental_spend only; subscription/local estimates remain in byCostClass. paidCostPerVerifiedOutcome is null when a group has no verified outcome or no paid usage record.',
      },
      workflow: this.#workflowJoin(projectId, outcomes, usage),
      limitations: {
        attribution: 'Attribution uses recorded provider/model values only; no model alias resolution or automatic cost allocation.',
        workflow: 'First-pass/rework is inferred from work-item stage_transitions using the same reopened/failed-after-first-done definition as shall-outcomes doraMetrics; it is not an explicit per-outcome pass flag and does not compare outcome occurred_at with transition time.',
        capture: 'Captured rows come from caller-supplied source metadata and evidence; the service does not verify invoices, fetch provider prices, or convert currencies. Non-USD amountUsd and conversionEvidence must be supplied explicitly.',
        window: 'Joins reuse listOutcomes/listUsage windows: outcomes by occurred_at (at most 1000), usage by recorded_at (at most 1000 usable rows; legacy unreadable rows are excluded and counted in usageCoverage.invalidRows).',
      },
    };
  }
  economicsJoins({ projectId, from = null, to = null } = {}) {
    this.#validateProject(projectId);
    const outcomes = this.listOutcomes({ projectId, from, to });
    const { usage, usageCoverage } = this.listUsageWithCoverage({ projectId, from, to });
    return { projectId, from, to, generatedAt: now(), ...this.#buildJoins(projectId, outcomes, usage), provenance: this.#provenanceSummary(usage), usageCoverage };
  }
  analytics({ projectId, from = null, to = null } = {}) {
    this.#validateProject(projectId);
    const outcomes = this.listOutcomes({ projectId, from, to }); const { usage, usageCoverage } = this.listUsageWithCoverage({ projectId, from, to });
    const byType = {}; const byAgent = {}; for (const o of outcomes) { byType[o.outcomeType] = (byType[o.outcomeType] ?? 0) + 1; const key = o.agent || 'unattributed'; byAgent[key] = (byAgent[key] ?? 0) + 1; }
    const byCostClass = {}; for (const cls of COST_CLASSES) { const rows = usage.filter((u) => u.costClass === cls); byCostClass[cls] = { count: rows.length, amountUsd: cls === 'unavailable' ? null : Math.round(rows.reduce((n, u) => n + (u.amountUsd ?? 0), 0) * 1e6) / 1e6 }; }
    const paidCost = Math.round(((byCostClass.actual_billed.amountUsd ?? 0) + (byCostClass.incremental_spend.amountUsd ?? 0)) * 1e6) / 1e6;
    const totalRetries = usage.reduce((n, u) => n + u.retryCount, 0);
    const totalInput = usage.reduce((n, u) => n + (u.tokensInput ?? 0), 0); const totalOutput = usage.reduce((n, u) => n + (u.tokensOutput ?? 0), 0);
    const missingTokenRecords = usage.filter((u) => u.tokensInput == null && u.tokensOutput == null).length;
    const limitationNotes = ['Missing/unavailable cost data is never fabricated or estimated to fill gaps. Outcomes are counted only from explicitly verified outcome events with evidence.'];
    if (usageCoverage.invalidRows > 0) limitationNotes.push(`${usageCoverage.invalidRows} resource_usage row(s) could not be normalized (unsafe or malformed numeric values) and are excluded from every usage-derived figure (usageCoverage.invalidRows); usage-derived figures are partial.`);
    if (usageCoverage.truncated) limitationNotes.push(`Only the latest ${usageCoverage.includedRows} of ${usageCoverage.usableRows} usable resource_usage row(s) were included (usageCoverage.truncated=true); usage-derived figures cover the included rows only.`);
    return {
      projectId, from, to, generatedAt: now(),
      outcomes: { totalVerified: outcomes.length, byType, byAgent },
      usage: { records: usage.length, byCostClass, totalRetries, averageRetriesPerRecord: usage.length ? Math.round((totalRetries / usage.length) * 100) / 100 : null, tokensInput: totalInput, tokensOutput: totalOutput, recordsWithoutTokenCounts: missingTokenRecords, provenance: this.#provenanceSummary(usage) },
      joins: this.#buildJoins(projectId, outcomes, usage),
      paidCostPerVerifiedOutcome: outcomes.length ? Math.round((paidCost / outcomes.length) * 1e6) / 1e6 : null,
      paidCostBasis: 'Only actual_billed + incremental_spend are divided by verified outcomes. Existing subscription fees, allocated subscription estimates and local estimates are reported separately and never presented as incremental spend.',
      usageCoverage,
      dataLimitations: { unavailableCostRecords: byCostClass.unavailable.count, recordsWithoutTokenCounts: missingTokenRecords, invalidUsageRows: usageCoverage.invalidRows, usageRowsTruncated: usageCoverage.truncated, note: limitationNotes.join(' ') },
    };
  }
}
