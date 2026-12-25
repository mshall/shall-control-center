// V5 Multi-Device Compute Network — authorized worker nodes and expiring work
// leases under one host coordinator. Remote-control devices are separate.
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const now = () => new Date().toISOString();
export const COMPUTE_HEALTH = ['online','degraded','offline','unknown'];
export const COMPUTE_STATUSES = ['enrolled','paused','revoked'];
export const LEASE_RECEIPT_OUTCOMES = ['succeeded','failed','cancelled'];
const LEASE_CLAIM_ACTION = 'compute.lease_claim';
const LEASE_RECEIPT_ACTION = 'compute.lease_receipt';
const RECEIPT_LIMITS = Object.freeze({ summaryMaxChars: 4000, evidenceMaxItems: 50, evidenceMaxChars: 1000, artifactRefsMaxItems: 100, artifactRefMaxChars: 1000 });
const HEARTBEAT_STALE_MS = 5 * 60 * 1000;
export const COMPUTE_HEARTBEAT_STALE_MS = HEARTBEAT_STALE_MS;
const HEARTBEAT_FUTURE_SKEW_MS = 60 * 1000; // future-dated heartbeats beyond skew fail closed
export const DEFAULT_WORKER_TOKEN_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_WORKER_TOKEN_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const WORKER_TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
const issueToken = () => `wt_${randomBytes(24).toString('hex')}`;
const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const list = (value, name, max = 200) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || !v.trim() || v.length > 500)) throw new Error(`${name} must be an array of non-empty strings`);
  return [...new Set(value.map((v) => v.trim()))];
};
const nonNeg = (v, name) => { if (v == null) return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`); return n; };
const posInt = (v, name, def, max = 128) => { if (v == null) return def; const n = Number(v); if (!Number.isInteger(n) || n <= 0 || n > max) throw new Error(`${name} must be an integer between 1 and ${max}`); return n; };
const receiptList = (value, name, maxItems, maxChars = 1000) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`${name} must be an array of at most ${maxItems} non-empty strings`);
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim() || item.length > maxChars) throw new Error(`${name} must be an array of non-empty strings of at most ${maxChars} characters`);
    out.push(item.trim());
  }
  return [...new Set(out)];
};
const optionalTimestamp = (value, name) => {
  if (value == null) return null;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be an ISO-8601 timestamp`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO-8601 timestamp`);
  return new Date(ms).toISOString();
};
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
};
const inTransaction = (db, fn) => {
  if (typeof db.isTransaction === 'boolean' && db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
};

export class ComputeNetworkService {
  constructor(db, { workerTokenMaxAgeMs = DEFAULT_WORKER_TOKEN_MAX_AGE_MS, heartbeatStaleMs = HEARTBEAT_STALE_MS, now: clock = null } = {}) {
    if (!Number.isInteger(workerTokenMaxAgeMs) || workerTokenMaxAgeMs <= 0 || workerTokenMaxAgeMs > MAX_WORKER_TOKEN_MAX_AGE_MS) throw new Error('workerTokenMaxAgeMs must be a positive integer no larger than one year');
    if (typeof heartbeatStaleMs !== 'number' || !Number.isFinite(heartbeatStaleMs) || heartbeatStaleMs <= 0) throw new Error('heartbeatStaleMs must be a positive finite number');
    if (clock !== null && typeof clock !== 'function') throw new Error('now must be a function returning epoch milliseconds');
    this.db = db; this.workerTokenMaxAgeMs = workerTokenMaxAgeMs; this.heartbeatStaleMs = heartbeatStaleMs;
    this._clock = typeof clock === 'function' ? clock : () => Date.now();
  }
  // Injectable epoch-ms clock. Writes use the same clock as the view projection
  // so freshness is deterministic in tests and unchanged in production.
  #nowMs() {
    const value = this._clock();
    const ms = typeof value === 'number' ? value : value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms)) throw new Error('compute network clock returned an invalid time');
    return ms;
  }
  #nowIso() { return new Date(this.#nowMs()).toISOString(); }
  // Deterministic stale-heartbeat projection. NEVER writes: DB network_health
  // and last_heartbeat_at stay exactly as last stored by owner/worker. A raw
  // `online` with a missing, malformed, future-dated or too-old heartbeat is
  // projected as `offline` (never false online); an explicit owner/worker-set
  // offline/degraded/unknown is preserved. status (enrolled/paused/revoked) is
  // untouched by this projection.
  #projectHeartbeat(r, nowMs) {
    const rawHeartbeat = typeof r.last_heartbeat_at === 'string' ? r.last_heartbeat_at.trim() : '';
    let heartbeatStatus = 'missing';
    let heartbeatAgeMs = null;
    if (rawHeartbeat) {
      const ts = Date.parse(rawHeartbeat);
      if (!Number.isFinite(ts)) heartbeatStatus = 'invalid';
      else if (ts > nowMs + HEARTBEAT_FUTURE_SKEW_MS) heartbeatStatus = 'invalid';
      else {
        heartbeatAgeMs = Math.max(0, nowMs - ts);
        heartbeatStatus = heartbeatAgeMs > this.heartbeatStaleMs ? 'stale' : 'fresh';
      }
    }
    const heartbeatStale = heartbeatStatus !== 'fresh';
    const reportedNetworkHealth = r.network_health;
    const networkHealth = reportedNetworkHealth === 'online' && heartbeatStale ? 'offline' : reportedNetworkHealth;
    return { networkHealth, reportedNetworkHealth, heartbeatStale, heartbeatAgeMs, heartbeatStatus };
  }
  #nodeRow(id) { return this.db.prepare('SELECT * FROM compute_nodes WHERE id = ?').get(id) ?? null; }
  #nodeView(r) {
    if (!r) return null;
    const hb = this.#projectHeartbeat(r, this.#nowMs());
    return { id: r.id, ownerUserId: r.owner_user_id, name: r.name, os: r.os, arch: r.arch, cpuCores: r.cpu_cores ?? null, memoryGb: r.memory_gb ?? null, gpu: r.gpu ?? null, localRuntimes: JSON.parse(r.local_runtimes_json || '[]'), installedModels: JSON.parse(r.installed_models_json || '[]'), supportedTools: JSON.parse(r.supported_tools_json || '[]'), availableStorageGb: r.available_storage_gb ?? null, networkHealth: hb.networkHealth, reportedNetworkHealth: hb.reportedNetworkHealth, heartbeatStale: hb.heartbeatStale, heartbeatAgeMs: hb.heartbeatAgeMs, heartbeatStatus: hb.heartbeatStatus, supportedClassifications: JSON.parse(r.supported_classifications_json || '[]'), executionPermissions: JSON.parse(r.execution_permissions_json || '{}'), availabilitySchedule: r.availability_schedule ?? null, maxConcurrentLeases: r.max_concurrent_leases, status: r.status, workerAuthConfigured: typeof r.worker_token_hash === 'string' && WORKER_TOKEN_HASH_RE.test(r.worker_token_hash), workerTokenIssuedAt: r.worker_token_issued_at ?? null, workerTokenExpiresAt: typeof r.worker_token_hash === 'string' && WORKER_TOKEN_HASH_RE.test(r.worker_token_hash) && Number.isFinite(Date.parse(r.worker_token_issued_at ?? '')) ? new Date(Date.parse(r.worker_token_issued_at) + this.workerTokenMaxAgeMs).toISOString() : null, workerTokenMaxAgeMs: this.workerTokenMaxAgeMs, lastHeartbeatAt: r.last_heartbeat_at, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  #heartbeatStaleFor(node) {
    return this.#projectHeartbeat(node, this.#nowMs()).heartbeatStale;
  }
  registerNode({ ownerUserId, name, os, arch, cpuCores = null, memoryGb = null, gpu = null, localRuntimes = [], installedModels = [], supportedTools = [], availableStorageGb = null, supportedClassifications = ['project_internal'], executionPermissions = {}, availabilitySchedule = null, maxConcurrentLeases = 1 } = {}) {
    if (!ownerUserId || !this.db.prepare('SELECT id FROM users WHERE id = ?').get(ownerUserId)) throw new Error('owner user not found');
    if (executionPermissions == null || typeof executionPermissions !== 'object' || Array.isArray(executionPermissions)) throw new Error('executionPermissions must be an object');
    const id = `cn_${randomUUID().slice(0, 12)}`; const at = this.#nowIso(); const workerToken = issueToken();
    try {
      this.db.prepare('INSERT INTO compute_nodes (id,owner_user_id,name,os,arch,cpu_cores,memory_gb,gpu,local_runtimes_json,installed_models_json,supported_tools_json,available_storage_gb,network_health,supported_classifications_json,execution_permissions_json,availability_schedule,max_concurrent_leases,status,worker_token_hash,worker_token_issued_at,last_heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, ownerUserId, text(name, 'name', 160, true), text(os, 'os', 80, true), text(arch, 'arch', 80, true), posInt(cpuCores, 'cpuCores', null), nonNeg(memoryGb, 'memoryGb'), text(gpu, 'gpu', 300), JSON.stringify(list(localRuntimes, 'localRuntimes')), JSON.stringify(list(installedModels, 'installedModels')), JSON.stringify(list(supportedTools, 'supportedTools')), nonNeg(availableStorageGb, 'availableStorageGb'), 'unknown', JSON.stringify(list(supportedClassifications, 'supportedClassifications')), JSON.stringify(executionPermissions), text(availabilitySchedule, 'availabilitySchedule', 1000), posInt(maxConcurrentLeases, 'maxConcurrentLeases', 1, 32), 'enrolled', hashToken(workerToken), at, at, at, at);
    } catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('compute node name already exists for this owner'); throw error; }
    return { ...this.getNode(id), workerToken };
  }
  getNode(id) { return this.#nodeView(this.#nodeRow(id)); }
  verifyNodeToken(id, token) {
    const row = this.#nodeRow(id); if (!row) return false;
    // Fail closed: a legacy pre-0046 row with no hash, a cleared hash, or a
    // malformed stored hash is never authorized; owner rotation is required.
    if (typeof row.worker_token_hash !== 'string' || !WORKER_TOKEN_HASH_RE.test(row.worker_token_hash)) return false;
    if (typeof token !== 'string' || !token) return false;
    const actual = Buffer.from(hashToken(token), 'hex'); const expected = Buffer.from(row.worker_token_hash, 'hex');
    if (!(actual.length === expected.length && timingSafeEqual(actual, expected))) return false;
    // Every token carries a parseable, non-future issue time and expires after
    // the bounded max age. Missing issue time (legacy null metadata) refuses.
    const maxAge = this.workerTokenMaxAgeMs;
    if (!Number.isInteger(maxAge) || maxAge <= 0) return false;
    const issued = Date.parse(row.worker_token_issued_at ?? ''); const at = this.#nowMs();
    if (!Number.isFinite(issued) || issued > at || at - issued >= maxAge) return false;
    return true;
  }
  rotateNodeToken(id) {
    const row = this.#nodeRow(id); if (!row) throw new Error('compute node not found');
    const workerToken = issueToken(); const at = this.#nowIso();
    this.db.prepare('UPDATE compute_nodes SET worker_token_hash=?, worker_token_issued_at=?, updated_at=? WHERE id=?').run(hashToken(workerToken), at, at, id);
    return { ...this.getNode(id), workerToken };
  }
  listNodes({ ownerUserId = null } = {}) {
    let sql = 'SELECT * FROM compute_nodes WHERE 1=1'; const args = [];
    if (ownerUserId) { sql += ' AND owner_user_id = ?'; args.push(ownerUserId); }
    sql += ' ORDER BY created_at DESC LIMIT 200';
    return this.db.prepare(sql).all(...args).map((r) => this.#nodeView(r));
  }
  heartbeatNode(id, { networkHealth = 'online', availableStorageGb = undefined, installedModels = undefined } = {}) {
    const row = this.#nodeRow(id); if (!row) throw new Error('compute node not found');
    if (row.status === 'revoked') throw new Error('revoked compute node cannot send heartbeats');
    if (!COMPUTE_HEALTH.includes(networkHealth)) throw new Error('invalid network health');
    const at = this.#nowIso(); const sets = ['network_health = ?', 'last_heartbeat_at = ?', 'updated_at = ?']; const args = [networkHealth, at, at];
    if (availableStorageGb !== undefined) { sets.push('available_storage_gb = ?'); args.push(nonNeg(availableStorageGb, 'availableStorageGb')); }
    if (installedModels !== undefined) { sets.push('installed_models_json = ?'); args.push(JSON.stringify(list(installedModels, 'installedModels'))); }
    args.push(id); this.db.prepare(`UPDATE compute_nodes SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.getNode(id);
  }
  setNodeStatus(id, { status } = {}) {
    if (!this.#nodeRow(id)) throw new Error('compute node not found');
    if (!COMPUTE_STATUSES.includes(status)) throw new Error('invalid compute node status');
    const at = this.#nowIso();
    this.db.prepare('UPDATE compute_nodes SET status=?, updated_at=? WHERE id=?').run(status, at, id);
    if (status !== 'enrolled') this.db.prepare("UPDATE compute_leases SET status='expired', updated_at=? WHERE node_id=? AND status='active'").run(at, id);
    return this.getNode(id);
  }
  #leaseRow(id) { return this.db.prepare('SELECT * FROM compute_leases WHERE id = ?').get(id) ?? null; }
  getLease(id) { return this.#leaseView(this.#leaseRow(id)); }
  #leaseView(r) {
    if (!r) return null;
    return { id: r.id, nodeId: r.node_id, projectId: r.project_id, workerId: r.worker_id, taskRef: r.task_ref, classification: r.classification, status: r.status, leaseExpiresAt: r.lease_expires_at, lastHeartbeatAt: r.last_heartbeat_at, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  #expireLeases() {
    const at = this.#nowIso();
    return Number(this.db.prepare("UPDATE compute_leases SET status='expired', updated_at=? WHERE status='active' AND lease_expires_at <= ?").run(at, at).changes ?? 0);
  }
  acquireLease(nodeId, { projectId, workerId, taskRef, classification = 'project_internal', ttlSeconds = 900 } = {}) {
    const node = this.#nodeRow(nodeId); if (!node) throw new Error('compute node not found');
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (node.status !== 'enrolled') throw new Error(`compute node is ${node.status}; it cannot acquire work`);
    if (node.network_health === 'offline') throw new Error('compute node is offline');
    if (this.#heartbeatStaleFor(node)) throw new Error('compute node heartbeat is stale; send heartbeat before acquiring work');
    const supported = JSON.parse(node.supported_classifications_json || '[]');
    if (!supported.includes(classification)) throw new Error('requested data classification is not supported by this compute node');
    const ttl = posInt(ttlSeconds, 'ttlSeconds', 900, 86400); this.#expireLeases();
    const active = this.db.prepare("SELECT COUNT(*) c FROM compute_leases WHERE node_id = ? AND status = 'active'").get(nodeId).c;
    if (active >= node.max_concurrent_leases) throw new Error('compute node is at its active lease capacity');
    const id = `cl_${randomUUID().slice(0, 12)}`; const at = this.#nowIso();
    this.db.prepare('INSERT INTO compute_leases (id,node_id,project_id,worker_id,task_ref,classification,status,lease_expires_at,last_heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,\'active\',?,?,?,?)')
      .run(id, nodeId, projectId, text(workerId, 'workerId', 160, true), text(taskRef, 'taskRef', 240, true), text(classification, 'classification', 80, true), new Date(this.#nowMs() + ttl * 1000).toISOString(), at, at, at);
    return this.#leaseView(this.#leaseRow(id));
  }
  renewLease(leaseId, { ttlSeconds = 900, workerId = null } = {}) {
    const row = this.#leaseRow(leaseId); if (!row) throw new Error('compute lease not found');
    if (row.status !== 'active') throw new Error(`lease is ${row.status}`);
    if (Date.parse(row.lease_expires_at) <= this.#nowMs()) { this.#expireLeases(); throw new Error('lease expired; acquire new work instead of renewing'); }
    if (workerId && row.worker_id !== workerId) throw new Error('worker does not hold this lease');
    const ttl = posInt(ttlSeconds, 'ttlSeconds', 900, 86400); const at = this.#nowIso();
    this.db.prepare('UPDATE compute_leases SET lease_expires_at=?, last_heartbeat_at=?, updated_at=? WHERE id=?').run(new Date(this.#nowMs() + ttl * 1000).toISOString(), at, at, leaseId);
    return this.#leaseView(this.#leaseRow(leaseId));
  }
  releaseLease(leaseId, { status = 'released', workerId = null } = {}) {
    const row = this.#leaseRow(leaseId); if (!row) throw new Error('compute lease not found');
    if (row.status !== 'active') throw new Error(`lease is ${row.status}; only active leases can be released`);
    if (!['released','completed'].includes(status)) throw new Error('release status must be released or completed');
    if (workerId && row.worker_id !== workerId) throw new Error('worker does not hold this lease');
    this.db.prepare('UPDATE compute_leases SET status=?, updated_at=? WHERE id=?').run(status, this.#nowIso(), leaseId);
    return this.#leaseView(this.#leaseRow(leaseId));
  }
  // Lease claim + worker-reported execution receipt contract. The coordinator
  // never sends or runs commands: a claim records that the bound worker started
  // work, and a receipt records that the worker reports it finished. Both are
  // immutable, idempotent rows in the existing audit_events table (no migration).
  #claimId(leaseId) { return `cnclaim_${leaseId}`; }
  #receiptId(leaseId) { return `cnreceipt_${leaseId}`; }
  #auditRow(id) { return this.db.prepare('SELECT * FROM audit_events WHERE id = ?').get(id) ?? null; }
  #claimViewFromRow(row) { return row && row.action === LEASE_CLAIM_ACTION ? JSON.parse(row.payload_json) : null; }
  #receiptViewFromRow(row) { return row && row.action === LEASE_RECEIPT_ACTION ? JSON.parse(row.payload_json) : null; }
  #requireNewWorkerAuth(node, workerToken) {
    // New claim/receipt operations never fall back to the legacy "no hash means
    // open" rule: a node without a configured worker token hash must rotate one.
    if (!node.worker_token_hash) throw new Error('compute worker token auth is required for lease claims and receipts');
    if (!this.verifyNodeToken(node.id, workerToken)) throw new Error('compute worker token is missing or invalid');
  }
  #normalizeReceipt({ outcome, summary, evidence, artifactRefs, startedAt, finishedAt } = {}) {
    if (!LEASE_RECEIPT_OUTCOMES.includes(outcome)) throw new Error(`outcome must be one of ${LEASE_RECEIPT_OUTCOMES.join(', ')}`);
    const normalizedSummary = text(summary, 'summary', RECEIPT_LIMITS.summaryMaxChars, true);
    const normalizedEvidence = receiptList(evidence, 'evidence', RECEIPT_LIMITS.evidenceMaxItems, RECEIPT_LIMITS.evidenceMaxChars);
    const normalizedArtifacts = receiptList(artifactRefs, 'artifactRefs', RECEIPT_LIMITS.artifactRefsMaxItems, RECEIPT_LIMITS.artifactRefMaxChars);
    const started = optionalTimestamp(startedAt, 'startedAt'); const finished = optionalTimestamp(finishedAt, 'finishedAt');
    if (started && finished && Date.parse(finished) < Date.parse(started)) throw new Error('finishedAt must not be before startedAt');
    const normalized = { outcome, summary: normalizedSummary, evidence: normalizedEvidence, artifactRefs: normalizedArtifacts, startedAt: started, finishedAt: finished };
    const fingerprint = createHash('sha256').update(canonicalJson(normalized)).digest('hex');
    return { ...normalized, fingerprint };
  }
  claimLease(leaseId, { workerId, workerToken } = {}) {
    const row = this.#leaseRow(leaseId); if (!row) throw new Error('compute lease not found');
    const node = this.#nodeRow(row.node_id); if (!node) throw new Error('compute node not found');
    this.#requireNewWorkerAuth(node, workerToken);
    const worker = text(workerId, 'workerId', 160, true);
    if (row.worker_id !== worker) throw new Error('worker does not hold this lease');
    const claimId = this.#claimId(leaseId); const existing = this.#auditRow(claimId);
    if (existing) return this.#claimViewFromRow(existing);
    if (row.status !== 'active') throw new Error(`lease is ${row.status}; only active leases can be claimed`);
    if (Date.parse(row.lease_expires_at) <= this.#nowMs()) { this.#expireLeases(); throw new Error('lease expired; acquire new work instead of claiming'); }
    if (node.status !== 'enrolled') throw new Error(`compute node is ${node.status}; it cannot claim work`);
    if (this.#heartbeatStaleFor(node)) throw new Error('compute node heartbeat is stale; send heartbeat before claiming work');
    const at = this.#nowIso();
    const payload = { id: claimId, leaseId: row.id, nodeId: row.node_id, projectId: row.project_id, workerId: row.worker_id, taskRef: row.task_ref, classification: row.classification, leaseExpiresAt: row.lease_expires_at, claimedAt: at,
      execution: { mode: 'worker_reported_only', coordinatorExecutes: false, workerExecutesLocally: true, outcomes: [...LEASE_RECEIPT_OUTCOMES], limits: RECEIPT_LIMITS } };
    return inTransaction(this.db, () => {
      const raced = this.#auditRow(claimId); if (raced) return this.#claimViewFromRow(raced);
      this.db.prepare('INSERT INTO audit_events (id,ts,user_id,project_id,action,payload_json) VALUES (?,?,?,?,?,?)').run(claimId, at, node.owner_user_id ?? null, row.project_id, LEASE_CLAIM_ACTION, JSON.stringify(payload));
      return this.#claimViewFromRow(this.#auditRow(claimId));
    });
  }
  getLeaseClaim(leaseId) { return this.#claimViewFromRow(this.#auditRow(this.#claimId(leaseId))); }
  getLeaseReceipt(leaseId) { return this.#receiptViewFromRow(this.#auditRow(this.#receiptId(leaseId))); }
  submitLeaseReceipt(leaseId, { workerId, workerToken, outcome, summary, evidence, artifactRefs, startedAt, finishedAt } = {}) {
    const row = this.#leaseRow(leaseId); if (!row) throw new Error('compute lease not found');
    const node = this.#nodeRow(row.node_id); if (!node) throw new Error('compute node not found');
    this.#requireNewWorkerAuth(node, workerToken);
    const worker = text(workerId, 'workerId', 160, true);
    if (row.worker_id !== worker) throw new Error('worker does not hold this lease');
    const normalized = this.#normalizeReceipt({ outcome, summary, evidence, artifactRefs, startedAt, finishedAt });
    const receiptId = this.#receiptId(leaseId); const existing = this.#auditRow(receiptId);
    if (existing) {
      const view = this.#receiptViewFromRow(existing);
      if (view.fingerprint !== normalized.fingerprint) throw new Error('a different execution receipt is already recorded for this lease');
      return view;
    }
    const claimId = this.#claimId(leaseId);
    if (!this.#auditRow(claimId)) throw new Error('lease must be claimed before a receipt can be submitted');
    if (row.status !== 'active') throw new Error(`lease is ${row.status}; only active claimed leases can accept a receipt`);
    if (Date.parse(row.lease_expires_at) <= this.#nowMs()) { this.#expireLeases(); throw new Error('lease expired; receipt not accepted'); }
    if (node.status !== 'enrolled') throw new Error(`compute node is ${node.status}; it cannot submit receipts`);
    const at = this.#nowIso(); const nextStatus = normalized.outcome === 'succeeded' ? 'completed' : 'released';
    const payload = { id: receiptId, leaseId: row.id, nodeId: row.node_id, projectId: row.project_id, workerId: row.worker_id, taskRef: row.task_ref, classification: row.classification, claimId,
      ...normalized, recordedAt: at, leaseStatusAfter: nextStatus };
    const written = inTransaction(this.db, () => {
      const raced = this.#auditRow(receiptId);
      if (raced) {
        const view = this.#receiptViewFromRow(raced);
        if (view.fingerprint !== normalized.fingerprint) throw new Error('a different execution receipt is already recorded for this lease');
        return view;
      }
      const current = this.#leaseRow(leaseId);
      if (!current || current.status !== 'active') throw new Error(`lease is ${current?.status ?? 'missing'}; only active claimed leases can accept a receipt`);
      if (Date.parse(current.lease_expires_at) <= this.#nowMs()) {
        this.db.prepare("UPDATE compute_leases SET status='expired', updated_at=? WHERE id=? AND status='active'").run(at, leaseId);
        return null;
      }
      this.db.prepare('INSERT INTO audit_events (id,ts,user_id,project_id,action,payload_json) VALUES (?,?,?,?,?,?)').run(receiptId, at, node.owner_user_id ?? null, row.project_id, LEASE_RECEIPT_ACTION, JSON.stringify(payload));
      this.db.prepare("UPDATE compute_leases SET status=?, updated_at=? WHERE id=? AND status='active'").run(nextStatus, at, leaseId);
      return this.#receiptViewFromRow(this.#auditRow(receiptId));
    });
    if (!written) throw new Error('lease expired; receipt not accepted');
    return written;
  }
  listLeaseReceipts({ projectId = null, nodeId = null, outcome = null, limit = 100 } = {}) {
    if (outcome != null && !LEASE_RECEIPT_OUTCOMES.includes(outcome)) throw new Error(`outcome must be one of ${LEASE_RECEIPT_OUTCOMES.join(', ')}`);
    const cap = posInt(limit, 'limit', 100, 500);
    let sql = 'SELECT * FROM audit_events WHERE action = ?'; const args = [LEASE_RECEIPT_ACTION];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    sql += ' ORDER BY ts DESC, rowid DESC';
    const out = [];
    for (const row of this.db.prepare(sql).all(...args)) {
      const view = this.#receiptViewFromRow(row);
      if (nodeId && view.nodeId !== nodeId) continue;
      if (outcome && view.outcome !== outcome) continue;
      out.push(view);
      if (out.length >= cap) break;
    }
    return out;
  }
  recoverExpiredLeases() { const count = this.#expireLeases(); return { recovered: count, active: this.db.prepare("SELECT COUNT(*) c FROM compute_leases WHERE status='active'").get().c }; }
  listLeases({ projectId = null, nodeId = null, status = null } = {}) {
    this.#expireLeases();
    let sql = 'SELECT * FROM compute_leases WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (nodeId) { sql += ' AND node_id = ?'; args.push(nodeId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#leaseView(r));
  }
  summary({ ownerUserId = null } = {}) {
    this.#expireLeases(); const nodes = this.listNodes({ ownerUserId }); const leases = this.listLeases();
    const byNodeStatus = {}; for (const n of nodes) { byNodeStatus[n.status] = (byNodeStatus[n.status] ?? 0) + 1; }
    const byLeaseStatus = {}; for (const l of leases) { byLeaseStatus[l.status] = (byLeaseStatus[l.status] ?? 0) + 1; }
    const receiptRows = this.db.prepare('SELECT payload_json FROM audit_events WHERE action = ?').all(LEASE_RECEIPT_ACTION);
    const byReceiptOutcome = {}; for (const r of receiptRows) { const outcome = JSON.parse(r.payload_json).outcome; byReceiptOutcome[outcome] = (byReceiptOutcome[outcome] ?? 0) + 1; }
    return { nodes: nodes.length, byNodeStatus, leases: leases.length, byLeaseStatus, activeLeases: leases.filter((l) => l.status === 'active').length, receipts: receiptRows.length, byReceiptOutcome, note: 'Compute workers are separate from remote-control devices. One authoritative host coordinator; no task execution is started by a lease record.' };
  }
}
