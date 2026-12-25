import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  TOKEN_ACCOUNTING_SCHEMA,
  TOKEN_ACCOUNTING_RECORD_SCHEMA,
  TOKEN_TOTAL_CONVENTION,
  TOKEN_EXPANDED_CONVENTION,
  PROVIDER_TOKEN_SEMANTICS,
  SUCCESS_STATUSES,
  normalizeUsageRecord,
  normalizeUsageRecords,
  normalizeMeasurementWindow,
  applyMeasurementWindow,
  aggregateTokenUsage,
  tokensPerSuccessfulTask,
  normalizeResourceUsageRow,
} from '../src/tokenAccounting.js';

const base = {
  id: 'rec-1',
  provider: 'openai',
  model: 'gpt-test',
  taskId: 'task-1',
  taskType: 'implementation',
  status: 'succeeded',
  recordedAt: '2026-12-20T10:00:00.000Z',
  provenance: 'measured',
};

test('OpenAI-shaped usage: cached/reasoning are subsets and are never added twice', () => {
  const raw = {
    ...base,
    usage: {
      prompt_tokens: 1000,
      completion_tokens: 500,
      total_tokens: 1500,
      prompt_tokens_details: { cached_tokens: 200 },
      completion_tokens_details: { reasoning_tokens: 100 },
    },
    teamId: 'team-7',
  };
  const record = normalizeUsageRecord(raw);

  assert.equal(record.schema, TOKEN_ACCOUNTING_RECORD_SCHEMA);
  assert.equal(record.inputTokens, 1000);
  assert.equal(record.outputTokens, 500);
  assert.equal(record.cachedInputTokens, 200);
  assert.equal(record.reasoningTokens, 100);
  assert.equal(record.reportedTotalTokens, 1500);
  assert.equal(record.totalTokens, 1500);
  assert.equal(record.totalTokensBasis, 'sum_of_input_and_output');
  assert.equal(record.totalTokensConvention, TOKEN_TOTAL_CONVENTION);
  // cachedInputInInput=true and reasoningInOutput=true for OpenAI: adding them
  // would double count, so the expanded total stays 1500.
  assert.equal(record.expandedTotalTokens, 1500);
  assert.equal(record.expandedTotalTokensConvention, TOKEN_EXPANDED_CONVENTION);
  assert.equal(record.tokenSemantics.cachedInputInInput, true);
  assert.equal(record.tokenSemantics.reasoningInOutput, true);
  assert.equal(record.tokenSemantics.source, 'provider_default');
  assert.deepEqual(record.doubleCountingRisks, []);
  assert.equal(record.provenance, 'measured');
  assert.equal(record.success, true);
  assert.equal(record.device, 'cloud');
  assert.equal(record.deviceInferred, true);
  // Unknown fields are preserved verbatim, and unknown known-shape detail bags
  // do not leak into extras.
  assert.deepEqual(record.extras, { teamId: 'team-7' });
  assert.equal(record.unrecognizedFieldCount, 1);
  assert.equal(record.overheadKind, 'primary');
});

test('Anthropic-shaped usage: cache tokens are separate from input_tokens and join the expanded total only', () => {
  const record = normalizeUsageRecord({
    ...base,
    provider: 'anthropic',
    model: 'claude-test',
    input_tokens: 1000,
    output_tokens: 300,
    cache_read_input_tokens: 200,
    cache_creation_input_tokens: 50,
  });
  assert.equal(record.inputTokens, 1000);
  assert.equal(record.outputTokens, 300);
  assert.equal(record.cachedInputTokens, 200);
  assert.equal(record.cacheWriteInputTokens, 50);
  assert.equal(record.totalTokens, 1300);
  assert.equal(record.expandedTotalTokens, 1550);
  assert.equal(record.tokenSemantics.cachedInputInInput, false);
  assert.equal(record.tokenSemantics.cacheWriteInInput, false);
  assert.equal(record.tokenSemantics.reasoningInOutput, true);
  assert.deepEqual(record.doubleCountingRisks, []);
});

test('unknown provider semantics: overlap risk is flagged and the expanded total is withheld, never guessed', () => {
  const raw = {
    ...base,
    provider: 'mystery-cloud',
    prompt_tokens: 1000,
    completion_tokens: 500,
    cachedInputTokens: 200,
    reasoningTokens: 100,
  };
  const record = normalizeUsageRecord(raw);
  assert.equal(record.totalTokens, 1500);
  assert.equal(record.expandedTotalTokens, null);
  assert.deepEqual(record.doubleCountingRisks, ['cached_input_overlap_unknown', 'reasoning_overlap_unknown']);
  assert.ok(record.warnings.includes('expanded_total_unavailable'));
  assert.equal(record.device, 'unknown');
  assert.equal(record.tokenSemantics.source, 'unknown');

  // Explicit provider semantics resolve the ambiguity: cached is a subset,
  // reasoning is reported separately -> 1500 + 100.
  const resolved = normalizeUsageRecord({
    ...raw,
    tokenSemantics: { cachedInputInInput: true, reasoningInOutput: false },
  });
  assert.equal(resolved.expandedTotalTokens, 1600);
  assert.deepEqual(resolved.doubleCountingRisks, []);
  assert.equal(resolved.tokenSemantics.source, 'explicit');
});

test('reported-total mismatch and impossible subset sizes are flagged', () => {
  const mismatch = normalizeUsageRecord({
    ...base,
    inputTokens: 100,
    outputTokens: 50,
    total_tokens: 999,
  });
  assert.equal(mismatch.totalTokens, 150);
  assert.equal(mismatch.reportedTotalTokens, 999);
  assert.ok(mismatch.warnings.includes('reported_total_mismatch'));

  const exceeds = normalizeUsageRecord({
    ...base,
    inputTokens: 100,
    outputTokens: 50,
    cachedInputTokens: 200,
    reasoningTokens: 60,
  });
  assert.ok(exceeds.doubleCountingRisks.includes('cached_input_exceeds_input'));
  assert.ok(exceeds.doubleCountingRisks.includes('reasoning_exceeds_output'));
});

test('provenance: measured / estimated / unavailable are kept apart; unspecified provenance is called out', () => {
  const estimated = normalizeUsageRecord({ ...base, provenance: 'estimated', inputTokens: 10, outputTokens: 5 });
  assert.equal(estimated.provenance, 'estimated');
  assert.equal(estimated.totalTokens, 15);

  const unavailableWithCounts = normalizeUsageRecord({ ...base, provenance: 'unavailable', inputTokens: 10, outputTokens: 5 });
  assert.equal(unavailableWithCounts.provenance, 'unavailable');
  assert.ok(unavailableWithCounts.warnings.includes('provenance_unavailable_with_counts'));

  const missing = normalizeUsageRecord({ ...base, provenance: 'unavailable' });
  assert.equal(missing.provenance, 'unavailable');
  assert.equal(missing.totalTokens, null);
  assert.ok(missing.warnings.includes('missing_token_counts'));

  // Counts with no provenance at all default to measured but say so.
  const { provenance: _ignored, ...noProvenance } = base;
  const assumed = normalizeUsageRecord({ ...noProvenance, inputTokens: 1 });
  assert.equal(assumed.provenance, 'measured');
  assert.ok(assumed.warnings.includes('provenance_source_unspecified'));
  assert.ok(assumed.warnings.includes('partial_token_split'));
  assert.equal(assumed.totalTokens, null);
  assert.equal(assumed.totalTokensBasis, null);

  // document-level aliases
  assert.equal(normalizeUsageRecord({ ...base, provenance: 'provider_usage_export', inputTokens: 1, outputTokens: 1 }).provenance, 'measured');
  assert.throws(() => normalizeUsageRecord({ ...base, provenance: 'vibes' }), /unknown provenance/);
});

test('provider-reported total without a split is kept with an explicit basis', () => {
  const record = normalizeUsageRecord({ ...base, total_tokens: 1234 });
  assert.equal(record.totalTokens, 1234);
  assert.equal(record.totalTokensBasis, 'provider_reported_total');
  assert.equal(record.inputTokens, null);
  assert.equal(record.outputTokens, null);
});

test('invalid token counts are rejected instead of coerced', () => {
  for (const bad of [-1, 1.5, Number.NaN, '100']) {
    assert.throws(() => normalizeUsageRecord({ ...base, inputTokens: bad }), /non-negative integer/);
  }
  assert.throws(() => normalizeUsageRecord({ ...base, retryCount: -1 }), /non-negative integer/);
  assert.throws(() => normalizeUsageRecord({ ...base, recordedAt: 'not-a-date' }), /ISO timestamp/);
});

test('measurement window and cutoff are inclusive on recordedAt; undated records only join unconstrained views', () => {
  const mk = (id, at, input = 10) => ({ ...base, id, recordedAt: at, inputTokens: input, outputTokens: 0 });
  const records = [
    mk('a', '2026-11-30T23:59:59.999Z'),
    mk('b', '2026-12-01T00:00:00.000Z'),
    mk('c', '2026-12-02T12:00:00.000Z'),
    mk('d', '2026-12-03T00:00:00.000Z'),
    { ...mk('e', null), inputTokens: 999 }, // undated
  ];
  const window = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-03T00:00:00.000Z', cutoff: '2026-12-02T12:00:00.000Z' };
  const result = applyMeasurementWindow(records, window);
  assert.deepEqual(result.included.map((r) => r.id), ['b', 'c']);
  assert.deepEqual(result.excluded, { beforeFrom: 1, afterTo: 0, afterCutoff: 1, undated: 1 });
  assert.equal(result.window.from, '2026-12-01T00:00:00.000Z');
  assert.equal(result.window.cutoff, '2026-12-02T12:00:00.000Z');
  assert.equal(result.window.field, 'recordedAt');
  assert.equal(result.window.bounds, 'inclusive');

  const allTime = applyMeasurementWindow(records, {});
  assert.equal(allTime.included.length, 5);
  assert.equal(allTime.excluded.undated, 0);

  assert.throws(() => normalizeMeasurementWindow({ from: '2026-12-03T00:00:00Z', to: '2026-12-01T00:00:00Z' }), /must not be after/);
  assert.throws(() => normalizeMeasurementWindow({ from: 'nope' }), /ISO timestamp/);
});

test('aggregation groups deterministically by task/status/model/provider/device/overhead/period and separates provenance', () => {
  const records = [
    { ...base, id: '1', taskId: 't1', provider: 'openai', model: 'gpt-a', status: 'succeeded', inputTokens: 100, outputTokens: 50 },
    { ...base, id: '2', taskId: 't1', provider: 'openai', model: 'gpt-a', status: 'failed', taskType: 'implementation', retryCount: 1, inputTokens: 30, outputTokens: 20 },
    { ...base, id: '3', taskId: 't2', provider: 'anthropic', model: 'claude-a', status: 'succeeded', taskType: 'code_review', input_tokens: 40, output_tokens: 10, provenance: 'estimated' },
    { ...base, id: '4', taskId: 't3', provider: 'ollama', model: 'qwen', status: 'running', taskType: 'orchestration', inputTokens: 7, outputTokens: 3, device: 'local' },
    { ...base, id: '5', taskId: null, provider: 'acme', model: null, status: 'succeeded', taskType: null, stage: null, role: null, recordedAt: '2026-12-21T00:00:00.000Z', inputTokens: 1, outputTokens: 1, provenance: 'unavailable' },
  ];
  const snapshot = JSON.stringify(records);
  const agg = aggregateTokenUsage(records);
  assert.equal(agg.schema, TOKEN_ACCOUNTING_SCHEMA);
  assert.equal(agg.recordCount, 5);
  assert.equal(JSON.stringify(records), snapshot, 'aggregation must not mutate its input');
  assert.equal(JSON.stringify(aggregateTokenUsage(records)), JSON.stringify(agg), 'aggregation must be deterministic');

  assert.deepEqual(agg.totals.byProvenance, { measured: 3, estimated: 1, unavailable: 1 });
  assert.equal(agg.totals.measured.totalTokens, 150 + 50 + 10); // record 4 is measured too -> 10
  // measured: record1 150, record2 50, record4 10 = 210
  assert.equal(agg.totals.measured.totalTokens, 210);
  assert.equal(agg.totals.estimated.totalTokens, 50);
  assert.equal(agg.totals.unavailable.totalTokens, 2);
  assert.equal(agg.totals.combined.totalTokens, 262);
  assert.equal(agg.totals.measured.cachedInputTokens, 0);

  assert.deepEqual(agg.groups.byTask.map((g) => g.key), ['t1', 't2', 't3', 'unattributed']);
  assert.equal(agg.groups.byTask.find((g) => g.key === 't1').combined.totalTokens, 200);
  assert.deepEqual(agg.groups.byStatus.map((g) => g.key), ['failed', 'running', 'succeeded']);
  assert.deepEqual(agg.groups.byProvider.map((g) => g.key), ['acme', 'anthropic', 'ollama', 'openai']);
  assert.deepEqual(agg.groups.byModel.map((g) => g.key), [
    'acme / unattributed', 'anthropic / claude-a', 'ollama / qwen', 'openai / gpt-a',
  ]);
  assert.equal(agg.groups.byModel[3].provider, 'openai');
  assert.equal(agg.groups.byModel[3].model, 'gpt-a');
  assert.deepEqual(agg.groups.byDevice.map((g) => g.key), ['cloud', 'local', 'unknown']);
  assert.equal(agg.groups.byDevice.find((g) => g.key === 'local').records, 1);
  assert.deepEqual(agg.groups.byOverhead.map((g) => g.key), ['orchestration', 'primary', 'retry', 'review', 'unknown']);
  assert.equal(agg.groups.byOverhead.find((g) => g.key === 'retry').combined.totalTokens, 50);
  assert.equal(agg.groups.byOverhead.find((g) => g.key === 'review').combined.totalTokens, 50);
  assert.equal(agg.groups.byOverhead.find((g) => g.key === 'orchestration').combined.totalTokens, 10);
  assert.deepEqual(agg.groups.byPeriod.map((g) => g.key), ['2026-12-20', '2026-12-21']);
  assert.deepEqual(agg.window, { from: null, to: null, cutoff: null, field: 'recordedAt', bounds: 'inclusive' });
  assert.equal(agg.tokensPerSuccessfulTask.status, 'ok');
  assert.equal(agg.tokensPerSuccessfulTask.value, 105);
});

test('device classification infers cloud/local from the provider only when explicit device is absent', () => {
  assert.equal(normalizeUsageRecord({ ...base, provider: 'Ollama', model: 'qwen' }).device, 'local');
  assert.equal(normalizeUsageRecord({ ...base, provider: 'openai' }).device, 'cloud');
  assert.equal(normalizeUsageRecord({ ...base, provider: 'unknown-vendor' }).device, 'unknown');
  const explicit = normalizeUsageRecord({ ...base, provider: 'openai', device: 'local' });
  assert.equal(explicit.device, 'local');
  assert.equal(explicit.deviceInferred, false);
  assert.throws(() => normalizeUsageRecord({ ...base, provider: 'openai', device: 'space' }), /unknown device/);
});

test('overhead tagging uses only available signals; explicit overheadKind wins', () => {
  const rec = (over) => normalizeUsageRecord({ ...base, ...over });
  assert.equal(rec({ retryCount: 1 }).overheadKind, 'retry');
  assert.equal(rec({ attempt: 2 }).overheadKind, 'retry');
  assert.equal(rec({ retryOf: 'rec-0' }).overheadKind, 'retry');
  assert.equal(rec({ classification: 'rework' }).overheadKind, 'rework');
  assert.equal(rec({ stage: 'review' }).overheadKind, 'review');
  assert.equal(rec({ taskType: 'orchestration' }).overheadKind, 'orchestration');
  assert.equal(rec({ taskType: 'implementation' }).overheadKind, 'primary');
  const bare = rec({ taskType: null });
  assert.equal(bare.overheadKind, 'unknown');
  assert.equal(rec({ taskType: 'implementation', overheadKind: 'review' }).overheadKind, 'review');
  assert.equal(rec({ taskType: 'implementation', overheadKind: 'review' }).overheadInferred, false);
  assert.throws(() => rec({ overheadKind: 'magic' }), /overheadKind/);
  assert.equal(rec({ taskType: 'implementation', retryCount: 1, stage: 'review' }).overheadKind, 'retry');
});

test('tokensPerSuccessfulTask: measured total / distinct successful tasks, with honest insufficient_data', () => {
  const mk = (id, taskId, status, input, output, over = {}) => ({
    ...base, id, taskId, status, inputTokens: input, outputTokens: output, ...over,
  });
  const records = [
    mk('1', 'task-a', 'succeeded', 100, 100), // 200, success
    mk('2', 'task-a', 'failed', 25, 0, { retryCount: 1 }), // retry of successful task still spend
    mk('3', 'task-b', 'failed', 50, 0),
    mk('4', 'task-c', 'completed', 20, 5), // status alias of success
    mk('5', 'task-c', 'succeeded', 10, 0, { provenance: 'estimated' }), // excluded from measured value
    mk('6', null, 'succeeded', 999, 0), // untasked: excluded from both sides
  ];
  const metric = tokensPerSuccessfulTask(records);
  // measured tokens for tasked records: 200 + 25 + 50 + 25 = 300; successes: task-a, task-c
  assert.equal(metric.numerator.measuredTotalTokens, 300);
  assert.equal(metric.denominator.successfulTasks, 2);
  assert.deepEqual(metric.denominator.successfulTaskIds, ['task-a', 'task-c']);
  assert.equal(metric.value, 150);
  assert.equal(metric.status, 'ok');
  assert.equal(metric.excluded.untaskedRecords, 1);
  // estimated record only feeds the separately-labelled estimated value.
  assert.equal(metric.estimated.totalTokens, 10);
  assert.equal(metric.estimated.value, 5);

  const noSuccess = tokensPerSuccessfulTask([mk('x', 'task-z', 'failed', 10, 10)]);
  assert.equal(noSuccess.value, null);
  assert.equal(noSuccess.status, 'insufficient_data');
  assert.deepEqual(noSuccess.insufficientReasons, ['no_successful_tasks']);

  const estimatedOnly = tokensPerSuccessfulTask([mk('y', 'task-y', 'succeeded', 10, 10, { provenance: 'estimated' })]);
  assert.equal(estimatedOnly.value, null);
  assert.equal(estimatedOnly.status, 'insufficient_data');
  assert.deepEqual(estimatedOnly.insufficientReasons, ['no_measured_token_counts']);
  assert.equal(estimatedOnly.estimated.value, 20);

  const unknownStatus = tokensPerSuccessfulTask([mk('z', 'task-z', 'running', 10, 10)]);
  assert.equal(unknownStatus.value, null);
});

test('success is only caller-declared: no status means not successful; SUCCESS_STATUSES is the declared set', () => {
  const { status: _status, ...noStatus } = base;
  const record = normalizeUsageRecord({ ...noStatus, inputTokens: 5, outputTokens: 5 });
  assert.equal(record.success, null);
  assert.ok(SUCCESS_STATUSES.includes('succeeded'));
  assert.equal(normalizeUsageRecord({ ...base, status: 'succeeded', success: false }).success, false);
  const onlyNoStatus = tokensPerSuccessfulTask([{ ...noStatus, inputTokens: 5, outputTokens: 5 }]);
  assert.equal(onlyNoStatus.value, null);
  assert.ok(onlyNoStatus.insufficientReasons.includes('no_successful_tasks'));
});

test('resource_usage row adapter maps the existing ledger shape without inventing provenance', () => {
  const estimatedRow = {
    id: 'ru_1',
    provider: 'local',
    model: 'qwen',
    tokens_input: 100,
    tokens_output: 50,
    retry_count: 1,
    recorded_at: '2026-12-20T10:00:00Z',
    cost_class: 'local_estimated',
    prompt_id: 'pr1',
    evidence: 'synthetic evidence',
    customColumn: 'kept',
  };
  const estimated = normalizeResourceUsageRow(estimatedRow);
  assert.equal(estimated.inputTokens, 100);
  assert.equal(estimated.outputTokens, 50);
  assert.equal(estimated.totalTokens, 150);
  assert.equal(estimated.provenance, 'estimated');
  assert.equal(estimated.provenanceSource, 'resource_usage.cost_class=local_estimated');
  assert.equal(estimated.device, 'local');
  assert.equal(estimated.overheadKind, 'retry');
  assert.equal(estimated.promptId, 'pr1');
  assert.equal(estimated.recordedAt, '2026-12-20T10:00:00.000Z');
  assert.equal(estimated.extras.evidence, 'synthetic evidence');
  assert.equal(estimated.extras.customColumn, 'kept');

  const captured = normalizeResourceUsageRow({
    id: 'ru_2', provider: 'openai', model: 'gpt-x', tokensInput: 800, tokensOutput: 200,
    recorded_at: '2026-12-20T10:00:00Z', costClass: 'actual_billed', tokenProvenance: 'measured',
  });
  assert.equal(captured.provenance, 'measured');
  assert.equal(captured.cachedInputTokens, null);
  assert.equal(captured.reasoningTokens, null);
  assert.equal(captured.totalTokens, 1000);

  const unavailable = normalizeResourceUsageRow({ id: 'ru_3', cost_class: 'unavailable', recorded_at: '2026-12-20T10:00:00Z' });
  assert.equal(unavailable.provenance, 'unavailable');
  assert.equal(unavailable.totalTokens, null);
});

test('normalizer is idempotent and preserves unknown nested payloads', () => {
  const raw = { ...base, inputTokens: 10, outputTokens: 5, meta: { a: [1, 2], nested: { b: true } } };
  const once = normalizeUsageRecord(raw);
  const twice = normalizeUsageRecord(once);
  assert.deepEqual(twice, once);
  assert.deepEqual(once.extras, { meta: { a: [1, 2], nested: { b: true } } });
  assert.notEqual(once.extras.meta, raw.meta, 'extras are a clone');
  assert.deepEqual(normalizeUsageRecords([raw]), [once]);
});

test('module is pure: no network, no fs, no child_process, no fetch', () => {
  const source = readFileSync(new URL('../src/tokenAccounting.js', import.meta.url), 'utf8');
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(fromNodeNetwork(source), false);
  assert.equal(/\bnode:fs\b|\bnode:child_process\b|\bnode:http\b|\bnode:https\b|\bnode:net\b/.test(source), false);
  assert.equal(/^\s*import\s/m.test(source), false, 'module has no imports at all');

  function fromNodeNetwork(text) {
    return /\bhttps?:\/\//i.test(text);
  }
});

test('provider semantics preset table is frozen and the success status list is the declared contract', () => {
  assert.equal(Object.isFrozen(PROVIDER_TOKEN_SEMANTICS), true);
  assert.equal(Object.isFrozen(PROVIDER_TOKEN_SEMANTICS.openai), true);
  assert.deepEqual([...SUCCESS_STATUSES], ['succeeded', 'success', 'completed', 'done', 'passed', 'verified']);
});
