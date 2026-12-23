// List -> table derivation.
//
// EVERY answer list is rendered as a compact table by default (the original
// list stays available through the per-block Table/Original toggle):
//   - simple bullet/numbered lists -> `#` + `Item`/`Step` columns, compact
//     numbered rows in source order;
//   - nested lists -> rows are flattened in document order with hierarchical
//     numbers (2, 2.1, 2.2 …) and a `data-depth` marker, never reordered;
//   - task lists -> an extra checkbox `Done` column mirrors the source
//     `checked` state exactly;
//   - comparisons -> only when every item carries an explicit child field
//     list (`- **Option**\n  - Cost: $10\n  - Latency: 20 ms`) the columns
//     are the literal field labels found in the source, in first-seen order.
//     Missing values stay empty. No Score/Status/Progress/Rating column is
//     ever invented, and no values are synthetically derived.
//
// This module is pure: it returns a plain model consumed by render.js.

/** Same numeric-cell heuristic used by authored tables (same heuristic). */
export function isNumericCellText(raw) {
  let text = String(raw).trim();
  if (!text) return false;
  text = text.replace(/^(`+)([\s\S]*)\1$/, '$2').trim();
  text = text.replace(/^(\*\*|__|\*|_|~~)([\s\S]*)\1$/, '$2').trim();
  text = text.replace(/^[$€£¥]\s*/, '').trim();
  text = text.replace(/^(?:USD|EUR|GBP|AED|SAR)\s+/i, '').trim();
  text = text.replace(/\s*[$€£¥]$/, '').trim();
  if (/^\(.*\)$/.test(text)) text = text.slice(1, -1).trim();
  return /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:%|[A-Za-z]{1,3}))?$/.test(text);
}

function splitField(text) {
  const match = /^(.{1,80}?)\s*[:：]\s+(.+)$/.exec(String(text).trim());
  if (!match) return null;
  const key = match[1].trim();
  const value = match[2].trim();
  if (!key || !value) return null;
  return { key, value };
}

function detectComparison(block) {
  if (block.items.length < 2) return null;
  const keys = [];
  const seen = new Set();
  const rowsFields = [];
  for (const item of block.items) {
    const children = Array.isArray(item.children) ? item.children : [];
    if (children.length !== 1 || children[0].type !== 'list') return null;
    const fieldList = children[0];
    if (!Array.isArray(fieldList.items) || fieldList.items.length === 0) return null;
    const fields = [];
    for (const fieldItem of fieldList.items) {
      if (Array.isArray(fieldItem.children) && fieldItem.children.length > 0) return null;
      if (fieldItem.checked === true || fieldItem.checked === false) return null;
      const parsed = splitField(fieldItem.text);
      if (!parsed) return null;
      fields.push(parsed);
      if (!seen.has(parsed.key)) {
        seen.add(parsed.key);
        keys.push(parsed.key);
      }
    }
    rowsFields.push(fields);
  }
  // A single field is a definition list, not a comparison: keep the ordinary
  // numbered table for it rather than inventing columns.
  if (keys.length < 2) return null;
  return { keys, rowsFields };
}

function flattenItems(items, orderedList, listStart, depth, prefix, rows) {
  const start = orderedList ? (Number.isInteger(listStart) ? listStart : 1) : 1;
  items.forEach((item, index) => {
    const ordinal = start + index;
    const number = prefix ? `${prefix}.${ordinal}` : String(ordinal);
    const row = {
      number,
      depth,
      text: item.text,
      checked: typeof item.checked === 'boolean' ? item.checked : null,
      extraBlocks: [],
      fields: [],
    };
    rows.push(row);
    const children = Array.isArray(item.children) ? item.children : [];
    for (const child of children) {
      if (child.type === 'list') {
        flattenItems(child.items, child.ordered, child.start, depth + 1, number, rows);
      } else {
        row.extraBlocks.push(child);
      }
    }
  });
}

function buildComparisonModel(block, comparison) {
  const columns = [
    { key: '#', kind: 'index', label: '#', align: null },
    { key: 'item', kind: 'item', label: 'Item', align: null },
    ...comparison.keys.map((key, index) => ({
      key: `field-${index}`,
      kind: 'field',
      label: key,
      align: null,
    })),
  ];

  const rows = block.items.map((item, index) => {
    const found = new Map();
    for (const field of comparison.rowsFields[index]) {
      if (!found.has(field.key)) found.set(field.key, field.value);
    }
    const fields = comparison.keys.map((key) => (found.has(key) ? found.get(key) : ''));
    return {
      number: String(index + 1),
      depth: 0,
      text: item.text,
      checked: null,
      extraBlocks: [],
      fields,
    };
  });

  for (let c = 0; c < comparison.keys.length; c += 1) {
    const values = rows.map((row) => row.fields[c]).filter((value) => String(value).trim() !== '');
    if (values.length > 0 && values.every((value) => isNumericCellText(value))) {
      columns[c + 2].align = 'right';
    }
  }

  return {
    kind: 'comparison',
    ordered: block.ordered === true,
    columns,
    rows,
    hasStateColumn: false,
    hasNested: false,
  };
}

/**
 * Derive the table model for a list block. Never returns fabricated labels or
 * values: comparison columns come only from `Key: value` labels present in the
 * source, and empty source fields stay empty.
 */
export function deriveListTable(block) {
  if (!block || block.type !== 'list' || !Array.isArray(block.items)) return null;
  const comparison = detectComparison(block);
  if (comparison) return buildComparisonModel(block, comparison);

  const rows = [];
  flattenItems(block.items, block.ordered === true, block.start, 0, '', rows);
  // Tasks can be nested under plain steps: the state column reflects every
  // flattened row's source checkbox state.
  const hasTasks = rows.some((row) => row.checked === true || row.checked === false);
  const hasNested = rows.some((row) => row.depth > 0);

  const columns = [
    { key: '#', kind: 'index', label: '#', align: null },
  ];
  if (hasTasks) columns.push({ key: 'state', kind: 'state', label: 'Done', align: null });
  columns.push({
    key: 'item',
    kind: 'item',
    label: block.ordered ? 'Step' : 'Item',
    align: null,
  });

  let kind = 'simple';
  if (hasTasks) kind = 'tasks';
  else if (block.ordered) kind = 'steps';

  return {
    kind,
    ordered: block.ordered === true,
    columns,
    rows,
    hasStateColumn: hasTasks,
    hasNested,
  };
}

/**
 * Column width percentages for a derived table. Percentages (never fixed
 * pixels) so columns stay fluid and stack on phones.
 */
export function deriveColumnWidths(model) {
  const count = model.columns.length;
  if (count <= 0) return [];
  if (model.kind === 'comparison') {
    const widths = [8, 24];
    const remaining = 100 - widths[0] - widths[1];
    const fields = count - 2;
    const share = fields > 0 ? Math.floor((remaining / fields) * 100) / 100 : 0;
    for (let i = 0; i < fields; i += 1) widths.push(share);
    widths[widths.length - 1] =
      Math.round((100 - widths.slice(0, -1).reduce((sum, value) => sum + value, 0)) * 100) / 100;
    return widths;
  }
  if (model.hasStateColumn) return [10, 12, 78];
  return [12, 88];
}
