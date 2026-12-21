// V6.2 Workspace lifecycle — owner-scoped create/list/get/update/archive/restore/delete
// on the canonical workspaces/projects schema. No schema change is required:
// lifecycle state (archive markers and each organization's explicit default
// workspace) is persisted under one namespaced workforce_settings key.
//
// Deliberately absent: implicit "first workspace" resolution, implicit default
// selection, and project cascades. A non-empty workspace can only be deleted by
// explicitly moving its projects to another active workspace in the same
// organization, and the default workspace must be replaced with setDefault first.
import { randomBytes } from 'node:crypto';

export const WORKSPACE_LIFECYCLE_STATE_KEY = 'workspace_lifecycle_v1';
export const WORKSPACE_LIFECYCLE_STATE_VERSION = 1;
export const WORKSPACE_NAME_MAX = 120;

export class WorkspaceLifecycleError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WorkspaceLifecycleError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => {
  throw new WorkspaceLifecycleError(code, message, status, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const nameKey = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Normalize a workspace name for storage: trim, collapse internal whitespace to
 * one space, reject control characters and cap at WORKSPACE_NAME_MAX characters.
 */
export function normalizeWorkspaceName(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) {
    fail('workspace/invalid-name', 'name must be text without control characters', 400);
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) fail('workspace/invalid-name', 'name is required', 400);
  if (normalized.length > WORKSPACE_NAME_MAX) {
    fail('workspace/invalid-name', `name exceeds ${WORKSPACE_NAME_MAX} characters`, 400);
  }
  return normalized;
}

export class WorkspaceLifecycleService {
  constructor(db, { now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('workspace/invalid-store', 'WorkspaceLifecycleService requires a store handle', 500);
    }
    if (typeof now !== 'function') fail('workspace/invalid-clock', 'now must be a function returning a Date', 500);
    this.db = db;
    this.now = now;
  }

  /** Owner-scoped list. Archived workspaces are hidden unless includeArchived is true. */
  list(input = {}) {
    const options = this.#input(input);
    const ownerId = this.#owner(options.ownerId);
    const includeArchived = options.includeArchived ?? false;
    if (typeof includeArchived !== 'boolean') {
      fail('workspace/invalid-input', 'includeArchived must be a boolean', 400, { field: 'includeArchived' });
    }
    let organizationId = null;
    if (options.organizationId != null) {
      organizationId = this.#requiredId(options.organizationId, 'organizationId');
      this.#organizationRow(ownerId, organizationId);
    }
    const state = this.#loadState();
    const params = [ownerId];
    let sql = `${this.#selectWorkspace()} WHERE 1 = 1`;
    if (organizationId) { sql += ' AND w.org_id = ?'; params.push(organizationId); }
    sql += ' ORDER BY w.created_at ASC, w.id ASC';
    return this.db.prepare(sql).all(...params)
      .map((row) => this.#view(row, state))
      .filter((workspace) => includeArchived || workspace.status === 'active');
  }

  /** Read one workspace by explicit id. Archived workspaces remain readable. */
  get(input = {}) {
    const options = this.#input(input);
    const ownerId = this.#owner(options.ownerId);
    const workspaceId = this.#requiredId(options.workspaceId, 'workspaceId');
    const row = this.#workspaceRow(ownerId, workspaceId);
    return this.#view(row, this.#loadState());
  }

  /** Create in an explicitly named organization owned by the caller. Never selects a default. */
  create(input = {}) {
    const options = this.#input(input);
    return this.#transaction(() => {
      const ownerId = this.#owner(options.ownerId);
      const organizationId = this.#requiredId(options.organizationId, 'organizationId');
      const organization = this.#organizationRow(ownerId, organizationId);
      const name = normalizeWorkspaceName(options.name);
      const state = this.#loadState();
      if (this.#hasNameConflict(organization.id, name, null)) {
        fail('workspace/name-conflict', `workspace name already exists in this organization: ${name}`, 409, { organizationId: organization.id, name });
      }
      const id = this.#newWorkspaceId();
      const at = this.#nowIso();
      this.db.prepare('INSERT INTO workspaces (id, org_id, name, created_at) VALUES (?,?,?,?)')
        .run(id, organization.id, name, at);
      return this.#view(this.#workspaceRow(ownerId, id), state);
    });
  }

  /** Rename an active workspace. Names stay unique (case-insensitive) within the organization. */
  update(input = {}) {
    const options = this.#input(input);
    return this.#transaction(() => {
      const ownerId = this.#owner(options.ownerId);
      const workspaceId = this.#requiredId(options.workspaceId, 'workspaceId');
      const row = this.#workspaceRow(ownerId, workspaceId);
      const name = normalizeWorkspaceName(options.name);
      const state = this.#loadState();
      if (owns(state.archived, row.id)) {
        fail('workspace/archived', 'archived workspace must be restored before it can be updated', 409, { workspaceId: row.id });
      }
      if (this.#hasNameConflict(row.org_id, name, row.id)) {
        fail('workspace/name-conflict', `workspace name already exists in this organization: ${name}`, 409, { organizationId: row.org_id, name });
      }
      if (row.name !== name) this.db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, row.id);
      return this.#view(this.#workspaceRow(ownerId, row.id), state);
    });
  }

  /**
   * Explicitly designate the default workspace for the workspace's organization.
   * This is the only way a default is recorded; bootstrap/insertion order is never inspected.
   */
  setDefault(input = {}) {
    const options = this.#input(input);
    return this.#transaction(() => {
      const ownerId = this.#owner(options.ownerId);
      const workspaceId = this.#requiredId(options.workspaceId, 'workspaceId');
      const row = this.#workspaceRow(ownerId, workspaceId);
      const state = this.#loadState();
      if (owns(state.archived, row.id)) {
        fail('workspace/archived', 'archived workspace cannot be the default', 409, { workspaceId: row.id });
      }
      if (state.defaultsByOrg[row.org_id] !== row.id) {
        state.defaultsByOrg[row.org_id] = row.id;
        this.#saveState(state, this.#nowIso());
      }
      return this.#view(row, state);
    });
  }

  /** Archive a non-default workspace. Projects are retained untouched. Idempotent when already archived. */
  archive(input = {}) {
    const options = this.#input(input);
    return this.#transaction(() => {
      const ownerId = this.#owner(options.ownerId);
      const workspaceId = this.#requiredId(options.workspaceId, 'workspaceId');
      const row = this.#workspaceRow(ownerId, workspaceId);
      const state = this.#loadState();
      if (this.#isDefault(state, row)) {
        fail('workspace/default-protected', 'the default workspace cannot be archived; set another default workspace first', 409, { workspaceId: row.id, organizationId: row.org_id });
      }
      if (owns(state.archived, row.id)) return this.#view(row, state);
      const at = this.#nowIso();
      state.archived[row.id] = { archivedAt: at, archivedBy: ownerId };
      this.#saveState(state, at);
      return this.#view(row, state);
    });
  }

  /** Restore an archived workspace to active state. Idempotent when already active. */
  restore(input = {}) {
    const options = this.#input(input);
    return this.#transaction(() => {
      const ownerId = this.#owner(options.ownerId);
      const workspaceId = this.#requiredId(options.workspaceId, 'workspaceId');
      const row = this.#workspaceRow(ownerId, workspaceId);
      const state = this.#loadState();
      if (!owns(state.archived, row.id)) return this.#view(row, state);
      delete state.archived[row.id];
      this.#saveState(state, this.#nowIso());
      return this.#view(row, state);
    });
  }

  /**
   * Delete only after the caller confirms the exact workspace name. The default
   * workspace is never deletable. A non-empty workspace additionally requires
   * moveProjectsTo: its projects are reassigned (never deleted or orphaned)
   * before the workspace row is removed, all inside one transaction.
   */
  delete(input = {}) {
    const options = this.#input(input);
    return this.#transaction(() => {
      const ownerId = this.#owner(options.ownerId);
      const workspaceId = this.#requiredId(options.workspaceId, 'workspaceId');
      const row = this.#workspaceRow(ownerId, workspaceId);
      const state = this.#loadState();
      if (this.#isDefault(state, row)) {
        fail('workspace/default-protected', 'the default workspace cannot be deleted; set another default workspace first', 409, { workspaceId: row.id, organizationId: row.org_id });
      }
      if (typeof options.confirmName !== 'string' || options.confirmName.trim() !== row.name) {
        fail('workspace/confirmation-required', 'confirmName must exactly match the workspace name to delete it', 400, { workspaceId: row.id, expectedName: row.name });
      }
      const projectCount = Number(row.project_count ?? 0);
      let moveProjectTo = null;
      let target = null;
      if (options.moveProjectsTo != null) {
        moveProjectTo = this.#requiredId(options.moveProjectsTo, 'moveProjectsTo');
        if (moveProjectTo === row.id) {
          fail('workspace/invalid-move-target', 'moveProjectsTo must be a different workspace', 400, { workspaceId: row.id });
        }
        target = this.#findWorkspaceRow(ownerId, moveProjectTo);
        if (!target || target.org_id !== row.org_id) {
          fail('workspace/move-target-not-found', 'move target workspace not found in this organization', 404, { moveProjectsTo: moveProjectTo });
        }
        if (owns(state.archived, moveProjectTo)) {
          fail('workspace/move-target-archived', 'move target workspace is archived', 409, { moveProjectsTo: moveProjectTo });
        }
      }
      if (projectCount > 0 && !target) {
        fail('workspace/not-empty', `workspace has ${projectCount} project(s); provide moveProjectsTo to move them before deleting`, 409, { workspaceId: row.id, projectCount });
      }
      let movedProjectCount = 0;
      if (target) {
        const moved = this.db.prepare('UPDATE projects SET workspace_id = ? WHERE workspace_id = ?').run(moveProjectTo, row.id);
        movedProjectCount = Number(moved.changes ?? 0);
        if (movedProjectCount !== projectCount) {
          fail('workspace/project-count-changed', 'workspace projects changed while deleting; retry the operation', 409, { workspaceId: row.id });
        }
      }
      this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(row.id);
      if (owns(state.archived, row.id)) delete state.archived[row.id];
      this.#saveState(state, this.#nowIso());
      return {
        deleted: true, workspaceId: row.id, organizationId: row.org_id, name: row.name,
        movedProjectCount, movedProjectsTo: moveProjectTo,
      };
    });
  }

  /** Explicitly named alias for delete(); it applies the same safeguards and has no force bypass. */
  deleteSafeguard(input = {}) {
    return this.delete(input);
  }

  // --- internal helpers ----------------------------------------------------

  #input(input) {
    if (!isRecord(input)) fail('workspace/invalid-input', 'options object is required', 400);
    return input;
  }

  #requiredId(value, field) {
    if (value == null || (typeof value === 'string' && !value.trim())) {
      fail('workspace/invalid-input', `${field} is required`, 400, { field });
    }
    if (typeof value !== 'string' || value.length > 200) {
      fail('workspace/invalid-input', `${field} must be a non-empty string of at most 200 characters`, 400, { field });
    }
    return value.trim();
  }

  #owner(ownerId) {
    const id = this.#requiredId(ownerId, 'ownerId');
    const row = this.db.prepare(`
      SELECT u.id FROM users u
      WHERE u.id = ? AND u.status = 'active' AND u.role = 'org_owner'
        AND EXISTS (
          SELECT 1 FROM org_members m JOIN organizations o ON o.id = m.org_id
          WHERE m.user_id = u.id AND m.org_role = 'org_owner' AND o.tenant_id = u.tenant_id
        )
      LIMIT 1`).get(id);
    if (!row) fail('workspace/owner-required', 'an active organization owner is required', 403);
    return id;
  }

  #organizationRow(ownerId, organizationId) {
    const row = this.db.prepare(`
      SELECT o.id, o.tenant_id, o.name FROM organizations o
      JOIN org_members m ON m.org_id = o.id AND m.user_id = ? AND m.org_role = 'org_owner'
      JOIN users u ON u.id = m.user_id AND u.tenant_id = o.tenant_id AND u.status = 'active' AND u.role = 'org_owner'
      WHERE o.id = ?`).get(ownerId, organizationId);
    if (!row) fail('workspace/organization-not-found', 'organization not found for this owner', 404, { organizationId });
    return row;
  }

  #selectWorkspace() {
    return `SELECT w.*, (SELECT COUNT(*) FROM projects p WHERE p.workspace_id = w.id) AS project_count
      FROM workspaces w
      JOIN organizations o ON o.id = w.org_id
      JOIN org_members m ON m.org_id = o.id AND m.user_id = ? AND m.org_role = 'org_owner'
      JOIN users u ON u.id = m.user_id AND u.tenant_id = o.tenant_id AND u.status = 'active' AND u.role = 'org_owner'`;
  }

  #findWorkspaceRow(ownerId, workspaceId) {
    return this.db.prepare(`${this.#selectWorkspace()} WHERE w.id = ?`).get(ownerId, workspaceId) ?? null;
  }

  #workspaceRow(ownerId, workspaceId) {
    const row = this.#findWorkspaceRow(ownerId, workspaceId);
    if (!row) fail('workspace/not-found', 'workspace not found', 404, { workspaceId });
    return row;
  }

  #hasNameConflict(organizationId, name, excludeId) {
    const key = nameKey(name);
    const rows = this.db.prepare('SELECT id, name FROM workspaces WHERE org_id = ?').all(organizationId);
    return rows.some((row) => row.id !== excludeId && nameKey(row.name) === key);
  }

  #newWorkspaceId() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const id = `w_${randomBytes(8).toString('hex')}`;
      if (!this.db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id)) return id;
    }
    fail('workspace/id-unavailable', 'could not allocate a workspace id', 500);
  }

  #nowIso() {
    return new Date(this.now()).toISOString();
  }

  #isDefault(state, row) {
    return owns(state.defaultsByOrg, row.org_id) && state.defaultsByOrg[row.org_id] === row.id;
  }

  #view(row, state) {
    const archived = owns(state.archived, row.id) ? state.archived[row.id] : null;
    return {
      id: row.id,
      organizationId: row.org_id,
      name: row.name,
      status: archived ? 'archived' : 'active',
      isDefault: this.#isDefault(state, row),
      createdAt: row.created_at,
      archivedAt: archived?.archivedAt ?? null,
      archivedBy: archived?.archivedBy ?? null,
      projectCount: Number(row.project_count ?? 0),
    };
  }

  #freshState() {
    return {
      version: WORKSPACE_LIFECYCLE_STATE_VERSION,
      defaultsByOrg: Object.create(null), archived: Object.create(null),
    };
  }

  #corruptState(detail) {
    fail('workspace/state-corrupt', `workspace lifecycle state is invalid: ${detail}`, 500);
  }

  #loadState() {
    const row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_LIFECYCLE_STATE_KEY);
    if (!row) return this.#freshState();
    let parsed;
    try { parsed = JSON.parse(row.value_json); } catch { this.#corruptState('not valid JSON'); }
    if (!isRecord(parsed) || parsed.version !== WORKSPACE_LIFECYCLE_STATE_VERSION
      || !isRecord(parsed.defaultsByOrg) || !isRecord(parsed.archived)) {
      this.#corruptState('unexpected shape or version');
    }
    for (const [organizationId, workspaceId] of Object.entries(parsed.defaultsByOrg)) {
      if (!organizationId || typeof workspaceId !== 'string' || !workspaceId.trim()) this.#corruptState('invalid default entry');
    }
    for (const [workspaceId, entry] of Object.entries(parsed.archived)) {
      if (!workspaceId || !isRecord(entry) || typeof entry.archivedAt !== 'string' || typeof entry.archivedBy !== 'string') {
        this.#corruptState('invalid archived entry');
      }
    }
    // Null-prototype dictionaries keep IDs such as "__proto__" as ordinary keys.
    return {
      version: parsed.version,
      defaultsByOrg: Object.assign(Object.create(null), parsed.defaultsByOrg),
      archived: Object.assign(Object.create(null), parsed.archived),
    };
  }

  #saveState(state, at) {
    this.db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(WORKSPACE_LIFECYCLE_STATE_KEY, JSON.stringify(state), at);
  }

  #transaction(fn) {
    this.db.exec('SAVEPOINT shall_workspace_lifecycle');
    try {
      const result = fn();
      this.db.exec('RELEASE shall_workspace_lifecycle');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK TO shall_workspace_lifecycle');
        this.db.exec('RELEASE shall_workspace_lifecycle');
      } catch { /* the original error wins */ }
      throw error;
    }
  }
}
