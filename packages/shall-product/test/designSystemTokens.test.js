import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DESIGN_SYSTEM_FORMAT,
  DESIGN_SYSTEM_VERSION,
  DESIGN_SYSTEM_THEMES,
  DESIGN_SYSTEM_CONTRAST_FORMAT,
  DESIGN_SYSTEM_AUDIT_FORMAT,
  COMPONENT_CONTRACT_FORMAT,
  WCAG_VERSION,
  WCAG_AA_THRESHOLDS,
  CONTRAST_KINDS,
  TOUCH_TARGET_MINIMUM,
  TOUCH_TARGET_ADVISORY,
  DesignSystemTokenError,
  TYPOGRAPHY_SCALE,
  TYPOGRAPHY_FAMILIES,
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
  STATUS_ALIASES,
  DESIGN_TOKENS,
  CONTRAST_PAIRS,
  resolveToken,
  tokenCssValue,
  normalizeStatusKey,
  getStatusSemantics,
  getStatusPresentation,
  evaluateWcagContrast,
  auditDesignSystemContrast,
  focusRing,
  evaluateTouchTarget,
  REDUCED_MOTION_FALLBACK,
  resolveMotion,
  RTL_PROPERTY_MAP,
  physicalDirectionIssues,
  toLogicalProperties,
  validateComponentContract,
  assertComponentContract,
  resolveComponentContract,
  auditDesignSystem,
} from '../src/designSystemTokens.js';

const HEX = /^#[0-9a-fA-F]{6}$/;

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

test('token catalogue is frozen, complete and derived from pure source', async () => {
  assert.equal(DESIGN_SYSTEM_FORMAT, 'shall-design-system-tokens-v1');
  assert.equal(DESIGN_SYSTEM_VERSION, 1);
  assert.deepEqual([...DESIGN_SYSTEM_THEMES], ['light', 'dark']);

  assert.equal(Object.isFrozen(DESIGN_TOKENS), true);
  for (const section of ['typography', 'spacing', 'radius', 'colors', 'elevation', 'motion', 'focus', 'touch', 'status']) {
    assert.equal(Object.isFrozen(DESIGN_TOKENS[section]), true, `${section} must be frozen`);
  }
  assert.equal(Object.isFrozen(TYPOGRAPHY_SCALE.body), true);
  assert.equal(Object.isFrozen(COLOR_PALETTES.light), true);
  assert.equal(Object.isFrozen(STATUS_SEMANTICS.done), true);

  // Typography: a strictly growing scale with readable line heights.
  const scale = Object.values(TYPOGRAPHY_SCALE);
  assert.equal(scale.length, 7);
  for (let index = 0; index < scale.length; index += 1) {
    assert.ok(scale[index].lineHeight >= scale[index].fontSize);
    assert.ok(Number.isInteger(scale[index].fontWeight));
    if (index > 0) assert.ok(scale[index].fontSize > scale[index - 1].fontSize);
  }
  assert.equal(TYPOGRAPHY_SCALE.body.fontSize, 14);
  assert.equal(TYPOGRAPHY_SCALE.body.lineHeight, 22);
  assert.match(TYPOGRAPHY_FAMILIES.sans, /system-ui/);
  assert.match(TYPOGRAPHY_FAMILIES.sans, /Noto Sans Arabic/);
  assert.match(TYPOGRAPHY_FAMILIES.mono, /ui-monospace/);

  // Spacing: 4px base, ascending, includes zero.
  const spacing = Object.entries(SPACING_SCALE).map(([step, value]) => [Number(step), value]);
  assert.equal(spacing[0][1], 0);
  assert.ok(spacing.every(([, value]) => value === 0 || value % 4 === 0));
  for (let index = 1; index < spacing.length; index += 1) assert.ok(spacing[index][1] > spacing[index - 1][1]);

  // Radius, motion, focus, touch.
  assert.equal(RADIUS_SCALE.none, 0);
  assert.equal(RADIUS_SCALE.full, 9999);
  assert.deepEqual(Object.values(MOTION_DURATIONS), [0, 120, 180, 260, 400]);
  assert.ok(Object.values(MOTION_DURATIONS).every((duration) => Number.isFinite(duration) && duration >= 0));
  assert.equal(MOTION_EASINGS.standard, 'cubic-bezier(0.2, 0, 0, 1)');
  assert.equal(FOCUS_TOKENS.width, 2);
  assert.equal(FOCUS_TOKENS.offset, 2);
  assert.equal(FOCUS_TOKENS.style, 'solid');
  assert.equal(FOCUS_TOKENS.minimumContrast, WCAG_AA_THRESHOLDS.nonText);
  assert.equal(TOUCH_TARGET_MINIMUM, 24);
  assert.equal(TOUCH_TARGET_ADVISORY, 44);
  assert.deepEqual({ ...TOUCH_TOKENS }, { minimum: 24, advisory: 44 });

  // Both light and dark palettes exist with the same role names.
  assert.deepEqual(Object.keys(COLOR_PALETTES.light).sort(), Object.keys(COLOR_PALETTES.dark).sort());
  for (const theme of DESIGN_SYSTEM_THEMES) {
    for (const role of ['bg', 'surface', 'surface2', 'surface3', 'text', 'muted', 'accent', 'accentInk', 'borderControl']) {
      assert.match(COLOR_PALETTES[theme][role], HEX, `${theme}.${role} must be a 6-digit hex colour`);
    }
    assert.equal(typeof ELEVATION_TOKENS[theme].sm, 'string');
    assert.equal(typeof ELEVATION_TOKENS[theme].md, 'string');
    assert.notEqual(ELEVATION_TOKENS[theme].none, ELEVATION_TOKENS[theme].sm);
  }
  assert.notEqual(ELEVATION_TOKENS.light.sm, ELEVATION_TOKENS.dark.sm);
  assert.notEqual(COLOR_PALETTES.light.text, COLOR_PALETTES.dark.text);
  assert.equal(WCAG_VERSION, '2.2');
  assert.deepEqual({ ...WCAG_AA_THRESHOLDS }, { text: 4.5, largeText: 3, nonText: 3 });
  assert.deepEqual([...CONTRAST_KINDS], ['text', 'largeText', 'nonText']);

  // Determinism: a fresh module load yields the same catalogue JSON.
  const secondLoad = await import('../src/designSystemTokens.js?determinism-check=1');
  assert.equal(JSON.stringify(secondLoad.DESIGN_TOKENS), JSON.stringify(DESIGN_TOKENS));
  assert.equal(JSON.stringify(DESIGN_TOKENS), JSON.stringify(DESIGN_TOKENS));

  // Purity guard: the source has no clock/random/environment/IO/timer access.
  const source = readFileSync(new URL('../src/designSystemTokens.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bDate\.now\b|\bnew Date\b|\bMath\.random\b|\bprocess\.env\b|\bfetch\s*\(|\bsetTimeout\s*\(|\bsetInterval\s*\(/);
  assert.doesNotMatch(source, /from ['"]node:(?:fs|http|https|net|child_process|worker_threads)['"]/);
});

test('chosen light/dark palette pairs pass WCAG 2.2 AA (4.5 text / 3 non-text)', () => {
  const audit = auditDesignSystemContrast();
  assert.equal(audit.format, DESIGN_SYSTEM_CONTRAST_FORMAT);
  assert.equal(audit.wcagVersion, '2.2');
  assert.deepEqual({ ...audit.thresholds }, { text: 4.5, largeText: 3, nonText: 3 });
  assert.equal(audit.ok, true);
  assert.equal(audit.failedCount, 0);
  assert.deepEqual(audit.failed, []);
  assert.equal(audit.total, CONTRAST_PAIRS.length);
  assert.ok(audit.total >= 150);
  assert.equal(audit.passed, audit.total);
  assert.equal(audit.results.length, audit.total);

  // Both themes and both kinds are genuinely represented.
  for (const theme of DESIGN_SYSTEM_THEMES) {
    assert.ok(audit.results.some((result) => result.theme === theme && result.kind === 'text'));
    assert.ok(audit.results.some((result) => result.theme === theme && result.kind === 'nonText'));
  }
  for (const result of audit.results) {
    assert.equal(result.passes, true, result.id);
    assert.ok(result.ratio >= result.required, `${result.id} got ${result.ratio} < ${result.required}`);
  }
  for (const result of audit.results.filter((entry) => entry.kind === 'text')) assert.ok(result.ratio >= 4.5, result.id);
  for (const result of audit.results.filter((entry) => entry.kind === 'nonText')) assert.ok(result.ratio >= 3, result.id);

  // Chosen samples (body text, accent focus ring, status labels in both themes).
  const bodyText = audit.results.find((entry) => entry.id === 'light.text.color-text.on.color-surface');
  assert.ok(bodyText);
  // Approved VANTHOR light: Obsidian #141614 on Platinum surface #DADCE5 = 13.29:1
  // (Warm Ivory body bg is 16.38:1). Pin the new canonical value exactly rather
  // than the old warm-white surface's >= 15; it still clears AAA (7:1).
  assert.equal(bodyText.ratio, 13.29);
  assert.ok(bodyText.ratio >= 7);
  for (const theme of DESIGN_SYSTEM_THEMES) {
    const ring = audit.results.find((entry) => entry.theme === theme && entry.kind === 'nonText'
      && entry.foreground === 'color.accent' && entry.background === 'color.surface');
    assert.ok(ring && ring.ratio >= 3, `${theme} focus ring contrast`);
    for (const key of STATUS_KEYS) {
      const statusText = audit.results.find((entry) => entry.theme === theme && entry.id === `${theme}.text.status-${key}-foreground.on.status-${key}-background`);
      assert.ok(statusText && statusText.ratio >= 4.5, `${theme}.${key} status label`);
      const statusIcon = audit.results.find((entry) => entry.theme === theme && entry.foreground === `status.${key}.foreground` && entry.background === 'color.surface');
      assert.ok(statusIcon && statusIcon.kind === 'nonText' && statusIcon.ratio >= 3, `${theme}.${key} status icon`);
    }
  }

  // Evaluator thresholds are fixed by kind, not by a one-off palette check.
  const midGreyText = evaluateWcagContrast('#888888', '#ffffff', { kind: 'text' });
  assert.equal(midGreyText.ok, true);
  assert.equal(midGreyText.ratio, 3.54);
  assert.equal(midGreyText.required, 4.5);
  assert.equal(midGreyText.passes, false);
  const midGreyNonText = evaluateWcagContrast('#888888', '#ffffff', { kind: 'nonText' });
  assert.equal(midGreyNonText.required, 3);
  assert.equal(midGreyNonText.passes, true);
  assert.equal(evaluateWcagContrast('#767676', '#ffffff', { kind: 'text' }).passes, true);
  assert.equal(evaluateWcagContrast('#aaaaaa', '#ffffff', { kind: 'text' }).passes, false);
  assert.equal(evaluateWcagContrast('#ffffff', '#ffffff', { kind: 'nonText' }).passes, false);
  assert.equal(evaluateWcagContrast('#000000', '#ffffff', { kind: 'text' }).ratio, 21);
  assert.equal(evaluateWcagContrast('#000000', '#ffffff', { kind: 'largeText' }).required, 3);

  // Invalid, translucent and unsupported input never becomes a pass.
  const invalid = evaluateWcagContrast('#xyz', '#ffffff', { kind: 'text' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.passes, false);
  assert.equal(invalid.ratio, null);
  assert.equal(invalid.reason, 'invalid_foreground');
  const translucent = evaluateWcagContrast('rgba(0, 0, 0, 0.5)', '#ffffff', { kind: 'text' });
  assert.equal(translucent.ok, false);
  assert.equal(translucent.passes, false);
  assert.equal(translucent.reason, 'translucent_color');
  assert.throws(() => evaluateWcagContrast('#000', '#fff', { kind: 'bogus' }), (error) => error instanceof DesignSystemTokenError && error.code === 'invalid_contrast_kind');

  // Negative control: a deliberately weak pair is detected by the same audit.
  const negative = auditDesignSystemContrast([{
    id: 'negative.line-on-surface', theme: 'light', kind: 'nonText',
    foreground: 'color.line', background: 'color.surface',
  }]);
  assert.equal(negative.ok, false);
  assert.equal(negative.failedCount, 1);
  assert.deepEqual(negative.failed, ['negative.line-on-surface']);
  assert.equal(negative.results[0].passes, false);

  // Pair ids are unique and frozen.
  assert.equal(Object.isFrozen(CONTRAST_PAIRS), true);
  assert.equal(new Set(CONTRAST_PAIRS.map((pair) => pair.id)).size, CONTRAST_PAIRS.length);
  assert.throws(() => auditDesignSystemContrast([{ id: 'bad' }]), (error) => error.code === 'invalid_contrast_pair');
});

test('status semantics carry a unique label and icon — never colour alone', () => {
  const expected = {
    in_progress: ['In Progress', 'light-blue', 'progress'],
    done: ['Done', 'green', 'check'],
    blocked: ['Blocked', 'red', 'block'],
    pending: ['Pending', 'grey', 'clock'],
    needs_action: ['Needs action', 'orange', 'alert'],
    paused: ['Paused', 'violet', 'pause'],
    failed: ['Failed', 'red', 'cross'],
    cancelled: ['Cancelled', 'grey', 'cancel'],
    verifying: ['Verifying', 'teal', 'verify'],
  };
  assert.deepEqual([...STATUS_KEYS], Object.keys(expected));
  assert.deepEqual([...STATUS_KEYS], Object.keys(STATUS_SEMANTICS));

  const labels = new Set();
  const icons = new Set();
  for (const key of STATUS_KEYS) {
    const [label, tone, icon] = expected[key];
    const semantics = getStatusSemantics(key);
    assert.equal(semantics.key, key);
    assert.equal(semantics.label, label);
    assert.equal(semantics.tone, tone);
    assert.equal(semantics.icon, icon);
    assert.deepEqual([...semantics.nonColorCues], ['label', 'icon']);
    assert.ok(semantics.label.trim().length > 0);
    assert.ok(semantics.icon.trim().length > 0);
    labels.add(semantics.label);
    icons.add(semantics.icon);

    for (const theme of DESIGN_SYSTEM_THEMES) {
      const presentation = getStatusPresentation(key, { theme });
      assert.equal(presentation.label, label);
      assert.equal(presentation.icon, icon);
      assert.equal(presentation.theme, theme);
      assert.equal(presentation.foreground, STATUS_COLORS[theme][key].foreground);
      assert.equal(presentation.background, STATUS_COLORS[theme][key].background);
      assert.equal(presentation.border, STATUS_COLORS[theme][key].border);
      assert.match(presentation.foreground, HEX);
      assert.match(presentation.background, HEX);
      assert.match(presentation.border, HEX);
      assert.notEqual(presentation.foreground, presentation.background);
    }
  }
  assert.equal(labels.size, STATUS_KEYS.length);
  assert.equal(icons.size, STATUS_KEYS.length);

  // Required tone families for the five base states.
  for (const key of ['in_progress', 'done', 'blocked', 'pending', 'needs_action']) {
    assert.equal(STATUS_SEMANTICS[key].tone, expected[key][1]);
  }
  // Shared colour families still differ by label and icon.
  assert.equal(STATUS_SEMANTICS.blocked.tone, STATUS_SEMANTICS.failed.tone);
  assert.notEqual(STATUS_SEMANTICS.blocked.label, STATUS_SEMANTICS.failed.label);
  assert.notEqual(STATUS_SEMANTICS.blocked.icon, STATUS_SEMANTICS.failed.icon);
  assert.equal(STATUS_SEMANTICS.pending.tone, STATUS_SEMANTICS.cancelled.tone);
  assert.notEqual(STATUS_SEMANTICS.pending.icon, STATUS_SEMANTICS.cancelled.icon);

  // Aliases normalise known legacy spellings without changing the semantics.
  assert.equal(normalizeStatusKey('action_required'), 'needs_action');
  assert.equal(normalizeStatusKey('needs-action'), 'needs_action');
  assert.equal(normalizeStatusKey('needsAction'), 'needs_action');
  assert.equal(normalizeStatusKey('running'), 'in_progress');
  assert.equal(normalizeStatusKey('canceled'), 'cancelled');
  assert.equal(normalizeStatusKey('error'), 'failed');
  assert.equal(getStatusSemantics('action_required').label, 'Needs action');
  assert.equal(getStatusSemantics('needsAction').key, 'needs_action');
  assert.equal(getStatusSemantics('running').key, 'in_progress');
  assert.equal(normalizeStatusKey('mystery'), null);
  assert.equal(normalizeStatusKey(null), null);
  assert.throws(() => getStatusSemantics('mystery'), (error) => error.code === 'unknown_status');

  // The semantics descriptor is complete without colours: labels and icons alone
  // identify each state (the rendering contract must show both, colour is extra).
  for (const key of STATUS_KEYS) {
    const bare = { label: STATUS_SEMANTICS[key].label, icon: STATUS_SEMANTICS[key].icon };
    assert.ok(bare.label && bare.icon);
  }
  assert.equal(Object.keys(STATUS_ALIASES).length > 0, true);
});

test('RTL mapping rewrites physical left/right to logical start/end', () => {
  const input = {
    marginLeft: 8,
    marginRight: 8,
    paddingLeft: 12,
    paddingRight: 16,
    left: 0,
    right: 4,
    textAlign: 'left',
    float: 'right',
    clear: 'left',
    borderTopLeftRadius: 4,
    borderTopRightRadius: 6,
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 4,
    borderLeftColor: 'red',
    borderRightWidth: '1px',
  };
  const snapshot = { ...input };
  const logical = toLogicalProperties(input);
  assert.deepEqual(input, snapshot, 'toLogicalProperties must not mutate its input');
  assert.deepEqual(logical, {
    marginInlineStart: 8,
    marginInlineEnd: 8,
    paddingInlineStart: 12,
    paddingInlineEnd: 16,
    insetInlineStart: 0,
    insetInlineEnd: 4,
    textAlign: 'start',
    float: 'inline-end',
    clear: 'inline-start',
    borderStartStartRadius: 4,
    borderStartEndRadius: 6,
    borderEndStartRadius: 6,
    borderEndEndRadius: 4,
    borderInlineStartColor: 'red',
    borderInlineEndWidth: '1px',
  });
  for (const key of Object.keys(logical)) assert.doesNotMatch(key, /left|right/i, key);
  for (const value of Object.values(logical)) if (typeof value === 'string') assert.doesNotMatch(value, /^(?:left|right)$/i);

  // Kebab-case properties are mapped too and stay kebab-case.
  assert.deepEqual(toLogicalProperties({
    'margin-left': '8px',
    'padding-right': '4px',
    'text-align': 'right',
    'border-top-left-radius': '4px',
    'border-right-width': '1px',
  }), {
    'margin-inline-start': '8px',
    'padding-inline-end': '4px',
    'text-align': 'end',
    'border-start-start-radius': '4px',
    'border-inline-end-width': '1px',
  });

  // Idempotent: logical properties pass through unchanged.
  assert.deepEqual(toLogicalProperties(logical), logical);
  assert.deepEqual(physicalDirectionIssues(logical), []);

  // Physical property/value detection is descriptive and deterministic.
  const issues = physicalDirectionIssues({ marginLeft: 4, textAlign: 'left', color: 'red', paddingRight: 2 });
  assert.deepEqual(issues, [
    { property: 'marginLeft', code: 'physical_property', replacement: 'marginInlineStart' },
    { property: 'textAlign', value: 'left', code: 'physical_value', replacement: 'start' },
    { property: 'paddingRight', code: 'physical_property', replacement: 'paddingInlineEnd' },
  ]);

  // Conflicting physical + logical declarations throw; identical duplicates are fine.
  assert.throws(() => toLogicalProperties({ marginLeft: 4, marginInlineStart: 8 }),
    (error) => error instanceof DesignSystemTokenError && error.code === 'logical_property_collision');
  assert.deepEqual(toLogicalProperties({ marginLeft: 4, marginInlineStart: 4 }), { marginInlineStart: 4 });
  assert.throws(() => toLogicalProperties(null), (error) => error.code === 'invalid_style');

  // The map itself points only at start/end names, never left/right.
  assert.equal(RTL_PROPERTY_MAP.marginLeft, 'marginInlineStart');
  assert.equal(RTL_PROPERTY_MAP['margin-left'], 'margin-inline-start');
  assert.equal(RTL_PROPERTY_MAP.left, 'insetInlineStart');
  assert.equal(RTL_PROPERTY_MAP.right, 'insetInlineEnd');
  assert.equal(RTL_PROPERTY_MAP.borderTopLeftRadius, 'borderStartStartRadius');
  assert.equal(RTL_PROPERTY_MAP.borderBottomRightRadius, 'borderEndEndRadius');
  for (const value of Object.values(RTL_PROPERTY_MAP)) {
    assert.match(value, /start|end/i);
    assert.doesNotMatch(value, /left|right/i);
  }
});

test('touch target tokens enforce the 24px AA minimum and 44px advisory', () => {
  assert.equal(TOUCH_TARGET_MINIMUM, 24);
  assert.equal(TOUCH_TARGET_ADVISORY, 44);
  assert.deepEqual({ ...TOUCH_TOKENS }, { minimum: 24, advisory: 44 });

  const atMinimum = evaluateTouchTarget({ width: 24, height: 24 });
  assert.equal(atMinimum.ok, true);
  assert.equal(atMinimum.passesMinimum, true);
  assert.equal(atMinimum.meetsAdvisory, false);
  assert.equal(atMinimum.classification, 'minimum');
  assert.equal(atMinimum.minimum, 24);
  assert.equal(atMinimum.advisory, 44);

  const belowMinimum = evaluateTouchTarget({ width: 23.9, height: 24 });
  assert.equal(belowMinimum.ok, false);
  assert.equal(belowMinimum.passesMinimum, false);
  assert.equal(belowMinimum.meetsAdvisory, false);
  assert.equal(belowMinimum.classification, 'below-minimum');
  assert.equal(evaluateTouchTarget({ width: 24, height: 23 }).passesMinimum, false);
  assert.equal(evaluateTouchTarget({ width: 16, height: 16 }).passesMinimum, false);

  const atAdvisory = evaluateTouchTarget({ width: 44, height: 44 });
  assert.equal(atAdvisory.ok, true);
  assert.equal(atAdvisory.passesMinimum, true);
  assert.equal(atAdvisory.meetsAdvisory, true);
  assert.equal(atAdvisory.classification, 'recommended');
  const nearAdvisory = evaluateTouchTarget({ width: 44, height: 43 });
  assert.equal(nearAdvisory.ok, true);
  assert.equal(nearAdvisory.passesMinimum, true);
  assert.equal(nearAdvisory.meetsAdvisory, false);
  assert.equal(nearAdvisory.classification, 'minimum');

  assert.throws(() => evaluateTouchTarget({ width: '24', height: 24 }), (error) => error.code === 'invalid_touch_target');
  assert.throws(() => evaluateTouchTarget({ width: Number.NaN, height: 24 }), (error) => error.code === 'invalid_touch_target');
  assert.throws(() => evaluateTouchTarget(null), (error) => error.code === 'invalid_touch_target');
});

test('reduced-motion fallback collapses durations and disables transition/animation', () => {
  assert.deepEqual(Object.values(MOTION_DURATIONS), [0, 120, 180, 260, 400]);
  for (let index = 1; index < Object.values(MOTION_DURATIONS).length; index += 1) {
    assert.ok(Object.values(MOTION_DURATIONS)[index] > Object.values(MOTION_DURATIONS)[index - 1]);
  }

  const normal = resolveMotion();
  assert.equal(normal.reducedMotion, false);
  assert.deepEqual(normal.duration, MOTION_DURATIONS);
  assert.equal(normal.duration.base, 180);
  assert.deepEqual(normal.easing, MOTION_EASINGS);
  assert.equal(normal.transitionProperty, null);
  assert.equal(normal.animationName, null);

  const reduced = resolveMotion({ reducedMotion: true });
  assert.equal(reduced.reducedMotion, true);
  assert.deepEqual(Object.keys(reduced.duration), Object.keys(MOTION_DURATIONS));
  for (const [name, duration] of Object.entries(reduced.duration)) assert.equal(duration, 0, `${name} must be 0`);
  assert.equal(reduced.transitionProperty, 'none');
  assert.equal(reduced.animationName, 'none');
  assert.equal(reduced.scrollBehavior, 'auto');
  assert.equal(reduced.mediaQuery, '@media (prefers-reduced-motion: reduce)');
  assert.ok(Object.values(reduced.easing).every((easing) => easing === 'linear'));

  assert.equal(REDUCED_MOTION_FALLBACK.duration.fast, 0);
  assert.equal(REDUCED_MOTION_FALLBACK.transitionProperty, 'none');
  assert.equal(Object.isFrozen(REDUCED_MOTION_FALLBACK), true);
  assert.equal(Object.isFrozen(reduced), true);
  assert.throws(() => resolveMotion({ reducedMotion: 'yes' }), (error) => error.code === 'invalid_reduced_motion');
});

test('token references resolve per theme and focus rings use accessible tokens', () => {
  assert.equal(resolveToken('color.text', { theme: 'light' }), '#141614');
  assert.equal(resolveToken('color.text', { theme: 'dark' }), '#F4F3EF');
  assert.equal(resolveToken('color.surface'), '#DADCE5');
  assert.equal(resolveToken('space.4'), 16);
  assert.equal(resolveToken('radius.md'), 10);
  assert.equal(resolveToken('motion.duration.fast'), 120);
  assert.equal(resolveToken('motion.easing.standard'), 'cubic-bezier(0.2, 0, 0, 1)');
  assert.equal(resolveToken('elevation.sm', { theme: 'dark' }), ELEVATION_TOKENS.dark.sm);
  assert.equal(resolveToken('typography.body.fontSize'), 14);
  assert.equal(resolveToken('typography.body.lineHeight'), 22);
  assert.equal(resolveToken('typography.family.sans'), TYPOGRAPHY_FAMILIES.sans);
  assert.equal(resolveToken('focus.width'), 2);
  assert.equal(resolveToken('focus.offset'), 2);
  assert.equal(resolveToken('focus.minimumContrast'), 3);
  assert.equal(resolveToken('touch.minimum'), 24);
  assert.equal(resolveToken('touch.advisory'), 44);
  assert.equal(resolveToken('status.done.foreground', { theme: 'light' }), '#166534');
  assert.equal(resolveToken('status.needs-action.foreground', { theme: 'light' }), '#9a3412');

  assert.equal(tokenCssValue('space.4'), '16px');
  assert.equal(tokenCssValue('radius.lg'), '14px');
  assert.equal(tokenCssValue('motion.duration.base'), '180ms');
  assert.equal(tokenCssValue('focus.offset'), '2px');
  assert.equal(tokenCssValue('typography.body.lineHeight'), '22px');
  assert.equal(tokenCssValue('typography.body.fontWeight'), '400');
  assert.equal(tokenCssValue('color.text'), '#141614');
  assert.equal(tokenCssValue('touch.minimum'), '24px');
  assert.equal(resolveToken('typography.body').fontSize, 14);
  assert.throws(() => tokenCssValue('typography.body'), (error) => error.code === 'composite_token');

  // Raw values are forbidden at the resolver boundary.
  for (const raw of ['#ffffff', 'rgb(255,255,255)', '16px', '180ms', 'var(--shall-color-text)', '', null, 42]) {
    assert.throws(() => resolveToken(raw), (error) => error instanceof DesignSystemTokenError && error.code === 'invalid_token_reference', String(raw));
  }
  assert.throws(() => resolveToken('color.nope'), (error) => error.code === 'unknown_token');
  assert.throws(() => resolveToken('color.text', { theme: 'sepia' }), (error) => error.code === 'unknown_theme');

  for (const theme of DESIGN_SYSTEM_THEMES) {
    const ring = focusRing(theme);
    assert.equal(ring.width, FOCUS_TOKENS.width);
    assert.ok(ring.width >= 2);
    assert.ok(ring.offset >= 2);
    assert.equal(ring.style, 'solid');
    assert.equal(ring.minimumContrast, 3);
    assert.equal(ring.color, COLOR_PALETTES[theme].accent);
    assert.equal(ring.colorToken, 'color.accent');
    assert.equal(ring.outline, `${FOCUS_TOKENS.width}px solid ${COLOR_PALETTES[theme].accent}`);
    assert.equal(ring.outlineOffset, `${FOCUS_TOKENS.offset}px`);
    assert.equal(evaluateWcagContrast(ring.color, COLOR_PALETTES[theme].surface, { kind: 'nonText' }).passes, true);
    assert.equal(evaluateWcagContrast(ring.color, COLOR_PALETTES[theme].bg, { kind: 'nonText' }).passes, true);
  }
  assert.equal(Object.isFrozen(focusRing('light')), true);
  assert.throws(() => focusRing('sepia'), (error) => error.code === 'unknown_theme');
});

test('component contracts accept token references and logical properties only', () => {
  const validation = validateComponentContract(VALID_CONTRACT);
  assert.equal(validation.ok, true);
  assert.equal(validation.format, COMPONENT_CONTRACT_FORMAT);
  assert.equal(validation.checkedProperties, 14);
  assert.deepEqual(validation.errors, []);
  assert.equal(assertComponentContract(VALID_CONTRACT), VALID_CONTRACT);

  const dark = resolveComponentContract(VALID_CONTRACT, { theme: 'dark' });
  assert.equal(dark.name, 'button.primary');
  assert.equal(dark.properties.color, COLOR_PALETTES.dark.accentInk);
  assert.equal(dark.properties.backgroundColor, COLOR_PALETTES.dark.accent);
  assert.equal(dark.properties.borderRadius, RADIUS_SCALE.md);
  assert.equal(dark.properties.paddingInline, SPACING_SCALE[3]);
  assert.equal(dark.properties.minHeight, 24);
  assert.equal(dark.properties.boxShadow, ELEVATION_TOKENS.dark.sm);
  assert.equal(dark.properties.transitionDuration, 120);
  assert.equal(dark.properties.fontFamily, TYPOGRAPHY_FAMILIES.sans);
  assert.equal(dark.states['focus-visible'].outlineWidth, 2);
  assert.equal(dark.states['focus-visible'].outlineOffset, 2);
  assert.equal(dark.states['focus-visible'].outlineStyle, 'solid');
  assert.equal(dark.states['focus-visible'].outlineColor, COLOR_PALETTES.dark.accent);
  assert.equal(dark.states.hover.backgroundColor, COLOR_PALETTES.dark.accentHover);
  assert.equal(resolveComponentContract(VALID_CONTRACT).theme, 'light');

  const expectError = (contract, code, path) => {
    const result = validateComponentContract(contract);
    assert.equal(result.ok, false, `expected ${code}`);
    assert.equal(result.errors[0].code, code);
    assert.equal(result.errors[0].path, path);
    assert.throws(() => assertComponentContract(contract),
      (error) => error instanceof DesignSystemTokenError && error.code === 'invalid_component_contract' && error.errors[0].code === code);
    return result;
  };

  // Raw colour / raw length / raw time values fail.
  expectError({ name: 'bad', properties: { color: '#ffffff' } }, 'raw_color', 'properties.color');
  expectError({ name: 'bad', properties: { backgroundColor: 'rgb(0, 0, 0)' } }, 'raw_color', 'properties.backgroundColor');
  expectError({ name: 'bad', properties: { paddingInline: '12px' } }, 'raw_value', 'properties.paddingInline');
  expectError({ name: 'bad', properties: { transitionDuration: '180ms' } }, 'raw_value', 'properties.transitionDuration');
  expectError({ name: 'bad', properties: { boxShadow: '0 1px 2px #000' } }, 'raw_value', 'properties.boxShadow');
  expectError({ name: 'bad', properties: { color: 'red' } }, 'raw_value', 'properties.color');
  expectError({ name: 'bad', properties: { color: 42 } }, 'raw_value', 'properties.color');

  // Physical declarations and values fail.
  expectError({ name: 'bad', properties: { marginLeft: 'space.2' } }, 'physical_property', 'properties.marginLeft');
  expectError({ name: 'bad', properties: { textAlign: 'left' } }, 'physical_value', 'properties.textAlign');
  expectError({ name: 'bad', properties: {}, states: { hover: { paddingRight: 'space.2' } } }, 'physical_property', 'states.hover.paddingRight');

  // Unknown and composite token references fail.
  expectError({ name: 'bad', properties: { color: 'color.missing' } }, 'unknown_token', 'properties.color');
  expectError({ name: 'bad', properties: { typography: 'typography.body' } }, 'composite_token', 'properties.typography');

  // Structural failures are reported, never thrown by the validator.
  assert.equal(validateComponentContract(null).ok, false);
  assert.equal(validateComponentContract(null).errors[0].code, 'invalid_contract');
  assert.equal(validateComponentContract({ properties: VALID_CONTRACT.properties }).errors[0].code, 'invalid_name');
  assert.equal(validateComponentContract({ name: 'bad', properties: [] }).errors[0].code, 'invalid_properties');
  assert.equal(validateComponentContract({ name: 'bad', properties: {}, states: null }).errors[0].code, 'invalid_states');

  // Invalid contracts throw with the full error list; resolution refuses them too.
  const invalid = { name: 'bad', properties: { color: '#ffffff', paddingInline: '12px', marginLeft: 'space.2' } };
  const validationWithErrors = validateComponentContract(invalid);
  assert.equal(validationWithErrors.ok, false);
  assert.deepEqual(validationWithErrors.errors.map((issue) => issue.path), ['properties.color', 'properties.marginLeft', 'properties.paddingInline']);
  assert.deepEqual(validationWithErrors.errors.map((issue) => issue.code), ['raw_color', 'physical_property', 'raw_value']);
  assert.throws(() => resolveComponentContract(invalid), (error) => error.code === 'invalid_component_contract' && error.errors.length === 3);
  assert.throws(() => resolveComponentContract(VALID_CONTRACT, { theme: 'sepia' }), (error) => error.code === 'unknown_theme');
});

test('composite design-system audit reports every contract family as green', () => {
  const audit = auditDesignSystem();
  assert.equal(audit.format, DESIGN_SYSTEM_AUDIT_FORMAT);
  assert.equal(audit.ok, true);
  assert.deepEqual(audit.themes, ['light', 'dark']);
  assert.equal(audit.tokens.typographySteps, 7);
  assert.equal(audit.tokens.spacingSteps, Object.keys(SPACING_SCALE).length);
  assert.equal(audit.tokens.radiusSteps, Object.keys(RADIUS_SCALE).length);
  assert.equal(audit.tokens.motionDurations, Object.keys(MOTION_DURATIONS).length);
  assert.equal(audit.tokens.statuses, 9);
  assert.equal(audit.tokens.contrastPairs, CONTRAST_PAIRS.length);
  assert.equal(audit.tokens.rtlMappings, Object.keys(RTL_PROPERTY_MAP).length);
  assert.equal(audit.contrast.ok, true);
  assert.equal(audit.contrast.passed, audit.contrast.total);
  assert.deepEqual(audit.contrast.failed, []);
  assert.equal(audit.status.ok, true);
  assert.equal(audit.status.total, 9);
  assert.equal(audit.status.allHaveLabelAndIcon, true);
  assert.deepEqual(audit.status.failures, []);
  assert.equal(audit.touch.ok, true);
  assert.equal(audit.touch.minimum, 24);
  assert.equal(audit.touch.advisory, 44);
  assert.equal(audit.motion.ok, true);
  assert.equal(audit.motion.durationKeys, 5);
  assert.equal(audit.rtl.ok, true);

  // Every required contrast family is present in the declared pair catalogue.
  assert.ok(CONTRAST_PAIRS.length >= 150);
  assert.ok(CONTRAST_PAIRS.every((pair) => pair.id && DESIGN_SYSTEM_THEMES.includes(pair.theme)));
  assert.ok(CONTRAST_PAIRS.every((pair) => CONTRAST_KINDS.includes(pair.kind)));
  for (const kind of ['text', 'nonText']) {
    for (const theme of DESIGN_SYSTEM_THEMES) {
      assert.ok(CONTRAST_PAIRS.some((pair) => pair.theme === theme && pair.kind === kind), `${theme}.${kind}`);
    }
  }
  for (const theme of DESIGN_SYSTEM_THEMES) {
    for (const key of STATUS_KEYS) {
      assert.ok(CONTRAST_PAIRS.some((pair) => pair.theme === theme && pair.foreground === `status.${key}.foreground`));
    }
  }
});
