// W890 — P0 Wave A G2: bounded repeated strict qualification sampling for gpt-oss:20b (Round 252, tree tree-5b69afa374319480).
//
// Inference-free tests for the new r252 runner: pure plan/mapping/guard/ledger logic and
// (when present) committed-evidence consistency. No Ollama request, no model load, no
// network, no application/runtime code is exercised here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
  G1_TASK_CLASS_CONTRACT,
  RESULT_SUITE,
  TASK_CLASS_BY_TASK,
  DEFAULT_EVIDENCE_DIR,
  buildSamplePlan,
  validateResultSuite,
  toLedgerObservation,
  simulateLedger,
  aggregateObservations,
  summarizeClasses,
  buildR252Verdict,
  parseR252Args,
  runR252SelfTest,
} from '../../../scripts/local/qualify-local-models-r252.mjs';
import {
  evaluateLocalModelQuality,
  LOCAL_MODEL_QUALITY_LEDGER_POLICY,
  LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS,
} from '../../../packages/shall-product/src/localModelQualityLedger.js';
import { SUITE } from '../../../scripts/local/qualify-local-models-r249.mjs';
import { EXPECTED_DIGESTS } from '../../../scripts/local/local-model-inventory-r249.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const EVIDENCE_DIR = path.join(REPO_ROOT, DEFAULT_EVIDENCE_DIR);

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function syntheticCandidate(overrides = {}) {
  const taskClass = overrides.taskClass ?? 'repo_summary';
  const idx = String(overrides.index ?? 1).padStart(2, '0');
  const passed = overrides.passed !== false;
  const meta = MODEL_METADATA[MODEL_ID];
  return {
    schema: CANDIDATE_SCHEMA,
    id: `r252-${taskClass}-synthetic-${idx}`,
    sampleId: `r252-${taskClass}-synthetic-${idx}`,
    taskClass,
    riskTier: LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass],
    evidenceTier: overrides.evidenceTier ?? LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass],
    taskId: overrides.taskId ?? 'repo-understanding',
    strict: overrides.strict !== false,
    passed,
    verdict: passed ? 'pass' : (overrides.verdict ?? 'fail'),
    checksPassed: passed ? 8 : 0,
    checksTotal: 8,
    recordedAt: overrides.recordedAt ?? new Date(Date.UTC(2026, 11, 26, 12, 0, 0) + Number(idx) * 1000).toISOString(),
    model: { id: MODEL_ID, digest: overrides.modelDigest ?? meta.digest },
    modelId: MODEL_ID,
    modelDigest: overrides.modelDigest ?? meta.digest,
    harnessVersion: overrides.harnessVersion ?? HARNESS_VERSION,
    baseline: overrides.baseline ?? BASELINE,
    evidenceRef: `synthetic/${idx}.json`,
  };
}

test('r252 RESULT suite maps all 11 w870 tasks exactly once to the six closed-vocabulary G1/ledger task classes', () => {
  const v = validateResultSuite();
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.equal(SUITE.length, 11);
  assert.equal(v.mappedTasks, 11);
  assert.equal(RESULT_SUITE.length, 6);
  assert.deepEqual(RESULT_SUITE.map((c) => c.taskClass).sort(), [...G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary].sort());
  for (const cls of RESULT_SUITE) {
    assert.equal(cls.riskTier, LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[cls.taskClass], `risk tier mismatch for ${cls.taskClass}`);
    assert.ok(cls.tasks.length >= 1);
  }
  assert.equal(TASK_CLASS_BY_TASK['repo-understanding'], 'repo_summary');
  assert.equal(TASK_CLASS_BY_TASK.documentation, 'docs_prep');
  assert.equal(TASK_CLASS_BY_TASK['independent-review'], 'review_prep');
  assert.equal(TASK_CLASS_BY_TASK['code-generation'], 'codegen');
  assert.equal(TASK_CLASS_BY_TASK.refactoring, 'codegen');
  assert.equal(TASK_CLASS_BY_TASK.debugging, 'codegen');
  assert.equal(TASK_CLASS_BY_TASK['test-generation'], 'codegen');
  assert.equal(TASK_CLASS_BY_TASK['structured-json'], 'structured_extraction');
  assert.equal(TASK_CLASS_BY_TASK['context-compression'], 'structured_extraction');
  assert.equal(TASK_CLASS_BY_TASK['ar-mixed-extraction'], 'structured_extraction');
  assert.equal(TASK_CLASS_BY_TASK['tool-calling'], 'tool_driving');
  // W876 classifyRun modes covered by the first four classes.
  assert.deepEqual(G1_TASK_CLASS_CONTRACT.modeToTaskClass, {
    ask: 'repo_summary', plan: 'docs_prep', review: 'review_prep', 'execute/autonomous local coding': 'codegen',
  });
  assert.deepEqual(RESULT_SUITE.filter((c) => c.inG1ClassifyRunModes).map((c) => c.taskClass), ['repo_summary', 'docs_prep', 'review_prep', 'codegen']);
});

test('r252 sample plan is deterministic: 16 per class, 96 total, unique ids, seeds 795..890, class-major with primary classes first', () => {
  const plan = buildSamplePlan({ samplesPerClass: 16, baseSeed: 795 });
  assert.deepEqual(plan, buildSamplePlan({ samplesPerClass: 16, baseSeed: 795 }));
  assert.equal(plan.length, 96);
  for (const cls of RESULT_SUITE) assert.equal(plan.filter((s) => s.taskClass === cls.taskClass).length, 16);
  assert.equal(new Set(plan.map((s) => s.sampleId)).size, 96);
  assert.equal(plan[0].seed, 795);
  assert.equal(plan[95].seed, 890);
  assert.ok(plan.every((s, i) => s.ordinal === i + 1 && s.seed === 795 + i && s.attempt === 1));
  assert.ok(plan.slice(0, 64).every((s) => RESULT_SUITE.find((c) => c.taskClass === s.taskClass).inG1ClassifyRunModes));
  assert.ok(plan.slice(64).every((s) => !RESULT_SUITE.find((c) => c.taskClass === s.taskClass).inG1ClassifyRunModes));
  const codegen = {};
  for (const s of plan.filter((x) => x.taskClass === 'codegen')) codegen[s.taskId] = (codegen[s.taskId] || 0) + 1;
  assert.deepEqual(codegen, { 'code-generation': 4, refactoring: 4, debugging: 4, 'test-generation': 4 });
  const extraction = {};
  for (const s of plan.filter((x) => x.taskClass === 'structured_extraction')) extraction[s.taskId] = (extraction[s.taskId] || 0) + 1;
  assert.deepEqual(extraction, { 'structured-json': 6, 'context-compression': 5, 'ar-mixed-extraction': 5 });
  // One task per sample, strict oracle check counts known from the unchanged w870 suite.
  for (const s of plan) {
    const task = SUITE.find((t) => t.id === s.taskId);
    assert.ok(task, `unknown task ${s.taskId}`);
    assert.equal(s.checksTotal, task.checkNames.length);
  }
  // Subset selection preserves deterministic ordering.
  const subset = buildSamplePlan({ samplesPerClass: 2, baseSeed: 795, classes: ['codegen'] });
  assert.equal(subset.length, 2);
  assert.deepEqual(subset.map((s) => s.taskId), ['code-generation', 'refactoring']);
});

test('r252 uses the unchanged w870 gpt-oss:20b guard contract (preflight and mid-run floors)', () => {
  const p = MODEL_METADATA[MODEL_ID];
  assert.equal(p.digest, EXPECTED_DIGESTS['gpt-oss:20b']);
  assert.equal(p.weightsBytes, 13793422816);
  assert.equal(p.sizeBytes, 13793441566);
  assert.equal(p.contextTokensPerSlot, 4096);
  assert.equal(p.contextLengthMetadata, 131072);
  assert.equal(p.measuredParallelism.maxConcurrent, 1);
  assert.deepEqual([...p.measuredParallelism.testedLevels], [1]);
  assert.equal(p.thinking.exercised, 'low');
});

test('r252 pure self-test passes: w870/w795 gold-bad oracles, guard cases, plan and ledger simulation cases', () => {
  const st = runR252SelfTest();
  assert.equal(st.ok, true, st.checks.filter((c) => !c.pass).map((c) => c.name).join(', '));
  assert.equal(st.w870.ok, true);
  assert.ok(st.checksPassed >= 43);
  assert.equal(st.checksPassed, st.checksTotal);
  const names = new Set(st.checks.map((c) => c.name));
  for (const required of [
    'result_suite_maps_every_w870_task_exactly_once',
    'plan_seeds_deterministic_795_plus_index',
    'gpt_oss_profile_matches_guard_contract',
    'midrun_blocks_swap_growth_above_512_mib',
    'simulation_16_of_16_qualifies_only_its_class',
    'simulation_15_of_16_qualifies_at_90pct_boundary',
    'simulation_14_of_16_is_unqualified_below_90pct',
    'simulation_15_samples_is_insufficient_data',
    'simulation_wrong_digest_never_qualifies',
    'simulation_low_evidence_tier_cannot_qualify_high_risk_codegen',
  ]) assert.ok(names.has(required), `missing self-test check ${required}`);
});

test('r252 ledger simulation: default policy 16 samples / 90% / 7d age / strict only; one unit per strict sample', () => {
  const policy = LOCAL_MODEL_QUALITY_LEDGER_POLICY;
  assert.equal(policy.minSamples, 16);
  assert.equal(policy.minPassRate, 0.9);
  assert.equal(policy.maxAgeMs, 7 * 24 * 3600 * 1000);
  assert.equal(policy.qualificationTtlMs, 24 * 3600 * 1000);
  assert.equal(policy.requireStrict, true);
  const now = Date.UTC(2026, 11, 26, 12, 10, 0);

  const full = Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'repo_summary' }));
  const proj = toLedgerObservation(full[0]);
  assert.equal(proj.total, 1);
  assert.equal(proj.passed, 1);
  assert.equal(proj.strict, true);
  assert.equal(proj.taskClass, 'repo_summary');
  assert.equal(proj.tier, 'low');
  assert.equal(proj.modelId, MODEL_ID);
  assert.equal(proj.modelDigest, EXPECTED_DIGESTS['gpt-oss:20b']);
  assert.equal(proj.harnessVersion, HARNESS_VERSION);
  assert.equal(proj.baseline, BASELINE);
  assert.equal(proj.recordedAt, Date.parse(full[0].recordedAt));
  const failed = toLedgerObservation({ ...full[0], passed: false });
  assert.equal(failed.passed, 0);
  assert.equal(failed.total, 1);
  assert.equal(failed.strict, true);

  const r16 = simulateLedger({ candidates: full, now });
  const repo = r16.classes.find((b) => b.taskClass === 'repo_summary');
  assert.equal(repo.status, 'qualified');
  assert.equal(repo.total, 16);
  assert.equal(repo.observationCount, 16);
  assert.equal(repo.passed, 16);
  assert.deepEqual(r16.qualifiedTaskClasses, ['repo_summary']);
  assert.equal(r16.classes.find((b) => b.taskClass === 'codegen').status, 'insufficient_data');

  const oneFail = full.map((c, i) => (i === 5 ? { ...c, passed: false, verdict: 'fail', checksPassed: 0 } : c));
  const r15 = simulateLedger({ candidates: oneFail, now });
  const repo15 = r15.classes.find((b) => b.taskClass === 'repo_summary');
  assert.equal(repo15.status, 'qualified');
  assert.equal(repo15.passed, 15);
  assert.equal(repo15.total, 16);

  const twoFail = full.map((c, i) => (i === 5 || i === 9 ? { ...c, passed: false, verdict: 'partial', checksPassed: 4 } : c));
  const r14 = simulateLedger({ candidates: twoFail, now });
  const repo14 = r14.classes.find((b) => b.taskClass === 'repo_summary');
  assert.equal(repo14.status, 'unqualified');
  assert.ok(repo14.reasonCodes.includes('pass_rate_below_threshold'));
  assert.equal(r14.qualifiedTaskClasses.includes('repo_summary'), false);

  const rShort = simulateLedger({ candidates: full.slice(0, 15), now });
  const repoShort = rShort.classes.find((b) => b.taskClass === 'repo_summary');
  assert.equal(repoShort.status, 'insufficient_data');
  assert.ok(repoShort.reasonCodes.includes('insufficient_samples'));
  assert.equal(repoShort.total, 15);

  const rWrong = simulateLedger({ candidates: full.map((c) => ({ ...c, model: { ...c.model, digest: 'a'.repeat(64) }, modelDigest: 'a'.repeat(64) })), now });
  assert.equal(rWrong.classes.find((b) => b.taskClass === 'repo_summary').observationCount, 0);
  assert.equal(rWrong.qualifiedTaskClasses.includes('repo_summary'), false);

  const rNonStrict = simulateLedger({ candidates: full.map((c) => ({ ...c, strict: false })), now });
  assert.equal(rNonStrict.classes.find((b) => b.taskClass === 'repo_summary').status, 'insufficient_data');
  assert.ok(rNonStrict.classes.find((b) => b.taskClass === 'repo_summary').reasonCodes.includes('strict_evidence_required'));

  const rStale = simulateLedger({ candidates: full.map((c) => ({ ...c, recordedAt: new Date(now - policy.maxAgeMs - 1000).toISOString() })), now });
  assert.equal(rStale.classes.find((b) => b.taskClass === 'repo_summary').status, 'stale');

  const rFuture = simulateLedger({ candidates: full.map((c) => ({ ...c, recordedAt: new Date(now + 60000).toISOString() })), now });
  assert.equal(rFuture.classes.find((b) => b.taskClass === 'repo_summary').status, 'stale');

  const high = [
    ...Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'codegen' })),
    ...Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'tool_driving' })),
  ];
  const rHigh = simulateLedger({ candidates: high, now });
  assert.equal(rHigh.classes.find((b) => b.taskClass === 'codegen').status, 'qualified');
  assert.equal(rHigh.classes.find((b) => b.taskClass === 'tool_driving').status, 'qualified');
  assert.deepEqual([...rHigh.qualifiedQualityTiers].sort(), ['high']);

  const rLowTier = simulateLedger({ candidates: Array.from({ length: 16 }, (_, i) => syntheticCandidate({ index: i + 1, taskClass: 'codegen', evidenceTier: 'low' })), now });
  assert.equal(rLowTier.classes.find((b) => b.taskClass === 'codegen').status, 'insufficient_data');
  assert.ok(rLowTier.classes.find((b) => b.taskClass === 'codegen').reasonCodes.includes('evidence_tier_below_task_class_risk'));
});

test('r252 aggregation counts only strict pass as pass; partial/fail/timeout/error count as failed observations; not-run is excluded', () => {
  const base = syntheticCandidate({ index: 1 });
  const agg = aggregateObservations([
    { ...base, passed: true, verdict: 'pass', checksPassed: 8, checksTotal: 8, wallMs: 100, outputTokens: 10, resources: { peakOllamaRssBytes: 1000, deltaRssBytes: 10, minAvailableMemoryGiB: 17, minPressureFreePercent: 50, peakCompressorGiB: 5, swapGrowthBytes: 0 } },
    { ...base, passed: false, verdict: 'partial', checksPassed: 5, checksTotal: 8, wallMs: 300, outputTokens: 30, resources: { peakOllamaRssBytes: 3000, deltaRssBytes: 30, minAvailableMemoryGiB: 16, minPressureFreePercent: 48, peakCompressorGiB: 6, swapGrowthBytes: 100 } },
    { ...base, passed: false, verdict: 'timeout', checksPassed: 0, checksTotal: 8, wallMs: 500, outputTokens: null, resources: null },
  ]);
  assert.equal(agg.observations, 3);
  assert.equal(agg.passed, 1);
  assert.equal(agg.failed, 2);
  assert.equal(agg.passRate, 0.333333);
  assert.equal(agg.checksPassed, 13);
  assert.equal(agg.checksTotal, 24);
  assert.deepEqual(agg.verdicts, { pass: 1, partial: 1, timeout: 1 });
  assert.equal(agg.wallMs.median, 300);
  assert.equal(agg.resources.peakOllamaRssBytes, 3000);
  assert.equal(agg.resources.minAvailableMemoryGiB, 16);
  assert.equal(agg.resources.peakCompressorGiB, 6);
  assert.equal(agg.resources.maxSwapGrowthBytes, 100);

  const plan = buildSamplePlan({ samplesPerClass: 2, baseSeed: 795, classes: ['repo_summary', 'review_prep'] });
  const records = [
    { taskClass: 'repo_summary', executed: true },
    { taskClass: 'repo_summary', executed: false },
    { taskClass: 'review_prep', executed: false },
    { taskClass: 'review_prep', executed: false },
  ];
  const candidates = [syntheticCandidate({ index: 1, taskClass: 'repo_summary', taskId: 'repo-understanding' })];
  const report = evaluateLocalModelQuality({ now: Date.UTC(2026, 11, 26, 12, 10, 0), model: { id: MODEL_ID, digest: EXPECTED_DIGESTS['gpt-oss:20b'] }, observations: [toLedgerObservation(candidates[0])] });
  const classes = summarizeClasses({ plan, records, candidates, ledgerReport: report });
  const repo = classes.find((c) => c.taskClass === 'repo_summary');
  assert.equal(repo.planned, 2);
  assert.equal(repo.executed, 1);
  assert.equal(repo.notRun, 1);
  assert.equal(repo.passed, 1);
  assert.equal(repo.ledgerSimulation.status, 'insufficient_data');
  const review = classes.find((c) => c.taskClass === 'review_prep');
  assert.equal(review.planned, 2);
  assert.equal(review.executed, 0);
  assert.equal(review.notRun, 2);
  assert.equal(review.passRate, null);
  assert.equal(review.ledgerSimulation.status, 'insufficient_data');
});

test('r252 verdict distinguishes self-test failure, guard block, zero inference, complete and partial runs', () => {
  const cls = (taskClass, status, passed, executed) => ({ taskClass, executed, passed, checksPassed: passed, checksTotal: executed, failed: executed - passed, ledgerSimulation: { status, qualified: status === 'qualified' } });
  assert.equal(buildR252Verdict({ status: 'selftest_failed', classes: [], executed: 0, planned: 96 }).code, 'HARNESS_SELF_TEST_FAILED');
  assert.equal(buildR252Verdict({ status: 'resource_guard_blocked', classes: [], executed: 0, planned: 96 }).code, 'NOT_RUN_RESOURCE_GUARD');
  assert.equal(buildR252Verdict({ status: 'completed', classes: [], executed: 0, planned: 96 }).code, 'NOT_QUALIFIED_NO_INFERENCE');
  const full = buildR252Verdict({ status: 'completed', classes: [cls('repo_summary', 'qualified', 16, 16)], executed: 16, planned: 16 });
  assert.equal(full.code, 'REPEATED_STRICT_SAMPLING_COMPLETED');
  assert.match(full.text, /Qualified under the default ledger policy simulation: repo_summary/);
  assert.match(full.routingRecommendation, /No routing change/);
  const partial = buildR252Verdict({ status: 'partial_execution', classes: [cls('repo_summary', 'qualified', 16, 16), cls('codegen', 'insufficient_data', 3, 7)], executed: 23, planned: 96 });
  assert.equal(partial.code, 'PARTIAL_REPEATED_SAMPLING');
  assert.match(partial.text, /23\/96 planned strict samples executed/);
  assert.match(partial.text, /Not qualified: codegen \(insufficient_data\)/);
});

test('r252 CLI args default to 16 samples per class on gpt-oss:20b with a 30 min budget and reject out-of-scope inputs', () => {
  const args = parseR252Args([]);
  assert.equal(args.model, 'gpt-oss:20b');
  assert.equal(args.samplesPerClass, 16);
  assert.equal(args.budgetMs, 30 * 60 * 1000);
  assert.equal(args.seed, 795);
  assert.equal(args.temperature, 0);
  assert.equal(args.numCtx, 4096);
  assert.equal(args.classes, null);
  assert.throws(() => parseR252Args(['--model=qwen3-coder:30b']), /scoped/);
  assert.throws(() => parseR252Args(['--budget-ms=1000']), /budget-ms/);
  assert.throws(() => parseR252Args(['--samples-per-class=0']), /samples-per-class/);
  assert.throws(() => parseR252Args(['--temperature=2']), /temperature/);
  assert.throws(() => parseR252Args(['--unknown=x']), /unknown option/);
  assert.equal(parseR252Args(['--self-test']).mode, 'self-test');
  assert.equal(parseR252Args(['--plan']).mode, 'plan');
  assert.deepEqual(parseR252Args(['--classes=codegen,review_prep']).classes, ['codegen', 'review_prep']);
});

// ---------------------------------------------------------------------------
// Committed-evidence consistency (runs only after the real guarded run exists)
// ---------------------------------------------------------------------------
const summaryPath = path.join(EVIDENCE_DIR, 'summary.json');
const candidatesPath = path.join(EVIDENCE_DIR, 'candidate-observations.json');
const ledgerPath = path.join(EVIDENCE_DIR, 'ledger-simulation.json');
const hasEvidence = existsSync(summaryPath) && existsSync(candidatesPath) && existsSync(ledgerPath);

test('r252 committed candidate observations are schema-valid, hash-verifiable and reproduce the ledger simulation', { skip: !hasEvidence }, () => {
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  const candDoc = JSON.parse(readFileSync(candidatesPath, 'utf8'));
  const ledgerDoc = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  assert.equal(summary.schema, SUMMARY_SCHEMA);
  assert.equal(candDoc.schema, CANDIDATE_SCHEMA);
  assert.equal(ledgerDoc.schema, LEDGER_SIMULATION_SCHEMA);
  assert.equal(candDoc.kind, 'observationSet');
  assert.equal(candDoc.model.id, MODEL_ID);
  assert.equal(candDoc.model.digest, EXPECTED_DIGESTS['gpt-oss:20b']);
  assert.equal(candDoc.model.weightsBytes, MODEL_METADATA[MODEL_ID].weightsBytes);
  assert.equal(candDoc.model.contextTokensPerSlot, 4096);
  assert.equal(candDoc.model.measuredParallelism.maxConcurrent, 1);
  assert.equal(summary.trustedEvidenceWritten, false);
  assert.equal(summary.routingEnabled, false);
  assert.equal(ledgerDoc.simulationOnly, true);
  assert.equal(ledgerDoc.persistedTrustedEvidence, false);

  const obs = candDoc.observations;
  assert.ok(Array.isArray(obs) && obs.length > 0, 'at least one executed observation expected after a run');
  assert.equal(candDoc.counts.observations, obs.length);
  assert.equal(obs.length, summary.sampling.observations);
  assert.equal(obs.filter((o) => o.passed === true).length, summary.sampling.passed);
  assert.equal(obs.filter((o) => o.passed !== true).length, summary.sampling.failed);
  assert.equal(obs.length, summary.sampling.passed + summary.sampling.failed);
  assert.equal(new Set(obs.map((o) => o.id)).size, obs.length, 'observation ids must be unique');
  assert.ok(Array.isArray(summary.attempts) && summary.attempts.length >= 1);
  assert.equal(summary.sampling.attemptCount, summary.attempts.length);
  assert.equal(candDoc.observations.length, candDoc.combinedFrom.reduce((acc, a) => acc + a.executed, 0));

  for (const o of obs) {
    assert.equal(o.schema, CANDIDATE_SCHEMA);
    assert.ok(typeof o.taskClass === 'string' && G1_TASK_CLASS_CONTRACT.closedTaskClassVocabulary.includes(o.taskClass));
    assert.equal(o.taskClass, TASK_CLASS_BY_TASK[o.taskId]);
    assert.equal(o.riskTier, LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[o.taskClass]);
    assert.equal(o.evidenceTier, o.riskTier);
    assert.equal(typeof o.passed, 'boolean');
    assert.equal(typeof o.checksPassed, 'number');
    assert.equal(typeof o.checksTotal, 'number');
    assert.ok(o.checksTotal > 0 && o.checksPassed >= 0 && o.checksPassed <= o.checksTotal);
    assert.equal(o.checksPassed, o.checks.filter((c) => c.passed === true).length);
    assert.equal(o.passed, o.verdict === 'pass' && o.checksPassed === o.checksTotal);
    assert.equal(o.strict, true);
    assert.equal(o.attempt, 1);
    assert.match(o.model.id, /^gpt-oss:20b$/);
    assert.equal(o.model.digest, EXPECTED_DIGESTS['gpt-oss:20b']);
    assert.equal(o.model.weightsBytes, 13793422816);
    assert.equal(o.model.contextTokensPerSlot, 4096);
    assert.equal(o.model.measuredParallelism.deviceId, 'device-a');
    assert.equal(o.modelId, MODEL_ID);
    assert.equal(o.modelDigest, EXPECTED_DIGESTS['gpt-oss:20b']);
    assert.equal(o.harnessVersion, HARNESS_VERSION);
    assert.equal(o.baseline, BASELINE);
    const t = Date.parse(o.recordedAt);
    assert.ok(Number.isFinite(t), 'recordedAt must be an ISO timestamp');
    assert.equal(new Date(t).toISOString(), o.recordedAt);
    assert.ok(t <= Date.parse(ledgerDoc.simulatedAt) + 1000, 'recordedAt cannot be after the simulation clock');
    assert.ok(typeof o.evidenceRef === 'string' && o.evidenceRef.startsWith(`${DEFAULT_EVIDENCE_DIR}/`), `evidenceRef must stay inside the evidence dir: ${o.evidenceRef}`);
    assert.ok(o.evidenceRef.includes('/samples/') || o.evidenceRef.includes('/attempts/'));
    assert.ok(o.outputRef.startsWith(`${DEFAULT_EVIDENCE_DIR}/`));
    assert.ok(o.harnessVersion === HARNESS_VERSION && o.baseline === BASELINE);
    assert.ok(existsSync(path.join(REPO_ROOT, o.evidenceRef)), `missing evidenceRef ${o.evidenceRef}`);
    assert.ok(o.outputRef && existsSync(path.join(REPO_ROOT, o.outputRef)), `missing raw output ${o.outputRef}`);
    assert.equal(sha256(readFileSync(path.join(REPO_ROOT, o.outputRef))), o.responseSha256, `raw output hash mismatch for ${o.sampleId}`);
    if (o.thinkingRef) {
      assert.equal(sha256(readFileSync(path.join(REPO_ROOT, o.thinkingRef))), o.thinkingSha256, `thinking hash mismatch for ${o.sampleId}`);
    }
    const sampleFile = JSON.parse(readFileSync(path.join(REPO_ROOT, o.evidenceRef), 'utf8'));
    assert.equal(sampleFile.sampleId, o.sampleId);
    assert.equal(sampleFile.passed, o.passed);
    assert.equal(sampleFile.verdict, o.verdict);
    assert.equal(sampleFile.checksPassed, o.checksPassed);
    assert.equal(sampleFile.checksTotal, o.checksTotal);
    assert.equal(sampleFile.responseSha256, o.responseSha256);
    assert.equal(typeof sampleFile.wallMs, 'number');
    assert.ok(sampleFile.metrics && 'doneReason' in sampleFile.metrics);
    assert.ok(sampleFile.resources && typeof sampleFile.resources.peakOllamaRssBytes === 'number');
    assert.equal(sampleFile.unload?.empty, true, `sample ${o.sampleId} did not verify unload`);
  }

  // Every class's recorded ledger status must equal a fresh pure evaluation of the committed candidates.
  const rerun = evaluateLocalModelQuality({
    now: ledgerDoc.now,
    model: { id: candDoc.model.id, digest: candDoc.model.digest },
    observations: obs.map(toLedgerObservation),
  });
  assert.deepEqual(ledgerDoc.report.qualifiedTaskClasses, rerun.qualifiedTaskClasses);
  assert.deepEqual(ledgerDoc.report.qualifiedQualityTiers, rerun.qualifiedQualityTiers);
  assert.deepEqual(ledgerDoc.report.byStatus, rerun.byStatus);
  assert.equal(ledgerDoc.report.summary.passed, rerun.summary.passed);
  assert.equal(ledgerDoc.report.summary.total, rerun.summary.total);
  assert.equal(ledgerDoc.report.summary.observationCount, rerun.summary.observationCount);
  for (const bucket of rerun.classes) {
    const recorded = ledgerDoc.report.classes.find((b) => b.taskClass === bucket.taskClass);
    assert.equal(recorded.status, bucket.status, `ledger status mismatch for ${bucket.taskClass}`);
    assert.equal(recorded.passed, bucket.passed);
    assert.equal(recorded.total, bucket.total);
    assert.equal(recorded.observationCount, bucket.observationCount);
  }
  assert.deepEqual([...summary.qualifiedByLedgerSimulation].sort(), [...rerun.qualifiedTaskClasses].sort());
  for (const cls of summary.classes) {
    const bucket = rerun.classes.find((b) => b.taskClass === cls.taskClass);
    assert.equal(cls.observations, obs.filter((o) => o.taskClass === cls.taskClass).length);
    assert.equal(cls.passed, obs.filter((o) => o.taskClass === cls.taskClass && o.passed === true).length);
    assert.equal(cls.ledgerSimulation.status, bucket.status);
    assert.equal(cls.ledgerSimulation.passed, bucket.passed);
    assert.equal(cls.ledgerSimulation.total, bucket.total);
    assert.equal(cls.ledgerSimulation.observationCount, bucket.observationCount);
    assert.equal(cls.ledgerSimulation.qualified, bucket.qualified === true);
    assert.equal(cls.passRate, bucket.passRate);
    // A class is only reported qualified when the default ledger policy says so (>=16 samples, >=90% pass).
    if (cls.ledgerSimulation.qualified === true) {
      assert.ok(cls.observations >= 16, `qualified class ${cls.taskClass} must have at least 16 samples`);
      assert.ok(bucket.meetsMinPassRate === true && bucket.requiredSamplesMet === true);
    }
  }
  // Unload state recorded honestly: every selected attempt must have verified /api/ps empty after
  // every executed sample and at the end of that attempt (also asserted per sample above).
  assert.equal(summary.unloadState.allAttemptsUnloadVerified, true);
  for (const a of summary.unloadState.attempts) {
    assert.equal(a.afterEverySampleEmpty, true, `${a.name} afterEverySampleEmpty`);
    assert.equal(a.finalUnloadEmpty, true, `${a.name} finalUnloadEmpty`);
    assert.equal(a.afterRunPsEmpty, true, `${a.name} afterRunPsEmpty`);
  }
  for (const a of summary.attempts) {
    assert.ok(['completed', 'partial_execution'].includes(a.status), `unexpected attempt status ${a.status}`);
    assert.ok(a.executed >= 1);
    if (a.status === 'completed') {
      assert.equal(a.executed, a.planned);
      assert.equal(a.notRun, 0);
    } else {
      assert.ok(a.stopReason && ['resource_guard_midrun', 'budget_exhausted', 'unload_not_verified'].includes(a.stopReason.code), `partial attempt must record a stop reason: ${a.name}`);
    }
  }
});
