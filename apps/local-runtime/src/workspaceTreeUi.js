// V7-A1-06 — browser-safe rich workspace tree view helpers.
//
// Pure string builders / descriptors consumed by v3-client.js. No DOM access,
// no fetch, no storage: the client owns events + network, the merged
// workspaceTree.js model owns tree/smart-view truth, WorkspaceTreeStore owns
// authorization + persistence.
//
// Accessibility contract encoded in the markup:
//   - `role="tree"` / `role="treeitem"` with aria-level, aria-expanded,
//     aria-selected (selection is independent from the chevron toggle);
//   - each row's open target is its own <button>; the chevron and the `⋯`
//     menu button are siblings of that target (never nested inside it);
//   - status chip = colour (token) + text + icon, no chip when status is null;
//   - archived rows carry a grey "Archived" chip and are not openable (the
//     reopen action is offered as Restore, never as execution).
//
// SW-610 additions: every chrome string goes through an optional translator
// `t(key, fallback)` supplied by the client (uiText/UI_TEXT_AR pattern) so the
// same builders render English or Arabic without a locale global; rows expose
// pointer-drag state (`data-tree-draggable`, `data-tree-dragging`,
// `data-tree-drop`, `data-tree-dragover`) and the pure drop planner below
// keeps cycle / duplicate / archived / cross-scope rules identical to the
// merged workspaceTree.js `planTreeMove` server contract.

import {
  TREE_ALLOWED_PARENT_KINDS, WORKSPACE_TREE_MODES, WORKSPACE_TREE_SEARCH_MAX,
  compareTreeItems, normalizeTreeSearchQuery, normalizeTreeView, searchWorkspaceTree,
} from './workspaceTree.js';

export const WORKSPACE_TREE_UI_VERSION = 2;
export const WORKSPACE_TREE_PANE_ID = 'v3-workspace-tree';

export const TREE_UI_SMART_VIEW_IDS = Object.freeze([
  'all_workspaces', 'recent', 'running_now', 'needs_attention', 'blocked', 'favorites', 'scheduled', 'archived',
]);
export const TREE_UI_VIEW_IDS = Object.freeze(['tree', ...TREE_UI_SMART_VIEW_IDS]);

// [uiText key, English fallback]. The client supplies UI_TEXT_AR[key] for
// Arabic through the `t` option; with no translator the English fallback is
// emitted (old call sites and unit tests keep their exact output).
const SMART_VIEW_TEXT = Object.freeze({
  all_workspaces: ['wtViewAll', 'All Workspaces'],
  recent: ['wtViewRecent', 'Recent'],
  running_now: ['wtViewRunning', 'Running Now'],
  needs_attention: ['wtViewAttention', 'Needs My Attention'],
  blocked: ['wtViewBlocked', 'Blocked'],
  favorites: ['wtViewFavorites', 'Favorites'],
  scheduled: ['wtViewScheduled', 'Scheduled'],
  archived: ['wtViewArchived', 'Archived'],
});

const KIND_ICON = Object.freeze({ workspace: '▦', project: '▸', repo: '⎇', folder: '▸', chat: '▤' });
const KIND_TEXT = Object.freeze({
  workspace: ['wtKindWorkspace', 'Workspace'],
  project: ['wtKindProject', 'Project'],
  repo: ['wtKindRepo', 'Repository'],
  folder: ['wtKindFolder', 'Folder'],
  chat: ['wtKindChat', 'Chat'],
});
const MODE_TEXT = Object.freeze({
  chat: ['wtModeChat', 'Chat'],
  code: ['wtModeCode', 'Code'],
  game: ['wtModeGame', 'Game Studio'],
});
const STATUS_GLYPH = Object.freeze({
  'loader-circle': '↻', 'circle-check': '✓', 'circle-slash': '⊘',
  'circle-dashed': '◌', hand: '✋', 'pause-circle': '⏸',
});
const STATUS_TEXT = Object.freeze({
  in_progress: ['wtStatusInProgress', 'In Progress'],
  done: ['wtStatusDone', 'Done'],
  blocked: ['wtStatusBlocked', 'Blocked'],
  pending: ['wtStatusPending', 'Pending'],
  action_needed: ['wtStatusActionNeeded', 'Action needed'],
  paused: ['wtStatusPaused', 'Paused'],
});
// Existing theme tokens only (no new CSS custom properties): the frozen
// design-token baseline counts every `--x:` declaration in v3-style.css.
const STATUS_COLOR_VAR = Object.freeze({
  in_progress: 'var(--blue)', done: 'var(--green)', blocked: 'var(--red)',
  pending: 'var(--muted)', action_needed: 'var(--orange)',
  paused: 'color-mix(in srgb, var(--accent) 60%, var(--blue))',
});

/** Drop refusal reasons -> uiText keys (client turns them into notices). */
export const TREE_DROP_REASON_KEYS = Object.freeze({
  'self': 'wtDndReasonSelf',
  'cycle': 'wtDndReasonCycle',
  'archived': 'wtDndReasonArchived',
  'source-archived': 'wtDndReasonArchived',
  'invalid-parent-kind': 'wtDndReasonInvalidParent',
  'duplicate-target': 'wtDndReasonDuplicate',
  'repo-project-mismatch': 'wtDndReasonRepoProject',
  'cross-scope-unsupported': 'wtDndReasonCrossUnsupported',
  'workspace-not-movable': 'wtDndReasonWorkspace',
  'source-missing': 'wtDndReasonGeneric',
  'target-missing': 'wtDndReasonGeneric',
});

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

function tx(t, key, fallback, vars) {
  let out = typeof t === 'function' ? t(key, fallback) : fallback;
  if (out === undefined || out === null) out = fallback;
  out = String(out);
  if (vars) for (const name of Object.keys(vars)) out = out.split(`{${name}}`).join(String(vars[name]));
  return out;
}
const tOf = (ctx) => (ctx && typeof ctx.t === 'function' ? ctx.t : null);
function pairText(t, pair, vars) { return tx(t, pair[0], pair[1], vars); }
const kindText = (t, kind) => pairText(t, KIND_TEXT[kind] || [null, kind]);
const modeText = (t, mode) => pairText(t, MODE_TEXT[mode] || [null, mode]);

/** The tree key of the route's actual destination (chat > project > workspace). */
export function workspaceTreeActiveKey(route = {}) {
  if (!route || typeof route !== 'object') return null;
  if (typeof route.conversationId === 'string' && route.conversationId) return `chat:${route.conversationId}`;
  if (typeof route.projectId === 'string' && route.projectId) return `project:${route.projectId}`;
  if (typeof route.workspaceId === 'string' && route.workspaceId) return `workspace:${route.workspaceId}`;
  return null;
}

/**
 * Current workspace / project / actual send destination for the composer.
 * `sendable` is false when there is no explicit project (the existing
 * sendPrompt guard) or when the destination is archived (no archived work).
 */
export function workspaceTreeContext(model, route = {}) {
  const index = (model && model.index) || {};
  const safeRoute = route && typeof route === 'object' ? route : {};
  const workspaceId = safeRoute.workspaceId ?? null;
  const projectId = safeRoute.projectId ?? null;
  const conversationId = safeRoute.conversationId ?? null;
  let node = conversationId ? index[`chat:${conversationId}`] || null : null;
  if (!node && projectId) node = index[`project:${projectId}`] || null;
  if (!node && workspaceId) node = index[`workspace:${workspaceId}`] || null;
  let path = [];
  if (node && Array.isArray(node.path) && node.path.length) {
    const nodes = node.path.map((key) => index[key]).filter(Boolean);
    // Never relabel one workspace with another workspace's project path.
    if (!workspaceId || (nodes[0] && nodes[0].key === `workspace:${workspaceId}`)) {
      path = nodes.map((entry) => ({ key: entry.key, kind: entry.kind, label: entry.label }));
    }
  }
  return { workspaceId, projectId, conversationId, path, key: node ? node.key : null };
}

export function workspaceTreeDestination(model, route = {}, t = null) {
  const index = (model && model.index) || {};
  const workspaces = (model && model.workspaces) || [];
  const workspaceId = route.workspaceId ?? null;
  const workspace = workspaces.find((entry) => entry.id === workspaceId) || index[`workspace:${workspaceId}`] || null;
  const project = route.projectId ? index[`project:${route.projectId}`] : null;
  const chat = route.conversationId ? index[`chat:${route.conversationId}`] : null;
  const archived = Boolean((project && project.archived) || (chat && chat.archived));
  const context = workspaceTreeContext(model, route);
  const parts = context.path.length
    ? context.path.map((entry) => entry.label).filter(Boolean)
    : [workspace ? (workspace.label || workspace.name || workspaceId) : (workspaceId || tx(t, 'wtNoWorkspace', 'No workspace'))];
  if (!context.path.length && project) parts.push(project.label);
  if (chat) {
    if (!context.path.length) parts.push(chat.label);
  } else if (route.view === 'chat' && route.experience !== 'game') {
    parts.push(tx(t, 'wtNewChat', 'New chat'));
  }
  let reason = null;
  if (!route.workspaceId) reason = tx(t, 'wtDestinationNoWorkspace', 'No workspace selected — choose one before sending.');
  else if (!route.projectId) reason = tx(t, 'wtDestinationNoProject', 'No project selected — prompts cannot be sent until you open a project.');
  else if (archived) reason = tx(t, 'wtDestinationArchived', 'Archived — restore this item before sending new work.');
  return {
    workspaceId,
    workspaceName: workspace ? (workspace.label || workspace.name || workspaceId) : null,
    projectId: route.projectId ?? null,
    projectName: project ? project.label : null,
    conversationId: route.conversationId ?? null,
    conversationLabel: chat ? chat.label : null,
    archived,
    sendable: Boolean(route.projectId) && !archived,
    reason,
    label: parts.join(tx(t, 'wtCrumbSep', ' › ')),
    path: context.path.map((entry) => ({ ...entry })),
  };
}

export function treeStatusChipHtml(status, ctx = {}) {
  if (!status || typeof status !== 'object') return '';
  const id = typeof status.id === 'string' ? status.id : '';
  if (!id) return '';
  const t = tOf(ctx);
  const glyph = STATUS_GLYPH[status.icon] || '◌';
  const pair = STATUS_TEXT[id] || [null, status.text || id];
  const text = tx(t, pair[0], pair[1]);
  let aria = status.ariaLabel || status.text || id;
  if (t) {
    aria = text;
    if (id === 'action_needed' && status.responsibleParty) {
      const party = status.responsibleParty === 'You' ? tx(t, 'wtYou', 'You') : status.responsibleParty;
      aria = `${text} — ${tx(t, 'wtStatusResponsible', 'responsible')}: ${party}`;
    }
  }
  const color = STATUS_COLOR_VAR[id] || 'var(--muted)';
  return `<span class="wt-status wt-status-${esc(id)}" data-tree-status="${esc(id)}" style="--wt-status-color:${color}" role="img" aria-label="${esc(aria)}" title="${esc(aria)}"><span class="wt-status-icon" data-tree-icon="${esc(status.icon || '')}" aria-hidden="true">${glyph}</span><span class="wt-status-text">${esc(text)}</span></span>`;
}

export function treeArchivedChipHtml(node, ctx = {}) {
  if (!node || !node.archived) return '';
  const t = tOf(ctx);
  return `<span class="wt-archived-chip" data-tree-archived-chip="1" title="${esc(tx(t, 'wtArchivedTitle', 'Archived — restore before new work'))}">${esc(tx(t, 'wtArchived', 'Archived'))}</span>`;
}

function treeEntryChipsHtml(entry, ctx = {}) {
  const t = tOf(ctx);
  const bits = [];
  if (entry.pinned) bits.push(`<span class="wt-pin-mark" aria-hidden="true" title="${esc(tx(t, 'wtPinned', 'Pinned'))}">◆</span>`);
  bits.push(treeStatusChipHtml(entry.status, ctx));
  bits.push(treeArchivedChipHtml(entry, ctx));
  return bits.join('');
}

/** Flat entry row (smart views, pins): the same entry builder as tree rows. */
function flatEntryRowHtml(entry, ctx = {}) {
  const t = tOf(ctx);
  const selected = ctx.selectedId === entry.key;
  const active = ctx.activeKey === entry.key;
  const searchContext = ctx.showBreadcrumb === true;
  const icon = KIND_ICON[entry.kind] || '•';
  const kind = kindText(t, entry.kind);
  const label = entry.label || entry.key;
  const aria = `${kind}: ${label}${entry.archived ? ' ' + tx(t, 'wtArchivedSuffix', '(archived)') : ''}`;
  const crumb = searchContext && Array.isArray(entry.breadcrumb)
    ? entry.breadcrumb.slice(0, -1).map((bit) => bit.label).filter(Boolean).join(tx(t, 'wtCrumbSep', ' › '))
    : '';
  const labelHtml = crumb
    ? `<span class="wt-search-hit" style="display:grid;gap:1px;min-width:0;text-align:start"><span class="wt-label" dir="auto">${esc(label)}</span><span class="wt-search-path muted small" data-tree-search-path="1" dir="auto">${esc(crumb)}</span></span>`
    : `<span class="wt-label" dir="auto">${esc(label)}</span>`;
  // Every flat list (smart view or search hit) honours the pane's one roving
  // tab stop, not only the tree rows.
  const rovingAttrs = ` data-tree-row-target="${esc(entry.key)}" tabindex="${ctx.focusKey === entry.key ? '0' : '-1'}"`;
  const ariaFull = crumb ? `${aria} — ${crumb}` : aria;
  return `<div class="wt-flat-item${selected ? ' wt-selected' : ''}${active ? ' wt-active' : ''}${entry.archived ? ' wt-archived' : ''}" role="listitem" data-tree-key="${esc(entry.key)}" data-tree-kind="${esc(entry.kind)}" data-tree-archived="${entry.archived ? 'true' : 'false'}">
    <div class="wt-row wt-flat-row" data-tree-row="${esc(entry.key)}"${searchContext ? ' data-tree-search-hit="1"' : ''}>
      <span class="wt-kind-icon" aria-hidden="true">${esc(icon)}</span>
      <button type="button" class="wt-label-btn" data-tree-open="${esc(entry.key)}"${rovingAttrs} aria-label="${esc(ariaFull)}"${entry.archived ? ' aria-disabled="true"' : ''}${active ? ' data-tree-current="true"' : ''}>${labelHtml}${treeEntryChipsHtml(entry, ctx)}</button>
      <button type="button" class="wt-more" data-tree-more="${esc(entry.key)}" aria-label="${esc(moreActionsLabel(t, label))}" aria-haspopup="menu" aria-expanded="${ctx.menuKey === entry.key}" tabindex="-1">⋯</button>
    </div>
  </div>`;
}

function moreActionsLabel(t, label) {
  return `${tx(t, 'wtMoreActionsFor', 'More actions for')} ${label}`;
}

// Kept as one helper so the static contract assertion still finds the literal
// `aria-label="More actions for ` for the no-translator (English) path.
function moreActionsAttr(t, label) {
  return t ? `aria-label="${esc(moreActionsLabel(t, label))}"` : `aria-label="More actions for ${esc(label)}"`;
}

/** Children of a node for display. Preview-expanded (not persisted) nodes have
 * no `node.children` from the model, so their children are read from `index`. */
export function treeDisplayChildren(model, node) {
  if (!node) return [];
  if (Array.isArray(node.children) && node.children.length) return node.children;
  const index = (model && model.index) || {};
  const list = [];
  for (const key of Object.keys(index)) {
    const child = index[key];
    if (child && child.parentId === node.key) list.push(child);
  }
  list.sort(compareTreeItems);
  return list;
}

function treeNodeHtml(node, ctx) {
  const t = tOf(ctx);
  const isRoot = node.kind === 'workspace';
  const selected = ctx.selectedId === node.key;
  const active = ctx.activeKey === node.key;
  const previewExpanded = Array.isArray(ctx.previewExpanded) && ctx.previewExpanded.includes(node.key);
  const expanded = Boolean(node.expanded) || previewExpanded;
  const hasChildren = node.childCount > 0;
  const icon = KIND_ICON[node.kind] || '•';
  const label = node.label || node.key;
  const kind = kindText(t, node.kind);
  const chevron = (!isRoot && hasChildren)
    ? `<button type="button" class="wt-chevron" data-tree-toggle="${esc(node.key)}" aria-label="${esc(tx(t, expanded ? 'wtCollapse' : 'wtExpand', expanded ? 'Collapse {label}' : 'Expand {label}', { label }))}" aria-expanded="${expanded}" tabindex="-1">${expanded ? '▾' : '▸'}</button>`
    : '<span class="wt-chevron-spacer" aria-hidden="true"></span>';
  const childNodes = expanded ? treeDisplayChildren(ctx.model || null, node) : [];
  const children = expanded && childNodes.length
    ? `<div class="wt-children" role="group">${childNodes.map((child) => treeNodeHtml(child, ctx)).join('')}</div>`
    : '';
  const aria = `${kind}: ${label}${node.archived ? ' ' + tx(t, 'wtArchivedSuffix', '(archived)') : ''}${node.pinned ? tx(t, 'wtPinnedSuffix', ' · pinned') : ''}`;
  const drop = ctx.drop && ctx.drop.key === node.key ? ctx.drop : null;
  const dropAttr = drop ? (drop.invalid ? ' data-tree-drop-invalid="true"' : ` data-tree-drop="${esc(drop.position || '')}"`) : '';
  const draggingAttr = ctx.draggingKey === node.key ? ' data-tree-dragging="true"' : '';
  const draggableAttr = (!isRoot && !node.archived && ctx.dragEnabled !== false) ? ' data-tree-draggable="true"' : '';
  const dragoverAttr = (previewExpanded && !node.expanded) ? ' data-tree-dragover="1"' : '';
  return `<div class="wt-item${selected ? ' wt-selected' : ''}${active ? ' wt-active' : ''}${node.archived ? ' wt-archived' : ''}${previewExpanded && !node.expanded ? ' wt-preview-expanded' : ''}" role="treeitem" aria-level="${node.depth + 1}"${hasChildren ? ` aria-expanded="${expanded}"` : ''} aria-selected="${selected}" data-tree-key="${esc(node.key)}" data-tree-kind="${esc(node.kind)}" data-tree-archived="${node.archived ? 'true' : 'false'}"${dragoverAttr}>
    <div class="wt-row" data-tree-row="${esc(node.key)}"${draggableAttr}${draggingAttr}${dropAttr}>
      ${chevron}
      <button type="button" class="wt-label-btn" data-tree-open="${esc(node.key)}" data-tree-row-target="${esc(node.key)}" tabindex="${ctx.focusKey === node.key ? '0' : '-1'}" aria-label="${esc(aria)}"${node.archived ? ' aria-disabled="true"' : ''}${active ? ' data-tree-current="true"' : ''}><span class="wt-kind-icon" aria-hidden="true">${esc(icon)}</span><span class="wt-label" dir="auto">${esc(label)}</span>${treeEntryChipsHtml(node, ctx)}</button>
      <button type="button" class="wt-more" data-tree-more="${esc(node.key)}" ${moreActionsAttr(t, label)} aria-haspopup="menu" aria-expanded="${ctx.menuKey === node.key}" tabindex="-1">⋯</button>
    </div>${children}</div>`;
}

/**
 * Visible pre-order row keys (model.visibleOrder is already in that order).
 * `options.searchQuery` (or a bare string) overrides the persisted query so a
 * caller-rendered view+search pair and its roving tab stop share one source.
 */
export function treeVisibleKeys(model, view = 'all_workspaces', options = {}) {
  if (!model) return [];
  const effectiveView = view || model.view || 'all_workspaces';
  const override = typeof options === 'string'
    ? options
    : (options && options.searchQuery !== undefined ? options.searchQuery : undefined);
  const query = normalizeTreeSearchQuery(override !== undefined ? override : (model.searchQuery ?? ''));
  if (query) return effectiveTreeSearch(model, effectiveView, query).results.map((entry) => entry.key);
  if (effectiveView !== 'tree' && effectiveView !== 'all_workspaces') {
    const smart = (model.smartViews || []).find((entry) => entry.id === effectiveView);
    return smart ? smart.items.map((item) => item.key) : [];
  }
  return (model.visibleOrder || []).slice();
}

export function treeRovingKey(model, ui = {}) {
  const view = ui.view || (model && model.view) || 'all_workspaces';
  const keys = treeVisibleKeys(model, view, ui.searchQuery !== undefined ? { searchQuery: ui.searchQuery } : {});
  if (!keys.length) return null;
  const wanted = [ui.focusKey, ui.selectedId, ui.activeKey].filter(Boolean);
  for (const key of wanted) if (keys.includes(key)) return key;
  return keys[0];
}

export function renderWorkspaceTreeSmartViewsHtml(model, ui = {}) {
  const t = tOf(ui);
  const view = normalizeTreeView(ui.view || (model && model.view) || 'all_workspaces');
  const smart = new Map((model.smartViews || []).map((entry) => [entry.id, entry]));
  const buttons = TREE_UI_SMART_VIEW_IDS.map((id) => {
    const entry = smart.get(id) || { id, label: null, count: 0 };
    const label = pairText(t, SMART_VIEW_TEXT[id], null) || entry.label || id;
    const count = entry.count ?? 0;
    const title = tx(t, 'wtSmartTitle', '{label}: {count} items', { label, count });
    return `<button type="button" class="wt-smart-view" data-tree-view="${esc(id)}" aria-pressed="${view === id}" title="${esc(title)}"><span class="wt-smart-label">${esc(label)}</span><span class="wt-smart-count" aria-hidden="true">${esc(count)}</span></button>`;
  }).join('');
  return `<div class="wt-smart" role="group" aria-label="${esc(tx(t, 'wtSmartViews', 'Smart views'))}">${buttons}</div>`;
}

export function renderWorkspaceTreeDestinationHtml(model, route = {}, ui = {}) {
  const t = tOf(ui);
  const dest = workspaceTreeDestination(model, route, t);
  const state = dest.archived ? ' archived' : (dest.sendable ? ' sendable' : ' blocked');
  const note = dest.reason
    ? `<div class="wt-destination-note" role="status">${esc(dest.reason)}</div>`
    : `<div class="wt-destination-note">${esc(tx(t, 'wtDestinationNote', 'Sending here uses the current project and conversation.'))}</div>`;
  return `<div class="wt-destination${state}" data-tree-destination="1" data-tree-sendable="${dest.sendable ? 'true' : 'false'}" data-tree-archived="${dest.archived ? 'true' : 'false'}">
    <span class="wt-destination-kicker">${esc(tx(t, 'wtDestinationKicker', 'Current destination'))}</span>
    <span class="wt-destination-label" data-tree-destination-label="1" dir="auto">${esc(dest.label)}</span>
    ${note}
  </div>`;
}

export function renderWorkspaceTreeScopeHtml(model, ui = {}) {
  const t = tOf(ui);
  const scope = model.workspaceId || '';
  const options = [`<option value=""${scope ? '' : ' selected'}>${esc(tx(t, 'wtViewAll', 'All Workspaces'))}</option>`]
    .concat((model.workspaces || []).map((workspace) => `<option value="${esc(workspace.id)}"${scope === workspace.id ? ' selected' : ''}>${esc(workspace.name || workspace.label || workspace.id)}</option>`))
    .join('');
  return `<div class="wt-scope-row"><label class="wt-scope-label" for="wt-scope-select">${esc(tx(t, 'wtScopeLabel', 'Tree scope'))}</label><select id="wt-scope-select" class="soft-select wt-scope-select" data-tree-scope="1">${options}</select></div>`;
}

export function renderWorkspaceTreeModesHtml(model, ui = {}) {
  const t = tOf(ui);
  const enabled = model.enabledModes || WORKSPACE_TREE_MODES;
  const buttons = WORKSPACE_TREE_MODES.map((mode) => {
    const on = model.mode === mode;
    const allowed = enabled.includes(mode);
    const label = modeText(t, mode);
    const title = allowed
      ? tx(t, 'wtModePaneTitle', 'Pane mode: {mode}', { mode: label })
      : tx(t, 'wtModeDisabledTitle', '{mode} is disabled in Settings — this pane keeps its current mode until you switch it.', { mode: label });
    return `<button type="button" class="wt-mode-btn" data-tree-mode="${esc(mode)}" aria-pressed="${on}"${allowed ? '' : ' aria-disabled="true" disabled'} title="${esc(title)}">${esc(label)}</button>`;
  }).join('');
  const warning = model.modeEnabled === false
    ? `<div class="wt-mode-warning" role="status">${esc(tx(t, 'wtModeWarning', "This pane's mode ({mode}) is disabled in Settings. It stays on that mode; switch explicitly to an enabled mode.", { mode: modeText(t, model.mode) }))}</div>`
    : '';
  return `<div class="wt-mode-row" role="group" aria-label="${esc(tx(t, 'wtPaneModeAria', 'Pane mode'))}">${buttons}</div>${warning}`;
}

function viewText(t, view) {
  const id = normalizeTreeView(view);
  return pairText(t, SMART_VIEW_TEXT[id] || [null, 'All Workspaces'], 'All Workspaces');
}

function effectiveTreeSearch(model, view, query) {
  const wanted = normalizeTreeSearchQuery(query);
  const normalizedView = normalizeTreeView(view);
  if (model && model.search && model.search.query === wanted && model.search.view === normalizedView) return model.search;
  return searchWorkspaceTree(model, wanted, { view: normalizedView });
}

/**
 * Search chrome: a labelled, bounded text field and one polite status line.
 * The query is persisted per window by the model (window.searchQuery); the UI
 * only renders it. Cleared state has no clear button and no result list.
 */
export function renderWorkspaceTreeSearchHtml(model, ui = {}) {
  const t = tOf(ui);
  const view = ui.view || (model && model.view) || 'all_workspaces';
  const query = normalizeTreeSearchQuery(ui.searchQuery !== undefined ? ui.searchQuery : (model && model.searchQuery));
  const search = effectiveTreeSearch(model, view, query);
  const searchLabel = tx(t, 'search', 'Search');
  const summary = query
    ? `${tx(t, 'wtSmartTitle', '{label}: {count} items', { label: viewText(t, view), count: search.count })} · “${search.query}”`
    : '';
  return `<div class="wt-scope-row wt-search-row" role="search" data-tree-search="1">
    <label class="wt-scope-label" for="wt-search-input">${esc(searchLabel)}</label>
    <input class="input wt-search-input" id="wt-search-input" type="search" name="workspace-tree-search" enterkeyhint="search" autocomplete="off" maxlength="${WORKSPACE_TREE_SEARCH_MAX}" data-tree-search-input="1" placeholder="${esc(searchLabel)}" aria-label="${esc(`${searchLabel} — ${viewText(t, view)}`)}" value="${esc(query)}" />
    ${query ? `<button type="button" class="wt-refresh wt-search-clear" data-tree-search-clear="1" aria-label="${esc(tx(t, 'settingsSearchClear', 'Clear'))}" title="${esc(tx(t, 'settingsSearchClear', 'Clear'))}">✕</button>` : ''}
  </div>
  <div class="wt-search-summary muted small" role="status" aria-live="polite" data-tree-search-summary="1">${esc(summary)}</div>`;
}

function renderSearchResultsHtml(model, view, ctx, query) {
  const t = tOf(ctx);
  const search = effectiveTreeSearch(model, view, query);
  if (!search.active) return '';
  if (!search.results.length) {
    return `<div class="wt-empty muted small" role="status" data-tree-search-empty="1">${esc(tx(t, 'wtSmartEmpty', '{label}: no items', { label: `${viewText(t, view)} · “${search.query}”` }))}</div>`;
  }
  const rows = search.results
    .map((entry) => flatEntryRowHtml(entry, { ...ctx, showBreadcrumb: true }))
    .join('');
  const truncated = search.truncated
    ? `<div class="wt-empty muted small" role="status" data-tree-search-truncated="1" data-tree-search-shown="${esc(search.results.length)}" data-tree-search-total="${esc(search.count)}">${esc(search.results.length)} / ${esc(search.count)}</div>`
    : '';
  return `<div class="wt-list wt-search-results" id="wt-search-results" role="list" aria-label="${esc(`${tx(t, 'search', 'Search')} — ${viewText(t, view)}`)}" data-tree-search-results="1" data-tree-search-count="${esc(search.count)}">${rows}</div>${truncated}`;
}

/** Apply a device-local pin order to the model's pin references (stable). */
export function orderTreePins(pins, order) {
  const list = Array.isArray(pins) ? pins.slice() : [];
  if (!Array.isArray(order) || !order.length) return list;
  const byKey = new Map(list.map((pin) => [pin.key, pin]));
  const out = [];
  const seen = new Set();
  for (const key of order) {
    const pin = byKey.get(key);
    if (pin && !seen.has(key)) { out.push(pin); seen.add(key); }
  }
  for (const pin of list) if (!seen.has(pin.key)) { out.push(pin); seen.add(pin.key); }
  return out;
}

/** Pure pin reorder: move `key` before/after `overKey` in the key list. */
export function reorderTreePinKeys(keys, key, overKey, position) {
  const list = Array.isArray(keys) ? keys.slice() : [];
  if (!list.includes(key) || !list.includes(overKey) || key === overKey) return null;
  const without = list.filter((entry) => entry !== key);
  let index = without.indexOf(overKey);
  if (index < 0) return null;
  if (position === 'after') index += 1;
  without.splice(index, 0, key);
  return without;
}

export function renderWorkspaceTreePinsHtml(model, ctx = {}) {
  const t = tOf(ctx);
  const pins = orderTreePins(model.pins || [], ctx.pinOrder);
  if (!pins.length) return '';
  const chips = pins.map((pin) => {
    const kind = kindText(t, pin.kind);
    const title = tx(t, 'wtPinChipTitle', '{kind}: {label}', { kind, label: pin.label });
    const aria = tx(t, 'wtOpenPinned', 'Open pinned {kind}: {label}', { kind, label: pin.label });
    const unpin = tx(t, 'wtUnpinAria', 'Unpin {label}', { label: pin.label });
    return `<span class="wt-pin-chip" role="listitem" data-tree-pin="${esc(pin.key)}" data-tree-kind="${esc(pin.kind)}" data-tree-draggable="true">
      <button type="button" class="wt-pin-open" data-tree-open="${esc(pin.key)}" title="${esc(title)}" aria-label="${esc(aria)}">${esc(KIND_ICON[pin.kind] || '•')} <span class="wt-pin-label" dir="auto">${esc(pin.label)}</span></button>
      <button type="button" class="wt-pin-unpin" data-tree-unpin="${esc(pin.key)}" aria-label="${esc(unpin)}" title="${esc(unpin)}">×</button>
    </span>`;
  }).join('');
  return `<div class="wt-pins" role="group" aria-label="${esc(tx(t, 'wtPinnedAria', 'Pinned items — counted once'))}"><span class="wt-pins-title">${esc(tx(t, 'wtPinned', 'Pinned'))} <span class="wt-pins-count" aria-hidden="true">${esc(pins.length)}</span></span><div class="wt-pin-list" role="list">${chips}</div></div>`;
}

function renderTreeRegionHtml(model, ctx) {
  const t = tOf(ctx);
  const roots = model.tree || [];
  if (!roots.length) {
    return `<div class="wt-empty muted small" role="status">${esc(tx(t, 'wtEmptyTree', 'No workspace is available in this tree scope yet.'))}</div>`;
  }
  return `<div class="wt-tree" role="tree" aria-label="${esc(tx(t, 'wtPaneAria', 'Workspace tree'))}" data-tree-role="tree">${roots.map((root) => treeNodeHtml(root, ctx)).join('')}</div>`;
}

function renderSmartListHtml(model, view, ctx) {
  const t = tOf(ctx);
  const smart = (model.smartViews || []).find((entry) => entry.id === view);
  if (!smart || !smart.items.length) {
    return `<div class="wt-empty muted small" role="status">${esc(smart ? tx(t, 'wtSmartEmpty', '{label}: no items', { label: pairText(t, SMART_VIEW_TEXT[view] || [null, smart.label], smart.label) }) : tx(t, 'wtSmartUnavailable', 'Smart view unavailable'))}</div>`;
  }
  const label = pairText(t, SMART_VIEW_TEXT[view] || [null, smart.label], smart.label);
  return `<div class="wt-list" role="list" aria-label="${esc(label)}" data-tree-smart-list="${esc(view)}">${smart.items.map((entry) => flatEntryRowHtml(entry, ctx)).join('')}</div>`;
}

export function renderWorkspaceTreeBodyHtml(model, ui = {}) {
  const view = ui.view || (model && model.view) || 'all_workspaces';
  const query = normalizeTreeSearchQuery(ui.searchQuery !== undefined ? ui.searchQuery : (model && model.searchQuery));
  const ctx = {
    selectedId: model.selection ? model.selection.selectedId : null,
    activeKey: ui.activeKey ?? null,
    menuKey: ui.menuKey ?? null,
    focusKey: treeRovingKey(model, { ...ui, view, searchQuery: query }),
    model,
    t: tOf(ui),
    previewExpanded: Array.isArray(ui.previewExpanded) ? ui.previewExpanded : [],
    draggingKey: ui.draggingKey || null,
    drop: ui.drop || null,
    dragEnabled: view === 'all_workspaces' || view === 'tree',
  };
  if (query) return renderSearchResultsHtml(model, view, ctx, query);
  if (view === 'all_workspaces' || view === 'tree') return renderTreeRegionHtml(model, ctx);
  return renderSmartListHtml(model, view, ctx);
}

export function renderWorkspaceTreePaneHtml(model, ui = {}) {
  const t = tOf(ui);
  if (!model) return `<div class="wt-pane wt-loading" role="status">${esc(tx(t, 'wtLoading', 'Loading workspace tree…'))}</div>`;
  const view = ui.view || model.view || 'all_workspaces';
  const busy = ui.busy ? ' aria-busy="true"' : '';
  const notice = ui.notice ? `<div class="wt-notice" role="status" aria-live="polite" data-tree-notice="1">${esc(ui.notice)}</div>` : '';
  const error = ui.error ? `<div class="wt-error" role="alert" data-tree-error="1">${esc(ui.error)}</div>` : '';
  const undoLabel = ui.undo && ui.undo.label ? ui.undo.label : (t ? tx(t, 'wtItemFallback', 'item') : 'item');
  const undo = ui.undo && ui.undo.token ? `<div class="wt-undo" role="status" aria-live="polite" data-tree-undo-bar="1"><span>${esc(tx(t, 'wtTrashedItem', 'Trashed “{label}”.', { label: undoLabel }))}</span> <button type="button" class="btn small" data-tree-undo="${esc(ui.undo.token)}">${esc(tx(t, 'wtUndo', 'Undo'))}</button></div>` : '';
  const menu = ui.menu && ui.menuHtml ? ui.menuHtml : '';
  const live = `<div class="sr-only wt-live" role="status" aria-live="polite" aria-atomic="true" data-tree-live="1">${esc(ui.live || '')}</div>`;
  return `<section class="wt-pane" id="${WORKSPACE_TREE_PANE_ID}" data-tree-pane="1" aria-label="${esc(tx(t, 'wtPaneAria', 'Workspace tree'))}"${busy}>
    <div class="wt-pane-head"><span class="wt-pane-title">${esc(tx(t, 'wtPaneTitle', 'Workspace tree'))}</span><span class="wt-revision muted small" title="${esc(tx(t, 'wtRevTitle', 'Tree content revision'))}">${esc(tx(t, 'wtRevWord', 'rev'))} ${esc(model.revision ?? 0)}</span><button type="button" class="wt-refresh" data-tree-refresh="1" aria-label="${esc(tx(t, 'wtRefresh', 'Refresh workspace tree'))}" title="${esc(tx(t, 'wtRefresh', 'Refresh workspace tree'))}">↻</button></div>
    ${renderWorkspaceTreeDestinationHtml(model, ui.route || {}, ui)}
    ${renderWorkspaceTreeSearchHtml(model, ui)}
    ${renderWorkspaceTreeScopeHtml(model, ui)}
    ${renderWorkspaceTreeModesHtml(model, ui)}
    ${renderWorkspaceTreeSmartViewsHtml(model, ui)}
    ${notice}${error}
    <div class="wt-body" data-tree-view-body="${esc(view)}">${renderWorkspaceTreeBodyHtml(model, ui)}</div>
    ${renderWorkspaceTreePinsHtml(model, ui)}
    ${undo}${menu}${live}
  </section>`;
}

// ---------------------------------------------------------------------------
// Action menu (one item set for ellipsis, right-click, keyboard, long-press)
// ---------------------------------------------------------------------------

/**
 * Per-kind menu items in a fixed order. `disabled` carries a reason tooltip.
 * Destructive/cross-scope items are never executed directly: the client opens
 * the preview dialog first.
 */
export function treeMenuItems(node, options = {}) {
  const t = tOf(options);
  if (!node) return [];
  const archived = Boolean(node.archived);
  const kind = node.kind;
  const items = [];
  const add = (id, label, extra = {}) => items.push({ id, label, ...extra });
  if (archived) add('restore', tx(t, 'wtMenuRestore', 'Restore'), { shortcut: 'R' });
  else add('open', tx(t, 'wtMenuOpen', 'Open'), { shortcut: 'Enter', ariaKeyshortcuts: 'Enter' });
  if (!archived) {
    add('pin', tx(t, node.pinned ? 'wtMenuUnpin' : 'wtMenuPin', node.pinned ? 'Unpin' : 'Pin'), { shortcut: 'P', ariaKeyshortcuts: 'P' });
    add('favorite', tx(t, node.favorite ? 'wtMenuUnfavorite' : 'wtMenuFavorite', node.favorite ? 'Unfavorite' : 'Favorite'), { shortcut: 'F', ariaKeyshortcuts: 'F' });
    add('rename', tx(t, 'wtMenuRename', 'Rename…'), { shortcut: 'F2', ariaKeyshortcuts: 'F2' });
    add('appearance', tx(t, 'wtMenuAppearance', 'Change icon / colour…'), {});
  }
  if (!archived && (kind === 'workspace' || kind === 'folder' || kind === 'project')) add('newFolder', tx(t, 'wtMenuNewFolder', 'New folder here…'), {});
  if (!archived && (kind === 'workspace' || kind === 'folder')) add('newChat', tx(t, 'wtMenuNewChat', 'New chat here…'), {});
  if (!archived && kind === 'project') add('newProjectChat', tx(t, 'wtMenuNewProjectChat', 'New project chat…'), {});
  if (kind !== 'workspace') add('move', tx(t, 'wtMenuMove', 'Move to…'), { shortcut: 'M', ariaKeyshortcuts: 'M', disabled: archived, reason: archived ? tx(t, 'wtMoveDisabledArchived', 'Restore the item before moving it.') : undefined });
  if (kind !== 'workspace') {
    if (archived) add('restore', tx(t, 'wtMenuRestore', 'Restore'), { shortcut: 'R' });
    else add('archive', tx(t, 'wtMenuArchive', 'Archive…'), { destructive: true });
    if (!archived) add('trash', tx(t, 'wtMenuTrash', 'Trash…'), { destructive: true });
  } else if (!archived) {
    add('archive', tx(t, 'wtMenuArchiveWorkspace', 'Archive workspace…'), { destructive: true });
  }
  add('copyLink', tx(t, 'wtMenuCopyLink', 'Copy link'), {});
  void options;
  // The Restore row for archived items is emitted first; drop the later dupe.
  const seen = new Set();
  return items.filter((item) => { if (seen.has(item.id)) return false; seen.add(item.id); return true; });
}

export function renderWorkspaceTreeMenuHtml(node, items, opts = {}) {
  const t = tOf(opts);
  if (!node) return '';
  const rows = items.map((item, index) => {
    const ariaKey = item.ariaKeyshortcuts ? ` aria-keyshortcuts="${esc(item.ariaKeyshortcuts)}"` : '';
    const shortcut = item.shortcut ? `<span class="wt-menu-shortcut" aria-hidden="true">${esc(item.shortcut)}</span>` : '';
    const disabled = item.disabled ? ` disabled aria-disabled="true" title="${esc(item.reason || tx(t, 'wtUnavailable', 'Unavailable'))}"` : '';
    return `<button type="button" role="menuitem" class="wt-menu-item${item.destructive ? ' wt-menu-destructive' : ''}" data-tree-action="${esc(item.id)}" tabindex="${index === 0 ? '0' : '-1'}"${ariaKey}${disabled}><span class="wt-menu-label" dir="auto">${esc(item.label)}</span>${shortcut}</button>`;
  }).join('');
  return `<div class="wt-menu" role="menu" aria-label="${esc(tx(t, 'wtActionsFor', 'Actions for {label}', { label: node.label }))}" data-tree-menu="${esc(node.key)}" tabindex="-1" aria-keyshortcuts="Escape">${rows}</div>`;
}

// ---------------------------------------------------------------------------
// Drag / drop planning (pure; mirrors planTreeMove's refusal rules)
// ---------------------------------------------------------------------------

function labelKey(value) { return String(value ?? '').trim().toLowerCase(); }

// A canonical project chat (projectId present) belongs to its project: its
// workspace comes from that project, so it cannot cross workspaces alone.
// A repository-free general chat is overlay state and may cross. Mirrors the
// WorkspaceTreeStore.move guard so drag and Move-to agree with the server.
function treeChatCrossesWithProject(node) {
  return Boolean(node && node.kind === 'chat' && node.projectId);
}

/**
 * Pure drop planner. `ratio` is (pointerY - rowTop) / rowHeight.
 * Returns either `{ ok:false, reason }` or the exact same-workspace `move`
 * request fields the server store expects (targetParentId/targetIndex) plus
 * `needsPreview` when the drop crosses a workspace boundary.
 */
export function planTreeDrop(model, key, targetKey, ratio = 0.5) {
  const index = (model && model.index) || {};
  const node = index[key];
  const target = index[targetKey];
  if (!node) return { ok: false, reason: 'source-missing' };
  if (!target) return { ok: false, reason: 'target-missing' };
  if (node.kind === 'workspace') return { ok: false, reason: 'workspace-not-movable' };
  if (node.archived) return { ok: false, reason: 'source-archived' };
  if (node.key === target.key) return { ok: false, reason: 'self' };
  if (Array.isArray(target.path) && target.path.includes(key)) return { ok: false, reason: 'cycle' };
  if (target.archived) return { ok: false, reason: 'archived' };
  const allowed = TREE_ALLOWED_PARENT_KINDS[node.kind] || [];
  const insideAllowed = allowed.includes(target.kind);
  const r = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
  let position;
  if (insideAllowed && (target.kind === 'workspace' || (r > 0.25 && r < 0.75))) position = 'inside';
  else position = r < 0.5 ? 'before' : 'after';

  let targetParentId;
  let targetIndex;
  if (position === 'inside') {
    targetParentId = target.key;
    targetIndex = Object.keys(index).filter((childKey) => {
      const child = index[childKey];
      return child && child.parentId === target.key && child.key !== key;
    }).length;
  } else {
    targetParentId = target.parentId || null;
    if (!targetParentId) return { ok: false, reason: 'invalid-parent-kind' };
    const parentNode = index[targetParentId];
    if (!parentNode) return { ok: false, reason: 'target-missing' };
    if (parentNode.archived) return { ok: false, reason: 'archived' };
    if (!allowed.includes(parentNode.kind)) return { ok: false, reason: 'invalid-parent-kind' };
    const siblings = Object.keys(index)
      .map((k) => index[k])
      .filter((child) => child && child.parentId === targetParentId && child.key !== key)
      .sort(compareTreeItems);
    const at = siblings.findIndex((child) => child.key === target.key);
    if (at < 0) return { ok: false, reason: 'target-missing' };
    targetIndex = position === 'before' ? at : at + 1;
  }
  const parent = index[targetParentId];
  if (!parent) return { ok: false, reason: 'target-missing' };
  if (parent.archived) return { ok: false, reason: 'archived' };
  if (!allowed.includes(parent.kind)) return { ok: false, reason: 'invalid-parent-kind' };
  // Repos have one canonical owner (repositories.project_id). A placement-only
  // move under another project would nest the row under a project it does not
  // belong to and route to the old project, so only the canonical project key
  // is a valid destination.
  if (node.kind === 'repo' && node.projectId && targetParentId !== `project:${node.projectId}`) {
    return { ok: false, reason: 'repo-project-mismatch' };
  }
  const duplicate = Object.keys(index)
    .map((k) => index[k])
    .find((child) => child && child.key !== key && child.parentId === targetParentId
      && child.kind === node.kind && labelKey(child.label) === labelKey(node.label));
  if (duplicate) return { ok: false, reason: 'duplicate-target', duplicateKey: duplicate.key };
  const crossWorkspace = parent.workspaceId !== node.workspaceId;
  if (crossWorkspace && !['project', 'folder', 'chat'].includes(node.kind)) {
    return { ok: false, reason: 'cross-scope-unsupported' };
  }
  if (crossWorkspace && treeChatCrossesWithProject(node)) {
    return { ok: false, reason: 'cross-scope-unsupported' };
  }
  return {
    ok: true,
    key,
    targetKey,
    position,
    targetParentId,
    targetIndex,
    targetWorkspaceId: parent.workspaceId,
    crossWorkspace,
    needsPreview: crossWorkspace,
  };
}

// ---------------------------------------------------------------------------
// Move To dialog targets
// ---------------------------------------------------------------------------

export function treeMoveTargets(model, key) {
  const node = model.index ? model.index[key] : null;
  if (!node) return [];
  const allowed = TREE_ALLOWED_PARENT_KINDS[node.kind] || [];
  const out = [];
  for (const candidate of Object.values(model.index || {})) {
    if (!allowed.includes(candidate.kind)) continue;
    if (candidate.key === key) continue;
    if (candidate.archived) continue;
    if (candidate.path && candidate.path.includes(key)) continue; // descendant/self → cycle
    if (node.kind === 'repo' && node.projectId && candidate.key !== `project:${node.projectId}`) continue;
    if (candidate.workspaceId !== node.workspaceId) {
      // Only project + overlay folder cross a workspace boundary in this slice,
      // plus a repository-free general chat. A project chat follows its project
      // (moving the project is the supported path) and is never offered here.
      if (node.kind === 'chat') {
        if (treeChatCrossesWithProject(node)) continue;
      } else if (node.kind !== 'project' && node.kind !== 'folder') continue;
    }
    out.push({
      key: candidate.key,
      label: candidate.label,
      kind: candidate.kind,
      depth: candidate.depth,
      workspaceId: candidate.workspaceId,
      crossWorkspace: candidate.workspaceId !== node.workspaceId,
      currentParent: candidate.key === node.parentId,
    });
  }
  const rank = { workspace: 0, folder: 1, project: 2 };
  return out.sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0)
    || (rank[a.kind] - rank[b.kind]) || (a.depth - b.depth) || String(a.label).localeCompare(String(b.label)));
}

export function renderWorkspaceTreeMoveDialogHtml(model, key, targets, opts = {}) {
  const t = tOf(opts);
  const node = model.index ? model.index[key] : null;
  if (!node) return '';
  const options = targets.map((target, index) => {
    const selected = opts.selectedTarget === target.key;
    const kind = kindText(t, target.kind);
    const cross = target.crossWorkspace ? tx(t, 'wtAnotherWorkspace', ' · another workspace') : '';
    const current = target.currentParent ? tx(t, 'wtCurrentParent', ' · current') : '';
    return `<button type="button" role="option" class="wt-move-option" id="wt-move-opt-${index}" data-tree-move-target="${esc(target.key)}" aria-selected="${selected}" tabindex="${selected ? '0' : '-1'}"><span class="wt-move-option-label" dir="auto">${esc(target.label)}</span><span class="wt-move-option-kind">${esc(kind)}${esc(cross)}${esc(current)}</span></button>`;
  }).join('');
  return `<div class="wt-dialog wt-move-dialog" data-tree-move-dialog="1">
    <h2 id="v3-modal-title">${esc(tx(t, 'wtMoveTitle', 'Move “{label}” to…', { label: node.label }))}</h2>
    <p class="muted small">${esc(tx(t, 'wtMoveDescription', 'Choose a valid parent. Archived items, the item itself and its own subtree are excluded. An impact preview is shown before anything moves.'))}</p>
    <div class="wt-move-list" role="listbox" aria-label="${esc(tx(t, 'wtMoveDestination', 'Move destination'))}" id="wt-move-list">${options || `<p class="muted small">${esc(tx(t, 'wtMoveNone', 'No valid destination.'))}</p>`}</div>
    <div class="form-actions"><button type="button" class="btn primary" id="wt-move-confirm"${opts.selectedTarget ? '' : ' disabled'}>${esc(tx(t, 'wtMoveHere', 'Move here'))}</button><button type="button" class="btn" id="wt-dialog-cancel">${esc(tx(t, 'wtCancel', 'Cancel'))}</button></div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Impact preview dialog
// ---------------------------------------------------------------------------

export function treeImpactConfirmLabel(action, t = null) {
  return action === 'trash' ? tx(t, 'wtImpactVerbTrash', 'Trash') : action === 'move' ? tx(t, 'wtImpactVerbMove', 'Move') : tx(t, 'wtImpactVerbArchive', 'Archive');
}

export function renderWorkspaceTreeImpactDialogHtml(preview, node, opts = {}) {
  const t = tOf(opts);
  if (!preview) return '';
  const label = preview.target && preview.target.label ? preview.target.label : (node && node.label) || 'item';
  const action = preview.action || 'archive';
  const verb = treeImpactConfirmLabel(action, t);
  const active = preview.activeWork || {};
  const busy = opts.busy ? ' disabled' : '';
  const needDecision = preview.requiresActiveWorkDecision === true;
  const decision = opts.decision === true;
  const confirmDisabled = busy || (needDecision && !decision) ? ' disabled' : '';
  const decisionBlock = needDecision
    ? `<div class="wt-impact-decision"><label for="wt-impact-keep"><input type="checkbox" id="wt-impact-keep" data-tree-keep="1"${decision ? ' checked' : ''} /> <strong>${esc(tx(t, 'wtImpactDecision', 'Keep existing active work running'))}</strong></label><p class="muted small">${esc(tx(t, 'wtImpactDecisionHelp', 'Confirmed: existing runs and schedules keep running unchanged. This does not pause or stop anything. Pause/stop is not wired yet, so “keep” is the only available decision.'))}</p></div>`
    : `<p class="muted small">${esc(tx(t, 'wtImpactNoActive', 'No active runs or schedules are counted for this item.'))}</p>`;
  return `<div class="wt-dialog wt-impact-dialog" data-tree-impact-dialog="1" data-tree-impact-action="${esc(action)}">
    <h2 id="v3-modal-title">${esc(tx(t, 'wtImpactTitle', '{verb} “{label}”?', { verb, label }))}</h2>
    <p class="muted small">${esc(tx(t, 'wtImpactDescription', 'This is a real impact preview from the current rows. Nothing has changed yet. Counts: active work, history, memory, permissions, dependencies.'))}</p>
    ${opts.error ? `<div class="wt-error" role="alert">${esc(opts.error)}</div>` : ''}
    <div class="wt-impact-grid">
      <div class="wt-impact-card" data-tree-impact-group="active"><h3>${esc(tx(t, 'wtImpactActiveWork', 'Active work'))}</h3><p><strong>${esc(active.runningRuns ?? 0)}</strong> ${esc(tx(t, 'wtImpactRunningRuns', 'running runs'))} · <strong>${esc(active.queuedRuns ?? 0)}</strong> ${esc(tx(t, 'wtImpactQueued', 'queued'))} · <strong>${esc(active.activeSchedules ?? preview.schedules ?? 0)}</strong> ${esc(tx(t, 'wtImpactActiveSchedules', 'active schedules'))}</p></div>
      <div class="wt-impact-card" data-tree-impact-group="history"><h3>${esc(tx(t, 'wtImpactHistory', 'History'))}</h3><p><strong>${esc(preview.history ?? 0)}</strong> ${esc(tx(t, 'wtImpactPromptRuns', 'prompt runs'))}</p></div>
      <div class="wt-impact-card" data-tree-impact-group="memory"><h3>${esc(tx(t, 'wtImpactMemory', 'Memory'))}</h3><p><strong>${esc(preview.memory ?? 0)}</strong> ${esc(tx(t, 'wtImpactMemoryEntries', 'memory entries'))}</p></div>
      <div class="wt-impact-card" data-tree-impact-group="permissions"><h3>${esc(tx(t, 'wtImpactPermissions', 'Permissions'))}</h3><p><strong>${esc(preview.permissions ?? 0)}</strong> ${esc(tx(t, 'wtImpactActiveGrants', 'active grants'))}</p></div>
      <div class="wt-impact-card" data-tree-impact-group="dependencies"><h3>${esc(tx(t, 'wtImpactDependencies', 'Dependencies'))}</h3><p><strong>${esc(preview.dependencies ?? 0)}</strong> ${esc(tx(t, 'wtImpactDependencyLinks', 'dependency links'))}</p></div>
    </div>
    ${decisionBlock}
    <div class="form-actions"><button type="button" class="btn primary" id="wt-impact-confirm"${confirmDisabled}>${esc(verb)}</button><button type="button" class="btn" id="wt-dialog-cancel">${esc(tx(t, 'wtCancel', 'Cancel'))}</button></div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Small form dialogs (create / rename / appearance)
// ---------------------------------------------------------------------------

export function renderWorkspaceTreeTextDialogHtml(opts = {}) {
  const t = tOf(opts);
  const title = opts.title || tx(t, 'wtNewName', 'New name');
  const value = opts.value || '';
  const fieldLabel = opts.fieldLabel || tx(t, 'wtNameLabel', 'Name');
  const hint = opts.hint ? `<p class="muted small">${esc(opts.hint)}</p>` : '';
  return `<div class="wt-dialog wt-text-dialog" data-tree-text-dialog="${esc(opts.dialog || 'text')}">
    <h2 id="v3-modal-title">${esc(title)}</h2>${hint}
    <label class="wt-field" for="wt-dialog-name"><span>${esc(fieldLabel)}</span><input class="input" id="wt-dialog-name" type="text" maxlength="160" value="${esc(value)}" autocomplete="off" dir="auto" /></label>
    <div class="form-actions"><button type="button" class="btn primary" id="wt-dialog-confirm">${esc(opts.confirmLabel || tx(t, 'wtSave', 'Save'))}</button><button type="button" class="btn" id="wt-dialog-cancel">${esc(tx(t, 'wtCancel', 'Cancel'))}</button></div>
  </div>`;
}

const ACCENT_TEXT = Object.freeze([
  ['', 'wtAccentDefault', 'Default'], ['blue', 'wtAccentBlue', 'Blue'], ['green', 'wtAccentGreen', 'Green'],
  ['amber', 'wtAccentAmber', 'Amber'], ['rose', 'wtAccentRose', 'Rose'], ['violet', 'wtAccentViolet', 'Violet'],
]);

export function renderWorkspaceTreeAppearanceDialogHtml(node, opts = {}) {
  const t = tOf(opts);
  const accents = ACCENT_TEXT;
  const currentAccent = node.accent || '';
  const options = accents.map(([value, key, fallback]) => `<option value="${esc(value)}"${currentAccent === value ? ' selected' : ''}>${esc(tx(t, key, fallback))}</option>`).join('');
  return `<div class="wt-dialog wt-appearance-dialog" data-tree-appearance-dialog="1">
    <h2 id="v3-modal-title">${esc(tx(t, 'wtAppearanceTitle', 'Icon & colour — {label}', { label: node.label }))}</h2>
    <p class="muted small">${esc(tx(t, 'wtAppearanceDesc', 'A short lowercase icon token and an accent palette token (or #rrggbb). Leave blank to clear.'))}</p>
    <label class="wt-field" for="wt-appearance-icon"><span>${esc(tx(t, 'wtIconToken', 'Icon token'))}</span><input class="input" id="wt-appearance-icon" type="text" maxlength="40" value="${esc(node.icon || '')}" autocomplete="off" /></label>
    <label class="wt-field" for="wt-appearance-accent"><span>${esc(tx(t, 'wtAccent', 'Accent'))}</span><select class="select" id="wt-appearance-accent">${options}</select></label>
    <label class="wt-field" for="wt-appearance-accent-custom"><span>${esc(tx(t, 'wtCustomAccent', 'Custom accent (#rrggbb, optional)'))}</span><input class="input" id="wt-appearance-accent-custom" type="text" maxlength="7" value="${esc(/^#[0-9a-fA-F]{6}$/.test(currentAccent) ? currentAccent : '')}" autocomplete="off" /></label>
    <div class="form-actions"><button type="button" class="btn primary" id="wt-dialog-confirm">${esc(tx(t, 'wtSaveAppearance', 'Save appearance'))}</button><button type="button" class="btn" id="wt-dialog-cancel">${esc(tx(t, 'wtCancel', 'Cancel'))}</button></div>
  </div>`;
}
