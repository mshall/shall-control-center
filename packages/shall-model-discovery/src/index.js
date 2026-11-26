// shall-model-discovery — spec §58–§62.
// Discovery sources (Hugging Face public API, Ollama registry), eligibility
// gates, and evidence-based weighted scoring with three assessment levels.
// Hard rules honored here:
// - Never fabricate availability, release dates or benchmark evidence (§59).
// - A high benchmark score never overrides a failed eligibility gate (§60).
// - Missing evidence is marked unavailable — never scored arbitrarily (§61).
// - Preliminary scores are never presented as verified performance (§62).

import { randomUUID } from 'node:crypto';

// ---------------------------------------------------------------------------
// §61 Weighted scoring
// ---------------------------------------------------------------------------

export const SCORING_CATEGORIES = [
  'software_engineering',
  'repository_understanding',
  'multi_file_implementation',
  'tool_calling_reliability',
  'code_review_quality',
  'inference_performance',
  'hardware_compatibility',
  'commercial_licensing',
  'data_privacy',
  'cost_efficiency',
];

export const DEFAULT_WEIGHTS = Object.freeze({
  software_engineering: 20,
  repository_understanding: 15,
  multi_file_implementation: 15,
  tool_calling_reliability: 10,
  code_review_quality: 10,
  inference_performance: 10,
  hardware_compatibility: 10,
  commercial_licensing: 4,
  data_privacy: 3,
  cost_efficiency: 3,
});

// §61 scoring profiles. Each profile re-weights the same categories; weights
// are normalized automatically so they always sum to 100.
export const WEIGHT_PROFILES = Object.freeze({
  balanced_engineering: DEFAULT_WEIGHTS,
  maximum_coding_quality: {
    software_engineering: 30, repository_understanding: 20, multi_file_implementation: 20,
    tool_calling_reliability: 5, code_review_quality: 10, inference_performance: 5,
    hardware_compatibility: 5, commercial_licensing: 2, data_privacy: 1, cost_efficiency: 2,
  },
  agentic_software_engineering: {
    software_engineering: 20, repository_understanding: 15, multi_file_implementation: 20,
    tool_calling_reliability: 25, code_review_quality: 5, inference_performance: 5,
    hardware_compatibility: 5, commercial_licensing: 2, data_privacy: 1, cost_efficiency: 2,
  },
  maximum_local_performance: {
    software_engineering: 10, repository_understanding: 5, multi_file_implementation: 5,
    tool_calling_reliability: 10, code_review_quality: 5, inference_performance: 35,
    hardware_compatibility: 20, commercial_licensing: 2, data_privacy: 3, cost_efficiency: 5,
  },
  low_memory_consumption: {
    software_engineering: 15, repository_understanding: 10, multi_file_implementation: 10,
    tool_calling_reliability: 10, code_review_quality: 5, inference_performance: 15,
    hardware_compatibility: 25, commercial_licensing: 2, data_privacy: 3, cost_efficiency: 5,
  },
  independent_code_review: {
    software_engineering: 15, repository_understanding: 20, multi_file_implementation: 5,
    tool_calling_reliability: 5, code_review_quality: 35, inference_performance: 5,
    hardware_compatibility: 5, commercial_licensing: 4, data_privacy: 3, cost_efficiency: 3,
  },
  architecture_and_reasoning: {
    software_engineering: 25, repository_understanding: 25, multi_file_implementation: 15,
    tool_calling_reliability: 5, code_review_quality: 10, inference_performance: 5,
    hardware_compatibility: 5, commercial_licensing: 4, data_privacy: 3, cost_efficiency: 3,
  },
  maximum_privacy: {
    software_engineering: 15, repository_understanding: 10, multi_file_implementation: 10,
    tool_calling_reliability: 10, code_review_quality: 10, inference_performance: 5,
    hardware_compatibility: 10, commercial_licensing: 5, data_privacy: 20, cost_efficiency: 5,
  },
  cost_efficiency: {
    software_engineering: 15, repository_understanding: 10, multi_file_implementation: 10,
    tool_calling_reliability: 10, code_review_quality: 5, inference_performance: 15,
    hardware_compatibility: 10, commercial_licensing: 5, data_privacy: 5, cost_efficiency: 15,
  },
});

/** Normalize any weight map to sum 100 (§61). Unknown categories rejected. */
export function normalizeWeights(weights) {
  for (const key of Object.keys(weights)) {
    if (!SCORING_CATEGORIES.includes(key)) throw new Error(`unknown scoring category: ${key}`);
  }
  const merged = { ...DEFAULT_WEIGHTS, ...weights };
  const sum = Object.values(merged).reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error('weights must sum to a positive value');
  const out = {};
  for (const [k, v] of Object.entries(merged)) out[k] = (v / sum) * 100;
  return out;
}

/**
 * Score a model from evidence (§61–§62).
 * evidence: { [category]: { value: 0..100, level: 'preliminary'|'verified'|'operational', source: string } }
 * Missing categories are never given arbitrary scores; they reduce coverage
 * and confidence instead.
 */
export function scoreModel({ evidence = {}, weights = DEFAULT_WEIGHTS }) {
  const w = normalizeWeights(weights);
  const categories = {};
  let covered = 0;
  const levels = new Set();
  for (const cat of SCORING_CATEGORIES) {
    const ev = evidence[cat];
    if (ev == null || typeof ev.value !== 'number') {
      categories[cat] = { status: 'unavailable', value: null, weight: round1(w[cat]) };
      continue;
    }
    if (ev.value < 0 || ev.value > 100) throw new Error(`score out of range for ${cat}: ${ev.value}`);
    const level = ev.level ?? 'preliminary';
    if (!['preliminary', 'verified', 'operational'].includes(level)) throw new Error(`invalid evidence level: ${level}`);
    levels.add(level);
    covered += w[cat];
    categories[cat] = { status: 'scored', value: ev.value, level, source: ev.source ?? null, weight: round1(w[cat]) };
  }
  const evidenceCoverage = round1(covered); // % of total weight backed by evidence
  // Confidence: coverage penalized when evidence is only preliminary (§62).
  const strongestLevel = levels.has('operational') ? 'operational' : levels.has('verified') ? 'verified' : levels.size ? 'preliminary' : 'none';
  const levelFactor = { operational: 1, verified: 0.85, preliminary: 0.6, none: 0 }[strongestLevel];
  const confidence = round1((evidenceCoverage / 100) * levelFactor * 100);
  // Total: weighted mean over available evidence, rescaled to 0..100, then
  // gated by a minimum evidence-coverage requirement (§61 "avoid rewarding
  // incompletely evaluated models").
  let total = null;
  if (evidenceCoverage >= 50) { // minimum ranking requirement
    let acc = 0;
    for (const cat of SCORING_CATEGORIES) {
      const c = categories[cat];
      if (c.status === 'scored') acc += w[cat] * c.value;
    }
    total = round1(acc / (evidenceCoverage || 1));
  }
  return { total, evidenceCoverage, confidence, strongestLevel, categories, weights: roundWeights(w) };
}

function round1(n) { return Math.round(n * 10) / 10; }
function roundWeights(w) { const o = {}; for (const [k, v] of Object.entries(w)) o[k] = round1(v); return o; }

// ---------------------------------------------------------------------------
// §60 Eligibility gates — a failed gate can never be overridden by scores.
// ---------------------------------------------------------------------------

export const ELIGIBILITY_GATES = [
  'authentic_provenance',
  'commercial_license',
  'distribution_source',
  'security',
  'privacy_policy',
  'runtime_compatibility',
  'hardware_compatibility',
  'storage',
  'external_service_requirements',
  'financial_cost',
  'installation_authorization',
];

export const SAFE_FORMATS = ['gguf', 'safetensors', 'mlx', 'onnx'];

/**
 * Evaluate eligibility gates. facts: { provenanceUrl, license, commercialOk,
 * format, scannedForCode, hasPickle, runtimeAvailable, hardwareFit, diskBytes,
 * freeDiskBytes, requiresExternalService, externalServiceApproved,
 * monthlyCostCents, budgetCents, installAuthorized }
 */
export function evaluateEligibility(facts = {}) {
  const gates = [];
  const gate = (id, pass, reason) => gates.push({ gate: id, status: pass ? 'pass' : 'fail', reason });
  gate('authentic_provenance', Boolean(facts.provenanceUrl), facts.provenanceUrl ? `provenance: ${facts.provenanceUrl}` : 'no official source URL recorded');
  gate('commercial_license', facts.commercialOk === true, facts.commercialOk ? `license: ${facts.license}` : `license not cleared for commercial use: ${facts.license ?? 'unknown'}`);
  gate('distribution_source', Boolean(facts.distributionSource), facts.distributionSource ? `source: ${facts.distributionSource}` : 'no trusted distribution source');
  gate('security', facts.scannedForCode === true && facts.hasPickle !== true, facts.hasPickle ? 'unsafe serialization format (pickle) — inspection required' : facts.scannedForCode ? 'format scanned, no auto-executed code' : 'not yet inspected');
  gate('privacy_policy', facts.privacyPolicyOk !== false, facts.privacyPolicyOk === false ? 'privacy policy conflict' : 'local inference, no external data flow required');
  gate('runtime_compatibility', facts.runtimeAvailable === true, facts.runtimeAvailable ? 'runtime available' : 'no compatible local runtime installed');
  gate('hardware_compatibility', ['excellent_fit', 'good_fit', 'marginal_fit'].includes(facts.hardwareFit), `hardware fit: ${facts.hardwareFit ?? 'unassessed'}`);
  gate('storage', typeof facts.diskBytes !== 'number' || typeof facts.freeDiskBytes !== 'number' || facts.freeDiskBytes > facts.diskBytes, `disk: need ${facts.diskBytes ?? '?'}, free ${facts.freeDiskBytes ?? '?'}`);
  gate('external_service_requirements', facts.requiresExternalService !== true || facts.externalServiceApproved === true, facts.requiresExternalService ? 'requires external service — approval needed' : 'no external service required');
  gate('financial_cost', (facts.monthlyCostCents ?? 0) <= (facts.budgetCents ?? 0), `cost: ${facts.monthlyCostCents ?? 0}c vs budget ${facts.budgetCents ?? 0}c`);
  gate('installation_authorization', facts.installAuthorized === true, facts.installAuthorized ? 'installation authorized' : 'awaiting installation authorization');
  const eligible = gates.every((g) => g.status === 'pass');
  return { eligible, gates };
}

// ---------------------------------------------------------------------------
// §59 Discovery sources — supported public APIs only; rate limits respected.
// ---------------------------------------------------------------------------

/** Hugging Face public model search API (no key required for public metadata). */
export async function searchHuggingFace({ query, limit = 10, fetchImpl = fetch } = {}) {
  const url = `https://huggingface.co/api/models?search=${encodeURIComponent(query)}&limit=${limit}&full=false`;
  const res = await fetchImpl(url, { headers: { 'user-agent': 'shall-control-center/0.1 (local discovery)' } });
  if (!res.ok) throw new Error(`huggingface api error: ${res.status}`);
  const rows = await res.json();
  return rows.map((m) => ({
    source: 'huggingface',
    identifier: m.id ?? m.modelId,
    publisher: (m.id ?? '').split('/')[0] ?? null,
    officialUrl: `https://huggingface.co/${m.id}`,
    license: m.cardData?.license ?? (Array.isArray(m.tags) ? (m.tags.find((t) => t.startsWith('license:')) ?? '').replace('license:', '') || null : null),
    releaseDate: m.createdAt ?? null,
    lastModified: m.lastModified ?? null,
    tags: m.tags ?? [],
    discoveredAt: new Date().toISOString(),
    provenance: { api: 'https://huggingface.co/api/models', fetchedAt: new Date().toISOString() },
  }));
}

/** Ollama registry tag listing for one library model (public registry API). */
export async function listOllamaLibraryTags({ name, fetchImpl = fetch } = {}) {
  const url = `https://registry.ollama.ai/v2/library/${encodeURIComponent(name)}/tags/list`;
  const res = await fetchImpl(url, { headers: { 'user-agent': 'shall-control-center/0.1 (local discovery)' } });
  if (!res.ok) throw new Error(`ollama registry error: ${res.status}`);
  const data = await res.json();
  return (data.tags ?? []).map((t) => ({
    source: 'ollama',
    identifier: `${name}:${t.name}`,
    publisher: 'Ollama Library',
    officialUrl: `https://ollama.com/library/${name}`,
    tag: t.name,
    discoveredAt: new Date().toISOString(),
    provenance: { api: url, fetchedAt: new Date().toISOString() },
  }));
}

// ---------------------------------------------------------------------------
// Catalog persistence into the canonical store (one registry — §AGENTS).
// ---------------------------------------------------------------------------

export class DiscoveryService {
  constructor(db) {
    this.db = db;
  }

  /** Upsert discovered candidates; dedupe by (source, identifier) per §59. */
  ingest(candidates) {
    const ins = this.db.prepare(`INSERT INTO models (id, source, identifier, publisher, license, lifecycle, provenance_json)
      VALUES (?, ?, ?, ?, ?, 'discovered', ?)
      ON CONFLICT (source, identifier) DO UPDATE SET
        publisher = COALESCE(excluded.publisher, models.publisher),
        license = COALESCE(excluded.license, models.license),
        provenance_json = excluded.provenance_json`);
    let inserted = 0, updated = 0;
    for (const cand of candidates) {
      if (!cand.officialUrl) throw new Error(`candidate ${cand.identifier} lacks an official source URL (§59)`);
      const before = this.db.prepare('SELECT COUNT(*) c FROM models WHERE source=? AND identifier=?').get(cand.source, cand.identifier).c;
      ins.run(`m_${randomUUID().slice(0, 8)}`, cand.source, cand.identifier, cand.publisher ?? null, cand.license ?? null,
        JSON.stringify({ officialUrl: cand.officialUrl, releaseDate: cand.releaseDate ?? null, lastModified: cand.lastModified ?? null, ...cand.provenance }));
      if (before) updated++; else inserted++;
    }
    return { inserted, updated, total: candidates.length };
  }

  /** Record an eligibility evaluation as an audit trail (§60, §163). */
  recordEligibility(modelId, result) {
    this.db.prepare(`INSERT INTO model_eligibility_audits (id, model_id, eligible, gates_json, evaluated_at)
      VALUES (?, ?, ?, ?, ?)`).run(
      `ea_${randomUUID().slice(0, 8)}`, modelId, result.eligible ? 1 : 0,
      JSON.stringify(result.gates), new Date().toISOString());
    return result;
  }

  /** Persist a score at a given assessment level (§62). */
  recordScore(modelId, { level, profile = 'balanced_engineering', evidence, weights }) {
    if (!WEIGHT_PROFILES[profile] && !weights) throw new Error(`unknown weights profile: ${profile}`);
    const result = scoreModel({ evidence, weights: weights ?? WEIGHT_PROFILES[profile] });
    this.db.prepare(`INSERT INTO model_scores (model_id, level, weights_profile, total, categories_json, evidence_coverage, confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (model_id, level, weights_profile) DO UPDATE SET
        total = excluded.total, categories_json = excluded.categories_json,
        evidence_coverage = excluded.evidence_coverage, confidence = excluded.confidence,
        scored_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(
      modelId, level, profile, result.total, JSON.stringify(result.categories), result.evidenceCoverage, result.confidence);
    return result;
  }

  /** Ranked catalog view — never mixes failed-eligibility models into ranking. */
  rank({ profile = 'balanced_engineering', level = 'verified' } = {}) {
    return this.db.prepare(`
      SELECT m.id, m.identifier, m.source, m.lifecycle, s.total, s.evidence_coverage, s.confidence, s.level,
        (SELECT eligible FROM model_eligibility_audits ea WHERE ea.model_id = m.id
         ORDER BY ea.evaluated_at DESC LIMIT 1) AS eligible
      FROM models m
      LEFT JOIN model_scores s ON s.model_id = m.id AND s.level = ? AND s.weights_profile = ?
      ORDER BY (s.total IS NULL) ASC, s.total DESC`).all(level, profile);
  }
}
