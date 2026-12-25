// V7.1 P0-03 — runtime wiring for the unified execution policy decision core.
//
// This module is the additive runtime bridge around `packages/shall-product/
// src/executionPolicy.js`. It persists the owner's scoped policy rules,
// time-bound Full Admin grants, exact-operation approvals and the account
// revision in ONE `workforce_settings` row (no migration), and derives the
// facts for `evaluateExecution` from live DB rows at prompt admission and
// again immediately before prompt dispatch / retry (and mobile inbox execute,
// which goes through the same admission route).
//
// Persistent state key: workforce_settings['v7.executionPolicy.state.v1'].
// Integrity: sha256 over the canonical (sorted-key) state document. A tampered
// or malformed row is corrupt and fails closed (evaluation denies, owner
// routes answer 503).
//
// Activation:
//   - OFF by default (SHALL_V7_EXECUTION_POLICY=1 / createApp option
//     `v7ExecutionPolicy:true` turns it on);
//   - any owner write through /api/v1/v7/policy/* also activates it by
//     persisting the state row;
//   - with the flag ON and no persisted state the default owner policy applies:
//     the state is mounted to the instance-owner account, no rules/grants/
//     approvals exist, and only the owner's own account/workspace/project
//     membership can pass. Foreign accounts/workspaces are denied.

import { createHash, randomBytes } from 'node:crypto';
import { classifyContent } from '@shall/shall-classification';
import {
  addPolicyRule,
  grantFullAdmin,
  revokeGrant,
  issueApproval,
  revokeApproval,
  consumeApproval,
  switchAccount,
  createApprovalSnapshot,
  createExecutionPolicyState,
  evaluateExecution,
  computeOperationDigest,
  executionStableStringify,
  EXECUTION_ACTIONS,
  EXECUTION_APPROVAL_REQUIREMENT_CODES,
  EXECUTION_CLASSIFICATION_RANK,
  EXECUTION_POLICY_DECISION_SCHEMA,
  ExecutionPolicyError,
  FULL_ADMIN_GRANTABLE_ACTIONS,
} from '../../../packages/shall-product/src/executionPolicy.js';
import {
  precedenceForExecutionDecision,
  resolvePolicyPrecedence,
} from './policyPrecedence.js';

export const V7_EXECUTION_POLICY_STATE_KEY = 'v7.executionPolicy.state.v1';
export const V7_EXECUTION_POLICY_STATE_SCHEMA = 'shall.v7.executionPolicyRuntime.state.v1';
export const V7_EXECUTION_POLICY_STATE_VERSION = 1;
export const V7_EXECUTION_POLICY_STATUS_SCHEMA = 'shall.v7.executionPolicyRuntime.status.v1';
// IMM-03 — append-only policy mutation audit (existing audit_events row; no migration).
export const V7_EXECUTION_POLICY_AUDIT_ACTION = 'v7.executionPolicy.mutation';
export const V7_EXECUTION_POLICY_AUDIT_SCHEMA = 'shall.v7.executionPolicy.audit.v1';
export const V7_EXECUTION_POLICY_HISTORY_SCHEMA = 'shall.v7.executionPolicyRuntime.history.v1';
export const V7_EXECUTION_POLICY_AUDIT_LIMIT_DEFAULT = 100;
export const V7_EXECUTION_POLICY_AUDIT_LIMIT_MAX = 200;
// V7.1 P0-03 SW-355 — the ONE explicit bootstrap policy scope. It exists only
// so the first local workspace/project can be created behind the facade on a
// fresh database (zero projects): no project row exists yet to scope policy.
export const V7_BOOTSTRAP_POLICY_SCOPE = 'bootstrap';
export const V7_BOOTSTRAP_POLICY_KINDS = Object.freeze({
  workspace_create: 'local:workspace',
  project_create: 'local:project',
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

const ORG_ROLE_TO_EXECUTION_ROLE = Object.freeze({
  platform_admin: 'owner',
  org_owner: 'owner',
  org_admin: 'editor',
  engineering_director: 'editor',
  project_admin: 'editor',
  engineer: 'editor',
  reviewer: 'editor',
  deployment_approver: 'editor',
  observer: 'viewer',
});

const ORG_ROLE_TO_ACCOUNT_ROLE = Object.freeze({
  platform_admin: 'account_owner',
  org_owner: 'account_owner',
  org_admin: 'account_admin',
  engineering_director: 'account_admin',
  project_admin: 'account_admin',
  engineer: 'account_member',
  reviewer: 'account_member',
  deployment_approver: 'account_member',
  observer: 'account_member',
});

const EXECUTION_INPUT_KEYS = Object.freeze(['public', 'internal', 'confidential', 'highly_confidential', 'unknown']);
const OUTPUT_CLASSES = new Set(EXECUTION_INPUT_KEYS);
const SOURCE_CLASS_TO_EXECUTION = Object.freeze({
  public: 'public',
  internal: 'internal',
  confidential: 'confidential',
  highly_confidential: 'highly_confidential',
  'highly-confidential': 'highly_confidential',
  restricted: 'unknown',
  unknown: 'unknown',
});

function failRuntime(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

/** Map a legacy shall-classification value to the execution classification levels. */
export function mapExecutionClassification(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (OUTPUT_CLASSES.has(raw)) return raw;
  return SOURCE_CLASS_TO_EXECUTION[raw] ?? null;
}

function maxRankClass(a, b) {
  const ra = EXECUTION_CLASSIFICATION_RANK[a] ?? 0;
  const rb = EXECUTION_CLASSIFICATION_RANK[b] ?? 0;
  return rb > ra ? b : a;
}

/** The prompt→action mapping. Execute/autonomous prompts are state-changing. */
export function executionActionForMode(mode) {
  return ['execute', 'autonomous'].includes(String(mode ?? '')) ? 'execute' : 'read';
}

function parseMeta(promptRow) {
  try {
    const parsed = JSON.parse(promptRow?.metadata_json ?? '{}');
    return isRecord(parsed) ? parsed : {};
  } catch { return {}; }
}

/** Classification is never lowered: max(classifyContent(prompt), declared metadata). */
function resolveClassification(promptRow) {
  let result = mapExecutionClassification(classifyContent(String(promptRow?.prompt_text ?? ''))) ?? 'internal';
  const meta = parseMeta(promptRow);
  const declared = [];
  if (isRecord(meta.egress) && meta.egress.classification !== undefined) declared.push(meta.egress.classification);
  if (meta.egressClassification !== undefined) declared.push(meta.egressClassification);
  if (meta.dataClass !== undefined) declared.push(meta.dataClass);
  if (isRecord(meta.executionPolicy) && meta.executionPolicy.classification !== undefined) declared.push(meta.executionPolicy.classification);
  for (const raw of declared) {
    const mapped = mapExecutionClassification(raw);
    if (mapped === null) { result = 'unknown'; continue; }
    result = maxRankClass(result, mapped);
  }
  return result;
}

/**
 * V7.1 P0-02 facade seam: the canonical prompt classification view used by the
 * execution boundary facade. Exported so the facade can combine it with the
 * egress source view into ONE effective classification snapshot; the pure
 * policy core is unchanged and still fails closed.
 */
export function resolvePromptExecutionClassification(promptRow) {
  return resolveClassification(promptRow);
}

/** Normalise an execution classification level; anything unknown -> 'unknown'. */
export function normalizeExecutionClassification(value) {
  if (typeof value !== 'string') return 'unknown';
  return Object.prototype.hasOwnProperty.call(EXECUTION_CLASSIFICATION_RANK, value) ? value : 'unknown';
}

/** Cost facts: default `included` (local Ollama / existing subscription CLI have no marginal price). */
function resolveCost(promptRow) {
  const meta = parseMeta(promptRow);
  const declared = isRecord(meta.executionPolicy) && isRecord(meta.executionPolicy.cost) ? meta.executionPolicy.cost : null;
  if (!declared) return { basis: 'included', amountMinor: 0 };
  const out = { basis: declared.basis };
  for (const key of ['amountMinor', 'currency', 'ceilingMinor', 'paidPermission', 'unattendedPaidPermission']) {
    if (declared[key] !== undefined) out[key] = declared[key];
  }
  return out;
}

function resolveUnattended(promptRow, boundary) {
  if (boundary === 'night_shift') return true;
  const meta = parseMeta(promptRow);
  return isRecord(meta.executionPolicy) && meta.executionPolicy.unattended === true;
}

/**
 * Immutable operation identity for a prompt. Revision = attempt number (1-based).
 * `next: true` is the attempt that a claim WILL create (admission / approval
 * issuance for a prompt that is not currently running); `next: false` is the
 * current (already claimed) attempt.
 */
function promptOperation(promptRow, { next = false } = {}) {
  const mode = String(promptRow?.mode ?? 'ask');
  const action = executionActionForMode(mode);
  const attempts = Number(promptRow?.attempts ?? 0) || 0;
  const revision = next ? Math.max(1, attempts + 1) : Math.max(1, attempts);
  const details = {
    promptId: promptRow.id,
    projectId: promptRow.project_id,
    mode,
    promptSha256: sha256Hex(String(promptRow?.prompt_text ?? '')),
    permissionMode: String(promptRow?.permission_mode ?? 'auto'),
  };
  return { action, operationId: `prompt-run:${promptRow.id}`, revision, details };
}

function integrityOf(bare) {
  return `sha256:${sha256Hex(executionStableStringify(bare))}`;
}

function publicDecision(decision) {
  if (!isRecord(decision)) return null;
  return {
    schema: decision.schema ?? EXECUTION_POLICY_DECISION_SCHEMA,
    decision: decision.decision,
    allowed: decision.allowed === true,
    code: decision.code,
    reasons: Array.isArray(decision.reasons)
      ? decision.reasons.slice(0, 20).map((reason) => ({ code: reason.code, message: reason.message, ...(reason.detail !== undefined ? { detail: reason.detail } : {}) }))
      : [],
    obligations: Array.isArray(decision.obligations) ? decision.obligations.slice(0, 10) : [],
    boundary: decision.boundary ?? null,
    action: decision.action ?? null,
    category: decision.category ?? null,
    principalId: decision.principalId ?? null,
    accountId: decision.accountId ?? null,
    workspaceId: decision.workspaceId ?? null,
    projectId: decision.projectId ?? null,
    operationId: decision.operationId ?? null,
    operationRevision: decision.operationRevision ?? null,
    operationDigest: decision.operationDigest ?? null,
    classification: decision.classification ?? null,
    destinationId: decision.destinationId ?? null,
    destinationLocality: decision.destinationLocality ?? null,
    costBasis: decision.costBasis ?? null,
    costAmountMinor: decision.costAmountMinor ?? null,
    costCeilingMinor: decision.costCeilingMinor ?? null,
    unattended: decision.unattended ?? null,
    grantId: decision.grantId ?? null,
    grantExpiresAt: decision.grantExpiresAt ?? null,
    approvalId: decision.approvalId ?? null,
    approvalExpiresAt: decision.approvalExpiresAt ?? null,
    evaluatedAt: decision.evaluatedAt ?? null,
  };
}

/**
 * @param {object} options
 * @param {object} options.db             canonical store handle
 * @param {() => number|Date|string} [options.now] injected clock
 * @param {boolean} [options.enabled]     explicit flag (SHALL_V7_EXECUTION_POLICY=1)
 * @param {string} options.ownerUserId    the server-bound instance owner user id
 * @param {() => (string|null)} [options.ownerAccountId]
 * @param {() => boolean} [options.authGateEnabled]
 */
export function createV7ExecutionPolicyRuntime({
  db,
  now = () => Date.now(),
  enabled = false,
  ownerUserId,
  ownerAccountId = null,
  authGateEnabled = () => false,
  // IMM-03: default-on compatibility for the pre-existing V6 Full Admin
  // permission grant. When the unified policy was explicitly enabled (old
  // opt-in) the scoped execution-policy grant is still required; implicit
  // default-on keeps the existing V6 grant semantics for owner flows.
  legacyFullAdminCompat = false,
  // IMM-03: implicit default-on keeps the pre-existing Night Shift controller
  // controls (approvals/budget/stop/readiness) authoritative for its
  // unattended prompts; the pure unattended-protections gate stays strict when
  // the unified policy was explicitly enabled until those protections are wired.
  nightShiftCompat = false,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createV7ExecutionPolicyRuntime requires a database');
  if (typeof ownerUserId !== 'string' || !ownerUserId) throw new Error('createV7ExecutionPolicyRuntime requires the instance owner user id');
  const flagEnabled = enabled === true;
  const authOn = () => { try { return authGateEnabled() === true; } catch { return true; } };

  function nowMs() {
    let value;
    try { value = typeof now === 'function' ? now() : now; } catch { throw failRuntime('execution_policy/clock-error', 'the execution policy clock is unavailable', 500); }
    if (value instanceof Date) value = value.getTime();
    if (typeof value === 'string') value = Date.parse(value);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw failRuntime('execution_policy/clock-error', 'the execution policy clock returned an invalid time', 500);
    return value;
  }
  const nowIso = () => new Date(nowMs()).toISOString();

  /* ------------------------------------------------------------------ */
  /* Durable state (one workforce_settings row, sha256 integrity)        */
  /* ------------------------------------------------------------------ */

  const resolvedOwnerAccountId = () => {
    try {
      if (typeof ownerAccountId === 'function') {
        const value = ownerAccountId();
        if (typeof value === 'string' && value) return value;
      }
      const row = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(ownerUserId)?.id ?? null;
      if (row) return row;
      // Legacy auth-unconfigured runtime: the local instance owner is the
      // implicit principal; the deterministic account id mirrors 0062's
      // `acc_<user id>` convention without mutating any table on a read.
      if (!authOn()) {
        const user = db.prepare('SELECT id FROM users WHERE id = ?').get(ownerUserId);
        if (user) return `acc_${ownerUserId}`;
      }
      return null;
    } catch { return null; }
  };

  function freshPure() {
    const account = resolvedOwnerAccountId();
    return createExecutionPolicyState(account ? { accountId: account } : {});
  }

  function freshDoc() {
    const at = nowIso();
    return {
      schema: V7_EXECUTION_POLICY_STATE_SCHEMA,
      version: V7_EXECUTION_POLICY_STATE_VERSION,
      seq: 0,
      createdAt: at,
      updatedAt: at,
      pure: freshPure(),
    };
  }

  function bareDoc(doc) {
    return {
      schema: V7_EXECUTION_POLICY_STATE_SCHEMA,
      version: V7_EXECUTION_POLICY_STATE_VERSION,
      seq: doc.seq,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      pure: doc.pure,
    };
  }

  // IMM-03 — state/audit hashing. Same canonical bare-state integrity value
  // as the persisted envelope; before/after hashes bind the audit to the state.
  function stateSha(doc) { return integrityOf(bareDoc(doc)); }
  function normaliseAuditActor(actor) {
    const value = isRecord(actor) ? actor : {};
    return {
      userId: typeof value.userId === 'string' && value.userId ? value.userId : ownerUserId,
      ...(typeof value.accountId === 'string' && value.accountId ? { accountId: value.accountId } : {}),
      role: typeof value.role === 'string' && value.role ? value.role : 'owner',
      source: typeof value.source === 'string' && value.source ? value.source : 'runtime',
    };
  }
  function policyTransaction(work) {
    if (db.isTransaction === true) return work();
    db.exec('BEGIN IMMEDIATE');
    try { const out = work(); db.exec('COMMIT'); return out; }
    catch (error) { try { db.exec('ROLLBACK'); } catch { /* no active transaction */ } throw error; }
  }
  function appendPolicyAudit({ before = null, after, actor = null, mutation = 'mutation', target = null } = {}) {
    if (!after) throw failRuntime('execution_policy/audit_failed', 'policy audit requires the after state', 500);
    let auditSeq = 0;
    try {
      auditSeq = Number(db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE action = ?').get(V7_EXECUTION_POLICY_AUDIT_ACTION)?.c ?? 0) + 1;
    } catch { throw failRuntime('execution_policy/audit_failed', 'the policy audit store is unavailable', 500); }
    const actorValue = normaliseAuditActor(actor);
    const beforeDoc = before ? bareDoc(before) : null;
    const afterDoc = bareDoc(after);
    const at = typeof after.updatedAt === 'string' && after.updatedAt ? after.updatedAt : nowIso();
    const payload = {
      schema: V7_EXECUTION_POLICY_AUDIT_SCHEMA,
      auditSeq,
      seq: afterDoc.seq,
      at,
      actor: actorValue,
      mutation: String(mutation ?? 'mutation').slice(0, 80),
      target: isRecord(target)
        ? { kind: typeof target.kind === 'string' ? target.kind.slice(0, 40) : null, id: target.id == null ? null : String(target.id).slice(0, 200) }
        : null,
      beforeSha256: beforeDoc ? stateSha(beforeDoc) : null,
      afterSha256: stateSha(afterDoc),
      before: beforeDoc,
      after: afterDoc,
    };
    const auditId = `polhist_${randomBytes(8).toString('hex')}`;
    try {
      db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
                  VALUES (?,?,?,?,?,?,?)`).run(auditId, at, null, actorValue.userId ?? null, null, V7_EXECUTION_POLICY_AUDIT_ACTION, JSON.stringify(payload));
    } catch { throw failRuntime('execution_policy/audit_failed', 'the policy audit row could not be written; no policy change was applied', 500); }
    return { auditId, auditSeq };
  }

  function validPure(pure) {
    if (!isRecord(pure) || pure.schema !== 'shall.executionPolicy.state.v1' || pure.version !== 1) return false;
    for (const key of ['grants', 'approvals', 'revokedApprovals', 'policies', 'consumedApprovals', 'switches']) {
      if (!Array.isArray(pure[key])) return false;
    }
    if (pure.accountId !== null && (typeof pure.accountId !== 'string' || !pure.accountId)) return false;
    if (!Number.isInteger(pure.accountGeneration) || pure.accountGeneration < 0) return false;
    for (const policy of pure.policies) {
      if (!isRecord(policy) || typeof policy.policyId !== 'string' || !['allow', 'requires_approval', 'deny'].includes(policy.effect)) return false;
    }
    for (const grant of pure.grants) {
      if (!isRecord(grant) || typeof grant.grantId !== 'string' || grant.kind !== 'full_admin' || !Array.isArray(grant.actions)) return false;
    }
    for (const approval of pure.approvals) {
      if (!isRecord(approval) || typeof approval.approvalId !== 'string' || typeof approval.operationDigest !== 'string') return false;
    }
    return true;
  }

  function readRaw() {
    let row;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EXECUTION_POLICY_STATE_KEY) ?? null; }
    catch { return { present: false, corrupt: true, doc: null, error: 'state-unavailable' }; }
    if (!row) return { present: false, corrupt: false, doc: null, error: null };
    try {
      const parsed = JSON.parse(row.value_json);
      if (!isRecord(parsed) || parsed.schema !== V7_EXECUTION_POLICY_STATE_SCHEMA || parsed.version !== V7_EXECUTION_POLICY_STATE_VERSION) {
        return { present: true, corrupt: true, doc: null, error: 'state-schema' };
      }
      const { integrity, ...bare } = parsed;
      if (typeof integrity !== 'string' || integrity !== integrityOf(bare)) {
        return { present: true, corrupt: true, doc: null, error: 'state-integrity' };
      }
      if (!Number.isInteger(bare.seq) || bare.seq < 0 || typeof bare.createdAt !== 'string' || typeof bare.updatedAt !== 'string' || !validPure(bare.pure)) {
        return { present: true, corrupt: true, doc: null, error: 'state-shape' };
      }
      return { present: true, corrupt: false, doc: bare, error: null };
    } catch {
      return { present: true, corrupt: true, doc: null, error: 'state-parse' };
    }
  }

  function saveDoc(doc) {
    const next = { ...bareDoc(doc), seq: Number(doc.seq ?? 0) + 1, updatedAt: nowIso() };
    const persisted = { ...next, integrity: integrityOf(next) };
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_EXECUTION_POLICY_STATE_KEY, JSON.stringify(persisted), next.updatedAt);
    return next;
  }

  function isEnforced() {
    const read = readRaw();
    return flagEnabled || read.present || read.corrupt;
  }

  function healthyDoc() {
    const read = readRaw();
    if (read.corrupt) {
      throw failRuntime('execution_policy/state_corrupt', 'the persisted execution policy state failed integrity validation; owner policy routes fail closed', 503);
    }
    return { ...(read.doc ?? freshDoc()), present: read.present };
  }

  function mutatePure(fn, audit = {}) {
    return policyTransaction(() => {
      const read = readRaw();
      if (read.corrupt) throw failRuntime('execution_policy/state_corrupt', 'the persisted execution policy state failed integrity validation; no mutation was applied', 503);
      const doc = read.doc ?? freshDoc();
      const before = read.present ? read.doc : null;
      const nextPure = fn(doc.pure);
      const saved = saveDoc({ ...doc, pure: nextPure });
      appendPolicyAudit({
        before, after: saved, actor: audit.actor, mutation: audit.mutation ?? 'mutation',
        target: typeof audit.target === 'function' ? audit.target() : audit.target,
      });
      return { doc: saved, pure: nextPure, present: true };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Owner-only configuration surface                                    */
  /* ------------------------------------------------------------------ */

  const ownerAccount = () => {
    const accountId = resolvedOwnerAccountId();
    if (!accountId) throw failRuntime('execution_policy/owner_account_unavailable', 'the instance owner account is unavailable; refusing owner policy changes', 503);
    return accountId;
  };

  function workspaceInOwnerScope(workspaceId) {
    const accountId = resolvedOwnerAccountId();
    if (!accountId || typeof workspaceId !== 'string' || !workspaceId) return false;
    const normalized = db.prepare(`SELECT 1 AS ok FROM workspaces w
        JOIN shall_account_memberships m ON m.organization_id = w.org_id
        WHERE w.id = ? AND m.account_id = ? AND m.status = 'active' AND (m.revoked_at IS NULL OR m.revoked_at = '')
        LIMIT 1`).get(workspaceId, accountId);
    if (normalized) return true;
    // Legacy auth-unconfigured runtime (owner created after migration 0062):
    // fall back to the legacy org membership of the local instance owner only.
    if (!authOn()) {
      try {
        return Boolean(db.prepare(`SELECT 1 AS ok FROM workspaces w
            JOIN organizations o ON o.id = w.org_id
            JOIN org_members m ON m.org_id = o.id
            JOIN users u ON u.id = m.user_id AND u.tenant_id = o.tenant_id
            WHERE w.id = ? AND m.user_id = ? LIMIT 1`).get(workspaceId, ownerUserId));
      } catch { return false; }
    }
    return false;
  }

  function projectInWorkspace(projectId) {
    if (typeof projectId !== 'string' || !projectId) return null;
    try { return db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId) ?? null; } catch { return null; }
  }

  function assertScope(workspaceId, projectId) {
    if (workspaceId === undefined || workspaceId === null || workspaceId === '') throw failRuntime('execution_policy/workspace_required', 'workspaceId is required', 400);
    if (!workspaceInOwnerScope(workspaceId)) throw failRuntime('execution_policy/foreign_workspace', 'workspace does not belong to the instance owner account', 403);
    if (projectId !== undefined && projectId !== null && projectId !== '') {
      const project = projectInWorkspace(projectId);
      if (!project) throw failRuntime('execution_policy/project_not_found', 'project not found', 404);
      if (project.workspace_id !== workspaceId) throw failRuntime('execution_policy/project_workspace_mismatch', 'project does not belong to the workspace', 400);
    }
  }

  function policyErrorStatus(error) {
    if (Number.isInteger(error?.status)) return error.status;
    const code = String(error?.code ?? '');
    if (code === 'grant_not_grantable' || code === 'grant_account_mismatch' || code === 'approval_account_mismatch') return 403;
    if (code.endsWith('_not_found')) return 404;
    if (code === 'grant_exists' || code === 'approval_exists' || code === 'policy_exists') return 409;
    return 400;
  }

  function status() {
    const read = readRaw();
    if (read.corrupt) {
      throw failRuntime('execution_policy/state_corrupt', `the persisted execution policy state failed integrity validation (${read.error}); fail closed`, 503);
    }
    const doc = read.doc ?? freshDoc();
    const pure = doc.pure;
    let auditTotal = null;
    try { auditTotal = db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE action = ?').get(V7_EXECUTION_POLICY_AUDIT_ACTION)?.c ?? 0; } catch { auditTotal = null; }
    return {
      schema: V7_EXECUTION_POLICY_STATUS_SCHEMA,
      enabled: flagEnabled || read.present,
      flagEnabled,
      enforcement: (flagEnabled || read.present) ? 'active' : 'inactive',
      persisted: read.present,
      corrupt: false,
      envVar: 'SHALL_V7_EXECUTION_POLICY',
      option: 'v7ExecutionPolicy',
      state: {
        key: V7_EXECUTION_POLICY_STATE_KEY,
        accountId: pure.accountId,
        accountGeneration: pure.accountGeneration,
        seq: doc.seq,
        sha256: stateSha(doc),
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        counts: {
          policies: pure.policies.length,
          grants: pure.grants.length,
          approvals: pure.approvals.length,
          revokedApprovals: pure.revokedApprovals.length,
          consumedApprovals: pure.consumedApprovals.length,
          switches: pure.switches.length,
        },
      },
      audit: { action: V7_EXECUTION_POLICY_AUDIT_ACTION, total: auditTotal, historyRoute: '/api/v1/v7/policy/history' },
      note: 'Owner-authenticated persisted execution policy state; evaluate at prompt admission and again immediately before dispatch/retry (and mobile command-inbox execute through the same admission route).',
    };
  }

  /** IMM-03 — seed ONE explicit owner default-policy state on a fresh DB. */
  function seedDefaultPolicyState() {
    return policyTransaction(() => {
      const read = readRaw();
      if (read.corrupt) return { seeded: false, corrupt: true, seq: null };
      if (read.present) return { seeded: false, corrupt: false, seq: read.doc.seq };
      const at = nowIso();
      const accountId = resolvedOwnerAccountId() ?? `acc_${ownerUserId}`;
      const pure = createExecutionPolicyState(accountId ? { accountId } : {});
      const doc = {
        schema: V7_EXECUTION_POLICY_STATE_SCHEMA,
        version: V7_EXECUTION_POLICY_STATE_VERSION,
        seq: 0, createdAt: at, updatedAt: at, pure,
      };
      const saved = saveDoc(doc);
      return { seeded: true, corrupt: false, seq: saved.seq, accountId: saved.pure.accountId ?? null };
    });
  }

  /** IMM-03 — owner-only append-only audit/revision history (tamper evident). */
  function history({ limit = V7_EXECUTION_POLICY_AUDIT_LIMIT_DEFAULT, order = 'desc' } = {}) {
    const rawLimit = limit === undefined || limit === null || limit === '' ? V7_EXECUTION_POLICY_AUDIT_LIMIT_DEFAULT : Number(limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > V7_EXECUTION_POLICY_AUDIT_LIMIT_MAX) {
      throw failRuntime('execution_policy/invalid_history_limit', `limit must be an integer between 1 and ${V7_EXECUTION_POLICY_AUDIT_LIMIT_MAX}`, 400);
    }
    const normalizedOrder = String(order ?? 'desc').trim().toLowerCase();
    if (!['asc', 'desc'].includes(normalizedOrder)) throw failRuntime('execution_policy/invalid_history_order', "order must be 'asc' or 'desc'", 400);
    const corrupt = (why) => failRuntime('execution_policy/history_corrupt', `the policy audit history failed integrity validation (${why}); fail closed`, 503);
    let rows;
    try { rows = db.prepare('SELECT id, ts, user_id, payload_json FROM audit_events WHERE action = ? ORDER BY rowid ASC').all(V7_EXECUTION_POLICY_AUDIT_ACTION); }
    catch { throw corrupt('audit store unavailable'); }
    const asc = [];
    let prevAfter = null;
    let chainBreaks = 0;
    for (const row of rows) {
      let payload;
      try { payload = JSON.parse(row.payload_json); } catch { throw corrupt('payload-parse'); }
      if (!isRecord(payload) || payload.schema !== V7_EXECUTION_POLICY_AUDIT_SCHEMA) throw corrupt('payload-schema');
      if (!Number.isInteger(payload.seq) || payload.seq < 1 || typeof payload.at !== 'string' || !Number.isFinite(Date.parse(payload.at))) throw corrupt('payload-seq-at');
      if (!isRecord(payload.after) || typeof payload.afterSha256 !== 'string' || stateSha(payload.after) !== payload.afterSha256) throw corrupt('after-hash');
      if (payload.before === null || payload.before === undefined) {
        if (payload.beforeSha256 !== null && payload.beforeSha256 !== undefined) throw corrupt('before-missing');
      } else if (!isRecord(payload.before) || stateSha(payload.before) !== payload.beforeSha256) throw corrupt('before-hash');
      if (payload.after.seq !== payload.seq) throw corrupt('after-seq');
      if (isRecord(payload.before) && payload.before.seq !== payload.seq - 1) throw corrupt('seq-continuity');
      if (prevAfter !== null && payload.beforeSha256 !== prevAfter) {
        // A corrupt-state owner reset legitimately starts a new hash-chain segment.
        if (payload.mutation !== 'reset') throw corrupt('hash-chain');
        chainBreaks += 1;
      }
      prevAfter = payload.afterSha256;
      asc.push({
        auditId: row.id,
        auditSeq: Number.isInteger(payload.auditSeq) ? payload.auditSeq : null,
        seq: payload.seq,
        at: payload.at,
        actor: isRecord(payload.actor) ? payload.actor : null,
        mutation: typeof payload.mutation === 'string' ? payload.mutation : null,
        target: isRecord(payload.target) ? payload.target : null,
        beforeSha256: payload.beforeSha256 ?? null,
        afterSha256: payload.afterSha256,
        before: payload.before ?? null,
        after: payload.after,
      });
    }
    const read = readRaw();
    if (read.corrupt) throw corrupt('live-state-corrupt');
    const liveSha = read.present ? stateSha(read.doc) : null;
    if (asc.length > 0 && liveSha !== prevAfter) throw corrupt('live-state-mismatch');
    const ordered = normalizedOrder === 'desc' ? asc.slice().reverse() : asc;
    return {
      schema: V7_EXECUTION_POLICY_HISTORY_SCHEMA,
      enforcement: isEnforced() ? 'active' : 'inactive',
      order: normalizedOrder,
      limit: rawLimit,
      total: ordered.length,
      entries: ordered.slice(0, rawLimit),
      state: read.present
        ? { seq: read.doc.seq, sha256: liveSha, accountId: read.doc.pure.accountId, updatedAt: read.doc.updatedAt }
        : { seq: null, sha256: null, accountId: null, updatedAt: null },
      chain: { breaks: chainBreaks },
    };
  }

  function listRules() {
    const doc = healthyDoc();
    return { total: doc.pure.policies.length, rules: doc.pure.policies.map((rule) => ({ ...rule })) };
  }

  function addRule(input, actor = null) {
    if (!isRecord(input)) throw failRuntime('execution_policy/invalid_rule', 'rule body must be a JSON object', 400);
    const accountId = ownerAccount();
    if (input.accountId !== undefined && input.accountId !== null && input.accountId !== accountId) {
      throw failRuntime('execution_policy/foreign_scope', 'a policy rule cannot target another account', 403);
    }
    const rule = {
      policyId: typeof input.policyId === 'string' && input.policyId.trim() ? input.policyId.trim() : `pol_${randomBytes(6).toString('hex')}`,
      effect: input.effect,
    };
    rule.accountId = accountId;
    if (input.workspaceId !== undefined && input.workspaceId !== null) rule.workspaceId = input.workspaceId;
    if (input.projectId !== undefined && input.projectId !== null) rule.projectId = input.projectId;
    if (input.action !== undefined) rule.action = input.action;
    if (input.category !== undefined) rule.category = input.category;
    if (input.expiresAt !== undefined) rule.expiresAt = input.expiresAt;
    if (input.revokedAt !== undefined) rule.revokedAt = input.revokedAt;
    if (rule.workspaceId !== undefined || rule.projectId !== undefined) assertScope(rule.workspaceId, rule.projectId);
    let added = null;
    const { doc } = mutatePure((pure) => {
      added = addPolicyRule(pure, rule);
      return added;
    }, { mutation: 'rule_added', actor, target: () => ({ kind: 'rule', id: rule.policyId }) });
    return { rule: added.policies[added.policies.length - 1], total: added.policies.length, seq: doc.seq };
  }

  function listGrants() {
    const doc = healthyDoc();
    return { total: doc.pure.grants.length, grants: doc.pure.grants.map((grant) => ({ ...grant })) };
  }

  function createGrant(input, actor = null) {
    if (!isRecord(input)) throw failRuntime('execution_policy/invalid_grant', 'grant body must be a JSON object', 400);
    const accountId = ownerAccount();
    if (input.accountId !== undefined && input.accountId !== null && input.accountId !== accountId) {
      throw failRuntime('execution_policy/foreign_scope', 'a grant cannot target another account', 403);
    }
    if (input.issuedBy !== undefined && input.issuedBy !== null && input.issuedBy !== ownerUserId) {
      throw failRuntime('execution_policy/foreign_scope', 'issuedBy is server-derived from the owner session', 403);
    }
    assertScope(input.workspaceId, input.projectId);
    const grantInput = {
      grantId: typeof input.grantId === 'string' && input.grantId.trim() ? input.grantId.trim() : `grant_${randomBytes(6).toString('hex')}`,
      kind: 'full_admin',
      accountId,
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? null,
      issuedBy: ownerUserId,
      issuedAt: nowIso(),
      expiresAt: input.expiresAt,
      actions: input.actions,
      ...(typeof input.reason === 'string' ? { reason: input.reason } : {}),
    };
    let next = null;
    const { doc } = mutatePure((pure) => {
      next = grantFullAdmin(pure, grantInput);
      return next;
    }, { mutation: 'grant_created', actor, target: () => ({ kind: 'grant', id: grantInput.grantId }) });
    return { grant: next.grants[next.grants.length - 1], total: next.grants.length, seq: doc.seq };
  }

  function listApprovals() {
    const doc = healthyDoc();
    return {
      total: doc.pure.approvals.length,
      approvals: doc.pure.approvals.map((approval) => ({ ...approval })),
      revoked: doc.pure.revokedApprovals.map((entry) => ({ ...entry })),
      consumed: doc.pure.consumedApprovals.map((entry) => ({ ...entry })),
    };
  }

  function deriveApprovalOperation(input) {
    if (typeof input.promptId === 'string' && input.promptId) {
      const prompt = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(input.promptId);
      if (!prompt) throw failRuntime('execution_policy/prompt_not_found', 'prompt not found', 404);
      const project = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(prompt.project_id);
      if (!project) throw failRuntime('execution_policy/project_not_found', 'prompt project not found', 404);
      if (!workspaceInOwnerScope(project.workspace_id)) throw failRuntime('execution_policy/foreign_workspace', 'prompt project is outside the owner account', 403);
      const next = String(prompt.status ?? '') !== 'running';
      const op = promptOperation(prompt, { next });
      return {
        action: op.action,
        workspaceId: project.workspace_id,
        projectId: project.id,
        operationId: op.operationId,
        revision: op.revision,
        details: op.details,
      };
    }
    if (isRecord(input.operation)) {
      const op = input.operation;
      if (!EXECUTION_ACTIONS.includes(op.action)) throw failRuntime('execution_policy/action_unknown', 'operation.action must be a known execution action', 400);
      assertScope(op.workspaceId, op.projectId ?? null);
      if (typeof op.operationId !== 'string' || !op.operationId) throw failRuntime('execution_policy/operation_missing', 'operation.operationId is required', 400);
      if (!(typeof op.revision === 'string' ? op.revision.trim() : (typeof op.revision === 'number' && Number.isFinite(op.revision)))) {
        throw failRuntime('execution_policy/operation_revision_missing', 'operation.revision is required', 400);
      }
      if (!Object.prototype.hasOwnProperty.call(op, 'details')) throw failRuntime('execution_policy/operation_details_missing', 'operation.details is required', 400);
      return { action: op.action, workspaceId: op.workspaceId, projectId: op.projectId ?? null, operationId: op.operationId, revision: op.revision, details: op.details };
    }
    throw failRuntime('execution_policy/operation_required', 'approval requires promptId or operation facts', 400);
  }

  function createApproval(input, actor = null) {
    if (!isRecord(input)) throw failRuntime('execution_policy/invalid_approval', 'approval body must be a JSON object', 400);
    const accountId = ownerAccount();
    if (input.accountId !== undefined && input.accountId !== null && input.accountId !== accountId) {
      throw failRuntime('execution_policy/foreign_scope', 'an approval cannot target another account', 403);
    }
    if (input.issuedBy !== undefined && input.issuedBy !== null && input.issuedBy !== ownerUserId) {
      throw failRuntime('execution_policy/foreign_scope', 'issuedBy is server-derived from the owner session', 403);
    }
    const derived = deriveApprovalOperation(input);
    const digest = computeOperationDigest({
      action: derived.action, accountId, workspaceId: derived.workspaceId, projectId: derived.projectId,
      operationId: derived.operationId, revision: derived.revision, details: derived.details,
    });
    const issuedAt = nowIso();
    const expiresAt = input.expiresAt;
    if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= nowMs()) {
      throw failRuntime('execution_policy/approval_expiry_invalid', 'expiresAt must be a valid time in the future', 400);
    }
    const approvalInput = {
      approvalId: typeof input.approvalId === 'string' && input.approvalId.trim() ? input.approvalId.trim() : `apv_${randomBytes(6).toString('hex')}`,
      accountId,
      workspaceId: derived.workspaceId,
      projectId: derived.projectId ?? null,
      operationDigest: digest,
      operationRevision: derived.revision,
      issuedBy: ownerUserId,
      issuedAt,
      expiresAt,
      basis: typeof input.basis === 'string' && input.basis.trim() ? input.basis : 'owner_explicit',
    };
    const snapshot = createApprovalSnapshot(approvalInput);
    let next = null;
    const { doc } = mutatePure((pure) => {
      next = issueApproval(pure, snapshot);
      return next;
    }, { mutation: 'approval_created', actor, target: () => ({ kind: 'approval', id: approvalInput.approvalId }) });
    return {
      approval: next.approvals[next.approvals.length - 1],
      operation: { action: derived.action, workspaceId: derived.workspaceId, projectId: derived.projectId ?? null, operationId: derived.operationId, revision: derived.revision, digest },
      seq: doc.seq,
    };
  }

  function revoke(input, actor = null) {
    if (!isRecord(input)) throw failRuntime('execution_policy/invalid_revoke', 'revoke body must be a JSON object', 400);
    const kind = String(input.kind ?? '').trim();
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (!['grant', 'approval', 'rule'].includes(kind) || !id) {
      throw failRuntime('execution_policy/invalid_revoke', 'kind must be grant|approval|rule and id is required', 400);
    }
    const at = nowIso();
    const reason = typeof input.reason === 'string' ? input.reason : undefined;
    let result = null;
    const revokeMutation = kind === 'grant' ? 'grant_revoked' : (kind === 'approval' ? 'approval_revoked' : 'rule_revoked');
    const { doc } = mutatePure((pure) => {
      if (kind === 'grant') {
        result = revokeGrant(pure, { grantId: id, revokedAt: at, ...(reason ? { reason } : {}) });
        return result;
      }
      if (kind === 'approval') {
        if (!pure.approvals.some((approval) => approval.approvalId === id) && !pure.revokedApprovals.some((entry) => entry.approvalId === id)) {
          throw failRuntime('execution_policy/approval_not_found', 'approval not found', 404);
        }
        result = revokeApproval(pure, { approvalId: id, revokedAt: at, ...(reason ? { reason } : {}) });
        return result;
      }
      const index = pure.policies.findIndex((rule) => rule.policyId === id);
      if (index === -1) throw failRuntime('execution_policy/rule_not_found', 'policy rule not found', 404);
      if (pure.policies[index].revokedAt !== undefined) return pure;
      const policies = pure.policies.slice();
      policies[index] = { ...policies[index], revokedAt: at };
      result = Object.freeze({ ...pure, policies });
      return result;
    }, { mutation: revokeMutation, actor, target: { kind, id } });
    return { revoked: { kind, id, at, reason: reason ?? null }, seq: doc.seq };
  }

  function switchOwnerAccount(input, actor = null) {
    if (!isRecord(input)) throw failRuntime('execution_policy/invalid_switch', 'switch body must be a JSON object', 400);
    const toAccountId = typeof input.toAccountId === 'string' ? input.toAccountId.trim() : '';
    if (!toAccountId) throw failRuntime('execution_policy/invalid_switch', 'toAccountId is required', 400);
    const exists = db.prepare('SELECT id FROM shall_accounts WHERE id = ?').get(toAccountId)
      ?? (toAccountId === resolvedOwnerAccountId() ? { id: toAccountId } : null);
    if (!exists) throw failRuntime('execution_policy/account_not_found', 'target account not found', 404);
    let next = null;
    const { doc } = mutatePure((pure) => {
      next = switchAccount(pure, { toAccountId, at: nowIso(), ...(typeof input.actorId === 'string' ? { actorId: input.actorId } : {}) });
      return next;
    }, { mutation: 'account_switched', actor, target: { kind: 'account', id: toAccountId } });
    return {
      accountId: next.accountId,
      accountGeneration: next.accountGeneration,
      grants: next.grants.length,
      approvals: next.approvals.length,
      switches: next.switches.length,
      seq: doc.seq,
    };
  }

  function reset(actor = null) {
    return policyTransaction(() => {
      const read = readRaw();
      let prevSeq = 0;
      try {
        const rawRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EXECUTION_POLICY_STATE_KEY);
        const rawSeq = Number(JSON.parse(rawRow?.value_json ?? '{}')?.seq);
        if (Number.isInteger(rawSeq) && rawSeq >= 0) prevSeq = rawSeq;
      } catch { prevSeq = 0; }
      const before = read.corrupt ? null : (read.doc ?? null);
      const doc = { ...freshDoc(), seq: prevSeq };
      const saved = saveDoc(doc);
      appendPolicyAudit({ before, after: saved, actor, mutation: 'reset', target: null });
      return { reset: true, accountId: saved.pure.accountId, seq: saved.seq };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Fact derivation from live DB state                                  */
  /* ------------------------------------------------------------------ */

  function accountForUser(userId) {
    let user = null;
    try { user = db.prepare('SELECT id, tenant_id, role, status FROM users WHERE id = ?').get(userId) ?? null; } catch { user = null; }
    if (!user) return null;
    let account = null;
    try { account = db.prepare('SELECT id, user_id, status FROM shall_accounts WHERE user_id = ?').get(userId) ?? null; } catch { account = null; }
    const legacy = !authOn() && userId === ownerUserId;
    let accountId = account?.id ?? null;
    let accountStatus = account?.status ?? 'missing';
    if (!account && legacy) {
      accountId = `acc_${userId}`;
      accountStatus = user.status === 'active' ? 'active' : user.status;
    }
    if (!accountId) return { user, accountId: null, accountStatus: 'missing', accountRoles: [], memberships: [] };
    let membershipRows = [];
    try {
      membershipRows = db.prepare(`SELECT m.id, m.organization_id, m.status, m.revoked_at, r.role
          FROM shall_account_memberships m
          LEFT JOIN shall_account_membership_roles r ON r.membership_id = m.id
          WHERE m.account_id = ?`).all(accountId);
    } catch { membershipRows = []; }
    if ((!Array.isArray(membershipRows) || membershipRows.length === 0) && legacy) {
      try {
        membershipRows = db.prepare(`SELECT 'accmem_' || m.org_id || '_' || m.user_id AS id, m.org_id AS organization_id,
            'active' AS status, NULL AS revoked_at, m.org_role AS role
          FROM org_members m JOIN organizations o ON o.id = m.org_id
          WHERE m.user_id = ? AND o.tenant_id = ?`).all(userId, user.tenant_id);
      } catch { membershipRows = []; }
    }
    const roles = [...new Set(membershipRows.map((row) => row.role).filter((role) => typeof role === 'string' && role))];
    const accountRoles = [...new Set(roles.map((role) => ORG_ROLE_TO_ACCOUNT_ROLE[role]).filter(Boolean))];
    return { user, accountId, accountStatus, accountRoles, memberships: membershipRows };
  }

  function workspaceIdsForAccount(accountId) {
    let ids = [];
    try {
      ids = db.prepare(`SELECT DISTINCT w.id FROM workspaces w
          JOIN shall_account_memberships m ON m.organization_id = w.org_id
          WHERE m.account_id = ? AND m.status = 'active' AND (m.revoked_at IS NULL OR m.revoked_at = '')`).all(accountId).map((row) => row.id);
    } catch { ids = []; }
    if (ids.length === 0 && !authOn()) {
      try {
        ids = db.prepare(`SELECT DISTINCT w.id FROM workspaces w
            JOIN organizations o ON o.id = w.org_id
            JOIN org_members m ON m.org_id = o.id
            WHERE m.user_id = ?`).all(ownerUserId).map((row) => row.id);
      } catch { /* no legacy membership */ }
    }
    return ids;
  }

  function sessionDevice(accountId, sessionId) {
    let row = null;
    try {
      row = db.prepare(`SELECT id, account_id, revoked_at, idle_expires_at, absolute_expires_at
          FROM shall_account_sessions WHERE id = ?`).get(sessionId) ?? null;
    } catch { row = null; }
    if (!row) return null;
    const expiresAt = [row.idle_expires_at, row.absolute_expires_at]
      .filter((value) => typeof value === 'string' && value)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
    return {
      id: `session:${row.id}`,
      accountId: row.account_id,
      status: row.revoked_at ? 'revoked' : 'active',
      trusted: true,
      workspaceIds: workspaceIdsForAccount(accountId),
      ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    };
  }

  function localInstanceDevice(accountId) {
    return {
      id: 'local-instance',
      accountId,
      status: 'active',
      trusted: true,
      workspaceIds: workspaceIdsForAccount(accountId),
    };
  }

  // IMM-03: the trusted in-process durable scheduler/night-shift materializer
  // acts for the owner without a browser session. Its prompt rows carry the
  // server-stamped `{kind:'server'}` device marker (the public admission route
  // always overwrites caller metadata with its own server-derived marker).
  // The device fact scopes to the account's own active workspaces; every
  // membership/role/approval/policy check of the pure core still applies.
  function serverMaterializerDevice(accountId) {
    return {
      id: 'server-materializer',
      accountId,
      status: 'active',
      trusted: true,
      workspaceIds: workspaceIdsForAccount(accountId),
    };
  }

  function membershipFor(account, project) {
    if (!account?.accountId || !project) {
      return { accountId: account?.accountId ?? null, workspaceId: project?.workspace_id ?? null, projectId: project?.id ?? null, role: undefined, status: 'none' };
    }
    const rows = (account.memberships ?? []).filter((row) => row.organization_id === project.org_id);
    if (rows.length === 0) {
      return { accountId: account.accountId, workspaceId: project.workspace_id, projectId: project.id, role: undefined, status: 'none' };
    }
    const row = rows[0];
    const roles = rows.map((entry) => entry.role).filter(Boolean);
    const role = roles.map((name) => ORG_ROLE_TO_EXECUTION_ROLE[name]).find(Boolean);
    const status = row.status === 'active' && !row.revoked_at ? 'active' : (row.status === 'revoked' || row.revoked_at ? 'revoked' : String(row.status ?? 'inactive'));
    return {
      accountId: account.accountId,
      workspaceId: project.workspace_id,
      projectId: project.id,
      role: role ?? undefined,
      status,
      ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
    };
  }

  function findMatchingGrant(state, { action, accountId, workspaceId, projectId, now }) {
    if (!isRecord(state) || !Array.isArray(state.grants)) return { grant: null, code: null };
    const candidates = state.grants.filter((grant) => grant.kind === 'full_admin' && Array.isArray(grant.actions) && grant.actions.includes(action));
    if (candidates.length === 0) return { grant: null, code: null };
    const scoped = candidates.filter((grant) => grant.accountId === accountId && grant.workspaceId === workspaceId
      && (grant.projectId === null || (projectId !== null && grant.projectId === projectId)));
    for (const grant of scoped) {
      const issued = Date.parse(grant.issuedAt);
      const expires = Date.parse(grant.expiresAt);
      if (grant.revokedAt === null && issued <= now && now < expires) return { grant, code: null };
    }
    if (scoped.length > 0) {
      const unrevoked = scoped.filter((entry) => entry.revokedAt === null);
      const grant = unrevoked[0] ?? scoped[0];
      if (grant.revokedAt !== null) return { grant: null, code: 'grant_revoked' };
      if (now >= Date.parse(grant.expiresAt)) return { grant: null, code: 'grant_expired' };
      if (now < Date.parse(grant.issuedAt)) return { grant: null, code: 'grant_not_yet_valid' };
      return { grant: null, code: 'grant_not_active' };
    }
    const otherScope = candidates.find((grant) => grant.accountId === accountId);
    if (otherScope) return { grant: null, code: 'grant_scope_violation' };
    return { grant: null, code: 'grant_account_mismatch' };
  }

  function selectApprovalId(state, { accountId, workspaceId, projectId, digest, revision, now }) {
    if (!isRecord(state) || !Array.isArray(state.approvals) || !digest) return null;
    const matching = state.approvals.filter((approval) => approval.accountId === accountId
      && approval.workspaceId === workspaceId && (approval.projectId ?? null) === (projectId ?? null)
      && approval.operationDigest === digest && String(approval.operationRevision) === String(revision));
    if (matching.length === 0) return null;
    const sorted = matching.slice().sort((a, b) => (Date.parse(b.issuedAt) || 0) - (Date.parse(a.issuedAt) || 0));
    const valid = sorted.find((approval) => {
      if (approval.status !== 'approved') return false;
      if (approval.revokedAt) return false;
      if (approval.consumedAt) return false;
      if (state.revokedApprovals.some((entry) => entry.approvalId === approval.approvalId)) return false;
      if (state.consumedApprovals.some((entry) => entry.approvalId === approval.approvalId)) return false;
      const issued = Date.parse(approval.issuedAt);
      const expires = Date.parse(approval.expiresAt);
      return Number.isFinite(issued) && Number.isFinite(expires) && now >= issued && now < expires;
    });
    return (valid ?? sorted[0]).approvalId;
  }

  /**
   * IMM-03: the persisted policy state is mounted to the instance-owner
   * account. A different account that is a legitimately enrolled member of the
   * project's organization (its own tenant/workspace) is governed by the
   * existing role/permission layer (auth gate + principalAuthorization +
   * permissions) exactly as before default-on. This is an explicit ABSTAIN,
   * not a bypass decision: callers see allowed:true + active:false so the
   * existing RBAC checks continue to be the authority. An account without an
   * active membership still falls through to the pure core's deny.
   */
  function abstainResult({ phase, boundary, action, project, accountId, userId, op }) {
    const nowIsoValue = (() => { try { return nowIso(); } catch { return null; } })();
    const pd = {
      schema: EXECUTION_POLICY_DECISION_SCHEMA,
      version: 1,
      decision: 'allow',
      allowed: true,
      code: 'execution_policy/not_applicable',
      reasons: [],
      obligations: [],
      evaluatedAt: nowIsoValue,
      boundary,
      action,
      category: null,
      principalId: userId ?? null,
      accountId: accountId ?? null,
      workspaceId: project.workspace_id,
      projectId: project.id,
      operationId: op.operationId,
      operationRevision: op.revision,
      operationDigest: null,
      classification: null,
      destinationId: null,
      destinationLocality: null,
      costBasis: null,
      costAmountMinor: null,
      costCeilingMinor: null,
      unattended: null,
      grantId: null,
      grantExpiresAt: null,
      approvalId: null,
      approvalExpiresAt: null,
    };
    return {
      active: false,
      abstained: true,
      phase,
      boundary,
      allowed: true,
      decision: 'allow',
      code: 'execution_policy/not_applicable',
      reasons: [],
      approvalRequired: false,
      approvalConsumed: false,
      grantId: null,
      operation: { id: op.operationId, revision: op.revision, details: op.details, digest: null, action },
      classification: null,
      destination: null,
      publicDecision: pd,
      precedence: resolvePolicyPrecedence([{ layer: 'role_permission', effect: 'allow', code: 'execution_policy/not_applicable' }]),
      note: 'the persisted execution policy is mounted to the instance-owner account; this enrolled account is governed by the existing role/permission layer',
    };
  }

  function syntheticDeny(code, message, { boundary = null, action = null } = {}) {
    const reasons = [{ code, message }];
    return Object.freeze({
      schema: EXECUTION_POLICY_DECISION_SCHEMA,
      version: 1,
      decision: 'deny',
      allowed: false,
      code,
      reasons,
      obligations: [],
      evaluatedAt: (() => { try { return nowIso(); } catch { return null; } })(),
      boundary,
      action,
      category: null,
      principalId: null, accountId: null, workspaceId: null, projectId: null,
      operationId: null, operationRevision: null, operationDigest: null,
      classification: null, destinationId: null, destinationLocality: null,
      costBasis: null, costAmountMinor: null, costCeilingMinor: null,
      unattended: null, grantId: null, grantExpiresAt: null, approvalId: null, approvalExpiresAt: null,
    });
  }

  /**
   * Build and evaluate one prompt operation. All facts are re-derived from the
   * live DB / live policy state on every call.
   *
   * @param {object} promptRow  prompt_runs-shaped row (id, project_id, prompt_text, mode, permission_mode, metadata_json, attempts, lease_owner, lease_expires_at)
   * @param {object} args       { userId, sessionId, deviceKind, boundary, phase, destination, metadata }
   *   phase: 'admission' | 'claim' | 'dispatch' | 'side_effect' (only 'side_effect' consumes an approval)
   */
  function evaluatePromptOperation(promptRow, args = {}) {
    const phase = ['admission', 'claim', 'dispatch', 'side_effect'].includes(args.phase) ? args.phase : 'admission';
    const boundary = ['ui', 'api', 'cli', 'plugin', 'agent', 'night_shift', 'retry', 'mobile'].includes(args.boundary)
      ? args.boundary : (phase === 'admission' ? 'api' : 'agent');
    const op = promptOperation(promptRow, { next: phase === 'admission' });
    const action = op.action;
    const read = readRaw();
    if (read.corrupt) {
      const decision = syntheticDeny('execution_policy/state_corrupt',
        'the persisted execution policy state failed integrity validation; fail closed', { boundary, action });
      return { active: true, phase, boundary, decision, ...publicDecision(decision), publicDecision: publicDecision(decision), corrupt: true };
    }
    const state = read.doc?.pure ?? freshPure();
    const atMs = nowMs();
    const atIso = new Date(atMs).toISOString();
    const project = db.prepare(`SELECT p.id, p.workspace_id, p.name, w.org_id, o.tenant_id
        FROM projects p JOIN workspaces w ON w.id = p.workspace_id JOIN organizations o ON o.id = w.org_id
        WHERE p.id = ?`).get(promptRow.project_id) ?? null;
    if (!project) {
      const decision = syntheticDeny('project_missing', 'the prompt project does not exist', { boundary, action });
      return { active: true, phase, boundary, decision, ...publicDecision(decision), publicDecision: publicDecision(decision), corrupt: false };
    }
    const userId = typeof args.userId === 'string' && args.userId ? args.userId : null;
    const account = userId ? accountForUser(userId) : null;
    const accountId = account?.accountId ?? null;
    const meta = parseMeta(promptRow);

    // IMM-03 precedence: account-mismatch against the owner-mounted policy
    // state is an ABSTAIN for a legitimately enrolled other account (the
    // existing role/permission layer stays authoritative), never a widening:
    // an account without an active membership in the project's organization
    // still falls through to the pure core's fail-closed account_mismatch.
    if (nightShiftCompat && boundary === 'night_shift') {
      return abstainResult({ phase, boundary, action, project, accountId, userId, op });
    }
    if (account && account.accountId && state.accountId && account.accountId !== state.accountId
      && account.accountId !== resolvedOwnerAccountId()) {
      // Another enrolled account (its own tenant, a share grant, invited
      // membership, …) is outside this owner-mounted policy: explicit ABSTAIN
      // to the pre-existing auth-gate/RBAC/share authorization layer. The
      // instance owner after an account switch still reaches the pure core's
      // fail-closed account_mismatch deny below.
      return abstainResult({ phase, boundary, action, project, accountId, userId, op });
    }

    let device = null;
    if (args.deviceKind === 'local-instance') {
      if (!authOn() && userId === ownerUserId && accountId) device = localInstanceDevice(accountId);
    } else if (args.deviceKind === 'server') {
      if (accountId) device = serverMaterializerDevice(accountId);
    } else if (args.deviceKind === 'legacy-row') {
      // IMM-03: pre-default-on / directly inserted prompt_runs rows carry no
      // server-stamped admission marker. Keep their pre-policy evaluation
      // working for the instance owner only (equivalent to the legacy local
      // owner path); every membership/role/policy/approval fact still applies.
      if (accountId && accountId === resolvedOwnerAccountId()) device = localInstanceDevice(accountId);
    } else if (typeof args.sessionId === 'string' && args.sessionId && accountId) {
      device = sessionDevice(accountId, args.sessionId);
      if (device && device.accountId !== accountId) device = null;
    }

    // Resource claims: at admission the prompt has not leased anything yet;
    // at claim/dispatch the real scheduler lease IS the held claim.
    let resourceClaims = { required: [], held: [] };
    if (phase !== 'admission') {
      const resourceKey = `prompt-run:${promptRow.id}`;
      const held = [];
      if (typeof promptRow.lease_owner === 'string' && promptRow.lease_owner && typeof promptRow.lease_expires_at === 'string' && promptRow.lease_expires_at) {
        held.push({
          resourceKey,
          operationId: `prompt-run:${promptRow.id}`,
          accountId,
          workspaceId: project.workspace_id,
          expiresAt: promptRow.lease_expires_at,
        });
      }
      resourceClaims = { required: [resourceKey], held };
    }

    // The boundary facade may supply ONE effective classification snapshot
    // (policy view + egress source view). Without it the pre-existing resolver
    // is used unchanged. An invalid override fails closed to 'unknown'.
    const classification = args.classification !== undefined
      ? normalizeExecutionClassification(args.classification)
      : resolveClassification(promptRow);
    const cost = resolveCost(promptRow);
    const unattended = resolveUnattended(promptRow, boundary);
    const destination = args.destination ?? { id: 'local:ollama', locality: 'local' };

    // Approval: explicit prompt metadata reference wins (any failure is a deny
    // from the pure core). Otherwise select the most relevant approval bound
    // to this exact operation digest + revision + scope.
    let approvalId = null;
    if (isRecord(meta.executionPolicy) && typeof meta.executionPolicy.approvalId === 'string' && meta.executionPolicy.approvalId) {
      approvalId = meta.executionPolicy.approvalId;
    } else if (accountId) {
      let digest = null;
      try {
        digest = computeOperationDigest({
          action, accountId, workspaceId: project.workspace_id, projectId: project.id,
          operationId: op.operationId, revision: op.revision, details: op.details,
        });
      } catch { digest = null; }
      approvalId = selectApprovalId(state, {
        accountId, workspaceId: project.workspace_id, projectId: project.id,
        digest, revision: op.revision, now: atMs,
      });
    }

    const principal = account ? {
      id: userId,
      accountId: account.accountId,
      // A live first-party auth-gate session (the exact session row resolved
      // into `device`) is the verified identity fact for the session-bound
      // operation; otherwise require a verified `shall_account_identities` row.
      identityVerified: !authOn()
        ? userId === ownerUserId
        : (Boolean(device && device.status === 'active' && device.accountId === accountId)
          || Boolean(db.prepare('SELECT 1 AS ok FROM shall_account_identities WHERE account_id = ? AND verified_at IS NOT NULL LIMIT 1').get(accountId))),
      accountStatus: account.accountStatus === 'active' && account.user?.status === 'active' ? 'active' : String(account.accountStatus ?? 'missing'),
      accountRoles: account.accountRoles,
    } : undefined;

    const request = {
      now: atIso,
      boundary,
      principal,
      workspaceId: project.workspace_id,
      projectId: project.id,
      membership: membershipFor(account, project),
      device: device ?? undefined,
      action,
      operation: {
        id: op.operationId,
        revision: op.revision,
        details: op.details,
      },
      dataClassification: classification,
      destination,
      cost,
      resourceClaims,
      unattended,
      ...(approvalId ? { approval: approvalId } : {}),
    };

    let decision;
    try {
      decision = evaluateExecution(state, request);
    } catch (error) {
      decision = syntheticDeny(error instanceof ExecutionPolicyError ? error.code ?? 'invalid_request' : 'execution_policy/evaluation_failed',
        error?.message ?? 'execution policy evaluation failed', { boundary, action });
    }

    // permissionMode full_admin additionally requires an explicit time-bound
    // execution-policy Full Admin grant for this exact account/workspace/
    // project/action. Expired/revoked grants report their pure-core codes.
    let grantIdUsed = decision.grantId ?? null;
    let grantOutcome = null;
    if (!legacyFullAdminCompat && String(promptRow.permission_mode ?? 'auto') === 'full_admin' && decision.decision === 'allow' && !grantIdUsed) {
      grantOutcome = findMatchingGrant(state, { action, accountId, workspaceId: project.workspace_id, projectId: project.id, now: atMs });
      if (grantOutcome.grant) {
        grantIdUsed = grantOutcome.grant.grantId;
      } else {
        const code = grantOutcome.code ?? 'full_admin_grant_required';
        decision = Object.freeze({
          ...decision,
          decision: 'deny', allowed: false, code,
          reasons: [{ code, message: code === 'full_admin_grant_required'
            ? 'permissionMode full_admin requires a scoped, time-bound execution-policy Full Admin grant'
            : 'the execution-policy Full Admin grant is not active for this operation', ...(grantOutcome.code ? {} : {}) }],
          obligations: [],
        });
      }
    }

    // Approve-once: only the final pre-side-effect boundary consumes. The
    // consumption is persisted BEFORE the caller performs the side effect; a
    // persistence failure fails closed.
    let approvalConsumed = false;
    if (phase === 'side_effect' && decision.decision === 'allow' && decision.approvalId) {
      try {
        const next = consumeApproval(state, {
          approvalId: decision.approvalId,
          operationDigest: decision.operationDigest,
          operationRevision: decision.operationRevision,
          at: atIso,
        });
        const doc = read.doc ?? freshDoc();
        policyTransaction(() => {
          const saved = saveDoc({ ...doc, pure: next });
          appendPolicyAudit({
            before: read.doc ?? null, after: saved,
            actor: { userId, role: userId === ownerUserId ? 'owner' : 'member', source: 'evaluation' },
            mutation: 'approval_consumed', target: { kind: 'approval', id: decision.approvalId },
          });
        });
        approvalConsumed = true;
      } catch (error) {
        const code = error instanceof ExecutionPolicyError ? error.code ?? 'approval_consume_failed' : 'execution_policy/approval_consume_failed';
        decision = syntheticDeny(code, error?.message ?? 'the approval could not be consumed; dispatch blocked', { boundary, action });
      }
    }

    const result = {
      active: true,
      phase,
      boundary,
      allowed: decision.allowed === true,
      decision: decision.decision,
      code: decision.code,
      reasons: decision.reasons,
      approvalRequired: decision.decision === 'requires_approval',
      approvalConsumed,
      grantId: grantIdUsed,
      operation: {
        id: op.operationId,
        revision: op.revision,
        details: op.details,
        digest: decision.operationDigest ?? null,
        action,
      },
      classification,
      destination,
      publicDecision: publicDecision(decision),
      precedence: precedenceForExecutionDecision(decision),
    };
    if (phase === 'admission') {
      result.marker = {
        enabled: true,
        boundary,
        admittedAt: atIso,
        device: args.deviceKind === 'local-instance'
          ? { kind: 'local-instance' }
          : (args.deviceKind === 'server'
            ? { kind: 'server' }
            : (typeof args.sessionId === 'string' && args.sessionId ? { kind: 'session', sessionId: args.sessionId } : null)),
        operation: { id: op.operationId, revision: op.revision, digest: decision.operationDigest ?? null },
        decision: decision.decision,
        code: decision.code,
      };
    }
    return result;
  }

  /**
   * Prompt admission (POST /api/v1/prompts). `actor` = { userId, sessionId }.
   */
  function evaluatePromptAdmission({ prompt, actor = {}, boundary = undefined, destination = null, classification = undefined }) {
    let metadata = isRecord(prompt?.metadata) ? prompt.metadata : null;
    if (!metadata && typeof prompt?.metadataJson === 'string') {
      try { metadata = JSON.parse(prompt.metadataJson); } catch { metadata = {}; }
    }
    const row = {
      id: prompt.id,
      project_id: prompt.projectId,
      prompt_text: prompt.promptText,
      mode: prompt.mode,
      permission_mode: prompt.permissionMode ?? 'auto',
      metadata_json: JSON.stringify(isRecord(metadata) ? metadata : {}),
      attempts: 0,
      lease_owner: null,
      lease_expires_at: null,
    };
    const markedNightShift = (isRecord(metadata?.executionPolicy) && metadata.executionPolicy.unattended === true)
      || (isRecord(metadata?.v7ExecutionBoundary) && metadata.v7ExecutionBoundary.boundary === 'night_shift');
    const effectiveBoundary = boundary === 'mobile' || boundary === 'night_shift'
      ? boundary
      : (markedNightShift ? 'night_shift' : 'api');
    return evaluatePromptOperation(row, {
      userId: actor.userId,
      sessionId: actor.sessionId ?? null,
      deviceKind: actor.sessionId ? 'session' : (actor.deviceKind ?? 'local-instance'),
      boundary: effectiveBoundary,
      phase: 'admission',
      destination: destination ?? undefined,
      ...(classification !== undefined ? { classification } : {}),
    });
  }

  /** Dispatch / retry boundary. `promptRow` is the real prompt_runs row. */
  function evaluatePromptDispatch(promptRow, { phase = 'dispatch', destination = null, boundary = null, classification = undefined } = {}) {
    const meta = parseMeta(promptRow);
    let ctx = {};
    try { ctx = JSON.parse(promptRow?.context_json ?? '{}') ?? {}; } catch { ctx = {}; }
    const userId = typeof ctx.initiatingUserId === 'string' && ctx.initiatingUserId ? ctx.initiatingUserId : ownerUserId;
    const marker = isRecord(meta.v7ExecutionPolicy) ? meta.v7ExecutionPolicy : null;
    const device = marker && isRecord(marker.device) ? marker.device : null;
    const attempts = Number(promptRow?.attempts ?? 0) || 0;
    // V7.1 P0-02: a Night Shift materialized prompt carries a server-stamped
    // boundary marker and the unattended flag, so its claim/dispatch/retry is
    // evaluated as the night_shift boundary (unattended protections apply)
    // instead of falling through as a supervised agent attempt.
    const markedNightShift = (isRecord(meta.v7ExecutionBoundary) && meta.v7ExecutionBoundary.boundary === 'night_shift')
      || (isRecord(meta.executionPolicy) && meta.executionPolicy.unattended === true);
    const effectiveBoundary = boundary ?? (markedNightShift ? 'night_shift' : (attempts > 1 ? 'retry' : 'agent'));
    return evaluatePromptOperation(promptRow, {
      userId,
      sessionId: device && device.kind === 'session' && typeof device.sessionId === 'string' ? device.sessionId : null,
      deviceKind: device && device.kind === 'local-instance'
        ? 'local-instance'
        : (device && device.kind === 'server' ? 'server' : (device ? 'session' : 'legacy-row')),
      boundary: effectiveBoundary,
      phase: phase === 'claim' ? 'claim' : (phase === 'dispatch' ? 'dispatch' : 'side_effect'),
      destination: destination ?? undefined,
      ...(classification !== undefined ? { classification } : {}),
    });
  }

  /* ------------------------------------------------------------------ */
  /* V7.1 P0-03 SW-355 — explicit bootstrap scope (first workspace/project)  */
  /* ------------------------------------------------------------------ */
  //
  // On a fresh database there is no project row yet, so the ordinary prompt
  // operation cannot be scoped (it would deny `project_missing`). The bootstrap
  // scope is an EXPLICIT, fail-closed exception the sink gate must request and
  // that the route only requests while the instance has zero projects:
  //   * only workspace_create / project_create;
  //   * only while `projects` is empty;
  //   * only the server-bound instance owner (userId === ownerUserId);
  //   * only classification 'internal', the kind's own local destination,
  //     cost included 0, unattended false, and a workspace anchor owned by the
  //     owner account;
  //   * no fake project id: projectId stays null everywhere.
  //
  // It reuses the pure `evaluateExecution` decision core for every fact it
  // still has (principal, owner membership, device, classification/destination,
  // cost, claims, policy rules, exact-digest approval validation) and removes
  // ONLY the single reason that structurally cannot exist pre-bootstrap
  // (`project_missing`). Any other deny reason is kept. A bootstrap approval
  // binds the exact bootstrap operation digest with projectId null and is
  // consumed once at this final side_effect phase.

  function bootstrapDenyResult(code, message, facts = {}) {
    const reasons = [{ code, message }];
    const pd = {
      schema: EXECUTION_POLICY_DECISION_SCHEMA,
      decision: 'deny',
      allowed: false,
      code,
      reasons,
      obligations: [],
      evaluatedAt: null,
      boundary: 'api',
      action: 'execute',
      category: null,
      principalId: facts.userId ?? null,
      accountId: facts.accountId ?? null,
      workspaceId: facts.workspaceId ?? null,
      projectId: null,
      operationId: facts.operationId ?? null,
      operationRevision: facts.revision ?? 1,
      operationDigest: null,
      classification: facts.classification ?? 'internal',
      destinationId: isRecord(facts.destination) ? (facts.destination.id ?? null) : null,
      destinationLocality: isRecord(facts.destination) ? (facts.destination.locality ?? null) : null,
      costBasis: 'included',
      costAmountMinor: 0,
      costCeilingMinor: null,
      unattended: false,
      grantId: null,
      grantExpiresAt: null,
      approvalId: null,
      approvalExpiresAt: null,
      toolId: null,
    };
    return {
      active: true,
      phase: 'side_effect',
      boundary: 'api',
      allowed: false,
      decision: 'deny',
      code,
      reasons,
      approvalRequired: false,
      approvalConsumed: false,
      grantId: null,
      operation: facts.operationId
        ? { id: facts.operationId, revision: facts.revision ?? 1, details: facts.details ?? {}, digest: null, action: 'execute' }
        : null,
      classification: facts.classification ?? 'internal',
      destination: isRecord(facts.destination) ? facts.destination : null,
      publicDecision: pd,
      bootstrap: { scope: V7_BOOTSTRAP_POLICY_SCOPE, kind: facts.kind ?? null },
    };
  }

  /**
   * Explicit bootstrap policy evaluation. Callers (the boundary sink gate) must
   * have checked their own fail-closed preconditions; this adapter re-checks
   * the complete bootstrap contract from live DB facts regardless.
   */
  function evaluateBootstrapOperation(args = {}) {
    const input = isRecord(args) ? args : {};
    const kind = typeof input.kind === 'string' ? input.kind : null;
    const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId ? input.workspaceId : null;
    const operationId = typeof input.operationId === 'string' && input.operationId ? input.operationId : null;
    const revision = Number.isInteger(input.revision) && input.revision >= 1 ? input.revision : 1;
    const classification = typeof input.classification === 'string' ? input.classification : 'internal';
    const destination = isRecord(input.destination) ? input.destination : null;
    const hasDetails = Object.prototype.hasOwnProperty.call(input, 'details');
    const details = hasDetails ? input.details : undefined;
    const userId = typeof input.userId === 'string' && input.userId ? input.userId : ownerUserId;
    const deviceKind = input.deviceKind === 'local-instance' ? 'local-instance' : 'session';
    const sessionId = typeof input.sessionId === 'string' && input.sessionId ? input.sessionId : null;
    const facts = { kind, workspaceId, operationId, revision, classification, destination, details, userId };
    const deny = (code, message, extra = {}) => bootstrapDenyResult(code, message, { ...facts, ...extra });

    if (!Object.prototype.hasOwnProperty.call(V7_BOOTSTRAP_POLICY_KINDS, kind ?? '')) {
      return deny('bootstrap_kind_denied', 'bootstrap scope applies only to the first local workspace or project creation');
    }
    if (!workspaceId) return deny('bootstrap_workspace_required', 'bootstrap scope requires a workspace scope anchor');
    if (userId !== ownerUserId) return deny('bootstrap_owner_required', 'bootstrap scope is restricted to the server-bound instance owner');
    if (classification !== 'internal') {
      return deny('bootstrap_classification_denied', 'bootstrap scope only permits the internal classification');
    }
    if (!destination || destination.locality !== 'local' || destination.id !== V7_BOOTSTRAP_POLICY_KINDS[kind]
      || destination.providerId !== undefined || destination.maxClassification !== undefined) {
      return deny('bootstrap_destination_denied', 'bootstrap scope only permits its own local destination');
    }
    if (!operationId || !hasDetails) {
      return deny('bootstrap_operation_required', 'bootstrap scope requires an explicit operation key and details');
    }
    let open = false;
    try { open = Number(db.prepare('SELECT COUNT(*) AS c FROM projects').get()?.c ?? 0) === 0; } catch { open = false; }
    if (!open) {
      return deny('bootstrap_closed', 'bootstrap scope is closed once any project exists; normal project scope applies');
    }
    if (!workspaceInOwnerScope(workspaceId)) {
      return deny('bootstrap_workspace_foreign', 'the bootstrap workspace anchor does not belong to the instance owner');
    }

    const read = readRaw();
    if (read.corrupt) {
      return deny('execution_policy/state_corrupt', 'the persisted execution policy state failed integrity validation; fail closed');
    }
    const state = read.doc?.pure ?? freshPure();
    const atMs = nowMs();
    const atIso = new Date(atMs).toISOString();
    const account = accountForUser(userId);
    const accountId = account?.accountId ?? null;
    if (!account || !accountId) {
      return deny('bootstrap_owner_account_unavailable', 'the server-bound instance owner account is unavailable');
    }
    const principal = {
      id: userId,
      accountId,
      identityVerified: !authOn()
        ? userId === ownerUserId
        : Boolean(db.prepare('SELECT 1 AS ok FROM shall_account_identities WHERE account_id = ? AND verified_at IS NOT NULL LIMIT 1').get(accountId)),
      accountStatus: account.accountStatus === 'active' && account.user?.status === 'active' ? 'active' : String(account.accountStatus ?? 'missing'),
      accountRoles: account.accountRoles,
    };
    let device = null;
    if (deviceKind === 'local-instance') {
      if (!authOn() && userId === ownerUserId && accountId) device = localInstanceDevice(accountId);
    } else if (sessionId && accountId) {
      device = sessionDevice(accountId, sessionId);
      if (device && device.accountId !== accountId) device = null;
    }
    // The bootstrap workspace's real membership role for the server owner
    // (never invented: a workspace-level role is mapped from the live
    // membership row, and an unknown/absent role fails closed in the core).
    let organizationId = null;
    try { organizationId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(workspaceId)?.org_id ?? null; } catch { organizationId = null; }
    const memberRole = (account.memberships ?? [])
      .filter((row) => row.organization_id === organizationId && row.status === 'active' && !row.revoked_at)
      .map((row) => ORG_ROLE_TO_EXECUTION_ROLE[row.role])
      .find(Boolean) ?? null;
    const membership = {
      accountId,
      workspaceId,
      projectId: null,
      status: 'active',
      ...(memberRole ? { role: memberRole } : {}),
    };
    let digest = null;
    try {
      digest = computeOperationDigest({ action: 'execute', accountId, workspaceId, projectId: null, operationId, revision, details });
    } catch { digest = null; }
    let approvalId = null;
    if (digest) {
      approvalId = selectApprovalId(state, { accountId, workspaceId, projectId: null, digest, revision, now: atMs });
    }
    const resourceKey = `bootstrap-run:${workspaceId}`;
    const expiresAt = new Date(atMs + 5 * 60 * 1000).toISOString();
    const request = {
      now: atIso,
      boundary: 'api',
      principal,
      workspaceId,
      projectId: null,
      membership,
      ...(device ? { device } : {}),
      action: 'execute',
      operation: { id: operationId, revision, details },
      dataClassification: classification,
      destination,
      cost: { basis: 'included', amountMinor: 0 },
      resourceClaims: {
        required: [resourceKey],
        held: [{ resourceKey, operationId, accountId, workspaceId, expiresAt }],
      },
      unattended: false,
      ...(approvalId ? { approval: approvalId } : {}),
    };
    let evaluated;
    try {
      evaluated = evaluateExecution(state, request);
    } catch (error) {
      const code = error instanceof ExecutionPolicyError ? (error.code ?? 'invalid_request') : 'execution_policy/evaluation_failed';
      return deny(code, error?.message ?? 'execution policy evaluation failed', { accountId });
    }

    // The ONLY waiver: the pure core requires a project for state-changing
    // actions. Everything else (policy deny / requires_approval, approval
    // digest/scope/expiry, principal, membership, device, classification,
    // destination, cost, claims, unattended) is kept exactly as decided.
    const allReasons = Array.isArray(evaluated.reasons) ? evaluated.reasons : [];
    const excluded = allReasons.filter((entry) => entry?.code === 'project_missing');
    const remaining = allReasons.filter((entry) => entry?.code !== 'project_missing');
    const approvalCodes = new Set(EXECUTION_APPROVAL_REQUIREMENT_CODES);
    const blocking = remaining.filter((entry) => !approvalCodes.has(entry.code));
    let decisionName = 'allow';
    let code = 'allow';
    if (remaining.length > 0) {
      if (blocking.length > 0) { decisionName = 'deny'; code = blocking[0].code; }
      else { decisionName = 'requires_approval'; code = remaining[0].code; }
    }
    const obligations = [];
    if (decisionName === 'allow') {
      obligations.push({ type: 'revalidate_before_side_effect' });
      if (evaluated.approvalId) {
        obligations.push({
          type: 'bind_approval',
          approvalId: evaluated.approvalId,
          accountId,
          operationDigest: evaluated.operationDigest ?? digest,
          operationRevision: evaluated.operationRevision ?? revision,
          expiresAt: evaluated.approvalExpiresAt ?? null,
        });
        obligations.push({ type: 'consume_approval', approvalId: evaluated.approvalId });
      }
    } else if (decisionName === 'requires_approval') {
      obligations.push({
        type: 'obtain_approval',
        approvalBinding: {
          accountId,
          workspaceId,
          projectId: null,
          operationDigest: evaluated.operationDigest ?? digest,
          operationRevision: evaluated.operationRevision ?? revision,
        },
      });
      obligations.push({ type: 'revalidate_before_side_effect' });
    }
    let rebuilt = { ...evaluated, decision: decisionName, allowed: decisionName === 'allow', code, reasons: remaining, obligations };
    let approvalConsumed = false;
    if (rebuilt.allowed === true && evaluated.approvalId) {
      try {
        const next = consumeApproval(state, {
          approvalId: evaluated.approvalId,
          operationDigest: evaluated.operationDigest ?? digest,
          operationRevision: evaluated.operationRevision ?? revision,
          at: atIso,
        });
        const doc = read.doc ?? freshDoc();
        policyTransaction(() => {
          const saved = saveDoc({ ...doc, pure: next });
          appendPolicyAudit({
            before: read.doc ?? null, after: saved,
            actor: { userId, role: userId === ownerUserId ? 'owner' : 'member', source: 'evaluation' },
            mutation: 'approval_consumed', target: { kind: 'approval', id: evaluated.approvalId },
          });
        });
        approvalConsumed = true;
      } catch (error) {
        const failCode = error instanceof ExecutionPolicyError ? (error.code ?? 'approval_consume_failed') : 'execution_policy/approval_consume_failed';
        rebuilt = {
          ...rebuilt,
          decision: 'deny',
          allowed: false,
          code: failCode,
          reasons: [{ code: failCode, message: error?.message ?? 'the approval could not be consumed; dispatch blocked' }],
          obligations: [],
        };
      }
    }
    return {
      active: true,
      phase: 'side_effect',
      boundary: 'api',
      allowed: rebuilt.allowed === true,
      decision: rebuilt.decision,
      code: rebuilt.code,
      reasons: rebuilt.reasons,
      approvalRequired: rebuilt.decision === 'requires_approval',
      approvalConsumed,
      grantId: rebuilt.grantId ?? null,
      operation: {
        id: operationId,
        revision,
        details,
        digest: rebuilt.operationDigest ?? digest ?? null,
        action: 'execute',
      },
      classification,
      destination,
      publicDecision: publicDecision(rebuilt),
      precedence: precedenceForExecutionDecision(rebuilt),
      bootstrap: { scope: V7_BOOTSTRAP_POLICY_SCOPE, kind },
      ...(excluded.length > 0 ? { bootstrapWaivedReasons: ['project_missing'] } : {}),
    };
  }

  return {
    isEnforced,
    status,
    listRules,
    addRule,
    listGrants,
    createGrant,
    listApprovals,
    createApproval,
    revoke,
    switchOwnerAccount,
    reset,
    evaluatePromptAdmission,
    evaluatePromptDispatch,
    evaluateBootstrapOperation,
    seedDefaultPolicyState,
    history,
    resolvePromptClassification: resolveClassification,
    // exported seams for tests/diagnostics (never a route)
    _readRaw: readRaw,
  };
}
