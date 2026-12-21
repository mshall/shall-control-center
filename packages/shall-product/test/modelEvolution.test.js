import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ModelEvolutionService } from '../src/index.js';

function setup() { const db = openStore(':memory:'); migrate(db); return db; }
const eligible = (overrides = {}) => ({
  taskCategory: 'code_generation', championIdentifier: 'qwen3-coder:30b', championVersion: '1',
  candidateIdentifier: 'qwen3-coder:next', candidateVersion: '2', candidateSource: 'synthetic-local-inventory',
  licenseName: 'Apache-2.0', licenseSuitable: true, sourceVerified: true, compatibility: 'compatible', storageVerified: true,
  quantization: 'Q4', contextWindow: 32768, toolSupport: 'structured tools', memoryRequirementGb: 12, storageGb: 20, ...overrides,
});
const measure = (svc, id, champion, candidate, overrides = {}) => {
  for (const [metric, a, b] of [['functional_quality', champion, candidate], ['tool_reliability', champion, candidate], ['task_quality', champion, candidate], ['latency_ms', 100, 100], ['memory_gb', 8, 8]]) {
    svc.recordMeasurement(id, { metric, championValue: a, candidateValue: b, unit: metric.includes('_ms') ? 'ms' : metric === 'memory_gb' ? 'GB' : 'ratio', evidence: `Synthetic measured ${metric} evidence`, sampleSize: 20, ...overrides });
  }
};

test('model evolution gates, required metrics and evidence-based recommendation', () => {
  const svc = new ModelEvolutionService(setup());
  const unqualified = svc.createReview(eligible({ sourceVerified: false, compatibility: 'unknown' }));
  assert.equal(unqualified.status, 'draft'); assert.equal(unqualified.recommendation, 'insufficient_evidence');
  const notQualified = svc.evaluate(unqualified.id);
  assert.equal(notQualified.recommendation, 'not_qualified'); assert.match(notQualified.summary, /source\/identity/); assert.match(notQualified.summary, /compatibility/);
  const review = svc.createReview(eligible());
  assert.equal(svc.evaluate(review.id).recommendation, 'insufficient_evidence');
  assert.match(svc.getReview(review.id).summary, /functional_quality/);
  assert.throws(() => svc.recordMeasurement(review.id, { metric: 'made_up', championValue: 1, candidateValue: 2, evidence: 'x' }), /invalid model measurement metric/);
  assert.throws(() => svc.recordMeasurement(review.id, { metric: 'functional_quality', championValue: 1, candidateValue: 2 }), /evidence/);
  measure(svc, review.id, 0.8, 0.9);
  const result = svc.evaluate(review.id);
  assert.equal(result.status, 'evaluated'); assert.equal(result.recommendation, 'promote');
  assert.match(result.summary, /wins 3, ties 2, losses 0/);
  assert.equal(result.measurements.length, 5); assert.equal(result.measurements.find((m) => m.metric === 'functional_quality').candidateBetter, true);
  const kept = svc.createReview(eligible({ candidateIdentifier: 'slower-candidate' }));
  measure(svc, kept.id, 0.8, 0.7);
  const keptResult = svc.evaluate(kept.id);
  assert.equal(keptResult.recommendation, 'keep_champion'); assert.match(keptResult.summary, /losses 3/);
  assert.throws(() => svc.promote(kept.id), /recommended for promotion/);
  assert.throws(() => svc.createReview(eligible({ championIdentifier: 'same', candidateIdentifier: 'same', championVersion: '1', candidateVersion: '1' })), /candidate must differ/);
  assert.throws(() => svc.createReview(eligible({ taskCategory: 'made_up' })), /invalid model task category/);
});

test('champion promotion by category, rollback and append-only promotion history', () => {
  const db = setup(); const svc = new ModelEvolutionService(db);
  const review = svc.createReview(eligible()); measure(svc, review.id, 0.8, 0.9); assert.equal(svc.evaluate(review.id).recommendation, 'promote');
  const promoted = svc.promote(review.id, { actor: 'owner' });
  assert.equal(promoted.champion.model_identifier, 'qwen3-coder:next'); assert.equal(promoted.champion.previous_model_identifier, 'qwen3-coder:30b');
  assert.equal(promoted.review.status, 'promoted');
  assert.throws(() => svc.recordMeasurement(review.id, { metric: 'functional_quality', championValue: 1, candidateValue: 2, evidence: 'late' }), /promoted/);
  assert.throws(() => svc.rollback('code_generation'), /reason/);
  const rolled = svc.rollback('code_generation', { reason: 'Synthetic regression observed after qualification' });
  assert.equal(rolled.champion.model_identifier, 'qwen3-coder:30b'); assert.equal(rolled.champion.previous_model_identifier, 'qwen3-coder:next');
  assert.equal(rolled.rolledBackFrom, 'qwen3-coder:next');
  const events = svc.events({ taskCategory: 'code_generation' });
  assert.deepEqual(events.map((e) => e.type), ['promote','rollback']);
  assert.throws(() => db.prepare('UPDATE model_promotion_events SET actor = ?').run('tampered'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM model_promotion_events').run(), /append-only/);
  assert.equal(svc.summary().reviews, 1); assert.equal(svc.summary().champions, 1);
});
