/**
 * V10 P1-01 / H05 — deterministic DESIGN_TOKENS -> CSS custom-property bridge.
 *
 * Pure build-time generator: reads the frozen `DESIGN_TOKENS` catalogue and
 * returns (a) a complete stylesheet string with light/dark blocks, logical
 * property helpers, a reduced-motion override and status semantics, and
 * (b) a digest-addressed manifest that maps every emitted custom property back
 * to its token reference and value.
 *
 * It deliberately does NOT touch CSS, UI or runtime wiring:
 *   - no filesystem, network, timer, process, environment, clock or randomness;
 *   - only `node:crypto` SHA-256 for deterministic digests;
 *   - every generated value is validated before it enters the stylesheet;
 *   - nothing imports this module yet. Integration is documented in
 *     docs/implementation/workstreams/v10-p101-design-token-css.md.
 *
 * Naming contract (fixed prefix, no collision with the legacy v3 --short vars):
 *   color.bg                   -> --shall-color-bg
 *   color.borderControl        -> --shall-color-border-control
 *   color.surface2             -> --shall-color-surface-2
 *   typography.family.sans     -> --shall-typography-family-sans
 *   typography.body.fontSize   -> --shall-typography-body-font-size
 *   space.4                    -> --shall-space-4
 *   radius.md                  -> --shall-radius-md
 *   elevation.sm               -> --shall-elevation-sm
 *   motion.duration.fast       -> --shall-motion-duration-fast
 *   motion.easing.standard     -> --shall-motion-easing-standard
 *   focus.width                -> --shall-focus-width
 *   touch.minimum              -> --shall-touch-minimum
 *   status.done.foreground     -> --shall-status-done-foreground
 *   status.in_progress.label   -> --shall-status-in-progress-label
 *
 * Usage:
 *   const artifact = generateDesignTokenCss();
 *   writeFileSync('design-tokens.generated.css', artifact.css);
 *   writeFileSync('design-tokens.manifest.json', JSON.stringify(artifact.manifest, null, 2));
 *   verifyDesignTokenCssArtifact(artifact).ok;          // true
 *   cssVarForToken('color.borderControl');               // 'var(--shall-color-border-control)'
 *   renderComponentTokenCss(contract, { selector: '.btn' });
 */

import { createHash } from 'node:crypto';

import {
  DESIGN_SYSTEM_FORMAT,
  DESIGN_SYSTEM_VERSION,
  DESIGN_SYSTEM_THEMES,
  DESIGN_TOKENS,
  REDUCED_MOTION_FALLBACK,
  focusRing,
  normalizeStatusKey,
  resolveMotion,
  tokenCssValue,
  validateComponentContract,
} from './designSystemTokens.js';

export const DESIGN_TOKEN_CSS_FORMAT = 'shall-design-token-css-v1';
export const DESIGN_TOKEN_CSS_MANIFEST_FORMAT = 'shall-design-token-css-manifest-v1';
export const DESIGN_TOKEN_CSS_VERSION = 1;
export const DESIGN_TOKEN_CSS_PREFIX = '--shall-';
export const DESIGN_TOKEN_CSS_GENERATOR = 'packages/shall-product/src/designTokenCss.js';
export const DESIGN_TOKEN_CSS_SELECTORS = Object.freeze({
  light: ':root',
  dark: ':root[data-theme="dark"]',
});
export const DESIGN_TOKEN_CSS_REDUCED_MOTION_MEDIA = '@media (prefers-reduced-motion: reduce)';
export const DESIGN_TOKEN_CSS_HEADER =
  '/* Generated from DESIGN_TOKENS by designTokenCss.js. Do not edit by hand. */';
export const DESIGN_TOKEN_CSS_DIGEST_ALGORITHM = 'sha256';

export class DesignTokenCssError extends Error {
  constructor(message, code = 'design_token_css_error', details = undefined) {
    super(message);
    this.name = 'DesignTokenCssError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const TOKEN_REFERENCE_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9_-]+)+$/;
const CSS_VARIABLE_PATTERN = /^--shall-[a-z0-9]+(?:-[a-z0-9]+)*$/;

const kebabSegment = (value) => String(value)
  .replace(/_/g, '-')
  .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
  .replace(/([a-zA-Z])(\d)/g, '$1-$2')
  .toLowerCase();

const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Deterministic JSON: object keys sorted, array order preserved. */
function canonicalJson(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new DesignTokenCssError('Manifest contains a non-finite number', 'invalid_manifest');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  if (type === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new DesignTokenCssError(`Manifest contains an unsupported ${type} value`, 'invalid_manifest');
}

// ---------------------------------------------------------------------------
// Token reference -> custom property name
// ---------------------------------------------------------------------------

/**
 * Map a canonical design-token reference to its emitted custom property name.
 * Status aliases are normalised (`status.completed.foreground` -> done) and
 * status semantic fields (`label` / `icon` / `tone`) are supported in addition
 * to the resolved foreground / background / border colours.
 *
 * Throws DesignTokenCssError with code `invalid_token_reference` or
 * `unknown_token` for anything else. Raw CSS values are never accepted.
 */
export function cssVariableNameForToken(reference) {
  if (typeof reference !== 'string' || reference.length > 120 || !TOKEN_REFERENCE_PATTERN.test(reference)) {
    throw new DesignTokenCssError(
      `"${String(reference)}" is not a design token reference (for example color.borderControl)`,
      'invalid_token_reference',
    );
  }
  const parts = reference.split('.');
  const name = (suffix) => `${DESIGN_TOKEN_CSS_PREFIX}${suffix}`;

  if (parts[0] === 'color' && parts.length === 2 && own(DESIGN_TOKENS.colors.light, parts[1])) {
    return name(`color-${kebabSegment(parts[1])}`);
  }
  if (parts[0] === 'space' && parts.length === 2 && own(DESIGN_TOKENS.spacing, parts[1])) {
    return name(`space-${kebabSegment(parts[1])}`);
  }
  if (parts[0] === 'radius' && parts.length === 2 && own(DESIGN_TOKENS.radius, parts[1])) {
    return name(`radius-${kebabSegment(parts[1])}`);
  }
  if (parts[0] === 'motion' && parts.length === 3) {
    if (parts[1] === 'duration' && own(DESIGN_TOKENS.motion.duration, parts[2])) {
      return name(`motion-duration-${kebabSegment(parts[2])}`);
    }
    if (parts[1] === 'easing' && own(DESIGN_TOKENS.motion.easing, parts[2])) {
      return name(`motion-easing-${kebabSegment(parts[2])}`);
    }
  }
  if (parts[0] === 'elevation' && parts.length === 2 && own(DESIGN_TOKENS.elevation.light, parts[1])) {
    return name(`elevation-${kebabSegment(parts[1])}`);
  }
  if (parts[0] === 'typography' && parts.length === 3) {
    if (parts[1] === 'family' && own(DESIGN_TOKENS.typography.family, parts[2])) {
      return name(`typography-family-${kebabSegment(parts[2])}`);
    }
    if (own(DESIGN_TOKENS.typography.scale, parts[1]) && own(DESIGN_TOKENS.typography.scale[parts[1]], parts[2])) {
      return name(`typography-${kebabSegment(parts[1])}-${kebabSegment(parts[2])}`);
    }
  }
  if (parts[0] === 'focus' && parts.length === 2 && own(DESIGN_TOKENS.focus, parts[1])) {
    return name(`focus-${kebabSegment(parts[1])}`);
  }
  if (parts[0] === 'touch' && parts.length === 2 && own(DESIGN_TOKENS.touch, parts[1])) {
    return name(`touch-${kebabSegment(parts[1])}`);
  }
  if (parts[0] === 'status' && parts.length === 3) {
    const key = normalizeStatusKey(parts[1]);
    if (key) {
      const field = parts[2];
      const isColorField = own(DESIGN_TOKENS.status.colors.light[key], field);
      const isSemanticField = own(DESIGN_TOKENS.status.semantics[key], field);
      if (isColorField || isSemanticField) {
        return name(`status-${key.replace(/_/g, '-')}-${kebabSegment(field)}`);
      }
    }
  }
  throw new DesignTokenCssError(`Unknown design token "${reference}"`, 'unknown_token');
}

/** `cssVariableNameForToken` wrapped as a CSS `var(--shall-...)` reference. */
export function cssVarForToken(reference) {
  return `var(${cssVariableNameForToken(reference)})`;
}

// ---------------------------------------------------------------------------
// Escaping and validation
// ---------------------------------------------------------------------------

/**
 * Serialise arbitrary text (for example a status label or icon id) as a CSS
 * quoted string. Quotes, backslashes and HTML/CSS-significant punctuation are
 * escaped, so the result is safe inside a stylesheet or a style attribute.
 * Raw control characters, line separators and NUL are rejected instead of
 * silently mangled.
 */
export function escapeCssString(value) {
  if (typeof value !== 'string') {
    throw new DesignTokenCssError('CSS string value must be text', 'invalid_css_string');
  }
  let escaped = '';
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === 0x7f || codePoint < 0x20 || codePoint === 0x2028 || codePoint === 0x2029) {
      throw new DesignTokenCssError('CSS string contains a control or line-separator character', 'invalid_css_string');
    }
    if (character === '"' || character === '\\') {
      escaped += `\\${character}`;
    } else if ('<>&;{}@!`'.includes(character)) {
      escaped += `\\${codePoint.toString(16)} `;
    } else {
      escaped += character;
    }
  }
  return `"${escaped}"`;
}

const failUnsafeCssValue = (label, reason) => {
  throw new DesignTokenCssError(`Unsafe CSS value for ${label}: ${reason}`, 'unsafe_css_value', { label, reason });
};

/**
 * Validate one CSS declaration value (custom properties use the same token
 * stream grammar). Returns the value unchanged when safe; throws
 * DesignTokenCssError(`unsafe_css_value`) otherwise.
 *
 * Rejects: empty/untrimmed text, control characters, raw `< > \`` characters,
 * raw `; { } @ ! &` outside strings, CSS comments, unterminated strings,
 * unbalanced parentheses, and (after CSS-escape decoding) `url(...)`,
 * `expression(...)`, `javascript:`, `behavior:`, `-moz-binding`, `@import`.
 * Quoted strings may contain escaped punctuation; CSS hex escapes are allowed.
 */
export function assertSafeCssValue(value, label = 'CSS value') {
  if (typeof value !== 'string') failUnsafeCssValue(label, 'not_text');
  if (value.length === 0) failUnsafeCssValue(label, 'empty');
  if (value.length > 8192) failUnsafeCssValue(label, 'too_long');
  if (value.trim() !== value) failUnsafeCssValue(label, 'leading_or_trailing_whitespace');
  if (value.includes('/*') || value.includes('*/')) failUnsafeCssValue(label, 'forbidden_comment');

  let quote = null;
  let depth = 0;
  let decoded = '';
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    const code = value.charCodeAt(index);
    if (code === 0x7f || code < 0x20 || code === 0x2028 || code === 0x2029) {
      failUnsafeCssValue(label, 'control_character');
    }
    if (character === '<' || character === '>' || character === '`') {
      failUnsafeCssValue(label, 'forbidden_character');
    }
    if (character === '\\') {
      if (index + 1 >= value.length) failUnsafeCssValue(label, 'dangling_escape');
      let cursor = index + 1;
      let hex = '';
      while (cursor < value.length && hex.length < 6 && /[0-9a-fA-F]/.test(value[cursor])) {
        hex += value[cursor];
        cursor += 1;
      }
      if (hex.length > 0) {
        const codePoint = Number.parseInt(hex, 16);
        if (codePoint === 0 || codePoint > 0x10ffff) failUnsafeCssValue(label, 'invalid_escape');
        if (cursor < value.length && (value[cursor] === ' ' || value[cursor] === '\t')) cursor += 1;
        decoded += String.fromCodePoint(codePoint);
        index = cursor - 1;
      } else {
        decoded += value[cursor];
        index = cursor;
      }
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      decoded += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      decoded += character;
      continue;
    }
    if (character === '(') {
      depth += 1;
      decoded += character;
      continue;
    }
    if (character === ')') {
      depth -= 1;
      if (depth < 0) failUnsafeCssValue(label, 'unbalanced_parentheses');
      decoded += character;
      continue;
    }
    if (';{}@!&'.includes(character)) failUnsafeCssValue(label, 'forbidden_character');
    decoded += character;
  }
  if (quote) failUnsafeCssValue(label, 'unterminated_string');
  if (depth !== 0) failUnsafeCssValue(label, 'unbalanced_parentheses');

  const lower = decoded.toLowerCase();
  if (/url\s*\(/.test(lower)) failUnsafeCssValue(label, 'forbidden_url');
  if (lower.includes('expression(')) failUnsafeCssValue(label, 'forbidden_expression');
  if (lower.includes('javascript:') || lower.includes('behavior:') || lower.includes('-moz-binding')) {
    failUnsafeCssValue(label, 'forbidden_construct');
  }
  if (lower.includes('@import')) failUnsafeCssValue(label, 'forbidden_import');
  for (let index = 0; index < decoded.length; index += 1) {
    const codePoint = decoded.charCodeAt(index);
    if (codePoint < 0x20 || codePoint === 0x7f) failUnsafeCssValue(label, 'decoded_control_character');
  }
  return value;
}

/** Boolean convenience wrapper around `assertSafeCssValue` (never throws). */
export function isSafeCssValue(value) {
  try {
    assertSafeCssValue(value);
    return true;
  } catch (error) {
    if (error instanceof DesignTokenCssError && error.code === 'unsafe_css_value') return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Entry builders
// ---------------------------------------------------------------------------

function validateEntryShape(entry) {
  if (!CSS_VARIABLE_PATTERN.test(entry.name)) {
    throw new DesignTokenCssError(`Generated CSS variable name "${entry.name}" is not allowed`, 'invalid_css_variable');
  }
  if (!['base', 'theme', 'reduced-motion'].includes(entry.block)) {
    throw new DesignTokenCssError(`Generated entry has unknown block "${entry.block}"`, 'invalid_manifest_entry');
  }
  if (entry.block === 'theme' && !DESIGN_SYSTEM_THEMES.includes(entry.theme)) {
    throw new DesignTokenCssError(`Theme entry has unknown theme "${entry.theme}"`, 'invalid_manifest_entry');
  }
  if (entry.block !== 'theme' && entry.theme !== null) {
    throw new DesignTokenCssError('Only theme entries may carry a theme', 'invalid_manifest_entry');
  }
  if (!['token', 'derived', 'reduced-motion'].includes(entry.kind)) {
    throw new DesignTokenCssError(`Generated entry has unknown kind "${entry.kind}"`, 'invalid_manifest_entry');
  }
  if (!Array.isArray(entry.derivedFrom)) {
    throw new DesignTokenCssError('derivedFrom must be an array of token references', 'invalid_manifest_entry');
  }
  return {
    name: entry.name,
    block: entry.block,
    theme: entry.theme,
    kind: entry.kind,
    token: entry.token,
    derivedFrom: entry.derivedFrom,
    value: assertSafeCssValue(entry.value, entry.name),
  };
}

function createSectionBuilder(block, theme) {
  const sections = [];
  const seenNames = new Set();
  let current = null;
  return {
    section(title) {
      if (typeof title !== 'string' || !title.trim() || /[/*\r\n]/.test(title)) {
        throw new DesignTokenCssError('Section titles must be safe single-line text', 'invalid_manifest_entry');
      }
      current = { title, entries: [] };
      sections.push(current);
      return this;
    },
    add(entry) {
      if (!current) throw new DesignTokenCssError('Add a section before adding entries', 'invalid_manifest_entry');
      const shaped = validateEntryShape({ ...entry, block, theme });
      if (seenNames.has(shaped.name)) {
        throw new DesignTokenCssError(`Duplicate CSS variable ${shaped.name} in ${block}${theme ? `:${theme}` : ''}`, 'duplicate_css_variable');
      }
      seenNames.add(shaped.name);
      current.entries.push(shaped);
      return this;
    },
    result() {
      return {
        block,
        theme,
        sections,
        entries: sections.flatMap((section) => section.entries),
      };
    },
  };
}

function directEntry(reference, value, { kind = 'token', theme = null, block = 'base', derivedFrom = [] } = {}) {
  return {
    name: cssVariableNameForToken(reference),
    block,
    theme,
    kind,
    token: reference,
    derivedFrom,
    value,
  };
}

function buildBaseBlock() {
  const builder = createSectionBuilder('base', null);
  const { typography, spacing, radius, motion, focus, touch, status } = DESIGN_TOKENS;

  builder.section('Typography families');
  for (const family of Object.keys(typography.family)) {
    const reference = `typography.family.${family}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }

  builder.section('Typography scale');
  for (const [role, fields] of Object.entries(typography.scale)) {
    for (const field of Object.keys(fields)) {
      const reference = `typography.${role}.${field}`;
      builder.add(directEntry(reference, tokenCssValue(reference)));
    }
  }

  builder.section('Spacing');
  for (const step of Object.keys(spacing)) {
    const reference = `space.${step}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }

  builder.section('Radius');
  for (const key of Object.keys(radius)) {
    const reference = `radius.${key}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }

  builder.section('Motion');
  for (const key of Object.keys(motion.duration)) {
    const reference = `motion.duration.${key}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }
  for (const key of Object.keys(motion.easing)) {
    const reference = `motion.easing.${key}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}motion-scroll-behavior`,
    token: null,
    kind: 'derived',
    derivedFrom: [],
    value: assertSafeCssValue(resolveMotion({ reducedMotion: false }).scrollBehavior, 'motion.scrollBehavior'),
  });

  builder.section('Focus');
  for (const field of Object.keys(focus)) {
    const reference = `focus.${field}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }

  builder.section('Touch');
  for (const field of Object.keys(touch)) {
    const reference = `touch.${field}`;
    builder.add(directEntry(reference, tokenCssValue(reference)));
  }

  builder.section('Status semantics (non-colour cues)');
  for (const [key, semantics] of Object.entries(status.semantics)) {
    for (const field of Object.keys(semantics)) {
      const reference = `status.${key}.${field}`;
      const rawValue = semantics[field];
      const value = field === 'tone'
        ? assertSafeCssValue(rawValue, reference)
        : assertSafeCssValue(escapeCssString(rawValue), reference);
      builder.add(directEntry(reference, value));
    }
  }

  return builder.result();
}

function buildThemeBlock(theme) {
  const builder = createSectionBuilder('theme', theme);
  const { colors, elevation, status } = DESIGN_TOKENS;

  builder.section(`Color palette (${theme})`);
  for (const role of Object.keys(colors.light)) {
    const reference = `color.${role}`;
    builder.add(directEntry(reference, tokenCssValue(reference, { theme }), { theme, block: 'theme' }));
  }

  builder.section(`Elevation (${theme})`);
  for (const key of Object.keys(elevation.light)) {
    const reference = `elevation.${key}`;
    builder.add(directEntry(reference, tokenCssValue(reference, { theme }), { theme, block: 'theme' }));
  }

  builder.section(`Status colours (${theme})`);
  for (const key of Object.keys(status.semantics)) {
    for (const field of ['foreground', 'background', 'border']) {
      const reference = `status.${key}.${field}`;
      builder.add(directEntry(reference, tokenCssValue(reference, { theme }), { theme, block: 'theme' }));
    }
  }

  builder.section(`Focus ring (${theme})`);
  const ring = focusRing(theme);
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}focus-color`,
    token: null,
    kind: 'derived',
    derivedFrom: ['focus.colorRole', 'color.accent'],
    value: assertSafeCssValue(ring.color, `focusRing('${theme}').color`),
  });
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}focus-ring`,
    token: null,
    kind: 'derived',
    derivedFrom: ['focus.width', 'focus.style', 'color.accent'],
    value: assertSafeCssValue(ring.outline, `focusRing('${theme}').outline`),
  });
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}focus-ring-offset`,
    token: null,
    kind: 'derived',
    derivedFrom: ['focus.offset'],
    value: assertSafeCssValue(ring.outlineOffset, `focusRing('${theme}').outlineOffset`),
  });

  return builder.result();
}

function buildReducedMotionBlock() {
  const builder = createSectionBuilder('reduced-motion', null);
  const fallback = REDUCED_MOTION_FALLBACK;

  builder.section('Reduced motion overrides');
  for (const key of Object.keys(DESIGN_TOKENS.motion.duration)) {
    const reference = `motion.duration.${key}`;
    const duration = fallback.duration[key];
    if (!Number.isFinite(duration) || duration < 0) {
      throw new DesignTokenCssError(`Reduced-motion duration for ${reference} must be a finite non-negative number`, 'invalid_reduced_motion');
    }
    builder.add(directEntry(reference, `${duration}ms`, { kind: 'reduced-motion', block: 'reduced-motion' }));
  }
  for (const key of Object.keys(DESIGN_TOKENS.motion.easing)) {
    const reference = `motion.easing.${key}`;
    builder.add(directEntry(reference, assertSafeCssValue(fallback.easing[key], `reducedMotion.easing.${key}`), {
      kind: 'reduced-motion', block: 'reduced-motion',
    }));
  }
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}motion-transition-property`,
    token: null,
    kind: 'reduced-motion',
    derivedFrom: [],
    value: assertSafeCssValue(fallback.transitionProperty, 'reducedMotion.transitionProperty'),
  });
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}motion-animation-name`,
    token: null,
    kind: 'reduced-motion',
    derivedFrom: [],
    value: assertSafeCssValue(fallback.animationName, 'reducedMotion.animationName'),
  });
  builder.add({
    name: `${DESIGN_TOKEN_CSS_PREFIX}motion-scroll-behavior`,
    token: null,
    kind: 'reduced-motion',
    derivedFrom: [],
    value: assertSafeCssValue(fallback.scrollBehavior, 'reducedMotion.scrollBehavior'),
  });

  return builder.result();
}

function buildParts() {
  return {
    base: buildBaseBlock(),
    light: buildThemeBlock('light'),
    dark: buildThemeBlock('dark'),
    reducedMotion: buildReducedMotionBlock(),
  };
}

// ---------------------------------------------------------------------------
// Stylesheet rendering
// ---------------------------------------------------------------------------

function renderSectionContents(sections, indentLevel) {
  const padding = '  '.repeat(indentLevel);
  return sections
    .map((section) => [
      `${padding}/* ${section.title} */`,
      ...section.entries.map((entry) => `${padding}${entry.name}: ${entry.value};`),
    ].join('\n'))
    .join('\n\n');
}

function renderStylesheet(parts) {
  const rootSections = [...parts.base.sections, ...parts.light.sections];
  return [
    DESIGN_TOKEN_CSS_HEADER,
    '',
    ':root {',
    renderSectionContents(rootSections, 1),
    '}',
    '',
    `${DESIGN_TOKEN_CSS_SELECTORS.dark} {`,
    renderSectionContents(parts.dark.sections, 1),
    '}',
    '',
    `${DESIGN_TOKEN_CSS_REDUCED_MOTION_MEDIA} {`,
    '  :root {',
    renderSectionContents(parts.reducedMotion.sections, 2),
    '  }',
    '}',
    '',
  ].join('\n');
}

function countLeaves(value) {
  if (value !== null && typeof value === 'object') {
    return Object.values(value).reduce((total, child) => total + countLeaves(child), 0);
  }
  return 1;
}

function buildManifest(parts, css) {
  const entries = [
    ...parts.base.entries,
    ...parts.light.entries,
    ...parts.dark.entries,
    ...parts.reducedMotion.entries,
  ];
  const cssSha256 = sha256Hex(css);
  const manifest = {
    format: DESIGN_TOKEN_CSS_MANIFEST_FORMAT,
    version: DESIGN_TOKEN_CSS_VERSION,
    generator: DESIGN_TOKEN_CSS_GENERATOR,
    prefix: DESIGN_TOKEN_CSS_PREFIX,
    source: {
      format: DESIGN_SYSTEM_FORMAT,
      version: DESIGN_SYSTEM_VERSION,
    },
    digestAlgorithm: DESIGN_TOKEN_CSS_DIGEST_ALGORITHM,
    cssSha256,
    themes: [...DESIGN_SYSTEM_THEMES],
    themeSelectors: { ...DESIGN_TOKEN_CSS_SELECTORS },
    reducedMotionMedia: DESIGN_TOKEN_CSS_REDUCED_MOTION_MEDIA,
    counts: {
      tokenLeaves: countLeaves(DESIGN_TOKENS),
      entries: entries.length,
      variables: new Set(entries.map((entry) => entry.name)).size,
      baseEntries: parts.base.entries.length,
      themeEntries: parts.light.entries.length + parts.dark.entries.length,
      reducedMotionEntries: parts.reducedMotion.entries.length,
      tokenEntries: entries.filter((entry) => entry.kind === 'token').length,
      derivedEntries: entries.filter((entry) => entry.kind === 'derived').length,
      statuses: Object.keys(DESIGN_TOKENS.status.semantics).length,
    },
    entries,
  };
  manifest.digest = digestDesignTokenCssManifest(manifest);
  return manifest;
}

// ---------------------------------------------------------------------------
// Public generator API
// ---------------------------------------------------------------------------

/** Render only the deterministic CSS stylesheet string. Takes no inputs. */
export function renderDesignTokenCss() {
  return renderStylesheet(buildParts());
}

/** Build the manifest (token -> variable mapping, values, counts, digests). */
export function buildDesignTokenCssManifest() {
  const parts = buildParts();
  return buildManifest(parts, renderStylesheet(parts));
}

/**
 * Generate the complete artifact:
 * `{ format, version, css, cssSha256, manifest, digest, digestAlgorithm }`.
 * Fresh, plain objects every call; deterministic for the same frozen tokens.
 */
export function generateDesignTokenCss() {
  const parts = buildParts();
  const css = renderStylesheet(parts);
  const manifest = buildManifest(parts, css);
  return {
    format: DESIGN_TOKEN_CSS_FORMAT,
    version: DESIGN_TOKEN_CSS_VERSION,
    css,
    cssSha256: manifest.cssSha256,
    manifest,
    digest: manifest.digest,
    digestAlgorithm: DESIGN_TOKEN_CSS_DIGEST_ALGORITHM,
  };
}

/** SHA-256 over the canonical manifest (the `digest` field itself is excluded). */
export function digestDesignTokenCssManifest(manifest) {
  if (!isPlainObject(manifest)) {
    throw new DesignTokenCssError('manifest must be a plain object', 'invalid_manifest');
  }
  const { digest: _digest, ...unsigned } = manifest;
  return sha256Hex(canonicalJson(unsigned));
}

/**
 * Verify an artifact against its own digests AND against a fresh generation
 * from the frozen DESIGN_TOKENS. Returns `{ ok, format, issues }` where issues
 * are `{ code, detail }` objects; never throws for malformed input.
 *
 * Codes include: invalid_artifact, invalid_format, invalid_version,
 * invalid_css, invalid_manifest, invalid_manifest_format, invalid_manifest_version,
 * manifest_digest_missing, manifest_digest_mismatch, css_digest_mismatch,
 * artifact_css_digest_missing, artifact_css_digest_mismatch, artifact_digest_mismatch,
 * manifest_source_mismatch, css_source_mismatch.
 */
export function verifyDesignTokenCssArtifact(artifact) {
  const issues = [];
  const fail = (code, detail) => issues.push({ code, detail });
  if (!isPlainObject(artifact)) {
    return { ok: false, format: DESIGN_TOKEN_CSS_FORMAT, issues: [{ code: 'invalid_artifact', detail: 'artifact must be a plain object' }] };
  }
  if (artifact.format !== DESIGN_TOKEN_CSS_FORMAT) {
    fail('invalid_format', `artifact.format must be ${DESIGN_TOKEN_CSS_FORMAT}`);
  }
  if (artifact.version !== DESIGN_TOKEN_CSS_VERSION) {
    fail('invalid_version', `artifact.version must be ${DESIGN_TOKEN_CSS_VERSION}`);
  }
  const cssIsString = typeof artifact.css === 'string';
  if (!cssIsString) fail('invalid_css', 'artifact.css must be a string');
  const manifest = isPlainObject(artifact.manifest) ? artifact.manifest : null;
  if (!manifest) {
    fail('invalid_manifest', 'artifact.manifest must be a plain object');
  } else {
    if (manifest.format !== DESIGN_TOKEN_CSS_MANIFEST_FORMAT) {
      fail('invalid_manifest_format', `manifest.format must be ${DESIGN_TOKEN_CSS_MANIFEST_FORMAT}`);
    }
    if (manifest.version !== DESIGN_TOKEN_CSS_VERSION) {
      fail('invalid_manifest_version', `manifest.version must be ${DESIGN_TOKEN_CSS_VERSION}`);
    }
    if (typeof manifest.digest !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.digest)) {
      fail('manifest_digest_missing', 'manifest.digest must be a 64-character lowercase SHA-256 hex digest');
    } else {
      try {
        const actual = digestDesignTokenCssManifest(manifest);
        if (actual !== manifest.digest) {
          fail('manifest_digest_mismatch', 'manifest.digest does not match the canonical manifest content');
        }
      } catch (error) {
        fail('manifest_digest_unreadable', error.message);
      }
    }
    if (cssIsString) {
      const actualCssSha = sha256Hex(artifact.css);
      if (typeof manifest.cssSha256 !== 'string' || actualCssSha !== manifest.cssSha256) {
        fail('css_digest_mismatch', 'manifest.cssSha256 does not match the supplied CSS string');
      }
    }
    if (typeof artifact.cssSha256 !== 'string') {
      fail('artifact_css_digest_missing', 'artifact.cssSha256 must be a string');
    } else if (artifact.cssSha256 !== manifest.cssSha256) {
      fail('artifact_css_digest_mismatch', 'artifact.cssSha256 does not match manifest.cssSha256');
    }
    if (artifact.digest !== manifest.digest) {
      fail('artifact_digest_mismatch', 'artifact.digest does not match manifest.digest');
    }
  }

  let expected = null;
  try {
    expected = generateDesignTokenCss();
  } catch (error) {
    fail('generator_failed', error.message);
  }
  if (expected) {
    if (cssIsString && artifact.css !== expected.css) {
      fail('css_source_mismatch', 'CSS differs from a fresh generation from the frozen DESIGN_TOKENS');
    }
    if (manifest) {
      try {
        if (canonicalJson(manifest) !== canonicalJson(expected.manifest)) {
          fail('manifest_source_mismatch', 'manifest differs from a fresh generation from the frozen DESIGN_TOKENS');
        }
      } catch (error) {
        fail('manifest_unreadable', error.message);
      }
    }
  }
  return { ok: issues.length === 0, format: DESIGN_TOKEN_CSS_FORMAT, issues };
}

/** Throwing variant of `verifyDesignTokenCssArtifact`; returns the artifact. */
export function assertDesignTokenCssArtifact(artifact) {
  const verification = verifyDesignTokenCssArtifact(artifact);
  if (!verification.ok) {
    const codes = verification.issues.map((issue) => issue.code).join(', ');
    const error = new DesignTokenCssError(
      `Design-token CSS artifact failed integrity verification (${codes})`,
      'artifact_integrity_failed',
    );
    error.issues = verification.issues;
    throw error;
  }
  return artifact;
}

// ---------------------------------------------------------------------------
// Optional token-only component contract helper
// ---------------------------------------------------------------------------

const CSS_IDENTIFIER = '[-_a-zA-Z][-_a-zA-Z0-9]*';
const COMPOUND_SELECTOR = new RegExp(
  `^(?:[a-z][a-z0-9-]*)?(?:[.#]${CSS_IDENTIFIER}|::?${CSS_IDENTIFIER})*$`,
);

function normaliseSelectorList(selector) {
  if (typeof selector !== 'string' || !selector.trim() || selector.length > 512) {
    throw new DesignTokenCssError('selector must be a non-empty CSS selector string', 'unsafe_selector');
  }
  const pieces = selector.split(',').map((piece) => piece.trim());
  for (const piece of pieces) {
    if (!piece || !COMPOUND_SELECTOR.test(piece) || piece === '::' || piece === ':') {
      throw new DesignTokenCssError(
        `Unsafe or unsupported selector "${piece}". Only compound tag/class/id/pseudo selectors are allowed (no combinators or attributes).`,
        'unsafe_selector',
      );
    }
  }
  return pieces;
}

const defaultComponentSelector = (name) => {
  const slug = String(name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) throw new DesignTokenCssError('contract name cannot produce a CSS class', 'unsafe_selector');
  return `.shall-${slug}`;
};

const cssPropertyName = (property) => property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

function renderDeclarations(properties) {
  return Object.entries(properties).map(([property, reference]) => {
    const variable = cssVarForToken(reference.trim());
    const name = cssPropertyName(property);
    if (!/^(?:--shall-)?[a-z][a-z0-9-]*$/.test(name)) {
      throw new DesignTokenCssError(`Property "${property}" cannot be serialised safely`, 'invalid_component_contract');
    }
    return `  ${name}: ${variable};`;
  });
}

/**
 * Optional helper: render a validated token-only component contract as CSS.
 * Values become `var(--shall-...)` references, never raw hex/px/ms; physical
 * left/right properties and values are rejected by `validateComponentContract`.
 *
 * `options.selector` may be a comma-separated compound selector list
 * (`tag`, `.class`, `#id`, `:pseudo`; no combinators or attributes) and
 * defaults to `.shall-<contract-name-slug>`. State keys become pseudo classes
 * (`focus-visible` or `:focus-visible` -> `:focus-visible`).
 *
 * Throws DesignTokenCssError({ code: 'invalid_component_contract' }) with
 * `.errors` for an invalid contract, or `unsafe_selector` for a bad selector.
 */
export function renderComponentTokenCss(contract, { selector } = {}) {
  const validation = validateComponentContract(contract);
  if (!validation.ok) {
    const first = validation.errors[0];
    const error = new DesignTokenCssError(
      `Invalid component token contract at ${first.path}: ${first.code} - ${first.detail}`,
      'invalid_component_contract',
      { errors: validation.errors },
    );
    error.errors = validation.errors;
    throw error;
  }
  const selectors = selector === undefined
    ? [defaultComponentSelector(contract.name)]
    : normaliseSelectorList(selector);

  const lines = [`${selectors.join(', ')} {`, ...renderDeclarations(contract.properties), '}'];
  for (const [state, properties] of Object.entries(contract.states ?? {})) {
    const pseudo = state.startsWith(':') ? state : `:${state}`;
    if (!/^::?[-_a-zA-Z][-_a-zA-Z0-9]*$/.test(pseudo)) {
      throw new DesignTokenCssError(`State "${state}" cannot be serialised as a pseudo class`, 'invalid_component_contract');
    }
    lines.push(`${selectors.map((item) => `${item}${pseudo}`).join(', ')} {`, ...renderDeclarations(properties), '}');
  }
  return `${lines.join('\n')}\n`;
}

/** Alias kept short for callers that already import the token contract helpers. */
export const renderComponentCss = renderComponentTokenCss;
