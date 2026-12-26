#!/usr/bin/env node
// w890 / Round 252 — combine valid strict observations from multiple guarded r252 attempts
// into ONE candidate-observation set + ledger simulation + summary (candidate evidence only;
// never a trusted localAIQualityEvidence file, never enables routing).
//
// Why: the w870 resource guard is intentionally strict. A long single run can be stopped
// honestly by a mid-run guard breach (attempt-1: mid-run available memory; attempt-2:
// mid-run load/core 1.018). Each completed-before-stop strict sample is a real valid
// observation of the same model/digest, same w870/w795 oracles and same r252 harness
// provenance. Later guarded attempts (unique `--attempt-tag`, unique sample ids) can add
// observations for task classes that are still below the default ledger minSamples (16).
// This aggregator merges candidate observations from the selected attempt directories,
// de-duplicates/validates ids and identity, and re-runs the pure
// `evaluateLocalModelQuality` simulation over the default policy at the aggregation clock.
//
// Usage:
//   node scripts/local/qualify-local-models-r252-aggregate.mjs \
//     --evidence-dir=reports/evidence/local-model-qualification-r252 \
//     --attempts=attempt-2,attempt-3,...
//
// Exit codes: 0 combined written, 2 usage, 1 validation error.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANDIDATE_SCHEMA,
  SUMMARY_SCHEMA,
  LEDGER_SIMULATION_SCHEMA,
  HARNESS_VERSION,
  BASELINE,
  MODEL_ID,
  MODEL_METADATA,
  TASK,
  G1_TASK_CLASS_CONTRACT,
  RESULT_SUITE,
  TASK_CLASS_BY_TASK,
  DEFAULT_EVIDENCE_DIR,
  DEFAULT_RUNS_SUBDIR,
  MODEL_METADATA as META,
  aggregateObservations,
  simulateLedger,
  limitationsForR252,
} from './qualify-local-models-r252.mjs';
import { LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS } from '../../packages/shall-product/src/localModelQualityLedger.js';
import { profileFor, slugFor } from './qualify-local-models-r249.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SLUG = slugFor(MODEL_ID);
const GI = 1024 ** 3;

export function parseAggregateArgs(argv) {
  const args = {
    evidenceDir: path.join(REPO_ROOT, DEFAULT_EVIDENCE_DIR),
    attempts: null,
    help: false,
  };
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') { args.help = true; continue; }
    const m = /^--([a-z0-9-]+)=(.*)$/s.exec(raw);
    if (!m) throw new Error(`unknown argument: ${raw}`);
    const [, key, value] = m;
    switch (key) {
      case 'evidence-dir': args.evidenceDir = path.resolve(value); break;
      case 'attempts': args.attempts = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      default: throw new Error(`unknown option: --${key}`);
    }
  }
  if (args.attempts !== null && args.attempts.some((x) => !/^[a-zA-Z0-9._-]+$/.test(x))) throw new Error('--attempts accepts attempt directory names under <evidence-dir>/attempts/');
  return args;
}

function relFromRepo(absPath) {
  const rel = path.relative(REPO_ROOT, absPath);
  return (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : absPath).split(path.sep).join('/');
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function minOrNull(values) { return values.length ? Math.min(...values) : null; }
function maxOrNull(values) { return values.length ? Math.max(...values) : null; }
function sum(values) { return values.reduce((a, x) => a + x, 0); }

export function combineAttempts({ evidenceDir, attemptNames }) {
  if (!Array.isArray(attemptNames) || attemptNames.length === 0) throw new Error('at least one attempt directory is required');
  const attemptsRoot = path.join(evidenceDir, 'attempts');
  const attempts = [];
  const observations = [];
  const seenIds = new Map();
  const excluded = [];
  const discovered = existsSync(attemptsRoot)
    ? readdirSync(attemptsRoot).filter((n) => { try { return statSync(path.join(attemptsRoot, n)).isDirectory(); } catch { return false; } }).sort()
    : [];
  for (const name of discovered) {
    if (attemptNames.includes(name)) continue;
    const candidatePath = path.join(attemptsRoot, name, 'candidate-observations.json');
    let note = 'not selected for the combined candidate set';
    if (existsSync(candidatePath)) {
      try {
        const doc = readJson(candidatePath);
        if (doc.observations?.length === 1 && name === 'attempt-1') note = 'aborted attempt-1: its single pass is valid but its untagged sample id collides with attempt-2; excluded from the combined set (kept in attempts/attempt-1 as honest attempt record)';
        if ((doc.observations?.length ?? 0) === 0) note = 'no executed observations';
      } catch { /* keep generic note */ }
    } else if (existsSync(path.join(attemptsRoot, name, 'runs', `${SLUG}.json`))) {
      try {
        const run = readJson(path.join(attemptsRoot, name, 'runs', `${SLUG}.json`));
        if (run.status === 'resource_guard_blocked') {
          note = `preflight resource guard blocked (${(run.stopReason?.detail ?? []).join(', ') || 'guard'}); zero inference, no observations — kept as attempt record, not a candidate source`;
        } else {
          note = `attempt ended ${run.status} without candidate evidence; kept as attempt record`;
        }
      } catch { /* keep generic note */ }
    } else {
      note = 'cancelled / never launched before inference (no run record, logs only); kept as attempt log';
    }
    excluded.push({ name, dir: relFromRepo(path.join(attemptsRoot, name)), note });
  }

  for (const name of attemptNames) {
    const dir = path.join(attemptsRoot, name);
    const candFile = path.join(dir, 'candidate-observations.json');
    const runFile = path.join(dir, 'runs', `${SLUG}.json`);
    if (!existsSync(candFile)) throw new Error(`missing ${relFromRepo(candFile)}`);
    if (!existsSync(runFile)) throw new Error(`missing ${relFromRepo(runFile)}`);
    const candDoc = readJson(candFile);
    const run = readJson(runFile);
    if (candDoc.schema !== CANDIDATE_SCHEMA || candDoc.kind !== 'observationSet') throw new Error(`unexpected candidate schema in ${name}`);
    if (!Array.isArray(candDoc.observations) || candDoc.observations.length === 0) throw new Error(`${name} has no executed observations`);
    const attempt = {
      name,
      dir: relFromRepo(dir),
      attemptTag: run.attemptTag ?? candDoc.observations[0].attemptTag ?? null,
      status: run.status,
      stopReason: run.stopReason,
      runWindow: run.runWindow,
      planned: run.summary?.planned ?? null,
      executed: run.summary?.executed ?? candDoc.observations.length,
      passed: run.summary?.passed ?? null,
      failed: run.summary?.failed ?? null,
      notRun: run.summary?.notRun ?? null,
      classes: [...new Set(candDoc.observations.map((o) => o.taskClass))],
      harnessVersion: run.harness?.version ?? null,
      gitHead: run.harness?.gitHead ?? null,
      artifact: `${relFromRepo(dir)}/runs/${SLUG}.json`,
      unloadState: existsSync(path.join(dir, 'summary.json'))
        ? (readJson(path.join(dir, 'summary.json')).unloadState ?? null)
        : null,
      resourceTelemetry: run.resourceTelemetry ?? null,
    };
    attempts.push(attempt);
    for (const o of candDoc.observations) {
      if (seenIds.has(o.id)) throw new Error(`duplicate observation id ${o.id} across ${seenIds.get(o.id)} and ${name}; use unique --attempt-tag values or pass an explicit --attempts list`);
      seenIds.set(o.id, name);
      if (o.schema !== CANDIDATE_SCHEMA) throw new Error(`observation ${o.id} has unexpected schema`);
      const meta = META[MODEL_ID];
      if (o.model?.id !== meta.id || o.model?.digest !== meta.digest || o.modelId !== meta.id || o.modelDigest !== meta.digest) throw new Error(`observation ${o.id} model identity mismatch`);
      if (o.model?.weightsBytes !== meta.weightsBytes) throw new Error(`observation ${o.id} weightsBytes mismatch`);
      if (o.harnessVersion !== HARNESS_VERSION || o.baseline !== BASELINE) throw new Error(`observation ${o.id} harness provenance mismatch`);
      if (o.taskClass !== TASK_CLASS_BY_TASK[o.taskId]) throw new Error(`observation ${o.id} task class mapping mismatch`);
      if (o.riskTier !== LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[o.taskClass] || o.evidenceTier !== o.riskTier) throw new Error(`observation ${o.id} risk/evidence tier mismatch`);
      if (o.attemptTag !== null && o.attemptTag !== undefined && o.attemptTag !== attempt.attemptTag) throw new Error(`observation ${o.id} attemptTag mismatch`);
      observations.push(o);
    }
  }
  return { attempts, observations, excluded };
}

export function buildCombined({ evidenceDir, attemptNames, now = Date.now() }) {
  const { attempts, observations, excluded } = combineAttempts({ evidenceDir, attemptNames });
  const meta = MODEL_METADATA[MODEL_ID];
  const evidenceDirRel = relFromRepo(evidenceDir);
  const simulatedAt = new Date(now).toISOString();

  const ledgerReport = simulateLedger({ candidates: observations, now });
  const classes = RESULT_SUITE.map((cls) => {
    const cands = observations.filter((o) => o.taskClass === cls.taskClass);
    const agg = aggregateObservations(cands);
    const bucket = ledgerReport.classes.find((b) => b.taskClass === cls.taskClass);
    const byTask = cls.tasks.map((taskId) => {
      const tc = cands.filter((c) => c.taskId === taskId);
      const a = aggregateObservations(tc);
      return {
        taskId,
        checksPerObservation: tc[0]?.checksTotal ?? null,
        observations: a.observations,
        passed: a.passed,
        failed: a.failed,
        checksPassed: a.checksPassed,
        checksTotal: a.checksTotal,
        verdicts: a.verdicts,
      };
    });
    return {
      taskClass: cls.taskClass,
      riskTier: cls.riskTier,
      g1ClassifyRunMode: cls.g1ClassifyRunMode,
      inG1ClassifyRunModes: cls.inG1ClassifyRunModes,
      mappedTasks: [...cls.tasks],
      observations: agg.observations,
      passed: agg.passed,
      failed: agg.failed,
      passRate: agg.passRate,
      checksPassed: agg.checksPassed,
      checksTotal: agg.checksTotal,
      verdicts: agg.verdicts,
      doneReasons: agg.doneReasons,
      wallMs: agg.wallMs,
      outputTokens: agg.outputTokens,
      resources: agg.resources,
      byTask,
      ledgerSimulation: bucket ? {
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
      } : null,
      qualification: bucket && bucket.status === 'qualified'
        ? 'QUALIFIED_UNDER_DEFAULT_LEDGER_POLICY_SIMULATION'
        : `NOT_QUALIFIED_${(bucket?.status ?? 'insufficient_data').toUpperCase()}`,
    };
  });
  const passed = observations.filter((o) => o.passed === true).length;
  const executed = observations.length;
  const res = observations.map((o) => o.resources || {});
  const resourceTelemetry = {
    peakOllamaRssBytesAcrossSamples: maxOrNull(res.map((r) => r.peakOllamaRssBytes).filter((x) => typeof x === 'number')),
    peakDeltaRssBytesAcrossSamples: maxOrNull(res.map((r) => r.deltaRssBytes).filter((x) => typeof x === 'number')),
    peakRunnerRssBytesAcrossSamples: maxOrNull(res.map((r) => r.peakProcess?.rssBytes).filter((x) => typeof x === 'number')),
    harnessPeakRssBytes: maxOrNull(res.map((r) => r.harnessPeakRssBytes).filter((x) => typeof x === 'number')),
    minAvailableMemoryGiB: minOrNull(res.map((r) => r.minAvailableMemoryGiB).filter((x) => typeof x === 'number')),
    minPressureFreePercent: minOrNull(res.map((r) => r.minPressureFreePercent).filter((x) => typeof x === 'number')),
    maxCompressorGiB: maxOrNull(res.map((r) => r.peakCompressorGiB).filter((x) => typeof x === 'number')),
    maxSwapGrowthBytes: maxOrNull(res.map((r) => r.swapGrowthBytes).filter((x) => typeof x === 'number')),
    attempts: attempts.map((a) => ({ name: a.name, ...(a.resourceTelemetry ?? {}) })),
  };
  const unloadState = {
    allAttemptsUnloadVerified: attempts.every((a) => a.unloadState && a.unloadState.afterEverySampleEmpty === true && a.unloadState.finalUnloadEmpty === true && a.unloadState.afterRunPsEmpty === true),
    attempts: attempts.map((a) => ({
      name: a.name,
      afterEverySampleEmpty: a.unloadState?.afterEverySampleEmpty ?? null,
      failedUnloadSampleIds: a.unloadState?.failedUnloadSampleIds ?? null,
      finalUnloadEmpty: a.unloadState?.finalUnloadEmpty ?? null,
      afterRunPsEmpty: a.unloadState?.afterRunPsEmpty ?? null,
    })),
  };
  const qualified = classes.filter((c) => c.ledgerSimulation?.qualified === true).map((c) => c.taskClass);
  const notQualified = classes.filter((c) => c.ledgerSimulation?.qualified !== true);
  const verdict = {
    code: 'COMBINED_REPEATED_STRICT_SAMPLING',
    text: `${executed} valid strict observations combined from ${attempts.length} guarded r252 attempt(s) for ${MODEL_ID} (${passed} pass, ${executed - passed} fail). Per class: ${classes.map((c) => `${c.taskClass}: ${c.observed ?? c.observations} obs, ${c.passed} pass, checks ${c.checksPassed}/${c.checksTotal}, ledger ${c.ledgerSimulation?.status ?? 'n/a'}`).join('; ')}. Qualified under default ledger policy simulation: ${qualified.length ? qualified.join(', ') : 'none'}.${notQualified.length ? ` Not qualified: ${notQualified.map((c) => `${c.taskClass} (${c.ledgerSimulation?.status ?? 'n/a'})`).join(', ')}.` : ''}`,
    routingRecommendation: 'No routing change and no automatic enablement. Candidate observations are inputs for the w889 quality-store pipeline under separate ownership; no trusted evidence file was written and no model is enabled by this run.',
  };

  const candidateDoc = {
    schema: CANDIDATE_SCHEMA,
    kind: 'observationSet',
    generatedAt: simulatedAt,
    task: TASK,
    note: 'CANDIDATE observations only — combined from guarded r252 attempts for the w889 quality-store pipeline; NOT trusted evidence, NOT persisted to any runtime quality file, no routing enabled. One candidate per executed strict sample; passed=true only when the w870 deterministic oracle verdict is "pass" (all checks passed).',
    combinedFrom: attempts.map((a) => ({ name: a.name, dir: a.dir, status: a.status, stopReason: a.stopReason, runWindow: a.runWindow, executed: a.executed, artifact: a.artifact })),
    excludedAttempts: excluded,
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
    harness: { name: 'qualify-local-models-r252.mjs', version: HARNESS_VERSION, baseline: BASELINE },
    taskClassContract: {
      source: G1_TASK_CLASS_CONTRACT.source,
      modeToTaskClass: G1_TASK_CLASS_CONTRACT.modeToTaskClass,
      closedTaskClassVocabulary: [...G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary],
      riskTiers: G1_TASK_CLASS_CONTRACT.riskTiers,
    },
    counts: {
      observations: observations.length,
      passed,
      failed: executed - passed,
      byClass: classes.reduce((acc, c) => { acc[c.taskClass] = { observations: c.observations, passed: c.passed, failed: c.failed }; return acc; }, {}),
    },
    observations,
  };

  const ledgerSimDoc = {
    schema: LEDGER_SIMULATION_SCHEMA,
    simulatedAt,
    now,
    simulationOnly: true,
    persistedTrustedEvidence: false,
    routingEnabled: false,
    note: 'SIMULATION ONLY: pure evaluateLocalModelQuality over the default LOCAL_MODEL_QUALITY_LEDGER_POLICY using combined candidate observations projected to ledger shape (one ledger observation per executed strict sample: passed=1|0, total=1, strict=true, tier=task-class risk tier). No shall.localAIQualityEvidence.v1 trusted file is written; nothing is enabled.',
    model: { id: meta.id, digest: meta.digest },
    projection: 'candidate -> ledger observation: id, modelId=candidate.model.id, modelDigest=candidate.model.digest, taskClass, tier=evidenceTier (task-class risk tier), passed=1|0, total=1, strict, harnessVersion, baseline, recordedAt=Date.parse(candidate.recordedAt), source=evidenceRef',
    policy: ledgerReport.policy,
    input: { observationCount: observations.length },
    report: ledgerReport,
  };

  const aggregateRun = {
    schema: 'shall.local-model-qualification-r252-aggregate.v1',
    generatedAt: simulatedAt,
    task: TASK,
    harness: { name: 'qualify-local-models-r252-aggregate.mjs', version: HARNESS_VERSION, baseline: BASELINE },
    model: { id: meta.id, digest: meta.digest, weightsBytes: meta.weightsBytes, contextTokensPerSlot: meta.contextTokensPerSlot, measuredParallelism: meta.measuredParallelism, parameterCount: meta.parameterCount, quantization: meta.quantization },
    attempts,
    excludedAttempts: excluded,
    combined: { observations: observations.length, passed, failed: executed - passed, observationIds: observations.map((o) => o.id) },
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
    resourceTelemetry,
    unloadState,
    verdict,
    limitations: limitationsForR252(profileFor(MODEL_ID)),
  };

  const summary = {
    schema: SUMMARY_SCHEMA,
    kind: 'combinedMultiAttempt',
    task: TASK,
    generatedAt: simulatedAt,
    harness: { name: 'qualify-local-models-r252.mjs', version: HARNESS_VERSION, baseline: BASELINE },
    status: 'combined',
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
    },
    config: {
      samplesPerClassTarget: 16,
      classes: [...new Set(observations.map((o) => o.taskClass))],
      numCtx: 4096,
      temperature: 0,
      seedBase: 795,
      think: 'low',
      keepAlive: 0,
      oneRequestAtATime: true,
      attemptTags: attempts.map((a) => a.attemptTag),
    },
    attempts,
    excludedAttempts: excluded,
    sampling: {
      observations: observations.length,
      passed,
      failed: executed - passed,
      attemptCount: attempts.length,
      byClass: classes.reduce((acc, c) => { acc[c.taskClass] = { observations: c.observations, passed: c.passed, failed: c.failed, passRate: c.passRate }; return acc; }, {}),
    },
    taskClassContract: {
      source: G1_TASK_CLASS_CONTRACT.source,
      modeToTaskClass: G1_TASK_CLASS_CONTRACT.modeToTaskClass,
      closedTaskClassVocabulary: [...G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary],
      riskTiers: G1_TASK_CLASS_CONTRACT.riskTiers,
    },
    classes,
    qualifiedByLedgerSimulation: qualified,
    notQualifiedByLedgerSimulation: notQualified.map((c) => ({ taskClass: c.taskClass, observations: c.observations, passed: c.passed, ledgerSimulation: c.ledgerSimulation })),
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
    resourceTelemetry,
    unloadState,
    artifacts: {
      candidateObservations: `${evidenceDirRel}/candidate-observations.json`,
      ledgerSimulation: `${evidenceDirRel}/ledger-simulation.json`,
      aggregateRun: `${evidenceDirRel}/${DEFAULT_RUNS_SUBDIR}/aggregate.json`,
      attemptsRoot: `${evidenceDirRel}/attempts`,
    },
    trustedEvidenceWritten: false,
    routingEnabled: false,
    verdict,
    limitations: limitationsForR252(profileFor(MODEL_ID)),
  };

  return { candidateDoc, ledgerSimDoc, aggregateRun, summary, ledgerReport, attempts, observations, classes };
}

async function main() {
  let args;
  try {
    args = parseAggregateArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  if (args.help) {
    console.log('Usage: node scripts/local/qualify-local-models-r252-aggregate.mjs [--evidence-dir=<dir>] [--attempts=attempt-2,attempt-3,...]');
    return 0;
  }
  const evidenceDir = args.evidenceDir;
  const attemptsRoot = path.join(evidenceDir, 'attempts');
  if (!existsSync(attemptsRoot)) { console.error(`no attempts directory: ${relFromRepo(attemptsRoot)}`); return 1; }
  const discovered = readdirSync(attemptsRoot).filter((n) => { try { return statSync(path.join(attemptsRoot, n)).isDirectory(); } catch { return false; } }).sort();
  const attemptNames = args.attempts ?? discovered;
  let built;
  try {
    built = buildCombined({ evidenceDir, attemptNames });
  } catch (err) {
    console.error(err.message);
    return 1;
  }
  const { candidateDoc, ledgerSimDoc, aggregateRun, summary, ledgerReport, classes } = { ...built, classes: built.classes };
  mkdirSync(path.join(evidenceDir, DEFAULT_RUNS_SUBDIR), { recursive: true });
  writeFileSync(path.join(evidenceDir, 'candidate-observations.json'), JSON.stringify(candidateDoc, null, 2) + '\n');
  writeFileSync(path.join(evidenceDir, 'ledger-simulation.json'), JSON.stringify(ledgerSimDoc, null, 2) + '\n');
  writeFileSync(path.join(evidenceDir, DEFAULT_RUNS_SUBDIR, 'aggregate.json'), JSON.stringify(aggregateRun, null, 2) + '\n');
  writeFileSync(path.join(evidenceDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`combined ${candidateDoc.observations.length} observations from ${built.attempts.length} attempt(s): pass ${candidateDoc.counts.passed}, fail ${candidateDoc.counts.failed}`);
  for (const c of classes) console.log(`  ${c.taskClass.padEnd(22)} ${c.observations}/${16} obs, pass ${c.passed}/${c.observations}, checks ${c.checksPassed}/${c.checksTotal}, ledger ${c.ledgerSimulation?.status ?? 'n/a'} (${c.ledgerSimulation?.reasonCodes?.join(',') ?? ''})`);
  console.log(`qualifiedByLedgerSimulation=[${ledgerReport.qualifiedTaskClasses.join(', ')}] | wrote ${relFromRepo(evidenceDir)}/summary.json`);
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err); process.exitCode = 1; });
}
