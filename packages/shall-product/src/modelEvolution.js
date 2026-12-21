// V5 Intelligent Model Evolution — Champion vs Challenger records with
// evidence-bearing measurements, qualified recommendations and rollback.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const MODEL_TASK_CATEGORIES = ['code_generation','architecture_analysis','testing','debugging','documentation','general'];
export const MODEL_METRICS = { functional_quality: true, tool_reliability: true, task_quality: true, latency_ms: false, memory_gb: false, storage_gb: false, context_window_tokens: true, general_quality: true };
export const MODEL_REQUIRED_METRICS = ['functional_quality','tool_reliability','task_quality','latency_ms','memory_gb'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
const nonNeg = (v, name) => {
  if (v == null) return null;
  const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
};

export class ModelEvolutionService {
  constructor(db) { this.db = db; }
  #reviewRow(id) { return this.db.prepare('SELECT * FROM model_evolution_reviews WHERE id = ?').get(id) ?? null; }
  #measurements(id) {
    return this.db.prepare('SELECT * FROM model_evolution_measurements WHERE review_id = ? ORDER BY metric ASC, created_at ASC').all(id).map((m) => ({
      id: m.id, reviewId: m.review_id, metric: m.metric, championValue: m.champion_value, candidateValue: m.candidate_value,
      unit: m.unit ?? null, higherIsBetter: Boolean(m.higher_is_better), sampleSize: m.sample_size ?? null, evidence: m.evidence,
      measuredAt: m.measured_at ?? null, createdAt: m.created_at,
      delta: m.candidate_value - m.champion_value,
      candidateBetter: m.higher_is_better ? m.candidate_value > m.champion_value : m.candidate_value < m.champion_value,
      tie: m.candidate_value === m.champion_value,
    }));
  }
  #reviewView(row) {
    if (!row) return null;
    return {
      id: row.id, taskCategory: row.task_category, championIdentifier: row.champion_identifier, championVersion: row.champion_version ?? null,
      candidateIdentifier: row.candidate_identifier, candidateVersion: row.candidate_version ?? null, candidateSource: row.candidate_source ?? null,
      licenseName: row.license_name ?? null, licenseSuitable: Boolean(row.license_suitable), quantization: row.quantization ?? null,
      contextWindow: row.context_window ?? null, toolSupport: row.tool_support ?? null, memoryRequirementGb: row.memory_requirement_gb ?? null,
      storageGb: row.storage_gb ?? null, sourceVerified: Boolean(row.source_verified), compatibility: row.compatibility,
      storageVerified: Boolean(row.storage_verified), status: row.status, recommendation: row.recommendation, summary: row.summary ?? null,
      evaluatedAt: row.evaluated_at ?? null, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
      measurements: this.#measurements(row.id),
    };
  }
  createReview({ taskCategory, championIdentifier, championVersion = null, candidateIdentifier, candidateVersion = null, candidateSource = null, licenseName = null, licenseSuitable = false, quantization = null, contextWindow = null, toolSupport = null, memoryRequirementGb = null, storageGb = null, sourceVerified = false, compatibility = 'unknown', storageVerified = false, createdBy = 'owner' } = {}) {
    if (!MODEL_TASK_CATEGORIES.includes(taskCategory)) throw new Error('invalid model task category');
    if (!['unknown','compatible','incompatible'].includes(compatibility)) throw new Error('compatibility must be unknown, compatible or incompatible');
    const champ = text(championIdentifier, 'championIdentifier', 200, true); const cand = text(candidateIdentifier, 'candidateIdentifier', 200, true);
    const cv = text(candidateVersion, 'candidateVersion', 100); const hv = text(championVersion, 'championVersion', 100);
    if (champ === cand && (cv ?? '') === (hv ?? '')) throw new Error('candidate must differ from champion identifier/version');
    const ctx = contextWindow == null ? null : Number(contextWindow); if (ctx != null && (!Number.isInteger(ctx) || ctx <= 0)) throw new Error('contextWindow must be a positive integer');
    const id = `mev_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO model_evolution_reviews
      (id,task_category,champion_identifier,champion_version,candidate_identifier,candidate_version,candidate_source,license_name,license_suitable,quantization,context_window,tool_support,memory_requirement_gb,storage_gb,source_verified,compatibility,storage_verified,status,recommendation,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft','insufficient_evidence',?,?,?)`).run(
      id, taskCategory, champ, hv, cand, cv, text(candidateSource, 'candidateSource', 400), text(licenseName, 'licenseName', 200), bool(licenseSuitable) ? 1 : 0,
      text(quantization, 'quantization', 100), ctx, text(toolSupport, 'toolSupport', 1000), nonNeg(memoryRequirementGb, 'memoryRequirementGb'), nonNeg(storageGb, 'storageGb'),
      bool(sourceVerified) ? 1 : 0, compatibility, bool(storageVerified) ? 1 : 0, createdBy || 'owner', at, at,
    );
    return this.getReview(id);
  }
  getReview(id) { return this.#reviewView(this.#reviewRow(id)); }
  listReviews({ taskCategory = null, status = null } = {}) {
    let sql = 'SELECT * FROM model_evolution_reviews WHERE 1=1'; const args = [];
    if (taskCategory) { sql += ' AND task_category = ?'; args.push(taskCategory); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY updated_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#reviewView(r));
  }
  recordMeasurement(reviewId, { metric, championValue, candidateValue, unit = null, higherIsBetter = undefined, sampleSize = null, evidence, measuredAt = null } = {}) {
    const row = this.#reviewRow(reviewId); if (!row) throw new Error('model evolution review not found');
    if (['promoted','rejected'].includes(row.status)) throw new Error(`review is ${row.status}; measurements cannot be changed`);
    if (!Object.keys(MODEL_METRICS).includes(metric)) throw new Error('invalid model measurement metric');
    const a = Number(championValue), b = Number(candidateValue);
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('championValue and candidateValue must be numbers');
    const ev = text(evidence, 'evidence', 8000, true);
    let sample = null; if (sampleSize != null) { sample = Number(sampleSize); if (!Number.isInteger(sample) || sample <= 0) throw new Error('sampleSize must be a positive integer'); }
    let measured = null; if (measuredAt != null) { const ms = Date.parse(measuredAt); if (!Number.isFinite(ms)) throw new Error('measuredAt must be an ISO timestamp'); measured = new Date(ms).toISOString(); }
    const higher = higherIsBetter === undefined ? MODEL_METRICS[metric] : bool(higherIsBetter);
    const at = now(); const existing = this.db.prepare('SELECT id FROM model_evolution_measurements WHERE review_id = ? AND metric = ?').get(reviewId, metric);
    if (existing) {
      this.db.prepare('UPDATE model_evolution_measurements SET champion_value=?, candidate_value=?, unit=?, higher_is_better=?, sample_size=?, evidence=?, measured_at=? WHERE id=?')
        .run(a, b, text(unit, 'unit', 60), higher ? 1 : 0, sample, ev, measured, existing.id);
    } else {
      this.db.prepare('INSERT INTO model_evolution_measurements (id,review_id,metric,champion_value,candidate_value,unit,higher_is_better,sample_size,evidence,measured_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(`mem_${randomUUID().slice(0, 12)}`, reviewId, metric, a, b, text(unit, 'unit', 60), higher ? 1 : 0, sample, ev, measured, at);
    }
    if (row.status === 'evaluated') this.db.prepare("UPDATE model_evolution_reviews SET status='draft', recommendation='insufficient_evidence', summary=NULL, evaluated_at=NULL, updated_at=? WHERE id=?").run(at, reviewId);
    else this.db.prepare('UPDATE model_evolution_reviews SET updated_at=? WHERE id=?').run(at, reviewId);
    return this.getReview(reviewId);
  }
  evaluate(reviewId) {
    const row = this.#reviewRow(reviewId); if (!row) throw new Error('model evolution review not found');
    if (['promoted','rejected'].includes(row.status)) throw new Error(`review is ${row.status}; cannot re-evaluate`);
    const gateReasons = [];
    if (!row.source_verified) gateReasons.push('candidate source/identity is not verified');
    if (row.compatibility !== 'compatible') gateReasons.push('hardware/runtime compatibility is not confirmed compatible');
    if (!row.license_suitable) gateReasons.push('license suitability is not confirmed');
    if (!row.storage_verified) gateReasons.push('required storage availability is not verified');
    const measurements = this.#measurements(reviewId); const byMetric = Object.fromEntries(measurements.map((m) => [m.metric, m]));
    const missing = MODEL_REQUIRED_METRICS.filter((m) => !byMetric[m]);
    let recommendation, summary;
    if (gateReasons.length) {
      recommendation = 'not_qualified'; summary = `Not qualified: ${gateReasons.join('; ')}.`;
    } else if (missing.length) {
      recommendation = 'insufficient_evidence'; summary = `Insufficient measured evidence: missing ${missing.join(', ')}. No promotion is recommended from a single newer version or too few measurements.`;
    } else {
      const required = MODEL_REQUIRED_METRICS.map((m) => byMetric[m]);
      const wins = required.filter((m) => m.candidateBetter).length; const losses = required.filter((m) => !m.candidateBetter && !m.tie).length; const ties = required.filter((m) => m.tie).length;
      const detail = required.map((m) => `${m.metric}: champion ${m.championValue} vs candidate ${m.candidateValue}`).join('; ');
      if (losses === 0 && wins >= 2) { recommendation = 'promote'; summary = `Candidate is no worse on every required measured metric and better on ${wins} (wins ${wins}, ties ${ties}, losses ${losses}). ${detail}.`; }
      else { recommendation = 'keep_champion'; summary = `Keep the incumbent champion: wins ${wins}, ties ${ties}, losses ${losses}; promotion requires zero regressions and at least two improvements. ${detail}.`; }
    }
    const at = now();
    this.db.prepare('UPDATE model_evolution_reviews SET status=?, recommendation=?, summary=?, evaluated_at=?, updated_at=? WHERE id=?').run('evaluated', recommendation, summary, at, at, reviewId);
    return this.getReview(reviewId);
  }
  getChampion(taskCategory) { return this.db.prepare('SELECT * FROM model_champions WHERE task_category = ?').get(taskCategory) ?? null; }
  champions() { return this.db.prepare('SELECT * FROM model_champions ORDER BY task_category ASC').all(); }
  events({ taskCategory = null } = {}) {
    let sql = 'SELECT * FROM model_promotion_events WHERE 1=1'; const args = []; if (taskCategory) { sql += ' AND task_category = ?'; args.push(taskCategory); }
    sql += ' ORDER BY created_at ASC, rowid ASC LIMIT 500'; return this.db.prepare(sql).all(...args);
  }
  #event(category, type, fromId, toId, reviewId, actor, evidence) {
    this.db.prepare('INSERT INTO model_promotion_events (id,task_category,type,from_identifier,to_identifier,review_id,actor,evidence,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(`mpe_${randomUUID().slice(0, 12)}`, category, type, fromId ?? null, toId, reviewId ?? null, actor || 'owner', evidence ?? null, now());
  }
  promote(reviewId, { actor = 'owner' } = {}) {
    const row = this.#reviewRow(reviewId); if (!row) throw new Error('model evolution review not found');
    if (row.status !== 'evaluated') throw new Error('evaluate the review before promotion');
    if (row.recommendation !== 'promote') throw new Error('only a review recommended for promotion can be promoted');
    const current = this.getChampion(row.task_category);
    if (current && current.model_identifier !== row.champion_identifier) throw new Error('the recorded champion has changed; evaluate a new review against the current champion');
    const at = now();
    if (current) {
      this.db.prepare('UPDATE model_champions SET model_identifier=?, model_version=?, previous_model_identifier=?, review_id=?, promoted_at=?, updated_at=? WHERE task_category=?')
        .run(row.candidate_identifier, row.candidate_version ?? null, current.model_identifier, reviewId, at, at, row.task_category);
    } else {
      this.db.prepare('INSERT INTO model_champions (task_category,model_identifier,model_version,previous_model_identifier,review_id,promoted_at,updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(row.task_category, row.candidate_identifier, row.candidate_version ?? null, row.champion_identifier, reviewId, at, at);
    }
    this.#event(row.task_category, 'promote', current?.model_identifier ?? row.champion_identifier, row.candidate_identifier, reviewId, actor, row.summary);
    this.db.prepare("UPDATE model_evolution_reviews SET status='promoted', updated_at=? WHERE id=?").run(at, reviewId);
    return { review: this.getReview(reviewId), champion: this.getChampion(row.task_category) };
  }
  rollback(taskCategory, { actor = 'owner', reason } = {}) {
    if (!MODEL_TASK_CATEGORIES.includes(taskCategory)) throw new Error('invalid model task category');
    const why = text(reason, 'reason', 2000, true);
    const current = this.getChampion(taskCategory); if (!current) throw new Error('no champion recorded for this task category');
    if (!current.previous_model_identifier) throw new Error('no previous champion is recorded for rollback');
    const review = current.review_id ? this.#reviewRow(current.review_id) : null;
    const at = now(); const prev = current.previous_model_identifier;
    this.db.prepare('UPDATE model_champions SET model_identifier=?, model_version=?, previous_model_identifier=?, review_id=NULL, promoted_at=?, updated_at=? WHERE task_category=?')
      .run(prev, review?.champion_identifier === prev ? review.champion_version ?? null : null, current.model_identifier, at, at, taskCategory);
    this.#event(taskCategory, 'rollback', current.model_identifier, prev, null, actor, why);
    return { champion: this.getChampion(taskCategory), rolledBackFrom: current.model_identifier, event: this.events({ taskCategory }).at(-1) };
  }
  summary() {
    const reviews = this.listReviews(); const byCategory = {}; const byStatus = {}; const byRecommendation = {};
    for (const r of reviews) { byCategory[r.taskCategory] = (byCategory[r.taskCategory] ?? 0) + 1; byStatus[r.status] = (byStatus[r.status] ?? 0) + 1; byRecommendation[r.recommendation] = (byRecommendation[r.recommendation] ?? 0) + 1; }
    return { reviews: reviews.length, byCategory, byStatus, byRecommendation, champions: this.champions().length };
  }
}
