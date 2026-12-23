// Remembered per-block Table/Original preferences + the DOM controller.
// Node has no DOM, so a tiny selector-aware fake element exercises the
// controller's attribute/hidden/aria/copy/expand behaviour without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RICH_VIEW_STORAGE_KEY,
  createRichController,
  createViewPreferences,
  normalizeRichView,
  richCellText,
  richTableToTsv,
} from '../src/index.js';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

// ---------------------------------------------------------------------------
// Minimal fake DOM (only what the controller touches)
// ---------------------------------------------------------------------------

function parseSimpleSelector(part) {
  const selector = part.trim();
  if (!selector) return null;
  let rest = selector;
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(rest);
  const tag = tagMatch ? tagMatch[0].toUpperCase() : null;
  if (tagMatch) rest = rest.slice(tagMatch[0].length);
  const classes = [];
  const attrs = [];
  while (rest.length > 0) {
    let match = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
    if (match) {
      classes.push(match[1]);
      rest = rest.slice(match[0].length);
      continue;
    }
    match = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/.exec(rest);
    if (match) {
      attrs.push([match[1], match[2] === undefined ? null : match[2]]);
      rest = rest.slice(match[0].length);
      continue;
    }
    throw new Error(`fake DOM cannot parse selector remainder: ${rest} (in ${selector})`);
  }
  return { tag, classes, attrs };
}

function matchesSimple(element, parsed) {
  if (parsed.tag && element.tagName !== parsed.tag) return false;
  for (const attr of parsed.attrs) {
    if (!Object.prototype.hasOwnProperty.call(element.attrs, attr[0])) return false;
    if (attr[1] !== null && element.attrs[attr[0]] !== attr[1]) return false;
  }
  const classList = (element.attrs.class ?? '').split(/\s+/);
  for (const cls of parsed.classes) if (!classList.includes(cls)) return false;
  return true;
}

function matchesSelector(element, selector) {
  return selector.split(',').some((part) => {
    const parsed = parseSimpleSelector(part);
    return parsed ? matchesSimple(element, parsed) : false;
  });
}

class FakeElement {
  constructor(tag, attrs = {}, children = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentNode = null;
    this._text = '';
    this.listeners = new Map();
    for (const child of children) this.append(child);
  }
  append(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  get id() {
    return this.attrs.id ?? '';
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener),
    );
  }
  matches(selector) {
    return matchesSelector(this, selector);
  }
  closest(selector) {
    let current = this;
    while (current) {
      if (current.matches(selector)) return current;
      current = current.parentNode;
    }
    return null;
  }
  descendants() {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelectorAll(selector) {
    return this.descendants().filter((element) => element.matches(selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function el(tag, attrs = {}, children = [], text = '') {
  const node = new FakeElement(tag, attrs, children);
  node._text = text;
  return node;
}

function buildRichDom(blockId, { withExpand = true } = {}) {
  const tableButton = el('button', {
    'data-rich-view-button': 'table',
    'data-rich-block': blockId,
    'aria-pressed': 'true',
  }, [], 'Table');
  const originalButton = el('button', {
    'data-rich-view-button': 'original',
    'data-rich-block': blockId,
    'aria-pressed': 'false',
  }, [], 'Original');
  const copyTableButton = el('button', {
    'data-rich-action': 'copy-table',
    'data-rich-block': blockId,
    'aria-controls': `${blockId}-table`,
  }, [], 'Copy table');

  const alphaValue = el('div', { class: 'rich-cell-value' }, [], 'Alpha');
  const alphaCell = el(
    'td',
    { class: 'rich-col-item', 'data-label': 'Item' },
    [alphaValue, el('button', { 'data-rich-action': 'copy-cell', class: 'rich-copy-cell' }, [], '')],
  );
  const betaValue = el('div', { class: 'rich-cell-value' }, [], 'Beta');
  const betaCell = el(
    'td',
    { class: 'rich-col-item', 'data-label': 'Item' },
    [betaValue, el('button', { 'data-rich-action': 'copy-cell', class: 'rich-copy-cell' }, [], '')],
  );
  const stateCell = el(
    'td',
    { class: 'rich-col-state', 'data-label': 'Done' },
    [el('input', { type: 'checkbox', 'aria-label': 'Completed task', checked: '' })],
  );
  const table = el('table', { class: 'message-table' }, [
    el('tr', {}, [
      el('th', { scope: 'col' }, [], '#'),
      el('th', { scope: 'col' }, [], 'Item'),
    ]),
    el('tr', {}, [el('th', { scope: 'row' }, [], '1'), alphaCell]),
    el('tr', {}, [el('th', { scope: 'row' }, [], '2'), betaCell]),
  ]);
  const wrapper = el(
    'div',
    {
      id: `${blockId}-table`,
      'data-rich-table': 'derived',
      'data-expandable': 'true',
      'data-expanded': 'true',
    },
    [table],
  );
  const tablePanel = el(
    'div',
    { class: 'rich-list-view', 'data-rich-panel': 'table', id: `${blockId}-panel-table` },
    [wrapper],
  );
  const originalPanel = el(
    'div',
    {
      class: 'rich-list-view',
      'data-rich-panel': 'original',
      id: `${blockId}-panel-original`,
      hidden: '',
    },
    [el('ul', { class: 'message-list list-unordered' }, [
      el('li', { class: 'list-item' }, [el('span', { class: 'list-item-text' }, [], 'Alpha')]),
      el('li', { class: 'list-item' }, [el('span', { class: 'list-item-text' }, [], 'Beta')]),
    ])],
  );
  const expandButton = withExpand
    ? el('button', {
        'data-rich-action': 'expand',
        'data-rich-block': blockId,
        'aria-controls': `${blockId}-table`,
        'aria-expanded': 'true',
        'data-rich-expanded-label': 'Show fewer rows',
        'data-rich-collapsed-label': 'Show all rows',
      }, [], 'Show fewer rows')
    : null;
  const block = el(
    'section',
    {
      class: 'rich-block rich-list-block',
      'data-block-id': blockId,
      'data-rich-list-view': 'table',
    },
    [
      el('div', { class: 'rich-block-toolbar' }, [
        tableButton,
        originalButton,
        copyTableButton,
        ...(expandButton ? [expandButton] : []),
      ]),
      tablePanel,
      originalPanel,
    ],
  );
  const root = el('div', { class: 'rich-response' }, [block]);
  return {
    root,
    block,
    tablePanel,
    originalPanel,
    tableButton,
    originalButton,
    copyTableButton,
    expandButton,
    wrapper,
    table,
    alphaCell,
    betaCell,
    stateCell,
  };
}

// ---------------------------------------------------------------------------

test('view preference store: remember per-block choice + default, persist, validate input', () => {
  const storage = memoryStorage();
  const prefs = createViewPreferences(storage);
  assert.equal(prefs.key, RICH_VIEW_STORAGE_KEY);
  assert.equal(prefs.getDefaultView(), 'table');
  assert.equal(prefs.getView('rich-abc'), 'table');
  assert.equal(prefs.getStoredView('rich-abc'), null);

  assert.equal(prefs.setView('rich-abc', 'original'), true);
  assert.equal(prefs.getView('rich-abc'), 'original');
  assert.equal(prefs.getStoredView('rich-abc'), 'original');
  assert.equal(prefs.getView('rich-other'), 'table');
  assert.deepEqual(prefs.snapshot(), { defaultView: 'table', blocks: { 'rich-abc': 'original' } });

  // Persisted JSON is reloaded by a fresh instance (history reload / new device
  // with shared storage).
  const reloaded = createViewPreferences(storage);
  assert.equal(reloaded.getView('rich-abc'), 'original');
  assert.deepEqual(JSON.parse(storage.map.get(RICH_VIEW_STORAGE_KEY)), {
    defaultView: 'table',
    blocks: { 'rich-abc': 'original' },
  });

  assert.equal(prefs.setView('rich-abc', 'sideways'), false);
  assert.equal(prefs.getView('rich-abc'), 'original');
  assert.equal(prefs.setView('', 'original'), false);
  assert.equal(prefs.setDefaultView('original'), true);
  assert.equal(prefs.getView('rich-unknown'), 'original');
  assert.equal(prefs.getStoredView('rich-unknown'), null);

  assert.equal(prefs.clearBlock('rich-abc'), true);
  assert.equal(prefs.getView('rich-abc'), 'original'); // now the default
  assert.equal(prefs.clearBlock('rich-never'), false);
  prefs.clear();
  assert.equal(prefs.getDefaultView(), 'table');
  assert.deepEqual(prefs.snapshot(), { defaultView: 'table', blocks: {} });
  assert.equal(storage.map.has(RICH_VIEW_STORAGE_KEY), false);

  assert.equal(normalizeRichView('table'), 'table');
  assert.equal(normalizeRichView('original'), 'original');
  assert.equal(normalizeRichView('TABLE'), null);
  assert.equal(normalizeRichView(undefined), null);
});

test('view preference store survives corrupt JSON, blocked storage and absent storage', () => {
  const corrupt = memoryStorage();
  corrupt.setItem(RICH_VIEW_STORAGE_KEY, '{not json');
  const fromCorrupt = createViewPreferences(corrupt);
  assert.equal(fromCorrupt.getView('any'), 'table');

  corrupt.setItem(RICH_VIEW_STORAGE_KEY, JSON.stringify({ defaultView: 'bogus', blocks: { a: 'original', b: 'nope' } }));
  const sanitized = createViewPreferences(corrupt);
  assert.equal(sanitized.getDefaultView(), 'table');
  assert.equal(sanitized.getView('a'), 'original');
  assert.equal(sanitized.getView('b'), 'table');

  const throwing = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
    removeItem() { throw new Error('blocked'); },
  };
  const memoryOnly = createViewPreferences(throwing);
  assert.equal(memoryOnly.getView('x'), 'table');
  assert.equal(memoryOnly.setView('x', 'original'), true);
  assert.equal(memoryOnly.getView('x'), 'original');

  const noStorage = createViewPreferences(null);
  assert.equal(noStorage.setView('x', 'original'), true);
  assert.equal(noStorage.getView('x'), 'original');
});

test('controller applies remembered views, toggles per block and persists the choice', async () => {
  const storage = memoryStorage();
  const prefs = createViewPreferences(storage);
  const blockId = 'rich-test-block';
  const dom = buildRichDom(blockId);
  const controller = createRichController(dom.root, { preferences: prefs });

  // Default: table visible, original hidden.
  assert.equal(dom.block.getAttribute('data-rich-list-view'), 'table');
  assert.equal(dom.tablePanel.getAttribute('hidden'), null);
  assert.equal(dom.originalPanel.getAttribute('hidden'), '');
  assert.equal(dom.tableButton.getAttribute('aria-pressed'), 'true');
  assert.equal(dom.originalButton.getAttribute('aria-pressed'), 'false');

  // A click on Original toggles this block only.
  const result = await controller.activate(dom.originalButton);
  assert.equal(result, true);
  assert.equal(dom.block.getAttribute('data-rich-list-view'), 'original');
  assert.equal(dom.tableButton.getAttribute('aria-pressed'), 'false');
  assert.equal(dom.originalButton.getAttribute('aria-pressed'), 'true');
  assert.equal(dom.tablePanel.getAttribute('hidden'), '');
  assert.equal(dom.originalPanel.getAttribute('hidden'), null);
  assert.equal(prefs.getView(blockId), 'original');
  assert.equal(createViewPreferences(storage).getView(blockId), 'original');

  // toggleView switches back and remembers the new value.
  assert.equal(controller.toggleView(blockId), 'table');
  assert.equal(dom.block.getAttribute('data-rich-list-view'), 'table');
  assert.equal(prefs.getView(blockId), 'table');
  assert.equal(controller.toggleView('missing'), null);
  assert.equal(controller.setView('missing', 'original'), false);
  assert.equal(controller.setView(blockId, 'bogus'), false);

  // A new page/DOM restores the remembered choice after applyPreferences().
  const freshStorage = memoryStorage();
  const first = createRichController(buildRichDom(blockId).root, { preferences: createViewPreferences(freshStorage) });
  first.setView(blockId, 'original');
  const secondDom = buildRichDom(blockId);
  const second = createRichController(secondDom.root, { preferences: createViewPreferences(freshStorage) });
  assert.equal(secondDom.block.getAttribute('data-rich-list-view'), 'table'); // SSR default before hydration
  second.applyPreferences();
  assert.equal(secondDom.block.getAttribute('data-rich-list-view'), 'original');
  assert.equal(secondDom.tablePanel.getAttribute('hidden'), '');
  assert.equal(secondDom.originalPanel.getAttribute('hidden'), null);
  assert.equal(secondDom.originalButton.getAttribute('aria-pressed'), 'true');
  assert.equal(second.getView(blockId), 'original');

  // A remembered default view applies to blocks without an explicit choice.
  second.preferences.setDefaultView('original');
  second.applyPreferences();
  assert.equal(secondDom.block.getAttribute('data-rich-list-view'), 'original');
});

test('controller expands/collapses long tables and copies cell/table text', async () => {
  const blockId = 'rich-tools-block';
  const dom = buildRichDom(blockId);
  const copied = [];
  const clipboard = { writeText: async (text) => copied.push(text) };
  const controller = createRichController(dom.root, {
    preferences: createViewPreferences(null),
    clipboard,
  });

  // Expand/collapse updates data-expanded, aria-expanded and the button label.
  assert.equal(controller.setExpanded(blockId, false), true);
  assert.equal(dom.wrapper.getAttribute('data-expanded'), 'false');
  assert.equal(dom.expandButton.getAttribute('aria-expanded'), 'false');
  assert.equal(dom.expandButton.textContent, 'Show all rows');
  assert.equal(controller.toggleExpanded(blockId), true);
  assert.equal(dom.wrapper.getAttribute('data-expanded'), 'true');
  assert.equal(dom.expandButton.getAttribute('aria-expanded'), 'true');
  assert.equal(dom.expandButton.textContent, 'Show fewer rows');
  assert.equal(controller.setExpanded('missing-block', false), false);

  // Copy one cell: visible value text, no chrome.
  assert.equal(richCellText(dom.alphaCell), 'Alpha');
  assert.equal(await controller.activate(dom.alphaCell.querySelector('.rich-copy-cell')), true);
  assert.equal(copied.at(-1), 'Alpha');

  // Copy the whole table as TSV in DOM order (header row included).
  assert.equal(richTableToTsv(dom.table), '#\tItem\n1\tAlpha\n2\tBeta');
  assert.equal(await controller.copyTable(blockId), true);
  assert.equal(copied.at(-1), '#\tItem\n1\tAlpha\n2\tBeta');
  assert.equal(await controller.copyTable('missing'), false);

  // Checkbox state copy uses the accessible label.
  assert.equal(richCellText(dom.stateCell), 'Completed task');
  assert.equal(await controller.copyCell(dom.stateCell), true);
  assert.equal(copied.at(-1), 'Completed task');

  // Without clipboard support it degrades to false instead of throwing.
  const noClipboard = createRichController(dom.root, {
    preferences: createViewPreferences(null),
    clipboard: null,
  });
  assert.equal(await noClipboard.copyText('x'), false);
  assert.equal(await noClipboard.copyCell(dom.alphaCell), false);
});

test('controller handles the delegated click event and destroy removes the listener', () => {
  const blockId = 'rich-click-block';
  const dom = buildRichDom(blockId);
  const controller = createRichController(dom.root, { preferences: createViewPreferences(null) });
  const listeners = dom.root.listeners.get('click') ?? [];
  assert.equal(listeners.length, 1);

  controller.handleClick({ target: dom.originalButton });
  assert.equal(dom.block.getAttribute('data-rich-list-view'), 'original');

  // Simulate a real bubbling click: target is the nested copy-cell button.
  const copyCellButton = dom.alphaCell.querySelector('.rich-copy-cell');
  controller.handleClick({ target: copyCellButton });
  // No clipboard in Node: returns false but must not throw.
  assert.equal(dom.block.getAttribute('data-rich-list-view'), 'original');

  controller.destroy();
  assert.equal((dom.root.listeners.get('click') ?? []).length, 0);
  assert.throws(() => createRichController(null), TypeError);
});
