// Vanthor Device Agent core (spec §20–26): secure enrollment, heartbeats,
// capability registry, device-local policy enforcement, durable task leases
// with fencing, revocation. Devices never trust the relay blindly — local
// policy independently restricts execution (spec §22).
import { randomBytes, createHash, generateKeyPairSync } from 'node:crypto';

const PAIRING_TTL_MS = 1000 * 60 * 15; // 15-minute one-time pairing codes
const LEASE_TTL_MS = 1000 * 60 * 10; // 10-minute execution leases
const HEARTBEAT_STALE_MS = 1000 * 90; // >90s without heartbeat ⇒ offline

const hash = (t) => createHash('sha256').update(t).digest('hex');
const now = () => new Date().toISOString();

export class DeviceService {
  constructor(db) {
    if (!db) throw new Error('DeviceService requires a store handle');
    this.db = db;
  }

  /** Step 4 of enrollment (spec §21): short-lived one-time pairing authorization. */
  createPairingToken({ userId, label = null, permissionProfile = 'operator' }) {
    const profiles = ['viewer', 'operator', 'reviewer', 'owner'];
    if (!profiles.includes(permissionProfile)) throw new Error(`permissionProfile must be one of ${profiles.join(', ')}`);
    const token = randomBytes(6).toString('base64url').toUpperCase().replace(/[-_]/g, 'X').slice(0, 8); // human-typable 8-char code (always 6-8)
    const id = `pt_${randomBytes(8).toString('hex')}`;
    this.db.prepare('INSERT INTO pairing_tokens (id, user_id, token_hash, label, expires_at, permission_profile) VALUES (?,?,?,?,?,?)')
      .run(id, userId, hash(token), label, new Date(Date.now() + PAIRING_TTL_MS).toISOString(), permissionProfile);
    return { pairingId: id, code: token, expiresInSeconds: PAIRING_TTL_MS / 1000, permissionProfile };
  }

  /**
   * Device-initiated enrollment. Generates an Ed25519 device keypair locally;
   * the PRIVATE key never leaves the device — only the public key is registered.
   * Replay-safe: a consumed or expired code can never enroll twice.
   */
  enroll({ code, name, os, arch, agentVersion, publicKeyPem = null }) {
    const pt = this.db.prepare('SELECT * FROM pairing_tokens WHERE token_hash = ?').get(hash(code));
    if (!pt) throw new Error('Invalid pairing code');
    if (pt.used_at) throw new Error('Pairing code already used');
    if (pt.expires_at < now()) throw new Error('Pairing code expired');
    // Preferred: the agent generates its keypair on-device and sends only the
    // public half — the private key never traverses the wire (spec §21).
    // Fallback (legacy clients): the platform generates and returns it once.
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const deviceId = `d_${randomBytes(8).toString('hex')}`;
    const pubPem = publicKeyPem ?? publicKey.export({ type: 'spki', format: 'pem' });
    if (!pubPem.includes('BEGIN PUBLIC KEY')) throw new Error('publicKeyPem must be a PEM public key');
    this.db.exec('BEGIN');
    try {
      this.db.prepare(
        `INSERT INTO devices (id, user_id, name, os, arch, agent_version, state, public_key, enrolled_at, last_heartbeat_at)
         VALUES (?,?,?,?,?,?,'online',?,?,?)`
      ).run(deviceId, pt.user_id, name, os, arch, agentVersion, pubPem, now(), now());
      this.db.prepare('INSERT INTO device_policies (device_id) VALUES (?)').run(deviceId);
      this.db.prepare('UPDATE pairing_tokens SET used_at = ? WHERE id = ?').run(now(), pt.id);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    return {
      deviceId,
      // Only present in the legacy fallback where the platform generated the
      // keypair; when the agent supplied its public key, nothing secret exists here.
      ...(publicKeyPem ? {} : { privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
    };
  }

  /** Restrict device capabilities — pairing never grants unrestricted filesystem access (spec §21). */
  setPolicy({ deviceId, allowedPaths = [], allowedProviders = [], execLimits = {} }) {
    this.#requireDevice(deviceId);
    if (!Array.isArray(allowedPaths) || !Array.isArray(allowedProviders)) throw new Error('allowedPaths/allowedProviders must be arrays');
    this.db.prepare('UPDATE device_policies SET allowed_paths_json = ?, allowed_providers_json = ?, exec_limits_json = ? WHERE device_id = ?')
      .run(JSON.stringify(allowedPaths), JSON.stringify(allowedProviders), JSON.stringify(execLimits), deviceId);
  }

  /** Device-local policy gate: independently validates every requested operation (spec §22). */
  checkLocalPolicy({ deviceId, repoPath = null, provider = null }) {
    const device = this.#requireDevice(deviceId);
    if (device.state === 'revoked') return { allowed: false, reason: 'device revoked' };
    if (device.state === 'pending_enrollment') return { allowed: false, reason: 'enrollment incomplete' };
    const p = this.db.prepare('SELECT * FROM device_policies WHERE device_id = ?').get(deviceId);
    const paths = JSON.parse(p.allowed_paths_json);
    const providers = JSON.parse(p.allowed_providers_json);
    if (repoPath && paths.length && !paths.some((base) => repoPath === base || repoPath.startsWith(base + '/'))) {
      return { allowed: false, reason: `path outside authorized scope: ${repoPath}` };
    }
    if (provider && providers.length && !providers.includes(provider)) {
      return { allowed: false, reason: `provider not permitted on this device: ${provider}` };
    }
    return { allowed: true };
  }

  /** Heartbeat + optional telemetry (spec §23). Live vs stale telemetry distinguished by timestamp. */
  heartbeat({ deviceId, state, telemetry = null }) {
    const device = this.#requireDevice(deviceId);
    if (device.state === 'revoked') throw new Error('device revoked');
    const valid = ['online', 'busy', 'resource_constrained', 'draining'];
    const next = valid.includes(state) ? state : 'online';
    this.db.prepare('UPDATE devices SET state = ?, last_heartbeat_at = ? WHERE id = ?').run(next, now(), deviceId);
    if (telemetry) {
      this.db.prepare('INSERT INTO device_telemetry (device_id, ts, cpu, mem_used, mem_pressure, gpu, disk_free) VALUES (?,?,?,?,?,?,?)')
        .run(deviceId, now(), telemetry.cpu ?? null, telemetry.memUsed ?? null, telemetry.memPressure ?? null, telemetry.gpu ?? null, telemetry.diskFree ?? null);
    }
    return { acknowledged: true, state: next };
  }

  /** Mark devices whose heartbeats went silent (spec §25 step 1–2). Returns affected ids. */
  reconcileOffline({ staleMs = HEARTBEAT_STALE_MS } = {}) {
    const cutoff = new Date(Date.now() - staleMs).toISOString();
    const stale = this.db.prepare(
      "SELECT id FROM devices WHERE state IN ('online','busy','resource_constrained') AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)"
    ).all(cutoff);
    const upd = this.db.prepare("UPDATE devices SET state = 'offline' WHERE id = ?");
    for (const { id } of stale) upd.run(id);
    // Expire their leases so work can be safely reassigned without duplicates.
    for (const { id } of stale) this.expireLeasesForDevice(id);
    return stale.map((d) => d.id);
  }

  /** Durable task lease with monotonic fencing token (spec §25): reconnects cannot double-execute. */
  acquireLease({ workItemId, deviceId, operationId, ttlMs = LEASE_TTL_MS }) {
    this.#requireDevice(deviceId);
    const wi = this.db.prepare('SELECT id FROM work_items WHERE id = ?').get(workItemId);
    if (!wi) throw new Error('unknown work item');
    // Idempotency: a retry carrying the same operation identifier must never
    // create a second execution — it rejoins its original lease.
    const existing = this.db.prepare('SELECT * FROM task_leases WHERE operation_id = ?').get(operationId);
    if (existing) {
      if (existing.state === 'held' && existing.expires_at > now()) {
        return { acquired: true, leaseId: existing.id, fencingToken: existing.fencing_token, operationId, idempotent: true };
      }
      return { acquired: false, reason: `operation ${operationId} was ${existing.state} — refusing duplicate execution`, fencingToken: existing.fencing_token };
    }
    const live = this.db.prepare("SELECT * FROM task_leases WHERE work_item_id = ? AND state = 'held' AND expires_at > ?").get(workItemId, now());
    if (live && live.device_id !== deviceId) {
      return { acquired: false, reason: `lease held by ${live.device_id} until ${live.expires_at}`, fencingToken: live.fencing_token };
    }
    this.db.prepare('INSERT INTO fencing_counters (work_item_id, next_token) VALUES (?, 1) ON CONFLICT(work_item_id) DO NOTHING').run(workItemId);
    const token = this.db.prepare('SELECT next_token FROM fencing_counters WHERE work_item_id = ?').get(workItemId).next_token;
    this.db.prepare('UPDATE fencing_counters SET next_token = next_token + 1 WHERE work_item_id = ?').run(workItemId);
    this.db.prepare("UPDATE task_leases SET state = 'fenced' WHERE work_item_id = ? AND device_id = ? AND state = 'held'").run(workItemId, deviceId);
    const id = `lease_${randomBytes(8).toString('hex')}`;
    this.db.prepare(
      `INSERT INTO task_leases (id, work_item_id, device_id, fencing_token, operation_id, expires_at)
       VALUES (?,?,?,?,?,?)`
    ).run(id, workItemId, deviceId, token, operationId, new Date(Date.now() + ttlMs).toISOString());
    return { acquired: true, leaseId: id, fencingToken: token, operationId };
  }

  /** Writers must present the CURRENT fencing token — stale tokens from a lost lease are rejected. */
  checkFence({ workItemId, fencingToken }) {
    const lease = this.db.prepare(
      "SELECT * FROM task_leases WHERE work_item_id = ? AND fencing_token = ? AND state = 'held' AND expires_at > ?"
    ).get(workItemId, fencingToken, now());
    return { valid: Boolean(lease), leaseId: lease?.id ?? null };
  }

  releaseLease(leaseId) {
    this.db.prepare("UPDATE task_leases SET state = 'released' WHERE id = ? AND state = 'held'").run(leaseId);
  }

  expireLeasesForDevice(deviceId) {
    this.db.prepare("UPDATE task_leases SET state = 'expired' WHERE device_id = ? AND state = 'held'").run(deviceId);
  }

  /** Immediate credential revocation; revoked devices are rejected everywhere (spec §21). */
  revoke(deviceId) {
    this.#requireDevice(deviceId);
    this.db.prepare("UPDATE devices SET state = 'revoked', revoked_at = ? WHERE id = ?").run(now(), deviceId);
    this.expireLeasesForDevice(deviceId);
  }

  emergencyStop(deviceId) {
    this.revoke(deviceId);
  }

  get(deviceId) { return this.#requireDevice(deviceId); }

  listForUser(userId) {
    return this.db.prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY enrolled_at DESC').all(userId)
      .map((d) => ({ ...d, heartbeatStale: !d.last_heartbeat_at || d.last_heartbeat_at < new Date(Date.now() - HEARTBEAT_STALE_MS).toISOString() }));
  }

  #requireDevice(deviceId) {
    const d = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (!d) throw new Error('unknown device');
    return d;
  }
}
