// V5 Engineering Reality Engine — capability evidence matrix with explicit
// freshness and requirement blockers. State is derived, never manually scored.
import { createHash, randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const DIMENSIONS = ['requirements','implementation','integration','runtime','user_journey','business_outcome','operational_readiness'];
const EVIDENCE_TYPES = ['source_reference','commit','git_diff','test_execution','browser_screenshot','browser_trace','synthetic_workflow','api_verification','build_output','review_record','deployment_identifier','runtime_health','business_metric'];
const STATES = ['proposed','specified','implemented','connected','test_passing','runtime_verified','journey_verified','business_verified','operationally_verified','degraded','regressed'];
const NORMAL_STATES = STATES.filter((s) => !['degraded','regressed'].includes(s));
const RANK = Object.fromEntries(NORMAL_STATES.map((s, i) => [s, i]));
// Manual local-run receipts. The caller supplies every fact; this service never
// executes the command, opens a browser, reads the filesystem or makes a request.
const RECEIPT_KINDS = {
  command: { dimension: 'implementation', evidenceType: 'build_output', evidenceTypes: ['build_output', 'api_verification', 'runtime_health'] },
  test: { dimension: 'implementation', evidenceType: 'test_execution', evidenceTypes: ['test_execution'] },
  browser_run: { dimension: 'runtime', evidenceType: 'browser_trace', evidenceTypes: ['browser_trace', 'browser_screenshot', 'synthetic_workflow'] },
};
const RECEIPT_FIELDS = new Set(['kind','command','exitCode','outputDigest','outputExcerpt','observedAt','sourceRevision','environment','freshnessTtlSeconds','confidence','dimension','evidenceType','provenance','incident']);
const PROVENANCE_FIELDS = new Set(['source','recordedBy','note']);
const INCIDENT_FIELDS = new Set(['state','reason']);
const RECEIPT_DDL = `
  CREATE TABLE IF NOT EXISTS reality_receipts (
    id TEXT PRIMARY KEY,
    capability_id TEXT NOT NULL REFERENCES reality_capabilities(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('command','test','browser_run')),
    status TEXT NOT NULL CHECK (status IN ('passed','failed')),
    command TEXT NOT NULL,
    exit_code INTEGER NOT NULL CHECK (exit_code >= 0 AND exit_code <= 255),
    output_digest TEXT NOT NULL,
    output_excerpt TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    source_revision TEXT,
    environment TEXT,
    provenance_json TEXT NOT NULL,
    freshness_ttl_seconds INTEGER NOT NULL CHECK (freshness_ttl_seconds > 0 AND freshness_ttl_seconds <= 31536000),
    confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    dimension TEXT NOT NULL,
    evidence_type TEXT NOT NULL,
    evidence_id TEXT REFERENCES reality_evidence(id) ON DELETE SET NULL,
    incident_state TEXT CHECK (incident_state IN ('degraded','regressed')),
    incident_reason TEXT,
    incident_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reality_receipts_capability ON reality_receipts(capability_id, observed_at);`;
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
const plainObject = (value, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value;
};
const rejectUnknown = (value, allowed, name) => {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error(`unknown ${name} field: ${key}`);
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export class RealityService {
  #receiptsReady = false;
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
  #ensureReceiptSchema() {
    if (this.#receiptsReady) return;
    this.db.exec(RECEIPT_DDL);
    this.#receiptsReady = true;
  }
  #normalizeReceipt(capability, input) {
    const body = plainObject(input, 'receipt');
    rejectUnknown(body, RECEIPT_FIELDS, 'receipt');
    const kind = body.kind;
    if (typeof kind !== 'string' || !Object.hasOwn(RECEIPT_KINDS, kind)) throw new Error('kind must be command, test or browser_run');
    const spec = RECEIPT_KINDS[kind];
    const command = text(body.command, 'command', 2000, true);
    if (!Number.isInteger(body.exitCode) || body.exitCode < 0 || body.exitCode > 255) throw new Error('exitCode must be an integer between 0 and 255');
    const digestMatch = typeof body.outputDigest === 'string' ? /^(?:sha256:)?([0-9a-f]{64})$/i.exec(body.outputDigest.trim()) : null;
    if (!digestMatch) throw new Error('outputDigest must be a SHA-256 hex digest');
    const outputDigest = `sha256:${digestMatch[1].toLowerCase()}`;
    const outputExcerpt = text(body.outputExcerpt, 'outputExcerpt', 4000, true);
    const observedAt = iso(body.observedAt, 'observedAt');
    if (Date.parse(observedAt) > Date.now() + 5 * 60 * 1000) throw new Error('observedAt cannot be in the future');
    const ttl = body.freshnessTtlSeconds === undefined ? 604800 : Number(body.freshnessTtlSeconds);
    if (!Number.isInteger(ttl) || ttl <= 0 || ttl > 31536000) throw new Error('freshnessTtlSeconds must be an integer between 1 and 31536000');
    const confidence = body.confidence === undefined ? 0.8 : Number(body.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error('confidence must be between 0 and 1');
    const dimension = body.dimension === undefined ? spec.dimension : body.dimension;
    if (!DIMENSIONS.includes(dimension)) throw new Error('invalid evidence dimension');
    const evidenceType = body.evidenceType === undefined ? spec.evidenceType : body.evidenceType;
    if (!spec.evidenceTypes.includes(evidenceType)) throw new Error(`evidenceType is not valid for a ${kind} receipt`);
    const sourceRevision = body.sourceRevision === undefined ? capability.current_revision : text(body.sourceRevision, 'sourceRevision', 200);
    const environment = body.environment === undefined ? capability.environment : text(body.environment, 'environment', 160);
    const provenanceInput = plainObject(body.provenance, 'provenance');
    rejectUnknown(provenanceInput, PROVENANCE_FIELDS, 'provenance');
    const provenance = {
      source: text(provenanceInput.source, 'provenance.source', 160, true),
      recordedBy: text(provenanceInput.recordedBy, 'provenance.recordedBy', 160, true),
      note: text(provenanceInput.note ?? null, 'provenance.note', 1000),
    };
    const status = body.exitCode === 0 ? 'passed' : 'failed';
    let incident = null;
    if (body.incident !== undefined && body.incident !== null) {
      if (status !== 'failed') throw new Error('incident can only be linked to a failed receipt');
      const incidentInput = plainObject(body.incident, 'incident');
      rejectUnknown(incidentInput, INCIDENT_FIELDS, 'incident');
      if (!['degraded','regressed'].includes(incidentInput.state)) throw new Error('incident state must be degraded or regressed');
      incident = { state: incidentInput.state, reason: text(incidentInput.reason, 'incident.reason', 2000, true) };
    }
    return { kind, status, command, exitCode: body.exitCode, outputDigest, outputExcerpt, observedAt, sourceRevision, environment, freshnessTtlSeconds: ttl, confidence, dimension, evidenceType, provenance, incident };
  }
  #receiptId(capabilityId, receipt) {
    return `rr_${sha256(['shall-reality-receipt-v1', capabilityId, receipt.kind, receipt.command, String(receipt.exitCode), receipt.outputDigest, receipt.observedAt].join('\u0000')).slice(0, 20)}`;
  }
  #receiptPayloadMatches(row, receipt) {
    return row.kind === receipt.kind && row.status === receipt.status && row.command === receipt.command && row.exit_code === receipt.exitCode
      && row.output_digest === receipt.outputDigest && row.output_excerpt === receipt.outputExcerpt && row.observed_at === receipt.observedAt
      && (row.source_revision ?? null) === (receipt.sourceRevision ?? null) && (row.environment ?? null) === (receipt.environment ?? null)
      && row.provenance_json === JSON.stringify(receipt.provenance) && row.freshness_ttl_seconds === receipt.freshnessTtlSeconds
      && row.confidence === receipt.confidence && row.dimension === receipt.dimension && row.evidence_type === receipt.evidenceType
      && (row.incident_state ?? null) === (receipt.incident?.state ?? null) && (row.incident_reason ?? null) === (receipt.incident?.reason ?? null);
  }
  #receiptView(row, capability) {
    const observedMs = Date.parse(row.observed_at);
    const expiresMs = observedMs + row.freshness_ttl_seconds * 1000;
    const ttlExpired = !Number.isFinite(expiresMs) || Date.now() > expiresMs;
    const revisionMismatch = Boolean(capability.current_revision && row.source_revision !== capability.current_revision);
    const environmentMismatch = Boolean(capability.environment && row.environment && row.environment !== capability.environment);
    const stale = ttlExpired || revisionMismatch || environmentMismatch;
    const staleReasons = [];
    if (ttlExpired) staleReasons.push('ttl_expired');
    if (revisionMismatch) staleReasons.push('source_revision_changed');
    if (environmentMismatch) staleReasons.push('environment_changed');
    return {
      id: row.id, capabilityId: row.capability_id, kind: row.kind, status: row.status, command: row.command, exitCode: row.exit_code,
      outputDigest: row.output_digest, outputExcerpt: row.output_excerpt, observedAt: row.observed_at, sourceRevision: row.source_revision ?? null,
      environment: row.environment ?? null, provenance: parse(row.provenance_json, null), dimension: row.dimension, evidenceType: row.evidence_type,
      evidenceId: row.evidence_id ?? null, countsAsEvidence: row.status === 'passed', confidence: row.confidence,
      freshnessTtlSeconds: row.freshness_ttl_seconds, expiresAt: Number.isFinite(expiresMs) ? new Date(expiresMs).toISOString() : null,
      stale, staleReasons,
      incident: row.incident_state ? { state: row.incident_state, reason: row.incident_reason ?? null, at: row.incident_at ?? null } : null,
      createdAt: row.created_at,
    };
  }
  ingestReceipt(capabilityId, input = {}) {
    const capability = this.#rowFor(capabilityId);
    const receipt = this.#normalizeReceipt(capability, input);
    const id = this.#receiptId(capabilityId, receipt);
    this.#ensureReceiptSchema();
    const existing = this.db.prepare('SELECT * FROM reality_receipts WHERE id = ?').get(id);
    if (existing) {
      if (!this.#receiptPayloadMatches(existing, receipt)) throw new Error('receipt already recorded with different values');
      return { receipt: this.#receiptView(existing, capability), deduped: true, capability: this.get(capabilityId) };
    }
    const at = now();
    const evidenceId = receipt.status === 'passed' ? `re_${randomUUID().slice(0, 12)}` : null;
    this.db.exec('SAVEPOINT reality_receipt_ingest');
    try {
      if (receipt.status === 'passed') {
        const summary = `Local ${receipt.kind} receipt ${id}: command exited 0; output ${receipt.outputDigest}; recorded by ${receipt.provenance.source} (${receipt.provenance.recordedBy}).`;
        this.db.prepare(`INSERT INTO reality_evidence (id,capability_id,dimension,evidence_type,reference,summary,observed_at,source_revision,environment,confidence,freshness_ttl_seconds,verified_by,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(evidenceId, capabilityId, receipt.dimension, receipt.evidenceType, `receipt://${id}`, summary,
          receipt.observedAt, receipt.sourceRevision, receipt.environment, receipt.confidence, receipt.freshnessTtlSeconds, receipt.provenance.recordedBy, at);
      }
      this.db.prepare(`INSERT INTO reality_receipts (id,capability_id,kind,status,command,exit_code,output_digest,output_excerpt,observed_at,source_revision,environment,provenance_json,freshness_ttl_seconds,confidence,dimension,evidence_type,evidence_id,incident_state,incident_reason,incident_at,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, capabilityId, receipt.kind, receipt.status, receipt.command, receipt.exitCode,
        receipt.outputDigest, receipt.outputExcerpt, receipt.observedAt, receipt.sourceRevision, receipt.environment, JSON.stringify(receipt.provenance),
        receipt.freshnessTtlSeconds, receipt.confidence, receipt.dimension, receipt.evidenceType, evidenceId,
        receipt.incident?.state ?? null, receipt.incident?.reason ?? null, receipt.incident ? at : null, at);
      if (receipt.status === 'passed') {
        this.db.prepare('UPDATE reality_capabilities SET updated_at = ? WHERE id = ?').run(at, capabilityId);
      } else if (receipt.incident) {
        this.db.prepare('UPDATE reality_capabilities SET incident_state=?, incident_reason=?, incident_at=?, updated_at=? WHERE id=?')
          .run(receipt.incident.state, `${receipt.incident.reason} [receipt ${id}]`, at, at, capabilityId);
      }
      this.db.exec('RELEASE reality_receipt_ingest');
    } catch (error) {
      try { this.db.exec('ROLLBACK TO reality_receipt_ingest'); this.db.exec('RELEASE reality_receipt_ingest'); } catch { /* savepoint already released */ }
      const raced = this.db.prepare('SELECT * FROM reality_receipts WHERE id = ?').get(id);
      if (raced) {
        if (!this.#receiptPayloadMatches(raced, receipt)) throw new Error('receipt already recorded with different values');
        return { receipt: this.#receiptView(raced, this.#rowFor(capabilityId)), deduped: true, capability: this.get(capabilityId) };
      }
      throw error;
    }
    const stored = this.db.prepare('SELECT * FROM reality_receipts WHERE id = ?').get(id);
    return { receipt: this.#receiptView(stored, this.#rowFor(capabilityId)), deduped: false, capability: this.get(capabilityId) };
  }
  getReceipt(id) {
    if (typeof id !== 'string' || !id) return null;
    this.#ensureReceiptSchema();
    const row = this.db.prepare('SELECT * FROM reality_receipts WHERE id = ?').get(id);
    if (!row) return null;
    const capability = this.#row(row.capability_id);
    return capability ? this.#receiptView(row, capability) : null;
  }
  listReceipts(capabilityId, { status = null, incidentLinked = false } = {}) {
    const capability = this.#rowFor(capabilityId);
    if (status !== null && !['passed','failed'].includes(status)) throw new Error('status must be passed or failed');
    if (typeof incidentLinked !== 'boolean') throw new Error('incidentLinked must be a boolean');
    this.#ensureReceiptSchema();
    let sql = 'SELECT * FROM reality_receipts WHERE capability_id = ?'; const args = [capabilityId];
    if (status) { sql += ' AND status = ?'; args.push(status); }
    if (incidentLinked) sql += ' AND incident_state IS NOT NULL';
    sql += ' ORDER BY observed_at DESC, rowid DESC LIMIT 1000';
    return this.db.prepare(sql).all(...args).map((row) => this.#receiptView(row, capability));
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
export const REALITY_RECEIPT_KINDS = Object.keys(RECEIPT_KINDS);
