// V7-A1-06 — unified workspace tree, first slice (pure, browser-safe model).
//
// One tree over everything a window can open:
//   workspace (root)
//     ├─ general chat (no repo, no project)
//     ├─ folder ─ folder ─ general chat
//     ├─ project ─ repo, repo, …
//     │     ├─ folder ─ chat (conversation)
//     │     └─ chat (conversation)
//     └─ project … (a project can own several repositories)
//
// This module performs no I/O, reads no globals and writes no storage. It
// consumes a normalized *snapshot* (built by workspaceTreeStore.js on the
// server from canonical tables + the single `workspace_tree_v1` overlay) and
// returns deeply frozen, JSON-serializable views.
//
// Deliberate invariants:
//   * expansion and selection are independent window state. Toggling a folder
//     never changes selection and selecting a hidden node never expands its
//     ancestors.
//   * every window owns its workspace scope, mode, selection, expansion and
//     preferences. Enabled modes are a user setting and are never rewritten
//     because a window asks for, or currently is in, another mode.
//   * pins are references, aggregated once per item key even when the same
//     reference is pinned more than once.
//   * smart views are derived from real item status, never from hand-written
//     counters.
//   * a move never creates a cycle and never duplicates a sibling target.
//   * an archived node is read-only and its subtree is not writable.

export const WORKSPACE_TREE_MODEL_VERSION = 1;
export const WORKSPACE_TREE_STATE_VERSION = 1;
export const WORKSPACE_TREE_STATE_KEY = 'workspace_tree_v1';
export const WORKSPACE_TREE_MAX_DEPTH = 12;
export const WORKSPACE_TREE_MAX_LABEL = 160;
export const WORKSPACE_TREE_RECENT_LIMIT = 20;
export const WORKSPACE_TREE_SEARCH_MAX = 120;
export const WORKSPACE_TREE_SEARCH_LIMIT = 50;
export const WORKSPACE_TREE_MODES = Object.freeze(['chat', 'code', 'game']);
export const WORKSPACE_TREE_KINDS = Object.freeze(['workspace', 'project', 'repo', 'folder', 'chat']);
export const WORKSPACE_TREE_ACTIVE_WORK_DECISIONS = Object.freeze(['keep']);

export class WorkspaceTreeModelError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WorkspaceTreeModelError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => {
  throw new WorkspaceTreeModelError(code, message, status, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanId = (value) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
};
const cleanText = (value, fallback = '', maxLength = WORKSPACE_TREE_MAX_LABEL) => {
  if (typeof value !== 'string') return fallback;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  return clean.length > maxLength ? clean.slice(0, maxLength) : clean;
};

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const LABEL_CACHE = new Map();
function labelKey(value) {
  const raw = String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (LABEL_CACHE.has(raw)) return LABEL_CACHE.get(raw);
  if (LABEL_CACHE.size > 500) LABEL_CACHE.clear();
  LABEL_CACHE.set(raw, raw);
  return raw;
}

// ---------------------------------------------------------------------------
// Status: one representation for text, colour and icon.
// ---------------------------------------------------------------------------

export const TREE_STATUS_META = Object.freeze({
  in_progress: Object.freeze({ id: 'in_progress', text: 'In Progress', color: 'blue', icon: 'loader-circle', token: '--tree-status-in-progress' }),
  done: Object.freeze({ id: 'done', text: 'Done', color: 'green', icon: 'circle-check', token: '--tree-status-done' }),
  blocked: Object.freeze({ id: 'blocked', text: 'Blocked', color: 'red', icon: 'circle-slash', token: '--tree-status-blocked' }),
  pending: Object.freeze({ id: 'pending', text: 'Pending', color: 'grey', icon: 'circle-dashed', token: '--tree-status-pending' }),
  action_needed: Object.freeze({ id: 'action_needed', text: 'Action needed', color: 'orange', icon: 'hand', token: '--tree-status-action-needed' }),
  paused: Object.freeze({ id: 'paused', text: 'Paused', color: 'violet', icon: 'pause-circle', token: '--tree-status-paused' }),
});

export const TREE_STATUS_LEGEND = Object.freeze(
  Object.values(TREE_STATUS_META).map(({ id, text, color, icon, token }) => Object.freeze({ id, text, color, icon, token })),
);

const STATUS_ALIASES = Object.freeze({
  in_progress: 'in_progress', 'in-progress': 'in_progress', inprogress: 'in_progress',
  running: 'in_progress', active: 'in_progress', verifying: 'in_progress', executing: 'in_progress',
  done: 'done', completed: 'done', complete: 'done', succeeded: 'done', verified: 'done',
  blocked: 'blocked', failed: 'blocked', error: 'blocked',
  pending: 'pending', queued: 'pending', waiting: 'pending', not_started: 'pending', draft: 'pending', scheduled: 'pending',
  action_needed: 'action_needed', 'action-needed': 'action_needed', action_required: 'action_needed', needs_action: 'action_needed',
  paused: 'paused', pausing: 'paused', on_hold: 'paused', hold: 'paused',
});

/** Map any canonical state spelling to one of the six user-facing status ids. */
export function normalizeTreeStatus(value) {
  if (typeof value !== 'string') return null;
  return STATUS_ALIASES[value.trim().toLowerCase()] ?? null;
}

/**
 * Colour + text + icon in one value. `responsibleParty` is included only for
 * `action_needed` and only when the caller knows it — never invented.
 */
export function treeStatusView(status, { responsibleParty = null } = {}) {
  const id = normalizeTreeStatus(status);
  if (!id) return null;
  const meta = TREE_STATUS_META[id];
  const party = cleanText(responsibleParty, '', 80);
  const view = {
    id,
    text: meta.text,
    color: meta.color,
    icon: meta.icon,
    token: meta.token,
    ariaLabel: meta.text,
  };
  if (id === 'action_needed' && party) {
    view.responsibleParty = party;
    view.ariaLabel = `${meta.text} — responsible: ${party}`;
  }
  return Object.freeze(view);
}

// ---------------------------------------------------------------------------
// Smart views
// ---------------------------------------------------------------------------

export const SMART_VIEWS = Object.freeze([
  Object.freeze({ id: 'all_workspaces', label: 'All Workspaces' }),
  Object.freeze({ id: 'recent', label: 'Recent' }),
  Object.freeze({ id: 'running_now', label: 'Running Now' }),
  Object.freeze({ id: 'needs_attention', label: 'Needs My Attention' }),
  Object.freeze({ id: 'blocked', label: 'Blocked' }),
  Object.freeze({ id: 'favorites', label: 'Favorites' }),
  Object.freeze({ id: 'scheduled', label: 'Scheduled' }),
  Object.freeze({ id: 'archived', label: 'Archived' }),
]);
export const SMART_VIEW_IDS = Object.freeze(SMART_VIEWS.map((view) => view.id));

const SMART_VIEW_KINDS = new Set(['project', 'repo', 'chat']);

/**
 * The persisted view is one of the eight smart views (the tree is the same
 * `all_workspaces` view without the flat list). Unknown/legacy values fall
 * back to All Workspaces so an older overlay never breaks a window.
 */
export function normalizeTreeView(value) {
  if (value === 'tree') return 'all_workspaces';
  return SMART_VIEW_IDS.includes(value) ? value : 'all_workspaces';
}

/**
 * One-line search text: no control characters, collapsed spaces, bounded to
 * WORKSPACE_TREE_SEARCH_MAX Unicode code points (never split a surrogate pair).
 */
export function normalizeTreeSearchQuery(value) {
  if (typeof value !== 'string') return '';
  const collapsed = value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(collapsed).slice(0, WORKSPACE_TREE_SEARCH_MAX).join('').trim();
}

// ---------------------------------------------------------------------------
// Modes, preferences, windows
// ---------------------------------------------------------------------------

export function normalizeTreeEnabledModes(value) {
  if (!Array.isArray(value)) return WORKSPACE_TREE_MODES.slice();
  const picked = new Set();
  for (const item of value) {
    if (typeof item === 'string' && WORKSPACE_TREE_MODES.includes(item)) picked.add(item);
  }
  return WORKSPACE_TREE_MODES.filter((mode) => picked.has(mode));
}

export const DEFAULT_TREE_PREFERENCES = deepFreeze({
  density: 'comfortable',
  showStatusLabels: true,
  showItemCounts: true,
  confirmDestructiveActions: true,
});

export function normalizeTreePreferences(input) {
  const source = isRecord(input) ? input : {};
  return {
    density: source.density === 'compact' ? 'compact' : 'comfortable',
    showStatusLabels: typeof source.showStatusLabels === 'boolean' ? source.showStatusLabels : true,
    showItemCounts: typeof source.showItemCounts === 'boolean' ? source.showItemCounts : true,
    confirmDestructiveActions: typeof source.confirmDestructiveActions === 'boolean' ? source.confirmDestructiveActions : true,
  };
}

/** Shape one window's independent state. Unknown/absent fields fall back to safe defaults. */
export function normalizeTreeWindow(input, { windowId: fallbackWindowId = 'main' } = {}) {
  const source = isRecord(input) ? input : {};
  const expanded = Array.isArray(source.expandedIds) ? source.expandedIds.map(cleanId).filter(Boolean) : [];
  return {
    windowId: cleanId(source.windowId) ?? cleanId(fallbackWindowId) ?? 'main',
    workspaceId: cleanId(source.workspaceId) ?? null,
    mode: WORKSPACE_TREE_MODES.includes(source.mode) ? source.mode : 'chat',
    view: normalizeTreeView(source.view),
    searchQuery: normalizeTreeSearchQuery(source.searchQuery),
    selection: { selectedId: cleanId(source.selection?.selectedId) ?? null },
    expandedIds: [...new Set(expanded)],
    preferences: normalizeTreePreferences(source.preferences),
  };
}

export function normalizeTreeWindows(input) {
  const out = {};
  if (Array.isArray(input)) {
    for (const raw of input) {
      const window = normalizeTreeWindow(raw);
      out[window.windowId] = window;
    }
  } else if (isRecord(input)) {
    for (const [windowId, raw] of Object.entries(input)) {
      const window = normalizeTreeWindow({ ...(isRecord(raw) ? raw : {}), windowId });
      out[window.windowId] = window;
    }
  }
  return out;
}

/**
 * Immutable window update. `enabledModes` is consulted, never changed: asking
 * for a mode the user disabled is rejected instead of silently flipping the
 * user's setting. Switching one window never touches another window.
 */
export function updateTreeWindow(windows, windowId, patch = {}, { enabledModes } = {}) {
  const id = cleanId(windowId);
  if (!id) fail('workspace-tree/invalid-window', 'windowId is required', 400, { field: 'windowId' });
  if (!isRecord(patch)) fail('workspace-tree/invalid-input', 'patch object is required', 400);
  const current = normalizeTreeWindows(windows);
  const window = current[id] ?? normalizeTreeWindow({ windowId: id });
  const next = {
    ...window,
    selection: { ...window.selection },
    expandedIds: [...window.expandedIds],
    preferences: { ...window.preferences },
  };
  if ('mode' in patch) {
    if (!WORKSPACE_TREE_MODES.includes(patch.mode)) {
      fail('workspace-tree/invalid-mode', `mode must be one of ${WORKSPACE_TREE_MODES.join(', ')}`, 400, { mode: patch.mode });
    }
    const allowed = enabledModes === undefined ? WORKSPACE_TREE_MODES.slice() : normalizeTreeEnabledModes(enabledModes);
    if (!allowed.includes(patch.mode)) {
      fail('workspace-tree/mode-not-enabled', 'mode is not enabled for this user', 409, { mode: patch.mode, enabledModes: allowed });
    }
    next.mode = patch.mode;
  }
  if ('view' in patch) {
    if (patch.view !== 'tree' && !SMART_VIEW_IDS.includes(patch.view)) {
      fail('workspace-tree/invalid-view', `view must be one of ${SMART_VIEW_IDS.join(', ')}`, 400, { view: patch.view });
    }
    next.view = normalizeTreeView(patch.view);
  }
  if ('searchQuery' in patch) {
    if (patch.searchQuery !== null && typeof patch.searchQuery !== 'string') {
      fail('workspace-tree/invalid-input', 'searchQuery must be text or null', 400, { field: 'searchQuery' });
    }
    next.searchQuery = normalizeTreeSearchQuery(patch.searchQuery ?? '');
  }
  if ('workspaceId' in patch) next.workspaceId = cleanId(patch.workspaceId) ?? null;
  if ('selection' in patch) {
    if (!isRecord(patch.selection)) fail('workspace-tree/invalid-input', 'selection must be an object', 400);
    next.selection = { selectedId: cleanId(patch.selection.selectedId) ?? null };
  }
  if ('expandedIds' in patch) {
    if (!Array.isArray(patch.expandedIds)) fail('workspace-tree/invalid-input', 'expandedIds must be an array', 400);
    next.expandedIds = [...new Set(patch.expandedIds.map(cleanId).filter(Boolean))];
  }
  if ('preferences' in patch) {
    if (!isRecord(patch.preferences)) fail('workspace-tree/invalid-input', 'preferences must be an object', 400);
    next.preferences = normalizeTreePreferences({ ...next.preferences, ...patch.preferences });
  }
  return deepFreeze({ ...current, [id]: next });
}

/** Selection changes only `selection`. Expansion is untouched. */
export function selectTreeNode(windows, windowId, selectedId) {
  return updateTreeWindow(windows, windowId, { selection: { selectedId } });
}

/** Expansion changes only `expandedIds`. Selection is untouched. */
export function toggleTreeNodeExpanded(windows, windowId, nodeKey, expanded) {
  const id = cleanId(windowId);
  if (!id) fail('workspace-tree/invalid-window', 'windowId is required', 400, { field: 'windowId' });
  const key = cleanId(nodeKey);
  if (!key) fail('workspace-tree/invalid-input', 'nodeKey is required', 400, { field: 'nodeKey' });
  const current = normalizeTreeWindows(windows);
  const window = current[id] ?? normalizeTreeWindow({ windowId: id });
  const without = window.expandedIds.filter((entry) => entry !== key);
  const isExpanded = window.expandedIds.includes(key);
  const want = typeof expanded === 'boolean' ? expanded : !isExpanded;
  return updateTreeWindow(windows, id, { expandedIds: want ? [...without, key] : without });
}

export function setTreeWindowMode(windows, windowId, mode, enabledModes) {
  return updateTreeWindow(windows, windowId, { mode }, { enabledModes });
}

export function setTreeWindowWorkspace(windows, windowId, workspaceId) {
  return updateTreeWindow(windows, windowId, { workspaceId });
}

export function setTreeWindowPreferences(windows, windowId, preferences) {
  return updateTreeWindow(windows, windowId, { preferences });
}

// ---------------------------------------------------------------------------
// Item / snapshot normalization
// ---------------------------------------------------------------------------

export function treeItemKey(kind, id) {
  return `${kind}:${id}`;
}

export const TREE_ALLOWED_PARENT_KINDS = Object.freeze({
  workspace: Object.freeze([]),
  folder: Object.freeze(['workspace', 'folder', 'project']),
  chat: Object.freeze(['workspace', 'folder', 'project']),
  project: Object.freeze(['workspace', 'folder']),
  repo: Object.freeze(['project']),
});

function normalizeSnapshotItem(raw, workspaceIdFallback) {
  if (!isRecord(raw)) return null;
  const kind = raw.kind;
  if (!WORKSPACE_TREE_KINDS.includes(kind)) return null;
  const id = cleanId(raw.id);
  if (!id) return null;
  const workspaceId = cleanId(raw.workspaceId) ?? workspaceIdFallback;
  if (!workspaceId) return null;
  const key = cleanId(raw.key) ?? treeItemKey(kind, id);
  const statusId = normalizeTreeStatus(raw.status);
  return {
    key,
    id,
    kind,
    workspaceId,
    parentId: cleanId(raw.parentId) ?? null,
    position: Number.isFinite(raw.position) ? raw.position : 0,
    label: cleanText(raw.label ?? raw.name ?? raw.title, kind === 'workspace' ? workspaceId : 'Untitled'),
    icon: cleanId(raw.icon) ?? null,
    accent: cleanId(raw.accent) ?? null,
    archived: raw.archived === true,
    archivedAt: typeof raw.archivedAt === 'string' ? raw.archivedAt : null,
    favorite: raw.favorite === true,
    pinned: raw.pinned === true,
    pinnedAt: typeof raw.pinnedAt === 'string' ? raw.pinnedAt : null,
    statusId,
    responsibleParty: cleanText(raw.responsibleParty, '', 80) || null,
    scheduledAt: typeof raw.scheduledAt === 'string' ? raw.scheduledAt : null,
    lastActivityAt: Number.isFinite(raw.lastActivityAt) ? raw.lastActivityAt : 0,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    writableHint: raw.writableHint === true,
    // Canonical project membership (repos/chats/projects in the store
    // snapshot). Placement-only overlay rows carry no projectId.
    projectId: cleanId(raw.projectId) ?? null,
  };
}

function normalizeSnapshotWorkspaces(snapshot) {
  const out = new Map();
  if (Array.isArray(snapshot.workspaces)) {
    for (const raw of snapshot.workspaces) {
      if (!isRecord(raw)) continue;
      const id = cleanId(raw.id);
      if (!id) continue;
      out.set(id, {
        id,
        name: cleanText(raw.name, id),
        status: raw.status === 'archived' ? 'archived' : 'active',
        organizationId: cleanId(raw.organizationId) ?? null,
        icon: cleanId(raw.icon) ?? null,
        accent: cleanId(raw.accent) ?? null,
        favorite: raw.favorite === true,
        pinned: raw.pinned === true,
        position: Number.isFinite(raw.position) ? raw.position : 0,
      });
    }
  }
  return out;
}

function normalizeSnapshotItems(snapshot, workspaces) {
  const byKey = new Map();
  const list = Array.isArray(snapshot.items) ? snapshot.items : [];
  for (const raw of list) {
    const item = normalizeSnapshotItem(raw);
    if (!item) continue;
    if (!byKey.has(item.key)) byKey.set(item.key, item);
  }
  for (const workspace of workspaces.values()) {
    const rootKey = treeItemKey('workspace', workspace.id);
    const existing = byKey.get(rootKey);
    if (existing) {
      existing.label = workspace.name || existing.label;
      if (workspace.status === 'archived') existing.archived = true;
      continue;
    }
    byKey.set(rootKey, normalizeSnapshotItem({
      key: rootKey, id: workspace.id, kind: 'workspace', workspaceId: workspace.id, parentId: null,
      position: -1, label: workspace.name, archived: workspace.status === 'archived',
      favorite: workspace.favorite, pinned: workspace.pinned, icon: workspace.icon, accent: workspace.accent,
    }));
  }
  // Derive a workspace record for a root item whose workspace was not listed.
  for (const item of byKey.values()) {
    if (item.kind !== 'workspace') continue;
    if (!workspaces.has(item.workspaceId)) {
      workspaces.set(item.workspaceId, {
        id: item.workspaceId, name: item.label, status: item.archived ? 'archived' : 'active',
        organizationId: null, icon: item.icon, accent: item.accent, favorite: item.favorite, pinned: item.pinned, position: 0,
      });
    }
  }
  // Repair parent pointers without throwing on a malformed snapshot.
  const rootFor = (workspaceId) => (byKey.has(treeItemKey('workspace', workspaceId)) ? treeItemKey('workspace', workspaceId) : null);
  for (const item of byKey.values()) {
    if (item.kind === 'workspace') { item.parentId = null; continue; }
    let parent = item.parentId ? byKey.get(item.parentId) : null;
    if (!parent || parent.kind === 'workspace' && parent.workspaceId !== item.workspaceId
      || parent && parent.workspaceId !== item.workspaceId) {
      item.parentId = rootFor(item.workspaceId);
      parent = item.parentId ? byKey.get(item.parentId) : null;
    }
    if (!parent) { item.parentId = null; continue; }
    // Break any cycle by re-parenting to the workspace root.
    const seen = new Set([item.key]);
    let cursor = item.parentId;
    let cycle = false;
    while (cursor) {
      if (seen.has(cursor)) { cycle = true; break; }
      seen.add(cursor);
      cursor = byKey.get(cursor)?.parentId ?? null;
    }
    if (cycle) item.parentId = rootFor(item.workspaceId);
  }
  return byKey;
}

/**
 * Single source of truth for sibling / tree ordering: position, then label,
 * then key (all three deterministic). The model, the UI drop planner and
 * planTreeMove MUST use this comparator so a computed targetIndex always
 * means the same slot the drop indicator showed.
 */
export function compareTreeItems(a, b) {
  const pa = Number.isFinite(a?.position) ? a.position : 0;
  const pb = Number.isFinite(b?.position) ? b.position : 0;
  if (pa !== pb) return pa - pb;
  const la = cleanText(a?.label ?? a?.name ?? a?.title, 'Untitled');
  const lb = cleanText(b?.label ?? b?.name ?? b?.title, 'Untitled');
  if (la !== lb) return la < lb ? -1 : 1;
  const ka = String(a?.key ?? '');
  const kb = String(b?.key ?? '');
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

function viewEntry(node) {
  const entry = {
    key: node.key,
    kind: node.kind,
    id: node.id,
    label: node.label,
    workspaceId: node.workspaceId,
    icon: node.icon,
    accent: node.accent,
    archived: node.archived,
    favorite: node.favorite,
    pinned: node.pinned,
    statusId: node.statusId,
    status: node.status,
    responsibleParty: node.responsibleParty,
    scheduledAt: node.scheduledAt,
    lastActivityAt: node.lastActivityAt,
  };
  // Keep the canonical project membership on repo entries so drop targets and
  // the Move dialog can restrict a repository to its own project. Absent for
  // rows that have no canonical project (general chats, folders, workspaces).
  // Chats also carry it (canonical project chat vs repository-free general
  // chat) so move safety can tell the two apart without the raw snapshot.
  if ((node.kind === 'repo' || node.kind === 'chat') && node.projectId) entry.projectId = node.projectId;
  return entry;
}

/**
 * Pure, read-only search over an existing workspace-tree model.
 *
 * The candidate set is the current view within the current tree scope:
 *   - All Workspaces: every non-archived node (folders included);
 *   - another smart view: exactly the items that view already lists
 *     (so a Blocked search never surfaces a Done item).
 * Every whitespace token must appear in the node label (case-insensitive).
 * Each hit keeps its full hierarchy breadcrumb so a collapsed subtree result
 * is still understandable, and its key works with treeVisibleKeys/roving.
 */
export function searchWorkspaceTree(model, query, options = {}) {
  const source = isRecord(model) ? model : {};
  const cleaned = normalizeTreeSearchQuery(typeof query === 'string' ? query : '');
  const opts = isRecord(options) ? options : {};
  const view = normalizeTreeView(opts.view ?? source.view ?? 'all_workspaces');
  const scope = opts.workspaceId !== undefined ? (cleanId(opts.workspaceId) ?? null) : (cleanId(source.workspaceId) ?? null);
  const requestedLimit = Number.isFinite(opts.limit) ? Math.floor(opts.limit) : WORKSPACE_TREE_SEARCH_LIMIT;
  const limit = Math.max(1, Math.min(200, requestedLimit));
  const index = isRecord(source.index) ? source.index : {};
  let candidates = [];
  if (view === 'all_workspaces') {
    candidates = Object.values(index).filter((node) => node && node.archived !== true);
  } else {
    const smart = (Array.isArray(source.smartViews) ? source.smartViews : []).find((entry) => entry && entry.id === view);
    candidates = (smart && Array.isArray(smart.items) ? smart.items : [])
      .map((entry) => index[entry.key] || entry)
      .filter(Boolean);
  }
  const tokens = cleaned ? cleaned.normalize('NFKC').toLowerCase().split(' ').filter(Boolean) : [];
  const matches = [];
  if (tokens.length) {
    for (const node of candidates) {
      if (!node) continue;
      if (scope && node.workspaceId !== scope) continue;
      const label = String(node.label ?? '').normalize('NFKC').toLowerCase();
      if (!tokens.every((token) => label.includes(token))) continue;
      const pathKeys = Array.isArray(node.path) ? node.path : [node.key];
      const breadcrumb = [];
      for (const key of pathKeys) {
        const ancestor = index[key];
        if (ancestor) breadcrumb.push({ key: ancestor.key, kind: ancestor.kind, label: ancestor.label });
      }
      matches.push({ ...viewEntry(node), breadcrumb });
    }
  }
  const total = matches.length;
  return deepFreeze({
    query: cleaned,
    active: cleaned.length > 0,
    view,
    scope: scope ?? null,
    count: total,
    total,
    limit,
    truncated: total > limit,
    results: matches.slice(0, limit),
    empty: total === 0,
  });
}

/**
 * Build the workspace tree view for one window from a store snapshot.
 *
 * @param {object} snapshot { version, revision, capturedAt, workspaces, items, windows, enabledModes }
 * @param {object} [options] { windowId, workspaceId, enabledModes, recentLimit }
 */
export function createWorkspaceTreeModel(snapshot = {}, options = {}) {
  const snap = isRecord(snapshot) ? snapshot : {};
  const opts = isRecord(options) ? options : {};
  const windows = normalizeTreeWindows(snap.windows);
  const windowId = cleanId(opts.windowId) ?? cleanId(snap.windowId) ?? 'main';
  const windowState = windows[windowId] ?? normalizeTreeWindow({ windowId });
  const enabledModes = opts.enabledModes !== undefined
    ? normalizeTreeEnabledModes(opts.enabledModes)
    : normalizeTreeEnabledModes(snap.enabledModes);
  const workspaceScope = opts.workspaceId !== undefined
    ? (cleanId(opts.workspaceId) ?? null)
    : windowState.workspaceId;

  const workspaces = normalizeSnapshotWorkspaces(snap);
  const byKey = normalizeSnapshotItems(snap, workspaces);

  // Children grouped and ordered.
  const childrenOf = new Map();
  for (const item of byKey.values()) {
    if (item.kind === 'workspace') continue;
    const parent = item.parentId ?? treeItemKey('workspace', item.workspaceId);
    if (!childrenOf.has(parent)) childrenOf.set(parent, []);
    childrenOf.get(parent).push(item);
  }
  for (const list of childrenOf.values()) list.sort(compareTreeItems);

  // Expansion is per window. Workspace roots are always open (not collapsible).
  const expandedSet = new Set(windowState.expandedIds);

  // Ancestor archive is inherited: an archived parent freezes its subtree.
  const archivedMemo = new Map();
  const isArchived = (key, seen = new Set()) => {
    if (archivedMemo.has(key)) return archivedMemo.get(key);
    const item = byKey.get(key);
    if (!item) return false;
    if (seen.has(key)) return false;
    seen.add(key);
    let value = item.archived === true;
    if (!value && item.parentId) value = isArchived(item.parentId, seen);
    if (!value && item.kind !== 'workspace') {
      const workspace = workspaces.get(item.workspaceId);
      if (workspace?.status === 'archived') value = true;
    }
    archivedMemo.set(key, value);
    return value;
  };

  const nodes = new Map();
  const buildNode = (item, depth, path) => {
    if (nodes.has(item.key)) return nodes.get(item.key);
    const status = treeStatusView(item.statusId, { responsibleParty: item.responsibleParty });
    const archived = isArchived(item.key);
    const isRoot = item.kind === 'workspace';
    const expanded = isRoot ? true : expandedSet.has(item.key);
    const node = {
      ...viewEntry({ ...item, status, archived }),
      parentId: item.parentId,
      path: [...path, item.key],
      depth,
      position: item.position,
      hasChildren: false,
      childCount: 0,
      collapsible: false,
      expanded,
      archived,
      archivedAt: item.archivedAt,
      writable: !archived,
      selected: false,
      hidden: false,
      children: [],
    };
    nodes.set(item.key, node);
    const children = childrenOf.get(item.key) ?? [];
    node.allChildren = children.map((child) => buildNode(child, depth + 1, [...path, item.key]));
    node.hasChildren = node.allChildren.length > 0;
    node.childCount = node.allChildren.length;
    node.collapsible = !isRoot && node.allChildren.length > 0;
    return node;
  };

  const workspaceRoots = [...workspaces.values()]
    .map((workspace) => byKey.get(treeItemKey('workspace', workspace.id)))
    .filter(Boolean)
    .sort(compareTreeItems);
  for (const root of workspaceRoots) buildNode(root, 0, []);

  // Rendered children exist only for expanded nodes; the flat index keeps all.
  for (const node of nodes.values()) {
    node.children = node.expanded ? node.allChildren : [];
    delete node.allChildren;
  }
  for (const node of nodes.values()) {
    let cursor = node.parentId;
    let hidden = false;
    const guard = new Set();
    while (cursor) {
      if (guard.has(cursor)) break;
      guard.add(cursor);
      const parent = nodes.get(cursor);
      if (!parent) break;
      if (parent.kind !== 'workspace' && !parent.expanded) { hidden = true; break; }
      cursor = parent.parentId;
    }
    node.hidden = hidden;
  }

  // Scope: one workspace, or every authorized workspace (null = All Workspaces).
  let roots;
  if (workspaceScope) {
    const root = nodes.get(treeItemKey('workspace', workspaceScope));
    roots = root ? [root] : [];
  } else {
    roots = workspaceRoots.map((item) => nodes.get(item.key)).filter(Boolean);
  }
  // There can be multiple roots when scope is null; hidden is only about collapse.
  for (const root of roots) root.hidden = false;

  // Selection is independent of expansion and may point inside a collapsed subtree.
  const requestedSelection = windowState.selection.selectedId;
  const selectedNode = requestedSelection ? nodes.get(requestedSelection) ?? null : null;
  if (selectedNode) selectedNode.selected = true;

  // Visible pre-order list (for keyboard navigation).
  const visibleOrder = [];
  const walkVisible = (node) => {
    if (!node || node.hidden) return;
    visibleOrder.push(node.key);
    if (node.expanded) for (const child of node.children) walkVisible(child);
  };
  for (const root of roots) walkVisible(root);

  // Pins: one reference per item key, even if repeated in the input/snapshot.
  const pinMap = new Map();
  for (const node of nodes.values()) {
    if (!node.pinned) continue;
    if (pinMap.has(node.key)) continue;
    pinMap.set(node.key, viewEntry(node));
  }
  const pins = [...pinMap.values()].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  // Smart views are computed from real item status/flags (never counters).
  const workNodes = [...nodes.values()].filter((node) => SMART_VIEW_KINDS.has(node.kind));
  const notArchived = workNodes.filter((node) => !node.archived);
  const recentLimit = Number.isFinite(opts.recentLimit)
    ? Math.max(1, Math.min(500, Math.floor(opts.recentLimit)))
    : WORKSPACE_TREE_RECENT_LIMIT;
  const byRecent = [...notArchived].filter((node) => node.lastActivityAt > 0)
    .sort((a, b) => (b.lastActivityAt - a.lastActivityAt) || (a.key < b.key ? -1 : 1));
  const scheduled = notArchived.filter((node) => Boolean(node.scheduledAt))
    .sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)) || (a.key < b.key ? -1 : 1));
  const smartViewEntries = {
    all_workspaces: [...notArchived].sort((a, b) => {
      if (a.workspaceId !== b.workspaceId) return a.workspaceId < b.workspaceId ? -1 : 1;
      return compareTreeItems(a, b);
    }),
    recent: byRecent.slice(0, recentLimit),
    running_now: notArchived.filter((node) => node.statusId === 'in_progress'),
    needs_attention: notArchived.filter((node) => node.statusId === 'action_needed'),
    blocked: notArchived.filter((node) => node.statusId === 'blocked'),
    favorites: notArchived.filter((node) => node.favorite === true),
    scheduled,
    archived: workNodes.filter((node) => node.archived === true),
  };
  const smartViews = SMART_VIEWS.map((definition) => {
    const entries = smartViewEntries[definition.id] ?? [];
    return {
      ...definition,
      count: entries.length,
      empty: entries.length === 0,
      items: entries.map(viewEntry),
    };
  });

  const windowViews = {};
  for (const [id, state] of Object.entries({ ...windows, [windowId]: windowState })) {
    windowViews[id] = { ...state, modeEnabled: enabledModes.includes(state.mode) };
  }

  const tree = roots.map((root) => nodes.get(root.key)).filter(Boolean);
  const index = {};
  for (const [key, node] of nodes) index[key] = node;

  const model = {
    version: WORKSPACE_TREE_MODEL_VERSION,
    revision: Number.isFinite(snap.revision) ? snap.revision : 0,
    capturedAt: typeof snap.capturedAt === 'string' ? snap.capturedAt : null,
    windowId,
    window: windowViews[windowId],
    windows: windowViews,
    workspaceId: workspaceScope,
    mode: windowState.mode,
    view: windowState.view,
    searchQuery: windowState.searchQuery,
    modeEnabled: enabledModes.includes(windowState.mode),
    enabledModes,
    preferences: windowState.preferences,
    expandedIds: windowState.expandedIds.filter((key) => nodes.has(key)),
    selection: {
      selectedId: selectedNode ? selectedNode.key : null,
      requestedId: requestedSelection ?? null,
      label: selectedNode ? selectedNode.label : null,
      kind: selectedNode ? selectedNode.kind : null,
      workspaceId: selectedNode ? selectedNode.workspaceId : null,
      visible: selectedNode ? visibleOrder.includes(selectedNode.key) : false,
      hiddenInCollapsedSubtree: Boolean(selectedNode && selectedNode.hidden),
    },
    workspaces: [...workspaces.values()].map((workspace) => ({ ...workspace, archived: workspace.status === 'archived' })),
    tree,
    index,
    visibleOrder,
    pins,
    smartViews,
    statusLegend: TREE_STATUS_LEGEND,
    counts: {
      workspaces: workspaceRoots.length,
      nodes: nodes.size,
      pins: pins.length,
      favorites: notArchived.filter((node) => node.favorite === true).length,
      pinned: pins.length,
    },
  };
  model.search = searchWorkspaceTree(model, windowState.searchQuery, { view: windowState.view });
  return deepFreeze(model);
}

// ---------------------------------------------------------------------------
// Moving / reordering (pure): cycle prevention, parent-kind rules, dedupe.
// ---------------------------------------------------------------------------

/**
 * Compute a new flat item list after moving `key` under `targetParentId` at
 * `targetIndex` (index among the target parent's children after removing the
 * moved item). Throws WorkspaceTreeModelError on cycle, self-parent, invalid
 * parent kind, duplicate sibling target or unacknowledged cross-scope move.
 */
export function planTreeMove(items, request = {}) {
  if (!isRecord(request)) fail('workspace-tree/invalid-input', 'move request object is required', 400);
  const source = Array.isArray(items) ? items : [];
  const list = source.filter(isRecord).map((item) => ({ ...item }));
  const byKey = new Map(list.map((item) => [item.key, item]));
  const key = cleanId(request.key);
  const targetParentId = cleanId(request.targetParentId);
  if (!key) fail('workspace-tree/invalid-input', 'key is required', 400, { field: 'key' });
  if (!targetParentId) fail('workspace-tree/invalid-input', 'targetParentId is required', 400, { field: 'targetParentId' });
  const moved = byKey.get(key);
  if (!moved) fail('workspace-tree/item-not-found', 'item not found', 404, { key });
  const parent = byKey.get(targetParentId);
  if (!parent) fail('workspace-tree/target-not-found', 'target parent not found', 404, { targetParentId });
  if (moved.kind === 'workspace') fail('workspace-tree/workspace-not-movable', 'a workspace cannot be moved', 409, { key });
  if (key === targetParentId) fail('workspace-tree/move-into-self', 'an item cannot be its own parent', 409, { key });

  // Cycle prevention: walk up from the target; the moved item may not be an ancestor.
  const guard = new Set();
  let cursor = parent;
  while (cursor) {
    if (cursor.key === key) fail('workspace-tree/move-cycle', 'an item cannot be moved inside its own subtree', 409, { key, targetParentId });
    if (guard.has(cursor.key)) break;
    guard.add(cursor.key);
    cursor = cursor.parentId ? byKey.get(cursor.parentId) ?? null : null;
  }

  const allowedParents = TREE_ALLOWED_PARENT_KINDS[moved.kind] ?? [];
  if (!allowedParents.includes(parent.kind)) {
    fail('workspace-tree/invalid-parent-kind', `${moved.kind} cannot be moved under ${parent.kind}`, 409, { kind: moved.kind, parentKind: parent.kind });
  }
  // A repository has exactly one canonical owner (repositories.project_id).
  // Placement-only moves under another project would split display from
  // ownership and routes, so refuse anything but the canonical project.
  const canonicalProjectId = moved.kind === 'repo' ? cleanId(moved.projectId) : null;
  if (canonicalProjectId && targetParentId !== `project:${canonicalProjectId}`) {
    fail('workspace-tree/repo-project-mismatch', 'a repository can only move inside its own project', 409,
      { key, targetParentId, projectId: canonicalProjectId });
  }
  if (moved.workspaceId !== parent.workspaceId && request.allowCrossWorkspace !== true) {
    fail('workspace-tree/cross-scope-requires-preview', 'cross-workspace moves require an impact preview acknowledgement', 409, { key, targetParentId });
  }

  // Duplicate target prevention: no same-kind sibling with the same label in the destination.
  const movedLabel = labelKey(moved.label ?? moved.name ?? moved.title);
  if (movedLabel) {
    const duplicate = list.find((item) => item.key !== key && item.parentId === targetParentId
      && item.kind === moved.kind && labelKey(item.label ?? item.name ?? item.title) === movedLabel);
    if (duplicate) {
      fail('workspace-tree/duplicate-target', `a sibling named "${moved.label}" already exists in the target`, 409,
        { key, targetParentId, duplicateKey: duplicate.key });
    }
  }

  const previousParentId = moved.parentId ?? null;
  const targetSiblings = list.filter((item) => item.parentId === targetParentId && item.key !== key).sort(compareTreeItems);
  let index = Number.isInteger(request.targetIndex) ? request.targetIndex : targetSiblings.length;
  index = Math.max(0, Math.min(targetSiblings.length, index));
  targetSiblings.splice(index, 0, moved);

  const ids = new Set(targetSiblings.map((item) => item.key));
  for (const item of targetSiblings) {
    item.parentId = targetParentId;
    item.position = targetSiblings.indexOf(item);
    if (item.key === key) {
      item.workspaceId = parent.workspaceId;
      ids.add(item.key);
    }
  }
  // Dense positions in the previous parent too (and for any sibling we touched).
  const previousSiblings = list.filter((item) => item.parentId === previousParentId && item.key !== key
    && !ids.has(item.key)).sort(compareTreeItems);
  previousSiblings.forEach((item, position) => { item.position = position; });

  return {
    items: list,
    moved: { ...moved },
    previousParentId,
    targetParentId,
    targetIndex: index,
    crossScope: previousParentId !== targetParentId && source.find((i) => i.key === key)?.workspaceId !== parent.workspaceId,
  };
}

// ---------------------------------------------------------------------------
// Impact-summary normalisation (server counts -> stable shape for previews).
// ---------------------------------------------------------------------------

export const TREE_IMPACT_ACTIONS = Object.freeze(['archive', 'trash', 'move']);

/**
 * Normalize the impact preview produced by the store. Keeps every count an
 * explicit non-negative integer and makes the active-work decision explicit.
 */
export function buildImpactSummary(raw = {}) {
  const source = isRecord(raw) ? raw : {};
  const count = (value) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
  const active = isRecord(source.activeWork) ? source.activeWork : {};
  const runningRuns = count(active.runningRuns);
  const queuedRuns = count(active.queuedRuns);
  const activeRuns = count(source.activeRuns ?? active.activeRuns ?? (runningRuns + queuedRuns));
  const schedules = count(source.schedules ?? active.activeSchedules);
  const activeWorkTotal = count(active.total ?? activeRuns);
  return {
    action: TREE_IMPACT_ACTIONS.includes(source.action) ? source.action : null,
    target: isRecord(source.target) ? {
      key: cleanId(source.target.key) ?? null,
      kind: typeof source.target.kind === 'string' ? source.target.kind : null,
      label: cleanText(source.target.label, '', 200) || null,
    } : null,
    activeRuns,
    schedules,
    history: count(source.history),
    memory: count(source.memory),
    permissions: count(source.permissions),
    dependencies: count(source.dependencies),
    activeWork: {
      runningRuns,
      queuedRuns,
      activeSchedules: count(active.activeSchedules ?? schedules),
      total: activeWorkTotal,
    },
    requiresActiveWorkDecision: activeWorkTotal > 0,
    choices: activeWorkTotal > 0 ? WORKSPACE_TREE_ACTIVE_WORK_DECISIONS.slice() : [],
    token: typeof source.token === 'string' ? source.token : null,
  };
}

export { deepFreeze as freezeWorkspaceTreeValue };
