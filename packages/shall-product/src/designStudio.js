// V5 Vanthor Design Studio — design systems, tokens, component inventory and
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

// ---------------------------------------------------------------------------
// Recorded-token contrast analysis. Deterministic WCAG relative-luminance
// math over recorded color values only; no rendered pixels, DOM or a11y audit.
// ---------------------------------------------------------------------------
export const DESIGN_CONTRAST_FORMAT = 'shall-design-contrast-v1';
export const DESIGN_CONTRAST_THEMES = Object.freeze(['light', 'dark']);
export const WCAG_CONTRAST_THRESHOLDS = Object.freeze({
  normalText: Object.freeze({ aa: 4.5, aaa: 7 }),
  largeText: Object.freeze({ aa: 3, aaa: 4.5 }),
  nonText: Object.freeze({ aa: 3 }),
});

// CSS Color 4 named colors with fixed sRGB hex values, plus the context-
// dependent keywords that cannot be given a contrast ratio without rendering.
const CSS_NAMED_COLOR_HEX = new Map((
  'aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 '
  + 'cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 '
  + 'darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 '
  + 'deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 '
  + 'honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 '
  + 'lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 '
  + 'mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6 '
  + 'palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 '
  + 'seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32'
).trim().split(/\s+/).map((pair) => pair.split(':')));
const CSS_DYNAMIC_COLOR_KEYWORDS = new Set('currentcolor accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext'.split(' '));
const CONTRAST_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const CONTRAST_PERCENT_PATTERN = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))%$/;
const CONTRAST_HUE_PATTERN = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|grad|turn)?$/i;
const CONTRAST_VALUE_MAX = 500;
const CONTRAST_NAME_MAX = 120;
const CONTRAST_FOREGROUND_KEYWORDS = new Set(['text', 'fg', 'foreground', 'ink', 'copy', 'label', 'heading', 'title', 'body', 'link', 'placeholder']);
const CONTRAST_BACKGROUND_KEYWORDS = new Set(['bg', 'background', 'surface', 'canvas', 'page', 'panel', 'card', 'backdrop']);

const contrastFailure = (reason, detail) => ({ ok: false, reason, detail });
const roundNumber = (value, digits) => { const factor = 10 ** digits; return Math.round(value * factor) / factor; };
const truncateNumber = (value, digits) => { const factor = 10 ** digits; return Math.floor(value * factor) / factor; };
const expandHexColor = (hex) => {
  const full = hex.length <= 4 ? [...hex].map((ch) => ch + ch).join('') : hex;
  return {
    r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16),
    a: full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1,
  };
};
const srgbLinearChannel = (channel) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const relativeLuminanceOf = (r, g, b) => 0.2126 * srgbLinearChannel(r) + 0.7152 * srgbLinearChannel(g) + 0.0722 * srgbLinearChannel(b);
const normalizedHexColor = (r, g, b, a) => {
  const byte = (value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}${a === 1 ? '' : byte(a * 255)}`;
};
const hslToRgb = (hue, saturation, lightness) => {
  const s = saturation / 100; const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const hp = hue / 60;
  const x = chroma * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0; let g1 = 0; let b1 = 0;
  if (hp < 1) { r1 = chroma; g1 = x; } else if (hp < 2) { r1 = x; g1 = chroma; } else if (hp < 3) { g1 = chroma; b1 = x; }
  else if (hp < 4) { g1 = x; b1 = chroma; } else if (hp < 5) { r1 = x; b1 = chroma; } else { r1 = chroma; b1 = x; }
  const m = l - chroma / 2;
  return { r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255 };
};
const splitContrastColorArgs = (inner) => {
  const body = inner.trim();
  if (!body) return contrastFailure('unsupported_syntax', 'color function has no arguments');
  if (body.includes(',')) {
    if (body.includes('/')) return contrastFailure('unsupported_syntax', 'color function cannot mix comma syntax with "/" alpha');
    const parts = body.split(',').map((part) => part.trim());
    if (parts.some((part) => !part) || (parts.length !== 3 && parts.length !== 4)) return contrastFailure('unsupported_syntax', 'color function needs three channels and an optional alpha value');
    return { ok: true, parts };
  }
  const sections = body.split('/');
  if (sections.length > 2) return contrastFailure('unsupported_syntax', 'color function accepts at most one "/" alpha separator');
  const channels = sections[0].trim().split(/\s+/).filter(Boolean);
  if (channels.length !== 3) return contrastFailure('unsupported_syntax', 'color function needs three space-separated channels and an optional "/" alpha value');
  const alpha = sections.length === 2 ? sections[1].trim() : '';
  if (sections.length === 2 && !alpha) return contrastFailure('unsupported_syntax', '"/" must be followed by an alpha value');
  if (sections.length === 2 && /\s/.test(alpha)) return contrastFailure('unsupported_syntax', 'alpha must be a single number or percentage');
  return { ok: true, parts: alpha ? [...channels, alpha] : channels };
};
const parseContrastAlpha = (token) => {
  const pct = CONTRAST_PERCENT_PATTERN.exec(token);
  if (pct) {
    const n = Number(pct[1]);
    if (!Number.isFinite(n) || n < 0 || n > 100) return contrastFailure('out_of_range', 'alpha percentage must be between 0% and 100%');
    return { ok: true, value: n / 100 };
  }
  if (CONTRAST_NUMBER_PATTERN.test(token)) {
    const n = Number(token);
    if (!Number.isFinite(n) || n < 0 || n > 1) return contrastFailure('out_of_range', 'alpha number must be between 0 and 1');
    return { ok: true, value: n };
  }
  return contrastFailure('unsupported_syntax', 'alpha must be a number between 0 and 1 or a percentage');
};
const parseContrastRgbChannel = (token) => {
  const pct = CONTRAST_PERCENT_PATTERN.exec(token);
  if (pct) {
    const n = Number(pct[1]);
    if (!Number.isFinite(n) || n < 0 || n > 100) return contrastFailure('out_of_range', 'rgb() percentage channels must be between 0% and 100%');
    return { ok: true, value: (n / 100) * 255 };
  }
  if (CONTRAST_NUMBER_PATTERN.test(token)) {
    const n = Number(token);
    if (!Number.isFinite(n) || n < 0 || n > 255) return contrastFailure('out_of_range', 'rgb() numeric channels must be between 0 and 255');
    return { ok: true, value: n };
  }
  return contrastFailure('unsupported_syntax', 'rgb() channels must be numbers between 0-255 or percentages');
};
const parseContrastRgbArgs = (inner) => {
  const split = splitContrastColorArgs(inner);
  if (!split.ok) return split;
  const [rText, gText, bText, alphaText] = split.parts;
  const r = parseContrastRgbChannel(rText); if (!r.ok) return r;
  const g = parseContrastRgbChannel(gText); if (!g.ok) return g;
  const b = parseContrastRgbChannel(bText); if (!b.ok) return b;
  const alpha = alphaText === undefined ? { ok: true, value: 1 } : parseContrastAlpha(alphaText); if (!alpha.ok) return alpha;
  return { ok: true, r: r.value, g: g.value, b: b.value, a: alpha.value };
};
const parseContrastHslArgs = (inner) => {
  const split = splitContrastColorArgs(inner);
  if (!split.ok) return split;
  const [hueText, satText, lightText, alphaText] = split.parts;
  const hueMatch = CONTRAST_HUE_PATTERN.exec(hueText);
  if (!hueMatch) return contrastFailure('unsupported_syntax', 'hsl() hue must be a number with an optional deg, rad, grad or turn unit');
  let hue = Number(hueMatch[1]);
  if (!Number.isFinite(hue)) return contrastFailure('out_of_range', 'hsl() hue must be a finite number');
  const unit = (hueMatch[2] ?? 'deg').toLowerCase();
  if (unit === 'rad') hue = (hue * 180) / Math.PI; else if (unit === 'grad') hue *= 0.9; else if (unit === 'turn') hue *= 360;
  if (!Number.isFinite(hue)) return contrastFailure('out_of_range', 'hsl() hue must be a finite number');
  const percentage = (text, field) => {
    const pct = CONTRAST_PERCENT_PATTERN.exec(text);
    if (pct) {
      const n = Number(pct[1]);
      if (!Number.isFinite(n) || n < 0 || n > 100) return contrastFailure('out_of_range', `hsl() ${field} must be between 0% and 100%`);
      return { ok: true, value: n };
    }
    if (CONTRAST_NUMBER_PATTERN.test(text)) {
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0 || n > 100) return contrastFailure('out_of_range', `hsl() ${field} must be between 0 and 100`);
      return { ok: true, value: n };
    }
    return contrastFailure('unsupported_syntax', `hsl() ${field} must be a percentage between 0% and 100%`);
  };
  const saturation = percentage(satText, 'saturation'); if (!saturation.ok) return saturation;
  const lightness = percentage(lightText, 'lightness'); if (!lightness.ok) return lightness;
  const alpha = alphaText === undefined ? { ok: true, value: 1 } : parseContrastAlpha(alphaText); if (!alpha.ok) return alpha;
  const normalizedHue = ((hue % 360) + 360) % 360;
  const rgb = hslToRgb(normalizedHue, saturation.value, lightness.value);
  return { ok: true, ...rgb, a: alpha.value };
};

/**
 * Parse a recorded CSS color into deterministic sRGB channels. Accepts hex
 * (#rgb/#rgba/#rrggbb/#rrggbbaa), rgb()/rgba(), hsl()/hsla() (comma or space
 * syntax, optional "/" alpha) and CSS named colors. Context-dependent names
 * (currentcolor, system colors) and anything outside this grammar are
 * reported as `{ ok: false, reason, detail }` — never guessed or coerced.
 */
export function parseCssColor(value) {
  if (typeof value !== 'string') return contrastFailure('not_text', 'color value must be text');
  const raw = value.trim();
  if (!raw) return contrastFailure('empty', 'color value is empty');
  if (raw.length > CONTRAST_VALUE_MAX) return contrastFailure('too_long', `color value must be at most ${CONTRAST_VALUE_MAX} characters`);
  let channels;
  if (raw.startsWith('#')) {
    if (!CSS_HEX_COLOR_PATTERN.test(raw)) return contrastFailure('unsupported_syntax', 'hex colors must use 3, 4, 6 or 8 hex digits');
    channels = expandHexColor(raw.slice(1));
  } else {
    const fn = /^([a-z]+)\((.*)\)$/i.exec(raw);
    if (fn) {
      const name = fn[1].toLowerCase();
      if (name === 'rgb' || name === 'rgba') channels = parseContrastRgbArgs(fn[2]);
      else if (name === 'hsl' || name === 'hsla') channels = parseContrastHslArgs(fn[2]);
      else return contrastFailure('unsupported_syntax', `CSS color function ${name}() is not supported; use hex, rgb()/rgba(), hsl()/hsla() or a named color`);
      if (!channels.ok) return channels;
    } else if (/^[a-z]+$/i.test(raw)) {
      const lower = raw.toLowerCase();
      if (lower === 'transparent') channels = { r: 0, g: 0, b: 0, a: 0 };
      else if (CSS_DYNAMIC_COLOR_KEYWORDS.has(lower)) return contrastFailure('dynamic_color', `named color "${raw}" depends on the rendering context and has no fixed contrast value`);
      else if (CSS_NAMED_COLOR_HEX.has(lower)) channels = expandHexColor(CSS_NAMED_COLOR_HEX.get(lower));
      else return contrastFailure('unknown_color', `unknown CSS color name "${raw}"`);
    } else {
      return contrastFailure('unsupported_syntax', 'color value must be a hex color, rgb()/rgba(), hsl()/hsla() or a CSS named color');
    }
  }
  const r = roundNumber(channels.r, 4); const g = roundNumber(channels.g, 4); const b = roundNumber(channels.b, 4);
  return {
    ok: true, r, g, b, a: roundNumber(channels.a, 4), opaque: channels.a === 1,
    luminance: roundNumber(relativeLuminanceOf(r, g, b), 6),
    hex: normalizedHexColor(channels.r, channels.g, channels.b, channels.a),
  };
}

const requireParsedColor = (value, label) => {
  if (typeof value === 'string') {
    const parsed = parseCssColor(value);
    if (!parsed.ok) throw new Error(`invalid ${label}: ${parsed.detail}`);
    return parsed;
  }
  if (value && typeof value === 'object' && value.ok === true && Number.isFinite(value.r) && Number.isFinite(value.g) && Number.isFinite(value.b)) return value;
  if (value && typeof value === 'object' && value.ok === false && typeof value.detail === 'string') throw new Error(`invalid ${label}: ${value.detail}`);
  throw new Error(`${label} must be a CSS color string or a parsed color from parseCssColor()`);
};

/** WCAG relative luminance (0..1) of a CSS color string or parseCssColor() result. Alpha is ignored. */
export function relativeLuminance(value) {
  const parsed = requireParsedColor(value, 'color');
  return roundNumber(relativeLuminanceOf(parsed.r, parsed.g, parsed.b), 6);
}

const rawContrastRatio = (fg, bg) => {
  const lf = relativeLuminanceOf(fg.r, fg.g, fg.b); const lb = relativeLuminanceOf(bg.r, bg.g, bg.b);
  return (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
};

/** Raw WCAG contrast ratio (1..21) for two opaque colors; throws for invalid or translucent colors. */
export function contrastRatio(foreground, background) {
  const fg = requireParsedColor(foreground, 'foreground');
  const bg = requireParsedColor(background, 'background');
  if (fg.opaque === false || bg.opaque === false || fg.a < 1 || bg.a < 1) throw new Error('contrast ratio requires opaque colors; translucent colors need compositing against a known background');
  return rawContrastRatio(fg, bg);
}

const contrastConformance = (ratio) => ({
  normalText: { aa: ratio >= WCAG_CONTRAST_THRESHOLDS.normalText.aa, aaa: ratio >= WCAG_CONTRAST_THRESHOLDS.normalText.aaa },
  largeText: { aa: ratio >= WCAG_CONTRAST_THRESHOLDS.largeText.aa, aaa: ratio >= WCAG_CONTRAST_THRESHOLDS.largeText.aaa },
  nonText: { aa: ratio >= WCAG_CONTRAST_THRESHOLDS.nonText.aa },
});

/**
 * Contrast assessment for two opaque colors: truncated 2-decimal ratio,
 * relative luminances and WCAG AA/AAA threshold booleans. Throws on invalid
 * or translucent colors; use analyzeTokenContrast for non-throwing reports.
 */
export function evaluateContrast(foreground, background) {
  const fg = requireParsedColor(foreground, 'foreground');
  const bg = requireParsedColor(background, 'background');
  if (fg.opaque === false || bg.opaque === false || fg.a < 1 || bg.a < 1) throw new Error('contrast evaluation requires opaque colors; translucent colors need compositing against a known background');
  const raw = rawContrastRatio(fg, bg);
  return {
    ratio: truncateNumber(raw, 2), conformance: contrastConformance(raw),
    luminance: { foreground: roundNumber(relativeLuminanceOf(fg.r, fg.g, fg.b), 6), background: roundNumber(relativeLuminanceOf(bg.r, bg.g, bg.b), 6) },
    foreground: fg.hex, background: bg.hex,
  };
}

const contrastNameWords = (name) => name
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/[^A-Za-z0-9]+/g, ' ')
  .trim()
  .toLowerCase()
  .split(/\s+/)
  .filter(Boolean);
const compareContrastPairs = (a, b) => {
  if (a.foreground !== b.foreground) return a.foreground < b.foreground ? -1 : 1;
  if (a.background !== b.background) return a.background < b.background ? -1 : 1;
  return 0;
};
// Deterministic, name-only pair suggestions: foreground-role keywords against
// background-role keywords, plus `on<token>` pairs. Ambiguous names (both
// roles, or several tokens sharing the `on` target slug) are never guessed.
const suggestContrastPairs = (colorTokens) => {
  const pairs = new Map();
  const add = (foreground, background, rule) => {
    if (foreground === background) return;
    const key = `${foreground}\u0000${background}`;
    if (!pairs.has(key)) pairs.set(key, { foreground, background, rule });
  };
  const wordsByToken = new Map(colorTokens.map((token) => [token.name, contrastNameWords(token.name)]));
  const roles = (name) => {
    const words = wordsByToken.get(name);
    return {
      foreground: words.some((word) => CONTRAST_FOREGROUND_KEYWORDS.has(word)),
      background: words.some((word) => CONTRAST_BACKGROUND_KEYWORDS.has(word)),
    };
  };
  const foregroundTokens = colorTokens.filter((token) => { const r = roles(token.name); return r.foreground && !r.background; });
  const backgroundTokens = colorTokens.filter((token) => { const r = roles(token.name); return r.background && !r.foreground; });
  for (const fg of foregroundTokens) for (const bg of backgroundTokens) add(fg.name, bg.name, 'name-keyword');
  const tokensBySlug = new Map();
  for (const token of colorTokens) {
    const slug = wordsByToken.get(token.name).join('');
    if (!tokensBySlug.has(slug)) tokensBySlug.set(slug, []);
    tokensBySlug.get(slug).push(token);
  }
  for (const token of colorTokens) {
    const words = wordsByToken.get(token.name);
    if (words.length < 2 || words[0] !== 'on') continue;
    const target = tokensBySlug.get(words.slice(1).join('')) ?? [];
    if (target.length === 1) add(token.name, target[0].name, 'on-token');
  }
  return [...pairs.values()].sort(compareContrastPairs);
};

// Theme resolution mirrors the CSS export's effective value: light is
// lightValue ?? value; dark is darkValue ?? value, with the light :root
// declaration inherited when a token has no dark override (from: 'inherit').
const resolveContrastThemeValue = (token, theme) => {
  if (theme === 'light') {
    if (token.lightValue != null) return { value: token.lightValue, from: 'lightValue' };
    if (token.value != null) return { value: token.value, from: 'value' };
    return { value: null, from: null };
  }
  if (token.darkValue != null) return { value: token.darkValue, from: 'darkValue' };
  if (token.value != null) return { value: token.value, from: 'value' };
  if (token.lightValue != null) return { value: token.lightValue, from: 'inherit' };
  return { value: null, from: null };
};
const contrastMissingDetail = (theme) => (theme === 'light'
  ? 'no lightValue or value recorded for the light theme'
  : 'no darkValue, value or lightValue recorded for the dark theme');

const contrastTally = (rows) => {
  const evaluatedRows = rows.filter((row) => row.status === 'evaluated');
  return {
    evaluations: rows.length, evaluated: evaluatedRows.length, skipped: rows.length - evaluatedRows.length,
    pass: {
      normalTextAA: evaluatedRows.filter((row) => row.conformance.normalText.aa).length,
      normalTextAAA: evaluatedRows.filter((row) => row.conformance.normalText.aaa).length,
      largeTextAA: evaluatedRows.filter((row) => row.conformance.largeText.aa).length,
      largeTextAAA: evaluatedRows.filter((row) => row.conformance.largeText.aaa).length,
      nonTextAA: evaluatedRows.filter((row) => row.conformance.nonText.aa).length,
    },
  };
};

/**
 * Deterministic contrast report over recorded token rows. Color tokens only.
 * Without `pairs`, pairs are suggested from token-name keywords; pass
 * `pairs: [{ foreground, background }]` for explicit foreground/background
 * color token names. `themes` defaults to both light and dark. Read-only.
 */
export function analyzeTokenContrast(tokens, options = {}) {
  if (!Array.isArray(tokens)) throw new Error('tokens must be an array');
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('options must be an object');
  const { pairs, themes = DESIGN_CONTRAST_THEMES } = options;
  if (!Array.isArray(themes) || themes.length === 0) throw new Error("themes must be a non-empty array containing only 'light' and 'dark'");
  for (const theme of themes) if (!DESIGN_CONTRAST_THEMES.includes(theme)) throw new Error(`invalid contrast theme "${theme}": themes must contain only "light" and "dark"`);
  const themeList = DESIGN_CONTRAST_THEMES.filter((theme) => themes.includes(theme));

  const normalized = tokens.map((token, index) => normalizedSnapshotToken(token, index, 'recorded'));
  const colorTokens = normalized.filter((token) => token.tokenType === 'color').sort(compareTokenRecords);
  const colorByName = new Map();
  for (const token of colorTokens) {
    if (colorByName.has(token.name)) throw new Error(`duplicate token color:${token.name}`);
    colorByName.set(token.name, token);
  }
  const nonColorByName = new Map();
  for (const token of normalized) if (token.tokenType !== 'color' && !nonColorByName.has(token.name)) nonColorByName.set(token.name, token);

  let pairDefs = []; let source = 'suggested';
  if (pairs === undefined || pairs === null) {
    pairDefs = suggestContrastPairs(colorTokens);
  } else {
    if (!Array.isArray(pairs)) throw new Error('pairs must be an array of { foreground, background } token names');
    source = 'explicit';
    const dedup = new Map();
    pairs.forEach((pair, index) => {
      if (!pair || typeof pair !== 'object' || Array.isArray(pair)) throw new Error(`pair at index ${index} must be an object with foreground and background token names`);
      const clean = (value, field) => {
        if (typeof value !== 'string' || !value.trim() || value.trim().length > CONTRAST_NAME_MAX) throw new Error(`pair at index ${index} ${field} must be a non-empty token name of at most ${CONTRAST_NAME_MAX} characters`);
        return value.trim();
      };
      const foreground = clean(pair.foreground, 'foreground'); const background = clean(pair.background, 'background');
      const key = `${foreground}\u0000${background}`;
      if (!dedup.has(key)) dedup.set(key, { foreground, background, rule: null });
    });
    pairDefs = [...dedup.values()].sort(compareContrastPairs);
  }

  const colors = []; const missing = [];
  for (const token of colorTokens) {
    for (const theme of themeList) {
      const resolved = resolveContrastThemeValue(token, theme);
      if (resolved.value == null) {
        const detail = contrastMissingDetail(theme);
        colors.push({ tokenType: 'color', name: token.name, theme, value: null, status: 'missing', color: null, alpha: null, luminance: null, opaque: null, reason: 'missing_value', detail, resolvedFrom: null });
        missing.push({ tokenType: 'color', name: token.name, theme, reason: 'missing_value', detail });
        continue;
      }
      if (theme === 'dark' && token.darkValue == null && token.value == null) {
        missing.push({ tokenType: 'color', name: token.name, theme: 'dark', reason: 'dark_value_missing', detail: 'no darkValue or value recorded; the dark theme inherits the light :root declaration' });
      }
      const parsed = parseCssColor(resolved.value);
      if (!parsed.ok) {
        colors.push({ tokenType: 'color', name: token.name, theme, value: resolved.value, status: 'unsupported', color: null, alpha: null, luminance: null, opaque: null, reason: parsed.reason, detail: parsed.detail, resolvedFrom: resolved.from });
        continue;
      }
      colors.push({
        tokenType: 'color', name: token.name, theme, value: resolved.value, status: 'ok',
        color: parsed.hex, alpha: parsed.a, luminance: parsed.luminance, opaque: parsed.opaque,
        reason: null, detail: null, resolvedFrom: resolved.from,
      });
    }
  }

  const results = [];
  const describeSide = (role, name, theme) => {
    const token = colorByName.get(name);
    if (!token) {
      const other = nonColorByName.get(name);
      if (other) return { ok: false, reason: 'not_color_token', parseReason: null, detail: `${role} token "${name}" is recorded as ${other.tokenType}, not color`, value: null, from: null, parsed: null };
      return { ok: false, reason: 'token_not_found', parseReason: null, detail: `no recorded color token named "${name}"`, value: null, from: null, parsed: null };
    }
    const resolved = resolveContrastThemeValue(token, theme);
    if (resolved.value == null) return { ok: false, reason: 'missing_value', parseReason: null, detail: `${role} token "${name}" has no recorded color value for the ${theme} theme`, value: null, from: null, parsed: null };
    const parsed = parseCssColor(resolved.value);
    if (!parsed.ok) return { ok: false, reason: 'unsupported_color', parseReason: parsed.reason, detail: `${role} token "${name}" value is not a supported contrast color: ${parsed.detail}`, value: resolved.value, from: resolved.from, parsed: null };
    if (!parsed.opaque) return { ok: false, reason: 'non_opaque', parseReason: null, detail: `${role} token "${name}" has alpha ${parsed.a}; contrast analysis requires opaque colors because background compositing is not evaluated`, value: resolved.value, from: resolved.from, parsed };
    return { ok: true, reason: null, parseReason: null, detail: null, value: resolved.value, from: resolved.from, parsed };
  };

  for (const pair of pairDefs) {
    for (const theme of themeList) {
      const fg = describeSide('foreground', pair.foreground, theme);
      const bg = describeSide('background', pair.background, theme);
      const row = {
        foreground: pair.foreground, background: pair.background, theme, source, rule: pair.rule ?? null,
        status: 'skipped',
        foregroundValue: fg.value, backgroundValue: bg.value,
        foregroundColor: fg.parsed ? fg.parsed.hex : null, backgroundColor: bg.parsed ? bg.parsed.hex : null,
        resolvedFrom: { foreground: fg.from, background: bg.from },
        ratio: null, conformance: null, reason: null, detail: null, parseReason: null, issues: [],
      };
      if (!fg.ok) row.issues.push({ side: 'foreground', reason: fg.reason, detail: fg.detail, parseReason: fg.parseReason });
      if (!bg.ok) row.issues.push({ side: 'background', reason: bg.reason, detail: bg.detail, parseReason: bg.parseReason });
      if (row.issues.length) {
        row.reason = row.issues[0].reason; row.detail = row.issues[0].detail; row.parseReason = row.issues[0].parseReason;
      } else {
        const raw = rawContrastRatio(fg.parsed, bg.parsed);
        row.status = 'evaluated'; row.ratio = truncateNumber(raw, 2); row.conformance = contrastConformance(raw);
      }
      results.push(row);
    }
  }

  const totals = contrastTally(results);
  const byTheme = {};
  for (const theme of themeList) byTheme[theme] = contrastTally(results.filter((row) => row.theme === theme));
  return {
    format: DESIGN_CONTRAST_FORMAT,
    standard: 'WCAG 2.x relative-luminance contrast ratio with sRGB linearisation (0.04045 breakpoint) and WCAG 1.4.3 / 1.4.6 / 1.4.11 thresholds',
    thresholds: WCAG_CONTRAST_THRESHOLDS,
    themes: themeList,
    summary: {
      colorTokens: colorTokens.length, pairs: pairDefs.length,
      evaluations: totals.evaluations, evaluated: totals.evaluated, skipped: totals.skipped,
      missing: missing.length, pass: totals.pass, byTheme,
    },
    results, colors, missing,
    policy: 'Deterministic WCAG contrast math over recorded color token values only. Suggested pairs come from token-name keywords, not verified UI usage; text size/weight and non-text semantics are not captured. No DOM, computed style, screenshot, rendered pixel or user-agent evaluation is captured. Passing these pairs is not a full WCAG or accessibility audit.',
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
  createSystem({ projectId, name, description = null, direction = null, createdBy = 'owner' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    // V6.4 A05 actor-template: route supplies the verified principal text
    // (instance owner keeps the legacy 'owner' sentinel); body spoofing ignored.
    const by = text(createdBy, 'createdBy', 160) || 'owner';
    const id = `ds_${randomUUID().slice(0, 12)}`; const at = now();
    try { this.db.prepare('INSERT INTO design_systems (id,project_id,name,description,direction,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, projectId, text(name, 'name', 160, true), text(description, 'description', 4000), text(direction, 'direction', 4000), 'draft', by, at, at); }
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
  addAnnotation(systemId, { pageUrl = null, componentName = null, selector = null, viewport = null, theme = 'light', language = 'en', comment, evidence = null, createdBy = 'owner' } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!['light','dark','system','other'].includes(theme)) throw new Error('invalid annotation theme');
    const by = text(createdBy, 'createdBy', 160) || 'owner';
    const id = `da_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO design_annotations (id,system_id,project_id,page_url,component_name,selector,viewport,theme,language,comment,status,evidence,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, systemId, row.project_id, text(pageUrl, 'pageUrl', 2000), text(componentName, 'componentName', 160), text(selector, 'selector', 500), text(viewport, 'viewport', 80), theme, text(language, 'language', 30, true), text(comment, 'comment', 6000, true), 'open', text(evidence, 'evidence', 4000), by, at, at);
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
  analyzeContrast(systemId, options = {}) {
    const s = this.getSystem(systemId); if (!s) throw new Error('design system not found');
    return { systemId, name: s.name, status: s.status, ...analyzeTokenContrast(s.tokens, options) };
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
