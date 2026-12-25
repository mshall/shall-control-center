// Deterministic context compression planner (PURE, unwired).
//
// Task: DEVICE-B-CONTEXT-COMPRESSION-PLANNER · tree tree-5b69afa374319480
// Founder token-optimization / shared-context gap: plan safe context
// deduplication and version-bound summarization WITHOUT calling any model,
// WITHOUT touching the network, and WITHOUT pretending to know real provider
// token counts.
//
// What this module does
// ---------------------
// planContextCompression({ now, segments, summaries, policy, task }) turns
// caller-supplied context segments, previously generated summaries, a token
// budget and a task description into a deterministic, explainable plan:
//
//   1. Scope isolation. Segments are bucketed by scope (project | workspace)
//      plus project/workspace id. Duplicate detection and summary coverage
//      NEVER cross an isolation boundary, and a summary that covers segments
//      from two scopes is rejected as cross_scope_coverage. No cross-project
//      sharing happens in either direction.
//   2. Protection. Exact / critical segments, critical flags, the protected
//      kinds (instruction, constraint, security, contract, api, decision,
//      ownership, acceptance), unresolved blockers and unknown kinds when
//      policy.protection.protectUnknownKinds is true are PROTECTED. Protected
//      text is always selected verbatim and can never be replaced by a
//      summary. If the protected set alone does not fit the budget (or its
//      token estimate is unknown) the plan is REFUSED
//      (status: 'refused') and the reason is reported in refusals /
//      unresolvedBudget. It never silently drops or truncates protected text.
//   3. Dedupe. Exact duplicates (identical SHA-256 of whitespace-normalized
//      text, or an identical caller-provided content hash for textless
//      segments) and near duplicates (deterministic token similarity at or
//      above policy.dedupe.nearThreshold) are listed in excludedDuplicates.
//      Only non-protected segments may be dropped; every excluded duplicate
//      keeps its source reference and points at the kept canonical copy.
//      Buckets additionally include kind and trust, so a summary/code/
//      instruction copy or a trusted/untrusted copy is never merged.
//   4. Version-bound summaries. An existing summary is usable only if its
//      version / commitSha binding matches EVERY covered segment's current
//      version / commitSha AND the covered content hash still matches the
//      current segment hash (policy.summaries.requireCoveredHashes defaults
//      to true). Stale / hash-mismatched / unbound / cross-scope / expired
//      summaries are listed in staleSummaries and are never used as context.
//   5. Budget. Protected segments are selected first (and ordered first).
//      Valid summaries that save at least policy.compression.minSavingsRatio
//      and fit are selected next (their covered originals are represented by
//      the summary). Remaining non-protected, non-duplicate segments are
//      selected in deterministic priority order while they fit. Anything
//      that does not fit is deferred with an explicit reason in
//      deferredSegments / deferredSummaries and summarised in
//      unresolvedBudget. Summary tokens still count against the budget.
//   6. Local model candidates. summaryCandidates are PROPOSALS for a later
//      local-model summarization pass. They are produced only when
//      policy.model.allowed AND policy.model.qualified are true and lossy
//      summaries are allowed. This planner never invokes a model, a cloud
//      service, a timer, the clock, randomness, the filesystem or the
//      network: model.attempted is always false and model.invocation is
//      always null.
//   7. Accounting. Every token number is an ESTIMATE. A caller supplied
//      tokenEstimate is used as-is (still labelled estimated); otherwise a
//      deterministic character heuristic ceil(codePoints / 4) is used and
//      flagged as text_heuristic. Segments with neither are unknown: their
//      tokenEstimate is null, they are not silently counted as zero, and
//      they are deferred (unknown_token_estimate) or force a refusal when
//      protected. No provider tokenizer is called. estimatedTokensBefore is
//      the sum over all in-scope segments before dedupe/summaries;
//      estimatedTokensAfter is the sum over selected segments + summaries.
//      compressionRatio = estimatedTokensAfter / estimatedTokensBefore
//      (null when before is 0). estimatedSavingsRatio is 1 - that ratio.
//   8. Secrets. This module does NOT redact anything. It passes text
//      through untouched and always warns that secrets must not be
//      compressed and that the existing redaction path
//      (contextManager.redactSensitive) must run first. Planning a summary
//      is not a redaction guarantee.
//
// Purity / determinism contract
// -----------------------------
//   - ZERO imports: no fs, child_process, net, timers, randomness, clock.
//     `now` is injected and is required. Date is used only to parse injected
//     timestamps and to format ISO strings; no ambient time is read.
//   - Inputs are never mutated; deeply frozen inputs are accepted.
//   - The returned plan is deeply frozen; there are no Date instances in it.
//   - Identical inputs always produce a byte-identical JSON report, no
//     matter the input array order (all orderings are total).
//   - sideEffects: false is always present.
//
// Canonical input
// ---------------
//   now: Date | ISO string | epoch ms, REQUIRED.
//
//   segments: [{
//     id, kind: 'instruction' | 'constraint' | 'security' | 'contract' |
//       'api' | 'decision' | 'ownership' | 'acceptance' | 'blocker' |
//       'code' | 'log' | 'history' | 'doc',
//     text?: string, tokenEstimate?: number,
//     sourceRef?: string, path?: string, lineRange?: [start, end] |
//       { startLine, endLine } | { start, end }, messageId?: string,
//     version?: string|number, commitSha?: string,
//     scope?: 'project' | 'workspace', projectId?: string,
//     workspaceId?: string, trust?: string,
//     exact?: boolean, critical?: boolean,
//     criticalFlags?: string | string[] | { [flag]: true },
//     resolved?: boolean, status?: string, timestamp?: Date|string|number,
//     hash?: string / contentHash?: string   // optional caller-supplied
//                                             // content hash for textless data
//   }]
//   At least one source anchor (sourceRef, path, lineRange, messageId) is
//   required. A `blocker` is unresolved unless resolved === true or status is
//   resolved/closed/done/fixed.
//
//   summaries: [{
//     id, version?, commitSha?, generatedAt?, model?,
//     provenance?: 'estimated' | 'measured' | 'unknown',
//     tokenCount: number,
//     coveredSegmentIds?: string[],
//     coveredHashes?: { [segmentId]: sha256 } |
//       [{ segmentId, hash }] | string[] (aligned with coveredSegmentIds),
//     scope?: 'project' | 'workspace', projectId?, workspaceId?,
//     text?: string
//   }]
//   Coverage may also be given only by the coveredHashes map keys. Every
//   covered id needs a hash unless policy.summaries.requireCoveredHashes is
//   explicitly false. A summary never overrides protection or dedupe.
//
//   task: { id?, query?, tags?: string[], projectId?, workspaceId?,
//           scope?: 'project' | 'workspace', commitSha? }
//   When task.projectId / workspaceId / scope are present the plan is
//   restricted to that context and other segments are listed in
//   outOfScopeSegments (never selected, counted or used by summaries).
//   When task.commitSha is set it is the current commit and a summary must
//   also bind to it (current_commit_mismatch otherwise).
//
//   policy: any subset of CONTEXT_COMPRESSION_POLICY (see below).
//   Convenience aliases: policy.budget may be a number (max tokens);
//   policy.maxTokens / policy.budgetTokens set budget.maxTokens;
//   policy.dedupe may be a boolean; policy.model may be a boolean
//   ({ allowed: boolean }).
//
// Report (top-level keys, all stable)
// -----------------------------------
//   schema, schemaVersion, generatedAt, nowMs, sideEffects: false,
//   status: 'ok' | 'refused', task, policy, accounting, budget,
//   selectedSegments, selectedSummaries, planItems,
//   selectedSegmentIds, selectedSummaryIds,
//   excludedDuplicates, excludedDuplicateIds, staleSummaries,
//   staleSummaryIds, ineligibleSummaries, deferredSummaries,
//   excludedDuplicates, protectedSegments, protectedSegmentIds,
//   deferredSegments, outOfScopeSegments, summaryCandidates,
//   unresolvedBudget, estimatedTokensBefore, estimatedTokensAfter,
//   estimatedSavingsTokens, estimatedSavingsRatio, compressionRatio,
//   compressionRatioProvenance: 'estimated', citations, sourceMap,
//   recoveryMap, requiresReview, reviewReasons, refusals, warnings,
//   model, counts.
//
// The module is intentionally unwired: no existing file imports it and this
// task does not edit any existing file.

export const CONTEXT_COMPRESSION_PLAN_SCHEMA = 'shall.context-compression-plan.v1';

const SCHEMA_VERSION = 1;

const KNOWN_KINDS = Object.freeze([
  'instruction',
  'constraint',
  'security',
  'contract',
  'api',
  'decision',
  'ownership',
  'acceptance',
  'blocker',
  'code',
  'log',
  'history',
  'doc',
]);

const DEFAULT_PROTECTED_KINDS = Object.freeze([
  'instruction',
  'constraint',
  'security',
  'contract',
  'api',
  'decision',
  'ownership',
  'acceptance',
]);

const RESOLVED_BLOCKER_STATUSES = new Set(['resolved', 'closed', 'done', 'fixed']);

// Ordering is used to pick the primary reasonCode from a set of reasons and to
// keep reason arrays deterministic.
const SUMMARY_REASON_ORDER = Object.freeze([
  'summary_version_missing',
  'segment_version_missing',
  'version_mismatch',
  'current_commit_mismatch',
  'hash_mismatch',
  'covered_hash_missing',
  'covered_segment_missing',
  'covers_out_of_scope_segment',
  'cross_scope_coverage',
  'summary_scope_mismatch',
  'summary_expired',
  'summary_generated_at_missing',
  'covers_protected_segment',
  'covers_dropped_duplicate',
  'lossy_compression_disabled',
  'provenance_unknown',
  'summary_token_count_missing',
  'covered_estimate_unknown',
  'insufficient_savings',
  'no_covered_segments',
]);

const STALE_SUMMARY_REASONS = new Set([
  'summary_version_missing',
  'segment_version_missing',
  'version_mismatch',
  'current_commit_mismatch',
  'hash_mismatch',
  'covered_hash_missing',
  'covered_segment_missing',
  'covers_out_of_scope_segment',
  'cross_scope_coverage',
  'summary_scope_mismatch',
  'summary_expired',
  'summary_generated_at_missing',
]);

export const CONTEXT_COMPRESSION_POLICY = Object.freeze({
  budget: Object.freeze({
    maxTokens: 8000,
    reserveTokens: 0,
  }),
  dedupe: Object.freeze({
    exact: true,
    near: true,
    nearThreshold: 0.8,
    nearMinTokens: 5,
    nearMinChars: 24,
  }),
  compression: Object.freeze({
    allowLossySummaries: true,
    minSavingsRatio: 0.1,
    modelTargetRatio: 0.35,
    minSummarySourceTokens: 24,
    maxSummaryCandidates: 8,
  }),
  protection: Object.freeze({
    protectedKinds: DEFAULT_PROTECTED_KINDS,
    protectUnknownKinds: true,
    treatUnknownBlockerAsUnresolved: true,
  }),
  summaries: Object.freeze({
    requireCoveredHashes: true,
    requireProvenance: true,
  }),
  retention: Object.freeze({
    maxSummaryAgeMs: null,
    maxSelectedItems: null,
  }),
  model: Object.freeze({
    allowed: false,
    qualified: false,
    modelId: null,
  }),
  limits: Object.freeze({
    maxSegments: 5000,
    maxSummaries: 2000,
  }),
});

export const CONTEXT_COMPRESSION_DEFAULT_POLICY = CONTEXT_COMPRESSION_POLICY;

export class ContextCompressionPlannerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ContextCompressionPlannerError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------------- */
/* Small deterministic utilities (no imports, no ambient state).              */
/* ------------------------------------------------------------------------- */

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function fail(code, message) {
  throw new ContextCompressionPlannerError(code, message);
}

function invariant(condition, code, message) {
  if (!condition) fail(code, message);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUniqueStrings(values) {
  return [...new Set(values)].sort(compareStrings);
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function assertPlainObject(value, code, label) {
  invariant(isRecord(value), code, `${label} must be a plain object`);
  return value;
}

function requireId(value, code, label) {
  invariant(typeof value === 'string', code, `${label} must be a non-empty string`);
  const trimmed = value.trim();
  invariant(trimmed.length > 0, code, `${label} must be a non-empty string`);
  invariant(trimmed.length <= 400, code, `${label} must be at most 400 characters`);
  return trimmed;
}

function normalizeVersionValue(value, code, label) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    invariant(trimmed.length > 0, code, `${label} must be a non-empty string when present`);
    invariant(trimmed.length <= 300, code, `${label} must be at most 300 characters`);
    return trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  fail(code, `${label} must be a string or finite number when present`);
}

function normalizeHashString(value, code, label) {
  invariant(typeof value === 'string', code, `${label} must be a sha256 hex string`);
  let hex = value.trim().toLowerCase();
  if (hex.startsWith('sha256:')) hex = hex.slice(7);
  invariant(/^[0-9a-f]{8,128}$/.test(hex), code, `${label} must be 8-128 hex characters (optionally prefixed with sha256:)`);
  return hex;
}

function parseTimeMs(value, code, label) {
  if (value === undefined || value === null) return null;
  let ms;
  if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === 'number') {
    ms = value;
  } else if (typeof value === 'string' && value.trim().length > 0) {
    ms = Date.parse(value);
  } else {
    fail(code, `${label} must be a Date, ISO string or epoch milliseconds`);
  }
  invariant(Number.isFinite(ms) && ms >= -8640000000000000 && ms <= 8640000000000000, code, `${label} is not a valid time`);
  return ms;
}

function formatIso(ms) {
  return new Date(ms).toISOString();
}

function normalizeLineRange(raw) {
  let start = null;
  let end = null;
  if (raw.lineRange !== undefined && raw.lineRange !== null) {
    if (Array.isArray(raw.lineRange)) {
      invariant(raw.lineRange.length === 2, 'invalid_segment', 'lineRange array must be [start, end]');
      start = raw.lineRange[0];
      end = raw.lineRange[1];
    } else if (isRecord(raw.lineRange)) {
      start = raw.lineRange.startLine ?? raw.lineRange.start ?? raw.lineRange.from ?? null;
      end = raw.lineRange.endLine ?? raw.lineRange.end ?? raw.lineRange.to ?? start;
    } else {
      fail('invalid_segment', 'lineRange must be [start, end] or an object with startLine/endLine');
    }
  }
  if (start === null && (raw.startLine !== undefined || raw.lineStart !== undefined)) {
    start = raw.startLine ?? raw.lineStart;
    end = raw.endLine ?? raw.lineEnd ?? start;
  }
  if (start === null && end === null) return null;
  invariant(Number.isInteger(start) && start >= 1, 'invalid_segment', 'line range start must be an integer >= 1');
  invariant(Number.isInteger(end) && end >= start, 'invalid_segment', 'line range end must be an integer >= start');
  return { startLine: start, endLine: end };
}

/* ------------------------------------------------------------------------- */
/* Text normalization, SHA-256 (self-contained), similarity.                 */
/* ------------------------------------------------------------------------- */

const TEXT_ENCODER = new TextEncoder();

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotRight32(value, count) {
  return (value >>> count) | (value << (32 - count));
}

/** Whitespace-normalized, NFC text used for identity and near-dupe comparison. */
export function normalizeContextText(text) {
  invariant(typeof text === 'string', 'invalid_argument', 'normalizeContextText expects a string');
  return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
}

/**
 * Self-contained SHA-256 over the UTF-8 bytes of a string. Deterministic and
 * dependency-free so the planner can bind content without importing crypto.
 */
export function sha256Hex(value) {
  invariant(typeof value === 'string', 'invalid_argument', 'sha256Hex expects a string');
  const bytes = TEXT_ENCODER.encode(value);
  const bitLength = bytes.length * 8;
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(paddedLength - 4, bitLength >>> 0, false);

  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotRight32(w[i - 15], 7) ^ rotRight32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotRight32(w[i - 2], 17) ^ rotRight32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];
    for (let i = 0; i < 64; i += 1) {
      const bigS1 = rotRight32(e, 6) ^ rotRight32(e, 11) ^ rotRight32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + bigS1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const bigS0 = rotRight32(a, 2) ^ rotRight32(a, 13) ^ rotRight32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (bigS0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i += 1) hex += state[i].toString(16).padStart(8, '0');
  return hex;
}

/** SHA-256 of the whitespace-normalized text: the planner's content identity. */
export function contextTextHash(text) {
  return sha256Hex(normalizeContextText(text));
}

function tokenizeForSimilarity(text) {
  if (typeof text !== 'string') return [];
  const normalized = normalizeContextText(text).toLowerCase();
  if (normalized.length === 0) return [];
  return normalized.match(/[\p{L}\p{N}_]+/gu) ?? [];
}

function tokenInfoFor(text) {
  const list = tokenizeForSimilarity(text);
  const set = new Set(list);
  const bigrams = new Set();
  for (let i = 0; i + 1 < list.length; i += 1) bigrams.add(`${list[i]}\u0000${list[i + 1]}`);
  return { list, set, bigrams };
}

function similarityFromTokenInfo(a, b) {
  if (a.set.size === 0 || b.set.size === 0) return 0;
  let intersection = 0;
  const [small, large] = a.set.size <= b.set.size ? [a.set, b.set] : [b.set, a.set];
  for (const value of small) if (large.has(value)) intersection += 1;
  const union = a.set.size + b.set.size - intersection;
  const unigramJaccard = intersection / union;
  let bigramDice = 0;
  if (a.bigrams.size > 0 && b.bigrams.size > 0) {
    let bIntersection = 0;
    const [smallB, largeB] = a.bigrams.size <= b.bigrams.size ? [a.bigrams, b.bigrams] : [b.bigrams, a.bigrams];
    for (const value of smallB) if (largeB.has(value)) bIntersection += 1;
    bigramDice = (2 * bIntersection) / (a.bigrams.size + b.bigrams.size);
  }
  return round6(Math.max(unigramJaccard, bigramDice));
}

/**
 * Deterministic near-duplicate similarity in [0, 1]: max(token-set Jaccard,
 * adjacent-token-bigram Dice) over Unicode word tokens of lowercased,
 * whitespace-normalized text. No fuzzy libraries, no randomness.
 */
export function contextSimilarity(textA, textB) {
  invariant(typeof textA === 'string' && typeof textB === 'string', 'invalid_argument', 'contextSimilarity expects two strings');
  return similarityFromTokenInfo(tokenInfoFor(textA), tokenInfoFor(textB));
}

/* ------------------------------------------------------------------------- */
/* Policy resolution.                                                        */
/* ------------------------------------------------------------------------- */

function rejectUnknownKeys(object, allowed, path) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail('invalid_policy', `unknown policy key: ${path}${key}`);
  }
}

function policyBoolean(value, path, fallback) {
  if (value === undefined) return fallback;
  invariant(typeof value === 'boolean', 'invalid_policy', `${path} must be a boolean`);
  return value;
}

function policyInteger(value, path, fallback, { min = 0, allowNull = false } = {}) {
  if (value === undefined) return fallback;
  if (value === null && allowNull) return null;
  invariant(typeof value === 'number' && Number.isInteger(value) && value >= min, 'invalid_policy', `${path} must be an integer >= ${min}`);
  invariant(Number.isSafeInteger(value), 'invalid_policy', `${path} must be a safe integer`);
  return value;
}

function policyRatio(value, path, fallback, { allowZero = true, allowOne = true } = {}) {
  if (value === undefined) return fallback;
  invariant(typeof value === 'number' && Number.isFinite(value), 'invalid_policy', `${path} must be a finite number`);
  if (allowZero) invariant(value >= 0, 'invalid_policy', `${path} must be >= 0`); else invariant(value > 0, 'invalid_policy', `${path} must be > 0`);
  if (allowOne) invariant(value <= 1, 'invalid_policy', `${path} must be <= 1`); else invariant(value < 1, 'invalid_policy', `${path} must be < 1`);
  return value;
}

/**
 * Merge a partial policy over CONTEXT_COMPRESSION_POLICY with validation.
 * Unknown keys are rejected (typos should not silently loosen a budget).
 */
export function resolveContextCompressionPolicy(overrides) {
  if (overrides === undefined || overrides === null) return CONTEXT_COMPRESSION_POLICY;
  invariant(isRecord(overrides), 'invalid_policy', 'policy must be a plain object');
  rejectUnknownKeys(overrides, [
    'budget', 'budgetTokens', 'maxTokens', 'dedupe', 'compression', 'protection',
    'summaries', 'retention', 'model', 'limits',
  ], '');

  // budget -----------------------------------------------------------------
  let budgetRaw = {};
  if (overrides.budget !== undefined && overrides.budget !== null) {
    if (typeof overrides.budget === 'number') {
      budgetRaw = { maxTokens: overrides.budget };
    } else {
      invariant(isRecord(overrides.budget), 'invalid_policy', 'policy.budget must be a number or plain object');
      rejectUnknownKeys(overrides.budget, ['maxTokens', 'reserveTokens'], 'budget.');
      budgetRaw = { ...overrides.budget };
    }
  }
  for (const alias of ['budgetTokens', 'maxTokens']) {
    if (overrides[alias] !== undefined) {
      if (budgetRaw.maxTokens !== undefined && budgetRaw.maxTokens !== overrides[alias]) {
        fail('invalid_policy', `conflicting budget maxTokens (policy.${alias} vs policy.budget.maxTokens)`);
      }
      budgetRaw.maxTokens = overrides[alias];
    }
  }
  const maxTokens = policyInteger(budgetRaw.maxTokens, 'budget.maxTokens', CONTEXT_COMPRESSION_POLICY.budget.maxTokens, { min: 0 });
  const reserveTokens = policyInteger(budgetRaw.reserveTokens, 'budget.reserveTokens', CONTEXT_COMPRESSION_POLICY.budget.reserveTokens, { min: 0 });
  invariant(reserveTokens <= maxTokens, 'invalid_policy', 'budget.reserveTokens must not exceed budget.maxTokens');

  // dedupe -----------------------------------------------------------------
  let dedupeRaw = {};
  if (overrides.dedupe !== undefined && overrides.dedupe !== null) {
    if (typeof overrides.dedupe === 'boolean') {
      dedupeRaw = { exact: overrides.dedupe, near: overrides.dedupe };
    } else {
      invariant(isRecord(overrides.dedupe), 'invalid_policy', 'policy.dedupe must be a boolean or plain object');
      rejectUnknownKeys(overrides.dedupe, ['exact', 'near', 'nearThreshold', 'nearMinTokens', 'nearMinChars'], 'dedupe.');
      dedupeRaw = { ...overrides.dedupe };
    }
  }
  const dedupe = {
    exact: policyBoolean(dedupeRaw.exact, 'dedupe.exact', CONTEXT_COMPRESSION_POLICY.dedupe.exact),
    near: policyBoolean(dedupeRaw.near, 'dedupe.near', CONTEXT_COMPRESSION_POLICY.dedupe.near),
    nearThreshold: policyRatio(dedupeRaw.nearThreshold, 'dedupe.nearThreshold', CONTEXT_COMPRESSION_POLICY.dedupe.nearThreshold, { allowZero: false }),
    nearMinTokens: policyInteger(dedupeRaw.nearMinTokens, 'dedupe.nearMinTokens', CONTEXT_COMPRESSION_POLICY.dedupe.nearMinTokens, { min: 1 }),
    nearMinChars: policyInteger(dedupeRaw.nearMinChars, 'dedupe.nearMinChars', CONTEXT_COMPRESSION_POLICY.dedupe.nearMinChars, { min: 1 }),
  };

  // compression ------------------------------------------------------------
  let compressionRaw = {};
  if (overrides.compression !== undefined && overrides.compression !== null) {
    invariant(isRecord(overrides.compression), 'invalid_policy', 'policy.compression must be a plain object');
    rejectUnknownKeys(overrides.compression, [
      'allowLossySummaries', 'minSavingsRatio', 'modelTargetRatio', 'minSummarySourceTokens', 'maxSummaryCandidates',
    ], 'compression.');
    compressionRaw = { ...overrides.compression };
  }
  const compression = {
    allowLossySummaries: policyBoolean(compressionRaw.allowLossySummaries, 'compression.allowLossySummaries', CONTEXT_COMPRESSION_POLICY.compression.allowLossySummaries),
    minSavingsRatio: policyRatio(compressionRaw.minSavingsRatio, 'compression.minSavingsRatio', CONTEXT_COMPRESSION_POLICY.compression.minSavingsRatio),
    modelTargetRatio: policyRatio(compressionRaw.modelTargetRatio, 'compression.modelTargetRatio', CONTEXT_COMPRESSION_POLICY.compression.modelTargetRatio, { allowZero: false }),
    minSummarySourceTokens: policyInteger(compressionRaw.minSummarySourceTokens, 'compression.minSummarySourceTokens', CONTEXT_COMPRESSION_POLICY.compression.minSummarySourceTokens, { min: 1 }),
    maxSummaryCandidates: policyInteger(compressionRaw.maxSummaryCandidates, 'compression.maxSummaryCandidates', CONTEXT_COMPRESSION_POLICY.compression.maxSummaryCandidates, { min: 0 }),
  };

  // protection -------------------------------------------------------------
  let protectionRaw = {};
  if (overrides.protection !== undefined && overrides.protection !== null) {
    invariant(isRecord(overrides.protection), 'invalid_policy', 'policy.protection must be a plain object');
    rejectUnknownKeys(overrides.protection, ['protectedKinds', 'protectUnknownKinds', 'treatUnknownBlockerAsUnresolved'], 'protection.');
    protectionRaw = { ...overrides.protection };
  }
  let protectedKinds = CONTEXT_COMPRESSION_POLICY.protection.protectedKinds;
  if (protectionRaw.protectedKinds !== undefined) {
    invariant(Array.isArray(protectionRaw.protectedKinds), 'invalid_policy', 'protection.protectedKinds must be an array of kind strings');
    protectedKinds = sortedUniqueStrings(protectionRaw.protectedKinds.map((kind) => {
      invariant(typeof kind === 'string' && kind.trim().length > 0, 'invalid_policy', 'protection.protectedKinds entries must be non-empty strings');
      return kind.trim().toLowerCase();
    }));
  }
  const protection = {
    protectedKinds,
    protectUnknownKinds: policyBoolean(protectionRaw.protectUnknownKinds, 'protection.protectUnknownKinds', CONTEXT_COMPRESSION_POLICY.protection.protectUnknownKinds),
    treatUnknownBlockerAsUnresolved: policyBoolean(protectionRaw.treatUnknownBlockerAsUnresolved, 'protection.treatUnknownBlockerAsUnresolved', CONTEXT_COMPRESSION_POLICY.protection.treatUnknownBlockerAsUnresolved),
  };

  // summaries --------------------------------------------------------------
  let summariesRaw = {};
  if (overrides.summaries !== undefined && overrides.summaries !== null) {
    invariant(isRecord(overrides.summaries), 'invalid_policy', 'policy.summaries must be a plain object');
    rejectUnknownKeys(overrides.summaries, ['requireCoveredHashes', 'requireProvenance'], 'summaries.');
    summariesRaw = { ...overrides.summaries };
  }
  const summaries = {
    requireCoveredHashes: policyBoolean(summariesRaw.requireCoveredHashes, 'summaries.requireCoveredHashes', CONTEXT_COMPRESSION_POLICY.summaries.requireCoveredHashes),
    requireProvenance: policyBoolean(summariesRaw.requireProvenance, 'summaries.requireProvenance', CONTEXT_COMPRESSION_POLICY.summaries.requireProvenance),
  };

  // retention --------------------------------------------------------------
  let retentionRaw = {};
  if (overrides.retention !== undefined && overrides.retention !== null) {
    invariant(isRecord(overrides.retention), 'invalid_policy', 'policy.retention must be a plain object');
    rejectUnknownKeys(overrides.retention, ['maxSummaryAgeMs', 'maxSelectedItems'], 'retention.');
    retentionRaw = { ...overrides.retention };
  }
  const retention = {
    maxSummaryAgeMs: policyInteger(retentionRaw.maxSummaryAgeMs, 'retention.maxSummaryAgeMs', CONTEXT_COMPRESSION_POLICY.retention.maxSummaryAgeMs, { min: 0, allowNull: true }),
    maxSelectedItems: policyInteger(retentionRaw.maxSelectedItems, 'retention.maxSelectedItems', CONTEXT_COMPRESSION_POLICY.retention.maxSelectedItems, { min: 0, allowNull: true }),
  };

  // model ------------------------------------------------------------------
  let modelRaw = {};
  if (overrides.model !== undefined && overrides.model !== null) {
    if (typeof overrides.model === 'boolean') {
      modelRaw = { allowed: overrides.model };
    } else {
      invariant(isRecord(overrides.model), 'invalid_policy', 'policy.model must be a boolean or plain object');
      rejectUnknownKeys(overrides.model, ['allowed', 'qualified', 'modelId'], 'model.');
      modelRaw = { ...overrides.model };
    }
  }
  if (modelRaw.modelId !== undefined && modelRaw.modelId !== null) {
    invariant(typeof modelRaw.modelId === 'string' && modelRaw.modelId.trim().length > 0, 'invalid_policy', 'model.modelId must be a non-empty string or null');
  }
  const model = {
    allowed: policyBoolean(modelRaw.allowed, 'model.allowed', CONTEXT_COMPRESSION_POLICY.model.allowed),
    qualified: policyBoolean(modelRaw.qualified, 'model.qualified', CONTEXT_COMPRESSION_POLICY.model.qualified),
    modelId: modelRaw.modelId === undefined ? CONTEXT_COMPRESSION_POLICY.model.modelId : (modelRaw.modelId === null ? null : modelRaw.modelId.trim()),
  };

  // limits -----------------------------------------------------------------
  let limitsRaw = {};
  if (overrides.limits !== undefined && overrides.limits !== null) {
    invariant(isRecord(overrides.limits), 'invalid_policy', 'policy.limits must be a plain object');
    rejectUnknownKeys(overrides.limits, ['maxSegments', 'maxSummaries'], 'limits.');
    limitsRaw = { ...overrides.limits };
  }
  const limits = {
    maxSegments: policyInteger(limitsRaw.maxSegments, 'limits.maxSegments', CONTEXT_COMPRESSION_POLICY.limits.maxSegments, { min: 1 }),
    maxSummaries: policyInteger(limitsRaw.maxSummaries, 'limits.maxSummaries', CONTEXT_COMPRESSION_POLICY.limits.maxSummaries, { min: 0 }),
  };

  return deepFreeze({
    budget: { maxTokens, reserveTokens },
    dedupe,
    compression,
    protection: { ...protection, protectedKinds: [...protection.protectedKinds] },
    summaries,
    retention,
    model,
    limits,
  });
}

/* ------------------------------------------------------------------------- */
/* Task and segment normalization.                                           */
/* ------------------------------------------------------------------------- */

function normalizeTask(raw) {
  if (raw === undefined || raw === null) {
    return {
      id: null, query: '', tags: [], projectId: null, workspaceId: null, scope: null, commitSha: null, queryTokens: [],
    };
  }
  invariant(isRecord(raw), 'invalid_task', 'task must be a plain object when present');
  const id = raw.id === undefined || raw.id === null ? null : requireId(raw.id, 'invalid_task', 'task.id');
  if (raw.query !== undefined && raw.query !== null) {
    invariant(typeof raw.query === 'string', 'invalid_task', 'task.query must be a string');
  }
  const query = (raw.query ?? '').trim();
  let tags = [];
  if (raw.tags !== undefined && raw.tags !== null) {
    invariant(Array.isArray(raw.tags), 'invalid_task', 'task.tags must be an array of strings');
    tags = raw.tags.map((tag) => {
      invariant(typeof tag === 'string' && tag.trim().length > 0, 'invalid_task', 'task.tags entries must be non-empty strings');
      return tag.trim().toLowerCase();
    });
    tags = sortedUniqueStrings(tags);
  }
  let projectId = null;
  if (raw.projectId !== undefined && raw.projectId !== null) {
    projectId = requireId(raw.projectId, 'invalid_task', 'task.projectId');
  }
  let workspaceId = null;
  if (raw.workspaceId !== undefined && raw.workspaceId !== null) {
    workspaceId = requireId(raw.workspaceId, 'invalid_task', 'task.workspaceId');
  }
  let scope = null;
  if (raw.scope !== undefined && raw.scope !== null) {
    invariant(raw.scope === 'project' || raw.scope === 'workspace', 'invalid_task', "task.scope must be 'project' or 'workspace'");
    scope = raw.scope;
  }
  let commitSha = null;
  if (raw.commitSha !== undefined && raw.commitSha !== null) commitSha = normalizeVersionValue(raw.commitSha, 'invalid_task', 'task.commitSha');
  if (raw.version !== undefined && raw.version !== null) {
    const versionValue = normalizeVersionValue(raw.version, 'invalid_task', 'task.version');
    if (commitSha !== null && commitSha !== versionValue) fail('invalid_task', 'task.commitSha and task.version conflict');
    commitSha = versionValue;
  }
  const queryTokens = sortedUniqueStrings(tokenizeForSimilarity(query));
  return { id, query, tags, projectId, workspaceId, scope, commitSha, queryTokens };
}

function deriveIsolationKey(scope, projectId, workspaceId, id) {
  if (scope === 'workspace') {
    return workspaceId !== null ? `workspace:${workspaceId}` : `workspace:unassigned:${id}`;
  }
  return projectId !== null ? `project:${projectId}` : `project:unassigned:${id}`;
}

function normalizeCriticalFlags(raw) {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') {
    invariant(raw.trim().length > 0, 'invalid_segment', 'criticalFlags must not be an empty string');
    return [raw.trim()];
  }
  if (Array.isArray(raw)) {
    return raw.map((flag) => {
      invariant(typeof flag === 'string' && flag.trim().length > 0, 'invalid_segment', 'criticalFlags entries must be non-empty strings');
      return flag.trim();
    });
  }
  if (isRecord(raw)) {
    const flags = [];
    for (const [key, value] of Object.entries(raw)) {
      if (value === true) flags.push(key);
      else invariant(value === false || value === undefined || value === null, 'invalid_segment', 'criticalFlags object values must be boolean');
    }
    return flags;
  }
  fail('invalid_segment', 'criticalFlags must be a string, array of strings, or a flag->boolean map');
}

function normalizeBooleanField(raw, key) {
  if (raw[key] === undefined || raw[key] === null) return false;
  invariant(typeof raw[key] === 'boolean', 'invalid_segment', `segment.${key} must be a boolean when present`);
  return raw[key];
}

function normalizeSegment(raw, index, policy) {
  const where = `segments[${index}]`;
  invariant(isRecord(raw), 'invalid_segment', `${where} must be a plain object`);
  const id = requireId(raw.id, 'invalid_segment', `${where}.id`);
  invariant(typeof raw.kind === 'string' && raw.kind.trim().length > 0, 'invalid_segment', `${where}.kind must be a non-empty string`);
  const kind = raw.kind.trim().toLowerCase();

  let text = null;
  let hasText = false;
  if (raw.text !== undefined && raw.text !== null) {
    invariant(typeof raw.text === 'string', 'invalid_segment', `${where}.text must be a string`);
    text = raw.text;
    hasText = true;
  }

  let tokenEstimate = null;
  let estimateSource = 'unknown';
  const rawEstimate = raw.tokenEstimate !== undefined ? raw.tokenEstimate : raw.tokens;
  if (rawEstimate !== undefined && rawEstimate !== null) {
    invariant(typeof rawEstimate === 'number' && Number.isFinite(rawEstimate) && rawEstimate >= 0, 'invalid_segment', `${where}.tokenEstimate must be a finite number >= 0`);
    tokenEstimate = rawEstimate;
    estimateSource = 'caller_tokenEstimate';
  } else if (hasText) {
    const codePoints = Array.from(text).length;
    tokenEstimate = codePoints === 0 ? 0 : Math.max(1, Math.ceil(codePoints / 4));
    estimateSource = 'text_heuristic';
  }

  const lineRange = normalizeLineRange(raw);
  const path = typeof raw.path === 'string' && raw.path.trim().length > 0 ? raw.path.trim() : null;
  const messageId = typeof raw.messageId === 'string' && raw.messageId.trim().length > 0 ? raw.messageId.trim() : null;
  let sourceRef = null;
  if (typeof raw.sourceRef === 'string' && raw.sourceRef.trim().length > 0) sourceRef = raw.sourceRef.trim();
  if (sourceRef === null) {
    if (path !== null) sourceRef = lineRange === null ? path : `${path}#L${lineRange.startLine}-${lineRange.endLine}`;
    else if (messageId !== null) sourceRef = `message:${messageId}`;
    else if (lineRange !== null) sourceRef = `lines:${lineRange.startLine}-${lineRange.endLine}`;
  }
  invariant(sourceRef !== null, 'invalid_segment', `${where} needs a source anchor: sourceRef, path, lineRange or messageId`);

  let scope = null;
  const rawScope = raw.scopeKind ?? raw.scopeType ?? raw.scope;
  if (rawScope !== undefined && rawScope !== null) {
    invariant(rawScope === 'project' || rawScope === 'workspace', 'invalid_segment', `${where}.scope must be 'project' or 'workspace'`);
    scope = rawScope;
  }
  let projectId = null;
  if (raw.projectId !== undefined && raw.projectId !== null) projectId = requireId(raw.projectId, 'invalid_segment', `${where}.projectId`);
  let workspaceId = null;
  if (raw.workspaceId !== undefined && raw.workspaceId !== null) workspaceId = requireId(raw.workspaceId, 'invalid_segment', `${where}.workspaceId`);
  if (scope === null) scope = projectId !== null ? 'project' : (workspaceId !== null ? 'workspace' : 'project');

  let trust = 'unknown';
  const rawTrust = raw.trust ?? raw.trustLevel;
  if (rawTrust !== undefined && rawTrust !== null) {
    invariant(typeof rawTrust === 'string' && rawTrust.trim().length > 0, 'invalid_segment', `${where}.trust must be a non-empty string`);
    trust = rawTrust.trim().toLowerCase();
  }

  const exact = normalizeBooleanField(raw, 'exact');
  const critical = normalizeBooleanField(raw, 'critical');
  const criticalFlags = normalizeCriticalFlags(raw.criticalFlags);
  const blockerResolutionKnown = (raw.resolved !== undefined && raw.resolved !== null)
    || (raw.status !== undefined && raw.status !== null);
  let resolved = false;
  if (raw.resolved !== undefined && raw.resolved !== null) {
    invariant(typeof raw.resolved === 'boolean', 'invalid_segment', `${where}.resolved must be a boolean when present`);
    resolved = raw.resolved;
  }
  if (raw.status !== undefined && raw.status !== null) {
    invariant(typeof raw.status === 'string', 'invalid_segment', `${where}.status must be a string when present`);
    if (RESOLVED_BLOCKER_STATUSES.has(raw.status.trim().toLowerCase())) resolved = true;
  }

  const versionInput = raw.version !== undefined ? raw.version : undefined;
  const version = normalizeVersionValue(versionInput, 'invalid_segment', `${where}.version`);
  const commitRaw = raw.commitSha !== undefined ? raw.commitSha : raw.commit;
  const commitSha = normalizeVersionValue(commitRaw, 'invalid_segment', `${where}.commitSha`);

  let timestampMs = null;
  let timestampIso = null;
  if (raw.timestamp !== undefined && raw.timestamp !== null) timestampMs = parseTimeMs(raw.timestamp, 'invalid_segment', `${where}.timestamp`);
  else if (raw.updatedAt !== undefined && raw.updatedAt !== null) timestampMs = parseTimeMs(raw.updatedAt, 'invalid_segment', `${where}.updatedAt`);
  else if (raw.createdAt !== undefined && raw.createdAt !== null) timestampMs = parseTimeMs(raw.createdAt, 'invalid_segment', `${where}.createdAt`);
  if (timestampMs !== null) timestampIso = formatIso(timestampMs);

  const providedHashRaw = raw.contentHash !== undefined ? raw.contentHash : raw.hash;
  const providedHash = providedHashRaw === undefined || providedHashRaw === null
    ? null
    : normalizeHashString(providedHashRaw, 'invalid_segment', `${where}.contentHash`);
  const rawTextHash = hasText ? sha256Hex(text) : null;
  const normalizedHash = hasText ? contextTextHash(text) : null;
  if (providedHash !== null && hasText && providedHash !== rawTextHash && providedHash !== normalizedHash) {
    fail('invalid_segment', `${where}.contentHash does not match the supplied text`);
  }
  const contentHash = normalizedHash ?? providedHash;
  const wordInfo = hasText ? tokenInfoFor(text) : null;

  return {
    id,
    kind,
    text,
    hasText,
    tokenEstimate,
    estimateSource,
    sourceRef,
    path,
    lineRange,
    messageId,
    scope,
    projectId,
    workspaceId,
    trust,
    exact,
    critical,
    criticalFlags,
    resolved,
    blockerResolutionKnown,
    version,
    commitSha,
    timestampMs,
    timestampIso,
    providedHash,
    rawTextHash,
    normalizedHash,
    contentHash,
    wordInfo,
    wordCount: wordInfo === null ? 0 : wordInfo.list.length,
    normalizedLength: hasText ? normalizeContextText(text).length : 0,
    isolationKey: deriveIsolationKey(scope, projectId, workspaceId, id),
    protected: false,
    protectionReasons: [],
    relevanceScore: 0,
  };
}

function protectionReasonsFor(segment, policy) {
  const reasons = [];
  if (segment.exact) reasons.push('exact');
  if (segment.critical) reasons.push('critical');
  for (const flag of segment.criticalFlags) reasons.push(`critical_flag:${flag}`);
  if (segment.kind === 'blocker') {
    if (!segment.resolved && (segment.blockerResolutionKnown || policy.protection.treatUnknownBlockerAsUnresolved)) {
      reasons.push('unresolved_blocker');
    }
  }
  if (policy.protection.protectedKinds.includes(segment.kind)) reasons.push(`protected_kind:${segment.kind}`);
  if (policy.protection.protectUnknownKinds && !KNOWN_KINDS.includes(segment.kind)) reasons.push(`unknown_kind:${segment.kind}`);
  return sortedUniqueStrings(reasons);
}

function taskScopeDecision(segment, task) {
  const hasTaskFilter = task.projectId !== null || task.workspaceId !== null || task.scope !== null;
  if (!hasTaskFilter) return { inScope: true, reasonCode: null };

  if (task.scope === 'workspace') {
    if (segment.scope !== 'workspace') return { inScope: false, reasonCode: 'scope_kind_mismatch' };
    if (task.workspaceId !== null && segment.workspaceId !== task.workspaceId) return { inScope: false, reasonCode: 'workspace_scope_mismatch' };
    if (task.projectId !== null && segment.projectId !== null && segment.projectId !== task.projectId) return { inScope: false, reasonCode: 'project_scope_mismatch' };
    return { inScope: true, reasonCode: null };
  }
  if (task.scope === 'project') {
    if (segment.scope !== 'project') return { inScope: false, reasonCode: 'scope_kind_mismatch' };
    if (task.projectId !== null && segment.projectId !== task.projectId) return { inScope: false, reasonCode: 'project_scope_mismatch' };
    if (task.workspaceId !== null && segment.workspaceId !== task.workspaceId) return { inScope: false, reasonCode: 'workspace_scope_mismatch' };
    return { inScope: true, reasonCode: null };
  }
  if (task.projectId !== null) {
    if (segment.scope === 'project') {
      return segment.projectId === task.projectId
        ? { inScope: true, reasonCode: null }
        : { inScope: false, reasonCode: 'project_scope_mismatch' };
    }
    // workspace-level content is only included when the task names its workspace.
    if (task.workspaceId !== null && segment.workspaceId === task.workspaceId) return { inScope: true, reasonCode: null };
    return { inScope: false, reasonCode: task.workspaceId === null ? 'workspace_scope_not_authorized' : 'workspace_scope_mismatch' };
  }
  if (task.workspaceId !== null) {
    if (segment.workspaceId === task.workspaceId) return { inScope: true, reasonCode: null };
    return { inScope: false, reasonCode: segment.workspaceId === null ? 'workspace_scope_unverified' : 'workspace_scope_mismatch' };
  }
  return { inScope: true, reasonCode: null };
}

function relevanceFor(segment, task) {
  if (task.tags.length === 0 && task.queryTokens.length === 0) return 0;
  const haystack = [segment.text ?? '', segment.sourceRef, segment.path ?? '', segment.kind].join(' ').toLowerCase();
  let score = 0;
  for (const tag of task.tags) if (haystack.includes(tag)) score += 2;
  if (task.queryTokens.length > 0) {
    const hayTokens = new Set(tokenizeForSimilarity(haystack));
    for (const term of task.queryTokens) if (hayTokens.has(term)) score += 1;
  }
  return score;
}

function isBefore(a, b) {
  // selection priority: protected first, then relevance desc, recency desc, id asc.
  if (a.protected !== b.protected) return a.protected;
  if (a.relevanceScore !== b.relevanceScore) return a.relevanceScore > b.relevanceScore;
  const ta = a.timestampMs === null ? -Infinity : a.timestampMs;
  const tb = b.timestampMs === null ? -Infinity : b.timestampMs;
  if (ta !== tb) return ta > tb;
  return compareStrings(a.id, b.id) < 0;
}

function comparePriority(a, b) {
  if (isBefore(a, b)) return -1;
  if (isBefore(b, a)) return 1;
  return 0;
}

/* ------------------------------------------------------------------------- */
/* Summary normalization and evaluation.                                     */
/* ------------------------------------------------------------------------- */

function normalizeCoveredHashes(raw, coveredIdsRaw) {
  const rawHashes = raw.coveredHashes !== undefined
    ? raw.coveredHashes
    : (raw.coveredSegmentHashes !== undefined ? raw.coveredSegmentHashes : raw.hashes);
  const map = new Map();
  const derived = [];
  if (rawHashes === undefined || rawHashes === null) return { map, derived };

  const put = (id, hashValue) => {
    const segmentId = requireId(id, 'invalid_summary', 'coveredHashes segment id');
    const hash = normalizeHashString(hashValue, 'invalid_summary', `coveredHashes[${segmentId}]`);
    if (map.has(segmentId) && map.get(segmentId) !== hash) {
      fail('invalid_summary', `coveredHashes has conflicting hashes for ${segmentId}`);
    }
    if (!map.has(segmentId)) derived.push(segmentId);
    map.set(segmentId, hash);
  };

  if (Array.isArray(rawHashes)) {
    const allStrings = rawHashes.every((entry) => typeof entry === 'string');
    if (allStrings) {
      invariant(Array.isArray(coveredIdsRaw) && coveredIdsRaw.length === rawHashes.length, 'invalid_summary', 'string-array coveredHashes must align with coveredSegmentIds');
      coveredIdsRaw.forEach((id, i) => put(id, rawHashes[i]));
    } else {
      for (const entry of rawHashes) {
        invariant(isRecord(entry), 'invalid_summary', 'coveredHashes entries must be { segmentId, hash } objects');
        const id = entry.segmentId ?? entry.id ?? entry.segment;
        const hash = entry.hash ?? entry.contentHash ?? entry.sha256 ?? entry.value;
        put(id, hash);
      }
    }
  } else if (isRecord(rawHashes)) {
    for (const [id, value] of Object.entries(rawHashes)) {
      if (typeof value === 'string') put(id, value);
      else if (isRecord(value)) put(id, value.hash ?? value.contentHash ?? value.sha256);
      else fail('invalid_summary', 'coveredHashes map values must be sha256 strings');
    }
  } else {
    fail('invalid_summary', 'coveredHashes must be an object map, an array of entries, or an aligned string array');
  }
  return { map, derived };
}

function normalizeSummary(raw, index) {
  const where = `summaries[${index}]`;
  invariant(isRecord(raw), 'invalid_summary', `${where} must be a plain object`);
  const id = requireId(raw.id, 'invalid_summary', `${where}.id`);

  let coveredRaw = [];
  const idSource = raw.coveredSegmentIds !== undefined ? raw.coveredSegmentIds : (raw.coveredIds !== undefined ? raw.coveredIds : raw.covers);
  if (idSource !== undefined && idSource !== null) {
    invariant(Array.isArray(idSource), 'invalid_summary', `${where}.coveredSegmentIds must be an array`);
    coveredRaw = idSource.map((value) => requireId(value, 'invalid_summary', `${where}.coveredSegmentIds[]`));
  }
  const coveredIdSet = new Set(coveredRaw);
  invariant(coveredIdSet.size === coveredRaw.length, 'invalid_summary', `${where}.coveredSegmentIds contains duplicate ids`);

  const { map: coveredHashMap, derived } = normalizeCoveredHashes(raw, coveredRaw);
  const coveredIds = sortedUniqueStrings([...coveredRaw, ...derived]);

  const version = normalizeVersionValue(raw.version, 'invalid_summary', `${where}.version`);
  const commitSha = normalizeVersionValue(raw.commitSha !== undefined ? raw.commitSha : raw.commit, 'invalid_summary', `${where}.commitSha`);

  let generatedAtMs = null;
  let generatedAt = null;
  if (raw.generatedAt !== undefined && raw.generatedAt !== null) {
    generatedAtMs = parseTimeMs(raw.generatedAt, 'invalid_summary', `${where}.generatedAt`);
    generatedAt = formatIso(generatedAtMs);
  }

  let tokenProvenance = 'unknown';
  const provenanceRaw = raw.provenance !== undefined ? raw.provenance : (raw.tokenProvenance !== undefined ? raw.tokenProvenance : raw.tokenCountProvenance);
  if (provenanceRaw !== undefined && provenanceRaw !== null) {
    invariant(typeof provenanceRaw === 'string', 'invalid_summary', `${where}.provenance must be 'estimated' | 'measured' | 'unknown'`);
    const normalized = provenanceRaw.trim().toLowerCase();
    invariant(['estimated', 'measured', 'unknown'].includes(normalized), 'invalid_summary', `${where}.provenance must be 'estimated' | 'measured' | 'unknown'`);
    tokenProvenance = normalized;
  }

  let tokenCount = null;
  const rawTokenCount = raw.tokenCount !== undefined ? raw.tokenCount : (raw.tokens !== undefined ? raw.tokens : raw.tokenEstimate);
  if (rawTokenCount !== undefined && rawTokenCount !== null) {
    invariant(typeof rawTokenCount === 'number' && Number.isFinite(rawTokenCount) && rawTokenCount >= 0, 'invalid_summary', `${where}.tokenCount must be a finite number >= 0`);
    tokenCount = rawTokenCount;
  }

  let model = null;
  const rawModel = raw.model !== undefined ? raw.model : raw.modelId;
  if (rawModel !== undefined && rawModel !== null) {
    invariant(typeof rawModel === 'string' && rawModel.trim().length > 0, 'invalid_summary', `${where}.model must be a non-empty string or null`);
    model = rawModel.trim();
  }

  let scope = null;
  if (raw.scope !== undefined && raw.scope !== null) {
    invariant(raw.scope === 'project' || raw.scope === 'workspace', 'invalid_summary', `${where}.scope must be 'project' or 'workspace'`);
    scope = raw.scope;
  }
  let projectId = null;
  if (raw.projectId !== undefined && raw.projectId !== null) projectId = requireId(raw.projectId, 'invalid_summary', `${where}.projectId`);
  let workspaceId = null;
  if (raw.workspaceId !== undefined && raw.workspaceId !== null) workspaceId = requireId(raw.workspaceId, 'invalid_summary', `${where}.workspaceId`);

  let text = null;
  const rawText = raw.text !== undefined ? raw.text : (raw.summary !== undefined ? raw.summary : raw.summaryText);
  if (rawText !== undefined && rawText !== null) {
    invariant(typeof rawText === 'string', 'invalid_summary', `${where}.text must be a string when present`);
    text = rawText;
  }

  return {
    id,
    coveredIds,
    coveredHashes: coveredHashMap,
    version,
    commitSha,
    generatedAtMs,
    generatedAt,
    tokenProvenance,
    tokenCount,
    model,
    scope,
    projectId,
    workspaceId,
    text,
  };
}

function orderedReasons(reasonSet) {
  const ordered = [];
  for (const reason of SUMMARY_REASON_ORDER) if (reasonSet.has(reason)) ordered.push(reason);
  for (const reason of [...reasonSet].sort(compareStrings)) if (!ordered.includes(reason)) ordered.push(reason);
  return ordered;
}

function summaryBaseRecord(summary) {
  return {
    summaryId: summary.id,
    id: summary.id,
    version: summary.version,
    commitSha: summary.commitSha,
    generatedAt: summary.generatedAt,
    tokenCount: summary.tokenCount,
    tokenProvenance: summary.tokenProvenance,
    model: summary.model,
    coveredSegmentIds: [...summary.coveredIds],
  };
}

function evaluateSummaries({ summaries, inScopeById, outOfScopeById, keptIds, protectedIds, task, policy, nowMs }) {
  const staleSummaries = [];
  const ineligibleSummaries = [];
  const eligible = [];

  for (const summary of summaries) {
    const reasons = new Set();
    const details = { mismatches: [], missingCoveredIds: [], coveredSourceRefs: [] };
    const covered = [];
    const isolationKeys = new Set();
    const bound = summary.version !== null || summary.commitSha !== null;
    const summaryBindings = [summary.version, summary.commitSha].filter((value) => value !== null);

    for (const id of summary.coveredIds) {
      const segment = inScopeById.get(id);
      if (segment === undefined) {
        if (outOfScopeById.has(id)) {
          reasons.add('covers_out_of_scope_segment');
          details.missingCoveredIds.push({ segmentId: id, reasonCode: 'out_of_scope' });
        } else {
          reasons.add('covered_segment_missing');
          details.missingCoveredIds.push({ segmentId: id, reasonCode: 'not_found' });
        }
        continue;
      }
      covered.push(segment);
      details.coveredSourceRefs.push(segment.sourceRef);
      isolationKeys.add(segment.isolationKey);
      if (protectedIds.has(id)) reasons.add('covers_protected_segment');
      else if (!keptIds.has(id)) reasons.add('covers_dropped_duplicate');

      if (bound) {
        const segmentBindings = [segment.version, segment.commitSha].filter((value) => value !== null);
        if (segmentBindings.length === 0) {
          reasons.add('segment_version_missing');
        } else {
          for (const value of summaryBindings) {
            if (!segmentBindings.includes(value)) {
              reasons.add('version_mismatch');
              details.mismatches.push({ segmentId: id, field: 'version', summaryValue: value, currentValues: segmentBindings });
            }
          }
        }
      }

      const coveredHash = summary.coveredHashes.get(id);
      if (coveredHash !== undefined) {
        const accepted = new Set([segment.contentHash, segment.normalizedHash, segment.rawTextHash, segment.providedHash].filter((h) => h !== null));
        if (!accepted.has(coveredHash)) {
          reasons.add('hash_mismatch');
          details.mismatches.push({ segmentId: id, field: 'hash', summaryValue: coveredHash, currentValues: [...accepted].sort(compareStrings) });
        }
      } else if (policy.summaries.requireCoveredHashes) {
        reasons.add('covered_hash_missing');
        details.mismatches.push({ segmentId: id, field: 'hash', summaryValue: null, currentValues: segment.contentHash === null ? [] : [segment.contentHash] });
      }

      if (summary.scope !== null && segment.scope !== summary.scope) reasons.add('summary_scope_mismatch');
      if (summary.projectId !== null && segment.projectId !== summary.projectId) reasons.add('summary_scope_mismatch');
      if (summary.workspaceId !== null && segment.workspaceId !== summary.workspaceId) reasons.add('summary_scope_mismatch');
    }

    if (!bound) reasons.add('summary_version_missing');
    if (task.commitSha !== null && !summaryBindings.includes(task.commitSha)) reasons.add('current_commit_mismatch');
    if (summary.coveredIds.length === 0) reasons.add('no_covered_segments');
    if (isolationKeys.size > 1) reasons.add('cross_scope_coverage');
    if (policy.summaries.requireProvenance && summary.tokenProvenance === 'unknown') reasons.add('provenance_unknown');
    if (summary.tokenCount === null) reasons.add('summary_token_count_missing');
    if (!policy.compression.allowLossySummaries) reasons.add('lossy_compression_disabled');

    if (policy.retention.maxSummaryAgeMs !== null) {
      if (summary.generatedAtMs === null) reasons.add('summary_generated_at_missing');
      else if (nowMs - summary.generatedAtMs > policy.retention.maxSummaryAgeMs) reasons.add('summary_expired');
    }

    let sourceTokens = null;
    let savingsTokens = null;
    let savingsRatio = null;
    const coveredAll = summary.coveredIds.length > 0 && covered.length === summary.coveredIds.length;
    if (coveredAll) {
      if (covered.some((segment) => segment.tokenEstimate === null)) {
        reasons.add('covered_estimate_unknown');
      } else {
        sourceTokens = covered.reduce((total, segment) => total + segment.tokenEstimate, 0);
        if (summary.tokenCount !== null) {
          savingsTokens = sourceTokens - summary.tokenCount;
          savingsRatio = sourceTokens > 0 ? savingsTokens / sourceTokens : (summary.tokenCount === 0 ? 1 : 0);
          if (summary.tokenCount > 0 && summary.tokenCount >= sourceTokens) reasons.add('insufficient_savings');
          if (savingsTokens <= 0 || savingsRatio < policy.compression.minSavingsRatio) reasons.add('insufficient_savings');
          if (sourceTokens === 0 && summary.tokenCount === 0) reasons.add('insufficient_savings');
        }
      }
    }

    const ordered = orderedReasons(reasons);
    const staleReasons = ordered.filter((reason) => STALE_SUMMARY_REASONS.has(reason));

    if (staleReasons.length > 0) {
      staleSummaries.push({
        ...summaryBaseRecord(summary),
        reasonCode: staleReasons[0],
        reasons: ordered,
        coveredSourceRefs: details.coveredSourceRefs,
        mismatches: details.mismatches,
        missingCoveredIds: details.missingCoveredIds,
      });
      continue;
    }
    if (ordered.length > 0) {
      ineligibleSummaries.push({
        ...summaryBaseRecord(summary),
        reasonCode: ordered[0],
        reasons: ordered,
        coveredSourceRefs: details.coveredSourceRefs,
        sourceTokens,
        estimatedSavingsTokens: savingsTokens,
      });
      continue;
    }

    const validCovered = covered.slice().sort((a, b) => compareStrings(a.id, b.id));
    const coverageKey = validCovered[0].isolationKey;
    const hashVerified = validCovered.every((segment) => summary.coveredHashes.has(segment.id));
    eligible.push({
      summary,
      summaryId: summary.id,
      coveredIds: validCovered.map((segment) => segment.id),
      coveredSourceRefs: validCovered.map((segment) => segment.sourceRef),
      coveredSegments: validCovered,
      isolationKey: coverageKey,
      sourceTokens,
      tokenCount: summary.tokenCount,
      savingsTokens,
      savingsRatio: round6(savingsRatio),
      relevanceScore: validCovered.reduce((max, segment) => Math.max(max, segment.relevanceScore), 0),
      tokenProvenance: summary.tokenProvenance,
      model: summary.model,
      generatedAt: summary.generatedAt,
      version: summary.version,
      commitSha: summary.commitSha,
      text: summary.text,
      hashVerified,
    });
  }

  const byId = (a, b) => compareStrings(a.summaryId ?? a.id, b.summaryId ?? b.id);
  staleSummaries.sort(byId);
  ineligibleSummaries.sort(byId);
  eligible.sort((a, b) => (
    b.savingsTokens - a.savingsTokens
    || b.savingsRatio - a.savingsRatio
    || compareStrings(a.summaryId, b.summaryId)
  ));
  return { staleSummaries, ineligibleSummaries, eligible };
}

/* ------------------------------------------------------------------------- */
/* Dedupe.                                                                   */
/* ------------------------------------------------------------------------- */

function dedupeSegments(inScope, policy) {
  const buckets = new Map();
  for (const segment of inScope) {
    const bucketKey = JSON.stringify([segment.isolationKey, segment.kind, segment.trust]);
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
    buckets.get(bucketKey).push(segment);
  }
  const bucketKeys = [...buckets.keys()].sort(compareStrings);
  const excluded = [];
  const droppedIds = new Set();

  for (const bucketKey of bucketKeys) {
    const bucket = buckets.get(bucketKey).slice().sort(comparePriority);
    const reps = [];
    const exactReps = new Map();
    for (const segment of bucket) {
      if (segment.protected) {
        reps.push(segment);
        if (segment.contentHash !== null && !exactReps.has(segment.contentHash)) exactReps.set(segment.contentHash, segment);
        continue;
      }

      if (policy.dedupe.exact && segment.contentHash !== null && exactReps.has(segment.contentHash)) {
        const rep = exactReps.get(segment.contentHash);
        droppedIds.add(segment.id);
        excluded.push({
          duplicateId: segment.id,
          duplicateOf: rep.id,
          matchType: 'exact',
          similarity: 1,
          reasonCode: 'duplicate_exact',
          sourceRef: segment.sourceRef,
          duplicateSourceRef: rep.sourceRef,
          tokensSavedEstimate: segment.tokenEstimate,
          whitespaceEquivalent: segment.hasText && rep.hasText ? segment.rawTextHash !== rep.rawTextHash : false,
          scope: segment.scope,
          projectId: segment.projectId,
          workspaceId: segment.workspaceId,
          kind: segment.kind,
          trust: segment.trust,
          isolationKey: segment.isolationKey,
          contentHash: segment.contentHash,
          canonicalVersion: rep.version,
          canonicalCommitSha: rep.commitSha,
        });
        continue;
      }

      if (policy.dedupe.near && segment.hasText) {
        let best = null;
        let bestSimilarity = 0;
        for (const rep of reps) {
          if (!rep.hasText) continue;
          if (segment.contentHash !== null && rep.contentHash === segment.contentHash) continue; // identical handled by exact
          if (Math.min(segment.wordCount, rep.wordCount) < policy.dedupe.nearMinTokens) continue;
          if (Math.min(segment.normalizedLength, rep.normalizedLength) < policy.dedupe.nearMinChars) continue;
          const similarity = similarityFromTokenInfo(segment.wordInfo, rep.wordInfo);
          if (similarity >= policy.dedupe.nearThreshold && similarity > bestSimilarity) {
            best = rep;
            bestSimilarity = similarity;
          }
        }
        if (best !== null) {
          droppedIds.add(segment.id);
          excluded.push({
            duplicateId: segment.id,
            duplicateOf: best.id,
            matchType: 'near',
            similarity: bestSimilarity,
            reasonCode: 'duplicate_near',
            sourceRef: segment.sourceRef,
            duplicateSourceRef: best.sourceRef,
            tokensSavedEstimate: segment.tokenEstimate,
            whitespaceEquivalent: false,
            scope: segment.scope,
            projectId: segment.projectId,
            workspaceId: segment.workspaceId,
            kind: segment.kind,
            trust: segment.trust,
            isolationKey: segment.isolationKey,
            contentHash: segment.contentHash,
            canonicalVersion: best.version,
            canonicalCommitSha: best.commitSha,
          });
          continue;
        }
      }

      reps.push(segment);
      if (segment.contentHash !== null && !exactReps.has(segment.contentHash)) exactReps.set(segment.contentHash, segment);
    }
  }

  excluded.sort((a, b) => compareStrings(a.duplicateId, b.duplicateId));
  return { excluded, droppedIds };
}

/* ------------------------------------------------------------------------- */
/* Report entry builders.                                                    */
/* ------------------------------------------------------------------------- */

function segmentCore(segment) {
  return {
    id: segment.id,
    kind: segment.kind,
    scope: segment.scope,
    projectId: segment.projectId,
    workspaceId: segment.workspaceId,
    trust: segment.trust,
    sourceRef: segment.sourceRef,
    path: segment.path,
    lineRange: segment.lineRange === null ? null : { ...segment.lineRange },
    messageId: segment.messageId,
    version: segment.version,
    commitSha: segment.commitSha,
    contentHash: segment.contentHash,
    rawTextHash: segment.rawTextHash,
    timestamp: segment.timestampIso,
    relevanceScore: segment.relevanceScore,
    isolationKey: segment.isolationKey,
  };
}

function selectedSegmentRecord(segment, order) {
  return {
    order,
    planOrder: null,
    ...segmentCore(segment),
    text: segment.hasText ? segment.text : null,
    verbatim: true,
    textIncluded: segment.hasText,
    tokenEstimate: segment.tokenEstimate,
    estimateProvenance: 'estimated',
    estimateSource: segment.estimateSource,
    tokenEstimateIsHeuristic: segment.estimateSource === 'text_heuristic',
    unknownEstimate: segment.tokenEstimate === null,
    protected: segment.protected,
    protectionReasons: [...segment.protectionReasons],
    selectedReason: segment.protected ? 'protected_verbatim' : 'within_budget',
    citationId: `cite:segment:${segment.id}`,
    mapId: `source:segment:${segment.id}`,
  };
}

function citationForSegment(segment) {
  return {
    citationId: `cite:segment:${segment.id}`,
    itemType: 'segment',
    itemId: segment.id,
    sourceRef: segment.sourceRef,
    path: segment.path,
    lineRange: segment.lineRange === null ? null : { ...segment.lineRange },
    messageId: segment.messageId,
    version: segment.version,
    commitSha: segment.commitSha,
    scope: segment.scope,
    projectId: segment.projectId,
    workspaceId: segment.workspaceId,
    kind: segment.kind,
    trust: segment.trust,
    contentHash: segment.contentHash,
    rawTextHash: segment.rawTextHash,
    verbatim: true,
  };
}

function sourceMapForSegment(segment, planOrder) {
  return {
    mapId: `source:segment:${segment.id}`,
    itemType: 'segment',
    itemId: segment.id,
    order: planOrder,
    citationId: `cite:segment:${segment.id}`,
    verbatim: true,
    sourceSegmentIds: [segment.id],
    sourceRefs: [segment.sourceRef],
    originalTextHashes: [{ segmentId: segment.id, contentHash: segment.contentHash, rawTextHash: segment.rawTextHash }],
    exactOriginalRecoverable: true,
    recoveryMethod: 'verbatim_text_in_selectedSegments',
  };
}

function recoveryMapForSegment(segment, planOrder) {
  return {
    mapId: `recovery:segment:${segment.id}`,
    itemId: segment.id,
    itemType: 'segment',
    order: planOrder,
    entries: [{
      segmentId: segment.id,
      sourceRef: segment.sourceRef,
      path: segment.path,
      lineRange: segment.lineRange === null ? null : { ...segment.lineRange },
      messageId: segment.messageId,
      version: segment.version,
      commitSha: segment.commitSha,
      contentHash: segment.contentHash,
      rawTextHash: segment.rawTextHash,
      text: segment.hasText ? segment.text : null,
      textIncluded: segment.hasText,
    }],
  };
}

function selectedSummaryRecord(eligibleSummary, order) {
  const s = eligibleSummary;
  return {
    order,
    planOrder: null,
    summaryId: s.summaryId,
    coveredSegmentIds: [...s.coveredIds],
    coveredSourceRefs: [...s.coveredSourceRefs],
    version: s.version,
    commitSha: s.commitSha,
    generatedAt: s.generatedAt,
    model: s.model,
    tokenEstimate: s.tokenCount,
    estimateProvenance: 'estimated',
    tokenProvenance: s.tokenProvenance,
    hashVerified: s.hashVerified,
    sourceTokens: s.sourceTokens,
    estimatedSavingsTokens: s.savingsTokens,
    estimatedSavingsRatio: s.savingsRatio,
    text: s.text === null ? null : s.text,
    textIncluded: s.text !== null,
    citationId: `cite:summary:${s.summaryId}`,
    mapId: `source:summary:${s.summaryId}`,
  };
}

function citationForSummary(s) {
  return {
    citationId: `cite:summary:${s.summaryId}`,
    itemType: 'summary',
    itemId: s.summaryId,
    sourceRef: null,
    sourceRefs: [...s.coveredSourceRefs],
    coveredSegmentIds: [...s.coveredIds],
    version: s.version,
    commitSha: s.commitSha,
    generatedAt: s.generatedAt,
    model: s.model,
    tokenProvenance: s.tokenProvenance,
    contentHashes: s.coveredSegments.map((segment) => ({ segmentId: segment.id, contentHash: segment.contentHash })),
    verbatim: false,
  };
}

function sourceMapForSummary(s, planOrder) {
  return {
    mapId: `source:summary:${s.summaryId}`,
    itemType: 'summary',
    itemId: s.summaryId,
    order: planOrder,
    citationId: `cite:summary:${s.summaryId}`,
    verbatim: false,
    sourceSegmentIds: [...s.coveredIds],
    sourceRefs: [...s.coveredSourceRefs],
    originalTextHashes: s.coveredSegments.map((segment) => ({
      segmentId: segment.id,
      contentHash: segment.contentHash,
      rawTextHash: segment.rawTextHash,
    })),
    exactOriginalRecoverable: true,
    recoveryMethod: 'recoveryMap_originalTexts',
  };
}

function recoveryMapForSummary(s, planOrder) {
  return {
    mapId: `recovery:summary:${s.summaryId}`,
    itemId: s.summaryId,
    itemType: 'summary',
    order: planOrder,
    entries: s.coveredSegments.map((segment) => ({
      segmentId: segment.id,
      sourceRef: segment.sourceRef,
      path: segment.path,
      lineRange: segment.lineRange === null ? null : { ...segment.lineRange },
      messageId: segment.messageId,
      version: segment.version,
      commitSha: segment.commitSha,
      contentHash: segment.contentHash,
      rawTextHash: segment.rawTextHash,
      text: segment.hasText ? segment.text : null,
      textIncluded: segment.hasText,
    })),
  };
}

/* ------------------------------------------------------------------------- */
/* Planner.                                                                  */
/* ------------------------------------------------------------------------- */

export function planContextCompression(input = {}) {
  invariant(isRecord(input), 'invalid_input', 'planContextCompression expects an object');

  const nowRaw = parseTimeMs(input.now, 'invalid_now', 'now');
  invariant(nowRaw !== null, 'invalid_now', 'now is required (injected Date, ISO string or epoch ms)');
  const nowMs = nowRaw;
  const generatedAt = formatIso(nowMs);

  const policy = input.policy === undefined || input.policy === null
    ? CONTEXT_COMPRESSION_POLICY
    : resolveContextCompressionPolicy(input.policy);

  const task = normalizeTask(input.task);

  const rawSegments = input.segments === undefined || input.segments === null ? [] : input.segments;
  const rawSummaries = input.summaries === undefined || input.summaries === null ? [] : input.summaries;
  invariant(Array.isArray(rawSegments), 'invalid_input', 'segments must be an array');
  invariant(Array.isArray(rawSummaries), 'invalid_input', 'summaries must be an array');
  invariant(rawSegments.length <= policy.limits.maxSegments, 'limit_exceeded', `segments exceed policy.limits.maxSegments (${policy.limits.maxSegments})`);
  invariant(rawSummaries.length <= policy.limits.maxSummaries, 'limit_exceeded', `summaries exceed policy.limits.maxSummaries (${policy.limits.maxSummaries})`);

  const segments = rawSegments.map((raw, index) => normalizeSegment(raw, index, policy));
  const segmentIds = new Set();
  for (const segment of segments) {
    invariant(!segmentIds.has(segment.id), 'duplicate_segment_id', `duplicate segment id: ${segment.id}`);
    segmentIds.add(segment.id);
  }
  const summaries = rawSummaries.map((raw, index) => normalizeSummary(raw, index));
  const summaryIds = new Set();
  for (const summary of summaries) {
    invariant(!summaryIds.has(summary.id), 'duplicate_summary_id', `duplicate summary id: ${summary.id}`);
    summaryIds.add(summary.id);
  }

  // Scope filter ------------------------------------------------------------
  const inScope = [];
  const outOfScope = [];
  for (const segment of segments) {
    const decision = taskScopeDecision(segment, task);
    if (decision.inScope) {
      inScope.push(segment);
      segment.relevanceScore = relevanceFor(segment, task);
      segment.protectionReasons = protectionReasonsFor(segment, policy);
      segment.protected = segment.protectionReasons.length > 0;
    } else {
      outOfScope.push({
        id: segment.id,
        sourceRef: segment.sourceRef,
        reasonCode: decision.reasonCode,
        scope: segment.scope,
        projectId: segment.projectId,
        workspaceId: segment.workspaceId,
      });
    }
  }
  outOfScope.sort((a, b) => compareStrings(a.id, b.id));
  inScope.sort((a, b) => compareStrings(a.id, b.id));

  const inScopeById = new Map(inScope.map((segment) => [segment.id, segment]));
  const outOfScopeById = new Map(outOfScope.map((entry) => [entry.id, entry]));

  // Protection and dedupe ---------------------------------------------------
  const protectedSegments = inScope.filter((segment) => segment.protected).sort(comparePriority);
  const { excluded: excludedDuplicates, droppedIds } = dedupeSegments(inScope, policy);
  const kept = inScope.filter((segment) => !droppedIds.has(segment.id));
  const keptIds = new Set(kept.map((segment) => segment.id));
  const protectedIds = new Set(protectedSegments.map((segment) => segment.id));

  // Summaries ---------------------------------------------------------------
  const { staleSummaries, ineligibleSummaries, eligible } = evaluateSummaries({
    summaries,
    inScopeById,
    outOfScopeById,
    keptIds,
    protectedIds,
    task,
    policy,
    nowMs,
  });

  const limitTokens = policy.budget.maxTokens - policy.budget.reserveTokens;

  // Protected set must fit exactly; otherwise refuse the whole lossy plan. ---
  const protectedUnknown = protectedSegments.filter((segment) => segment.tokenEstimate === null);
  const protectedKnownTokens = protectedSegments.reduce((total, segment) => total + (segment.tokenEstimate ?? 0), 0);
  const refusals = [];
  if (protectedUnknown.length > 0) {
    refusals.push({
      reasonCode: 'protected_estimate_unknown',
      detail: 'A protected segment has no token estimate; the budget cannot be proven to fit it verbatim, so the plan is refused.',
      segmentIds: protectedUnknown.map((segment) => segment.id),
    });
  }
  if (protectedKnownTokens > limitTokens) {
    refusals.push({
      reasonCode: 'protected_over_budget',
      detail: `Protected segments need ${protectedKnownTokens} estimated tokens but the budget is ${limitTokens}; protected text is never compressed or dropped.`,
      protectedTokens: protectedKnownTokens,
      limitTokens,
      overByTokens: protectedKnownTokens - limitTokens,
    });
  }
  if (policy.retention.maxSelectedItems !== null && protectedSegments.length > policy.retention.maxSelectedItems) {
    refusals.push({
      reasonCode: 'protected_exceeds_item_limit',
      detail: `Protected segments alone (${protectedSegments.length}) exceed retention.maxSelectedItems (${policy.retention.maxSelectedItems}).`,
      protectedCount: protectedSegments.length,
      maxSelectedItems: policy.retention.maxSelectedItems,
    });
  }
  const status = refusals.length > 0 ? 'refused' : 'ok';
  const refusalReasonCode = refusals.length > 0 ? refusals[0].reasonCode : null;

  // Selection ---------------------------------------------------------------
  const selectedSegmentList = [];
  const selectedSummaries = [];
  const deferredSegments = [];
  const deferredSummaries = [];
  const nonProtectedKept = kept.filter((segment) => !segment.protected).sort(comparePriority);

  let remainingTokens = limitTokens - protectedKnownTokens;
  let remainingItems = policy.retention.maxSelectedItems === null
    ? Infinity
    : policy.retention.maxSelectedItems - protectedSegments.length;

  if (status === 'refused') {
    for (const segment of protectedSegments) selectedSegmentList.push(segment);
    for (const segment of nonProtectedKept) {
      const reasons = [refusalReasonCode];
      if (segment.tokenEstimate === null && !reasons.includes('unknown_token_estimate')) reasons.push('unknown_token_estimate');
      deferredSegments.push({ segment, reasonCode: refusalReasonCode, reasons });
    }
    for (const entry of eligible) {
      deferredSummaries.push({ eligible: entry, reasonCode: refusalReasonCode, reasons: [refusalReasonCode, 'plan_refused'] });
    }
  } else {
    for (const segment of protectedSegments) selectedSegmentList.push(segment);
    const coveredBySelectedSummary = new Set();
    for (const entry of eligible) {
      const overlap = entry.coveredIds.some((id) => coveredBySelectedSummary.has(id));
      if (overlap) {
        deferredSummaries.push({ eligible: entry, reasonCode: 'summary_overlaps_selected_summary', reasons: ['summary_overlaps_selected_summary'] });
        continue;
      }
      if (remainingItems <= 0) {
        deferredSummaries.push({ eligible: entry, reasonCode: 'retention_item_limit', reasons: ['retention_item_limit'] });
        continue;
      }
      if (entry.tokenCount > remainingTokens) {
        deferredSummaries.push({ eligible: entry, reasonCode: 'summary_over_budget', reasons: ['summary_over_budget'] });
        continue;
      }
      selectedSummaries.push(entry);
      for (const id of entry.coveredIds) coveredBySelectedSummary.add(id);
      remainingTokens -= entry.tokenCount;
      remainingItems -= 1;
    }
    for (const segment of nonProtectedKept) {
      if (coveredBySelectedSummary.has(segment.id)) continue;
      if (segment.tokenEstimate === null) {
        deferredSegments.push({ segment, reasonCode: 'unknown_token_estimate', reasons: ['unknown_token_estimate'] });
        continue;
      }
      if (remainingItems <= 0) {
        deferredSegments.push({ segment, reasonCode: 'retention_item_limit', reasons: ['retention_item_limit'] });
        continue;
      }
      if (segment.tokenEstimate > remainingTokens) {
        deferredSegments.push({ segment, reasonCode: 'budget_exceeded', reasons: ['budget_exceeded'] });
        continue;
      }
      selectedSegmentList.push(segment);
      remainingTokens -= segment.tokenEstimate;
      remainingItems -= 1;
    }
  }

  // Ordering: protected segments (priority order), then selected summaries
  // (savings order), then the other selected segments (priority order).
  const protectedSelected = selectedSegmentList.filter((segment) => segment.protected).sort(comparePriority);
  const nonProtectedSelected = selectedSegmentList.filter((segment) => !segment.protected).sort(comparePriority);
  const orderedSelectedSegments = [...protectedSelected, ...nonProtectedSelected];

  const selectedSegments = orderedSelectedSegments.map((segment, index) => selectedSegmentRecord(segment, index + 1));
  const selectedSegmentById = new Map(orderedSelectedSegments.map((segment, index) => [segment.id, { segment, order: index + 1 }]));
  const selectedSummaryRecords = selectedSummaries.map((entry, index) => selectedSummaryRecord(entry, index + 1));

  const planItems = [];
  let planOrder = 0;
  for (const segment of protectedSelected) {
    planOrder += 1;
    const record = selectedSegments[selectedSegmentById.get(segment.id).order - 1];
    record.planOrder = planOrder;
    planItems.push({
      order: planOrder,
      type: 'segment',
      id: segment.id,
      citationId: `cite:segment:${segment.id}`,
      mapId: `source:segment:${segment.id}`,
      tokenEstimate: segment.tokenEstimate,
      estimateProvenance: 'estimated',
      verbatim: true,
      protected: true,
    });
  }
  for (const entry of selectedSummaries) {
    planOrder += 1;
    const record = selectedSummaryRecords[selectedSummaries.indexOf(entry)];
    record.planOrder = planOrder;
    planItems.push({
      order: planOrder,
      type: 'summary',
      id: entry.summaryId,
      citationId: `cite:summary:${entry.summaryId}`,
      mapId: `source:summary:${entry.summaryId}`,
      tokenEstimate: entry.tokenCount,
      estimateProvenance: 'estimated',
      verbatim: false,
      protected: false,
      coveredSegmentIds: [...entry.coveredIds],
    });
  }
  for (const segment of nonProtectedSelected) {
    planOrder += 1;
    const record = selectedSegments[selectedSegmentById.get(segment.id).order - 1];
    record.planOrder = planOrder;
    planItems.push({
      order: planOrder,
      type: 'segment',
      id: segment.id,
      citationId: `cite:segment:${segment.id}`,
      mapId: `source:segment:${segment.id}`,
      tokenEstimate: segment.tokenEstimate,
      estimateProvenance: 'estimated',
      verbatim: true,
      protected: false,
    });
  }

  // Estimated accounting ----------------------------------------------------
  const estimatedTokensBefore = inScope.reduce((total, segment) => total + (segment.tokenEstimate ?? 0), 0);
  const selectedSegmentTokens = orderedSelectedSegments.reduce((total, segment) => total + (segment.tokenEstimate ?? 0), 0);
  const selectedSummaryTokens = selectedSummaries.reduce((total, entry) => total + entry.tokenCount, 0);
  const estimatedTokensAfter = selectedSegmentTokens + selectedSummaryTokens;
  const estimatedSavingsTokens = estimatedTokensBefore - estimatedTokensAfter;
  const estimatedSavingsRatio = estimatedTokensBefore > 0 ? round6(estimatedSavingsTokens / estimatedTokensBefore) : 0;
  const compressionRatio = estimatedTokensBefore > 0 ? round6(estimatedTokensAfter / estimatedTokensBefore) : null;

  // Citations, source map, recovery map --------------------------------------
  const citations = [];
  const sourceMap = [];
  const recoveryMap = [];
  for (const item of planItems) {
    if (item.type === 'segment') {
      const segment = inScopeById.get(item.id);
      citations.push(citationForSegment(segment));
      sourceMap.push(sourceMapForSegment(segment, item.order));
      recoveryMap.push(recoveryMapForSegment(segment, item.order));
    } else {
      const entry = selectedSummaries.find((candidate) => candidate.summaryId === item.id);
      citations.push(citationForSummary(entry));
      sourceMap.push(sourceMapForSummary(entry, item.order));
      recoveryMap.push(recoveryMapForSummary(entry, item.order));
    }
  }

  // Deferred + unresolved budget records ------------------------------------
  const deferredSegmentRecords = deferredSegments.map(({ segment, reasonCode, reasons }) => ({
    id: segment.id,
    sourceRef: segment.sourceRef,
    tokenEstimate: segment.tokenEstimate,
    estimateSource: segment.estimateSource,
    unknownEstimate: segment.tokenEstimate === null,
    relevanceScore: segment.relevanceScore,
    reasonCode,
    reasons: [...new Set(reasons)].sort(compareStrings),
  }));
  const deferredSummaryRecords = deferredSummaries.map(({ eligible: entry, reasonCode, reasons }) => ({
    summaryId: entry.summaryId,
    tokenCount: entry.tokenCount,
    coveredSegmentIds: [...entry.coveredIds],
    coveredSourceRefs: [...entry.coveredSourceRefs],
    estimatedSavingsTokens: entry.savingsTokens,
    reasonCode,
    reasons: [...new Set(reasons)].sort(compareStrings),
  }));

  const selectedSummaryRecordsOut = selectedSummaries.map((entry, index) => selectedSummaryRecords[index]);
  const unknownEstimateSegmentIds = inScope.filter((segment) => segment.tokenEstimate === null).map((segment) => segment.id).sort(compareStrings);
  const textHeuristicSegmentIds = inScope.filter((segment) => segment.estimateSource === 'text_heuristic').map((segment) => segment.id).sort(compareStrings);
  const textlessSegmentIds = inScope.filter((segment) => !segment.hasText).map((segment) => segment.id).sort(compareStrings);
  const nearDuplicateIds = excludedDuplicates.filter((entry) => entry.matchType === 'near').map((entry) => entry.duplicateId);

  const deferredSegmentTokens = deferredSegmentRecords.reduce((total, entry) => total + (entry.tokenEstimate ?? 0), 0);
  const deferredSummaryTokens = deferredSummaryRecords.reduce((total, entry) => total + entry.tokenCount, 0);
  const deferredTokens = deferredSegmentTokens + deferredSummaryTokens;
  const overByTokens = Math.max(0, estimatedTokensAfter - limitTokens);
  const unresolvedTokens = overByTokens + deferredTokens;
  const unresolvedReasonCodes = sortedUniqueStrings([
    ...refusals.map((refusal) => refusal.reasonCode),
    ...deferredSegmentRecords.map((entry) => entry.reasonCode),
    ...deferredSummaryRecords.map((entry) => entry.reasonCode),
  ]);
  const hasUnresolved = status === 'refused'
    || deferredSegmentRecords.length > 0
    || deferredSummaryRecords.length > 0
    || unknownEstimateSegmentIds.length > 0;

  const unresolvedBudget = {
    hasUnresolved,
    limitTokens,
    maxTokens: policy.budget.maxTokens,
    reserveTokens: policy.budget.reserveTokens,
    selectedTokens: estimatedTokensAfter,
    remainingTokens: limitTokens - estimatedTokensAfter,
    overByTokens,
    deferredSegmentTokens,
    deferredSummaryTokens,
    deferredTokens,
    unresolvedTokens,
    unknownEstimateSegmentIds: [...unknownEstimateSegmentIds],
    deferredSegmentIds: deferredSegmentRecords.map((entry) => entry.id).sort(compareStrings),
    deferredSummaryIds: deferredSummaryRecords.map((entry) => entry.summaryId).sort(compareStrings),
    reasonCodes: unresolvedReasonCodes,
  };

  // Model proposals (never executed) -----------------------------------------
  const localModelEligible = policy.model.allowed === true && policy.model.qualified === true;
  const validSummaryCoveredIds = new Set();
  for (const entry of eligible) for (const id of entry.coveredIds) validSummaryCoveredIds.add(id);

  const eligibleCandidateSources = kept
    .filter((segment) => !segment.protected)
    .filter((segment) => !validSummaryCoveredIds.has(segment.id))
    .filter((segment) => segment.tokenEstimate !== null)
    .filter((segment) => segment.tokenEstimate >= policy.compression.minSummarySourceTokens)
    .sort(comparePriority);

  let modelBlockedReasonCode = null;
  if (!policy.compression.allowLossySummaries) modelBlockedReasonCode = 'lossy_compression_disabled';
  else if (!policy.model.allowed) modelBlockedReasonCode = 'local_model_not_allowed';
  else if (!policy.model.qualified) modelBlockedReasonCode = 'local_model_not_qualified';

  let summaryCandidates = [];
  if (modelBlockedReasonCode === null) {
    for (const segment of eligibleCandidateSources) {
      const targetSummaryTokens = Math.max(1, Math.ceil(segment.tokenEstimate * policy.compression.modelTargetRatio));
      const estimatedSavings = segment.tokenEstimate - targetSummaryTokens;
      if (estimatedSavings <= 0) continue;
      summaryCandidates.push({
        candidateId: `summary-candidate:${segment.id}`,
        segmentId: segment.id,
        sourceRef: segment.sourceRef,
        coveredSegmentIds: [segment.id],
        estimatedSourceTokens: segment.tokenEstimate,
        targetSummaryTokens,
        estimatedSavingsTokens: estimatedSavings,
        estimateProvenance: 'estimated',
        requiresLocalModel: true,
        requiresReview: true,
        localModelId: policy.model.modelId,
        status: 'proposed_not_executed',
      });
    }
    summaryCandidates.sort((a, b) => (
      b.estimatedSavingsTokens - a.estimatedSavingsTokens
      || compareStrings(a.candidateId, b.candidateId)
    ));
    summaryCandidates = summaryCandidates.slice(0, policy.compression.maxSummaryCandidates);
  }
  const candidateSourcesBeforeCap = modelBlockedReasonCode === null ? eligibleCandidateSources.length : 0;

  const model = {
    allowed: policy.model.allowed,
    qualified: policy.model.qualified,
    modelId: policy.model.modelId,
    localModelEligible,
    localOnly: true,
    cloudAllowed: false,
    attempted: false,
    invoked: false,
    executed: false,
    invocation: null,
    candidateCount: summaryCandidates.length,
    blockedReasonCode: modelBlockedReasonCode,
    candidatePolicy: {
      minSummarySourceTokens: policy.compression.minSummarySourceTokens,
      modelTargetRatio: policy.compression.modelTargetRatio,
      maxSummaryCandidates: policy.compression.maxSummaryCandidates,
    },
    candidateSourceCountBeforeCap: candidateSourcesBeforeCap,
    note: 'Planning only. No model or cloud call is attempted. summaryCandidates are proposals for a reviewed, separately authorized local-model pass.',
  };

  // Warnings ----------------------------------------------------------------
  const warnings = [{
    code: 'secrets_not_redacted',
    message: 'This planner does not redact anything. Never compress secrets or credentials; run the existing redaction path (contextManager.redactSensitive) before planning or sending context to any model.',
  }];
  if (textHeuristicSegmentIds.length > 0) {
    warnings.push({
      code: 'text_heuristic_token_estimates',
      message: `Deterministic character heuristic token estimates were used for ${textHeuristicSegmentIds.length} segment(s); these are estimates, not provider token counts.`,
    });
  }
  if (unknownEstimateSegmentIds.length > 0) {
    warnings.push({
      code: 'unknown_token_estimates',
      message: `Token estimate is unknown for ${unknownEstimateSegmentIds.length} in-scope segment(s); they are not counted as zero and are deferred or refused.`,
    });
  }
  if (textlessSegmentIds.length > 0) {
    warnings.push({
      code: 'textless_segments',
      message: `${textlessSegmentIds.length} in-scope segment(s) have no text; text-level near-duplicate detection is unavailable for them.`,
    });
  }
  if (staleSummaries.length > 0) {
    warnings.push({
      code: 'stale_summaries_excluded',
      message: `${staleSummaries.length} summary(ies) failed version/hash/scope checks and were excluded from the plan.`,
    });
  }
  if (nearDuplicateIds.length > 0) {
    warnings.push({
      code: 'near_duplicates_require_review',
      message: `${nearDuplicateIds.length} near-duplicate segment(s) were excluded by similarity threshold and require review before use.`,
    });
  }
  if (selectedSummaries.some((entry) => !entry.hashVerified)) {
    warnings.push({
      code: 'summary_hash_unverified',
      message: 'At least one selected summary was validated by version only (covered hashes were not required by policy); review it before trust.',
    });
  }
  if (inScope.some((segment) => !KNOWN_KINDS.includes(segment.kind))) {
    warnings.push({
      code: 'unknown_segment_kinds',
      message: 'Unknown segment kinds were treated according to policy.protection.protectUnknownKinds (default: protected).',
    });
  }

  // Review reasons ----------------------------------------------------------
  const reviewReasons = new Set();
  for (const refusal of refusals) reviewReasons.add(refusal.reasonCode);
  if (nearDuplicateIds.length > 0) reviewReasons.add('near_duplicate_excluded');
  if (deferredSegmentRecords.length > 0) reviewReasons.add('deferred_segments');
  if (deferredSummaryRecords.length > 0) reviewReasons.add('deferred_summaries');
  if (unknownEstimateSegmentIds.length > 0) reviewReasons.add('unknown_token_estimates');
  if (textHeuristicSegmentIds.length > 0) reviewReasons.add('text_heuristic_token_estimates');
  if (staleSummaries.length > 0) reviewReasons.add('stale_summaries_present');
  if (selectedSummaries.length > 0) reviewReasons.add('lossy_summary_selected');
  if (selectedSummaries.some((entry) => !entry.hashVerified)) reviewReasons.add('summary_hash_unverified');
  if (summaryCandidates.length > 0) reviewReasons.add('local_model_candidates_present');
  if (orderedSelectedSegments.some((segment) => segment.trust === 'untrusted')) reviewReasons.add('untrusted_context_selected');
  if (inScope.some((segment) => !KNOWN_KINDS.includes(segment.kind))) reviewReasons.add('unknown_segment_kind');
  if (ineligibleSummaries.some((summary) => summary.reasons.includes('covers_protected_segment'))) reviewReasons.add('summary_covered_protected_segment');
  const requiresReview = reviewReasons.size > 0;

  const protectedRecords = protectedSegments.map((segment) => {
    const selectedInfo = selectedSegmentById.get(segment.id);
    return {
      id: segment.id,
      sourceRef: segment.sourceRef,
      protectionReasons: [...segment.protectionReasons],
      tokenEstimate: segment.tokenEstimate,
      estimateSource: segment.estimateSource,
      protected: true,
      verbatim: true,
      selected: selectedInfo !== undefined,
      order: selectedInfo === undefined ? null : selectedInfo.order,
      citationId: `cite:segment:${segment.id}`,
    };
  });

  const accounting = {
    provenance: 'estimated',
    actualProviderTokens: null,
    providerTokenizationUsed: false,
    deterministic: true,
    basis: 'caller_tokenEstimate_or_deterministic_character_heuristic',
    charHeuristic: 'ceil(unicodeCodePointCount(text) / 4), minimum 1 for non-empty text',
    callerTokenEstimateCount: inScope.filter((segment) => segment.estimateSource === 'caller_tokenEstimate').length,
    textHeuristicCount: textHeuristicSegmentIds.length,
    unknownEstimateCount: unknownEstimateSegmentIds.length,
    unknownEstimateSegmentIds: [...unknownEstimateSegmentIds],
    textHeuristicSegmentIds: [...textHeuristicSegmentIds],
    note: 'All token numbers are estimates derived only from caller tokenEstimate values or the deterministic text heuristic. No provider tokenizer was called; these are not actual provider token counts.',
  };

  const counts = {
    inputSegments: segments.length,
    inScopeSegments: inScope.length,
    outOfScopeSegments: outOfScope.length,
    protectedSegments: protectedSegments.length,
    excludedDuplicates: excludedDuplicates.length,
    nearDuplicatesExcluded: nearDuplicateIds.length,
    selectedSegments: selectedSegments.length,
    selectedSummaries: selectedSummaries.length,
    staleSummaries: staleSummaries.length,
    ineligibleSummaries: ineligibleSummaries.length,
    deferredSegments: deferredSegmentRecords.length,
    deferredSummaries: deferredSummaryRecords.length,
    summaryCandidates: summaryCandidates.length,
    planItems: planItems.length,
    citations: citations.length,
    sourceMap: sourceMap.length,
    recoveryMap: recoveryMap.length,
  };

  const plan = {
    schema: CONTEXT_COMPRESSION_PLAN_SCHEMA,
    schemaVersion: SCHEMA_VERSION,
    planner: 'contextCompressionPlanner',
    generatedAt,
    nowMs,
    sideEffects: false,
    status,
    task: {
      id: task.id,
      query: task.query,
      tags: [...task.tags],
      projectId: task.projectId,
      workspaceId: task.workspaceId,
      scope: task.scope,
      commitSha: task.commitSha,
    },
    policy,
    accounting,
    budget: {
      maxTokens: policy.budget.maxTokens,
      reserveTokens: policy.budget.reserveTokens,
      limitTokens,
      usedTokens: estimatedTokensAfter,
      remainingTokens: limitTokens - estimatedTokensAfter,
      withinBudget: status === 'ok',
    },
    selectedSegments,
    selectedSummaries: selectedSummaryRecordsOut,
    planItems,
    selectedSegmentIds: selectedSegments.map((record) => record.id),
    selectedSummaryIds: selectedSummaryRecordsOut.map((record) => record.summaryId),
    excludedDuplicates,
    excludedDuplicateIds: excludedDuplicates.map((entry) => entry.duplicateId),
    staleSummaries,
    staleSummaryIds: staleSummaries.map((entry) => entry.summaryId),
    ineligibleSummaries,
    deferredSummaries: deferredSummaryRecords,
    summaryCandidates,
    protectedSegments: protectedRecords,
    protectedSegmentIds: protectedRecords.map((entry) => entry.id),
    deferredSegments: deferredSegmentRecords,
    outOfScopeSegments: outOfScope,
    unresolvedBudget,
    estimatedTokensBefore,
    estimatedTokensAfter,
    estimatedSavingsTokens,
    estimatedSavingsRatio,
    compressionRatio,
    compressionRatioProvenance: 'estimated',
    citations,
    sourceMap,
    recoveryMap,
    requiresReview,
    reviewReasons: [...reviewReasons].sort(compareStrings),
    refusals,
    warnings: warnings.slice().sort((a, b) => compareStrings(a.code, b.code)),
    model,
    counts,
  };

  return deepFreeze(plan);
}

export default planContextCompression;
