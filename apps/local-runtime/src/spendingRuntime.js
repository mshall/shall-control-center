// V7.1 P0-04 — durable runtime adapter around the pure SpendingAuthority.
//
// The pure authority (packages/shall-product/src/spendingAuthority.js) owns the
// hierarchy, atomic reservation, reconciliation, unknown quarantine and
// conflict rules.  This module owns only the runtime concerns the pure core
// deliberately leaves to its caller:
//
//   * ONE persisted state row (workforce_settings key v7.spending.state.v1,
//     no migration) written synchronously through the canonical SQLite store;
//   * a tamper-evident sha256 envelope around the authority state AND the
//     prompt-run -> reservation mapping (any edit without a matching digest is
//     rejected at load, fail closed);
//   * mapping a real prompt_runs attempt to a stable operation id
//     (`prompt:<runId>`) + attempt number + channel/category/scope so retries
//     are separately reserved/receipted while an interrupted/reclaimed attempt
//     reuses its one outstanding hold (never double-reserves);
//   * turning the Night Shift controller's session maxSpendMinor into a
//     hierarchy budget node (account -> workspace -> project -> team ->
//     provider -> task -> overnight_session) plus an unattended profile so the
//     owner-confirmed session cap narrows the shared parent chain and cannot be
//     widened by it, and so NS prompts share the same authority as normal
//     prompts (one reservation per attempt, never a second authority hold);
//   * owner-facing read/configuration methods used by the /api/v1/v7/spending/*
//     routes.
//
// Hard limits: single-process single-writer (SQLite connection in one Node
// process, synchronous reserve + persist in one JS turn); no cross-process
// lock; no provider/network call; no provider pricing source (the caller's
// server-side estimator seam supplies a bounded estimate, otherwise dispatch is
// denied fail-closed for the opt-in unified path).

import { createHash, randomUUID } from 'node:crypto';
import {
  SpendingAuthority,
  SpendingAuthorityError,
  createSpendingAuthority,
  budgetStableStringify,
  SPENDING_SCOPE_KEYS,
  SPENDING_CATEGORIES,
  SPENDING_PRICING_MODES,
} from '../../../packages/shall-product/src/spendingAuthority.js';
import { promptRunIsLocalFree, stripV7IdentityFields } from './v7Runtime.js';

export const V7_SPENDING_STATE_KEY = 'v7.spending.state.v1';
export const V7_SPENDING_STATE_SCHEMA = 'shall.v7Spending.state.v1';
export const V7_SPENDING_STATE_VERSION = 1;
export const V7_SPENDING_PAYLOAD_SCHEMA = 'shall.v7Spending.payload.v1';
export const V7_SPENDING_STATUS_SCHEMA = 'shall.v7Spending.status.v1';
export const V7_SPENDING_PROMPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const V7_SPENDING_PROMPT_NOTE_PREFIX = 'v7:prompt:';
export const V7_SPENDING_NIGHT_SHIFT_PROFILE_PREFIX = 'nightshift:';
// Structural hierarchy levels used for overnight_session budget nodes.  The
// pure hierarchy is strict (account -> workspace -> project -> team -> provider
// -> task -> overnight_session) so a session-scoped cap needs concrete values
// for the intermediate structural levels.  These sentinels are stable because
// the prompt scope uses the same values for every Night Shift prompt.
export const V7_SPENDING_NIGHT_SHIFT = Object.freeze({
  teamId: 'night-shift',
  providerId: 'night-shift',
  taskId: 'night-shift-session',
});
export const V7_SPENDING_PROMPT_OPERATION_PREFIX = 'prompt:';

// ---- legacy /api/v1/v7/budget/* compatibility (single authority) -----------
// The legacy BudgetLedger speaks a flat scope type + scope id.  The unified
// SpendingAuthority speaks a strict account -> workspace -> project -> team ->
// provider -> task -> overnight_session path whose effective cap is the
// minimum of every configured ancestor.  Only the first three legacy scope
// types have a deterministic hierarchy parent; the deeper flat scopes cannot
// be placed in the strict hierarchy without inventing parents and are refused
// with an actionable code (never silently stored in the legacy ledger).
export const V7_LEGACY_BUDGET_SCOPES = Object.freeze([
  'account', 'workspace', 'project', 'team', 'provider', 'task', 'overnight_session',
]);
export const V7_LEGACY_BUDGET_SCOPE_KEYS = Object.freeze({
  account: 'accountId',
  workspace: 'workspaceId',
  project: 'projectId',
  team: 'teamId',
  provider: 'providerId',
  task: 'taskId',
  overnight_session: 'overnightSessionId',
});
const V7_LEGACY_BUDGET_METRIC_FIELDS = Object.freeze([
  'dailyMinor', 'monthlyMinor', 'dailyTokens', 'monthlyTokens', 'dailyTimeMs', 'monthlyTimeMs',
]);
const V7_LEGACY_BUDGET_LIMIT_FIELDS = new Set([
  'id', 'scope', 'scopeId', 'currency', 'resetTimezone', 'softWarnRatio', 'label', 'maxChargeMinor',
  ...V7_LEGACY_BUDGET_METRIC_FIELDS,
  'reservedHeadroomMinor', 'reservedHeadroomTokens', 'reservedHeadroomTimeMs',
]);

export class SpendingRuntimeError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'SpendingRuntimeError';
    this.code = code;
    this.status = status;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

function iso(ms) {
  return new Date(ms).toISOString();
}

function toClockMs(value) {
  const raw = value instanceof Date ? value.getTime() : value;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new Error('spending clock must return a non-negative epoch-millisecond value');
  }
  return Math.floor(raw);
}

function parseJsonRecord(raw) {
  try {
    const parsed = JSON.parse(raw ?? '{}');
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const ESTIMATE_FIELDS = new Set([
  'pricing', 'estimatedMaxMinor', 'ceilingMinor', 'estimatedMaxTokens', 'estimatedMaxTimeMs',
  'category', 'usesPaidApi', 'unattended', 'profileId', 'billingPermissionId', 'ttlMs',
  'source', 'scope', 'subscriptionId', 'fallback', 'currency',
]);

/**
 * Validate and copy a trusted server-side cost estimate. Unknown fields are
 * dropped (never forwarded to the authority); a malformed estimate is an error
 * ("no bounded estimate"), never coerced to zero. The legacy v7 estimator
 * contract (pricing fixed|variable|unknown, scope, ...) is accepted; `unknown`
 * normalises to the authority's `unpriced` mode, and the optional
 * subscriptionId/fallback/currency fields are honoured for the unified path.
 */
export function normalizeSpendingPromptEstimate(raw) {
  if (!isRecord(raw)) return { estimate: null, source: null, error: 'estimate must be an object' };
  const out = {};
  for (const key of ESTIMATE_FIELDS) {
    if (key === 'scope' || key === 'source' || key === 'fallback' || key === 'currency') continue;
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  if (out.pricing === 'unknown') out.pricing = 'unpriced';
  if (!SPENDING_PRICING_MODES.includes(out.pricing)) {
    return { estimate: null, source: null, error: 'estimate.pricing must be fixed, variable, unpriced or unknown' };
  }
  if (out.category !== undefined && !SPENDING_CATEGORIES.includes(out.category)) {
    return { estimate: null, source: null, error: 'estimate.category is not a spending category' };
  }
  if (isRecord(raw.scope)) {
    const scope = {};
    for (const key of SPENDING_SCOPE_KEYS) {
      if (typeof raw.scope[key] === 'string' && raw.scope[key].trim()) scope[key] = raw.scope[key].trim();
    }
    if (Object.keys(scope).length) out.scope = scope;
  }
  if (raw.fallback !== undefined && raw.fallback !== null) {
    if (!isRecord(raw.fallback) || typeof raw.fallback.allowPaid !== 'boolean') {
      return { estimate: null, source: null, error: 'estimate.fallback must be an object with boolean allowPaid' };
    }
    out.fallback = { allowPaid: raw.fallback.allowPaid };
  }
  if (typeof raw.currency === 'string' && raw.currency.trim()) out.currency = raw.currency.trim().toUpperCase();
  const source = typeof raw.source === 'string' && raw.source ? raw.source.slice(0, 120) : 'external-estimator';
  return { estimate: out, source, error: null };
}

function estimateSummary(estimate) {
  if (!estimate) return null;
  return {
    pricing: estimate.pricing,
    estimatedMaxMinor: estimate.estimatedMaxMinor === undefined ? null : estimate.estimatedMaxMinor,
    ceilingMinor: estimate.ceilingMinor === undefined ? null : estimate.ceilingMinor,
    tokens: estimate.estimatedMaxTokens === undefined ? null : estimate.estimatedMaxTokens,
    timeMs: estimate.estimatedMaxTimeMs === undefined ? null : estimate.estimatedMaxTimeMs,
    usesPaidApi: estimate.usesPaidApi === true,
    ...(typeof estimate.profileId === 'string' ? { profileId: estimate.profileId } : {}),
    ...(typeof estimate.subscriptionId === 'string' ? { subscriptionId: estimate.subscriptionId } : {}),
  };
}

/** A contiguous hierarchy prefix or an error (never a silently gapped scope). */
function contiguousScope(candidate) {
  const out = {};
  let ended = false;
  for (const key of SPENDING_SCOPE_KEYS) {
    const value = candidate[key];
    if (value === undefined || value === null) {
      ended = true;
      continue;
    }
    if (ended) {
      return { error: `scope must be a contiguous account -> workspace -> project -> team -> provider -> task -> overnight_session prefix (missing an identifier before ${key})` };
    }
    if (typeof value !== 'string' || !value.trim()) return { error: `scope.${key} must be a non-empty string` };
    out[key] = value.trim();
  }
  if (!out.accountId) return { error: 'scope must start at accountId' };
  return { scope: out };
}

function normalizeActualUsage(raw) {
  if (!isRecord(raw)) return null;
  const kind = raw.kind === undefined ? 'measured' : raw.kind;
  if (!['measured', 'estimated', 'included', 'unpriced'].includes(kind)) return null;
  const tokens = raw.tokens === undefined ? undefined : raw.tokens;
  const timeMs = raw.timeMs === undefined ? undefined : raw.timeMs;
  for (const value of [tokens, timeMs]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) return null;
  }
  const out = { kind };
  if (tokens !== undefined) out.tokens = tokens;
  if (timeMs !== undefined) out.timeMs = timeMs;
  if (kind === 'unpriced') {
    if (raw.amountMinor !== undefined && raw.amountMinor !== null) return null;
    return out;
  }
  if (kind === 'included') {
    if (raw.amountMinor !== undefined && raw.amountMinor !== null && raw.amountMinor !== 0) return null;
    out.amountMinor = 0;
    if (raw.includedValueMinor !== undefined) {
      if (!Number.isSafeInteger(raw.includedValueMinor) || raw.includedValueMinor < 0) return null;
      out.includedValueMinor = raw.includedValueMinor;
    }
    return out;
  }
  if (!Number.isSafeInteger(raw.amountMinor) || raw.amountMinor < 0) return null;
  out.amountMinor = raw.amountMinor;
  return out;
}

export function createSpendingRuntime({
  db,
  now = () => Date.now(),
  ownerUserId = null,
  currency = 'USD',
  timezone = 'UTC',
  reservationTtlMs,
  softWarnRatio,
  estimator = null,
  actual = null,
  enabled = false,
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new SpendingRuntimeError('v7/spending-invalid-db', 'createSpendingRuntime requires the canonical SQLite store', 500);
  }
  const clock = () => toClockMs(typeof now === 'function' ? now() : now);
  const costEstimator = typeof estimator === 'function' ? estimator : null;
  const costActual = typeof actual === 'function' ? actual : null;
  const enforcementEnabled = enabled === true;

  // ---- load the tamper-evident persisted state -----------------------------
  let stateError = null;
  let authority = null;
  let promptReservations = {};
  let promptHistory = [];
  let nightShiftSessions = {};
  let executionReservations = {};

  const readStateRow = () => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY) ?? null;

  const stateDigest = (payload) => sha256Hex(budgetStableStringify(payload));

  function freshAuthority() {
    return createSpendingAuthority({
      clock,
      currency,
      timezone,
      ...(reservationTtlMs !== undefined ? { reservationTtlMs } : {}),
      ...(softWarnRatio !== undefined ? { softWarnRatio } : {}),
    });
  }

  function loadPersistedState() {
    let row = null;
    try { row = readStateRow(); } catch (error) {
      stateError = `persisted spending state is unreadable: ${error?.message ?? error}`;
      return;
    }
    if (!row) {
      authority = freshAuthority();
      return;
    }
    try {
      const envelope = JSON.parse(row.value_json);
      if (!isRecord(envelope) || envelope.schema !== V7_SPENDING_STATE_SCHEMA || envelope.version !== V7_SPENDING_STATE_VERSION) {
        stateError = 'persisted spending state has an unexpected schema';
        return;
      }
      const payload = envelope.payload;
      if (!isRecord(payload) || typeof payload.authority !== 'string') {
        stateError = 'persisted spending state is missing its authority payload';
        return;
      }
      const digest = envelope.digest;
      if (!isRecord(digest) || digest.algorithm !== 'sha256' || typeof digest.hex !== 'string') {
        stateError = 'persisted spending state has no integrity digest';
        return;
      }
      if (stateDigest(payload) !== digest.hex) {
        stateError = 'persisted spending state failed its sha256 integrity check';
        return;
      }
      const restored = SpendingAuthority.restore(payload.authority, { clock });
      if (!isRecord(payload.prompts) || !isRecord(payload.nightShiftSessions)) {
        stateError = 'persisted spending state payload is malformed';
        return;
      }
      const ledgerReservations = new Set(
        (restored.exportState().ledger?.reservations ?? []).map((entry) => entry.id),
      );
      for (const [runId, record] of Object.entries(payload.prompts)) {
        if (!isRecord(record) || record.runId !== runId || typeof record.reservationId !== 'string'
          || typeof record.operationId !== 'string' || !Number.isSafeInteger(record.attempt)
          || typeof record.status !== 'string') {
          stateError = `persisted prompt reservation mapping "${runId}" is malformed`;
          return;
        }
        if (!ledgerReservations.has(record.reservationId)) {
          stateError = `persisted prompt reservation mapping "${runId}" references an unknown reservation`;
          return;
        }
      }
      if (payload.promptHistory !== undefined && !Array.isArray(payload.promptHistory)) {
        stateError = 'persisted spending state prompt history is malformed';
        return;
      }
      const persistedExecutions = payload.executionReservations === undefined ? {} : payload.executionReservations;
      if (!isRecord(persistedExecutions)) {
        stateError = 'persisted spending state execution reservations are malformed';
        return;
      }
      for (const [executionId, record] of Object.entries(persistedExecutions)) {
        if (!isRecord(record) || record.executionId !== executionId || typeof record.reservationId !== 'string'
          || typeof record.operationId !== 'string' || typeof record.status !== 'string') {
          stateError = `persisted execution reservation mapping "${executionId}" is malformed`;
          return;
        }
        if (!ledgerReservations.has(record.reservationId)) {
          stateError = `persisted execution reservation mapping "${executionId}" references an unknown reservation`;
          return;
        }
      }
      authority = restored;
      promptReservations = { ...payload.prompts };
      promptHistory = Array.isArray(payload.promptHistory) ? payload.promptHistory : [];
      nightShiftSessions = { ...payload.nightShiftSessions };
      executionReservations = { ...persistedExecutions };
    } catch (error) {
      authority = null;
      stateError = `persisted spending state is unreadable: ${error?.message ?? error}`;
    }
  }

  loadPersistedState();

  function assertHealthy() {
    if (stateError) throw new SpendingRuntimeError('v7/spending-state-unreadable', stateError, 503);
    if (!authority) throw new SpendingRuntimeError('v7/spending-state-unreadable', 'the spending authority is unavailable', 503);
  }

  function persist() {
    if (stateError) return;
    const payload = {
      schema: V7_SPENDING_PAYLOAD_SCHEMA,
      authority: authority.serialize(),
      prompts: promptReservations,
      promptHistory,
      nightShiftSessions,
      executionReservations,
    };
    const envelope = {
      schema: V7_SPENDING_STATE_SCHEMA,
      version: V7_SPENDING_STATE_VERSION,
      savedAt: iso(clock()),
      digest: { algorithm: 'sha256', hex: stateDigest(payload) },
      payload,
    };
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_SPENDING_STATE_KEY, JSON.stringify(envelope), envelope.savedAt);
  }

  // ---- content-free unified spending audit ---------------------------------
  // One audit surface for unified admission blocks, reservations, settlements
  // and releases. Only identifiers/codes/amounts are stored: never prompt or
  // work-item text. Audit write failures never change a spending decision.
  function auditSpending(action, payload) {
    try {
      db.prepare('INSERT INTO audit_events (id, ts, project_id, work_item_id, action, payload_json) VALUES (?,?,?,?,?,?)')
        .run(`ae_sp_${randomUUID().slice(0, 12)}`, iso(clock()), payload.projectId ?? null, payload.workItemId ?? null,
          action, JSON.stringify({ ...payload, at: clock() }));
    } catch { /* the spending decision stands even when the audit write fails */ }
  }

  function recordAdmissionBlock(info = {}) {
    auditSpending('v7.admission_blocked', {
      kind: 'spending',
      code: typeof info.code === 'string' ? info.code : 'spending_blocked',
      reason: typeof info.reason === 'string' ? info.reason.slice(0, 400) : null,
      runId: info.runId ?? null,
      executionId: info.executionId ?? null,
      workItemId: info.workItemId ?? null,
      projectId: info.projectId ?? null,
      reservationId: info.reservationId ?? null,
      amountMinor: info.amountMinor ?? null,
      metric: info.metric ?? null,
    });
  }

  function auditReserved(info = {}) {
    auditSpending('v7.spending.reserved', {
      kind: 'spending',
      code: 'reserved',
      runId: info.runId ?? null,
      executionId: info.executionId ?? null,
      workItemId: info.workItemId ?? null,
      projectId: info.projectId ?? null,
      reservationId: info.reservationId ?? null,
      amountMinor: info.amountMinor ?? null,
      category: info.category ?? null,
      channel: info.channel ?? null,
      source: info.source ?? null,
    });
  }

  function auditSettled(info = {}) {
    auditSpending('v7.spending.settled', {
      kind: 'spending',
      code: info.code ?? 'settled',
      runId: info.runId ?? null,
      executionId: info.executionId ?? null,
      workItemId: info.workItemId ?? null,
      projectId: info.projectId ?? null,
      reservationId: info.reservationId ?? null,
      receiptId: info.receiptId ?? null,
      usageId: info.usageId ?? null,
      amountMinor: info.amountMinor ?? null,
      source: info.source ?? null,
    });
  }

  function auditReleased(info = {}) {
    auditSpending('v7.spending.released', {
      kind: 'spending',
      code: info.code ?? 'released',
      runId: info.runId ?? null,
      executionId: info.executionId ?? null,
      workItemId: info.workItemId ?? null,
      projectId: info.projectId ?? null,
      reservationId: info.reservationId ?? null,
      amountMinor: info.amountMinor ?? 0,
      reservedAmountMinor: info.reservedAmountMinor ?? null,
      reason: typeof info.reason === 'string' ? info.reason.slice(0, 400) : null,
    });
  }

  function ledgerReservations() {
    try {
      return authority.exportState().ledger?.reservations ?? [];
    } catch {
      return [];
    }
  }

  function ledgerReservationById(id) {
    if (typeof id !== 'string' || !id) return null;
    return ledgerReservations().find((entry) => entry.id === id) ?? null;
  }

  function syncPromptRecordFromLedger(record, reservation) {
    if (!record || !isRecord(record)) return;
    if (!reservation) {
      record.status = 'missing';
      record.finalizedAt = record.finalizedAt ?? clock();
      return;
    }
    if (reservation.status !== record.status) {
      record.status = reservation.status;
      if (reservation.status !== 'reserved') record.finalizedAt = record.finalizedAt ?? clock();
    }
  }

  function syncExecutionRecordFromLedger(record, reservation) {
    if (!record || !isRecord(record)) return;
    if (!reservation) {
      record.status = 'missing';
      record.finalizedAt = record.finalizedAt ?? clock();
      return;
    }
    if (reservation.status !== record.status) {
      record.status = reservation.status;
      if (reservation.status !== 'reserved') record.finalizedAt = record.finalizedAt ?? clock();
    }
  }

  function promptProjectIdFor(runId) {
    try { return db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(runId)?.project_id ?? null; } catch { return null; }
  }

  // ---- prompt estimate / scope / request -----------------------------------

  function resolvePromptEstimate(run, nsLink) {
    if (costEstimator) {
      try {
        const raw = costEstimator(run, { now: clock(), db, ownerUserId });
        if (raw && typeof raw.then === 'function') {
          return { estimate: null, source: 'external-estimator', error: 'cost estimator must be synchronous' };
        }
        if (raw !== null && raw !== undefined) {
          const normalized = normalizeSpendingPromptEstimate(raw);
          if (normalized.error) return { estimate: null, source: null, error: normalized.error };
          return { estimate: normalized.estimate, source: normalized.source, error: null };
        }
      } catch (error) {
        return { estimate: null, source: 'external-estimator', error: `cost estimator failed: ${error?.message ?? error}` };
      }
    }
    // The Night Shift controller already holds an owner-confirmed bounded
    // estimate for the task.  It is the trusted estimate for a linked prompt
    // when no server-side estimator overrides it.
    if (nsLink && Number.isSafeInteger(nsLink.estimatedMaxMinor) && nsLink.estimatedMaxMinor >= 0) {
      return {
        estimate: {
          pricing: 'fixed',
          estimatedMaxMinor: nsLink.estimatedMaxMinor,
          ...(typeof nsLink.category === 'string' && SPENDING_CATEGORIES.includes(nsLink.category)
            ? { category: nsLink.category } : {}),
          ...(typeof nsLink.currency === 'string' && nsLink.currency ? { currency: nsLink.currency } : {}),
        },
        source: 'night-shift:task-estimate',
        error: null,
      };
    }
    if (promptRunIsLocalFree(db, run)) {
      return {
        estimate: { pricing: 'fixed', estimatedMaxMinor: 0, category: 'prompt', usesPaidApi: false },
        source: 'default:local-free',
        error: null,
      };
    }
    return { estimate: null, source: 'default:unpriced', error: null };
  }

  function nightShiftLinkForRun(run, project) {
    const meta = parseJsonRecord(run.metadata_json);
    const link = isRecord(meta.nightShift) ? meta.nightShift : null;
    if (!link) return null;
    if (link.projectId !== run.project_id) return null;
    if (link.workspaceId !== project.workspace_id) return null;
    if (typeof link.sessionId !== 'string' || !link.sessionId) return null;
    return link;
  }

  function buildScope(run, project, estimate, nsLink) {
    const candidate = {
      accountId: ownerUserId,
      workspaceId: project.workspace_id,
      projectId: run.project_id,
    };
    if (nsLink) {
      candidate.teamId = V7_SPENDING_NIGHT_SHIFT.teamId;
      candidate.providerId = V7_SPENDING_NIGHT_SHIFT.providerId;
      candidate.taskId = V7_SPENDING_NIGHT_SHIFT.taskId;
      candidate.overnightSessionId = nsLink.sessionId;
    }
    if (isRecord(estimate?.scope)) {
      for (const key of SPENDING_SCOPE_KEYS) {
        if (typeof estimate.scope[key] === 'string' && estimate.scope[key]) candidate[key] = estimate.scope[key];
      }
    }
    return contiguousScope(candidate);
  }

  function promptAttemptOf(run) {
    return Number.isSafeInteger(run?.attempts) && run.attempts > 0 ? run.attempts : 1;
  }

  function promptCategoryOf(estimate, nsLink, attempt) {
    let category = typeof estimate?.category === 'string' ? estimate.category : null;
    const isRetry = attempt > 1 || (nsLink && Number(nsLink.attempt) > 1);
    if (!category) category = isRetry ? 'retry' : 'prompt';
    else if (isRetry && category === 'prompt') category = 'retry';
    return category;
  }

  function buildPromptRequest(run, project, estimate, source) {
    const attempt = promptAttemptOf(run);
    const nsLink = nightShiftLinkForRun(run, project);
    const scope = buildScope(run, project, estimate, nsLink);
    if (scope.error) return { error: { code: 'spending_scope_invalid', reason: scope.error } };
    const channel = nsLink ? 'night_shift' : (attempt > 1 ? 'retry' : 'scheduler');
    const category = promptCategoryOf(estimate, nsLink, attempt);
    const operationId = `${V7_SPENDING_PROMPT_OPERATION_PREFIX}${run.id}`;
    const request = {
      scope: scope.scope,
      call: { operationId, attempt, channel, idempotencyKey: `${operationId}#attempt:${attempt}` },
      category,
      pricing: estimate.pricing,
      estimatedMaxTokens: estimate.estimatedMaxTokens === undefined ? 0 : estimate.estimatedMaxTokens,
      estimatedMaxTimeMs: estimate.estimatedMaxTimeMs === undefined ? 0 : estimate.estimatedMaxTimeMs,
      unattended: estimate.unattended === true || Boolean(nsLink),
      usesPaidApi: estimate.usesPaidApi === true,
      ttlMs: Number.isSafeInteger(estimate.ttlMs) && estimate.ttlMs > 0
        ? estimate.ttlMs
        : Math.max(authority.reservationTtlMs, V7_SPENDING_PROMPT_TTL_MS),
      note: `${V7_SPENDING_PROMPT_NOTE_PREFIX}${run.id}`.slice(0, 500),
    };
    if (estimate.estimatedMaxMinor !== undefined) request.estimatedMaxMinor = estimate.estimatedMaxMinor;
    if (estimate.ceilingMinor !== undefined) request.ceilingMinor = estimate.ceilingMinor;
    if (estimate.billingPermissionId !== undefined) request.billingPermissionId = estimate.billingPermissionId;
    if (estimate.subscriptionId !== undefined) request.subscriptionId = estimate.subscriptionId;
    if (estimate.fallback !== undefined) request.fallback = { allowPaid: estimate.fallback.allowPaid === true };
    if (estimate.currency !== undefined) request.currency = estimate.currency;
    if (nsLink) {
      request.profileId = typeof estimate.profileId === 'string' && estimate.profileId
        ? estimate.profileId
        : `${V7_SPENDING_NIGHT_SHIFT_PROFILE_PREFIX}${nsLink.sessionId}`;
    }
    if (typeof estimate.profileId === 'string' && estimate.profileId) request.profileId = estimate.profileId;
    return { request, attempt, nsLink, channel, category, operationId, source };
  }

  function summarizeDecision(decision) {
    return {
      allowed: decision.allowed === true,
      code: decision.code ?? null,
      reason: typeof decision.reason === 'string' ? decision.reason : '',
      reservationId: decision.reservationId ?? null,
      ...(decision.duplicate === true ? { idempotent: true, duplicate: true } : {}),
      ...(decision.shouldDispatch === false ? { shouldDispatch: false } : {}),
      ...(decision.billing ? { billing: decision.billing } : {}),
      ...(decision.category ? { category: decision.category } : {}),
      ...(decision.channel ? { channel: decision.channel } : {}),
      ...(decision.attempt !== undefined ? { attempt: decision.attempt } : {}),
      ...(decision.requiresCeiling === true ? { requiresCeiling: true } : {}),
      ...(decision.requiresExplicitPaidFallback === true ? { requiresExplicitPaidFallback: true } : {}),
      ...(decision.requiresExplicitPaidConsent === true ? { requiresExplicitPaidConsent: true } : {}),
      ...(Array.isArray(decision.unknownUsageIds) && decision.unknownUsageIds.length
        ? { unknownUsageIds: decision.unknownUsageIds.slice(0, 20) } : {}),
      ...(decision.blockedBy ? { blockedBy: decision.blockedBy } : {}),
      ...(Array.isArray(decision.failedChecks) && decision.failedChecks.length
        ? { failedChecks: decision.failedChecks.slice(0, 10) } : {}),
      ...(Array.isArray(decision.warnings) && decision.warnings.length
        ? { warnings: decision.warnings.slice(0, 10) } : {}),
    };
  }

  function loadPromptContext(runArg) {
    const runId = typeof runArg === 'string' ? runArg : runArg?.id;
    if (typeof runId !== 'string' || !runId) {
      return { error: { allowed: false, code: 'spending_prompt_invalid', reason: 'a prompt run id is required' } };
    }
    let run = null;
    try { run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { run = null; }
    if (!run) {
      return { error: { allowed: false, code: 'spending_prompt_missing', reason: `prompt run "${runId}" does not exist` } };
    }
    let project = null;
    try { project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(run.project_id) ?? null; } catch { project = null; }
    if (!project || typeof project.workspace_id !== 'string' || !project.workspace_id) {
      return { error: { allowed: false, code: 'spending_scope_unavailable', reason: `prompt project "${run.project_id}" has no resolvable workspace` } };
    }
    if (typeof ownerUserId !== 'string' || !ownerUserId) {
      return { error: { allowed: false, code: 'spending_scope_unavailable', reason: 'the instance owner account id is unavailable' } };
    }
    const nsLink = nightShiftLinkForRun(run, project);
    const resolved = resolvePromptEstimate(run, nsLink);
    if (resolved.error) {
      return { error: { allowed: false, code: 'budget_estimate_invalid', reason: `no bounded cost estimate: ${resolved.error}` } };
    }
    if (!resolved.estimate) {
      return {
        error: {
          allowed: false,
          code: 'unpriced_charge_blocked',
          reason: 'no bounded cost estimate exists for this prompt; unpriced usage is never treated as zero (supply a bounded estimate/ceiling)',
          requiresCeiling: true,
        },
      };
    }
    const built = buildPromptRequest(run, project, resolved.estimate, resolved.source);
    if (built.error) return { error: { allowed: false, ...built.error } };
    return { run, project, nsLink, resolved, ...built };
  }

  // ---- atomic reservation before prompt dispatch ---------------------------

  function reservePromptDispatch(runArg) {
    if (!enforcementEnabled) {
      return { allowed: true, skipped: true, code: 'unified_spending_disabled', reason: 'unified spending enforcement is opt-in and disabled' };
    }
    assertHealthy();
    const context = loadPromptContext(runArg);
    if (context.error) {
      const runId = typeof runArg === 'string' ? runArg : runArg?.id ?? null;
      let projectId = null;
      try { projectId = db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(runId)?.project_id ?? null; } catch { projectId = null; }
      recordAdmissionBlock({ code: context.error.code ?? 'spending_blocked', reason: context.error.reason ?? null, runId, projectId, amountMinor: null });
      return context.error;
    }
    const { run } = context;
    const requestedMinor = context.request.pricing === 'fixed' ? context.request.estimatedMaxMinor : context.request.ceilingMinor;
    const denyAudit = (gate, reservationId = null) => recordAdmissionBlock({
      code: gate?.code ?? 'spending_blocked',
      reason: gate?.reason ?? gate?.message ?? null,
      runId: run.id, projectId: run.project_id,
      reservationId: reservationId ?? gate?.reservationId ?? null,
      amountMinor: gate?.blockedBy?.requested ?? requestedMinor ?? null,
      metric: gate?.blockedBy?.metric ?? null,
    });

    // One outstanding hold per prompt run: a re-claim after lease recovery or
    // graceful shutdown reuses the same reservation instead of reserving a
    // second time. A genuine retry (previous attempt settled/released) gets a
    // new attempt identity and its own reservation.
    const existing = promptReservations[run.id];
    if (isRecord(existing) && typeof existing.reservationId === 'string') {
      const reservation = ledgerReservationById(existing.reservationId);
      if (reservation && reservation.status === 'reserved') {
        return {
          allowed: true,
          reused: true,
          idempotent: true,
          code: 'already_reserved',
          reason: 'an outstanding spending reservation already exists for this prompt run; reusing it',
          reservationId: existing.reservationId,
          attempt: existing.attempt,
          category: existing.category ?? null,
          channel: existing.channel ?? null,
          scope: clone(existing.scope),
          pricing: existing.pricing ?? null,
          billing: existing.billing ?? null,
        };
      }
      if (reservation) {
        syncPromptRecordFromLedger(existing, reservation);
      } else {
        delete promptReservations[run.id];
      }
      persist();
    }

    let decision;
    try {
      decision = authority.reserve(context.request);
    } catch (error) {
      const gate = {
        allowed: false,
        code: error?.code ?? 'spending_gate_error',
        reason: error?.message ?? String(error),
        ...(error?.details?.unknownUsageIds ? { unknownUsageIds: error.details.unknownUsageIds } : {}),
      };
      denyAudit(gate);
      return gate;
    }
    if (decision.allowed !== true) {
      const gate = summarizeDecision(decision);
      denyAudit(gate);
      return gate;
    }

    const reservation = decision.reservation ?? ledgerReservationById(decision.reservationId);
    if (decision.duplicate === true && (!reservation || reservation.status !== 'reserved')) {
      const gate = {
        allowed: false,
        code: 'spending_already_settled',
        reason: 'this prompt attempt was already settled; refusing a second dispatch on the same attempt identity',
        reservationId: decision.reservationId ?? null,
      };
      denyAudit(gate, decision.reservationId ?? null);
      return gate;
    }

    const record = {
      runId: run.id,
      operationId: context.operationId,
      attempt: context.attempt,
      promptAttempt: run.attempts ?? null,
      channel: context.channel,
      category: context.category,
      reservationId: decision.reservationId,
      scope: clone(context.request.scope),
      pricing: context.request.pricing,
      billing: decision.billing ?? null,
      usesPaidApi: context.request.usesPaidApi === true,
      source: context.source ?? null,
      estimate: estimateSummary(context.resolved.estimate),
      reserved: reservation?.reserved ?? null,
      createdAt: clock(),
      status: 'reserved',
      nightShiftSessionId: context.nsLink ? context.nsLink.sessionId : null,
    };
    if (isRecord(promptReservations[run.id])) promptHistory.push(clone(promptReservations[run.id]));
    promptReservations[run.id] = record;
    try {
      persist();
    } catch (error) {
      delete promptReservations[run.id];
      try {
        authority.releaseReservation(decision.reservationId, { reason: 'v7 spending state could not be persisted', at: clock() });
      } catch { /* best effort rollback of the in-memory hold */ }
      const gate = {
        allowed: false,
        code: 'spending_state_persist_failed',
        reason: error?.message ?? String(error),
        reservationId: null,
      };
      denyAudit(gate);
      return gate;
    }
    auditReserved({
      runId: run.id, projectId: run.project_id, reservationId: decision.reservationId,
      amountMinor: reservation?.reserved?.amountMinor ?? null, category: context.category,
      channel: context.channel, source: context.source ?? null,
    });

    return {
      allowed: true,
      code: 'reserved',
      reason: decision.reason ?? 'reserved the prompt maximum before dispatch',
      reservationId: decision.reservationId,
      attempt: context.attempt,
      category: context.category,
      channel: context.channel,
      scope: clone(context.request.scope),
      pricing: context.request.pricing,
      billing: decision.billing ?? null,
      reserved: reservation?.reserved ?? null,
      ...(context.nsLink ? { nightShiftSessionId: context.nsLink.sessionId } : {}),
      ...(Array.isArray(decision.warnings) && decision.warnings.length ? { warnings: decision.warnings.slice(0, 10) } : {}),
    };
  }

  /** Pure preflight for promotion: never holds money or mutates state. */
  function preflightPromptDispatch(runArg) {
    if (!enforcementEnabled) return { allowed: true, skipped: true, code: 'unified_spending_disabled' };
    assertHealthy();
    const context = loadPromptContext(runArg);
    if (context.error) return context.error;
    try {
      const decision = authority.check(context.request);
      const summary = summarizeDecision(decision);
      return { ...summary, preflight: true };
    } catch (error) {
      return { allowed: false, code: error?.code ?? 'spending_gate_error', reason: error?.message ?? String(error) };
    }
  }

  // ---- settle / release -----------------------------------------------------

  function releasePromptDispatch(runId, { reason = 'v7 prompt released before dispatch' } = {}) {
    if (!enforcementEnabled) return { ok: true, skipped: true };
    assertHealthy();
    const record = promptReservations[runId];
    if (!isRecord(record) || typeof record.reservationId !== 'string') {
      return { ok: true, skipped: true, reason: 'no reservation recorded for this prompt' };
    }
    const reservation = ledgerReservationById(record.reservationId);
    if (!reservation) {
      syncPromptRecordFromLedger(record, null);
      persist();
      return { ok: true, missing: true };
    }
    if (reservation.status !== 'reserved') {
      syncPromptRecordFromLedger(record, reservation);
      persist();
      return { ok: true, alreadyFinalized: true, status: reservation.status };
    }
    try {
      authority.releaseReservation(record.reservationId, {
        reason: String(reason).slice(0, 450),
        at: clock(),
      });
      record.status = 'released';
      record.finalizedAt = clock();
      record.outcome = 'released';
      record.releaseReason = String(reason).slice(0, 450);
      persist();
      auditReleased({
        runId, projectId: promptProjectIdFor(runId), reservationId: record.reservationId,
        amountMinor: 0, reservedAmountMinor: reservation.reserved?.amountMinor ?? null, reason,
      });
      return { ok: true, released: true, reservationId: record.reservationId };
    } catch (error) {
      const after = ledgerReservationById(record.reservationId);
      if (after && after.status !== 'reserved') {
        syncPromptRecordFromLedger(record, after);
        persist();
        return { ok: true, alreadyFinalized: true, status: after.status };
      }
      return { ok: false, code: error?.code ?? 'spending_release_failed', reason: error?.message ?? String(error) };
    }
  }

  /**
   * Settle the prompt reservation from the real worker outcome.
   *   completed  -> reconcile with the actual seam (measured/estimated/
   *                 included/unpriced) or, with no seam, the reserved estimate;
   *                 an unpriced request is recorded as UNPRICED (amount null),
   *                 never estimated at zero.
   *   failed / blocked / cancelled / aborted -> release the whole hold.
   *   graceful shutdown -> keep the hold for the next claim (same reservation).
   */
  function finalizePromptDispatch(runId, outcome, { aborted = false, shutdown = false } = {}) {
    if (!enforcementEnabled) return { ok: true, skipped: true };
    assertHealthy();
    const record = promptReservations[runId];
    if (!isRecord(record) || typeof record.reservationId !== 'string') {
      return { ok: true, skipped: true, reason: 'no reservation recorded for this prompt' };
    }
    const reservation = ledgerReservationById(record.reservationId);
    if (!reservation) {
      syncPromptRecordFromLedger(record, null);
      persist();
      return { ok: true, missing: true };
    }
    if (reservation.status !== 'reserved') {
      syncPromptRecordFromLedger(record, reservation);
      persist();
      return { ok: true, alreadyFinalized: true, status: reservation.status };
    }
    if (shutdown) {
      return {
        ok: true,
        kept: true,
        reservationId: record.reservationId,
        reason: 'prompt paused for graceful shutdown; spending reservation kept for the next claim',
      };
    }

    let row = null;
    try { row = db.prepare('SELECT id, status, cancel_requested, mode FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { row = null; }
    const cancelled = aborted || row?.cancel_requested === 1 || outcome?.status === 'cancelled';
    const success = outcome?.status === 'completed' && !cancelled;
    if (!success) {
      const status = cancelled ? 'cancelled' : (typeof outcome?.status === 'string' ? outcome.status : 'unknown');
      return releasePromptDispatch(runId, { reason: `v7 prompt ${status}: spending reservation released without invented usage` });
    }

    let rawActual = null;
    if (costActual) {
      try {
        rawActual = costActual(row ?? { id: runId }, outcome, {
          reservation, estimate: record.estimate, record: clone(record), scope: clone(record.scope),
        });
      } catch { rawActual = null; }
    }

    // An explicit `kind: 'unknown'` actual is not estimated at zero and not
    // guessed: it is recorded as interrupted UNKNOWN usage (amountMinor null)
    // which blocks further paid dispatch in the overlapping scope until the
    // owner resolves it through the unknown-resolve route.
    if (isRecord(rawActual) && rawActual.kind === 'unknown') {
      try {
        const interrupted = authority.markInterrupted(record.reservationId, {
          at: clock(),
          reason: 'worker completed with an unknown actual cost',
        });
        const after = ledgerReservationById(record.reservationId);
        syncPromptRecordFromLedger(record, after);
        record.kind = 'unknown';
        record.receiptId = interrupted?.receipt?.id ?? null;
        record.usageId = interrupted?.usageId ?? null;
        persist();
        auditSettled({
          code: 'unknown', runId, projectId: promptProjectIdFor(runId), reservationId: record.reservationId,
          receiptId: record.receiptId, usageId: record.usageId, amountMinor: null, source: 'actual-hook',
        });
        return {
          ok: true,
          recorded: true,
          kind: 'unknown',
          source: 'actual-hook',
          reservationId: record.reservationId,
          usageId: interrupted?.usageId ?? null,
          receiptId: interrupted?.receipt?.id ?? null,
          amountMinor: null,
          amountDisplay: 'Unknown',
          complete: false,
        };
      } catch (error) {
        const after = ledgerReservationById(record.reservationId);
        if (after && after.status !== 'reserved') {
          syncPromptRecordFromLedger(record, after);
          persist();
          return { ok: true, alreadyFinalized: true, status: after.status };
        }
        record.status = 'reconcile_failed';
        record.finalizedAt = clock();
        record.lastError = error?.code ?? 'spending_interrupt_failed';
        persist();
        return { ok: false, code: error?.code ?? 'spending_interrupt_failed', reason: error?.message ?? String(error) };
      }
    }

    const actual = normalizeActualUsage(rawActual);
    let actualForAuthority;
    let kind;
    let source;
    if (actual) {
      actualForAuthority = actual;
      kind = actual.kind;
      source = 'actual-hook';
    } else if (record.pricing === 'unpriced') {
      actualForAuthority = { kind: 'unpriced' };
      kind = 'unpriced';
      source = 'unpriced-request';
    } else {
      actualForAuthority = {
        kind: 'estimated',
        amountMinor: reservation.reserved.amountMinor,
        tokens: reservation.reserved.tokens,
        timeMs: reservation.reserved.timeMs,
      };
      kind = 'estimated';
      source = 'reserved-estimate';
    }

    let reconciliation;
    try {
      reconciliation = authority.reconcile(record.reservationId, actualForAuthority, {
        allowOverrun: true,
        at: clock(),
        note: source === 'actual-hook'
          ? 'v7 prompt completion reconciled from the actual-usage seam'
          : source === 'unpriced-request'
            ? 'v7 unpriced prompt completion recorded as amount unknown (never zero)'
            : 'v7 prompt completion reconciled at the reserved estimate',
      });
    } catch (error) {
      const after = ledgerReservationById(record.reservationId);
      if (after && after.status !== 'reserved') {
        syncPromptRecordFromLedger(record, after);
        persist();
        return { ok: true, alreadyFinalized: true, status: after.status, code: error?.code ?? null };
      }
      record.status = 'reconcile_failed';
      record.finalizedAt = clock();
      record.lastError = error?.code ?? 'spending_reconcile_failed';
      persist();
      return { ok: false, code: error?.code ?? 'spending_reconcile_failed', reason: error?.message ?? String(error) };
    }
    if (reconciliation && reconciliation.reconciled === false) {
      record.status = 'reconcile_failed';
      record.finalizedAt = clock();
      record.lastError = reconciliation.code ?? 'actual_exceeds_reservation';
      persist();
      return { ok: false, code: record.lastError, reconciliation };
    }

    record.status = 'settled';
    record.finalizedAt = clock();
    record.outcome = 'completed';
    record.kind = kind;
    record.reconcileSource = source;
    record.receiptId = reconciliation?.receipt?.id ?? null;
    record.usageId = reconciliation?.usageId ?? null;
    record.actualAmountMinor = kind === 'unpriced' ? null : (actualForAuthority.amountMinor ?? null);
    if (reconciliation?.overrun) record.overrun = reconciliation.overrun;
    if (reconciliation?.capBreached === true) record.capBreached = true;
    persist();
    auditSettled({
      code: kind, runId, projectId: promptProjectIdFor(runId), reservationId: record.reservationId,
      receiptId: record.receiptId, usageId: record.usageId,
      amountMinor: kind === 'unpriced' ? null : (actualForAuthority.amountMinor ?? null), source,
    });
    return {
      ok: true,
      reconciled: true,
      kind,
      source,
      reservationId: record.reservationId,
      usageId: reconciliation?.usageId ?? null,
      receiptId: reconciliation?.receipt?.id ?? null,
      amountMinor: actualForAuthority.amountMinor ?? null,
      overrun: reconciliation?.overrun ?? null,
      capBreached: reconciliation?.capBreached === true,
      stopDispatch: reconciliation?.stopDispatch === true,
      warnings: reconciliation?.warnings ?? [],
    };
  }

  // ---- direct POST /api/v1/execute/:workItemId spending gate ---------------
  //
  // A direct execution has no prompt run. Its stable operation identity is
  // `execution:<ctx.executionId>` (one immutable execution context per POST),
  // with the same account -> workspace -> project scope, bounded server-side
  // estimate, 7-day reservation TTL and measured/estimated settlement rules as
  // a prompt attempt. A replay of the same executionId reuses an outstanding
  // hold and is refused once the reservation was settled/released/quarantined.
  function reserveDirectExecute({ workItemId, executionId, provider = null } = {}) {
    if (!enforcementEnabled) {
      return { allowed: true, skipped: true, code: 'unified_spending_disabled', reason: 'unified spending enforcement is opt-in and disabled' };
    }
    assertHealthy();
    let projectId = null;
    const deny = (gate) => {
      recordAdmissionBlock({
        projectId, executionId: executionId ?? null, workItemId: workItemId ?? null, ...gate,
      });
      return gate;
    };
    if (typeof executionId !== 'string' || !executionId) {
      return deny({
        allowed: false, code: 'spending_execution_identity_missing',
        reason: 'a direct execution needs a stable executionId before spending can be reserved',
      });
    }
    let workItem = null;
    try { workItem = db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId) ?? null; } catch { workItem = null; }
    if (!workItem) {
      return deny({ allowed: false, code: 'spending_work_item_missing', reason: `work item "${workItemId}" does not exist` });
    }
    projectId = workItem.project_id;
    let project = null;
    try { project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(workItem.project_id) ?? null; } catch { project = null; }
    if (!project || typeof project.workspace_id !== 'string' || !project.workspace_id) {
      return deny({
        allowed: false, code: 'spending_scope_unavailable',
        reason: `work item project "${workItem.project_id}" has no resolvable workspace`,
      });
    }
    if (typeof ownerUserId !== 'string' || !ownerUserId) {
      return deny({ allowed: false, code: 'spending_scope_unavailable', reason: 'the instance owner account id is unavailable' });
    }

    const existing = executionReservations[executionId];
    if (isRecord(existing) && typeof existing.reservationId === 'string') {
      const reservation = ledgerReservationById(existing.reservationId);
      if (reservation && reservation.status === 'reserved') {
        return {
          allowed: true,
          reused: true,
          idempotent: true,
          code: 'already_reserved',
          reason: 'an outstanding spending reservation already exists for this execution; reusing it',
          reservationId: existing.reservationId,
          executionId,
          attempt: existing.attempt,
          category: existing.category ?? null,
          channel: existing.channel ?? null,
          scope: clone(existing.scope),
          pricing: existing.pricing ?? null,
          billing: existing.billing ?? null,
        };
      }
      if (reservation) {
        syncExecutionRecordFromLedger(existing, reservation);
        persist();
        return deny({
          allowed: false, code: 'spending_already_settled',
          reason: `this execution identity was already ${reservation.status}; refusing a second dispatch (no double execution or charge)`,
          reservationId: existing.reservationId, reservationStatus: reservation.status,
          ...(existing.receiptId ? { receiptId: existing.receiptId } : {}),
        });
      }
      delete executionReservations[executionId];
      persist();
    }

    const resolved = resolvePromptEstimate({
      id: `work-item:${workItem.id}`, work_item_id: workItem.id, project_id: workItem.project_id,
      prompt_text: String(workItem.description ?? workItem.title ?? ''), mode: 'execute',
      attempts: 1, metadata_json: '{}',
    }, null);
    if (resolved.error) {
      return deny({ allowed: false, code: 'budget_estimate_invalid', reason: `no bounded cost estimate: ${resolved.error}` });
    }
    if (!resolved.estimate) {
      return deny({
        allowed: false, code: 'unpriced_charge_blocked',
        reason: 'no bounded cost estimate exists for this direct execution; unpriced usage is never treated as zero (supply a bounded estimate/ceiling)',
        requiresCeiling: true,
      });
    }
    const scope = contiguousScope({ accountId: ownerUserId, workspaceId: project.workspace_id, projectId: workItem.project_id });
    if (scope.error) return deny({ allowed: false, code: 'spending_scope_invalid', reason: scope.error });
    const estimate = resolved.estimate;
    const operationId = `execution:${executionId}`;
    const category = typeof estimate.category === 'string' ? estimate.category : 'prompt';
    const channel = 'manual';
    const request = {
      scope: scope.scope,
      call: { operationId, attempt: 1, channel, idempotencyKey: `${operationId}#attempt:1` },
      category,
      pricing: estimate.pricing,
      estimatedMaxTokens: estimate.estimatedMaxTokens === undefined ? 0 : estimate.estimatedMaxTokens,
      estimatedMaxTimeMs: estimate.estimatedMaxTimeMs === undefined ? 0 : estimate.estimatedMaxTimeMs,
      unattended: estimate.unattended === true,
      usesPaidApi: estimate.usesPaidApi === true,
      ttlMs: Number.isSafeInteger(estimate.ttlMs) && estimate.ttlMs > 0
        ? estimate.ttlMs : Math.max(authority.reservationTtlMs, V7_SPENDING_PROMPT_TTL_MS),
      note: `v7:execution:${executionId}`.slice(0, 500),
    };
    if (estimate.estimatedMaxMinor !== undefined) request.estimatedMaxMinor = estimate.estimatedMaxMinor;
    if (estimate.ceilingMinor !== undefined) request.ceilingMinor = estimate.ceilingMinor;
    if (estimate.billingPermissionId !== undefined) request.billingPermissionId = estimate.billingPermissionId;
    if (estimate.subscriptionId !== undefined) request.subscriptionId = estimate.subscriptionId;
    if (estimate.fallback !== undefined) request.fallback = { allowPaid: estimate.fallback.allowPaid === true };
    if (estimate.currency !== undefined) request.currency = estimate.currency;
    if (typeof estimate.profileId === 'string' && estimate.profileId) request.profileId = estimate.profileId;

    const requestedMinor = request.pricing === 'fixed' ? request.estimatedMaxMinor : request.ceilingMinor;
    let decision;
    try {
      decision = authority.reserve(request);
    } catch (error) {
      return deny({
        allowed: false, code: error?.code ?? 'spending_gate_error', reason: error?.message ?? String(error),
        ...(error?.details?.unknownUsageIds ? { unknownUsageIds: error.details.unknownUsageIds } : {}),
      });
    }
    if (decision.allowed !== true) {
      const gate = summarizeDecision(decision);
      recordAdmissionBlock({
        code: gate.code, reason: gate.reason, executionId, workItemId: workItem.id, projectId: workItem.project_id,
        reservationId: gate.reservationId ?? null, amountMinor: gate.blockedBy?.requested ?? requestedMinor ?? null,
        metric: gate.blockedBy?.metric ?? null,
      });
      return gate;
    }
    const reservation = decision.reservation ?? ledgerReservationById(decision.reservationId);
    if (decision.duplicate === true && (!reservation || reservation.status !== 'reserved')) {
      return deny({
        allowed: false, code: 'spending_already_settled',
        reason: 'this execution attempt was already settled; refusing a second dispatch on the same identity',
        reservationId: decision.reservationId ?? null,
      });
    }
    const record = {
      executionId, operationId, attempt: 1, channel, category,
      workItemId: workItem.id, projectId: workItem.project_id, provider,
      reservationId: decision.reservationId,
      scope: clone(request.scope), pricing: request.pricing, billing: decision.billing ?? null,
      usesPaidApi: request.usesPaidApi === true, source: resolved.source ?? null,
      estimate: estimateSummary(estimate), reserved: reservation?.reserved ?? null,
      createdAt: clock(), status: 'reserved',
    };
    executionReservations[executionId] = record;
    try {
      persist();
    } catch (error) {
      delete executionReservations[executionId];
      try { authority.releaseReservation(decision.reservationId, { reason: 'v7 spending state could not be persisted', at: clock() }); }
      catch { /* best effort rollback of the in-memory hold */ }
      return deny({
        allowed: false, code: 'spending_state_persist_failed', reason: error?.message ?? String(error),
        reservationId: null,
      });
    }
    auditReserved({
      executionId, workItemId: workItem.id, projectId: workItem.project_id, reservationId: decision.reservationId,
      amountMinor: reservation?.reserved?.amountMinor ?? null, category, channel, source: resolved.source ?? null,
    });
    return {
      allowed: true,
      code: 'reserved',
      reason: decision.reason ?? 'reserved the direct execution maximum before dispatch',
      reservationId: decision.reservationId,
      executionId,
      attempt: 1,
      category,
      channel,
      scope: clone(request.scope),
      pricing: request.pricing,
      billing: decision.billing ?? null,
      reserved: reservation?.reserved ?? null,
      ...(Array.isArray(decision.warnings) && decision.warnings.length ? { warnings: decision.warnings.slice(0, 10) } : {}),
    };
  }

  function releaseDirectExecute(executionId, { reason = 'v7 direct execution released before dispatch' } = {}) {
    if (!enforcementEnabled) return { ok: true, skipped: true };
    assertHealthy();
    const record = executionReservations[executionId];
    if (!isRecord(record) || typeof record.reservationId !== 'string') {
      return { ok: true, skipped: true, reason: 'no reservation recorded for this execution' };
    }
    const reservation = ledgerReservationById(record.reservationId);
    if (!reservation) {
      syncExecutionRecordFromLedger(record, null);
      persist();
      return { ok: true, missing: true };
    }
    if (reservation.status !== 'reserved') {
      syncExecutionRecordFromLedger(record, reservation);
      persist();
      return { ok: true, alreadyFinalized: true, status: reservation.status };
    }
    try {
      authority.releaseReservation(record.reservationId, { reason: String(reason).slice(0, 450), at: clock() });
      record.status = 'released';
      record.finalizedAt = clock();
      record.outcome = 'released';
      record.releaseReason = String(reason).slice(0, 450);
      persist();
      auditReleased({
        executionId, workItemId: record.workItemId, projectId: record.projectId,
        reservationId: record.reservationId, amountMinor: 0,
        reservedAmountMinor: reservation.reserved?.amountMinor ?? null, reason,
      });
      return { ok: true, released: true, reservationId: record.reservationId };
    } catch (error) {
      const after = ledgerReservationById(record.reservationId);
      if (after && after.status !== 'reserved') {
        syncExecutionRecordFromLedger(record, after);
        persist();
        return { ok: true, alreadyFinalized: true, status: after.status };
      }
      return { ok: false, code: error?.code ?? 'spending_release_failed', reason: error?.message ?? String(error) };
    }
  }

  function finalizeDirectExecute(executionId, outcome, { aborted = false } = {}) {
    if (!enforcementEnabled) return { ok: true, skipped: true };
    assertHealthy();
    const record = executionReservations[executionId];
    if (!isRecord(record) || typeof record.reservationId !== 'string') {
      return { ok: true, skipped: true, reason: 'no reservation recorded for this execution' };
    }
    const reservation = ledgerReservationById(record.reservationId);
    if (!reservation) {
      syncExecutionRecordFromLedger(record, null);
      persist();
      return { ok: true, missing: true };
    }
    if (reservation.status !== 'reserved') {
      syncExecutionRecordFromLedger(record, reservation);
      persist();
      return { ok: true, alreadyFinalized: true, status: reservation.status };
    }
    const cancelled = aborted || outcome?.status === 'cancelled';
    const success = outcome?.status === 'completed' && !cancelled;
    if (!success) {
      const status = cancelled ? 'cancelled' : (typeof outcome?.status === 'string' ? outcome.status : 'unknown');
      return releaseDirectExecute(executionId, { reason: `v7 direct execution ${status}: spending reservation released without invented usage` });
    }

    let workItem = null;
    try { workItem = db.prepare('SELECT * FROM work_items WHERE id = ?').get(record.workItemId) ?? null; } catch { workItem = null; }
    let rawActual = null;
    if (costActual) {
      try {
        rawActual = costActual(workItem ?? { id: record.workItemId, project_id: record.projectId }, outcome, {
          reservation, estimate: record.estimate, record: clone(record), scope: clone(record.scope),
          executionId, workItemId: record.workItemId, direct: true,
        });
      } catch { rawActual = null; }
    }
    if (isRecord(rawActual) && rawActual.kind === 'unknown') {
      try {
        const interrupted = authority.markInterrupted(record.reservationId, {
          at: clock(), reason: 'direct execution completed with an unknown actual cost',
        });
        const after = ledgerReservationById(record.reservationId);
        syncExecutionRecordFromLedger(record, after);
        record.kind = 'unknown';
        record.receiptId = interrupted?.receipt?.id ?? null;
        record.usageId = interrupted?.usageId ?? null;
        persist();
        auditSettled({
          code: 'unknown', executionId, workItemId: record.workItemId, projectId: record.projectId,
          reservationId: record.reservationId, receiptId: record.receiptId, usageId: record.usageId,
          amountMinor: null, source: 'actual-hook',
        });
        return {
          ok: true, recorded: true, kind: 'unknown', source: 'actual-hook',
          reservationId: record.reservationId, usageId: interrupted?.usageId ?? null,
          receiptId: interrupted?.receipt?.id ?? null, amountMinor: null, amountDisplay: 'Unknown', complete: false,
        };
      } catch (error) {
        const after = ledgerReservationById(record.reservationId);
        if (after && after.status !== 'reserved') {
          syncExecutionRecordFromLedger(record, after);
          persist();
          return { ok: true, alreadyFinalized: true, status: after.status };
        }
        record.status = 'reconcile_failed';
        record.finalizedAt = clock();
        record.lastError = error?.code ?? 'spending_interrupt_failed';
        persist();
        return { ok: false, code: error?.code ?? 'spending_interrupt_failed', reason: error?.message ?? String(error) };
      }
    }

    const actual = normalizeActualUsage(rawActual);
    let actualForAuthority;
    let kind;
    let source;
    if (actual) {
      actualForAuthority = actual;
      kind = actual.kind;
      source = 'actual-hook';
    } else if (record.pricing === 'unpriced') {
      actualForAuthority = { kind: 'unpriced' };
      kind = 'unpriced';
      source = 'unpriced-request';
    } else {
      actualForAuthority = {
        kind: 'estimated',
        amountMinor: reservation.reserved.amountMinor,
        tokens: reservation.reserved.tokens,
        timeMs: reservation.reserved.timeMs,
      };
      kind = 'estimated';
      source = 'reserved-estimate';
    }

    let reconciliation;
    try {
      reconciliation = authority.reconcile(record.reservationId, actualForAuthority, {
        allowOverrun: true,
        at: clock(),
        note: source === 'actual-hook'
          ? 'v7 direct execution reconciled from the actual-usage seam'
          : source === 'unpriced-request'
            ? 'v7 unpriced direct execution recorded as amount unknown (never zero)'
            : 'v7 direct execution reconciled at the reserved estimate',
      });
    } catch (error) {
      const after = ledgerReservationById(record.reservationId);
      if (after && after.status !== 'reserved') {
        syncExecutionRecordFromLedger(record, after);
        persist();
        return { ok: true, alreadyFinalized: true, status: after.status, code: error?.code ?? null };
      }
      record.status = 'reconcile_failed';
      record.finalizedAt = clock();
      record.lastError = error?.code ?? 'spending_reconcile_failed';
      persist();
      return { ok: false, code: error?.code ?? 'spending_reconcile_failed', reason: error?.message ?? String(error) };
    }
    if (reconciliation && reconciliation.reconciled === false) {
      record.status = 'reconcile_failed';
      record.finalizedAt = clock();
      record.lastError = reconciliation.code ?? 'actual_exceeds_reservation';
      persist();
      return { ok: false, code: record.lastError, reconciliation };
    }

    record.status = 'settled';
    record.finalizedAt = clock();
    record.outcome = 'completed';
    record.kind = kind;
    record.reconcileSource = source;
    record.receiptId = reconciliation?.receipt?.id ?? null;
    record.usageId = reconciliation?.usageId ?? null;
    record.actualAmountMinor = kind === 'unpriced' ? null : (actualForAuthority.amountMinor ?? null);
    if (reconciliation?.overrun) record.overrun = reconciliation.overrun;
    if (reconciliation?.capBreached === true) record.capBreached = true;
    persist();
    auditSettled({
      code: kind, executionId, workItemId: record.workItemId, projectId: record.projectId,
      reservationId: record.reservationId, receiptId: record.receiptId, usageId: record.usageId,
      amountMinor: record.actualAmountMinor ?? null, source,
    });
    return {
      ok: true, reconciled: true, kind, source,
      reservationId: record.reservationId,
      usageId: reconciliation?.usageId ?? null,
      receiptId: reconciliation?.receipt?.id ?? null,
      amountMinor: actualForAuthority.amountMinor ?? null,
      overrun: reconciliation?.overrun ?? null,
      capBreached: reconciliation?.capBreached === true,
      stopDispatch: reconciliation?.stopDispatch === true,
      warnings: reconciliation?.warnings ?? [],
    };
  }

  /** Release/settle reservations whose prompt row already reached a terminal state. */
  function sweepPromptReservations() {
    if (!enforcementEnabled) return { checked: 0, settled: 0, released: 0 };
    assertHealthy();
    let checked = 0;
    let settled = 0;
    let released = 0;
    const reservationsById = new Map(ledgerReservations().map((entry) => [entry.id, entry]));
    for (const [runId, record] of Object.entries({ ...promptReservations })) {
      if (!isRecord(record) || typeof record.reservationId !== 'string') continue;
      const reservation = reservationsById.get(record.reservationId) ?? null;
      if (!reservation) {
        if (record.status !== 'missing') {
          syncPromptRecordFromLedger(record, null);
          persist();
        }
        continue;
      }
      if (reservation.status !== 'reserved') {
        if (record.status !== reservation.status) {
          syncPromptRecordFromLedger(record, reservation);
          persist();
        }
        continue;
      }
      checked += 1;
      let row = null;
      try { row = db.prepare('SELECT id, status FROM prompt_runs WHERE id = ?').get(runId) ?? null; } catch { row = null; }
      const claimable = row && (row.status === 'queued' || row.status === 'running' || row.status === 'waiting');
      if (claimable) continue;
      if (row && row.status === 'completed') {
        const result = finalizePromptDispatch(runId, { status: 'completed' }, {});
        if (result?.ok && result.reconciled) settled += 1;
      } else {
        const result = releasePromptDispatch(runId, {
          reason: `v7 prompt run is ${row ? row.status : 'missing'}; releasing an orphaned spending reservation`,
        });
        if (result?.released) released += 1;
      }
    }
    return { checked, settled, released };
  }

  // ---- Night Shift session budget -> hierarchy node -------------------------

  /**
   * Upsert the Night Shift session's owner-confirmed maxSpendMinor as a
   * overnight_session budget node (per selected project) plus a lifetime
   * unattended profile for the session. The node inherits the shared parent
   * chain (its effective cap is min(session, parent), never wider) and the
   * profile cap cannot reset at midnight, so the session limit is a true
   * lifetime narrowing of the one authority.
   */
  function syncNightShiftSession(session) {
    if (!enforcementEnabled) return { ok: true, skipped: true };
    assertHealthy();
    const sessionId = typeof session?.id === 'string' && session.id ? session.id : null;
    if (!sessionId) return { ok: false, code: 'spending_invalid_session', message: 'night shift session id is required' };
    if (!ownerUserId || session.ownerId !== ownerUserId) {
      return { ok: false, code: 'spending_owner_mismatch', message: 'night shift session owner is not the spending authority owner' };
    }
    const config = isRecord(session.config) ? session.config : {};
    const sessionCurrency = typeof session.currency === 'string' ? session.currency : config.currency;
    if (sessionCurrency !== authority.currency) {
      return {
        ok: false,
        code: 'currency_mismatch',
        message: `night shift session currency ${String(sessionCurrency)} does not match the spending authority currency ${authority.currency}`,
      };
    }
    if (!Number.isSafeInteger(config.maxSpendMinor) || config.maxSpendMinor < 0) {
      return { ok: false, code: 'spending_invalid_session_budget', message: 'night shift session maxSpendMinor is not a non-negative integer' };
    }
    const projectIds = Array.isArray(config.selectedProjects)
      ? [...new Set(config.selectedProjects.filter((id) => typeof id === 'string' && id))]
      : [];
    if (projectIds.length === 0) {
      return { ok: false, code: 'spending_invalid_session', message: 'night shift session has no selected project' };
    }
    const maxSpendMinor = config.maxSpendMinor;
    try {
      for (const projectId of projectIds) {
        authority.setBudget({
          path: {
            accountId: ownerUserId,
            workspaceId: session.workspaceId,
            projectId,
            teamId: V7_SPENDING_NIGHT_SHIFT.teamId,
            providerId: V7_SPENDING_NIGHT_SHIFT.providerId,
            taskId: V7_SPENDING_NIGHT_SHIFT.taskId,
            overnightSessionId: sessionId,
          },
          dailyMinor: maxSpendMinor,
          monthlyMinor: maxSpendMinor,
          label: `Night Shift session ${sessionId}`.slice(0, 200),
        });
      }
      const profileId = `${V7_SPENDING_NIGHT_SHIFT_PROFILE_PREFIX}${sessionId}`;
      authority.setUnattendedProfile(profileId, { additionalPaidLimitMinor: maxSpendMinor });
      nightShiftSessions[sessionId] = {
        sessionId,
        workspaceId: session.workspaceId,
        ownerId: session.ownerId,
        projectIds: clone(projectIds),
        maxSpendMinor,
        currency: sessionCurrency,
        profileId,
        updatedAt: clock(),
      };
      persist();
      return {
        ok: true,
        sessionId,
        maxSpendMinor,
        currency: sessionCurrency,
        projectIds: clone(projectIds),
        profileId,
        revision: authority.revision,
      };
    } catch (error) {
      return { ok: false, code: error?.code ?? 'spending_session_budget_failed', message: error?.message ?? String(error) };
    }
  }

  /**
   * The settled authority amount for a prompt run (used to report the same
   * actual to the Night Shift controller instead of an independent estimate).
   * `known:false` means no known amount exists (unpriced / unknown / no
   * receipt yet) and callers must not treat it as zero.
   */
  function settledPromptCost(runId) {
    assertHealthy();
    const record = promptReservations[runId];
    if (!isRecord(record)) return { known: false, reason: 'no spending reservation recorded for this prompt' };
    const receipts = authority.listReceipts({ operationId: record.operationId })
      .filter((entry) => entry.reservationId === record.reservationId)
      .filter((entry) => entry.attempt === record.attempt);
    const receipt = receipts.length ? receipts[receipts.length - 1] : null;
    if (!receipt) return { known: false, reason: 'no settlement receipt yet' };
    if (Number.isSafeInteger(receipt.amountMinor) && receipt.amountMinor >= 0
      && ['reconcile', 'unknown_resolution'].includes(receipt.settlement)) {
      return {
        known: true,
        amountMinor: receipt.amountMinor,
        kind: receipt.kind ?? null,
        receiptId: receipt.id,
        settlement: receipt.settlement,
      };
    }
    return {
      known: false,
      kind: receipt.kind ?? null,
      label: receipt.amountDisplay ?? null,
      receiptId: receipt.id,
      settlement: receipt.settlement ?? null,
    };
  }

  // ---- owner configuration / read APIs --------------------------------------

  function listBudgets() { assertHealthy(); return authority.listBudgets(); }
  function setBudget(input) { assertHealthy(); const budget = authority.setBudget(input); persist(); return budget; }
  function listBillingPermissions() { assertHealthy(); return authority.listBillingPermissions(); }
  function grantBillingPermission(input) {
    assertHealthy();
    const permission = authority.grantBillingPermission(input);
    persist();
    return permission;
  }
  function revokeBillingPermission(id, options = {}) {
    assertHealthy();
    const permission = authority.revokeBillingPermission(id, options);
    persist();
    return permission;
  }
  function listUnattendedProfiles() { assertHealthy(); return authority.listUnattendedProfiles(); }
  function setUnattendedProfile(id, options = {}) {
    assertHealthy();
    const profile = authority.setUnattendedProfile(id, options);
    persist();
    return profile;
  }
  function listSubscriptions() { assertHealthy(); return authority.listSubscriptions(); }
  function setSubscription(input) { assertHealthy(); const subscription = authority.setSubscription(input); persist(); return subscription; }

  function listReservations() {
    assertHealthy();
    const at = clock();
    const reservations = ledgerReservations().map((reservation) => ({
      ...clone(reservation),
      promptRunId: Object.values(promptReservations)
        .find((record) => record.reservationId === reservation.id)?.runId ?? null,
      executionId: Object.values(executionReservations)
        .find((record) => record.reservationId === reservation.id)?.executionId ?? null,
      workItemId: Object.values(executionReservations)
        .find((record) => record.reservationId === reservation.id)?.workItemId ?? null,
    }));
    return {
      at,
      atIso: iso(at),
      reservations,
      outstandingCalls: authority.snapshot({ at }).outstandingCalls,
      promptReservations: [...promptHistory, ...Object.values(promptReservations)].slice(-100).map((record) => clone(record)),
      executionReservations: Object.values(executionReservations).slice(-100).map((record) => clone(record)),
    };
  }

  function listReceipts(filter = {}) {
    assertHealthy();
    const clean = {};
    if (typeof filter.reservationId === 'string' && filter.reservationId) clean.reservationId = filter.reservationId;
    if (typeof filter.operationId === 'string' && filter.operationId) clean.operationId = filter.operationId;
    return authority.listReceipts(clean);
  }

  function resolveUnknown(usageId, resolution = {}) {
    assertHealthy();
    const result = authority.resolveUnknown(usageId, resolution);
    persist();
    return result;
  }

  function quarantineExpired(options = {}) {
    assertHealthy();
    const result = authority.quarantineExpired(options);
    let changed = Boolean(result && (result.quarantinedCount > 0 || result.receipts?.length));
    const reservationsById = new Map(ledgerReservations().map((entry) => [entry.id, entry]));
    for (const record of Object.values(promptReservations)) {
      if (!isRecord(record) || record.status !== 'reserved') continue;
      const reservation = reservationsById.get(record.reservationId) ?? null;
      if (reservation && reservation.status !== 'reserved') {
        syncPromptRecordFromLedger(record, reservation);
        changed = true;
      }
    }
    for (const record of Object.values(executionReservations)) {
      if (!isRecord(record) || record.status !== 'reserved') continue;
      const reservation = reservationsById.get(record.reservationId) ?? null;
      if (reservation && reservation.status !== 'reserved') {
        syncExecutionRecordFromLedger(record, reservation);
        changed = true;
      }
    }
    if (changed) persist();
    return result;
  }

  // ---- legacy /api/v1/v7/budget/* compatibility (unified ON only) ----------
  //
  // While SHALL_V7_UNIFIED_SPENDING=1 the legacy v7.runtime.state.v1 budget
  // ledger is NOT consulted by any dispatch gate.  These helpers let the legacy
  // /api/v1/v7/budget/* config/read routes use the ONE unified SpendingAuthority
  // instead of storing a second, unenforced cap:
  //
  //   * POST /budget/limits translates the flat legacy limit (account |
  //     workspace | project) into a real unified budget node with the SAME id
  //     and its authoritative ancestor path, so the authority computes the
  //     correct effective minimum (child can never widen a parent);
  //   * GET /budget/limits, GET /budget and GET /budget/outstanding project the
  //     unified state back into the legacy response shape. The flat
  //     dailyMinor/monthlyMinor/... fields are the ENFORCED value (hierarchy
  //     min minus headroom); the node's own request and the pure effective view
  //     are kept under `requested` / `effective`;
  //   * mutations that would write a separate legacy hold (reserve/reconcile/
  //     release/preflight/quarantine/profile/billing-permission) are NOT
  //     accepted here - app.js rejects them with v7/budget-authority-unified
  //     and points at the equivalent /api/v1/v7/spending/* route;
  //   * a legacy budget cannot be deleted (the pure authority has no
  //     removeBudget); the caller gets v7/budget-legacy-remove-unsupported.

  function legacyBudgetLimitView(budget) {
    const scope = V7_LEGACY_BUDGET_SCOPES[budget.depth - 1] ?? null;
    const scopeId = scope ? (budget.path[V7_LEGACY_BUDGET_SCOPE_KEYS[scope]] ?? null) : null;
    const view = {
      id: budget.id,
      scope,
      scopeId,
      currency: budget.currency,
      resetTimezone: budget.resetTimezone,
      softWarnRatio: budget.softWarnRatio,
      ...(budget.label === null || budget.label === undefined ? {} : { label: budget.label }),
      // Legacy flat fields = what the authority actually enforces on this
      // path (the minimum of all configured ancestors, headroom applied).
      ...clone(budget.effective),
      authority: 'unified',
      budgetId: budget.id,
      budgetPath: clone(budget.path),
      requested: clone(budget.requested),
      effective: clone(budget.effective),
      effectiveMaxChargeMinor: budget.effectiveMaxChargeMinor ?? null,
      requestedMaxChargeMinor: budget.requestedMaxChargeMinor ?? null,
      clamped: budget.clamped === true,
      clampedMetrics: clone(budget.clampedMetrics ?? []),
      parentId: budget.parentId ?? null,
      ...(budget.windows ? { windows: clone(budget.windows) } : {}),
    };
    if (budget.effectiveMaxChargeMinor !== null && budget.effectiveMaxChargeMinor !== undefined) {
      view.maxChargeMinor = budget.effectiveMaxChargeMinor;
    }
    return view;
  }

  function legacyBudgetPathFor(scope, scopeId) {
    const invalid = (message) => new SpendingRuntimeError('v7/budget-legacy-invalid-limit', message, 400);
    if (typeof scope !== 'string' || !V7_LEGACY_BUDGET_SCOPES.includes(scope)) {
      throw invalid(`limit.scope must be one of ${V7_LEGACY_BUDGET_SCOPES.join(', ')}`);
    }
    if (typeof scopeId !== 'string' || !scopeId.trim() || scopeId.length > 200) {
      throw invalid('limit.scopeId must be a non-empty string (max 200 chars)');
    }
    if (typeof ownerUserId !== 'string' || !ownerUserId) {
      throw new SpendingRuntimeError('v7/budget-authority-unavailable',
        'the instance owner account id is unavailable; cannot translate a legacy limit into the unified hierarchy', 409);
    }
    if (scope === 'account') return { accountId: scopeId };
    if (scope === 'workspace') {
      let row = null;
      try { row = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(scopeId) ?? null; } catch { row = null; }
      if (!row) throw new SpendingRuntimeError('v7/invalid-scope', `workspaceId "${scopeId}" does not exist`, 400);
      return { accountId: ownerUserId, workspaceId: scopeId };
    }
    if (scope === 'project') {
      let row = null;
      try { row = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(scopeId) ?? null; } catch { row = null; }
      if (!row) throw new SpendingRuntimeError('v7/invalid-scope', `projectId "${scopeId}" does not exist`, 400);
      return { accountId: ownerUserId, workspaceId: row.workspace_id, projectId: scopeId };
    }
    throw new SpendingRuntimeError('v7/budget-legacy-scope-unsupported',
      `legacy scope "${scope}" cannot be mapped to the unified spending hierarchy (account → workspace → project → team → provider → task → overnight_session); nothing was stored. Use POST /api/v1/v7/spending/budgets with a complete hierarchy path.`, 400);
  }

  function legacyBudgetSetLimit(input) {
    assertHealthy();
    const raw = isRecord(input) ? stripV7IdentityFields(input) : input;
    if (!isRecord(raw)) throw new SpendingRuntimeError('v7/invalid-body', 'limit body must be a JSON object', 400);
    for (const key of Object.keys(raw)) {
      if (!V7_LEGACY_BUDGET_LIMIT_FIELDS.has(key)) {
        throw new SpendingRuntimeError('v7/budget-legacy-invalid-limit', `limit has unknown field "${key}"`, 400);
      }
    }
    const path = legacyBudgetPathFor(raw.scope, raw.scopeId);
    if (!V7_LEGACY_BUDGET_METRIC_FIELDS.some((metric) => raw[metric] !== undefined)) {
      throw new SpendingRuntimeError('v7/budget-legacy-invalid-limit',
        `limit must configure at least one of ${V7_LEGACY_BUDGET_METRIC_FIELDS.join(', ')}`, 400);
    }
    const budgetInput = { path };
    for (const key of ['id', 'currency', 'resetTimezone', 'softWarnRatio', 'label', 'maxChargeMinor',
      ...V7_LEGACY_BUDGET_METRIC_FIELDS, 'reservedHeadroomMinor', 'reservedHeadroomTokens', 'reservedHeadroomTimeMs']) {
      if (raw[key] !== undefined) budgetInput[key] = raw[key];
    }
    const budget = authority.setBudget(budgetInput);
    persist();
    return legacyBudgetLimitView(budget);
  }

  function legacyBudgetLimits() {
    assertHealthy();
    return {
      limits: authority.listBudgets().map(legacyBudgetLimitView),
      currency: authority.currency,
      timezone: authority.timezone,
      authority: 'unified',
      mode: 'unified-spending',
    };
  }

  function legacyBudgetOutstanding(atArg) {
    assertHealthy();
    const at = atArg === undefined ? clock() : toClockMs(atArg);
    return {
      outstanding: ledgerReservations()
        .filter((entry) => entry.status === 'reserved')
        .map((entry) => ({ ...clone(entry), ageMs: at - entry.createdAt, expired: at >= entry.expiresAt })),
      at,
      authority: 'unified',
      mode: 'unified-spending',
    };
  }

  function legacyBudgetState(atArg) {
    assertHealthy();
    const at = atArg === undefined ? clock() : toClockMs(atArg);
    const snapshot = clone(authority.snapshot({ at }));
    const budgets = authority.listBudgets();
    // The embedded BudgetLedger snapshot keys limit facts by ledgerLimitId.
    // Present them under the unified budget id so the legacy response shape
    // (budget.limits[].id === snapshot.scopes[].limits[].id) still matches.
    const ledgerToBudget = new Map(budgets
      .filter((budget) => typeof budget.ledgerLimitId === 'string' && budget.ledgerLimitId)
      .map((budget) => [budget.ledgerLimitId, budget.id]));
    for (const scopeView of Array.isArray(snapshot.scopes) ? snapshot.scopes : []) {
      if (!Array.isArray(scopeView?.limits)) continue;
      for (const limitView of scopeView.limits) {
        const budgetId = ledgerToBudget.get(limitView.id);
        if (budgetId) {
          limitView.ledgerLimitId = limitView.id;
          limitView.id = budgetId;
        }
      }
    }
    return {
      revision: snapshot.revision ?? authority.revision,
      currency: authority.currency,
      timezone: authority.timezone,
      reservationTtlMs: authority.reservationTtlMs,
      at,
      atIso: iso(at),
      snapshot,
      limits: budgets.map(legacyBudgetLimitView),
      outstanding: ledgerReservations()
        .filter((entry) => entry.status === 'reserved')
        .map((entry) => ({ ...clone(entry), ageMs: at - entry.createdAt, expired: at >= entry.expiresAt })),
      profiles: clone(authority.listUnattendedProfiles()),
      billingPermissions: clone(authority.listBillingPermissions()),
      recentScopeSnapshots: [],
      authority: 'unified',
      mode: 'unified-spending',
    };
  }

  const legacyBudget = {
    state: legacyBudgetState,
    limits: legacyBudgetLimits,
    setLimit: legacyBudgetSetLimit,
    outstanding: legacyBudgetOutstanding,
  };

  function status() {
    assertHealthy();
    const at = clock();
    const snapshot = authority.snapshot({ at });
    const records = [...promptHistory, ...Object.values(promptReservations)];
    return {
      schema: V7_SPENDING_STATUS_SCHEMA,
      at,
      atIso: iso(at),
      enabled: enforcementEnabled,
      flag: 'SHALL_V7_UNIFIED_SPENDING',
      optIn: true,
      defaultOff: true,
      currency: authority.currency,
      timezone: authority.timezone,
      revision: authority.revision,
      complete: snapshot.complete,
      totals: snapshot.totals,
      outstanding: snapshot.outstanding,
      budgets: snapshot.budgets,
      subscriptions: snapshot.subscriptions,
      outstandingCalls: snapshot.outstandingCalls,
      unresolvedCosts: snapshot.unresolvedCosts,
      operations: snapshot.operations,
      snapshot,
      promptReservationCount: records.length,
      outstandingPromptReservationCount: records.filter((record) => record.status === 'reserved').length,
      promptReservations: records.slice(-100).map((record) => clone(record)),
      executionReservationCount: Object.keys(executionReservations).length,
      outstandingExecutionReservationCount: Object.values(executionReservations).filter((record) => record.status === 'reserved').length,
      executionReservations: Object.values(executionReservations).slice(-100).map((record) => clone(record)),
      nightShiftSessions: clone(nightShiftSessions),
      policy: {
        optIn: true,
        defaultOff: true,
        paidFallback: 'disabled',
        unknownNeverZero: true,
        unknownBlocksPaid: true,
        stateKey: V7_SPENDING_STATE_KEY,
        integrity: 'sha256',
      },
    };
  }

  return {
    stateKey: V7_SPENDING_STATE_KEY,
    get enabled() { return enforcementEnabled; },
    get stateError() { return stateError; },
    get authority() { assertHealthy(); return authority; },
    // prompt dispatch gate
    reservePromptDispatch,
    preflightPromptDispatch,
    finalizePromptDispatch,
    releasePromptDispatch,
    sweepPromptReservations,
    // direct POST /api/v1/execute/:workItemId spending gate
    reserveDirectExecute,
    finalizeDirectExecute,
    releaseDirectExecute,
    recordAdmissionBlock,
    // Night Shift
    syncNightShiftSession,
    settledPromptCost,
    // owner read/config
    status,
    listBudgets,
    setBudget,
    listReservations,
    listReceipts,
    resolveUnknown,
    quarantineExpired,
    listBillingPermissions,
    grantBillingPermission,
    revokeBillingPermission,
    listUnattendedProfiles,
    setUnattendedProfile,
    listSubscriptions,
    setSubscription,
    // legacy /api/v1/v7/budget/* compatibility view (unified ON only; app.js
    // routes the legacy config/read routes here and rejects legacy hold writes)
    legacyBudget,
  };
}

export { SpendingAuthorityError };
