// V10 P1-01 / SW-387 / H05 — independent design-token conformance audit.
//
// SW-406 RE-BASELINE (post-wiring): the token bridge (packages/shall-product/src/
// designTokenCss.js) is now embedded in v3-style.css, the 9 token statuses are
// rendered from --shall-status-* vars with per-state DOM icons, the RTL rules are
// logical and the routing-tester checkbox label meets 24px. The static/live
// expectations below were flipped from "drift reproduced" to the measured
// post-fix contract by the SW-406 wiring owner; no threshold was weakened, no
// check was removed, the env gates and negative controls are unchanged.
//
// Default runs skip the live audit. Run explicitly (real Chromium, temp runtime,
// loopback test IdP):
//
//   SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1 \
//   SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE_EVIDENCE=reports/evidence/v10-p101-design-token-conformance-2026-12-23.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v10-p101-design-token-conformance.test.js
//
// The audit is read-only: it imports the frozen `designSystemTokens.js` core and
// compares it with the actual runtime CSS/computed styles in Chromium. It adds
// no runtime wiring and changes no product source. The always-run static test
// records the raw-hex baseline; the opt-in live test boots an isolated temp
// runtime (in-memory SQLite through migrations, temp dataDir, dynamic loopback
// port, loopback test IdP), signs in as the owner, samples the six primary
// surfaces in light and dark, and measures:
//   - palette CSS custom properties and computed colours
//   - spacing / radius / typography values
//   - the focus-visible ring and effective touch targets (label-aware)
//   - rendered status labels + non-colour cues, and an all-status CSS probe
//   - RTL mirroring + physical vs logical CSS properties
//   - prefers-reduced-motion computed behaviour
//   - a deliberately wrong computed colour and size (negative control)
// It also counts raw hardcoded hex values in v3-style.css / v3-client.js.
//
// A successful test means the post-fix contract holds on the sampled surfaces
// and any remaining (low) drift is recorded honestly in `findings`.
// The evidence JSON carries the exact observations and the residual findings.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import {
  DESIGN_TOKENS,
  DESIGN_SYSTEM_FORMAT,
  auditDesignSystem,
  evaluateTouchTarget,
  focusRing,
  normalizeStatusKey,
} from '../../../packages/shall-product/src/designSystemTokens.js';

const RUN_LIVE = process.env.SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CSS_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-style.css');
const CLIENT_PATH = resolve(REPO_ROOT, 'apps/local-runtime/src/v3-client.js');
const RUNTIME_SRC_DIR = resolve(REPO_ROOT, 'apps/local-runtime/src');
const SCOPE_FILES = [
  'apps/local-runtime/src/v3-style.css',
  'apps/local-runtime/src/v3-client.js',
  'apps/local-runtime/test/v10-p101-design-token-conformance.test.js',
  'apps/local-runtime/test/v10-p101-token-integration.test.js',
  'docs/implementation/workstreams/v10-p101-token-integration.md',
  'reports/evidence/v10-p101-token-integration-w406-2026-12-23.json',
];
const THEMES = ['light', 'dark'];

// VANTHOR-UI-BRAND (d7ed0561) intentionally re-points the generated palette
// through the :root override block in v3-style.css. These are the approved
// Vanthor values (obsidian #141614, warm ivory #F4F3EF, graphite #292B32,
// platinum #DADCE5). Semantic signal colours (warm/green/red/orange/blue) and
// every non-colour token stay exactly as DESIGN_TOKENS defines them.
const VANTHOR_BRAND_RAW = Object.freeze({
  light: Object.freeze({
    bg: '#F4F3EF', surface: '#DADCE5',
    surface2: 'color-mix(in srgb, #DADCE5 88%, #141614)',
    surface3: 'color-mix(in srgb, #DADCE5 78%, #141614)',
    text: '#141614', muted: '#292B32',
    line: 'color-mix(in srgb, #292B32 20%, #F4F3EF)',
    lineStrong: 'color-mix(in srgb, #292B32 42%, #F4F3EF)',
    borderControl: '#292B32', accent: '#141614', accentHover: '#292B32',
    accentInk: '#F4F3EF', accentSoft: '#DADCE5',
  }),
  dark: Object.freeze({
    bg: '#141614', surface: '#292B32',
    surface2: 'color-mix(in srgb, #292B32 88%, #DADCE5)',
    surface3: 'color-mix(in srgb, #292B32 78%, #DADCE5)',
    text: '#F4F3EF', muted: '#DADCE5',
    line: 'color-mix(in srgb, #DADCE5 20%, #292B32)',
    lineStrong: 'color-mix(in srgb, #DADCE5 45%, #292B32)',
    borderControl: '#DADCE5', accent: '#F4F3EF', accentHover: '#DADCE5',
    accentInk: '#141614', accentSoft: '#292B32',
  }),
});
// Browser-computed 8-bit values of the four color-mix() brand tokens
// (Chromium serializes those as color(srgb ...); see rgbToHex below).
const VANTHOR_COLOR_MIX_RESOLVED = Object.freeze({
  light: Object.freeze({ surface2: '#c2c4cc', surface3: '#aeb0b7', line: '#cbcbc9', lineStrong: '#9f9fa0' }),
  dark: Object.freeze({ surface2: '#3e4047', surface3: '#505259', line: '#4c4e56', lineStrong: '#797b83' }),
});
function effectivePaletteRaw(theme, role) {
  const override = VANTHOR_BRAND_RAW[theme];
  if (override && Object.prototype.hasOwnProperty.call(override, role)) return override[role];
  return DESIGN_TOKENS.colors[theme][role];
}
function effectivePaletteHex(theme, role) {
  const resolved = VANTHOR_COLOR_MIX_RESOLVED[theme];
  if (resolved && Object.prototype.hasOwnProperty.call(resolved, role)) return resolved[role];
  return String(effectivePaletteRaw(theme, role)).toLowerCase();
}
const cssValueNorm = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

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
  ? 'opt-in live V10 P1-01 design-token conformance audit: set SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

// ---------------------------------------------------------------------------
// Static source probe (always runs)
// ---------------------------------------------------------------------------
const HEX_COLOR_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;

function hexOccurrences(text) {
  const out = [];
  for (const match of text.matchAll(HEX_COLOR_RE)) {
    out.push({
      value: match[0],
      normalized: match[0].toLowerCase(),
      line: text.slice(0, match.index).split('\n').length,
    });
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

function sourceAudit() {
  const css = readFileSync(CSS_PATH, 'utf8');
  const client = readFileSync(CLIENT_PATH, 'utf8');
  const cssHex = hexOccurrences(css);
  const cssLines = css.split('\n');
  const firstBaseRule = cssLines.findIndex((line) => line.trimStart().startsWith('* {'));
  assert.ok(firstBaseRule > 0, 'v3-style.css has the theme block before the base rules');
  const inTheme = cssHex.filter((item) => item.line <= firstBaseRule + 1);
  const outside = cssHex.filter((item) => item.line > firstBaseRule + 1);
  const clientHex = hexOccurrences(client);
  const cssCustomProperties = [...new Set([...css.matchAll(/--[a-zA-Z0-9-]+\s*:/g)].map((m) => m[0].replace(/\s*:$/, '')))].sort();
  const runtimeFiles = readdirSync(RUNTIME_SRC_DIR).filter((name) => /\.(js|css|html)$/.test(name));
  const wiringHits = runtimeFiles.filter((name) => {
    const text = readFileSync(join(RUNTIME_SRC_DIR, name), 'utf8');
    return /designSystemTokens|DESIGN_TOKENS\b|resolveToken\s*\(|tokenCssValue\s*\(/.test(text);
  });
  const physical = {
    marginLeftRightDeclarations: (css.match(/(?<![-\w])margin-(?:left|right)\s*:/g) || []).length,
    paddingLeftRightDeclarations: (css.match(/(?<![-\w])padding-(?:left|right)\s*:/g) || []).length,
    borderLeftRightDeclarations: (css.match(/(?<![-\w])border-(?:left|right)(?:-[a-z]+)?\s*:/g) || []).length,
    leftRightDeclarations: (css.match(/(?<![-\w])(?:left|right)\s*:/g) || []).length,
    textAlignLeftRightDeclarations: (css.match(/text-align\s*:\s*(?:left|right)\b/g) || []).length,
  };
  const physicalPropertyCount = physical.marginLeftRightDeclarations + physical.paddingLeftRightDeclarations
    + physical.borderLeftRightDeclarations + physical.leftRightDeclarations;
  const rtlSelectorCount = (css.match(/\[dir=["']?rtl["']?\]/g) || []).length;
  const logicalMentions = (css.match(/(?:margin|padding)-(?:inline|block)-(?:start|end)\b/g) || []).length;
  const transitionDeclarations = [...new Set((css.match(/transition\s*:[^;]+;/g) || []).map((text) => text.replace(/\s+/g, ' ').trim()))].sort();
  const transitionDurationsMs = [...new Set((css.match(/transition\s*:[^;]+;?/g) || [])
    .flatMap((text) => (text.match(/(?:\d+(?:\.\d+)?|\.\d+)(?:ms|s)\b/g) || []))
    .map((token) => (token.endsWith('ms') ? Number.parseFloat(token) : Number.parseFloat(token) * 1000))
    .filter((value) => Number.isFinite(value)))].sort((a, b) => a - b);
  const tokenDurationsMs = Object.values(DESIGN_TOKENS.motion.duration).map(Number);
  const offScaleDurationsMs = transitionDurationsMs.filter((value) => !tokenDurationsMs.includes(value));
  const extraThemes = [...new Set([...css.matchAll(/\[data-theme=["'](midnight|high-contrast)["']\]/g)].map((m) => m[1]))].sort();
  return {
    cssFile: 'apps/local-runtime/src/v3-style.css',
    clientFile: 'apps/local-runtime/src/v3-client.js',
    tokenFile: 'packages/shall-product/src/designSystemTokens.js',
    rawHex: {
      css: { ...summarizeHex(cssHex), inThemeBlocks: inTheme.length, inThemeBlocksUnique: new Set(inTheme.map((item) => item.normalized)).size, outsideThemeBlocks: outside.length, outsideThemeBlocksUnique: new Set(outside.map((item) => item.normalized)).size, outsideThemeBlockLines: new Set(outside.map((item) => item.line)).size },
      client: summarizeHex(clientHex),
      combinedOccurrences: cssHex.length + clientHex.length,
      combinedUnique: new Set([...cssHex, ...clientHex].map((item) => item.normalized)).size,
      topOutsideThemeBlockColors: [...new Set(outside.map((item) => item.normalized))].slice(0, 40),
    },
    cssCustomProperties: { names: cssCustomProperties, count: cssCustomProperties.length },
    tokenWiring: {
      runtimeFilesScanned: runtimeFiles.length,
      filesReferencingTokenCore: wiringHits,
      wired: wiringHits.length > 0,
      borderControlValuesPresentInCss: /#877763|#948a7d|border-control|borderControl/i.test(css),
      // SW-406: the generated bridge namespaces its tokens with --shall-*.
      cssCustomPropertiesForSpacing: cssCustomProperties.filter((name) => /^--(?:shall-)?space/.test(name)),
      cssCustomPropertiesForFocus: cssCustomProperties.filter((name) => /^--(?:shall-)?focus/.test(name)),
      cssCustomPropertiesForMotion: cssCustomProperties.filter((name) => /^--(?:shall-)?motion/.test(name)),
      cssCustomPropertiesForTouch: cssCustomProperties.filter((name) => /^--(?:shall-)?touch/.test(name)),
    },
    themes: {
      shippedThemeSelectors: ['light', ...extraThemes, 'dark'],
      extraThemesWithoutFrozenTokens: extraThemes,
    },
    rtl: {
      selectorCount: rtlSelectorCount,
      physicalPropertyDeclarations: physical,
      physicalPropertyDeclarationTotal: physicalPropertyCount,
      logicalMarginPaddingMentions: logicalMentions,
    },
    motion: {
      transitionDeclarations,
      transitionDeclarationsCount: transitionDeclarations.length,
      durationsMsObservedInSource: transitionDurationsMs,
      tokenDurationsMs,
      offScaleDurationsMs,
    },
  };
}

test('V10 P1-01 design-token conformance — static post-wiring token + raw-hex baseline', () => {
  const audit = auditDesignSystem();
  assert.equal(audit.ok, true, 'the frozen token self-audit is clean');
  assert.equal(DESIGN_SYSTEM_FORMAT, 'shall-design-system-tokens-v1');
  assert.equal(Object.isFrozen(DESIGN_TOKENS), true);
  const source = sourceAudit();
  // SW-406 post-wiring baseline. The 9,123-char generated DESIGN_TOKENS bridge is
  // embedded in v3-style.css (adding its hex leaves inside the theme-token area)
  // and the hand-written status hex rules are gone, so the pre-wiring 129/70/59/21
  // baseline moved to 155/130/25/166. SW-586 then replaced the fixed-dark rich
  // code-block/diff hex literals with token vars and SW-610 added the RTL drawer
  // mirror rules, so the pre-Vanthor baseline was 143/130/13/166. VER-BRAND added
  // the Vanthor monochrome palette override block (38 palette hex literals in 30
  // theme-token lines: same existing --shall-color-* / --shall-focus-* names), so
  // the current baseline is 181/168/13/166.
  // (outside theme blocks 13 occurrences / 13 unique / 7 lines; rtl 6). Recorded
  // exactly so a silent source change still changes this audit result rather
  // than being averaged away.
  assert.equal(source.rawHex.css.occurrences, 181, 'v3-style.css raw hex baseline (Vanthor palette override adds 38 existing-token literals)');
  assert.equal(source.rawHex.css.inThemeBlocks, 168, 'v3-style.css theme-block hex baseline (generated bridge + out-of-contract themes + Vanthor palette override)');
  assert.equal(source.rawHex.css.outsideThemeBlocks, 13, 'v3-style.css non-theme raw hex baseline (was 59 before SW-406, 25 before SW-586)');
  assert.equal(source.rawHex.css.outsideThemeBlocksUnique, 13);
  assert.equal(source.rawHex.css.outsideThemeBlockLines, 7);
  assert.equal(source.rawHex.client.occurrences, 52, 'v3-client.js raw hex baseline');
  assert.equal(source.cssCustomProperties.count, 166, 'legacy aliases + generated --shall-* custom properties');
  assert.deepEqual(source.rawHex.topOutsideThemeBlockColors.includes('#f97316'), true);
  assert.equal(source.tokenWiring.wired, true, 'the DESIGN_TOKENS bridge is wired into apps/local-runtime/src (v3-style.css + v3-client.js)');
  assert.equal(source.tokenWiring.borderControlValuesPresentInCss, true, 'generated borderControl token values/names are in the runtime CSS');
  assert.ok(source.cssCustomProperties.names.includes('--shall-color-border-control'));
  assert.equal(source.tokenWiring.cssCustomPropertiesForSpacing.length, 11, 'spacing scale variables exist');
  assert.ok(source.tokenWiring.cssCustomPropertiesForSpacing.includes('--shall-space-4'));
  assert.equal(source.tokenWiring.cssCustomPropertiesForFocus.length, 8, 'focus variables exist (direct + derived)');
  assert.ok(source.tokenWiring.cssCustomPropertiesForFocus.includes('--shall-focus-ring'));
  assert.equal(source.tokenWiring.cssCustomPropertiesForMotion.length, 11, 'motion variables exist (durations, easings, reduced-motion policy)');
  assert.deepEqual(source.tokenWiring.cssCustomPropertiesForTouch, ['--shall-touch-advisory', '--shall-touch-minimum']);
  assert.deepEqual(source.themes.extraThemesWithoutFrozenTokens, ['high-contrast', 'midnight']);
  assert.equal(source.rtl.selectorCount, 6, 'the three language-specific [dir=rtl] rules + the three SW-610 RTL drawer mirror rules remain (was 23)');
  assert.equal(source.rtl.physicalPropertyDeclarationTotal, 0, 'no physical margin/padding/border/left-right declarations remain (was 39)');
  assert.equal(source.rtl.physicalPropertyDeclarations.textAlignLeftRightDeclarations, 0, 'no physical text-align left/right remains (was 14)');
  assert.deepEqual(source.motion.offScaleDurationsMs, [], 'all source transition durations reference the frozen motion scale');
  assert.equal(source.motion.durationsMsObservedInSource.length, 0, 'transitions reference motion token vars (no literal duration in source)');
  assert.equal(source.motion.tokenDurationsMs.includes(150), false);
  assert.equal(source.motion.tokenDurationsMs.includes(200), false);
});

// ---------------------------------------------------------------------------
// Colour / scale helpers shared by the live audit and its negative controls
// ---------------------------------------------------------------------------
function hexToRgbString(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
function rgbToHex(value) {
  const text = String(value || '').trim();
  const m = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:[,\s/]+([0-9.]+))?\s*\)$/i.exec(text);
  if (m) {
    const alpha = m[4] === undefined ? 1 : Number.parseFloat(m[4]);
    if (Number.isFinite(alpha) && alpha < 1) return null;
    const toHex = (v) => Number.parseFloat(v).toString(16).padStart(2, '0');
    return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
  }
  // Chromium serializes a resolved color-mix(in srgb, …) as color(srgb r g b)
  // with 0..1 float channels. Round to the nearest 8-bit channel so a brand
  // color-mix token can be compared with its expected computed value.
  const c = /^color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+))?\s*\)$/i.exec(text);
  if (c) {
    const alpha = c[4] === undefined ? 1 : Number.parseFloat(c[4]);
    if (Number.isFinite(alpha) && alpha < 1) return null;
    const toHex = (v) => Math.round(Number.parseFloat(v) * 255).toString(16).padStart(2, '0');
    return `#${toHex(c[1])}${toHex(c[2])}${toHex(c[3])}`;
  }
  return null;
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
function normalizeEasing(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }

const SPACING_BY_VALUE = new Map(Object.entries(DESIGN_TOKENS.spacing).map(([key, value]) => [Number(value), `spacing.${key}`]));
const RADIUS_BY_VALUE = new Map(Object.entries(DESIGN_TOKENS.radius).map(([key, value]) => [Number(value), `radius.${key}`]));
const TOKEN_EASINGS_NORMALIZED = Object.values(DESIGN_TOKENS.motion.easing).map(normalizeEasing);

// Palette role -> CSS custom property candidates. SW-406: the runtime now reads
// the generated DESIGN_TOKENS bridge directly (--shall-color-*), including the
// previously missing borderControl role. The legacy --bg/--accent aliases point
// at the same generated variables for light/dark (checked by the integration test).
const PALETTE_VAR_CANDIDATES = {
  bg: ['--shall-color-bg'], surface: ['--shall-color-surface'], surface2: ['--shall-color-surface-2'], surface3: ['--shall-color-surface-3'],
  text: ['--shall-color-text'], muted: ['--shall-color-muted'], line: ['--shall-color-line'], lineStrong: ['--shall-color-line-strong'],
  borderControl: ['--shall-color-border-control'],
  accent: ['--shall-color-accent'], accentHover: ['--shall-color-accent-hover'], accentInk: ['--shall-color-accent-ink'], accentSoft: ['--shall-color-accent-soft'],
  warm: ['--shall-color-warm'], green: ['--shall-color-green'], red: ['--shall-color-red'], orange: ['--shall-color-orange'], blue: ['--shall-color-blue'],
};
const EXTRA_VAR_CANDIDATES = ['--shall-space-4', '--shall-focus-width', '--shall-motion-duration-fast', '--shall-touch-minimum'];
const ALL_VAR_CANDIDATES = [...new Set([...Object.values(PALETTE_VAR_CANDIDATES).flat(), ...EXTRA_VAR_CANDIDATES])];

// Token status key -> the CSS class the current client actually emits
// (categoryOf maps failed/blocked -> st-blocked and running -> st-in_progress).
const STATUS_CLASS_BY_KEY = {
  in_progress: 'st-in_progress', done: 'st-done', blocked: 'st-blocked', pending: 'st-pending',
  needs_action: 'st-action_required', paused: 'st-paused', failed: 'st-failed',
  cancelled: 'st-cancelled', verifying: 'st-verifying',
};

const SURFACES = [
  { id: 'landing', label: 'Landing / Home', view: 'home', scope: '#v3-view', marker: 'home h2 + status cards' },
  { id: 'chat', label: 'Chat', view: 'chat', scope: '#v3-view', marker: '#v3-input composer' },
  { id: 'settings', label: 'Settings', view: 'settings', scope: '#v3-view', marker: '#v3-settings-search + settings cards' },
  { id: 'queue', label: 'Queue', view: 'queue', scope: '#v3-view', marker: '#v3-view article.card queue rows' },
  { id: 'help', label: 'Help Center (modal)', view: 'help', scope: '#v3-help-center .help-dialog', marker: '#v3-help-center .help-dialog + #v3-help-search' },
  { id: 'stop-control', label: 'Stop control (Settings V7 Controls)', view: 'stop-control', scope: '#v3-settings-v7-controls', marker: '#v7stop-request-btn after owner status read' },
];

const SPACING_SELECTORS = [
  '.card', '.btn', '.btn.small', '.btn.primary', '.input', '.composer', '.sidebar', '.topbar', '.view', '.status',
  '.queue-tray', '.queue-row', '.view-title-row', '.primary-tabs', '.primary-tab', '.help-dialog', '.help-search-input',
  '.help-nav-item', '#v7stop-request-btn', '.v7stop-form', '.v7-fieldset', '#v3-settings-v7-controls .v7-row', '.toast',
];

const LIMITS = [
  'One desktop Chromium viewport 1440x900 only (no phone/tablet/native app/screen-reader pass).',
  'Six sampled surfaces in light and dark: landing, chat, settings, queue, help modal, and the owner-read stop-control section. This is a sample, not full coverage of every route, dialog, settings card, generated component or interaction state.',
  'Computed style sampling uses visible elements only and covers a fixed selector set; spacing/radius/touch counts are sample counts, not an exhaustive component inventory.',
  'Spacing/radius/touch on hidden/offscreen cards are included when they have a layout box (scroll position is not clipped); visibility depends on the settings card state. Disabled controls are counted for size but not treated as actionable.',
  'Touch-target minimum is measured on the effective box: a wrapped label enlarges a checkbox input target. The WCAG 2.5.8 spacing exception is not evaluated. Inline text links are not included in the control sample.',
  'RTL is exercised with the real language switch (English -> Arabic) on the Settings view; the synthetic .conversation-list CSS probe demonstrates one unmirrored physical declaration, not every RTL layout.',
  'Reduced motion is checked with Chromium emulation prefers-reduced-motion: reduce on the landing view for a representative element set; the existing documented logo-motion explicit-On exception is not exercised end to end here.',
  'The deliberately wrong #00ff00/23x24 probe element is a negative control for the comparator, not a runtime UI defect.',
  'Raw hex counts are lexical occurrences (3/4/6/8-digit #hex) in v3-style.css and v3-client.js; color-mix, rgb()/rgba(), named colours and inline SVG attributes are outside that lexical count.',
  'This audit records drift; it does not modify or wire any runtime source, token, CSS or client file. Token contrast/self-audit results are the frozen module self-check, not a new independent contrast evaluation of every rendered pair.',
];

// ---------------------------------------------------------------------------
// Live Chromium audit helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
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
      verifiedAt: new Date().toISOString(), method: 'w387-design-audit-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: 'https://accounts.google.com',
    subject, idempotencyKey: `w387-design-audit-link-${subject}`,
  });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w387-design-audit-verified-identity' } });
}

async function waitForLanding(page) {
  await page.waitForFunction(() => {
    const view = document.querySelector('#v3-view');
    return Boolean(view && view.querySelector('h2') && view.querySelectorAll('.status').length >= 1 && view.innerText.trim().length > 20);
  }, null, { timeout: 30000 });
}
async function waitForChat(page) {
  await page.waitForFunction(() => Boolean(document.querySelector('#v3-input') && document.querySelector('#v3-view h2')), null, { timeout: 30000 });
}
async function waitForSettings(page) {
  await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
  await page.waitForFunction(() => document.querySelectorAll('#v3-view [data-settings-card]').length > 0, null, { timeout: 30000 });
}
async function waitForQueue(page) {
  await page.waitForFunction(() => {
    const view = document.querySelector('#v3-view');
    return view?.querySelector('h2')?.innerText.trim() === 'Queue' && view.querySelectorAll('article.card').length > 0;
  }, null, { timeout: 20000 });
}

// Collect all audit-relevant computed facts for one surface while the real page
// is loaded. The evaluator is deliberately DOM-only (the v3 client is an ES
// module, so its state is not a window global).
async function collectSurface(page, { id, label, theme, scopeSelector, varCandidates }) {
  return page.evaluate(({ id, label, theme, scopeSelector, varCandidates }) => {
    const docEl = document.documentElement;
    const isVisible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const firstVisible = (selector, root = document) => {
      for (const el of root.querySelectorAll(selector)) if (isVisible(el)) return el;
      return null;
    };
    const scope = document.querySelector(scopeSelector) || document.body;
    const colorOf = (el) => {
      if (!el) return null;
      const style = getComputedStyle(el);
      return { backgroundColor: style.backgroundColor, color: style.color, borderTopColor: style.borderTopColor };
    };
    const view = document.querySelector('#v3-view');
    const scopedCard = scope.matches('.card') && isVisible(scope) ? scope : null;
    const card = scopedCard || firstVisible('.card.setting-card:not(.update-center)', scope) || firstVisible('.card', scope) || firstVisible('.card', document);
    const primary = firstVisible('.btn.primary:not(:disabled)', document);
    const composer = firstVisible('.composer', document);
    const dialog = firstVisible('.help-dialog', document);

    const cssVars = Object.fromEntries(Object.keys(varCandidates).map((role) => {
      const names = varCandidates[role];
      let chosen = names[0];
      let value = '';
      for (const name of names) {
        const found = getComputedStyle(docEl).getPropertyValue(name).trim();
        if (found) { chosen = name; value = found; break; }
      }
      return [role, { name: chosen, candidates: names, value, defined: Boolean(value) }];
    }));
    // Candidate vars that are not palette roles (SW-406: generated --shall-* names).
    const extraVars = {};
    for (const name of ['--shall-space-4', '--shall-focus-width', '--shall-motion-duration-fast', '--shall-touch-minimum']) {
      extraVars[name] = getComputedStyle(docEl).getPropertyValue(name).trim();
    }

    const spacing = [];
    const selectors = [
      '.card', '.btn', '.btn.small', '.btn.primary', '.input', '.composer', '.sidebar', '.topbar', '.view', '.status',
      '.queue-tray', '.queue-row', '.view-title-row', '.primary-tabs', '.primary-tab', '.help-dialog', '.help-search-input',
      '.help-nav-item', '#v7stop-request-btn', '.v7stop-form', '.v7-fieldset', '#v3-settings-v7-controls .v7-row', '.toast',
    ];
    for (const selector of selectors) {
      const el = firstVisible(selector, document);
      if (!el) continue;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      spacing.push({
        selector,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' '),
        gap: style.gap || style.rowGap || '',
        borderRadius: style.borderRadius,
        transitionDuration: style.transitionDuration,
        transitionTimingFunction: style.transitionTimingFunction,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      });
    }

    const statuses = [...scope.querySelectorAll('.status')].filter(isVisible).map((el) => {
      const style = getComputedStyle(el);
      const before = getComputedStyle(el, '::before');
      return {
        className: typeof el.className === 'string' ? el.className : '',
        label: (el.innerText || '').trim(),
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderColor: style.borderTopColor,
        beforeContent: before.content,
        hasElementIcon: Boolean(el.querySelector('svg,img,[data-icon]')),
        hasAriaHiddenGlyph: Boolean(el.querySelector('[aria-hidden="true"]')),
        icon: el.querySelector('[data-icon]')?.getAttribute('data-icon') || null,
        statusKey: el.getAttribute('data-status') || null,
      };
    });

    // Touch targets: the effective target may be a wrapping <label>, which is
    // the browser/assistive hit target for a checkbox/radio. Raw box and
    // effective box are both recorded so the choice is auditable.
    const rawControls = [...scope.querySelectorAll('button, select, input, textarea, a.btn, [role="button"]')].filter(isVisible);
    const controls = rawControls.map((el) => {
      const rawRect = el.getBoundingClientRect();
      const raw = { width: Math.round(rawRect.width * 10) / 10, height: Math.round(rawRect.height * 10) / 10 };
      let effective = raw;
      let effectiveKind = 'element';
      const label = el.tagName === 'INPUT' ? el.closest('label') : null;
      if (label && isVisible(label)) {
        const lr = label.getBoundingClientRect();
        const labelRect = { width: Math.round(lr.width * 10) / 10, height: Math.round(lr.height * 10) / 10 };
        if (labelRect.width >= raw.width && labelRect.height >= raw.height) {
          effective = labelRect; effectiveKind = 'wrapping-label';
        }
      }
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        className: typeof el.className === 'string' ? el.className.slice(0, 100) : '',
        type: el.getAttribute('type') || '',
        text: (el.innerText || el.getAttribute('aria-label') || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        labelText: label ? label.innerText.trim().replace(/\s+/g, ' ').slice(0, 140) : null,
        disabled: el.disabled === true,
        raw, effective, effectiveKind,
      };
    });
    const touch = {
      total: controls.length,
      belowMinimum: controls.filter((c) => c.effective.width < 24 || c.effective.height < 24),
      belowAdvisory: controls.filter((c) => c.effective.width < 44 || c.effective.height < 44).length,
      rawBelowMinimum: controls.filter((c) => c.raw.width < 24 || c.raw.height < 24).length,
      rawCheckboxes: controls.filter((c) => c.tag === 'input' && ['checkbox', 'radio'].includes(c.type)).length,
      controls,
    };

    const headingEl = firstVisible('h2', scope) || firstVisible('h2', document);
    return {
      id, label, theme,
      url: location.href,
      themeObserved: docEl.dataset.theme,
      dir: docEl.dir,
      lang: docEl.lang,
      heading: headingEl ? headingEl.innerText.trim().slice(0, 160) : '',
      scopeSelector,
      scopeIsVisible: Boolean(firstVisible(scopeSelector, document)),
      scopeTextLength: (scope.innerText || '').trim().length,
      markers: {
        view: Boolean(view),
        scopePresent: Boolean(document.querySelector(scopeSelector)),
        cardCount: document.querySelectorAll(scopeSelector + ' .card').length,
        statusCount: scope.querySelectorAll('.status').length,
        buttonCount: scope.querySelectorAll('button').length,
        helpDialog: Boolean(document.querySelector('#v3-help-center .help-dialog')),
        helpSearch: Boolean(document.querySelector('#v3-help-search')),
        stopRequestButton: Boolean(document.querySelector('#v7stop-request-btn')),
        stopToolbar: Boolean(document.querySelector('#v7stop-toolbar-btn')) || Boolean(document.querySelector('[data-v7stop-refresh]')),
        stopNoBarrier: Boolean(document.querySelector('[data-v7stop-no-barriers]')),
      },
      paletteVars: cssVars,
      extraVars,
      colors: {
        body: colorOf(document.body),
        view: colorOf(view),
        scope: colorOf(scope),
        card: colorOf(card),
        primary: colorOf(primary),
        composer: colorOf(composer),
        dialog: colorOf(dialog),
      },
      statuses,
      spacing,
      touch,
    };
  }, { id, label, theme, scopeSelector, varCandidates });
}

async function readStatusProbe(page, classByKey, labels) {
  return page.evaluate(({ classByKey, labels }) => {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-9999px;top:0;color:rgb(1,2,3);';
    document.body.appendChild(host);
    const out = {};
    for (const [key, className] of Object.entries(classByKey)) {
      const el = document.createElement('span');
      el.className = `status ${className}`;
      el.textContent = labels[key] || 'Probe';
      host.appendChild(el);
      const style = getComputedStyle(el);
      const before = getComputedStyle(el, '::before');
      out[key] = {
        className,
        text: labels[key] || 'Probe',
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderColor: style.borderTopColor,
        beforeContent: before.content,
        display: style.display,
        padding: style.padding,
      };
    }
    host.remove();
    return out;
  }, { classByKey, labels });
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

async function readTypography(page) {
  return page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const heading = document.querySelector('#v3-view h2');
    const brand = document.querySelector('.brand-name');
    const hs = heading ? getComputedStyle(heading) : null;
    const bs = brand ? getComputedStyle(brand) : null;
    return {
      body: { fontSize: body.fontSize, lineHeight: body.lineHeight, fontFamily: body.fontFamily },
      heading: hs ? { fontSize: hs.fontSize, lineHeight: hs.lineHeight, fontFamily: hs.fontFamily, text: heading.innerText.slice(0, 80) } : null,
      brand: bs ? { fontFamily: bs.fontFamily, fontSize: bs.fontSize } : null,
    };
  });
}

async function readFocus(page) {
  // A real Tab keystroke establishes Chromium's keyboard modality, then focus
  // lands on a real settings theme button so :focus-visible is truthfully true.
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
      theme: document.documentElement.dataset.theme,
    };
  });
}

// ---------------------------------------------------------------------------
// The opt-in live audit
// ---------------------------------------------------------------------------
test('V10 P1-01 design-token conformance — real Chromium runtime light/dark surfaces, status, RTL, reduced motion, negative control', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const startedAt = new Date().toISOString();
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'w387-design-owner@shall.test';
  process.env.SHALL_OWNER_NAME = 'W387 Design Owner';

  const git = (args) => { try { return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); } catch { return null; } };
  // W761-F12: derive the identity from the checkout this run actually uses.
  // The earlier gate hardcoded the author branch and worktree, so the same
  // audit could never be re-run from another worker's (or the integrator's)
  // worktree. Gate on run-environment truth instead: recorded == observed and
  // a negative control proves the same predicate rejects a wrong branch.
  const actualBranch = git(['branch', '--show-current']);
  const actualTopLevel = git(['rev-parse', '--show-toplevel']);
  const branchMatchesRun = (declared, actual) => typeof actual === 'string' && actual.length > 0 && declared === actual;
  const wrongBranchRejected = branchMatchesRun(`${actualBranch || 'detached'}-not-this-run`, actualBranch) === false;
  const worktreeMatchesRun = (recorded, topLevel) => typeof recorded === 'string' && recorded.length > 0
    && typeof topLevel === 'string' && recorded === basename(topLevel)
    && topLevel === REPO_ROOT;
  const wrongWorktreeRejected = worktreeMatchesRun('worker-000-not-this-worktree', actualTopLevel) === false;
  const evidence = {
    schema: 'shall.v10.p101DesignTokenConformanceAudit.v1',
    kind: 'v10-p101-design-token-conformance',
    title: 'V10 P1-01 design-token conformance — post-wiring live runtime/computed-style audit (SW-387 audit re-baselined by SW-406)',
    task: 'SW-406/P1-01/H05 (SW-387 conformance audit, post-wiring re-baseline)',
    generatedAt: null, asOfLocal: '2026-12-23 (Asia/Dubai)',
    branch: actualBranch,
    baseCommit: git(['rev-parse', 'HEAD']),
    baseCommitShort: (git(['rev-parse', '--short', 'HEAD']) || '').slice(0, 7),
    worktree: actualTopLevel ? basename(actualTopLevel) : null,
    node: process.version, platform: process.platform, architecture: process.arch,
    browserVersion: null,
    evidenceLabel: 'FIXTURE_TESTED_POST_FIX',
    sourceEditsByAudit: 0,
    scopeFilesAdded: SCOPE_FILES,
    noSourceEdits: false,
    rebaselinedBy: 'SW-406/P1-01/H05 token integration (post-wiring assertions; no threshold weakened)',
    harness: {
      runtime: 'fresh temp backend: in-memory SQLite through all migrations, temp dataDir, dynamic loopback port, autoStartScheduler:false',
      idp: 'loopback test IdP (startLoopbackTestIdentityProvider, SHALL_TEST_ONLY_IDP=1) + browser sign-in click; owner session; real workspace/project route access',
      browser: 'Playwright playwright-core 1.66.1, headless Chromium (real browser binary), 1440x900 viewport',
      auth: 'one linked owner; real /v3 owner UI; no production data, no external network, no provider call',
      fixture: 'one temp project + one queued prompt created through real owner API so queue/status surfaces have queued data. Prompt worker not started; no model/provider call.',
      screenshots: 'none (evidence JSON only, per scope)',
      code: 'apps/local-runtime/src/v3-client.js + v3-style.css served by createApp temp runtime',
    },
    sourceAudit: null,
    tokenSelfAudit: null,
    tokenValues: {
      format: DESIGN_SYSTEM_FORMAT,
      colors: DESIGN_TOKENS.colors,
      spacing: DESIGN_TOKENS.spacing,
      radius: DESIGN_TOKENS.radius,
      focus: DESIGN_TOKENS.focus,
      touch: DESIGN_TOKENS.touch,
      motion: DESIGN_TOKENS.motion,
      typography: DESIGN_TOKENS.typography,
    },
    sampledSurfaces: [],
    themes: {},
    paletteChecks: null,
    computedColorChecks: null,
    statusChecks: null,
    spacing: null,
    radius: null,
    typographyChecks: null,
    focusChecks: null,
    touchTargets: null,
    rtl: null,
    reducedMotion: null,
    negativeControl: null,
    findings: [],
    passes: [],
    limits: LIMITS,
    consoleErrors: [], pageErrors: [], requestFailures: [], httpFailures: [],
    startedAt, finishedAt: null, ok: false,
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null;
  let context = null; let reducedContext = null;
  try {
    evidence.sourceAudit = sourceAudit();
    evidence.tokenSelfAudit = auditDesignSystem();
    assert.equal(evidence.tokenSelfAudit.ok, true, 'frozen token self-audit is OK');
    assert.ok(evidence.baseCommit && /^[0-9a-f]{40}$/.test(evidence.baseCommit), 'the evidence records the real 40-char HEAD commit at run time');
    assert.ok(actualBranch && actualBranch.length > 0, 'the audit runs on a checked-out branch, not a detached HEAD');
    assert.equal(evidence.branch, actualBranch, 'the recorded branch is the branch git reports for this run (no author branch hardcoded)');
    assert.equal(branchMatchesRun(evidence.branch, actualBranch), true, 'run-environment branch predicate accepts this checkout');
    assert.equal(wrongBranchRejected, true, 'negative control: the same predicate rejects a different branch');
    assert.equal(worktreeMatchesRun(evidence.worktree, actualTopLevel), true, 'the recorded worktree is this run\'s git top-level');
    assert.equal(wrongWorktreeRejected, true, 'negative control: the same predicate rejects another worktree');

    browser = await chromium.launch({ headless: true });
    evidence.browserVersion = browser.version();
    assert.ok(typeof evidence.browserVersion === 'string' && evidence.browserVersion.length > 0);

    tempBase = mkdtempSync(join(tmpdir(), 'shall-w387-design-audit-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;

    const AUTH_CLIENT_ID = '1234567890-w387design.apps.googleusercontent.com';
    const AUTH_CLIENT_SECRET = 'w387-design-audit-test-only-client-secret';
    const AUTH_ISSUER = 'https://accounts.google.com';
    const OWNER_USER = { sub: 'google-sub-w387-design-owner', email: 'w387-design-owner@example.invalid', email_verified: true, name: 'W387 Design Owner', picture: 'https://example.invalid/w387.png' };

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
    let apiRes = await call('POST', '/api/v1/projects', { name: 'W387 design audit sample project', workspaceId: runtime.bootstrap.workspaceId });
    assert.equal(apiRes.status, 201, await apiRes.clone().text());
    const projectId = (await apiRes.json()).project.id;
    apiRes = await call('POST', '/api/v1/prompts', { projectId, promptText: 'W387 design audit sample prompt', mode: 'ask' });
    assert.equal(apiRes.status, 201, await apiRes.clone().text());

    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text().slice(0, 300)); });
    page.on('pageerror', (err) => { evidence.pageErrors.push(err.message.slice(0, 300)); });
    page.on('requestfailed', (req) => { evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`); });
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

    const setStoredTheme = (theme) => page.evaluate((value) => localStorage.setItem('shall.v3.theme', value), theme);
    const allSurfaces = [];
    const themeSeen = {};
    let storageStateBeforeRtl = null;

    for (const theme of THEMES) {
      await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
      await waitForLanding(page);
      await setStoredTheme(theme);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForLanding(page);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);

      // Landing (home)
      const landingSample = await collectSurface(page, { id: 'landing', label: 'Landing / Home', theme, scopeSelector: '#v3-view', varCandidates: PALETTE_VAR_CANDIDATES });
      allSurfaces.push(landingSample);
      assert.equal(landingSample.themeObserved, theme);
      assert.equal(landingSample.scopeIsVisible, true);
      assert.ok(landingSample.statuses.length >= 1, 'landing renders real .status elements');

      // Chat
      await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
      await waitForChat(page);
      allSurfaces.push(await collectSurface(page, { id: 'chat', label: 'Chat', theme, scopeSelector: '#v3-view', varCandidates: PALETTE_VAR_CANDIDATES }));

      // Queue
      await page.goto(queueUrl, { waitUntil: 'domcontentloaded' });
      await waitForQueue(page);
      allSurfaces.push(await collectSurface(page, { id: 'queue', label: 'Queue', theme, scopeSelector: '#v3-view', varCandidates: PALETTE_VAR_CANDIDATES }));

      // Settings
      await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
      await waitForSettings(page);
      allSurfaces.push(await collectSurface(page, { id: 'settings', label: 'Settings', theme, scopeSelector: '#v3-view', varCandidates: PALETTE_VAR_CANDIDATES }));

      // Focus ring in this theme (settings page; after a real Tab keypress).
      const focus = await readFocus(page);
      assert.equal(focus.found, true, 'settings theme button exists for focus sampling');
      themeSeen[theme] = { focus };

      // Typography and real status probe (once per theme, settings is stable).
      themeSeen[theme].typography = await readTypography(page);
      themeSeen[theme].statusProbe = await readStatusProbe(page, STATUS_CLASS_BY_KEY, Object.fromEntries(Object.entries(DESIGN_TOKENS.status.semantics).map(([key, value]) => [key, value.label])));

      // Help Center modal (opened from real landing with the real help opener).
      await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
      await waitForLanding(page);
      const opener = page.locator('[data-help-open]').first();
      assert.ok(await opener.count() > 0, 'help opener exists');
      await opener.click();
      await page.waitForSelector('#v3-help-center .help-dialog', { state: 'visible', timeout: 30000 });
      await page.waitForSelector('#v3-help-search', { state: 'visible', timeout: 30000 });
      await page.waitForFunction(() => document.querySelectorAll('#v3-help-center .help-nav-item').length > 0, null, { timeout: 20000 });
      const helpSample = await collectSurface(page, { id: 'help', label: 'Help Center (modal)', theme, scopeSelector: '#v3-help-center .help-dialog', varCandidates: PALETTE_VAR_CANDIDATES });
      allSurfaces.push(helpSample);
      assert.equal(helpSample.markers.helpDialog, true);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);

      // Stop control: settings -> V7 Controls nav -> explicit owner read button.
      await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
      await waitForSettings(page);
      await page.locator('[data-v7-settings-nav="v7-controls"]').click();
      await page.waitForSelector('#v7stop-refresh-btn', { state: 'visible', timeout: 20000 });
      await page.locator('#v7stop-refresh-btn').click();
      await page.waitForSelector('#v7stop-request-btn', { state: 'visible', timeout: 20000 });
      await page.waitForFunction(() => Boolean(document.querySelector('#v3-settings-v7-controls')) && document.querySelectorAll('#v7stop-request-btn').length > 0, null, { timeout: 10000 });
      const stopSample = await collectSurface(page, { id: 'stop-control', label: 'Stop control (Settings V7 Controls)', theme, scopeSelector: '#v3-settings-v7-controls', varCandidates: PALETTE_VAR_CANDIDATES });
      allSurfaces.push(stopSample);
      assert.equal(stopSample.markers.stopRequestButton, true, 'owner stop-control request form is really loaded');

      // At the end of this theme, fetch the full variable snapshot from the
      // current page (all palette + probe vars). It is tiny and theme-specific.
      themeSeen[theme].cssVars = await page.evaluate((names) => Object.fromEntries(names.map((name) => [name, getComputedStyle(document.documentElement).getPropertyValue(name).trim()])), ALL_VAR_CANDIDATES);
      themeSeen[theme].cssVarDetails = landingSample.paletteVars;
      themeSeen[theme].extraVars = landingSample.extraVars;

      // Negative control (only once, deliberately wrong computed colour and size).
      if (theme === 'light') {
        const negative = await page.evaluate(() => {
          const el = document.createElement('div');
          el.id = 'w387-negative-control';
          el.style.cssText = 'position:fixed;left:-9999px;top:0;width:23px;height:24px;background-color:#00ff00;';
          document.body.appendChild(el);
          const s = getComputedStyle(el); const r = el.getBoundingClientRect();
          const out = { backgroundColor: s.backgroundColor, width: r.width, height: r.height };
          el.remove();
          return out;
        });
        const wrongColorAgainstBody = compareColor(negative.backgroundColor, effectivePaletteHex('light', 'bg'));
        const actualBody = landingSample.colors.body.backgroundColor;
        const actualBodyAgainstToken = compareColor(actualBody, effectivePaletteHex('light', 'bg'));
        const wrongSize = evaluateTouchTarget({ width: negative.width, height: negative.height });
        evidence.negativeControl = {
          what: 'a deliberately wrong computed colour (#00ff00) and 23x24px probe element, evaluated by the same comparator used for the audit',
          observed: negative,
          wrongColor: { comparedAgainst: effectivePaletteHex('light', 'bg'), ...wrongColorAgainstBody, detected: wrongColorAgainstBody.match === false },
          realBodyBackground: { ...actualBodyAgainstToken, detectedAsMatch: actualBodyAgainstToken.match === true },
          wrongSize: { evaluated: wrongSize, detected: wrongSize.passesMinimum === false },
        };
        assert.equal(wrongColorAgainstBody.match, false, 'negative control: wrong computed colour is detected');
        assert.equal(actualBodyAgainstToken.match, true, 'negative control: real body background is recognised');
        assert.equal(wrongSize.passesMinimum, false, 'negative control: 23x24 probe is below the 24px minimum');
        assert.equal(negative.backgroundColor, 'rgb(0, 255, 0)');
      }
    }

    evidence.themes = Object.fromEntries(THEMES.map((theme) => [theme, {
      cssVars: themeSeen[theme].cssVars,
      extraVars: themeSeen[theme].extraVars,
      focus: themeSeen[theme].focus,
    }]));

    // At this point storage has theme=dark and locale=en. Save it for the
    // reduced-motion context before the RTL switch persists a locale.
    storageStateBeforeRtl = await context.storageState();

    // ---------------- RTL: real language switch + CSS fixture probe ----------
    await page.goto(landingUrl, { waitUntil: 'domcontentloaded' });
    await waitForLanding(page);
    await setStoredTheme('light');
    await page.goto(settingsUrl, { waitUntil: 'domcontentloaded' });
    await waitForSettings(page);
    await page.waitForSelector('[data-settings-section="language"] [data-locale-set="ar"]', { state: 'visible', timeout: 15000 });
    const ltr = await readRtlProbe(page);
    await page.locator('[data-settings-section="language"] [data-locale-set="ar"]').click();
    await page.waitForFunction(() => document.documentElement.dir === 'rtl', null, { timeout: 10000 });
    const rtl = await readRtlProbe(page);
    const ltrLazy = await page.evaluate(() => Boolean(document.querySelector('[data-settings-section="language"] [data-locale-set="en"]')));
    evidence.rtl = {
      method: 'real settings Language & direction -> العربية (RTL) click; computed sidebar border swap; synthetic CSS probe of .conversation-list/.new-chat/.sidebar-entry in both directions',
      ltr, rtl,
      source: evidence.sourceAudit.rtl,
      internalConformance: {
        directionIsRtl: rtl.dir === 'rtl' && rtl.direction === 'rtl',
        languageIsArabic: rtl.lang === 'ar',
        sidebarBorderMirrored: ltr.sidebarBorderRightWidth !== '0px' && ltr.sidebarBorderLeftWidth === '0px' && rtl.sidebarBorderLeftWidth !== '0px' && rtl.sidebarBorderRightWidth === '0px',
        unmirroredPhysicalProbe: ltr.conversationListPaddingRight === rtl.conversationListPaddingRight && ltr.conversationListPaddingLeft === rtl.conversationListPaddingLeft,
        conversationListMirrored: ltr.conversationListPaddingRight === rtl.conversationListPaddingLeft && ltr.conversationListPaddingLeft === rtl.conversationListPaddingRight,
      },
    };
    assert.equal(evidence.rtl.internalConformance.directionIsRtl, true, 'real RTL switch sets html dir=rtl');
    assert.equal(evidence.rtl.internalConformance.sidebarBorderMirrored, true, 'sidebar border visually swaps in RTL');
    assert.equal(evidence.rtl.internalConformance.unmirroredPhysicalProbe, false, '.conversation-list no longer has an unmirrored physical padding-right');
    assert.equal(evidence.rtl.internalConformance.conversationListMirrored, true, 'logical padding-inline-end mirrors the conversation list in RTL');
    assert.equal(evidence.sourceAudit.rtl.physicalPropertyDeclarationTotal, 0, 'no physical margin/padding/border/left-right declarations remain');
    assert.equal(evidence.sourceAudit.rtl.physicalPropertyDeclarations.textAlignLeftRightDeclarations, 0, 'no physical text-align left/right remains');
    assert.equal(evidence.sourceAudit.rtl.selectorCount, 6, 'language-specific [dir=rtl] typography/transform rules (3) + SW-610 RTL drawer mirror rules (3) remain (was 23)');
    assert.equal(ltrLazy, true, 'settings has the language switch button after the swap');
    evidence.httpFailureClassification = {
      unrelatedUpdatesStatus503: evidence.httpFailures.filter((line) => line.startsWith('503 ') && line.includes('/api/v1/updates/status')),
      other: evidence.httpFailures.filter((line) => !(line.startsWith('503 ') && line.includes('/api/v1/updates/status'))),
      note: 'the known unrelated update-center status route answers 503 in this temp runtime; recorded, not part of the design-token evidence',
    };

    // ---------------- Reduced motion: real emulated media preference -------
    reducedContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', storageState: storageStateBeforeRtl });
    const reducedPage = await reducedContext.newPage();
    await reducedPage.goto(landingUrl, { waitUntil: 'domcontentloaded' });
    await waitForLanding(reducedPage);
    evidence.reducedMotion = await reducedPage.evaluate(() => {
      const pick = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const s = getComputedStyle(el);
        return {
          transitionProperty: s.transitionProperty, transitionDuration: s.transitionDuration,
          animationName: s.animationName, scrollBehavior: s.scrollBehavior,
        };
      };
      return {
        mediaMatches: matchMedia('(prefers-reduced-motion: reduce)').matches,
        html: pick('html'), sidebar: pick('.sidebar'), btn: pick('.btn'), composer: pick('.composer'), primaryTab: pick('.primary-tab'),
        logoMotionNodeCount: document.querySelectorAll('.shall-lm-mascot,.shall-lm-eyes,.shall-lm-pupil').length,
      };
    });
    const reducedChecks = ['html', 'sidebar', 'btn', 'composer', 'primaryTab'].filter((key) => evidence.reducedMotion[key]);
    const reducedAllPass = evidence.reducedMotion.mediaMatches === true && reducedChecks.length > 0 && reducedChecks.every((key) => {
      const s = evidence.reducedMotion[key];
      return s.transitionProperty === 'none' && s.animationName === 'none' && s.scrollBehavior === 'auto' && durationMs(s.transitionDuration).every((ms) => ms === 0);
    });
    evidence.reducedMotion.checkedSelectors = reducedChecks;
    evidence.reducedMotion.allCheckedPass = reducedAllPass;
    assert.equal(evidence.reducedMotion.mediaMatches, true);
    assert.equal(reducedAllPass, true, 'prefers-reduced-motion disables transitions/animations on the sampled UI');

    // ---------------- aggregate the sampled data -----------------------------
    evidence.sampledSurfaces = allSurfaces.map((surface) => ({
      theme: surface.theme, id: surface.id, label: surface.label, heading: surface.heading, scope: surface.scopeSelector,
      present: surface.scopeIsVisible && surface.scopeTextLength > 0, url: surface.url,
      markers: surface.markers, statusSampleCount: surface.statuses.length,
      touchTotal: surface.touch.total, rawBelowMinimum: surface.touch.rawBelowMinimum, belowMinimumEffective: surface.touch.belowMinimum.length,
      belowAdvisory: surface.touch.belowAdvisory,
    }));
    const surfaceKey = (surface) => `${surface.theme}:${surface.id}`;
    for (const surface of allSurfaces) {
      assert.equal(surface.scopeIsVisible, true, `${surfaceKey(surface)} is present`);
      assert.equal(surface.themeObserved, surface.theme, `${surfaceKey(surface)} uses the requested theme`);
      assert.ok(surface.scopeTextLength > 0, `${surfaceKey(surface)} has non-empty visible content`);
    }

    // ---------- palette CSS custom properties vs frozen tokens ------------
    const paletteChecks = {};
    for (const theme of THEMES) {
      const cssVars = themeSeen[theme].cssVars;
      const details = themeSeen[theme].cssVarDetails;
      paletteChecks[theme] = Object.entries(PALETTE_VAR_CANDIDATES).map(([role, candidates]) => {
        const chosen = candidates.find((name) => (cssVars[name] || '').trim());
        const observed = chosen ? cssVars[chosen] : null;
        // W761-F7: live palette roles are the effective Vanthor palette after
        // the approved rebrand override (not the pre-rebrand frozen hexes).
        const expected = effectivePaletteRaw(theme, role);
        const defined = Boolean(observed);
        return {
          role, candidates, cssVariable: chosen || null, expected, observed,
          match: defined && cssValueNorm(observed) === cssValueNorm(expected),
          defined,
        };
      });
      const missing = paletteChecks[theme].filter((entry) => !entry.defined).map((entry) => entry.role);
      const mismatched = paletteChecks[theme].filter((entry) => entry.defined && !entry.match).map((entry) => entry.role);
      paletteChecks[theme] = { roles: paletteChecks[theme], matched: paletteChecks[theme].filter((entry) => entry.match).length, missing, mismatched };
      assert.deepEqual(missing, [], `${theme}: all 18 palette roles are defined by the generated bridge`);
      assert.deepEqual(mismatched, [], `${theme}: all palette variables equal the effective Vanthor palette values`);
      assert.equal(paletteChecks[theme].matched, 18, `${theme}: 18/18 palette roles defined and exact (was 17/18)`);
      assert.equal(details.borderControl.defined, true, `${theme}: borderControl is now defined (--shall-color-border-control)`);
      assert.equal(paletteChecks[theme].roles.find((entry) => entry.role === 'borderControl').match, true, `${theme}: borderControl equals the frozen token value`);
      assert.equal(themeSeen[theme].extraVars['--shall-space-4'], '16px');
      assert.equal(themeSeen[theme].extraVars['--shall-focus-width'], '2px');
      assert.equal(themeSeen[theme].extraVars['--shall-motion-duration-fast'], '120ms');
      assert.equal(themeSeen[theme].extraVars['--shall-touch-minimum'], '24px');
    }
    evidence.paletteChecks = paletteChecks;

    // ---------- actual computed colour samples on all surfaces ------------
    const computedChecks = [];
    const role = (theme, name) => effectivePaletteHex(theme, name);
    for (const surface of allSurfaces) {
      const t = surface.theme;
      const checks = [
        ['bodyBackground', surface.colors.body?.backgroundColor, role(t, 'bg')],
        ['bodyColor', surface.colors.body?.color, role(t, 'text')],
        ['viewColor', surface.colors.view?.color, role(t, 'text')],
        ['cardBackground', surface.colors.card?.backgroundColor, role(t, 'surface')],
        ['cardColor', surface.colors.card?.color, role(t, 'text')],
        ['cardBorderTopColor', surface.colors.card?.borderTopColor, role(t, 'line')],
        ['composerBackground', surface.colors.composer?.backgroundColor, role(t, 'surface')],
        ['composerColor', surface.colors.composer?.color, role(t, 'text')],
        ['composerBorderTopColor', surface.colors.composer?.borderTopColor, role(t, 'lineStrong')],
        ['primaryBackground', surface.colors.primary?.backgroundColor, role(t, 'accent')],
        ['primaryColor', surface.colors.primary?.color, role(t, 'accentInk')],
        ['primaryBorderTopColor', surface.colors.primary?.borderTopColor, role(t, 'accent')],
        ['dialogBackground', surface.colors.dialog?.backgroundColor, role(t, 'surface')],
        ['dialogColor', surface.colors.dialog?.color, role(t, 'text')],
        ['dialogBorderTopColor', surface.colors.dialog?.borderTopColor, role(t, 'line')],
      ];
      for (const [key, observed, expected] of checks) {
        if (observed === null || observed === undefined) continue;
        const comparison = compareColor(observed, expected);
        computedChecks.push({ theme: t, surface: surface.id, key, ...comparison });
      }
    }
    const computedMismatches = computedChecks.filter((entry) => !entry.match);
    evidence.computedColorChecks = {
      checks: computedChecks, total: computedChecks.length,
      matched: computedChecks.length - computedMismatches.length,
      mismatched: computedMismatches,
      note: 'computed colours from real visible elements only; color-mix()/derived backgrounds are recorded in raw samples but not treated as exact palette matches here',
    };
    assert.equal(computedChecks.length > 0, true);
    assert.deepEqual(computedMismatches, [], `all exact expected computed colours match the effective Vanthor palette: ${JSON.stringify(computedMismatches.slice(0, 5))}`);

    // ---------- real status badges + synthetic all-status CSS probe -------
    const statusChecks = { renderedClasses: {}, realSamples: [], syntheticProbe: {}, summary: {} };
    const realStatusKey = (theme, className, label, raw) => `${theme}|${className}|${label}`;
    const seenReal = new Map();
    for (const surface of allSurfaces) {
      for (const status of surface.statuses) {
        const cls = /(?:^|\s)st-([a-z_]+)(?:\s|$)/.exec(status.className);
        const rawClass = cls ? cls[1] : null;
        const tokenKey = normalizeStatusKey(rawClass || '');
        assert.ok(tokenKey, `rendered status class maps to a token key: ${status.className}`);
        const key = realStatusKey(surface.theme, status.className, status.label);
        if (!seenReal.has(key)) seenReal.set(key, { ...status, theme: surface.theme, surface: surface.id, rawClass, tokenKey });
      }
    }
    for (const sample of seenReal.values()) {
      const colors = DESIGN_TOKENS.status.colors[sample.theme][sample.tokenKey];
      const check = {
        theme: sample.theme, tokenKey: sample.tokenKey, className: sample.className, label: sample.label,
        expected: colors,
        foreground: compareColor(sample.color, colors.foreground),
        background: compareColor(sample.backgroundColor, colors.background),
        border: compareColor(sample.borderColor, colors.border),
        labelNonEmpty: sample.label.length > 0,
        labelMatchesToken: sample.label === DESIGN_TOKENS.status.semantics[sample.tokenKey].label,
        beforeContent: sample.beforeContent,
        hasElementIcon: sample.hasElementIcon,
        hasAriaHiddenGlyph: sample.hasAriaHiddenGlyph,
        icon: sample.icon,
        statusKey: sample.statusKey,
      };
      statusChecks.realSamples.push(check);
      statusChecks.renderedClasses[sample.tokenKey] = true;
    }
    const realFgMismatch = statusChecks.realSamples.filter((s) => !s.foreground.match);
    const realBgMismatch = statusChecks.realSamples.filter((s) => !s.background.match);
    const realBorderMismatch = statusChecks.realSamples.filter((s) => !s.border.match);
    const realLabelsEmpty = statusChecks.realSamples.filter((s) => !s.labelNonEmpty);
    const realLabelMismatch = statusChecks.realSamples.filter((s) => !s.labelMatchesToken);
    const iconsByTokenKey = {};
    for (const sample of statusChecks.realSamples) {
      if (!iconsByTokenKey[sample.tokenKey]) iconsByTokenKey[sample.tokenKey] = new Set();
      if (sample.icon) iconsByTokenKey[sample.tokenKey].add(sample.icon);
    }
    const iconKeyList = Object.values(iconsByTokenKey).map((set) => [...set]);
    // True when each rendered token state has exactly one icon identifier and the
    // identifiers are distinct between states (the non-colour cue is per-state).
    const uniquePerStateIcon = iconKeyList.length > 0
      && iconKeyList.every((list) => list.length === 1)
      && new Set(iconKeyList.map((list) => list[0])).size === iconKeyList.length;
    statusChecks.summary = {
      distinctRealSamples: statusChecks.realSamples.length,
      renderedTokenKeys: Object.keys(statusChecks.renderedClasses).sort(),
      foregroundMatched: statusChecks.realSamples.length - realFgMismatch.length,
      backgroundMatched: statusChecks.realSamples.length - realBgMismatch.length,
      borderMatched: statusChecks.realSamples.length - realBorderMismatch.length,
      borderMismatched: realBorderMismatch.length,
      labelsNonEmpty: realLabelsEmpty.length === 0,
      labelsMismatchingToken: realLabelMismatch.map((s) => s.label),
      beforeContents: [...new Set(statusChecks.realSamples.map((s) => s.beforeContent))],
      elementIconCount: statusChecks.realSamples.filter((s) => s.hasElementIcon).length,
      ariaHiddenGlyphCount: statusChecks.realSamples.filter((s) => s.hasAriaHiddenGlyph).length,
      iconsByTokenKey: Object.fromEntries(Object.entries(iconsByTokenKey).map(([key, set]) => [key, [...set]])),
      uniquePerStateIcon,
    };

    for (const theme of THEMES) {
      const probe = themeSeen[theme].statusProbe;
      const rows = Object.entries(STATUS_CLASS_BY_KEY).map(([tokenKey, className]) => {
        const observed = probe[tokenKey];
        const colors = DESIGN_TOKENS.status.colors[theme][tokenKey];
        const before = observed.beforeContent;
        const hasRule = !(observed.backgroundColor === 'rgba(0, 0, 0, 0)' && observed.color === 'rgb(1, 2, 3)');
        return {
          tokenKey, className, expected: colors, observed,
          hasCssRule: hasRule,
          foreground: compareColor(observed.color, colors.foreground),
          background: compareColor(observed.backgroundColor, colors.background),
          border: compareColor(observed.borderColor, colors.border),
          beforeContent: before,
        };
      });
      statusChecks.syntheticProbe[theme] = rows;
      const missing = rows.filter((row) => !row.hasCssRule).map((row) => row.tokenKey);
      statusChecks.summary[`${theme}MissingCssStates`] = missing;
      statusChecks.summary[`${theme}MismatchedForeground`] = rows.filter((row) => row.hasCssRule && !row.foreground.match).map((row) => row.tokenKey);
      statusChecks.summary[`${theme}MismatchedBackground`] = rows.filter((row) => row.hasCssRule && !row.background.match).map((row) => row.tokenKey);
      statusChecks.summary[`${theme}MismatchedBorder`] = rows.filter((row) => row.hasCssRule && !row.border.match).map((row) => row.tokenKey);
      assert.deepEqual(missing.sort(), [], `${theme}: all nine token states have a CSS rule (was: failed/paused/verifying missing)`);
      assert.equal(rows.filter((row) => row.hasCssRule && !row.border.match).length, 0, `${theme}: status borders equal the token border values`);
      assert.deepEqual(rows.filter((row) => !row.foreground.match).map((row) => row.tokenKey), [], `${theme}: status foregrounds equal the token values`);
      assert.deepEqual(rows.filter((row) => !row.background.match).map((row) => row.tokenKey), [], `${theme}: status backgrounds equal the token values`);
      assert.deepEqual(rows.filter((row) => row.beforeContent !== 'none').map((row) => row.tokenKey), [], `${theme}: the shared ::before dot glyph is gone`);
    }
    evidence.statusChecks = statusChecks;
    assert.equal(realLabelsEmpty.length, 0, 'every rendered status carries a visible text label');
    assert.equal(realFgMismatch.length, 0, 'rendered status foregrounds match token foreground values');
    assert.equal(realBgMismatch.length, 0, 'rendered status backgrounds match token background values');
    assert.equal(realBorderMismatch.length, 0, 'rendered status borders match token border values');
    assert.equal(realLabelMismatch.length, 0, 'rendered status labels equal the frozen STATUS_SEMANTICS labels');
    assert.deepEqual(statusChecks.summary.beforeContents, ['none'], 'the old shared ::before dot glyph is gone');
    assert.equal(statusChecks.summary.elementIconCount, statusChecks.realSamples.length, 'every rendered status has a per-state element icon');
    assert.equal(statusChecks.summary.ariaHiddenGlyphCount, statusChecks.realSamples.length, 'the glyph element is aria-hidden (label carries the accessible name)');
    assert.equal(statusChecks.summary.uniquePerStateIcon, true, 'per-state icons are unique (label + shape, never colour alone)');

    // ---------- spacing / radius / motion / typography from real computed styles ----------
    const spacingMap = new Map();
    const radiusValues = new Set();
    const radiusMap = new Map();
    const motionMap = new Map();
    for (const surface of allSurfaces) {
      for (const row of surface.spacing) {
        const spacingKey = `${surface.theme}|${row.selector}|${row.padding}|${row.gap}|${row.borderRadius}`;
        if (!spacingMap.has(spacingKey)) spacingMap.set(spacingKey, { theme: surface.theme, selector: row.selector, padding: row.padding, gap: row.gap, borderRadius: row.borderRadius, transitionDuration: row.transitionDuration, transitionTimingFunction: row.transitionTimingFunction, surfaces: [] });
        spacingMap.get(spacingKey).surfaces.push(surface.id);
        const radius = pxValues(row.borderRadius);
        for (const value of radius) { radiusValues.add(value); if (!radiusMap.has(value)) radiusMap.set(value, []); radiusMap.get(value).push(`${surface.id}:${row.selector}`); }
        const dur = durationMs(row.transitionDuration);
        if (dur.some((ms) => ms > 0)) {
          motionMap.set(`${surface.theme}|${row.selector}|${row.transitionDuration}|${row.transitionTimingFunction}`, {
            theme: surface.theme, selector: row.selector, transitionDuration: row.transitionDuration,
            transitionTimingFunction: row.transitionTimingFunction, durationsMs: dur,
          });
        }
      }
    }
    const spacingRows = [...spacingMap.values()];
    const spacingValues = new Set();
    for (const row of spacingRows) {
      for (const raw of [row.padding, row.gap]) for (const value of pxValues(raw)) spacingValues.add(value);
    }
    const spacingValuesSorted = [...spacingValues].sort((a, b) => a - b);
    evidence.spacing = {
      sampledSelectorObservations: spacingRows.length,
      distinctObservedPxValues: spacingValuesSorted,
      expectedScalePx: Object.values(DESIGN_TOKENS.spacing),
      tokenByObservedValue: Object.fromEntries(spacingValuesSorted.map((value) => [value, SPACING_BY_VALUE.get(value) || null])),
      onScaleValues: spacingValuesSorted.filter((value) => SPACING_BY_VALUE.has(value)),
      offScaleValues: spacingValuesSorted.filter((value) => !SPACING_BY_VALUE.has(value)),
      observations: spacingRows.map((row) => ({ ...row, tokenByPx: Object.fromEntries(pxValues(row.padding).concat(pxValues(row.gap)).map((value) => [value, SPACING_BY_VALUE.get(value) || null])) })),
      note: 'computed padding + gap on visible elements from the fixed selector set; 0 is a token value (spacing.0)',
    };
    const radiusValuesSorted = [...radiusValues].sort((a, b) => a - b);
    evidence.radius = {
      distinctObservedPxValues: radiusValuesSorted,
      expectedScalePx: Object.values(DESIGN_TOKENS.radius),
      tokenByObservedValue: Object.fromEntries(radiusValuesSorted.map((value) => [value, RADIUS_BY_VALUE.get(value) || null])),
      exactOnScaleValues: radiusValuesSorted.filter((value) => RADIUS_BY_VALUE.has(value)),
      offScaleValues: radiusValuesSorted.filter((value) => !RADIUS_BY_VALUE.has(value)),
      examples: Object.fromEntries(radiusValuesSorted.map((value) => [value, [...new Set(radiusMap.get(value))].slice(0, 8)])),
      pillEquivalenceNote: '999px is visually a pill but is not exactly the frozen radius.full value 9999px',
    };
    const motionRows = [...motionMap.values()];
    const durationValues = [...new Set(motionRows.flatMap((row) => row.durationsMs))].sort((a, b) => a - b);
    evidence.typographyChecks = { observed: themeSeen.light.typography, dark: themeSeen.dark.typography, expected: DESIGN_TOKENS.typography };
    evidence.motion = {
      observations: motionRows,
      observedDurationsMs: durationValues,
      expectedDurationsMs: Object.values(DESIGN_TOKENS.motion.duration),
      offScaleDurationsMs: durationValues.filter((value) => !Object.values(DESIGN_TOKENS.motion.duration).includes(value)),
      timingFunctionsObserved: [...new Set(motionRows.map((row) => row.transitionTimingFunction))],
      expectedEasings: DESIGN_TOKENS.motion.easing,
      note: 'computed transitionDuration on selectors in the spacing sample that have a non-zero transition',
    };
    assert.deepEqual(evidence.spacing.offScaleValues, [], 'all sampled computed spacing is on the frozen 4px scale (was [3,5,6,7,9,10,11,14,22])');
    assert.deepEqual(evidence.radius.offScaleValues, [], 'all sampled computed radii are on the frozen radius scale (was [7,8,9,12,18,999])');
    assert.deepEqual(evidence.motion.offScaleDurationsMs, [], 'all sampled transition durations are on the frozen motion scale (was [150,200])');
    const observedTimingParts = evidence.motion.timingFunctionsObserved.flatMap((value) => String(value).split(/,\s*(?=(?:cubic-bezier|ease|linear|steps)\b)/));
    assert.ok(observedTimingParts.length > 0, 'sampled transitions expose a timing function');
    assert.equal(observedTimingParts.every((part) => TOKEN_EASINGS_NORMALIZED.includes(normalizeEasing(part))), true, 'sampled CSS transitions use the token cubic-bezier easings (was browser ease)');
    evidence.motion.timingFunctionParts = observedTimingParts;
    const tokenBody = DESIGN_TOKENS.typography.scale.body;
    const tokenHeading = DESIGN_TOKENS.typography.scale.heading;
    const typographies = THEMES.map((theme) => themeSeen[theme].typography);
    const typographyContract = {
      bodySizeMatchesToken: typographies.every((entry) => entry.body.fontSize === `${tokenBody.fontSize}px`),
      bodyLineHeightMatchesToken: typographies.every((entry) => entry.body.lineHeight === `${tokenBody.lineHeight}px`),
      bodyFamilyMatchesToken: typographies.every((entry) => entry.body.fontFamily.replace(/\s+/g, ' ') === DESIGN_TOKENS.typography.family.sans.replace(/\s+/g, ' ')),
      headingSizeMatchesToken: typographies.every((entry) => entry.heading && entry.heading.fontSize === `${tokenHeading.fontSize}px`),
      headingLineHeightMatchesToken: typographies.every((entry) => entry.heading && entry.heading.lineHeight === `${tokenHeading.lineHeight}px`),
      displayFamilyInTokenContract: false,
    };
    evidence.typographyChecks.contract = typographyContract;
    assert.equal(typographyContract.bodySizeMatchesToken, true, 'body font-size is the frozen body token (14px)');
    assert.equal(typographyContract.bodyLineHeightMatchesToken, true, 'body line-height is the frozen body token (22px)');
    assert.equal(typographyContract.bodyFamilyMatchesToken, true, 'body font-family is the frozen sans family');
    assert.equal(typographyContract.headingSizeMatchesToken, true, 'view h2 font-size is the frozen heading token (24px)');
    assert.equal(typographyContract.headingLineHeightMatchesToken, true, 'view h2 line-height is the frozen heading token (32px)');

    // ---------- focus ring (value conformance) ------------
    const focusChecks = {};
    for (const theme of THEMES) {
      const observed = themeSeen[theme].focus;
      const frozenFocus = focusRing(theme);
      // W761-F7: Vanthor re-points the accent (and therefore the focus colour)
      // to Obsidian on warm ivory / warm ivory on Obsidian. Width, style and
      // offset are still the frozen focus tokens.
      const expected = {
        ...frozenFocus,
        colorToken: 'color.accent (Vanthor brand override)',
        color: effectivePaletteHex(theme, 'accent'),
        outline: `${frozenFocus.width}px ${frozenFocus.style} ${effectivePaletteHex(theme, 'accent')}`,
      };
      const check = {
        theme, observed, expected,
        widthMatches: observed.outlineWidth === `${expected.width}px`,
        styleMatches: observed.outlineStyle === expected.style,
        colorMatches: observed.outlineColor === hexToRgbString(expected.color),
        offsetMatches: observed.outlineOffset === expected.outlineOffset,
        focusVisibleMatches: observed.matchesFocusVisible === true,
      };
      check.allMatch = Object.entries(check).filter(([key]) => key !== 'theme' && key !== 'observed' && key !== 'expected').every(([, value]) => value === true);
      focusChecks[theme] = check;
      assert.equal(check.allMatch, true, `${theme}: :focus-visible outline/offset equals the effective Vanthor focus ring`);
    }
    evidence.focusChecks = focusChecks;

    // ---------- touch targets (label-aware effective box) ------------
    const touchBySurface = allSurfaces.map((surface) => ({
      theme: surface.theme, id: surface.id, total: surface.touch.total,
      rawBelowMinimum: surface.touch.rawBelowMinimum, rawCheckboxes: surface.touch.rawCheckboxes,
      belowMinimumEffective: surface.touch.belowMinimum.map((control) => ({ ...control, raw: control.raw, effective: control.effective, effectiveKind: control.effectiveKind })),
      belowAdvisory: surface.touch.belowAdvisory,
    }));
    const belowMinAll = allSurfaces.flatMap((surface) => surface.touch.belowMinimum.map((control) => ({ theme: surface.theme, surface: surface.id, ...control })));
    const rawBelowAll = allSurfaces.reduce((sum, surface) => sum + surface.touch.rawBelowMinimum, 0);
    const rawCheckboxAll = allSurfaces.reduce((sum, surface) => sum + surface.touch.rawCheckboxes, 0);
    const totals = allSurfaces.reduce((acc, surface) => ({ total: acc.total + surface.touch.total, belowAdvisory: acc.belowAdvisory + surface.touch.belowAdvisory }), { total: 0, belowAdvisory: 0 });
    evidence.touchTargets = {
      minimumPx: DESIGN_TOKENS.touch.minimum, advisoryPx: DESIGN_TOKENS.touch.advisory,
      method: 'visible button/select/input/textarea/a.btn/[role=button] in the surface scope; effective target uses a wrapping <label> box when larger than the raw input; WCAG spacing exception not evaluated; inline links excluded',
      totals, rawBelowMinimum: rawBelowAll, rawCheckboxCount: rawCheckboxAll,
      belowMinimumEffective: belowMinAll,
      bySurface: touchBySurface.map((item) => ({ theme: item.theme, id: item.id, total: item.total, rawBelowMinimum: item.rawBelowMinimum, rawCheckboxes: item.rawCheckboxes, belowMinimumEffective: item.belowMinimumEffective.length, belowAdvisory: item.belowAdvisory, examples: item.belowMinimumEffective.slice(0, 10) })),
      rawCheckboxNote: 'native 13x13 checkbox inputs are wrapped in labels whose measured box is >=24px in the sampled desktop surfaces; they are recorded as raw-below-min but effective pass',
      smallestEffective: allSurfaces.flatMap((surface) => surface.touch.controls.filter((c) => c !== undefined).map((control) => ({ theme: surface.theme, surface: surface.id, text: control.text, tag: control.tag, effective: control.effective, raw: control.raw, kind: control.effectiveKind }))).sort((a, b) => Math.min(a.effective.width, a.effective.height) - Math.min(b.effective.width, b.effective.height)).slice(0, 25),
    };
    // SW-406 (W387-F9): the one below-minimum target from the w387 audit used to be
    // the routing-tester localOnly checkbox label (672x22.5). Record its measured box
    // explicitly so the fix is verified, not only inferred from an empty below-list.
    const localOnlyTarget = allSurfaces.flatMap((surface) => surface.touch.controls
      .filter((control) => control.id === 'v3-v7rt-decide-localOnly')
      .map((control) => ({ theme: surface.theme, surface: surface.id, raw: control.raw, effective: control.effective, effectiveKind: control.effectiveKind, labelText: control.labelText })));
    evidence.touchTargets.localOnlyTarget = localOnlyTarget;

    // compact per-surface touch data (avoid storing every control twice)
    evidence.surfacesTouchSummary = touchBySurface.map(({ max: _unused, belowMinimumEffective, ...rest }) => ({ ...rest, belowMinimumEffectiveCount: belowMinimumEffective.length }));

    // ---------- reduced motion was computed above ----------
    evidence.reducedMotion.note = 'computed on a new context created with Playwright reducedMotion: reduce using the real signed-in storageState; html/sidebar/.btn/composer/primary-tab sampled';

    // ---------- findings: severity + remedy, derived from measured values ----
    // ---------- findings: post-SW-406 contract (measured) ----------------------
    // F1/F2/F3/F4/F5/F9 are resolved on the sampled surfaces and recorded in
    // `resolvedFindings`; the remaining Low drift stays in `findings` (open).
    const borderLight = paletteChecks.light.roles.find((entry) => entry.role === 'borderControl');
    const borderDark = paletteChecks.dark.roles.find((entry) => entry.role === 'borderControl');
    const resolvedFindings = [
      {
        id: 'W387-F1', severity: 'High', category: 'token wiring', status: 'fixed-verified',
        title: 'DESIGN_TOKENS is wired into the runtime: the generated bridge is embedded in v3-style.css and consumed by the UI',
        observed: `token core referenced by ${JSON.stringify(evidence.sourceAudit.tokenWiring.filesReferencingTokenCore)}; custom properties ${evidence.sourceAudit.cssCustomProperties.count}; palette roles defined+exact light ${paletteChecks.light.matched}/18 dark ${paletteChecks.dark.matched}/18; borderControl ${borderLight.observed}/${borderDark.observed}; spacing vars ${evidence.sourceAudit.tokenWiring.cssCustomPropertiesForSpacing.length}, focus ${evidence.sourceAudit.tokenWiring.cssCustomPropertiesForFocus.length}, motion ${evidence.sourceAudit.tokenWiring.cssCustomPropertiesForMotion.length}, touch ${evidence.sourceAudit.tokenWiring.cssCustomPropertiesForTouch.length}; runtime CSS has borderControl: ${evidence.sourceAudit.tokenWiring.borderControlValuesPresentInCss}`,
        evidence: { sourceAudit: evidence.sourceAudit.tokenWiring, paletteLight: paletteChecks.light, paletteDark: paletteChecks.dark, extraVars: { light: themeSeen.light.extraVars, dark: themeSeen.dark.extraVars } },
        remedy: 'Done: v3-style.css embeds the exact output of packages/shall-product/src/designTokenCss.js (drift test: v10-p101-token-integration.test.js); legacy --bg/--accent alias the --shall-color-* vars for light/dark. Out-of-contract midnight/high-contrast stay literal (W387-F7).',
        impact: 'Resolved for the two frozen themes: palette, spacing, radius, motion, focus, touch and status variables come from the token bridge.',
      },
      {
        id: 'W387-F2', severity: 'Medium', category: 'status semantics', status: 'fixed-verified',
        title: 'All nine token statuses render token foreground/background/border with a per-state DOM icon and STATUS_SEMANTICS label',
        observed: `real rendered states: ${statusChecks.summary.renderedTokenKeys.join(', ')}; foreground ${statusChecks.summary.foregroundMatched}/${statusChecks.summary.distinctRealSamples}, background ${statusChecks.summary.backgroundMatched}/${statusChecks.summary.distinctRealSamples}, border ${statusChecks.summary.borderMatched}/${statusChecks.summary.distinctRealSamples}; missing CSS states light=${JSON.stringify(statusChecks.summary.lightMissingCssStates)} dark=${JSON.stringify(statusChecks.summary.darkMissingCssStates)}; labels differing: ${JSON.stringify(statusChecks.summary.labelsMismatchingToken)}; before=${JSON.stringify(statusChecks.summary.beforeContents)}; element icons ${statusChecks.summary.elementIconCount}/${statusChecks.summary.distinctRealSamples}; uniquePerStateIcon=${statusChecks.summary.uniquePerStateIcon}; icons=${JSON.stringify(statusChecks.summary.iconsByTokenKey)}`,
        evidence: { realSamples: statusChecks.realSamples, syntheticProbeLight: statusChecks.syntheticProbe.light, syntheticProbeDark: statusChecks.syntheticProbe.dark },
        remedy: 'Done: .st-* now reads --shall-status-*-foreground/-background/-border for all 9 states; the client adds <span class="status-icon" data-icon="…" aria-hidden="true"> (per-state glyph) and data-status; labels align to STATUS_SEMANTICS (Needs action, Pending).',
        impact: 'Resolved: failed/paused/verifying have CSS, cancelled uses the token palette, borders are token borders and the icon is per-state.',
      },
      {
        id: 'W387-F3', severity: 'Medium', category: 'spacing & radius', status: 'fixed-verified',
        title: 'Sampled component spacing/radii now read frozen spacing/radius token vars (no off-scale value on the sampled selectors)',
        observed: `off-scale spacing ${JSON.stringify(evidence.spacing.offScaleValues)}; on-scale ${JSON.stringify(evidence.spacing.onScaleValues)}; off-scale radius ${JSON.stringify(evidence.radius.offScaleValues)}; on-scale radius ${JSON.stringify(evidence.radius.exactOnScaleValues)}`,
        evidence: { spacing: evidence.spacing, radius: evidence.radius },
        remedy: 'Done on the sampled selectors: .card/.btn/.btn.small/.input/.composer/.sidebar/.topbar/.view/.status/.queue-tray/.queue-row/.view-title-row/.primary-tabs/.primary-tab/.help-nav-item/.help-search-input/.v7stop-form/.v7rt-check and #v7stop-request-btn use --shall-space-*/--shall-radius-*.',
        impact: 'Resolved for the sampled components; unsampled decorative selectors may still carry magic numbers (not asserted here).',
      },
      {
        id: 'W387-F4', severity: 'Medium', category: 'RTL / logical properties', status: 'fixed-verified',
        title: 'Directional styling uses logical properties; the [dir=rtl] override block shrank from 23 selectors to 3 language-specific rules, plus 3 SW-610 RTL drawer mirror rules (6 total)',
        observed: `rtl selectors: ${evidence.sourceAudit.rtl.selectorCount}; physical declarations: ${JSON.stringify(evidence.sourceAudit.rtl.physicalPropertyDeclarations)} (total ${evidence.sourceAudit.rtl.physicalPropertyDeclarationTotal}); logical margin/padding mentions: ${evidence.sourceAudit.rtl.logicalMarginPaddingMentions}; conversation-list padding LTR right=${ltr.conversationListPaddingRight}/left=${ltr.conversationListPaddingLeft} -> RTL right=${rtl.conversationListPaddingRight}/left=${rtl.conversationListPaddingLeft}; sidebar border still swaps: ${evidence.rtl.internalConformance.sidebarBorderMirrored}`,
        evidence: { ltr, rtl, source: evidence.sourceAudit.rtl },
        remedy: 'Done: margin-inline-*/padding-inline-*/border-inline-*/text-align:start|end/inset-inline-* replace the physical declarations; the 3 original [dir=rtl] rules are Arabic typography and the switch-thumb transform; SW-610 added 3 RTL drawer mirror selectors (6 total), with no physical margin/padding/border/text-align left|right.',
        impact: 'Resolved for the sampled RTL surfaces; the physical sidebar slide transform for the mobile drawer was left as-is (outside the sampled mirroring probe).',
      },
      {
        id: 'W387-F9', severity: 'Medium', category: 'touch target minimum', status: 'fixed-verified',
        title: 'The routing-tester localOnly checkbox label now reaches the 24px minimum; no sampled effective target is below 24px',
        observed: `below-24 effective targets: ${belowMinAll.length}; localOnly measured: ${JSON.stringify(localOnlyTarget)}; sampled controls ${totals.total}; below 44px advisory ${totals.belowAdvisory}`,
        evidence: { belowMinimumEffective: belowMinAll, localOnlyTarget, source: '.v7rt-check in v3-style.css: min-height: var(--shall-touch-minimum)' },
        remedy: 'Done: .v7rt-check now has min-height: var(--shall-touch-minimum) (24px) without reducing its width; the raw checkbox target stays inside the wrapping label.',
        impact: 'Resolved: WCAG 2.2 AA SC 2.5.8 minimum passes in both themes on the sampled surfaces; the 44px advisory remains unmet on many controls (unchanged low advisory).',
      },
      {
        id: 'W387-F5', severity: 'Low', category: 'motion', status: 'fixed-verified',
        title: 'Transition durations use motion tokens and the token cubic-bezier easings; reduced motion still passes',
        observed: `computed durations ms ${JSON.stringify(evidence.motion.observedDurationsMs)}; off-scale ${JSON.stringify(evidence.motion.offScaleDurationsMs)}; timing functions ${JSON.stringify(evidence.motion.timingFunctionsObserved)}; source off-scale ${JSON.stringify(evidence.sourceAudit.motion.offScaleDurationsMs)}; reduced-motion allCheckedPass=${reducedAllPass}`,
        evidence: { motion: evidence.motion, reducedMotion: { mediaMatches: evidence.reducedMotion.mediaMatches, allCheckedPass: reducedAllPass, checkedSelectors: reducedChecks } },
        remedy: 'Done: transitions reference --shall-motion-duration-fast/base + --shall-motion-easing-standard; the reduced-motion media rule is unchanged and the generated bridge also zeroes the durations.',
        impact: 'Resolved by value on the sampled selectors; the documented logo-motion explicit-On exception is unchanged.',
      },
    ];

    const findings = [];
    findings.push({
      id: 'W387-F6', severity: 'Low', category: 'typography', status: 'partial',
      title: 'Body and view h2 size/line-height now follow the frozen typography scale, but the Georgia display family and many component sizes are outside the token contract',
      observed: `body ${themeSeen.light.typography.body.fontSize}/${themeSeen.light.typography.body.lineHeight} family ${themeSeen.light.typography.body.fontFamily}; #v3-view h2 ${themeSeen.light.typography.heading?.fontSize}/${themeSeen.light.typography.heading?.lineHeight} family ${themeSeen.light.typography.heading?.fontFamily}; frozen body ${DESIGN_TOKENS.typography.scale.body.fontSize}/${DESIGN_TOKENS.typography.scale.body.lineHeight}; frozen families are sans/mono only; component sizes such as 12.5/11.5/10.5px are still literal`,
      evidence: { typography: evidence.typographyChecks },
      remedy: 'Add the serif display family to TYPOGRAPHY_FAMILIES if Georgia is intended, or switch the heading family; migrate the remaining component font sizes to scale vars.',
      impact: 'The body/heading scale matches and the body family equals the frozen sans family, but the display family and component sizes remain outside the contract.',
    });
    findings.push({
      id: 'W387-F7', severity: 'Low', category: 'theme coverage', status: 'open',
      title: 'Two shipped themes (midnight, high-contrast) are outside the frozen light/dark token catalogue',
      observed: `CSS theme selectors: ${JSON.stringify(evidence.sourceAudit.themes.shippedThemeSelectors)}; runtime appearance controls expose Light/System, Dark, Midnight and High contrast; DESIGN_TOKENS only models light and dark.`,
      evidence: { themes: evidence.sourceAudit.themes, clientThemePreferences: ['light', 'dark', 'system', 'midnight', 'high-contrast'] },
      remedy: 'Either add midnight/high-contrast palettes (and contrast pairs) to the frozen token catalogue or explicitly scope the design-token contract to the two core themes and mark the other themes out of scope in the UI/audit contract.',
      impact: 'Any token-based contrast/audit guarantee is silent for two user-selectable themes. SW-406 kept their literal palettes and re-pointed the generated focus ring alias to their accent, so their look is preserved.',
    });
    findings.push({
      id: 'W387-F8', severity: 'Low', category: 'raw colour values', status: 'partial',
      title: 'Raw hardcoded hex colours remain in QR, toast and the Google button (reduced from 59 to 13 outside theme blocks; SW-586 tokenised rich code blocks)',
      observed: `CSS hex occurrences=${evidence.sourceAudit.rawHex.css.occurrences} (${evidence.sourceAudit.rawHex.css.unique} unique; includes the generated bridge); in theme blocks=${evidence.sourceAudit.rawHex.css.inThemeBlocks}; outside theme blocks=${evidence.sourceAudit.rawHex.css.outsideThemeBlocks} (${evidence.sourceAudit.rawHex.css.outsideThemeBlocksUnique} unique) across ${evidence.sourceAudit.rawHex.css.outsideThemeBlockLines} lines (was 59/42/22); client inline hex occurrences=${evidence.sourceAudit.rawHex.client.occurrences} (${evidence.sourceAudit.rawHex.client.unique} unique)`,
      evidence: evidence.sourceAudit.rawHex,
      remedy: 'Done partly: status rules, callout accents, action-item and bottom-nav dot now use token vars. Remaining raw hex is intentional code/QR/toast/Google-brand chrome; route through semantic tokens in a follow-up.',
      impact: 'Rebranding/theme updates still need manual sweeps for those special surfaces.',
    });
    evidence.resolvedFindings = resolvedFindings;
    evidence.findings = findings;
    evidence.passes = [
      { id: 'P1', title: 'All 18 palette roles (incl. borderControl) are defined by the generated --shall-color-* bridge and equal the frozen tokens in light+dark', evidence: 'paletteChecks' },
      { id: 'P2', title: 'Computed colors of sampled real elements match the expected palette tokens (background/text/surface/accent/line)', evidence: `computedColorChecks ${evidence.computedColorChecks.matched}/${evidence.computedColorChecks.total}` },
      { id: 'P3', title: 'Focus ring conforms by value in both themes: 2px solid accent, 2px offset, :focus-visible true', evidence: focusChecks },
      { id: 'P4', title: 'prefers-reduced-motion disables transitions/animations on html/sidebar/.btn/.composer (media matches)', evidence: reducedAllPass },
      { id: 'P5', title: `All sampled effective touch targets meet 24px (below=${belowMinAll.length}); routing-tester localOnly label now >=24px; advisory <44px: ${totals.belowAdvisory}/${totals.total}`, evidence: `belowMinAll=${belowMinAll.length}; localOnly=${JSON.stringify(localOnlyTarget)}` },
      { id: 'P6', title: 'Rendered statuses carry the frozen text label + unique per-state DOM icon; fg/bg/border match the token palette in both themes', evidence: statusChecks.summary },
      { id: 'P7', title: 'Negative controls detect wrong colour and size; real body color is recognised', evidence: evidence.negativeControl },
      { id: 'P8', title: 'All sampled spacing/radius values are on the frozen scales; transitions use motion tokens; RTL mirrors with logical properties', evidence: { spacing: evidence.spacing.offScaleValues, radius: evidence.radius.offScaleValues, motion: evidence.motion.offScaleDurationsMs, rtl: evidence.rtl.internalConformance } },
    ];
    evidence.notes = {
      statuses: 'The 9 token states are CSS rules reading --shall-status-* fg/bg/border. Every real badge has a data-status token key, a visible STATUS_SEMANTICS label (Needs action / Pending) and an aria-hidden <span class="status-icon" data-icon="…"> per-state glyph. The old shared ::before dot is gone. The existing st-<category> class names are kept (action_required -> needs_action).',
      computedScope: 'all surface samples use the real served runtime; same selector values may repeat across surfaces because the fixed sample selector set is document-scoped. The surface-specific scope is used for touch/status counts.',
      extraTheme: 'Only light and dark were sampled; midnight/high-contrast were not rendered in this audit (source/theme-control presence recorded). They stay out-of-contract (W387-F7); SW-406 kept their literal palettes and lets the generated focus ring use their accent.',
      tokenWiring: 'v3-style.css embeds the exact designTokenCss.js CSS block (generated from DESIGN_TOKENS) and the legacy short palette vars alias --shall-color-* for light/dark; v3-client.js consumes --shall-space-*/--shall-radius-*/--shall-status-*/--shall-touch-minimum/--shall-motion-*.',
      typography: 'Body 14/22 + frozen sans family and view h2 24/32 are token-driven; the Georgia display family and literal component font sizes remain a Low residual (W387-F6).',
    };

    // The audit must reproduce the measured minimum-target failure rather than
    // smooth it into a pass. In this baseline it is one label box, sampled in
    // both themes; every other effective sampled target is >= 24px.
    assert.equal(belowMinAll.length, 0, 'no sampled effective target is below the 24px minimum (was: settings:v3-v7rt-decide-localOnly at 672x22.5)');
    assert.ok(localOnlyTarget.length >= 1, 'the routing-tester localOnly checkbox label was measured');
    assert.ok(localOnlyTarget.every((c) => c.effective.width >= 24 && c.effective.height >= 24), 'the localOnly checkbox label target is now >= 24px in both dimensions');
    assert.ok(localOnlyTarget.some((c) => c.effective.height >= 24), 'the previously 22.5px-high wrapping label reaches the 24px minimum');
    assert.ok(totals.total > 0);

    const nonAbortedRequestFailures = evidence.requestFailures.filter((line) => !line.includes('net::ERR_ABORTED'));
    evidence.requestFailuresNote = 'ERR_ABORTED entries are in-flight polls cancelled by deliberate page navigation; non-aborted failures are asserted zero';
    assert.equal(evidence.pageErrors.length, 0, `no uncaught page errors: ${JSON.stringify(evidence.pageErrors.slice(0, 3))}`);
    assert.equal(nonAbortedRequestFailures.length, 0, `no non-navigation failed requests: ${JSON.stringify(nonAbortedRequestFailures.slice(0, 3))}`);

    evidence.ok = true;
    evidence.generatedAt = new Date().toISOString();
    writeEvidence();
  } catch (error) {
    evidence.ok = false;
    evidence.error = String(error?.stack || error);
    writeEvidence();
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
    if (!evidence.ok) writeEvidence();
  }
});
