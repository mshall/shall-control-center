import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  DESIGN_SYSTEM_FORMAT,
  DESIGN_SYSTEM_VERSION,
  DESIGN_SYSTEM_THEMES,
  TYPOGRAPHY_FAMILIES,
  TYPOGRAPHY_SCALE,
  SPACING_SCALE,
  RADIUS_SCALE,
  MOTION_DURATIONS,
  MOTION_EASINGS,
  FOCUS_TOKENS,
  TOUCH_TOKENS,
  COLOR_PALETTES,
  ELEVATION_TOKENS,
  STATUS_KEYS,
  STATUS_SEMANTICS,
  STATUS_COLORS,
  CONTRAST_PAIRS,
  DESIGN_TOKENS,
  evaluateWcagContrast,
  auditDesignSystemContrast,
  auditDesignSystem,
  resolveToken,
  tokenCssValue,
  focusRing,
  REDUCED_MOTION_FALLBACK,
  RTL_PROPERTY_MAP,
  validateComponentContract,
} from '../src/designSystemTokens.js';

import {
  DESIGN_TOKEN_CSS_FORMAT,
  DESIGN_TOKEN_CSS_MANIFEST_FORMAT,
  DESIGN_TOKEN_CSS_VERSION,
  DESIGN_TOKEN_CSS_PREFIX,
  DESIGN_TOKEN_CSS_SELECTORS,
  DESIGN_TOKEN_CSS_REDUCED_MOTION_MEDIA,
  DESIGN_TOKEN_CSS_HEADER,
  DesignTokenCssError,
  cssVariableNameForToken,
  cssVarForToken,
  escapeCssString,
  assertSafeCssValue,
  isSafeCssValue,
  generateDesignTokenCss,
  renderDesignTokenCss,
  buildDesignTokenCssManifest,
  digestDesignTokenCssManifest,
  verifyDesignTokenCssArtifact,
  assertDesignTokenCssArtifact,
  renderComponentTokenCss,
  renderComponentCss,
} from '../src/designTokenCss.js';

const HEX64 = /^[0-9a-f]{64}$/;
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const VALID_CONTRACT = Object.freeze({
  name: 'button.primary',
  properties: {
    color: 'color.accentInk',
    backgroundColor: 'color.accent',
    borderRadius: 'radius.md',
    paddingInline: 'space.3',
    paddingBlock: 'space.2',
    minHeight: 'touch.minimum',
    boxShadow: 'elevation.sm',
    transitionDuration: 'motion.duration.fast',
    fontFamily: 'typography.family.sans',
  },
  states: {
    'focus-visible': {
      outlineWidth: 'focus.width',
      outlineOffset: 'focus.offset',
      outlineStyle: 'focus.style',
      outlineColor: 'color.accent',
    },
    hover: { backgroundColor: 'color.accentHover' },
  },
});

/** All custom-property declarations in stylesheet order. */
function parseDeclarations(css) {
  return [...css.matchAll(/^[ \t]+(--shall-[a-z0-9-]+): ([^\n]*);$/gm)].map((match) => ({
    name: match[1],
    value: match[2],
  }));
}

/** Extract one balanced CSS block starting at the first `opener` occurrence. */
function cssBlock(css, opener) {
  const start = css.indexOf(opener);
  assert.notEqual(start, -1, `missing block opener: ${opener}`);
  const open = css.indexOf('{', start);
  assert.notEqual(open, -1, `missing opening brace: ${opener}`);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    else if (css[index] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, index + 1);
    }
  }
  throw new Error(`unbalanced block: ${opener}`);
}

function declarationLines(componentCss) {
  return [...componentCss.matchAll(/^ +([a-z][a-z0-9-]*): ([^;]+);$/gm)].map((match) => ({
    property: match[1],
    value: match[2],
  }));
}

function countLeaves(value) {
  if (value !== null && typeof value === 'object') {
    return Object.values(value).reduce((total, child) => total + countLeaves(child), 0);
  }
  return 1;
}

test('generator is deterministic, self-consistent, fresh and namespaced', () => {
  const first = generateDesignTokenCss();
  const second = generateDesignTokenCss();

  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  assert.notEqual(first.manifest, second.manifest);
  assert.notEqual(first.css, undefined);
  assert.equal(first.format, DESIGN_TOKEN_CSS_FORMAT);
  assert.equal(first.format, 'shall-design-token-css-v1');
  assert.equal(first.version, DESIGN_TOKEN_CSS_VERSION);
  assert.equal(first.version, 1);
  assert.equal(first.digestAlgorithm, 'sha256');
  assert.equal(first.css, renderDesignTokenCss());
  assert.deepEqual(first.manifest, buildDesignTokenCssManifest());
  assert.equal(first.manifest.format, DESIGN_TOKEN_CSS_MANIFEST_FORMAT);
  assert.equal(first.manifest.version, DESIGN_TOKEN_CSS_VERSION);
  assert.equal(first.manifest.source.format, DESIGN_SYSTEM_FORMAT);
  assert.equal(first.manifest.source.version, DESIGN_SYSTEM_VERSION);
  assert.deepEqual(first.manifest.themes, [...DESIGN_SYSTEM_THEMES]);
  assert.deepEqual(first.manifest.themeSelectors, { ...DESIGN_TOKEN_CSS_SELECTORS });
  assert.equal(first.manifest.reducedMotionMedia, DESIGN_TOKEN_CSS_REDUCED_MOTION_MEDIA);

  // Digest invariants.
  assert.match(first.digest, HEX64);
  assert.match(first.manifest.digest, HEX64);
  assert.match(first.cssSha256, HEX64);
  assert.equal(first.cssSha256, sha256(first.css));
  assert.equal(first.manifest.cssSha256, first.cssSha256);
  assert.equal(first.digest, first.manifest.digest);
  assert.equal(first.digest, digestDesignTokenCssManifest(first.manifest));
  assert.equal(first.css.startsWith(`${DESIGN_TOKEN_CSS_HEADER}\n`), true);
  assert.equal(first.css.endsWith('\n'), true);
  assert.equal(first.css.includes('\r'), false);
  assert.equal(first.css.includes('\t'), false);
  assert.equal(first.css.trimEnd(), first.css.slice(0, -1));

  // Mutating one returned artifact must never leak into a later generation.
  const mutated = generateDesignTokenCss();
  mutated.css = 'tampered';
  mutated.manifest.entries[0].value = 'tampered';
  mutated.manifest.counts.entries = 0;
  const third = generateDesignTokenCss();
  assert.deepEqual(third, first);

  // Counts describe exactly what was emitted.
  const { counts, entries } = first.manifest;
  assert.equal(counts.tokenLeaves, 186);
  assert.equal(countLeaves(DESIGN_TOKENS), counts.tokenLeaves);
  assert.equal(counts.tokenEntries, 186);
  assert.equal(entries.filter((entry) => entry.kind === 'token').length, counts.tokenEntries);
  assert.equal(counts.derivedEntries, 7);
  assert.equal(entries.filter((entry) => entry.kind === 'derived').length, counts.derivedEntries);
  assert.equal(counts.reducedMotionEntries, 11);
  assert.equal(entries.filter((entry) => entry.block === 'reduced-motion').length, counts.reducedMotionEntries);
  assert.equal(counts.baseEntries, 91);
  assert.equal(counts.themeEntries, 102);
  assert.equal(counts.entries, 204);
  assert.equal(entries.length, counts.entries);
  assert.equal(counts.variables, 144);
  assert.equal(new Set(entries.map((entry) => entry.name)).size, counts.variables);
  assert.equal(counts.statuses, 9);
  assert.equal(counts.statuses, STATUS_KEYS.length);

  // Every custom property is in the fixed --shall- namespace, with no legacy short vars.
  const declarations = parseDeclarations(first.css);
  assert.equal(declarations.length, entries.length);
  assert.deepEqual(declarations, entries.map(({ name, value }) => ({ name, value })));
  for (const declaration of declarations) {
    assert.equal(declaration.name.startsWith(DESIGN_TOKEN_CSS_PREFIX), true, declaration.name);
    assert.equal(CSS_VALID_NAME.test(declaration.name), true, declaration.name);
  }
  for (const match of first.css.matchAll(/^[ \t]*(--[a-zA-Z0-9-]+):/gm)) {
    assert.equal(match[1].startsWith(DESIGN_TOKEN_CSS_PREFIX), true, match[1]);
  }
  assert.equal(first.css.includes('--bg:'), false);
  assert.equal(first.css.includes('--accent:'), false);
});

const CSS_VALID_NAME = /^--shall-[a-z0-9]+(?:-[a-z0-9]+)*$/;

test('every frozen DESIGN_TOKENS leaf is represented with its exact value', () => {
  const artifact = generateDesignTokenCss();
  const { entries } = artifact.manifest;
  const index = new Map();
  for (const entry of entries) {
    const key = `${entry.block}|${entry.theme ?? ''}|${entry.name}`;
    assert.equal(index.has(key), false, `duplicate manifest key ${key}`);
    index.set(key, entry);
  }
  const find = (token, { theme = null, block = theme ? 'theme' : 'base' } = {}) => {
    const name = cssVariableNameForToken(token);
    return index.get(`${block}|${theme ?? ''}|${name}`);
  };
  const expectToken = (token, value, { theme = null } = {}) => {
    const entry = find(token, { theme });
    assert.ok(entry, `missing token ${token}${theme ? ` (${theme})` : ''}`);
    assert.equal(entry.name, cssVariableNameForToken(token));
    assert.equal(entry.kind, 'token');
    assert.equal(entry.token, token);
    assert.equal(entry.value, value, `${token}${theme ? ` (${theme})` : ''}`);
    assert.deepEqual(entry.derivedFrom, []);
    return entry;
  };

  // Typography: 2 families + 7 roles × 4 fields.
  for (const [family, value] of Object.entries(TYPOGRAPHY_FAMILIES)) {
    expectToken(`typography.family.${family}`, value);
    assert.equal(value, tokenCssValue(`typography.family.${family}`));
  }
  for (const [role, fields] of Object.entries(TYPOGRAPHY_SCALE)) {
    expectToken(`typography.${role}.fontSize`, `${fields.fontSize}px`);
    expectToken(`typography.${role}.lineHeight`, `${fields.lineHeight}px`);
    expectToken(`typography.${role}.fontWeight`, String(fields.fontWeight));
    expectToken(`typography.${role}.letterSpacing`, fields.letterSpacing);
    for (const field of Object.keys(fields)) {
      assert.equal(tokenCssValue(`typography.${role}.${field}`), find(`typography.${role}.${field}`).value);
    }
  }

  // Spacing, radius, motion.
  for (const [step, value] of Object.entries(SPACING_SCALE)) expectToken(`space.${step}`, `${value}px`);
  for (const [key, value] of Object.entries(RADIUS_SCALE)) expectToken(`radius.${key}`, `${value}px`);
  for (const [key, value] of Object.entries(MOTION_DURATIONS)) expectToken(`motion.duration.${key}`, `${value}ms`);
  for (const [key, value] of Object.entries(MOTION_EASINGS)) expectToken(`motion.easing.${key}`, value);

  // Focus and touch.
  assert.equal(FOCUS_TOKENS.width, 2);
  assert.equal(FOCUS_TOKENS.offset, 2);
  assert.equal(FOCUS_TOKENS.style, 'solid');
  assert.equal(FOCUS_TOKENS.minimumContrast, 3);
  assert.equal(FOCUS_TOKENS.colorRole, 'accent');
  for (const field of Object.keys(FOCUS_TOKENS)) {
    expectToken(`focus.${field}`, tokenCssValue(`focus.${field}`));
  }
  assert.equal(TOUCH_TOKENS.minimum, 24);
  assert.equal(TOUCH_TOKENS.advisory, 44);
  expectToken('touch.minimum', '24px');
  expectToken('touch.advisory', '44px');

  // Status semantics (theme-neutral).
  for (const key of STATUS_KEYS) {
    const semantics = STATUS_SEMANTICS[key];
    expectToken(`status.${key}.label`, escapeCssString(semantics.label));
    expectToken(`status.${key}.icon`, escapeCssString(semantics.icon));
    expectToken(`status.${key}.tone`, semantics.tone);
  }

  // Theme-dependent color, elevation and status colors: all 48 leaves × 2 themes.
  for (const theme of DESIGN_SYSTEM_THEMES) {
    for (const [role, value] of Object.entries(COLOR_PALETTES[theme])) {
      const entry = expectToken(`color.${role}`, value, { theme });
      assert.equal(entry.block, 'theme');
      assert.equal(entry.theme, theme);
    }
    for (const [key, value] of Object.entries(ELEVATION_TOKENS[theme])) {
      expectToken(`elevation.${key}`, value, { theme });
    }
    for (const key of STATUS_KEYS) {
      for (const field of ['foreground', 'background', 'border']) {
        expectToken(`status.${key}.${field}`, STATUS_COLORS[theme][key][field], { theme });
      }
    }
  }

  // The counts agree with independent walks: 186 direct leaf entries and 7 derived aliases.
  const direct = entries.filter((entry) => entry.kind === 'token');
  assert.equal(direct.length, countLeaves(DESIGN_TOKENS));
  assert.equal(new Set(direct.map((entry) => `${entry.theme ?? ''}|${entry.token}`)).size, direct.length);
  const derived = entries.filter((entry) => entry.kind === 'derived');
  assert.deepEqual(derived.map((entry) => entry.name).sort(), [
    '--shall-focus-color',
    '--shall-focus-color',
    '--shall-focus-ring',
    '--shall-focus-ring',
    '--shall-focus-ring-offset',
    '--shall-focus-ring-offset',
    '--shall-motion-scroll-behavior',
  ]);

  // Every manifest entry is safe and present verbatim in the stylesheet.
  for (const entry of entries) {
    assert.equal(isSafeCssValue(entry.value), true, `${entry.name} has an unsafe value`);
    assert.equal(artifact.css.includes(`${entry.name}: ${entry.value};`), true, entry.name);
  }
});

test('light/dark blocks, borderControl, focus ring and color scheme selectors are emitted', () => {
  const { css } = generateDesignTokenCss();
  const root = cssBlock(css, ':root {');
  const dark = cssBlock(css, ':root[data-theme="dark"] {');
  const reduced = cssBlock(css, '@media (prefers-reduced-motion: reduce) {');
  assert.ok(css.indexOf(':root {') < css.indexOf(':root[data-theme="dark"] {'));
  assert.ok(css.indexOf(':root[data-theme="dark"] {') < css.indexOf(reduced));

  for (const theme of DESIGN_SYSTEM_THEMES) {
    const block = theme === 'light' ? root : dark;
    for (const [role, value] of Object.entries(COLOR_PALETTES[theme])) {
      assert.equal(block.includes(`${cssVariableNameForToken(`color.${role}`)}: ${value};`), true, `${theme}.${role}`);
    }
    for (const [key, value] of Object.entries(ELEVATION_TOKENS[theme])) {
      assert.equal(block.includes(`${cssVariableNameForToken(`elevation.${key}`)}: ${value};`), true, `${theme}.elevation.${key}`);
    }
    for (const key of STATUS_KEYS) {
      for (const field of ['foreground', 'background', 'border']) {
        assert.equal(block.includes(`${cssVariableNameForToken(`status.${key}.${field}`)}: ${STATUS_COLORS[theme][key][field]};`), true);
      }
    }
    const ring = focusRing(theme);
    assert.equal(block.includes(`--shall-focus-color: ${ring.color};`), true);
    assert.equal(block.includes(`--shall-focus-ring: ${ring.outline};`), true);
    assert.equal(block.includes(`--shall-focus-ring-offset: ${ring.outlineOffset};`), true);
    assert.equal(ring.outline, `${FOCUS_TOKENS.width}px ${FOCUS_TOKENS.style} ${ring.color}`);
  }

  // borderControl (the W387-F1 missing role) is emitted in both themes, not just the palette map.
  assert.equal(COLOR_PALETTES.light.borderControl, '#877763');
  assert.equal(COLOR_PALETTES.dark.borderControl, '#948a7d');
  assert.equal(root.includes('--shall-color-border-control: #877763;'), true);
  assert.equal(dark.includes('--shall-color-border-control: #948a7d;'), true);
  for (const role of Object.keys(COLOR_PALETTES.light)) {
    assert.deepEqual(Object.keys(COLOR_PALETTES.dark), Object.keys(COLOR_PALETTES.light));
    assert.equal(css.includes(cssVariableNameForToken(`color.${role}`)), true);
  }

  // Light values live in :root, not in the dark block, and vice versa.
  assert.equal(root.includes('--shall-color-bg: #f5f1e9;'), true);
  assert.equal(root.includes('--shall-color-bg: #171512;'), false);
  assert.equal(dark.includes('--shall-color-bg: #171512;'), true);
  assert.equal(dark.includes('--shall-color-bg: #f5f1e9;'), false);
  assert.equal(root.includes(':root[data-theme="dark"]'), false);
  assert.equal(dark.includes(':root {'), false);

  // There is exactly one stylesheet: theme blocks + one reduced-motion block, no stray CSS policy.
  assert.equal((css.match(/@media /g) ?? []).length, 1);
  assert.equal(css.includes('!important'), false);
  assert.equal(css.includes('color-scheme:'), false);
});

test('all nine statuses carry label, icon, tone, foreground, background and border in both themes', () => {
  const artifact = generateDesignTokenCss();
  const { css, manifest } = artifact;
  assert.equal(STATUS_KEYS.length, 9);
  assert.deepEqual(Object.keys(STATUS_SEMANTICS), [...STATUS_KEYS]);
  assert.equal(new Set(STATUS_KEYS.map((key) => STATUS_SEMANTICS[key].label)).size, 9);
  assert.equal(new Set(STATUS_KEYS.map((key) => STATUS_SEMANTICS[key].icon)).size, 9);

  const byToken = new Map(manifest.entries.map((entry) => [`${entry.theme ?? 'base'}|${entry.token}`, entry]));
  for (const key of STATUS_KEYS) {
    const cssKey = key.replace(/_/g, '-');
    const semantics = STATUS_SEMANTICS[key];
    for (const field of ['label', 'icon', 'tone']) {
      const entry = byToken.get(`base|status.${key}.${field}`);
      assert.ok(entry, `missing status.${key}.${field}`);
      assert.equal(entry.name, `--shall-status-${cssKey}-${field}`);
      assert.equal(entry.value, field === 'tone' ? semantics[field] : escapeCssString(semantics[field]));
    }
    for (const theme of DESIGN_SYSTEM_THEMES) {
      for (const field of ['foreground', 'background', 'border']) {
        const expected = STATUS_COLORS[theme][key][field];
        const entry = byToken.get(`${theme}|status.${key}.${field}`);
        assert.ok(entry, `missing ${theme} status.${key}.${field}`);
        assert.equal(entry.name, `--shall-status-${cssKey}-${field}`);
        assert.equal(entry.value, expected);
        assert.equal(entry.block, 'theme');
      }
    }
  }

  // Every status variable is present in both the shared block and the dark block.
  const root = cssBlock(css, ':root {');
  const dark = cssBlock(css, ':root[data-theme="dark"] {');
  for (const key of STATUS_KEYS) {
    const cssKey = key.replace(/_/g, '-');
    assert.equal(root.includes(`--shall-status-${cssKey}-label: ${escapeCssString(STATUS_SEMANTICS[key].label)};`), true);
    assert.equal(root.includes(`--shall-status-${cssKey}-icon: ${escapeCssString(STATUS_SEMANTICS[key].icon)};`), true);
    assert.equal(dark.includes(`--shall-status-${cssKey}-foreground: ${STATUS_COLORS.dark[key].foreground};`), true);
    assert.equal(dark.includes(`--shall-status-${cssKey}-background: ${STATUS_COLORS.dark[key].background};`), true);
    assert.equal(dark.includes(`--shall-status-${cssKey}-border: ${STATUS_COLORS.dark[key].border};`), true);
  }
});

test('values are escaped or rejected; generated CSS contains no unsafe value characters', () => {
  assert.equal(escapeCssString('Done'), '"Done"');
  assert.equal(escapeCssString('check'), '"check"');
  assert.equal(escapeCssString('Needs action'), '"Needs action"');
  assert.equal(escapeCssString("it's ok"), '"it\'s ok"');

  const hostile = '</style><script>alert("x")</script> & ; { } @ ! ` \\';
  const escaped = escapeCssString(hostile);
  assert.equal(escaped.startsWith('"'), true);
  assert.equal(escaped.endsWith('"'), true);
  const inner = escaped.slice(1, -1);
  assert.equal(/[<>;{}@!`]/.test(inner), false);
  assert.equal(escaped.includes('</style'), false);
  assert.equal(escaped.includes('<script'), false);
  assert.equal(inner.includes('\\3c '), true);
  assert.equal(inner.includes('\\3e '), true);
  assert.equal(inner.includes('\\22 '), false); // quotes use the short \" escape
  assert.equal(escaped.includes('\\"'), true);
  assert.equal(isSafeCssValue(escaped), true);
  assert.equal(assertSafeCssValue(escaped), escaped);
  assert.throws(() => escapeCssString(null), (error) => error instanceof DesignTokenCssError && error.code === 'invalid_css_string');
  assert.throws(() => escapeCssString('line\nbreak'), (error) => error instanceof DesignTokenCssError && error.code === 'invalid_css_string');
  assert.throws(() => escapeCssString('nul\u0000'), (error) => error instanceof DesignTokenCssError && error.code === 'invalid_css_string');
  assert.equal(escapeCssString('Done ✓'), '"Done ✓"');

  // Safe CSS values actually used by the token families.
  const safeValues = [
    '#fffdf8', '2px', '24px', '0ms', '0.02em', '-0.015em', '600', 'solid', 'none', 'auto', 'linear',
    'cubic-bezier(0.2, 0, 0, 1)', 'rgba(55, 38, 20, 0.06)', '0 1px 2px rgba(55, 38, 20, 0.06)',
    TYPOGRAPHY_FAMILIES.sans, TYPOGRAPHY_FAMILIES.mono, '2px solid #963d1e', '"Done"', 'var(--shall-color-bg)',
  ];
  for (const value of safeValues) {
    assert.equal(isSafeCssValue(value), true, `should accept ${value}`);
    assert.equal(assertSafeCssValue(value), value);
  }

  const unsafeValues = [
    '', ' 12px', '12px ', 'red; color: blue', 'red;background:url(x)', 'red } body { background: red',
    '<script>alert(1)</script>', '"<b>"', '`backtick`', '1px !important', 'a @import b', '/* comment */ 1px',
    '1px /* x */', 'url(https://example.test/x)', 'URL (x)', 'expression(alert(1))', 'javascript:alert(1)',
    'behavior:url(x)', '-moz-binding:url(x)', 'var(--x', 'var(--x))', '"unterminated', 'a & b', 'a\\', '#fff;', 'x\u0000y',
    'one\ntwo',
  ];
  for (const value of unsafeValues) {
    assert.equal(isSafeCssValue(value), false, `should reject ${JSON.stringify(value)}`);
    assert.throws(
      () => assertSafeCssValue(value),
      (error) => error instanceof DesignTokenCssError && error.code === 'unsafe_css_value',
      `expected unsafe_css_value for ${JSON.stringify(value)}`,
    );
  }
  assert.equal(isSafeCssValue(null), false);
  assert.throws(() => assertSafeCssValue(12), (error) => error instanceof DesignTokenCssError && error.code === 'unsafe_css_value');

  // Generator output: every declaration value is safe and no dangerous construct leaks into CSS.
  const { css, manifest } = generateDesignTokenCss();
  for (const entry of manifest.entries) {
    assert.equal(isSafeCssValue(entry.value), true, entry.name);
    assert.equal(/[;{}<>`!]/.test(entry.value), false, `${entry.name} contains a raw structural character`);
  }
  assert.equal(/[<>`!]/.test(css), false);
  assert.equal(css.includes('/*') === true, true); // comments exist, but never inside a declaration value
  assert.equal(css.includes('url('), false);
  assert.equal(css.includes('URL('), false);
  assert.equal(css.includes('expression('), false);
  assert.equal(css.includes('javascript:'), false);
  assert.equal(css.includes('@import'), false);
  assert.equal(css.includes('</'), false);
  const declarations = parseDeclarations(css);
  assert.equal(declarations.every(({ value }) => isSafeCssValue(value)), true);
  assert.equal(declarations.every(({ value }) => !value.includes('/*') && !value.includes('*/')), true);
});

test('known contrast pairs pass unchanged and the frozen token catalogue is not mutated', () => {
  const beforeJson = JSON.stringify(DESIGN_TOKENS);
  const beforeAudit = auditDesignSystemContrast();
  assert.equal(beforeAudit.ok, true);
  assert.equal(beforeAudit.total, 152);
  assert.equal(beforeAudit.passed, 152);
  assert.equal(beforeAudit.failedCount, 0);
  assert.equal(CONTRAST_PAIRS.length, 152);
  assert.equal(auditDesignSystem().ok, true);

  const artifact = generateDesignTokenCss();
  const byThemeToken = new Map();
  for (const entry of artifact.manifest.entries) {
    if (entry.kind === 'token' && entry.theme) {
      byThemeToken.set(`${entry.theme}|${entry.token}`, entry.value);
    }
  }
  for (const pair of CONTRAST_PAIRS) {
    const fg = byThemeToken.get(`${pair.theme}|${pair.foreground}`);
    const bg = byThemeToken.get(`${pair.theme}|${pair.background}`);
    assert.equal(typeof fg, 'string', `missing generated foreground ${pair.theme} ${pair.foreground}`);
    assert.equal(typeof bg, 'string', `missing generated background ${pair.theme} ${pair.background}`);
    assert.equal(fg, resolveToken(pair.foreground, { theme: pair.theme }));
    assert.equal(bg, resolveToken(pair.background, { theme: pair.theme }));
    const evaluation = evaluateWcagContrast(fg, bg, { kind: pair.kind });
    assert.equal(evaluation.ok, true, pair.id);
    assert.equal(evaluation.passes, true, pair.id);
    const original = beforeAudit.results.find((result) => result.id === pair.id);
    assert.ok(original);
    assert.equal(original.passes, true, pair.id);
    assert.equal(evaluation.ratio, original.ratio, pair.id);
    assert.equal(artifact.css.includes(`${fg}`), true);
    assert.equal(artifact.css.includes(`${bg}`), true);
  }
  assert.equal(JSON.stringify(DESIGN_TOKENS), beforeJson);
  assert.equal(Object.isFrozen(DESIGN_TOKENS), true);
  assert.deepEqual(auditDesignSystemContrast(), beforeAudit);
  assert.equal(auditDesignSystem().ok, true);
});

test('reduced motion block overrides every duration/easing and disables motion cleanly', () => {
  const artifact = generateDesignTokenCss();
  const reduced = cssBlock(artifact.css, '@media (prefers-reduced-motion: reduce) {');
  assert.equal(reduced.startsWith('@media (prefers-reduced-motion: reduce) {\n  :root {'), true);
  for (const key of Object.keys(MOTION_DURATIONS)) {
    assert.equal(reduced.includes(`--shall-motion-duration-${key}: 0ms;`), true, key);
    assert.equal(REDUCED_MOTION_FALLBACK.duration[key], 0);
  }
  for (const key of Object.keys(MOTION_EASINGS)) {
    assert.equal(reduced.includes(`--shall-motion-easing-${key}: linear;`), true, key);
    assert.equal(REDUCED_MOTION_FALLBACK.easing[key], 'linear');
  }
  assert.equal(reduced.includes(`--shall-motion-transition-property: ${REDUCED_MOTION_FALLBACK.transitionProperty};`), true);
  assert.equal(reduced.includes(`--shall-motion-animation-name: ${REDUCED_MOTION_FALLBACK.animationName};`), true);
  assert.equal(reduced.includes(`--shall-motion-scroll-behavior: ${REDUCED_MOTION_FALLBACK.scrollBehavior};`), true);
  assert.equal(reduced.includes('none;'), true);
  assert.equal(reduced.includes('auto;'), true);
  assert.equal(reduced.includes('!important'), false);
  assert.equal(reduced.includes('{') === true, true);
  assert.equal((reduced.match(/:root/g) ?? []).length, 1);

  // Base (non-reduced) motion still has the full timed/eased scale.
  const root = cssBlock(artifact.css, ':root {');
  assert.equal(root.includes('--shall-motion-duration-fast: 120ms;'), true);
  assert.equal(root.includes('--shall-motion-duration-instant: 0ms;'), true);
  assert.equal(root.includes('--shall-motion-easing-standard: cubic-bezier(0.2, 0, 0, 1);'), true);
  assert.equal(root.includes('--shall-motion-duration-base: 180ms;'), true);

  const reducedEntries = artifact.manifest.entries.filter((entry) => entry.block === 'reduced-motion');
  assert.equal(reducedEntries.length, 11);
  assert.equal(reducedEntries.every((entry) => entry.kind === 'reduced-motion'), true);
  assert.deepEqual(reducedEntries.slice(0, 5).map((entry) => entry.token), [
    'motion.duration.instant', 'motion.duration.fast', 'motion.duration.base', 'motion.duration.slow', 'motion.duration.slower',
  ]);
  assert.deepEqual(reducedEntries.slice(5, 8).map((entry) => entry.token), [
    'motion.easing.standard', 'motion.easing.enter', 'motion.easing.exit',
  ]);
  assert.deepEqual(reducedEntries.slice(8).map((entry) => entry.value), ['none', 'none', 'auto']);
  // The reduced-motion block is the last CSS block in the stylesheet.
  assert.ok(artifact.css.lastIndexOf('@media (prefers-reduced-motion: reduce)') > artifact.css.lastIndexOf(':root[data-theme="dark"] {'));
});

test('token references map to stable names; unknown or raw references fail', () => {
  const expected = [
    ['color.borderControl', '--shall-color-border-control'],
    ['color.surface2', '--shall-color-surface-2'],
    ['color.accentHover', '--shall-color-accent-hover'],
    ['color.accentSoft', '--shall-color-accent-soft'],
    ['typography.family.mono', '--shall-typography-family-mono'],
    ['typography.bodyLarge.fontSize', '--shall-typography-body-large-font-size'],
    ['typography.bodyLarge.lineHeight', '--shall-typography-body-large-line-height'],
    ['typography.micro.letterSpacing', '--shall-typography-micro-letter-spacing'],
    ['space.10', '--shall-space-10'],
    ['radius.none', '--shall-radius-none'],
    ['elevation.md', '--shall-elevation-md'],
    ['motion.duration.slower', '--shall-motion-duration-slower'],
    ['motion.easing.enter', '--shall-motion-easing-enter'],
    ['focus.minimumContrast', '--shall-focus-minimum-contrast'],
    ['touch.advisory', '--shall-touch-advisory'],
    ['status.in_progress.foreground', '--shall-status-in-progress-foreground'],
    ['status.running.foreground', '--shall-status-in-progress-foreground'],
    ['status.needs-action.border', '--shall-status-needs-action-border'],
    ['status.needs_action.label', '--shall-status-needs-action-label'],
    ['status.completed.icon', '--shall-status-done-icon'],
  ];
  for (const [reference, name] of expected) {
    assert.equal(cssVariableNameForToken(reference), name, reference);
    assert.equal(cssVarForToken(reference), `var(${name})`);
  }
  assert.equal(cssVariableNameForToken('status.error.background'), '--shall-status-failed-background');
  assert.equal(cssVariableNameForToken('status.queued.tone'), '--shall-status-pending-tone');
  assert.equal(cssVariableNameForToken('status.canceled.label'), '--shall-status-cancelled-label');

  for (const invalid of ['', '#ffffff', '12px', 'rgb(0,0,0)', 'color.bg;', 'color..bg', ' color.bg', 'color.bg ', null, 42]) {
    assert.throws(
      () => cssVariableNameForToken(invalid),
      (error) => error instanceof DesignTokenCssError && error.code === 'invalid_token_reference',
      `expected invalid_token_reference for ${JSON.stringify(invalid)}`,
    );
  }
  for (const unknown of ['color.nope', 'space.99', 'radius.huge', 'typography.scale', 'typography.body.missing',
    'focus.color', 'touch.missing', 'status.done.nope', 'status.nope.foreground', 'motion.duration.slowest',
    'status.done.nonColorCues']) {
    assert.throws(
      () => cssVariableNameForToken(unknown),
      (error) => error instanceof DesignTokenCssError && error.code === 'unknown_token',
      `expected unknown_token for ${unknown}`,
    );
  }
  assert.throws(() => cssVarForToken('color.nope'), (error) => error.code === 'unknown_token');

  // Every manifest token reference round-trips to its emitted name.
  const { manifest } = generateDesignTokenCss();
  const names = new Set(manifest.entries.map((entry) => entry.name));
  for (const entry of manifest.entries) {
    if (entry.token !== null) assert.equal(cssVariableNameForToken(entry.token), entry.name, entry.name);
    else assert.equal(names.has(entry.name), true, entry.name);
  }
});

test('optional component contract helper emits only var() references and logical properties', () => {
  assert.equal(renderComponentCss, renderComponentTokenCss);
  assert.equal(validateComponentContract(VALID_CONTRACT).ok, true);
  const css = renderComponentTokenCss(VALID_CONTRACT);
  const expected = [
    '.shall-button-primary {',
    '  color: var(--shall-color-accent-ink);',
    '  background-color: var(--shall-color-accent);',
    '  border-radius: var(--shall-radius-md);',
    '  padding-inline: var(--shall-space-3);',
    '  padding-block: var(--shall-space-2);',
    '  min-height: var(--shall-touch-minimum);',
    '  box-shadow: var(--shall-elevation-sm);',
    '  transition-duration: var(--shall-motion-duration-fast);',
    '  font-family: var(--shall-typography-family-sans);',
    '}',
    '.shall-button-primary:focus-visible {',
    '  outline-width: var(--shall-focus-width);',
    '  outline-offset: var(--shall-focus-offset);',
    '  outline-style: var(--shall-focus-style);',
    '  outline-color: var(--shall-color-accent);',
    '}',
    '.shall-button-primary:hover {',
    '  background-color: var(--shall-color-accent-hover);',
    '}',
    '',
  ].join('\n');
  assert.equal(css, expected);
  assert.equal(renderComponentTokenCss(VALID_CONTRACT), css);

  const declarations = declarationLines(css);
  assert.ok(declarations.length > 0);
  for (const declaration of declarations) {
    assert.match(declaration.value, /^var\(--shall-[a-z0-9-]+\)$/);
    assert.equal(RTL_PROPERTY_MAP[declaration.property], undefined, `${declaration.property} is physical`);
    assert.equal(/\b\d+(?:\.\d+)?px\b/.test(declaration.value), false);
    assert.equal(/\b\d+(?:\.\d+)?ms\b/.test(declaration.value), false);
    assert.equal(/#[0-9a-f]{3,8}\b/i.test(declaration.value), false);
  }
  // Every var() points at a variable the generator actually emits.
  const emitted = new Set(generateDesignTokenCss().manifest.entries.map((entry) => entry.name));
  for (const match of css.matchAll(/var\((--shall-[a-z0-9-]+)\)/g)) {
    assert.equal(emitted.has(match[1]), true, match[1]);
  }
  // No raw palette hex or px/ms values; no physical left/right properties in output.
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false);
  assert.equal(/\b\d+(?:\.\d+)?(?:px|ms|em)\b/.test(css), false);
  for (const property of ['margin-left', 'margin-right', 'padding-left', 'padding-right', 'border-left', 'border-right', 'left', 'right']) {
    assert.equal(css.includes(`${property}:`), false, property);
  }

  // Explicit selector lists apply states to every selector, not only the last one.
  const listCss = renderComponentTokenCss(VALID_CONTRACT, { selector: '.btn, #primary.action' });
  assert.equal(listCss.startsWith('.btn, #primary.action {\n'), true);
  assert.equal(listCss.includes('.btn:focus-visible, #primary.action:focus-visible {'), true);
  assert.equal(listCss.includes('.btn:hover, #primary.action:hover {'), true);

  // Logical properties survive camelCase -> kebab-case conversion.
  const logical = renderComponentTokenCss({
    name: 'logical',
    properties: {
      marginInlineStart: 'space.2',
      paddingInlineEnd: 'space.3',
      borderInlineEndColor: 'color.borderControl',
      textAlign: 'color.text',
    },
  });
  assert.equal(logical.includes('  margin-inline-start: var(--shall-space-2);'), true);
  assert.equal(logical.includes('  padding-inline-end: var(--shall-space-3);'), true);
  assert.equal(logical.includes('  border-inline-end-color: var(--shall-color-border-control);'), true);
  assert.equal(logical.includes('  text-align: var(--shall-color-text);'), true);
  assert.equal(renderComponentTokenCss({ name: 'x', properties: {} }), '.shall-x {\n}\n');

  // Contracts with raw px, hex, CSS expressions, unknown tokens or physical props are rejected.
  const rejects = [
    [{ name: 'rawpx', properties: { paddingInline: '12px' } }, 'raw_value'],
    [{ name: 'rawhex', properties: { color: '#ffffff' } }, 'raw_color'],
    [{ name: 'rawms', properties: { transitionDuration: '180ms' } }, 'raw_value'],
    [{ name: 'rawvar', properties: { color: 'var(--shall-color-bg)' } }, 'raw_value'],
    [{ name: 'physical', properties: { marginLeft: 'space.2' } }, 'physical_property'],
    [{ name: 'physical', properties: { paddingRight: 'space.2' } }, 'physical_property'],
    [{ name: 'physical', properties: { textAlign: 'left' } }, 'physical_value'],
    [{ name: 'unknown', properties: { color: 'color.nope' } }, 'unknown_token'],
    [{ name: 'composite', properties: { fontFamily: 'typography.family' } }, 'composite_token'],
  ];
  for (const [contract, code] of rejects) {
    assert.throws(
      () => renderComponentTokenCss(contract),
      (error) => error instanceof DesignTokenCssError
        && error.code === 'invalid_component_contract'
        && error.errors.some((item) => item.code === code),
      `expected ${code} for ${contract.name}`,
    );
  }

  for (const selector of ['.btn { color: red', '.btn } body {', '.btn; x', '.btn<script>', '.btn[data-x]', '.btn div', '']) {
    assert.throws(
      () => renderComponentTokenCss(VALID_CONTRACT, { selector }),
      (error) => error instanceof DesignTokenCssError && error.code === 'unsafe_selector',
      `expected unsafe_selector for ${JSON.stringify(selector)}`,
    );
  }
});

test('manifest tamper is detected even when the attacker re-signs it', () => {
  const artifact = generateDesignTokenCss();
  assert.deepEqual(verifyDesignTokenCssArtifact(artifact), {
    ok: true,
    format: DESIGN_TOKEN_CSS_FORMAT,
    issues: [],
  });
  assert.equal(assertDesignTokenCssArtifact(artifact), artifact);
  const codes = (result) => result.issues.map((issue) => issue.code);

  // 1. A single manifest value changed without touching the digest.
  let tampered = structuredClone(artifact);
  const darkBg = tampered.manifest.entries.find((entry) => entry.theme === 'dark' && entry.name === '--shall-color-bg');
  assert.ok(darkBg);
  darkBg.value = '#000000';
  let result = verifyDesignTokenCssArtifact(tampered);
  assert.equal(result.ok, false);
  assert.equal(codes(result).includes('manifest_digest_mismatch'), true);
  assert.equal(codes(result).includes('css_digest_mismatch'), false); // the CSS string itself is untouched
  assert.equal(codes(result).includes('css_source_mismatch'), false);
  assert.equal(codes(result).includes('manifest_source_mismatch'), true);
  assert.notEqual(digestDesignTokenCssManifest(tampered.manifest), tampered.manifest.digest);
  assert.throws(
    () => assertDesignTokenCssArtifact(tampered),
    (error) => error instanceof DesignTokenCssError
      && error.code === 'artifact_integrity_failed'
      && Array.isArray(error.issues)
      && error.issues.some((issue) => issue.code === 'manifest_digest_mismatch'),
  );

  // 2. CSS changed without touching the manifest.
  tampered = structuredClone(artifact);
  tampered.css = tampered.css.replace('--shall-color-bg: #f5f1e9;', '--shall-color-bg: #000000;');
  assert.notEqual(tampered.css, artifact.css);
  result = verifyDesignTokenCssArtifact(tampered);
  assert.equal(result.ok, false);
  assert.equal(codes(result).includes('css_digest_mismatch'), true);
  assert.equal(codes(result).includes('css_source_mismatch'), true);

  // 3. Manifest value changed and the attacker recomputes all hashes in the artifact.
  tampered = structuredClone(artifact);
  tampered.manifest.entries.find((entry) => entry.name === '--shall-color-bg' && entry.theme === 'light').value = '#000000';
  tampered.manifest.digest = digestDesignTokenCssManifest(tampered.manifest);
  tampered.digest = tampered.manifest.digest;
  assert.equal(codes(verifyDesignTokenCssArtifact(tampered)).includes('manifest_digest_mismatch'), false);
  result = verifyDesignTokenCssArtifact(tampered);
  assert.equal(result.ok, false);
  assert.equal(codes(result).includes('manifest_source_mismatch'), true);
  assert.equal(codes(result).includes('manifest_digest_mismatch'), false);

  // 4. CSS value changed and the attacker re-signs manifest + artifact digests.
  tampered = structuredClone(artifact);
  tampered.css = tampered.css.replace('--shall-color-bg: #f5f1e9;', '--shall-color-bg: #000000;');
  tampered.cssSha256 = sha256(tampered.css);
  tampered.manifest.cssSha256 = tampered.cssSha256;
  tampered.manifest.digest = digestDesignTokenCssManifest(tampered.manifest);
  tampered.digest = tampered.manifest.digest;
  result = verifyDesignTokenCssArtifact(tampered);
  assert.equal(result.ok, false);
  assert.equal(codes(result).includes('css_digest_mismatch'), false);
  assert.equal(codes(result).includes('css_source_mismatch'), true);
  assert.equal(codes(result).includes('manifest_source_mismatch'), true);

  // 5. A count check is covered by the same digest/source checks.
  tampered = structuredClone(artifact);
  tampered.manifest.counts.entries -= 1;
  result = verifyDesignTokenCssArtifact(tampered);
  assert.equal(result.ok, false);
  assert.equal(codes(result).includes('manifest_digest_mismatch'), true);
  assert.equal(codes(result).includes('manifest_source_mismatch'), true);

  // 6. Malformed artifacts return structured failures rather than throwing.
  for (const invalid of [null, undefined, 42, 'css', {}, { format: DESIGN_TOKEN_CSS_FORMAT }, { css: 'x', manifest: {} }]) {
    const malformed = verifyDesignTokenCssArtifact(invalid);
    assert.equal(malformed.ok, false);
    assert.equal(Array.isArray(malformed.issues), true);
    assert.ok(malformed.issues.length > 0);
  }
  assert.throws(() => digestDesignTokenCssManifest(null), (error) => error.code === 'invalid_manifest');
});

test('the generator module is pure: only frozen token core plus deterministic SHA-256', () => {
  const source = readFileSync(new URL('../src/designTokenCss.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto', './designSystemTokens.js']);
  assert.equal(/\bDate\.now\b|\bnew Date\b|\bMath\.random\b|process\.env|process\.argv|\bfetch\s*\(|\bsetTimeout\s*\(|\bsetInterval\s*\(|\brequire\s*\(|import\s*\(/.test(source), false);
  assert.equal(source.includes('node:fs'), false);
  assert.equal(source.includes('node:net'), false);
  assert.equal(source.includes('node:child_process'), false);
});
