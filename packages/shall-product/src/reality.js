// V5 Engineering Reality Engine — capability evidence matrix with explicit
// freshness and requirement blockers. State is derived, never manually scored.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const DIMENSIONS = ['requirements','implementation','integration','runtime','user_journey','business_outcome','operational_readiness'];
const EVIDENCE_TYPES = ['source_reference','commit','git_diff','test_execution','browser_screenshot','browser_trace','synthetic_workflow','api_verification','build_output','review_record','deployment_identifier','runtime_health','business_metric'];
const STATES = ['proposed','specified','implemented','connected','test_passing','runtime_verified','journey_verified','business_verified','operationally_verified','degraded','regressed'];
const NORMAL_STATES = STATES.filter((s) => !['degraded','regressed'].includes(s));
const RANK = Object.fromEntries(NORMAL_STATES.map((s, i) => [s, i]));
const NEXT = {
  proposed: { state: 'specified', dimension: 'requirements' },
  specified: { state: 'implemented', dimension: 'implementation' },
  implemented: { state: 'connected', dimension: 'integration' },
  connected: { state: 'test_passing', evidenceType: 'test_execution' },
  test_passing: { state: 'runtime_verified', dimension: 'runtime' },
  runtime_verified: { state: 'journey_verified', dimension: 'user_journey' },
  journey_verified: { state: 'business_verified', dimension: 'business_outcome' },
  business_verified: { state: 'operationally_verified', dimension: 'operational_readiness' },
  operationally_verified: null,
};
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const stringList = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim())) throw new Error(`${name} must be an array of non-empty strings`);
  return [...new Set(value.map((v) => v.trim()))];
};
const iso = (value, name) => {
  const ms = Date.parse(value); if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO timestamp`);
  return new Date(ms).toISOString();
};

export class RealityService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM reality_capabilities WHERE id = ?').get(id) ?? null; }
  #deriveState(freshDimensions, freshTypes, blockingCount) {
    let state = 'proposed';
    if (freshDimensions.has('requirements')) state = 'specified';
    if (state === 'specified' && freshDimensions.has('implementation')) state = 'implemented';
    if (state === 'implemented' && freshDimensions.has('integration')) state = 'connected';
    if (state === 'connected' && freshTypes.has('test_execution')) state = 'test_passing';
    if (state === 'test_passing' && freshDimensions.has('runtime')) state = 'runtime_verified';
    if (state === 'runtime_verified' && freshDimensions.has('user_journey')) state = 'journey_verified';
    if (state === 'journey_verified' && freshDimensions.has('business_outcome')) state = 'business_verified';
    if (state === 'business_verified' && freshDimensions.has('operational_readiness')) state = 'operationally_verified';
    const evidenceState = state;
    let verifiedState = state;
    if (blockingCount > 0 && RANK[verifiedState] > RANK.test_passing) verifiedState = 'test_passing';
    return { evidenceState, verifiedState };
  }
  #assess(row) {
    const requirements = parse(row.requirement_ids_json, []);
    const evidenceRows = this.db.prepare('SELECT * FROM reality_evidence WHERE capability_id = ? ORDER BY observed_at DESC, rowid DESC').all(row.id);
    const currentMs = Date.now();
    const evidence = evidenceRows.map((e) => {
      const observedMs = Date.parse(e.observed_at);
      const expiresMs = observedMs + e.freshness_ttl_seconds * 1000;
      const ttlExpired = !Number.isFinite(expiresMs) || currentMs > expiresMs;
      const revisionMismatch = Boolean(row.current_revision && e.source_revision !== row.current_revision);
      const environmentMismatch = Boolean(row.environment && e.environment && e.environment !== row.environment);
      const stale = ttlExpired || revisionMismatch || environmentMismatch;
      const reasons = [];
      if (ttlExpired) reasons.push('ttl_expired');
      if (revisionMismatch) reasons.push('source_revision_changed');
      if (environmentMismatch) reasons.push('environment_changed');
      return {
        id: e.id, capabilityId: e.capability_id, dimension: e.dimension, evidenceType: e.evidence_type,
        reference: e.reference, summary: e.summary ?? null, observedAt: e.observed_at, sourceRevision: e.source_revision ?? null,
        environment: e.environment ?? null, confidence: e.confidence, freshnessTtlSeconds: e.freshness_ttl_seconds,
        verifiedBy: e.verified_by ?? null, createdAt: e.created_at, expiresAt: Number.isFinite(expiresMs) ? new Date(expiresMs).toISOString() : null,
        stale, staleReasons: reasons,
      };
    });
    const fresh = evidence.filter((e) => !e.stale);
    const freshDimensions = new Set(fresh.map((e) => e.dimension));
    const freshTypes = new Set(fresh.map((e) => e.evidenceType));
    const blockers = [];
    for (const requirementId of requirements) {
      const req = this.db.prepare('SELECT id, requirement_key, wording, status, project_id FROM prompt_requirements WHERE id = ?').get(requirementId);
      if (!req || req.project_id !== row.project_id) blockers.push({ id: requirementId, reason: 'requirement_not_found_in_project' });
      else if (!['verified','superseded'].includes(req.status)) blockers.push({ id: requirementId, key: req.requirement_key, status: req.status, wording: req.wording, reason: 'requirement_not_verified' });
    }
    const derived = this.#deriveState(freshDimensions, freshTypes, blockers.length);
    const state = row.incident_state ?? derived.verifiedState;
    const next = row.incident_state ? null : NEXT[derived.verifiedState];
    const nextStep = blockers.length > 0 && RANK[derived.evidenceState] > RANK.test_passing
      ? { state: 'resolve_requirement_blockers', requirementIds: blockers.map((b) => b.id) }
      : next ? { state: next.state, ...(next.dimension ? { dimension: next.dimension } : {}), ...(next.evidenceType ? { evidenceType: next.evidenceType } : {}) } : null;
    const freshConfidence = fresh.length ? Math.round((fresh.reduce((sum, e) => sum + e.confidence, 0) / fresh.length) * 100) / 100 : null;
    return {
      id: row.id, projectId: row.project_id, featureKey: row.feature_key, name: row.name, description: row.description ?? null,
      businessOutcome: row.business_outcome ?? null, claimedState: row.claimed_state, state,
      evidenceState: derived.evidenceState, verifiedState: derived.verifiedState, requirementBlocked: blockers.length > 0,
      blockingRequirements: blockers, currentRevision: row.current_revision ?? null, environment: row.environment ?? null,
      requirementIds: requirements, incident: row.incident_state ? { state: row.incident_state, reason: row.incident_reason ?? null, at: row.incident_at ?? null } : null,
      evidence, missingDimensions: DIMENSIONS.filter((d) => !freshDimensions.has(d)), nextStep,
      confidence: freshConfidence, freshness: {
        total: evidence.length, fresh: fresh.length, stale: evidence.length - fresh.length,
        nextExpiryAt: fresh.length ? fresh.map((e) => e.expiresAt).filter(Boolean).sort()[0] ?? null : null,
      },
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #rowFor(id) { const row = this.#row(id); if (!row) throw new Error('capability not found'); return row; }
  create({ projectId, featureKey, name, description = null, businessOutcome = null, claimedState = 'proposed', currentRevision = null, environment = null, requirementIds = [] } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const key = text(featureKey ?? name, 'featureKey', 160, true).replaceAll(' ', '-').toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,159}$/.test(key)) throw new Error('featureKey must be lowercase letters, digits, dots, underscores or hyphens');
    if (!STATES.includes(claimedState)) throw new Error('claimedState is invalid');
    const id = `rc_${randomUUID().slice(0, 12)}`; const at = now();
    try {
      this.db.prepare(`INSERT INTO reality_capabilities (id,project_id,feature_key,name,description,business_outcome,claimed_state,current_revision,environment,requirement_ids_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, key, text(name, 'name', 240, true), text(description, 'description', 4000),
        text(businessOutcome, 'businessOutcome', 2000), claimedState, text(currentRevision, 'currentRevision', 200), text(environment, 'environment', 160), JSON.stringify(stringList(requirementIds, 'requirementIds')), at, at);
    } catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('featureKey already exists in this project'); throw error; }
    return this.get(id);
  }
  get(id) { const row = this.#row(id); return row ? this.#assess(row) : null; }
  list({ projectId = null, state = null } = {}) {
    let sql = 'SELECT * FROM reality_capabilities WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    sql += ' ORDER BY updated_at DESC LIMIT 500';
    let capabilities = this.db.prepare(sql).all(...args).map((row) => this.#assess(row));
    if (state) capabilities = capabilities.filter((c) => c.state === state || c.verifiedState === state);
    return capabilities;
  }
  update(id, patch = {}) {
    const row = this.#rowFor(id);
    const sets = []; const args = [];
    const fields = { name: ['name', 240, true], description: ['description', 4000, false], businessOutcome: ['business_outcome', 2000, false] };
    for (const [key, [column, max, required]] of Object.entries(fields)) if (patch[key] !== undefined) { sets.push(`${column} = ?`); args.push(text(patch[key], key, max, required)); }
    if (patch.claimedState !== undefined) { if (!STATES.includes(patch.claimedState)) throw new Error('claimedState is invalid'); sets.push('claimed_state = ?'); args.push(patch.claimedState); }
    if (patch.requirementIds !== undefined) { sets.push('requirement_ids_json = ?'); args.push(JSON.stringify(stringList(patch.requirementIds, 'requirementIds'))); }
    if (!sets.length) return this.get(id);
    sets.push('updated_at = ?'); args.push(now(), id);
    this.db.prepare(`UPDATE reality_capabilities SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.get(id);
  }
  setRevision(id, { revision, environment } = {}) {
    this.#rowFor(id);
    const rev = text(revision, 'revision', 200, true);
    if (environment === undefined) this.db.prepare('UPDATE reality_capabilities SET current_revision = ?, updated_at = ? WHERE id = ?').run(rev, now(), id);
    else this.db.prepare('UPDATE reality_capabilities SET current_revision = ?, environment = ?, updated_at = ? WHERE id = ?').run(rev, text(environment, 'environment', 160), now(), id);
    return this.get(id);
  }
  addEvidence(capabilityId, { dimension, evidenceType, reference, summary = null, observedAt = now(), sourceRevision = undefined, environment = undefined, confidence = 0.8, freshnessTtlSeconds = 604800, verifiedBy = null } = {}) {
    const capability = this.#rowFor(capabilityId);
    if (!DIMENSIONS.includes(dimension)) throw new Error('invalid evidence dimension');
    if (!EVIDENCE_TYPES.includes(evidenceType)) throw new Error('invalid evidence type');
    const ref = text(reference, 'reference', 2000, true);
    const observed = iso(observedAt, 'observedAt');
    if (Date.parse(observed) > Date.now() + 5 * 60 * 1000) throw new Error('observedAt cannot be in the future');
    const ttl = Number(freshnessTtlSeconds);
    if (!Number.isInteger(ttl) || ttl <= 0 || ttl > 31536000) throw new Error('freshnessTtlSeconds must be an integer between 1 and 31536000');
    const conf = Number(confidence);
    if (!Number.isFinite(conf) || conf < 0 || conf > 1) throw new Error('confidence must be between 0 and 1');
    const id = `re_${randomUUID().slice(0, 12)}`;
    const revision = sourceRevision === undefined ? capability.current_revision : text(sourceRevision, 'sourceRevision', 200);
    const env = environment === undefined ? capability.environment : text(environment, 'environment', 160);
    this.db.prepare(`INSERT INTO reality_evidence (id,capability_id,dimension,evidence_type,reference,summary,observed_at,source_revision,environment,confidence,freshness_ttl_seconds,verified_by,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, capabilityId, dimension, evidenceType, ref, text(summary, 'summary', 4000), observed, revision, env, conf, ttl, text(verifiedBy, 'verifiedBy', 160), now());
    this.db.prepare('UPDATE reality_capabilities SET updated_at = ? WHERE id = ?').run(now(), capabilityId);
    return this.get(capabilityId);
  }
  reportIncident(id, { state, reason } = {}) {
    this.#rowFor(id);
    if (!['degraded','regressed'].includes(state)) throw new Error('incident state must be degraded or regressed');
    const why = text(reason, 'reason', 2000, true); const at = now();
    this.db.prepare('UPDATE reality_capabilities SET incident_state=?, incident_reason=?, incident_at=?, updated_at=? WHERE id=?').run(state, why, at, at, id);
    return this.get(id);
  }
  clearIncident(id) { this.#rowFor(id); this.db.prepare('UPDATE reality_capabilities SET incident_state=NULL, incident_reason=NULL, incident_at=NULL, updated_at=? WHERE id=?').run(now(), id); return this.get(id); }
  proof(id) { const capability = this.get(id); if (!capability) return null; return { generatedAt: now(), capability, claim: capability.claimedState, verifiedState: capability.verifiedState, proof: capability.evidence, requirementBlockers: capability.blockingRequirements, freshness: capability.freshness }; }
  readiness({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const capabilities = this.list({ projectId });
    const byState = {}; for (const c of capabilities) byState[c.state] = (byState[c.state] ?? 0) + 1;
    const reasons = [];
    if (!capabilities.length) reasons.push('no capabilities registered');
    const unverified = capabilities.filter((c) => c.state !== 'operationally_verified');
    if (unverified.length) reasons.push(`${unverified.length} capability/capabilities below operationally_verified`);
    const stale = capabilities.reduce((n, c) => n + c.freshness.stale, 0);
    if (stale) reasons.push(`${stale} stale evidence item(s); fresh evidence is required for claims`);
    const incidents = capabilities.filter((c) => c.incident);
    if (incidents.length) reasons.push(`${incidents.length} active degraded/regressed incident(s)`);
    return {
      projectId, ready: capabilities.length > 0 && unverified.length === 0 && stale === 0 && incidents.length === 0,
      reasons, metrics: { capabilities: capabilities.length, byState, staleEvidence: stale, activeIncidents: incidents.length, requirementBlocked: capabilities.filter((c) => c.requirementBlocked).length },
      gaps: unverified.map((c) => ({ id: c.id, name: c.name, state: c.state, missingDimensions: c.missingDimensions, nextStep: c.nextStep, requirementBlocked: c.requirementBlocked })),
      policy: 'Readiness is boolean over fresh evidence, live incidents and linked requirement status; no arbitrary score is computed.',
    };
  }
}

export const REALITY_DIMENSIONS = DIMENSIONS;
export const REALITY_EVIDENCE_TYPES = EVIDENCE_TYPES;
export const REALITY_STATES = STATES;
