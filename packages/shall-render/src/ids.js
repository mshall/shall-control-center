// Deterministic per-block ids.
//
// Ids depend only on the block's content and its occurrence order among
// identical blocks — never on time, randomness, DOM state or the model. The
// same message rendered on the server and on the client therefore produces the
// same ids, which is what makes per-block display preferences and deep links
// stable across re-renders, history reloads and devices that share storage.

import { parseMarkdownToBlocks } from './parse.js';

const DEFAULT_PREFIX = 'rich';
const PREFIX_RE = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

/** Normalise an id scope prefix; invalid values fall back to `rich`. */
export function normalizeBlockIdPrefix(prefix) {
  return typeof prefix === 'string' && PREFIX_RE.test(prefix) ? prefix : DEFAULT_PREFIX;
}

// FNV-1a 32-bit, twice with different offsets, to get a compact 16-hex id that
// is stable across JS engines (no crypto/DOM dependency, browser-safe).
function fnv1a32(value, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/** Hash a block's own content (excluding ids / rendering options). */
export function hashBlockContent(block) {
  const signature = `${block.type}\u0000${stableStringify(block)}`;
  return `${fnv1a32(signature, 0x811c9dc5)}${fnv1a32(signature, 0x9e3779b9)}`;
}

function childEntries(block) {
  if (block.type === 'list') {
    const children = [];
    for (let i = 0; i < block.items.length; i += 1) {
      const item = block.items[i];
      const blocks = Array.isArray(item.children) ? item.children : [];
      for (let j = 0; j < blocks.length; j += 1) {
        children.push({ block: blocks[j], path: `items[${i}].children[${j}]` });
      }
    }
    return children;
  }
  if (block.type === 'blockquote' || block.type === 'callout' || block.type === 'details') {
    const blocks = Array.isArray(block.blocks) ? block.blocks : [];
    return blocks.map((child, index) => ({ block: child, path: `blocks[${index}]` }));
  }
  return [];
}

function coerceBlocks(input) {
  if (typeof input === 'string') return parseMarkdownToBlocks(input);
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.blocks)) return input.blocks;
  throw new TypeError('computeBlockIds expects Markdown, a blocks array or a message document');
}

/**
 * Assign deterministic ids to every block in a tree.
 * Returns `{ idsByBlock, entries }` where entries is a flat pre-order list of
 * `{ id, type, path }` (paths are JSON-path style relative to `blocks`).
 */
export function assignBlockIds(blocks, options = {}) {
  const prefix = normalizeBlockIdPrefix(options.prefix ?? options.blockIdPrefix);
  const idsByBlock = new WeakMap();
  const entries = [];
  const used = new Map();

  const visit = (block, path) => {
    if (!block || typeof block !== 'object') return;
    const base = hashBlockContent(block);
    const seen = (used.get(base) ?? 0) + 1;
    used.set(base, seen);
    const id = `${prefix}-${base}${seen > 1 ? `-${seen}` : ''}`;
    idsByBlock.set(block, id);
    entries.push({ id, type: block.type, path });
    for (const child of childEntries(block)) visit(child.block, `${path}.${child.path}`);
  };

  for (let i = 0; i < blocks.length; i += 1) visit(blocks[i], `blocks[${i}]`);
  return { idsByBlock, entries };
}

/**
 * Public helper: deterministic block ids for Markdown / blocks / a document.
 * Returns `[{ id, type, path }]` in document order.
 */
export function computeBlockIds(input, options = {}) {
  const blocks = coerceBlocks(input);
  return assignBlockIds(blocks, options).entries;
}

/** Stable short content hash (16 hex chars) for a block. */
export function blockContentHash(block) {
  return hashBlockContent(block);
}
