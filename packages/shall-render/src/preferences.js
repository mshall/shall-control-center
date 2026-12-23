// Per-block display preferences + dependency-free DOM controller.
//
// The renderer emits BOTH views for every list (table visible by default,
// original list hidden). Remembering which view a user picked is a pure
// storage concern handled here; the renderer itself never reads storage and
// makes no network/model calls.
//
// Usage (host / next UI slice):
//   const prefs = createViewPreferences(localStorage);
//   const html = renderMarkdownSafe(markdown, { viewPreferences: prefs.snapshot().blocks });
//   root.innerHTML = html;
//   const controller = createRichController(root, { preferences: prefs });
//   controller.applyPreferences();   // restore remembered Table/Original choices
//   // controller.setView(blockId, 'original'), controller.toggleView(blockId),
//   // controller.copyTable(blockId), controller.setExpanded(blockId, false) ...
//   controller.destroy();

export const RICH_VIEWS = Object.freeze(['table', 'original']);
export const RICH_VIEW_STORAGE_KEY = 'shall.rich.views.v1';
export const DEFAULT_RICH_VIEW = 'table';

/** Normalise a view name; returns null when it is neither table nor original. */
export function normalizeRichView(value) {
  return value === 'table' || value === 'original' ? value : null;
}

function defaultStorage() {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function emptyState() {
  return { defaultView: DEFAULT_RICH_VIEW, blocks: {} };
}

/**
 * Persistent per-block Table/Original preference store. Works with any
 * Storage-like object (`getItem`/`setItem`/`removeItem`); falls back to
 * in-memory state when storage is absent, blocked or throws (private mode).
 */
export function createViewPreferences(storage, options = {}) {
  const key = typeof options.key === 'string' && options.key ? options.key : RICH_VIEW_STORAGE_KEY;
  const backend = storage === undefined ? defaultStorage() : storage;
  let state = load();

  function load() {
    try {
      const raw = backend && typeof backend.getItem === 'function' ? backend.getItem(key) : null;
      if (typeof raw !== 'string' || raw === '') return emptyState();
      const parsed = JSON.parse(raw);
      const next = emptyState();
      if (parsed && typeof parsed === 'object') {
        const maybeDefault = normalizeRichView(parsed.defaultView);
        if (maybeDefault) next.defaultView = maybeDefault;
        if (parsed.blocks && typeof parsed.blocks === 'object' && !Array.isArray(parsed.blocks)) {
          for (const [blockId, view] of Object.entries(parsed.blocks)) {
            const normalized = normalizeRichView(view);
            if (normalized && typeof blockId === 'string' && blockId.length > 0) {
              next.blocks[blockId] = normalized;
            }
          }
        }
      }
      return next;
    } catch {
      return emptyState();
    }
  }

  function persist() {
    try {
      if (backend && typeof backend.setItem === 'function') backend.setItem(key, JSON.stringify(state));
    } catch {
      // Storage is a nice-to-have: keep the in-memory state for this session.
    }
  }

  return {
    key,
    /** Resolved view for a block: remembered block choice, else the default. */
    getView(blockId) {
      const stored = state.blocks[blockId];
      return stored ?? state.defaultView;
    },
    /** Only the explicitly remembered block choice (or null). */
    getStoredView(blockId) {
      return state.blocks[blockId] ?? null;
    },
    getDefaultView() {
      return state.defaultView;
    },
    setView(blockId, view) {
      if (typeof blockId !== 'string' || blockId.length === 0) return false;
      const normalized = normalizeRichView(view);
      if (!normalized) return false;
      state.blocks[blockId] = normalized;
      persist();
      return true;
    },
    setDefaultView(view) {
      const normalized = normalizeRichView(view);
      if (!normalized) return false;
      state.defaultView = normalized;
      persist();
      return true;
    },
    clearBlock(blockId) {
      if (!(blockId in state.blocks)) return false;
      delete state.blocks[blockId];
      persist();
      return true;
    },
    clear() {
      state = emptyState();
      try {
        if (backend && typeof backend.removeItem === 'function') backend.removeItem(key);
        else persist();
      } catch {
        // ignore
      }
      return true;
    },
    /** Plain JSON-safe copy ({ defaultView, blocks }). */
    snapshot() {
      return { defaultView: state.defaultView, blocks: { ...state.blocks } };
    },
  };
}

function normalizeWhitespace(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Plain text to copy for one table cell (excludes copy-button chrome). */
export function richCellText(cell) {
  if (!cell) return '';
  if (typeof cell.querySelector === 'function') {
    const value = cell.querySelector('.rich-cell-value');
    if (value) return normalizeWhitespace(value.textContent ?? '');
    const checkbox = cell.querySelector('input[type="checkbox"]');
    if (checkbox) return normalizeWhitespace(checkbox.getAttribute('aria-label') ?? '');
  }
  return normalizeWhitespace(cell.textContent ?? '');
}

/**
 * Tab-separated copy/export of a rendered table in DOM order. Cells use their
 * visible text (not markdown/pseudo-elements); tabs/newlines inside a cell are
 * flattened so the TSV stays well-formed.
 */
export function richTableToTsv(table) {
  if (!table || typeof table.querySelectorAll !== 'function') return '';
  const rows = Array.from(table.querySelectorAll('tr'));
  return rows
    .map((row) => {
      const cells = Array.from(row.querySelectorAll('th, td'));
      return cells
        .map((cell) => richCellText(cell).replace(/\t/g, ' ').replace(/\r?\n/g, ' '))
        .join('\t');
    })
    .join('\n');
}

function clipboardFromEnvironment() {
  try {
    return typeof navigator !== 'undefined' && navigator.clipboard ? navigator.clipboard : null;
  } catch {
    return null;
  }
}

/**
 * Wire the declarative rich-block controls inside `root`:
 *   - `[data-rich-view-button]` → per-block Table/Original toggle (remembered)
 *   - `[data-rich-action="copy-cell"]` → clipboard text of that cell
 *   - `[data-rich-action="copy-table"]` → TSV of that table
 *   - `[data-rich-action="expand"]` → collapse/expand long tables
 *
 * Uses a single delegated click listener and `aria-pressed`/`aria-expanded`/
 * `hidden` attributes already present in the rendered HTML. No fetches, no
 * innerHTML, no eval: only attribute/text/class changes on existing nodes.
 */
export function createRichController(root, options = {}) {
  if (!root || typeof root.querySelectorAll !== 'function') {
    throw new TypeError('createRichController expects a DOM root element');
  }
  const preferences =
    options.preferences ?? createViewPreferences(options.storage, options.storageKey ? { key: options.storageKey } : {});
  const clipboard = options.clipboard ?? clipboardFromEnvironment();
  const onError = typeof options.onError === 'function' ? options.onError : () => {};
  const document = options.document ?? root.ownerDocument ?? null;

  const all = (selector) => Array.from(root.querySelectorAll(selector));

  function findBlockElement(blockId) {
    return all('[data-rich-list-view]').find((el) => el.getAttribute('data-block-id') === blockId) ?? null;
  }

  function findTableWrapper(blockId) {
    const expected = `${blockId}-table`;
    return all('[data-rich-table]').find((el) => el.getAttribute('id') === expected) ?? null;
  }

  function applyViewToElement(blockElement, view) {
    const normalized = normalizeRichView(view) ?? DEFAULT_RICH_VIEW;
    blockElement.setAttribute('data-rich-list-view', normalized);
    for (const panel of blockElement.querySelectorAll('[data-rich-panel]')) {
      if (panel.getAttribute('data-rich-panel') === normalized) {
        if (typeof panel.removeAttribute === 'function') panel.removeAttribute('hidden');
        else panel.hidden = false;
      } else {
        panel.setAttribute('hidden', '');
      }
    }
    for (const button of blockElement.querySelectorAll('[data-rich-view-button]')) {
      button.setAttribute(
        'aria-pressed',
        button.getAttribute('data-rich-view-button') === normalized ? 'true' : 'false',
      );
    }
    return normalized;
  }

  /** Restore every block's remembered view (stored block choice, then default). */
  function applyPreferences() {
    for (const blockElement of all('[data-rich-list-view]')) {
      const blockId = blockElement.getAttribute('data-block-id');
      if (!blockId) continue;
      applyViewToElement(blockElement, preferences.getView(blockId));
    }
    return true;
  }

  /**
   * Set a block's view ('table' | 'original'). With remember:true (default)
   * the choice is persisted keyed by the block's stable id.
   */
  function setView(blockId, view, { remember = true } = {}) {
    const normalized = normalizeRichView(view);
    if (!normalized) return false;
    const blockElement = findBlockElement(blockId);
    if (!blockElement) return false;
    applyViewToElement(blockElement, normalized);
    if (remember) preferences.setView(blockId, normalized);
    return true;
  }

  function getView(blockId) {
    const blockElement = findBlockElement(blockId);
    if (blockElement) {
      return normalizeRichView(blockElement.getAttribute('data-rich-list-view')) ?? DEFAULT_RICH_VIEW;
    }
    return preferences.getView(blockId);
  }

  function toggleView(blockId) {
    const blockElement = findBlockElement(blockId);
    if (!blockElement) return null;
    const current = normalizeRichView(blockElement.getAttribute('data-rich-list-view')) ?? DEFAULT_RICH_VIEW;
    const next = current === 'table' ? 'original' : 'table';
    setView(blockId, next, { remember: true });
    return next;
  }

  function setExpanded(blockId, expanded) {
    const expected = `${blockId}-table`;
    const wrapper = all('[data-rich-table]').find((el) => el.getAttribute('id') === expected);
    if (!wrapper) return false;
    const next = expanded === true;
    wrapper.setAttribute('data-expanded', next ? 'true' : 'false');
    const button = all('[data-rich-action="expand"]').find(
      (el) => el.getAttribute('aria-controls') === expected,
    );
    if (button) {
      button.setAttribute('aria-expanded', next ? 'true' : 'false');
      const label = next
        ? button.getAttribute('data-rich-expanded-label')
        : button.getAttribute('data-rich-collapsed-label');
      if (label) button.textContent = label;
    }
    return true;
  }

  function toggleExpanded(blockId) {
    const wrapper = findTableWrapper(blockId);
    if (!wrapper) return null;
    const next = wrapper.getAttribute('data-expanded') !== 'true';
    setExpanded(blockId, next);
    return next;
  }

  async function copyText(text) {
    if (typeof text !== 'string') return false;
    if (!clipboard || typeof clipboard.writeText !== 'function') return false;
    try {
      await clipboard.writeText(text);
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  }

  async function copyCell(cellElement) {
    let cell = cellElement;
    if (cell && typeof cell.closest === 'function') cell = cell.closest('td, th') ?? cell;
    if (!cell) return false;
    return copyText(richCellText(cell));
  }

  async function copyTable(blockId) {
    const wrapper = findTableWrapper(blockId);
    if (!wrapper || typeof wrapper.querySelector !== 'function') return false;
    const table = wrapper.querySelector('table');
    if (!table) return false;
    return copyText(richTableToTsv(table));
  }

  /** Act on a clicked/activated button (exposed for tests and keyboard hosts). */
  async function activate(target) {
    if (!target || typeof target.getAttribute !== 'function') return false;
    const viewButton =
      typeof target.closest === 'function' ? target.closest('[data-rich-view-button]') : null;
    if (viewButton) {
      return setView(
        viewButton.getAttribute('data-rich-block'),
        viewButton.getAttribute('data-rich-view-button'),
        { remember: true },
      );
    }
    const action = target.getAttribute('data-rich-action');
    if (!action) return false;
    const blockId = target.getAttribute('data-rich-block');
    if (action === 'expand') return toggleExpanded(blockId);
    if (action === 'copy-table') return copyTable(blockId);
    if (action === 'copy-cell') {
      const cell = typeof target.closest === 'function' ? target.closest('td, th') : null;
      return copyCell(cell);
    }
    return false;
  }

  const handleClick = (event) => {
    const target = event && event.target;
    if (!target) return undefined;
    const activator =
      typeof target.closest === 'function'
        ? target.closest('[data-rich-view-button], [data-rich-action]')
        : target;
    if (!activator) return undefined;
    return activate(activator);
  };

  if (typeof root.addEventListener === 'function') root.addEventListener('click', handleClick);

  return {
    preferences,
    document,
    applyPreferences,
    applyViewToElement,
    setView,
    getView,
    toggleView,
    setExpanded,
    toggleExpanded,
    copyText,
    copyCell,
    copyTable,
    activate,
    handleClick,
    destroy() {
      if (typeof root.removeEventListener === 'function') root.removeEventListener('click', handleClick);
    },
  };
}
