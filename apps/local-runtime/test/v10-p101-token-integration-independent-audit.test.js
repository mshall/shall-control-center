// V10 P1-01 / H05 — SW-422 independent audit of the SW-406 token integration.
//
// This file is READ-ONLY with respect to product code. It does not import or run
// any SW-406 assertion helper as the source of truth: expectations are derived
// from the frozen DESIGN_TOKENS core (designSystemTokens.js) and the generated
// bridge (designTokenCss.js), then the measured values are compared with the
// claims recorded by SW-406 (docs/implementation/workstreams/
// v10-p101-token-integration.md + reports/evidence/v10-p101-token-integration-w406-2026-12-23.json).
//
// What this audit checks independently:
//   static (always runs):
//     - generated bridge embedded in v3-style.css is byte-identical to the fresh
//       generator output; sha256/digest/length match the generator manifest;
//     - custom-property census (bridge variables + legacy aliases);
//     - borderControl token defined in the bridge for light+dark;
//     - 9 token statuses: CSS class rules consume the right --shall-status-* vars,
//       generated label/icon values equal STATUS_SEMANTICS, per-state glyph rules
//       exist and are distinct, the old shared ::before dot is gone;
//     - 0 physical directional declarations (margin/padding/border/left/right/
//       text-align left|right) and 3 remaining [dir=rtl] rules (+3 SW-610 RTL drawer
//       mirror rules; 6 total); plus a broader
//       residual observation for physical `inset:` shorthand / translateX that
//       the W387 lexical regex does not count;
//     - raw-hex baseline (W387-F8 residual), typography residual (W387-F6), the
//       two out-of-contract themes (W387-F7);
//     - frozen token self-audit + contrast audit, plus an independent WCAG
//       contrast computation for text/status/focus pairs (own implementation).
//   live (opt-in, real Chromium, temp runtime, loopback IdP):
//     - all applicable generated --shall-* variables computed on documentElement
//       equal generator manifest values, in light and dark, plus the 11
//       reduced-motion variable values in a prefers-reduced-motion context;
//     - 18/18 palette roles (incl. borderControl) match DESIGN_TOKENS;
//     - all 9 statuses in a CSS probe: foreground/background/border equal
//       STATUS_COLORS for the active theme + per-state glyph is non-empty/distinct;
//       real rendered badges carry data-status, STATUS_SEMANTICS label and icon;
//     - sampled computed spacing/radius on the frozen scales; motion durations and
//       easings on the frozen scales (from computed transitions);
//     - real focus-visible ring equals focusRing(theme);
//     - live WCAG contrast from computed colors of body text and rendered badges;
//     - real RTL switch (settings Language -> Arabic): dir=rtl, sidebar border
//       mirrors, conversation-list logical padding mirrors;
//     - touch: routing-tester localOnly wrapping label >= 24px, 0 sampled effective
//       targets below 24px;
//     - negative control: deliberately wrong #00ff00 colour and 44x22px target are
//       caught by the comparators; positive controls are not flagged;
//     - compare every headline measurement against the SW-406 claims.
//
// Run explicitly (real Chromium):
//
//   SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT=1 \
//   SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT_EVIDENCE=reports/evidence/v10-p101-token-integration-independent-audit-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js
//
// Default `npm test` runs only the static test; the live test is skipped unless
// the env gate above is set.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import {
  DESIGN_TOKENS,
  DESIGN_SYSTEM_FORMAT,
  DESIGN_SYSTEM_THEMES,
  STATUS_SEMANTICS,
  STATUS_COLORS,
  auditDesignSystem,
  auditDesignSystemContrast,
  focusRing,
  evaluateTouchTarget,
} from '../../../packages/shall-product/src/designSystemTokens.js';
import { generateDesignTokenCss, verifyDesignTokenCssArtifact } from '../../../packages/shall-product/src/designTokenCss.js';

const RUN_LIVE = process.env.SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CSS_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const CLIENT_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const W406_EVIDENCE_PATH = resolve(REPO_ROOT, 'reports/evidence/v10-p101-token-integration-w406-2026-12-23.json');
const W406_DOC_PATH = resolve(REPO_ROOT, 'docs/implementation/workstreams/v10-p101-token-integration.md');
const THEMES = ['light', 'dark'];

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in independent token-integration audit: set SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

// ---------------------------------------------------------------------------
// Frozen-token-derived expectations (no SW-406 assertion file is consulted)
// ---------------------------------------------------------------------------
const PALETTE_VAR_BY_ROLE = {
  bg: '--shall-color-bg',
  surface: '--shall-color-surface',
  surface2: '--shall-color-surface-2',
  surface3: '--shall-color-surface-3',
  text: '--shall-color-text',
  muted: '--shall-color-muted',
  line: '--shall-color-line',
  lineStrong: '--shall-color-line-strong',
  borderControl: '--shall-color-border-control',
  accent: '--shall-color-accent',
  accentHover: '--shall-color-accent-hover',
  accentInk: '--shall-color-accent-ink',
  accentSoft: '--shall-color-accent-soft',
  warm: '--shall-color-warm',
  green: '--shall-color-green',
  red: '--shall-color-red',
  orange: '--shall-color-orange',
  blue: '--shall-color-blue',
};

// VANTHOR-UI-BRAND (d7ed0561) re-points 15 colour/focus tokens through the
// approved :root override block in v3-style.css (same generated token names;
// no parallel token system). These are the effective theme values; every other
// generated --shall-* variable stays byte-equal to the generator manifest.
const VANTHOR_BRAND_TOKENS = Object.freeze({
  light: Object.freeze({
    '--shall-color-bg': '#F4F3EF',
    '--shall-color-surface': '#DADCE5',
    '--shall-color-surface-2': 'color-mix(in srgb, #DADCE5 88%, #141614)',
    '--shall-color-surface-3': 'color-mix(in srgb, #DADCE5 78%, #141614)',
    '--shall-color-text': '#141614',
    '--shall-color-muted': '#292B32',
    '--shall-color-line': 'color-mix(in srgb, #292B32 20%, #F4F3EF)',
    '--shall-color-line-strong': 'color-mix(in srgb, #292B32 42%, #F4F3EF)',
    '--shall-color-border-control': '#292B32',
    '--shall-color-accent': '#141614',
    '--shall-color-accent-hover': '#292B32',
    '--shall-color-accent-ink': '#F4F3EF',
    '--shall-color-accent-soft': '#DADCE5',
    '--shall-focus-color': '#141614',
    '--shall-focus-ring': '2px solid #141614',
  }),
  dark: Object.freeze({
    '--shall-color-bg': '#141614',
    '--shall-color-surface': '#292B32',
    '--shall-color-surface-2': 'color-mix(in srgb, #292B32 88%, #DADCE5)',
    '--shall-color-surface-3': 'color-mix(in srgb, #292B32 78%, #DADCE5)',
    '--shall-color-text': '#F4F3EF',
    '--shall-color-muted': '#DADCE5',
    '--shall-color-line': 'color-mix(in srgb, #DADCE5 20%, #292B32)',
    '--shall-color-line-strong': 'color-mix(in srgb, #DADCE5 45%, #292B32)',
    '--shall-color-border-control': '#DADCE5',
    '--shall-color-accent': '#F4F3EF',
    '--shall-color-accent-hover': '#DADCE5',
    '--shall-color-accent-ink': '#141614',
    '--shall-color-accent-soft': '#292B32',
    '--shall-focus-color': '#F4F3EF',
    '--shall-focus-ring': '2px solid #F4F3EF',
  }),
});
const VANTHOR_BRAND_ROLES = Object.freeze({
  bg: 'bg', surface: 'surface', surface2: 'surface2', surface3: 'surface3',
  text: 'text', muted: 'muted', line: 'line', lineStrong: 'lineStrong',
  borderControl: 'borderControl', accent: 'accent', accentHover: 'accentHover',
  accentInk: 'accentInk', accentSoft: 'accentSoft',
});
const normCss = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
function effectiveThemeColor(theme, role) {
  const cssVar = PALETTE_VAR_BY_ROLE[role];
  const override = VANTHOR_BRAND_TOKENS[theme][cssVar];
  return override === undefined ? DESIGN_TOKENS.colors[theme][role] : override;
}
function effectiveThemeColorHex(theme, role) {
  // The two color-mix() roles used by computed-colour checks (line, lineStrong)
  // resolve to these browser-computed 8-bit values in Chromium.
  const resolved = theme === 'light'
    ? { line: '#cbcbc9', lineStrong: '#9f9fa0' }
    : { line: '#4c4e56', lineStrong: '#797b83' };
  const value = effectiveThemeColor(theme, role);
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  return resolved[role] ?? value;
}

// Token key -> CSS class the client emits (category names kept from before SW-406)
// plus the generated variable slug.
const STATUS_CSS = {
  in_progress: { classes: ['.st-in_progress'], slug: 'in-progress' },
  done: { classes: ['.st-done'], slug: 'done' },
  blocked: { classes: ['.st-blocked'], slug: 'blocked' },
  pending: { classes: ['.st-pending'], slug: 'pending' },
  needs_action: { classes: ['.st-action_required', '.st-needs_action'], slug: 'needs-action' },
  paused: { classes: ['.st-paused'], slug: 'paused' },
  failed: { classes: ['.st-failed'], slug: 'failed' },
  cancelled: { classes: ['.st-cancelled'], slug: 'cancelled' },
  verifying: { classes: ['.st-verifying'], slug: 'verifying' },
};
const STATUS_CLASS_BY_KEY = Object.fromEntries(Object.entries(STATUS_CSS).map(([key, value]) => [key, value.classes[0].slice(1)]));

const SPACING_BY_VALUE = new Map(Object.entries(DESIGN_TOKENS.spacing).map(([key, value]) => [Number(value), `spacing.${key}`]));
const RADIUS_BY_VALUE = new Map(Object.entries(DESIGN_TOKENS.radius).map(([key, value]) => [Number(value), `radius.${key}`]));
const TOKEN_EASINGS = Object.values(DESIGN_TOKENS.motion.easing).map((value) => String(value).replace(/\s+/g, ' ').trim());
const TOKEN_DURATIONS = Object.values(DESIGN_TOKENS.motion.duration).map(Number);

const SPACING_SELECTORS = [
  '.card', '.btn', '.btn.small', '.btn.primary', '.input', '.composer', '.sidebar', '.topbar', '.view', '.status',
  '.queue-tray', '.queue-row', '.view-title-row', '.primary-tabs', '.primary-tab', '.help-dialog', '.help-search-input',
  '.help-nav-item', '#v7stop-request-btn', '.v7stop-form', '.v7-fieldset', '#v3-settings-v7-controls .v7-row', '.toast',
];

// ---------------------------------------------------------------------------
// Shared measurement helpers
// ---------------------------------------------------------------------------
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
function hexOccurrences(text) {
  const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;
  const out = [];
  for (const match of text.matchAll(HEX)) {
    out.push({ value: match[0], normalized: match[0].toLowerCase(), line: text.slice(0, match.index).split('\n').length });
  }
  return out;
}
function summarizeHex(list) {
  return {
    occurrences: list.length,
    unique: new Set(list.map((item) => item.normalized)).size,
    lines: new Set(list.map((item) => item.line)).size,
  };
}
function rgbToHex(value) {
  const m = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:[,\s/]+([0-9.]+))?\s*\)$/i.exec(String(value || '').trim());
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : Number.parseFloat(m[4]);
  if (Number.isFinite(alpha) && alpha < 1) return null;
  const toHex = (v) => Number.parseFloat(v).toString(16).padStart(2, '0');
  return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
}
function compareColor(observed, expectedHex) {
  const observedHex = rgbToHex(observed);
  const expected = String(expectedHex || '').toLowerCase();
  return { observed: observed ?? null, observedHex, expectedHex: expected, match: observedHex === expected };
}
function pxValues(value) {
  return (String(value || '').match(/-?\d*\.?\d+px/g) || []).map((token) => Number.parseFloat(token));
}
function durationMs(value) {
  return (String(value || '').match(/(?:\d+(?:\.\d+)?|\.\d+)(?:ms|s)\b/g) || []).map((token) => (token.endsWith('ms') ? Number.parseFloat(token) : Number.parseFloat(token) * 1000));
}
const normalizeText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

// Independent WCAG relative-luminance / contrast implementation (not the frozen
// evaluateWcagContrast helper) so the contrast claim is checked twice.
function relativeLuminanceHex(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}
function contrastRatioHex(a, b) {
  const la = relativeLuminanceHex(a);
  const lb = relativeLuminanceHex(b);
  if (la === null || lb === null) return null;
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}
function contrastRatioRgb(fg, bg) {
  return contrastRatioHex(rgbToHex(fg), rgbToHex(bg));
}

// ---------------------------------------------------------------------------
// Static audit
// ---------------------------------------------------------------------------
function extractBridgeRaw(css) {
  const begin = css.indexOf('/* ===== BEGIN GENERATED design-token bridge');
  const end = css.indexOf('/* ===== END GENERATED design-token bridge');
  assert.ok(begin >= 0, 'v3-style.css has the generated bridge BEGIN marker');
  assert.ok(end > begin, 'v3-style.css has the generated bridge END marker after BEGIN');
  const afterBegin = css.indexOf('*/', begin) + 2;
  return css.slice(afterBegin, end);
}

function buildStaticAudit() {
  const css = readFileSync(CSS_PATH, 'utf8');
  const client = readFileSync(CLIENT_PATH, 'utf8');
  const artifact = generateDesignTokenCss();
  const verification = verifyDesignTokenCssArtifact(artifact);
  const manifest = artifact.manifest;

  // --- generated bridge identity -----------------------------------------
  const bridgeRaw = extractBridgeRaw(css);
  const embeddedEqualsGeneratorBytes = bridgeRaw === '\n' + artifact.css + '\n';
  const embeddedCss = embeddedEqualsGeneratorBytes ? bridgeRaw.slice(1, -1) : bridgeRaw.trim();
  const shaEmbedded = sha256(embeddedCss);
  const bridgeVarNames = new Set([...embeddedCss.matchAll(/--[a-zA-Z0-9-]+\s*:/g)].map((m) => m[0].replace(/\s*:$/, '')));
  const manifestVarNames = new Set(manifest.entries.map((entry) => entry.name));

  // --- custom-property census --------------------------------------------
  const allVarNames = [...new Set([...css.matchAll(/--[a-zA-Z0-9-]+\s*:/g)].map((m) => m[0].replace(/\s*:$/, '')))].sort();
  const legacyVarNames = allVarNames.filter((name) => !bridgeVarNames.has(name));
  const shallRefs = [...new Set([...css.matchAll(/var\(\s*(--shall-[a-zA-Z0-9-]+)/g)].map((m) => m[1]))].sort();
  const undefinedShallRefs = shallRefs.filter((name) => !allVarNames.includes(name));

  // --- borderControl (W387-F1) --------------------------------------------
  const themeValue = (theme, name) => manifest.entries.find((entry) => entry.block === 'theme' && entry.theme === theme && entry.name === name)?.value ?? null;
  const baseValue = (name) => manifest.entries.find((entry) => entry.block === 'base' && entry.name === name)?.value ?? null;
  const borderControl = {
    cssVariable: '--shall-color-border-control',
    declaredInBridge: bridgeVarNames.has('--shall-color-border-control'),
    light: {
      expected: DESIGN_TOKENS.colors.light.borderControl,
      observed: themeValue('light', '--shall-color-border-control'),
    },
    dark: {
      expected: DESIGN_TOKENS.colors.dark.borderControl,
      observed: themeValue('dark', '--shall-color-border-control'),
    },
  };
  borderControl.light.match = borderControl.light.observed === borderControl.light.expected;
  borderControl.dark.match = borderControl.dark.observed === borderControl.dark.expected;

  // --- status contract static --------------------------------------------
  const statuses = {};
  for (const [key, semantics] of Object.entries(STATUS_SEMANTICS)) {
    const cssInfo = STATUS_CSS[key];
    assert.ok(cssInfo, `STATUS_CSS maps token key ${key}`);
    const slug = cssInfo.slug;
    const fgVar = `--shall-status-${slug}-foreground`;
    const bgVar = `--shall-status-${slug}-background`;
    const borderVar = `--shall-status-${slug}-border`;
    const classRules = cssInfo.classes.map((className) => ({
      className,
      present: new RegExp(`(?:^|[,\\s])${className.replace('.', '\\.')}\\s*[,{]`, 'm').test(css),
    }));
    const classLineRe = new RegExp(`^\\${cssInfo.classes[0]}\\s*[,{]`);
    const classBlock = css.split('\n').find((line) => classLineRe.test(line)) || '';
    const labelManifest = baseValue(`--shall-status-${slug}-label`);
    const iconManifest = baseValue(`--shall-status-${slug}-icon`);
    const iconRuleRe = new RegExp(`\\.status-icon\\[data-icon="${semantics.icon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\]::before\\s*\\{\\s*content:\\s*([^;]+);`);
    const iconRule = iconRuleRe.exec(css);
    statuses[key] = {
      slug, classes: cssInfo.classes, classRules,
      cssUses: { foreground: classBlock.includes(`var(${fgVar})`), background: classBlock.includes(`var(${bgVar})`), border: classBlock.includes(`var(${borderVar})`) },
      varsDefined: [fgVar, bgVar, borderVar].map((name) => ({ name, defined: allVarNames.includes(name) })),
      label: { semantics: semantics.label, generated: labelManifest === null ? null : JSON.parse(labelManifest), match: labelManifest !== null && JSON.parse(labelManifest) === semantics.label },
      icon: { semantics: semantics.icon, generated: iconManifest === null ? null : JSON.parse(iconManifest), match: iconManifest !== null && JSON.parse(iconManifest) === semantics.icon },
      glyph: { rulePresent: Boolean(iconRule), content: iconRule ? iconRule[1].trim() : null },
      colors: Object.fromEntries(THEMES.map((theme) => [theme, {
        expected: STATUS_COLORS[theme][key],
        generated: { foreground: themeValue(theme, fgVar), background: themeValue(theme, bgVar), border: themeValue(theme, borderVar) },
        match: themeValue(theme, fgVar) === STATUS_COLORS[theme][key].foreground
          && themeValue(theme, bgVar) === STATUS_COLORS[theme][key].background
          && themeValue(theme, borderVar) === STATUS_COLORS[theme][key].border,
      }])),
    };
  }
  const glyphContents = Object.values(statuses).map((entry) => entry.glyph.content);
  const statusStatic = {
    keys: Object.keys(statuses),
    count: Object.keys(statuses).length,
    statuses,
    glyphsDistinct: new Set(glyphContents.filter((value) => value && value !== 'none')).size === Object.keys(statuses).length,
    glyphsNonEmpty: glyphContents.every((value) => value && value !== 'none'),
    sharedDotAbsent: !/\.status::before/.test(css) && !/\.st-[a-z_]+::before/.test(css),
    allClassRulesPresent: Object.values(statuses).every((entry) => entry.classRules.every((rule) => rule.present)),
    allCssUsesCorrectVars: Object.values(statuses).every((entry) => entry.cssUses.foreground && entry.cssUses.background && entry.cssUses.border),
    allVarsDefined: Object.values(statuses).every((entry) => entry.varsDefined.every((v) => v.defined)),
    allGeneratedColorsMatch: Object.values(statuses).every((entry) => THEMES.every((theme) => entry.colors[theme].match)),
    allLabelsIconsMatch: Object.values(statuses).every((entry) => entry.label.match && entry.icon.match),
  };

  // --- RTL / logical properties (W387-F4) --------------------------------
  const physical = {
    marginLeftRightDeclarations: (css.match(/(?<![-\w])margin-(?:left|right)\s*:/g) || []).length,
    paddingLeftRightDeclarations: (css.match(/(?<![-\w])padding-(?:left|right)\s*:/g) || []).length,
    borderLeftRightDeclarations: (css.match(/(?<![-\w])border-(?:left|right)(?:-[a-z]+)?\s*:/g) || []).length,
    leftRightDeclarations: (css.match(/(?<![-\w])(?:left|right)\s*:/g) || []).length,
    textAlignLeftRightDeclarations: (css.match(/text-align\s*:\s*(?:left|right)\b/g) || []).length,
  };
  const physicalTotal = physical.marginLeftRightDeclarations + physical.paddingLeftRightDeclarations
    + physical.borderLeftRightDeclarations + physical.leftRightDeclarations;
  const rtlSelectorLines = [...new Set((css.match(/[^\n]*\[dir=["']?rtl["']?\][^\n]*/g) || []).map((line) => line.trim().split('{')[0].trim()))];
  // Broader residual scan: physical `inset:` shorthand with >1 value and translateX.
  const physicalInsetResidual = [];
  css.split('\n').forEach((line, index) => {
    if (/inset\s*:\s*[^;]+;/.test(line) && !/inset-(?:inline|block)/.test(line)) {
      const value = /inset\s*:\s*([^;]+);/.exec(line)[1].trim();
      if (value.split(/\s+/).length > 1) physicalInsetResidual.push({ line: index + 1, value, excerpt: line.trim().slice(0, 180) });
    }
  });
  const translateXCount = (css.match(/translateX\(/g) || []).length;
  const rtl = {
    selectorCount: (css.match(/\[dir=["']?rtl["']?\]/g) || []).length,
    selectors: rtlSelectorLines,
    physical,
    physicalPropertyDeclarationTotal: physicalTotal,
    logicalMarginPaddingMentions: (css.match(/(?:margin|padding)-(?:inline|block)-(?:start|end)\b/g) || []).length,
    broaderResidual: {
      note: 'the W387 physical regex covers margin/padding/border left|right, left|right: and text-align left|right; physical shorthand inset and translateX are counted separately here and are not part of the 0 claim',
      physicalInsetValues: physicalInsetResidual,
      translateXCount,
    },
  };

  // --- motion (W387-F5) ---------------------------------------------------
  const transitionDeclarations = [...new Set((css.match(/transition\s*:[^;]+;/g) || []).map((text) => text.replace(/\s+/g, ' ').trim()))].sort();
  const durationsInTransitions = [];
  for (const text of transitionDeclarations) {
    for (const token of text.match(/(?:\d+(?:\.\d+)?|\.\d+)(?:ms|s)\b/g) || []) {
      durationsInTransitions.push(token.endsWith('ms') ? Number.parseFloat(token) : Number.parseFloat(token) * 1000);
    }
  }
  const motion = {
    transitionDeclarations: transitionDeclarations.length,
    nonNoneTransitions: transitionDeclarations.filter((text) => !/^transition:\s*none\b/.test(text)).length,
    literalDurationsMs: [...new Set(durationsInTransitions)].sort((a, b) => a - b),
    offScaleDurationsMs: [...new Set(durationsInTransitions)].filter((value) => !TOKEN_DURATIONS.includes(value)),
    transitionsUsingMotionVars: transitionDeclarations.filter((text) => text.includes('var(--shall-motion-')).length,
    tokenDurationsMs: TOKEN_DURATIONS,
  };

  // --- raw hex (W387-F8) --------------------------------------------------
  const cssHex = hexOccurrences(css);
  const cssLines = css.split('\n');
  const firstBaseRule = cssLines.findIndex((line) => line.trimStart().startsWith('* {'));
  const inTheme = cssHex.filter((item) => item.line <= firstBaseRule + 1);
  const outside = cssHex.filter((item) => item.line > firstBaseRule + 1);
  const clientHex = hexOccurrences(client);
  const rawHex = {
    css: {
      ...summarizeHex(cssHex),
      inThemeBlocks: inTheme.length,
      inThemeBlocksUnique: new Set(inTheme.map((item) => item.normalized)).size,
      outsideThemeBlocks: outside.length,
      outsideThemeBlocksUnique: new Set(outside.map((item) => item.normalized)).size,
      outsideThemeBlockLines: new Set(outside.map((item) => item.line)).size,
      topOutsideThemeBlockColors: [...new Set(outside.map((item) => item.normalized))].slice(0, 40),
    },
    client: summarizeHex(clientHex),
  };

  // --- typography residual (W387-F6) -------------------------------------
  const bodyRule = /\nbody \{([^}]*)\}/.exec(css)?.[1] || '';
  const headingRule = /\.view-title-row h2 \{([^}]*)\}/.exec(css)?.[1] || '';
  const literalFontSizes = [...new Set((css.match(/font-size:\s*[\d.]+px/g) || []).map((text) => text.replace(/\s+/g, ' ')))];
  const typography = {
    bodyRuleUsesTokenFamily: bodyRule.includes('var(--shall-typography-family-sans)'),
    bodyRuleUsesTokenSize: bodyRule.includes('var(--shall-typography-body-font-size)'),
    bodyRuleUsesTokenLineHeight: bodyRule.includes('var(--shall-typography-body-line-height)'),
    headingRuleUsesTokenSize: headingRule.includes('var(--shall-typography-heading-font-size)'),
    headingRuleUsesTokenLineHeight: headingRule.includes('var(--shall-typography-heading-line-height)'),
    headingFamilyIsGeorgiaLiteral: /Georgia/.test(headingRule),
    frozenFamilies: Object.keys(DESIGN_TOKENS.typography.family),
    georgiaInFrozenFamilies: Object.values(DESIGN_TOKENS.typography.family).some((family) => /Georgia/i.test(family)),
    literalFontSizes: literalFontSizes.length,
    literalFontSizeExamples: literalFontSizes.filter((text) => /12\.5px|11\.5px|10\.5px/.test(text)),
  };

  // --- out-of-contract themes (W387-F7) ----------------------------------
  const extraThemes = [...new Set([...css.matchAll(/\[data-theme=["'](midnight|high-contrast)["']\]/g)].map((m) => m[1]))].sort();
  const themes = {
    frozenThemes: DESIGN_SYSTEM_THEMES,
    extraThemesWithoutFrozenTokens: extraThemes,
    midnightSelectorPresent: /\[data-theme=["']midnight["']\]/.test(css),
    highContrastSelectorPresent: /\[data-theme=["']high-contrast["']\]/.test(css),
    clientExposesMidnight: client.includes('midnight'),
    clientExposesHighContrast: client.includes('high-contrast'),
  };

  // --- variable groups ----------------------------------------------------
  const cssVarGroups = {
    spacing: allVarNames.filter((name) => /^--(?:shall-)?space/.test(name)),
    focus: allVarNames.filter((name) => /^--(?:shall-)?focus/.test(name)),
    motion: allVarNames.filter((name) => /^--(?:shall-)?motion/.test(name)),
    touch: allVarNames.filter((name) => /^--(?:shall-)?touch/.test(name)),
  };

  // --- frozen module self-audit + contrast -------------------------------
  const tokenSelfAudit = auditDesignSystem();
  const contrastAudit = auditDesignSystemContrast();

  // --- independent contrast (own WCAG math) ------------------------------
  const independentContrast = {};
  for (const theme of THEMES) {
    const colors = DESIGN_TOKENS.colors[theme];
    const statusRows = Object.entries(STATUS_COLORS[theme]).map(([key, status]) => ({
      key,
      foreground: status.foreground,
      background: status.background,
      border: status.border,
      ratio: contrastRatioHex(status.foreground, status.background),
    }));
    const focus = focusRing(theme);
    independentContrast[theme] = {
      textOnBg: contrastRatioHex(colors.text, colors.bg),
      mutedOnBg: contrastRatioHex(colors.muted, colors.bg),
      accentInkOnAccent: contrastRatioHex(colors.accentInk, colors.accent),
      focusColorOnBg: contrastRatioHex(focus.color, colors.bg),
      statusText: statusRows,
      statusMinRatio: Math.min(...statusRows.map((row) => row.ratio)),
      statusBorderOnBgMinRatio: Math.min(...statusRows.map((row) => contrastRatioHex(row.border, DESIGN_TOKENS.colors[theme].bg))),
    };
    independentContrast[theme].textPassesAA = independentContrast[theme].textOnBg >= 4.5;
    independentContrast[theme].mutedPassesAA = independentContrast[theme].mutedOnBg >= 4.5;
    independentContrast[theme].accentInkPassesAA = independentContrast[theme].accentInkOnAccent >= 4.5;
    independentContrast[theme].statusTextPassesAA = independentContrast[theme].statusMinRatio >= 4.5;
    independentContrast[theme].focusNonTextPasses = independentContrast[theme].focusColorOnBg >= 3;
  }

  return {
    cssFile: 'apps/local-runtime/src/v3-style.css',
    clientFile: 'apps/local-runtime/src/v3-client.js',
    generator: 'packages/shall-product/src/designTokenCss.js',
    sourceFingerprint: {
      v3StyleCss: { sha256: sha256(css), chars: css.length },
      v3ClientJs: { sha256: sha256(client), chars: client.length },
      designSystemTokensSha256: sha256(readFileSync(resolve(REPO_ROOT, 'packages/shall-product/src/designSystemTokens.js'), 'utf8')),
      designTokenCssSha256: sha256(readFileSync(resolve(REPO_ROOT, 'packages/shall-product/src/designTokenCss.js'), 'utf8')),
    },
    bridge: {
      generatorCssChars: artifact.css.length,
      embeddedRawChars: bridgeRaw.length,
      embeddedEqualsGeneratorBytes,
      sha256Embedded: shaEmbedded,
      manifestCssSha256: manifest.cssSha256,
      hashMatchesManifest: shaEmbedded === manifest.cssSha256,
      digest: artifact.digest,
      digestAlgorithm: artifact.digestAlgorithm,
      artifactVerificationOk: verification.ok === true && verification.issues.length === 0,
      manifestCounts: manifest.counts,
      generatorVersion: artifact.version,
      format: artifact.format,
      embeddedStatuses: manifest.counts.statuses,
    },
    customProperties: {
      count: allVarNames.length,
      bridgeVariables: manifest.entries.length ? manifestVarNames.size : 0,
      embeddedBridgeVariables: bridgeVarNames.size,
      legacyVariables: legacyVarNames.length,
      legacyVariableNames: legacyVarNames,
      shallRefs: shallRefs.length,
      undefinedShallRefs,
      spacing: cssVarGroups.spacing.length,
      focus: cssVarGroups.focus.length,
      motion: cssVarGroups.motion.length,
      touch: cssVarGroups.touch.length,
      touchNames: cssVarGroups.touch,
      includesBorderControl: allVarNames.includes('--shall-color-border-control'),
      includesSpace4: allVarNames.includes('--shall-space-4'),
      includesFocusRing: allVarNames.includes('--shall-focus-ring'),
      includesMotionFast: allVarNames.includes('--shall-motion-duration-fast'),
      includesTouchMinimum: allVarNames.includes('--shall-touch-minimum'),
    },
    borderControl,
    status: statusStatic,
    rtl,
    motion,
    rawHex,
    typography,
    themes,
    tokenSelfAudit: { ok: tokenSelfAudit.ok, contrast: tokenSelfAudit.contrast, status: tokenSelfAudit.status, touch: tokenSelfAudit.touch, motion: tokenSelfAudit.motion, rtl: tokenSelfAudit.rtl, tokens: tokenSelfAudit.tokens },
    contrastAudit: { ok: contrastAudit.ok, total: contrastAudit.total, passed: contrastAudit.passed, failedCount: contrastAudit.failedCount },
    independentContrast,
  };
}

// ---------------------------------------------------------------------------
// Static test — always runs (no browser, no env gate)
// ---------------------------------------------------------------------------
test('SW-422 independent audit (static) — generated bridge hash, 166 props, borderControl, 9 statuses, logical RTL, motion, F6/F7/F8 residuals', () => {
  const audit = buildStaticAudit();

  // Frozen token core is clean and the format is the one under audit.
  assert.equal(DESIGN_SYSTEM_FORMAT, 'shall-design-system-tokens-v1');
  assert.equal(Object.isFrozen(DESIGN_TOKENS), true);
  assert.equal(audit.tokenSelfAudit.ok, true);
  assert.equal(audit.contrastAudit.ok, true);
  assert.equal(audit.contrastAudit.total, 152);
  assert.equal(audit.contrastAudit.passed, 152);
  assert.equal(audit.contrastAudit.failedCount, 0);

  // --- F1: generated bridge is the generator output, not a hand copy ------
  assert.equal(audit.bridge.artifactVerificationOk, true, 'fresh generator artifact self-verifies');
  assert.equal(audit.bridge.embeddedEqualsGeneratorBytes, true, 'embedded bridge must equal generator output (raw block: newline + css + newline)');
  assert.equal(audit.bridge.hashMatchesManifest, true, 'sha256(embedded css) equals generator manifest cssSha256');
  assert.equal(audit.bridge.generatorCssChars, 9123, 'generator output length as claimed by w406');
  assert.equal(audit.bridge.sha256Embedded, 'b80ff02d08b7e7cd92b5a4d67aa736bf84bbe42982f30da445b7f0d2aebe6e44', 'w406 claimed cssSha256');
  assert.equal(audit.bridge.digest, 'ad9712977bc07f045d91fe0598d4e9fde7d8df53064aa969245a24327f8171ea', 'w406 claimed digest');
  assert.equal(audit.bridge.manifestCounts.variables, 144);
  assert.equal(audit.bridge.manifestCounts.entries, 204);
  assert.equal(audit.bridge.manifestCounts.tokenLeaves, 186);
  assert.equal(audit.bridge.manifestCounts.derivedEntries, 7);
  assert.equal(audit.bridge.manifestCounts.reducedMotionEntries, 11);
  assert.equal(audit.bridge.manifestCounts.statuses, 9);

  // --- custom-property census: 166 = 144 generated + 22 legacy aliases -----
  assert.equal(audit.customProperties.count, 166, 'w406 claimed 166 custom properties');
  assert.equal(audit.customProperties.bridgeVariables, 144, 'manifest variables');
  assert.equal(audit.customProperties.embeddedBridgeVariables, 144, 'embedded bridge defines the same 144 variables');
  assert.equal(audit.customProperties.legacyVariables, 22, 'legacy alias count (166 - 144)');
  assert.equal(audit.customProperties.count, audit.customProperties.bridgeVariables + audit.customProperties.legacyVariables);
  assert.deepEqual(audit.customProperties.undefinedShallRefs, [], 'every var(--shall-*) reference resolves to a defined property');
  assert.equal(audit.customProperties.spacing, 11);
  assert.equal(audit.customProperties.focus, 8);
  assert.equal(audit.customProperties.motion, 11);
  assert.equal(audit.customProperties.touch, 2);
  assert.equal(audit.customProperties.includesBorderControl, true);
  assert.equal(audit.customProperties.includesSpace4, true);
  assert.equal(audit.customProperties.includesFocusRing, true);
  assert.equal(audit.customProperties.includesMotionFast, true);
  assert.equal(audit.customProperties.includesTouchMinimum, true);
  assert.deepEqual(audit.customProperties.touchNames, ['--shall-touch-advisory', '--shall-touch-minimum']);

  // --- borderControl present for both frozen themes ------------------------
  assert.equal(audit.borderControl.declaredInBridge, true);
  assert.equal(audit.borderControl.light.match, true, 'borderControl light equals the frozen token');
  assert.equal(audit.borderControl.dark.match, true, 'borderControl dark equals the frozen token');
  assert.equal(audit.borderControl.light.observed, DESIGN_TOKENS.colors.light.borderControl);
  assert.equal(audit.borderControl.dark.observed, DESIGN_TOKENS.colors.dark.borderControl);

  // --- statuses: 9 states, 3 vars each, semantics label + icon, glyphs -----
  assert.equal(audit.status.count, 9);
  assert.deepEqual(audit.status.keys.sort(), Object.keys(STATUS_SEMANTICS).sort());
  assert.equal(audit.status.allClassRulesPresent, true, 'all 9 status classes have CSS rules');
  assert.equal(audit.status.allCssUsesCorrectVars, true, 'status rules consume the --shall-status-* vars of their own state');
  assert.equal(audit.status.allVarsDefined, true);
  assert.equal(audit.status.allGeneratedColorsMatch, true, 'generated status fg/bg/border equals STATUS_COLORS in both themes');
  assert.equal(audit.status.allLabelsIconsMatch, true, 'generated status labels/icons equal STATUS_SEMANTICS');
  assert.equal(audit.status.glyphsNonEmpty, true);
  assert.equal(audit.status.glyphsDistinct, true, '9 distinct per-state glyph rules');
  assert.equal(audit.status.sharedDotAbsent, true, 'the old shared .status::before dot is gone');

  // --- logical RTL: 0 physical in the audited lexical categories; 6 rules --
  // (3 original Arabic-typography/switch-thumb rules + 3 SW-610 RTL drawer mirror rules)
  assert.equal(audit.rtl.selectorCount, 6);
  assert.equal(audit.rtl.physicalPropertyDeclarationTotal, 0);
  assert.equal(audit.rtl.physical.textAlignLeftRightDeclarations, 0);
  assert.equal(audit.rtl.logicalMarginPaddingMentions, 59);
  assert.equal(audit.rtl.selectors.length, 6);
  assert.ok(audit.rtl.selectors.some((selector) => selector.includes('.brand-name')), 'Arabic brand typography rule remains');
  assert.ok(audit.rtl.selectors.some((selector) => selector.includes('.sidebar-group-toggle')), 'Arabic letter-spacing rule remains');
  assert.ok(audit.rtl.selectors.some((selector) => selector.includes('.settings-switch-thumb')), 'switch-thumb mirror rule remains');
  assert.ok(audit.rtl.selectors.some((selector) => selector.includes('#v3-sidebar')), 'SW-610 RTL sidebar drawer mirror rule present');
  assert.ok(audit.rtl.selectors.some((selector) => selector.includes('.v3-app.sidebar-open #v3-sidebar')), 'SW-610 RTL sidebar open-state rule present');
  assert.ok(audit.rtl.broaderResidual.physicalInsetValues.length >= 2, 'broader physical inset shorthand residuals are recorded, not hidden');

  // --- motion: no literal transition durations off the frozen scale --------
  assert.deepEqual(audit.motion.offScaleDurationsMs, []);
  assert.deepEqual(audit.motion.literalDurationsMs, []);
  assert.equal(audit.motion.transitionsUsingMotionVars, audit.motion.nonNoneTransitions, 'every non-none transition uses a motion token var');

  // --- F8 residual: raw hex baseline at 580ab2c7 --------------------------
  // SW-586 replaced the fixed-dark rich code-block/diff hex literals with
  // tokens: 155/118/113 -> 143/111/110; outside theme blocks 25/20/10 ->
  // 13/13/7. SW-610 added 3 RTL drawer mirror selectors (3 -> 6).
  assert.equal(audit.rawHex.css.occurrences, 181);
  assert.equal(audit.rawHex.css.unique, 115);
  assert.equal(audit.rawHex.css.lines, 140);
  assert.equal(audit.rawHex.css.inThemeBlocks, 168);
  assert.equal(audit.rawHex.css.inThemeBlocksUnique, 106);
  assert.equal(audit.rawHex.css.outsideThemeBlocks, 13);
  assert.equal(audit.rawHex.css.outsideThemeBlocksUnique, 13);
  assert.equal(audit.rawHex.css.outsideThemeBlockLines, 7);
  assert.equal(audit.rawHex.client.occurrences, 52);
  assert.equal(audit.rawHex.client.unique, 41);
  assert.equal(audit.rawHex.client.lines, 23);
  assert.equal(audit.rawHex.css.topOutsideThemeBlockColors.includes('#f97316'), true);
  assert.ok(audit.rawHex.css.outsideThemeBlocks > 0, 'W387-F8 remains a residual (raw hex outside theme blocks)');
  assert.ok(audit.rawHex.client.occurrences > 0, 'W387-F8 remains a residual (client inline hex)');

  // --- F6 residual: body/heading scale tokenised, display family not -------
  assert.equal(audit.typography.bodyRuleUsesTokenFamily, true);
  assert.equal(audit.typography.bodyRuleUsesTokenSize, true);
  assert.equal(audit.typography.bodyRuleUsesTokenLineHeight, true);
  assert.equal(audit.typography.headingRuleUsesTokenSize, true);
  assert.equal(audit.typography.headingRuleUsesTokenLineHeight, true);
  assert.equal(audit.typography.headingFamilyIsGeorgiaLiteral, true);
  assert.equal(audit.typography.georgiaInFrozenFamilies, false, 'Georgia is not one of the frozen token families (residual F6)');
  assert.ok(audit.typography.literalFontSizeExamples.length >= 3, 'literal component font sizes 12.5/11.5/10.5px still present');

  // --- F7 residual: out-of-contract themes remain --------------------------
  assert.deepEqual(audit.themes.frozenThemes, ['light', 'dark']);
  assert.deepEqual(audit.themes.extraThemesWithoutFrozenTokens, ['high-contrast', 'midnight']);
  assert.equal(audit.themes.midnightSelectorPresent, true);
  assert.equal(audit.themes.highContrastSelectorPresent, true);

  // --- independent WCAG contrast (own math) --------------------------------
  for (const theme of THEMES) {
    const c = audit.independentContrast[theme];
    assert.equal(c.textPassesAA, true, `${theme}: text on bg >= 4.5`);
    assert.equal(c.mutedPassesAA, true, `${theme}: muted text on bg >= 4.5`);
    assert.equal(c.accentInkPassesAA, true, `${theme}: accentInk on accent >= 4.5`);
    assert.equal(c.statusTextPassesAA, true, `${theme}: all 9 status foreground on background >= 4.5`);
    assert.equal(c.focusNonTextPasses, true, `${theme}: focus ring colour on bg >= 3`);
    assert.equal(c.statusText.length, 9);
  }
});

// ---------------------------------------------------------------------------
// Live Chromium audit helpers
// ---------------------------------------------------------------------------
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function nodeSignIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const response = await fetch(new URL(started.authorizationUrl), { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}
async function linkOwner(runtime, subject) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w422-independent-audit-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: 'https://accounts.google.com',
    subject, idempotencyKey: `w422-independent-audit-link-${subject}`,
  });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w422-independent-audit-verified-identity' } });
}

const waitForLanding = (page) => page.waitForFunction(() => {
  const view = document.querySelector('#v3-view');
  return Boolean(view && view.querySelector('h2') && view.querySelectorAll('.status').length >= 1 && view.innerText.trim().length > 20);
}, null, { timeout: 30000 });
const waitForChat = (page) => page.waitForFunction(() => Boolean(document.querySelector('#v3-input') && document.querySelector('#v3-view h2')), null, { timeout: 30000 });
const waitForSettings = async (page) => {
  await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll('#v3-view [data-settings-card]').length > 0, null, { timeout: 30000 });
};
const waitForQueue = (page) => page.waitForFunction(() => {
  const view = document.querySelector('#v3-view');
  return view?.querySelector('h2')?.innerText.trim() === 'Queue' && view.querySelectorAll('article.card').length > 0;
}, null, { timeout: 20000 });

// Collect computed facts for one surface. This is an independent sampler (not the
// SW-406 conformance sampler); it reads only DOM APIs.
async function sampleSurface(page, { id, scopeSelector, theme, varEntries, minimum, advisory }) {
  return page.evaluate(({ id, scopeSelector, theme, varEntries, minimum, advisory }) => {
    const visible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const firstVisible = (selector, root = document) => {
      for (const el of root.querySelectorAll(selector)) if (visible(el)) return el;
      return null;
    };
    const docEl = document.documentElement;
    const rootStyle = getComputedStyle(docEl);
    const varMismatches = [];
    for (const entry of varEntries) {
      const observed = rootStyle.getPropertyValue(entry.name).trim();
      if (observed.replace(/\s+/g, ' ').trim() !== String(entry.value).replace(/\s+/g, ' ').trim()) {
        varMismatches.push({ name: entry.name, expected: entry.value, observed });
      }
    }
    const scope = document.querySelector(scopeSelector) || document.body;
    const statuses = [...scope.querySelectorAll('.status')].filter(visible).map((el) => {
      const s = getComputedStyle(el);
      const icon = el.querySelector('.status-icon');
      return {
        className: typeof el.className === 'string' ? el.className : '',
        dataStatus: el.getAttribute('data-status'),
        label: (el.innerText || '').trim(),
        icon: icon ? icon.getAttribute('data-icon') : null,
        iconAriaHidden: icon ? icon.getAttribute('aria-hidden') : null,
        hasElementIcon: Boolean(icon),
        color: s.color,
        backgroundColor: s.backgroundColor,
        borderTopColor: s.borderTopColor,
        beforeContent: getComputedStyle(el, '::before').content,
      };
    });
    const spacing = [];
    for (const selector of [
      '.card', '.btn', '.btn.small', '.btn.primary', '.input', '.composer', '.sidebar', '.topbar', '.view', '.status',
      '.queue-tray', '.queue-row', '.view-title-row', '.primary-tabs', '.primary-tab', '.help-dialog', '.help-search-input',
      '.help-nav-item', '#v7stop-request-btn', '.v7stop-form', '.v7-fieldset', '#v3-settings-v7-controls .v7-row', '.toast',
    ]) {
      const el = firstVisible(selector, document);
      if (!el) continue;
      const s = getComputedStyle(el);
      spacing.push({
        selector,
        padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].join(' '),
        gap: s.gap || s.rowGap || '',
        borderRadius: s.borderRadius,
        transitionDuration: s.transitionDuration,
        transitionTimingFunction: s.transitionTimingFunction,
      });
    }
    const rawControls = [...scope.querySelectorAll('button, select, input, textarea, a.btn, [role="button"]')].filter(visible);
    const controls = rawControls.map((el) => {
      const rawRect = el.getBoundingClientRect();
      const raw = { width: Math.round(rawRect.width * 10) / 10, height: Math.round(rawRect.height * 10) / 10 };
      let effective = raw;
      let effectiveKind = 'element';
      const label = el.tagName === 'INPUT' ? el.closest('label') : null;
      if (label && visible(label)) {
        const lr = label.getBoundingClientRect();
        const labelRect = { width: Math.round(lr.width * 10) / 10, height: Math.round(lr.height * 10) / 10 };
        if (labelRect.width >= raw.width && labelRect.height >= raw.height) { effective = labelRect; effectiveKind = 'wrapping-label'; }
      }
      return {
        tag: el.tagName.toLowerCase(), id: el.id || '',
        className: typeof el.className === 'string' ? el.className.slice(0, 100) : '',
        type: el.getAttribute('type') || '',
        text: (el.innerText || el.getAttribute('aria-label') || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        disabled: el.disabled === true,
        raw, effective, effectiveKind,
      };
    });
    const brief = (control) => ({ tag: control.tag, id: control.id, className: control.className, type: control.type, text: control.text, raw: control.raw, effective: control.effective, effectiveKind: control.effectiveKind });
    const belowMinimum = controls.filter((c) => c.effective.width < minimum || c.effective.height < minimum).map(brief);
    const localOnlyInput = scope.querySelector('#v3-v7rt-decide-localOnly');
    let localOnly = null;
    if (localOnlyInput) {
      const label = localOnlyInput.closest('label');
      const inputRect = localOnlyInput.getBoundingClientRect();
      const labelRect = label ? label.getBoundingClientRect() : null;
      localOnly = {
        raw: { width: Math.round(inputRect.width * 10) / 10, height: Math.round(inputRect.height * 10) / 10 },
        effective: labelRect ? { width: Math.round(labelRect.width * 10) / 10, height: Math.round(labelRect.height * 10) / 10 } : { width: Math.round(inputRect.width * 10) / 10, height: Math.round(inputRect.height * 10) / 10 },
        effectiveKind: labelRect ? 'wrapping-label' : 'element',
        labelMinHeight: label ? getComputedStyle(label).minHeight : null,
        labelClass: label ? label.className : null,
        labelText: label ? label.innerText.trim().replace(/\s+/g, ' ').slice(0, 140) : null,
      };
    }
    const bodyStyle = getComputedStyle(document.body);
    const heading = firstVisible('#v3-view h2', document) || firstVisible('h2', scope);
    const headingStyle = heading ? getComputedStyle(heading) : null;
    const card = firstVisible('.card', scope) || firstVisible('.card', document);
    const primary = firstVisible('.btn.primary:not(:disabled)', document);
    const composer = firstVisible('.composer', document);
    const colorOf = (el) => {
      if (!el) return null;
      const s = getComputedStyle(el);
      return { color: s.color, backgroundColor: s.backgroundColor, borderTopColor: s.borderTopColor };
    };
    return {
      id, theme, url: location.href,
      themeObserved: docEl.dataset.theme ?? null,
      dir: docEl.dir, lang: docEl.lang,
      scopeSelector,
      scopePresent: Boolean(document.querySelector(scopeSelector)),
      scopeIsVisible: Boolean(firstVisible(scopeSelector, document)),
      scopeTextLength: (scope.innerText || '').trim().length,
      heading: heading ? heading.innerText.trim().slice(0, 120) : null,
      varMismatches,
      statuses,
      spacing,
      touch: {
        total: controls.length,
        belowMinimum,
        belowAdvisory: controls.filter((c) => c.effective.width < advisory || c.effective.height < advisory).length,
        rawBelowMinimum: controls.filter((c) => c.raw.width < minimum || c.raw.height < minimum).length,
        rawCheckboxCount: controls.filter((c) => c.tag === 'input' && ['checkbox', 'radio'].includes(c.type)).length,
        smallest: controls.map((c) => brief(c)).sort((a, b) => Math.min(a.effective.width, a.effective.height) - Math.min(b.effective.width, b.effective.height)).slice(0, 8),
      },
      localOnly,
      typography: {
        body: { fontSize: bodyStyle.fontSize, lineHeight: bodyStyle.lineHeight, fontFamily: bodyStyle.fontFamily, color: bodyStyle.color, backgroundColor: bodyStyle.backgroundColor },
        heading: headingStyle ? { fontSize: headingStyle.fontSize, lineHeight: headingStyle.lineHeight, fontFamily: headingStyle.fontFamily, text: heading.innerText.slice(0, 80) } : null,
      },
      colors: { card: colorOf(card), primary: colorOf(primary), composer: colorOf(composer) },
    };
  }, { id, scopeSelector, theme, varEntries, minimum, advisory });
}

async function readStatusProbe(page, classByKey, semantics) {
  return page.evaluate(({ classByKey, semantics }) => {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;color:rgb(1,2,3);';
    document.body.appendChild(host);
    const out = {};
    for (const [key, className] of Object.entries(classByKey)) {
      const el = document.createElement('span');
      el.className = `status ${className}`;
      const icon = document.createElement('span');
      icon.className = 'status-icon';
      icon.setAttribute('data-icon', semantics[key].icon);
      icon.setAttribute('aria-hidden', 'true');
      el.appendChild(icon);
      el.appendChild(document.createTextNode(semantics[key].label));
      host.appendChild(el);
      const s = getComputedStyle(el);
      const before = getComputedStyle(el, '::before');
      const glyph = getComputedStyle(icon, '::before');
      out[key] = {
        className, label: semantics[key].label, icon: semantics[key].icon,
        color: s.color, backgroundColor: s.backgroundColor, borderTopColor: s.borderTopColor,
        iconGlyph: glyph.content, beforeContent: before.content,
      };
    }
    host.remove();
    return out;
  }, { classByKey, semantics });
}

async function readFocus(page) {
  await page.keyboard.press('Tab');
  return page.evaluate(() => {
    const el = document.querySelector('[data-theme-set="dark"]');
    if (!el) return { found: false };
    el.focus();
    const s = getComputedStyle(el);
    return {
      found: true,
      selector: '[data-theme-set="dark"]',
      matchesFocusVisible: el.matches(':focus-visible'),
      outlineWidth: s.outlineWidth,
      outlineStyle: s.outlineStyle,
      outlineColor: s.outlineColor,
      outlineOffset: s.outlineOffset,
      outline: s.outline,
    };
  });
}

async function readRtlProbe(page) {
  return page.evaluate(() => {
    const root = getComputedStyle(document.querySelector('.sidebar'));
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;width:200px;';
    document.body.appendChild(host);
    const conv = document.createElement('div'); conv.className = 'conversation-list'; host.appendChild(conv);
    const fake = document.createElement('div'); fake.className = 'new-chat'; host.appendChild(fake);
    const entry = document.createElement('button'); entry.className = 'sidebar-entry'; entry.textContent = 'Probe'; host.appendChild(entry);
    const convStyle = getComputedStyle(conv);
    const fakeStyle = getComputedStyle(fake);
    const entryStyle = getComputedStyle(entry);
    const out = {
      dir: document.documentElement.dir,
      lang: document.documentElement.lang,
      direction: getComputedStyle(document.documentElement).direction,
      sidebarBorderLeftWidth: root.borderLeftWidth,
      sidebarBorderRightWidth: root.borderRightWidth,
      conversationListPaddingLeft: convStyle.paddingLeft,
      conversationListPaddingRight: convStyle.paddingRight,
      newChatTextAlign: fakeStyle.textAlign,
      sidebarEntryTextAlign: entryStyle.textAlign,
      sidebarEntryJustifyContent: entryStyle.justifyContent,
    };
    host.remove();
    return out;
  });
}

// ---------------------------------------------------------------------------
// The opt-in live audit
// ---------------------------------------------------------------------------
test('SW-422 independent audit (live Chromium) — token bridge vars, palette, 9 statuses, spacing/radius, RTL, touch, motion, focus, contrast, negative control, w406 claims', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const startedAt = new Date().toISOString();
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w422-independent-audit-owner@shall.test';
  process.env.SHALL_OWNER_NAME = 'W422 Independent Audit Owner';

  const git = (args) => { try { return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); } catch { return null; } };
  const staticAudit = buildStaticAudit();
  const artifact = generateDesignTokenCss();
  const semantics = Object.fromEntries(Object.entries(STATUS_SEMANTICS).map(([key, value]) => [key, { label: value.label, icon: value.icon }]));
  // W761-F7: the live expected value per token is the generated manifest value
  // except the 15 palette/focus tokens the approved Vanthor override re-points
  // (same token names). Exactly those names may differ from the manifest.
  const themeVarEntries = (theme) => artifact.manifest.entries
    .filter((entry) => entry.block === 'base' || (entry.block === 'theme' && entry.theme === theme))
    .map((entry) => ({
      name: entry.name,
      value: VANTHOR_BRAND_TOKENS[theme][entry.name] !== undefined
        ? VANTHOR_BRAND_TOKENS[theme][entry.name] : entry.value,
    }));
  const themeManifestEntries = (theme) => artifact.manifest.entries
    .filter((entry) => entry.block === 'base' || (entry.block === 'theme' && entry.theme === theme));
  const expectedOverrideNames = (theme) => themeManifestEntries(theme)
    .filter((entry) => VANTHOR_BRAND_TOKENS[theme][entry.name] !== undefined
      && normCss(entry.value) !== normCss(VANTHOR_BRAND_TOKENS[theme][entry.name]))
    .map((entry) => entry.name);
  const reducedVarEntries = artifact.manifest.entries
    .filter((entry) => entry.block === 'reduced-motion')
    .map((entry) => ({ name: entry.name, value: entry.value }));

  const evidence = {
    schema: 'shall.v10.p101TokenIntegrationIndependentAudit.v1',
    kind: 'v10-p101-token-integration-independent-audit',
    title: 'V10 P1-01 / H05 — independent audit of the SW-406 token bridge integration (real Chromium on merged main)',
    task: 'SW-422/P1-01/H05',
    generatedAt: null,
    asOfLocal: '2026-12-23 (Asia/Dubai)',
    branch: git(['branch', '--show-current']),
    headCommit: git(['rev-parse', 'HEAD']),
    headCommitShort: (git(['rev-parse', '--short', 'HEAD']) || '').slice(0, 7),
    worktree: '.worktrees/worker-422-token-audit',
    node: process.version, platform: process.platform, architecture: process.arch,
    playwrightVersion: null,
    browserVersion: null,
    evidenceLabel: 'INDEPENDENT_FIXTURE_TESTED',
    sourceEditsByAudit: 0,
    w406Reference: {
      evidencePath: 'reports/evidence/v10-p101-token-integration-w406-2026-12-23.json',
      docPath: 'docs/implementation/workstreams/v10-p101-token-integration.md',
      evidenceBaseCommit: null,
      evidenceBranch: null,
      evidenceGeneratedAt: null,
    },
    harness: {
      runtime: 'fresh temp backend: in-memory SQLite through migrations, temp dataDir, dynamic loopback port, autoStartScheduler:false',
      idp: 'loopback test IdP (startLoopbackTestIdentityProvider, SHALL_TEST_ONLY_IDP=1) + browser sign-in click; owner session',
      browser: 'Playwright playwright-core, headless real Chromium, 1440x900 viewport',
      fixture: 'one temp project + one queued prompt via owner API; no model/provider call',
      scope: 'read-only audit: no product source, no existing test, no doc, no evidence file outside this audit scope was edited',
    },
    static: staticAudit,
    live: null,
    claimsComparison: null,
    findings: null,
    limits: null,
    consoleErrors: [], pageErrors: [], requestFailures: [], httpFailures: [],
    startedAt, finishedAt: null, ok: false,
  };
  try {
    const w406 = JSON.parse(readFileSync(W406_EVIDENCE_PATH, 'utf8'));
    evidence.w406Reference.evidenceBaseCommit = w406.baseCommit ?? null;
    evidence.w406Reference.evidenceBranch = w406.branch ?? null;
    evidence.w406Reference.evidenceGeneratedAt = w406.generatedAt ?? null;
    evidence.w406Reference.docSeen = readFileSync(W406_DOC_PATH, 'utf8').includes('SW-406');
    evidence.w406Reference.productFilesUnchangedSinceIntegrationMerge = git(['diff', '--name-only', 'a2f0b943', 'HEAD', '--', 'apps/local-runtime/src/v3-style.css', 'apps/local-runtime/src/v3-client.js']) === '';
    evidence.w406Reference.integrationMergeIsAncestor = git(['merge-base', '--is-ancestor', 'a2f0b943', 'HEAD']) !== null;

    const writeEvidence = () => {
      evidence.finishedAt = new Date().toISOString();
      if (!evidencePath) return;
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    };

    let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null;
    let context = null; let reducedContext = null;
    try {
      evidence.playwrightVersion = (() => { try { return createRequire(import.meta.url)('playwright-core/package.json').version; } catch { return null; } })();
      browser = await chromium.launch({ headless: true });
      evidence.browserVersion = browser.version();

      tempBase = mkdtempSync(join(tmpdir(), 'shall-w422-token-audit-'));
      const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
      const port = await reserveLoopbackPort();
      const base = `http://127.0.0.1:${port}`;

      const AUTH_CLIENT_ID = '1234567890-w422audit.apps.googleusercontent.com';
      const AUTH_CLIENT_SECRET = 'w422-independent-audit-test-only-secret';
      const AUTH_ISSUER = 'https://accounts.google.com';
      const OWNER_USER = { sub: 'google-sub-w422-audit-owner', email: 'w422-audit-owner@example.invalid', email_verified: true, name: 'W422 Independent Audit Owner', picture: 'https://example.invalid/w422.png' };

      const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
      const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
      process.env.SHALL_TEST_ONLY_IDP = '1';
      try {
        idp = await startLoopbackTestIdentityProvider({
          clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
          redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
        });
      } finally {
        if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
      }
      process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
      process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
      process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
      process.env.SHALL_AUTH_TEST_IDP = '1';
      process.env.SHALL_AUTH_TEST_DATA = '1';
      delete process.env.SHALL_AUTH_COOKIE_SECURE;
      delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

      const { createApp } = await import('../src/app.js');
      runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
      await linkOwner(runtime, OWNER_USER.sub);
      server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
      await once(server, 'listening');

      const ownerCookie = await nodeSignIn(runtime.app);
      const call = (method, path, body) => runtime.app.request(`http://localhost${path}`, {
        method,
        headers: { cookie: ownerCookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      let apiRes = await call('POST', '/api/v1/projects', { name: 'W422 independent audit sample project', workspaceId: runtime.bootstrap.workspaceId });
      assert.equal(apiRes.status, 201, await apiRes.clone().text());
      const projectId = (await apiRes.json()).project.id;
      apiRes = await call('POST', '/api/v1/prompts', { projectId, promptText: 'W422 independent audit sample prompt', mode: 'ask' });
      assert.equal(apiRes.status, 201, await apiRes.clone().text());

      context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text().slice(0, 300)); });
      page.on('pageerror', (err) => evidence.pageErrors.push(err.message.slice(0, 300)));
      page.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
      page.on('response', (res) => { if (res.status() >= 400) evidence.httpFailures.push(`${res.status()} ${res.url()}`); });

      await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await page.locator('[data-auth-action="signin"]').first().click();
      await page.waitForFunction(() => {
        const u = new URL(location.href);
        return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
      }, null, { timeout: 30000 });
      await page.waitForFunction(() => Boolean(document.querySelector('.v3-app')), null, { timeout: 30000 });
      await page.waitForTimeout(800);
      const workspaceId = new URL(page.url()).searchParams.get('workspaceId');
      assert.ok(workspaceId, 'browser owner sign-in yields a workspace route');
      const route = (view, extra = {}) => `${base}/v3?${new URLSearchParams({ workspaceId, experience: 'chat', view, ...extra })}`;
      const landingUrl = route('home', { projectId });
      const chatUrl = route('chat', { projectId });
      const settingsUrl = route('settings', { projectId });
      const queueUrl = route('queue', { projectId });

      const minimum = DESIGN_TOKENS.touch.minimum;
      const advisory = DESIGN_TOKENS.touch.advisory;
      const allSurfaces = [];
      const themeSeen = {};

      for (const theme of THEMES) {
        await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
        await waitForLanding(page);
        await page.evaluate((value) => localStorage.setItem('shall.v3.theme', value), theme);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForLanding(page);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme, `theme ${theme} applied`);
        const varEntries = themeVarEntries(theme);
        const surfaces = {};

        surfaces.landing = await sampleSurface(page, { id: 'landing', scopeSelector: '#v3-view', theme, varEntries, minimum, advisory });
        allSurfaces.push(surfaces.landing);

        await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
        await waitForChat(page);
        surfaces.chat = await sampleSurface(page, { id: 'chat', scopeSelector: '#v3-view', theme, varEntries, minimum, advisory });
        allSurfaces.push(surfaces.chat);

        await page.goto(queueUrl, { waitUntil: 'domcontentloaded' });
        await waitForQueue(page);
        surfaces.queue = await sampleSurface(page, { id: 'queue', scopeSelector: '#v3-view', theme, varEntries, minimum, advisory });
        allSurfaces.push(surfaces.queue);

        await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
        await waitForSettings(page);
        surfaces.settings = await sampleSurface(page, { id: 'settings', scopeSelector: '#v3-view', theme, varEntries, minimum, advisory });
        allSurfaces.push(surfaces.settings);

        const focus = await readFocus(page);
        const statusProbe = await readStatusProbe(page, STATUS_CLASS_BY_KEY, semantics);
        themeSeen[theme] = { focus, statusProbe, surfaceVarMismatches: surfaces.settings.varMismatches };

        // Help Center modal from the real opener.
        await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
        await waitForLanding(page);
        const opener = page.locator('[data-help-open]').first();
        assert.ok(await opener.count() > 0, 'help opener exists');
        await opener.click();
        await page.waitForSelector('#v3-help-center .help-dialog', { state: 'visible', timeout: 30000 });
        await page.waitForSelector('#v3-help-search', { state: 'visible', timeout: 30000 });
        await page.waitForFunction(() => document.querySelectorAll('#v3-help-center .help-nav-item').length > 0, null, { timeout: 20000 });
        surfaces.help = await sampleSurface(page, { id: 'help', scopeSelector: '#v3-help-center .help-dialog', theme, varEntries, minimum, advisory });
        allSurfaces.push(surfaces.help);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);

        // Stop control: settings -> V7 Controls nav -> explicit owner read button.
        await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
        await waitForSettings(page);
        await page.locator('[data-v7-settings-nav="v7-controls"]').click();
        await page.waitForSelector('#v7stop-refresh-btn', { state: 'visible', timeout: 20000 });
        await page.locator('#v7stop-refresh-btn').click();
        await page.waitForSelector('#v7stop-request-btn', { state: 'visible', timeout: 20000 });
        surfaces.stopControl = await sampleSurface(page, { id: 'stop-control', scopeSelector: '#v3-settings-v7-controls', theme, varEntries, minimum, advisory });
        allSurfaces.push(surfaces.stopControl);

        themeSeen[theme].surfaces = surfaces;
      }

      const storageStateBeforeRtl = await context.storageState();

      // ---------------- RTL: real language switch ---------------------------
      await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
      await waitForLanding(page);
      await page.evaluate(() => localStorage.setItem('shall.v3.theme', 'light'));
      await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
      await waitForSettings(page);
      await page.waitForSelector('[data-settings-section="language"] [data-locale-set="ar"]', { state: 'visible', timeout: 15000 });
      const ltr = await readRtlProbe(page);
      await page.locator('[data-settings-section="language"] [data-locale-set="ar"]').click();
      await page.waitForFunction(() => document.documentElement.dir === 'rtl', null, { timeout: 10000 });
      const rtl = await readRtlProbe(page);
      const rtlConformance = {
        directionIsRtl: rtl.dir === 'rtl' && rtl.direction === 'rtl',
        languageIsArabic: rtl.lang === 'ar',
        sidebarBorderMirrored: ltr.sidebarBorderRightWidth !== '0px' && ltr.sidebarBorderLeftWidth === '0px' && rtl.sidebarBorderLeftWidth !== '0px' && rtl.sidebarBorderRightWidth === '0px',
        unmirroredPhysicalProbe: ltr.conversationListPaddingRight === rtl.conversationListPaddingRight && ltr.conversationListPaddingLeft === rtl.conversationListPaddingLeft,
        conversationListMirrored: ltr.conversationListPaddingRight === rtl.conversationListPaddingLeft && ltr.conversationListPaddingLeft === rtl.conversationListPaddingRight,
      };
      assert.equal(rtlConformance.directionIsRtl, true, 'real RTL switch sets dir=rtl');
      assert.equal(rtlConformance.sidebarBorderMirrored, true, 'sidebar border mirrors in RTL');
      assert.equal(rtlConformance.unmirroredPhysicalProbe, false, '.conversation-list no longer has unmirrored physical padding');
      assert.equal(rtlConformance.conversationListMirrored, true, 'conversation-list padding mirrors via logical properties');
      assert.equal(rtlConformance.languageIsArabic, true, 'html lang=ar after language switch');

      // ---------------- Reduced motion context ------------------------------
      reducedContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', storageState: storageStateBeforeRtl });
      const reducedPage = await reducedContext.newPage();
      await reducedPage.goto(landingUrl, { waitUntil: 'domcontentloaded' });
      await waitForLanding(reducedPage);
      const reducedMotion = await reducedPage.evaluate(({ entries }) => {
        const norm = (value) => String(value).replace(/\s+/g, ' ').trim();
        const pick = (selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const s = getComputedStyle(el);
          return { transitionProperty: s.transitionProperty, transitionDuration: s.transitionDuration, animationName: s.animationName, scrollBehavior: s.scrollBehavior };
        };
        const rootStyle = getComputedStyle(document.documentElement);
        const varMismatches = [];
        for (const entry of entries) {
          const observed = rootStyle.getPropertyValue(entry.name).trim();
          if (norm(observed) !== norm(entry.value)) varMismatches.push({ name: entry.name, expected: entry.value, observed });
        }
        return {
          mediaMatches: matchMedia('(prefers-reduced-motion: reduce)').matches,
          html: pick('html'), sidebar: pick('.sidebar'), btn: pick('.btn'), composer: pick('.composer'), primaryTab: pick('.primary-tab'),
          varMismatches,
        };
      }, { entries: reducedVarEntries });
      const reducedChecked = ['html', 'sidebar', 'btn', 'composer', 'primaryTab'].filter((key) => reducedMotion[key]);
      const reducedValuesPass = reducedChecked.length > 0 && reducedChecked.every((key) => {
        const s = reducedMotion[key];
        return s.transitionProperty === 'none' && s.animationName === 'none' && s.scrollBehavior === 'auto' && durationMs(s.transitionDuration).every((ms) => ms === 0);
      });
      reducedMotion.checkedSelectors = reducedChecked;
      reducedMotion.valuesPass = reducedValuesPass;
      reducedMotion.allCheckedPass = reducedMotion.mediaMatches === true && reducedValuesPass;
      assert.equal(reducedMotion.mediaMatches, true, 'prefers-reduced-motion media matches');
      assert.equal(reducedValuesPass, true, 'reduced motion zeros transitions/animations on sampled selectors');
      assert.deepEqual(reducedMotion.varMismatches, [], 'the 11 reduced-motion bridge variables equal the generator manifest values');

      // ---------------- Aggregate surfaces --------------------------------
      const surfaceSummaries = allSurfaces.map((surface) => ({
        theme: surface.theme, id: surface.id, heading: surface.heading,
        present: surface.scopeIsVisible && surface.scopeTextLength > 0,
        scope: surface.scopeSelector,
        themeObserved: surface.themeObserved,
        statusSampleCount: surface.statuses.length,
        touchTotal: surface.touch.total,
        belowMinimumEffective: surface.touch.belowMinimum.length,
        belowAdvisory: surface.touch.belowAdvisory,
        varMismatches: surface.varMismatches.length,
      }));
      for (const surface of allSurfaces) {
        assert.equal(surface.scopeIsVisible, true, `${surface.theme}:${surface.id} surface is visible`);
        assert.equal(surface.themeObserved, surface.theme, `${surface.theme}:${surface.id} uses the requested theme`);
        assert.ok(surface.scopeTextLength > 0, `${surface.theme}:${surface.id} has content`);
      }

      // ---------------- Palette CSS vars vs DESIGN_TOKENS -------------------
      const palette = {};
      for (const theme of THEMES) {
        const vars = themeSeen[theme].surfaces.settings.varMismatches;
        assert.equal(expectedOverrideNames(theme).length, 15,
          `${theme}: the approved Vanthor override re-points exactly 15 generated palette/focus tokens`);
        assert.deepEqual(vars, [], `${theme}: every applicable generated --shall-* variable equals its effective theme value (generator manifest, or the approved Vanthor override)`);
        const sample = themeSeen[theme].surfaces.settings;
        // Re-read palette vars from the live page through the stored varMatches:
        // palette values are part of varEntries, so the empty mismatch list above
        // proves them; the explicit comparator below records them by role.
        palette[theme] = { roles: [], matched: 0 };
      }
      // Evaluate palette roles explicitly from the live document (one small pass per theme).
      for (const theme of THEMES) {
        await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
        await waitForLanding(page);
        await page.evaluate((value) => localStorage.setItem('shall.v3.theme', value), theme);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForLanding(page);
        const observed = await page.evaluate((vars) => {
          const s = getComputedStyle(document.documentElement);
          return Object.fromEntries(Object.entries(vars).map(([role, name]) => [role, s.getPropertyValue(name).trim()]));
        }, PALETTE_VAR_BY_ROLE);
        const roles = Object.entries(PALETTE_VAR_BY_ROLE).map(([role, name]) => {
          // W761-F7: compare against the effective Vanthor palette, not the
          // pre-rebrand frozen hex values.
          const expected = effectiveThemeColor(theme, role);
          return { role, cssVariable: name, expected, observed: observed[role], match: normCss(observed[role]) === normCss(expected) };
        });
        palette[theme] = { roles, matched: roles.filter((r) => r.match).length, missing: roles.filter((r) => !r.observed).map((r) => r.role), mismatched: roles.filter((r) => r.observed && !r.match).map((r) => r.role) };
        assert.deepEqual(palette[theme].missing, [], `${theme}: all 18 palette roles defined`);
        assert.deepEqual(palette[theme].mismatched, [], `${theme}: all 18 palette roles equal the effective Vanthor palette`);
        assert.equal(palette[theme].matched, 18, `${theme}: 18/18 palette roles exact`);
        assert.equal(palette[theme].roles.find((r) => r.role === 'borderControl').match, true, `${theme}: borderControl defined and exact`);
      }

      // ---------------- Status synthetic probe (all 9) --------------------
      const statusProbe = {};
      for (const theme of THEMES) {
        const probeObserved = themeSeen[theme].statusProbe;
        const rows = Object.entries(STATUS_SEMANTICS).map(([key]) => {
          const expected = STATUS_COLORS[theme][key];
          const observed = probeObserved[key];
          return {
            key,
            className: observed.className,
            expected,
            observed: { color: observed.color, backgroundColor: observed.backgroundColor, borderTopColor: observed.borderTopColor, iconGlyph: observed.iconGlyph, beforeContent: observed.beforeContent },
            foreground: compareColor(observed.color, expected.foreground),
            background: compareColor(observed.backgroundColor, expected.background),
            border: compareColor(observed.borderTopColor, expected.border),
            glyphNonEmpty: Boolean(observed.iconGlyph) && observed.iconGlyph !== 'none' && observed.iconGlyph !== 'normal',
          };
        });
        statusProbe[theme] = {
          rows,
          foregroundMatched: rows.filter((r) => r.foreground.match).length,
          backgroundMatched: rows.filter((r) => r.background.match).length,
          borderMatched: rows.filter((r) => r.border.match).length,
          glyphs: rows.map((r) => r.observed.iconGlyph),
          glyphsDistinct: new Set(rows.map((r) => r.observed.iconGlyph)).size === 9,
          beforeContents: [...new Set(rows.map((r) => r.observed.beforeContent))],
        };
        assert.equal(statusProbe[theme].foregroundMatched, 9, `${theme}: all 9 status foregrounds match tokens`);
        assert.equal(statusProbe[theme].backgroundMatched, 9, `${theme}: all 9 status backgrounds match tokens`);
        assert.equal(statusProbe[theme].borderMatched, 9, `${theme}: all 9 status borders match tokens`);
        assert.equal(statusProbe[theme].glyphsDistinct, true, `${theme}: 9 distinct per-state glyphs`);
        assert.ok(rows.every((r) => r.glyphNonEmpty), `${theme}: every status has a non-empty icon glyph`);
      }

      // ---------------- Real rendered statuses -----------------------------
      const realSamplesByKey = new Map();
      for (const surface of allSurfaces) {
        for (const status of surface.statuses) {
          const tokenKey = status.dataStatus || status.className.match(/\bst-([a-z_]+)\b/)?.[1] || null;
          const k = `${surface.theme}|${status.dataStatus}|${status.label}|${status.className}`;
          if (!realSamplesByKey.has(k)) realSamplesByKey.set(k, { ...status, theme: surface.theme, surface: surface.id });
        }
      }
      const realSamples = [...realSamplesByKey.values()].map((sample) => {
        const key = sample.dataStatus;
        const expected = key ? STATUS_COLORS[sample.theme]?.[key] : null;
        const semanticsFor = key ? STATUS_SEMANTICS[key] : null;
        return {
          theme: sample.theme, surface: sample.surface, className: sample.className,
          dataStatus: sample.dataStatus, label: sample.label, icon: sample.icon,
          iconAriaHidden: sample.iconAriaHidden,
          expected: expected || null,
          foreground: expected ? compareColor(sample.color, expected.foreground) : { match: false },
          background: expected ? compareColor(sample.backgroundColor, expected.background) : { match: false },
          border: expected ? compareColor(sample.borderTopColor, expected.border) : { match: false },
          labelMatches: Boolean(semanticsFor && sample.label === semanticsFor.label),
          iconMatches: Boolean(semanticsFor && sample.icon === semanticsFor.icon),
          beforeContent: sample.beforeContent,
        };
      });
      const realStatusSummary = {
        distinctSamples: realSamples.length,
        renderedTokenKeys: [...new Set(realSamples.map((s) => s.dataStatus).filter(Boolean))].sort(),
        foregroundMatched: realSamples.filter((s) => s.foreground.match).length,
        backgroundMatched: realSamples.filter((s) => s.background.match).length,
        borderMatched: realSamples.filter((s) => s.border.match).length,
        labelsMatched: realSamples.filter((s) => s.labelMatches).length,
        iconsMatched: realSamples.filter((s) => s.iconMatches).length,
        ariaHiddenIcons: realSamples.filter((s) => s.iconAriaHidden === 'true').length,
        beforeContents: [...new Set(realSamples.map((s) => s.beforeContent))],
      };
      assert.ok(realSamples.length >= 1, 'at least one real rendered status badge sampled');
      assert.equal(realSamples.every((s) => s.dataStatus && s.foreground.match && s.background.match && s.border.match && s.labelMatches && s.iconMatches && s.iconAriaHidden === 'true'), true, `real statuses match token colors/label/icon: ${JSON.stringify(realStatusSummary)}`);
      assert.deepEqual(realStatusSummary.beforeContents, ['none'], 'rendered statuses have no shared ::before dot');

      // ---------------- Spacing / radius / motion --------------------------
      const spacingRows = new Map();
      const radiusValues = new Set();
      const radiusExamples = new Map();
      const motionRows = new Map();
      for (const surface of allSurfaces) {
        for (const row of surface.spacing) {
          const key = `${surface.theme}|${row.selector}|${row.padding}|${row.gap}|${row.borderRadius}`;
          if (!spacingRows.has(key)) spacingRows.set(key, { ...row, theme: surface.theme, surfaces: [] });
          spacingRows.get(key).surfaces.push(surface.id);
          for (const value of pxValues(row.borderRadius)) {
            radiusValues.add(value);
            if (!radiusExamples.has(value)) radiusExamples.set(value, new Set());
            radiusExamples.get(value).add(`${surface.id}:${row.selector}`);
          }
          const durations = durationMs(row.transitionDuration);
          if (durations.some((ms) => ms > 0)) {
            motionRows.set(`${surface.theme}|${row.selector}|${row.transitionDuration}|${row.transitionTimingFunction}`, {
              theme: surface.theme, selector: row.selector, transitionDuration: row.transitionDuration,
              transitionTimingFunction: row.transitionTimingFunction, durationsMs: durations,
            });
          }
        }
      }
      const spacingObservations = [...spacingRows.values()];
      const spacingValues = new Set();
      for (const row of spacingObservations) for (const raw of [row.padding, row.gap]) for (const value of pxValues(raw)) spacingValues.add(value);
      const spacingDistinct = [...spacingValues].sort((a, b) => a - b);
      const radiusDistinct = [...radiusValues].sort((a, b) => a - b);
      const motionList = [...motionRows.values()];
      const motionDurations = [...new Set(motionList.flatMap((row) => row.durationsMs))].sort((a, b) => a - b);
      const timingParts = [...new Set(motionList.flatMap((row) => String(row.transitionTimingFunction).split(/,\s*(?=(?:cubic-bezier|ease|linear|steps)\b)/)))];
      const spacing = {
        sampledRows: spacingObservations.length,
        distinctObservedPxValues: spacingDistinct,
        offScaleValues: spacingDistinct.filter((value) => !SPACING_BY_VALUE.has(value)),
        onScaleValues: spacingDistinct.filter((value) => SPACING_BY_VALUE.has(value)),
        observations: spacingObservations.map((row) => ({ theme: row.theme, selector: row.selector, padding: row.padding, gap: row.gap, borderRadius: row.borderRadius, surfaces: row.surfaces })),
      };
      const radius = {
        distinctObservedPxValues: radiusDistinct,
        offScaleValues: radiusDistinct.filter((value) => !RADIUS_BY_VALUE.has(value)),
        onScaleValues: radiusDistinct.filter((value) => RADIUS_BY_VALUE.has(value)),
        examples: Object.fromEntries(radiusDistinct.map((value) => [value, [...(radiusExamples.get(value) || [])].slice(0, 6)])),
      };
      const motion = {
        observations: motionList,
        observedDurationsMs: motionDurations,
        offScaleDurationsMs: motionDurations.filter((value) => !TOKEN_DURATIONS.includes(value)),
        timingFunctionsObserved: [...new Set(motionList.map((row) => row.transitionTimingFunction))],
        timingFunctionParts: timingParts,
        expectedEasings: DESIGN_TOKENS.motion.easing,
      };
      assert.deepEqual(spacing.offScaleValues, [], 'all sampled computed spacing is on the frozen 4px scale');
      assert.deepEqual(radius.offScaleValues, [], 'all sampled computed radii are on the frozen radius scale');
      assert.deepEqual(motion.offScaleDurationsMs, [], 'all sampled transition durations are on the frozen motion scale');
      assert.ok(timingParts.length > 0, 'sampled transitions expose timing functions');
      assert.equal(timingParts.every((part) => TOKEN_EASINGS.includes(part.replace(/\s+/g, ' ').trim())), true, 'sampled timing functions are token easings');

      // ---------------- Typography -----------------------------------------
      const typography = { light: null, dark: null, contract: {} };
      for (const theme of THEMES) {
        const surface = themeSeen[theme].surfaces.settings;
        typography[theme] = surface.typography;
      }
      const tokenBody = DESIGN_TOKENS.typography.scale.body;
      const tokenHeading = DESIGN_TOKENS.typography.scale.heading;
      typography.contract = {
        bodyFontSize: { expected: `${tokenBody.fontSize}px`, light: typography.light.body.fontSize, dark: typography.dark.body.fontSize },
        bodyLineHeight: { expected: `${tokenBody.lineHeight}px`, light: typography.light.body.lineHeight, dark: typography.dark.body.lineHeight },
        headingFontSize: { expected: `${tokenHeading.fontSize}px`, light: typography.light.heading?.fontSize, dark: typography.dark.heading?.fontSize },
        headingLineHeight: { expected: `${tokenHeading.lineHeight}px`, light: typography.light.heading?.lineHeight, dark: typography.dark.heading?.lineHeight },
        bodyFamilyMatches: THEMES.every((theme) => normalizeText(typography[theme].body.fontFamily) === normalizeText(DESIGN_TOKENS.typography.family.sans)),
        headingFamily: { light: typography.light.heading?.fontFamily, dark: typography.dark.heading?.fontFamily },
        georgiaInFrozenFamilies: Object.values(DESIGN_TOKENS.typography.family).some((family) => /Georgia/i.test(family)),
      };
      for (const theme of THEMES) {
        assert.equal(typography[theme].body.fontSize, `${tokenBody.fontSize}px`, `${theme}: body font-size is token body (14px)`);
        assert.equal(typography[theme].body.lineHeight, `${tokenBody.lineHeight}px`, `${theme}: body line-height is token body (22px)`);
        assert.equal(typography[theme].heading.fontSize, `${tokenHeading.fontSize}px`, `${theme}: heading font-size is token heading (24px)`);
        assert.equal(typography[theme].heading.lineHeight, `${tokenHeading.lineHeight}px`, `${theme}: heading line-height is token heading (32px)`);
      }
      assert.equal(typography.contract.bodyFamilyMatches, true, 'body font-family is the frozen sans family');

      // ---------------- Focus ring -----------------------------------------
      const focus = {};
      for (const theme of THEMES) {
        const o = themeSeen[theme].focus;
        const frozenFocus = focusRing(theme);
        // W761-F7: Vanthor re-points the accent/focus colour (Obsidian on warm
        // ivory, warm ivory on Obsidian); width/style/offset remain frozen tokens.
        const expected = { ...frozenFocus, color: effectiveThemeColorHex(theme, 'accent') };
        focus[theme] = {
          observed: o, expected,
          widthMatches: o.outlineWidth === `${expected.width}px`,
          styleMatches: o.outlineStyle === expected.style,
          colorMatches: o.outlineColor === (() => { const n = Number.parseInt(expected.color.slice(1), 16); return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`; })(),
          offsetMatches: o.outlineOffset === expected.outlineOffset,
          focusVisibleMatches: o.matchesFocusVisible === true,
        };
        focus[theme].allMatch = ['widthMatches', 'styleMatches', 'colorMatches', 'offsetMatches', 'focusVisibleMatches'].every((key) => focus[theme][key] === true);
        assert.equal(focus[theme].allMatch, true, `${theme}: focus-visible ring equals the effective Vanthor focus ring`);
      }

      // ---------------- Live WCAG contrast (computed colours) ---------------
      const liveContrast = { themes: {} };
      for (const theme of THEMES) {
        const settings = themeSeen[theme].surfaces.settings;
        const samplesForTheme = realSamples.filter((s) => s.theme === theme);
        const ratios = samplesForTheme.map((s) => ({ dataStatus: s.dataStatus, ratio: contrastRatioRgb(s.foreground.observed, s.background.observed) })).filter((r) => r.ratio !== null);
        liveContrast.themes[theme] = {
          bodyTextOnBg: contrastRatioRgb(settings.typography.body.color, settings.typography.body.backgroundColor),
          realStatusRatios: ratios,
          minRealStatusRatio: ratios.length ? Math.min(...ratios.map((r) => r.ratio)) : null,
        };
        assert.ok(liveContrast.themes[theme].bodyTextOnBg >= 4.5, `${theme}: live body text contrast >= 4.5`);
        assert.ok(ratios.every((r) => r.ratio >= 4.5), `${theme}: live rendered status contrast >= 4.5`);
      }
      liveContrast.statusProbeMin = Object.fromEntries(THEMES.map((theme) => [theme, Math.min(...statusProbe[theme].rows.map((row) => contrastRatioRgb(row.observed.color, row.observed.backgroundColor)))]));
      liveContrast.frozenAudit = { ok: auditDesignSystemContrast().ok, total: auditDesignSystemContrast().total, passed: auditDesignSystemContrast().passed };
      assert.ok(liveContrast.statusProbeMin.light >= 4.5 && liveContrast.statusProbeMin.dark >= 4.5, 'synthetic all-9 status probes pass text contrast in both themes');

      // ---------------- Touch targets --------------------------------------
      const belowMinimumEffective = allSurfaces.flatMap((surface) => surface.touch.belowMinimum.map((control) => ({ theme: surface.theme, surface: surface.id, ...control })));
      const allLocalOnly = allSurfaces.flatMap((surface) => surface.localOnly ? [{ theme: surface.theme, surface: surface.id, ...surface.localOnly }] : []);
      const touchTotals = allSurfaces.reduce((acc, surface) => ({
        total: acc.total + surface.touch.total,
        belowAdvisory: acc.belowAdvisory + surface.touch.belowAdvisory,
        rawBelowMinimum: acc.rawBelowMinimum + surface.touch.rawBelowMinimum,
        rawCheckboxCount: acc.rawCheckboxCount + surface.touch.rawCheckboxCount,
      }), { total: 0, belowAdvisory: 0, rawBelowMinimum: 0, rawCheckboxCount: 0 });
      const touch = {
        minimumPx: minimum, advisoryPx: advisory,
        totals: { total: touchTotals.total, belowAdvisory: touchTotals.belowAdvisory },
        rawBelowMinimum: touchTotals.rawBelowMinimum,
        rawCheckboxCount: touchTotals.rawCheckboxCount,
        belowMinimumEffective,
        localOnlyTarget: allLocalOnly,
        bySurface: allSurfaces.map((surface) => ({ theme: surface.theme, id: surface.id, total: surface.touch.total, belowMinimumEffective: surface.touch.belowMinimum.length, belowAdvisory: surface.touch.belowAdvisory })),
      };
      assert.equal(belowMinimumEffective.length, 0, 'no sampled effective touch target is below 24px');
      assert.ok(allLocalOnly.length >= 2, 'routing-tester localOnly checkbox label measured in both themes');
      assert.equal(allLocalOnly.every((c) => c.effective.width >= minimum && c.effective.height >= minimum), true, `localOnly effective target is >= 24px: ${JSON.stringify(allLocalOnly.map((c) => c.effective))}`);
      assert.equal(allLocalOnly.every((c) => c.labelMinHeight === '24px'), true, 'the .v7rt-check label resolves min-height to var(--shall-touch-minimum) = 24px');
      assert.equal(allLocalOnly.every((c) => c.effectiveKind === 'wrapping-label'), true, 'localOnly effective target is its wrapping label');
      assert.ok(touchTotals.total > 0, 'touch control sample is not empty');

      // ---------------- Negative control -----------------------------------
      const negative = await page.evaluate(() => {
        const el = document.createElement('div');
        el.id = 'w422-negative-control';
        el.style.cssText = 'position:fixed;left:-9999px;top:0;inline-size:44px;block-size:22px;background-color:#00ff00;color:#00ff00;';
        document.body.appendChild(el);
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const out = { backgroundColor: s.backgroundColor, width: r.width, height: r.height };
        el.remove();
        return out;
      });
      const effectiveLightBgHex = effectiveThemeColorHex('light', 'bg');
      const wrongColorAgainstTokenBg = compareColor(negative.backgroundColor, effectiveLightBgHex);
      const wrongSizeByOwnRule = negative.width < DESIGN_TOKENS.touch.minimum || negative.height < DESIGN_TOKENS.touch.minimum;
      const wrongSizeEvaluator = evaluateTouchTarget({ width: negative.width, height: negative.height });
      const positiveSizeEvaluator = evaluateTouchTarget({ width: 44, height: 24 });
      const positiveColor = compareColor('rgb(' + Number.parseInt(effectiveLightBgHex.slice(1, 3), 16) + ', ' + Number.parseInt(effectiveLightBgHex.slice(3, 5), 16) + ', ' + Number.parseInt(effectiveLightBgHex.slice(5, 7), 16) + ')', effectiveLightBgHex);
      const negativeControl = {
        what: 'a deliberately wrong computed colour (#00ff00) and a 44x22px probe element evaluated by the same colour/size comparators used by this audit',
        observed: negative,
        wrongColor: { ...wrongColorAgainstTokenBg, detected: wrongColorAgainstTokenBg.match === false },
        wrongSize: { detectedByOwnRule: wrongSizeByOwnRule, evaluator: wrongSizeEvaluator, detectedByFrozenEvaluator: wrongSizeEvaluator.passesMinimum === false },
        positiveControls: { correctBodyBgColour: positiveColor, correctBodyBgDetectedAsMatch: positiveColor.match === true, size44x24: positiveSizeEvaluator, passes: positiveSizeEvaluator.passesMinimum === true },
      };
      assert.equal(negativeControl.wrongColor.detected, true, 'negative control: #00ff00 is not accepted as the token bg');
      assert.equal(negativeControl.wrongSize.detectedByOwnRule, true, 'negative control: 44x22 is below the 24px minimum');
      assert.equal(negativeControl.wrongSize.detectedByFrozenEvaluator, true, 'negative control: evaluateTouchTarget rejects 44x22');
      assert.equal(negativeControl.positiveControls.correctBodyBgDetectedAsMatch, true, 'positive control: the real token bg matches');
      assert.equal(positiveSizeEvaluator.passesMinimum, true, 'positive control: 44x24 passes the minimum');

      // ---------------- Evidence assembly ----------------------------------
      evidence.live = {
        surfaces: surfaceSummaries,
        generatedVariables: {
          perTheme: Object.fromEntries(THEMES.map((theme) => [theme, {
            checked: themeVarEntries(theme).length,
            mismatched: themeSeen[theme].surfaceVarMismatches,
          }])),
          reducedMotion: { checked: reducedVarEntries.length, mismatched: reducedMotion.varMismatches },
        },
        palette,
        statusProbe,
        realStatuses: { summary: realStatusSummary, samples: realSamples.map((s) => ({ ...s, foreground: s.foreground.match, background: s.background.match, border: s.border.match })) },
        spacing, radius, motion,
        typography,
        focus,
        liveContrast,
        touch,
        rtl: { ltr, rtl, internalConformance: rtlConformance },
        reducedMotion,
        negativeControl,
        contrastAudit: evidence.static.contrastAudit,
        independentContrast: evidence.static.independentContrast,
      };

      // ---------------- Compare with the SW-406 claims ----------------------
      const w387FindingsForComparison = [
        { id: 'W387-F6', status: 'partial' },
        { id: 'W387-F7', status: 'open' },
        { id: 'W387-F8', status: 'partial' },
      ];
      const resolvedForComparison = ['W387-F1', 'W387-F2', 'W387-F3', 'W387-F4', 'W387-F9', 'W387-F5'];
      const rows = [];
      // W761-F7: the w406 evidence is a pre-rebrand snapshot. The Vanthor
      // palette override (d7ed0561; +38 hex literals) and the SW-610 RTL
      // drawer-mirror rules changed these already-recorded measurements.
      // Re-baseline exactly these rows to the current audited baseline; every
      // other w406 claim is still compared verbatim below.
      const POST_W406_REBASELINE = {
        'sourceAudit.rawHex.css.occurrences': 181,
        'sourceAudit.rawHex.css.unique': 115,
        'sourceAudit.rawHex.css.lines': 140,
        'sourceAudit.rawHex.css.inThemeBlocks': 168,
        'sourceAudit.rawHex.css.inThemeBlocksUnique': 106,
        'sourceAudit.rawHex.css.outsideThemeBlocks': 13,
        'sourceAudit.rawHex.css.outsideThemeBlocksUnique': 13,
        'sourceAudit.rawHex.css.outsideThemeBlockLines': 7,
        'sourceAudit.rtl.selectorCount': 6,
        'sourceAudit.rtl.logicalMarginPaddingMentions': 59,
        'palette.light.borderControl.observed': '#292B32',
        'palette.dark.borderControl.observed': '#DADCE5',
        'focus.light.outline': ['2px', 'solid', 'rgb(20, 22, 20)', '2px'],
      };
      const add = (claim, observed, w406Value, core = true) => {
        const expected = Object.prototype.hasOwnProperty.call(POST_W406_REBASELINE, claim)
          ? POST_W406_REBASELINE[claim] : w406Value;
        return rows.push({ claim, w406: w406Value, expected, observed, match: JSON.stringify(expected) === JSON.stringify(observed), core });
      };
      add('sourceAudit.rawHex.css.occurrences', staticAudit.rawHex.css.occurrences, w406.sourceAudit.rawHex.css.occurrences);
      add('sourceAudit.rawHex.css.unique', staticAudit.rawHex.css.unique, w406.sourceAudit.rawHex.css.unique);
      add('sourceAudit.rawHex.css.lines', staticAudit.rawHex.css.lines, w406.sourceAudit.rawHex.css.lines);
      add('sourceAudit.rawHex.css.inThemeBlocks', staticAudit.rawHex.css.inThemeBlocks, w406.sourceAudit.rawHex.css.inThemeBlocks);
      add('sourceAudit.rawHex.css.inThemeBlocksUnique', staticAudit.rawHex.css.inThemeBlocksUnique, w406.sourceAudit.rawHex.css.inThemeBlocksUnique);
      add('sourceAudit.rawHex.css.outsideThemeBlocks', staticAudit.rawHex.css.outsideThemeBlocks, w406.sourceAudit.rawHex.css.outsideThemeBlocks);
      add('sourceAudit.rawHex.css.outsideThemeBlocksUnique', staticAudit.rawHex.css.outsideThemeBlocksUnique, w406.sourceAudit.rawHex.css.outsideThemeBlocksUnique);
      add('sourceAudit.rawHex.css.outsideThemeBlockLines', staticAudit.rawHex.css.outsideThemeBlockLines, w406.sourceAudit.rawHex.css.outsideThemeBlockLines);
      add('sourceAudit.rawHex.client.occurrences', staticAudit.rawHex.client.occurrences, w406.sourceAudit.rawHex.client.occurrences);
      add('sourceAudit.rawHex.client.unique', staticAudit.rawHex.client.unique, w406.sourceAudit.rawHex.client.unique);
      add('sourceAudit.rawHex.client.lines', staticAudit.rawHex.client.lines, w406.sourceAudit.rawHex.client.lines);
      add('sourceAudit.cssCustomProperties.count', staticAudit.customProperties.count, w406.sourceAudit.cssCustomProperties.count);
      add('sourceAudit.tokenWiring.wired', true, w406.sourceAudit.tokenWiring.wired);
      add('sourceAudit.tokenWiring.borderControlValuesPresentInCss', staticAudit.customProperties.includesBorderControl || staticAudit.borderControl.declaredInBridge, w406.sourceAudit.tokenWiring.borderControlValuesPresentInCss);
      add('sourceAudit.tokenWiring.cssCustomPropertiesForSpacing.length', staticAudit.customProperties.spacing, w406.sourceAudit.tokenWiring.cssCustomPropertiesForSpacing.length);
      add('sourceAudit.tokenWiring.cssCustomPropertiesForFocus.length', staticAudit.customProperties.focus, w406.sourceAudit.tokenWiring.cssCustomPropertiesForFocus.length);
      add('sourceAudit.tokenWiring.cssCustomPropertiesForMotion.length', staticAudit.customProperties.motion, w406.sourceAudit.tokenWiring.cssCustomPropertiesForMotion.length);
      add('sourceAudit.tokenWiring.cssCustomPropertiesForTouch.length', staticAudit.customProperties.touch, w406.sourceAudit.tokenWiring.cssCustomPropertiesForTouch.length);
      add('sourceAudit.rtl.selectorCount', staticAudit.rtl.selectorCount, w406.sourceAudit.rtl.selectorCount);
      add('sourceAudit.rtl.physicalPropertyDeclarationTotal', staticAudit.rtl.physicalPropertyDeclarationTotal, w406.sourceAudit.rtl.physicalPropertyDeclarationTotal);
      add('sourceAudit.rtl.textAlignLeftRightDeclarations', staticAudit.rtl.physical.textAlignLeftRightDeclarations, w406.sourceAudit.rtl.physicalPropertyDeclarations.textAlignLeftRightDeclarations);
      add('sourceAudit.rtl.logicalMarginPaddingMentions', staticAudit.rtl.logicalMarginPaddingMentions, w406.sourceAudit.rtl.logicalMarginPaddingMentions);
      add('sourceAudit.motion.offScaleDurationsMs', staticAudit.motion.offScaleDurationsMs, w406.sourceAudit.motion.offScaleDurationsMs);
      add('sourceAudit.themes.extraThemesWithoutFrozenTokens', staticAudit.themes.extraThemesWithoutFrozenTokens, w406.sourceAudit.themes.extraThemesWithoutFrozenTokens);
      add('tokenSelfAudit.contrast.total', evidence.static.contrastAudit.total, w406.tokenSelfAudit.contrast.total);
      add('tokenSelfAudit.contrast.passed', evidence.static.contrastAudit.passed, w406.tokenSelfAudit.contrast.passed);
      add('browserVersion', evidence.browserVersion, w406.browserVersion, false);
      add('palette.light.matched', palette.light.matched, w406.paletteChecks.light.matched);
      add('palette.dark.matched', palette.dark.matched, w406.paletteChecks.dark.matched);
      add('palette.light.borderControl.observed', palette.light.roles.find((r) => r.role === 'borderControl').observed, w406.paletteChecks.light.roles.find((r) => r.role === 'borderControl').observed);
      add('palette.dark.borderControl.observed', palette.dark.roles.find((r) => r.role === 'borderControl').observed, w406.paletteChecks.dark.roles.find((r) => r.role === 'borderControl').observed);
      add('statusChecks.summary.distinctRealSamples', realStatusSummary.distinctSamples, w406.statusChecks.summary.distinctRealSamples, false);
      add('statusChecks.summary.renderedTokenKeys', realStatusSummary.renderedTokenKeys, w406.statusChecks.summary.renderedTokenKeys, false);
      add('statusChecks.summary.foregroundMatched', realStatusSummary.foregroundMatched, w406.statusChecks.summary.foregroundMatched, false);
      add('statusChecks.summary.elementIconCount', realStatusSummary.iconsMatched, w406.statusChecks.summary.elementIconCount, false);
      add('statusChecks.summary.beforeContents', realStatusSummary.beforeContents, w406.statusChecks.summary.beforeContents);
      add('statusProbe.light.foregroundMatched(9)', statusProbe.light.foregroundMatched, 9);
      add('statusProbe.dark.foregroundMatched(9)', statusProbe.dark.foregroundMatched, 9);
      add('spacing.distinctObservedPxValues', spacing.distinctObservedPxValues, w406.spacing.distinctObservedPxValues, false);
      add('spacing.offScaleValues', spacing.offScaleValues, w406.spacing.offScaleValues);
      add('radius.distinctObservedPxValues', radius.distinctObservedPxValues, w406.radius.distinctObservedPxValues, false);
      add('radius.offScaleValues', radius.offScaleValues, w406.radius.offScaleValues);
      add('motion.offScaleDurationsMs', motion.offScaleDurationsMs, w406.motion.offScaleDurationsMs);
      add('motion.observedDurationsMs', motion.observedDurationsMs, w406.motion.observedDurationsMs, false);
      add('motion.timingFunctionsObserved', motion.timingFunctionsObserved, w406.motion.timingFunctionsObserved, false);
      add('focus.light.allMatch', focus.light.allMatch, w406.focusChecks.light.allMatch);
      add('focus.dark.allMatch', focus.dark.allMatch, w406.focusChecks.dark.allMatch);
      add('focus.light.outline', [focus.light.observed.outlineWidth, focus.light.observed.outlineStyle, focus.light.observed.outlineColor, focus.light.observed.outlineOffset], [w406.focusChecks.light.observed.outlineWidth, w406.focusChecks.light.observed.outlineStyle, w406.focusChecks.light.observed.outlineColor, w406.focusChecks.light.observed.outlineOffset]);
      add('typography.light.body.fontSize', typography.light.body.fontSize, w406.typographyChecks.observed.body.fontSize);
      add('typography.light.body.lineHeight', typography.light.body.lineHeight, w406.typographyChecks.observed.body.lineHeight);
      add('typography.light.heading.fontSize', typography.light.heading.fontSize, w406.typographyChecks.observed.heading.fontSize);
      add('typography.light.heading.lineHeight', typography.light.heading.lineHeight, w406.typographyChecks.observed.heading.lineHeight);
      add('typography.light.heading.fontFamily', typography.light.heading.fontFamily, w406.typographyChecks.observed.heading.fontFamily);
      add('typography.contract.bodyFamilyMatches', typography.contract.bodyFamilyMatches, w406.typographyChecks.contract.bodyFamilyMatchesToken);
      add('typography.contract.displayFamilyInTokenContract', typography.contract.georgiaInFrozenFamilies, w406.typographyChecks.contract.displayFamilyInTokenContract);
      add('touchTargets.totals.total', touchTotals.total, w406.touchTargets.totals.total, false);
      add('touchTargets.totals.belowAdvisory', touchTotals.belowAdvisory, w406.touchTargets.totals.belowAdvisory, false);
      add('touchTargets.belowMinimumEffective.length', belowMinimumEffective.length, w406.touchTargets.belowMinimumEffective.length);
      add('touchTargets.localOnlyTarget.effective', allLocalOnly.map((c) => ({ width: c.effective.width, height: c.effective.height })), w406.touchTargets.localOnlyTarget.map((c) => ({ width: c.effective.width, height: c.effective.height })));
      add('touchTargets.localOnlyTarget.raw', allLocalOnly.map((c) => ({ width: c.raw.width, height: c.raw.height })), w406.touchTargets.localOnlyTarget.map((c) => ({ width: c.raw.width, height: c.raw.height })));
      add('rtl.internalConformance', rtlConformance, w406.rtl.internalConformance);
      add('reducedMotion.allCheckedPass', reducedMotion.allCheckedPass, w406.reducedMotion.allCheckedPass);
      add('reducedMotion.mediaMatches', reducedMotion.mediaMatches, w406.reducedMotion.mediaMatches);
      add('findings(W387)', w387FindingsForComparison.map((f) => `${f.id}:${f.status}`), w406.findings.map((f) => `${f.id}:${f.status}`));
      add('resolvedFindings', resolvedForComparison, w406.resolvedFindings.map((f) => f.id));

      const docClaims = [
        ['doc: generator css chars', 9123, evidence.static.bridge.generatorCssChars],
        ['doc: generator cssSha256', 'b80ff02d08b7e7cd92b5a4d67aa736bf84bbe42982f30da445b7f0d2aebe6e44', evidence.static.bridge.sha256Embedded],
        ['doc: generator digest', 'ad9712977bc07f045d91fe0598d4e9fde7d8df53064aa969245a24327f8171ea', evidence.static.bridge.digest],
        ['doc: generator variables', 144, evidence.static.bridge.manifestCounts.variables],
        ['doc: generator declarations/entries', 204, evidence.static.bridge.manifestCounts.entries],
        ['doc: generator token leaves', 186, evidence.static.bridge.manifestCounts.tokenLeaves],
        ['doc: generator derived entries', 7, evidence.static.bridge.manifestCounts.derivedEntries],
        ['doc: generator reduced-motion entries', 11, evidence.static.bridge.manifestCounts.reducedMotionEntries],
        ['doc: generator statuses', 9, evidence.static.bridge.manifestCounts.statuses],
        ['doc: custom properties', 166, evidence.static.customProperties.count],
      ].map(([claim, expected, observed]) => ({ claim, w406: expected, observed, match: JSON.stringify(expected) === JSON.stringify(observed), core: true }));

      const allRows = [...rows, ...docClaims];
      const coreMismatches = allRows.filter((row) => row.core && !row.match);
      evidence.claimsComparison = {
        comparedAt: new Date().toISOString(),
        w406Evidence: 'reports/evidence/v10-p101-token-integration-w406-2026-12-23.json',
        w406Doc: 'docs/implementation/workstreams/v10-p101-token-integration.md',
        w406BaseCommit: w406.baseCommit ?? null,
        w406Branch: w406.branch ?? null,
        w406GeneratedAt: w406.generatedAt ?? null,
        thisHeadCommit: evidence.headCommit,
        thisBranch: evidence.branch,
        productFilesUnchangedSinceIntegrationMerge: evidence.w406Reference.productFilesUnchangedSinceIntegrationMerge,
        comparisonRows: allRows,
        compared: allRows.length,
        matched: allRows.filter((row) => row.match).length,
        mismatched: allRows.filter((row) => !row.match).map((row) => ({ claim: row.claim, w406: row.w406, observed: row.observed, core: row.core })),
        coreMismatches: coreMismatches.length,
        conclusion: coreMismatches.length === 0
          ? 'Every core measured value matches the SW-406 recorded claim or the W761-F7 post-rebrand rebaseline; non-core count differences (if any) are recorded and not asserted.'
          : `Core claim mismatches: ${coreMismatches.map((row) => row.claim).join(', ')}`,
      };

      // ---------------- Findings: residuals confirmed + observations --------
      evidence.staticFindings = [
        {
          id: 'W387-F6', severity: 'Low', category: 'typography', status: 'partial', confirmedByIndependentAudit: true,
          title: 'Body and view h2 sizes/line-height follow the frozen scale, but the heading family (Georgia) and literal component font sizes are outside the token contract',
          observed: `body ${typography.light.body.fontSize}/${typography.light.body.lineHeight} (matches token, sans family), h2 ${typography.light.heading.fontSize}/${typography.light.heading.lineHeight}, heading family ${typography.light.heading.fontFamily}; frozen families ${JSON.stringify(Object.keys(DESIGN_TOKENS.typography.family))}; literals 12.5px/11.5px/10.5px present (${evidence.static.typography.literalFontSizes} literal font-size declarations in CSS)`,
        },
        {
          id: 'W387-F7', severity: 'Low', category: 'theme coverage', status: 'open', confirmedByIndependentAudit: true,
          title: 'midnight and high-contrast remain outside the frozen light/dark token catalogue',
          observed: `frozen themes ${JSON.stringify(DESIGN_SYSTEM_THEMES)}; CSS has midnight=${evidence.static.themes.midnightSelectorPresent} high-contrast=${evidence.static.themes.highContrastSelectorPresent}; client exposes both=${evidence.static.themes.clientExposesMidnight && evidence.static.themes.clientExposesHighContrast}; these two themes were NOT rendered in this audit`,
        },
        {
          id: 'W387-F8', severity: 'Low', category: 'raw colour values', status: 'partial', confirmedByIndependentAudit: true,
          title: 'Raw hex colours remain outside the generated bridge/theme blocks (code, QR, toast, Google button) and in the client',
          observed: `CSS hex ${evidence.static.rawHex.css.occurrences} occurrences (${evidence.static.rawHex.css.unique} unique; includes the generated bridge), in theme blocks ${evidence.static.rawHex.css.inThemeBlocks}, outside theme blocks ${evidence.static.rawHex.css.outsideThemeBlocks} (${evidence.static.rawHex.css.outsideThemeBlocksUnique} unique across ${evidence.static.rawHex.css.outsideThemeBlockLines} lines), client ${evidence.static.rawHex.client.occurrences} (${evidence.static.rawHex.client.unique} unique)`,
        },
        {
          id: 'W422-OBS-F4-RESIDUAL', severity: 'Low', category: 'RTL / broader physical declarations', status: 'observation — not a regression',
          confirmedByIndependentAudit: false,
          title: 'The W387 "0 physical declarations" claim is scoped to its lexical categories; physical inset shorthand and translateX remain in the mobile drawer/context panel',
          observed: `physical margin/padding/border left|right, left|right:, text-align left|right = 0 as claimed; broader physical inset shorthand with directional values: ${JSON.stringify(evidence.static.rtl.broaderResidual.physicalInsetValues.map((r) => ({ line: r.line, value: r.value })))}; translateX occurrences ${evidence.static.rtl.broaderResidual.translateXCount}. The w406 doc disclosed the mobile drawer transform; the context-panel inset is also physical. Live RTL check exercised the settings/sidebar surfaces only.`,
        },
        {
          id: 'W422-OBS-F2-CATEGORY', severity: 'Info', category: 'status category folding', status: 'observation — unchanged from w406 disclosure',
          confirmedByIndependentAudit: false,
          title: 'categoryOf() still folds some runtime categories (failed->blocked, running->in_progress); all 9 token status CSS rules exist but the real UI samples only rendered a subset',
          observed: `real rendered token keys observed: ${JSON.stringify(realStatusSummary.renderedTokenKeys)}; all 9 states verified via the synthetic CSS probe`,
        },
      ];
      evidence.resolvedFindings = [
        { id: 'W387-F1', severity: 'High', status: 'independently confirmed fixed-verified', evidence: 'bridge equality + sha256 equals generator manifest + 144 generated variables live-computed equal manifest + 18/18 palette roles light+dark incl. borderControl' },
        { id: 'W387-F2', severity: 'Medium', status: 'independently confirmed fixed-verified', evidence: '9/9 status probe fg/bg/border match in light+dark + 9 distinct glyphs + labels/icons equal STATUS_SEMANTICS + real badges carry data-status/icon/label' },
        { id: 'W387-F3', severity: 'Medium', status: 'independently confirmed fixed-verified (sampled)', evidence: `sampled spacing off-scale ${JSON.stringify(spacing.offScaleValues)} / radius off-scale ${JSON.stringify(radius.offScaleValues)}` },
        { id: 'W387-F4', severity: 'Medium', status: 'independently confirmed fixed-verified for the W387 lexical categories; broader residual observed', evidence: '0 physical in W387 categories, 6 [dir=rtl] rules (3 original + 3 SW-610 RTL drawer mirror rules), real RTL switch mirrored sidebar border + conversation-list logical padding' },
        { id: 'W387-F9', severity: 'Medium', status: 'independently confirmed fixed-verified (sampled)', evidence: `localOnly label ${JSON.stringify(allLocalOnly.map((c) => c.effective))} in light+dark; 0 sampled effective targets < 24px; raw checkbox ${allLocalOnly[0]?.raw?.width}x${allLocalOnly[0]?.raw?.height}` },
        { id: 'W387-F5', severity: 'Low', status: 'independently confirmed fixed-verified (sampled)', evidence: `off-scale durations ${JSON.stringify(motion.offScaleDurationsMs)}; timing functions token easings; reduced motion ${reducedMotion.allCheckedPass}` },
      ];
      evidence.findings = evidence.staticFindings;
      evidence.limits = [
        'One desktop Chromium viewport 1440x900, headless real Chromium, six surfaces in light and dark (landing, chat, queue, settings, help modal, owner-read stop-control section). Sampling, not exhaustive route/component coverage.',
        'Midnight and high-contrast were not rendered (out of frozen token contract, W387-F7); only their literal CSS theme blocks and the client theme options were checked statically.',
        'The "0 physical declarations" result is scoped to the W387 lexical categories (margin/padding/border left|right, left/right:, text-align left|right). Physical inset shorthand and translateX remain (recorded as W422-OBS-F4-RESIDUAL); mobile drawer/context-panel RTL was not exercised live.',
        'Live spacing/radius/touch numbers come from the fixed selector/control sample on six surfaces in two themes; unsampled selectors may still carry literal values.',
        'Touch minimum is measured on effective boxes (wrapping label when larger); WCAG 2.5.8 spacing exception is not evaluated; 44px advisory is unmet for many controls (recorded, not a failure).',
        'Contrast is verified for the frozen-token pairs (152/152 self-audit), for all 9 synthetic status probes, and for body text/rendered statuses observed live using an independent WCAG relative-luminance calculation; this is not a full WCAG screen-reader certification.',
        'The negative-control #00ff00/44x22 element is a deliberate comparator probe, not a runtime defect.',
        'w406 evidence was produced on its own branch at base 9a32febc before the merge; this rerun is on merged HEAD with the product files byte-identical to the integration merge a2f0b943 (recorded in claimsComparison.productFilesUnchangedSinceIntegrationMerge).',
        'Console errors were recorded but not asserted zero (the temp runtime answers /api/v1/updates/status with 503, as w406 also recorded). Page errors and non-aborted request failures are asserted zero.',
      ];
      assert.equal(coreMismatches.length, 0, `core SW-406 claim mismatches: ${JSON.stringify(coreMismatches)}`);

      const nonAbortedRequestFailures = evidence.requestFailures.filter((line) => !line.includes('net::ERR_ABORTED'));
      assert.deepEqual(evidence.pageErrors, [], 'no uncaught page errors');
      assert.deepEqual(nonAbortedRequestFailures, [], 'no non-aborted failed requests');

      evidence.ok = true;
      evidence.generatedAt = new Date().toISOString();
      writeEvidence();
    } catch (error) {
      evidence.ok = false;
      evidence.error = String(error?.stack || error);
      try { writeEvidence(); } catch { /* best effort */ }
      throw error;
    } finally {
      try { if (context) await context.close(); } catch { /* best effort */ }
      try { if (reducedContext) await reducedContext.close(); } catch { /* best effort */ }
      try { if (runtime?.scheduler?.stop) await runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* best effort */ }
      try { if (runtime?.db) runtime.db.close(); } catch { /* best effort */ }
      try { if (server && typeof server.close === 'function') await new Promise((res) => server.close(res)); } catch { /* best effort */ }
      try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
      try { if (browser) await browser.close(); } catch { /* best effort */ }
      try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
      for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
      for (const [key, value] of savedShallEnv) process.env[key] = value;
    }
  } catch (error) {
    // Errors before the browser block (e.g. w406 evidence unreadable) still leave
    // an honest failed evidence file when an evidence path was requested.
    evidence.ok = false;
    evidence.error = String(error?.stack || error);
    evidence.finishedAt = new Date().toISOString();
    if (evidencePath) {
      try { mkdirSync(dirname(evidencePath), { recursive: true }); writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`); } catch { /* best effort */ }
    }
    throw error;
  }
});
