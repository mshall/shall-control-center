// V7-A1-06 (SW-586) — browser-safe helpers for the live rich-response wiring.
//
// No Node APIs, no DOM required at import time. The v3 client serves this
// module at /v3/richResponses.js and the real `@shall/shall-render` browser
// modules at /v3/render/*.js. Everything here is deterministic: block ids and
// preferences must survive reloads, routes and restarts.

/** 32-bit FNV-1a over UTF-16 code units — stable, dependency-free, no crypto. */
export function richStableHash(value) {
  let hash = 0x811c9dc5;
  const text = String(value ?? '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic, per-message block-id namespace. The renderer accepts
 * /^[A-Za-z][A-Za-z0-9_-]{0,47}$/ and falls back to `rich` when invalid, so
 * two messages with the same content would otherwise share DOM ids and stored
 * Table/Original choices. `msg-` + sanitized prefix + hash of the full raw id
 * is unique even when two ids differ only in stripped characters.
 */
export function richMessagePrefix(messageId) {
  const raw = String(messageId ?? '');
  let slug = raw.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 28);
  if (!/^[A-Za-z]/.test(slug)) slug = `m${slug}`;
  const digest = richStableHash(raw).toString(36).padStart(7, '0').slice(-7);
  return `msg-${slug}-${digest}`;
}

/**
 * Stable ordinal block id for the block at `index` (0-based, parse order).
 *
 * The renderer's own block ids hash block content, so every appended streaming
 * chunk changes the id of the block being streamed — the reader's
 * Table/Original choice, focus and stored preference would reset on every
 * poll. Ordinal ids depend only on the per-message prefix and position, so an
 * append-only stream keeps the identity of every block already on screen.
 */
export function richBlockId(prefix, index) {
  return `${prefix}-b${Number(index) + 1}`;
}

/**
 * Block identity from the renderer's structural path (`blocks[2]`,
 * `blocks[2].items[0].children[1]`, …). Top-level blocks only depend on their
 * own index, so a nested list appearing inside an earlier block does not
 * renumber the blocks that follow it. Falls back to parse order when no path
 * is present.
 */
function richIdForEntry(prefix, entry, index) {
  const path = entry && typeof entry.path === 'string' ? entry.path : '';
  const match = /^blocks\[(\d+)\](.*)$/.exec(path);
  if (!match) return richBlockId(prefix, index);
  const topId = richBlockId(prefix, Number(match[1]));
  if (!match[2]) return topId;
  const suffix = match[2]
    .replace(/^\./, '')
    .replace(/items\[(\d+)\]\.children\[(\d+)\]/g, (_m, item, child) => `i${Number(item) + 1}c${Number(child) + 1}`)
    .replace(/blocks\[(\d+)\]/g, (_m, child) => `k${Number(child) + 1}`)
    .replace(/\./g, '');
  return suffix ? `${topId}-${suffix}` : topId;
}

const RICH_ID_ATTRIBUTE_RE = /\b(id|data-block-id|data-rich-block|aria-controls|aria-labelledby|aria-describedby|for|href)="([^"]*)"/g;

/**
 * Rewrite the renderer's content-hash block ids (and every id/reference that
 * embeds one: `-table`, `-panel-table`, `-panel-original`) to stable ordinal
 * ids. Takes the `renderRichResponse` result and returns the same shape; only
 * id-bearing attributes are touched, so all text stays byte-identical.
 */
export function richStabilizeBlockIds(rendered, prefix) {
  if (!rendered || typeof rendered.html !== 'string' || !prefix) return rendered;
  const entries = Array.isArray(rendered.blockIds) ? rendered.blockIds : [];
  if (entries.length === 0) return rendered;
  const map = new Map();
  entries.forEach((entry, index) => {
    const oldId = entry && typeof entry.id === 'string' ? entry.id : '';
    if (oldId) map.set(oldId, richIdForEntry(prefix, entry, index));
  });
  if (map.size === 0) return rendered;
  const longestFirst = [...map.keys()].sort((a, b) => b.length - a.length);
  const swapToken = (token) => {
    for (const oldId of longestFirst) {
      if (token === oldId) return map.get(oldId);
      if (token.startsWith(`${oldId}-`)) return `${map.get(oldId)}${token.slice(oldId.length)}`;
    }
    return token;
  };
  const html = rendered.html.replace(RICH_ID_ATTRIBUTE_RE, (whole, attr, value) => {
    let changed = false;
    const next = value.split(/(\s+)/).map((token) => {
      const swapped = swapToken(token);
      if (swapped !== token) changed = true;
      return swapped;
    });
    return changed ? `${attr}="${next.join('')}"` : whole;
  });
  const blockIds = entries.map((entry, index) => ({ ...entry, id: richIdForEntry(prefix, entry, index) }));
  return { ...rendered, html, blockIds };
}

/**
 * Translate remembered choices keyed by stable ordinal block ids into the
 * content-hash ids the renderer looks up. A pre-fix content-hash key is still
 * honoured when no stable key exists yet. Returns null when there is nothing
 * stable to apply (the renderer default is already correct).
 */
function richRendererPreferences(viewPreferences, entries, prefix) {
  if (!viewPreferences || typeof viewPreferences !== 'object' || entries.length === 0) return null;
  const snapshot = viewPreferences.blocks && typeof viewPreferences.blocks === 'object' && !Array.isArray(viewPreferences.blocks)
    ? viewPreferences : null;
  const blocks = snapshot ? snapshot.blocks : viewPreferences;
  if (!blocks || typeof blocks !== 'object') return null;
  const mapped = {};
  let any = false;
  entries.forEach((entry, index) => {
    const oldId = entry && typeof entry.id === 'string' ? entry.id : '';
    if (!oldId) return;
    const stableId = richIdForEntry(prefix, entry, index);
    const value = blocks[stableId] !== undefined ? blocks[stableId] : blocks[oldId];
    if (value !== undefined) { mapped[oldId] = value; any = true; }
  });
  if (!any) return null;
  return snapshot ? { ...snapshot, blocks: mapped } : mapped;
}

/**
 * Render one model response with the shared rich renderer.
 * `renderRichResponse` is injected (the browser imports it from
 * /v3/render/index.js) so this helper stays dependency-free and unit-testable.
 * Falls back to the server's safe pre-rendered HTML when the renderer is
 * absent/throws; never throws and never fetches anything.
 *
 * Block ids are stabilised to message-ordinal ids (`<prefix>-b1`, `-b2`, …)
 * so a streamed snapshot keeps each block's identity. Remembered views keyed
 * by those stable ids (or by the renderer's pre-fix content-hash ids) are
 * resolved through the renderer.
 */
export function renderRichMessageOutput(message, { renderRichResponse, viewPreferences } = {}) {
  if (!message || typeof message !== 'object') return null;
  const markdown = typeof message.output_text === 'string' && message.output_text.length > 0 ? message.output_text : null;
  if (markdown !== null && typeof renderRichResponse === 'function') {
    try {
      const prefix = richMessagePrefix(message.id);
      const rendered = renderRichResponse(markdown, {
        blockIdPrefix: prefix,
        ...(viewPreferences ? { viewPreferences } : {}),
      });
      if (rendered && typeof rendered.html === 'string') {
        const entries = Array.isArray(rendered.blockIds) ? rendered.blockIds : [];
        const mapped = richRendererPreferences(viewPreferences, entries, prefix);
        if (mapped) {
          const preferred = renderRichResponse(markdown, { blockIdPrefix: prefix, viewPreferences: mapped });
          if (preferred && typeof preferred.html === 'string') return richStabilizeBlockIds(preferred, prefix).html;
        }
        return richStabilizeBlockIds(rendered, prefix).html;
      }
    } catch { /* fall through to the server-rendered safe HTML */ }
  }
  return typeof message.output_html === 'string' && message.output_html.length > 0 ? message.output_html : null;
}

/** The exact original Markdown for copy/export, or '' when the row has none. */
export function richMessageMarkdown(message) {
  return typeof message?.output_text === 'string' ? message.output_text : '';
}

/**
 * Download filename derived from a message title. Unicode letters are kept
 * (an Arabic title no longer collapses to the generic fallback), path
 * separators / control / bidi-format characters become '-', and the result is
 * always a single `.md` filename without leading dots or Windows device names.
 */
export function richMarkdownFilename(title, id) {
  const raw = String(title ?? '').trim();
  // Both caps are code-point safe: slicing happens on code-point arrays, so
  // an astral letter (a surrogate pair) is never split into a lone surrogate.
  const idCleaned = String(id ?? 'response')
    .normalize('NFC')
    .replace(/\p{C}/gu, ' ')
    .replace(/[^\p{L}\p{N}\p{M}._-]+/gu, '-')
    .replace(/^[.-]+/, '')
    .replace(/[.-]+$/, '');
  const safeIdPart = Array.from(idCleaned).slice(0, 40).join('').replace(/[.-]+$/, '');
  const fallback = safeIdPart ? `shall-response-${safeIdPart}` : 'shall-response';
  const source = raw || fallback;
  const cleaned = source
    .replace(/\.md$/i, '')
    .normalize('NFC')
    .replace(/\p{C}/gu, ' ')
    .replace(/[^\p{L}\p{N}\p{M}._-]+/gu, '-')
    .replace(/^[.-]+/, '')
    .replace(/[.-]+$/, '');
  const base = Array.from(cleaned).slice(0, 80).join('').replace(/[.-]+$/, '');
  const safe = base || fallback;
  // Windows reserves the stem before the FIRST dot: CON.txt, NUL.tar.gz, ….
  const stem = safe.split('.')[0];
  return `${/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem) ? `_${safe}` : safe}.md`;
}

/** Stable route-scoped key for the chat transcript reconciliation memo. */
export function richChatKey(projectId, conversationId) {
  return `${String(projectId ?? '')}|${String(conversationId ?? '')}`;
}

/**
 * True when the current document selection is non-collapsed and touches
 * `root`. Used to defer replacing a streaming snapshot instead of destroying
 * the user's text selection (and the focus/caret that goes with it).
 */
export function selectionIntersects(root) {
  if (!root) return false;
  try {
    const selection = root.ownerDocument?.getSelection?.()
      ?? (typeof window !== 'undefined' ? window.getSelection?.() : null);
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    if (typeof range.intersectsNode === 'function') return range.intersectsNode(root);
    return root.contains(range.startContainer) || root.contains(range.endContainer);
  } catch {
    return false;
  }
}

// Every focusable control the rich renderer emits. Copy-cell buttons carry no
// data-rich-block of their own (there is one per row), so their block is found
// through the closest [data-block-id] ancestor below.
const RICH_FOCUS_CANDIDATES = '[data-rich-view-button], [data-rich-action], summary, a[href], [data-rich-table], [tabindex]';

function richClosestBlock(element) {
  try {
    if (typeof element.closest === 'function') return element.closest('[data-block-id]') || null;
  } catch { /* best-effort tree walk */ }
  return null;
}

function richClosestBlockId(element) {
  const direct = element.getAttribute('data-rich-block');
  if (direct) return direct;
  const block = richClosestBlock(element);
  if (block && typeof block.getAttribute === 'function') return block.getAttribute('data-block-id');
  return null;
}

/**
 * Zero-based DOM ordinal among controls with the SAME attribute value inside
 * the block. Copy-cell labels and link hrefs are not always unique (two
 * identical rows, two identical links), so the key must not rely on them
 * alone. Returns -1 when the block cannot be queried (older DOM shims).
 */
function richControlOrdinal(element, block, attribute, value) {
  try {
    if (!block || typeof block.querySelectorAll !== 'function') return -1;
    let ordinal = 0;
    for (const node of block.querySelectorAll(`[${attribute}]`)) {
      if (node === element) return ordinal;
      if (node.getAttribute(attribute) === value) ordinal += 1;
    }
  } catch { /* best-effort ordinal */ }
  return -1;
}

/**
 * Describe the focused rich control so focus can be restored across a patch.
 * Covers the renderer's view/action buttons plus the other keyboard-reachable
 * nodes (copy-cell buttons, details summaries, table regions, links) that
 * would otherwise lose focus on a streaming snapshot.
 */
export function richFocusKey(element) {
  if (!element || typeof element.getAttribute !== 'function') return null;
  const view = element.getAttribute('data-rich-view-button');
  const action = element.getAttribute('data-rich-action');
  const block = richClosestBlockId(element);
  if (view && block) return `view:${view}|${block}`;
  if (action && block) {
    // Block-scoped action buttons are unique per block; per-row copy buttons
    // need their accessible label AND their ordinal to tell them apart (two
    // identical labels in one block must not share a focus key).
    if (element.getAttribute('data-rich-block')) return `action:${action}|${block}`;
    const label = element.getAttribute('aria-label') || element.getAttribute('title') || '';
    const ordinal = richControlOrdinal(element, richClosestBlock(element), 'data-rich-action', action);
    return `action:${action}|${block}|${label}|${ordinal}`;
  }
  if (element.id) return `id:${element.id}`;
  if (!block) return null;
  const tag = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
  if (tag === 'summary') return `summary|${block}`;
  if (element.getAttribute('data-rich-table') !== null || element.getAttribute('role') === 'region') return `region|${block}`;
  if (tag === 'a') {
    const href = element.getAttribute('href') || '';
    const ordinal = richControlOrdinal(element, richClosestBlock(element), 'href', href);
    return `link|${block}|${href}|${ordinal}`;
  }
  return null;
}

export function captureRichFocus(root) {
  try {
    const active = root?.ownerDocument?.activeElement;
    if (!active || !root.contains(active)) return null;
    return richFocusKey(active);
  } catch {
    return null;
  }
}

/** Re-focus the equivalent control after an output container was repainted. */
export function restoreRichFocus(root, key) {
  if (!key || !root) return false;
  try {
    let target = null;
    for (const el of root.querySelectorAll(RICH_FOCUS_CANDIDATES)) {
      if (richFocusKey(el) === key) { target = el; break; }
    }
    if (!target && key.startsWith('id:')) target = root.ownerDocument.getElementById(key.slice(3));
    if (target && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      return true;
    }
  } catch { /* focus restoration is best-effort */ }
  return false;
}
