import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

test('V5 Model Evolution HTTP: candidate gates, measurements, recommendation, promotion and rollback', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const review = await req(app, '/api/v1/model-evolution/reviews', { method: 'POST', body: { taskCategory: 'code_generation', championIdentifier: 'qwen3-coder:30b', championVersion: '1', candidateIdentifier: 'qwen3-coder:next', candidateVersion: '2', licenseName: 'Apache-2.0', licenseSuitable: true, sourceVerified: true, compatibility: 'compatible', storageVerified: true } });
    assert.equal(review.status, 201, JSON.stringify(review.body)); const id = review.body.id;
    assert.equal(review.body.status, 'draft');
    assert.equal((await req(app, '/api/v1/model-evolution/reviews', { method: 'POST', body: { taskCategory: 'bad', championIdentifier: 'a', candidateIdentifier: 'b' } })).status, 400);
    assert.equal((await req(app, '/api/v1/model-evolution/reviews/missing')).status, 404);
    for (const [metric, a, b, higher] of [['functional_quality', 0.8, 0.9, true], ['tool_reliability', 0.8, 0.9, true], ['task_quality', 0.8, 0.9, true], ['latency_ms', 100, 80, false], ['memory_gb', 8, 8, false]]) {
      const m = await req(app, `/api/v1/model-evolution/reviews/${id}/measurements`, { method: 'POST', body: { metric, championValue: a, candidateValue: b, higherIsBetter: higher, evidence: 'Synthetic measured evidence', sampleSize: 20 } });
      assert.equal(m.status, 201, `${metric}: ${JSON.stringify(m.body)}`);
    }
    assert.equal((await req(app, `/api/v1/model-evolution/reviews/${id}/measurements`, { method: 'POST', body: { metric: 'functional_quality', championValue: 1, candidateValue: 2 } })).status, 400);
    const evaluated = await req(app, `/api/v1/model-evolution/reviews/${id}/evaluate`, { method: 'POST' });
    assert.equal(evaluated.status, 200); assert.equal(evaluated.body.recommendation, 'promote'); assert.equal(evaluated.body.status, 'evaluated');
    assert.equal((await req(app, '/api/v1/model-evolution/champions')).body.champions.length, 0);
    const promoted = await req(app, `/api/v1/model-evolution/reviews/${id}/promote`, { method: 'POST', body: { actor: 'owner' } });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body)); assert.equal(promoted.body.champion.model_identifier, 'qwen3-coder:next');
    assert.equal((await req(app, '/api/v1/model-evolution/champions')).body.champions[0].previous_model_identifier, 'qwen3-coder:30b');
    assert.equal((await req(app, '/api/v1/model-evolution/champions/code_generation/rollback', { method: 'POST', body: {} })).status, 400);
    const rolled = await req(app, '/api/v1/model-evolution/champions/code_generation/rollback', { method: 'POST', body: { reason: 'Synthetic regression observed' } });
    assert.equal(rolled.status, 200); assert.equal(rolled.body.champion.model_identifier, 'qwen3-coder:30b');
    const events = await req(app, '/api/v1/model-evolution/events?taskCategory=code_generation');
    assert.deepEqual(events.body.events.map((e) => e.type), ['promote','rollback']);
    assert.equal((await req(app, '/api/v1/model-evolution/summary')).body.reviews, 1);
  } finally { runtime.db.close(); }
});
