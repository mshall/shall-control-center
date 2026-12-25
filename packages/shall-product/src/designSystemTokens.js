/**
 * V10 P1-01 / SW-348 — pure deterministic design-system token and contract core.
 *
 * This is the shared, data-only foundation for the P1-01 redesign: typography,
 * spacing, colour/elevation, motion, focus rings, radius and touch targets, plus
 * explicit status semantics (label + icon, never colour alone), a WCAG 2.2 AA
 * contrast evaluator for the chosen light/dark palettes, RTL logical-property
 * mapping, reduced-motion fallback and a token-only component contract.
 *
 * It is deliberately NOT runtime wiring and NOT a CSS edit:
 *   - no file, network, timer, process, environment or randomness access;
 *   - the palette IS the single canonical runtime colour definition for the
 *     approved VANTHOR identity (Obsidian / Warm Ivory / Graphite / Platinum);
 *     `apps/local-runtime/src/v3-style.css` embeds its generated bridge and
 *     `brand/vanthor/design-tokens.json` mirrors these exact role values;
 *   - the runtime consumes this module only through the generated CSS bridge
 *     (`designTokenCss.js` -> the embedded block in v3-style.css).
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md — P1-01
 *   docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md — P1-01
 *   docs/implementation/workstreams/v10-h05-accessibility-audit.md — w326
 *   brand/vanthor/design-tokens.json — brand-facing mirror of COLOR_PALETTES
 *   docs/implementation/workstreams/p0-brand-token-single-source.md — source map
 *
 * Usage sketch:
 *   const result = evaluateWcagContrast('#141614', '#DADCE5', { kind: 'text' });
 *   result.passes;                         // exact WCAG AA comparison
 *   auditDesignSystemContrast().ok;        // every chosen pair in both themes
 *   getStatusPresentation('done').label;   // 'Done' + icon + colour tokens
 *   resolveToken('color.text', { theme: 'dark' });
 *   toLogicalProperties({ marginLeft: 8 }); // { marginInlineStart: 8 }
 *   validateComponentContract({ name: 'button', properties: { color: 'color.text' } });
 */

import { contrastRatio, parseCssColor } from './designStudio.js';

export const DESIGN_SYSTEM_FORMAT = 'shall-design-system-tokens-v1';
export const DESIGN_SYSTEM_VERSION = 1;
export const DESIGN_SYSTEM_CONTRAST_FORMAT = 'shall-design-system-contrast-audit-v1';
export const DESIGN_SYSTEM_AUDIT_FORMAT = 'shall-design-system-audit-v1';
export const COMPONENT_CONTRACT_FORMAT = 'shall-component-token-contract-v1';

export const DESIGN_SYSTEM_THEMES = Object.freeze(['light', 'dark']);
export const WCAG_VERSION = '2.2';
/** WCAG 2.2 AA minimum contrast ratios. `largeText` is 18pt regular / 14pt bold. */
export const WCAG_AA_THRESHOLDS = Object.freeze({ text: 4.5, largeText: 3, nonText: 3 });
export const CONTRAST_KINDS = Object.freeze(Object.keys(WCAG_AA_THRESHOLDS));

/** WCAG 2.2 SC 2.5.8 minimum target size, and the 44px mobile advisory (w326). */
export const TOUCH_TARGET_MINIMUM = 24;
export const TOUCH_TARGET_ADVISORY = 44;

export class DesignSystemTokenError extends Error {
  constructor(message, code = 'design_system_token_error', details = undefined) {
    super(message);
    this.name = 'DesignSystemTokenError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// ---------------------------------------------------------------------------
// Typography
// ---------------------------------------------------------------------------
export const TYPOGRAPHY_SCALE = deepFreeze({
  micro: { fontSize: 11, lineHeight: 16, fontWeight: 600, letterSpacing: '0.02em' },
  caption: { fontSize: 12, lineHeight: 18, fontWeight: 400, letterSpacing: '0' },
  body: { fontSize: 14, lineHeight: 22, fontWeight: 400, letterSpacing: '0' },
  bodyLarge: { fontSize: 16, lineHeight: 24, fontWeight: 400, letterSpacing: '0' },
  title: { fontSize: 20, lineHeight: 28, fontWeight: 600, letterSpacing: '-0.01em' },
  heading: { fontSize: 24, lineHeight: 32, fontWeight: 600, letterSpacing: '-0.015em' },
  display: { fontSize: 32, lineHeight: 40, fontWeight: 600, letterSpacing: '-0.02em' },
});

export const TYPOGRAPHY_FAMILIES = deepFreeze({
  sans: 'system-ui, -apple-system, "SF Pro Text", "Segoe UI", Roboto, "Noto Sans", "Noto Sans Arabic", sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
});

// ---------------------------------------------------------------------------
// Spacing / radius / motion / focus / touch
// ---------------------------------------------------------------------------
export const SPACING_SCALE = deepFreeze({
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
});

export const RADIUS_SCALE = deepFreeze({
  none: 0,
  xs: 4,
  sm: 6,
  md: 10,
  lg: 14,
  xl: 22,
  full: 9999,
});

export const MOTION_DURATIONS = deepFreeze({
  instant: 0,
  fast: 120,
  base: 180,
  slow: 260,
  slower: 400,
});

export const MOTION_EASINGS = deepFreeze({
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  enter: 'cubic-bezier(0, 0, 0.2, 1)',
  exit: 'cubic-bezier(0.4, 0, 1, 1)',
});

/** Width/offset/style/contrast of the focus ring (v3 used 2px accent + 2px offset). */
export const FOCUS_TOKENS = deepFreeze({
  width: 2,
  offset: 2,
  style: 'solid',
  minimumContrast: 3,
  colorRole: 'accent',
});

export const TOUCH_TOKENS = deepFreeze({
  minimum: TOUCH_TARGET_MINIMUM,
  advisory: TOUCH_TARGET_ADVISORY,
});

// ---------------------------------------------------------------------------
// Colour palette — the single canonical runtime colour definition for the
// approved VANTHOR identity.
//
// The four approved inks (brand/vanthor/design-tokens.json color.palette) are
// Obsidian #141614, Warm Ivory #F4F3EF, Graphite #292B32 and Platinum #DADCE5.
// Every brand role below is one of those inks or an sRGB mix of two approved
// inks (surface2/surface3/line/lineStrong). Light functional signal colours
// are deepened (55% signal + 45% Obsidian) so every TEXT_ROLES x
// TEXT_BACKGROUNDS contrast pair stays >= 4.5:1 AA on the approved
// Platinum-derived surfaces; dark signal colours are unchanged.
//
// designTokenCss.js generates the runtime bridge from this object and
// brand/vanthor/design-tokens.json mirrors it exactly. Change this block, then
// regenerate the bridge and the JSON mirror; the drift gate is
// apps/local-runtime/test/v10-p101-brand-token-single-source.test.js.
// ---------------------------------------------------------------------------
export const BRAND_PALETTE = deepFreeze({
  obsidian: '#141614',
  warmIvory: '#F4F3EF',
  graphite: '#292B32',
  platinum: '#DADCE5',
});

export const COLOR_PALETTES = deepFreeze({
  light: {
    bg: BRAND_PALETTE.warmIvory,
    surface: BRAND_PALETTE.platinum,
    surface2: '#C2C4CC', // color-mix(in srgb, #DADCE5 88%, #141614)
    surface3: '#AEB0B7', // color-mix(in srgb, #DADCE5 78%, #141614)
    text: BRAND_PALETTE.obsidian,
    muted: BRAND_PALETTE.graphite,
    line: '#CBCBC9', // color-mix(in srgb, #292B32 20%, #F4F3EF)
    lineStrong: '#9F9FA0', // color-mix(in srgb, #292B32 42%, #F4F3EF)
    borderControl: BRAND_PALETTE.graphite,
    accent: BRAND_PALETTE.obsidian,
    accentHover: BRAND_PALETTE.graphite,
    accentInk: BRAND_PALETTE.warmIvory,
    accentSoft: BRAND_PALETTE.platinum,
    warm: '#D7A25C',
    green: '#0F4529', // 55% #0B6B3A + 45% #141614 — AA on every light surface
    red: '#621A19', // 55% #A11D1D + 45% #141614
    orange: '#5E3310', // 55% #9A4A0C + 45% #141614
    blue: '#0D3B52', // 55% #075985 + 45% #141614
  },
  dark: {
    bg: BRAND_PALETTE.obsidian,
    surface: BRAND_PALETTE.graphite,
    surface2: '#3E4047', // color-mix(in srgb, #292B32 88%, #DADCE5)
    surface3: '#505259', // color-mix(in srgb, #292B32 78%, #DADCE5)
    text: BRAND_PALETTE.warmIvory,
    muted: BRAND_PALETTE.platinum,
    line: '#4C4E56', // color-mix(in srgb, #DADCE5 20%, #292B32)
    lineStrong: '#797B83', // color-mix(in srgb, #DADCE5 45%, #292B32)
    borderControl: BRAND_PALETTE.platinum,
    accent: BRAND_PALETTE.warmIvory,
    accentHover: BRAND_PALETTE.platinum,
    accentInk: BRAND_PALETTE.obsidian,
    accentSoft: BRAND_PALETTE.graphite,
    warm: '#E8B779',
    green: '#8FDFAC',
    red: '#FFB1B1',
    orange: '#FFC091',
    blue: '#B7E4FF',
  },
});

export const ELEVATION_TOKENS = deepFreeze({
  light: {
    none: 'none',
    sm: '0 1px 2px rgba(55, 38, 20, 0.06), 0 1px 8px rgba(55, 38, 20, 0.04)',
    md: '0 12px 34px rgba(55, 38, 20, 0.12)',
  },
  dark: {
    none: 'none',
    sm: '0 1px 2px rgba(0, 0, 0, 0.22), 0 1px 8px rgba(0, 0, 0, 0.14)',
    md: '0 18px 50px rgba(0, 0, 0, 0.42)',
  },
});

// ---------------------------------------------------------------------------
// Status semantics — every status has a unique label AND a unique icon.
// The tone/colour tokens are secondary: colour is never the only carrier.
// ---------------------------------------------------------------------------
export const STATUS_KEYS = Object.freeze([
  'in_progress',
  'done',
  'blocked',
  'pending',
  'needs_action',
  'paused',
  'failed',
  'cancelled',
  'verifying',
]);

export const STATUS_SEMANTICS = deepFreeze({
  in_progress: { label: 'In Progress', icon: 'progress', tone: 'light-blue' },
  done: { label: 'Done', icon: 'check', tone: 'green' },
  blocked: { label: 'Blocked', icon: 'block', tone: 'red' },
  pending: { label: 'Pending', icon: 'clock', tone: 'grey' },
  needs_action: { label: 'Needs action', icon: 'alert', tone: 'orange' },
  paused: { label: 'Paused', icon: 'pause', tone: 'violet' },
  failed: { label: 'Failed', icon: 'cross', tone: 'red' },
  cancelled: { label: 'Cancelled', icon: 'cancel', tone: 'grey' },
  verifying: { label: 'Verifying', icon: 'verify', tone: 'teal' },
});

export const STATUS_COLORS = deepFreeze({
  light: {
    in_progress: { foreground: '#075985', background: '#e0f2fe', border: '#075985' },
    done: { foreground: '#166534', background: '#dcfce7', border: '#166534' },
    blocked: { foreground: '#991b1b', background: '#fee2e2', border: '#991b1b' },
    pending: { foreground: '#374151', background: '#f3f4f6', border: '#374151' },
    needs_action: { foreground: '#9a3412', background: '#ffedd5', border: '#9a3412' },
    paused: { foreground: '#5b21b6', background: '#ede9fe', border: '#5b21b6' },
    failed: { foreground: '#9f1239', background: '#ffe4e6', border: '#9f1239' },
    cancelled: { foreground: '#4b5563', background: '#f3f4f6', border: '#4b5563' },
    verifying: { foreground: '#115e59', background: '#ccfbf1', border: '#115e59' },
  },
  dark: {
    in_progress: { foreground: '#b9e6ff', background: '#0c2b3d', border: '#b9e6ff' },
    done: { foreground: '#b8f4cd', background: '#0d2a1b', border: '#b8f4cd' },
    blocked: { foreground: '#ffc7c7', background: '#331315', border: '#ffc7c7' },
    pending: { foreground: '#d9dee7', background: '#25272b', border: '#d9dee7' },
    needs_action: { foreground: '#ffd3b0', background: '#3a2212', border: '#ffd3b0' },
    paused: { foreground: '#ddd0ff', background: '#2a2140', border: '#ddd0ff' },
    failed: { foreground: '#ffc2cc', background: '#3b1219', border: '#ffc2cc' },
    cancelled: { foreground: '#c4c9d4', background: '#24262c', border: '#c4c9d4' },
    verifying: { foreground: '#a7f3e4', background: '#0c2f2c', border: '#a7f3e4' },
  },
});

export const STATUS_ALIASES = deepFreeze({
  running: 'in_progress',
  queued: 'pending',
  todo: 'pending',
  action_required: 'needs_action',
  completed: 'done',
  succeeded: 'done',
  canceled: 'cancelled',
  error: 'failed',
});

// ---------------------------------------------------------------------------
// The single frozen token catalogue.
// ---------------------------------------------------------------------------
export const DESIGN_TOKENS = deepFreeze({
  typography: { family: TYPOGRAPHY_FAMILIES, scale: TYPOGRAPHY_SCALE },
  spacing: SPACING_SCALE,
  radius: RADIUS_SCALE,
  colors: COLOR_PALETTES,
  elevation: ELEVATION_TOKENS,
  motion: { duration: MOTION_DURATIONS, easing: MOTION_EASINGS },
  focus: FOCUS_TOKENS,
  touch: TOUCH_TOKENS,
  status: { semantics: STATUS_SEMANTICS, colors: STATUS_COLORS },
});

// ---------------------------------------------------------------------------
// Token reference resolution
// ---------------------------------------------------------------------------
const TOKEN_REFERENCE_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9_-]+)+$/;

const assertTheme = (theme) => {
  if (!DESIGN_SYSTEM_THEMES.includes(theme)) {
    throw new DesignSystemTokenError(`theme must be one of ${DESIGN_SYSTEM_THEMES.join(', ')}`, 'unknown_theme');
  }
};

const unknownToken = (reference) => new DesignSystemTokenError(`Unknown design token "${reference}"`, 'unknown_token');

/**
 * Resolve one canonical token reference for a theme. Scalar tokens return a
 * primitive value; `typography.<role>` / `typography.family` groups return a
 * frozen group (use a scalar field for CSS). Only token references are
 * accepted: raw hex/rgb values or CSS lengths throw. Theme-dependent
 * namespaces are `color.*`, `status.<key>.*`, `elevation.*`.
 */
export function resolveToken(reference, { theme = 'light' } = {}) {
  assertTheme(theme);
  if (typeof reference !== 'string' || reference.length > 120 || !TOKEN_REFERENCE_PATTERN.test(reference)) {
    throw new DesignSystemTokenError(`"${String(reference)}" is not a design token reference (for example color.text)`, 'invalid_token_reference');
  }
  const parts = reference.split('.');

  if (parts[0] === 'color' && parts.length === 2 && own(COLOR_PALETTES[theme], parts[1])) return COLOR_PALETTES[theme][parts[1]];
  if (parts[0] === 'status' && parts.length === 3) {
    const key = normalizeStatusKey(parts[1]);
    if (key && ['foreground', 'background', 'border'].includes(parts[2])) return STATUS_COLORS[theme][key][parts[2]];
  }
  if (parts[0] === 'space' && parts.length === 2 && own(SPACING_SCALE, parts[1])) return SPACING_SCALE[parts[1]];
  if (parts[0] === 'radius' && parts.length === 2 && own(RADIUS_SCALE, parts[1])) return RADIUS_SCALE[parts[1]];
  if (parts[0] === 'motion' && parts.length === 3) {
    if (parts[1] === 'duration' && own(MOTION_DURATIONS, parts[2])) return MOTION_DURATIONS[parts[2]];
    if (parts[1] === 'easing' && own(MOTION_EASINGS, parts[2])) return MOTION_EASINGS[parts[2]];
  }
  if (parts[0] === 'elevation' && parts.length === 2 && own(ELEVATION_TOKENS[theme], parts[1])) return ELEVATION_TOKENS[theme][parts[1]];
  if (parts[0] === 'typography' && parts.length === 2) {
    // Composite groups are readable but are not valid scalar CSS values.
    if (parts[1] === 'family') return TYPOGRAPHY_FAMILIES;
    if (own(TYPOGRAPHY_SCALE, parts[1])) return TYPOGRAPHY_SCALE[parts[1]];
  }
  if (parts[0] === 'typography' && parts.length === 3) {
    if (parts[1] === 'family' && own(TYPOGRAPHY_FAMILIES, parts[2])) return TYPOGRAPHY_FAMILIES[parts[2]];
    if (own(TYPOGRAPHY_SCALE, parts[1]) && own(TYPOGRAPHY_SCALE[parts[1]], parts[2])) return TYPOGRAPHY_SCALE[parts[1]][parts[2]];
  }
  if (parts[0] === 'focus' && parts.length === 2 && own(FOCUS_TOKENS, parts[1])) return FOCUS_TOKENS[parts[1]];
  if (parts[0] === 'touch' && parts.length === 2 && own(TOUCH_TOKENS, parts[1])) return TOUCH_TOKENS[parts[1]];
  throw unknownToken(reference);
}

/**
 * Resolve a token reference to a CSS-ready scalar string (px for lengths, ms for
 * durations, unitless for numeric weights). Colours/shadow strings pass through.
 */
export function tokenCssValue(reference, { theme = 'light' } = {}) {
  const value = resolveToken(reference, { theme });
  if (value !== null && typeof value === 'object') {
    throw new DesignSystemTokenError(`token ${reference} is a group; reference one of its scalar fields`, 'composite_token');
  }
  if (typeof value !== 'number') return value;
  const parts = reference.split('.');
  if (parts[0] === 'space' || parts[0] === 'radius' || parts[0] === 'touch') return `${value}px`;
  if (parts[0] === 'focus' && (parts[1] === 'width' || parts[1] === 'offset')) return `${value}px`;
  if (parts[0] === 'typography' && (parts[2] === 'fontSize' || parts[2] === 'lineHeight')) return `${value}px`;
  if (parts[0] === 'motion' && parts[1] === 'duration') return `${value}ms`;
  return String(value);
}

// ---------------------------------------------------------------------------
// Status helpers
// ---------------------------------------------------------------------------
/** Normalise a status key (camelCase, kebab-case or a documented alias). */
export function normalizeStatusKey(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const snake = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (own(STATUS_SEMANTICS, snake)) return snake;
  return own(STATUS_ALIASES, snake) ? STATUS_ALIASES[snake] : null;
}

/** Presentation-safe semantics: the visible label and icon identifier (non-colour cues). */
export function getStatusSemantics(status) {
  const key = normalizeStatusKey(status);
  if (!key) throw new DesignSystemTokenError(`Unknown status "${String(status)}"`, 'unknown_status');
  return deepFreeze({
    key,
    ...STATUS_SEMANTICS[key],
    nonColorCues: ['label', 'icon'],
  });
}

/** Full status descriptor for a theme. Label and icon are always present. */
export function getStatusPresentation(status, { theme = 'light' } = {}) {
  assertTheme(theme);
  const semantics = getStatusSemantics(status);
  const colors = STATUS_COLORS[theme][semantics.key];
  return deepFreeze({ ...semantics, ...colors, theme });
}

// ---------------------------------------------------------------------------
// WCAG 2.2 AA contrast evaluator
// ---------------------------------------------------------------------------
/**
 * Evaluate two opaque CSS colours against a WCAG 2.2 AA threshold.
 * Returns `{ ok:false, passes:false, ratio:null, ... }` for invalid or
 * translucent input — it never guesses. `ratio` is rounded for display while
 * `passes` compares the unrounded contrast ratio.
 */
export function evaluateWcagContrast(foreground, background, { kind = 'text' } = {}) {
  if (!own(WCAG_AA_THRESHOLDS, kind)) {
    throw new DesignSystemTokenError(`kind must be one of ${CONTRAST_KINDS.join(', ')}`, 'invalid_contrast_kind');
  }
  const required = WCAG_AA_THRESHOLDS[kind];
  const fg = parseCssColor(foreground);
  const bg = parseCssColor(background);
  if (!fg.ok || !bg.ok) {
    return {
      ok: false, passes: false, ratio: null, required, kind,
      reason: !fg.ok ? 'invalid_foreground' : 'invalid_background',
      detail: !fg.ok ? fg.detail : bg.detail,
    };
  }
  if (fg.a < 1 || bg.a < 1 || fg.opaque === false || bg.opaque === false) {
    return {
      ok: false, passes: false, ratio: null, required, kind,
      reason: 'translucent_color',
      detail: 'contrast evaluation requires opaque colours; composite translucent colours against a known background first',
    };
  }
  const raw = contrastRatio(foreground, background);
  return {
    ok: true,
    kind,
    required,
    passes: raw >= required,
    ratio: Math.round(raw * 100) / 100,
    foreground: fg.hex,
    background: bg.hex,
    wcagVersion: WCAG_VERSION,
  };
}

const TEXT_ROLES = Object.freeze(['text', 'muted', 'accent', 'green', 'red', 'orange', 'blue']);
const TEXT_BACKGROUNDS = Object.freeze(['bg', 'surface', 'surface2', 'surface3', 'accentSoft']);
const NON_TEXT_ROLES = Object.freeze(['accent', 'borderControl', 'muted']);
const NON_TEXT_BACKGROUNDS = Object.freeze(['bg', 'surface', 'surface2', 'surface3']);

const contrastPair = (theme, kind, foreground, background) => Object.freeze({
  id: `${theme}.${kind}.${foreground.replaceAll('.', '-')}.on.${background.replaceAll('.', '-')}`,
  theme,
  kind,
  foreground,
  background,
});

const buildContrastPairs = () => {
  const pairs = [];
  for (const theme of DESIGN_SYSTEM_THEMES) {
    for (const role of TEXT_ROLES) {
      for (const bg of TEXT_BACKGROUNDS) pairs.push(contrastPair(theme, 'text', `color.${role}`, `color.${bg}`));
    }
    pairs.push(contrastPair(theme, 'text', 'color.accentInk', 'color.accent'));
    pairs.push(contrastPair(theme, 'text', 'color.accentInk', 'color.accentHover'));
    for (const role of NON_TEXT_ROLES) {
      for (const bg of NON_TEXT_BACKGROUNDS) pairs.push(contrastPair(theme, 'nonText', `color.${role}`, `color.${bg}`));
    }
    for (const key of STATUS_KEYS) {
      pairs.push(contrastPair(theme, 'text', `status.${key}.foreground`, `status.${key}.background`));
      pairs.push(contrastPair(theme, 'nonText', `status.${key}.foreground`, 'color.surface'));
      pairs.push(contrastPair(theme, 'nonText', `status.${key}.foreground`, 'color.bg'));
    }
  }
  return Object.freeze(pairs);
};

/** The chosen light/dark palette pairs that the contract requires to pass AA. */
export const CONTRAST_PAIRS = buildContrastPairs();

/**
 * Audit the chosen palette pairs. Each pair uses token references, so a theme
 * or token typo fails the audit instead of silently checking a wrong colour.
 */
export function auditDesignSystemContrast(pairs = CONTRAST_PAIRS) {
  if (!Array.isArray(pairs)) throw new DesignSystemTokenError('pairs must be an array', 'invalid_contrast_pairs');
  const results = [];
  for (const pair of pairs) {
    if (!pair || typeof pair !== 'object' || typeof pair.id !== 'string' || !DESIGN_SYSTEM_THEMES.includes(pair.theme)
      || typeof pair.foreground !== 'string' || typeof pair.background !== 'string' || !own(WCAG_AA_THRESHOLDS, pair.kind)) {
      throw new DesignSystemTokenError('each contrast pair needs id, theme, kind, foreground and background token references', 'invalid_contrast_pair');
    }
    let foreground;
    let background;
    try {
      foreground = resolveToken(pair.foreground, { theme: pair.theme });
      background = resolveToken(pair.background, { theme: pair.theme });
    } catch (error) {
      results.push({ id: pair.id, theme: pair.theme, kind: pair.kind, foreground: pair.foreground, background: pair.background, passes: false, ratio: null, required: WCAG_AA_THRESHOLDS[pair.kind], error: error.message });
      continue;
    }
    const evaluation = evaluateWcagContrast(foreground, background, { kind: pair.kind });
    results.push({
      id: pair.id, theme: pair.theme, kind: pair.kind,
      foreground: pair.foreground, background: pair.background,
      foregroundValue: foreground, backgroundValue: background,
      ratio: evaluation.ratio, required: evaluation.required, passes: evaluation.passes,
      ...(evaluation.ok ? {} : { error: evaluation.detail }),
    });
  }
  const failed = results.filter((result) => !result.passes).map((result) => result.id);
  return {
    format: DESIGN_SYSTEM_CONTRAST_FORMAT,
    wcagVersion: WCAG_VERSION,
    thresholds: WCAG_AA_THRESHOLDS,
    ok: failed.length === 0,
    total: results.length,
    passed: results.length - failed.length,
    failedCount: failed.length,
    failed,
    results,
  };
}

// ---------------------------------------------------------------------------
// Focus ring helper
// ---------------------------------------------------------------------------
/** Resolve the focus-ring tokens for a theme into a CSS-ready outline recipe. */
export function focusRing(theme = 'light') {
  assertTheme(theme);
  const color = COLOR_PALETTES[theme].accent;
  const { width, offset, style, minimumContrast } = FOCUS_TOKENS;
  return deepFreeze({
    theme,
    colorToken: 'color.accent',
    color,
    width,
    offset,
    style,
    minimumContrast,
    outline: `${width}px ${style} ${color}`,
    outlineOffset: `${offset}px`,
  });
}

// ---------------------------------------------------------------------------
// Touch target contract
// ---------------------------------------------------------------------------
/**
 * Classify a measured target against the 24px WCAG 2.2 AA minimum and the 44px
 * mobile advisory. Passing the minimum is `ok`; 44px is advisory only.
 */
export function evaluateTouchTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new DesignSystemTokenError('touch target must be an object with width and height in CSS px', 'invalid_touch_target');
  }
  const { width, height } = target;
  if (!Number.isFinite(width) || width < 0 || !Number.isFinite(height) || height < 0) {
    throw new DesignSystemTokenError('touch target width and height must be finite non-negative numbers', 'invalid_touch_target');
  }
  const passesMinimum = width >= TOUCH_TARGET_MINIMUM && height >= TOUCH_TARGET_MINIMUM;
  const meetsAdvisory = width >= TOUCH_TARGET_ADVISORY && height >= TOUCH_TARGET_ADVISORY;
  return {
    width,
    height,
    minimum: TOUCH_TARGET_MINIMUM,
    advisory: TOUCH_TARGET_ADVISORY,
    passesMinimum,
    meetsAdvisory,
    ok: passesMinimum,
    classification: meetsAdvisory ? 'recommended' : passesMinimum ? 'minimum' : 'below-minimum',
  };
}

// ---------------------------------------------------------------------------
// Reduced-motion fallback
// ---------------------------------------------------------------------------
export const REDUCED_MOTION_FALLBACK = deepFreeze({
  mediaQuery: '@media (prefers-reduced-motion: reduce)',
  duration: { instant: 0, fast: 0, base: 0, slow: 0, slower: 0 },
  easing: { standard: 'linear', enter: 'linear', exit: 'linear' },
  transitionProperty: 'none',
  animationName: 'none',
  scrollBehavior: 'auto',
});

/**
 * Resolve the motion policy for a reduced-motion preference. When reduced, all
 * durations collapse to 0 and transition/animation are disabled; scroll jumps.
 */
export function resolveMotion({ reducedMotion = false } = {}) {
  if (typeof reducedMotion !== 'boolean') {
    throw new DesignSystemTokenError('reducedMotion must be a boolean', 'invalid_reduced_motion');
  }
  if (reducedMotion) return deepFreeze({ reducedMotion: true, ...REDUCED_MOTION_FALLBACK });
  return deepFreeze({
    reducedMotion: false,
    duration: MOTION_DURATIONS,
    easing: MOTION_EASINGS,
    transitionProperty: null,
    animationName: null,
    scrollBehavior: 'auto',
  });
}

// ---------------------------------------------------------------------------
// RTL logical-property mapping
// ---------------------------------------------------------------------------
const PHYSICAL_TO_LOGICAL_CAMEL = deepFreeze({
  marginLeft: 'marginInlineStart',
  marginRight: 'marginInlineEnd',
  paddingLeft: 'paddingInlineStart',
  paddingRight: 'paddingInlineEnd',
  borderLeft: 'borderInlineStart',
  borderRight: 'borderInlineEnd',
  borderLeftWidth: 'borderInlineStartWidth',
  borderLeftStyle: 'borderInlineStartStyle',
  borderLeftColor: 'borderInlineStartColor',
  borderRightWidth: 'borderInlineEndWidth',
  borderRightStyle: 'borderInlineEndStyle',
  borderRightColor: 'borderInlineEndColor',
  left: 'insetInlineStart',
  right: 'insetInlineEnd',
  borderTopLeftRadius: 'borderStartStartRadius',
  borderTopRightRadius: 'borderStartEndRadius',
  borderBottomLeftRadius: 'borderEndStartRadius',
  borderBottomRightRadius: 'borderEndEndRadius',
});

const camelToKebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Physical -> logical CSS property names (camelCase and kebab-case variants). */
export const RTL_PROPERTY_MAP = deepFreeze((() => {
  const map = {};
  for (const [physical, logical] of Object.entries(PHYSICAL_TO_LOGICAL_CAMEL)) {
    map[physical] = logical;
    const kebabPhysical = camelToKebab(physical);
    if (kebabPhysical !== physical) map[kebabPhysical] = camelToKebab(logical);
  }
  return map;
})());

const PHYSICAL_VALUE_MAP = deepFreeze({
  textAlign: { left: 'start', right: 'end' },
  'text-align': { left: 'start', right: 'end' },
  float: { left: 'inline-start', right: 'inline-end' },
  clear: { left: 'inline-start', right: 'inline-end' },
});

/**
 * Report physical `left`/`right` properties and values in a style object.
 * Purely descriptive (does not mutate); use toLogicalProperties to rewrite.
 */
export function physicalDirectionIssues(style) {
  if (!style || typeof style !== 'object' || Array.isArray(style)) {
    throw new DesignSystemTokenError('style must be a plain object', 'invalid_style');
  }
  const issues = [];
  for (const [property, value] of Object.entries(style)) {
    if (own(RTL_PROPERTY_MAP, property)) {
      issues.push({ property, code: 'physical_property', replacement: RTL_PROPERTY_MAP[property] });
      continue;
    }
    if (own(PHYSICAL_VALUE_MAP, property) && typeof value === 'string') {
      const lower = value.trim().toLowerCase();
      if (own(PHYSICAL_VALUE_MAP[property], lower)) {
        issues.push({ property, value, code: 'physical_value', replacement: PHYSICAL_VALUE_MAP[property][lower] });
      }
    }
  }
  return issues;
}

/**
 * Rewrite physical left/right style properties and values into flow-relative
 * logical equivalents. Accepts camelCase or kebab-case keys; never mutates the
 * input. Conflicting physical + logical declarations throw instead of guessing.
 */
export function toLogicalProperties(style) {
  if (!style || typeof style !== 'object' || Array.isArray(style)) {
    throw new DesignSystemTokenError('style must be a plain object', 'invalid_style');
  }
  const result = {};
  for (const [property, rawValue] of Object.entries(style)) {
    const logicalProperty = own(RTL_PROPERTY_MAP, property) ? RTL_PROPERTY_MAP[property] : property;
    let value = rawValue;
    if (own(PHYSICAL_VALUE_MAP, property) && typeof rawValue === 'string') {
      const lower = rawValue.trim().toLowerCase();
      if (own(PHYSICAL_VALUE_MAP[property], lower)) value = PHYSICAL_VALUE_MAP[property][lower];
    }
    if (own(result, logicalProperty)) {
      if (result[logicalProperty] !== value) {
        throw new DesignSystemTokenError(
          `Conflicting declarations for ${logicalProperty} (${property} maps onto an existing logical property)`,
          'logical_property_collision',
        );
      }
      continue;
    }
    result[logicalProperty] = value;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Token-only component contract
// ---------------------------------------------------------------------------
const COMPONENT_PROPERTY_PATTERN = /^[a-z][a-zA-Z0-9]*(?:-[a-z0-9]+)*$/;
const COMPONENT_STATE_PATTERN = /^:?[a-zA-Z][a-zA-Z0-9-]*$/;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const looksLikeRawColor = (value) => /^#/.test(value) || /^(?:rgb|rgba|hsl|hsla)\s*\(/i.test(value);

/**
 * Validate a component token contract. Every declaration value must be a token
 * reference (never raw hex/rgb/px/ms), every property must be logical, and every
 * reference must resolve in both themes. Returns `{ ok, errors, checkedProperties }`
 * in a deterministic order instead of throwing.
 */
export function validateComponentContract(contract) {
  const errors = [];
  const addError = (path, code, detail) => errors.push({ path, code, detail });

  if (!isPlainObject(contract)) {
    return { ok: false, format: COMPONENT_CONTRACT_FORMAT, name: null, checkedProperties: 0, errors: [{ path: '', code: 'invalid_contract', detail: 'contract must be a plain object' }] };
  }
  if (typeof contract.name !== 'string' || !contract.name.trim()) addError('name', 'invalid_name', 'contract name must be non-empty text');
  if (!isPlainObject(contract.properties)) addError('properties', 'invalid_properties', 'properties must be a plain object');

  const sections = [];
  if (isPlainObject(contract.properties)) sections.push(['properties', contract.properties]);
  if (contract.states !== undefined) {
    if (!isPlainObject(contract.states)) addError('states', 'invalid_states', 'states must be a plain object');
    else {
      for (const [state, properties] of Object.entries(contract.states)) {
        if (!COMPONENT_STATE_PATTERN.test(state)) addError(`states.${state}`, 'invalid_state', 'state name must be a simple selector label such as focus-visible');
        if (!isPlainObject(properties)) addError(`states.${state}`, 'invalid_properties', 'state properties must be a plain object');
        else sections.push([`states.${state}`, properties]);
      }
    }
  }

  let checkedProperties = 0;
  for (const [section, properties] of sections) {
    for (const [property, rawReference] of Object.entries(properties)) {
      checkedProperties += 1;
      const path = `${section}.${property}`;
      if (!COMPONENT_PROPERTY_PATTERN.test(property)) {
        addError(path, 'invalid_property', 'property name must be a camelCase or kebab-case CSS property');
        continue;
      }
      if (own(RTL_PROPERTY_MAP, property)) {
        addError(path, 'physical_property', `use logical property ${RTL_PROPERTY_MAP[property]} instead of ${property}`);
        continue;
      }
      if (own(PHYSICAL_VALUE_MAP, property) && typeof rawReference === 'string') {
        const lower = rawReference.trim().toLowerCase();
        if (own(PHYSICAL_VALUE_MAP[property], lower)) {
          addError(path, 'physical_value', `use ${PHYSICAL_VALUE_MAP[property][lower]} instead of ${lower}`);
          continue;
        }
      }
      if (typeof rawReference !== 'string' || !rawReference.trim()) {
        addError(path, 'raw_value', 'component values must be token references such as color.text');
        continue;
      }
      const reference = rawReference.trim();
      if (looksLikeRawColor(reference)) {
        addError(path, 'raw_color', 'raw colours are forbidden; reference a palette or status token');
        continue;
      }
      if (!TOKEN_REFERENCE_PATTERN.test(reference)) {
        addError(path, 'raw_value', 'raw CSS values are forbidden; reference a token such as space.3');
        continue;
      }
      for (const theme of DESIGN_SYSTEM_THEMES) {
        try {
          const value = resolveToken(reference, { theme });
          if (value !== null && typeof value === 'object') {
            addError(path, 'composite_token', `token ${reference} is a group; reference one of its scalar fields`);
            break;
          }
        } catch (error) {
          addError(path, 'unknown_token', `token ${reference} does not resolve (${theme}): ${error.message}`);
          break;
        }
      }
    }
  }

  errors.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return {
    ok: errors.length === 0,
    format: COMPONENT_CONTRACT_FORMAT,
    name: typeof contract.name === 'string' ? contract.name : null,
    checkedProperties,
    errors,
  };
}

/** Validate and throw DesignSystemTokenError with `.errors` for an invalid contract. */
export function assertComponentContract(contract) {
  const validation = validateComponentContract(contract);
  if (!validation.ok) {
    const first = validation.errors[0];
    const error = new DesignSystemTokenError(
      `Invalid component token contract at ${first.path}: ${first.code} — ${first.detail}`,
      'invalid_component_contract',
    );
    error.errors = validation.errors;
    throw error;
  }
  return contract;
}

/** Resolve every declaration of a validated contract to token-native values. */
export function resolveComponentContract(contract, { theme = 'light' } = {}) {
  assertComponentContract(contract);
  assertTheme(theme);
  const resolveSection = (properties) => Object.fromEntries(
    Object.entries(properties).map(([property, reference]) => [property, resolveToken(reference.trim(), { theme })]),
  );
  const resolved = {
    format: COMPONENT_CONTRACT_FORMAT,
    name: contract.name,
    theme,
    properties: resolveSection(contract.properties),
  };
  if (contract.states !== undefined) {
    resolved.states = Object.fromEntries(Object.entries(contract.states).map(([state, properties]) => [state, resolveSection(properties)]));
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Composite audit
// ---------------------------------------------------------------------------
/**
 * One deterministic summary of the contract checks: palette contrast, status
 * non-colour cues, touch targets, reduced-motion fallback and RTL map presence.
 */
export function auditDesignSystem() {
  const contrast = auditDesignSystemContrast();
  const statusFailures = [];
  const labels = new Set();
  const icons = new Set();
  for (const key of STATUS_KEYS) {
    const semantics = STATUS_SEMANTICS[key];
    if (!semantics || typeof semantics.label !== 'string' || !semantics.label.trim()) statusFailures.push(`${key}:label`);
    if (!semantics || typeof semantics.icon !== 'string' || !semantics.icon.trim()) statusFailures.push(`${key}:icon`);
    if (semantics) {
      if (labels.has(semantics.label)) statusFailures.push(`${key}:duplicate_label`);
      if (icons.has(semantics.icon)) statusFailures.push(`${key}:duplicate_icon`);
      labels.add(semantics.label);
      icons.add(semantics.icon);
    }
    for (const theme of DESIGN_SYSTEM_THEMES) {
      const colors = STATUS_COLORS[theme][key];
      if (!colors || typeof colors.foreground !== 'string' || typeof colors.background !== 'string' || typeof colors.border !== 'string') {
        statusFailures.push(`${key}:${theme}:colors`);
      }
    }
  }
  const durationKeys = Object.keys(MOTION_DURATIONS);
  const reducedMotionOk = durationKeys.every((key) => REDUCED_MOTION_FALLBACK.duration[key] === 0)
    && REDUCED_MOTION_FALLBACK.transitionProperty === 'none'
    && REDUCED_MOTION_FALLBACK.animationName === 'none'
    && REDUCED_MOTION_FALLBACK.scrollBehavior === 'auto';
  const touchOk = TOUCH_TOKENS.minimum === TOUCH_TARGET_MINIMUM && TOUCH_TOKENS.advisory === TOUCH_TARGET_ADVISORY
    && TOUCH_TARGET_MINIMUM === 24 && TOUCH_TARGET_ADVISORY === 44;
  const rtlTargets = Object.values(RTL_PROPERTY_MAP);
  const rtlOk = rtlTargets.length > 0
    && rtlTargets.every((value) => /start|end/i.test(value) && !/left|right/i.test(value))
    && Object.values(PHYSICAL_VALUE_MAP).every((map) => Object.values(map).every((value) => /start|end/i.test(value)));
  return {
    format: DESIGN_SYSTEM_AUDIT_FORMAT,
    ok: contrast.ok && statusFailures.length === 0 && reducedMotionOk && touchOk && rtlOk,
    themes: [...DESIGN_SYSTEM_THEMES],
    tokens: {
      typographySteps: Object.keys(TYPOGRAPHY_SCALE).length,
      spacingSteps: Object.keys(SPACING_SCALE).length,
      radiusSteps: Object.keys(RADIUS_SCALE).length,
      motionDurations: durationKeys.length,
      statuses: STATUS_KEYS.length,
      contrastPairs: contrast.total,
      rtlMappings: Object.keys(RTL_PROPERTY_MAP).length,
    },
    contrast: { ok: contrast.ok, total: contrast.total, passed: contrast.passed, failed: contrast.failed },
    status: { ok: statusFailures.length === 0, total: STATUS_KEYS.length, allHaveLabelAndIcon: statusFailures.length === 0, failures: statusFailures },
    touch: { ok: touchOk, minimum: TOUCH_TARGET_MINIMUM, advisory: TOUCH_TARGET_ADVISORY },
    motion: { ok: reducedMotionOk, durationKeys: durationKeys.length },
    rtl: { ok: rtlOk, mappings: Object.keys(RTL_PROPERTY_MAP).length },
  };
}
