// Prompt destination archive boundary.
//
// The workspace tree stores archive state in three places:
//   * canonical projects.status ('archived' / 'deleted' / 'revoked');
//   * canonical conversations.archived (project chats);
//   * overlay markers under workforce_settings('workspace_tree_v1') for
//     folders, general chats and project conversations (owner-scoped), plus
//     workforce_settings('workspace_lifecycle_v1') for whole workspaces.
//
// Prompt creation and dispatch must consult ALL of them. This module is the
// single pure-ish DB reader used by the prompt queue and the scheduler so a
// client-only guard can never be bypassed by a direct API call.
//
// The overlay is owner-scoped: only the initiating user's tree can hide a
// destination behind an archived folder. Canonical project/workspace/conversation
// archive markers apply to everyone. A missing / malformed setting is treated
// as "no overlay archive" (same fail-open read as the tree's own read side)
// rather than breaking unrelated prompts.

import { WORKSPACE_LIFECYCLE_STATE_KEY } from './workspaceLifecycle.js';

export const PROMPT_DESTINATION_ARCHIVED_CODE = 'queue/destination-archived';
export const WORKSPACE_TREE_ARCHIVE_STATE_KEY = 'workspace_tree_v1';

const ARCHIVED_PROJECT_STATUSES = new Set(['archived', 'deleted', 'revoked']);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function readJsonSetting(db, key) {
  try {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
    if (!row || typeof row.value_json !== 'string') return null;
    const parsed = JSON.parse(row.value_json);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Extract the verified initiating user id persisted on a prompt execution context. */
export function promptInitiatingUserId(contextJson) {
  try {
    const parsed = typeof contextJson === 'string' ? JSON.parse(contextJson) : contextJson;
    if (isRecord(parsed) && typeof parsed.initiatingUserId === 'string' && parsed.initiatingUserId) {
      return parsed.initiatingUserId;
    }
  } catch { /* legacy / malformed context: no overlay actor */ }
  return null;
}

function archiveReasonForKey(key) {
  if (key.startsWith('chat:')) return 'conversation';
  if (key.startsWith('project:')) return 'project';
  return 'folder';
}

/**
 * Inspect whether a prompt destination is archived.
 *
 * @param {object} db SQLite handle exposing prepare().
 * @param {object} input
 * @param {string} input.projectId Explicit destination project.
 * @param {string|null} [input.conversationId] Explicit destination conversation.
 * @param {string|null} [input.actorId] Verified initiating user (for overlay state).
 * @returns {{archived: boolean, code: string|null, reason: string|null, key: string|null,
 *   message: string|null, destination: object}}
 */
export function promptDestinationArchiveState(db, {
  projectId,
  conversationId = null,
  actorId = null,
} = {}) {
  const result = {
    archived: false, code: null, reason: null, key: null, message: null,
    destination: {
      projectId: typeof projectId === 'string' ? projectId : null,
      workspaceId: null,
      conversationId: typeof conversationId === 'string' && conversationId ? conversationId : null,
      key: null,
    },
  };
  if (typeof projectId !== 'string' || !projectId || !db || typeof db.prepare !== 'function') return result;

  let project = null;
  try { project = db.prepare('SELECT id, workspace_id, status FROM projects WHERE id = ?').get(projectId) ?? null; } catch { project = null; }
  if (!project) return result;
  const workspaceId = typeof project.workspace_id === 'string' ? project.workspace_id : null;
  result.destination.workspaceId = workspaceId;

  const blocked = (reason, key) => ({
    archived: true,
    code: PROMPT_DESTINATION_ARCHIVED_CODE,
    reason,
    key,
    message: 'the destination is archived; restore it before creating or dispatching work',
    destination: { ...result.destination, key },
  });

  if (ARCHIVED_PROJECT_STATUSES.has(String(project.status ?? '').toLowerCase())) {
    return blocked('project', `project:${project.id}`);
  }

  const lifecycle = workspaceId ? readJsonSetting(db, WORKSPACE_LIFECYCLE_STATE_KEY) : null;
  if (workspaceId && isRecord(lifecycle?.archived) && owns(lifecycle.archived, workspaceId)) {
    return blocked('workspace', `workspace:${workspaceId}`);
  }

  let conversation = null;
  if (result.destination.conversationId) {
    try {
      conversation = db.prepare('SELECT id, project_id, archived FROM conversations WHERE id = ?')
        .get(result.destination.conversationId) ?? null;
    } catch { conversation = null; }
    // A conversation owned by another project is rejected by the caller's
    // explicit-project validation; it is not this destination's archive state.
    if (conversation && conversation.project_id === projectId && Number(conversation.archived) === 1) {
      return blocked('conversation', `chat:${conversation.id}`);
    }
  }

  if (actorId && workspaceId) {
    const tree = readJsonSetting(db, WORKSPACE_TREE_ARCHIVE_STATE_KEY);
    const owner = tree && isRecord(tree.owners) ? tree.owners[actorId] : null;
    const scope = owner && isRecord(owner.scopes) ? owner.scopes[workspaceId] : null;
    if (isRecord(scope)) {
      const nodes = isRecord(scope.nodes) ? scope.nodes : {};
      const placements = isRecord(scope.placements) ? scope.placements : {};
      const archive = isRecord(scope.archive) ? scope.archive : {};
      const parentOf = (key) => {
        const node = nodes[key];
        if (isRecord(node) && typeof node.parentId === 'string' && node.parentId) return node.parentId;
        const placement = placements[key];
        if (isRecord(placement) && typeof placement.parentId === 'string' && placement.parentId) return placement.parentId;
        if (key.startsWith('project:')) return `workspace:${workspaceId}`;
        if (key.startsWith('chat:') && conversation && conversation.project_id === projectId) return `project:${projectId}`;
        return null;
      };
      const archivedAncestorKey = (startKey) => {
        let cursor = startKey;
        const seen = new Set();
        while (cursor && !seen.has(cursor)) {
          seen.add(cursor);
          if (owns(archive, cursor)) return cursor;
          if (cursor.startsWith('workspace:')) return null;
          cursor = parentOf(cursor);
        }
        return null;
      };
      const projectArchivedBy = archivedAncestorKey(`project:${projectId}`);
      if (projectArchivedBy) return blocked(archiveReasonForKey(projectArchivedBy), projectArchivedBy);
      if (result.destination.conversationId) {
        const chatKey = `chat:${result.destination.conversationId}`;
        const existsInTree = owns(nodes, chatKey) || (conversation && conversation.project_id === projectId);
        if (existsInTree) {
          const chatArchivedBy = archivedAncestorKey(chatKey);
          if (chatArchivedBy) return blocked(archiveReasonForKey(chatArchivedBy), chatArchivedBy);
        }
      }
    }
  }

  return result;
}
