// CLOUD-TOKEN-ACCOUNTING (tree tree-5b69afa374319480) — pure token accounting.
//
// Scope: normalize heterogeneous provider usage records (OpenAI / Anthropic /
// Gemini / DeepSeek / Ollama shapes and the existing resource_usage row shape)
// into ONE deterministic, provenance-aware view of token usage.
//
// Hard boundaries:
//  - no network, no provider API calls, no database, no clock, no randomness;
//  - never invents a token count, a success status or a task identity;
//  - unknown input fields are preserved under `.extras`;
//  - measured / estimated / unavailable counts are reported separately.
//
// Token conventions (explicit, and intentionally narrow):
//  - inputTokens / outputTokens are the provider's reported headline fields
//    (OpenAI prompt_tokens/completion_tokens, Anthropic input_tokens/
//    output_tokens, Gemini promptTokenCount/candidatesTokenCount, ...).
//  - cachedInputTokens, cacheWriteInputTokens and reasoningTokens are kept
//    SEPARATE and are never added into totalTokens.
//  - totalTokens = inputTokens + outputTokens when both are known, else the
//    provider-reported total when only that is available (totalTokensBasis
//    says which).
//  - expandedTotalTokens additionally adds cached / cache-write / reasoning
//    categories ONLY when tokenSemantics says the provider reports them
//    separately from input/output. When a relation is unknown while the
//    category is present, expandedTotalTokens is null and a double-counting
//    risk is flagged.
//
// Provider token schemas differ by vendor AND by API/version. The defaults in
// PROVIDER_TOKEN_SEMANTICS are a starting convention only; a caller that knows
// the exact provider schema should pass an explicit `tokenSemantics` override
// on the record.

export const TOKEN_ACCOUNTING_SCHEMA = 'shall.tokenAccounting.v1';
export const TOKEN_ACCOUNTING_RECORD_SCHEMA = 'shall.tokenAccounting.record.v1';

export const TOKEN_PROVENANCE_KINDS = Object.freeze(['measured', 'estimated', 'unavailable']);
export const TOKEN_TOTAL_CONVENTION = 'reported_input_plus_output';
export const TOKEN_EXPANDED_CONVENTION = 'expanded_including_separate_cached_and_reasoning';

export const OVERHEAD_KINDS = Object.freeze(['primary', 'retry', 'rework', 'review', 'orchestration', 'other', 'unknown']);
export const DEVICE_KINDS = Object.freeze(['cloud', 'local', 'unknown']);

// "Success" is caller-declared only. No success status is inferred from the
// existence of a token record; a task with no record carrying a success status
// is NOT a successful task.
export const SUCCESS_STATUSES = Object.freeze(['succeeded', 'success', 'completed', 'done', 'passed', 'verified']);

const COUNT_ALIASES = Object.freeze({
  inputTokens: Object.freeze(['inputTokens', 'tokensInput', 'tokens_input', 'input_tokens', 'prompt_tokens', 'promptTokenCount', 'prompt_eval_count']),
  outputTokens: Object.freeze(['outputTokens', 'tokensOutput', 'tokens_output', 'output_tokens', 'completion_tokens', 'candidatesTokenCount', 'eval_count']),
  cachedInputTokens: Object.freeze(['cachedInputTokens', 'cached_input_tokens', 'cache_read_input_tokens', 'cached_tokens', 'cachedContentTokenCount', 'prompt_cache_hit_tokens']),
  cacheWriteInputTokens: Object.freeze(['cacheWriteInputTokens', 'cache_write_input_tokens', 'cache_creation_input_tokens']),
  reasoningTokens: Object.freeze(['reasoningTokens', 'reasoning_tokens', 'thoughtsTokenCount', 'reasoningTokenCount']),
  reportedTotalTokens: Object.freeze(['reportedTotalTokens', 'total_tokens', 'totalTokenCount', 'totalTokens']),
});

const COUNT_FIELDS = Object.freeze(Object.keys(COUNT_ALIASES));
const NESTED_USAGE_BAGS = Object.freeze(['usage', 'providerUsage', 'rawUsage', 'usageMetadata']);
const NESTED_DETAIL_PATHS = Object.freeze([
  ['prompt_tokens_details', 'cached_tokens', 'cachedInputTokens'],
  ['completion_tokens_details', 'reasoning_tokens', 'reasoningTokens'],
  ['input_tokens_details', 'cached_tokens', 'cachedInputTokens'],
  ['output_tokens_details', 'reasoning_tokens', 'reasoningTokens'],
]);

// ---------------------------------------------------------------------------
// Provider token-schema conventions
// ---------------------------------------------------------------------------
// true  => the separate provider field is a SUBSET of the headline field
//          (do NOT add it again: adding would double count).
// false => the provider reports it SEPARATELY from the headline field
//          (adding it to the expanded total is required to avoid undercount).
// null  => unknown; the module refuses to guess and flags a double-count risk.
//
// openai:   prompt_tokens includes prompt_tokens_details.cached_tokens;
//           completion_tokens includes completion_tokens_details.reasoning_tokens.
// anthropic: input_tokens EXCLUDES cache_read_input_tokens and
//           cache_creation_input_tokens; thinking tokens are part of
//           output_tokens.
// google:   promptTokenCount includes cachedContentTokenCount; thoughtsTokenCount
//           is reported separately from candidatesTokenCount.
// deepseek: prompt_tokens includes prompt_cache_hit_tokens; completion_tokens
//           includes completion_tokens_details.reasoning_tokens.
export const PROVIDER_TOKEN_SEMANTICS = Object.freeze({
  openai: Object.freeze({ cachedInputInInput: true, cacheWriteInInput: null, reasoningInOutput: true }),
  azure_openai: Object.freeze({ cachedInputInInput: true, cacheWriteInInput: null, reasoningInOutput: true }),
  anthropic: Object.freeze({ cachedInputInInput: false, cacheWriteInInput: false, reasoningInOutput: true }),
  google: Object.freeze({ cachedInputInInput: true, cacheWriteInInput: null, reasoningInOutput: false }),
  deepseek: Object.freeze({ cachedInputInInput: true, cacheWriteInInput: null, reasoningInOutput: true }),
});

const PROVIDER_PRESET_ALIASES = Object.freeze({
  azure: 'azure_openai',
  claude: 'anthropic',
  gemini: 'google',
  google_gemini: 'google',
  google_vertex: 'google',
  vertex: 'google',
  vertex_ai: 'google',
});

const LOCAL_PROVIDER_KEYS = Object.freeze(new Set(['local', 'ollama', 'lmstudio', 'lm_studio', 'llamacpp', 'llama_cpp', 'llama_cpp_server', 'vllm', 'mlx']));
const CLOUD_PROVIDER_KEYS = Object.freeze(new Set([
  'openai', 'azure_openai', 'anthropic', 'google', 'deepseek', 'openrouter',
  'together', 'groq', 'mistral', 'cohere', 'xai', 'perplexity', 'fireworks',
]));

const REVIEW_SIGNALS = Object.freeze(new Set([
  'review', 'code_review', 'code-review', 'verification', 'verify', 'qa', 'audit',
  'reviewer', 'independent_review', 'independent_verification',
]));
const ORCHESTRATION_SIGNALS = Object.freeze(new Set([
  'orchestration', 'orchestrator', 'planning', 'plan', 'routing', 'delegation',
  'coordination', 'triage', 'dispatch',
]));

const PROVENANCE_ALIASES = Object.freeze({
  measured: 'measured',
  provider_reported: 'measured',
  provider_usage_export: 'measured',
  provider_invoice: 'measured',
  owner_statement: 'measured',
  captured: 'measured',
  recorded: 'measured',
  estimated: 'estimated',
  estimate: 'estimated',
  approximated: 'estimated',
  local_estimated: 'estimated',
  unavailable: 'unavailable',
  unknown: 'unavailable',
  missing: 'unavailable',
});

const KNOWN_INPUT_FIELDS = Object.freeze(new Set([
  'id', 'recordId', 'provider', 'providerId', 'provider_id', 'model', 'modelId', 'model_id',
  'agent', 'role', 'taskId', 'task_id', 'workItemId', 'work_item_id', 'promptId', 'prompt_id',
  'taskType', 'task_type', 'stage', 'status', 'success', 'device', 'retryCount', 'retry_count',
  'attempt', 'retryOf', 'retry_of', 'isRetry', 'overheadKind', 'overhead_kind', 'overhead',
  'classification', 'rework', 'estimated', 'estimateMethod', 'estimate_method', 'costClass',
  'cost_class', 'provenance', 'provenanceSource', 'provenance_source', 'source',
  'recordedAt', 'recorded_at', 'startedAt', 'started_at', 'finishedAt', 'finished_at',
  'tokenSemantics', 'usageSemantics', 'schema',
  ...COUNT_FIELDS.flatMap((field) => COUNT_ALIASES[field]),
  ...NESTED_USAGE_BAGS,
  ...NESTED_DETAIL_PATHS.map(([container]) => container),
]));

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value instanceof Date) return new Date(value.getTime());
  if (isRecord(value)) {
    const out = {};
    for (const key of Object.keys(value)) out[key] = clonePlain(value[key]);
    return out;
  }
  return value;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function providerKey(value) {
  return typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    : '';
}

function resolutionForProvider(provider) {
  const key = providerKey(provider);
  if (!key) return null;
  const preset = PROVIDER_PRESET_ALIASES[key] ?? key;
  return Object.hasOwn(PROVIDER_TOKEN_SEMANTICS, preset) ? PROVIDER_TOKEN_SEMANTICS[preset] : null;
}

function parseNonNegativeInteger(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TypeError(`tokenAccounting: ${label} must be a non-negative integer`);
  }
  return value;
}

function isoOrNull(value, label) {
  if (value === undefined || value === null || value === '') return null;
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string') ms = Date.parse(value);
  else throw new TypeError(`tokenAccounting: ${label} must be an ISO timestamp`);
  if (!Number.isFinite(ms)) throw new TypeError(`tokenAccounting: ${label} must be an ISO timestamp`);
  return new Date(ms).toISOString();
}

function pickString(raw, keys, label) {
  for (const key of keys) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw new TypeError(`tokenAccounting: ${label} must be a string (${key})`);
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Count extraction (provider aliases + nested details)
// ---------------------------------------------------------------------------

function readTokenCounts(raw) {
  const picked = {};
  const sources = {};
  const conflicts = [];
  for (const field of COUNT_FIELDS) {
    picked[field] = null;
    sources[field] = null;
  }

  const add = (field, value, source) => {
    if (value === undefined || value === null) return;
    const n = parseNonNegativeInteger(value, source);
    if (picked[field] === null) {
      picked[field] = n;
      sources[field] = source;
    } else if (picked[field] !== n) {
      conflicts.push({ field, source, value: n, kept: picked[field], keptSource: sources[field] });
    }
  };

  const collectBag = (bag, prefix) => {
    for (const field of COUNT_FIELDS) {
      for (const key of COUNT_ALIASES[field]) {
        if (bag[key] !== undefined && bag[key] !== null) add(field, bag[key], `${prefix}${key}`);
      }
    }
    for (const [container, key, field] of NESTED_DETAIL_PATHS) {
      if (isRecord(bag[container]) && bag[container][key] !== undefined && bag[container][key] !== null) {
        add(field, bag[container][key], `${prefix}${container}.${key}`);
      }
    }
  };

  collectBag(raw, '');
  for (const bag of NESTED_USAGE_BAGS) {
    if (isRecord(raw[bag])) collectBag(raw[bag], `${bag}.`);
  }
  return { ...picked, sources, conflicts };
}

// ---------------------------------------------------------------------------
// Semantics / provenance / overhead / device
// ---------------------------------------------------------------------------

function relationToBoolean(value, kind) {
  if (value === undefined || value === null || value === 'unknown') return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (kind === 'cachedInput') {
      if (['included_in_input', 'included', 'subset', 'subset_of_input'].includes(v)) return true;
      if (['separate_from_input', 'separate'].includes(v)) return false;
    }
    if (kind === 'reasoning') {
      if (['included_in_output', 'included', 'subset', 'subset_of_output'].includes(v)) return true;
      if (['separate_from_output', 'separate'].includes(v)) return false;
    }
  }
  throw new TypeError(`tokenAccounting: tokenSemantics.${kind} has an unsupported value`);
}

function normalizeTokenSemantics(raw, provider) {
  const provided = raw.tokenSemantics ?? raw.usageSemantics ?? null;
  const preset = resolutionForProvider(provider);
  let cachedInputInInput = preset ? preset.cachedInputInInput : null;
  let cacheWriteInInput = preset ? preset.cacheWriteInInput : null;
  let reasoningInOutput = preset ? preset.reasoningInOutput : null;
  let source = preset ? 'provider_default' : 'unknown';

  if (provided !== null && provided !== undefined) {
    if (typeof provided === 'string') {
      const named = resolutionForProvider(provided);
      if (!named) throw new TypeError('tokenAccounting: tokenSemantics provider name is not a known preset');
      cachedInputInInput = named.cachedInputInInput;
      cacheWriteInInput = named.cacheWriteInInput;
      reasoningInOutput = named.reasoningInOutput;
      source = 'explicit';
    } else if (isRecord(provided)) {
      if (Object.hasOwn(provided, 'cachedInputInInput')) cachedInputInInput = relationToBoolean(provided.cachedInputInInput, 'cachedInput');
      else if (Object.hasOwn(provided, 'cachedInput')) cachedInputInInput = relationToBoolean(provided.cachedInput, 'cachedInput');
      if (Object.hasOwn(provided, 'cacheWriteInInput')) cacheWriteInInput = relationToBoolean(provided.cacheWriteInInput, 'cachedInput');
      else if (Object.hasOwn(provided, 'cacheWrite')) cacheWriteInInput = relationToBoolean(provided.cacheWrite, 'cachedInput');
      if (Object.hasOwn(provided, 'reasoningInOutput')) reasoningInOutput = relationToBoolean(provided.reasoningInOutput, 'reasoning');
      else if (Object.hasOwn(provided, 'reasoning')) reasoningInOutput = relationToBoolean(provided.reasoning, 'reasoning');
      source = 'explicit';
    } else {
      throw new TypeError('tokenAccounting: tokenSemantics must be an object or a provider preset name');
    }
  }
  return { cachedInputInInput, cacheWriteInInput, reasoningInOutput, source };
}

function normalizeProvenance(raw, countsPresent) {
  const explicit = typeof raw.provenance === 'string' ? raw.provenance.trim().toLowerCase() : null;
  if (explicit !== null && explicit !== '') {
    if (!Object.hasOwn(PROVENANCE_ALIASES, explicit)) {
      throw new Error(`tokenAccounting: unknown provenance "${raw.provenance}"`);
    }
    return { provenance: PROVENANCE_ALIASES[explicit], assumed: false };
  }
  if (raw.estimated === true || raw.estimateMethod || raw.estimate_method) return { provenance: 'estimated', assumed: false };
  const costClass = pickString(raw, ['costClass', 'cost_class'], 'costClass');
  if (costClass === 'local_estimated') return { provenance: 'estimated', assumed: false };
  if (countsPresent) return { provenance: 'measured', assumed: true };
  return { provenance: 'unavailable', assumed: false };
}

function normalizeDevice(raw, provider, costClass) {
  const explicit = raw.device;
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== 'string') throw new TypeError('tokenAccounting: device must be a string');
    const d = explicit.trim().toLowerCase();
    if (['cloud', 'remote', 'hosted', 'provider'].includes(d)) return { device: 'cloud', inferred: false };
    if (['local', 'on_device', 'on_prem', 'onprem', 'device'].includes(d)) return { device: 'local', inferred: false };
    if (['unknown', 'unattributed'].includes(d)) return { device: 'unknown', inferred: false };
    throw new Error(`tokenAccounting: unknown device "${raw.device}"`);
  }
  const key = providerKey(provider);
  if (LOCAL_PROVIDER_KEYS.has(key)) return { device: 'local', inferred: true };
  if (CLOUD_PROVIDER_KEYS.has(key) || (key && Object.hasOwn(PROVIDER_TOKEN_SEMANTICS, PROVIDER_PRESET_ALIASES[key] ?? key))) {
    return { device: 'cloud', inferred: true };
  }
  if (costClass === 'local_estimated') return { device: 'local', inferred: true };
  return { device: 'unknown', inferred: false };
}

function normalizeOverheadKind(raw, fields) {
  const explicitRaw = raw.overheadKind ?? raw.overhead_kind ?? raw.overhead;
  if (explicitRaw !== undefined && explicitRaw !== null) {
    if (typeof explicitRaw !== 'string' || !OVERHEAD_KINDS.includes(explicitRaw.trim().toLowerCase())) {
      throw new Error(`tokenAccounting: overheadKind must be one of ${OVERHEAD_KINDS.join(', ')}`);
    }
    return { kind: explicitRaw.trim().toLowerCase(), inferred: false };
  }
  const classification = fields.classification ? fields.classification.toLowerCase() : null;
  const stage = fields.stage ? fields.stage.toLowerCase().replace(/[\s-]+/g, '_') : null;
  if (raw.rework === true || classification === 'rework' || stage === 'rework' || stage === 'reopened') {
    return { kind: 'rework', inferred: true };
  }
  if ((fields.retryCount !== null && fields.retryCount > 0) || (fields.attempt !== null && fields.attempt > 1)
    || fields.retryOf !== null || raw.isRetry === true) {
    return { kind: 'retry', inferred: true };
  }
  const signals = [fields.taskType, fields.stage, fields.role]
    .filter((value) => typeof value === 'string')
    .map((value) => value.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  for (const signal of signals) {
    if (REVIEW_SIGNALS.has(signal)) return { kind: 'review', inferred: true };
    if (ORCHESTRATION_SIGNALS.has(signal)) return { kind: 'orchestration', inferred: true };
  }
  if (fields.taskType || fields.stage || fields.role) return { kind: 'primary', inferred: true };
  return { kind: 'unknown', inferred: true };
}

// ---------------------------------------------------------------------------
// Record normalizer
// ---------------------------------------------------------------------------

/**
 * Normalize one provider- or resource_usage-shaped token usage record.
 * Unknown input fields are preserved verbatim (deep-cloned) under `.extras`.
 */
export function normalizeUsageRecord(raw) {
  if (!isRecord(raw)) throw new TypeError('tokenAccounting: usage record must be a plain object');
  if (raw.schema === TOKEN_ACCOUNTING_RECORD_SCHEMA) return raw;

  const id = pickString(raw, ['id', 'recordId'], 'id');
  const provider = pickString(raw, ['provider', 'providerId', 'provider_id'], 'provider');
  const model = pickString(raw, ['model', 'modelId', 'model_id'], 'model');
  const agent = pickString(raw, ['agent'], 'agent');
  const role = pickString(raw, ['role'], 'role');
  const taskId = pickString(raw, ['taskId', 'task_id', 'workItemId', 'work_item_id'], 'taskId');
  const promptId = pickString(raw, ['promptId', 'prompt_id'], 'promptId');
  const taskType = pickString(raw, ['taskType', 'task_type'], 'taskType');
  const stage = pickString(raw, ['stage'], 'stage');
  const statusRaw = pickString(raw, ['status'], 'status');
  const status = statusRaw ? statusRaw.toLowerCase() : null;

  let success = null;
  if (typeof raw.success === 'boolean') success = raw.success;
  else if (status !== null) success = SUCCESS_STATUSES.includes(status);

  const classification = pickString(raw, ['classification'], 'classification');
  const retryCount = raw.retryCount ?? raw.retry_count ?? null;
  const attempt = raw.attempt ?? null;
  if (retryCount !== null) parseNonNegativeInteger(retryCount, 'retryCount');
  if (attempt !== null) parseNonNegativeInteger(attempt, 'attempt');
  const retryOf = pickString(raw, ['retryOf', 'retry_of'], 'retryOf');
  const costClass = pickString(raw, ['costClass', 'cost_class'], 'costClass');

  const recordedAt = isoOrNull(raw.recordedAt ?? raw.recorded_at, 'recordedAt');
  const startedAt = isoOrNull(raw.startedAt ?? raw.started_at, 'startedAt');
  const finishedAt = isoOrNull(raw.finishedAt ?? raw.finished_at, 'finishedAt');

  const counts = readTokenCounts(raw);
  const countsPresent = COUNT_FIELDS.some((field) => counts[field] !== null);
  const provenanceInfo = normalizeProvenance(raw, countsPresent);
  const provenance = provenanceInfo.provenance;
  const provenanceSource = pickString(raw, ['provenanceSource', 'provenance_source', 'source'], 'provenanceSource');
  const semantics = normalizeTokenSemantics(raw, provider);
  const deviceInfo = normalizeDevice(raw, provider, costClass);
  const overheadInfo = normalizeOverheadKind(raw, { classification, stage, taskType, role, retryCount, attempt, retryOf });

  const warnings = [];
  const doubleCountingRisks = [];
  if (counts.conflicts.length > 0) warnings.push('alias_value_conflict');
  if (recordedAt === null) warnings.push('missing_recorded_at');
  if (provenanceInfo.assumed) warnings.push('provenance_source_unspecified');
  if (provenance === 'unavailable' && countsPresent) warnings.push('provenance_unavailable_with_counts');
  if (!countsPresent && counts.reportedTotalTokens === null) warnings.push('missing_token_counts');
  if ((counts.inputTokens === null) !== (counts.outputTokens === null)) warnings.push('partial_token_split');
  if (counts.reportedTotalTokens !== null && counts.inputTokens !== null && counts.outputTokens !== null
    && counts.reportedTotalTokens !== counts.inputTokens + counts.outputTokens) {
    warnings.push('reported_total_mismatch');
  }
  if (counts.cachedInputTokens !== null && semantics.cachedInputInInput === null) {
    doubleCountingRisks.push('cached_input_overlap_unknown');
    warnings.push('cached_input_overlap_unknown');
  }
  if (counts.cacheWriteInputTokens !== null && semantics.cacheWriteInInput === null) {
    doubleCountingRisks.push('cache_write_overlap_unknown');
    warnings.push('cache_write_overlap_unknown');
  }
  if (counts.reasoningTokens !== null && semantics.reasoningInOutput === null) {
    doubleCountingRisks.push('reasoning_overlap_unknown');
    warnings.push('reasoning_overlap_unknown');
  }
  if (semantics.cachedInputInInput === true && counts.cachedInputTokens !== null && counts.inputTokens !== null
    && counts.cachedInputTokens > counts.inputTokens) {
    doubleCountingRisks.push('cached_input_exceeds_input');
    warnings.push('cached_input_exceeds_input');
  }
  if (semantics.reasoningInOutput === true && counts.reasoningTokens !== null && counts.outputTokens !== null
    && counts.reasoningTokens > counts.outputTokens) {
    doubleCountingRisks.push('reasoning_exceeds_output');
    warnings.push('reasoning_exceeds_output');
  }

  let totalTokens = null;
  let totalTokensBasis = null;
  if (counts.inputTokens !== null && counts.outputTokens !== null) {
    totalTokens = counts.inputTokens + counts.outputTokens;
    totalTokensBasis = 'sum_of_input_and_output';
  } else if (counts.reportedTotalTokens !== null) {
    totalTokens = counts.reportedTotalTokens;
    totalTokensBasis = 'provider_reported_total';
  }

  let expandedTotalTokens = null;
  if (totalTokens !== null) {
    let expanded = totalTokens;
    let complete = true;
    if (counts.cachedInputTokens !== null) {
      if (semantics.cachedInputInInput === false) expanded += counts.cachedInputTokens;
      else if (semantics.cachedInputInInput === null) complete = false;
    }
    if (counts.cacheWriteInputTokens !== null) {
      if (semantics.cacheWriteInInput === false) expanded += counts.cacheWriteInputTokens;
      else if (semantics.cacheWriteInInput === null) complete = false;
    }
    if (counts.reasoningTokens !== null) {
      if (semantics.reasoningInOutput === false) expanded += counts.reasoningTokens;
      else if (semantics.reasoningInOutput === null) complete = false;
    }
    if (complete) {
      expandedTotalTokens = expanded;
      if (counts.reportedTotalTokens !== null && counts.reportedTotalTokens !== expanded) warnings.push('expanded_total_mismatch_reported');
    } else {
      warnings.push('expanded_total_unavailable');
    }
  }

  const extras = {};
  let unrecognizedFieldCount = 0;
  for (const key of Object.keys(raw)) {
    if (!KNOWN_INPUT_FIELDS.has(key)) {
      extras[key] = clonePlain(raw[key]);
      unrecognizedFieldCount += 1;
    }
  }

  return {
    schema: TOKEN_ACCOUNTING_RECORD_SCHEMA,
    id,
    provider,
    model,
    agent,
    role,
    taskId,
    promptId,
    taskType,
    stage,
    status,
    success,
    classification,
    device: deviceInfo.device,
    deviceInferred: deviceInfo.inferred,
    overheadKind: overheadInfo.kind,
    overheadInferred: overheadInfo.inferred,
    retryCount,
    attempt,
    retryOf,
    costClass,
    recordedAt,
    startedAt,
    finishedAt,
    provenance,
    provenanceSource,
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
    cachedInputTokens: counts.cachedInputTokens,
    cacheWriteInputTokens: counts.cacheWriteInputTokens,
    reasoningTokens: counts.reasoningTokens,
    reportedTotalTokens: counts.reportedTotalTokens,
    totalTokens,
    totalTokensBasis,
    totalTokensConvention: TOKEN_TOTAL_CONVENTION,
    expandedTotalTokens,
    expandedTotalTokensConvention: TOKEN_EXPANDED_CONVENTION,
    tokenSemantics: {
      cachedInputInInput: semantics.cachedInputInInput,
      cacheWriteInInput: semantics.cacheWriteInInput,
      reasoningInOutput: semantics.reasoningInOutput,
      source: semantics.source,
    },
    warnings,
    doubleCountingRisks,
    extras,
    unrecognizedFieldCount,
  };
}

export function normalizeUsageRecords(records) {
  if (!Array.isArray(records)) throw new TypeError('tokenAccounting: records must be an array');
  return records.map(normalizeUsageRecord);
}

// ---------------------------------------------------------------------------
// Measurement window / cutoff
// ---------------------------------------------------------------------------

/**
 * Window bounds are INCLUSIVE and filter on `recordedAt`.
 * `cutoff` is an inclusive "as-of" upper bound (a record recorded after the
 * cutoff is excluded even if it falls inside [from, to]).
 */
export function normalizeMeasurementWindow(window = {}) {
  if (window === null || window === undefined) window = {};
  if (!isRecord(window)) throw new TypeError('tokenAccounting: window must be an object');
  const from = isoOrNull(window.from, 'window.from');
  const to = isoOrNull(window.to, 'window.to');
  const cutoff = isoOrNull(window.cutoff, 'window.cutoff');
  if (from !== null && to !== null && Date.parse(from) > Date.parse(to)) {
    throw new RangeError('tokenAccounting: window.from must not be after window.to');
  }
  return { from, to, cutoff, field: 'recordedAt', bounds: 'inclusive' };
}

export function applyMeasurementWindow(records, window = {}) {
  const normalized = normalizeUsageRecords(records);
  const normalizedWindow = normalizeMeasurementWindow(window);
  const fromMs = normalizedWindow.from === null ? null : Date.parse(normalizedWindow.from);
  const toMs = normalizedWindow.to === null ? null : Date.parse(normalizedWindow.to);
  const cutoffMs = normalizedWindow.cutoff === null ? null : Date.parse(normalizedWindow.cutoff);
  const included = [];
  const excluded = { beforeFrom: 0, afterTo: 0, afterCutoff: 0, undated: 0 };
  const constrained = fromMs !== null || toMs !== null || cutoffMs !== null;
  for (const record of normalized) {
    if (record.recordedAt === null) {
      // An undated record can only be placed in an all-time (unconstrained)
      // aggregate; a windowed view excludes and counts it.
      if (constrained) excluded.undated += 1;
      else included.push(record);
      continue;
    }
    const ms = Date.parse(record.recordedAt);
    if (fromMs !== null && ms < fromMs) { excluded.beforeFrom += 1; continue; }
    if (toMs !== null && ms > toMs) { excluded.afterTo += 1; continue; }
    if (cutoffMs !== null && ms > cutoffMs) { excluded.afterCutoff += 1; continue; }
    included.push(record);
  }
  return { window: normalizedWindow, included, excluded };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

function sumTokens(records) {
  const sums = {
    records: records.length,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    expandedTotalTokens: 0,
    recordsWithoutTokenCounts: 0,
    recordsWithExpandedTotal: 0,
  };
  for (const record of records) {
    for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens']) {
      if (record[field] !== null) sums[field] += record[field];
    }
    if (record.totalTokens === null) sums.recordsWithoutTokenCounts += 1;
    else sums.totalTokens += record.totalTokens;
    if (record.expandedTotalTokens !== null) {
      sums.expandedTotalTokens += record.expandedTotalTokens;
      sums.recordsWithExpandedTotal += 1;
    }
  }
  return sums;
}

function buildBucket(records) {
  const byProvenance = { measured: 0, estimated: 0, unavailable: 0 };
  const warningCounts = {};
  for (const record of records) {
    byProvenance[record.provenance] += 1;
    for (const warning of record.warnings) warningCounts[warning] = (warningCounts[warning] ?? 0) + 1;
  }
  const of = (provenance) => records.filter((record) => record.provenance === provenance);
  const overlapRiskRecords = records.filter((record) => record.doubleCountingRisks.length > 0).length;
  return {
    records: records.length,
    byProvenance,
    measured: sumTokens(of('measured')),
    estimated: sumTokens(of('estimated')),
    unavailable: sumTokens(of('unavailable')),
    combined: sumTokens(records),
    overlapRiskRecords,
    warnings: warningCounts,
  };
}

function dayOf(record) {
  return record.recordedAt === null ? 'undated' : record.recordedAt.slice(0, 10);
}

function makeGroups(records, keyOf, facetOf) {
  const buckets = new Map();
  for (const record of records) {
    const key = keyOf(record);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(record);
  }
  return [...buckets.keys()].sort(compareText).map((key) => {
    const members = buckets.get(key);
    return { key, ...(facetOf ? facetOf(members[0]) : {}), ...buildBucket(members) };
  });
}

export const TOKEN_ACCOUNTING_LIMITATIONS = Object.freeze([
  'Provider token fields differ by vendor and API version; PROVIDER_TOKEN_SEMANTICS is an overridable default convention, not a verification of the live provider schema.',
  'totalTokens is reported input + reported output (or the provider-reported total when no split exists). cachedInputTokens / cacheWriteInputTokens / reasoningTokens are never added to totalTokens; expandedTotalTokens adds them only where tokenSemantics says they are separate.',
  'Measured, estimated and unavailable provenance are bucketed separately; `combined` mixes them for display only and must not be presented as measured.',
  'tokensPerSuccessfulTask uses a caller-supplied success status only. It is null with status "insufficient_data" when there is no successful task or no measured token count.',
  'Records without recordedAt are excluded from a windowed aggregation and counted under excluded.undated.',
  'No provider API was called and no network, clock, database or file I/O is used by this module.',
]);

/**
 * Aggregate normalized token records. Never mutates its input.
 */
export function aggregateTokenUsage(records, options = {}) {
  if (!isRecord(options)) throw new TypeError('tokenAccounting: options must be an object');
  const { included, excluded, window } = applyMeasurementWindow(records, options.window ?? {});
  const groups = {
    byTask: makeGroups(included, (r) => r.taskId ?? 'unattributed', (r) => ({ taskId: r.taskId })),
    byStatus: makeGroups(included, (r) => r.status ?? 'unknown'),
    byProvider: makeGroups(included, (r) => r.provider ?? 'unattributed'),
    byModel: makeGroups(included, (r) => `${r.provider ?? 'unattributed'} / ${r.model ?? 'unattributed'}`, (r) => ({ provider: r.provider, model: r.model })),
    byDevice: makeGroups(included, (r) => r.device),
    byOverhead: makeGroups(included, (r) => r.overheadKind),
    byTaskType: makeGroups(included, (r) => r.taskType ?? 'unknown'),
    byStage: makeGroups(included, (r) => r.stage ?? 'unknown'),
    byAgent: makeGroups(included, (r) => r.agent ?? 'unattributed'),
    byPeriod: makeGroups(included, dayOf),
  };
  return {
    schema: TOKEN_ACCOUNTING_SCHEMA,
    window,
    recordCount: included.length,
    totals: buildBucket(included),
    groups,
    tokensPerSuccessfulTask: tokensPerSuccessfulTask(included, { window }),
    excluded,
    limitations: TOKEN_ACCOUNTING_LIMITATIONS,
  };
}

// ---------------------------------------------------------------------------
// Success-based metrics
// ---------------------------------------------------------------------------

export const TOKEN_SUCCESS_METRIC_NOTES = Object.freeze([
  'value uses measured provenance only; estimated tokens are reported separately under .estimated',
  'records without a taskId are excluded from numerator and denominator (counted under excluded.untaskedRecords)',
  'every record carrying a successful taskId contributes its measured tokens (failed attempts included: total measured spend)',
  'success is caller-declared (success:true or a status in SUCCESS_STATUSES); it is never inferred from token data',
]);

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function successMetricFor(records, successfulTaskCount) {
  const totalTokens = records.reduce((sum, record) => sum + (record.totalTokens ?? 0), 0);
  const recordsWithTokenCounts = records.filter((record) => record.totalTokens !== null).length;
  if (successfulTaskCount === 0 || recordsWithTokenCounts === 0) {
    return { value: null, status: 'insufficient_data', totalTokens, tokenRecords: recordsWithTokenCounts };
  }
  return { value: round6(totalTokens / successfulTaskCount), status: 'ok', totalTokens, tokenRecords: recordsWithTokenCounts };
}

/**
 * tokensPerSuccessfulTask = measured totalTokens / distinct taskIds having at
 * least one record with success === true.
 *
 * - The numerator includes tokens of failed attempts of those (or any) records
 *   that carry a taskId; that is total measured spend.
 * - Records without a taskId are excluded from both numerator and denominator
 *   and counted under excluded.untaskedRecords.
 * - Estimated tokens are reported under `.estimated`, never in `.value`.
 * - No successful task, or no measured token count => value:null and
 *   status:'insufficient_data' with explicit reasons.
 */
export function tokensPerSuccessfulTask(records, options = {}) {
  if (!isRecord(options)) throw new TypeError('tokenAccounting: options must be an object');
  const { included, window } = applyMeasurementWindow(records, options.window ?? {});

  const byTask = new Map();
  let untaskedRecords = 0;
  for (const record of included) {
    if (record.taskId === null) { untaskedRecords += 1; continue; }
    if (!byTask.has(record.taskId)) byTask.set(record.taskId, []);
    byTask.get(record.taskId).push(record);
  }
  const successfulTaskIds = [];
  for (const taskId of [...byTask.keys()].sort(compareText)) {
    if (byTask.get(taskId).some((record) => record.success === true)) successfulTaskIds.push(taskId);
  }
  const measuredRecords = [];
  const estimatedRecords = [];
  const unavailableRecords = [];
  let measuredUntasked = 0;
  for (const record of included) {
    const usable = record.taskId !== null;
    if (record.provenance === 'measured') { if (usable) measuredRecords.push(record); else if (record.totalTokens !== null) measuredUntasked += 1; }
    if (record.provenance === 'estimated') { if (usable) estimatedRecords.push(record); }
    if (record.provenance === 'unavailable') unavailableRecords.push(record);
  }
  const measured = successMetricFor(measuredRecords, successfulTaskIds.length);
  const estimated = successMetricFor(estimatedRecords, successfulTaskIds.length);
  const reasons = [];
  if (successfulTaskIds.length === 0) reasons.push('no_successful_tasks');
  if (measured.tokenRecords === 0) reasons.push('no_measured_token_counts');
  const insufficient = successfulTaskIds.length === 0 || measured.tokenRecords === 0;
  if (untaskedRecords > 0) reasons.push('untasked_records_excluded');

  return {
    status: insufficient ? 'insufficient_data' : 'ok',
    value: insufficient ? null : measured.value,
    formula: 'sum(measured.totalTokens for records with taskId) / count(distinct taskId with at least one success===true record)',
    numerator: {
      measuredTotalTokens: measured.totalTokens,
      measuredTokenRecords: measured.tokenRecords,
      untaskedMeasuredRecordsWithCounts: measuredUntasked,
    },
    denominator: {
      successfulTasks: successfulTaskIds.length,
      successfulTaskIds,
      tasksObserved: byTask.size,
      tasksWithoutSuccess: byTask.size - successfulTaskIds.length,
    },
    estimated,
    insufficientReasons: insufficient ? reasons.filter((r) => r !== 'untasked_records_excluded') : [],
    notes: TOKEN_SUCCESS_METRIC_NOTES,
    excluded: {
      untaskedRecords,
      unavailableRecords: unavailableRecords.length,
      recordsWithoutTokenCounts: included.filter((record) => record.totalTokens === null).length,
    },
    window,
  };
}

// ---------------------------------------------------------------------------
// Adapter: existing outcome-economics resource_usage rows
// ---------------------------------------------------------------------------

/**
 * Map an existing resource_usage row (snake_case DB row or the camelCase API
 * view) to a normalized token record.
 *
 * Information the ledger does not carry today: cached input tokens, reasoning
 * tokens, device profile, task identity (only promptId exists), per-record
 * measurement window cut-off and explicit token provenance. This adapter
 * therefore:
 *  - keeps `tokens_input` / `tokens_output` as inputTokens / outputTokens;
 *  - keeps `recorded_at` as recordedAt (the outcome-economics window field);
 *  - accepts a caller-supplied `tokenProvenance` override;
 *  - otherwise derives provenance conservatively:
 *      cost_class local_estimated            -> estimated
 *      cost_class unavailable OR no counts   -> unavailable
 *      otherwise counts recorded              -> measured
 *        (source recorded as `resource_usage.cost_class=<class>`)
 *  - tags retry when retry_count > 0;
 *  - preserves every field (including unknown ones) in `.extras` or scalars.
 */
export function normalizeResourceUsageRow(row) {
  if (!isRecord(row)) throw new TypeError('tokenAccounting: resource_usage row must be an object');
  const tokensPresent = [row.tokens_input, row.tokensInput, row.tokens_output, row.tokensOutput]
    .some((value) => value !== undefined && value !== null);
  const costClass = pickString(row, ['costClass', 'cost_class'], 'costClass');
  let provenance = row.tokenProvenance ?? row.token_provenance ?? null;
  if (provenance === null) {
    if (costClass === 'local_estimated') provenance = 'estimated';
    else if (costClass === 'unavailable' || !tokensPresent) provenance = 'unavailable';
    else provenance = 'measured';
  }
  const provenanceSource = row.provenanceSource ?? row.provenance_source
    ?? (costClass ? `resource_usage.cost_class=${costClass}` : null);
  return normalizeUsageRecord({
    ...row,
    id: row.id ?? null,
    recordedAt: row.recordedAt ?? row.recorded_at ?? null,
    taskId: row.taskId ?? row.task_id ?? row.workItemId ?? row.work_item_id ?? null,
    promptId: row.promptId ?? row.prompt_id ?? null,
    taskType: row.taskType ?? row.task_type ?? null,
    retryCount: row.retryCount ?? row.retry_count ?? null,
    provenance,
    provenanceSource,
  });
}
