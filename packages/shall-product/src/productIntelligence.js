// V5 Product Intelligence — source-tracked observations and reviewable
// opportunity backlog. No invented capabilities and no automatic work.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const PI_SOURCE_TYPES = ['competitor','review','app_store','pricing_page','publication','regulatory','owner_feedback','other'];
export const PI_OBSERVATION_CATEGORIES = ['feature','pricing','complaint','market_trend','technology','regulatory','customer_feedback'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const date = (value, name, required = false) => {
  if (value == null && !required) return null;
  const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO timestamp`); return new Date(ms).toISOString();
};
const num = (value, name, min, max) => { const n = Number(value); if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}`); return n; };

export class ProductIntelligenceService {
  constructor(db) { this.db = db; }
  #project(projectId) { if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found'); }
  #sourceRow(id) { return this.db.prepare('SELECT * FROM product_sources WHERE id = ?').get(id) ?? null; }
  #sourceView(r) {
    return {
      id: r.id, projectId: r.project_id, url: r.url, title: r.title ?? null, publisher: r.publisher ?? null, sourceType: r.source_type,
      retrievedAt: r.retrieved_at, publishedAt: r.published_at ?? null, market: r.market ?? null, currency: r.currency ?? null,
      reliability: r.reliability, accessNotes: r.access_notes ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }
  addSource({ projectId, url, title = null, publisher = null, sourceType = 'other', retrievedAt = null, publishedAt = null, market = null, currency = null, reliability = 'unknown', accessNotes = null, createdBy = 'owner' } = {}) {
    this.#project(projectId);
    let parsed; try { parsed = new URL(url); } catch { throw new Error('source url must be an absolute http(s) URL'); }
    if (!['http:','https:'].includes(parsed.protocol)) throw new Error('source url must be an absolute http(s) URL');
    if (!PI_SOURCE_TYPES.includes(sourceType)) throw new Error('invalid source type');
    if (!['high','medium','low','unknown'].includes(reliability)) throw new Error('invalid source reliability');
    const retrieved = date(retrievedAt ?? now(), 'retrievedAt', true); const published = date(publishedAt, 'publishedAt');
    const id = `pis_${randomUUID().slice(0, 12)}`; const at = now();
    try {
      this.db.prepare('INSERT INTO product_sources (id,project_id,url,title,publisher,source_type,retrieved_at,published_at,market,currency,reliability,access_notes,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, projectId, parsed.toString(), text(title, 'title', 400), text(publisher, 'publisher', 240), sourceType, retrieved, published, text(market, 'market', 160), text(currency, 'currency', 12), reliability, text(accessNotes, 'accessNotes', 2000), createdBy || 'owner', at, at);
    } catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('source URL already recorded in this project'); throw error; }
    return this.getSource(id);
  }
  getSource(id) { return this.#sourceView(this.#sourceRow(id)); }
  listSources({ projectId } = {}) {
    if (!projectId) throw new Error('projectId is required');
    return this.db.prepare('SELECT * FROM product_sources WHERE project_id = ? ORDER BY retrieved_at DESC, rowid DESC LIMIT 500').all(projectId).map((r) => this.#sourceView(r));
  }
  #obsRow(id) { return this.db.prepare('SELECT * FROM product_observations WHERE id = ?').get(id) ?? null; }
  #obsView(r) {
    return {
      id: r.id, projectId: r.project_id, sourceId: r.source_id, competitor: r.competitor ?? null, category: r.category,
      statement: r.statement, evidenceExcerpt: r.evidence_excerpt ?? null, priceAmount: r.price_amount ?? null, priceCurrency: r.price_currency ?? null,
      pricePeriod: r.price_period ?? null, market: r.market ?? null, confidence: r.confidence, verificationStatus: r.verification_status,
      reviewedBy: r.reviewed_by ?? null, reviewedAt: r.reviewed_at ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }
  addObservation({ projectId = null, sourceId, competitor = null, category, statement, evidenceExcerpt = null, priceAmount = null, priceCurrency = null, pricePeriod = null, market = null, confidence = 0.5 } = {}) {
    const source = this.#sourceRow(sourceId); if (!source) throw new Error('source not found');
    if (projectId && projectId !== source.project_id) throw new Error('source not found in the explicit project');
    if (!PI_OBSERVATION_CATEGORIES.includes(category)) throw new Error('invalid observation category');
    const conf = num(confidence, 'confidence', 0, 1);
    let price = null;
    if (priceAmount != null) { price = Number(priceAmount); if (!Number.isFinite(price) || price < 0) throw new Error('priceAmount must be a non-negative number'); }
    const curr = text(priceCurrency, 'priceCurrency', 12);
    if (price != null && !curr) throw new Error('priceCurrency is required when priceAmount is recorded');
    const id = `pio_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO product_observations (id,project_id,source_id,competitor,category,statement,evidence_excerpt,price_amount,price_currency,price_period,market,confidence,verification_status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, source.project_id, sourceId, text(competitor, 'competitor', 160), category, text(statement, 'statement', 6000, true), text(evidenceExcerpt, 'evidenceExcerpt', 6000), price, curr, text(pricePeriod, 'pricePeriod', 80), text(market ?? source.market, 'market', 160), conf, 'unverified', 'owner', at, at);
    return this.#obsView(this.#obsRow(id));
  }
  listObservations({ projectId = null, sourceId = null, category = null, verificationStatus = null } = {}) {
    let sql = 'SELECT * FROM product_observations WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (sourceId) { sql += ' AND source_id = ?'; args.push(sourceId); }
    if (category) { sql += ' AND category = ?'; args.push(category); }
    if (verificationStatus) { sql += ' AND verification_status = ?'; args.push(verificationStatus); }
    sql += ' ORDER BY created_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#obsView(r));
  }
  reviewObservation(id, { verificationStatus, reviewedBy = 'owner' } = {}) {
    const row = this.#obsRow(id); if (!row) throw new Error('observation not found');
    if (!['unverified','reviewed','outdated'].includes(verificationStatus)) throw new Error('invalid verification status');
    const by = text(reviewedBy, 'reviewedBy', 160, true); const at = now();
    this.db.prepare('UPDATE product_observations SET verification_status=?, reviewed_by=?, reviewed_at=?, updated_at=? WHERE id=?').run(verificationStatus, by, at, at, id);
    return this.#obsView(this.#obsRow(id));
  }
  #oppRow(id) { return this.db.prepare('SELECT * FROM product_opportunities WHERE id = ?').get(id) ?? null; }
  #oppView(r) {
    return {
      id: r.id, projectId: r.project_id, observationId: r.observation_id ?? null, title: r.title, rationale: r.rationale,
      proposedExperiment: r.proposed_experiment ?? null, status: r.status, ownerDecision: r.owner_decision ?? null, decidedBy: r.decided_by ?? null,
      decidedAt: r.decided_at ?? null, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }
  createOpportunity({ projectId, observationId = null, title, rationale, proposedExperiment = null } = {}) {
    this.#project(projectId);
    if (observationId) { const obs = this.#obsRow(observationId); if (!obs || obs.project_id !== projectId) throw new Error('observation not found in the explicit project'); }
    const id = `piopp_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO product_opportunities (id,project_id,observation_id,title,rationale,proposed_experiment,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, observationId, text(title, 'title', 240, true), text(rationale, 'rationale', 6000, true), text(proposedExperiment, 'proposedExperiment', 4000), 'proposed', 'owner', at, at);
    return this.#oppView(this.#oppRow(id));
  }
  listOpportunities({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM product_opportunities WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY updated_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#oppView(r));
  }
  decideOpportunity(id, { status, ownerDecision = null, decidedBy = 'owner' } = {}) {
    const row = this.#oppRow(id); if (!row) throw new Error('opportunity not found');
    if (!['proposed','reviewing','accepted','rejected','archived'].includes(status)) throw new Error('invalid opportunity status');
    if (['accepted','rejected'].includes(status) && !text(ownerDecision, 'ownerDecision', 4000, true)) throw new Error('ownerDecision is required when accepting/rejecting an opportunity');
    const at = now();
    this.db.prepare('UPDATE product_opportunities SET status=?, owner_decision=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?').run(status, text(ownerDecision, 'ownerDecision', 4000), text(decidedBy, 'decidedBy', 160), ['accepted','rejected','archived'].includes(status) ? at : null, at, id);
    return this.#oppView(this.#oppRow(id));
  }
  summary({ projectId } = {}) {
    this.#project(projectId);
    const sources = this.listSources({ projectId }); const observations = this.listObservations({ projectId }); const opportunities = this.listOpportunities({ projectId });
    const byCategory = {}; const byVerification = {}; for (const o of observations) { byCategory[o.category] = (byCategory[o.category] ?? 0) + 1; byVerification[o.verificationStatus] = (byVerification[o.verificationStatus] ?? 0) + 1; }
    const byOpportunityStatus = {}; for (const o of opportunities) byOpportunityStatus[o.status] = (byOpportunityStatus[o.status] ?? 0) + 1;
    return { projectId, sources: sources.length, observations: observations.length, byCategory, byVerification, opportunities: opportunities.length, byOpportunityStatus, note: 'Source-tracked observations only; no inferred missing capability is treated as proof, and unverified observations never become mandatory work.' };
  }
  landscape({ projectId } = {}) {
    this.#project(projectId); const sources = this.listSources({ projectId }); const observations = this.listObservations({ projectId });
    const bySource = {}; for (const s of sources) bySource[s.id] = { ...s, observationCount: observations.filter((o) => o.sourceId === s.id).length, observations: observations.filter((o) => o.sourceId === s.id) };
    const competitors = {};
    for (const o of observations) { const key = o.competitor || 'unattributed'; if (!competitors[key]) competitors[key] = []; competitors[key].push({ id: o.id, category: o.category, statement: o.statement, verificationStatus: o.verificationStatus, confidence: o.confidence, sourceId: o.sourceId }); }
    return { projectId, sources: Object.values(bySource), competitors, note: 'Competitor views are grouped only from explicitly recorded observations; missing evidence is not proof of absence.' };
  }
}
