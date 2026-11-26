import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import {
  scoreModel, normalizeWeights, evaluateEligibility, WEIGHT_PROFILES, DEFAULT_WEIGHTS,
  searchHuggingFace, listOllamaLibraryTags, DiscoveryService, ELIGIBILITY_GATES,
} from '../src/index.js';

// --- §61 weighted scoring ---

test('default weights match spec §61 and normalize to 100', () => {
  const sum = Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.equal(sum, 100);
  const n = normalizeWeights({ software_engineering: 40 }); // custom override renormalized
  assert.equal(Math.round(Object.values(n).reduce((a, b) => a + b, 0)), 100);
  assert.equal(Object.keys(WEIGHT_PROFILES).length, 9); // §61 nine profiles
});

test('missing evidence is never scored arbitrarily; coverage and confidence reported', () => {
  const r = scoreModel({ evidence: { software_engineering: { value: 80, level: 'verified' } } });
  assert.equal(r.total, null); // below minimum coverage → not ranked
  assert.equal(r.evidenceCoverage, 20);
  assert.equal(r.categories.data_privacy.status, 'unavailable');
  assert.equal(r.categories.data_privacy.value, null);
});

test('fully evidenced model gets weighted total; preliminary evidence lowers confidence', () => {
  const evidence = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, { value: 70, level: 'verified', source: 'fixture' }]));
  const verified = scoreModel({ evidence });
  assert.equal(verified.total, 70);
  assert.equal(verified.evidenceCoverage, 100);
  assert.ok(verified.confidence > 80);
  const prelim = scoreModel({ evidence: Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, { value: 70, level: 'preliminary' }])) });
  assert.ok(prelim.confidence < verified.confidence); // §62: never equate preliminary with verified
});

// --- §60 eligibility gates ---

test('eligibility gates: all 11 present, failure blocks regardless of scores', () => {
  assert.equal(ELIGIBILITY_GATES.length, 11);
  const ok = evaluateEligibility({
    provenanceUrl: 'https://ollama.com/library/qwen2.5-coder', license: 'Apache-2.0', commercialOk: true,
    distributionSource: 'ollama registry', scannedForCode: true, runtimeAvailable: true,
    hardwareFit: 'excellent_fit', diskBytes: 4.7e9, freeDiskBytes: 390e9,
    requiresExternalService: false, monthlyCostCents: 0, budgetCents: 0, installAuthorized: true,
  });
  assert.equal(ok.eligible, true);
  const blocked = evaluateEligibility({ commercialOk: false, installAuthorized: false });
  assert.equal(blocked.eligible, false);
  const failed = blocked.gates.filter((g) => g.status === 'fail').map((g) => g.gate);
  assert.ok(failed.includes('commercial_license'));
  assert.ok(failed.includes('installation_authorization'));
});

// --- §59 discovery sources (offline, injected fetch) ---

test('huggingface search maps public API metadata with provenance', async () => {
  const fake = async (url) => ({
    ok: true,
    json: async () => [{ id: 'Qwen/Qwen3-Coder-30B-A3B-Instruct', createdAt: '2025-07-01', tags: ['license:apache-2.0'] }],
  });
  const rows = await searchHuggingFace({ query: 'qwen3 coder', fetchImpl: fake });
  assert.equal(rows[0].source, 'huggingface');
  assert.equal(rows[0].officialUrl, 'https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct');
  assert.equal(rows[0].license, 'apache-2.0');
});

test('ollama registry tags listing maps identifiers', async () => {
  const fake = async () => ({ ok: true, json: async () => ({ tags: [{ name: '7b' }, { name: '14b' }] }) });
  const rows = await listOllamaLibraryTags({ name: 'qwen2.5-coder', fetchImpl: fake });
  assert.deepEqual(rows.map((r) => r.identifier), ['qwen2.5-coder:7b', 'qwen2.5-coder:14b']);
  assert.equal(rows[0].officialUrl, 'https://ollama.com/library/qwen2.5-coder');
});

// --- catalog persistence (one registry) ---

test('ingest dedupes by source+identifier; scores persist per level; failed eligibility auditable', () => {
  const db = openStore(':memory:');
  migrate(db);
  const svc = new DiscoveryService(db);
  const cands = [
    { source: 'ollama', identifier: 'qwen2.5-coder:7b', publisher: 'Qwen', license: 'Apache-2.0', officialUrl: 'https://ollama.com/library/qwen2.5-coder', provenance: {} },
    { source: 'ollama', identifier: 'gpt-oss:20b', publisher: 'OpenAI', license: 'Apache-2.0', officialUrl: 'https://ollama.com/library/gpt-oss', provenance: {} },
  ];
  const first = svc.ingest(cands);
  assert.deepEqual(first, { inserted: 2, updated: 0, total: 2 });
  const second = svc.ingest(cands); // re-ingestion dedupes
  assert.deepEqual(second, { inserted: 0, updated: 2, total: 2 });
  assert.throws(() => svc.ingest([{ source: 'x', identifier: 'no-url' }]), /official source URL/);

  const m1 = db.prepare("SELECT id FROM models WHERE identifier='qwen2.5-coder:7b'").get().id;
  const elig = svc.recordEligibility(m1, evaluateEligibility({ provenanceUrl: 'u', commercialOk: true, installAuthorized: false }));
  assert.equal(elig.eligible, false);
  const audits = db.prepare('SELECT COUNT(*) c FROM model_eligibility_audits WHERE model_id=?').get(m1).c;
  assert.equal(audits, 1);

  const evidence = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, { value: 72, level: 'verified' }]));
  const scored = svc.recordScore(m1, { level: 'verified', evidence });
  assert.equal(scored.total, 72);
  const ranking = svc.rank();
  assert.equal(ranking[0].identifier, 'qwen2.5-coder:7b');
  assert.equal(ranking[0].total, 72);
  assert.equal(ranking[0].eligible, 0); // failed gate stays visible — never hidden by score
});
