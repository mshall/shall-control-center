// V7.1 P1-08 — read-only ContextManager persisted state -> contextQuality
// adapter.
//
// The pure Context Quality Monitor (packages/shall-product/src/contextQuality.js)
// consumes a caller-supplied metadata envelope. The runtime's real durable
// context lives in `workforce_settings['v7.context.state.v1']` as a
// digest-checked `shall.v7Context.state.v1` document wrapping a
// `shall.contextManager.state.v1` managerState. This module maps that real
// persisted shape (plus caller-supplied current requirements, retrieval
// observations and coverage) into the monitor's input, and nothing else.
//
// Hard boundaries:
//   - read-only: the adapter never mutates the state document, never calls a
//     ContextManager mutator, never approves/edits/pins/revokes/deletes and
//     never persists anything. `DatabaseSync(..., { readOnly: true })` and a
//     single SELECT are the only database access.
//   - no injected content: titles, content, excerpts and tags are never copied
//     into the quality input, report, provenance, audit or route hints. The
//     only derived value that touches stored content is a SHA-256 digest
//     (explicitly marked as derived) and, only when the caller opts in, an
//     explicitly-labelled token estimate. Deleted/revoked/proposed/excluded
//     entries are never hashed, never read for metadata and reach the core as
//     `{ id, status }` only.
//   - no invented facts: dates are echoed from persisted fields only; no
//     createdAt -> reviewedAt fallback, no savedAt/now substitution. Missing
//     token estimates stay unknown (0 in the core, provenance says unknown)
//     unless the caller chooses `tokenEstimateMode: 'estimate'`.
//   - route hints are pure descriptors. Every hint is `autoApply: false` and
//     no function in this module performs an HTTP request.
//
// Directive anchors:
//   docs/implementation/workstreams/v71-context-quality.md
//   docs/implementation/workstreams/v71-context-quality-adapter.md
//   packages/shall-product/src/contextQuality.js
//   packages/shall-product/src/contextManager.js
//   apps/local-runtime/src/v7ContextBackup.js
//   apps/local-runtime/src/contextPrompt.js

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { contextStableStringify } from '../../../packages/shall-product/src/contextManager.js';
import {
  CONTEXT_QUALITY_TRUST_LEVELS,
  assessContextQuality,
} from '../../../packages/shall-product/src/contextQuality.js';

export const CONTEXT_QUALITY_ADAPTER_SCHEMA = 'shall.contextQualityAdapter.v1';
export const CONTEXT_QUALITY_ADAPTER_VERSION = 1;
export const CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA = 'shall.contextQualityAdapter.provenance.v1';
export const CONTEXT_QUALITY_ADAPTER_INPUT_SCHEMA = 'shall.contextQualityAdapter.input.v1';
export const CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA = 'shall.contextQualityAdapter.routeHint.v1';

/** Mirrors V7_CONTEXT_STATE_* in v7ContextBackup.js without importing its fs/backup graph. */
export const CONTEXT_QUALITY_STATE_KEY = 'v7.context.state.v1';
export const CONTEXT_QUALITY_STATE_SCHEMA = 'shall.v7Context.state.v1';
export const CONTEXT_QUALITY_STATE_VERSION = 1;
export const CONTEXT_MANAGER_STATE_SCHEMA = 'shall.contextManager.state.v1';
/** Mirrors PROMPT_CONTEXT_SCHEMA in contextPrompt.js. */
export const CONTEXT_QUALITY_PROMPT_METADATA_SCHEMA = 'shall.promptContextInjection.v1';

export const CONTEXT_QUALITY_TOKEN_ESTIMATE_MODES = Object.freeze(['unknown', 'estimate']);
export const CONTEXT_QUALITY_TOKEN_ESTIMATE_METHOD = 'utf8_bytes_div_4_ceil';
export const CONTEXT_QUALITY_HASH_MODES = Object.freeze(['derive', 'stored-only']);

/** Existing owner-only context API base (apps/local-runtime/src/app.js). */
export const CONTEXT_QUALITY_API_BASE = '/api/v1/v7/context';
/**
 * contextQuality edit-descriptor patch keys that the existing
 * `POST /api/v1/v7/context/entries/:id/edit` route actually accepts. The core
 * additionally allows source/reviewedAt/contentHash, none of which the route
 * accepts; those are reported as unmapped instead of being silently dropped.
 */
export const CONTEXT_QUALITY_API_EDIT_FIELDS = Object.freeze([
  'topic', 'reviewAt', 'reviewIntervalDays', 'expiresAt',
]);
/**
 * Trust levels the existing `POST …/entries/:id/approve` route accepts
 * (ContextManager's persisted vocabulary). The Context Quality core also has
 * `low`; it is mapped below to `untrusted`, the lowest accepted level, with
 * the mapping reported on the hint (never silently dropped).
 */
export const CONTEXT_QUALITY_API_TRUST_LEVELS = Object.freeze(['untrusted', 'reviewed', 'trusted']);
export const CONTEXT_QUALITY_API_TRUST_LEVEL_MAP = Object.freeze({
  untrusted: 'untrusted',
  low: 'untrusted',
  reviewed: 'reviewed',
  trusted: 'trusted',
});

export class ContextQualityAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'ContextQualityAdapterError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const EXCLUDED_STATUSES = Object.freeze(['deleted', 'revoked', 'proposed', 'excluded']);
const EXCLUDED_STATUS_SET = new Set(EXCLUDED_STATUSES);
const EDIT_DESCRIPTOR_FIELD_SET = new Set(CONTEXT_QUALITY_API_EDIT_FIELDS);
const TRUST_LEVEL_SET = new Set(CONTEXT_QUALITY_TRUST_LEVELS);

const INPUT_KEYS = new Set([
  'currentRequirements', 'retrievals', 'retrievalMetadata', 'coverage',
  'tokenEstimateMode', 'contentHashMode', 'requirementSource',
]);
const QUALITY_OPTION_KEYS = ['now', 'clock', 'reviewIntervalDays', 'staleAfterDays', 'lowTrustLevels'];

function fail(code, message) {
  throw new ContextQualityAdapterError(code, message);
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fail('context_quality/invalid_state', 'state contains a value that is not JSON-serialisable');
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Deterministic content digest used as the Context Quality Monitor's opaque
 * `contentHash`. ContextManager does not persist a hash, so the adapter
 * derives one from the already-persisted text: entry.`content` for memories
 * and requirement.`text` for current requirements. Only the digest is ever
 * emitted; the text itself is never copied into quality input, report or
 * provenance. Returns null for a non-string (unknown) value.
 */
export function contextQualityContentHash(text) {
  if (typeof text !== 'string') return null;
  return `sha256:${sha256Hex(text)}`;
}

/**
 * Rough token estimate (ceil UTF-8 bytes / 4). This is NOT a provider token
 * count: it is an explicitly labelled estimate, used only when the caller
 * passes `tokenEstimateMode: 'estimate'` and no stored `tokenEstimate` exists.
 * Returns null for a non-string value.
 */
export function estimateContextQualityTokens(text) {
  if (typeof text !== 'string') return null;
  const bytes = Buffer.byteLength(text, 'utf8');
  return Math.ceil(bytes / 4);
}

function validatePersistedDocument(doc) {
  if (!isRecord(doc)) fail('context_quality/invalid_state', 'state document must be a plain object');
  if (doc.schema !== CONTEXT_QUALITY_STATE_SCHEMA) {
    fail('context_quality/unsupported_state_schema', 'state.schema must be shall.v7Context.state.v1');
  }
  if (doc.version !== CONTEXT_QUALITY_STATE_VERSION) {
    fail('context_quality/unsupported_state_schema', 'state.version must be 1');
  }
  if (!isRecord(doc.managerState) || doc.managerState.schema !== CONTEXT_MANAGER_STATE_SCHEMA) {
    fail('context_quality/invalid_state', 'state.managerState must be a shall.contextManager.state.v1 object');
  }
  if (typeof doc.digest !== 'string' || !/^[0-9a-f]{64}$/.test(doc.digest)) {
    fail('context_quality/invalid_state_digest', 'state.digest must be a 64-hex SHA-256 digest');
  }
  let expected;
  try {
    expected = sha256Hex(contextStableStringify(doc.managerState));
  } catch {
    fail('context_quality/invalid_state', 'state.managerState is not stable-stringifiable');
  }
  if (doc.digest !== expected) {
    fail('context_quality/state_digest_mismatch', 'state.digest does not match the managerState digest');
  }
  return true;
}

function extractManagerState(state) {
  if (!isRecord(state)) fail('context_quality/invalid_state', 'state must be a persisted document or managerState');
  if (state.schema === CONTEXT_QUALITY_STATE_SCHEMA) {
    validatePersistedDocument(state);
    if (!Array.isArray(state.managerState.entries)) {
      fail('context_quality/invalid_state', 'state.managerState.entries must be an array');
    }
    return {
      managerState: state.managerState,
      document: state,
      digestVerified: true,
    };
  }
  if (state.schema === CONTEXT_MANAGER_STATE_SCHEMA) {
    if (!Array.isArray(state.entries)) {
      fail('context_quality/invalid_state', 'managerState.entries must be an array');
    }
    return { managerState: state, document: null, digestVerified: null };
  }
  fail('context_quality/unsupported_state_schema', 'state must be a v7Context document or a contextManager state');
}

function validateInputs(inputs) {
  if (inputs === undefined || inputs === null) return {};
  if (!isRecord(inputs)) fail('context_quality/invalid_inputs', 'inputs must be a plain object');
  for (const key of Object.keys(inputs)) {
    if (!INPUT_KEYS.has(key)) fail('context_quality/invalid_inputs', `unsupported adapter input: ${key}`);
  }
  if (inputs.retrievals !== undefined && inputs.retrievalMetadata !== undefined) {
    fail('context_quality/invalid_inputs', 'provide retrievals or retrievalMetadata, not both');
  }
  return inputs;
}

function validateOptions(options) {
  if (options === undefined || options === null) return {};
  if (!isRecord(options)) fail('context_quality/invalid_options', 'options must be a plain object');
  for (const key of Object.keys(options)) {
    if (!QUALITY_OPTION_KEYS.includes(key)) {
      fail('context_quality/invalid_options', `unsupported adapter option: ${key}`);
    }
  }
  return options;
}

function mapSource(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') return raw;
  if (!isRecord(raw)) return cloneJson(raw);
  // Persisted ContextManager source is { type, ref, capturedAt }. capturedAt
  // is provenance for the ContextManager UI, not a quality input, and the
  // quality core only reads type/ref/status/deleted/revoked/exists.
  const out = {};
  if (typeof raw.type === 'string') out.type = raw.type;
  if (typeof raw.ref === 'string') out.ref = raw.ref;
  if (raw.deleted === true) out.deleted = true;
  if (raw.revoked === true) out.revoked = true;
  if (raw.exists === false) out.exists = false;
  if (typeof raw.status === 'string') out.status = raw.status;
  return Object.keys(out).length === 0 ? null : out;
}

function mapEntries(entries, { tokenEstimateMode, contentHashMode }, provenance) {
  const mapped = [];
  for (let index = 0; index < entries.length; index += 1) {
    const raw = entries[index];
    if (!isRecord(raw)) fail('context_quality/invalid_state', `entry at index ${index} must be an object`);
    if (typeof raw.id !== 'string' || raw.id.trim() === '') {
      fail('context_quality/invalid_state', `entry at index ${index} has no string id`);
    }
    const id = raw.id;
    const status = raw.status === undefined || raw.status === null ? 'approved' : raw.status;
    if (typeof status === 'string' && EXCLUDED_STATUS_SET.has(status)) {
      // Never copy scope/topic/source/hash/tokens/content for entries that
      // cannot be injected. The core records only { id, reason }.
      mapped.push({ id, status });
      provenance.entries.excluded[status] += 1;
      continue;
    }
    const out = { id, status };

    if (raw.scope !== undefined) out.scope = cloneJson(raw.scope);
    out.topic = typeof raw.topic === 'string' ? raw.topic : null;
    if (raw.trustLevel !== undefined) out.trust = raw.trustLevel;
    if (raw.source !== undefined) out.source = mapSource(raw.source);
    out.pinned = raw.pinned === true;
    if (raw.updatedAt !== undefined) out.updatedAt = raw.updatedAt;
    // lastReviewedAt is the persisted review history; no createdAt fallback.
    if (raw.lastReviewedAt !== undefined && raw.lastReviewedAt !== null) out.reviewedAt = raw.lastReviewedAt;
    if (raw.reviewAt !== undefined && raw.reviewAt !== null) out.reviewAt = raw.reviewAt;
    if (raw.reviewIntervalDays !== undefined && raw.reviewIntervalDays !== null) {
      out.reviewIntervalDays = raw.reviewIntervalDays;
    }
    if (raw.expiresAt !== undefined && raw.expiresAt !== null) out.expiresAt = raw.expiresAt;

    let contentHashSource = 'unknown';
    if (typeof raw.contentHash === 'string' && raw.contentHash.trim() !== '') {
      out.contentHash = raw.contentHash.trim();
      contentHashSource = 'stored';
    } else if (contentHashMode === 'derive' && typeof raw.content === 'string') {
      const digest = contextQualityContentHash(raw.content);
      if (digest !== null) {
        out.contentHash = digest;
        contentHashSource = 'derived';
      }
    }
    provenance.entries.contentHash[contentHashSource] += 1;

    let tokenEstimateSource = 'unknown';
    let tokenEstimateValue = null;
    if (Number.isInteger(raw.tokenEstimate) && raw.tokenEstimate >= 0) {
      out.tokenEstimate = raw.tokenEstimate;
      tokenEstimateSource = 'stored';
      tokenEstimateValue = raw.tokenEstimate;
    } else if (tokenEstimateMode === 'estimate' && typeof raw.content === 'string') {
      const estimate = estimateContextQualityTokens(raw.content);
      if (estimate !== null) {
        out.tokenEstimate = estimate;
        tokenEstimateSource = 'estimate';
        tokenEstimateValue = estimate;
      }
    }
    provenance.entries.tokenEstimate[tokenEstimateSource] += 1;

    mapped.push(out);
    provenance.entries.byId.push({
      id,
      contentHashSource,
      tokenEstimateSource,
      tokenEstimate: tokenEstimateValue,
    });
  }
  provenance.entries.byId.sort((a, b) => compareStrings(a.id, b.id));
  return mapped;
}

function mapRequirements(requirements, { contentHashMode }, provenance) {
  const mapped = [];
  for (let index = 0; index < requirements.length; index += 1) {
    const raw = requirements[index];
    if (!isRecord(raw)) fail('context_quality/invalid_requirements', `requirement at index ${index} must be an object`);
    // An invalid id is passed through for the pure core to reject with its
    // own typed contextQuality/invalid-requirement error.
    const out = {
      id: raw.id,
      topic: raw.topic === undefined ? null : raw.topic,
      authorized: raw.authorized === true,
    };
    if (raw.scope !== undefined && raw.scope !== null) out.scope = cloneJson(raw.scope);
    if (typeof raw.authorizedBy === 'string') out.authorizedBy = raw.authorizedBy;
    if (raw.authorizedAt !== undefined) out.authorizedAt = raw.authorizedAt;
    if (raw.expiresAt !== undefined) out.expiresAt = raw.expiresAt;
    if (raw.updatedAt !== undefined) out.updatedAt = raw.updatedAt;
    if (raw.reviewedAt !== undefined) out.reviewedAt = raw.reviewedAt;
    else if (raw.lastReviewedAt !== undefined) out.reviewedAt = raw.lastReviewedAt;
    if (raw.reviewAt !== undefined) out.reviewAt = raw.reviewAt;
    if (raw.status !== undefined) out.status = raw.status;
    if (raw.supersedes !== undefined) out.supersedes = cloneJson(raw.supersedes);
    if (raw.contradicts !== undefined) out.contradicts = cloneJson(raw.contradicts);
    const rawSource = raw.sourceRef !== undefined ? raw.sourceRef : raw.source;
    if (rawSource !== undefined) out.source = cloneJson(rawSource);

    let contentHashSource = 'unknown';
    if (typeof raw.contentHash === 'string' && raw.contentHash.trim() !== '') {
      out.contentHash = raw.contentHash.trim();
      contentHashSource = 'stored';
    } else if (contentHashMode === 'derive' && typeof raw.text === 'string') {
      const digest = contextQualityContentHash(raw.text);
      if (digest !== null) {
        out.contentHash = digest;
        contentHashSource = 'derived';
      }
    }
    provenance.requirements.contentHash[contentHashSource] += 1;
    provenance.requirements.byId.push({ id: raw.id, contentHashSource });
    provenance.requirements.total += 1;
    mapped.push(out);
  }
  provenance.requirements.byId.sort((a, b) => compareStrings(a.id, b.id));
  return mapped;
}

function promptMetadataScope(meta) {
  if (meta.scope !== undefined && meta.scope !== null) return cloneJson(meta.scope);
  const scope = {};
  if (typeof meta.workspaceId === 'string' && meta.workspaceId !== '') scope.workspaceId = meta.workspaceId;
  if (typeof meta.projectId === 'string' && meta.projectId !== '') scope.projectId = meta.projectId;
  // buildPromptContext stores the run id as `promptId` (promptRunId) and the
  // app derives the retrieval scope's `runId` from the same run.id. Preserve
  // that actually-recorded fact. `ownerId` is NOT recorded by prompt-context
  // metadata and is never inferred from per-entry owner fields: those describe
  // entry ownership, not the retrieval scope. A caller that attaches a full
  // `scope` (or an explicit `ownerId`) is honoured above/below.
  if (typeof meta.ownerId === 'string' && meta.ownerId !== '') scope.ownerId = meta.ownerId;
  if (typeof meta.runId === 'string' && meta.runId !== '') scope.runId = meta.runId;
  else if (typeof meta.promptId === 'string' && meta.promptId !== '') scope.runId = meta.promptId;
  if (Object.keys(scope).length > 0) return scope;
  if (typeof meta.providerDestination === 'string' && meta.providerDestination !== '') return meta.providerDestination;
  fail('context_quality/invalid_retrieval', 'prompt context metadata has no usable retrieval scope');
}

function mapRetrievals(rawRetrievals, provenance) {
  const mapped = [];
  if (rawRetrievals === undefined || rawRetrievals === null) return mapped;
  if (!Array.isArray(rawRetrievals)) fail('context_quality/invalid_inputs', 'retrievals must be an array');
  for (let index = 0; index < rawRetrievals.length; index += 1) {
    const raw = rawRetrievals[index];
    if (!isRecord(raw)) fail('context_quality/invalid_retrieval', `retrieval at index ${index} must be an object`);
    if (raw.schema === CONTEXT_QUALITY_PROMPT_METADATA_SCHEMA) {
      // A prompt_runs.metadata_json record (shall.promptContextInjection.v1)
      // is an observation of what a prompt actually received. Only stored
      // fields are used: entryIds, retrievedAt, projectId/workspaceId (or
      // providerDestination) and scope when present. It carries no token
      // counts and no per-entry scopes, so neither is invented.
      if (!Array.isArray(raw.entryIds)) {
        fail('context_quality/invalid_retrieval', `prompt context metadata at index ${index} has no entryIds array`);
      }
      const retrieval = { scope: promptMetadataScope(raw), entryIds: cloneJson(raw.entryIds) };
      if (typeof raw.retrievedAt === 'string' && raw.retrievedAt !== '') retrieval.at = raw.retrievedAt;
      provenance.retrievals.promptContextMetadataAdapted += 1;
      mapped.push(retrieval);
      continue;
    }
    const retrieval = {};
    for (const key of ['id', 'at', 'scope', 'entryIds', 'tokenCounts', 'tokens', 'scopes']) {
      if (hasOwn(raw, key) && raw[key] !== undefined) retrieval[key] = cloneJson(raw[key]);
    }
    provenance.retrievals.native += 1;
    mapped.push(retrieval);
  }
  provenance.retrievals.total = mapped.length;
  return mapped;
}

const NOTES = Object.freeze([
  'contentHash is adapter-derived SHA-256 of persisted context text (or requirement text) when not stored; ContextManager does not persist contentHash. Deleted/revoked/proposed/excluded entries are never hashed or included as metadata.',
  'Persisted ContextManager entries have no tokenEstimate field. In tokenEstimateMode "unknown" no token values are supplied (the core reports 0); "estimate" supplies ceil(UTF-8 bytes / 4), an explicitly labelled estimate, never a provider token count.',
  'ContextManager does not persist supersedes/contradicts links or an authority field; the adapter does not infer them. Same-topic/same-scope findings rely on derived contentHash equality/difference and scoped current requirements.',
  'ContextManager does not persist a retrieval log. Retrieval metadata is caller-observed (for example prompt_runs.metadata_json shall.promptContextInjection.v1 records) and is never invented.',
  'Prompt-context metadata records workspaceId, projectId and promptId (mapped to runId); it does not record the retrieval scope ownerId. The adapter preserves the scope fields actually present and never infers ownerId from per-entry owner fields; pass meta.scope to supply the full derived scope.',
  'Route hints are pure descriptors with requiresOwnerAction/autoApply false; this adapter performs no HTTP request and no database or ContextManager mutation.',
  'requirements.observed is true only when the caller supplies currentRequirements (an empty array means an observed zero); requirementSource labels that source. This adapter never reads prompt_requirements itself — the runtime reader supplies the persisted, owner-authorized, project-scoped facts.',
]);

/**
 * Map a real persisted ContextManager state (a `shall.v7Context.state.v1`
 * document with a verified digest, or a bare `shall.contextManager.state.v1`
 * managerState) plus caller-supplied observations into the `assessContextQuality`
 * input envelope. Inputs and state are never mutated.
 *
 * @param {object} state persisted document or bare managerState
 * @param {object} [inputs] { currentRequirements?, requirementSource?, retrievals?|retrievalMetadata?, coverage?, tokenEstimateMode?, contentHashMode? }
 * @returns {object} deeply frozen { schema, version, readOnly, autoApply, input, provenance }
 */
export function mapContextQualityInput(state, inputs = {}) {
  const safeInputs = validateInputs(inputs);
  const { managerState, document, digestVerified } = extractManagerState(state);
  const tokenEstimateMode = safeInputs.tokenEstimateMode === undefined ? 'unknown' : safeInputs.tokenEstimateMode;
  if (!CONTEXT_QUALITY_TOKEN_ESTIMATE_MODES.includes(tokenEstimateMode)) {
    fail('context_quality/invalid_inputs', `tokenEstimateMode must be one of ${CONTEXT_QUALITY_TOKEN_ESTIMATE_MODES.join(', ')}`);
  }
  const contentHashMode = safeInputs.contentHashMode === undefined ? 'derive' : safeInputs.contentHashMode;
  if (!CONTEXT_QUALITY_HASH_MODES.includes(contentHashMode)) {
    fail('context_quality/invalid_inputs', `contentHashMode must be one of ${CONTEXT_QUALITY_HASH_MODES.join(', ')}`);
  }
  const rawRequirements = safeInputs.currentRequirements === undefined ? [] : safeInputs.currentRequirements;
  if (!Array.isArray(rawRequirements)) fail('context_quality/invalid_inputs', 'currentRequirements must be an array');
  const requirementSource = safeInputs.requirementSource === undefined ? null : safeInputs.requirementSource;
  if (requirementSource !== null
    && (typeof requirementSource !== 'string' || requirementSource.trim() === '' || requirementSource.length > 120)) {
    fail('context_quality/invalid_inputs', 'requirementSource must be a non-empty string of at most 120 characters or null');
  }
  const rawRetrievals = safeInputs.retrievals !== undefined ? safeInputs.retrievals : safeInputs.retrievalMetadata;

  const provenance = {
    schema: CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA,
    state: {
      schema: managerState.schema,
      revision: Number.isInteger(managerState.revision) ? managerState.revision : null,
      indexGeneration: Number.isInteger(managerState.indexGeneration) ? managerState.indexGeneration : null,
      savedAt: document && typeof document.savedAt === 'string' ? document.savedAt : null,
      digest: document && typeof document.digest === 'string' ? document.digest : null,
      digestVerified,
    },
    entries: {
      total: managerState.entries.length,
      mapped: 0,
      excluded: { deleted: 0, revoked: 0, proposed: 0, excluded: 0 },
      contentHash: { stored: 0, derived: 0, unknown: 0 },
      tokenEstimate: { mode: tokenEstimateMode, stored: 0, estimate: 0, unknown: 0 },
      byId: [],
    },
    requirements: {
      total: 0,
      observed: safeInputs.currentRequirements !== undefined,
      source: requirementSource,
      contentHash: { stored: 0, derived: 0, unknown: 0 },
      byId: [],
    },
    retrievals: {
      total: 0,
      native: 0,
      promptContextMetadataAdapted: 0,
    },
    notes: [...NOTES],
  };

  const mappingOptions = { tokenEstimateMode, contentHashMode };
  const entries = mapEntries(managerState.entries, mappingOptions, provenance);
  provenance.entries.mapped = entries.length
    - provenance.entries.excluded.deleted
    - provenance.entries.excluded.revoked
    - provenance.entries.excluded.proposed
    - provenance.entries.excluded.excluded;
  const requirements = mapRequirements(rawRequirements, mappingOptions, provenance);
  const retrievals = mapRetrievals(rawRetrievals, provenance);

  const qualityInput = { entries, currentRequirements: requirements, retrievals };
  if (safeInputs.coverage !== undefined) qualityInput.coverage = cloneJson(safeInputs.coverage);

  return deepFreeze({
    schema: CONTEXT_QUALITY_ADAPTER_INPUT_SCHEMA,
    version: 1,
    readOnly: true,
    autoApply: false,
    input: qualityInput,
    provenance,
  });
}

/**
 * Map persisted state + observations and run the pure Context Quality
 * Monitor. Returns a frozen adapter bundle with the core report, mapping
 * provenance and pure route hints for every owner correction descriptor.
 *
 * @param {object} state persisted document or bare managerState
 * @param {object} [inputs] see mapContextQualityInput
 * @param {object} [options] { now?, clock?, reviewIntervalDays?, staleAfterDays?, lowTrustLevels? }
 * @returns {object} deeply frozen shall.contextQualityAdapter.v1 bundle
 */
export function buildContextQualityBundle(state, inputs = {}, options = {}) {
  const safeOptions = validateOptions(options);
  const mapped = mapContextQualityInput(state, inputs);
  const qualityOptions = {};
  for (const key of QUALITY_OPTION_KEYS) {
    if (safeOptions[key] !== undefined) qualityOptions[key] = safeOptions[key];
  }
  const report = assessContextQuality(mapped.input, qualityOptions);
  const correctionRoutes = contextQualityCorrectionRouteHints(report);
  return deepFreeze({
    schema: CONTEXT_QUALITY_ADAPTER_SCHEMA,
    version: CONTEXT_QUALITY_ADAPTER_VERSION,
    readOnly: true,
    autoApply: false,
    report,
    provenance: mapped.provenance,
    correctionRoutes,
  });
}

function entryRoute(entryId, action) {
  return `${CONTEXT_QUALITY_API_BASE}/entries/${encodeURIComponent(entryId)}/${action}`;
}

/**
 * Pure mapping from one owner correction descriptor (report correction or
 * ownerCorrectionDescriptor output) to an existing context API route hint.
 * Never performs the request. `complete` is false when some executable field
 * cannot be expressed by that route (reported in unmappedFields/notes) or the
 * route has a precondition. `needsOwnerValues` is true for a report `edit`
 * suggestion that names fields but carries no values.
 */
export function contextQualityCorrectionRouteHint(correction) {
  if (!isRecord(correction)) fail('context_quality/invalid_correction', 'correction must be an object');
  const action = correction.action;
  if (typeof action !== 'string') fail('context_quality/invalid_correction', 'correction.action must be a string');
  const entryId = correction.entryId === undefined ? null : correction.entryId;
  if (action !== 'rebuild_index') {
    if (typeof entryId !== 'string' || entryId.trim() === '') {
      fail('context_quality/invalid_correction', `correction ${action} requires a non-empty entryId`);
    }
  } else if (entryId !== null && entryId !== undefined) {
    fail('context_quality/invalid_correction', 'rebuild_index does not accept an entryId');
  }
  const payload = isRecord(correction.payload) ? correction.payload : {};
  const hint = {
    schema: CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA,
    correctionId: typeof correction.correctionId === 'string' ? correction.correctionId : null,
    action,
    entryId: action === 'rebuild_index' ? null : entryId,
    reason: typeof correction.reason === 'string' ? correction.reason : null,
    supported: false,
    complete: false,
    needsOwnerValues: false,
    method: null,
    path: null,
    body: null,
    unmappedFields: [],
    precondition: null,
    unsupportedReason: null,
    mappedFields: null,
    requiresOwnerAction: true,
    autoApply: false,
    notes: [],
  };

  const setRoute = (method, path, body) => {
    hint.supported = true;
    hint.method = method;
    hint.path = path;
    hint.body = body;
  };

  if (action === 'edit') {
    if (isRecord(payload.patch)) {
      const body = {};
      const unmapped = [];
      for (const key of Object.keys(payload.patch).sort(compareStrings)) {
        if (!EDIT_DESCRIPTOR_FIELD_SET.has(key)) {
          unmapped.push(key);
          continue;
        }
        // ContextManager.edit unconditionally parses reviewAt (toIso) and
        // rejects null, although the pure quality core allows a null reset.
        // Clearing the review date is not expressible through the existing
        // edit route, so omit it and mark it unmapped instead of sending a
        // body the route rejects.
        if (key === 'reviewAt' && payload.patch[key] === null) {
          unmapped.push(key);
          hint.notes.push('The context edit route rejects reviewAt:null; clearing the review date cannot be expressed by the existing edit route. reviewAt was omitted from the request body.');
          continue;
        }
        body[key] = cloneJson(payload.patch[key]);
      }
      hint.unmappedFields = unmapped;
      if (Object.keys(body).length > 0) {
        setRoute('POST', entryRoute(entryId, 'edit'), body);
        hint.complete = unmapped.length === 0;
        if (unmapped.includes('reviewedAt')) {
          hint.notes.push('The context edit route cannot set reviewedAt; the review route stamps lastReviewedAt from the server clock.');
        }
        if (unmapped.includes('source')) {
          hint.notes.push('The context edit route does not accept source; the source field is not editable through the existing API.');
        }
        if (unmapped.includes('contentHash')) {
          hint.notes.push('The context edit route does not accept contentHash; ContextManager does not persist content hashes.');
        }
      } else {
        hint.notes.push('No edit descriptor patch field is accepted by the existing context edit route.');
      }
    } else if (Array.isArray(payload.suggestedFields)) {
      const suggested = payload.suggestedFields.filter((field) => typeof field === 'string');
      const supportedFields = suggested.filter((field) => EDIT_DESCRIPTOR_FIELD_SET.has(field));
      const unsupportedFields = suggested.filter((field) => !EDIT_DESCRIPTOR_FIELD_SET.has(field));
      hint.suggestedFields = Object.freeze([...supportedFields].sort(compareStrings));
      hint.unsupportedSuggestedFields = Object.freeze([...unsupportedFields].sort(compareStrings));
      if (supportedFields.length > 0) {
        setRoute('POST', entryRoute(entryId, 'edit'), null);
        hint.needsOwnerValues = true;
        hint.notes.push('The report only suggests metadata fields; the owner must supply values in the edit request body.');
        hint.notes.push('Only topic, reviewAt, reviewIntervalDays and expiresAt are accepted by the existing context edit route.');
      } else {
        hint.notes.push('The suggested fields are not editable through the existing context edit route.');
      }
      if (unsupportedFields.length > 0) hint.notes.push('Some suggested fields have no existing edit-route field and must be handled separately.');
    } else {
      hint.notes.push('Edit correction has neither a metadata patch nor suggestedFields.');
    }
  } else if (action === 'review') {
    if (correction.reason === 'overridden_by_current_requirement') {
      // Reviewing only stamps review metadata; the entry stays overridden
      // while the current requirement exists. Do not advertise a "complete"
      // remediation that provably does not resolve the finding.
      hint.unsupportedReason = 'overridden_by_current_requirement_not_resolved_by_review';
      hint.notes.push('Reviewing the overridden entry only updates its review metadata; the contradiction remains while the current requirement exists. No existing context route resolves it directly: change or withdraw the current requirement, or edit/revoke/delete/expire the overridden memory. No route hint is emitted.');
      return deepFreeze(hint);
    }
    const body = {};
    if (typeof payload.reviewIntervalDays === 'number') {
      if (!Number.isInteger(payload.reviewIntervalDays) || payload.reviewIntervalDays < 1 || payload.reviewIntervalDays > 3650) {
        fail('context_quality/invalid_correction', 'reviewIntervalDays must be an integer between 1 and 3650');
      }
      body.intervalDays = payload.reviewIntervalDays;
    }
    if (hasOwn(payload, 'reviewedAt') && payload.reviewedAt !== undefined) {
      hint.unmappedFields = ['reviewedAt'];
      hint.notes.push('The context review route stamps lastReviewedAt from the server clock and cannot accept reviewedAt.');
    }
    setRoute('POST', entryRoute(entryId, 'review'), body);
    hint.complete = hint.unmappedFields.length === 0;
  } else if (action === 'set_trust') {
    if (typeof payload.trust !== 'string' || !TRUST_LEVEL_SET.has(payload.trust)) {
      fail('context_quality/invalid_correction', 'set_trust requires a valid trust level');
    }
    const requested = payload.trust;
    const applied = CONTEXT_QUALITY_API_TRUST_LEVEL_MAP[requested];
    if (!CONTEXT_QUALITY_API_TRUST_LEVELS.includes(applied)) {
      fail('context_quality/invalid_correction', 'set_trust trust level has no accepted ContextManager equivalent');
    }
    setRoute('POST', entryRoute(entryId, 'approve'), { trustLevel: applied });
    hint.precondition = "entry.status === 'proposed'";
    hint.complete = false;
    hint.acceptedTrustLevels = [...CONTEXT_QUALITY_API_TRUST_LEVELS];
    if (applied !== requested) {
      hint.mappedFields = { trustLevel: { requested, sent: applied } };
      hint.notes.push(`The Context Quality trust level "${requested}" is not accepted by the persisted ContextManager approve route. The hint sends the accepted lowest level "${applied}" instead and records the mapping; this is a downgrade, not an exact equivalent.`);
    }
    if (applied === 'trusted') {
      hint.notes.push("The approve route also rejects trustLevel 'trusted' for external-source entries (file, email, webpage, plugin, model); that source-dependent precondition is not knowable from the correction descriptor.");
    }
    hint.notes.push('The existing approve route accepts trustLevel but only transitions a proposed entry to approved; no existing context route changes trust on an already-approved entry.');
  } else if (action === 'pin' || action === 'unpin') {
    setRoute('POST', entryRoute(entryId, 'pin'), { pinned: action === 'pin' });
    hint.complete = true;
  } else if (action === 'revoke') {
    setRoute('POST', entryRoute(entryId, 'revoke'), {});
    hint.complete = true;
  } else if (action === 'expire') {
    setRoute('POST', entryRoute(entryId, 'expire'), {});
    hint.complete = true;
  } else if (action === 'delete') {
    setRoute('POST', entryRoute(entryId, 'delete'), {});
    hint.complete = true;
  } else if (action === 'rebuild_index') {
    setRoute('POST', `${CONTEXT_QUALITY_API_BASE}/rebuild`, {});
    hint.complete = true;
    hint.notes.push('The context rebuild route rebuilds the whole index; payload.entryIds is advisory and is not forwarded.');
    if (payload.scope !== undefined && payload.scope !== null) {
      hint.unmappedFields = ['scope'];
      hint.complete = false;
      hint.notes.push('The context rebuild route accepts no scope parameter.');
    }
  } else {
    fail('context_quality/invalid_correction', `unsupported correction action: ${action}`);
  }

  return deepFreeze(hint);
}

/**
 * Pure route hints for every correction descriptor in a context quality
 * report (or an adapter bundle containing `report`). No request is made.
 */
export function contextQualityCorrectionRouteHints(reportOrBundle) {
  let corrections = [];
  if (isRecord(reportOrBundle)) {
    if (Array.isArray(reportOrBundle.corrections)) corrections = reportOrBundle.corrections;
    else if (isRecord(reportOrBundle.report) && Array.isArray(reportOrBundle.report.corrections)) {
      corrections = reportOrBundle.report.corrections;
    }
  }
  return deepFreeze(corrections.map((correction) => contextQualityCorrectionRouteHint(correction)));
}

/**
 * Read the persisted ContextManager document through an injected SQLite
 * handle. Only SELECTs are issued (the caller is expected to have opened the
 * handle read-only, e.g. `new DatabaseSync(path, { readOnly: true })`).
 * Validates schema/version and the unkeyed canonical digest before returning.
 */
export function loadPersistedContextState(db) {
  if (!db || typeof db.prepare !== 'function') {
    fail('context_quality/invalid_db', 'db must expose prepare()');
  }
  let select;
  try {
    select = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?');
  } catch (error) {
    fail('context_quality/sqlite_read_failed', `could not prepare context state read: ${error?.message ?? error}`);
  }
  let row;
  try {
    row = select.get(CONTEXT_QUALITY_STATE_KEY);
  } catch (error) {
    fail('context_quality/sqlite_read_failed', `could not read context state: ${error?.message ?? error}`);
  }
  if (!row || typeof row.value_json !== 'string') {
    fail('context_quality/state_not_found', `persisted context state ${CONTEXT_QUALITY_STATE_KEY} was not found`);
  }
  let document;
  try {
    document = JSON.parse(row.value_json);
  } catch {
    fail('context_quality/state_invalid_json', 'persisted context state is not valid JSON');
  }
  validatePersistedDocument(document);
  if (!Array.isArray(document.managerState.entries)) {
    fail('context_quality/invalid_state', 'state.managerState.entries must be an array');
  }
  const copy = cloneJson(document);
  return deepFreeze({
    document: copy,
    managerState: cloneJson(copy.managerState),
    savedAt: typeof copy.savedAt === 'string' ? copy.savedAt : null,
    digest: copy.digest,
    digestVerified: true,
  });
}

/** Open a SQLite file strictly read-only. The caller must close the handle. */
export function openContextQualitySqliteReadOnly(dbPath) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    fail('context_quality/invalid_db_path', 'dbPath must be a non-empty string');
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    fail('context_quality/sqlite_open_failed', `could not open context database read-only: ${error?.message ?? error}`);
  }
  return db;
}

/**
 * Open a SQLite file strictly read-only, load the persisted context state and
 * build the adapter bundle. Never writes; the database file bytes are not
 * changed by this call.
 */
export function assessContextQualityFromSqlite(dbPath, inputs = {}, options = {}) {
  const db = openContextQualitySqliteReadOnly(dbPath);
  try {
    const loaded = loadPersistedContextState(db);
    return buildContextQualityBundle(loaded.document, inputs, options);
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}
