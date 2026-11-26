import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { OllamaClient, ModelCatalog, assessHardwareFit, FIT } from '../src/index.js';

test('OllamaClient refuses non-localhost endpoints (spec §51)', () => {
  assert.throws(() => new OllamaClient({ baseUrl: 'http://192.168.1.10:11434' }), /localhost/);
  assert.throws(() => new OllamaClient({ baseUrl: 'https://ollama.example.com' }), /localhost/);
  assert.ok(new OllamaClient({ baseUrl: 'http://127.0.0.1:11434' }));
  assert.ok(new OllamaClient({ baseUrl: 'http://localhost:11434' }));
});

test('OllamaClient list/generate via injected fetch', async () => {
  const fetchImpl = async (url, opts) => {
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'qwen2.5-coder:7b' }] }));
    if (url.endsWith('/api/generate')) {
      const body = JSON.parse(opts.body);
      assert.equal(body.stream, false);
      return new Response(JSON.stringify({ response: 'ok', model: body.model }));
    }
    return new Response('not found', { status: 404 });
  };
  const c = new OllamaClient({ fetchImpl });
  assert.equal((await c.list()).models[0].name, 'qwen2.5-coder:7b');
  assert.equal((await c.generate({ model: 'qwen2.5-coder:7b', prompt: 'hi' })).response, 'ok');
  await assert.rejects(() => c.show('missing'), /HTTP 404/);
});

test('ModelCatalog requires verifiable provenance and dedupes (spec §59)', () => {
  const db = openStore(':memory:'); migrate(db);
  const cat = new ModelCatalog(db);
  assert.throws(() => cat.register({ source: 'ollama', identifier: 'x' }), /officialUrl/);
  const m1 = cat.register({ source: 'ollama', identifier: 'qwen2.5-coder:7b', publisher: 'Qwen', license: 'Apache-2.0', commercialEligible: true, provenance: { officialUrl: 'https://ollama.com/library/qwen2.5-coder' } });
  assert.equal(m1.lifecycle, 'discovered');
  const m2 = cat.register({ source: 'ollama', identifier: 'qwen2.5-coder:7b', publisher: 'Qwen', license: 'Apache-2.0', commercialEligible: true, provenance: { officialUrl: 'https://ollama.com/library/qwen2.5-coder' } });
  assert.equal(m2.id, m1.id); // deduped by (source, identifier)
  cat.setLifecycle(m1.id, 'qualified');
  assert.equal(cat.list({ lifecycle: 'qualified' }).length, 1);
  assert.throws(() => cat.setLifecycle(m1.id, 'bogus'), /unknown lifecycle/);
});

test('hardware fit classification on a 64 GiB Apple Silicon device (spec §64)', () => {
  const device = { totalMemBytes: 64 * 2 ** 30, freeDiskBytes: 396 * 2 ** 30 };
  const gib = (n) => n * 2 ** 30;
  assert.equal(assessHardwareFit({ weightsBytes: gib(4.7), device }).fit, FIT.EXCELLENT);      // 7B Q4
  assert.equal(assessHardwareFit({ weightsBytes: gib(17), device }).fit, FIT.SUITABLE);        // 30B MoE Q4
  assert.equal(assessHardwareFit({ weightsBytes: gib(30), device }).fit, FIT.REDUCED_CONCURRENCY);
  assert.equal(assessHardwareFit({ weightsBytes: gib(38), device }).fit, FIT.EXCLUSIVE);       // heavyweight
  assert.equal(assessHardwareFit({ weightsBytes: gib(60), device }).fit, FIT.INSUFFICIENT_MEMORY);
  assert.equal(assessHardwareFit({ weightsBytes: gib(300), device }).fit, FIT.INSUFFICIENT_STORAGE);
  assert.equal(assessHardwareFit({ weightsBytes: 0, device }).fit, FIT.NEEDS_BENCHMARK);       // never trust download size alone
});

test('device with smaller reserves pushes models into exclusive/insufficient', () => {
  const small = { totalMemBytes: 32 * 2 ** 30, freeDiskBytes: 200 * 2 ** 30, reservedBytes: 10 * 2 ** 30 };
  const gib = (n) => n * 2 ** 30;
  assert.equal(assessHardwareFit({ weightsBytes: gib(17), device: small }).fit, FIT.EXCLUSIVE);
  assert.equal(assessHardwareFit({ weightsBytes: gib(20), device: small }).fit, FIT.INSUFFICIENT_MEMORY);
});
