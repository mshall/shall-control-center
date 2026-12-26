#!/usr/bin/env node
// w890 / Round 252 — P0 WAVE A G2: bounded repeated strict qualification sampling
// for gpt-oss:20b on Device A (localhost Ollama only).
//
// Task: P0 WAVE A G2 — supply >= 16 valid strict observations per G1 task class for
// gpt-oss:20b from real repeated guarded runs, without enabling routing.
// Tree: tree-5b69afa374319480. Worker: w890-local-qualification-r252.
//
// What this harness does (new file; imports the w870 harness/oracles unchanged)
// ---------------------------------------------------------------------------
//   * Imports the unchanged w870 suite (`scripts/local/qualify-local-models-r249.mjs`,
//     which imports the unchanged w795 suite/oracles): same 11 tasks, same prompts, same
//     deterministic oracles, same sandbox, same gold/bad self-test.
//   * Maps every w870 task to the W876 G1 / quality-ledger closed task-class vocabulary:
//       repo-understanding  -> repo_summary
//       documentation       -> docs_prep
//       independent-review  -> review_prep
//       code-generation / refactoring / debugging / test-generation -> codegen
//       structured-json / context-compression / ar-mixed-extraction -> structured_extraction
//       tool-calling        -> tool_driving
//     (see RESULT_SUITE; the first four are the W876 classifyRun modes ask/plan/review/coding).
//   * Builds a deterministic sample plan: 16 samples per task class (default), class-major,
//     round-robin across the class's mapped tasks, sample ids deterministic, per-sample seed
//     = baseSeed + global sample index (temperature 0, as in w870; seed recorded per sample).
//   * Reuses w870's model profile, preflight guard (`evaluatePreflight`) and mid-run floor
//     (`evaluateMidRunFloor`) unchanged, plus its live snapshot collector. gpt-oss:20b only:
//     preflight available >= 22.85 GiB, load/core <= 0.75, CPU idle >= 20%, memory pressure
//     free >= 30%, swap fraction <= 0.95, /api/ps empty, digest pinned, no thermal warning;
//     between samples available >= 18.85 GiB, load/core <= 1.0, pressure free >= 20%, swap
//     growth <= 512 MiB, /api/ps empty. Guard failure stops remaining samples honestly; no
//     retries, no lowered thresholds, no other model is ever loaded or unloaded.
//   * One request at a time, streaming, num_ctx=4096, temperature 0, think="low" (gpt-oss),
//     keep_alive=0, per-task max token caps/timeouts from the w870 suite/profile, bounded
//     total wall budget (default 30 min). Every executed attempt is one strict observation:
//     verdict "pass" (all deterministic checks passed) -> passed=true; partial/fail/timeout/
//     error -> passed=false. Not-run (guard/budget) samples are NOT observations.
//   * Records exact raw outputs (content + thinking), checks, latency, tokens, done_reason,
//     sampled peak RSS / min available memory / pressure / swap growth, unload verification.
//   * Emits candidate observations (schema shall.localAIQualityObservationCandidate.v1) and a
//     pure in-memory `evaluateLocalModelQuality` simulation over the default ledger policy
//     (minSamples 16, minPassRate 0.90, 7d max age, 24h TTL, strict only). NO trusted
//     evidence file is written; nothing is auto-enabled.
//
// Exit codes: 0 completed (oracle passes/fails may vary), 3 resource guard blocked (no
// inference), 4 partial execution, 2 usage, 1 harness/preflight error or self-test failure.
//
// Usage:
//   node scripts/local/qualify-local-models-r252.mjs --self-test
//   node scripts/local/qualify-local-models-r252.mjs --plan --model=gpt-oss:20b
//   node scripts/local/qualify-local-models-r252.mjs --model=gpt-oss:20b
//   node scripts/local/qualify-local-models-r252.mjs --model=gpt-oss:20b --classes=codegen --samples-per-class=2 --budget-ms=300000
//
// Dependency-free; Node >= 24 (sandbox flags come from the imported w795 harness).

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  SUITE,
  SYSTEM_PROMPT,
  MODEL_PROFILES,
  profileFor,
  slugFor,
  evaluatePreflight,
  evaluateMidRunFloor,
  collectSnapshot,
  runHarnessSelfTest,
  W795_TASK_IDS,
  R249_EXTENSION_TASK_IDS,
  EXIT,
  DEFAULT_BASE_URL,
} from './qualify-local-models-r249.mjs';
import { listOllamaProcesses, parseVmStatText } from './qualify-local-model.mjs';
import { EXPECTED_DIGESTS } from './local-model-inventory-r249.mjs';
import {
  evaluateLocalModelQuality,
  LOCAL_MODEL_QUALITY_LEDGER_POLICY,
  LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS,
} from '../../packages/shall-product/src/localModelQualityLedger.js';

export const SCHEMA = 'shall.local-model-qualification-r252.v1';
export const SUMMARY_SCHEMA = 'shall.local-model-qualification-summary-r252.v1';
export const LEDGER_SIMULATION_SCHEMA = 'shall.localModelQualityLedgerSimulation.v1';
export const CANDIDATE_SCHEMA = 'shall.localAIQualityObservationCandidate.v1';
export const HARNESS_VERSION = 'w890-r252-repeated-strict-v1';
export const BASELINE = 'local-model-qualification-r252';
export const TASK = Object.freeze({
  id: 'P0-WAVE-A-G2-REPEATED-STRICT-QUALIFICATION-SAMPLING',
  priority: 'P0',
  tree: 'tree-5b69afa374319480',
  worker: 'w890-local-qualification-r252',
  round: 252,
});
export const MODEL_ID = 'gpt-oss:20b';
export const DEFAULT_EVIDENCE_DIR = 'reports/evidence/local-model-qualification-r252';
export const DEFAULT_SAMPLES_PER_CLASS = 16;
export const DEFAULT_BUDGET_MS = 30 * 60 * 1000;
export const DEFAULT_SEED = 795;
export const DEFAULT_NUM_CTX = 4096;
export const DEFAULT_TEMPERATURE = 0;
// Bounded settle after an unload before the mid-run floor snapshot. The thresholds are the
// unchanged w870 gpt-oss:20b thresholds; only the measurement instant is after the OS has had
// a short moment to release the unloaded model. Attempt 1 (2026-12-26T14:29:05Z) sampled the
// mid-run floor ~20 ms after `/api/ps` became empty and read 15.83 GiB available while the
// same host read 21.99 GiB available less than a second later (available memory is
// free+inactive+speculative+purgeable and macOS reclaims compressed pages asynchronously).
export const MIDRUN_SETTLE_MS = 1500;
export const DEFAULT_RUNS_SUBDIR = 'runs';
export const DEFAULT_RAW_SUBDIR = 'raw';
export const DEFAULT_SAMPLES_SUBDIR = 'samples';
export const DEFAULT_LOGS_SUBDIR = 'logs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const TARGET_REPO_FILE = 'packages/shall-render/src/escape.js';
const TOOL_READ_FILE_CONTENT = readFileSync(path.join(REPO_ROOT, TARGET_REPO_FILE), 'utf8').trimEnd();
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

export { EXIT, DEFAULT_BASE_URL };

// ---------------------------------------------------------------------------
// Candidate model metadata — real values only (digest/pins/inventory/show/manifest)
// ---------------------------------------------------------------------------
// digest          : EXPECTED_DIGESTS pin (local-model-inventory-r249.mjs) == live /api/tags
// sizeBytes       : /api/tags `size` (13,793,441,566 B = 12.846 GiB)
// weightsBytes    : installed ollama manifest layer application/vnd.ollama.image.model
//                   (registry.ollama.ai/library/gpt-oss/20b -> sha256:8ecb5d4a…, 13,793,422,816 B)
// parameterCount  : /api/show model_info general.parameter_count = 20,914,757,184
// contextLength   : /api/show model_info gpt-oss.context_length = 131,072 (metadata max)
// contextTokensPerSlot : num_ctx actually exercised by this harness = 4096
// measuredParallelism  : this harness is strictly sequential (maxConcurrent 1, tested [1])
export const MODEL_METADATA = Object.freeze({
  'gpt-oss:20b': Object.freeze({
    id: 'gpt-oss:20b',
    digest: EXPECTED_DIGESTS['gpt-oss:20b'],
    weightsBytes: 13793422816,
    weightsBytesSource: 'installed ollama manifest registry.ollama.ai/library/gpt-oss/20b layer application/vnd.ollama.image.model size (13,793,422,816 B)',
    sizeBytes: 13793441566,
    sizeBytesSource: '/api/tags size (13,793,441,566 B = 12.846 GiB)',
    parameterCount: 20914757184,
    parameterSize: '20.9B',
    quantization: 'MXFP4',
    family: 'gpt-oss',
    architecture: 'gpt-oss',
    contextLengthMetadata: 131072,
    contextTokensPerSlot: 4096,
    capabilities: Object.freeze(['completion', 'tools', 'thinking']),
    thinking: Object.freeze({ values: Object.freeze(['low', 'medium', 'high']), default: 'medium', exercised: 'low' }),
    measuredParallelism: Object.freeze({
      maxConcurrent: 1,
      testedLevels: Object.freeze([1]),
      deviceId: 'device-a',
      modelId: 'gpt-oss:20b',
      contextTokensPerSlot: 4096,
    }),
  }),
});

export function modelMetadataFor(modelId) {
  const meta = MODEL_METADATA[modelId];
  if (!meta) throw new Error(`r252 is scoped to ${Object.keys(MODEL_METADATA).join(', ')}; unsupported model: ${modelId}`);
  return meta;
}

// ---------------------------------------------------------------------------
// W876 G1 task-class contract + RESULT suite mapping
// ---------------------------------------------------------------------------
// W876 `classifyRun` maps persisted run modes to task classes:
//   ask -> repo_summary; plan -> docs_prep; review -> review_prep;
//   execute/autonomous local coding -> codegen.
// The trusted-quality / ledger closed vocabulary also contains structured_extraction
// and tool_driving. Every w870 task is mapped to exactly one closed-vocabulary class
// below; the first four classes are the direct G1 classifyRun modes, the last two are
// the remaining closed-vocabulary classes covered by the same w870 oracles.
export const G1_TASK_CLASS_CONTRACT = Object.freeze({
  source: 'docs/implementation/workstreams/w876-g1-local-ai-app-injection.md §3.2 + §3.3 (closed vocabulary)',
  modeToTaskClass: Object.freeze({
    ask: 'repo_summary',
    plan: 'docs_prep',
    review: 'review_prep',
    'execute/autonomous local coding': 'codegen',
  }),
  closedTaskClassVocabulary: Object.freeze([
    'repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving',
  ]),
  riskTiers: LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS,
});

export const RESULT_SUITE = Object.freeze([
  Object.freeze({
    taskClass: 'repo_summary',
    riskTier: 'low',
    g1ClassifyRunMode: 'ask',
    inG1ClassifyRunModes: true,
    tasks: Object.freeze(['repo-understanding']),
    rationale: 'Read-only repository module understanding -> strict JSON summary of one real repo module (packages/shall-render/src/escape.js).',
  }),
  Object.freeze({
    taskClass: 'docs_prep',
    riskTier: 'low',
    g1ClassifyRunMode: 'plan',
    inG1ClassifyRunModes: true,
    tasks: Object.freeze(['documentation']),
    rationale: 'Advisory API-reference documentation under a word cap; maps to the plan/docs_prep advisory text mode.',
  }),
  Object.freeze({
    taskClass: 'review_prep',
    riskTier: 'standard',
    g1ClassifyRunMode: 'review',
    inG1ClassifyRunModes: true,
    tasks: Object.freeze(['independent-review']),
    rationale: 'Independent code review of two seeded defects plus a clean control; maps to review/review_prep (not a deterministic lifecycle review).',
  }),
  Object.freeze({
    taskClass: 'codegen',
    riskTier: 'high',
    g1ClassifyRunMode: 'execute/autonomous local coding',
    inG1ClassifyRunModes: true,
    tasks: Object.freeze(['code-generation', 'refactoring', 'debugging', 'test-generation']),
    rationale: 'Coding output executed in the throw-away Node permission-model sandbox: new function, behaviour-preserving refactor, bug fix, mutation-killing node:test file.',
  }),
  Object.freeze({
    taskClass: 'structured_extraction',
    riskTier: 'standard',
    g1ClassifyRunMode: null,
    inG1ClassifyRunModes: false,
    tasks: Object.freeze(['structured-json', 'context-compression', 'ar-mixed-extraction']),
    rationale: 'Exact-key/exact-value structured extraction from a synthetic changelog, an incident note with exact figures/IDs, and a mixed Arabic/English bug report (r249 extension).',
  }),
  Object.freeze({
    taskClass: 'tool_driving',
    riskTier: 'high',
    g1ClassifyRunMode: null,
    inG1ClassifyRunModes: false,
    tasks: Object.freeze(['tool-calling']),
    rationale: 'Structured tool call with exact arguments, then a follow-up answer grounded in the synthetic tool result (two-tool registry over a real repo file).',
  }),
]);

export const TASK_CLASS_BY_TASK = Object.freeze(Object.fromEntries(
  RESULT_SUITE.flatMap((cls) => cls.tasks.map((taskId) => [taskId, cls.taskClass])),
));

export function taskById(taskId) {
  return SUITE.find((t) => t.id === taskId) ?? null;
}

export function validateResultSuite() {
  const errors = [];
  const suiteIds = SUITE.map((t) => t.id);
  const mapped = [];
  for (const cls of RESULT_SUITE) {
    if (!G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary.includes(cls.taskClass)) {
      errors.push(`class ${cls.taskClass} is not in the closed vocabulary`);
    }
    if (LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[cls.taskClass] !== cls.riskTier) {
      errors.push(`class ${cls.taskClass} riskTier ${cls.riskTier} != ledger risk tier ${LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[cls.taskClass]}`);
    }
    for (const taskId of cls.tasks) {
      mapped.push(taskId);
      if (!suiteIds.includes(taskId)) errors.push(`class ${cls.taskClass} maps unknown task ${taskId}`);
    }
  }
  for (const id of suiteIds) {
    const count = mapped.filter((x) => x === id).length;
    if (count !== 1) errors.push(`task ${id} mapped ${count} times (must be exactly once)`);
  }
  if (mapped.length !== suiteIds.length) errors.push(`mapped tasks ${mapped.length} != suite tasks ${suiteIds.length}`);
  return { ok: errors.length === 0, errors, mappedTasks: mapped.length, suiteTasks: suiteIds.length, classes: RESULT_SUITE.map((c) => c.taskClass) };
}

export function resultSuiteDescriptor() {
  return RESULT_SUITE.map((cls) => ({
    taskClass: cls.taskClass,
    riskTier: cls.riskTier,
    g1ClassifyRunMode: cls.g1ClassifyRunMode,
    inG1ClassifyRunModes: cls.inG1ClassifyRunModes,
    rationale: cls.rationale,
    tasks: cls.tasks.map((taskId) => {
      const task = taskById(taskId);
      return {
        taskId,
        taskType: task?.type ?? null,
        checks: task?.checkNames.length ?? null,
        extension: Boolean(task?.extension),
        maxPredictTokens: task?.maxTokens ?? null,
        timeoutMs: task?.timeoutMs ?? null,
      };
    }),
  }));
}

// ---------------------------------------------------------------------------
// Deterministic sample plan
// ---------------------------------------------------------------------------
// Class-major order: the four direct G1 classifyRun classes first, then the two
// remaining closed-vocabulary classes. Inside a class, samples round-robin across
// the mapped tasks (16 samples over 4 codegen tasks -> 4 each; over 3 extraction
// tasks -> 6/5/5). sampleId = r252-<class>-<task>-<classSampleSeq>; seed = baseSeed + ordinal - 1.
export function buildSamplePlan({
  samplesPerClass = DEFAULT_SAMPLES_PER_CLASS,
  baseSeed = DEFAULT_SEED,
  classes = null,
  attemptTag = null,
} = {}) {
  if (attemptTag !== null && attemptTag !== undefined && !/^[a-z0-9]{1,12}$/.test(String(attemptTag))) {
    throw new Error('attemptTag must be 1..12 lowercase alphanumeric characters');
  }
  if (!Number.isSafeInteger(samplesPerClass) || samplesPerClass < 1 || samplesPerClass > 64) {
    throw new Error('samplesPerClass must be an integer in 1..64');
  }
  if (!Number.isSafeInteger(baseSeed) || baseSeed < 0) throw new Error('baseSeed must be a non-negative integer');
  const known = RESULT_SUITE.map((c) => c.taskClass);
  let selected = RESULT_SUITE;
  if (classes !== null && classes !== undefined) {
    if (!Array.isArray(classes) || classes.length === 0) throw new Error('classes must be a non-empty array when provided');
    const unknown = classes.filter((c) => !known.includes(c));
    if (unknown.length > 0) throw new Error(`unknown task class(es): ${unknown.join(', ')}`);
    selected = RESULT_SUITE.filter((c) => classes.includes(c.taskClass));
  }
  const plan = [];
  let idx = 0;
  for (const cls of selected) {
    for (let i = 0; i < samplesPerClass; i += 1) {
      const taskId = cls.tasks[i % cls.tasks.length];
      const task = taskById(taskId);
      if (!task) throw new Error(`mapped task missing from w870 suite: ${taskId}`);
      const seq = String(i + 1).padStart(2, '0');
      plan.push({
        sampleId: attemptTag ? `r252-${attemptTag}-${cls.taskClass}-${taskId}-${seq}` : `r252-${cls.taskClass}-${taskId}-${seq}`,
        attemptTag: attemptTag ?? null,
        ordinal: idx + 1,
        classSampleIndex: i + 1,
        attempt: 1,
        taskClass: cls.taskClass,
        riskTier: cls.riskTier,
        evidenceTier: cls.riskTier,
        taskId,
        taskType: task.type,
        checksTotal: task.checkNames.length,
        seed: baseSeed + idx,
      });
      idx += 1;
    }
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Candidate observations + pure ledger simulation
// ---------------------------------------------------------------------------
export function toCandidateObservation(record, { gitHead = null, evidenceDirRel = DEFAULT_EVIDENCE_DIR } = {}) {
  const meta = MODEL_METADATA[MODEL_ID];
  return {
    schema: CANDIDATE_SCHEMA,
    id: record.sampleId,
    sampleId: record.sampleId,
    attemptTag: record.attemptTag ?? null,
    ordinal: record.ordinal,
    taskClass: record.taskClass,
    riskTier: record.riskTier,
    evidenceTier: record.evidenceTier,
    taskId: record.taskId,
    taskType: record.taskType,
    attempt: record.attempt,
    seed: record.seed,
    strict: record.strict === true,
    passed: record.passed === true,
    verdict: record.verdict,
    checksPassed: record.checksPassed,
    checksTotal: record.checksTotal,
    checks: record.checks,
    recordedAt: record.recordedAt,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    wallMs: record.wallMs,
    doneReason: record.doneReason ?? null,
    promptTokens: record.metrics?.promptTokens ?? null,
    outputTokens: record.metrics?.outputTokens ?? null,
    tokensPerSecond: record.metrics?.tokensPerSecond ?? null,
    responseChars: record.responseChars,
    responseSha256: record.responseSha256,
    thinkingChars: record.thinkingChars ?? 0,
    thinkingSha256: record.thinkingSha256 ?? null,
    model: {
      id: meta.id,
      digest: meta.digest,
      weightsBytes: meta.weightsBytes,
      sizeBytes: meta.sizeBytes,
      parameterCount: meta.parameterCount,
      parameterSize: meta.parameterSize,
      quantization: meta.quantization,
      family: meta.family,
      contextLengthMetadata: meta.contextLengthMetadata,
      contextTokensPerSlot: meta.contextTokensPerSlot,
      capabilities: [...meta.capabilities],
      thinking: { values: [...meta.thinking.values], default: meta.thinking.default, exercised: meta.thinking.exercised },
      measuredParallelism: { ...meta.measuredParallelism, testedLevels: [...meta.measuredParallelism.testedLevels] },
    },
    modelId: meta.id,
    modelDigest: meta.digest,
    harness: {
      name: 'qualify-local-models-r252.mjs',
      version: HARNESS_VERSION,
      gitHead,
      baseline: BASELINE,
      w870HarnessImported: 'scripts/local/qualify-local-models-r249.mjs',
      w795HarnessImported: 'scripts/local/qualify-local-model.mjs',
    },
    harnessVersion: HARNESS_VERSION,
    baseline: BASELINE,
    evidenceRef: record.evidenceRef ?? `${evidenceDirRel}/${DEFAULT_SAMPLES_SUBDIR}/${record.sampleId}.json`,
    outputRef: record.responseRef ?? null,
    thinkingRef: record.thinkingRef ?? null,
    runRef: `${evidenceDirRel}/${DEFAULT_RUNS_SUBDIR}/${slugFor(MODEL_ID)}.json#${record.sampleId}`,
    evidenceDir: evidenceDirRel,
    resources: record.resources ?? null,
    notes: `strict deterministic oracle: verdict=${record.verdict}; checks ${record.checksPassed}/${record.checksTotal}; temperature 0; think=low; keep_alive=0; seed=${record.seed}`,
  };
}

// Ledger projection: ONE ledger observation per executed strict sample.
// passed/total are 1/0 and 1 (a strict sample either passes every deterministic check or it
// does not) so the ledger's `total >= minSamples` is literally the number of strict samples
// (16 per class), and passRate == strict pass fraction. Check counts stay in the candidate
// (`checksPassed`/`checksTotal`) and in the summary; they are NOT the ledger sample unit.
export function toLedgerObservation(candidate) {
  if (!candidate || typeof candidate !== 'object') throw new Error('candidate must be an object');
  const model = candidate.model && typeof candidate.model === 'object' ? candidate.model : {};
  const recordedAt = Date.parse(candidate.recordedAt);
  return {
    id: candidate.id,
    modelId: model.id ?? candidate.modelId,
    modelDigest: model.digest ?? candidate.modelDigest,
    taskClass: candidate.taskClass,
    tier: candidate.evidenceTier ?? candidate.tier,
    passed: candidate.passed === true ? 1 : 0,
    total: 1,
    strict: candidate.strict === true,
    harnessVersion: candidate.harnessVersion,
    baseline: candidate.baseline,
    recordedAt,
    source: candidate.evidenceRef,
    notes: `${candidate.taskId}: verdict=${candidate.verdict} checks=${candidate.checksPassed}/${candidate.checksTotal}`,
  };
}

export function buildLedgerObservations(candidates) {
  if (!Array.isArray(candidates)) throw new Error('candidates must be an array');
  return candidates.map(toLedgerObservation);
}

export function simulateLedger({ candidates, now = Date.now(), modelId = MODEL_ID, policy = undefined } = {}) {
  const meta = modelMetadataFor(modelId);
  const observations = buildLedgerObservations(candidates);
  const input = { now, model: { id: meta.id, digest: meta.digest }, observations };
  if (policy !== undefined) input.policy = policy;
  return evaluateLocalModelQuality(input);
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 1000) / 1000;
}
function sum(values) {
  return values.reduce((a, x) => a + x, 0);
}
function minOrNull(values) {
  return values.length ? Math.min(...values) : null;
}
function maxOrNull(values) {
  return values.length ? Math.max(...values) : null;
}

export function aggregateObservations(candidates) {
  const executed = candidates.length;
  const passed = candidates.filter((c) => c.passed === true).length;
  const wall = candidates.map((c) => c.wallMs).filter((x) => typeof x === 'number' && Number.isFinite(x));
  const outTok = candidates.map((c) => c.outputTokens).filter((x) => typeof x === 'number' && Number.isFinite(x));
  const verdicts = {};
  const doneReasons = {};
  for (const c of candidates) {
    verdicts[c.verdict] = (verdicts[c.verdict] || 0) + 1;
    const key = c.doneReason === null || c.doneReason === undefined ? 'null' : String(c.doneReason);
    doneReasons[key] = (doneReasons[key] || 0) + 1;
  }
  const res = candidates.map((c) => c.resources || {});
  return {
    observations: executed,
    passed,
    failed: executed - passed,
    passRate: executed > 0 ? Math.round((passed / executed) * 1_000_000) / 1_000_000 : null,
    checksPassed: sum(candidates.map((c) => c.checksPassed || 0)),
    checksTotal: sum(candidates.map((c) => c.checksTotal || 0)),
    verdicts,
    doneReasons,
    wallMs: {
      min: minOrNull(wall),
      mean: wall.length ? Math.round((sum(wall) / wall.length) * 1000) / 1000 : null,
      median: median(wall),
      max: maxOrNull(wall),
      total: wall.length ? Math.round(sum(wall) * 1000) / 1000 : null,
    },
    outputTokens: {
      total: outTok.length ? sum(outTok) : null,
      mean: outTok.length ? Math.round((sum(outTok) / outTok.length) * 100) / 100 : null,
    },
    resources: {
      peakOllamaRssBytes: maxOrNull(res.map((r) => r.peakOllamaRssBytes).filter((x) => typeof x === 'number')),
      peakDeltaRssBytes: maxOrNull(res.map((r) => r.deltaRssBytes).filter((x) => typeof x === 'number')),
      minAvailableMemoryGiB: minOrNull(res.map((r) => r.minAvailableMemoryGiB).filter((x) => typeof x === 'number')),
      minPressureFreePercent: minOrNull(res.map((r) => r.minPressureFreePercent).filter((x) => typeof x === 'number')),
      peakCompressorGiB: maxOrNull(res.map((r) => r.peakCompressorGiB).filter((x) => typeof x === 'number')),
      maxSwapGrowthBytes: maxOrNull(res.map((r) => r.swapGrowthBytes).filter((x) => typeof x === 'number')),
    },
  };
}

export function summarizeClasses({ plan, records, candidates, ledgerReport }) {
  const classes = [];
  for (const cls of RESULT_SUITE) {
    const planSamples = plan.filter((s) => s.taskClass === cls.taskClass);
    if (planSamples.length === 0) continue;
    const clsRecords = records.filter((r) => r.taskClass === cls.taskClass);
    const clsCandidates = candidates.filter((c) => c.taskClass === cls.taskClass);
    const agg = aggregateObservations(clsCandidates);
    const bucket = ledgerReport ? ledgerReport.classes.find((b) => b.taskClass === cls.taskClass) : null;
    const byTask = cls.tasks.map((taskId) => {
      const taskCands = clsCandidates.filter((c) => c.taskId === taskId);
      const a = aggregateObservations(taskCands);
      const task = taskById(taskId);
      return {
        taskId,
        taskType: task?.type ?? null,
        checksPerObservation: task?.checkNames.length ?? null,
        observations: a.observations,
        passed: a.passed,
        failed: a.failed,
        checksPassed: a.checksPassed,
        checksTotal: a.checksTotal,
        verdicts: a.verdicts,
      };
    });
    classes.push({
      taskClass: cls.taskClass,
      riskTier: cls.riskTier,
      g1ClassifyRunMode: cls.g1ClassifyRunMode,
      inG1ClassifyRunModes: cls.inG1ClassifyRunModes,
      mappedTasks: [...cls.tasks],
      planned: planSamples.length,
      executed: agg.observations,
      notRun: clsRecords.filter((r) => !r.executed).length,
      ...agg,
      byTask,
      ledgerSimulation: bucket
        ? {
          status: bucket.status,
          qualified: bucket.qualified === true,
          reasonCodes: [...bucket.reasonCodes],
          passed: bucket.passed,
          total: bucket.total,
          observationCount: bucket.observationCount,
          passRate: bucket.passRate,
          passRatePpm: bucket.passRatePpm,
          meetsMinPassRate: bucket.meetsMinPassRate,
          requiredSamplesMet: bucket.requiredSamplesMet,
          riskTier: bucket.riskTier,
        }
        : null,
      qualification: bucket && bucket.status === 'qualified'
        ? 'QUALIFIED_UNDER_DEFAULT_LEDGER_POLICY_SIMULATION'
        : `NOT_QUALIFIED_${(bucket?.status ?? 'insufficient_data').toUpperCase()}`,
    });
  }
  return classes;
}

export function buildR252Verdict({ status, classes, executed, planned }) {
  if (status === 'selftest_failed') {
    return {
      code: 'HARNESS_SELF_TEST_FAILED',
      text: 'The deterministic oracle/guard/ledger self-test failed; no model inference was attempted.',
      routingRecommendation: 'No routing change; fix the harness before qualifying any model.',
    };
  }
  if (status === 'resource_guard_blocked') {
    return {
      code: 'NOT_RUN_RESOURCE_GUARD',
      text: `No ${MODEL_ID} inference was executed because the w870 preflight resource guard blocked the run. This evidence neither qualifies nor disqualifies any task class.`,
      routingRecommendation: 'No routing change.',
    };
  }
  if (executed === 0) {
    return {
      code: 'NOT_QUALIFIED_NO_INFERENCE',
      text: 'No sample was executed (see status and resource guard); no observations exist.',
      routingRecommendation: 'No routing change.',
    };
  }
  const qualified = classes.filter((c) => c.ledgerSimulation?.qualified === true).map((c) => c.taskClass);
  const notQualified = classes.filter((c) => c.ledgerSimulation?.qualified !== true);
  const summaryText = classes
    .map((c) => `${c.taskClass}: ${c.passed}/${c.executed} strict (${(c.verdicts && c.passed === c.executed ? 'all pass' : `${c.failed} failed`)}), checks ${c.checksPassed}/${c.checksTotal}, ledger ${c.ledgerSimulation?.status ?? 'n/a'}`)
    .join('; ');
  const prefix = status === 'completed' ? 'REPEATED_STRICT_SAMPLING_COMPLETED' : 'PARTIAL_REPEATED_SAMPLING';
  return {
    code: prefix,
    text: `${executed}/${planned} planned strict samples executed for ${MODEL_ID}. ${summaryText}. Qualified under the default ledger policy simulation: ${qualified.length ? qualified.join(', ') : 'none'}.${notQualified.length ? ` Not qualified: ${notQualified.map((c) => `${c.taskClass} (${c.ledgerSimulation?.status ?? 'n/a'})`).join(', ')}.` : ''}`,
    routingRecommendation: 'No routing change and no automatic enablement. Candidate observations are inputs for the w889 quality-store pipeline under separate ownership; no trusted evidence file was written and no model is enabled by this run.',
  };
}

export function limitationsForR252(profile) {
  const list = [
    `Bounded repeated strict sampling, maximum ${DEFAULT_SAMPLES_PER_CLASS} samples per class in the default plan; a single host, one shared macOS machine with other active work — latency/throughput are observations, not clean benchmarks.`,
    'Temperature 0 (greedy decoding, as in w870), gpt-oss:20b think="low" only; per-sample seeds are deterministic (795 + ordinal) and recorded, but greedy decoding can repeat identical outputs across samples — pass rate measures repeated execution stability, not creative diversity.',
    'Deterministic oracles only: exact JSON keys/values, keyword/containment checks, and generated code/tests executed in the throw-away Node permission-model sandbox (read-only temp dir, no child processes/workers); that sandbox is not an OS/VM jail or a security audit.',
    'Task-class mapping is a declared evidence mapping (W876 G1 classifyRun modes + quality-ledger closed vocabulary), not an empirical routing proof: repo-understanding->repo_summary, documentation->docs_prep, independent-review->review_prep, code-generation/refactoring/debugging/test-generation->codegen, structured-json/context-compression/ar-mixed-extraction->structured_extraction, tool-calling->tool_driving.',
    'Tool driving is exercised against a synthetic two-tool registry over a real repo file, not the live app tool router; Arabic coverage is one synthetic mixed AR-EN extraction task, not general Arabic or clinical Arabic.',
    'Ledger qualification is a pure in-memory simulation over the default policy (minSamples 16, minPassRate 0.90, maxAge 7d, qualification TTL 24h, strict only) using default ledger timestamps; it is not persisted trusted evidence, does not enable routing, and expires with the ledger TTL.',
    'No default routing, app.js, v3-client, pins, R01, allowlist, Device B, Kiorly data/process or installed-app change follows from this evidence.',
  ];
  if (profile?.think) list.push(`Model-specific setting: think="${profile.think}" recorded on every sample; other thinking levels were not tested.`);
  if (profile?.tier === 'heavy') list.push('Heavy model ran only under the unchanged w870 gpt-oss:20b preflight guard and mid-run safety floor; any guard breach stops remaining samples honestly.');
  return list;
}

// ---------------------------------------------------------------------------
// Self-test (inference-free): w870/w795 oracle gold/bad self-test + r252 pure logic
// ---------------------------------------------------------------------------
function syntheticCandidate(overrides = {}) {
  const meta = MODEL_METADATA[MODEL_ID];
  const taskClass = overrides.taskClass ?? 'repo_summary';
  const passed = overrides.passed !== false;
  const seq = String(overrides.index ?? 1).padStart(2, '0');
  const taskId = overrides.taskId ?? 'repo-understanding';
  const checksTotal = overrides.checksTotal ?? 8;
  const recordedAt = overrides.recordedAt ?? new Date(Date.UTC(2026, 11, 26, 12, 0, 0) + Number(seq) * 1000).toISOString();
  return {
    schema: CANDIDATE_SCHEMA,
    id: overrides.id ?? `r252-${taskClass}-${taskId}-${seq}`,
    sampleId: overrides.id ?? `r252-${taskClass}-${taskId}-${seq}`,
    taskClass,
    riskTier: LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass],
    evidenceTier: overrides.evidenceTier ?? LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass],
    taskId,
    taskType: 'synthetic',
    seed: DEFAULT_SEED + Number(seq),
    strict: overrides.strict !== false,
    passed,
    verdict: passed ? 'pass' : (overrides.verdict ?? 'fail'),
    checksPassed: passed ? checksTotal : (overrides.checksPassed ?? 0),
    checksTotal,
    checks: [],
    recordedAt,
    wallMs: 1,
    doneReason: 'stop',
    outputTokens: 1,
    metrics: { promptTokens: 1, outputTokens: 1, tokensPerSecond: 1 },
    responseSha256: '0'.repeat(64),
    responseChars: 1,
    thinkingChars: 0,
    thinkingSha256: null,
    model: {
      id: meta.id,
      digest: overrides.modelDigest ?? meta.digest,
      weightsBytes: meta.weightsBytes,
      contextTokensPerSlot: meta.contextTokensPerSlot,
      measuredParallelism: { ...meta.measuredParallelism },
    },
    modelId: meta.id,
    modelDigest: overrides.modelDigest ?? meta.digest,
    harnessVersion: overrides.harnessVersion ?? HARNESS_VERSION,
    baseline: overrides.baseline ?? BASELINE,
    evidenceRef: `synthetic/${overrides.id ?? taskClass}.json`,
    resources: null,
    notes: 'synthetic self-test candidate (not evidence)',
  };
}

export function runR252SelfTest() {
  const w870 = runHarnessSelfTest();
  const checks = [];
  const push = (name, pass, detail = null) => checks.push({ name, pass: Boolean(pass), detail });

  // 1) RESULT suite coverage + risk tiers.
  const coverage = validateResultSuite();
  push('result_suite_maps_every_w870_task_exactly_once', coverage.ok, coverage.errors.join('; ') || `${coverage.classes.length} classes / ${coverage.mappedTasks} tasks`);
  push('six_closed_vocabulary_classes_present', JSON.stringify(RESULT_SUITE.map((c) => c.taskClass).sort()) === JSON.stringify([...G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary].sort()));
  push('g1_classify_run_modes_map_to_four_direct_classes',
    G1_TASK_CLASS_CONTRACT.modeToTaskClass.ask === 'repo_summary' &&
    G1_TASK_CLASS_CONTRACT.modeToTaskClass.plan === 'docs_prep' &&
    G1_TASK_CLASS_CONTRACT.modeToTaskClass.review === 'review_prep' &&
    G1_TASK_CLASS_CONTRACT.modeToTaskClass['execute/autonomous local coding'] === 'codegen' &&
    RESULT_SUITE.filter((c) => c.inG1ClassifyRunModes).map((c) => c.taskClass).join(',') === 'repo_summary,docs_prep,review_prep,codegen');
  const requiredIds = ['repo-understanding', 'documentation', 'independent-review', 'code-generation'];
  push('named_primary_task_mappings_exact',
    TASK_CLASS_BY_TASK['repo-understanding'] === 'repo_summary' &&
    TASK_CLASS_BY_TASK.documentation === 'docs_prep' &&
    TASK_CLASS_BY_TASK['independent-review'] === 'review_prep' &&
    TASK_CLASS_BY_TASK['code-generation'] === 'codegen' &&
    requiredIds.every((id) => SUITE.some((t) => t.id === id)));

  // 2) Deterministic plan + per-class allocation.
  const plan = buildSamplePlan({ samplesPerClass: 16, baseSeed: 795 });
  const planAgain = buildSamplePlan({ samplesPerClass: 16, baseSeed: 795 });
  push('plan_is_deterministic', JSON.stringify(plan) === JSON.stringify(planAgain));
  push('plan_has_16_per_class_96_total', plan.length === 96 && RESULT_SUITE.every((c) => plan.filter((s) => s.taskClass === c.taskClass).length === 16));
  push('plan_sample_ids_unique', new Set(plan.map((s) => s.sampleId)).size === plan.length);
  push('plan_seeds_deterministic_795_plus_index', plan.every((s) => s.seed === 795 + s.ordinal - 1) && plan[0].seed === 795 && plan[95].seed === 890);
  push('plan_class_major_primary_classes_first', plan.slice(0, 64).every((s) => RESULT_SUITE.find((c) => c.taskClass === s.taskClass).inG1ClassifyRunModes) && plan.slice(64).every((s) => !RESULT_SUITE.find((c) => c.taskClass === s.taskClass).inG1ClassifyRunModes));
  const codegenCounts = {};
  for (const s of plan.filter((x) => x.taskClass === 'codegen')) codegenCounts[s.taskId] = (codegenCounts[s.taskId] || 0) + 1;
  push('codegen_16_splits_4_each_across_four_tasks', JSON.stringify(codegenCounts) === JSON.stringify({ 'code-generation': 4, refactoring: 4, debugging: 4, 'test-generation': 4 }));
  const extractionCounts = {};
  for (const s of plan.filter((x) => x.taskClass === 'structured_extraction')) extractionCounts[s.taskId] = (extractionCounts[s.taskId] || 0) + 1;
  push('structured_extraction_16_splits_6_5_5', JSON.stringify(extractionCounts) === JSON.stringify({ 'structured-json': 6, 'context-compression': 5, 'ar-mixed-extraction': 5 }));
  push('plan_one_task_per_sample_strict_oracle_checks_known', plan.every((s) => { const t = taskById(s.taskId); return t && t.checkNames.length === s.checksTotal && t.checkNames.length > 0; }));

  // 3) Guard policy unchanged (gpt-oss:20b profile exactly the w870/lead contract).
  const p = profileFor(MODEL_ID);
  push('gpt_oss_profile_matches_guard_contract',
    p.minAvailableGiB === 22.85 && p.minAvailableDuringGiB === 18.85 && p.maxLoadPerCore === 0.75 && p.maxLoadPerCoreDuringRun === 1.0 &&
    p.minIdleCpuPercent === 20 && p.minPressureFreePercent === 30 && p.minPressureFreeDuringRunPercent === 20 &&
    p.maxSwapUsedFraction === 0.95 && p.maxSwapGrowthBytes === 512 * MiB && p.think === 'low' && p.digest === EXPECTED_DIGESTS[MODEL_ID]);
  const goodSnap = {
    ollamaReachable: true, modelInstalled: true, modelDigest: p.digest, ollamaPsEmpty: true, loadedModels: [],
    loadPerCore: 0.5, cpuIdlePercent: 40, availableMemoryGiB: 25, memoryPressureFreePercent: 60,
    thermalWarningRecorded: false, swapUsedFraction: 0.92, swapUsedBytes: 4700 * MiB,
  };
  push('preflight_admits_guard_meeting_snapshot', evaluatePreflight(goodSnap, MODEL_ID).blocked === false);
  push('preflight_blocks_below_22_85_gib_available', evaluatePreflight({ ...goodSnap, availableMemoryGiB: 22.84 }, MODEL_ID).reasons.some((r) => r.code === 'available_memory_low'));
  push('preflight_blocks_load_per_core_above_0_75', evaluatePreflight({ ...goodSnap, loadPerCore: 0.751 }, MODEL_ID).reasons.some((r) => r.code === 'load_per_core'));
  push('preflight_blocks_idle_below_20', evaluatePreflight({ ...goodSnap, cpuIdlePercent: 19.9 }, MODEL_ID).reasons.some((r) => r.code === 'cpu_idle_low'));
  push('preflight_blocks_pressure_below_30', evaluatePreflight({ ...goodSnap, memoryPressureFreePercent: 29 }, MODEL_ID).reasons.some((r) => r.code === 'memory_pressure_free_low'));
  push('preflight_blocks_swap_above_0_95', evaluatePreflight({ ...goodSnap, swapUsedFraction: 0.9501 }, MODEL_ID).reasons.some((r) => r.code === 'swap_used_high'));
  push('preflight_blocks_ps_nonempty', evaluatePreflight({ ...goodSnap, ollamaPsEmpty: false, loadedModels: ['other'] }, MODEL_ID).reasons.some((r) => r.code === 'model_already_loaded'));
  push('preflight_blocks_digest_mismatch', evaluatePreflight({ ...goodSnap, modelDigest: 'f'.repeat(64) }, MODEL_ID).reasons.some((r) => r.code === 'model_digest_mismatch'));
  push('midrun_admits_at_floor', evaluateMidRunFloor({ ...goodSnap, availableMemoryGiB: 18.85, loadPerCore: 1.0, memoryPressureFreePercent: 20, swapUsedBytes: 4700 * MiB + 512 * MiB }, MODEL_ID, goodSnap).blocked === false);
  push('midrun_blocks_available_below_18_85', evaluateMidRunFloor({ ...goodSnap, availableMemoryGiB: 18.84, swapUsedBytes: 4700 * MiB }, MODEL_ID, goodSnap).reasons.some((r) => r.code === 'available_memory_low_during_run'));
  push('midrun_blocks_load_above_1_0', evaluateMidRunFloor({ ...goodSnap, loadPerCore: 1.001, swapUsedBytes: 4700 * MiB }, MODEL_ID, goodSnap).reasons.some((r) => r.code === 'load_per_core_during_run'));
  push('midrun_blocks_pressure_below_20', evaluateMidRunFloor({ ...goodSnap, memoryPressureFreePercent: 19, swapUsedBytes: 4700 * MiB }, MODEL_ID, goodSnap).reasons.some((r) => r.code === 'memory_pressure_free_low_during_run'));
  push('midrun_blocks_swap_growth_above_512_mib', evaluateMidRunFloor({ ...goodSnap, swapUsedBytes: 4700 * MiB + 512 * MiB + 1 }, MODEL_ID, goodSnap).reasons.some((r) => r.code === 'swap_growth'));
  push('midrun_blocks_model_still_loaded', evaluateMidRunFloor({ ...goodSnap, ollamaPsEmpty: false, loadedModels: [MODEL_ID], swapUsedBytes: 4700 * MiB }, MODEL_ID, goodSnap).reasons.some((r) => r.code === 'model_still_loaded'));

  // 4) Ledger projection + pure simulation (default policy) over synthetic candidates.
  const now = Date.UTC(2026, 11, 26, 12, 10, 0);
  const low = LOCAL_MODEL_QUALITY_LEDGER_POLICY;
  push('default_ledger_policy_is_16_90pct_7d_24h_strict', low.minSamples === 16 && low.minPassRate === 0.9 && low.maxAgeMs === 7 * 24 * 3600 * 1000 && low.qualificationTtlMs === 24 * 3600 * 1000 && low.requireStrict === true);
  const fullPass = Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'repo_summary', taskId: 'repo-understanding', checksTotal: 8, passed: true }));
  const rFull = simulateLedger({ candidates: fullPass, now });
  push('simulation_16_of_16_qualifies_only_its_class', rFull.classes.find((b) => b.taskClass === 'repo_summary').status === 'qualified' && rFull.qualifiedTaskClasses.includes('repo_summary') && rFull.classes.find((b) => b.taskClass === 'codegen').status === 'insufficient_data');
  const oneFail = fullPass.map((c, i) => (i === 3 ? { ...c, passed: false, verdict: 'fail', checksPassed: 3 } : c));
  const r15 = simulateLedger({ candidates: oneFail, now });
  push('simulation_15_of_16_qualifies_at_90pct_boundary', r15.classes.find((b) => b.taskClass === 'repo_summary').status === 'qualified' && r15.classes.find((b) => b.taskClass === 'repo_summary').passed === 15);
  const twoFail = fullPass.map((c, i) => (i === 3 || i === 7 ? { ...c, passed: false, verdict: 'partial', checksPassed: 5 } : c));
  const r14 = simulateLedger({ candidates: twoFail, now });
  push('simulation_14_of_16_is_unqualified_below_90pct', r14.classes.find((b) => b.taskClass === 'repo_summary').status === 'unqualified' && r14.classes.find((b) => b.taskClass === 'repo_summary').reasonCodes.includes('pass_rate_below_threshold') && !r14.qualifiedTaskClasses.includes('repo_summary'));
  const r15samples = simulateLedger({ candidates: fullPass.slice(0, 15), now });
  push('simulation_15_samples_is_insufficient_data', r15samples.classes.find((b) => b.taskClass === 'repo_summary').status === 'insufficient_data' && r15samples.classes.find((b) => b.taskClass === 'repo_summary').total === 15);
  const wrongDigest = fullPass.map((c) => ({ ...c, model: { ...c.model, digest: 'e'.repeat(64), }, modelDigest: 'e'.repeat(64) }));
  const rWrong = simulateLedger({ candidates: wrongDigest, now });
  push('simulation_wrong_digest_never_qualifies', rWrong.classes.find((b) => b.taskClass === 'repo_summary').status === 'insufficient_data' && rWrong.classes.find((b) => b.taskClass === 'repo_summary').observationCount === 0);
  const nonStrict = fullPass.map((c) => ({ ...c, strict: false }));
  const rNonStrict = simulateLedger({ candidates: nonStrict, now });
  push('simulation_non_strict_excluded', rNonStrict.classes.find((b) => b.taskClass === 'repo_summary').status === 'insufficient_data' && rNonStrict.classes.find((b) => b.taskClass === 'repo_summary').reasonCodes.includes('strict_evidence_required'));
  const staleCands = fullPass.map((c) => ({ ...c, recordedAt: new Date(now - 7 * 24 * 3600 * 1000 - 1000).toISOString() }));
  const rStale = simulateLedger({ candidates: staleCands, now });
  push('simulation_older_than_7d_is_stale', rStale.classes.find((b) => b.taskClass === 'repo_summary').status === 'stale');
  const futureCands = fullPass.map((c) => ({ ...c, recordedAt: new Date(now + 60000).toISOString() }));
  const rFuture = simulateLedger({ candidates: futureCands, now });
  push('simulation_future_recordedAt_is_stale', rFuture.classes.find((b) => b.taskClass === 'repo_summary').status === 'stale');
  const mixedHigh = [
    ...Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'codegen', taskId: 'code-generation', checksTotal: 3, passed: true })),
    ...Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'tool_driving', taskId: 'tool-calling', checksTotal: 5, passed: true })),
  ];
  const rMixed = simulateLedger({ candidates: mixedHigh, now });
  push('simulation_high_risk_classes_qualify_with_high_tier', rMixed.classes.find((b) => b.taskClass === 'codegen').status === 'qualified' && rMixed.classes.find((b) => b.taskClass === 'tool_driving').status === 'qualified');
  const lowTierCodegen = Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'codegen', taskId: 'code-generation', checksTotal: 3, passed: true, evidenceTier: 'low' }));
  const rLowTier = simulateLedger({ candidates: lowTierCodegen, now });
  push('simulation_low_evidence_tier_cannot_qualify_high_risk_codegen', rLowTier.classes.find((b) => b.taskClass === 'codegen').status === 'insufficient_data' && rLowTier.classes.find((b) => b.taskClass === 'codegen').reasonCodes.includes('evidence_tier_below_task_class_risk'));
  push('ledger_projection_is_one_unit_per_sample', (() => { const o = toLedgerObservation(fullPass[0]); return o.passed === 1 && o.total === 1 && o.strict === true && o.taskClass === 'repo_summary' && o.modelId === MODEL_ID && o.modelDigest === MODEL_METADATA[MODEL_ID].digest && o.harnessVersion === HARNESS_VERSION && o.baseline === BASELINE && typeof o.recordedAt === 'number'; })());
  const failedProj = toLedgerObservation({ ...fullPass[0], passed: false });
  push('ledger_projection_failed_sample_is_0_of_1', failedProj.passed === 0 && failedProj.total === 1 && failedProj.strict === true);

  // 5) Aggregation / summary counts.
  const agg = aggregateObservations([
    { ...fullPass[0], passed: true, verdict: 'pass', checksPassed: 8, checksTotal: 8, wallMs: 100, outputTokens: 10, resources: { peakOllamaRssBytes: 1000, deltaRssBytes: 10, minAvailableMemoryGiB: 17, minPressureFreePercent: 50, peakCompressorGiB: 5, swapGrowthBytes: 0 } },
    { ...fullPass[1], passed: false, verdict: 'partial', checksPassed: 5, checksTotal: 8, wallMs: 300, outputTokens: 30, resources: { peakOllamaRssBytes: 3000, deltaRssBytes: 30, minAvailableMemoryGiB: 16, minPressureFreePercent: 48, peakCompressorGiB: 6, swapGrowthBytes: 100 } },
    { ...fullPass[2], passed: false, verdict: 'timeout', checksPassed: 0, checksTotal: 8, wallMs: 500, outputTokens: null, resources: null },
  ]);
  push('aggregate_counts_partial_and_timeout_as_failed', agg.observations === 3 && agg.passed === 1 && agg.failed === 2 && agg.checksPassed === 13 && agg.checksTotal === 24 && agg.verdicts.partial === 1 && agg.verdicts.timeout === 1);
  push('aggregate_telemetry_min_max', agg.resources.peakOllamaRssBytes === 3000 && agg.resources.minAvailableMemoryGiB === 16 && agg.resources.peakCompressorGiB === 6 && agg.resources.maxSwapGrowthBytes === 100 && agg.wallMs.median === 300);
  push('candidate_schema_constant', CANDIDATE_SCHEMA === 'shall.localAIQualityObservationCandidate.v1' && MODEL_METADATA[MODEL_ID].weightsBytes === 13793422816 && MODEL_METADATA[MODEL_ID].contextTokensPerSlot === 4096 && MODEL_METADATA[MODEL_ID].measuredParallelism.maxConcurrent === 1);

  return {
    ok: Boolean(w870.ok) && checks.every((c) => c.pass),
    w870: {
      ok: Boolean(w870.ok),
      suite: w870.suite,
      w795GoldBadAndSandbox: {
        ok: Boolean(w870.w795?.ok),
        rows: w870.w795?.rows?.length ?? null,
        guardTests: w870.w795?.guardTests?.length ?? null,
        sandboxTests: w870.w795?.sandboxTests?.length ?? null,
      },
      r249GuardTests: Array.isArray(w870.guardTests) ? w870.guardTests.length : null,
      promptBudgetsAllFit: Array.isArray(w870.promptBudgets) ? w870.promptBudgets.every((x) => x.fitsNumCtx4096) : null,
    },
    checks,
    checksPassed: checks.filter((c) => c.pass).length,
    checksTotal: checks.length,
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function round(value, digits = 3) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function nowIso() {
  return new Date().toISOString();
}
function truncate(value, max = 400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s && s.length > max ? `${s.slice(0, max)}…` : s;
}
function toPosix(p) {
  return p.split(path.sep).join('/');
}
function relFromRepo(absPath) {
  const rel = path.relative(REPO_ROOT, absPath);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? toPosix(rel) : toPosix(absPath);
}
function gitHead() {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: REPO_ROOT, timeout: 5000 }).trim(); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Process + memory sampler (same sampling shape as w870; Ollama-named processes only)
// ---------------------------------------------------------------------------
function vmSnapshot() {
  try {
    const vmRaw = execFileSync('vm_stat', { encoding: 'utf8', timeout: 4000 });
    const vm = parseVmStatText(vmRaw);
    return {
      availableGiB: vm.availableMemoryBytes === null ? null : round(vm.availableMemoryBytes / GiB, 2),
      compressorGiB: vm.compressorBytes === null ? null : round(vm.compressorBytes / GiB, 2),
    };
  } catch {
    return null;
  }
}

function parseMemoryPct(text) {
  const m = /System-wide memory free percentage:\s*(\d+)%/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}
function parseSwapUsage(text) {
  const t = /total\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const u = /used\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const totalBytes = t ? Math.round(Number(t[1]) * 1024 * 1024) : null;
  const usedBytes = u ? Math.round(Number(u[1]) * 1024 * 1024) : null;
  return { totalBytes, usedBytes, usedFraction: totalBytes ? round(usedBytes / totalBytes, 4) : null };
}
async function fetchJson(url, options = {}) {
  const { timeoutMs = 8000, ...rest } = options;
  const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* leave null */ }
  return { ok: res.ok, status: res.status, body, text: text.slice(0, 400) };
}
function summarizePsModels(models) {
  return (Array.isArray(models) ? models : []).map((m) => ({
    name: m.name || m.model || null,
    model: m.model || null,
    size: m.size ?? null,
    size_vram: m.size_vram ?? null,
    context_length: m.context_length ?? m.contextLength ?? null,
    expires_at: m.expires_at ?? null,
  }));
}
async function getPs(baseUrl) {
  try {
    const r = await fetchJson(`${baseUrl}/api/ps`, { timeoutMs: 5000 });
    return { ok: r.ok, models: summarizePsModels(r.body?.models), error: null };
  } catch (err) {
    return { ok: false, models: [], error: truncate(String((err && err.message) || err), 200) };
  }
}

class ResourceSampler {
  constructor({ baseUrl, intervalMs = 600, slowEvery = 3 }) {
    this.baseUrl = baseUrl;
    this.intervalMs = intervalMs;
    this.slowEvery = slowEvery;
    this.timer = null;
    this.rssSamples = [];
    this.memSamples = [];
    this.psSamples = [];
    this.tickCount = 0;
    this.psBusy = false;
    this.peakHarnessRssBytes = 0;
  }
  start() {
    this._tick();
    this.timer = setInterval(() => this._tick(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }
  _tick() {
    this.tickCount += 1;
    try {
      const procs = listOllamaProcesses();
      const total = procs.reduce((a, p) => a + p.rssBytes, 0);
      const top = procs.slice().sort((a, b) => b.rssBytes - a.rssBytes)[0] || null;
      const mem = process.memoryUsage();
      if (mem.rss > this.peakHarnessRssBytes) this.peakHarnessRssBytes = mem.rss;
      this.rssSamples.push({
        at: Date.now(),
        totalRssBytes: total,
        topRssBytes: top ? top.rssBytes : 0,
        topPid: top ? top.pid : null,
        topComm: top ? top.comm : null,
        topCpuPercent: top ? top.cpuPercent : null,
        cpuSumPercent: round(procs.reduce((a, p) => a + p.cpuPercent, 0), 1),
        harnessRssBytes: mem.rss,
        load1: round(os.loadavg()[0], 2),
      });
    } catch { /* ignore a failed sample */ }

    if (this.tickCount % this.slowEvery === 1) {
      const vm = vmSnapshot();
      if (vm) {
        let pressure = null;
        try {
          pressure = parseMemoryPct(execFileSync('memory_pressure', ['-Q'], { encoding: 'utf8', timeout: 6000 }));
        } catch { /* ignore */ }
        let swapUsedBytes = null;
        try {
          const sw = parseSwapUsage(execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 3000 }));
          swapUsedBytes = sw.usedBytes;
        } catch { /* ignore */ }
        this.memSamples.push({ at: Date.now(), ...vm, pressureFreePercent: pressure, swapUsedBytes });
      }
    }

    if (!this.psBusy && this.tickCount % 2 === 1) {
      this.psBusy = true;
      fetchJson(`${this.baseUrl}/api/ps`, { timeoutMs: 4000 })
        .then((r) => { this.psSamples.push({ at: Date.now(), models: summarizePsModels(r.body?.models) }); })
        .catch(() => { /* ignore */ })
        .finally(() => { this.psBusy = false; });
    }
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  summary({ baselineOllamaRssBytes, baselineHarnessRssBytes }) {
    const totals = this.rssSamples.map((s) => s.totalRssBytes);
    const peak = totals.length ? Math.max(...totals) : baselineOllamaRssBytes;
    let peakProcess = null;
    for (const s of this.rssSamples) {
      if (s.topRssBytes > 0 && (!peakProcess || s.topRssBytes > peakProcess.rssBytes)) {
        peakProcess = { pid: s.topPid, comm: s.topComm, rssBytes: s.topRssBytes };
      }
    }
    const avail = this.memSamples.map((s) => s.availableGiB).filter((x) => typeof x === 'number');
    const pressure = this.memSamples.map((s) => s.pressureFreePercent).filter((x) => typeof x === 'number');
    const comp = this.memSamples.map((s) => s.compressorGiB).filter((x) => typeof x === 'number');
    const swap = this.memSamples.map((s) => s.swapUsedBytes).filter((x) => typeof x === 'number');
    const loads = this.rssSamples.map((s) => s.load1);
    const cpu = this.rssSamples.map((s) => s.cpuSumPercent);
    const lastPsWithModels = [...this.psSamples].reverse().find((p) => p.models.length > 0);
    return {
      rssSampleCount: this.rssSamples.length,
      memorySampleCount: this.memSamples.length,
      sampledIntervalMs: this.intervalMs,
      baselineOllamaRssBytes,
      peakOllamaRssBytes: peak,
      deltaRssBytes: Math.max(0, peak - baselineOllamaRssBytes),
      peakProcess,
      harnessPeakRssBytes: this.peakHarnessRssBytes,
      harnessDeltaRssBytes: Math.max(0, this.peakHarnessRssBytes - baselineHarnessRssBytes),
      load1Min: loads.length ? Math.min(...loads) : null,
      load1Max: loads.length ? Math.max(...loads) : null,
      cpuSumPercentMax: cpu.length ? Math.max(...cpu) : null,
      minAvailableMemoryGiB: avail.length ? Math.min(...avail) : null,
      minPressureFreePercent: pressure.length ? Math.min(...pressure) : null,
      peakCompressorGiB: comp.length ? Math.max(...comp) : null,
      maxSwapUsedBytes: swap.length ? Math.max(...swap) : null,
      swapGrowthBytes: swap.length ? swap[swap.length - 1] - swap[0] : null,
      psWhileLoaded: lastPsWithModels ? lastPsWithModels.models : [],
    };
  }
}

// ---------------------------------------------------------------------------
// Ollama chat + unload (same request/stream handling as w870)
// ---------------------------------------------------------------------------
async function chatAttempt({ baseUrl, payload, timeoutMs }) {
  const started = performance.now();
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  let ttftMs = null;
  let firstThinkingMs = null;
  let content = '';
  let thinking = '';
  const toolCallsRaw = [];
  let final = null;
  let chunks = 0;
  let httpStatus = null;
  let error = null;
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    httpStatus = res.status;
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const handleLine = (line) => {
      const t = line.trim();
      if (!t) return;
      let obj;
      try { obj = JSON.parse(t); } catch { return; }
      if (obj.error) throw new Error(`ollama stream error: ${String(obj.error).slice(0, 300)}`);
      chunks += 1;
      const msg = obj.message || {};
      if (typeof msg.thinking === 'string' && msg.thinking.length > 0) {
        thinking += msg.thinking;
        if (firstThinkingMs === null) firstThinkingMs = round(performance.now() - started, 1);
      }
      if (typeof msg.content === 'string') content += msg.content;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        for (const tc of msg.tool_calls) toolCallsRaw.push(tc);
      }
      if (ttftMs === null && ((typeof msg.content === 'string' && msg.content.length > 0) || (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0))) {
        ttftMs = round(performance.now() - started, 1);
      }
      if (obj.done === true) final = obj;
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    }
    if (buf.trim()) handleLine(buf);
  } catch (err) {
    if (timedOut) error = `timeout after ${timeoutMs}ms`;
    else error = truncate(String((err && err.message) || err), 300);
  } finally {
    clearTimeout(timer);
  }
  const wallMs = round(performance.now() - started, 1);
  const metrics = {
    ttftMs,
    firstThinkingMs,
    wallMs,
    apiTotalMs: final?.total_duration != null ? round(final.total_duration / 1e6, 1) : null,
    loadDurationMs: final?.load_duration != null ? round(final.load_duration / 1e6, 1) : null,
    promptEvalDurationMs: final?.prompt_eval_duration != null ? round(final.prompt_eval_duration / 1e6, 1) : null,
    evalDurationMs: final?.eval_duration != null ? round(final.eval_duration / 1e6, 1) : null,
    promptTokens: final?.prompt_eval_count ?? null,
    outputTokens: final?.eval_count ?? null,
    tokensPerSecond: final?.eval_count != null && final?.eval_duration ? round(final.eval_count / (final.eval_duration / 1e9), 2) : null,
    doneReason: final?.done_reason ?? null,
    chunks,
    contentChars: content.length,
    thinkingChars: thinking.length,
    toolCalls: toolCallsRaw.length,
    done: Boolean(final),
  };
  return { ok: !error && Boolean(final), content, thinking, toolCallsRaw, final, metrics, timedOut, error, httpStatus, wallMs, ttftMs };
}

function normalizeToolCall(tc) {
  const fn = tc && tc.function ? tc.function : tc;
  let args = fn ? fn.arguments : null;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { args = { __unparsed: args }; }
  }
  return { name: fn && typeof fn.name === 'string' ? fn.name : null, args: args ?? null };
}

async function unloadAndVerify({ baseUrl, model, maxWaitMs = 30000 }) {
  const started = Date.now();
  let ps = await getPs(baseUrl);
  if (!ps.ok) return { empty: false, error: 'api_ps_failed', waitedMs: Date.now() - started };
  if (ps.models.length === 0) return { empty: true, unloadedByPost: false, waitedMs: Date.now() - started };
  const foreign = ps.models.map((m) => m.name).filter((n) => n && n !== model);
  if (foreign.length > 0) {
    return { empty: false, error: 'foreign_model_loaded', foreignModels: foreign, waitedMs: Date.now() - started };
  }
  let postStatus = null;
  try {
    const r = await fetchJson(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0, stream: false }),
      timeoutMs: 20000,
    });
    postStatus = r.status;
  } catch (err) {
    postStatus = `error:${truncate(String((err && err.message) || err), 120)}`;
  }
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await sleep(300);
    ps = await getPs(baseUrl);
    if (!ps.ok) break;
    if (ps.models.length === 0) break;
  }
  return {
    empty: ps.ok && ps.models.length === 0,
    unloadedByPost: true,
    postStatus,
    waitedMs: Date.now() - started,
    remainingModels: ps.models.map((m) => m.name),
  };
}

async function collectShowSummary({ baseUrl, model }) {
  try {
    const res = await fetch(`${baseUrl}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, httpStatus: res.status };
    const body = await res.json();
    const info = body.model_info || {};
    const ctxKey = Object.keys(info).find((k) => k.endsWith('.context_length'));
    const thinkingRaw = body.thinking && typeof body.thinking === 'object' ? body.thinking : null;
    return {
      ok: true,
      capabilities: body.capabilities ?? [],
      architecture: info['general.architecture'] ?? null,
      parameterCount: info['general.parameter_count'] ?? null,
      contextLength: ctxKey ? info[ctxKey] : null,
      embeddingLength: info['gpt-oss.embedding_length'] ?? info[Object.keys(info).find((k) => k.endsWith('.embedding_length'))] ?? null,
      quantization: body.details?.quantization_level ?? null,
      parameterSize: body.details?.parameter_size ?? null,
      family: body.details?.family ?? null,
      templateSha256: sha256(String(body.template ?? '')),
      licenseTextSha256: sha256(String(body.license ?? '')),
      thinking: thinkingRaw ? { values: Array.isArray(thinkingRaw.values) ? thinkingRaw.values.map(String) : [], default: typeof thinkingRaw.default === 'string' ? thinkingRaw.default : null } : null,
      requires: body.requires ?? null,
      modifiedAt: body.modified_at ?? null,
    };
  } catch (err) {
    return { ok: false, error: truncate(String((err && err.message) || err), 200) };
  }
}

// ---------------------------------------------------------------------------
// One strict sample = one attempt on one w870 task (no retries)
// ---------------------------------------------------------------------------
function basePayload(task, cfg) {
  const payload = {
    model: cfg.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: task.promptText },
    ],
    stream: true,
    keep_alive: 0,
    options: {
      num_ctx: cfg.numCtx,
      num_predict: task.maxTokens,
      temperature: cfg.temperature,
      seed: cfg.seed,
    },
  };
  if (cfg.think) payload.think = cfg.think;
  if (Array.isArray(task.tools) && task.tools.length > 0) payload.tools = task.tools;
  return payload;
}

function shrinkAttempt(attempt, phase) {
  return {
    phase,
    httpStatus: attempt.httpStatus,
    wallMs: attempt.wallMs,
    ttftMs: attempt.ttftMs,
    firstThinkingMs: attempt.metrics.firstThinkingMs,
    timedOut: attempt.timedOut,
    error: attempt.error,
    doneReason: attempt.metrics.doneReason,
    promptTokens: attempt.metrics.promptTokens,
    outputTokens: attempt.metrics.outputTokens,
    tokensPerSecond: attempt.metrics.tokensPerSecond,
    apiTotalMs: attempt.metrics.apiTotalMs,
    loadDurationMs: attempt.metrics.loadDurationMs,
    promptEvalDurationMs: attempt.metrics.promptEvalDurationMs,
    evalDurationMs: attempt.metrics.evalDurationMs,
    chunks: attempt.metrics.chunks,
    contentChars: attempt.metrics.contentChars,
    thinkingChars: attempt.metrics.thinkingChars,
    toolCalls: attempt.toolCallsRaw.length,
  };
}

function aggregateAttempts(attempts) {
  const timedOut = attempts.some((a) => a.timedOut);
  const errored = attempts.find((a) => a.error && !a.timedOut);
  const totalWall = attempts.reduce((a, x) => a + (x.wallMs || 0), 0);
  const prompt = attempts.reduce((a, x) => a + (x.metrics?.promptTokens || 0), 0);
  const output = attempts.reduce((a, x) => a + (x.metrics?.outputTokens || 0), 0);
  const evalNs = attempts.reduce((a, x) => a + (x.metrics?.evalDurationMs || 0) * 1e6, 0);
  return {
    wallMs: round(totalWall, 1),
    ttftMs: attempts[0]?.ttftMs ?? null,
    promptTokens: prompt || null,
    outputTokens: output || null,
    tokensPerSecond: evalNs > 0 && output > 0 ? round(output / (evalNs / 1e9), 2) : null,
    timedOut,
    error: timedOut ? 'timeout' : errored ? errored.error : null,
  };
}

function allFailed(task, detail) {
  return task.checkNames.map((name) => ({ name, passed: false, detail }));
}

function notRunSampleRecord(task, sample, verdict) {
  return {
    sampleId: sample.sampleId,
    ordinal: sample.ordinal,
    classSampleIndex: sample.classSampleIndex,
    attempt: sample.attempt,
    attemptTag: sample.attemptTag ?? null,
    taskClass: sample.taskClass,
    riskTier: sample.riskTier,
    evidenceTier: sample.evidenceTier,
    taskId: task.id,
    taskType: task.type,
    extension: Boolean(task.extension),
    title: task.title,
    seed: sample.seed,
    executed: false,
    strict: false,
    passed: false,
    verdict,
    checksPassed: 0,
    checksTotal: task.checkNames.length,
    score: { passed: 0, total: task.checkNames.length, ratio: 0 },
    checks: allFailed(task, `not run: ${verdict}`),
    rawOutputWritten: false,
  };
}

async function executeSample({ task, cfg, sample, profile, budgetDeadline }) {
  const record = {
    sampleId: sample.sampleId,
    ordinal: sample.ordinal,
    classSampleIndex: sample.classSampleIndex,
    attempt: sample.attempt,
    attemptTag: sample.attemptTag ?? null,
    taskClass: sample.taskClass,
    riskTier: sample.riskTier,
    evidenceTier: sample.evidenceTier,
    taskId: task.id,
    taskType: task.type,
    extension: Boolean(task.extension),
    title: task.title,
    edgeCase: task.edgeCase,
    seed: sample.seed,
    promptText: task.promptText,
    promptChars: task.promptText.length,
    promptSha256: sha256(task.promptText),
    maxPredictTokens: task.maxTokens,
    executed: true,
    strict: true,
    passed: false,
    verdict: 'error',
    startedAt: nowIso(),
  };
  const startedMs = Date.now();

  const plannedTimeout = Math.round(task.timeoutMs * profile.timeoutFactor);
  const remainingBudget = Math.max(1000, budgetDeadline - Date.now());
  const taskTimeoutMs = Math.min(plannedTimeout, remainingBudget);
  record.timeoutMs = taskTimeoutMs;
  record.plannedTimeoutMs = plannedTimeout;

  const baselineOllamaRssBytes = listOllamaProcesses().reduce((a, p) => a + p.rssBytes, 0);
  const baselineHarnessRssBytes = process.memoryUsage().rss;
  const sampler = new ResourceSampler({ baseUrl: cfg.baseUrl });
  sampler.start();

  const attempts = [];
  let finalText = '';
  let thinkingText = '';
  let toolCalls = [];
  try {
    const payload = basePayload(task, cfg);
    const first = await chatAttempt({ baseUrl: cfg.baseUrl, payload, timeoutMs: taskTimeoutMs });
    attempts.push(first);
    finalText = first.content;
    thinkingText = first.thinking;
    toolCalls = first.toolCallsRaw.map(normalizeToolCall);
    record.attempts = [shrinkAttempt(first, 'main')];

    if (task.special === 'tool-call' && first.toolCallsRaw.length > 0) {
      const budgetLeft = Math.max(1000, budgetDeadline - Date.now());
      const remaining = Math.min(Math.max(10000, Math.round(taskTimeoutMs - first.wallMs)), budgetLeft);
      const assistantMsg = { role: 'assistant', content: first.content || '', tool_calls: first.toolCallsRaw };
      const toolMsgs = toolCalls.map((tc) => ({ role: 'tool', tool_name: tc.name, content: TOOL_READ_FILE_CONTENT }));
      const followPayload = {
        model: cfg.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: task.promptText },
          assistantMsg,
          ...toolMsgs,
          { role: 'user', content: task.followUpPrompt },
        ],
        stream: true,
        keep_alive: 0,
        options: { num_ctx: cfg.numCtx, num_predict: task.maxTokens, temperature: cfg.temperature, seed: cfg.seed },
        tools: task.tools,
      };
      if (cfg.think) followPayload.think = cfg.think;
      const follow = await chatAttempt({ baseUrl: cfg.baseUrl, payload: followPayload, timeoutMs: remaining });
      attempts.push(follow);
      record.attempts.push(shrinkAttempt(follow, 'followup'));
      finalText = `${first.content || ''}\n${follow.content || ''}`.trim();
      thinkingText = `${first.thinking || ''}\n${follow.thinking || ''}`.trim();
    }
  } catch (err) {
    record.error = truncate(String((err && err.message) || err), 400);
  } finally {
    sampler.stop();
  }

  const unload = await unloadAndVerify({ baseUrl: cfg.baseUrl, model: cfg.model });
  record.unload = unload;

  const aggregate = aggregateAttempts(attempts);
  record.metrics = {
    ttftMs: aggregate.ttftMs,
    wallMs: aggregate.wallMs,
    promptTokens: aggregate.promptTokens,
    outputTokens: aggregate.outputTokens,
    tokensPerSecond: aggregate.tokensPerSecond,
    timedOut: aggregate.timedOut,
    error: aggregate.error,
    doneReason: attempts[0]?.metrics?.doneReason ?? null,
    attemptCount: attempts.length,
    attempts: attempts.map((a) => ({
      wallMs: a.wallMs,
      ttftMs: a.ttftMs,
      httpStatus: a.httpStatus,
      timedOut: a.timedOut,
      error: a.error,
      doneReason: a.metrics.doneReason,
      promptTokens: a.metrics.promptTokens,
      outputTokens: a.metrics.outputTokens,
      tokensPerSecond: a.metrics.tokensPerSecond,
      loadDurationMs: a.metrics.loadDurationMs,
      thinkingChars: a.metrics.thinkingChars,
      contentChars: a.metrics.contentChars,
      toolCalls: a.toolCallsRaw.length,
    })),
  };
  record.wallMs = aggregate.wallMs;
  record.toolCalls = toolCalls;
  record.responseChars = finalText.length;
  record.responseSha256 = sha256(finalText);
  record.thinkingChars = thinkingText.length;
  record.thinkingSha256 = thinkingText ? sha256(thinkingText) : null;
  record.doneReason = attempts[0]?.metrics?.doneReason ?? null;
  record.endedAt = nowIso();
  record.recordedAt = record.endedAt;
  record.resources = sampler.summary({ baselineOllamaRssBytes, baselineHarnessRssBytes });

  const timedOut = attempts.some((a) => a.timedOut);
  const firstError = attempts.find((a) => a.error && !a.timedOut)?.error || record.error || null;

  if (timedOut) {
    record.verdict = 'timeout';
    record.checks = allFailed(task, 'request timed out; no evaluation');
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
  } else if (firstError) {
    record.verdict = 'error';
    record.checks = allFailed(task, `request error: ${firstError}`);
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
    record.error = firstError;
  } else if (attempts.length === 0) {
    record.verdict = 'error';
    record.checks = allFailed(task, 'no attempt was made');
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
    record.error = 'no attempt';
  } else {
    try {
      const evaluation = task.evaluate({ finalText, toolCalls, attempts });
      record.verdict = evaluation.verdict;
      record.score = evaluation.score;
      record.checks = evaluation.checks;
      if (evaluation.artifacts) record.artifacts = evaluation.artifacts;
    } catch (err) {
      record.verdict = 'error';
      record.checks = allFailed(task, `evaluation error: ${truncate(String((err && err.stack) || err), 400)}`);
      record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
      record.error = truncate(String((err && err.message) || err), 400);
    }
  }
  record.checksPassed = record.checks.filter((c) => c.passed === true).length;
  record.checksTotal = record.score?.total ?? task.checkNames.length;
  record.passed = record.verdict === 'pass' && record.checksPassed === record.checksTotal && record.checksTotal > 0;
  record.strict = true;
  if (!unload.empty) {
    record.unloadWarning = `api/ps not empty after unload: ${truncate(unload.remainingModels || unload.foreignModels || unload.error || '', 200)}`;
  }
  record.durationMs = Date.now() - startedMs;
  record.finalText = finalText;
  record.thinkingText = thinkingText;
  return record;
}

function stripOutputText(record) {
  const { finalText, thinkingText, ...rest } = record;
  return rest;
}

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------
export function parseR252Args(argv) {
  const args = {
    mode: 'run',
    model: MODEL_ID,
    samplesPerClass: DEFAULT_SAMPLES_PER_CLASS,
    classes: null,
    outDir: path.join(REPO_ROOT, DEFAULT_EVIDENCE_DIR),
    baseUrl: DEFAULT_BASE_URL,
    numCtx: DEFAULT_NUM_CTX,
    seed: DEFAULT_SEED,
    temperature: DEFAULT_TEMPERATURE,
    budgetMs: DEFAULT_BUDGET_MS,
    attemptTag: null,
    help: false,
  };
  for (const raw of argv) {
    if (raw === '--self-test') { args.mode = 'self-test'; continue; }
    if (raw === '--plan') { args.mode = 'plan'; continue; }
    if (raw === '--run') { args.mode = 'run'; continue; }
    if (raw === '--help' || raw === '-h') { args.help = true; continue; }
    const m = /^--([a-z0-9-]+)=(.*)$/s.exec(raw);
    if (!m) throw new Error(`unknown argument: ${raw}`);
    const [, key, value] = m;
    const num = () => {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`--${key} expects a number`);
      return n;
    };
    switch (key) {
      case 'model': args.model = value; break;
      case 'samples-per-class': args.samplesPerClass = num(); break;
      case 'classes': args.classes = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      case 'out-dir': args.outDir = path.resolve(value); break;
      case 'base-url': args.baseUrl = value; break;
      case 'num-ctx': args.numCtx = num(); break;
      case 'seed': args.seed = num(); break;
      case 'temperature': args.temperature = num(); break;
      case 'budget-ms': args.budgetMs = num(); break;
      case 'attempt-tag': args.attemptTag = value; break;
      default: throw new Error(`unknown option: --${key}`);
    }
  }
  if (!MODEL_METADATA[args.model]) throw new Error(`--model must be ${Object.keys(MODEL_METADATA).join(', ')} (r252 is scoped to this candidate)`);
  if (!Number.isFinite(args.numCtx) || args.numCtx < 1024 || args.numCtx > 8192) throw new Error('--num-ctx must be in 1024..8192');
  if (args.temperature < 0 || args.temperature > 1) throw new Error('--temperature must be in 0..1');
  if (!Number.isFinite(args.budgetMs) || args.budgetMs < 30000 || args.budgetMs > 60 * 60 * 1000) throw new Error('--budget-ms must be in 30000..3600000');
  if (!Number.isSafeInteger(args.seed) || args.seed < 0) throw new Error('--seed must be a non-negative integer');
  if (!Number.isSafeInteger(args.samplesPerClass) || args.samplesPerClass < 1 || args.samplesPerClass > 64) throw new Error('--samples-per-class must be an integer in 1..64');
  if (args.attemptTag !== null && !/^[a-z0-9]{1,12}$/.test(args.attemptTag)) throw new Error('--attempt-tag must be 1..12 lowercase alphanumeric characters');
  return args;
}

function usage() {
  return [
    'Vanthor bounded repeated strict local-model qualification (r252, gpt-oss:20b, localhost-only, dependency-free)',
    '',
    'Usage:',
    '  node scripts/local/qualify-local-models-r252.mjs --self-test',
    '  node scripts/local/qualify-local-models-r252.mjs --plan --model=gpt-oss:20b',
    '  node scripts/local/qualify-local-models-r252.mjs --model=gpt-oss:20b [options]',
    '',
    'Options:',
    '  --model=gpt-oss:20b       Only gpt-oss:20b is in scope for r252 (must be installed; never pulled).',
    '  --samples-per-class=16    Strict observations per task class (default 16, 1..64).',
    '  --classes=a,b             Subset of RESULT suite classes (default: all six).',
    '  --out-dir=<dir>           Evidence directory (default reports/evidence/local-model-qualification-r252).',
    '  --base-url=<url>          Loopback Ollama base URL (default http://127.0.0.1:11434).',
    '  --num-ctx=4096            Context length (default 4096, hard cap 8192).',
    '  --seed=795                Base seed; sample k uses seed + k - 1 (recorded per sample).',
    '  --temperature=0           Default 0 (greedy, same as w870).',
    '  --budget-ms=1800000       Whole-run wall budget (default 30 min; 30000..3600000).',
    '  --attempt-tag=<tag>       Optional 1..12 lowercase alphanumeric tag for multi-attempt ids',
    '  --plan                    Sample the preflight guard and print the plan; writes nothing.',
    '  --self-test               Inference-free w870/w795 oracle + r252 guard/plan/ledger self-test.',
    '',
    'Exit codes: 0 completed, 3 resource guard blocked (no inference), 4 partial, 2 usage, 1 error/self-test failure.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Main run
// ---------------------------------------------------------------------------
async function main() {
  let args;
  try {
    args = parseR252Args(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    console.error(usage());
    return EXIT.USAGE;
  }
  if (args.help) { console.log(usage()); return EXIT.OK; }

  if (args.mode === 'self-test') {
    const st = runR252SelfTest();
    console.log(`r252 self-test: ${st.ok ? 'PASS' : 'FAIL'} — w870/w795 self-test ${st.w870.ok ? 'PASS' : 'FAIL'} (suite ${st.w870.suite.total} tasks, w795 ${st.w870.w795GoldBadAndSandbox.rows} gold/bad rows, r249 guard ${st.w870.r249GuardTests}); r252 pure checks ${st.checksPassed}/${st.checksTotal}`);
    for (const c of st.checks) console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
    return st.ok ? EXIT.OK : EXIT.ERROR;
  }

  const model = args.model;
  const profile = profileFor(model);
  const meta = modelMetadataFor(model);
  const slug = slugFor(model);
  const plan = buildSamplePlan({ samplesPerClass: args.samplesPerClass, baseSeed: args.seed, classes: args.classes, attemptTag: args.attemptTag });

  if (args.mode === 'plan') {
    const snap = await collectSnapshot({ baseUrl: args.baseUrl, model, phase: 'plan' });
    const guard = evaluatePreflight(snap, model);
    console.log(JSON.stringify({
      model,
      profile,
      snapshot: snap,
      guard,
      plan: { total: plan.length, samplesPerClass: args.samplesPerClass, classes: plan.reduce((acc, s) => { acc[s.taskClass] = (acc[s.taskClass] || 0) + 1; return acc; }, {}), first: plan[0] ?? null, last: plan[plan.length - 1] ?? null },
    }, null, 2));
    return guard.blocked ? EXIT.GUARD_BLOCKED : EXIT.OK;
  }

  // ---------------------------- RUN ----------------------------
  const evidenceDir = args.outDir;
  const evidenceDirRel = relFromRepo(evidenceDir);
  const runDir = path.join(evidenceDir, DEFAULT_RUNS_SUBDIR);
  const rawDir = path.join(evidenceDir, DEFAULT_RAW_SUBDIR, slug);
  const samplesDir = path.join(evidenceDir, DEFAULT_SAMPLES_SUBDIR);
  const logsDir = path.join(evidenceDir, DEFAULT_LOGS_SUBDIR);
  mkdirSync(runDir, { recursive: true });
  mkdirSync(rawDir, { recursive: true });
  mkdirSync(samplesDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  const outPath = path.join(runDir, `${slug}.json`);

  const startedAt = nowIso();
  const startedMs = Date.now();
  const budgetDeadline = startedMs + args.budgetMs;
  const head = gitHead();

  const baseRecord = {
    schema: SCHEMA,
    harness: {
      name: 'qualify-local-models-r252.mjs',
      version: HARNESS_VERSION,
      gitHead: head,
      baseline: BASELINE,
      w870HarnessImported: 'scripts/local/qualify-local-models-r249.mjs',
      w795HarnessImported: 'scripts/local/qualify-local-model.mjs',
    },
    task: TASK,
    attemptTag: args.attemptTag ?? null,
    model,
    modelMetadata: meta,
    profile,
    settings: {
      num_ctx: args.numCtx,
      temperature: args.temperature,
      seedBase: args.seed,
      seedRule: 'sample seed = seedBase + ordinal - 1 (deterministic; recorded per sample)',
      num_predict: 'per task cap (see samples[].maxPredictTokens)',
      keep_alive: 0,
      stream: true,
      think: profile.think,
      requestTimeoutMs: 'round(task.timeoutMs * profile.timeoutFactor); whole-run budget enforced before each sample',
      budgetMs: args.budgetMs,
      one_request_at_a_time: true,
      api: '/api/chat',
      base_url: args.baseUrl,
      systemPromptSha256: sha256(SYSTEM_PROMPT),
    },
    taskClassContract: G1_TASK_CLASS_CONTRACT,
    resultSuite: resultSuiteDescriptor(),
    plan: {
      samplesPerClass: args.samplesPerClass,
      total: plan.length,
      classes: [...new Set(plan.map((s) => s.taskClass))],
      byClass: plan.reduce((acc, s) => { acc[s.taskClass] = (acc[s.taskClass] || 0) + 1; return acc; }, {}),
    },
  };

  // Always self-test first: never run inference against unvalidated oracles.
  const selfTestStart = Date.now();
  const selfTest = runR252SelfTest();
  const selfTestSummary = { ok: selfTest.ok, checks: `${selfTest.checksPassed}/${selfTest.checksTotal}`, w870Ok: selfTest.w870.ok, durationMs: Date.now() - selfTestStart };
  if (!selfTest.ok) {
    const rec = {
      ...baseRecord,
      status: 'selftest_failed',
      selfTest: selfTestSummary,
      runWindow: { startedAt, endedAt: nowIso(), durationMs: Date.now() - startedMs },
      samples: [],
      summary: { planned: plan.length, executed: 0 },
      verdict: buildR252Verdict({ status: 'selftest_failed', classes: [], executed: 0, planned: plan.length }),
      stopReason: { code: 'selftest_failed' },
    };
    writeFileSync(outPath, JSON.stringify(rec, null, 2) + '\n');
    console.error(`r252 self-test FAILED (${selfTest.checksPassed}/${selfTest.checksTotal}); no inference attempted`);
    return EXIT.ERROR;
  }

  // Preflight guard (unchanged w870 gpt-oss:20b profile). No inference unless it passes.
  const preflight = await collectSnapshot({ baseUrl: args.baseUrl, model, phase: 'preflight' });
  const guard = evaluatePreflight(preflight, model);
  const showSummary = await collectShowSummary({ baseUrl: args.baseUrl, model });
  const baselineProcs = listOllamaProcesses();
  const baselineOllamaRssBytes = baselineProcs.reduce((a, p) => a + p.rssBytes, 0);
  const baselineHarnessRssBytes = process.memoryUsage().rss;

  if (guard.blocked) {
    const records = plan.map((s) => notRunSampleRecord(taskById(s.taskId), s, 'not_run_resource_guard_preflight'));
    const rec = {
      ...baseRecord,
      selfTest: selfTestSummary,
      status: 'resource_guard_blocked',
      runWindow: { startedAt, endedAt: nowIso(), durationMs: Date.now() - startedMs },
      resourceGuard: { profileName: model, policy: profile, preflight, initialEvaluation: guard, result: guard, midRunChecks: [], showSummary },
      samples: records.filter((r) => r && r.sampleId).map(stripOutputText),
      summary: { planned: plan.length, executed: 0, observations: 0 },
      verdict: buildR252Verdict({ status: 'resource_guard_blocked', classes: [], executed: 0, planned: plan.length }),
      stopReason: { code: 'resource_guard_blocked', detail: guard.reasons.map((r) => r.code) },
      note: 'Preflight resource guard blocked the run: NO model load and NO inference were performed.',
      limitations: limitationsForR252(profile),
    };
    writeFileSync(outPath, JSON.stringify(rec, null, 2) + '\n');
    console.log(`RESOURCE_GUARD_BLOCKED ${model}: ${guard.reasons.map((r) => `${r.code} (observed ${JSON.stringify(r.observed)} vs ${r.limit})`).join('; ')}`);
    console.log(`wrote ${relFromRepo(outPath)}`);
    return EXIT.GUARD_BLOCKED;
  }

  const cfg = {
    model,
    baseUrl: args.baseUrl,
    numCtx: args.numCtx,
    seed: args.seed,
    temperature: args.temperature,
    think: profile.think,
  };

  const records = [];
  const candidates = [];
  const midRunChecks = [];
  const rawIndex = [];
  let status = 'completed';
  let stopReason = { code: 'completed' };
  const failureKind = { budget: 'not_run_budget', guard: 'not_run_resource_guard_midrun', unload: 'not_run_unload_not_verified' };
  let notRunVerdict = failureKind.guard;
  let notRunDetail = null;

  for (let i = 0; i < plan.length; i += 1) {
    const sample = plan[i];
    const task = taskById(sample.taskId);

    if (i > 0) {
      // Mid-run safety floor between samples (model should be unloaded; /api/ps must be empty).
      // Bounded settle after unload before sampling (thresholds unchanged; see MIDRUN_SETTLE_MS).
      if (MIDRUN_SETTLE_MS > 0) await sleep(MIDRUN_SETTLE_MS);
      const snap = await collectSnapshot({ baseUrl: args.baseUrl, model, phase: `midrun-before-${sample.sampleId}`, measureIdle: false });
      const ollamaRssBeforeNextSample = listOllamaProcesses().reduce((a, p) => a + p.rssBytes, 0);
      const floor = evaluateMidRunFloor(snap, model, preflight);
      midRunChecks.push({
        beforeSampleId: sample.sampleId,
        ordinal: sample.ordinal,
        at: snap.at,
        settleMs: MIDRUN_SETTLE_MS,
        availableMemoryGiB: snap.availableMemoryGiB,
        pressureFreePercent: snap.memoryPressureFreePercent,
        loadPerCore: snap.loadPerCore,
        cpuIdlePercent: snap.cpuIdlePercent,
        compressorGiB: snap.compressorGiB ?? null,
        freeGiB: typeof snap.freeBytes === 'number' ? round(snap.freeBytes / GiB, 2) : null,
        inactiveGiB: typeof snap.inactiveBytes === 'number' ? round(snap.inactiveBytes / GiB, 2) : null,
        ollamaRssBeforeNextSample,
        swapUsedBytes: snap.swapUsedBytes,
        swapGrowthBytes: typeof snap.swapUsedBytes === 'number' && typeof preflight.swapUsedBytes === 'number' ? snap.swapUsedBytes - preflight.swapUsedBytes : null,
        thermalWarningRecorded: snap.thermalWarningRecorded,
        ollamaPsEmpty: snap.ollamaPsEmpty,
        blocked: floor.blocked,
        reasons: floor.reasons.map((r) => r.code),
      });
      if (floor.blocked) {
        status = 'partial_execution';
        stopReason = { code: 'resource_guard_midrun', detail: floor.reasons.map((r) => r.code), beforeSampleId: sample.sampleId, reasons: floor.reasons };
        notRunVerdict = failureKind.guard;
        notRunDetail = floor.reasons.map((r) => r.code);
        break;
      }
    }

    const plannedTimeout = Math.round(task.timeoutMs * profile.timeoutFactor);
    const remaining = budgetDeadline - Date.now();
    if (remaining < plannedTimeout + 30000) {
      status = 'partial_execution';
      stopReason = { code: 'budget_exhausted', remainingMs: remaining, requiredMs: plannedTimeout + 30000, beforeSampleId: sample.sampleId };
      notRunVerdict = failureKind.budget;
      notRunDetail = 'budget_exhausted';
      break;
    }

    const rec = await executeSample({ task, cfg, sample, profile, budgetDeadline });

    // Persist raw output + per-sample evidence immediately (journal-style), then strip text.
    const rawFile = path.join(rawDir, `${sample.sampleId}.txt`);
    writeFileSync(rawFile, rec.finalText ?? '');
    const rawEntry = {
      sampleId: sample.sampleId,
      file: relFromRepo(rawFile),
      chars: rec.responseChars,
      sha256: rec.responseSha256,
    };
    let thinkingFile = null;
    if (rec.thinkingText && rec.thinkingText.length > 0) {
      thinkingFile = path.join(rawDir, `${sample.sampleId}.thinking.txt`);
      writeFileSync(thinkingFile, rec.thinkingText);
      rawEntry.thinkingFile = relFromRepo(thinkingFile);
      rawEntry.thinkingChars = rec.thinkingChars;
      rawEntry.thinkingSha256 = rec.thinkingSha256;
    }
    rawIndex.push(rawEntry);

    const publicRec = stripOutputText(rec);
    publicRec.responseRef = rawEntry.file;
    if (thinkingFile) publicRec.thinkingRef = rawEntry.thinkingFile;
    publicRec.evidenceRef = `${evidenceDirRel}/${DEFAULT_SAMPLES_SUBDIR}/${sample.sampleId}.json`;
    writeFileSync(path.join(samplesDir, `${sample.sampleId}.json`), JSON.stringify(publicRec, null, 2) + '\n');

    records.push(publicRec);
    candidates.push(toCandidateObservation(publicRec, { gitHead: head, evidenceDirRel }));

    const cumulative = candidates.filter((c) => c.taskClass === sample.taskClass);
    console.error(`[r252 ${sample.ordinal}/${plan.length}] ${sample.sampleId}: ${rec.verdict} ${rec.checksPassed}/${rec.checksTotal} (${rec.wallMs} ms, out ${rec.metrics.outputTokens ?? '?'} tok, done=${rec.doneReason ?? '?'}) | ${sample.taskClass} ${cumulative.filter((c) => c.passed).length}/${cumulative.length}`);

    if (!rec.unload || rec.unload.empty !== true) {
      status = 'partial_execution';
      stopReason = { code: 'unload_not_verified', afterSampleId: sample.sampleId, detail: rec.unload };
      notRunVerdict = failureKind.unload;
      notRunDetail = 'unload_not_verified';
      break;
    }
  }

  // Remaining samples after a mid-run stop are explicitly not_run (never observations).
  const executedIds = new Set(records.map((r) => r.sampleId));
  for (const sample of plan) {
    if (executedIds.has(sample.sampleId)) continue;
    const rec = notRunSampleRecord(taskById(sample.taskId), sample, notRunVerdict);
    rec.notRunDetail = notRunDetail;
    records.push(rec);
  }

  // Final unload verification + after-run snapshot (does not load anything).
  const finalUnload = await unloadAndVerify({ baseUrl: args.baseUrl, model });
  const afterRun = await collectSnapshot({ baseUrl: args.baseUrl, model, phase: 'afterRun', measureIdle: true });
  const baselineAfterUnload = listOllamaProcesses().reduce((a, p) => a + p.rssBytes, 0);

  // Pure ledger simulation over the default policy (NOT persisted as trusted evidence).
  const simulatedAtMs = Date.now();
  const simulatedAt = new Date(simulatedAtMs).toISOString();
  const ledgerReport = simulateLedger({ candidates, now: simulatedAtMs });
  const classSummaries = summarizeClasses({ plan, records, candidates, ledgerReport });
  const executedCount = candidates.length;
  const passedCount = candidates.filter((c) => c.passed === true).length;
  const verdict = buildR252Verdict({ status, classes: classSummaries, executed: executedCount, planned: plan.length });

  const failedUnloads = records.filter((r) => r.executed && r.unload && r.unload.empty !== true).map((r) => r.sampleId);
  const resourceOf = (key, mode) => {
    const vals = candidates.map((c) => c.resources?.[key]).filter((x) => typeof x === 'number');
    if (vals.length === 0) return null;
    return mode === 'min' ? Math.min(...vals) : Math.max(...vals);
  };

  const runRecord = {
    ...baseRecord,
    selfTest: selfTestSummary,
    status,
    runWindow: { startedAt, endedAt: nowIso(), durationMs: Date.now() - startedMs, budgetMs: args.budgetMs },
    resourceGuard: {
      profileName: model,
      policy: profile,
      preflight,
      initialEvaluation: guard,
      midRunChecks,
      finalUnload,
      afterRun,
      showSummary,
      note: 'Ollama runtime and models are shared with the user: the guard refuses to run when /api/ps is non-empty; only gpt-oss:20b is loaded by this run (keep_alive=0) and unloaded after every sample. No other model or process is inspected beyond generic load/memory counters and Ollama-named processes.',
    },
    samples: records,
    summary: {
      planned: plan.length,
      executed: executedCount,
      passed: passedCount,
      failed: executedCount - passedCount,
      notRun: plan.length - executedCount,
      strictObservations: executedCount,
    },
    resourceTelemetry: {
      sampledIntervalMs: 600,
      baselineOllamaRssBytes,
      baselineProcs: baselineProcs.length,
      harnessPeakRssBytes: Math.max(process.memoryUsage().rss, ...candidates.map((c) => c.resources?.harnessPeakRssBytes || 0)),
      harnessBaselineRssBytes: baselineHarnessRssBytes,
      ollamaRssAfterUnloadBytes: baselineAfterUnload,
      peakOllamaRssBytesAcrossSamples: resourceOf('peakOllamaRssBytes', 'max') ?? baselineOllamaRssBytes,
      peakDeltaRssBytesAcrossSamples: resourceOf('deltaRssBytes', 'max') ?? 0,
      peakRunnerRssBytesAcrossSamples: Math.max(0, ...candidates.map((c) => c.resources?.peakProcess?.rssBytes || 0)),
      minAvailableMemoryGiB: resourceOf('minAvailableMemoryGiB', 'min'),
      minPressureFreePercent: resourceOf('minPressureFreePercent', 'min'),
      maxCompressorGiB: resourceOf('peakCompressorGiB', 'max'),
      maxSwapGrowthBytes: resourceOf('swapGrowthBytes', 'max'),
      beforeRunAvailableMemoryGiB: preflight.availableMemoryGiB,
      afterRunAvailableMemoryGiB: afterRun.availableMemoryGiB,
      beforeRunLoadPerCore: preflight.loadPerCore,
      afterRunLoadPerCore: afterRun.loadPerCore,
      beforeRunPressureFreePercent: preflight.memoryPressureFreePercent,
      afterRunPressureFreePercent: afterRun.memoryPressureFreePercent,
      beforeRunSwapUsedBytes: preflight.swapUsedBytes ?? null,
      afterRunSwapUsedBytes: afterRun.swapUsedBytes ?? null,
    },
    rawOutputs: { dir: `${evidenceDirRel}/${DEFAULT_RAW_SUBDIR}/${slug}`, count: rawIndex.length, index: rawIndex },
    verdict,
    stopReason,
    ledgerSimulation: {
      simulatedAt,
      advisoryOnly: true,
      persistedTrustedEvidence: false,
      policy: ledgerReport.policy,
      qualifiedTaskClasses: ledgerReport.qualifiedTaskClasses,
      qualifiedQualityTiers: ledgerReport.qualifiedQualityTiers,
      byStatus: ledgerReport.byStatus,
      summary: ledgerReport.summary,
      counts: ledgerReport.counts,
    },
    limitations: limitationsForR252(profile),
  };
  writeFileSync(outPath, JSON.stringify(runRecord, null, 2) + '\n');

  // Raw output index.
  writeFileSync(path.join(rawDir, 'index.json'), JSON.stringify({ model, runAt: runRecord.runWindow, rawOutputs: rawIndex }, null, 2) + '\n');
  // Model metadata captured from real loopback `ollama show`/tags + pins/manifest.
  const modelMetadataDoc = {
    schema: 'shall.localAIQualityModelMetadataCandidate.v1',
    collectedAt: nowIso(),
    note: 'Real metadata for the w889 quality-store builder; NOT a trusted evidence envelope. weightsBytes is the installed manifest model layer size; contextTokensPerSlot is the num_ctx exercised here (4096), not the declared 131072 metadata maximum.',
    model: {
      id: meta.id,
      digest: meta.digest,
      digestSource: 'EXPECTED_DIGESTS pin scripts/local/local-model-inventory-r249.mjs == live /api/tags digest',
      weightsBytes: meta.weightsBytes,
      weightsBytesSource: meta.weightsBytesSource,
      sizeBytes: meta.sizeBytes,
      sizeBytesSource: meta.sizeBytesSource,
      parameterCount: meta.parameterCount,
      parameterSize: meta.parameterSize,
      quantization: meta.quantization,
      family: meta.family,
      architecture: meta.architecture,
      contextLengthMetadata: meta.contextLengthMetadata,
      contextTokensPerSlot: meta.contextTokensPerSlot,
      capabilities: [...meta.capabilities],
      thinking: { ...meta.thinking, values: [...meta.thinking.values] },
      measuredParallelism: { ...meta.measuredParallelism, testedLevels: [...meta.measuredParallelism.testedLevels] },
      manifestLayersBytes: {
        model: 13793422816,
        template: 7240,
        license: 11353,
        params: 18,
        manifest: 1051,
        sumObserved: 13793442478,
      },
      sources: {
        pins: 'scripts/local/local-model-inventory-r249.mjs',
        inventory: 'reports/evidence/local-model-qualification-r249/inventory.json',
        liveTags: 'preflight snapshot /api/tags (size/modelDigest)',
        liveShow: showSummary,
      },
      oidcOrTrustedFlagsWritten: false,
    },
  };
  writeFileSync(path.join(evidenceDir, 'model-metadata.json'), JSON.stringify(modelMetadataDoc, null, 2) + '\n');

  // Candidate observations file (schema shall.localAIQualityObservationCandidate.v1).
  const candidateDoc = {
    schema: CANDIDATE_SCHEMA,
    kind: 'observationSet',
    generatedAt: nowIso(),
    task: TASK,
    note: 'CANDIDATE observations only — produced by the local r252 harness for the w889 quality-store pipeline; NOT trusted evidence, NOT persisted to any runtime quality file, no routing enabled. One candidate per executed strict sample; passed=true only when the w870 deterministic oracle verdict is "pass" (all checks passed).',
    model: {
      id: meta.id,
      digest: meta.digest,
      weightsBytes: meta.weightsBytes,
      sizeBytes: meta.sizeBytes,
      parameterCount: meta.parameterCount,
      quantization: meta.quantization,
      contextTokensPerSlot: meta.contextTokensPerSlot,
      measuredParallelism: { ...meta.measuredParallelism, testedLevels: [...meta.measuredParallelism.testedLevels] },
    },
    harness: { name: 'qualify-local-models-r252.mjs', version: HARNESS_VERSION, gitHead: head, baseline: BASELINE },
    taskClassContract: {
      source: G1_TASK_CLASS_CONTRACT.source,
      modeToTaskClass: G1_TASK_CLASS_CONTRACT.modeToTaskClass,
      closedTaskClassVocabulary: [...G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary],
      riskTiers: G1_TASK_CLASS_CONTRACT.riskTiers,
    },
    counts: {
      observations: candidates.length,
      passed: passedCount,
      failed: executedCount - passedCount,
      byClass: classSummaries.reduce((acc, c) => { acc[c.taskClass] = { planned: c.planned, executed: c.executed, passed: c.passed, failed: c.failed }; return acc; }, {}),
    },
    observations: candidates,
  };
  writeFileSync(path.join(evidenceDir, 'candidate-observations.json'), JSON.stringify(candidateDoc, null, 2) + '\n');

  // Ledger simulation (pure evaluator output; SIMULATION ONLY — no trusted file).
  const ledgerSimDoc = {
    schema: LEDGER_SIMULATION_SCHEMA,
    simulatedAt,
    now: simulatedAtMs,
    simulationOnly: true,
    persistedTrustedEvidence: false,
    routingEnabled: false,
    note: 'SIMULATION ONLY: pure evaluateLocalModelQuality over the default LOCAL_MODEL_QUALITY_LEDGER_POLICY using candidate observations projected to ledger shape (one ledger observation per executed strict sample: passed=1|0, total=1, strict=true, tier=task-class risk tier). No shall.localAIQualityEvidence.v1 trusted file is written; nothing is enabled.',
    model: { id: meta.id, digest: meta.digest },
    projection: 'candidate -> ledger observation: id, modelId=candidate.model.id, modelDigest=candidate.model.digest, taskClass, tier=evidenceTier (task-class risk tier), passed=1|0, total=1, strict, harnessVersion, baseline, recordedAt=Date.parse(candidate.recordedAt), source=evidenceRef',
    policy: ledgerReport.policy,
    input: { observationCount: candidates.length },
    report: ledgerReport,
  };
  writeFileSync(path.join(evidenceDir, 'ledger-simulation.json'), JSON.stringify(ledgerSimDoc, null, 2) + '\n');

  // Summary file.
  const summary = {
    schema: SUMMARY_SCHEMA,
    task: TASK,
    generatedAt: nowIso(),
    harness: { name: 'qualify-local-models-r252.mjs', version: HARNESS_VERSION, gitHead: head, baseline: BASELINE },
    status,
    stopReason,
    model: {
      id: meta.id,
      digest: meta.digest,
      weightsBytes: meta.weightsBytes,
      sizeBytes: meta.sizeBytes,
      parameterCount: meta.parameterCount,
      parameterSize: meta.parameterSize,
      quantization: meta.quantization,
      family: meta.family,
      contextLengthMetadata: meta.contextLengthMetadata,
      contextTokensPerSlot: meta.contextTokensPerSlot,
      capabilities: [...meta.capabilities],
      thinking: { ...meta.thinking, values: [...meta.thinking.values] },
      measuredParallelism: { ...meta.measuredParallelism, testedLevels: [...meta.measuredParallelism.testedLevels] },
      liveShow: showSummary,
    },
    config: {
      samplesPerClass: args.samplesPerClass,
      classes: [...new Set(plan.map((s) => s.taskClass))],
      plannedSamples: plan.length,
      budgetMs: args.budgetMs,
      numCtx: args.numCtx,
      temperature: args.temperature,
      seedBase: args.seed,
      think: profile.think,
      keepAlive: 0,
      oneRequestAtATime: true,
    },
    runWindow: runRecord.runWindow,
    taskClassContract: {
      source: G1_TASK_CLASS_CONTRACT.source,
      modeToTaskClass: G1_TASK_CLASS_CONTRACT.modeToTaskClass,
      closedTaskClassVocabulary: [...G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary],
      riskTiers: G1_TASK_CLASS_CONTRACT.riskTiers,
    },
    sampling: {
      planned: plan.length,
      executed: executedCount,
      passed: passedCount,
      failed: executedCount - passedCount,
      notRun: plan.length - executedCount,
      strictObservations: executedCount,
    },
    classes: classSummaries,
    qualifiedByLedgerSimulation: classSummaries.filter((c) => c.ledgerSimulation?.qualified === true).map((c) => c.taskClass),
    notQualifiedByLedgerSimulation: classSummaries.filter((c) => c.ledgerSimulation?.qualified !== true).map((c) => ({ taskClass: c.taskClass, executed: c.executed, passed: c.passed, ledgerSimulation: c.ledgerSimulation })),
    ledgerSimulation: {
      file: `${evidenceDirRel}/ledger-simulation.json`,
      simulatedAt,
      policy: ledgerReport.policy,
      qualifiedTaskClasses: ledgerReport.qualifiedTaskClasses,
      qualifiedQualityTiers: ledgerReport.qualifiedQualityTiers,
      byStatus: ledgerReport.byStatus,
      summary: ledgerReport.summary,
      counts: ledgerReport.counts,
      advisoryOnly: true,
      persistedTrustedEvidence: false,
    },
    resourceGuard: {
      profileName: model,
      policy: profile,
      preflight: {
        at: preflight.at,
        loadPerCore: preflight.loadPerCore,
        cpuIdlePercent: preflight.cpuIdlePercent,
        availableMemoryGiB: preflight.availableMemoryGiB,
        memoryPressureFreePercent: preflight.memoryPressureFreePercent,
        swapUsedFraction: preflight.swapUsedFraction,
        swapUsedBytes: preflight.swapUsedBytes,
        thermalWarningRecorded: preflight.thermalWarningRecorded,
        ollamaPsEmpty: preflight.ollamaPsEmpty,
        modelDigest: preflight.modelDigest,
        modelSizeBytes: preflight.modelSizeBytes,
        ollamaVersion: preflight.ollamaVersion,
        blocked: guard.blocked,
        reasons: guard.reasons,
      },
      midRun: {
        checks: midRunChecks.length,
        blockedChecks: midRunChecks.filter((c) => c.blocked).length,
        allPsEmpty: midRunChecks.every((c) => c.ollamaPsEmpty === true),
        minAvailableMemoryGiB: midRunChecks.length ? Math.min(...midRunChecks.map((c) => c.availableMemoryGiB).filter((x) => typeof x === 'number')) : null,
        maxLoadPerCore: midRunChecks.length ? Math.max(...midRunChecks.map((c) => c.loadPerCore).filter((x) => typeof x === 'number')) : null,
        minPressureFreePercent: midRunChecks.length ? Math.min(...midRunChecks.map((c) => c.pressureFreePercent).filter((x) => typeof x === 'number')) : null,
        maxSwapGrowthBytes: midRunChecks.length ? Math.max(...midRunChecks.map((c) => c.swapGrowthBytes).filter((x) => typeof x === 'number')) : null,
      },
      finalUnload,
      afterRun: {
        at: afterRun.at,
        availableMemoryGiB: afterRun.availableMemoryGiB,
        loadPerCore: afterRun.loadPerCore,
        memoryPressureFreePercent: afterRun.memoryPressureFreePercent,
        swapUsedFraction: afterRun.swapUsedFraction,
        swapUsedBytes: afterRun.swapUsedBytes,
        thermalWarningRecorded: afterRun.thermalWarningRecorded,
        ollamaPsEmpty: afterRun.ollamaPsEmpty,
        loadedModels: afterRun.loadedModels,
      },
    },
    resourceTelemetry: runRecord.resourceTelemetry,
    unloadState: {
      afterEverySampleEmpty: failedUnloads.length === 0,
      failedUnloadSampleIds: failedUnloads,
      finalUnloadEmpty: finalUnload.empty === true,
      afterRunPsEmpty: afterRun.ollamaPsEmpty === true,
      loadedModelsAfterRun: afterRun.loadedModels,
    },
    artifacts: {
      run: `${evidenceDirRel}/${DEFAULT_RUNS_SUBDIR}/${slug}.json`,
      candidateObservations: `${evidenceDirRel}/candidate-observations.json`,
      ledgerSimulation: `${evidenceDirRel}/ledger-simulation.json`,
      modelMetadata: `${evidenceDirRel}/model-metadata.json`,
      rawDir: `${evidenceDirRel}/${DEFAULT_RAW_SUBDIR}/${slug}`,
      samplesDir: `${evidenceDirRel}/${DEFAULT_SAMPLES_SUBDIR}`,
    },
    trustedEvidenceWritten: false,
    routingEnabled: false,
    verdict,
    limitations: limitationsForR252(profile),
  };
  writeFileSync(path.join(evidenceDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');

  console.log(`[${model}] r252 ${status}: samples ${executedCount}/${plan.length}, pass ${passedCount}, fail ${executedCount - passedCount}, not_run ${plan.length - executedCount} | qualifiedByLedgerSimulation=[${summary.qualifiedByLedgerSimulation.join(', ')}] | peakRSS ${(runRecord.resourceTelemetry.peakOllamaRssBytesAcrossSamples / GiB).toFixed(2)} GiB (delta ${(runRecord.resourceTelemetry.peakDeltaRssBytesAcrossSamples / GiB).toFixed(2)} GiB) | minAvail ${runRecord.resourceTelemetry.minAvailableMemoryGiB} GiB | unloadEmpty=${finalUnload.empty}`);
  for (const c of classSummaries) console.log(`  ${c.taskClass.padEnd(22)} ${c.executed}/${c.planned} executed, pass ${c.passed}/${c.executed}, checks ${c.checksPassed}/${c.checksTotal}, ledger ${c.ledgerSimulation?.status ?? 'n/a'} (${c.ledgerSimulation?.reasonCodes?.join(',') ?? ''})`);
  console.log(`wrote ${relFromRepo(outPath)}`);
  return status === 'completed' ? EXIT.OK : EXIT.PARTIAL;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err); process.exitCode = 1; });
}
