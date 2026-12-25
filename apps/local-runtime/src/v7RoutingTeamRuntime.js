// V7 B2/B3 runtime wiring — provider inventory/routing decisions + Auto Team
// planning/review over the canonical SQLite store.
//
// This adapter composes the already-merged pure modules:
//   packages/shall-product/src/providerRouting.js
//   packages/shall-product/src/autoTeam.js
//
// Durable state lives in two additive, versioned rows of the existing
// workforce_settings KV table (no migration):
//   'v7.routing.state.v1' -> { schema, version, revision, savedAt, digest, content }
//   'v7.team.state.v1'    -> { schema, version, revision, savedAt, digest, content }
//
// Limits (also in docs/implementation/workstreams/v7-routing-team-wiring.md):
//   - Decisions/plans NEVER dispatch work, call a provider, install anything,
//     spend money or grant runtime permissions. Assignment and handoff are
//     planning/ownership records only.
//   - A route decision is read-only: it never mutates provider state.
//   - Inventory/entitlement/metrics/status are owner-supplied observations;
//     this adapter does not probe providers and never infers entitlement from
//     a subscription or billing route (the pure module's explicit-observation
//     rules are kept intact).
//   - The digest is unkeyed SHA-256 tamper-evidence, not a MAC. Corrupt state
//     fails closed with HTTP 503 instead of being silently reset.
//   - Single-process / single SQLite connection serialization only. No
//     cross-process lock; every mutation requires the caller's expectedRevision
//     and fails with 409 when stale.
//   - All owner API surface is mounted under the existing central auth gate
//     (/api/v1/v7/...), so with auth configured signed-out is 401 and a
//     signed-in non-owner is 403.

import { createHash } from 'node:crypto';
import {
  INVENTORY_STATUSES, FAILURE_KINDS, PROVIDER_ROUTING_STATE_SCHEMA,
  ProviderRoutingError,
  normalizeInventoryEntry, buildProviderInventory,
  decideProviderRoute as pureDecideProviderRoute,
  recordRoutingOutcome as pureRecordRoutingOutcome,
  validateReconciledCheckpoint as pureValidateReconciledCheckpoint,
  planProviderHandoff as purePlanProviderHandoff,
} from '../../../packages/shall-product/src/providerRouting.js';
import {
  AUTO_TEAM_ROLES, WORKFLOW_KINDS, COMPLEXITIES, ROLE_CAPABILITIES, ROLE_DEFINITIONS,
  DEFAULT_TEAM_ENVELOPE, AutoTeamError,
  createWorkspaceTeamConfig, updateWorkspaceTeamConfig,
  buildTeamPlan, editPlan as pureEditPlan, updatePlanTask as pureUpdatePlanTask,
  assignPlan as pureAssignPlan, activatePlan as pureActivatePlan, schedulePlan as pureSchedulePlan,
  validatePlan as pureValidatePlan,
  createOwnershipState, grantOwnership as pureGrantOwnership, revokeOwnership as pureRevokeOwnership,
  transferOwnership as pureTransferOwnership, hasWriteAuthority, normalizeClaimPath,
  issueHandoff as pureIssueHandoff, validateHandoff as pureValidateHandoff,
  openReview as pureOpenReview, addFinding as pureAddFinding, resolveFinding as pureResolveFinding,
  resubmitReview as pureResubmitReview, decideReview as pureDecideReview,
} from '../../../packages/shall-product/src/autoTeam.js';
import {
  ProviderRoutingExplainError, parseRoutingExplainQuery, explainProviderRouting,
} from './providerRoutingExplain.js';
import { ProviderUpdatesError } from '../../../packages/shall-product/src/providerUpdates.js';
import {
  ProviderUpdatesPlanError, explainProviderUpdatesPlanFromUrl,
} from './providerUpdatesPlan.js';

export const V7_ROUTING_STATE_KEY = 'v7.routing.state.v1';
export const V7_ROUTING_STATE_SCHEMA = 'shall.v7Routing.state.v1';
export const V7_TEAM_STATE_KEY = 'v7.team.state.v1';
export const V7_TEAM_STATE_SCHEMA = 'shall.v7Team.state.v1';
export const V7_ROUTING_TEAM_STATE_VERSION = 1;

const OWNER_ACTOR = Object.freeze({ id: 'owner', kind: 'owner' });

const ROUTING_POLICY_KEYS = new Set([
  'enabledCandidateIds', 'allowedProviders', 'blockedProviders', 'allowedBillingRoutes',
  'localOnly', 'minQuality', 'preference', 'cooldownMs', 'maxRetries',
  'spendCapMinor', 'providerSpendCapsMinor', 'taskBudgetMinor',
]);
const ROUTING_REQUEST_KEYS = new Set([
  'mode', 'modelId', 'provider', 'preference', 'sensitivity', 'localOnly',
  'requiredCapabilities', 'requiredTools', 'contextTokens', 'memoryBudgetMb',
  'minQuality', 'budgetLimitMinor', 'estimatedTokens', 'excludeCandidateIds', 'continueFrom',
]);
const OUTCOME_KEYS = new Set([
  'candidateId', 'provider', 'outcome', 'kind', 'at', 'retryAt', 'retryAfterMs', 'message', 'costMinor',
]);
const ENTRY_STATE_KEYS = new Set(['status', 'failure', 'entitlement', 'lastCheckAt', 'metrics']);
const WORKFLOW_PATCH_KEYS = new Set(['manual', 'automatic', 'workflows', 'workspaceId']);
const PLAN_PATCH_KEYS = new Set(['goal', 'complexity', 'tasks', 'workflows', 'envelope']);
const AGENT_KEYS = new Set([
  'id', 'name', 'provider', 'capabilities', 'roles', 'tools', 'available', 'enabled',
  'costLimit', 'maxDelegationDepth', 'independent',
]);
const HANDOFF_BODY_EXCLUDED = new Set([
  'expectedRevision', 'planRevision', 'goal', 'goalRevision', 'plan', 'ownership', 'at',
]);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Deterministic canonical JSON for digests (sorted object keys, undefined dropped). */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : stableStringify(v))).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export class V7RoutingTeamError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message || code);
    this.name = 'V7RoutingTeamError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** HTTP status for errors thrown by this adapter or its pure modules. */
export function v7RoutingTeamErrorStatus(error) {
  if (error instanceof V7RoutingTeamError || error?.name === 'V7RoutingTeamError') {
    return Number.isInteger(error.status) ? error.status : 400;
  }
  const code = typeof error?.code === 'string' ? error.code : '';
  if (error instanceof ProviderRoutingError || error?.name === 'ProviderRoutingError') return 400;
  if (error instanceof ProviderRoutingExplainError || error?.name === 'ProviderRoutingExplainError') return 400;
  if (error instanceof ProviderUpdatesError || error?.name === 'ProviderUpdatesError') return 400;
  if (error instanceof ProviderUpdatesPlanError || error?.name === 'ProviderUpdatesPlanError') return 400;
  if (error instanceof AutoTeamError || error?.name === 'AutoTeamError') {
    if (code.includes('not-found')) return 404;
    if (code === 'plan/not-draft') return 409;
    if (code === 'plan/permission-escalation') return 403;
    if (code === 'plan/activation-requires-owner' || code === 'review/self-review-blocked'
      || code === 'review/self-approval-forbidden' || code === 'review/not-assigned-reviewer'
      || code === 'ownership/not-owner' || code === 'ownership/stale-token') return 403;
    return 400;
  }
  return 500;
}

export function createV7RoutingTeamRuntime({
  db,
  ownerUserId = null,
  now = () => Date.now(),
} = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new V7RoutingTeamError('v7/invalid-db', 'createV7RoutingTeamRuntime requires the canonical SQLite store', 500);
  }
  const clockNow = () => {
    const value = typeof now === 'function' ? now() : now;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
    if (typeof value === 'string' && value.trim()) {
      const ms = Date.parse(value);
      if (Number.isFinite(ms)) return ms;
    }
    throw new V7RoutingTeamError('v7/invalid-clock', 'the injected clock returned an invalid time', 500);
  };
  const nowIso = () => new Date(clockNow()).toISOString();
  const upsertSetting = db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);

  let ownerTenantId = null;
  if (ownerUserId) {
    try { ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerUserId)?.tenant_id ?? null; }
    catch { ownerTenantId = null; }
  }
  const sameTenant = (tenantId) => !ownerTenantId || tenantId === ownerTenantId;

  const fail = (code, message, status = 400, details = {}) => {
    throw new V7RoutingTeamError(code, message, status, details);
  };
  const onlyKeys = (body, allowed, code = 'v7/invalid-body-field') => {
    if (!isRecord(body)) fail('v7/invalid-body', 'a JSON object body is required', 400);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) fail(code, `unsupported field: ${key}`, 400);
    }
  };
  const requireExpectedRevision = (body, current, code = 'v7/revision-conflict') => {
    if (!isRecord(body)) fail('v7/invalid-body', 'a JSON object body is required', 400);
    const expected = body.expectedRevision;
    if (expected === undefined || expected === null) {
      fail('v7/revision-required', 'expectedRevision is required for this mutation', 400);
    }
    if (!Number.isInteger(expected) || expected < 1) {
      fail('v7/invalid-revision', 'expectedRevision must be a positive integer', 400);
    }
    if (expected !== current) {
      fail(code, `state revision ${expected} is stale; current revision is ${current}`, 409);
    }
  };
  const requirePlanRevision = (plan, value, { required = true } = {}) => {
    if (value === undefined || value === null) {
      if (required) fail('v7/plan-revision-required', 'planRevision is required for this mutation', 400);
      return;
    }
    if (!Number.isInteger(value) || value < 1) {
      fail('v7/invalid-plan-revision', 'planRevision must be a positive integer', 400);
    }
    if (plan.revision !== value) {
      fail('v7/plan-revision-conflict', `plan revision ${value} is stale; current revision is ${plan.revision}`, 409);
    }
  };

  // -------------------------------------------------------------------------
  // Routing state document
  // -------------------------------------------------------------------------
  const blankRuntime = () => ({
    schema: PROVIDER_ROUTING_STATE_SCHEMA,
    failures: {},
    attempts: {},
    spend: { totalMinor: 0, byProvider: {}, byCandidate: {} },
  });
  const canonicalRuntime = (raw) => {
    const invalid = (message) => fail('routing/invalid-runtime', message, 400);
    if (!isRecord(raw)) invalid('runtime must be an object');
    const unknown = Object.keys(raw).filter((key) => !['schema', 'failures', 'attempts', 'spend'].includes(key));
    if (unknown.length) invalid(`unsupported runtime field: ${unknown[0]}`);
    const failuresIn = raw.failures === undefined || raw.failures === null ? {} : raw.failures;
    if (!isRecord(failuresIn)) invalid('runtime.failures must be an object');
    const failures = {};
    for (const [id, failure] of Object.entries(failuresIn)) {
      if (!isRecord(failure)) invalid(`runtime.failures.${id} must be an object`);
      if (typeof failure.kind !== 'string' || !FAILURE_KINDS.includes(failure.kind)) {
        invalid(`runtime.failures.${id}.kind must be one of ${FAILURE_KINDS.join(', ')}`);
      }
      const clean = { kind: failure.kind };
      for (const key of ['at', 'retryAt']) {
        if (failure[key] === undefined || failure[key] === null) continue;
        if (typeof failure[key] !== 'string' && typeof failure[key] !== 'number') invalid(`runtime.failures.${id}.${key} must be an ISO timestamp`);
        const ms = new Date(failure[key]).getTime();
        if (!Number.isFinite(ms)) invalid(`runtime.failures.${id}.${key} must be a valid timestamp`);
        clean[key] = new Date(ms).toISOString();
      }
      if (failure.retryAfterMs !== undefined && failure.retryAfterMs !== null) {
        if (typeof failure.retryAfterMs !== 'number' || !Number.isFinite(failure.retryAfterMs) || failure.retryAfterMs < 0) {
          invalid(`runtime.failures.${id}.retryAfterMs must be a non-negative number`);
        }
        clean.retryAfterMs = failure.retryAfterMs;
      }
      if (failure.message !== undefined && failure.message !== null) {
        if (typeof failure.message !== 'string' || failure.message.length > 500) invalid(`runtime.failures.${id}.message must be a string of at most 500 chars`);
        clean.message = failure.message;
      }
      failures[id] = clean;
    }
    const attemptsIn = raw.attempts === undefined || raw.attempts === null ? {} : raw.attempts;
    if (!isRecord(attemptsIn)) invalid('runtime.attempts must be an object');
    const attempts = {};
    for (const [id, count] of Object.entries(attemptsIn)) {
      if (!Number.isInteger(count) || count < 0) invalid(`runtime.attempts.${id} must be a non-negative integer`);
      attempts[id] = count;
    }
    const spendIn = raw.spend === undefined || raw.spend === null ? {} : raw.spend;
    if (!isRecord(spendIn)) invalid('runtime.spend must be an object');
    const money = (value, field) => {
      if (value === undefined || value === null) return 0;
      if (!Number.isInteger(value) || value < 0) invalid(`${field} must be a non-negative integer minor-unit amount`);
      return value;
    };
    const mapOfMoney = (input, field) => {
      if (input === undefined || input === null) return {};
      if (!isRecord(input)) invalid(`runtime.spend.${field} must be an object`);
      const out = {};
      for (const [id, value] of Object.entries(input)) out[id] = money(value, `runtime.spend.${field}.${id}`);
      return out;
    };
    const spend = {
      totalMinor: money(spendIn.totalMinor, 'runtime.spend.totalMinor'),
      byProvider: mapOfMoney(spendIn.byProvider, 'byProvider'),
      byCandidate: mapOfMoney(spendIn.byCandidate, 'byCandidate'),
    };
    return { schema: PROVIDER_ROUTING_STATE_SCHEMA, failures, attempts, spend };
  };
  const validatePolicyShape = (policy) => {
    if (!isRecord(policy)) fail('provider_routing/invalid_policy', 'policy must be an object', 400);
    for (const key of Object.keys(policy)) {
      if (!ROUTING_POLICY_KEYS.has(key)) fail('provider_routing/invalid_policy', `unsupported policy field: ${key}`, 400);
    }
    return policy;
  };
  const validateRequestShape = (request) => {
    if (!isRecord(request)) fail('provider_routing/invalid_request', 'request must be an object', 400);
    for (const key of Object.keys(request)) {
      if (!ROUTING_REQUEST_KEYS.has(key)) fail('provider_routing/invalid_request', `unsupported request field: ${key}`, 400);
    }
    return request;
  };

  let routing = null;
  let routingError = null;
  let routingRevision = 0;
  let routingSavedAt = null;
  {
    let row = null;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_ROUTING_STATE_KEY) ?? null; }
    catch (error) { routingError = `persisted routing state is unreadable: ${error?.message ?? error}`; }
    if (!routingError && row) {
      try {
        const doc = JSON.parse(row.value_json);
        if (!isRecord(doc) || doc.schema !== V7_ROUTING_STATE_SCHEMA || doc.version !== V7_ROUTING_TEAM_STATE_VERSION) {
          throw new Error('unsupported routing state schema version');
        }
        if (!isRecord(doc.content)) throw new Error('routing state has no content');
        if (!Number.isInteger(doc.revision) || doc.revision < 1) throw new Error('routing state has an invalid revision');
        if (doc.digest !== sha256Hex(stableStringify(doc.content))) throw new Error('routing state digest mismatch');
        if (!Array.isArray(doc.content.inventory)) throw new Error('routing state inventory must be an array');
        const inventory = doc.content.inventory.map((entry, index) => normalizeInventoryEntry(entry, index));
        const runtime = canonicalRuntime(doc.content.runtime);
        if (!isRecord(doc.content.policy)) throw new Error('routing state policy must be an object');
        validatePolicyShape(doc.content.policy);
        routing = { inventory, runtime, policy: clone(doc.content.policy) };
        routingRevision = doc.revision;
        routingSavedAt = typeof doc.savedAt === 'string' ? doc.savedAt : null;
      } catch (error) {
        routing = null;
        routingError = `persisted routing state is invalid: ${error?.message ?? error}`;
      }
    }
  }

  function persistRouting(nextContent) {
    const revision = routingRevision + 1;
    const savedAt = nowIso();
    const doc = {
      schema: V7_ROUTING_STATE_SCHEMA,
      version: V7_ROUTING_TEAM_STATE_VERSION,
      revision,
      savedAt,
      digest: sha256Hex(stableStringify(nextContent)),
      content: nextContent,
    };
    upsertSetting.run(V7_ROUTING_STATE_KEY, JSON.stringify(doc), savedAt);
    routing = nextContent;
    routingRevision = revision;
    routingSavedAt = savedAt;
    return { revision, savedAt };
  }
  if (!routingError && !routing) {
    try {
      routing = { inventory: [], runtime: blankRuntime(), policy: {} };
      persistRouting(routing);
    } catch (error) {
      routing = null;
      routingError = `routing state could not be initialized: ${error?.message ?? error}`;
    }
  }
  function assertRoutingHealthy() {
    if (routingError || !routing) {
      throw new V7RoutingTeamError('v7/routing-state-unreadable', routingError ?? 'routing state is unavailable', 503);
    }
  }

  // -------------------------------------------------------------------------
  // Team state document
  // -------------------------------------------------------------------------
  const blankTeam = () => ({
    workspaces: {},
    plans: {},
    ownership: {},
    handoffs: [],
    reviews: {},
    reviewPlans: {},
    agents: [],
  });
  let team = null;
  let teamError = null;
  let teamRevision = 0;
  let teamSavedAt = null;
  {
    let row = null;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_TEAM_STATE_KEY) ?? null; }
    catch (error) { teamError = `persisted team state is unreadable: ${error?.message ?? error}`; }
    if (!teamError && row) {
      try {
        const doc = JSON.parse(row.value_json);
        if (!isRecord(doc) || doc.schema !== V7_TEAM_STATE_SCHEMA || doc.version !== V7_ROUTING_TEAM_STATE_VERSION) {
          throw new Error('unsupported team state schema version');
        }
        if (!isRecord(doc.content)) throw new Error('team state has no content');
        if (!Number.isInteger(doc.revision) || doc.revision < 1) throw new Error('team state has an invalid revision');
        if (doc.digest !== sha256Hex(stableStringify(doc.content))) throw new Error('team state digest mismatch');
        const content = doc.content;
        for (const field of ['workspaces', 'plans', 'ownership', 'reviews', 'reviewPlans']) {
          if (!isRecord(content[field])) throw new Error(`team state ${field} must be an object`);
        }
        if (!Array.isArray(content.handoffs)) throw new Error('team state handoffs must be an array');
        if (!Array.isArray(content.agents)) throw new Error('team state agents must be an array');
        team = clone(content);
        teamRevision = doc.revision;
        teamSavedAt = typeof doc.savedAt === 'string' ? doc.savedAt : null;
      } catch (error) {
        team = null;
        teamError = `persisted team state is invalid: ${error?.message ?? error}`;
      }
    }
  }
  function persistTeam(nextContent) {
    const revision = teamRevision + 1;
    const savedAt = nowIso();
    const doc = {
      schema: V7_TEAM_STATE_SCHEMA,
      version: V7_ROUTING_TEAM_STATE_VERSION,
      revision,
      savedAt,
      digest: sha256Hex(stableStringify(nextContent)),
      content: nextContent,
    };
    upsertSetting.run(V7_TEAM_STATE_KEY, JSON.stringify(doc), savedAt);
    team = nextContent;
    teamRevision = revision;
    teamSavedAt = savedAt;
    return { revision, savedAt };
  }
  if (!teamError && !team) {
    try {
      team = blankTeam();
      persistTeam(team);
    } catch (error) {
      team = null;
      teamError = `team state could not be initialized: ${error?.message ?? error}`;
    }
  }
  function assertTeamHealthy() {
    if (teamError || !team) {
      throw new V7RoutingTeamError('v7/team-state-unreadable', teamError ?? 'team state is unavailable', 503);
    }
  }

  // -------------------------------------------------------------------------
  // Owner-tenant workspace scope (fail closed; no foreign workspace lookup)
  // -------------------------------------------------------------------------
  function assertWorkspaceInOwnerTenant(rawWorkspaceId) {
    if (typeof rawWorkspaceId !== 'string' || !rawWorkspaceId.trim() || rawWorkspaceId.length > 200) {
      fail('v7/invalid-workspace', 'workspaceId must be a non-empty string (max 200 chars)', 400);
    }
    const workspaceId = rawWorkspaceId.trim();
    let row = null;
    try {
      row = db.prepare(`SELECT w.id, o.tenant_id FROM workspaces w
        JOIN organizations o ON o.id = w.org_id WHERE w.id = ?`).get(workspaceId) ?? null;
    } catch { row = null; }
    if (!row || !sameTenant(row.tenant_id)) {
      fail('v7/team/workspace-not-found', `workspace "${workspaceId}" is not available to the owner`, 404);
    }
    return row.id;
  }

  function assertPlanExists(planId, { workspaceId } = {}) {
    if (typeof planId !== 'string' || !planId.trim()) fail('v7/plan-id-required', 'plan id is required', 400);
    assertTeamHealthy();
    const plan = team.plans[planId];
    if (!plan || typeof plan !== 'object') fail('v7/team-plan-not-found', `plan "${planId}" was not found`, 404);
    if (workspaceId !== undefined && workspaceId !== null && workspaceId !== '') {
      const scopedWorkspace = assertWorkspaceInOwnerTenant(workspaceId);
      if (plan.workspaceId !== scopedWorkspace) {
        fail('v7/team-plan-not-found', `plan "${planId}" was not found in workspace "${scopedWorkspace}"`, 404);
      }
    }
    assertWorkspaceInOwnerTenant(plan.workspaceId);
    return plan;
  }

  function actorFor(body) {
    if (body.editor === undefined || body.editor === null) return OWNER_ACTOR;
    if (typeof body.editor !== 'string' || !body.editor.trim() || body.editor.length > 200) {
      fail('v7/invalid-editor', 'editor must be a non-empty agent id string (max 200 chars)', 400);
    }
    // A caller-supplied identity is never authority: it marks a non-owner
    // planning edit, which can never change the envelope or workflow refs.
    return { id: body.editor.trim(), kind: 'agent' };
  }

  function validateAgentRegistry(agents) {
    if (!Array.isArray(agents)) fail('assignment/agents-required', 'agents must be an array', 400);
    if (agents.length > 500) fail('v7/team/too-many-agents', 'at most 500 planning agents may be registered', 400);
    const seen = new Set();
    const out = [];
    for (let i = 0; i < agents.length; i += 1) {
      const raw = agents[i];
      if (!isRecord(raw)) fail('assignment/invalid-agent', `agents[${i}] must be an object`, 400);
      for (const key of Object.keys(raw)) {
        if (!AGENT_KEYS.has(key)) fail('assignment/invalid-agent', `agents[${i}] has unsupported field: ${key}`, 400);
      }
      if (typeof raw.id !== 'string' || !raw.id.trim() || raw.id.length > 200) {
        fail('assignment/agent-id-required', `agents[${i}].id is required`, 400);
      }
      const id = raw.id.trim();
      if (seen.has(id)) fail('assignment/duplicate-agent', `duplicate agent id: ${id}`, 400);
      seen.add(id);
      const clean = { id };
      if (raw.name !== undefined) {
        if (typeof raw.name !== 'string' || !raw.name.trim()) fail('assignment/invalid-agent', `agents[${i}].name must be a non-empty string`, 400);
        clean.name = raw.name.trim();
      }
      if (raw.provider !== undefined && raw.provider !== null) {
        if (typeof raw.provider !== 'string' || !raw.provider.trim()) fail('assignment/invalid-agent', `agents[${i}].provider must be a non-empty string`, 400);
        clean.provider = raw.provider.trim();
      }
      for (const field of ['capabilities', 'tools']) {
        if (raw[field] === undefined || raw[field] === null) { if (field === 'capabilities') clean.capabilities = []; continue; }
        if (!Array.isArray(raw[field]) || raw[field].some((v) => typeof v !== 'string' || !v.trim() || v.length > 200)) {
          fail('assignment/invalid-agent', `agents[${i}].${field} must be an array of non-empty strings`, 400);
        }
        clean[field] = [...new Set(raw[field].map((v) => v.trim()))];
      }
      if (raw.roles !== undefined && raw.roles !== null) {
        if (!Array.isArray(raw.roles) || raw.roles.some((role) => !AUTO_TEAM_ROLES.includes(role))) {
          fail('assignment/invalid-roles', `agents[${i}].roles must be an array of known roles`, 400);
        }
        clean.roles = [...new Set(raw.roles)];
      } else {
        clean.roles = null;
      }
      if (raw.available !== undefined && typeof raw.available !== 'boolean') fail('assignment/invalid-agent', `agents[${i}].available must be a boolean`, 400);
      if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') fail('assignment/invalid-agent', `agents[${i}].enabled must be a boolean`, 400);
      if (raw.available !== undefined) clean.available = raw.available;
      if (raw.enabled !== undefined) clean.enabled = raw.enabled;
      if (raw.costLimit !== undefined && raw.costLimit !== null) {
        if (typeof raw.costLimit !== 'number' || !Number.isFinite(raw.costLimit) || raw.costLimit < 0) {
          fail('assignment/invalid-cost-limit', `agents[${i}].costLimit must be a finite non-negative number`, 400);
        }
        clean.costLimit = raw.costLimit;
      }
      if (raw.maxDelegationDepth !== undefined && raw.maxDelegationDepth !== null) {
        if (!Number.isInteger(raw.maxDelegationDepth) || raw.maxDelegationDepth < 0) {
          fail('assignment/invalid-delegation-depth', `agents[${i}].maxDelegationDepth must be a non-negative integer`, 400);
        }
        clean.maxDelegationDepth = raw.maxDelegationDepth;
      }
      if (raw.independent !== undefined) {
        if (typeof raw.independent !== 'boolean') fail('assignment/invalid-agent', `agents[${i}].independent must be a boolean`, 400);
        clean.independent = raw.independent;
      }
      out.push(clean);
    }
    return out;
  }

  function assertResourcesWithinPlanWriteScope(plan, resources) {
    if (!Array.isArray(resources)) fail('ownership/resources-required', 'resources must be an array', 400);
    const writeFiles = [];
    for (const task of Array.isArray(plan.tasks) ? plan.tasks : []) {
      for (const file of Array.isArray(task.writeFiles) ? task.writeFiles : []) {
        const normalized = normalizeClaimPath(file);
        if (normalized !== null && !writeFiles.includes(normalized)) writeFiles.push(normalized);
      }
    }
    for (const raw of resources) {
      const resource = normalizeClaimPath(raw);
      if (resource === null) fail('ownership/invalid-resource', `invalid resource path: ${String(raw)}`, 400);
      if (!writeFiles.some((file) => file === resource || file.startsWith(`${resource}/`))) {
        fail('ownership/resource-outside-plan-write-scope', `resource "${resource}" is outside every task writeFiles scope in this plan`, 400);
      }
    }
  }

  function taskWriteResources(plan, taskId, resources) {
    const task = (Array.isArray(plan.tasks) ? plan.tasks : []).find((t) => t.id === taskId);
    if (!task) return; // the pure module reports handoff/task-not-found
    const writeFiles = (Array.isArray(task.writeFiles) ? task.writeFiles : [])
      .map((file) => normalizeClaimPath(file)).filter((file) => file !== null);
    for (const raw of resources) {
      const resource = normalizeClaimPath(raw);
      if (resource === null) fail('ownership/invalid-resource', `invalid resource path: ${String(raw)}`, 400);
      if (!writeFiles.some((file) => file === resource || file.startsWith(`${resource}/`))) {
        fail('ownership/resource-outside-task-write-scope', `resource "${resource}" is outside task ${task.id} writeFiles`, 400);
      }
    }
  }

  function resolveReviewer(reviewerInput) {
    if (reviewerInput === undefined || reviewerInput === null) return null;
    let id = null;
    if (typeof reviewerInput === 'string') id = reviewerInput.trim();
    else if (isRecord(reviewerInput) && typeof reviewerInput.id === 'string') id = reviewerInput.id.trim();
    if (!id) fail('review/invalid-reviewer', 'reviewer must be an id string, { id } or null', 400);
    const entry = team.agents.find((agent) => agent.id === id) ?? null;
    if (!entry) {
      // Unknown reviewer: fail closed as unavailable; caller-supplied
      // independent/available flags are never trusted.
      return { id, independent: false, available: false, provider: null };
    }
    const hasReviewRole = (Array.isArray(entry.roles) && entry.roles.includes('reviewer'))
      || (Array.isArray(entry.capabilities) && entry.capabilities.includes(ROLE_CAPABILITIES.reviewer));
    return {
      id: entry.id,
      independent: entry.independent !== false && hasReviewRole,
      available: entry.available !== false && entry.enabled !== false,
      provider: entry.provider ?? null,
    };
  }

  // =========================================================================
  // Owner API: B2 provider routing
  // =========================================================================
  const routingStatus = () => {
    assertRoutingHealthy();
    return {
      ok: true,
      schema: V7_ROUTING_STATE_SCHEMA,
      stateKey: V7_ROUTING_STATE_KEY,
      version: V7_ROUTING_TEAM_STATE_VERSION,
      revision: routingRevision,
      savedAt: routingSavedAt,
      inventoryCount: routing.inventory.length,
      policy: clone(routing.policy),
      runtime: clone(routing.runtime),
    };
  };

  const getRoutingInventory = () => {
    assertRoutingHealthy();
    const view = buildProviderInventory(routing.inventory);
    return { revision: routingRevision, savedAt: routingSavedAt, inventory: view };
  };

  const getRoutingEntry = (id) => {
    assertRoutingHealthy();
    const entry = routing.inventory.find((candidate) => candidate.id === id);
    if (!entry) fail('v7/routing-entry-not-found', `provider inventory entry "${id}" was not found`, 404);
    const view = buildProviderInventory([entry]);
    return { revision: routingRevision, entry: view.entries[0], statuses: view.entries[0].statuses };
  };

  const replaceRoutingInventory = (body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'entries']));
    requireExpectedRevision(body, routingRevision);
    if (!Array.isArray(body.entries)) fail('provider_routing/invalid_inventory', 'entries must be an array', 400);
    // buildProviderInventory validates and (critically) keeps entitlement an
    // explicit observation: an omitted remote entitlement stays unknown.
    const view = buildProviderInventory(body.entries);
    const inventory = view.entries.map((entry) => normalizeInventoryEntry(entry));
    const saved = persistRouting({ ...routing, inventory });
    return { revision: saved.revision, savedAt: saved.savedAt, inventory: buildProviderInventory(inventory) };
  };

  const putRoutingEntry = (id, body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'entry']));
    requireExpectedRevision(body, routingRevision);
    if (!isRecord(body.entry)) fail('provider_routing/invalid_inventory', 'entry must be an object', 400);
    if (body.entry.id !== id) fail('v7/routing-entry-id-mismatch', 'the entry id must match the path id', 400);
    const normalized = normalizeInventoryEntry(body.entry);
    const index = routing.inventory.findIndex((candidate) => candidate.id === id);
    const inventory = [...routing.inventory];
    if (index >= 0) inventory[index] = normalized; else inventory.push(normalized);
    const saved = persistRouting({ ...routing, inventory });
    const view = buildProviderInventory([normalized]);
    return { revision: saved.revision, savedAt: saved.savedAt, entry: view.entries[0], created: index < 0 };
  };

  const patchRoutingEntryState = (id, body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['expectedRevision', ...ENTRY_STATE_KEYS]));
    requireExpectedRevision(body, routingRevision);
    const index = routing.inventory.findIndex((candidate) => candidate.id === id);
    if (index < 0) fail('v7/routing-entry-not-found', `provider inventory entry "${id}" was not found`, 404);
    const existing = clone(routing.inventory[index]);
    for (const key of Object.keys(body)) {
      if (key === 'expectedRevision') continue;
      if (key === 'status') {
        if (!isRecord(body.status)) fail('provider_routing/invalid_inventory', 'status must be an object of boolean flags', 400);
        for (const [flag, value] of Object.entries(body.status)) {
          if (!INVENTORY_STATUSES.includes(flag)) fail('provider_routing/invalid_inventory', `unknown inventory status flag: ${flag}`, 400);
          if (typeof value !== 'boolean') fail('provider_routing/invalid_inventory', `status.${flag} must be a boolean`, 400);
        }
        existing.status = { ...existing.status, ...body.status };
      } else if (key === 'metrics') {
        if (!isRecord(body.metrics)) fail('provider_routing/invalid_inventory', 'metrics must be an object', 400);
        existing.metrics = { ...(isRecord(existing.metrics) ? existing.metrics : {}), ...body.metrics };
      } else if (key === 'entitlement') {
        existing.entitlement = body.entitlement === null ? null : body.entitlement;
      } else {
        existing[key] = body[key];
      }
    }
    const normalized = normalizeInventoryEntry(existing);
    const inventory = [...routing.inventory];
    inventory[index] = normalized;
    const saved = persistRouting({ ...routing, inventory });
    const view = buildProviderInventory([normalized]);
    return { revision: saved.revision, savedAt: saved.savedAt, entry: view.entries[0], statuses: view.entries[0].statuses };
  };

  const getRoutingRuntime = () => {
    assertRoutingHealthy();
    return { revision: routingRevision, runtime: clone(routing.runtime) };
  };

  const putRoutingRuntime = (body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'runtime']));
    requireExpectedRevision(body, routingRevision);
    const runtime = canonicalRuntime(body.runtime);
    // Also ask the pure module to accept the runtime (same validator the
    // decision uses); invalid timestamps etc. fail loudly before persisting.
    pureDecideProviderRoute({
      inventory: routing.inventory, request: {}, policy: routing.policy, runtime, now: nowIso(),
    });
    const saved = persistRouting({ ...routing, runtime });
    return { revision: saved.revision, savedAt: saved.savedAt, runtime: clone(runtime) };
  };

  const recordRoutingOutcome = (body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'event']));
    requireExpectedRevision(body, routingRevision);
    if (!isRecord(body.event)) fail('provider_routing/invalid_outcome', 'event must be an object', 400);
    for (const key of Object.keys(body.event)) {
      if (!OUTCOME_KEYS.has(key)) fail('provider_routing/invalid_outcome', `unsupported event field: ${key}`, 400);
    }
    const event = { ...body.event, at: body.event.at === undefined || body.event.at === null ? nowIso() : body.event.at };
    const runtime = pureRecordRoutingOutcome(routing.runtime, event);
    const cleanRuntime = canonicalRuntime(runtime);
    const saved = persistRouting({ ...routing, runtime: cleanRuntime });
    return {
      revision: saved.revision,
      savedAt: saved.savedAt,
      runtime: clone(cleanRuntime),
      event: { candidateId: event.candidateId, provider: event.provider, outcome: event.outcome },
    };
  };

  const getRoutingPolicy = () => {
    assertRoutingHealthy();
    return { revision: routingRevision, policy: clone(routing.policy) };
  };

  const putRoutingPolicy = (body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'policy']));
    requireExpectedRevision(body, routingRevision);
    const policy = validatePolicyShape(body.policy);
    // Pure policy validation (types, allowed preferences, caps...). A policy
    // is never allowed to silently drop unknown keys (checked above).
    pureDecideProviderRoute({
      inventory: routing.inventory, request: {}, policy, runtime: routing.runtime, now: nowIso(),
    });
    const saved = persistRouting({ ...routing, policy: clone(policy) });
    return { revision: saved.revision, savedAt: saved.savedAt, policy: clone(policy) };
  };

  const decideRoute = (body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['request', 'policy', 'runtime', 'now']));
    const request = validateRequestShape(body.request === undefined ? {} : body.request);
    const policy = body.policy === undefined ? routing.policy : validatePolicyShape(body.policy);
    const runtimeInput = body.runtime === undefined ? routing.runtime : canonicalRuntime(body.runtime);
    const nowInput = body.now === undefined || body.now === null ? nowIso() : body.now;
    // Read-only: no state is written, no provider is called, and no runtime
    // attempt/spend is recorded. The caller records measured outcomes through
    // POST /api/v1/v7/routing/outcomes explicitly.
    return pureDecideProviderRoute({
      inventory: routing.inventory, request, policy, runtime: runtimeInput, now: nowInput,
    });
  };

  const explainRoute = (rawUrl) => {
    assertRoutingHealthy();
    let url;
    try { url = new URL(rawUrl); } catch {
      fail('routing_explain/invalid_url', 'a valid absolute request URL is required', 400);
    }
    const parsed = parseRoutingExplainQuery(url.search);
    // Read-only: uses the persisted inventory/policy/runtime and the injected
    // clock (unless the bounded query supplies an explicit deterministic now).
    // Nothing is persisted and no provider is called.
    return explainProviderRouting({
      inventory: routing.inventory, policy: routing.policy, runtime: routing.runtime,
      request: parsed.request, now: parsed.now === null ? nowIso() : parsed.now,
    });
  };

  const explainUpdatePlan = (rawUrl) => explainProviderUpdatesPlanFromUrl(rawUrl, { now: nowIso() });

  const validateCheckpoint = (body) => {
    onlyKeys(body, new Set(['checkpoint', 'now']));
    const nowInput = body.now === undefined || body.now === null ? nowIso() : body.now;
    return pureValidateReconciledCheckpoint(body.checkpoint, { now: nowInput });
  };

  const planProviderHandoff = (body) => {
    assertRoutingHealthy();
    onlyKeys(body, new Set(['checkpoint', 'fromCandidateId', 'request', 'policy', 'runtime', 'now']));
    const request = validateRequestShape(body.request === undefined ? {} : body.request);
    const policy = body.policy === undefined ? routing.policy : validatePolicyShape(body.policy);
    const runtimeInput = body.runtime === undefined ? routing.runtime : canonicalRuntime(body.runtime);
    const nowInput = body.now === undefined || body.now === null ? nowIso() : body.now;
    if (typeof body.fromCandidateId !== 'string' || !body.fromCandidateId.trim()) {
      fail('provider_routing/invalid_handoff', 'fromCandidateId is required', 400);
    }
    return purePlanProviderHandoff({
      checkpoint: body.checkpoint,
      fromCandidateId: body.fromCandidateId,
      inventory: routing.inventory,
      request,
      policy,
      runtime: runtimeInput,
      now: nowInput,
    });
  };

  // =========================================================================
  // Owner API: B3 Auto Team
  // =========================================================================
  const teamStatus = () => {
    assertTeamHealthy();
    const plans = Object.values(team.plans);
    return {
      ok: true,
      schema: V7_TEAM_STATE_SCHEMA,
      stateKey: V7_TEAM_STATE_KEY,
      version: V7_ROUTING_TEAM_STATE_VERSION,
      revision: teamRevision,
      savedAt: teamSavedAt,
      counts: {
        workspaces: Object.keys(team.workspaces).length,
        plans: plans.length,
        activePlans: plans.filter((plan) => plan.status === 'active').length,
        ownerships: Object.keys(team.ownership).length,
        handoffs: team.handoffs.length,
        reviews: Object.keys(team.reviews).length,
        agents: team.agents.length,
      },
      roles: [...AUTO_TEAM_ROLES],
      workflowKinds: [...WORKFLOW_KINDS],
      complexities: [...COMPLEXITIES],
      defaultEnvelope: clone(DEFAULT_TEAM_ENVELOPE),
      roleDefinitions: clone(ROLE_DEFINITIONS),
    };
  };

  const listWorkspaces = () => {
    assertTeamHealthy();
    const workspaces = Object.values(team.workspaces)
      .filter((config) => {
        try { return assertWorkspaceInOwnerTenant(config.workspaceId) === config.workspaceId; } catch { return false; }
      })
      .sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0));
    return { revision: teamRevision, workspaces: clone(workspaces) };
  };

  const getWorkspaceConfig = (workspaceId) => {
    assertTeamHealthy();
    const id = assertWorkspaceInOwnerTenant(workspaceId);
    const config = team.workspaces[id];
    if (!config) fail('v7/team/workspace-config-not-found', `workspace "${id}" has no team template config`, 404);
    return { revision: teamRevision, workspaceId: id, config: clone(config) };
  };

  const createWorkspaceConfig = (body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'workspaceId', 'manual', 'automatic', 'workflows', 'templates']));
    requireExpectedRevision(body, teamRevision);
    const workspaceId = assertWorkspaceInOwnerTenant(body.workspaceId);
    if (team.workspaces[workspaceId]) fail('v7/team/workspace-config-exists', `workspace "${workspaceId}" already has a team template config`, 409);
    let config;
    try {
      config = createWorkspaceTeamConfig({
        workspaceId,
        manual: body.manual, automatic: body.automatic, workflows: body.workflows, templates: body.templates,
      });
    } catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, 400, error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, workspaces: { ...team.workspaces, [workspaceId]: config } });
    return { revision: saved.revision, savedAt: saved.savedAt, workspaceId, config: clone(config) };
  };

  const updateWorkspaceConfig = (workspaceId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'patch']));
    requireExpectedRevision(body, teamRevision);
    const id = assertWorkspaceInOwnerTenant(workspaceId);
    const existing = team.workspaces[id];
    if (!existing) fail('v7/team/workspace-config-not-found', `workspace "${id}" has no team template config`, 404);
    const patch = body.patch;
    if (!isRecord(patch)) fail('v7/team/workspace-invalid-patch', 'patch must be an object', 400);
    for (const key of Object.keys(patch)) {
      if (!WORKFLOW_PATCH_KEYS.has(key)) fail('v7/team/workspace-invalid-patch', `unsupported workspace patch field: ${key}`, 400);
    }
    let config;
    try { config = updateWorkspaceTeamConfig(existing, patch); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, 400, error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, workspaces: { ...team.workspaces, [id]: config } });
    return { revision: saved.revision, savedAt: saved.savedAt, workspaceId: id, config: clone(config) };
  };

  const deleteWorkspaceConfig = (workspaceId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision']));
    requireExpectedRevision(body, teamRevision);
    const id = assertWorkspaceInOwnerTenant(workspaceId);
    if (!team.workspaces[id]) fail('v7/team/workspace-config-not-found', `workspace "${id}" has no team template config`, 404);
    const planInWorkspace = Object.values(team.plans).find((plan) => plan.workspaceId === id);
    if (planInWorkspace) {
      fail('v7/team/workspace-in-use', `workspace "${id}" still has plan "${planInWorkspace.id}"`, 409);
    }
    const workspaces = { ...team.workspaces };
    delete workspaces[id];
    const saved = persistTeam({ ...team, workspaces });
    return { revision: saved.revision, savedAt: saved.savedAt, workspaceId: id, removed: true };
  };

  const listAgents = () => {
    assertTeamHealthy();
    return { revision: teamRevision, agents: clone(team.agents) };
  };

  const putAgents = (body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'agents']));
    requireExpectedRevision(body, teamRevision);
    const agents = validateAgentRegistry(body.agents);
    const saved = persistTeam({ ...team, agents });
    return { revision: saved.revision, savedAt: saved.savedAt, agents: clone(agents) };
  };

  const listPlans = (query = {}) => {
    assertTeamHealthy();
    let workspaceId = null;
    if (query.workspaceId !== undefined && query.workspaceId !== null && query.workspaceId !== '') {
      workspaceId = assertWorkspaceInOwnerTenant(query.workspaceId);
    }
    const plans = Object.values(team.plans)
      .filter((plan) => (workspaceId === null ? true : plan.workspaceId === workspaceId))
      .filter((plan) => {
        try { return assertWorkspaceInOwnerTenant(plan.workspaceId) === plan.workspaceId; } catch { return false; }
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { revision: teamRevision, workspaceId, plans: clone(plans) };
  };

  const getPlan = (planId, query = {}) => {
    const plan = assertPlanExists(planId, { workspaceId: query.workspaceId });
    const reviews = Object.entries(team.reviewPlans)
      .filter(([, boundPlanId]) => boundPlanId === planId)
      .map(([reviewId]) => clone(team.reviews[reviewId]))
      .filter(Boolean);
    return {
      revision: teamRevision,
      plan: clone(plan),
      ownership: clone(team.ownership[planId] ?? null),
      handoffs: clone(team.handoffs.filter((handoff) => handoff.planId === planId)),
      reviews,
    };
  };

  const createPlan = (body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set([
      'expectedRevision', 'workspaceId', 'planId', 'goal', 'template', 'complexity',
      'workflows', 'envelope', 'tasks',
    ]));
    requireExpectedRevision(body, teamRevision);
    const workspaceId = assertWorkspaceInOwnerTenant(body.workspaceId);
    const workspaceConfig = team.workspaces[workspaceId];
    if (!workspaceConfig) {
      fail('v7/team/workspace-config-required', `workspace "${workspaceId}" needs a team template config before planning`, 404);
    }
    if (body.planId !== undefined && (typeof body.planId !== 'string' || !body.planId.trim() || body.planId.length > 200)) {
      fail('plan/id-invalid', 'planId must be a non-empty string (max 200 chars)', 400);
    }
    let plan;
    try {
      plan = buildTeamPlan({
        workspaceId,
        planId: body.planId,
        goal: body.goal,
        template: body.template,
        complexity: body.complexity,
        workflows: body.workflows,
        envelope: body.envelope,
        tasks: body.tasks,
        workspaceConfig,
        at: nowIso(),
        createdBy: 'owner',
      });
    } catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, 400, error.details ?? {});
      throw error;
    }
    if (team.plans[plan.id]) fail('v7/team-plan-exists', `plan "${plan.id}" already exists`, 409);
    const ownership = createOwnershipState({ planId: plan.id });
    const saved = persistTeam({
      ...team,
      plans: { ...team.plans, [plan.id]: plan },
      ownership: { ...team.ownership, [plan.id]: ownership },
    });
    return { revision: saved.revision, savedAt: saved.savedAt, plan: clone(plan), ownership: clone(ownership) };
  };

  const editPlan = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'planRevision', 'patch', 'editor']));
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    requirePlanRevision(plan, body.planRevision);
    const patch = body.patch;
    if (!isRecord(patch)) fail('plan/invalid-edit', 'patch must be an object', 400);
    for (const key of Object.keys(patch)) {
      if (!PLAN_PATCH_KEYS.has(key)) fail('plan/invalid-edit', `unsupported plan edit field: ${key}`, 400);
    }
    const actor = actorFor(body);
    let next;
    try { next = pureEditPlan(plan, patch, { actor, at: nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, plans: { ...team.plans, [planId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, plan: clone(next) };
  };

  const updatePlanTask = (planId, taskId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'planRevision', 'task', 'editor']));
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    requirePlanRevision(plan, body.planRevision);
    if (!isRecord(body.task)) fail('plan/invalid-edit', 'task must be an object', 400);
    const actor = actorFor(body);
    let next;
    try { next = pureUpdatePlanTask(plan, taskId, body.task, { actor, at: nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, plans: { ...team.plans, [planId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, plan: clone(next) };
  };

  const assignPlan = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'planRevision', 'agents', 'at']));
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    requirePlanRevision(plan, body.planRevision);
    let agents;
    if (body.agents !== undefined) agents = validateAgentRegistry(body.agents);
    else agents = team.agents;
    if (!Array.isArray(agents) || agents.length === 0) {
      fail('assignment/agents-required', 'register planning agents first or pass agents explicitly', 400);
    }
    const at = body.at === undefined || body.at === null ? nowIso() : body.at;
    let result;
    try { result = pureAssignPlan(plan, { agents, at, actor: { id: 'owner', kind: 'owner' } }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, plans: { ...team.plans, [planId]: result.plan } });
    return {
      revision: saved.revision, savedAt: saved.savedAt, plan: clone(result.plan),
      assignments: clone(result.assignments), unassigned: clone(result.unassigned),
    };
  };

  const activatePlan = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'planRevision', 'at']));
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    requirePlanRevision(plan, body.planRevision);
    const at = body.at === undefined || body.at === null ? nowIso() : body.at;
    let next;
    try { next = pureActivatePlan(plan, { actor: OWNER_ACTOR, at }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, plans: { ...team.plans, [planId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, plan: clone(next) };
  };

  const schedulePlan = (planId, body = {}) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['planRevision']));
    const plan = assertPlanExists(planId);
    requirePlanRevision(plan, body.planRevision, { required: false });
    try { return pureSchedulePlan(plan); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
  };

  const validatePlan = (planId, body = {}) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['requireOwners']));
    const plan = assertPlanExists(planId);
    const result = pureValidatePlan(plan, { requireOwners: body.requireOwners === true });
    return { planId, planRevision: plan.revision, ...result };
  };

  const getOwnership = (planId) => {
    assertTeamHealthy();
    assertPlanExists(planId);
    const ownership = team.ownership[planId];
    if (!ownership) fail('v7/team-ownership-not-found', `plan "${planId}" has no ownership state`, 404);
    return { revision: teamRevision, planId, ownership: clone(ownership) };
  };

  const grantOwnership = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'owner', 'resources', 'at']));
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    const ownership = team.ownership[planId];
    if (!ownership) fail('v7/team-ownership-not-found', `plan "${planId}" has no ownership state`, 404);
    assertResourcesWithinPlanWriteScope(plan, body.resources);
    let result;
    try { result = pureGrantOwnership(ownership, { owner: body.owner, resources: body.resources, at: body.at ?? nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, ownership: { ...team.ownership, [planId]: result.state } });
    return {
      revision: saved.revision, savedAt: saved.savedAt, ownership: clone(result.state),
      grants: clone(result.grants), displaced: clone(result.displaced),
    };
  };

  const transferOwnership = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'from', 'to', 'resources', 'at']));
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    const ownership = team.ownership[planId];
    if (!ownership) fail('v7/team-ownership-not-found', `plan "${planId}" has no ownership state`, 404);
    assertResourcesWithinPlanWriteScope(plan, body.resources);
    let result;
    try { result = pureTransferOwnership(ownership, { from: body.from, to: body.to, resources: body.resources, at: body.at ?? nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, ownership: { ...team.ownership, [planId]: result.state } });
    return {
      revision: saved.revision, savedAt: saved.savedAt, ownership: clone(result.state),
      grants: clone(result.grants), invalidated: clone(result.invalidated),
    };
  };

  const revokeOwnership = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'resources', 'at']));
    requireExpectedRevision(body, teamRevision);
    assertPlanExists(planId);
    const ownership = team.ownership[planId];
    if (!ownership) fail('v7/team-ownership-not-found', `plan "${planId}" has no ownership state`, 404);
    if (body.resources !== undefined) assertResourcesWithinPlanWriteScope(team.plans[planId], body.resources);
    let result;
    try { result = pureRevokeOwnership(ownership, { resources: body.resources, at: body.at ?? nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, ownership: { ...team.ownership, [planId]: result.state } });
    return { revision: saved.revision, savedAt: saved.savedAt, ownership: clone(result.state), revoked: clone(result.revoked) };
  };

  const checkWriteAuthority = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['owner', 'resource', 'token', 'epoch']));
    assertPlanExists(planId);
    const ownership = team.ownership[planId];
    if (!ownership) fail('v7/team-ownership-not-found', `plan "${planId}" has no ownership state`, 404);
    return {
      planId,
      allowed: hasWriteAuthority(ownership, {
        owner: body.owner, resource: body.resource, token: body.token, epoch: body.epoch,
      }),
    };
  };

  const issueHandoff = (planId, body) => {
    assertTeamHealthy();
    if (!isRecord(body)) fail('v7/invalid-body', 'a JSON object body is required', 400);
    requireExpectedRevision(body, teamRevision);
    const plan = assertPlanExists(planId);
    requirePlanRevision(plan, body.planRevision, { required: false });
    const ownership = team.ownership[planId];
    if (!ownership) fail('v7/team-ownership-not-found', `plan "${planId}" has no ownership state`, 404);
    if (body.taskId !== undefined && Array.isArray(body.resources)) {
      taskWriteResources(plan, body.taskId, body.resources);
    }
    if (body.handoffId !== undefined && (typeof body.handoffId !== 'string' || !body.handoffId.trim() || body.handoffId.length > 200)) {
      fail('handoff/invalid-id', 'handoffId must be a non-empty string (max 200 chars)', 400);
    }
    // Unknown keys are passed through only so the pure module records their
    // NAMES in omittedFields; they are never copied into the handoff.
    const content = {};
    for (const [key, value] of Object.entries(body)) {
      if (HANDOFF_BODY_EXCLUDED.has(key)) continue;
      content[key] = value;
    }
    let result;
    try {
      result = pureIssueHandoff({
        ...content,
        plan,
        ownership,
        at: nowIso(),
      });
    } catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    if (team.handoffs.some((handoff) => handoff.id === result.handoff.id)) {
      fail('v7/team-handoff-exists', `handoff "${result.handoff.id}" already exists`, 409);
    }
    const saved = persistTeam({
      ...team,
      ownership: { ...team.ownership, [planId]: result.ownership },
      handoffs: [...team.handoffs, result.handoff],
    });
    return {
      revision: saved.revision, savedAt: saved.savedAt,
      handoff: clone(result.handoff), ownership: clone(result.ownership),
      planRevision: plan.revision,
    };
  };

  const listHandoffs = (planId) => {
    assertTeamHealthy();
    assertPlanExists(planId);
    return {
      revision: teamRevision,
      handoffs: clone(team.handoffs.filter((handoff) => handoff.planId === planId)),
    };
  };

  const validateHandoffRecord = (handoffId) => {
    assertTeamHealthy();
    const handoff = team.handoffs.find((item) => item.id === handoffId);
    if (!handoff) fail('v7/team-handoff-not-found', `handoff "${handoffId}" was not found`, 404);
    const plan = team.plans[handoff.planId] ?? undefined;
    return { handoffId, ...pureValidateHandoff(handoff, { plan }) };
  };

  const listReviews = (query = {}) => {
    assertTeamHealthy();
    let planId = null;
    if (query.planId !== undefined && query.planId !== null && query.planId !== '') {
      planId = assertPlanExists(query.planId).id;
    }
    const reviews = Object.keys(team.reviews)
      .filter((reviewId) => (planId === null ? true : team.reviewPlans[reviewId] === planId))
      .map((reviewId) => ({ ...clone(team.reviews[reviewId]), planId: team.reviewPlans[reviewId] ?? null }));
    return { revision: teamRevision, reviews };
  };

  const getReview = (reviewId) => {
    assertTeamHealthy();
    const review = team.reviews[reviewId];
    if (!review) fail('v7/team-review-not-found', `review "${reviewId}" was not found`, 404);
    return { revision: teamRevision, planId: team.reviewPlans[reviewId] ?? null, review: clone(review) };
  };

  const openReview = (planId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'change', 'reviewer', 'reviewId', 'maxRepairCycles']));
    requireExpectedRevision(body, teamRevision);
    assertPlanExists(planId);
    if (!isRecord(body.change)) fail('review/change-required', 'change must be an object', 400);
    const reviewer = resolveReviewer(body.reviewer);
    let review;
    try {
      review = pureOpenReview({
        change: body.change,
        reviewer,
        at: nowIso(),
        reviewId: body.reviewId,
        maxRepairCycles: body.maxRepairCycles,
      });
    } catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    if (team.reviews[review.id]) fail('v7/team-review-exists', `review "${review.id}" already exists`, 409);
    const saved = persistTeam({
      ...team,
      reviews: { ...team.reviews, [review.id]: review },
      reviewPlans: { ...team.reviewPlans, [review.id]: planId },
    });
    return { revision: saved.revision, savedAt: saved.savedAt, planId, review: clone(review) };
  };

  const requireReview = (reviewId) => {
    const review = team.reviews[reviewId];
    if (!review) fail('v7/team-review-not-found', `review "${reviewId}" was not found`, 404);
    return review;
  };

  const addReviewFinding = (reviewId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set([
      'expectedRevision', 'finding', 'criterionId', 'summary', 'reproduction', 'severity', 'findingId',
    ]));
    requireExpectedRevision(body, teamRevision);
    const review = requireReview(reviewId);
    const finding = isRecord(body.finding) ? body.finding : {
      id: body.findingId, criterionId: body.criterionId, summary: body.summary,
      reproduction: body.reproduction, severity: body.severity,
    };
    let next;
    try { next = pureAddFinding(review, finding, { at: nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, reviews: { ...team.reviews, [reviewId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, review: clone(next) };
  };

  const resolveReviewFinding = (reviewId, findingId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'evidence']));
    requireExpectedRevision(body, teamRevision);
    const review = requireReview(reviewId);
    let next;
    try { next = pureResolveFinding(review, findingId, { evidence: body.evidence, at: nowIso() }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, reviews: { ...team.reviews, [reviewId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, review: clone(next) };
  };

  const resubmitReview = (reviewId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'changeRevision']));
    requireExpectedRevision(body, teamRevision);
    const review = requireReview(reviewId);
    let next;
    try { next = pureResubmitReview(review, { at: nowIso(), changeRevision: body.changeRevision }); }
    catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, reviews: { ...team.reviews, [reviewId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, review: clone(next) };
  };

  const decideReview = (reviewId, body) => {
    assertTeamHealthy();
    onlyKeys(body, new Set(['expectedRevision', 'decision', 'reviewer', 'rationale']));
    requireExpectedRevision(body, teamRevision);
    const review = requireReview(reviewId);
    let next;
    try {
      next = pureDecideReview(review, {
        decision: body.decision, reviewer: body.reviewer, rationale: body.rationale ?? null, at: nowIso(),
      });
    } catch (error) {
      if (error?.name === 'AutoTeamError') fail(error.code, error.message, v7RoutingTeamErrorStatus(error), error.details ?? {});
      throw error;
    }
    const saved = persistTeam({ ...team, reviews: { ...team.reviews, [reviewId]: next } });
    return { revision: saved.revision, savedAt: saved.savedAt, review: clone(next) };
  };

  return {
    // B2 provider routing
    routingStatus, getRoutingInventory, getRoutingEntry, replaceRoutingInventory,
    putRoutingEntry, patchRoutingEntryState, getRoutingRuntime, putRoutingRuntime,
    recordRoutingOutcome, getRoutingPolicy, putRoutingPolicy, decideRoute,
    explainRoute, explainUpdatePlan, validateCheckpoint, planProviderHandoff,
    // B3 Auto Team
    teamStatus, listWorkspaces, getWorkspaceConfig, createWorkspaceConfig,
    updateWorkspaceConfig, deleteWorkspaceConfig, listAgents, putAgents,
    listPlans, getPlan, createPlan, editPlan, updatePlanTask, assignPlan,
    activatePlan, schedulePlan, validatePlan, getOwnership, grantOwnership,
    transferOwnership, revokeOwnership, checkWriteAuthority, issueHandoff,
    listHandoffs, validateHandoffRecord, listReviews, getReview, openReview,
    addReviewFinding, resolveReviewFinding, resubmitReview, decideReview,
    stateKeys: Object.freeze({ routing: V7_ROUTING_STATE_KEY, team: V7_TEAM_STATE_KEY }),
  };
}
