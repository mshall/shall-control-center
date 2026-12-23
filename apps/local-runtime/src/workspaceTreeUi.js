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

import { TREE_ALLOWED_PARENT_KINDS, WORKSPACE_TREE_MODES } from './workspaceTree.js';

export const WORKSPACE_TREE_UI_VERSION = 1;
export const WORKSPACE_TREE_PANE_ID = 'v3-workspace-tree';

export const TREE_UI_SMART_VIEW_IDS = Object.freeze([
  'all_workspaces', 'recent', 'running_now', 'needs_attention', 'blocked', 'favorites', 'scheduled', 'archived',
]);
export const TREE_UI_VIEW_IDS = Object.freeze(['tree', ...TREE_UI_SMART_VIEW_IDS]);

const SMART_VIEW_LABELS = Object.freeze({
  all_workspaces: 'All Workspaces',
  recent: 'Recent',
  running_now: 'Running Now',
  needs_attention: 'Needs My Attention',
  blocked: 'Blocked',
  favorites: 'Favorites',
  scheduled: 'Scheduled',
  archived: 'Archived',
});

const KIND_ICON = Object.freeze({ workspace: '▦', project: '▸', repo: '⎇', folder: '▸', chat: '▤' });
const KIND_TEXT = Object.freeze({ workspace: 'Workspace', project: 'Project', repo: 'Repository', folder: 'Folder', chat: 'Chat' });
const MODE_LABELS = Object.freeze({ chat: 'Chat', code: 'Code', game: 'Game Studio' });
const STATUS_GLYPH = Object.freeze({
  'loader-circle': '↻', 'circle-check': '✓', 'circle-slash': '⊘',
  'circle-dashed': '◌', hand: '✋', 'pause-circle': '⏸',
});
// Existing theme tokens only (no new CSS custom properties): the frozen
// design-token baseline counts every `--x:` declaration in v3-style.css.
const STATUS_COLOR_VAR = Object.freeze({
  in_progress: 'var(--blue)', done: 'var(--green)', blocked: 'var(--red)',
  pending: 'var(--muted)', action_needed: 'var(--orange)',
  paused: 'color-mix(in srgb, var(--accent) 60%, var(--blue))',
});

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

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
export function workspaceTreeDestination(model, route = {}) {
  const index = (model && model.index) || {};
  const workspaces = (model && model.workspaces) || [];
  const workspaceId = route.workspaceId ?? null;
  const workspace = workspaces.find((entry) => entry.id === workspaceId) || index[`workspace:${workspaceId}`] || null;
  const project = route.projectId ? index[`project:${route.projectId}`] : null;
  const chat = route.conversationId ? index[`chat:${route.conversationId}`] : null;
  const archived = Boolean((project && project.archived) || (chat && chat.archived));
  const parts = [];
  parts.push(workspace ? (workspace.label || workspace.name || workspaceId) : (workspaceId || 'No workspace'));
  if (project) parts.push(project.label);
  if (chat) parts.push(chat.label);
  else if (route.view === 'chat' && route.experience !== 'game') parts.push('New chat');
  let reason = null;
  if (!route.workspaceId) reason = 'No workspace selected — choose one before sending.';
  else if (!route.projectId) reason = 'No project selected — prompts cannot be sent until you open a project.';
  else if (archived) reason = 'Archived — restore this item before sending new work.';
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
    label: parts.join(' › '),
  };
}

export function treeStatusChipHtml(status) {
  if (!status || typeof status !== 'object') return '';
  const id = typeof status.id === 'string' ? status.id : '';
  if (!id) return '';
  const glyph = STATUS_GLYPH[status.icon] || '◌';
  const aria = status.ariaLabel || status.text || id;
  const color = STATUS_COLOR_VAR[id] || 'var(--muted)';
  return `<span class="wt-status wt-status-${esc(id)}" data-tree-status="${esc(id)}" style="--wt-status-color:${color}" role="img" aria-label="${esc(aria)}" title="${esc(aria)}"><span class="wt-status-icon" data-tree-icon="${esc(status.icon || '')}" aria-hidden="true">${glyph}</span><span class="wt-status-text">${esc(status.text || id)}</span></span>`;
}

export function treeArchivedChipHtml(node) {
  if (!node || !node.archived) return '';
  return `<span class="wt-archived-chip" data-tree-archived-chip="1" title="Archived — restore before new work">Archived</span>`;
}

function treeEntryChipsHtml(entry) {
  const bits = [];
  if (entry.pinned) bits.push('<span class="wt-pin-mark" aria-hidden="true" title="Pinned">◆</span>');
  bits.push(treeStatusChipHtml(entry.status));
  bits.push(treeArchivedChipHtml(entry));
  return bits.join('');
}

/** Flat entry row (smart views, pins): the same entry builder as tree rows. */
function flatEntryRowHtml(entry, ctx = {}) {
  const selected = ctx.selectedId === entry.key;
  const active = ctx.activeKey === entry.key;
  const icon = KIND_ICON[entry.kind] || '•';
  const kindText = KIND_TEXT[entry.kind] || entry.kind;
  const label = entry.label || entry.key;
  const aria = `${kindText}: ${label}`;
  return `<div class="wt-row wt-flat-row${selected ? ' wt-selected' : ''}${active ? ' wt-active' : ''}${entry.archived ? ' wt-archived' : ''}" role="listitem" data-tree-key="${esc(entry.key)}" data-tree-kind="${esc(entry.kind)}" data-tree-archived="${entry.archived ? 'true' : 'false'}" data-tree-row="${esc(entry.key)}">
    <span class="wt-kind-icon" aria-hidden="true">${esc(icon)}</span>
    <button type="button" class="wt-label-btn" data-tree-open="${esc(entry.key)}" tabindex="-1" aria-label="${esc(aria)}${entry.archived ? ' (archived)' : ''}"${entry.archived ? ' aria-disabled="true"' : ''}${active ? ' data-tree-current="true"' : ''}><span class="wt-label">${esc(label)}</span>${treeEntryChipsHtml(entry)}</button>
    <button type="button" class="wt-more" data-tree-more="${esc(entry.key)}" aria-label="More actions for ${esc(label)}" aria-haspopup="menu" aria-expanded="${ctx.menuKey === entry.key}" tabindex="-1">⋯</button>
  </div>`;
}

function treeNodeHtml(node, ctx) {
  const isRoot = node.kind === 'workspace';
  const selected = ctx.selectedId === node.key;
  const active = ctx.activeKey === node.key;
  const expanded = Boolean(node.expanded);
  const hasChildren = node.childCount > 0;
  const icon = KIND_ICON[node.kind] || '•';
  const label = node.label || node.key;
  const kindText = KIND_TEXT[node.kind] || node.kind;
  const chevron = (!isRoot && hasChildren)
    ? `<button type="button" class="wt-chevron" data-tree-toggle="${esc(node.key)}" aria-label="${esc((expanded ? 'Collapse ' : 'Expand ') + label)}" aria-expanded="${expanded}" tabindex="-1">${expanded ? '▾' : '▸'}</button>`
    : '<span class="wt-chevron-spacer" aria-hidden="true"></span>';
  const children = expanded && node.children && node.children.length
    ? `<div class="wt-children" role="group">${node.children.map((child) => treeNodeHtml(child, ctx)).join('')}</div>`
    : '';
  const aria = `${kindText}: ${label}${node.archived ? ' (archived)' : ''}${node.pinned ? ' · pinned' : ''}`;
  return `<div class="wt-item${selected ? ' wt-selected' : ''}${active ? ' wt-active' : ''}${node.archived ? ' wt-archived' : ''}" role="treeitem" aria-level="${node.depth + 1}"${hasChildren ? ` aria-expanded="${expanded}"` : ''} aria-selected="${selected}" data-tree-key="${esc(node.key)}" data-tree-kind="${esc(node.kind)}" data-tree-archived="${node.archived ? 'true' : 'false'}">
    <div class="wt-row" data-tree-row="${esc(node.key)}">
      ${chevron}
      <button type="button" class="wt-label-btn" data-tree-open="${esc(node.key)}" data-tree-row-target="${esc(node.key)}" tabindex="${ctx.focusKey === node.key ? '0' : '-1'}" aria-label="${esc(aria)}"${node.archived ? ' aria-disabled="true"' : ''}${active ? ' data-tree-current="true"' : ''}><span class="wt-kind-icon" aria-hidden="true">${esc(icon)}</span><span class="wt-label">${esc(label)}</span>${treeEntryChipsHtml(node)}</button>
      <button type="button" class="wt-more" data-tree-more="${esc(node.key)}" aria-label="More actions for ${esc(label)}" aria-haspopup="menu" aria-expanded="${ctx.menuKey === node.key}" tabindex="-1">⋯</button>
    </div>${children}</div>`;
}

/** Visible pre-order row keys (model.visibleOrder is already in that order). */
export function treeVisibleKeys(model, view = 'all_workspaces') {
  if (!model) return [];
  if (view !== 'tree' && view !== 'all_workspaces') {
    const smart = (model.smartViews || []).find((entry) => entry.id === view);
    return smart ? smart.items.map((item) => item.key) : [];
  }
  return (model.visibleOrder || []).slice();
}

export function treeRovingKey(model, ui = {}) {
  const view = ui.view || 'all_workspaces';
  const keys = treeVisibleKeys(model, view);
  if (!keys.length) return null;
  const wanted = [ui.focusKey, ui.selectedId, ui.activeKey].filter(Boolean);
  for (const key of wanted) if (keys.includes(key)) return key;
  return keys[0];
}

export function renderWorkspaceTreeSmartViewsHtml(model, ui = {}) {
  const view = ui.view || 'all_workspaces';
  const smart = new Map((model.smartViews || []).map((entry) => [entry.id, entry]));
  const buttons = TREE_UI_SMART_VIEW_IDS.map((id) => {
    const entry = smart.get(id) || { id, label: SMART_VIEW_LABELS[id], count: 0 };
    const label = entry.label || SMART_VIEW_LABELS[id];
    return `<button type="button" class="wt-smart-view" data-tree-view="${esc(id)}" aria-pressed="${view === id}" title="${esc(label)}: ${esc(entry.count ?? 0)} item${(entry.count ?? 0) === 1 ? '' : 's'}"><span class="wt-smart-label">${esc(label)}</span><span class="wt-smart-count" aria-hidden="true">${esc(entry.count ?? 0)}</span></button>`;
  }).join('');
  return `<div class="wt-smart" role="group" aria-label="Smart views">${buttons}</div>`;
}

export function renderWorkspaceTreeDestinationHtml(model, route = {}) {
  const dest = workspaceTreeDestination(model, route);
  const state = dest.archived ? ' archived' : (dest.sendable ? ' sendable' : ' blocked');
  const note = dest.reason ? `<div class="wt-destination-note" role="status">${esc(dest.reason)}</div>` : '<div class="wt-destination-note">Sending here uses the current project and conversation.</div>';
  return `<div class="wt-destination${state}" data-tree-destination="1" data-tree-sendable="${dest.sendable ? 'true' : 'false'}" data-tree-archived="${dest.archived ? 'true' : 'false'}">
    <span class="wt-destination-kicker">Current destination</span>
    <span class="wt-destination-label" data-tree-destination-label="1">${esc(dest.label)}</span>
    ${note}
  </div>`;
}

export function renderWorkspaceTreeScopeHtml(model, ui = {}) {
  const scope = model.workspaceId || '';
  const options = [`<option value=""${scope ? '' : ' selected'}>All Workspaces</option>`]
    .concat((model.workspaces || []).map((workspace) => `<option value="${esc(workspace.id)}"${scope === workspace.id ? ' selected' : ''}>${esc(workspace.name || workspace.label || workspace.id)}</option>`))
    .join('');
  return `<div class="wt-scope-row"><label class="wt-scope-label" for="wt-scope-select">Tree scope</label><select id="wt-scope-select" class="soft-select wt-scope-select" data-tree-scope="1">${options}</select></div>`;
}

export function renderWorkspaceTreeModesHtml(model, ui = {}) {
  const enabled = model.enabledModes || WORKSPACE_TREE_MODES;
  const buttons = WORKSPACE_TREE_MODES.map((mode) => {
    const on = model.mode === mode;
    const allowed = enabled.includes(mode);
    const label = MODE_LABELS[mode] || mode;
    const title = allowed ? `Pane mode: ${label}` : `${label} is disabled in Settings — this pane keeps its current mode until you switch it.`;
    return `<button type="button" class="wt-mode-btn" data-tree-mode="${esc(mode)}" aria-pressed="${on}"${allowed ? '' : ' aria-disabled="true" disabled'} title="${esc(title)}">${esc(label)}</button>`;
  }).join('');
  const warning = model.modeEnabled === false
    ? `<div class="wt-mode-warning" role="status">This pane's mode (${esc(MODE_LABELS[model.mode] || model.mode)}) is disabled in Settings. It stays on that mode; switch explicitly to an enabled mode.</div>`
    : '';
  return `<div class="wt-mode-row" role="group" aria-label="Pane mode">${buttons}</div>${warning}`;
}

export function renderWorkspaceTreePinsHtml(model, ctx = {}) {
  const pins = model.pins || [];
  if (!pins.length) return '';
  const chips = pins.map((pin) => `<button type="button" class="wt-pin-chip" data-tree-open="${esc(pin.key)}" title="${esc(`${KIND_TEXT[pin.kind] || pin.kind}: ${pin.label}`)}" aria-label="Open pinned ${esc(KIND_TEXT[pin.kind] || pin.kind)}: ${esc(pin.label)}">${esc(KIND_ICON[pin.kind] || '•')} ${esc(pin.label)}</button>`).join('');
  return `<div class="wt-pins" role="group" aria-label="Pinned items — counted once"><span class="wt-pins-title">Pinned <span class="wt-pins-count" aria-hidden="true">${esc(pins.length)}</span></span><div class="wt-pin-list">${chips}</div></div>`;
}

function renderTreeRegionHtml(model, ctx) {
  const roots = model.tree || [];
  if (!roots.length) {
    return '<div class="wt-empty muted small" role="status">No workspace is available in this tree scope yet.</div>';
  }
  return `<div class="wt-tree" role="tree" aria-label="Workspace tree" data-tree-role="tree">${roots.map((root) => treeNodeHtml(root, ctx)).join('')}</div>`;
}

function renderSmartListHtml(model, view, ctx) {
  const smart = (model.smartViews || []).find((entry) => entry.id === view);
  if (!smart || !smart.items.length) {
    return `<div class="wt-empty muted small" role="status">${esc(smart ? `${smart.label}: no items` : 'Smart view unavailable')}</div>`;
  }
  return `<div class="wt-list" role="list" aria-label="${esc(smart.label)}" data-tree-smart-list="${esc(view)}">${smart.items.map((entry) => flatEntryRowHtml(entry, ctx)).join('')}</div>`;
}

export function renderWorkspaceTreeBodyHtml(model, ui = {}) {
  const view = ui.view || 'all_workspaces';
  const ctx = {
    selectedId: model.selection ? model.selection.selectedId : null,
    activeKey: ui.activeKey ?? null,
    menuKey: ui.menuKey ?? null,
    focusKey: treeRovingKey(model, ui),
  };
  if (view === 'all_workspaces' || view === 'tree') return renderTreeRegionHtml(model, ctx);
  return renderSmartListHtml(model, view, ctx);
}

export function renderWorkspaceTreePaneHtml(model, ui = {}) {
  if (!model) return '<div class="wt-pane wt-loading" role="status">Loading workspace tree…</div>';
  const view = ui.view || 'all_workspaces';
  const busy = ui.busy ? ' aria-busy="true"' : '';
  const notice = ui.notice ? `<div class="wt-notice" role="status" aria-live="polite" data-tree-notice="1">${esc(ui.notice)}</div>` : '';
  const error = ui.error ? `<div class="wt-error" role="alert" data-tree-error="1">${esc(ui.error)}</div>` : '';
  const undo = ui.undo && ui.undo.token ? `<div class="wt-undo" role="status" aria-live="polite" data-tree-undo-bar="1"><span>Trashed “${esc(ui.undo.label || 'item')}”.</span> <button type="button" class="btn small" data-tree-undo="${esc(ui.undo.token)}">Undo</button></div>` : '';
  const menu = ui.menu && ui.menuHtml ? ui.menuHtml : '';
  return `<section class="wt-pane" id="${WORKSPACE_TREE_PANE_ID}" data-tree-pane="1" aria-label="Workspace tree"${busy}>
    <div class="wt-pane-head"><span class="wt-pane-title">Workspace tree</span><span class="wt-revision muted small" title="Tree content revision">rev ${esc(model.revision ?? 0)}</span><button type="button" class="wt-refresh" data-tree-refresh="1" aria-label="Refresh workspace tree" title="Refresh workspace tree">↻</button></div>
    ${renderWorkspaceTreeDestinationHtml(model, ui.route || {})}
    ${renderWorkspaceTreeScopeHtml(model, ui)}
    ${renderWorkspaceTreeModesHtml(model, ui)}
    ${renderWorkspaceTreeSmartViewsHtml(model, ui)}
    ${notice}${error}
    <div class="wt-body" data-tree-view-body="${esc(view)}">${renderWorkspaceTreeBodyHtml(model, ui)}</div>
    ${renderWorkspaceTreePinsHtml(model, ui)}
    ${undo}${menu}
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
  if (!node) return [];
  const archived = Boolean(node.archived);
  const kind = node.kind;
  const items = [];
  const add = (id, label, extra = {}) => items.push({ id, label, ...extra });
  if (archived) add('restore', 'Restore', { shortcut: 'R' });
  else add('open', 'Open', { shortcut: 'Enter', ariaKeyshortcuts: 'Enter' });
  if (!archived) {
    add('pin', node.pinned ? 'Unpin' : 'Pin', { shortcut: 'P', ariaKeyshortcuts: 'P' });
    add('favorite', node.favorite ? 'Unfavorite' : 'Favorite', { shortcut: 'F', ariaKeyshortcuts: 'F' });
    add('rename', 'Rename…', { shortcut: 'F2', ariaKeyshortcuts: 'F2' });
    add('appearance', 'Change icon / colour…', {});
  }
  if (!archived && (kind === 'workspace' || kind === 'folder' || kind === 'project')) add('newFolder', 'New folder here…', {});
  if (!archived && (kind === 'workspace' || kind === 'folder')) add('newChat', 'New chat here…', {});
  if (!archived && kind === 'project') add('newProjectChat', 'New project chat…', {});
  if (kind !== 'workspace') add('move', 'Move to…', { shortcut: 'M', ariaKeyshortcuts: 'M', disabled: archived, reason: archived ? 'Restore the item before moving it.' : undefined });
  if (kind !== 'workspace') {
    if (archived) add('restore', 'Restore', { shortcut: 'R' });
    else add('archive', 'Archive…', { destructive: true });
    if (!archived) add('trash', 'Trash…', { destructive: true });
  } else if (!archived) {
    add('archive', 'Archive workspace…', { destructive: true });
  }
  add('copyLink', 'Copy link', {});
  void options;
  // The Restore row for archived items is emitted first; drop the later dupe.
  const seen = new Set();
  return items.filter((item) => { if (seen.has(item.id)) return false; seen.add(item.id); return true; });
}

export function renderWorkspaceTreeMenuHtml(node, items, opts = {}) {
  if (!node) return '';
  const rows = items.map((item, index) => {
    const ariaKey = item.ariaKeyshortcuts ? ` aria-keyshortcuts="${esc(item.ariaKeyshortcuts)}"` : '';
    const shortcut = item.shortcut ? `<span class="wt-menu-shortcut" aria-hidden="true">${esc(item.shortcut)}</span>` : '';
    const disabled = item.disabled ? ` disabled aria-disabled="true" title="${esc(item.reason || 'Unavailable')}"` : '';
    return `<button type="button" role="menuitem" class="wt-menu-item${item.destructive ? ' wt-menu-destructive' : ''}" data-tree-action="${esc(item.id)}" tabindex="${index === 0 ? '0' : '-1'}"${ariaKey}${disabled}><span class="wt-menu-label">${esc(item.label)}</span>${shortcut}</button>`;
  }).join('');
  return `<div class="wt-menu" role="menu" aria-label="Actions for ${esc(node.label)}" data-tree-menu="${esc(node.key)}" tabindex="-1" aria-keyshortcuts="Escape">${rows}</div>`;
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
    if (candidate.workspaceId !== node.workspaceId) {
      // Only project + overlay folder cross a workspace boundary in this slice.
      if (node.kind !== 'project' && node.kind !== 'folder') continue;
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
  const node = model.index ? model.index[key] : null;
  if (!node) return '';
  const options = targets.map((target, index) => {
    const selected = opts.selectedTarget === target.key;
    const kindText = KIND_TEXT[target.kind] || target.kind;
    const cross = target.crossWorkspace ? ' · another workspace' : '';
    const current = target.currentParent ? ' · current' : '';
    return `<button type="button" role="option" class="wt-move-option" id="wt-move-opt-${index}" data-tree-move-target="${esc(target.key)}" aria-selected="${selected}" tabindex="${selected ? '0' : '-1'}"><span class="wt-move-option-label">${esc(target.label)}</span><span class="wt-move-option-kind">${esc(kindText)}${esc(cross)}${esc(current)}</span></button>`;
  }).join('');
  return `<div class="wt-dialog wt-move-dialog" data-tree-move-dialog="1">
    <h2 id="v3-modal-title">Move “${esc(node.label)}” to…</h2>
    <p class="muted small">Choose a valid parent. Archived items, the item itself and its own subtree are excluded. An impact preview is shown before anything moves.</p>
    <div class="wt-move-list" role="listbox" aria-label="Move destination" id="wt-move-list">${options || '<p class="muted small">No valid destination.</p>'}</div>
    <div class="form-actions"><button type="button" class="btn primary" id="wt-move-confirm"${opts.selectedTarget ? '' : ' disabled'}>Move here</button><button type="button" class="btn" id="wt-dialog-cancel">Cancel</button></div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Impact preview dialog
// ---------------------------------------------------------------------------

export function renderWorkspaceTreeImpactDialogHtml(preview, node, opts = {}) {
  if (!preview) return '';
  const label = preview.target && preview.target.label ? preview.target.label : (node && node.label) || 'item';
  const action = preview.action || 'archive';
  const verb = action === 'trash' ? 'Trash' : action === 'move' ? 'Move' : 'Archive';
  const active = preview.activeWork || {};
  const busy = opts.busy ? ' disabled' : '';
  const needDecision = preview.requiresActiveWorkDecision === true;
  const decision = opts.decision === true;
  const confirmDisabled = busy || (needDecision && !decision) ? ' disabled' : '';
  const decisionBlock = needDecision
    ? `<div class="wt-impact-decision"><label for="wt-impact-keep"><input type="checkbox" id="wt-impact-keep" data-tree-keep="1"${decision ? ' checked' : ''} /> <strong>Keep existing active work running</strong></label><p class="muted small">Confirmed: existing runs and schedules keep running unchanged. This does not pause or stop anything. Pause/stop is not wired yet, so “keep” is the only available decision.</p></div>`
    : '<p class="muted small">No active runs or schedules are counted for this item.</p>';
  return `<div class="wt-dialog wt-impact-dialog" data-tree-impact-dialog="1" data-tree-impact-action="${esc(action)}">
    <h2 id="v3-modal-title">${esc(verb)} “${esc(label)}”?</h2>
    <p class="muted small">This is a real impact preview from the current rows. Nothing has changed yet. Counts: active work, history, memory, permissions, dependencies.</p>
    ${opts.error ? `<div class="wt-error" role="alert">${esc(opts.error)}</div>` : ''}
    <div class="wt-impact-grid">
      <div class="wt-impact-card" data-tree-impact-group="active"><h3>Active work</h3><p><strong>${esc(active.runningRuns ?? 0)}</strong> running runs · <strong>${esc(active.queuedRuns ?? 0)}</strong> queued · <strong>${esc(active.activeSchedules ?? preview.schedules ?? 0)}</strong> active schedules</p></div>
      <div class="wt-impact-card" data-tree-impact-group="history"><h3>History</h3><p><strong>${esc(preview.history ?? 0)}</strong> prompt runs</p></div>
      <div class="wt-impact-card" data-tree-impact-group="memory"><h3>Memory</h3><p><strong>${esc(preview.memory ?? 0)}</strong> memory entries</p></div>
      <div class="wt-impact-card" data-tree-impact-group="permissions"><h3>Permissions</h3><p><strong>${esc(preview.permissions ?? 0)}</strong> active grants</p></div>
      <div class="wt-impact-card" data-tree-impact-group="dependencies"><h3>Dependencies</h3><p><strong>${esc(preview.dependencies ?? 0)}</strong> dependency links</p></div>
    </div>
    ${decisionBlock}
    <div class="form-actions"><button type="button" class="btn primary" id="wt-impact-confirm"${confirmDisabled}>${esc(verb)}</button><button type="button" class="btn" id="wt-dialog-cancel">Cancel</button></div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Small form dialogs (create / rename / appearance)
// ---------------------------------------------------------------------------

export function renderWorkspaceTreeTextDialogHtml(opts = {}) {
  const title = opts.title || 'New name';
  const value = opts.value || '';
  const fieldLabel = opts.fieldLabel || 'Name';
  const hint = opts.hint ? `<p class="muted small">${esc(opts.hint)}</p>` : '';
  return `<div class="wt-dialog wt-text-dialog" data-tree-text-dialog="${esc(opts.dialog || 'text')}">
    <h2 id="v3-modal-title">${esc(title)}</h2>${hint}
    <label class="wt-field" for="wt-dialog-name"><span>${esc(fieldLabel)}</span><input class="input" id="wt-dialog-name" type="text" maxlength="160" value="${esc(value)}" autocomplete="off" /></label>
    <div class="form-actions"><button type="button" class="btn primary" id="wt-dialog-confirm">${esc(opts.confirmLabel || 'Save')}</button><button type="button" class="btn" id="wt-dialog-cancel">Cancel</button></div>
  </div>`;
}

export function renderWorkspaceTreeAppearanceDialogHtml(node) {
  const accents = [
    ['', 'Default'], ['blue', 'Blue'], ['green', 'Green'], ['amber', 'Amber'], ['rose', 'Rose'], ['violet', 'Violet'],
  ];
  const currentAccent = node.accent || '';
  const options = accents.map(([value, label]) => `<option value="${esc(value)}"${currentAccent === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return `<div class="wt-dialog wt-appearance-dialog" data-tree-appearance-dialog="1">
    <h2 id="v3-modal-title">Icon &amp; colour — ${esc(node.label)}</h2>
    <p class="muted small">A short lowercase icon token and an accent palette token (or #rrggbb). Leave blank to clear.</p>
    <label class="wt-field" for="wt-appearance-icon"><span>Icon token</span><input class="input" id="wt-appearance-icon" type="text" maxlength="40" value="${esc(node.icon || '')}" autocomplete="off" /></label>
    <label class="wt-field" for="wt-appearance-accent"><span>Accent</span><select class="select" id="wt-appearance-accent">${options}</select></label>
    <label class="wt-field" for="wt-appearance-accent-custom"><span>Custom accent (#rrggbb, optional)</span><input class="input" id="wt-appearance-accent-custom" type="text" maxlength="7" value="${esc(/^#[0-9a-fA-F]{6}$/.test(currentAccent) ? currentAccent : '')}" autocomplete="off" /></label>
    <div class="form-actions"><button type="button" class="btn primary" id="wt-dialog-confirm">Save appearance</button><button type="button" class="btn" id="wt-dialog-cancel">Cancel</button></div>
  </div>`;
}

/** Static descriptors the client uses to pick the right confirm label. */
export function treeImpactConfirmLabel(action) {
  return action === 'trash' ? 'Trash' : action === 'move' ? 'Move' : 'Archive';
}
