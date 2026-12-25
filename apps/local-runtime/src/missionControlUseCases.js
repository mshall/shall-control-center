// Vanthor — Mission Control / approvals use cases
// (V7.1 P0-02 extraction).
//
// Domain logic moved out of app.js:
//   * approval context normalization, exact goal-revision binding, state drift
//     and the read-only canDecide capability;
//   * the additive Mission Control / morning-report approval decoration;
//   * the approval inbox request and decision use cases (status + body shape);
//   * the approval-target authorization decision used by the central auth gate.
//
// No HTTP: this module never imports Hono, never touches request/response
// objects and never registers a route. No SQL either: every statement goes
// through the injected repository (missionControlRepository.js). HTTP parsing
// and response writing live in missionControlRoutes.js and the presenter.
import { randomUUID as nodeRandomUUID } from 'node:crypto';
import { criterionHash } from '@shall/shall-product';

export const APPROVAL_CONTEXT_ACTION = 'approval.context';

// V6.4 A05: w58 parent mapping for the remaining families that have no
// first-class authz type. Each helper maps the row's OWN scope column onto a
// parent the core already authorizes and never grants more than that parent.
// A session-free (legacy) request never reaches these helpers.
export const AUTHZ_APPROVAL_SCOPE_TYPES = Object.freeze({
  project: 'project', workspace: 'workspace', conversation: 'conversation',
  prompt: 'prompt', prompt_run: 'prompt', queue: 'prompt', game: 'game',
  artifact: 'artifact', device: 'device', memory: 'memory',
  task: 'work_item', work_item: 'work_item', goal: 'goal',
  organization: 'organization', org: 'organization', tenant: 'tenant',
  // V7 C1 follow-up: a `step`/`criterion` approval names a criterion in a
  // goal's CURRENT revision. It resolves to that exact goal below; an
  // unknown or ambiguous criterion id is refused (never widened).
  step: 'goal', criterion: 'goal',
});
export const AUTHZ_APPROVAL_STEP_SCOPES = new Set(['step', 'criterion']);
export const APPROVAL_DECISION_ALIASES = Object.freeze({
  approved: 'approved', approve: 'approved',
  rejected: 'rejected', reject: 'rejected', deny: 'rejected', denied: 'rejected',
  request_changes: 'request_changes', 'request-changes': 'request_changes', changes_requested: 'request_changes',
});
export const APPROVAL_HIGH_IMPACT_KIND = /(publish|deploy|delete|destroy|drop|purchase|payment|billing|transfer|credential|permission|role|production|release|send|message|export|merge|reset)/i;

export function approvalText(value, max = 2000) {
  if (value === undefined || value === null) return null;
  let text;
  if (typeof value === 'string') text = value.trim();
  else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
  else { try { text = JSON.stringify(value); } catch { return null; } }
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function approvalCostText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return `${value} minor units`;
  if (typeof value === 'string') return approvalText(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const currency = typeof value.currency === 'string' ? value.currency.toUpperCase() : null;
    const amount = [value.estimatedMinor, value.estimatedMaxMinor, value.amountMinor, value.maxMinor, value.limitMinor]
      .find((entry) => typeof entry === 'number' && Number.isFinite(entry));
    if (typeof amount === 'number') {
      const basis = value.estimatedMinor !== undefined || value.estimatedMaxMinor !== undefined ? 'estimated' : 'recorded';
      return `${currency ? `${currency} ` : ''}${amount} minor units (${basis})`;
    }
  }
  return approvalText(value);
}

export function approvalRequestContext(body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const payload = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload) ? input.payload : {};
  const pick = (...keys) => {
    for (const key of keys) {
      if (input[key] !== undefined && input[key] !== null) return input[key];
      if (payload[key] !== undefined && payload[key] !== null) return payload[key];
    }
    return undefined;
  };
  const rawAlternatives = pick('alternatives', 'alternative');
  const alternatives = Array.isArray(rawAlternatives)
    ? rawAlternatives.map((entry) => approvalText(entry, 500)).filter(Boolean).join(' • ')
    : approvalText(rawAlternatives, 2000);
  return {
    impact: approvalText(pick('impact', 'impactDetail', 'impact_detail')),
    cost: approvalCostText(pick('cost', 'estimatedCost', 'estimated_cost')),
    alternatives: alternatives || null,
    rollback: approvalText(pick('rollback', 'rollbackPlan')),
    environment: approvalText(pick('environment'), 300),
    workspaceId: approvalText(pick('workspaceId'), 200),
    operationDetail: approvalText(pick('operationDetail', 'description', 'summary'), 1000),
  };
}

export function approvalHighImpact(kind, request) {
  if (APPROVAL_HIGH_IMPACT_KIND.test(String(kind ?? ''))) return true;
  if (typeof request?.impact === 'string' && /\b(high|critical|production|irreversible)\b/i.test(request.impact)) return true;
  if (typeof request?.cost === 'string') {
    const amount = Number((request.cost.match(/(\d+)\s+minor units/) ?? [])[1]);
    if (Number.isFinite(amount) && amount > 0) return true;
  }
  return false;
}

export function createMissionControlUseCases({
  repository,
  approvals,
  checkApproval = null,
  accessibleApprovalIds = null,
  now = () => Date.now(),
  randomUUID = nodeRandomUUID,
} = {}) {
  if (!repository || typeof repository.approvalById !== 'function') {
    throw new Error('createMissionControlUseCases requires the mission control repository');
  }
  if (!approvals || typeof approvals.list !== 'function') {
    throw new Error('createMissionControlUseCases requires the approval service');
  }

  // ApprovalService persists only the payload sha256 (contract: no schema
  // change here). The operator-facing operation/impact/cost/alternatives and
  // the exact goal-revision binding for `step`/`criterion` approvals are kept
  // as additive audit_events rows (action 'approval.context'). The decision is
  // always re-derived from the CURRENT approvals row + CURRENT goal revision,
  // never trusted from these display fields.
  const approvalAudit = (action, payload) => {
    try {
      repository.insertAuditEvent(`ae_${randomUUID().slice(0, 16)}`, action, JSON.stringify(payload));
    } catch { /* an audit write never rewrites the decision outcome */ }
  };

  const approvalContextMap = () => {
    const map = new Map();
    const rows = repository.approvalContextAuditRows();
    for (const row of rows) {
      try {
        const context = JSON.parse(row.payload_json);
        if (context && typeof context.approvalId === 'string') map.set(context.approvalId, context);
      } catch { /* corrupt display context fails closed below */ }
    }
    return map;
  };

  // Resolve a criterion id to the single goal whose current revision defines
  // it. Ambiguous ids (the same criterion id in two goals) fail closed 409.
  const resolveApprovalCriterionTarget = (scopeId) => {
    const id = typeof scopeId === 'string' ? scopeId.trim() : '';
    if (!id) return { ok: false, status: 400, code: 'approval/invalid-request', message: 'scopeId is required for a criterion approval' };
    const rows = repository.criterionTargetRows();
    const matches = [];
    for (const row of rows) {
      let content = null;
      try { content = JSON.parse(row.content_json); } catch { continue; }
      const criteria = Array.isArray(content?.acceptanceCriteria) ? content.acceptanceCriteria : [];
      const criterion = criteria.find((entry) => entry && typeof entry === 'object' && entry.id === id);
      if (!criterion) continue;
      let hash = null;
      try { hash = criterionHash(criterion); } catch { hash = null; }
      matches.push({
        goalId: row.goal_id, goalTitle: row.goal_title, revision: row.current_revision,
        state: row.state, archived: Boolean(row.archived_at || row.deleted_at),
        criterion, criterionHash: hash,
      });
    }
    if (matches.length === 0) return { ok: false, status: 404, code: 'authz/not-found', message: 'criterion not found for this principal' };
    if (matches.length > 1) {
      return { ok: false, status: 409, code: 'authz/ambiguous-target', message: 'criterion id is defined by more than one goal; refusing an inexact approval target' };
    }
    return { ok: true, ...matches[0] };
  };

  // POST /approvals names its target in the body rather than by an existing
  // approval id. This decision is consumed by the central auth gate in app.js,
  // which maps { deny } through authGateDeny and { check } through authzRequire.
  // Returns { deny: { status, code, message } } or { check: request | null }.
  const approvalTargetAuthz = ({ scope, scopeId, action = 'write', organizationIds = () => [], tenantId = null } = {}) => {
    const scopeName = typeof scope === 'string' ? scope.trim().toLowerCase() : '';
    const id = typeof scopeId === 'string' ? scopeId.trim() : '';
    if (!scopeName || !id) return { deny: { status: 400, code: 'authz/invalid-request', message: 'scope and scopeId are required for an approval' } };
    const type = AUTHZ_APPROVAL_SCOPE_TYPES[scopeName];
    if (!type) return { deny: { status: 404, code: 'authz/not-found', message: 'approval target is not supported for this principal' } };
    if (AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) {
      const target = resolveApprovalCriterionTarget(id);
      if (!target.ok) return { deny: { status: target.status, code: target.code, message: target.message } };
      return { check: { type: 'goal', id: target.goalId, action } };
    }
    if (type === 'organization') {
      if (!organizationIds().includes(id)) return { deny: { status: 404, code: 'authz/not-found', message: 'organization not found for this principal' } };
      return { check: null };
    }
    if (type === 'tenant') {
      if (id !== tenantId) return { deny: { status: 404, code: 'authz/not-found', message: 'tenant not found for this principal' } };
      if (!organizationIds().length) return { deny: { status: 403, code: 'authz/forbidden', message: 'an active organization membership is required' } };
      return { check: null };
    }
    return { check: { type, id, action } };
  };

  const approvalBindingFor = (scopeName, scopeId) => {
    if (!AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) return null;
    const target = resolveApprovalCriterionTarget(scopeId);
    if (!target.ok) return null;
    // No goal title/criterion text is copied into the inbox/audit context:
    // v223 redacts goal titles, so the binding carries ids, revision and hashes only.
    return {
      goalId: target.goalId, revision: target.revision,
      criterionId: scopeId, criterionHash: target.criterionHash,
      criterionWeight: target.criterion.weight ?? null,
    };
  };

  // Null when the exact binding still matches; otherwise the reason the
  // approval must be invalidated (unknown/ambiguous criterion or moved goal).
  const approvalStateDrift = (row, context) => {
    const scope = String(row?.scope ?? '').trim().toLowerCase();
    if (!AUTHZ_APPROVAL_STEP_SCOPES.has(scope)) return null;
    const binding = context && typeof context.binding === 'object' ? context.binding : null;
    if (!binding) return { code: 'approval/unbound', message: 'this step approval has no exact goal/revision binding; refusing it' };
    const target = resolveApprovalCriterionTarget(row.scope_id);
    if (!target.ok) return { code: 'approval/target-changed', message: 'the exact criterion step no longer resolves to one current goal revision — approval invalidated' };
    if (target.goalId !== binding.goalId || target.revision !== binding.revision || target.criterionHash !== binding.criterionHash) {
      return { code: 'approval/target-changed', message: 'the goal revision, criterion definition or target changed since the request — approval invalidated' };
    }
    return null;
  };

  // Pure capability read used by the Mission Control decoration; deciding
  // still re-runs this gate and may persist invalidation.
  const approvalCapability = (row, context, ctx) => {
    if (row.status !== 'pending') return { canDecide: false, reason: `status ${row.status}` };
    if (row.expires_at && Date.parse(row.expires_at) <= now()) return { canDecide: false, reason: 'expired' };
    // w742 F2: a schedule.run_now approval is an owner decision. Project
    // approve authority alone must not burn a run-now approval the owner can
    // never use (runNow requires requested_by = decided_by = schedule owner).
    if (row.kind === 'schedule.run_now') {
      const actorId = typeof ctx?.principal?.userId === 'string' ? ctx.principal.userId : null;
      // ctx === null is the legacy single-owner/no-session path (the caller
      // already is that owner). With a session, fail closed unless it is the
      // requester (the schedule owner captured in the approval row).
      if (ctx && (typeof row.requested_by !== 'string' || actorId !== row.requested_by)) {
        return { canDecide: false, reason: 'only the schedule owner may decide this run-now approval' };
      }
    }
    if (ctx) {
      let check;
      try { check = checkApproval(ctx, row.id); }
      catch { check = { allowed: false }; }
      if (!check.allowed) return { canDecide: false, reason: 'not authorized to approve this target' };
    }
    const drift = approvalStateDrift(row, context);
    if (drift) return { canDecide: false, reason: drift.code };
    return { canDecide: true, reason: null };
  };

  const recordApprovalContext = (approval, body, binding) => {
    const request = approvalRequestContext(body);
    const context = {
      v: 1, approvalId: approval.id, kind: approval.kind, scope: approval.scope,
      scopeId: approval.scopeId, digest: approval.payloadHash,
      binding: binding && typeof binding === 'object' ? binding : null,
      request, highImpact: approvalHighImpact(approval.kind, request),
    };
    approvalAudit(APPROVAL_CONTEXT_ACTION, context);
    return context;
  };

  const decorateApprovalRow = (row, context, ctx) => {
    const request = context && typeof context.request === 'object' ? context.request : {};
    const binding = context && typeof context.binding === 'object' ? context.binding : null;
    const capability = approvalCapability(row, context, ctx);
    const stepScoped = AUTHZ_APPROVAL_STEP_SCOPES.has(String(row.scope ?? '').trim().toLowerCase());
    return {
      ...row,
      goalId: binding?.goalId ?? null,
      stepId: binding?.criterionId ?? (stepScoped ? row.scope_id : null),
      scheduleId: binding?.scheduleId ?? null,
      revision: binding?.revision ?? null,
      criterionHash: binding?.criterionHash ?? null,
      binding,
      contextRecorded: Boolean(context),
      impact: request.impact ?? null,
      cost: request.cost ?? null,
      alternatives: request.alternatives ?? null,
      rollback: request.rollback ?? null,
      environment: request.environment ?? null,
      workspaceId: request.workspaceId ?? null,
      operationDetail: request.operationDetail ?? null,
      highImpact: context?.highImpact === true || approvalHighImpact(row.kind, request),
      canDecide: capability.canDecide,
      decisionBlockedReason: capability.reason,
    };
  };

  // ---- additive Mission Control / morning report decoration ---------------
  const v7ApprovalDisplay = (row, context) => {
    const request = context && typeof context.request === 'object' ? context.request : {};
    return {
      impact: request.impact ?? null,
      estimatedCost: request.cost ?? null,
      alternatives: request.alternatives ?? null,
      rollback: request.rollback ?? null,
      environment: request.environment ?? null,
      operationDetail: request.operationDetail ?? null,
      binding: context?.binding ?? null,
      highImpact: context?.highImpact === true || approvalHighImpact(row.kind, request),
    };
  };

  // V7 C1 follow-up: add the operator-facing approval context and the
  // authoritative `canDecide` capability to the w223 snapshot without editing
  // v7Orchestration/missionControl. Purely additive fields; if anything fails
  // the original snapshot is returned (and the UI offers no decision actions).
  const decorateV7MissionApprovals = (payload, authContext) => {
    try {
      const block = payload && payload.runtime && payload.runtime.approvals;
      if (!block || !Array.isArray(block.items)) return payload;
      const contexts = approvalContextMap();
      block.items = block.items.map((item) => {
        if (!item || typeof item.id !== 'string') return item;
        const row = repository.approvalMissionById(item.id);
        if (!row) return item;
        const context = contexts.get(item.id) ?? null;
        const capability = approvalCapability(row, context, authContext);
        const display = v7ApprovalDisplay(row, context);
        return {
          ...item,
          impact: display.impact,
          cost: display.estimatedCost,
          alternatives: display.alternatives,
          rollback: display.rollback,
          environment: display.environment,
          operationDetail: display.operationDetail,
          scheduleId: display.binding?.scheduleId ?? null,
          revision: display.binding?.revision ?? null,
          criterionHash: display.binding?.criterionHash ?? null,
          binding: display.binding,
          highImpact: display.highImpact,
          canDecide: capability.canDecide,
          decisionBlockedReason: capability.reason,
          contextRecorded: Boolean(context),
        };
      });
    } catch { /* additive decoration only: the v223 snapshot stays intact */ }
    return payload;
  };

  const decorateV7MorningDecisions = (report, authContext) => {
    try {
      const decisions = report && report.ownerDecisions;
      if (!decisions || !decisions.byUrgency || typeof decisions.byUrgency !== 'object') return report;
      const contexts = approvalContextMap();
      const decorate = (item) => {
        if (!item || typeof item.id !== 'string') return item;
        const row = repository.approvalMissionById(item.id);
        if (!row) return item;
        const context = contexts.get(item.id) ?? null;
        const capability = approvalCapability(row, context, authContext);
        const display = v7ApprovalDisplay(row, context);
        return {
          ...item,
          impact: display.impact,
          costDetail: display.estimatedCost,
          alternatives: display.alternatives,
          rollback: display.rollback,
          environment: display.environment,
          operationDetail: display.operationDetail,
          scheduleId: display.binding?.scheduleId ?? null,
          highImpact: display.highImpact,
          revision: display.binding?.revision ?? null,
          criterionHash: display.binding?.criterionHash ?? null,
          payloadHash: row.payload_hash,
          scope: row.scope,
          scopeId: row.scope_id,
          canDecide: capability.canDecide,
          decisionBlockedReason: capability.reason,
        };
      };
      for (const urgency of Object.keys(decisions.byUrgency)) {
        if (Array.isArray(decisions.byUrgency[urgency])) decisions.byUrgency[urgency] = decisions.byUrgency[urgency].map(decorate);
      }
    } catch { /* additive decoration only */ }
    return report;
  };

  // ---- actionable approval routes (use cases; transport stays in routes) ----
  const listApprovals = ({ status = null, authContext = null } = {}) => {
    const rows = approvals.list({ status });
    const contexts = approvalContextMap();
    const decorate = (row) => decorateApprovalRow(row, contexts.get(row.id) ?? null, authContext);
    if (!authContext) return { approvals: rows.map(decorate) };
    // w58 resolves each approval's scope/scope_id target on every call; keep
    // only the approvals whose target is readable by this principal.
    const allowed = new Set(accessibleApprovalIds(authContext));
    return { approvals: rows.filter((approval) => allowed.has(approval.id)).map(decorate) };
  };

  const requestApproval = ({ body, actorId } = {}) => {
    if (!body.kind || !body.scope || !body.scopeId) return { status: 400, body: { error: 'kind, scope and scopeId are required' } };
    const scopeName = String(body.scope).trim().toLowerCase();
    let binding = null;
    if (AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) {
      const target = resolveApprovalCriterionTarget(body.scopeId);
      if (!target.ok) return { status: target.status, body: { error: target.message, code: target.code } };
      if (body.goalId !== undefined && body.goalId !== target.goalId) {
        return { status: 409, body: { error: 'goalId does not match the exact goal that defines this criterion', code: 'approval/target-changed' } };
      }
      if (body.revision !== undefined && Number(body.revision) !== target.revision) {
        return { status: 409, body: { error: 'revision does not match the criterion current goal revision', code: 'approval/revision-mismatch' } };
      }
      if (body.criterionHash !== undefined && body.criterionHash !== target.criterionHash) {
        return { status: 409, body: { error: 'criterionHash does not match the current criterion definition', code: 'approval/criterion-mismatch' } };
      }
      const criterionId = typeof body.scopeId === 'string' ? body.scopeId.trim() : '';
      binding = approvalBindingFor(scopeName, criterionId);
      if (!binding) return { status: 409, body: { error: 'criterion binding could not be resolved', code: 'approval/unbound' } };
    }
    let ttlMs = body.ttlMs;
    if (ttlMs !== undefined) {
      ttlMs = Number(ttlMs);
      if (!Number.isFinite(ttlMs)) return { status: 400, body: { error: 'ttlMs must be a finite number', code: 'approval/invalid-request' } };
    }
    const r = approvals.request({ kind: body.kind, scope: body.scope, scopeId: body.scopeId, payload: body.payload, requestedBy: actorId, ttlMs });
    const row = repository.approvalSummaryById(r.id);
    recordApprovalContext({
      id: r.id, kind: row.kind, scope: row.scope, scopeId: row.scope_id,
      payloadHash: r.payloadHash, expiresAt: row.expires_at,
    }, body, binding);
    return {
      status: 201,
      body: {
        ...r, expiresAt: row.expires_at,
        ...(binding ? {
          goalId: binding.goalId, stepId: binding.criterionId, revision: binding.revision,
          criterionHash: binding.criterionHash, binding,
        } : {}),
      },
    };
  };

  const decideApproval = ({ id, body, actorId } = {}) => {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const decidedBy = actorId;
    const decision = APPROVAL_DECISION_ALIASES[String(input.decision ?? '').trim().toLowerCase()] ?? null;
    if (!decision) return { status: 400, body: { error: "decision must be 'approved' or 'rejected'", code: 'approval/invalid-decision' } };
    const reason = approvalText(input.reason ?? input.note ?? input.message, 2000);
    if (decision === 'request_changes' && !reason) {
      return { status: 400, body: { error: 'request_changes requires a non-empty reason', code: 'approval/reason-required' } };
    }
    const row = repository.approvalById(id);
    if (!row) return { status: 404, body: { error: `approval not found: ${id}`, code: 'approval/not-found' } };
    // w742 F2: only the requester (the schedule owner at request time) may
    // decide a schedule.run_now approval. Refuse BEFORE any status transition,
    // expiry marking, digest check or audit write, so a project approver who
    // is not the schedule owner cannot burn the approval.
    if (row.kind === 'schedule.run_now'
      && (typeof row.requested_by !== 'string' || row.requested_by !== actorId)) {
      return {
        status: 403,
        body: { error: 'only the schedule owner may decide a schedule run-now approval', code: 'approval/owner-only' },
      };
    }
    if (row.status !== 'pending') {
      return {
        status: row.status === 'expired' ? 400 : 409,
        body: { error: `approval ${id} is ${row.status} — decisions are final`, code: 'approval/already-decided' },
      };
    }
    if (row.expires_at && Date.parse(row.expires_at) <= now()) {
      repository.markApprovalExpired(id);
      approvalAudit('approval.expired', { id, reason: 'expired before decision' });
      return { status: 400, body: { error: `approval ${id} has expired`, code: 'approval/expired' } };
    }
    // a supplied digest must equal the payload sha256 the runtime persisted.
    if (input.digest !== undefined || input.payloadHash !== undefined) {
      const supplied = input.digest ?? input.payloadHash;
      if (typeof supplied !== 'string' || supplied !== row.payload_hash) {
        repository.markApprovalInvalidated(id);
        approvalAudit('approval.invalidated', { id, reason: 'decision digest mismatch', decidedBy });
        return { status: 409, body: { error: 'approval digest mismatch — approval invalidated', code: 'approval/digest-mismatch' } };
      }
    }
    const context = approvalContextMap().get(id) ?? null;
    const scopeName = String(row.scope ?? '').trim().toLowerCase();
    const invalidate = (code, message) => {
      repository.markApprovalInvalidated(id);
      approvalAudit('approval.invalidated', { id, reason: code, decidedBy });
      return { status: 409, body: { error: message, code } };
    };
    // The request-time context also pins the payload digest it was shown with.
    if (context && typeof context.digest === 'string' && context.digest !== row.payload_hash) {
      return invalidate('approval/digest-mismatch', 'the recorded request digest no longer matches the approval payload hash — approval invalidated');
    }
    if (AUTHZ_APPROVAL_STEP_SCOPES.has(scopeName)) {
      const drift = approvalStateDrift(row, context);
      if (drift) return invalidate(drift.code, drift.message);
      const binding = context.binding;
      for (const [field, expected, code] of [
        ['goalId', binding.goalId, 'approval/goal-mismatch'],
        ['revision', binding.revision, 'approval/revision-mismatch'],
        ['criterionHash', binding.criterionHash, 'approval/criterion-mismatch'],
      ]) {
        if (input[field] !== undefined && input[field] !== expected) {
          return invalidate(code, `${field} does not match the binding captured at request time — approval invalidated`);
        }
      }
      if (input.stepId !== undefined && String(input.stepId) !== String(row.scope_id)) {
        return invalidate('approval/criterion-mismatch', 'stepId does not match the exact criterion — approval invalidated');
      }
    }
    // A caller-named operation/task or expiry must match the requested row.
    for (const field of ['kind', 'operation', 'taskId', 'task']) {
      if (input[field] !== undefined && String(input[field]) !== String(row.kind)) {
        return invalidate('approval/operation-mismatch', `${field} does not match the approval operation — approval invalidated`);
      }
    }
    if (input.expiresAt !== undefined && String(input.expiresAt) !== String(row.expires_at)) {
      return invalidate('approval/expires-mismatch', 'expiresAt does not match the approval expiry — approval invalidated');
    }
    try {
      const serviceDecision = decision === 'request_changes' ? 'rejected' : decision;
      const result = approvals.decide(id, { decision: serviceDecision, decidedBy, payload: input.payload });
      if (decision === 'request_changes') {
        approvalAudit('approval.request_changes', { id, decidedBy, reason, digest: row.payload_hash });
        return { status: 200, body: { ...result, decision: 'request_changes', reason } };
      }
      if (reason) approvalAudit('approval.decision_note', { id, decidedBy, decision, reason });
      return { status: 200, body: { ...result, decision, ...(reason ? { reason } : {}) } };
    } catch (err) {
      const message = String(err?.message ?? 'approval decision failed');
      const final = message.includes('decisions are final');
      const tamper = message.includes('tamper');
      const expired = /expired/i.test(message);
      return {
        status: final ? 409 : 400,
        body: {
          error: message,
          code: tamper ? 'approval/payload-mismatch' : expired ? 'approval/expired'
            : final ? 'approval/already-decided' : 'approval/invalid',
        },
      };
    }
  };

  return {
    // pure helpers made inspectable for tests
    approvalText, approvalCostText, approvalRequestContext, approvalHighImpact,
    approvalAudit, approvalContextMap, resolveApprovalCriterionTarget,
    approvalTargetAuthz, approvalBindingFor, approvalStateDrift, approvalCapability,
    recordApprovalContext, decorateApprovalRow,
    decorateV7MissionApprovals, decorateV7MorningDecisions,
    listApprovals, requestApproval, decideApproval,
  };
}
