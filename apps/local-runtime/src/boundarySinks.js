// V7.1 P0-03 + P0-11 — boundary gate for owner side-effect sinks that were
// previously outside the ExecutionBoundaryFacade.
//
// The prompt-shaped facade (executionBoundaryFacade.js) already owns the
// prompt admission / claim / dispatch / final side-effect / direct-execute /
// Night Shift boundaries. Several consequential owner HTTP actions were still
// unwrapped: permission proposal decisions + Full Admin grant / revoke-all,
// diagnostics safe-repair apply, explicit capture actions, plugin scoped
// actions and connection mutations, and live/staged backup apply.
//
// This module is an ADDITIVE adapter (no new policy rule, no new store, no
// migration). It turns each such operation into a normalised, immutable
// operation descriptor and drives the SAME facade final gate
// (`authorizePromptSideEffect`, i.e. executionPolicy `phase:'side_effect'`)
// with:
//   * a deterministic operation id / revision 1 (so an approval binds the
//     exact operation details digest and a replay is the same operation);
//   * the ONE classification snapshot owned by the facade;
//   * an explicit destination (local by default, remote for provider OAuth
//     connection begin/callback);
//   * cost `included` 0 (no marginal price in this owner-local runtime);
//   * the claim for the owner-sink resource (held by this operation only).
//
// When the facade is OFF (default `enabled:false`) `gate()` is a transparent
// pass-through that performs NO read/write at all.
//
// Remote destinations additionally pass egress's shared final gate
// (`boundary.attemptRemote`) immediately before the effect. That records one
// redacted ledger entry and returns deny/quarantine BEFORE the effect runs;
// unclassified remote operations fail closed (quarantine) and confidential
// data is local-only regardless of policy/approval (pure egress rule).
//
// Every gate decision (allow or deny) appends one content-free audit row
// (`audit_events.action = 'v7.boundary.sink'`). If that audit write fails the
// allow is converted into a deny (`execution_boundary/audit_unavailable`).

import { createHash, randomUUID } from 'node:crypto';

export const BOUNDARY_SINK_SCHEMA = 'shall.executionBoundary.sink.v1';
export const BOUNDARY_SINK_AUDIT_ACTION = 'v7.boundary.sink';

const SAFE_KIND_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256Hex = (value) => createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');

// V7.1 P0-03 SW-355 — the ONE explicit, fail-closed bootstrap scope. It is
// valid only for these two kinds, only while the instance has zero projects,
// only for an internal operation on its own local destination, and only for
// the server-bound instance owner. Any other scope value is denied.
export const BOUNDARY_SINK_BOOTSTRAP_SCOPE = 'bootstrap';
export const BOUNDARY_SINK_BOOTSTRAP_KINDS = Object.freeze({
  workspace_create: 'local:workspace',
  project_create: 'local:project',
});

/** Canonical JSON (sorted keys) — the exact bytes the operation digest binds. */
function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function normalizeDestination(input) {
  if (!isRecord(input)) return null;
  const locality = input.locality === 'remote' ? 'remote' : (input.locality === 'local' ? 'local' : null);
  if (!locality) return null;
  if (typeof input.id !== 'string' || !input.id) return null;
  const out = { id: input.id, locality };
  if (typeof input.providerId === 'string' && input.providerId) out.providerId = input.providerId;
  if (typeof input.region === 'string' && input.region) out.region = input.region;
  if (typeof input.maxClassification === 'string') out.maxClassification = input.maxClassification;
  return out;
}

function localDestination(id) {
  return { id: `local:${id}`, locality: 'local' };
}

/**
 * @param {object} deps
 * @param {object} deps.db                 canonical SQLite handle (audit_events)
 * @param {object|null} deps.boundary      ExecutionBoundaryFacade (null when OFF)
 * @param {boolean} deps.enabled           SHALL_V7_BOUNDARY_FACADE / v7BoundaryFacade
 * @param {Function} deps.now              injected clock (ms)
 * @param {string} deps.ownerUserId        bootstrap owner (legacy local-instance device)
 * @param {string} [deps.defaultWorkspaceId]
 */
export function createBoundarySinkGate({
  db,
  boundary = null,
  enabled = false,
  now = () => Date.now(),
  ownerUserId = null,
  defaultWorkspaceId = null,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createBoundarySinkGate requires a database');
  const on = enabled === true;

  function isEnforced() {
    return on === true && Boolean(boundary) && typeof boundary.authorizePromptSideEffect === 'function';
  }

  /**
   * SW-355: the explicit bootstrap scope is open ONLY while the instance has
   * zero projects. Any unreadable project table fails closed (false).
   */
  function isBootstrapOpen() {
    try {
      return Number(db.prepare('SELECT COUNT(*) AS c FROM projects').get()?.c ?? 0) === 0;
    } catch { return false; }
  }

  function nowMs() {
    try {
      const value = typeof now === 'function' ? now() : now;
      if (value instanceof Date) return value.getTime();
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
    } catch { /* fall through */ }
    return Date.now();
  }

  /**
   * Evaluate (and, on success, consume an exact approval for) one owner sink
   * operation. Never performs the sink effect itself.
   *
   * input = {
   *   kind, operationKey, details, authContext, projectId?, workspaceId?,
   *   classification?, destination?, remote?, channel?, sourceId?,
   * }
   */
  async function gate(input = {}) {
    if (!isEnforced()) {
      return { schema: BOUNDARY_SINK_SCHEMA, enforced: false, allowed: true, skipped: true };
    }

    const atMs = nowMs();
    const atIso = new Date(atMs).toISOString();
    const kind = typeof input.kind === 'string' && SAFE_KIND_RE.test(input.kind) ? input.kind : null;
    const operationKey = typeof input.operationKey === 'string' && input.operationKey ? input.operationKey : null;
    const classificationInput = typeof input.classification === 'string' && input.classification
      ? input.classification : 'internal';
    const destination = normalizeDestination(input.destination) ?? localDestination('runtime');
    // V7.1 P0-03 SW-355: explicit scope. Absent = the normal project-scoped
    // evaluation. 'bootstrap' = the narrowly scoped first-creation path below.
    // Anything else is denied (fail closed) without evaluating policy.
    const requestedScope = input.scope;
    let scope = null;
    let invalidScope = false;
    if (requestedScope !== undefined && requestedScope !== null) {
      if (requestedScope === BOUNDARY_SINK_BOOTSTRAP_SCOPE) scope = BOUNDARY_SINK_BOOTSTRAP_SCOPE;
      else invalidScope = true;
    }

    // ---- auth-derived principal / device (never caller-supplied in a body) ----
    const authContext = isRecord(input.authContext) ? input.authContext : null;
    let userId = ownerUserId;
    let device = { kind: 'local-instance' };
    if (authContext && isRecord(authContext.principal) && typeof authContext.principal.userId === 'string' && authContext.principal.userId) {
      userId = authContext.principal.userId;
      const sessionId = authContext.session && typeof authContext.session.id === 'string' && authContext.session.id
        ? authContext.session.id : null;
      // A session context without a real session id fails closed (device_missing)
      // in the policy adapter instead of silently falling back to local-instance.
      device = { kind: 'session', sessionId };
    }

    // ---- resolve the project / workspace fact scope --------------------------
    let projectId = typeof input.projectId === 'string' && input.projectId ? input.projectId : null;
    let workspaceId = typeof input.workspaceId === 'string' && input.workspaceId ? input.workspaceId : null;
    let projectRow = null;
    if (scope !== BOUNDARY_SINK_BOOTSTRAP_SCOPE) {
      try {
        if (projectId) {
          projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId) ?? null;
        }
        if (!projectId) {
          const ws = workspaceId ?? defaultWorkspaceId;
          if (ws) {
            projectRow = db.prepare('SELECT id, workspace_id FROM projects WHERE workspace_id = ? ORDER BY created_at ASC, id ASC LIMIT 1').get(ws) ?? null;
            if (!workspaceId) workspaceId = ws;
          }
          // SW-355: once ANY project exists, normal project scope applies even
          // if the resolved/default workspace has none. Anchor to the first
          // real project row (never a synthetic id); no project at all stays
          // project_missing / the explicit bootstrap scope is the only allow.
          if (!projectRow) {
            projectRow = db.prepare('SELECT id, workspace_id FROM projects ORDER BY created_at ASC, id ASC LIMIT 1').get() ?? null;
          }
        }
      } catch { projectRow = null; }
    }
    const evaluationProjectId = scope === BOUNDARY_SINK_BOOTSTRAP_SCOPE ? null : (projectId ?? projectRow?.id ?? null);
    if (projectRow && !input.workspaceId) workspaceId = projectRow.workspace_id;

    // ---- normalised, immutable operation descriptor --------------------------
    const details = { ...(isRecord(input.details) ? input.details : {}), kind: kind ?? 'invalid' };
    const detailsJson = canonicalJson(details);
    const detailsSha256 = sha256Hex(detailsJson);
    const rowId = kind
      ? `sink_${kind.slice(0, 20)}_${sha256Hex(`${kind}\n${operationKey ?? ''}`).slice(0, 24)}`
      : `sink_invalid_${randomUUID().slice(0, 8)}`;
    const leaseExpiresAt = new Date(atMs + 5 * 60 * 1000).toISOString();
    const leaseOwner = `owner-sink:${rowId}`;
    const promptText = detailsJson;

    const row = {
      id: rowId,
      project_id: evaluationProjectId,
      prompt_text: promptText,
      mode: 'execute',
      permission_mode: 'auto',
      metadata_json: JSON.stringify({
        executionPolicy: {
          classification: classificationInput,
          cost: { basis: 'included', amountMinor: 0 },
        },
        v7ExecutionPolicy: { device },
      }),
      context_json: JSON.stringify({ initiatingUserId: userId }),
      attempts: 1,
      lease_owner: leaseOwner,
      lease_expires_at: leaseExpiresAt,
    };

    function denyFromInput(code, message) {
      return {
        schema: BOUNDARY_SINK_SCHEMA,
        enforced: true,
        allowed: false,
        decision: 'deny',
        code,
        reasons: [{ code, message }],
        obligations: [],
        kind,
        boundary: 'api',
        operationId: `prompt-run:${rowId}`,
        operationRevision: 1,
        operationDigest: null,
        action: 'execute',
        category: 'execute',
        classification: classificationInput,
        destination,
        cost: { basis: 'included', amountMinor: 0, ceilingMinor: null },
        claims: null,
        operation: null,
        httpStatus: 403,
      };
    }

    // V7.1 P0-03 SW-355: explicit bootstrap contract. Every check fails closed
    // BEFORE any policy allow and before the effect. The bootstrap scope is
    // the only path that evaluates without a project row.
    function bootstrapDenial() {
      if (!Object.prototype.hasOwnProperty.call(BOUNDARY_SINK_BOOTSTRAP_KINDS, kind ?? '')) {
        return denyFromInput('execution_boundary/bootstrap_kind_denied', 'bootstrap scope applies only to the first local workspace or project creation');
      }
      if (!isBootstrapOpen()) {
        return denyFromInput('execution_boundary/bootstrap_closed', 'bootstrap scope is closed once any project exists; normal project scope applies');
      }
      if (input.classification !== 'internal') {
        return denyFromInput('execution_boundary/bootstrap_classification_denied', 'bootstrap scope only permits the explicit internal classification');
      }
      if (input.remote === true || !isRecord(input.destination) || destination.locality !== 'local'
        || destination.id !== BOUNDARY_SINK_BOOTSTRAP_KINDS[kind ?? '']) {
        return denyFromInput('execution_boundary/bootstrap_destination_denied', 'bootstrap scope only permits its explicit local destination');
      }
      if (typeof ownerUserId !== 'string' || !ownerUserId) {
        return denyFromInput('execution_boundary/bootstrap_owner_unavailable', 'the server-bound instance owner is unavailable');
      }
      if (authContext && (!isRecord(authContext.principal) || typeof authContext.principal.userId !== 'string'
        || authContext.principal.userId !== ownerUserId)) {
        return denyFromInput('execution_boundary/bootstrap_owner_required', 'bootstrap scope is restricted to the server-bound instance owner');
      }
      if (!(workspaceId ?? defaultWorkspaceId)) {
        return denyFromInput('execution_boundary/bootstrap_workspace_required', 'bootstrap scope requires a workspace scope anchor');
      }
      return null;
    }

    const claimResourceKey = scope === BOUNDARY_SINK_BOOTSTRAP_SCOPE ? `bootstrap-run:${rowId}` : `prompt-run:${rowId}`;
    let result;
    if (invalidScope) {
      result = denyFromInput('execution_boundary/scope_unknown', 'the requested boundary scope is not supported');
    } else if (!kind) {
      result = denyFromInput('execution_boundary/sink_invalid_kind', 'the boundary sink kind is missing or invalid');
    } else if (!operationKey) {
      result = denyFromInput('execution_boundary/sink_operation_required', 'the boundary sink requires an immutable operation key');
    } else {
      let combined = null;
      let evaluationError = null;
      let bootstrapDenied = null;
      if (scope === BOUNDARY_SINK_BOOTSTRAP_SCOPE) {
        bootstrapDenied = bootstrapDenial();
        if (!bootstrapDenied && typeof boundary.authorizeBootstrapSideEffect !== 'function') {
          bootstrapDenied = denyFromInput('execution_boundary/bootstrap_unsupported', 'the execution boundary facade does not support an explicit bootstrap scope');
        }
      }
      if (!bootstrapDenied) {
        try {
          if (scope === BOUNDARY_SINK_BOOTSTRAP_SCOPE) {
            combined = boundary.authorizeBootstrapSideEffect({
              kind,
              operationId: `prompt-run:${rowId}`,
              revision: 1,
              details: { ...details, scope: BOUNDARY_SINK_BOOTSTRAP_SCOPE, workspaceId: workspaceId ?? defaultWorkspaceId, bootstrap: true },
              workspaceId: workspaceId ?? defaultWorkspaceId,
              classification: 'internal',
              destination,
              userId,
              sessionId: device && device.kind === 'session' ? device.sessionId : null,
              deviceKind: device && device.kind ? device.kind : 'local-instance',
            });
          } else {
            combined = boundary.authorizePromptSideEffect(row, destination);
          }
        } catch (error) {
          evaluationError = error;
          combined = null;
        }
      }
      if (bootstrapDenied) {
        result = bootstrapDenied;
      } else if (!combined || combined.allowed !== true) {
        const code = combined?.code ?? evaluationError?.code ?? 'execution_policy/evaluation_failed';
        const message = combined?.reasons?.[0]?.message ?? evaluationError?.message ?? 'the execution boundary denied this operation';
        const pd = isRecord(combined?.publicDecision) ? combined.publicDecision : {};
        result = {
          ...denyFromInput(code, String(message).slice(0, 500)),
          decision: combined?.decision === 'requires_approval' ? 'requires_approval' : 'deny',
          boundary: combined?.boundary ?? 'api',
          operationId: combined?.operationId ?? `prompt-run:${rowId}`,
          operationRevision: combined?.operationRevision ?? 1,
          operationDigest: combined?.operationDigest ?? null,
          action: combined?.action ?? 'execute',
          category: combined?.category ?? pd.category ?? null,
          classification: combined?.classification ?? classificationInput,
          destination: combined?.destination ?? destination,
          cost: {
            basis: pd.costBasis ?? 'included',
            amountMinor: pd.costAmountMinor ?? 0,
            ceilingMinor: pd.costCeilingMinor ?? null,
          },
          claims: {
            required: [claimResourceKey],
            held: [{
              resourceKey: claimResourceKey,
              operationId: `prompt-run:${rowId}`,
              accountId: pd.accountId ?? null,
              workspaceId: pd.workspaceId ?? null,
              expiresAt: leaseExpiresAt,
            }],
          },
          obligations: Array.isArray(combined?.obligations) ? combined.obligations : [],
          envelope: combined?.envelope ?? null,
          publicDecision: pd,
          operation: {
            action: combined?.action ?? 'execute',
            workspaceId: pd.workspaceId ?? null,
            projectId: pd.projectId ?? null,
            operationId: combined?.operationId ?? `prompt-run:${rowId}`,
            revision: combined?.operationRevision ?? 1,
            details: combined?.operation?.details ?? {
              promptId: rowId, projectId: evaluationProjectId, mode: 'execute',
              promptSha256: detailsSha256, permissionMode: 'auto',
            },
          },
        };
        if (Array.isArray(combined?.reasons) && combined.reasons.length > 0) {
          result.reasons = combined.reasons.slice(0, 40).map((entry) => ({ code: entry.code, message: entry.message }));
        }
      } else {
        const pd = isRecord(combined.publicDecision) ? combined.publicDecision : {};
        const operationId = combined.operationId ?? `prompt-run:${rowId}`;
        const base = {
          schema: BOUNDARY_SINK_SCHEMA,
          enforced: true,
          allowed: true,
          decision: 'allow',
          code: combined.code ?? 'allow',
          reasons: Array.isArray(combined.reasons) ? combined.reasons.slice(0, 40).map((entry) => ({ code: entry.code, message: entry.message })) : [],
          obligations: Array.isArray(combined.obligations) ? combined.obligations.slice(0, 20) : [],
          kind,
          boundary: combined.boundary ?? 'api',
          operationId,
          operationRevision: combined.operationRevision ?? 1,
          operationDigest: combined.operationDigest ?? null,
          action: combined.action ?? 'execute',
          category: combined.category ?? pd.category ?? null,
          classification: combined.classification ?? classificationInput,
          destination: combined.destination ?? destination,
          cost: {
            basis: pd.costBasis ?? 'included',
            amountMinor: pd.costAmountMinor ?? 0,
            ceilingMinor: pd.costCeilingMinor ?? null,
          },
          claims: {
            required: [claimResourceKey],
            held: [{
              resourceKey: claimResourceKey,
              operationId,
              accountId: pd.accountId ?? null,
              workspaceId: pd.workspaceId ?? null,
              expiresAt: leaseExpiresAt,
            }],
          },
          envelope: combined.envelope ?? null,
          publicDecision: pd,
          operation: {
            action: combined.action ?? 'execute',
            workspaceId: pd.workspaceId ?? null,
            projectId: pd.projectId ?? null,
            operationId,
            revision: combined.operationRevision ?? 1,
            details: combined.operation?.details ?? {
              promptId: rowId, projectId: evaluationProjectId, mode: 'execute',
              promptSha256: detailsSha256, permissionMode: 'auto',
            },
          },
          egress: null,
        };

        // Remote destinations also pass egress's ONE shared final gate right
        // here (before the caller runs the effect). Local destinations stay
        // local and are not written to the outbound ledger.
        if (input.remote === true) {
          let outbound = null;
          try {
            outbound = await boundary.attemptRemote({
              operationId,
              content: detailsJson,
              destination,
              channel: typeof input.channel === 'string' && input.channel ? input.channel : 'dispatch',
              sourceId: typeof input.sourceId === 'string' && input.sourceId ? input.sourceId : null,
              sourceKind: typeof input.sourceKind === 'string' && input.sourceKind ? input.sourceKind : 'telemetry',
              sourceType: typeof input.sourceType === 'string' && input.sourceType ? input.sourceType : 'system',
            }, async () => null);
          } catch (error) {
            outbound = { allowed: false, enforced: true, code: error?.code ?? 'egress_runtime/evaluation_failed' };
          }
          const decision = outbound?.decision ?? null;
          const summary = {
            allowed: outbound?.allowed === true,
            enforced: outbound?.enforced === true,
            code: outbound?.code ?? decision?.code ?? null,
            decision: decision?.decision ?? null,
            operationDigest: decision?.operationDigest ?? null,
            classification: decision?.classification ?? null,
            destination: decision?.destination ?? null,
            entrySeq: outbound?.entry?.seq ?? null,
          };
          if (outbound?.allowed !== true) {
            const code = summary.code ?? 'egress_runtime/denied';
            result = {
              ...base,
              allowed: false,
              decision: 'deny',
              code,
              reasons: [{ code, message: typeof outbound?.error === 'string' && outbound.error ? outbound.error : 'the egress boundary denied this remote operation' }],
              egress: summary,
              httpStatus: 403,
            };
          } else {
            result = { ...base, egress: summary };
          }
        } else {
          result = base;
        }
      }
    }

    if (!isRecord(result)) result = denyFromInput('execution_boundary/result_invalid', 'the boundary produced no decision');
    result = {
      ...result,
      scope: scope === BOUNDARY_SINK_BOOTSTRAP_SCOPE ? 'bootstrap' : (invalidScope ? 'invalid' : 'project'),
    };

    // ---- visible, content-free audit row for EVERY decision ------------------
    const auditOk = appendAudit(result, { atIso, userId, evaluationProjectId, detailsSha256, operationKey, details });
    if (!auditOk && result.allowed === true) {
      result = {
        ...result,
        allowed: false,
        decision: 'deny',
        code: 'execution_boundary/audit_unavailable',
        reasons: [{ code: 'execution_boundary/audit_unavailable', message: 'the boundary audit record could not be written; the side effect is blocked' }],
        httpStatus: 403,
      };
    }
    return result;
  }

  function appendAudit(result, { atIso, userId, evaluationProjectId, detailsSha256, operationKey, details }) {
    try {
      const pd = isRecord(result.publicDecision) ? result.publicDecision : {};
      const destination = result.destination && typeof result.destination === 'object'
        ? { id: result.destination.id ?? null, locality: result.destination.locality ?? null } : null;
      const payload = {
        schema: BOUNDARY_SINK_SCHEMA,
        scope: result.scope ?? null,
        kind: result.kind ?? null,
        decision: result.decision ?? 'deny',
        allowed: result.allowed === true,
        code: result.code ?? null,
        boundary: result.boundary ?? 'api',
        operationId: result.operationId ?? null,
        operationRevision: result.operationRevision ?? null,
        operationDigest: result.operationDigest ?? null,
        action: result.action ?? null,
        category: result.category ?? null,
        classification: result.classification ?? null,
        destination,
        cost: result.cost ?? null,
        egress: result.egress ? {
          allowed: result.egress.allowed === true,
          code: result.egress.code ?? null,
          decision: result.egress.decision ?? null,
          operationDigest: result.egress.operationDigest ?? null,
          classification: result.egress.classification ?? null,
          entrySeq: result.egress.entrySeq ?? null,
        } : null,
        reasons: Array.isArray(result.reasons) ? result.reasons.map((entry) => entry?.code ?? null).slice(0, 10) : [],
        detailsSha256,
        operationKeySha256: sha256Hex(operationKey ?? ''),
        at: atIso,
      };
      db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
        VALUES (?,?,?,?,?,?,?)`).run(
        `bsnk_${randomUUID().slice(0, 12)}`,
        atIso,
        typeof details?.tenantId === 'string' ? details.tenantId : null,
        pd.principalId ?? userId ?? null,
        pd.projectId ?? evaluationProjectId ?? null,
        BOUNDARY_SINK_AUDIT_ACTION,
        JSON.stringify(payload),
      );
      return true;
    } catch { return false; }
  }

  return { isEnforced, gate, localDestination, isBootstrapOpen };
}

/** Content hash used to bind an owner-issued request body without storing it. */
export function boundarySinkBodySha256(value) {
  let text;
  try { text = typeof value === 'string' ? value : JSON.stringify(value ?? null); }
  catch { text = ''; }
  return sha256Hex(text);
}

/**
 * Visible denial response shared by every gated owner sink route. It carries
 * the normalised boundary facts (operation facts are sufficient to issue a
 * policy approval for the exact operation digest) and never raw request data.
 */
export function boundarySinkBlockedResponse(c, gate) {
  try { c.header('x-shall-execution-boundary', 'denied'); } catch { /* no header surface */ }
  return c.json({
    error: `Execution boundary blocked this operation (${gate?.code ?? 'execution_boundary/denied'})`,
    code: gate?.code ?? 'execution_boundary/denied',
    executionBoundary: {
      schema: gate?.schema ?? BOUNDARY_SINK_SCHEMA,
      kind: gate?.kind ?? null,
      scope: gate?.scope ?? null,
      decision: gate?.decision ?? 'deny',
      allowed: false,
      boundary: gate?.boundary ?? null,
      operationId: gate?.operationId ?? null,
      operationRevision: gate?.operationRevision ?? null,
      operationDigest: gate?.operationDigest ?? null,
      action: gate?.action ?? null,
      category: gate?.category ?? null,
      classification: gate?.classification ?? null,
      destination: gate?.destination ?? null,
      cost: gate?.cost ?? null,
      claims: gate?.claims ?? null,
      reasons: Array.isArray(gate?.reasons) ? gate.reasons : [],
      obligations: Array.isArray(gate?.obligations) ? gate.obligations : [],
      operation: gate?.operation ?? null,
      egress: gate?.egress ?? null,
    },
  }, Number.isInteger(gate?.httpStatus) ? gate.httpStatus : 403);
}

/** Remote egress destination for one plugin OAuth provider flow. */
export function boundarySinkPluginOAuthDestination(providerId, flow) {
  let region = 'provider-default';
  try {
    const origin = new URL(flow?.authorizationEndpoint ?? flow?.tokenEndpoint).origin;
    region = `origin-${createHash('sha256').update(origin).digest('hex').slice(0, 16)}`;
  } catch { /* provider-default */ }
  return { id: `plugin_oauth:${providerId}:${region}`, locality: 'remote', providerId: `plugin_oauth:${providerId}`, region };
}

/**
 * Remote egress destination for an owner model-registry pull. The region is a
 * deterministic hash of the registry origin so an egress allowlist can name
 * this exact destination without embedding a URL or model identifier.
 */
export function boundarySinkModelRegistryDestination(registry = 'ollama', origin = 'https://huggingface.co') {
  let region = 'origin-default';
  try { region = `origin-${createHash('sha256').update(new URL(origin).origin).digest('hex').slice(0, 16)}`; } catch { /* origin-default */ }
  return { id: `model_registry:${registry}:${region}`, locality: 'remote', providerId: `model_registry:${registry}`, region };
}
