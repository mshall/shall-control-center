// V5 Shall Design Studio — design systems, tokens, component inventory and
// visual annotations with explicit review checks (no auto code changes).
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const DESIGN_TOKEN_TYPES = ['color','typography','spacing','radius','motion','shadow','other'];
export const DESIGN_COMPONENT_STATUSES = ['planned','implemented','reviewed'];
export const DESIGN_ANNOTATION_STATUSES = ['open','accepted','resolved','rejected'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

// ---------------------------------------------------------------------------
// Token-level CSS custom-property export and token snapshot diff.
// Deterministic, data-only: no screenshot capture, visual diff or source edit.
// ---------------------------------------------------------------------------
export const DESIGN_CSS_FORMAT = 'shall-design-css-v1';
export const DESIGN_TOKEN_DIFF_FORMAT = 'shall-design-token-diff-v1';
export const DESIGN_CSS_SELECTORS = Object.freeze({ light: ':root', dark: '[data-theme="dark"]' });

const CSS_PREFIX_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const CSS_TOKEN_NAME_PATTERN = /^[A-Za-z0-9]+(?:[._/-][A-Za-z0-9]+)*$/;
const CSS_HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CSS_LENGTH_PATTERN = /^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem|em|%|vh|vw|vmin|vmax|svh|lvh|dvh|ch|ex|pt|pc|cm|mm|in|q))$/i;
const CSS_TIME_PATTERN = /^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:ms|s))$/i;
const CSS_NUMBER = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const CSS_COLOR_ARG = `${CSS_NUMBER}(?:%|deg|rad|grad|turn)?`;
const CSS_ALPHA_ARG = `${CSS_NUMBER}%?`;
const CSS_COLOR_FN_PATTERN = new RegExp(
  `^(?:rgba?\\(\\s*${CSS_COLOR_ARG}(?:\\s*,\\s*${CSS_COLOR_ARG}){2}(?:\\s*,\\s*${CSS_ALPHA_ARG})?\\s*\\)`
  + `|rgba?\\(\\s*${CSS_COLOR_ARG}\\s+${CSS_COLOR_ARG}\\s+${CSS_COLOR_ARG}(?:\\s*/\\s*${CSS_ALPHA_ARG})?\\s*\\)`
  + `|hsla?\\(\\s*${CSS_COLOR_ARG}(?:\\s*,\\s*${CSS_COLOR_ARG}){2}(?:\\s*,\\s*${CSS_ALPHA_ARG})?\\s*\\)`
  + `|hsla?\\(\\s*${CSS_COLOR_ARG}\\s+${CSS_COLOR_ARG}\\s+${CSS_COLOR_ARG}(?:\\s*/\\s*${CSS_ALPHA_ARG})?\\s*\\))$`,
  'i',
);
// CSS Color 4 named colors + system colors. Unknown words such as `red;}` or
// `url(evil)` are not valid colors and are rejected explicitly.
const CSS_NAMED_COLORS = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen transparent currentcolor accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext').split(' '));
// Function names accepted inside free-form values (typography/shadow/other).
// Everything else, including url() and expression(), is rejected.
const SAFE_CSS_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'calc', 'clamp', 'min', 'max', 'cubic-bezier', 'steps', 'var', 'env', 'linear-gradient', 'repeating-linear-gradient']);

const compareTokenRecords = (a, b) => {
  const byType = DESIGN_TOKEN_TYPES.indexOf(a.tokenType) - DESIGN_TOKEN_TYPES.indexOf(b.tokenType);
  if (byType !== 0) return byType;
  for (const field of ['name', 'value', 'lightValue', 'darkValue']) {
    const left = a[field] ?? ''; const right = b[field] ?? '';
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
};

const safeCssValueText = (value) => {
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'value must not contain control characters';
  if (/[;{}<>@!\\`:]/.test(value)) return 'value contains a character that is not allowed in exported CSS';
  if (value.includes('/*') || value.includes('*/')) return 'value must not contain CSS comments';
  if (!/^[A-Za-z0-9 .,%#()+*/'"_-]+$/.test(value)) return 'value contains a character that is not allowed in exported CSS';
  let depth = 0; let quote = null;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') {
      const fn = /([A-Za-z-]+)\s*$/.exec(value.slice(0, i));
      if (fn && !SAFE_CSS_FUNCTIONS.has(fn[1].toLowerCase())) return `CSS function ${fn[1]}() is not supported in exported values`;
      depth += 1;
    } else if (ch === ')') { depth -= 1; if (depth < 0) return 'value has unbalanced parentheses'; }
  }
  if (quote) return 'value has an unbalanced quote';
  if (depth !== 0) return 'value has unbalanced parentheses';
  return null;
};

const checkCssValue = (tokenType, raw) => {
  if (typeof raw !== 'string') return { ok: false, detail: 'value must be text' };
  const value = raw.trim();
  if (!value) return { ok: false, detail: 'value is empty' };
  if (value.length > 500) return { ok: false, detail: 'value must be at most 500 characters' };
  if (tokenType === 'color') {
    if (CSS_HEX_COLOR_PATTERN.test(value) || CSS_COLOR_FN_PATTERN.test(value) || CSS_NAMED_COLORS.has(value.toLowerCase())) return { ok: true, value };
    return { ok: false, detail: 'color value must be a hex color, rgb()/rgba(), hsl()/hsla() or a CSS named color' };
  }
  if (tokenType === 'spacing' || tokenType === 'radius') {
    if (CSS_LENGTH_PATTERN.test(value)) return { ok: true, value };
    return { ok: false, detail: `${tokenType} value must be 0 or a single non-negative length with a CSS unit` };
  }
  if (tokenType === 'motion') {
    if (CSS_TIME_PATTERN.test(value)) return { ok: true, value };
    return { ok: false, detail: 'motion value must be 0 or a single non-negative time in ms or s' };
  }
  const problem = safeCssValueText(value);
  return problem ? { ok: false, detail: problem } : { ok: true, value };
};

/**
 * Build a deterministic CSS custom-property export from recorded token rows.
 * Light values resolve as lightValue ?? value; dark overrides resolve as
 * darkValue ?? value and are only emitted when a token actually carries the
 * lightValue/darkValue pair. A generic `value` alone is a single :root token.
 * Invalid names and unsupported values are never emitted: they are listed in
 * `skipped` with theme + reason + detail. Tokens whose CSS names collide are
 * all skipped (no first-wins guessing).
 */
export function exportCssTokens(tokens, { prefix = 'shall' } = {}) {
  if (!Array.isArray(tokens)) throw new Error('tokens must be an array');
  if (typeof prefix !== 'string' || prefix.length > 32 || !CSS_PREFIX_PATTERN.test(prefix)) throw new Error('prefix must be 1-32 lowercase letters/digits with single hyphens, starting with a letter');
  const entries = tokens.map((t, index) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error(`token at index ${index} must be an object`);
    if (!DESIGN_TOKEN_TYPES.includes(t.tokenType)) throw new Error(`token at index ${index} has an invalid token type`);
    if (typeof t.name !== 'string' || !t.name.trim() || t.name.length > 120) throw new Error(`token at index ${index} must have a name of 1-120 characters`);
    for (const field of ['value', 'lightValue', 'darkValue']) {
      if (t[field] != null && (typeof t[field] !== 'string' || t[field].length > 500)) throw new Error(`token ${t.name} field ${field} must be text of at most 500 characters or null`);
    }
    return { id: t.id ?? null, tokenType: t.tokenType, name: t.name, value: t.value ?? null, lightValue: t.lightValue ?? null, darkValue: t.darkValue ?? null };
  }).sort(compareTokenRecords);

  const cssNames = entries.map((t) => (CSS_TOKEN_NAME_PATTERN.test(t.name)
    ? `--${prefix}-${t.tokenType}-${t.name.toLowerCase().replace(/[._/-]+/g, '-')}`
    : null));
  const owners = new Map();
  cssNames.forEach((cssName, index) => {
    if (!cssName) return;
    if (!owners.has(cssName)) owners.set(cssName, []);
    owners.get(cssName).push(index);
  });

  const lightDeclarations = []; const darkDeclarations = []; const skipped = []; const warnings = [];
  const emitted = new Set(); const skippedTokens = new Set();
  const skip = (index, record) => {
    skipped.push({ tokenId: entries[index].id, tokenType: entries[index].tokenType, name: entries[index].name, cssName: cssNames[index], ...record });
    skippedTokens.add(index);
  };

  entries.forEach((token, index) => {
    const cssName = cssNames[index];
    if (!cssName) {
      skip(index, { theme: 'both', reason: 'invalid_name', detail: 'token name must use ASCII letters or digits, with single ".", "_", "/" or "-" separators' });
      return;
    }
    if (owners.get(cssName).length > 1) {
      skip(index, { theme: 'both', reason: 'css_name_collision', detail: `CSS custom property ${cssName} would be declared by more than one token; colliding tokens are not emitted` });
      return;
    }
    const themed = token.lightValue != null || token.darkValue != null;
    const lightRaw = token.lightValue ?? token.value;
    const darkRaw = themed ? (token.darkValue ?? token.value) : null;
    if (lightRaw == null) {
      skip(index, { theme: 'light', reason: 'missing_value', detail: 'no lightValue or value recorded for the light block' });
    } else {
      const checked = checkCssValue(token.tokenType, lightRaw);
      if (!checked.ok) skip(index, { theme: 'light', reason: 'unsupported_value', detail: checked.detail });
      else { lightDeclarations.push({ name: cssName, value: checked.value, tokenId: token.id, tokenName: token.name, tokenType: token.tokenType }); emitted.add(index); }
    }
    if (darkRaw == null) {
      if (themed) warnings.push({ tokenId: token.id, tokenType: token.tokenType, name: token.name, cssName, theme: 'dark', reason: 'dark_value_missing', detail: 'no darkValue or value recorded; no dark override is emitted and dark theme inherits any light/root declaration' });
    } else {
      const checked = checkCssValue(token.tokenType, darkRaw);
      if (!checked.ok) skip(index, { theme: 'dark', reason: 'unsupported_value', detail: checked.detail });
      else { darkDeclarations.push({ name: cssName, value: checked.value, tokenId: token.id, tokenName: token.name, tokenType: token.tokenType }); emitted.add(index); }
    }
  });

  const lightCss = lightDeclarations.length ? `${DESIGN_CSS_SELECTORS.light} {\n${lightDeclarations.map((d) => `  ${d.name}: ${d.value};`).join('\n')}\n}\n` : '';
  const darkCss = darkDeclarations.length ? `${DESIGN_CSS_SELECTORS.dark} {\n${darkDeclarations.map((d) => `  ${d.name}: ${d.value};`).join('\n')}\n}\n` : '';
  return {
    format: DESIGN_CSS_FORMAT,
    selectors: { light: DESIGN_CSS_SELECTORS.light, dark: DESIGN_CSS_SELECTORS.dark },
    blocks: {
      light: { selector: DESIGN_CSS_SELECTORS.light, declarations: lightDeclarations, css: lightCss },
      dark: { selector: DESIGN_CSS_SELECTORS.dark, declarations: darkDeclarations, css: darkCss },
    },
    css: [lightCss, darkCss].filter(Boolean).join('\n'),
    counts: {
      tokens: entries.length, emitted: emitted.size, skipped: skippedTokens.size,
      lightDeclarations: lightDeclarations.length, darkDeclarations: darkDeclarations.length, warnings: warnings.length,
    },
    skipped, warnings,
    policy: 'Deterministic CSS custom-property export of recorded token values only. Unsupported names/values are skipped and listed explicitly; nothing is guessed, rewritten or auto-corrected. Not a visual diff, screenshot comparison or source-code edit.',
  };
}

const SNAPSHOT_VALUE_FIELDS = ['value', 'lightValue', 'darkValue'];
const normalizedSnapshotToken = (token, index, label) => {
  if (!token || typeof token !== 'object' || Array.isArray(token)) throw new Error(`${label} token at index ${index} must be an object`);
  if (typeof token.name !== 'string' || !token.name.trim() || token.name.length > 120) throw new Error(`${label} token at index ${index} must have a name of 1-120 characters`);
  if (!DESIGN_TOKEN_TYPES.includes(token.tokenType)) throw new Error(`${label} token ${token.name} has an invalid token type`);
  const record = { tokenType: token.tokenType, name: token.name };
  for (const field of SNAPSHOT_VALUE_FIELDS) {
    const value = token[field] ?? null;
    if (value !== null && (typeof value !== 'string' || value.length > 500)) throw new Error(`${label} token ${token.name} field ${field} must be text of at most 500 characters or null`);
    record[field] = value;
  }
  return record;
};
const snapshotTokenKey = (t) => `${t.tokenType}\u0000${t.name}`;

/**
 * Compare two token snapshots/arrays (system rows, exportTokens().tokens or
 * archived versions). Identity is tokenType + name. Compared fields are
 * value, lightValue and darkValue only. Reports added / removed / changed
 * with before/after values; never edits either input.
 */
export function diffTokenSnapshots(beforeTokens, afterTokens) {
  if (!Array.isArray(beforeTokens)) throw new Error('before tokens must be an array');
  if (!Array.isArray(afterTokens)) throw new Error('after tokens must be an array');
  const before = beforeTokens.map((t, i) => normalizedSnapshotToken(t, i, 'before'));
  const after = afterTokens.map((t, i) => normalizedSnapshotToken(t, i, 'after'));
  const beforeByKey = new Map(); const afterByKey = new Map();
  before.forEach((t) => { const key = snapshotTokenKey(t); if (beforeByKey.has(key)) throw new Error(`before snapshot has duplicate token ${t.tokenType}:${t.name}`); beforeByKey.set(key, t); });
  after.forEach((t) => { const key = snapshotTokenKey(t); if (afterByKey.has(key)) throw new Error(`after snapshot has duplicate token ${t.tokenType}:${t.name}`); afterByKey.set(key, t); });
  const added = []; const removed = []; const changed = []; let unchanged = 0;
  for (const token of before) {
    const next = afterByKey.get(snapshotTokenKey(token));
    if (!next) { removed.push(token); continue; }
    const fields = SNAPSHOT_VALUE_FIELDS.filter((field) => token[field] !== next[field]);
    if (!fields.length) { unchanged += 1; continue; }
    changed.push({
      tokenType: token.tokenType, name: token.name, fields,
      before: Object.fromEntries(SNAPSHOT_VALUE_FIELDS.map((field) => [field, token[field]])),
      after: Object.fromEntries(SNAPSHOT_VALUE_FIELDS.map((field) => [field, next[field]])),
    });
  }
  for (const token of after) if (!beforeByKey.has(snapshotTokenKey(token))) added.push(token);
  added.sort(compareTokenRecords); removed.sort(compareTokenRecords); changed.sort(compareTokenRecords);
  return {
    format: DESIGN_TOKEN_DIFF_FORMAT,
    summary: {
      added: added.length, removed: removed.length, changed: changed.length, unchanged,
      totalBefore: before.length, totalAfter: after.length,
      hasChanges: added.length + removed.length + changed.length > 0,
    },
    added, removed, changed,
    policy: 'Data-level comparison of recorded token values (value, lightValue, darkValue) only. Identity is tokenType + name; descriptions, ids and timestamps are not compared. No system is edited and no visual/screenshot difference is implied.',
  };
}

export class DesignStudioService {
  constructor(db) { this.db = db; }
  #systemRow(id) { return this.db.prepare('SELECT * FROM design_systems WHERE id = ?').get(id) ?? null; }
  #tokens(systemId) {
    return this.db.prepare('SELECT * FROM design_tokens WHERE system_id = ? ORDER BY token_type, name').all(systemId).map((t) => ({
      id: t.id, systemId: t.system_id, tokenType: t.token_type, name: t.name, value: t.value ?? null,
      lightValue: t.light_value ?? null, darkValue: t.dark_value ?? null, description: t.description ?? null, createdAt: t.created_at, updatedAt: t.updated_at,
    }));
  }
  #components(systemId) {
    return this.db.prepare('SELECT * FROM design_components WHERE system_id = ? ORDER BY name').all(systemId).map((c) => ({
      id: c.id, systemId: c.system_id, name: c.name, purpose: c.purpose ?? null, status: c.status,
      accessibilityNotes: c.accessibility_notes ?? null, rtlNotes: c.rtl_notes ?? null, sourceRef: c.source_ref ?? null, createdAt: c.created_at, updatedAt: c.updated_at,
    }));
  }
  #annotations(systemId) {
    return this.db.prepare('SELECT * FROM design_annotations WHERE system_id = ? ORDER BY created_at DESC, rowid DESC').all(systemId).map((a) => ({
      id: a.id, systemId: a.system_id, projectId: a.project_id, pageUrl: a.page_url ?? null, componentName: a.component_name ?? null,
      selector: a.selector ?? null, viewport: a.viewport ?? null, theme: a.theme, language: a.language, comment: a.comment,
      status: a.status, evidence: a.evidence ?? null, createdBy: a.created_by, createdAt: a.created_at, updatedAt: a.updated_at,
    }));
  }
  #checks(row) {
    const tokens = this.#tokens(row.id); const components = this.#components(row.id); const annotations = this.#annotations(row.id);
    const checks = [];
    checks.push(tokens.length ? { id: 'tokens_present', status: 'ok', detail: `${tokens.length} design token(s).` } : { id: 'tokens_present', status: 'warning', detail: 'No design tokens recorded.' });
    const colorMissing = tokens.filter((t) => t.tokenType === 'color' && (!t.lightValue || !t.darkValue));
    checks.push(colorMissing.length ? { id: 'color_light_dark', status: 'warning', detail: `${colorMissing.length} color token(s) need both light and dark values.` } : { id: 'color_light_dark', status: 'ok', detail: 'All recorded color tokens have light and dark values.' });
    checks.push(components.length ? { id: 'components_present', status: 'ok', detail: `${components.length} component(s).` } : { id: 'components_present', status: 'warning', detail: 'No components inventoried.' });
    const missingA11y = components.filter((c) => !c.accessibilityNotes);
    checks.push(missingA11y.length ? { id: 'component_accessibility', status: 'warning', detail: `${missingA11y.length} component(s) lack accessibility notes.` } : { id: 'component_accessibility', status: 'ok', detail: 'Every component has accessibility notes.' });
    const missingRtl = components.filter((c) => !c.rtlNotes);
    checks.push(missingRtl.length ? { id: 'component_rtl', status: 'info', detail: `${missingRtl.length} component(s) lack RTL notes.` } : { id: 'component_rtl', status: 'ok', detail: 'Every component has RTL notes.' });
    const open = annotations.filter((a) => ['open','accepted'].includes(a.status));
    checks.push(open.length ? { id: 'annotation_followups', status: 'info', detail: `${open.length} annotation(s) still open/accepted.` } : { id: 'annotation_followups', status: 'ok', detail: 'No open annotations.' });
    const readyForReview = tokens.length > 0 && components.length > 0 && colorMissing.length === 0 && missingA11y.length === 0 && open.length === 0;
    return { checks, readyForReview, policy: 'Checklist of explicit facts only; no arbitrary design score. Approval never edits source code or publishes assets.' };
  }
  #view(row) {
    if (!row) return null;
    return { id: row.id, projectId: row.project_id, name: row.name, description: row.description ?? null, direction: row.direction ?? null, status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, tokens: this.#tokens(row.id), components: this.#components(row.id), annotations: this.#annotations(row.id), review: this.#checks(row) };
  }
  createSystem({ projectId, name, description = null, direction = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const id = `ds_${randomUUID().slice(0, 12)}`; const at = now();
    try { this.db.prepare('INSERT INTO design_systems (id,project_id,name,description,direction,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, projectId, text(name, 'name', 160, true), text(description, 'description', 4000), text(direction, 'direction', 4000), 'draft', at, at); }
    catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('design system name already exists in this project'); throw error; }
    return this.getSystem(id);
  }
  getSystem(id) { return this.#view(this.#systemRow(id)); }
  listSystems({ projectId } = {}) {
    if (!projectId) throw new Error('projectId is required');
    return this.db.prepare('SELECT * FROM design_systems WHERE project_id = ? ORDER BY updated_at DESC LIMIT 200').all(projectId).map((r) => this.#view(r));
  }
  approveSystem(id, { actor = 'owner', notes = null } = {}) {
    const row = this.#systemRow(id); if (!row) throw new Error('design system not found');
    if (row.status === 'archived') throw new Error('archived design system cannot be approved');
    const at = now(); this.db.prepare("UPDATE design_systems SET status='approved', updated_at=? WHERE id=?").run(at, id);
    return this.getSystem(id);
  }
  addToken(systemId, { tokenType, name, value = null, lightValue = null, darkValue = null, description = null } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!DESIGN_TOKEN_TYPES.includes(tokenType)) throw new Error('invalid token type');
    const key = text(name, 'name', 120, true);
    const v = text(value, 'value', 500), lv = text(lightValue, 'lightValue', 500), dv = text(darkValue, 'darkValue', 500);
    if (!v && !lv && !dv) throw new Error('token value, lightValue or darkValue is required');
    const existing = this.db.prepare('SELECT id FROM design_tokens WHERE system_id = ? AND token_type = ? AND name = ?').get(systemId, tokenType, key);
    const at = now();
    if (existing) this.db.prepare('UPDATE design_tokens SET value=?, light_value=?, dark_value=?, description=?, updated_at=? WHERE id=?').run(v, lv, dv, text(description, 'description', 2000), at, existing.id);
    else this.db.prepare('INSERT INTO design_tokens (id,system_id,token_type,name,value,light_value,dark_value,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`dt_${randomUUID().slice(0, 12)}`, systemId, tokenType, key, v, lv, dv, text(description, 'description', 2000), at, at);
    this.db.prepare('UPDATE design_systems SET updated_at=? WHERE id=?').run(at, systemId);
    return this.getSystem(systemId);
  }
  addComponent(systemId, { name, purpose = null, status = 'planned', accessibilityNotes = null, rtlNotes = null, sourceRef = null } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!DESIGN_COMPONENT_STATUSES.includes(status)) throw new Error('invalid component status');
    const at = now();
    try { this.db.prepare('INSERT INTO design_components (id,system_id,name,purpose,status,accessibility_notes,rtl_notes,source_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`dc_${randomUUID().slice(0, 12)}`, systemId, text(name, 'name', 160, true), text(purpose, 'purpose', 2000), status, text(accessibilityNotes, 'accessibilityNotes', 3000), text(rtlNotes, 'rtlNotes', 3000), text(sourceRef, 'sourceRef', 1000), at, at); }
    catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('component name already exists in this design system'); throw error; }
    this.db.prepare('UPDATE design_systems SET updated_at=? WHERE id=?').run(at, systemId);
    return this.getSystem(systemId);
  }
  updateComponent(componentId, { status, accessibilityNotes, rtlNotes } = {}) {
    const row = this.db.prepare('SELECT * FROM design_components WHERE id = ?').get(componentId); if (!row) throw new Error('component not found');
    if (status !== undefined && !DESIGN_COMPONENT_STATUSES.includes(status)) throw new Error('invalid component status');
    this.db.prepare('UPDATE design_components SET status=COALESCE(?,status), accessibility_notes=COALESCE(?,accessibility_notes), rtl_notes=COALESCE(?,rtl_notes), updated_at=? WHERE id=?').run(status ?? null, text(accessibilityNotes, 'accessibilityNotes', 3000), text(rtlNotes, 'rtlNotes', 3000), now(), componentId);
    return this.getSystem(row.system_id);
  }
  addAnnotation(systemId, { pageUrl = null, componentName = null, selector = null, viewport = null, theme = 'light', language = 'en', comment, evidence = null } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!['light','dark','system','other'].includes(theme)) throw new Error('invalid annotation theme');
    const id = `da_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO design_annotations (id,system_id,project_id,page_url,component_name,selector,viewport,theme,language,comment,status,evidence,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, systemId, row.project_id, text(pageUrl, 'pageUrl', 2000), text(componentName, 'componentName', 160), text(selector, 'selector', 500), text(viewport, 'viewport', 80), theme, text(language, 'language', 30, true), text(comment, 'comment', 6000, true), 'open', text(evidence, 'evidence', 4000), 'owner', at, at);
    this.db.prepare('UPDATE design_systems SET updated_at=? WHERE id=?').run(at, systemId);
    return this.getSystem(systemId);
  }
  updateAnnotation(annotationId, { status } = {}) {
    const row = this.db.prepare('SELECT * FROM design_annotations WHERE id = ?').get(annotationId); if (!row) throw new Error('annotation not found');
    if (!DESIGN_ANNOTATION_STATUSES.includes(status)) throw new Error('invalid annotation status');
    this.db.prepare('UPDATE design_annotations SET status=?, updated_at=? WHERE id=?').run(status, now(), annotationId);
    return this.getSystem(row.system_id);
  }
  exportTokens(systemId) {
    const s = this.getSystem(systemId); if (!s) throw new Error('design system not found');
    return { systemId, name: s.name, tokens: s.tokens, format: 'shall-design-tokens-v1', policy: 'Export contains recorded token values only; no licensed assets or proprietary files are included.' };
  }
  exportCss(systemId, options = {}) {
    const s = this.getSystem(systemId); if (!s) throw new Error('design system not found');
    return { systemId, name: s.name, status: s.status, ...exportCssTokens(s.tokens, options) };
  }
  diffTokens(beforeSystemId, afterSystemId) {
    const beforeId = typeof beforeSystemId === 'string' ? beforeSystemId.trim() : '';
    const afterId = typeof afterSystemId === 'string' ? afterSystemId.trim() : '';
    if (!beforeId) throw new Error('beforeSystemId is required');
    if (!afterId) throw new Error('afterSystemId is required');
    if (beforeId.length > 120 || afterId.length > 120) throw new Error('design system id must be at most 120 characters');
    const beforeRow = this.#systemRow(beforeId); if (!beforeRow) throw new Error('before design system not found');
    const afterRow = this.#systemRow(afterId); if (!afterRow) throw new Error('after design system not found');
    const diff = diffTokenSnapshots(this.#tokens(beforeRow.id), this.#tokens(afterRow.id));
    const descriptor = (row, tokenCount) => ({ systemId: row.id, name: row.name, status: row.status, updatedAt: row.updated_at, tokenCount });
    return { ...diff, before: descriptor(beforeRow, diff.summary.totalBefore), after: descriptor(afterRow, diff.summary.totalAfter) };
  }
}
