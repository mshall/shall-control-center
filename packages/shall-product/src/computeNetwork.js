// V5 Multi-Device Compute Network — authorized worker nodes and expiring work
// leases under one host coordinator. Remote-control devices are separate.
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const now = () => new Date().toISOString();
export const COMPUTE_HEALTH = ['online','degraded','offline','unknown'];
export const COMPUTE_STATUSES = ['enrolled','paused','revoked'];
const HEARTBEAT_STALE_MS = 5 * 60 * 1000;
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

export class ComputeNetworkService {
  constructor(db) { this.db = db; }
  #nodeRow(id) { return this.db.prepare('SELECT * FROM compute_nodes WHERE id = ?').get(id) ?? null; }
  #nodeView(r) {
    if (!r) return null;
    return { id: r.id, ownerUserId: r.owner_user_id, name: r.name, os: r.os, arch: r.arch, cpuCores: r.cpu_cores ?? null, memoryGb: r.memory_gb ?? null, gpu: r.gpu ?? null, localRuntimes: JSON.parse(r.local_runtimes_json || '[]'), installedModels: JSON.parse(r.installed_models_json || '[]'), supportedTools: JSON.parse(r.supported_tools_json || '[]'), availableStorageGb: r.available_storage_gb ?? null, networkHealth: r.network_health, supportedClassifications: JSON.parse(r.supported_classifications_json || '[]'), executionPermissions: JSON.parse(r.execution_permissions_json || '{}'), availabilitySchedule: r.availability_schedule ?? null, maxConcurrentLeases: r.max_concurrent_leases, status: r.status, workerAuthConfigured: Boolean(r.worker_token_hash), workerTokenIssuedAt: r.worker_token_issued_at ?? null, lastHeartbeatAt: r.last_heartbeat_at, createdAt: r.created_at, updatedAt: r.updated_at };
  }
  registerNode({ ownerUserId, name, os, arch, cpuCores = null, memoryGb = null, gpu = null, localRuntimes = [], installedModels = [], supportedTools = [], availableStorageGb = null, supportedClassifications = ['project_internal'], executionPermissions = {}, availabilitySchedule = null, maxConcurrentLeases = 1 } = {}) {
    if (!ownerUserId || !this.db.prepare('SELECT id FROM users WHERE id = ?').get(ownerUserId)) throw new Error('owner user not found');
    if (executionPermissions == null || typeof executionPermissions !== 'object' || Array.isArray(executionPermissions)) throw new Error('executionPermissions must be an object');
    const id = `cn_${randomUUID().slice(0, 12)}`; const at = now(); const workerToken = issueToken();
    try {
      this.db.prepare('INSERT INTO compute_nodes (id,owner_user_id,name,os,arch,cpu_cores,memory_gb,gpu,local_runtimes_json,installed_models_json,supported_tools_json,available_storage_gb,network_health,supported_classifications_json,execution_permissions_json,availability_schedule,max_concurrent_leases,status,worker_token_hash,worker_token_issued_at,last_heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, ownerUserId, text(name, 'name', 160, true), text(os, 'os', 80, true), text(arch, 'arch', 80, true), posInt(cpuCores, 'cpuCores', null), nonNeg(memoryGb, 'memoryGb'), text(gpu, 'gpu', 300), JSON.stringify(list(localRuntimes, 'localRuntimes')), JSON.stringify(list(installedModels, 'installedModels')), JSON.stringify(list(supportedTools, 'supportedTools')), nonNeg(availableStorageGb, 'availableStorageGb'), 'unknown', JSON.stringify(list(supportedClassifications, 'supportedClassifications')), JSON.stringify(executionPermissions), text(availabilitySchedule, 'availabilitySchedule', 1000), posInt(maxConcurrentLeases, 'maxConcurrentLeases', 1, 32), 'enrolled', hashToken(workerToken), at, at, at, at);
    } catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('compute node name already exists for this owner'); throw error; }
    return { ...this.getNode(id), workerToken };
  }
  getNode(id) { return this.#nodeView(this.#nodeRow(id)); }
  verifyNodeToken(id, token) {
    const row = this.#nodeRow(id); if (!row) return false;
    if (!row.worker_token_hash) return true;
    if (typeof token !== 'string' || !token) return false;
    const actual = Buffer.from(hashToken(token), 'hex'); const expected = Buffer.from(row.worker_token_hash, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
  rotateNodeToken(id) {
    const row = this.#nodeRow(id); if (!row) throw new Error('compute node not found');
    const workerToken = issueToken(); const at = now();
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
    const at = now(); const sets = ['network_health = ?', 'last_heartbeat_at = ?', 'updated_at = ?']; const args = [networkHealth, at, at];
    if (availableStorageGb !== undefined) { sets.push('available_storage_gb = ?'); args.push(nonNeg(availableStorageGb, 'availableStorageGb')); }
    if (installedModels !== undefined) { sets.push('installed_models_json = ?'); args.push(JSON.stringify(list(installedModels, 'installedModels'))); }
    args.push(id); this.db.prepare(`UPDATE compute_nodes SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.getNode(id);
  }
  setNodeStatus(id, { status } = {}) {
    if (!this.#nodeRow(id)) throw new Error('compute node not found');
    if (!COMPUTE_STATUSES.includes(status)) throw new Error('invalid compute node status');
    const at = now();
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
    const at = now();
    return Number(this.db.prepare("UPDATE compute_leases SET status='expired', updated_at=? WHERE status='active' AND lease_expires_at <= ?").run(at, at).changes ?? 0);
  }
  acquireLease(nodeId, { projectId, workerId, taskRef, classification = 'project_internal', ttlSeconds = 900 } = {}) {
    const node = this.#nodeRow(nodeId); if (!node) throw new Error('compute node not found');
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (node.status !== 'enrolled') throw new Error(`compute node is ${node.status}; it cannot acquire work`);
    if (node.network_health === 'offline') throw new Error('compute node is offline');
    if (Date.now() - Date.parse(node.last_heartbeat_at) > HEARTBEAT_STALE_MS) throw new Error('compute node heartbeat is stale; send heartbeat before acquiring work');
    const supported = JSON.parse(node.supported_classifications_json || '[]');
    if (!supported.includes(classification)) throw new Error('requested data classification is not supported by this compute node');
    const ttl = posInt(ttlSeconds, 'ttlSeconds', 900, 86400); this.#expireLeases();
    const active = this.db.prepare("SELECT COUNT(*) c FROM compute_leases WHERE node_id = ? AND status = 'active'").get(nodeId).c;
    if (active >= node.max_concurrent_leases) throw new Error('compute node is at its active lease capacity');
    const id = `cl_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO compute_leases (id,node_id,project_id,worker_id,task_ref,classification,status,lease_expires_at,last_heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,\'active\',?,?,?,?)')
      .run(id, nodeId, projectId, text(workerId, 'workerId', 160, true), text(taskRef, 'taskRef', 240, true), text(classification, 'classification', 80, true), new Date(Date.now() + ttl * 1000).toISOString(), at, at, at);
    return this.#leaseView(this.#leaseRow(id));
  }
  renewLease(leaseId, { ttlSeconds = 900, workerId = null } = {}) {
    const row = this.#leaseRow(leaseId); if (!row) throw new Error('compute lease not found');
    if (row.status !== 'active') throw new Error(`lease is ${row.status}`);
    if (Date.parse(row.lease_expires_at) <= Date.now()) { this.#expireLeases(); throw new Error('lease expired; acquire new work instead of renewing'); }
    if (workerId && row.worker_id !== workerId) throw new Error('worker does not hold this lease');
    const ttl = posInt(ttlSeconds, 'ttlSeconds', 900, 86400); const at = now();
    this.db.prepare('UPDATE compute_leases SET lease_expires_at=?, last_heartbeat_at=?, updated_at=? WHERE id=?').run(new Date(Date.now() + ttl * 1000).toISOString(), at, at, leaseId);
    return this.#leaseView(this.#leaseRow(leaseId));
  }
  releaseLease(leaseId, { status = 'released', workerId = null } = {}) {
    const row = this.#leaseRow(leaseId); if (!row) throw new Error('compute lease not found');
    if (row.status !== 'active') throw new Error(`lease is ${row.status}; only active leases can be released`);
    if (!['released','completed'].includes(status)) throw new Error('release status must be released or completed');
    if (workerId && row.worker_id !== workerId) throw new Error('worker does not hold this lease');
    this.db.prepare('UPDATE compute_leases SET status=?, updated_at=? WHERE id=?').run(status, now(), leaseId);
    return this.#leaseView(this.#leaseRow(leaseId));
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
    return { nodes: nodes.length, byNodeStatus, leases: leases.length, byLeaseStatus, activeLeases: leases.filter((l) => l.status === 'active').length, note: 'Compute workers are separate from remote-control devices. One authoritative host coordinator; no task execution is started by a lease record.' };
  }
}
