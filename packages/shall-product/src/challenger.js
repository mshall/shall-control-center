// V5 AI Challenger — structured critical review with explicit fact classes,
// evidence, failure scenarios and owner decision with known conditions.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const CHALLENGE_TYPES = ['assumption','supporting_evidence','contradictory_evidence','missing_information','alternative_explanation','failure_scenario','cost_implication','operational_risk','benefit','reversibility','safer_alternative','validation_experiment','condition_change','recommendation'];
export const CHALLENGE_FACT_CLASSES = ['fact','estimate','opinion','unknown'];
export const CHALLENGE_OUTCOMES = ['adopt','reject','revise','defer'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

export class ChallengerService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM challenger_reviews WHERE id = ?').get(id) ?? null; }
  #pointView(p) {
    return { id: p.id, reviewId: p.review_id, projectId: p.project_id, type: p.type, statement: p.statement, factClass: p.fact_class, evidence: p.evidence ?? null, confidence: p.confidence, createdAt: p.created_at, updatedAt: p.updated_at };
  }
  #view(row) {
    if (!row) return null;
    const points = this.db.prepare('SELECT * FROM challenger_points WHERE review_id = ? ORDER BY created_at ASC, rowid ASC').all(row.id).map((p) => this.#pointView(p));
    const byType = Object.fromEntries(CHALLENGE_TYPES.map((t) => [t, points.filter((p) => p.type === t).length]));
    return {
      id: row.id, projectId: row.project_id, title: row.title, decision: row.decision, context: row.context ?? null,
      status: row.status, reviewer: row.reviewer ?? null, independenceStatement: row.independence_statement ?? null,
      independent: Boolean(row.independent), outcome: row.outcome ?? null, decisionConditions: row.decision_conditions ?? null,
      decidedBy: row.decided_by ?? null, decidedAt: row.decided_at ?? null, createdBy: row.created_by,
      points, typeCounts: byType, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  create({ projectId, title, decision, context = null, createdBy = 'owner' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const id = `ch_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO challenger_reviews (id,project_id,title,decision,context,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, text(title, 'title', 240, true), text(decision, 'decision', 8000, true), text(context, 'context', 8000), 'draft', createdBy || 'owner', at, at);
    return this.get(id);
  }
  get(id) { return this.#view(this.#row(id)); }
  list({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM challenger_reviews WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY updated_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  update(id, { title, decision, context, reviewer, independenceStatement } = {}) {
    const row = this.#row(id); if (!row) throw new Error('challenge review not found');
    if (['decided','archived'].includes(row.status)) throw new Error(`review is ${row.status}; decided reviews cannot be edited`);
    const sets = []; const args = [];
    if (title !== undefined) { sets.push('title = ?'); args.push(text(title, 'title', 240, true)); }
    if (decision !== undefined) { sets.push('decision = ?'); args.push(text(decision, 'decision', 8000, true)); }
    if (context !== undefined) { sets.push('context = ?'); args.push(text(context, 'context', 8000)); }
    if (reviewer !== undefined) { sets.push('reviewer = ?'); args.push(text(reviewer, 'reviewer', 160)); }
    if (independenceStatement !== undefined) { sets.push('independence_statement = ?'); args.push(text(independenceStatement, 'independenceStatement', 2000)); }
    if (!sets.length) return this.get(id);
    sets.push('updated_at = ?'); args.push(now(), id);
    this.db.prepare(`UPDATE challenger_reviews SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.get(id);
  }
  addPoint(reviewId, { type, statement, factClass = 'unknown', evidence = null, confidence = 0.5 } = {}) {
    const row = this.#row(reviewId); if (!row) throw new Error('challenge review not found');
    if (['decided','archived'].includes(row.status)) throw new Error(`review is ${row.status}; decided reviews cannot be edited`);
    if (!CHALLENGE_TYPES.includes(type)) throw new Error('invalid challenge point type');
    if (!CHALLENGE_FACT_CLASSES.includes(factClass)) throw new Error('factClass must be fact, estimate, opinion or unknown');
    const conf = Number(confidence); if (!Number.isFinite(conf) || conf < 0 || conf > 1) throw new Error('confidence must be between 0 and 1');
    const id = `cp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO challenger_points (id,review_id,project_id,type,statement,fact_class,evidence,confidence,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, reviewId, row.project_id, type, text(statement, 'statement', 6000, true), factClass, text(evidence, 'evidence', 6000), conf, at, at);
    this.db.prepare('UPDATE challenger_reviews SET updated_at = ? WHERE id = ?').run(at, reviewId);
    return this.get(reviewId);
  }
  submit(reviewId, { reviewer, independenceStatement } = {}) {
    const row = this.#row(reviewId); if (!row) throw new Error('challenge review not found');
    if (row.status !== 'draft') throw new Error(`review is ${row.status}; only draft reviews can be submitted for review`);
    const reviewerName = text(reviewer, 'reviewer', 160, true);
    const independentStatement = text(independenceStatement, 'independenceStatement', 2000, true);
    if (reviewerName.toLowerCase() === row.created_by.toLowerCase()) throw new Error('independent reviewer must differ from the author/createdBy');
    this.db.prepare("UPDATE challenger_reviews SET status='review', reviewer=?, independent=1, independence_statement=?, updated_at=? WHERE id=?")
      .run(reviewerName, independentStatement, now(), reviewId);
    return this.get(reviewId);
  }
  decide(reviewId, { outcome, decidedBy = 'owner', conditions = null } = {}) {
    const row = this.#row(reviewId); if (!row) throw new Error('challenge review not found');
    if (row.status !== 'review') throw new Error(`review is ${row.status}; only a submitted review can be decided`);
    if (!CHALLENGE_OUTCOMES.includes(outcome)) throw new Error('outcome must be adopt, reject, revise or defer');
    const by = text(decidedBy, 'decidedBy', 160, true);
    const at = now();
    this.db.prepare("UPDATE challenger_reviews SET status='decided', outcome=?, decision_conditions=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?")
      .run(outcome, text(conditions, 'conditions', 4000), by, at, at, reviewId);
    return this.get(reviewId);
  }
  summary({ projectId = null } = {}) {
    const reviews = this.list({ projectId });
    const byStatus = {}; const byOutcome = {}; const byType = {}; let points = 0;
    for (const r of reviews) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
      if (r.outcome) byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
      for (const p of r.points) { byType[p.type] = (byType[p.type] ?? 0) + 1; points++; }
    }
    return { totalReviews: reviews.length, totalPoints: points, byStatus, byOutcome, byType };
  }
}
