// Shall Control Center — identity: owner bootstrap, invite-only registration,
// session management, RBAC (spec §35–37). Public registration does not exist by design.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const INVITE_TTL_MS = 1000 * 60 * 60 * 72; // 72 hours

export const ROLES = [
  'platform_admin', 'org_owner', 'org_admin', 'engineering_director',
  'project_admin', 'engineer', 'reviewer', 'deployment_approver', 'observer',
];

// Role → permission map. Platform administration is deliberately separated
// from engineering execution permissions (spec §36).
const PERMISSIONS = {
  platform_admin: ['platform.manage', 'users.invite', 'users.manage'],
  org_owner: ['org.manage', 'users.invite', 'project.create', 'project.manage', 'device.enroll', 'device.manage', 'exec.run', 'exec.approve', 'deploy.approve', 'spend.authorize', 'backup.manage', 'context.manage'],
  org_admin: ['org.manage', 'users.invite', 'project.create', 'project.manage', 'device.enroll', 'exec.run', 'context.manage'],
  engineering_director: ['project.create', 'project.manage', 'exec.run', 'exec.assign', 'context.manage'],
  project_admin: ['project.manage', 'exec.run', 'exec.assign', 'context.manage'],
  engineer: ['exec.run', 'context.read', 'context.write.proposed'],
  reviewer: ['review.perform', 'context.read'],
  deployment_approver: ['deploy.approve', 'context.read'],
  observer: ['context.read'],
};

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function now() { return new Date().toISOString(); }

export class IdentityService {
  constructor(db) {
    if (!db) throw new Error('IdentityService requires a store handle (see @shall/shall-store)');
    this.db = db;
  }

  /** One-time local bootstrap: creates the default tenant, org, workspace and owner account. Idempotent. */
  bootstrapOwner({ email, displayName, orgName = 'Personal', workspaceName = 'Default' }) {
    if (!email || !displayName) throw new Error('email and displayName are required');
    const existing = this.db.prepare("SELECT u.* FROM users u WHERE u.role IN ('platform_admin','org_owner') LIMIT 1").get();
    if (existing) return { owner: existing, created: false };
    const tId = `t_${randomBytes(8).toString('hex')}`;
    const oId = `o_${randomBytes(8).toString('hex')}`;
    const wId = `w_${randomBytes(8).toString('hex')}`;
    const uId = `u_${randomBytes(8).toString('hex')}`;
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(tId, 'personal', 'Personal');
      this.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(oId, tId, orgName);
      this.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(wId, oId, workspaceName);
      this.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES (?,?,?,?,'org_owner')").run(uId, tId, email, displayName);
      this.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(oId, uId, 'org_owner');
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    const owner = this.db.prepare('SELECT * FROM users WHERE id = ?').get(uId);
    return { owner, created: true, tenantId: tId, orgId: oId, workspaceId: wId };
  }

  /** Invite-only registration (spec §35): creates a short-lived invite. No public sign-up path exists. */
  createInvite({ orgId, email, role, createdBy }) {
    if (!ROLES.includes(role)) throw new Error(`Unknown role: ${role}`);
    const inviter = this.db.prepare('SELECT * FROM users WHERE id = ?').get(createdBy);
    if (!inviter || !this.can(createdBy, 'users.invite')) throw new Error('Not permitted to invite users');
    const token = randomBytes(32).toString('base64url');
    const id = `inv_${randomBytes(8).toString('hex')}`;
    this.db.prepare('INSERT INTO invites (id, org_id, email, role, token_hash, expires_at, created_by) VALUES (?,?,?,?,?,?,?)')
      .run(id, orgId, email, role, hashToken(token), new Date(Date.now() + INVITE_TTL_MS).toISOString(), createdBy);
    return { inviteId: id, token }; // token returned once; only its hash is stored
  }

  /** Accept an invite → creates the user. Rejects replayed/expired tokens (spec §21-style replay protection). */
  acceptInvite({ token, displayName }) {
    const invite = this.db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(hashToken(token));
    if (!invite) throw new Error('Invalid invite');
    if (invite.accepted_at) throw new Error('Invite already used');
    if (invite.expires_at < now()) throw new Error('Invite expired');
    const uId = `u_${randomBytes(8).toString('hex')}`;
    const org = this.db.prepare('SELECT * FROM organizations WHERE id = ?').get(invite.org_id);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role) VALUES (?,?,?,?,?)')
        .run(uId, org.tenant_id, invite.email, displayName, invite.role);
      this.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(invite.org_id, uId, invite.role);
      this.db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?').run(now(), invite.id);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(uId);
  }

  createSession({ userId, deviceInfo = null }) {
    const user = this.db.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'").get(userId);
    if (!user) throw new Error('Unknown or inactive user');
    const token = randomBytes(32).toString('base64url');
    const id = `s_${randomBytes(8).toString('hex')}`;
    this.db.prepare('INSERT INTO sessions (id, user_id, expires_at, device_info) VALUES (?,?,?,?)')
      .run(id, userId, new Date(Date.now() + SESSION_TTL_MS).toISOString(), deviceInfo);
    return { sessionId: id, token };
  }

  resolveSession(sessionId) {
    const s = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!s || s.revoked_at || s.expires_at < now()) return null;
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  }

  revokeSession(sessionId) {
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(now(), sessionId);
  }

  can(userId, permission) {
    const user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user || user.status !== 'active') return false;
    return (PERMISSIONS[user.role] || []).includes(permission);
  }

  /** Constant-time token check helper for API-bound tokens. */
  static verifyToken(token, expectedHash) {
    const a = Buffer.from(hashToken(token));
    const b = Buffer.from(expectedHash);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
