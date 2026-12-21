// Low-level escaping and allow-list helpers shared by the parser and renderer.
// This module deliberately has no dependencies and no DOM access.

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape a value for use in HTML text or a quoted HTML attribute. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

// A fenced-code language is used as a CSS class token; keep it to a small,
// harmless alphabet so provider-supplied info strings cannot inject markup or
// odd class names. Labels and `data-language` reuse this sanitized value.
const LANGUAGE_RE = /^[a-z0-9][a-z0-9_+#.-]{0,31}$/;

/** Lower-case and restrict a code language token; returns '' when unsafe. */
export function normalizeLanguage(value) {
  if (typeof value !== 'string') return '';
  const language = value.trim().toLowerCase();
  return LANGUAGE_RE.test(language) ? language : '';
}

const ALLOWED_LINK_RE = /^(?:https?:\/\/|mailto:)/i;
// Whitespace, control characters and backslashes are rejected in link targets.
// (Browsers normalise backslashes in special URLs; refusing them keeps the
// allow-listed scheme the only interpretation.)
const UNSAFE_URL_CHARS_RE = /[\u0000-\u0020\u007f\\]/;

/**
 * Validate a link target against the strict allow-list http(s) and mailto.
 * Returns the trimmed URL or null. Relative URLs, protocol-relative URLs,
 * javascript:, data:, vbscript: and every other scheme return null.
 */
export function sanitizeLinkUrl(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > 2048) return null;
  if (UNSAFE_URL_CHARS_RE.test(url)) return null;
  if (!ALLOWED_LINK_RE.test(url)) return null;
  if (/^https?:\/\//i.test(url)) {
    // Require a non-empty host after the scheme.
    const rest = url.replace(/^https?:\/\//i, '');
    if (!rest || rest.startsWith('/')) return null;
  } else if (/^mailto:/i.test(url) && url.length === 'mailto:'.length) {
    return null;
  }
  return url;
}

/** Boolean helper for callers that only need an allow/deny answer. */
export function isSafeLinkUrl(value) {
  return sanitizeLinkUrl(value) !== null;
}
