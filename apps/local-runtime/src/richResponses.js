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
 * Render one model response with the shared rich renderer.
 * `renderRichResponse` is injected (the browser imports it from
 * /v3/render/index.js) so this helper stays dependency-free and unit-testable.
 * Falls back to the server's safe pre-rendered HTML when the renderer is
 * absent/throws; never throws and never fetches anything.
 */
export function renderRichMessageOutput(message, { renderRichResponse, viewPreferences } = {}) {
  if (!message || typeof message !== 'object') return null;
  const markdown = typeof message.output_text === 'string' && message.output_text.length > 0 ? message.output_text : null;
  if (markdown !== null && typeof renderRichResponse === 'function') {
    try {
      const rendered = renderRichResponse(markdown, {
        blockIdPrefix: richMessagePrefix(message.id),
        ...(viewPreferences ? { viewPreferences } : {}),
      });
      if (rendered && typeof rendered.html === 'string') return rendered.html;
    } catch { /* fall through to the server-rendered safe HTML */ }
  }
  return typeof message.output_html === 'string' && message.output_html.length > 0 ? message.output_html : null;
}

/** The exact original Markdown for copy/export, or '' when the row has none. */
export function richMessageMarkdown(message) {
  return typeof message?.output_text === 'string' ? message.output_text : '';
}

/** Download filename derived from a message title; ASCII-safe, always .md. */
export function richMarkdownFilename(title, id) {
  const raw = String(title ?? '').trim();
  const source = raw || `shall-response-${String(id ?? 'response')}`;
  const base = source
    .replace(/\.md$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || 'shall-response'}.md`;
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

/** Describe the focused rich control so focus can be restored across a patch. */
export function richFocusKey(element) {
  if (!element || typeof element.getAttribute !== 'function') return null;
  const view = element.getAttribute('data-rich-view-button');
  const action = element.getAttribute('data-rich-action');
  const block = element.getAttribute('data-rich-block');
  if (view && block) return `view:${view}|${block}`;
  if (action && block) return `action:${action}|${block}`;
  if (element.id) return `id:${element.id}`;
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
    for (const el of root.querySelectorAll('[data-rich-view-button], [data-rich-action]')) {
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
