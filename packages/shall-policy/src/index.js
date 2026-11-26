// Shall Control Center — deterministic policy engine (ADR-004, spec §42–47).
// Financial controls are enforced HERE, in code — never by LLM prompts.
import { randomBytes } from 'node:crypto';

// Execution/inference categories (spec §45). A/B free-or-subscription; C–F paid → disabled by default.
export const CATEGORIES = {
  A: 'fully_local_inference',
  B: 'existing_subscription_coding_client',
  C: 'separately_billed_ai_api',
  D: 'cloud_ai_platform',
  E: 'cloud_engineering_worker',
  F: 'cloud_gpu_inference',
};

export const DECISION = {
  ALLOW: 'allow',
  REQUIRE_AUTHORIZATION: 'require_authorization',
  DENY: 'deny',
  WAITING: 'waiting_for_authorized_execution_capacity',
};

// Default execution policies (spec §42). Selecting Auto/Agent never implies paid authorization (spec §46).
export const DEFAULT_EXECUTION_POLICIES = Object.freeze({
  provider: 'AUTO',
  model: 'AUTO',
  device: 'AUTO_DEVICE',
  implementationMode: 'AGENT',
  reasoningEffort: 'ADAPTIVE',
  optimization: 'COST_EFFICIENT',
  localInferencePreference: 'LOCAL_FIRST',
  subscriptionBilling: 'EXISTING_SUBSCRIPTION_FIRST',
  additionalSpendingCents: 0,
  premiumEscalation: 'CONDITIONAL',
  paidApiFallback: 'DISABLED',
  cloudWorkers: 'DISABLED',
  cloudGpuInference: 'DISABLED',
  cloudAiPlatforms: 'DISABLED',
  productionDeployment: 'HUMAN_APPROVAL_REQUIRED',
  independentReview: 'REQUIRED_WHERE_APPLICABLE',
  contextSynchronization: 'REQUIRED_WHERE_APPLICABLE',
  postDeploymentVerification: 'REQUIRED_WHERE_APPLICABLE',
});

function now() { return new Date().toISOString(); }

export class PolicyEngine {
  constructor(db) {
    if (!db) throw new Error('PolicyEngine requires a store handle');
    this.db = db;
  }

  getPolicy(scope, scopeId) {
    let row = this.db.prepare('SELECT * FROM spending_policies WHERE scope = ? AND scope_id = ?').get(scope, scopeId);
    if (!row) {
      this.db.prepare('INSERT INTO spending_policies (scope, scope_id) VALUES (?,?)').run(scope, scopeId);
      row = this.db.prepare('SELECT * FROM spending_policies WHERE scope = ? AND scope_id = ?').get(scope, scopeId);
    }
    return { ...row, categoriesEnabled: JSON.parse(row.categories_enabled_json) };
  }

  /**
   * The one gate every execution path must pass.
   * Returns { decision, reason, authorizationId? }. Paid categories REQUIRE a valid,
   * unexpired, unrevoked scoped authorization — nothing else counts (spec §46).
   */
  checkExecution({ category, scope, scopeId, estimatedCostCents = 0 }) {
    if (!CATEGORIES[category]) return { decision: DECISION.DENY, reason: `unknown category ${category}` };
    const policy = this.getPolicy(scope, scopeId);
    if (category === 'A' || category === 'B') {
      return policy.categoriesEnabled.includes(category)
        ? { decision: DECISION.ALLOW, reason: `${CATEGORIES[category]} enabled by policy` }
        : { decision: DECISION.DENY, reason: `${CATEGORIES[category]} disabled by policy` };
    }
    // Categories C–F: never allowed by defaults, Auto, Agent mode or any implicit signal.
    if (policy.monthly_additional_budget_cents <= 0) {
      return { decision: DECISION.WAITING, reason: `additional budget is $0 — task waits for authorized execution capacity (no automatic paid fallback)` };
    }
    const auth = this.db.prepare(
      `SELECT * FROM spending_authorizations
       WHERE scope = ? AND scope_id = ? AND category = ?
         AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`
    ).get(scope, scopeId, category, now());
    if (!auth) return { decision: DECISION.REQUIRE_AUTHORIZATION, reason: `no valid scoped authorization for ${CATEGORIES[category]}` };
    if (estimatedCostCents > auth.max_amount_cents) {
      return { decision: DECISION.REQUIRE_AUTHORIZATION, reason: `estimate ${estimatedCostCents}c exceeds authorized maximum ${auth.max_amount_cents}c` };
    }
    return { decision: DECISION.ALLOW, reason: `covered by authorization ${auth.id}`, authorizationId: auth.id };
  }

  /** Issue a scoped, expiring authorization. Caller must verify the approver holds spend.authorize (shall-identity). */
  authorizeSpending({ scope, scopeId, category, provider = null, service = null, maxAmountCents, expiresAt, approvedBy }) {
    if (!['C', 'D', 'E', 'F'].includes(category)) throw new Error('authorizations apply only to paid categories C–F');
    if (!Number.isInteger(maxAmountCents) || maxAmountCents <= 0) throw new Error('maxAmountCents must be a positive integer');
    if (!expiresAt || expiresAt <= now()) throw new Error('expiresAt must be in the future — open-ended authorizations are not permitted');
    const id = `sa_${randomBytes(8).toString('hex')}`;
    this.db.prepare(
      `INSERT INTO spending_authorizations (id, scope, scope_id, category, provider, service, max_amount_cents, expires_at, approved_by)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).run(id, scope, scopeId, category, provider, service, maxAmountCents, expiresAt, approvedBy);
    return id;
  }

  revokeAuthorization(id) {
    this.db.prepare('UPDATE spending_authorizations SET revoked_at = ? WHERE id = ?').run(now(), id);
  }

  /** Quota-exhaustion path (spec §47): never falls back to paid; records the waiting state. */
  handleQuotaExhaustion({ scope, scopeId, workItemId }) {
    const fallback = this.checkExecution({ category: 'C', scope, scopeId });
    if (fallback.decision === DECISION.ALLOW) return fallback;
    if (workItemId) {
      this.db.prepare("UPDATE work_items SET stage = 'waiting_for_authorized_execution_capacity' WHERE id = ?").run(workItemId);
      this.db.prepare(
        `INSERT INTO stage_transitions (id, work_item_id, from_stage, to_stage, evidence_json, actor)
         VALUES (?,?,'in_progress','waiting_for_authorized_execution_capacity',?,?)`
      ).run(`st_${randomBytes(8).toString('hex')}`, workItemId,
        JSON.stringify({ reason: 'provider quota exhausted; paid fallback disabled (ADR-004)' }), 'policy-engine');
    }
    return { decision: DECISION.WAITING, reason: 'task preserved and queued; awaiting explicit authorization or eligible free capacity' };
  }

  /** Record cost only with a real source; kind distinguishes actual vs estimated (spec §28). Never fabricate. */
  recordCost({ source, category = null, amountCents, kind, note = null }) {
    if (!source) throw new Error('cost records require a verifiable source');
    if (!['actual', 'estimated'].includes(kind)) throw new Error("kind must be 'actual' or 'estimated'");
    const id = `c_${randomBytes(8).toString('hex')}`;
    this.db.prepare('INSERT INTO cost_records (id, ts, source, category, amount_cents, kind, note) VALUES (?,?,?,?,?,?,?)')
      .run(id, now(), source, category, amountCents, kind, note);
    return id;
  }
}
