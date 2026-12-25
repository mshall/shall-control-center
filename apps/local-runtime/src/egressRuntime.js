// V7.1 P0-11 — runtime wiring for the pure egress/privacy policy core.
//
// This module is the additive runtime bridge around `packages/shall-product/
// src/egressPolicy.js`. It does not change the classification guard or the
// routing gates: it adds a final, content-bound egress decision immediately
// before a real remote provider/runner can receive content, and persists the
// selected destination policy, owner-declared source classifications,
// approvals and the content-free outbound ledger in the existing
// `workforce_settings` KV table (no migration).
//
// W374-O1: an egress approval is CONSUME-ONCE at allow time. The exact
// approval the pure decision selected is marked consumed (bound to its id,
// operation digest, operation id and channel) inside the same persisted state
// transition that appends the allowed outbound ledger entry. The read →
// decide → ledger append → consume sequence runs under one write lock
// (BEGIN IMMEDIATE, or a SAVEPOINT inside a caller transaction), so two
// concurrent identical attempts cannot both be allowed. A replay is denied
// `deny_approval_consumed` until expiry/revocation and never reaches a sink.
//
// Activation is deliberately explicit and fail-closed:
//   - enforcement is OFF by default for legacy tests/deployments;
//   - it turns ON when SHALL_V7_EGRESS_ENFORCEMENT=1 (or the explicit
//     createApp option) OR when an owner has persisted any egress state via
//     the owner-only /api/v1/v7/egress/* routes;
//   - when ON without a policy the pure core default applies: local-only,
//     zero remote allowlist entries, unknown classification quarantined.
//
// Persistent state key: workforce_settings['v7.egress.state.v1'].
// Only metadata is stored: destination policy, owner source declarations,
// approvals and the whitelisted ledger (never raw prompt/attachment content).

import { createHash } from 'node:crypto';
import {
  EGRESS_OUTBOUND_CHANNELS,
  EGRESS_SOURCE_KINDS,
  EGRESS_SOURCE_TYPES,
  EGRESS_STATE_SCHEMA,
  EGRESS_CLASSIFICATIONS,
  DEFAULT_EGRESS_POLICY,
  EgressPolicyError,
  normalizePolicy,
  normalizeClassification,
  normalizeSource,
  normalizeDestination,
  maxClassification,
  effectiveClassification,
  computeOperationDigest,
  recordOutbound,
  createEgressState,
  grantApproval,
  revokeApproval,
  egressStableStringify,
} from '../../../packages/shall-product/src/egressPolicy.js';

export const V7_EGRESS_STATE_KEY = 'v7.egress.state.v1';
export const V7_EGRESS_STATE_SCHEMA = 'shall.v7.egressRuntime.state.v1';
export const V7_EGRESS_STATE_VERSION = 1;
export const V7_EGRESS_STATUS_SCHEMA = 'shall.v7.egressRuntime.status.v1';
export const V7_EGRESS_DEFAULT_PROVIDER_REGION = 'provider-default';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
const SAFE_NOTE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

function failRuntime(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function isSafeId(value) {
  return typeof value === 'string' && SAFE_ID_RE.test(value);
}

/** Legacy shall-classification values → P0-11 levels. RESTRICTED is unknown/quarantine. */
export function mapLegacyClassification(value) {
  if (typeof value !== 'string') return 'unknown';
  const raw = value.trim().toLowerCase();
  if (raw === 'restricted') return 'unknown';
  try { return normalizeClassification(raw); } catch { return 'unknown'; }
}

function plainClass(value) {
  try { return normalizeClassification(value); } catch { return 'unknown'; }
}

function nowToMs(now) {
  let value;
  try { value = typeof now === 'function' ? now() : now; } catch { throw failRuntime('egress_runtime/clock-error', 'the egress clock is unavailable', 500); }
  if (value instanceof Date) value = value.getTime();
  if (typeof value === 'string') value = Date.parse(value);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw failRuntime('egress_runtime/clock-error', 'the egress clock returned an invalid time', 500);
  return value;
}

/** Destination used by the existing provider CLI dispatch path. Remote by construction. */
export function providerCliDestination(kind, region = V7_EGRESS_DEFAULT_PROVIDER_REGION) {
  if (typeof kind !== 'string' || !kind) throw failRuntime('egress_runtime/invalid_provider', 'provider kind is required');
  if (typeof region !== 'string' || !region) throw failRuntime('egress_runtime/invalid_region', 'egress region is required');
  return normalizeDestination({ locality: 'remote', providerId: `provider_cli:${kind}`, region });
}

/** Destination used by the external proactive-webhook (telemetry-style) boundary. */
export function webhookDestination(url) {
  let origin;
  try { origin = new URL(String(url)).origin; } catch { throw failRuntime('egress_runtime/invalid_destination', 'webhook URL is invalid'); }
  const token = sha256Hex(origin).slice(0, 16);
  return normalizeDestination({ locality: 'remote', providerId: 'webhook', region: `origin-${token}` });
}

function freshRuntimeState() {
  return {
    schema: V7_EGRESS_STATE_SCHEMA,
    version: V7_EGRESS_STATE_VERSION,
    policy: normalizePolicy(DEFAULT_EGRESS_POLICY),
    policyUpdatedAt: null,
    policyUpdatedBy: null,
    classificationSeq: 0,
    classifications: [],
    egress: createEgressState(),
  };
}

function bareState(state) {
  return {
    schema: V7_EGRESS_STATE_SCHEMA,
    version: V7_EGRESS_STATE_VERSION,
    policy: state.policy,
    policyUpdatedAt: state.policyUpdatedAt ?? null,
    policyUpdatedBy: state.policyUpdatedBy ?? null,
    classificationSeq: state.classificationSeq,
    classifications: state.classifications,
    egress: state.egress,
  };
}

function integrityOf(state) {
  return `sha256:${sha256Hex(egressStableStringify(bareState(state)))}`;
}

function validateDeclaration(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !/^egdecl-[0-9]{6}$/.test(raw.id)) return null;
  const classification = plainClass(raw.classification);
  if (classification !== raw.classification) return null;
  for (const key of ['promptId', 'workItemId', 'operationId', 'sourceId']) {
    if (raw[key] !== null && raw[key] !== undefined && !isSafeId(raw[key])) return null;
  }
  if (!raw.promptId && !raw.workItemId && !raw.operationId && !raw.sourceId) return null;
  if (typeof raw.declaredBy !== 'string' || !isSafeId(raw.declaredBy)) return null;
  if (typeof raw.declaredAt !== 'string' || !Number.isFinite(Date.parse(raw.declaredAt))) return null;
  if (raw.note !== null && raw.note !== undefined && !SAFE_NOTE_RE.test(String(raw.note))) return null;
  return Object.freeze({
    id: raw.id,
    classification,
    promptId: raw.promptId ?? null,
    workItemId: raw.workItemId ?? null,
    operationId: raw.operationId ?? null,
    sourceId: raw.sourceId ?? null,
    note: raw.note ?? null,
    declaredBy: raw.declaredBy,
    declaredAt: new Date(Date.parse(raw.declaredAt)).toISOString(),
    revokedAt: raw.revokedAt ?? null,
    revokedBy: raw.revokedBy ?? null,
  });
}

export function createV7EgressRuntime({
  db,
  now = () => Date.now(),
  enabled = false,
  region = V7_EGRESS_DEFAULT_PROVIDER_REGION,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createV7EgressRuntime requires a database');
  const flagEnabled = enabled === true;
  const regionSafe = isSafeId(region) ? region : V7_EGRESS_DEFAULT_PROVIDER_REGION;
  const attemptScopes = new Map();
  // V7.1 P0-02 boundary facade seam: the facade resolves ONE effective
  // classification snapshot for the operation (policy view + egress sources)
  // and the final egress decision consumes that same value, never an
  // independently derived class. Inactive (null) without the facade.
  let boundaryClassificationResolver = null;
  let attemptSavepointSeq = 0;

  const nowMs = () => nowToMs(now);
  const nowIso = () => new Date(nowMs()).toISOString();

  function readRaw() {
    let row = null;
    try { row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY) ?? null; }
    catch (error) { return { present: false, corrupt: true, state: null, error: 'state-unavailable' }; }
    if (!row) return { present: false, corrupt: false, state: freshRuntimeState(), error: null };
    try {
      const parsed = JSON.parse(row.value_json);
      if (!isRecord(parsed) || parsed.schema !== V7_EGRESS_STATE_SCHEMA || parsed.version !== V7_EGRESS_STATE_VERSION) {
        return { present: true, corrupt: true, state: null, error: 'state-schema' };
      }
      const restored = bareState(parsed);
      const expected = integrityOf(restored);
      if (typeof parsed.integrity !== 'string' || parsed.integrity !== expected) {
        return { present: true, corrupt: true, state: null, error: 'state-integrity' };
      }
      // Validate every persisted shape. Any malformed row is corrupt and fails closed.
      const policy = normalizePolicy(restored.policy);
      if (!Number.isInteger(restored.classificationSeq) || restored.classificationSeq < 0 || !Array.isArray(restored.classifications)) {
        return { present: true, corrupt: true, state: null, error: 'state-classifications' };
      }
      const classifications = [];
      for (const raw of restored.classifications) {
        const decl = validateDeclaration(raw);
        if (!decl) return { present: true, corrupt: true, state: null, error: 'state-classification-invalid' };
        classifications.push(decl);
      }
      const eg = restored.egress;
      if (!isRecord(eg) || eg.schema !== EGRESS_STATE_SCHEMA || !Array.isArray(eg.approvals) || !Array.isArray(eg.ledger)
        || typeof eg.approvalSeq !== 'number' || typeof eg.ledgerSeq !== 'number') {
        return { present: true, corrupt: true, state: null, error: 'state-egress-invalid' };
      }
      return {
        present: true, corrupt: false, error: null,
        state: { ...restored, policy, classifications, egress: eg },
      };
    } catch {
      return { present: true, corrupt: true, state: null, error: 'state-parse' };
    }
  }

  function saveState(state) {
    const clean = bareState(state);
    const doc = { ...clean, integrity: integrityOf(clean) };
    const saved = JSON.stringify(doc);
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(V7_EGRESS_STATE_KEY, saved, nowIso());
    return { ...clean, integrity: doc.integrity };
  }

  function isEnforced() {
    const read = readRaw();
    return flagEnabled || read.present || read.corrupt;
  }

  function stateForUpdate() {
    const read = readRaw();
    if (read.corrupt) throw failRuntime('egress_runtime/state_corrupt', 'the persisted egress state is corrupt; reset it with a new owner policy', 409);
    return read;
  }

  function publicDecision(decision) {
    if (!decision || typeof decision !== 'object') return null;
    return {
      decision: decision.decision,
      allowed: decision.allowed === true,
      code: decision.code,
      reason: decision.reason ?? null,
      ownerAction: decision.ownerAction ?? null,
      classification: decision.classification ?? 'unknown',
      channel: decision.channel ?? null,
      operationId: decision.operationId ?? null,
      operationDigest: decision.operationDigest ?? null,
      destination: decision.destination ?? null,
      approvalId: decision.approvalId ?? null,
      approvedBy: decision.approvedBy ?? null,
      approvalExpiresAt: decision.approvalExpiresAt ?? null,
      basis: decision.basis ?? null,
      quarantined: decision.quarantined === true,
      evaluatedAt: decision.evaluatedAt ?? null,
    };
  }

  function syntheticDecision(code, operationId, channel, destination, detail) {
    return {
      schema: 'shall.egressPolicy.decision.v1',
      evaluatedAt: new Date(nowMs()).toISOString(),
      operationId: operationId ?? null,
      operationDigest: null,
      channel: channel ?? null,
      destination: destination ?? null,
      classification: 'unknown', classificationRank: 4,
      sourceTags: [], sourceCount: 0, contributors: [],
      quarantined: true, decision: 'deny', allowed: false,
      code, reason: detail ?? 'the egress decision could not be completed; remote dispatch is blocked',
      ownerAction: 'Inspect GET /api/v1/v7/egress/status; repair/reset the owner egress policy or state, then retry.',
      basis: null, approvedBy: null, approvalId: null, approvalExpiresAt: null,
    };
  }

  function safeBlockReason(decision) {
    const code = typeof decision?.code === 'string' ? decision.code : 'egress_runtime/denied';
    const ownerAction = typeof decision?.ownerAction === 'string' && decision.ownerAction ? ` ${decision.ownerAction}` : '';
    return `Egress policy blocked remote dispatch (${code}). No remote provider was called.${ownerAction}`.slice(0, 1000);
  }

  /* ------------------------------------------------------------------ */
  /* Source classification derivation (content-free)                     */
  /* ------------------------------------------------------------------ */

  function contextSensitivityMap() {
    const out = new Map();
    try {
      const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('v7.context.state.v1');
      if (!row) return out;
      const doc = JSON.parse(row.value_json);
      const policies = doc?.managerState?.policies;
      if (!Array.isArray(policies)) return out;
      for (const policy of policies) {
        if (policy && typeof policy.projectId === 'string' && typeof policy.sensitivity === 'string') out.set(policy.projectId, policy.sensitivity);
      }
    } catch { /* no readable context policy → unknown */ }
    return out;
  }

  function contextSensitivityClass(sensitivity) {
    if (sensitivity === 'standard') return 'internal';
    if (sensitivity === 'sensitive') return 'confidential';
    if (sensitivity === 'restricted') return 'highly_confidential';
    return 'unknown';
  }

  function declarationClasses(state, match) {
    const out = [];
    for (const decl of state.classifications) {
      if (decl.revokedAt !== null) continue;
      let hit = false;
      if (match.promptId && decl.promptId === match.promptId) hit = true;
      if (match.workItemId && decl.workItemId === match.workItemId) hit = true;
      if (match.operationId && decl.operationId === match.operationId) hit = true;
      if (match.sourceId && decl.sourceId === match.sourceId) hit = true;
      if (hit) out.push(decl.classification);
    }
    return out;
  }

  /**
   * Owner declarations resolve an unknown source classification. A concrete
   * existing classification can only be raised (max), never lowered.
   */
  function resolveClass(base, declared) {
    const concrete = [];
    if (base !== 'unknown') concrete.push(base);
    for (const level of declared) if (level !== 'unknown') concrete.push(level);
    if (concrete.length === 0) return 'unknown';
    return maxClassification(concrete).level;
  }

  function sourceDescriptor(id, kind, sourceType, classification, tags) {
    return normalizeSource({
      id, kind, sourceType,
      classification: plainClass(classification),
      ...(Array.isArray(tags) && tags.length ? { tags } : {}),
    });
  }

  /**
   * Authoritative work_items.classification column fact (W298-D1). The column
   * is NOT prompt metadata: it is the work item's canonical classification and
   * must feed the same source model as owner declarations. Legacy unknown /
   * restricted values fail closed to 'unknown' (egress quarantine). A missing
   * work item reads as unknown rather than silently 'internal'.
   */
  function workItemClassificationFact(workItemId) {
    if (typeof workItemId !== 'string' || !workItemId) return 'unknown';
    try {
      const row = db.prepare('SELECT classification FROM work_items WHERE id = ?').get(workItemId);
      if (!row) return 'unknown';
      return mapLegacyClassification(row.classification);
    } catch { return 'unknown'; }
  }

  function collectPromptSources(promptRun, state, operationId, policyClassification = 'unknown') {
    const sources = [];
    const used = new Set();
    const uniqueId = (base) => {
      const safeBase = isSafeId(base) ? base : `source-${sources.length + 1}`;
      let id = safeBase; let n = 2;
      while (used.has(id)) { id = `${safeBase.slice(0, 140)}-${n}`; n += 1; }
      used.add(id); return id;
    };
    const add = (raw) => {
      try {
        const normalized = normalizeSource(raw);
        const id = uniqueId(normalized.id);
        if (id !== normalized.id) {
          sources.push(sourceDescriptor(id, normalized.kind, normalized.sourceType, normalized.classification, normalized.tags));
        } else {
          sources.push(normalized);
        }
      } catch {
        const id = uniqueId(`invalid-source-${sources.length + 1}`);
        sources.push(sourceDescriptor(id, 'prompt_revision', 'unknown', 'unknown', undefined));
      }
    };

    let meta = {};
    let metaInvalid = false;
    try {
      const parsed = JSON.parse(promptRun.metadata_json ?? '{}');
      if (isRecord(parsed)) meta = parsed; else metaInvalid = true;
    } catch { metaInvalid = true; }

    const egressMeta = isRecord(meta.egress) ? meta.egress : null;
    let metadataDeclared = 'unknown';
    if (metaInvalid) metadataDeclared = 'unknown';
    else if (meta.egressClassification !== undefined) metadataDeclared = mapLegacyClassification(meta.egressClassification);
    else if (meta.dataClass !== undefined) metadataDeclared = mapLegacyClassification(meta.dataClass);
    else if (egressMeta && egressMeta.classification !== undefined) metadataDeclared = mapLegacyClassification(egressMeta.classification);

    const workItemIdForDecl = promptRun.work_item_id ?? null;
    const promptDeclared = declarationClasses(state, { promptId: promptRun.id, workItemId: workItemIdForDecl, operationId });
    const promptClassification = resolveClass(metadataDeclared, promptDeclared);
    const promptSourceId = `prompt:${promptRun.id}`;
    const promptSourceDeclared = declarationClasses(state, { sourceId: promptSourceId });
    const finalPromptClass = resolveClass(promptClassification, promptSourceDeclared);
    add(sourceDescriptor(promptSourceId, 'prompt_revision', 'owner', finalPromptClass, ['prompt_revision']));

    // Explicit metadata sources (derived summaries, reviewer handoffs, cached
    // outputs, tool outputs, file previews, logs, …) are metadata-only: any
    // raw text key is rejected by normalizeSource and becomes unknown.
    const metaSources = egressMeta && Array.isArray(egressMeta.sources) ? egressMeta.sources.slice(0, 64) : [];
    for (let i = 0; i < metaSources.length; i += 1) {
      const raw = metaSources[i];
      if (!isRecord(raw)) {
        add(sourceDescriptor(uniqueId(`prompt-meta:${promptRun.id}:${i}`), 'prompt_revision', 'unknown', 'unknown'));
        continue;
      }
      const rawId = isSafeId(raw.id) ? raw.id : `prompt-meta:${promptRun.id}:${i}`;
      const kind = EGRESS_SOURCE_KINDS.includes(raw.kind) ? raw.kind : 'prompt_revision';
      const sourceType = EGRESS_SOURCE_TYPES.includes(raw.sourceType) ? raw.sourceType : 'unknown';
      let base = mapLegacyClassification(raw.classification);
      const declared = declarationClasses(state, { sourceId: raw.id });
      if (declared.length) base = resolveClass(base, declared);
      const candidate = {
        ...(isSafeId(raw.id) ? { id: raw.id } : { id: uniqueId(rawId) }),
        kind, sourceType, classification: base,
        ...(Array.isArray(raw.tags) ? { tags: raw.tags.filter((tag) => typeof tag === 'string') } : {}),
        ...(raw.kind === 'derived_summary' && Array.isArray(raw.derivedFrom) ? { derivedFrom: raw.derivedFrom } : {}),
      };
      if (isSafeId(raw.id) && used.has(raw.id)) candidate.id = uniqueId(rawId);
      add(candidate);
    }

    // Context Manager injection provenance recorded by the real worker.
    const injection = isRecord(meta.contextInjection) ? meta.contextInjection : null;
    if (injection && Array.isArray(injection.provenance)) {
      const sensitivity = contextSensitivityMap();
      const contextClass = contextSensitivityClass(sensitivity.get(injection.projectId ?? promptRun.project_id));
      for (const prov of injection.provenance) {
        if (!isRecord(prov) || !isSafeId(prov.id)) continue;
        let base = prov.classification !== undefined ? mapLegacyClassification(prov.classification) : contextClass;
        const declared = declarationClasses(state, { sourceId: prov.id });
        if (declared.length) base = resolveClass(base, declared);
        const sourceType = EGRESS_SOURCE_TYPES.includes(prov.sourceType) ? prov.sourceType : 'unknown';
        add(sourceDescriptor(prov.id, prov.itemType === 'current_requirement' ? 'context_entry' : 'context_entry', sourceType, base));
      }
    }

    // Attachments linked to this prompt run (bytes stay local; only metadata is classified here).
    let attachments = [];
    try { attachments = db.prepare('SELECT id FROM attachments WHERE prompt_run_id = ? AND project_id = ?').all(promptRun.id, promptRun.project_id); }
    catch { attachments = []; }
    for (const att of attachments) {
      let base = 'unknown';
      const declared = declarationClasses(state, { sourceId: att.id });
      if (declared.length) base = resolveClass(base, declared);
      add(sourceDescriptor(att.id, 'attachment', 'file', base));
    }

    // Current traceability requirements for this prompt (prompt-derived).
    let requirements = [];
    try { requirements = db.prepare('SELECT id FROM prompt_requirements WHERE prompt_id = ?').all(promptRun.id); }
    catch { requirements = []; }
    for (const req of requirements) {
      // IMM-02/W784: a current requirement is owner-authorised prompt-derived
      // text. Its class is MAX(declared prompt metadata class, the execution
      // policy content classification passed by the caller) — unknown metadata
      // must not turn an ordinary requirement-bearing prompt into a quarantine.
      let base = resolveClass(finalPromptClass, [policyClassification]);
      const declared = declarationClasses(state, { sourceId: req.id });
      if (declared.length) base = resolveClass(base, declared);
      add(sourceDescriptor(req.id, 'prompt_revision', 'current_requirement', base));
    }

    return sources;
  }

  function collectWorkItemSources(workItemId, state, operationId) {
    const declared = declarationClasses(state, { workItemId, operationId });
    const columnClass = workItemClassificationFact(workItemId);
    // Max over the owner declarations and the authoritative column classification.
    // An unknown column (restricted / missing / unreadable) fails closed and is
    // not resolved by an owner declaration to a concrete class.
    const base = columnClass === 'unknown' ? 'unknown' : resolveClass(columnClass, declared);
    return [sourceDescriptor(`work-item:${workItemId}`, 'prompt_revision', 'owner', base, ['work_item'])];
  }

  function collectGenericSources({ operationId, sourceId, kind, sourceType, projectId }, state) {
    const id = isSafeId(sourceId) ? sourceId : `operation:${operationId.replace(/[^A-Za-z0-9._:@-]/g, '-').slice(0, 120)}`;
    const declared = declarationClasses(state, { operationId, sourceId: id });
    const base = resolveClass('unknown', declared);
    const safeKind = EGRESS_SOURCE_KINDS.includes(kind) ? kind : 'telemetry';
    const safeType = EGRESS_SOURCE_TYPES.includes(sourceType) ? sourceType : 'system';
    return [sourceDescriptor(id, safeKind, safeType, base)];
  }

  /* ------------------------------------------------------------------ */
  /* V7.1 P0-02 single effective classification snapshot (facade only)   */
  /* ------------------------------------------------------------------ */

  /**
   * The first source produced by collectPromptSources/collectWorkItemSources/
   * collectGenericSources is always the operation's own primary source. A
   * facade snapshot is combined with that source by MAX, never by replacement
   * (W298-D1): a lower boundary snapshot must never override a higher egress
   * source (owner declaration, work_items.classification column, attachment,
   * context provenance, ...). Unknown is the highest rank in the egress model,
   * so an unknown on either side keeps the operation quarantined.
   */
  function applyBoundaryClassification(sources, level) {
    const safeLevel = EGRESS_CLASSIFICATIONS.includes(level) ? level : 'unknown';
    if (!Array.isArray(sources) || sources.length === 0) {
      return [sourceDescriptor('boundary:primary', 'prompt_revision', 'unknown', safeLevel)];
    }
    const primary = sources[0];
    const primaryLevel = EGRESS_CLASSIFICATIONS.includes(primary.classification) ? primary.classification : 'unknown';
    // The egress primary source is 'unknown' when metadata/declarations did not
    // derive a class (the metadata-only default). The policy view supplies that
    // class, as it always did. Once the primary source IS concrete, the policy
    // snapshot can only raise it (max) — never lower a higher egress source.
    // An explicit unknown on a non-primary source (attachment, context, ...) is
    // still part of effectiveClassification below and stays quarantine.
    const combinedLevel = primaryLevel === 'unknown'
      ? safeLevel
      : maxClassification([primaryLevel, safeLevel]).level;
    const next = [sourceDescriptor(primary.id, primary.kind, primary.sourceType, combinedLevel,
      Array.isArray(primary.tags) ? primary.tags : undefined), ...sources.slice(1)];
    return next;
  }

  /**
   * Effective classification for ONE prompt, starting from the execution
   * policy's classification view (classifyContent + declared metadata) instead
   * of the egress metadata-only default. Pure: reads state, writes no ledger.
   */
  function promptBoundaryClassification(promptRow, { promptClassification = 'unknown' } = {}) {
    const read = readRaw();
    if (read.corrupt) return 'unknown';
    try {
      const state = read.state ?? freshRuntimeState();
      const operationId = `prompt-run:${promptRow?.id}`;
      const policyClass = EGRESS_CLASSIFICATIONS.includes(promptClassification) ? promptClassification : 'unknown';
      const sources = collectPromptSources(promptRow, state, operationId, policyClass);
      const overridden = applyBoundaryClassification(sources, policyClass);
      return effectiveClassification(overridden).level;
    } catch { return 'unknown'; }
  }

  /**
   * Effective classification for ONE work item (W298-D1): max over the execution
   * policy's classification view and the egress work-item source model — the
   * canonical work_items.classification column plus owner workItemId /
   * operationId declarations. Pure: reads state, writes no ledger.
   */
  function workItemBoundaryClassification(workItemId, { classification = 'unknown' } = {}) {
    const read = readRaw();
    if (read.corrupt) return 'unknown';
    try {
      const state = read.state ?? freshRuntimeState();
      const operationId = `work-item:${workItemId}`;
      const sources = collectWorkItemSources(workItemId, state, operationId);
      // For a work item an 'unknown' source is authoritative (restricted /
      // missing / unreadable column), not the metadata-only default: never let
      // the policy content view resolve it to a concrete class. Fail closed.
      if (sources[0]?.classification === 'unknown') return 'unknown';
      const combined = applyBoundaryClassification(sources, EGRESS_CLASSIFICATIONS.includes(classification) ? classification : 'unknown');
      return effectiveClassification(combined).level;
    } catch { return 'unknown'; }
  }

  /**
   * Record the final egress decision for a direct-execute attempt that the
   * execution-policy layer denied BEFORE provider dispatch (W298-D1). The ONE
   * boundary classification snapshot is applied with the same MAX rule as the
   * final gate, so the content-free ledger records exactly the classification
   * the boundary decision used. No sink is called; only the ledger decision is
   * persisted. Callers pass local-only classifications (confidential /
   * highly_confidential / unknown) that egress always denies on a remote
   * destination, so this can never record an allow for a denied attempt.
   */
  function recordWorkItemBoundaryDenial({ workItemId, content = '', provider, destination = null, classification = 'unknown' } = {}) {
    if (typeof workItemId !== 'string' || !workItemId) return null;
    const read = readRaw();
    if (read.corrupt) return null;
    try {
      const state = read.state ?? freshRuntimeState();
      const operationId = `work-item:${workItemId}`;
      let sources = collectWorkItemSources(workItemId, state, operationId);
      sources = applyBoundaryClassification(sources, EGRESS_CLASSIFICATIONS.includes(classification) ? classification : 'unknown');
      const dest = destination ?? providerCliDestination(typeof provider === 'string' && provider ? provider : 'codex', regionSafe);
      const outcome = evaluateAndRecord({
        operationId,
        content: typeof content === 'string' ? content : '',
        sources, destination: dest, channel: 'dispatch',
      });
      return { decision: publicDecision(outcome.decision), entry: outcome.entry };
    } catch { return null; }
  }

  function setBoundaryClassificationResolver(fn) {
    boundaryClassificationResolver = typeof fn === 'function' ? fn : null;
  }

  function resolveAttempt(context) {
    if (!isRecord(context) || typeof context.executionId !== 'string' || !context.executionId) return null;
    let ex = null;
    try { ex = db.prepare('SELECT prompt_run_id, work_item_id, project_id FROM execution_contexts WHERE execution_id = ?').get(context.executionId) ?? null; } catch { ex = null; }
    let promptRun = null;
    if (ex?.prompt_run_id) {
      try { promptRun = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(ex.prompt_run_id) ?? null; } catch { promptRun = null; }
    }
    let workItemId = promptRun?.work_item_id ?? ex?.work_item_id ?? null;
    const projectId = promptRun?.project_id ?? ex?.project_id ?? (typeof context.projectId === 'string' ? context.projectId : null);
    return { promptRun, workItemId, projectId, attempts: Number(promptRun?.attempts ?? 0) };
  }

  /* ------------------------------------------------------------------ */
  /* Final evaluation + redacted ledger persistence                     */
  /* ------------------------------------------------------------------ */

  function evaluateAndRecordUnlocked({ operationId, content, sources, destination, channel }) {
    const read = readRaw();
    if (read.corrupt) {
      return { decision: syntheticDecision('egress_runtime/state_corrupt', operationId, channel, destination, 'the persisted egress state failed integrity validation; remote dispatch is blocked'), entry: null };
    }
    const state = read.state;
    try {
      const normalizedDestination = normalizeDestination(destination);
      const safeChannel = EGRESS_OUTBOUND_CHANNELS.includes(channel) ? channel : 'dispatch';
      let normalizedSources = [];
      try { normalizedSources = sources.map((s) => normalizeSource(s)); }
      catch {
        normalizedSources = [sourceDescriptor('egress-invalid-source', 'prompt_revision', 'unknown', 'unknown')];
      }
      const effective = effectiveClassification(normalizedSources);
      const digest = computeOperationDigest({ operationId, classification: effective.level, content });
      const { state: nextEgress, decision, entry } = recordOutbound(state.egress, {
        now: nowMs(),
        operation: { id: operationId, digest, content, sources: normalizedSources },
        destination: normalizedDestination,
        channel: safeChannel,
        policy: state.policy,
        // W374-O1: the runtime consumes the exact egress approval in the same
        // state transition that records the allowed outbound ledger entry.
        consumeApproval: true,
      });
      const nextState = { ...state, egress: nextEgress };
      // A ledger/claim write failure propagates to the transaction wrapper,
      // which rolls back and returns a fail-closed synthetic denial.
      saveState(nextState);
      return { decision, entry };
    } catch (error) {
      if (error instanceof EgressPolicyError) {
        return { decision: syntheticDecision(error.code ?? 'egress_policy/invalid_request', operationId, channel, destination, error.message), entry: null };
      }
      throw error;
    }
  }

  /**
   * W374-O1 atomic allow/consume: the read of the egress state, the decision,
   * the allowed ledger append and the approval consumption happen under ONE
   * write lock. On a top-level call this is `BEGIN IMMEDIATE` (a second
   * connection/process serializes behind it); inside an existing transaction a
   * SAVEPOINT is used so composition never breaks the caller's transaction.
   * A failure rolls back and returns a fail-closed denial (never an allow).
   */
  function evaluateAndRecord({ operationId, content, sources, destination, channel }) {
    let mode = null;
    let savepoint = null;
    try {
      if (typeof db.isTransaction === 'boolean' && db.isTransaction === true) {
        savepoint = `egress_attempt_${++attemptSavepointSeq}`;
        db.exec(`SAVEPOINT ${savepoint}`);
        mode = 'savepoint';
      } else {
        db.exec('BEGIN IMMEDIATE');
        mode = 'transaction';
      }
    } catch {
      return { decision: syntheticDecision('egress_runtime/ledger_write_failed', operationId, channel, destination, 'the outbound ledger could not be locked; remote dispatch is blocked'), entry: null };
    }
    try {
      const outcome = evaluateAndRecordUnlocked({ operationId, content, sources, destination, channel });
      if (mode === 'transaction') db.exec('COMMIT');
      else if (mode === 'savepoint') db.exec(`RELEASE ${savepoint}`);
      return outcome;
    } catch {
      try {
        if (mode === 'transaction') db.exec('ROLLBACK');
        else if (mode === 'savepoint') {
          db.exec(`ROLLBACK TO ${savepoint}`);
          db.exec(`RELEASE ${savepoint}`);
        }
      } catch { /* the synthetic denial below stands even if rollback fails */ }
      return { decision: syntheticDecision('egress_runtime/ledger_write_failed', operationId, channel, destination, 'the outbound ledger or approval consumption could not be persisted; remote dispatch is blocked'), entry: null };
    }
  }

  function evaluateProviderCli({ provider, prompt, context }) {
    if (typeof prompt !== 'string') {
      return { decision: syntheticDecision('egress_runtime/invalid_payload', 'provider-cli:unknown', 'dispatch', null, 'the outbound provider payload is not text; remote dispatch is blocked'), entry: null };
    }
    const attempt = resolveAttempt(context);
    let operationId;
    let sources;
    let channel = 'dispatch';
    if (attempt?.promptRun) {
      operationId = `prompt-run:${attempt.promptRun.id}`;
      channel = attempt.attempts > 1 ? 'retry' : 'dispatch';
      sources = collectPromptSources(attempt.promptRun, readRaw().state ?? freshRuntimeState(), operationId);
    } else if (attempt?.workItemId) {
      operationId = `work-item:${attempt.workItemId}`;
      sources = collectWorkItemSources(attempt.workItemId, readRaw().state ?? freshRuntimeState(), operationId);
    } else {
      const executionId = typeof context?.executionId === 'string' && isSafeId(context.executionId) ? context.executionId : 'unknown';
      operationId = `execution:${executionId}`;
      sources = collectGenericSources({ operationId, sourceId: `execution:${executionId}`, kind: 'prompt_revision', sourceType: 'unknown' }, readRaw().state ?? freshRuntimeState());
    }
    if (boundaryClassificationResolver) {
      let boundaryClass = null;
      try {
        boundaryClass = boundaryClassificationResolver({ context, promptRun: attempt?.promptRun ?? null, operationId });
      } catch { boundaryClass = 'unknown'; }
      if (typeof boundaryClass === 'string' && boundaryClass) {
        const safeBoundaryClass = EGRESS_CLASSIFICATIONS.includes(boundaryClass) ? boundaryClass : 'unknown';
        // Re-collect prompt-derived requirement sources with the SAME policy
        // classification snapshot the boundary/policy gate used (the primary
        // source is still combined by MAX in applyBoundaryClassification).
        if (attempt?.promptRun) {
          sources = collectPromptSources(attempt.promptRun, readRaw().state ?? freshRuntimeState(), operationId, safeBoundaryClass);
        }
        sources = applyBoundaryClassification(sources, safeBoundaryClass);
      }
    }
    const destination = providerCliDestination(provider, regionSafe);
    return evaluateAndRecord({ operationId, content: prompt, sources, destination, channel });
  }

  function blockedRunnerResult(outcome) {
    const decision = outcome.decision;
    return {
      output: safeBlockReason(decision),
      exitCode: 126,
      durationMs: 0,
      egressBlocked: true,
      egressCode: decision.code,
    };
  }

  /**
   * Wrap the real ExecutionService runner (provider CLI dispatch) with the
   * final remote decision. The runner receives the EXACT prompt the provider
   * would see, so the operation digest binds real outbound payload bytes.
   */
  function wrapProviderCliRunner(baseRunner) {
    if (typeof baseRunner !== 'function') throw new Error('wrapProviderCliRunner requires the real provider runner');
    return async function providerCliEgressRunner(args = {}) {
      if (!isEnforced()) return baseRunner(args);
      let outcome;
      try { outcome = evaluateProviderCli({ provider: args.provider, prompt: args.prompt, context: args.context }); }
      catch {
        outcome = { decision: syntheticDecision('egress_runtime/evaluation_failed', null, 'dispatch', null, 'the egress decision failed; remote dispatch is blocked'), entry: null };
      }
      if (!outcome.decision.allowed) {
        const executionId = args.context?.executionId;
        const scope = typeof executionId === 'string' ? attemptScopes.get(executionId) : null;
        if (scope) scope.denial = outcome;
        return blockedRunnerResult(outcome);
      }
      return baseRunner(args);
    };
  }

  function removeDeniedCheckpoint(execId, workItemId) {
    if (typeof execId !== 'string' || typeof workItemId !== 'string') return 0;
    try {
      const result = db.prepare("DELETE FROM checkpoints WHERE work_item_id = ? AND json_extract(summary_json, '$.execId') = ?").run(workItemId, execId);
      return Number(result?.changes ?? 0);
    } catch { return 0; }
  }

  /**
   * Wrap ExecutionService.dispatch so an egress-denied runner result becomes
   * the existing visible `blocked` outcome (not an unverified "failed" run).
   * The checkpoint row the service wrote for the blocked attempt is removed so
   * an owner retry (after policy/approval changes) can dispatch again.
   */
  function wrapExecutor(executor) {
    if (!executor || typeof executor.dispatch !== 'function') throw new Error('wrapExecutor requires an ExecutionService');
    const dispatchWithEgress = async (args = {}) => {
      const executionId = args?.context?.executionId;
      const scope = { denial: null };
      const previous = typeof executionId === 'string' ? attemptScopes.get(executionId) : null;
      if (typeof executionId === 'string') attemptScopes.set(executionId, scope);
      try {
        const result = await executor.dispatch(args);
        if (scope.denial) {
          const removed = removeDeniedCheckpoint(result?.execId, args?.workItemId);
          const decision = scope.denial.decision;
          return {
            ...result,
            status: 'blocked',
            blocked: true,
            reason: safeBlockReason(decision),
            code: decision.code,
            egress: { ...publicDecision(decision), deniedCheckpointRemoved: removed },
          };
        }
        return result;
      } finally {
        if (typeof executionId === 'string') {
          if (previous) attemptScopes.set(executionId, previous); else attemptScopes.delete(executionId);
        }
      }
    };
    return new Proxy(executor, {
      get(target, prop) {
        if (prop === 'dispatch') return dispatchWithEgress;
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  /* ------------------------------------------------------------------ */
  /* Owner APIs (server-derived actor, no caller-supplied approvedBy)   */
  /* ------------------------------------------------------------------ */

  function status() {
    const read = readRaw();
    const active = flagEnabled || read.present || read.corrupt;
    const state = read.state;
    return {
      schema: V7_EGRESS_STATUS_SCHEMA,
      enabled: active,
      enforcement: active ? (read.corrupt ? 'active_corrupt_fail_closed' : 'active') : 'inactive',
      flagEnabled,
      statePresent: read.present,
      corrupt: read.corrupt,
      corruptReason: read.corrupt ? read.error : null,
      policy: state ? state.policy : DEFAULT_EGRESS_POLICY,
      policyUpdatedAt: state?.policyUpdatedAt ?? null,
      policyUpdatedBy: state?.policyUpdatedBy ?? null,
      approvalCount: state?.egress.approvals.length ?? 0,
      ledgerCount: state?.egress.ledger.length ?? 0,
      classificationCount: state?.classifications.length ?? 0,
      channels: [...EGRESS_OUTBOUND_CHANNELS],
      providerRegion: regionSafe,
      activation: 'SHALL_V7_EGRESS_ENFORCEMENT=1 or an owner-persisted v7.egress.state.v1 state; when active without policy the default is local-only with no remote allowlist',
    };
  }

  function getPolicy() {
    const read = readRaw();
    return { policy: read.state?.policy ?? DEFAULT_EGRESS_POLICY, updatedAt: read.state?.policyUpdatedAt ?? null, updatedBy: read.state?.policyUpdatedBy ?? null, corrupt: read.corrupt };
  }

  function setPolicy(input, actor) {
    if (!isRecord(input)) throw failRuntime('egress_runtime/invalid_policy_body', 'policy body must be an object');
    const policy = normalizePolicy(input);
    const read = readRaw();
    const base = read.corrupt ? freshRuntimeState() : read.state;
    const next = { ...base, policy, policyUpdatedAt: nowIso(), policyUpdatedBy: actor.userId };
    saveState(next);
    return { policy, updatedAt: next.policyUpdatedAt, updatedBy: next.policyUpdatedBy };
  }

  function listApprovals() {
    const read = readRaw();
    return read.state?.egress.approvals ?? [];
  }

  function approve(input, actor) {
    if (!isRecord(input)) throw failRuntime('egress_runtime/invalid_approval_body', 'approval body must be an object');
    const read = stateForUpdate();
    const base = read.state;
    const request = {
      now: nowMs(),
      basis: input.basis,
      approvedBy: actor.userId,
      operationDigest: input.operationDigest,
      classification: input.classification,
      destination: input.destination,
      ...(input.channels !== undefined ? { channels: input.channels } : {}),
      expiresAt: input.expiresAt,
    };
    const granted = grantApproval(base.egress, request);
    const next = { ...base, egress: granted.state };
    saveState(next);
    return granted.approval;
  }

  function revoke(id, actor, reason) {
    const read = stateForUpdate();
    const base = read.state;
    const revoked = revokeApproval(base.egress, {
      now: nowMs(),
      approvalId: id,
      revokedBy: actor.userId,
      ...(reason !== undefined && reason !== null ? { reason } : {}),
    });
    if (revoked.changed) saveState({ ...base, egress: revoked.state });
    return { approval: revoked.approval, changed: revoked.changed };
  }

  function listClassifications() {
    const read = readRaw();
    return read.state?.classifications ?? [];
  }

  function declareClassification(input, actor) {
    if (!isRecord(input)) throw failRuntime('egress_runtime/invalid_classification_body', 'classification body must be an object');
    const classification = plainClass(input.classification);
    if (classification !== String(input.classification ?? '').trim().toLowerCase()
      || !EGRESS_CLASSIFICATIONS.includes(classification)) {
      throw failRuntime('egress_runtime/invalid_classification', `classification must be one of ${EGRESS_CLASSIFICATIONS.join(', ')}`);
    }
    const fields = ['promptId', 'workItemId', 'operationId', 'sourceId'];
    const target = {};
    for (const field of fields) {
      if (input[field] !== undefined && input[field] !== null) {
        if (!isSafeId(input[field])) throw failRuntime('egress_runtime/invalid_target', `${field} must be a safe identifier`);
        target[field] = input[field];
      }
    }
    if (!target.promptId && !target.workItemId && !target.operationId && !target.sourceId) {
      throw failRuntime('egress_runtime/invalid_target', 'a classification declaration needs promptId, workItemId, operationId or sourceId');
    }
    if (target.promptId && !db.prepare('SELECT id FROM prompt_runs WHERE id = ?').get(target.promptId)) {
      throw failRuntime('egress_runtime/prompt_not_found', 'prompt not found', 404);
    }
    if (target.workItemId && !db.prepare('SELECT id FROM work_items WHERE id = ?').get(target.workItemId)) {
      throw failRuntime('egress_runtime/work_item_not_found', 'work item not found', 404);
    }
    let note = null;
    if (input.note !== undefined && input.note !== null) {
      if (typeof input.note !== 'string' || !SAFE_NOTE_RE.test(input.note)) throw failRuntime('egress_runtime/invalid_note', 'note must be a short safe token (no free-text content)');
      note = input.note;
    }
    const read = stateForUpdate();
    const base = read.state;
    const seq = base.classificationSeq + 1;
    const declaration = Object.freeze({
      id: `egdecl-${String(seq).padStart(6, '0')}`,
      classification,
      promptId: target.promptId ?? null,
      workItemId: target.workItemId ?? null,
      operationId: target.operationId ?? null,
      sourceId: target.sourceId ?? null,
      note,
      declaredBy: actor.userId,
      declaredAt: new Date(nowMs()).toISOString(),
      revokedAt: null,
      revokedBy: null,
    });
    const next = { ...base, classificationSeq: seq, classifications: [...base.classifications, declaration] };
    saveState(next);
    return declaration;
  }

  function revokeClassification(id, actor) {
    const read = stateForUpdate();
    const base = read.state;
    const index = base.classifications.findIndex((decl) => decl.id === id);
    if (index === -1) throw failRuntime('egress_runtime/classification_not_found', 'classification declaration not found', 404);
    const current = base.classifications[index];
    if (current.revokedAt !== null) return { declaration: current, changed: false };
    const declaration = Object.freeze({ ...current, revokedAt: new Date(nowMs()).toISOString(), revokedBy: actor.userId });
    const classifications = base.classifications.slice();
    classifications[index] = declaration;
    saveState({ ...base, classifications });
    return { declaration, changed: true };
  }

  function listLedger({ limit = 100 } = {}) {
    const read = readRaw();
    const all = read.state?.egress.ledger ?? [];
    const bounded = Math.min(500, Math.max(1, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 100));
    return { total: all.length, entries: all.slice(-bounded) };
  }

  /**
   * Shared final gate for any other outbound channel (fallback, secondary
   * reviewer, telemetry, file preview, tool call, log). It records the same
   * whitelisted ledger entry and calls the supplied sink ONLY when allowed.
   * W374-O1: an allowed decision consumes the exact egress approval in the
   * same atomic state write as the allowed ledger entry, so the same approval
   * can never authorize a second replay.
   * Runtime paths without such a remote boundary do not call it; tests use it
   * with an injected sink to prove every channel is denied for local-only
   * classifications.
   */
  async function attemptRemote({ operationId, content, destination, channel = 'dispatch', sourceId = null, sourceKind = 'telemetry', sourceType = 'system' } = {}, sink) {
    if (!isSafeId(operationId)) throw failRuntime('egress_runtime/invalid_operation', 'operationId must be a safe identifier');
    if (!isEnforced()) {
      const result = typeof sink === 'function' ? await sink() : undefined;
      return { allowed: true, enforced: false, decision: null, entry: null, result };
    }
    const read = readRaw();
    const sources = collectGenericSources({ operationId, sourceId, kind: sourceKind, sourceType }, read.state ?? freshRuntimeState());
    const outcome = evaluateAndRecord({ operationId, content, sources, destination, channel });
    if (!outcome.decision.allowed) {
      return { allowed: false, enforced: true, decision: outcome.decision, entry: outcome.entry, error: safeBlockReason(outcome.decision), code: outcome.decision.code };
    }
    const result = typeof sink === 'function' ? await sink() : undefined;
    return { allowed: true, enforced: true, decision: outcome.decision, entry: outcome.entry, result };
  }

  /** Guard the proactive external webhook fetch (real remote adapter boundary). */
  function wrapWebhookFetch(baseFetch) {
    if (typeof baseFetch !== 'function') throw new Error('wrapWebhookFetch requires a fetch implementation');
    return async function egressGuardedWebhookFetch(url, init = {}) {
      if (!isEnforced()) return baseFetch(url, init);
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      let payload = null;
      try { payload = JSON.parse(bodyText); } catch { payload = null; }
      const findingId = isRecord(payload?.finding) && isSafeId(payload.finding.id) ? payload.finding.id : 'unknown';
      const operationId = `webhook:${findingId}`;
      const sourceId = `finding:${findingId}`;
      const read = readRaw();
      const sources = collectGenericSources({ operationId, sourceId, kind: 'telemetry', sourceType: 'system' }, read.state ?? freshRuntimeState());
      let destination;
      try { destination = webhookDestination(url); }
      catch {
        return { status: 403, ok: false, statusText: 'egress policy blocked (invalid destination)' };
      }
      const outcome = evaluateAndRecord({ operationId, content: bodyText, sources, destination, channel: 'telemetry' });
      if (!outcome.decision.allowed) {
        return { status: 403, ok: false, statusText: `egress policy blocked (${outcome.decision.code})` };
      }
      return baseFetch(url, init);
    };
  }

  return {
    // state/activation
    isEnforced,
    now: nowMs,
    region: regionSafe,
    status,
    getPolicy,
    setPolicy,
    listApprovals,
    approve,
    revoke,
    listClassifications,
    declareClassification,
    revokeClassification,
    listLedger,
    // real runtime boundaries
    wrapProviderCliRunner,
    wrapExecutor,
    wrapWebhookFetch,
    setBoundaryClassificationResolver,
    promptBoundaryClassification,
    workItemBoundaryClassification,
    recordWorkItemBoundaryDenial,
    // shared final gate for the remaining outbound channels / future adapters
    attemptRemote,
    // library helpers shared with tests/docs
    providerCliDestination: (kind) => providerCliDestination(kind, regionSafe),
    webhookDestination,
  };
}
