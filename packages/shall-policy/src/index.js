// Vanthor — deterministic policy engine (ADR-004, spec §42–47).
// Financial controls are enforced HERE, in code — never by LLM prompts.
import { randomBytes, createHash } from 'node:crypto';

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

/**
 * Approval workflow (spec §45–§46, §135): any gated action becomes an
 * auditable approval request with a payload hash; only a human decision
 * (approved, unexpired) unlocks it. Decisions are never fabricated and
 * expired approvals never authorize anything.
 */
export class ApprovalService {
  /**
   * @param db store handle
   * @param {{ now?: () => Date | number | string }} [options] injectable clock.
   *   `now` may return a Date, epoch milliseconds or an ISO-8601 string, and defaults
   *   to the real current time. Only the constructor can set it: request/decide input
   *   is never consulted for time.
   */
  constructor(db, { now: clock = () => new Date() } = {}) {
    if (!db) throw new Error('ApprovalService requires a store handle');
    if (typeof clock !== 'function') throw new Error('ApprovalService requires a clock function via { now }');
    this.db = db;
    this.clock = clock;
  }

  /** Current time from the injected clock as canonical ISO-8601 UTC. An invalid reading fails loudly. */
  now() {
    let reading;
    try { reading = this.clock(); } catch (error) { throw new Error(`ApprovalService clock failed: ${error?.message ?? error}`); }
    const ms = reading instanceof Date ? reading.getTime()
      : typeof reading === 'number' ? reading
        : typeof reading === 'string' ? Date.parse(reading) : NaN;
    const at = new Date(ms);
    if (!Number.isFinite(ms) || Number.isNaN(at.getTime())) {
      throw new Error('ApprovalService clock must return a valid Date, epoch-millisecond number or ISO-8601 string');
    }
    return at.toISOString();
  }

  request({ kind, scope, scopeId, payload, requestedBy = null, ttlMs = 24 * 3600 * 1000 }) {
    const payloadJson = JSON.stringify(payload ?? {});
    const hash = createHash('sha256').update(payloadJson).digest('hex');
    const id = `ap_${randomBytes(8).toString('hex')}`;
    const at = this.now();
    this.db.prepare(
      `INSERT INTO approvals (id, kind, scope, scope_id, payload_hash, requested_by, expires_at)
       VALUES (?,?,?,?,?,?,?)`
    ).run(id, kind, scope, scopeId, hash, requestedBy, new Date(Date.parse(at) + ttlMs).toISOString());
    this.#audit('approval.requested', { id, kind, scope, scopeId, payloadHash: hash });
    return { id, payloadHash: hash };
  }

  decide(id, { decision, decidedBy, payload }) {
    if (!['approved', 'rejected'].includes(decision)) throw new Error("decision must be 'approved' or 'rejected'");
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
    if (!row) throw new Error(`approval not found: ${id}`);
    if (row.status !== 'pending') throw new Error(`approval ${id} is ${row.status} — decisions are final`);
    const at = this.now();
    if (row.expires_at <= at) {
      this.db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ?").run(id);
      throw new Error(`approval ${id} has expired`);
    }
    // Payload tamper check: if the caller re-presents the payload, it must match the request hash.
    if (payload !== undefined) {
      const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      if (hash !== row.payload_hash) {
        this.db.prepare("UPDATE approvals SET status = 'invalidated' WHERE id = ?").run(id);
        this.#audit('approval.invalidated', { id, reason: 'payload hash mismatch' });
        throw new Error(`payload hash mismatch — approval ${id} invalidated (tamper protection)`);
      }
    }
    this.db.prepare('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?')
      .run(decision, decidedBy, at, id);
    this.#audit(`approval.${decision}`, { id, decidedBy });
    return { id, status: decision };
  }

  /** Is there a live, approved approval for this action? Expired rows are swept lazily. */
  isApproved({ kind, scope, scopeId, payloadHash }) {
    const at = this.now();
    this.#sweepExpiredAt(at);
    const row = this.db.prepare(
      `SELECT id FROM approvals
       WHERE kind = ? AND scope = ? AND scope_id = ? AND payload_hash = ?
         AND status = 'approved' AND expires_at > ?
       ORDER BY decided_at DESC LIMIT 1`
    ).get(kind, scope, scopeId, payloadHash, at);
    return row ? row.id : null;
  }

  list({ status = null } = {}) {
    this.#sweepExpiredAt(this.now());
    return status
      ? this.db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY expires_at DESC').all(status)
      : this.db.prepare('SELECT * FROM approvals ORDER BY expires_at DESC').all();
  }

  sweepExpired() {
    this.#sweepExpiredAt(this.now());
  }

  #sweepExpiredAt(at) {
    this.db.prepare("UPDATE approvals SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?").run(at);
  }

  #audit(action, payload) {
    this.db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
      .run(`ae_${randomBytes(8).toString('hex')}`, action, JSON.stringify(payload));
  }
}
