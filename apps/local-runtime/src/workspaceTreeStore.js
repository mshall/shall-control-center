// V7-A1-06 — unified workspace tree, first slice: durable overlay + lifecycle.
//
// Canonical entity rows stay authoritative:
//   workspaces       name, archive marker (workspace_lifecycle_v1)
//   projects         name, workspace_id, status ('archived' = archived)
//   repositories     name, project_id (never deleted here)
//   conversations    title, pinned, archived, project_id (project chats)
//
// The only thing this store owns is layout + user metadata under ONE
// namespaced workforce_settings key (`workspace_tree_v1`):
//   folders, project-chat placement, general (repository-free) chats,
//   pins, favorites, icon/accent, recent-open stamps, per-window state,
//   enabled modes and reversible trash tombstones.
//
// It never DELETE's a canonical row, never touches a repository on disk and
// never performs an implicit "first workspace" lookup: every mutation names an
// explicit workspaceId + item key and is authorised against fresh DB
// membership for the acting user.
//
// Concurrency: every tree-content mutation requires `expectedRevision` (the
// owner-scoped tree revision from readTree()); a stale value is rejected with
// `workspace-tree/revision-conflict` (409) and the stored revision is returned.
// Per-window state has its own window revision so selection/expansion churn
// never conflicts with content edits or with another window.

import { createHash, randomBytes } from 'node:crypto';
import {
  WorkspaceLifecycleService, WORKSPACE_LIFECYCLE_STATE_KEY,
} from '../../../packages/shall-product/src/workspaceLifecycle.js';
import {
  WORKSPACE_TREE_STATE_KEY,
  WORKSPACE_TREE_STATE_VERSION,
  WORKSPACE_TREE_MODES,
  WORKSPACE_TREE_MAX_LABEL,
  WORKSPACE_TREE_ACTIVE_WORK_DECISIONS,
  WorkspaceTreeModelError,
  buildImpactSummary,
  normalizeTreeEnabledModes,
  normalizeTreeStatus,
  normalizeTreeWindow,
  normalizeTreeWindows,
  planTreeMove,
  updateTreeWindow,
} from './workspaceTree.js';

export const WORKSPACE_TREE_MUTATION_ACTIONS = Object.freeze([
  'createFolder', 'createChat', 'rename', 'setAppearance', 'setFavorite', 'setPinned',
  'move', 'archive', 'restore', 'trash', 'undoTrash', 'reopen',
]);

export class WorkspaceTreeStoreError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WorkspaceTreeStoreError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => {
  throw new WorkspaceTreeStoreError(code, message, status, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const timestampOf = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
};
const labelKey = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const placeholderList = (count) => Array.from({ length: count }, () => '?').join(',');
const randomHex = (bytes) => randomBytes(bytes).toString('hex');

function cleanLabel(value, { fallback = null, field = 'name' } = {}) {
  if (value === undefined || value === null) {
    if (fallback !== null) return fallback;
    fail('workspace-tree/invalid-name', `${field} is required`, 400, { field });
  }
  if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) {
    fail('workspace-tree/invalid-name', `${field} must be text without control characters`, 400, { field });
  }
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean) fail('workspace-tree/invalid-name', `${field} is required`, 400, { field });
  if (clean.length > WORKSPACE_TREE_MAX_LABEL) {
    fail('workspace-tree/invalid-name', `${field} exceeds ${WORKSPACE_TREE_MAX_LABEL} characters`, 400, { field });
  }
  return clean;
}

const ICON_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
function cleanIcon(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') fail('workspace-tree/invalid-icon', 'icon must be a token or null', 400, { field: 'icon' });
  const token = value.trim().toLowerCase();
  if (!ICON_PATTERN.test(token)) fail('workspace-tree/invalid-icon', 'icon must be a short lowercase token', 400, { field: 'icon' });
  return token;
}
function cleanAccent(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') fail('workspace-tree/invalid-accent', 'accent must be a palette token, a hex colour or null', 400, { field: 'accent' });
  const token = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(token)) return token;
  if (!ICON_PATTERN.test(token)) fail('workspace-tree/invalid-accent', 'accent must be a palette token or #rrggbb', 400, { field: 'accent' });
  return token;
}

const freshScope = () => ({
  nodes: {}, placements: {}, appearance: {}, favorites: {}, pins: {}, archive: {}, recent: {},
});
const freshOwner = () => ({
  revision: 0,
  scopes: {},
  windows: {},
  enabledModes: WORKSPACE_TREE_MODES.slice(),
  enabledModesRevision: 0,
  windowRevisions: {},
  trash: {},
  audit: [],
});

const UNIQUE_LABEL_KINDS = new Set(['folder']);

export class WorkspaceTreeStore {
  constructor(db, { now = () => new Date() } = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('workspace-tree/invalid-store', 'WorkspaceTreeStore requires a store handle', 500);
    }
    if (typeof now !== 'function') fail('workspace-tree/invalid-clock', 'now must be a function returning a Date', 500);
    this.db = db;
    this.now = now;
  }

  // -------------------------------------------------------------------------
  // Read side
  // -------------------------------------------------------------------------

  /**
   * Build the snapshot consumed by createWorkspaceTreeModel() for one window:
   * only workspaces/items this actor can currently reach are included.
   */
  readTree(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const now = this.#nowIso();
    const doc = this.#loadDocument();
    const owner = this.#ownerOrFresh(doc, actor.id);
    const workspaces = this.#accessibleWorkspaces(actor.id);
    const items = this.#buildItems(owner, workspaces);
    const windowId = typeof options.windowId === 'string' && options.windowId.trim() ? options.windowId.trim() : 'main';
    return {
      version: WORKSPACE_TREE_STATE_VERSION,
      revision: owner.revision,
      capturedAt: now,
      windowId,
      enabledModes: owner.enabledModes.slice(),
      enabledModesRevision: owner.enabledModesRevision,
      windows: structuredClone(normalizeTreeWindows(owner.windows)),
      windowRevisions: { ...owner.windowRevisions },
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        organizationId: workspace.org_id,
        status: owns(this.#lifecycleArchived(), workspace.id) ? 'archived' : 'active',
      })),
      items,
    };
  }

  /** Explicit trash list for the acting user (reversible tombstones only). */
  listTrash(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const doc = this.#loadDocument();
    const owner = this.#ownerOrFresh(doc, actor.id);
    const allowed = new Set(this.#accessibleWorkspaces(actor.id).map((workspace) => workspace.id));
    return Object.values(owner.trash)
      .filter((entry) => allowed.has(entry.workspaceId))
      .filter((entry) => options.workspaceId == null || entry.workspaceId === options.workspaceId)
      .map((entry) => ({ ...entry, keys: entry.keys.slice() }))
      .sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)));
  }

  // -------------------------------------------------------------------------
  // Create
  // -------------------------------------------------------------------------

  createFolder(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    const name = cleanLabel(options.name);
    const icon = cleanIcon(options.icon ?? null);
    const accent = cleanAccent(options.accent ?? null);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const workspaceKey = `workspace:${workspace.id}`;
      const parentId = typeof options.parentId === 'string' && options.parentId.trim() ? options.parentId.trim() : workspaceKey;
      const parent = byKey.get(parentId);
      if (!parent) fail('workspace-tree/target-not-found', 'parent folder not found in this workspace', 404, { parentId });
      if (!['workspace', 'folder', 'project'].includes(parent.kind)) {
        fail('workspace-tree/invalid-parent-kind', `folder cannot be created under ${parent.kind}`, 409, { parentKind: parent.kind });
      }
      const scope = this.#scope(owner, workspace.id);
      if (this.#itemIsArchived(byKey, parentId, owns(this.#lifecycleArchived(), workspace.id))) {
        fail('workspace-tree/archived-parent', 'an archived item cannot receive new work', 409, { parentId });
      }
      this.#assertUniqueSiblingLabel(items, { parentId, kind: 'folder', label: name });
      const id = `f_${randomHex(8)}`;
      const key = `folder:${id}`;
      const position = this.#nextPosition(items, parentId);
      const node = {
        key, id, kind: 'folder', workspaceId: workspace.id, parentId,
        label: name, position, createdAt: at, updatedAt: at,
      };
      scope.nodes[key] = node;
      if (icon || accent) scope.appearance[key] = { icon: icon ?? null, accent: accent ?? null };
      this.#recordAudit(owner, { at, actorId: actor.id, action: 'createFolder', workspaceId: workspace.id, key, decision: null });
      return { folder: this.#overlayView(node, scope), revision: owner.revision + 1 };
    });
  }

  createChat(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    const title = cleanLabel(options.title ?? options.name ?? 'New chat', { field: 'title', fallback: 'New chat' });
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const workspaceKey = `workspace:${workspace.id}`;
      let parentId = typeof options.parentId === 'string' && options.parentId.trim() ? options.parentId.trim() : null;
      let projectId = typeof options.projectId === 'string' && options.projectId.trim() ? options.projectId.trim() : null;
      if (parentId && /^project:/.test(parentId)) projectId = parentId.slice('project:'.length);
      if (!parentId) parentId = projectId ? `project:${projectId}` : workspaceKey;
      const parent = byKey.get(parentId);
      if (!parent) fail('workspace-tree/target-not-found', 'chat parent not found in this workspace', 404, { parentId });
      if (parent.archived || this.#itemIsArchived(byKey, parentId, owns(this.#lifecycleArchived(), workspace.id))) {
        fail('workspace-tree/archived-parent', 'an archived item cannot receive new work', 409, { parentId });
      }
      // A chat created under a project is a canonical conversation row; a chat
      // without a project/repository is a general workspace chat in the overlay.
      if (parent.kind === 'project' || projectId) {
        if (!['project', 'folder'].includes(parent.kind)) {
          fail('workspace-tree/invalid-parent-kind', 'project chats must live under their project or a folder', 409, { parentKind: parent.kind });
        }
        const resolvedProjectId = parent.kind === 'project' ? parent.id : projectId;
        if (parent.kind === 'project' && projectId && projectId !== parent.id) {
          fail('workspace-tree/scope-mismatch', 'projectId does not match the parent project', 409, { projectId, parentId });
        }
        if (!resolvedProjectId) {
          fail('workspace-tree/project-required', 'a project chat needs a projectId', 400, { field: 'projectId' });
        }
        const project = this.db.prepare('SELECT id, workspace_id, status FROM projects WHERE id = ? AND workspace_id = ?').get(resolvedProjectId, workspace.id);
        if (!project) fail('workspace-tree/target-not-found', 'project not found in this workspace', 404, { projectId: resolvedProjectId });
        if (['archived', 'deleted', 'revoked'].includes(String(project.status ?? ''))) {
          fail('workspace-tree/archived-parent', 'an archived project cannot receive new work', 409, { projectId: project.id });
        }
        const id = `conv_${randomHex(8)}`;
        this.db.prepare('INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?,?,?,?,?)')
          .run(id, project.id, title, at, at);
        const key = `chat:${id}`;
        const scope = this.#scope(owner, workspace.id);
        scope.placements[key] = { parentId: parent.key, position: this.#nextPosition(items, parent.key) };
        this.#recordAudit(owner, { at, actorId: actor.id, action: 'createChat', workspaceId: workspace.id, key, decision: null });
        return {
          chat: { key, id, kind: 'chat', workspaceId: workspace.id, parentId: parent.key, label: title, source: 'conversation', projectId: project.id },
          revision: owner.revision + 1,
        };
      }
      if (!['workspace', 'folder'].includes(parent.kind)) {
        fail('workspace-tree/invalid-parent-kind', `general chat cannot be created under ${parent.kind}`, 409, { parentKind: parent.kind });
      }
      const id = `gchat_${randomHex(8)}`;
      const key = `chat:${id}`;
      const node = {
        key, id, kind: 'chat', workspaceId: workspace.id, parentId,
        label: title, position: this.#nextPosition(items, parentId), createdAt: at, updatedAt: at,
        source: 'general_chat',
      };
      this.#scope(owner, workspace.id).nodes[key] = node;
      this.#recordAudit(owner, { at, actorId: actor.id, action: 'createChat', workspaceId: workspace.id, key, decision: null });
      return {
        chat: { key, id, kind: 'chat', workspaceId: workspace.id, parentId, label: title, source: 'general_chat', projectId: null },
        revision: owner.revision + 1,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Metadata
  // -------------------------------------------------------------------------

  rename(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    const name = cleanLabel(options.name);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, options.key, workspace.id);
      if (item.archived) fail('workspace-tree/archived', 'restore the item before renaming it', 409, { key: item.key });
      const scope = this.#scope(owner, workspace.id);
      if (item.kind === 'workspace') {
        // Name truth for a workspace stays in the canonical workspaces table
        // through the lifecycle service (organization-owner protected).
        const lifecycle = this.#lifecycle();
        const view = lifecycle.update({ ownerId: actor.id, workspaceId: workspace.id, name });
        this.#recordAudit(owner, { at, actorId: actor.id, action: 'rename', workspaceId: workspace.id, key: item.key, decision: null });
        return { key: item.key, label: view.name, revision: owner.revision + 1 };
      }
      if (item.kind === 'folder') {
        this.#assertUniqueSiblingLabel(items, { parentId: item.parentId, kind: 'folder', label: name, ignoreKey: item.key });
        const node = scope.nodes[item.key];
        if (!node) fail('workspace-tree/item-not-found', 'folder not found', 404, { key: item.key });
        node.label = name;
        node.updatedAt = at;
      } else if (item.kind === 'chat' && scope.nodes[item.key]) {
        const node = scope.nodes[item.key];
        node.label = name;
        node.updatedAt = at;
      } else if (item.kind === 'chat') {
        this.db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)')
          .run(name, at, item.id, workspace.id);
      } else if (item.kind === 'project') {
        this.db.prepare('UPDATE projects SET name = ? WHERE id = ? AND workspace_id = ?').run(name, item.id, workspace.id);
      } else if (item.kind === 'repo') {
        this.db.prepare('UPDATE repositories SET name = ? WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)')
          .run(name, item.id, workspace.id);
      } else {
        fail('workspace-tree/unsupported-kind', `cannot rename ${item.kind}`, 409, { kind: item.kind });
      }
      this.#recordAudit(owner, { at, actorId: actor.id, action: 'rename', workspaceId: workspace.id, key: item.key, decision: null });
      return { key: item.key, label: name, revision: owner.revision + 1 };
    });
  }

  setAppearance(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    const icon = cleanIcon(options.icon === undefined ? null : options.icon);
    const accent = cleanAccent(options.accent === undefined ? null : options.accent);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, options.key, workspace.id);
      const scope = this.#scope(owner, workspace.id);
      const current = scope.appearance[item.key] ?? {};
      const next = { icon: icon ?? null, accent: accent ?? null };
      if (!next.icon && !next.accent) delete scope.appearance[item.key];
      else scope.appearance[item.key] = { ...current, ...next };
      this.#recordAudit(owner, { at: this.#nowIso(), actorId: actor.id, action: 'setAppearance', workspaceId: workspace.id, key: item.key, decision: null });
      return { key: item.key, icon: next.icon, accent: next.accent, revision: owner.revision + 1 };
    });
  }

  setFavorite(input = {}) {
    return this.#setFlag(input, 'favorite');
  }

  setPinned(input = {}) {
    return this.#setFlag(input, 'pin');
  }

  // -------------------------------------------------------------------------
  // Move / reorder
  // -------------------------------------------------------------------------

  move(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    const targetWorkspaceId = typeof options.targetWorkspaceId === 'string' && options.targetWorkspaceId.trim()
      ? options.targetWorkspaceId.trim() : workspace.id;
    const targetWorkspace = this.#requireWorkspace(actor.id, targetWorkspaceId);
    const key = typeof options.key === 'string' ? options.key.trim() : '';
    if (!key) fail('workspace-tree/invalid-input', 'key is required', 400, { field: 'key' });
    const targetParentId = typeof options.targetParentId === 'string' ? options.targetParentId.trim() : '';
    if (!targetParentId) fail('workspace-tree/invalid-input', 'targetParentId is required', 400, { field: 'targetParentId' });
    const crossScope = targetWorkspace.id !== workspace.id;
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const workspaces = this.#uniqueWorkspaces([workspace, targetWorkspace]);
      const items = this.#buildItems(owner, workspaces);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, key, workspace.id);
      const targetParent = byKey.get(targetParentId);
      if (!targetParent) fail('workspace-tree/target-not-found', 'move target not found', 404, { targetParentId });
      if (targetParent.workspaceId !== targetWorkspace.id) {
        fail('workspace-tree/scope-mismatch', 'target parent is not in the named target workspace', 409, { targetParentId, targetWorkspaceId });
      }
      if (item.archived) fail('workspace-tree/archived', 'restore the item before moving it', 409, { key });
      if (targetParent.archived || this.#itemIsArchived(byKey, targetParentId, owns(this.#lifecycleArchived(), targetWorkspace.id))) {
        fail('workspace-tree/archived-parent', 'an archived item cannot receive new work', 409, { targetParentId });
      }
      if (crossScope) {
        if (!['project', 'folder', 'chat'].includes(item.kind)) {
          fail('workspace-tree/cross-scope-unsupported', `a ${item.kind} cannot move to another workspace`, 409, { kind: item.kind });
        }
        // A canonical project conversation is owned by its project: its
        // workspace is derived from projects.workspace_id, so a placement-only
        // cross-workspace move cannot change it (it would silently snap back
        // and leave a dangling placement). Move the project instead.
        if (item.kind === 'chat' && this.#isCanonicalConversation(item.id)) {
          fail('workspace-tree/cross-scope-unsupported', 'a project chat follows its project and cannot move to another workspace on its own', 409, { key, kind: item.kind, projectId: item.projectId ?? null });
        }
        this.#requireImpactToken(owner, {
          actorId: actor.id, workspaceId: workspace.id, key, action: 'move',
          targetWorkspaceId: targetWorkspace.id, impactToken: options.impactToken, activeWork: options.activeWork,
        });
      }
      let planned;
      try {
        planned = planTreeMove(items, {
          key, targetParentId, targetIndex: Number.isInteger(options.targetIndex) ? options.targetIndex : undefined,
          allowCrossWorkspace: crossScope,
        });
      } catch (error) {
        if (error instanceof WorkspaceTreeModelError) fail(error.code, error.message, error.status, error.details);
        throw error;
      }
      const plannedByKey = new Map(planned.items.map((entry) => [entry.key, entry]));

      // Cross-workspace folder moves are only supported for pure overlay
      // folders (no canonical project/repo/conversation inside the subtree).
      if (crossScope && item.kind === 'folder') {
        const subtree = planned.items.filter((entry) => this.#hasAncestor(byKey, entry.key, key));
        for (const entry of subtree) {
          if (entry.kind === 'project' || entry.kind === 'repo' || (entry.kind === 'chat' && this.#isCanonicalConversation(entry.id))) {
            fail('workspace-tree/cross-scope-unsupported', 'a folder that still contains projects or project chats cannot cross a workspace boundary; move those first', 409, { key, blockedBy: entry.key });
          }
        }
      }

      // Apply only the differences.
      for (const original of items) {
        const next = plannedByKey.get(original.key);
        if (!next) continue;
        const parentChanged = next.parentId !== original.parentId;
        const positionChanged = next.position !== original.position;
        const workspaceChanged = next.workspaceId !== original.workspaceId;
        if (!parentChanged && !positionChanged && !workspaceChanged) continue;
        const sourceScope = this.#scope(owner, original.workspaceId);
        const targetScope = this.#scope(owner, next.workspaceId);
        if (owns(sourceScope.nodes, original.key)) {
          const node = sourceScope.nodes[original.key];
          node.parentId = next.parentId;
          node.position = next.position;
          if (workspaceChanged) {
            node.workspaceId = next.workspaceId;
            delete sourceScope.nodes[original.key];
            targetScope.nodes[original.key] = node;
          }
          node.updatedAt = at;
        } else {
          // Canonical placement lives in the overlay keyed by the item key.
          if (workspaceChanged) delete sourceScope.placements[original.key];
          targetScope.placements[original.key] = { parentId: next.parentId, position: next.position };
        }
      }
      if (item.kind === 'project' && crossScope) {
        this.db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(targetWorkspace.id, item.id);
        this.#moveProjectRelationships(owner, item.id, workspace.id, targetWorkspace.id, items);
      }
      if (workspaceChangedForAny(planned.items, items)) {
        // Descendants of an overlay folder cross the boundary with their folder.
        this.#propagateWorkspace(owner, workspace.id, targetWorkspace.id, key);
      }
      this.#recordAudit(owner, {
        at, actorId: actor.id, action: 'move', workspaceId: workspace.id, key,
        decision: isRecord(options.activeWork) ? options.activeWork.decision ?? null : (typeof options.activeWork === 'string' ? options.activeWork : null),
      });
      return {
        moved: {
          key, fromParentId: planned.previousParentId, parentId: targetParentId,
          targetIndex: planned.targetIndex, fromWorkspaceId: workspace.id, workspaceId: targetWorkspace.id,
        },
        crossScope, revision: owner.revision + 1,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Archive / restore
  // -------------------------------------------------------------------------

  archive(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, options.key, workspace.id);
      if (item.archived || this.#ancestorArchived(byKey, item.key)) {
        return { key: item.key, archived: true, alreadyArchived: true, revision: owner.revision };
      }
      const decision = this.#requireImpactToken(owner, {
        actorId: actor.id, workspaceId: workspace.id, key: item.key, action: 'archive',
        impactToken: options.impactToken, activeWork: options.activeWork,
      });
      return this.#applyArchive(owner, actor.id, workspace, item, at, decision);
    });
  }

  restore(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, options.key, workspace.id);
      const scope = this.#scope(owner, workspace.id);
      if (!item.archived) {
        return { key: item.key, restored: true, alreadyActive: true, reactivated: false, revision: owner.revision };
      }
      if (this.#ancestorArchived(byKey, item.key)) {
        fail('workspace-tree/archived-parent', 'restore the containing item before restoring this one', 409, { key: item.key });
      }
      if (item.kind === 'workspace') {
        this.#lifecycle().restore({ ownerId: actor.id, workspaceId: workspace.id });
      } else if (item.kind === 'project') {
        this.db.prepare("UPDATE projects SET status = 'active' WHERE id = ? AND workspace_id = ?").run(item.id, workspace.id);
      } else if (item.kind === 'chat' && !scope.nodes[item.key]) {
        this.db.prepare('UPDATE conversations SET archived = 0, updated_at = ? WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)')
          .run(at, item.id, workspace.id);
      } else {
        delete scope.archive[item.key];
      }
      this.#recordAudit(owner, { at, actorId: actor.id, action: 'restore', workspaceId: workspace.id, key: item.key, decision: null });
      // Restore is deliberately not a resume button: schedules/runs keep their
      // state, no default workspace is chosen, and no window selection changes.
      return {
        key: item.key, restored: true, reactivated: false,
        resumedSchedules: 0, resumedRuns: 0, selectionChanged: false,
        revision: owner.revision + 1,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Reversible trash / undo
  // -------------------------------------------------------------------------

  trash(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, this.#accessibleWorkspaces(actor.id));
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, options.key, workspace.id);
      if (item.kind === 'workspace') {
        fail('workspace-tree/trash-unsupported', 'use workspace archive or the lifecycle delete with its explicit confirmation', 409, { key: item.key });
      }
      this.#requireImpactToken(owner, {
        actorId: actor.id, workspaceId: workspace.id, key: item.key, action: 'trash',
        impactToken: options.impactToken, activeWork: options.activeWork,
      });
      const keys = this.#trashClosure(items, byKey, item);
      const token = `trash_${randomHex(10)}`;
      const entry = {
        token, workspaceId: workspace.id, key: item.key, kind: item.kind, label: item.label,
        keys, trashedAt: at, trashedBy: actor.id,
      };
      owner.trash[token] = entry;
      this.#recordAudit(owner, {
        at, actorId: actor.id, action: 'trash', workspaceId: workspace.id, key: item.key,
        decision: isRecord(options.activeWork) ? options.activeWork.decision ?? null : (typeof options.activeWork === 'string' ? options.activeWork : null),
      });
      return { trashed: true, token, keys: keys.slice(), reversible: true, revision: owner.revision + 1, trash: entry };
    });
  }

  undoTrash(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const token = typeof options.token === 'string' ? options.token.trim() : '';
    if (!token) fail('workspace-tree/invalid-input', 'token is required', 400, { field: 'token' });
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner) => {
      const entry = owner.trash[token];
      if (!entry) fail('workspace-tree/trash-not-found', 'trash entry not found for this user', 404, { token });
      const workspace = this.#requireWorkspace(actor.id, entry.workspaceId);
      delete owner.trash[token];
      this.#recordAudit(owner, { at: this.#nowIso(), actorId: actor.id, action: 'undoTrash', workspaceId: workspace.id, key: entry.key, decision: null });
      return { restored: true, token, keys: entry.keys.slice(), revision: owner.revision + 1 };
    });
  }

  // -------------------------------------------------------------------------
  // Impact preview
  // -------------------------------------------------------------------------

  previewImpact(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    const action = options.action === 'trash' || options.action === 'move' ? options.action : 'archive';
    const doc = this.#loadDocument();
    const owner = this.#ownerOrFresh(doc, actor.id);
    const workspaces = this.#accessibleWorkspaces(actor.id);
    const items = this.#buildItems(owner, workspaces);
    const byKey = new Map(items.map((item) => [item.key, item]));
    const item = this.#requireItem(byKey, options.key, workspace.id);
    const counts = this.#impactCounts(owner, items, byKey, workspace, item);
    const token = this.#impactToken(actor.id, workspace.id, item.key, action,
      typeof options.targetWorkspaceId === 'string' ? options.targetWorkspaceId : null, owner.revision);
    return buildImpactSummary({
      action,
      target: { key: item.key, kind: item.kind, label: item.label },
      ...counts,
      token,
    });
  }

  // -------------------------------------------------------------------------
  // Per-window state and enabled modes
  // -------------------------------------------------------------------------

  /** Save one window's scope/mode/selection/expansion/preferences only. */
  saveWindowState(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const windowId = typeof options.windowId === 'string' && options.windowId.trim() ? options.windowId.trim() : 'main';
    const at = this.#nowIso();
    return this.#transaction(() => {
      const doc = this.#loadDocument();
      const owner = this.#ownerOrFresh(doc, actor.id);
      const existing = normalizeTreeWindows(owner.windows)[windowId] ?? normalizeTreeWindow({ windowId });
      const storedRevision = Number.isInteger(owner.windowRevisions[windowId]) ? owner.windowRevisions[windowId] : 0;
      if (options.expectedRevision !== undefined && options.expectedRevision !== storedRevision) {
        fail('workspace-tree/window-revision-conflict', 'window state changed; reload before saving', 409,
          { expectedRevision: options.expectedRevision, revision: storedRevision, windowId });
      }
      const patch = isRecord(options.patch) ? options.patch : {};
      let windows;
      try {
        windows = updateTreeWindow(owner.windows, windowId, patch, { enabledModes: owner.enabledModes });
      } catch (error) {
        if (error instanceof WorkspaceTreeModelError) fail(error.code, error.message, error.status, error.details);
        throw error;
      }
      const next = windows[windowId];
      if (patch.workspaceId !== undefined && next.workspaceId !== null) {
        const allowed = new Set(this.#accessibleWorkspaces(actor.id).map((entry) => entry.id));
        if (!allowed.has(next.workspaceId)) {
          fail('workspace-tree/workspace-not-found', 'workspace not found for this actor', 404, { workspaceId: next.workspaceId });
        }
      }
      if (patch.selection !== undefined && next.selection.selectedId) {
        const items = this.#buildItems(owner, this.#accessibleWorkspaces(actor.id));
        if (!items.some((item) => item.key === next.selection.selectedId)) {
          fail('workspace-tree/item-not-found', 'selected item not found for this actor', 404, { selectedId: next.selection.selectedId });
        }
      }
      const windowRevision = storedRevision + 1;
      owner.windows = windows;
      owner.windowRevisions[windowId] = windowRevision;
      // Window state never bumps the tree-content revision: it cannot conflict
      // with (or be clobbered by) a content edit or another window.
      doc.owners[actor.id] = owner;
      this.#saveDocument(doc, at);
      return {
        window: { ...structuredClone(next), revision: windowRevision, updatedAt: at },
        revision: owner.revision, windowRevision,
      };
    });
  }

  /**
   * Explicitly change the user's enabled modes. Window modes are left exactly
   * as they are: a window that was in a now-disabled mode keeps its mode and
   * is reported by `windowsWithDisabledMode` (the UI may offer a switch, but
   * this call never silently changes another preference).
   */
  setEnabledModes(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const at = this.#nowIso();
    return this.#transaction(() => {
      const doc = this.#loadDocument();
      const owner = this.#ownerOrFresh(doc, actor.id);
      if (options.expectedRevision !== undefined && options.expectedRevision !== owner.enabledModesRevision) {
        fail('workspace-tree/revision-conflict', 'enabled modes changed; reload before saving', 409,
          { expectedRevision: options.expectedRevision, revision: owner.enabledModesRevision, field: 'enabledModesRevision' });
      }
      const next = normalizeTreeEnabledModes(options.enabledModes);
      if (!next.length) fail('workspace-tree/enabled-modes-required', 'at least one mode must remain enabled', 400, { field: 'enabledModes' });
      owner.enabledModes = next;
      owner.enabledModesRevision += 1;
      const windowsWithDisabledMode = Object.values(normalizeTreeWindows(owner.windows))
        .filter((window) => !next.includes(window.mode)).map((window) => window.windowId);
      this.#recordAudit(owner, { at, actorId: actor.id, action: 'setEnabledModes', workspaceId: null, key: null, decision: next.join(',') });
      doc.owners[actor.id] = owner;
      this.#saveDocument(doc, at);
      return {
        enabledModes: next.slice(), revision: owner.enabledModesRevision,
        windowsModeUnchanged: true, windowsWithDisabledMode,
      };
    });
  }

  /** Select an item in a window and record the recency stamp. No auto-expand. */
  reopen(input = {}) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const windowId = typeof options.windowId === 'string' && options.windowId.trim() ? options.windowId.trim() : 'main';
    const key = typeof options.key === 'string' ? options.key.trim() : '';
    if (!key) fail('workspace-tree/invalid-input', 'key is required', 400, { field: 'key' });
    const at = this.#nowIso();
    return this.#transaction(() => {
      const doc = this.#loadDocument();
      const owner = this.#ownerOrFresh(doc, actor.id);
      if (options.expectedRevision !== undefined && options.expectedRevision !== owner.revision) {
        fail('workspace-tree/revision-conflict', 'workspace tree changed; reload before reopening', 409,
          { expectedRevision: options.expectedRevision, revision: owner.revision });
      }
      const items = this.#buildItems(owner, this.#accessibleWorkspaces(actor.id));
      const item = items.find((entry) => entry.key === key);
      if (!item) fail('workspace-tree/item-not-found', 'item not found for this actor', 404, { key });
      const windows = updateTreeWindow(owner.windows, windowId, {
        workspaceId: item.workspaceId,
        selection: { selectedId: item.key },
      });
      const previousRevision = Number.isInteger(owner.windowRevisions[windowId]) ? owner.windowRevisions[windowId] : 0;
      owner.windows = windows;
      owner.windowRevisions[windowId] = previousRevision + 1;
      const scope = this.#scope(owner, item.workspaceId);
      scope.recent[item.key] = at;
      owner.revision += 1;
      this.#recordAudit(owner, { at, actorId: actor.id, action: 'reopen', workspaceId: item.workspaceId, key, decision: null });
      doc.owners[actor.id] = owner;
      this.#saveDocument(doc, at);
      return {
        key: item.key, workspaceId: item.workspaceId, selectedId: item.key,
        expandedIds: owner.windows[windowId].expandedIds.slice(),
        revision: owner.revision, windowRevision: owner.windowRevisions[windowId],
      };
    });
  }

  // -------------------------------------------------------------------------
  // Internal: authorisation
  // -------------------------------------------------------------------------

  #input(input) {
    if (!isRecord(input)) fail('workspace-tree/invalid-input', 'options object is required', 400);
    return input;
  }

  #requireActor(actorId) {
    if (typeof actorId !== 'string' || !actorId.trim()) {
      fail('workspace-tree/invalid-input', 'actorId is required', 400, { field: 'actorId' });
    }
    const id = actorId.trim();
    const user = this.db.prepare('SELECT id, status, tenant_id FROM users WHERE id = ?').get(id);
    if (!user || user.status !== 'active') {
      fail('workspace-tree/actor-required', 'an active user is required', 403);
    }
    return user;
  }

  #accessibleWorkspaces(actorId) {
    const legacy = this.db.prepare(`
      SELECT DISTINCT w.id, w.org_id, w.name, w.created_at, o.tenant_id
      FROM workspaces w
      JOIN organizations o ON o.id = w.org_id
      JOIN users u ON u.id = ? AND u.status = 'active' AND u.tenant_id = o.tenant_id
      JOIN org_members om ON om.org_id = w.org_id AND om.user_id = u.id
      ORDER BY w.created_at ASC, w.id ASC`).all(actorId);
    let normalized = [];
    try {
      normalized = this.db.prepare(`
        SELECT DISTINCT w.id, w.org_id, w.name, w.created_at, o.tenant_id
        FROM workspaces w
        JOIN organizations o ON o.id = w.org_id
        JOIN users u ON u.id = ? AND u.status = 'active' AND u.tenant_id = o.tenant_id
        JOIN shall_accounts sa ON sa.user_id = u.id AND sa.status = 'active'
        JOIN shall_account_memberships sm ON sm.account_id = sa.id AND sm.organization_id = w.org_id AND sm.status = 'active'
        ORDER BY w.created_at ASC, w.id ASC`).all(actorId);
    } catch { normalized = []; }
    const byId = new Map();
    for (const row of [...legacy, ...normalized]) if (!byId.has(row.id)) byId.set(row.id, row);
    return [...byId.values()];
  }

  #requireWorkspace(actorId, workspaceId) {
    if (typeof workspaceId !== 'string' || !workspaceId.trim()) {
      fail('workspace-tree/invalid-input', 'workspaceId is required', 400, { field: 'workspaceId' });
    }
    const id = workspaceId.trim();
    const workspace = this.#accessibleWorkspaces(actorId).find((entry) => entry.id === id);
    if (!workspace) fail('workspace-tree/workspace-not-found', 'workspace not found for this actor', 404, { workspaceId: id });
    return workspace;
  }

  #requireItem(byKey, key, workspaceId) {
    if (typeof key !== 'string' || !key.trim()) {
      fail('workspace-tree/invalid-input', 'key is required', 400, { field: 'key' });
    }
    const item = byKey.get(key.trim());
    if (!item || item.workspaceId !== workspaceId) {
      fail('workspace-tree/item-not-found', 'item not found in this workspace', 404, { key, workspaceId });
    }
    return item;
  }

  // -------------------------------------------------------------------------
  // Internal: state document
  // -------------------------------------------------------------------------

  #transaction(work) {
    this.db.exec('SAVEPOINT shall_workspace_tree');
    try {
      const result = work();
      this.db.exec('RELEASE shall_workspace_tree');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK TO shall_workspace_tree');
        this.db.exec('RELEASE shall_workspace_tree');
      } catch { /* the original error wins */ }
      throw error;
    }
  }

  #withOwnerWrite(actorId, expectedRevision, mutate) {
    const at = this.#nowIso();
    return this.#transaction(() => {
      const doc = this.#loadDocument();
      const owner = this.#ownerOrFresh(doc, actorId);
      const revision = Number.isInteger(owner.revision) ? owner.revision : 0;
      if (!Number.isInteger(expectedRevision)) {
        fail('workspace-tree/invalid-input', 'expectedRevision (integer) is required', 400, { field: 'expectedRevision' });
      }
      if (expectedRevision !== revision) {
        fail('workspace-tree/revision-conflict', 'workspace tree changed; reload and retry', 409,
          { expectedRevision, revision });
      }
      const result = mutate(owner, at);
      const nextRevision = Number.isInteger(result?.revision) ? result.revision : revision + 1;
      owner.revision = Math.max(revision, nextRevision);
      doc.owners[actorId] = owner;
      this.#saveDocument(doc, at);
      return result;
    });
  }

  #ownerOrFresh(doc, actorId) {
    if (!isRecord(doc.owners)) doc.owners = {};
    if (!isRecord(doc.owners[actorId])) doc.owners[actorId] = freshOwner();
    const owner = doc.owners[actorId];
    if (!Number.isInteger(owner.revision) || owner.revision < 0) owner.revision = 0;
    if (!isRecord(owner.scopes)) owner.scopes = {};
    if (!isRecord(owner.windows)) owner.windows = {};
    if (!Array.isArray(owner.enabledModes)) owner.enabledModes = WORKSPACE_TREE_MODES.slice();
    if (!Number.isInteger(owner.enabledModesRevision)) owner.enabledModesRevision = 0;
    if (!isRecord(owner.windowRevisions)) owner.windowRevisions = {};
    if (!isRecord(owner.trash)) owner.trash = {};
    if (!Array.isArray(owner.audit)) owner.audit = [];
    return owner;
  }

  #scope(owner, workspaceId) {
    if (!isRecord(owner.scopes[workspaceId])) owner.scopes[workspaceId] = freshScope();
    const scope = owner.scopes[workspaceId];
    for (const [field, fallback] of [['nodes', {}], ['placements', {}], ['appearance', {}], ['favorites', {}], ['pins', {}], ['archive', {}], ['recent', {}]]) {
      if (!isRecord(scope[field])) scope[field] = fallback;
    }
    return scope;
  }

  #loadDocument() {
    const row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_TREE_STATE_KEY);
    if (!row) return { version: WORKSPACE_TREE_STATE_VERSION, owners: {} };
    let parsed;
    try { parsed = JSON.parse(row.value_json); } catch {
      fail('workspace-tree/state-corrupt', 'workspace tree state is not valid JSON', 500);
    }
    if (!isRecord(parsed) || parsed.version !== WORKSPACE_TREE_STATE_VERSION || !isRecord(parsed.owners)) {
      fail('workspace-tree/state-corrupt', 'workspace tree state has an unexpected shape or version', 500);
    }
    return parsed;
  }

  #saveDocument(doc, at) {
    this.db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(WORKSPACE_TREE_STATE_KEY, JSON.stringify(doc), at);
  }

  #nowIso() {
    return new Date(this.now()).toISOString();
  }

  #lifecycle() {
    return new WorkspaceLifecycleService(this.db, { now: this.now });
  }

  #lifecycleArchived() {
    let row;
    try {
      row = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(WORKSPACE_LIFECYCLE_STATE_KEY);
    } catch { return Object.create(null); }
    if (!row) return Object.create(null);
    try {
      const parsed = JSON.parse(row.value_json);
      if (isRecord(parsed) && isRecord(parsed.archived)) return parsed.archived;
    } catch { /* lifecycle corruption is reported by the lifecycle service */ }
    return Object.create(null);
  }

  #recordAudit(owner, entry) {
    owner.audit.push(entry);
    if (owner.audit.length > 200) owner.audit.splice(0, owner.audit.length - 200);
  }

  // -------------------------------------------------------------------------
  // Internal: live tree construction (canonical rows + overlay)
  // -------------------------------------------------------------------------

  #uniqueWorkspaces(list) {
    const byId = new Map();
    for (const workspace of list) if (workspace && !byId.has(workspace.id)) byId.set(workspace.id, workspace);
    return [...byId.values()];
  }

  #buildItems(owner, workspaces) {
    const items = [];
    const lifecycleArchived = this.#lifecycleArchived();
    const trashed = new Set();
    for (const entry of Object.values(owner.trash)) {
      if (Array.isArray(entry.keys)) for (const key of entry.keys) trashed.add(key);
    }
    for (const workspace of workspaces) {
      const wsId = workspace.id;
      const scope = this.#scope(owner, wsId);
      const workspaceArchived = owns(lifecycleArchived, wsId);
      const workspaceKey = `workspace:${wsId}`;
      const wsAppearance = scope.appearance[workspaceKey] ?? {};
      items.push({
        key: workspaceKey, id: wsId, kind: 'workspace', workspaceId: wsId, parentId: null, position: -1,
        label: workspace.name, icon: wsAppearance.icon ?? null, accent: wsAppearance.accent ?? null,
        favorite: Boolean(scope.favorites[workspaceKey]), pinned: Boolean(scope.pins[workspaceKey]),
        archived: workspaceArchived,
        archivedAt: workspaceArchived && typeof lifecycleArchived[wsId]?.archivedAt === 'string' ? lifecycleArchived[wsId].archivedAt : null,
        lastActivityAt: timestampOf(workspace.created_at), createdAt: workspace.created_at ?? null,
      });

      // Overlay nodes: folders and general (repository-free) chats.
      for (const node of Object.values(scope.nodes)) {
        if (!isRecord(node) || node.workspaceId !== wsId || !node.key) continue;
        const appearance = scope.appearance[node.key] ?? {};
        const archivedEntry = scope.archive[node.key] ?? null;
        items.push({
          key: node.key, id: node.id, kind: node.kind, workspaceId: wsId,
          parentId: node.parentId ?? workspaceKey,
          position: Number.isFinite(node.position) ? node.position : 0,
          label: node.label,
          icon: appearance.icon ?? null, accent: appearance.accent ?? null,
          favorite: Boolean(scope.favorites[node.key]), pinned: Boolean(scope.pins[node.key]),
          archived: Boolean(archivedEntry), archivedAt: archivedEntry?.archivedAt ?? null,
          lastActivityAt: Math.max(timestampOf(node.updatedAt), timestampOf(scope.recent[node.key])),
          createdAt: node.createdAt ?? null, updatedAt: node.updatedAt ?? null,
          source: node.kind === 'chat' ? 'general_chat' : 'overlay',
        });
      }

      // Canonical projects.
      let projects = [];
      try {
        projects = this.db.prepare('SELECT id, workspace_id, name, status, created_at FROM projects WHERE workspace_id = ? ORDER BY created_at ASC, id ASC').all(wsId);
      } catch { projects = []; }
      const projectIds = projects.map((project) => project.id);
      const aggregates = this.#projectAggregates(wsId, projectIds);
      for (const project of projects) {
        const key = `project:${project.id}`;
        const placement = scope.placements[key];
        const appearance = scope.appearance[key] ?? {};
        const aggregate = aggregates.get(project.id) ?? {};
        const archived = ['archived', 'deleted', 'revoked'].includes(String(project.status ?? ''));
        items.push({
          key, id: project.id, kind: 'project', workspaceId: wsId,
          parentId: placement?.parentId ?? workspaceKey,
          position: placement && Number.isFinite(placement.position) ? placement.position : 1000 + projectIds.indexOf(project.id),
          label: project.name,
          icon: appearance.icon ?? null, accent: appearance.accent ?? null,
          favorite: Boolean(scope.favorites[key]), pinned: Boolean(scope.pins[key]),
          archived, archivedAt: null,
          status: aggregate.status ?? null,
          responsibleParty: aggregate.responsibleParty ?? null,
          scheduledAt: aggregate.scheduledAt ?? null,
          lastActivityAt: aggregate.lastActivityAt ?? timestampOf(project.created_at),
          createdAt: project.created_at ?? null, projectId: project.id,
        });
      }

      // Canonical repositories: never written/deleted by this store.
      let repos = [];
      try {
        repos = this.db.prepare(`SELECT r.id, r.project_id, r.name, r.provider, r.url, r.default_branch
          FROM repositories r JOIN projects p ON p.id = r.project_id WHERE p.workspace_id = ? ORDER BY r.created_at ASC, r.id ASC`).all(wsId);
      } catch { repos = []; }
      repos.forEach((repo, index) => {
        const key = `repo:${repo.id}`;
        const placement = scope.placements[key];
        const appearance = scope.appearance[key] ?? {};
        const archivedEntry = scope.archive[key] ?? null;
        const parentKey = `project:${repo.project_id}`;
        const aggregate = aggregates.get(repo.project_id) ?? {};
        items.push({
          key, id: repo.id, kind: 'repo', workspaceId: wsId,
          parentId: placement?.parentId ?? parentKey,
          position: placement && Number.isFinite(placement.position) ? placement.position : index,
          label: repo.name,
          icon: appearance.icon ?? null, accent: appearance.accent ?? null,
          favorite: Boolean(scope.favorites[key]), pinned: Boolean(scope.pins[key]),
          archived: Boolean(archivedEntry) || ['archived', 'deleted', 'revoked'].includes(String(aggregates.get(repo.project_id)?.projectStatus ?? '')),
          archivedAt: archivedEntry?.archivedAt ?? null,
          status: null, responsibleParty: null,
          lastActivityAt: aggregate.lastActivityAt ?? 0,
          projectId: repo.project_id,
        });
      });

      // Canonical project conversations (chats).
      let conversations = [];
      try {
        conversations = this.db.prepare(`SELECT c.id, c.project_id, c.title, c.pinned, c.archived, c.updated_at, c.last_message_at, c.created_at
          FROM conversations c JOIN projects p ON p.id = c.project_id
          WHERE p.workspace_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at ASC, c.id ASC`).all(wsId);
      } catch { conversations = []; }
      const latestRun = this.#latestRunByConversation(projectIds);
      conversations.forEach((conversation, index) => {
        const key = `chat:${conversation.id}`;
        const placement = scope.placements[key];
        const appearance = scope.appearance[key] ?? {};
        const archivedEntry = scope.archive[key] ?? null;
        const projectArchived = ['archived', 'deleted', 'revoked'].includes(String(aggregates.get(conversation.project_id)?.projectStatus ?? ''));
        const last = Math.max(timestampOf(conversation.last_message_at), timestampOf(conversation.updated_at));
        items.push({
          key, id: conversation.id, kind: 'chat', workspaceId: wsId,
          parentId: placement?.parentId ?? `project:${conversation.project_id}`,
          position: placement && Number.isFinite(placement.position) ? placement.position : index,
          label: conversation.title,
          icon: appearance.icon ?? null, accent: appearance.accent ?? null,
          favorite: Boolean(scope.favorites[key]),
          pinned: Number(conversation.pinned) === 1 || Boolean(scope.pins[key]),
          archived: Number(conversation.archived) === 1 || Boolean(archivedEntry) || projectArchived,
          archivedAt: archivedEntry?.archivedAt ?? null,
          status: normalizeTreeStatus(latestRun.get(conversation.id) ?? null),
          responsibleParty: null,
          lastActivityAt: Math.max(last, timestampOf(scope.recent[key])),
          createdAt: conversation.created_at ?? null, updatedAt: conversation.updated_at ?? null,
          projectId: conversation.project_id,
          source: 'conversation',
        });
      });
    }
    return trashed.size ? items.filter((item) => !trashed.has(item.key)) : items;
  }

  #projectAggregates(workspaceId, projectIds) {
    const out = new Map();
    if (!Array.isArray(projectIds) || !projectIds.length) return out;
    const aggregate = (id) => {
      if (!out.has(id)) out.set(id, { runCounts: {}, goalCounts: {}, openActions: 0, nextScheduledAt: null, lastActivityAt: 0, projectStatus: null });
      return out.get(id);
    };
    const ph = placeholderList(projectIds.length);
    try {
      const projectRows = this.db.prepare(`SELECT id, status, created_at FROM projects WHERE workspace_id = ? AND id IN (${ph})`).all(workspaceId, ...projectIds);
      for (const row of projectRows) {
        const entry = aggregate(row.id);
        entry.projectStatus = String(row.status ?? '');
        entry.lastActivityAt = timestampOf(row.created_at);
      }
    } catch { /* ignore */ }
    try {
      const rows = this.db.prepare(`SELECT project_id, status, COUNT(*) AS c FROM prompt_runs WHERE project_id IN (${ph}) GROUP BY project_id, status`).all(...projectIds);
      for (const row of rows) {
        const entry = aggregate(row.project_id);
        entry.runCounts[row.status] = Number(row.c);
      }
    } catch { /* ignore */ }
    try {
      const rows = this.db.prepare(`SELECT project_id, MAX(COALESCE(completed_at, started_at, created_at)) AS m FROM prompt_runs WHERE project_id IN (${ph}) GROUP BY project_id`).all(...projectIds);
      for (const row of rows) aggregate(row.project_id).lastActivityAt = Math.max(aggregate(row.project_id).lastActivityAt, timestampOf(row.m));
    } catch { /* ignore */ }
    try {
      const rows = this.db.prepare(`SELECT project_id, state, COUNT(*) AS c FROM goals WHERE workspace_id = ? AND project_id IN (${ph}) AND state NOT IN ('archived','deleted') GROUP BY project_id, state`).all(workspaceId, ...projectIds);
      for (const row of rows) {
        const entry = aggregate(row.project_id);
        entry.goalCounts[row.state] = Number(row.c);
      }
    } catch { /* ignore */ }
    try {
      const rows = this.db.prepare(`SELECT project_id, COUNT(*) AS c FROM action_items WHERE status = 'open' AND project_id IN (${ph}) GROUP BY project_id`).all(...projectIds);
      for (const row of rows) aggregate(row.project_id).openActions = Number(row.c);
    } catch { /* ignore */ }
    try {
      const rows = this.db.prepare(`SELECT s.project_id AS project_id, MIN(o.scheduled_for) AS next_at
        FROM schedules s JOIN schedule_occurrences o ON o.schedule_id = s.id
        WHERE s.workspace_id = ? AND s.deleted_at IS NULL AND s.state = 'active' AND o.status IN ('pending','queued')
          AND s.project_id IN (${ph}) GROUP BY s.project_id`).all(workspaceId, ...projectIds);
      for (const row of rows) aggregate(row.project_id).nextScheduledAt = row.next_at ?? null;
    } catch { /* ignore */ }
    try {
      const rows = this.db.prepare(`SELECT project_id, MAX(COALESCE(last_message_at, updated_at)) AS m FROM conversations WHERE project_id IN (${ph}) GROUP BY project_id`).all(...projectIds);
      for (const row of rows) aggregate(row.project_id).lastActivityAt = Math.max(aggregate(row.project_id).lastActivityAt, timestampOf(row.m));
    } catch { /* ignore */ }
    for (const [id, entry] of out) {
      const status = this.#deriveProjectStatus(entry);
      entry.status = status.status;
      entry.responsibleParty = status.responsibleParty;
      entry.scheduledAt = entry.nextScheduledAt;
      out.set(id, entry);
    }
    return out;
  }

  #deriveProjectStatus(entry) {
    const present = new Set();
    for (const [status, count] of Object.entries(entry.runCounts ?? {})) {
      if (!count) continue;
      const mapped = normalizeTreeStatus(status);
      if (mapped) present.add(mapped);
    }
    for (const [state, count] of Object.entries(entry.goalCounts ?? {})) {
      if (!count) continue;
      const mapped = normalizeTreeStatus(state);
      if (mapped) present.add(mapped);
    }
    if (entry.openActions > 0) present.add('action_needed');
    let status = null;
    for (const candidate of ['action_needed', 'blocked', 'in_progress', 'paused', 'pending', 'done']) {
      if (present.has(candidate)) { status = candidate; break; }
    }
    let responsibleParty = null;
    if (status === 'action_needed') responsibleParty = 'You';
    return { status, responsibleParty };
  }

  #latestRunByConversation(projectIds) {
    const out = new Map();
    if (!Array.isArray(projectIds) || !projectIds.length) return out;
    try {
      const rows = this.db.prepare(`SELECT conversation_id, status FROM prompt_runs
        WHERE project_id IN (${placeholderList(projectIds.length)}) AND conversation_id IS NOT NULL
        ORDER BY created_at DESC, rowid DESC`).all(...projectIds);
      for (const row of rows) if (!out.has(row.conversation_id)) out.set(row.conversation_id, row.status);
    } catch { /* ignore */ }
    return out;
  }

  #overlayView(node, scope) {
    const appearance = scope.appearance[node.key] ?? {};
    return {
      key: node.key, id: node.id, kind: node.kind, workspaceId: node.workspaceId,
      parentId: node.parentId, label: node.label, position: node.position,
      icon: appearance.icon ?? null, accent: appearance.accent ?? null,
      createdAt: node.createdAt ?? null, updatedAt: node.updatedAt ?? null,
    };
  }

  #nextPosition(items, parentId) {
    let max = -1;
    for (const item of items) if (item.parentId === parentId && Number.isFinite(item.position)) max = Math.max(max, item.position);
    return max + 1;
  }

  #assertUniqueSiblingLabel(items, { parentId, kind, label, ignoreKey = null }) {
    if (!UNIQUE_LABEL_KINDS.has(kind)) return;
    const wanted = labelKey(label);
    const duplicate = items.find((item) => item.key !== ignoreKey && item.parentId === parentId
      && item.kind === kind && labelKey(item.label) === wanted);
    if (duplicate) {
      fail('workspace-tree/duplicate-name', `a sibling named "${label}" already exists in the target`, 409,
        { parentId, kind, label, duplicateKey: duplicate.key });
    }
  }

  #hasAncestor(byKey, key, ancestorKey) {
    let cursor = byKey.get(key)?.parentId ?? null;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      if (cursor === ancestorKey) return true;
      seen.add(cursor);
      cursor = byKey.get(cursor)?.parentId ?? null;
    }
    return false;
  }

  #ancestorArchived(byKey, key) {
    let cursor = byKey.get(key)?.parentId ?? null;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const parent = byKey.get(cursor);
      if (!parent) return false;
      if (parent.archived) return true;
      cursor = parent.parentId ?? null;
    }
    return false;
  }

  #itemIsArchived(byKey, key, workspaceArchived) {
    if (workspaceArchived) return true;
    let cursor = key;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const item = byKey.get(cursor);
      if (!item) return false;
      if (item.archived) return true;
      cursor = item.parentId ?? null;
    }
    return false;
  }

  #isCanonicalConversation(id) {
    try {
      return Boolean(this.db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(id));
    } catch { return false; }
  }

  #moveProjectRelationships(owner, projectId, fromWorkspaceId, toWorkspaceId, items) {
    // Clear old-workspace placements for the project's chats/repos: canonical
    // project_id now carries them, and the old folder placement is gone.
    const sourceScope = this.#scope(owner, fromWorkspaceId);
    const targetScope = this.#scope(owner, toWorkspaceId);
    for (const item of items) {
      if (item.projectId === projectId && item.key !== `project:${projectId}`) {
        delete sourceScope.placements[item.key];
      }
    }
    // Move the project's own overlay metadata (appearance, favorites, pins) is
    // intentionally kept in the source scope: those maps are keyed by item key
    // and reads look in the item's current workspace scope, so re-seed them.
    const movedKeys = [
      `project:${projectId}`,
      ...items.filter((item) => item.projectId === projectId && item.key !== `project:${projectId}`).map((item) => item.key),
    ];
    for (const key of movedKeys) {
      for (const field of ['appearance', 'favorites', 'pins', 'archive']) {
        if (owns(sourceScope[field], key)) {
          targetScope[field][key] = sourceScope[field][key];
          delete sourceScope[field][key];
        }
      }
    }
  }

  #propagateWorkspace(owner, fromWorkspaceId, toWorkspaceId, rootKey) {
    const sourceScope = this.#scope(owner, fromWorkspaceId);
    const targetScope = this.#scope(owner, toWorkspaceId);
    const nodes = Object.values(sourceScope.nodes);
    const byKey = new Map(nodes.map((node) => [node.key, node]));
    const walk = (parentKey) => {
      for (const node of nodes) {
        if (node.parentId !== parentKey) continue;
        delete sourceScope.nodes[node.key];
        node.workspaceId = toWorkspaceId;
        targetScope.nodes[node.key] = node;
        for (const field of ['appearance', 'favorites', 'pins', 'archive']) {
          if (owns(sourceScope[field], node.key)) {
            targetScope[field][node.key] = sourceScope[field][node.key];
            delete sourceScope[field][node.key];
          }
        }
        walk(node.key);
      }
    };
    walk(rootKey);
    void byKey;
  }

  // -------------------------------------------------------------------------
  // Internal: flags, archive application, impact
  // -------------------------------------------------------------------------

  #setFlag(input, which) {
    const options = this.#input(input);
    const actor = this.#requireActor(options.actorId);
    const workspace = this.#requireWorkspace(actor.id, options.workspaceId);
    return this.#withOwnerWrite(actor.id, options.expectedRevision, (owner, at) => {
      const items = this.#buildItems(owner, [workspace]);
      const byKey = new Map(items.map((item) => [item.key, item]));
      const item = this.#requireItem(byKey, options.key, workspace.id);
      const scope = this.#scope(owner, workspace.id);
      const flag = which === 'pin' ? options.pinned !== false : options.favorite !== false;
      if (item.kind === 'chat' && which === 'pin' && !scope.nodes[item.key]) {
        this.db.prepare('UPDATE conversations SET pinned = ?, updated_at = ? WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)')
          .run(flag ? 1 : 0, at, item.id, workspace.id);
        if (!flag) delete scope.pins[item.key];
      } else {
        const map = which === 'pin' ? scope.pins : scope.favorites;
        if (flag) map[item.key] = at;
        else delete map[item.key];
      }
      this.#recordAudit(owner, {
        at, actorId: actor.id, action: `${which}${flag ? 'On' : 'Off'}`, workspaceId: workspace.id, key: item.key, decision: null,
      });
      return { key: item.key, [which]: flag, revision: owner.revision + 1 };
    });
  }

  #applyArchive(owner, actorId, workspace, item, at, decision = null) {
    const scope = this.#scope(owner, workspace.id);
    if (item.kind === 'workspace') {
      this.#lifecycle().archive({ ownerId: actorId, workspaceId: workspace.id });
    } else if (item.kind === 'project') {
      this.db.prepare("UPDATE projects SET status = 'archived' WHERE id = ? AND workspace_id = ?").run(item.id, workspace.id);
    } else if (item.kind === 'chat' && !scope.nodes[item.key]) {
      this.db.prepare('UPDATE conversations SET archived = 1, updated_at = ? WHERE id = ? AND project_id IN (SELECT id FROM projects WHERE workspace_id = ?)')
        .run(at, item.id, workspace.id);
    } else {
      scope.archive[item.key] = { archivedAt: at, archivedBy: actorId };
    }
    this.#recordAudit(owner, {
      at, actorId, action: 'archive', workspaceId: workspace.id, key: item.key,
      decision: typeof decision === 'string' ? decision : null,
    });
    return { key: item.key, archived: true, alreadyArchived: false, activeWork: decision ?? null, revision: owner.revision + 1 };
  }

  #requireImpactToken(owner, { actorId, workspaceId, key, action, targetWorkspaceId = null, impactToken, activeWork }) {
    const storedRevision = Number.isInteger(owner.revision) ? owner.revision : 0;
    const expected = this.#impactToken(actorId, workspaceId, key, action, targetWorkspaceId, storedRevision);
    if (typeof impactToken !== 'string' || impactToken !== expected) {
      fail('workspace-tree/impact-acknowledgement-required',
        'call previewImpact for this revision and pass its token before this operation', 409,
        { action, key, expectedRevision: storedRevision });
    }
    const workspaces = this.#accessibleWorkspaces(actorId).filter((entry) => entry.id === workspaceId || entry.id === targetWorkspaceId);
    const items = this.#buildItems(owner, this.#uniqueWorkspaces(workspaces));
    const byKey = new Map(items.map((item) => [item.key, item]));
    const item = byKey.get(key);
    const workspace = workspaces.find((entry) => entry.id === workspaceId);
    if (!item || !workspace) fail('workspace-tree/item-not-found', 'item not found in this workspace', 404, { key, workspaceId });
    const counts = this.#impactCounts(owner, items, byKey, workspace, item);
    const total = counts.activeWork?.total ?? 0;
    let accepted = null;
    if (total > 0) {
      const decision = isRecord(activeWork) ? activeWork.decision : (typeof activeWork === 'string' ? activeWork : null);
      if (!decision) {
        fail('workspace-tree/active-work-decision-required',
          'this item has active work; pass activeWork: { decision: "keep" } to continue (existing work keeps running, new work is blocked)', 409,
          { choices: WORKSPACE_TREE_ACTIVE_WORK_DECISIONS.slice(), activeRuns: counts.activeRuns, activeSchedules: counts.activeWork.activeSchedules });
      }
      if (!WORKSPACE_TREE_ACTIVE_WORK_DECISIONS.includes(decision)) {
        fail('workspace-tree/active-work-decision-unsupported',
          'only the explicit "keep" decision is wired in this slice; pause/stop is planned for the runtime slice', 400,
          { choices: WORKSPACE_TREE_ACTIVE_WORK_DECISIONS.slice(), decision });
      }
      accepted = decision;
    }
    return accepted;
  }

  #impactToken(actorId, workspaceId, key, action, targetWorkspaceId, revision) {
    return createHash('sha256')
      .update(JSON.stringify([actorId, workspaceId, key, action, targetWorkspaceId ?? null, revision]))
      .digest('hex').slice(0, 24);
  }

  #impactCounts(owner, items, byKey, workspace, item) {
    const closure = new Set([item.key]);
    // Descendants first (parent chain over the live items).
    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of items) {
        if (closure.has(entry.key)) continue;
        if (entry.parentId && closure.has(entry.parentId)) { closure.add(entry.key); changed = true; }
      }
    }
    // Canonical project relations: chats/repos belong to their project even
    // when they have been placed in a folder.
    if (item.kind === 'project') {
      for (const entry of items) if (entry.projectId === item.id) closure.add(entry.key);
    }
    const included = items.filter((entry) => closure.has(entry.key));
    const projectIds = [...new Set(included.filter((entry) => entry.kind === 'project').map((entry) => entry.id))];
    const conversationIds = included.filter((entry) => entry.kind === 'chat' && this.#isCanonicalConversation(entry.id)).map((entry) => entry.id);
    const includesWorkspace = item.kind === 'workspace';

    let runs = [];
    try {
      if (includesWorkspace) {
        runs = this.db.prepare(`SELECT id, project_id, conversation_id, status FROM prompt_runs WHERE project_id IN (SELECT id FROM projects WHERE workspace_id = ?)`).all(workspace.id);
      } else if (projectIds.length) {
        runs = this.db.prepare(`SELECT id, project_id, conversation_id, status FROM prompt_runs WHERE project_id IN (${placeholderList(projectIds.length)})`).all(...projectIds);
        if (!includesWorkspace) {
          // Scope to conversations when the target is a single chat.
          if (item.kind === 'chat' && conversationIds.length === 1) {
            runs = runs.filter((run) => run.conversation_id === conversationIds[0]);
          }
        }
      } else if (conversationIds.length) {
        runs = this.db.prepare(`SELECT id, project_id, conversation_id, status FROM prompt_runs WHERE conversation_id IN (${placeholderList(conversationIds.length)})`).all(...conversationIds);
      }
    } catch { runs = []; }
    const activeRunRows = runs.filter((run) => ['running', 'queued'].includes(run.status));
    const runningRuns = activeRunRows.filter((run) => run.status === 'running').length;
    const queuedRuns = activeRunRows.filter((run) => run.status === 'queued').length;

    let schedules = [];
    try {
      if (includesWorkspace) {
        schedules = this.db.prepare('SELECT id, project_id, state FROM schedules WHERE workspace_id = ? AND deleted_at IS NULL').all(workspace.id);
      } else if (projectIds.length) {
        schedules = this.db.prepare(`SELECT id, project_id, state FROM schedules WHERE workspace_id = ? AND deleted_at IS NULL AND project_id IN (${placeholderList(projectIds.length)})`).all(workspace.id, ...projectIds);
      }
    } catch { schedules = []; }
    const activeSchedules = schedules.filter((schedule) => schedule.state === 'active').length;

    let history = runs.length;
    try {
      if (includesWorkspace && !projectIds.length) {
        const row = this.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id IN (SELECT id FROM projects WHERE workspace_id = ?)').get(workspace.id);
        history = Number(row?.c ?? 0);
      }
    } catch { /* ignore */ }

    let memory = 0;
    try {
      const clauses = [];
      const args = [];
      if (projectIds.length) { clauses.push(`project_id IN (${placeholderList(projectIds.length)})`); args.push(...projectIds); }
      if (conversationIds.length) { clauses.push(`(scope = 'conversation' AND scope_ref IN (${placeholderList(conversationIds.length)}))`); args.push(...conversationIds); }
      if (includesWorkspace) { clauses.push("(scope = 'workspace' AND scope_ref = ?)"); args.push(workspace.id); }
      if (clauses.length) {
        const row = this.db.prepare(`SELECT COUNT(*) AS c FROM memory_entries WHERE (${clauses.join(' OR ')})`).get(...args);
        memory = Number(row?.c ?? 0);
      }
    } catch { memory = 0; }

    let permissions = 0;
    try {
      if (projectIds.length) {
        const row = this.db.prepare(`SELECT COUNT(*) AS c FROM permission_grants WHERE revoked_at IS NULL AND project_id IN (${placeholderList(projectIds.length)})`).get(...projectIds);
        permissions = Number(row?.c ?? 0);
      }
    } catch { permissions = 0; }

    let dependencies = 0;
    try {
      if (projectIds.length) {
        const rows = this.db.prepare(`SELECT id FROM goals WHERE project_id IN (${placeholderList(projectIds.length)})`).all(...projectIds);
        const goalIds = rows.map((row) => row.id);
        if (goalIds.length) {
          const ph = placeholderList(goalIds.length);
          const row = this.db.prepare(`SELECT COUNT(*) AS c FROM goal_dependencies WHERE goal_id IN (${ph}) OR depends_on_goal_id IN (${ph})`).get(...goalIds, ...goalIds);
          dependencies += Number(row?.c ?? 0);
        }
      }
    } catch { /* ignore */ }
    try {
      if (projectIds.length) {
        const rows = this.db.prepare(`SELECT id FROM work_items WHERE project_id IN (${placeholderList(projectIds.length)})`).all(...projectIds);
        const workIds = rows.map((row) => row.id);
        if (workIds.length) {
          const ph = placeholderList(workIds.length);
          const row = this.db.prepare(`SELECT COUNT(*) AS c FROM work_item_deps WHERE work_item_id IN (${ph}) OR depends_on_id IN (${ph})`).get(...workIds, ...workIds);
          dependencies += Number(row?.c ?? 0);
        }
      }
    } catch { /* ignore */ }

    return {
      activeRuns: activeRunRows.length,
      schedules: schedules.length,
      history,
      memory,
      permissions,
      dependencies,
      activeWork: { runningRuns, queuedRuns, activeSchedules, total: activeRunRows.length + activeSchedules },
    };
  }

  #trashClosure(items, byKey, item) {
    const closure = new Set([item.key]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of items) {
        if (closure.has(entry.key)) continue;
        if (entry.parentId && closure.has(entry.parentId)) { closure.add(entry.key); changed = true; }
        if (item.kind === 'project' && entry.projectId === item.id) { closure.add(entry.key); changed = true; }
      }
    }
    // Fill any gap for relationship-only members (conversations placed in folders).
    for (const entry of items) if (entry.projectId && closure.has(`project:${entry.projectId}`)) closure.add(entry.key);
    return [...closure];
  }
}

function workspaceChangedForAny(planned, original) {
  const before = new Map(original.map((entry) => [entry.key, entry.workspaceId]));
  return planned.some((entry) => before.has(entry.key) && before.get(entry.key) !== entry.workspaceId);
}
