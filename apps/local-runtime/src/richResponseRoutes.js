// V7-A1-06 (SW-586) — static serving for the rich-response browser modules.
//
// The v3 client imports the real `@shall/shall-render` renderer core as browser
// ESM. The package is dependency-free, so the allow-listed source files can be
// served as-is (each imports only siblings under /v3/render/). This helper owns
// the allow-list; nothing is read from request input — every path is a
// constant and every body is read once at module load.
//
// Registered from app.js via one call; app.js keeps its 16,276-line base
// budget (the existing registration line gains the call).

import { readFileSync } from 'node:fs';
import { renderRichResponse } from '@shall/shall-render';
import { richMessagePrefix, richStabilizeBlockIds } from './richResponses.js';

const SHALL_RENDER_SRC = '../../../packages/shall-render/src/';

/** The complete, allow-listed browser module set (imports are siblings only). */
export const RICH_RENDER_MODULE_FILES = Object.freeze([
  'index.js', 'schema.js', 'parse.js', 'render.js', 'inline.js', 'escape.js', 'text.js', 'ids.js', 'list-table.js', 'preferences.js',
]);

/** Every static URL registered for the live rich-response wiring. */
export const RICH_RESPONSE_STATIC_PATHS = Object.freeze([
  '/v3/rich.css', '/v3/richResponses.js',
  ...RICH_RENDER_MODULE_FILES.map((name) => `/v3/render/${name}`),
]);

const JS_HEADERS = Object.freeze({
  'content-type': 'text/javascript; charset=utf-8',
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
});
const CSS_HEADERS = Object.freeze({
  'content-type': 'text/css; charset=utf-8',
  'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff',
});

const RICH_CSS = readFileSync(new URL(`${SHALL_RENDER_SRC}rich.css`, import.meta.url), 'utf8');
const RICH_RESPONSES_JS = readFileSync(new URL('./richResponses.js', import.meta.url), 'utf8');
const RICH_RENDER_MODULES = new Map(RICH_RENDER_MODULE_FILES.map((name) => [
  `/v3/render/${name}`,
  readFileSync(new URL(`${SHALL_RENDER_SRC}${name}`, import.meta.url), 'utf8'),
]));

export function registerRichResponseRoutes(app) {
  if (!app || typeof app.get !== 'function') {
    throw new TypeError('registerRichResponseRoutes requires an app with get()');
  }
  app.get('/v3/rich.css', (c) => c.body(RICH_CSS, 200, CSS_HEADERS));
  app.get('/v3/richResponses.js', (c) => c.body(RICH_RESPONSES_JS, 200, JS_HEADERS));
  for (const [path, source] of RICH_RENDER_MODULES) {
    app.get(path, (c) => c.body(source, 200, JS_HEADERS));
  }
  return { paths: [...RICH_RESPONSE_STATIC_PATHS], cssBytes: RICH_CSS.length };
}


/**
 * Server-side safe pre-render for a run row (the browser re-renders from
 * output_text with the same per-message prefix; this is the fallback payload
 * and the legacy output_html contract). Returns null when there is no text.
 */
export function renderPromptOutputHtml(run) {
  if (!run || typeof run.output_text !== 'string' || run.output_text.length === 0) return null;
  try {
    const prefix = richMessagePrefix(run.id);
    // Same stabilised ordinal block ids as the browser path (richResponses.js),
    // so the server fallback and a client render of the same row are byte-equal
    // and Table/Original choices survive a streaming snapshot.
    return richStabilizeBlockIds(renderRichResponse(run.output_text, { blockIdPrefix: prefix }), prefix).html;
  } catch {
    return null;
  }
}
